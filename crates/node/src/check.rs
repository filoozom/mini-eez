//! Keyless preflight for the one-manager, one-attester deployment in Deploy.s.sol.
use crate::l1::{Deployment, Rpc, as_addr, as_b256, as_bytes, as_u64, root_of, to_l2};
use crate::{call_words, word_addr, word_u256};
use alloy_primitives::{Address, B256, U256, hex};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

fn view(rpc: &Rpc, hash: B256, to: Address, sig: &str, args: &[[u8; 32]]) -> Result<Vec<u8>> {
    let data = hex::encode_prefixed(call_words(sig, args));
    as_bytes(&rpc.call("eth_call", json!([{"to":to,"data":data},{"blockHash":hash}]))?)
        .with_context(|| format!("{sig} at {to}"))
}

/// Probe the read methods needed by the simulator and follower before spending any deployment gas.
pub fn registry(rpc: &Rpc, eez: Address) -> Result<Value> {
    let head = rpc.block("latest")?;
    let block = json!({"blockHash":head.hash});
    let replies = rpc.batch(&[
        ("eth_chainId", json!([])),
        ("eth_getCode", json!([eez, block])),
        ("eth_getLogs", json!([{"blockHash":head.hash,"address":eez,"topics":[[mini_codec::BATCH_POSTED_TOPIC]]}])),
    ])?;
    let chain = as_u64(&replies[0])?;
    ensure!(!as_bytes(&replies[1])?.is_empty(), "no registry code at {eez} on chain {chain}");
    ensure!(replies[2].is_array(), "eth_getLogs did not return a list");
    let bytes = view(rpc, head.hash, eez, "PROXY_INIT_CODE_HASH()", &[])?;
    ensure!(bytes.len() == 32 && bytes != [0; 32], "invalid registry proxy creation-code hash");
    ensure!(rpc.block_hash(head.number)? == head.hash, "reorg during registry check");
    Ok(json!({"chainId":chain,"l1Block":head.number,"blockHash":head.hash,"registry":eez,
        "proxyInitCodeHash":B256::from_slice(&bytes),"blockGasLimit":head.gas_limit}))
}

pub fn deployment(rpc: &Rpc, d: &Deployment) -> Result<Value> {
    let chain = as_u64(&rpc.call("eth_chainId", json!([]))?)?;
    ensure!(chain == d.chain_id, "L1 chain id {chain} != deployments.json chainId {}", d.chain_id);
    ensure!(root_of(&d.genesis()) == d.initial_root, "initialRoot does not commit to vault");
    let head = rpc.block("latest")?;
    ensure!(head.number >= d.registration_block, "L1 head precedes rollup registration");
    let manager = as_addr(&d.json["rollupManager"])?;
    let signer = as_addr(&d.json["proofSigner"])?;
    let demo = as_addr(&d.json["l1Demo"])?;
    let amm = as_addr(&d.json["amm"])?;
    let (a, b) = (as_addr(&d.json["tokenA"])?, as_addr(&d.json["tokenB"])?);
    ensure!(a != b && !a.is_zero() && !b.is_zero(), "invalid AMM token pair");
    ensure!(!signer.is_zero() && !d.vkey.is_zero(), "zero proof signer or vkey");
    let rid = word_u256(U256::from(d.rollup_id));
    let registration = view(rpc, head.hash, d.eez, "rollups(uint64)", &[rid])?;
    ensure!(registration.len() >= 64 && registration[..32] == word_addr(manager), "registry manager mismatch");
    let mut checks = vec![
        (d.eez, "PROXY_INIT_CODE_HASH()", vec![], d.init_code_hash.0),
        (d.vault, "eez()", vec![], word_addr(d.eez)),
        (d.vault, "rollupId()", vec![], rid),
        (d.vault, "bridgeProxy()", vec![], word_addr(d.bridge_proxy)),
        (demo, "vault()", vec![], word_addr(d.vault)),
        (demo, "amm()", vec![], word_addr(amm)),
        (demo, "owner()", vec![], word_addr(as_addr(&d.json["demoOwner"])?)),
        (demo, "ledgerProxy()", vec![], word_addr(d.ledger_proxy)),
        (amm, "token0()", vec![], word_addr(a.min(b))),
        (amm, "token1()", vec![], word_addr(a.max(b))),
        (a, "decimals()", vec![], word_u256(U256::from(18))),
        (b, "decimals()", vec![], word_u256(U256::from(18))),
        (manager, "EEZContract()", vec![], word_addr(d.eez)),
        (manager, "rollupId()", vec![], rid),
        (manager, "threshold()", vec![], word_u256(U256::ONE)),
        (manager, "verificationKey(address)", vec![word_addr(d.proof_system)], d.vkey.0),
        (d.proof_system, "signer()", vec![], word_addr(signer)),
    ];
    if let Some(field) = d.json.get("gateway") {
        let gateway = as_addr(field)?;
        for (sig, expected) in [
            ("eez()", word_addr(d.eez)),
            ("rid()", rid),
            ("vault()", word_addr(d.vault)),
            ("tokenA()", word_addr(a)),
            ("tokenB()", word_addr(b)),
            ("amm()", word_addr(amm)),
            ("proofSystem()", word_addr(d.proof_system)),
        ] {
            checks.push((gateway, sig, vec![], expected));
        }
    }
    if let Some(field) = d.json.get("payments") {
        let payments = as_addr(field)?;
        for (sig, expected) in [
            ("eez()", word_addr(d.eez)),
            ("rid()", rid),
            ("ledger()", word_addr(d.ledger_proxy)),
            ("tokenA()", word_addr(a)),
            ("tokenB()", word_addr(b)),
            ("proofSystem()", word_addr(d.proof_system)),
            ("accountInitCodeHash()", as_b256(&d.json["accountInitCodeHash"])?.0),
        ] {
            checks.push((payments, sig, vec![], expected));
        }
    }
    for (name, init, getter) in [
        ("builder", "programInitCodeHash", "programInitCodeHash()"),
        ("functions", "functionAccountInitCodeHash", "functionAccountInitCodeHash()"),
        ("accounts", "persistentAccountInitCodeHash", "persistentAccountInitCodeHash()"),
    ] {
        if let Some(field) = d.json.get(name) {
            let factory = as_addr(field)?;
            for (sig, expected) in [
                ("eez()", word_addr(d.eez)),
                ("rid()", rid),
                ("ledger()", word_addr(d.ledger_proxy)),
                ("vault()", word_addr(d.vault)),
                ("tokenA()", word_addr(a)),
                ("tokenB()", word_addr(b)),
                ("proofSystem()", word_addr(d.proof_system)),
                (getter, as_b256(&d.json[init])?.0),
            ] {
                checks.push((factory, sig, vec![], expected));
            }
        }
    }
    // Keep requests small enough for public providers. Every getter reads the same block.
    for group in checks.chunks(8) {
        let calls: Vec<_> = group
            .iter()
            .map(|(to, sig, args, _)| {
                let data = hex::encode_prefixed(call_words(sig, args));
                ("eth_call", json!([{"to":to,"data":data},{"blockHash":head.hash}]))
            })
            .collect();
        for ((contract, sig, _, expected), value) in group.iter().zip(rpc.batch(&calls)?) {
            ensure!(as_bytes(&value)? == *expected, "deployment mismatch for {sig} at {contract}");
        }
    }
    ensure!(rpc.block_hash(head.number)? == head.hash, "reorg during deployment check");
    Ok(json!({"chainId":chain,"l1Block":head.number,"blockHash":head.hash,"registry":d.eez,
        "rollupId":d.rollup_id,"root":B256::from_slice(&registration[32..64]),"vault":d.vault,
        "l1Demo":demo,"amm":amm,"tokenA":a,"tokenB":b,
        "manager":manager,"attester":signer,"proofSystem":d.proof_system,"vkey":d.vkey}))
}

/// A direct ERC-20 transfer to the vault can produce a surplus. Report the two quantities separately.
pub fn inventory(rpc: &Rpc, d: &Deployment, hash: B256, state: &mini_stf::State) -> Result<Vec<Value>> {
    let mut rows = Vec::new();
    for (field, symbol) in [("tokenA", "A"), ("tokenB", "B")] {
        let token = as_addr(&d.json[field])?;
        let raw = view(rpc, hash, token, "balanceOf(address)", &[word_addr(d.vault)])?;
        ensure!(raw.len() == 32, "invalid {field} balanceOf result");
        let held = U256::from_be_slice(&raw);
        let supply = state.supply(to_l2(token)).map_err(|_| anyhow::anyhow!("missing supply path"))?;
        rows.push(json!({"token":token,"symbol":symbol,"vault":held.to_string(),"supply":supply.to_string(),
            "equal":held==supply,"covered":held>=supply}));
    }
    Ok(rows)
}
