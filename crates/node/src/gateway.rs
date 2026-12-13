//! The wallet UI can request only these test-token actions. The attester constructs the
//! expected input independently, using its own deployment and pinned on-chain reads.
use crate::calls::{call_words, round_trip_at_quote, word_addr, word_u256};
use crate::l1::{Deployment, as_addr, as_b256, root_of, to_l1, to_l2};
use alloy_primitives::{Address, B256, U256};
use anyhow::{Context, Result, bail, ensure};
use mini_codec::{ProofSystemBatchPerVerificationEntries as Batch, SolCall};
use mini_core::{Input, Witness};
use mini_stf::{BRIDGE, L1CallResult, LEDGER, Tx, TxBody, crypto::address_of, crypto::signing::Signer};
use serde_json::Value;

pub struct Plan {
    pub action: String,
    pub recipient: Address,
    pub amount: U256,
    pub quote: U256,
    pub root: B256,
    pub gateway: Address,
}

impl Plan {
    /// 'snapshot' is fetched by the server, never taken from a submitted witness.
    pub fn from_snapshot(d: &Deployment, snapshot: &Value, intent: &Value) -> Result<Self> {
        let amount = U256::from_str_radix(intent["amount"].as_str().context("missing amount")?, 10)?;
        ensure!(!amount.is_zero() && amount <= U256::from(10u128.pow(24)), "invalid amount");
        let action = intent["kind"].as_str().context("missing kind")?;
        let recipient = match action {
            "deposit" | "swap" => as_addr(&intent["user"])?,
            "fund" | "demo" => as_addr(&snapshot["demo"])?,
            _ => bail!("unsupported action"),
        };
        ensure!(!recipient.is_zero(), "missing recipient");
        let quote = if matches!(action, "demo" | "swap") {
            let n = U256::from_str_radix(snapshot["quote"].as_str().context("missing quote")?, 10)?;
            ensure!(!n.is_zero(), "zero output");
            ensure!(intent["quote"] == n.to_string(), "Pool price changed. Refresh the quote.");
            n
        } else {
            U256::ZERO
        };
        Ok(Self {
            action: action.to_string(),
            recipient,
            amount,
            quote,
            root: as_b256(&snapshot["root"])?,
            gateway: as_addr(&d.json["gateway"])?,
        })
    }

    fn ops(&self, d: &Deployment) -> Result<Vec<mini_stf::Op>> {
        round_trip_at_quote(&d.json, to_l2(self.recipient), self.amount, 100, self.quote)
    }

    pub fn signed(&self, d: &Deployment, signer: &Signer, nonce: u64) -> Result<Option<Tx>> {
        if self.action != "swap" {
            return Ok(None);
        }
        ensure!(to_l1(signer.address()) == self.recipient, "wallet L2 account mismatch");
        Ok(Some(signer.sign(&d.domain(), to_l2(d.vault), TxBody { nonce, ops: self.ops(d)? })))
    }

    pub fn inputs(&self, d: &Deployment, tx: Option<Tx>) -> Result<Vec<Input>> {
        let a = as_addr(&d.json["tokenA"])?;
        let b = as_addr(&d.json["tokenB"])?;
        let who = word_addr(self.recipient);
        let read = |token| Input::L1Call {
            source: to_l2(self.recipient),
            target: LEDGER,
            data: call_words("balanceOf(address,address)", &[word_addr(token), who]),
        };
        let bridge = |sig, token, amount| Input::L1Call {
            source: to_l2(d.vault),
            target: BRIDGE,
            data: call_words(sig, &[word_addr(token), who, word_u256(amount)]),
        };
        const MINT: &str = "mint(address,address,uint256)";
        Ok(match self.action.as_str() {
            "deposit" | "fund" => vec![bridge(MINT, a, self.amount)],
            "demo" => vec![
                read(a),
                bridge("burn(address,address,uint256)", a, self.amount),
                bridge(MINT, b, self.quote),
                read(b),
            ],
            "swap" => {
                let tx = tx.context("missing signed swap")?;
                ensure!(to_l1(address_of(&tx.auth.public_key)) == self.recipient, "wrong account");
                ensure!(tx.body.ops == self.ops(d)?, "unexpected swap operations");
                let results = [U256::ONE, U256::ONE, self.quote, U256::ONE, self.quote]
                    .into_iter()
                    .map(|n| L1CallResult { success: true, return_data: word_u256(n).to_vec() })
                    .collect();
                vec![Input::L2Tx { tx, results }]
            }
            _ => bail!("unsupported plan"),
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
        Ok(match self.action.as_str() {
            "deposit" | "fund" => {
                mini_codec::postAndDepositCall { batch, recipient: self.recipient, amount }.abi_encode()
            }
            "demo" => mini_codec::postAndSwapCall {
                batch,
                amount,
                minOut: self.quote.checked_mul(U256::from(99)).context("quote overflow")? / U256::from(100),
            }
            .abi_encode(),
            "swap" => mini_codec::postSwapCall { batch }.abi_encode(),
            _ => bail!("unsupported plan"),
        })
    }
}

pub fn decode(bytes: &[u8]) -> Result<Witness<'_>> {
    ensure!(bytes.len() <= 32 * 1024, "witness too large");
    mini_core::decode_witness(bytes).map_err(|_| anyhow::anyhow!("invalid witness"))
}
