#!/usr/bin/env bash
# Interactive local EEZ session. Every endpoint is loopback. Only public Anvil accounts are used.
WORK="$(cd "$(dirname "$0")" && pwd)/.work-play"
DEP_REL=deployments/playground.json
E2E_FORK_BLOCK=local
E2E_L1_PORT=18745
E2E_NODE_PORT=18747
MINI_SLOT_MS=500
source "$(dirname "$0")/lib.sh"

play_help() {
  cat <<'HELP'
  deposit 25    Mint 25 A from the L1 faucet and deposit it to the L2 user
  swap 10       Sign one L2 transaction that swaps 10 A through five L1 calls
  stale 10      Move the pool price before that post lands and watch the retry
  fund 50       Deposit 50 A to the demo contract's L2 balance
  demo 20       Have the L1 demo swap 20 A using four deferred L2 calls
  status        Show the two accounts and check the root and vault inventory
  report        Replay all successful posts and refresh the local HTML file
  quit          Stop the node and Anvil, keeping the report on disk
Amounts are in token A, with up to 18 decimal places.
HELP
}

play_status() {
  wait_synced "$NODE" && root_ok && inventory_ok || return 1
  for account in "$U" "$DEMO"; do
    local label="L2 user"
    [ "$account" = "$DEMO" ] && label="L1 demo"
    echo "$label   $(cast from-wei "$(mn balance "$TA" "$account")") A   $(cast from-wei "$(mn balance "$TB" "$account")") B"
  done
  echo "Vault balances match supply. EEZ and the node agree on $(noderoot)"
}

play_report() {
  local args=()
  [ -z "${1:-}" ] || args=(--tx "$1")
  MINI_L1_RPC="$L1" MINI_DEPLOYMENTS="$DEP" "$BIN" history >"$WORK/new.json" 2>"$WORK/replay.log" &&
    python3 "$ROOT/tools/replay.py" "$WORK/new.json" "${args[@]}" --html "$WORK/new.html" &&
    mv "$WORK/new.json" "$WORK/history.json" && mv "$WORK/new.html" "$WORK/replay.html" &&
    python3 "$ROOT/tools/replay.py" "$WORK/history.json" "${args[@]}" || return 1
  echo "Open or refresh $WORK/replay.html"
}

play_action() {
  local action=$1 amount hash receipt who key spender
  amount=$(wei "$2") || return 1
  case "$action" in
    deposit|fund)
      who=$A3; key=$K3; spender=$VAULT
      if [ "$action" = fund ]; then who=$A0; key=$K0; spender=$DEMO; fi
      cast send "$TA" "mint(address,uint256)" "$who" "$amount" --rpc-url "$L1" --private-key "$key" >/dev/null || return 1
      cast send "$TA" "approve(address,uint256)" "$spender" "$amount" --rpc-url "$L1" --private-key "$key" >/dev/null || return 1
      if [ "$action" = fund ]; then
        hash=$(cast send "$DEMO" "fund(address,uint256)" "$TA" "$amount" --rpc-url "$NODE" --private-key "$key" --gas-limit 1500000 --async) || return 1
      else
        hash=$(cast send "$VAULT" "deposit(address,uint256,address)" "$TA" "$amount" "$U" --rpc-url "$NODE" --private-key "$key" --gas-limit 1000000 --async) || return 1
      fi ;;
    swap|stale)
      [ "$action" != stale ] || touch "$WORK/frontrun"
      hash=$(mn send --seed "$SEED" --no-wait round-trip "$amount" 2000) || return 1 ;;
    demo)
      hash=$(cast send "$DEMO" "roundTrip(address,address,uint256,uint256)" "$TA" "$TB" "$amount" 0 \
        --rpc-url "$NODE" --private-key "$K0" --gas-limit 3000000 --async) || return 1 ;;
  esac
  receipt=$(wait_receipt "$hash") || return 1
  echo "$action $2 A · $hash"
  jq -r '.failedAttempts[]? | "Earlier attempt at block \(.l1Block) · \(.reason)"' <<<"$receipt"
  if [ "$(jq -r .status <<<"$receipt")" != included ]; then
    jq -r '"\(.status) · \(.reason)"' <<<"$receipt"
    return 1
  fi
  play_report "$hash" || die "playground" "replay failed, see $WORK/replay.log"
}

build
start_anvil
deploy
export E2E_L1="$L1" E2E_TA="$TA" E2E_AMM="$AMM" E2E_K3="$K3" E2E_A3="$A3" E2E_TRIGGER="$WORK/frontrun"
MINI_PRE_SUBMIT_HOOK="sh \"$ROOT/e2e/frontrun.sh\"" start_node node "$NODE_PORT"
wait_synced "$NODE" || die "playground" "node did not sync"
U=$("$BIN" keygen --seed "$SEED" | jq -er .address) || die "playground" "cannot create L2 account"
echo "Local Anvil $L1 · mini-node $NODE · rollup $RID"
play_action deposit 500 && play_action fund 300 && play_status || die "playground" "could not fund accounts"
play_help
while read -r -p "mini> " action value extra; do
  case "$action" in
    quit|exit) break ;;
    help|'') play_help ;;
    status) play_status || die "playground" "state check failed" ;;
    report) play_report || die "playground" "replay failed" ;;
    deposit|fund|swap|stale|demo)
      if [[ -n "$extra" || ! "$value" =~ ^[0-9]{1,6}([.][0-9]{1,18})?$ || ! "$value" =~ [1-9] ]]; then
        echo "Enter a positive amount below one million, for example $action 10.5"
        continue
      fi
      play_action "$action" "$value" || echo "Action did not finish. Check $WORK/node.log and $WORK/replay.log"
      rm -f "$WORK/frontrun"
      play_status || die "playground" "state check failed" ;;
    *) play_help ;;
  esac
done
echo "Session finished. Replay saved to $WORK/replay.html"
