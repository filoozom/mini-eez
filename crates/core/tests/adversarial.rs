//! Adversarial / property tests from the security review (fixed seeds, deterministic).
//!
//! * `stf_vs_reference_model_with_adversarial_results`: random op sequences executed with
//!   attacker-chosen L1 results, checked against an independent reference model (a plain map
//!   `consensus key → value`; root equality with a trie built from it), against execution on a
//!   minimal witness (same outcome, same root), and against the
//!   bridge accounting invariants (L2 supply moves only with a BRIDGE→vault pull/release of exactly
//!   that amount; nobody but the signer is debited; only the signer's nonce moves).
//! * `module_calls_only_vault_mints_or_burns`: `apply_l1_call` with random sources / calldata.
//! * `encodings_are_injective`: every byte string that decodes re-encodes to itself (trie, TxBody,
//!   Tx, batch callData, witness), so no two encodings denote the same value.
//! * witness tests: a batch run on its recorded minimal witness equals the full-state run; with one
//!   needed path made opaque, `prove` fails with `MissingWitness` (never a different hash).
//! * `builder_execute_prove_agree`: `BatchBuilder` vs `execute_batch` vs `prove`, entry shape.
//! * `replay_matches_eez_queue_model`: `replay` vs a model of EEZ's consumption rules
//!   (immediate run with skips, forward-scanning queue cursor, live-root match, failing entries
//!   reverting without advancing the cursor), over adversarial call orders that exercise root cycles
//!   and duplicate call hashes.

use mini_codec::{B256, ExecutionEntry};
use mini_core::*;
use mini_stf::abi::{call_addr_addr_u256, selector, word_address, word_u256};
use mini_stf::crypto::signing::Signer;
use mini_stf::*;
use std::collections::{BTreeMap, BTreeSet};

const RID: u64 = 11;
const DOM: Domain = dom(RID);
const POSTER: Address = Address([0x50; 20]);

const fn dom(rollup_id: u64) -> Domain {
    Domain {
        chain_id: 10200,
        registry: Address([0x3b; 20]),
        rollup_id,
    }
}

/// The STF on a full state never reports a missing node.
fn apply_tx(s: &State, d: &Domain, tx: &Tx, r: &[L1CallResult]) -> TxOutcome {
    mini_stf::apply_tx(s, d, tx, r).unwrap()
}
fn apply_l1_call(s: &State, source: Address, target: Address, data: &[u8]) -> L1CallOutcome {
    mini_stf::apply_l1_call(s, source, target, data).unwrap()
}

/// Reference model of the state: consensus key → value, every written key present (no deletion).
type Map = BTreeMap<B32, U256>;
type B32 = [u8; 32];

fn get(m: &Map, k: B32) -> U256 {
    m.get(&k).copied().unwrap_or(U256::ZERO)
}

/// The trie-backed state holding exactly `m`.
fn state_of(m: &Map) -> State {
    let mut s = State::new(Config { vault_l1: VAULT });
    for (k, v) in m {
        s.trie.set(*k, v.to_be_bytes()).unwrap();
    }
    s
}
const VAULT: Address = Address([0x7a; 20]);
const TOKENS: [Address; 2] = [Address([0xa1; 20]), Address([0xb2; 20])];

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn chance(&mut self, pct: u64) -> bool {
        self.below(100) < pct
    }
    fn bytes(&mut self, n: usize) -> Vec<u8> {
        (0..n).map(|_| self.next() as u8).collect()
    }
    fn rbytes(&mut self, max: u64) -> Vec<u8> {
        let n = self.below(max) as usize;
        self.bytes(n)
    }
    fn pick<T: Copy>(&mut self, xs: &[T]) -> T {
        xs[self.below(xs.len() as u64) as usize]
    }
}

fn u(x: u64) -> U256 {
    U256::from(x)
}

fn signers() -> Vec<Signer> {
    (1u8..=2).map(|i| Signer::from_seed(&[i; 32])).collect()
}

fn others() -> Vec<Address> {
    vec![Address([0x01; 20]), Address([0x02; 20]), VAULT, BRIDGE, LEDGER]
}

/// Random consistent state (supply key = sum of balances), as a model map.
fn random_map(rng: &mut Rng, accounts: &[Address]) -> Map {
    let mut m = Map::new();
    for &a in accounts {
        for &t in &TOKENS {
            if rng.chance(70) {
                let v = u(rng.below(1_000));
                m.insert(balance_key(t, a), v);
                let s = get(&m, supply_key(t));
                m.insert(supply_key(t), s + v);
            }
        }
        if rng.chance(30) {
            m.insert(nonce_key(a), u(1 + rng.below(3)));
        }
    }
    m
}

fn random_state(rng: &mut Rng, accounts: &[Address]) -> State {
    state_of(&random_map(rng, accounts))
}

/// Sum of the balances of `accounts` (every holder in these tests is one of them).
fn supply(s: &State, token: Address, accounts: &[Address]) -> U256 {
    accounts
        .iter()
        .fold(U256::ZERO, |acc, a| acc.wrapping_add(s.balance(token, *a).unwrap()))
}

fn random_amount(rng: &mut Rng) -> U256 {
    match rng.below(10) {
        0 => U256::MAX,
        1 => U256::ZERO,
        2 => U256::from_be_bytes::<32>(rng.bytes(32).try_into().unwrap()),
        _ => u(rng.below(600)),
    }
}

fn random_value(rng: &mut Rng, op_count: usize) -> Value {
    if rng.chance(25) {
        Value::ResultWord {
            op_index: rng.below(op_count as u64 + 1) as u16,
            word: rng.below(3) as u16,
        }
    } else {
        Value::Literal(random_amount(rng))
    }
}

fn random_op(rng: &mut Rng, i: usize, accounts: &[Address]) -> Op {
    let token = if rng.chance(90) {
        rng.pick(&TOKENS)
    } else {
        Address([0xcc; 20])
    };
    match rng.below(4) {
        0 => Op::Transfer {
            token,
            to: rng.pick(accounts),
            amount: random_value(rng, i),
        },
        1 => {
            // includes L1Calls that *look like* bridge operations (target = vault, pull/release
            // selector, sender as account) — they must never credit anything.
            let target = if rng.chance(50) { VAULT } else { Address([0x55; 20]) };
            let sig = rng.pick(&[
                "pull(address,address,uint256)",
                "release(address,address,uint256)",
                "mint(address,address,uint256)",
                "approve(address,uint256)",
            ]);
            let data = if rng.chance(70) {
                call_addr_addr_u256(sig, token, rng.pick(accounts), random_amount(rng))
            } else {
                rng.rbytes(40)
            };
            Op::L1Call { target, data }
        }
        2 => Op::BridgeOut {
            token,
            amount: random_value(rng, i),
            dest: if rng.chance(50) {
                Dest::OwnProxy
            } else {
                Dest::L1Address(rng.pick(accounts))
            },
        },
        _ => Op::BridgeIn {
            token,
            amount: random_value(rng, i),
        },
    }
}

/// Attacker-chosen L1 result for `call`: mostly "success", with random, empty, or
/// plausible-looking return data (e.g. a pull "returning" a huge amount).
fn adversarial_result(rng: &mut Rng, call: &L1CallRequest) -> L1CallResult {
    let return_data = match rng.below(5) {
        0 => vec![],
        1 => rng.rbytes(100),
        2 => word_u256(random_amount(rng)).to_vec(),
        3 if call.data.len() >= 100 => call.data[68..100].to_vec(),
        _ => word_u256(u(rng.below(600))).to_vec(),
    };
    L1CallResult {
        success: rng.chance(93),
        return_data,
    }
}

// ---------------------------------------------------------------- reference model (from SPEC §5)

enum Model {
    Need(L1CallRequest),
    Done(Map, Vec<L1CallRequest>),
    Invalid,
}

fn model_word(ret: &[u8], word: u16) -> Option<U256> {
    let s = word as usize * 32;
    ret.get(s..s + 32)
        .map(|w| U256::from_be_bytes::<32>(w.try_into().unwrap()))
}

/// `m[k] -= a` (or `+= a`); false on under/overflow.
fn model_add(m: &mut Map, k: B32, a: U256, sub: bool) -> bool {
    let v = get(m, k);
    match if sub { v.checked_sub(a) } else { v.checked_add(a) } {
        Some(v) => {
            m.insert(k, v);
            true
        }
        None => false,
    }
}

fn model_apply(pre: &Map, sender: Address, body: &TxBody, results: &[L1CallResult]) -> Model {
    if u(body.nonce) != get(pre, nonce_key(sender)) || body.nonce == u64::MAX {
        return Model::Invalid;
    }
    let mut s = pre.clone();
    s.insert(nonce_key(sender), u(body.nonce + 1));
    let mut calls = Vec::new();
    let mut rets: Vec<Option<Vec<u8>>> = Vec::new();
    let sel = |x: &str| selector(x);
    for op in &body.ops {
        let val = |v: &Value, rets: &Vec<Option<Vec<u8>>>| -> Option<U256> {
            match *v {
                Value::Literal(x) => Some(x),
                Value::ResultWord { op_index, word } => match rets.get(op_index as usize) {
                    Some(Some(r)) => model_word(r, word),
                    _ => None,
                },
            }
        };
        let (call, credit) = match op {
            Op::Transfer { token, to, amount } => {
                let Some(a) = val(amount, &rets) else {
                    return Model::Invalid;
                };
                if !model_add(&mut s, balance_key(*token, sender), a, true)
                    || !model_add(&mut s, balance_key(*token, *to), a, false)
                {
                    return Model::Invalid;
                }
                rets.push(None);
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
                let Some(a) = val(amount, &rets) else {
                    return Model::Invalid;
                };
                if !model_add(&mut s, balance_key(*token, sender), a, true)
                    || !model_add(&mut s, supply_key(*token), a, true)
                {
                    return Model::Invalid;
                }
                let (f, acct) = match dest {
                    Dest::OwnProxy => ("releaseToProxy(address,address,uint256)", sender),
                    Dest::L1Address(x) => ("release(address,address,uint256)", *x),
                };
                let mut d = sel(f).to_vec();
                d.extend(word_address(*token));
                d.extend(word_address(acct));
                d.extend(word_u256(a));
                (
                    L1CallRequest {
                        source: BRIDGE,
                        target: VAULT,
                        data: d,
                    },
                    None,
                )
            }
            Op::BridgeIn { token, amount } => {
                let Some(a) = val(amount, &rets) else {
                    return Model::Invalid;
                };
                let mut d = sel("pull(address,address,uint256)").to_vec();
                d.extend(word_address(*token));
                d.extend(word_address(sender));
                d.extend(word_u256(a));
                (
                    L1CallRequest {
                        source: BRIDGE,
                        target: VAULT,
                        data: d,
                    },
                    Some((*token, a)),
                )
            }
        };
        let Some(r) = results.get(calls.len()) else {
            return Model::Need(call);
        };
        if !r.success {
            return Model::Invalid;
        }
        if let Some((t, a)) = credit
            && !(model_add(&mut s, supply_key(t), a, false)
                && model_add(&mut s, balance_key(t, sender), a, false))
        {
            return Model::Invalid;
        }
        calls.push(call);
        rets.push(Some(r.return_data.clone()));
    }
    if results.len() > calls.len() {
        return Model::Invalid;
    }
    Model::Done(s, calls)
}

fn word(data: &[u8], i: usize) -> [u8; 32] {
    data[4 + 32 * i..4 + 32 * i + 32].try_into().unwrap()
}
fn addr_word(data: &[u8], i: usize) -> Address {
    Address(word(data, i)[12..].try_into().unwrap())
}

/// Invariants every `Done` must satisfy, whatever the (attacker-chosen) results were.
fn check_done_invariants(
    pre: &State,
    post: &State,
    sender: Address,
    calls: &[L1CallRequest],
    n_results: usize,
    accounts: &[Address],
) {
    assert_eq!(n_results, calls.len(), "exactly one result per call");
    assert_eq!(post.config, pre.config);
    assert_eq!(post.nonce(sender).unwrap(), pre.nonce(sender).unwrap() + 1);
    for &a in accounts {
        if a != sender {
            assert_eq!(pre.nonce(a).unwrap(), post.nonce(a).unwrap(), "foreign nonce changed");
            // nobody but the sender is ever debited
            for t in TOKENS {
                assert!(post.balance(t, a).unwrap() >= pre.balance(t, a).unwrap(), "foreign balance debited");
            }
        }
    }
    let (pull, rel, rtp) = (
        selector("pull(address,address,uint256)"),
        selector("release(address,address,uint256)"),
        selector("releaseToProxy(address,address,uint256)"),
    );
    let mut toks: BTreeSet<Address> = TOKENS.into_iter().collect();
    for c in calls {
        if c.source == BRIDGE {
            assert_eq!(c.target, VAULT, "BRIDGE only ever calls the vault");
            assert_eq!(c.data.len(), 100);
            let s: [u8; 4] = c.data[..4].try_into().unwrap();
            assert!(s == pull || s == rel || s == rtp, "BRIDGE selector");
            if s == pull || s == rtp {
                assert_eq!(addr_word(&c.data, 1), sender, "pull/releaseToProxy bind the sender");
            }
            toks.insert(addr_word(&c.data, 0));
        } else {
            assert_eq!(c.source, sender, "user calls are sourced by the signer");
        }
    }
    // supply accounting per token (mod 2^256; the true values are bounded)
    for t in toks {
        let mut flow = U256::ZERO;
        for c in calls.iter().filter(|c| c.source == BRIDGE && addr_word(&c.data, 0) == t) {
            let a = U256::from_be_bytes(word(&c.data, 2));
            if c.data[..4] == pull {
                flow = flow.wrapping_add(a);
            } else {
                flow = flow.wrapping_sub(a);
            }
        }
        assert_eq!(
            supply(post, t, accounts).wrapping_sub(supply(pre, t, accounts)),
            flow,
            "L2 supply of {t:?} moved without a matching BRIDGE vault call"
        );
        // the consensus supply key moves the same way
        assert_eq!(post.supply(t).unwrap().wrapping_sub(pre.supply(t).unwrap()), flow);
    }
}

#[test]
fn stf_vs_reference_model_with_adversarial_results() {
    let mut rng = Rng(0x5EC0_1234_ABCD_0001);
    let keys = signers();
    let mut accounts: Vec<Address> = keys.iter().map(|k| k.address()).collect();
    accounts.extend(others());
    let (mut done, mut invalid) = (0, 0);
    let mut witnessed = 0;
    for case in 0..300 {
        let pre_m = random_map(&mut rng, &accounts);
        let pre = state_of(&pre_m);
        let k = &keys[case % keys.len()];
        let sender = k.address();
        let n_ops = rng.below(6) as usize;
        let ops = (0..n_ops).map(|i| random_op(&mut rng, i, &accounts)).collect();
        let nonce = if rng.chance(92) {
            pre.nonce(sender).unwrap()
        } else {
            rng.below(5)
        };
        let mut tx = k.sign(&DOM, VAULT, TxBody { nonce, ops });
        let bad_sig = rng.chance(4);
        if bad_sig {
            tx.auth.sig[rng.below(2420) as usize] ^= 1 << rng.below(8);
        }
        let mut results: Vec<L1CallResult> = Vec::new();
        loop {
            let real = apply_tx(&pre, &DOM, &tx, &results);
            if bad_sig {
                assert_eq!(real, TxOutcome::Invalid(Reason::BadSignature));
                invalid += 1;
                break;
            }
            let model = model_apply(&pre_m, sender, &tx.body, &results);
            match (real, model) {
                (TxOutcome::NeedL1Result(c), Model::Need(m)) => {
                    assert_eq!(c, m);
                    // occasionally supply too many results at once (must be TooManyResults or ignored)
                    results.push(adversarial_result(&mut rng, &c));
                }
                (TxOutcome::Done { new_state, calls }, Model::Done(ms, mc)) => {
                    // root equality with a trie built from the model map
                    assert_eq!(new_state, state_of(&ms), "case {case}");
                    assert_eq!(calls, mc);
                    check_done_invariants(&pre, &new_state, sender, &calls, results.len(), &accounts);
                    // the same tx on its recorded minimal witness: same outcome, same root
                    let mut rec = pre.clone();
                    rec.touched = Some(BTreeSet::new());
                    let TxOutcome::Done { new_state: rs, .. } = apply_tx(&rec, &DOM, &tx, &results) else {
                        panic!("recording changed the outcome")
                    };
                    let keys: Vec<_> = rs.touched.unwrap().into_iter().collect();
                    let w = pre.clone().witness(&keys);
                    assert_eq!(apply_tx(&w, &DOM, &tx, &results), TxOutcome::Done { new_state: new_state.clone(), calls: calls.clone() });
                    witnessed += 1;
                    // extra results are rejected
                    let mut more = results.clone();
                    more.push(L1CallResult {
                        success: true,
                        return_data: vec![],
                    });
                    assert_eq!(
                        apply_tx(&pre, &DOM, &tx, &more),
                        TxOutcome::Invalid(Reason::TooManyResults)
                    );
                    done += 1;
                    break;
                }
                (TxOutcome::Invalid(_), Model::Invalid) => {
                    invalid += 1;
                    break;
                }
                (r, _) => panic!("case {case}: STF {r:?} disagrees with the reference model"),
            }
        }
    }
    assert!(done > 60 && invalid > 60, "coverage: done {done} invalid {invalid}");
    assert_eq!(witnessed, done);
}

#[test]
fn module_calls_only_vault_mints_or_burns() {
    let mut rng = Rng(0x5EC0_1234_ABCD_0002);
    let mut accounts = others();
    accounts.push(Address([0x77; 20]));
    let sels = [
        "mint(address,address,uint256)",
        "burn(address,address,uint256)",
        "transfer(address,address,uint256)",
        "balanceOf(address,address)",
        "transfer(address,uint256)",
    ];
    let (mint, burn, xfer) = (
        selector(sels[0]),
        selector(sels[1]),
        selector(sels[2]),
    );
    let mut successes = 0;
    for _ in 0..4000 {
        let st = random_state(&mut rng, &accounts);
        let source = rng.pick(&accounts);
        let target = rng.pick(&[BRIDGE, LEDGER, VAULT, Address([0x77; 20])]);
        let sig = rng.pick(&sels);
        let mut data = if sig == sels[3] {
            let mut d = selector(sig).to_vec();
            d.extend(word_address(rng.pick(&TOKENS)));
            d.extend(word_address(rng.pick(&accounts)));
            d
        } else {
            call_addr_addr_u256(sig, rng.pick(&TOKENS), rng.pick(&accounts), random_amount(&mut rng))
        };
        if rng.chance(10) && !data.is_empty() {
            let i = rng.below(data.len() as u64) as usize;
            data[i] ^= 1 + rng.below(255) as u8;
        }
        if rng.chance(5) {
            data.push(0);
        }
        let o = apply_l1_call(&st, source, target, &data);
        // on a minimal witness: the same outcome (and root)
        let mut rec = st.clone();
        rec.touched = Some(BTreeSet::new());
        let ro = apply_l1_call(&rec, source, target, &data);
        let keys: Vec<_> = ro.new_state.touched.clone().unwrap().into_iter().collect();
        let wo = apply_l1_call(&st.clone().witness(&keys), source, target, &data);
        assert_eq!((wo.success, &wo.return_data, &wo.new_state), (o.success, &o.return_data, &o.new_state));
        if !o.success {
            assert_eq!(o.new_state, st, "failing module call changed state");
            assert_eq!(o.return_data[..4], selector("Error(string)"));
            continue;
        }
        successes += 1;
        let s: [u8; 4] = data[..4].try_into().unwrap();
        for t in TOKENS {
            let d = o.new_state.supply(t).unwrap().wrapping_sub(st.supply(t).unwrap());
            if target == BRIDGE && accounts.contains(&addr_word(&data, 1)) {
                // the consensus supply key moves exactly with the holders' balances
                assert_eq!(supply(&o.new_state, t, &accounts).wrapping_sub(supply(&st, t, &accounts)), d);
            }
            let is_bridge = target == BRIDGE && source == VAULT && addr_word(&data, 0) == t;
            if is_bridge && s == mint {
                assert_eq!(d, U256::from_be_bytes(word(&data, 2)));
            } else if is_bridge && s == burn {
                assert_eq!(d, U256::ZERO.wrapping_sub(U256::from_be_bytes(word(&data, 2))));
            } else {
                assert_eq!(d, U256::ZERO, "supply moved without vault mint/burn");
            }
        }
        assert!(target == BRIDGE || target == LEDGER);
        if target == BRIDGE {
            assert_eq!(source, VAULT, "only the vault may mint/burn");
        }
        if target == LEDGER && s == xfer {
            // only the L1 caller's own balance can go down
            for t in TOKENS {
                for &ow in accounts.iter().filter(|&&a| a != source) {
                    assert!(o.new_state.balance(t, ow).unwrap() >= st.balance(t, ow).unwrap());
                }
            }
        }
        if target == LEDGER && s != xfer {
            assert_eq!(o.new_state, st, "reads do not change state");
        }
    }
    assert!(successes > 200, "coverage {successes}");
}

// ---------------------------------------------------------------- encodings

fn mutate(rng: &mut Rng, mut b: Vec<u8>) -> Vec<u8> {
    for _ in 0..rng.below(3) {
        match rng.below(4) {
            0 if !b.is_empty() => {
                let i = rng.below(b.len() as u64) as usize;
                b[i] = rng.next() as u8;
            }
            1 => b.truncate(rng.below(b.len() as u64 + 1) as usize),
            2 => {
                let i = rng.below(b.len() as u64 + 1) as usize;
                b.insert(i, rng.next() as u8);
            }
            _ if !b.is_empty() => {
                let i = rng.below(b.len() as u64) as usize;
                b.remove(i);
            }
            _ => {}
        }
    }
    b
}

#[test]
fn encodings_are_injective() {
    let mut rng = Rng(0x5EC0_1234_ABCD_0003);
    let keys = signers();
    let mut accounts: Vec<Address> = keys.iter().map(|k| k.address()).collect();
    accounts.extend(others());
    let mut decoded = [0usize; 5];
    for case in 0..1500 {
        let st = random_state(&mut rng, &accounts);
        let ops = (0..rng.below(4) as usize)
            .map(|i| random_op(&mut rng, i, &accounts))
            .collect();
        let body = TxBody {
            nonce: rng.next(),
            ops,
        };
        let tx = Tx {
            body: body.clone(),
            auth: Auth {
                public_key: Box::new(rng.bytes(PUBLIC_KEY_LEN).try_into().unwrap()),
                sig: Box::new(rng.bytes(SIGNATURE_LEN).try_into().unwrap()),
            },
        };
        let inputs = [
            Input::L2Tx {
                tx: tx.clone(),
                results: vec![L1CallResult {
                    success: rng.chance(50),
                    return_data: rng.rbytes(5),
                }],
            },
            Input::L1Call {
                source: VAULT,
                target: BRIDGE,
                data: rng.rbytes(5),
            },
        ];
        let cd = encode_inputs(&inputs[..rng.below(3) as usize]);
        let d = Domain {
            chain_id: rng.next(),
            registry: Address([rng.next() as u8; 20]),
            rollup_id: rng.next(),
        };
        let wit = encode_witness(&d, [7; 32], POSTER, &st, &cd);

        // round trips
        assert_eq!(Trie::decode(&st.trie.encode()).unwrap().encode(), st.trie.encode());
        assert_eq!(TxBody::decode(&body.encode()).unwrap(), body);
        assert_eq!(Tx::decode(&tx.encode()).unwrap(), tx);
        assert_eq!(encode_inputs(&decode_inputs(&cd).unwrap()), cd);

        // injectivity under mutation: whatever decodes re-encodes to the very same bytes
        let seed = match case % 5 {
            0 => st.trie.encode(),
            1 => body.encode(),
            2 => tx.encode(),
            3 => cd.clone(),
            _ => wit.clone(),
        };
        let m = mutate(&mut rng, seed);
        if let Ok(t) = Trie::decode(&m) {
            assert_eq!(t.encode(), m);
            decoded[0] += 1;
        }
        if let Ok(b) = TxBody::decode(&m) {
            assert_eq!(b.encode(), m);
            decoded[1] += 1;
        }
        if let Ok(t) = Tx::decode(&m) {
            assert_eq!(t.encode(), m);
            decoded[2] += 1;
        }
        if let Ok(i) = decode_inputs(&m) {
            assert_eq!(encode_inputs(&i), m);
            decoded[3] += 1;
        }
        if let Ok(w) = decode_witness(&m) {
            assert_eq!(
                encode_witness(&w.domain, w.vkey, w.poster, &w.pre_state, w.call_data),
                m
            );
            decoded[4] += 1;
        }
    }
    assert!(decoded.iter().all(|&n| n > 20), "coverage {decoded:?}");
}

// ---------------------------------------------------------------- batches

fn three(sig: &str, a: Address, b: Address, x: u64) -> Vec<u8> {
    call_addr_addr_u256(sig, a, b, u(x))
}

/// A small alphabet of L1→L2 calls so that identical call hashes and root cycles are common.
fn random_l1_input(rng: &mut Rng, x: Address, y: Address) -> Input {
    let t = TOKENS[0];
    let (source, target, data) = match rng.below(9) {
        0 | 1 => (VAULT, BRIDGE, three("mint(address,address,uint256)", t, x, 1)),
        2 | 3 => (VAULT, BRIDGE, three("burn(address,address,uint256)", t, x, 1)),
        4 => (x, LEDGER, three("transfer(address,address,uint256)", t, y, 1)),
        5 => (y, LEDGER, three("transfer(address,address,uint256)", t, x, 1)),
        6 => {
            let mut d = selector("balanceOf(address,address)").to_vec();
            d.extend(word_address(t));
            d.extend(word_address(x));
            (x, LEDGER, d)
        }
        7 => (x, BRIDGE, three("mint(address,address,uint256)", t, x, 1)), // unauthorized: fails
        _ => (VAULT, LEDGER, vec![1, 2, 3, 4]),                            // unknown selector: fails
    };
    Input::L1Call {
        source,
        target,
        data,
    }
}

/// Builds a random batch: a few L2 transfer txs (immediate), then deferred L1 calls.
fn random_batch(rng: &mut Rng, keys: &[Signer]) -> (State, Vec<u8>, BatchOutput) {
    let (x, y) = (Address([0x01; 20]), Address([0x02; 20]));
    let mut pre = State::new(Config { vault_l1: VAULT });
    for k in keys {
        assert!(pre.mint(TOKENS[0], k.address(), u(50)).unwrap());
    }
    assert!(pre.mint(TOKENS[0], x, u(1)).unwrap());
    let mut start = pre.clone();
    start.touched = Some(BTreeSet::new()); // recorder on: out.post_state.touched = witness keys
    let mut b = BatchBuilder::new(start, DOM);
    for i in 0..rng.below(3) {
        let k = &keys[i as usize % keys.len()];
        let body = TxBody {
            nonce: b.state().nonce(k.address()).unwrap(),
            ops: vec![Op::Transfer {
                token: TOKENS[0],
                to: rng.pick(&[x, y]),
                amount: Value::Literal(u(rng.below(3))),
            }],
        };
        let tx = k.sign(&DOM, VAULT, body);
        assert!(matches!(b.try_tx(&tx, &[]).unwrap(), TxOutcome::Done { .. }));
        b.push_tx(tx, vec![]).unwrap();
    }
    for _ in 0..rng.below(9) {
        let Input::L1Call {
            source,
            target,
            data,
        } = random_l1_input(rng, x, y)
        else {
            unreachable!()
        };
        b.push_l1_call(source, target, data);
    }
    let (cd, out) = b.finish();
    (pre, cd, out)
}

fn check_entry_shape(out: &BatchOutput) {
    for (i, e) in out.entries.iter().enumerate() {
        assert_eq!(e.rollupUpdates.len(), 1);
        let ru = &e.rollupUpdates[0];
        assert_eq!(ru.rollupId, RID);
        assert_eq!(ru.currentRoot, out.roots[i]);
        assert_eq!(ru.newRoot, out.roots[i + 1]);
        assert_eq!(e.destinationRollupId, RID);
        assert!(e.expectedL1ToL2Calls.is_empty());
        let immediate = i < out.immediate_count;
        assert_eq!(e.proxyEntryHash == B256::ZERO, immediate);
        if immediate {
            assert!(e.success && e.returnData.is_empty());
        } else {
            assert!(e.l2ToL1Calls.is_empty());
            if !e.success {
                assert_eq!(ru.currentRoot, ru.newRoot, "failing entry must not move the root");
            }
        }
        for c in &e.l2ToL1Calls {
            assert_eq!(c.sourceRollupId, RID);
            assert!(!c.isStatic && c.gas == 0 && c.value.is_zero() && c.revertNextNCalls == 0);
        }
    }
}

#[test]
fn builder_execute_prove_agree() {
    let mut rng = Rng(0x5EC0_1234_ABCD_0004);
    let keys = signers();
    for _ in 0..60 {
        let (pre, cd, out) = random_batch(&mut rng, &keys);
        check_entry_shape(&out);
        assert_eq!(out.roots[0], B256::from(state_root(&pre)));
        assert_eq!(*out.roots.last().unwrap(), B256::from(state_root(&out.post_state)));
        let again = execute_batch(&pre, &DOM, &cd).unwrap();
        assert_eq!(again, out);
        let vkey = [9u8; 32];
        let pih = prove(&encode_witness(&DOM, vkey, POSTER, &pre, &cd)).unwrap();
        assert_eq!(B256::from(pih), public_inputs_hash(RID, &out.entries, &cd, B256::from(vkey), POSTER));
        // the minimal witness (recorded keys) proves the same hash, with the same entries
        let keys: Vec<_> = out.post_state.touched.iter().flatten().copied().collect();
        let w = pre.clone().witness(&keys);
        assert_eq!(execute_batch(&w, &DOM, &cd).unwrap().entries, out.entries);
        assert_eq!(prove(&encode_witness(&DOM, vkey, POSTER, &w, &cd)).unwrap(), pih);
        // the attested hash binds the rollup id, the vkey and the poster
        assert_ne!(prove(&encode_witness(&dom(RID + 1), vkey, POSTER, &pre, &cd)).ok(), Some(pih));
        assert_ne!(prove(&encode_witness(&DOM, [8; 32], POSTER, &pre, &cd)).unwrap(), pih);
        assert_ne!(prove(&encode_witness(&DOM, vkey, VAULT, &pre, &cd)).unwrap(), pih);
        // and the pre-state (unless the batch is empty, which has no entries to pin)
        let mut other = pre.clone();
        assert!(other.mint(TOKENS[1], VAULT, u(1)).unwrap());
        let p2 = prove(&encode_witness(&DOM, vkey, POSTER, &other, &cd));
        if !out.entries.is_empty() {
            assert_ne!(p2.ok(), Some(pih));
        }
    }
}

/// EEZ's consumption rules (EEZ.sol @ bd8e195 `postAndVerifyBatch` steps 5–8,
/// `_consumeAndExecuteEntry`, `_findMatchingEntry`, `_entryMatches`, `_executeEntry`) for a
/// single-rollup batch, and the follower's `ExecutionConsumed` → `effective` rule.
/// Returns `None` if the post itself reverts (`AllImmediateL2TxsFailed`).
fn eez_model(
    entries: &[ExecutionEntry],
    imm: usize,
    pre_root: B256,
    skip: &[bool],
    attempts: &[B256],
) -> Option<(Vec<bool>, B256)> {
    let mut live = pre_root;
    let mut effective = vec![false; entries.len()];
    let mut any = false;
    for i in 0..imm {
        let ru = &entries[i].rollupUpdates[0];
        if !skip[i] && ru.currentRoot == live {
            live = ru.newRoot;
            effective[i] = true;
            any = true;
        }
    }
    if imm > 0 && !any {
        return None;
    }
    let queue = &entries[imm..];
    let mut cursor = 0;
    let mut consumed = BTreeSet::new();
    for h in attempts {
        let found = (cursor..queue.len())
            .find(|&j| queue[j].proxyEntryHash == *h && queue[j].rollupUpdates[0].currentRoot == live);
        let Some(j) = found else { continue }; // ExecutionNotFound: the L1 call reverts
        if !queue[j].success {
            continue; // verified, then reverted with returnData: cursor and root roll back
        }
        cursor = j + 1;
        live = queue[j].rollupUpdates[0].newRoot;
        consumed.insert((*h, j));
    }
    // follower: deferred entry j took effect iff ExecutionConsumed(hash, rid, j - imm)
    for (j, e) in queue.iter().enumerate() {
        effective[imm + j] = consumed.contains(&(e.proxyEntryHash, j));
    }
    Some((effective, live))
}

#[test]
fn replay_matches_eez_queue_model() {
    let mut rng = Rng(0x5EC0_1234_ABCD_0005);
    let keys = signers();
    let (mut checked, mut nontrivial) = (0, 0);
    for _ in 0..120 {
        let (pre, cd, out) = random_batch(&mut rng, &keys);
        let imm = out.immediate_count;
        for _ in 0..25 {
            let skip: Vec<bool> = (0..imm).map(|_| rng.chance(25)).collect();
            let mut attempts: Vec<B256> = (0..rng.below(2 * out.entries.len() as u64 + 2))
                .map(|_| {
                    if out.entries.len() > imm && rng.chance(90) {
                        out.entries[imm + rng.below((out.entries.len() - imm) as u64) as usize].proxyEntryHash
                    } else {
                        B256::repeat_byte(0x99)
                    }
                })
                .collect();
            if rng.chance(30) {
                // honest order: every deferred entry attempted once, in batch order
                attempts = out.entries[imm..].iter().map(|e| e.proxyEntryHash).collect();
            }
            let Some((effective, live)) = eez_model(&out.entries, imm, out.roots[0], &skip, &attempts) else {
                continue;
            };
            let st = replay(&pre, &DOM, &cd, &effective)
                .unwrap_or_else(|e| panic!("replay rejected an EEZ-reachable outcome {effective:?}: {e:?}"));
            assert_eq!(B256::from(state_root(&st)), live, "replay diverges from EEZ for {effective:?}");
            checked += 1;
            let prefix = effective.iter().position(|e| !e).unwrap_or(effective.len());
            if effective[prefix..].iter().any(|&e| e) {
                nontrivial += 1;
            }
        }
    }
    assert!(checked > 1000 && nontrivial > 100, "coverage {checked} / {nontrivial}");
}

/// Mint then burn of the same amount restores the exact state, hence the exact root, when the
/// keys already existed; a first-time key stays as a zero leaf, so the root does not cycle.
#[test]
fn root_cycles_after_mint_then_burn() {
    let x = Address([0x01; 20]);
    let mut pre = State::new(Config { vault_l1: VAULT });
    for (fresh, want_cycle) in [(true, false), (false, true)] {
        let mut b = BatchBuilder::new(pre.clone(), DOM);
        b.push_l1_call(VAULT, BRIDGE, three("mint(address,address,uint256)", TOKENS[0], x, 10));
        b.push_l1_call(VAULT, BRIDGE, three("burn(address,address,uint256)", TOKENS[0], x, 10));
        let (_, out) = b.finish();
        assert_eq!(out.roots[0] == out.roots[2], want_cycle, "fresh keys: {fresh}");
        assert_ne!(out.roots[0], out.roots[1]);
        pre = out.post_state; // x's balance and the supply now exist (as zero leaves)
    }
}

/// A witness with one needed path removed (made opaque) cannot prove anything: `prove` fails
/// with `MissingWitness`, never with a different hash or an "invalid tx".
#[test]
fn insufficient_witness_fails_prove() {
    let mut rng = Rng(0x5EC0_1234_ABCD_0007);
    let keys = signers();
    let mut checked = 0;
    for _ in 0..40 {
        let (mut pre, cd, out) = random_batch(&mut rng, &keys);
        let touched: Vec<_> = out.post_state.touched.iter().flatten().copied().collect();
        for drop in 0..touched.len() {
            let mut fewer = touched.clone();
            let k = fewer.remove(drop);
            let w = pre.witness(&fewer);
            if w.trie.get(k).is_ok() {
                continue; // k's path is still fully present through another key's path
            }
            let r = prove(&encode_witness(&DOM, [1; 32], POSTER, &w, &cd));
            assert!(matches!(r, Err(BatchError::MissingWitness { .. })), "{r:?}");
            checked += 1;
        }
        // the empty witness (root only) fails for any batch that touches the state
        if !touched.is_empty() {
            let w = pre.witness(&[]);
            let r = prove(&encode_witness(&DOM, [1; 32], POSTER, &w, &cd));
            assert!(matches!(r, Err(BatchError::MissingWitness { .. })), "{r:?}");
        }
    }
    assert!(checked > 50, "coverage {checked}");
}

#[test]
fn prove_never_panics_on_mutated_witnesses() {
    let mut rng = Rng(0x5EC0_1234_ABCD_0006);
    let keys = signers();
    let (pre, cd, _) = random_batch(&mut rng, &keys);
    let wit = encode_witness(&DOM, [1; 32], POSTER, &pre, &cd);
    for _ in 0..3000 {
        let m = mutate(&mut rng, wit.clone());
        let _ = prove(&m);
        let _ = execute_batch(&pre, &DOM, &m);
    }
}

/// E1 (see contracts/test/Security.t.sol `test_E1_*`): a verbatim re-post of an old deferred-only
/// batch in a later block would make the follower (which re-executes the posted `callData` on its
/// CURRENT state and requires the posted entries) stop for good. Binding the poster makes L1 reject
/// such a re-post; this pins why the follower must keep treating it as fatal: an old batch
/// re-executed on a later state yields different entries.
#[test]
fn replayed_old_batch_does_not_match_on_current_state() {
    let x = Address([0x01; 20]);
    let pre = State::new(Config { vault_l1: VAULT });
    let mut b1 = BatchBuilder::new(pre.clone(), DOM);
    b1.push_l1_call(VAULT, BRIDGE, three("mint(address,address,uint256)", TOKENS[0], x, 10));
    let (cd1, out1) = b1.finish();
    // batch 1 took effect; a later batch moves the state on
    let mut b2 = BatchBuilder::new(out1.post_state.clone(), DOM);
    b2.push_l1_call(VAULT, BRIDGE, three("mint(address,address,uint256)", TOKENS[0], x, 1));
    let (_, out2) = b2.finish();
    // a third party re-posts batch 1 (valid signature, accepted on L1)
    let rederived = execute_batch(&out2.post_state, &DOM, &cd1).unwrap();
    assert_ne!(rederived.entries, out1.entries, "follower would stop: entries != execute_batch(callData)");
    // whereas on the state it was built on, it re-derives exactly
    assert_eq!(execute_batch(&pre, &DOM, &cd1).unwrap().entries, out1.entries);
}
