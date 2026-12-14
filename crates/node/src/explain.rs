//! Read-only explanations use the same decoder, state transition and witness as the node.
//! A witness alone has no L1 evidence. Only a follower scan supplies settlement flags.

use crate::l1::{Deployment, Rpc, as_addr, root_of, to_l1, to_l2};
use alloy_primitives::{Address, B256, U256, hex, keccak256};
use anyhow::{Context, Result, ensure};
use mini_codec::ProofSystemBatchPerVerificationEntries as Batch;
use mini_core::{Input, decode_inputs, execute_batch};
use mini_stf::{Op, State, Value as Amount};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Arc;

#[derive(Default)]
pub struct Reports {
    pub(crate) batches: Vec<Value>,
    witnesses: Option<Vec<Vec<u8>>>,
}

impl Reports {
    pub fn push(&mut self, batch: Value, witness: Vec<u8>) {
        self.batches.push(batch);
        if let Some(inputs) = &mut self.witnesses {
            inputs.push(witness);
        }
    }

    /// Keep a failed/partial export distinguishable by writing the manifest last.
    fn export(&self, dir: &Path) -> Result<()> {
        use std::fmt::Write;
        let inputs = self.witnesses.as_ref().context("missing witness collection")?;
        ensure!(!inputs.is_empty(), "no successful posts to export");
        std::fs::create_dir(dir).with_context(|| format!("create a new witness directory {}", dir.display()))?;
        let mut manifest = String::new();
        for (i, (b, raw)) in self.batches.iter().zip(inputs).enumerate() {
            let name = format!("batch-{:03}", i + 1);
            let digest = crate::l1::as_b256(&b["publicInputsHash"])?;
            let mut frame = (raw.len() as u64).to_le_bytes().to_vec();
            frame.extend_from_slice(raw);
            frame.resize(frame.len().next_multiple_of(8), 0);
            std::fs::write(dir.join(format!("{name}.bin")), frame)?;
            write!(manifest, "{name} {digest}")?;
            for word in digest.as_slice().as_chunks::<4>().0 {
                write!(manifest, " {:08x}", u32::from_le_bytes(*word))?;
            }
            manifest.push('\n');
        }
        std::fs::write(dir.join("expected.txt"), manifest)?;
        Ok(())
    }
}

pub fn history(rpc: Rpc, d: Arc<Deployment>, export: Option<&Path>) -> Result<Value> {
    crate::check::deployment(&rpc, &d)?;
    let mut follower = crate::follower::Follower::new(rpc.clone(), d.clone())?;
    let mut reports = Reports { batches: Vec::new(), witnesses: export.map(|_| Vec::new()) };
    follower.derive(Some(&mut reports))?;
    let hash = follower.block_hash()?;
    let inventory = crate::check::inventory(&rpc, &d, hash, &follower.state)?;
    ensure!(rpc.block_hash(follower.height)? == hash, "reorg during replay, run history again");
    if let Some(dir) = export {
        reports.export(dir)?;
    }
    Ok(json!({"source":"L1 replay", "chainId":d.chain_id,"inventory":inventory,"blockHash":hash, "registry":d.eez,
        "rollupId":d.rollup_id, "vault":d.vault, "initialRoot":d.initial_root,
        "l1Block":follower.height, "root":root_of(&follower.state), "batches":reports.batches}))
}

/// Compare full follower states, so an unconsumed mint never appears as a supply change.
pub fn supply_changes(d: &Deployment, pre: &State, settled: &State) -> Result<Value> {
    let mut rows = Vec::new();
    for field in ["tokenA", "tokenB"] {
        let token = as_addr(&d.json[field])?;
        let read = |state: &State| {
            state.supply(to_l2(token)).map(|n| n.to_string()).map_err(|_| anyhow::anyhow!("missing supply for {field}"))
        };
        rows.push(json!({"token":token, "before":read(pre)?, "settled":read(settled)?}));
    }
    Ok(Value::Array(rows))
}

/// Enumerate the L2 balances addressed by this batch, then read the actual
/// replay states. A read, a skipped entry or a round trip can have zero delta.
pub fn account_balances(calldata: &[u8], pre: &State, settled: &State) -> Result<Value> {
    use mini_stf::{BRIDGE, LEDGER, abi};
    use std::collections::BTreeSet;
    let mut keys = BTreeSet::new();
    for input in decode_inputs(calldata)? {
        match input {
            Input::L2Tx { tx, .. } => {
                let sender = mini_stf::crypto::address_of(&tx.auth.public_key);
                for op in &tx.body.ops {
                    match *op {
                        Op::Transfer { token, to, .. } => keys.extend([(token, sender), (token, to)]),
                        Op::BridgeOut { token, .. } | Op::BridgeIn { token, .. } => {
                            keys.insert((token, sender));
                        }
                        Op::L1Call { .. } => {}
                    }
                }
            }
            Input::L1Call { source, target, data } => {
                let Some((selector, args)) = data.split_at_checked(4) else { continue };
                let transfer = target == LEDGER && selector == abi::selector("transfer(address,address,uint256)");
                let read = target == LEDGER && selector == abi::selector("balanceOf(address,address)");
                let bridge = target == BRIDGE
                    && (selector == abi::selector("mint(address,address,uint256)")
                        || selector == abi::selector("burn(address,address,uint256)"));
                let args = abi::Args(args);
                if (transfer || read || bridge)
                    && let (Some(token), Some(owner)) = (args.address(0), args.address(1))
                {
                    keys.insert((token, owner));
                    if transfer {
                        keys.insert((token, source));
                    }
                }
            }
        }
    }
    let mut rows = vec![];
    for (token, owner) in keys {
        let balance = |state: &State| {
            state.balance(token, owner).map(|n| n.to_string()).map_err(|_| anyhow::anyhow!("missing balance"))
        };
        rows.push(json!({"token":to_l1(token), "address":to_l1(owner),
            "before":balance(pre)?, "settled":balance(settled)?}));
    }
    Ok(Value::Array(rows))
}

/// Reconstruct the recorded witness. Verify the attestation independently of the L1 receipt.
pub fn posted(
    pre: &State,
    d: &Deployment,
    poster: Address,
    batch: &Batch,
    effective: &[bool],
    consumers: &[Option<B256>],
) -> Result<(Value, Vec<u8>)> {
    let poster = to_l2(poster);
    let mut start = pre.clone();
    start.touched = Some(Default::default());
    let out = execute_batch(&start, &d.domain(), &batch.callData)?;
    let bytes = crate::node::batch_witness(&mut pre.clone(), &out, &d.domain(), d.vkey.0, poster, &batch.callData);
    let mut report = describe(&bytes)?;
    let digest: B256 = report["publicInputsHash"].as_str().context("missing digest")?.parse()?;
    let proof = batch.proofs.first().context("missing batch proof")?;
    ensure!(proof.len() == 65 && matches!(proof[64], 27 | 28), "expected ECDSA proof");
    let sig = k256::ecdsa::Signature::from_slice(&proof[..64])?;
    let rid = k256::ecdsa::RecoveryId::from_byte(proof[64] - 27).context("signature recovery id")?;
    let key = k256::ecdsa::VerifyingKey::recover_from_prehash(digest.as_slice(), &sig, rid)?;
    let signer = Address::from_slice(&keccak256(&key.to_encoded_point(false).as_bytes()[1..])[12..]);
    ensure!(signer == as_addr(&d.json["proofSigner"])?, "unexpected proof signer {signer}");
    report["attester"] = json!(signer);
    for (i, &ok) in effective.iter().enumerate() {
        let entry = &mut report["entries"][i];
        entry["effective"] = json!(ok);
        if i >= out.immediate_count {
            entry["consumer"] = json!(consumers[i - out.immediate_count]);
        }
    }
    Ok((report, bytes))
}

/// Zisk's input file wraps a length-prefixed raw witness with zero padding.
pub fn file(path: &str) -> Result<Value> {
    let bytes = std::fs::read(path)?;
    let raw = if bytes.len() >= 8 && bytes.len().is_multiple_of(8) {
        let n = usize::try_from(u64::from_le_bytes(bytes[..8].try_into()?))?;
        let body = &bytes[8..];
        if n <= body.len() && body.len() - n < 8 && body[n..].iter().all(|&b| b == 0) { &body[..n] } else { &bytes }
    } else {
        &bytes
    };
    let report = describe(raw)?;
    Ok(json!({"source":"witness only", "batches":[report]}))
}

fn describe(raw: &[u8]) -> Result<Value> {
    let w = mini_core::decode_witness(raw).map_err(|e| anyhow::anyhow!("witness: {e:?}"))?;
    let d = w.domain;
    let mut pre = w.pre_state;
    pre.touched = Some(Default::default());
    let out = execute_batch(&pre, &d, w.call_data)?;
    let digest = mini_core::public_inputs_hash(d.rollup_id, &out.entries, w.call_data, w.vkey.into(), w.poster);
    let mut entries = Vec::new();
    for (i, input) in decode_inputs(w.call_data)?.into_iter().enumerate() {
        let e = &out.entries[i];
        let mut row = json!({"index":i, "before":out.roots[i], "after":out.roots[i+1],
            "success":e.success, "effective":null});
        match input {
            Input::L2Tx { tx, results } => {
                let mut calls = e.l2ToL1Calls.iter().zip(results);
                let mut steps = Vec::new();
                for op in &tx.body.ops {
                    let mut step = operation(op);
                    if !matches!(op, Op::Transfer { .. }) {
                        let (call, result) = calls.next().context("missing executed call")?;
                        step["call"] =
                            call_info(call.sourceAddress, call.targetAddress, &call.data, &result.return_data);
                    }
                    steps.push(step);
                }
                row["kind"] = json!("immediate");
                row["sender"] = json!(to_l1(mini_stf::crypto::address_of(&tx.auth.public_key)));
                row["tx"] = json!(crate::node::l2_hash(&tx));
                // Recompute the value shown before signing from the settled
                // body. The hash of the signed transaction also includes auth.
                let signed = mini_stf::crypto::signing_hash(&d, pre.config.vault_l1, &tx.body);
                row["signingDigest"] = json!(hex::encode_prefixed(signed));
                row["nonce"] = json!(tx.body.nonce);
                row["steps"] = json!(steps);
                row["rollingHash"] = json!(e.rollingHash);
            }
            Input::L1Call { source, target, data } => {
                row["kind"] = json!("deferred");
                row["queueIndex"] = json!(i - out.immediate_count);
                row["proxyEntryHash"] = json!(e.proxyEntryHash);
                row["steps"] = json!([{"op":if target==mini_stf::BRIDGE {"BRIDGE"} else if target==mini_stf::LEDGER {"LEDGER"} else {"unknown"},
                    "call":call_info(to_l1(source),to_l1(target),&data,&e.returnData)}]);
            }
        }
        entries.push(row);
    }
    Ok(json!({"chainId":d.chain_id,"registry":to_l1(d.registry),"rollupId":d.rollup_id,
        "vault":to_l1(pre.config.vault_l1),"poster":to_l1(w.poster),"vkey":B256::from(w.vkey),
        "preRoot":out.roots[0], "proposedRoot":out.roots.last(), "publicInputsHash":digest,
        "callDataBytes":w.call_data.len(), "witnessBytes":raw.len(), "trieBytes":pre.trie.encode().len(),
        "keysTouched":out.post_state.touched.as_ref().map(|keys|keys.len()),"entries":entries}))
}

/// The same operation description is used for unsigned review and replay.
pub fn operation(op: &Op) -> Value {
    match op {
        Op::Transfer { token, to, amount } => json!({"op":"Transfer","to":to_l1(*to),
            "token":to_l1(*token),"amount":amount_text(amount)}),
        Op::L1Call { target, data } => json!({"op":"L1Call","target":to_l1(*target),"data":hex::encode_prefixed(data)}),
        Op::BridgeOut { token, amount, dest } => {
            let to = match dest {
                mini_stf::Dest::OwnProxy => "OwnProxy".to_string(),
                mini_stf::Dest::L1Address(address) => to_l1(*address).to_string(),
            };
            json!({"op":"BridgeOut","token":to_l1(*token),"amount":amount_text(amount),"to":to})
        }
        Op::BridgeIn { token, amount } => json!({"op":"BridgeIn",
            "token":to_l1(*token),"amount":amount_text(amount)}),
    }
}

fn amount_text(v: &Amount) -> String {
    match v {
        Amount::Literal(n) => n.to_string(),
        Amount::ResultWord { op_index, word } => format!("op {op_index} result word {word}"),
    }
}

// Selectors are hints for humans. Keep raw data even for a recognized selector.
fn call_info(source: Address, target: Address, data: &[u8], ret: &[u8]) -> Value {
    let methods = [
        "releaseToProxy(address,address,uint256)",
        "release(address,address,uint256)",
        "pull(address,address,uint256)",
        "approve(address,uint256)",
        "swapExactIn(address,uint256,uint256,address)",
        "swap(address,address,uint256)", // synthetic benchmark in guest/host
        "mint(address,address,uint256)",
        "burn(address,address,uint256)",
        "balanceOf(address,address)",
        "transfer(address,address,uint256)",
        "transfer(address,uint256)",
    ];
    let method = methods.iter().find(|m| data.starts_with(&mini_stf::abi::selector(m)));
    let mut args = Vec::new();
    if let Some(sig) = method {
        for (ty, word) in
            sig.split_once('(').unwrap().1.trim_end_matches(')').split(',').zip(data[4..].as_chunks::<32>().0)
        {
            args.push(if ty == "address" {
                hex::encode_prefixed(&word[12..])
            } else {
                U256::from_be_slice(word).to_string()
            });
        }
    }
    let result = if ret.len() == 32 { U256::from_be_slice(ret).to_string() } else { crate::sim::revert_text(ret) };
    json!({"source":source,"target":target,"method":method,"args":args,"data":hex::encode_prefixed(data),
           "result":result,"returnData":hex::encode_prefixed(ret)})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guest_files_match_native_digests_and_rejection_reasons() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../guest/inputs");
        let expected = std::fs::read_to_string(path.join("expected.txt")).unwrap();
        let mut totals = (0, 0);
        for line in expected.lines() {
            let (name, rest) = line.split_once(' ').unwrap();
            let (hash, detail) = rest.split_once(' ').unwrap();
            let input = path.join(format!("{name}.bin"));
            let report = file(input.to_str().unwrap());
            if hash == "INVALID" {
                assert!(format!("{:#}", report.unwrap_err()).contains(detail), "{name}");
                totals.1 += 1;
            } else {
                let b = &report.unwrap()["batches"][0];
                assert_eq!(b["publicInputsHash"], hash, "{name}");
                assert!(b["entries"].as_array().unwrap().iter().all(|e| e["effective"].is_null()));
                if name == "b-demo" {
                    assert_eq!(b["entries"][0]["steps"][4]["amount"], "op 2 result word 0");
                    let bytes = std::fs::read(input).unwrap();
                    let n = u64::from_le_bytes(bytes[..8].try_into().unwrap()) as usize;
                    assert_eq!(&describe(&bytes[8..8 + n]).unwrap(), b);
                }
                totals.0 += 1;
            }
        }
        assert!(totals.0 >= 15 && totals.1 >= 2);
    }
}
