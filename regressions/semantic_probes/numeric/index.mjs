#!/usr/bin/env node
// MoonBit Float/Double numeric correctness regression.
// Usage:
//   node index.mjs [--targets wasm,wasm-gc,js,native] [--modes debug,release]
//                  [--seed N] [--offline] [--quiet]
// or import { run } and await run({ targets, modes, seed, offline }).

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildCases } from './cases.mjs';
import { getSoftFloatReference } from './softfloat.mjs';
import { computeReferences } from './references.mjs';
import { judgeRun, summarizeRuns } from './judge.mjs';
import { runSelfTests } from './self_test.mjs';

export const DEFAULT_TARGETS = Object.freeze(['wasm', 'wasm-gc', 'js', 'native']);
export const DEFAULT_MODES = Object.freeze(['debug', 'release']);
export const DEFAULT_SEED = 20261218;

const HERE = fileURLToPath(new URL('./', import.meta.url));
const VALID_TARGETS = new Set(DEFAULT_TARGETS);
const VALID_MODES = new Set(DEFAULT_MODES);

function moonEnv() {
  const env = { ...process.env };
  if (env.MOON_HOME) {
    env.PATH = join(env.MOON_HOME, 'bin') + delimiter + (env.PATH || '');
  }
  return env;
}

function moonVersion(env) {
  try {
    return execFileSync('moon', ['version', '--all'], {
      env,
      encoding: 'utf8',
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    return `unavailable: ${error.message}`;
  }
}

function normalizeTargets(value) {
  const targets = value === undefined ? [...DEFAULT_TARGETS] : value;
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new TypeError('options.targets must be a non-empty string array');
  }
  for (const target of targets) {
    if (typeof target !== 'string' || !VALID_TARGETS.has(target)) {
      throw new TypeError(
        `unsupported target ${JSON.stringify(target)}; expected one of ${[...VALID_TARGETS].join(', ')}`,
      );
    }
  }
  return [...new Set(targets)];
}

function normalizeModes(value) {
  const modes = value === undefined ? [...DEFAULT_MODES] : value;
  if (!Array.isArray(modes) || modes.length === 0) {
    throw new TypeError('options.modes must be a non-empty string array');
  }
  for (const mode of modes) {
    if (typeof mode !== 'string' || !VALID_MODES.has(mode)) {
      throw new TypeError(
        `unsupported mode ${JSON.stringify(mode)}; expected one of ${[...VALID_MODES].join(', ')}`,
      );
    }
  }
  return [...new Set(modes)];
}

function writeProject(tempRoot, moonSource) {
  const projDir = join(tempRoot, 'project');
  const probeDir = join(projDir, 'probe');
  mkdirSync(probeDir, { recursive: true });
  copyFileSync(join(HERE, 'moon.mod'), join(projDir, 'moon.mod'));
  copyFileSync(join(HERE, 'probe', 'moon.pkg'), join(probeDir, 'moon.pkg'));
  copyFileSync(join(HERE, 'probe', 'main.mbt'), join(probeDir, 'main.mbt'));
  writeFileSync(join(probeDir, 'cases.mbt'), moonSource);
  mkdirSync(join(tempRoot, 'build'), { recursive: true });
  return projDir;
}

function runMoonProbe({ env, projDir, buildDir, target, mode }) {
  const args = [
    'run',
    'probe',
    '--target-dir',
    buildDir,
    '--target',
    target,
  ];
  if (mode === 'release') args.push('--release');
  try {
    const output = execFileSync('moon', args, {
      cwd: projDir,
      env,
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { output };
  } catch (error) {
    const stdout = typeof error.stdout === 'string' ? error.stdout : '';
    const stderr = typeof error.stderr === 'string' ? error.stderr : '';
    return {
      error: `${error.message}${stderr ? `\n${stderr.slice(0, 4000)}` : ''}`,
      partialOutput: stdout,
    };
  }
}

export async function run(options = {}) {
  const started = Date.now();
  let tempRoot = null;
  let selfTest = null;
  try {
    const targets = normalizeTargets(options.targets);
    const modes = normalizeModes(options.modes);
    const seed = options.seed === undefined ? DEFAULT_SEED : options.seed;
    if (typeof seed !== 'number' || !Number.isFinite(seed)) {
      throw new TypeError('options.seed must be a finite number');
    }
    const quiet = Boolean(options.quiet);
    const log = (...args) => {
      if (!quiet) console.error(...args);
    };
    log('numeric probe: running judge self-tests');
    selfTest = runSelfTests();
    if (!selfTest.ok) {
      const report = {
        ok: false,
        checks: 0,
        failures: [
          {
            id: 'self-test',
            category: 'harness_self_test',
            classification: 'harness_error',
            detail: selfTest,
          },
        ],
        ambiguities: [],
        selfTest,
        seed,
        targets,
        modes,
        durationMs: Date.now() - started,
      };
      return report;
    }

    tempRoot = mkdtempSync(join(tmpdir(), 'mbt-semantic-numeric-'));
    const env = moonEnv();
    const toolchain = moonVersion(env);
    const { checks, moonSource } = buildCases(seed);
    const projDir = writeProject(tempRoot, moonSource);

    log('numeric probe: preparing independent references');
    const softfloat = await getSoftFloatReference({
      cacheDir: options.softfloatCache,
      offline: Boolean(options.offline),
    });
    const { checks: enrichedChecks, references } = computeReferences(checks, {
      softfloat,
      tempDir: tempRoot,
    });
    if (references.mpfr && references.mpfr.binary) {
      delete references.mpfr.binary;
    }
    const probes = enrichedChecks;
    const groupCounts = {};
    for (const check of probes) {
      groupCounts[check.group] = (groupCounts[check.group] || 0) + 1;
    }
    const fusedWitnesses = probes.filter(
      check => check.fusedDiffers === true,
    ).length;
    const remainderWitnesses = probes.filter(check => {
      if (check.semantics !== 'fmod-truncated-quotient') return false;
      if (check.expectedKind === 'nan' || check.ieeeRemainderKind === 'nan') {
        return check.expectedKind !== check.ieeeRemainderKind;
      }
      return check.expectedBits !== check.ieeeRemainderBits;
    }).length;
    const coverage = {
      checksByGroup: groupCounts,
      fusedSeparateVsFmaWitnesses: fusedWitnesses,
      fmodVsIeeeRemainderWitnesses: remainderWitnesses,
      nanExpectedChecks: probes.filter(c => c.expectedKind === 'nan').length,
      toleranceChecks: probes.filter(c => c.expectedKind === 'tolerance').length,
      contractPolicy: {
        hardErrors: [
          'wrong numeric bit pattern for finite/infinity/signed zero',
          'wrong integer conversion result',
          'wrong NaN classification',
          'remainder semantics differs from documented fmod-style Mod',
          'complex-math result exceeds documented ULP tolerance',
        ],
        contractAmbiguities: [
          'NaN sign/payload differences are accepted (IEEE permits)',
          'multiply-add contraction is recorded separately, not a hard failure, when it matches fused FMA and docs do not specify contraction',
          'non-correctly-rounded libm last bits are compared with tolerance',
        ],
      },
    };
    log(
      `numeric probe: ${probes.length} checks/config; SoftFloat ${
        references.softfloat.available ? 'available' : `fallback (${references.softfloat.reason})`
      }; math ${references.mpfr.providerUsed}`,
    );

    const runs = [];
    for (const target of targets) {
      for (const mode of modes) {
        const output = runMoonProbe({
          env,
          projDir,
          buildDir: join(tempRoot, 'build'),
          target,
          mode,
        });
        if (output.error) {
          runs.push({ target, mode, error: output.error });
          log(target, mode, 'ERROR', output.error.split('\n')[0]);
          continue;
        }
        const result = judgeRun(output.output, probes);
        runs.push({ target, mode, result });
        const c = result.counts;
        log(
          target,
          mode,
          result.ok ? 'PASS' : 'FAIL',
          `expected=${c.expected}`,
          `passed=${c.passed}`,
          `failures=${c.failures}`,
          `ambiguities=${c.ambiguities}`,
          `missing=${c.missing}`,
          `malformed=${c.malformed}`,
        );
      }
    }

    const summary = summarizeRuns(runs, probes);
    const report = {
      ...summary,
      ok: summary.ok && selfTest.ok,
      toolchain,
      seed,
      targets,
      modes,
      selfTest,
      references,
      coverage,
      uniqueChecks: probes.length,
      runs,
      durationMs: Date.now() - started,
      cleanup: 'temporary MoonBit build directory removed after run',
    };
    return report;
  } catch (error) {
    return {
      ok: false,
      checks: 0,
      failures: [
        {
          id: 'harness',
          category: 'harness_error',
          classification: 'harness_error',
          detail: error.stack || error.message,
        },
      ],
      ambiguities: [],
      selfTest,
      seed: options.seed ?? DEFAULT_SEED,
      targets: options.targets ?? [...DEFAULT_TARGETS],
      modes: options.modes ?? [...DEFAULT_MODES],
      durationMs: Date.now() - started,
    };
  } finally {
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--offline') options.offline = true;
    else if (arg === '--quiet') options.quiet = true;
    else if (arg === '--targets' || arg.startsWith('--targets=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      options.targets = value.split(',').map(x => x.trim()).filter(Boolean);
    } else if (arg === '--modes' || arg.startsWith('--modes=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      options.modes = value.split(',').map(x => x.trim()).filter(Boolean);
    } else if (arg === '--seed' || arg.startsWith('--seed=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      options.seed = Number(value);
    } else if (arg === '--self-test') {
      options.selfTestOnly = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

const isCli = process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  (async () => {
    try {
      const options = parseArgs(process.argv.slice(2));
      if (options.selfTestOnly) {
        const result = runSelfTests();
        console.log(JSON.stringify(result, null, 2));
        if (!result.ok) process.exitCode = 1;
        return;
      }
      const report = await run(options);
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 1;
    } catch (error) {
      console.error(error.stack || error.message);
      process.exitCode = 1;
    }
  })();
}
