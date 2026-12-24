// Automated positive/negative self-tests. No MoonBit invocation is required:
// backend hooks simulate passing/failing runs, while fixed synthetic evidence
// is created in temporary directories for tests that need historical reports.

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildProgram } from '../expr/emit.mjs';
import { GENERATION_LIMITS, generateCases } from '../expr/generator.mjs';
import { evaluateLabelledControls } from './controls.mjs';
import { parseProcStat } from './cpu.mjs';
import {
  emptyState,
  featureUnionOf,
  loadState,
  pruneEntries,
  saveState,
  upsertEntries,
} from './corpus.mjs';
import { importEvidence, normalizeLegacyDocument } from './evidence.mjs';
import { writeSyntheticEvidence } from './fixture.mjs';
import { run } from './index.mjs';

const COVERAGE_DIR = dirname(fileURLToPath(import.meta.url));

function passHook() {
  return async ({ expectedRows }) => ({
    ok: true,
    checks: expectedRows.length,
    all: [],
  });
}

function failingHook(expectedRows) {
  return async ({ expectedRows: rows }) => {
    const row = rows[0];
    return {
      ok: false,
      checks: rows.length,
      all: [{
        kind: 'value_mismatch',
        id: row.id,
        caseId: row.caseId,
        rowKind: row.rowKind,
        inputIndex: row.inputIndex,
        type: row.type,
        expected: row.payload,
        observed: row.payload === '0' ? '1' : 'mutated',
      }],
    };
  };
}

export async function runSelfTests() {
  let checks = 0;
  const failures = [];
  const cases = [];

  function check(condition, message, detail = {}) {
    checks += 1;
    if (!condition) {
      failures.push({ kind: 'self_test', message, ...detail });
    }
  }

  async function testCase(name, fn) {
    try {
      await fn();
      cases.push(name);
    } catch (error) {
      failures.push({
        kind: 'self_test_exception',
        case: name,
        message: error.message,
        stack: error.stack,
      });
    }
  }

  function withTemp(prefix, fn) {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    return Promise.resolve()
      .then(() => fn(dir))
      .finally(() => rmSync(dir, { recursive: true, force: true }));
  }

  await testCase('synthetic-evidence-ingestion', async () => {
    await withTemp('cover-evidence-', async root => {
      writeSyntheticEvidence(root);
      const evidence = importEvidence({ root });
      check(evidence.errors.length === 0, 'synthetic evidence should parse without errors',
        { errors: evidence.errors });
      check(evidence.legacy.status === 'measured', 'legacy coverage should be measured');
      check(evidence.legacy.measuredCount > 0, 'legacy measured report count > 0');
      check(evidence.legacy.curves.length > 0, 'legacy saturation curves imported');
      check(evidence.campaigns.status === 'measured', 'semantic_campaign reports measured');
      check(evidence.campaigns.verifiedChecks > 0, 'campaign verified checks imported');
      check(evidence.campaigns.suites.length > 0, 'campaign suites imported');
      check(evidence.realSamples.status === 'measured', 'real project samples measured');
      check(evidence.realSamples.sampled > 0, 'real project samples consumed');
      check(evidence.legacy.source === 'historical', 'legacy coverage marked historical');
      check(evidence.campaigns.source === 'historical', 'campaign evidence marked historical');
      check(evidence.realSamples.source === 'historical', 'real samples marked historical');
      check(evidence.entries.every(entry => entry.source === 'historical'),
        'all historical evidence entries carry source=historical');
      check(evidence.legacy.discovered === true, 'legacy reports are discovered dynamically');
      const kinds = new Set(evidence.entries.map(entry => entry.kind));
      check(kinds.has('evidence_legacy_report'), 'legacy report corpus entries');
      check(kinds.has('evidence_campaign_suite'), 'campaign corpus entries');
      check(kinds.has('evidence_real_sample'), 'real sample corpus entries');
      const unknownEmpty = importEvidence({
        root,
        legacyReports: [],
        campaignReports: [],
        realSamples: [],
      });
      check(unknownEmpty.legacy.status === 'unknown', 'missing legacy tracking is unknown');
      check(unknownEmpty.campaigns.status === 'unknown', 'missing campaigns is unknown');
      check(unknownEmpty.realSamples.status === 'unknown', 'missing samples is unknown');
      const legacyUnknown = normalizeLegacyDocument({ notes: 'no tracking' }, 'fixture.json');
      check(legacyUnknown.measured === false, 'untracked legacy document is unknown');
    });
  });

  await testCase('seed-selection-feedback-and-dedupe', async () => {
    await withTemp('cover-feedback-', async dir => {
      writeSyntheticEvidence(dir);
      const options = {
        seed: 1,
        count: 8,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        corpus: dir,
        evidenceRoot: dir,
        candidateSeeds: [11, 12],
        runProgramHook: passHook(),
      };
      const first = await run(options);
      check(first.ok === true, 'first feedback run passes with simulated backend', {
        failures: first.failures,
      });
      check(first.selection.last.selectedSeed === 11, 'first run selects first candidate');
      check(first.corpus.added === 8, 'first run stores 8 deduplicated cases');
      check(existsSync(join(dir, 'state.json')), 'corpus state file persisted');
      check(first.evidence.legacy.status === 'measured', 'run consumes real compiler coverage');
      check(first.evidence.campaigns.status === 'measured', 'run consumes semantic_campaign output');
      check(first.evidence.realSamples.sampled > 0, 'run consumes real samples');
      const second = await run(options);
      check(second.selection.last.selectedSeed === 12,
        'feedback changes selection to a seed with novel features', {
          firstSeed: first.selection.last.selectedSeed,
          secondSeed: second.selection.last.selectedSeed,
          firstNovelty: first.selection.last.novelty,
          secondNovelty: second.selection.last.novelty,
        });
      check(second.selection.last.novelty < first.selection.last.novelty,
        'novelty decreases after corpus feedback');
      const repeat = await run({ ...options, candidateSeeds: [11] });
      check(repeat.corpus.added === 0, 'duplicate input cases are not stored again');
      check(repeat.corpus.duplicates >= 8, 'duplicate inputs are reported');
      const loaded = loadState(dir);
      check(loaded.exists === true, 'state reloads from disk');
      check(loaded.state.entries.some(entry => entry.kind === 'expr_case' && entry.verified === true),
        'verified entries persisted');
    });
  });

  await testCase('prune-preserves-coverage', async () => {
    const entries = [
      {
        key: 'protected', kind: 'evidence', features: ['base'], prunable: false,
      },
      { key: 'a', kind: 'expr_case', features: ['base', 'a1', 'shared'], astSize: 5 },
      { key: 'b', kind: 'expr_case', features: ['b1', 'shared'], astSize: 4 },
      { key: 'c', kind: 'expr_case', features: ['shared'], astSize: 2 },
      { key: 'd', kind: 'expr_case', features: ['d1', 'd2', 'shared'], astSize: 3 },
      { key: 'e', kind: 'expr_case', features: ['d1', 'd2'], astSize: 6 },
    ];
    const before = featureUnionOf(entries);
    const pruned = pruneEntries(entries, { maxEntries: 4 });
    const after = featureUnionOf(pruned.entries);
    check(pruned.coveragePreserved === true, 'pruning preserves coverage union');
    check(JSON.stringify(before) === JSON.stringify(after),
      'feature union is identical before/after prune');
    check(pruned.removed > 0, 'redundant entries are pruned');
    check(pruned.entries.some(entry => entry.key === 'protected'),
      'protected external evidence is retained');
    check(pruned.capExceeded === false, 'pruned result fits the requested cap');
    const capTooSmall = pruneEntries([
      { key: 'x', features: ['x'] },
      { key: 'y', features: ['y'] },
    ], { maxEntries: 1 });
    check(capTooSmall.coveragePreserved === true, 'coverage wins over an undersized cap');
    check(capTooSmall.capExceeded === true, 'undersized cap is reported explicitly');
    check(featureUnionOf(capTooSmall.entries).length === 2, 'unique features are not dropped');
    const state = emptyState();
    const entry = { key: 'same', kind: 'expr_case', features: ['x'] };
    const first = upsertEntries(state, [entry]);
    const second = upsertEntries(state, [entry]);
    check(first.added.length === 1, 'first upsert adds one entry');
    check(second.added.length === 0 && second.duplicates.length === 1,
      'duplicate upsert is deduplicated');
    check(state.entries.length === 1, 'state keeps one deduplicated entry');
  });

  await testCase('saturation-curve-and-cpu-hour-throughput', async () => {
    await withTemp('cover-sat-', async dir => {
      writeSyntheticEvidence(dir);
      let cpuCalls = 0;
      const report = await run({
        seed: 1,
        count: 8,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        corpus: dir,
        evidenceRoot: dir,
        rounds: 4,
        candidateSeeds: [11],
        cpuUsageHook: () => {
          cpuCalls += 1;
          return cpuCalls === 1 ? { user: 0, system: 0 } : { user: 1_000_000, system: 1_000_000 };
        },
        runProgramHook: passHook(),
      });
      check(report.ok === true, 'saturation run passes with simulated backend', {
        failures: report.failures,
      });
      check(report.metrics.saturation.curve.length === 4, 'one curve point per round');
      check(report.metrics.saturation.curve[0].newFeatures > 0, 'first round adds new coverage');
      check(report.metrics.saturation.curve.at(-1).newFeatures === 0,
        'later duplicate round adds no new coverage');
      check(report.metrics.saturation.saturated === true, 'saturation is reported');
      check(report.metrics.saturation.plateauRounds >= 2, 'plateau rounds are tracked');
      check(report.metrics.throughput.cpuSeconds === 2, 'CPU seconds use cpuUsage delta');
      check(report.metrics.throughput.cases === 32, 'total generated cases counted');
      check(Math.abs(report.metrics.throughput.casesPerCpuHour - (32 / 2) * 3600) < 1e-6,
        'cases per CPU-hour matches formula');
      check(report.metrics.throughput.checksPerCpuHour > 0,
        'checks per CPU-hour is positive');
      check(report.metrics.throughput.verifiedChecksPerCpuHour > 0,
        'verified checks per CPU-hour is positive');
      check(report.metrics.pruning?.coveragePreserved === true,
        'periodic pruning preserves coverage');
    });
  });

  await testCase('labelled-controls-fp-fn', async () => {
    await withTemp('cover-controls-', async dir => {
      writeSyntheticEvidence(dir);
      const report = await run({
        seed: 1,
        count: 4,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        corpus: dir,
        evidenceRoot: dir,
        candidateSeeds: [11],
        runProgramHook: passHook(),
      });
      check(report.controls.status === 'measured', 'controls are measured');
      check(report.controls.labeled.positive > 0, 'positive controls are labelled');
      check(report.controls.labeled.negative > 0, 'negative controls are labelled');
      check(report.controls.truePositive === report.controls.labeled.positive,
        'all positive controls are detected');
      check(report.controls.trueNegative === report.controls.labeled.negative,
        'all negative controls are accepted');
      check(report.controls.falsePositive === 0, 'zero false positives in passing controls');
      check(report.controls.falseNegative === 0, 'zero false negatives in passing controls');
      check(report.controls.falsePositiveRate === 0 &&
        report.controls.falseNegativeRate === 0,
      'false positive/negative rates are zero');
    });
    const generated = generateCases({ seed: 11, count: 4, depth: 2 });
    const rows = buildProgram(generated.cases).expectedRows;
    const alwaysOk = evaluateLabelledControls(rows, { compare: () => ({ ok: true }) });
    check(alwaysOk.ok === false && alwaysOk.falseNegative > 0,
      'broken oracle that accepts everything reports false negatives');
    check(alwaysOk.falsePositive === 0 && alwaysOk.falseNegativeRate === 1,
      'false negative rate is measured as 1');
    const alwaysFail = evaluateLabelledControls(rows, { compare: () => ({ ok: false }) });
    check(alwaysFail.ok === false && alwaysFail.falsePositive > 0,
      'broken oracle that rejects everything reports false positives');
    check(alwaysFail.falsePositiveRate === 1 && alwaysFail.falseNegative === 0,
      'false positive rate is measured as 1');
    const empty = evaluateLabelledControls([]);
    check(empty.status === 'unknown' && empty.ok === false,
      'empty control set is unknown, not pass');
  });

  await testCase('unmeasured-categories-cannot-pass', async () => {
    await withTemp('cover-unknown-', async dir => {
      writeSyntheticEvidence(dir);
      const skip = await run({
        seed: 1,
        count: 8,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        corpus: dir,
        evidenceRoot: dir,
        candidateSeeds: [11],
        skipExecution: true,
      });
      check(skip.ok === false, 'skipped execution cannot pass');
      check(skip.coverage.verifiedBehavior.status === 'unknown',
        'verified behavior is marked unknown when unexecuted');
      check(skip.failures.some(item => item.kind === 'unknown_verification'),
        'unknown_verification failure recorded');
    });
    await withTemp('cover-no-legacy-', async dir => {
      const report = await run({
        seed: 1,
        count: 8,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        corpus: dir,
        evidenceRoot: dir,
        candidateSeeds: [11],
        legacyReports: [],
        runProgramHook: passHook(),
      });
      check(report.ok === false, 'missing legacy coverage cannot pass');
      check(report.coverage.compiler.status === 'unknown',
        'missing compiler tracking is unknown');
      check(report.failures.some(item => item.kind === 'unknown_coverage'),
        'unknown_coverage failure recorded');
    });
    await withTemp('cover-missing-features-', async dir => {
      writeSyntheticEvidence(dir);
      const report = await run({
        seed: 1,
        count: 1,
        depth: 1,
        targets: ['js'],
        modes: ['release'],
        corpus: dir,
        evidenceRoot: dir,
        candidateSeeds: [11],
        runProgramHook: passHook(),
      });
      check(report.ok === false, 'unmeasured required features cannot pass');
      check(report.coverage.languageFeatures.status === 'partial',
        'partial feature coverage is marked partial');
      check(report.failures.some(item => item.kind === 'missing_features'),
        'missing_features failure recorded');
      check(Object.values(report.coverage.languageFeatures.items)
        .some(item => item.status === 'unknown'), 'missing feature item is unknown');
    });
  });

  await testCase('negative-corruption-limits-and-failures', async () => {
    await withTemp('cover-corrupt-', async dir => {
      const statePath = join(dir, 'state.json');
      writeFileSync(statePath, '{not json', 'utf8');
      const report = await run({
        seed: 1,
        count: 8,
        depth: 2,
        corpus: dir,
        runProgramHook: passHook(),
      });
      check(report.ok === false, 'corrupt corpus cannot pass');
      check(report.failures[0].kind === 'corpus_corrupt', 'corpus_corrupt failure reported');
      check(readFileSync(statePath, 'utf8') === '{not json',
        'corrupt state is not overwritten');
    });
    await withTemp('cover-limit-', async dir => {
      const report = await run({
        count: GENERATION_LIMITS.count + 1,
        corpus: dir,
        runProgramHook: passHook(),
      });
      check(report.ok === false && report.checks === 0,
        'generation limit rejects before work');
      check(report.failures[0].kind === 'limit', 'limit failure reported');
      check(!existsSync(join(dir, 'state.json')), 'limit failure writes no corpus');
      const invalidTarget = await run({ targets: ['bad'], corpus: dir });
      check(invalidTarget.ok === false &&
        invalidTarget.failures[0].kind === 'invalid_option',
      'invalid target is rejected');
    });
    await withTemp('cover-fail-', async dir => {
      let expectedRowsCache = null;
      const report = await run({
        seed: 1,
        count: 8,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        corpus: dir,
        candidateSeeds: [11],
        runProgramHook: async args => {
          expectedRowsCache = args.expectedRows;
          return failingHook(expectedRowsCache)(args);
        },
      });
      check(report.ok === false, 'value mismatch cannot pass');
      check(report.failures.some(item => item.kind === 'value_mismatch'),
        'value_mismatch failure recorded');
      check(report.coverage.verifiedBehavior.failed > 0,
        'verified behavior records failed config');
      const loaded = loadState(dir);
      check(loaded.state.entries.some(entry =>
        entry.kind === 'expr_case' && entry.verified === false),
      'failed case persisted as unverified');
    });
  });

  await testCase('historical-discovery-relaxed-compiler-and-explicit-failures', async () => {
    await withTemp('cover-nohistory-', async root => {
      const options = {
        seed: 1,
        count: 8,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        corpus: join(root, 'corpus'),
        candidateSeeds: [11],
        evidenceRoot: root,
        runProgramHook: passHook(),
      };
      const strict = await run(options);
      check(strict.ok === false, 'strict mode fails without historical tracking data');
      check(strict.failures.some(item => item.kind === 'unknown_coverage'),
        'strict missing compiler coverage failure recorded');
      check(strict.coverage.compiler.status === 'unknown',
        'strict compiler coverage is unknown');
      const relaxed = await run({ ...options, requireCompilerCoverage: false });
      check(relaxed.ok === true, 'relaxed mode judges features/semantics only', {
        failures: relaxed.failures,
      });
      check(relaxed.requireCompilerCoverage === false,
        'relaxed requirement is reflected in report');
      check(relaxed.coverage.compiler.status === 'unknown' &&
        relaxed.coverage.compiler.ok === false,
      'relaxed mode cannot mark compiler coverage as passed');
      check(relaxed.metrics.coverage.compiler.measured === false &&
        relaxed.metrics.coverage.compiler.measuredInCurrentRun === false &&
        relaxed.metrics.coverage.compiler.source === 'historical',
      'compiler coverage remains historical/unknown');
      check(relaxed.warnings.some(item => item.kind === 'untested_compiler_coverage'),
        'relaxed mode emits explicit untested compiler warning');
      check(relaxed.coverage.verifiedBehavior.source === 'current' &&
        relaxed.metrics.coverage.verifiedBehavior.measuredInCurrentRun === true,
      'verified behavior is current-round only');
      const state = loadState(join(root, 'corpus')).state;
      check(state.entries.some(entry =>
        entry.kind === 'expr_case' && entry.source === 'current'),
      'current generated cases are source=current');
      check(!state.entries.some(entry =>
        entry.kind === 'expr_case' && entry.source === 'historical'),
      'current cases are not mislabelled historical');

      const missing = await run({
        ...options,
        requireCompilerCoverage: false,
        legacyReports: [join(root, 'does-not-exist.json')],
      });
      check(missing.ok === false &&
        missing.failures.some(item => item.kind === 'evidence_missing'),
      'explicit missing evidence fails even in relaxed mode');
      const corruptPath = join(root, 'corrupt.json');
      writeFileSync(corruptPath, '{broken', 'utf8');
      const corrupt = await run({
        ...options,
        requireCompilerCoverage: false,
        legacyReports: [corruptPath],
      });
      check(corrupt.ok === false &&
        corrupt.failures.some(item => item.kind === 'evidence_parse_error'),
      'corrupt explicit tracking fails even in relaxed mode');
      const unusablePath = join(root, 'unusable.json');
      writeFileSync(unusablePath, JSON.stringify({ notes: 'no coverage fields' }), 'utf8');
      const unusable = await run({
        ...options,
        requireCompilerCoverage: false,
        legacyReports: [unusablePath],
      });
      check(unusable.ok === false &&
        unusable.failures.some(item => item.kind === 'evidence_tracking_unusable'),
      'explicit untracked report fails even in relaxed mode');
    });

    await withTemp('cover-discovery-', async root => {
      const reportPath = join(root, 'out', 'brand-new-campaign', 'run-98765', 'summary.json');
      const campaignPath = join(root, 'out', 'semantic_campaign', 'new-run', 'report.json');
      const sampleDir = join(root, 'seeds_real_new');
      const samplePath = join(sampleDir, 'sample.mbt');
      const { mkdirSync } = await import('node:fs');
      mkdirSync(dirname(reportPath), { recursive: true });
      mkdirSync(dirname(campaignPath), { recursive: true });
      mkdirSync(sampleDir, { recursive: true });
      writeFileSync(reportPath, JSON.stringify({
        observed_funcs: 123,
        baseline_funcs: 10,
        edge_new_t1: 7,
        edge_keys: 55,
        trace_completed: 5,
        trace_accepted: 2,
        coverage_adds: 9,
      }), 'utf8');
      writeFileSync(campaignPath, JSON.stringify({
        runId: 'new-run',
        ok: true,
        checks: 12,
        durationMs: 1,
        suites: [{
          suite: 'expr',
          ok: true,
          checks: 12,
          rounds: 1,
          durationMs: 1,
          targets: ['js'],
          modes: ['release'],
          roundRuns: [],
        }],
      }), 'utf8');
      writeFileSync(samplePath, 'fn add(x : Int32) -> Int32 { x + 1 }\n', 'utf8');
      const discovered = await run({
        seed: 1,
        count: 8,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        corpus: join(root, 'corpus'),
        candidateSeeds: [11],
        evidenceRoot: root,
        runProgramHook: passHook(),
      });
      check(discovered.ok === true, 'new historical reports discovered dynamically', {
        failures: discovered.failures,
      });
      check(discovered.evidence.legacy.sources.includes(
        'out/brand-new-campaign/run-98765/summary.json'),
      'new legacy summary path discovered without hardcoding timestamps');
      check(discovered.coverage.compiler.status === 'measured' &&
        discovered.coverage.compiler.source === 'historical',
      'discovered compiler coverage is measured historical data');
      check(discovered.evidence.campaigns.sources.includes(
        'out/semantic_campaign/new-run/report.json'),
      'new semantic_campaign report discovered');
      check(discovered.evidence.realSamples.roots.some(item =>
        item.root.includes('seeds_real_new')),
      'new seeds_real* root discovered');
    });
  });

  await testCase('cpu-child-accounting-and-unknown', async () => {
    const stat = '123 (moon (probe) runner) R 0 0 0 0 0 0 0 0 0 0 120 30 400 100';
    const parsed = parseProcStat(stat, 100);
    check(parsed.ok === true, 'proc stat parser accepts comm with spaces/parens');
    check(parsed.selfSeconds === 1.5, 'self CPU = (utime+stime)/ticks');
    check(parsed.childSeconds === 5, 'child CPU = (cutime+cstime)/ticks');
    check(parsed.totalSeconds === 6.5, 'total CPU combines self and children');
    check(parseProcStat('broken', 100).ok === false,
      'malformed proc stat is rejected as unavailable');
    await withTemp('cover-cpu-', async dir => {
      writeSyntheticEvidence(dir);
      let calls = 0;
      const measured = await run({
        seed: 1,
        count: 8,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        corpus: join(dir, 'a'),
        evidenceRoot: dir,
        candidateSeeds: [11],
        cpuUsageHook: () => {
          calls += 1;
          return calls === 1
            ? { ok: true, totalSeconds: 1, selfSeconds: 0.5, childSeconds: 0.5, source: 'test' }
            : { ok: true, totalSeconds: 4, selfSeconds: 1, childSeconds: 3, source: 'test' };
        },
        runProgramHook: passHook(),
      });
      check(measured.metrics.throughput.cpuStatus === 'measured',
        'combined CPU snapshot is measured');
      check(measured.metrics.throughput.cpuSeconds === 3,
        'throughput CPU delta includes child CPU');
      check(measured.metrics.throughput.selfCpuSeconds === 0.5,
        'self CPU is separated');
      check(measured.metrics.throughput.childCpuSeconds === 2.5,
        'child CPU delta is reported separately');
      const unknown = await run({
        seed: 1,
        count: 8,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        corpus: join(dir, 'b'),
        evidenceRoot: dir,
        candidateSeeds: [11],
        cpuUsageHook: () => ({ ok: false, reason: 'proc stat unavailable' }),
        runProgramHook: passHook(),
      });
      check(unknown.metrics.throughput.cpuStatus === 'unknown',
        'unavailable CPU source is marked unknown');
      check(unknown.metrics.throughput.cpuSeconds === null &&
        unknown.metrics.throughput.casesPerCpuHour === null &&
        unknown.metrics.throughput.verifiedPerCpuHour === null,
      'unknown CPU does not fabricate throughput from wall time');
      check(unknown.metrics.throughput.wallSeconds >= 0,
        'wall clock is reported separately');
    });
  });

  await testCase('pipeline-metrics-compile-missing-and-controls-separated', async () => {
    await withTemp('cover-pipeline-', async dir => {
      writeSyntheticEvidence(dir);
      const base = {
        seed: 1,
        count: 4,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        candidateSeeds: [11],
        evidenceRoot: dir,
        runProgramHook: passHook(),
      };
      const passing = await run({ ...base, corpus: join(dir, 'pass') });
      check(passing.metrics.verified === 28,
        'passing run verifies only verification rows, not negative controls', {
          verified: passing.metrics.verified,
          checks: passing.checks,
          controls: passing.controls.total,
        });
      check(passing.controls.total === 30 &&
        passing.metrics.verified !== passing.checks,
      'verification rows and labelled controls are separate counts');
      check(passing.metrics.generated === 28 &&
        passing.metrics.compiled === 28 &&
        passing.metrics.executed === 28 &&
        passing.metrics.mismatched === 0 &&
        passing.metrics.compile_failed === 0 &&
        passing.metrics.inconclusive === 0,
      'all passing pipeline counts are consistent');

      let missingCount = 0;
      const missing = await run({
        ...base,
        corpus: join(dir, 'missing'),
        runProgramHook: async ({ expectedRows }) => {
          missingCount = expectedRows.length;
          const row = expectedRows[0];
          const item = {
            kind: 'missing',
            id: row.id,
            caseId: row.caseId,
            rowKind: row.rowKind,
            inputIndex: row.inputIndex,
            type: row.type,
          };
          return { ok: false, checks: expectedRows.length, all: [item], missing: [item] };
        },
      });
      check(missing.ok === false, 'missing verification row fails run');
      check(missing.metrics.verified === missingCount - 1,
        'missing row does not increase verified count');
      check(missing.metrics.inconclusive === 1 &&
        missing.metrics.mismatched === 0 &&
        missing.metrics.compile_failed === 0,
      'missing row is counted as inconclusive');
      check(missing.metrics.coverage.verifiedBehavior.verifiedRows === missingCount - 1,
        'verifiedBehavior uses verified rows, not planned checks');

      let compileRows = 0;
      const compileFailed = await run({
        ...base,
        corpus: join(dir, 'compile'),
        runProgramHook: async ({ expectedRows }) => {
          compileRows = expectedRows.length;
          return {
            ok: false,
            checks: 0,
            executionError: {
              message: 'moon exited 1',
              stderr: 'moonc: compile error: type mismatch',
              stdout: '',
            },
          };
        },
      });
      check(compileFailed.ok === false, 'compile failure cannot pass');
      check(compileFailed.metrics.compile_failed === 1,
        'compile failure config is counted');
      check(compileFailed.metrics.compiled === 0 &&
        compileFailed.metrics.executed === 0 &&
        compileFailed.metrics.verified === 0,
      'compile failure does not increase compiled/executed/verified');
      check(compileFailed.metrics.inconclusive === compileRows,
        'compile failure rows are inconclusive');
      check(compileFailed.failures.some(item => item.kind === 'compile_failed'),
        'compile_failed failure is recorded');
    });
  });

  await testCase('count-100-default-matrix-multiround-dedupe-and-expr-isolation', async () => {
    await withTemp('cover-100-', async root => {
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
        runProgramHook: passHook(),
      });
      check(first.ok === true, 'count=100 default target/mode matrix passes with hook', {
        failures: first.failures.slice(0, 3),
      });
      check(first.targets.length === 4 && first.modes.length === 2,
        'default matrix covers four targets and two modes');
      check(first.metrics.generated > 0 &&
        first.metrics.generated === first.metrics.compiled &&
        first.metrics.verified === first.metrics.generated,
      'default matrix verifies all generated rows');
      check(first.roundRuns.length === 2 &&
        first.roundRuns[0].selectedSeed !== first.roundRuns[1].selectedSeed,
      'multi-round feedback selects different candidate seeds');
      const state = JSON.parse(readFileSync(join(root, 'default', 'state.json'), 'utf8'));
      const keys = state.entries.map(entry => entry.key);
      check(keys.length === new Set(keys).size, 'state contains no duplicate keys');
      check(state.entries.length <= 256, 'default corpus cap is respected');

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
        runProgramHook: passHook(),
      });
      check(dedupe.ok === true, 'multi-round duplicate run still verifies');
      check(dedupe.roundRuns[0].casesAdded === 100,
        'first count=100 round stores 100 cases');
      check(dedupe.roundRuns[1].casesAdded === 0 &&
        dedupe.roundRuns[1].duplicates === 100,
      'second identical multi-round selection is deduplicated');

      const exprCorpus = resolve(COVERAGE_DIR, '..', 'expr', 'corpus', 'must-not-exist');
      const isolated = await run({
        seed: 1,
        count: 4,
        depth: 2,
        corpus: exprCorpus,
        evidenceRoot,
        runProgramHook: passHook(),
      });
      check(isolated.ok === false &&
        isolated.failures[0].kind === 'corpus_invalid',
      'coverage corpus inside expr directory is rejected');
      check(!existsSync(exprCorpus), 'expr directory is not written by coverage');
    });
  });

  return {
    ok: failures.length === 0,
    checks,
    failures,
    selfTest: {
      cases,
      module: 'regressions/semantic_probes/coverage/index.mjs',
    },
  };
}

async function main() {
  const report = await runSelfTests();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.log(JSON.stringify({
      ok: false,
      checks: 0,
      failures: [{ kind: 'fatal', message: error.message, stack: error.stack }],
    }, null, 2));
    process.exitCode = 1;
  });
}
