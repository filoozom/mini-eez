# Write a Solidity function on MinEEZ

[Open Builder](https://mineez.gcd.ovh/#builder) · [See the editor](builder.png) · [Preview a guide](guide.png) · [Explore a real deposit and transfer](https://mineez.gcd.ovh/#explorer/0x36d289155f1c464a4b81d1cc015c47482d0d6c86cd2ff79a94568158568e51f7)

New to MinEEZ? [Read what the rollup does](ROLLUP.md) or [compare the two spending paths and the resulting balances](https://mineez.gcd.ovh/#stf). To use your ML-DSA balance, choose [MinEEZ · L2](NATIVE.md).

Start with [Send to an ML-DSA account](examples/send.md). You can inspect every example, read the deployed source and compile changes without a wallet. To publish your own run, use a signing-enabled host and a browser wallet with test xDAI on Gnosis Chiado, chain 10200.

To start from scratch, type below `// Write code here`. The comment stays until you edit it. Each line starts two spaces inside the fixed braces. **Enter** keeps the current indentation and adds a level inside a block. **Tab** and **Shift + Tab** adjust a line or selection. **Esc** then **Tab** moves focus out of the editor. Open **Shortcuts** for undo, commenting and moving lines.

## First run

1. Choose **Send to an ML-DSA account** to load the code. **Guide** opens the walkthrough. Only the body is editable. **Copy function** includes the signature and both outer braces.
2. Choose **Check code**. Solidity compiles in this browser. Compiling does not read your wallet or submit anything.
3. Choose **Connect & review**, or **Review transaction** if connected. Compare the recipient with the ML-DSA address under the editor. Review runs the code locally against the current L2 state to find the required calls and expected results.
4. Choose **Deploy & run on Chiado**. Your wallet posts one transaction to the [factory](https://repo.sourcify.dev/10200/0xC6A0d5FC10C71B2b46fb5961893f46bF093a7cb0). It sends zero xDAI with the call. You pay test gas. Source, comments and addresses become public.
5. Open **Trace in Explorer**. Compare the L1 receipt with the L2 results, then expand **View Function.sol from Sourcify** to read the verified code. Retrying source verification does not send another transaction.

```solidity
function executeCrossChain() {
  uint256 start = l2.balanceOf(A, msg.sender);
  l1.mint(A, ONE);
  l1.deposit(A, ONE);

  uint256 added = l2.balanceOf(A, msg.sender) - start;
  require(l2.transfer(A, browser, added));
}
```

The function saves your starting balance. The faucet mints a test ERC-20 on Chiado and the vault locks it. MinEEZ credits your wallet’s L2 account. The next read sees the deposit immediately. If you held 10 A at the start, the function now sees 11 A and sends just the increase, 1 A, to the browser. You keep the other 10 A. A failure rolls back the transaction. A mined revert still costs gas.

## Why reuse an account

[![How one reusable account spends across three real functions](reuse-account.png)](https://mineez.gcd.ovh/#stf/account)

A **persistent Builder account** is the address your Chiado wallet uses on the MinEEZ ledger. The site calls it **My Chiado wallet on L2**. You keep the same wallet and key. You can close the tab, switch browsers or edit your function and still control that balance. Each function gets its own new contract. Its permission to make calls ends when that run ends.

[Compare the three runs without connecting a wallet](https://mineez.gcd.ovh/#stf/account) or try the functions in sequence. In the public example, the wallet started with 0 A on L2 and the demo browser already had 1 A. Compare **Wallet on L2** and **Function** in each receipt. All three used [the same account](https://repo.sourcify.dev/10200/0x3ab124272F2a839ceAFcE078b11130Ea97569FFb) and different code.

| Function | Wallet on L2 | Browser on L2 | Wallet on Chiado | Receipt |
| --- | ---: | ---: | --- | --- |
| [Keep A on L2](examples/proxy.md) | 0 → 1 A | 1 A | No change to A | [24,468,180](https://gnosis-chiado.blockscout.com/tx/0xdcc36a8d7dc94d50649b28f04ae4a9a1f8ca8ede307ee3628152acde9d0689b6) |
| [Spend existing A](examples/spend.md) | 1 → 0.5 A | 1 → 1.5 A | No change to A | [24,468,201](https://gnosis-chiado.blockscout.com/tx/0xfe5fd87f0e941cd99fc1cdb7c094c83ba8b66fa7d8843f7e6d508b9cdb80b49e) |
| [Withdraw existing A](examples/redeem.md) | 0.5 → 0 A | 1.5 A | Gains 0.5 A | [24,468,215](https://gnosis-chiado.blockscout.com/tx/0x940ba2dac6ffc8ae25a5ce599da7d4ceb6e38ae1825dcac6c09ca6cbd522b3dd) |

Only the first function mints and deposits. The second changes who can spend the credit. Only the third releases an ERC-20 from the vault. Each run costs test gas on Chiado.

[![One reusable account before and after the second function](spend-receipt.png)](https://mineez.gcd.ovh/#explorer/0xfe5fd87f0e941cd99fc1cdb7c094c83ba8b66fa7d8843f7e6d508b9cdb80b49e)

### Why the old Builder could see a balance but could not spend it

The ledger lets anyone read a balance. It only lets the **caller** spend its own balance. Specifying an owner in `balanceOf` changes which balance you read. There is no owner argument to `transfer`.

The [original factory](../contracts/src/MiniFunctions.sol) gave each run a fresh account derived from your wallet, a new number and the code. That address started with zero. Both the [account contract](../contracts/src/MiniFunctionAccount.sol) and the attester limited payments to that run’s new deposits and required an empty account at the end. Even when a previous run had paid 10 A to your wallet’s old proxy, a new function could only read those 10 A.

The [current factory](../contracts/src/MiniAccounts.sol) derives one [account](../contracts/src/MiniAccount.sol) per calling wallet. The contract lives on Chiado. Its address identifies your balance on L2. Each run creates a separate function that can call this account only while executing the exact reviewed operations in order. The account checks the method, token, recipient and amount. MinEEZ still checks funds. A prior function cannot return later and take more.

### What happens to earlier balances?

- **Leave them there.** The original [proxy](../contracts/src/MiniPayments.sol) only obeys the [payment router](../contracts/src/MiniPayments.sol). Its existing payment and top-up calls continue to work. A new factory cannot change who that proxy obeys.
- **Move an older balance.** If the older proxy holds A or B, Builder shows it separately. Review the amount and both L2 addresses, then approve a payment through the original router. The tokens stay on MinEEZ. The vault and total supply stay unchanged. Choose each token separately. Nothing moves automatically.
- **Spend from the browser.** The ML-DSA account is independent. A Solidity function can read its balance and pay it. Only the ML-DSA key can authorize a debit. Use [MinEEZ · L2](NATIVE.md) to send to your wallet on L2 or withdraw to Chiado.

Keeping two wallet addresses equally prominent would also work, but you would have to choose where to deposit and remember which balance each function could use. Builder defaults to the reusable address and shows the old one when it has funds. No migration of the rollup or change to its state transition rules is needed.

## Who controls the balance?

| Example and complete guide | L2 entries | Result |
| --- | ---: | --- |
| [Send to an ML-DSA account](examples/send.md) | 4 | Browser key controls 1 more A on L2 |
| [Keep A on L2](examples/proxy.md) | 3 | Chiado wallet controls 1 more A on L2 |
| [Spend existing A](examples/spend.md) | 2 | Browser gains 0.5 A from the wallet’s L2 balance |
| [Withdraw existing A](examples/redeem.md) | 2 | Chiado wallet receives 0.5 A on L1 from an earlier deposit |
| [Split between both accounts](examples/split.md) | 5 | Each account gains 1 A |
| [Deposit and withdraw B](examples/withdraw.md) | 5 | Wallet receives an actual 1 B ERC-20 on L1 |
| [Check available funds](examples/check.md) | 1 or 2 | Tests for 1 A across the accounts. No transfer. |

**ML-DSA.** A browser account can sign an L2 transfer without the holder sending an L1 transaction. Someone must still pay to publish the batch on Chiado. This website asks your connected wallet to do that. Receiving a payment requires no signature.

**Wallet on L2.** Every spend requires a cross-chain call from your wallet on Chiado. At the factory entry point, `msg.sender` is the calling wallet. Inside `executeCrossChain`, `msg.sender` and `walletProxy` both identify its reusable account. Deposits already credit this address. For L2 payments, use the displayed L2 address. A raw Ethereum address does not select the account.

**Withdrawal.** The vault burns the corresponding L2 credit and releases an ERC-20 on Chiado. The holder can spend it on L1 independently of MinEEZ.

**Key lifetime.** The browser creates a random ML-DSA-44 key for this wallet, site and browser profile. Compare the full address and choose **Check key** to verify it locally. Clearing storage can permanently lock you out. Your Ethereum wallet cannot regenerate this key. Another profile gets a new ML-DSA account and retains the same wallet proxy.

## What EEZ does during one run

The browser compiles Solidity, executes it locally for review and prepares a batch of L2 inputs and results. The test attester verifies the proposed transition against a partial state witness and signs the batch digest with ECDSA. The browser checks that signature before requesting wallet approval.

In **one L1 transaction**, the factory creates your account on first use, deploys your function contract, posts the prepared batch to EEZ, then runs the function. Calls through the L1 proxies must match the prepared entries in order. Solidity uses each returned value immediately. The full batch travels in calldata. There are no blobs or production validity proofs on this deployment.

**One successful run adds one batch.** The explorer counts batches from the configured gateway events. One batch can contain several L2 entries. Each consumed result has its own EEZ log. These calls share the L1 transaction. A read can advance the batch count without changing the state root, which is the fingerprint of the ledger state.

[![Explorer showing both returned balances, the Chiado receipt and verified source](function-receipt.png)](https://mineez.gcd.ovh/#explorer/0x5d7059d57c76e02896ed31cc0d31253b08a4299bb16b90a6c3e07b9a2d02893c)

## Available calls

| Code | Effect |
| --- | --- |
| `l1.mint(A, ONE)` | The test faucet creates 1 A for the wallet’s account on L1. This consumes no L2 entry. |
| `l1.deposit(A, ONE)` | The account approves the vault. The vault locks 1 A and calls `IMiniBridge.mint` on L2. |
| `l2.balanceOf(A, msg.sender)` | The ledger returns an unsigned integer in the same transaction. Use it in arithmetic or a condition. |
| `l2.transfer(A, browser, n)` | The ledger sends `n` base units of A to the browser’s L2 address and returns `true` on success. |
| `l1.withdraw(A, n)` | The vault calls `IMiniBridge.burn` on L2 and pays the released ERC-20 to the calling wallet. |

`A` and `B` are test token addresses. `ONE` is 10¹⁸ base units. The [L2 interfaces](../contracts/src/interfaces/IMiniModules.sol) describe two Rust modules. The ledger at `0xE0002` accepts transfers and reads. The bridge at `0xE0001` accepts mints and burns from the vault. A balance read consumes a prepared EEZ entry, which requires a normal call.

The editor supports arithmetic, conditions and up to eight executed helper calls, including the faucet. Include at least one L2 call. Deposit all faucet tokens in the same run. You can keep an L2 balance or spend an existing one without minting. Each amount is capped at 1,000,000 tokens. The source limit is 4,096 bytes and creation code is limited to 8 KiB. The public factory independently checks the operations the deployed function asks its account to perform.

## Reproduce the public runs

From the repository root with Node 22+, run the [read-only check](../web/check-accounts.mjs). No wallet or signer is needed. It verifies all [twelve published runs](chiado-accounts.json) against finalized Chiado data. It recompiles the seven functions and compares the creation code, deployed runtime, returned values and event order. It also checks the five ML-DSA signing digests, the original proxy balance, the ERC-20 balances and each settled root. `--sourcify` adds an independent check of the public sources.

```bash
node web/check-accounts.mjs --sourcify
```

The following read-only checks cover the historical accounts, earlier functions and payment router. They require no key.

```bash
node web/check-examples.mjs --sourcify
node web/check-function.mjs --sourcify
```

The [original five-guide check](../web/check-examples.mjs) compares the creation and deployed bytecode, EEZ roots, return values, transfer logs and the two spending paths. The [dedicated balance check](../web/check-function.mjs) inspects the branch that read 0 A and then 1 A. See the [example receipts](chiado-examples.json), [balance check](chiado-function.json) and [earlier payment examples](chiado-payments.json).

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
