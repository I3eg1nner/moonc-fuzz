#!/bin/bash
# No external compiler tests: exercise the launcher with a stand-in toolchain.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export MOON_HOME="$work/home" OUT="$work/out dir" QEMU="$work/missing"
export SEED_DIR="$work"
unset RUN_ID SUPERVISOR_DRYRUN
mkdir -p "$MOON_HOME/bin" "$work/scripts"
cp "$root/run.sh" "$work/"
cp "$root/scripts/"{doctor,supervisor}.sh "$work/scripts/"
for exe in moon moonc moonrun; do
  ln -s /bin/true "$MOON_HOME/bin/$exe"
done
cd "$work"
expect_failure() {
  if "$@" > log 2>&1; then echo "unexpected success: $*" >&2; exit 1; fi
}
./run.sh doctor parser | jq -e '.ok and (.warnings|length==1)' >/dev/null
expect_failure ./run.sh doctor hybrid
jq -e '(.ok|not) and (.errors|length>=4)' log >/dev/null
expect_failure env RUN_ID=missing ./run.sh hybrid 1 1
jq -e '.ok==false' "$OUT/missing/environment.json" >/dev/null
for target in wasm js; do
  for pkg in prelude builtin; do
    dir="$MOON_HOME/lib/core/_build/$target/release/bundle/$pkg"
    mkdir -p "$dir"
    echo fixture > "$dir/$pkg.mi"
  done
done
./run.sh doctor hybrid | jq -e '.ok' >/dev/null
expect_failure env SUPERVISOR_DRYRUN=1 RUN_ID=../wrong ./run.sh
expect_failure env SUPERVISOR_DRYRUN=1 P_RUN=101 ./run.sh
expect_failure env SUPERVISOR_DRYRUN=1 ./run.sh hybrid 0 10
bin=moonbit/_build/native/release/build/cmd/fuzz
mkdir -p "$bin"
cat > "$bin/fuzz.exe" <<'STUB'
#!/bin/bash
set -eu
while (( $# )); do
  case "$1" in
    --out) out=$2; shift ;;
    --run-id) id=$2; shift ;;
  esac
  shift
done
cd "$out/$id"
jq -n --arg id "$id" '{run_id:$id,schema_version:1}' > manifest.json
jq '. + {t2:3,t2_ok:3,diff_attempts:3,diff_complete:2,diff_nonempty:1,
 t3_ok:2,t3_inconclusive:1,t3_runtime:0,t3_semantic_diff:0,t3_accept_diff:0,
 t3_compiler_abort:0,t3_target_mismatch:0,same_nonempty:1,same_without_nonempty_pair:1}' manifest.json > summary.json
STUB
chmod +x "$bin/fuzz.exe"
RUN_ID=a ./run.sh hybrid 1 10 &
a=$!
RUN_ID=b ./run.sh hybrid 2 20 &
b=$!
wait "$a"
wait "$b"
expect_failure env RUN_ID=a ./run.sh hybrid 3 30
[[ ! -e $OUT/supervisor.json && ! -e $OUT/supervisor.limits ]]
jq -e '.max_procs==12' "$OUT/a/supervisor.limits" >/dev/null
jq -e '.max_procs==16' "$OUT/b/supervisor.limits" >/dev/null
for id in a b; do
  jq -e '.rc==0' "$OUT/$id/supervisor.json" >/dev/null
  jq -e --arg id "$id" '.ok and .run_id==$id' "$OUT/$id/environment.json" >/dev/null
  "$root/scripts/audit_run.sh" "$OUT/$id" >/dev/null
done
cp "$OUT/a/summary.json" original
for change in '.run_id="other"' '.diff_complete+=1' '.t3_ok+=1' '.t3_runtime=-1' \
  'del(.same_nonempty)' '.same_without_nonempty_pair=0' '.diff_nonempty=0'; do
  jq "$change" original > "$OUT/a/summary.json"
  expect_failure "$root/scripts/audit_run.sh" "$OUT/a"
  jq -e '.ok==false and (.errors|length>0)' log >/dev/null
done
echo "launcher and offline report checks passed"
