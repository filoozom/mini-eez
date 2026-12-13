#!/bin/sh
# Pre-submit hook for e2e/adversarial.sh: runs inside the node between its final check and the
# submission. If $E2E_HOOKCMD exists, it is consumed (run once) with sh.
[ -f "$E2E_HOOKCMD" ] || exit 0
mv "$E2E_HOOKCMD" "$E2E_HOOKCMD.run"
sh "$E2E_HOOKCMD.run" >>"$E2E_HOOKCMD.log" 2>&1
echo "[advhook] ran $(head -c 200 "$E2E_HOOKCMD.run")" >&2
