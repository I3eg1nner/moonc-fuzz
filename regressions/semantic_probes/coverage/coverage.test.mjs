// Node test entry: positive and negative coverage-loop checks, CLI checks and
// labelled-control false-positive/false-negative checks.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildProgram } from '../expr/emit.mjs';
import { GENERATION_LIMITS, generateCases } from '../expr/generator.mjs';
import { evaluateLabelledControls } from './controls.mjs';
import { parseProcStat } from './cpu.mjs';
import { featureUnionOf, pruneEntries, upsertEntries, emptyState } from './corpus.mjs';
import { importEvidence } from './evidence.mjs';
import { writeSyntheticEvidence } from './fixture.mjs';
import { run } from './index.mjs';

const COVERAGE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(COVERAGE_DIR, '..', '..', '..');
const INDEX = join(COVERAGE_DIR, 'index.mjs');

function tempDir(t, prefix = 'cover-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function passingHook() {
  return async ({ expectedRows }) => ({
    ok: true,
    checks: expectedRows.length,
    all: [],
  });
}

test('positive: synthetic evidence is consumed and a measured run passes', async t => {
  const evidenceRoot = writeSyntheticEvidence(tempDir(t, 'cover-evidence-'));
  const corpus = tempDir(t);
  const report = await run({
    seed: 7,
    count: 8,
    depth: 2,
    targets: ['js'],
    modes: ['release'],
    corpus,
    evidenceRoot,
    candidateSeeds: [7],
    runProgramHook: passingHook(),
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.failures, []);
  assert.ok(report.checks > 0);
  assert.equal(report.coverage.compiler.status, 'measured');
  assert.equal(report.coverage.languageFeatures.status, 'measured');
  assert.equal(report.coverage.verifiedBehavior.status, 'measured');
  assert.equal(report.coverage.verifiedBehavior.passed, 1);
  assert.equal(report.controls.status, 'measured');
  assert.equal(report.controls.falsePositive, 0);
  assert.equal(report.controls.falseNegative, 0);
  assert.ok(report.evidence.legacy.measuredCount > 0);
  assert.ok(report.evidence.campaigns.verifiedChecks > 0);
  assert.ok(report.evidence.realSamples.sampled > 0);
  assert.ok(existsSync(join(corpus, 'state.json')));
  const state = JSON.parse(readFileSync(join(corpus, 'state.json'), 'utf8'));
  assert.ok(state.entries.some(entry => entry.kind === 'expr_case'));
  assert.ok(state.entries.some(entry => entry.kind === 'evidence_legacy_report'));
  assert.ok(state.entries.some(entry => entry.kind === 'evidence_real_sample'));
  assert.ok(state.entries.some(entry => entry.kind === 'evidence_campaign_suite'));
});

test('negative: injected mismatch, unknown tracking and skipped execution fail', async t => {
  const evidenceRoot = writeSyntheticEvidence(tempDir(t, 'cover-negative-evidence-'));
  const mismatchDir = tempDir(t);
  const mismatch = await run({
    seed: 7,
    count: 8,
    depth: 2,
    targets: ['js'],
    modes: ['release'],
    corpus: mismatchDir,
    evidenceRoot,
    candidateSeeds: [7],
    runProgramHook: async ({ expectedRows }) => ({
      ok: false,
      checks: expectedRows.length,
      all: [{
        kind: 'value_mismatch',
        id: expectedRows[0].id,
        caseId: expectedRows[0].caseId,
        rowKind: expectedRows[0].rowKind,
        inputIndex: expectedRows[0].inputIndex,
        type: expectedRows[0].type,
        expected: expectedRows[0].payload,
        observed: 'injected-difference',
      }],
    }),
  });
  assert.equal(mismatch.ok, false);
  assert.ok(mismatch.failures.some(item => item.kind === 'value_mismatch'));
  assert.equal(mismatch.metrics.coverage.verifiedBehavior.failed, 1);

  const skippedDir = tempDir(t);
  const skipped = await run({
    seed: 7,
    count: 8,
    depth: 2,
    targets: ['js'],
    modes: ['release'],
    corpus: skippedDir,
    evidenceRoot,
    candidateSeeds: [7],
    skipExecution: true,
  });
  assert.equal(skipped.ok, false);
  assert.equal(skipped.coverage.verifiedBehavior.status, 'unknown');
  assert.ok(skipped.failures.some(item => item.kind === 'unknown_verification'));

  const noLegacyDir = tempDir(t);
  const noLegacy = await run({
    seed: 7,
    count: 8,
    depth: 2,
    targets: ['js'],
    modes: ['release'],
    corpus: noLegacyDir,
    evidenceRoot: tempDir(t, 'cover-nolegacy-'),
    candidateSeeds: [7],
    legacyReports: [],
    runProgramHook: passingHook(),
  });
  assert.equal(noLegacy.ok, false);
  assert.equal(noLegacy.coverage.compiler.status, 'unknown');
  assert.ok(noLegacy.failures.some(item => item.kind === 'unknown_coverage'));
});

test('feedback: corpus feedback changes selection and duplicate inputs are deduped', async t => {
  const corpus = tempDir(t);
  const evidenceRoot = writeSyntheticEvidence(tempDir(t, 'cover-feedback-evidence-'));
  const options = {
    seed: 1,
    count: 8,
    depth: 2,
    targets: ['js'],
    modes: ['release'],
    corpus,
    evidenceRoot,
    candidateSeeds: [11, 12],
    runProgramHook: passingHook(),
  };
  const first = await run(options);
  assert.equal(first.ok, true);
  assert.equal(first.selection.last.selectedSeed, 11);
  assert.ok(first.selection.last.novelty > 0);
  const second = await run(options);
  assert.equal(second.selection.last.selectedSeed, 12);
  assert.ok(second.selection.last.novelty < first.selection.last.novelty);
  const duplicate = await run({ ...options, candidateSeeds: [11] });
  assert.equal(duplicate.corpus.added, 0);
  assert.ok(duplicate.corpus.duplicates >= 8);
  assert.equal(duplicate.ok, true);
});

test('pruning and saturation: coverage is preserved and throughput is per CPU hour', async t => {
  const entries = [
    { key: 'p', features: ['base'], prunable: false },
    { key: 'a', features: ['base', 'x', 'y'], astSize: 4 },
    { key: 'b', features: ['x'], astSize: 2 },
    { key: 'c', features: ['y'], astSize: 2 },
  ];
  const before = featureUnionOf(entries);
  const pruned = pruneEntries(entries, { maxEntries: 3 });
  assert.equal(pruned.coveragePreserved, true);
  assert.deepEqual(featureUnionOf(pruned.entries), before);
  assert.ok(pruned.removed > 0);
  const state = emptyState();
  upsertEntries(state, [{ key: 'k', features: ['a'] }]);
  const dup = upsertEntries(state, [{ key: 'k', features: ['a'] }]);
  assert.equal(dup.added.length, 0);
  assert.equal(dup.duplicates.length, 1);

  const corpus = tempDir(t);
  const evidenceRoot = writeSyntheticEvidence(tempDir(t, 'cover-saturation-evidence-'));
  let cpuCalls = 0;
  const report = await run({
    seed: 1,
    count: 8,
    depth: 2,
    targets: ['js'],
    modes: ['release'],
    corpus,
    evidenceRoot,
    rounds: 3,
    candidateSeeds: [11],
    cpuUsageHook: () => {
      cpuCalls += 1;
      return cpuCalls === 1 ? { user: 0, system: 0 } : { user: 1_000_000, system: 1_000_000 };
    },
    runProgramHook: passingHook(),
  });
  assert.equal(report.ok, true);
  assert.equal(report.metrics.saturation.curve.length, 3);
  assert.ok(report.metrics.saturation.curve[0].newFeatures > 0);
  assert.equal(report.metrics.saturation.curve.at(-1).newFeatures, 0);
  assert.equal(report.metrics.saturation.saturated, true);
  assert.equal(report.metrics.throughput.cpuSeconds, 2);
  assert.equal(report.metrics.throughput.cases, 24);
  assert.equal(report.metrics.throughput.casesPerCpuHour, (24 / 2) * 3600);
  assert.ok(report.metrics.throughput.verifiedChecksPerCpuHour > 0);
  assert.equal(report.metrics.pruning.coveragePreserved, true);
});

test('controls: labelled false positives and false negatives are counted', async () => {
  const generated = generateCases({ seed: 11, count: 4, depth: 2 });
  const rows = buildProgram(generated.cases).expectedRows;
  const good = evaluateLabelledControls(rows);
  assert.equal(good.ok, true);
  assert.equal(good.labeled.positive, good.truePositive);
  assert.equal(good.labeled.negative, good.trueNegative);
  assert.equal(good.falsePositive, 0);
  assert.equal(good.falseNegative, 0);
  const falseNegatives = evaluateLabelledControls(rows, { compare: () => ({ ok: true }) });
  assert.equal(falseNegatives.falseNegative, falseNegatives.labeled.positive);
  assert.equal(falseNegatives.falseNegativeRate, 1);
  assert.equal(falseNegatives.ok, false);
  const falsePositives = evaluateLabelledControls(rows, { compare: () => ({ ok: false }) });
  assert.equal(falsePositives.falsePositive, falsePositives.labeled.negative);
  assert.equal(falsePositives.falsePositiveRate, 1);
  assert.equal(falsePositives.ok, false);
  const unknown = evaluateLabelledControls([]);
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.ok, false);
});

test('negative: corrupt corpus and limit violations fail safely', async t => {
  const corruptDir = tempDir(t);
  const statePath = join(corruptDir, 'state.json');
  writeFileSync(statePath, '{bad', 'utf8');
  const corrupt = await run({
    seed: 1,
    count: 8,
    depth: 2,
    corpus: corruptDir,
    runProgramHook: passingHook(),
  });
  assert.equal(corrupt.ok, false);
  assert.equal(corrupt.failures[0].kind, 'corpus_corrupt');
  assert.equal(readFileSync(statePath, 'utf8'), '{bad');
  const limitDir = tempDir(t);
  const limit = await run({
    count: GENERATION_LIMITS.count + 1,
    corpus: limitDir,
    runProgramHook: passingHook(),
  });
  assert.equal(limit.ok, false);
  assert.equal(limit.checks, 0);
  assert.equal(limit.failures[0].kind, 'limit');
});

test('review: relaxed compiler coverage, explicit evidence failures and dynamic discovery', async t => {
  const emptyRoot = tempDir(t, 'cover-nohistory-');
  const options = {
    seed: 1,
    count: 8,
    depth: 2,
    targets: ['js'],
    modes: ['release'],
    corpus: join(emptyRoot, 'corpus'),
    candidateSeeds: [11],
    evidenceRoot: emptyRoot,
    runProgramHook: passingHook(),
  };
  const strict = await run(options);
  assert.equal(strict.ok, false);
  assert.equal(strict.coverage.compiler.status, 'unknown');
  assert.ok(strict.failures.some(item => item.kind === 'unknown_coverage'));
  const relaxed = await run({ ...options, requireCompilerCoverage: false });
  assert.equal(relaxed.ok, true);
  assert.equal(relaxed.requireCompilerCoverage, false);
  assert.equal(relaxed.coverage.compiler.status, 'unknown');
  assert.equal(relaxed.coverage.compiler.ok, false);
  assert.equal(relaxed.metrics.coverage.compiler.measured, false);
  assert.equal(relaxed.metrics.coverage.compiler.source, 'historical');
  assert.ok(relaxed.warnings.some(item => item.kind === 'untested_compiler_coverage'));
  assert.equal(relaxed.coverage.verifiedBehavior.source, 'current');
  const state = JSON.parse(readFileSync(join(emptyRoot, 'corpus', 'state.json'), 'utf8'));
  assert.ok(state.entries.some(entry => entry.kind === 'expr_case' && entry.source === 'current'));
  assert.ok(!state.entries.some(entry => entry.kind === 'expr_case' && entry.source === 'historical'));

  const missing = await run({
    ...options,
    requireCompilerCoverage: false,
    legacyReports: [join(emptyRoot, 'missing.json')],
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.failures.some(item => item.kind === 'evidence_missing'));
  const corruptPath = join(emptyRoot, 'corrupt.json');
  writeFileSync(corruptPath, '{broken', 'utf8');
  const corrupt = await run({
    ...options,
    requireCompilerCoverage: false,
    legacyReports: [corruptPath],
  });
  assert.equal(corrupt.ok, false);
  assert.ok(corrupt.failures.some(item => item.kind === 'evidence_parse_error'));
  const unusablePath = join(emptyRoot, 'unusable.json');
  writeFileSync(unusablePath, JSON.stringify({ note: 'no tracking' }), 'utf8');
  const unusable = await run({
    ...options,
    requireCompilerCoverage: false,
    legacyReports: [unusablePath],
  });
  assert.equal(unusable.ok, false);
  assert.ok(unusable.failures.some(item => item.kind === 'evidence_tracking_unusable'));

  const discoveredRoot = tempDir(t, 'cover-discovery-');
  const newLegacy = join(discoveredRoot, 'out', 'brand-new-run', '42', 'summary.json');
  const newCampaign = join(discoveredRoot, 'out', 'semantic_campaign', 'new', 'report.json');
  const newSeedDir = join(discoveredRoot, 'seeds_real_new');
  mkdirSync(join(newLegacy, '..'), { recursive: true });
  mkdirSync(join(newCampaign, '..'), { recursive: true });
  mkdirSync(newSeedDir, { recursive: true });
  writeFileSync(newLegacy, JSON.stringify({
    observed_funcs: 90,
    baseline_funcs: 10,
    edge_new_t1: 4,
    trace_completed: 3,
    trace_accepted: 2,
    edge_keys: 20,
  }), 'utf8');
  writeFileSync(newCampaign, JSON.stringify({
    runId: 'new',
    ok: true,
    checks: 7,
    suites: [{ suite: 'expr', ok: true, checks: 7, rounds: 1, roundRuns: [] }],
  }), 'utf8');
  writeFileSync(join(newSeedDir, 'a.mbt'), 'fn f(x : Int32) -> Int32 { x }\n', 'utf8');
  const discovered = await run({
    seed: 1,
    count: 8,
    depth: 2,
    targets: ['js'],
    modes: ['release'],
    corpus: join(discoveredRoot, 'corpus'),
    candidateSeeds: [11],
    evidenceRoot: discoveredRoot,
    runProgramHook: passingHook(),
  });
  assert.equal(discovered.ok, true);
  assert.ok(discovered.evidence.legacy.sources.includes('out/brand-new-run/42/summary.json'));
  assert.equal(discovered.evidence.legacy.source, 'historical');
  assert.equal(discovered.evidence.legacy.measuredInCurrentRun, false);
  assert.ok(discovered.evidence.campaigns.sources.includes('out/semantic_campaign/new/report.json'));
  assert.ok(discovered.evidence.realSamples.roots.some(root => root.root.includes('seeds_real_new')));
});

test('review: CPU child accounting, unknown fallback and verification pipeline', async t => {
  const stat = '9 (moon (child) runner) R 0 0 0 0 0 0 0 0 0 0 100 50 300 150';
  const parsed = parseProcStat(stat, 100);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.selfSeconds, 1.5);
  assert.equal(parsed.childSeconds, 4.5);
  assert.equal(parsed.totalSeconds, 6);

  const evidenceRoot = writeSyntheticEvidence(tempDir(t, 'cover-pipeline-evidence-'));
  const unknownDir = tempDir(t);
  const unknown = await run({
    seed: 1,
    count: 8,
    depth: 2,
    targets: ['js'],
    modes: ['release'],
    corpus: unknownDir,
    evidenceRoot,
    candidateSeeds: [11],
    cpuUsageHook: () => ({ ok: false, reason: 'unavailable' }),
    runProgramHook: passingHook(),
  });
  assert.equal(unknown.metrics.throughput.cpuStatus, 'unknown');
  assert.equal(unknown.metrics.throughput.cpuSeconds, null);
  assert.equal(unknown.metrics.throughput.casesPerCpuHour, null);
  assert.equal(unknown.metrics.throughput.verifiedPerCpuHour, null);
  assert.ok(unknown.metrics.throughput.wallSeconds >= 0);

  const base = {
    seed: 1,
    count: 4,
    depth: 2,
    targets: ['js'],
    modes: ['release'],
    candidateSeeds: [11],
    evidenceRoot,
  };
  const passing = await run({
    ...base,
    corpus: join(tempDir(t), 'pass'),
    cpuUsageHook: (() => {
      let calls = 0;
      return () => {
        calls += 1;
        return calls === 1
          ? { ok: true, totalSeconds: 1, selfSeconds: 0.5, childSeconds: 0.5 }
          : { ok: true, totalSeconds: 4, selfSeconds: 1, childSeconds: 3 };
      };
    })(),
    runProgramHook: passingHook(),
  });
  assert.equal(passing.ok, true);
  assert.equal(passing.metrics.generated, 28);
  assert.equal(passing.metrics.compiled, 28);
  assert.equal(passing.metrics.executed, 28);
  assert.equal(passing.metrics.verified, 28);
  assert.equal(passing.metrics.mismatched, 0);
  assert.equal(passing.metrics.compile_failed, 0);
  assert.equal(passing.metrics.inconclusive, 0);
  assert.equal(passing.controls.total, 30);
  assert.notEqual(passing.metrics.verified, passing.checks);
  assert.equal(passing.metrics.throughput.cpuSeconds, 3);
  assert.equal(passing.metrics.throughput.selfCpuSeconds, 0.5);
  assert.equal(passing.metrics.throughput.childCpuSeconds, 2.5);

  let expectedRowCount = 0;
  const missing = await run({
    ...base,
    corpus: join(tempDir(t), 'missing'),
    runProgramHook: async ({ expectedRows }) => {
      expectedRowCount = expectedRows.length;
      const row = expectedRows[0];
      const item = { kind: 'missing', id: row.id, caseId: row.caseId, rowKind: row.rowKind, inputIndex: row.inputIndex, type: row.type };
      return { ok: false, checks: expectedRows.length, all: [item], missing: [item] };
    },
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.metrics.verified, expectedRowCount - 1);
  assert.equal(missing.metrics.inconclusive, 1);
  assert.equal(missing.metrics.mismatched, 0);

  let compileRowCount = 0;
  const compileFailed = await run({
    ...base,
    corpus: join(tempDir(t), 'compile'),
    runProgramHook: async ({ expectedRows }) => {
      compileRowCount = expectedRows.length;
      return {
        ok: false,
        checks: 0,
        executionError: { message: 'moon exited 1', stderr: 'moonc: compile error: type mismatch', stdout: '' },
      };
    },
  });
  assert.equal(compileFailed.ok, false);
  assert.equal(compileFailed.metrics.compile_failed, 1);
  assert.equal(compileFailed.metrics.compiled, 0);
  assert.equal(compileFailed.metrics.executed, 0);
  assert.equal(compileFailed.metrics.verified, 0);
  assert.equal(compileFailed.metrics.inconclusive, compileRowCount);
  assert.ok(compileFailed.failures.some(item => item.kind === 'compile_failed'));
});

test('review: count=100 default matrix multi-round selection and dedupe', async t => {
  const root = tempDir(t, 'cover-100-');
  const evidenceRoot = writeSyntheticEvidence(join(root, 'evidence'));
  const first = await run({
    seed: 1,
    count: 100,
    depth: 3,
    corpus: join(root, 'default'),
    evidenceRoot,
    candidateSeeds: [11, 12],
    rounds: 2,
    cpuUsageHook: (() => {
      let calls = 0;
      return () => {
        calls += 1;
        return calls === 1
          ? { ok: true, totalSeconds: 0 }
          : { ok: true, totalSeconds: 1 };
      };
    })(),
    runProgramHook: passingHook(),
  });
  assert.equal(first.ok, true);
  assert.equal(first.targets.length, 4);
  assert.equal(first.modes.length, 2);
  assert.equal(first.metrics.generated, first.metrics.verified);
  assert.equal(first.roundRuns.length, 2);
  assert.notEqual(first.roundRuns[0].selectedSeed, first.roundRuns[1].selectedSeed);
  const state = JSON.parse(readFileSync(join(root, 'default', 'state.json'), 'utf8'));
  const keys = state.entries.map(entry => entry.key);
  assert.equal(keys.length, new Set(keys).size);
  assert.ok(state.entries.length <= 256);

  const dedupe = await run({
    seed: 1,
    count: 100,
    depth: 3,
    corpus: join(root, 'dedupe'),
    evidenceRoot,
    candidateSeeds: [11],
    rounds: 2,
    corpusCap: 512,
    cpuUsageHook: (() => {
      let calls = 0;
      return () => {
        calls += 1;
        return calls === 1
          ? { ok: true, totalSeconds: 0 }
          : { ok: true, totalSeconds: 1 };
      };
    })(),
    runProgramHook: passingHook(),
  });
  assert.equal(dedupe.ok, true);
  assert.equal(dedupe.roundRuns[0].casesAdded, 100);
  assert.equal(dedupe.roundRuns[1].casesAdded, 0);
  assert.equal(dedupe.roundRuns[1].duplicates, 100);

  const exprCorpus = resolve(COVERAGE_DIR, '..', 'expr', 'corpus', 'must-not-exist');
  const isolated = await run({
    seed: 1,
    count: 4,
    depth: 2,
    corpus: exprCorpus,
    runProgramHook: passingHook(),
  });
  assert.equal(isolated.ok, false);
  assert.equal(isolated.failures[0].kind, 'corpus_invalid');
  assert.equal(existsSync(exprCorpus), false);
});

test('field consistency: metrics mirrors coverage.languageFeatures for full and missing cases', async t => {
  const evidenceRoot = writeSyntheticEvidence(tempDir(t, 'cover-fields-evidence-'));
  const passing = await run({
    seed: 1,
    count: 4,
    depth: 2,
    targets: ['js'],
    modes: ['release'],
    corpus: join(tempDir(t), 'full'),
    evidenceRoot,
    candidateSeeds: [11],
    runProgramHook: passingHook(),
  });
  assert.equal(passing.ok, true);
  const top = passing.coverage.languageFeatures;
  const mirrored = passing.metrics.coverage.languageFeatures;
  assert.equal(top.ok, true);
  assert.equal(top.status, 'measured');
  assert.equal(top.source, 'current');
  assert.equal(top.measuredInCurrentRun, true);
  assert.equal(mirrored.ok, top.ok);
  assert.equal(mirrored.status, top.status);
  assert.equal(mirrored.source, top.source);
  assert.equal(mirrored.measuredInCurrentRun, top.measuredInCurrentRun);
  assert.deepEqual(mirrored.covered, top.covered);
  assert.deepEqual(mirrored.missing, top.missing);
  assert.deepEqual(mirrored.items, top.items);
  assert.deepEqual(mirrored.required, top.required);
  assert.deepEqual(mirrored.typeCounts, top.typeCounts);
  assert.deepEqual(mirrored.featureCounts, top.featureCounts);

  const missing = await run({
    seed: 1,
    count: 1,
    depth: 1,
    targets: ['js'],
    modes: ['release'],
    corpus: join(tempDir(t), 'partial'),
    evidenceRoot,
    candidateSeeds: [11],
    runProgramHook: passingHook(),
  });
  assert.equal(missing.ok, false);
  const missingTop = missing.coverage.languageFeatures;
  const missingMirrored = missing.metrics.coverage.languageFeatures;
  assert.equal(missingTop.ok, false);
  assert.equal(missingTop.status, 'partial');
  assert.ok(missingTop.missing.length > 0);
  assert.equal(missingMirrored.ok, missingTop.ok);
  assert.equal(missingMirrored.status, missingTop.status);
  assert.equal(missingMirrored.source, missingTop.source);
  assert.equal(missingMirrored.measuredInCurrentRun, missingTop.measuredInCurrentRun);
  assert.deepEqual(missingMirrored.missing, missingTop.missing);
  assert.deepEqual(missingMirrored.items, missingTop.items);
  assert.ok(missing.failures.some(item => item.kind === 'missing_features'));
});

test('cli: help and self-test work without a toolchain', () => {
  const help = spawnSync(process.execPath, [INDEX, '--help'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--candidate-seeds/);
  assert.match(help.stdout, /--skip-execution/);
  const selfTest = spawnSync(process.execPath, [INDEX, '--self-test'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120000,
  });
  assert.equal(selfTest.status, 0, selfTest.stderr || selfTest.stdout.slice(0, 500));
  const parsed = JSON.parse(selfTest.stdout);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.checks >= 50);
});

test('cli: real MoonBit smoke run when moon is available', t => {
  const version = spawnSync('moon', ['version'], { encoding: 'utf8' });
  if (version.status !== 0) {
    t.skip('moon toolchain not available');
    return;
  }
  const corpus = tempDir(t, 'cover-cli-');
  const evidenceRoot = writeSyntheticEvidence(tempDir(t, 'cover-cli-evidence-'));
  const result = spawnSync(process.execPath, [
    INDEX,
    '--seed', '1',
    '--count', '4',
    '--depth', '2',
    '--targets', 'js',
    '--modes', 'release',
    '--candidate-seeds', '1',
    '--corpus', corpus,
    '--evidence-root', evidenceRoot,
  ], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout.slice(0, 1000));
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.coverage.verifiedBehavior.status, 'measured');
  assert.ok(report.coverage.verifiedBehavior.checks > 0);
  assert.equal(report.controls.falsePositive, 0);
  assert.equal(report.controls.falseNegative, 0);
  assert.ok(report.metrics.throughput.casesPerCpuHour > 0);
  if (process.platform === 'linux') {
    assert.equal(report.metrics.throughput.cpuSource, 'proc_self_stat');
    assert.ok(report.metrics.throughput.childCpuSeconds > 0,
      'real MoonBit child CPU is included in Linux CPU throughput');
    assert.ok(report.metrics.throughput.cpuSeconds >=
      report.metrics.throughput.childCpuSeconds);
  }

  const noHistoryRoot = tempDir(t, 'cover-cli-nohistory-');
  const relaxed = spawnSync(process.execPath, [
    INDEX,
    '--seed', '1',
    '--count', '4',
    '--depth', '2',
    '--targets', 'js',
    '--modes', 'release',
    '--candidate-seeds', '1',
    '--corpus', join(noHistoryRoot, 'corpus'),
    '--evidence-root', noHistoryRoot,
    '--no-require-compiler-coverage',
  ], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120000,
  });
  assert.equal(relaxed.status, 0, relaxed.stderr || relaxed.stdout.slice(0, 1000));
  const relaxedReport = JSON.parse(relaxed.stdout);
  assert.equal(relaxedReport.ok, true);
  assert.equal(relaxedReport.coverage.compiler.status, 'unknown');
  assert.equal(relaxedReport.coverage.compiler.ok, false);
  assert.ok(relaxedReport.warnings.some(item => item.kind === 'untested_compiler_coverage'));
});
