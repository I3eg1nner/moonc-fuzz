#!/usr/bin/env node
// Seed-reproducible typed AST generation and equivalence checks across four
// MoonBit backends and both build modes.
//
// Public API:
//   import { run } from './index.mjs';
//   const report = await run({ targets, modes, seed, count, depth, corpus });

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { seedToU32 } from './prng.mjs';
import { FEATURES, GENERATION_LIMITS, checkGenerationLimits, generateCases } from './generator.mjs';
import { buildProgram } from './emit.mjs';
import {
  ALL_MODES,
  ALL_TARGETS,
  classifyExecutionError,
  moonEnvironment,
  moonVersion,
  runProgram,
} from './runner.mjs';
import { saveFailure } from './corpus.mjs';

const TYPED_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SEED = 20261222;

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

function resultCounts(result, expectedCount) {
  if (result.executionError) {
    return { checks: 0, verified: 0, mismatched: 0, inconclusive: 0 };
  }
  const missing = result.missing?.length ?? 0;
  const duplicate = result.duplicate?.length ?? 0;
  const unknown = result.unknown?.length ?? 0;
  const malformed = result.malformed?.length ?? 0;
  const anomalies = missing + duplicate + unknown + malformed;
  let verified;
  if (Number.isFinite(result.verified)) {
    verified = Math.max(0, result.verified);
  } else {
    const rawChecks = Number.isFinite(result.checks)
      ? Math.max(0, result.checks)
      : expectedCount;
    verified = Math.max(0, Math.min(rawChecks, expectedCount) - missing - duplicate);
  }
  const mismatched = Number.isFinite(result.mismatched)
    ? Math.max(0, result.mismatched)
    : (result.mismatches ?? result.all ?? [])
      .filter(item => item?.kind === 'value_mismatch').length;
  const inconclusive = Number.isFinite(result.inconclusive)
    ? Math.max(0, result.inconclusive)
    : anomalies;
  return { checks: verified, verified, mismatched, inconclusive };
}

function compileFailedClassification(classification) {
  return classification === 'compile_error' || classification === 'toolchain_ice';
}

function truncate(text, max = 12000) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  return value.slice(0, max) + `\n...[truncated ${value.length - max} chars]...`;
}

function validateArrayOption(value, allowed, name, fallback) {
  if (value === undefined) return fallback.slice();
  if (!Array.isArray(value)) throw new Error(`${name} must be an array of strings`);
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !allowed.includes(item)) {
      throw new Error(`${name} contains unsupported value ${JSON.stringify(item)}`);
    }
    if (!out.includes(item)) out.push(item);
  }
  if (out.length === 0) throw new Error(`${name} must not be empty`);
  return out;
}

function invalidReport(message, extra = {}) {
  return {
    ok: false,
    checks: 0,
    failures: [{ kind: 'invalid_options', message }],
    metrics: {
      ...emptyMetrics(),
      generatedCases: 0,
      runtimeRows: 0,
      verifiedRows: 0,
    },
    ...extra,
  };
}

function configLabel(config) {
  return `${config.target}/${config.mode}`;
}

export async function run(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    return invalidReport('options must be an object');
  }
  if (options.selfTest) {
    const { runSelfTests } = await import('./self_test.mjs');
    return await runSelfTests(options);
  }

  let seed;
  let targets;
  let modes;
  let corpusDir;
  try {
    const rawSeed = options.seed === undefined ? DEFAULT_SEED : options.seed;
    if (typeof rawSeed !== 'number' || !Number.isFinite(rawSeed) || !Number.isInteger(rawSeed)) {
      throw new Error('seed must be a finite integer number');
    }
    seed = rawSeed;
    targets = validateArrayOption(options.targets, ALL_TARGETS, 'targets', ALL_TARGETS);
    modes = validateArrayOption(options.modes, ALL_MODES, 'modes', ALL_MODES);
    corpusDir = options.corpus === undefined
      ? join(TYPED_DIR, 'corpus')
      : resolve(String(options.corpus));
  } catch (error) {
    return invalidReport(error.message);
  }

  const limitCheck = checkGenerationLimits({ count: options.count, depth: options.depth });
  if (!limitCheck.ok) {
    return {
      ...invalidReport(limitCheck.message),
      failures: [{
        kind: 'limit',
        field: limitCheck.field,
        message: limitCheck.message,
        limits: GENERATION_LIMITS,
      }],
      seed: seedToU32(seed),
      targets,
      modes,
    };
  }
  const count = limitCheck.count;
  const depth = limitCheck.depth;
  const timeout = options.timeout ?? 180000;
  const env = options.env ?? moonEnvironment();
  const started = Date.now();
  const toolchain = options.skipToolchain ? null : moonVersion({ env });

  let generated;
  try {
    generated = generateCases({ seed, count, depth });
  } catch (error) {
    return {
      ...invalidReport(error.message),
      seed: seedToU32(seed),
      count,
      depth,
      targets,
      modes,
    };
  }

  const configs = [];
  for (const target of targets) {
    for (const mode of modes) configs.push({ target, mode });
  }

  let checks = 0;
  const failures = [];
  const configDetails = [];
  const corpusSaved = [];
  const corpusDuplicates = [];
  const limitations = [];
  const limitationKeys = new Set();
  const failureKinds = {};
  let expectedRowsPerConfig = 0;
  let runtimeRowsPerConfig = 0;
  const metricsTotals = emptyMetrics();

  for (const config of configs) {
    const built = buildProgram(generated.cases, { target: config.target });
    expectedRowsPerConfig = built.expectedRows.length;
    for (const limitation of built.limitations) {
      const key = `${limitation.feature}:${limitation.target}:${limitation.kind}`;
      if (!limitationKeys.has(key)) {
        limitationKeys.add(key);
        limitations.push(limitation);
      }
    }
    const runArgs = {
      cases: generated.cases,
      source: built.source,
      moonMod: built.moonMod,
      moonPkg: built.moonPkg,
      expectedRows: built.expectedRows,
      config,
      timeout,
      env,
      generated,
    };
    const result = typeof options.runProgramHook === 'function'
      ? await options.runProgramHook(runArgs)
      : runProgram(runArgs);

    if (result.executionError) {
      const classification = classifyExecutionError(
        result.executionError.stderr,
        result.executionError.message,
      );
      const configMetrics = emptyMetrics();
      configMetrics.generated = built.expectedRows.length;
      if (compileFailedClassification(classification)) {
        configMetrics.compile_failed = 1;
      } else {
        if (classification === 'execution_error') {
          configMetrics.compiled = 1;
          configMetrics.executed = 1;
        }
        configMetrics.inconclusive = 1;
      }
      addMetrics(metricsTotals, configMetrics);
      const failure = {
        kind: classification === 'toolchain_ice' ? 'toolchain_ice' : 'execution',
        config: { ...config },
        configLabel: configLabel(config),
        classification,
        toolchainIssue: classification === 'toolchain_ice',
        message: result.executionError.message,
        stdout: truncate(result.executionError.stdout, 4000),
        stderr: truncate(result.executionError.stderr, 16000),
      };
      failureKinds[failure.kind] = (failureKinds[failure.kind] ?? 0) + 1;
      failures.push(failure);
      const save = saveFailure({
        corpusDir,
        failure,
        source: built.source,
        toolchain,
        seed: generated.seed,
      });
      if (save.saved) corpusSaved.push(save.id);
      if (save.duplicate) corpusDuplicates.push(save.id);
      configDetails.push({
        target: config.target,
        mode: config.mode,
        ok: false,
        checks: 0,
        failures: 1,
        classification,
        toolchainIssue: classification === 'toolchain_ice',
        metrics: configMetrics,
        asyncSkipped: built.asyncSkipped,
        limitations: built.limitations,
      });
      continue;
    }

    const rc = resultCounts(result, built.expectedRows.length);
    const configChecks = rc.checks;
    checks += configChecks;
    runtimeRowsPerConfig = Math.max(runtimeRowsPerConfig, configChecks);
    const configMetrics = {
      ...emptyMetrics(),
      generated: built.expectedRows.length,
      compiled: 1,
      executed: 1,
      verified: rc.verified,
      mismatched: rc.mismatched,
      inconclusive: rc.inconclusive,
    };
    addMetrics(metricsTotals, configMetrics);

    const runFailures = Array.isArray(result.all)
      ? result.all
      : (Array.isArray(result.failures) ? result.failures : []);
    for (const rawFailure of runFailures) {
      const failure = {
        ...rawFailure,
        config: { ...config },
        configLabel: configLabel(config),
      };
      failureKinds[failure.kind] = (failureKinds[failure.kind] ?? 0) + 1;
      failures.push(failure);
      const save = saveFailure({
        corpusDir,
        failure,
        source: built.source,
        toolchain,
        seed: generated.seed,
      });
      if (save.saved) corpusSaved.push(save.id);
      if (save.duplicate) corpusDuplicates.push(save.id);
    }
    configDetails.push({
      target: config.target,
      mode: config.mode,
      ok: runFailures.length === 0,
      checks: configChecks,
      failures: runFailures.length,
      metrics: configMetrics,
      asyncSkipped: built.asyncSkipped,
      realAsync: built.realAsync,
      limitations: built.limitations,
    });
  }

  const coveredFeatures = Object.keys(generated.featureCounts).sort();
  const missingFeatures = FEATURES.filter(feature => !generated.featureCounts[feature]);
  const totalExpectedRows = expectedRowsPerConfig * configs.length;
  const durationMs = Date.now() - started;

  const report = {
    ok: failures.length === 0,
    checks,
    failures,
    seed: generated.seed,
    requestedSeed: seed,
    count,
    depth,
    targets,
    modes,
    cases: generated.cases.length,
    expectedRowsPerConfig,
    expectedRows: totalExpectedRows,
    runtimeRows: runtimeRowsPerConfig,
    coveredFeatures,
    missingFeatures,
    featureCounts: generated.featureCounts,
    typeCounts: generated.typeCounts,
    transformCounts: generated.transformCounts,
    configs: {
      total: configs.length,
      passed: configDetails.filter(item => item.ok).length,
      failed: configDetails.filter(item => !item.ok).length,
      details: configDetails,
    },
    limitations,
    corpus: {
      path: corpusDir,
      saved: corpusSaved,
      duplicates: corpusDuplicates,
    },
    metrics: {
      ...metricsTotals,
      generatedCases: generated.cases.length,
      transformedCases: generated.cases.length,
      expectedRowsPerConfig,
      totalExpectedRows,
      runtimeRows: runtimeRowsPerConfig,
      verifiedRows: checks,
      failureCount: failures.length,
      failureKinds,
      featureCounts: generated.featureCounts,
      typeCounts: generated.typeCounts,
      transformCounts: generated.transformCounts,
      coveredFeatures: coveredFeatures.length,
      totalFeatures: FEATURES.length,
      missingFeatures,
      configPassRate: configs.length === 0
        ? 0
        : configDetails.filter(item => item.ok).length / configs.length,
      asyncConfigsVerified: configDetails.filter(item => item.realAsync && item.ok).length,
      asyncConfigsSkipped: configDetails.filter(item => item.asyncSkipped).length,
      limitations,
      durationMs,
      checksPerSecond: durationMs > 0 ? checks / (durationMs / 1000) : 0,
    },
    toolchain,
    durationMs,
  };
  if (options.requireCoverage === true && missingFeatures.length > 0) {
    report.failures.push({
      kind: 'coverage',
      message: `missing features: ${missingFeatures.join(',')}`,
    });
    report.ok = false;
  }
  return report;
}

function parseCliArgs(argv) {
  const options = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--self-test') options.selfTest = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--seed') options.seed = Number(argv[++i]);
    else if (arg === '--count') options.count = Number(argv[++i]);
    else if (arg === '--depth') options.depth = Number(argv[++i]);
    else if (arg === '--targets') {
      options.targets = String(argv[++i] ?? '').split(',').filter(Boolean);
    } else if (arg === '--modes') {
      options.modes = String(argv[++i] ?? '').split(',').filter(Boolean);
    } else if (arg === '--corpus') options.corpus = argv[++i];
    else if (arg.startsWith('--seed=')) options.seed = Number(arg.slice(7));
    else if (arg.startsWith('--count=')) options.count = Number(arg.slice(8));
    else if (arg.startsWith('--depth=')) options.depth = Number(arg.slice(8));
    else if (arg.startsWith('--targets=')) {
      options.targets = arg.slice(10).split(',').filter(Boolean);
    } else if (arg.startsWith('--modes=')) {
      options.modes = arg.slice(8).split(',').filter(Boolean);
    } else if (arg.startsWith('--corpus=')) options.corpus = arg.slice(9);
    else positional.push(arg);
  }
  if (positional.length > 0) options.positional = positional;
  return options;
}

const HELP = `用法: node index.mjs [options]
  --seed N             确定性整数种子（默认 ${DEFAULT_SEED}）
  --count N            类型化用例数（默认 ${FEATURES.length}，覆盖全部特性）
  --depth N            AST 最大深度（默认 3）
  --targets A,B        wasm,wasm-gc,js,native 子集（默认全部四个）
  --modes A,B          debug,release 子集（默认两种）
  --corpus DIR         失败语料目录（默认 typed/corpus）
  --self-test          运行自动化正负例与模型自测（不调用 MoonBit）
  --help               显示帮助
`;

async function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.log(JSON.stringify(invalidReport(error.message), null, 2));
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
      failures: [{ kind: 'fatal', message: error.message, stack: error.stack }],
      metrics: {
        ...emptyMetrics(),
        generatedCases: 0,
        runtimeRows: 0,
        verifiedRows: 0,
      },
    }, null, 2));
    process.exitCode = 1;
  }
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
