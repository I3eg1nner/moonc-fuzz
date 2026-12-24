// Automated negative tests for the numeric probe judge and reference models.
// Run directly: node self_test.mjs

import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import {
  F32,
  F64,
  addBits,
  mulBits,
  sqrtBits,
  fmodBits,
  ieeeRemainderBits,
  fmaBits,
  f64ToF32,
  f32ToF64,
  intToFloatBits,
  floatToIntBits,
  roundBits,
  bitsFromNumber,
  isNaNBits,
} from './builtin_ref.mjs';
import { buildCases } from './cases.mjs';
import { judgeRun, summarizeRuns } from './judge.mjs';
import {
  verifySha256Buffer,
  SOFTFLOAT_SHA256,
  SOFTFLOAT_SOURCES,
  SOFTFLOAT_GITHUB_SHA256,
} from './softfloat.mjs';

const TARGETS = ['wasm', 'wasm-gc', 'js', 'native'];
const MODES = ['debug', 'release'];

function expectedPayload(check) {
  if (check.expectedKind === 'int') return check.expectedInt;
  return BigInt(check.expectedBits).toString(16);
}

function outputFrom(checks, options = {}) {
  const override = options.override ?? new Map();
  const omit = options.omit ?? new Set();
  const extra = options.extra ?? [];
  const lines = [];
  for (const check of checks) {
    if (omit.has(check.id)) continue;
    const payload = override.has(check.id)
      ? override.get(check.id)
      : expectedPayload(check);
    lines.push(`R ${check.id} ${payload}`);
  }
  lines.push(...extra);
  return `${lines.join('\n')}\n`;
}

function simulateRuns(output, checks) {
  return TARGETS.flatMap(target =>
    MODES.map(mode => ({
      target,
      mode,
      result: judgeRun(output, checks),
    })),
  );
}

function bitCheck(id, expectedBits, extras = {}) {
  return {
    id,
    group: 'binary',
    fmt: 'f32',
    op: 'add',
    args: [0n, 0n],
    expectedKind: isNaNBits(expectedBits, F32) ? 'nan' : 'bits',
    expectedBits,
    ...extras,
  };
}

export function runSelfTests() {
  const cases = [];
  const record = name => cases.push(name);

  // Exact BigInt model sanity vectors, including independently known values
  // from the repository's floating-point documentation and IEEE edge rules.
  assert.equal(addBits(0x3f800000, 0x33800000 - 1, F32), 0x3f800000n);
  assert.equal(addBits(0x3f800000, 0x33800000, F32), 0x3f800000n);
  assert.equal(addBits(0x3f800000, 0x33800000 + 1, F32), 0x3f800001n);
  assert.equal(addBits(0x3f800001, 0x33800000, F32), 0x3f800002n);
  assert.equal(addBits(0x3ff0000000000000n, 0x3ca0000000000000n, F64), 0x3ff0000000000000n);
  assert.equal(addBits(0x3ff0000000000001n, 0x3ca0000000000000n, F64), 0x3ff0000000000002n);
  assert.equal(sqrtBits(0n, F64), 0n);
  assert.equal(sqrtBits(0x8000000000000000n, F64), 0x8000000000000000n);
  assert.equal(sqrtBits(bitsFromNumber(4, F64), F64), bitsFromNumber(2, F64));
  assert.ok(isNaNBits(sqrtBits(bitsFromNumber(-1, F64), F64), F64));
  assert.equal(fmodBits(bitsFromNumber(5, F64), bitsFromNumber(3, F64), F64), bitsFromNumber(2, F64));
  assert.equal(ieeeRemainderBits(bitsFromNumber(5, F64), bitsFromNumber(3, F64), F64), bitsFromNumber(-1, F64));
  assert.equal(fmodBits(bitsFromNumber(-5, F64), bitsFromNumber(3, F64), F64), bitsFromNumber(-2, F64));
  assert.equal(ieeeRemainderBits(bitsFromNumber(-5, F64), bitsFromNumber(3, F64), F64), bitsFromNumber(1, F64));
  assert.equal(fmodBits(bitsFromNumber(5, F32), bitsFromNumber(3, F32), F32), bitsFromNumber(2, F32));
  assert.equal(ieeeRemainderBits(bitsFromNumber(5, F32), bitsFromNumber(3, F32), F32), bitsFromNumber(-1, F32));
  assert.equal(f32ToF64(0x7f800000n), 0x7ff0000000000000n);
  assert.equal(f64ToF32(0x3ff0000000000000n), 0x3f800000n);
  assert.equal(f64ToF32(0x43f0000000000000n), 0x5f800000n); // 2^64 is finite in binary32
  assert.equal(f64ToF32(0x47f0000000000000n), 0x7f800000n); // 2^128 overflows binary32
  assert.equal(intToFloatBits(18446744073709551615n, F64), 0x43f0000000000000n);
  assert.equal(intToFloatBits(18446744073709551615n, F32), 0x5f800000n);
  assert.equal(floatToIntBits(0x43e0000000000000n, F64, 64, true), 9223372036854775807n);
  assert.equal(floatToIntBits(0xc3e0000000000000n, F64, 64, true), -9223372036854775808n);
  assert.equal(floatToIntBits(0x7ff8000000000000n, F64, 32, true), 0n);
  assert.equal(roundBits(bitsFromNumber(-0.5, F64), F64), 0x8000000000000000n);
  assert.equal(roundBits(bitsFromNumber(-1.5, F64), F64), bitsFromNumber(-1, F64));
  // FMA witness: exact (1+2^-27)(1-2^-27)-1 = -2^-54, while separate mul
  // rounds the product to 1 and subtracts to +0.
  const aFma = bitsFromNumber(1 + 2 ** -27, F64);
  const bFma = bitsFromNumber(1 - 2 ** -27, F64);
  const cFma = bitsFromNumber(-1, F64);
  assert.equal(addBits(mulBits(aFma, bFma, F64), cFma, F64), 0n);
  assert.equal(fmaBits(aFma, bFma, cFma, F64), bitsFromNumber(-(2 ** -54), F64));
  record('exact-bigint-model-vectors');

  // Archive verification must reject tampered content and accept a known hash.
  assert.match(SOFTFLOAT_SHA256, /^[0-9a-f]{64}$/);
  assert.match(SOFTFLOAT_GITHUB_SHA256, /^[0-9a-f]{64}$/);
  assert.ok(SOFTFLOAT_SOURCES.length >= 2);
  for (const source of SOFTFLOAT_SOURCES) {
    assert.match(source.sha256, /^[0-9a-f]{64}$/);
    assert.match(source.url, /^https:\/\//);
  }
  assert.equal(
    verifySha256Buffer(Buffer.from('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.throws(
    () => verifySha256Buffer(Buffer.from('abc'), '0'.repeat(64)),
    /SHA-256 mismatch/,
  );
  record('softfloat-hash-verification-negative');

  // Generated case list is deterministic for one seed and changes with seed;
  // all IDs must be unique and every output array must be grounded in checks.
  const seeded1 = buildCases(1);
  const seeded1Again = buildCases(1);
  const seeded2 = buildCases(2);
  assert.equal(seeded1.moonSource, seeded1Again.moonSource);
  assert.notEqual(seeded1.moonSource, seeded2.moonSource);
  assert.ok(seeded1.checks.length > 1000);
  assert.equal(
    new Set(seeded1.checks.map(c => c.id)).size,
    seeded1.checks.length,
  );
  record('seeded-case-generation');

  // Baseline: a clean run over all eight configurations passes.
  const cleanCheck = bitCheck('synthetic.add', 0x3f800000n);
  const baseline = summarizeRuns(
    simulateRuns(outputFrom([cleanCheck]), [cleanCheck]),
    [cleanCheck],
  );
  assert.equal(baseline.ok, true);
  assert.equal(baseline.checks, 8);
  assert.equal(baseline.configs.passed, 8);
  record('baseline-all-configurations');

  // All backends agree on the same wrong value: still a hard failure.
  const wrong = bitCheck('synthetic.wrong', 0x3f800000n);
  const wrongNoise = bitCheck('synthetic.noise', 0x40000000n);
  const wrongSummary = summarizeRuns(
    simulateRuns(
      outputFrom([wrong, wrongNoise], {
        override: new Map([['synthetic.wrong', '3f800001']]),
      }),
      [wrong, wrongNoise],
    ),
    [wrong, wrongNoise],
  );
  assert.equal(wrongSummary.ok, false);
  assert.equal(wrongSummary.numericFailures.length, 1);
  assert.equal(wrongSummary.numericFailures[0].id, 'synthetic.wrong');
  assert.equal(wrongSummary.numericFailures[0].configs.length, 8);
  record('common-wrong-value-caught');

  // Missing, duplicate, malformed and unknown records are separate failures.
  const missingId = 'synthetic.missing';
  const missing = bitCheck(missingId, 0n);
  const missingSummary = summarizeRuns(
    simulateRuns(
      outputFrom([cleanCheck, missing], { omit: new Set([missingId]) }),
      [cleanCheck, missing],
    ),
    [cleanCheck, missing],
  );
  assert.equal(missingSummary.ok, false);
  assert.equal(missingSummary.missing.length, 1);
  assert.equal(missingSummary.missing[0].configs.length, 8);

  const duplicateSummary = summarizeRuns(
    simulateRuns(
      outputFrom([cleanCheck], { extra: ['R synthetic.add 3f800000'] }),
      [cleanCheck],
    ),
    [cleanCheck],
  );
  assert.equal(duplicateSummary.ok, false);
  assert.equal(duplicateSummary.duplicate.length, 1);

  const malformedSummary = summarizeRuns(
    simulateRuns(outputFrom([cleanCheck], { extra: ['R broken'] }), [cleanCheck]),
    [cleanCheck],
  );
  assert.equal(malformedSummary.ok, false);
  assert.equal(malformedSummary.malformed.length, 8);

  const unknownSummary = summarizeRuns(
    simulateRuns(
      outputFrom([cleanCheck], { extra: ['R unexpected.record 1'] }),
      [cleanCheck],
    ),
    [cleanCheck],
  );
  assert.equal(unknownSummary.ok, false);
  assert.equal(unknownSummary.unknown.length, 1);
  record('record-integrity-failures');

  // Integer conversion mismatch is numeric, not text formatting noise.
  const intCheck = {
    id: 'synthetic.int',
    group: 'convert',
    fmt: 'f64',
    op: 'float_to_int',
    args: [0n],
    expectedKind: 'int',
    expectedInt: '2147483647',
  };
  const intSummary = summarizeRuns(
    simulateRuns(
      outputFrom([intCheck], {
        override: new Map([['synthetic.int', '2147483648']]),
      }),
      [intCheck],
    ),
    [intCheck],
  );
  assert.equal(intSummary.ok, false);
  assert.equal(intSummary.numericFailures[0].category, 'numeric');
  record('conversion-error-caught');

  // NaN payload/sign changes are allowed by the language/IEEE contract.
  const nanCheck = {
    id: 'synthetic.nan',
    group: 'binary',
    fmt: 'f32',
    op: 'add',
    args: [0n, 0n],
    expectedKind: 'nan',
    expectedBits: 0x7fc00000n,
  };
  const nanSummary = summarizeRuns(
    simulateRuns(
      outputFrom([nanCheck], {
        override: new Map([['synthetic.nan', 'ffc00001']]),
      }),
      [nanCheck],
    ),
    [nanCheck],
  );
  assert.equal(nanSummary.ok, true);
  assert.equal(nanSummary.observations.nanPayloadVariations, 8);
  record('nan-payload-allowance-no-false-positive');

  // Math tolerance: 3 ULP passes, 5 ULP fails with measured distance.
  const mathCheck = {
    id: 'synthetic.math',
    group: 'math',
    fmt: 'f64',
    op: 'sin',
    args: [0n],
    expectedKind: 'tolerance',
    expectedBits: 0x3ff0000000000000n,
    maxUlp: 4,
  };
  const within = summarizeRuns(
    simulateRuns(
      outputFrom([mathCheck], {
        override: new Map([['synthetic.math', (0x3ff0000000000000n + 3n).toString(16)]]),
      }),
      [mathCheck],
    ),
    [mathCheck],
  );
  assert.equal(within.ok, true);
  const outside = summarizeRuns(
    simulateRuns(
      outputFrom([mathCheck], {
        override: new Map([['synthetic.math', (0x3ff0000000000000n + 5n).toString(16)]]),
      }),
      [mathCheck],
    ),
    [mathCheck],
  );
  assert.equal(outside.ok, false);
  assert.equal(outside.numericFailures[0].category, 'math_tolerance');
  assert.equal(
    outside.numericFailures[0].observations[0].ulpDistance,
    '5',
  );
  record('math-tolerance-boundary');

  // Remainder semantics: fmod expected, IEEE remainder observed is a hard
  // error with both values preserved in evidence.
  const remCheck = bitCheck('synthetic.remainder', bitsFromNumber(2, F32), {
    op: 'mod',
    semantics: 'fmod-truncated-quotient',
    ieeeRemainderBits: bitsFromNumber(-1, F32),
    ieeeRemainderKind: 'bits',
  });
  const remSummary = summarizeRuns(
    simulateRuns(
      outputFrom([remCheck], {
        override: new Map([
          ['synthetic.remainder', bitsFromNumber(-1, F32).toString(16)],
        ]),
      }),
      [remCheck],
    ),
    [remCheck],
  );
  assert.equal(remSummary.ok, false);
  assert.equal(remSummary.numericFailures[0].category, 'remainder_semantics');
  assert.equal(remSummary.numericFailures[0].classification, 'hard_error');
  record('remainder-semantics-distinction');

  // Fusion-only result is recorded as contract ambiguity, not a hard defect;
  // a value that matches neither reference is still a hard failure.
  const fusedExpected = bitsFromNumber(0, F64);
  const fusedAlt = bitsFromNumber(-(2 ** -54), F64);
  const fusedCheck = bitCheck('synthetic.fused', fusedExpected, {
    fmt: 'f64',
    alternateFusedBits: fusedAlt,
    alternateFusedKind: 'bits',
    fusedDiffers: true,
  });
  const fusedAmbiguity = summarizeRuns(
    simulateRuns(
      outputFrom([fusedCheck], {
        override: new Map([['synthetic.fused', fusedAlt.toString(16)]]),
      }),
      [fusedCheck],
    ),
    [fusedCheck],
  );
  assert.equal(fusedAmbiguity.ok, true);
  assert.equal(fusedAmbiguity.ambiguities.length, 1);
  assert.equal(fusedAmbiguity.ambiguities[0].classification, 'contract_ambiguity');
  const fusedBad = summarizeRuns(
    simulateRuns(
      outputFrom([fusedCheck], {
        override: new Map([['synthetic.fused', (fusedAlt + 1n).toString(16)]]),
      }),
      [fusedCheck],
    ),
    [fusedCheck],
  );
  assert.equal(fusedBad.ok, false);
  record('fused-rounding-ambiguity-vs-hard-error');

  // A reference disagreement blocks compiler attribution and fails closed.
  const disputed = bitCheck('synthetic.disputed', 0x3f800000n, {
    referenceDisagreement: {
      kind: 'softfloat-vs-builtin',
      expectedBuiltin: '3f800000',
      softfloat: '3f800001',
    },
  });
  const disputedSummary = summarizeRuns(
    simulateRuns(outputFrom([disputed]), [disputed]),
    [disputed],
  );
  assert.equal(disputedSummary.ok, false);
  assert.equal(disputedSummary.referenceDisagreements.length, 1);
  assert.equal(disputedSummary.referenceDisagreements[0].category, 'reference_disagreement');
  record('reference-disagreement-fail-closed');

  return {
    ok: true,
    cases,
    checks: cases.length,
  };
}

const isCli = process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  try {
    const result = runSelfTests();
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  }
}
