# Historical Zisk experiments

Use [the current guest](../guest/README.md) and [the batch replay](../README.md#reproduce-a-batch-in-the-zisk-emulator)
to check eez-mini. This directory preserves earlier experiments from December 10.

- `guest-plain` and `guest-accel` run a synthetic hash and signature workload.
  The guest source accepts ECDSA and ML-DSA cases. The current L2 transaction format
  accepts ML-DSA-44 only. These experiments have their own inputs and output format.
- `mldsa-*` are unfinished experiment directories with empty manifests. They are outside
  the workspace. The active SHA-3 patch lives in `guest/patches/` at the repository root.
- `evm-gas` verifies an existing Zisk proof fixture in Solidity, then changes a public
  value and checks that verification fails. It has no EEZ adapter or eez-mini batch.
  Run `forge test --offline -vv` there with solc 0.8.20 and forge-std available.
  The sample used 324,517 verifier execution gas and 111,356 calldata gas under the
  test's EIP-2028 formula. The calldata was 7,460 bytes and runtime was 23,416 bytes.
  These figures exclude the surrounding EEZ transaction and its contracts.

The saved setup log reached constant-tree generation. The monitor stopped the run
after 51.6 seconds with 7 GB of disk space remaining. That duration measured an
interrupted setup attempt. There is no measured proof time for the mini guest.
Build artifacts, nested checkouts, proving keys and machine logs stay local.
