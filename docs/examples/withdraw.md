# Withdraw to Chiado

[Open in Builder](https://mineez.gcd.ovh/#builder/withdraw) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Your connected wallet receives 1 test B as an ERC-20 on Chiado. Neither of your two L2 accounts gains a token.

[Inspect this run without a wallet](https://mineez.gcd.ovh/#explorer/0x44128232f4aa54f84dfcd1cfd6c3b18cb127e92a13af7f0832172e7ca573f052) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x44128232f4aa54f84dfcd1cfd6c3b18cb127e92a13af7f0832172e7ca573f052)

## Who can spend next?

You can spend the withdrawn B on Chiado with your Ethereum wallet. It no longer needs an EEZ call to move on L1. To hold tokens on L2 under the same wallet’s control, use the proxy example.

## Run it

Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.

```solidity
function executeCrossChain() {
  l1.mint(B, ONE);
  l1.deposit(B, ONE);

  uint256 n = l2.balanceOf(B, msg.sender);
  require(n == ONE, "Expected one B");
  l1.withdraw(B, n);
  require(l2.balanceOf(B, msg.sender) == 0);
}
```

Inside the function, `msg.sender` is the temporary account. `browser` is your local ML-DSA account. `walletProxy` is the L2 address controlled by your Chiado wallet.

## Follow the calls

1. **Mint and deposit 1 B** (L1 → L2)

   The faucet mints 1 B to the new account. The vault locks it and credits the corresponding L2 balance.

2. **Check the deposit** (L2 → L1)

   The ledger must return exactly 1 B. Otherwise the transaction reverts.

3. **Withdraw the full balance** (L2 → L1)

   The vault asks the bridge to burn the L2 credit. It then transfers the backed test B to the wallet that started this run.

4. **Verify the burn** (L2 → L1)

   A final balance read must return zero. The vault and L2 supply finish at their starting totals.

## What to look for in Explorer

Four L2 entries show a credit, a read, a burn and a second read. The Chiado receipt shows a token transfer out of the vault. A stored zero balance can change the state root even when supply ends unchanged.

## Try a variation

To try the same round trip with token A, replace every B with A. Check that the asset is consistent across the deposit, reads and withdrawal.

This example withdraws the token minted in this run. It cannot withdraw your existing ML-DSA or proxy balance.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function and its single-use account, posts the batch to EEZ and executes the code. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. Only new faucet tokens can be spent in Builder. Your source, comments and bound addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Keep it in my wallet proxy](proxy.md)
