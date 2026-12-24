import { readFileSync } from 'node:fs';
import { summarize } from './report.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, inputs, originalInputs, reference } from './reference.mjs';
import { intervalReference } from './interval.mjs';

test('binary32 exact values, both tie directions and exponent carry', () => {
  assert.equal(reference(0n).single, 0n);
  assert.equal(reference(1n).single, 0x3F800000n);
  assert.equal(reference(16777217n).single, 0x4B800000n);
  assert.equal(reference(16777219n).single, 0x4B800002n);
  assert.equal(reference(33554431n).single, 0x4C000000n);
});

test('opposite double-rounding results with independently fixed bit patterns', () => {
  assert.deepEqual(reference(9007199791611905n), {
    single: 0x5A000001n, wide: 0x4340000010000000n, staged: 0x5A000000n,
  });
  assert.deepEqual(reference(9007200865353727n), {
    single: 0x5A000001n, wide: 0x4340000030000000n, staged: 0x5A000002n,
  });
  assert.deepEqual(reference(9223372586610589697n), {
    single: 0x5F000001n, wide: 0x43E0000010000000n, staged: 0x5F000000n,
  });
  assert.deepEqual(reference(9223373686122217471n), {
    single: 0x5F000001n, wide: 0x43E0000030000000n, staged: 0x5F000002n,
  });
});

test('reject missing, duplicated and malformed observations and each incorrect conversion', () => {
  const rows = inputs.map(n => {
    const r = reference(n);
    return [n, r.single, r.single, r.wide, r.staged].join(' ');
  });
  assert.ok(check(rows.join('\n')).every(row => !row.failures.length));
  assert.throws(() => check(rows.slice(1).join('\n')), /incomplete/);
  assert.throws(() => check([rows[1], ...rows.slice(1)].join('\n')), /wrong input/);
  assert.throws(() => check(['bad', ...rows.slice(1)].join('\n')), /malformed/);
  for (const column of [1, 2, 3, 4]) {
    const fields = rows[0].split(' ');
    fields[column] = '0';
    assert.equal(check([fields.join(' '), ...rows.slice(1)].join('\n'))[0].failures.length, 1);
  }
});

test('independent midpoint interval check for original integer fixtures', () => {
  // In these two binades the distance between neighbours is constant.
  for (const n of originalInputs) {
    const small = n < (1n << 53n);
    const base = small ? 1n << 24n : 1n << 53n;
    const spacing = small ? 2n : 1n << 30n;
    const first = small ? 0x4B800000n : 0x5A000000n;
    const bits = reference(n).single;
    const centre = base + (bits - first) * spacing;
    const distance = n > centre ? n - centre : centre - n;
    assert.ok(2n * distance < spacing ||
      (2n * distance === spacing && (bits & 1n) === 0n));
  }
});

test('UInt64 bounds and rounding carry to 2^64', () => {
  assert.throws(() => intervalReference(-1n), RangeError);
  assert.throws(() => intervalReference(1n << 64n), RangeError);
  assert.throws(() => intervalReference(1), TypeError);
  assert.deepEqual(intervalReference(0n), { single: 0n, wide: 0n, staged: 0n });
  assert.deepEqual(intervalReference((1n << 64n) - 1n), {
    single: 0x5F800000n, wide: 0x43F0000000000000n, staged: 0x5F800000n,
  });
});

test('both midpoint parities and their neighbours across UInt64 exponents', () => {
  for (const [field, fraction, bias] of [['single', 23n, 127n], ['wide', 52n, 1023n]]) {
    for (let e = fraction + 1n; e < 64n; e++) {
      const half = 1n << (e - fraction - 1n);
      for (const parity of [0n, 1n]) {
        const mid = (1n << e) + (2n * parity + 1n) * half;
        const lower = ((e + bias) << fraction) + parity;
        for (const [offset, up] of [[-1n, 0n], [0n, parity], [1n, 1n]]) {
          const n = mid + offset;
          const result = intervalReference(n);
          assert.equal(result[field], lower + up, String(n));
          assert.deepEqual(result, reference(n), String(n));
        }
      }
    }
  }
});

test('a disputed reference blocks attribution even for obviously incorrect outputs', () => {
  const text = inputs.map(n => [n, 0, 0, 0, 0].join(' ')).join('\n');
  for (const field of ['single', 'wide', 'staged']) {
    const rows = check(text, n => {
      const model = intervalReference(n);
      model[field] ^= 1n;
      return model;
    });
    for (const row of rows) {
      assert.deepEqual(row.referenceDisagreements, [field]);
      assert.deepEqual(row.failures, ['reference disagreement']);
      assert.notEqual(row.independent[field], row[field]);
      assert.equal(row.literalVerdict, 'reference_disagreement');
    }
  }
  const rows = check(text);
  assert.equal(rows.find(row => row.input === '0').literalVerdict, 'verified');
  assert.ok(rows
    .filter(row => row.input !== '0')
    .every(row => row.literalVerdict === 'value_mismatch'));
});

test('neither rounding interpretation alone settles the literal semantics', () => {
  for (const path of ['single', 'staged']) {
    const text = inputs.map(n => {
      const r = reference(n);
      return [n, r[path], r.single, r.wide, r.staged].join(' ');
    }).join('\n');
    const rows = check(text);
    assert.ok(rows.every(row => row.failures.length === 0));
    assert.equal(rows.filter(row => row.literalVerdict === 'verified').length, 47);
    assert.deepEqual(rows.filter(row => row.literalVerdict === 'spec_unclear').map(row => row.input),
      ['9007199791611905', '9007200865353727',
        '9223372586610589697', '9223373686122217471']);
  }
});

function simulatedRuns(rows) {
  return ['wasm', 'wasm-gc', 'js', 'native'].flatMap(target =>
    ['debug', 'release'].map(mode => ({
      target, mode, ok: rows.every(row => !row.failures.length), rows,
    })));
}

function observations(column = 0) {
  return inputs.map(n => {
    const { single, wide, staged } = reference(n);
    const row = [n, staged, single, wide, staged];
    // Flip a non-sign bit outside the two adjacent rounding choices.
    if (column) row[column] ^= 4n;
    return row.join(' ');
  }).join('\n');
}

test('the fixed matrix requires every target and mode exactly once', () => {
  const runs = simulatedRuns(check(observations()));
  assert.equal(inputs.length, 51);
  assert.equal(new Set(inputs).size, inputs.length);
  const report = summarize(runs);
  assert.ok(report.ok);
  assert.equal(report.cases.filter(c => c.verdict === 'verified').length, 47);
  assert.deepEqual(summarize([...runs].reverse()).cases, report.cases);
  for (const bad of [[], runs.slice(1), [...runs, runs[0]], [runs[1], ...runs.slice(1)],
    [{...runs[0], rows: runs[0].rows.slice(1)}, ...runs.slice(1)],
    [{...runs[0], rows: [...runs[0].rows].reverse()}, ...runs.slice(1)],
    [{target: 'wasm', mode: 'debug', ok: false, error: 'timeout'}, ...runs.slice(1)]]) {
    const result = summarize(bad);
    assert.equal(result.ok, false);
    assert.equal(result.cases.length, inputs.length);
    assert.ok(result.cases.every(c => c.verdict === 'inconclusive'));
  }
});

test('distinguish identical wrong values from isolated backend differences in all four fields', () => {
  const clean = simulatedRuns(check(observations()));
  for (const [i, field] of ['literal', 'converted', 'intermediate', 'narrowed'].entries()) {
    const damaged = simulatedRuns(check(observations(i + 1)));
    const same = summarize(damaged);
    assert.equal(same.ok, false);
    assert.ok(same.cases.every(c => c.verdict === 'value_mismatch'), field);
    for (let j = 0; j < clean.length; j++) {
      const mixed = clean.slice();
      mixed[j] = damaged[j];
      const result = summarize(mixed);
      assert.equal(result.ok, false);
      for (const c of result.cases) {
        assert.equal(c.verdict, 'backend_mismatch');
        assert.deepEqual(c.fields, [field]);
      }
    }
  }
});

test('a disputed reference takes priority over conflicting observations', () => {
  const runs = simulatedRuns(check(observations()));
  const disputed = check(observations(1), n => {
    const r = intervalReference(n);
    return { ...r, single: r.single ^ 1n };
  });
  runs[3] = { ...runs[3], ok: false, rows: disputed };
  const result = summarize(runs);
  assert.equal(result.ok, false);
  assert.deepEqual(result.literalDifferences, []);
  assert.ok(result.cases.every(c => c.verdict === 'reference_disagreement'));
});

test('every literal in the fixed source spells the same integer as its UInt64 operand', () => {
  const source = readFileSync(new URL('./observations/main.mbt', import.meta.url), 'utf8');
  const pairs = [...source.matchAll(/^\s*observe\((\d+)UL,\s*(\d+)\)/gm)];
  assert.deepEqual(pairs.map(([, operand]) => BigInt(operand)), inputs);
  for (const [, operand, literal] of pairs) assert.equal(operand, literal);
});

test('disagreement between allowed rounding paths remains visible in both legacy lists', () => {
  const runs = simulatedRuns(check(observations()));
  const direct = inputs.map(n => {
    const r = reference(n);
    return [n, r.single, r.single, r.wide, r.staged].join(' ');
  }).join('\n');
  runs[0] = { ...runs[0], rows: check(direct) };
  const result = summarize(runs);
  assert.equal(result.ok, false);
  assert.equal(result.inconsistentLiterals.length, 4);
  assert.deepEqual(result.literalDifferences, result.inconsistentLiterals);
  assert.deepEqual(result.cases.filter(c => c.verdict === 'backend_mismatch').map(c => c.input),
    result.inconsistentLiterals);
});
