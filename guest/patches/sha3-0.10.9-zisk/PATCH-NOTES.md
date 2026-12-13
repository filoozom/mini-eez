# sha3 0.10.9 + Zisk keccakf precompile

Upstream `sha3 0.10.9` (crates.io) with the changes of
`0xPolygonHermez/zisk-patch-hashes` tag `patch-sha3-0.10.8-zisk-0.16.0+` (src/zisk.rs,
`permute` -> `syscall_keccak_f` on target_os=zkvm/target_vendor=zisk) applied on top, because
`fips204 0.5` requires `sha3 >= 0.10.9` with the `zeroize` feature, which the 0.10.8 patch lacks.
Extra change: non-24-round permutations (TurboSHAKE) fall back to software on Zisk.
Off-zkvm the crate is byte-identical in behaviour to upstream 0.10.9.
