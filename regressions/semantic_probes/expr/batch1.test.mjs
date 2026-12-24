// Batch 1 positive/negative tests: metrics and checks accounting, diagnostic
// and timeout classification, 3-run candidate verification, evidence replay
// classification, and bounded compile-failure reduction (#1416 shape).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildProgram } from './emit.mjs';
import { generateCases } from './generator.mjs';
import { run as runIndex } from './index.mjs';
import { loadCorpus, reproduceEntry } from './corpus.mjs';
import { failureSignature } from './minimize.mjs';
import {
  classifyExecutionError,
  classifyExecutionFailure,
  compareProgramOutput,
  moonVersion,
} from './runner.mjs';
import { verifyCandidateRuns } from './verify.mjs';
import {
  compileFailureTarget,
  extractExceptionName,
  reduceEvidence,
} from './reduce_ice.mjs';

const ICE_STDERR = 'Error: failed to link local/expr_probe (js): moonc link-core ...\n' +
  'Oops, the compiler has encountered an unexpected situation.\n' +
  'This is a bug in the compiler.\nError: Not_found\n';

function emptyRun(overrides = {}) {
  return {
    ok: true,
    checks: 0,
    executionError: null,
    all: [],
    mismatches: [],
    missing: [],
    duplicate: [],
    malformed: [],
    unknown: [],
    stdout: '',
    stderr: '',
    ...overrides,
  };
}

function mismatchFor(type, caseId, rowKind = 'R', inputIndex = 0) {
  const pairs = {
    int: ['1', '2'],
    bool: ['true', 'false'],
    double: ['3ff8000000000000', '4000000000000000'],
    string: ['1:0061', '1:0062'],
  };
  const [expected, observed] = pairs[type];
  return {
    kind: 'value_mismatch',
    id: `${caseId}.${rowKind}.${inputIndex}`,
    caseId: String(caseId),
    rowKind,
    inputIndex,
    type,
    expected,
    observed,
  };
}

test('batch1 metrics: checks exclude execution failures; compile and timeout classified', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-batch1-metrics-'));
  try {
    const compileReport = await runIndex({
      seed: 2,
      count: 1,
      depth: 1,
      targets: ['js'],
      modes: ['release'],
      corpus: corpusDir,
      skipToolchain: true,
      replay: false,
      runProgramHook: args => emptyRun({
        ok: false,
        checks: args.expectedRows.length,
        expectedRows: args.expectedRows.length,
        executionError: {
          kind: 'execution',
          config: args.config,
          message: 'moon exited 1',
          stdout: '',
          stderr: ICE_STDERR,
        },
        all: [],
      }),
    });
    assert.equal(compileReport.ok, false);
    assert.equal(compileReport.checks, 0);
    assert.deepEqual(compileReport.metrics, {
      generated: compileReport.expectedRowsPerConfig,
      compiled: 0,
      executed: 0,
      verified: 0,
      mismatched: 0,
      compile_failed: 1,
      inconclusive: 0,
    });
    const compileDetail = compileReport.configs.details[0];
    assert.equal(compileDetail.checks, 0);
    assert.equal(compileDetail.metrics.verified, 0);
    assert.equal(compileDetail.metrics.compile_failed, 1);
    const failure = compileReport.failures[0];
    assert.equal(failure.kind, 'toolchain_ice');
    assert.equal(failure.classification, 'toolchain_ice');
    assert.equal(failure.stage, 'link');
    assert.equal(failure.errorType, 'toolchain_ice');
    assert.deepEqual(failure.config, { target: 'js', mode: 'release' });
    assert.equal(failure.autoReduction, undefined);
    assert.equal(failure.reductionPath, undefined);
    assert.equal(failure.crossVerification, undefined);
    assert.equal(failure.reproduction, undefined);
    const evidenceCase = JSON.parse(readFileSync(
      join(failure.evidence.path, 'case.json'), 'utf8'));
    assert.equal(evidenceCase.stage, 'link');
    assert.equal(evidenceCase.errorType, 'toolchain_ice');
    assert.deepEqual(evidenceCase.config, { target: 'js', mode: 'release' });
    assert.equal(readFileSync(join(failure.evidence.path, 'repro.mbt'), 'utf8'),
      evidenceCase.source);

    const timeoutCorpus = mkdtempSync(join(tmpdir(), 'mbt-batch1-timeout-'));
    try {
      const timeoutReport = await runIndex({
        seed: 2,
        count: 1,
        depth: 1,
        targets: ['js'],
        modes: ['debug'],
        corpus: timeoutCorpus,
        skipToolchain: true,
        replay: false,
        runProgramHook: args => emptyRun({
          ok: false,
          checks: args.expectedRows.length,
          executionError: {
            kind: 'execution',
            config: args.config,
            message: 'ETIMEDOUT',
            stdout: '',
            stderr: '',
          },
        }),
      });
      assert.equal(timeoutReport.checks, 0);
      assert.equal(timeoutReport.metrics.compile_failed, 0);
      assert.equal(timeoutReport.metrics.inconclusive, 1);
      assert.equal(timeoutReport.metrics.verified, 0);
      assert.equal(timeoutReport.failures[0].classification, 'timeout');
      assert.equal(timeoutReport.failures[0].stage, 'timeout');
      assert.equal(timeoutReport.failures[0].autoReduction, undefined);
      assert.equal(timeoutReport.failures[0].reductionPath, undefined);
    } finally {
      rmSync(timeoutCorpus, { recursive: true, force: true });
    }

    const successReport = await runIndex({
      seed: 2,
      count: 1,
      depth: 1,
      targets: ['js'],
      modes: ['debug'],
      corpus: join(corpusDir, 'none-success'),
      skipToolchain: true,
      replay: false,
      runProgramHook: args => emptyRun({
        checks: args.expectedRows.length,
        expectedRows: args.expectedRows.length,
      }),
    });
    assert.equal(successReport.ok, true);
    assert.equal(successReport.checks, successReport.expectedRowsPerConfig);
    assert.deepEqual(successReport.metrics, {
      generated: successReport.expectedRowsPerConfig,
      compiled: 1,
      executed: 1,
      verified: successReport.expectedRowsPerConfig,
      mismatched: 0,
      compile_failed: 0,
      inconclusive: 0,
    });
    assert.deepEqual(successReport.configs.details[0].metrics,
      successReport.metrics);

    const mismatchReport = await runIndex({
      seed: 2,
      count: 1,
      depth: 1,
      targets: ['js'],
      modes: ['debug'],
      corpus: join(corpusDir, 'none-mismatch'),
      skipToolchain: true,
      replay: false,
      maxMinimizeFailures: 0,
      runProgramHook: args => {
        const item = args.cases[0];
        const failure = mismatchFor(item.type, item.id);
        return emptyRun({
          ok: false,
          checks: args.expectedRows.length,
          expectedRows: args.expectedRows.length,
          all: [failure],
          mismatches: [failure],
        });
      },
    });
    assert.equal(mismatchReport.ok, false);
    assert.equal(mismatchReport.checks, mismatchReport.expectedRowsPerConfig);
    assert.equal(mismatchReport.metrics.verified, mismatchReport.checks);
    assert.equal(mismatchReport.metrics.mismatched, 1);
    assert.equal(mismatchReport.metrics.compiled, 1);
    assert.equal(mismatchReport.metrics.executed, 1);

    assert.equal(classifyExecutionError(ICE_STDERR, 'moon exited 1'),
      'toolchain_ice');
    const timeoutInfo = classifyExecutionFailure('', 'moon timed out');
    assert.equal(timeoutInfo.classification, 'timeout');
    assert.equal(timeoutInfo.stage, 'timeout');
    assert.equal(timeoutInfo.inconclusive, true);
    const compileInfo = classifyExecutionFailure(
      'Error: failed to compile local/expr_probe\nType error',
      'moon exited 1',
    );
    assert.equal(compileInfo.compileFailed, true);
    assert.equal(compileInfo.stage, 'compile');
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('batch1 verification: candidates run three times and classify stable/flaky/environment', async () => {
  const target = failureSignature(
    mismatchFor('int', '0'),
    'int',
  );
  const matchingRun = () => emptyRun({
    ok: false,
    checks: 7,
    all: [mismatchFor('int', '0')],
    mismatches: [mismatchFor('int', '0')],
  });
  const cleanRun = () => emptyRun({ checks: 7 });
  const timeoutRun = () => emptyRun({
    ok: false,
    executionError: { message: 'ETIMEDOUT', stderr: '' },
  });

  let stableCalls = 0;
  const stable = await verifyCandidateRuns({
    execute: () => {
      stableCalls += 1;
      return matchingRun();
    },
    targetSignature: target,
    resultType: 'int',
  });
  assert.equal(stableCalls, 3);
  assert.equal(stable.status, 'stable');
  assert.equal(stable.matched, 3);

  let flakyCalls = 0;
  const flaky = await verifyCandidateRuns({
    execute: () => {
      flakyCalls += 1;
      return flakyCalls % 2 === 1 ? matchingRun() : cleanRun();
    },
    targetSignature: target,
    resultType: 'int',
  });
  assert.equal(flakyCalls, 3);
  assert.equal(flaky.status, 'flaky');
  assert.equal(flaky.matched, 2);

  const environment = await verifyCandidateRuns({
    execute: () => timeoutRun(),
    targetSignature: target,
    resultType: 'int',
  });
  assert.equal(environment.status, 'environment_failure');
  assert.equal(environment.matched, 0);
  assert.ok(environment.details.every(item =>
    item.classification === 'timeout' && item.stage === 'timeout'));

  const noRepro = await verifyCandidateRuns({
    execute: () => cleanRun(),
    targetSignature: target,
    resultType: 'int',
  });
  assert.equal(noRepro.status, 'not_reproduced');
});

test('batch1 existing value-mismatch reduction verifies candidate 3 times', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-batch1-reduce-'));
  try {
    const report = await runIndex({
      seed: 2,
      count: 4,
      depth: 2,
      targets: ['js'],
      modes: ['debug'],
      corpus: corpusDir,
      skipToolchain: true,
      replay: false,
      runProgramHook: args => {
        const item = args.cases[0];
        const failure = mismatchFor(item.type, item.id);
        return emptyRun({
          ok: false,
          checks: args.expectedRows.length,
          expectedRows: args.expectedRows.length,
          all: [failure],
          mismatches: [failure],
        });
      },
      runSingleHook: args => {
        const failure = mismatchFor(args.type, args.caseId);
        return emptyRun({
          ok: false,
          checks: 1 + args.inputs.length + 4,
          all: [failure],
          mismatches: [failure],
        });
      },
    });
    assert.equal(report.ok, false);
    assert.ok(report.minimized.length > 0);
    const summary = report.minimized[0];
    assert.equal(summary.verification.runs, 3);
    assert.equal(summary.verification.status, 'stable');
    assert.equal(summary.verificationStatus, 'stable');
    assert.equal(summary.reproduced, true);
    assert.equal(summary.fellBack, false);
    assert.ok(summary.minimizedSize < summary.originalSize);
    assert.ok(report.failures.some(item =>
      item.verificationStatus === 'stable'));
    assert.deepEqual(
      readdirSync(summary.path).filter(name => name.endsWith('.mbt')),
      ['repro.mbt'],
    );
    assert.ok(existsSync(join(summary.path, 'original', 'original.mbt')));
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('batch1 evidence replay classifies reproduced/resolved/changed/inconclusive', () => {
  const generated = generateCases({ seed: 9, count: 1, depth: 1 });
  const built = buildProgram(generated.cases);
  const entry = {
    version: 1,
    id: 'x_test_replay',
    kind: 'execution_evidence',
    config: { target: 'js', mode: 'release' },
    classification: 'toolchain_ice',
    failure: {
      kind: 'toolchain_ice',
      classification: 'toolchain_ice',
      stage: 'link',
      errorType: 'toolchain_ice',
      stderrExcerpt: ICE_STDERR,
      message: 'moon exited 1',
    },
    expectedRows: built.expectedRows,
    argTokens: built.argTokens,
  };
  const reproduced = reproduceEntry(entry, {
    runEntry: () => ({
      executionError: {
        message: 'moon exited 1',
        stderr: ICE_STDERR,
        stdout: '',
      },
      all: [],
    }),
  });
  assert.equal(reproduced.status, 'reproduced');
  assert.equal(reproduced.checks, 0);
  assert.equal(reproduced.stage, 'link');

  const resolved = reproduceEntry(entry, {
    runEntry: () => ({ executionError: null, all: [], checks: built.expectedRows.length }),
  });
  assert.equal(resolved.status, 'resolved');

  const changed = reproduceEntry(entry, {
    runEntry: () => ({
      executionError: null,
      checks: built.expectedRows.length,
      all: [mismatchFor(generated.cases[0].type, generated.cases[0].id)],
    }),
  });
  assert.equal(changed.status, 'changed');

  const inconclusive = reproduceEntry(entry, {
    runEntry: () => ({
      executionError: { message: 'ETIMEDOUT', stderr: '', stdout: '' },
      all: [],
    }),
  });
  assert.equal(inconclusive.status, 'inconclusive');
  assert.equal(inconclusive.checks, 0);
});

function syntheticEvidence() {
  const seed = 5;
  const count = 4;
  const depth = 2;
  const generated = generateCases({ seed, count, depth });
  const built = buildProgram(generated.cases);
  const entry = {
    version: 1,
    id: 'x_synthetic_ice',
    kind: 'execution_evidence',
    seed,
    count,
    depth,
    config: { target: 'js', mode: 'release' },
    classification: 'toolchain_ice',
    stage: 'link',
    errorType: 'toolchain_ice',
    toolchainIssue: true,
    failure: {
      kind: 'toolchain_ice',
      classification: 'toolchain_ice',
      stage: 'link',
      errorType: 'toolchain_ice',
      message: 'moon exited 1',
      stderrExcerpt: ICE_STDERR,
    },
    expectedRows: built.expectedRows,
    argTokens: built.argTokens,
    source: built.source,
  };
  const marker = generated.cases[2].ast.fnVar;
  return { entry, source: built.source, cases: generated.cases, marker };
}

test('batch1 compile-failure reducer: positive case/function/expression reduction and artifacts', async () => {
  const { entry, source, marker } = syntheticEvidence();
  const root = mkdtempSync(join(tmpdir(), 'mbt-batch1-ice-'));
  const evidenceDir = join(root, 'evidence');
  const outDir = join(root, 'out');
  try {
    mkdirSync(evidenceDir, { recursive: true });
    writeFileSync(join(evidenceDir, 'case.json'), JSON.stringify(entry, null, 2));
    writeFileSync(join(evidenceDir, 'repro.mbt'), source);
    writeFileSync(join(evidenceDir, 'stderr.log'), ICE_STDERR);

    const ice = () => ({
      ok: false,
      executionError: {
        kind: 'execution',
        message: 'moon exited 1',
        stdout: '',
        stderr: ICE_STDERR,
      },
    });
    const compileHook = args => args.source.includes(marker)
      ? ice()
      : { ok: true, stdout: '', stderr: '' };
    const crossHook = args => emptyRun({
      checks: args.expectedRows.length,
    });
    const result = await reduceEvidence({
      entry,
      source,
      sourceDir: evidenceDir,
      options: {
        outDir,
        env: process.env,
        maxEvaluations: 2000,
        maxSteps: 200,
        maxExpressionSteps: 2,
        shrinkCandidateLimit: 20,
        crossTargets: ['wasm'],
        crossModes: ['debug'],
        runCompileHook: compileHook,
        runCrossHook: crossHook,
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.target.classification, 'toolchain_ice');
    assert.equal(result.target.stage, 'link');
    assert.equal(result.target.errorType, 'toolchain_ice');
    assert.deepEqual(result.target.config, { target: 'js', mode: 'release' });
    assert.deepEqual(result.reduced.caseIds, [2]);
    assert.equal(result.reduced.options.contextCases, 0);
    assert.equal(result.reduced.options.includeConst, false);
    assert.equal(result.reduced.verification.status, 'stable');
    assert.equal(result.reduced.verification.runs, 3);
    assert.equal(result.reduced.crossVerification.ok, true);
    assert.equal(result.reduced.fallback, false);
    assert.ok(result.stages.case.trace.some(item => item.matched));
    assert.ok(result.stages.function.trace.some(item =>
      item.action === 'drop-const-function' && item.matched));
    assert.ok(result.stages.expression.trace.some(item => item.matched));
    assert.ok(result.stages.expression.trace.some(item =>
      Number.isFinite(item.candidateSize)));
    assert.ok(result.reduced.sourceLength < source.length);
    assert.equal(readFileSync(join(outDir, 'original', 'original.mbt'), 'utf8'),
      source);
    assert.deepEqual(
      readdirSync(outDir).filter(name => name.endsWith('.mbt')),
      ['repro.mbt'],
    );
    assert.equal(readFileSync(join(outDir, 'original.case.json'), 'utf8'),
      JSON.stringify(entry, null, 2));
    assert.equal(readFileSync(join(evidenceDir, 'repro.mbt'), 'utf8'), source);
    assert.ok(existsSync(join(outDir, 'repro.mbt')));
    assert.ok(existsSync(join(outDir, 'expected.txt')));
    assert.ok(existsSync(join(outDir, 'reduction.json')));
    const reducedCase = JSON.parse(readFileSync(join(outDir, 'case.json'), 'utf8'));
    assert.equal(reducedCase.classification, 'toolchain_ice');
    assert.equal(reducedCase.stage, 'link');
    assert.equal(reducedCase.errorType, 'toolchain_ice');
    assert.deepEqual(reducedCase.config, { target: 'js', mode: 'release' });
    assert.deepEqual(reducedCase.caseIds, [2]);
    assert.ok(reducedCase.expectedRows.length > 0);
    const reducedSource = readFileSync(join(outDir, 'repro.mbt'), 'utf8');
    assert.ok(reducedSource.includes('fn case_0('));
    assert.ok(!reducedSource.includes('fn case_1('));
    assert.ok(reducedSource.includes(marker));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('batch1 compile-failure reducer: cross mismatch falls back to original with original preserved', async () => {
  const { entry, source, marker } = syntheticEvidence();
  const root = mkdtempSync(join(tmpdir(), 'mbt-batch1-ice-fallback-'));
  const outDir = join(root, 'out');
  try {
    const ice = () => ({
      ok: false,
      executionError: {
        message: 'moon exited 1',
        stdout: '',
        stderr: ICE_STDERR,
      },
    });
    const result = await reduceEvidence({
      entry,
      source,
      sourceDir: null,
      options: {
        outDir,
        maxEvaluations: 2000,
        maxSteps: 200,
        maxExpressionSteps: 1,
        shrinkCandidateLimit: 10,
        crossTargets: ['wasm'],
        crossModes: ['debug'],
        runCompileHook: args => args.source.includes(marker)
          ? ice()
          : { ok: true, stdout: '', stderr: '' },
        runCrossHook: args => {
          const failure = mismatchFor(args.expectedRows[0].type,
            args.expectedRows[0].caseId, args.expectedRows[0].rowKind,
            args.expectedRows[0].inputIndex);
          return emptyRun({
            ok: false,
            checks: args.expectedRows.length,
            all: [failure],
            mismatches: [failure],
          });
        },
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.reduced.fallback, true);
    assert.match(result.reduced.fallbackReason, /cross-backend/);
    assert.equal(result.reduced.caseIds.length, entry.count);
    assert.equal(readFileSync(join(outDir, 'repro.mbt'), 'utf8'), source);
    assert.equal(readFileSync(join(outDir, 'original', 'original.mbt'), 'utf8'),
      source);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('batch1 compile-failure reducer: flaky and environment failures are classified and bounded', async () => {
  const { entry, source, marker } = syntheticEvidence();
  {
    const ice = () => ({
      ok: false,
      executionError: {
        message: 'moon exited 1',
        stdout: '',
        stderr: ICE_STDERR,
      },
    });
    let verifyCalls = 0;
    const flaky = await reduceEvidence({
      entry,
      source,
      sourceDir: null,
      options: {
        maxEvaluations: 2000,
        maxSteps: 200,
        maxExpressionSteps: 1,
        shrinkCandidateLimit: 10,
        crossTargets: ['wasm'],
        crossModes: ['debug'],
        runCompileHook: args => {
          if (args.purpose === 'verify') {
            verifyCalls += 1;
            return verifyCalls % 2 === 1
              ? ice()
              : { ok: true, stdout: '', stderr: '' };
          }
          return args.source.includes(marker)
            ? ice()
            : { ok: true, stdout: '', stderr: '' };
        },
        runCrossHook: args => emptyRun({ checks: args.expectedRows.length }),
      },
    });
    assert.equal(flaky.ok, false);
    assert.equal(flaky.reduced.fallback, true);
    assert.equal(flaky.reduced.attemptedVerification.status, 'flaky');
    assert.match(flaky.reduced.fallbackReason, /flaky/);

    const environment = await reduceEvidence({
      entry,
      source,
      sourceDir: null,
      options: {
        maxEvaluations: 2000,
        maxSteps: 200,
        maxExpressionSteps: 1,
        shrinkCandidateLimit: 10,
        crossTargets: ['wasm'],
        crossModes: ['debug'],
        runCompileHook: () => ({
          ok: false,
          executionError: {
            message: 'ETIMEDOUT',
            stdout: '',
            stderr: '',
          },
        }),
        runCrossHook: args => emptyRun({ checks: args.expectedRows.length }),
      },
    });
    assert.equal(environment.ok, false);
    assert.equal(environment.reduced.fallback, true);
    assert.equal(environment.reduced.attemptedVerification.status,
      'environment_failure');

    const bounded = await reduceEvidence({
      entry,
      source,
      sourceDir: null,
      options: {
        maxEvaluations: 2,
        maxSteps: 2,
        maxDurationMs: 1000,
        maxExpressionSteps: 1,
        crossTargets: ['wasm'],
        crossModes: ['debug'],
        runCompileHook: args => args.source.includes(marker)
          ? ice()
          : { ok: true, stdout: '', stderr: '' },
        runCrossHook: args => emptyRun({ checks: args.expectedRows.length }),
      },
    });
    assert.equal(bounded.ok, false);
    assert.equal(bounded.budget.exhausted, true);
    assert.ok(bounded.budget.evaluations <= 2);
  }

  const target = compileFailureTarget(entry, ICE_STDERR);
  assert.equal(target.classification, 'toolchain_ice');
  assert.equal(target.stage, 'link');
  assert.equal(target.errorType, 'toolchain_ice');
  assert.equal(target.exceptionName, 'Not_found');
  assert.equal(target.matchDegraded, false);
});

test('batch1 reducer negative: non-reproducible source metadata is rejected', async () => {
  const { entry, source } = syntheticEvidence();
  await assert.rejects(() => reduceEvidence({
    entry: { ...entry, count: entry.count + 1 },
    source,
    sourceDir: null,
    options: { crossTargets: ['wasm'], crossModes: ['debug'] },
  }), /not reproducible/);
});

test('batch1 reducer negative: same stage ICE with different exception name is rejected', async () => {
  const { entry, source } = syntheticEvidence();
  const otherStderr = ICE_STDERR.replace('Error: Not_found', 'Error: Invalid_argument');
  assert.equal(extractExceptionName(ICE_STDERR), 'Not_found');
  assert.equal(extractExceptionName(otherStderr), 'Invalid_argument');
  const iceOther = () => ({
    ok: false,
    executionError: {
      message: 'moon exited 1',
      stdout: '',
      stderr: otherStderr,
    },
  });
  const result = await reduceEvidence({
    entry,
    source,
    sourceDir: null,
    options: {
      maxEvaluations: 2000,
      maxSteps: 200,
      maxExpressionSteps: 1,
      shrinkCandidateLimit: 10,
      crossTargets: ['wasm'],
      crossModes: ['debug'],
      runCompileHook: () => iceOther(),
      runCrossHook: args => emptyRun({ checks: args.expectedRows.length }),
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.reduced.fallback, true);
  assert.equal(result.target.exceptionName, 'Not_found');
  assert.equal(result.target.matchDegraded, false);
  assert.deepEqual(result.target.config, { target: 'js', mode: 'release' });
  assert.deepEqual(result.reduced.config, { target: 'js', mode: 'release' });
  assert.equal(result.reduced.matchDegraded, false);
  assert.equal(result.reduced.attemptedVerification.status, 'environment_failure');
  assert.match(result.reduced.fallbackReason, /environment_failure/);
});

test('batch1 reducer degraded match: missing original exception name records degraded matching', async () => {
  const { entry, source, marker } = syntheticEvidence();
  const degradedStderr =
    'Oops, the compiler has encountered an unexpected situation.\n' +
    'This is a bug in the compiler.\n' +
    'Compiler args: /opt/moon/bin/moonc link-core a.core -target js\n';
  assert.equal(extractExceptionName(degradedStderr), null);
  const degradedEntry = {
    ...entry,
    failure: {
      ...entry.failure,
      stderrExcerpt: degradedStderr,
    },
  };
  const target = compileFailureTarget(degradedEntry, degradedStderr);
  assert.equal(target.classification, 'toolchain_ice');
  assert.equal(target.stage, 'link');
  assert.equal(target.exceptionName, null);
  assert.equal(target.matchDegraded, true);

  const candidateStderr = degradedStderr + 'Error: Invalid_argument\n';
  const result = await reduceEvidence({
    entry: degradedEntry,
    source,
    sourceDir: null,
    options: {
      maxEvaluations: 2000,
      maxSteps: 200,
      maxExpressionSteps: 1,
      shrinkCandidateLimit: 10,
      crossTargets: ['wasm'],
      crossModes: ['debug'],
      stderrLog: degradedStderr,
      runCompileHook: args => args.source.includes(marker)
        ? {
          ok: false,
          executionError: {
            message: 'moon exited 1',
            stdout: '',
            stderr: candidateStderr,
          },
        }
        : { ok: true, stdout: '', stderr: '' },
      runCrossHook: args => emptyRun({ checks: args.expectedRows.length }),
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.target.exceptionName, null);
  assert.equal(result.target.matchDegraded, true);
  assert.equal(result.reduced.matchDegraded, true);
  assert.deepEqual(result.reduced.caseIds, [2]);
  assert.deepEqual(result.target.config, { target: 'js', mode: 'release' });
  assert.deepEqual(result.reduced.config, { target: 'js', mode: 'release' });
});

test('batch1 metrics: protocol anomalies are inconclusive, not verified or mismatched', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-batch1-protocol-'));
  try {
    const report = await runIndex({
      seed: 2,
      count: 1,
      depth: 1,
      targets: ['js'],
      modes: ['debug'],
      corpus: corpusDir,
      skipToolchain: true,
      replay: false,
      maxMinimizeFailures: 0,
      runProgramHook: args => {
        const rows = args.expectedRows;
        const lines = [];
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const line = `X ${row.caseId} ${row.rowKind} ${row.inputIndex} ${row.payload}`;
          if (i === 1) {
            lines.push(`X ${row.caseId} ${row.rowKind} ${row.inputIndex} ${row.payload}x`);
          } else if (i === 2) {
            continue;
          } else if (i === 3) {
            lines.push(line, line);
          } else {
            lines.push(line);
          }
        }
        lines.push('X 999 C 0 1', 'malformed line');
        const stdout = lines.join('\n') + '\n';
        const judged = compareProgramOutput(stdout, rows);
        return { ...judged, stdout, stderr: '' };
      },
    });
    const expected = report.expectedRowsPerConfig;
    assert.ok(expected >= 5);
    assert.equal(report.checks, expected - 2);
    assert.equal(report.metrics.verified, expected - 2);
    assert.equal(report.metrics.mismatched, 1);
    assert.equal(report.metrics.inconclusive, 4);
    assert.equal(report.metrics.compiled, 1);
    assert.equal(report.metrics.executed, 1);
    assert.ok(report.failures.some(item => item.kind === 'value_mismatch'));
    assert.ok(report.failures.some(item => item.kind === 'missing'));
    assert.ok(report.failures.some(item => item.kind === 'duplicate'));
    assert.ok(report.failures.some(item => item.kind === 'unknown'));
    assert.ok(report.failures.some(item => item.kind === 'malformed'));
    const judged = compareProgramOutput(
      'X 0 C 0 1\nX 0 C 0 1\nbroken\n',
      [{ id: '0.C.0', caseId: '0', rowKind: 'C', inputIndex: 0, type: 'int', payload: '1' }],
    );
    assert.equal(judged.verified, 0);
    assert.equal(judged.mismatches.length, 0);
    assert.equal(judged.inconclusiveCount, 2);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('batch1 real #1416 linkage: auto reducer once, triage fields, duplicate skip', {
  timeout: 180000,
}, async t => {
  if (!moonVersion().ok) {
    t.skip('MoonBit toolchain unavailable');
    return;
  }
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-batch1-real-1416-'));
  try {
    const options = {
      seed: 3000612512,
      count: 100,
      depth: 4,
      targets: ['js'],
      modes: ['release'],
      corpus: corpusDir,
      skipToolchain: true,
      replay: false,
    };
    const generated = generateCases({
      seed: options.seed,
      count: options.count,
      depth: options.depth,
    });
    const built = buildProgram(generated.cases);
    const first = await runIndex(options);
    if (first.ok === true) {
      const expectedRows = built.expectedRows.length;
      assert.equal(first.cases, generated.cases.length);
      assert.equal(first.expectedRowsPerConfig, expectedRows);
      assert.equal(first.expectedRows, expectedRows);
      assert.equal(first.checks, expectedRows);
      assert.deepEqual(first.failures, []);
      assert.equal(first.configs.total, 1);
      assert.equal(first.configs.passed, 1);
      assert.equal(first.configs.failed, 0);
      assert.equal(first.configs.details.length, 1);
      assert.equal(first.configs.details[0].ok, true);
      assert.equal(first.configs.details[0].checks, expectedRows);
      assert.equal(first.configs.details[0].failures, 0);
      const expectedMetrics = {
        generated: expectedRows,
        compiled: 1,
        executed: 1,
        verified: expectedRows,
        mismatched: 0,
        compile_failed: 0,
        inconclusive: 0,
      };
      assert.deepEqual(first.metrics, expectedMetrics);
      assert.deepEqual(first.configs.details[0].metrics, expectedMetrics);
      t.diagnostic(`#1416 fixed: verified all ${expectedRows}/${expectedRows} expected rows`);
      return;
    }
    assert.equal(first.ok, false);
    assert.equal(first.checks, 0);
    assert.equal(first.metrics.compile_failed, 1);
    assert.equal(first.metrics.verified, 0);
    const failure = first.failures.find(item => item.kind === 'toolchain_ice');
    assert.ok(failure, 'real #1416 failure must be reported');
    assert.equal(failure.classification, 'toolchain_ice');
    assert.equal(failure.stage, 'link');
    assert.equal(failure.errorType, 'toolchain_ice');
    assert.deepEqual(failure.config, { target: 'js', mode: 'release' });
    assert.equal(failure.reproduction.runs, 3);
    assert.equal(failure.reproduction.matched, 3);
    assert.equal(failure.reproduction.status, 'stable');
    assert.equal(failure.reproduction.stable, true);
    assert.ok(failure.reductionPath && existsSync(failure.reductionPath));
    assert.equal(failure.autoReduction.attempted, true);
    assert.equal(failure.autoReduction.ok, true);
    assert.equal(failure.autoReduction.fallback, false);
    assert.equal(failure.autoReduction.path, failure.reductionPath);
    assert.equal(failure.autoReduction.exceptionName, 'Not_found');
    assert.equal(failure.autoReduction.matchDegraded, false);
    assert.equal(failure.crossVerification.ok, true);
    assert.equal(failure.crossVerification.skipped, false);
    assert.equal(failure.crossVerification.configs.length, 7);
    assert.ok(failure.crossVerification.configs.every(item =>
      item.ok && item.status === 'verified' && item.mismatched === 0));
    assert.deepEqual(failure.autoReduction.caseIds, [3]);
    assert.equal(readFileSync(join(failure.evidence.path, 'repro.mbt'), 'utf8'),
      built.source);
    const evidenceCase = JSON.parse(readFileSync(
      join(failure.evidence.path, 'case.json'), 'utf8'));
    assert.equal(evidenceCase.kind, 'execution_evidence');
    assert.equal(evidenceCase.source, built.source);
    assert.equal(readFileSync(join(failure.reductionPath, 'original', 'original.mbt'),
      'utf8'), built.source);
    assert.deepEqual(
      readdirSync(failure.reductionPath).filter(name => name.endsWith('.mbt')),
      ['repro.mbt'],
    );
    const reducedCase = JSON.parse(readFileSync(
      join(failure.reductionPath, 'case.json'), 'utf8'));
    assert.equal(reducedCase.kind, 'compile_failure_reduction');
    assert.equal(reducedCase.stage, 'link');
    assert.equal(reducedCase.errorType, 'toolchain_ice');
    assert.equal(reducedCase.exceptionName, 'Not_found');
    assert.equal(reducedCase.matchDegraded, false);
    const loaded = loadCorpus(corpusDir);
    assert.ok(loaded.entries.every(item =>
      item.kind !== 'compile_failure_reduction'));
    assert.ok(!loaded.entries.some(item => item.dir === failure.reductionPath));

    const second = await runIndex(options);
    assert.equal(second.ok, false);
    assert.equal(second.checks, 0);
    const duplicate = second.failures.find(item =>
      item.kind === 'toolchain_ice');
    assert.ok(duplicate);
    assert.equal(duplicate.evidence.duplicate, true);
    assert.equal(duplicate.autoReduction, undefined);
    assert.equal(duplicate.reductionPath, undefined);
    assert.equal(duplicate.crossVerification, undefined);
    assert.equal(duplicate.reproduction, undefined);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});
