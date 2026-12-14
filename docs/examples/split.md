# Split between both accounts

[Open in Builder](https://mineez.gcd.ovh/#builder/split) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Your ML-DSA account and wallet proxy each gain 1 A. The Chiado vault holds both tokens. One transaction creates both credits.

## Who can spend next?

The browser key can sign the next L2 transfer of its half. The proxy’s half requires a new Chiado transaction through EEZ. Neither key can spend the other account’s funds.

## Run it

Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.

```solidity
function executeCrossChain() {
  l1.mint(A, 2 * ONE);
  l1.deposit(A, 2 * ONE);

  uint256 n = l2.balanceOf(A, msg.sender);
  l2.transfer(A, browser, n / 2);
  l2.transfer(A, walletProxy, n - n / 2);
  require(l2.balanceOf(A, msg.sender) == 0);
}
```

Inside the function, `msg.sender` is the temporary account. `browser` is your local ML-DSA account. `walletProxy` is the L2 address controlled by your Chiado wallet.

## Follow the calls

1. **Start with 2 A** (L1 → L2)

   The faucet mints 2 A. The vault locks both and credits the run account on L2.

2. **Read the deposited amount** (L2 → L1)

   Solidity stores the ledger’s answer in n. It uses this returned amount to calculate both payments.

3. **Send the first half** (L2)

   The browser account gets n / 2. Solidity rounds down to the nearest base unit.

4. **Send the remainder** (L2)

   The wallet proxy gets n - n / 2. This also handles amounts with an odd number of base units.

5. **Check the remainder** (L2 → L1)

   The final read must return zero. If any call or check fails, both payments and the deposit revert together.

## What to look for in Explorer

Five L2 entries should be applied. Find the two balance reads returning 2 A and then 0 A. Compare the two different recipient addresses and their +1 A changes.

## Try a variation

For a 25 / 75 split, replace both occurrences of n / 2 with n / 4. The proxy gets everything left after the first payment.

All transfers come from the temporary account. Even if both destinations belong to you, their spending rules remain separate.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function and its single-use account, posts the batch to EEZ and executes the code. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. Only new faucet tokens can be spent in Builder. Your source, comments and bound addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Send to an ML-DSA account](send.md)
