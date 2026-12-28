// Failure corpus: deterministic dedupe, evidence saving and historical replay.

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { canonicalString } from './ast.mjs';
import { MOON_MOD, MOON_PKG } from './emit.mjs';
import { classifyEmiFailure } from './emi.mjs';
import {
  compareProgramOutput,
  moonEnvironment,
  runMoonProgram,
} from './runner.mjs';
import {
  failureSignature,
  signatureKey,
} from './minimize.mjs';

export function corpusEntryId({ signature, type, ast, inputs }) {
  const material = canonicalString({ signature, type, ast, inputs });
  return 'e_' + createHash('sha256').update(material).digest('hex').slice(0, 20);
}

export function executionEvidenceId({ config, classification, message, source }) {
  const material = canonicalString({
    config: { target: config.target, mode: config.mode },
    classification,
    message,
    source,
  });
  return 'x_' + createHash('sha256').update(material).digest('hex').slice(0, 20);
}

export function loadCorpus(corpusDir) {
  if (!corpusDir || !existsSync(corpusDir)) {
    return { entries: [], errors: [] };
  }
  const entries = [];
  const errors = [];
  const dirents = readdirSync(corpusDir, { withFileTypes: true })
    .filter(item => item.isDirectory() && !item.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const dirent of dirents) {
    const dir = join(corpusDir, dirent.name);
    const casePath = join(dir, 'case.json');
    if (!existsSync(casePath)) continue;
    try {
      const entry = JSON.parse(readFileSync(casePath, 'utf8'));
      if (entry.kind === 'compile_failure_reduction') continue;
      const reproPath = join(dir, 'repro.mbt');
      const source = existsSync(reproPath) ? readFileSync(reproPath, 'utf8') : entry.source;
      entries.push({ ...entry, dir, source });
    } catch (error) {
      errors.push({ dir, message: error.message });
    }
  }
  return { entries, errors };
}

export function saveCorpusEntry({
  corpusDir,
  id,
  entry,
  source,
  originalSource,
  expectedText,
  observedText,
  originalObservedText,
  rawStdoutText,
  rawStderrText,
}) {
  const dir = join(corpusDir, id);
  const casePath = join(dir, 'case.json');
  if (existsSync(casePath)) {
    return { saved: false, duplicate: true, id, path: dir };
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'moon.mod'), MOON_MOD);
  writeFileSync(join(dir, 'moon.pkg'), MOON_PKG);
  writeFileSync(join(dir, 'repro.mbt'), source);
  if (originalSource !== undefined) {
    const originalDir = join(dir, 'original');
    mkdirSync(originalDir, { recursive: true });
    writeFileSync(join(originalDir, 'original.mbt'), originalSource);
  }
  if (expectedText !== undefined) {
    writeFileSync(join(dir, 'expected.txt'), expectedText);
  }
  if (observedText !== undefined) {
    writeFileSync(join(dir, 'observed.txt'), observedText);
  }
  if (originalObservedText !== undefined) {
    writeFileSync(join(dir, 'original.observed.txt'), originalObservedText);
  }
  if (rawStdoutText !== undefined) {
    writeFileSync(join(dir, 'stdout.log'), rawStdoutText);
  }
  if (rawStderrText !== undefined) {
    writeFileSync(join(dir, 'stderr.log'), rawStderrText);
  }
  writeFileSync(casePath, JSON.stringify(entry, null, 2) + '\n');
  return { saved: true, duplicate: false, id, path: dir };
}

// An evidence entry saved from an EMI program is classified with the same
// trap-poison reading the campaign used, so a replayed abort is `emi_trap`
// again instead of a generic execution error.
function emiTrapPoison(entry) {
  return Number(entry?.emi?.trapPoison ?? 0) > 0 || entry?.classification === 'emi_trap'
    ? 1
    : 0;
}

export function storedExecutionTarget(entry) {
  const failure = entry.failure ?? {};
  const classification = entry.classification ?? failure.classification ?? 'execution_error';
  let stage = failure.stage ?? entry.stage ?? null;
  if (!stage) {
    const info = classifyEmiFailure(
      failure.stderrExcerpt ?? entry.stderrExcerpt ?? '',
      failure.message ?? entry.message ?? '',
      { trapPoison: emiTrapPoison(entry) },
    );
    stage = info.stage;
  }
  return {
    classification,
    stage,
    errorType: failure.errorType ?? failure.kind ?? classification,
    config: entry.config ?? null,
  };
}

function classifyReproduction(entry, judged, config, stdout, stderr) {
  const checks = judged.executionError
    ? 0
    : (Number.isFinite(judged.checks)
      ? judged.checks
      : (judged.expectedRows ?? entry.expectedRows?.length ?? 0));
  if (judged.executionError) {
    const info = classifyEmiFailure(
      judged.executionError.stderr,
      judged.executionError.message,
      { trapPoison: emiTrapPoison(entry) },
    );
    const failure = {
      ...judged.executionError,
      kind: info.classification === 'toolchain_ice'
        ? 'toolchain_ice'
        : (judged.executionError.kind ?? 'execution'),
      classification: info.classification,
      stage: info.stage,
      errorType: info.errorType,
      toolchainIssue: info.toolchainIssue,
    };
    if (entry.kind === 'execution_evidence' || entry.kind === 'compile_failure_reduction') {
      const target = storedExecutionTarget(entry);
      const matched = target.classification === info.classification &&
        target.stage === info.stage;
      let status = matched ? 'reproduced' : 'changed';
      if (!matched && info.classification === 'timeout') status = 'inconclusive';
      return {
        id: entry.id,
        status,
        config,
        failure,
        failures: [failure],
        checks,
        stdout,
        stderr,
        classification: info.classification,
        stage: info.stage,
      };
    }
    return {
      id: entry.id,
      status: 'error',
      config,
      failure,
      checks,
      stdout,
      stderr,
      classification: info.classification,
      stage: info.stage,
    };
  }
  if (judged.all.length === 0) {
    return {
      id: entry.id,
      status: 'resolved',
      config,
      checks,
      stdout,
      stderr,
    };
  }
  const targetKey = entry.signature ? signatureKey(entry.signature) : null;
  let matched = null;
  if (targetKey) {
    for (const failure of judged.all) {
      const sig = failureSignature(failure, entry.type);
      if (signatureKey(sig) === targetKey) {
        matched = failure;
        break;
      }
    }
  }
  return {
    id: entry.id,
    status: matched ? 'reproduced' : 'changed',
    config,
    failure: matched ?? judged.all[0],
    failures: judged.all,
    checks,
    stdout,
    stderr,
  };
}

export function reproduceEntry(entry, options = {}) {
  const config = options.config ?? entry.config;
  if (typeof options.runEntry === 'function') {
    const simulated = options.runEntry(entry, config);
    if (simulated.executionError) {
      return classifyReproduction(entry, { executionError: simulated.executionError, all: [] },
        config, simulated.stdout ?? '', simulated.stderr ?? '');
    }
    return classifyReproduction(entry, {
      all: simulated.all ?? [],
      executionError: null,
    }, config, simulated.stdout ?? '', simulated.stderr ?? '');
  }
  const source = entry.source ??
    readFileSync(join(entry.dir, 'repro.mbt'), 'utf8');
  const argTokens = entry.argTokens ?? [];
  const expectedRows = entry.expectedRows ?? [];
  const raw = runMoonProgram({
    source,
    argTokens,
    config,
    timeout: options.timeout,
    env: options.env ?? moonEnvironment(),
  });
  if (raw.executionError) {
    return classifyReproduction(entry, { executionError: raw.executionError, all: [] },
      config, raw.stdout, raw.stderr);
  }
  const judged = compareProgramOutput(raw.stdout, expectedRows);
  return classifyReproduction(entry, judged, config, raw.stdout, raw.stderr);
}

export function replayCorpus({ corpusDir, env, timeout, configOverride }) {
  const loaded = loadCorpus(corpusDir);
  const results = loaded.entries.map(entry => {
    const result = reproduceEntry(entry, {
      env,
      timeout,
      config: configOverride ?? entry.config,
    });
    return {
      ...result,
      entryDir: entry.dir,
    };
  });
  return {
    entries: loaded.entries.length,
    errors: loaded.errors,
    results,
  };
}
