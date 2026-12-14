# Check available funds

[Open in Builder](https://mineez.gcd.ovh/#builder/check) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Check for at least 1 A across your two L2 accounts. No tokens move. A successful run still posts one batch.

[Inspect this run without a wallet](https://mineez.gcd.ovh/#explorer/0xa9e175de06fa4125ff0e2f9fecba6bb2da7c647e296ac02cf70b6734b3971bc4) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0xa9e175de06fa4125ff0e2f9fecba6bb2da7c647e296ac02cf70b6734b3971bc4)

## Who can spend next?

Neither account changes control. The function can read both balances. Only the ML-DSA key can spend the browser balance.

## Run it

Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.

```solidity
function executeCrossChain() {
  uint256 held = l2.balanceOf(A, walletProxy);
  if (held < ONE) {
    uint256 extra = l2.balanceOf(A, browser);
    require(extra >= ONE - held, "Need one A in total");
  }
}
```

Inside the function, `msg.sender` and `walletProxy` both mean your wallet’s reusable L2 account. `browser` is your local ML-DSA account.

## Follow the calls

1. **Read the wallet’s L2 balance** (L1 → L2)

   Solidity asks the MinEEZ ledger for the balance of msg.sender. That is your reusable wallet account on L2.

2. **Decide whether a second read is needed** (L1)

   If the wallet already holds 1 A, Solidity skips the second call. Otherwise it calculates the shortfall.

3. **Read the browser balance if needed** (L1 → L2)

   The second read must cover the shortfall. Review reports an error if both balances together are too low.

## What to look for in Explorer

Find one or two balance reads and an unchanged state root. Each call returns its result to Solidity before the function continues.

## Try a variation

Change both uses of ONE to 2 * ONE. Review the result without sending a transaction.

A read can still cost gas when you publish it. Use the balances displayed in Builder for a free check.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function, posts the batch to EEZ and executes the code. Your wallet’s account is created on first use and reused on later runs. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. You can use at most eight helper calls. Deposit everything you mint. Your source, comments and addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Keep A on L2](proxy.md)
