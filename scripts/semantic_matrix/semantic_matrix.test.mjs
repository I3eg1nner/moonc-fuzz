import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  appendHistory,
  computeTrend,
  loadHistory,
} from './history.mjs';
import { main, runMatrix } from './index.mjs';
import { classifyProbeResult, getProbe } from './probes.mjs';
import { defaultToolchainPaths, ROLE_ENV } from './toolchains.mjs';
import { rotateSeed } from './seeds.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = fileURLToPath(new URL('./index.mjs', import.meta.url));

function makeTemp(t, prefix = 'semantic-matrix-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeScriptSource(mode) {
  return `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const mode = fs.readFileSync(path.join(root, 'mode'), 'utf8').trim();
const bin = path.basename(process.argv[1]);
const args = process.argv.slice(2);
let target = 'wasm-gc';
let release = false;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--target' && args[i + 1]) target = args[i + 1];
  if (args[i] === '--release') release = true;
}
if (args[0] === 'version') {
  console.log('moon 0.1.20990101 (test ${mode} 2026-12-22) ${mode}/bin/moon');
  console.log('moonc v9.9.9+${mode} (2026-12-22) ${mode}/bin/moonc');
  console.log('moonrun 0.1.20990101 (test ${mode} 2026-12-22) ${mode}/bin/moonrun');
  process.exit(0);
}
if (bin === 'moonc') {
  if (mode === 'unfixed' || mode === 'regression') {
    process.stderr.write('Error: Moonc.Basic_utf8_decode.MalFormed\\n');
    process.exit(199);
  }
  if (mode === 'fixed') process.exit(0);
  if (mode === 'changed') {
    process.stderr.write('Error: different diagnostic without known marker\\n');
    process.exit(199);
  }
  if (mode === 'timeout') {
    setTimeout(() => process.exit(0), 5000);
  } else {
    process.exit(3);
  }
} else if (bin === 'moon') {
  if (args[0] === 'build') {
    if (mode === 'unfixed' || mode === 'regression') {
      process.stderr.write('Error: reject_export_type_containing_unsupported_callback\\n');
      process.exit(255);
    }
    if (mode === 'fixed') process.exit(0);
    if (mode === 'changed') {
      process.stderr.write('[4032] The type Int32 is undefined.\\n');
      process.exit(255);
    }
  } else if (args[0] === 'run') {
    const main = fs.readFileSync(path.join(process.cwd(), 'main.mbt'), 'utf8');
    if (main.includes('@float.Float')) {
      if (mode === 'unfixed' || mode === 'regression' || mode === 'partial') {
        console.log('1509949440\\n1509949441\\nfalse');
        process.exit(0);
      }
      if (mode === 'fixed') {
        console.log('1\\n1\\ntrue');
        process.exit(0);
      }
      if (mode === 'changed') {
        process.stderr.write('[4024] The type/trait @float.Float is not found.\\n');
        process.exit(1);
      }
      process.exit(3);
    } else if (main.includes('CONTROL')) {
      if (mode === 'control-failed') {
        console.log('0');
      } else {
        console.log('2');
      }
      process.exit(0);
    } else if (mode === 'unfixed' || mode === 'regression') {
      if (target === 'js' && release) {
        process.stderr.write('Oops, the compiler has encountered an unexpected situation.\\nThis is a bug in the compiler.\\nError: Not_found\\nmoonc link-core\\n');
        process.exit(1);
      }
      console.log(target === 'js' ? 'false' : '0');
      process.exit(0);
    } else if (mode === 'partial') {
      if (target === 'js' && release) {
        process.stderr.write('Oops, the compiler has encountered an unexpected situation.\\nThis is a bug in the compiler.\\nError: Not_found\\nmoonc link-core\\n');
        process.exit(1);
      }
      console.log('2');
      process.exit(0);
    } else if (mode === 'fixed') {
      console.log('2');
      process.exit(0);
    } else if (mode === 'changed') {
      console.log('unexpected');
      process.exit(0);
    }
  }
}
if (mode === 'timeout') {
  setTimeout(() => process.exit(0), 5000);
} else {
  process.exit(3);
}
`;
}

function makeFakeToolchain(t, root, mode, { core = true } = {}) {
  const path = join(root, `toolchain-${mode}-${core ? 'core' : 'nocore'}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(join(path, 'bin'), { recursive: true });
  const script = join(path, 'bin', 'moon');
  writeFileSync(script, fakeScriptSource(mode), 'utf8');
  chmodSync(script, 0o755);
  writeFileSync(join(path, 'bin', 'moonc'), fakeScriptSource(mode), 'utf8');
  chmodSync(join(path, 'bin', 'moonc'), 0o755);
  writeFileSync(join(path, 'mode'), mode, 'utf8');
  if (core) {
    mkdirSync(join(path, 'lib', 'core'), { recursive: true });
    writeFileSync(join(path, 'lib', 'core', 'moon.mod'), 'name = "moonbitlang/core"\n', 'utf8');
  }
  return path;
}

function make1416Fixture(t, root) {
  const dir = join(root, 'fixture-1416');
  mkdirSync(join(dir, 'control'), { recursive: true });
  for (const [targetDir, marker] of [[dir, '1416'], [join(dir, 'control'), 'CONTROL']]) {
    writeFileSync(join(targetDir, 'moon.mod'), 'name = "triage/1416"\nversion = "0.1.0"\n', 'utf8');
    writeFileSync(join(targetDir, 'moon.pkg'), 'pkgtype(kind: "executable")\n', 'utf8');
    writeFileSync(join(targetDir, 'main.mbt'), `fn main { println("${marker}") }\n`, 'utf8');
  }
  return dir;
}

async function runFakeMatrix(t, mode, overrides = {}) {
  const root = makeTemp(t);
  const toolchain = makeFakeToolchain(t, root, mode, overrides.toolchainOptions);
  const fixture1416 = make1416Fixture(t, root);
  const out = join(root, 'out');
  const history = join(root, 'history.jsonl');
  if (overrides.seedHistory) appendHistory(history, overrides.seedHistory);
  const result = await runMatrix({
    roles: overrides.roles ?? 'stable',
    probes: overrides.probes ?? '1364,1368,1413,1416',
    toolchain: {
      stable: overrides.toolchainPath ?? toolchain,
      historical: join(root, 'missing-historical'),
    },
    fixture: {
      1416: overrides.fixture1416 ?? fixture1416,
    },
    out,
    history: overrides.noHistory ? null : history,
    noHistory: overrides.noHistory === true,
    timeoutMs: overrides.timeoutMs ?? 5000,
    runId: overrides.runId,
  }, {
    root: REPO_ROOT,
    cwd: root,
    stderr: { write() {} },
    now: () => new Date('2026-12-22T00:00:00.000Z'),
  });
  return { root, toolchain, fixture1416, out, history, result };
}

function resultFor(report, probe, role = 'stable') {
  return report.results.find(item => item.probe === probe && item.role === role);
}

test('positive: unfixed baseline probes and missing #1416 fixture wiring', async t => {
  const { history, result } = await runFakeMatrix(t, 'unfixed');
  assert.equal(result.exitCode, 0);
  assert.equal(result.report.summary.ok, true);
  assert.deepEqual(result.report.summary.statusCounts, { unfixed: 3, spec_unclear: 1 });
  for (const probe of ['1364', '1368', '1413', '1416']) {
    const item = resultFor(result.report, probe);
    if (probe === '1413') {
      assert.equal(item.status, 'spec_unclear', probe);
      assert.equal(item.rawStatus, 'spec_unclear');
    } else {
      assert.equal(item.status, 'unfixed', probe);
      assert.equal(item.rawStatus, 'unfixed');
    }
  }
  const item1416 = resultFor(result.report, '1416');
  assert.equal(item1416.configurations.length, 16);
  assert.equal(item1416.counts.mainTotal, 8);
  assert.equal(item1416.counts.mainUnfixed, 8);
  assert.equal(item1416.counts.controlTotal, 8);
  assert.equal(item1416.counts.controlPassed, 8);
  assert.equal(item1416.reason, 'all-8-configurations-match-known-differences');
  assert.equal(resultFor(result.report, '1364').exitCode, 199);
  assert.ok(existsSync(join(result.runDir, 'report.json')));
  assert.ok(existsSync(join(result.runDir, 'trend.json')));
  assert.ok(existsSync(join(result.runDir, 'trend.md')));
  assert.ok(existsSync(history));
  assert.equal(loadHistory(history).length, 19);
});

test('positive: fixed baseline all probes become fixed', async t => {
  const { result } = await runFakeMatrix(t, 'fixed');
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.report.summary.statusCounts, { fixed: 4 });
  assert.equal(result.report.summary.ok, true);
});

test('changed: different diagnostics/outputs are distinguished from unfixed', async t => {
  const { result } = await runFakeMatrix(t, 'changed');
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.report.summary.statusCounts, { changed: 4 });
  assert.match(resultFor(result.report, '1368').reason, /fixture-incompatible/);
  assert.equal(resultFor(result.report, '1413').status, 'changed');
});

test('partial: #1416 with 7/8 fixed and js/release ICE is partial, not fully fixed', async t => {
  const { result } = await runFakeMatrix(t, 'partial', { probes: '1416' });
  assert.equal(result.exitCode, 0);
  assert.equal(result.report.summary.ok, true);
  const item = resultFor(result.report, '1416');
  assert.equal(item.status, 'partial');
  assert.equal(item.rawStatus, 'partial');
  assert.equal(item.counts.mainFixed, 7);
  assert.equal(item.counts.mainUnfixed, 1);
  assert.equal(item.counts.controlPassed, 8);
  assert.match(item.reason, /partial-fix: 7\/8/);
  const jsRelease = item.configurations.find(
    entry => entry.group === 'main' && entry.config === 'js/release',
  );
  assert.equal(jsRelease.status, 'unfixed');
  assert.match(jsRelease.reason, /Not_found|known js\/release/);
  const wasmDebug = item.configurations.find(
    entry => entry.group === 'main' && entry.config === 'wasm/debug',
  );
  assert.equal(wasmDebug.status, 'fixed');
  const control = item.configurations.filter(entry => entry.group === 'control');
  assert.equal(control.length, 8);
  assert.ok(control.every(entry => entry.status === 'pass'));
});

test('negative: #1416 control failure makes aggregate inconclusive', async t => {
  const { result } = await runFakeMatrix(t, 'control-failed', { probes: '1416' });
  assert.equal(result.exitCode, 3);
  const item = resultFor(result.report, '1416');
  assert.equal(item.status, 'inconclusive');
  assert.match(item.reason, /control-mismatch/);
  assert.equal(item.counts.controlFailed, 8);
});

test('regression: #1416 tracks fixed -> unfixed per configuration', async t => {
  const prior = [{
    kind: 'matrix-observation',
    recordedAt: '2026-12-21T00:00:00.000Z',
    runId: 'prior',
    probe: '1416',
    role: 'stable',
    group: 'main',
    config: 'js/release',
    status: 'fixed',
    rawStatus: 'fixed',
    reason: 'prior fixed',
    toolchain: { moonc: 'v9' },
  }];
  const { result } = await runFakeMatrix(t, 'partial', {
    probes: '1416',
    seedHistory: prior,
  });
  assert.equal(result.exitCode, 1);
  const item = resultFor(result.report, '1416');
  assert.equal(item.status, 'regression');
  const jsRelease = item.configurations.find(
    entry => entry.group === 'main' && entry.config === 'js/release',
  );
  assert.equal(jsRelease.status, 'regression');
  assert.equal(jsRelease.previousStatus, 'fixed');
  assert.equal(result.report.summary.regressionCount, 1);
  assert.equal(result.report.summary.regressions[0].config, 'js/release');
  assert.ok(result.trend.matrix.regressions.some(
    entry => entry.probe === '1416' && entry.config === 'js/release',
  ));
});

test('#1364 requires the ICE signature and is cautious about ordinary diagnostics', () => {
  const probe = getProbe('1364');
  const ordinary199 = classifyProbeResult(probe, {
    exitCode: 199,
    stdout: '',
    stderr: 'Error: ordinary parse failure',
    timedOut: false,
    error: null,
  });
  assert.equal(ordinary199.status, 'changed');
  assert.equal(ordinary199.reason, 'exit-199-without-known-signature');
  const ordinaryError = classifyProbeResult(probe, {
    exitCode: 1,
    stdout: '',
    stderr: 'Error: some other diagnostic',
    timedOut: false,
    error: null,
  });
  assert.equal(ordinaryError.status, 'changed');
  assert.equal(ordinaryError.reason, 'ordinary-diagnostic-needs-review');
  const normalUtf8 = classifyProbeResult(probe, {
    exitCode: 1,
    stdout: '',
    stderr: '[3001] invalid UTF-8 streams',
    timedOut: false,
    error: null,
  });
  assert.equal(normalUtf8.status, 'fixed');
  assert.equal(normalUtf8.reason, 'normal-invalid-utf8-diagnostic');
  const signature = classifyProbeResult(probe, {
    exitCode: 0,
    stdout: '',
    stderr: 'Error: Moonc.Basic_utf8_decode.MalFormed',
    timedOut: false,
    error: null,
  });
  assert.equal(signature.status, 'unfixed');
  assert.equal(signature.reason, 'known-ice-signature');
});

test('negative: missing toolchain is inconclusive and cannot pass', async t => {
  const { result } = await runFakeMatrix(t, 'unfixed', {
    toolchainPath: '/nonexistent/toolchain/path',
  });
  assert.equal(result.exitCode, 3);
  assert.equal(result.report.summary.ok, false);
  assert.deepEqual(result.report.summary.missingRoles, ['stable']);
  assert.equal(result.report.summary.statusCounts.inconclusive, 4);
  assert.equal(resultFor(result.report, '1364').reason, 'toolchain-path-missing');
});

test('negative: missing core manifest blocks build/run probes but not moonc syncheck', async t => {
  const { result } = await runFakeMatrix(t, 'unfixed', {
    toolchainOptions: { core: false },
  });
  assert.equal(result.exitCode, 3);
  assert.equal(result.report.summary.ok, false);
  assert.equal(resultFor(result.report, '1364').status, 'unfixed');
  for (const probe of ['1368', '1413', '1416']) {
    assert.equal(resultFor(result.report, probe).status, 'inconclusive');
    assert.equal(resultFor(result.report, probe).reason, 'missing-core-manifest');
  }
  assert.equal(result.report.toolchains.stable.coreManifest, false);
});

test('negative: missing #1416 fixture is marked inconclusive, not passed', async t => {
  const { result } = await runFakeMatrix(t, 'unfixed', {
    fixture1416: '/nonexistent/regressions/semantic_probes/triage/1416',
  });
  assert.equal(result.exitCode, 3);
  assert.equal(result.report.summary.ok, false);
  const item = resultFor(result.report, '1416');
  assert.equal(item.status, 'inconclusive');
  assert.equal(item.reason, 'fixture-missing');
  assert.equal(result.report.summary.missingFixtures[0].probe, '1416');
});

test('regression: history fixed -> unfixed marks regression and exits 1', async t => {
  const prior = [{
    kind: 'matrix-observation',
    recordedAt: '2026-12-21T00:00:00.000Z',
    runId: 'prior',
    probe: '1364',
    role: 'stable',
    status: 'fixed',
    rawStatus: 'fixed',
    reason: 'prior fixed',
    toolchain: { moonc: 'v9' },
  }];
  const { result } = await runFakeMatrix(t, 'unfixed', { seedHistory: prior });
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.summary.ok, false);
  const item = resultFor(result.report, '1364');
  assert.equal(item.status, 'regression');
  assert.equal(item.rawStatus, 'unfixed');
  assert.equal(item.previousStatus, 'fixed');
  assert.equal(result.report.summary.regressionCount, 1);
  assert.ok(result.trend.matrix.regressions.some(entry => entry.probe === '1364'));
});

test('toolchain defaults use private standard dirs, env overrides, and no hardcoded temp paths', () => {
  const env = {
    HOME: '/home/tester',
    SEMANTIC_MATRIX_LATEST_HOME: '/opt/moon/latest',
    SEMANTIC_MATRIX_NIGHTLY_HOME: '/opt/moon/nightly',
  };
  const paths = defaultToolchainPaths(env);
  assert.equal(paths.historical, '/home/tester/.moon-historical');
  assert.equal(paths.stable, '/home/tester/.moon');
  assert.equal(paths.latest, '/opt/moon/latest');
  assert.equal(paths.nightly, '/opt/moon/nightly');
  for (const value of Object.values(paths)) {
    assert.doesNotMatch(value, /\/tmp\/opencode|moon-backups|0\.10\.20-2026/);
  }
  assert.equal(ROLE_ENV.stable, 'SEMANTIC_MATRIX_STABLE_HOME');
});

test('CLI run honors env override and --toolchain override and reports real versions', t => {
  const root = makeTemp(t);
  const toolchain = makeFakeToolchain(t, root, 'unfixed');
  const baseEnv = { ...process.env };
  for (const name of Object.values(ROLE_ENV)) delete baseEnv[name];

  const envOut = join(root, 'env-out');
  const envRun = spawnSync(process.execPath, [
    CLI, 'run', '--roles', 'stable', '--probes', '1364',
    '--out', envOut, '--no-history', '--run-id', 'env-run',
  ], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    env: { ...baseEnv, SEMANTIC_MATRIX_STABLE_HOME: toolchain },
  });
  assert.equal(envRun.status, 0, envRun.stderr);
  const envReport = JSON.parse(envRun.stdout);
  assert.equal(envReport.toolchains.stable.source, 'env');
  assert.equal(envReport.toolchains.stable.available, true);
  assert.match(envReport.toolchains.stable.versions.moonc, /v9\.9\.9\+unfixed/);
  assert.equal(envReport.summary.byProbe['1364'].stable.status, 'unfixed');

  const cliOut = join(root, 'cli-out');
  const cliRun = spawnSync(process.execPath, [
    CLI, 'run', '--roles', 'stable', '--probes', '1364',
    '--toolchain', `stable=${toolchain}`,
    '--out', cliOut, '--no-history', '--run-id', 'cli-run',
  ], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    env: baseEnv,
  });
  assert.equal(cliRun.status, 0, cliRun.stderr);
  const cliReport = JSON.parse(cliRun.stdout);
  assert.equal(cliReport.toolchains.stable.source, 'cli');
  assert.equal(cliReport.toolchains.stable.available, true);
  assert.equal(cliReport.summary.byProbe['1364'].stable.status, 'unfixed');

  const home = join(root, 'missing-home');
  mkdirSync(home, { recursive: true });
  const missingOut = join(root, 'missing-out');
  const missingRun = spawnSync(process.execPath, [
    CLI, 'run', '--roles', 'historical', '--probes', '1364',
    '--out', missingOut, '--no-history', '--run-id', 'missing-run',
  ], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    env: { ...baseEnv, HOME: home },
  });
  assert.equal(missingRun.status, 3);
  const missingReport = JSON.parse(missingRun.stdout);
  assert.equal(missingReport.summary.ok, false);
  assert.deepEqual(missingReport.summary.missingRoles, ['historical']);
  assert.equal(missingReport.toolchains.historical.source, 'default');
  assert.equal(missingReport.results[0].status, 'inconclusive');
  assert.equal(missingReport.results[0].reason, 'toolchain-path-missing');
});

test('negative: timeout is inconclusive', async t => {
  const { result } = await runFakeMatrix(t, 'timeout', {
    probes: '1364',
    timeoutMs: 800,
  });
  assert.equal(result.exitCode, 3);
  const item = resultFor(result.report, '1364');
  assert.equal(item.status, 'inconclusive');
  assert.equal(item.reason, 'timeout');
  assert.equal(item.timedOut, true);
});

test('seed rotation is deterministic, rotates by date/attempt, and replay is explicit', () => {
  const first = rotateSeed({ date: '2026-12-22', attempt: 0 });
  const same = rotateSeed({ date: '2026-12-22', attempt: 0 });
  const nextDay = rotateSeed({ date: '2026-12-23', attempt: 0 });
  const nextAttempt = rotateSeed({ date: '2026-12-22', attempt: 1 });
  assert.equal(first.seed, same.seed);
  assert.notEqual(first.seed, nextDay.seed);
  assert.notEqual(first.seed, nextAttempt.seed);
  assert.ok(first.seed >= 0 && first.seed <= 0xffffffff);
  const replay = rotateSeed({ date: '2026-12-22', explicit: String(first.seed) });
  assert.equal(replay.seed, first.seed);
  assert.equal(replay.source, 'explicit');
  assert.throws(() => rotateSeed({ explicit: '4294967296' }), /uint32/);
  assert.throws(() => rotateSeed({ date: '2026/12/22' }), /YYYY-MM-DD/);
});

test('history trend aggregates campaign deltas and rejects malformed lines', t => {
  const root = makeTemp(t);
  const history = join(root, 'history.jsonl');
  appendHistory(history, [
    {
      kind: 'campaign',
      recordedAt: '2026-12-21T00:00:00Z',
      runId: 'r1',
      seed: 1,
      toolchain: 'moon old',
      ok: false,
      checks: 10,
      failures: 2,
      suites: ['numeric'],
    },
    {
      kind: 'campaign',
      recordedAt: '2026-12-22T00:00:00Z',
      runId: 'r2',
      seed: 2,
      toolchain: 'moon new',
      ok: true,
      checks: 15,
      failures: 0,
      suites: ['numeric', 'typed', 'stdlib', 'coverage'],
    },
  ]);
  const trend = computeTrend(loadHistory(history), '2026-12-22T01:00:00Z');
  assert.equal(trend.campaigns.count, 2);
  assert.equal(trend.campaigns.latest.runId, 'r2');
  assert.deepEqual(trend.campaigns.delta, { checks: 5, failures: -2, okChanged: true });
  const malformed = join(root, 'bad.jsonl');
  writeFileSync(malformed, '{not json}\n', 'utf8');
  assert.throws(() => loadHistory(malformed), /invalid history line 1/);
});

test('CLI help, config errors, and exit codes are stable', t => {
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /semantic_matrix\/index\.mjs/);
  assert.match(help.stdout, /inconclusive/);
  assert.match(help.stdout, /spec_unclear/);
  const badRole = spawnSync(process.execPath, [CLI, 'run', '--roles', 'bogus'], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
  });
  assert.equal(badRole.status, 2);
  assert.match(badRole.stderr, /unknown role/);
  const root = makeTemp(t);
  const seedFile = join(root, 'seed.json');
  const seed = spawnSync(process.execPath, [
    CLI, 'seed', '--date', '2026-12-22', '--out', seedFile,
  ], { encoding: 'utf8', cwd: REPO_ROOT });
  assert.equal(seed.status, 0);
  const document = JSON.parse(readFileSync(seedFile, 'utf8'));
  assert.equal(document.source, 'rotated');
  assert.ok(Number.isInteger(document.seed));
});
