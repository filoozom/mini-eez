//! Transaction execution (SPEC §5) and the L1-callable modules (SPEC §6).

use crate::abi::{self, Args};
use crate::*;

const RELEASE_TO_PROXY: &str = "releaseToProxy(address,address,uint256)";
const RELEASE: &str = "release(address,address,uint256)";
const PULL: &str = "pull(address,address,uint256)";

/// Why a transaction is invalid. `op` is the index of the offending op.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    BadSignature,
    BadNonce {
        expected: u64,
        got: u64,
    },
    NonceOverflow,
    InsufficientBalance {
        op: usize,
    },
    BalanceOverflow {
        op: usize,
    },
    /// `ResultWord` points at a later op, a non-L1-calling op, or past the return data.
    BadResultWord {
        op: usize,
    },
    L1CallFailed {
        op: usize,
    },
    /// More L1 results were supplied than the transaction makes calls.
    TooManyResults,
}

/// `No(e)`: a normal failure; `Missing`: the (partial) trie lacks a node the execution needs.
enum Fail<E> {
    No(E),
    Missing,
}

impl<E> From<MissingNode> for Fail<E> {
    fn from(_: MissingNode) -> Self {
        Fail::Missing
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TxOutcome {
    /// Execution stopped at this L1 call; re-run with its result appended.
    NeedL1Result(L1CallRequest),
    Done {
        new_state: State,
        calls: Vec<L1CallRequest>,
    },
    Invalid(Reason),
}

/// Executes `tx` against `state`, using `results[i]` as the outcome of the `i`-th L1 call the
/// transaction makes. Pure: callers re-run it from scratch with a longer `results` list.
/// `Err(MissingNode)` means `state` is a witness that lacks a path the tx touches (never an
/// invalid tx: with the full state the outcome could be anything).
pub fn apply_tx(
    state: &State,
    domain: &Domain,
    tx: &Tx,
    results: &[L1CallResult],
) -> Result<TxOutcome, MissingNode> {
    match run_tx(state, domain, tx, results) {
        Ok(Step::Done(new_state, calls)) => Ok(TxOutcome::Done { new_state, calls }),
        Ok(Step::Need(call)) => Ok(TxOutcome::NeedL1Result(call)),
        Err(Fail::No(reason)) => Ok(TxOutcome::Invalid(reason)),
        Err(Fail::Missing) => Err(MissingNode),
    }
}

enum Step {
    Done(State, Vec<L1CallRequest>),
    Need(L1CallRequest),
}

fn run_tx(
    state: &State,
    domain: &Domain,
    tx: &Tx,
    results: &[L1CallResult],
) -> Result<Step, Fail<Reason>> {
    let no = |r| Err(Fail::No(r));
    let Some(sender) = recover_sender(domain, state.config.vault_l1, tx) else {
        return no(Reason::BadSignature);
    };
    let mut st = state.clone(); // O(1); writes copy only their trie path
    let expected = st.load_nonce(sender)?;
    if tx.body.nonce != expected {
        return no(Reason::BadNonce {
            expected,
            got: tx.body.nonce,
        });
    }
    let Some(next) = expected.checked_add(1) else {
        return no(Reason::NonceOverflow);
    };
    st.set_nonce(sender, next)?;

    let vault = st.config.vault_l1;
    let mut calls: Vec<L1CallRequest> = Vec::new();
    // Return data of each op that made an L1 call (`None` for local ops).
    let mut returns: Vec<Option<&[u8]>> = Vec::with_capacity(tx.body.ops.len());

    for (i, op) in tx.body.ops.iter().enumerate() {
        let resolve =
            |v: &Value| resolve(v, &returns).ok_or(Fail::No(Reason::BadResultWord { op: i }));
        let (call, credit) = match op {
            Op::Transfer { token, to, amount } => {
                let amount = resolve(amount)?;
                if !st.debit(*token, sender, amount)? {
                    return no(Reason::InsufficientBalance { op: i });
                }
                if !st.credit(*token, *to, amount)? {
                    return no(Reason::BalanceOverflow { op: i });
                }
                returns.push(None);
                continue;
            }
            Op::L1Call { target, data } => (
                L1CallRequest {
                    source: sender,
                    target: *target,
                    data: data.clone(),
                },
                None,
            ),
            Op::BridgeOut {
                token,
                amount,
                dest,
            } => {
                let amount = resolve(amount)?;
                if !st.burn(*token, sender, amount)? {
                    return no(Reason::InsufficientBalance { op: i });
                }
                let data = match dest {
                    Dest::OwnProxy => {
                        abi::call_addr_addr_u256(RELEASE_TO_PROXY, *token, sender, amount)
                    }
                    Dest::L1Address(to) => abi::call_addr_addr_u256(RELEASE, *token, *to, amount),
                };
                (
                    L1CallRequest {
                        source: BRIDGE,
                        target: vault,
                        data,
                    },
                    None,
                )
            }
            Op::BridgeIn { token, amount } => {
                let amount = resolve(amount)?;
                let data = abi::call_addr_addr_u256(PULL, *token, sender, amount);
                (
                    L1CallRequest {
                        source: BRIDGE,
                        target: vault,
                        data,
                    },
                    Some((*token, amount)),
                )
            }
        };
        let Some(result) = results.get(calls.len()) else {
            return Ok(Step::Need(call));
        };
        if !result.success {
            return no(Reason::L1CallFailed { op: i });
        }
        if let Some((token, amount)) = credit
            && !st.mint(token, sender, amount)?
        {
            return no(Reason::BalanceOverflow { op: i });
        }
        calls.push(call);
        returns.push(Some(&result.return_data));
    }
    if results.len() > calls.len() {
        return no(Reason::TooManyResults);
    }
    Ok(Step::Done(st, calls))
}

fn resolve(v: &Value, returns: &[Option<&[u8]>]) -> Option<U256> {
    match *v {
        Value::Literal(x) => Some(x),
        Value::ResultWord { op_index, word } => {
            let data = (*returns.get(op_index as usize)?)?;
            let start = word as usize * 32;
            U256::try_from_be_slice(data.get(start..start + 32)?)
        }
    }
}

/// Result of an L1 → L2 module call. On failure `new_state` has the input state's trie (only the
/// recorder keeps the keys the call touched) and `return_data` is ABI `Error(string)` revert data.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct L1CallOutcome {
    pub new_state: State,
    pub success: bool,
    pub return_data: Vec<u8>,
}

/// Executes a call from L1 address `source` into the L2 module `target`. `Err(MissingNode)`:
/// `state` is a witness lacking a path the call touches (never a failed call).
pub fn apply_l1_call(
    state: &State,
    source: Address,
    target: Address,
    data: &[u8],
) -> Result<L1CallOutcome, MissingNode> {
    let mut st = state.clone(); // O(1) snapshot: `state.trie` is the rollback
    match call_module(&mut st, source, target, data) {
        Ok(return_data) => Ok(L1CallOutcome {
            new_state: st,
            success: true,
            return_data,
        }),
        Err(Fail::No(msg)) => Ok(L1CallOutcome {
            new_state: st.with_trie(state.trie.clone()),
            success: false,
            return_data: abi::error_string(msg),
        }),
        Err(Fail::Missing) => Err(MissingNode),
    }
}

fn call_module(
    st: &mut State,
    source: Address,
    target: Address,
    data: &[u8],
) -> Result<Vec<u8>, Fail<&'static str>> {
    let no = |m| Err(Fail::No(m));
    if data.len() < 4 {
        return no("missing selector");
    }
    let (sel, args) = data.split_at(4);
    let args = Args(args);
    // (token, account, amount) for the three-argument functions; exact length required.
    let three = || -> Result<(Address, Address, U256), Fail<&'static str>> {
        match (
            args.0.len() == 96,
            args.address(0),
            args.address(1),
            args.u256(2),
        ) {
            (true, Some(t), Some(a), Some(v)) => Ok((t, a, v)),
            _ => Err(Fail::No("malformed calldata")),
        }
    };
    let ok = || abi::word_bool(true).to_vec();

    if target == BRIDGE {
        let is_mint = sel == abi::selector("mint(address,address,uint256)");
        if !is_mint && sel != abi::selector("burn(address,address,uint256)") {
            return no("unknown selector");
        }
        let (token, account, amount) = three()?;
        if source != st.config.vault_l1 {
            return no("unauthorized");
        }
        if is_mint {
            if !st.mint(token, account, amount)? {
                return no("balance overflow");
            }
        } else if !st.burn(token, account, amount)? {
            return no("insufficient balance");
        }
        Ok(ok())
    } else if target == LEDGER {
        if sel == abi::selector("transfer(address,address,uint256)") {
            let (token, to, amount) = three()?;
            if !st.debit(token, source, amount)? {
                return no("insufficient balance");
            }
            if !st.credit(token, to, amount)? {
                return no("balance overflow");
            }
            Ok(ok())
        } else if sel == abi::selector("balanceOf(address,address)") {
            match (args.0.len() == 64, args.address(0), args.address(1)) {
                (true, Some(token), Some(owner)) => {
                    Ok(abi::word_u256(st.load_balance(token, owner)?).to_vec())
                }
                _ => no("malformed calldata"),
            }
        } else {
            no("unknown selector")
        }
    } else {
        no("unknown module")
    }
}
