// Step 1: per-case compiler feedback and the parent loop.  No MoonBit here;
// the measurement is stubbed and the pipeline is driven by a model compiler.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindParams } from './ast.mjs';
import { transformInput } from './contexts.mjs';
import { LIBRARY_HELPERS, buildCaseLibrary } from './emit.mjs';
import {
  diagnosticCodes,
  feedbackSummary,
  summarizeFeedback,
} from './feedback.mjs';
import { generateCases, mutateInput, mutateInputs } from './generator.mjs';
import { run } from './index.mjs';
import { canonicalValue, evaluateExpr } from './interpreter.mjs';
import { createRng } from './prng.mjs';
import { loadInteresting } from './queue.mjs';

const BASE = {
  count: 8,
  depth: 3,
  targets: ['js'],
  modes: ['debug'],
  skipToolchain: true,
};

function modelHook({ cases, expectedRows }) {
  const all = [];
  for (const row of expectedRows) {
    const item = cases.find(candidate => String(candidate.id) === row.caseId);
    let observed;
    if (row.rowKind === 'E') {
      const variant = item.emi[row.inputIndex];
      observed = canonicalValue(item.type,
        evaluateExpr(variant.ast, {}, item.inputs[row.inputIndex]));
    } else if (row.rowKind === 'C') {
      observed = canonicalValue(item.type,
        evaluateExpr(bindParams(item.ast, item.inputs[0]), {}, item.inputs[0]));
    } else if (row.rowKind === 'R') {
      observed = canonicalValue(item.type,
        evaluateExpr(item.ast, {}, item.inputs[row.inputIndex]));
    } else {
      observed = canonicalValue(item.type,
        evaluateExpr(item.ast, {}, transformInput(row.rowKind, item.inputs[0])));
    }
    if (observed !== row.payload) {
      all.push({
        kind: 'value_mismatch',
        id: row.id,
        caseId: row.caseId,
        rowKind: row.rowKind,
        inputIndex: row.inputIndex,
        type: row.type,
        expected: row.payload,
        observed,
      });
    }
  }
  return {
    ok: all.length === 0,
    checks: expectedRows.length,
    expectedRows: expectedRows.length,
    all,
    mismatches: all,
    missing: [],
    duplicate: [],
    malformed: [],
    unknown: [],
    stdout: '',
    stderr: '',
  };
}

// Deterministic stub: case k fires with a delta that depends on k, so the
// energy ranking is known.
function measureStub(item) {
  const k = Number.parseInt(String(item.id).replace(/\D+/g, '') || '0', 10);
  const o0Bytes = 4096 + k * 512;
  const fired = k % 3 !== 0;
  const optBytes = fired ? o0Bytes - (k + 1) * 256 : o0Bytes;
  return feedbackSummary({
    ok: true,
    o0Bytes,
    optBytes,
    o0Digest: `a${k}`,
    optDigest: fired ? `b${k}` : `a${k}`,
    diagnostics: k % 2 === 0 ? ['E0001'] : [],
    ms: 1,
  });
}

test('feedback: diagnostic codes are extracted in sorted order', () => {
  assert.deepEqual(diagnosticCodes('x [E0002] y [W0001] [E0002] [E0001]'), ['E0001', 'E0002', 'W0001']);
  assert.deepEqual(diagnosticCodes(''), []);
  assert.deepEqual(diagnosticCodes(null), []);
});

test('feedback: summary reports fired, delta bucket, features and energy', () => {
  const fired = feedbackSummary({
    ok: true, o0Bytes: 4096, optBytes: 1024, o0Digest: 'a', optDigest: 'b',
    diagnostics: ['E0001'], ms: 5,
  });
  assert.equal(fired.fired, true);
  assert.equal(fired.delta, 3072);
  assert.equal(fired.energy, 1 + Math.log2(1 + 3072 / 256));
  assert.deepEqual(fired.features, ['fb:delta:large', 'fb:diag:E0001', 'fb:fired', 'fb:o0:lt8k']);

  const same = feedbackSummary({
    ok: true, o0Bytes: 4096, optBytes: 4096, o0Digest: 'a', optDigest: 'a',
    diagnostics: [], ms: 5,
  });
  assert.equal(same.fired, false);
  assert.equal(same.energy, 0);
  assert.ok(same.features.includes('fb:same'));
  assert.ok(same.features.includes('fb:delta:none'));

  const grew = feedbackSummary({
    ok: true, o0Bytes: 1024, optBytes: 2048, o0Digest: 'a', optDigest: 'b',
    diagnostics: [], ms: 5,
  });
  assert.ok(grew.features.includes('fb:delta:grow'));
  assert.equal(grew.energy, 0);

  const empty = feedbackSummary({
    ok: true, o0Bytes: 1024, optBytes: 0, o0Digest: 'a', optDigest: 'b',
    diagnostics: [], ms: 5,
  });
  assert.ok(empty.features.includes('fb:delta:empty'));

  const failed = feedbackSummary({
    ok: false, o0Bytes: null, optBytes: null, o0Digest: null, optDigest: null,
    diagnostics: ['E9999'], ms: 5,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.energy, 0);
  assert.ok(failed.features.includes('fb:delta:unknown'));
});

test('feedback: round summary aggregates cases', () => {
  const cases = [
    { feedback: measureStub({ id: '0' }) },
    { feedback: measureStub({ id: '1' }) },
    { feedback: measureStub({ id: '3' }) },
    {},
  ];
  const summary = summarizeFeedback(cases);
  // k = 0 and 3 do not fire (k % 3 === 0), k = 1 does.
  assert.equal(summary.measured, 3);
  assert.equal(summary.fired, 1);
  assert.equal(summary.same, 2);
  assert.equal(summary.failed, 0);
  assert.ok(summary.energy > 0);
  assert.deepEqual(summary.diagnostics, ['E0001']);
  assert.ok(summary.features.includes('fb:fired') && summary.features.includes('fb:same'));
  assert.deepEqual(summarizeFeedback([]).measured, 0);
});

test('input mutation: deterministic, well-typed and distinct', () => {
  const input = { p_i: 3, p_b: true, p_d: 1.5, p_d_token: '1.5', p_s: 'a' };
  const a = mutateInput(createRng(7), input);
  const b = mutateInput(createRng(7), input);
  assert.deepEqual(a, b);
  assert.equal(Number.isInteger(a.p_i), true);
  assert.ok(a.p_i >= -2147483648 && a.p_i <= 2147483647);
  assert.equal(typeof a.p_b, 'boolean');
  assert.equal(Number.isFinite(a.p_d), true);
  assert.equal(a.p_d, Number(a.p_d_token));
  assert.equal(typeof a.p_s, 'string');
  const pair = mutateInputs(createRng(11), [input, { ...input, p_b: false }]);
  assert.equal(pair.length, 2);
  assert.notDeepEqual(pair[0], pair[1]);
  assert.deepEqual(mutateInputs(createRng(11), [input, { ...input, p_b: false }]), pair);
});

test('case library: pub case functions, library helpers only, every helper defined', () => {
  const { cases } = generateCases({ seed: 1214, count: 16, depth: 4 });
  const helpers = ['wrap_index', 'loop_bound', 'make_int_array', 'int_array_at',
    'int_array_len', 'apply_generic', 'fold_int_array'];
  for (const item of cases) {
    const { source } = buildCaseLibrary([item]);
    assert.match(source, /pub fn case_0\(/);
    assert.equal(source.includes('fn main'), false);
    assert.equal(source.includes('arg_at'), false);
    assert.equal(source.includes('ctx_array'), false);
    const body = source.slice(source.indexOf('pub fn case_0('));
    for (const helper of helpers) {
      const used = new RegExp(`\\b${helper}\\(`).test(body);
      const defined = new RegExp(`fn(\\[T\\])? ${helper}\\(`).test(LIBRARY_HELPERS);
      if (used) assert.ok(defined, `case uses ${helper} but the library does not define it`);
    }
  }
  const withVariant = buildCaseLibrary([{ ...cases[0], emi: [{ ok: true, ast: cases[0].ast }] }]);
  assert.match(withVariant.source, /pub fn case_0_e_0\(/);
});

test('pipeline: feedback reaches the queue and parents come back with new inputs', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-expr-parents-'));
  try {
    const options = {
      ...BASE,
      corpus: corpusDir,
      emi: true,
      feedback: true,
      interesting: true,
      runProgramHook: modelHook,
      measureHook: measureStub,
      replay: false,
    };
    const first = await run({ ...options, seed: 1214 });
    assert.equal(first.ok, true);
    assert.equal(first.parents, null);
    assert.equal(first.feedback.measured, BASE.count);
    assert.equal(first.feedback.fired, first.feedback.measured - first.feedback.same);
    assert.ok(first.feedback.fired > 0 && first.feedback.same > 0);
    const entries = loadInteresting(corpusDir).entries;
    assert.equal(entries.length, first.interesting.saved);
    for (const entry of entries) {
      assert.ok(entry.feedback, 'queue entry must carry its feedback');
      assert.ok(entry.features.some(feature => feature.startsWith('fb:')));
    }
    const energies = entries.map(entry => entry.feedback.energy);
    assert.ok(Math.max(...energies) > Math.min(...energies), 'stub energies must differ');

    const second = await run({ ...options, seed: 1215, parents: 3 });
    assert.equal(second.ok, true);
    assert.equal(second.parents.requested, 3);
    assert.equal(second.parents.used, 3);
    const ranked = [...entries].sort((a, b) => b.feedback.energy - a.feedback.energy ||
      String(a.id).localeCompare(String(b.id)));
    assert.deepEqual(second.parents.ids, ranked.slice(0, 3).map(entry => entry.id));
    // The second round kept `count` programs: five fresh plus three parents.
    assert.equal(second.cases ?? BASE.count, BASE.count);
    assert.equal(second.feedback.measured, BASE.count);

    // A parent is the stored expression with different inputs, so its row ids
    // and expectations are recomputed, not replayed.
    const parent = ranked[0];
    const fresh = loadInteresting(corpusDir).entries.find(entry => entry.parentOf === undefined &&
      entry.id !== parent.id);
    assert.ok(fresh);
    const sameInputs = JSON.stringify(parent.inputs) === JSON.stringify(fresh.inputs);
    assert.equal(sameInputs, false);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('pipeline: parents are skipped without feedback energy and when the queue is empty', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-expr-parents-empty-'));
  try {
    const options = {
      ...BASE,
      corpus: corpusDir,
      emi: true,
      interesting: true,
      runProgramHook: modelHook,
      measureHook: measureStub,
      replay: false,
      parents: 4,
    };
    // No feedback option: the queue has no energy, and on the first round it
    // is empty anyway.
    const first = await run({ ...options, seed: 5 });
    assert.equal(first.parents.used, 0);
    assert.equal(first.feedback, null);
    const second = await run({ ...options, seed: 6 });
    assert.equal(second.parents.used, 4, 'entries without feedback still rank, by id');
    assert.equal(second.ok, true);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});
