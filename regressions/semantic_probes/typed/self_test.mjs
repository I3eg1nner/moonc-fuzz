// Automated positive/negative self-tests. No MoonBit invocation is required;
// simulated compiler faults validate the judge, run API and corpus behavior.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { featuresOf } from './ast.mjs';
import { Prng } from './prng.mjs';
import {
  DEFAULT_COUNT,
  FEATURES,
  generateCases,
} from './generator.mjs';
import { buildProgram } from './emit.mjs';
import { canonical, evaluate } from './interpreter.mjs';
import { transformAst } from './transforms.mjs';
import { compareProgramOutput } from './runner.mjs';
import { run } from './index.mjs';

function makeStdout(rows, override = null) {
  return rows.map(row => {
    if (override && override.id === row.id) {
      return `T ${row.caseId} ${row.phase} ${override.payload}`;
    }
    return `T ${row.caseId} ${row.phase} ${row.expected}`;
  }).join('\n') + '\n';
}

export async function runSelfTests() {
  const results = [];
  const failures = [];
  let checks = 0;

  const test = async (name, fn) => {
    checks += 1;
    try {
      await fn();
      results.push({ name, ok: true });
    } catch (error) {
      const message = String(error?.stack || error?.message || error);
      failures.push({ kind: 'self_test_failure', name, message });
      results.push({ name, ok: false, message: String(error?.message || error) });
    }
  };

  await test('invalid options are rejected without running a config', async () => {
    const badCases = [
      [null, 'options must be an object'],
      [{ skipToolchain: true, targets: ['bogus'] }, 'targets contains unsupported value'],
      [{ skipToolchain: true, modes: [] }, 'modes must not be empty'],
      [{ skipToolchain: true, seed: Number.NaN }, 'seed must be a finite integer number'],
      [{ skipToolchain: true, count: 0 }, 'count must be an integer'],
      [{ skipToolchain: true, depth: 99 }, 'depth must be an integer'],
    ];
    for (const [options, fragment] of badCases) {
      const report = await run(options);
      assert.equal(report.ok, false);
      assert.equal(report.checks, 0);
      assert.ok(report.failures.length >= 1);
      assert.ok(report.failures[0].message.includes(fragment), report.failures[0].message);
    }
  });

  await test('fixed seed reproduces ASTs, transforms and expected values', async () => {
    const first = generateCases({ seed: 20261222, count: 16, depth: 3 });
    const second = generateCases({ seed: 20261222, count: 16, depth: 3 });
    assert.deepEqual(
      first.cases.map(item => [item.ast, item.transformed.ast, item.expected]),
      second.cases.map(item => [item.ast, item.transformed.ast, item.expected]),
    );
    const other = generateCases({ seed: 20261223, count: 16, depth: 3 });
    assert.notDeepEqual(
      first.cases.map(item => item.astHash),
      other.cases.map(item => item.astHash),
    );
  });

  await test('default generation covers every required feature and type', async () => {
    const generated = generateCases({ seed: 20261222, count: DEFAULT_COUNT, depth: 3 });
    assert.equal(generated.cases.length, FEATURES.length);
    assert.deepEqual(Object.keys(generated.featureCounts).sort(), [...FEATURES].sort());
    for (const feature of FEATURES) {
      assert.equal(generated.featureCounts[feature], 1, `missing feature ${feature}`);
    }
    const types = new Set(generated.cases.map(item => item.type));
    for (const type of ['i32', 'u32', 'i64', 'u64', 'f32', 'f64', 'byte', 'char', 'bytes', 'tuple', 'point', 'string']) {
      assert.ok(types.has(type), `missing root type ${type}`);
    }
    const allFeatures = new Set();
    for (const item of generated.cases) {
      for (const name of featuresOf(item.ast)) allFeatures.add(name);
    }
    for (const nodeKind of [
      'array_view_probe',
      'string_view_probe',
      'async_probe',
      'trait_dynamic_probe',
      'generic_probe',
      'error_probe',
      'mutable_probe',
      'tuple_probe',
      'point_probe',
      'shape_probe',
      'option_probe',
      'result_probe',
      'match_probe',
      'bytes_probe',
    ]) {
      assert.ok(allFeatures.has(nodeKind), `missing generated node ${nodeKind}`);
    }
    const dynamic = generated.cases.find(item => item.feature === 'trait_dynamic');
    assert.ok(dynamic && dynamic.ast.kind === 'trait_dynamic_probe');
    assert.ok(dynamic.ast.items.length >= 2);
    assert.ok(dynamic.ast.items.some(item => item.impl === 'meter'));
    assert.ok(dynamic.ast.items.some(item => item.impl === 'gain'));
    assert.ok(generated.cases.some(item => item.feature === 'array_view'));
    assert.ok(generated.cases.some(item => item.feature === 'string_view'));
    assert.ok(generated.cases.some(item => item.feature === 'async'));
  });

  await test('constrained transformations match independent expected values and compose', async () => {
    const generated = generateCases({ seed: 20261222, count: FEATURES.length, depth: 3 });
    const rng = new Prng(777);
    for (const item of generated.cases) {
      assert.ok(item.transformed.ops.length >= 1);
      assert.notEqual(item.astHash, item.transformedHash);
      assert.equal(item.transformed.ast.type, item.type);
      assert.equal(item.transformed.expected, item.expected, `transform mismatch for ${item.id}`);
      assert.equal(canonical(item.ast.type, evaluate(item.ast)), item.expected);
      assert.equal(
        canonical(item.transformed.ast.type, evaluate(item.transformed.ast)),
        item.transformed.expected,
      );
      for (const op of item.transformed.ops) {
        if (op === 'add_zero') assert.ok(['i32', 'i64', 'u32', 'u64'].includes(item.type));
        if (op === 'double_neg') assert.ok(['i32', 'i64'].includes(item.type));
        if (op === 'commute') assert.equal(item.ast.kind, 'bin');
      }
      const again = transformAst(item.transformed.ast, rng);
      assert.equal(canonical(again.ast.type, evaluate(again.ast)), item.expected);
    }
  });

  await test('judge accepts correct rows and rejects injected differences', async () => {
    const generated = generateCases({ seed: 20261222, count: 8, depth: 2 });
    const built = buildProgram(generated.cases, { target: 'js' });
    const good = makeStdout(built.expectedRows);
    const accepted = compareProgramOutput(good, built.expectedRows);
    assert.equal(accepted.ok, true);
    assert.equal(accepted.checks, built.expectedRows.length);
    assert.equal(accepted.verified, built.expectedRows.length);
    assert.equal(accepted.mismatched, 0);
    assert.equal(accepted.inconclusive, 0);

    const targetRow = built.expectedRows.find(row => row.phase === 'xform') ?? built.expectedRows[0];
    const wrong = makeStdout(built.expectedRows, {
      id: targetRow.id,
      payload: `${targetRow.expected}0`,
    });
    const rejected = compareProgramOutput(wrong, built.expectedRows);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.mismatches.length, 1);
    assert.equal(rejected.mismatches[0].kind, 'value_mismatch');
    assert.equal(rejected.mismatches[0].phase, targetRow.phase);
    assert.equal(rejected.mismatches[0].expected, targetRow.expected);
    // A wrong value is still a verified comparison, reported separately.
    assert.equal(rejected.checks, built.expectedRows.length);
    assert.equal(rejected.verified, built.expectedRows.length);
    assert.equal(rejected.mismatched, 1);
    assert.equal(rejected.inconclusive, 0);

    const lines = good.split('\n').filter(Boolean);
    const missing = compareProgramOutput(lines.slice(1).join('\n') + '\n', built.expectedRows);
    assert.equal(missing.ok, false);
    assert.equal(missing.missing.length, 1);
    assert.equal(missing.checks, built.expectedRows.length - 1);
    assert.equal(missing.verified, built.expectedRows.length - 1);
    assert.equal(missing.mismatched, 0);
    assert.equal(missing.inconclusive, 1);

    const duplicate = compareProgramOutput(good + lines[0] + '\n', built.expectedRows);
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.duplicate.length, 1);
    assert.equal(duplicate.checks, built.expectedRows.length - 1);
    assert.equal(duplicate.verified, built.expectedRows.length - 1);
    assert.equal(duplicate.mismatched, 0);
    assert.equal(duplicate.inconclusive, 1);

    const malformed = compareProgramOutput(good + 'garbage line\n', built.expectedRows);
    assert.equal(malformed.ok, false);
    assert.equal(malformed.malformed.length, 1);
    assert.equal(malformed.checks, built.expectedRows.length);
    assert.equal(malformed.verified, built.expectedRows.length);
    assert.equal(malformed.mismatched, 0);
    assert.equal(malformed.inconclusive, 1);

    const unknown = compareProgramOutput(good + 'T 999 orig x\n', built.expectedRows);
    assert.equal(unknown.ok, false);
    assert.equal(unknown.unknown.length, 1);
    assert.equal(unknown.checks, built.expectedRows.length);
    assert.equal(unknown.verified, built.expectedRows.length);
    assert.equal(unknown.mismatched, 0);
    assert.equal(unknown.inconclusive, 1);
  });

  await test('injected backend difference fails run and save/dedupe corpus', async () => {
    const corpus = mkdtempSync(join(tmpdir(), 'mbt-typed-self-'));
    try {
      const hook = async args => {
        const row = args.expectedRows.find(item => item.phase === 'xform') ?? args.expectedRows[0];
        const stdout = makeStdout(args.expectedRows, {
          id: row.id,
          payload: `${row.expected}x`,
        });
        return { ...compareProgramOutput(stdout, args.expectedRows), stdout, stderr: '' };
      };
      const options = {
        targets: ['js'],
        modes: ['debug'],
        seed: 20261222,
        count: 6,
        depth: 1,
        corpus,
        skipToolchain: true,
        runProgramHook: hook,
      };
      const first = await run(options);
      assert.equal(first.ok, false);
      assert.equal(first.failures.length, 1);
      assert.equal(first.failures[0].kind, 'value_mismatch');
      assert.equal(first.checks, first.expectedRows);
      assert.equal(first.metrics.generated, first.expectedRows);
      assert.equal(first.metrics.compiled, 1);
      assert.equal(first.metrics.executed, 1);
      assert.equal(first.metrics.verified, first.expectedRows);
      assert.equal(first.metrics.mismatched, 1);
      assert.equal(first.metrics.compile_failed, 0);
      assert.equal(first.metrics.inconclusive, 0);
      assert.equal(first.metrics.verifiedRows, first.checks);
      assert.equal(first.corpus.saved.length, 1);
      assert.equal(first.corpus.duplicates.length, 0);
      const caseDir = join(corpus, first.corpus.saved[0]);
      assert.equal(existsSync(join(caseDir, 'case.json')), true);
      assert.equal(existsSync(join(caseDir, 'program.mbt')), true);
      const record = JSON.parse(readFileSync(join(caseDir, 'case.json'), 'utf8'));
      assert.equal(record.generator, 'regressions/semantic_probes/typed/index.mjs');
      assert.equal(record.failure.kind, 'value_mismatch');

      const second = await run(options);
      assert.equal(second.ok, false);
      assert.equal(second.corpus.saved.length, 0);
      assert.equal(second.corpus.duplicates.length, 1);
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  });

  await test('compile/execution failure is reported without counting checks', async () => {
    const corpus = mkdtempSync(join(tmpdir(), 'mbt-typed-exec-'));
    try {
      const report = await run({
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
          all: [{
            kind: 'execution',
            config: args.config,
            message: 'moon exited 1',
            stdout: '',
            stderr: 'Error: failed to compile probe.mbt',
          }],
          stdout: '',
          stderr: 'Error: failed to compile probe.mbt',
        }),
      });
      assert.equal(report.ok, false);
      assert.equal(report.checks, 0);
      assert.equal(report.failures.length, 1);
      assert.equal(report.failures[0].classification, 'compile_error');
      assert.equal(report.configs.failed, 1);
      assert.equal(report.metrics.generated, report.expectedRows);
      assert.equal(report.metrics.compiled, 0);
      assert.equal(report.metrics.executed, 0);
      assert.equal(report.metrics.verified, 0);
      assert.equal(report.metrics.mismatched, 0);
      assert.equal(report.metrics.compile_failed, 1);
      assert.equal(report.metrics.inconclusive, 0);
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  });

  await test('protocol anomalies reduce verified rows and count as inconclusive', async () => {
    const corpus = mkdtempSync(join(tmpdir(), 'mbt-typed-proto-'));
    try {
      const hook = async args => {
        const lines = makeStdout(args.expectedRows).split('\n').filter(Boolean);
        const malformed = lines.slice(2); // drop two known IDs (missing)
        malformed.push(lines[2]); // duplicate a known ID
        malformed.push('T 999 orig x'); // unknown ID
        malformed.push('not a row'); // malformed line
        const stdout = malformed.join('\n') + '\n';
        return { ...compareProgramOutput(stdout, args.expectedRows), stdout, stderr: '' };
      };
      const report = await run({
        targets: ['js'],
        modes: ['debug'],
        seed: 20261222,
        count: 4,
        depth: 1,
        corpus,
        skipToolchain: true,
        runProgramHook: hook,
      });
      assert.equal(report.ok, false);
      assert.equal(report.checks, report.expectedRows - 3);
      assert.equal(report.metrics.generated, report.expectedRows);
      assert.equal(report.metrics.compiled, 1);
      assert.equal(report.metrics.executed, 1);
      assert.equal(report.metrics.verified, report.expectedRows - 3);
      assert.equal(report.metrics.mismatched, 0);
      assert.equal(report.metrics.compile_failed, 0);
      assert.equal(report.metrics.inconclusive, 5);
      const kinds = new Set(report.failures.map(item => item.kind));
      for (const kind of ['missing', 'duplicate', 'unknown', 'malformed']) {
        assert.ok(kinds.has(kind), `missing failure kind ${kind}`);
      }
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  });

  await test('wasm-gc async limitation is explicit and not silent', async () => {
    const generated = generateCases({ seed: 20261222, count: DEFAULT_COUNT, depth: 2 });
    const gc = buildProgram(generated.cases, { target: 'wasm-gc' });
    assert.equal(gc.hasAsync, true);
    assert.equal(gc.asyncSkipped, true);
    assert.equal(gc.realAsync, false);
    assert.ok(gc.limitations.some(item => item.feature === 'async' && item.target === 'wasm-gc'));
    assert.ok(!gc.source.includes('@async.pause()'));
    assert.ok(gc.source.includes('fn async_step_add'));
    const js = buildProgram(generated.cases, { target: 'js' });
    assert.equal(js.realAsync, true);
    assert.equal(js.asyncSkipped, false);
    assert.ok(js.source.includes('@async.pause()'));
    assert.ok(js.source.includes('async fn main'));
  });

  return {
    ok: failures.length === 0,
    checks,
    failures,
    selfTests: {
      ok: failures.length === 0,
      count: results.length,
      cases: results,
    },
    metrics: {
      selfTests: results.length,
      passed: results.filter(item => item.ok).length,
      failed: results.filter(item => !item.ok).length,
    },
  };
}
