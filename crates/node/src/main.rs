//! Inspect EEZ deployments and derive settled rollup state.

mod calls;
mod check;
mod explain;
pub mod follower;
pub mod l1;
mod node;
pub mod sim;

use alloy_primitives::Address;
use anyhow::{Context, Result, anyhow, bail};
use calls::{call_words, word_addr, word_u256};
use l1::{Deployment, Rpc, root_of};
use serde_json::Value;
use std::sync::Arc;

const USAGE: &str = "\
mini-node — eez-mini node and CLI

TOOLS
  mini-node explain <witness.bin>  replay a raw or Zisk-framed witness as JSON
  mini-node check --registry <addr>  test L1 RPC and registry before deployment (read only)
  mini-node check                  compare deployment config with L1 (read only)
  mini-node history [--export-witnesses <new-dir>]  replay L1 and optionally write Zisk frames
  mini-node genesis-root --vault <addr>";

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
    let cmd = if args.is_empty() { String::new() } else { args.remove(0) };
    let a = |i: usize| args.get(i).cloned().ok_or_else(|| anyhow!("missing argument\n{USAGE}"));
    match cmd.as_str() {
        "--help" | "-h" | "help" => {
            println!("{USAGE}");
            Ok(())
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
