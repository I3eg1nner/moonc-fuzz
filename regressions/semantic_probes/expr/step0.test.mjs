// Step 0 infrastructure: static feature coverage, the interesting queue and
// the multi-seed benchmark.  None of these tests invoke MoonBit; the pipeline
// pieces are driven with a model compiler that is exactly the independent
// interpreter.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindParams } from './ast.mjs';
import {
  DEFAULT_ARMS,
  bootstrapMedian,
  deriveRoundSeed,
  formatTable,
  pairedDiff,
  parseArgs,
  runBench,
  summarizeArm,
  summarizeCell,
} from './bench.mjs';
import { transformInput } from './contexts.mjs';
import { FeatureUniverse, caseFeatures, programFeatures } from './coverage.mjs';
import { buildEmiVariants } from './emi.mjs';
import { generateCases } from './generator.mjs';
import { canonicalValue, evaluateExpr } from './interpreter.mjs';
import { replayInteresting, run } from './index.mjs';
import {
  interestingDir,
  interestingEntryId,
  loadInteresting,
  loadUniverse,
  saveInterestingEntry,
  saveUniverse,
} from './queue.mjs';

const BASE = {
  seed: 1214,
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

function failingHook(badCaseId) {
  return args => {
    const result = modelHook(args);
    const target = args.expectedRows.find(row =>
      row.rowKind === 'R' && String(row.caseId) === String(badCaseId));
    if (target) {
      const failure = {
        kind: 'value_mismatch',
        id: target.id,
        caseId: target.caseId,
        rowKind: target.rowKind,
        inputIndex: target.inputIndex,
        type: target.type,
        expected: target.payload,
        observed: `${target.payload}!`,
      };
      result.all.push(failure);
      result.mismatches.push(failure);
      result.ok = false;
    }
    return result;
  };
}

function errorHook() {
  return () => ({
    ok: false,
    checks: 0,
    expectedRows: 0,
    all: [],
    mismatches: [],
    missing: [],
    duplicate: [],
    malformed: [],
    unknown: [],
    stdout: '',
    stderr: 'boom',
    executionError: {
      kind: 'execution',
      config: { target: 'js', mode: 'debug' },
      message: 'moon exited 1',
      stdout: '',
      stderr: 'boom',
    },
  });
}

test('coverage: features are deterministic, sorted and describe structure and values', () => {
  const { cases } = generateCases({ seed: 1214, count: 8, depth: 3 });
  cases.forEach(item => {
    item.emi = buildEmiVariants(item, { mode: 'auto' });
  });
  const first = programFeatures(cases, { contextCases: 2 });
  const second = programFeatures(cases, { contextCases: 2 });
  assert.deepEqual([...first.keys()], [...second.keys()]);
  for (const [id, features] of first) {
    assert.deepEqual(features, second.get(id));
    assert.deepEqual(features, [...features].sort());
    const item = cases.find(candidate => String(candidate.id) === id);
    assert.ok(features.includes(`type:${item.type}`));
    assert.ok(features.includes(`root:${item.feature}`));
    assert.ok(features.includes('row:C'));
    assert.ok(features.includes('row:R'));
    assert.ok(features.some(feature => feature.startsWith('kind:')));
    assert.ok(features.some(feature => feature.startsWith('val:')));
    assert.ok(features.some(feature => feature.startsWith('size:')));
    assert.ok(features.some(feature => feature.startsWith('depth:')));
    assert.ok(features.some(feature => feature.startsWith('dead:')));
    // Context rows exist only for the first two cases, as buildProgram emits.
    const index = cases.indexOf(item);
    assert.equal(features.includes('row:A'), index < 2);
  }
  const withVariant = [...first.values()].filter(features => features.includes('row:E'));
  assert.ok(withVariant.length > 0, 'expected at least one case with an EMI variant');
});

test('coverage: the universe reports only new features and round-trips through JSON', () => {
  const universe = new FeatureUniverse();
  assert.deepEqual(universe.add(['b', 'a']), ['a', 'b']);
  assert.deepEqual(universe.add(['a', 'c']), ['c']);
  assert.equal(universe.size, 3);
  const restored = FeatureUniverse.fromJSON(JSON.parse(JSON.stringify(universe.toJSON())));
  assert.equal(restored.size, 3);
  assert.equal(restored.has('c'), true);
  assert.deepEqual(restored.add(['a', 'b', 'c']), []);
  assert.equal(FeatureUniverse.fromJSON(null).size, 0);
  assert.equal(FeatureUniverse.fromJSON({ counts: 'nope' }).size, 0);
});

test('queue: entries are deduplicated, ordered and evicted oldest first', () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-expr-queue-'));
  try {
    const make = (n, features) => ({
      seed: 1,
      count: 1,
      depth: 1,
      caseId: n,
      feature: 'mixed',
      type: 'int',
      ast: { kind: 'lit', type: 'int', value: n },
      inputs: [{ p_i: n, p_b: true, p_d: 1.0, p_s: 'a' }],
      emi: [],
      features,
    });
    const ids = [];
    for (let n = 0; n < 3; n += 1) {
      const entry = make(n, [`feat:${n}`]);
      const id = interestingEntryId(entry);
      ids.push(id);
      const saved = saveInterestingEntry({ corpusDir, id, entry, cap: 2 });
      assert.equal(saved.saved, true);
    }
    // Third save evicted the oldest.
    const loaded = loadInteresting(corpusDir);
    assert.deepEqual(loaded.entries.map(entry => entry.id), [ids[1], ids[2]]);
    assert.equal(existsSync(join(interestingDir(corpusDir), ids[0], 'case.json')), false);
    // Saving an existing id is refused and changes nothing.
    const again = saveInterestingEntry({ corpusDir, id: ids[2], entry: make(2, ['feat:2']), cap: 2 });
    assert.equal(again.duplicate, true);
    assert.equal(loadInteresting(corpusDir).entries.length, 2);
    // Same content, same id; different features, different id.
    assert.equal(interestingEntryId(make(2, ['feat:2'])), ids[2]);
    assert.notEqual(interestingEntryId(make(2, ['feat:other'])), ids[2]);
    // A failure corpus entry next to the queue is not picked up.
    const universe = new FeatureUniverse({ 'feat:1': 1 });
    saveUniverse(corpusDir, universe);
    assert.equal(loadUniverse(corpusDir).size, 1);
    assert.equal(loadInteresting(corpusDir).errors.length, 0);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('pipeline: the queue keeps verified cases with new features and replays them', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-expr-interesting-'));
  try {
    const options = {
      ...BASE,
      corpus: corpusDir,
      emi: true,
      interesting: true,
      runProgramHook: modelHook,
      replay: false,
    };
    const first = await run(options);
    assert.equal(first.ok, true);
    assert.equal(first.interesting.enabled, true);
    assert.equal(first.interesting.skipped, null);
    assert.equal(first.interesting.eligible, BASE.count);
    assert.ok(first.interesting.saved > 0);
    assert.equal(first.interesting.queueSize, first.interesting.saved);
    assert.ok(first.interesting.universeSize > 0);
    assert.equal(existsSync(join(interestingDir(corpusDir), 'universe.json')), true);
    const entries = loadInteresting(corpusDir).entries;
    assert.equal(entries.length, first.interesting.saved);
    for (const entry of entries) {
      assert.equal(entry.kind, 'interesting');
      assert.equal(typeof entry.ast, 'object');
      assert.equal(entry.inputs.length, 2);
      assert.ok(Array.isArray(entry.features) && entry.features.length > 0);
      // One slot per input vector; slots without a variant are null.
      assert.equal((entry.emi ?? []).length, 2);
      for (const variant of entry.emi ?? []) {
        if (variant !== null) assert.equal(variant.ok, true);
      }
    }

    // Same seeds again: nothing new, nothing saved, universe unchanged.
    const second = await run(options);
    assert.equal(second.interesting.saved, 0);
    assert.equal(second.interesting.universeSize, first.interesting.universeSize);
    assert.equal(loadInteresting(corpusDir).entries.length, entries.length);

    // Replay the queue as one program.
    const replayed = await replayInteresting({
      corpus: corpusDir,
      targets: ['js'],
      modes: ['debug'],
      skipToolchain: true,
      runProgramHook: modelHook,
    });
    assert.equal(replayed.ok, true);
    assert.equal(replayed.entries, entries.length);
    assert.ok(replayed.checks > 0);
    assert.equal(replayed.configs.total, 1);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('pipeline: a failing case is not queued and an execution error queues nothing', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-expr-interesting-neg-'));
  try {
    const withFailure = await run({
      ...BASE,
      corpus: corpusDir,
      interesting: true,
      runProgramHook: failingHook(3),
      // Keep the minimizer and the verifier off the real toolchain.
      runSingleHook: () => ({
        ok: true,
        all: [],
        mismatches: [],
        missing: [],
        duplicate: [],
        malformed: [],
        unknown: [],
        stdout: '',
        stderr: '',
      }),
      replay: false,
    });
    assert.equal(withFailure.ok, false);
    assert.equal(withFailure.interesting.skipped, null);
    assert.equal(withFailure.interesting.eligible, BASE.count - 1);
    const queued = new Set(loadInteresting(corpusDir).entries.map(entry => String(entry.caseId)));
    assert.equal(queued.has('3'), false);

    const otherDir = mkdtempSync(join(tmpdir(), 'mbt-expr-interesting-err-'));
    try {
      const withError = await run({
        ...BASE,
        corpus: otherDir,
        interesting: true,
        runProgramHook: errorHook(),
        replay: false,
      });
      assert.equal(withError.interesting.skipped, 'execution_error');
      assert.equal(withError.interesting.saved, 0);
      assert.equal(loadInteresting(otherDir).entries.length, 0);
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }

    // Without the option nothing is written at all.
    const plainDir = mkdtempSync(join(tmpdir(), 'mbt-expr-interesting-off-'));
    try {
      const plain = await run({ ...BASE, corpus: plainDir, runProgramHook: modelHook, replay: false });
      assert.equal(plain.interesting, null);
      assert.equal(existsSync(interestingDir(plainDir)), false);
    } finally {
      rmSync(plainDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('bench: round seeds are derived deterministically', () => {
  assert.equal(deriveRoundSeed(1214, 0), 1214);
  assert.equal(deriveRoundSeed(1214, 1), deriveRoundSeed(1214, 1));
  assert.notEqual(deriveRoundSeed(1214, 1), deriveRoundSeed(1214, 2));
  assert.notEqual(deriveRoundSeed(1214, 1), deriveRoundSeed(7, 1));
  assert.ok(Number.isInteger(deriveRoundSeed(1214, 3)) && deriveRoundSeed(1214, 3) >= 0);
});

test('bench: cells, arms and paired differences aggregate correctly', () => {
  const round = (cpu, report) => ({ cpuSeconds: cpu, wallSeconds: cpu, maxRssKb: 1000, cpuSource: 'gnu-time', report });
  const report = (verified, cases, variants) => {
    // Two rows per case without EMI, one extra E row per variant.
    const expectedRowsPerConfig = cases * 2 + variants;
    return {
      metrics: { verified, generated: verified, compiled: 1, executed: 1, compile_failed: 0, inconclusive: 0, mismatched: 0 },
      cases,
      expectedRowsPerConfig,
      emiRows: variants,
      configs: { total: 1, passed: 1, failed: 0, details: [{ metrics: { verified } }] },
      emi: { variants, deadSites: variants * 3, exprPoison: variants, valuePoison: 0, trapPoison: 0, noDeadCode: 1, rejected: 0 },
      failures: [],
    };
  };
  const cell = summarizeCell('emi-auto', 1, [
    round(100, report(1000, 10, 8)),
    round(260, report(2000, 20, 16)),
    round(40, null),
  ]);
  assert.equal(cell.rounds, 3);
  assert.equal(cell.roundErrors, 1);
  assert.equal(cell.cpuSeconds, 400);
  assert.equal(cell.verified, 3000);
  assert.equal(cell.cases, 30);
  assert.equal(cell.variants, 24);
  assert.equal(cell.deadSites, 72);
  // 3000 verified rows in 400 CPU-seconds is 27000 per CPU-hour.
  assert.equal(Math.round(cell.rates.verifiedPerCpuHour), 27000);
  // Non-EMI rows are each round's verified rows minus its E share: the first
  // round has 8 E rows of 28, the second 16 of 56.
  assert.equal(Math.round(cell.verifiedNonEmi),
    Math.round(1000 * 20 / 28 + 2000 * 40 / 56));
  assert.equal(Math.round(cell.rates.variantsPerCpuHour), 216);

  const arm = summarizeArm([
    cell,
    summarizeCell('emi-auto', 2, [round(200, report(1000, 10, 4))]),
    summarizeCell('emi-auto', 3, [round(200, report(3000, 10, 12))]),
  ]);
  assert.equal(arm.seeds, 3);
  // 27000, 18000 and 54000 per CPU-hour across the three seeds.
  assert.equal(arm.rates.verifiedPerCpuHour.median, 27000);
  assert.equal(arm.rates.verifiedPerCpuHour.min, 18000);
  assert.equal(arm.rates.verifiedPerCpuHour.max, 54000);

  const base = [1, 2, 3].map(seed => summarizeCell('base', seed, [round(200, report(1000, 10, 0))]));
  const diff = pairedDiff(base, [cell,
    summarizeCell('emi-auto', 2, [round(200, report(1500, 10, 4))]),
    summarizeCell('emi-auto', 3, [round(200, report(900, 10, 12))])], 'verifiedPerCpuHour');
  assert.equal(diff.pairs, 3);
  assert.deepEqual(diff.diffs.map(value => Math.round(value)), [9000, 9000, -1800]);
  assert.equal(diff.median, 9000);
  assert.equal(diff.positive, 2);
  assert.equal(diff.negative, 1);
  const [low, high] = bootstrapMedian([9000, 9000, -1800], { resamples: 500, seed: 3 });
  assert.ok(low <= 9000 && 9000 <= high);
  assert.deepEqual(bootstrapMedian([9000, 9000, -1800], { resamples: 500, seed: 3 }), [low, high]);
  assert.deepEqual(bootstrapMedian([], { resamples: 10 }), [null, null]);
  assert.deepEqual(pairedDiff(base, [], 'verifiedPerCpuHour').diffs, []);
});

test('bench: argument parsing rejects unknown arms and bad budgets', () => {
  const defaults = parseArgs([]);
  assert.deepEqual(defaults.arms, Object.keys(DEFAULT_ARMS));
  assert.equal(defaults.budgetCpu, 120);
  const custom = parseArgs(['--seeds', '1,2', '--budget-cpu', '30', '--arms', 'base,emi-trap', '--count', '8', '--depth', '2']);
  assert.deepEqual(custom.seeds, [1, 2]);
  assert.equal(custom.budgetCpu, 30);
  assert.deepEqual(custom.arms, ['base', 'emi-trap']);
  assert.throws(() => parseArgs(['--arms', 'nope']), /unknown arm/);
  assert.throws(() => parseArgs(['--budget-cpu', '0']), /positive/);
  assert.throws(() => parseArgs(['--bogus']), /unknown argument/);
});

test('bench: runBench respects the CPU budget, shuffles cells and compares to the baseline', () => {
  const corpusRoot = mkdtempSync(join(tmpdir(), 'mbt-expr-bench-'));
  try {
    const calls = [];
    const runner = ({ seed, flags }) => {
      calls.push({ seed, flags });
      const emi = flags.includes('--emi');
      return {
        seed,
        cpuSeconds: 30,
        wallSeconds: 30,
        maxRssKb: 10,
        cpuSource: 'stub',
        report: {
          metrics: { verified: emi ? 300 : 200, generated: 300, compiled: 1, executed: 1, compile_failed: 0, inconclusive: 0, mismatched: 0 },
          cases: 10,
          emi: emi ? { variants: 9, deadSites: 20 } : null,
          failures: [],
        },
        status: 0,
        error: null,
        stderrTail: '',
      };
    };
    const report = runBench({
      seeds: [1, 2],
      budgetCpu: 100,
      count: 8,
      depth: 2,
      arms: ['base', 'emi-auto'],
      targets: ['js'],
      modes: ['debug'],
      corpusRoot,
      orderSeed: 5,
      maxRounds: 10,
      timeout: 1000,
      out: null,
      roundRunner: runner,
    });
    assert.equal(report.ok, true);
    assert.equal(report.cpuSource, 'stub');
    // Budget 100 with 30 per round: four rounds per cell, eight cells' worth of
    // rounds in total for two arms and two seeds.
    assert.equal(calls.length, 16);
    assert.equal(report.arms.base.seeds, 2);
    assert.equal(report.arms['emi-auto'].rounds, 8);
    // Four rounds of 30 CPU-seconds: 800 verified rows in 120 CPU-seconds.
    assert.equal(report.arms.base.rates.verifiedPerCpuHour.median, 800 / (120 / 3600));
    assert.equal(report.arms['emi-auto'].rates.verifiedPerCpuHour.median, 1200 / (120 / 3600));
    const diff = report.comparisons['emi-auto'].find(item => item.key === 'verifiedPerCpuHour');
    assert.equal(diff.pairs, 2);
    assert.deepEqual(diff.diffs.map(value => Math.round(value)), [
      Math.round(1200 / (120 / 3600) - 800 / (120 / 3600)),
      Math.round(1200 / (120 / 3600) - 800 / (120 / 3600)),
    ]);
    // Round 0 uses the base seed, later rounds are derived.
    assert.ok(calls.some(call => call.seed === 1));
    assert.ok(calls.some(call => call.seed === deriveRoundSeed(1, 1)));
    const table = formatTable(report);
    assert.match(table, /emi-auto/);
    assert.match(table, /fewer than five seeds/);
  } finally {
    rmSync(corpusRoot, { recursive: true, force: true });
  }
});
