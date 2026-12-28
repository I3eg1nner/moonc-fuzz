// Isolated MoonBit build/run driver and output-protocol judge.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  MARKER,
  MOON_MOD,
  MOON_PKG,
  buildProgram,
} from './emit.mjs';
import { canonicalValue, evaluateExpr } from './interpreter.mjs';

export const ALL_TARGETS = ['wasm', 'wasm-gc', 'js', 'native'];
export const ALL_MODES = ['debug', 'release'];

export function classifyExecutionFailure(stderr, message = '') {
  const text = String(stderr ?? '');
  const msg = String(message ?? '');
  if (/Oops, the compiler has encountered an unexpected situation/i.test(text) ||
      /This is a bug in the compiler/i.test(text) ||
      /Compiler args:\s+\S*moonc\s+link-core/i.test(text)) {
    const stage = /link-core|failed to link/i.test(text + '\n' + msg) ? 'link' : 'compile';
    return {
      classification: 'toolchain_ice',
      stage,
      errorType: 'toolchain_ice',
      compileFailed: true,
      inconclusive: false,
      toolchainIssue: true,
    };
  }
  if (/ETIMEDOUT|timed out|timeout/i.test(msg) ||
      /ETIMEDOUT|timed out/i.test(text)) {
    return {
      classification: 'timeout',
      stage: 'timeout',
      errorType: 'timeout',
      compileFailed: false,
      inconclusive: true,
      toolchainIssue: false,
    };
  }
  if (/panicked at|runtime error|Error: panic|unreachable executed/i.test(text)) {
    return {
      classification: 'execution_error',
      stage: 'runtime',
      errorType: 'runtime',
      compileFailed: false,
      inconclusive: true,
      toolchainIssue: false,
    };
  }
  if (/failed to link|link error|linker/i.test(text)) {
    return {
      classification: 'execution_error',
      stage: 'link',
      errorType: 'link',
      compileFailed: true,
      inconclusive: false,
      toolchainIssue: false,
    };
  }
  if (/failed to compile|compiler error|moonc\s+(?:check|build|link-core)|Syntax error|Type error|error\[|Error: \[/i.test(text)) {
    return {
      classification: 'execution_error',
      stage: 'compile',
      errorType: 'compile',
      compileFailed: true,
      inconclusive: false,
      toolchainIssue: false,
    };
  }
  return {
    classification: 'execution_error',
    stage: 'execution',
    errorType: 'execution',
    compileFailed: false,
    inconclusive: true,
    toolchainIssue: false,
  };
}

export function classifyExecutionError(stderr, message = '') {
  return classifyExecutionFailure(stderr, message).classification;
}

const LINE_RE = /^X (\S+) (C|R|A|F|G|L|E) (\d+) (\S+)$/;
const DEFAULT_TIMEOUT = 120000;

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
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || result.stdout || result.error?.message || '').trim() };
  }
  return { ok: true, text: (result.stdout || '').trim() };
}

export function parseProgramOutput(stdout) {
  const lines = String(stdout).split('\n');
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
      caseId: match[1],
      rowKind: match[2],
      inputIndex: Number(match[3]),
      id: `${match[1]}.${match[2]}.${match[3]}`,
      payload: match[4],
      lineNumber: i + 1,
    });
  }
  return { entries, malformed };
}

export function compareProgramOutput(stdout, expectedRows) {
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
        kind: 'unknown', id, caseId: list[0].caseId,
        rowKind: list[0].rowKind, inputIndex: list[0].inputIndex,
        observed: list.map(item => item.payload),
      });
    } else if (list.length > 1) {
      const exp = expectedById.get(id);
      duplicate.push({
        kind: 'duplicate', id, caseId: exp.caseId,
        rowKind: exp.rowKind, inputIndex: exp.inputIndex,
        type: exp.type, expected: exp.payload,
        observed: list.map(item => item.payload),
      });
    }
  }
  let verified = 0;
  for (const row of expectedRows) {
    const list = observedById.get(row.id);
    if (!list) {
      missing.push({
        kind: 'missing', id: row.id, caseId: row.caseId,
        rowKind: row.rowKind, inputIndex: row.inputIndex,
        type: row.type, expected: row.payload,
      });
      continue;
    }
    if (list.length !== 1) continue;
    verified += 1;
    if (list[0].payload !== row.payload) {
      mismatches.push({
        kind: 'value_mismatch',
        id: row.id,
        caseId: row.caseId,
        rowKind: row.rowKind,
        inputIndex: row.inputIndex,
        type: row.type,
        expected: row.payload,
        observed: list[0].payload,
      });
    }
  }
  const malformedEntries = malformed.map(item => ({
    kind: 'malformed',
    id: `line.${item.lineNumber}`,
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
    valueMismatchCount: mismatches.length,
    inconclusiveCount,
    mismatches,
    missing,
    duplicate,
    malformed,
    unknown,
    all,
  };
}

export function runMoonProgram({ source, argTokens, config, timeout = DEFAULT_TIMEOUT, env }) {
  const root = mkdtempSync(join(tmpdir(), 'mbt-expr-'));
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
    args.push('--', MARKER, ...argTokens.map(token => String(token)));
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
      return {
        ok: false,
        executionError: {
          kind: 'execution',
          config: { target: config.target, mode: config.mode },
          message: result.error.message,
          stdout,
          stderr,
        },
        stdout,
        stderr,
        source,
      };
    }
    if (result.status !== 0) {
      return {
        ok: false,
        executionError: {
          kind: 'execution',
          config: { target: config.target, mode: config.mode },
          message: `moon exited ${result.status}${result.signal ? ` (${result.signal})` : ''}`,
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

export function runProgram({ source, expectedRows, argTokens, config, timeout, env }) {
  const raw = runMoonProgram({ source, argTokens, config, timeout, env });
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
    };
  }
  const judged = compareProgramOutput(raw.stdout, expectedRows);
  return { ...judged, stdout: raw.stdout, stderr: raw.stderr };
}

export function runCases({ cases, config, timeout, env }) {
  const built = buildProgram(cases);
  return {
    ...runProgram({
      source: built.source,
      expectedRows: built.expectedRows,
      argTokens: built.argTokens,
      config,
      timeout,
      env,
    }),
    source: built.source,
    expectedRowsDetail: built.expectedRows,
  };
}

// One case with one equivalence-modulo-inputs variant for `inputIndex`.  The
// expectation is the original's value under that input, which is what makes
// the variant's E row meaningful; `buildProgram` rejects a variant whose
// recorded expectation differs.
export function runSingleEmiCase({
  ast,
  variant,
  type,
  inputs,
  caseId = '0',
  inputIndex = 0,
  config,
  timeout,
  env,
}) {
  const expected = canonicalValue(type, evaluateExpr(ast, {}, inputs[inputIndex]));
  const emi = inputs.map((_, j) => (j === inputIndex
    ? { ok: true, ast: variant, expected }
    : null));
  const built = buildProgram([{ id: caseId, type, ast, inputs, emi }], { contextCases: 0 });
  return {
    ...runProgram({
      source: built.source,
      expectedRows: built.expectedRows,
      argTokens: built.argTokens,
      config,
      timeout,
      env,
    }),
    source: built.source,
    expectedRowsDetail: built.expectedRows,
  };
}

export function runSingleAstCase({ ast, type, inputs, caseId = '0', config, timeout, env }) {
  const built = buildProgram([{ id: caseId, type, ast, inputs }], { contextCases: 1 });
  return {
    ...runProgram({
      source: built.source,
      expectedRows: built.expectedRows,
      argTokens: built.argTokens,
      config,
      timeout,
      env,
    }),
    source: built.source,
    expectedRowsDetail: built.expectedRows,
  };
}
