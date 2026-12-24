#!/usr/bin/env node
// Multi-worker, budgeted runner for scripts/semantic_campaign.mjs.
// Linux only; Node built-ins only.

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  acquireRunLock,
  releaseRunLock,
  RunLockError,
} from './lock.mjs';
import {
  directorySizeBytes,
  runSupervised,
} from './supervisor.mjs';

export const SCHEMA_VERSION = 1;
export const SUPPORTED_SUITES = [
  'expr',
  'numeric',
  'strings',
  'legacy',
  'typed',
  'stdlib',
  'coverage',
  'all',
];
const SUITE_ALIASES = new Map([['probes', 'legacy']]);
const PASSTHROUGH_FLAGS = new Set([
  '--count',
  '--depth',
  '--duration',
  '--targets',
  '--modes',
  '--triage-store',
]);
const TRIAGE_ENV_NAMES = [
  'MBTFUZZ_TRIAGE_STORE',
  'SEMANTIC_TRIAGE_STORE',
  'TRIAGE_STORE',
];
const RUNTIME_KEYS = [
  'workers',
  'taskTimeoutSeconds',
  'totalTimeoutSeconds',
  'maxProcs',
  'maxRssMb',
  'cpuSeconds',
  'diskMb',
  'pollMs',
];

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SCRIPT_PATH), '..', '..');
const DEFAULT_CAMPAIGN_SCRIPT = join(REPO_ROOT, 'scripts', 'semantic_campaign.mjs');
const DEFAULT_OUT_ROOT = join(REPO_ROOT, 'out', 'semantic_workers');
const DEFAULT_CORPUS = join(REPO_ROOT, 'out', 'semantic_probes_corpus');
const TRACKED_EXPR_CORPUS = join(
  REPO_ROOT,
  'regressions',
  'semantic_probes',
  'expr',
  'corpus',
);

const USAGE = `用法:
  node scripts/semantic_workers/index.mjs [选项]
  ./run.sh semantic-workers [选项]

多 worker 调度脚本，实际任务由 scripts/semantic_campaign.mjs 执行。
每个任务使用独立 --out/--run-id/--corpus/TMPDIR，并受 CPU、进程树、
内存、磁盘和时间预算约束。状态可恢复，历史目录不覆盖。

套件与轮次:
  --suite <列表>            可重复或逗号分隔；支持
                            expr,numeric,strings,legacy,typed,stdlib,coverage,all
                            默认 all；all 作为整体原样传给 campaign
  --rounds <正整数>         管理轮数，默认 1；第 0 轮用基础种子，
                            后续轮次使用与 semantic_campaign 相同的 FNV-1a 种子
  --seed <uint32>           基础种子，默认 1（实传给 campaign）

运行与恢复:
  --workers <正整数>        并发 worker 数，默认 2
  --out <目录>              管理输出根目录，默认 out/semantic_workers
  --run-id <id>             指定本次管理运行目录名，已存在则拒绝
  --resume <运行目录>       从 state.json 断点恢复；已通过/已失败任务不重跑，
                            中断任务使用新 attempt 重跑且保留旧诊断
  --health-check            只执行健康检查并输出/写入 health.json 后退出
  --triage-store <目录>     透传给 semantic_campaign.mjs；未显式指定时
                            默认共享 <运行目录>/triage，防止写入仓库默认 out

互斥锁:
  每个运行目录使用跨进程 .worker.lock（包含 pid、Linux 进程启动 tick、
  boot_id）。初始运行和恢复都会持锁；活跃占用时第二次启动退出 2 且不写
  state/health；SIGKILL 等异常退出后的陈旧锁会按存活检查自动回收。

预算（均可实测并写入诊断）:
  --task-timeout <秒>       单任务墙钟预算，默认 600，0 表示不限制
  --total-timeout <秒>      本次调用总墙钟预算，默认 0（不限制）
  --max-procs <n>           单任务进程树进程数预算，默认 64
  --max-rss-mb <n>          单任务进程树聚合 RSS 预算，默认 1024
  --cpu-seconds <秒>        单任务进程树 CPU 时间预算，默认 600，0 表示不限制
  --disk-mb <n>             单次 attempt 目录磁盘预算，默认 512
  --poll-ms <毫秒>          进程树/预算采样间隔，默认 100

透传给 semantic_campaign.mjs 的参数（逐项实传）:
  --count --depth --duration --targets --modes
  --corpus 指向基础语料目录；每个任务会复制为隔离语料后再传入

退出码:
  0  全部任务通过
  1  有任务失败、超预算或总时间预算耗尽
  2  参数/健康检查/任务配置错误或拒绝覆盖已有运行目录
  130/143  被 SIGINT/SIGTERM 中断（可稍后 --resume）
`;

class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
    this.exitCode = 2;
  }
}

let tempWriteCounter = 0;

function writeJsonAtomic(filePath, value) {
  const tmp = `${filePath}.tmp-${process.pid}-${++tempWriteCounter}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

function parseCsv(value, flag) {
  const items = String(value)
    .split(',')
    .map(item => item.trim().toLowerCase())
    .filter(Boolean);
  if (items.length === 0) throw new ConfigError(`${flag} 需要非空列表`);
  return items;
}

function parseInteger(value, flag, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new ConfigError(`${flag} 需要十进制非负整数: ${value}`);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new ConfigError(`${flag} 超出范围 [${min}, ${max}]: ${value}`);
  }
  return number;
}

function parseSeconds(value, flag, { positive = false } = {}) {
  if (!/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value)) {
    throw new ConfigError(`${flag} 需要非负秒数: ${value}`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || (positive && number <= 0)) {
    throw new ConfigError(`${flag} 超出范围: ${value}`);
  }
  return number;
}

function compactUtcStamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function relativePath(from, to) {
  return relative(from, to).split(sep).join('/');
}

function safeToken(value) {
  return String(value).replace(/[^A-Za-z0-9_.-]/g, '_');
}

export function deriveTaskSeed(baseSeed, suite, round) {
  if (round === 0) return baseSeed;
  const text = `${baseSeed}:${suite}:${round}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function normalizeSuites(values) {
  const requested = values.length > 0 ? values : ['all'];
  const out = [];
  for (const value of requested) {
    for (const item of parseCsv(value, '--suite')) {
      const canonical = SUITE_ALIASES.get(item) ?? item;
      if (!SUPPORTED_SUITES.includes(canonical)) {
        throw new ConfigError(
          `未知 suite: ${item}（可用: ${SUPPORTED_SUITES.join(',')}）`,
        );
      }
      if (!out.includes(canonical)) out.push(canonical);
    }
  }
  if (out.includes('all') && out.length > 1) {
    throw new ConfigError('--suite all 不能与其他 suite 同时使用');
  }
  return out;
}

function runtimeOf(config) {
  return Object.fromEntries(RUNTIME_KEYS.map(key => [key, config[key]]));
}

function resolveTriageStore(config, env = process.env) {
  const cli = (config.passthrough ?? []).find(([flag]) => flag === '--triage-store');
  if (cli) {
    return { store: cli[1], source: 'cli', envPatch: {} };
  }
  for (const name of TRIAGE_ENV_NAMES) {
    const raw = env[name];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return {
        store: resolve(REPO_ROOT, raw.trim()),
        source: `env:${name}`,
        envPatch: {},
      };
    }
  }
  if (config.triageStore) {
    return {
      store: config.triageStore,
      source: config.triageStoreSource ?? 'saved',
      envPatch: { MBTFUZZ_TRIAGE_STORE: config.triageStore },
    };
  }
  const store = join(config.runDir, 'triage');
  return {
    store,
    source: 'run-default',
    envPatch: { MBTFUZZ_TRIAGE_STORE: store },
  };
}

function reserveRunDirectory(outRoot, requestedId, nowMs) {
  mkdirSync(outRoot, { recursive: true });
  if (requestedId) {
    const runDir = join(outRoot, requestedId);
    try {
      mkdirSync(runDir);
    } catch (error) {
      if (error?.code === 'EEXIST') {
        throw new ConfigError(`运行目录已存在，拒绝覆盖: ${runDir}`);
      }
      throw error;
    }
    return { runId: requestedId, runDir };
  }
  const stamp = compactUtcStamp(nowMs);
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const suffix = attempt === 0 ? '' : `-${attempt}`;
    const runId = `${stamp}-${process.pid}${suffix}`;
    const runDir = join(outRoot, runId);
    try {
      mkdirSync(runDir);
      return { runId, runDir };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`无法在 ${outRoot} 下创建唯一运行目录`);
}

function resolveCampaignScript(explicit) {
  const raw =
    explicit ||
    process.env.SEMANTIC_CAMPAIGN_SCRIPT ||
    DEFAULT_CAMPAIGN_SCRIPT;
  return resolve(process.cwd(), raw);
}

function assertSourceCorpus(path) {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    throw new ConfigError(`语料目录不存在: ${path}`);
  }
  if (!stat.isDirectory()) throw new ConfigError(`--corpus 不是目录: ${path}`);
  try {
    readdirSync(path);
  } catch (error) {
    throw new ConfigError(`语料目录不可读: ${path}: ${error?.message ?? error}`);
  }
}

function loadResumeConfig(resumeArg, cli, cwd) {
  const runDir = resolve(cwd, resumeArg);
  const configPath = join(runDir, 'config.json');
  const statePath = join(runDir, 'state.json');
  if (!existsSync(configPath) || !existsSync(statePath)) {
    throw new ConfigError(`无法恢复：缺少 config.json 或 state.json: ${runDir}`);
  }
  let saved;
  let state;
  try {
    saved = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw new ConfigError(`config.json 无法解析: ${error?.message ?? error}`);
  }
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (error) {
    throw new ConfigError(`state.json 无法解析: ${error?.message ?? error}`);
  }

  const taskFlags = [
    'suite',
    'rounds',
    'seed',
    'count',
    'depth',
    'duration',
    'targets',
    'modes',
    'corpus',
    'run-id',
    'out',
    'triage-store',
  ];
  for (const flag of taskFlags) {
    if (cli.specified.has(flag)) {
      throw new ConfigError(`恢复运行时不能修改 ${flag}；请使用新的运行目录`);
    }
  }
  if (cli.specified.has('run-id') || cli.specified.has('out')) {
    throw new ConfigError('恢复运行时不能修改 --run-id/--out');
  }
  if (saved.resume && saved.resume !== runDir) {
    throw new ConfigError('保存的恢复路径与当前 --resume 不一致');
  }

  const config = {
    ...saved,
    runDir,
    rounds: saved.rounds,
    suites: saved.suites,
    ...(state.runtime ?? {}),
  };
  for (const flag of [
    'workers',
    'task-timeout',
    'total-timeout',
    'max-procs',
    'max-rss-mb',
    'cpu-seconds',
    'disk-mb',
    'poll-ms',
  ]) {
    if (cli.specified.has(flag)) {
      if (flag === 'workers') config.workers = cli.options.workers;
      else if (flag === 'task-timeout') config.taskTimeoutSeconds = cli.options.taskTimeoutSeconds;
      else if (flag === 'total-timeout') config.totalTimeoutSeconds = cli.options.totalTimeoutSeconds;
      else if (flag === 'max-procs') config.maxProcs = cli.options.maxProcs;
      else if (flag === 'max-rss-mb') config.maxRssMb = cli.options.maxRssMb;
      else if (flag === 'cpu-seconds') config.cpuSeconds = cli.options.cpuSeconds;
      else if (flag === 'disk-mb') config.diskMb = cli.options.diskMb;
      else if (flag === 'poll-ms') config.pollMs = cli.options.pollMs;
    }
  }
  if (process.env.SEMANTIC_CAMPAIGN_SCRIPT) {
    config.campaignScript = resolveCampaignScript();
  }
  config.healthCheck = Boolean(cli.options.healthCheck);
  config._resume = true;
  config._savedState = state;
  return config;
}

export function parseArgs(argv, context = {}) {
  const cwd = context.cwd ?? process.cwd();
  const values = {
    suites: [],
    seed: 1,
    rounds: 1,
    workers: 2,
    out: null,
    runId: null,
    resume: null,
    taskTimeoutSeconds: 600,
    totalTimeoutSeconds: 0,
    maxProcs: 64,
    maxRssMb: 1024,
    cpuSeconds: 600,
    diskMb: 512,
    pollMs: 100,
    corpus: null,
    healthCheck: false,
  };
  const specified = new Set();
  const passthrough = [];
  let help = false;

  const takeValue = (flag, index, inline) => {
    if (inline !== undefined) return { value: inline, next: index };
    if (index + 1 >= argv.length) throw new ConfigError(`${flag} 缺少参数值`);
    return { value: argv[index + 1], next: index + 1 };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      help = true;
      continue;
    }
    if (token === '--health-check') {
      values.healthCheck = true;
      specified.add('health-check');
      continue;
    }
    if (!token.startsWith('--')) {
      throw new ConfigError(`未知位置参数: ${token}`);
    }
    let flag = token;
    let inline;
    const eq = token.indexOf('=');
    if (eq !== -1) {
      flag = token.slice(0, eq);
      inline = token.slice(eq + 1);
    }
    const name = flag.slice(2);
    if (!flag.startsWith('--')) throw new ConfigError(`未知选项: ${flag}`);
    const taken = takeValue(flag, i, inline);
    i = taken.next;
    const value = taken.value;

    if (flag === '--suite') {
      values.suites.push(value);
      specified.add('suite');
    } else if (flag === '--seed') {
      values.seed = parseInteger(value, flag, { min: 0, max: 0xffffffff });
      specified.add('seed');
    } else if (flag === '--rounds') {
      values.rounds = parseInteger(value, flag, { min: 1 });
      specified.add('rounds');
    } else if (flag === '--workers') {
      values.workers = parseInteger(value, flag, { min: 1 });
      specified.add('workers');
    } else if (flag === '--out') {
      if (value.length === 0) throw new ConfigError('--out 不能为空');
      values.out = value;
      specified.add('out');
    } else if (flag === '--run-id') {
      if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(value)) {
        throw new ConfigError(`--run-id 格式无效: ${value}`);
      }
      values.runId = value;
      specified.add('run-id');
    } else if (flag === '--resume') {
      if (value.length === 0) throw new ConfigError('--resume 不能为空');
      values.resume = value;
      specified.add('resume');
    } else if (flag === '--task-timeout') {
      values.taskTimeoutSeconds = parseSeconds(value, flag);
      specified.add('task-timeout');
    } else if (flag === '--total-timeout') {
      values.totalTimeoutSeconds = parseSeconds(value, flag);
      specified.add('total-timeout');
    } else if (flag === '--max-procs') {
      values.maxProcs = parseInteger(value, flag, { min: 1 });
      specified.add('max-procs');
    } else if (flag === '--max-rss-mb') {
      values.maxRssMb = parseSeconds(value, flag, { positive: true });
      specified.add('max-rss-mb');
    } else if (flag === '--cpu-seconds') {
      values.cpuSeconds = parseSeconds(value, flag);
      specified.add('cpu-seconds');
    } else if (flag === '--disk-mb') {
      values.diskMb = parseSeconds(value, flag, { positive: true });
      specified.add('disk-mb');
    } else if (flag === '--poll-ms') {
      values.pollMs = parseInteger(value, flag, { min: 10, max: 60000 });
      specified.add('poll-ms');
    } else if (flag === '--corpus') {
      if (value.length === 0) throw new ConfigError('--corpus 不能为空');
      values.corpus = value;
      specified.add('corpus');
    } else if (PASSTHROUGH_FLAGS.has(flag)) {
      if (value.length === 0) throw new ConfigError(`${flag} 不能为空`);
      if (flag === '--count' || flag === '--depth') {
        if (!/^[1-9][0-9]*$/.test(value)) {
          throw new ConfigError(`${flag} 需要正整数: ${value}`);
        }
      }
      if (flag === '--duration') parseSeconds(value, flag);
      if (flag === '--triage-store') {
        passthrough.push([flag, resolve(cwd, value)]);
      } else {
        passthrough.push([flag, value]);
      }
      specified.add(name);
    } else {
      throw new ConfigError(`未知选项: ${flag}（使用 --help 查看用法）`);
    }
  }

  if (help) return { help: true };
  const cli = { options: values, specified };
  if (values.resume) return loadResumeConfig(values.resume, cli, cwd);

  const config = {
    schemaVersion: SCHEMA_VERSION,
    tool: 'scripts/semantic_workers/index.mjs',
    suites: normalizeSuites(values.suites),
    seed: values.seed,
    rounds: values.rounds,
    workers: values.workers,
    taskTimeoutSeconds: values.taskTimeoutSeconds,
    totalTimeoutSeconds: values.totalTimeoutSeconds,
    maxProcs: values.maxProcs,
    maxRssMb: values.maxRssMb,
    cpuSeconds: values.cpuSeconds,
    diskMb: values.diskMb,
    pollMs: values.pollMs,
    campaignScript: resolveCampaignScript(),
    passthrough,
    sourceCorpus: null,
    sourceCorpusExplicit: false,
    outRoot: resolve(cwd, values.out ?? DEFAULT_OUT_ROOT),
    requestedRunId: values.runId,
    healthCheck: values.healthCheck,
  };
  if (values.corpus) {
    const source = resolve(cwd, values.corpus);
    assertSourceCorpus(source);
    config.sourceCorpus = source;
    config.sourceCorpusExplicit = true;
  }
  return config;
}

function createInitialHealth(config) {
  return {
    schemaVersion: SCHEMA_VERSION,
    runId: config.runId,
    createdAt: new Date().toISOString(),
    checkedAt: null,
    ok: false,
    checks: [],
    records: [],
    active: {},
    summary: {
      totalTasks: 0,
      passed: 0,
      failed: 0,
      interrupted: 0,
      pending: 0,
      running: 0,
      consecutiveFailures: 0,
      lastFailure: null,
    },
  };
}

function updateHealthSummary(health, state) {
  const statuses = Object.values(state.tasks).map(task => task.status);
  health.summary = {
    totalTasks: statuses.length,
    passed: statuses.filter(status => status === 'passed').length,
    failed: statuses.filter(status => status === 'failed').length,
    interrupted: statuses.filter(status => status === 'interrupted').length,
    pending: statuses.filter(status => status === 'pending' || status === 'running').length,
    running: health.active ? Object.keys(health.active).length : 0,
    consecutiveFailures: health.summary?.consecutiveFailures ?? 0,
    lastFailure: health.summary?.lastFailure ?? null,
  };
}

export function runHealthChecks(config, state) {
  const checks = [];
  const add = (name, ok, detail = '') => {
    checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  };

  add('platform', process.platform === 'linux', `platform=${process.platform}`);
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  add('node', nodeMajor >= 18, `node=${process.versions.node}`);

  let campaignStat = null;
  try {
    campaignStat = statSync(config.campaignScript);
  } catch {
    campaignStat = null;
  }
  add(
    'campaign_script',
    Boolean(campaignStat?.isFile()),
    `${config.campaignScript}${campaignStat?.isFile() ? '' : ' (missing)'}`,
  );

  let procOk = false;
  try {
    procOk = readFileSync('/proc/self/stat', 'utf8').includes(')');
  } catch {
    procOk = false;
  }
  add('procfs', procOk, '/proc/self/stat readable');

  let writable = false;
  let writableDetail = '';
  try {
    mkdirSync(config.outRoot, { recursive: true });
    const probe = join(
      config.outRoot,
      `.health-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`,
    );
    writeFileSync(probe, 'ok\n', 'utf8');
    unlinkSync(probe);
    writable = true;
    writableDetail = config.outRoot;
  } catch (error) {
    writableDetail = `${config.outRoot}: ${error?.message ?? error}`;
  }
  add('out_writable', writable, writableDetail);

  if (config.sourceCorpusExplicit) {
    let corpusOk = false;
    let detail = config.sourceCorpus;
    try {
      corpusOk = statSync(config.sourceCorpus).isDirectory() && readdirSync(config.sourceCorpus).length >= 0;
    } catch (error) {
      detail = `${config.sourceCorpus}: ${error?.message ?? error}`;
    }
    add('source_corpus', corpusOk, detail);
  }

  if (config.triageStore) {
    let triageOk = false;
    let detail = `${config.triageStore} (${config.triageStoreSource ?? 'unknown'})`;
    try {
      mkdirSync(config.triageStore, { recursive: true });
      const probe = join(
        config.triageStore,
        `.health-triage-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`,
      );
      writeFileSync(probe, 'ok\n', 'utf8');
      unlinkSync(probe);
      triageOk = true;
    } catch (error) {
      detail = `${config.triageStore}: ${error?.message ?? error}`;
    }
    add('triage_store', triageOk, detail);
  }

  if (writable) {
    try {
      const fsStat = statfsSync(config.outRoot);
      const availableMb = (fsStat.bavail * fsStat.bsize) / (1024 * 1024);
      const totalTasks = state ? Object.keys(state.tasks).length : config.suites.length * config.rounds;
      const concurrent = Math.max(1, Math.min(config.workers, Math.max(1, totalTasks)));
      const requiredMb = config.diskMb * concurrent;
      add(
        'disk_free',
        availableMb >= requiredMb,
        `available=${availableMb.toFixed(1)}MiB required=${requiredMb.toFixed(1)}MiB`,
      );
    } catch (error) {
      add('disk_free', false, `statfs failed: ${error?.message ?? error}`);
    }
  } else {
    add('disk_free', false, 'out root not writable');
  }

  return {
    ok: checks.every(check => check.ok),
    checkedAt: new Date().toISOString(),
    checks,
  };
}

function buildTaskOrder(config) {
  const tasks = {};
  const taskOrder = [];
  for (let round = 0; round < config.rounds; round += 1) {
    for (const suite of config.suites) {
      const key = `r${String(round).padStart(3, '0')}-${safeToken(suite)}`;
      tasks[key] = {
        key,
        suite,
        round,
        seed: deriveTaskSeed(config.seed, suite, round),
        status: 'pending',
        attempts: [],
      };
      taskOrder.push(key);
    }
  }
  return { tasks, taskOrder };
}

function copyDirContents(source, destination) {
  if (!source || !existsSync(source)) return;
  let stat;
  try {
    stat = statSync(source);
  } catch {
    return;
  }
  if (!stat.isDirectory()) return;
  for (const name of readdirSync(source)) {
    const from = join(source, name);
    const to = join(destination, name);
    if (!existsSync(to)) cpSync(from, to, { recursive: true });
  }
}

function prepareTaskCorpus(config, task, attemptDir) {
  const corpusDir = join(attemptDir, 'corpus');
  mkdirSync(corpusDir, { recursive: true });
  const base = config.sourceCorpusExplicit
    ? config.sourceCorpus
    : existsSync(DEFAULT_CORPUS)
      ? DEFAULT_CORPUS
      : null;
  copyDirContents(base, corpusDir);
  if (task.suite === 'expr' || task.suite === 'all') {
    if (existsSync(TRACKED_EXPR_CORPUS)) {
      for (const entry of readdirSync(TRACKED_EXPR_CORPUS, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const sourceDir = join(TRACKED_EXPR_CORPUS, entry.name);
        if (!existsSync(join(sourceDir, 'case.json'))) continue;
        const destination = join(corpusDir, entry.name);
        if (!existsSync(destination)) {
          cpSync(sourceDir, destination, { recursive: true });
        }
      }
    }
  }
  return corpusDir;
}

export function classifyAttempt(supervisorResult, report, reportError = null) {
  const reasonMap = {
    deadline: 'timeout',
    timeout: 'timeout',
    rss: 'memory_limit',
    procs: 'process_limit',
    cpu: 'cpu_limit',
    disk: 'disk_limit',
    orphan: 'orphan',
    interrupted: 'interrupted',
    spawn_error: 'spawn_error',
  };
  if (supervisorResult.reason && reasonMap[supervisorResult.reason]) {
    return reasonMap[supervisorResult.reason];
  }
  if (supervisorResult.reason) return 'resource_limit';
  if (supervisorResult.spawnError) return 'spawn_error';
  if (supervisorResult.signal === 'SIGXCPU') return 'cpu_limit';
  if (supervisorResult.signal) return 'signal';
  if (reportError) return 'invalid_output';
  if (supervisorResult.exitCode === 2) return 'config_error';
  if (supervisorResult.exitCode === 0) {
    if (!report || typeof report !== 'object') return 'invalid_output';
    if (report.ok === true) return 'pass';
    return 'test_failure';
  }
  if (supervisorResult.exitCode === 1) {
    if (!report || typeof report !== 'object') return 'campaign_error';
    if (report.ok === false) {
      const kinds = Array.isArray(report.failures)
        ? report.failures.map(item => item?.kind)
        : [];
      if (
        kinds.length > 0 &&
        kinds.every(kind => kind === 'module_load_error' || kind === 'spawn_error')
      ) {
        return 'module_error';
      }
      return 'test_failure';
    }
    return 'invalid_output';
  }
  return 'failure_unknown';
}

function extractReportSummary(report, reportError) {
  if (!report || typeof report !== 'object') {
    return {
      reportOk: null,
      checks: null,
      failureCount: null,
      failureKinds: [],
      reportError: reportError ?? null,
    };
  }
  const failures = Array.isArray(report.failures) ? report.failures : [];
  return {
    reportOk: typeof report.ok === 'boolean' ? report.ok : null,
    checks: typeof report.checks === 'number' ? report.checks : null,
    failureCount: failures.length,
    failureKinds: [...new Set(failures.map(item => String(item?.kind ?? 'unknown')))],
    reportError: reportError ?? null,
  };
}

function readReport(reportPath) {
  if (!existsSync(reportPath)) {
    return { report: null, reportError: null };
  }
  try {
    return { report: JSON.parse(readFileSync(reportPath, 'utf8')), reportError: null };
  } catch (error) {
    return { report: null, reportError: `report.json 解析失败: ${error?.message ?? error}` };
  }
}

async function runTaskAttempt({
  state,
  health,
  config,
  task,
  runDir,
  workerId,
  abortController,
  totalDeadlineAt,
  triageEnvPatch,
  saveState,
  saveHealth,
  log,
}) {
  const taskDir = join(runDir, 'attempts', task.key);
  mkdirSync(taskDir, { recursive: true });
  let attemptNo = task.attempts.length + 1;
  let attemptDir;
  while (true) {
    attemptDir = join(taskDir, `attempt-${attemptNo}`);
    try {
      mkdirSync(attemptDir);
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      attemptNo += 1;
    }
  }
  const tmpDir = join(attemptDir, 'tmp');
  const campaignOut = join(attemptDir, 'campaign-out');
  mkdirSync(tmpDir, { recursive: true });
  mkdirSync(campaignOut, { recursive: true });

  const campaignRunId = `${runIdToken(config.runId)}-r${String(task.round).padStart(3, '0')}-${safeToken(task.suite)}-a${attemptNo}`;
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  task.status = 'running';
  task.activeAttempt = attemptNo;
  task.workerId = workerId;
  health.active[task.key] = {
    taskKey: task.key,
    workerId,
    attempt: attemptNo,
    startedAt,
    elapsedMs: 0,
    rssKb: 0,
    procs: 0,
    cpuMs: 0,
  };
  updateHealthSummary(health, state);
  saveState();
  saveHealth();

  let supervisorResult = null;
  let report = null;
  let reportError = null;
  let setupError = null;
  let corpusDir = null;
  let tmpCleaned = false;
  let taskRecord = null;

  try {
    corpusDir = prepareTaskCorpus(config, task, attemptDir);
    const campaignArgs = [
      '--suite',
      task.suite,
      '--seed',
      String(task.seed),
    ];
    for (const [flag, value] of config.passthrough) {
      campaignArgs.push(flag, value);
    }
    campaignArgs.push(
      '--out',
      campaignOut,
      '--run-id',
      campaignRunId,
      '--corpus',
      corpusDir,
    );

    let timeoutMs = config.taskTimeoutSeconds > 0 ? config.taskTimeoutSeconds * 1000 : 0;
    if (totalDeadlineAt > 0) {
      const remaining = totalDeadlineAt - Date.now();
      if (remaining <= 0) {
        supervisorResult = {
          command: process.execPath,
          args: [config.campaignScript, ...campaignArgs],
          exitCode: null,
          signal: null,
          reason: 'deadline',
          spawnError: null,
          elapsedMs: 0,
          peakRssKb: 0,
          peakProcs: 0,
          cpuMs: 0,
          diskBytes: 0,
          orphansKilled: 0,
          stdoutFile: join(attemptDir, 'stdout.log'),
          stderrFile: join(attemptDir, 'stderr.log'),
        };
        writeFileSync(supervisorResult.stdoutFile, '', 'utf8');
        writeFileSync(supervisorResult.stderrFile, '', 'utf8');
      } else {
        timeoutMs = timeoutMs > 0 ? Math.min(timeoutMs, remaining) : remaining;
      }
    }

    if (!supervisorResult) {
      const env = {
        ...process.env,
        ...triageEnvPatch,
        TMPDIR: tmpDir,
        TMP: tmpDir,
        TEMP: tmpDir,
        SEMANTIC_WORKER_RUN_ID: config.runId,
        SEMANTIC_WORKER_TASK: task.key,
        SEMANTIC_WORKER_ATTEMPT: String(attemptNo),
      };
      supervisorResult = await runSupervised({
        command: process.execPath,
        args: [config.campaignScript, ...campaignArgs],
        cwd: REPO_ROOT,
        env,
        stdoutFile: join(attemptDir, 'stdout.log'),
        stderrFile: join(attemptDir, 'stderr.log'),
        timeoutMs,
        maxProcs: config.maxProcs,
        maxRssMb: config.maxRssMb,
        cpuSeconds: config.cpuSeconds,
        diskDir: attemptDir,
        diskLimitBytes: Math.round(config.diskMb * 1024 * 1024),
        pollMs: config.pollMs,
        heartbeatIntervalMs: Math.max(250, config.pollMs * 5),
        abortSignal: abortController.signal,
        onHeartbeat: snapshot => {
          health.active[task.key] = {
            taskKey: task.key,
            workerId,
            attempt: attemptNo,
            startedAt,
            updatedAt: new Date().toISOString(),
            elapsedMs: snapshot.elapsedMs,
            rssKb: snapshot.rssKb,
            procs: snapshot.procs,
            cpuMs: snapshot.cpuMs,
          };
          saveHealth();
        },
      });
    }
    const reportPath = join(campaignOut, campaignRunId, 'report.json');
    const read = readReport(reportPath);
    report = read.report;
    reportError = read.reportError;
  } catch (error) {
    setupError = error;
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
      tmpCleaned = !existsSync(tmpDir);
    } catch {
      tmpCleaned = false;
    }
  }

  const finishedAt = new Date().toISOString();
  const durationMs = Date.now() - startMs;
  const supervisor = supervisorResult ?? {
    command: process.execPath,
    args: [],
    exitCode: null,
    signal: null,
    reason: null,
    spawnError: setupError ? String(setupError?.message ?? setupError) : null,
    elapsedMs: durationMs,
    peakRssKb: 0,
    peakProcs: 0,
    cpuMs: 0,
    diskBytes: directorySizeBytes(attemptDir),
    orphansKilled: 0,
    stdoutFile: join(attemptDir, 'stdout.log'),
    stderrFile: join(attemptDir, 'stderr.log'),
  };
  const classification = setupError
    ? setupError?.code === 'ENOSPC'
      ? 'disk_limit'
      : 'setup_error'
    : classifyAttempt(supervisor, report, reportError);
  const status =
    classification === 'pass'
      ? 'passed'
      : classification === 'interrupted'
        ? 'interrupted'
        : 'failed';
  const summary = extractReportSummary(report, reportError);
  const reportPath = join(campaignOut, campaignRunId, 'report.json');

  taskRecord = {
    schemaVersion: SCHEMA_VERSION,
    taskKey: task.key,
    suite: task.suite,
    round: task.round,
    seed: task.seed,
    attempt: attemptNo,
    workerId,
    startedAt,
    finishedAt,
    durationMs,
    campaignRunId,
    corpusDir,
    triageStore: config.triageStore ?? null,
    tmpCleaned,
    reportPath: existsSync(reportPath) ? reportPath : null,
    classification,
    healthy: classification === 'pass',
    ...summary,
    setupError: setupError ? String(setupError?.message ?? setupError) : null,
    supervisor,
  };
  writeJsonAtomic(join(attemptDir, 'supervisor.json'), supervisor);
  writeJsonAtomic(join(attemptDir, 'task.json'), taskRecord);

  delete task.activeAttempt;
  delete task.workerId;
  task.status = status;
  const attemptSummary = {
    attempt: attemptNo,
    workerId,
    dir: relativePath(runDir, attemptDir),
    campaignRunId,
    startedAt,
    finishedAt,
    durationMs,
    classification,
    healthy: classification === 'pass',
    report: existsSync(reportPath) ? relativePath(runDir, reportPath) : null,
    stdout: relativePath(runDir, join(attemptDir, 'stdout.log')),
    stderr: relativePath(runDir, join(attemptDir, 'stderr.log')),
    tmpCleaned,
    elapsedMs: supervisor.elapsedMs,
    peakRssKb: supervisor.peakRssKb,
    peakProcs: supervisor.peakProcs,
    cpuMs: supervisor.cpuMs,
    diskBytes: supervisor.diskBytes,
    reason: supervisor.reason,
    exitCode: supervisor.exitCode,
    signal: supervisor.signal,
  };
  task.attempts.push(attemptSummary);
  delete health.active[task.key];

  const previousFailures = health.summary?.consecutiveFailures ?? 0;
  if (classification === 'pass') {
    health.summary.consecutiveFailures = 0;
  } else if (classification !== 'interrupted') {
    health.summary.consecutiveFailures = previousFailures + 1;
    health.summary.lastFailure = {
      at: finishedAt,
      taskKey: task.key,
      classification,
      attempt: attemptNo,
    };
  }
  health.records.push({
    at: finishedAt,
    kind: 'attempt',
    taskKey: task.key,
    suite: task.suite,
    round: task.round,
    attempt: attemptNo,
    workerId,
    status,
    classification,
    healthy: classification === 'pass',
    durationMs,
    elapsedMs: supervisor.elapsedMs,
    rssPeakKb: supervisor.peakRssKb,
    procsPeak: supervisor.peakProcs,
    cpuMs: supervisor.cpuMs,
    diskBytes: supervisor.diskBytes,
    exitCode: supervisor.exitCode,
    signal: supervisor.signal,
    reason: supervisor.reason,
    tmpCleaned,
    diagnosticDir: relativePath(runDir, attemptDir),
  });
  updateHealthSummary(health, state);
  saveState();
  saveHealth();
  log(
    `${workerId} ${task.key} attempt=${attemptNo} ${classification} ` +
      `checks=${summary.checks ?? '-'} elapsed=${supervisor.elapsedMs}ms ` +
      `rss=${supervisor.peakRssKb}kB procs=${supervisor.peakProcs} cpu=${supervisor.cpuMs}ms`,
  );
  return attemptSummary;
}

function runIdToken(value) {
  return String(value).replace(/[^A-Za-z0-9_]/g, '_');
}

async function main(argv, context = {}) {
  const cwd = context.cwd ?? process.cwd();
  const stdout = context.stdout ?? process.stdout;
  const stderr = context.stderr ?? process.stderr;
  const log = message => stderr.write(`[semantic-workers] ${message}\n`);

  let config;
  try {
    config = parseArgs(argv, { cwd });
  } catch (error) {
    if (error instanceof ConfigError || error?.exitCode === 2) {
      stderr.write(`semantic-workers: ${error.message}\n`);
      return 2;
    }
    stderr.write(`semantic-workers: ${error?.stack ?? error?.message ?? String(error)}\n`);
    return 1;
  }
  if (config.help) {
    stdout.write(USAGE);
    return 0;
  }

  const nowMs = Date.now();
  let runDir;
  let runId;
  let state;
  const isResume = Boolean(config._resume);
  if (isResume) {
    runDir = config.runDir;
    runId = config.runId;
    state = config._savedState;
    delete config._resume;
    delete config._savedState;
    for (const task of Object.values(state.tasks)) {
      if (task.status === 'running') {
        task.status = 'interrupted';
        delete task.activeAttempt;
        delete task.workerId;
      }
    }
    state.runtime = runtimeOf(config);
  } else {
    ({ runId, runDir } = reserveRunDirectory(config.outRoot, config.requestedRunId, nowMs));
    config.runId = runId;
    config.runDir = runDir;
    config.createdAt = new Date(nowMs).toISOString();
    const order = buildTaskOrder(config);
    state = {
      schemaVersion: SCHEMA_VERSION,
      runId,
      runDir,
      createdAt: config.createdAt,
      updatedAt: config.createdAt,
      taskOrder: order.taskOrder,
      tasks: order.tasks,
      runtime: runtimeOf(config),
    };
  }

  const triage = resolveTriageStore(config, process.env);
  config.triageStore = triage.store;
  config.triageStoreSource = triage.source;

  let lock;
  try {
    lock = await acquireRunLock(runDir, { purpose: isResume ? 'resume' : 'run' });
  } catch (error) {
    if (
      error instanceof RunLockError ||
      error instanceof ConfigError ||
      error?.exitCode === 2
    ) {
      stderr.write(`semantic-workers: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
  try {
    return await executeRun(config, {
      stdout,
      stderr,
      log,
      isResume,
      runDir,
      runId,
      state,
    });
  } finally {
    releaseRunLock(lock);
  }
}

async function executeRun(config, { stdout, stderr, log, isResume, runDir, runId, state }) {
  const configPath = join(runDir, 'config.json');
  const statePath = join(runDir, 'state.json');
  const healthPath = join(runDir, 'health.json');
  if (!isResume) writeJsonAtomic(configPath, config);

  const triage = resolveTriageStore(config, process.env);
  config.triageStore = triage.store;
  config.triageStoreSource = triage.source;
  const triageEnvPatch = triage.envPatch;

  let health;
  if (existsSync(healthPath)) {
    try {
      health = JSON.parse(readFileSync(healthPath, 'utf8'));
      health.records = Array.isArray(health.records) ? health.records : [];
      health.active = {};
    } catch {
      throw new Error(`health.json 无法解析；拒绝覆盖: ${healthPath}`);
    }
  } else {
    health = createInitialHealth(config);
  }

  const preflight = runHealthChecks(config, state);
  health.checkedAt = preflight.checkedAt;
  health.ok = preflight.ok;
  health.checks = preflight.checks;

  health.records.push({
    at: new Date().toISOString(),
    kind: isResume ? 'resume' : 'start',
    runId,
    ok: preflight.ok,
  });
  updateHealthSummary(health, state);

  let exitCode = 0;
  const saveState = () => {
    state.updatedAt = new Date().toISOString();
    writeJsonAtomic(statePath, state);
  };
  const saveHealth = () => {
    updateHealthSummary(health, state);
    writeJsonAtomic(healthPath, health);
  };
  saveState();
  saveHealth();

  if (!preflight.ok) {
    log(`健康检查失败，见 ${healthPath}`);
    if (config.healthCheck) {
      stdout.write(JSON.stringify(health, null, 2) + '\n');
    } else {
      stderr.write(
        `semantic-workers: 健康检查失败: ${preflight.checks
          .filter(check => !check.ok)
          .map(check => check.name)
          .join(', ')}\n`,
      );
    }
    return 2;
  }
  if (config.healthCheck) {
    stdout.write(JSON.stringify(health, null, 2) + '\n');
    return 0;
  }

  const startedOverallMs = Date.now();
  const totalDeadlineAt =
    config.totalTimeoutSeconds > 0
      ? startedOverallMs + config.totalTimeoutSeconds * 1000
      : 0;
  const abortController = new AbortController();
  let receivedSignal = null;
  let secondSignal = false;
  const onSignal = signal => {
    if (receivedSignal) {
      secondSignal = true;
      return;
    }
    receivedSignal = signal;
    const error = new Error(`worker interrupted by ${signal}`);
    error.classification = 'interrupted';
    abortController.abort(error);
  };
  const sigint = () => onSignal('SIGINT');
  const sigterm = () => onSignal('SIGTERM');
  process.on('SIGINT', sigint);
  process.on('SIGTERM', sigterm);

  const pendingTaskKeys = state.taskOrder.filter(key => {
    const status = state.tasks[key].status;
    return status === 'pending' || status === 'interrupted' || status === 'running';
  });
  let nextTaskIndex = 0;
  let totalBudgetExceeded = false;

  const claimTask = () => {
    if (receivedSignal || secondSignal) return null;
    if (totalDeadlineAt > 0 && Date.now() >= totalDeadlineAt) {
      totalBudgetExceeded = true;
      return null;
    }
    while (nextTaskIndex < pendingTaskKeys.length) {
      const key = pendingTaskKeys[nextTaskIndex];
      nextTaskIndex += 1;
      const task = state.tasks[key];
      if (task.status === 'pending' || task.status === 'interrupted' || task.status === 'running') {
        return task;
      }
    }
    return null;
  };

  const workerLoop = async workerNumber => {
    const workerId = `w${workerNumber}`;
    while (!receivedSignal && !secondSignal) {
      const task = claimTask();
      if (!task) break;
      try {
        await runTaskAttempt({
          state,
          health,
          config,
          task,
          runDir,
          workerId,
          abortController,
          totalDeadlineAt,
          triageEnvPatch,
          saveState,
          saveHealth,
          log,
        });
        // triageEnvPatch is resolved once per management run and shared by all workers.
      } catch (error) {
        log(`${workerId} ${task.key} internal_error: ${error?.message ?? error}`);
        task.status = 'failed';
        task.attempts.push({
          attempt: task.attempts.length + 1,
          workerId,
          classification: 'internal_error',
          healthy: false,
          error: String(error?.stack ?? error?.message ?? error),
        });
        delete health.active[task.key];
        health.records.push({
          at: new Date().toISOString(),
          kind: 'internal_error',
          taskKey: task.key,
          classification: 'internal_error',
          healthy: false,
          error: String(error?.message ?? error),
        });
        health.summary.consecutiveFailures = (health.summary?.consecutiveFailures ?? 0) + 1;
        health.summary.lastFailure = {
          at: new Date().toISOString(),
          taskKey: task.key,
          classification: 'internal_error',
        };
        updateHealthSummary(health, state);
        saveState();
        saveHealth();
      }
    }
  };

  const workerCount = Math.max(1, Math.min(config.workers, Math.max(1, pendingTaskKeys.length)));
  log(
    `run=${runId} dir=${runDir} suites=${config.suites.join(',')} ` +
      `rounds=${config.rounds} workers=${workerCount} pending=${pendingTaskKeys.length}`,
  );
  await Promise.all(
    Array.from({ length: workerCount }, (_, index) => workerLoop(index + 1)),
  );

  process.off('SIGINT', sigint);
  process.off('SIGTERM', sigterm);

  health.active = {};
  updateHealthSummary(health, state);
  if (receivedSignal) {
    health.records.push({
      at: new Date().toISOString(),
      kind: 'signal',
      signal: receivedSignal,
      ok: false,
    });
  }
  if (totalBudgetExceeded) {
    health.records.push({
      at: new Date().toISOString(),
      kind: 'total_timeout',
      ok: false,
    });
  }
  saveState();
  saveHealth();

  const tasks = Object.values(state.tasks);
  const counts = {
    total: tasks.length,
    passed: tasks.filter(task => task.status === 'passed').length,
    failed: tasks.filter(task => task.status === 'failed').length,
    interrupted: tasks.filter(task => task.status === 'interrupted').length,
    pending: tasks.filter(task => task.status === 'pending' || task.status === 'running').length,
  };
  const classifications = {};
  for (const task of tasks) {
    for (const attempt of task.attempts) {
      const kind = attempt.classification ?? 'unknown';
      classifications[kind] = (classifications[kind] ?? 0) + 1;
    }
  }

  if (receivedSignal) {
    exitCode = receivedSignal === 'SIGTERM' ? 143 : 130;
  } else if (
    tasks.some(task => task.attempts.at(-1)?.classification === 'config_error')
  ) {
    exitCode = 2;
  } else if (
    counts.failed > 0 ||
    counts.pending > 0 ||
    totalBudgetExceeded ||
    counts.passed !== counts.total
  ) {
    exitCode = 1;
  } else {
    exitCode = 0;
  }

  const summary = {
    tool: 'scripts/semantic_workers/index.mjs',
    runId,
    runDir,
    ok: exitCode === 0,
    exitCode,
    suites: config.suites,
    rounds: config.rounds,
    seed: config.seed,
    workers: workerCount,
    tasks: counts,
    classifications,
    triageStore: config.triageStore,
    triageStoreSource: config.triageStoreSource,
    totalTimeoutExceeded: totalBudgetExceeded,
    online: true,
    interrupted: receivedSignal,
    health: { file: healthPath, ok: health.ok },
    stateFile: statePath,
    configFile: configPath,
  };
  stdout.write(JSON.stringify(summary, null, 2) + '\n');
  return exitCode;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(SCRIPT_PATH)
) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    if (error instanceof ConfigError || error?.exitCode === 2) {
      process.stderr.write(`semantic-workers: ${error.message}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(
        `semantic-workers: ${error?.stack ?? error?.message ?? String(error)}\n`,
      );
      process.exitCode = 1;
    }
  }
}

export { main };
