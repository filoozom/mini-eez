# MinEEZ on Chiado

Open [Builder](https://mineez.gcd.ovh/#builder) after updating the signed Docker stack. Choose **Send test A to my browser**, connect on Chiado and review the plan. **Deploy & run on Chiado** requests one wallet approval for gas. Every successful run deploys a new contract. You can also [inspect the existing transaction](https://mineez.gcd.ovh/#activity/0xade3ae1e50d302cc589326b6f7942e2f4d8f2faa46385c7190b235250c3918cf) without signing.

## What happened on rollup 5

The [verified factory](https://repo.sourcify.dev/10200/0xE1aBC70cA8b87eB37c1bd82858b7351DCd2B13A3) deployed [this verified contract](https://repo.sourcify.dev/10200/0x2e8F9F8c95C22635F2DE6418EACfA56AE176205E) in [block 24,465,649](https://gnosis-chiado.blockscout.com/tx/0xade3ae1e50d302cc589326b6f7942e2f4d8f2faa46385c7190b235250c3918cf). The contract used the public Chiado faucet to mint 1 A. Five EEZ calls followed within that transaction.

| EEZ log | Action | Result |
| --- | --- | --- |
| 5 | Deposit via the vault | The contract received 1 A on L2 |
| 10 | Read the contract balance | 1 A |
| 15 | Send to the browser account | 1 A transferred |
| 19 | Read the recipient balance | 1 A |
| 24 | Read the contract balance | 0 A |

The ML-DSA account then [moved 0.25 A to its EEZ proxy on Chiado](https://gnosis-chiado.blockscout.com/tx/0xbd9a692603e091c2edef4f95857c63e0ae171671272631391a7d9334a373f612) and [brought it back](https://gnosis-chiado.blockscout.com/tx/0x0cf2141e577d6324db1f79bd1c655b05b4fb2e16b3f2faa2fea24a3a9e7e0ccf). Use [Move between layers](https://mineez.gcd.ovh/#layers) to try it. Losing the browser key loses control on both layers.

Sourcify matched both deployed runtimes. Source verification happens after settlement. The test attester still signs the rollup results. Each plan uses up to eight supported steps and spends only its own faucet tokens.

![The builder in the read-only preview](builder.png)
