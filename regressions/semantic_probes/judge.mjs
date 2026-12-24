// Judge probe output against independent expectations.
// Output protocol: one ASCII record per line, exactly `R <id> <payload>`.
// Missing, duplicate, malformed and unknown records are record-integrity
// failures; value mismatches are split into numeric and text categories.

const RECORD_RE = /^R ([A-Za-z0-9_.-]+) (\S+)$/;

export function parseOutput(output) {
  const lines = String(output).split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const entries = [];
  const malformed = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = RECORD_RE.exec(line);
    if (!match) {
      malformed.push({ lineNumber: i + 1, line });
      continue;
    }
    entries.push({
      id: match[1],
      value: match[2],
      lineNumber: i + 1,
    });
  }
  return { entries, malformed };
}

export function judgeRun(output, probes) {
  const expectedById = new Map(probes.map(probe => [probe.id, probe]));
  const { entries, malformed } = parseOutput(output);
  const observedById = new Map();
  for (const entry of entries) {
    const list = observedById.get(entry.id);
    if (list) {
      list.push(entry);
    } else {
      observedById.set(entry.id, [entry]);
    }
  }

  const duplicate = [];
  for (const [id, list] of observedById) {
    if (list.length > 1) {
      duplicate.push({
        id,
        count: list.length,
        values: list.map(entry => entry.value),
      });
    }
  }

  const unknown = [];
  for (const id of observedById.keys()) {
    if (!expectedById.has(id)) unknown.push(id);
  }
  unknown.sort();

  const missing = [];
  const numericMismatch = [];
  const textMismatch = [];
  let passed = 0;

  for (const probe of probes) {
    const list = observedById.get(probe.id);
    if (!list) {
      missing.push(probe.id);
      continue;
    }
    if (list.length !== 1) {
      // Duplicate records are reported separately as record-integrity issues.
      continue;
    }
    const observed = list[0].value;
    if (observed === probe.expected) {
      passed += 1;
    } else if (probe.category === 'numeric') {
      numericMismatch.push({
        id: probe.id,
        expected: probe.expected,
        observed,
      });
    } else {
      textMismatch.push({
        id: probe.id,
        expected: probe.expected,
        observed,
      });
    }
  }

  const ok =
    missing.length === 0 &&
    duplicate.length === 0 &&
    malformed.length === 0 &&
    unknown.length === 0 &&
    numericMismatch.length === 0 &&
    textMismatch.length === 0;

  return {
    ok,
    counts: {
      expected: probes.length,
      validRecords: entries.length,
      passed,
      numericMismatch: numericMismatch.length,
      textMismatch: textMismatch.length,
      missing: missing.length,
      duplicate: duplicate.length,
      malformed: malformed.length,
      unknown: unknown.length,
    },
    numericMismatch,
    textMismatch,
    missing,
    duplicate,
    malformed,
    unknown,
  };
}

export function summarizeRuns(runs, probes) {
  const expectedById = new Map(probes.map(probe => [probe.id, probe]));
  const grouped = {
    numericMismatch: new Map(),
    textMismatch: new Map(),
    missing: new Map(),
    duplicate: new Map(),
    unknown: new Map(),
  };
  const malformed = [];
  const runErrors = [];
  let passedRuns = 0;

  for (const run of runs) {
    const config = `${run.target}/${run.mode}`;
    if (run.error) {
      runErrors.push({ config, error: run.error });
      continue;
    }
    if (!run.result) {
      runErrors.push({ config, error: 'missing judge result' });
      continue;
    }
    if (run.result.ok) passedRuns += 1;

    for (const item of run.result.numericMismatch) {
      addGrouped(grouped.numericMismatch, item.id, config, {
        expected: item.expected,
        observed: item.observed,
      });
    }
    for (const item of run.result.textMismatch) {
      addGrouped(grouped.textMismatch, item.id, config, {
        expected: item.expected,
        observed: item.observed,
      });
    }
    for (const id of run.result.missing) {
      addGrouped(grouped.missing, id, config, {});
    }
    for (const item of run.result.duplicate) {
      addGrouped(grouped.duplicate, item.id, config, {
        count: item.count,
        values: item.values,
      });
    }
    for (const id of run.result.unknown) {
      addGrouped(grouped.unknown, id, config, {});
    }
    for (const item of run.result.malformed) {
      malformed.push({ config, ...item });
    }
  }

  const listFromMap = map =>
    [...map.values()].map(entry => ({
      ...entry,
      category: expectedById.get(entry.id)?.category,
    }));

  const numericMismatch = listFromMap(grouped.numericMismatch);
  const textMismatch = listFromMap(grouped.textMismatch);
  const missing = listFromMap(grouped.missing);
  const duplicate = listFromMap(grouped.duplicate);
  const unknown = listFromMap(grouped.unknown);

  const ok =
    runs.length > 0 &&
    passedRuns === runs.length &&
    runErrors.length === 0 &&
    numericMismatch.length === 0 &&
    textMismatch.length === 0 &&
    missing.length === 0 &&
    duplicate.length === 0 &&
    malformed.length === 0 &&
    unknown.length === 0;

  return {
    ok,
    expectedRecordsPerRun: probes.length,
    configs: {
      total: runs.length,
      passed: passedRuns,
      failed: runs.length - passedRuns,
    },
    numericMismatch,
    textMismatch,
    missing,
    duplicate,
    malformed,
    unknown,
    runErrors,
  };
}

function addGrouped(map, id, config, detail) {
  let entry = map.get(id);
  if (!entry) {
    entry = { id, configs: [], observations: [] };
    map.set(id, entry);
  }
  entry.configs.push(config);
  entry.observations.push({ config, ...detail });
}
