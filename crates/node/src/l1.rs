//! L1 access: a blocking JSON-RPC client, hex helpers, deployments.json, EOA signing.

use alloy_consensus::{SignableTransaction, TxEip1559, TxEnvelope};
use alloy_eips::eip2718::Encodable2718;
use alloy_primitives::{Address, B256, Bytes, U256, hex, keccak256};
use anyhow::{Context, Result, anyhow, bail};
use k256::ecdsa::SigningKey;
use serde_json::{Value, json};
#[cfg(not(target_os = "wasi"))]
use std::time::Duration;

#[cfg(not(target_os = "wasi"))]
#[derive(Debug)]
struct RateLimited(Option<u64>);

#[cfg(not(target_os = "wasi"))]
impl std::fmt::Display for RateLimited {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RPC rate limited (HTTP 429)")
    }
}

#[cfg(not(target_os = "wasi"))]
impl std::error::Error for RateLimited {}

// ------------------------------------------------------------------ JSON-RPC client

#[derive(Clone)]
pub struct Rpc {
    #[cfg(not(target_os = "wasi"))]
    pub url: String,
    #[cfg(not(target_os = "wasi"))]
    agent: ureq::Agent,
    #[cfg(any(test, target_os = "wasi"))]
    pub transport: Option<std::sync::Arc<TestTransport>>,
}

#[cfg(any(test, target_os = "wasi"))]
pub type TestTransport = dyn Fn(&Value) -> Result<Value> + Send + Sync;

impl Rpc {
    #[cfg(not(target_os = "wasi"))]
    pub fn new(url: &str) -> Self {
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(30)))
            .user_agent(concat!("eez-mini/", env!("CARGO_PKG_VERSION")))
            .http_status_as_error(false)
            .build()
            .new_agent();
        Rpc {
            url: url.to_string(),
            agent,
            #[cfg(any(test, target_os = "wasi"))]
            transport: None,
        }
    }

    /// POSTs a raw JSON-RPC body (object or batch array) and returns the parsed reply. Transport
    /// failures (connection, timeout, non-JSON reply such as an HTTP 502 page) are retried twice:
    /// one composition makes hundreds of calls, so a flaky RPC would otherwise abort most of them.
    /// JSON-RPC error replies are returned as they are.
    pub fn raw(&self, body: &Value) -> Result<Value> {
        #[cfg(any(test, target_os = "wasi"))]
        if let Some(transport) = &self.transport {
            return transport(body);
        }
        #[cfg(target_os = "wasi")]
        bail!("no transport for browser RPC");
        #[cfg(not(target_os = "wasi"))]
        self.raw_with_retries(body)
    }

    #[cfg(not(target_os = "wasi"))]
    fn raw_with_retries(&self, body: &Value) -> Result<Value> {
        let mut r = self.raw_once(body);
        for i in 1..3 {
            let Err(error) = &r else { break };
            let delay = if let Some(RateLimited(after)) = error.downcast_ref() {
                let seconds = after.unwrap_or(2 * i).max(1);
                // Leave long or indefinite cooldowns to the operator.
                if seconds > 30 {
                    break;
                }
                Duration::from_secs(seconds)
            } else {
                Duration::from_millis(200 * i)
            };
            std::thread::sleep(delay);
            r = self.raw_once(body);
        }
        let method = body["method"].as_str().unwrap_or("batch");
        r.with_context(|| format!("RPC {method} failed"))
    }

    #[cfg(not(target_os = "wasi"))]
    fn raw_once(&self, body: &Value) -> Result<Value> {
        // Avoid including an operator's full URL (often an API key) or arbitrary HTML in
        // the node logs and in the RPC error messages forwarded to clients.
        let mut resp = self
            .agent
            .post(&self.url)
            .header("Accept", "application/json")
            // Use compact JSON for providers that require one request per line.
            .header("Content-Type", "application/json")
            .send(serde_json::to_vec(body)?)
            .context("RPC request failed")?;
        let status = resp.status();
        if status.as_u16() == 429 {
            let after = resp.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|n| n.parse().ok());
            return Err(RateLimited(after).into());
        }
        let text = resp.body_mut().with_config().limit(64 << 20).read_to_string()?;
        let reply: Value =
            serde_json::from_str(&text).with_context(|| format!("invalid JSON from RPC (HTTP {status})"))?;
        anyhow::ensure!(status.is_success() || reply.get("error").is_some(), "RPC returned HTTP {status}");
        Ok(reply)
    }

    pub fn call(&self, method: &str, params: Value) -> Result<Value> {
        let v = self.raw(&json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))?;
        if let Some(e) = v.get("error") {
            bail!("{method}: {e}");
        }
        anyhow::ensure!(v["id"] == 1, "{method}: mismatched reply id");
        v.get("result").cloned().with_context(|| format!("{method}: missing result"))
    }

    /// One HTTP round trip for several calls; results in call order.
    pub fn batch(&self, calls: &[(&str, Value)]) -> Result<Vec<Value>> {
        let body: Vec<Value> = calls
            .iter()
            .enumerate()
            .map(|(i, (m, p))| json!({"jsonrpc": "2.0", "id": i, "method": m, "params": p}))
            .collect();
        let reply = self.raw(&Value::Array(body))?;
        let arr = reply.as_array().ok_or_else(|| anyhow!("batch reply not an array: {reply}"))?;
        let mut out = vec![None; calls.len()];
        for r in arr {
            let i = r["id"].as_u64().ok_or_else(|| anyhow!("batch reply without id"))? as usize;
            if let Some(e) = r.get("error") {
                bail!("{}: {e}", calls.get(i).map(|c| c.0).unwrap_or("?"));
            }
            let slot = out.get_mut(i).context("bad batch id")?;
            anyhow::ensure!(slot.is_none(), "duplicate batch id {i}");
            *slot = Some(r.get("result").context("missing batch result")?.clone());
        }
        out.into_iter().collect::<Option<_>>().context("missing batch reply")
    }

    pub fn block_number(&self) -> Result<u64> {
        as_u64(&self.call("eth_blockNumber", json!([]))?)
    }

    pub fn block(&self, tag: &str) -> Result<Head> {
        let b = self.call("eth_getBlockByNumber", json!([tag, false]))?;
        if b.is_null() {
            bail!("block {tag} not found");
        }
        Ok(Head {
            number: as_u64(&b["number"])?,
            hash: as_b256(&b["hash"])?,
            timestamp: as_u64(&b["timestamp"])?,
            gas_limit: as_u64(&b["gasLimit"])?,
            base_fee: as_u64(&b["baseFeePerGas"]).unwrap_or(0),
            miner: as_addr(&b["miner"]).unwrap_or_default(),
            mix_hash: as_b256(&b["mixHash"]).unwrap_or_default(),
        })
    }

    pub fn block_hash(&self, n: u64) -> Result<B256> {
        Ok(self.block(&qty(n))?.hash)
    }

    pub fn receipt(&self, tx: B256) -> Result<Option<Value>> {
        let r = self.call("eth_getTransactionReceipt", json!([tx]))?;
        Ok((!r.is_null()).then_some(r))
    }

    pub fn eth_call(&self, to: Address, data: &[u8], block: &str) -> Result<Vec<u8>> {
        as_bytes(&self.call("eth_call", json!([{"to": to, "data": hex::encode_prefixed(data)}, block]))?)
    }

    pub fn send_raw(&self, raw: &[u8]) -> Result<B256> {
        as_b256(&self.call("eth_sendRawTransaction", json!([hex::encode_prefixed(raw)]))?)
    }
}

/// The L1 block the composer builds on.
#[derive(Clone, Debug)]
pub struct Head {
    pub number: u64,
    pub hash: B256,
    pub timestamp: u64,
    pub gas_limit: u64,
    pub base_fee: u64,
    pub miner: Address,
    pub mix_hash: B256,
}

// ------------------------------------------------------------------ hex helpers

pub fn qty(n: u64) -> String {
    format!("0x{n:x}")
}

fn s(v: &Value) -> Result<&str> {
    v.as_str().ok_or_else(|| anyhow!("expected a hex string, got {v}"))
}

pub fn as_u64(v: &Value) -> Result<u64> {
    let t = s(v)?;
    Ok(u64::from_str_radix(t.trim_start_matches("0x"), 16)?)
}

pub fn as_u256(v: &Value) -> Result<U256> {
    Ok(U256::from_str_radix(s(v)?.trim_start_matches("0x"), 16)?)
}

pub fn as_b256(v: &Value) -> Result<B256> {
    Ok(s(v)?.parse()?)
}

pub fn as_addr(v: &Value) -> Result<Address> {
    Ok(s(v)?.parse()?)
}

pub fn as_bytes(v: &Value) -> Result<Vec<u8>> {
    Ok(hex::decode(s(v)?)?)
}

// ------------------------------------------------------------------ deployments.json

/// What the node needs from `deployments.json` (written by `contracts/script/Deploy.s.sol`).
pub struct Deployment {
    pub json: Value,
    pub chain_id: u64,
    pub eez: Address,
    pub rollup_id: u64,
    pub registration_block: u64,
    pub vault: Address,
    pub proof_system: Address,
    pub vkey: B256,
    pub init_code_hash: B256,
    pub initial_root: B256,
    pub bridge_proxy: Address,
    pub ledger_proxy: Address,
}

impl Deployment {
    pub fn load(path: &str) -> Result<Self> {
        let text = std::fs::read_to_string(path).with_context(|| format!("read {path}"))?;
        Self::parse(&text)
    }

    pub fn parse(text: &str) -> Result<Self> {
        let j: Value = serde_json::from_str(text)?;
        let num = |k: &str| j[k].as_u64().ok_or_else(|| anyhow!("deployments.json: missing {k}"));
        let a = |k: &str| as_addr(&j[k]).with_context(|| format!("deployments.json: {k}"));
        let h = |k: &str| as_b256(&j[k]).with_context(|| format!("deployments.json: {k}"));
        let (eez, rollup_id, init_code_hash) = (a("eez")?, num("rollupId")?, h("proxyInitCodeHash")?);
        if rollup_id == 0 || num("registrationBlock")? == 0 {
            bail!("deployments.json must name a registered rollup and registration block");
        }
        let proxy =
            |m: mini_stf::Address| mini_codec::proxy_address(eez, Address::from(m.0), rollup_id, init_code_hash);
        let d = Deployment {
            chain_id: num("chainId")?,
            eez,
            rollup_id,
            registration_block: num("registrationBlock")?,
            vault: a("vault")?,
            proof_system: a("proofSystem")?,
            vkey: h("vkey")?,
            init_code_hash,
            initial_root: h("initialRoot")?,
            bridge_proxy: proxy(mini_stf::BRIDGE),
            ledger_proxy: proxy(mini_stf::LEDGER),
            json: Value::Null,
        };
        for (field, computed) in [("bridgeProxy", d.bridge_proxy), ("ledgerProxy", d.ledger_proxy)] {
            if j.get(field).is_some() && a(field)? != computed {
                bail!("{field} in deployments.json != computed {computed}");
            }
        }
        if j.get("payments").is_some() || j.get("accountInitCodeHash").is_some() {
            let payments = a("payments")?;
            if payments.is_zero() || payments == a("gateway")? || h("accountInitCodeHash")?.is_zero() {
                bail!("invalid payments deployment");
            }
        }
        for (name, hash) in
            [("functions", "functionAccountInitCodeHash"), ("accounts", "persistentAccountInitCodeHash")]
        {
            if j.get(name).is_some() || j.get(hash).is_some() {
                let factory = a(name)?;
                if factory.is_zero()
                    || h(hash)?.is_zero()
                    || ["gateway", "payments", "builder", "functions", "accounts"]
                        .iter()
                        .any(|key| *key != name && a(key).ok() == Some(factory))
                {
                    bail!("invalid function factory deployment");
                }
            }
        }
        Ok(Deployment { json: j.clone(), ..d })
    }

    /// Proxy (on L1) of an L2 address of this rollup.
    pub fn proxy_of(&self, l2: mini_stf::Address) -> Address {
        mini_codec::proxy_address(self.eez, Address::from(l2.0), self.rollup_id, self.init_code_hash)
    }

    pub fn is_gateway(&self, address: Address) -> bool {
        ["gateway", "payments", "builder", "functions", "accounts"]
            .iter()
            .any(|key| as_addr(&self.json[*key]).ok() == Some(address))
    }

    /// Returns (ledger caller, deployed function). The original factory created
    /// both per run. MiniAccounts changes only the function between runs.
    pub fn function_addresses(
        &self,
        wallet: Address,
        nonce: B256,
        creation: B256,
        persistent: bool,
    ) -> Result<(Address, Address)> {
        use mini_codec::{SolValue, keccak256};
        if persistent {
            let account = self.persistent_account(wallet)?;
            return Ok((account, account.create2(nonce, creation)));
        }
        let salt = keccak256((wallet, nonce, creation).abi_encode());
        let account =
            as_addr(&self.json["functions"])?.create2(salt, as_b256(&self.json["functionAccountInitCodeHash"])?);
        Ok((account, account.create(1)))
    }

    pub fn persistent_account(&self, owner: Address) -> Result<Address> {
        let factory = as_addr(&self.json["accounts"]).context("persistent accounts are not deployed")?;
        Ok(factory
            .create2(B256::left_padding_from(owner.as_slice()), as_b256(&self.json["persistentAccountInitCodeHash"])?))
    }

    #[cfg(target_os = "wasi")]
    pub fn recipient_account(&self, owner: Address) -> Result<Address> {
        if self.json.get("accounts").is_some() { self.persistent_account(owner) } else { self.wallet_account(owner) }
    }

    /// The wallet-controlled CREATE2 account. This is separate from EEZ's L1 proxy
    /// for an L2 caller and from the original swap-only L1Demo account.
    #[cfg(target_os = "wasi")]
    pub fn wallet_account(&self, owner: Address) -> Result<Address> {
        let router = as_addr(&self.json["payments"]).context("wallet payments are not deployed")?;
        let salt = B256::left_padding_from(owner.as_slice());
        Ok(router.create2(salt, as_b256(&self.json["accountInitCodeHash"])?))
    }

    pub fn genesis(&self) -> mini_stf::State {
        genesis(self.vault)
    }

    /// The L2 signing domain (SPEC §4).
    pub fn domain(&self) -> mini_stf::Domain {
        mini_stf::Domain { chain_id: self.chain_id, registry: to_l2(self.eez), rollup_id: self.rollup_id }
    }
}

pub fn genesis(vault: Address) -> mini_stf::State {
    mini_stf::State::new(mini_stf::Config { vault_l1: to_l2(vault) })
}

pub fn to_l2(a: Address) -> mini_stf::Address {
    mini_stf::Address(a.0.0)
}

pub fn to_l1(a: mini_stf::Address) -> Address {
    Address::from(a.0)
}

pub fn root_of(state: &mini_stf::State) -> B256 {
    B256::from(mini_stf::state_root(state))
}

// ------------------------------------------------------------------ keys and signing

/// A secp256k1 key from a hex env var (never from files).
pub fn key_from_env(var: &str) -> Result<SigningKey> {
    let v = std::env::var(var).with_context(|| format!("env {var} not set"))?;
    let b = hex::decode(v.trim())?;
    Ok(SigningKey::from_slice(&b)?)
}

pub fn address_of(key: &SigningKey) -> Address {
    let p = key.verifying_key().to_encoded_point(false);
    Address::from_slice(&keccak256(&p.as_bytes()[1..])[12..])
}

/// `(r, s, y_parity)` over a raw 32-byte digest (low-s, as OpenZeppelin `ECDSA.recover` requires).
pub fn sign_digest(key: &SigningKey, digest: B256) -> Result<(U256, U256, bool)> {
    let (sig, rid) = key.sign_prehash_recoverable(digest.as_slice())?;
    let (r, s) = sig.split_bytes();
    Ok((U256::from_be_slice(&r), U256::from_be_slice(&s), rid.is_y_odd()))
}

/// Proof bytes accepted by ECDSAProofSystem over an independently recomputed digest.
pub fn sign_proof(key: &SigningKey, digest: B256) -> Result<Vec<u8>> {
    let (r, s, odd) = sign_digest(key, digest)?;
    let mut p = Vec::with_capacity(65);
    p.extend_from_slice(&r.to_be_bytes::<32>());
    p.extend_from_slice(&s.to_be_bytes::<32>());
    p.push(27 + odd as u8);
    Ok(p)
}

/// Signs an EIP-1559 transaction and returns its EIP-2718 encoding.
pub fn sign_tx(key: &SigningKey, tx: TxEip1559) -> Result<Vec<u8>> {
    let (r, s, odd) = sign_digest(key, tx.signature_hash())?;
    let signed = tx.into_signed(alloy_primitives::Signature::new(r, s, odd));
    Ok(TxEnvelope::from(signed).encoded_2718())
}

/// A `postAndVerifyBatch` transaction from the poster.
pub fn post_tx(rpc: &Rpc, key: &SigningKey, d: &Deployment, head: &Head, data: Vec<u8>, gas: u64) -> Result<Vec<u8>> {
    let from = address_of(key);
    let nonce = as_u64(&rpc.call("eth_getTransactionCount", json!([from, "pending"]))?)?;
    let tip = rpc.call("eth_maxPriorityFeePerGas", json!([])).and_then(|v| as_u64(&v)).unwrap_or(1_000_000_000) as u128;
    let tx = TxEip1559 {
        chain_id: d.chain_id,
        nonce,
        gas_limit: gas,
        max_fee_per_gas: 2 * head.base_fee as u128 + tip,
        max_priority_fee_per_gas: tip,
        to: d.eez.into(),
        value: U256::ZERO,
        access_list: Default::default(),
        input: Bytes::from(data),
    };
    sign_tx(key, tx)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_or_ambiguous_rpc_replies_are_errors() {
        let mut rpc = Rpc::new("test");
        let calls = [("a", json!([])), ("b", json!([]))];
        for reply in [
            json!([{"id":0,"result":0}]),
            json!([{"id":0,"result":0},{"id":0,"result":1}]),
            json!([{"id":0,"result":0},{"id":1}]),
        ] {
            rpc.transport = Some(std::sync::Arc::new(move |_| Ok(reply.clone())));
            assert!(rpc.batch(&calls).is_err());
        }
        rpc.transport = Some(std::sync::Arc::new(|_| Ok(json!({"id":1}))));
        assert!(rpc.receipt(B256::ZERO).is_err());
        rpc.transport = Some(std::sync::Arc::new(|_| Ok(json!({"id":2,"result":null}))));
        assert!(rpc.receipt(B256::ZERO).is_err());
        rpc.transport = Some(std::sync::Arc::new(|_| Ok(json!({"id":1,"result":null}))));
        assert!(rpc.receipt(B256::ZERO).unwrap().is_none());
    }
}
