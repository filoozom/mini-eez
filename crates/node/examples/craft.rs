//! Test tool for e2e/adversarial.sh: builds (optionally malformed) signed L2 transactions.
//!
//! craft --seed <hex32> --rid <n> --chain <n> --registry <addr> --vault <addr> --nonce <n>
//!       [--sign-rid <n>] [--corrupt-sig] [--trailing] '<ops json>'
//!   (the signing domain is chain/registry/vault/rid; --sign-rid signs for another rollup id)
//!   ops json: [{"transfer":[token,to,amount]}, {"l1call":[target,"0xdata"]},
//!              {"bridgeOut":[token,amount]} | {"bridgeOut":[token,amount,l1To]}, {"bridgeIn":[token,amount]}]
//!   amount: decimal string, or {"op":i,"word":w} (ResultWord)
//! Prints the 0x-hex Tx encoding.
//! craft addr --seed <hex32>   prints the L2 address

use alloy_primitives::hex;
use mini_stf::{Address, Dest, Op, TxBody, U256, Value as V, crypto::signing::Signer};
use serde_json::Value;

fn opt(args: &[String], k: &str) -> Option<String> {
    args.iter().position(|a| a == k).and_then(|i| args.get(i + 1).cloned())
}

fn addr(v: &Value) -> Address {
    let b = hex::decode(v.as_str().expect("address string")).expect("address hex");
    Address(b.try_into().expect("20 bytes"))
}

fn amount(v: &Value) -> V {
    match v {
        Value::String(s) => V::Literal(U256::from_str_radix(s, 10).expect("decimal amount")),
        Value::Object(o) => {
            V::ResultWord { op_index: o["op"].as_u64().unwrap() as u16, word: o["word"].as_u64().unwrap() as u16 }
        }
        _ => panic!("bad amount {v}"),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let seed: [u8; 32] = hex::decode(opt(&args, "--seed").expect("--seed")).unwrap().try_into().unwrap();
    let signer = Signer::from_seed(&seed);
    if args.first().map(String::as_str) == Some("addr") {
        println!("0x{}", hex::encode(signer.address().0));
        return;
    }
    let rid: u64 = opt(&args, "--rid").expect("--rid").parse().unwrap();
    let sign_rid: u64 = opt(&args, "--sign-rid").map(|s| s.parse().unwrap()).unwrap_or(rid);
    let nonce: u64 = opt(&args, "--nonce").expect("--nonce").parse().unwrap();
    let last = args.last().expect("ops json");
    let text = match last.strip_prefix('@') {
        Some(path) => std::fs::read_to_string(path).expect("read ops file"),
        None => last.clone(),
    };
    let ops_json: Value = serde_json::from_str(&text).expect("ops json");
    let ops = ops_json
        .as_array()
        .expect("ops array")
        .iter()
        .map(|o| {
            let (k, a) = o.as_object().unwrap().iter().next().unwrap();
            let a = a.as_array().unwrap();
            match k.as_str() {
                "transfer" => Op::Transfer { token: addr(&a[0]), to: addr(&a[1]), amount: amount(&a[2]) },
                "l1call" => Op::L1Call { target: addr(&a[0]), data: hex::decode(a[1].as_str().unwrap()).unwrap() },
                "bridgeOut" => Op::BridgeOut {
                    token: addr(&a[0]),
                    amount: amount(&a[1]),
                    dest: a.get(2).map_or(Dest::OwnProxy, |t| Dest::L1Address(addr(t))),
                },
                "bridgeIn" => Op::BridgeIn { token: addr(&a[0]), amount: amount(&a[1]) },
                _ => panic!("unknown op {k}"),
            }
        })
        .collect();
    let dom = mini_stf::Domain {
        chain_id: opt(&args, "--chain").expect("--chain").parse().unwrap(),
        registry: addr(&Value::String(opt(&args, "--registry").expect("--registry"))),
        rollup_id: sign_rid,
    };
    let vault = addr(&Value::String(opt(&args, "--vault").expect("--vault")));
    let mut tx = signer.sign(&dom, vault, TxBody { nonce, ops });
    if args.iter().any(|a| a == "--corrupt-sig") {
        tx.auth.sig[100] ^= 1;
    }
    let mut enc = tx.encode();
    if args.iter().any(|a| a == "--trailing") {
        enc.push(0);
    }
    println!("{}", hex::encode_prefixed(enc));
}
