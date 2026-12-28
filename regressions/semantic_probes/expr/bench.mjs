#!/usr/bin/env node
// Multi-seed, fixed-CPU-budget benchmark for the expression lane.
//
// Each (arm, seed) cell runs `index.mjs` rounds with derived seeds until the
// cell's CPU budget is used up.  CPU is user+sys of the whole process tree,
// measured with GNU time; without it the bench falls back to wall clock and
// says so.  Cells run in a deterministic shuffled order, so machine drift
// does not favour one arm.  The primary metric is verified rows per CPU-hour;
// cases, EMI variants and dead sites per CPU-hour are reported next to it, and
// every other arm is compared with the first one by paired differences over
// seeds with a bootstrap interval of the median.
//
// Usage:
//   node regressions/semantic_probes/expr/bench.mjs --seeds 1,7,2026 --budget-cpu 120 \
//     --count 32 --depth 4 --arms base,emi-auto > /tmp/bench.json

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRng } from './prng.mjs';

const EXPR_DIR = dirname(fileURLToPath(import.meta.url));
const TIME_BIN = '/usr/bin/time';

export const DEFAULT_ARMS = {
  base: [],
  'emi-auto': ['--emi'],
  'emi-trap': ['--emi', '--poison', 'trap'],
  'emi-value': ['--emi', '--poison', 'value'],
  // Compiler feedback and the parent loop.  The second arm records feedback
  // and fills the queue without taking parents, so the two effects separate.
  'emi-fb': ['--emi', '--feedback', '--interesting', '--parents', '8'],
  'emi-fb-noparents': ['--emi', '--feedback', '--interesting'],
  // Expression mutants of the parents: four parents, four mutants each.
  'emi-mut': ['--emi', '--feedback', '--interesting', '--parents', '4', '--mutate', '4'],
};

// Failures that are our own harness breaking, not something the compiler did.
// They must never be read as findings, and they make the bench exit non-zero.
export const HARNESS_FAILURE_KINDS = new Set([
  'fatal', 'cli', 'limit', 'invalid_result', 'zero_checks',
  'inconsistent_result', 'module_load_error',
]);

export const RATE_KEYS = [
  'verifiedPerCpuHour',
  // Rows without the EMI E rows, so arms with and without EMI compare like
  // with like: an EMI arm verifies more rows per case by construction.
  'verifiedNonEmiPerCpuHour',
  'generatedPerCpuHour',
  'casesPerCpuHour',
  'variantsPerCpuHour',
  'deadSitesPerCpuHour',
  'firedPerCpuHour',
  'queueSavedPerCpuHour',
  'mutantsPerCpuHour',
  'energyPerCpuHour',
  'failuresPerCpuHour',
];

export function deriveRoundSeed(baseSeed, round) {
  if (round === 0) return Number(baseSeed) >>> 0;
  const text = `${baseSeed}:expr-bench:${round}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function parseList(value, fallback) {
  if (value === undefined) return fallback;
  const items = String(value).split(',').map(item => item.trim()).filter(Boolean);
  return items.length > 0 ? items : fallback;
}

export function parseArgs(argv) {
  const options = {
    seeds: [1, 7, 2026],
    budgetCpu: 120,
    count: 32,
    depth: 4,
    arms: Object.keys(DEFAULT_ARMS),
    targets: null,
    modes: null,
    corpusRoot: join(tmpdir(), 'mbt-expr-bench'),
    orderSeed: 1,
    maxRounds: 500,
    timeout: 600000,
    out: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--seeds') { options.seeds = parseList(next, options.seeds).map(Number); i += 1; }
    else if (arg === '--budget-cpu') { options.budgetCpu = Number(next); i += 1; }
    else if (arg === '--count') { options.count = Number(next); i += 1; }
    else if (arg === '--depth') { options.depth = Number(next); i += 1; }
    else if (arg === '--arms') { options.arms = parseList(next, options.arms); i += 1; }
    else if (arg === '--targets') { options.targets = parseList(next, []); i += 1; }
    else if (arg === '--modes') { options.modes = parseList(next, []); i += 1; }
    else if (arg === '--corpus-root') { options.corpusRoot = resolve(String(next)); i += 1; }
    else if (arg === '--order-seed') { options.orderSeed = Number(next); i += 1; }
    else if (arg === '--max-rounds') { options.maxRounds = Number(next); i += 1; }
    else if (arg === '--timeout') { options.timeout = Number(next); i += 1; }
    else if (arg === '--out') { options.out = resolve(String(next)); i += 1; }
    else throw new Error(`unknown argument ${arg}`);
  }
  for (const arm of options.arms) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_ARMS, arm)) {
      throw new Error(`unknown arm ${arm}; known: ${Object.keys(DEFAULT_ARMS).join(', ')}`);
    }
  }
  if (!Number.isFinite(options.budgetCpu) || options.budgetCpu <= 0) {
    throw new Error('--budget-cpu must be a positive number of seconds');
  }
  return options;
}

function parseTimeFile(text) {
  const parts = String(text).trim().split(/\s+/);
  if (parts.length < 3) return null;
  const user = Number(parts[0]);
  const sys = Number(parts[1]);
  const maxRssKb = Number(parts[2]);
  if (!Number.isFinite(user) || !Number.isFinite(sys)) return null;
  return { user, sys, maxRssKb: Number.isFinite(maxRssKb) ? maxRssKb : null };
}

function runRound({ seed, count, depth, targets, modes, flags, corpusDir, timeout }) {
  const timeFile = join(corpusDir, `.time-${seed}`);
  rmSync(timeFile, { force: true });
  const args = [
    join(EXPR_DIR, 'index.mjs'),
    '--seed', String(seed),
    '--count', String(count),
    '--depth', String(depth),
    '--corpus', corpusDir,
    '--no-history',
  ];
  if (targets && targets.length > 0) args.push('--targets', targets.join(','));
  if (modes && modes.length > 0) args.push('--modes', modes.join(','));
  args.push(...flags);
  const started = Date.now();
  const useTime = existsSync(TIME_BIN);
  const result = useTime
    ? spawnSync(TIME_BIN, ['-o', timeFile, '-f', '%U %S %M', process.execPath, ...args],
      { encoding: 'utf8', timeout, maxBuffer: 256 * 1024 * 1024 })
    : spawnSync(process.execPath, args,
      { encoding: 'utf8', timeout, maxBuffer: 256 * 1024 * 1024 });
  const wallSeconds = (Date.now() - started) / 1000;
  let timing = null;
  if (useTime && existsSync(timeFile)) {
    timing = parseTimeFile(readFileSync(timeFile, 'utf8'));
    rmSync(timeFile, { force: true });
  }
  const cpuSeconds = timing ? timing.user + timing.sys : wallSeconds;
  let report = null;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    report = null;
  }
  return {
    seed,
    cpuSeconds,
    wallSeconds,
    maxRssKb: timing?.maxRssKb ?? null,
    cpuSource: timing ? 'gnu-time' : 'wall',
    report,
    status: result.status,
    error: result.error?.message ?? null,
    stderrTail: String(result.stderr ?? '').slice(-400),
  };
}

export function summarizeCell(arm, seed, rounds) {
  const totals = {
    rounds: rounds.length,
    cpuSeconds: 0,
    wallSeconds: 0,
    maxRssKb: 0,
    cpuSource: rounds[0]?.cpuSource ?? 'wall',
    verified: 0,
    verifiedNonEmi: 0,
    generated: 0,
    compiled: 0,
    executed: 0,
    compile_failed: 0,
    inconclusive: 0,
    mismatched: 0,
    cases: 0,
    variants: 0,
    deadSites: 0,
    exprPoison: 0,
    valuePoison: 0,
    trapPoison: 0,
    noDeadCode: 0,
    rejected: 0,
    feedbackMeasured: 0,
    feedbackFired: 0,
    feedbackFailed: 0,
    parentsUsed: 0,
    queueSaved: 0,
    mutants: 0,
    energy: 0,
    universeSize: 0,
    failures: 0,
    harnessFatal: 0,
    roundErrors: 0,
  };
  const failureKinds = {};
  for (const round of rounds) {
    totals.cpuSeconds += round.cpuSeconds;
    totals.wallSeconds += round.wallSeconds;
    totals.maxRssKb = Math.max(totals.maxRssKb, round.maxRssKb ?? 0);
    const report = round.report;
    if (!report) {
      totals.roundErrors += 1;
      continue;
    }
    const metrics = report.metrics ?? {};
    totals.verified += metrics.verified ?? 0;
    // E rows are a fixed share of every configuration's rows, so the non-EMI
    // share of the verified rows is that share of each configuration's count.
    const expectedPerConfig = report.expectedRowsPerConfig ?? 0;
    const emiRowsPerConfig = report.emiRows ?? 0;
    for (const detail of report.configs?.details ?? []) {
      const verified = detail.metrics?.verified ?? 0;
      totals.verifiedNonEmi += expectedPerConfig > 0
        ? verified * (expectedPerConfig - emiRowsPerConfig) / expectedPerConfig
        : verified;
    }
    totals.generated += metrics.generated ?? 0;
    totals.compiled += metrics.compiled ?? 0;
    totals.executed += metrics.executed ?? 0;
    totals.compile_failed += metrics.compile_failed ?? 0;
    totals.inconclusive += metrics.inconclusive ?? 0;
    totals.mismatched += metrics.mismatched ?? 0;
    totals.cases += report.cases ?? 0;
    const emi = report.emi ?? {};
    totals.variants += emi.variants ?? 0;
    totals.deadSites += emi.deadSites ?? 0;
    totals.exprPoison += emi.exprPoison ?? 0;
    totals.valuePoison += emi.valuePoison ?? 0;
    totals.trapPoison += emi.trapPoison ?? 0;
    totals.noDeadCode += emi.noDeadCode ?? 0;
    totals.rejected += emi.rejected ?? 0;
    const feedback = report.feedback ?? {};
    totals.feedbackMeasured += feedback.measured ?? 0;
    totals.feedbackFired += feedback.fired ?? 0;
    totals.feedbackFailed += feedback.failed ?? 0;
    totals.parentsUsed += report.parents?.used ?? 0;
    totals.queueSaved += report.interesting?.saved ?? 0;
    totals.mutants += report.parents?.mutants ?? 0;
    totals.energy += report.feedback?.energy ?? 0;
    if (report.interesting?.universeSize !== undefined) {
      totals.universeSize = report.interesting.universeSize;
    }
    for (const failure of report.failures ?? []) {
      totals.failures += 1;
      const kind = failure?.kind ?? 'unknown';
      failureKinds[kind] = (failureKinds[kind] ?? 0) + 1;
      if (HARNESS_FAILURE_KINDS.has(kind)) totals.harnessFatal += 1;
    }
  }
  const hours = totals.cpuSeconds / 3600;
  const perHour = value => (hours > 0 ? value / hours : 0);
  return {
    arm,
    seed,
    ...totals,
    failureKinds,
    rates: {
      verifiedPerCpuHour: perHour(totals.verified),
      verifiedNonEmiPerCpuHour: perHour(totals.verifiedNonEmi),
      generatedPerCpuHour: perHour(totals.generated),
      casesPerCpuHour: perHour(totals.cases),
      variantsPerCpuHour: perHour(totals.variants),
      deadSitesPerCpuHour: perHour(totals.deadSites),
      firedPerCpuHour: perHour(totals.feedbackFired),
      queueSavedPerCpuHour: perHour(totals.queueSaved),
      mutantsPerCpuHour: perHour(totals.mutants),
      energyPerCpuHour: perHour(totals.energy),
      failuresPerCpuHour: perHour(totals.failures),
    },
  };
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarizeArm(cells) {
  const summary = {
    seeds: cells.length,
    rounds: cells.reduce((sum, cell) => sum + cell.rounds, 0),
    cpuSeconds: cells.reduce((sum, cell) => sum + cell.cpuSeconds, 0),
    roundErrors: cells.reduce((sum, cell) => sum + cell.roundErrors, 0),
    harnessFatal: cells.reduce((sum, cell) => sum + cell.harnessFatal, 0),
    universeSize: cells.length > 0 ? Math.max(...cells.map(cell => cell.universeSize)) : 0,
    rates: {},
  };
  for (const key of RATE_KEYS) {
    const values = cells.map(cell => cell.rates[key]).sort((a, b) => a - b);
    summary.rates[key] = {
      median: median(values),
      min: values.length > 0 ? values[0] : null,
      max: values.length > 0 ? values[values.length - 1] : null,
    };
  }
  return summary;
}

// Percentile bootstrap of the median.  With fewer than five seeds the
// interval is indicative only; the raw paired differences are always reported.
export function bootstrapMedian(values, { resamples = 2000, seed = 1 } = {}) {
  if (values.length === 0) return [null, null];
  const rng = createRng(seed);
  const medians = [];
  for (let i = 0; i < resamples; i += 1) {
    const sample = [];
    for (let j = 0; j < values.length; j += 1) {
      sample.push(values[rng.int(0, values.length)]);
    }
    medians.push(median(sample));
  }
  medians.sort((a, b) => a - b);
  const low = medians[Math.floor(resamples * 0.025)];
  const high = medians[Math.min(resamples - 1, Math.floor(resamples * 0.975))];
  return [low, high];
}

export function pairedDiff(baseCells, cells, key) {
  const bySeed = new Map(baseCells.map(cell => [String(cell.seed), cell]));
  const pairs = [];
  for (const cell of cells) {
    const base = bySeed.get(String(cell.seed));
    if (!base) continue;
    pairs.push({
      seed: cell.seed,
      base: base.rates[key],
      value: cell.rates[key],
      diff: cell.rates[key] - base.rates[key],
    });
  }
  const diffs = pairs.map(pair => pair.diff);
  return {
    key,
    pairs: pairs.length,
    diffs,
    median: median(diffs),
    ci: bootstrapMedian(diffs),
    positive: diffs.filter(value => value > 0).length,
    negative: diffs.filter(value => value < 0).length,
  };
}

function safeName(value) {
  return String(value).replace(/[^A-Za-z0-9_.-]/g, '_');
}

export function runBench(options) {
  const started = Date.now();
  const cells = [];
  for (const arm of options.arms) {
    for (const seed of options.seeds) {
      cells.push({ arm, seed });
    }
  }
  const order = createRng(options.orderSeed).shuffle(cells.map((_, index) => index));
  const runner = options.roundRunner ?? runRound;
  const results = new Map();
  for (const index of order) {
    const { arm, seed } = cells[index];
    const corpusDir = join(options.corpusRoot, `${safeName(arm)}-${safeName(seed)}`);
    mkdirSync(corpusDir, { recursive: true });
    const rounds = [];
    let cpu = 0;
    for (let round = 0; round < options.maxRounds && cpu < options.budgetCpu; round += 1) {
      const roundSeed = deriveRoundSeed(seed, round);
      const outcome = runner({
        seed: roundSeed,
        count: options.count,
        depth: options.depth,
        targets: options.targets,
        modes: options.modes,
        flags: DEFAULT_ARMS[arm],
        corpusDir,
        timeout: options.timeout,
      });
      rounds.push(outcome);
      cpu += Number.isFinite(outcome.cpuSeconds) ? outcome.cpuSeconds : outcome.wallSeconds;
    }
    results.set(`${arm}|${seed}`, summarizeCell(arm, seed, rounds));
  }
  const armSummaries = {};
  for (const arm of options.arms) {
    armSummaries[arm] = summarizeArm(options.seeds.map(seed => results.get(`${arm}|${seed}`)));
  }
  const baseline = options.arms[0];
  const baseCells = options.seeds.map(seed => results.get(`${baseline}|${seed}`));
  const comparisons = {};
  for (const arm of options.arms.slice(1)) {
    const armCells = options.seeds.map(seed => results.get(`${arm}|${seed}`));
    comparisons[arm] = RATE_KEYS.map(key => pairedDiff(baseCells, armCells, key));
  }
  return {
    ok: Object.values(armSummaries).every(summary =>
      summary.roundErrors === 0 && summary.harnessFatal === 0),
    options: {
      seeds: options.seeds,
      budgetCpu: options.budgetCpu,
      count: options.count,
      depth: options.depth,
      arms: options.arms,
      targets: options.targets,
      modes: options.modes,
      corpusRoot: options.corpusRoot,
      orderSeed: options.orderSeed,
      maxRounds: options.maxRounds,
    },
    cpuSource: [...results.values()][0]?.cpuSource ?? 'wall',
    baseline,
    arms: armSummaries,
    comparisons,
    cells: [...results.values()],
    durationMs: Date.now() - started,
  };
}

function formatRate(rate) {
  if (!rate || rate.median === null) return '-';
  return `${rate.median.toFixed(0)} [${rate.min.toFixed(0)}..${rate.max.toFixed(0)}]`;
}

export function formatTable(report) {
  const lines = [];
  lines.push(`cpu source: ${report.cpuSource}; budget ${report.options.budgetCpu} CPU-s per cell; ` +
    `count ${report.options.count}, depth ${report.options.depth}; order seed ${report.options.orderSeed}`);
  lines.push('arm               seeds rounds cpu_s  verified/CPU-h        nonEMI/CPU-h          cases/CPU-h  variants/CPU-h  dead/CPU-h  fired/CPU-h  queue/CPU-h  mutants/CPU-h  energy/CPU-h  universe  failures   fatal');
  for (const [arm, summary] of Object.entries(report.arms)) {
    const rates = summary.rates;
    lines.push(`${arm.padEnd(17)} ${String(summary.seeds).padStart(5)} ${String(summary.rounds).padStart(6)} ` +
      `${summary.cpuSeconds.toFixed(0).padStart(6)}  ${formatRate(rates.verifiedPerCpuHour).padEnd(20)} ` +
      `${formatRate(rates.verifiedNonEmiPerCpuHour).padEnd(20)} ` +
      `${formatRate(rates.casesPerCpuHour).padEnd(12)} ${formatRate(rates.variantsPerCpuHour).padEnd(14)} ` +
      `${formatRate(rates.deadSitesPerCpuHour).padEnd(11)} ${formatRate(rates.firedPerCpuHour).padEnd(12)} ` +
      `${formatRate(rates.queueSavedPerCpuHour).padEnd(12)} ${formatRate(rates.mutantsPerCpuHour).padEnd(13)} ` +
      `${formatRate(rates.energyPerCpuHour).padEnd(13)} ${String(summary.universeSize).padEnd(9)} ` +
      `${formatRate(rates.failuresPerCpuHour).padEnd(10)} ${summary.harnessFatal}`);
  }
  for (const [arm, diffs] of Object.entries(report.comparisons)) {
    for (const diff of diffs) {
      if (diff.key !== 'verifiedPerCpuHour' && diff.key !== 'verifiedNonEmiPerCpuHour' &&
          diff.key !== 'variantsPerCpuHour' && diff.key !== 'casesPerCpuHour' &&
          diff.key !== 'mutantsPerCpuHour') continue;
      const ci = diff.ci[0] === null ? '-' : `[${diff.ci[0].toFixed(0)}, ${diff.ci[1].toFixed(0)}]`;
      lines.push(`${arm} - ${report.baseline}: ${diff.key} median diff ${diff.median === null ? '-' : diff.median.toFixed(0)} ` +
        `(bootstrap 95% ${ci}), ${diff.positive} up / ${diff.negative} down over ${diff.pairs} seeds`);
    }
  }
  if (report.options.seeds.length < 5) {
    lines.push('note: fewer than five seeds; the bootstrap interval is indicative only');
  }
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const options = parseArgs(process.argv.slice(2));
  const report = runBench(options);
  process.stderr.write(`${formatTable(report)}\n`);
  const json = `${JSON.stringify(report, null, 2)}\n`;
  process.stdout.write(json);
  if (options.out) writeFileSync(options.out, json);
  process.exit(report.ok ? 0 : 1);
}
