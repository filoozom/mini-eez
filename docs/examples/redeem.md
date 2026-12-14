# Withdraw existing A

[Open in Builder](https://mineez.gcd.ovh/#builder/redeem) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Requires 0.5 A in your wallet’s L2 account. Your wallet receives 0.5 A as a test ERC-20 on Chiado.

[Inspect this run without a wallet](https://mineez.gcd.ovh/#explorer/0x940ba2dac6ffc8ae25a5ce599da7d4ceb6e38ae1825dcac6c09ca6cbd522b3dd) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x940ba2dac6ffc8ae25a5ce599da7d4ceb6e38ae1825dcac6c09ca6cbd522b3dd)

## Who can spend next?

Your connected Chiado wallet controls the ERC-20 directly on L1. It can transfer it on Chiado without another MinEEZ transaction.

## Run it

Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.

```solidity
function executeCrossChain() {
  uint256 held = l2.balanceOf(A, msg.sender);
  require(held >= ONE / 2, "Keep at least 0.5 A first");
  l1.withdraw(A, ONE / 2);
}
```

Inside the function, `msg.sender` and `walletProxy` both mean your wallet’s reusable L2 account. `browser` is your local ML-DSA account.

## Follow the calls

1. **Read the wallet’s L2 balance** (L1 → L2)

   Solidity asks the MinEEZ ledger for the balance of msg.sender. That is your reusable wallet account on L2.

2. **Check for at least 0.5 A** (L1)

   The function stops if the balance is too low. Review catches this before submission. Run Keep A on L2 first if you need funds.

3. **Burn 0.5 A of L2 credit** (L1 → L2)

   The vault calls the bridge through EEZ to reduce the wallet’s balance and L2 supply.

4. **Release the backing** (L1)

   The vault sends the tokens to the wallet that started the function. Both steps settle together.

## What to look for in Explorer

Find the balance read and bridge burn. The vault transfer on Chiado has the connected wallet as its recipient. L2 supply falls by 0.5 A.

## Try a variation

Change both occurrences of ONE / 2 to ONE to withdraw 1 A if the account has enough. The recipient stays fixed to your wallet.

This function can only use the wallet’s L2 balance. To withdraw from the browser account, choose MinEEZ · L2 and Withdraw to my wallet.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function, posts the batch to EEZ and executes the code. Your wallet’s account is created on first use and reused on later runs. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. You can use at most eight helper calls. Deposit everything you mint. Your source, comments and addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Spend existing A](spend.md)
