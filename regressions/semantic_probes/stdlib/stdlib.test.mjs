// node --test entry: fast positive/negative tests (no MoonBit required).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CATEGORIES,
  encodeUtf16Hex,
  encodeUtf8Hex,
  generateCases,
  reference,
} from './cases.mjs';
import { buildProgram } from './emit.mjs';
import { run } from './index.mjs';
import { classifyExecutionError, judgeOutput } from './runner.mjs';
import { runSelfTests } from './self_test.mjs';

test('种子确定生成覆盖十类并可重现', () => {
  const a = generateCases({ seed: 77, count: 2, depth: 3 });
  const b = generateCases({ seed: 77, count: 2, depth: 3 });
  const c = generateCases({ seed: 78, count: 2, depth: 3 });
  assert.equal(buildProgram(a.cases).source, buildProgram(b.cases).source);
  assert.notEqual(buildProgram(a.cases).source, buildProgram(c.cases).source);
  assert.equal(a.cases.length, CATEGORIES.length * 2);
  for (const category of CATEGORIES) {
    assert.equal(a.cases.filter(item => item.category === category).length, 2);
  }
});

test('独立参考断言正例与边界', () => {
  assert.equal(encodeUtf16Hex('A😀'), '3:0041d83dde00');
  assert.equal(encodeUtf8Hex('Aé中🙂'), '41c3a9e4b8adf09f9982');
  assert.equal(reference.encodeUtf8Hex('é'), 'c3a9');
  assert.equal(reference.doubleConversionsExpected(NaN), '0,0,0,0');
  assert.equal(reference.doubleConversionsExpected(-Infinity),
    '-2147483648,0,-9223372036854775808,0');
  assert.equal(reference.doubleBitsHex(1), '3ff0000000000000');
  assert.deepEqual(reference.splitAtString('ab😀cd', 3), ['ab', '😀cd']);
  assert.equal(reference.encStrSet(['b', 'a']), '[a,b]');
  assert.equal(reference.encJsonReference([1, 'A']),
    'a[n3ff0000000000000,s1:0041]');
});

test('输出协议判定正负例', () => {
  const expected = [
    { id: 'a.0', category: 'a', expected: 'x=1' },
    { id: 'a.1', category: 'a', expected: 'y=2' },
  ];
  const good = judgeOutput('R a.0 x=1\nR a.1 y=2\n', expected);
  assert.equal(good.ok, true);
  assert.equal(good.checks, 2);
  assert.equal(good.verified, 2);
  assert.equal(good.mismatched, 0);
  assert.equal(good.inconclusiveCount, 0);
  const wrong = judgeOutput('R a.0 x=9\nR a.1 y=2\n', expected);
  assert.equal(wrong.ok, false);
  assert.equal(wrong.mismatches[0].kind, 'value_mismatch');
  assert.equal(wrong.mismatches[0].clue, 'core');
  assert.equal(wrong.checks, 2);
  assert.equal(wrong.verified, 2);
  assert.equal(wrong.mismatched, 1);
  assert.equal(wrong.inconclusiveCount, 0);
  const missing = judgeOutput('R a.1 y=2\n', expected);
  assert.equal(missing.missing.length, 1);
  assert.equal(missing.checks, 1);
  assert.equal(missing.verified, 1);
  assert.equal(missing.mismatched, 0);
  assert.equal(missing.inconclusiveCount, 1);
  const duplicate = judgeOutput('R a.0 x=1\nR a.0 x=1\nR a.1 y=2\n', expected);
  assert.equal(duplicate.duplicate.length, 1);
  assert.equal(duplicate.checks, 1);
  assert.equal(duplicate.verified, 1);
  assert.equal(duplicate.mismatched, 0);
  assert.equal(duplicate.inconclusiveCount, 1);
  const malformed = judgeOutput('R a.0 x=1\nbad\nR a.1 y=2\n', expected);
  assert.equal(malformed.malformed.length, 1);
  assert.equal(malformed.malformed[0].clue, 'core');
  assert.equal(malformed.checks, 2);
  assert.equal(malformed.verified, 2);
  assert.equal(malformed.mismatched, 0);
  assert.equal(malformed.inconclusiveCount, 1);
  const unknown = judgeOutput('R a.0 x=1\nR a.1 y=2\nR z.0 z=1\n', expected);
  assert.equal(unknown.unknown.length, 1);
  assert.equal(unknown.checks, 2);
  assert.equal(unknown.verified, 2);
  assert.equal(unknown.mismatched, 0);
  assert.equal(unknown.inconclusiveCount, 1);
});

test('工具链、core、运行时线索分开', () => {
  const ice = classifyExecutionError({
    stderr: 'Oops, the compiler has encountered an unexpected situation.\nThis is a bug in the compiler.',
    message: 'moon exited 1',
  });
  assert.deepEqual(ice, { clue: 'toolchain', classification: 'toolchain_ice' });
  const compile = classifyExecutionError({
    stderr: 'Error: [4015] type mismatch',
    message: 'moon exited 1',
  });
  assert.equal(compile.clue, 'toolchain');
  const runtime = classifyExecutionError({
    stderr: 'RuntimeError: unreachable',
    message: 'moon exited 134',
  });
  assert.equal(runtime.clue, 'runtime');
  const timeout = classifyExecutionError({ errorCode: 'ETIMEDOUT', message: 'ETIMEDOUT' });
  assert.equal(timeout.classification, 'runtime_timeout');
  const missing = classifyExecutionError({ errorCode: 'ENOENT', message: 'spawn moon ENOENT' });
  assert.equal(missing.clue, 'toolchain');
});

test('API 默认四后端两模式（模拟执行）', async () => {
  const seen = [];
  const report = await run({
    seed: 3,
    count: 1,
    depth: 1,
    skipToolchain: true,
    runProgramHook: async args => {
      seen.push(`${args.config.target}/${args.config.mode}`);
      const text = args.expectedRows.map(row => `R ${row.id} ${row.expected}`).join('\n') + '\n';
      return { ...judgeOutput(text, args.expectedRows), stdout: text, stderr: '' };
    },
  });
  assert.equal(report.ok, true);
  assert.equal(report.configs.total, 8);
  assert.deepEqual(seen, [
    'wasm/debug', 'wasm/release',
    'wasm-gc/debug', 'wasm-gc/release',
    'js/debug', 'js/release',
    'native/debug', 'native/release',
  ]);
  assert.equal(report.metrics.generated, report.expectedRows);
  assert.equal(report.metrics.compiled, 8);
  assert.equal(report.metrics.executed, 8);
  assert.equal(report.metrics.verified, report.expectedRows);
  assert.equal(report.metrics.mismatched, 0);
  assert.equal(report.metrics.compile_failed, 0);
  assert.equal(report.metrics.inconclusive, 0);
  assert.equal(report.metrics.clueCounts.core, 0);
  assert.equal(report.metrics.clueCounts.toolchain, 0);
  assert.equal(report.metrics.clueCounts.runtime, 0);
});

test('负例失败分类与语料保存去重', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-stdlib-test-'));
  try {
    const options = {
      seed: 5,
      count: 1,
      depth: 1,
      targets: ['js'],
      modes: ['debug'],
      corpus: corpusDir,
      skipToolchain: true,
      runProgramHook: args => {
        const lines = args.expectedRows.map((row, index) =>
          `R ${row.id} ${index === 0 ? 'WRONG' : row.expected}`);
        return {
          ...judgeOutput(lines.join('\n'), args.expectedRows),
          stdout: lines.join('\n') + '\n',
          stderr: '',
        };
      },
    };
    const first = await run(options);
    assert.equal(first.ok, false);
    assert.equal(first.metrics.clueCounts.core, 1);
    assert.equal(first.corpus.saved.length, 1);
    const second = await run(options);
    assert.equal(second.ok, false);
    assert.equal(second.corpus.saved.length, 0);
    assert.equal(second.corpus.duplicates.length, 1);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('负例：缺行/重复/未知/坏行不计入 verified，值错单列 mismatched', async () => {
  const report = await run({
    seed: 4,
    count: 1,
    depth: 1,
    targets: ['js'],
    modes: ['debug'],
    corpus: false,
    skipToolchain: true,
    runProgramHook: args => {
      const rows = args.expectedRows;
      const lines = [
        `R ${rows[0].id} ${rows[0].expected}`,
        `R ${rows[0].id} ${rows[0].expected}`,
        'broken-line',
      ];
      for (let i = 2; i < rows.length; i++) {
        const payload = i === 3 ? `BAD_${rows[i].expected}` : rows[i].expected;
        lines.push(`R ${rows[i].id} ${payload}`);
      }
      lines.push(`R unknown.row ${rows[0].expected}`);
      const text = lines.join('\n');
      return { ...judgeOutput(text, rows), stdout: text, stderr: '' };
    },
  });
  assert.equal(report.ok, false);
  assert.equal(report.checks, report.cases - 2);
  assert.equal(report.metrics.generated, report.cases);
  assert.equal(report.metrics.compiled, 1);
  assert.equal(report.metrics.executed, 1);
  assert.equal(report.metrics.verified, report.cases - 2);
  assert.equal(report.metrics.mismatched, 1);
  assert.equal(report.metrics.compile_failed, 0);
  assert.equal(report.metrics.inconclusive, 4);
});

test('负例：编译失败 verified=0 且单独记 compile_failed', async () => {
  const err = {
    kind: 'execution_error',
    classification: 'toolchain_compile',
    clue: 'toolchain',
    message: 'moon exited 1',
    stderr: 'Error: [4015] simulated compile failure\n',
    stdout: '',
  };
  const report = await run({
    seed: 4,
    count: 1,
    depth: 1,
    targets: ['js'],
    modes: ['debug'],
    corpus: false,
    skipToolchain: true,
    runProgramHook: () => ({
      ok: false,
      checks: 0,
      executionError: err,
      all: [err],
      mismatches: [],
      missing: [],
      duplicate: [],
      malformed: [],
      unknown: [],
      stdout: '',
      stderr: err.stderr,
    }),
  });
  assert.equal(report.ok, false);
  assert.equal(report.checks, 0);
  assert.equal(report.metrics.generated, report.cases);
  assert.equal(report.metrics.compiled, 0);
  assert.equal(report.metrics.executed, 0);
  assert.equal(report.metrics.verified, 0);
  assert.equal(report.metrics.mismatched, 0);
  assert.equal(report.metrics.compile_failed, 1);
  assert.equal(report.metrics.inconclusive, 0);
});

test('负例：超限参数拒绝且不执行', async () => {
  let called = false;
  const report = await run({
    seed: 1,
    count: 99,
    depth: 1,
    skipToolchain: true,
    runProgramHook: async () => {
      called = true;
      return { ok: true, checks: 0, all: [] };
    },
  });
  assert.equal(report.ok, false);
  assert.equal(report.checks, 0);
  assert.equal(report.failures[0].kind, 'limit');
  assert.equal(called, false);
});

test('内置自测全部通过', async () => {
  const report = await runSelfTests();
  assert.equal(report.ok, true, JSON.stringify(report.failures));
  assert.ok(report.checks > 50);
});
