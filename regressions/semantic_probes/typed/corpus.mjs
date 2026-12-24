// Minimal deduplicating failure corpus. Only failures are persisted.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function failureSignature(failure) {
  const data = JSON.stringify({
    kind: failure.kind,
    classification: failure.classification,
    config: failure.config,
    caseId: failure.caseId,
    phase: failure.phase,
    type: failure.type,
    expected: failure.expected,
    observed: failure.observed,
    message: failure.message,
  });
  return createHash('sha256').update(data).digest('hex').slice(0, 20);
}

export function saveFailure({ corpusDir, failure, source, toolchain, seed }) {
  if (!corpusDir) return { saved: false, duplicate: false, path: null };
  const id = failureSignature(failure);
  const dir = join(corpusDir, id);
  if (existsSync(join(dir, 'case.json'))) {
    return { saved: false, duplicate: true, path: dir, id };
  }
  mkdirSync(dir, { recursive: true });
  const record = {
    version: 1,
    id,
    generator: 'regressions/semantic_probes/typed/index.mjs',
    seed,
    failure,
    toolchain,
  };
  writeFileSync(join(dir, 'case.json'), JSON.stringify(record, null, 2) + '\n');
  if (source) writeFileSync(join(dir, 'program.mbt'), source);
  return { saved: true, duplicate: false, path: dir, id };
}
