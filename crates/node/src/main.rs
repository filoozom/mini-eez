//! `mini-node`: the eez-mini node (follower / sequencer / composer / ECDSA attester) and its CLI.
//! See the top-level README.md for configuration and the operator runbook.

mod calls;
mod check;
mod explain;
mod follower;
mod l1;
mod node;
#[cfg(test)]
mod offline;
mod program;
mod server;
mod sim;

#[cfg(test)]
use alloy_primitives::B256;
use alloy_primitives::{Address, U256, hex};
use anyhow::{Context, Result, anyhow, bail};
use calls::{call_words, round_trip_ops, word_addr, word_u256};
use l1::{Deployment, Rpc, as_addr, as_b256, as_u256, root_of};
use mini_stf::{Dest, Op, TxBody, Value as V, crypto::signing::Signer};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const USAGE: &str = "\
mini-node — eez-mini node and CLI

NODE
  mini-node run [--follower]          env: MINI_L1_RPC, MINI_DEPLOYMENTS, MINI_RPC_ADDR,
                                           MINI_POSTER_KEY, MINI_PROVER_KEY, MINI_SUBMIT=anvil|relay,
                                           MINI_BUILDER_URL, MINI_SLOT_MS, MINI_HOLD_FILE,
                                           MINI_PRE_SUBMIT_HOOK
TOOLS
  mini-node explain <witness.bin>  replay a raw or Zisk-framed witness as JSON
  mini-node check --registry <addr>  test L1 RPC and registry before deployment (read only)
  mini-node check                  compare deployment config with L1 (read only)
  mini-node history [--export-witnesses <new-dir>]  replay L1 and optionally write Zisk frames
  mini-node genesis-root --vault <addr>
  mini-node keygen [--seed <hex32>]
CLIENT (node at --rpc <url> or $MINI_RPC, default http://127.0.0.1:8547)
  mini-node send --seed <hex32> [--nonce N] [--no-wait] transfer <token> <to> <amount>
  mini-node send --seed <hex32> [--nonce N] [--no-wait] bridge-out <token> <amount> [<l1 to>]
  mini-node send --seed <hex32> [--nonce N] [--no-wait] round-trip <amountA> [<slippage bps>]
  mini-node balance <token> <owner> | supply <token> | nonce <addr> | receipt <hash> | root | info";

fn main() {
    #[allow(deprecated)] // ring has no post-quantum kex; fine for JSON-RPC to an L1 node
    let _ = rustls::crypto::ring::default_provider().install_default();
    if let Err(e) = real_main() {
        eprintln!("error: {e:#}");
        std::process::exit(1);
    }
}

fn real_main() -> Result<()> {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let rpc_url = take_opt(&mut args, "--rpc")?
        .or_else(|| std::env::var("MINI_RPC").ok())
        .unwrap_or_else(|| "http://127.0.0.1:8547".into());
    let cmd = if args.is_empty() { String::new() } else { args.remove(0) };
    let node = Rpc::new(&rpc_url);
    let a = |i: usize| args.get(i).cloned().ok_or_else(|| anyhow!("missing argument\n{USAGE}"));
    match cmd.as_str() {
        "--help" | "-h" | "help" => {
            println!("{USAGE}");
            Ok(())
        }
        "run" => {
            anyhow::ensure!(args.is_empty() || args == ["--follower"], "run accepts only --follower");
            run(!args.is_empty())
        }
        "explain" => {
            anyhow::ensure!(args.len() == 1, "{USAGE}");
            print(explain::file(&a(0)?)?)
        }
        "check" if args.first().is_some_and(|s| s == "--registry") => {
            anyhow::ensure!(args.len() == 2, "{USAGE}");
            print(check::registry(&l1_rpc(), a(1)?.parse()?)?)
        }
        "check" | "history" => {
            let (rpc, d) = deployment()?;
            let export = take_opt(&mut args, "--export-witnesses")?.map(std::path::PathBuf::from);
            anyhow::ensure!(args.is_empty() && (cmd == "history" || export.is_none()), "{USAGE}");
            if cmd == "check" {
                print(check::deployment(&rpc, &d)?)
            } else {
                print(explain::history(rpc, d, export.as_deref())?)
            }
        }
        "genesis-root" => {
            let vault: Address = take_opt(&mut args, "--vault")?.context("--vault required")?.parse()?;
            println!("{}", root_of(&l1::genesis(vault)));
            Ok(())
        }
        "keygen" => {
            let seed = match take_opt(&mut args, "--seed")? {
                Some(s) => parse_seed(&s)?,
                None => {
                    let mut s = [0u8; 32];
                    std::io::Read::read_exact(&mut std::fs::File::open("/dev/urandom")?, &mut s)?;
                    s
                }
            };
            let addr = l1::to_l1(Signer::from_seed(&seed).address());
            println!("{}", json!({"seed": hex::encode_prefixed(seed), "address": addr}));
            Ok(())
        }
        "send" => send(&node, args),
        "balance" => print(json!(as_u256(&node.call("mini_getBalance", json!([a(0)?, a(1)?]))?)?.to_string())),
        "supply" => print(json!(as_u256(&node.call("mini_getSupply", json!([a(0)?]))?)?.to_string())),
        "nonce" => print(node.call("mini_getNonce", json!([a(0)?]))?),
        "receipt" => print(node.call("mini_getTransactionReceipt", json!([a(0)?]))?),
        "root" => print(node.call("mini_stateRoot", json!([]))?),
        "info" => print(node.call("mini_info", json!([]))?),
        _ => bail!("{USAGE}"),
    }
}

fn print(v: Value) -> Result<()> {
    match v {
        Value::String(s) => println!("{s}"),
        v => println!("{v}"),
    }
    Ok(())
}

fn take_opt(args: &mut Vec<String>, name: &str) -> Result<Option<String>> {
    let Some(i) = args.iter().position(|x| x == name) else { return Ok(None) };
    if i + 1 >= args.len() {
        bail!("{name} needs a value");
    }
    let v = args.remove(i + 1);
    args.remove(i);
    Ok(Some(v))
}

fn parse_seed(s: &str) -> Result<[u8; 32]> {
    hex::decode(s)?.try_into().map_err(|_| anyhow!("seed must be 32 bytes"))
}

fn env(k: &str) -> Option<String> {
    std::env::var(k).ok().filter(|v| !v.is_empty())
}

// ------------------------------------------------------------------ node

fn l1_rpc() -> Rpc {
    let url = env("MINI_L1_RPC").unwrap_or_else(|| "http://127.0.0.1:8545".into());
    Rpc::new(&url)
}

fn deployment() -> Result<(Rpc, Arc<Deployment>)> {
    let path = env("MINI_DEPLOYMENTS").unwrap_or_else(|| "contracts/deployments/deployments.json".into());
    Ok((l1_rpc(), Arc::new(Deployment::load(&path)?)))
}

fn run(follower_only: bool) -> Result<()> {
    let addr = env("MINI_RPC_ADDR").unwrap_or_else(|| "127.0.0.1:8547".into());
    let (rpc, d) = deployment()?;
    check::deployment(&rpc, &d)?;
    let chain = d.chain_id;
    eprintln!(
        "[node] rollup {} on chain {chain}, EEZ {}, vault {}, BRIDGE proxy {}, LEDGER proxy {}, mode {}",
        d.rollup_id,
        d.eez,
        d.vault,
        d.bridge_proxy,
        d.ledger_proxy,
        if follower_only { "follower" } else { "sequencer" }
    );

    let composer = if follower_only {
        None
    } else {
        let poster = l1::key_from_env("MINI_POSTER_KEY")?;
        let prover = l1::key_from_env("MINI_PROVER_KEY")?;
        let signer = l1::address_of(&prover);
        let expected = as_addr(&d.json["proofSigner"]).context("deployments.json proofSigner")?;
        if expected != signer {
            bail!("MINI_PROVER_KEY is {signer}, deployments.json proofSigner is {expected:?}");
        }
        let submit = match env("MINI_SUBMIT").as_deref().unwrap_or("relay") {
            "anvil" => node::Submit::Anvil,
            "relay" => node::Submit::Relay(Rpc::new(
                &env("MINI_BUILDER_URL").context("MINI_BUILDER_URL required for MINI_SUBMIT=relay")?,
            )),
            other => bail!("MINI_SUBMIT must be anvil or relay, not {other}"),
        };
        eprintln!("[node] poster {}, proof signer {signer}", l1::address_of(&poster));
        let mut c = node::Composer::new(rpc.clone(), d.clone(), poster, Box::new(node::EcdsaProver(prover)), submit);
        if let Some(ms) = env("MINI_SLOT_MS") {
            c.slot = Duration::from_millis(ms.parse()?);
        }
        c.hold_file = env("MINI_HOLD_FILE").map(Into::into);
        c.pre_submit_hook = env("MINI_PRE_SUBMIT_HOOK");
        Some(c)
    };

    let sh = Arc::new(Mutex::new(node::Shared::default()));
    let srv = server::Server { rpc: rpc.clone(), d: d.clone(), sh: sh.clone(), sequencer: !follower_only };
    server::serve(&addr, Arc::new(srv))?;
    node::run(rpc, d, sh, composer)
}

// ------------------------------------------------------------------ client: send

fn send(node: &Rpc, mut args: Vec<String>) -> Result<()> {
    let signer = Signer::from_seed(&parse_seed(&take_opt(&mut args, "--seed")?.context("--seed required")?)?);
    let nonce = take_opt(&mut args, "--nonce")?;
    let wait = !args.iter().any(|x| x == "--no-wait");
    args.retain(|x| x != "--no-wait");
    let me = l1::to_l1(signer.address());
    let a = |i: usize| args.get(i).cloned().ok_or_else(|| anyhow!("missing argument\n{USAGE}"));
    let addr = |s: String| -> Result<mini_stf::Address> { Ok(l1::to_l2(s.parse()?)) };
    let amount = |s: String| -> Result<U256> { Ok(U256::from_str_radix(&s, 10)?) };
    let info = node.call("mini_info", json!([]))?;
    let dom = mini_stf::Domain {
        chain_id: info["chainId"].as_u64().context("chainId")?,
        registry: l1::to_l2(as_addr(&info["eez"])?),
        rollup_id: info["rollupId"].as_u64().context("rollupId")?,
    };
    let vault = l1::to_l2(as_addr(&info["vault"])?);

    let ops = match a(0)?.as_str() {
        "transfer" => vec![Op::Transfer { token: addr(a(1)?)?, to: addr(a(2)?)?, amount: V::Literal(amount(a(3)?)?) }],
        "bridge-out" => {
            let dest = match args.get(3) {
                Some(to) => Dest::L1Address(addr(to.clone())?),
                None => Dest::OwnProxy,
            };
            vec![Op::BridgeOut { token: addr(a(1)?)?, amount: V::Literal(amount(a(2)?)?), dest }]
        }
        "round-trip" => {
            let amt = amount(a(1)?)?;
            let bps = args.get(2).map(|s| s.parse::<u64>()).transpose()?.unwrap_or(100);
            round_trip_ops(node, &info, signer.address(), amt, bps)?
        }
        other => bail!("unknown send kind {other}\n{USAGE}"),
    };
    let nonce = match nonce {
        Some(n) => n.parse()?,
        None => node.call("mini_getNonce", json!([me]))?.as_u64().context("nonce")?,
    };
    let tx = signer.sign(&dom, vault, TxBody { nonce, ops });
    let hash = as_b256(&node.call("mini_sendTransaction", json!([hex::encode_prefixed(tx.encode())]))?)?;
    eprintln!("sent L2 tx {hash} from {me} (nonce {nonce})");
    if !wait {
        println!("{hash}");
        return Ok(());
    }
    for _ in 0..600 {
        let r = node.call("mini_getTransactionReceipt", json!([hash]))?;
        if matches!(r["status"].as_str(), Some("included" | "dropped" | "rejected" | "reorged")) {
            println!("{}", json!({"hash": hash, "receipt": r}));
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    bail!("timed out waiting for {hash}")
}
