# MinEEZ implementation review

**Updated 14 December 2026 · [Rollup 5 registered on Chiado](https://gnosis-chiado.blockscout.com/tx/0x694c307fe6ce76da2e50c92b7dcc265fb8ec3a878e26a43edf00349302a05a0a) · [Run the website locally](DOCKER_HANDOFF.md)**

## Live Chiado verification

The [new account factory](https://repo.sourcify.dev/10200/0xC6A0d5FC10C71B2b46fb5961893f46bF093a7cb0) lets one wallet use the same L2 address across runs. Each run gives a new Solidity contract permission to execute its exact sequence of calls. See [why the account changed](BUILDER.md#why-reuse-an-account) and [what an ML-DSA account can do](NATIVE.md). The older payment router remains available and an owner may move a balance to the new account.

### Reusable accounts and signed L2 functions

Through [block 24,468,252](https://gnosis-chiado.blockscout.com/block/24468252), rollup 5 processed **28 batches and 69 L2 entries**. Native replay and the WebAssembly client agreed on the final root. The vault matched supply at 110 A and 0 B. The Zisk emulator reproduced all 28 public-input digests. The live verifier still relies on the registered ECDSA attester.

The [acceptance check](../web/check-accounts.mjs) verifies [twelve finalized runs](chiado-accounts.json) with 193 L1 logs. Seven separately deployed, source-verified Solidity functions used [one account](https://repo.sourcify.dev/10200/0x3ab124272F2a839ceAFcE078b11130Ea97569FFb). [Keep](https://gnosis-chiado.blockscout.com/tx/0xdcc36a8d7dc94d50649b28f04ae4a9a1f8ca8ede307ee3628152acde9d0689b6) left 1 A on L2. [Spend](https://gnosis-chiado.blockscout.com/tx/0xfe5fd87f0e941cd99fc1cdb7c094c83ba8b66fa7d8843f7e6d508b9cdb80b49e) paid half to the browser and [Withdraw](https://gnosis-chiado.blockscout.com/tx/0x940ba2dac6ffc8ae25a5ce599da7d4ceb6e38ae1825dcac6c09ca6cbd522b3dd) released the other half to the wallet. The original payment proxy kept its 4 A. The browser only offers a move when the old address has funds.

A fresh ML-DSA key authorized five transactions with consecutive nonces. The [exchange](https://gnosis-chiado.blockscout.com/tx/0x55739b36c33b20174f4f43b7d7987fbacd3177ab28187743b7056a7ccafc1cbf) used the pool’s return value to deposit 0.498497514989887775 B. [Withdrawal](https://gnosis-chiado.blockscout.com/tx/0x9087a3390830f7726478a4b573d695a6602ccdbc07e605b5ac4e27275f8d8a1f) released that exact amount to the wallet. An ordinary [L2 transfer](https://gnosis-chiado.blockscout.com/tx/0x2b4c6e12da72a3b567d8e3dd8dc3d9fc2d912212e5e75ac56d8eb5727fd9c900) left the reusable account with 3 A. The twelve wallet transactions cost 0.000000008300873197 test xDAI in total. Run `node web/check-accounts.mjs --sourcify` to reproduce these checks without a key.

The original followers rejected a second batch in a block. The current [native follower](../crates/node/src/follower.rs) and [browser](../crates/node/src/live.rs) replay by block and log index. They compare the registry with the last result in the block. The [local integration test](../web/test-network.mjs) covers three separate posts in one block, then two programs in one smart-wallet transaction. These ordering tests use Anvil. The public examples each use one transaction per batch.

### Original five Solidity examples

The [earlier Solidity examples](chiado-examples.json) each have a finalized transaction. The
[Explorer](explorer.png) combines L1 events with independently replayed L2 entries.
One Chiado transaction deploys each function and its single-use account, posts one
batch to EEZ and executes the calls. A read can advance the batch count without
changing the root. The [balance check](function-receipt.png) demonstrates this.

Through [block 24,466,767](https://gnosis-chiado.blockscout.com/block/24466767),
the native and browser implementations agreed on the balances, supply and roots
of **16 batches with 41 L2 entries**. We checked the corresponding receipts
containing 254 L1 logs. The Zisk emulator reproduced all 16 public-input digests.
Chiado still trusts the registered ECDSA attester for execution correctness.
The [verification script](../web/check-examples.mjs) checks the five examples
and both spending paths with `node web/check-examples.mjs --sourcify`. To repeat
the emulator check, [export the live witnesses](../README.md#reproduce-a-batch-in-the-zisk-emulator).

## Offline replay from 12 December

[Open the recorded replay](demo.html) · [Inspect the JSON](demo.json) · [Run it yourself](../README.md) · [Read the wire format](../SPEC.md)

The offline demo starts with an empty rollup, executes the Rust node against
deployed EEZ bytecode, then derives the same final state from the local L1 record with a fresh follower.
In the recorded run, **16 of 21 entries took effect across 11 successful posts**. The five
exceptions show why a proposal, a successful L1 transaction and a settled L2 effect must be
distinguished. One queued deposit had no consumer. Four calls belonged to a transaction that
reverted. A separate reverted post never emitted a successful batch event.

This is a demo with a trusted operator. It has no production custody, economic or availability
guarantees. At the start of the review, rollup 5 existed only in a local fork fixture.
The subsequent deployment registered it on the public registry at block 24,440,290.
The public and fork deployments have different vaults and genesis roots. Use the
[Chiado manifest](../contracts/deployments/chiado.json) for live reads.

## Earlier payment router demo

**14 December 2026 update.** The [payment router](../contracts/src/MiniPayments.sol)
was deployed at block 24,457,471. An ordinary browser-signed transfer credited
a wallet proxy before deployment. The owner spent from the proxy, then used it
to [top up two accounts in one Chiado transaction](https://gnosis-chiado.blockscout.com/tx/0x53d3224d8c6dc0419a2d6dc456c3c1ab274b2aa9618b19ef013550bd0ff0eb6e).
Three reads, two writes and three more reads matched eight EEZ consumption events.
This moved existing L2 balances only. The deposit was the sole increase in supply.

The [four finalized test actions](../web/README.md#finalized-chiado-example)
used fresh browser accounts and one newly issued test A. The native follower and
browser agreed on the six batches through block 24,457,533. The Zisk emulator
reproduced their digests. The live chain used the registered ECDSA attester.
Run `node web/check-payments.mjs` to check each receipt, call, cap and balance.
The dApp and native follower must both read the original gateway and the payment
router. A client that misses the latter cannot reconstruct the settled root.

The [website](../web/README.md) runs the Rust builder in a Web Worker. The API reads
one pinned view of L1. The attester verifies a small set of test-token actions against it.
The browser checks the signature and simulates the final gateway call. A connected
wallet signs one transaction and pays test gas. The gateway makes the EEZ post and
any required follow-up calls in that transaction. The native sequencer's independent
bundle relay is still experimental. The browser does not depend on it.

The ECDSA signature binds the gateway as the EEZ caller. The outer wallet can pay for
an authorized L2 swap without owning that L2 key. The L1-driven swap spends the balance
of a contract derived separately for each wallet. A receipt from this gateway must
show full settlement. The partial-settlement examples below use the original sequencer.

## Design decisions

This review compares the original design with the implementation and test results
from December 10–12. Those changes predate the first public commit.

| Design decision | Implementation |
| --- | --- |
| Keep the L2 small, custom and deterministic. Reuse 20-byte addresses. | The Rust STF implements four operations. Solidity runs on L1. The node uses revm for L1 simulation only. |
| Support several synchronous top-level calls with return values in both directions. | One immediate L2 entry can make five L1 calls. One L1 transaction can consume four deferred module entries. Nested cross-chain calls, static entries, native value and blobs are out of scope. |
| Remove the second L2 signature scheme. | The transaction encoding has one ML-DSA-44 key and signature. The Ethereum poster and temporary ECDSA proof signer serve different roles. The whole system cannot be described as post-quantum. |
| Use a demo AMM and the Chiado devnet registry. | Rollup 5 uses the existing registry. The app has two faucet tokens, a vault, a constant-product pool and L1 demo accounts. Offline runs deploy the sibling registry locally. |
| Try real proofs, then use a signing prover while proving remains impractical. | The guest builds and executes. The on-chain proof system accepts an ECDSA signature. Earlier setup attempts and emulator measurements do not establish proof latency. |
| Replace whole-state hashing and patch SHA-3 for Zisk. | A binary Patricia trie supplies partial witnesses. The guest uses a local SHA-3 0.10.9 patch and a pinned tiny-keccak patch. The emulator results reproduce. |
| Resolve the relay issues before trying the builder. | The relay now limits bundles to three users, permits only users to revert, refreshes the target at send time and checks gas against the block. Three is a conservative configuration choice. Live acceptance is unverified. |

The December 12 answer was accurate about the distinction between the local fork and a
live run. Its statement that only live deployment remained was too broad. It also left the
real proof adapter, reorg receipt behavior and relay integration unfinished.

Two results need context.

- **The proving estimates were guesses.** Setup ran into local storage and memory limits.
  The proposed CPU and GPU timings were never measured. The later decision to use an ECDSA
  signer defines the scope of this implementation. The emulator checks deterministic
  execution without producing a proof.
- **The long test failure did have a cause.** The December 10 run lost a send before it
  reached Anvil. Its idle local chain could never reach the retry deadline. The fix advances
  blocks in Anvil mode only. A new run exercised all three stalled-block scenarios and
  recovered in 13–14 seconds. A real network still needs a working RPC and a responsive builder.

## Follow one transaction

The following numbers come from [the offline replay](demo.html). The fixture uses chain ID
10200, a freshly deployed local registry and rollup ID 1. Its heights are synthetic. Token
amounts below use 18 decimal places.

1. **Deposit, block 7.** The L1 user calls the vault. The sequencer first simulates this call,
   intercepts the BRIDGE proxy call and computes the L2 mint. It posts the proposed answer.
   The user's actual L1 transaction then transfers 500 A into escrow and consumes the mint
   in that same block. The L2 account now owns 500 A.
2. **L2 round trip, block 8.** One signed transaction spends 100 A. Its five calls release A
   to the user's proxy, approve the pool, swap, approve the vault and pull the received B.
   Operation 4 reads word 0 of operation 2. That connects the actual swap output to the
   bridge credit. The account ends with 400 A and 99.600698103990321649 B. All five L1 calls
   belong to one immediate entry.
3. **L1 round trip, blocks 10 and 12.** The owner funds the demo contract with 300 A on L2.
   Its next L1 transaction reads 300 A, burns 100 A, swaps on L1, mints
   99.402191926712676434 B and reads the new B balance. Four deferred calls share a consumer
   transaction. A read can be consumed even when its before and after roots match.
4. **Ordering, blocks 14–18.** One post combines a 1 A L2 transfer and a 10 A deposit.
   Four subsequent deposits split across two relay bundles in arrival order, three then one.
5. **No consumer, blocks 20 and 22.** The first post proposes a 2 A mint. The builder omits
   the user transaction. The proposal's after-root differs from its settled root. On retry
   the deposit is consumed once. Compare the public inputs hashes of batches 08 and 09.
6. **Changed price, blocks 24 and 25.** The pool moves after simulation. The first post
   reverts and the registered root stays unchanged. Re-simulation of the same signed L2
   transaction credits 47.706734091267986048 B in exchange for 50 A. The approval amount
   was the original quote. A favorable move above that allowance can require re-signing.
7. **Partial settlement, block 29.** The first user's 7 A deposit succeeds. Another swap
   encounters a changed price and reverts. Its four deferred entries have no surviving
   consumption logs. The final root equals the first entry's after-root.

| Final check | Observed value |
| --- | --- |
| Vault A and L2 supply A | 573 |
| Vault B and L2 supply B | 246.709624121970984131 |
| Registry, sequencer and independent follower | `0xdd02f6496c4af0944923e8fd986dfe378b3202cb134d53bbdcbb6140179b24cc` |

The inventory check covers these two standard demo tokens. A direct transfer to the vault
can create a surplus without minting anything on L2. The JSON reports both equality and
whether assets cover supply. Fee-on-transfer and rebasing tokens are outside the demo.

## What each layer establishes

| Layer | Review finding and evidence |
| --- | --- |
| [STF](../crates/stf/src/exec.rs) | The signature covers chain ID, registry, vault, rollup ID and encoded body. The signer address comes from the public key. Sequential nonces, balance checks and valid result references gate execution. A successful EVM call can still return a false boolean. Generic calls do not interpret application-specific semantics. |
| [Trie](../crates/trie/README.md) | Keys separate nonces, balances and supplies. The state root commits to the version, vault and trie root. Untouched subtrees contribute hashes. A missing required path stops execution. Writing zero retains a leaf. Restoring a numeric balance to zero need not restore the original root. |
| [Batch core](../crates/core/src/lib.rs) | The builder and replay share the STF. Call results travel in batch data, so the follower can reproduce the proposed entries. Replay applies only entries with a matching live pre-root and a successful outcome. Effective entries need not form a prefix. |
| [Codec](../crates/codec/tests/vectors.rs) | Tests cover calldata, entry and rolling hashes, events, public inputs and recorded Chiado values. The deployment supplies the proxy creation-code hash, since compiler metadata can change it. |
| [Contracts](../contracts/README.md) | The vault is the privileged L2 mint and burn source. Its L1 release and pull paths require the BRIDGE proxy. The L1 demo owns its L2 balance. The pool charges 0.3%. Open faucets make these assets suitable for tests only. |
| [Sequencer](../crates/node/src/node.rs) | Discovery predicts results. A fresh simulation runs the real post and user transactions. Pricing, gas, ordering and other block state may still change. Submission replies alone never establish inclusion. |
| [Follower](../crates/node/src/follower.rs) | Checks batch layout, recomputed entries and registry roots. `L2TxSkipped` determines immediate exclusions. `ExecutionConsumed` identifies deferred effects by rollup, hash and queue index. L1 RPC completeness remains an assumption. Root equality alone cannot detect omission of a read-only event. |
| [Attestation](../crates/node/src/explain.rs) | The signer re-executes the partial witness before signing the digest. The public input binds the poster. History independently recovers the signer. L1 relies on the registered signer for STF correctness. A witness by itself establishes neither chain inclusion nor actual L1 results. |

The operator has additional powers. The rollup manager owner can change proof policy or use
the registry's root override, subject to the same-block restriction. The proof system owner
can replace the signer. The proxy admin controls upgrades. A root override without matching
batch history stops a follower when it compares roots. A separate follower can detect that
discrepancy but cannot undo L1 transactions.

## Repairs made during review

- **Publication after RPC failure.** Previously a later read failure could leave a follower
  past an earlier post whose receipts had never reached clients. Sync now stages changes,
  checks the range boundary even for empty logs, and publishes state and receipts together.
  A failed sync skips composition. Partial and duplicate JSON-RPC batch replies are rejected.
- **Reorgs.** The follower handles both shorter chains and same-height replacements. Removed
  inclusions are marked `reorged`. Identical signed bytes can be resubmitted. Pending items are
  never automatically reconstructed from orphaned blocks. The composer checks the head hash
  as well as height before taking work.
- **Batching.** Overflow waits until composition has passed fallible RPC operations, avoiding
  duplicate requeue on failure. A bundle that exceeds remaining block capacity is rebuilt
  with fewer users. The post remains mandatory. A revert spends the L1 user's nonce.
- **Observability.** Each simulated call now reports whether its intended queue position
  was consumed by that transaction. A visible consumption and a missing or stale user receipt
  keep the bundle in flight until they agree. The node exposes the last verified block, queue counts
  and in-flight post. State queries fail during initial sync. Upstream RPC forwarding is
  restricted to selected read methods. The registry check needs no deployment file. The
  full check also verifies both demo contracts, the token pair and the 18-decimal assumption.
- **Repeatability.** Local dependency paths are relative. The offline test uses the same
  app deployment scripts as the fork. Moving the source tree initially changed the
  signed recipient proxy in batches 02 and 10 because solc metadata included build paths.
  The offline script now omits that metadata hash and pins the Osaka EVM target. A clean
  copy in another directory produced identical JSON, HTML, 11 guest input files and
  manifest. Normal deployment settings remain unchanged. The guest runner checks the
  manifest, digest and padding, and requires the expected error on each invalid input.

## Cost and verification

| Offline case | Post gas | Witness bytes | Trie bytes | Guest steps |
| --- | ---: | ---: | ---: | ---: |
| Initial deposit | 326,098 | 267 | 0 | 19,568 |
| First L2 round trip | 665,532 | 4,616 | 132 | 752,868 |
| Fund demo contract | 141,121 | 471 | 204 | 25,696 |
| L1 round trip | 800,562 | 946 | 308 | 65,610 |
| Mixed transfer and deposit | 238,780 | 4,438 | 344 | 726,753 |
| Three deposits | 245,067 | 797 | 240 | 56,014 |
| Fourth deposit | 138,297 | 507 | 240 | 26,657 |
| Unconsumed deposit | 141,097 | 507 | 240 | 26,657 |
| Same deposit on retry | 129,897 | 507 | 240 | 26,657 |
| Retried L2 round trip | 391,649 | 4,928 | 444 | 762,154 |
| Partial settlement | 522,242 | 1,227 | 444 | 84,482 |

The emulator reproduced the attested digest for each of the 11 successful local posts.
The two attempts at the same deposit had identical guest inputs and digest. Only one
affected L2 supply. The user’s L1 transaction and its consumption log settle that question.

Post gas excludes the user's separate L1 transaction. Proxy creation and storage history
affect gas. Actual fees depend on the target chain and builder.

The [guest fixtures](../guest/README.md) use a different starting state, a synthetic
`swap(address,address,uint256)` returning 95.3% of the input and an unlimited approval.
The node demo executes `swapExactIn` against the pool with an approval based on a quote.
For the synthetic benchmark, the small swap took 756,039 emulator steps with a 4,720-byte witness. With one million
extra keys it took 901,623 steps and 7,912 bytes. The trie part grew from 268 to 3,460 bytes.
The measured growth supports using partial paths. ML-DSA verification still dominates the
cost of a transfer. Emulator steps and cost units do not predict proving time on a CPU or GPU.

The [historical spike](../zisk-spike/README.md) contains a separate Solidity verifier test.
Replaying its supplied proof used 324,517 gas inside the verifier. That fixture contains
7,460 calldata bytes and uses a different program. It gives no measurement of the gas
needed for a full EEZ post with a proof of this guest.

### Evidence by environment

- **Current local run.** The initial workspace passed 73 Rust tests. The revised workspace
  passes 77 regular tests plus a separately invoked end-to-end Rust test. The latter runs
  the deployment, composer, signed submissions, follower, receipt and failure scenarios.
  The trie, STF, codec and core also cross-compile to `riscv64imac-unknown-none-elf`.
  The integration test checks resubmission after reorgs and gas-based bundle splitting after the report snapshot.
  There are 51 local Solidity tests, including a pool invariant checked with 2,048 randomized
  inputs, six viewer tests and 28 offline emulator runs (11 signed
  post matches, 15 benchmark matches and two expected rejections). The guest ELF SHA-256 matches
  `324c388d120acf64f2effe8d7a276572d13490a0c20ad65ac50d5a8866000024`.
- **Rebuilt codec vectors.** All four Forge generator tests passed. All ten Rust codec
  checks passed against both the archived vectors and a separately generated set. The
  differences were confined to the proxy creation-code hash, derived addresses and their
  log topics. Gas, call hashes and public inputs matched. Keep reading the registry's
  proxy hash at deployment time.
- **Current fork checks.** All 32 opt-in Solidity tests passed at fork block 24,440,331,
  including five wallet gateway tests. In the earlier comparison at block 24,439,566,
  the registry implementation's runtime was 23,889 bytes after
  stripping metadata, compared with 23,894 locally. The proxy runtime matched after
  normalizing metadata and immutables. The ten-step HTTP flow passed both on a fresh
  local registry and on Anvil forked at 24,403,500. Before the fork's four-block reorg,
  the two nodes and registry agreed on
  `0xeaba4ab753747ab84a568247dd8fdf8f6fae2d6f0ec99586a0686abb645ba011`.
  The emulator matched the attested digest for each of those six additional signed
  posts. The fork scenario ends earlier than the offline scenario, with 560 A and
  246.709624121970984131 B, exactly matching its vault.
- **Fork regression suite.** All 51 checks passed, including transient RPC failures, three
  process restarts, a second rollup, a 200-transaction backlog and a 512-block rewind.
  The five-minute run recorded 502 submissions across 499 unique hashes. Of the submissions,
  425 were included, 59 dropped, 18 rejected and none left pending. The mid-run follower,
  sequencer and registry agreed on the root. The summed account
  balances, L2 supplies and escrow amounts agreed for both tokens.
- **Viewer and playground.** Chromium exercised the index, entry details, linked retry
  and final inventory at widths of 320, 390, 810 and 1,366 pixels. The standalone
  page requested no outside resources and showed no horizontal overflow with all details
  expanded. The local playground handled both swaps, a stale result, fractional deposits
  and a rejected overspend without breaking the accounting checks.
- **Historical fork evidence.** The December 10 report says 27 fork tests and the
  adversarial suite passed. Saved soak output records 207 submissions in 120 seconds,
  with 187 included, eight rejected, 12 dropped and zero left pending. The December 12
  node logs record another successful fork flow with a reverted post,
  retry and reorg. These runs predate this revision.
- **Original Chiado deployment.** Switching the Rust client's JSON encoding to compact requests resolved the
  original HTTP 403. The node verified the contracts, genesis root and inventory using
  `https://rpc.chiadochain.net`. The first [16 deployment receipts](chiado-receipts.json) were
  successful and finalized. The total fee was 7,969,964,789,363 wei in test currency.
  The signed one-token deposit passed `eth_call` on the public gateway. No user deposit
  or swap was broadcast in this initial check. The seventeenth deployment transaction
  added the payment router before the public run described above.
- **Website and signer.** Chromium exercised the app at widths 320, 390, 810
  and 1,440 px. Anvil tested both wallet routes. A tab reload recovered a pending
  deposit without sending a second transaction. The [Compose setup](DOCKER_HANDOFF.md)
  defaults to read-only Chiado. The API and native follower agreed on the live
  root. A separate disposable fixture checked a complete browser-built deposit
  through the isolated signer, including stale-state and witness rejection.
- **Rollup 5 fork.** Starting at finalized block 24,440,333, the browser builder deposited
  500 A and swapped 100 A for the L2 account. It then deposited 300 A and swapped 100 A
  for the wallet's L1 contract. All seven entries settled across the four transactions.
  A fresh WASM session and the independent native follower derived the same root,
  `0xccad56671a5b4bd3b9f6a02564cab5a46b46d1524b9f77843dd8066546016cf3`.
  The vault held exactly 600 A and 199.002890030702998083 B. The Zisk emulator reproduced
  each of the four signed digests. The fork test chooses fresh accounts, so its root
  varies on the next run.
- **Browser identities and transfers, 14 December 2026.** A separate
  [fork run using a disposable signer](../web/README.md#test-sends-against-the-deployed-gateway)
  repeated those four actions and sent 7 A and 0.5 B to a second ML-DSA address
  with the same Ethereum gas payer. The deployed gateway accepted each transfer
  via `postSwap`. Each contained one immediate `Transfer` operation with no pool
  or vault calls. The receiving balance increased by the exact amount debited.
  The pool reserves, total supply and vault inventory were unchanged. The browser
  and native follower agreed on the final root, and the Zisk emulator reproduced
  all six digests. The gateway creation bytecode plus constructor arguments matched
  the [deployment transaction](https://gnosis-chiado.blockscout.com/tx/0x4008eb3df68c8a6183fd835cf5dbd1e158fd9372226228135eff1205794e4de2)
  using solc 0.8.34, Osaka and `FOUNDRY_BYTECODE_HASH=none`.
- **Limits of identity checks.** A local test signature verifies possession of the
  key for the displayed address. A newly generated key can pass too. Compare the
  full address with a saved one. MinEEZ rejects known system addresses and warns
  about Ethereum wallets. A 20-byte recipient alone cannot prove that the intended
  recipient holds its ML-DSA key. Transfer approval sends a signed order to the
  attester before the wallet prompts for gas.

### A subtlety in the load test

The original generator labeled a request an overdraft by adding a small increment to a
previously sampled balance. Seven such requests were included in the five-minute run.
This label was unreliable under concurrent transfers. The summary did not retain
the per-transaction balances needed to attribute all seven retrospectively.

The [controlled test](../crates/node/src/offline.rs) now checks the same signed transfer
twice. Alone it fails with insufficient balance. In a batch with a preceding credit, it
succeeds. The test also withdraws one base unit above a prior balance after a credit in
that same post, then checks the exact remaining balance. The load generator now chooses
amounts greater than the fixture's entire supply for its negative cases. A submitted
overdraft that reaches any status besides dropped or rejected fails the suite.

The final build passed the first 45 checks before the process was terminated during
the second load run. I reran the remaining load and reorg sections on a fresh fork
of the same block. In 120 seconds the stricter generator submitted 211 unique transactions.
181 were included, 19 dropped and 11 rejected. All 15 deliberately impossible L2 transfers
were dropped and all 11 impossible L1 withdrawals were rejected. There were no submission
errors or outstanding receipts. The checks for a shorter chain, orphaned receipts,
resubmission and a rewind to the genesis root also passed.

## Remaining work beyond the testnet dApp

1. Choose a trusted, fast L1 RPC. Run `mini-node check --registry "$EEZ"` before spending
   any funds. Confirm the chain ID and registry address independently. The check tests
   batched RPC, block-hash reads, logs and proxy creation-code hash. A full history scan
   requires the endpoint to serve past blocks too.
2. Separately test the native bundle relay on a dedicated deployment. Confirm its target
   and user-only revert list. Inspect one deposit and both round trips via
   `mini-node history`. Compare block numbers, consumer hashes, roots and inventory.
   Posting directly to rollup 5 would bypass the gateway events used for browser replay.
3. For real proving, pin the exact guest identity and deployment domain, design the poster
   or freshness rule, generate and verify a proof, bind public values in an on-chain adapter,
   and benchmark end-to-end latency. The current ECDSA vkey serves as a configuration value only.
4. Before serving untrusted traffic, address persistent queues and receipt recovery,
   admission limits, RPC authentication and rate limits, poster fee replacement, checkpointed
   reorg recovery and signer rotation. The current node keeps its working state in RAM,
   supports one post at a time and follows direct EEZ posts and the configured gateway.
   The demo still needs independent security review before any production use.
