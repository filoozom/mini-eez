#!/usr/bin/env bash
# usage: run-emu.sh <variant: accel|plain>
V=$1; E=guest-$V/target/elf/riscv64ima-zisk-zkvm-elf/release/guest-$V
printf "%-10s %12s %14s %14s %14s %8s %s\n" input steps variable_cost precompile_cost total_cost emu_s output_ok
for f in k0_e0 k0_e1 k100_e1 k300_e1 k1000_e1 k10000_e1 k0_m1 k300_e1m1; do
  s=$EPOCHREALTIME
  out=$(~/.zisk/bin/ziskemu -e $E -i inputs/$f.bin -X -c 2>&1)
  t=$(python3 -I -c "print(round($EPOCHREALTIME-$s,3))")
  steps=$(echo "$out" | awk '/^STEPS/{print $2}')
  var=$(echo "$out" | awk '/^VARIABLE/{print $2}')
  pre=$(echo "$out" | awk '/^PRECOMPILES/{print $2}')
  tot=$(echo "$out" | awk '/^TOTAL/{print $2}')
  got=$(echo "$out" | grep -E '^[0-9a-f]{8}$' | head -8 | tr '\n' ' ')
  exp=$(grep "^$f expected" inputs/expected.txt | cut -d: -f2 | xargs)
  ok=$([ "$(echo $got | xargs)" == "$exp" ] && echo yes || echo "NO got=[$got]")
  printf "%-10s %12s %14s %14s %14s %8s %s\n" $f $steps $var $pre $tot $t "$ok"
done
