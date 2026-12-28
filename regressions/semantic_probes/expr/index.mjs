#!/usr/bin/env node
// Seed-reproducible MoonBit typed expression probes across four backends and
// both build modes. Public API:
//   import { run } from './index.mjs';
//   const report = await run({ seed, count, depth, targets, modes, corpus });

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { astHash, astSize, featuresOf, isWellDefinedAst, SCALAR_TYPES } from './ast.mjs';
import { CONTEXT_KINDS, DEFAULT_CONTEXT_CASES } from './contexts.mjs';
import {
  corpusEntryId,
  executionEvidenceId,
  loadCorpus,
  reproduceEntry,
  saveCorpusEntry,
} from './corpus.mjs';
import { buildProgram } from './emit.mjs';
import {
  checkGenerationLimits,
  GENERATION_LIMITS,
  generateCases,
  mutateInputs,
} from './generator.mjs';
import { createRng } from './prng.mjs';
import { caseFeatures } from './coverage.mjs';
import {
  feedbackAvailable,
  measureCase,
  summarizeFeedback,
} from './feedback.mjs';
import {
  buildEmiForCases,
  classifyEmiFailure,
} from './emi.mjs';
import { canonicalValue, evaluateExpr, wrapInt32 } from './interpreter.mjs';
import { mutateAst } from './mutate.mjs';
import {
  failureSignature,
  minimizeAst,
  runHasSignature,
  signatureKey,
} from './minimize.mjs';
import {
  ALL_MODES,
  ALL_TARGETS,
  classifyExecutionError,
  classifyExecutionFailure,
  moonEnvironment,
  moonVersion,
  runProgram,
  runSingleAstCase,
  runSingleEmiCase,
} from './runner.mjs';
import {
  interestingEntryId,
  loadInteresting,
  loadUniverse,
  saveInterestingEntry,
  saveUniverse,
} from './queue.mjs';
import { reduceEvidence } from './reduce_ice.mjs';
import { verifyCandidateRuns } from './verify.mjs';

const EXPR_DIR = dirname(fileURLToPath(import.meta.url));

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

function actualResultChecks(result, expectedCount) {
  return resultCounts(result, expectedCount).checks;
}

function metricsForResult(expectedCount, result, counts) {
  const metrics = emptyMetrics();
  metrics.generated = expectedCount;
  if (result.executionError) {
    const info = classifyExecutionFailure(
      result.executionError.stderr,
      result.executionError.message,
    );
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

function summarizeCrossVerification(cross) {
  if (!cross) return null;
  return {
    ok: Boolean(cross.ok),
    skipped: Boolean(cross.skipped),
    configs: (cross.configs ?? []).map(item => ({
      config: item.config,
      ok: Boolean(item.ok),
      status: item.status ?? null,
      checks: item.checks ?? 0,
      expectedRows: item.expectedRows ?? 0,
      mismatched: item.mismatched ?? 0,
      classification: item.classification ?? null,
      stage: item.stage ?? null,
    })),
  };
}

function truncate(text, max = 12000) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  const reserve = 80;
  const usable = Math.max(0, max - reserve);
  const head = Math.floor(usable / 2);
  const tail = usable - head;
  const omitted = Math.max(0, value.length - head - tail);
  const marker = `\n...[truncated ${omitted} chars]...\n`;
  return value.slice(0, head) + marker +
    (tail > 0 ? value.slice(value.length - tail) : '');
}

function validateArrayOption(value, allowed, name, fallback) {
  if (value === undefined) return fallback.slice();
  if (!Array.isArray(value)) {
    throw new Error(`${name} must be an array of strings`);
  }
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

function configLabel(config) {
  return `${config.target}/${config.mode}`;
}

function plainFailure(failure) {
  const copy = { ...failure };
  delete copy.config;
  return copy;
}

function replayExisting({ entries, errors, env, timeout, runEntry }) {
  const failures = [];
  const results = [];
  let checks = 0;
  for (const error of errors) {
    failures.push({ kind: 'historical_corpus_error', dir: error.dir, message: error.message });
    results.push({ status: 'error', dir: error.dir, message: error.message });
  }
  for (const entry of entries) {
    const result = reproduceEntry(entry, { env, timeout, runEntry });
    const entryChecks = result.status === 'error' ? 0 : (result.checks ?? 0);
    checks += entryChecks;
    const summary = {
      id: entry.id,
      status: result.status,
      config: result.config,
      checks: entryChecks,
      entryDir: entry.dir,
    };
    if (result.failure) summary.failure = plainFailure(result.failure);
    results.push(summary);
    if (result.status === 'reproduced') {
      failures.push({
        kind: 'historical_failure',
        historical: true,
        corpusEntryId: entry.id,
        status: result.status,
        config: result.config,
        failure: plainFailure(result.failure),
        entryDir: entry.dir,
      });
    } else if (result.status === 'changed') {
      failures.push({
        kind: 'historical_changed',
        historical: true,
        corpusEntryId: entry.id,
        status: result.status,
        config: result.config,
        failure: plainFailure(result.failure),
        failures: (result.failures ?? []).map(plainFailure),
        entryDir: entry.dir,
      });
    } else if (result.status === 'inconclusive') {
      const message = result.failure?.message ?? 'historical replay inconclusive';
      const info = classifyExecutionFailure(result.failure?.stderr, message);
      failures.push({
        kind: 'historical_inconclusive',
        historical: true,
        corpusEntryId: entry.id,
        status: result.status,
        config: result.config,
        message,
        classification: info.classification,
        stage: info.stage,
        errorType: info.errorType,
        toolchainIssue: info.toolchainIssue,
        stderr: truncate(result.failure?.stderr, 16000),
        stdout: truncate(result.failure?.stdout, 4000),
        entryDir: entry.dir,
      });
    } else if (result.status === 'error') {
      const message = result.failure?.message ?? 'historical replay execution error';
      const info = classifyExecutionFailure(result.failure?.stderr, message);
      failures.push({
        kind: 'historical_error',
        historical: true,
        corpusEntryId: entry.id,
        status: result.status,
        config: result.config,
        message,
        classification: info.classification,
        stage: info.stage,
        errorType: info.errorType,
        toolchainIssue: info.toolchainIssue,
        stderr: truncate(result.failure?.stderr, 16000),
        stdout: truncate(result.failure?.stdout, 4000),
        entryDir: entry.dir,
      });
    }
  }
  const counts = {
    entries: entries.length,
    resolved: results.filter(item => item.status === 'resolved').length,
    reproduced: results.filter(item => item.status === 'reproduced').length,
    changed: results.filter(item => item.status === 'changed').length,
    inconclusive: results.filter(item => item.status === 'inconclusive').length,
    error: results.filter(item => item.status === 'error').length,
  };
  return { history: { ...counts, results }, failures, checks };
}

// Keep the cases that introduced features the universe had not seen, so that
// later rounds have parents to mutate and schedule.  Only cases whose rows
// were verified in every configuration are eligible: a run with any execution
// error or any failure that cannot be attributed to a case contributes
// nothing, rather than queueing unverified inputs.
function updateInterestingQueue({
  corpusDir,
  cases,
  failures,
  configDetails,
  generated,
  contextCases,
  cap,
}) {
  const summary = {
    enabled: true,
    skipped: null,
    eligible: 0,
    saved: 0,
    duplicates: 0,
    newFeatures: 0,
    universeSize: 0,
    queueSize: 0,
    cap: cap ?? null,
    evicted: 0,
  };
  const anyExecutionError = configDetails.some(item => item.executionError !== undefined);
  const failedCases = new Set();
  let unattributed = false;
  for (const failure of failures) {
    if (failure?.caseId === undefined || failure?.caseId === null) unattributed = true;
    else failedCases.add(String(failure.caseId));
  }
  if (anyExecutionError || unattributed) {
    summary.skipped = anyExecutionError ? 'execution_error' : 'unattributed_failure';
    return summary;
  }
  const universe = loadUniverse(corpusDir);
  cases.forEach((item, index) => {
    if (failedCases.has(String(item.id))) return;
    summary.eligible += 1;
    const features = caseFeatures(item, {
      index,
      contextCases,
      variants: item.emi ?? null,
    });
    // Compiler-side features travel with the static ones.
    for (const feature of item.feedback?.features ?? []) features.push(feature);
    features.sort();
    const added = universe.add(features);
    if (added.length === 0) return;
    summary.newFeatures += added.length;
    // Keep one slot per input vector (null where there is no variant), because
    // `buildExpectedRows` looks a variant up by input index on replay.
    const emi = (item.emi ?? []).map(variant => (variant?.ok
      ? {
        ok: true,
        inputIndex: variant.inputIndex,
        ast: variant.ast,
        expected: variant.expected,
        stats: variant.stats,
        mode: variant.mode,
      }
      : null));
    const entry = {
      seed: generated.seed,
      count: generated.count,
      depth: generated.depth,
      caseId: item.id,
      feature: item.feature,
      type: item.type,
      ast: item.ast,
      inputs: item.inputs,
      emi,
      features,
      feedback: item.feedback ?? null,
    };
    const id = interestingEntryId({ features, ast: item.ast, inputs: item.inputs, emi });
    const save = saveInterestingEntry({
      corpusDir,
      id,
      entry,
      ...(cap === undefined ? {} : { cap }),
    });
    if (save.saved) summary.saved += 1;
    if (save.duplicate) summary.duplicates += 1;
    summary.evicted += save.evicted.length;
  });
  saveUniverse(corpusDir, universe);
  summary.universeSize = universe.size;
  summary.queueSize = loadInteresting(corpusDir).entries.length;
  return summary;
}

// Re-run everything in the interesting queue as one program.  Context rows
// are dropped: they were a property of the generating run, not of the case.
export async function replayInteresting(options = {}) {
  const corpusDir = options.corpus === undefined
    ? join(EXPR_DIR, 'corpus')
    : resolve(String(options.corpus));
  const targets = validateArrayOption(options.targets, ALL_TARGETS, 'targets', ALL_TARGETS);
  const modes = validateArrayOption(options.modes, ALL_MODES, 'modes', ALL_MODES);
  const timeout = options.timeout ?? 120000;
  const env = options.env ?? moonEnvironment();
  const toolchain = options.skipToolchain ? null : moonVersion({ env });
  const loaded = loadInteresting(corpusDir);
  const cases = loaded.entries.map(entry => ({
    id: entry.id,
    type: entry.type,
    feature: entry.feature,
    ast: entry.ast,
    inputs: entry.inputs,
    emi: entry.emi ?? null,
  }));
  const details = [];
  const failures = [];
  let checks = 0;
  let expectedRowsPerConfig = 0;
  if (cases.length > 0) {
    const built = buildProgram(cases, { contextCases: 0 });
    expectedRowsPerConfig = built.expectedRows.length;
    for (const target of targets) {
      for (const mode of modes) {
        const config = { target, mode };
        const runArgs = {
          cases,
          source: built.source,
          expectedRows: built.expectedRows,
          argTokens: built.argTokens,
          config,
          timeout,
          env,
        };
        const result = typeof options.runProgramHook === 'function'
          ? await options.runProgramHook(runArgs)
          : runProgram(runArgs);
        checks += actualResultChecks(result, built.expectedRows.length);
        details.push({
          target,
          mode,
          ok: Boolean(result.ok),
          checks: actualResultChecks(result, built.expectedRows.length),
          failures: (result.all ?? []).length,
          executionError: result.executionError?.message,
        });
        for (const failure of result.all ?? []) {
          failures.push({ ...plainFailure(failure), config, configLabel: configLabel(config) });
        }
      }
    }
  }
  return {
    ok: failures.length === 0 && loaded.errors.length === 0,
    entries: cases.length,
    checks,
    expectedRowsPerConfig,
    failures,
    loadErrors: loaded.errors,
    configs: {
      total: details.length,
      passed: details.filter(item => item.ok).length,
      failed: details.filter(item => !item.ok).length,
      details,
    },
    toolchain,
  };
}

export async function run(options = {}) {
  if (options.selfTest) {
    const { runSelfTests } = await import('./self_test.mjs');
    return await runSelfTests(options);
  }
  const seedInput = options.seed ?? 1;
  const seed = Number(seedInput);
  if (!Number.isFinite(seed)) throw new Error('seed must be a finite number');
  const targets = validateArrayOption(options.targets, ALL_TARGETS, 'targets', ALL_TARGETS);
  const modes = validateArrayOption(options.modes, ALL_MODES, 'modes', ALL_MODES);
  const corpusDir = options.corpus === undefined
    ? join(EXPR_DIR, 'corpus')
    : resolve(String(options.corpus));
  const limitCheck = checkGenerationLimits({
    count: options.count,
    depth: options.depth,
  });
  if (!limitCheck.ok) {
    return {
      ok: false,
      checks: 0,
      failures: [{
        kind: 'limit',
        field: limitCheck.field,
        message: limitCheck.message,
        limits: GENERATION_LIMITS,
      }],
      seed: wrapInt32(seed),
      count: options.count ?? 16,
      depth: options.depth ?? 3,
      targets,
      modes,
      cases: 0,
      expectedRowsPerConfig: 0,
      expectedRows: 0,
      runtimeRows: 0,
      coveredTypes: [],
      featureCounts: {},
      missingFeatures: [],
      configs: { total: 0, passed: 0, failed: 0, details: [] },
      metrics: emptyMetrics(),
      minimized: [],
      history: null,
      corpus: {
        path: corpusDir,
        existingBefore: 0,
        saved: [],
        duplicates: [],
      },
      limits: GENERATION_LIMITS,
      toolchain: null,
      durationMs: 0,
    };
  }
  const count = limitCheck.count;
  const depth = limitCheck.depth;
  const timeout = options.timeout ?? 120000;
  const env = options.env ?? moonEnvironment();
  const started = Date.now();
  const toolchain = options.skipToolchain ? null : moonVersion({ env });
  const loadedCorpus = loadCorpus(corpusDir);

  if (options.replayOnly) {
    const replayed = replayExisting({
      entries: loadedCorpus.entries,
      errors: loadedCorpus.errors,
      env,
      timeout,
      runEntry: options.replayEntryHook,
    });
    const ok = replayed.failures.length === 0;
    const replayMetrics = emptyMetrics();
    replayMetrics.generated = loadedCorpus.entries.length + loadedCorpus.errors.length;
    replayMetrics.verified = replayed.checks;
    for (const result of replayed.history.results) {
      if (result.status === 'error') {
        const info = classifyExecutionFailure(result.failure?.stderr, result.failure?.message);
        if (info.compileFailed) replayMetrics.compile_failed += 1;
        else replayMetrics.inconclusive += 1;
      } else if (result.status === 'inconclusive') {
        replayMetrics.inconclusive += 1;
      } else {
        replayMetrics.compiled += 1;
        replayMetrics.executed += 1;
        if (result.status !== 'resolved') replayMetrics.mismatched += 1;
      }
    }
    return {
      ok,
      checks: replayed.checks,
      failures: replayed.failures,
      seed: wrapInt32(seed),
      count: 0,
      depth,
      targets,
      modes,
      cases: 0,
      expectedRows: 0,
      runtimeRows: 0,
      contextCases: 0,
      contextRowsPerConfig: 0,
      contextKinds: CONTEXT_KINDS,
      configs: { total: 0, passed: 0, failed: 0, details: [] },
      metrics: replayMetrics,
      minimized: [],
      history: replayed.history,
      corpus: {
        path: corpusDir,
        existingBefore: loadedCorpus.entries.length,
        saved: [],
        duplicates: [],
      },
      limits: GENERATION_LIMITS,
      toolchain,
      durationMs: Date.now() - started,
    };
  }

  const generated = generateCases({ seed, count, depth });
  const cases = generated.cases;
  // Parents from the interesting queue, ranked by the optimization energy the
  // feedback recorded, each with freshly mutated inputs.  They take the place
  // of the last fresh cases, so a round still holds `count` programs.
  let parents = null;
  if (Number.isInteger(options.parents) && options.parents > 0) {
    const ranked = loadInteresting(corpusDir).entries
      .map(entry => ({ entry, energy: entry.feedback?.energy ?? 0 }))
      .sort((a, b) => b.energy - a.energy ||
        String(a.entry.id).localeCompare(String(b.entry.id)))
      .slice(0, options.parents);
    const parentCases = ranked.map(({ entry }) => {
      const seedHex = astHash(entry.id).slice(0, 8);
      const rng = createRng((generated.seed ^ Number.parseInt(seedHex, 16)) >>> 0);
      return {
        id: `q_${entry.id}`,
        type: entry.type,
        feature: entry.feature,
        ast: entry.ast,
        inputs: mutateInputs(rng, entry.inputs),
        seed: generated.seed,
        depth: generated.depth,
        parentOf: entry.id,
      };
    });
    // Offspring: each parent's expression mutated `mutate` times, keeping the
    // parent's inputs.  Donors are the fresh cases of this round.
    const donors = cases.slice(0, 8).map(item => item.ast);
    const mutantCases = [];
    const mutantOps = {};
    const perParent = Number.isInteger(options.mutate) && options.mutate > 0
      ? options.mutate
      : 0;
    // At least one fresh case stays in every round, so mutants stop once the
    // remaining slots are used up.
    const maxMutants = Math.max(0, cases.length - 1 - parentCases.length);
    for (const parent of parentCases) {
      for (let k = 0; k < perParent && mutantCases.length < maxMutants; k += 1) {
        const seedHex = astHash(`${parent.parentOf}:${k}`).slice(0, 8);
        const rng = createRng((generated.seed ^ Number.parseInt(seedHex, 16)) >>> 0);
        const mutated = mutateAst(parent.ast, parent.type, parent.inputs, rng, {
          steps: options.mutationSteps ?? 1,
          donors,
        });
        if (!mutated) continue;
        for (const op of mutated.ops) mutantOps[op] = (mutantOps[op] ?? 0) + 1;
        mutantCases.push({
          id: `m_${parent.parentOf}_${k}`,
          type: parent.type,
          feature: parent.feature,
          ast: mutated.ast,
          inputs: parent.inputs,
          seed: generated.seed,
          depth: generated.depth,
          parentOf: parent.parentOf,
          mutation: mutated.ops,
        });
      }
    }
    cases.length = Math.max(1, cases.length - parentCases.length - mutantCases.length);
    cases.push(...parentCases, ...mutantCases);
    parents = {
      requested: options.parents,
      used: parentCases.length,
      ids: parentCases.map(item => item.parentOf),
      mutantsRequested: perParent * parentCases.length,
      mutants: mutantCases.length,
      mutantOps,
    };
  }
  const emi = buildEmiForCases(cases, options);
  // Per-case compiler feedback: two `moonc build-package` runs per case, no
  // linking and no execution.  Skipped with a reason when the toolchain
  // layout is not the expected one.
  let feedback = null;
  if (options.feedback === true) {
    if (feedbackAvailable(env)) {
      for (const item of cases) {
        item.feedback = typeof options.measureHook === 'function'
          ? options.measureHook(item, { env })
          : measureCase(item, { env });
      }
      feedback = summarizeFeedback(cases);
    } else {
      feedback = { skipped: 'toolchain_layout', ...summarizeFeedback([]) };
    }
  }
  const built = buildProgram(cases);
  const configs = [];
  for (const target of targets) {
    for (const mode of modes) configs.push({ target, mode });
  }

  let checks = 0;
  const metrics = emptyMetrics();
  const failures = [];
  const configDetails = [];
  const failingCases = new Map();
  // E rows are minimized separately: the unit that fails is the EMI variant,
  // not the original expression.
  const failingEmi = new Map();
  const executionEvidenceSummary = [];

  for (const config of configs) {
    const runArgs = {
      cases,
      source: built.source,
      expectedRows: built.expectedRows,
      argTokens: built.argTokens,
      config,
      timeout,
      env,
    };
    const result = typeof options.runProgramHook === 'function'
      ? await options.runProgramHook(runArgs)
      : runProgram(runArgs);
    const counts = resultCounts(result, built.expectedRows.length);
    const resultChecks = actualResultChecks(result, built.expectedRows.length);
    const configMetrics = metricsForResult(
      built.expectedRows.length,
      result,
      counts,
    );
    checks += resultChecks;
    addMetrics(metrics, configMetrics);
    if (result.executionError) {
      const info = classifyEmiFailure(
        result.executionError.stderr,
        result.executionError.message,
        { trapPoison: emi.trapPoison },
      );
      const classification = info.classification;
      const failureKind = classification === 'toolchain_ice'
        ? 'toolchain_ice'
        : (classification === 'emi_trap' ? 'emi_trap' : 'execution');
      const record = {
        ...result.executionError,
        config,
        configLabel: configLabel(config),
        kind: failureKind,
        classification,
        stage: info.stage,
        errorType: info.errorType,
        toolchainIssue: classification === 'toolchain_ice',
        emiTrap: info.emiTrap,
        emiTag: info.emiTag,
        stdout: truncate(result.executionError.stdout, 4000),
        stderr: truncate(result.executionError.stderr, 16000),
      };
      if (emi.enabled) record.emi = emi.summary;
      const evidenceId = executionEvidenceId({
        config,
        classification,
        message: result.executionError.message,
        source: built.source,
      });
      const expectedText = built.expectedRows
        .map(row => `X ${row.caseId} ${row.rowKind} ${row.inputIndex} ${row.payload}`)
        .join('\n') + '\n';
      const evidenceEntry = {
        version: 1,
        id: evidenceId,
        kind: 'execution_evidence',
        generator: 'regressions/semantic_probes/expr/index.mjs',
        seed: generated.seed,
        count: generated.count,
        depth: generated.depth,
        config: { target: config.target, mode: config.mode },
        classification,
        stage: info.stage,
        errorType: info.errorType,
        toolchainIssue: classification === 'toolchain_ice',
        emi: emi.enabled ? emi.summary : null,
        failure: {
          kind: failureKind,
          classification,
          stage: info.stage,
          errorType: info.errorType,
          message: result.executionError.message,
          stderrExcerpt: record.stderr,
          stdoutExcerpt: record.stdout,
        },
        failureSignature: failureSignature(record, null),
        argTokens: built.argTokens,
        expectedRows: built.expectedRows,
        sourceLength: built.source.length,
        stderrLength: (result.executionError.stderr ?? '').length,
        stdoutLength: (result.executionError.stdout ?? '').length,
        toolchain,
        source: built.source,
      };
      const evidenceSave = saveCorpusEntry({
        corpusDir,
        id: evidenceId,
        entry: evidenceEntry,
        source: built.source,
        expectedText,
        rawStdoutText: result.executionError.stdout ?? '',
        rawStderrText: result.executionError.stderr ?? '',
      });
      record.evidence = {
        id: evidenceId,
        path: evidenceSave.path,
        saved: evidenceSave.saved,
        duplicate: evidenceSave.duplicate,
        stderrFile: join(evidenceSave.path, 'stderr.log'),
        sourceFile: join(evidenceSave.path, 'repro.mbt'),
      };
      const shouldAutoReduce = options.autoReduceIce !== false &&
        classification === 'toolchain_ice' &&
        typeof options.runProgramHook !== 'function' &&
        !evidenceSave.duplicate &&
        typeof built.source === 'string' && built.source.length > 0 &&
        Number.isInteger(generated.seed) &&
        Number.isInteger(generated.count) &&
        Number.isInteger(generated.depth);
      if (shouldAutoReduce) {
        const reductionOut = join(corpusDir, '.reductions', evidenceId);
        try {
          const reduction = await reduceEvidence({
            entry: evidenceEntry,
            source: built.source,
            sourceDir: evidenceSave.path,
            options: {
              ...(options.reduceOptions ?? {}),
              outDir: reductionOut,
              env,
              timeout,
            },
          });
          const verification = reduction.reduced?.verification ?? {};
          const reproduction = {
            runs: verification.runs ?? 0,
            matched: verification.matched ?? 0,
            status: verification.status ?? 'not_verified',
            label: `${verification.matched ?? 0}/${verification.runs ?? 0}`,
            stable: verification.status === 'stable',
          };
          const crossVerification = summarizeCrossVerification(
            reduction.reduced?.crossVerification,
          );
          const reductionPath = reduction.outDir ?? reductionOut;
          record.reproduction = reproduction;
          record.reproductionStatus = reproduction.status;
          record.reproductionLabel = reproduction.label;
          record.reductionPath = reductionPath;
          record.crossVerification = crossVerification;
          record.autoReduction = {
            attempted: true,
            ok: Boolean(reduction.ok),
            path: reductionPath,
            caseFile: reduction.files?.case ?? null,
            reducedSourceFile: reduction.files?.reducedSource ?? null,
            originalSourceFile: reduction.files?.originalSource ?? null,
            reproduction,
            crossVerification,
            fallback: Boolean(reduction.reduced?.fallback),
            fallbackReason: reduction.reduced?.fallbackReason ?? null,
            caseIds: reduction.reduced?.caseIds ?? [],
            options: reduction.reduced?.options ?? {},
            budget: reduction.budget ?? null,
            errorType: reduction.target?.errorType ?? info.errorType,
            stage: reduction.target?.stage ?? info.stage,
            exceptionName: reduction.target?.exceptionName ?? null,
            matchDegraded: Boolean(reduction.target?.matchDegraded),
            config: reduction.target?.config ?? config,
          };
        } catch (error) {
          const reproduction = {
            runs: 0,
            matched: 0,
            status: 'not_run',
            label: '0/0',
            stable: false,
          };
          record.reproduction = reproduction;
          record.reproductionStatus = reproduction.status;
          record.reproductionLabel = reproduction.label;
          record.reductionPath = null;
          record.crossVerification = null;
          record.autoReduction = {
            attempted: true,
            ok: false,
            path: null,
            error: error?.message ?? String(error),
            reproduction,
            crossVerification: null,
          };
        }
      }
      if (info.emiTrap && typeof options.runProgramHook !== 'function') {
        // The abort is the candidate; re-run the same program to see whether it
        // is stable before anyone looks at it.
        const verification = await verifyCandidateRuns({
          execute: async () => runProgram(runArgs),
          runs: options.verifyRuns ?? 3,
          matchRun: run => Boolean(run.executionError) && classifyEmiFailure(
            run.executionError.stderr,
            run.executionError.message,
            { trapPoison: emi.trapPoison },
          ).emiTrap,
        });
        record.reproduction = {
          runs: verification.runs,
          matched: verification.matched,
          status: verification.status,
          label: `${verification.matched}/${verification.runs}`,
          stable: verification.status === 'stable',
        };
        record.reproductionStatus = verification.status;
        record.reproductionLabel = record.reproduction.label;
        record.verification = verification;
      }
      failures.push(record);
      const evidenceSummary = {
        id: evidenceId,
        config,
        classification,
        stage: info.stage,
        errorType: info.errorType,
        kind: failureKind,
        toolchainIssue: classification === 'toolchain_ice',
        path: evidenceSave.path,
        saved: evidenceSave.saved,
        duplicate: evidenceSave.duplicate,
      };
      if (record.autoReduction) {
        evidenceSummary.reproduction = record.reproduction;
        evidenceSummary.reductionPath = record.reductionPath;
        evidenceSummary.crossVerification = record.crossVerification;
      }
      executionEvidenceSummary.push(evidenceSummary);
      configDetails.push({
        target: config.target,
        mode: config.mode,
        ok: false,
        checks: resultChecks,
        failures: 1,
        metrics: configMetrics,
        executionError: result.executionError.message,
        classification,
        stage: info.stage,
        errorType: info.errorType,
        toolchainIssue: classification === 'toolchain_ice',
        evidenceDir: evidenceSave.path,
        stderr: record.stderr,
      });
      continue;
    }
    const runFailures = result.all ?? [];
    configDetails.push({
      target: config.target,
      mode: config.mode,
      ok: runFailures.length === 0,
      checks: resultChecks,
      failures: runFailures.length,
      metrics: configMetrics,
    });
    for (const failure of runFailures) {
      const record = {
        ...plainFailure(failure),
        config,
        configLabel: configLabel(config),
      };
      failures.push(record);
      if (failure.kind === 'value_mismatch' && failure.caseId !== undefined &&
          failure.rowKind === 'E') {
        const key = `${failure.caseId}|E|${failure.inputIndex}`;
        let group = failingEmi.get(key);
        if (!group) {
          const caseObj = cases.find(item => String(item.id) === String(failure.caseId));
          group = {
            caseId: String(failure.caseId),
            caseObj,
            inputIndex: failure.inputIndex,
            variant: caseObj?.emi?.[failure.inputIndex] ?? null,
            firstFailure: failure,
            firstConfig: { ...config },
            firstRunStdout: result.stdout,
            firstRunStderr: result.stderr,
            affected: [],
          };
          failingEmi.set(key, group);
        }
        group.affected.push({
          config: { ...config },
          failure: plainFailure(failure),
        });
      } else if (failure.kind === 'value_mismatch' && failure.caseId !== undefined) {
        const key = String(failure.caseId);
        let group = failingCases.get(key);
        if (!group) {
          const caseObj = cases.find(item => String(item.id) === key);
          group = {
            caseId: key,
            caseObj,
            firstFailure: failure,
            firstConfig: { ...config },
            firstRunStdout: result.stdout,
            firstRunStderr: result.stderr,
            affected: [],
          };
          failingCases.set(key, group);
        }
        group.affected.push({
          config: { ...config },
          failure: plainFailure(failure),
        });
      }
    }
  }

  const minimizedSummaries = [];
  const maxMinimize = options.maxMinimizeFailures ?? 32;
  const grouped = [...failingCases.values()]
    .sort((a, b) => Number(a.caseId) - Number(b.caseId))
    .slice(0, maxMinimize);

  for (const group of grouped) {
    if (!group.caseObj) continue;
    const caseObj = group.caseObj;
    const caseId = String(caseObj.id);
    const type = caseObj.type;
    const targetSignature = failureSignature(group.firstFailure, type);
    const execute = candidateAst => {
      const args = {
        ast: candidateAst,
        type,
        inputs: caseObj.inputs,
        caseId,
        config: group.firstConfig,
        timeout,
        env,
      };
      return typeof options.runSingleHook === 'function'
        ? options.runSingleHook(args)
        : runSingleAstCase(args);
    };

    const reduced = await minimizeAst({
      ast: caseObj.ast,
      resultType: type,
      targetSignature,
      execute,
      maxSteps: options.maxShrinkSteps ?? 80,
      maxEvaluations: options.maxShrinkEvaluations ?? 240,
      candidateLimit: options.shrinkCandidateLimit ?? 1000,
    });

    const verifyRuns = options.verifyRuns ?? 3;
    const verifyAst = async candidateAst => {
      const captured = [];
      const verification = await verifyCandidateRuns({
        execute: async () => {
          const run = await execute(candidateAst);
          captured.push(run);
          return run;
        },
        targetSignature,
        resultType: type,
        runs: verifyRuns,
      });
      return { verification, captured };
    };

    let finalAst = reduced.ast;
    let finalSize = reduced.size;
    let finalHash = reduced.astHash;
    let verified = await verifyAst(finalAst);
    const attemptedVerification = verified.verification;
    let fellBack = false;
    if (!verified.verification.stable) {
      finalAst = caseObj.ast;
      finalSize = astSize(finalAst);
      finalHash = astHash(finalAst);
      verified = await verifyAst(finalAst);
      fellBack = true;
    }
    const verification = verified.verification;
    const reproduced = verification.status === 'stable';
    const targetKey = signatureKey(targetSignature);
    let matched = null;
    let reproRun = null;
    for (const run of verified.captured) {
      const found = (run.all ?? []).find(failure =>
        signatureKey(failureSignature(failure, type)) === targetKey
      );
      if (found) {
        matched = found;
        reproRun = run;
        break;
      }
    }
    if (!matched) matched = group.firstFailure;
    if (!reproRun) reproRun = verified.captured[verified.captured.length - 1] ??
      { stdout: '', stderr: '', all: [] };

    const minBuilt = buildProgram([{
      id: caseId,
      type,
      ast: finalAst,
      inputs: caseObj.inputs,
    }]);
    const originalBuilt = buildProgram([{
      id: caseId,
      type,
      ast: caseObj.ast,
      inputs: caseObj.inputs,
    }]);
    const id = corpusEntryId({
      signature: targetSignature,
      type,
      ast: finalAst,
      inputs: caseObj.inputs,
    });
    const entry = {
      version: 1,
      id,
      generator: 'regressions/semantic_probes/expr/index.mjs',
      seed: generated.seed,
      count: generated.count,
      depth: generated.depth,
      caseId,
      feature: caseObj.feature,
      type,
      inputs: caseObj.inputs,
      argTokens: minBuilt.argTokens,
      expectedRows: minBuilt.expectedRows,
      ast: finalAst,
      originalAst: caseObj.ast,
      signature: targetSignature,
      failure: plainFailure(matched),
      config: group.firstConfig,
      affectedConfigs: group.affected.map(item => ({
        config: item.config,
        failure: item.failure,
      })),
      minimization: {
        originalSize: astSize(caseObj.ast),
        minimizedSize: finalSize,
        originalHash: astHash(caseObj.ast),
        minimizedHash: finalHash,
        steps: reduced.steps,
        evaluations: reduced.evaluations,
        exhausted: reduced.exhausted,
        reproduced,
        fellBack,
        verification,
        attemptedVerification,
        candidateVerificationStatus: attemptedVerification.status,
        verificationStatus: verification.status,
      },
      evidence: {
        originalStdout: truncate(group.firstRunStdout, 12000),
        originalStderr: truncate(group.firstRunStderr, 4000),
        reproducesStdout: truncate(reproRun.stdout, 12000),
        reproducesStderr: truncate(reproRun.stderr, 4000),
      },
      toolchain,
      source: minBuilt.source,
    };
    const expectedText = minBuilt.expectedRows
      .map(row => `X ${row.caseId} ${row.rowKind} ${row.inputIndex} ${row.payload}`)
      .join('\n') + '\n';
    const save = saveCorpusEntry({
      corpusDir,
      id,
      entry,
      source: minBuilt.source,
      originalSource: originalBuilt.source,
      expectedText,
      observedText: reproRun.stdout ?? '',
      originalObservedText: group.firstRunStdout ?? '',
    });
    const summary = {
      caseId,
      type,
      feature: caseObj.feature,
      id,
      saved: save.saved,
      duplicate: save.duplicate,
      path: save.path,
      originalSize: astSize(caseObj.ast),
      minimizedSize: finalSize,
      originalHash: astHash(caseObj.ast),
      minimizedHash: finalHash,
      steps: reduced.steps,
      evaluations: reduced.evaluations,
      exhausted: reduced.exhausted,
      reproduced,
      fellBack,
      verification,
      attemptedVerification,
      candidateVerificationStatus: attemptedVerification.status,
      verificationStatus: verification.status,
      config: group.firstConfig,
      signature: targetSignature,
      failure: plainFailure(matched),
    };
    minimizedSummaries.push(summary);
    for (const record of failures) {
      if (String(record.caseId) === caseId && record.kind === 'value_mismatch' &&
          record.rowKind !== 'E') {
        record.corpusEntryId = id;
        record.minimizedSize = finalSize;
        record.reproduced = reproduced;
        record.fellBack = fellBack;
        record.candidateVerificationStatus = attemptedVerification.status;
        record.verificationStatus = verification.status;
      }
    }
  }

  // EMI variants: minimize the variant, keep it certified equivalent modulo
  // the input by the independent interpreter, verify three fresh runs, save.
  const emiGroups = [...failingEmi.values()]
    .sort((a, b) => Number(a.caseId) - Number(b.caseId) ||
      Number(a.inputIndex) - Number(b.inputIndex))
    .slice(0, maxMinimize);
  for (const group of emiGroups) {
    const caseObj = group.caseObj;
    const variant = group.variant;
    if (!caseObj || !variant?.ok) continue;
    const caseId = String(caseObj.id);
    const type = caseObj.type;
    const inputIndex = group.inputIndex;
    const input = caseObj.inputs[inputIndex];
    const expected = canonicalValue(type, evaluateExpr(caseObj.ast, {}, input));
    const targetSignature = failureSignature(group.firstFailure, type);
    // A minimized variant is only a candidate if it is still equivalent modulo
    // the input; otherwise the E row would merely compare two different
    // expressions and the mismatch would say nothing about the compiler.
    const certify = candidate => {
      if (!isWellDefinedAst(candidate)) return false;
      try {
        return canonicalValue(type, evaluateExpr(candidate, {}, input)) === expected;
      } catch {
        return false;
      }
    };
    const execute = candidateVariant => {
      if (!certify(candidateVariant)) {
        return {
          ok: true,
          all: [],
          mismatches: [],
          missing: [],
          duplicate: [],
          malformed: [],
          unknown: [],
          stdout: '',
          stderr: '',
        };
      }
      const args = {
        ast: caseObj.ast,
        variant: candidateVariant,
        type,
        inputs: caseObj.inputs,
        caseId,
        inputIndex,
        config: group.firstConfig,
        timeout,
        env,
      };
      return typeof options.runSingleEmiHook === 'function'
        ? options.runSingleEmiHook(args)
        : runSingleEmiCase(args);
    };
    const reduced = await minimizeAst({
      ast: variant.ast,
      resultType: type,
      targetSignature,
      execute,
      maxSteps: options.maxShrinkSteps ?? 80,
      maxEvaluations: options.maxShrinkEvaluations ?? 240,
      candidateLimit: options.shrinkCandidateLimit ?? 1000,
    });
    const verifyRuns = options.verifyRuns ?? 3;
    const verifyVariant = async candidateVariant => {
      const captured = [];
      const verification = await verifyCandidateRuns({
        execute: async () => {
          const run = await execute(candidateVariant);
          captured.push(run);
          return run;
        },
        targetSignature,
        resultType: type,
        runs: verifyRuns,
      });
      return { verification, captured };
    };
    let finalVariant = reduced.ast;
    let finalSize = reduced.size;
    let finalHash = reduced.astHash;
    let verified = await verifyVariant(finalVariant);
    const attemptedVerification = verified.verification;
    let fellBack = false;
    if (!verified.verification.stable) {
      finalVariant = variant.ast;
      finalSize = astSize(finalVariant);
      finalHash = astHash(finalVariant);
      verified = await verifyVariant(finalVariant);
      fellBack = true;
    }
    const verification = verified.verification;
    const reproduced = verification.status === 'stable';
    const targetKey = signatureKey(targetSignature);
    let matched = null;
    let reproRun = null;
    for (const run of verified.captured) {
      const found = (run.all ?? []).find(failure =>
        signatureKey(failureSignature(failure, type)) === targetKey);
      if (found) {
        matched = found;
        reproRun = run;
        break;
      }
    }
    if (!matched) matched = group.firstFailure;
    if (!reproRun) reproRun = verified.captured[verified.captured.length - 1] ??
      { stdout: '', stderr: '', all: [] };

    const emiFor = candidateVariant => caseObj.inputs.map((_, j) => (j === inputIndex
      ? { ok: true, ast: candidateVariant, expected }
      : null));
    const minBuilt = buildProgram([{
      id: caseId,
      type,
      ast: caseObj.ast,
      inputs: caseObj.inputs,
      emi: emiFor(finalVariant),
    }], { contextCases: 0 });
    const originalBuilt = buildProgram([{
      id: caseId,
      type,
      ast: caseObj.ast,
      inputs: caseObj.inputs,
      emi: emiFor(variant.ast),
    }], { contextCases: 0 });
    const id = corpusEntryId({
      signature: targetSignature,
      type,
      ast: finalVariant,
      inputs: caseObj.inputs,
    });
    const entry = {
      version: 1,
      id,
      generator: 'regressions/semantic_probes/expr/index.mjs',
      seed: generated.seed,
      count: generated.count,
      depth: generated.depth,
      caseId,
      feature: caseObj.feature,
      type,
      inputs: caseObj.inputs,
      argTokens: minBuilt.argTokens,
      expectedRows: minBuilt.expectedRows,
      ast: caseObj.ast,
      originalAst: caseObj.ast,
      emiVariant: finalVariant,
      emiOriginalVariant: variant.ast,
      emi: {
        inputIndex,
        mode: variant.mode,
        stats: variant.stats,
        expected,
        injected: variant.fault === true,
      },
      signature: targetSignature,
      failure: plainFailure(matched),
      config: group.firstConfig,
      affectedConfigs: group.affected.map(item => ({
        config: item.config,
        failure: item.failure,
      })),
      minimization: {
        originalSize: astSize(variant.ast),
        minimizedSize: finalSize,
        originalHash: astHash(variant.ast),
        minimizedHash: finalHash,
        steps: reduced.steps,
        evaluations: reduced.evaluations,
        exhausted: reduced.exhausted,
        reproduced,
        fellBack,
        verification,
        attemptedVerification,
        candidateVerificationStatus: attemptedVerification.status,
        verificationStatus: verification.status,
      },
      evidence: {
        originalStdout: truncate(group.firstRunStdout, 12000),
        originalStderr: truncate(group.firstRunStderr, 4000),
        reproducesStdout: truncate(reproRun.stdout, 12000),
        reproducesStderr: truncate(reproRun.stderr, 4000),
      },
      toolchain,
      source: minBuilt.source,
    };
    const expectedText = minBuilt.expectedRows
      .map(row => `X ${row.caseId} ${row.rowKind} ${row.inputIndex} ${row.payload}`)
      .join('\n') + '\n';
    const save = saveCorpusEntry({
      corpusDir,
      id,
      entry,
      source: minBuilt.source,
      originalSource: originalBuilt.source,
      expectedText,
      observedText: reproRun.stdout ?? '',
      originalObservedText: group.firstRunStdout ?? '',
    });
    minimizedSummaries.push({
      caseId,
      type,
      feature: caseObj.feature,
      id,
      saved: save.saved,
      duplicate: save.duplicate,
      path: save.path,
      emi: true,
      inputIndex,
      originalSize: astSize(variant.ast),
      minimizedSize: finalSize,
      originalHash: astHash(variant.ast),
      minimizedHash: finalHash,
      steps: reduced.steps,
      evaluations: reduced.evaluations,
      exhausted: reduced.exhausted,
      reproduced,
      fellBack,
      verification,
      attemptedVerification,
      candidateVerificationStatus: attemptedVerification.status,
      verificationStatus: verification.status,
      config: group.firstConfig,
      signature: targetSignature,
      failure: plainFailure(matched),
    });
    for (const record of failures) {
      if (String(record.caseId) === caseId && record.kind === 'value_mismatch' &&
          record.rowKind === 'E' && record.inputIndex === inputIndex) {
        record.corpusEntryId = id;
        record.minimizedSize = finalSize;
        record.reproduced = reproduced;
        record.fellBack = fellBack;
        record.candidateVerificationStatus = attemptedVerification.status;
        record.verificationStatus = verification.status;
        record.verification = verification;
        record.emi = true;
      }
    }
  }

  const interesting = options.interesting === true
    ? updateInterestingQueue({
        corpusDir,
        cases,
        failures,
        configDetails,
        generated,
        contextCases: Math.min(DEFAULT_CONTEXT_CASES, cases.length),
        cap: options.interestingCap,
      })
    : null;

  let history = null;
  if (options.replay !== false && (loadedCorpus.entries.length > 0 || loadedCorpus.errors.length > 0)) {
    const replayed = replayExisting({
      entries: loadedCorpus.entries,
      errors: loadedCorpus.errors,
      env,
      timeout,
      runEntry: options.replayEntryHook,
    });
    checks += replayed.checks;
    failures.push(...replayed.failures);
    history = replayed.history;
  }

  const featureCounts = {};
  const typeCounts = {};
  for (const type of SCALAR_TYPES) typeCounts[type] = 0;
  for (const item of cases) {
    typeCounts[item.type] += 1;
    for (const feature of featuresOf(item.ast)) {
      featureCounts[feature] = (featureCounts[feature] ?? 0) + 1;
    }
  }
  const runtimeRows = cases.reduce((sum, item) => sum + item.inputs.length, 0);
  const contextCases = Math.min(DEFAULT_CONTEXT_CASES, cases.length);
  const contextRowsPerConfig = contextCases * CONTEXT_KINDS.length;
  const coveredTypes = Object.entries(typeCounts).filter(([, n]) => n > 0).map(([k]) => k);
  const requiredFeatures = ['array', 'closure', 'generic', 'loop', 'param'];
  const missingFeatures = requiredFeatures.filter(name => !featureCounts[name]);

  const report = {
    ok: failures.length === 0,
    checks,
    failures,
    seed: generated.seed,
    count: generated.count,
    depth: generated.depth,
    targets,
    modes,
    cases: cases.length,
    expectedRowsPerConfig: built.expectedRows.length,
    expectedRows: built.expectedRows.length * configs.length,
    runtimeRows,
    emiRows: built.expectedRows.filter(row => row.rowKind === 'E').length,
    emi: emi.summary,
    feedback,
    parents,
    interesting,
    contextCases,
    contextRowsPerConfig,
    contextKinds: CONTEXT_KINDS,
    limits: GENERATION_LIMITS,
    coveredTypes,
    featureCounts,
    missingFeatures,
    configs: {
      total: configs.length,
      passed: configDetails.filter(item => item.ok).length,
      failed: configDetails.filter(item => !item.ok).length,
      details: configDetails,
    },
    metrics,
    minimized: minimizedSummaries,
    executionEvidence: executionEvidenceSummary,
    history,
    corpus: {
      path: corpusDir,
      existingBefore: loadedCorpus.entries.length,
      saved: minimizedSummaries.filter(item => item.saved).map(item => item.id),
      duplicates: minimizedSummaries.filter(item => item.duplicate).map(item => item.id),
      evidenceSaved: executionEvidenceSummary
        .filter(item => item.saved).map(item => item.id),
      evidenceDuplicates: executionEvidenceSummary
        .filter(item => item.duplicate).map(item => item.id),
    },
    toolchain,
    durationMs: Date.now() - started,
  };
  if (missingFeatures.length > 0 && options.requireCoverage === true) {
    failures.push({ kind: 'coverage', message: `missing features: ${missingFeatures.join(',')}` });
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
    else if (arg === '--replay') options.replayOnly = true;
    else if (arg === '--no-history') options.replay = false;
    else if (arg === '--reproduce') {
      options.reproduce = argv[++i];
      if (!options.reproduce) throw new Error('--reproduce requires a path or corpus id');
    } else if (arg === '--replay-evidence') {
      options.replayEvidence = argv[++i];
      if (!options.replayEvidence) {
        throw new Error('--replay-evidence requires a path or evidence id');
      }
    } else if (arg === '--seed') options.seed = Number(argv[++i]);
    else if (arg === '--count') options.count = Number(argv[++i]);
    else if (arg === '--depth') options.depth = Number(argv[++i]);
    else if (arg === '--targets') {
      options.targets = String(argv[++i] ?? '').split(',').filter(Boolean);
    } else if (arg === '--modes') {
      options.modes = String(argv[++i] ?? '').split(',').filter(Boolean);
    } else if (arg === '--corpus') options.corpus = argv[++i];
    else if (arg === '--emi') options.emi = true;
    else if (arg === '--interesting') options.interesting = true;
    else if (arg === '--feedback') options.feedback = true;
    else if (arg === '--parents') options.parents = Number(argv[++i]);
    else if (arg === '--mutate') options.mutate = Number(argv[++i]);
    else if (arg === '--mutation-steps') options.mutationSteps = Number(argv[++i]);
    else if (arg === '--interesting-cap') options.interestingCap = Number(argv[++i]);
    else if (arg === '--replay-interesting') options.replayInteresting = true;
    else if (arg === '--poison') options.poison = argv[++i];
    else if (arg === '--inject-fault') {
      const value = argv[++i];
      if (!value) throw new Error('--inject-fault requires a case index or auto');
      options.injectFault = value === 'auto' ? 'auto' : Number(value);
    }
    else if (arg.startsWith('--seed=')) options.seed = Number(arg.slice(7));
    else if (arg.startsWith('--count=')) options.count = Number(arg.slice(8));
    else if (arg.startsWith('--depth=')) options.depth = Number(arg.slice(8));
    else if (arg.startsWith('--targets=')) {
      options.targets = arg.slice(10).split(',').filter(Boolean);
    } else if (arg.startsWith('--modes=')) {
      options.modes = arg.slice(8).split(',').filter(Boolean);
    } else if (arg.startsWith('--corpus=')) options.corpus = arg.slice(9);
    else if (arg === '--help' || arg === '-h') options.help = true;
    else positional.push(arg);
  }
  if (positional.length > 0) options.positional = positional;
  return options;
}

function resolveEntryPath(pathOrId, corpusDir) {
  if (existsSync(pathOrId)) return pathOrId;
  for (const candidate of [
    join(corpusDir, pathOrId),
    join(EXPR_DIR, 'evidence', pathOrId),
    join(EXPR_DIR, 'corpus', pathOrId),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`corpus or evidence entry not found: ${pathOrId}`);
}

async function reproduceFromCli(pathOrId, options) {
  const corpusDir = options.corpus === undefined
    ? join(EXPR_DIR, 'corpus')
    : resolve(String(options.corpus));
  const target = resolveEntryPath(pathOrId, corpusDir);
  const casePath = target.endsWith('case.json') ? target : join(target, 'case.json');
  if (!existsSync(casePath)) throw new Error(`case.json not found under ${target}`);
  const entry = JSON.parse(readFileSync(casePath, 'utf8'));
  const source = readFileSync(join(dirname(casePath), 'repro.mbt'), 'utf8');
  const result = reproduceEntry({ ...entry, dir: dirname(casePath), source }, {
    env: moonEnvironment(),
  });
  const failures = [];
  if (result.status === 'reproduced' || result.status === 'changed') {
    failures.push({
      kind: result.status === 'reproduced' ? 'historical_failure' : 'historical_changed',
      historical: true,
      status: result.status,
      corpusEntryId: entry.id,
      config: result.config,
      classification: result.classification ?? result.failure?.classification,
      stage: result.stage ?? result.failure?.stage,
      failure: result.failure,
      failures: result.failures,
    });
  } else if (result.status === 'inconclusive' || result.status === 'error') {
    const message = result.failure?.message ?? 'execution error';
    const info = classifyExecutionFailure(result.failure?.stderr, message);
    failures.push({
      kind: result.status === 'inconclusive'
        ? 'historical_inconclusive'
        : 'historical_error',
      historical: true,
      status: result.status,
      corpusEntryId: entry.id,
      config: result.config,
      message,
      classification: info.classification,
      stage: info.stage,
      errorType: info.errorType,
      toolchainIssue: info.toolchainIssue,
      stderr: truncate(result.failure?.stderr, 16000),
      stdout: truncate(result.failure?.stdout, 4000),
      evidenceDir: dirname(casePath),
    });
  }
  const checks = result.status === 'error' ? 0 : (result.checks ?? 0);
  const metrics = emptyMetrics();
  metrics.generated = entry.expectedRows?.length ?? 0;
  const replayClassification = result.classification ??
    result.failure?.classification ??
    entry.classification;
  const replayInfo = replayClassification === 'toolchain_ice'
    ? { compileFailed: true }
    : classifyExecutionFailure(
      result.failure?.stderr ?? result.failure?.stderrExcerpt,
      result.failure?.message,
    );
  const compileFailure = replayClassification === 'toolchain_ice' ||
    replayInfo.compileFailed;
  if (compileFailure) {
    metrics.compile_failed = 1;
  } else if (result.status === 'error' || result.status === 'inconclusive') {
    metrics.inconclusive = 1;
  } else {
    metrics.compiled = 1;
    metrics.executed = 1;
    metrics.verified = checks;
    if (result.status !== 'resolved') metrics.mismatched = result.failures?.length ?? 1;
  }
  return {
    ok: failures.length === 0,
    checks,
    metrics,
    failures,
    status: result.status,
    corpusEntryId: entry.id,
    kind: entry.kind ?? null,
    config: result.config,
    classification: result.classification ?? result.failure?.classification,
    stage: result.stage ?? result.failure?.stage,
    output: result.stdout,
  };
}

const HELP = `用法: node index.mjs [options]
  --seed N             确定性种子
  --count N            表达式用例数（默认 16）
  --depth N            AST 最大深度（默认 3）
  --targets A,B        wasm,wasm-gc,js,native 子集
  --modes A,B          debug,release 子集
  --corpus DIR         失败语料目录（默认 expr/corpus）
  --emi                生成等价模输入（EMI）变体并加入 E 行
  --feedback           逐用例测编译器反馈（-O0 与默认各编译一次，比较 .core）
  --parents N          从 interesting 队列按反馈能量取 N 个父本，换输入后并入本轮
  --mutate M           每个父本再做 M 个表达式变异体（类型保持，变异器见 mutate.mjs）
  --mutation-steps K   每个变异体最多叠加 K 个算子（默认 1）
  --interesting        把引入新特性（静态或编译器侧）的已验证用例写入 interesting 队列
  --interesting-cap N  interesting 队列上限（默认 1000）
  --replay-interesting 只回放 interesting 队列
  --poison MODE        EMI 毒化：auto（默认）、trap、value
  --inject-fault N     负控：毒化第 N 个用例的活叶子（auto 取第一个可用用例）
  --replay             只回放历史语料
  --reproduce PATH     复现语料或证据条目（目录、case.json 或 id）
  --replay-evidence P  回放已保存的执行证据（目录、case.json 或证据 id）
  --no-history         本次不自动回放已有历史语料
  --self-test          运行自动化负例与模型自测
`;

async function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      checks: 0,
      failures: [{ kind: 'cli', message: error.message }],
    }, null, 2));
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  try {
    let report;
    if (options.replayInteresting) {
      report = await replayInteresting(options);
    } else if (options.reproduce || options.replayEvidence) {
      report = await reproduceFromCli(
        options.reproduce ?? options.replayEvidence,
        options,
      );
    } else {
      report = await run(options);
    }
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      checks: 0,
      failures: [{ kind: 'fatal', message: error.message, stack: error.stack }],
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
