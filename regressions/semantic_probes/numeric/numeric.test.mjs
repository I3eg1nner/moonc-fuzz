// CI entry point: node --test regressions/semantic_probes/numeric/numeric.test.mjs
// Covers the existing judge/reference self-tests and conversion regressions
// without network access or invoking the MoonBit toolchain.

import test from 'node:test';
import assert from 'node:assert/strict';

import { runSelfTests } from './self_test.mjs';
import { buildCases } from './cases.mjs';
import { computeReferences } from './references.mjs';
import { judgeRun } from './judge.mjs';
import {
  F32,
  F64,
  intToFloatBits,
} from './builtin_ref.mjs';
import { getDefaultCacheDir } from './softfloat.mjs';

function expectedPayload(check) {
  if (check.expectedKind === 'int') return check.expectedInt;
  return BigInt(check.expectedBits).toString(16);
}

function outputFrom(checks, overrides = new Map()) {
  return checks
    .map(check => {
      const payload = overrides.has(check.id)
        ? overrides.get(check.id)
        : expectedPayload(check);
      return `R ${check.id} ${payload}`;
    })
    .join('\n') + '\n';
}

test('existing numeric self_test negative suite still passes offline', () => {
  const result = runSelfTests();
  assert.equal(result.ok, true);
  assert.equal(result.cases.length, 12);
  assert.ok(result.cases.includes('remainder-semantics-distinction'));
  assert.ok(result.cases.includes('reference-disagreement-fail-closed'));
});

test('default SoftFloat cache is user-private, never shared /tmp', () => {
  const xdg = getDefaultCacheDir(
    { XDG_CACHE_HOME: '/home/tester/private-cache' },
    '/home/tester',
  );
  assert.equal(
    xdg,
    '/home/tester/private-cache/mbtfuzz-semantic-numeric/softfloat-3e',
  );
  const home = getDefaultCacheDir({}, '/home/tester');
  assert.equal(
    home,
    '/home/tester/.cache/mbtfuzz-semantic-numeric/softfloat-3e',
  );
  assert.ok(!home.startsWith('/tmp'));
  const relativeXdg = getDefaultCacheDir(
    { XDG_CACHE_HOME: 'relative/path' },
    '/home/tester',
  );
  assert.equal(
    relativeXdg,
    '/home/tester/.cache/mbtfuzz-semantic-numeric/softfloat-3e',
  );
});

test('conversion case bit widths, i64 ranges and generated literals are valid', () => {
  const { checks, moonSource } = buildCases(20261218);
  const ranges = {
    i32: [-(1n << 31n), (1n << 31n) - 1n, 32],
    u32: [0n, (1n << 32n) - 1n, 32],
    i64: [-(1n << 63n), (1n << 63n) - 1n, 64],
    u64: [0n, (1n << 64n) - 1n, 64],
  };
  const conversions = checks.filter(check => check.group === 'convert');
  assert.ok(conversions.length > 0);

  for (const check of conversions) {
    if (check.op === 'int_to_float') {
      const sourceType = check.opName.split('_to_')[0];
      const [min, max, width] = ranges[sourceType];
      assert.ok(
        check.rawValue >= min && check.rawValue <= max,
        `${check.id}: raw value ${check.rawValue} outside ${sourceType} range`,
      );
      assert.equal(check.width, width, check.id);
      assert.equal(
        check.args[0],
        BigInt.asUintN(width, check.rawValue),
        `${check.id}: raw bit pattern must match ${sourceType} width`,
      );
      assert.equal(
        check.fmt,
        check.opName.endsWith('_f32') ? 'f32' : 'f64',
        check.id,
      );
    } else if (check.op === 'f32_to_f64') {
      assert.equal(check.fmt, 'f32', check.id);
      assert.ok(check.args[0] <= 0xffffffffn, `${check.id}: input exceeds f32`);
    } else if (check.op === 'f64_to_f32' || check.op === 'f32_roundtrip') {
      assert.equal(check.fmt, check.op === 'f64_to_f32' ? 'f64' : 'f32', check.id);
      if (check.op === 'f64_to_f32') {
        assert.ok(check.args[0] <= 0xffffffffffffffffn, `${check.id}: input exceeds f64`);
      } else {
        assert.ok(check.args[0] <= 0xffffffffn, `${check.id}: input exceeds f32`);
      }
    } else if (check.op === 'float_to_int') {
      assert.ok(
        ['i32', 'u32', 'i64', 'u64'].includes(check.opName),
        check.id,
      );
    }
  }

  // The old generator placed 9223372586610589697 (> Int64::MAX) in the i64
  // list; it must never reappear as a signed i64 conversion input.
  for (const check of conversions) {
    if (check.op === 'int_to_float' && check.opName.startsWith('i64_')) {
      assert.notEqual(check.rawValue, 9223372586610589697n, check.id);
      assert.ok(check.rawValue <= 9223372036854775807n, check.id);
      assert.ok(check.rawValue >= -9223372036854775808n, check.id);
    }
  }

  // Hex literals in generated MoonBit source must fit their declared width.
  for (const match of moonSource.matchAll(/0x([0-9a-fA-F]+)(U|UL)\b/g)) {
    const digits = match[1].length;
    if (match[2] === 'U') {
      assert.ok(digits <= 8, `32-bit literal too wide: ${match[0]}`);
    } else {
      assert.ok(digits <= 16, `64-bit literal too wide: ${match[0]}`);
    }
  }
  assert.ok(!moonSource.includes('0x3ff000000ffffffff'));
});

test('conversion reference output widths and judge output format stay correct', () => {
  const { checks } = buildCases(20261218);
  const conversions = checks.filter(check => check.group === 'convert');
  // Restrict to conversion checks: computeReferences makes no MPFR request and
  // never fetches or builds SoftFloat, so this stays offline and fast.
  const { references } = computeReferences(conversions, {
    softfloat: { available: false, provider: 'berkeley-softfloat-3e' },
    tempDir: '/tmp',
  });
  assert.equal(references.mpfr.requests, 0);
  assert.equal(references.softfloat.available, false);

  for (const check of conversions) {
    if (check.op === 'f32_to_f64') {
      assert.equal(check.outputFmt, 'f64', check.id);
      if (check.expectedKind === 'bits' || check.expectedKind === 'nan') {
        assert.ok(check.expectedBits <= 0xffffffffffffffffn, check.id);
      }
    } else if (check.op === 'f64_to_f32' || check.op === 'f32_roundtrip') {
      assert.equal(check.outputFmt, 'f32', check.id);
      if (check.expectedKind === 'bits' || check.expectedKind === 'nan') {
        assert.ok(check.expectedBits <= 0xffffffffn, check.id);
      }
    } else if (check.op === 'int_to_float') {
      assert.equal(check.outputFmt, check.fmt, check.id);
      if (check.expectedKind === 'bits' || check.expectedKind === 'nan') {
        if (check.fmt === 'f32') {
          assert.ok(check.expectedBits <= 0xffffffffn, check.id);
        } else {
          assert.ok(check.expectedBits <= 0xffffffffffffffffn, check.id);
        }
      }
    } else if (check.op === 'float_to_int') {
      assert.equal(check.expectedKind, 'int', check.id);
      assert.match(check.expectedInt, /^-?[0-9]+$/, check.id);
    }
  }

  const clean = judgeRun(outputFrom(conversions), conversions);
  assert.equal(clean.ok, true, JSON.stringify(clean.failures.slice(0, 3)));

  // NaN conversions must be judged in the *output* format: f32 sNaN -> f64
  // canonical NaN and f64 qNaN -> f32 NaN. Using the input width breaks these.
  const f32ToF64NaN = conversions.find(
    check => check.op === 'f32_to_f64' && check.args[0] === 0x7f800001n,
  );
  assert.ok(f32ToF64NaN);
  assert.equal(f32ToF64NaN.expectedKind, 'nan');
  assert.equal(f32ToF64NaN.outputFmt, 'f64');
  const nan64 = 0x7ff8000000000000n.toString(16);
  assert.equal(
    judgeRun(
      outputFrom([f32ToF64NaN], new Map([[f32ToF64NaN.id, nan64]])),
      [f32ToF64NaN],
    ).ok,
    true,
  );
  // Truncating the f64 output to its low 32 bits was the observed failure
  // mode when the input format was accidentally used for the output.
  const truncated = judgeRun(
    outputFrom([f32ToF64NaN], new Map([[f32ToF64NaN.id, '0']])),
    [f32ToF64NaN],
  );
  assert.equal(truncated.ok, false);
  assert.equal(truncated.failures[0].category, 'numeric');

  const f64ToF32NaN = conversions.find(
    check => check.op === 'f64_to_f32' && check.args[0] === 0x7ff8000000000000n,
  );
  assert.ok(f64ToF32NaN);
  assert.equal(f64ToF32NaN.expectedKind, 'nan');
  assert.equal(f64ToF32NaN.outputFmt, 'f32');
  assert.equal(
    judgeRun(
      outputFrom([f64ToF32NaN], new Map([[f64ToF32NaN.id, '7fc00000']])),
      [f64ToF32NaN],
    ).ok,
    true,
  );

  // Fixed i64 conversion vectors from the repository's double-rounding notes
  // (all within Int64 range) must keep matching direct and staged formats.
  assert.equal(intToFloatBits(9007199791611905n, F64), 0x4340000010000000n);
  assert.equal(intToFloatBits(9007200865353727n, F64), 0x4340000030000000n);
  assert.equal(intToFloatBits(9007199791611905n, F32), 0x5a000001n);
  assert.equal(intToFloatBits(9007200865353727n, F32), 0x5a000001n);
  assert.equal(intToFloatBits(9223372036854775807n, F64), 0x43e0000000000000n);
  assert.equal(intToFloatBits(9223372036854775807n, F32), 0x5f000000n);
  assert.equal(intToFloatBits(-9223372036854775808n, F64), 0xc3e0000000000000n);
  assert.equal(intToFloatBits(-9223372036854775808n, F32), 0xdf000000n);

  const i64F32 = conversions.find(
    check => check.op === 'int_to_float' &&
      check.opName === 'i64_to_f32' &&
      check.rawValue === 9007199791611905n,
  );
  const i64F64 = conversions.find(
    check => check.op === 'int_to_float' &&
      check.opName === 'i64_to_f64' &&
      check.rawValue === 9007199791611905n,
  );
  assert.ok(i64F32);
  assert.ok(i64F64);
  assert.equal(i64F32.expectedBits, 0x5a000001n);
  assert.equal(i64F64.expectedBits, 0x4340000010000000n);

  // Conversion payloads are bare lowercase hex; a 0x prefix is not accepted.
  const oneBits = conversions.find(check => check.expectedKind === 'bits');
  assert.ok(oneBits);
  const prefixed = judgeRun(
    outputFrom([oneBits], new Map([[oneBits.id, `0x${oneBits.expectedBits.toString(16)}`]])),
    [oneBits],
  );
  assert.equal(prefixed.ok, false);
  assert.equal(prefixed.failures[0].category, 'malformed_value');
});
