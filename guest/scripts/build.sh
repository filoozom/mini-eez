#!/usr/bin/env bash
# Builds the guest ELF with machine-independent embedded paths.
#
# Panic locations embed source paths. Without remapping, the ELF (and therefore the Zisk
# program VK = ROM Merkle root) would depend on $CARGO_HOME and on where eez-mini is checked
# out. cargo-zisk folds RUSTFLAGS into the guest rustflags, so remap both to fixed prefixes.
# Inputs that must also match for an identical ELF: Cargo.lock (committed), the zisk
# toolchain (cargo-zisk/rustc +zisk version) and this script.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(cd .. && pwd -P)
CARGO_HOME_DIR=$(cd "${CARGO_HOME:-$HOME/.cargo}" && pwd -P)
export PATH="$HOME/.cargo/bin:$HOME/.zisk/bin:$PATH"
export RUSTFLAGS="--remap-path-prefix=$CARGO_HOME_DIR=/cargo --remap-path-prefix=$ROOT=/eez-mini"
cargo-zisk build --release -p eez-mini-guest "$@"
ELF=target/elf/riscv64ima-zisk-zkvm-elf/release/eez-mini-guest
sha256sum "$ELF"
