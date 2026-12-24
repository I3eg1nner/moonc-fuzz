// MoonBit build/run driver, output protocol judge and clue classification.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { MOON_MOD, MOON_PKG } from './emit.mjs';

export const ALL_TARGETS = ['wasm', 'wasm-gc', 'js', 'native'];
export const ALL_MODES = ['debug', 'release'];
export const DEFAULT_TIMEOUT = 120000;

const LINE_RE = /^R (\S+) (.*)$/;

export function moonEnvironment() {
  const env = { ...process.env };
  if (env.MOON_HOME) {
    env.PATH = join(env.MOON_HOME, 'bin') + delimiter + (env.PATH ?? '');
  }
  return env;
}

export function moonVersion(options = {}) {
  const result = spawnSync('moon', ['version', '--all'], {
    encoding: 'utf8',
    env: options.env ?? moonEnvironment(),
    timeout: 30000,
  });
  if (result.error) {
    return {
      ok: false,
      clue: 'toolchain',
      error: result.error.message,
      code: result.error.code ?? null,
    };
  }
  if (result.status !== 0) {
    return {
      ok: false,
      clue: 'toolchain',
      error: (result.stderr || result.stdout || `moon version exited ${result.status}`).trim(),
      code: result.status,
    };
  }
  return {
    ok: true,
    clue: 'toolchain',
    text: (result.stdout || '').trim(),
  };
}

export function classifyExecutionFailure(input = {}) {
  const message = String(input.message ?? '');
  const stderr = String(input.stderr ?? '');
  const signal = input.signal ?? null;
  const errorCode = input.errorCode ?? input.code ?? null;

  if (errorCode === 'ENOENT') {
    return {
      clue: 'toolchain',
      classification: 'toolchain_missing',
      compileFailed: true,
      inconclusive: false,
      stage: 'toolchain',
      errorType: 'toolchain_missing',
    };
  }
  if (errorCode === 'ETIMEDOUT' || /ETIMEDOUT|timed out|timeout/i.test(message)) {
    return {
      clue: 'runtime',
      classification: 'runtime_timeout',
      compileFailed: false,
      inconclusive: true,
      stage: 'timeout',
      errorType: 'timeout',
    };
  }
  if (signal) {
    return {
      clue: 'runtime',
      classification: 'runtime_signal',
      compileFailed: false,
      inconclusive: true,
      stage: 'runtime',
      errorType: 'runtime',
    };
  }
  if (/Oops, the compiler has encountered an unexpected situation/i.test(stderr) ||
      /This is a bug in the compiler/i.test(stderr) ||
      /Compiler args:\s+\S*moonc\s+link-core/i.test(stderr)) {
    const stage = /link-core|failed to link/i.test(stderr + '\n' + message) ? 'link' : 'compile';
    return {
      clue: 'toolchain',
      classification: 'toolchain_ice',
      compileFailed: true,
      inconclusive: false,
      stage,
      errorType: 'toolchain_ice',
    };
  }
  if (/(panicked at|panic:|RuntimeError|unreachable|abort(?:ed)?|segmentation|SIG(?:SEGV|ABRT|BUS|ILL|TRAP)|trap)/i.test(stderr)) {
    return {
      clue: 'runtime',
      classification: 'runtime_failure',
      compileFailed: false,
      inconclusive: true,
      stage: 'runtime',
      errorType: 'runtime',
    };
  }
  if (/(\[E\d+\]|Error:|error:|moonc|failed to build|compile error)/i.test(stderr)) {
    return {
      clue: 'toolchain',
      classification: 'toolchain_compile',
      compileFailed: true,
      inconclusive: false,
      stage: 'compile',
      errorType: 'compile',
    };
  }
  return {
    clue: 'runtime',
    classification: 'runtime_failure',
    compileFailed: false,
    inconclusive: true,
    stage: 'execution',
    errorType: 'execution',
  };
}

export function classifyExecutionError(input = {}) {
  const info = classifyExecutionFailure(input);
  return { clue: info.clue, classification: info.classification };
}

export function parseProgramOutput(stdout) {
  const raw = String(stdout ?? '');
  const lines = raw.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const entries = [];
  const malformed = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = LINE_RE.exec(line);
    if (!match) {
      malformed.push({ lineNumber: i + 1, line });
      continue;
    }
    entries.push({
      id: match[1],
      payload: match[2],
      lineNumber: i + 1,
    });
  }
  return { entries, malformed };
}

export function judgeOutput(stdout, expectedRows) {
  const expectedById = new Map(expectedRows.map(row => [row.id, row]));
  const { entries, malformed } = parseProgramOutput(stdout);
  const observedById = new Map();
  for (const entry of entries) {
    const list = observedById.get(entry.id);
    if (list) list.push(entry);
    else observedById.set(entry.id, [entry]);
  }
  const mismatches = [];
  const missing = [];
  const duplicate = [];
  const unknown = [];
  for (const [id, list] of observedById) {
    if (!expectedById.has(id)) {
      unknown.push({
        kind: 'unknown',
        classification: 'core_unknown',
        clue: 'core',
        id,
        category: null,
        observed: list.map(item => item.payload),
      });
    } else if (list.length > 1) {
      const expected = expectedById.get(id);
      duplicate.push({
        kind: 'duplicate',
        classification: 'core_duplicate',
        clue: 'core',
        id,
        category: expected.category,
        expected: expected.expected,
        observed: list.map(item => item.payload),
      });
    }
  }
  let verified = 0;
  for (const row of expectedRows) {
    const list = observedById.get(row.id);
    if (!list) {
      missing.push({
        kind: 'missing',
        classification: 'core_missing',
        clue: 'core',
        id: row.id,
        category: row.category,
        expected: row.expected,
      });
      continue;
    }
    if (list.length !== 1) continue;
    verified += 1;
    if (list[0].payload !== row.expected) {
      mismatches.push({
        kind: 'value_mismatch',
        classification: 'core_value_mismatch',
        clue: 'core',
        id: row.id,
        category: row.category,
        expected: row.expected,
        observed: list[0].payload,
      });
    }
  }
  const malformedEntries = malformed.map(item => ({
    kind: 'malformed',
    classification: 'core_malformed',
    clue: 'core',
    lineNumber: item.lineNumber,
    line: item.line,
  }));
  const all = [
    ...mismatches,
    ...missing,
    ...duplicate,
    ...unknown,
    ...malformedEntries,
  ];
  const inconclusiveCount = missing.length + duplicate.length +
    unknown.length + malformedEntries.length;
  return {
    ok: all.length === 0,
    checks: verified,
    expectedRows: expectedRows.length,
    verified,
    mismatched: mismatches.length,
    valueMismatchCount: mismatches.length,
    inconclusiveCount,
    mismatches,
    missing,
    duplicate,
    malformed: malformedEntries,
    unknown,
    all,
  };
}

export function runMoonProgram({ source, config, timeout = DEFAULT_TIMEOUT, env }) {
  const root = mkdtempSync(join(tmpdir(), 'mbt-stdlib-'));
  try {
    writeFileSync(join(root, 'moon.mod'), MOON_MOD);
    writeFileSync(join(root, 'moon.pkg'), MOON_PKG);
    writeFileSync(join(root, 'main.mbt'), source);
    const buildDir = join(root, '_build');
    const args = [
      'run', '.',
      '--target-dir', buildDir,
      '--target', config.target,
    ];
    if (config.mode === 'release') args.push('--release');
    const result = spawnSync('moon', args, {
      cwd: root,
      env: env ?? moonEnvironment(),
      encoding: 'utf8',
      timeout,
      maxBuffer: 32 * 1024 * 1024,
    });
    const stdout = result.stdout ?? '';
    const stderr = result.stderr ?? '';
    if (result.error) {
      const classified = classifyExecutionFailure({
        message: result.error.message,
        errorCode: result.error.code,
        stderr,
        signal: result.signal ?? null,
      });
      return {
        ok: false,
        executionError: {
          kind: 'execution_error',
          config,
          message: result.error.message,
          errorCode: result.error.code ?? null,
          signal: result.signal ?? null,
          ...classified,
          toolchainIssue: classified.clue === 'toolchain',
          stdout,
          stderr,
        },
        stdout,
        stderr,
        source,
      };
    }
    if (result.status !== 0) {
      const message = `moon exited ${result.status}${result.signal ? ` (${result.signal})` : ''}`;
      const classified = classifyExecutionFailure({
        message,
        stderr,
        signal: result.signal ?? null,
        errorCode: result.status,
      });
      return {
        ok: false,
        executionError: {
          kind: 'execution_error',
          config,
          message,
          status: result.status,
          signal: result.signal ?? null,
          ...classified,
          toolchainIssue: classified.clue === 'toolchain',
          stdout,
          stderr,
        },
        stdout,
        stderr,
        source,
      };
    }
    return { ok: true, stdout, stderr, source };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function runProgram({ source, expectedRows, config, timeout, env }) {
  const raw = runMoonProgram({ source, config, timeout, env });
  if (raw.executionError) {
    return {
      ok: false,
      checks: 0,
      executionError: raw.executionError,
      all: [raw.executionError],
      mismatches: [],
      missing: [],
      duplicate: [],
      malformed: [],
      unknown: [],
      stdout: raw.stdout,
      stderr: raw.stderr,
      source: raw.source,
    };
  }
  const judged = judgeOutput(raw.stdout, expectedRows);
  return {
    ...judged,
    stdout: raw.stdout,
    stderr: raw.stderr,
    source: raw.source,
  };
}
