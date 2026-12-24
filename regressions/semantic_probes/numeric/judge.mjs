// Judge MoonBit probe output against independent expectations. Record
// integrity failures, hard numeric failures, contract ambiguities and reference
// disagreements are kept separate so an unspecified IEEE/JS behavior does not
// become a false compiler-defect claim.

import { F32, F64, isNaNBits, maskBits, numberFromBits } from './builtin_ref.mjs';

const RECORD_RE = /^R ([A-Za-z0-9_.-]+) (\S+)$/;

export function parseOutput(output) {
  const lines = String(output).split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const entries = [];
  const malformed = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    const match = RECORD_RE.exec(line);
    if (!match) {
      malformed.push({ lineNumber: i + 1, line });
      continue;
    }
    entries.push({ id: match[1], payload: match[2], lineNumber: i + 1 });
  }
  return { entries, malformed };
}

function fmtOf(name) {
  return name === 'f32' ? F32 : F64;
}

function parseHexPayload(payload) {
  if (!/^[0-9a-fA-F]+$/.test(payload)) return null;
  return BigInt(`0x${payload}`);
}

function orderedBits(bits, fmt) {
  const width = BigInt(fmt.bits);
  const mask = (1n << width) - 1n;
  const sign = 1n << (width - 1n);
  const b = BigInt(bits) & mask;
  if (b & sign) {
    return -(b & (sign - 1n));
  }
  return b;
}

export function ulpDistance(observedBits, expectedBits, fmt) {
  const a = orderedBits(observedBits, fmt);
  const b = orderedBits(expectedBits, fmt);
  const diff = a >= b ? a - b : b - a;
  return diff;
}

function bitsEqualKind(bits, kind, expectedBits, fmt) {
  const observedIsNaN = isNaNBits(bits, fmt);
  if (kind === 'nan') return observedIsNaN;
  if (observedIsNaN) return false;
  return maskBits(bits, fmt) === maskBits(expectedBits, fmt);
}

function describeAnomaly(check, fmt) {
  return {
    id: check.id,
    group: check.group,
    op: check.op || check.kind,
    fmt: check.fmt,
    inputs: check.args ? check.args.map(a => BigInt(a).toString(16)) : [],
    ...(check.semantics ? { semantics: check.semantics } : {}),
    ...(check.outputFmt && check.outputFmt !== check.fmt ? { outputFmt: check.outputFmt } : {}),
  };
}

function evaluateCheck(check, payload) {
  const fmt = fmtOf(check.outputFmt || check.fmt);
  if (check.referenceDisagreement) {
    return {
      failure: {
        id: check.id,
        category: 'reference_disagreement',
        classification: 'reference_error',
        detail: check.referenceDisagreement,
        ...describeAnomaly(check, fmt),
      },
    };
  }
  if (check.referenceFailure) {
    return {
      failure: {
        id: check.id,
        category: 'reference_failure',
        classification: 'reference_error',
        detail: check.referenceFailure,
        ...describeAnomaly(check, fmt),
      },
    };
  }
  if (check.expectedKind === 'nan') {
    const bits = parseHexPayload(payload);
    if (bits === null) {
      return { failure: { id: check.id, category: 'malformed_value', observed: payload } };
    }
    if (isNaNBits(bits, fmt)) {
      return {
        pass: true,
        nanPayloadVariation:
          maskBits(bits, fmt) !== maskBits(check.expectedBits, fmt),
      };
    }
    return {
      failure: {
        id: check.id,
        category: 'numeric',
        classification: 'hard_error',
        expected: 'nan',
        observed: maskBits(bits, fmt).toString(16),
        ...describeAnomaly(check, fmt),
      },
    };
  }
  if (check.expectedKind === 'int') {
    if (!/^-?[0-9]+$/.test(payload)) {
      return { failure: { id: check.id, category: 'malformed_value', observed: payload } };
    }
    if (BigInt(payload) === BigInt(check.expectedInt)) return { pass: true };
    return {
      failure: {
        id: check.id,
        category: 'numeric',
        classification: 'hard_error',
        expected: check.expectedInt,
        observed: payload,
        ...describeAnomaly(check, fmt),
      },
    };
  }
  if (check.expectedKind === 'bits') {
    const bits = parseHexPayload(payload);
    if (bits === null) {
      return { failure: { id: check.id, category: 'malformed_value', observed: payload } };
    }
    if (maskBits(bits, fmt) === maskBits(check.expectedBits, fmt)) {
      return { pass: true };
    }
    // Fusing a*b+c changes a result only when the language's contraction
    // contract is unclear. Keep that as a recorded ambiguity rather than a
    // hard error; all other downstream rounding differences stay hard.
    if (
      check.alternateFusedBits !== undefined &&
      check.fusedDiffers &&
      bitsEqualKind(
        bits,
        check.alternateFusedKind,
        check.alternateFusedBits,
        fmt,
      )
    ) {
      return {
        ambiguity: {
          id: check.id,
          classification: 'contract_ambiguity',
          category: 'fused_rounding',
          expectedSeparate: maskBits(check.expectedBits, fmt).toString(16),
          observedFused: maskBits(bits, fmt).toString(16),
          detail:
            'observed matches fused multiply-add while separate-rounding reference differs; language contraction rule is not stated',
          ...describeAnomaly(check, fmt),
        },
      };
    }
    if (
      check.semantics === 'fmod-truncated-quotient' &&
      check.ieeeRemainderBits !== undefined &&
      bitsEqualKind(
        bits,
        check.ieeeRemainderKind,
        check.ieeeRemainderBits,
        fmt,
      )
    ) {
      return {
        failure: {
          id: check.id,
          category: 'remainder_semantics',
          classification: 'hard_error',
          expectedFmod: maskBits(check.expectedBits, fmt).toString(16),
          observed: maskBits(bits, fmt).toString(16),
          ieeeRemainder: maskBits(check.ieeeRemainderBits, fmt).toString(16),
          detail:
            'Modulo returned IEEE round-to-nearest remainder instead of documented truncated-quotient fmod semantics',
          ...describeAnomaly(check, fmt),
        },
      };
    }
    return {
      failure: {
        id: check.id,
        category: check.semantics === 'fmod-truncated-quotient'
          ? 'remainder_semantics'
          : 'numeric',
        classification: 'hard_error',
        expected: maskBits(check.expectedBits, fmt).toString(16),
        observed: maskBits(bits, fmt).toString(16),
        ...describeAnomaly(check, fmt),
      },
    };
  }
  if (check.expectedKind === 'tolerance') {
    const bits = parseHexPayload(payload);
    if (bits === null) {
      return { failure: { id: check.id, category: 'malformed_value', observed: payload } };
    }
    const expectedNonFinite =
      (maskBits(check.expectedBits, fmt) &
        (BigInt(fmt.maxExpField) << BigInt(fmt.fracBits))) ===
      (BigInt(fmt.maxExpField) << BigInt(fmt.fracBits));
    const expectedZero =
      (maskBits(check.expectedBits, fmt) &
        ((1n << BigInt(fmt.bits - 1)) - 1n)) === 0n;
    if (expectedNonFinite || expectedZero) {
      if (maskBits(bits, fmt) === maskBits(check.expectedBits, fmt)) {
        return { pass: true };
      }
      return {
        failure: {
          id: check.id,
          category: 'math_tolerance',
          classification: 'hard_error',
          expected: maskBits(check.expectedBits, fmt).toString(16),
          observed: maskBits(bits, fmt).toString(16),
          maxUlp: check.maxUlp,
          ...describeAnomaly(check, fmt),
        },
      };
    }
    if (isNaNBits(bits, fmt)) {
      return {
        failure: {
          id: check.id,
          category: 'math_tolerance',
          classification: 'hard_error',
          expected: maskBits(check.expectedBits, fmt).toString(16),
          observed: 'nan',
          maxUlp: check.maxUlp,
          ...describeAnomaly(check, fmt),
        },
      };
    }
    const distance = ulpDistance(bits, check.expectedBits, fmt);
    if (distance <= BigInt(check.maxUlp)) {
      return { pass: true, ulpDistance: Number(distance) };
    }
    return {
      failure: {
        id: check.id,
        category: 'math_tolerance',
        classification: 'hard_error',
        expected: maskBits(check.expectedBits, fmt).toString(16),
        observed: maskBits(bits, fmt).toString(16),
        expectedValue: numberFromBits(check.expectedBits, fmt),
        observedValue: numberFromBits(bits, fmt),
        ulpDistance: distance.toString(),
        maxUlp: check.maxUlp,
        ...describeAnomaly(check, fmt),
      },
    };
  }
  return {
    failure: {
      id: check.id,
      category: 'unknown_expected_kind',
      classification: 'reference_error',
      ...describeAnomaly(check, fmt),
    },
  };
}

export function judgeRun(output, checks) {
  const expectedById = new Map(checks.map(check => [check.id, check]));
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
      duplicate.push({ id, count: list.length, values: list.map(e => e.payload) });
    }
  }
  const unknown = [...observedById.keys()]
    .filter(id => !expectedById.has(id))
    .sort();

  const missing = [];
  const failures = [];
  const ambiguities = [];
  let passed = 0;
  let nanPayloadVariations = 0;
  let maxMathUlp = 0;

  for (const check of checks) {
    const list = observedById.get(check.id);
    if (!list) {
      missing.push(check.id);
      continue;
    }
    if (list.length !== 1) continue;
    const outcome = evaluateCheck(check, list[0].payload);
    if (outcome.pass) {
      passed += 1;
      if (outcome.nanPayloadVariation) nanPayloadVariations += 1;
      if (outcome.ulpDistance !== undefined && outcome.ulpDistance > maxMathUlp) {
        maxMathUlp = outcome.ulpDistance;
      }
    } else if (outcome.failure) {
      failures.push(outcome.failure);
    } else if (outcome.ambiguity) {
      ambiguities.push(outcome.ambiguity);
    }
  }

  const ok =
    missing.length === 0 &&
    duplicate.length === 0 &&
    malformed.length === 0 &&
    unknown.length === 0 &&
    failures.length === 0;

  return {
    ok,
    counts: {
      expected: checks.length,
      validRecords: entries.length,
      passed,
      failures: failures.length,
      ambiguities: ambiguities.length,
      missing: missing.length,
      duplicate: duplicate.length,
      malformed: malformed.length,
      unknown: unknown.length,
      nanPayloadVariations,
      maxMathUlp,
    },
    failures,
    ambiguities,
    missing,
    duplicate,
    malformed,
    unknown,
  };
}

function addGrouped(map, key, config, detail) {
  let entry = map.get(key);
  if (!entry) {
    entry = { key, configs: [], observations: [] };
    map.set(key, entry);
  }
  entry.configs.push(config);
  entry.observations.push({ config, ...detail });
  return entry;
}

export function summarizeRuns(runs, checks) {
  const expectedById = new Map(checks.map(check => [check.id, check]));
  const groupedFailures = new Map();
  const groupedAmbiguities = new Map();
  const groupedMissing = new Map();
  const groupedDuplicate = new Map();
  const groupedUnknown = new Map();
  const malformed = [];
  const runErrors = [];
  let passedRuns = 0;
  let passedChecks = 0;
  let maxMathUlp = 0;
  let nanPayloadVariations = 0;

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
    const result = run.result;
    if (result.ok) passedRuns += 1;
    passedChecks += result.counts.passed;
    maxMathUlp = Math.max(maxMathUlp, result.counts.maxMathUlp || 0);
    nanPayloadVariations += result.counts.nanPayloadVariations || 0;

    for (const failure of result.failures) {
      const entry = addGrouped(groupedFailures, failure.id, config, {
        expected: failure.expected,
        observed: failure.observed,
        expectedFmod: failure.expectedFmod,
        ieeeRemainder: failure.ieeeRemainder,
        ulpDistance: failure.ulpDistance,
        maxUlp: failure.maxUlp,
        detail: failure.detail,
      });
      entry.category = failure.category;
      entry.classification = failure.classification;
      entry.group = failure.group;
      entry.op = failure.op;
      entry.fmt = failure.fmt;
      entry.inputs = failure.inputs;
      entry.semantics = failure.semantics;
    }
    for (const ambiguity of result.ambiguities) {
      const entry = addGrouped(groupedAmbiguities, ambiguity.id, config, {
        expectedSeparate: ambiguity.expectedSeparate,
        observedFused: ambiguity.observedFused,
        detail: ambiguity.detail,
      });
      entry.category = ambiguity.category;
      entry.classification = ambiguity.classification;
      entry.group = ambiguity.group;
      entry.op = ambiguity.op;
      entry.fmt = ambiguity.fmt;
      entry.inputs = ambiguity.inputs;
    }
    for (const id of result.missing) {
      addGrouped(groupedMissing, id, config, {});
    }
    for (const item of result.duplicate) {
      addGrouped(groupedDuplicate, item.id, config, {
        count: item.count,
        values: item.values,
      });
    }
    for (const id of result.unknown) {
      addGrouped(groupedUnknown, id, config, {});
    }
    for (const item of result.malformed) {
      malformed.push({ config, ...item });
    }
  }

  const failures = [...groupedFailures.values()].map(entry => {
    const check = expectedById.get(entry.key);
    return {
      id: entry.key,
      group: entry.group ?? check?.group,
      op: entry.op ?? check?.op,
      fmt: entry.fmt ?? check?.fmt,
      inputs: entry.inputs ?? check?.args?.map(a => BigInt(a).toString(16)),
      category: entry.category,
      classification: entry.classification,
      configs: entry.configs,
      observations: entry.observations,
    };
  });
  for (const error of runErrors) {
    failures.push({
      id: `run:${error.config}`,
      category: 'run_error',
      classification: 'harness_error',
      configs: [error.config],
      observations: [{ config: error.config, error: error.error }],
    });
  }
  const ambiguities = [...groupedAmbiguities.values()].map(entry => ({
    id: entry.key,
    group: entry.group,
    op: entry.op,
    fmt: entry.fmt,
    inputs: entry.inputs,
    category: entry.category,
    classification: entry.classification,
    configs: entry.configs,
    observations: entry.observations,
  }));
  const missing = [...groupedMissing.values()].map(entry => ({
    id: entry.key,
    configs: entry.configs,
  }));
  const duplicate = [...groupedDuplicate.values()].map(entry => ({
    id: entry.key,
    configs: entry.configs,
    observations: entry.observations,
  }));
  const unknown = [...groupedUnknown.values()].map(entry => ({
    id: entry.key,
    configs: entry.configs,
  }));

  const referenceDisagreements = failures.filter(
    failure => failure.category === 'reference_disagreement' ||
      failure.category === 'reference_failure',
  );
  const numericFailures = failures.filter(
    failure => ![
      'reference_disagreement',
      'reference_failure',
      'run_error',
    ].includes(failure.category),
  );

  const checksTotal = checks.length * runs.length;
  const ok =
    runs.length > 0 &&
    passedRuns === runs.length &&
    runErrors.length === 0 &&
    failures.length === 0 &&
    missing.length === 0 &&
    duplicate.length === 0 &&
    malformed.length === 0 &&
    unknown.length === 0;

  return {
    ok,
    checks: checksTotal,
    checksPerConfig: checks.length,
    passedChecks,
    configs: {
      total: runs.length,
      passed: passedRuns,
      failed: runs.length - passedRuns,
    },
    failures,
    numericFailures,
    referenceDisagreements,
    ambiguities,
    missing,
    duplicate,
    malformed,
    unknown,
    runErrors,
    observations: {
      maxMathUlp,
      nanPayloadVariations,
      ambiguityCount: ambiguities.length,
    },
  };
}
