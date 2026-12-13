//! Golden-vector tests: every expected value below was produced by the real EEZ contracts
//! (`vectors/` Foundry generator) or read from Gnosis Chiado (`tests/vectors/chiado.json`).

use mini_codec::*;
use serde_json::Value;
use std::str::FromStr;

fn load(name: &str) -> Value {
    let p = format!("{}/tests/vectors/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}
fn hexb(v: &Value) -> Bytes {
    Bytes::from_str(v.as_str().unwrap()).unwrap()
}
fn b256(v: &Value) -> B256 {
    B256::from_str(v.as_str().unwrap()).unwrap()
}
fn addr(v: &Value) -> Address {
    Address::from_str(v.as_str().unwrap()).unwrap()
}
fn u64v(v: &Value) -> u64 {
    match v {
        Value::Number(n) => n.as_u64().unwrap(),
        Value::String(s) => s.parse().unwrap(),
        _ => panic!("not a u64: {v}"),
    }
}
fn u256v(v: &Value) -> U256 {
    U256::from_str(v.as_str().unwrap()).unwrap()
}
struct Log {
    topics: Vec<B256>,
    data: Bytes,
}
fn logs(v: &Value) -> Vec<Log> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|l| Log { topics: l["topics"].as_array().unwrap().iter().map(b256).collect(), data: hexb(&l["data"]) })
        .collect()
}
fn events(v: &Value) -> Vec<EezEvent> {
    logs(v).iter().filter_map(|l| decode_eez_log(&l.topics, &l.data).unwrap()).collect()
}
fn root(i: u64) -> B256 {
    let mut b = b"eez-mini/root/".to_vec();
    b.extend_from_slice(&U256::from(i).to_be_bytes::<32>());
    keccak256(b)
}
fn selector(sig: &str) -> Bytes {
    Bytes::copy_from_slice(&keccak256(sig.as_bytes())[..4])
}

/// Rebuilds a main.json entry with the crate's builders from its inputs only.
fn build_entry(e: &Value) -> ExecutionEntry {
    let rid = u64v(&e["rollup_id"]);
    let (before, after) = (b256(&e["root_before"]), b256(&e["root_after"]));
    match e["kind"].as_str().unwrap() {
        "l2tx" => {
            let calls: Vec<OutCall> = e["calls"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| OutCall { source: addr(&c["source"]), target: addr(&c["target"]), data: hexb(&c["data"]) })
                .collect();
            let rets: Vec<Bytes> = e["results"].as_array().unwrap().iter().map(hexb).collect();
            l2tx_entry(rid, before, after, &calls, &rets)
        }
        "l1call" => l1_call_entry(
            rid,
            before,
            after,
            addr(&e["l1_caller"]),
            addr(&e["l2_target"]),
            &hexb(&e["data"]),
            e["success"].as_bool().unwrap(),
            hexb(&e["return_data"]),
        ),
        k => panic!("kind {k}"),
    }
}

#[test]
fn call_hashes_match_contract() {
    let v = load("static.json");
    let hs = v["call_hashes"].as_array().unwrap();
    assert!(hs.len() >= 5);
    for c in hs {
        let h = cross_chain_call_hash(
            c["is_static"].as_bool().unwrap(),
            addr(&c["source"]),
            u64v(&c["source_rollup"]),
            addr(&c["target"]),
            u64v(&c["target_rollup"]),
            u256v(&c["value"]),
            u64v(&c["call_gas"]),
            &hexb(&c["data"]),
        );
        assert_eq!(h, b256(&c["hash"]), "{c}");
    }
}

#[test]
fn proxy_addresses_match_contract() {
    let v = load("static.json");
    let eez = addr(&v["eez"]);
    let ich = b256(&v["proxy_init_code_hash"]);
    for p in v["proxies"].as_array().unwrap() {
        assert_eq!(proxy_address(eez, addr(&p["original"]), u64v(&p["rollup_id"]), ich), addr(&p["proxy"]));
    }
    let rid = u64v(&v["rollup_id"]);
    let ledger = Address::from_str("0x00000000000000000000000000000000000E0002").unwrap();
    assert_eq!(proxy_address(eez, ledger, rid, ich), addr(&v["deployed_ledger_proxy"]));
}

#[test]
fn rollup_created_event() {
    let v = load("static.json");
    let evs = events(&v["register_logs"]);
    let rc = evs
        .iter()
        .find_map(|e| if let EezEvent::RollupCreated(r) = e { Some(r) } else { None })
        .expect("RollupCreated");
    assert_eq!(rc.rollupId, u64v(&v["rollup_id"]));
    assert_eq!(rc.rollupContract, addr(&v["rollup_manager"]));
    assert_eq!(rc.initialRoot, b256(&v["initial_root"]));
}

#[test]
fn main_entries_encoding_and_hashes() {
    let v = load("main.json");
    let es = v["entries"].as_array().unwrap();
    // 3, 1, 0 calls; then a succeeding and a failing deferred L1→L2 entry.
    let ncalls: Vec<usize> =
        es.iter().map(|e| e.get("calls").map(|c| c.as_array().unwrap().len()).unwrap_or(0)).collect();
    assert_eq!(ncalls, [3, 1, 0, 0, 0]);
    for e in es {
        let built = build_entry(e);
        assert_eq!(Bytes::from(encode_entry(&built)), hexb(&e["abi"]), "abi.encode(entry) {}", e["kind"]);
        assert_eq!(entry_hash(&built), b256(&e["hash"]));
        assert_eq!(built.rollingHash, b256(&e["rolling_hash"]));
        if e["kind"] == "l1call" {
            assert_eq!(built.proxyEntryHash, b256(&e["proxy_entry_hash"]));
        }
        // abi decode round trip
        let dec = <ExecutionEntry as SolValue>::abi_decode(&hexb(&e["abi"])).unwrap();
        assert_eq!(dec, built);
    }
}

#[test]
fn main_rolling_hashes_are_what_eez_computed() {
    // EntryExecuted(entryIndex, rollingHash) carries EEZ's own `_rollingHash` after the check.
    let v = load("main.json");
    let es = v["entries"].as_array().unwrap();
    let post: Vec<B256> = events(&v["post_logs"])
        .into_iter()
        .filter_map(|e| if let EezEvent::EntryExecuted(x) = e { Some(x.rollingHash) } else { None })
        .collect();
    assert_eq!(post.len(), 3);
    for i in 0..3 {
        assert_eq!(post[i], build_entry(&es[i]).rollingHash);
    }
    let consumed: Vec<B256> = events(&v["consume_ok_logs"])
        .into_iter()
        .filter_map(|e| if let EezEvent::EntryExecuted(x) = e { Some(x.rollingHash) } else { None })
        .collect();
    assert_eq!(consumed, vec![build_entry(&es[3]).rollingHash]);
}

#[test]
fn main_public_inputs_and_calldata() {
    let v = load("main.json");
    let rid = u64v(&v["rollup_id"]);
    let vk = b256(&v["vkey"]);
    let entries: Vec<ExecutionEntry> = v["entries"].as_array().unwrap().iter().map(build_entry).collect();
    let cd = hexb(&v["batch_call_data"]);

    // sharedPublicInput from the BatchPosted event EEZ emitted.
    let bp = events(&v["post_logs"])
        .into_iter()
        .find_map(|e| if let EezEvent::BatchPosted(b) = e { Some(b) } else { None })
        .unwrap();
    assert_eq!(bp.rollupIds, vec![rid]);
    // The main batch is posted the way eez-mini posts: `bindMsgSenderInPublicInput = true`.
    let poster = addr(&v["poster"]);
    let shared = shared_public_input(&entries, &[], &[], &cd, &[(rid, &[])], poster);
    assert_eq!(shared, bp.sharedPublicInput);
    assert_ne!(shared, shared_public_input(&entries, &[], &[], &cd, &[(rid, &[])], Address::ZERO));

    // publicInputsHash as fed to the (recording) proof system, then signed for ECDSAProofSystem:
    // pins the sender-bound hash of our code path (spec_public_inputs_hash) to the real contracts.
    let pih = b256(&v["public_inputs_hash"]);
    assert_eq!(public_inputs_hash(shared, &[(rid, vk)]), pih);
    assert_eq!(spec_public_inputs_hash(rid, &entries, &cd, vk, poster), pih);
    assert_ne!(spec_public_inputs_hash(rid, &entries, &cd, vk, Address::repeat_byte(1)), pih);

    // Full calldata, byte for byte.
    let batch = spec_batch(rid, entries, addr(&v["ecdsa_proof_system"]), cd, hexb(&v["proof"]));
    assert!(batch.bindMsgSenderInPublicInput);
    assert_eq!(batch.immediateEntryCount, U256::from(u64v(&v["immediate_entry_count"])));
    let calldata = encode_post_and_verify_batch(&batch);
    assert_eq!(Bytes::from(calldata.clone()), hexb(&v["calldata"]));
    assert_eq!(decode_post_and_verify_batch(&calldata).unwrap(), batch);
    let b2 = batch_shared_public_input(&batch, &[], &[&[]], addr(&v["poster"]));
    assert_eq!(b2, shared);
    assert_eq!(batch_public_inputs_hashes(&batch, shared, &[vec![vk]]), vec![pih]);
}

#[test]
fn main_events() {
    let v = load("main.json");
    let rid = u64v(&v["rollup_id"]);
    let es = v["entries"].as_array().unwrap();
    let roots: Vec<B256> = events(&v["post_logs"])
        .into_iter()
        .filter_map(|e| match e {
            EezEvent::L2ExecutionPerformed(x) => {
                assert_eq!(x.rollupId, rid);
                assert_eq!(x.etherBalance, U256::ZERO);
                Some(x.newRoot)
            }
            EezEvent::L2TxSkipped(_) | EezEvent::L2TxExecuted(_) | EezEvent::ExecutionConsumed(_) => {
                panic!("unexpected {e:?}")
            }
            _ => None,
        })
        .collect();
    assert_eq!(roots, vec![root(1), root(2), root(3)]);

    let evs = events(&v["consume_ok_logs"]);
    let ec = evs.iter().find_map(|e| if let EezEvent::ExecutionConsumed(x) = e { Some(x) } else { None }).unwrap();
    assert_eq!(ec.crossChainCallHash, b256(&es[3]["proxy_entry_hash"]));
    assert_eq!(ec.rollupId, rid);
    assert_eq!(ec.entryQueueIndex, U256::ZERO);
    assert!(evs.iter().any(|e| matches!(e, EezEvent::L2ExecutionPerformed(x) if x.newRoot == root(4))));
    assert_eq!(hexb(&v["consume_ok_return"]), hexb(&es[3]["return_data"]));
    assert_eq!(hexb(&v["consume_fail_revert"]), hexb(&es[4]["return_data"]));
    // proxy the user called = computed proxy of (LEDGER, rid)
    let st = load("static.json");
    let ledger = addr(&es[3]["l2_target"]);
    assert_eq!(
        proxy_address(addr(&v["eez"]), ledger, rid, b256(&st["proxy_init_code_hash"])),
        addr(&v["ledger_proxy"])
    );
}

#[test]
fn skip_batch_bound_sender_and_custom_data() {
    let v = load("skip.json");
    let rid = u64v(&v["rollup_id"]);
    let vk = b256(&v["vkey"]);
    let batch = decode_post_and_verify_batch(&hexb(&v["calldata"])).unwrap();
    assert!(batch.bindMsgSenderInPublicInput);
    assert_eq!(batch.blockNumber, 90);
    for (e, a) in batch.entries.iter().zip(v["entries_abi"].as_array().unwrap()) {
        assert_eq!(Bytes::from(encode_entry(e)), hexb(a));
    }
    assert_eq!(Bytes::from(encode_post_and_verify_batch(&batch)), hexb(&v["calldata"]));
    let cd = hexb(&v["custom_data"]);
    let shared = batch_shared_public_input(&batch, &[], &[&cd], addr(&v["poster"]));
    let bp = events(&v["post_logs"])
        .into_iter()
        .find_map(|e| if let EezEvent::BatchPosted(b) = e { Some(b) } else { None })
        .unwrap();
    assert_eq!(shared, bp.sharedPublicInput);
    // unbound sender would give a different input
    assert_ne!(shared, shared_public_input(&batch.entries, &[], &[], &batch.callData, &[(rid, &cd)], Address::ZERO));
    assert_eq!(batch_public_inputs_hashes(&batch, shared, &[vec![vk]]), vec![b256(&v["public_inputs_hash"])]);

    // L2TxSkipped(1, RollingHashMismatch())
    let sk = events(&v["post_logs"])
        .into_iter()
        .find_map(|e| if let EezEvent::L2TxSkipped(x) = e { Some(x) } else { None })
        .unwrap();
    assert_eq!(sk.entryIndex, U256::from(1));
    assert_eq!(sk.revertData, selector("RollingHashMismatch()"));

    // executeL2Txs → L2TxExecuted(rid) + ExecutionConsumed(0, rid, 1)
    let ex = events(&v["execute_l2txs_logs"]);
    assert!(ex.iter().any(|e| matches!(e, EezEvent::L2TxExecuted(x) if x.rollupId == rid)));
    assert!(ex.iter().any(|e| matches!(e, EezEvent::ExecutionConsumed(x)
        if x.crossChainCallHash == B256::ZERO && x.rollupId == rid && x.entryQueueIndex == U256::from(1))));

    // stale currentRoot on an immediate L2Tx → skipped with RootMismatch(rid)
    let sk = events(&v["stale_root_post_logs"])
        .into_iter()
        .find_map(|e| if let EezEvent::L2TxSkipped(x) = e { Some(x) } else { None })
        .unwrap();
    let mut want = selector("RootMismatch(uint64)").to_vec();
    want.extend_from_slice(&U256::from(rid).to_be_bytes::<32>());
    assert_eq!(sk.revertData, Bytes::from(want));

    let ru = events(&v["set_root_logs"])
        .into_iter()
        .find_map(|e| if let EezEvent::RootUpdated(x) = e { Some(x) } else { None })
        .unwrap();
    assert_eq!((ru.rollupId, ru.newRoot), (rid, root(9)));
}

#[test]
fn chiado_live_values() {
    let v = load("chiado.json");
    let reg = addr(&v["registry"]);
    let ich = b256(&v["proxy_init_code_hash"]);
    for p in v["proxies"].as_array().unwrap() {
        assert_eq!(proxy_address(reg, addr(&p["original"]), u64v(&p["rollup_id"]), ich), addr(&p["proxy"]));
    }
    let c = &v["call_hash"];
    let h = cross_chain_call_hash(
        false,
        addr(&c["source"]),
        u64v(&c["source_rollup"]),
        addr(&c["target"]),
        u64v(&c["target_rollup"]),
        u256v(&c["value"]),
        u64v(&c["call_gas"]),
        &hexb(&c["data"]),
    );
    assert_eq!(h, b256(&c["hash"]));
}

#[test]
fn chiado_real_batch_roundtrip_and_shared_input() {
    // A real rollupX devnet batch (blob tx, 2 ECDSA proof systems, blockNumber = uint64.max).
    let v = &load("chiado.json")["real_batch"];
    let input = hexb(&v["input"]);
    let batch = decode_post_and_verify_batch(&input).unwrap();
    assert_eq!(Bytes::from(encode_post_and_verify_batch(&batch)), input);
    assert_eq!(batch.blockNumber, u64::MAX);
    let blobs: Vec<B256> = v["blob_versioned_hashes"].as_array().unwrap().iter().map(b256).collect();
    let sel: Vec<B256> = batch.blobIndices.iter().map(|i| blobs[i.to::<usize>()]).collect();
    // Rollup.getCustomData(uint64.max) = abi.encode(block.timestamp, blockhash(block.number - 1))
    let cd = (U256::from(u64v(&v["block_timestamp"])), b256(&v["parent_block_hash"])).abi_encode_params();
    let customs: Vec<&[u8]> = batch.rollupIdsWithProofSystems.iter().map(|_| cd.as_slice()).collect();
    let shared = batch_shared_public_input(&batch, &sel, &customs, addr(&v["from"]));
    let bp = events(&v["logs"])
        .into_iter()
        .find_map(|e| if let EezEvent::BatchPosted(b) = e { Some(b) } else { None })
        .unwrap();
    assert_eq!(shared, bp.sharedPublicInput);
    let vkeys: Vec<Vec<B256>> =
        v["vkeys_per_rollup"].as_array().unwrap().iter().map(|r| r.as_array().unwrap().iter().map(b256).collect()).collect();
    let pihs = batch_public_inputs_hashes(&batch, shared, &vkeys);
    assert_eq!(pihs.len(), batch.proofSystems.len());
    // Print for an out-of-band ecrecover check against `proof_system_signers`.
    for (k, h) in pihs.iter().enumerate() {
        std::println!("chiado ps[{k}] {} publicInputsHash {h} proof {}", batch.proofSystems[k], batch.proofs[k]);
    }
}
