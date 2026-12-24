import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deriveTaskSeed } from './index.mjs';
import { getSystemConstants } from './supervisor.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const INDEX = join(REPO_ROOT, 'scripts', 'semantic_workers', 'index.mjs');
const REAL_CAMPAIGN = join(REPO_ROOT, 'scripts', 'semantic_campaign.mjs');

const FAKE_CAMPAIGN = `#!/usr/bin/env node
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const args = process.argv.slice(2);
function values(flag) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag && i + 1 < args.length) out.push(args[i + 1]);
    else if (args[i].startsWith(flag + '=')) out.push(args[i].slice(flag.length + 1));
  }
  return out;
}
const suite = values('--suite').at(-1) ?? 'all';
const seed = values('--seed').at(-1) ?? '0';
const out = values('--out').at(-1);
const runId = values('--run-id').at(-1);
const corpus = values('--corpus').at(-1);
const log = process.env.FAKE_CAMPAIGN_LOG;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function logEvent(event) {
  if (log) appendFileSync(log, JSON.stringify({ ...event, at: Date.now() }) + '\\n');
}
function writeReport(ok, failures = []) {
  const dir = join(out, runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'report.json'), JSON.stringify({
    ok,
    checks: ok ? 2 : 1,
    failures,
    options: { suites: [suite], seed: Number(seed) },
  }));
  console.log(JSON.stringify({ ok }));
}
function finish(code, report = true, failures = []) {
  if (report) writeReport(code === 0, failures);
  logEvent({ event: 'end', pid: process.pid, suite, seed, runId, code });
  process.exit(code);
}
async function main() {
  logEvent({
    event: 'start', pid: process.pid, suite, seed, out, runId, corpus,
    tmpdir: process.env.TMPDIR, args,
    triageEnv: {
      MBTFUZZ_TRIAGE_STORE: process.env.MBTFUZZ_TRIAGE_STORE ?? null,
      SEMANTIC_TRIAGE_STORE: process.env.SEMANTIC_TRIAGE_STORE ?? null,
      TRIAGE_STORE: process.env.TRIAGE_STORE ?? null,
    },
  });
  if (corpus) writeFileSync(join(corpus, 'marker-' + runId + '.json'), JSON.stringify({ suite, seed }));
  console.error('fake campaign suite=' + suite + ' seed=' + seed);
  const mode = process.env.FAKE_MODE || 'pass';
  if (mode === 'exit2') {
    console.error('fake campaign: configuration conflict');
    finish(2, false);
    return;
  }
  if (mode === 'sleep' || mode === 'memory' || mode === 'procs' || mode === 'disk' || mode === 'cpu') {
    if (process.env.FAKE_IGNORE_TERM === '1') process.on('SIGTERM', () => {});
    const pids = [process.pid];
    if (mode === 'sleep' && process.env.FAKE_SPAWN_CHILD === '1') {
      const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: 'ignore' });
      pids.push(child.pid);
    }
    if (mode === 'procs') {
      for (let i = 0; i < 4; i += 1) {
        const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
        pids.push(child.pid);
      }
    }
    if (process.env.FAKE_PID_FILE) writeFileSync(process.env.FAKE_PID_FILE, pids.join('\\n') + '\\n');
    if (mode === 'memory') globalThis.__hold = Buffer.alloc(80 * 1024 * 1024, 1);
    if (mode === 'cpu') {
      let x = 0;
      while (true) x = (x + 1) % 1000003;
    }
    if (mode === 'disk') {
      mkdirSync(join(out, runId), { recursive: true });
      writeFileSync(join(out, runId, 'blob.bin'), Buffer.alloc(2 * 1024 * 1024, 1));
      await sleep(150);
      finish(0);
      return;
    }
    if (process.env.FAKE_IGNORE_TERM === '1') {
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    } else {
      await sleep(5000);
    }
    return;
  }
  const delay = Number(process.env.FAKE_DELAY_MS || '0');
  if (delay > 0) await sleep(delay);
  if (mode === 'fail') {
    finish(1, true, [{ kind: 'semantic_mismatch', detail: 'expected 1 observed 2' }]);
    return;
  }
  if (mode === 'no-report') {
    finish(0, false);
    return;
  }
  finish(0);
}
main();
`;

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'semantic-workers-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = join(root, 'fake_campaign.mjs');
  writeFileSync(fake, FAKE_CAMPAIGN, 'utf8');
  const corpus = join(root, 'corpus');
  mkdirSync(corpus, { recursive: true });
  writeFileSync(join(corpus, 'seed.txt'), 'seed\n', 'utf8');
  const log = join(root, 'calls.jsonl');
  return { root, fake, corpus, log, out: join(root, 'out') };
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.SEMANTIC_CAMPAIGN_SCRIPT;
  delete env.MBTFUZZ_TRIAGE_STORE;
  delete env.SEMANTIC_TRIAGE_STORE;
  delete env.TRIAGE_STORE;
  return { ...env, ...extra };
}

function baseEnv(fixture, extra = {}) {
  return cleanEnv({
    SEMANTIC_CAMPAIGN_SCRIPT: fixture.fake,
    FAKE_CAMPAIGN_LOG: fixture.log,
    ...extra,
  });
}

function runWorker(args, env, options = {}) {
  const result = spawnSync(process.execPath, [INDEX, ...args], {
    cwd: REPO_ROOT,
    env: { ...(env ?? process.env) },
    encoding: 'utf8',
    timeout: options.timeout ?? 15000,
  });
  let summary = null;
  if (result.stdout.trim()) {
    try {
      summary = JSON.parse(result.stdout);
    } catch {
      summary = null;
    }
  }
  return {
    code: result.status,
    signal: result.signal,
    stdout: result.stdout,
    stderr: result.stderr,
    summary,
  };
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function readCalls(log) {
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

function maxConcurrency(calls) {
  const events = calls
    .filter(item => item.event === 'start' || item.event === 'end')
    .sort((a, b) => a.at - b.at || (a.event === 'end' ? -1 : 1));
  let active = 0;
  let max = 0;
  for (const event of events) {
    if (event.event === 'start') active += 1;
    else active = Math.max(0, active - 1);
    max = Math.max(max, active);
  }
  return max;
}

function spawnWorkerAsync(args, env) {
  const child = spawn(process.execPath, [INDEX, ...args], {
    cwd: REPO_ROOT,
    env: { ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const done = new Promise(resolve => {
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  return { child, done };
}

async function waitFor(predicate, timeoutMs = 8000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`等待超时: ${label}`);
}

function snapshotTree(root) {
  if (!existsSync(root)) return null;
  const entries = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    let stat;
    try {
      stat = statSync(current);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      for (const name of readdirSync(current)) {
        stack.push(join(current, name));
      }
    } else {
      entries.push(`${current.slice(root.length)}:${stat.size}:${stat.mtimeMs}`);
    }
  }
  return entries.sort();
}

function assertAttemptDiagnostics(runDir, attemptRelative) {
  const dir = join(runDir, attemptRelative);
  for (const name of ['stdout.log', 'stderr.log', 'supervisor.json', 'task.json']) {
    assert.equal(existsSync(join(dir, name)), true, `${attemptRelative}/${name}`);
  }
  assert.equal(existsSync(join(dir, 'tmp')), false, `${attemptRelative}/tmp 应已清理`);
  const task = readJson(join(dir, 'task.json'));
  assert.equal(task.tmpCleaned, true);
  assert.equal(typeof task.supervisor.elapsedMs, 'number');
  assert.equal(typeof task.supervisor.peakRssKb, 'number');
  assert.equal(typeof task.supervisor.cpuMs, 'number');
  assert.equal(typeof task.supervisor.diskBytes, 'number');
}

test('--help 列出支持的 suite 与透传说明', () => {
  const result = spawnSync(process.execPath, [INDEX, '--help'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  for (const suite of ['expr', 'numeric', 'strings', 'legacy', 'typed', 'stdlib', 'coverage', 'all']) {
    assert.match(result.stdout, new RegExp(suite));
  }
  assert.match(result.stdout, /semantic_campaign\.mjs/);
  assert.match(result.stdout, /--resume/);
});

test('多 worker 不重复任务，参数实传，语料/TMPDIR 隔离，预算与健康记录可实测', t => {
  const fixture = makeFixture(t);
  const result = runWorker(
    [
      '--suite', 'expr,numeric', '--suite', 'strings',
      '--rounds', '3', '--workers', '2', '--seed', '7',
      '--out', fixture.out, '--run-id', 'positive', '--corpus', fixture.corpus,
      '--task-timeout', '5', '--max-procs', '16', '--max-rss-mb', '512',
      '--cpu-seconds', '20', '--disk-mb', '64', '--poll-ms', '20',
      '--count', '3', '--depth', '2', '--targets', 'js', '--modes', 'debug',
    ],
    baseEnv(fixture, { FAKE_DELAY_MS: '150' }),
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.summary.ok, true);
  assert.deepEqual(result.summary.tasks, {
    total: 9, passed: 9, failed: 0, interrupted: 0, pending: 0,
  });
  assert.equal(result.summary.classifications.pass, 9);
  const runDir = join(fixture.out, 'positive');

  const calls = readCalls(fixture.log);
  const starts = calls.filter(item => item.event === 'start');
  const ends = calls.filter(item => item.event === 'end');
  assert.equal(starts.length, 9);
  assert.equal(ends.length, 9);
  const pairs = starts.map(item => `${item.suite}:${item.seed}`);
  assert.equal(new Set(pairs).size, 9, 'suite×round 不应重复');
  assert.equal(new Set(starts.map(item => item.runId)).size, 9);
  assert.equal(new Set(starts.map(item => item.corpus)).size, 9);
  assert.equal(new Set(starts.map(item => item.tmpdir)).size, 9);
  assert.equal(maxConcurrency(calls), 2);

  for (const suite of ['expr', 'numeric', 'strings']) {
    const expectedSeeds = [
      '7',
      String(deriveTaskSeed(7, suite, 1)),
      String(deriveTaskSeed(7, suite, 2)),
    ].sort();
    const actualSeeds = starts
      .filter(item => item.suite === suite)
      .map(item => item.seed)
      .sort();
    assert.deepEqual(actualSeeds, expectedSeeds);
  }
  for (const call of starts) {
    const args = call.args;
    const pairsPassed = [
      ['--count', '3'], ['--depth', '2'], ['--targets', 'js'], ['--modes', 'debug'],
    ];
    for (const [flag, value] of pairsPassed) {
      const index = args.indexOf(flag);
      assert.notEqual(index, -1, `${flag} 应实传`);
      assert.equal(args[index + 1], value);
    }
    assert.equal(existsSync(call.corpus), true, '隔离语料目录应保留');
    assert.equal(existsSync(join(call.corpus, 'seed.txt')), true, '基础语料应复制');
    assert.equal(existsSync(join(call.corpus, `marker-${call.runId}.json`)), true);
  }

  const state = readJson(join(runDir, 'state.json'));
  const health = readJson(join(runDir, 'health.json'));
  assert.equal(health.ok, true);
  assert.equal(health.summary.passed, 9);
  assert.equal(health.summary.failed, 0);
  assert.equal(health.records.filter(item => item.kind === 'attempt').length, 9);
  for (const task of Object.values(state.tasks)) {
    assert.equal(task.status, 'passed');
    assert.equal(task.attempts.length, 1);
    const attempt = task.attempts[0];
    assert.equal(attempt.classification, 'pass');
    assert.equal(attempt.tmpCleaned, true);
    assert.equal(attempt.peakProcs >= 1, true, '应采样到进程数');
    assert.equal(attempt.peakRssKb > 0, true, '应采样到 RSS');
    assert.equal(attempt.diskBytes > 0, true, '应统计到磁盘');
    assertAttemptDiagnostics(runDir, attempt.dir);
  }
  assert.equal(existsSync(join(runDir, 'config.json')), true);
  assert.equal(existsSync(join(runDir, 'state.json')), true);
});

test('中断后恢复：不重跑已完成任务，中断任务新 attempt 重跑并保留旧诊断与配置', async t => {
  const fixture = makeFixture(t);
  const env = baseEnv(fixture, { FAKE_DELAY_MS: '250' });
  const args = [
    '--suite', 'expr,numeric,strings', '--rounds', '2', '--workers', '1',
    '--seed', '11', '--out', fixture.out, '--run-id', 'resume-case',
    '--corpus', fixture.corpus, '--task-timeout', '10', '--max-procs', '16',
    '--max-rss-mb', '512', '--cpu-seconds', '20', '--disk-mb', '64',
    '--poll-ms', '20',
  ];
  const child = spawn(process.execPath, [INDEX, ...args], {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const done = new Promise(resolve => {
    child.on('close', (code, signal) => resolve({ code, signal }));
  });

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const starts = readCalls(fixture.log).filter(item => item.event === 'start');
    if (starts.length >= 2) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const startsBefore = readCalls(fixture.log).filter(item => item.event === 'start');
  assert.equal(startsBefore.length >= 2, true, '应已启动第二个任务');
  child.kill('SIGINT');
  const first = await done;
  assert.equal(first.code, 130, stderr);

  const runDir = join(fixture.out, 'resume-case');
  const configBefore = readFileSync(join(runDir, 'config.json'), 'utf8');
  const stateBefore = readJson(join(runDir, 'state.json'));
  const passedBefore = Object.values(stateBefore.tasks).filter(task => task.status === 'passed');
  const interruptedBefore = Object.values(stateBefore.tasks).filter(
    task => task.status === 'interrupted' || task.status === 'pending',
  );
  assert.equal(passedBefore.length >= 1, true);
  assert.equal(interruptedBefore.length >= 1, true);
  const interruptedTask = Object.values(stateBefore.tasks).find(
    task => task.attempts.some(attempt => attempt.classification === 'interrupted'),
  );
  assert.ok(interruptedTask, '应有被中断的 attempt');
  const interruptedAttemptPath = join(runDir, interruptedTask.attempts[0].dir);
  assert.equal(existsSync(join(interruptedAttemptPath, 'task.json')), true);
  assertAttemptDiagnostics(runDir, interruptedTask.attempts[0].dir);

  const resumeResult = runWorker(
    ['--resume', runDir, '--workers', '2'],
    baseEnv(fixture, { FAKE_DELAY_MS: '40' }),
  );
  assert.equal(resumeResult.code, 0, resumeResult.stderr);
  assert.equal(resumeResult.summary.tasks.total, 6);
  assert.equal(resumeResult.summary.tasks.passed, 6);
  assert.equal(readFileSync(join(runDir, 'config.json'), 'utf8'), configBefore);
  assert.equal(existsSync(join(interruptedAttemptPath, 'task.json')), true);

  const startsAfter = readCalls(fixture.log).filter(item => item.event === 'start');
  const countsByTask = new Map();
  for (const item of startsAfter) {
    const key = `${item.suite}:${item.seed}`;
    countsByTask.set(key, (countsByTask.get(key) ?? 0) + 1);
  }
  for (const task of passedBefore) {
    const key = `${task.suite}:${task.seed}`;
    assert.equal(countsByTask.get(key), 1, '已完成任务不应重跑');
  }
  const interruptedKey = `${interruptedTask.suite}:${interruptedTask.seed}`;
  assert.equal(countsByTask.get(interruptedKey), 2, '中断任务应有新 attempt');
  assert.equal(startsAfter.length, 6 + 1);

  const stateAfter = readJson(join(runDir, 'state.json'));
  const retried = stateAfter.tasks[interruptedTask.key];
  assert.equal(retried.status, 'passed');
  assert.equal(retried.attempts.length, 2);
  assert.equal(retried.attempts[0].classification, 'interrupted');
  assert.equal(retried.attempts[1].classification, 'pass');
  assert.equal(existsSync(join(runDir, retried.attempts[1].dir, 'task.json')), true);
  const health = readJson(join(runDir, 'health.json'));
  assert.equal(health.records.some(item => item.kind === 'resume'), true);
  assert.equal(health.records.some(item => item.classification === 'interrupted'), true);
});

test('负例：参数错误、已有运行目录、健康检查失败与真实 campaign 配置冲突', t => {
  const fixture = makeFixture(t);

  const badSuite = runWorker(
    ['--suite', 'bogus', '--out', fixture.out, '--corpus', fixture.corpus],
    baseEnv(fixture),
  );
  assert.equal(badSuite.code, 2);
  assert.match(badSuite.stderr, /未知 suite/);

  const badOption = runWorker(
    ['--not-an-option', '1', '--out', fixture.out],
    baseEnv(fixture),
  );
  assert.equal(badOption.code, 2);
  assert.match(badOption.stderr, /未知选项/);

  const existingOut = join(fixture.root, 'existing-out');
  mkdirSync(join(existingOut, 'keep'), { recursive: true });
  writeFileSync(join(existingOut, 'keep', 'sentinel.txt'), 'keep\n');
  const duplicate = runWorker(
    ['--suite', 'legacy', '--out', existingOut, '--run-id', 'keep', '--corpus', fixture.corpus],
    baseEnv(fixture),
  );
  assert.equal(duplicate.code, 2);
  assert.match(duplicate.stderr, /拒绝覆盖/);
  assert.equal(readFileSync(join(existingOut, 'keep', 'sentinel.txt'), 'utf8'), 'keep\n');

  const missingHealth = runWorker(
    ['--health-check', '--suite', 'expr', '--out', fixture.out, '--run-id', 'health-bad', '--corpus', fixture.corpus],
    cleanEnv({
      SEMANTIC_CAMPAIGN_SCRIPT: join(fixture.root, 'missing.mjs'),
      FAKE_CAMPAIGN_LOG: fixture.log,
    }),
  );
  assert.equal(missingHealth.code, 2);
  const missingDoc = JSON.parse(missingHealth.stdout);
  assert.equal(missingDoc.ok, false);
  assert.equal(missingDoc.checks.find(item => item.name === 'campaign_script').ok, false);
  assert.equal(existsSync(join(fixture.out, 'health-bad', 'health.json')), true);

  const okHealth = runWorker(
    [
      '--health-check', '--suite', 'typed,stdlib,coverage',
      '--out', fixture.out, '--run-id', 'health-ok', '--corpus', fixture.corpus,
    ],
    baseEnv(fixture),
  );
  assert.equal(okHealth.code, 0, okHealth.stderr);
  assert.equal(okHealth.summary.ok, true);
  assert.equal(existsSync(join(fixture.out, 'health-ok', 'attempts')), false);

  const realFixture = makeFixture(t);
  const realResult = runWorker(
    [
      '--suite', 'legacy', '--targets', 'js',
      '--out', realFixture.out, '--run-id', 'real-config-error',
      '--corpus', realFixture.corpus, '--task-timeout', '10', '--disk-mb', '64',
    ],
    cleanEnv(),
  );
  assert.equal(realResult.code, 2, realResult.stderr);
  const realState = readJson(join(realFixture.out, 'real-config-error', 'state.json'));
  const realTask = realState.tasks['r000-legacy'];
  assert.equal(realTask.status, 'failed');
  assert.equal(realTask.attempts[0].classification, 'config_error');
  const attemptDir = join(realFixture.out, 'real-config-error', realTask.attempts[0].dir);
  assert.match(readFileSync(join(attemptDir, 'stderr.log'), 'utf8'), /legacy/);
  assert.equal(existsSync(join(attemptDir, 'task.json')), true);
  assert.equal(existsSync(REAL_CAMPAIGN), true);
});

test('预算负例：超时回收进程树、内存/进程/磁盘限制分类明确且清理临时目录', t => {
  const fixture = makeFixture(t);

  const pidFile = join(fixture.root, 'timeout-pids.txt');
  const timeoutResult = runWorker(
    [
      '--suite', 'expr', '--workers', '1', '--out', fixture.out,
      '--run-id', 'timeout-case', '--corpus', fixture.corpus,
      '--task-timeout', '0.3', '--max-procs', '16', '--max-rss-mb', '512',
      '--cpu-seconds', '20', '--disk-mb', '64', '--poll-ms', '20',
    ],
    baseEnv(fixture, {
      FAKE_MODE: 'sleep',
      FAKE_IGNORE_TERM: '1',
      FAKE_SPAWN_CHILD: '1',
      FAKE_PID_FILE: pidFile,
    }),
  );
  assert.equal(timeoutResult.code, 1, timeoutResult.stderr);
  assert.equal(timeoutResult.summary.classifications.timeout, 1);
  const timeoutRun = join(fixture.out, 'timeout-case');
  const timeoutState = readJson(join(timeoutRun, 'state.json'));
  const timeoutTask = timeoutState.tasks['r000-expr'];
  assert.equal(timeoutTask.status, 'failed');
  assert.equal(timeoutTask.attempts[0].classification, 'timeout');
  assert.equal(timeoutTask.attempts[0].elapsedMs >= 280, true);
  assert.equal(timeoutTask.attempts[0].elapsedMs < 3000, true);
  assert.equal(timeoutTask.attempts[0].tmpCleaned, true);
  assertAttemptDiagnostics(timeoutRun, timeoutTask.attempts[0].dir);
  assert.equal(existsSync(pidFile), true, 'fake 应已写出进程树 pid');
  const pids = readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number);
  assert.equal(pids.length >= 2, true);
  for (const pid of pids) {
    assert.throws(() => process.kill(pid, 0), /ESRCH/, `pid ${pid} 应已回收`);
  }

  const budgetCases = [
    { id: 'memory-case', mode: 'memory', flag: '--max-rss-mb', value: '5', classification: 'memory_limit' },
    { id: 'proc-case', mode: 'procs', flag: '--max-procs', value: '2', classification: 'process_limit' },
    { id: 'disk-case', mode: 'disk', flag: '--disk-mb', value: '1', classification: 'disk_limit' },
    { id: 'cpu-case', mode: 'cpu', flag: '--cpu-seconds', value: '0.05', classification: 'cpu_limit' },
  ];
  for (const item of budgetCases) {
    const extraPid = join(fixture.root, `${item.id}-pids.txt`);
    const result = runWorker(
      [
        '--suite', 'numeric', '--workers', '1', '--out', fixture.out,
        '--run-id', item.id, '--corpus', fixture.corpus,
        '--task-timeout', '5', '--poll-ms', '20',
        item.flag, item.value,
      ],
      baseEnv(fixture, {
        FAKE_MODE: item.mode,
        FAKE_PID_FILE: extraPid,
      }),
    );
    assert.equal(result.code, 1, `${item.id}: ${result.stderr}`);
    assert.equal(result.summary.classifications[item.classification], 1, item.id);
    const runDir = join(fixture.out, item.id);
    const state = readJson(join(runDir, 'state.json'));
    const task = state.tasks['r000-numeric'];
    assert.equal(task.attempts[0].classification, item.classification);
    assertAttemptDiagnostics(runDir, task.attempts[0].dir);
    if (item.mode === 'procs') {
      const pids = readFileSync(extraPid, 'utf8').split('\n').filter(Boolean).map(Number);
      assert.equal(pids.length >= 3, true);
      for (const pid of pids) {
        assert.throws(() => process.kill(pid, 0), /ESRCH/, `pid ${pid} 应已回收`);
      }
    }
  }

  const totalFixture = makeFixture(t);
  const totalTimeout = runWorker(
    [
      '--suite', 'expr,numeric', '--workers', '1', '--out', totalFixture.out,
      '--run-id', 'total-timeout', '--corpus', totalFixture.corpus,
      '--task-timeout', '5', '--total-timeout', '0.2', '--poll-ms', '20',
    ],
    baseEnv(totalFixture, { FAKE_DELAY_MS: '1000' }),
  );
  assert.equal(totalTimeout.code, 1, totalTimeout.stderr);
  assert.equal(totalTimeout.summary.totalTimeoutExceeded, true);
  assert.equal(totalTimeout.summary.classifications.timeout, 1);
  assert.equal(totalTimeout.summary.tasks.pending, 1);
});

test('--suite all 作为单个任务原样传给 campaign', t => {
  const fixture = makeFixture(t);
  const result = runWorker(
    [
      '--suite', 'all', '--out', fixture.out, '--run-id', 'all-case',
      '--corpus', fixture.corpus, '--task-timeout', '5', '--disk-mb', '64',
      '--poll-ms', '20',
    ],
    baseEnv(fixture),
  );
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.summary.suites, ['all']);
  const starts = readCalls(fixture.log).filter(item => item.event === 'start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].suite, 'all');
  assert.equal(starts[0].args[starts[0].args.indexOf('--suite') + 1], 'all');
});

test('Linux tick 和页大小优先从系统获取', () => {
  const constants = getSystemConstants();
  assert.equal(Number.isInteger(constants.pageSize) && constants.pageSize >= 1024, true);
  assert.equal((constants.pageSize & (constants.pageSize - 1)) === 0, true);
  assert.equal(Number.isInteger(constants.clkTck) && constants.clkTck > 0, true);
  const page = spawnSync('getconf', ['PAGESIZE'], { encoding: 'utf8' });
  if (page.status === 0) {
    assert.equal(constants.pageSize, Number(page.stdout.trim()));
  }
  const tick = spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' });
  if (tick.status === 0) {
    assert.equal(constants.clkTck, Number(tick.stdout.trim()));
  }
});

test('互斥：初始运行活跃时拒绝并发 --resume 且不修改 state，正常中断释放锁', async t => {
  const fixture = makeFixture(t);
  const runId = 'lock-active';
  const runDir = join(fixture.out, runId);
  const pidFile = join(fixture.root, 'lock-active-pids.txt');
  const args = [
    '--suite', 'expr,numeric', '--workers', '1', '--rounds', '1',
    '--out', fixture.out, '--run-id', runId, '--corpus', fixture.corpus,
    '--task-timeout', '30', '--disk-mb', '64', '--poll-ms', '20',
  ];
  const first = spawnWorkerAsync(
    args,
    baseEnv(fixture, {
      FAKE_MODE: 'sleep',
      FAKE_IGNORE_TERM: '1',
      FAKE_PID_FILE: pidFile,
    }),
  );
  t.after(() => {
    if (first.child.exitCode === null) first.child.kill('SIGKILL');
  });
  await waitFor(
    () => existsSync(pidFile) && existsSync(join(runDir, '.worker.lock')),
    8000,
    '首个任务持锁运行',
  );
  const lock = readJson(join(runDir, '.worker.lock'));
  assert.equal(lock.pid, first.child.pid);
  const stateBefore = readFileSync(join(runDir, 'state.json'), 'utf8');

  const second = runWorker(
    ['--resume', runDir, '--workers', '2'],
    baseEnv(fixture, { FAKE_MODE: 'pass' }),
  );
  assert.equal(second.code, 2, second.stderr);
  assert.match(second.stderr, /占用|并发/);
  assert.equal(readFileSync(join(runDir, 'state.json'), 'utf8'), stateBefore);
  const lockAfterSecond = readJson(join(runDir, '.worker.lock'));
  assert.equal(lockAfterSecond.pid, first.child.pid);

  first.child.kill('SIGINT');
  const firstResult = await first.done;
  assert.equal(firstResult.code, 130, firstResult.stderr);
  assert.equal(existsSync(join(runDir, '.worker.lock')), false, '正常中断应释放锁');
  const stateAfter = readJson(join(runDir, 'state.json'));
  assert.equal(stateAfter.tasks['r000-expr'].status, 'interrupted');
});

test('异常退出后陈旧锁可恢复；并发 --resume 只有一个领取任务且不重复执行', async t => {
  const fixture = makeFixture(t);
  const runId = 'stale-lock';
  const runDir = join(fixture.out, runId);
  const pidFile = join(fixture.root, 'stale-pids.txt');
  const first = spawnWorkerAsync(
    [
      '--suite', 'expr,numeric', '--workers', '1', '--rounds', '1',
      '--out', fixture.out, '--run-id', runId, '--corpus', fixture.corpus,
      '--task-timeout', '30', '--disk-mb', '64', '--poll-ms', '20',
    ],
    baseEnv(fixture, {
      FAKE_MODE: 'sleep',
      FAKE_PID_FILE: pidFile,
    }),
  );
  await waitFor(
    () => existsSync(pidFile) && existsSync(join(runDir, '.worker.lock')),
    8000,
    '首个运行建立锁并启动任务',
  );
  const staleOwnerPid = first.child.pid;
  first.child.kill('SIGKILL');
  await first.done;
  const fakePid = Number(readFileSync(pidFile, 'utf8').split('\n')[0]);
  try {
    process.kill(-fakePid, 'SIGKILL');
  } catch {
    // Already gone.
  }
  await new Promise(resolve => setTimeout(resolve, 50));

  assert.equal(existsSync(join(runDir, '.worker.lock')), true, 'SIGKILL 后应留下陈旧锁');
  const staleOwner = readJson(join(runDir, '.worker.lock'));
  assert.equal(staleOwner.pid, staleOwnerPid);

  const resumeArgs = [
    '--resume', runDir, '--workers', '1', '--poll-ms', '20',
  ];
  const resumeEnv = baseEnv(fixture, { FAKE_MODE: 'pass', FAKE_DELAY_MS: '300' });
  const [a, b] = await Promise.all([
    spawnWorkerAsync(resumeArgs, resumeEnv),
    spawnWorkerAsync(resumeArgs, resumeEnv),
  ]);
  const [resultA, resultB] = await Promise.all([a.done, b.done]);
  const codes = [resultA.code, resultB.code].sort((x, y) => x - y);
  assert.deepEqual(codes, [0, 2]);
  const loser = resultA.code === 2 ? resultA : resultB;
  assert.match(loser.stderr, /占用|并发/);
  const winner = resultA.code === 0 ? resultA : resultB;
  const summary = JSON.parse(winner.stdout);
  assert.equal(summary.tasks.passed, 2);
  assert.equal(existsSync(join(runDir, '.worker.lock')), false);

  const starts = readCalls(fixture.log).filter(item => item.event === 'start');
  assert.equal(starts.length, 3, '初始 1 次 + 恢复 2 个任务各 1 次');
  const resumedStarts = starts.slice(1);
  assert.deepEqual(
    resumedStarts.map(item => item.suite).sort(),
    ['expr', 'numeric'],
  );
  const state = readJson(join(runDir, 'state.json'));
  assert.equal(state.tasks['r000-expr'].status, 'passed');
  assert.equal(state.tasks['r000-numeric'].status, 'passed');
  assert.equal(state.tasks['r000-expr'].attempts[0].attempt, 2);
  assert.equal(existsSync(join(runDir, 'attempts', 'r000-expr', 'attempt-1')), true);
});

test('triage 持久库：worker 默认共享 runDir/triage，显式环境覆盖优先', t => {
  const fixture = makeFixture(t);
  const defaultResult = runWorker(
    [
      '--suite', 'expr,numeric', '--rounds', '2', '--workers', '2',
      '--out', fixture.out, '--run-id', 'triage-default',
      '--corpus', fixture.corpus, '--task-timeout', '5', '--disk-mb', '64',
      '--poll-ms', '20',
    ],
    baseEnv(fixture),
  );
  assert.equal(defaultResult.code, 0, defaultResult.stderr);
  const defaultRun = join(fixture.out, 'triage-default');
  const defaultStore = join(defaultRun, 'triage');
  assert.equal(defaultResult.summary.triageStore, defaultStore);
  assert.equal(defaultResult.summary.triageStoreSource, 'run-default');
  assert.equal(readJson(join(defaultRun, 'config.json')).triageStore, defaultStore);
  const defaultStarts = readCalls(fixture.log).filter(item => item.event === 'start');
  assert.equal(defaultStarts.length, 4);
  for (const call of defaultStarts) {
    assert.equal(call.triageEnv.MBTFUZZ_TRIAGE_STORE, defaultStore);
    assert.equal(call.triageEnv.SEMANTIC_TRIAGE_STORE, null);
    assert.equal(call.triageEnv.TRIAGE_STORE, null);
  }
  assert.equal(
    new Set(defaultStarts.map(call => call.triageEnv.MBTFUZZ_TRIAGE_STORE)).size,
    1,
  );

  const explicitStore = join(fixture.root, 'explicit-triage');
  const explicitResult = runWorker(
    [
      '--suite', 'expr', '--workers', '1', '--out', fixture.out,
      '--run-id', 'triage-mbtfuzz-env', '--corpus', fixture.corpus,
      '--task-timeout', '5', '--disk-mb', '64', '--poll-ms', '20',
    ],
    baseEnv(fixture, { MBTFUZZ_TRIAGE_STORE: explicitStore }),
  );
  assert.equal(explicitResult.code, 0, explicitResult.stderr);
  assert.equal(explicitResult.summary.triageStore, explicitStore);
  assert.equal(explicitResult.summary.triageStoreSource, 'env:MBTFUZZ_TRIAGE_STORE');
  const explicitRun = join(fixture.out, 'triage-mbtfuzz-env');
  assert.equal(existsSync(join(explicitRun, 'triage')), false);
  const explicitStart = readCalls(fixture.log).filter(item => item.event === 'start').at(-1);
  assert.equal(explicitStart.triageEnv.MBTFUZZ_TRIAGE_STORE, explicitStore);

  const semanticStore = join(fixture.root, 'semantic-triage');
  const semanticResult = runWorker(
    [
      '--suite', 'numeric', '--workers', '1', '--out', fixture.out,
      '--run-id', 'triage-semantic-env', '--corpus', fixture.corpus,
      '--task-timeout', '5', '--disk-mb', '64', '--poll-ms', '20',
    ],
    baseEnv(fixture, { SEMANTIC_TRIAGE_STORE: semanticStore }),
  );
  assert.equal(semanticResult.code, 0, semanticResult.stderr);
  assert.equal(semanticResult.summary.triageStore, semanticStore);
  assert.equal(semanticResult.summary.triageStoreSource, 'env:SEMANTIC_TRIAGE_STORE');
  const semanticStart = readCalls(fixture.log).filter(item => item.event === 'start').at(-1);
  assert.equal(semanticStart.triageEnv.MBTFUZZ_TRIAGE_STORE, null);
  assert.equal(semanticStart.triageEnv.SEMANTIC_TRIAGE_STORE, semanticStore);
});

test('真实小任务：调用现有 semantic_campaign.mjs 并通过默认运行目录共享 triage 库', t => {
  const fixture = makeFixture(t);
  const repoDefaultStore = join(REPO_ROOT, 'out', 'semantic_probes_triage');
  const before = snapshotTree(repoDefaultStore);
  const result = runWorker(
    [
      '--suite', 'expr', '--count', '1', '--depth', '1',
      '--targets', 'js', '--modes', 'debug', '--seed', '1',
      '--rounds', '1', '--workers', '1',
      '--out', fixture.out, '--run-id', 'real-small',
      '--corpus', fixture.corpus,
      '--task-timeout', '120', '--disk-mb', '256', '--poll-ms', '50',
    ],
    cleanEnv(),
    { timeout: 150000 },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.summary.ok, true);
  assert.deepEqual(result.summary.tasks, {
    total: 1, passed: 1, failed: 0, interrupted: 0, pending: 0,
  });
  const runDir = join(fixture.out, 'real-small');
  const expectedStore = join(runDir, 'triage');
  assert.equal(result.summary.triageStore, expectedStore);
  assert.equal(result.summary.triageStoreSource, 'run-default');
  assert.equal(readJson(join(runDir, 'config.json')).triageStore, expectedStore);
  const state = readJson(join(runDir, 'state.json'));
  const attempt = state.tasks['r000-expr'].attempts[0];
  assert.equal(attempt.classification, 'pass');
  assert.equal(existsSync(join(runDir, attempt.report)), true);
  const taskDoc = readJson(join(runDir, attempt.dir, 'task.json'));
  assert.equal(taskDoc.triageStore, expectedStore);
  assert.equal(existsSync(join(expectedStore, 'store.json')), true);
  assert.deepEqual(snapshotTree(repoDefaultStore), before, '不应污染仓库默认 triage out');
});

test('失败分类：测试失败与无报告输出不混淆，诊断完整保留', t => {
  const fixture = makeFixture(t);
  const failResult = runWorker(
    [
      '--suite', 'expr', '--workers', '1', '--out', fixture.out,
      '--run-id', 'fail-case', '--corpus', fixture.corpus,
      '--task-timeout', '5', '--disk-mb', '64', '--poll-ms', '20',
    ],
    baseEnv(fixture, { FAKE_MODE: 'fail' }),
  );
  assert.equal(failResult.code, 1);
  assert.equal(failResult.summary.classifications.test_failure, 1);
  const failDir = join(fixture.out, 'fail-case');
  const failState = readJson(join(failDir, 'state.json'));
  const failAttempt = failState.tasks['r000-expr'].attempts[0];
  assert.equal(failAttempt.classification, 'test_failure');
  assertAttemptDiagnostics(failDir, failAttempt.dir);
  assert.equal(existsSync(join(failDir, failAttempt.report)), true);

  const noReport = runWorker(
    [
      '--suite', 'expr', '--workers', '1', '--out', fixture.out,
      '--run-id', 'no-report-case', '--corpus', fixture.corpus,
      '--task-timeout', '5', '--disk-mb', '64', '--poll-ms', '20',
    ],
    baseEnv(fixture, { FAKE_MODE: 'no-report' }),
  );
  assert.equal(noReport.code, 1);
  assert.equal(noReport.summary.classifications.invalid_output, 1);
  const noReportDir = join(fixture.out, 'no-report-case');
  const noReportState = readJson(join(noReportDir, 'state.json'));
  const noReportAttempt = noReportState.tasks['r000-expr'].attempts[0];
  assert.equal(noReportAttempt.classification, 'invalid_output');
  assertAttemptDiagnostics(noReportDir, noReportAttempt.dir);
});
