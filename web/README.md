# MinEEZ website

[Overview](http://127.0.0.1:8080/) · [Architecture](http://127.0.0.1:8080/#architecture) · [Swap](http://127.0.0.1:8080/#swap) · [Transfer](http://127.0.0.1:8080/#transfer) · [Builder](http://127.0.0.1:8080/#builder) · [Multicall](http://127.0.0.1:8080/#multicall) · [Live activity](http://127.0.0.1:8080/#activity)

Start the [Docker stack](../docs/DOCKER_HANDOFF.md) from the repository root to use
the links above. The [homepage](../docs/website.png) and [Chiado preview](../docs/chiado.png)
show the UI. The contract addresses, batch data and wallet transactions on Chiado
are public. Use test tokens only.

## Try it

- **Chiado in a fresh clone.** See the latest root, pool quote, vault backing and batch
  history. Connect a wallet to see your full L2 address and balances even when the
  host is read-only. The default services cannot attest new batches.
- **Your L2 address.** Select **L2 account** and choose **Copy address** to save
  the public address for comparison. **Check key** compares the stored key to
  this session and signs and verifies a fixed local test message with a separate
  ML-DSA context. It makes no network request and uses no gas. Compare the full
  address after reconnecting. A new key can also pass its own check.
- **Chiado with signing enabled.** Use an injected Ethereum wallet. Choose **Connect wallet**.
  Approve the switch to Gnosis Chiado, chain 10200. The [Gnosis test faucet](https://faucet.gnosischain.com/?chain=chiado)
  supplies gas. Choose **+ Add test A** for the selected account and approve the deposit.
  After settlement, choose **Swap A for B** and approve the swap. Each approval is a
  zero-value transaction to the [gateway](https://gnosis-chiado.blockscout.com/address/0xe4F988e289770407BbE39e303F48C6709F6bEA6e).
  Check the network and gateway in the wallet. A mined revert still costs test gas.
- **[Write a Solidity function](../docs/BUILDER.md).** Open **Builder** and choose **Send 1 A**.
  Check the code in the browser or open **L2 contract interfaces** for the Solidity
  signatures. On a signing-enabled host you can review all predicted returns, then
  deploy and run the code on Chiado. Only newly minted test tokens can be spent.
  The source, including comments and bound addresses, is public after verification.
  Check the [finalized two-account read](https://gnosis-chiado.blockscout.com/tx/0x5d7059d57c76e02896ed31cc0d31253b08a4299bb16b90a6c3e07b9a2d02893c)
  without signing or sending a transaction.
- **Move between layers.** To hold real test ERC-20s on Chiado under your browser’s ML-DSA
  key, choose the link below **Transfer**. The EEZ proxy on L1 holds the released tokens.
  The same browser key can authorize a return through the vault.
- **Activity.** Paste a full L2 address to find transfers involving that account.
  Open a batch to see calls, amounts, root changes, the attester, public inputs and
  transaction links. For a Solidity function, **View Function.sol from Sourcify**
  checks the returned runtime against the factory event and shows the verified source.
  Exported JSON also works with `python3 tools/replay.py <file> --html replay.html`.

The L2 test key is a random ML-DSA-44 seed in local storage, scoped to this site,
vault and wallet address. It stays in the browser. The service receives public batch
data, a partial witness and the wallet address. Reloading the same site keeps the
account. Another browser profile, domain, device or cleared site data gives you a
different L2 account. There is no recovery through your Ethereum wallet. The key
is accessible to scripts on this origin. Use only test tokens and a trusted build.
The separate L1 contract account is determined by the
wallet address and the gateway. It retains its balance across devices. The pool supports
the A to B demo only. Test balances have no redemption value.

## Send test tokens between browsers

Open **Transfer tokens** on the homepage or select **Transfer** next to **Swap**.
The form and transfer path are visible before you connect. Connecting preserves
your draft. A read-only installation shows the form with sending disabled.

These [identity](../docs/identity.png) and [transfer review](../docs/transfer.png)
screenshots use disposable accounts on a local test chain.

1. In the **receiving browser**, open the dApp, connect a wallet, select **L2 account**
   and use **Check key**. Copy **Your L2 address** with **Copy address**. The account
   can receive tokens before it has made a deposit. The receiver pays no gas.
2. In the **original browser**, check the sender’s address and balance. Choose
   **Transfer**, paste the recipient’s MinEEZ L2 address and enter an amount of A or B.
   The maximum per transfer is 1,000,000 tokens with up to 18 decimal places.
3. Choose **Review transfer**. Compare both full addresses and the exact amount.
   Review requests no signature. A valid address alone cannot establish who holds
   its key. For an Ethereum wallet, choose **Chiado wallet** so the form can derive
   the wallet's spending address on MinEEZ. The two address formats look identical.
4. Choose **Sign & send**, then approve the Chiado transaction to pay test gas.
   After settlement, choose **Refresh** in the receiving browser. Check **Activity**
   for the sender, recipient and amount.

The browser signs one ML-DSA-44 transfer covering the recipient, token, amount,
nonce and deployment. The test attester verifies it before the wallet prompt.
Declining that prompt cannot revoke the L2 signature. The deployed gateway’s
`postSwap` method accepts a single immediate L2 transaction. A direct transfer
only updates the two L2 balances and the sender’s nonce. It makes no pool or
vault calls, grants no token allowances and charges no swap fee.

## Wallet proxies and multicalls

You can use an ordinary Chiado wallet. No new wallet software, secret or token
approval is needed. There are three separate balances on the same ledger.

| Account | How to receive | How to spend |
| --- | --- | --- |
| Browser | Copy **Your L2 address** | Sign with this browser's ML-DSA key |
| Wallet proxy | Choose **My Chiado wallet** or enter a **Chiado wallet** recipient | Connect the same Ethereum wallet and choose **Wallet proxy** |
| Swap contract | Use **Add test A** on the **L1 contract** tab | Use the original **L1 contract** swap |

**Transfer** from the browser to the wallet uses a plain L2 `Transfer`. The
destination is `MiniPayments.accountFor(wallet)`. The browser derives that address
using CREATE2 and checks the router's answer through your wallet. Check both
addresses in review. You can also paste the resulting proxy address directly as
a MinEEZ address. New Ethereum addresses cannot be distinguished from MinEEZ
addresses by their shape. Choose **Chiado wallet** for a new wallet recipient.

To send back, choose **Wallet proxy → My browser account**. The first spend creates
the proxy on Chiado. The router selects the account using `msg.sender`. The proxy
calls the EEZ proxy for `LEDGER.transfer(token, recipient, amount)`. The ledger
debits the caller's L2 balance. Sending to the raw wallet address would credit a
different balance. These payments never enter the vault or AMM. They leave L2
supply unchanged, and no ERC-20 appears in your Chiado wallet.

**Multicall** runs [`MiniWallet.topUpPair`](../contracts/src/MiniPayments.sol).
Fund the wallet proxy with test A, choose two different recipients and set a target
balance above both current balances. Review shows the exact payments and their
combined spending cap. Your wallet submits one zero-value transaction to
`MiniPayments`. It posts the attested batch and consumes all eight entries.

1. The proxy calls `balanceOf` for itself and both recipients.
2. Solidity subtracts both returned balances from the target and checks the
   available balance and cap. It calls `transfer` twice for the two differences.
3. Three more `balanceOf` calls check both target balances and the exact debit.
   A failed call, stale result or failed check reverts the entire transaction.

The browser computes the expected results ahead of time. EEZ verifies the
attestation and returns the matching result synchronously for each proxy call.
The L1 contract uses those results inside its own execution. The ECDSA test
attester remains a trust assumption. **Activity** checks the transaction hash,
rollup ID, call hash and queue index of every EEZ `ExecutionConsumed` event,
including the reads. The browser also checks the replayed root against EEZ.

## Finalized Chiado example

Open [Multicall](http://127.0.0.1:8080/#multicall) to see the [balance changes](../docs/multicall.png).
The table uses the verified history. **Inspect all eight calls** opens
[this transaction](http://127.0.0.1:8080/#activity/0x53d3224d8c6dc0419a2d6dc456c3c1ab274b2aa9618b19ef013550bd0ff0eb6e)
in Activity. Expand a call to see its input, result, root and EEZ log index.
Viewing the transaction works on the keyless stack without connecting a wallet.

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

## What happens when you click Swap

```mermaid
sequenceDiagram
    participant B as Browser / Rust WASM
    participant A as Snapshot API
    participant S as Offline attester
    participant W as Browser wallet
    participant G as MiniGateway
    participant E as EEZ, vault and AMM
    B->>A: Read the current block, logs, pool and inventory
    A-->>B: Pinned snapshot
    B->>B: Replay batches, check the root and build a witness
    B->>A: Send the intent and witness
    A->>E: Read the registered signer, root and exact quote via the relay
    A->>S: Forward intent, witness and snapshot over the Unix socket
    S->>S: Check domain, allowed operations and transition
    S-->>A: Return the digest and ECDSA signature
    A-->>B: Return the verified result
    B->>B: Recover the signer and encode the gateway call
    B->>W: Simulate the call and request approval
    W->>G: Post one transaction and pay test gas
    G->>E: Submit the batch and consume any deferred calls
    E-->>G: Return the settled root
    G-->>B: Emit BrowserBatch in the receipt
    B->>B: Replay and compare the wallet receipt, root and balances
```

For an **L2 account**, selecting **Swap A for B** signs the five-call round trip
with [ML-DSA-44](https://csrc.nist.gov/pubs/fips/204/final) in the browser.
The [signing hash](../crates/stf/src/crypto.rs) binds the chain, registry, vault,
rollup, account nonce and operations. The 1,312-byte public key and 2,420-byte
signature travel in the batch. The L2 address is the last 20 bytes of the
Keccak-256 hash of that public key. An Ethereum wallet with the same displayed
address would not control the ML-DSA key.

The test attester verifies the signed instructions and execution, then signs
the batch digest using ECDSA. The wallet receives a separate transaction calling
[`MiniGateway.postSwap`](../contracts/src/MiniGateway.sol). The L2 proxy approves
the exact token amounts. The wallet sends zero xDAI as value and pays test gas.
The gateway can reject a changed result even within the pool's 1% minimum-output limit.
**Declining the wallet prompt does not revoke the L2 signature.** The attester
already received it, and the gateway allows another gas payer to post a still-valid
batch. Check activity before retrying.

Faucet deposits call `postAndDeposit` and need no user ML-DSA signature.
For the **L1 contract** the gateway uses a per-wallet CREATE2 account. The account
reads its L2 balance, burns A, exchanges the released A for B, deposits the result
and reads its new balance. All four deferred L2 entries must settle in that transaction.

The gateway is the caller bound in EEZ's digest. The outer wallet pays gas. This
avoids running a funded poster or coordinating a second transaction with a public
block builder. The native sequencer's bundle relay is a separate path. A stale
root or quote requires a refresh. The dApp never submits a second wallet transaction
automatically. Once the wallet returns a hash, the tab remembers the hash, expected
root, amount and action in session storage. For a submitted Solidity function, the
tab also keeps the public editor text and contract hashes until the receipt is checked.
If you reload, reconnect the same wallet and choose **Check pending transaction**
to continue. The editor restores a submitted function only after recompiling it
and matching both hashes. Closing the tab, blocking storage
or replacing the transaction in the wallet can interrupt tracking. Check wallet
history and **Activity** before trying again.

The ECDSA attester is trusted for correct execution. The guest has been tested
in the Zisk emulator. A production validity proof and permissionless sequencing
remain out of scope for this deployment. The browser depends on the configured
RPC for log completeness and rebuilds gateway history from registration. Direct
EEZ posts that change the root stop browser replay. The native follower can inspect
both types of posts. Long-running high-volume networks would need checkpoints.

## Published contracts

The [address manifest](../contracts/deployments/chiado.json) and
[receipts](../docs/chiado-receipts.json) identify rollup 5. The 19 deployment
transactions cost 0.000014935234545910 test xDAI in total.

| Component | Public address or transaction |
| --- | --- |
| EEZ registry | [0x3B1d212f8f352c2D9334733aa31cF7546F15C239](https://gnosis-chiado.blockscout.com/address/0x3B1d212f8f352c2D9334733aa31cF7546F15C239) |
| Rollup manager | [0xeBa1acFBFa476e7976b7782C5DAa38F53452A21e](https://gnosis-chiado.blockscout.com/address/0xeBa1acFBFa476e7976b7782C5DAa38F53452A21e) |
| Gateway | [0xe4F988e289770407BbE39e303F48C6709F6bEA6e](https://gnosis-chiado.blockscout.com/address/0xe4F988e289770407BbE39e303F48C6709F6bEA6e) |
| Payment router | [0x0C6F939F793fCA9996D7274f1899Fc61A915043d](https://gnosis-chiado.blockscout.com/address/0x0C6F939F793fCA9996D7274f1899Fc61A915043d) |
| Payment router deployment | [Block 24,457,471](https://gnosis-chiado.blockscout.com/tx/0x8e09405d3094a44b87e047af6a32e7389412a6a635bb3cb60c3f018d23c22e44) |
| Solidity factory | [0xe3b259f44f2607997c51AA082114BC2bA27aB272](https://repo.sourcify.dev/10200/0xe3b259f44f2607997c51AA082114BC2bA27aB272) |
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
e2e/web.sh --test                # 15 disposable Anvil transactions and independent replay
e2e/web.sh --compose             # also test the isolated signer with a real eight-call witness
```

For interactive testing run `e2e/web.sh` without `--test`. This starts a private
Anvil chain at port 18845 and a server at port 4189. In a separate terminal run
`python3 tools/test_site.py --anvil` with Playwright and Chromium installed.
The test injects a wallet restricted to this Anvil instance. It uses two isolated
browser profiles with the same Ethereum account to check key persistence, transfer
review, A and B balances and receipt recovery after a reload. `CHROMIUM_BIN` can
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
- `GET /api/state` returns the pinned snapshot. `GET /api/attester` derives the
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
