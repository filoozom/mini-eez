#!/usr/bin/env bash
# No network, node keys or listening sockets. Requires local build dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$HOME/.cargo/bin:$PATH"
out="$PWD/e2e/.work-offline"
mkdir -p "$out"
# A distinct sender avoids Forge's default script address, which dumpState omits.
(
  cd contracts
  unset ROLLUP_OWNER ROLLUP_UPGRADE_OWNER LIQ_A LIQ_B
  # Source paths affect solc's metadata hash and therefore CREATE2 proxy addresses,
  # swap recipients and signed bytes. Keep this setting local to the offline fixture.
  export FOUNDRY_BYTECODE_HASH=none FOUNDRY_EVM_VERSION=osaka
  export FOUNDRY_OUT=out/offline FOUNDRY_CACHE_PATH=cache/offline
  forge script --offline --sender 0x1000000000000000000000000000000000000001 script/Offline.s.sol:Offline
) > "$out/deploy.log" 2>&1 || { cat "$out/deploy.log"; exit 1; }
export MINI_DEMO_REPORT="$out/history.json"
cargo test --locked --offline -p mini-node offline::full_demo -- --ignored --exact
test -s "$MINI_DEMO_REPORT"
python3 tools/replay.py "$MINI_DEMO_REPORT" --html "$out/replay.html"
python3 tools/replay.py "$MINI_DEMO_REPORT"
echo "Open $out/replay.html"
