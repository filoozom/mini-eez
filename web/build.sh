#!/usr/bin/env bash
# Only replace generated artifacts. The other web/dist files are the site source.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$HOME/.cargo/bin:$PATH"
e2e/offline.sh
# Keep the checkout and Cargo cache locations out of distributed panic messages.
cargo_home=$(cd "${CARGO_HOME:-$HOME/.cargo}" && pwd -P)
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$cargo_home=/cargo --remap-path-prefix=$(pwd -P)=/eez-mini"
cargo build --locked --offline --target wasm32-wasip1 --release -p mini-node --example browser --example attester
examples=target/wasm32-wasip1/release/examples
install -m 644 "$examples/browser.wasm" web/dist/mini.wasm
install -m 644 "$examples/attester.wasm" web/worker/attester.wasm
install -m 644 docs/demo.json web/dist/example.json
node web/configure.mjs
