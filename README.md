# MinEEZ

MinEEZ is a token rollup on Gnosis Chiado. A vault on Chiado (L1) holds test ERC-20s. A Rust state transition function (STF) on MinEEZ (L2) tracks balances, token supply and nonces. Solidity runs on L1 and can use each L2 result on its next line.
**One wallet transaction deploys the function, posts one batch to EEZ and executes the calls.**

[What MinEEZ can do and where it stops](docs/ROLLUP.md) · [See the STF in action](https://mineez.gcd.ovh/#stf) · [Preview a state change](docs/stf.png)

[Open Builder](https://mineez.gcd.ovh/#builder) · [Follow a real transaction](https://mineez.gcd.ovh/#explorer/0xfe5fd87f0e941cd99fc1cdb7c094c83ba8b66fa7d8843f7e6d508b9cdb80b49e) · [Architecture](https://mineez.gcd.ovh/#architecture) · [Docker setup](docs/DOCKER_HANDOFF.md)

[![MinEEZ Builder with a locked Solidity signature and seven examples](docs/builder.png)](docs/BUILDER.md)

## Choose an example

**Start on Chiado** to write Solidity. **Start on MinEEZ** to [use the browser key](docs/NATIVE.md) to transfer, withdraw, or call the exchange on Chiado and deposit its result in a single signed L2 transaction.

Each [walkthrough](docs/BUILDER.md) includes the code, what to look for in Explorer and what to try next. You can read every guide without a wallet.

| Solidity example | What you get | Who can spend next? |
| --- | --- | --- |
| [Send to an ML-DSA account](docs/examples/send.md) | 1 A on L2 | The recipient’s ML-DSA key can sign a transfer on L2. |
| [Keep A on L2](docs/examples/proxy.md) | 1 A on L2 | Your Chiado wallet must start a cross-chain call for every spend. |
| [Spend existing A](docs/examples/spend.md) | 0.5 A moves from your L2 wallet balance to the browser | The browser key controls that share. |
| [Withdraw existing A](docs/examples/redeem.md) | 0.5 A moves out of the vault to your wallet | Your Chiado wallet can spend the ERC-20 directly. |
| [Split between both accounts](docs/examples/split.md) | 1 A in each L2 account | Each half keeps its own spending rule. |
| [Deposit and withdraw B](docs/examples/withdraw.md) | 1 B in your L1 wallet | Your Ethereum wallet controls an ERC-20 on Chiado. |
| [Check available funds](docs/examples/check.md) | One or two balance reads | No money moves. The batch count advances. |

**The first two examples differ in who can spend next.** Both lock the token in the same Chiado vault. A native transfer from an ML-DSA account needs no L1 call by its owner. A publisher still pays to settle that batch on Chiado. [Compare both spending paths](docs/BUILDER.md#who-controls-the-balance).

Each wallet has one [reusable L2 account](docs/BUILDER.md#why-reuse-an-account). A fresh function can spend what an earlier one left there. You can optionally move funds from your original payment proxy in a separate wallet transaction. **Test tokens only.** Chiado rollup 5 uses a trusted ECDSA test attester. See the [limitations](#limits-and-untested-paths).

**[Follow the same account across three real functions](https://mineez.gcd.ovh/#stf/account).** [Deposit 1 A](https://mineez.gcd.ovh/#explorer/0xdcc36a8d7dc94d50649b28f04ae4a9a1f8ca8ede307ee3628152acde9d0689b6), [send half on L2](https://mineez.gcd.ovh/#explorer/0xfe5fd87f0e941cd99fc1cdb7c094c83ba8b66fa7d8843f7e6d508b9cdb80b49e) and [withdraw the rest](https://mineez.gcd.ovh/#explorer/0x940ba2dac6ffc8ae25a5ce599da7d4ceb6e38ae1825dcac6c09ca6cbd522b3dd). The [signed exchange](https://mineez.gcd.ovh/#explorer/0x55739b36c33b20174f4f43b7d7987fbacd3177ab28187743b7056a7ccafc1cbf) goes in the other direction. The L2 key authorizes five calls on Chiado and reuses the amount returned by the pool. You can [verify all twelve receipts](docs/BUILDER.md#reproduce-the-public-runs) without a key.

## Run the website with Docker

```bash
git clone https://github.com/filoozom/mini-eez.git
cd mini-eez
docker compose --env-file /dev/null -f docker-compose.yaml up --build --wait
```

Open the [local website](http://127.0.0.1:8080/). The default stack is read-only and requires no keys.
The [Builder](http://127.0.0.1:8080/#builder) compiles Solidity in your browser. The [Explorer](http://127.0.0.1:8080/#explorer) replays Chiado events, matches the L1 receipt and shows how balances changed.
[Preview the website](docs/website.png) · [Read a walkthrough](docs/guide.png) · [Trace a transaction](docs/explorer.png) · [See verified source](docs/function-receipt.png)

For live runs, [enable the registered attester](docs/DOCKER_HANDOFF.md#enable-signing-only-on-an-authorized-host).
Your connected wallet pays test gas. Builder shows both L2 addresses and balances. **Check key** verifies your saved ML-DSA key locally. A different browser, profile, wallet or website origin has a different key. Clearing site data can permanently lock you out of this account. The wallet proxy follows your Chiado wallet across browsers.

[Updating a running server](docs/DOCKER_HANDOFF.md#update-an-existing-signed-installation) takes a rebuild of the existing Compose stack. Preserve the origin, attester and browser data. The Rust state machine runs in WebAssembly in the browser. The private `rpc` service reads Chiado. The website needs no public L2 RPC.

The [website guide](web/README.md) covers deployments, receipt verification, local development and tests. The [specification](SPEC.md) describes the non-EVM L2, Merkle trie, partial witnesses and binding of a batch to its poster. See the [public addresses](contracts/deployments/chiado.json), [20 deployment receipts](docs/chiado-receipts.json) and [twelve Builder receipts](docs/chiado-accounts.json).

## Explore the protocol offline

[Open the recorded demo](docs/demo.html) · [Try your own swaps in the CLI](#try-your-own-swaps) · [Read the review and walkthrough](docs/REVIEW.md) · [Guest measurements](guest/README.md)

To explore the [recorded run](docs/demo.json) in a terminal, only Python 3.9+ is needed.

```bash
python3 tools/replay.py docs/demo.json
python3 tools/replay.py docs/demo.json --tx 0xf1b7add6f8580d39cdb4d3212335773e5cd2e316ae0f109e876e6f494aef408b
```

## Run it without a network

From this repository, with Rust and Cargo, Python 3.9+, Bash, Forge and solc 0.8.34 available.
The local demo needs the sibling `../eez-core-protocol` checkout including its `lib/` dependencies
(tested at `f1535a3` with Forge 1.10.1). Cargo dependencies and solc must already be cached for offline use.
On a fresh machine, run `cargo fetch --locked` and `(cd contracts && forge build)` first.
The verification script also uses rustfmt and Clippy.

```bash
e2e/offline.sh               # generates e2e/.work-offline/history.json and replay.html
tools/verify.sh              # lint, Rust, local Solidity, demo and viewer tests
WITH_WEB=1 tools/verify.sh   # also rebuild and test WebAssembly with Node 22 and wasm32-wasip1
WITH_ZISK=1 tools/verify.sh  # also rebuild the guest, check 17 fixtures and replay 11 posted batches
```

Open the HTML file directly. Select batch 02 for a five-call swap, 04 for the L1-driven
version, 08 and 09 for one deposit proposed twice, 10 for a stale price and 11 for partial
settlement. Expand any operation to see its input and result. Each batch lists the settled
token supplies before and after the post. The terminal prints the same trace. No browser
server, keys or remote RPC are needed.

Forge runs the deployment scripts locally. A test transport serves that state to the actual
node code and executes signed transactions in revm. The builder, block hashes, timing and
JSON-RPC transport are simulated. The EEZ registry, verifier, vault, pool and tokens execute
compiled Solidity bytecode. The fixture uses chain ID 10200 for signing. Its block numbers and
addresses are local. The report ends before the harness rewinds the chain to test recovery.
The offline fixture omits the compiler metadata hash from bytecode to keep the proxy
addresses and signed swaps independent of where the source tree is checked out.
The rollup 5 deployment used the same compiler option for the application contracts.
On a fork or a live chain, the registry supplies its own proxy creation-code hash.

## Try your own swaps

Run `e2e/playground.sh` with Anvil, Cast and jq installed alongside the tools above. It starts
a private local chain on port 18745 and a sequencer on 18747, both on loopback. It creates a
fresh registry, funds the L2 user with 500 A and gives the demo contract 300 A. Only
public Anvil test keys are used. No public chain or funded accounts are needed.

Enter commands at the `mini>` prompt or pipe in a session.

```bash
printf '%s\n' 'swap 100' 'demo 100' 'stale 50' 'deposit 1.25' 'status' 'quit' | e2e/playground.sh
```

The `swap` command starts on L2. The `demo` command spends the separate balance of the L1
demo contract. The `stale` command moves the pool price between simulation and posting.
Each action prints its hash, receipt outcome, calls, settled balances and a root check.
Open or refresh `e2e/.work-play/replay.html` to see the full history. Type `help` for all
commands or `quit` to stop both processes. Each run keeps its report on disk.

While the prompt is open, a second terminal can inspect the node and check the contracts.

```bash
target/release/mini-node --rpc http://127.0.0.1:18747 info | jq '{mode,lastSync,queued,inFlightPost}'
MINI_L1_RPC=http://127.0.0.1:18745 MINI_DEPLOYMENTS=contracts/deployments/playground.json \
  target/release/mini-node check
```

### Find a transaction

Use the full hash of a signed L2 transaction, L1 post or L1 consumer. The terminal shows
the matching batches. With `--html`, the report links to the matches and keeps all batches
for context. This example locates the successful retry after `e2e/offline.sh`.

```bash
history_file=e2e/.work-offline/history.json
tx=$(jq -r '.batches[8].entries[0].consumer' "$history_file")
python3 tools/replay.py "$history_file" --tx "$tx"
python3 tools/replay.py "$history_file" --tx "$tx" --html /tmp/mini-retry.html
```

## Inspect a witness or an existing deployment

```bash
cargo build --locked --release -p mini-node
BIN=target/release/mini-node
"$BIN" explain guest/inputs/b-demo.bin | python3 tools/replay.py
"$BIN" explain guest/inputs/c-mixed.bin | python3 tools/replay.py --html /tmp/mixed.html
# For a running L1 and its corresponding deployment file, set MINI_L1_RPC and MINI_DEPLOYMENTS.
"$BIN" check
"$BIN" history > /tmp/mini-history.json
python3 tools/replay.py /tmp/mini-history.json --html /tmp/mini-replay.html
```

- `explain` executes a raw or Zisk-framed witness and emits JSON. It can verify the L2
  signature and compute a digest. It leaves settlement unknown.
- `check --registry <address>` tests RPC batching, logs, block-hash reads and the registry's
  proxy creation-code hash using only `MINI_L1_RPC`. It works before deployment.
- `check` compares the chain, genesis commitment, registry, vault, proxies, manager,
  threshold, vkey, signer, demo, pool, token pair, decimals and configured routers with the deployment at a
  single L1 block. Startup runs this too.
- `history` starts a fresh follower, checks entries and roots, reconstructs the partial witnesses,
  recovers each attester and reports the L1 consumer of each deferred entry. It reads the
  two demo tokens’ vault holdings and L2 supply at the same final block. It requires historical
  logs, transaction inputs, receipts and EIP-1898 block-hash reads. A changed attester needs
  historical signer configuration. The demo assumes a single unchanged signer.
- The reports use decimal strings for token amounts in base units. The viewer formats the two
  demo tokens with 18 decimals. Only the offline scenario knows which reverted posts were
  retried. A normal history scan sees successful posts and the effects recorded by EEZ.

### Reproduce a batch in the Zisk emulator

Build the release binary as above. The original `b-demo` fixture benchmarks a synthetic swap. For the AMM deployment in this
demo, export the signed batches instead. Each file contains a Zisk-framed witness. The
manifest records the public-input digest and its eight little-endian words. Export creates
a new directory only after replay succeeds. Use an absolute path for the emulator script.

```bash
out=$(mktemp -d)
MINI_DEMO_WITNESSES="$out/batches" e2e/offline.sh
target/release/mini-node explain "$out/batches/batch-002.bin" | python3 tools/replay.py
# With the Zisk toolchain and guest dependencies installed
guest/scripts/build.sh
guest/scripts/run-emu.sh "" "$out/batches"
```

For an existing deployment, use `mini-node history --export-witnesses "$out/chain" > "$out/chain.json"`.
The same emulator command works with that new directory. Export and history retain the
selected deployment’s full report in memory. Treat the files as transaction data.
This process checks the proposed transitions. The separate replay determines settlement.

## Components

| Path | What |
| --- | --- |
| `crates/trie` (`mini-trie`) | Binary Patricia Merkle trie, partial-trie witnesses |
| `crates/stf` (`mini-stf`) | State (config + trie: nonces, balances, supplies), txs (ML-DSA-44), `apply_tx`, `apply_l1_call`, state root |
| `crates/codec` (`mini-codec`) | EEZ ABI types, hashes, `postAndVerifyBatch` calldata, events |
| `crates/core` (`mini-core`) | Batch builder, `execute_batch`, `replay`, witness, `prove` |
| `crates/node` (`mini-node`) | The node and CLI (one binary) |
| `contracts/` | Vault, test tokens, AMM, L1Demo, wallet gateway, payment router and deployment scripts |
| `web/` | Website, WASM runtime, wallet, read-only RPC relay and optional isolated attester |
| `e2e/` | Offline EVM demo, local Anvil and fork suites |
| `guest/` | Current Zisk guest, fixtures and emulator checks |
| `tools/` | Batch replay viewer, viewer tests and verification script |
| `zisk-spike/` | Historical experiments and a separate verifier gas fixture |

## The node

One process, `mini-node run`. It has no database: on every start it re-derives the state from L1.
It has no P2P.

- **Follower (source of truth).** It starts from the genesis state `{vault_l1 = vault}` at
  `registrationBlock`. Each block range costs one `eth_getLogs` call on the EEZ address
  (`BatchPosted` and `ExecutionConsumed`). A `BatchPosted` that names our rollup gives the post's
  tx hash. The follower gets the `postAndVerifyBatch` calldata from a direct EEZ transaction
  or a `BrowserBatch` event from a configured gateway, payment router or factory. `batch.callData` holds our inputs.
  What took effect is read from that receipt's `L2TxSkipped` logs and from the same block's
  `ExecutionConsumed(hash, rid, queueIndex)` logs. The follower processes posts in log order.
  Each new post for the rollup resets its queue, so the same hash and index can occur in
  different batches in one block. `mini_core::replay` computes each intermediate state.
  The node checks the batch layout and two invariants before publishing state and receipts together.
  - The posted entries must equal `execute_batch(callData)`.
  - Each gateway's reported root must match its replay. The final state of the block
    must match `EEZ.rollups(rid).root` at that block. The follower also
    compares roots at range boundaries, including ranges with no posts.

  If either check fails, the node exits. Reorgs: the node follows `latest`, and if the hash of the
  last processed block changes it re-derives from the registration block. `--follower` runs only
  this part and needs no keys.
- **Sequencer RPC** (`MINI_RPC_ADDR`, JSON-RPC over HTTP):
  - `mini_sendTransaction(hexTx)` returns the tx hash, `keccak256(Tx encoding)`.
  - `mini_getTransactionReceipt(hash)` returns `{status: pending|included|dropped|rejected|forwarded|reorged, l1Tx, l1Block, results | calls, reason, failedAttempts}`.
  - `mini_getBalance(token, owner)`, `mini_getSupply(token)`, `mini_getNonce(addr)`,
    `mini_stateRoot()` (returns `{root, l1Block, blockHash}`) and `mini_info()`.
    The latter includes `lastSync`, queued counts and `inFlightPost`. State reads return an error until the initial sync completes.
  - **L1 front.** The node captures `eth_sendRawTransaction` (a signed Chiado tx that calls L2
    module proxies). The node forwards selected read queries for `cast` and wallets
    (see `server.rs`). Other methods, including upstream signing, unlocked-account sends,
    `admin_*`, `debug_*` and `anvil_*`, return `-32601`. These transactions need an explicit gas
    limit, because `eth_estimateGas` is passed through and reverts without the entries. A user tx
    whose max fee is below the L1 base fee is rejected.
  - Limits: request body 8 MiB, L2 tx 64 KiB.
- **Composer.** Once per slot (`MINI_SLOT_MS`, default 5000), if work is pending and no batch is in
  flight, it builds one batch on the derived state at the L1 head with `BatchBuilder`:
  - L2 txs: each `NeedL1Result` is simulated on the batch's fork of L1, with
    `msg.sender = proxy(source)` and every earlier call of the batch included. A batch carries at
    most 128 KiB of L2 txs (encoding + L1 results), with excess work queued. The final
    simulation enforces the post gas cap separately.
  - L1 user txs then run with an inspector that answers each CALL into the BRIDGE/LEDGER proxy
    from the STF (`push_l1_call`). Execution continues, so every call is discovered in order.
  - Attest. The batch is built with the state's key recorder on; the witness is the pre-state
    trie reduced to the recorded keys' paths, plus the domain and the poster address.
    `ECDSAProver` re-runs `mini_core::prove(witness)` (so an insufficient witness fails here),
    checks it against the publicInputsHash (which binds the poster), and signs. A Zisk prover
    plugs into the `Prover` trait (`node.rs`).
  - Final check. The REAL `postAndVerifyBatch`, then the user txs, run on a fresh fork. The check
    requires that the post succeeds, there is no `L2TxSkipped`, and every user tx succeeds. A post
    that reverts with `AllImmediateL2TxsFailed` (the first L2 tx failed: the system-call
    simulation can differ from the real post, e.g. on `tx.origin` or gas) or
    `ImmediateL2TxOutOfGas(i)` is charged to that one L2 tx, not to the whole batch. L1 RPC errors
    during simulation are retried and never charged to an item.
  - Submit L2-only batches as ordinary poster transactions. For L1 users the relay receives
    `[post, users…]` targeting the L1 height read at send time plus two. At most three users
    fit a relay bundle. Only their hashes appear in `revertingTxHashes`. The final simulation
    checks signed gas limits against the remaining block gas and splits the queue as needed.
    Anvil instead uses automine off, FIFO submission, one mined block and automine on.
  - Settle using L1. A lost send reply leaves the batch in flight. Missing transactions and
    ineffective L2 entries get one fresh attempt. A mined but reverted L1 user tx has already
    spent its nonce and is marked dropped. Successful L1 receipts record `calls[].consumed`
    and `consumer` alongside the simulated result. If the consumption is visible before a
    matching receipt, the node waits for consistent RPC data. Check consumption before inferring an L2 effect.

**Simulation engine: in-process `revm` 43** over a lazily RPC-fetched, cached fork of the L1 head,
with an inspector on the two module-proxy addresses. Discovery then takes a single pass, with no
subprocess and no iteration. The same engine runs the authoritative final check of the real post.
The cost: every uncached storage slot is one RPC round trip. That is fine against a local node, but
slow against a remote public RPC (see "Limits").

### CLI

```
mini-node genesis-root --vault <addr>          # initial root for RegisterAndInit
mini-node keygen [--seed <hex32>]              # ML-DSA-44 seed -> L2 address
mini-node [--rpc URL] send --seed S [--nonce N] [--no-wait] transfer <token> <to> <wei>
mini-node [--rpc URL] send --seed S bridge-out <token> <wei> [<l1 address>]   # default: own proxy
mini-node [--rpc URL] send --seed S round-trip <weiA> [<slippage bps, default 100>]
mini-node [--rpc URL] balance <token> <owner> | supply <token> | nonce <addr> | receipt <hash> | root | info
```

`round-trip` is the demo: one L2 tx runs `BridgeOut(A, OwnProxy)` → `approve(AMM)` →
`swapExactIn(A→B, to own proxy)` → `approve(vault, quote)` → `BridgeIn(B, ResultWord(swap, 0))`.

### Configuration (environment)

| Var | Meaning |
| --- | --- |
| `MINI_L1_RPC` | L1 JSON-RPC (default `http://127.0.0.1:8545`) |
| `MINI_DEPLOYMENTS` | path of `deployments.json` (default `contracts/deployments/deployments.json`) |
| `MINI_RPC_ADDR` | listen address (default `127.0.0.1:8547`) |
| `MINI_POSTER_KEY` | hex secp256k1 key of the poster EOA (sequencer only) |
| `MINI_PROVER_KEY` | hex key of the ECDSA proof signer (must equal `proofSigner`) |
| `MINI_SUBMIT` | `relay` (default) or `anvil` |
| `MINI_BUILDER_URL` | relay URL for `eth_sendBundle` (Chiado: `https://builder.chiado.gcd.ovh/`) |
| `MINI_SLOT_MS` | compose interval (default 5000) |
| `MINI_HOLD_FILE`, `MINI_PRE_SUBMIT_HOOK` | test hooks: pause composing while the file exists; shell command run between the final check and submission |

Poster and attester keys come from the environment. The demo CLI takes an L2 seed as an argument. Use throwaway accounts.

## End-to-end test

```bash
E2E_FORK_BLOCK=local e2e/run.sh    # fresh local registry on Anvil, no upstream fork
e2e/run.sh            # needs ~/.foundry/bin, ~/.cargo/bin, jq, python3, network to rpc.chiadochain.net
E2E_FORK_BLOCK=latest e2e/run.sh   # unpinned fork
e2e/adversarial.sh    # tries to break the node (~25 min incl. a 5 min soak); ONLY="1 5" for some sections
```

`e2e/adversarial.sh` (own ports and `e2e/.work-adv/`, shares the setup in `e2e/lib.sh`) runs the
node behind a fault-injecting L1 RPC proxy (`e2e/rpcproxy.py`) and covers: invalid / odd L2 txs, a
tx that passes the simulation but fails in the real post, oversized txs and backlogs, same-batch
dependencies, cumulative AMM results, L1→L2 edge cases (reverts, failing and try/caught L2 calls,
STATICCALL / value into module proxies, unauthorised mints, bad nonce / gas / fee), stale results in
both directions, a post landing without its user tx, a slow post that lands after its retry, kill -9
at several points, L1 RPC faults, a second rollup on the same registry, followers reading tampered L1
data, JSON-RPC abuse, a seeded soak with a follower started mid-stream (`e2e/soak.py`), and reorgs
including a shortened chain. `crates/node/examples/craft.rs` builds the raw (also malformed) L2 txs.

The default fork run uses the following sequence.
- It starts `anvil --fork-url https://rpc.chiadochain.net --fork-block-number 24403500 --order fifo`
  and deploys with the two-phase scripts, using Anvil test keys. The phases are `DeployApp`,
  `mini-node genesis-root` and `RegisterAndInit`. Output goes to `contracts/deployments/e2e.json`.
- It starts the node with `MINI_SUBMIT=anvil`, then runs steps 4–9 of the task: deposit through the
  L1 front, the L2 round trip, `L1Demo.roundTrip`, a mixed batch, a stale-price post and a fresh
  follower. Step 9b verifies the deployment, checks the recovered attesters and saves
  `check.json`, `history.json`, `replay.html` and `batches/` under `e2e/.work/`. Step 10
  adds an `anvil_reorg`. With a built guest, run
  `guest/scripts/run-emu.sh "" "$PWD/e2e/.work/batches"` to reproduce the pre-reorg public inputs.
- It prints PASS/FAIL per step and the gas of each post, and exits non-zero on failure. Logs are in
  `e2e/.work/`. All processes are killed on exit, and the script can be re-run.

## Operator runbook for Chiado

Rollup 5 is already deployed. Inspect it with read-only commands from the repository root.

```bash
export MINI_L1_RPC=https://rpc.chiadochain.net MINI_DEPLOYMENTS=contracts/deployments/chiado.json
target/release/mini-node check
target/release/mini-node history | python3 tools/replay.py
node web/check-chiado.mjs
node web/check-examples.mjs --sourcify
```

### Separate native sequencer deployment

**This section broadcasts transactions and spends testnet funds.** The offline and Anvil
tests above do neither on a public network. Live relay compatibility is unverified.
Confirm the registry address and builder independently. The public Chiado RPC accepted
the Rust client's compact JSON requests for the deployment and history checks. Verify
historical state availability on the selected endpoint before broadcasting.
Use a fresh deployment file.
The phase-one file is written during simulation. Check broadcast receipts before phase two.

Set `MINI_L1_RPC` to a Chiado endpoint, `EEZ` to the registry, `PROOF_SIGNER` to the attester
address and `VKEY` to a nonzero bytes32. Use the same Foundry account for both phases.
It must own the rollup manager and be the vault initializer.

```bash
set -euo pipefail
export PATH="$HOME/.foundry/bin:$HOME/.cargo/bin:$PATH"
cargo build --locked --release -p mini-node
cd contracts
: "${MINI_L1_RPC:?}" "${EEZ:?}" "${PROOF_SIGNER:?}" "${VKEY:?}"
export MINI_L1_RPC EEZ PROOF_SIGNER VKEY DEPLOYMENTS_FILE=deployments/deployments.json
test ! -e "$DEPLOYMENTS_FILE"
test "$(cast chain-id --rpc-url "$MINI_L1_RPC")" = 10200
../target/release/mini-node check --registry "$EEZ" | jq -e 'select(.chainId == 10200)'
forge script script/Deploy.s.sol:DeployApp --rpc-url "$MINI_L1_RPC" --account deployer --broadcast --slow
```

After confirming phase one, continue from `contracts/` with the same environment.

```bash
vault=$(jq -er .vault "$DEPLOYMENTS_FILE")
INITIAL_ROOT=$(../target/release/mini-node genesis-root --vault "$vault") \
  forge script script/Deploy.s.sol:RegisterAndInit --rpc-url "$MINI_L1_RPC" --account deployer --broadcast --slow
cd ..
export MINI_DEPLOYMENTS=contracts/deployments/deployments.json
target/release/mini-node check
```

Set `MINI_POSTER_KEY` for a funded poster EOA, `MINI_PROVER_KEY` matching `PROOF_SIGNER` and
`MINI_BUILDER_URL` for the builder. Keep the RPC private. A separate follower needs only
`MINI_L1_RPC` and the matching deployment file.

```bash
MINI_SUBMIT=relay MINI_RPC_ADDR=127.0.0.1:8547 target/release/mini-node run
# Run in a second terminal
MINI_RPC_ADDR=127.0.0.1:8548 target/release/mini-node run --follower
```

Users send L2 txs with `mini-node send` and L1→L2 txs with `cast send --rpc-url http://<node>:8547 --gas-limit …`.

## Limits and untested paths

### Known limitations

- **A restart loses everything in memory.** Pending L2 txs and pending L1 front txs that were not
  yet posted are lost and must be resubmitted (their receipts return `null`). After a restart the
  receipts of included L2 txs are rebuilt from L1 by the follower; receipts of L1 front txs,
  `dropped`/`rejected` receipts and `failedAttempts` are lost.
- **The signer binds the caller of EEZ.** The native sequencer binds its poster EOA.
  The Solidity builder binds the factory that posts the batch. A different EEZ caller
  cannot reuse that signature. The outer wallet pays gas. The factory checks the batch
  and final root. The reusable account enforces the agreed calls in order. An immediate L2 swap
  still requires the L2 user's signature. The browser replays events from configured gateways, payment routers and factories.
  Operating a second direct poster on this rollup can make browser replay stop if the
  derived root diverges. A future permissionless prover needs a separate freshness rule.
- **Followers stop on a derivation mismatch.** Changed entries or a missing state-changing
  consumption can produce `derivation failed`. Use a trusted RPC. A root comparison alone
  cannot detect a missing event for a read that left the state unchanged.
- **Reorgs.** The follower re-derives from registration. Removed inclusions become `reorged`
  and may be submitted again using the same signed bytes. Check the current nonce first.
  There is no automatic resubmission. Other known hashes, including dropped transactions,
  remain deduplicated until restart. A future nonce waits for its predecessors.
- **No fee bumping.** A post that does not land is retried once with a new post built at the next
  "pending" nonce. A post stuck in a mempool (fee too low) blocks every later post of the poster
  until it lands or is evicted; there is no replacement transaction. If the old post lands after all,
  its txs are included and the retry post reverts (`RootMismatch`), which is harmless.
- **Fee checks are coarse.** A user tx's max fee is checked against the head's base fee only (the
  bundle's block may have a higher one). The post pays `2·baseFee + eth_maxPriorityFeePerGas`.
- **L1 receipts.** A successful outer transaction can catch a reverted module call.
  `calls[].success` and `returnData` describe simulation. `consumed` ties that queue position to
  the user transaction via the block’s EEZ events. L1 front receipts are in memory.
- **Unbounded memory.** Future-nonce L2 txs stay pending forever (spec), and the receipt map is
  never pruned. There is no per-account or global mempool cap. The node keeps the whole trie in
  memory (≈ 3 s and a few hundred MB to build 10^6 keys natively).
- **No state deletion.** Zero balances stay in the trie as zero leaves (consensus rule), so the
  state only grows.
- **MINI_SUBMIT=anvil is a test mode.** It toggles Anvil's automine, so two sequencers must not
  share one Anvil while both submit bundles. Anvil makes no blocks on its own, so while a batch is
  in flight and no block came for 10 s, the node turns automine on and mines up to the batch's
  deadline (a post that never reached Anvil is then retried; one left in the pool lands).
- **Live relay unverified.** The three-user cap is a conservative default. The offline relay
  tests request shape, ordering, partial settlement and misses. Real builder acceptance, slot
  latency and fee policy still require a live test. The gas check assumes an otherwise empty
  block. Relay JSON-RPC errors are logged and settlement still follows the chain.
- The simulation fetches state slot by slot over RPC. Against the public Chiado RPC, one batch can
  take seconds, which can miss a 5 s slot. Use a local node.
- Only one batch is in flight at a time, so throughput is at most one batch every 1–3 L1 blocks.
- The native follower supports direct EEZ posts and the configured gateway contracts.
  Browser replay supports the configured gateways only. Both follow multiple posts in a block.
- L2 tx nonces come from the L1-derived state. To send several txs from one account before they
  land, pass `--nonce`.
