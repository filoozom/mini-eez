//! Private Worker entry. Never accept a digest or a deployment from the browser.
//! The Worker supplies the pinned deployment, L1 snapshot and dedicated test attester key.
#![cfg(target_os = "wasi")]
#![allow(dead_code)]
mod calls;
mod gateway;
mod l1;
mod program;
mod wasm_io;

use alloy_primitives::{B256, hex};
use anyhow::{Context, Result, ensure};
use k256::ecdsa::SigningKey;
use serde_json::{Value, json};

fn checked_key(req: &mut Value, d: &l1::Deployment) -> Result<SigningKey> {
    let secret = req["secret"].take();
    let signer = SigningKey::from_slice(&hex::decode(secret.as_str().context("signer unavailable")?)?)?;
    ensure!(l1::address_of(&signer) == l1::as_addr(&d.json["proofSigner"])?, "wrong attester");
    Ok(signer)
}

fn invoke(mut req: Value) -> Result<Value> {
    let d = l1::Deployment::parse(&req["deployment"].to_string())?;
    ensure!(d.chain_id == 10200, "Chiado only");
    if req["action"] == "identity" {
        let signer = checked_key(&mut req, &d)?;
        return Ok(json!({"address":l1::address_of(&signer)}));
    }
    let bytes = l1::as_bytes(&req["witness"])?;
    let w = gateway::decode(&bytes)?;
    let plan = gateway::Plan::from_snapshot(&d, &req["snapshot"], &req["intent"], &w.pre_state)?;
    let output = plan.validate(&d, &w)?;
    let digest = mini_core::public_inputs_hash(d.rollup_id, &output.entries, w.call_data, d.vkey, w.poster);
    ensure!(B256::from(mini_core::prove(&bytes)?) == digest, "witness digest mismatch");
    let signer = checked_key(&mut req, &d)?;
    let proof = l1::sign_proof(&signer, digest)?;
    Ok(json!({"proof":hex::encode_prefixed(proof),"digest":digest}))
}
