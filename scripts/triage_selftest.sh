#!/usr/bin/env bash
# Positive/negative controls for cmd/triage.
#
#   pos-known   the F2 ICE witness must come out as `known` (3/3 reproducible)
#   neg-valid   a valid program must not be confirmed
#   neg-timeout a plain timeout must not be confirmed (timeout-only)
#
# Usage: scripts/triage_selftest.sh [OUT]
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
BIN="$ROOT/moonbit/_build/native/debug/build/cmd/triage/triage.exe"
FUZZ="$ROOT/moonbit/_build/native/debug/build/cmd/fuzz/fuzz.exe"
OUT=${1:-/tmp/triage_selftest}
[ -x "$BIN" ] || { echo "build triage first" >&2; exit 2; }
rm -rf "$OUT"; mkdir -p "$OUT/pos-known" "$OUT/neg-valid" "$OUT/neg-timeout"

# Positive: 415 capsule (INVALID_WASM), produced by the real campaign.
W=""
for attempt in 1 2 3; do
  rm -rf "$OUT/poscam"
  timeout 90 "$FUZZ" --out "$OUT/poscam" --duration 20 --workers 1 \
    --seed-dir "$ROOT/templates" --pkg-seed "$ROOT/oracle_cases/miscompile/415" \
    --pkg-file main.mbt --pkg-argv "build --target wasm-gc" \
    --pkg-run-argv "test --target wasm-gc" >/dev/null 2>&1
  W=$(find "$OUT/poscam" -type d -path '*/INVALID_WASM/*/original' | head -1 | xargs -r dirname)
  [ -n "$W" ] && break
  echo "pos-known 415 attempt $attempt produced no witness" >&2
done
[ -n "$W" ] || { echo 'triage selftest: no 415 INVALID_WASM witness after 3 attempts' >&2; exit 1; }
for f in in.mbt meta.json capsule.json baseline.mbt pkg original; do
  [ -e "$W/$f" ] && cp -r "$W/$f" "$OUT/pos-known/"
done
printf 'fn main {\n  println("ok")\n}\n' > "$OUT/neg-valid/in.mbt"
printf '{"stage":"build","kind":"BUILD_FAIL","signature":"crash|BUILD_FAIL|valid"}\n' > "$OUT/neg-valid/meta.json"
cp "$ROOT/poc/f3_parser_oom/wild.mbt" "$OUT/neg-timeout/in.mbt"
printf '{"stage":"build","kind":"BUILD_FAIL","signature":"crash|BUILD_FAIL|timeout"}\n' > "$OUT/neg-timeout/meta.json"

echo "-- pos-known"
"$BIN" --case "$OUT/pos-known" --stage build --timeout-ms 10000 | tee "$OUT/pos.json"
echo "-- neg-valid"
"$BIN" --case "$OUT/neg-valid" --stage build --timeout-ms 10000 | tee "$OUT/neg.json"
echo "-- neg-timeout"
"$BIN" --case "$OUT/neg-timeout" --stage build --timeout-ms 1 | tee "$OUT/to.json"

python3 - "$OUT" <<'PY'
import json, sys, pathlib
out = pathlib.Path(sys.argv[1])
pos = json.loads((out / "pos.json").read_text())
neg = json.loads((out / "neg.json").read_text())
to = json.loads((out / "to.json").read_text())
bad = []
if pos["status"] != "known" or pos["reproduced"] != "3/3":
    bad.append(f"pos-known -> {pos['status']} {pos['reproduced']}")
for name, d, want in (("neg-valid", neg, "inconclusive"), ("neg-timeout", to, "timeout-only")):
    if d.get("status") in {"schema_invalid", "pin_unavailable", "pin_refused", "confirmed"}:
        bad.append(f"{name} status={d.get('status')} (must be {want})")
    elif d.get("status") != want:
        bad.append(f"{name} status={d.get('status')} != {want}")
    if d.get("reproduced") != "0/3":
        bad.append(f"{name} reproduced={d.get('reproduced')}")
    if d.get("control_clean") is not True:
        bad.append(f"{name} control_clean={d.get('control_clean')}")
    if d.get("pin_state") != "ok":
        bad.append(f"{name} pin_state={d.get('pin_state')}")
if bad:
    raise SystemExit("triage selftest failed: " + "; ".join(bad))
print("triage selftest: ok")
PY
