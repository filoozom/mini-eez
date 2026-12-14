# Spend existing A

[Open in Builder](https://mineez.gcd.ovh/#builder/spend) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Requires 0.5 A in your wallet’s L2 account. Your browser gains 0.5 A. The vault and total L2 supply stay unchanged.

[Inspect this run without a wallet](https://mineez.gcd.ovh/#explorer/0xfe5fd87f0e941cd99fc1cdb7c094c83ba8b66fa7d8843f7e6d508b9cdb80b49e) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0xfe5fd87f0e941cd99fc1cdb7c094c83ba8b66fa7d8843f7e6d508b9cdb80b49e)

## Who can spend next?

The recipient can authorize another transfer entirely on L2 with the ML-DSA key. Someone still has to publish the batch on Chiado. This site asks your wallet to pay that gas.

## Run it

Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.

```solidity
function executeCrossChain() {
  uint256 held = l2.balanceOf(A, msg.sender);
  require(held >= ONE / 2, "Keep at least 0.5 A first");
  require(l2.transfer(A, browser, ONE / 2));
}
```

Inside the function, `msg.sender` and `walletProxy` both mean your wallet’s reusable L2 account. `browser` is your local ML-DSA account.

## Follow the calls

1. **Read the wallet’s L2 balance** (L1 → L2)

   Solidity asks the MinEEZ ledger for the balance of msg.sender. That is your reusable wallet account on L2.

2. **Check for at least 0.5 A** (L1)

   The function stops if the balance is too low. Review catches this before submission. Run Keep A on L2 first if you need funds.

3. **Send 0.5 A to the browser** (L2)

   The ledger debits the same account that received your earlier deposit. The new function has no permission to spend anything beyond the calls in this run.

## What to look for in Explorer

You should see one balance read and one L2 transfer. Compare the account address with Keep A on L2. No tokens are minted, deposited or released.

## See how the next payment works

The browser key can authorize a transfer within L2. This example sends A to the Chiado wallet’s L2 account. The vault stays unchanged.

[Inspect an ML-DSA transfer](https://mineez.gcd.ovh/#explorer/0x2b4c6e12da72a3b567d8e3dd8dc3d9fc2d912212e5e75ac56d8eb5727fd9c900) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x2b4c6e12da72a3b567d8e3dd8dc3d9fc2d912212e5e75ac56d8eb5727fd9c900)

## Try a variation

Try ONE / 4 in both the minimum check and the transfer to send 0.25 A. Review the change in your existing balance.

The browser key is random and local to this site, browser profile and connected wallet. Clearing site data can lock you out. Your Ethereum wallet cannot regenerate that key.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function, posts the batch to EEZ and executes the code. Your wallet’s account is created on first use and reused on later runs. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. You can use at most eight helper calls. Deposit everything you mint. Your source, comments and addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Withdraw existing A](redeem.md)
