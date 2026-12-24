// Failure signatures and automatic semantic AST reduction.

import { astHash, astSize, canonicalString, shrinkCandidates } from './ast.mjs';
import { wrapInt32 } from './interpreter.mjs';

export function failureSignature(failure, resultType) {
  const type = failure.type ?? resultType ?? null;
  const signature = {
    kind: failure.kind,
    type,
    rowKind: failure.rowKind ?? null,
    inputIndex: failure.inputIndex ?? null,
  };
  if (failure.kind === 'value_mismatch' && type === 'int') {
    const expected = Number(failure.expected);
    const observed = Number(failure.observed);
    if (Number.isFinite(expected) && Number.isFinite(observed)) {
      signature.delta = String(wrapInt32(observed - expected));
    }
  } else if (failure.kind === 'value_mismatch' && type === 'bool') {
    signature.mismatch = 'bool';
  } else if (failure.kind === 'value_mismatch' && type === 'double') {
    if (failure.observed === 'nan' || failure.expected === 'nan') {
      signature.category = 'nan';
    } else {
      signature.category = 'bits';
    }
  }
  return signature;
}

export function signatureKey(signature) {
  return canonicalString(signature);
}

export function runHasSignature(run, targetSignature, resultType) {
  const targetKey = signatureKey(targetSignature);
  const failures = run.all ?? [...(run.mismatches ?? []), ...(run.missing ?? []),
    ...(run.duplicate ?? []), ...(run.unknown ?? [])];
  if (run.executionError) {
    const sig = failureSignature(run.executionError, resultType);
    return signatureKey(sig) === targetKey;
  }
  for (const failure of failures) {
    const sig = failureSignature(failure, resultType);
    if (signatureKey(sig) === targetKey) return true;
  }
  return false;
}

export function firstFailure(run, resultType) {
  if (run.executionError) return { failure: run.executionError, signature: failureSignature(run.executionError, resultType) };
  const failures = run.all ?? [];
  if (failures.length === 0) return null;
  const failure = failures[0];
  return { failure, signature: failureSignature(failure, resultType) };
}

export async function minimizeAst({
  ast,
  resultType,
  targetSignature,
  execute,
  maxSteps = 80,
  maxEvaluations = 240,
  candidateLimit = 1000,
  onProgress,
}) {
  let current = ast;
  let evaluations = 0;
  let steps = 0;
  const trail = [];
  let exhausted = false;

  while (steps < maxSteps && evaluations < maxEvaluations && !exhausted) {
    const candidates = shrinkCandidates(current, { limit: candidateLimit });
    let accepted = null;
    for (const candidate of candidates) {
      if (evaluations >= maxEvaluations) {
        exhausted = true;
        break;
      }
      const run = await execute(candidate);
      evaluations += 1;
      if (runHasSignature(run, targetSignature, resultType)) {
        accepted = candidate;
        break;
      }
    }
    if (!accepted) break;
    const before = { hash: astHash(current), size: astSize(current) };
    current = accepted;
    steps += 1;
    trail.push({ from: before, to: { hash: astHash(current), size: astSize(current) } });
    if (onProgress) onProgress({ step: steps, size: astSize(current), evaluations });
  }

  return {
    ast: current,
    astHash: astHash(current),
    size: astSize(current),
    evaluations,
    steps,
    exhausted,
    trail,
  };
}
