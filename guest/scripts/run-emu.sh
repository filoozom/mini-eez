#!/usr/bin/env bash
# Runs every inputs/*.bin through ziskemu and checks the committed output against
# inputs/expected.txt (written by eez-mini-inputgen).
# usage: scripts/run-emu.sh [elf] [inputs-dir]
set -u
cd "$(dirname "$0")/.."
ELF=${1:-target/elf/riscv64ima-zisk-zkvm-elf/release/eez-mini-guest}
IN=${2:-inputs}
EMU=${ZISKEMU:-$HOME/.zisk/bin/ziskemu}
[[ -x "$EMU" && -s "$ELF" && -s "$IN/expected.txt" ]] || { echo "missing emulator, guest ELF or expected.txt" >&2; exit 1; }
# Never report a green suite if inputs were deleted, duplicated or left over.
diff -u <(awk '{print $1}' "$IN/expected.txt" | sort) \
  <(for file in "$IN"/*.bin; do basename "$file" .bin; done | sort) || exit 1
fail=0
printf "%-16s %12s %14s %14s %14s %5s %s\n" input steps variable_cost precompile_cost total_cost exit result
for f in "$IN"/*.bin; do
  n=$(basename "$f" .bin)
  out=$("$EMU" -e "$ELF" -i "$f" -X -c 2>&1); rc=$?
  steps=$(echo "$out" | awk '/^STEPS/{print $2}')
  var=$(echo "$out" | awk '/^VARIABLE/{print $2}')
  pre=$(echo "$out" | awk '/^PRECOMPILES/{print $2}')
  tot=$(echo "$out" | awk '/^TOTAL/{print $2}')
  # The first eight u32 words carry the digest. The remaining public words are padding.
  got=$(echo "$out" | grep -E '^[0-9a-f]{8}$' | awk 'NR<=8 || $1!="00000000"' | xargs)
  exp=$(awk -v n="$n" '$1==n{ $1=""; $2=""; print }' "$IN/expected.txt" | xargs)
  if [[ $(awk -v n="$n" '$1==n{print $2}' "$IN/expected.txt") == INVALID ]]; then
    # An emulator crash, timeout or wrong rejection is not the expected guest failure.
    if [[ $rc -ne 0 && -z "$got" && "$out" == *"eez-mini: invalid witness: $exp"* ]]; then
      res="ok (rejected, no output)"
    else
      res="FAIL expected rejection: $exp, rc=$rc out=[$got]"
      fail=1
    fi
  elif [[ $rc -eq 0 && -n "$got" && "$got" == "$exp" ]]; then res="ok (digest matches native)"
  else res="FAIL rc=$rc got=[$got] exp=[$exp]"; fail=1; fi
  printf "%-16s %12s %14s %14s %14s %5s %s\n" "$n" "${steps:--}" "${var:--}" "${pre:--}" "${tot:--}" "$rc" "$res"
  [[ -n "${VERBOSE:-}" ]] && echo "$out" | tail -20
done
exit $fail
