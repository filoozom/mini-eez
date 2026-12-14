# Send to an ML-DSA account

[Open in Builder](https://mineez.gcd.ovh/#builder/send) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Your browser account gains 1 A on MinEEZ. The matching token stays locked in the vault on Chiado.

[Inspect this run without a wallet](https://mineez.gcd.ovh/#explorer/0x36d289155f1c464a4b81d1cc015c47482d0d6c86cd2ff79a94568158568e51f7) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x36d289155f1c464a4b81d1cc015c47482d0d6c86cd2ff79a94568158568e51f7)

## Who can spend next?

The recipient can authorize another transfer entirely on L2 with the ML-DSA key. Someone still has to publish the batch on Chiado. This site asks your wallet to pay that gas.

## Run it

Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.

```solidity
function executeCrossChain() {
  uint256 start = l2.balanceOf(A, msg.sender);
  l1.mint(A, ONE);
  l1.deposit(A, ONE);

  uint256 added = l2.balanceOf(A, msg.sender) - start;
  require(l2.transfer(A, browser, added));
}
```

Inside the function, `msg.sender` and `walletProxy` both mean your wallet’s reusable L2 account. `browser` is your local ML-DSA account.

## Follow the calls

1. **Remember the starting balance** (L1 → L2)

   The function calls the MinEEZ ledger through EEZ. Solidity stores the result in start, so it can tell how much this run added.

2. **Get 1 A from the faucet** (L1)

   Mint test ERC-20s to the wallet’s account contract on Chiado. This step uses no L2 entry.

3. **Deposit 1 A** (L1 → L2)

   The vault takes the tokens on Chiado. Through EEZ it asks the MinEEZ bridge to credit the same amount to the wallet on L2.

4. **Measure the increase** (L2 → L1)

   The ledger returns the balance after the deposit. Solidity subtracts start to get just the newly deposited amount.

5. **Send only the increase** (L2)

   The ledger moves the new 1 A to browser. If your wallet held 10 A before this run, it still holds 10 A afterwards.

## What to look for in Explorer

Look for four L2 entries. The two reads surround the deposit. The transfer goes to the ML-DSA address. Supply rises by 1 A.

## See how the next payment works

The browser key can authorize a transfer within L2. This example sends A to the Chiado wallet’s L2 account. The vault stays unchanged.

[Inspect an ML-DSA transfer](https://mineez.gcd.ovh/#explorer/0x2b4c6e12da72a3b567d8e3dd8dc3d9fc2d912212e5e75ac56d8eb5727fd9c900) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x2b4c6e12da72a3b567d8e3dd8dc3d9fc2d912212e5e75ac56d8eb5727fd9c900)

One signed L2 transaction releases A, trades on Chiado and deposits the B output. Its last operation uses the amount returned by the exchange.

[See the five calls to Chiado](https://mineez.gcd.ovh/#explorer/0x55739b36c33b20174f4f43b7d7987fbacd3177ab28187743b7056a7ccafc1cbf) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x55739b36c33b20174f4f43b7d7987fbacd3177ab28187743b7056a7ccafc1cbf)

## Try a variation

To pay a different browser, replace browser with the checksummed ML-DSA address copied from that browser. Compare the whole address in the review.

The browser key is random and local to this site, browser profile and connected wallet. Clearing site data can lock you out. Your Ethereum wallet cannot regenerate that key.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function, posts the batch to EEZ and executes the code. Your wallet’s account is created on first use and reused on later runs. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. You can use at most eight helper calls. Deposit everything you mint. Your source, comments and addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Keep A on L2](proxy.md)
