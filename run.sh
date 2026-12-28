#!/bin/bash
# MoonBit fuzzing entry point.
#
#   ./run.sh [campaign] [workers] [seconds] [mode]
#   ./run.sh [mode] [workers] [seconds]        # legacy positional form
#
# Campaigns:
#   parser         T1 only (lexer/parser)
#   typer          T1 + T2 for every parseable input
#   semantic-diff  T1 + T2 + wasm/js differential for every buildable input
#   hybrid         T1 + sampled T2 + sampled T3 (default)
#   runnable       semantic-diff on runnable seeds: templates by default, the
#                  typed-IR deep lane, and the -O0 vs default differential.
#                  The default corpus is core-library modules plus an empty
#                  `fn main { () }`, so the semantic oracle has nothing to
#                  compare there; this campaign gives it printing programs.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"

usage() {
  cat <<'EOF'
usage: ./run.sh [parser|typer|semantic-diff|hybrid|runnable] [workers] [seconds] [mode] [--triage]
       ./run.sh [mbt|pkg|mod|mbtmd|mbti|mbtx] [workers] [seconds] [--triage]

       ./run.sh doctor [campaign] [workers] [seconds] [mode]
       ./run.sh semantic-probes [options]    # delegates to scripts/semantic_campaign.mjs
       ./run.sh semantic-workers [options]   # delegates to scripts/semantic_workers/index.mjs
       ./run.sh semantic-matrix [options]    # delegates to scripts/semantic_matrix/index.mjs
       ./run.sh ... --triage                 # also build cmd/triage + cmd/minimize (debug)

environment:
  RUN_ID=         unique directory name below OUT
  P_DEEP=50       percent of parseable inputs sent to T2
  P_RUN=10        percent of buildable inputs sent to T3
  DEEP_P=0        percent of iterations started from a type-valid IR program
                  (runnable campaign default: 50)
  OPT_DIFF=0      1 adds the same-target -O0 vs default differential to T3
                  (runnable campaign default: 1)
  TRACE_T1=20     percent of eligible T1 inputs sampled for trace
  TRACE_T2=70     percent of eligible T2 inputs sampled for trace
  TRACE_T3=10     percent of buildable inputs sampled for link trace
  TRACE_WORKERS=3 background trace workers
  TRACE_QUEUE=32  bounded queue length
  TRACE_MAX_MB=256 maximum accepted QEMU log per task
  TRACE_CPU=25    adaptive trace CPU budget, percent of campaign
  BASELINE_SEEDS=8 seed traces used for U0
  SEED_DIR=       explicit seed root (for example $ROOT/templates)
  QEMU=/tmp/AFLplusplus/afl-qemu-trace
  OUT=$ROOT/out/mb_runs
EOF
}

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  usage
  exit 0
fi

if [ "${1:-}" = "semantic-probes" ]; then
  shift
  export MOON_HOME="${MOON_HOME:-$HOME/.moon}"
  export PATH="$MOON_HOME/bin:$PATH"
  exec node "$ROOT/scripts/semantic_campaign.mjs" "$@"
fi

if [ "${1:-}" = "semantic-workers" ]; then
  shift
  export MOON_HOME="${MOON_HOME:-$HOME/.moon}"
  export PATH="$MOON_HOME/bin:$PATH"
  exec node "$ROOT/scripts/semantic_workers/index.mjs" "$@"
fi

if [ "${1:-}" = "semantic-matrix" ]; then
  shift
  export MOON_HOME="${MOON_HOME:-$HOME/.moon}"
  export PATH="$MOON_HOME/bin:$PATH"
  exec node "$ROOT/scripts/semantic_matrix/index.mjs" "$@"
fi

TRIAGE=0
TRIAGE_ONLY=""
FILTERED_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --triage)
      TRIAGE=1
      shift
      ;;
    --triage-only)
      [ $# -ge 2 ] || { usage >&2; exit 2; }
      TRIAGE=1
      TRIAGE_ONLY="$2"
      shift 2
      ;;
    *)
      FILTERED_ARGS+=("$1")
      shift
      ;;
  esac
done
if [ ${#FILTERED_ARGS[@]} -gt 0 ]; then
  set -- "${FILTERED_ARGS[@]}"
else
  set --
fi

DOCTOR=0
if [[ ${1:-} == doctor ]]; then DOCTOR=1; shift; fi

MODE="mbt"
CAMPAIGN="hybrid"
WORKERS="48"
DUR="600"
if [ $# -gt 0 ]; then
  case "$1" in
    mbt|pkg|mod|mbtmd|mbti|mbtx)
      [[ $# -le 3 ]] || { usage >&2; exit 2; }
      MODE="$1"; WORKERS="${2:-48}"; DUR="${3:-600}"
      ;;
    parser|typer|semantic-diff|hybrid|runnable)
      [[ $# -le 4 ]] || { usage >&2; exit 2; }
      CAMPAIGN="$1"; WORKERS="${2:-48}"; DUR="${3:-600}"; MODE="${4:-mbt}"
      ;;
    *)
      echo "unknown campaign or mode: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
fi

case "$CAMPAIGN" in
  parser)        P_DEEP="${P_DEEP:-0}";   P_RUN="${P_RUN:-0}" ;;
  typer)         P_DEEP="${P_DEEP:-100}"; P_RUN="${P_RUN:-0}" ;;
  semantic-diff) P_DEEP="${P_DEEP:-100}"; P_RUN="${P_RUN:-100}" ;;
  hybrid)        P_DEEP="${P_DEEP:-50}";  P_RUN="${P_RUN:-10}" ;;
  runnable)      P_DEEP="${P_DEEP:-100}"; P_RUN="${P_RUN:-100}"
                 OPT_DIFF="${OPT_DIFF:-1}"; DEEP_P="${DEEP_P:-50}"
                 SEED_DIR="${SEED_DIR:-$ROOT/templates}" ;;
esac
OPT_DIFF="${OPT_DIFF:-0}"
DEEP_P="${DEEP_P:-0}"

OUT_DIR="${OUT:-$ROOT/out/mb_runs}"
die() { echo "$*" >&2; exit 2; }
[[ $MODE =~ ^(mbt|pkg|mod|mbtmd|mbti|mbtx)$ ]] || die "invalid mode: $MODE"
for value in "$WORKERS" "$DUR" "${TRACE_WORKERS:-3}" "${TRACE_QUEUE:-32}" "${TRACE_MAX_MB:-256}"; do
  [[ $value =~ ^[1-9][0-9]{0,8}$ ]] || die "expected positive integer: $value"
done
for value in "$P_DEEP" "$P_RUN" "${TRACE_T1:-20}" "${TRACE_T2:-70}" "${TRACE_T3:-10}" "${TRACE_CPU:-25}"; do
  [[ $value =~ ^(0|[1-9][0-9]?|100)$ ]] || die "invalid percent: $value"
done
for value in "${BASELINE_SEEDS:-8}" "${MAX_PROCS:-0}" "${SUPERVISOR_DEADLINE:-0}" "${AGG_RSS_MB:-0}"; do
  [[ $value =~ ^(0|[1-9][0-9]{0,8})$ ]] || die "expected nonnegative integer: $value"
done
export MOON_HOME="${MOON_HOME:-$HOME/.moon}"
export PATH="$MOON_HOME/bin:$PATH"
mkdir -p -- "$OUT_DIR"
if (( DOCTOR )); then
  exec "$ROOT/scripts/doctor.sh" "$MODE" "$P_DEEP" "$P_RUN" "$OUT_DIR"
fi
export RUN_ID="${RUN_ID:-$(date -u +%Y%m%dT%H%M%S)-$$}"
[[ $RUN_ID =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$ ]] || die "invalid RUN_ID"
RUN_DIR="$OUT_DIR/$RUN_ID"
mkdir -- "$RUN_DIR" || die "cannot reserve run directory: $RUN_DIR"
SUP_MAX=$((WORKERS*4 + 8))
SUP_DEADLINE=$((DUR + 330))
SUP_AGG=${AGG_RSS_MB:-$((WORKERS*2048))}
if [ -r /proc/meminfo ]; then
  MEM_MB=$(( $(awk '/MemTotal/{print $2}' /proc/meminfo) / 1024 / 2 ))
  [ "$SUP_AGG" -gt "$MEM_MB" ] && SUP_AGG="$MEM_MB"
fi
SUP_MAX_ACTUAL=${MAX_PROCS:-$SUP_MAX}
SUP_DEADLINE_ACTUAL=${SUPERVISOR_DEADLINE:-$SUP_DEADLINE}
printf '{"agg_rss_mb":%s,"max_procs":%s,"deadline":%s}\n' "$SUP_AGG" "$SUP_MAX_ACTUAL" "$SUP_DEADLINE_ACTUAL" > "$RUN_DIR/supervisor.limits"
if [ "${SUPERVISOR_DRYRUN:-0}" = 1 ]; then
  echo "supervisor dryrun: $RUN_DIR/supervisor.limits"
  exit 0
fi

if ! "$ROOT/scripts/doctor.sh" "$MODE" "$P_DEEP" "$P_RUN" "$RUN_DIR" > "$RUN_DIR/environment.json"; then
  cat "$RUN_DIR/environment.json" >&2
  exit 2
fi

# Always invoke the incremental build.  Reusing a release binary just because
# it exists silently runs stale code after a source edit.
moon -C "$ROOT/moonbit" build cmd/fuzz --target native --release
if [ "$TRIAGE" = 1 ]; then
  moon -C "$ROOT/moonbit" build cmd/triage --target native --debug
  moon -C "$ROOT/moonbit" build cmd/minimize --target native --debug
fi

FUZZ_ARGS=(
  "$ROOT/moonbit/_build/native/release/build/cmd/fuzz/fuzz.exe"
  --root "$ROOT"
  --out "$OUT_DIR"
  --campaign "$CAMPAIGN"
  --run-id "$RUN_ID"
  --mode "$MODE"
  --workers "$WORKERS"
  --duration "$DUR"
  --p-deep "$P_DEEP"
  --p-run "$P_RUN"
  --trace-t1 "${TRACE_T1:-20}"
  --trace-t2 "${TRACE_T2:-70}"
  --trace-t3 "${TRACE_T3:-10}"
  --trace-workers "${TRACE_WORKERS:-3}"
  --trace-queue "${TRACE_QUEUE:-32}"
  --trace-max-mb "${TRACE_MAX_MB:-256}"
  --trace-cpu "${TRACE_CPU:-25}"
  --baseline-seeds "${BASELINE_SEEDS:-8}"
  --seed-dir "${SEED_DIR:-}"
  --deep-p "$DEEP_P"
  --qemu "${QEMU:-/tmp/AFLplusplus/afl-qemu-trace}"
  --body-only
)
if [ "$OPT_DIFF" = 1 ]; then
  FUZZ_ARGS+=(--opt-diff)
fi
if [ "$TRIAGE" = 1 ]; then
  if [ -n "$TRIAGE_ONLY" ]; then
    FUZZ_ARGS+=(--triage-only "$TRIAGE_ONLY")
  else
    FUZZ_ARGS+=(--triage)
  fi
fi

exec "$ROOT/scripts/supervisor.sh" \
  --json-out "$RUN_DIR/supervisor.json" \
  --agg-rss-mb "$SUP_AGG" --max-procs "$SUP_MAX_ACTUAL" --deadline "$SUP_DEADLINE_ACTUAL" \
  -- "${FUZZ_ARGS[@]}"
