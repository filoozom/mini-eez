use super::*;
use alloc::collections::{BTreeMap, BTreeSet};
use std::{cell::Cell, println, vec};

std::thread_local! {
    /// keccak calls made on this thread (tests run one per thread).
    pub static HASHES: Cell<u64> = const { Cell::new(0) };
}

fn hashes() -> u64 {
    HASHES.with(|c| c.get())
}

/// splitmix64: tiny deterministic PRNG, fixed seeds everywhere.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    fn b256(&mut self) -> B256 {
        let mut k = [0; 32];
        for c in k.chunks_mut(8) {
            c.copy_from_slice(&self.next().to_le_bytes());
        }
        k
    }
    /// Values: often zero, sometimes small, sometimes random.
    fn value(&mut self) -> B256 {
        match self.below(4) {
            0 => [0; 32],
            1 => {
                let mut v = [0; 32];
                v[31] = self.next() as u8;
                v
            }
            _ => self.b256(),
        }
    }
    fn shuffle<T>(&mut self, v: &mut [T]) {
        for i in (1..v.len()).rev() {
            v.swap(i, self.below(i + 1));
        }
    }
}

type Map = BTreeMap<B256, B256>;

fn build<'a>(entries: impl IntoIterator<Item = (&'a B256, &'a B256)>) -> Trie {
    let mut t = Trie::new();
    for (k, v) in entries {
        t.set(*k, *v).unwrap();
    }
    t
}

fn build_shuffled(m: &Map, rng: &mut Rng) -> Trie {
    let mut e: Vec<_> = m.iter().collect();
    rng.shuffle(&mut e);
    build(e)
}

/// Independent from-scratch implementation of the README hashing rules.
fn reference_root(m: &Map) -> B256 {
    fn go(e: &[(&B256, &B256)]) -> B256 {
        if let [(k, v)] = e {
            return Keccak256::new()
                .chain_update([0u8])
                .chain_update(k)
                .chain_update(v)
                .finalize()
                .into();
        }
        let (first, last) = (e[0].0, e[e.len() - 1].0);
        let d = first_diff(first, last);
        let split = e.iter().position(|(k, _)| bit_at(k, d) == 1).unwrap();
        Keccak256::new()
            .chain_update([1u8, d as u8])
            .chain_update(mask(first, d))
            .chain_update(go(&e[..split]))
            .chain_update(go(&e[split..]))
            .finalize()
            .into()
    }
    let e: Vec<_> = m.iter().collect();
    if e.is_empty() { EMPTY_ROOT } else { go(&e) }
}

fn flip(k: &B256, i: usize) -> B256 {
    let mut k = *k;
    k[i / 8] ^= 0x80 >> (i % 8);
    k
}

fn random_map(rng: &mut Rng, n: usize) -> Map {
    let mut m = Map::new();
    while m.len() < n {
        m.insert(rng.b256(), rng.value());
    }
    m
}

#[test]
fn bit_helpers() {
    let k = [0xA5; 32];
    assert_eq!(mask(&k, 0), [0; 32]);
    assert_eq!(mask(&k, 256), k);
    assert_eq!(mask(&k, 3)[0], 0xA0);
    assert_eq!(mask(&k, 12)[..2], [0xA5, 0xA0]);
    for i in 0..256 {
        assert_eq!(first_diff(&k, &flip(&k, i)), i);
        assert_eq!(bit_at(&flip(&[0; 32], i), i), 1);
    }
    assert_eq!(first_diff(&k, &k), 256);
}

#[test]
fn empty_and_absent_vs_zero() {
    let mut t = Trie::new();
    assert_eq!(t.root(), EMPTY_ROOT);
    assert_eq!(t.get([7; 32]), Ok(None));
    assert!(t.encode().is_empty());
    t.set([7; 32], [0; 32]).unwrap();
    assert_eq!(t.get([7; 32]), Ok(Some([0; 32])));
    assert_ne!(t.root(), EMPTY_ROOT);
    assert_eq!(t.root(), reference_root(&Map::from([([7; 32], [0; 32])])));
}

#[test]
fn differential_vs_btreemap() {
    let mut rng = Rng(1);
    for round in 0..20 {
        let pool: Vec<B256> = (0..1 + round * 10).map(|_| rng.b256()).collect();
        let (mut t, mut m) = (Trie::new(), Map::new());
        for step in 0..2000 {
            let k = if rng.below(4) == 0 {
                rng.b256()
            } else {
                pool[rng.below(pool.len())]
            };
            if rng.below(2) == 0 {
                let v = rng.value();
                t.set(k, v).unwrap();
                m.insert(k, v);
            }
            assert_eq!(t.get(k).unwrap(), m.get(&k).copied());
            if step % 97 == 0 {
                assert_eq!(t.root(), reference_root(&m));
            }
        }
        let r = t.root();
        assert_eq!(r, reference_root(&m));
        assert_eq!(r, build(&m).root());
        for _ in 0..3 {
            assert_eq!(
                r,
                build_shuffled(&m, &mut rng).root(),
                "insertion order changed the root"
            );
        }
        for (k, v) in &m {
            assert_eq!(t.get(*k), Ok(Some(*v)));
        }
    }
}

#[test]
fn adversarial_keys() {
    let mut rng = Rng(2);
    let base = rng.b256();
    for extreme in [[0u8; 32], [0xff; 32], base] {
        // Two keys sharing exactly L bits, for every L.
        for l in 0..256 {
            let (a, b) = (extreme, flip(&extreme, l));
            let m = Map::from([(a, [1; 32]), (b, [2; 32])]);
            let mut t = build(&m);
            assert_eq!(t.root(), reference_root(&m));
            assert_eq!(t.root(), build(m.iter().rev()).root());
            assert_eq!((t.get(a), t.get(b)), (Ok(Some([1; 32])), Ok(Some([2; 32]))));
            assert_eq!(t.get(flip(&a, 255 - (l == 255) as usize)), Ok(None));
            let w = Trie::decode(&t.witness(&[a]).encode()).unwrap();
            assert_eq!(w.clone().root(), t.root());
        }
        // Maximal-depth comb: 257 keys, 256 nested branches.
        let mut m: Map = (0..256)
            .map(|i| (flip(&extreme, i), [i as u8; 32]))
            .collect();
        m.insert(extreme, [0xee; 32]);
        let mut t = build(&m);
        let r = t.root();
        assert_eq!(r, reference_root(&m));
        assert_eq!(r, build(m.iter().rev()).root());
        assert_eq!(r, build_shuffled(&m, &mut rng).root());
        for (k, v) in &m {
            assert_eq!(t.get(*k), Ok(Some(*v)));
        }
        let keys: Vec<B256> = m.keys().copied().collect();
        let mut w = Trie::decode(&t.witness(&[extreme]).encode()).unwrap();
        assert_eq!(w.root(), r);
        assert_eq!(w.get(extreme), Ok(Some([0xee; 32])));
        w.set(extreme, [1; 32]).unwrap();
        t.set(extreme, [1; 32]).unwrap();
        assert_eq!(w.root(), t.root());
        let enc = t.witness(&keys).encode();
        assert_eq!(Trie::decode(&enc).unwrap().encode(), enc);
    }
    // 1-, 2-, 3-element tries, all insertion orders.
    let ks = [[0u8; 32], [0xff; 32], flip(&[0; 32], 255)];
    for n in 1..=3 {
        let m: Map = ks[..n].iter().map(|k| (*k, [n as u8; 32])).collect();
        for perm in [[0, 1, 2], [2, 1, 0], [1, 0, 2], [1, 2, 0]] {
            let mut t = build(
                perm.iter()
                    .filter(|&&i| i < n)
                    .map(|&i| (&ks[i], &m[&ks[i]])),
            );
            assert_eq!(t.root(), reference_root(&m));
        }
    }
}

/// Replays random get/set on `keys` against the full trie and the decoded
/// witness, comparing results and roots after every step.
fn replay(full: &Trie, partial: &Trie, keys: &[B256], rng: &mut Rng, steps: usize) {
    let (mut f, mut p) = (full.clone(), partial.clone());
    assert_eq!(f.root(), p.root());
    for _ in 0..steps {
        let k = keys[rng.below(keys.len())];
        if rng.below(2) == 0 {
            assert_eq!(p.get(k), Ok(f.get(k).unwrap()));
        } else {
            let v = rng.value();
            f.set(k, v).unwrap();
            p.set(k, v).unwrap();
            assert_eq!(f.root(), p.root());
        }
    }
}

#[test]
fn witness_soundness_and_completeness() {
    let mut rng = Rng(3);
    for n in [0, 1, 2, 10, 1000, 20000] {
        let m = random_map(&mut rng, n);
        let mut full = build(&m);
        let root = full.root();
        let existing: Vec<B256> = m.keys().copied().collect();
        for case in 0..12 {
            let count = 1 + rng.below(if case < 6 { 3 } else { 40 });
            let keys: Vec<B256> = (0..count)
                .map(|_| match (case % 3, existing.is_empty()) {
                    (0, false) => existing[rng.below(existing.len())],
                    (2, false) if rng.below(2) == 0 => existing[rng.below(existing.len())],
                    _ if rng.below(3) == 0 && !existing.is_empty() => {
                        // absent key sharing a long prefix with an existing one
                        flip(&existing[rng.below(existing.len())], 8 + rng.below(248))
                    }
                    _ => rng.b256(),
                })
                .collect();
            let enc = full.witness(&keys).encode();
            let mut w = Trie::decode(&enc).unwrap();
            assert_eq!(w.encode(), enc);
            assert_eq!(w.root(), root);
            replay(&full, &w, &keys, &mut rng, 200);

            // Untouched keys: MissingNode or the correct answer, never a wrong one.
            for _ in 0..50 {
                let k = rng.b256();
                match w.get(k) {
                    Err(MissingNode) => {}
                    Ok(v) => assert_eq!(v, full.get(k).unwrap()),
                }
                let (mut f2, mut w2) = (full.clone(), w.clone());
                let v = rng.value();
                if w2.set(k, v).is_ok() {
                    f2.set(k, v).unwrap();
                    assert_eq!(w2.root(), f2.root());
                } else {
                    assert_eq!(w2.root(), root, "failed set changed the trie");
                }
            }
            if n >= 1000 {
                // In a big trie untouched existing keys are almost never resolvable
                // (only leaves revealed as the end of an absent key's path are).
                let missing = (0..100)
                    .map(|_| existing[rng.below(existing.len())])
                    .filter(|k| !keys.contains(k))
                    .filter(|k| {
                        w.get(*k) == Err(MissingNode)
                            && w.clone().set(*k, [0; 32]) == Err(MissingNode)
                    })
                    .count();
                assert!(missing >= 90, "{missing}");
            }
        }
    }
}

#[test]
fn witness_mutations_are_detected() {
    let mut rng = Rng(4);
    let m = random_map(&mut rng, 1000);
    let mut full = build(&m);
    let root = full.root();
    let existing: Vec<B256> = m.keys().copied().collect();
    let keys = [
        existing[0],
        existing[500],
        rng.b256(),
        flip(&existing[9], 200),
    ];
    let enc = full.witness(&keys).encode();
    let (mut rejected, mut wrong_root, mut same_root) = (0, 0, 0);
    for i in 0..enc.len() {
        for _ in 0..3 {
            let mut bad = enc.clone();
            bad[i] ^= 1 + rng.below(255) as u8;
            match Trie::decode(&bad).map(|mut t| (t.root(), t)) {
                Err(DecodeError) => rejected += 1,
                Ok((r, _)) if r != root => wrong_root += 1,
                Ok((_, t)) => {
                    same_root += 1;
                    replay(&full, &t, &keys, &mut rng, 50);
                }
            }
        }
    }
    println!(
        "mutations of a {}-byte witness: {rejected} rejected by decode, {wrong_root} wrong root, {same_root} same root",
        enc.len()
    );
    assert_eq!(same_root, 0);
    // Truncations and extensions are rejected.
    for l in 0..enc.len() {
        assert!(Trie::decode(&enc[..l]).is_err() || l == 0);
    }
    let mut longer = enc.clone();
    longer.push(0);
    assert!(Trie::decode(&longer).is_err());
}

#[test]
fn decode_random_bytes_never_panics() {
    let mut rng = Rng(5);
    let mut ok = 0;
    for _ in 0..200_000 {
        let len = rng.below(200);
        let bytes: Vec<u8> = (0..len)
            .map(|_| match rng.below(4) {
                0 => rng.below(3) as u8, // valid tags are likely
                1 => 0,
                _ => rng.next() as u8,
            })
            .collect();
        if let Ok(mut t) = Trie::decode(&bytes) {
            ok += 1;
            assert_eq!(
                t.encode(),
                bytes,
                "decode accepted a non-canonical encoding"
            );
            t.root();
            let _ = t.get(rng.b256());
            let _ = t.set(rng.b256(), [1; 32]);
        }
    }
    println!("random inputs that decoded: {ok}");
    // Deep nesting is bounded by the strictly increasing bits: 256 branches max.
    let mut nested = Vec::new();
    for bit in 0..=255u8 {
        nested.extend_from_slice(&[BRANCH, bit]);
        nested.extend(core::iter::repeat_n(0, (bit as usize).div_ceil(8)));
    }
    nested.push(LEAF);
    nested.extend_from_slice(&[0; 64]);
    for _ in 0..256 {
        nested.push(OPAQUE);
        nested.extend_from_slice(&[9; 32]);
    }
    let mut t = Trie::decode(&nested).unwrap();
    assert_eq!(t.get([0; 32]), Ok(Some([0; 32])));
    t.root();
    // A 257th nested branch cannot exist (bit is a u8 and must increase).
    let mut too_deep = nested[..nested.len() - 65 - 256 * 33].to_vec();
    too_deep.extend_from_slice(&[BRANCH, 255]);
    assert!(Trie::decode(&too_deep).is_err());
}

#[test]
fn binding() {
    // 1. Exhaustive: every map over an adversarial key set gets a distinct root
    //    (values: absent, zero, one), including absent vs zero-valued.
    let ks = [
        [0u8; 32],
        flip(&[0; 32], 255),
        flip(&[0; 32], 0),
        [0xff; 32],
        flip(&[0; 32], 7),
    ];
    let mut roots = BTreeSet::new();
    for code in 0..3usize.pow(ks.len() as u32) {
        let mut m = Map::new();
        let mut c = code;
        for k in &ks {
            match c % 3 {
                1 => drop(m.insert(*k, [0; 32])),
                2 => drop(m.insert(*k, [1; 32])),
                _ => {}
            }
            c /= 3;
        }
        assert!(roots.insert(build(&m).root()));
    }
    assert_eq!(roots.len(), 243);

    // 2. Leaf vs branch: a leaf whose key/value equal a branch's child hashes
    //    hashes differently (tag 0x00 vs 0x01, 65 vs 98 bytes).
    let m = Map::from([([0; 32], [1; 32]), ([0xff; 32], [2; 32])]);
    let mut t = build(&m);
    let root = t.root();
    let Kind::Branch { kids, .. } = &t.root.as_ref().unwrap().kind else {
        panic!()
    };
    let (l, r) = (kids[0].hash.unwrap(), kids[1].hash.unwrap());
    assert_ne!(build(&Map::from([(l, r)])).root(), root);

    // 3. Prefix-length ambiguity: same children under a different bit or
    //    prefix hash differently, and decode rejects bits inconsistent with
    //    the children's keys.
    let (a, b) = ([0x55; 32], flip(&[0x55; 32], 9));
    let mut t = build(&Map::from([(a, [1; 32]), (b, [2; 32])]));
    let honest = t.root();
    let enc = t.encode();
    assert_eq!(enc[..4], [BRANCH, 9, 0x55, 0x00]);
    for (bit, prefix) in [(8u8, [0x55u8, 0x00]), (10, [0x55, 0x40])] {
        let Kind::Branch { kids, .. } = &t.root.as_ref().unwrap().kind else {
            panic!()
        };
        let mut forged = Trie {
            root: Some(node(Kind::Branch {
                bit,
                prefix: mask(&a, bit as usize),
                kids: kids.clone(),
            })),
        };
        assert_ne!(forged.root(), honest);
        let mut e = vec![BRANCH, bit];
        e.extend_from_slice(&prefix);
        e.extend_from_slice(&enc[4..]);
        assert!(Trie::decode(&e).is_err());
    }

    // 4. Moving a leaf up/down: {a, b, c} with a,b sharing 200 bits and c
    //    differing at bit 0. Re-hanging c next to a (or a next to c) yields a
    //    root that is no honest map's root.
    let a = [0u8; 32];
    let (b, c) = (flip(&a, 200), flip(&a, 0));
    let m = Map::from([(a, [1; 32]), (b, [2; 32]), (c, [3; 32])]);
    let mut honest = build(&m);
    let honest_root = honest.root();
    let lf = |k: B256| leaf(k, m[&k]);
    let br = |bit: usize, k: &B256, l, r| {
        node(Kind::Branch {
            bit: bit as u8,
            prefix: mask(k, bit),
            kids: [l, r],
        })
    };
    let moved = [
        br(0, &a, br(200, &a, lf(a), lf(c)), lf(b)), // c moved down beside a
        br(200, &a, br(0, &a, lf(a), lf(c)), lf(b)), // inner/outer swapped
        br(0, &a, lf(a), br(200, &a, lf(b), lf(c))),
    ];
    let all: BTreeSet<B256> = (0..8u8)
        .map(|s| {
            build(
                [a, b, c]
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| s >> i & 1 == 1)
                    .map(|(_, k)| (k, &m[k])),
            )
            .root()
        })
        .collect();
    for n in moved {
        let mut forged = Trie { root: Some(n) };
        let r = forged.root();
        assert_ne!(r, honest_root);
        assert!(!all.contains(&r));
        assert!(
            Trie::decode(&forged.encode()).is_err(),
            "decode accepts a mis-placed leaf"
        );
    }
}

#[test]
fn clone_is_a_cheap_snapshot() {
    let mut rng = Rng(6);
    let m = random_map(&mut rng, 1000);
    let mut t = build(&m);
    let root = t.root();
    let snap = t.clone();
    for _ in 0..10 {
        t.set(rng.b256(), [1; 32]).unwrap();
    }
    assert_ne!(t.root(), root);
    t = snap; // rollback
    assert_eq!(t.root(), root);
    for (k, v) in &m {
        assert_eq!(t.get(*k), Ok(Some(*v)));
    }
}

#[test]
fn cost() {
    let mut rng = Rng(7);
    for n in [1_000usize, 10_000, 100_000] {
        let m = random_map(&mut rng, n);
        let existing: Vec<B256> = m.keys().copied().collect();
        let mut t = build(&m);
        t.root();
        let log = (n as f64).log2();
        let (mut upd, mut ins, mut max) = (0u64, 0u64, 0u64);
        let rounds = 200;
        for i in 0..rounds {
            let (k, total) = if i % 2 == 0 {
                (existing[rng.below(n)], &mut upd)
            } else {
                (rng.b256(), &mut ins)
            };
            let before = hashes();
            t.set(k, rng.b256()).unwrap();
            t.root();
            let h = hashes() - before;
            *total += h;
            max = max.max(h);
        }
        let (upd, ins) = (
            upd as f64 / (rounds / 2) as f64,
            ins as f64 / (rounds / 2) as f64,
        );
        // Witness size per touched key (existing keys / absent keys).
        let wk: Vec<B256> = (0..100).map(|_| existing[rng.below(n)]).collect();
        let ak: Vec<B256> = (0..100).map(|_| rng.b256()).collect();
        let one = t.witness(&wk[..1]).encode().len();
        let w100 = t.witness(&wk).encode().len() as f64 / 100.0;
        let a100 = t.witness(&ak).encode().len() as f64 / 100.0;
        println!(
            "n={n:>6} log2n={log:.1}: hashes/update {upd:.1}, /insert {ins:.1}, max {max}; \
             witness bytes: 1 key {one}, per key (100 existing) {w100:.0}, (100 absent) {a100:.0}"
        );
        assert!(upd <= log + 3.0 && ins <= log + 4.0, "too many hashes");
        assert!((max as f64) <= log + 12.0);
    }
}

#[test]
fn golden_vectors() {
    // Cross-checked with `cast keccak` over the README byte layouts.
    fn hex(s: &str) -> B256 {
        let mut out = [0; 32];
        for (i, o) in out.iter_mut().enumerate() {
            *o = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap();
        }
        out
    }
    let (a, b) = ([0u8; 32], flip(&[0; 32], 255));
    let (mut one, mut two) = ([0u8; 32], [0u8; 32]);
    one[31] = 1;
    two[31] = 2;
    let mut t = Trie::new();
    t.set(a, one).unwrap();
    assert_eq!(
        t.root(),
        hex("16546b4b0ef21e4408c1d1d29122009628920a1ec4e5e9a3f8dd5037074e9d70")
    );
    t.set(b, two).unwrap();
    assert_eq!(
        t.root(),
        hex("e27dd4272126dab4fd1936636d2efa8ec040bb6f35f477a1ac765345fc795fff")
    );
    let mut enc = vec![BRANCH, 255];
    enc.extend_from_slice(&[0; 32]);
    enc.push(LEAF);
    enc.extend_from_slice(&a);
    enc.extend_from_slice(&one);
    enc.push(LEAF);
    enc.extend_from_slice(&b);
    enc.extend_from_slice(&two);
    assert_eq!(t.encode(), enc);
}

#[test]
fn trie_is_send_and_sync() {
    fn check<T: Send + Sync>() {}
    check::<Trie>();
}
