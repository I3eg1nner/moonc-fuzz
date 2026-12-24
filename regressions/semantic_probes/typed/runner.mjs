// Isolated MoonBit build/run driver and output-protocol judge for typed probes.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

export const ALL_TARGETS = ['wasm', 'wasm-gc', 'js', 'native'];
export const ALL_MODES = ['debug', 'release'];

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
    return {
      ok: false,
      error: (result.stderr || result.stdout || result.error?.message || '').trim(),
    };
  }
  return { ok: true, text: (result.stdout || '').trim() };
}

export function classifyExecutionError(stderr, message = '') {
  const text = String(stderr ?? '');
  if (/Oops, the compiler has encountered an unexpected situation/i.test(text) ||
      /This is a bug in the compiler/i.test(text) ||
      /Compiler args:\s+\S*moonc\s+link-core/i.test(text)) {
    return 'toolchain_ice';
  }
  if (/ETIMEDOUT|timed out/i.test(String(message))) return 'timeout';
  if (/failed to compile|WebAssembly\.Module|error\[/i.test(text)) return 'compile_error';
  return 'execution_error';
}

const LINE_RE = /^T (\S+) (orig|xform) (\S+)$/;
const DEFAULT_TIMEOUT = 180000;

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
      phase: match[2],
      id: `${match[1]}.${match[2]}`,
      payload: match[3],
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
  let verifiedCount = 0;
  for (const [id, list] of observedById) {
    if (!expectedById.has(id)) {
      unknown.push({
        kind: 'unknown',
        id,
        caseId: list[0].caseId,
        phase: list[0].phase,
        observed: list.map(item => item.payload),
      });
    } else if (list.length > 1) {
      const exp = expectedById.get(id);
      duplicate.push({
        kind: 'duplicate',
        id,
        caseId: exp.caseId,
        phase: exp.phase,
        type: exp.type,
        expected: exp.expected,
        observed: list.map(item => item.payload),
      });
    }
  }
  for (const row of expectedRows) {
    const list = observedById.get(row.id);
    if (!list) {
      missing.push({
        kind: 'missing',
        id: row.id,
        caseId: row.caseId,
        phase: row.phase,
        type: row.type,
        expected: row.expected,
      });
      continue;
    }
    if (list.length !== 1) continue;
    // A uniquely observed known ID is a verified comparison even when the
    // payload is wrong; value differences are counted separately.
    verifiedCount += 1;
    if (list[0].payload !== row.expected) {
      mismatches.push({
        kind: 'value_mismatch',
        id: row.id,
        caseId: row.caseId,
        phase: row.phase,
        type: row.type,
        expected: row.expected,
        observed: list[0].payload,
      });
    }
  }
  for (const item of malformed) {
    mismatches.push({
      kind: 'malformed',
      id: `line.${item.lineNumber}`,
      lineNumber: item.lineNumber,
      line: item.line,
    });
  }
  const all = [...mismatches, ...missing, ...duplicate, ...unknown];
  const mismatchedCount = mismatches.filter(item => item.kind === 'value_mismatch').length;
  const inconclusiveCount = missing.length + duplicate.length +
    unknown.length + malformed.length;
  return {
    ok: all.length === 0,
    checks: verifiedCount,
    verified: verifiedCount,
    mismatched: mismatchedCount,
    inconclusive: inconclusiveCount,
    expectedRows: expectedRows.length,
    mismatches,
    missing,
    duplicate,
    malformed,
    unknown,
    all,
  };
}

export function runMoonProgram({ source, moonMod, moonPkg, config, timeout = DEFAULT_TIMEOUT, env }) {
  const base = tmpdir();
  const root = mkdtempSync(join(base, 'mbt-typed-'));
  try {
    writeFileSync(join(root, 'moon.mod'), moonMod);
    writeFileSync(join(root, 'moon.pkg'), moonPkg);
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

export function runProgram({ source, moonMod, moonPkg, expectedRows, config, timeout, env }) {
  const raw = runMoonProgram({ source, moonMod, moonPkg, config, timeout, env });
  if (raw.executionError) {
    return {
      ok: false,
      checks: 0,
      verified: 0,
      mismatched: 0,
      inconclusive: 0,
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
  const judged = compareProgramOutput(raw.stdout, expectedRows);
  return { ...judged, stdout: raw.stdout, stderr: raw.stderr, source: raw.source };
}
