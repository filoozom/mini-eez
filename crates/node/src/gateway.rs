//! The wallet UI can request only these test-token actions. The attester constructs the
//! expected input independently, using its own deployment and pinned on-chain reads.
use crate::calls::{call_words, round_trip_at_quote, word_addr, word_u256};
use crate::l1::{Deployment, as_addr, as_b256, root_of, to_l1, to_l2};
use alloy_primitives::{Address, B256, U256};
use anyhow::{Context, Result, bail, ensure};
use mini_codec::{ProofSystemBatchPerVerificationEntries as Batch, SolCall};
use mini_core::{Input, Witness};
use mini_stf::{BRIDGE, L1CallResult, LEDGER, Op, Tx, TxBody, crypto::address_of, crypto::signing::Signer};
use serde_json::Value;

#[derive(Clone, Copy)]
enum Action {
    Deposit,
    ContractSwap,
    Swap,
    Transfer { token: Address, to: Address },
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
    pub fn from_snapshot(d: &Deployment, snapshot: &Value, intent: &Value) -> Result<Self> {
        let amount = U256::from_str_radix(intent["amount"].as_str().context("missing amount")?, 10)?;
        ensure!(!amount.is_zero() && amount <= U256::from(10u128.pow(24)), "invalid amount");
        let (action, account) = match intent["kind"].as_str() {
            Some("deposit") => (Action::Deposit, as_addr(&intent["user"])?),
            Some("fund") => (Action::Deposit, as_addr(&snapshot["demo"])?),
            Some("demo") => (Action::ContractSwap, as_addr(&snapshot["demo"])?),
            Some("swap") => (Action::Swap, as_addr(&intent["user"])?),
            Some("transfer") => {
                let sender = as_addr(&intent["user"])?;
                let token = match intent["token"].as_str() {
                    Some("A") => as_addr(&d.json["tokenA"])?,
                    Some("B") => as_addr(&d.json["tokenB"])?,
                    _ => bail!("Choose token A or B."),
                };
                let text = intent["to"].as_str().context("Enter a MinEEZ L2 address.")?;
                let to = as_addr(&intent["to"]).context("Enter a valid MinEEZ L2 address.")?;
                ensure!(
                    text == to.to_checksum(None) || text == format!("{to:#x}"),
                    "Invalid address checksum. Copy the full L2 address again."
                );
                ensure!(to != sender, "Use a different L2 account as the recipient.");
                let deployment = d.json.as_object().context("missing deployment")?;
                ensure!(
                    !to.is_zero()
                        && ![BRIDGE, LEDGER].contains(&to_l2(to))
                        && as_addr(&snapshot["demo"]).ok() != Some(to)
                        && !deployment.values().any(|v| as_addr(v).ok() == Some(to)),
                    "This address is reserved. Copy the recipient’s MinEEZ L2 address."
                );
                (Action::Transfer { token, to }, sender)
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
        Ok(Self {
            action,
            account,
            amount,
            quote,
            root: as_b256(&snapshot["root"])?,
            gateway: as_addr(&d.json["gateway"])?,
        })
    }

    /// Validate the intent for display without producing a signature or witness.
    pub fn review_transfer(&self, signer: &Signer) -> Result<Address> {
        ensure!(to_l1(signer.address()) == self.account, "wallet L2 account mismatch");
        let Action::Transfer { to, .. } = self.action else { bail!("expected a transfer") };
        Ok(to)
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
        let read = |token| Input::L1Call {
            source: to_l2(self.account),
            target: LEDGER,
            data: call_words("balanceOf(address,address)", &[word_addr(token), who]),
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
                read(a),
                bridge("burn(address,address,uint256)", a, self.amount),
                bridge(MINT, b, self.quote),
                read(b),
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
        })
    }
}

pub fn decode(bytes: &[u8]) -> Result<Witness<'_>> {
    ensure!(bytes.len() <= 32 * 1024, "witness too large");
    mini_core::decode_witness(bytes).map_err(|_| anyhow::anyhow!("invalid witness"))
}
