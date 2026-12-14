# What does MinEEZ do?

MinEEZ is a **token ledger on L2**. A vault on Gnosis Chiado (L1) holds the ERC-20 test tokens. MinEEZ records who can spend them. A transfer on MinEEZ changes that record. A withdrawal releases actual ERC-20s on Chiado.

MinEEZ groups operations into batches and posts their data to EEZ, a contract on Chiado. EEZ tracks the **state root**, a fingerprint of the ledger. It also lets a contract use a prepared result from the other layer before the transaction ends. That is what *synchronous* means here.

[Inspect the state transition function](https://mineez.gcd.ovh/#stf) · [See the walkthrough](stf.png) · [Open the Rust code](../crates/stf/src/exec.rs)

## What is the state transition function?

The **state transition function (STF)** is deterministic Rust code. Given the same starting state, request and cross-chain results, it produces the same outcome. It runs in the browser as WebAssembly, in the native node and in the proof guest.

| The ledger stores | Why it matters |
| --- | --- |
| Balance for each token and owner | A transfer debits the sender and credits the recipient. The sender needs sufficient funds. |
| Total supply for each token | A deposit increases supply. A withdrawal decreases it. Moving tokens within L2 leaves it alone. |
| Next number (nonce) for each signing account | One successful signed transaction advances the nonce once, even if it executes several operations. Reusing the signature fails. |

A token’s ID is its Chiado contract address. The [state root](../SPEC.md#3-l2-state) binds a Merkle trie of these values to the configured vault. A missing balance reads as zero. Writing zero creates a stored entry, so the root can change even if the opening and closing amounts agree.

## Two ways in

**Start on Chiado.** A Solidity function calls an EEZ proxy. The L2 entry point `apply_l1_call` checks the source, module and encoded arguments. There are exactly two built-in modules.

| Module | Operations | Who can use them |
| --- | --- | --- |
| Ledger | `balanceOf`, `transfer` | Read any balance. Spend only the caller’s own balance. |
| Bridge | `mint`, `burn` | Only the configured Chiado vault can credit a deposit or debit a withdrawal. The faucet’s `l1.mint` creates test ERC-20s on Chiado separately. |

The [reusable account](BUILDER.md#why-reuse-an-account) lets different Solidity functions make calls as the same L2 owner. Reusing an address on Chiado requires no new ledger operation. [Follow one address through three runs](https://mineez.gcd.ovh/#stf/account).

Each call returns the next state, a success flag and encoded return data. A failed call keeps its input state. A read consumes a prepared entry in order, so it sees all preceding writes. The [Solidity interface](../contracts/src/interfaces/IMiniModules.sol) omits `view` because consuming the entry changes the EEZ queue.

**Start on MinEEZ.** The L2 entry point `apply_tx` checks an ML-DSA-44 signature bound to the chain, EEZ contract, rollup and vault. It verifies the nonce and runs a list of operations in order.

| Operation | Effect |
| --- | --- |
| `Transfer` | Pay another L2 address. The vault stays untouched. |
| `BridgeOut` | Burn L2 credit and ask the vault to release tokens to a Chiado address or the sender’s own L1 proxy. |
| `L1Call` | Call a Chiado contract from that proxy. A later amount can use a 32-byte word returned by an earlier call. |
| `BridgeIn` | Ask the vault to pull approved tokens from the proxy and credit the L2 account. |

If a result is missing, the STF requests the next L1 call. The builder supplies its result and reruns the same function from the original state. A valid transaction yields the updated state and its calls. Invalid transactions commit no changes. Missing state data in a partial witness stops execution.

## What actually happened on Chiado?

These examples are separate transactions on rollup 5. The links open the corresponding Chiado receipts.

| Action | Ledger effect | What to notice |
| --- | --- | --- |
| [L2 transfer](https://gnosis-chiado.blockscout.com/tx/0x8b7dad561ee87415dc89fdd1819f7b0654352a40faa62ef1403f69de370c42e1) | ML-DSA account 2 → 0 A, wallet proxy 2 → 4 A, nonce 0 → 1 | The L2 key signed. A publisher paid L1 gas. Supply stayed at 107 A. |
| [Payment from a wallet proxy](https://gnosis-chiado.blockscout.com/tx/0xd96ecdf2d682e345acb01fc7661f7d2c75e2276ad8169249c63ade4a24513748) | Proxy 0.8 → 0.75 A, recipient 0.2 → 0.25 A | The wallet initiated a Chiado call. Tokens stayed on L2. |
| [Deposit and send](https://gnosis-chiado.blockscout.com/tx/0xcfc368f1b0e27b1f1cea66ca22425535c5c9ca19dfff44a872cc169cde68de29) | Supply 103 → 104 A, recipient 0 → 1 A | Solidity read 1 A from the deposit and used that value immediately. |
| [Read two balances](https://gnosis-chiado.blockscout.com/tx/0x5d7059d57c76e02896ed31cc0d31253b08a4299bb16b90a6c3e07b9a2d02893c) | Returned 0 A then 1 A | A new batch was posted. The state root stayed the same. |
| [Deposit and withdraw](https://gnosis-chiado.blockscout.com/tx/0x44128232f4aa54f84dfcd1cfd6c3b18cb127e92a13af7f0832172e7ca573f052) | Credited and burned 1 B | The wallet received 1 B on L1. The stored zero changed the state root. |

**The two proxies work in opposite directions.** A wallet proxy on L2 requires a Chiado wallet call to spend. An EEZ proxy on L1 holds actual ERC-20s under an L2 key’s control. In a separate pair of signed L2 transactions, a key [withdrew 0.25 A to its Chiado proxy](https://gnosis-chiado.blockscout.com/tx/0xbd9a692603e091c2edef4f95857c63e0ae171671272631391a7d9334a373f612) and [approved the vault and deposited it again](https://gnosis-chiado.blockscout.com/tx/0x0cf2141e577d6324db1f79bd1c655b05b4fb2e16b3f2faa2fea24a3a9e7e0ccf).

## Use a Chiado result on L2

One [signed L2 transaction](https://mineez.gcd.ovh/#explorer/0x55739b36c33b20174f4f43b7d7987fbacd3177ab28187743b7056a7ccafc1cbf) released 0.5 A, approved and called the exchange on Chiado, approved the vault for B, then deposited the exact amount of B returned by the exchange. Its final operation refers to the first result word of operation 2, counting from zero. The [full trace](NATIVE.md#trace-the-five-calls-in-an-exchange) shows what ran in each layer. The account’s nonce advanced once.

## Limits and trust

- **No L2 virtual machine.** You cannot deploy a contract, store arbitrary application data or run Solidity on MinEEZ. The native L2 list supports ordered operations and reuse of earlier results. It has no loops, branches or general arithmetic.
- **No nested cross-chain calls.** Several sequential calls can cross layers. A call arriving from the other layer cannot call back across it. Entries carry zero native xDAI.
- **The website is narrower than the protocol.** See the [Builder guide](BUILDER.md) for available examples and wallet limits. The ML-DSA secret stays in this browser profile for this site and wallet. Clearing site data can permanently lock you out.
- **Testnet trust.** An attester checks a partial state witness and signs the result with ECDSA. EEZ verifies that signature and enforces the prepared calls and root checks. Chiado does not verify a zero-knowledge proof for MinEEZ. The batch is public calldata. No blobs are used. A publisher pays L1 gas even for a signed L2 transfer.

To check the current Builder from a checkout, run `node web/check-accounts.mjs --sourcify`. For the historical STF walkthrough, run `node web/check-examples.mjs --sourcify`. It reads finalized blocks, checks receipts, compares the rederived roots with EEZ and verifies the published example code. It requires no wallet or signing key.
