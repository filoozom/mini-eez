# Keep it in my wallet proxy

[Open in Builder](https://mineez.gcd.ovh/#builder/proxy) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Your wallet proxy gains 1 A on MinEEZ. The token stays on L2. Your Chiado wallet controls it across browsers.

## Who can spend next?

Every spend from the proxy requires a cross-chain call. Your Chiado wallet authorizes an L1 transaction, the payment router uses your proxy and EEZ carries the instruction to the L2 ledger. Your browser key cannot spend this balance.

## Run it

Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.

```solidity
function executeCrossChain() {
  l1.mint(A, ONE);
  l1.deposit(A, ONE);

  uint256 n = l2.balanceOf(A, msg.sender);
  require(l2.transfer(A, walletProxy, n));
}
```

Inside the function, `msg.sender` is the temporary account. `browser` is your local ML-DSA account. `walletProxy` is the L2 address controlled by your Chiado wallet.

## Follow the calls

1. **Identify your proxy** (L1)

   The payment router maps the wallet that calls the factory to one stable proxy address. Builder checks that address before compiling it as walletProxy.

2. **Mint 1 A** (L1)

   The faucet provides a fresh test token to this run’s account. You pay only Chiado test gas.

3. **Deposit and read** (L1 → L2)

   The vault locks 1 A and credits the temporary account on L2. The ledger returns its new balance to the Solidity function.

4. **Credit the wallet proxy** (L2)

   The last line sends that balance to walletProxy. The L2 ledger records the transfer. No ERC-20 is paid out to your Ethereum address.

## What to look for in Explorer

The same three L2 calls run as in the ML-DSA example. Check the last recipient. It should equal your wallet proxy address, and only that L2 balance should gain 1 A.

## Try a variation

Compare the final line with the ML-DSA example. Changing browser to walletProxy changes who can spend next. The amount, the deposit and the backing stay the same.

At the factory, msg.sender is the calling wallet. Inside executeCrossChain it is the single-use account. Use walletProxy for your wallet’s lasting L2 address. Sending to the raw wallet address would not give the proxy control.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function and its single-use account, posts the batch to EEZ and executes the code. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. Only new faucet tokens can be spent in Builder. Your source, comments and bound addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Send to an ML-DSA account](send.md)
