# mini-trie

Binary, path-compressed (Patricia) Merkle trie over 256-bit keys with 32-byte
values, plus partial tries ("witnesses") holding only what a batch touches.
`#![no_std]` + `alloc`, no `unsafe`, single dependency `sha3` (keccak256).

The consensus rules are part of SPEC.md §3.1; this file adds the proofs, the API and costs.

## Model

* A trie stores a map `key (32 bytes) → value (32 bytes)`. Keys are expected to
  be hashes (uniform), but any keys are handled correctly.
* No deletion. Writing zero stores a zero-valued leaf; a zero-valued key is
  *present* and hashes differently from an absent key (callers may treat
  absent as zero).
* Key bit `i` (0 ≤ i ≤ 255) is bit `7 − i mod 8` of byte `i / 8`
  (most significant bit of byte 0 first).
* `mask(k, n)` is `k` with bits `n..256` set to zero.

## Structure (canonical, history-independent)

The trie of a non-empty key set `S` is:

* `|S| = 1`: a **leaf** `(key, value)`.
* `|S| ≥ 2`: a **branch** `(bit, prefix, left, right)` where `bit` is the first
  bit position at which the keys of `S` are not all equal (0..=255),
  `prefix = mask(k, bit)` for any `k ∈ S`, `left` is the trie of the keys with
  bit `bit` = 0 and `right` the trie of those with bit `bit` = 1.

Both sides of a branch are non-empty, and `bit` strictly increases along any
path, so depth ≤ 256 branches + 1 leaf. The structure is a function of the key
set only, so the root is independent of insertion order.

## Node hashing

```
leaf   = keccak256(0x00 ‖ key[32] ‖ value[32])                          65 bytes
branch = keccak256(0x01 ‖ bit[1] ‖ prefix[32] ‖ left[32] ‖ right[32])   98 bytes
root   = hash of the top node, or EMPTY_ROOT = 0x00…00 (32 zero bytes) for the empty trie
```

* `left`/`right` are the child node hashes; `bit` is one byte; `prefix` is
  `mask(key, bit)` (always 32 bytes, bits ≥ `bit` zero).
* Both preimages fit one keccak-f permutation (< 136 bytes), and one keccak is
  computed per node.
* Binding: tags 0x00/0x01 and different preimage lengths separate leaves from
  branches; every node commits its own position (a leaf its full key, a branch
  its split bit and prefix), so a root determines the whole tree including
  where each leaf hangs. `EMPTY_ROOT` has no known preimage.

## Partial tries (witnesses)

A partial trie is a trie in which any subtree may be replaced by an **opaque**
node carrying only that subtree's hash. Its root is computed by the same rules,
using an opaque node's hash as given, so it equals the full trie's root.

Operations on a partial trie:

* `get(key)`: walk from the top. At a branch, if `mask(key, bit) ≠ prefix` the
  key is absent; otherwise follow bit `bit` of `key`. At a leaf the key is
  present iff the leaf key equals `key`. Reaching an opaque node is an error
  (`MissingNode`).
* `set(key, value)`: walk the same way. At a leaf with the same key replace the
  value. At a leaf with a different key, or at a branch whose prefix `key`
  leaves at bit `d < bit`, replace that node `N` with a new branch at bit `d`
  (`d` = first differing bit), prefix `mask(key, d)`, children `N` and the new
  leaf ordered by key bit `d`. Only `N`'s own key/prefix is needed, never its
  children. Reaching an opaque node is `MissingNode` (the trie is unchanged).

**Witness for a key set K**: the full trie with every subtree that no key of K
enters replaced by an opaque node, where a key "enters" a node if the walk
above reaches it. So it contains, for each key, the branches on its path (with
untouched siblings opaque) ending at either its own leaf, the other leaf it
ends at, or the branch whose prefix it leaves (that branch then has both
children opaque unless other keys enter them). This suffices for any sequence
of `get`/`set` on keys in K (proof: every node a later walk visits is either
an original node some key of K entered, or a node created by an earlier `set`).

**Verification**: a decoded witness is untrusted. The verifier MUST check
`witness.root() == known pre-state root` before using it. Soundness rests only
on that check (and keccak collision resistance): every field `get`/`set` read
(key, value, bit, prefix) is committed by the node hashes.

## Witness encoding

Pre-order, no length prefixes:

```
trie   = ε                    (empty trie: zero bytes)
       | node
node   = 0x00 ‖ key[32] ‖ value[32]                              leaf
       | 0x01 ‖ bit[1] ‖ prefix[ceil(bit/8)] ‖ node(left) ‖ node(right)   branch
       | 0x02 ‖ hash[32]                                          opaque
```

Only the first `ceil(bit/8)` prefix bytes are sent; the rest are zero.

Decoding is strict and rejects:

* unknown tags, truncated input, trailing bytes;
* a branch prefix with any nonzero bit at position ≥ `bit`;
* a node not on its parent's path: for the child on side `s` of a branch
  `(bit, prefix)`, a child leaf's key or a child branch's prefix must agree
  with `prefix` on bits `0..bit` and have bit `bit` = `s`; a child branch's
  `bit` must exceed the parent's `bit`.

Consequences: nesting depth ≤ 257 nodes, every node consumes ≥ 33 input bytes
(allocation linear in input), `encode(decode(b)) == b` for every accepted `b`
(one encoding per partial tree). **Accepted but redundant**: a branch with
both children opaque (needed for absence proofs), an opaque top node, and
witnesses revealing more than needed; all are harmless because only the root
check matters.

## Costs (measured, `cargo test -p mini-trie cost -- --nocapture`)

| keys n | log2 n | keccak / update (existing key) | keccak / insert | max | witness bytes, 1 key | bytes/key, 100 keys present | bytes/key, 100 keys absent |
|-------:|------:|------:|------:|----:|----:|----:|----:|
| 1 000   | 10.0 | 11.4 | 11.7 | 14 | 462 | 165 | 144 |
| 10 000  | 13.3 | 14.7 | 14.6 | 18 | 536 | 287 | 259 |
| 100 000 | 16.6 | 17.9 | 18.1 | 21 | 722 | 405 | 379 |

An update rehashes its leaf and every branch above it (siblings are cached),
so `root()` after each update costs depth + 1 ≈ log2 n + 1.4 keccak calls.

## API

```rust
pub type B256 = [u8; 32];
pub const EMPTY_ROOT: B256;
pub struct MissingNode;  pub struct DecodeError;
#[derive(Clone, Default)] pub struct Trie;   // full or partial; Send + Sync
impl Trie {
    pub fn new() -> Self;
    pub fn get(&self, key: B256) -> Result<Option<B256>, MissingNode>;
    pub fn set(&mut self, key: B256, value: B256) -> Result<(), MissingNode>;
    pub fn root(&mut self) -> B256;                    // rehashes dirty paths only
    pub fn witness(&mut self, keys: &[B256]) -> Trie; // &mut: fills the hash cache
    pub fn encode(&self) -> Vec<u8>;
    pub fn decode(bytes: &[u8]) -> Result<Trie, DecodeError>;
}
```

`Trie::clone` is O(1) (nodes are shared through `Arc`, copy-on-write); a `set`
afterwards copies only the ≤ depth nodes on its path. For all-or-nothing
transactions and sequencer dry-runs, snapshot with `let snap = trie.clone()`
and roll back with `trie = snap`. The trie does not record accesses: the
caller collects the keys a batch touches and passes them to `witness`.
