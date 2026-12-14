# Write a Solidity function on MinEEZ

[Open Builder](https://mineez.gcd.ovh/#builder) · [See the editor](builder.png) · [Preview a guide](guide.png) · [Explore a real deposit and transfer](https://mineez.gcd.ovh/#explorer/0xcfc368f1b0e27b1f1cea66ca22425535c5c9ca19dfff44a872cc169cde68de29)

New to MinEEZ? [Read what the rollup does](ROLLUP.md) or [compare the two spending paths and the resulting balances](https://mineez.gcd.ovh/#stf). To use your ML-DSA balance, choose [MinEEZ · L2](NATIVE.md).

Start with [Send to an ML-DSA account](examples/send.md). You can inspect every example, read the deployed source and compile changes without a wallet. To publish your own run, use a signing-enabled host and a browser wallet with test xDAI on Gnosis Chiado, chain 10200.

To start from scratch, type below `// Write code here`. The comment stays until you edit it. Each line starts two spaces inside the fixed braces. **Enter** keeps the current indentation and adds a level inside a block. **Tab** and **Shift + Tab** adjust a line or selection. **Esc** then **Tab** moves focus out of the editor. Open **Shortcuts** for undo, commenting and moving lines.

## First run

1. Choose **Send to an ML-DSA account** to load the code. **Guide** opens the walkthrough. Only the body is editable. **Copy function** includes the signature and both outer braces.
2. Choose **Check code**. Solidity compiles in this browser. Compiling does not read your wallet or submit anything.
3. Choose **Connect & review**, or **Review transaction** if connected. Compare the recipient with the ML-DSA address under the editor. Review runs the code locally against the current L2 state to find the required calls and expected results.
4. Choose **Deploy & run on Chiado**. Your wallet posts one transaction to the [factory](https://repo.sourcify.dev/10200/0xe3b259f44f2607997c51AA082114BC2bA27aB272). It sends zero xDAI with the call. You pay test gas. Source, comments and addresses become public.
5. Open **Trace in Explorer**. Compare the L1 receipt with the L2 results, then expand **View Function.sol from Sourcify** to read the verified code. Retrying source verification does not send another transaction.

```solidity
function executeCrossChain() {
  l1.mint(A, ONE);
  l1.deposit(A, ONE);

  uint256 n = l2.balanceOf(A, msg.sender);
  require(l2.transfer(A, browser, n));
}
```

The faucet mints an ERC-20 on Chiado. The vault locks it and credits the temporary account on L2. The ledger reports the new balance to the Solidity function. Its next line spends exactly the amount returned. A failure at any point rolls back the transaction. A mined revert still costs gas.

## Who controls the balance?

The **first two examples differ only in the final recipient**. Replace `browser` with `walletProxy` to change who can spend next. In both cases the vault backs the credit and the tokens stay on MinEEZ.

| Example and complete guide | L2 entries | Final result | See it on Chiado |
| --- | ---: | --- | --- |
| [Send to an ML-DSA account](examples/send.md) | 3 | Browser key controls 1 A on L2 | [24,466,763](https://gnosis-chiado.blockscout.com/tx/0xcfc368f1b0e27b1f1cea66ca22425535c5c9ca19dfff44a872cc169cde68de29) |
| [Keep it in my wallet proxy](examples/proxy.md) | 3 | Chiado wallet controls 1 A on L2 | [24,466,764](https://gnosis-chiado.blockscout.com/tx/0x1f955900c5019d62d79a0e564c47850c9a4194620097d88943fd1c9484e1489d) |
| [Split between both accounts](examples/split.md) | 5 | Each account gains 1 A | [24,466,765](https://gnosis-chiado.blockscout.com/tx/0xce2e372f57648b4c50ce018fcff8c9d680ae4dc7108e8ce68d4a7924ab782598) |
| [Withdraw to Chiado](examples/withdraw.md) | 4 | Wallet receives an actual 1 B ERC-20 on L1 | [24,466,766](https://gnosis-chiado.blockscout.com/tx/0x44128232f4aa54f84dfcd1cfd6c3b18cb127e92a13af7f0832172e7ca573f052) |
| [Check available funds](examples/check.md) | 1 or 2 | Tests for 1 A across the accounts. No transfer. | [24,466,017](https://gnosis-chiado.blockscout.com/tx/0x5d7059d57c76e02896ed31cc0d31253b08a4299bb16b90a6c3e07b9a2d02893c) |

- **ML-DSA.** Receiving tokens requires no signature from the recipient. The recipient can later authorize an L2 transfer using only the browser key. A publisher includes the signed transaction in a batch on Chiado. [See the separate transfer](https://mineez.gcd.ovh/#explorer/0x8b7dad561ee87415dc89fdd1819f7b0654352a40faa62ef1403f69de370c42e1) where the demo key sent its 2 A from the first and third runs to the proxy. The L2 signature is distinct from the L1 gas payment.
- **Wallet proxy.** The payment router derives a stable proxy for the wallet calling the factory. Every spend from this proxy requires a cross-chain instruction from that wallet on L1. [See a proxy payment](https://mineez.gcd.ovh/#explorer/0xd96ecdf2d682e345acb01fc7661f7d2c75e2276ad8169249c63ade4a24513748) of 0.05 A. That earlier transaction spent an existing L2 balance through the router.
- **Withdrawal.** The vault burns the corresponding L2 credit and releases an ERC-20 on Chiado. The holder can spend it on L1 independently of MinEEZ.

Inside `executeCrossChain`, `msg.sender` is the **single-use run account**. Use it to read the newly deposited amount. At the factory entry point, `msg.sender` is the **calling wallet**. `walletProxy` is the address the payment router derives for that wallet. Sending to the wallet’s raw Ethereum address bypasses that mapping.

**Key lifetime.** The browser creates a random ML-DSA-44 key for this wallet, site and browser profile. Compare the full address and choose **Check key** to verify it locally. Clearing storage can permanently lock you out. Your Ethereum wallet cannot regenerate this key. Another profile gets a new ML-DSA account and retains the same wallet proxy.

## What EEZ does during one run

The browser compiles Solidity, executes it locally for review and prepares a batch of L2 inputs and results. The test attester verifies the proposed transition against a partial state witness and signs the batch digest with ECDSA. The browser checks that signature before requesting wallet approval.

In **one L1 transaction**, the factory creates an account and your function contract, posts the prepared batch to EEZ, then runs the function. Calls through the L1 proxies must match the prepared entries in order. Solidity uses each returned value immediately. The full batch travels in calldata. There are no blobs or production validity proofs on this deployment.

**One successful run adds one batch.** The explorer counts batches from the configured gateway events. One batch can contain several L2 entries. Each consumed result has its own EEZ log. These calls share the L1 transaction. A read can advance the batch count without changing the state root, which is the fingerprint of the ledger state.

[![Explorer showing both returned balances, the Chiado receipt and verified source](function-receipt.png)](https://mineez.gcd.ovh/#explorer/0x5d7059d57c76e02896ed31cc0d31253b08a4299bb16b90a6c3e07b9a2d02893c)

## Available calls

| Code | Effect |
| --- | --- |
| `l1.mint(A, ONE)` | The test faucet creates 1 A for the run account on L1. This consumes no L2 entry. |
| `l1.deposit(A, ONE)` | The account approves the vault. The vault locks 1 A and calls `IMiniBridge.mint` on L2. |
| `l2.balanceOf(A, msg.sender)` | The ledger returns an unsigned integer in the same transaction. Use it in arithmetic or a condition. |
| `l2.transfer(A, browser, n)` | The ledger sends `n` base units of A to the browser’s L2 address and returns `true` on success. |
| `l1.withdraw(A, n)` | The vault calls `IMiniBridge.burn` on L2 and pays the released ERC-20 to the calling wallet. |

`A` and `B` are test token addresses. `ONE` is 10¹⁸ base units. The [L2 interfaces](../contracts/src/interfaces/IMiniModules.sol) describe two Rust modules. The ledger at `0xE0002` accepts transfers and reads. The bridge at `0xE0001` accepts mints and burns from the vault. A balance read consumes a prepared EEZ entry, which requires a normal call.

The editor supports arithmetic, conditions and up to eight executed helper calls, including the faucet. Include at least one L2 call. Spend only fresh tokens and finish with an empty run account. The helpers cannot debit existing balances. Each amount is capped at 1,000,000 tokens. The source limit is 4,096 bytes and creation code is limited to 8 KiB. The public factory independently checks the operations the deployed function asks its account to perform.

## Reproduce the public runs

From the repository root with Node 22+, run these read-only checks. They use the pinned Solidity compiler, finalized Chiado data and Sourcify. They require no key.

```bash
node web/check-examples.mjs --sourcify
node web/check-function.mjs --sourcify
```

The [five-guide check](../web/check-examples.mjs) compares the creation and deployed bytecode, EEZ roots, return values, transfer logs and the two spending paths. The [dedicated balance check](../web/check-function.mjs) inspects the branch that read 0 A and then 1 A. See the [example receipts](chiado-examples.json), [balance check](chiado-function.json) and [earlier payment examples](chiado-payments.json).

## Earlier fixed-plan demo

This older transaction used the original plan interpreter. Its receipt remains readable in Explorer. The [verified factory](https://repo.sourcify.dev/10200/0xE1aBC70cA8b87eB37c1bd82858b7351DCd2B13A3) deployed [this verified contract](https://repo.sourcify.dev/10200/0x2e8F9F8c95C22635F2DE6418EACfA56AE176205E) in [block 24,465,649](https://gnosis-chiado.blockscout.com/tx/0xade3ae1e50d302cc589326b6f7942e2f4d8f2faa46385c7190b235250c3918cf). The contract used the public Chiado faucet to mint 1 A. Five EEZ calls followed within that transaction.

| EEZ log | Action | Result |
| --- | --- | --- |
| 5 | Deposit via the vault | The contract received 1 A on L2 |
| 10 | Read the contract balance | 1 A |
| 15 | Send to the browser account | 1 A transferred |
| 19 | Read the recipient balance | 1 A |
| 24 | Read the contract balance | 0 A |

The ML-DSA account then [moved 0.25 A to its EEZ proxy on Chiado](https://gnosis-chiado.blockscout.com/tx/0xbd9a692603e091c2edef4f95857c63e0ae171671272631391a7d9334a373f612) and [brought it back](https://gnosis-chiado.blockscout.com/tx/0x0cf2141e577d6324db1f79bd1c655b05b4fb2e16b3f2faa2fea24a3a9e7e0ccf). This historical path put the L1 token under the ML-DSA key’s control. The current [withdrawal example](examples/withdraw.md) pays the calling Chiado wallet directly.
