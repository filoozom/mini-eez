#!/usr/bin/env bash
# Deploy the same gateway and boot an attester for testing with a disposable local chain.
WORK="$(cd "$(dirname "$0")" && pwd)/.work-web"
DEP_REL=deployments/web.json
E2E_FORK_BLOCK=local
E2E_L1_PORT=18845
source "$(dirname "$0")/lib.sh"

mkdir -p "$ROOT/target" || exit 1
exec 9>"$ROOT/target/eez-mini-web.lock" || exit 1
flock -n 9 || die "setup" "a local wallet test session is already running"
build
start_anvil
deploy
(cd "$ROOT/contracts" && DEPLOYMENTS_FILE="$DEP_REL" forge script script/Gateway.s.sol:DeployGateway \
  --rpc-url "$L1" --private-key "$K0" --broadcast --slow) >"$WORK/gateway.log" 2>&1 ||
    die "gateway" "see $WORK/gateway.log"
(cd "$ROOT/contracts" && DEPLOYMENTS_FILE="$DEP_REL" forge script script/Payments.s.sol:DeployPayments \
  --rpc-url "$L1" --private-key "$K0" --broadcast --slow) >"$WORK/payments.log" 2>&1 ||
    die "payments" "see $WORK/payments.log"
for factory in Builder Functions Accounts; do
  (cd "$ROOT/contracts" && DEPLOYMENTS_FILE="$DEP_REL" forge script "script/$factory.s.sol:Deploy$factory" \
    --rpc-url "$L1" --private-key "$K0" --broadcast --slow) >"$WORK/$factory.log" 2>&1 ||
      die "$factory" "see $WORK/$factory.log"
done
export MINI_L1_RPC="$L1" MINI_DEPLOYMENTS="$DEP"
"$BIN" check >"$WORK/check.json" || die "registry" "preflight failed"
echo "Local wallet RPC $L1 · gateway $(j gateway) · rollup $RID"
MINI_WEB_TEST_KEY="$K2" node "$ROOT/web/dev.mjs" --anvil &
pid=$!
PIDS+=("$pid")
if [ "${1:-}" = --test ] || [ "${1:-}" = --compose ]; then
  for _ in {1..100}; do
    kill -0 "$pid" 2>/dev/null || die "wallet" "the local wallet server stopped"
    if curl --silent --fail --max-time 1 http://127.0.0.1:4189/api/attester >"$WORK/attester.json"; then break; fi
    sleep 0.1
  done
  test -s "$WORK/attester.json" || die "wallet" "the test attester did not become ready"
  node "$ROOT/web/test-network.mjs" || die "wallet" "transaction test failed"
  "$BIN" history >"$WORK/history.json" || die "replay" "native follower disagrees"
  python3 "$ROOT/tools/replay.py" "$WORK/history.json" --html "$WORK/replay.html"
  if [ "$1" = --compose ]; then
    python3 "$ROOT/tools/test_compose.py" --anvil || die "compose" "isolated wallet tests failed"
  fi
else
  wait "$pid"
fi
