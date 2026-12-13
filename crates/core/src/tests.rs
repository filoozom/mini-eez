use super::*;
use alloc::vec;
use mini_codec::{U256 as AU256, l2_to_l1_call_hash};
use mini_stf::abi::{call_addr_addr_u256, selector, word_address, word_bool, word_u256};
use mini_stf::crypto::signing::Signer;
use mini_stf::{BRIDGE, Config, Dest, LEDGER, Op, TxBody, U256, Value};

const RID: u64 = 7;
const DOM: Domain = dom(RID);
const POSTER: Address = Address([0x50; 20]);

const fn dom(rollup_id: u64) -> Domain {
    Domain {
        chain_id: 10200,
        registry: Address([0x3b; 20]),
        rollup_id,
    }
}
const VAULT: Address = Address([0xAA; 20]);
const TOKEN_A: Address = Address([0x0A; 20]);
const TOKEN_B: Address = Address([0x0B; 20]);
const AMM: Address = Address([0xEE; 20]);

fn alice() -> Signer {
    Signer::from_seed(&[1; 32])
}
fn bob() -> Signer {
    Signer::from_seed(&[2; 32])
}

fn genesis() -> State {
    let mut s = State::new(Config { vault_l1: VAULT });
    assert!(s.mint(TOKEN_A, alice().address(), U256::from(1000)).unwrap());
    s
}

fn ok(ret: [u8; 32]) -> L1CallResult {
    L1CallResult {
        success: true,
        return_data: ret.to_vec(),
    }
}

fn call(sig: &str, words: &[[u8; 32]]) -> Vec<u8> {
    let mut d = selector(sig).to_vec();
    words.iter().for_each(|w| d.extend_from_slice(w));
    d
}

/// Stand-in for the node's L1 simulation of the demo flow (AMM pays 95 per 100).
fn simulate(c: &L1CallRequest) -> L1CallResult {
    if c.data[..4] == selector("swap(address,address,uint256)") {
        ok(word_u256(U256::from(95)))
    } else if c.data[..4] == selector("pull(address,address,uint256)") {
        ok(c.data[68..100].try_into().unwrap())
    } else {
        ok(word_bool(true))
    }
}

/// Runs `tx` through the builder's resumable dry-run, then commits it.
fn build_tx(b: &mut BatchBuilder, tx: Tx) -> Vec<L1CallResult> {
    let mut results = Vec::new();
    loop {
        match b.try_tx(&tx, &results).unwrap() {
            TxOutcome::NeedL1Result(c) => results.push(simulate(&c)),
            TxOutcome::Done { .. } => break,
            TxOutcome::Invalid(r) => panic!("invalid: {r:?}"),
        }
    }
    b.push_tx(tx, results.clone()).unwrap();
    results
}

fn demo_tx(nonce: u64) -> Tx {
    let amount = word_u256(U256::from(100));
    let ops = vec![
        Op::BridgeOut {
            token: TOKEN_A,
            amount: Value::Literal(U256::from(100)),
            dest: Dest::OwnProxy,
        },
        Op::L1Call {
            target: TOKEN_A,
            data: call("approve(address,uint256)", &[word_address(AMM), amount]),
        },
        Op::L1Call {
            target: AMM,
            data: call(
                "swap(address,address,uint256)",
                &[word_address(TOKEN_A), word_address(TOKEN_B), amount],
            ),
        },
        Op::L1Call {
            target: TOKEN_B,
            data: call(
                "approve(address,uint256)",
                &[word_address(VAULT), word_u256(U256::MAX)],
            ),
        },
        Op::BridgeIn {
            token: TOKEN_B,
            amount: Value::ResultWord {
                op_index: 2,
                word: 0,
            },
        },
    ];
    alice().sign(&DOM, VAULT, TxBody { nonce, ops })
}

#[test]
fn demo_round_trip() {
    let pre = genesis();
    let user = alice().address();
    let mut b = BatchBuilder::new(pre.clone(), DOM);
    let results = build_tx(&mut b, demo_tx(0));
    assert_eq!(results.len(), 5);
    let (cd, out) = b.finish();

    assert_eq!(out.immediate_count, 1);
    assert_eq!(out.entries.len(), 1);
    let e = &out.entries[0];
    let a = |x: Address| mini_codec::Address::from(x.0);
    let ops = demo_tx(0).body.ops;
    let data = |i: usize| match &ops[i] {
        Op::L1Call { data, .. } => data.clone(),
        _ => unreachable!(),
    };
    let expect = [
        (
            BRIDGE,
            VAULT,
            call_addr_addr_u256(
                "releaseToProxy(address,address,uint256)",
                TOKEN_A,
                user,
                U256::from(100),
            ),
        ),
        (user, TOKEN_A, data(1)),
        (user, AMM, data(2)),
        (user, TOKEN_B, data(3)),
        (
            BRIDGE,
            VAULT,
            call_addr_addr_u256(
                "pull(address,address,uint256)",
                TOKEN_B,
                user,
                U256::from(95),
            ),
        ),
    ];
    assert_eq!(e.l2ToL1Calls.len(), 5);
    for (c, (src, tgt, data)) in e.l2ToL1Calls.iter().zip(expect) {
        assert_eq!(
            (c.sourceAddress, c.targetAddress, &c.data[..]),
            (a(src), a(tgt), &data[..])
        );
        assert_eq!(
            (c.sourceRollupId, c.value, c.isStatic),
            (RID, AU256::ZERO, false)
        );
    }
    // Rolling hash folds every call with its simulated result.
    let mut h = mini_codec::entry_seed(&e.rollupUpdates, B256::ZERO);
    for (c, r) in e.l2ToL1Calls.iter().zip(&results) {
        h = mini_codec::fold_call_begin(h, l2_to_l1_call_hash(c));
        h = mini_codec::fold_call_end(h, true, &r.return_data);
    }
    assert_eq!(e.rollingHash, h);
    assert_eq!(
        (e.proxyEntryHash, e.success, e.returnData.len()),
        (B256::ZERO, true, 0)
    );
    assert_eq!(e.rollupUpdates[0].currentRoot, B256::from(mini_stf::state_root(&pre)));
    assert_eq!(e.rollupUpdates[0].newRoot, B256::from(mini_stf::state_root(&out.post_state)));

    assert_eq!(out.post_state.balance(TOKEN_A, user).unwrap(), U256::from(900));
    assert_eq!(out.post_state.balance(TOKEN_B, user).unwrap(), U256::from(95));
    assert_eq!(out.post_state.nonce(user).unwrap(), 1);

    assert_eq!(execute_batch(&pre, &DOM, &cd).unwrap(), out);
}

fn mint(to: Address, amount: u64) -> Vec<u8> {
    call_addr_addr_u256(
        "mint(address,address,uint256)",
        TOKEN_A,
        to,
        U256::from(amount),
    )
}

/// 2 L2 txs, then 3 L1 calls (the middle one fails: mint from a non-vault caller).
fn mixed() -> (State, Vec<u8>, BatchOutput) {
    let pre = genesis();
    let (al, bo) = (alice(), bob());
    let mut b = BatchBuilder::new(pre.clone(), DOM);
    let t1 = al.sign(&DOM, VAULT,
        TxBody {
            nonce: 0,
            ops: vec![Op::Transfer {
                token: TOKEN_A,
                to: bo.address(),
                amount: Value::Literal(U256::from(300)),
            }],
        },
    );
    build_tx(&mut b, t1);
    let t2 = bo.sign(&DOM, VAULT,
        TxBody {
            nonce: 0,
            ops: vec![Op::BridgeOut {
                token: TOKEN_A,
                amount: Value::Literal(U256::from(50)),
                dest: Dest::L1Address(Address([0x55; 20])),
            }],
        },
    );
    build_tx(&mut b, t2);
    assert!(
        b.push_l1_call(VAULT, BRIDGE, mint(Address([0x66; 20]), 10))
            .success
    );
    let bad = b.push_l1_call(Address([0x99; 20]), BRIDGE, mint(Address([0x66; 20]), 10));
    assert!(!bad.success);
    assert_eq!(
        bad.returnData[..],
        mini_stf::abi::error_string("unauthorized")[..]
    );
    let xfer = call_addr_addr_u256(
        "transfer(address,address,uint256)",
        TOKEN_A,
        Address([0x77; 20]),
        U256::from(5),
    );
    assert!(b.push_l1_call(Address([0x66; 20]), LEDGER, xfer).success);
    assert!(
        b.push(Input::L2Tx {
            tx: demo_tx(1),
            results: vec![]
        }) == Err(BatchError::Misordered)
    );
    let (cd, out) = b.finish();
    (pre, cd, out)
}

#[test]
fn mixed_batch_chains_roots() {
    let (pre, cd, out) = mixed();
    assert_eq!(out.entries.len(), 5);
    assert_eq!(out.roots.len(), 6);
    assert_eq!(out.immediate_count, 2);
    assert_eq!(out.roots[0], B256::from(mini_stf::state_root(&pre)));
    assert_eq!(out.roots[5], B256::from(mini_stf::state_root(&out.post_state)));
    for (i, e) in out.entries.iter().enumerate() {
        let u = &e.rollupUpdates[0];
        assert_eq!(
            (u.rollupId, u.currentRoot, u.newRoot),
            (RID, out.roots[i], out.roots[i + 1])
        );
        assert_eq!(e.destinationRollupId, RID);
        assert_eq!(e.proxyEntryHash == B256::ZERO, i < 2);
    }
    assert_eq!(out.roots[3], out.roots[4], "failing call keeps the root");
    assert!(
        out.roots
            .windows(2)
            .enumerate()
            .all(|(i, w)| i == 3 || w[0] != w[1])
    );
    let batch = mini_codec::spec_batch(
        RID,
        out.entries.clone(),
        Default::default(),
        cd.clone().into(),
        Bytes::new(),
    );
    assert_eq!(batch.immediateEntryCount, AU256::from(out.immediate_count));
    assert_eq!(
        out.post_state.balance(TOKEN_A, Address([0x77; 20])).unwrap(),
        U256::from(5)
    );
    assert_eq!(execute_batch(&pre, &DOM, &cd).unwrap(), out);
    assert_eq!(encode_inputs(&decode_inputs(&cd).unwrap()), cd);
}

#[test]
fn prove_matches_eez_public_inputs_hash() {
    let (pre, cd, out) = mixed();
    let vkey = [0x5a; 32];
    let pih = prove(&encode_witness(&DOM, vkey, POSTER, &pre, &cd)).unwrap();
    // Independently: what EEZ computes from the posted batch struct.
    let batch = mini_codec::spec_batch(
        RID,
        out.entries,
        Default::default(),
        cd.into(),
        Bytes::new(),
    );
    let posted =
        mini_codec::decode_post_and_verify_batch(&mini_codec::encode_post_and_verify_batch(&batch))
            .unwrap();
    let shared = mini_codec::batch_shared_public_input(&posted, &[], &[&[]], POSTER.0.into());
    let hashes = mini_codec::batch_public_inputs_hashes(&posted, shared, &[vec![B256::from(vkey)]]);
    assert_eq!(hashes, vec![B256::from(pih)]);
}

fn tx_input(cd: &[u8], i: usize) -> (Tx, Vec<L1CallResult>) {
    match decode_inputs(cd).unwrap().swap_remove(i) {
        Input::L2Tx { tx, results } => (tx, results),
        _ => panic!(),
    }
}

#[test]
fn rejections() {
    let pre = genesis();
    let mut b = BatchBuilder::new(pre.clone(), DOM);
    build_tx(&mut b, demo_tx(0));
    let (cd, _) = b.finish();
    let (tx, results) = tx_input(&cd, 0);
    let run = |inputs: Vec<Input>| execute_batch(&pre, &DOM, &encode_inputs(&inputs));
    let with = |results: Vec<L1CallResult>| {
        run(vec![Input::L2Tx {
            tx: tx.clone(),
            results,
        }])
    };

    assert!(with(results.clone()).is_ok());
    assert_eq!(
        with(results[..4].to_vec()),
        Err(BatchError::MissingResults { input: 0 })
    );
    let mut extra = results.clone();
    extra.push(ok(word_bool(true)));
    assert_eq!(
        with(extra),
        Err(BatchError::InvalidTx {
            input: 0,
            reason: Reason::TooManyResults
        })
    );
    let mut failed = results.clone();
    failed[2].success = false;
    assert_eq!(
        with(failed),
        Err(BatchError::InvalidTx {
            input: 0,
            reason: Reason::L1CallFailed { op: 2 }
        })
    );
    // Results that differ from what EEZ would see still execute but give another entry/root.
    let mut other = results.clone();
    other[2] = ok(word_u256(U256::from(94)));
    assert_ne!(
        with(other).unwrap().roots,
        with(results.clone()).unwrap().roots
    );

    let l1 = Input::L1Call {
        source: VAULT,
        target: BRIDGE,
        data: mint(VAULT, 1),
    };
    let txi = Input::L2Tx {
        tx: tx.clone(),
        results: results.clone(),
    };
    assert_eq!(
        run(vec![l1.clone(), txi.clone()]),
        Err(BatchError::Misordered)
    );
    assert!(run(vec![txi.clone(), l1]).is_ok());

    let mut bad_sig = tx.clone();
    bad_sig.auth.sig[10] ^= 1;
    assert_eq!(
        run(vec![Input::L2Tx {
            tx: bad_sig,
            results: results.clone()
        }]),
        Err(BatchError::InvalidTx {
            input: 0,
            reason: Reason::BadSignature
        })
    );
    // Replay of the same tx in one batch: bad nonce.
    assert_eq!(
        run(vec![txi.clone(), txi.clone()]),
        Err(BatchError::InvalidTx {
            input: 1,
            reason: Reason::BadNonce {
                expected: 1,
                got: 0
            }
        })
    );

    // Tampered call_data.
    let dec = |b: &[u8]| execute_batch(&pre, &DOM, b);
    let mut t = cd.clone();
    t.push(0);
    assert_eq!(dec(&t), Err(BatchError::Decode(DecodeError::TrailingBytes)));
    assert_eq!(
        dec(&cd[..cd.len() - 1]),
        Err(BatchError::Decode(DecodeError::UnexpectedEnd))
    );
    let mut t = cd.clone();
    t[0] = 2;
    assert_eq!(dec(&t), Err(BatchError::Decode(DecodeError::BadVersion)));
    let mut t = cd.clone();
    t[5] = 7;
    assert_eq!(dec(&t), Err(BatchError::Decode(DecodeError::BadTag)));
    let mut t = cd.clone();
    let n = t.len();
    t[n - 37] = 2; // success byte of the last result
    assert_eq!(dec(&t), Err(BatchError::Decode(DecodeError::BadTag)));
    let mut t = cd.clone();
    t[30] ^= 1; // inside the tx body
    assert!(dec(&t).is_err());

    // Wrong pre-state.
    let mut wrong = pre.clone();
    let one = U256::from(1).to_be_bytes();
    wrong.trie.set(mini_stf::nonce_key(alice().address()), one).unwrap();
    assert_eq!(
        execute_batch(&wrong, &DOM, &cd),
        Err(BatchError::InvalidTx {
            input: 0,
            reason: Reason::BadNonce {
                expected: 1,
                got: 0
            }
        })
    );
    let mut richer = pre.clone();
    assert!(richer.credit(TOKEN_B, VAULT, U256::from(1)).unwrap());
    let vk = [0; 32];
    assert_ne!(
        prove(&encode_witness(&DOM, vk, POSTER, &richer, &cd)),
        prove(&encode_witness(&DOM, vk, POSTER, &pre, &cd))
    );
    // Wrong rollup id / chain / registry / vault: the signature domain differs.
    let bad_sig = Err(BatchError::InvalidTx {
        input: 0,
        reason: Reason::BadSignature,
    });
    assert_eq!(execute_batch(&pre, &dom(RID + 1), &cd), bad_sig);
    let other_chain = Domain {
        chain_id: 100,
        ..DOM
    };
    assert_eq!(execute_batch(&pre, &other_chain, &cd), bad_sig);
    let other_registry = Domain {
        registry: Address([0x3c; 20]),
        ..DOM
    };
    assert_eq!(execute_batch(&pre, &other_registry, &cd), bad_sig);
    let mut other_vault = pre.clone();
    other_vault.config.vault_l1 = Address([0xAB; 20]);
    assert_eq!(execute_batch(&other_vault, &DOM, &cd), bad_sig);
    // The poster is part of the proven public input.
    assert_ne!(
        prove(&encode_witness(&DOM, vk, Address([0x51; 20]), &pre, &cd)),
        prove(&encode_witness(&DOM, vk, POSTER, &pre, &cd))
    );
    let mut w = encode_witness(&DOM, vk, POSTER, &pre, &cd);
    w.push(0);
    assert_eq!(
        prove(&w),
        Err(BatchError::Decode(DecodeError::TrailingBytes))
    );
}

#[test]
fn replay_effective_sets() {
    let (pre, cd, out) = mixed();
    let r = |eff: &[bool]| replay(&pre, &DOM, &cd, eff);
    assert_eq!(
        r(&[true; 5]),
        Err(BatchError::NotEffectable { input: 3 }),
        "failing entry never takes effect"
    );
    assert_eq!(r(&[true, true, true, false, true]).unwrap(), out.post_state);
    assert_eq!(r(&[false; 5]).unwrap(), pre);
    let after_first =
        execute_batch(&pre, &DOM, &encode_inputs(&decode_inputs(&cd).unwrap()[..1])).unwrap();
    assert_eq!(
        r(&[true, false, false, false, false]).unwrap(),
        after_first.post_state
    );
    assert_eq!(
        r(&[true, false, true, false, false]),
        Err(BatchError::NotEffectable { input: 2 })
    );
    assert_eq!(
        r(&[false, true, false, false, false]),
        Err(BatchError::NotEffectable { input: 1 })
    );
    assert_eq!(r(&[true; 4]), Err(BatchError::EffectiveLen));

    // A skipped root-changing entry blocks later ones until the chain returns to the live root:
    // mint 5 (r0→r1), burn 5 (r1→r0), mint 1 (r0→r2). (The root only cycles back because x's
    // balance and the supply already exist: a new key would stay as a zero leaf.)
    let mut b = BatchBuilder::new(pre.clone(), DOM);
    let x = alice().address();
    b.push_l1_call(VAULT, BRIDGE, mint(x, 5));
    b.push_l1_call(
        VAULT,
        BRIDGE,
        call_addr_addr_u256("burn(address,address,uint256)", TOKEN_A, x, U256::from(5)),
    );
    b.push_l1_call(VAULT, BRIDGE, mint(x, 1));
    let (cd, out) = b.finish();
    assert_eq!(out.roots[0], out.roots[2]);
    let r = |eff: &[bool]| replay(&pre, &DOM, &cd, eff);
    assert_eq!(
        r(&[false, true, false]),
        Err(BatchError::NotEffectable { input: 1 })
    );
    assert_eq!(r(&[false, false, true]).unwrap(), out.post_state);
    assert_eq!(
        r(&[true, false, false]).unwrap().balance(TOKEN_A, x).unwrap(),
        U256::from(1005)
    );
}

#[test]
fn fuzz_never_panics() {
    let (pre, cd, _) = mixed();
    let wit = encode_witness(&DOM, [1; 32], POSTER, &pre, &cd);
    let mut seed = 0x9E37_79B9_7F4A_7C15u64;
    let mut rnd = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    for i in 0..3000 {
        let base: &[u8] = if i % 2 == 0 { &cd } else { &wit };
        let mut b = match i % 3 {
            0 => (0..rnd() % 200).map(|_| rnd() as u8).collect::<Vec<u8>>(),
            1 => base[..(rnd() as usize % (base.len() + 1))].to_vec(),
            _ => base.to_vec(),
        };
        if !b.is_empty() {
            for _ in 0..1 + rnd() % 3 {
                let k = rnd() as usize % b.len();
                b[k] = rnd() as u8;
            }
        }
        if i % 7 == 0 && b.len() > 1 {
            b[0] = 1; // keep the version byte to get past it
        }
        let _ = execute_batch(&pre, &DOM, &b);
        let _ = prove(&b);
        let _ = replay(&pre, &DOM, &b, &[true; 5]);
    }
}
