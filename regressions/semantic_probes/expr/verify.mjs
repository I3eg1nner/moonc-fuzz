// Independent candidate verification: each candidate is executed in fresh
// builds `runs` times (default 3) and classified as stable, flaky, an
// environment failure, or not reproduced.

import { classifyExecutionFailure } from './runner.mjs';
import { runHasSignature, signatureKey, failureSignature } from './minimize.mjs';

export const CANDIDATE_VERIFY_RUNS = 3;

function failureSummary(failure) {
  if (!failure) return null;
  return {
    kind: failure.kind ?? null,
    id: failure.id ?? null,
    rowKind: failure.rowKind ?? null,
    inputIndex: failure.inputIndex ?? null,
    message: failure.message ?? null,
  };
}

export async function verifyCandidateRuns({
  execute,
  targetSignature,
  resultType,
  runs = CANDIDATE_VERIFY_RUNS,
  matchRun,
}) {
  const total = Number.isInteger(runs) && runs > 0 ? runs : CANDIDATE_VERIFY_RUNS;
  const details = [];
  let matched = 0;
  let executionErrors = 0;
  for (let index = 0; index < total; index++) {
    let run;
    try {
      run = await execute(index);
    } catch (error) {
      run = {
        ok: false,
        executionError: {
          kind: 'execution',
          message: error?.message ?? String(error),
          stdout: '',
          stderr: '',
        },
        all: [],
      };
    }
    const isMatch = typeof matchRun === 'function'
      ? Boolean(matchRun(run))
      : runHasSignature(run, targetSignature, resultType);
    if (isMatch) matched += 1;
    let info = null;
    if (run.executionError) {
      executionErrors += 1;
      info = classifyExecutionFailure(run.executionError.stderr, run.executionError.message);
    }
    details.push({
      index,
      matched: isMatch,
      executionError: Boolean(run.executionError),
      classification: info?.classification ?? null,
      stage: info?.stage ?? null,
      failure: failureSummary(run.executionError ?? (run.all ?? [])[0]),
      signature: run.executionError
        ? signatureKey(failureSignature(run.executionError, resultType))
        : (run.all?.length > 0
          ? signatureKey(failureSignature(run.all[0], resultType))
          : null),
    });
  }
  let status = 'not_reproduced';
  if (matched === total) status = 'stable';
  else if (matched > 0) status = 'flaky';
  else if (executionErrors === total) status = 'environment_failure';
  return {
    runs: total,
    matched,
    status,
    stable: status === 'stable',
    reproduced: matched === total,
    details,
  };
}
