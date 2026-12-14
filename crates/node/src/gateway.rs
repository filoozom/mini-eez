//! The wallet UI can request only these test-token actions. The attester constructs the
//! expected input independently, using its own deployment and pinned on-chain reads.
use crate::calls::{call_words, round_trip_at_quote, word_addr, word_u256};
use crate::l1::{Deployment, as_addr, as_b256, root_of, to_l1, to_l2};
use alloy_primitives::{Address, B256, U256};
use anyhow::{Context, Result, bail, ensure};
use mini_codec::{ProofSystemBatchPerVerificationEntries as Batch, SolCall};
use mini_core::{Input, Witness};
use mini_stf::{BRIDGE, L1CallResult, LEDGER, Op, State, Tx, TxBody, crypto::address_of, crypto::signing::Signer};
use serde_json::{Value, json};

#[derive(Clone, Copy)]
enum Action {
    Deposit,
    ContractSwap,
    Swap,
    Transfer { token: Address, to: Address },
    Pay { token: Address, to: Address },
    TopUp { token: Address, first: Address, second: Address, a: U256, b: U256 },
}

pub struct Plan {
    action: Action,
    account: Address,
    amount: U256,
    quote: U256,
    pub root: B256,
    pub gateway: Address,
}

impl Plan {
    /// 'snapshot' is fetched by the server, never taken from a submitted witness.
    pub fn from_snapshot(d: &Deployment, snapshot: &Value, intent: &Value, state: &State) -> Result<Self> {
        let amount = U256::from_str_radix(intent["amount"].as_str().context("missing amount")?, 10)?;
        let limit = U256::from(10u128.pow(24));
        ensure!(!amount.is_zero() && amount <= limit, "invalid amount");
        let root = as_b256(&snapshot["root"])?;
        ensure!(root_of(state) == root, "State changed. Refresh and retry.");
        let mut gateway = as_addr(&d.json["gateway"])?;
        let (action, account) = match intent["kind"].as_str() {
            Some("deposit") => (Action::Deposit, as_addr(&intent["user"])?),
            Some("fund") => (Action::Deposit, as_addr(&snapshot["demo"])?),
            Some("demo") => (Action::ContractSwap, as_addr(&snapshot["demo"])?),
            Some("swap") => (Action::Swap, as_addr(&intent["user"])?),
            Some(kind @ ("transfer" | "pay" | "topup")) => {
                let sender = as_addr(&intent["user"])?;
                let token = match intent["token"].as_str() {
                    Some("A") => as_addr(&d.json["tokenA"])?,
                    Some("B") => as_addr(&d.json["tokenB"])?,
                    _ => bail!("Choose token A or B."),
                };
                let deployment = d.json.as_object().context("missing deployment")?;
                let recipient = |field: &str| -> Result<Address> {
                    let to = checked_address(&intent[field])?;
                    let owner = &intent[if field == "to" { "owner" } else { "secondOwner" }];
                    if !owner.is_null() {
                        ensure!(to == d.wallet_account(checked_address(owner)?)?, "recipient proxy mismatch");
                    }
                    ensure!(to != sender, "Use a different L2 account as the recipient.");
                    ensure!(
                        ![BRIDGE, LEDGER].contains(&to_l2(to))
                            && to != d.proxy_of(to_l2(sender))
                            && as_addr(&snapshot["demo"]).ok() != Some(to)
                            && as_addr(&snapshot["wallet"]).ok() != Some(to)
                            && !deployment.values().any(|v| as_addr(v).ok() == Some(to)),
                        "This address is reserved. Choose a MinEEZ address or a wallet proxy."
                    );
                    Ok(to)
                };
                let to = recipient("to")?;
                let action = if kind == "transfer" {
                    Action::Transfer { token, to }
                } else {
                    gateway = as_addr(&d.json["payments"])?;
                    let wallet = as_addr(&snapshot["wallet"])?;
                    ensure!(!wallet.is_zero() && sender == d.wallet_account(wallet)?, "wrong wallet proxy");
                    if kind == "pay" {
                        Action::Pay { token, to }
                    } else {
                        let second = recipient("second")?;
                        ensure!(to != second, "Choose two different recipients.");
                        let balance = |owner| {
                            state.balance(to_l2(token), to_l2(owner)).map_err(|_| anyhow::anyhow!("missing balance"))
                        };
                        let deficit = |owner| -> Result<U256> {
                            let n = balance(owner)?;
                            ensure!(n < amount, "Both recipients must be below the target balance.");
                            Ok(amount - n)
                        };
                        let (a, b) = (deficit(to)?, deficit(second)?);
                        ensure!(a + b <= limit, "Total spend exceeds 1,000,000 tokens.");
                        ensure!(balance(sender)? >= a + b, "Insufficient wallet proxy balance for both payments.");
                        for (key, n) in [("firstAmount", a), ("secondAmount", b), ("maxSpend", a + b)] {
                            ensure!(
                                intent[key].is_null() || intent[key] == n.to_string(),
                                "Top-up amounts changed. Review again."
                            );
                        }
                        Action::TopUp { token, first: to, second, a, b }
                    }
                };
                (action, sender)
            }
            _ => bail!("unsupported action"),
        };
        ensure!(!account.is_zero(), "missing account");
        let quote = if matches!(action, Action::ContractSwap | Action::Swap) {
            let n = U256::from_str_radix(snapshot["quote"].as_str().context("missing quote")?, 10)?;
            ensure!(!n.is_zero(), "zero output");
            ensure!(intent["quote"] == n.to_string(), "Pool price changed. Refresh the quote.");
            n
        } else {
            U256::ZERO
        };
        Ok(Self { action, account, amount, quote, root, gateway })
    }

    /// Validate the intent for display without producing a signature or witness.
    pub fn review_transfer(&self, signer: &Signer) -> Result<Value> {
        match self.action {
            Action::Transfer { to, .. } => {
                ensure!(to_l1(signer.address()) == self.account, "wallet L2 account mismatch");
                Ok(json!({"to":to.to_checksum(None)}))
            }
            Action::Pay { to, .. } => Ok(json!({"to":to.to_checksum(None)})),
            Action::TopUp { first, second, a, b, .. } => Ok(json!({
                "to":first.to_checksum(None),"second":second.to_checksum(None),
                "firstAmount":a.to_string(),"secondAmount":b.to_string(),"maxSpend":(a+b).to_string()
            })),
            _ => bail!("expected a transfer"),
        }
    }

    fn ops(&self, d: &Deployment) -> Result<Vec<Op>> {
        match self.action {
            Action::Transfer { token, to } => Ok(vec![Op::Transfer {
                token: to_l2(token),
                to: to_l2(to),
                amount: mini_stf::Value::Literal(self.amount),
            }]),
            Action::Swap => round_trip_at_quote(&d.json, to_l2(self.account), self.amount, 100, self.quote),
            _ => bail!("expected an L2 transaction"),
        }
    }

    pub fn signed(&self, d: &Deployment, signer: &Signer, nonce: u64) -> Result<Option<Tx>> {
        if !matches!(self.action, Action::Swap | Action::Transfer { .. }) {
            return Ok(None);
        }
        ensure!(to_l1(signer.address()) == self.account, "wallet L2 account mismatch");
        Ok(Some(signer.sign(&d.domain(), to_l2(d.vault), TxBody { nonce, ops: self.ops(d)? })))
    }

    pub fn inputs(&self, d: &Deployment, tx: Option<Tx>) -> Result<Vec<Input>> {
        let a = as_addr(&d.json["tokenA"])?;
        let b = as_addr(&d.json["tokenB"])?;
        let who = word_addr(self.account);
        let read = |token, owner| Input::L1Call {
            source: to_l2(self.account),
            target: LEDGER,
            data: call_words("balanceOf(address,address)", &[word_addr(token), word_addr(owner)]),
        };
        let pay = |token, to, amount| Input::L1Call {
            source: to_l2(self.account),
            target: LEDGER,
            data: call_words(
                "transfer(address,address,uint256)",
                &[word_addr(token), word_addr(to), word_u256(amount)],
            ),
        };
        let bridge = |sig, token, amount| Input::L1Call {
            source: to_l2(d.vault),
            target: BRIDGE,
            data: call_words(sig, &[word_addr(token), who, word_u256(amount)]),
        };
        const MINT: &str = "mint(address,address,uint256)";
        Ok(match self.action {
            Action::Deposit => vec![bridge(MINT, a, self.amount)],
            Action::ContractSwap => vec![
                read(a, self.account),
                bridge("burn(address,address,uint256)", a, self.amount),
                bridge(MINT, b, self.quote),
                read(b, self.account),
            ],
            Action::Pay { token, to } => vec![pay(token, to, self.amount)],
            Action::TopUp { token, first, second, a, b } => vec![
                read(token, self.account),
                read(token, first),
                read(token, second),
                pay(token, first, a),
                pay(token, second, b),
                read(token, first),
                read(token, second),
                read(token, self.account),
            ],
            Action::Swap | Action::Transfer { .. } => {
                let tx = tx.context("missing signed L2 transaction")?;
                ensure!(to_l1(address_of(&tx.auth.public_key)) == self.account, "wrong account");
                ensure!(tx.body.ops == self.ops(d)?, "unexpected L2 operations");
                let results = if matches!(self.action, Action::Swap) {
                    [U256::ONE, U256::ONE, self.quote, U256::ONE, self.quote]
                        .into_iter()
                        .map(|n| L1CallResult { success: true, return_data: word_u256(n).to_vec() })
                        .collect()
                } else {
                    Vec::new()
                };
                vec![Input::L2Tx { tx, results }]
            }
        })
    }

    /// Check every byte of the proposed call data against the fixed action. mini-core then
    /// verifies the ML-DSA signature, nonce, balances, module authority and trie paths.
    pub fn validate(&self, d: &Deployment, w: &Witness<'_>) -> Result<mini_core::BatchOutput> {
        ensure!(
            w.domain == d.domain()
                && w.vkey == d.vkey.0
                && to_l1(w.poster) == self.gateway
                && to_l1(w.pre_state.config.vault_l1) == d.vault,
            "wrong rollup, vault, vkey or poster"
        );
        ensure!(root_of(&w.pre_state) == self.root, "State changed. Refresh and retry.");
        let mut entries = mini_core::decode_inputs(w.call_data)?;
        let tx = match entries.pop() {
            Some(Input::L2Tx { tx, .. }) => Some(tx),
            _ => None,
        };
        ensure!(mini_core::encode_inputs(&self.inputs(d, tx)?) == w.call_data, "unexpected calls or return values");
        let out = mini_core::execute_batch(&w.pre_state, &w.domain, w.call_data)?;
        ensure!(out.entries.iter().all(|e| e.success), "a call would fail");
        Ok(out)
    }

    pub fn encode(&self, batch: Batch) -> Result<Vec<u8>> {
        let amount = self.amount;
        Ok(match self.action {
            Action::Deposit => mini_codec::postAndDepositCall { batch, recipient: self.account, amount }.abi_encode(),
            Action::ContractSwap => mini_codec::postAndSwapCall {
                batch,
                amount,
                minOut: self.quote.checked_mul(U256::from(99)).context("quote overflow")? / U256::from(100),
            }
            .abi_encode(),
            // The deployed postSwap entry point accepts one immediate signed L2 transaction.
            // A transfer has no outgoing calls and no return data from an L1 pool.
            Action::Swap | Action::Transfer { .. } => mini_codec::postSwapCall { batch }.abi_encode(),
            Action::Pay { token, to } => mini_codec::payCall { batch, token, to, amount }.abi_encode(),
            Action::TopUp { token, first, second, a, b } => {
                mini_codec::topUpPairCall { batch, token, first, second, target: amount, maxSpend: a + b }.abi_encode()
            }
        })
    }
}

pub fn checked_address(value: &Value) -> Result<Address> {
    let text = value.as_str().context("Enter a full address.")?;
    let to = as_addr(value).context("Enter a valid address.")?;
    ensure!(!to.is_zero(), "The zero address cannot receive tokens.");
    ensure!(
        text == to.to_checksum(None) || text == format!("{to:#x}"),
        "Invalid address checksum. Copy the full address again."
    );
    Ok(to)
}

pub fn decode(bytes: &[u8]) -> Result<Witness<'_>> {
    ensure!(bytes.len() <= 32 * 1024, "witness too large");
    mini_core::decode_witness(bytes).map_err(|_| anyhow::anyhow!("invalid witness"))
}
