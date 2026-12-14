# Split between both accounts

[Open in Builder](https://mineez.gcd.ovh/#builder/split) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Each account gains 1 A on L2. The Chiado vault holds 2 more A. Any earlier balance stays in place.

[Inspect this run without a wallet](https://mineez.gcd.ovh/#explorer/0xf46b2fb02fe1260a3119d9d36f67f801cdb76a0c1325878502be7f4871941e01) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0xf46b2fb02fe1260a3119d9d36f67f801cdb76a0c1325878502be7f4871941e01)

## Who can spend next?

The ML-DSA share can move with an L2 signature. Every spend from the wallet’s share needs a Chiado transaction through EEZ.

## Run it

Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.

```solidity
function executeCrossChain() {
  uint256 start = l2.balanceOf(A, msg.sender);
  l1.mint(A, 2 * ONE);
  l1.deposit(A, 2 * ONE);

  uint256 added = l2.balanceOf(A, msg.sender) - start;
  require(l2.transfer(A, browser, added / 2));
  require(l2.balanceOf(A, msg.sender) == start + ONE);
}
```

Inside the function, `msg.sender` and `walletProxy` both mean your wallet’s reusable L2 account. `browser` is your local ML-DSA account.

## Follow the calls

1. **Remember the starting balance** (L1 → L2)

   The function calls the MinEEZ ledger through EEZ. Solidity stores the result in start, so it can tell how much this run added.

2. **Get 2 A from the faucet** (L1)

   Mint test ERC-20s to the wallet’s account contract on Chiado. This step uses no L2 entry.

3. **Deposit 2 A** (L1 → L2)

   The vault takes the tokens on Chiado. Through EEZ it asks the MinEEZ bridge to credit the same amount to the wallet on L2.

4. **Measure the increase** (L2 → L1)

   The ledger returns the balance after the deposit. Solidity subtracts start to get just the newly deposited amount.

5. **Send half to the browser** (L2)

   Solidity divides the increase by two. The other half stays where the vault credited it.

6. **Verify the remainder** (L2 → L1)

   The last read must equal start plus 1 A. A failed check reverts the entire transaction.

## What to look for in Explorer

Look for five L2 calls. The new wallet balance is the opening balance plus 1 A. The browser also gains 1 A. Both changes use the same deposit.

## See how the next payment works

The browser key can authorize a transfer within L2. This example sends A to the Chiado wallet’s L2 account. The vault stays unchanged.

[Inspect an ML-DSA transfer](https://mineez.gcd.ovh/#explorer/0x2b4c6e12da72a3b567d8e3dd8dc3d9fc2d912212e5e75ac56d8eb5727fd9c900) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x2b4c6e12da72a3b567d8e3dd8dc3d9fc2d912212e5e75ac56d8eb5727fd9c900)

## Try a variation

To give the browser a quarter, use added / 4 for the payment and start + 3 * ONE / 2 for the final balance check.

Changing the share without updating the final check causes the function to revert.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function, posts the batch to EEZ and executes the code. Your wallet’s account is created on first use and reused on later runs. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. You can use at most eight helper calls. Deposit everything you mint. Your source, comments and addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Spend existing A](spend.md)
