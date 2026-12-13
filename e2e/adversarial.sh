#!/usr/bin/env bash
# eez-mini adversarial e2e on a local Anvil fork of Chiado: tries to break the node. Anvil test keys
# only, nothing is sent to a live network. Usage: e2e/adversarial.sh
#   env: ONLY="1 5 15"  run only these sections (setup always runs)   SOAK_SECS=300  SOAK_SEED=42
# Sections run in this order: 1 2 3 4 5 6 7 8 9 15 11 10 17 13 14 18 19 20 21 16 12 (12 = reorgs, destructive, last).
WORK="$(cd "$(dirname "$0")" && pwd)/.work-adv"
E2E_L1_PORT=${E2E_L1_PORT:-18645}; E2E_NODE_PORT=${E2E_NODE_PORT:-18647}; E2E_FOLLOWER_PORT=${E2E_FOLLOWER_PORT:-18648}
DEP_REL=deployments/e2e-adv.json
BUILD_EXAMPLES=1
source "$(dirname "$0")/lib.sh"

CRAFT="$ROOT/target/release/examples/craft"
PROXY_PORT=$((L1_PORT + 10)); PROXY="http://127.0.0.1:$PROXY_PORT"; PCTL="$WORK/proxy.json"
K4=0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a                                               # poster of rollup B
K5=0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba; A5=0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc # L1 user 2
K6=0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e; A6=0x976EA74026E726554dB657fA54763abd0C3a0aa9 # price mover
export E2E_L1="$L1" E2E_K3="$K3" E2E_A3="$A3" E2E_TRIGGER="$WORK/frontrun" E2E_HOOKCMD="$WORK/hookcmd"

want() { [ -z "${ONLY:-}" ] || [[ " $ONLY " == *" $1 "* ]]; }
seed() { printf "0x%064x" "$1"; }
l2of() { "$CRAFT" addr --seed "$1"; }
craft() { "$CRAFT" --rid "$RID" --chain 10200 --registry "$EEZ" --vault "$VAULT" "$@"; }
body() { curl -s -m 60 -H 'Content-Type: application/json' --data-binary "$1" "${2:-$NODE}"; }
call() { body "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}" "${3:-$NODE}"; }
sendhex() { call mini_sendTransaction "[\"$1\"]"; }
txh() { sendhex "$1" | jq -r '.result // empty'; }
rcpt() { mn receipt "$1"; }
st() { rcpt "$1" | jq -r '.status // "null"'; }
hold() { touch "$WORK/hold"; }
release() { rm -f "$WORK/hold"; }
posts() { grep -c '\[composer\] posted' "$WORK/node.log"; }
alive() { kill -0 "$(cat "$WORK/$1.pid")" 2>/dev/null; }
proxyof() { cast call "$EEZ" "computeCrossChainProxyAddress(address,uint64)(address)" "$1" "${2:-$RID}" --rpc-url "$L1"; }
cd_() { cast calldata "$@"; }
low() { echo "$1" | tr 'A-F' 'a-f' | sed 's/^0x//'; }
deploy_code() { # runtime hex (no 0x) -> address of a new contract with that code
  local rt=$1; local init; init=$(printf "61%04x80600c6000396000f3" $(( ${#rt} / 2 )))$rt
  cast send --private-key "$K0" --rpc-url "$L1" --create "0x$init" --json | jq -r .contractAddress
}
catcher() { deploy_code "36600060003760006000366000600073$(low "$1")5af160005500"; }
ok_state() { # root (node == L1), inventory == supply, node alive
  wait_synced "$NODE" && alive node && root_ok && inventory_ok
}
quiet() { # clean start for a section: no leftover hook / hold / proxy faults, automine on, node synced
  rm -f "$WORK/hookcmd"; release; echo '{}' >"$PCTL"
  cast rpc evm_setAutomine true --rpc-url "$L1" >/dev/null; wait_synced "$NODE"
}
wait_terminal() { [ -n "$1" ] || { echo '{"status":"no-hash"}'; return 1; }; wait_receipt "$1" >/dev/null; rcpt "$1"; }
start_seq() {
  MINI_L1_RPC="$PROXY" MINI_HOLD_FILE="$WORK/hold" MINI_PRE_SUBMIT_HOOK="sh $ROOT/e2e/advhook.sh" start_node node "$NODE_PORT"
}
l1tx() { # cast send via the node's L1 front -> L1 tx hash (args: key, to, sig, args...; env GL = gas limit)
  local k=$1; shift
  cast send "$@" --private-key "$k" --rpc-url "$NODE" --gas-limit "${GL:-1000000}" --async
}

# ---------------------------------------------------------------- setup
build
start_anvil
echo '{}' >"$PCTL"
python3 "$ROOT/e2e/rpcproxy.py" "$PROXY_PORT" "$L1" "$PCTL" 7 >"$WORK/proxy.log" 2>&1 &
PIDS+=($!); echo $! >"$WORK/proxy.pid"
deploy
start_seq
wait_synced "$NODE" || die "setup" "node did not sync"
U=$(l2of "$SEED"); S2=$(seed 2); S3=$(seed 3); S4=$(seed 4); U2=$(l2of "$S2"); U3=$(l2of "$S3"); U4=$(l2of "$S4")
BRIDGEP=$(j bridgeProxy); LEDGERP=$(proxyof 0x00000000000000000000000000000000000E0002)
for k in "$K3" "$K0" "$K5"; do
  for t in "$TA" "$TB"; do
    a=$(cast wallet address "$k")
    cast send "$t" "mint(address,uint256)" "$a" "$(wei 100000)" --private-key "$k" --rpc-url "$L1" >/dev/null
    cast send "$t" "approve(address,uint256)" "$VAULT" "$(wei 100000000)" --private-key "$k" --rpc-url "$L1" >/dev/null
  done
done
cast send "$TA" "approve(address,uint256)" "$DEMO" "$(wei 100000000)" --private-key "$K0" --rpc-url "$L1" >/dev/null
H=$(l1tx "$K3" "$VAULT" "deposit(address,uint256,address)" "$TA" "$(wei 5000)" "$U")
[ "$(wait_terminal "$H" | jq -r .status)" = included ] || die "setup" "funding deposit failed"
H=$(mn send --seed "$SEED" --no-wait transfer "$TA" "$U2" "$(wei 500)")
wait_receipt "$H" >/dev/null
H=$(mn send --seed "$SEED" --no-wait transfer "$TA" "$U3" "$(wei 500)")
wait_receipt "$H" >/dev/null
ok_state && pass "setup: rollup $RID, node via fault proxy $PROXY, U=$U U2=$U2 U3=$U3 funded" || die "setup" "state"
POISON=$(deploy_code 323314600a57600080fd5b600160005260206000f3)   # reverts unless tx.origin == msg.sender
BASEFEE=$(cast base-fee --rpc-url "$L1")
echo "      (L1 base fee $BASEFEE wei, LEDGER proxy $LEDGERP code $(cast code "$LEDGERP" --rpc-url "$L1" | wc -c) chars, origin-check contract $POISON)"

# ---------------------------------------------------------------- 1. invalid / odd L2 txs
if want 1; then
  N=$(mn nonce "$U")
  for c in "--corrupt-sig:bad signature" "--sign-rid:bad signature"; do
    f=${c%%:*}; [ "$f" = --sign-rid ] && f="--sign-rid $((RID + 1))"
    R=$(sendhex "$(craft --seed "$SEED" --nonce "$N" $f '[]')")
    echo "$R" | jq -r .error.message | grep -q "${c#*:}" && pass "1 L2 tx $f: RPC error '$(echo "$R" | jq -r .error.message)'" || fail "1 $f" "$R"
  done
  GOOD=$(craft --seed "$SEED" --nonce "$N" '[]')
  for v in "0xzz" "${GOOD:0:-20}" "$(craft --seed "$SEED" --nonce "$N" --trailing '[]')" "0x" "\"x\""; do
    R=$(sendhex "$v")
    [ "$(echo "$R" | jq -r '.error.code // empty')" != "" ] || fail "1 malformed" "${v:0:20}… accepted: $R"
  done
  pass "1 malformed hex / truncated / trailing byte / empty: all refused with JSON-RPC errors"

  N=$(mn nonce "$U")
  declare -A CASES=(
    [empty]='[]'
    [zero]="[{\"transfer\":[\"$TA\",\"$A0\",\"0\"]},{\"bridgeOut\":[\"$TA\",\"0\"]},{\"bridgeIn\":[\"$TA\",\"0\"]}]"
    [eoa]="[{\"l1call\":[\"$A0\",\"0x1234\"]}]"
  )
  for k in empty zero eoa; do
    H=$(txh "$(craft --seed "$SEED" --nonce "$N" "${CASES[$k]}")"); R=$(wait_terminal "$H")
    if [ "$(echo "$R" | jq -r .status)" = included ] && ck "nonce" "$(mn nonce "$U")" "$((N + 1))"; then
      pass "1 valid odd tx '$k' included (results $(echo "$R" | jq -c '[.results[]?|[.success,.returnData]]'))"
    else fail "1 $k" "$R"; fi
    N=$((N + 1))
  done
  REPLAY=$(craft --seed "$SEED" --nonce "$N" '[]'); HR=$(txh "$REPLAY"); wait_receipt "$HR" >/dev/null; N=$((N + 1))
  declare -A BAD=(
    [nonce_low]="$(craft --seed "$SEED" --nonce $((N - 1)) "[{\"transfer\":[\"$TA\",\"$A0\",\"1\"]}]")"
    [insufficient]="$(craft --seed "$SEED" --nonce "$N" "[{\"transfer\":[\"$TA\",\"$A0\",\"$(wei 1000000000)\"]}]")"
    [bridgein_noapprove]="$(craft --seed "$SEED" --nonce "$N" "[{\"bridgeIn\":[\"$TA\",\"1\"]}]")"
    [l1call_reverts]="$(craft --seed "$SEED" --nonce "$N" "[{\"l1call\":[\"$TA\",\"$(cd_ "transfer(address,uint256)" "$A0" "$(wei 1000000000)")\"]}]")"
    [resultword_range]="$(craft --seed "$SEED" --nonce "$N" "[{\"l1call\":[\"$A0\",\"0x\"]},{\"transfer\":[\"$TA\",\"$A0\",{\"op\":0,\"word\":0}]}]")"
    [resultword_fwd]="$(craft --seed "$SEED" --nonce "$N" "[{\"transfer\":[\"$TA\",\"$A0\",{\"op\":1,\"word\":0}]},{\"l1call\":[\"$A0\",\"0x\"]}]")"
    [release_not_bridge]="$(craft --seed "$SEED" --nonce "$N" "[{\"l1call\":[\"$VAULT\",\"$(cd_ "release(address,address,uint256)" "$TA" "$A0" 1)\"]}]")"
    [pull_not_bridge]="$(craft --seed "$SEED" --nonce "$N" "[{\"l1call\":[\"$VAULT\",\"$(cd_ "pull(address,address,uint256)" "$TA" "$U" 1)\"]}]")"
  )
  RT0=$(l1root); hold
  declare -A HS=(); for k in "${!BAD[@]}"; do HS[$k]=$(txh "${BAD[$k]}"); done
  release
  for k in "${!BAD[@]}"; do
    R=$(wait_terminal "${HS[$k]}")
    [ "$(echo "$R" | jq -r .status)" = dropped ] && echo "      $k -> dropped: $(echo "$R" | jq -r .reason | head -c 110)" || fail "1 $k" "$R"
  done
  ck "nonce unchanged" "$(mn nonce "$U")" "$N" && ck "root unchanged" "$(l1root)" "$RT0" && ok_state \
    && pass "1 ${#BAD[@]} invalid txs (nonce low, insufficient, BridgeIn w/o approval, reverting L1Call, ResultWord out of range/forward, L1Call to vault.release/pull) all dropped, nothing moved" \
    || fail "1 invalid" "state changed"
  # replay of an included tx
  R=$(sendhex "$REPLAY"); ck "replay hash" "$(echo "$R" | jq -r .result)" "$HR" >/dev/null; sleep 5
  [ "$(st "$HR")" = included ] && ck "nonce" "$(mn nonce "$U")" "$N" && pass "1 replay of an included tx: same hash, still included, no effect" || fail "1 replay" "$(rcpt "$HR")"
  # nonce too high stays pending until the gap is filled
  HH=$(txh "$(craft --seed "$SEED" --nonce $((N + 1)) '[]')"); sleep 6
  S_H=$(st "$HH"); HL=$(txh "$(craft --seed "$SEED" --nonce "$N" '[]')")
  RL=$(wait_terminal "$HL"); RH=$(wait_terminal "$HH")
  [ "$S_H" = pending ] && [ "$(echo "$RL" | jq -r .status)/$(echo "$RH" | jq -r .status)" = included/included ] \
    && pass "1 future nonce: pending while gapped, both included once the gap is filled" || fail "1 future nonce" "$S_H $RL $RH"
  # poison L2 tx (passes the system-call simulation, fails inside the real post) + an innocent L1 deposit
  hold
  HP=$(txh "$(craft --seed "$S4" --nonce 0 "[{\"l1call\":[\"$POISON\",\"0x\"]}]")")
  HD=$(l1tx "$K3" "$VAULT" "deposit(address,uint256,address)" "$TA" "$(wei 3)" "$U4")
  release
  RP=$(wait_terminal "$HP"); RD=$(wait_terminal "$HD")
  if [ "$(echo "$RP" | jq -r .status)" = dropped ] && [ "$(echo "$RD" | jq -r .status)" = included ] && ck "U4" "$(mn balance "$TA" "$U4")" "$(wei 3)" && ok_state; then
    pass "1 poison L2 tx (tx.origin check) dropped; innocent deposit batched with it included"
  else fail "1 poison" "poison: $(echo "$RP" | jq -c '{status,reason,failedAttempts}') deposit: $(echo "$RD" | jq -c '{status,reason,failedAttempts}')"; fi
fi

# ---------------------------------------------------------------- 2. several txs per batch, dependencies
if want 2; then
  N=$(mn nonce "$U"); hold
  HA=$(txh "$(craft --seed "$SEED" --nonce "$N" "[{\"transfer\":[\"$TA\",\"$U2\",\"1\"]}]")")
  HB=$(txh "$(craft --seed "$SEED" --nonce $((N + 1)) "[{\"transfer\":[\"$TA\",\"$U2\",\"2\"]}]")")
  HX=(); for i in $(seq 256 265); do HX+=("$(txh "$(craft --seed "$(seed "$i")" --nonce 0 '[]')")"); done
  release
  RA=$(wait_terminal "$HA"); RB=$(wait_terminal "$HB"); P=$(echo "$RA" | jq -r .l1Tx); okx=0
  for h in "${HX[@]}"; do [ "$(wait_terminal "$h" | jq -r .l1Tx)" = "$P" ] && okx=$((okx + 1)); done
  [ "$(echo "$RB" | jq -r .l1Tx)" = "$P" ] && [ "$okx" = 10 ] && ck "nonce" "$(mn nonce "$U")" "$((N + 2))" && ok_state \
    && pass "2 nonce n and n+1 + 10 other accounts: all 12 in ONE post $P" || fail "2 batch" "$RA $RB okx=$okx"
  # dependency: U2 bridges out to U3's proxy, U3 spends it on L1 in the same batch
  P3=$(proxyof "$U3"); B0=$(l1bal "$TA" "$A5"); N2=$(mn nonce "$U2"); N3=$(mn nonce "$U3")
  hold
  H1=$(txh "$(craft --seed "$S2" --nonce "$N2" "[{\"bridgeOut\":[\"$TA\",\"5\",\"$P3\"]}]")")
  H2=$(txh "$(craft --seed "$S3" --nonce "$N3" "[{\"l1call\":[\"$TA\",\"$(cd_ "transfer(address,uint256)" "$A5" 5)\"]}]")")
  release
  R1=$(wait_terminal "$H1"); R2=$(wait_terminal "$H2")
  [ "$(echo "$R1" | jq -r .status)/$(echo "$R2" | jq -r .status)" = included/included ] && [ "$(echo "$R1" | jq -r .l1Tx)" = "$(echo "$R2" | jq -r .l1Tx)" ] \
    && ck "A5" "$(l1bal "$TA" "$A5")" "$(calc "$B0 + 5")" && ok_state \
    && pass "2 dependent txs in one batch (U3's L1 call spends what U2 bridged out earlier in the batch)" || fail "2 dependency" "$R1 $R2"
  # ... and when the earlier one is dropped
  hold
  H1=$(txh "$(craft --seed "$S2" --nonce $((N2 + 1)) "[{\"bridgeOut\":[\"$TA\",\"$(wei 100000000)\",\"$P3\"]}]")")
  H2=$(txh "$(craft --seed "$S3" --nonce $((N3 + 1)) "[{\"l1call\":[\"$TA\",\"$(cd_ "transfer(address,uint256)" "$A5" "$(wei 100000)")\"]}]")")
  release
  R1=$(wait_terminal "$H1"); R2=$(wait_terminal "$H2")
  [ "$(echo "$R1" | jq -r .status)/$(echo "$R2" | jq -r .status)" = dropped/dropped ] && ok_state \
    && pass "2 earlier tx dropped (insufficient) -> dependent tx dropped too: $(echo "$R2" | jq -r .reason | head -c 90)" || fail "2 dependency drop" "$R1 $R2"
fi

# ---------------------------------------------------------------- 3. two round trips on the same AMM in one batch
if want 3; then
  X=$(wei 200)
  T0=$(cast call "$AMM" "token0()(address)" --rpc-url "$L1"); r0=$(cast call "$AMM" "reserve0()(uint256)" --rpc-url "$L1" | num); r1=$(cast call "$AMM" "reserve1()(uint256)" --rpc-url "$L1" | num)
  [ "$(low "$T0")" = "$(low "$TA")" ] && { RIN=$r0; ROUT=$r1; } || { RIN=$r1; ROUT=$r0; }
  E1=$(calc "$X*997*$ROUT//($RIN*1000+$X*997)"); E2=$(calc "$X*997*($ROUT-$E1)//(($RIN+$X)*1000+$X*997)")
  hold
  HA=$(mn send --seed "$SEED" --no-wait round-trip "$X" 500); HB=$(mn send --seed "$S2" --no-wait round-trip "$X" 500)
  release
  RA=$(wait_terminal "$HA"); RB=$(wait_terminal "$HB")
  OA=$(echo "$RA" | jq -r '.results[2].returnData' | cast to-dec 2>/dev/null); OB=$(echo "$RB" | jq -r '.results[2].returnData' | cast to-dec 2>/dev/null)
  [ "$(echo "$RA" | jq -r .l1Tx)" = "$(echo "$RB" | jq -r .l1Tx)" ] && ck "out1" "$OA" "$E1" && ck "out2" "$OB" "$E2" && ok_state \
    && pass "3 two round trips in one batch: outputs $OA then $OB == getAmountOut math on cumulative reserves" || fail "3 AMM" "$RA $RB (expected $E1 $E2)"
fi

# ---------------------------------------------------------------- 4. BridgeOut to an L1 address, transfers to self / to a fresh address
if want 4; then
  B0=$(l1bal "$TA" "$A6"); BU=$(mn balance "$TA" "$U"); FRESH=0x$(openssl rand -hex 20)
  R=$(mn send --seed "$SEED" bridge-out "$TA" 7 "$A6" | jq .receipt)
  R2=$(mn send --seed "$SEED" transfer "$TA" "$U" 9 | jq .receipt)
  R3=$(mn send --seed "$SEED" transfer "$TA" "$FRESH" 11 | jq .receipt)
  [ "$(echo "$R$R2$R3" | jq -r .status | sort -u)" = included ] && ck "A6 L1" "$(l1bal "$TA" "$A6")" "$(calc "$B0 + 7")" \
    && ck "U" "$(mn balance "$TA" "$U")" "$(calc "$BU - 18")" && ck "fresh" "$(mn balance "$TA" "$FRESH")" 11 && ok_state \
    && pass "4 BridgeOut to L1 address, transfer to self (no-op), transfer to a never-seen address" || fail "4" "$R $R2 $R3"
fi

# ---------------------------------------------------------------- 5. L1 -> L2 edge cases
if want 5; then
  RT0=$(l1root); P0=$(posts)
  H=$(GL=3000000 l1tx "$K0" "$DEMO" "roundTrip(address,address,uint256,uint256)" "$TA" "$TB" 1 0); R=$(wait_terminal "$H")
  [ "$(echo "$R" | jq -r .status)" = rejected ] && echo "      reverts after an L2 call -> $(echo "$R" | jq -r .reason | head -c 100)" || fail "5 revert after L2 call" "$R"
  H=$(l1tx "$K3" "$VAULT" "withdraw(address,uint256,address)" "$TA" "$(wei 999999)" "$A3"); R=$(wait_terminal "$H")
  [ "$(echo "$R" | jq -r .status)" = rejected ] && echo "      failing L2 call (direct) -> $(echo "$R" | jq -r .reason | head -c 100)" || fail "5 failing L2 call" "$R"
  ck "no post" "$(posts)" "$P0" && ck "root" "$(l1root)" "$RT0" && pass "5 L1 tx reverting after an L2 call, and one whose L2 call fails: rejected, nothing posted" || fail "5 rejected" "posts"
  C=$(catcher "$VAULT")
  H=$(l1tx "$K0" "$C" "withdraw(address,uint256,address)" "$TA" "$(wei 5)" "$A0"); R=$(wait_terminal "$H")
  [ "$(echo "$R" | jq -r '.status + " " + (.calls[0].success|tostring)')" = "included false" ] && ck "catch flag" "$(cast storage "$C" 0 --rpc-url "$L1" | cast to-dec)" 0 \
    && ck "root" "$(l1root)" "$RT0" && ok_state && pass "5 try/catch contract around a failing L2 call: included, failing entry, root unchanged" || fail "5 catch" "$R"
  B0=$(cast balance "$A6" --rpc-url "$L1"); H=$(cast send "$A6" --value 12345 --private-key "$K5" --rpc-url "$NODE" --gas-limit 21000 --async)
  R=$(wait_terminal "$H")
  [ "$(echo "$R" | jq -r .status)" = forwarded ] && sleep 1 && ck "L1 balance" "$(cast balance "$A6" --rpc-url "$L1")" "$(calc "$B0 + 12345")" \
    && pass "5 L1 tx without L2 calls: forwarded and landed on L1" || fail "5 forward" "$R"
  NA3=$(cast nonce "$A3" --rpc-url "$L1"); DEP_CALL=("$VAULT" "deposit(address,uint256,address)" "$TA" 1 "$U")
  H1=$(cast send "${DEP_CALL[@]}" --private-key "$K3" --rpc-url "$NODE" --gas-limit 1000000 --nonce $((NA3 + 5)) --async)
  H2=$(cast send "${DEP_CALL[@]}" --private-key "$K3" --rpc-url "$NODE" --gas-limit 40000 --async)
  NEWK=0x$(openssl rand -hex 32)
  H3=$(cast send "${DEP_CALL[@]}" --private-key "$NEWK" --rpc-url "$NODE" --gas-limit 1000000 --gas-price 1000000000 --async)
  H4=$(cast send "${DEP_CALL[@]}" --private-key "$K3" --rpc-url "$NODE" --gas-limit 1000000 --gas-price 1 --priority-gas-price 0 --async)
  for h in "$H1:nonce+5" "$H2:gas 40k" "$H3:no funds" "$H4:fee cap 1 wei < base fee $BASEFEE"; do
    R=$(wait_terminal "${h%%:*}"); [ "$(echo "$R" | jq -r .status)" = rejected ] && echo "      ${h#*:} -> rejected: $(echo "$R" | jq -r .reason | head -c 90)" || fail "5 ${h#*:}" "$R"
  done
  ok_state && pass "5 wrong nonce / too little gas / no funds / fee cap below base fee: rejected, node healthy" || fail "5 invalid L1" "state"
  BU=$(mn balance "$TA" "$U"); RAW=$(cast mktx "${DEP_CALL[@]}" --private-key "$K3" --rpc-url "$L1" --gas-limit 1000000)
  hold; X1=$(call eth_sendRawTransaction "[\"$RAW\"]" | jq -r .result); X2=$(call eth_sendRawTransaction "[\"$RAW\"]" | jq -r .result); release
  R=$(wait_terminal "$X1"); X3=$(call eth_sendRawTransaction "[\"$RAW\"]" | jq -r .result); sleep 5
  [ "$X1" = "$X2" ] && [ "$X1" = "$X3" ] && [ "$(echo "$R" | jq -r .status)" = included ] && ck "credited once" "$(mn balance "$TA" "$U")" "$(calc "$BU + 1")" && ok_state \
    && pass "5 same raw L1 tx submitted 3x (twice before, once after inclusion): applied once" || fail "5 dup raw" "$X1 $X2 $X3 $R"
  BA5=$(l1bal "$TA" "$A5"); N=$(mn nonce "$U"); hold
  HA=$(l1tx "$K3" "$VAULT" "deposit(address,uint256,address)" "$TA" 2 "$U2")
  HB=$(l1tx "$K0" "$VAULT" "deposit(address,uint256,address)" "$TB" 3 "$U2")
  HL=$(txh "$(craft --seed "$SEED" --nonce "$N" "[{\"transfer\":[\"$TA\",\"$A5\",\"7\"]}]")")
  HW=$(l1tx "$K5" "$VAULT" "withdraw(address,uint256,address)" "$TA" 7 "$A5")   # needs HL (same batch)
  release
  RA=$(wait_terminal "$HA"); RB=$(wait_terminal "$HB"); RL=$(wait_terminal "$HL"); RW=$(wait_terminal "$HW")
  [ "$(echo "$RA$RB$RL$RW" | jq -r .status | sort -u)" = included ] && [ "$(echo "$RA$RB$RW" | jq -r .post | sort -u)" = "$(echo "$RL" | jq -r .l1Tx)" ] \
    && ck "A5 L1" "$(l1bal "$TA" "$A5")" "$(calc "$BA5 + 7")" && ok_state \
    && pass "5 two L1 users in one slot + an L1 withdraw that depends on an L2 tx of the same batch: one post" || fail "5 multi" "$RA $RB $RL $RW"
fi

# ---------------------------------------------------------------- 6/7. STATICCALL / value into a module proxy; unauthorised mint
if want 6 || want 7; then
  RT0=$(l1root); SUP=$(mn supply "$TA")
  SC=$(deploy_code "$(echo "36600060003760006000366000 73$(low "$BRIDGEP")5afa60005500" | tr -d ' ')")
  H=$(l1tx "$K0" "$SC" "mint(address,address,uint256)" "$TA" "$U" 1); R=$(wait_terminal "$H")
  H2=$(cast send "$BRIDGEP" "mint(address,address,uint256)" "$TA" "$A0" 1 --value 1 --private-key "$K0" --rpc-url "$NODE" --gas-limit 500000 --async); R2=$(wait_terminal "$H2")
  [ "$(echo "$R$R2" | jq -r .status | sort -u)" = rejected ] && ck "root" "$(l1root)" "$RT0" && ok_state \
    && pass "6 STATICCALL into the BRIDGE proxy and ETH value into BRIDGE proxy: rejected ($(echo "$R" | jq -r .reason | head -c 60))" || fail "6" "$R $R2"
  H=$(l1tx "$K3" "$BRIDGEP" "mint(address,address,uint256)" "$TA" "$A3" "$(wei 1000)"); R=$(wait_terminal "$H")
  C=$(catcher "$BRIDGEP"); H2=$(l1tx "$K3" "$C" "mint(address,address,uint256)" "$TA" "$A3" "$(wei 1000)"); R2=$(wait_terminal "$H2")
  [ "$(echo "$R" | jq -r .status)" = rejected ] && [ "$(echo "$R2" | jq -r '.status + " " + (.calls[0].success|tostring)')" = "included false" ] \
    && ck "supply" "$(mn supply "$TA")" "$SUP" && ck "root" "$(l1root)" "$RT0" && ok_state \
    && pass "7 BRIDGE.mint from a non-vault L1 caller: direct -> rejected, via try/catch -> failing entry ($(echo "$R2" | jq -r .calls[0].returnData | cut -c1-10)…), nothing minted" || fail "7" "$R $R2"
  if [ "$(cast code "$LEDGERP" --rpc-url "$L1")" = 0x ]; then
    C=$(catcher "$LEDGERP"); P0=$(posts)
    H=$(l1tx "$K0" "$C" "balanceOf(address,address)" "$TA" "$U"); R=$(wait_terminal "$H")
    [ "$(echo "$R" | jq -r .status)" = forwarded ] && ck "posts" "$(posts)" "$P0" \
      && pass "7b low-level call into the not-yet-deployed LEDGER proxy (a no-op on L1): no L2 call, forwarded" \
      || fail "7b phantom L2 call" "$(echo "$R" | jq -c '{status,calls}') posts $P0 -> $(posts)"
  fi
fi

# ---------------------------------------------------------------- 8. stale results
if want 8; then
  # 8a: L1->L2: the AMM moves between simulation and inclusion; the user's roundTrip reverts on L1
  H=$(GL=1500000 l1tx "$K0" "$DEMO" "fund(address,uint256)" "$TA" "$(wei 100)"); wait_receipt "$H" >/dev/null
  DA=$(mn balance "$TA" "$DEMO"); DB=$(mn balance "$TB" "$DEMO"); RT0=$(l1root)
  Q=$(cast call "$AMM" "getAmountOut(address,uint256)(uint256)" "$TA" "$(wei 50)" --rpc-url "$L1" | num)
  echo "touch $WORK/frontrun; E2E_TA=$TA E2E_AMM=$AMM sh $ROOT/e2e/frontrun.sh" >"$WORK/hookcmd"
  H=$(GL=3000000 l1tx "$K0" "$DEMO" "roundTrip(address,address,uint256,uint256)" "$TA" "$TB" "$(wei 50)" "$Q"); R=$(wait_terminal "$H")
  [ "$(echo "$R" | jq -r .status)" != included ] && [ ! -f "$WORK/hookcmd" ] && ck "demo A" "$(mn balance "$TA" "$DEMO")" "$DA" && ck "demo B" "$(mn balance "$TB" "$DEMO")" "$DB" \
    && ck "root" "$(l1root)" "$RT0" && ok_state \
    && pass "8a stale L1->L2: price moved after the final check, roundTrip reverted on L1 -> $(echo "$R" | jq -r '.status + ": " + .reason'), L2 untouched" || fail "8a" "$R"
  # 8b: first L2 tx fine, second stale (+ a deferred deposit behind it)
  N=$(mn nonce "$U"); BU3=$(mn balance "$TA" "$U3"); BA0=$(l1bal "$TA" "$A0")
  echo "touch $WORK/frontrun; E2E_TA=$TA E2E_AMM=$AMM sh $ROOT/e2e/frontrun.sh" >"$WORK/hookcmd"
  hold
  H1=$(txh "$(craft --seed "$SEED" --nonce "$N" "[{\"transfer\":[\"$TA\",\"$U2\",\"1\"]}]")")
  H2=$(mn send --seed "$S2" --no-wait round-trip "$(wei 50)" 2000)
  HD=$(l1tx "$K0" "$VAULT" "deposit(address,uint256,address)" "$TA" 4 "$U3")
  release
  R1=$(wait_terminal "$H1"); R2=$(wait_terminal "$H2"); RD=$(wait_terminal "$HD"); P=$(echo "$R1" | jq -r .l1Tx)
  if [ "$(echo "$R1" | jq -r .status)" = included ] && [ "$(echo "$R2" | jq -r .failedAttempts[0].l1Tx)" = "$P" ] \
     && [ "$(echo "$R2" | jq -r .status)" != pending ] && [ "$(echo "$RD" | jq -r .status)" != pending ] \
     && cast receipt "$P" --rpc-url "$L1" --json | jq -e '.logs | length > 0' >/dev/null && ok_state; then
    pass "8b batch [ok, stale, deposit]: tx1 effective, tx2 skipped -> $(echo "$R2" | jq -r .status) on retry, deposit -> $(echo "$RD" | jq -r .status) (U3 $(mn balance "$TA" "$U3") vs $BU3), root == L1"
  else fail "8b" "R1 $(echo "$R1" | jq -c .) R2 $(echo "$R2" | jq -c .) RD $(echo "$RD" | jq -c .)"; fi
fi

# ---------------------------------------------------------------- 9. deferred entries posted, user tx missing from the block
if want 9; then
  BU=$(mn balance "$TA" "$U"); RT0=$(l1root)
  echo "cast send $A0 --value 0 --private-key $K0 --rpc-url $L1" >"$WORK/hookcmd"   # burns the user's nonce
  H=$(l1tx "$K0" "$VAULT" "deposit(address,uint256,address)" "$TA" 6 "$U"); R=$(wait_terminal "$H")
  sleep 4; wait_synced "$NODE"
  H2=$(mn send --seed "$SEED" --no-wait transfer "$TA" "$U2" 1); R2=$(wait_terminal "$H2")
  [ "$(echo "$R" | jq -r .status)" != included ] && ck "U" "$(mn balance "$TA" "$U")" "$(calc "$BU - 1")" && [ "$(echo "$R2" | jq -r .status)" = included ] && ok_state \
    && pass "9 post landed without its user tx: deposit -> $(echo "$R" | jq -r '.status + " (" + .reason + ")"'), root consistent, next batch fine" || fail "9" "$R $R2"
fi

# ---------------------------------------------------------------- 15. RPC robustness
if want 15; then
  ok=1
  e() { local r; r=$(body "$1"); echo "$r" | jq -e "$2" >/dev/null || { echo "    $1 -> $r" >&2; ok=0; }; }
  e '{bad json' '.error.code == -32700'
  e '{"jsonrpc":"2.0","id":7,"method":"mini_nope","params":[]}' '.error.code == -32601 and .id == 7'
  e '{"jsonrpc":"2.0","id":7,"method":"anvil_setBalance","params":["0x0000000000000000000000000000000000000001","0x1"]}' '.error.code == -32601'
  e '{"jsonrpc":"2.0","id":7,"method":"debug_traceTransaction","params":["0x00"]}' '.error.code == -32601'
  e '{"jsonrpc":"2.0","id":1,"method":"mini_getBalance","params":[1,2]}' '.error'
  e '{"jsonrpc":"2.0","id":1,"method":"mini_getBalance","params":"x"}' '.error'
  e '{"jsonrpc":"2.0","id":1,"method":"mini_getTransactionReceipt","params":["0x12"]}' '.error'
  e '{"jsonrpc":"2.0","id":1,"method":"mini_sendTransaction","params":[123]}' '.error'
  e '{"jsonrpc":"2.0","id":1,"method":"eth_sendRawTransaction","params":["0x02"]}' '.error'
  e '[{"jsonrpc":"2.0","id":1,"method":"mini_info","params":[]},{"jsonrpc":"2.0","id":2,"method":"eth_chainId","params":[]},{"jsonrpc":"2.0","id":3,"method":"mini_nope"}]' \
    'length == 3 and .[0].result.rollupId != null and .[1].result == "0x27d8" and .[2].error != null'
  e '[]' '.'
  e '"just a string"' '.error'
  python3 -c "import sys;sys.stdout.write('{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"mini_info\",\"params\":[\"'+'a'*(64<<20)+'\"]}')" >"$WORK/huge.json"
  RH=$(curl -s -m 60 -H 'Content-Type: application/json' --data-binary @"$WORK/huge.json" "$NODE" | head -c 300); rm -f "$WORK/huge.json"
  echo "$RH" | grep -q '"error"' || { echo "    64 MB body -> $RH" >&2; ok=0; }
  alive node && [ $ok = 1 ] && pass "15 malformed JSON, unknown methods (-32601, no admin/debug/anvil passthrough), wrong params, batch, 64 MB body" || fail "15 rpc" "see above"
  [ "$(cast chain-id --rpc-url "$NODE")" = 10200 ] && ck "block" "$(cast block-number --rpc-url "$NODE")" "$(cast block-number --rpc-url "$L1")" \
    && ck "balance" "$(cast balance "$A0" --rpc-url "$NODE")" "$(cast balance "$A0" --rpc-url "$L1")" \
    && ck "call" "$(cast call "$TA" "balanceOf(address)(uint256)" "$VAULT" --rpc-url "$NODE")" "$(cast call "$TA" "balanceOf(address)(uint256)" "$VAULT" --rpc-url "$L1")" \
    && pass "15 eth_* passthrough via cast: chain-id, block-number, balance, call" || fail "15 passthrough" ""
  # 50 parallel senders + readers
  for i in $(seq 512 561); do craft --seed "$(seed "$i")" --nonce 0 '[]' >"$WORK/p$i.hex"; done
  T0=$(date +%s)
  for i in $(seq 512 561); do
    (txh "$(cat "$WORK/p$i.hex")" >"$WORK/p$i.h") &
    (mn info >/dev/null; mn root >/dev/null; cast block-number --rpc-url "$NODE" >/dev/null) &
  done
  wait_children() { for _ in $(seq 1 120); do [ "$(jobs -rp | wc -l)" -le 0 ] && return; sleep 0.5; done; }
  for i in $(seq 512 561); do while [ ! -s "$WORK/p$i.h" ]; do sleep 0.2; done; done
  inc=0; for i in $(seq 512 561); do [ "$(wait_terminal "$(cat "$WORK/p$i.h")" | jq -r .status)" = included ] && inc=$((inc + 1)); done
  [ "$inc" = 50 ] && ok_state && pass "15 50 parallel mini_sendTransaction + 150 parallel reads: 50/50 included in $(( $(date +%s) - T0 ))s" || fail "15 parallel" "$inc/50"
  rm -f "$WORK"/[pq]*.h "$WORK"/[pq]*.hex
fi

# ---------------------------------------------------------------- 11. L1 RPC flakiness
if want 11; then
  : >"$PCTL.stats"
  echo '{"fail":0.15,"hang":0.004,"hang_s":31,"delay":0.02,"lose_send":0.5}' >"$PCTL"
  T_END=$(( $(date +%s) + ${FLAKY_SECS:-90} )); FHS=()
  declare -A LAST=()
  pending_() { [ -n "${LAST[$1]:-}" ] && [ "$(st "${LAST[$1]}")" = pending ]; }
  while [ "$(date +%s)" -lt "$T_END" ]; do
    for who in "$SEED" "$S2" "$S3"; do
      pending_ "$who" && continue
      N_=$(mn nonce "$(l2of "$who")")
      h=$(txh "$(craft --seed "$who" --nonce "$N_" "[{\"transfer\":[\"$TA\",\"$U4\",\"1\"]}]")")
      [ -n "$h" ] && { LAST[$who]=$h; FHS+=("$h"); }
    done
    if ! pending_ K5; then
      RAW=$(cast mktx "$VAULT" "deposit(address,uint256,address)" "$TB" 1 "$U3" --private-key "$K5" --rpc-url "$L1" --gas-limit 1000000)
      h=$(call eth_sendRawTransaction "[\"$RAW\"]" | jq -r '.result // empty')
      [ -n "$h" ] && { LAST[K5]=$h; FHS+=("$h"); }
    fi
    sleep 2
  done
  echo '{}' >"$PCTL"
  stats=$(sort "$PCTL.stats" | uniq -c | tr '\n' ' ')
  term=0; tot=0; for h in "${FHS[@]}"; do [ -z "$h" ] && continue; tot=$((tot + 1)); wait_receipt "$h" >/dev/null && term=$((term + 1)); done
  stat_counts=$(for h in "${FHS[@]}"; do [ -n "$h" ] && st "$h"; done | sort | uniq -c | tr '\n' ' ')
  [ "$term" = "$tot" ] && ok_state && pass "11 ${FLAKY_SECS:-90}s of injected L1 RPC faults ($stats): node alive, $tot txs all terminal ($stat_counts), root == L1, inventory ok" \
    || fail "11 flaky" "terminal $term/$tot ($stat_counts), faults $stats; open: $(for h in "${FHS[@]}"; do [ "$(st "$h")" = pending ] && rcpt "$h" | jq -c .; done)"
fi

# ---------------------------------------------------------------- 10. kill -9 and restart
if want 10; then
  quiet
  restart() { kill -9 "$(cat "$WORK/node.pid")" 2>/dev/null; sleep 0.5; echo "---- restart" >>"$WORK/node.log"; start_seq; wait_synced "$NODE"; }
  # 10a: post sent, not yet mined (L2-only batch: a plain tx that waits in the pool)
  wait_synced "$NODE"; sleep 3
  echo "cast rpc evm_setAutomine false --rpc-url $L1" >"$WORK/hookcmd"; P0=$(posts)
  H=$(mn send --seed "$SEED" --no-wait transfer "$TA" "$U2" 2)
  for _ in $(seq 1 60); do [ "$(posts)" -gt "$P0" ] && break; sleep 0.5; done
  rm -f "$WORK/hookcmd"   # if no post went out, the hook must not fire in a later section
  kill -9 "$(cat "$WORK/node.pid")"; cast rpc evm_mine --rpc-url "$L1" >/dev/null; cast rpc evm_setAutomine true --rpc-url "$L1" >/dev/null
  restart; R=$(rcpt "$H")
  [ "$(echo "$R" | jq -r .status)" = included ] && ok_state && pass "10a kill -9 between submit and inclusion: restarted node re-derived the post, receipt rebuilt from L1" || fail "10a" "$R"
  # 10b: right after inclusion
  RT0=$(l1root); H=$(mn send --seed "$SEED" --no-wait transfer "$TA" "$U2" 3)
  for _ in $(seq 1 200); do [ "$(l1root)" != "$RT0" ] && break; sleep 0.1; done; kill -9 "$(cat "$WORK/node.pid")"
  restart; R=$(rcpt "$H")
  [ "$(echo "$R" | jq -r .status)" = included ] && ok_state && pass "10b kill -9 right after inclusion: re-derived, receipt included" || fail "10b" "$R"
  # 10c: pending txs are lost (documented), resubmission works
  hold; N=$(mn nonce "$U"); T=$(craft --seed "$SEED" --nonce "$N" "[{\"transfer\":[\"$TA\",\"$U2\",\"4\"]}]"); H=$(txh "$T")
  HD=$(l1tx "$K5" "$VAULT" "deposit(address,uint256,address)" "$TA" 1 "$U2")
  restart; release; sleep 5; S_LOST="$(st "$H")/$(st "$HD")"
  H2=$(txh "$T"); R=$(wait_terminal "$H2")
  [ "$S_LOST" = "null/null" ] && [ "$(echo "$R" | jq -r .status)" = included ] && ok_state && grep -qi "lost" "$ROOT/README.md" \
    && pass "10c kill -9 with pending txs: they are lost (receipt null, documented in README), resubmitted L2 tx included" || fail "10c" "$S_LOST $R"
fi

# ---------------------------------------------------------------- 17. slow post: lands after its retry was sent
if want 17; then
  quiet; BU=$(mn balance "$TA" "$U4"); P0=$(posts)
  echo "cast rpc evm_setAutomine false --rpc-url $L1" >"$WORK/hookcmd"        # the post waits in the pool
  H=$(mn send --seed "$SEED" --no-wait transfer "$TA" "$U4" 5)
  for _ in $(seq 1 60); do [ "$(posts)" -gt "$P0" ] && break; sleep 0.5; done
  rm -f "$WORK/hookcmd"
  cast rpc anvil_setNextBlockBaseFeePerGas 1000000000000 --rpc-url "$L1" >/dev/null   # now it is underpriced
  cast rpc anvil_mine 25 --rpc-url "$L1" >/dev/null                                  # past its deadline
  for _ in $(seq 1 60); do [ "$(posts)" -gt $((P0 + 1)) ] && break; sleep 0.5; done   # the retry post
  S_MID=$(st "$H"); NP=$(( $(posts) - P0 ))
  cast rpc anvil_mine 150 --rpc-url "$L1" >/dev/null                                 # base fee decays: both land
  cast rpc evm_setAutomine true --rpc-url "$L1" >/dev/null; sleep 4; wait_synced "$NODE"; sleep 4
  R=$(rcpt "$H")
  [ "$NP" -ge 2 ] && [ "$(echo "$R" | jq -r .status)" = included ] && ck "credited once" "$(mn balance "$TA" "$U4")" "$(calc "$BU + 5")" && ok_state \
    && pass "17 post stuck in the pool past its deadline, retry post sent, then the first landed: receipt included (was '$S_MID' meanwhile), applied once" \
    || fail "17 slow post" "posts $NP, mid '$S_MID', final $(echo "$R" | jq -c '{status,reason,l1Block,failedAttempts}')"
fi

# ---------------------------------------------------------------- 13. a second rollup on the same registry
if want 13; then
  quiet; SAVE=("$EEZ" "$RID" "$VAULT" "$TA" "$TB" "$AMM" "$DEMO")
  deploy deployments/e2e-adv-b.json; RIDB=$RID; TAB=$TA; VAULTB=$VAULT; DEPFILE=$DEP
  EEZ=${SAVE[0]}; RID=${SAVE[1]}; VAULT=${SAVE[2]}; TA=${SAVE[3]}; TB=${SAVE[4]}; AMM=${SAVE[5]}; DEMO=${SAVE[6]}
  NODEB="http://127.0.0.1:$((NODE_PORT + 2))"
  MINI_DEPLOYMENTS="$ROOT/contracts/deployments/e2e-adv-b.json" MINI_POSTER_KEY=$K4 MINI_HOLD_FILE="$WORK/holdB" start_node nodeB $((NODE_PORT + 2))
  wait_synced "$NODEB"
  cast send "$TAB" "mint(address,uint256)" "$A3" "$(wei 100)" --private-key "$K3" --rpc-url "$L1" >/dev/null
  cast send "$TAB" "approve(address,uint256)" "$VAULTB" "$(wei 100)" --private-key "$K3" --rpc-url "$L1" >/dev/null
  H=$(cast send "$VAULTB" "deposit(address,uint256,address)" "$TAB" "$(wei 50)" "$U" --private-key "$K3" --rpc-url "$NODEB" --gas-limit 1000000 --async)
  RB0=$(wait_receipt "$H" "$NODEB")
  # same block: automine off, both nodes post, then one block
  cast rpc evm_setAutomine false --rpc-url "$L1" >/dev/null; P0=$(posts); PB0=$(grep -c 'posted' "$WORK/nodeB.log")
  HA=$(mn send --seed "$SEED" --no-wait transfer "$TA" "$U2" 1)
  HB=$("$BIN" --rpc "$NODEB" send --seed "$SEED" --no-wait transfer "$TAB" "$U2" 2)
  for _ in $(seq 1 60); do [ "$(posts)" -gt "$P0" ] && [ "$(grep -c 'posted' "$WORK/nodeB.log")" -gt "$PB0" ] && break; sleep 0.5; done
  cast rpc evm_mine --rpc-url "$L1" >/dev/null; cast rpc evm_setAutomine true --rpc-url "$L1" >/dev/null
  RA=$(wait_terminal "$HA"); RB=$(wait_receipt "$HB" "$NODEB")
  HA2=$(mn send --seed "$SEED" --no-wait transfer "$TA" "$U2" 1); HB2=$("$BIN" --rpc "$NODEB" send --seed "$SEED" --no-wait transfer "$TAB" "$U2" 2)
  RA2=$(wait_terminal "$HA2"); RB2=$(wait_receipt "$HB2" "$NODEB"); wait_synced "$NODEB"
  LRB=$(cast call "$EEZ" "rollups(uint64)(address,bytes32,uint256)" "$RIDB" --rpc-url "$L1" | sed -n 2p)
  if [ "$(echo "$RB0$RA$RB$RA2$RB2" | jq -r .status | sort -u)" = included ] && ck "same block" "$(echo "$RA" | jq -r .l1Block)" "$(echo "$RB" | jq -r .l1Block)" \
     && ck "B root" "$(noderoot "$NODEB")" "$LRB" && ck "B bal" "$("$BIN" --rpc "$NODEB" balance "$TAB" "$U2")" 4 && alive nodeB && ok_state; then
    pass "13 second rollup $RIDB + its own node on the same registry: posts of both rollups in one block ($(echo "$RA" | jq -r .l1Block)) and in adjacent blocks; both roots == L1"
  else fail "13 two rollups" "A $RA B $RB A2 $RA2 B2 $RB2"; fi
  kill "$(cat "$WORK/nodeB.pid")"
fi

# ---------------------------------------------------------------- 14. follower strictness
if want 14; then
  for mode in flip_input drop_consumed; do
    port=$((PROXY_PORT + 1)); ctl="$WORK/proxy-$mode.json"; echo "{\"$mode\": true}" >"$ctl"
    python3 "$ROOT/e2e/rpcproxy.py" "$port" "$L1" "$ctl" >"$WORK/proxy-$mode.log" 2>&1 & ppid=$!; PIDS+=($ppid); sleep 1
    MINI_L1_RPC="http://127.0.0.1:$port" start_node "fol-$mode" $((FOL_PORT + 5)) --follower
    for _ in $(seq 1 120); do alive "fol-$mode" || break; sleep 0.5; done
    if ! alive "fol-$mode" && grep -q "derivation failed" "$WORK/fol-$mode.log"; then
      pass "14 follower reading tampered L1 data ($mode): halted: $(grep -m1 'error:' "$WORK/fol-$mode.log" | head -c 160)"
    else fail "14 $mode" "follower still running or no clear error: $(tail -2 "$WORK/fol-$mode.log")"; kill "$(cat "$WORK/fol-$mode.pid")" 2>/dev/null; fi
    kill $ppid 2>/dev/null
  done
fi

# ---------------------------------------------------------------- 18. an oversized L2 tx
if want 18; then
  # oversized: 1 MB of L1Call data (cannot fit any post), sent together with an innocent tx
  python3 -c "import json;print(json.dumps([{'l1call':['$A0','0x'+'ab'*1000000]}]))" >"$WORK/big.json"
  hold
  craft --seed "$S4" --nonce 0 "@$WORK/big.json" | sed 's/^/["/;s/$/"]/' >"$WORK/big.params"
  printf '{"jsonrpc":"2.0","id":1,"method":"mini_sendTransaction","params":%s}' "$(cat "$WORK/big.params")" >"$WORK/big.body"
  RB=$(curl -s -m 60 -H 'Content-Type: application/json' --data-binary @"$WORK/big.body" "$NODE")
  HBIG=$(echo "$RB" | jq -r '.result // empty')
  N=$(mn nonce "$U"); HI=$(txh "$(craft --seed "$SEED" --nonce "$N" '[]')")
  release
  RI=$(wait_terminal "$HI")
  if [ "$(echo "$RI" | jq -r .status)" = included ] && { [ -z "$HBIG" ] || [ "$(st "$HBIG")" = dropped ]; } && ok_state; then
    pass "18 oversized tx (1 MB): $( [ -z "$HBIG" ] && echo "refused at RPC: $(echo "$RB" | jq -r .error.message)" || echo dropped ); innocent tx in the same slot included"
  else fail "18 oversized" "big: $(echo "$RB" | head -c 200) $( [ -n "$HBIG" ] && rcpt "$HBIG" | head -c 300); innocent: $RI"; fi
fi

# ---------------------------------------------------------------- 19. a backlog bigger than one post
if want 19; then
  # a backlog bigger than one post can carry
  for i in $(seq 1024 1223); do craft --seed "$(seed "$i")" --nonce 0 '[]' >"$WORK/q$i.hex"; done
  hold; for i in $(seq 1024 1223); do txh "$(cat "$WORK/q$i.hex")" >"$WORK/q$i.h"; done; P0=$(posts); T0=$(date +%s); release
  inc=0; for i in $(seq 1024 1223); do [ "$(wait_terminal "$(cat "$WORK/q$i.h")" | jq -r .status)" = included ] && inc=$((inc + 1)); done
  [ "$inc" = 200 ] && ok_state && pass "19 backlog of 200 L2 txs: 200/200 included in $(( $(posts) - P0 )) posts, $(( $(date +%s) - T0 ))s" || fail "19 backlog" "$inc/200 included ($(( $(posts) - P0 )) posts)"
  rm -f "$WORK"/q*.h "$WORK"/q*.hex
fi

# ---------------------------------------------------------------- 20. L1 RPC error while settling an L1 tx
if want 20; then
  RAW=$(cast mktx "$VAULT" "deposit(address,uint256,address)" "$TB" 1 "$U3" --private-key "$K5" --rpc-url "$L1" --gas-limit 1000000)
  H=$(cast keccak "$RAW"); : >"$PCTL.stats"; echo "{\"fail_receipt_of\":\"$H\"}" >"$PCTL"
  call eth_sendRawTransaction "[\"$RAW\"]" >/dev/null
  R=$(wait_receipt "$H"); echo '{}' >"$PCTL"
  [ "$(echo "$R" | jq -r .status)" = included ] && grep -q fail_receipt "$PCTL.stats" && ok_state \
    && pass "20 L1 RPC error on the user tx receipt while settling: settle retried next tick, receipt included" \
    || fail "20" "${R:-still $(st "$H")}, faults: $(tr '\n' ' ' <"$PCTL.stats")"
fi

# ---------------------------------------------------------------- 21. one failed Anvil submission call, no other L1 traffic
if want 21; then
  # The pre-submit hook arms the proxy right before submission; once the post is logged the faults
  # are lifted. Nothing else makes L1 blocks meanwhile: the node itself must get the batch decided.
  arm() { # $1 = fail_methods JSON list, set by the hook of the next submission
    quiet; P0=$(posts); T0=$(date +%s); : >"$PCTL.stats"
    printf "echo '{\"fail_methods\":%s}' >%s\n" "$1" "$PCTL" >"$WORK/hookcmd"
  }
  lift() { # $1 = tx hash -> final receipt JSON
    for _ in $(seq 1 60); do [ "$(posts)" -gt "$P0" ] && break; sleep 0.5; done
    rm -f "$WORK/hookcmd"; echo '{}' >"$PCTL"; wait_terminal "$1"
  }
  arm '["eth_sendRawTransaction"]'
  H=$(mn send --seed "$SEED" --no-wait transfer "$TA" "$U2" 1)
  R=$(lift "$H")
  [ "$(echo "$R" | jq -r .status)" = included ] && grep -q "fail_method eth_sendRawTransaction" "$PCTL.stats" && ok_state \
    && pass "21a L2-only post whose send never reached Anvil: retried, included after $(( $(date +%s) - T0 ))s ($(echo "$R" | jq -c '[.failedAttempts[]?.reason]'))" \
    || fail "21a" "$(echo "$R" | jq -c .) faults: $(tr '\n' ' ' <"$PCTL.stats")"
  arm '["evm_setAutomine"]'
  H=$(l1tx "$K5" "$VAULT" "deposit(address,uint256,address)" "$TA" 1 "$U2")
  R=$(lift "$H")
  [ "$(echo "$R" | jq -r .status)" = included ] && grep -q "fail_method evm_setAutomine" "$PCTL.stats" && ok_state \
    && pass "21b bundle never sent (evm_setAutomine failing): retried, deposit included after $(( $(date +%s) - T0 ))s" \
    || fail "21b" "$(echo "$R" | jq -c .) faults: $(tr '\n' ' ' <"$PCTL.stats")"
  arm '["evm_mine", "evm_setAutomine:true"]'
  H=$(l1tx "$K5" "$VAULT" "deposit(address,uint256,address)" "$TA" 1 "$U2")
  R=$(lift "$H")
  [ "$(echo "$R" | jq -r .status)" = included ] && grep -q "fail_method evm_mine" "$PCTL.stats" \
    && [ "$(cast rpc anvil_getAutomine --rpc-url "$L1")" = true ] && ok_state \
    && pass "21c bundle left in Anvil's pool with automine off (evm_mine + automine-on failing): node re-enabled automine and mined it, included after $(( $(date +%s) - T0 ))s" \
    || fail "21c" "$(echo "$R" | jq -c .) automine $(cast rpc anvil_getAutomine --rpc-url "$L1") faults: $(tr '\n' ' ' <"$PCTL.stats")"
fi

# ---------------------------------------------------------------- 16. soak
if want 16; then
  cast send "$TA" "mint(address,uint256)" "$A6" "$(wei 100000)" --private-key "$K6" --rpc-url "$L1" >/dev/null
  cast send "$TB" "mint(address,uint256)" "$A6" "$(wei 100000)" --private-key "$K6" --rpc-url "$L1" >/dev/null
  for t in "$TA" "$TB"; do cast send "$t" "approve(address,uint256)" "$AMM" "$(wei 100000000)" --private-key "$K6" --rpc-url "$L1" >/dev/null; done
  for s in "$S2" "$S3" "$S4"; do H=$(l1tx "$K3" "$VAULT" "deposit(address,uint256,address)" "$TB" "$(wei 300)" "$(l2of "$s")"); wait_receipt "$H" >/dev/null; done
  ( sleep $(( ${SOAK_SECS:-300} / 3 )); start_node follower "$FOL_PORT" --follower ) &
  python3 "$ROOT/e2e/soak.py" --node "$NODE" --l1 "$L1" --bin "$BIN" --dep "$DEP" --secs "${SOAK_SECS:-300}" --seed "${SOAK_SEED:-42}" \
    --l2 "$SEED,$S2,$S3,$S4" --l1keys "$K3,$K5" --mover "$K6" --out "$WORK/soak.json" 2>"$WORK/soak.log"
  wait_synced "$NODE"; sleep 1; wait_synced "$FOL"
  [ -f "$WORK/follower.pid" ] || start_node follower "$FOL_PORT" --follower
  wait_synced "$FOL"
  SUM_OK=1
  for t in "$TA" "$TB"; do
    s=0; for a in $( { jq -r '.addresses[]' "$WORK/soak.json"; printf '%s\n' "$U" "$U2" "$U3" "$U4" "$A0" "$A3" "$A5" "$A6" "$DEMO" ${FRESH:-}; } | tr A-F a-f | sort -u); do b=$(mn balance "$t" "$a"); s=$(calc "$s + $b"); done
    ck "sum of balances $t" "$s" "$(mn supply "$t")" || SUM_OK=0
  done
  SUM=$(jq -c '{secs, submitted, by_status, retried, failed_attempts, nonterminal, submit_errors, unexpected_overdrafts, tps_included, by_kind}' "$WORK/soak.json")
  if jq -e '.submitted > 0 and .nonterminal == 0 and .submit_errors == 0 and .unexpected_overdrafts == 0' "$WORK/soak.json" >/dev/null &&
      [ $SUM_OK = 1 ] && ck "follower" "$(noderoot "$FOL")" "$(l1root)" && ok_state; then
    pass "16 soak: $SUM; sequencer == mid-stream follower == L1, inventory == supply == sum of balances"
  else fail "16 soak" "$SUM"; fi
fi

# ---------------------------------------------------------------- 12. reorgs (destructive: last)
if want 12; then
  conv() { sleep 2; cast rpc evm_mine --rpc-url "$L1" >/dev/null; wait_synced "$NODE"; [ -f "$WORK/follower.pid" ] && wait_synced "$FOL"
           root_ok && { [ ! -f "$WORK/follower.pid" ] || ck "follower" "$(noderoot "$FOL")" "$(l1root)"; }; }
  [ -f "$WORK/follower.pid" ] || { start_node follower "$FOL_PORT" --follower; wait_synced "$FOL"; }
  RT0=$(l1root); ORIGINAL=$(mn send --seed "$SEED" round-trip "$(wei 10)" 500)
  R=$(jq .receipt <<<"$ORIGINAL"); ORIGINAL_HASH=$(jq -r .hash <<<"$ORIGINAL")
  cast rpc anvil_reorg 1 '[]' --rpc-url "$L1" >/dev/null
  [ "$(echo "$R" | jq -r .status)" = included ] && conv && ck "root back" "$(l1root)" "$RT0" && inventory_ok \
    && ck "removed L2 receipt" "$(st "$ORIGINAL_HASH")" reorged \
    && pass "12a reorg out an L2 round trip: sequencer + follower back to $RT0" || fail "12a" "$R"
  R=$(mn send --seed "$SEED" round-trip "$(wei 10)" 500 | jq .receipt)
  [ "$(echo "$R" | jq -r .status)" = included ] && root_ok && pass "12a' new round trip after the reorg included" || fail "12a'" "$R"
  RT0=$(l1root); H=$(l1tx "$K3" "$VAULT" "deposit(address,uint256,address)" "$TA" 9 "$U4"); R=$(wait_terminal "$H")
  cast rpc anvil_reorg 1 '[]' --rpc-url "$L1" >/dev/null
  [ "$(echo "$R" | jq -r .status)" = included ] && conv && ck "root back" "$(l1root)" "$RT0" && inventory_ok \
    && ck "removed L1 receipt" "$(st "$H")" reorged \
    && pass "12b reorg out a deposit: converged, inventory == supply" || fail "12b" "$R"
  SNAP=$(cast rpc evm_snapshot --rpc-url "$L1" | tr -d '"'); RT0=$(l1root); N0=$(mn nonce "$U")
  mn send --seed "$SEED" transfer "$TA" "$U2" 1 >/dev/null; cast rpc evm_revert "$SNAP" --rpc-url "$L1" >/dev/null
  # take the next nonce from the re-derived state: a nonce from the lost chain would wait forever
  for _ in $(seq 1 120); do [ "$(mn nonce "$U")" = "$N0" ] && break; sleep 0.5; done
  R=$(mn send --seed "$SEED" transfer "$TA" "$U2" 2 | jq .receipt)
  [ "$(echo "$R" | jq -r .status)" = included ] && wait_synced "$NODE" && root_ok \
    && pass "12c chain SHORTENED under the node (evm_revert): node recovered and included the next tx" || fail "12c" "$R"
  REG=$(cast logs --address "$EEZ" 'RollupCreated(uint64 indexed,address indexed,bytes32)' "$(cast to-uint256 "$RID")" --from-block "$(j registrationBlock)" --rpc-url "$L1" --json | jq -r '.[0].blockNumber' | cast to-dec)
  HEAD=$(cast block-number --rpc-url "$L1"); D=$(( HEAD - REG - 1 ))
  cast rpc anvil_reorg "$D" '[]' --rpc-url "$L1" >/dev/null
  conv && ck "genesis root" "$(l1root)" "$(j initialRoot)" && ck "supply" "$(mn supply "$TA")" 0 \
    && pass "12d reorg of $D blocks back to registration block $REG + 1: both nodes back at the genesis root" || fail "12d" "L1 $(l1root) node $(noderoot)"
fi

alive node || fail "node" "sequencer died: $(tail -3 "$WORK/node.log")"
echo
[ "$FAILED" = 0 ] && echo "ALL ADVERSARIAL CHECKS PASSED" || { echo "SOME ADVERSARIAL CHECKS FAILED (logs in $WORK)"; exit 1; }
