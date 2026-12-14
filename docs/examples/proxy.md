# Keep A on L2

[Open in Builder](https://mineez.gcd.ovh/#builder/proxy) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Your wallet’s L2 balance grows by 1 A. The vault holds the backing on Chiado. You can spend it from your next function.

[Inspect this run without a wallet](https://mineez.gcd.ovh/#explorer/0xdcc36a8d7dc94d50649b28f04ae4a9a1f8ca8ede307ee3628152acde9d0689b6) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0xdcc36a8d7dc94d50649b28f04ae4a9a1f8ca8ede307ee3628152acde9d0689b6)

## Who can spend next?

Every spend from the proxy starts with a transaction from your Chiado wallet. Its address stays the same across browsers. There is no separate wallet to install or key to save.

## Run it

Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.

```solidity
function executeCrossChain() {
  uint256 start = l2.balanceOf(A, msg.sender);
  l1.mint(A, ONE);
  l1.deposit(A, ONE);

  require(l2.balanceOf(A, msg.sender) == start + ONE);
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

4. **Check the new balance** (L2 → L1)

   Solidity checks that the balance rose by exactly 1 A. The deposit already credited msg.sender. There is no need to transfer to yourself.

## What to look for in Explorer

Look for a read, a deposit and another read. The second answer is 1 A higher. The ML-DSA balance stays the same.

## See how the next payment works

The same wallet runs a second function to spend 0.5 A from its existing L2 balance. Compare the two different deployed functions and the one account they use.

[Inspect the next function](https://mineez.gcd.ovh/#explorer/0xfe5fd87f0e941cd99fc1cdb7c094c83ba8b66fa7d8843f7e6d508b9cdb80b49e) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0xfe5fd87f0e941cd99fc1cdb7c094c83ba8b66fa7d8843f7e6d508b9cdb80b49e)

This time the wallet asks the vault to release 0.5 A. The amount leaves L2 and becomes a real test ERC-20 in the wallet on Chiado.

[Inspect a withdrawal of existing A](https://mineez.gcd.ovh/#explorer/0x940ba2dac6ffc8ae25a5ce599da7d4ceb6e38ae1825dcac6c09ca6cbd522b3dd) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x940ba2dac6ffc8ae25a5ce599da7d4ceb6e38ae1825dcac6c09ca6cbd522b3dd)

## Try a variation

Run this twice. The second function has a new contract address, but the opening balance includes the earlier deposit. Then try Spend existing A.

The tokens are still on MinEEZ. To receive a real test ERC-20 on Chiado, use Withdraw existing A.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function, posts the batch to EEZ and executes the code. Your wallet’s account is created on first use and reused on later runs. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. You can use at most eight helper calls. Deposit everything you mint. Your source, comments and addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Send to an ML-DSA account](send.md)
