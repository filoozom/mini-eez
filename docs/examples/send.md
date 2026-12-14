# Send to an ML-DSA account

[Open in Builder](https://mineez.gcd.ovh/#builder/send) · [Compare examples](../BUILDER.md) · [L2 interfaces](../../contracts/src/interfaces/IMiniModules.sol)

Your browser account gains 1 A on MinEEZ. The matching token stays locked in the vault on Chiado.

[Inspect this run without a wallet](https://mineez.gcd.ovh/#explorer/0xcfc368f1b0e27b1f1cea66ca22425535c5c9ca19dfff44a872cc169cde68de29) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0xcfc368f1b0e27b1f1cea66ca22425535c5c9ca19dfff44a872cc169cde68de29)

## Who can spend next?

The recipient can sign a transfer entirely on L2 with their ML-DSA key. They do not have to call a Chiado contract or authorize the transfer with an Ethereum wallet. Someone still has to publish the batch on Chiado for settlement.

## Run it

Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.

```solidity
function executeCrossChain() {
  l1.mint(A, ONE);
  l1.deposit(A, ONE);

  uint256 n = l2.balanceOf(A, msg.sender);
  require(l2.transfer(A, browser, n));
}
```

Inside the function, `msg.sender` is the temporary account. `browser` is your local ML-DSA account. `walletProxy` is the L2 address controlled by your Chiado wallet.

## Follow the calls

1. **Get one test token** (L1)

   The Chiado faucet mints 1 A to the fresh account created for this run. Your existing tokens are untouched.

2. **Deposit it** (L1 → L2)

   The run account approves the vault for 1 A. The vault locks the token on Chiado and asks the MinEEZ bridge to credit 1 A to the run account on L2.

3. **Read the credit** (L2 → L1)

   The L2 ledger returns 1 A to Solidity. The variable n holds that exact result.

4. **Send the result** (L2)

   The ledger transfers n to browser. The run account ends empty. The browser key controls the new balance.

## What to look for in Explorer

Look for three L2 calls in order. The bridge credits 1 A, the balance read returns 1 A and the ledger sends 1 A. L2 supply and the vault’s token balance both rise by one.

## See how the next payment works

After the send and split examples, the demo key signed a single transfer of its 2 A to the wallet proxy. The publisher paid L1 gas. The ML-DSA signature authorized the payment on L2.

[Inspect an ML-DSA transfer](https://mineez.gcd.ovh/#explorer/0x8b7dad561ee87415dc89fdd1819f7b0654352a40faa62ef1403f69de370c42e1) · [Chiado Blockscout](https://gnosis-chiado.blockscout.com/tx/0x8b7dad561ee87415dc89fdd1819f7b0654352a40faa62ef1403f69de370c42e1)

## Try a variation

To pay a different person, replace browser in the last line with the full checksummed L2 address they copied from their ML-DSA account. Confirm the recipient in the review. Their key will control the tokens.

Each browser profile, site and connected wallet gets its own random ML-DSA key. Clearing site data can make the balance inaccessible. Your Ethereum wallet cannot regenerate that key.

## What EEZ does

Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function and its single-use account, posts the batch to EEZ and executes the code. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.

A and B are test tokens. ONE means one whole token. Only new faucet tokens can be spent in Builder. Your source, comments and bound addresses become public when you deploy. Keep secrets out of the editor.

[Compare with Keep it in my wallet proxy](proxy.md)
