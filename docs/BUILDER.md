# Write a Solidity function on MinEEZ

Open **[Builder](https://mineez.gcd.ovh/#builder)** on a host running the [updated website](DOCKER_HANDOFF.md#update-an-existing-signed-installation). You can type a function, select a call to insert it or load an editable example. **Check code** runs the Solidity compiler in this tab, without connecting a wallet or spending gas.

![MinEEZ Solidity editor and available calls](builder.png)

## First run

1. Choose **Send 1 A**. The first two lines get a test token on Chiado and deposit it into the vault. The vault credits one A to the new account on MinEEZ.
2. The next line reads how much the account has on L2. Solidity uses that return value, `n`, as the amount to send to your browser account.
3. On a signing-enabled host, connect your Ethereum wallet on Gnosis Chiado, chain 10200. Choose **Review transaction**. Compare the expected balances, recipient, generated source and addresses with what you intended. The browser does this work before asking for a transaction signature.
4. Choose **Deploy & run on Chiado**. The wallet sends zero xDAI to [MiniFunctions](https://repo.sourcify.dev/10200/0xe3b259f44f2607997c51AA082114BC2bA27aB272) and pays test gas. One transaction deploys your Solidity contract and a single-use account, posts the batch and executes the function. A failed check rolls everything back. A mined revert still costs gas.
5. The receipt links to **Activity**. Each L2 operation has an EEZ log number and a return value. The browser checks the deployed bytecode, then submits the source to Sourcify. Source verification can be retried without another wallet approval.

```solidity
function executeCrossChain() {
  l1.mint(A, ONE);
  l1.deposit(A, ONE);

  uint256 n = l2.balanceOf(A, msg.sender);
  require(l2.transfer(A, browser, n));
}
```

**Keep secrets out of the editor.** The function, including comments and bound addresses, is published for verification. The browser uses its local ML-DSA key to identify the `browser` account. Your Ethereum wallet authorizes the factory transaction. This function needs no ML-DSA signature or allowance on your wallet. Keep the same browser profile and site data to spend tokens sent to `browser`.

## Available calls

| Expression | Result |
| --- | --- |
| `l1.mint(A, ONE)` | A Chiado faucet issues one new ERC-20 to the single-use account. |
| `l1.deposit(A, ONE)` | The vault locks the token and calls `IMiniBridge.mint` on L2. |
| `l2.balanceOf(A, msg.sender)` | The ledger returns an unsigned integer in the same transaction. Use it in arithmetic or a condition. |
| `l2.transfer(A, browser, n)` | The ledger sends `n` units of A to the browser’s L2 address and returns `true` on success. |
| `l1.withdraw(A, n)` | The vault calls `IMiniBridge.burn` on L2 and pays the released ERC-20 to the connected Chiado wallet. |

`A` and `B` are test token addresses. `ONE` is 10¹⁸ base units. Within the function, `msg.sender` is this run’s account. `browser` is the L2 address of this site's local ML-DSA key. `walletProxy` is the L2 address controlled by your regular Chiado wallet across browsers. Sending to either address leaves the tokens on L2. **Withdraw** moves the underlying test ERC-20 to your wallet on Chiado. For existing balances use **Transfer** or **[Move between layers](https://mineez.gcd.ovh/#layers)**.

The [L2 Solidity interfaces](../contracts/src/interfaces/IMiniModules.sol) describe two native Rust modules. The ledger at `0xE0002` accepts `transfer` and `balanceOf`. The bridge at `0xE0001` accepts `mint` and `burn` only from the vault. Their L1 proxies are listed under **L2 contract interfaces** in the editor. A balance read consumes a prepared EEZ entry. Declaring it `view` would issue a static call, which this rollup does not serve.

## How the code runs

- The editor supplies constants and helper libraries around a Solidity [free function](https://docs.soliditylang.org/en/latest/contracts.html#functions). The exact text sits in `Function.sol`. A single-use `CrossChainDemo.executeCrossChain()` calls it. The compiler is [Solidity 0.8.34](https://binaries.soliditylang.org/wasm/list.json), pinned by SHA-256 and served from this website. The compiler only receives public source files.
- During review the browser executes the compiled runtime locally in the EVM. Its calls into the account are answered using the actual Rust state machine and the replayed state. This determines the branch taken, call arguments and expected results. Only the typed intent, creation hash and witness go to the server. A trusted test attester verifies the permitted L2 transition and signs the EEZ digest.
- The [factory](../contracts/src/MiniFunctions.sol) binds a new account address to the wallet, nonce and creation bytecode. The [account](../contracts/src/MiniFunctionAccount.sol) deploys that bytecode and invokes the resulting contract. It checks all calls in order and restricts spending to new tokens. EEZ supplies each prepared return value through a proxy while Solidity is executing on Chiado.
- The editor accepts one function with local calculations, conditions and up to eight executed helper calls including the faucet. Use at least one L2 call. Each amount must fit within 1,000,000 tokens. The source limit is 4,096 bytes and creation code is limited to 8 KiB. No arbitrary external calls, assembly, contract creation or unspent tokens are allowed in the editor. Anyone can submit different bytecode to the public factory outside the editor. Its account independently enforces the restricted operations.
- The published batch uses calldata. The website replays the calls and checks consumption logs against the batch. The registry trusts the registered ECDSA test attester. Source verification checks deployed code and is separate from L2 consensus.

## Reproduce the public run

[Transaction in block 24,466,017](https://gnosis-chiado.blockscout.com/tx/0x5d7059d57c76e02896ed31cc0d31253b08a4299bb16b90a6c3e07b9a2d02893c) · [Activity](https://mineez.gcd.ovh/#activity/0x5d7059d57c76e02896ed31cc0d31253b08a4299bb16b90a6c3e07b9a2d02893c) · [Function source](https://repo.sourcify.dev/10200/0xBAec50438c665fA0D7dd6972Ac5db1C156E6bd72) · [Account source](https://repo.sourcify.dev/10200/0xaDfb52768dCc9b706b2041c135828902B7b6Af4A)

The **Check funds** example asks whether the two L2 accounts together hold at least one A. The first read returned 0 A from the wallet proxy at EEZ log 2. That made Solidity take the branch, read the browser account at EEZ log 7 and check its 1 A. The contract executed on Chiado and left both balances and the root unchanged. If your wallet proxy already has one A the second read is skipped. With less than one A in total the check fails during review.

Open **See Check funds on Chiado** in Builder, then **View Function.sol from Sourcify** in Activity. The browser requests the verified file on demand and compares the deployed runtime hash with the factory event. [See the receipt and source together](function-receipt.png).

```solidity
function executeCrossChain() {
  uint256 held = l2.balanceOf(A, walletProxy);
  if (held < ONE) {
    uint256 extra = l2.balanceOf(A, browser);
    require(extra >= ONE - held, "Need one A in total");
  }
}
```

From a checkout with Node 22+, run the following command. It fetches the pinned compiler on first use, rebuilds the exact example using [its public addresses](chiado-function.json), compares creation and runtime bytes, replays the receipt, checks the balances and reads Sourcify’s verification records. It uses no key and sends no transactions.

```bash
node web/check-function.mjs --sourcify
```

**Split 2 A** and **Withdraw 1 B** also run in the integration suite. A deposit followed by a full withdrawal can change the root even when the final balance is zero. The trie preserves a zero-balance record for the new account.

## Earlier fixed-plan demo

This older transaction used the original plan interpreter. Its receipt remains readable in Activity. The [verified factory](https://repo.sourcify.dev/10200/0xE1aBC70cA8b87eB37c1bd82858b7351DCd2B13A3) deployed [this verified contract](https://repo.sourcify.dev/10200/0x2e8F9F8c95C22635F2DE6418EACfA56AE176205E) in [block 24,465,649](https://gnosis-chiado.blockscout.com/tx/0xade3ae1e50d302cc589326b6f7942e2f4d8f2faa46385c7190b235250c3918cf). The contract used the public Chiado faucet to mint 1 A. Five EEZ calls followed within that transaction.

| EEZ log | Action | Result |
| --- | --- | --- |
| 5 | Deposit via the vault | The contract received 1 A on L2 |
| 10 | Read the contract balance | 1 A |
| 15 | Send to the browser account | 1 A transferred |
| 19 | Read the recipient balance | 1 A |
| 24 | Read the contract balance | 0 A |

The ML-DSA account then [moved 0.25 A to its EEZ proxy on Chiado](https://gnosis-chiado.blockscout.com/tx/0xbd9a692603e091c2edef4f95857c63e0ae171671272631391a7d9334a373f612) and [brought it back](https://gnosis-chiado.blockscout.com/tx/0x0cf2141e577d6324db1f79bd1c655b05b4fb2e16b3f2faa2fea24a3a9e7e0ccf). Use [Move between layers](https://mineez.gcd.ovh/#layers) to try it. Losing the browser key loses control on both layers.
