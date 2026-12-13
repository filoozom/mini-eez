//! Writes Zisk input files for the eez-mini guest and the digest each must commit.
//!
//! Usage: `eez-mini-inputgen <out-dir>`
//!
//! For every case it writes `<out-dir>/<name>.bin` (Zisk stdin frame: `u64 LE len ‖ witness ‖
//! zero pad to 8`) and one line in `<out-dir>/expected.txt`:
//! `<name> <0x digest | INVALID> <u32 LE words as ziskemu -c prints them | error>`.
//! The digest is `mini_core::prove(witness)` computed natively. Every witness is the minimal one
//! the node would send: the pre-state's trie reduced to the paths the batch touched (recorder).

use mini_core::{BatchBuilder, BatchError, Input, encode_inputs, encode_witness, prove};
use mini_stf::abi::{call_addr_addr_u256, selector, word_address, word_bool, word_u256};
use mini_stf::crypto::signing::Signer;
use mini_stf::{
    Address, BRIDGE, Config, Dest, Domain, L1CallRequest, L1CallResult, LEDGER, Op, State, Tx,
    TxBody, TxOutcome, U256, Value,
};
use std::fmt::Write as _;
use std::path::Path;

// Live deployment (contracts/deployments/anvil-fork.json, Chiado fork).
const RID: u64 = 5;
const DOM: Domain = Domain {
    chain_id: 10200,
    registry: Address([
        0x3B, 0x1d, 0x21, 0x2f, 0x8f, 0x35, 0x2c, 0x2D, 0x93, 0x34, 0x73, 0x3a, 0xa3, 0x1c, 0xF7, 0x54,
        0x6F, 0x15, 0xC2, 0x39,
    ]),
    rollup_id: RID,
};
const POSTER: &str = "70997970C51812dc3A010C7d01b50e0d17dc79C8"; // Anvil key #1, the e2e poster
const FILLER: &str = "f111111111111111111111111111111111111111"; // token of the state-size filler
const VKEY: &str = "e7d1fc9a1072c1e63a5d2f50487031e469fc7fcc547214df95bee73a1307cc8a";
const VAULT: &str = "313F922BE1649cEc058EC0f076664500c78bdc0b";
const TOKEN_A: &str = "c0Bb1650A8eA5dDF81998f17B5319afD656f4c11";
const TOKEN_B: &str = "5322471a7E37Ac2B8902cFcba84d266b37D811A0";
const AMM: &str = "90c84237fDdf091b1E63f369AF122EB46000bc70";
const L1_DEMO: &str = "3D63c50AD04DD5aE394CAB562b7691DD5de7CF6f";

fn hex32(s: &str) -> [u8; 32] {
    let v = unhex(s);
    v.try_into().expect("32 bytes")
}
fn addr(s: &str) -> Address {
    Address(unhex(s).try_into().expect("20 bytes"))
}
fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex"))
        .collect()
}
fn hex(b: &[u8]) -> String {
    b.iter().fold(String::new(), |mut s, x| {
        write!(s, "{x:02x}").unwrap();
        s
    })
}
fn eth(n: u64) -> U256 {
    U256::from(n) * U256::from(10u64.pow(18))
}

fn signer(i: u8) -> Signer {
    Signer::from_seed(&[i; 32])
}

/// Genesis plus `extra` filler balances (one trie key each) of an unrelated token.
fn genesis(extra: usize) -> State {
    let mut s = State::new(Config {
        vault_l1: addr(VAULT),
    });
    assert!(s.mint(addr(TOKEN_A), signer(1).address(), eth(1000)).unwrap());
    assert!(s.mint(addr(TOKEN_B), signer(2).address(), eth(20)).unwrap());
    for i in 0..extra {
        let mut a = [0x10u8; 20];
        a[16..].copy_from_slice(&(i as u32).to_be_bytes());
        assert!(s.credit(addr(FILLER), Address(a), U256::from(1 + i as u64)).unwrap());
    }
    s.root(); // hash once (fills the cache every clone shares)
    s
}

/// A builder with the witness recorder on.
fn builder(pre: &State) -> BatchBuilder {
    let mut start = pre.clone();
    start.touched = Some(Default::default());
    BatchBuilder::new(start, DOM)
}

fn call(sig: &str, words: &[[u8; 32]]) -> Vec<u8> {
    let mut d = selector(sig).to_vec();
    words.iter().for_each(|w| d.extend_from_slice(w));
    d
}

/// The node's L1 simulation stand-in (vault / ERC-20 / AMM semantics per contracts/README):
/// release/releaseToProxy/approve -> bool true, pull -> uint256 amount, swap -> 95.3% out.
fn simulate(c: &L1CallRequest) -> L1CallResult {
    let sel = &c.data[..4];
    let ret = if sel == selector("swap(address,address,uint256)") {
        let amount_in = U256::from_be_slice(&c.data[68..100]);
        word_u256(amount_in * U256::from(953) / U256::from(1000))
    } else if sel == selector("pull(address,address,uint256)") {
        c.data[68..100].try_into().unwrap()
    } else {
        word_bool(true)
    };
    L1CallResult {
        success: true,
        return_data: ret.to_vec(),
    }
}

/// Runs the resumable dry-run with simulated L1 results, then commits the tx.
fn push_tx(b: &mut BatchBuilder, tx: Tx) {
    let mut results = Vec::new();
    loop {
        match b.try_tx(&tx, &results).unwrap() {
            TxOutcome::NeedL1Result(c) => results.push(simulate(&c)),
            TxOutcome::Done { .. } => break,
            TxOutcome::Invalid(r) => panic!("invalid tx: {r:?}"),
        }
    }
    b.push_tx(tx, results).expect("push_tx");
}

/// SPEC demo: bridge 100 A out to own proxy, approve AMM, swap A->B, approve vault, bridge B in.
fn demo_tx(s: &Signer, nonce: u64) -> Tx {
    let (a, b, amm, vault) = (addr(TOKEN_A), addr(TOKEN_B), addr(AMM), addr(VAULT));
    let amount = eth(100);
    let ops = vec![
        Op::BridgeOut {
            token: a,
            amount: Value::Literal(amount),
            dest: Dest::OwnProxy,
        },
        Op::L1Call {
            target: a,
            data: call(
                "approve(address,uint256)",
                &[word_address(amm), word_u256(amount)],
            ),
        },
        Op::L1Call {
            target: amm,
            data: call(
                "swap(address,address,uint256)",
                &[word_address(a), word_address(b), word_u256(amount)],
            ),
        },
        Op::L1Call {
            target: b,
            data: call(
                "approve(address,uint256)",
                &[word_address(vault), word_u256(U256::MAX)],
            ),
        },
        Op::BridgeIn {
            token: b,
            amount: Value::ResultWord {
                op_index: 2,
                word: 0,
            },
        },
    ];
    s.sign(&DOM, addr(VAULT), TxBody { nonce, ops })
}

fn transfer_tx(s: &Signer, nonce: u64, token: Address, to: Address, amount: U256) -> Tx {
    s.sign(
        &DOM,
        addr(VAULT),
        TxBody {
            nonce,
            ops: vec![Op::Transfer {
                token,
                to,
                amount: Value::Literal(amount),
            }],
        },
    )
}

fn ledger_transfer(token: Address, to: Address, amount: U256) -> Vec<u8> {
    call_addr_addr_u256("transfer(address,address,uint256)", token, to, amount)
}

struct Case {
    name: String,
    witness: Vec<u8>,
}

/// Minimal witness: `pre` reduced to the keys the batch touched. With `insufficient`, one
/// touched key whose path then really is missing is left out.
fn case_with(name: &str, pre: &State, b: BatchBuilder, insufficient: bool) -> Case {
    let (call_data, out) = b.finish();
    let mut keys: Vec<_> = out.post_state.touched.iter().flatten().copied().collect();
    if insufficient {
        let i = (0..keys.len())
            .find(|&i| {
                let mut fewer = keys.clone();
                let k = fewer.remove(i);
                pre.clone().witness(&fewer).trie.get(k).is_err()
            })
            .expect("some touched path can be removed");
        keys.remove(i);
    }
    let w = pre.clone().witness(&keys);
    Case {
        name: name.into(),
        witness: encode_witness(&DOM, hex32(VKEY), addr(POSTER), &w, &call_data),
    }
}

fn case(name: &str, pre: &State, b: BatchBuilder) -> Case {
    case_with(name, pre, b, false)
}

fn cases() -> Vec<Case> {
    let (a, b_tok) = (addr(TOKEN_A), addr(TOKEN_B));
    let (alice, bob, carol) = (signer(1), signer(2), signer(3));
    let mut v = Vec::new();

    // (a) empty batch
    let pre = genesis(0);
    v.push(case("a-empty", &pre, builder(&pre)));

    // (b) one ML-DSA-44 tx: the 5-op demo round trip
    let mut bb = builder(&pre);
    push_tx(&mut bb, demo_tx(&alice, 0));
    let demo_case = case("b-demo", &pre, bb.clone());
    // (e) the same batch with one needed trie path missing from the witness
    v.push(case_with("e-insufficient", &pre, bb, true));

    // (d) the same witness with one signature byte flipped
    let w = mini_core::decode_witness(&demo_case.witness).unwrap();
    let mut cd = mini_core::decode_inputs(w.call_data).unwrap();
    if let Input::L2Tx { tx, .. } = &mut cd[0] {
        tx.auth.sig[100] ^= 0x01;
    }
    let tampered = encode_witness(&DOM, w.vkey, w.poster, &w.pre_state, &encode_inputs(&cd));
    v.push(demo_case);

    // (c) mixed: 3 L2 txs + 4 L1 calls
    let mut bb = builder(&pre);
    push_tx(&mut bb, transfer_tx(&alice, 0, a, bob.address(), eth(300)));
    push_tx(
        &mut bb,
        bob.sign(
            &DOM,
            addr(VAULT),
            TxBody {
                nonce: 0,
                ops: vec![Op::BridgeOut {
                    token: a,
                    amount: Value::Literal(eth(50)),
                    dest: Dest::L1Address(addr(L1_DEMO)),
                }],
            },
        ),
    );
    push_tx(&mut bb, demo_tx(&alice, 1));
    let depositor = addr("70997970C51812dc3A010C7d01b50e0d17dc79C8");
    let mint = call_addr_addr_u256(
        "mint(address,address,uint256)",
        a,
        depositor,
        eth(10),
    );
    assert!(bb.push_l1_call(addr(VAULT), BRIDGE, mint.clone()).success); // vault.deposit
    assert!(!bb.push_l1_call(depositor, BRIDGE, mint).success); // unauthorized mint
    assert!(
        bb.push_l1_call(depositor, LEDGER, ledger_transfer(a, carol.address(), eth(4)))
            .success
    );
    let bal = call(
        "balanceOf(address,address)",
        &[word_address(b_tok), word_address(alice.address())],
    );
    assert!(bb.push_l1_call(addr(L1_DEMO), LEDGER, bal).success); // read
    v.push(case("c-mixed", &pre, bb));

    v.push(Case {
        name: "d-tampered".into(),
        witness: tampered,
    });

    // Scaling series for marginal costs.
    // N single-transfer L2 txs from N distinct signers (state grows by the signers' entries).
    for n in [1usize, 2, 4] {
        let mut pre = genesis(0);
        for i in 0..n {
            assert!(pre.mint(a, signer(10 + i as u8).address(), eth(5)).unwrap());
        }
        let mut bb = builder(&pre);
        for i in 0..n {
            let s = signer(10 + i as u8);
            push_tx(&mut bb, transfer_tx(&s, 0, a, carol.address(), eth(1)));
        }
        v.push(case(&format!("s-xfer{n}"), &pre, bb));
    }
    // M LEDGER.transfer L1 calls from one L1 address.
    let l1calls = |pre: &State, m: usize| {
        let mut pre = pre.clone();
        assert!(pre.mint(a, depositor, eth(100)).unwrap());
        let mut bb = builder(&pre);
        for i in 0..m {
            let mut to = [0x20u8; 20];
            to[19] = i as u8;
            assert!(
                bb.push_l1_call(depositor, LEDGER, ledger_transfer(a, Address(to), eth(1)))
                    .success
            );
        }
        (pre, bb)
    };
    for m in [1usize, 4, 16] {
        let (pre, bb) = l1calls(&genesis(0), m);
        v.push(case(&format!("s-l1call{m}"), &pre, bb));
    }
    // State-size scaling: the demo tx and 16 L1 calls on pre-states with N extra keys. The big
    // trie is built natively; the witness carries only the touched paths.
    let sizes: Vec<usize> = std::env::var("STATE_SIZES")
        .map(|s| s.split(',').map(|x| x.parse().unwrap()).collect())
        .unwrap_or(vec![1_000, 100_000, 1_000_000]);
    for n in sizes {
        let tag = match n {
            1_000_000 => "1m".to_string(),
            n if n % 1000 == 0 => format!("{}k", n / 1000),
            n => n.to_string(),
        };
        let t0 = std::time::Instant::now();
        let pre = genesis(n);
        eprintln!("state with {n} extra keys built in {:.1?}", t0.elapsed());
        let mut bb = builder(&pre);
        push_tx(&mut bb, demo_tx(&alice, 0));
        v.push(case(&format!("s-demo-state{tag}"), &pre, bb));
        let (pre, bb) = l1calls(&pre, 16);
        v.push(case(&format!("s-l1call16-state{tag}"), &pre, bb));
    }
    v
}

fn main() {
    let out = std::env::args().nth(1).unwrap_or_else(|| "inputs".into());
    let out = Path::new(&out);
    std::fs::create_dir_all(out).unwrap();
    let mut expected = String::new();
    for c in cases() {
        let mut frame = (c.witness.len() as u64).to_le_bytes().to_vec();
        frame.extend_from_slice(&c.witness);
        frame.resize(frame.len().div_ceil(8) * 8, 0);
        std::fs::write(out.join(format!("{}.bin", c.name)), &frame).unwrap();
        let line = match prove(&c.witness) {
            Ok(d) => {
                let words: Vec<String> = d
                    .chunks(4)
                    .map(|w| format!("{:08x}", u32::from_le_bytes(w.try_into().unwrap())))
                    .collect();
                format!("{} 0x{} {}", c.name, hex(&d), words.join(" "))
            }
            Err(e @ BatchError::InvalidTx { .. }) if c.name.starts_with("d-") => {
                format!("{} INVALID {e:?}", c.name)
            }
            Err(e @ BatchError::MissingWitness { .. }) if c.name.starts_with("e-") => {
                format!("{} INVALID {e:?}", c.name)
            }
            Err(e) => panic!("{}: unexpected error {e:?}", c.name),
        };
        let trie = mini_core::decode_witness(&c.witness).unwrap().pre_state.trie.encode().len();
        println!("{line}  ({} witness bytes, {trie} of them trie)", c.witness.len());
        writeln!(expected, "{line}").unwrap();
    }
    std::fs::write(out.join("expected.txt"), expected).unwrap();
}
