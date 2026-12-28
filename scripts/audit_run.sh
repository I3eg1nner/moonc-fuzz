#!/bin/bash
# Offline checks only. A consistent report does not establish compiler correctness.
set -euo pipefail
[[ $# == 1 ]] || { echo 'usage: scripts/audit_run.sh RUN_DIR' >&2; exit 2; }
cd -- "$1"
report=$(jq -en --slurpfile plans manifest.json --slurpfile summaries summary.json '
  def require_check($ok; $msg): if $ok then empty else $msg end;
  def count_ok: type == "number" and . >= 0 and . <= 9007199254740991 and . == floor;
  if ($plans|length)!=1 or ($summaries|length)!=1 then error("expected one manifest and summary")
  else $plans[0] as $m | $summaries[0] as $s |
  (if ($s|has("schema_version")) then $s.schema_version else 0 end) as $v |
  (["t2","t2_ok","t3_ok","t3_runtime","t3_semantic_diff","t3_accept_diff","t3_compiler_abort",
   "t3_inconclusive","diff_attempts","diff_complete","diff_nonempty"] +
  (if $v == 1 then ["t3_target_mismatch","same_nonempty","same_without_nonempty_pair"]
   else [] end)) as $required |
  [$required[] as $k | require_check($s[$k]|count_ok; "invalid counter: "+$k)] as $bad |
  [
    require_check(($m.run_id|type)=="string" and ($m.run_id|length)>0 and $m.run_id==$s.run_id; "run_id mismatch"),
    require_check(($v==0 or $v==1) and (if ($m|has("schema_version")) then $m.schema_version else 0 end)==$v; "schema mismatch"),
    $bad[],
    if ($bad|length)==0 then
      require_check($s.t2_ok <= $s.t2; "t2_ok exceeds t2"),
      require_check($s.diff_attempts <= $s.t2_ok; "diff_attempts exceeds t2_ok"),
      require_check($s.diff_nonempty <= $s.diff_attempts; "diff_nonempty exceeds attempts"),
      require_check($s.diff_attempts == $s.diff_complete + $s.t3_inconclusive; "attempt totals disagree"),
      require_check($s.diff_complete == $s.t3_ok + $s.t3_runtime + $s.t3_semantic_diff +
        $s.t3_accept_diff + $s.t3_compiler_abort + ($s.t3_target_mismatch // 0); "verdict totals disagree"),
      if $v==1 then
        require_check($s.t3_ok == $s.same_nonempty + $s.same_without_nonempty_pair; "Same totals disagree"),
        require_check($s.same_nonempty <= $s.diff_nonempty; "Same output count exceeds nonempty count")
      else empty end,
      # Same-target -O0 vs default differential.  Absent in runs recorded before
      # the campaign gained --opt-diff, so it is only checked when present.
      if ($s|has("opt_diff_attempts")) then
        require_check($s.opt_diff_attempts <= $s.diff_attempts; "opt-diff attempts exceed diff attempts"),
        require_check($s.opt_diff_same + $s.opt_diff_inconclusive + $s.opt_diff_candidates == $s.opt_diff_attempts; "opt-diff verdict totals disagree"),
        require_check($s.opt_diff_nonempty <= $s.opt_diff_attempts; "opt-diff nonempty exceeds attempts"),
        require_check($s.opt_diff_same_nonempty <= $s.opt_diff_same; "opt-diff value-verified count exceeds Same count"),
        require_check($s.opt_diff_same_nonempty <= $s.opt_diff_nonempty; "opt-diff value-verified count exceeds nonempty count"),
        require_check($s.opt_diff_artifacts_differ <= $s.opt_diff_attempts; "opt-diff artifact changes exceed attempts"),
        require_check($s.opt_diff_witnesses + $s.opt_diff_duplicates == $s.opt_diff_candidates; "opt-diff candidate totals disagree")
      else empty end
    else empty end
  ] as $errors |
  {run_id:$m.run_id, schema_version:$v, ok:($errors|length==0), errors:$errors,
   warnings:[if $s.diff_attempts>0 and $s.diff_nonempty==0 then "no nonempty stdout observed" else empty end]}
  end')
printf '%s\n' "$report"
jq -e '.ok' <<<"$report" >/dev/null
