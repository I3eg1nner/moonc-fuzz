#!/bin/bash
# Read-only checks for the selected run.sh profile. The caller creates OUT.
set -euo pipefail
mode=${1:-mbt}
deep=${2:-50}
run=${3:-10}
out=${4:-.}
home=${MOON_HOME:-$HOME/.moon}
command -v jq >/dev/null || { echo 'doctor requires jq' >&2; exit 2; }
errors=()
warnings=()
for tool in setsid ps awk nm; do
  command -v "$tool" >/dev/null || errors+=("missing command: $tool")
done
moon_version=$("$home/bin/moon" version 2>&1) || errors+=("cannot run $home/bin/moon version")
moonc_version=$("$home/bin/moonc" -v 2>&1) || errors+=("cannot run $home/bin/moonc -v")
targets=()
if [[ $mode == mbti || ( $mode == mbt && $deep -gt 0 ) ]]; then
  targets+=(wasm)
  if [[ $mode == mbt && $run -gt 0 ]]; then
    targets+=(js)
    [[ -x $home/bin/moonrun ]] || errors+=("missing executable: $home/bin/moonrun")
    command -v node >/dev/null || errors+=("missing command: node")
  fi
fi
for target in "${targets[@]}"; do
  for pkg in builtin prelude; do
    file="$home/lib/core/_build/$target/release/bundle/$pkg/$pkg.mi"
    [[ -r $file && -s $file ]] || errors+=("missing or empty core bundle: $file")
  done
done
[[ -d $out && -w $out && -x $out ]] || errors+=("output directory unavailable: $out")
[[ -d ${TMPDIR:-/tmp} && -w ${TMPDIR:-/tmp} ]] || errors+=("temporary directory unavailable")
root=$(cd "$(dirname "$0")/.." && pwd)
if [[ -n ${SEED_DIR:-} ]]; then
  [[ -d $SEED_DIR && -r $SEED_DIR && -x $SEED_DIR ]] || errors+=("seed directory unavailable: $SEED_DIR")
elif [[ ! -d $root/seeds && ! -d $root/seeds_real && ! -d $root/seeds_real2 ]]; then
  errors+=("no default seed directory; set SEED_DIR")

fi
if (( ${TRACE_T1:-20} + ${TRACE_T2:-70} + ${TRACE_T3:-10} > 0 )) &&
   [[ ! -x ${QEMU:-/tmp/AFLplusplus/afl-qemu-trace} ]]; then
  warnings+=("trace executable unavailable")
fi
jq -n --arg home "$home" --arg mode "$mode" --arg moon "$moon_version" \
  --arg moonc "$moonc_version" --arg id "${RUN_ID:-}" --argjson count "${#errors[@]}" \
  --args '{schema_version:1,run_id:$id,mode:$mode,moon_home:$home,moon:$moon,moonc:$moonc,
    ok:($count==0),errors:$ARGS.positional[:$count],warnings:$ARGS.positional[$count:]}' \
  -- "${errors[@]}" "${warnings[@]}"
(( ${#errors[@]} == 0 ))
