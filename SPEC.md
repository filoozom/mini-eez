# MinEEZ — design spec

A minimal non-EVM L2 ("mini") that does synchronous transactions with EEZ on Gnosis Chiado.
This file is the shared contract between crates. If you must deviate, update this file and
say so in your report.

Reference protocol sources (read-only, do not modify): `../eez-core-protocol`
(`CLAUDE.md`, `docs/EXECUTION_ENTRY_SPEC.md`, `docs/CORE_PROTOCOL_SPEC.md`, `src/EEZ.sol`,
`src/base/EEZBase.sol`, `src/interfaces/IEEZ.sol`).

## 1. Goals and non-goals

- L2 is a pure Rust state transition function (STF). No EVM, no contract languages on L2.
- Ethereum-style 20-byte addresses are reused. Nothing else from Ethereum is assumed on L2.
- L2 → L1: one L2 transaction can make several top-level L1 calls and use their results.
- L1 → L2: one L1 transaction can make several top-level calls into L2 modules and use their results.
- No nested / reentrant cross-chain calls, no static entries, no ETH value (all `value = 0`,
  all `etherDelta = 0`), no blobs.
- The STF and batch builder must be provable in the Zisk zkVM (RISC-V, Rust guest): pure,
  deterministic, no I/O, no floats, no threads, no system time, no randomness, `BTreeMap` not `HashMap`.
- Target demo: bridge tokens L2 → L1, swap on an L1 AMM, bridge the output back, atomically,
  in one L2 transaction; and the mirror flow driven from one L1 transaction.

## 2. Deployment constants

| Item | Value |
| --- | --- |
| L1 | Gnosis Chiado, chain id 10200 |
| EEZ registry (proxy) | `0x3b1d212f8f352c2d9334733aa31cf7546f15c239` (devnet registry) |
| Rollup id | assigned at `registerRollup`; a runtime/config parameter, never hard-coded |
| L1 rollup id | `0` |

## 3. L2 state

```
State {
  config: Config { vault_l1: Address }   // the only L1 contract the bridge module trusts
  trie:   Merkle trie (§3.1), key → value, 32-byte keys, 32-byte values
}
```

| Item | Trie key | Value |
| --- | --- | --- |
| nonce of `a` | `keccak256(0x00 ‖ a)` | nonce as U256 |
| balance of `owner` in `token` | `keccak256(0x01 ‖ token ‖ owner)` | amount |
| supply of `token` | `keccak256(0x02 ‖ token)` | sum of all balances of `token` |

- Values are U256 big-endian. An absent key reads as zero. There is no deletion: a balance or
  nonce written as zero stays in the trie as a zero-valued leaf (which hashes differently from an
  absent key). Every credit/debit writes its key, even for a zero amount; reads never write.
- A token on L2 is identified by the address of its ERC-20 on L1. Balances only come into
  existence by bridging in, so L2 supply is always backed by the L1 vault. The supply key is
  updated by exactly the four supply-changing operations: `BRIDGE.mint` and `BridgeIn` (+),
  `BRIDGE.burn` and `BridgeOut` (−). It is in the consensus state because a hashed-key trie cannot
  be enumerated: it is the one aggregate the node needs (`mini_getSupply`, the vault inventory
  check) and it is cheap to prove (one extra key per bridge operation). No other index is part
  of the state.
- An L1 address and an L2 address are the same namespace: L1 address X calling an L2 module
  acts on X's L2 balances.
- **State root** = `keccak256(0x02 ‖ vault_l1 ‖ trie_root)` (53-byte preimage; `0x02` is the state
  format version, the whole-state-hash format of v1 began with `0x01`). Genesis = empty trie
  (`trie_root` = 32 zero bytes).

### 3.1 Merkle trie (`crates/trie`, `mini-trie`)

Binary, path-compressed (Patricia) trie over 256-bit keys with 32-byte values. Proofs of the
witness rules and measured costs are in `crates/trie/README.md`; the consensus rules are:

- Key bit `i` (0 ≤ i ≤ 255) is bit `7 − i mod 8` of byte `i / 8`. `mask(k, n)` = `k` with bits
  `n..256` cleared.
- Structure (canonical, a function of the key set only): one key → a **leaf** `(key, value)`;
  ≥ 2 keys → a **branch** `(bit, prefix, left, right)` where `bit` is the first bit position at
  which the keys differ, `prefix = mask(k, bit)`, `left`/`right` the tries of the keys with that
  bit 0/1.
- Hashing: `leaf = keccak256(0x00 ‖ key ‖ value)`, `branch = keccak256(0x01 ‖ bit[1] ‖ prefix[32]
  ‖ left ‖ right)`; `trie_root` = hash of the top node, or 32 zero bytes for the empty trie.
- **Partial trie (witness)**: any subtree may be replaced by an *opaque* node carrying only its
  hash; the root is computed the same way. `get`/`set` behave as on the full trie except that
  reaching an opaque node is the error `MissingNode` (and `set` then changes nothing). The
  witness for a key set K is the full trie with every subtree no key of K enters made opaque; it
  supports any sequence of `get`/`set` on keys in K.
- Witness encoding (pre-order, the empty trie is zero bytes):
  `leaf = 0x00 ‖ key[32] ‖ value[32]`, `branch = 0x01 ‖ bit[1] ‖ prefix[ceil(bit/8)] ‖ left ‖ right`,
  `opaque = 0x02 ‖ hash[32]`. Decoding is strict (unknown tag, truncation, trailing bytes, a prefix
  with nonzero bits ≥ `bit`, or a node not on its parent's path are rejected), so
  `encode(decode(b)) = b`. A decoded witness is untrusted: it is only meaningful through the
  roots computed from it (§7.3).

## 4. Accounts and signatures

L2 transactions have exactly one signature scheme, **ML-DSA-44** (FIPS 204, post-quantum). No secp256k1,
no scheme tag byte. L1 wallet signatures and the interim ECDSA proof serve separate roles.

- Address = `keccak256(public_key)[12..]` (public key is 1312 bytes).
- Every transaction carries the full public key (1312 bytes) and signature (2420 bytes).
- Signed message:
  `keccak256("eez-mini/tx/v2" ‖ chain_id_be8 ‖ registry[20] ‖ vault_l1[20] ‖ rollup_id_be8 ‖ canonical(tx_body))`,
  signed as a 32-byte ML-DSA message with empty context, deterministic mode (`rnd = 0`);
  verification accepts any valid (hedged or deterministic) signature. `chain_id` is the L1 chain
  id, `registry` the EEZ registry (proxy) address, `vault_l1` the state's config, `rollup_id` the
  rollup. `(chain_id, registry, rollup_id)` is the *domain*; it is a witness field (§7.3) and is
  passed wherever the rollup id is. A signature is therefore valid for one deployment only.
- Signing helpers derive keys from a 32-byte seed (FIPS 204 `KeyGen_internal`). Golden vectors
  (seed `0x22…22`) are in `crates/stf/src/tests.rs`, cross-checked with OpenSSL 3.5 and `cast keccak`.

## 5. L2 transactions

```
Tx      { body: TxBody, auth: Auth }
TxBody  { nonce: u64, ops: Vec<Op> }            // sender is derived from auth
Auth    { public_key: [u8; 1312], sig: [u8; 2420] }   // ML-DSA-44 only

Op =
  | Transfer  { token, to, amount: Value }
  | L1Call    { target: Address, data: Bytes }            // executed on L1 with source = sender
  | BridgeOut { token, amount: Value, dest: Dest }        // debit sender; L1 call from BRIDGE module
  | BridgeIn  { token, amount: Value }                    // L1 call from BRIDGE module; credit sender

Value = Literal(U256) | ResultWord { op_index: u16, word: u16 }
        // 32-byte word `word` of the return data of the earlier L1-calling op `op_index`
Dest  = OwnProxy | L1Address(Address)
```

Canonical encoding (big-endian fixed-width integers, list lengths `u32`, enums a 1-byte tag;
full layout in `crates/stf/src/codec.rs`): `TxBody = nonce:u64 ‖ n:u32 ‖ ops` (no version byte; the
signing domain versions it), `Tx = TxBody ‖ public_key[1312] ‖ sig[2420]`. Decoders reject
trailing bytes and unknown tags. An L2 tx hash is `keccak256(Tx encoding)`.

L1 calls emitted by ops (all `value = 0`, non-static, `gas = 0`):

| Op | source (L2 address) | L1 target | calldata |
| --- | --- | --- | --- |
| `L1Call` | sender | `target` | `data` |
| `BridgeOut`, `OwnProxy` | `BRIDGE` | vault | `releaseToProxy(address token, address l2Account, uint256 amount)` |
| `BridgeOut`, `L1Address(a)` | `BRIDGE` | vault | `release(address token, address to, uint256 amount)` |
| `BridgeIn` | `BRIDGE` | vault | `pull(address token, address l2Account, uint256 amount)` |

Rules:
- A transaction is all-or-nothing. It is valid only if the signature verifies, the nonce
  matches, every balance debit is covered, every `ResultWord` resolves, and **every L1 call
  succeeded**. An invalid transaction does not change state and must not be included.
- Execution order: verify signature → check nonce → bump nonce → ops in order. A `Value` is
  resolved before its op runs. `BridgeOut` debits the sender and the supply *before* emitting its
  L1 call; `BridgeIn` credits the supply and the sender *after* its L1 result is known to be
  successful. Zero amounts and an empty op list are allowed. A credit that would overflow U256
  makes the tx invalid. Return data is not inspected except via `ResultWord`.
- `ResultWord { op_index, word }` must name an earlier op that made an L1 call; bytes
  `[32·word, 32·word+32)` must lie fully inside its return data.
- Result `i` belongs to the `i`-th emitted L1 call. A result with `success = false` makes the tx
  invalid immediately; more results than calls is invalid.
- On L1 the calls run through the EEZ cross-chain proxy of the source address, so the sender's
  proxy holds its tokens on L1 and is `msg.sender` for its `L1Call`s.
- The STF is resumable: `apply_tx(state, domain, tx, results_so_far)` returns
  `NeedL1Result(next_call)`, `Done { new_state, calls }` or `Invalid(reason)`. It is a pure
  function re-run from the start with a longer result list each time. Snapshot/rollback is the
  trie's O(1) clone.
- **Missing witness**: on a partial state, a read or write that reaches an opaque node makes
  `apply_tx` / `apply_l1_call` return the hard error `MissingNode`, distinct from `Invalid` and from
  a failing call. It is never read as zero; a batch hitting it cannot be proven (§7.3).

## 6. L2 modules callable from L1

Fixed module addresses:

- `BRIDGE = 0x00000000000000000000000000000000000E0001`
- `LEDGER = 0x00000000000000000000000000000000000E0002`

Calldata is Solidity ABI (4-byte selector + args) so L1 contracts can use normal interfaces.
Return data is Solidity ABI too.

| Module | Function | Rule |
| --- | --- | --- |
| `BRIDGE` | `mint(address token, address to, uint256 amount) returns (bool)` | source must be `config.vault_l1`; credits `to` and the supply |
| `BRIDGE` | `burn(address token, address from, uint256 amount) returns (bool)` | source must be `config.vault_l1`; `from` must have the balance; debits it and the supply |
| `LEDGER` | `transfer(address token, address to, uint256 amount) returns (bool)` | moves the L1 caller's own L2 balance |
| `LEDGER` | `balanceOf(address token, address owner) returns (uint256)` | read (delivered as a normal non-static call) |

`apply_l1_call(state, source, target, data) -> (new_state, success, return_data)` (or
`MissingNode`). A failing call leaves the trie unchanged (rolled back to the input's) and returns
ABI-encoded `Error(string)` revert data. Calldata must be exactly `4 + 32·nargs` bytes and
address words must have zero upper 12 bytes. Successful `mint`/`burn`/`transfer` return ABI
`bool true`. Failure messages: `"missing selector"`, `"unknown module"`, `"unknown selector"`,
`"malformed calldata"`, `"unauthorized"`, `"insufficient balance"`, `"balance overflow"`.
Calldata is decoded before the `vault_l1` authorisation check.

## 7. Batches, L1 entries and the witness

### 7.1 Inputs and `callData`

A batch is an ordered list of inputs applied to the current root:

```
Input = L2Tx(Tx, results) | L1Call { source: Address, target: Address, data: Bytes }
```

All `L2Tx` inputs come first, then all `L1Call` inputs. The batch `callData` carries the inputs
**plus the L1 results each L2 transaction was executed with**, so the L2 chain can be re-derived
and re-proven from L1 data alone:

```text
Batch  = 0x01 n:u32 Input*n
Input  = 0x00 len:u32 tx[len] k:u32 Result*k              L2Tx (tx = §5 Tx encoding)
       | 0x01 source:addr target:addr len:u32 data[len]   L1Call
Result = success:u8 (0|1) len:u32 ret[len]
```

Decoders reject trailing bytes, unknown versions/tags and an L2Tx after an L1Call. An L2Tx input
is valid only if `apply_tx` with exactly its results returns `Done` (too few → `MissingResults`,
`Invalid` → `InvalidTx`); any invalid input fails the whole batch. L1Call inputs always yield an
entry. An empty batch (`n = 0`) decodes and yields no entries.

### 7.2 Entries

Each input becomes exactly one L1 `ExecutionEntry`, with roots chained input to input:

| Field | `L2Tx` input | `L1Call` input |
| --- | --- | --- |
| `rollupUpdates` | `[{rid, 0, root_before, root_after}]` | same (a failing call has `root_after == root_before`) |
| `proxyEntryHash` | `0` | `callHash(false, source, 0, target, rid, 0, 0, data)` |
| `l2ToL1Calls` | one per emitted L1 call, `sourceRollupId = rid` | empty |
| `expectedL1ToL2Calls` | empty | empty |
| `rollingHash` | seed, then `CALL_BEGIN`/`CALL_END(true, ret)` per call | seed only |
| `destinationRollupId` | `rid` | `rid` |
| `success`, `returnData` | `true`, empty | module result |

`immediateEntryCount` = number of `L2Tx` inputs (they execute inside `postAndVerifyBatch`).
`L1Call` entries are deferred and consumed by the user's L1 transaction later in the same
block. `blockNumber = 0`, **`bindMsgSenderInPublicInput = true`**, one proof system, no blobs.
Each root is computed incrementally: an input costs O(keys touched · log n) hashes; nothing
re-encodes or walks the whole state (a failing call or a read reuses `root_before`).

### 7.3 Witness, proof and public input

The proof (or ECDSA signature) attests the `publicInputsHash` exactly as
`EEZ._verifyProofSystemBatch` computes it, with the **poster bound**:
`sharedPublicInput = keccak256(abi.encode(entryHashes) ‖ abi.encode([]) ‖ abi.encode([]) ‖
keccak256(callData) ‖ abi.encode([keccak256(abi.encode(rid, ""))]) ‖ poster[20])`,
`publicInputsHash = keccak256(sharedPublicInput ‖ keccak256(abi.encode(0, rid, vkey)))`.
EEZ fills in `msg.sender` for `poster`, so a batch can only be posted by the address the proof
names (a re-post by anyone else, or with the flag cleared, fails `InvalidProof`).

The guest input (`mini_core::prove(witness) → publicInputsHash`):

```text
Witness = 0x02 chain_id:u64 registry:addr rollup_id:u64 vkey[32] poster:addr
          vault_l1:addr len:u32 trie[len] len:u32 call_data[len]
```

`trie` is a partial trie (§3.1) of the pre-state holding the paths of every key the batch reads
or writes. The node gets that key set from a recorder in the state (`State.touched`, on only
while it builds a batch; it survives a failing call's rollback) and builds the witness with
`Trie::witness`. If the witness lacks a path, execution fails with `BatchError::MissingWitness`
and nothing is attested; the node's own pre-signing `prove` re-run fails loudly the same way.

**Soundness (why the pre-root does not need to be an input).** The prover executes the batch on
the witness state; entry `i`'s `currentRoot` is the root of that state after inputs `0..i`, all
computed from the witness trie (opaque hashes included) and `vault_l1`. Execution is
deterministic and only reads committed fields (every key, value, bit and prefix it uses is under
some node hash), so by keccak collision resistance a witness whose root is R behaves exactly like
the real state with root R on the touched keys. EEZ applies an entry only if its `currentRoot`
equals the rollup's live root (immediate entries: else skipped; deferred: else not found), so an
entry can only take effect when the witness's pre-root was the real live root. This covers
entries that leave the root unchanged (failing calls, reads): their `success`/`returnData` are
computed on the witness state, and they are consumable only while the live root equals that
state's root. An empty batch has no entries and changes nothing; its proof binds no root and
needs none. The poster, the domain (through every signature check) and the vkey are bound
through the public input and execution as above.

### 7.4 Replay (follower)

`replay(pre, domain, callData, effective)`: EEZ consumes an entry only if its `currentRoot`
equals the live root and scans its queue forward, so walk inputs in order with
`live_root = root(pre)`. `effective[i] = true` is allowed only if entry `i` has
`currentRoot == live_root` and `success = true`; then the live state becomes that entry's
post-state. A non-effective entry changes nothing. Effective sets are therefore **not** just
prefixes: a non-effective no-op entry (failing L1Call, which never emits `ExecutionConsumed`; or
an unconsumed read) does not block later entries. A skipped root-changing entry blocks every
later entry whose `currentRoot` differs from the live root. If the chain comes back to the live
root (for example mint then burn of keys that already existed), a later entry can take effect
again. `effective[i]` comes from the receipt and event rules in "L1 behaviour". A failing entry
marked effective, or a length mismatch, is an error.

## 8. Crates

| Path | Purpose |
| --- | --- |
| `crates/trie` (`mini-trie`) | Merkle trie and partial-trie witnesses (§3.1). |
| `crates/stf` (`mini-stf`) | Types, tx encoding, state keys and root, signatures, `apply_tx`, `apply_l1_call`. |
| `crates/codec` (`mini-codec`) | EEZ ABI structs, call hash, rolling hash, entry hash, public-input hash, batch calldata for `postAndVerifyBatch`. Knows nothing about the STF. |
| `crates/core` (`mini-core`) | Batch builder: pre-state (full or witness) + inputs + L1 results → entries, roots, public-input hash; witness codec; replay. Shared by node and guest. |
| `crates/node` | Sequencer / composer / prover-or-signer / follower. |
| `web/` | Browser and private signer runtimes for the WASM builds of the node. |
| `guest/` | Zisk guest program wrapping `mini-core`. |
| `contracts/` | Foundry project: vault, test tokens, AMM, deploy + register scripts. |

`mini-trie`, `mini-stf`, `mini-codec` and `mini-core` must build for a `no_std`-style RISC-V zkVM target:
keep dependencies small and pure Rust, no C bindings, no `std::time`, no `rand` at runtime.

## L1 behaviour (codec)

Verified against the real contracts (`crates/codec/vectors/`) and live Chiado data
(`crates/codec/tests/vectors/chiado.json`).

- **Proxy addresses**: `manager` = the EEZ registry *proxy* address
  (`0x3b1d…c239`), and the init-code hash must be read from chain (`PROXY_INIT_CODE_HASH()`),
  never computed from a local compile: it depends on the CrossChainProxy bytecode
  metadata. Chiado value: `0x77efe20d2ac5e0fed4ae28ca7ff316140c26a8effce177da30afccd995a05741`.
- **Proof**: `ECDSAProofSystem.verify` does `ECDSA.recover(publicInputsHash, proof)` over the
  raw 32-byte hash (no EIP-191 prefix); `proof = r ‖ s ‖ v` (65 bytes).
- **Failing `L1Call` entry** (`success = false`, `root_after == root_before`,
  `returnData` = `Error(string)` payload) is accepted at post time. When consumed, EEZ runs and
  verifies it, then reverts the whole proxy call with `returnData`; the queue cursor rolls back
  too, so the entry stays consumable (an identical later call reverts the same way). It leaves
  no logs. The user's L1 contract must `try/catch` if it wants to continue.
- **L2Tx with zero L1 calls** is accepted (rolling hash = seed only).
- **What took effect** (follower): an immediate L2Tx entry `k` of a successful
  `postAndVerifyBatch` tx took effect iff that receipt has no `L2TxSkipped(k, …)`. Immediate
  entries do **not** emit `L2TxExecuted`, and they don't emit `ExecutionConsumed` either; they emit
  `L2ExecutionPerformed(rid, newRoot, …)` + `EntryExecuted(0, rollingHash)`. A deferred entry
  took effect iff a surviving `ExecutionConsumed(proxyEntryHash, rid, queueIndex)` log exists in
  the same block after this post and before the next post for this rollup. `queueIndex`
  is the entry's position among this batch's non-immediate entries. A new post resets
  that queue, even inside the same block. Drop leftover deferred entries at the next
  post or at the end of the block. The next batch's `root_before` must be the live root.

## L1 behaviour (contracts)

Verified with forge tests against the real EEZ contracts locally and on a Chiado fork of the live
devnet registry. Details are in `contracts/README.md`.

- **Vault ABI** (what the L1 calls in §5 return): `release` and `releaseToProxy` return ABI `bool true`.
  `pull` returns ABI `uint256 amount`. These bytes are the `CALL_END` return data the composer must
  fold. `releaseToProxy` creates the destination proxy if it is missing. Only the BRIDGE proxy may call
  any of the three.
- **L1→L2 entry points**: `vault.deposit(token, amount, l2Recipient)` pulls the tokens, then calls
  `BRIDGE.mint(token, l2Recipient, amount)` with source = vault. `vault.withdraw(token, amount, to)`
  calls `BRIDGE.burn(token, msg.sender, amount)` with source = vault, then transfers to `to`. Both
  require the result to decode to `true`. An entry with `success = false` makes the vault call revert
  with the entry's `returnData` (the module's `Error(string)`). Fee-on-transfer tokens are rejected
  (`TransferAmountMismatch`).
- **Reads must be CALLs**: `LEDGER.balanceOf` is delivered as a normal (non-static) deferred entry, so
  L1 callers must not declare it `view`. A STATICCALL is routed to `staticCrossChainCall` and needs a
  `StaticExecutionEntry`, which v1 does not produce. For a read, `root_after == root_before`.
- **`L2TxExecuted` is never emitted for MinEEZ.** It only fires from `executeL2Txs(rid)` (queued
  L2Txs). L2Tx entries at the front of a batch always run inside `postAndVerifyBatch`: leaving one out
  of `immediateEntryCount` reverts `ImmediateCountStrandsLeadingL2Tx`. For an immediate L2Tx, EEZ emits
  `EntryExecuted(0, rollingHash)`, `L2ExecutionPerformed(rid, newRoot, etherBalance)` and one
  `CallResult` per call, then `BatchPosted` at the end. Followers should key on those events.
- **Result mismatch in an immediate L2Tx.** Example: the AMM price moved between simulation and
  posting. The entry's rolling hash diverges and the entry's self-call reverts with
  `RollingHashMismatch()`. EEZ catches it: all of that entry's L1 effects roll back, and it emits
  `L2TxSkipped(entryIndex, 0x<RollingHashMismatch selector>)`. Then:
  - (a) If no leading L2Tx succeeded, the whole post reverts with `AllImmediateL2TxsFailed()`. This is
    always the case when the failing one is the first, because later entries are chained on its root
    and fail with `RootMismatch`. Nothing moves and nothing is verified this block.
  - (b) If an earlier L2Tx succeeded, the post succeeds and the root stops at the last successful
    entry's `root_after`. Every later entry, including the deferred L1Call entries, is pinned to roots
    that will never be live. Those entries are still queued, but consumers get `ExecutionNotFound`.
  - Empty revert data aborts the post with `ImmediateL2TxOutOfGas(i)`.

  The follower derives each immediate flag from the post's skip logs and each deferred
  flag from a matching consumption. It does not infer a prefix from a receipt status.
- **Mismatch in an L1→L2 consumer**: if the user's L1 tx produces different calldata than the composer
  simulated, the proxy call reverts with `ExecutionNotFound()`. This reverts the whole L1 tx, root
  unchanged. With no batch in this block the revert is `ExecutionNotInCurrentBlock(rid)`. Entries are
  usable only in the block they were posted in.
- **Devnet revision.** The earlier comparison matched the implementation at `0x3b1d…c239`
  to eez-core-protocol `bd8e195` modulo metadata. The current local checkout is `f1535a3`.
  Its registry includes an ETH accounting change. At fork block 24,439,566 the two registry
  runtimes still differed. The proxy runtime comparison and all mini flows passed.
- **Proxy init-code hash**: the live `PROXY_INIT_CODE_HASH` is
  `0x77efe20d2ac5e0fed4ae28ca7ff316140c26a8effce177da30afccd995a05741`. A local compile gives a
  different hash (embedded metadata only; the code is identical). mini-codec must take it from the
  chain or deployments.json, never from a local build.
- **Deployment** is two-phase (no address prediction): `DeployApp` writes the vault address, the Rust
  tool computes the genesis root, then `RegisterAndInit` registers and initialises. In
  deployments.json, `registrationBlock` is a lower bound (the simulation block).

## Node

`crates/node` (`mini-node`, one binary). The e2e on a Chiado Anvil fork is `e2e/run.sh`.

- **Hashes.** An L2 tx hash is `keccak256(Tx encoding)`. An L1 tx hash is
  `keccak256(raw EIP-2718 bytes)`.
- **Input order.** Within a batch, L2 txs come in arrival order, then L1 user txs in arrival
  order. Each discovered L1→L2 call becomes one `L1Call` input, in execution order.
- **Proxy calls from L1.** An L1→L2 call is any CALL, at any depth of a user's L1 tx, whose target
  is the BRIDGE or LEDGER proxy. `source` is that frame's `msg.sender`. STATICCALL, DELEGATECALL,
  CALLCODE, or value sent to a module proxy rejects the tx.
- **User txs.** Only legacy, EIP-2930 and EIP-1559 user txs are accepted. An L1 tx sent to the front
  that makes no L2 call is forwarded to L1 unchanged.
- **Simulation.** L2→L1 calls run as revm "system calls" from `proxy(source)`, so there are no
  nonce, balance or EIP-3607 checks. They run on the head's state plus the batch's earlier calls,
  with spec `OSAKA` and base fee 0. The final check (real post, then user txs, fresh fork) is
  authoritative. On failure:
  - `L2TxSkipped(k)` drops L2 tx `k`.
  - A user-tx revert rejects that tx.
  - A post revert counts as a failed attempt for every item, except `AllImmediateL2TxsFailed`
    (= L2 tx 0 failed) and `ImmediateL2TxOutOfGas(k)`, which drop L2 tx 0 / k like `L2TxSkipped`.
  - An L1 RPC error during simulation is retried later and is not an attempt.
  - Batches carry at most 128 KiB of L2 txs (+ results); the rest waits for the next batch.
- **Retry rule.** A batch is never final on submission. A missing user transaction, skipped
  L2 transaction or reverted post gets one fresh attempt. A mined but reverted L1 user tx
  has spent its nonce and is dropped. A successful outer tx may have caught a failed module
  call. A receipt's `calls[].success` and `returnData` describe the simulation. The node records
  `consumer` from the matched event and `consumed` only when that hash is the user's tx hash.
  Only L1 effects determine the new state. L2 txs with a future nonce stay pending.
- **Submission.** A batch with only L2 txs is a plain tx from the poster. A batch with L1 txs
  is ordered `[post, user txs…]`. The final check reserves the gas used by the post and
  each preceding user, and checks whether the following signed gas limit fits the remaining
  block capacity. Rebuild a shorter prefix if necessary. Excess users stay queued without
  spending an attempt. A user that cannot fit after its own post is rejected.
  - Relay mode caps bundles at three user transactions. `eth_sendBundle` targets the L1 height
    read immediately before sending plus two. `revertingTxHashes` lists only user hashes.
    The post must succeed. Users may revert independently. There is no timestamp pin.
  - Anvil: automine off, send, `evm_mine`, automine on (requires `--order fifo`). Anvil has no
    block time: with a batch in flight and no new block for 10 s, the node sets automine on and
    mines up to the batch's deadline, so a failed submission call never wedges it.
- **Startup.** Check the configured chain, registry, proxy hash, manager, vault, genesis
  commitment, proof system, threshold, vkey and signer against L1 and the deployment file.
  A follower needs no private keys. The L1 front forwards selected read-only queries.
- **State and RPC.** The node keeps the full trie in memory (no non-consensus index).
  `mini_getBalance` / `mini_getNonce` read their keys; `mini_getSupply(token)` reads the consensus
  supply key (§3), which the e2e compares with the vault's L1 balance and with the sum of the known
  holders' balances.
- **Witness.** The composer builds each batch on a copy of the follower's state with the recorder
  on, takes `post_state.touched` as the key set, and sends `full.witness(keys)` (§7.3) to the
  prover; the ECDSA attester re-runs `mini_core::prove` on it before signing.
- **Publication and reorgs.** Stage the full sync before publishing state, height, outcomes
  and receipts. Process batches in block and log order. Check each gateway's emitted
  settled root against that batch's replay, then the registry root against the final
  replayed state of each affected block and range. After a transient error
  retry from the previous published state and skip composing that tick. A shorter chain
  or changed tip hash triggers a full replay. Mark orphaned inclusions `reorged` and allow
  identical bytes to be submitted again. Normal duplicate sends remain idempotent.
- **Fatal derivation errors.** Derivation stops for entries that differ from
  `execute_batch(callData)`, replay failure, a root different from `EEZ.rollups(rid).root`,
  unmatched consumptions or an unsupported posting path.
  Supported posts come from direct calls to EEZ and the configured `MiniGateway`,
  `MiniPayments`, `MiniAccounts`, `MiniFunctions` and historical `MiniBuilder` contracts. The caller bound in the public inputs is the direct sender
  or the particular contract that made the post. Transient RPC errors are retried.
- **Verified by the e2e.** The `ExecutionConsumed.entryQueueIndex` = position-among-this-batch's-deferred-entries
  rule from "L1 behaviour (codec)" was confirmed against the live registry code on the fork: 4
  deferred entries in one batch, all matched, and the root agreed.

## Browser wallet path

The browser uses the same STF, domain, witness and public inputs as the native node.
Builder starts on Chiado with Solidity or on MinEEZ with a signed, fixed sequence
of native L2 operations. The WebAssembly client and test attester also retain
earlier intents for existing clients, tooling and the on-chain history.

| Action | Authorized operation | EEZ entries |
| --- | --- | --- |
| Deposit | Mint test A into the vault and credit the L2 account | 1 deferred |
| Fund | Credit the L1 contract derived by `demoFor(wallet)` | 1 deferred |
| Swap | ML-DSA-44 signed round trip for the L2 account | 1 immediate, 5 L1 calls |
| Demo | Contract reads, burns, swaps, deposits and reads again | 4 deferred |
| Transfer | ML-DSA-44 signed `Transfer` to an L2 recipient, including a wallet proxy | 1 immediate, 0 L1 calls |
| Pay | The Chiado wallet's proxy calls `LEDGER.transfer` | 1 deferred |
| Top up | The same proxy reads three balances, sends two payments and checks the balances | 8 deferred |
| Release | The browser key burns L2 units and receives ERC-20s through its own EEZ proxy on L1 | 1 immediate, 1 L1 call |
| Withdraw | The browser key burns L2 units and sends ERC-20s to the connected L1 wallet | 1 immediate, 1 L1 call |
| Return | The same key approves the vault and returns ERC-20s from that proxy to L2 | 1 immediate, 2 L1 calls |
| Persistent | The factory deploys a new function for the wallet’s reusable account, then executes its ordered calls | 1–8 deferred |
| Solidity (legacy) | One new account and function for each run, with a per-run budget | 1–8 deferred |

The native review shows the nonce, ordered operations and signing digest before
signing. The client reconstructs the body and checks the digest again when building.
The signed input enters the witness before the wallet requests gas approval.
Declining to post cannot revoke that L2 authorization. The key stays in the browser.

The private signer takes the chain, rollup, registry, verification key, vault and
allowed posters from its deployment. The API reads the current root and, for swaps,
the exact AMM quote at a pinned L1 block. The isolated signer has no network access.
It reconstructs the allowed inputs and checks the partial witness,
including account authority, nonce, calldata and expected results, before signing.
The browser independently checks the returned digest and recovers the signer. It asks
the wallet to simulate the complete gateway transaction before requesting a gas payment.

`MiniGateway` handles deposits, immediate transfers, moves between layers and both swap paths.
`MiniPayments` handles pay and top-up. `MiniAccounts` handles compiled Solidity and `MiniFunctions` remains available for single-use accounts.
The posters check the envelope, post with `bindMsgSenderInPublicInput = true`
and execute all required consumers in the same wallet transaction. The per-wallet L1
swap demo uses CREATE2 and is deployed on its first swap. Each poster checks the final
registry root and emits `BrowserBatch(wallet, post, settledRoot)` with the inner EEZ
calldata. A revert rolls back the post, token transfers and consumer effects together.
The wallet still pays gas for a mined revert.

The native follower associates that event with the EEZ receipt, checks settlement logs
and replays the inner post. The browser scans the configured posters. For each deferred
entry it requires an `ExecutionConsumed` event from EEZ for the same block, transaction,
rollup, call hash and queue position, in order before `BrowserBatch`. It checks the
resulting root against the registry before building. If another poster
changes the root, browser replay stops. The gateway path does not require an external
L1 bundle relay. The separate native relay supports partial settlement and retry.

### Explorer evidence

The explorer numbers recognized posts in replay order and links each batch to the
outer L1 transaction. For every decoded token operation the node reads the relevant
balances from the pre-state and the settled state. A read-only batch has an entry
and receipt even when the state root is unchanged. The UI distinguishes native L2
transaction hashes from prepared cross-chain call hashes.

`GET /api/receipt?tx=<hash>` exposes a successful Chiado transaction only if its
receipt contains a `BrowserBatch` from a configured poster. The server checks its
position in the canonical block. The browser matches the replayed post, gateway
data hash, the EEZ shared public input and the intermediate roots against those
logs. For each deferred entry it requires the corresponding `ExecutionConsumed`.
It checks the factory event, token movements and balance return logs against
the decoded execution plan for Solidity and historical fixed-plan runs. The
transaction view uses the L1 RPC for metadata and event availability. It does
not independently prove consensus or receipt inclusion.

### Solidity functions on Chiado

The [editor](docs/BUILDER.md) compiles one Solidity free function in the browser.
The wrapper invokes it once. The browser executes the runtime against a copy of the
replayed state using revm and the L2 batch builder to discover the actual calls.
Solidity branches can depend on L2 return values. Discovery has a local gas bound.
The wallet also runs the complete factory call through `eth_call` before approval.

The current `MiniAccounts` factory uses `accountFor(msg.sender)`. The CREATE2 salt
is the calling wallet left-padded to 32 bytes and the init code is fixed. The
resulting `MiniAccount` address is also its L2 ledger identity. A native transfer
can credit it before its first deployment. Only that wallet can select it in the
factory. No additional key, state migration or change to the STF is needed.

For each run, the selected account creates a function with CREATE2 using the
fresh 32-byte run nonce as salt. The creation code hash determines the rest
of the address. The factory posts the attested batch and calls the account
with the deployed program and exact typed steps. The account hashes each
step into transient storage and checks the caller, position, method, token,
recipient and amount before every helper action. The program has no authority
during construction or after returning. No delegate call is used. Missing,
extra or different required steps cause a revert. All minted L1 tokens must
be deposited in the same run. L2 balances may remain for another function
or be spent without a new deposit, subject to the actual ledger checks.
A withdrawal always pays the calling wallet.

The wallet signs the full factory transaction, including creation code and
steps. The attestation binds the rollup inputs, results and factory. For a stable
account, two different Solidity programs can make the same L2 calls. Their
execution witnesses alone cannot distinguish the source code. The receipt,
creation and runtime hashes, deployed code and source checks serve that purpose.

The historical `MiniFunctions` factory derives a new `MiniFunctionAccount` via CREATE2. Its salt is
`keccak256(abi.encode(wallet, nonce, keccak256(creation)))`. The account creates
the program with nonce 1. Its public address is the caller of the L2 ledger and
the value of `msg.sender` in the program. The factory posts the attested batch,
then asks the account to call the program. No delegate call is involved.
The account accepts calls only from that program while it runs, in the agreed order.
The editor permits up to eight executed calls including faucet mints. Each deposit
or withdrawal consumes one bridge entry sourced by the vault. Each balance read or
transfer consumes one ledger entry sourced by the account. The faucet itself
is L1-only. The account tracks fresh L1 and L2 budgets per token and requires
both budgets to end at zero.

The signer checks typed calls and their corresponding state transition. The signed
digest binds the EEZ inputs and poster. It does not certify arbitrary source code.
The public factory accepts caller-supplied creation code outside the editor too.
`FunctionExecuted` records the wallet, program, nonce, account, code hashes and calls.
The browser and native history reconstruct the account and program addresses and
compare the encoded L2 inputs with the posted calldata. The browser checks the
reviewed hashes and reads the actual runtime from the wallet RPC. Sourcify source
verification happens after settlement. Old `MiniBuilder` events remain replayable.

### Wallet proxy payments

Older balances remain in the original wallet proxy. Its immutable router
cannot delegate to a Solidity function. The optional move is a single
`MiniPayments.pay` from the old proxy to the same owner's `MiniAccount`,
one token per transaction. The new wallet destination resolves to
`MiniAccounts.accountFor(wallet)`. Both remain ordinary L2 addresses. A
payment preserves supply and requires no withdrawal or redeposit.

The wallet controls the L2 address `MiniPayments.accountFor(wallet)`. Its CREATE2
deployer is `MiniPayments`, its salt is the wallet left-padded to 32 bytes and its
init code hash commits to `MiniWallet` with the EEZ ledger proxy as constructor argument.
This address is distinct from the original swap demo and from an L2 user's L1 EEZ
representation. A normal L2 `Transfer` can credit it before deployment. The router
selects `accountFor(msg.sender)` on every spend and deploys the account if necessary.
Only the router can instruct the account to call the ledger. EEZ uses that account
as the source in the deferred call hash. No additional key or L2 operation is required.

For `topUpPair(token, first, second, target, maxSpend)` the proxy reads its balance
and then each recipient's balance. The recipients must differ and both balances must
be below `target`. Solidity computes the shortfalls from the returned values and
checks their sum against its balance and `maxSpend`. The browser sets the cap to
that exact sum. After two `transfer` calls, the proxy reads each recipient and then
itself. It requires both balances to equal `target` and its own debit to equal the sum.
Any mismatch reverts the entire Chiado transaction. Only the two writes change the
L2 root. No vault, token or pool contract participates in either payment.

The [finalized Chiado example](web/README.md#finalized-chiado-example) shows all
eight calls and their results. The ECDSA test attester remains trusted for execution.
