#!/usr/bin/env bash
# Run only the standalone language regression tests, without the fuzz harness.
set -euo pipefail
cd "$(dirname "$0")/../regressions/semantics"
if [[ -n ${MOON_HOME:-} ]]; then export PATH="$MOON_HOME/bin:$PATH"; fi
moon version --all
# Keep the minimum explicit so that a missing file cannot silently turn green.
minimum=15
failed=0
for target in wasm wasm-gc js native; do
  for mode in debug release; do
    args=(--target "$target")
    if [[ $mode == release ]]; then args+=(--release); fi
    printf '\n[%s %s]\n' "$target" "$mode"
    if output=$(moon test "${args[@]}" 2>&1); then
      printf '%s\n' "$output"
      if [[ $output =~ Total\ tests:\ ([0-9]+),\ passed:\ ([0-9]+),\ failed:\ 0\. ]] &&
         (( BASH_REMATCH[1] >= minimum && BASH_REMATCH[2] == BASH_REMATCH[1] )); then
        continue
      fi
      echo "Expected at least $minimum tests and no skipped or failed cases." >&2
    else
      printf '%s\n' "$output" >&2
    fi
    failed=1
  done
done
exit "$failed"
