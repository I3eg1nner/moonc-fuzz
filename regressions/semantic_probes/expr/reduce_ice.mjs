#!/usr/bin/env node
// Standalone reducer for saved compile/link failures such as issue #1416.
// It reduces generated programs by case, function and expression while
// preserving the original evidence, failure type/stage/config, and verifying
// the reduced program across backends for exact output correctness.

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { astHash, astSize, bindParams, shrinkCandidates } from './ast.mjs';
import { buildEmiForCases, buildEmiVariants } from './emi.mjs';
import { buildProgram, MOON_MOD, MOON_PKG } from './emit.mjs';
import { generateCases } from './generator.mjs';
import {
  ALL_MODES,
  ALL_TARGETS,
  classifyExecutionFailure,
  moonEnvironment,
  runMoonProgram,
  runProgram,
} from './runner.mjs';
import { verifyCandidateRuns } from './verify.mjs';

const EXPR_DIR = dirname(fileURLToPath(import.meta.url));

function truncate(text, max = 12000) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  const reserve = 80;
  const usable = Math.max(0, max - reserve);
  const head = Math.floor(usable / 2);
  const tail = usable - head;
  const omitted = Math.max(0, value.length - head - tail);
  return value.slice(0, head) +
    `\n...[truncated ${omitted} chars]...\n` +
    (tail > 0 ? value.slice(value.length - tail) : '');
}

function parseConfig(value) {
  if (typeof value === 'string') {
    const [target, mode, extra] = value.split('/');
    if (extra !== undefined || !target || !mode) {
      throw new Error(`invalid config ${JSON.stringify(value)}, expected target/mode`);
    }
    return parseConfig({ target, mode });
  }
  const target = value?.target;
  const mode = value?.mode;
  if (!ALL_TARGETS.includes(target) || !ALL_MODES.includes(mode)) {
    throw new Error(`unsupported config ${JSON.stringify(value)}`);
  }
  return { target, mode };
}

function sameConfig(a, b) {
  return a?.target === b?.target && a?.mode === b?.mode;
}

export function resolveEvidencePath(pathOrId, options = {}) {
  const evidenceDir = options.evidenceDir
    ? resolve(String(options.evidenceDir))
    : join(EXPR_DIR, 'evidence');
  const corpusDir = options.corpusDir
    ? resolve(String(options.corpusDir))
    : join(EXPR_DIR, 'corpus');
  const candidates = [String(pathOrId)];
  for (const base of [evidenceDir, corpusDir]) {
    candidates.push(join(base, String(pathOrId)));
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    if (candidate.endsWith('case.json')) {
      return { casePath: candidate, dir: dirname(candidate) };
    }
    const casePath = join(candidate, 'case.json');
    if (existsSync(casePath)) return { casePath, dir: candidate };
  }
  throw new Error(`evidence or corpus entry not found: ${pathOrId}`);
}

export function loadEvidence(pathOrId, options = {}) {
  const { casePath, dir } = resolveEvidencePath(pathOrId, options);
  const entry = JSON.parse(readFileSync(casePath, 'utf8'));
  const reproPath = join(dir, 'repro.mbt');
  const source = existsSync(reproPath)
    ? readFileSync(reproPath, 'utf8')
    : entry.source;
  if (typeof source !== 'string' || source.length === 0) {
    throw new Error(`evidence has no runnable source: ${casePath}`);
  }
  const stderrPath = join(dir, 'stderr.log');
  const stderrLog = existsSync(stderrPath)
    ? readFileSync(stderrPath, 'utf8')
    : (entry.failure?.stderrExcerpt ?? '');
  return { entry, dir, casePath, source, stderrLog };
}

export function normalizeExceptionName(value) {
  if (typeof value !== 'string') return null;
  let text = value.trim();
  text = text.replace(/^['"`]+|['"`]+$/g, '').trim();
  if (!text) return null;
  return text;
}

// Extract an exception name only from already-saved external diagnostics
// such as `Error: Not_found`; this does not inspect compiler internals.
export function extractExceptionName(stderr) {
  const text = String(stderr ?? '');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(?:Fatal\s+error:\s*exception\s+|Error:\s*)([A-Za-z_][A-Za-z0-9_.-]*)(?:\s*(?::.*|\(.*\)))?\s*$/.exec(line);
    if (!match) continue;
    const normalized = normalizeExceptionName(match[1]);
    if (normalized) return normalized;
  }
  return null;
}

function sameExceptionName(left, right) {
  return Boolean(left && right &&
    left.toLowerCase() === right.toLowerCase());
}

export function compileFailureTarget(entry, stderrText = '') {
  const failure = entry.failure ?? {};
  const classification = entry.classification ??
    failure.classification ?? 'toolchain_ice';
  const diagnostic = stderrText || failure.stderrExcerpt || '';
  const inferred = classifyExecutionFailure(diagnostic, failure.message ?? entry.message ?? '');
  const exceptionName = normalizeExceptionName(
    failure.exceptionName ?? entry.exceptionName,
  ) ?? extractExceptionName(diagnostic);
  return {
    classification,
    stage: failure.stage ?? entry.stage ?? inferred.stage,
    errorType: failure.errorType ?? failure.kind ?? classification,
    toolchainIssue: classification === 'toolchain_ice',
    exceptionName,
    matchDegraded: exceptionName === null,
    config: parseConfig(entry.config),
  };
}

export function failureInfoFromRun(run, config) {
  if (!run?.executionError) return null;
  const stderr = run.executionError.stderr ?? run.stderr ?? '';
  const info = classifyExecutionFailure(stderr, run.executionError.message ?? '');
  return {
    classification: info.classification,
    stage: info.stage,
    errorType: info.errorType,
    toolchainIssue: info.toolchainIssue,
    compileFailed: info.compileFailed,
    exceptionName: extractExceptionName(stderr),
    config: { ...config },
    message: run.executionError.message ?? '',
    stdout: run.executionError.stdout ?? run.stdout ?? '',
    stderr,
  };
}

// Same classification, stage and exception as the target, regardless of the
// configuration.  A failure that matches on another backend/mode is the same
// defect seen from another angle, not a wrong result introduced by reduction.
function matchesFailureSignature(run, target) {
  const info = failureInfoFromRun(run, target.config);
  if (!info) return false;
  if (info.classification !== target.classification) return false;
  if (info.stage !== target.stage) return false;
  if (target.exceptionName) {
    if (!info.exceptionName) return false;
    if (!sameExceptionName(info.exceptionName, target.exceptionName)) return false;
  }
  return true;
}

function matchesCompileTarget(run, target, config) {
  if (!sameConfig(config, target.config)) return false;
  return matchesFailureSignature(run, target);
}

// Evidence saved from an EMI run records the poison mode (and any injected
// fault), so the program can be regenerated byte for byte.
function emiOptionsFromEntry(entry) {
  const emi = entry.emi;
  if (!emi) return null;
  const options = { emi: true, poison: emi.mode ?? 'auto' };
  if (emi.injected) options.injectFault = emi.injected.caseIndex ?? 'auto';
  return options;
}

function recoverGeneratedCases(entry, source) {
  if (!Number.isInteger(entry.seed) ||
      !Number.isInteger(entry.count) ||
      !Number.isInteger(entry.depth)) {
    throw new Error('evidence case.json must contain integer seed/count/depth for reduction');
  }
  const generated = generateCases({
    seed: entry.seed,
    count: entry.count,
    depth: entry.depth,
  });
  const emiOptions = emiOptionsFromEntry(entry);
  if (emiOptions) buildEmiForCases(generated.cases, emiOptions);
  const built = buildProgram(generated.cases);
  if (built.source !== source) {
    throw new Error('evidence source is not reproducible from seed/count/depth metadata');
  }
  return { cases: generated.cases, emiMode: emiOptions ? emiOptions.poison : null };
}

function createBudget(options = {}) {
  const started = Date.now();
  const maxEvaluations = options.maxEvaluations ?? 300;
  const maxSteps = options.maxSteps ?? 120;
  const maxDurationMs = options.maxDurationMs ?? 600000;
  const reserveEvaluations = options.reserveEvaluations ?? 0;
  const budget = {
    evaluations: 0,
    steps: 0,
    maxEvaluations,
    maxSteps,
    maxDurationMs,
    reserveEvaluations,
    startTime: started,
    exhausted: false,
    reason: null,
    canRun() {
      if (this.exhausted) return false;
      if (this.evaluations >= this.maxEvaluations - this.reserveEvaluations) {
        this.exhausted = true;
        this.reason = 'maxEvaluations';
        return false;
      }
      if (this.steps >= this.maxSteps) {
        this.exhausted = true;
        this.reason = 'maxSteps';
        return false;
      }
      if (Date.now() - this.startTime >= this.maxDurationMs) {
        this.exhausted = true;
        this.reason = 'maxDurationMs';
        return false;
      }
      return true;
    },
    canRunFinal() {
      if (Date.now() - this.startTime >= this.maxDurationMs) {
        this.exhausted = true;
        this.reason = 'maxDurationMs';
        return false;
      }
      if (this.evaluations >= this.maxEvaluations) {
        this.exhausted = true;
        this.reason = 'maxEvaluations';
        return false;
      }
      return true;
    },
    consume() {
      this.evaluations += 1;
    },
    summary() {
      return {
        evaluations: this.evaluations,
        steps: this.steps,
        maxEvaluations: this.maxEvaluations,
        maxSteps: this.maxSteps,
        maxDurationMs: this.maxDurationMs,
        reserveEvaluations: this.reserveEvaluations,
        exhausted: this.exhausted,
        reason: this.reason,
        durationMs: Date.now() - this.startTime,
      };
    },
  };
  return budget;
}

function partition(items, count) {
  const out = [];
  const size = Math.ceil(items.length / count);
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function withAst(item, ast, emiMode = null) {
  const next = {
    ...item,
    ast,
    constAst: bindParams(ast, item.inputs[0]),
  };
  // Variants are derived from the expression, so a shrunk expression needs
  // fresh ones; otherwise the recorded expectation would no longer match.
  if (emiMode) next.emi = buildEmiVariants(next, { mode: emiMode });
  return next;
}

function crossConfigsFor(targetConfig, options) {
  const targets = options.crossTargets ?? ALL_TARGETS;
  const modes = options.crossModes ?? ALL_MODES;
  for (const target of targets) {
    if (!ALL_TARGETS.includes(target)) {
      throw new Error(`unsupported cross target ${JSON.stringify(target)}`);
    }
  }
  for (const mode of modes) {
    if (!ALL_MODES.includes(mode)) {
      throw new Error(`unsupported cross mode ${JSON.stringify(mode)}`);
    }
  }
  const configs = [];
  for (const target of targets) {
    for (const mode of modes) {
      const config = { target, mode };
      if (!sameConfig(config, targetConfig)) configs.push(config);
    }
  }
  return configs;
}

function copyOrWrite(sourcePath, destPath, fallbackText) {
  if (existsSync(sourcePath)) copyFileSync(sourcePath, destPath);
  else if (fallbackText !== undefined) writeFileSync(destPath, fallbackText);
}

function reducedCaseId(entry, source) {
  return 'r_' + createHash('sha256')
    .update(String(entry.id ?? '') + '\n' + source)
    .digest('hex')
    .slice(0, 20);
}

export async function reduceEvidence({
  entry,
  source,
  sourceDir,
  options = {},
}) {
  const started = Date.now();
  const config = parseConfig(options.config ?? entry.config);
  const stderrLog = sourceDir && existsSync(join(sourceDir, 'stderr.log'))
    ? readFileSync(join(sourceDir, 'stderr.log'), 'utf8')
    : (options.stderrLog ?? entry.failure?.stderrExcerpt ?? '');
  const target = compileFailureTarget(entry, stderrLog);
  target.config = config;
  const env = options.env ?? moonEnvironment();
  const timeout = options.timeout ?? 120000;
  const verifyRuns = options.verifyRuns ?? 3;
  const crossConfigs = crossConfigsFor(config, options);
  const maxCross = Math.min(
    options.maxCrossConfigs ?? crossConfigs.length,
    crossConfigs.length,
  );
  const budget = createBudget({
    ...options,
    reserveEvaluations: verifyRuns + maxCross,
  });
  const { cases: allCases, emiMode } = recoverGeneratedCases(entry, source);
  const originalBuilt = buildProgram(allCases);
  const compileHook = options.runCompileHook;
  const crossHook = options.runCrossHook;

  const invokeCompile = async (built, purpose) => {
    const args = {
      source: built.source,
      argTokens: built.argTokens,
      expectedRows: built.expectedRows,
      config,
      timeout,
      env,
      purpose,
    };
    if (typeof compileHook === 'function') return await compileHook(args);
    return runMoonProgram(args);
  };

  const evaluate = async (cases, flags) => {
    if (!budget.canRun()) return { skipped: true, matches: false };
    budget.consume();
    const built = buildProgram(cases, flags);
    const raw = await invokeCompile(built, 'candidate');
    const info = failureInfoFromRun(raw, config);
    return {
      built,
      raw,
      info,
      matches: matchesCompileTarget(raw, target, config),
    };
  };

  // Stage 1: case reduction (ddmin over generated cases).
  let selected = allCases.map((item, index) => ({ item, index }));
  const caseTrace = [];
  let n = 2;
  while (selected.length > 1 && budget.canRun()) {
    let reduced = false;
    const chunks = partition(selected, n);
    for (const chunk of chunks) {
      if (!budget.canRun()) break;
      const remove = new Set(chunk.map(item => item.index));
      const candidate = selected.filter(item => !remove.has(item.index));
      if (candidate.length === 0) continue;
      const result = await evaluate(candidate.map(item => item.item), {});
      caseTrace.push({
        action: 'remove-cases',
        removed: chunk.map(item => item.item.id),
        remaining: candidate.length,
        matched: result.matches,
        classification: result.info?.classification ?? null,
        stage: result.info?.stage ?? null,
      });
      if (result.matches) {
        selected = candidate;
        n = Math.max(2, n - 1);
        reduced = true;
        break;
      }
    }
    if (!reduced) {
      if (n >= selected.length) break;
      n = Math.min(selected.length, n * 2);
    }
  }
  let currentCases = selected.map(item => item.item);

  // Stage 2: function/emission reduction (context rows, const/runtime variants).
  let flags = {};
  const functionTrace = [];
  const tryFlags = async (action, nextFlags) => {
    if (!budget.canRun()) return false;
    const result = await evaluate(currentCases, nextFlags);
    functionTrace.push({
      action,
      flags: { ...nextFlags },
      matched: result.matches,
      classification: result.info?.classification ?? null,
      stage: result.info?.stage ?? null,
    });
    if (result.matches) {
      flags = { ...nextFlags };
      return true;
    }
    return false;
  };
  if (currentCases.length > 0 && budget.canRun()) {
    await tryFlags('drop-context-rows', { ...flags, contextCases: 0 });
    const droppedConst = await tryFlags('drop-const-function', {
      ...flags,
      includeConst: false,
    });
    if (!droppedConst && flags.includeConst !== false) {
      await tryFlags('drop-runtime-function', {
        ...flags,
        includeRuntime: false,
        contextCases: 0,
      });
    }
  }

  // Stage 3: expression reduction on each surviving case AST.
  const expressionTrace = [];
  const maxExpressionSteps = options.maxExpressionSteps ?? 20;
  const candidateLimit = options.shrinkCandidateLimit ?? 250;
  for (let index = 0;
    index < currentCases.length && budget.canRun();
    index++) {
    let current = currentCases[index];
    let steps = 0;
    while (steps < maxExpressionSteps && budget.canRun()) {
      const candidates = shrinkCandidates(current.ast, { limit: candidateLimit });
      let accepted = null;
      let acceptedInfo = null;
      for (const candidateAst of candidates) {
        if (!budget.canRun()) break;
        const nextItem = withAst(current, candidateAst, emiMode);
        const nextCases = currentCases.map((item, idx) =>
          idx === index ? nextItem : item);
        const result = await evaluate(nextCases, flags);
        expressionTrace.push({
          caseId: current.id,
          fromSize: astSize(current.ast),
          candidateSize: astSize(candidateAst),
          matched: result.matches,
          classification: result.info?.classification ?? null,
          stage: result.info?.stage ?? null,
        });
        if (result.matches) {
          accepted = nextItem;
          acceptedInfo = result;
          break;
        }
      }
      if (!accepted) break;
      current = accepted;
      currentCases = currentCases.map((item, idx) =>
        idx === index ? current : item);
      steps += 1;
      budget.steps += 1;
      void acceptedInfo;
    }
    expressionTrace.push({
      caseId: current.id,
      finalSize: astSize(current.ast),
      steps,
      accepted: true,
    });
  }

  const verifyConfig = { ...config };
  const verifyCases = async (cases, caseFlags) => {
    const captured = [];
    const verification = await verifyCandidateRuns({
      execute: async () => {
        if (!budget.canRunFinal()) {
          return {
            ok: false,
            executionError: {
              kind: 'execution',
              message: 'timed out: reduction budget exhausted',
              stdout: '',
              stderr: '',
            },
            all: [],
          };
        }
        budget.consume();
        const built = buildProgram(cases, caseFlags);
        const raw = await invokeCompile(built, 'verify');
        captured.push(raw);
        return raw;
      },
      target,
      resultType: null,
      matchRun: run => matchesCompileTarget(run, target, verifyConfig),
      runs: verifyRuns,
    });
    return { verification, captured };
  };

  const crossVerify = async built => {
    const details = [];
    for (const crossConfig of crossConfigs.slice(0, maxCross)) {
      if (!budget.canRunFinal()) {
        details.push({
          config: crossConfig,
          ok: false,
          status: 'skipped',
          reason: budget.reason ?? 'budget',
          checks: 0,
          expectedRows: built.expectedRows.length,
          mismatched: 0,
        });
        continue;
      }
      budget.consume();
      const args = {
        source: built.source,
        expectedRows: built.expectedRows,
        argTokens: built.argTokens,
        config: crossConfig,
        timeout,
        env,
      };
      const judged = typeof crossHook === 'function'
        ? await crossHook(args)
        : runProgram(args);
      const checks = judged.executionError
        ? 0
        : (Number.isFinite(judged.checks) ? judged.checks : 0);
      const mismatched = judged.executionError ? 0 : (judged.all ?? []).length;
      const info = judged.executionError
        ? classifyExecutionFailure(judged.executionError.stderr, judged.executionError.message)
        : null;
      const ok = !judged.executionError &&
        judged.ok === true &&
        checks === built.expectedRows.length &&
        mismatched === 0;
      if (judged.executionError && matchesFailureSignature(judged, target)) {
        // The candidate fails on this configuration with the target's own
        // signature.  That is only acceptable when the unreduced program
        // already failed the same way there; otherwise the reduction would
        // have introduced a new failure.
        let originalSame = false;
        if (budget.canRunFinal()) {
          budget.consume();
          const originalArgs = {
            source: originalBuilt.source,
            expectedRows: originalBuilt.expectedRows,
            argTokens: originalBuilt.argTokens,
            config: crossConfig,
            timeout,
            env,
          };
          const originalJudged = typeof crossHook === 'function'
            ? await crossHook(originalArgs)
            : runProgram(originalArgs);
          originalSame = Boolean(originalJudged.executionError) &&
            matchesFailureSignature(originalJudged, target);
        }
        details.push({
          config: crossConfig,
          ok: originalSame,
          status: originalSame ? 'same_failure_as_original' : 'new_failure_on_other_config',
          checks: 0,
          expectedRows: built.expectedRows.length,
          mismatched: 0,
          classification: info?.classification ?? null,
          stage: info?.stage ?? null,
        });
        continue;
      }
      details.push({
        config: crossConfig,
        ok,
        status: judged.executionError
          ? (info.compileFailed ? 'compile_failed' : info.classification)
          : (ok ? 'verified' : 'mismatched'),
        checks,
        expectedRows: built.expectedRows.length,
        mismatched,
        classification: info?.classification ?? null,
        stage: info?.stage ?? null,
      });
    }
    return {
      ok: details.length > 0 && details.every(item => item.ok),
      configs: details,
      skipped: details.some(item => item.status === 'skipped'),
    };
  };

  let attemptedVerification = await verifyCases(currentCases, flags);
  let fallback = false;
  let fallbackReason = null;
  if (!attemptedVerification.verification.stable) {
    fallback = true;
    fallbackReason = `candidate verification ${attemptedVerification.verification.status}`;
    currentCases = allCases;
    flags = {};
  }

  let chosenBuilt = buildProgram(currentCases, flags);
  let chosenVerification = fallback
    ? await verifyCases(currentCases, flags)
    : attemptedVerification;
  let cross = await crossVerify(chosenBuilt);

  if (!cross.ok && !fallback) {
    fallback = true;
    fallbackReason = 'cross-backend correctness verification failed';
    currentCases = allCases;
    flags = {};
    chosenBuilt = buildProgram(currentCases, flags);
    chosenVerification = await verifyCases(currentCases, flags);
    cross = await crossVerify(chosenBuilt);
  }

  const capturedFinal = chosenVerification.captured;
  let finalFailure = null;
  for (const run of capturedFinal) {
    if (matchesCompileTarget(run, target, verifyConfig)) {
      finalFailure = failureInfoFromRun(run, config);
      break;
    }
  }
  if (!finalFailure && capturedFinal.length > 0) {
    finalFailure = failureInfoFromRun(
      capturedFinal[capturedFinal.length - 1],
      config,
    );
  }
  if (!finalFailure) {
    finalFailure = {
      classification: target.classification,
      stage: target.stage,
      errorType: target.errorType,
      toolchainIssue: target.toolchainIssue,
      exceptionName: target.exceptionName,
      compileFailed: target.classification !== 'timeout',
      config: { ...config },
      message: entry.failure?.message ?? '',
      stdout: '',
      stderr: stderrLog,
    };
  }

  const reducedSource = chosenBuilt.source;
  const caseIds = currentCases.map(item => item.id);
  const ok = !fallback &&
    chosenVerification.verification.stable &&
    cross.ok;
  const result = {
    ok,
    kind: 'compile_failure_reduction',
    sourceEvidence: {
      id: entry.id ?? null,
      dir: sourceDir ?? null,
      seed: entry.seed ?? null,
      count: entry.count ?? null,
      depth: entry.depth ?? null,
      originalCases: allCases.length,
      originalSourceLength: source.length,
      originalSourceHash: createHash('sha256').update(source).digest('hex'),
    },
    target: {
      classification: target.classification,
      stage: target.stage,
      errorType: target.errorType,
      toolchainIssue: target.toolchainIssue,
      exceptionName: target.exceptionName,
      matchDegraded: target.matchDegraded,
      config,
    },
    reduced: {
      caseIds,
      caseCount: currentCases.length,
      options: { ...flags },
      sourceLength: reducedSource.length,
      sourceHash: createHash('sha256').update(reducedSource).digest('hex'),
      astHashes: currentCases.map(item => astHash(item.ast)),
      classification: finalFailure.classification,
      stage: finalFailure.stage,
      errorType: finalFailure.errorType,
      toolchainIssue: finalFailure.toolchainIssue,
      exceptionName: finalFailure.exceptionName ?? null,
      matchDegraded: target.matchDegraded,
      config,
      message: finalFailure.message,
      fallback,
      fallbackReason,
      verification: chosenVerification.verification,
      attemptedVerification: fallback
        ? attemptedVerification.verification
        : undefined,
      crossVerification: cross,
    },
    stages: {
      case: {
        removedCases: allCases.length - caseIds.length,
        trace: caseTrace,
      },
      function: {
        options: { ...flags },
        trace: functionTrace,
      },
      expression: {
        trace: expressionTrace,
      },
    },
    budget: budget.summary(),
    durationMs: Date.now() - started,
  };

  if (options.outDir) {
    const outDir = resolve(String(options.outDir));
    mkdirSync(outDir, { recursive: true });
    copyOrWrite(
      sourceDir ? join(sourceDir, 'case.json') : '',
      join(outDir, 'original.case.json'),
      JSON.stringify(entry, null, 2) + '\n',
    );
    const originalDir = join(outDir, 'original');
    mkdirSync(originalDir, { recursive: true });
    copyOrWrite(
      sourceDir ? join(sourceDir, 'repro.mbt') : '',
      join(originalDir, 'original.mbt'),
      source,
    );
    if (sourceDir) {
      copyOrWrite(join(sourceDir, 'stderr.log'), join(outDir, 'original.stderr.log'));
      copyOrWrite(join(sourceDir, 'stdout.log'), join(outDir, 'original.stdout.log'));
    }
    writeFileSync(join(outDir, 'moon.mod'), MOON_MOD);
    writeFileSync(join(outDir, 'moon.pkg'), MOON_PKG);
    writeFileSync(join(outDir, 'repro.mbt'), reducedSource);
    writeFileSync(
      join(outDir, 'expected.txt'),
      chosenBuilt.expectedRows
        .map(row => `X ${row.caseId} ${row.rowKind} ${row.inputIndex} ${row.payload}`)
        .join('\n') + '\n',
    );
    if (finalFailure.stderr) {
      writeFileSync(join(outDir, 'reduced.stderr.log'), finalFailure.stderr);
    }
    const reducedEntry = {
      version: 1,
      id: reducedCaseId(entry, reducedSource),
      kind: 'compile_failure_reduction',
      generator: 'regressions/semantic_probes/expr/reduce_ice.mjs',
      sourceEvidenceId: entry.id ?? null,
      seed: entry.seed ?? null,
      count: entry.count ?? null,
      depth: entry.depth ?? null,
      config,
      classification: target.classification,
      stage: target.stage,
      errorType: target.errorType,
      toolchainIssue: target.toolchainIssue,
      exceptionName: target.exceptionName,
      matchDegraded: target.matchDegraded,
      failure: {
        kind: finalFailure.classification === 'toolchain_ice'
          ? 'toolchain_ice'
          : 'execution',
        classification: finalFailure.classification,
        stage: finalFailure.stage,
        errorType: finalFailure.errorType,
        toolchainIssue: finalFailure.toolchainIssue,
        exceptionName: finalFailure.exceptionName ?? null,
        message: finalFailure.message,
        stderrExcerpt: truncate(finalFailure.stderr, 16000),
      },
      failureSignature: {
        kind: finalFailure.classification === 'toolchain_ice'
          ? 'toolchain_ice'
          : 'execution',
        type: null,
        rowKind: null,
        inputIndex: null,
      },
      reducedFrom: {
        id: entry.id ?? null,
        cases: allCases.length,
        sourceLength: source.length,
      },
      caseIds,
      options: { ...flags },
      argTokens: chosenBuilt.argTokens,
      expectedRows: chosenBuilt.expectedRows,
      reduction: {
        fallback,
        fallbackReason,
        matchDegraded: target.matchDegraded,
        exceptionName: target.exceptionName,
        verification: chosenVerification.verification,
        crossVerification: cross,
        budget: budget.summary(),
      },
      toolchain: entry.toolchain ?? null,
    };
    writeFileSync(
      join(outDir, 'case.json'),
      JSON.stringify(reducedEntry, null, 2) + '\n',
    );
    writeFileSync(
      join(outDir, 'reduction.json'),
      JSON.stringify(result, null, 2) + '\n',
    );
    result.outDir = outDir;
    result.files = {
      originalCase: join(outDir, 'original.case.json'),
      originalSource: join(originalDir, 'original.mbt'),
      reducedSource: join(outDir, 'repro.mbt'),
      case: join(outDir, 'case.json'),
      expected: join(outDir, 'expected.txt'),
      reduction: join(outDir, 'reduction.json'),
    };
  }
  return result;
}

export async function reduceEvidenceFile(pathOrId, options = {}) {
  const loaded = loadEvidence(pathOrId, options);
  return await reduceEvidence({
    entry: loaded.entry,
    source: loaded.source,
    sourceDir: loaded.dir,
    options,
  });
}

function parseList(value) {
  return String(value ?? '').split(',').map(item => item.trim()).filter(Boolean);
}

function parseCliArgs(argv) {
  const options = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--evidence') options.evidence = argv[++i];
    else if (arg.startsWith('--evidence=')) options.evidence = arg.slice(11);
    else if (arg === '--out') options.outDir = argv[++i];
    else if (arg.startsWith('--out=')) options.outDir = arg.slice(6);
    else if (arg === '--config') options.config = argv[++i];
    else if (arg.startsWith('--config=')) options.config = arg.slice(9);
    else if (arg === '--timeout') options.timeout = Number(argv[++i]);
    else if (arg.startsWith('--timeout=')) options.timeout = Number(arg.slice(10));
    else if (arg === '--max-evaluations') options.maxEvaluations = Number(argv[++i]);
    else if (arg.startsWith('--max-evaluations=')) options.maxEvaluations = Number(arg.slice(18));
    else if (arg === '--max-steps') options.maxSteps = Number(argv[++i]);
    else if (arg.startsWith('--max-steps=')) options.maxSteps = Number(arg.slice(12));
    else if (arg === '--max-duration-ms') options.maxDurationMs = Number(argv[++i]);
    else if (arg.startsWith('--max-duration-ms=')) options.maxDurationMs = Number(arg.slice(18));
    else if (arg === '--verify-runs') options.verifyRuns = Number(argv[++i]);
    else if (arg.startsWith('--verify-runs=')) options.verifyRuns = Number(arg.slice(14));
    else if (arg === '--max-expression-steps') options.maxExpressionSteps = Number(argv[++i]);
    else if (arg.startsWith('--max-expression-steps=')) options.maxExpressionSteps = Number(arg.slice(23));
    else if (arg === '--shrink-candidate-limit') options.shrinkCandidateLimit = Number(argv[++i]);
    else if (arg.startsWith('--shrink-candidate-limit=')) options.shrinkCandidateLimit = Number(arg.slice(25));
    else if (arg === '--cross-targets') options.crossTargets = parseList(argv[++i]);
    else if (arg.startsWith('--cross-targets=')) options.crossTargets = parseList(arg.slice(16));
    else if (arg === '--cross-modes') options.crossModes = parseList(argv[++i]);
    else if (arg.startsWith('--cross-modes=')) options.crossModes = parseList(arg.slice(14));
    else if (arg === '--max-cross-configs') options.maxCrossConfigs = Number(argv[++i]);
    else if (arg.startsWith('--max-cross-configs=')) options.maxCrossConfigs = Number(arg.slice(20));
    else positional.push(arg);
  }
  if (!options.evidence && positional.length > 0) options.evidence = positional[0];
  return options;
}

const HELP = `用法: node reduce_ice.mjs --evidence PATH_OR_ID [options]
  --evidence P           已保存证据目录、case.json 或证据 id（默认搜索 expr/evidence）
  --out DIR              输出目录（默认 expr/reductions/<id>，不修改原证据）
  --config T/M           覆盖失败配置（默认使用证据中的 config）
  --cross-targets A,B    跨后端校验 target 子集（默认四后端）
  --cross-modes A,B      跨后端校验 mode 子集（默认 debug,release）
  --max-cross-configs N  最多校验的跨配置数
  --max-evaluations N    有界执行：最大 moon 调用次数（默认 300）
  --max-steps N          有界执行：最大表达式缩减步数（默认 120）
  --max-duration-ms N    有界执行：总时长预算毫秒（默认 600000）
  --timeout N            单次 moon 运行超时毫秒（默认 120000）
  --verify-runs N        候选独立复跑次数（默认 3）
  --help                 显示帮助
`;

async function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      failures: [{ kind: 'cli', message: error.message }],
    }, null, 2));
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  if (!options.evidence) {
    console.log(JSON.stringify({
      ok: false,
      failures: [{ kind: 'cli', message: '--evidence requires a path or evidence id' }],
    }, null, 2));
    process.exitCode = 1;
    return;
  }
  try {
    const loaded = loadEvidence(options.evidence, options);
    const outDir = options.outDir ??
      join(EXPR_DIR, 'reductions', String(loaded.entry.id ?? 'reduction'));
    const result = await reduceEvidenceFile(options.evidence, {
      ...options,
      outDir,
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      failures: [{ kind: 'fatal', message: error.message, stack: error.stack }],
    }, null, 2));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.log(JSON.stringify({
      ok: false,
      failures: [{ kind: 'fatal', message: error.message, stack: error.stack }],
    }, null, 2));
    process.exitCode = 1;
  });
}
