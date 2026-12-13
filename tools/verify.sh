#!/usr/bin/env bash
# Full local verification. Set WITH_ZISK=1 to rebuild the guest and emulate it too.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$HOME/.cargo/bin:$PATH"
export CARGO_NET_OFFLINE=true
for script in e2e/*.sh guest/scripts/*.sh tools/*.sh web/*.sh; do bash -n "$script"; done
python3 -m py_compile e2e/*.py tools/*.py
cargo fmt -p mini-node --check
cargo clippy --locked --workspace --all-features --all-targets -- -D warnings
cargo test --locked --workspace --all-features
cargo build --locked --release -p mini-node --bins --examples
(cd contracts && MINI_FORK=false forge test --offline)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export MINI_DEMO_WITNESSES="$scratch/batches"
if [[ ${WITH_WEB:-0} == 1 ]]; then
  for module in web/*.mjs web/dist/*.mjs web/worker/*.mjs; do node --check "$module"; done
  web/build.sh
  cargo clippy --locked -p mini-node --example browser --example attester --target wasm32-wasip1 -- -D warnings
  node web/configure.mjs --check
  node web/test-browser.mjs "$scratch/browser.json"
  python3 tools/replay.py "$scratch/browser.json" --html "$scratch/browser.html"
else
  e2e/offline.sh
fi
MINI_FRESH_REPLAY=e2e/.work-offline python3 tools/test_replay.py
target/release/mini-node explain guest/inputs/b-demo.bin | python3 tools/replay.py
if [[ ${WITH_ZISK:-0} == 1 ]]; then
  (
    cd guest
    cargo run --locked --release -p eez-mini-inputgen -- "$scratch/inputs"
    diff -qr inputs "$scratch/inputs"
    scripts/build.sh
    scripts/run-emu.sh
    scripts/run-emu.sh "" "$MINI_DEMO_WITNESSES"
  )
fi
