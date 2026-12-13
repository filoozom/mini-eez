//! JSON-RPC over HTTP: `mini_*` methods, and the L1 front (`eth_sendRawTransaction` is captured,
//! read-only L1 queries are passed through to the upstream RPC).

use crate::l1::{Deployment, Rpc, as_addr, as_b256, as_bytes, root_of, to_l2};
use crate::node::{PendingL1, PendingL2, Shared, l2_hash};
use alloy_consensus::TxEnvelope;
use alloy_consensus::transaction::SignerRecoverable;
use alloy_eips::eip2718::Decodable2718;
use alloy_primitives::keccak256;
use anyhow::{Result, anyhow, bail};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

/// Largest request body read (a batch of max-size txs fits).
#[cfg(not(target_os = "wasi"))]
const MAX_BODY: u64 = 8 << 20;
/// Largest L2 tx accepted (well inside `node::MAX_BATCH_TX_BYTES`).
pub const MAX_TX_BYTES: usize = 64 << 10;

pub struct Server {
    pub rpc: Rpc,
    pub d: Arc<Deployment>,
    pub sh: Arc<Mutex<Shared>>,
    pub sequencer: bool,
}

#[cfg(not(target_os = "wasi"))]
pub fn serve(addr: &str, s: Arc<Server>) -> Result<()> {
    let http = Arc::new(tiny_http::Server::http(addr).map_err(|e| anyhow!("listen {addr}: {e}"))?);
    eprintln!("[rpc] listening on http://{addr}");
    for _ in 0..4 {
        let (http, s) = (http.clone(), s.clone());
        std::thread::spawn(move || {
            while let Ok(mut req) = http.recv() {
                let mut body = String::new();
                let read =
                    std::io::Read::read_to_string(&mut std::io::Read::take(req.as_reader(), MAX_BODY + 1), &mut body);
                let out = match read {
                    Ok(n) if n as u64 > MAX_BODY => {
                        err(Value::Null, -32600, &format!("request body over {MAX_BODY} bytes"))
                    }
                    Ok(_) => s.handle(&body),
                    Err(e) => err(Value::Null, -32700, &e.to_string()),
                };
                let h = tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap();
                let _ = req.respond(tiny_http::Response::from_string(out.to_string()).with_header(h));
            }
        });
    }
    Ok(())
}

impl Server {
    pub(crate) fn handle(&self, body: &str) -> Value {
        let req: Value = match serde_json::from_str(body) {
            Ok(v) => v,
            Err(e) => return json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": e.to_string()}}),
        };
        if let Value::Array(reqs) = &req {
            return Value::Array(reqs.iter().map(|r| self.one(r)).collect());
        }
        self.one(&req)
    }

    fn one(&self, req: &Value) -> Value {
        let id = req["id"].clone();
        let method = req["method"].as_str().unwrap_or("");
        if method != "eth_sendRawTransaction" && !method.starts_with("mini_") {
            // The upstream may have unlocked accounts. A namespace alone does not mean read-only.
            if !matches!(
                method,
                "eth_chainId"
                    | "eth_blockNumber"
                    | "eth_syncing"
                    | "eth_gasPrice"
                    | "eth_feeHistory"
                    | "eth_maxPriorityFeePerGas"
                    | "eth_blobBaseFee"
                    | "eth_call"
                    | "eth_estimateGas"
                    | "eth_createAccessList"
                    | "eth_getBalance"
                    | "eth_getStorageAt"
                    | "eth_getCode"
                    | "eth_getProof"
                    | "eth_getLogs"
                    | "eth_getBlockByHash"
                    | "eth_getBlockByNumber"
                    | "eth_getBlockReceipts"
                    | "eth_getTransactionByHash"
                    | "eth_getTransactionCount"
                    | "eth_getTransactionReceipt"
                    | "eth_getTransactionByBlockHashAndIndex"
                    | "eth_getTransactionByBlockNumberAndIndex"
                    | "eth_getBlockTransactionCountByHash"
                    | "eth_getBlockTransactionCountByNumber"
                    | "net_version"
                    | "net_listening"
                    | "net_peerCount"
                    | "web3_clientVersion"
                    | "web3_sha3"
            ) {
                return err(id, -32601, &format!("method not found: {method}"));
            }
            return self.rpc.raw(req).unwrap_or_else(|e| err(id, -32603, &format!("L1 upstream: {e:#}")));
        }
        let params = req["params"].as_array().cloned().unwrap_or_default();
        match self.local(method, &params) {
            Ok(v) => json!({"jsonrpc": "2.0", "id": id, "result": v}),
            Err(e) if e.is::<UnknownMethod>() => err(id, -32601, &format!("{e:#}")),
            Err(e) => err(id, -32000, &format!("{e:#}")),
        }
    }

    fn local(&self, method: &str, p: &[Value]) -> Result<Value> {
        let arg = |i: usize| p.get(i).ok_or_else(|| anyhow!("missing param {i}"));
        if matches!(method, "mini_stateRoot" | "mini_getBalance" | "mini_getSupply" | "mini_getNonce")
            && self.sh.lock().unwrap().height == 0
        {
            bail!("waiting for the first successful L1 sync");
        }
        match method {
            "mini_sendTransaction" => {
                if !self.sequencer {
                    bail!("follower mode: not accepting transactions");
                }
                let raw = as_bytes(arg(0)?)?;
                if raw.len() > MAX_TX_BYTES {
                    bail!("tx too large: {} bytes > {MAX_TX_BYTES}", raw.len());
                }
                let tx = mini_stf::Tx::decode(&raw).map_err(|e| anyhow!("bad tx encoding: {e:?}"))?;
                mini_stf::recover_sender(&self.d.domain(), to_l2(self.d.vault), &tx)
                    .ok_or_else(|| anyhow!("bad signature"))?;
                let hash = l2_hash(&tx);
                let mut s = self.sh.lock().unwrap();
                if s.accepts(&hash) {
                    s.l2.push(PendingL2 { hash, tx, attempts: 0 });
                    s.note(hash, json!({"status": "pending"}));
                }
                Ok(json!(hash))
            }
            "eth_sendRawTransaction" => {
                if !self.sequencer {
                    bail!("follower mode: send L1 transactions to L1 directly");
                }
                let raw = as_bytes(arg(0)?)?;
                let tx = TxEnvelope::decode_2718_exact(&raw).map_err(|e| anyhow!("bad L1 tx: {e}"))?;
                use alloy_consensus::Transaction as _;
                if tx.chain_id().is_some_and(|c| c != self.d.chain_id) {
                    bail!("wrong chain id");
                }
                let from = tx.recover_signer().map_err(|e| anyhow!("bad L1 tx signature: {e}"))?;
                let env = crate::sim::tx_env(&tx, from)?;
                let hash = keccak256(&raw);
                let mut s = self.sh.lock().unwrap();
                if s.accepts(&hash) {
                    s.l1.push(PendingL1 { hash, raw, env, attempts: 0 });
                    s.note(hash, json!({"status": "pending", "from": from}));
                }
                Ok(json!(hash))
            }
            "mini_getTransactionReceipt" => {
                let h = as_b256(arg(0)?)?;
                Ok(self.sh.lock().unwrap().receipts.get(&h).cloned().unwrap_or(Value::Null))
            }
            "mini_getBalance" => {
                let (t, o) = (to_l2(as_addr(arg(0)?)?), to_l2(as_addr(arg(1)?)?));
                Ok(json!(self.sh.lock().unwrap().state.balance(t, o).map_err(missing)?))
            }
            // the consensus supply key (= sum of balances, = what the vault holds on L1)
            "mini_getSupply" => {
                Ok(json!(self.sh.lock().unwrap().state.supply(to_l2(as_addr(arg(0)?)?)).map_err(missing)?))
            }
            "mini_getNonce" => {
                Ok(json!(self.sh.lock().unwrap().state.nonce(to_l2(as_addr(arg(0)?)?)).map_err(missing)?))
            }
            "mini_stateRoot" => {
                let s = self.sh.lock().unwrap();
                Ok(json!({"root": root_of(&s.state), "l1Block": s.height, "blockHash":s.block_hash}))
            }
            "mini_info" => {
                let mut j = self.d.json.clone();
                j["bridgeProxy"] = json!(self.d.bridge_proxy);
                j["ledgerProxy"] = json!(self.d.ledger_proxy);
                j["mode"] = json!(if self.sequencer { "sequencer" } else { "follower" });
                let s = self.sh.lock().unwrap();
                j["lastSync"] = s
                    .block_hash
                    .map_or(Value::Null, |h| json!({"l1Block":s.height,"blockHash":h,"root":root_of(&s.state)}));
                j["queued"] = json!({"l1":s.l1.len(),"l2":s.l2.len()});
                j["inFlightPost"] = json!(s.inflight);
                Ok(j)
            }
            _ => Err(UnknownMethod(method.to_string()).into()),
        }
    }
}

/// The node's state is the full trie: this never happens.
fn missing(_: mini_stf::MissingNode) -> anyhow::Error {
    anyhow!("full L2 state lacks a trie node")
}

#[derive(Debug)]
struct UnknownMethod(String);
impl std::fmt::Display for UnknownMethod {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "method not found: {}", self.0)
    }
}
impl std::error::Error for UnknownMethod {}

fn err(id: Value, code: i64, msg: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": msg}})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server() -> Server {
        // the L1 URL is unreachable: anything that reaches it fails with -32603
        let d = Deployment {
            json: json!({}),
            chain_id: 10200,
            eez: Default::default(),
            rollup_id: 5,
            registration_block: 1,
            vault: Default::default(),
            proof_system: Default::default(),
            vkey: Default::default(),
            init_code_hash: Default::default(),
            initial_root: Default::default(),
            bridge_proxy: Default::default(),
            ledger_proxy: Default::default(),
        };
        Server { rpc: Rpc::new("http://127.0.0.1:1"), d: Arc::new(d), sh: Default::default(), sequencer: true }
    }

    #[test]
    fn only_read_queries_are_passed_through() {
        let s = server();
        for m in [
            "eth_sendTransaction",
            "eth_sign",
            "eth_signTransaction",
            "eth_sendRawTransactionSync",
            "anvil_setBalance",
            "debug_traceTransaction",
            "admin_nodeInfo",
            "personal_unlockAccount",
            "foo",
            "",
        ] {
            let r = s.handle(&json!({"jsonrpc": "2.0", "id": 3, "method": m, "params": []}).to_string());
            assert_eq!(r["error"]["code"], -32601, "{m}: {r}");
            assert_eq!(r["id"], 3);
        }
        let r = s.handle(r#"{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}"#);
        assert_eq!(r["error"]["code"], -32603, "eth_ goes upstream: {r}");
        let r = s.handle(r#"{"jsonrpc":"2.0","id":1,"method":"mini_nope","params":[]}"#);
        assert_eq!(r["error"]["code"], -32601);
    }

    #[test]
    fn no_placeholder_state_before_first_sync() {
        let s = server();
        assert!(s.local("mini_stateRoot", &[]).is_err());
        assert!(s.local("mini_info", &[]).unwrap()["lastSync"].is_null());
        assert!(s.local("mini_info", &[]).unwrap()["inFlightPost"].is_null());
    }

    #[test]
    fn oversized_and_malformed_txs_are_refused() {
        let s = server();
        let big = format!("0x{}", "00".repeat(MAX_TX_BYTES + 1));
        let r = s
            .handle(&json!({"jsonrpc": "2.0", "id": 1, "method": "mini_sendTransaction", "params": [big]}).to_string());
        assert!(r["error"]["message"].as_str().unwrap().contains("too large"), "{r}");
        for p in [json!(["0xzz"]), json!([1]), json!([]), json!("x")] {
            let r = s
                .handle(&json!({"jsonrpc": "2.0", "id": 1, "method": "mini_sendTransaction", "params": p}).to_string());
            assert_eq!(r["error"]["code"], -32000, "{p}: {r}");
        }
        assert_eq!(s.handle("{bad")["error"]["code"], -32700);
        assert!(s.sh.lock().unwrap().l2.is_empty());
    }
}
