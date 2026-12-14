# Split between both accounts

[Open in Builder](https://mineez.gcd.ovh/#builder/split) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Your ML-DSA account and wallet proxy each gain 1 A. The Chiado vault holds both tokens. One transaction creates both credits.

[Inspect this run without a wallet](https://mineez.gcd.ovh/#explorer/0xce2e372f57648b4c50ce018fcff8c9d680ae4dc7108e8ce68d4a7924ab782598) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0xce2e372f57648b4c50ce018fcff8c9d680ae4dc7108e8ce68d4a7924ab782598)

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

## See how the next payment works

After the send and split examples, the demo key signed a single transfer of its 2 A to the wallet proxy. The publisher paid L1 gas. The ML-DSA signature authorized the payment on L2.

[Inspect an ML-DSA transfer](https://mineez.gcd.ovh/#explorer/0x8b7dad561ee87415dc89fdd1819f7b0654352a40faa62ef1403f69de370c42e1) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x8b7dad561ee87415dc89fdd1819f7b0654352a40faa62ef1403f69de370c42e1)

In an earlier transaction the same Chiado wallet called the payment router to send 0.05 A from its proxy. EEZ applied one L2 transfer. The balance stayed on L2, and the wallet authorized the spend on L1.

[Inspect a wallet proxy payment](https://mineez.gcd.ovh/#explorer/0xd96ecdf2d682e345acb01fc7661f7d2c75e2276ad8169249c63ade4a24513748) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0xd96ecdf2d682e345acb01fc7661f7d2c75e2276ad8169249c63ade4a24513748)

## Try a variation

For a 25 / 75 split, replace both occurrences of n / 2 with n / 4. The proxy gets everything left after the first payment.

All transfers come from the temporary account. Even if both destinations belong to you, their spending rules remain separate.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function and its single-use account, posts the batch to EEZ and executes the code. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. Only new faucet tokens can be spent in Builder. Your source, comments and bound addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Send to an ML-DSA account](send.md)
