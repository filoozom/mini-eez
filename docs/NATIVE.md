# Start on MinEEZ

[Open the L2 functions](https://mineez.gcd.ovh/#builder/l2/swap) · [How the ledger works](ROLLUP.md) · [Start from Chiado instead](BUILDER.md)

Your ML-DSA account can spend test tokens that you already have. Choose a function, enter an amount, then review the operations. The amount, recipient and sequence of calls appear before you sign. Each function creates **one signed L2 transaction**. This deployment publishes it in one Chiado transaction.

## First use

1. Open Builder with a wallet on Chiado, chain 10200. Keep some test xDAI for gas. Use the same site, browser profile and wallet each time.
2. Check your **ML-DSA account** address. **Check key** verifies that the saved key works locally. If you have no A, start on Chiado and run [Send to an ML-DSA account](examples/send.md) to receive 1 A.
3. Choose **MinEEZ · L2** and one of the functions below. Try 0.1 A. **Review transaction** shows the account, destination, amount, transaction number and exact operations. **Edit** closes the review without signing.
4. **Sign L2 & post on Chiado** signs on this device. The attester receives the signed request, checks the batch and supplies its own attestation. Your wallet then asks for test gas. Confirm the network, gateway and zero native token value.
5. Open **Trace in Explorer**. Compare the L2 balance changes with the Chiado token events. The gas payer and the L2 sender have different jobs.

**A gas prompt is the second authorization.** Declining it does not revoke the signed request already shared with the attester. An ML-DSA signature binds the chain, EEZ contract, rollup, vault, nonce and operation list. It does not bind a particular publisher or current state root. An accepted transaction advances the account nonce.

## What happens to my tokens?

| Function | What it spends | Where the tokens end up | Who can spend next? |
| --- | --- | --- | --- |
| [Send on MinEEZ](https://mineez.gcd.ovh/#builder/l2/transfer) | A or B on L2 | Another L2 account. The vault balance stays the same. | The recipient’s ML-DSA key or the Chiado wallet controlling its L2 proxy |
| [Withdraw to my wallet](https://mineez.gcd.ovh/#builder/l2/withdraw) | A or B on L2 | Test ERC-20s in the connected Chiado wallet | The Chiado wallet, even from a different browser |
| [Move to my Chiado proxy](https://mineez.gcd.ovh/#builder/l2/release) | A or B on L2 | Test ERC-20s in the ML-DSA account’s EEZ proxy on Chiado | The same browser key through EEZ |
| [Bring tokens back to L2](https://mineez.gcd.ovh/#builder/l2/return) | A or B in that Chiado proxy | The vault holds the ERC-20s again and the ledger credits the ML-DSA account | The browser key |
| [Exchange A for B](https://mineez.gcd.ovh/#builder/l2/swap) | A on L2 | B on L2 after an exchange on Chiado | The browser key |

### Send to a different browser

In the receiving browser, connect the intended wallet and copy the **ML-DSA account** address. In the sending browser choose **Send on MinEEZ**, select another ML-DSA account and paste that address. Compare all 40 hex digits. A valid address alone cannot prove that the recipient holds the key. An [earlier signed transfer](https://gnosis-chiado.blockscout.com/tx/0x8b7dad561ee87415dc89fdd1819f7b0654352a40faa62ef1403f69de370c42e1) moved 2 A between L2 accounts with no vault movement.

### Choose between the two withdrawals

Choose the wallet for direct control of real test ERC-20s on Chiado. Choose the proxy to keep the browser key in control on Chiado. In the [proxy withdrawal](https://gnosis-chiado.blockscout.com/tx/0xbd9a692603e091c2edef4f95857c63e0ae171671272631391a7d9334a373f612), the key withdrew 0.25 A. In the [return](https://gnosis-chiado.blockscout.com/tx/0x0cf2141e577d6324db1f79bd1c655b05b4fb2e16b3f2faa2fea24a3a9e7e0ccf), it authorized the proxy to approve the vault and deposit that amount. This return path only spends tokens held by that proxy.

**Clearing site data can permanently lock you out of both the ML-DSA balance and its Chiado proxy.** A different browser gets a different key. Your Ethereum wallet cannot regenerate it.

### Trace the five calls in an exchange

1. `BridgeOut` burns the A credit. The vault releases the corresponding ERC-20s to the key’s Chiado proxy.
2. `L1Call` tells that proxy to approve the exchange for exactly the A input.
3. `L1Call` executes `swapExactIn` on the Chiado pool. The pool pays the proxy and returns the B amount.
4. `L1Call` approves the vault for the expected B output.
5. `BridgeIn` uses the first return word from step 3. The vault pulls B and MinEEZ credits it to the same L2 account.

The exchange call sets a minimum output of 99% of the quote, rounded down in base units. EEZ also checks the prepared results, including the exact return value. A changed output can therefore revert the wallet transaction even above the exchange minimum. Refresh and review a new quote. A mined revert still costs test gas.

MinEEZ runs a short, ordered list of operations. It can reuse a return value. It has no L2 VM, arbitrary user programs, branching or loops. The site exposes these five fixed functions. For programmable logic and conditions based on L2 reads, use the [Chiado Solidity editor](BUILDER.md).
