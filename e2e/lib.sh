# Shared setup for e2e/run.sh and e2e/adversarial.sh (sourced). Anvil test keys only.
set -uo pipefail

# Never inherit the operator's RPC, keys, hooks or live deployment in a local test.
unset MINI_L1_RPC MINI_POSTER_KEY MINI_PROVER_KEY MINI_DEPLOYMENTS MINI_HOLD_FILE MINI_PRE_SUBMIT_HOOK
unset EEZ DEMO_OWNER ROLLUP_OWNER ROLLUP_UPGRADE_OWNER LIQ_A LIQ_B

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
export PATH="$HOME/.foundry/bin:$HOME/.cargo/bin:$PATH"
WORK=${WORK:-"$ROOT/e2e/.work"}
L1_PORT=${E2E_L1_PORT:-18545}; NODE_PORT=${E2E_NODE_PORT:-18547}; FOL_PORT=${E2E_FOLLOWER_PORT:-18548}
L1="http://127.0.0.1:$L1_PORT"; NODE="http://127.0.0.1:$NODE_PORT"; FOL="http://127.0.0.1:$FOL_PORT"
FORK_BLOCK=${E2E_FORK_BLOCK:-24403500}
DEP_REL=${DEP_REL:-deployments/e2e.json}; DEP="$ROOT/contracts/$DEP_REL"
BIN=${MINI_BIN:-"$ROOT/target/release/mini-node"}   # MINI_BIN: test another build

# Anvil's well-known dev accounts (public test keys).
K0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80; A0=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 # deployer, rollup + demo owner
K1=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d                                               # poster
K2=0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a; A2=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC # proof signer
K3=0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6; A3=0x90F79bf6EB2c4f870365E785982E1f101E93b906 # L1 user
SEED=0x1111111111111111111111111111111111111111111111111111111111111111                                             # L2 user (ML-DSA-44)
VKEY=$(cast keccak "eez-mini/e2e/ecdsa-vkey")

FAILED=0; PIDS=()
cleanup() {
  [ "${#PIDS[@]}" -gt 0 ] || return 0
  # pid files too: a node started from a subshell is not in PIDS
  for p in "${PIDS[@]}" $(cat "$WORK"/*.pid 2>/dev/null); do
    [[ "$p" =~ ^[1-9][0-9]*$ ]] && kill "$p" 2>/dev/null
  done
  wait 2>/dev/null
  rm -f "$WORK/hold" "$WORK/frontrun"
}
trap cleanup EXIT
trap "exit 130" INT TERM
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1: $2"; FAILED=1; }
die()  { echo "FAIL  $1: $2"; echo "(logs in $WORK)"; exit 1; }
ck()   { [ "$2" = "$3" ] || { echo "    mismatch in $1: got '$2', expected '$3'" >&2; return 1; }; }

mn()   { "$BIN" --rpc "$NODE" "$@"; }
wei()  { cast to-wei "$1"; }
num()  { awk '{print $1}'; }
calc() { python3 -c "print($1)"; }   # strips cast's "[1e18]" annotations
l1bal(){ cast call "$1" "balanceOf(address)(uint256)" "$2" --rpc-url "$L1" ${3:+--block $3} | num; }
l1root(){ cast call "$EEZ" "rollups(uint64)(address,bytes32,uint256)" "$RID" --rpc-url "$L1" ${1:+--block $1} | sed -n 2p; }
noderoot(){ "$BIN" --rpc "${1:-$NODE}" root | jq -r .root; }
gas_of(){ cast receipt "$1" gasUsed --rpc-url "$L1" --confirmations 0 2>/dev/null || echo n/a; }
wait_receipt() { # $1 = L2 or L1 tx hash [$2 = node url] -> final node receipt JSON
  for _ in $(seq 1 240); do
    r=$("$BIN" --rpc "${2:-$NODE}" receipt "$1" 2>/dev/null); s=$(echo "$r" | jq -r '.status // empty')
    case "$s" in included|dropped|rejected|forwarded|reorged) echo "$r"; return 0;; esac
    sleep 0.5
  done
  echo "timeout waiting for $1" >&2; return 1
}
wait_synced() { # $1 = node url: until its follower reached the L1 head
  local head; head=$(cast block-number --rpc-url "$L1")
  for _ in $(seq 1 240); do
    b=$("$BIN" --rpc "$1" root 2>/dev/null | jq -r '.l1Block // 0')
    [ "${b:-0}" -ge "$head" ] && return 0; sleep 0.5
  done
  return 1
}
inventory_ok() { # vault balance on L1 == L2 supply, for both tokens
  ck "vault A" "$(l1bal "$TA" "$VAULT")" "$(mn supply "$TA")" && ck "vault B" "$(l1bal "$TB" "$VAULT")" "$(mn supply "$TB")"
}
root_ok() { ck "root" "$(l1root)" "$(noderoot)"; }
j() { jq -r ".$1" "${DEPFILE:-$DEP}"; }

build() {
  # Stale PID files can now belong to other processes. Preserve the previous run.
  if [ -e "$WORK" ]; then
    # Keep paths stable for the proxy and hooks, but never move an arbitrary directory.
    case "$WORK" in
      "$ROOT/e2e/.work"|"$ROOT/e2e/.work-adv"|"$ROOT/e2e/.work-play"|"$ROOT/e2e/.work-web")
        mv -- "$WORK" "$WORK.previous-$(date +%s)-$$" || exit 1 ;;
      *) die "setup" "custom WORK already exists: $WORK" ;;
    esac
  fi
  mkdir -p "$WORK" || exit 1
  echo "building mini-node (release)…"
  (cd "$ROOT" && nice cargo build --release -q -p mini-node --bins ${BUILD_EXAMPLES:+--examples}) || die "build" "cargo build failed"
}

start_anvil() {
  local args=()
  if [ "$FORK_BLOCK" = local ]; then
    args+=(--chain-id 10200)
  else
    args+=(--fork-url "${E2E_FORK_URL:-https://rpc.chiadochain.net}")
    [ "$FORK_BLOCK" != latest ] && args+=(--fork-block-number "$FORK_BLOCK")
  fi
  anvil "${args[@]}" --host 127.0.0.1 --port "$L1_PORT" --order fifo --silent >"$WORK/anvil.log" 2>&1 &
  PIDS+=($!); echo $! >"$WORK/anvil.pid"
  local pid=$!
  for _ in $(seq 1 60); do
    kill -0 "$pid" 2>/dev/null || die "1 anvil" "process exited, see $WORK/anvil.log"
    cast chain-id --rpc-url "$L1" >/dev/null 2>&1 && break
    sleep 0.5
  done
  kill -0 "$pid" 2>/dev/null || die "1 anvil" "process exited, check port $L1_PORT"
  [ "$(cast chain-id --rpc-url "$L1" 2>/dev/null)" = 10200 ] || die "1 anvil fork" "anvil did not come up"
  if [ "$FORK_BLOCK" = local ]; then
    (cd "$ROOT/contracts" && forge script script/LocalRegistry.s.sol:LocalRegistry \
      --rpc-url "$L1" --private-key "$K0" --broadcast --slow) >"$WORK/registry.log" 2>&1 ||
        die "1 local registry" "see $WORK/registry.log"
    EEZ=$(awk '/LOCAL_REGISTRY 0x/{print $NF}' "$WORK/registry.log")
    [[ "$EEZ" =~ ^0x[0-9a-fA-F]{40}$ ]] || die "1 local registry" "missing address"
    export EEZ
  fi
}

deploy() { # $1 = deployments file relative to contracts/ (default $DEP_REL); sets the globals below
  local rel=${1:-$DEP_REL} dep="$ROOT/contracts/${1:-$DEP_REL}" tag; tag=$(basename "$rel" .json)
  (
    cd "$ROOT/contracts"
    DEPLOYMENTS_FILE=$rel PROOF_SIGNER=$A2 VKEY=$VKEY \
      forge script script/Deploy.s.sol:DeployApp --rpc-url "$L1" --private-key "$K0" --broadcast --slow >"$WORK/deploy1-$tag.log" 2>&1 || exit 1
    INITIAL_ROOT=$("$BIN" genesis-root --vault "$(jq -r .vault "$dep")") || exit 1
    DEPLOYMENTS_FILE=$rel INITIAL_ROOT=$INITIAL_ROOT \
      forge script script/Deploy.s.sol:RegisterAndInit --rpc-url "$L1" --private-key "$K0" --broadcast --slow >"$WORK/deploy2-$tag.log" 2>&1
  ) || die "1-2 deploy" "forge scripts failed (see $WORK/deploy*-$tag.log)"
  DEPFILE=$dep
  EEZ=$(j eez); RID=$(j rollupId); VAULT=$(j vault); TA=$(j tokenA); TB=$(j tokenB); AMM=$(j amm); DEMO=$(j l1Demo)
  [ "$(j phase)" = registered ] && [ "$(l1root)" = "$(j initialRoot)" ] || die "1-2 deploy" "registration incomplete"
}

# start_node <name> <rpc port> [--follower]; extra MINI_* settings come from the caller's env
# (MINI_L1_RPC defaults to $L1, MINI_DEPLOYMENTS to $DEP).
start_node() {
  local name=$1 port=$2; shift 2
  MINI_L1_RPC=${MINI_L1_RPC:-$L1} MINI_DEPLOYMENTS=${MINI_DEPLOYMENTS:-$DEP} MINI_RPC_ADDR=127.0.0.1:$port \
  MINI_POSTER_KEY=${MINI_POSTER_KEY:-$K1} MINI_PROVER_KEY=$K2 MINI_SUBMIT=anvil MINI_SLOT_MS=${MINI_SLOT_MS:-2000} \
    "$BIN" run "$@" >>"$WORK/$name.log" 2>&1 &
  local pid=$!; PIDS+=($pid); echo $pid >"$WORK/$name.pid"
}
