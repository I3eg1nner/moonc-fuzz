#!/usr/bin/env node
// Seed-reproducible MoonBit stdlib semantic probes.
// Public API:
//   import { run } from './index.mjs';
//   const report = await run({ targets, modes, seed, count, depth, corpus });

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CATEGORIES,
  GENERATION_LIMITS,
  checkGenerationLimits,
  generateCases,
} from './cases.mjs';
import { buildProgram } from './emit.mjs';
import { normalizeSeed } from './prng.mjs';
import {
  ALL_MODES,
  ALL_TARGETS,
  DEFAULT_TIMEOUT,
  classifyExecutionFailure,
  moonEnvironment,
  moonVersion,
  runProgram,
} from './runner.mjs';

const STDLIB_DIR = dirname(fileURLToPath(import.meta.url));

function clipText(text, max = 8000) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  const marker = `\n...[truncated ${value.length - max} chars]...\n`;
  const head = Math.floor((max - marker.length) / 2);
  const tail = max - marker.length - head;
  return value.slice(0, head) + marker + value.slice(value.length - tail);
}

function validateList(value, allowed, name, fallback) {
  let items;
  if (value === undefined) items = fallback.slice();
  else if (typeof value === 'string') items = value.split(',').map(x => x.trim()).filter(Boolean);
  else if (Array.isArray(value)) items = value;
  else throw new Error(`${name} must be an array or comma-separated string`);
  const out = [];
  for (const item of items) {
    if (typeof item !== 'string' || !allowed.includes(item)) {
      throw new Error(`${name} contains unsupported value ${JSON.stringify(item)}`);
    }
    if (!out.includes(item)) out.push(item);
  }
  if (out.length === 0) throw new Error(`${name} must not be empty`);
  return out;
}

const METRIC_KEYS = [
  'generated', 'compiled', 'executed', 'verified',
  'mismatched', 'compile_failed', 'inconclusive',
];

function emptyMetrics() {
  return {
    generated: 0,
    compiled: 0,
    executed: 0,
    verified: 0,
    mismatched: 0,
    compile_failed: 0,
    inconclusive: 0,
  };
}

function addMetrics(target, source) {
  for (const key of METRIC_KEYS) target[key] += source[key] ?? 0;
  return target;
}

const PROTOCOL_ANOMALY_KINDS = new Set([
  'missing', 'duplicate', 'unknown', 'malformed',
]);

function resultCounts(result, expectedCount) {
  if (result.executionError) {
    return {
      checks: 0,
      verified: 0,
      mismatched: 0,
      inconclusive: 0,
    };
  }
  const missing = result.missing?.length ?? 0;
  const duplicate = result.duplicate?.length ?? 0;
  const unknown = result.unknown?.length ?? 0;
  const malformed = result.malformed?.length ?? 0;
  const explicitAnomaly = missing + duplicate + unknown + malformed;
  const allNonValue = (result.all ?? []).filter(item =>
    PROTOCOL_ANOMALY_KINDS.has(item?.kind)).length;
  const anomalies = explicitAnomaly > 0 ? explicitAnomaly : allNonValue;
  const rawChecks = Number.isFinite(result.checks)
    ? Math.max(0, result.checks)
    : expectedCount;
  let verified;
  if (Number.isFinite(result.verified)) {
    verified = Math.max(0, result.verified);
  } else {
    verified = Math.max(
      0,
      Math.min(rawChecks, expectedCount) - missing - duplicate,
    );
  }
  const mismatched = result.mismatches
    ? result.mismatches.filter(item => item?.kind === 'value_mismatch').length
    : (result.all ?? []).filter(item => item?.kind === 'value_mismatch').length;
  const inconclusive = Number.isFinite(result.inconclusiveCount)
    ? result.inconclusiveCount
    : anomalies;
  return {
    checks: verified,
    verified,
    mismatched,
    inconclusive,
  };
}

function metricsForResult(expectedCount, result, counts) {
  const metrics = emptyMetrics();
  metrics.generated = expectedCount;
  if (result.executionError) {
    const failure = result.executionError;
    const info = typeof failure.compileFailed === 'boolean' && failure.stage
      ? failure
      : classifyExecutionFailure(failure);
    if (info.compileFailed) {
      metrics.compile_failed = 1;
    } else {
      if (info.stage === 'runtime') {
        metrics.compiled = 1;
        metrics.executed = 1;
      }
      metrics.inconclusive = 1;
    }
    return metrics;
  }
  metrics.compiled = 1;
  metrics.executed = 1;
  metrics.verified = counts.verified;
  metrics.mismatched = counts.mismatched;
  metrics.inconclusive = counts.inconclusive;
  return metrics;
}

function baseReport() {
  return {
    ok: false,
    checks: 0,
    failures: [],
    seed: 1,
    count: 4,
    depth: 3,
    targets: ALL_TARGETS.slice(),
    modes: ALL_MODES.slice(),
    cases: 0,
    expectedRowsPerConfig: 0,
    expectedRows: 0,
    categories: CATEGORIES.slice(),
    categoryCounts: {},
    configs: { total: 0, passed: 0, failed: 0, details: [] },
    metrics: {
      ...emptyMetrics(),
      clueCounts: { toolchain: 0, core: 0, runtime: 0 },
      failureCounts: {},
      expectedChecks: 0,
      checksCompleted: 0,
    },
    clues: {
      toolchain: { available: null, version: null, errors: [], failures: 0 },
      core: { modules: ['moonbitlang/core/json', 'moonbitlang/core/string', 'moonbitlang/core/encoding/utf8'], categories: CATEGORIES.slice(), failures: 0 },
      runtime: { timeoutMs: DEFAULT_TIMEOUT, failures: 0, configs: [] },
    },
    corpus: { path: null, saved: [], duplicates: [] },
    limits: GENERATION_LIMITS,
    toolchain: null,
    durationMs: 0,
  };
}

function invalidReport(message, extra = {}) {
  const report = baseReport();
  report.failures = [{
    kind: 'limit',
    classification: 'invalid_option',
    clue: 'toolchain',
    message,
    ...extra,
  }];
  report.metrics.clueCounts.toolchain = 1;
  report.metrics.failureCounts.invalid_option = 1;
  report.clues.toolchain.errors = [message];
  report.clues.toolchain.failures = 1;
  return report;
}

function failureSummary(item) {
  const out = { ...item };
  if (typeof out.stderr === 'string') out.stderr = clipText(out.stderr);
  if (typeof out.stdout === 'string') out.stdout = clipText(out.stdout);
  if (typeof out.expected === 'string' && out.expected.length > 4000) {
    out.expected = clipText(out.expected, 4000);
  }
  if (typeof out.observed === 'string' && out.observed.length > 4000) {
    out.observed = clipText(out.observed, 4000);
  }
  return out;
}

function saveEvidence({ corpusDir, seed, count, depth, source, expectedRows, config, result, failures }) {
  const sourceHash = createHash('sha256').update(source).digest('hex');
  const key = JSON.stringify({
    sourceHash,
    config,
    failures: failures.map(item => ({
      kind: item.kind,
      classification: item.classification,
      clue: item.clue,
      id: item.id ?? null,
      lineNumber: item.lineNumber ?? null,
    })),
  });
  const id = createHash('sha256').update(key).digest('hex').slice(0, 16);
  const dir = join(corpusDir, `f_${id}`);
  if (existsSync(dir)) return { id, path: dir, saved: false, duplicate: true };
  mkdirSync(dir, { recursive: true });
  const meta = {
    version: 1,
    id,
    seed,
    count,
    depth,
    config,
    sourceHash,
    failures,
    expectedRows: expectedRows.length,
    checks: result.checks ?? 0,
  };
  writeFileSync(join(dir, 'case.json'), JSON.stringify(meta, null, 2) + '\n');
  writeFileSync(join(dir, 'source.mbt'), source);
  writeFileSync(join(dir, 'expected.json'), JSON.stringify(expectedRows) + '\n');
  writeFileSync(join(dir, 'stdout.log'), String(result.stdout ?? ''));
  writeFileSync(join(dir, 'stderr.log'), String(result.stderr ?? result.executionError?.stderr ?? ''));
  return { id, path: dir, saved: true, duplicate: false };
}

export async function run(options = {}) {
  if (options.selfTest) {
    const { runSelfTests } = await import('./self_test.mjs');
    return await runSelfTests();
  }

  let seed;
  let targets;
  let modes;
  try {
    seed = normalizeSeed(options.seed ?? 1);
    targets = validateList(options.targets, ALL_TARGETS, 'targets', ALL_TARGETS);
    modes = validateList(options.modes, ALL_MODES, 'modes', ALL_MODES);
  } catch (error) {
    return invalidReport(error.message);
  }
  const limitCheck = checkGenerationLimits({
    count: options.count,
    depth: options.depth,
  });
  if (!limitCheck.ok) {
    return invalidReport(limitCheck.message, {
      field: limitCheck.field,
      limits: GENERATION_LIMITS,
    });
  }
  const { count, depth } = limitCheck;
  const timeout = options.timeout ?? DEFAULT_TIMEOUT;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    return invalidReport('timeout must be a positive finite number');
  }
  const started = Date.now();
  const env = options.env ?? moonEnvironment();
  const corpusSetting = options.corpus === undefined
    ? join(STDLIB_DIR, 'corpus')
    : options.corpus;
  const corpusDir = corpusSetting === false || corpusSetting === null
    ? null
    : resolve(String(corpusSetting));

  const generated = generateCases({ seed, count, depth });
  const cases = generated.cases;
  const built = buildProgram(cases);
  const expectedRows = built.expectedRows;
  const source = built.source;
  const configs = [];
  for (const target of targets) {
    for (const mode of modes) configs.push({ target, mode });
  }

  const categoryCounts = {};
  for (const item of cases) {
    categoryCounts[item.category] = (categoryCounts[item.category] ?? 0) + 1;
  }

  const toolchain = options.skipToolchain ? null : moonVersion({ env });
  if (toolchain && !toolchain.ok) {
    const report = baseReport();
    const plannedRows = expectedRows.length * configs.length;
    report.seed = seed;
    report.count = count;
    report.depth = depth;
    report.targets = targets;
    report.modes = modes;
    report.cases = cases.length;
    report.expectedRowsPerConfig = expectedRows.length;
    report.expectedRows = plannedRows;
    report.categoryCounts = categoryCounts;
    report.configs.total = configs.length;
    report.configs.failed = configs.length;
    report.toolchain = toolchain;
    report.corpus.path = corpusDir;
    report.durationMs = Date.now() - started;
    const failure = {
      kind: 'execution_error',
      classification: 'toolchain_missing',
      clue: 'toolchain',
      toolchainIssue: true,
      message: `moon version failed: ${toolchain.error}`,
      errorCode: toolchain.code ?? null,
    };
    report.failures = [failure];
    report.metrics.generated = plannedRows;
    report.metrics.compile_failed = configs.length;
    report.metrics.expectedChecks = plannedRows;
    report.metrics.clueCounts.toolchain = 1;
    report.metrics.failureCounts.toolchain_missing = 1;
    report.clues.toolchain = {
      available: false,
      version: null,
      errors: [toolchain.error],
      failures: 1,
    };
    return report;
  }

  let checks = 0;
  const metrics = emptyMetrics();
  const failures = [];
  const configDetails = [];
  const clueCounts = { toolchain: 0, core: 0, runtime: 0 };
  const failureCounts = {};
  const configResults = [];
  const savedEvidence = [];
  const duplicateEvidence = [];

  for (const config of configs) {
    const configStart = Date.now();
    const args = {
      source,
      expectedRows,
      cases,
      config: { ...config },
      timeout,
      env,
    };
    const result = typeof options.runProgramHook === 'function'
      ? await options.runProgramHook(args)
      : runProgram(args);
    const counts = resultCounts(result, expectedRows.length);
    const configChecks = counts.checks;
    const configMetrics = metricsForResult(expectedRows.length, result, counts);
    checks += configChecks;
    addMetrics(metrics, configMetrics);
    const rawFailures = result.all ?? (result.executionError ? [result.executionError] : []);
    const annotated = rawFailures.map(item => ({
      ...item,
      config: { ...config },
      configLabel: `${config.target}/${config.mode}`,
    }));
    const configClues = new Set();
    for (const item of annotated) {
      const clue = item.clue ?? 'core';
      const classification = item.classification ?? item.kind ?? 'unknown';
      clueCounts[clue] = (clueCounts[clue] ?? 0) + 1;
      failureCounts[classification] = (failureCounts[classification] ?? 0) + 1;
      configClues.add(clue);
      failures.push(failureSummary(item));
    }
    const detail = {
      target: config.target,
      mode: config.mode,
      label: `${config.target}/${config.mode}`,
      ok: Boolean(result.ok) && annotated.length === 0,
      checks: configChecks,
      verified: counts.verified,
      mismatched: counts.mismatched,
      inconclusive: counts.inconclusive,
      metrics: configMetrics,
      clue: configClues.size === 0 ? 'none' : [...configClues].join('+'),
      failures: annotated.length,
      durationMs: Date.now() - configStart,
    };
    configDetails.push(detail);
    configResults.push({ config, result, failures: annotated });
  }

  if (corpusDir) {
    for (const entry of configResults) {
      if (entry.failures.length === 0) continue;
      const saved = saveEvidence({
        corpusDir,
        seed,
        count,
        depth,
        source,
        expectedRows,
        config: entry.config,
        result: entry.result,
        failures: entry.failures,
      });
      if (saved.saved) savedEvidence.push({ id: saved.id, path: saved.path });
      else duplicateEvidence.push({ id: saved.id, path: saved.path });
    }
  }

  const passedConfigs = configDetails.filter(item => item.ok).length;
  const failedConfigs = configDetails.length - passedConfigs;
  const ok = failures.length === 0 && failedConfigs === 0;
  const durationMs = Date.now() - started;
  const toolchainInfo = toolchain ?? {
    ok: null,
    clue: 'toolchain',
    skipped: true,
  };
  const report = {
    ok,
    checks,
    failures,
    seed: generated.seed,
    count,
    depth,
    targets,
    modes,
    cases: cases.length,
    expectedRowsPerConfig: expectedRows.length,
    expectedRows: expectedRows.length * configs.length,
    categories: CATEGORIES.slice(),
    categoryCounts,
    configs: {
      total: configs.length,
      passed: passedConfigs,
      failed: failedConfigs,
      details: configDetails,
    },
    metrics: {
      ...metrics,
      seed: generated.seed,
      count,
      depth,
      configs: configs.length,
      passedConfigs,
      failedConfigs,
      cases: cases.length,
      recordsPerConfig: expectedRows.length,
      expectedChecks: expectedRows.length * configs.length,
      checksCompleted: checks,
      categoryCounts,
      clueCounts,
      failureCounts,
      durationMs,
    },
    clues: {
      toolchain: {
        available: toolchainInfo.ok,
        skipped: Boolean(toolchainInfo.skipped),
        version: toolchainInfo.text ?? null,
        errors: toolchainInfo.ok === false ? [toolchainInfo.error] : [],
        failures: clueCounts.toolchain,
      },
      core: {
        modules: ['moonbitlang/core/json', 'moonbitlang/core/string', 'moonbitlang/core/encoding/utf8'],
        categories: CATEGORIES.slice(),
        failures: clueCounts.core,
      },
      runtime: {
        timeoutMs: timeout,
        failures: clueCounts.runtime,
        configs: configDetails.map(item => ({
          target: item.target,
          mode: item.mode,
          ok: item.ok,
          clue: item.clue,
          durationMs: item.durationMs,
        })),
      },
    },
    corpus: {
      path: corpusDir,
      saved: savedEvidence,
      duplicates: duplicateEvidence,
    },
    limits: GENERATION_LIMITS,
    toolchain: toolchainInfo,
    durationMs,
  };
  return report;
}

function parseCli(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const need = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} requires a value`);
      return argv[++i];
    };
    if (arg === '--seed') options.seed = Number(need());
    else if (arg === '--count') options.count = Number(need());
    else if (arg === '--depth') options.depth = Number(need());
    else if (arg === '--targets') options.targets = need();
    else if (arg === '--modes') options.modes = need();
    else if (arg === '--corpus') options.corpus = need();
    else if (arg === '--timeout') options.timeout = Number(need());
    else if (arg === '--self-test') options.selfTest = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  return options;
}

const HELP = `Usage: node regressions/semantic_probes/stdlib/index.mjs [options]

Options:
  --seed N          deterministic seed (default 1)
  --count N         cases per category, 1..${GENERATION_LIMITS.count} (default 4)
  --depth N         JSON/nesting depth, 1..${GENERATION_LIMITS.depth} (default 3)
  --targets a,b     subset of ${ALL_TARGETS.join(',')}
  --modes a,b       subset of ${ALL_MODES.join(',')}
  --corpus DIR      evidence directory for failures (default stdlib/corpus)
  --timeout MS      per-config moon timeout (default ${DEFAULT_TIMEOUT})
  --self-test       run built-in positive/negative self tests
  --help            show this help

Defaults: targets=${ALL_TARGETS.join(',')} modes=${ALL_MODES.join(',')}
`;

async function main() {
  let options;
  try {
    options = parseCli(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  try {
    const report = await run(options);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      checks: 0,
      failures: [{
        kind: 'harness_error',
        classification: 'harness_error',
        clue: 'toolchain',
        message: error.message,
        stack: error.stack,
      }],
    }, null, 2));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.log(JSON.stringify({
      ok: false,
      checks: 0,
      failures: [{
        kind: 'harness_error',
        classification: 'harness_error',
        clue: 'toolchain',
        message: error.message,
      }],
    }, null, 2));
    process.exitCode = 1;
  });
}
