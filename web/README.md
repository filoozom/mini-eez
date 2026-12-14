# MinEEZ website

MinEEZ is a synchronous non-EVM rollup on Gnosis Chiado, chain 10200, rollup 5.
The site uses one Builder for [Solidity on Chiado](../docs/BUILDER.md) and [signed L2 functions](../docs/NATIVE.md), plus a [read-only explorer](https://mineez.gcd.ovh/#explorer).
[Mount the attester only on an authorized host](../docs/DOCKER_HANDOFF.md).
The default Compose stack lets anyone inspect real Chiado history and compile examples without a key.

Start with [the rollup guide](../docs/ROLLUP.md). The [STF walkthrough](https://mineez.gcd.ovh/#stf) uses the same browser replay as Explorer. It compares five historical batches, including a read that kept the root and a withdrawal that wrote a zero balance. [Reuse a balance](https://mineez.gcd.ovh/#stf/account) follows one wallet through three more batches. Each transaction has a direct link such as [the signed L2 transfer](https://mineez.gcd.ovh/#stf/native).

## Try it

1. Open [Builder](https://mineez.gcd.ovh/#builder) and choose [Send to an ML-DSA account](../docs/examples/send.md).
2. Open **Guide** for a step-by-step explanation. **See this example in Explorer** opens the actual run on Chiado.
3. Compare it with [Keep A on L2](../docs/examples/proxy.md). Both functions deposit 1 A. This one keeps the balance available for [Spend existing A](../docs/examples/spend.md) or [Withdraw existing A](../docs/examples/redeem.md).
4. Try [Split](../docs/examples/split.md), [Withdraw](../docs/examples/withdraw.md) or [Check available funds](../docs/examples/check.md). The editor owns the signature and the outer braces. Paste a complete example or edit only the body.
5. On a signing-enabled host, choose **Connect & review** to see expected calls and actual addresses. Choose **Deploy & run on Chiado** to request a wallet transaction.
6. To spend your browser balance, choose **MinEEZ · L2**. Review a transfer, withdrawal or five-call exchange. **Sign L2 & post on Chiado** sends the ML-DSA authorization to the attester, then asks your wallet to pay gas.

Connecting a wallet displays both L2 addresses and balances. **Check key** signs and verifies a local test message without gas. **History** filters the explorer by the selected address.

### Solidity editor

[Prism Code Editor](https://github.com/jonpyt/prism-code-editor) handles highlighting, bracket pairing, line editing and history. The [MinEEZ adapter](dist/editor.mjs) owns indentation, paste and the fixed function boundary. The website serves the checked-in JavaScript and CSS locally. Docker needs no npm install for the editor.

To reproduce the bundle from the repository root, run the following commands. Use `npm --prefix web/editor run build` to regenerate the two files after dependency changes.

```sh
npm --prefix web/editor ci --ignore-scripts
npm --prefix web/editor run check
```

## Who signs?

- The wallet pays test gas on Chiado. The factory creates an account on first use and reuses it across browsers and runs. It deploys one new function, posts one batch, then runs the function. Every call must match the prepared result. A failure rolls back the transaction.
- The MinEEZ attester checks the witness and signs the batch digest with ECDSA. The browser verifies the attestation. This testnet deployment trusts the signer. It has no production validity proof.
- A browser account uses ML-DSA-44. Receiving funds takes no signature from that key. The key can authorize a future native L2 transfer without the holder sending an L1 transaction. A publisher still includes that signature in a batch on Chiado. The [example transfer](https://mineez.gcd.ovh/#explorer/0x8b7dad561ee87415dc89fdd1819f7b0654352a40faa62ef1403f69de370c42e1) moved 2 A between L2 accounts.
- The Chiado wallet controls its reusable L2 account. Older proxy balances can be moved through the original payment router. Spending its balance requires a new cross-chain call on L1. [See the proxy payment](https://mineez.gcd.ovh/#explorer/0xd96ecdf2d682e345acb01fc7661f7d2c75e2276ad8169249c63ade4a24513748). Only a withdrawal releases the ERC-20 from the vault.

The random ML-DSA seed stays in local site storage, scoped to this vault and connected wallet. Another browser profile or website origin has a different account. Clearing site data can permanently lock you out. The same wallet keeps its proxy across browsers. The gateway, payment router and earlier plan factory remain supported for replay and integration tests.

## Reading Explorer

[Open an example](https://mineez.gcd.ovh/#explorer/0xf46b2fb02fe1260a3119d9d36f67f801cdb76a0c1325878502be7f4871941e01) or [preview the timeline](../docs/explorer.png). No wallet is required.

| Link | Contents |
| --- | --- |
| `#explorer` | Batches, one per recognized gateway post, numbered in replay order |
| `#explorer/l1` | One row per Chiado transaction, even if it posted several batches |
| `#explorer/l2` | Native signed L2 transactions and calls consumed from L1 |
| `#explorer/address/<address>` | History involving an L1 or L2 address |
| `#explorer/<L1 hash>` | Timeline, L1 receipt, L2 balance changes, roots, source and raw logs |
| `#explorer/<L1 hash>@<log index>` | A particular batch when the same transaction includes more than one post |
| `#explorer/<L1 hash>/<entry number>` | The same receipt with the selected L2 entry open, starting at 1 |

A **batch number** counts posts in the supported history. It is separate from the Chiado block number. A **call hash** identifies a prepared request within a batch. Only a native transaction has its own ML-DSA signature, sender, nonce and L2 transaction hash. The signing digest is reconstructed from the signed body and rollup domain. Search for the digest from the review and expand the L2 entry to compare it. The L2 transaction hash also includes the signature. The L1 hash identifies the entire wallet transaction. A balance read advances the entry sequence without changing the root. A deposit followed by a full withdrawal can leave a zero-balance leaf in the trie and change the root.

The browser replays the [gateway events](../crates/node/src/live.rs) with the Rust state machine in WebAssembly. It verifies the configured attester, matches each consumed call to its queue position and checks the resulting root against the EEZ registry at the pinned L1 block. Account balances are read from the trie immediately before and after each batch. Full-history export includes the replay data.

Opening a receipt requests one canonical L1 transaction. The [receipt decoder](dist/receipt.mjs) matches the batch input, gateway event, execution logs and intermediate roots. For factory runs it also checks the deployed program event, vault token movements and each value returned to Solidity. The displayed timeline follows L1 log order. The detail export includes all logs. A missing or mismatched receipt leaves the replay available with an explicit warning. Source verification is separate and runs on demand.

The explorer covers registered MinEEZ gateways on this rollup. A direct EEZ post that changes the root outside these gateways stops browser replay. The native `mini-node history` command also supports direct posts. Older links using `#activity` still resolve. Old action bookmarks open Builder.

## Editing the guides

The website and standalone Markdown pages share [guide text](dist/guides.mjs) and [Solidity examples](dist/solidity.mjs). Regenerate and check them from the repository root.

```bash
node web/write-guides.mjs
node web/write-guides.mjs --check
```

Keep the recorded Solidity text and bound addresses reproducible. The [published examples check](check-accounts.mjs) recompiles each function with the addresses used on Chiado and compares the creation and runtime bytes.

## Finalized Chiado example

The payment router supports other L1-driven programs. Open the [eight-call payment](https://mineez.gcd.ovh/#explorer/0x53d3224d8c6dc0419a2d6dc456c3c1ab274b2aa9618b19ef013550bd0ff0eb6e)
in Explorer. Expand an entry to see its input, result, root and EEZ log index.
The following payments predate the current Solidity builder.

These are real transactions on rollup 5. Two fresh browser keys and the deployment
wallet used one newly deposited test A. The six batches through block 24,457,533
replay to the same root in the browser and the native follower.

| Block | Action | Result on MinEEZ |
| --- | --- | --- |
| [24,457,530](https://gnosis-chiado.blockscout.com/tx/0x9f78498544b33de693fbf8e4367b364f280b7455ef992bbd7f9257a030ef0fa0) | Faucet deposit | First browser receives 1 A. |
| [24,457,531](https://gnosis-chiado.blockscout.com/tx/0xcee3e93a3574d4bfca6446c11f781243422dbc86c9ca045553df51ae3ac08966) | Ordinary ML-DSA transfer | First browser sends 0.8 A to the wallet proxy before it has code. |
| [24,457,532](https://gnosis-chiado.blockscout.com/tx/0xd96ecdf2d682e345acb01fc7661f7d2c75e2276ad8169249c63ade4a24513748) | Wallet payment | The router creates the proxy. The proxy sends 0.05 A back to the first browser. |
| [24,457,533](https://gnosis-chiado.blockscout.com/tx/0x53d3224d8c6dc0419a2d6dc456c3c1ab274b2aa9618b19ef013550bd0ff0eb6e) | `topUpPair` | The proxy spends 0.75 A. The recipients finish at 0.5 A each. |

The eight EEZ consumption events in the last receipt appear at log indices
2, 6, 10, 14, 19, 24, 28 and 32. The first three reads returned 0.75 A, 0.25 A
and 0 A. The two transfers therefore paid 0.25 A and 0.5 A, exactly the approved
cap in total. The final reads returned 0.5 A, 0.5 A and 0 A. Both the vault
inventory and L2 supply stayed at 101 A and 0 B from the deposit through the
last payment. The pool reserves stayed unchanged.

Run this read-only check from a checkout with Node 22 or later. No wallet, build,
local node, attester key or private RPC account is required.

```bash
node web/check-payments.mjs
```

The [verifier](check-payments.mjs) pins replay to the last example block,
compares [the recorded hashes and roots](../docs/chiado-payments.json) to
finalized receipts, and checks the signed cap, router bytecode, EEZ call
arguments, payment events, historical reserves and vault balances. It uses
the [Gnosis Chiado archive RPC](https://docs.gnosischain.com/about/networks/chiado).
Set `MINI_L1_RPC` to select another Chiado archive endpoint. The four transactions
cost 0.000003424814973537 test xDAI in total, separate from contract deployment.

## Published contracts

The [address manifest](../contracts/deployments/chiado.json) and
[receipts](../docs/chiado-receipts.json) identify rollup 5. The 20 deployment
transactions cost 0.000017361276528085 test xDAI in total.

| Component | Public address or transaction |
| --- | --- |
| EEZ registry | [0x3B1d212f8f352c2D9334733aa31cF7546F15C239](https://gnosis-chiado.blockscout.com/address/0x3B1d212f8f352c2D9334733aa31cF7546F15C239) |
| Rollup manager | [0xeBa1acFBFa476e7976b7782C5DAa38F53452A21e](https://gnosis-chiado.blockscout.com/address/0xeBa1acFBFa476e7976b7782C5DAa38F53452A21e) |
| Gateway | [0xe4F988e289770407BbE39e303F48C6709F6bEA6e](https://gnosis-chiado.blockscout.com/address/0xe4F988e289770407BbE39e303F48C6709F6bEA6e) |
| Payment router | [0x0C6F939F793fCA9996D7274f1899Fc61A915043d](https://gnosis-chiado.blockscout.com/address/0x0C6F939F793fCA9996D7274f1899Fc61A915043d) |
| Payment router deployment | [Block 24,457,471](https://gnosis-chiado.blockscout.com/tx/0x8e09405d3094a44b87e047af6a32e7389412a6a635bb3cb60c3f018d23c22e44) |
| Reusable account factory | [0xC6A0d5FC10C71B2b46fb5961893f46bF093a7cb0](https://repo.sourcify.dev/10200/0xC6A0d5FC10C71B2b46fb5961893f46bF093a7cb0) |
| Account factory deployment | [Block 24,468,012](https://gnosis-chiado.blockscout.com/tx/0x7f4d21ed1be45f7e51771c66941bf640a068afd6240c2973ce24703305c63d36) |
| Single-use Solidity factory | [0xe3b259f44f2607997c51AA082114BC2bA27aB272](https://repo.sourcify.dev/10200/0xe3b259f44f2607997c51AA082114BC2bA27aB272) |
| Solidity factory deployment | [Chiado transaction](https://gnosis-chiado.blockscout.com/tx/0x0f26cf9146630616991b9a38e7a299f14ee5f406cc3421e4ea9bd0f2d62899e8) |
| Legacy plan factory | [0xE1aBC70cA8b87eB37c1bd82858b7351DCd2B13A3](https://repo.sourcify.dev/10200/0xE1aBC70cA8b87eB37c1bd82858b7351DCd2B13A3) |
| Vault | [0xf30D7F857B7dF6742122CfB3d9D4B2AC20B1b726](https://gnosis-chiado.blockscout.com/address/0xf30D7F857B7dF6742122CfB3d9D4B2AC20B1b726) |
| AMM | [0x1B454a17Dc86D942f19F08AADbdC43E43509C586](https://gnosis-chiado.blockscout.com/address/0x1B454a17Dc86D942f19F08AADbdC43E43509C586) |
| Proof system | [0x77F1A5A97eC2Ca1918c1d47c9cDaD3a8A62854B2](https://gnosis-chiado.blockscout.com/address/0x77F1A5A97eC2Ca1918c1d47c9cDaD3a8A62854B2) |
| Test attester | `0x302F3D1B26961BB436B1f4247cc7258bE1460ac3` |
| Registration | [Block 24,440,290](https://gnosis-chiado.blockscout.com/tx/0x694c307fe6ce76da2e50c92b7dcc265fb8ec3a878e26a43edf00349302a05a0a) |
| Vault initialization | [Block 24,440,291](https://gnosis-chiado.blockscout.com/tx/0xae51cef76a320a222865a129b6512a4b2d121890a02d6fa3a376a5a9bdf395e3) |
| Gateway deployment | [Block 24,440,292](https://gnosis-chiado.blockscout.com/tx/0x4008eb3df68c8a6183fd835cf5dbd1e158fd9372226228135eff1205794e4de2) |

## Run and verify

Run commands from the repository root. The read-only preview uses Node 22+ and the public Chiado RPC.

```bash
node web/dev.mjs                 # http://127.0.0.1:4188
node web/test-browser.mjs        # exercise the distributed WASM with no sockets
node web/test-rpc.mjs            # check read retries without a network
node web/test-solidity.mjs       # compile the examples and check EVM discovery, witnesses and calldata
node web/check-accounts.mjs --sourcify  # seven current Solidity functions and five native L2 transactions
node web/check-examples.mjs --sourcify  # five historical functions and both spending paths
node web/check-function.mjs --sourcify  # recompile the live example and verify both return values
node web/check-chiado.mjs        # read-only verification against the public RPC
node web/check-payments.mjs      # verify the four finalized payments demo receipts
python3 tools/test_compose.py    # isolated Docker test, local daemon and no operator key
```

The Node preview and Solidity checks fetch the official browser build of Solc 0.8.34
into `web/.cache` on first use and check its SHA-256 against the [pinned digest](solc.mjs).
Docker performs the same check at image build time. Visitors fetch the compiler
from the website only when compiling. The site does not send source to a compiler service.

For a rebuild, use the [repository prerequisites](../README.md#run-it-without-a-network)
plus the WASI target. The WASM build is independent of the offline Forge fixture.

```bash
rustup target add wasm32-wasip1
web/build.sh
WITH_WEB=1 tools/verify.sh       # includes the WASM rebuild, proof and replay tests
e2e/web.sh --test                # 16 disposable Anvil transactions and independent replay
e2e/web.sh --compose             # also test the isolated signer with a real eight-call witness
```

For interactive testing run `e2e/web.sh` without `--test`. This starts a private
Anvil chain at port 18845 and a server at port 4189. In a separate terminal run
`python3 tools/test_site.py --anvil` with Playwright and Chromium installed.
The test injects a wallet restricted to this Anvil instance. It uses two isolated
browser profiles with the same Ethereum account to check key persistence, the shared proxy,
all seven Solidity examples and the five L2 functions, both branches of the funds check and receipt recovery after a reload.
Use `python3 tools/test_site.py --read-only` to test keyless Compose on port 8080.
Use `--signed-preview --port 8080` on a signing-enabled host for a GET-only check. `CHROMIUM_BIN` can
select a local Chromium executable. Never import public Anvil keys into a funded wallet.

### Test sends against the deployed gateway

The following test starts a fresh Anvil fork after gateway deployment and before
the first public batch. It reproduces the payment router at its deployed address
and checks its runtime hash. Ten wallet actions cover two deposits, two swaps,
two transfers to a browser, two transfers to a wallet proxy, a return payment
and an eight-call top-up. Use `--test-signer` to install a public test signer
only in the isolated fork.
The native follower needs a temporary manifest with that same test address. Leave
the checked-in manifest unchanged. Stop the fork when the test finishes.

```bash
(cd contracts && FOUNDRY_BYTECODE_HASH=none FOUNDRY_EVM_VERSION=osaka \
  FOUNDRY_OUT=out/chiado FOUNDRY_CACHE_PATH=cache/chiado forge build src/MiniPayments.sol)
anvil --silent --host 127.0.0.1 --port 18865 --chain-id 10200 --accounts 0 \
  --fork-url https://rpc.chiado.gnosis.gateway.fm --fork-block-number 24440333 \
  --compute-units-per-second 110 --retries 5 --fork-retry-backoff 1500
# In a second terminal
node web/test-fork.mjs --test-signer
out=$(mktemp -d)
jq '.proofSigner="0x7e5f4552091a69125d5dfcb7b8c2659029395bdf"' contracts/deployments/chiado.json > "$out/deployment.json"
MINI_L1_RPC=http://127.0.0.1:18865 MINI_DEPLOYMENTS="$out/deployment.json" \
  target/release/mini-node history --export-witnesses "$out/batches" > "$out/history.json"
python3 tools/replay.py "$out/history.json" --html "$out/replay.html"
guest/scripts/run-emu.sh "" "$out/batches"    # requires the built guest and Zisk emulator
```

For an operator test with the registered signer, omit `--test-signer` and point
`MINI_DEPLOYMENTS` at `contracts/deployments/chiado.json`. This mode and the
separate `node web/check-chiado.mjs --simulate` deposit simulation require the
protected test attester file. They leave public chain state unchanged.

To reproduce the deployed gateway creation code, build `script/Gateway.s.sol`
from `contracts/` with `FOUNDRY_BYTECODE_HASH=none FOUNDRY_EVM_VERSION=osaka`
and solc 0.8.34. The constructor arguments are the vault, AMM, token A, token B
and proof system addresses in that order. The default local build adds compiler
metadata hashes that change the bytecode length.

## Service and keys

- `web/dist/` contains the authored HTML, CSS and JavaScript. Keep these files when
  rebuilding. `web/build.sh` replaces the two WASM binaries and public
  configuration. `web/configure.mjs` allowlists fields from the deployment manifest.
- The [self-hosted configuration](../docs/DOCKER_HANDOFF.md) uses nginx, an API and
  a fixed read-only RPC relay. The optional fourth service loads the dedicated test
  signing key from `/run/secrets/mini_attester`. The two WASM entry points live in
  `crates/node/src/`. Keep operator files outside this checkout.
- `GET /api/state` returns the pinned snapshot. `GET /api/receipt?tx=<hash>` reads one
  successful transaction carrying a registered gateway event and checks its block hash and position.
  `GET /api/attester` derives the
  public address from the active secret and checks it against the deployment.
  `POST /api/attest` requires signing to be enabled, same-origin JSON and the app header.
  The server accepts an intent and a partial witness. It returns a digest and signature
  only after independent verification. There is no remote transaction sender or general RPC proxy.
- [Deploy on one HTTPS origin](../docs/DOCKER_HANDOFF.md#serve-mineezgcdovh).
  Compose has no login provider. Rate-limit public traffic at the reverse proxy.
  For restricted access, authenticate visitors there. Origin checks alone cannot
  authorize a visitor.
- `web/worker/index.ts` is an optional hosted Worker adapter with its own visitor check
  and `MINI_ATTESTER` secret binding. `web/prepare-site.mjs` requires separate matching
  hosting metadata. Neither is used by Docker.
