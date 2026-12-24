// Node test entry so `node --test` runs the existing negative suite and the
// representative context-wrapper checks without invoking MoonBit.

import test from 'node:test';
import assert from 'node:assert/strict';
import { isWellDefinedAst } from './ast.mjs';
import {
  CONTEXT_KINDS,
  transformInput,
} from './contexts.mjs';
import { buildProgram } from './emit.mjs';
import {
  checkGenerationLimits,
  GENERATION_LIMITS,
  generateCases,
} from './generator.mjs';
import { canonicalValue, evaluateExpr } from './interpreter.mjs';
import { runSelfTests } from './self_test.mjs';

test('expr negative cases: generation, interpreter, simulated reduction and history', async () => {
  const report = await runSelfTests();
  assert.equal(report.ok, true);
  assert.ok(report.checks >= 150, `expected full negative suite, got ${report.checks} checks`);
  assert.deepEqual(report.failures, []);
  assert.ok(report.selfTest.cases.includes('simulated-fault-reduction-replay'));
  assert.ok(report.selfTest.cases.includes('end-to-end-simulated-failure-history'));
});

test('expr context rows: representative IDs, transformations and protocol', () => {
  const generated = generateCases({ seed: 1214, count: 8, depth: 2 });
  const contextCases = 3;
  const built = buildProgram(generated.cases, { contextCases });
  const expectedTotal = generated.cases.length * 3 + contextCases * CONTEXT_KINDS.length;
  assert.equal(built.expectedRows.length, expectedTotal);

  for (let caseIndex = 0; caseIndex < generated.cases.length; caseIndex++) {
    const item = generated.cases[caseIndex];
    const contexts = built.expectedRows.filter(row =>
      String(row.caseId) === String(item.id) && CONTEXT_KINDS.includes(row.rowKind));
    if (caseIndex < contextCases) {
      assert.equal(contexts.length, CONTEXT_KINDS.length);
      for (const kind of CONTEXT_KINDS) {
        const row = contexts.find(candidate => candidate.rowKind === kind);
        assert.ok(row, `missing context row ${item.id}.${kind}.0`);
        assert.equal(row.id, `${item.id}.${kind}.0`);
        assert.equal(row.inputIndex, 0);
        const transformed = transformInput(kind, item.inputs[0]);
        assert.equal(row.payload,
          canonicalValue(item.type, evaluateExpr(item.ast, {}, transformed)));
        assert.ok(built.source.includes(`println("X ${item.id} ${kind} 0 `),
          `missing emitted ID for ${item.id}.${kind}.0`);
      }
    } else {
      assert.equal(contexts.length, 0, `non-representative case ${item.id} bloated`);
    }
  }
  for (const helper of ['ctx_array', 'ctx_capture', 'ctx_generic', 'ctx_loop']) {
    assert.ok(built.source.includes(`fn ${helper}(`), `missing helper ${helper}`);
  }
});

test('reported seeds: generation, evaluation and shrink domains stay defined', () => {
  for (const seed of [3084500607, 3000612512]) {
    const generated = generateCases({ seed, count: 100, depth: 4 });
    const built = buildProgram(generated.cases);
    assert.equal(built.expectedRows.length, 100 * 3 + 4 * 4);
    for (const item of generated.cases) {
      assert.equal(isWellDefinedAst(item.ast), true, `seed ${seed} case ${item.id}`);
      assert.equal(isWellDefinedAst(item.constAst), true);
      for (const input of item.inputs) {
        assert.notEqual(canonicalValue(item.type, evaluateExpr(item.ast, {}, input)), undefined);
      }
      for (const kind of CONTEXT_KINDS) {
        const transformed = transformInput(kind, item.inputs[0]);
        assert.notEqual(canonicalValue(item.type,
          evaluateExpr(item.ast, {}, transformed)), undefined);
      }
    }
  }
});

test('expr limits: extreme count and depth are rejected before work', async () => {
  assert.equal(checkGenerationLimits({ count: 64, depth: 4 }).ok, true);
  const countLimit = checkGenerationLimits({
    count: GENERATION_LIMITS.count + 1,
    depth: 3,
  });
  assert.equal(countLimit.ok, false);
  assert.equal(countLimit.field, 'count');
  const depthLimit = checkGenerationLimits({
    count: 4,
    depth: GENERATION_LIMITS.depth + 1,
  });
  assert.equal(depthLimit.ok, false);
  assert.equal(depthLimit.field, 'depth');
  assert.throws(() => generateCases({ count: 100000, depth: 3 }));
  const { run } = await import('./index.mjs');
  const report = await run({ count: 100000, skipToolchain: true });
  assert.equal(report.ok, false);
  assert.equal(report.checks, 0);
  assert.equal(report.failures[0].kind, 'limit');
});
