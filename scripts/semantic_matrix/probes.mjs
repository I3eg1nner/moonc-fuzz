import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { runProcess, toolchainEnv } from './proc.mjs';
import {
  MODES as TRIAGE_1416_MODES,
  TARGETS as TRIAGE_1416_TARGETS,
  classifyControl as classify1416Control,
  classifyMain as classify1416Main,
} from '../../regressions/semantic_probes/triage/1416/check.mjs';

export const PROBE_IDS = ['1364', '1368', '1413', '1416'];

export const PROBES = [
  {
    id: '1364',
    title: 'invalid UTF-8 in .mbt.md reaches Basic_utf8_decode.MalFormed ICE',
    fixture: 'oracle_cases/crash_ice/1364',
    command: ['moonc', 'syncheck', 'doc.mbt.md'],
    needsCore: false,
    bugExitCode: 199,
    bugMarker: 'Basic_utf8_decode.MalFormed',
  },
  {
    id: '1368',
    title: 'native link rejects exported closure type with internal name ICE',
    fixture: 'oracle_cases/crash_ice/1368',
    command: ['moon', 'build', '--target', 'native'],
    needsCore: true,
    bugExitCode: 255,
    bugMarker: 'reject_export_type_containing_unsupported_callback',
  },
  {
    id: '1413',
    title: 'Float literal direct rounding differs from UInt64 explicit conversion (spec unclear)',
    fixture: 'regressions/float_literal_rounding',
    command: ['moon', 'run', '.', '--target', 'wasm-gc'],
    needsCore: true,
    mismatchOutput: ['1509949440', '1509949441', 'false'],
  },
  {
    id: '1416',
    title: '#1416 triage probe: 8 configurations for main and control (expected output 2)',
    fixture: 'regressions/semantic_probes/triage/1416',
    command: ['moon', 'run', '.', '--target', '<target>', '[--release]'],
    needsCore: true,
    expectedOutput: '2',
    configurations: TRIAGE_1416_TARGETS.length * TRIAGE_1416_MODES.length,
  },
];

export function getProbe(id) {
  const probe = PROBES.find(item => item.id === String(id));
  if (!probe) throw new Error(`unknown probe: ${id} (available: ${PROBE_IDS.join(',')})`);
  return probe;
}

function copyFixtureSource(source, destination) {
  cpSync(source, destination, {
    recursive: true,
    filter: src => {
      const name = basename(src);
      if (name === '_build' || name === '.mooncakes' || name === '.moon-lock' || name === '.moon_db') {
        return false;
      }
      return true;
    },
  });
}

function outputTail(result) {
  const text = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
  if (!text) return '';
  return text.length > 600 ? text.slice(-600) : text;
}

function resultBase(probe, role, commandLine, startedAt) {
  return {
    probe: probe.id,
    role,
    command: commandLine,
    startedAt,
  };
}

function classifyNonZeroInfra(result) {
  const combined = `${result.stdout}\n${result.stderr}`;
  if (result.timedOut) return 'timeout';
  if (result.error) return 'spawn-error';
  if (/Cannot load the standard-library module manifest|Cannot inject the standard library/i.test(combined)) {
    return 'missing-core-manifest';
  }
  if (/command not found|No such file or directory/i.test(combined)) {
    return 'toolchain-binary-missing';
  }
  return null;
}

export function classifyProbeResult(probe, result) {
  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  const infra = classifyNonZeroInfra(result);
  if (infra) {
    const status = 'inconclusive';
    const reason = infra;
    return { status, rawStatus: status, reason };
  }

  if (probe.id === '1364') {
    if (combined.includes(probe.bugMarker)) {
      return { status: 'unfixed', rawStatus: 'unfixed', reason: 'known-ice-signature', matched: probe.bugMarker };
    }
    if (result.exitCode === 199) {
      return { status: 'changed', rawStatus: 'changed', reason: 'exit-199-without-known-signature' };
    }
    if (/Oops, the compiler has encountered an unexpected situation|This is a bug in the compiler/i.test(combined)) {
      return { status: 'changed', rawStatus: 'changed', reason: 'different-ice' };
    }
    if (result.exitCode === 0) {
      return { status: 'fixed', rawStatus: 'fixed', reason: 'no-ice-accepted' };
    }
    if (/\[3001\]|invalid UTF-8 streams/i.test(combined)) {
      return { status: 'fixed', rawStatus: 'fixed', reason: 'normal-invalid-utf8-diagnostic' };
    }
    return { status: 'changed', rawStatus: 'changed', reason: 'ordinary-diagnostic-needs-review' };
  }

  if (probe.id === '1368') {
    if (combined.includes(probe.bugMarker)) {
      return { status: 'unfixed', rawStatus: 'unfixed', reason: 'known-machine-error', matched: probe.bugMarker };
    }
    if (result.exitCode === 0) {
      return { status: 'fixed', rawStatus: 'fixed', reason: 'native-build-succeeded' };
    }
    if (/The type Int32 is undefined|\[4032\]/i.test(combined)) {
      return { status: 'changed', rawStatus: 'changed', reason: 'fixture-incompatible-diagnostic' };
    }
    if (/Oops, the compiler has encountered an unexpected situation|This is a bug in the compiler/i.test(combined)) {
      return { status: 'changed', rawStatus: 'changed', reason: 'different-ice' };
    }
    if (/cannot export|unsupported.*closure|closure.*unsupported/i.test(combined) && /\.mbt:\d+/i.test(combined)) {
      return { status: 'fixed', rawStatus: 'fixed', reason: 'clean-unsupported-diagnostic' };
    }
    return { status: 'changed', rawStatus: 'changed', reason: 'different-diagnostic' };
  }

  if (probe.id === '1413') {
    if (result.exitCode !== 0) {
      if (/Oops, the compiler has encountered an unexpected situation|This is a bug in the compiler/i.test(combined)) {
        return { status: 'changed', rawStatus: 'changed', reason: 'different-ice' };
      }
      return { status: 'changed', rawStatus: 'changed', reason: 'nonzero-run-result' };
    }
    const lines = String(result.stdout ?? '').split(/\r?\n/).filter(line => line.length > 0);
    if (lines.length < 3) {
      return { status: 'inconclusive', rawStatus: 'inconclusive', reason: 'unexpected-output-shape' };
    }
    const [literal, converted, equal] = lines.slice(0, 3).map(line => line.trim());
    if (literal === converted && equal === 'true') {
      return { status: 'fixed', rawStatus: 'fixed', reason: 'literal-and-conversion-equal', output: lines.slice(0, 3) };
    }
    const expected = probe.mismatchOutput;
    if (literal === expected[0] && converted === expected[1] && equal === expected[2]) {
      return {
        status: 'spec_unclear',
        rawStatus: 'spec_unclear',
        reason: 'known-rounding-difference-spec-unclear',
        output: lines.slice(0, 3),
      };
    }
    return { status: 'changed', rawStatus: 'changed', reason: 'rounding-output-changed', output: lines.slice(0, 3) };
  }

  return { status: 'inconclusive', rawStatus: 'inconclusive', reason: 'unclassified' };
}

function excerpt(text, max) {
  const value = String(text ?? '').trim();
  if (value.length <= max) return value;
  return `${value.slice(0, Math.floor(max * 0.4))}\n...[truncated]...\n${value.slice(-Math.floor(max * 0.4))}`;
}

function copy1416Package(sourceDir, workDir) {
  mkdirSync(workDir, { recursive: true });
  for (const file of ['moon.mod', 'moon.pkg', 'main.mbt']) {
    copyFileSync(join(sourceDir, file), join(workDir, file));
  }
}

export function aggregate1416Configurations(configurations, base) {
  const main = configurations.filter(item => item.group === 'main');
  const control = configurations.filter(item => item.group === 'control');
  const counts = {
    mainTotal: main.length,
    mainFixed: main.filter(item => item.rawStatus === 'fixed').length,
    mainUnfixed: main.filter(item => item.rawStatus === 'unfixed').length,
    mainChanged: main.filter(item => item.rawStatus === 'changed').length,
    mainInconclusive: main.filter(item => item.rawStatus === 'inconclusive').length,
    controlTotal: control.length,
    controlPassed: control.filter(item => item.rawStatus === 'pass').length,
    controlFailed: control.filter(item => item.rawStatus !== 'pass').length,
  };
  const controlOk = counts.controlTotal === 8 && counts.controlPassed === 8;
  let status;
  let reason;
  if (counts.mainInconclusive > 0 || control.some(item => item.rawStatus === 'inconclusive')) {
    status = 'inconclusive';
    reason = 'configuration-timeout-or-infra';
  } else if (!controlOk) {
    status = 'inconclusive';
    reason = `control-mismatch: ${counts.controlPassed}/${counts.controlTotal} control configurations output 2`;
  } else if (counts.mainChanged > 0) {
    status = 'changed';
    reason = `main-configuration-unexpected: ${counts.mainChanged}/${counts.mainTotal}`;
  } else if (counts.mainFixed === counts.mainTotal && counts.mainTotal > 0) {
    status = 'fixed';
    reason = 'all-8-configurations-output-2';
  } else if (counts.mainUnfixed === counts.mainTotal && counts.mainTotal > 0) {
    status = 'unfixed';
    reason = 'all-8-configurations-match-known-differences';
  } else if (counts.mainFixed > 0 && counts.mainUnfixed > 0) {
    status = 'partial';
    reason = `partial-fix: ${counts.mainFixed}/${counts.mainTotal} main configurations output 2; ` +
      `${counts.mainUnfixed} known differences remain`;
  } else {
    status = 'changed';
    reason = 'mixed-main-configuration-results';
  }
  return {
    ...base,
    command: 'moon run . --target <wasm,wasm-gc,js,native> [--release] (main+control)',
    status,
    rawStatus: status,
    reason,
    exitCode: null,
    configurations,
    counts,
  };
}

async function run1416Probe({
  probe,
  role,
  toolchain,
  source,
  timeoutMs,
  env,
  base,
}) {
  const workRoot = mkdtempSync(join(tmpdir(), 'semantic-matrix-1416-'));
  const configurations = [];
  try {
    for (const group of ['main', 'control']) {
      const sourceDir = group === 'main' ? source : join(source, 'control');
      if (!['moon.mod', 'moon.pkg', 'main.mbt'].every(file => existsSync(join(sourceDir, file)))) {
        return {
          ...base,
          status: 'inconclusive',
          rawStatus: 'inconclusive',
          reason: 'fixture-incomplete',
          fixture: source,
          exitCode: null,
          configurations: [],
        };
      }
      for (const target of TRIAGE_1416_TARGETS) {
        for (const buildMode of TRIAGE_1416_MODES) {
          const workDir = join(workRoot, group, `${target}-${buildMode}`);
          copy1416Package(sourceDir, workDir);
          const result = await runProcess(join(toolchain.path, 'bin', 'moon'), [
            'run', '.',
            '--target-dir', join(workDir, '_build'),
            '--target', target,
            ...(buildMode === 'release' ? ['--release'] : []),
          ], {
            cwd: workDir,
            env: toolchainEnv(toolchain.path, env),
            timeoutMs,
            maxBytes: 64 * 1024,
          });
          const infra = classifyNonZeroInfra(result);
          let status;
          let rawStatus;
          let reason;
          if (infra) {
            status = 'inconclusive';
            rawStatus = 'inconclusive';
            reason = infra;
          } else {
            const raw = {
              ok: !result.timedOut && !result.error && result.exitCode === 0,
              rc: result.exitCode,
              error: result.error,
              stdout: result.stdout,
              stderr: result.stderr,
            };
            const judged = group === 'main'
              ? classify1416Main(target, buildMode, raw)
              : classify1416Control(target, buildMode, raw);
            if (group === 'main') {
              if (judged.status === 'fixed') {
                status = 'fixed';
                rawStatus = 'fixed';
                reason = 'expected-output-2';
              } else if (judged.status === 'known-difference') {
                status = 'unfixed';
                rawStatus = 'unfixed';
                reason = judged.reason || 'known-difference';
              } else {
                status = 'changed';
                rawStatus = 'changed';
                reason = judged.reason || 'unexpected-main-output';
              }
            } else if (judged.status === 'pass') {
              status = 'pass';
              rawStatus = 'pass';
              reason = judged.reason || 'control-output-2';
            } else {
              status = 'changed';
              rawStatus = 'changed';
              reason = judged.reason || 'unexpected-control-output';
            }
          }
          configurations.push({
            group,
            config: `${target}/${buildMode}`,
            target,
            mode: buildMode,
            status,
            rawStatus,
            reason,
            exitCode: result.exitCode,
            timedOut: result.timedOut,
            stdout: excerpt(result.stdout, 200),
            stderr: excerpt(result.stderr, 300),
          });
        }
      }
    }
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
  return aggregate1416Configurations(configurations, base);
}

export async function runProbe({
  probe,
  role,
  toolchain,
  repoRoot,
  timeoutMs = 120000,
  fixtureOverride = null,
  env = process.env,
}) {
  const startedAt = new Date().toISOString();
  const source = resolve(repoRoot, fixtureOverride ?? probe.fixture);
  const commandLine = probe.command.join(' ');
  const base = resultBase(probe, role, commandLine, startedAt);

  if (!toolchain || !toolchain.available) {
    return {
      ...base,
      status: 'inconclusive',
      rawStatus: 'inconclusive',
      reason: toolchain?.reason ?? 'toolchain-missing',
      exitCode: null,
    };
  }
  if (!existsSync(source)) {
    return {
      ...base,
      status: 'inconclusive',
      rawStatus: 'inconclusive',
      reason: 'fixture-missing',
      fixture: source,
      exitCode: null,
    };
  }
  if (probe.needsCore && !toolchain.coreManifest) {
    return {
      ...base,
      status: 'inconclusive',
      rawStatus: 'inconclusive',
      reason: 'missing-core-manifest',
      fixture: source,
      exitCode: null,
    };
  }

  if (probe.id === '1416') {
    return run1416Probe({
      probe,
      role,
      toolchain,
      source,
      timeoutMs,
      env,
      base: { ...base, fixture: source },
    });
  }

  const workDir = mkdtempSync(join(tmpdir(), `semantic-matrix-${probe.id}-`));
  try {
    const projectDir = join(workDir, 'fixture');
    copyFixtureSource(source, projectDir);
    const [executable, ...args] = probe.command;
    const bin = executable === 'moonc'
      ? join(toolchain.path, 'bin', 'moonc')
      : join(toolchain.path, 'bin', executable);
    const result = await runProcess(bin, args, {
      cwd: projectDir,
      env: toolchainEnv(toolchain.path, env),
      timeoutMs,
      maxBytes: 128 * 1024,
    });
    const classified = classifyProbeResult(probe, result);
    return {
      ...base,
      status: classified.status,
      rawStatus: classified.rawStatus,
      reason: classified.reason,
      matched: classified.matched ?? null,
      output: classified.output ?? null,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      fixture: source,
      outputSnippet: outputTail(result) || null,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function runProbesForRole({
  probes,
  role,
  toolchain,
  repoRoot,
  timeoutMs,
  fixtureOverrides = {},
  env,
}) {
  return Promise.all(probes.map(probe => runProbe({
    probe,
    role,
    toolchain,
    repoRoot,
    timeoutMs,
    fixtureOverride: fixtureOverrides[probe.id] ?? null,
    env,
  })));
}

export function fixtureStatus(repoRoot, fixtureOverride = null) {
  const probe = getProbe('1416');
  const source = resolve(repoRoot, fixtureOverride ?? probe.fixture);
  if (!existsSync(source)) return { path: source, exists: false };
  const main = join(source, 'main.mbt');
  return {
    path: source,
    exists: true,
    mainMbt: existsSync(main),
    mainMbtText: existsSync(main) ? readFileSync(main, 'utf8').slice(0, 200) : null,
  };
}
