# Check available funds

[Open in Builder](https://mineez.gcd.ovh/#builder/check) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

The contract checks whether your two L2 accounts hold at least 1 A together. Neither account gives the other permission to spend.

[Inspect this run without a wallet](https://mineez.gcd.ovh/#explorer/0x5d7059d57c76e02896ed31cc0d31253b08a4299bb16b90a6c3e07b9a2d02893c) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x5d7059d57c76e02896ed31cc0d31253b08a4299bb16b90a6c3e07b9a2d02893c)

## Who can spend next?

Nothing changes hands. Each account keeps its own spending rules. A successful deployment still costs test gas on Chiado, so you can also inspect the recorded example for free.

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

Inside the function, `msg.sender` is the temporary account. `browser` is your local ML-DSA account. `walletProxy` is the L2 address controlled by your Chiado wallet.

## Follow the calls

1. **Read the proxy first** (L2 → L1)

   Solidity asks the ledger for the wallet proxy’s A balance. If it is at least 1 A, the function is done.

2. **Read the browser if needed** (L2 → L1)

   When the proxy has less than 1 A, Solidity asks for the browser balance. The second call exists only on this branch.

3. **Enforce the condition** (L1)

   The browser balance must cover the shortfall. If the total is too low, review stops before asking your wallet to submit.

## What to look for in Explorer

Look for one or two balance reads. The batch count advances, but the L2 state root, supply and balances stay the same. The recorded example read 0 A and then 1 A.

## Try a variation

Try this after sending 1 A to your browser, then after funding your wallet proxy. Compare how many calls the review shows each time.

A read through this EEZ proxy consumes a prepared entry. Check code only compiles. Deploying a read-only function still deploys contracts and posts a batch to Chiado.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function and its single-use account, posts the batch to EEZ and executes the code. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. Only new faucet tokens can be spent in Builder. Your source, comments and bound addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Split between both accounts](split.md)
