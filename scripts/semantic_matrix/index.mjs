#!/usr/bin/env node
// Version matrix for fixed semantic regression probes. Uses only Node built-ins.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendHistory,
  computeTrend,
  latestRawStatus,
  loadHistory,
  writeTrendFiles,
} from './history.mjs';
import {
  PROBES,
  PROBE_IDS,
  getProbe,
  runProbesForRole,
} from './probes.mjs';
import { rotateSeed, parseSeed } from './seeds.mjs';
import {
  ROLE_ORDER,
  detectToolchains,
  resolveRoleSelection,
  toolchainLabel,
} from './toolchains.mjs';
import { localCiCheck, validateWorkflows } from './workflows.mjs';

const SCRIPT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const USAGE = `用法:
  node scripts/semantic_matrix/index.mjs <命令> [选项]

命令:
  run                       运行探针版本矩阵（默认命令）
  trend                     汇总历史趋势（JSON + Markdown）
  record-campaign           记录 semantic campaign 报告并更新趋势
  seed                      生成/校验每日轮换种子及重放命令
  validate-workflows        静态校验 workflow 配置（不访问网络）
  local-ci                  本地等价检查（workflow 校验 + 必需文件）

run 选项:
  --roles <列表>            默认 historical,stable,latest,nightly
  --toolchain <角色=路径>   覆盖角色工具链路径，可重复；未指定时读取
                            SEMANTIC_MATRIX_<HISTORICAL|STABLE|LATEST|NIGHTLY>_HOME，
                            再回退到用户私有标准目录 ~/.moon-historical、~/.moon、
                            ~/.moon-latest、~/.moon-nightly；缺失即不可判定
  --probes <列表>           默认 ${PROBE_IDS.join(',')}
  --fixture <探针=目录>     覆盖某探针样例目录，可重复
  --out <目录>              默认 <repo>/out/semantic_matrix
  --history <文件>          默认 <out>/history.jsonl
  --no-history              不读写历史趋势
  --run-id <id>             指定运行目录名（拒绝覆盖）
  --timeout-ms <毫秒>       单探针超时，默认 120000

其他常用选项:
  --root <仓库根>           trend/record-campaign/validate/local-ci 的仓库根
  --report <report.json>    record-campaign 输入报告
  --toolchain-version <文本> record-campaign 记录的工具链版本
  --out <目录或文件>        seed/local-ci 输出文件；trend 输出目录
  --date <YYYY-MM-DD>       seed 轮换日期
  --attempt <非负整数>      seed 同日内轮换序号
  --salt <文本>             seed 轮换盐
  --explicit <uint32>       seed 显式重放
  -h, --help                显示帮助

状态口径:
  fixed/unfixed/changed/partial/spec_unclear 为已判定；#1416 逐配置记录 8 个
  main 配置和 8 个 control 配置，局部修复记为 partial 不算全修；#1413 舍入差异
  记为 spec_unclear，不报告为已证实 bug。#1364 必须匹配异常签名而非只看 rc199。
  inconclusive 表示缺工具链、缺 core manifest、缺样例、control 失败、超时或
  输出无法分类；历史按配置从 fixed 变 unfixed 时标记 regression。
  缺版本或存在不可判定项时总体 ok=false，退出码 3，不会报通过。
`;

class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
    this.exitCode = 2;
  }
}

function parsePositiveInt(value, flag) {
  if (!/^[1-9][0-9]*$/.test(String(value))) {
    throw new ConfigError(`${flag} 需要正整数: ${value}`);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new ConfigError(`${flag} 超出范围: ${value}`);
  return number;
}

function parseKeyValue(value, flag) {
  const index = String(value).indexOf('=');
  if (index <= 0 || index === value.length - 1) {
    throw new ConfigError(`${flag} 需要 key=value: ${value}`);
  }
  return [value.slice(0, index), value.slice(index + 1)];
}

function parseArgs(argv) {
  const hasCommand = Boolean(argv[0] && !argv[0].startsWith('-'));
  const command = hasCommand ? argv[0] : 'run';
  const rest = hasCommand ? argv.slice(1) : argv;
  const known = new Set([
    'run', 'trend', 'record-campaign', 'seed', 'validate-workflows', 'local-ci',
  ]);
  if (!known.has(command)) throw new ConfigError(`未知命令: ${command}`);

  const options = {
    command,
    help: false,
    roles: null,
    toolchain: {},
    probes: null,
    fixture: {},
    out: null,
    history: null,
    noHistory: false,
    runId: null,
    timeoutMs: 120000,
    root: null,
    report: null,
    toolchainVersion: null,
    date: null,
    attempt: 0,
    salt: 'semantic-campaign',
    explicit: null,
  };
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === '-h' || token === '--help') {
      options.help = true;
      continue;
    }
    if (!token.startsWith('--')) throw new ConfigError(`未知位置参数: ${token}`);
    let flag = token;
    let value;
    const eq = token.indexOf('=');
    if (eq !== -1) {
      flag = token.slice(0, eq);
      value = token.slice(eq + 1);
    }
    const take = () => {
      if (value !== undefined) return value;
      if (index + 1 >= rest.length) throw new ConfigError(`${flag} 缺少参数值`);
      index += 1;
      return rest[index];
    };
    switch (flag) {
      case '--roles': options.roles = take(); break;
      case '--toolchain': {
        const [role, path] = parseKeyValue(take(), flag);
        if (!ROLE_ORDER.includes(role)) throw new ConfigError(`未知角色: ${role}`);
        options.toolchain[role] = path;
        break;
      }
      case '--probes': options.probes = take(); break;
      case '--fixture': {
        const [id, path] = parseKeyValue(take(), flag);
        getProbe(id);
        options.fixture[id] = path;
        break;
      }
      case '--out': options.out = take(); break;
      case '--history': options.history = take(); break;
      case '--no-history': options.noHistory = true; break;
      case '--run-id': options.runId = take(); break;
      case '--timeout-ms': options.timeoutMs = parsePositiveInt(take(), flag); break;
      case '--root': options.root = take(); break;
      case '--report': options.report = take(); break;
      case '--toolchain-version': options.toolchainVersion = take(); break;
      case '--date': options.date = take(); break;
      case '--attempt': options.attempt = parseSeed(take(), flag); break;
      case '--salt': options.salt = take(); break;
      case '--explicit': options.explicit = take(); break;
      default: throw new ConfigError(`未知选项: ${flag}`);
    }
  }
  return options;
}

function writeJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function compactStamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function createRunDirectory(outRoot, requestedId, now) {
  mkdirSync(outRoot, { recursive: true });
  if (requestedId) {
    const dir = join(outRoot, requestedId);
    if (existsSync(dir)) throw new ConfigError(`运行目录已存在，拒绝覆盖: ${dir}`);
    mkdirSync(dir);
    return { runId: requestedId, runDir: dir };
  }
  const stamp = compactStamp(now);
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const suffix = attempt === 0 ? '' : `-${attempt}`;
    const runId = `${stamp}-${process.pid}${suffix}`;
    const dir = join(outRoot, runId);
    if (!existsSync(dir)) {
      mkdirSync(dir);
      return { runId, runDir: dir };
    }
  }
  throw new Error(`无法创建唯一运行目录: ${outRoot}`);
}

function parseProbeSelection(value) {
  if (!value) return [...PROBES];
  const ids = String(value).split(',').map(item => item.trim()).filter(Boolean);
  if (ids.length === 0) throw new ConfigError('--probes 需要非空列表');
  return [...new Set(ids)].map(getProbe);
}

function toolchainSnapshot(role, record) {
  return {
    role,
    path: record.path,
    source: record.source ?? null,
    envVar: record.envVar ?? null,
    available: record.available,
    coreManifest: record.coreManifest,
    versions: record.versions,
    label: toolchainLabel(record),
    notes: record.notes,
    reason: record.reason,
  };
}

export async function runMatrix(options = {}, context = {}) {
  const repoRoot = resolve(context.root ?? options.root ?? SCRIPT_ROOT);
  const cwd = context.cwd ?? process.cwd();
  const env = context.env ?? process.env;
  const now = context.now ?? (() => new Date());
  const stderr = context.stderr ?? process.stderr;
  const roles = resolveRoleSelection(options.roles);
  const probes = parseProbeSelection(options.probes);
  const outRoot = resolve(cwd, options.out ?? join(repoRoot, 'out', 'semantic_matrix'));
  const historyPath = options.noHistory
    ? null
    : resolve(cwd, options.history ?? join(outRoot, 'history.jsonl'));
  const started = now();
  const startedAt = started.toISOString();
  const priorHistory = historyPath ? loadHistory(historyPath) : [];
  const { runId, runDir } = createRunDirectory(outRoot, options.runId ?? null, started);

  const toolchains = await detectToolchains({
    roles,
    paths: options.toolchain ?? {},
    env,
    timeoutMs: Math.min(options.timeoutMs ?? 120000, 30000),
  });

  stderr.write(`[semantic-matrix] run ${runId}; roles=${roles.join(',')} probes=${probes.map(p => p.id).join(',')}\n`);
  const roleResults = await Promise.all(roles.map(async role => {
    const toolchain = toolchains[role];
    stderr.write(`[semantic-matrix] ${role}: ${toolchainLabel(toolchain)} at ${toolchain.path ?? 'missing'}\n`);
    const results = await runProbesForRole({
      probes,
      role,
      toolchain,
      repoRoot,
      timeoutMs: options.timeoutMs ?? 120000,
      fixtureOverrides: options.fixture ?? {},
      env,
    });
    return results;
  }));

  function summarizePreviousConfigurations(configs) {
    const mainPrevious = configs
      .filter(item => item.group === 'main')
      .map(item => item.previousStatus);
    if (mainPrevious.length === 0 || mainPrevious.every(status => status === null)) return null;
    if (mainPrevious.some(status => status === 'inconclusive')) return 'inconclusive';
    const fixed = mainPrevious.filter(status => status === 'fixed').length;
    const unfixed = mainPrevious.filter(status => status === 'unfixed').length;
    if (fixed === mainPrevious.length) return 'fixed';
    if (unfixed === mainPrevious.length) return 'unfixed';
    if (fixed > 0 && unfixed > 0) return 'partial';
    return 'changed';
  }

  const results = [];
  const historyEntries = [];
  const recordedAt = new Date().toISOString();
  for (const roleResult of roleResults) {
    for (const result of roleResult) {
      if (Array.isArray(result.configurations)) {
        const finalConfigurations = [];
        let contextRegression = false;
        let hasInconclusive = result.rawStatus === 'inconclusive';
        const entries = [];
        for (const configuration of result.configurations) {
          const previousStatus = historyPath
            ? latestRawStatus(priorHistory, result.probe, result.role, {
                group: configuration.group,
                config: configuration.config,
              })
            : null;
          let status = configuration.rawStatus;
          let reason = configuration.reason;
          if (configuration.group === 'main' && status === 'unfixed' && previousStatus === 'fixed') {
            status = 'regression';
            reason = `regression-from-fixed: ${configuration.reason}`;
            contextRegression = true;
          }
          if (status === 'inconclusive') hasInconclusive = true;
          const finalConfiguration = {
            ...configuration,
            status,
            reason,
            previousStatus,
          };
          finalConfigurations.push(finalConfiguration);
          if (historyPath) {
            entries.push({
              kind: 'matrix-observation',
              recordedAt,
              runId,
              probe: result.probe,
              role: result.role,
              group: configuration.group,
              config: configuration.config,
              status,
              rawStatus: configuration.rawStatus,
              reason,
              exitCode: configuration.exitCode,
              toolchain: toolchainSnapshot(result.role, toolchains[result.role]),
            });
          }
        }
        let status = result.rawStatus;
        let reason = result.reason;
        if (contextRegression) {
          status = 'regression';
          reason = 'per-configuration regression-from-fixed';
        } else if (hasInconclusive) {
          status = 'inconclusive';
        }
        const finalResult = {
          ...result,
          configurations: finalConfigurations,
          status,
          reason,
          previousStatus: summarizePreviousConfigurations(finalConfigurations),
        };
        results.push(finalResult);
        historyEntries.push(...entries);
      } else {
        const previousStatus = historyPath
          ? latestRawStatus(priorHistory, result.probe, result.role)
          : null;
        let status = result.rawStatus;
        let finalReason = result.reason;
        if (status === 'unfixed' && previousStatus === 'fixed') {
          status = 'regression';
          finalReason = `regression-from-fixed: ${result.reason}`;
        }
        const finalResult = {
          ...result,
          status,
          reason: finalReason,
          previousStatus,
        };
        results.push(finalResult);
        if (historyPath) {
          historyEntries.push({
            kind: 'matrix-observation',
            recordedAt,
            runId,
            probe: result.probe,
            role: result.role,
            status,
            rawStatus: result.rawStatus,
            reason: finalReason,
            exitCode: result.exitCode,
            toolchain: toolchainSnapshot(result.role, toolchains[result.role]),
          });
        }
      }
    }
  }
  if (historyPath) appendHistory(historyPath, historyEntries);
  const history = historyPath ? loadHistory(historyPath) : priorHistory;
  const trend = computeTrend(history, new Date().toISOString());

  const statusCounts = {};
  for (const result of results) {
    statusCounts[result.status] = (statusCounts[result.status] ?? 0) + 1;
  }
  const byProbe = {};
  for (const probe of probes) {
    byProbe[probe.id] = {};
    for (const role of roles) {
      const result = results.find(item => item.probe === probe.id && item.role === role);
      byProbe[probe.id][role] = result ? {
        status: result.status,
        rawStatus: result.rawStatus,
        reason: result.reason,
        exitCode: result.exitCode,
        ...(result.configurations ? {
          counts: result.counts,
          configurations: Object.fromEntries(result.configurations.map(item => [
            `${item.group}:${item.config}`,
            {
              status: item.status,
              rawStatus: item.rawStatus,
              reason: item.reason,
              exitCode: item.exitCode,
            },
          ])),
        } : {}),
      } : null;
    }
  }
  const missingRoles = roles.filter(role => !toolchains[role]?.available);
  const missingFixtures = results
    .filter(result => result.reason === 'fixture-missing')
    .map(result => ({ probe: result.probe, fixture: result.fixture }));
  const regressions = [];
  for (const result of results) {
    if (Array.isArray(result.configurations)) {
      for (const configuration of result.configurations) {
        if (configuration.status === 'regression') {
          regressions.push({
            probe: result.probe,
            role: result.role,
            group: configuration.group,
            config: configuration.config,
            previousStatus: configuration.previousStatus,
          });
        }
      }
    } else if (result.status === 'regression') {
      regressions.push({
        probe: result.probe,
        role: result.role,
        previousStatus: result.previousStatus,
      });
    }
  }
  const incomplete = results
    .filter(result => result.status === 'inconclusive')
    .map(result => ({
      probe: result.probe,
      role: result.role,
      reason: result.reason,
      ...(result.configurations ? {
        configurations: result.configurations
          .filter(item => item.status === 'inconclusive')
          .map(item => ({ group: item.group, config: item.config, reason: item.reason })),
      } : {}),
    }));
  const ok = incomplete.length === 0 && regressions.length === 0 && missingRoles.length === 0;
  const finished = now();
  const report = {
    schemaVersion: 1,
    kind: 'semantic-matrix',
    runId,
    runDir,
    startedAt,
    finishedAt: finished.toISOString(),
    durationMs: finished.getTime() - started.getTime(),
    repoRoot,
    options: {
      roles,
      probes: probes.map(probe => probe.id),
      timeoutMs: options.timeoutMs ?? 120000,
      toolchains: options.toolchain ?? {},
      fixtures: options.fixture ?? {},
      history: historyPath,
    },
    probeDefinitions: probes.map(probe => ({
      id: probe.id,
      title: probe.title,
      fixture: options.fixture?.[probe.id] ?? probe.fixture,
      command: probe.command.join(' '),
      needsCore: probe.needsCore,
    })),
    toolchains: Object.fromEntries(roles.map(role => [role, toolchainSnapshot(role, toolchains[role])])),
    results,
    summary: {
      ok,
      statusCounts,
      incompleteCount: incomplete.length,
      regressionCount: regressions.length,
      missingRoles,
      missingFixtures,
      regressions,
      incomplete,
      byProbe,
      statusLegend: {
        fixed: '原缺陷签名消失且满足修复条件（#1416 需 8 个 main 配置输出 2 且 control 全通过）',
        unfixed: '仍命中已知缺陷签名或复现预期',
        partial: '#1416 仅部分配置修复（如 7/8 输出 2），不能算全修',
        spec_unclear: '#1413 规范未明确（字面量舍入差异），不报告为已证实 bug',
        regression: '历史记录逐配置从 fixed 变为 unfixed',
        changed: '可执行但输出/诊断不同于已知基线与修复条件',
        inconclusive: '缺工具链、缺 core manifest、缺样例、control 失败、超时或环境失败，不能报通过',
      },
    },
    trend: {
      historyPath,
      entries: trend.entries,
      regressions: trend.matrix.regressions.length,
      campaigns: trend.campaigns.count,
    },
    rerun: {
      command: `node scripts/semantic_matrix/index.mjs run --out ${JSON.stringify(outRoot)}` +
        (options.roles ? ` --roles ${roles.join(',')}` : '') +
        (options.probes ? ` --probes ${probes.map(probe => probe.id).join(',')}` : ''),
      historyPath,
      note: '每次 run 创建新目录；历史 trend.json/trend.md 也写入本次 run 目录',
    },
  };
  writeJson(join(runDir, 'report.json'), report);
  writeTrendFiles(runDir, trend);
  const completed = ok ? 'PASS' : (regressions.length > 0 ? 'REGRESSION' : 'INCOMPLETE');
  stderr.write(
    `[semantic-matrix] ${completed} statuses=${JSON.stringify(statusCounts)} ` +
    `report=${join(runDir, 'report.json')}\n`,
  );
  const exitCode = regressions.length > 0 ? 1 : (ok ? 0 : 3);
  return { report, trend, runDir, exitCode };
}

function handleTrend(options, context) {
  const root = resolve(context.root ?? options.root ?? SCRIPT_ROOT);
  const cwd = context.cwd ?? process.cwd();
  const historyPath = resolve(cwd, options.history ?? join(root, 'out', 'semantic_matrix', 'history.jsonl'));
  if (!existsSync(historyPath)) {
    throw new ConfigError(`历史文件不存在: ${historyPath}`);
  }
  const trend = computeTrend(loadHistory(historyPath), new Date().toISOString());
  let files = null;
  if (options.out) {
    files = writeTrendFiles(resolve(cwd, options.out), trend);
  }
  return { output: { ...trend, files }, exitCode: 0 };
}

function handleRecordCampaign(options, context) {
  const root = resolve(context.root ?? options.root ?? SCRIPT_ROOT);
  const cwd = context.cwd ?? process.cwd();
  if (!options.report) throw new ConfigError('record-campaign 需要 --report <report.json>');
  const reportPath = resolve(cwd, options.report);
  if (!existsSync(reportPath)) throw new ConfigError(`报告不存在: ${reportPath}`);
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (error) {
    throw new ConfigError(`无法解析报告 JSON: ${error.message}`);
  }
  const historyPath = resolve(cwd, options.history ?? join(root, 'out', 'semantic_matrix', 'history.jsonl'));
  const seed = options.explicit !== null
    ? parseSeed(options.explicit, '--explicit')
    : (Number.isFinite(report?.options?.seed) ? report.options.seed : null);
  const suites = Array.isArray(report?.suites)
    ? report.suites.map(suite => suite.suite ?? suite.name ?? 'unknown')
    : [];
  const entry = {
    kind: 'campaign',
    recordedAt: new Date().toISOString(),
    runId: report.runId ?? null,
    seed,
    toolchain: options.toolchainVersion,
    ok: report.ok === true,
    checks: Number.isFinite(report.checks) ? report.checks : 0,
    failures: Array.isArray(report.failures) ? report.failures.length : (Number(report.failures) || 0),
    suites,
  };
  appendHistory(historyPath, [entry]);
  const trend = computeTrend(loadHistory(historyPath), new Date().toISOString());
  let files = null;
  if (options.out) files = writeTrendFiles(resolve(cwd, options.out), trend);
  return { output: { recorded: entry, historyPath, files, trend }, exitCode: 0 };
}

function handleSeed(options, context) {
  const cwd = context.cwd ?? process.cwd();
  const result = rotateSeed({
    date: options.date ?? new Date().toISOString().slice(0, 10),
    attempt: options.attempt,
    salt: options.salt,
    explicit: options.explicit,
  });
  if (options.out) writeJson(resolve(cwd, options.out), result);
  return { output: result, exitCode: 0 };
}

function handleValidateWorkflows(options, context) {
  const root = resolve(context.root ?? options.root ?? SCRIPT_ROOT);
  const result = validateWorkflows(root);
  if (options.out) writeJson(resolve(context.cwd ?? process.cwd(), options.out), result);
  return { output: result, exitCode: result.ok ? 0 : 1 };
}

function handleLocalCi(options, context) {
  const root = resolve(context.root ?? options.root ?? SCRIPT_ROOT);
  const result = localCiCheck(root);
  if (options.out) writeJson(resolve(context.cwd ?? process.cwd(), options.out), result);
  return { output: result, exitCode: result.ok ? 0 : 1 };
}

export async function main(argv, context = {}) {
  const stdout = context.stdout ?? process.stdout;
  const stderr = context.stderr ?? process.stderr;
  try {
    const options = parseArgs(argv);
    if (options.help) {
      stdout.write(USAGE);
      return 0;
    }
    let outcome;
    if (options.command === 'run') {
      const result = await runMatrix(options, context);
      outcome = { output: result.report, exitCode: result.exitCode };
    } else if (options.command === 'trend') {
      outcome = handleTrend(options, context);
    } else if (options.command === 'record-campaign') {
      outcome = handleRecordCampaign(options, context);
    } else if (options.command === 'seed') {
      outcome = handleSeed(options, context);
    } else if (options.command === 'validate-workflows') {
      outcome = handleValidateWorkflows(options, context);
    } else if (options.command === 'local-ci') {
      outcome = handleLocalCi(options, context);
    } else {
      throw new ConfigError(`未知命令: ${options.command}`);
    }
    if (outcome.exitCode !== 0 && outcome.output?.errors) {
      stderr.write(`semantic-matrix: ${outcome.output.errors.join('; ')}\n`);
    }
    stdout.write(JSON.stringify(outcome.output, null, 2) + '\n');
    return outcome.exitCode;
  } catch (error) {
    if (
      error instanceof ConfigError ||
      error?.exitCode === 2 ||
      /^unknown (role|probe):/.test(error?.message ?? '')
    ) {
      stderr.write(`semantic-matrix: ${error.message}\n`);
      return 2;
    }
    stderr.write(`semantic-matrix: ${error?.stack ?? error?.message ?? String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
