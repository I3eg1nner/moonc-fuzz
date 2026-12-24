#!/usr/bin/env node
// Coverage feedback loop for typed expression probes.
// Public API:
//   import { run } from './index.mjs';
//   const report = await run({ targets, modes, seed, count, depth, corpus });

import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { astHash } from '../expr/ast.mjs';
import { buildProgram } from '../expr/emit.mjs';
import {
  checkGenerationLimits,
  GENERATION_LIMITS,
  generateCases,
} from '../expr/generator.mjs';
import { normalizeSeed } from '../expr/prng.mjs';
import {
  ALL_MODES,
  ALL_TARGETS,
  classifyExecutionError,
  runProgram,
} from '../expr/runner.mjs';
import {
  CorpusError,
  STATE_FILE,
  canonicalJson,
  entryId,
  featureUnionOf,
  loadState,
  pruneEntries,
  saveState,
  sha256,
  upsertEntries,
} from './corpus.mjs';
import {
  evaluateLabelledControls,
  mergeControlStats,
} from './controls.mjs';
import { snapshotProcessCpu } from './cpu.mjs';
import { importEvidence } from './evidence.mjs';
import {
  REQUIRED_EXPR_FEATURES,
  REQUIRED_EXPR_TYPES,
  profileGeneratedCases,
} from './features.mjs';

const COVERAGE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(COVERAGE_DIR, '..', '..', '..');
const EXPR_DIR = resolve(COVERAGE_DIR, '..', 'expr');

function failure(kind, message, extra = {}) {
  return { kind, message, ...extra };
}

function truncate(text, max = 2000) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  const head = Math.floor((max - 40) / 2);
  const tail = max - 40 - head;
  return `${value.slice(0, head)}\n...[truncated ${value.length - max + 40} chars]...\n${value.slice(-tail)}`;
}

function validateArrayOption(value, allowed, name, fallback) {
  if (value === undefined) return { value: fallback.slice() };
  if (!Array.isArray(value)) {
    return { error: failure('invalid_option', `${name} must be an array of strings`, { field: name }) };
  }
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !allowed.includes(item)) {
      return {
        error: failure(
          'invalid_option',
          `${name} contains unsupported value ${JSON.stringify(item)}`,
          { field: name, allowed },
        ),
      };
    }
    if (!out.includes(item)) out.push(item);
  }
  if (out.length === 0) {
    return { error: failure('invalid_option', `${name} must not be empty`, { field: name }) };
  }
  return { value: out };
}

function parsePositiveInt(value, field, fallback, max = 1000000) {
  if (value === undefined) return { value: fallback };
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0 || number > max) {
    return {
      error: failure('invalid_option', `${field} must be an integer in [1, ${max}]`, {
        field,
        value,
      }),
    };
  }
  return { value: number };
}

function normalizeCpuSnapshot(value) {
  if (!value || typeof value !== 'object') {
    return { ok: false, source: 'unknown', reason: 'missing CPU snapshot' };
  }
  if (value.ok === false) {
    return {
      ok: false,
      source: value.source ?? 'unknown',
      reason: value.reason ?? 'CPU accounting unavailable',
    };
  }
  if (Number.isFinite(value.totalSeconds)) {
    return {
      ok: true,
      source: value.source ?? 'hook',
      totalSeconds: value.totalSeconds,
      selfSeconds: Number.isFinite(value.selfSeconds) ? value.selfSeconds : null,
      childSeconds: Number.isFinite(value.childSeconds) ? value.childSeconds : null,
    };
  }
  if (Number.isFinite(value.user) || Number.isFinite(value.system)) {
    const totalSeconds = ((Number(value.user) || 0) + (Number(value.system) || 0)) / 1_000_000;
    return {
      ok: true,
      source: value.source ?? 'hook_parent_only',
      totalSeconds,
      selfSeconds: totalSeconds,
      childSeconds: 0,
    };
  }
  return { ok: false, source: value.source ?? 'unknown', reason: 'invalid CPU snapshot' };
}

function errorReport(kind, message, extra = {}) {
  return {
    ok: false,
    checks: 0,
    failures: [failure(kind, message, extra)],
    warnings: [],
    metrics: {
      generated: 0,
      compiled: 0,
      executed: 0,
      verified: 0,
      mismatched: 0,
      compile_failed: 0,
      inconclusive: 0,
      coverage: {
        compiler: { status: 'unknown', ok: false, source: 'historical' },
        languageFeatures: {
          status: 'unknown',
          ok: false,
          source: 'unknown',
          measuredInCurrentRun: false,
          covered: [],
          missing: [],
          items: {},
        },
        verifiedBehavior: {
          status: 'unknown',
          checks: 0,
          passed: 0,
          failed: 0,
          verifiedRows: 0,
          source: 'current',
        },
      },
      saturation: { curve: [], saturated: false, plateauRounds: 0, legacyCurves: [] },
      throughput: {
        wallMs: 0,
        wallSeconds: 0,
        cpuStatus: 'unknown',
        cpuSource: 'unknown',
        cpuSeconds: null,
        selfCpuSeconds: null,
        childCpuSeconds: null,
        cases: 0,
        checks: 0,
        verifiedChecks: 0,
        casesPerCpuHour: null,
        checksPerCpuHour: null,
        verifiedChecksPerCpuHour: null,
        verifiedPerCpuHour: null,
      },
      pruning: null,
      controls: {
        status: 'unknown',
        total: 0,
        labeled: { positive: 0, negative: 0 },
        truePositive: 0,
        falsePositive: 0,
        trueNegative: 0,
        falseNegative: 0,
        falsePositiveRate: null,
        falseNegativeRate: null,
      },
    },
    ...extra,
  };
}

function collectSeenFeatures(entries) {
  return new Set(featureUnionOf(entries));
}

function expressionCaseKey(item) {
  const astDigest = astHash(item.ast);
  const inputsDigest = sha256(canonicalJson(item.inputs));
  return {
    key: `expr:${astDigest}:${inputsDigest}`,
    astDigest,
    inputsDigest,
  };
}

function scoreCandidate({ seed, generated, profile, seen, seenCaseKeys }) {
  const newFeatures = profile.features.filter(feature => !seen.has(feature));
  const newSemantic = newFeatures.filter(feature =>
    feature.startsWith('expr:semantic:') || feature.startsWith('expr:context:'));
  const novelCases = generated.cases.filter(item =>
    !seenCaseKeys.has(expressionCaseKey(item).key)).length;
  const missingCount = profile.missingTypes.length + profile.missingFeatures.length;
  const score = (profile.complete ? 0 : -missingCount * 1_000_000) +
    newFeatures.length * 100 + newSemantic.length * 10 +
    novelCases * 2 + profile.features.length;
  return {
    seed: generated.seed,
    requestedSeed: seed,
    score,
    novelty: newFeatures.length,
    semanticNovelty: newSemantic.length,
    novelCases,
    newFeatureCount: newFeatures.length,
    sampleNewFeatures: newFeatures.slice(0, 16),
    features: profile.features.length,
    complete: profile.complete,
    missingTypes: profile.missingTypes,
    missingFeatures: profile.missingFeatures,
    typeCounts: profile.typeCounts,
    featureCounts: profile.featureCounts,
  };
}

function buildCaseEntries({ generated, profile, round }) {
  const entries = [];
  for (let index = 0; index < generated.cases.length; index += 1) {
    const item = generated.cases[index];
    const profiled = profile.caseProfiles[index];
    const { key, astDigest, inputsDigest } = expressionCaseKey(item);
    entries.push({
      id: entryId(key),
      key,
      kind: 'expr_case',
      source: 'current',
      origin: 'expr_generator',
      seed: generated.seed,
      count: generated.count,
      depth: generated.depth,
      caseId: item.id,
      type: item.type,
      feature: item.feature,
      astHash: astDigest,
      astSize: profiled.size,
      inputsHash: inputsDigest,
      inputs: item.inputs,
      ast: item.ast,
      features: profiled.features,
      structure: profiled.structure,
      semantic: profiled.semantic,
      round,
      verified: null,
      verification: { attempted: false, checks: 0, failedConfigs: [] },
      prunable: true,
    });
  }
  return entries;
}

function classifyExecutionStage(error) {
  const text = `${error?.message ?? ''}\n${error?.stderr ?? ''}\n${error?.stdout ?? ''}`;
  if (/Oops, the compiler has encountered an unexpected situation|This is a bug in the compiler|Compiler args:\s+\S*moonc\s+link-core/i.test(text)) {
    return 'compile';
  }
  if (/\bENOENT\b|spawn\s+\S+\s+ENOENT/i.test(text)) return 'environment';
  if (/moonc|compile|compil|syntax error|type mismatch|parse error|link(?:er|ing)? failed|error\[|Error:|cannot find|undeclared|undefined/i.test(text)) {
    return 'compile';
  }
  return 'runtime';
}

function emptyPipeline() {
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

function judgeResult(result, built, config) {
  const checks = Number.isFinite(result?.checks)
    ? result.checks : built.expectedRows.length;
  if (result?.executionError) {
    const message = result.executionError.message ?? 'execution error';
    const classification = classifyExecutionError(result.executionError.stderr, message);
    const stage = classifyExecutionStage(result.executionError);
    const kind = stage === 'compile'
      ? (classification === 'toolchain_ice' ? 'toolchain_ice' : 'compile_failed')
      : classification === 'toolchain_ice' ? 'toolchain_ice' : 'execution';
    return {
      checks,
      executionError: true,
      stage,
      compileFailed: stage === 'compile',
      failures: [{
        kind,
        classification,
        stage,
        toolchainIssue: classification === 'toolchain_ice',
        message,
        config: { target: config.target, mode: config.mode },
        configLabel: `${config.target}/${config.mode}`,
        stdout: truncate(result.executionError.stdout, 2000),
        stderr: truncate(result.executionError.stderr, 2000),
      }],
    };
  }
  let all = Array.isArray(result?.all)
    ? result.all.slice()
    : Array.isArray(result?.failures) ? result.failures.slice() : [];
  if (all.length === 0) {
    for (const key of ['mismatches', 'missing', 'duplicate', 'malformed', 'unknown']) {
      if (Array.isArray(result?.[key]) && result[key].length > 0) {
        all.push(...result[key]);
      }
    }
  }
  if (result?.ok === false && all.length === 0) {
    all = [{
      kind: 'execution',
      message: 'executor reported ok=false without failure details',
    }];
  }
  const compileFailed = all.length > 0 && all.every(item =>
    item?.stage === 'compile' || /compile/i.test(String(item?.kind ?? '')));
  return {
    checks,
    executionError: false,
    stage: compileFailed ? 'compile' : 'run',
    compileFailed,
    failures: all.map(item => ({
      ...item,
      kind: item.kind ?? 'failure',
      config: { target: config.target, mode: config.mode },
      configLabel: `${config.target}/${config.mode}`,
    })),
  };
}

function rowPipelineCount(judged, expectedRows, expectedById) {
  const total = expectedRows.length;
  if (judged.compileFailed) {
    return {
      compiled: 0,
      executed: 0,
      mismatched: 0,
      verified: 0,
      inconclusive: total,
      compile_failed: 1,
    };
  }
  if (judged.executionError) {
    return {
      compiled: judged.stage === 'runtime' ? total : 0,
      executed: 0,
      mismatched: 0,
      verified: 0,
      inconclusive: total,
      compile_failed: 0,
    };
  }
  const mismatchedIds = new Set();
  const inconclusiveIds = new Set();
  let mismatchExtra = 0;
  let inconclusiveExtra = 0;
  let globalInconclusive = false;
  for (const item of judged.failures) {
    const kind = String(item.kind ?? '');
    const id = item.id ?? (item.caseId !== undefined && item.rowKind !== undefined
      ? `${item.caseId}.${item.rowKind}.${item.inputIndex ?? 0}` : null);
    if (kind === 'value_mismatch') {
      if (id && expectedById.has(id)) mismatchedIds.add(id);
      else mismatchExtra += 1;
    } else if (kind === 'missing' || kind === 'duplicate') {
      if (id && expectedById.has(id)) inconclusiveIds.add(id);
      else inconclusiveExtra += 1;
    } else if (kind === 'unknown' || kind === 'malformed') {
      inconclusiveExtra += 1;
    } else if (id && expectedById.has(id)) {
      inconclusiveIds.add(id);
    } else {
      globalInconclusive = true;
    }
  }
  if (globalInconclusive) {
    return {
      compiled: total,
      executed: total,
      mismatched: 0,
      verified: 0,
      inconclusive: total,
      compile_failed: 0,
    };
  }
  const mismatched = Math.min(total, mismatchedIds.size + mismatchExtra);
  const inconclusive = Math.min(total - mismatched,
    inconclusiveIds.size + inconclusiveExtra);
  return {
    compiled: total,
    executed: total,
    mismatched,
    verified: Math.max(0, total - mismatched - inconclusive),
    inconclusive,
    compile_failed: 0,
  };
}

async function runConfigs({ cases, built, targets, modes, options, failures }) {
  const configs = [];
  const details = [];
  const pipeline = emptyPipeline();
  const expectedById = new Map(built.expectedRows.map(row => [row.id, row]));
  let checks = 0;
  let attempted = 0;
  let errored = 0;
  let compileFailedConfigs = 0;
  for (const target of targets) {
    for (const mode of modes) {
      const config = { target, mode };
      configs.push(config);
      if (options.skipExecution === true) {
        pipeline.generated += built.expectedRows.length;
        pipeline.inconclusive += built.expectedRows.length;
        details.push({
          target, mode, attempted: false, status: 'unknown', checks: 0, failures: 0,
        });
        continue;
      }
      attempted += 1;
      const args = {
        cases,
        source: built.source,
        expectedRows: built.expectedRows,
        argTokens: built.argTokens,
        config,
        timeout: options.timeout ?? 120000,
        env: options.env,
      };
      let result;
      try {
        result = typeof options.runProgramHook === 'function'
          ? await options.runProgramHook(args)
          : runProgram(args);
      } catch (error) {
        result = {
          ok: false,
          checks: built.expectedRows.length,
          executionError: {
            message: error.message,
            stderr: error.stack ?? '',
            stdout: '',
          },
        };
      }
      const judged = judgeResult(result, built, config);
      const rows = rowPipelineCount(judged, built.expectedRows, expectedById);
      pipeline.generated += built.expectedRows.length;
      pipeline.compiled += rows.compiled;
      pipeline.executed += rows.executed;
      pipeline.verified += rows.verified;
      pipeline.mismatched += rows.mismatched;
      pipeline.compile_failed += rows.compile_failed;
      pipeline.inconclusive += rows.inconclusive;
      checks += judged.checks;
      if (judged.executionError) errored += 1;
      if (judged.compileFailed) compileFailedConfigs += 1;
      for (const item of judged.failures) {
        const record = {
          ...item,
          round: options.roundIndex,
          seed: options.seed,
          count: options.count,
          depth: options.depth,
        };
        failures.push(record);
      }
      details.push({
        target,
        mode,
        attempted: true,
        status: judged.failures.length === 0 ? 'passed' : 'failed',
        checks: judged.checks,
        failures: judged.failures.length,
        executionError: judged.executionError,
        compileFailed: judged.compileFailed,
        stage: judged.stage,
        pipeline: rows,
      });
    }
  }
  const passed = details.filter(item => item.status === 'passed').length;
  const failed = details.filter(item => item.status === 'failed').length;
  return {
    attempted: attempted > 0,
    attemptedConfigs: attempted,
    checks,
    failures: [],
    configs: details,
    pipeline,
    summary: {
      status: attempted === 0 ? 'unknown' : 'measured',
      ok: attempted > 0 && failed === 0 && errored === 0 && compileFailedConfigs === 0,
      checks,
      passed,
      failed,
      attemptedConfigs: attempted,
      totalConfigs: configs.length,
      executionErrors: errored,
      compileFailedConfigs,
      details,
    },
  };
}

function markEntryVerification(entries, built, caseFailures, globalFailure, attempted, configCount) {
  const failuresById = new Map();
  for (const item of caseFailures) {
    const caseId = item.caseId !== undefined
      ? String(item.caseId)
      : typeof item.id === 'string' && /^\d+\./.test(item.id) ? item.id.split('.')[0] : null;
    if (caseId === null) continue;
    failuresById.set(caseId, (failuresById.get(caseId) ?? 0) + 1);
  }
  const rowCounts = new Map();
  for (const row of built.expectedRows) {
    const key = String(row.caseId);
    rowCounts.set(key, (rowCounts.get(key) ?? 0) + 1);
  }
  for (const entry of entries) {
    entry.verification = {
      attempted,
      checks: attempted ? (rowCounts.get(String(entry.caseId)) ?? 0) * configCount : 0,
      failedConfigs: attempted && (globalFailure || failuresById.has(String(entry.caseId)))
        ? ['failed'] : [],
    };
    if (!attempted) entry.verified = null;
    else entry.verified = !(globalFailure || failuresById.has(String(entry.caseId)));
  }
}

function languageFeaturesReport({ selectedProfiles, campaignEvidence, realEvidence, rounds }) {
  const typeCounts = {};
  const featureCounts = {};
  for (const profile of selectedProfiles) {
    for (const [type, count] of Object.entries(profile.typeCounts)) {
      typeCounts[type] = (typeCounts[type] ?? 0) + count;
    }
    for (const [name, count] of Object.entries(profile.featureCounts)) {
      featureCounts[name] = (featureCounts[name] ?? 0) + count;
    }
  }
  const covered = [];
  const missing = [];
  const items = {};
  for (const type of REQUIRED_EXPR_TYPES) {
    const count = typeCounts[type] ?? 0;
    items[`type:${type}`] = { status: count > 0 ? 'measured' : 'unknown', count };
    if (count > 0) covered.push(`type:${type}`);
    else missing.push(`type:${type}`);
  }
  for (const name of REQUIRED_EXPR_FEATURES) {
    const count = featureCounts[name] ?? 0;
    items[`feature:${name}`] = { status: count > 0 ? 'measured' : 'unknown', count };
    if (count > 0) covered.push(`feature:${name}`);
    else missing.push(`feature:${name}`);
  }
  const currentMeasured = selectedProfiles.length > 0;
  return {
    status: !currentMeasured ? 'unknown' : missing.length === 0 ? 'measured' : 'partial',
    ok: currentMeasured && missing.length === 0,
    source: 'current',
    measuredInCurrentRun: true,
    required: {
      types: REQUIRED_EXPR_TYPES,
      features: REQUIRED_EXPR_FEATURES,
    },
    covered,
    missing,
    items,
    typeCounts,
    featureCounts,
    rounds,
    realSamples: {
      source: 'historical',
      measuredInCurrentRun: false,
      status: realEvidence.status,
      sampled: realEvidence.sampled,
      duplicates: realEvidence.duplicates,
      featureCounts: realEvidence.featureCounts,
    },
    semanticCampaign: {
      source: 'historical',
      measuredInCurrentRun: false,
      status: campaignEvidence.status,
      verifiedChecks: campaignEvidence.verifiedChecks,
      suites: campaignEvidence.suites?.length ?? 0,
      rounds: campaignEvidence.rounds?.length ?? 0,
    },
  };
}

function finalizeReport({
  ok,
  checks,
  failures,
  warnings,
  requireCompilerCoverage,
  seed,
  count,
  depth,
  targets,
  modes,
  rounds,
  corpusDir,
  statePath,
  state,
  evidence,
  corpusStats,
  selectionRounds,
  roundResults,
  selectedProfiles,
  controls,
  executionSummary,
  metricsExtra,
}) {
  const language = languageFeaturesReport({
    selectedProfiles,
    campaignEvidence: evidence.campaigns,
    realEvidence: evidence.realSamples,
    rounds,
  });
  const legacyCurves = (evidence.legacy.curves ?? []).slice(0, 8);
  const compiler = {
    status: evidence.legacy.status,
    ok: evidence.legacy.status === 'measured',
    source: 'historical',
    measuredInCurrentRun: false,
    required: requireCompilerCoverage,
    reportCount: evidence.legacy.reportCount,
    measuredCount: evidence.legacy.measuredCount,
    explicit: evidence.legacy.explicit,
    discovered: evidence.legacy.discovered,
    sources: evidence.legacy.sources,
    observedFuncs: evidence.legacy.observedFuncs,
    baselineFuncs: evidence.legacy.baselineFuncs,
    edgeKeys: evidence.legacy.edgeKeys,
    edgeNew: evidence.legacy.edgeNew,
    coverageAdds: evidence.legacy.coverageAdds,
    traceCompleted: evidence.legacy.traceCompleted,
    traceFailed: evidence.legacy.traceFailed,
    edgeSaturated: evidence.legacy.edgeSaturated,
    curves: legacyCurves,
  };
  const verified = {
    ...executionSummary,
    status: executionSummary.status,
    ok: executionSummary.ok === true && executionSummary.status === 'measured' &&
      executionSummary.pipeline?.compile_failed === 0 &&
      executionSummary.pipeline?.mismatched === 0 &&
      executionSummary.pipeline?.inconclusive === 0 &&
      executionSummary.pipeline?.verified > 0,
    source: 'current',
    measuredInCurrentRun: true,
    checks: executionSummary.checks,
    passed: executionSummary.passed,
    failed: executionSummary.failed,
  };
  const pipeline = executionSummary.pipeline ?? emptyPipeline();
  const featureUniverse = featureUnionOf(state.entries);
  const curve = roundResults.map(item => ({
    round: item.round,
    seed: item.selectedSeed,
    casesAdded: item.casesAdded,
    duplicates: item.duplicates,
    newFeatures: item.newFeatures,
    cumulativeFeatures: item.cumulativeFeatures,
    entries: item.entries,
    checks: item.checks,
    controls: {
      truePositive: item.controls.truePositive,
      falsePositive: item.controls.falsePositive,
      trueNegative: item.controls.trueNegative,
      falseNegative: item.controls.falseNegative,
    },
  }));
  let plateauRounds = 0;
  for (let index = roundResults.length - 1; index >= 0; index -= 1) {
    if (roundResults[index].newFeatures === 0) plateauRounds += 1;
    else break;
  }
  const saturated = roundResults.length > 0 &&
    roundResults[roundResults.length - 1].newFeatures === 0;
  const throughput = metricsExtra.throughput;
  const controlsSummary = {
    ...controls,
    entries: controls.entries.length > 64
      ? controls.entries.slice(0, 64) : controls.entries,
  };
  const report = {
    ok,
    checks,
    failures,
    warnings,
    requireCompilerCoverage,
    seed,
    count,
    depth,
    targets,
    modes,
    rounds,
    corpus: {
      path: corpusDir,
      stateFile: statePath,
      ...corpusStats,
      entries: state.entries.length,
      uniqueFeatures: featureUniverse.length,
    },
    selection: {
      rounds: selectionRounds,
      last: selectionRounds[selectionRounds.length - 1] ?? null,
    },
    coverage: {
      compiler,
      languageFeatures: language,
      verifiedBehavior: verified,
    },
    controls: controlsSummary,
    evidence: {
      legacy: { ...evidence.legacy, curves: legacyCurves },
      campaigns: {
        source: 'historical',
        measuredInCurrentRun: false,
        status: evidence.campaigns.status,
        reportCount: evidence.campaigns.reportCount,
        measuredCount: evidence.campaigns.measuredCount,
        sources: evidence.campaigns.sources,
        verifiedChecks: evidence.campaigns.verifiedChecks,
        suites: evidence.campaigns.suites,
        rounds: evidence.campaigns.rounds,
        reports: evidence.campaigns.reports,
      },
      realSamples: evidence.realSamples,
      errors: evidence.errors,
    },
    metrics: {
      generated: pipeline.generated,
      compiled: pipeline.compiled,
      executed: pipeline.executed,
      verified: pipeline.verified,
      mismatched: pipeline.mismatched,
      compile_failed: pipeline.compile_failed,
      inconclusive: pipeline.inconclusive,
      coverage: {
        compiler: {
          status: compiler.status,
          measured: compiler.ok,
          source: 'historical',
          measuredInCurrentRun: false,
          required: compiler.required,
          observedFuncs: compiler.observedFuncs,
          baselineFuncs: compiler.baselineFuncs,
          edgeKeys: compiler.edgeKeys,
          edgeNew: compiler.edgeNew,
          coverageAdds: compiler.coverageAdds,
        },
        languageFeatures: {
          status: language.status,
          ok: language.ok,
          source: language.source,
          measuredInCurrentRun: language.measuredInCurrentRun,
          covered: language.covered,
          missing: language.missing,
          items: language.items,
          required: language.required,
          typeCounts: language.typeCounts,
          featureCounts: language.featureCounts,
        },
        verifiedBehavior: {
          status: verified.status,
          ok: verified.ok,
          source: 'current',
          measuredInCurrentRun: true,
          checks: verified.checks,
          passed: verified.passed,
          failed: verified.failed,
          attemptedConfigs: verified.attemptedConfigs,
          totalConfigs: verified.totalConfigs,
          generatedRows: pipeline.generated,
          compiledRows: pipeline.compiled,
          executedRows: pipeline.executed,
          verifiedRows: pipeline.verified,
          mismatchedRows: pipeline.mismatched,
          compileFailedConfigs: pipeline.compile_failed,
          inconclusiveRows: pipeline.inconclusive,
        },
      },
      saturation: {
        curve,
        saturated,
        plateauRounds,
        legacyCurves,
      },
      throughput,
      pruning: state.lastPrune,
      corpus: {
        entries: state.entries.length,
        uniqueFeatures: featureUniverse.length,
        added: corpusStats.added,
        duplicates: corpusStats.duplicates,
        removed: corpusStats.pruned?.removed ?? 0,
        coveragePreserved: corpusStats.pruned?.coveragePreserved ?? null,
      },
      controls: {
        status: controls.status,
        total: controls.total,
        labeled: controls.labeled,
        truePositive: controls.truePositive,
        falsePositive: controls.falsePositive,
        trueNegative: controls.trueNegative,
        falseNegative: controls.falseNegative,
        unmeasured: controls.unmeasured,
        falsePositiveRate: controls.falsePositiveRate,
        falseNegativeRate: controls.falseNegativeRate,
        precision: controls.precision,
        recall: controls.recall,
      },
      cases: {
        generated: metricsExtra.casesSelected ?? 0,
      },
    },
    roundRuns: roundResults,
    durationMs: metricsExtra.wallMs,
    wallSeconds: metricsExtra.wallSeconds,
    cpuSeconds: metricsExtra.cpuSeconds,
  };
  return report;
}

export async function run(options = {}) {
  if (options.selfTest) {
    const { runSelfTests } = await import('./self_test.mjs');
    return await runSelfTests(options);
  }
  const startedWall = Date.now();
  const cpuHook = typeof options.cpuUsageHook === 'function'
    ? options.cpuUsageHook : snapshotProcessCpu;
  let cpuStart;
  try {
    cpuStart = normalizeCpuSnapshot(cpuHook());
  } catch (error) {
    cpuStart = normalizeCpuSnapshot({ ok: false, reason: error.message });
  }
  const seedInput = options.seed ?? 1;
  const seedNumber = Number(seedInput);
  if (!Number.isFinite(seedNumber)) {
    return errorReport('invalid_option', 'seed must be a finite number', { seed: seedInput });
  }
  const seed = normalizeSeed(seedNumber);
  const targetsCheck = validateArrayOption(options.targets, ALL_TARGETS, 'targets', ALL_TARGETS);
  if (targetsCheck.error) return errorReport(targetsCheck.error.kind, targetsCheck.error.message, { failures: [targetsCheck.error] });
  const modesCheck = validateArrayOption(options.modes, ALL_MODES, 'modes', ALL_MODES);
  if (modesCheck.error) return errorReport(modesCheck.error.kind, modesCheck.error.message, { failures: [modesCheck.error] });
  const targets = targetsCheck.value;
  const modes = modesCheck.value;
  const limitCheck = checkGenerationLimits({
    count: options.count,
    depth: options.depth,
  });
  if (!limitCheck.ok) {
    return errorReport('limit', limitCheck.message, {
      failures: [{
        kind: 'limit',
        field: limitCheck.field,
        message: limitCheck.message,
        limits: GENERATION_LIMITS,
      }],
      seed,
      count: options.count ?? 16,
      depth: options.depth ?? 3,
      targets,
      modes,
      limits: GENERATION_LIMITS,
    });
  }
  const count = limitCheck.count;
  const depth = limitCheck.depth;
  const roundsCheck = parsePositiveInt(options.rounds, 'rounds', 1, 32);
  if (roundsCheck.error) {
    return errorReport(roundsCheck.error.kind, roundsCheck.error.message, { failures: [roundsCheck.error] });
  }
  const rounds = roundsCheck.value;
  const capCheck = parsePositiveInt(options.corpusCap, 'corpusCap', 256, 100000);
  if (capCheck.error) {
    return errorReport(capCheck.error.kind, capCheck.error.message, { failures: [capCheck.error] });
  }
  const corpusCap = capCheck.value;
  const poolCheck = parsePositiveInt(
    options.candidatePool,
    'candidatePool',
    4,
    64,
  );
  if (poolCheck.error) {
    return errorReport(poolCheck.error.kind, poolCheck.error.message, { failures: [poolCheck.error] });
  }
  const candidatePool = poolCheck.value;
  let candidateSeeds;
  if (options.candidateSeeds !== undefined) {
    if (!Array.isArray(options.candidateSeeds) || options.candidateSeeds.length === 0 ||
        options.candidateSeeds.some(item => !Number.isFinite(Number(item)))) {
      const item = failure('invalid_option', 'candidateSeeds must be a non-empty array of finite numbers', {
        field: 'candidateSeeds',
      });
      return errorReport(item.kind, item.message, { failures: [item] });
    }
    candidateSeeds = [...new Set(options.candidateSeeds.map(item => normalizeSeed(Number(item))))];
  } else {
    candidateSeeds = Array.from({ length: candidatePool },
      (_, index) => normalizeSeed(seed + index));
  }
  const corpusDir = options.corpus === undefined
    ? join(COVERAGE_DIR, 'corpus')
    : resolve(String(options.corpus));
  if (corpusDir === EXPR_DIR || corpusDir.startsWith(`${EXPR_DIR}${sep}`)) {
    const item = failure(
      'corpus_invalid',
      'coverage corpus must not be placed inside regressions/semantic_probes/expr',
      { field: 'corpus', path: corpusDir },
    );
    return errorReport(item.kind, item.message, {
      failures: [item],
      corpus: { path: corpusDir },
    });
  }

  let loaded;
  try {
    loaded = loadState(corpusDir);
  } catch (error) {
    if (error instanceof CorpusError) {
      return errorReport('corpus_corrupt', error.message, {
        corpus: { path: corpusDir, stateFile: error.path ?? join(corpusDir, STATE_FILE) },
      });
    }
    throw error;
  }
  const state = loaded.state;
  const failures = [];
  const warnings = [];
  const requireCompilerCoverage = options.requireCompilerCoverage !== false;
  const evidence = importEvidence({
    root: options.evidenceRoot ?? options.root ?? REPO_ROOT,
    legacyReports: options.legacyReports,
    campaignReports: options.campaignReports,
    realSamples: options.realSamples,
    maxRealSamplesPerRoot: options.maxRealSamplesPerRoot,
  });
  for (const item of evidence.errors) {
    failures.push(failure(item.kind ?? 'evidence_error', item.message ?? 'evidence error', {
      source: item.source,
      origin: item.origin,
    }));
  }
  const compactLegacyEvidence = {
    ...evidence.legacy,
    curves: (evidence.legacy.curves ?? []).slice(0, 12),
  };
  state.evidence = {
    source: 'historical',
    measuredInCurrentRun: false,
    legacy: compactLegacyEvidence,
    campaigns: evidence.campaigns,
    realSamples: evidence.realSamples,
    errors: evidence.errors,
  };
  const evidenceUpsert = upsertEntries(state, evidence.entries);
  if (evidence.legacy.status !== 'measured') {
    if (requireCompilerCoverage) {
      failures.push(failure(
        'unknown_coverage',
        'no legacy cmd/fuzz coverage tracking data',
        { category: 'compiler', source: 'historical' },
      ));
    } else {
      warnings.push(failure(
        'untested_compiler_coverage',
        'historical compiler coverage tracking data is absent; compiler.status=unknown (not measured, not passed)',
        { category: 'compiler', source: 'historical', required: false },
      ));
    }
  }
  if (evidence.campaigns.status !== 'measured') {
    warnings.push(failure(
      'untested_historical_campaign',
      'historical semantic_campaign output is absent or unmeasured',
      { category: 'historical_campaign', source: 'historical' },
    ));
  }
  if (evidence.realSamples.status !== 'measured') {
    warnings.push(failure(
      'untested_historical_samples',
      'historical real project samples are absent or unmeasured',
      { category: 'real_samples', source: 'historical' },
    ));
  }

  const selectionRounds = [];
  const roundResults = [];
  const allControlResults = [];
  const selectedProfiles = [];
  let totalChecks = 0;
  let totalExecutionChecks = 0;
  let totalCasesSelected = 0;
  let executionAggregate = {
    attempted: false,
    attemptedConfigs: 0,
    totalConfigs: targets.length * modes.length,
    status: 'unknown',
    ok: false,
    source: 'current',
    measuredInCurrentRun: true,
    checks: 0,
    passed: 0,
    failed: 0,
    executionErrors: 0,
    compileFailedConfigs: 0,
    pipeline: emptyPipeline(),
    details: [],
  };
  const corpusStats = {
    before: state.entries.length - evidenceUpsert.added.length,
    stateEntriesBefore: state.entries.length - evidenceUpsert.added.length,
    evidenceEntries: {
      added: evidenceUpsert.added.length,
      duplicates: evidenceUpsert.duplicates.length,
      updated: evidenceUpsert.updated.length,
    },
    added: 0,
    duplicates: 0,
    updated: 0,
    pruned: null,
  };

  try {
    for (let round = 0; round < rounds; round += 1) {
      const seen = collectSeenFeatures(state.entries);
      const seenCaseKeys = new Set(Array.isArray(state.seenKeys) ? state.seenKeys : []);
      const beforeUnion = new Set(seen);
      const candidateScores = [];
      const candidatePrepared = [];
      for (const candidateSeed of candidateSeeds) {
        let generated;
        try {
          generated = generateCases({ seed: candidateSeed, count, depth });
        } catch (error) {
          failures.push(failure('generation_error', error.message, {
            requestedSeed: candidateSeed,
            round,
          }));
          continue;
        }
        const profile = profileGeneratedCases(generated.cases);
        const scored = scoreCandidate({
          seed: candidateSeed,
          generated,
          profile,
          seen,
          seenCaseKeys,
        });
        candidateScores.push(scored);
        candidatePrepared.push({ generated, profile, scored });
      }
      if (candidatePrepared.length === 0) {
        failures.push(failure('generation_error', 'no candidate seed could be generated', { round }));
        break;
      }
      let selected = candidatePrepared[0];
      for (const candidate of candidatePrepared.slice(1)) {
        if (candidate.scored.score > selected.scored.score) selected = candidate;
      }
      const { generated, profile } = selected;
      const selectionRecord = {
        round,
        requestedSeed: seed,
        candidateSeeds: [...candidateSeeds],
        selectedSeed: generated.seed,
        score: selected.scored.score,
        novelty: selected.scored.novelty,
        semanticNovelty: selected.scored.semanticNovelty,
        novelCases: selected.scored.novelCases,
        complete: selected.scored.complete,
        missingTypes: selected.scored.missingTypes,
        missingFeatures: selected.scored.missingFeatures,
        candidates: candidateScores,
      };
      selectionRounds.push(selectionRecord);
      selectedProfiles.push(profile);
      totalCasesSelected += generated.cases.length;

      const built = buildProgram(generated.cases);
      const caseEntries = buildCaseEntries({ generated, profile, round });
      const failureStart = failures.length;
      const result = await runConfigs({
        cases: generated.cases,
        built,
        targets,
        modes,
        options: {
          ...options,
          round,
          roundIndex: round,
          seed: generated.seed,
          count,
          depth,
        },
        failures,
      });
      const execFailures = failures.slice(failureStart);
      totalChecks += result.checks;
      totalExecutionChecks += result.checks;
      for (const key of Object.keys(executionAggregate.pipeline)) {
        executionAggregate.pipeline[key] += result.pipeline?.[key] ?? 0;
      }
      if (result.attempted) {
        executionAggregate.attempted = true;
        executionAggregate.status = 'measured';
        executionAggregate.attemptedConfigs += result.attemptedConfigs;
        executionAggregate.checks += result.checks;
        executionAggregate.passed += result.summary.passed;
        executionAggregate.failed += result.summary.failed;
        executionAggregate.executionErrors += result.summary.executionErrors;
        executionAggregate.compileFailedConfigs += result.summary.compileFailedConfigs ?? 0;
        executionAggregate.details.push(...result.configs);
      }
      executionAggregate.ok = executionAggregate.attempted &&
        executionAggregate.failed === 0 &&
        executionAggregate.executionErrors === 0 &&
        executionAggregate.compileFailedConfigs === 0 &&
        executionAggregate.pipeline.mismatched === 0 &&
        executionAggregate.pipeline.compile_failed === 0 &&
        executionAggregate.pipeline.inconclusive === 0 &&
        executionAggregate.pipeline.verified > 0;

      const globalFailure = result.configs.some(item => item.executionError) ||
        execFailures.some(item => item.caseId === undefined &&
          !/^\d+\./.test(String(item.id ?? '')));
      markEntryVerification(
        caseEntries,
        built,
        execFailures,
        globalFailure,
        result.attempted,
        targets.length * modes.length,
      );
      const upsert = upsertEntries(state, caseEntries);
      corpusStats.added += upsert.added.length;
      corpusStats.duplicates += upsert.duplicates.length;
      corpusStats.updated += upsert.updated.length;

      const controls = evaluateLabelledControls(built.expectedRows);
      totalChecks += controls.total;
      allControlResults.push(controls);
      for (const entry of controls.entries) {
        if (entry.outcome === 'FP') {
          failures.push(failure(
            'control_false_positive',
            `negative control ${entry.id} was rejected`,
            { control: entry, round },
          ));
        } else if (entry.outcome === 'FN') {
          failures.push(failure(
            'control_false_negative',
            `positive control ${entry.id} was not detected`,
            { control: entry, round },
          ));
        }
      }

      const prune = pruneEntries(state.entries, { maxEntries: corpusCap });
      if (!prune.coveragePreserved) {
        failures.push(failure('prune_coverage_lost', 'corpus pruning dropped coverage features', {
          round,
          coverageBefore: prune.coverageBefore,
          coverageAfter: prune.coverageAfter,
        }));
      }
      state.entries = prune.entries;
      const pruneSummary = {
        before: prune.before,
        after: prune.after,
        removed: prune.removed,
        maxEntries: prune.maxEntries,
        capExceeded: prune.capExceeded,
        coverageBeforeCount: prune.coverageBefore.length,
        coverageAfterCount: prune.coverageAfter.length,
        coveragePreserved: prune.coveragePreserved,
        uniqueFeatures: prune.uniqueFeatures,
      };
      state.lastPrune = pruneSummary;
      corpusStats.pruned = pruneSummary;

      const afterUnion = featureUnionOf(state.entries);
      const afterSet = new Set(afterUnion);
      const newFeatures = afterUnion.filter(feature => !beforeUnion.has(feature));
      const roundChecks = result.checks + controls.total;
      const roundRecord = {
        round,
        requestedSeed: seed,
        selectedSeed: generated.seed,
        count,
        depth,
        casesAdded: upsert.added.length,
        duplicates: upsert.duplicates.length,
        updated: upsert.updated.length,
        newFeatures: newFeatures.length,
        sampleNewFeatures: newFeatures.slice(0, 16),
        cumulativeFeatures: afterSet.size,
        entries: state.entries.length,
        checks: roundChecks,
        verifiedChecks: result.checks,
        pipeline: result.pipeline,
        controls: {
          total: controls.total,
          truePositive: controls.truePositive,
          falsePositive: controls.falsePositive,
          trueNegative: controls.trueNegative,
          falseNegative: controls.falseNegative,
        },
        execution: {
          status: result.attempted ? 'measured' : 'unknown',
          attemptedConfigs: result.attemptedConfigs ?? 0,
          checks: result.checks,
          passed: result.summary?.passed ?? 0,
          failed: result.summary?.failed ?? 0,
        },
      };
      roundResults.push(roundRecord);
      state.history.push({
        round,
        requestedSeed: seed,
        selectedSeed: generated.seed,
        count,
        depth,
        added: upsert.added.length,
        duplicates: upsert.duplicates.length,
        newFeatures: newFeatures.length,
        cumulativeFeatures: afterSet.size,
        checks: roundChecks,
      });
      if (state.history.length > 100) state.history = state.history.slice(-100);
      saveState(corpusDir, state);
    }
  } catch (error) {
    failures.push(failure('run_error', error.message, { stack: error.stack }));
  }

  if (executionAggregate.attempted === false) {
    failures.push(failure(
      'unknown_verification',
      'no semantic backend execution was measured',
      { category: 'verified_behavior' },
    ));
  }
  const mergedControls = mergeControlStats(allControlResults);
  if (mergedControls.status !== 'measured' || mergedControls.total === 0) {
    failures.push(failure(
      'unknown_controls',
      'labelled controls were not measured',
      { category: 'controls' },
    ));
  }
  if (mergedControls.falsePositive > 0) {
    failures.push(failure(
      'controls_false_positive',
      `labelled controls reported ${mergedControls.falsePositive} false positive(s)`,
      { count: mergedControls.falsePositive },
    ));
  }
  if (mergedControls.falseNegative > 0) {
    failures.push(failure(
      'controls_false_negative',
      `labelled controls reported ${mergedControls.falseNegative} false negative(s)`,
      { count: mergedControls.falseNegative },
    ));
  }

  const languagePreview = languageFeaturesReport({
    selectedProfiles,
    campaignEvidence: evidence.campaigns,
    realEvidence: evidence.realSamples,
    rounds,
  });
  if (languagePreview.status === 'unknown') {
    failures.push(failure('unknown_language_features', 'no expression features were measured', {
      category: 'language_features',
    }));
  } else if (languagePreview.status !== 'measured' &&
      options.requireCoverage !== false) {
    failures.push(failure(
      'missing_features',
      `required expression features were not measured: ${languagePreview.missing.join(',')}`,
      { missing: languagePreview.missing, category: 'language_features' },
    ));
  }

  let cpuEnd;
  try {
    cpuEnd = normalizeCpuSnapshot(cpuHook());
  } catch (error) {
    cpuEnd = normalizeCpuSnapshot({ ok: false, reason: error.message });
  }
  const wallMs = Date.now() - startedWall;
  const wallSeconds = wallMs / 1000;
  let cpuSeconds = null;
  let selfCpuSeconds = null;
  let childCpuSeconds = null;
  let cpuSource = cpuEnd.source ?? cpuStart.source ?? 'unknown';
  let cpuStatus = 'unknown';
  let cpuUnknownReason = null;
  if (!cpuStart.ok) {
    cpuUnknownReason = cpuStart.reason ?? 'CPU start snapshot unavailable';
  } else if (!cpuEnd.ok) {
    cpuUnknownReason = cpuEnd.reason ?? 'CPU end snapshot unavailable';
  } else {
    const totalDelta = cpuEnd.totalSeconds - cpuStart.totalSeconds;
    if (Number.isFinite(totalDelta) && totalDelta > 0) {
      cpuStatus = 'measured';
      cpuSeconds = totalDelta;
      cpuSource = cpuStart.source === cpuEnd.source
        ? cpuEnd.source : `${cpuStart.source}->${cpuEnd.source}`;
      if (Number.isFinite(cpuStart.selfSeconds) && Number.isFinite(cpuEnd.selfSeconds)) {
        selfCpuSeconds = Math.max(0, cpuEnd.selfSeconds - cpuStart.selfSeconds);
      }
      if (Number.isFinite(cpuStart.childSeconds) && Number.isFinite(cpuEnd.childSeconds)) {
        childCpuSeconds = Math.max(0, cpuEnd.childSeconds - cpuStart.childSeconds);
      }
    } else {
      cpuUnknownReason = 'non-positive CPU delta';
    }
  }
  const cpuMeasured = cpuStatus === 'measured' && cpuSeconds !== null;
  const verifiedRows = executionAggregate.pipeline.verified;
  const throughput = {
    wallMs,
    wallSeconds,
    cpuStatus,
    cpuSource,
    cpuUnknownReason,
    cpuSeconds: cpuMeasured ? cpuSeconds : null,
    selfCpuSeconds: cpuMeasured ? selfCpuSeconds : null,
    childCpuSeconds: cpuMeasured ? childCpuSeconds : null,
    cpuBasis: cpuMeasured ? 'cpu_with_children' : 'unknown',
    cases: totalCasesSelected,
    checks: totalChecks,
    verifiedChecks: verifiedRows,
    casesPerCpuHour: cpuMeasured ? (totalCasesSelected / cpuSeconds) * 3600 : null,
    checksPerCpuHour: cpuMeasured ? (totalChecks / cpuSeconds) * 3600 : null,
    verifiedChecksPerCpuHour: cpuMeasured ? (verifiedRows / cpuSeconds) * 3600 : null,
    verifiedPerCpuHour: cpuMeasured ? (verifiedRows / cpuSeconds) * 3600 : null,
  };
  const compilerMeasured = evidence.legacy.status === 'measured';
  const compilerGate = requireCompilerCoverage ? compilerMeasured : true;
  const verifiedMeasured = executionAggregate.status === 'measured';
  const pipelineOk = executionAggregate.pipeline.verified > 0 &&
    executionAggregate.pipeline.mismatched === 0 &&
    executionAggregate.pipeline.compile_failed === 0 &&
    executionAggregate.pipeline.inconclusive === 0;
  const languageMeasured = languagePreview.status === 'measured';
  const controlsOk = mergedControls.status === 'measured' &&
    mergedControls.total > 0 &&
    mergedControls.falsePositive === 0 &&
    mergedControls.falseNegative === 0;
  const ok = failures.length === 0 &&
    compilerGate &&
    verifiedMeasured &&
    pipelineOk &&
    languageMeasured &&
    controlsOk;
  const report = finalizeReport({
    ok,
    checks: totalChecks,
    failures,
    warnings,
    requireCompilerCoverage,
    seed,
    count,
    depth,
    targets,
    modes,
    rounds,
    corpusDir,
    statePath: join(corpusDir, STATE_FILE),
    state,
    evidence,
    corpusStats,
    selectionRounds,
    roundResults,
    selectedProfiles,
    controls: mergedControls,
    executionSummary: executionAggregate,
    metricsExtra: {
      wallMs,
      wallSeconds,
      cpuSeconds: cpuMeasured ? cpuSeconds : null,
      throughput,
      casesSelected: totalCasesSelected,
    },
  });
  if (rounds === 0) saveState(corpusDir, state);
  return report;
}

const HELP = `用法: node regressions/semantic_probes/coverage/index.mjs [选项]
  --seed N                 基础种子（默认 1）
  --count N                每个种子生成的表达式用例数（默认 16）
  --depth N                表达式 AST 最大深度（默认 3）
  --targets A,B            wasm,wasm-gc,js,native 子集（默认全部）
  --modes A,B              debug,release 子集（默认全部）
  --corpus DIR             持久化语料目录（默认 coverage/corpus）
  --rounds N               反馈轮数（默认 1）
  --candidate-seeds A,B    候选种子列表；默认 seed..seed+3
  --candidate-pool N       默认候选种子数量（默认 4）
  --corpus-cap N           裁剪后保留条目上限（默认 256，覆盖优先）
  --evidence-root DIR      历史证据根目录（默认仓库根目录）
  --legacy-report PATH     旧 cmd/fuzz 覆盖报告，可重复；默认从 out 动态发现
  --campaign-report PATH   semantic_campaign 报告，可重复；默认读取仓库真实报告
  --real-sample-dir PATH   真实项目样本目录，可重复；默认 seeds_real* 与 package_seeds
  --max-real-samples N     每个真实样本目录最多读取文件数（默认 16）
  --no-require-compiler-coverage
                           无外部编译器跟踪时仅判定特性/语义；compiler.status 保持
                           unknown 并输出未测警告，显式路径失效/损坏仍失败
  --skip-execution         不执行后端（此时已验证行为标 unknown，整体不可通过）
  --self-test              运行自测（无需 MoonBit）
  -h, --help               显示帮助
`;

function parseCliArgs(argv) {
  const options = {};
  const positional = [];
  const addList = (key, value) => {
    if (!options[key]) options[key] = [];
    options[key].push(value);
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const takeValue = (flag) => {
      if (i + 1 >= argv.length) throw new Error(`${flag} requires a value`);
      i += 1;
      return argv[i];
    };
    let flag = arg;
    let inline;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq !== -1) {
      flag = arg.slice(0, eq);
      inline = arg.slice(eq + 1);
    }
    const value = () => (inline !== undefined ? inline : takeValue(flag));
    if (flag === '--help' || flag === '-h') options.help = true;
    else if (flag === '--self-test') options.selfTest = true;
    else if (flag === '--skip-execution' || flag === '--no-execute') options.skipExecution = true;
    else if (flag === '--no-require-compiler-coverage' ||
             flag === '--allow-missing-compiler-coverage') {
      options.requireCompilerCoverage = false;
    } else if (flag === '--require-compiler-coverage') {
      const raw = String(value()).toLowerCase();
      if (!['true', 'false', '1', '0'].includes(raw)) {
        throw new Error('--require-compiler-coverage requires true or false');
      }
      options.requireCompilerCoverage = raw === 'true' || raw === '1';
    } else if (flag === '--seed') options.seed = Number(value());
    else if (flag === '--count') options.count = Number(value());
    else if (flag === '--depth') options.depth = Number(value());
    else if (flag === '--targets') options.targets = String(value()).split(',').filter(Boolean);
    else if (flag === '--modes') options.modes = String(value()).split(',').filter(Boolean);
    else if (flag === '--corpus') options.corpus = value();
    else if (flag === '--rounds') options.rounds = Number(value());
    else if (flag === '--corpus-cap') options.corpusCap = Number(value());
    else if (flag === '--candidate-pool') options.candidatePool = Number(value());
    else if (flag === '--candidate-seeds') {
      options.candidateSeeds = String(value()).split(',').filter(Boolean).map(Number);
    } else if (flag === '--evidence-root') options.evidenceRoot = value();
    else if (flag === '--legacy-report') addList('legacyReports', value());
    else if (flag === '--campaign-report') addList('campaignReports', value());
    else if (flag === '--real-sample-dir') addList('realSamples', value());
    else if (flag === '--max-real-samples') options.maxRealSamplesPerRoot = Number(value());
    else if (flag.startsWith('--')) throw new Error(`unknown option ${flag}`);
    else positional.push(arg);
  }
  if (positional.length > 0) throw new Error(`unexpected positional argument: ${positional[0]}`);
  return options;
}

async function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.log(JSON.stringify(errorReport('cli', error.message), null, 2));
    process.exitCode = 2;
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
    console.log(JSON.stringify(errorReport('fatal', error.message, {
      stack: error.stack,
    }), null, 2));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.log(JSON.stringify(errorReport('fatal', error.message), null, 2));
    process.exitCode = 1;
  });
}
