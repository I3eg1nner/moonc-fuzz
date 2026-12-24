import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { featuresOf } from './ast.mjs';
import { Prng } from './prng.mjs';
import { DEFAULT_COUNT, FEATURES, generateCases } from './generator.mjs';
import { buildProgram } from './emit.mjs';
import { canonical, evaluate } from './interpreter.mjs';
import { transformAst } from './transforms.mjs';
import { compareProgramOutput } from './runner.mjs';
import { run } from './index.mjs';

test('正例：固定种子重现、默认覆盖全部特性与视图/异步/动态分派', () => {
  const first = generateCases({ seed: 20261222, count: DEFAULT_COUNT, depth: 3 });
  const second = generateCases({ seed: 20261222, count: DEFAULT_COUNT, depth: 3 });
  assert.deepEqual(
    first.cases.map(item => [item.ast, item.transformed.ast, item.expected]),
    second.cases.map(item => [item.ast, item.transformed.ast, item.expected]),
  );
  assert.deepEqual(Object.keys(first.featureCounts).sort(), [...FEATURES].sort());
  const allNodes = new Set();
  for (const item of first.cases) {
    for (const name of featuresOf(item.ast)) allNodes.add(name);
  }
  for (const required of [
    'array_view_probe',
    'string_view_probe',
    'async_probe',
    'trait_dynamic_probe',
    'generic_probe',
    'error_probe',
    'mutable_probe',
  ]) {
    assert.ok(allNodes.has(required), `missing ${required}`);
  }
});

test('正例：受约束变换与独立预期一致，负例：注入差异必失败', () => {
  const generated = generateCases({ seed: 20261222, count: FEATURES.length, depth: 3 });
  const rng = new Prng(99);
  for (const item of generated.cases) {
    assert.equal(item.transformed.expected, item.expected);
    assert.equal(canonical(item.ast.type, evaluate(item.ast)), item.expected);
    assert.equal(
      canonical(item.transformed.ast.type, evaluate(item.transformed.ast)),
      item.transformed.expected,
    );
    const composed = transformAst(item.transformed.ast, rng);
    assert.equal(canonical(composed.ast.type, evaluate(composed.ast)), item.expected);
  }
  const built = buildProgram(generated.cases.slice(0, 6), { target: 'js' });
  const good = built.expectedRows
    .map(row => `T ${row.caseId} ${row.phase} ${row.expected}`)
    .join('\n') + '\n';
  const accepted = compareProgramOutput(good, built.expectedRows);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.verified, built.expectedRows.length);
  assert.equal(accepted.mismatched, 0);
  assert.equal(accepted.inconclusive, 0);
  const row = built.expectedRows.find(item => item.phase === 'xform');
  const bad = good.replace(
    `T ${row.caseId} ${row.phase} ${row.expected}`,
    `T ${row.caseId} ${row.phase} ${row.expected}0`,
  );
  const judged = compareProgramOutput(bad, built.expectedRows);
  assert.equal(judged.ok, false);
  assert.equal(judged.mismatches[0].kind, 'value_mismatch');
  assert.equal(judged.mismatches[0].phase, 'xform');
  assert.equal(judged.checks, built.expectedRows.length);
  assert.equal(judged.verified, built.expectedRows.length);
  assert.equal(judged.mismatched, 1);
  assert.equal(judged.inconclusive, 0);
});

test('负例：非法参数与缺失/重复/坏行均被判定失败', async () => {
  const invalid = await run({ skipToolchain: true, targets: ['nope'] });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.checks, 0);
  assert.equal(invalid.failures[0].kind, 'invalid_options');

  const generated = generateCases({ seed: 1, count: 3, depth: 1 });
  const built = buildProgram(generated.cases, { target: 'js' });
  const lines = built.expectedRows.map(row => `T ${row.caseId} ${row.phase} ${row.expected}`);
  const missing = compareProgramOutput(lines.slice(1).join('\n') + '\n', built.expectedRows);
  assert.equal(missing.ok, false);
  assert.equal(missing.missing.length, 1);
  assert.equal(missing.checks, built.expectedRows.length - 1);
  assert.equal(missing.verified, built.expectedRows.length - 1);
  assert.equal(missing.mismatched, 0);
  assert.equal(missing.inconclusive, 1);
  const duplicate = compareProgramOutput(lines.join('\n') + '\n' + lines[0] + '\n', built.expectedRows);
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.duplicate.length, 1);
  assert.equal(duplicate.checks, built.expectedRows.length - 1);
  assert.equal(duplicate.verified, built.expectedRows.length - 1);
  assert.equal(duplicate.mismatched, 0);
  assert.equal(duplicate.inconclusive, 1);
  const malformed = compareProgramOutput(lines.join('\n') + '\n***\n', built.expectedRows);
  assert.equal(malformed.ok, false);
  assert.equal(malformed.malformed.length, 1);
  assert.equal(malformed.checks, built.expectedRows.length);
  assert.equal(malformed.verified, built.expectedRows.length);
  assert.equal(malformed.mismatched, 0);
  assert.equal(malformed.inconclusive, 1);
  const unknown = compareProgramOutput(lines.join('\n') + '\nT 999 orig x\n', built.expectedRows);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.unknown.length, 1);
  assert.equal(unknown.checks, built.expectedRows.length);
  assert.equal(unknown.verified, built.expectedRows.length);
  assert.equal(unknown.mismatched, 0);
  assert.equal(unknown.inconclusive, 1);
});

test('正例/负例：统一 metrics 区分生成、编译、执行、已验证、值差异与无法判定', async () => {
  const corpus = mkdtempSync(join(tmpdir(), 'mbt-typed-metrics-'));
  try {
    const report = await run({
      targets: ['js'],
      modes: ['debug'],
      seed: 20261222,
      count: 4,
      depth: 1,
      corpus,
      skipToolchain: true,
      runProgramHook: async args => {
        const lines = args.expectedRows
          .map(row => `T ${row.caseId} ${row.phase} ${row.expected}`);
        const stdout = lines.join('\n') + '\n';
        return { ...compareProgramOutput(stdout, args.expectedRows), stdout, stderr: '' };
      },
    });
    assert.equal(report.ok, true);
    assert.equal(report.checks, report.expectedRows);
    assert.equal(report.metrics.generated, report.expectedRows);
    assert.equal(report.metrics.compiled, 1);
    assert.equal(report.metrics.executed, 1);
    assert.equal(report.metrics.verified, report.expectedRows);
    assert.equal(report.metrics.mismatched, 0);
    assert.equal(report.metrics.compile_failed, 0);
    assert.equal(report.metrics.inconclusive, 0);
    assert.equal(report.metrics.verifiedRows, report.checks);

    const mismatch = await run({
      targets: ['js'],
      modes: ['debug'],
      seed: 20261222,
      count: 4,
      depth: 1,
      corpus,
      skipToolchain: true,
      runProgramHook: async args => {
        const lines = args.expectedRows
          .map(row => `T ${row.caseId} ${row.phase} ${row.expected}`);
        lines[0] = `${lines[0]}0`;
        const stdout = lines.join('\n') + '\n';
        return { ...compareProgramOutput(stdout, args.expectedRows), stdout, stderr: '' };
      },
    });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.checks, mismatch.expectedRows);
    assert.equal(mismatch.metrics.verified, mismatch.expectedRows);
    assert.equal(mismatch.metrics.mismatched, 1);
    assert.equal(mismatch.metrics.inconclusive, 0);

    const compile = await run({
      targets: ['js'],
      modes: ['debug'],
      seed: 20261222,
      count: 4,
      depth: 1,
      corpus,
      skipToolchain: true,
      runProgramHook: async args => ({
        ok: false,
        checks: 0,
        executionError: {
          kind: 'execution',
          config: args.config,
          message: 'moon exited 1',
          stdout: '',
          stderr: 'Error: failed to compile probe.mbt',
        },
        all: [],
        stdout: '',
        stderr: 'Error: failed to compile probe.mbt',
      }),
    });
    assert.equal(compile.ok, false);
    assert.equal(compile.checks, 0);
    assert.equal(compile.metrics.generated, compile.expectedRows);
    assert.equal(compile.metrics.compiled, 0);
    assert.equal(compile.metrics.executed, 0);
    assert.equal(compile.metrics.verified, 0);
    assert.equal(compile.metrics.mismatched, 0);
    assert.equal(compile.metrics.compile_failed, 1);
    assert.equal(compile.metrics.inconclusive, 0);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});

test('正例：真实工具链 js/debug 全特性冒烟', { timeout: 180000 }, async t => {
  const probe = spawnSync('moon', ['version'], { encoding: 'utf8', timeout: 30000 });
  if (probe.error || probe.status !== 0) {
    t.skip('moon toolchain unavailable');
    return;
  }
  const corpus = mkdtempSync(join(tmpdir(), 'mbt-typed-test-'));
  try {
    const report = await run({
      targets: ['js'],
      modes: ['debug'],
      seed: 20261222,
      count: DEFAULT_COUNT,
      depth: 3,
      corpus,
    });
    assert.equal(report.ok, true, JSON.stringify(report.failures));
    assert.equal(report.checks, report.expectedRows);
    assert.deepEqual(report.missingFeatures, []);
    assert.equal(report.configs.passed, 1);
  } finally {
    rmSync(corpus, { recursive: true, force: true });
  }
});
