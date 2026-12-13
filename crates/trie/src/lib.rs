//! Binary Patricia Merkle trie over 256-bit keys with 32-byte values, and
//! partial tries ("witnesses") that hold only the parts a batch touches.
//!
//! The consensus rules (node hashing, empty root, witness encoding) are in
//! `README.md`. In short:
//!
//! * key bits are numbered 0..=255, most significant bit of byte 0 first;
//! * `leaf   = keccak256(0x00 ‖ key ‖ value)`                      (65 bytes);
//! * `branch = keccak256(0x01 ‖ bit ‖ prefix ‖ left ‖ right)`      (98 bytes),
//!   where the branch splits on key bit `bit`, `prefix` is the keys' common
//!   first `bit` bits zero-padded to 32 bytes, `left`/`right` the child hashes
//!   for bit value 0/1;
//! * the empty trie's root is [`EMPTY_ROOT`] (32 zero bytes).
//!
//! The trie is the canonical (path-compressed) Patricia trie of its key set,
//! so the root depends only on the key→value map, not on insertion order.
//! There is no deletion; writing zero stores a zero-valued leaf, which is
//! distinct from an absent key.
//!
//! A *partial* trie is the same [`Trie`] type in which some subtrees are
//! replaced by their hash ("opaque" nodes). [`Trie::get`] and [`Trie::set`]
//! return [`MissingNode`] when they would need to look inside one, and behave
//! exactly as on the full trie otherwise; [`Trie::root`] is the same for a
//! full trie and every partial version of it. [`Trie::witness`] builds the
//! smallest partial trie that supports any sequence of gets/sets on a given
//! key set (including inserting absent keys). A decoded witness is untrusted:
//! the caller must compare its `root()` with the known pre-state root.
//!
//! Cloning a [`Trie`] is O(1) (nodes are shared via `Arc`); a subsequent
//! `set` copies only the O(depth) nodes on its path. Use clone-and-restore
//! for snapshot/rollback.

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;
#[cfg(test)]
extern crate std;
#[cfg(test)]
mod tests;

use alloc::{sync::Arc, vec::Vec};
use sha3::{Digest, Keccak256};

pub type B256 = [u8; 32];

/// Root of the empty trie.
pub const EMPTY_ROOT: B256 = [0; 32];

const LEAF: u8 = 0;
const BRANCH: u8 = 1;
const OPAQUE: u8 = 2;

/// `get`/`set` needed a subtree that the partial trie only holds as a hash.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MissingNode;

/// Malformed or non-canonical witness encoding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DecodeError;

/// A full or partial trie. `Default` is the empty trie.
#[derive(Debug, Clone, Default)]
pub struct Trie {
    root: Option<Arc<Node>>,
}

#[derive(Debug, Clone)]
struct Node {
    kind: Kind,
    /// Cached hash; `None` on nodes created or changed since the last `root()`.
    hash: Option<B256>,
}

#[derive(Debug, Clone)]
enum Kind {
    Leaf {
        key: B256,
        value: B256,
    },
    /// Splits on key bit `bit`; all keys below share `prefix` (bits >= `bit` zero).
    Branch {
        bit: u8,
        prefix: B256,
        kids: [Arc<Node>; 2],
    },
    Opaque(B256),
}

impl Trie {
    pub fn new() -> Self {
        Self::default()
    }

    /// The value stored under `key`, or `None` if the key is absent.
    pub fn get(&self, key: B256) -> Result<Option<B256>, MissingNode> {
        let Some(mut n) = self.root.as_ref() else {
            return Ok(None);
        };
        loop {
            match &n.kind {
                Kind::Opaque(_) => return Err(MissingNode),
                Kind::Leaf { key: k, value } => return Ok((*k == key).then_some(*value)),
                Kind::Branch { bit, prefix, kids } => {
                    if first_diff(prefix, &key) < *bit as usize {
                        return Ok(None); // diverges inside the compressed edge
                    }
                    n = &kids[bit_at(&key, *bit as usize)];
                }
            }
        }
    }

    /// Inserts or overwrites `key`. On `MissingNode` the trie is unchanged.
    pub fn set(&mut self, key: B256, value: B256) -> Result<(), MissingNode> {
        let Some(mut n) = self.root.as_mut() else {
            self.root = Some(leaf(key, value));
            return Ok(());
        };
        loop {
            // `at`: first bit where `key` leaves this node's path (256 = same leaf key).
            let (at, descend) = match &n.kind {
                Kind::Opaque(_) => return Err(MissingNode),
                Kind::Leaf { key: k, .. } => (first_diff(k, &key), false),
                Kind::Branch { bit, prefix, .. } => {
                    let (d, b) = (first_diff(prefix, &key), *bit as usize);
                    (d.min(b), d >= b)
                }
            };
            if descend {
                let node = Arc::make_mut(n);
                node.hash = None;
                let Kind::Branch { kids, .. } = &mut node.kind else {
                    unreachable!()
                };
                n = &mut kids[bit_at(&key, at)];
                continue;
            }
            *n = if at == 256 {
                leaf(key, value)
            } else {
                // New branch at bit `at` < 256 above the existing node.
                let (old, new) = (n.clone(), leaf(key, value));
                let kids = if bit_at(&key, at) == 0 {
                    [new, old]
                } else {
                    [old, new]
                };
                node(Kind::Branch {
                    bit: at as u8,
                    prefix: mask(&key, at),
                    kids,
                })
            };
            return Ok(());
        }
    }

    /// The root hash; rehashes only nodes changed since the last call.
    pub fn root(&mut self) -> B256 {
        self.root.as_mut().map_or(EMPTY_ROOT, rehash)
    }

    /// The minimal partial trie supporting any gets/sets on `keys`: the paths
    /// to those keys (down to their leaf, or to the node where the key leaves
    /// the trie), with every other subtree replaced by its hash.
    pub fn witness(&mut self, keys: &[B256]) -> Trie {
        self.root(); // fill the hash cache; prune reads it
        let keys: Vec<&B256> = keys.iter().collect();
        Trie {
            root: self.root.as_ref().map(|n| prune(n, &keys)),
        }
    }

    /// Canonical pre-order encoding (see README). The empty trie encodes to `[]`.
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::new();
        if let Some(n) = &self.root {
            encode(n, &mut out);
        }
        out
    }

    /// Strict inverse of [`Trie::encode`]. Never panics; allocation is linear in
    /// `bytes.len()`. The result is untrusted until its `root()` is checked.
    pub fn decode(mut bytes: &[u8]) -> Result<Trie, DecodeError> {
        if bytes.is_empty() {
            return Ok(Trie::new());
        }
        let root = decode(&mut bytes, &[0; 32], 0)?;
        if !bytes.is_empty() {
            return Err(DecodeError);
        }
        Ok(Trie { root: Some(root) })
    }
}

fn node(kind: Kind) -> Arc<Node> {
    Arc::new(Node { kind, hash: None })
}

fn leaf(key: B256, value: B256) -> Arc<Node> {
    node(Kind::Leaf { key, value })
}

fn keccak(parts: &[&[u8]]) -> B256 {
    #[cfg(test)]
    tests::HASHES.with(|c| c.set(c.get() + 1));
    let mut h = Keccak256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

/// Hash of `n`, filling the cache on every dirty node below it.
/// Recursion depth <= 257: branch bits strictly increase along any path.
fn rehash(n: &mut Arc<Node>) -> B256 {
    if let Some(h) = n.hash {
        return h;
    }
    if let Kind::Opaque(h) = n.kind {
        return h;
    }
    let node = Arc::make_mut(n);
    let h = match &mut node.kind {
        Kind::Leaf { key, value } => keccak(&[&[LEAF], key, value]),
        Kind::Branch { bit, prefix, kids } => {
            let (l, r) = (rehash(&mut kids[0]), rehash(&mut kids[1]));
            keccak(&[&[BRANCH, *bit], prefix, &l, &r])
        }
        Kind::Opaque(h) => *h,
    };
    node.hash = Some(h);
    h
}

/// Requires the hash cache of `n` to be filled (by `rehash`).
fn prune(n: &Arc<Node>, keys: &[&B256]) -> Arc<Node> {
    if keys.is_empty() {
        let h = match n.kind {
            Kind::Opaque(h) => h,
            _ => n.hash.expect("hash cache filled by root()"),
        };
        return node(Kind::Opaque(h));
    }
    let Kind::Branch { bit, prefix, kids } = &n.kind else {
        return n.clone(); // leaf (needed whole) or already opaque
    };
    let b = *bit as usize;
    let mut side: [Vec<&B256>; 2] = Default::default();
    for &k in keys {
        if first_diff(prefix, k) >= b {
            side[bit_at(k, b)].push(k);
        } // else: the key leaves the trie here; this node alone proves it.
    }
    let kids = [prune(&kids[0], &side[0]), prune(&kids[1], &side[1])];
    node(Kind::Branch {
        bit: *bit,
        prefix: *prefix,
        kids,
    })
}

fn encode(n: &Node, out: &mut Vec<u8>) {
    match &n.kind {
        Kind::Leaf { key, value } => {
            out.push(LEAF);
            out.extend_from_slice(key);
            out.extend_from_slice(value);
        }
        Kind::Branch { bit, prefix, kids } => {
            out.extend_from_slice(&[BRANCH, *bit]);
            out.extend_from_slice(&prefix[..(*bit as usize).div_ceil(8)]);
            encode(&kids[0], out);
            encode(&kids[1], out);
        }
        Kind::Opaque(h) => {
            out.push(OPAQUE);
            out.extend_from_slice(h);
        }
    }
}

/// Decodes one node whose keys must start with the first `len` bits of `path`.
/// Each nesting level raises `len` by >= 1 and `len` <= 256, so depth <= 257.
fn decode(b: &mut &[u8], path: &B256, len: usize) -> Result<Arc<Node>, DecodeError> {
    let kind = match take(b, 1)?[0] {
        LEAF => {
            let key = take32(b)?;
            if first_diff(&key, path) < len {
                return Err(DecodeError);
            }
            Kind::Leaf {
                key,
                value: take32(b)?,
            }
        }
        BRANCH => {
            let bit = take(b, 1)?[0];
            let n = bit as usize;
            let mut prefix = [0; 32];
            prefix[..n.div_ceil(8)].copy_from_slice(take(b, n.div_ceil(8))?);
            if n < len || mask(&prefix, n) != prefix || first_diff(&prefix, path) < len {
                return Err(DecodeError);
            }
            let mut one = prefix;
            one[n / 8] |= 0x80 >> (n % 8);
            let kids = [decode(b, &prefix, n + 1)?, decode(b, &one, n + 1)?];
            Kind::Branch { bit, prefix, kids }
        }
        OPAQUE => Kind::Opaque(take32(b)?),
        _ => return Err(DecodeError),
    };
    Ok(node(kind))
}

fn take<'a>(b: &mut &'a [u8], n: usize) -> Result<&'a [u8], DecodeError> {
    if b.len() < n {
        return Err(DecodeError);
    }
    let (head, tail) = b.split_at(n);
    *b = tail;
    Ok(head)
}

fn take32(b: &mut &[u8]) -> Result<B256, DecodeError> {
    let mut out = [0; 32];
    out.copy_from_slice(take(b, 32)?);
    Ok(out)
}

/// Bit `i` (< 256) of `k`, most significant bit of byte 0 first.
fn bit_at(k: &B256, i: usize) -> usize {
    ((k[i / 8] >> (7 - i % 8)) & 1) as usize
}

/// Index of the first differing bit, or 256 if equal.
fn first_diff(a: &B256, b: &B256) -> usize {
    for i in 0..32 {
        let x = a[i] ^ b[i];
        if x != 0 {
            return i * 8 + x.leading_zeros() as usize;
        }
    }
    256
}

/// `k` with bits >= `n` cleared.
fn mask(k: &B256, n: usize) -> B256 {
    let mut out = [0; 32];
    for i in 0..32 {
        let keep = n.saturating_sub(i * 8).min(8);
        out[i] = k[i] & !(0xffu8.checked_shr(keep as u32).unwrap_or(0));
    }
    out
}
