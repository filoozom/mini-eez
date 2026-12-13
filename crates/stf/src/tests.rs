use crate::abi::{self, word_address, word_u256};
use crate::crypto::signing::Signer;
use crate::*;

const RID: u64 = 7;
const DOM: Domain = dom(RID);

const fn dom(rollup_id: u64) -> Domain {
    Domain {
        chain_id: 10200,
        registry: Address([0x3b; 20]),
        rollup_id,
    }
}

/// The STF on a full state never reports a missing node.
fn apply_tx(s: &State, d: &Domain, tx: &Tx, r: &[L1CallResult]) -> TxOutcome {
    crate::apply_tx(s, d, tx, r).unwrap()
}
fn apply_l1_call(s: &State, source: Address, target: Address, data: &[u8]) -> L1CallOutcome {
    crate::apply_l1_call(s, source, target, data).unwrap()
}

fn a(b: u8) -> Address {
    Address([b; 20])
}
fn u(x: u64) -> U256 {
    U256::from(x)
}
fn lit(x: u64) -> Value {
    Value::Literal(u(x))
}
fn hex(s: &str) -> Vec<u8> {
    let s = s.trim_start_matches("0x");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}
fn ok(data: &[u8]) -> L1CallResult {
    L1CallResult {
        success: true,
        return_data: data.to_vec(),
    }
}

const VAULT: Address = Address([0x7a; 20]);
const TOKEN_A: Address = Address([0xaa; 20]);
const TOKEN_B: Address = Address([0xbb; 20]);

fn signer() -> Signer {
    Signer::from_seed(&[0x22; 32])
}

/// State with `who` holding 1000 of TOKEN_A.
fn funded(who: Address) -> State {
    let mut s = State::new(Config { vault_l1: VAULT });
    assert!(s.mint(TOKEN_A, who, u(1000)).unwrap());
    s
}

fn done(o: TxOutcome) -> (State, Vec<L1CallRequest>) {
    match o {
        TxOutcome::Done { new_state, calls } => (new_state, calls),
        other => panic!("expected Done, got {other:?}"),
    }
}

fn sample_body() -> TxBody {
    TxBody {
        nonce: 42,
        ops: vec![
            Op::Transfer {
                token: TOKEN_A,
                to: a(3),
                amount: lit(5),
            },
            Op::L1Call {
                target: a(4),
                data: vec![1, 2, 3],
            },
            Op::BridgeOut {
                token: TOKEN_A,
                amount: Value::ResultWord {
                    op_index: 1,
                    word: 2,
                },
                dest: Dest::OwnProxy,
            },
            Op::BridgeOut {
                token: TOKEN_A,
                amount: lit(1),
                dest: Dest::L1Address(a(5)),
            },
            Op::BridgeIn {
                token: TOKEN_B,
                amount: lit(9),
            },
        ],
    }
}

// ---------------------------------------------------------------- encoding

#[test]
fn state_keys_and_golden_root() {
    // Goldens cross-checked with `cast keccak` over the hand-written preimages.
    assert_eq!(
        nonce_key(a(1)).to_vec(),
        hex("92b562034161feead23703cc69a0320a728639bf8ba23b7f89bd1670c6481f3d")
    );
    assert_eq!(
        balance_key(TOKEN_A, a(1)).to_vec(),
        hex("3c0f1242829637f00db15c2eaceb0b17c99028bb3f4aed2e150670e8a3997606")
    );
    assert_eq!(
        supply_key(TOKEN_A).to_vec(),
        hex("5beed4bd7ae0e18a769b3f157c7300a9d9f61391a0278a3eed18f2de5b991d03")
    );
    // genesis: keccak256(0x02 ‖ vault ‖ EMPTY_ROOT)
    assert_eq!(
        state_root(&State::new(Config { vault_l1: VAULT })).to_vec(),
        hex("82891a99ae1f78de0b36098b3429e282740083421d6c17beb918ac2216d7a6c5")
    );
    // the root depends on the key/value map only; an absent key differs from a zero leaf
    let mut s1 = funded(a(1));
    let mut s2 = State::new(Config { vault_l1: VAULT });
    s2.credit(TOKEN_A, a(1), u(1000)).unwrap();
    s2.add(supply_key(TOKEN_A), u(1000), false).unwrap();
    assert_eq!(s1.root(), s2.root());
    assert_eq!(s1, s2);
    s2.credit(TOKEN_B, a(2), U256::ZERO).unwrap();
    assert_ne!(s1.root(), s2.root());
    assert_eq!(s2.balance(TOKEN_B, a(2)).unwrap(), U256::ZERO);
}

#[test]
fn tx_roundtrip_and_rejections() {
    let body = sample_body();
    let enc = body.encode();
    let tx = signer().sign(&DOM, VAULT, body.clone());
    let tx_enc = tx.encode();
    assert_eq!(tx_enc.len(), enc.len() + PUBLIC_KEY_LEN + SIGNATURE_LEN);
    assert_eq!(Tx::decode(&tx_enc).unwrap(), tx);
    let mut e = tx_enc.clone();
    e.push(0);
    assert_eq!(Tx::decode(&e), Err(DecodeError::TrailingBytes));
    assert_eq!(
        Tx::decode(&tx_enc[..tx_enc.len() - 1]),
        Err(DecodeError::UnexpectedEnd)
    );
    assert_eq!(TxBody::decode(&enc).unwrap(), body);
    assert_eq!(
        TxBody::decode(&[enc.clone(), vec![0]].concat()),
        Err(DecodeError::TrailingBytes)
    );
    // bad op tag: first op tag lives right after nonce(8) + count(4)
    let mut e = enc.clone();
    e[12] = 9;
    assert_eq!(TxBody::decode(&e), Err(DecodeError::BadTag));
    // bad value tag (Transfer: tag, token, to, value-tag)
    let mut e = enc.clone();
    e[12 + 41] = 7;
    assert_eq!(TxBody::decode(&e), Err(DecodeError::BadTag));
}

// ---------------------------------------------------------------- signatures

#[test]
fn signatures() {
    let k = signer();
    let me = k.address();
    let state = funded(me);
    let body = TxBody {
        nonce: 0,
        ops: vec![Op::Transfer {
            token: TOKEN_A,
            to: a(9),
            amount: lit(10),
        }],
    };
    let tx = k.sign(&DOM, VAULT, body.clone());
    assert_eq!(recover_sender(&DOM, VAULT, &tx), Some(me));
    let (s, calls) = done(apply_tx(&state, &DOM, &tx, &[]));
    assert!(calls.is_empty());
    assert_eq!(s.nonce(me).unwrap(), 1);
    assert_eq!(s.balance(TOKEN_A, me).unwrap(), u(990));
    assert_eq!(s.balance(TOKEN_A, a(9)).unwrap(), u(10));

    // replay on the new state (wrong nonce)
    assert_eq!(
        apply_tx(&s, &DOM, &tx, &[]),
        TxOutcome::Invalid(Reason::BadNonce {
            expected: 1,
            got: 0
        })
    );
    // future nonce
    let tx2 = k.sign(&DOM, VAULT,
        TxBody {
            nonce: 5,
            ..body.clone()
        },
    );
    assert_eq!(
        apply_tx(&state, &DOM, &tx2, &[]),
        TxOutcome::Invalid(Reason::BadNonce {
            expected: 0,
            got: 5
        })
    );
    // replay under another rollup id: verifies to a different (or no) sender
    assert_ne!(recover_sender(&dom(RID + 1), VAULT, &tx), Some(me));
    assert!(!matches!(
        apply_tx(&state, &dom(RID + 1), &tx, &[]),
        TxOutcome::Done { .. }
    ));
    // tampered body
    let mut t = tx.clone();
    t.body.ops[0] = Op::Transfer {
        token: TOKEN_A,
        to: a(9),
        amount: lit(11),
    };
    assert_ne!(recover_sender(&DOM, VAULT, &t), Some(me));
    // tampered signature
    let mut t = tx.clone();
    t.auth.sig[10] ^= 1;
    assert_ne!(recover_sender(&DOM, VAULT, &t), Some(me));
}

/// Goldens cross-checked with OpenSSL 3.5 (`genpkey -algorithm ML-DSA-44 -pkeyopt hexseed:22..22`,
/// `pkeyutl -sign -rawin -pkeyopt deterministic:1` over the signing hash) and `cast keccak`.
#[test]
fn golden_ml_dsa_44() {
    let s = signer();
    assert_eq!(
        s.address().0.to_vec(),
        hex("d7a09920e93405b3361cca85cf27a663a34552c8")
    );
    let tx = s.sign(&DOM, VAULT, sample_body());
    assert_eq!(
        signing_hash(&DOM, VAULT, &tx.body).to_vec(),
        hex("55b9b17232ea31d4512f93c6a7243c342b712bf5d3603c8a5e39b26f0ec2ba15")
    );
    // keccak256 of the encoded signed tx pins public key and deterministic signature.
    assert_eq!(
        crypto::keccak256(&tx.encode()).to_vec(),
        hex("5370a905cfb828a351e4375e3db51f735602516056d0be941f0b223e48a4aea7")
    );
}

#[test]
fn address_and_key_swap() {
    let s = signer();
    let tx = s.sign(&DOM, VAULT, sample_body());
    assert_eq!(
        s.address().0,
        crypto::keccak256(&tx.auth.public_key[..])[12..]
    );
    // someone else's public key with this signature does not verify
    let other = Signer::from_seed(&[0x33; 32]).sign(&DOM, VAULT, sample_body());
    assert_ne!(other.auth.public_key, tx.auth.public_key);
    let swapped = Tx {
        body: tx.body.clone(),
        auth: Auth {
            public_key: other.auth.public_key,
            sig: tx.auth.sig.clone(),
        },
    };
    assert_eq!(recover_sender(&DOM, VAULT, &swapped), None);
}

#[test]
fn bad_signature_is_invalid() {
    let mut tx = signer().sign(&DOM, VAULT, sample_body());
    *tx.auth.sig = [0; SIGNATURE_LEN];
    assert_eq!(
        apply_tx(&State::default(), &DOM, &tx, &[]),
        TxOutcome::Invalid(Reason::BadSignature)
    );
}

// ---------------------------------------------------------------- ops

#[test]
fn transfer_insufficient_and_zero_cleanup() {
    let k = signer();
    let me = k.address();
    let st = funded(me);
    let tx = k.sign(&DOM, VAULT,
        TxBody {
            nonce: 0,
            ops: vec![Op::Transfer {
                token: TOKEN_A,
                to: a(9),
                amount: lit(1001),
            }],
        },
    );
    assert_eq!(
        apply_tx(&st, &DOM, &tx, &[]),
        TxOutcome::Invalid(Reason::InsufficientBalance { op: 0 })
    );
    // whole balance moves: the sender keeps a zero leaf (no deletion); root equals a fresh build
    let tx = k.sign(&DOM, VAULT,
        TxBody {
            nonce: 0,
            ops: vec![Op::Transfer {
                token: TOKEN_A,
                to: a(9),
                amount: lit(1000),
            }],
        },
    );
    let (s, _) = done(apply_tx(&st, &DOM, &tx, &[]));
    assert_eq!(s.balance(TOKEN_A, me).unwrap(), U256::ZERO);
    let mut expect = State::new(Config { vault_l1: VAULT });
    expect.mint(TOKEN_A, a(9), u(1000)).unwrap();
    expect.credit(TOKEN_A, me, U256::ZERO).unwrap();
    expect.set_nonce(me, 1).unwrap();
    assert_eq!(state_root(&s), state_root(&expect));
    // all-or-nothing: second op fails, nothing applies
    let tx = k.sign(&DOM, VAULT,
        TxBody {
            nonce: 0,
            ops: vec![
                Op::Transfer {
                    token: TOKEN_A,
                    to: a(9),
                    amount: lit(600),
                },
                Op::Transfer {
                    token: TOKEN_A,
                    to: a(9),
                    amount: lit(600),
                },
            ],
        },
    );
    assert_eq!(
        apply_tx(&st, &DOM, &tx, &[]),
        TxOutcome::Invalid(Reason::InsufficientBalance { op: 1 })
    );
    // self transfer, zero transfer, empty tx
    let tx = k.sign(&DOM, VAULT,
        TxBody {
            nonce: 0,
            ops: vec![
                Op::Transfer {
                    token: TOKEN_A,
                    to: me,
                    amount: lit(1000),
                },
                Op::Transfer {
                    token: TOKEN_B,
                    to: a(9),
                    amount: lit(0),
                },
            ],
        },
    );
    let (s, _) = done(apply_tx(&st, &DOM, &tx, &[]));
    assert_eq!(s.balance(TOKEN_A, me).unwrap(), u(1000));
    // the zero transfer wrote zero leaves (present, but read as zero)
    assert_eq!(s.trie.get(balance_key(TOKEN_B, a(9))).unwrap(), Some([0; 32]));
    assert_eq!(s.supply(TOKEN_A).unwrap(), u(1000));
    let (s, _) = done(apply_tx(&st, &DOM, &k.sign(&DOM, VAULT, TxBody::default()), &[]));
    assert_eq!(s.nonce(me).unwrap(), 1);
}

#[test]
fn transfer_credit_overflow() {
    let k = signer();
    let me = k.address();
    let mut st = funded(me);
    st.credit(TOKEN_A, a(9), U256::MAX).unwrap();
    let tx = k.sign(&DOM, VAULT,
        TxBody {
            nonce: 0,
            ops: vec![Op::Transfer {
                token: TOKEN_A,
                to: a(9),
                amount: lit(1),
            }],
        },
    );
    assert_eq!(
        apply_tx(&st, &DOM, &tx, &[]),
        TxOutcome::Invalid(Reason::BalanceOverflow { op: 0 })
    );
}

#[test]
fn nonce_overflow() {
    let k = signer();
    let mut st = funded(k.address());
    st.set_nonce(k.address(), u64::MAX).unwrap();
    let tx = k.sign(&DOM, VAULT,
        TxBody {
            nonce: u64::MAX,
            ops: vec![],
        },
    );
    assert_eq!(
        apply_tx(&st, &DOM, &tx, &[]),
        TxOutcome::Invalid(Reason::NonceOverflow)
    );
}

#[test]
fn l1call_and_bridge_out_calldata() {
    let k = signer();
    let me = k.address();
    let st = funded(me);
    let tx = k.sign(&DOM, VAULT,
        TxBody {
            nonce: 0,
            ops: vec![
                Op::L1Call {
                    target: a(0x44),
                    data: vec![0xde, 0xad],
                },
                Op::BridgeOut {
                    token: TOKEN_A,
                    amount: lit(100),
                    dest: Dest::L1Address(Address([0x11; 20])),
                },
                Op::BridgeOut {
                    token: TOKEN_A,
                    amount: lit(7),
                    dest: Dest::OwnProxy,
                },
            ],
        },
    );
    let first = apply_tx(&st, &DOM, &tx, &[]);
    assert_eq!(
        first,
        TxOutcome::NeedL1Result(L1CallRequest {
            source: me,
            target: a(0x44),
            data: vec![0xde, 0xad]
        })
    );
    let TxOutcome::NeedL1Result(second) = apply_tx(&st, &DOM, &tx, &[ok(&[])]) else {
        panic!()
    };
    assert_eq!(second.source, BRIDGE);
    assert_eq!(second.target, VAULT);
    // golden from `cast calldata "release(address,address,uint256)" 0xaa.. 0x11.. 100`
    assert_eq!(
        second.data,
        hex(
            "0x8bfb07c9000000000000000000000000aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa00000000000000000000000011111111111111111111111111111111111111110000000000000000000000000000000000000000000000000000000000000064"
        )
    );
    let TxOutcome::NeedL1Result(third) = apply_tx(&st, &DOM, &tx, &[ok(&[]), ok(&[])]) else {
        panic!()
    };
    let mut expect = hex("56f73887");
    expect.extend_from_slice(&word_address(TOKEN_A));
    expect.extend_from_slice(&word_address(me));
    expect.extend_from_slice(&word_u256(u(7)));
    assert_eq!(third.data, expect);
    let (s, calls) = done(apply_tx(&st, &DOM, &tx, &[ok(&[]), ok(&[]), ok(&[])]));
    assert_eq!(calls, vec![first_req(&first), second, third]);
    assert_eq!(s.balance(TOKEN_A, me).unwrap(), u(893));
    // bridging out more than the balance fails before any L1 call is requested
    let tx = k.sign(&DOM, VAULT,
        TxBody {
            nonce: 0,
            ops: vec![Op::BridgeOut {
                token: TOKEN_B,
                amount: lit(1),
                dest: Dest::OwnProxy,
            }],
        },
    );
    assert_eq!(
        apply_tx(&st, &DOM, &tx, &[]),
        TxOutcome::Invalid(Reason::InsufficientBalance { op: 0 })
    );
}

fn first_req(o: &TxOutcome) -> L1CallRequest {
    match o {
        TxOutcome::NeedL1Result(r) => r.clone(),
        _ => panic!(),
    }
}

#[test]
fn result_word_resolution() {
    let k = signer();
    let me = k.address();
    let st = funded(me);
    let ret = [word_u256(u(1)), word_u256(u(250))].concat();
    let with = |amount: Value| {
        k.sign(&DOM, VAULT,
            TxBody {
                nonce: 0,
                ops: vec![
                    Op::Transfer {
                        token: TOKEN_A,
                        to: a(8),
                        amount: lit(1),
                    },
                    Op::L1Call {
                        target: a(0x44),
                        data: vec![],
                    },
                    Op::Transfer {
                        token: TOKEN_A,
                        to: a(9),
                        amount,
                    },
                ],
            },
        )
    };
    let (s, _) = done(apply_tx(
        &st,
        &DOM,
        &with(Value::ResultWord {
            op_index: 1,
            word: 1,
        }),
        &[ok(&ret)],
    ));
    assert_eq!(s.balance(TOKEN_A, a(9)).unwrap(), u(250));
    let bad = |v| apply_tx(&st, &DOM, &with(v), &[ok(&ret)]);
    // word out of range
    assert_eq!(
        bad(Value::ResultWord {
            op_index: 1,
            word: 2
        }),
        TxOutcome::Invalid(Reason::BadResultWord { op: 2 })
    );
    assert_eq!(
        bad(Value::ResultWord {
            op_index: 1,
            word: u16::MAX
        }),
        TxOutcome::Invalid(Reason::BadResultWord { op: 2 })
    );
    // refers to a local op
    assert_eq!(
        bad(Value::ResultWord {
            op_index: 0,
            word: 0
        }),
        TxOutcome::Invalid(Reason::BadResultWord { op: 2 })
    );
    // refers to itself / a later op
    assert_eq!(
        bad(Value::ResultWord {
            op_index: 2,
            word: 0
        }),
        TxOutcome::Invalid(Reason::BadResultWord { op: 2 })
    );
    assert_eq!(
        bad(Value::ResultWord {
            op_index: 9,
            word: 0
        }),
        TxOutcome::Invalid(Reason::BadResultWord { op: 2 })
    );
    // short (non-word-aligned) return data
    let r = apply_tx(
        &st,
        &DOM,
        &with(Value::ResultWord {
            op_index: 1,
            word: 0,
        }),
        &[ok(&[0; 31])],
    );
    assert_eq!(r, TxOutcome::Invalid(Reason::BadResultWord { op: 2 }));
}

/// The demo: BridgeOut(OwnProxy) → approve → swap → approve → BridgeIn(ResultWord of swap).
#[test]
fn demo_resumable_flow() {
    let router = a(0x60);
    let k = signer();
    let me = k.address();
    let st = funded(me);
    let approve = |spender: Address, amt: U256| {
        [
            abi::selector("approve(address,uint256)").to_vec(),
            word_address(spender).to_vec(),
            word_u256(amt).to_vec(),
        ]
        .concat()
    };
    let swap_data = [
        abi::selector("swap(address,uint256)").to_vec(),
        word_address(TOKEN_A).to_vec(),
        word_u256(u(100)).to_vec(),
    ]
    .concat();
    let tx = k.sign(&DOM, VAULT,
        TxBody {
            nonce: 0,
            ops: vec![
                Op::BridgeOut {
                    token: TOKEN_A,
                    amount: lit(100),
                    dest: Dest::OwnProxy,
                },
                Op::L1Call {
                    target: TOKEN_A,
                    data: approve(router, u(100)),
                },
                Op::L1Call {
                    target: router,
                    data: swap_data.clone(),
                },
                Op::L1Call {
                    target: TOKEN_B,
                    data: approve(VAULT, u(87)),
                },
                Op::BridgeIn {
                    token: TOKEN_B,
                    amount: Value::ResultWord {
                        op_index: 2,
                        word: 0,
                    },
                },
            ],
        },
    );
    let l1_results = [
        ok(&[]),
        ok(&word_u256(u(1))),
        ok(&word_u256(u(87))),
        ok(&word_u256(u(1))),
        ok(&[]),
    ];

    let mut seen = vec![];
    for n in 0..5 {
        match apply_tx(&st, &DOM, &tx, &l1_results[..n]) {
            TxOutcome::NeedL1Result(req) => seen.push(req),
            other => panic!("step {n}: {other:?}"),
        }
    }
    assert_eq!(
        seen[0].data,
        abi::call_addr_addr_u256(
            "releaseToProxy(address,address,uint256)",
            TOKEN_A,
            me,
            u(100)
        )
    );
    assert_eq!((seen[0].source, seen[0].target), (BRIDGE, VAULT));
    assert_eq!((seen[1].source, seen[1].target), (me, TOKEN_A));
    assert_eq!(seen[2].data, swap_data);
    assert_eq!((seen[3].source, seen[3].target), (me, TOKEN_B));
    let mut pull = hex("7372c2b5");
    pull.extend_from_slice(&word_address(TOKEN_B));
    pull.extend_from_slice(&word_address(me));
    pull.extend_from_slice(&word_u256(u(87)));
    assert_eq!(
        seen[4],
        L1CallRequest {
            source: BRIDGE,
            target: VAULT,
            data: pull
        }
    );

    let (s, calls) = done(apply_tx(&st, &DOM, &tx, &l1_results));
    assert_eq!(calls, seen);
    assert_eq!(s.balance(TOKEN_A, me).unwrap(), u(900));
    assert_eq!(s.balance(TOKEN_B, me).unwrap(), u(87));
    assert_eq!(s.nonce(me).unwrap(), 1);

    // too many results
    let mut extra = l1_results.to_vec();
    extra.push(ok(&[]));
    assert_eq!(
        apply_tx(&st, &DOM, &tx, &extra),
        TxOutcome::Invalid(Reason::TooManyResults)
    );
    // a failed swap invalidates the tx
    let mut failed = l1_results[..3].to_vec();
    failed[2].success = false;
    assert_eq!(
        apply_tx(&st, &DOM, &tx, &failed),
        TxOutcome::Invalid(Reason::L1CallFailed { op: 2 })
    );
    // swap returning nothing: ResultWord cannot resolve
    let mut empty = l1_results[..4].to_vec();
    empty[2].return_data.clear();
    assert_eq!(
        apply_tx(&st, &DOM, &tx, &empty),
        TxOutcome::Invalid(Reason::BadResultWord { op: 4 })
    );
}

#[test]
fn too_many_results_for_local_tx() {
    let k = signer();
    let tx = k.sign(&DOM, VAULT, TxBody::default());
    assert_eq!(
        apply_tx(&funded(k.address()), &DOM, &tx, &[ok(&[])]),
        TxOutcome::Invalid(Reason::TooManyResults)
    );
}

// ---------------------------------------------------------------- modules

fn call3(sig: &str, x: Address, y: Address, v: u64) -> Vec<u8> {
    abi::call_addr_addr_u256(sig, x, y, u(v))
}

fn assert_err(o: &L1CallOutcome, state: &State, msg: &str) {
    assert!(!o.success);
    assert_eq!(&o.new_state, state);
    assert_eq!(o.return_data, abi::error_string(msg));
}

#[test]
fn module_selectors_and_error_encoding() {
    assert_eq!(
        abi::selector("transfer(address,uint256)"),
        [0xa9, 0x05, 0x9c, 0xbb]
    );
    assert_eq!(
        abi::selector("mint(address,address,uint256)").to_vec(),
        hex("c6c3bbe6")
    );
    assert_eq!(
        abi::selector("burn(address,address,uint256)").to_vec(),
        hex("f6b911bc")
    );
    assert_eq!(
        abi::selector("transfer(address,address,uint256)").to_vec(),
        hex("beabacc8")
    );
    assert_eq!(
        abi::selector("balanceOf(address,address)").to_vec(),
        hex("f7888aec")
    );
    assert_eq!(
        abi::selector("release(address,address,uint256)").to_vec(),
        hex("8bfb07c9")
    );
    assert_eq!(
        abi::selector("pull(address,address,uint256)").to_vec(),
        hex("7372c2b5")
    );
    assert_eq!(
        abi::error_string("unauthorized"),
        hex(
            "0x08c379a00000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000c756e617574686f72697a65640000000000000000000000000000000000000000"
        )
    );
}

#[test]
fn bridge_mint_burn() {
    let st = State::new(Config { vault_l1: VAULT });
    let mint = call3("mint(address,address,uint256)", TOKEN_A, a(1), 300);
    let o = apply_l1_call(&st, VAULT, BRIDGE, &mint);
    assert!(o.success);
    assert_eq!(o.return_data, word_u256(u(1)));
    assert_eq!(o.new_state.balance(TOKEN_A, a(1)).unwrap(), u(300));
    let st1 = o.new_state;

    // unauthorised mint / burn
    assert_err(
        &apply_l1_call(&st, a(1), BRIDGE, &mint),
        &st,
        "unauthorized",
    );
    let burn = call3("burn(address,address,uint256)", TOKEN_A, a(1), 100);
    assert_err(
        &apply_l1_call(&st1, a(1), BRIDGE, &burn),
        &st1,
        "unauthorized",
    );

    let o = apply_l1_call(&st1, VAULT, BRIDGE, &burn);
    assert!(o.success);
    assert_eq!(o.new_state.balance(TOKEN_A, a(1)).unwrap(), u(200));
    let over = call3("burn(address,address,uint256)", TOKEN_A, a(1), 301);
    assert_err(
        &apply_l1_call(&st1, VAULT, BRIDGE, &over),
        &st1,
        "insufficient balance",
    );
    let all = call3("burn(address,address,uint256)", TOKEN_A, a(1), 300);
    let o = apply_l1_call(&st1, VAULT, BRIDGE, &all).new_state;
    assert_eq!(o.balance(TOKEN_A, a(1)).unwrap(), U256::ZERO);
    assert_eq!(o.supply(TOKEN_A).unwrap(), U256::ZERO);

    // mint overflow
    let mut big = st1.clone();
    let room = U256::MAX - big.supply(TOKEN_A).unwrap();
    assert!(big.mint(TOKEN_A, a(2), room).unwrap()); // supply = U256::MAX
    assert_err(
        &apply_l1_call(&big, VAULT, BRIDGE, &mint),
        &big,
        "balance overflow",
    );
}

#[test]
fn ledger_transfer_balance_of() {
    let mut st = State::new(Config { vault_l1: VAULT });
    st.credit(TOKEN_A, a(1), u(50)).unwrap();
    let t = call3("transfer(address,address,uint256)", TOKEN_A, a(2), 20);
    let o = apply_l1_call(&st, a(1), LEDGER, &t);
    assert!(o.success);
    assert_eq!(o.return_data, word_u256(u(1)));
    assert_eq!(o.new_state.balance(TOKEN_A, a(1)).unwrap(), u(30));
    assert_eq!(o.new_state.balance(TOKEN_A, a(2)).unwrap(), u(20));
    // caller without balance
    assert_err(
        &apply_l1_call(&st, a(3), LEDGER, &t),
        &st,
        "insufficient balance",
    );

    let mut q = abi::selector("balanceOf(address,address)").to_vec();
    q.extend_from_slice(&word_address(TOKEN_A));
    q.extend_from_slice(&word_address(a(1)));
    let o = apply_l1_call(&st, a(9), LEDGER, &q);
    assert!(o.success);
    assert_eq!(o.new_state, st);
    assert_eq!(o.return_data, word_u256(u(50)));
    // balanceOf on BRIDGE is unknown
    assert_err(
        &apply_l1_call(&st, a(9), BRIDGE, &q),
        &st,
        "unknown selector",
    );
}

#[test]
fn module_malformed_calls() {
    let st = funded(a(1));
    let t = call3("transfer(address,address,uint256)", TOKEN_A, a(2), 1);
    assert_err(
        &apply_l1_call(&st, a(1), a(0x99), &t),
        &st,
        "unknown module",
    );
    assert_err(
        &apply_l1_call(&st, a(1), LEDGER, &[1, 2, 3, 4]),
        &st,
        "unknown selector",
    );
    assert_err(
        &apply_l1_call(&st, a(1), LEDGER, &[1, 2]),
        &st,
        "missing selector",
    );
    assert_err(
        &apply_l1_call(&st, a(1), LEDGER, &t[..99]),
        &st,
        "malformed calldata",
    );
    assert_err(
        &apply_l1_call(&st, a(1), LEDGER, &[t.clone(), vec![0]].concat()),
        &st,
        "malformed calldata",
    );
    let mut dirty = t.clone();
    dirty[4] = 1; // dirty upper bytes in the token address word
    assert_err(
        &apply_l1_call(&st, a(1), LEDGER, &dirty),
        &st,
        "malformed calldata",
    );
    let mint = call3("mint(address,address,uint256)", TOKEN_A, a(1), 1);
    assert_err(
        &apply_l1_call(&st, VAULT, BRIDGE, &mint[..50]),
        &st,
        "malformed calldata",
    );
}

// ---------------------------------------------------------------- robustness

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn bytes(&mut self, n: usize) -> Vec<u8> {
        (0..n).map(|_| self.next() as u8).collect()
    }
}

#[test]
fn fuzz_no_panics() {
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    let k = signer();
    let st = funded(k.address());
    let seeds = [
        st.trie.encode(),
        sample_body().encode(),
        k.sign(&DOM, VAULT, sample_body()).encode(),
    ];
    let mods = [BRIDGE, LEDGER, a(5)];
    let sels: Vec<[u8; 4]> = [
        "mint(address,address,uint256)",
        "burn(address,address,uint256)",
        "transfer(address,address,uint256)",
        "balanceOf(address,address)",
    ]
    .iter()
    .map(|s| abi::selector(s))
    .collect();
    for i in 0..3000usize {
        // random bytes and mutated valid encodings
        let mut data = if i.is_multiple_of(2) {
            let n = (rng.next() % 300) as usize;
            rng.bytes(n)
        } else {
            seeds[i % 3].clone()
        };
        for _ in 0..(rng.next() % 4) {
            if !data.is_empty() {
                let p = (rng.next() as usize) % data.len();
                data[p] = rng.next() as u8;
            }
            if rng.next().is_multiple_of(4) {
                data.truncate((rng.next() as usize) % (data.len() + 1));
            }
        }
        let _ = Trie::decode(&data);
        let _ = TxBody::decode(&data);
        if let Ok(tx) = Tx::decode(&data) {
            let _ = apply_tx(&st, &DOM, &tx, &[ok(&data)]);
        }
        if let Ok(t) = Trie::decode(&data) {
            assert_eq!(t.encode(), data);
        }
        // module calls with random/semi-valid calldata
        let mut cd = sels[i % 4].to_vec();
        let n = (rng.next() % 140) as usize;
        cd.extend(rng.bytes(n));
        for d in [&cd, &data] {
            let o = apply_l1_call(&st, VAULT, mods[i % 3], d);
            if !o.success {
                assert_eq!(o.new_state, st);
            }
        }
    }
    // random ResultWord ops against random return data
    for _ in 0..200 {
        let v = Value::ResultWord {
            op_index: (rng.next() % 3) as u16,
            word: (rng.next() % 4) as u16,
        };
        let tx = k.sign(&DOM, VAULT,
            TxBody {
                nonce: 0,
                ops: vec![
                    Op::L1Call {
                        target: a(1),
                        data: vec![],
                    },
                    Op::Transfer {
                        token: TOKEN_A,
                        to: a(2),
                        amount: v,
                    },
                ],
            },
        );
        let n = (rng.next() % 100) as usize;
        let ret = rng.bytes(n);
        let _ = apply_tx(&st, &DOM, &tx, &[ok(&ret)]);
    }
}
