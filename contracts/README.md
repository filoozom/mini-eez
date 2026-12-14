# MinEEZ — L1 contracts

The [Builder](../docs/BUILDER.md) runs Solidity on Gnosis Chiado (L1, chain ID 10200).
The [MinEEZ state machine](../SPEC.md) implements the bridge and ledger in Rust on L2.
This Foundry project uses the EEZ protocol contracts and the
OpenZeppelin / forge-std libraries straight from `../../eez-core-protocol` through
`remappings.txt`, with the same compiler settings (solc 0.8.34, via-IR, optimizer runs 1, default EVM
version, `isolate = true`).

```bash
export PATH=$PATH:~/.foundry/bin
forge build
forge test                                   # 65 local tests
MINI_FORK=true forge test --match-contract Fork -vv   # 32 tests on a Chiado fork
```

## Contracts

| File | Purpose |
| --- | --- |
| [MiniAccounts](src/MiniAccounts.sol) | Current factory. Deploys a function for the calling wallet, posts one EEZ batch and checks the final state root. |
| [MiniAccount](src/MiniAccount.sol) | Stable caller per wallet. Authorizes one ordered sequence of calls for the duration of a run. |
| [MiniFunctions](src/MiniFunctions.sol) | Earlier Solidity factory with a new account for each function. |
| [MiniFunctionAccount](src/MiniFunctionAccount.sol) | Single-use caller. Enforces the order, recipients and amounts of the reviewed helper calls. |
| [MiniBuilder](src/MiniBuilder.sol) and [MiniProgram](src/MiniProgram.sol) | Older factory and fixed-plan program. Their batches remain part of the rollup history. |
| `src/MiniVault.sol` | Escrow for bridged ERC-20s. Backs each demo token’s L2 supply. Direct donations can create a surplus. |
| `src/TestToken.sol` | Demo ERC-20, open faucet `mint(to, amount)` capped at 1,000,000e18 per call. |
| `src/MiniAMM.sol` | Constant-product pool for one pair, 0.3% fee. |
| `src/L1Demo.sol` | One L1 tx making 4 L1→L2 calls (read, burn, mint, read) around an AMM swap. |
| `src/MiniGateway.sol` | Atomic wallet post, deposit and swap with a separate L1 demo account for each caller. |
| `src/MiniPayments.sol` | Per-wallet spending proxies, direct payments and eight-call top-ups on the same ledger. |
| `src/interfaces/IMiniModules.sol` | L2 module addresses + ABIs (`IMiniBridge`, `IMiniLedger`). |
| `script/Deploy.s.sol` | Two-phase deploy (`DeployApp`, `RegisterAndInit`). |
| `script/Gateway.s.sol` | Deploy a wallet gateway for a registered rollup and append its address to the manifest. |
| `script/Payments.s.sol` | Add the payment router to a fresh local deployment. |
| `script/Accounts.s.sol` | Add the current Solidity factory to the deployment. |
| `script/Builder.s.sol` and `script/Functions.s.sol` | Add the two historical factories to a fresh local deployment. |
| `script/MiniDeployLib.sol` | Deploy steps shared by scripts and tests. |

### What a Builder transaction does

Follow [Send to an ML-DSA account](../docs/examples/send.md) through these contracts.

1. The wallet calls [`MiniAccounts.deployFunction`](https://repo.sourcify.dev/10200/0xC6A0d5FC10C71B2b46fb5961893f46bF093a7cb0).
   The factory uses `accountFor(msg.sender)`. It deploys that account on first use
   with `CREATE2`. The account installs a new program with a separate `CREATE2`
   using a run nonce and the program’s creation bytecode.
2. The factory calls `eez.postAndVerifyBatch` once. The transaction carries the
   attested batch in calldata. The account calls `executeCrossChain()`. Inside
   Solidity, `msg.sender` and `walletProxy` refer to the same reusable account.
3. The first ledger read saves the opening balance. The faucet mints 1 A.
   The vault locks it and requests a credit on L2. Solidity reads the new balance
   and transfers the increase to the browser. The four L2 entries are `balanceOf`,
   `mint`, `balanceOf` and `transfer`. The [module interfaces](src/interfaces/IMiniModules.sol)
   describe the calls made through EEZ.
4. The account checks that it consumed the agreed sequence and deposited all
   freshly minted tokens. It may keep an L2 balance. The factory verifies the final
   root and emits `FunctionExecuted` and `BrowserBatch`. A failed check reverts
   the whole transaction, including any deployments and the batch.

The [previous factory](https://repo.sourcify.dev/10200/0xe3b259f44f2607997c51AA082114BC2bA27aB272)
created a different account for each function. [This earlier run](https://mineez.gcd.ovh/#explorer/0xcfc368f1b0e27b1f1cea66ca22425535c5c9ca19dfff44a872cc169cde68de29)
only needed three entries because its opening balance was always zero. Use
`node web/check-examples.mjs --sourcify` to verify the original five examples.
See [how accounts differ](../docs/BUILDER.md#why-reuse-an-account).

Rollup 5 already has these contracts. Updating the website requires only a
[Compose rebuild](../docs/DOCKER_HANDOFF.md#update-an-existing-signed-installation).

### MiniGateway

The [Chiado deployment](deployments/chiado.json) uses the gateway for deposits,
swaps and ML-DSA transfers. The payment router posts wallet proxy spends.
Clients using the original gateway send it a zero-value transaction. The test faucet
mints A at deposit time. The wallet needs test gas and gives no token allowance.
`postSwap` submits one immediate signed L2 transaction, including transfers, swaps, releases and returns. `postAndDeposit` submits a deferred
mint and executes the deposit. `postAndSwap` submits the four deferred calls and
executes the round trip in the caller's own L1Demo. `demoFor(wallet)` predicts the
address that can be credited before the first swap.

After all calls succeed, the gateway checks the expected final EEZ root and emits
`BrowserBatch` with the original EEZ post. A failed operation reverts the entire
wallet transaction. The [Explorer](../web/README.md#reading-explorer) still displays these earlier transactions.

### MiniPayments and MiniWallet

The [Chiado payment router](https://gnosis-chiado.blockscout.com/address/0x0C6F939F793fCA9996D7274f1899Fc61A915043d)
shares rollup 5 with the original gateway. `MiniPayments.accountFor(wallet)` returns the original payment address.
The current Builder sends wallet payments to `MiniAccounts.accountFor(wallet)`. `pay` and `topUpPair` can only spend from
`accountFor(msg.sender)`. The router deploys that account on the first spend
using [CREATE2](https://eips.ethereum.org/EIPS/eip-1014). It has no privileged
access to the vault or other balances.

The proxy calls the EEZ ledger proxy as itself, so EEZ matches the L2 source
against the correct wallet's account. `pay` consumes one transfer. `topUpPair`
reads three balances, calculates and pays two shortfalls within the wallet's
spending cap, then checks three balances. See the [settlement rules](../SPEC.md#wallet-proxy-payments)
and [finalized receipts](../web/README.md#finalized-chiado-example).

For the live router, [tools/payments.py](../tools/payments.py) uses the
[deterministic deployment proxy](https://github.com/Arachnid/deterministic-deployment-proxy).
The public manifest records the router address, the account init code hash and the
SHA-256 of the deployed router runtime. Run `node web/check-payments.mjs` from the
repository root to verify the payment example with no private key. The public
router is already deployed.

### MiniVault

- `constructor(address initializer)`.
- `initialize(address eez, uint64 rollupId)`: can be called once, only by `initializer`. It also creates
  the BRIDGE module's CrossChainProxy and stores it in `bridgeProxy`.
- L2→L1. Only `bridgeProxy` may call these
  (`msg.sender == EEZ.computeCrossChainProxyAddress(0x…0E0001, rollupId)`):
  - `release(address token, address to, uint256 amount) returns (bool)`: returns ABI `true`.
  - `releaseToProxy(address token, address l2Account, uint256 amount) returns (bool)`: sends to
    `l2Account`'s proxy and creates the proxy if it does not exist yet.
  - `pull(address token, address l2Account, uint256 amount) returns (uint256)`: calls `transferFrom` on
    `l2Account`'s proxy and returns `amount`.
- L1→L2. Anyone may call these. Each makes exactly ONE top-level cross-chain call, with source = vault:
  - `deposit(address token, uint256 amount, address l2Recipient)`: pulls from `msg.sender`, then calls
    `BRIDGE.mint(token, l2Recipient, amount)`.
  - `withdraw(address token, uint256 amount, address to)`: calls `BRIDGE.burn(token, msg.sender, amount)`,
    then transfers the tokens to `to`.
- Views: `eez()`, `rollupId()`, `bridgeProxy()`, `initializer()`.
- Events:
  - `Initialized(address indexed eez, uint64 indexed rollupId, address bridgeProxy)`
  - `Released(address indexed token, address indexed to, uint256 amount)`
  - `ReleasedToProxy(address indexed token, address indexed l2Account, address proxy, uint256 amount)`
  - `Pulled(address indexed token, address indexed l2Account, address proxy, uint256 amount)`
  - `Deposited(address indexed token, address indexed from, address indexed l2Recipient, uint256 amount)`
  - `Withdrawn(address indexed token, address indexed l2From, address indexed to, uint256 amount)`
- Errors: `NotInitializer`, `AlreadyInitialized`, `NotInitialized`, `InvalidConfig`, `NotBridge`,
  `ZeroAmount`, `ZeroAddress`, `TransferAmountMismatch(uint256 expected, uint256 received)`
  (fee-on-transfer tokens are rejected), `L2CallFailed`.
- Safety: every mutating function is `nonReentrant` (transient guard). Tokens are moved with SafeERC20.
  A `deposit` or `withdraw` with no matching posted entry reverts as a whole, because the proxy call
  reverts with `ExecutionNotInCurrentBlock(rid)` or `ExecutionNotFound()`. If the L2 rejects the call
  (the entry has `success = false`), the vault call reverts with the L2's `Error(string)` data.

### MiniAMM

- `constructor(address tokenA, address tokenB)`. The tokens are sorted into `token0 < token1`.
- `addLiquidity(uint256 amount0Desired, uint256 amount1Desired) returns (uint256 amount0, uint256 amount1, uint256 minted)`.
  Amounts are in token0/token1 order.
- `swapExactIn(address tokenIn, uint256 amountIn, uint256 minOut, address to) returns (uint256 amountOut)`
- `getAmountOut(address tokenIn, uint256 amountIn) view returns (uint256)`. The formula is
  `out = in·997·rOut / (rIn·1000 + in·997)`.
- Views: `token0()`, `token1()`, `reserve0()`, `reserve1()`, `shares(address)`, `totalShares()`.
- Events:
  - `LiquidityAdded(address indexed provider, uint256 amount0, uint256 amount1, uint256 shares)`
  - `Swap(address indexed sender, address indexed tokenIn, uint256 amountIn, uint256 amountOut, address indexed to)`
- Errors: `InsufficientOutput(uint256 amountOut, uint256 minOut)`, `InvalidToken`, `ZeroAmount`,
  `InsufficientLiquidity`.

### L1Demo (owner-only)

- `constructor(MiniVault vault, MiniAMM amm, address owner)`.
- `roundTrip(address tokenA, address tokenB, uint256 amount, uint256 minOut) returns (uint256 l2BalanceABefore, uint256 amountOut, uint256 l2BalanceBAfter)`.
  It makes these top-level L1→L2 calls, in order, so the composer must post 4 deferred entries in this order:
  1. `LEDGER.balanceOf(tokenA, demo)`, source = demo, root unchanged.
  2. `BRIDGE.burn(tokenA, demo, amount)`, source = vault.
  3. `BRIDGE.mint(tokenB, demo, amountOut)`, source = vault. `amountOut` is the output of the L1 swap.
  4. `LEDGER.balanceOf(tokenB, demo)`, source = demo, root unchanged.
- `fund(address token, uint256 amount)`: one call, `BRIDGE.mint(token, demo, amount)`.
- `drain(address token, uint256 amount, address to)`: one call, `BRIDGE.burn(token, demo, amount)`.
- `ledgerProxy() view returns (address)`. The proxy is created lazily on the first `roundTrip`.
- Event: `RoundTrip(address indexed tokenA, address indexed tokenB, uint256 amountIn, uint256 l2BalanceABefore, uint256 amountOut, uint256 l2BalanceBAfter)`.
- Error: `NotOwner`, `InsufficientL2Balance(uint256 balance, uint256 needed)`.

Why the demo is owner-only: the L2 identifies every L1→L2 call by its L1 `msg.sender`. That means the
L2 balance that `roundTrip` moves belongs to the demo contract itself. Splitting that one L2 balance
between several L1 users would need share accounting on L1, which duplicates the ledger. Instead, the
contract is its owner's "L1 smart account on L2". The owner funds it with `fund`, or with any L2
transfer or deposit naming the demo address, and empties it with `drain`. Only the owner can spend the
balance, or use the deferred entries the owner's composer posted for it.

`IMiniLedger.balanceOf` is deliberately declared without `view`. A `view` call compiles to
STATICCALL, and the proxy routes STATICCALLs to `staticCrossChainCall` (static entries), which
MinEEZ v1 does not produce. L1 callers must call `balanceOf` with a plain CALL.

## Deployment

Rollup 5 and its gateway are live on Chiado. See [the receipts](../docs/chiado-receipts.json)
and [the read-only checks](../README.md#operator-runbook-for-chiado). The commands below
create a separate deployment. For the existing deployment, the operator wrapper
`tools/chiado.py` read the rollup ID from the mined registration before initializing
the vault and deploying the gateway. It used solc 0.8.34, Osaka and no bytecode hash.

**Choice: two phases (no address prediction).** The L2 genesis state commits to the vault address,
and the rollup id only exists after registration. Phase 1 deploys everything that does not depend on
the root. The operator then computes the genesis root from the vault address. Phase 2 registers the
rollup and initialises the vault.

Use the proxy address of the EEZ registry. The default is the Chiado devnet registry
`0x3b1d212f8f352c2d9334733aa31cf7546f15c239`. Use a Foundry keystore or hidden interactive
prompt. The Solidity scripts require only public addresses. The broadcaster of phase 2
must be the Rollup owner AND the vault initializer. Both default to
the phase-1 broadcaster, so use the same account for both phases.

```bash
cd contracts
export RPC=https://rpc.chiadochain.net
# 1. Phase 1: vault (uninitialised), tokens, AMM + liquidity, L1Demo, ECDSAProofSystem, Rollup manager proxy
PROOF_SIGNER=0x<prover/signer address> VKEY=0x<nonzero bytes32> \
  [EEZ=0x…] [ROLLUP_OWNER=…] [ROLLUP_UPGRADE_OWNER=…] [DEMO_OWNER=…] [LIQ_A=…] [LIQ_B=…] \
  forge script script/Deploy.s.sol:DeployApp --rpc-url $RPC --account deployer --broadcast --slow
#    → deployments/deployments.json with "phase": "deployed", "vault": …, "rollupId": 0

# 2. Off-chain: build the L2 genesis state with config.vault_l1 = .vault and compute its root
#    (Rust: mini-stf canonical encoding → keccak256). Example:
VAULT=$(jq -r .vault deployments/deployments.json)
INITIAL_ROOT=0x<root from the Rust tool for vault $VAULT>

# 3. Phase 2: registerRollup(manager, INITIAL_ROOT) + vault.initialize(eez, rollupId)
INITIAL_ROOT=$INITIAL_ROOT \
  forge script script/Deploy.s.sol:RegisterAndInit --rpc-url $RPC --account deployer --broadcast --slow
#    → deployments.json completed: "phase": "registered", rollupId, registrationBlock, initialRoot,
#      bridgeProxy, ledgerProxy

# 4. (optional) exact registration block from the receipt or event:
cast logs --address $(jq -r .eez deployments/deployments.json) \
  'RollupCreated(uint64 indexed,address indexed,bytes32)' $(cast to-uint256 $(jq -r .rollupId deployments/deployments.json)) \
  --from-block $(jq -r .registrationBlock deployments/deployments.json) --rpc-url $RPC
```

`DEPLOYMENTS_FILE` overrides the output path. It must be under `./deployments`, per `fs_permissions`.
`deployments.json` contains: `phase`, `chainId`, `eez`, `proxyInitCodeHash` (read from the chain),
`deployer`, `vault`, `tokenA`, `tokenB`, `amm`, `l1Demo`, `demoOwner`, `proofSystem`, `proofSigner`,
`vkey`, `rollupManager`, `rollupManagerImplementation`, `rollupManagerProxyAdmin`, `rollupOwner`,
`bridgeModule`, `ledgerModule`, `rollupId`, `registrationBlock`, `initialRoot`, `bridgeProxy`,
`ledgerProxy`.

`registrationBlock` is the block the script simulated against, so it is a lower bound. The
transaction usually lands 1 block later (on an Anvil fork: recorded 24403379, mined 24403380). That
makes it a safe start block for follower log scans. Use step 4 for the exact block.

**Always use `proxyInitCodeHash` from the chain.** The live registry's `PROXY_INIT_CODE_HASH` is
`0x77efe20d…a05741`. A local compile of `CrossChainProxy` produces a different hash, because the
creation code embeds the compiler metadata hash. The proxy bytecode itself is identical.

Both phases were rehearsed end to end on an Anvil fork of Chiado (live registry, rollup id 5 assigned
in the fork).

## Tests

- [Functions.t.sol](test/Functions.t.sol) checks execution order, account identity, bytecode binding
  and rollback on a mismatch.
- `test/Payments.t.sol` checks wallet authority, recipient and amount binding,
  consumption order, the spend cap and atomic rollback of failed checks.
- `test/Flows.t.sol` (`FlowsLocalTest`): flows A and B, negative cases, and a combined batch. EEZ runs
  behind `EEZProxy`, with the reference `Rollup` manager and an `ECDSAProofSystem`. Batches are signed
  over a public-input hash that the test recomputes exactly like `EEZ._verifyProofSystemBatch`.
- `test/Unit.t.sol`: vault access control, initialisation and inventory; AMM math (fuzzed k-invariant),
  faucet cap.
- `test/Fork.t.sol`: `FlowsForkTest` re-runs every flow against the live registry with a freshly
  registered rollup. `ForkCompatTest` checks that the proxy bytecode matches modulo metadata, and logs
  the implementation diff.
- `test/helpers/MiniBase.sol`: Solidity reference for everything mini-codec must reproduce: call hash,
  rolling-hash seed and `CALL_BEGIN`/`CALL_END`, entry layout, public-input hash.

Note: the solc metadata of these builds contains absolute paths. That is harmless for deployment but
relevant for explorer verification.
