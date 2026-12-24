// Negative-case self-tests for the probe judge and the independent Float model.
import assert from 'node:assert/strict';
import { buildProbes, binary32Add, encodeUtf16 } from './reference.mjs';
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

function assertLoadedSummary(summary, expected) {
  assert.equal(summary.ok, expected.ok);
  assert.equal(summary.numericMismatch.length, expected.numeric ?? 0);
  assert.equal(summary.textMismatch.length, expected.text ?? 0);
  assert.equal(summary.missing.length, expected.missing ?? 0);
  assert.equal(summary.duplicate.length, expected.duplicate ?? 0);
  assert.equal(summary.malformed.length, expected.malformed ?? 0);
  assert.equal(summary.unknown.length, expected.unknown ?? 0);
}

export function runSelfTests() {
  const probes = buildProbes();
  const byId = new Map(probes.map(probe => [probe.id, probe]));
  assert.ok(probes.length > 0);
  assert.equal(byId.size, probes.length, 'probe ids must be unique');

  // Exact reference checks from docs/compiler-semantic-testing.md.
  assert.equal(binary32Add(0x3f800000, 0x33800000 - 1), 0x3f800000);
  assert.equal(binary32Add(0x3f800000, 0x33800000), 0x3f800000);
  assert.equal(binary32Add(0x3f800000, 0x33800000 + 1), 0x3f800001);
  assert.equal(binary32Add(0x3f800001, 0x33800000 - 1), 0x3f800001);
  assert.equal(binary32Add(0x3f800001, 0x33800000), 0x3f800002);
  assert.equal(binary32Add(0x3f800001, 0x33800000 + 1), 0x3f800002);
  assert.equal(byId.get('float.add.127.0.0.0.0')?.expected, '3f800000');

  // Baseline: all eight configurations match the independent expectations.
  const baselineOutput = outputFrom(probes);
  const baselineRuns = simulateRuns(baselineOutput, probes);
  assert.equal(baselineRuns.length, 8);
  const baselineSummary = summarizeRuns(baselineRuns, probes);
  assert.equal(baselineSummary.ok, true);
  assert.equal(baselineSummary.configs.passed, 8);
  assertLoadedSummary(baselineSummary, { ok: true });

  // All backends agree on the same wrong Float bit pattern: still a failure.
  const numericId = 'float.add.127.0.0.0.0';
  const numericOutput = outputFrom(probes, {
    override: new Map([[numericId, '3f800001']]),
  });
  const numericRuns = simulateRuns(numericOutput, probes);
  const numericSummary = summarizeRuns(numericRuns, probes);
  assertLoadedSummary(numericSummary, {
    ok: false,
    numeric: 1,
  });
  assert.equal(numericSummary.numericMismatch[0].id, numericId);
  assert.equal(numericSummary.numericMismatch[0].configs.length, 8);
  assert.equal(numericSummary.numericMismatch[0].observations[0].observed, '3f800001');

  // Text-only error: change a separator in an interpolated result on all backends.
  const textId = 'str.interp.content';
  assert.equal(byId.get(textId)?.expected, encodeUtf16('1|2|3'));
  const textOutput = outputFrom(probes, {
    override: new Map([[textId, encodeUtf16('1~2|3')]]),
  });
  const textRuns = simulateRuns(textOutput, probes);
  const textSummary = summarizeRuns(textRuns, probes);
  assertLoadedSummary(textSummary, {
    ok: false,
    text: 1,
  });
  assert.equal(textSummary.textMismatch[0].id, textId);
  assert.equal(textSummary.textMismatch[0].configs.length, 8);

  // Missing line is a record-integrity failure, not a value mismatch.
  const missingId = 'str.unicode.newline';
  const missingOutput = outputFrom(probes, {
    omit: new Set([missingId]),
  });
  const missingRuns = simulateRuns(missingOutput, probes);
  const missingSummary = summarizeRuns(missingRuns, probes);
  assertLoadedSummary(missingSummary, {
    ok: false,
    missing: 1,
  });
  assert.equal(missingSummary.missing[0].id, missingId);
  assert.equal(missingSummary.missing[0].configs.length, 8);

  // Duplicate line is also a record-integrity failure on its own.
  const duplicateId = 'nan.dcmp.nan_one.lt.direct';
  const duplicateLine = `R ${duplicateId} ${byId.get(duplicateId).expected}`;
  const duplicateOutput = outputFrom(probes, {
    extra: [duplicateLine],
  });
  const duplicateRuns = simulateRuns(duplicateOutput, probes);
  const duplicateSummary = summarizeRuns(duplicateRuns, probes);
  assertLoadedSummary(duplicateSummary, {
    ok: false,
    duplicate: 1,
  });
  assert.equal(duplicateSummary.duplicate[0].id, duplicateId);
  assert.equal(duplicateSummary.duplicate[0].configs.length, 8);
  assert.equal(duplicateSummary.duplicate[0].observations[0].count, 2);

  // Malformed and unknown lines are reported separately.
  const malformedOutput = outputFrom(probes, {
    extra: ['R broken'],
  });
  const malformedSummary = summarizeRuns(
    simulateRuns(malformedOutput, probes),
    probes,
  );
  assertLoadedSummary(malformedSummary, {
    ok: false,
    malformed: 8,
  });
  assert.equal(malformedSummary.malformed[0].line, 'R broken');

  const unknownOutput = outputFrom(probes, {
    extra: ['R unexpected.record 1'],
  });
  const unknownSummary = summarizeRuns(
    simulateRuns(unknownOutput, probes),
    probes,
  );
  assertLoadedSummary(unknownSummary, {
    ok: false,
    unknown: 1,
  });
  assert.equal(unknownSummary.unknown[0].id, 'unexpected.record');
  assert.equal(unknownSummary.unknown[0].configs.length, 8);

  return {
    ok: true,
    probes: probes.length,
    cases: [
      'exact-float-model',
      'baseline-all-configs',
      'common-numeric-error',
      'common-text-error',
      'missing-record',
      'duplicate-record',
      'malformed-line',
      'unknown-record',
    ],
  };
}
