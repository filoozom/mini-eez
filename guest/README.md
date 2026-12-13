# eez-mini Zisk guest

The Zisk zkVM guest re-executes an eez-mini batch. It reads one witness
(`mini_core` witness v2, SPEC §7.3: domain, vkey, poster, vault, a partial Merkle trie holding only
the paths the batch touches, and the batch callData) and calls `mini_core::prove`. It then commits the 32-byte EEZ `publicInputsHash` as the public output.
The emulator has reproduced the signed public inputs. The deployed demo checks ECDSA
signatures. Generating a proof and integrating an EEZ verifier remain separate work.
If the witness is invalid (including a witness that lacks a needed trie path,
`MissingWitness`), the guest panics. A panicking run halts with an error, Zisk refuses
to prove it, and no output is committed.

```
guest/
  Cargo.toml          standalone workspace (program + host share one Cargo.lock) + [patch]es
  program/            the guest (eez-mini-guest), ~10 lines
  host/               eez-mini-inputgen: native witness generator + reference digests
  patches/sha3-0.10.9-zisk/   sha3 0.10.9 + Zisk keccakf precompile (see PATCH-NOTES.md)
  inputs/             generated *.bin (Zisk input frames) + expected.txt
  scripts/build.sh    reproducible guest build (path remapping)
  scripts/run-emu.sh  emulate every input and compare with expected.txt
```

The guest workspace is not a member of the root workspace. It depends on `../crates/core` by path.

## Precompiles (keccak / SHAKE)

| Hash user | Crate | How it reaches the Zisk `keccakf` precompile |
| --- | --- | --- |
| mini-stf `keccak256`, state keys and root, signing hash; mini-trie node hashes | `sha3 0.10.9` | `[patch]` → `patches/sha3-0.10.9-zisk` (`cargo tree -i sha3@0.10.9`: fips204, mini-stf, mini-trie) |
| fips204 (ML-DSA-44 SHAKE128/256) | `sha3 0.10.9` | same |
| mini-codec / alloy-primitives `keccak256` | `tiny-keccak 2.0.2` | `program/Cargo.toml` turns on the alloy-primitives `tiny-keccak` feature (features unify). The `[patch]` then points to `zisk-patch-tiny-keccak` tag `patch-2.0.2-zisk-0.16.0+` |

Why we keep a local sha3 copy: Zisk only publishes `patch-sha3-0.10.8-zisk-0.16.0+`, but
`fips204 0.5` requires `sha3 >= 0.10.9` with the `zeroize` feature, so the 0.10.8 patch can never
apply. The local copy is upstream 0.10.9 plus the same three-line Zisk hook. It adds one
safety fix: on Zisk, non-24-round permutations (TurboSHAKE) fall back to software. Off Zisk
the patches do nothing, so the native host builds with them in place.

alloy's default backend (`sha3 0.11`) has no Zisk patch. It is still compiled in, but it is
not used once `tiny-keccak` is selected.

## Build, generate, emulate

Prerequisites: Rust (`~/.cargo/bin`) and the Zisk toolchain v1.4.0-alpha (`~/.zisk/bin`,
`rustup` toolchain `zisk`).

```sh
cd guest
# 1. inputs + expected digests (native mini_core::prove)
cargo run --release -p eez-mini-inputgen -- inputs
# 2. guest ELF (prints its sha256)
scripts/build.sh            # = cargo-zisk build --release -p eez-mini-guest, with path remapping
# 3. emulate every input; exit code != 0 on any mismatch
scripts/run-emu.sh          # ziskemu -e <elf> -i inputs/<x>.bin -X -c per input
```

ELF: `target/elf/riscv64ima-zisk-zkvm-elf/release/eez-mini-guest`.
Input file format: `u64 LE length ‖ witness ‖ zero padding to a multiple of 8`.
`ziskemu -c` prints the output as eight u32 words. Each word is 4 digest bytes read as a
little-endian u32. `expected.txt` lists both forms.

### Replaying signed batches

Run `WITH_ZISK=1 tools/verify.sh` from the repository root to verify both the benchmark
fixtures and the 11 EEZ posts from the offline scenario. See [the witness export
instructions](../README.md#reproduce-a-batch-in-the-zisk-emulator) to retain the files.
The benchmark generator supplies synthetic L1 results, including a fixed 95.3% output from
`swap(address,address,uint256)`. The signed posts use the deployed pool’s `swapExactIn`
and actual revm execution results. Their witnesses and execution costs differ.

The Anvil test also exports signed inputs. After running `e2e/run.sh` from the repository root,
run `guest/scripts/run-emu.sh "" "$PWD/e2e/.work/batches"`. This checks the successful
posts collected just before the reorg test. A reverted post has no corresponding successful
EEZ batch event. Consult the failed transaction receipt for that attempt.

### Inputs

| name | content |
| --- | --- |
| `a-empty` | empty batch (`n = 0`) |
| `b-demo` | one ML-DSA-44 tx: SPEC demo (BridgeOut→approve→swap→approve→BridgeIn), 5 L1 calls with vault/AMM results |
| `c-mixed` | 3 L2 txs (transfer, BridgeOut to an L1 address, demo) + 4 L1 calls (vault mint, unauthorized mint = failing entry, LEDGER.transfer, LEDGER.balanceOf) |
| `d-tampered` | `b-demo` with one signature bit flipped; it must be rejected |
| `s-xfer{1,2,4}` | N single-transfer txs from N signers (marginal cost per L2 tx) |
| `s-l1call{1,4,16}` | M LEDGER.transfer L1 calls (marginal cost per L1 call) |
| `e-insufficient` | `b-demo` with one needed trie path left out of the witness; it must be rejected (`MissingWitness`) |
| `s-demo-state{1k,100k,1m}` | `b-demo` on a pre-state with 10^3 / 10^5 / 10^6 extra keys (filler balances of another token) |
| `s-l1call16-state{1k,100k,1m}` | `s-l1call16` on the same big pre-states |

Every witness is the minimal one the node sends: the pre-state trie reduced to the keys the batch
touched (recorded while building it). The big tries are built natively by the host (10^6 keys in
≈ 3 s); only the witness goes to the guest.

Addresses, rollup id (5), registry and vkey are those in `contracts/deployments/anvil-fork.json`
(chain id 10200); the poster is Anvil key #1 (the e2e poster).

## Program identity (what an on-chain adapter must pin)

- The proof commits to a **program VK**: the Merkle root of the ROM custom commit built from the
  ELF bytes. It is 4 Goldilocks u64 limbs (`zisk_rom_setup::rom_merkle_setup` /
  `rom_merkle_setup_verkey`). `cargo-zisk setup` computes it and caches it as
  `~/.zisk/cache/<blake3(elf)>_<PILOUT_HASH>_<rom rows>_<hash family>_<blowup>_<arity>.verkey.bin`
  (4 × u64 LE). The Solidity verifier takes it as `bytes32 programVK` = the 4 limbs big-endian.
  It depends on the ELF bytes **and** the Zisk release/hash family (pilout, ROM size, poseidon2
  vs blake3). Pin it per Zisk release.
- The verifier also needs `rootCVadcopFinal`, the recursion key of the Zisk release.
  `export-solidity-calldata` reads both out of the proof "for test fixtures only". A
  production adapter must hold both as constants.
- `publicValues`: Zisk's 64 public u64s in the "solidity public bytes" layout. Our 32-byte
  digest is outputs 0..7. The exact byte layout lives in proofman's `solidity_public_bytes`
  (not in the local checkout). Take it from a real exported fixture before writing the adapter.
- Reproducibility. There were two sources of machine dependence, both fixed:
  1. Panic locations embed absolute source paths (`$CARGO_HOME`, the checkout dir), and those
     land in the loaded data, so they change the ROM and the VK. `scripts/build.sh` remaps them
     to `/cargo` and `/eez-mini`.
  2. Symbol names carry crate hashes that depend on the absolute path of the out-of-workspace
     path deps (`../crates/*`). Only the symbol table changes, not the loaded segments, but the
     ELF's blake3 (Zisk's cache key) still differs. `strip = "symbols"` in `[profile.release]`
     removes this (Zisk supports stripped ELFs).

  With the same `Cargo.lock`, zisk toolchain (cargo-zisk 1.4.0-alpha, rustc +zisk 1.99.0-dev) and
  `scripts/build.sh`, the ELF is byte-identical across checkout locations (checked on the previous
  ELF in two directories; not re-checked for the current one). Current ELF (Merkle state, witness
  v2) sha256 `324c388d120acf64f2effe8d7a276572d13490a0c20ad65ac50d5a8866000024`. A different `$CARGO_HOME`
  is covered by the same remap, but that case was not tested. Changes to guest code,
  linked dependencies, build flags or toolchain can change the ELF and therefore the VK.
  The node and viewer run outside this guest.

## Emulator results (ziskemu, cost version 1; BASE cost 285,212,672 is fixed per proof)

Accelerated build (patched sha3 + alloy on patched tiny-keccak). Every digest matched the native
`prove`; `d-tampered` (bad signature) and `e-insufficient` (missing trie path) were rejected with
no output. "Old" = the previous whole-state-hash design (same build setup).

| input | steps | variable cost | old variable cost | witness bytes (trie part) |
| --- | ---: | ---: | ---: | ---: |
| a-empty | 6,242 | 0.95M | 1.05M | 155 (33) |
| b-demo (1 L2 tx, 5 L1 calls) | 756,039 | 106.7M | 104.9M | 4,720 (268) |
| c-mixed (3 txs + 4 L1 calls) | 2,213,972 | 312.7M | 308.2M | 12,960 (268) |
| d-tampered (rejected) | 668,520 | 93.0M | 92.3M | 4,720 |
| e-insufficient (rejected) | 671,103 | 93.8M | – | 4,688 (236) |
| s-xfer1 / 2 / 4 | 709,805 / 1,410,005 / 2,809,996 | 99.8M / 198.3M / 395.3M | 98.2M / 195.5M / 390.3M | 4,189 / 8,116 / 15,874 |
| s-l1call1 / 4 / 16 | 27,311 / 73,290 / 276,153 | 4.17M / 11.53M / 44.38M | 2.96M / 8.81M / 36.08M | 507 / 974 / 2,746 |

State-size scaling (extra keys in the pre-state; the old design re-hashed the whole state per input):

| extra keys | demo tx: variable cost | witness (trie) | 16 L1 calls: variable cost | witness (trie) |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 106.7M | 4,720 (268) | 44.4M | 2,746 (304) |
| 10^3 | 116.0M (old: 234.9M) | 6,162 (1,710) | 75.3M | 6,511 (4,069) |
| 10^5 | 122.9M | 7,234 (2,782) | 109.1M | 10,532 (8,090) |
| 10^6 | 127.2M | 7,912 (3,460) | 127.7M | 12,614 (10,172) |

Marginal variable cost (accelerated):

| | new | old |
| --- | ---: | ---: |
| per L2 tx (1 transfer, ML-DSA-44 verify), xfer4−xfer1 / 3 | 98.5M (700k steps) | 97.4M (694k steps) |
| ML-DSA-44 verify + tx decode (d-tampered − a-empty) | ≈ 92.1M | ≈ 91.3M |
| per L1-call input, near-empty state (l1call16−l1call4) / 12 | 2.74M | 2.27M |
| per L1-call input at 10^3 / 10^5 / 10^6 keys ((l1call16-stateN − a-empty) / 16) | 4.65M / 6.76M / 7.92M | O(state): ≈ 130M per input at 10^3 |

In these measurements, paths in the hashed key space grew roughly logarithmically
(about 18–21 branch levels at 10^5–10^6 keys). Execution hashes the supplied paths once
and rehashes the affected branches on updates. Exact path lengths depend on the keys.
An L2 tx is
still dominated by ML-DSA-44 verification (≈ 92M of ≈ 98.5M for a transfer, ≈ 94%; ≈ 73% of the
demo tx at 10^6 keys). L1-call inputs carry no signature, so for them the trie (path hashing and
the witness) is now the dominant cost, growing logarithmically with the state. Small, near-empty
states pay a little more than before (≈ +0.5M per L1 call, +1–2M per L2 tx: separate key hashing
and trie root work replace one hash over a tiny state), and witnesses are ≈ 0.1–0.2 KB larger there (b-demo: 4,720 vs 4,557 bytes);
at 10^3 extra keys the new design was cheaper, and witnesses grew with the touched paths
(the old witness carried all of it: ≈ 72 bytes per balance, ≈ 72 MB at 10^6 keys).

## Proving (NOT run here: needs the proving key and a big machine)

These commands have **not** been run for this guest. They need the ~19 GB proving key
(plus the SNARK key for `--pilfflonk`) and a machine sized per the Zisk docs for your release.
Option names are from `cargo-zisk 1.4.0-alpha --help`. Use the ELF from `scripts/build.sh`:
the program VK is bound to its exact bytes.

```sh
cd guest
ELF=target/elf/riscv64ima-zisk-zkvm-elf/release/eez-mini-guest
# one-time per ELF: ROM setup -> program VK (cached in ~/.zisk/cache)
cargo-zisk setup -e $ELF                      # [-k ~/.zisk/provingKey]
# STARK (VADCOP) proof, verified after generation
cargo-zisk prove -e $ELF -i inputs/b-demo.bin -o proofs/b-demo.proof -y
# optional: final SNARK for on-chain use, directly or by wrapping the STARK
cargo-zisk prove -e $ELF -i inputs/b-demo.bin --pilfflonk -o proofs/b-demo.snark -y   # needs the SNARK proving key (-w)
cargo-zisk wrap -p proofs/b-demo.proof --pilfflonk -o proofs/b-demo.snark             # alternative
cargo-zisk verify -p proofs/b-demo.snark
# calldata for ZiskVerifier.verifySnarkProof(programVK, rootCVadcopFinal, publicValues, proofBytes)
cargo-zisk-dev export-solidity-calldata -p proofs/b-demo.snark -o proofs/b-demo.calldata.json
```

The Solidity verifiers are in the Zisk repo under `zisk-contracts/<poseidon2|blake3|...>/`.
