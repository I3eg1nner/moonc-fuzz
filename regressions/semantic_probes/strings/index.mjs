#!/usr/bin/env node
// MoonBit correctness probes for Float/Double <-> String conversion and
// Unicode/string interpolation behavior. Four backends x debug/release.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { delimiter, join, resolve } from 'node:path';

import {
  DEFAULT_SEED,
  MODES,
  TARGETS,
  buildProbes,
  normalizeSeed,
} from './reference.mjs';
import { judgeRun, summarizeRuns } from './judge.mjs';
import { runSelfTests } from './self_test.mjs';

const PROBE_CWD = fileURLToPath(new URL('./', import.meta.url));

function invalidOptions(message, extra = {}) {
  return {
    ok: false,
    checks: 0,
    failures: [{ kind: 'invalid_options', message }],
    ...extra,
  };
}

function normalizeOptions(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    return { error: 'options must be an object' };
  }
  const targets = options.targets === undefined ? [...TARGETS] : options.targets;
  const modes = options.modes === undefined ? [...MODES] : options.modes;
  const seed = options.seed === undefined ? DEFAULT_SEED : options.seed;

  if (!Array.isArray(targets) || targets.length === 0) {
    return { error: 'options.targets must be a non-empty string array' };
  }
  if (!Array.isArray(modes) || modes.length === 0) {
    return { error: 'options.modes must be a non-empty string array' };
  }
  for (const target of targets) {
    if (typeof target !== 'string' || !TARGETS.includes(target)) {
      return {
        error: `unknown target ${JSON.stringify(target)}; expected one of ${TARGETS.join(', ')}`,
      };
    }
  }
  for (const mode of modes) {
    if (typeof mode !== 'string' || !MODES.includes(mode)) {
      return {
        error: `unknown mode ${JSON.stringify(mode)}; expected one of ${MODES.join(', ')}`,
      };
    }
  }
  if (typeof seed !== 'number' || !Number.isFinite(seed) || !Number.isInteger(seed)) {
    return { error: 'options.seed must be a finite integer number' };
  }
  let normalizedSeed;
  try {
    normalizedSeed = normalizeSeed(seed);
  } catch (error) {
    return { error: error.message };
  }
  return {
    targets: [...new Set(targets)],
    modes: [...new Set(modes)],
    seed,
    seedBigInt: normalizedSeed,
  };
}

function formatCommandError(error) {
  const parts = [];
  if (error?.status !== undefined && error?.status !== null) {
    parts.push(`exit status ${error.status}`);
  }
  if (error?.signal) parts.push(`signal ${error.signal}`);
  if (error?.message) parts.push(String(error.message).slice(0, 2000));
  const stderr = String(error?.stderr ?? '').trim();
  if (stderr) parts.push(`stderr:\n${stderr.slice(-4000)}`);
  const stdout = String(error?.stdout ?? '').trim();
  if (stdout) parts.push(`stdout:\n${stdout.slice(-2000)}`);
  return parts.join('\n').slice(0, 8000);
}

function summarizeRunEntry(run) {
  if (run.error) {
    return {
      target: run.target,
      mode: run.mode,
      ok: false,
      error: run.error,
    };
  }
  return {
    target: run.target,
    mode: run.mode,
    ok: run.result.ok,
    counts: run.result.counts,
  };
}

export async function run(options = {}) {
  const opts = normalizeOptions(options);
  if (opts.error) return invalidOptions(opts.error, { seed: options?.seed });

  let selfTests;
  try {
    selfTests = runSelfTests();
  } catch (error) {
    return {
      ok: false,
      checks: 0,
      failures: [{
        kind: 'self_test_failure',
        message: String(error?.stack || error?.message || error).slice(0, 8000),
      }],
      seed: opts.seed,
      targets: opts.targets,
      modes: opts.modes,
    };
  }

  const probes = buildProbes(opts.seed);
  const env = { ...process.env };
  if (env.MOON_HOME) {
    env.PATH = join(env.MOON_HOME, 'bin') + delimiter + (env.PATH ?? '');
  }
  const tmpBase = tmpdir();
  const buildDir = mkdtempSync(join(tmpBase, 'mbt-strings-probe-'));
  const seedText = opts.seedBigInt.toString();
  const runs = [];
  let toolchain = null;
  let toolchainError = null;

  try {
    try {
      toolchain = execFileSync('moon', ['version', '--all'], {
        cwd: PROBE_CWD,
        env,
        encoding: 'utf8',
        timeout: 30000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch (error) {
      toolchainError = formatCommandError(error);
    }

    for (const target of opts.targets) {
      for (const mode of opts.modes) {
        if (toolchainError) {
          const message = `moon version failed: ${toolchainError}`;
          runs.push({ target, mode, error: message });
          console.error(target, mode, 'ERROR', message.split('\n')[0]);
          continue;
        }
        try {
          const args = [
            'run',
            'probe',
            '--target-dir',
            buildDir,
            '--target',
            target,
            ...(mode === 'release' ? ['--release'] : []),
            '--',
            seedText,
          ];
          const output = execFileSync('moon', args, {
            cwd: PROBE_CWD,
            env,
            encoding: 'utf8',
            timeout: 180000,
            maxBuffer: 16 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          const result = judgeRun(output, probes);
          runs.push({ target, mode, result });
          const c = result.counts;
          console.error(
            target,
            mode,
            result.ok ? 'PASS' : 'FAIL',
            `passed=${c.passed}/${c.expected}`,
            `numeric=${c.numericMismatch}`,
            `format=${c.formatMismatch}`,
            `parse=${c.parseMismatch}`,
            `literal=${c.literalMismatch}`,
            `text=${c.textMismatch}`,
            `missing=${c.missing}`,
            `duplicate=${c.duplicate}`,
            `malformed=${c.malformed}`,
            `unknown=${c.unknown}`,
            `specUnclear=${c.specUnclear}`,
          );
        } catch (error) {
          const message = formatCommandError(error);
          runs.push({ target, mode, error: message });
          console.error(target, mode, 'ERROR', message.split('\n')[0]);
        }
      }
    }
  } finally {
    rmSync(buildDir, { recursive: true, force: true });
  }

  const summary = summarizeRuns(runs, probes);
  return {
    toolchain,
    ...(toolchainError ? { toolchainError } : {}),
    seed: opts.seed,
    normalizedSeed: seedText,
    targets: opts.targets,
    modes: opts.modes,
    selfTests: {
      ok: selfTests.ok,
      cases: selfTests.cases,
      count: selfTests.cases.length,
    },
    ...summary,
    runs: runs.map(summarizeRunEntry),
  };
}

function parseCli(argv) {
  const options = {};
  let selfTest = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      return { help: true };
    }
    if (arg === '--self-test') {
      selfTest = true;
      continue;
    }
    const listOption = (name, parse) => {
      if (arg === `--${name}`) {
        if (i + 1 >= argv.length) throw new Error(`missing value for --${name}`);
        options[name] = parse(argv[++i]);
        return true;
      }
      if (arg.startsWith(`--${name}=`)) {
        options[name] = parse(arg.slice(name.length + 3));
        return true;
      }
      return false;
    };
    if (listOption('targets', value => value.split(',').filter(Boolean))) continue;
    if (listOption('modes', value => value.split(',').filter(Boolean))) continue;
    if (listOption('seed', value => {
      if (!/^[+-]?\d+$/.test(value)) {
        throw new Error('--seed expects an integer');
      }
      return Number(value);
    })) continue;
    throw new Error(`unknown argument: ${arg}`);
  }
  return { options, selfTest };
}

const HELP = `Usage: node index.mjs [options]
  --targets wasm,wasm-gc,js,native   Subset of backends (default: all four)
  --modes debug,release              Subset of build modes (default: both)
  --seed N                           Deterministic integer seed (default: ${DEFAULT_SEED})
  --self-test                        Run only reference/judge negative self-tests
  --help                             Show this help
`;

async function main() {
  let parsed;
  try {
    parsed = parseCli(process.argv.slice(2));
  } catch (error) {
    const result = invalidOptions(error.message);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = 1;
    return;
  }
  if (parsed.help) {
    process.stderr.write(HELP);
    return;
  }
  if (parsed.selfTest) {
    try {
      const selfTests = runSelfTests();
      const result = {
        ok: true,
        checks: selfTests.cases.length,
        failures: [],
        selfTests,
      };
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      const result = {
        ok: false,
        checks: 0,
        failures: [{
          kind: 'self_test_failure',
          message: String(error?.stack || error?.message || error).slice(0, 8000),
        }],
      };
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = 1;
    }
    return;
  }
  const result = await run(parsed.options);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main().catch(error => {
    const result = {
      ok: false,
      checks: 0,
      failures: [{
        kind: 'uncaught_error',
        message: String(error?.stack || error?.message || error).slice(0, 8000),
      }],
    };
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = 1;
  });
}
