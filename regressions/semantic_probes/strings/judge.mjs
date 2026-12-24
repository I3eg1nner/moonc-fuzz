// Judge probe output against independent expectations.
// Output protocol: one ASCII line per record: `R <id> <payload>`.
// Value mismatches are split by category; record-integrity errors are separate.

const RECORD_RE = /^R ([A-Za-z0-9_.-]+) (\S+)$/;

export const MISMATCH_FIELDS = {
  numeric: ['numericMismatch', 'numeric_mismatch'],
  format: ['formatMismatch', 'format_mismatch'],
  parse: ['parseMismatch', 'parse_mismatch'],
  literal: ['literalMismatch', 'literal_mismatch'],
  text: ['textMismatch', 'text_mismatch'],
};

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
    entries.push({ id: match[1], value: match[2], lineNumber: i + 1 });
  }
  return { entries, malformed };
}

export function judgeRun(output, probes) {
  const expectedById = new Map(probes.map(probe => [probe.id, probe]));
  const { entries, malformed } = parseOutput(output);
  const observedById = new Map();
  for (const entry of entries) {
    const list = observedById.get(entry.id);
    if (list) list.push(entry);
    else observedById.set(entry.id, [entry]);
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
  const specUnclear = [];
  const mismatches = {
    numeric: [],
    format: [],
    parse: [],
    literal: [],
    text: [],
  };
  let passed = 0;

  for (const probe of probes) {
    const list = observedById.get(probe.id);
    if (!list) {
      missing.push(probe.id);
      continue;
    }
    if (list.length !== 1) continue;
    const observed = list[0].value;
    if (observed === probe.expected) {
      passed += 1;
      continue;
    }
    const allowed = probe.alternatives;
    if (Array.isArray(allowed) && allowed.includes(observed)) {
      passed += 1;
      specUnclear.push({
        id: probe.id,
        category: probe.category,
        expected: probe.expected,
        observed,
        staged: probe.staged,
      });
      continue;
    }
    const category = Object.hasOwn(mismatches, probe.category)
      ? probe.category
      : 'text';
    mismatches[category].push({
      id: probe.id,
      expected: probe.expected,
      observed,
      ...(allowed ? { alternatives: allowed } : {}),
    });
  }

  const counts = {
    expected: probes.length,
    validRecords: entries.length,
    passed,
    numericMismatch: mismatches.numeric.length,
    formatMismatch: mismatches.format.length,
    parseMismatch: mismatches.parse.length,
    literalMismatch: mismatches.literal.length,
    textMismatch: mismatches.text.length,
    missing: missing.length,
    duplicate: duplicate.length,
    malformed: malformed.length,
    unknown: unknown.length,
    specUnclear: specUnclear.length,
  };
  const ok =
    missing.length === 0 &&
    duplicate.length === 0 &&
    malformed.length === 0 &&
    unknown.length === 0 &&
    counts.numericMismatch === 0 &&
    counts.formatMismatch === 0 &&
    counts.parseMismatch === 0 &&
    counts.literalMismatch === 0 &&
    counts.textMismatch === 0;

  return {
    ok,
    counts,
    numericMismatch: mismatches.numeric,
    formatMismatch: mismatches.format,
    parseMismatch: mismatches.parse,
    literalMismatch: mismatches.literal,
    textMismatch: mismatches.text,
    missing,
    duplicate,
    malformed,
    unknown,
    specUnclear,
  };
}

function addGrouped(map, id, config, detail, probe) {
  let entry = map.get(id);
  if (!entry) {
    entry = {
      id,
      category: probe?.category,
      configs: [],
      observations: [],
    };
    map.set(id, entry);
  }
  entry.configs.push(config);
  entry.observations.push({ config, ...detail });
  if (probe?.staged && entry.staged === undefined) entry.staged = probe.staged;
  if (probe?.alternatives) entry.alternatives = probe.alternatives;
}

export function summarizeRuns(runs, probes) {
  const expectedById = new Map(probes.map(probe => [probe.id, probe]));
  const grouped = {
    numeric: new Map(),
    format: new Map(),
    parse: new Map(),
    literal: new Map(),
    text: new Map(),
    missing: new Map(),
    duplicate: new Map(),
    unknown: new Map(),
    specUnclear: new Map(),
  };
  const malformed = [];
  const runErrors = [];
  let passedRuns = 0;
  let checksPassed = 0;

  for (const run of runs) {
    const config = `${run.target}/${run.mode}`;
    if (run.error) {
      runErrors.push({ kind: 'run_error', config, error: run.error });
      continue;
    }
    if (!run.result) {
      runErrors.push({ kind: 'run_error', config, error: 'missing judge result' });
      continue;
    }
    if (run.result.ok) passedRuns += 1;
    checksPassed += run.result.counts.passed;
    for (const category of Object.keys(grouped).slice(0, 5)) {
      for (const item of run.result[`${category}Mismatch`]) {
        addGrouped(
          grouped[category],
          item.id,
          config,
          {
            expected: item.expected,
            observed: item.observed,
            ...(item.alternatives ? { alternatives: item.alternatives } : {}),
          },
          expectedById.get(item.id),
        );
      }
    }
    for (const item of run.result.specUnclear) {
      addGrouped(
        grouped.specUnclear,
        item.id,
        config,
        {
          expected: item.expected,
          observed: item.observed,
          staged: item.staged,
        },
        expectedById.get(item.id),
      );
    }
    for (const id of run.result.missing) {
      addGrouped(grouped.missing, id, config, {}, expectedById.get(id));
    }
    for (const item of run.result.duplicate) {
      addGrouped(
        grouped.duplicate,
        item.id,
        config,
        { count: item.count, values: item.values },
        expectedById.get(item.id),
      );
    }
    for (const id of run.result.unknown) {
      addGrouped(grouped.unknown, id, config, {}, undefined);
    }
    for (const item of run.result.malformed) {
      malformed.push({ kind: 'malformed', config, ...item });
    }
  }

  const listFromMap = (map, kind) =>
    [...map.values()].map(entry => ({ kind, ...entry }));

  const failures = [
    ...runErrors,
    ...listFromMap(grouped.missing, 'missing'),
    ...listFromMap(grouped.duplicate, 'duplicate'),
    ...malformed,
    ...listFromMap(grouped.unknown, 'unknown'),
    ...listFromMap(grouped.numeric, 'numeric_mismatch'),
    ...listFromMap(grouped.format, 'format_mismatch'),
    ...listFromMap(grouped.parse, 'parse_mismatch'),
    ...listFromMap(grouped.literal, 'literal_mismatch'),
    ...listFromMap(grouped.text, 'text_mismatch'),
  ];

  const checks = probes.length * runs.length;
  const ok =
    runs.length > 0 &&
    failures.length === 0 &&
    passedRuns === runs.length;

  return {
    ok,
    checks,
    checksPassed,
    expectedRecordsPerRun: probes.length,
    configs: {
      total: runs.length,
      passed: passedRuns,
      failed: runs.length - passedRuns,
    },
    failures,
    specUnclear: listFromMap(grouped.specUnclear, 'spec_unclear'),
    counts: {
      missing: grouped.missing.size,
      duplicate: grouped.duplicate.size,
      malformed: malformed.length,
      unknown: grouped.unknown.size,
      numericMismatch: grouped.numeric.size,
      formatMismatch: grouped.format.size,
      parseMismatch: grouped.parse.size,
      literalMismatch: grouped.literal.size,
      textMismatch: grouped.text.size,
      specUnclear: grouped.specUnclear.size,
    },
  };
}
