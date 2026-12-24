// Automated negative tests for the string/number probe judge and reference.
import assert from 'node:assert/strict';
import {
  F32,
  F64,
  buildProbes,
  formatDoubleBits,
  formatFloatBits,
  makeRng,
  parseDecimalToBits,
  roundBytesToF32Bits,
} from './reference.mjs';
import { judgeRun, summarizeRuns } from './judge.mjs';

const TARGETS = ['wasm', 'wasm-gc', 'js', 'native'];
const MODES = ['debug', 'release'];

function outputFrom(probes, options = {}) {
  const override = options.override ?? new Map();
  const omit = options.omit ?? new Set();
  const extra = options.extra ?? [];
  const lines = [];
  for (const probe of probes) {
    if (omit.has(probe.id)) continue;
    const value = override.has(probe.id)
      ? override.get(probe.id)
      : probe.expected;
    lines.push(`R ${probe.id} ${value}`);
  }
  lines.push(...extra);
  return lines.join('\n') + '\n';
}

function simulateRuns(output, probes) {
  return TARGETS.flatMap(target =>
    MODES.map(mode => ({
      target,
      mode,
      result: judgeRun(output, probes),
    }))
  );
}

function assertSummary(summary, expected) {
  assert.equal(summary.ok, expected.ok);
  assert.equal(summary.failures.length, expected.failures ?? 0);
  assert.equal(summary.counts.numericMismatch, expected.numeric ?? 0);
  assert.equal(summary.counts.formatMismatch, expected.format ?? 0);
  assert.equal(summary.counts.parseMismatch, expected.parse ?? 0);
  assert.equal(summary.counts.literalMismatch, expected.literal ?? 0);
  assert.equal(summary.counts.textMismatch, expected.text ?? 0);
  assert.equal(summary.counts.missing, expected.missing ?? 0);
  assert.equal(summary.counts.duplicate, expected.duplicate ?? 0);
  assert.equal(summary.counts.malformed, expected.malformed ?? 0);
  assert.equal(summary.counts.unknown, expected.unknown ?? 0);
  if (expected.specUnclear !== undefined) {
    assert.equal(summary.counts.specUnclear, expected.specUnclear);
  }
}

function checkReference() {
  assert.equal(formatDoubleBits(0x3ff0000000000000n), '1');
  assert.equal(formatDoubleBits(0x3fb999999999999an), '0.1');
  assert.equal(formatDoubleBits(0x7fefffffffffffffn), '1.7976931348623157e+308');
  assert.equal(formatDoubleBits(0x0000000000000001n), '5e-324');
  assert.equal(formatDoubleBits(0x444b1ae4d6e2ef50n), '1e+21');
  assert.equal(formatDoubleBits(0x3e7ad7f29abcaf48n), '1e-7');
  assert.equal(formatDoubleBits(0x8000000000000000n), '0');
  assert.equal(formatDoubleBits(0x7ff0000000000000n), 'Infinity');
  assert.equal(formatDoubleBits(0xfff0000000000000n), '-Infinity');
  assert.equal(formatDoubleBits(0x7ff8000000000000n), 'NaN');

  assert.equal(formatFloatBits(0x3f800000n), '1');
  assert.equal(formatFloatBits(0x00000001n), '1e-45');
  assert.equal(formatFloatBits(0x7f7fffffn), '3.4028235e+38');
  assert.equal(formatFloatBits(0x00800000n), '1.1754944e-38');
  assert.equal(formatFloatBits(0x4f000000n), '2147483600');
  assert.equal(formatFloatBits(0x430e3400n), '142.20312');
  assert.equal(formatFloatBits(0x43463400n), '198.20312');
  assert.equal(formatFloatBits(0x3dcccccdn), '0.1');
  assert.equal(formatFloatBits(0x7fc00000n), 'NaN');
  assert.equal(formatFloatBits(0x7f800000n), 'Infinity');

  assert.deepEqual(parseDecimalToBits('0.1', F64), {
    kind: 'finite',
    bits: 0x3fb999999999999an,
  });
  assert.deepEqual(parseDecimalToBits('1.7976931348623158e308', F64), {
    kind: 'finite',
    bits: 0x7fefffffffffffffn,
  });
  assert.equal(parseDecimalToBits('1.7976931348623159e308', F64).kind, 'range');
  assert.equal(parseDecimalToBits('1e400', F64).kind, 'range');
  assert.equal(parseDecimalToBits('2e-324', F64).bits, 0n);
  assert.equal(parseDecimalToBits('-2e-324', F64).bits, 0x8000000000000000n);
  assert.equal(parseDecimalToBits('4e-324', F64).bits, 1n);
  assert.equal(parseDecimalToBits('9007199254740993', F64).bits, 0x4340000000000000n);
  assert.equal(parseDecimalToBits('9007199254740995', F64).bits, 0x4340000000000002n);
  assert.equal(parseDecimalToBits('1_234.5', F64).bits, parseDecimalToBits('1234.5', F64).bits);
  assert.equal(parseDecimalToBits('1__2', F64).kind, 'syntax');
  assert.equal(parseDecimalToBits('+_1', F64).kind, 'syntax');
  assert.equal(parseDecimalToBits('NaN', F64).kind, 'nan');
  assert.equal(parseDecimalToBits('-Infinity', F64).kind, 'inf');

  // Float literal rounding paths: exact single rounding vs f64 staging.
  const directA = parseDecimalToBits('9007199791611905', F32).bits;
  const wideA = parseDecimalToBits('9007199791611905', F64).bits;
  const stagedA = roundBytesToF32Bits(wideA).bits;
  assert.equal(directA, 0x5a000001n);
  assert.equal(stagedA, 0x5a000000n);
  const directB = parseDecimalToBits('9007200865353727', F32).bits;
  const wideB = parseDecimalToBits('9007200865353727', F64).bits;
  const stagedB = roundBytesToF32Bits(wideB).bits;
  assert.equal(directB, 0x5a000001n);
  assert.equal(stagedB, 0x5a000002n);

  // Cross-check Double formatting against host ECMAScript Number::toString.
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  const rng = makeRng(20261218);
  for (let i = 0; i < 500; i++) {
    const bits = rng.next();
    view.setBigUint64(0, bits, true);
    const value = view.getFloat64(0, true);
    const expected = Number.isNaN(value) ? 'NaN' : value.toString();
    assert.equal(formatDoubleBits(bits), expected);
  }
  // Cross-check Float roundtrips and shortest-digit bound.
  for (let i = 0; i < 300; i++) {
    const bits = rng.next() & 0xffffffffn;
    const text = formatFloatBits(bits);
    const info = (bits >> 23n) & 0xffn;
    const frac = bits & 0x7fffffn;
    if (info === 0xffn && frac !== 0n) {
      assert.equal(text, 'NaN');
    } else if (info === 0xffn) {
      assert.equal(text, (bits >> 31n) ? '-Infinity' : 'Infinity');
    } else if ((bits & 0x7fffffffn) === 0n) {
      assert.equal(text, '0');
    } else {
      const back = parseDecimalToBits(text, F32);
      assert.equal(back.kind, 'finite');
      assert.equal(back.bits, bits);
    }
  }
}

function checkJudgeNegatives() {
  const probes = buildProbes(1);
  assert.ok(probes.length > 200);
  assert.equal(new Set(probes.map(p => p.id)).size, probes.length);
  const byId = new Map(probes.map(p => [p.id, p]));

  // Baseline: all eight configurations match independent expectations.
  const baselineRuns = simulateRuns(outputFrom(probes), probes);
  const baseline = summarizeRuns(baselineRuns, probes);
  assert.equal(baseline.checks, probes.length * 8);
  assertSummary(baseline, { ok: true, specUnclear: 0 });

  // Staged alternative for a Float literal is recorded, not failed.
  const literalSpecId = 'lit.f.9';
  const staged = byId.get(literalSpecId).staged;
  assert.notEqual(staged, byId.get(literalSpecId).expected);
  const stagedSummary = summarizeRuns(
    simulateRuns(outputFrom(probes, {
      override: new Map([[literalSpecId, staged]]),
    }), probes),
    probes,
  );
  assertSummary(stagedSummary, { ok: true, specUnclear: 1 });
  assert.equal(stagedSummary.specUnclear[0].id, literalSpecId);
  assert.equal(stagedSummary.specUnclear[0].observations[0].observed, staged);

  // Literal outside both accepted rounding models is a failure.
  const badLiteralSummary = summarizeRuns(
    simulateRuns(outputFrom(probes, {
      override: new Map([[literalSpecId, 'bits:deadbeef']]),
    }), probes),
    probes,
  );
  assertSummary(badLiteralSummary, { ok: false, literal: 1, failures: 1 });
  assert.equal(badLiteralSummary.failures[0].kind, 'literal_mismatch');
  assert.ok(badLiteralSummary.failures[0].alternatives.includes(staged));

  // Common numeric error across every backend still fails.
  const numericId = 'd.rt.10';
  const numericSummary = summarizeRuns(
    simulateRuns(outputFrom(probes, {
      override: new Map([[numericId, 'bits:1234']]),
    }), probes),
    probes,
  );
  assertSummary(numericSummary, { ok: false, numeric: 1, failures: 1 });
  assert.equal(numericSummary.failures[0].configs.length, 8);
  assert.equal(numericSummary.failures[0].observations[0].observed, 'bits:1234');

  // Formatting error (shortest representation / scientific notation).
  const formatSummary = summarizeRuns(
    simulateRuns(outputFrom(probes, {
      override: new Map([['d.ts.10', '0.10000000000000001']]),
    }), probes),
    probes,
  );
  assertSummary(formatSummary, { ok: false, format: 1, failures: 1 });
  assert.equal(formatSummary.failures[0].kind, 'format_mismatch');

  // Parse error (wrong rounded value or wrong raise behavior).
  const parseSummary = summarizeRuns(
    simulateRuns(outputFrom(probes, {
      override: new Map([['parse.d.52', 'bits:0']]),
    }), probes),
    probes,
  );
  assertSummary(parseSummary, { ok: false, parse: 1, failures: 1 });
  assert.equal(parseSummary.failures[0].kind, 'parse_mismatch');

  // Unicode text error.
  const textSummary = summarizeRuns(
    simulateRuns(outputFrom(probes, {
      override: new Map([['str.u.boundaries.enc', '26:' + '00'.repeat(26)]]),
    }), probes),
    probes,
  );
  assertSummary(textSummary, { ok: false, text: 1, failures: 1 });
  assert.equal(textSummary.failures[0].kind, 'text_mismatch');

  // Missing record.
  const missingId = 'str.u.controls.enc';
  const missingSummary = summarizeRuns(
    simulateRuns(outputFrom(probes, { omit: new Set([missingId]) }), probes),
    probes,
  );
  assertSummary(missingSummary, { ok: false, missing: 1, failures: 1 });
  assert.equal(missingSummary.failures[0].kind, 'missing');
  assert.equal(missingSummary.failures[0].id, missingId);

  // Duplicate record.
  const duplicateId = 'd.ts.10';
  const duplicateLine = `R ${duplicateId} ${byId.get(duplicateId).expected}`;
  const duplicateSummary = summarizeRuns(
    simulateRuns(outputFrom(probes, { extra: [duplicateLine] }), probes),
    probes,
  );
  assertSummary(duplicateSummary, { ok: false, duplicate: 1, failures: 1 });
  assert.equal(duplicateSummary.failures[0].kind, 'duplicate');
  assert.equal(duplicateSummary.failures[0].observations[0].count, 2);

  // Malformed line (payload containing whitespace).
  const malformedSummary = summarizeRuns(
    simulateRuns(outputFrom(probes, {
      extra: [`R bad.id two tokens`, 'not a record'],
    }), probes),
    probes,
  );
  assertSummary(malformedSummary, { ok: false, malformed: 16, failures: 16 });
  assert.ok(malformedSummary.failures.every(f => f.kind === 'malformed'));

  // Unknown record.
  const unknownSummary = summarizeRuns(
    simulateRuns(outputFrom(probes, {
      extra: ['R unexpected.record 1'],
    }), probes),
    probes,
  );
  assertSummary(unknownSummary, { ok: false, unknown: 1, failures: 1 });
  assert.equal(unknownSummary.failures[0].id, 'unexpected.record');

  // A run error is a failure even if the other seven configurations pass.
  const runErrorRuns = simulateRuns(outputFrom(probes), probes);
  runErrorRuns[0] = { target: 'wasm', mode: 'debug', error: 'build failed' };
  const runErrorSummary = summarizeRuns(runErrorRuns, probes);
  assertSummary(runErrorSummary, { ok: false, failures: 1 });
  assert.equal(runErrorSummary.failures[0].kind, 'run_error');
  assert.equal(runErrorSummary.configs.failed, 1);
  assert.equal(runErrorSummary.checks, probes.length * 8);

  // Empty output/empty runs are not accepted.
  const emptySummary = summarizeRuns([], probes);
  assert.equal(emptySummary.ok, false);
  assert.equal(emptySummary.checks, 0);

  return {
    cases: [
      'reference-f64-format-node-crosscheck',
      'reference-f32-shortest-roundtrip',
      'reference-parse-rounding-boundaries',
      'reference-float-literal-staging',
      'baseline-eight-configs',
      'literal-staged-alternative-not-failure',
      'literal-outside-alternatives-failure',
      'common-numeric-error',
      'format-error',
      'parse-error',
      'unicode-text-error',
      'missing-record',
      'duplicate-record',
      'malformed-line',
      'unknown-record',
      'run-error',
      'empty-run-rejected',
    ],
  };
}

export function runSelfTests() {
  checkReference();
  const result = checkJudgeNegatives();
  return {
    ok: true,
    cases: result.cases,
    probes: buildProbes(1).length,
  };
}
