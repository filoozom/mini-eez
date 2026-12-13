#!/usr/bin/env bash
# eez-mini end-to-end test on a local Anvil fork of Gnosis Chiado. No live transactions; only
# Anvil's well-known test keys are used. Usage: e2e/run.sh   (env: E2E_FORK_BLOCK=<n>|latest)
source "$(dirname "$0")/lib.sh"

# ---------------------------------------------------------------- 0. build + anvil
build
start_anvil

# ---------------------------------------------------------------- 1-2. deploy
deploy
pass "1-2 anvil (source $FORK_BLOCK) + two-phase deploy: rollup $RID, vault $VAULT, genesis root $(jq -r .initialRoot "$DEP")"

# ---------------------------------------------------------------- 3. node + L2 account
export E2E_L1="$L1" E2E_TA="$TA" E2E_AMM="$AMM" E2E_K3="$K3" E2E_A3="$A3" E2E_TRIGGER="$WORK/frontrun"
MINI_HOLD_FILE="$WORK/hold" MINI_PRE_SUBMIT_HOOK="sh $ROOT/e2e/frontrun.sh" start_node node "$NODE_PORT"
wait_synced "$NODE" || die "3 node" "node did not sync (see $WORK/node.log)"
U=$("$BIN" keygen --seed "$SEED" | jq -r .address)
ck "node root" "$(noderoot)" "$(l1root)" && pass "3 node synced from L1, L2 account $U (ML-DSA-44)" || fail "3 node" "root mismatch"

# ---------------------------------------------------------------- 4. deposit via the L1 front
cast send "$TA" "mint(address,uint256)" "$A3" "$(wei 1000)" --private-key "$K3" --rpc-url "$L1" >/dev/null
cast send "$TA" "approve(address,uint256)" "$VAULT" "$(wei 1000)" --private-key "$K3" --rpc-url "$L1" >/dev/null
TX=$(cast send "$VAULT" "deposit(address,uint256,address)" "$TA" "$(wei 500)" "$U" \
      --private-key "$K3" --rpc-url "$NODE" --gas-limit 1000000 --async)
R=$(wait_receipt "$TX"); POST_DEPOSIT=$(echo "$R" | jq -r .post)
if [ "$(echo "$R" | jq -r .status)" = included ] && ck "L2 balance" "$(mn balance "$TA" "$U")" "$(wei 500)" && inventory_ok && root_ok; then
  pass "4 L1→L2 deposit through the L1 front (1 deferred entry, post + user tx in block $(echo "$R" | jq -r .l1Block | cast to-dec))"
else fail "4 deposit" "$R"; fi

# ---------------------------------------------------------------- 5. L2→L1→L2 round trip in one L2 tx
R=$(mn send --seed "$SEED" round-trip "$(wei 100)") ; RC=$(echo "$R" | jq .receipt)
OUT=$(echo "$RC" | jq -r '.results[2].returnData' | cast to-dec 2>/dev/null)
POST_RT=$(echo "$RC" | jq -r .l1Tx)
if [ "$(echo "$RC" | jq -r .status)" = included ] && [ "$(echo "$RC" | jq '.results | length')" = 5 ] \
   && ck "A" "$(mn balance "$TA" "$U")" "$(wei 400)" && ck "B" "$(mn balance "$TB" "$U")" "$OUT" && inventory_ok && root_ok; then
  pass "5 round trip in ONE L2 tx: -100 A, +$OUT B (5 L1 calls, swap result used by BridgeIn), inventory == supply, L1 root == node root"
else fail "5 round trip" "$R"; fi

# ---------------------------------------------------------------- 6. L1Demo.roundTrip: 4 L1→L2 calls in one L1 tx
cast send "$TA" "mint(address,uint256)" "$A0" "$(wei 300)" --private-key "$K0" --rpc-url "$L1" >/dev/null
cast send "$TA" "approve(address,uint256)" "$DEMO" "$(wei 300)" --private-key "$K0" --rpc-url "$L1" >/dev/null
TX=$(cast send "$DEMO" "fund(address,uint256)" "$TA" "$(wei 300)" --private-key "$K0" --rpc-url "$NODE" --gas-limit 1500000 --async)
R=$(wait_receipt "$TX"); POST_FUND=$(echo "$R" | jq -r .post)
ck "demo L2 A" "$(mn balance "$TA" "$DEMO")" "$(wei 300)" || fail "6 fund" "$R"
BB0=$(mn balance "$TB" "$DEMO")
TX=$(cast send "$DEMO" "roundTrip(address,address,uint256,uint256)" "$TA" "$TB" "$(wei 100)" 0 \
      --private-key "$K0" --rpc-url "$NODE" --gas-limit 3000000 --async)
R=$(wait_receipt "$TX"); POST_DEMO=$(echo "$R" | jq -r .post)
C0=$(echo "$R" | jq -r '.calls[0].returnData' | cast to-dec); C3=$(echo "$R" | jq -r '.calls[3].returnData' | cast to-dec)
DOUT=$(echo "$R" | jq -r '.calls[2].data' | cut -c 139-202 | sed 's/^/0x/' | cast to-dec)   # mint amount (word 2)
if [ "$(echo "$R" | jq -r .status)" = included ] && [ "$(echo "$R" | jq '.calls | length')" = 4 ] \
   && jq -e 'all(.calls[]; .consumed)' <<<"$R" >/dev/null \
   && ck "balanceOf(A) before" "$C0" "$(wei 300)" && ck "demo A" "$(mn balance "$TA" "$DEMO")" "$(wei 200)" \
   && ck "demo B" "$(mn balance "$TB" "$DEMO")" "$(calc "$BB0 + $DOUT")" && ck "balanceOf(B) after" "$C3" "$(mn balance "$TB" "$DEMO")" \
   && inventory_ok && root_ok; then
  pass "6 L1Demo.roundTrip via the L1 front: 4 deferred entries (read 300 A, burn 100 A, mint $DOUT B, read $C3 B), results used on L1"
else fail "6 L1Demo" "$R"; fi

# ---------------------------------------------------------------- 7. mixed batch: L2 tx + L1 tx in one L1 block
touch "$WORK/hold"
H2=$(mn send --seed "$SEED" --no-wait transfer "$TA" "$A0" "$(wei 1)")
H1=$(cast send "$VAULT" "deposit(address,uint256,address)" "$TA" "$(wei 10)" "$U" --private-key "$K3" --rpc-url "$NODE" --gas-limit 1000000 --async)
rm -f "$WORK/hold"
R2=$(wait_receipt "$H2"); R1=$(wait_receipt "$H1")
B2=$(echo "$R2" | jq -r .l1Block); B1=$(echo "$R1" | jq -r .l1Block | cast to-dec)
POST_MIX=$(echo "$R2" | jq -r .l1Tx)
if [ "$(echo "$R2" | jq -r .status)/$(echo "$R1" | jq -r .status)" = included/included ] && ck "block" "$B2" "$B1" \
   && ck "same post" "$POST_MIX" "$(echo "$R1" | jq -r .post)" && ck "A" "$(mn balance "$TA" "$U")" "$(wei 409)" && inventory_ok && root_ok; then
  pass "7 mixed batch: L2 transfer + L1 deposit in one post, both in L1 block $B1"
else fail "7 mixed" "$R2 $R1"; fi

# ---------------------------------------------------------------- 8. stale L1 result (AMM price moves before the post lands)
ROOT_BEFORE=$(l1root); VA=$(l1bal "$TA" "$VAULT"); VB=$(l1bal "$TB" "$VAULT"); BA=$(mn balance "$TA" "$U"); BB=$(mn balance "$TB" "$U")
touch "$WORK/frontrun"   # the node's pre-submit hook swaps 2000 A→B on the AMM after the final check
R=$(mn send --seed "$SEED" round-trip "$(wei 50)" 2000); RC=$(echo "$R" | jq .receipt)
FB=$(echo "$RC" | jq -r '.failedAttempts[0].l1Block // empty'); FTX=$(echo "$RC" | jq -r '.failedAttempts[0].l1Tx // empty')
ST=$(echo "$RC" | jq -r .status)
if [ -n "$FB" ] && [ ! -f "$WORK/frontrun" ] && ck "failed post status" "$(cast receipt "$FTX" --json --rpc-url "$L1" | jq -r .status)" "0x0" \
   && ck "root at failed block" "$(l1root "$FB")" "$ROOT_BEFORE" && ck "vault A then" "$(l1bal "$TA" "$VAULT" "$FB")" "$VA" \
   && ck "vault B then" "$(l1bal "$TB" "$VAULT" "$FB")" "$VB"; then
  if [ "$ST" = included ]; then
    OUT2=$(echo "$RC" | jq -r '.results[2].returnData' | cast to-dec)
    if ck "A" "$(mn balance "$TA" "$U")" "$(calc "$BA - $(wei 50)")" && ck "B" "$(mn balance "$TB" "$U")" "$(calc "$BB + $OUT2")" && inventory_ok && root_ok; then
      pass "8 stale result: post $FTX reverted in block $FB (nothing moved: root, vault unchanged), retried with fresh results -> included (+$OUT2 B)"
    else fail "8 stale (retry)" "$RC"; fi
  elif [ "$ST" = dropped ] && ck "A" "$(mn balance "$TA" "$U")" "$BA" && root_ok; then
    pass "8 stale result: post reverted in block $FB, nothing moved, tx dropped: $(echo "$RC" | jq -r .reason)"
  else fail "8 stale" "$RC"; fi
else fail "8 stale" "$RC"; fi
POST_STALE_OK=$(echo "$RC" | jq -r .l1Tx)

# ---------------------------------------------------------------- 9. a fresh follower derives the same state
start_node follower "$FOL_PORT" --follower
wait_synced "$FOL" && wait_synced "$NODE"
FR=$(noderoot "$FOL"); SR=$(noderoot); LR=$(l1root)
if ck "follower vs L1" "$FR" "$LR" && ck "sequencer vs L1" "$SR" "$LR" \
   && ck "follower balance" "$("$BIN" --rpc "$FOL" balance "$TB" "$DEMO")" "$(mn balance "$TB" "$DEMO")"; then
  pass "9 --follower from scratch: root $FR == sequencer == L1"
else fail "9 follower" "follower $FR sequencer $SR L1 $LR"; fi

# Replay the same chain through the read-only CLI while L1 is still available.
if MINI_L1_RPC="$L1" "$BIN" check --registry "$EEZ" >"$WORK/registry.json" &&
   jq -e --arg hash "$(j proxyInitCodeHash)" '.chainId == 10200 and .proxyInitCodeHash == $hash' "$WORK/registry.json" >/dev/null &&
   MINI_L1_RPC="$L1" MINI_DEPLOYMENTS="$DEP" "$BIN" check >"$WORK/check.json" &&
   MINI_L1_RPC="$L1" MINI_DEPLOYMENTS="$DEP" "$BIN" history --export-witnesses "$WORK/batches" >"$WORK/history.json" &&
   jq -e --arg root "$LR" --slurpfile config "$WORK/check.json" \
      '.root == $root and .root == $config[0].root and .blockHash == $config[0].blockHash
       and (.batches | length) >= 5 and all(.batches[]; .attester == $config[0].attester)
       and (.inventory | length) == 2 and all(.inventory[]; .equal)' "$WORK/history.json" >/dev/null &&
   python3 "$ROOT/tools/replay.py" "$WORK/history.json" --html "$WORK/replay.html"; then
  pass "9b independent replay, signer and vault checks (open $WORK/replay.html)"
else fail "9b" "history report failed"; fi

# ---------------------------------------------------------------- gas report (read before the reorg below)
GAS_REPORT=$(printf "  %-58s %s\n" "deposit (1 deferred entry)" "$(gas_of "$POST_DEPOSIT")" \
  "L1Demo.fund (1 deferred entry)" "$(gas_of "$POST_FUND")" \
  "round trip (1 immediate L2Tx, 5 L1 calls)" "$(gas_of "$POST_RT")" \
  "L1Demo.roundTrip (4 deferred entries)" "$(gas_of "$POST_DEMO")" \
  "mixed (1 immediate L2Tx w/o L1 calls + 1 deferred)" "$(gas_of "$POST_MIX")" \
  "stale round trip: reverted post" "$(gas_of "$FTX")" \
  "stale round trip: retried post" "$(gas_of "$POST_STALE_OK")")

# ---------------------------------------------------------------- 10. (extra) L1 reorg: both nodes re-derive
R10_BEFORE=$(l1root)
cast rpc anvil_reorg 4 '[]' --rpc-url "$L1" >/dev/null 2>&1 && cast rpc evm_mine --rpc-url "$L1" >/dev/null
sleep 3; wait_synced "$NODE"; wait_synced "$FOL"
LR=$(l1root)
if [ "$LR" != "$R10_BEFORE" ] && ck "sequencer after reorg" "$(noderoot)" "$LR" && ck "follower after reorg" "$(noderoot "$FOL")" "$LR"; then
  pass "10 (extra) anvil_reorg of the last 4 blocks: L1 root went back to $LR, sequencer and follower re-derived it"
else fail "10 reorg" "L1 $LR (before $R10_BEFORE), sequencer $(noderoot), follower $(noderoot "$FOL")"; fi


echo
echo "L1 gas used per post (postAndVerifyBatch):"
echo "$GAS_REPORT"
echo
[ "$FAILED" = 0 ] && echo "ALL STEPS PASSED" || { echo "SOME STEPS FAILED (logs in $WORK)"; exit 1; }
