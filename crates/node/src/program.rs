//! Match the deployment event to its gateway batch. The browser, native follower
//! and attester use the same conversion from factory calls to actual L2 inputs.
use crate::{
    calls::{call_words, word_addr, word_u256},
    l1::{Deployment, as_addr, as_b256, as_bytes, as_u64, to_l2},
};
use alloy_primitives::Address;
use anyhow::{Context, Result, bail, ensure};
use mini_codec::{BuilderStep, FunctionExecuted, ProgramExecuted, SolEvent, SolValue, keccak256};
use mini_core::Input;
use mini_stf::{BRIDGE, LEDGER};
use serde_json::{Value, json};

pub fn inputs(d: &Deployment, account: Address, steps: &[BuilderStep]) -> Result<Vec<Input>> {
    let mut entries = Vec::new();
    for s in steps {
        let token = word_addr(s.token);
        let amount = word_u256(s.amount);
        let (source, target, data) = match s.op {
            0 => continue, // The Chiado faucet does not touch the rollup.
            1 | 4 => {
                let sig = if s.op == 1 { "mint(address,address,uint256)" } else { "burn(address,address,uint256)" };
                (d.vault, BRIDGE, call_words(sig, &[token, word_addr(account), amount]))
            }
            2 => {
                let owner = if s.account.is_zero() { account } else { s.account };
                (account, LEDGER, call_words("balanceOf(address,address)", &[token, word_addr(owner)]))
            }
            3 => (
                account,
                LEDGER,
                call_words("transfer(address,address,uint256)", &[token, word_addr(s.account), amount]),
            ),
            _ => bail!("Unknown program operation."),
        };
        entries.push(Input::L1Call { source: to_l2(source), target, data });
    }
    Ok(entries)
}

pub fn factory(d: &Deployment, gateway: Address) -> bool {
    ["builder", "functions", "accounts"].iter().any(|key| as_addr(&d.json[*key]).ok() == Some(gateway))
}

pub fn annotate(
    d: &Deployment,
    log: &Value,
    deployment: &Value,
    wallet: Address,
    calldata: &[u8],
    trace: &mut Value,
) -> Result<()> {
    let gateway = as_addr(&log["address"])?;
    ensure!(
        as_addr(&deployment["address"])? == gateway
            && deployment["transactionHash"] == log["transactionHash"]
            && deployment["blockHash"] == log["blockHash"]
            && deployment["blockNumber"] == log["blockNumber"]
            && as_u64(&deployment["logIndex"])? < as_u64(&log["logIndex"])?
            && deployment["removed"] != true,
        "Missing or mismatched factory event."
    );
    let topics = deployment["topics"]
        .as_array()
        .context("missing program topics")?
        .iter()
        .map(as_b256)
        .collect::<Result<Vec<_>>>()?;
    let data = as_bytes(&deployment["data"])?;
    let persistent = as_addr(&d.json["accounts"]).ok() == Some(gateway);
    let (program, account, steps) = if persistent || as_addr(&d.json["functions"]).ok() == Some(gateway) {
        let e = FunctionExecuted::decode_raw_log_validate(topics, &data)?;
        let (account, program) = d.function_addresses(wallet, e.nonce, e.creationHash, persistent)?;
        ensure!(
            e.wallet == wallet
                && e.account == account
                && e.program == program
                && !e.runtimeHash.is_zero()
                && !e.creationHash.is_zero()
                && !e.nonce.is_zero()
                && e.steps.iter().all(|s| match s.op {
                    2 => s.amount.is_zero(),
                    3 => !s.amount.is_zero() && !s.account.is_zero(),
                    0 | 1 | 4 => !s.amount.is_zero() && s.account.is_zero(),
                    _ => false,
                }),
            "Wrong function deployment."
        );
        trace["functionAccount"] = json!(account.to_checksum(None));
        if persistent {
            trace["persistent"] = json!(true);
        }
        trace["creationHash"] = json!(e.creationHash);
        trace["runtimeHash"] = json!(e.runtimeHash);
        (e.program, account, e.steps)
    } else {
        let e = ProgramExecuted::decode_raw_log_validate(topics, &data)?;
        let hash = keccak256(e.steps.abi_encode());
        let salt = keccak256((e.wallet, e.nonce, hash).abi_encode());
        ensure!(
            e.wallet == wallet && e.program == gateway.create2(salt, as_b256(&d.json["programInitCodeHash"])?),
            "Wrong program."
        );
        (e.program, e.program, e.steps)
    };
    let a = as_addr(&d.json["tokenA"])?;
    let b = as_addr(&d.json["tokenB"])?;
    ensure!(
        (1..=8).contains(&steps.len())
            && steps.iter().all(|s| s.token == a || s.token == b)
            && mini_core::encode_inputs(&inputs(d, account, &steps)?) == calldata,
        "Factory calls do not match the posted batch."
    );
    trace["program"] = json!(program.to_checksum(None));
    trace["planHash"] = json!(keccak256(steps.abi_encode()));
    trace["plan"] = Value::Array(
        steps
            .iter()
            .map(|s| {
                json!({
                    "op":s.op,"token":if s.token==a {"A"} else {"B"},"amount":s.amount.to_string(),"account":s.account
                })
            })
            .collect(),
    );
    Ok(())
}
