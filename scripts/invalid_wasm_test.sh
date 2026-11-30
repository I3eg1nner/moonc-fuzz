#!/bin/bash
set -uo pipefail
ROOT="${1:-/data/audit/mbtfuzz}"; BIN="$ROOT/moonbit/_build/native/debug/build/cmd/fuzz/fuzz.exe"; TRI="$ROOT/moonbit/_build/native/debug/build/cmd/triage/triage.exe"; OUT=/tmp/inv_wasm_$$; mkdir -p "$OUT"
# positive 415 real campaign
cp -r "$ROOT/oracle_cases/miscompile/415" "$OUT/seed415"
timeout 90 "$BIN" --out "$OUT/p415" --duration 8 --workers 1 --seed-dir "$ROOT/templates" --pkg-seed "$OUT/seed415" --pkg-file main.mbt --pkg-argv "build --target wasm-gc" --pkg-run-argv "test --target wasm-gc" >/dev/null 2>&1
W=$(find "$OUT/p415" -type d -path '*/INVALID_WASM/*/original'|head -1|xargs -r dirname)
PK=0; PST=missing; PSTATE=""; PSAVED=""; PCUR=""; PMOON=""; PMOONC=""
if [ -n "$W" ]; then
  PK=$(jq -r .kind "$W/meta.json")
  TRJ=$(timeout 120 "$TRI" --case "$W" --stage build --timeout-ms 30000 2>/dev/null)
  PST=$(jq -r .status <<<"$TRJ" 2>/dev/null || echo missing)
  PSTATE=$(jq -r .pin_state <<<"$TRJ" 2>/dev/null || echo "")
  PSAVED=$(jq -r .pin_saved <<<"$TRJ" 2>/dev/null || echo "")
  PCUR=$(jq -r .pin_current <<<"$TRJ" 2>/dev/null || echo "")
  PMOON=$(jq -r .moon_version <<<"$TRJ" 2>/dev/null || echo "")
  PMOONC=$(jq -r .moonc_version <<<"$TRJ" 2>/dev/null || echo "")
fi
# negative a: syntax/type error package, must not create INVALID_WASM/confirmed
mkdir -p "$OUT/syntax"; printf 'name = "bad"\nversion = "0.1.0"\n' > "$OUT/syntax/moon.mod"; printf 'fn main { let x : Int = "s" }\n' > "$OUT/syntax/main.mbt"; printf 'options("is-main": true)\n' > "$OUT/syntax/moon.pkg"
timeout 60 "$BIN" --out "$OUT/psyn" --duration 6 --workers 1 --seed-dir "$ROOT/templates" --pkg-seed "$OUT/syntax" --pkg-file main.mbt --pkg-argv "build --target wasm-gc" >/dev/null 2>&1
SW=$(find "$OUT/psyn" -type d -path '*/INVALID_WASM/*/original'|head -1); SN=0; [ -n "$SW" ] && SN=1
# negative b: clean package no witness
cp -r "$ROOT/regressions/package_seeds/single" "$OUT/clean"
timeout 60 "$BIN" --out "$OUT/pclean" --duration 6 --workers 1 --seed-dir "$ROOT/templates" --pkg-seed "$OUT/clean" --pkg-file lib.mbt --pkg-argv "build --target wasm-gc" >/dev/null 2>&1
CW=$(find "$OUT/pclean" -type d -path '*/INVALID_WASM/*/original'|head -1); CN=0; [ -n "$CW" ] && CN=1
ok=0
if [ "$PK" = INVALID_WASM ] && { [ "$PST" = confirmed ] || [ "$PST" = known ]; } && [ "$SN" = 0 ] && [ "$CN" = 0 ]; then ok=1; fi
jq -n --argjson ok "$ok" --arg kind "$PK" --arg status "$PST" --arg pin_state "$PSTATE" --arg pin_saved "$PSAVED" --arg pin_current "$PCUR" --arg moon_version "$PMOON" --arg moonc_version "$PMOONC" --argjson syntax_invalid "$SN" --argjson clean_invalid "$CN" '{ok:$ok,positive_kind:$kind,positive_status:$status,pin_state:$pin_state,pin_saved:$pin_saved,pin_current:$pin_current,moon_version:$moon_version,moonc_version:$moonc_version,syntax_invalid_witness:$syntax_invalid,clean_invalid_witness:$clean_invalid}' > "$OUT/sum.json"
cat "$OUT/sum.json"; rm -rf "$OUT"; [ "$ok" = 1 ]
