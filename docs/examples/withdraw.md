# Deposit and withdraw B

[Open in Builder](https://mineez.gcd.ovh/#builder/withdraw) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Your Chiado wallet receives 1 new B. The wallet’s L2 balance and L2 supply finish where they started.

[Inspect this run without a wallet](https://mineez.gcd.ovh/#explorer/0x61610f0b2aaa118ec9bd3656cf842ff96d66fe336f8b27701a5d769ad4273377) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x61610f0b2aaa118ec9bd3656cf842ff96d66fe336f8b27701a5d769ad4273377)

## Who can spend next?

Your connected Chiado wallet controls the ERC-20 directly on L1. It can transfer it on Chiado without another MinEEZ transaction.

## Run it

Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.

```solidity
function executeCrossChain() {
  uint256 start = l2.balanceOf(B, msg.sender);
  l1.mint(B, ONE);
  l1.deposit(B, ONE);

  uint256 added = l2.balanceOf(B, msg.sender) - start;
  l1.withdraw(B, added);
  require(l2.balanceOf(B, msg.sender) == start);
}
```

Inside the function, `msg.sender` and `walletProxy` both mean your wallet’s reusable L2 account. `browser` is your local ML-DSA account.

## Follow the calls

1. **Remember the starting balance** (L1 → L2)

   The function calls the MinEEZ ledger through EEZ. Solidity stores the result in start, so it can tell how much this run added.

2. **Get 1 B from the faucet** (L1)

   Mint test ERC-20s to the wallet’s account contract on Chiado. This step uses no L2 entry.

3. **Deposit 1 B** (L1 → L2)

   The vault takes the tokens on Chiado. Through EEZ it asks the MinEEZ bridge to credit the same amount to the wallet on L2.

4. **Measure the increase** (L2 → L1)

   The ledger returns the balance after the deposit. Solidity subtracts start to get just the newly deposited amount.

5. **Withdraw the increase** (L2 → L1)

   The bridge burns the newly credited B and the vault pays your Chiado wallet.

6. **Check the original balance** (L2 → L1)

   The final read must equal start. Any earlier B is still on L2.

## What to look for in Explorer

Look for three balance reads, a credit and a burn. The Chiado receipt shows the vault receiving and releasing 1 B. Writing an explicit zero for the first time can still change the state root.

## Try a variation

Replace B with A throughout to try the same round trip with the other token.

This example creates fresh B. Choose Withdraw existing A to take tokens from a previous run.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function, posts the batch to EEZ and executes the code. Your wallet’s account is created on first use and reused on later runs. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. You can use at most eight helper calls. Deposit everything you mint. Your source, comments and addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Withdraw existing A](redeem.md)
