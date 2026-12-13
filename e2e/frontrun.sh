#!/bin/sh
# Pre-submit hook used by e2e step 8: runs inside the node between its final check and the post.
# If the trigger file exists, consume it and move the AMM price with a direct L1 swap (2000 A→B).
[ -f "$E2E_TRIGGER" ] || exit 0
rm -f "$E2E_TRIGGER"
AMT=$(cast to-wei 2000)
cast send "$E2E_TA" "mint(address,uint256)" "$E2E_A3" "$AMT" --private-key "$E2E_K3" --rpc-url "$E2E_L1" >/dev/null
cast send "$E2E_TA" "approve(address,uint256)" "$E2E_AMM" "$AMT" --private-key "$E2E_K3" --rpc-url "$E2E_L1" >/dev/null
cast send "$E2E_AMM" "swapExactIn(address,uint256,uint256,address)" "$E2E_TA" "$AMT" 0 "$E2E_A3" \
  --private-key "$E2E_K3" --rpc-url "$E2E_L1" >/dev/null
echo "[frontrun] moved the AMM price" >&2
