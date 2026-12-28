#!/usr/bin/env node
// Unify the legacy semantic probes script and the generated semantic probe suites.
// The legacy suite always runs its fixed eight configurations; targets/modes only
// filter the generated suites (numeric, strings, expr, typed, stdlib, coverage).

import { spawn } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GENERATION_LIMITS as EXPR_GENERATION_LIMITS } from '../regressions/semantic_probes/expr/generator.mjs';

export const SCHEMA_VERSION = 1;
export const TARGETS = ['wasm', 'wasm-gc', 'js', 'native'];
export const MODES = ['debug', 'release'];
export const SUITES = [
  'legacy',
  'numeric',
  'strings',
  'expr',
  'typed',
  'stdlib',
  'coverage',
];
export const GENERATED_SUITES = [
  'numeric',
  'strings',
  'expr',
  'typed',
  'stdlib',
  'coverage',
];
export const COUNT_DEPTH_SUITES = ['expr', 'typed', 'stdlib', 'coverage'];
export const STDLIB_CATEGORY_COUNT = 10;
export const STDLIB_COUNT_MAX = 32;
export const TYPED_COUNT_MAX = 128;
const SUITE_CORPUS_DIRS = new Set(['typed', 'stdlib', 'coverage']);
const SUITE_ALIASES = new Map([['probes', 'legacy']]);
const LEGACY_FIXED_CONFIGURATIONS = TARGETS.length * MODES.length;
const DEFAULT_CORPUS_REL = ['out', 'semantic_probes_corpus'];
const TRACKED_EXPR_HISTORY_REL = ['regressions', 'semantic_probes', 'expr', 'corpus'];
const TRIAGE_MODULE_REL = 'regressions/semantic_probes/triage/index.mjs';
const DEFAULT_TRIAGE_STORE_REL = ['out', 'semantic_probes_triage'];
const METRIC_FIELDS = [
  'planned',
  'generated',
  'compiled',
  'executed',
  'verified',
  'errors',
  'mismatched',
  'compile_failed',
  'inconclusive',
  'spec_unclear',
  'specUnclear',
  'spec_unclear_observations',
];
const CANONICAL_METRIC_FIELDS = [
  'planned',
  'generated',
  'compiled',
  'executed',
  'verified',
  'mismatched',
  'compile_failed',
  'errors',
  'inconclusive',
  'spec_unclear',
  'spec_unclear_observations',
];
const METRIC_UNITS = {
  planned: 'observation_rows',
  generated: 'observation_rows',
  verified: 'observation_rows',
  mismatched: 'observation_rows',
  spec_unclear_observations: 'observation_rows',
  compiled: 'configurations',
  executed: 'configurations',
  compile_failed: 'configurations',
  errors: 'failure_entries',
  inconclusive: 'cases',
  spec_unclear: 'cases',
  specUnclear: 'cases',
};

function metricUnitsForSuite(suite) {
  const units = { ...METRIC_UNITS };
  if (suite === 'coverage') {
    // coverage.metrics 的 7 字段里 compiled/executed 是观测行；compile_failed 是配置数。
    units.compiled = 'observation_rows';
    units.executed = 'observation_rows';
    units.compile_failed = 'configurations';
  }
  return units;
}

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_ROOT = resolve(dirname(SCRIPT_PATH), '..');

const USAGE = `用法:
  node scripts/semantic_campaign.mjs [选项]
  ./run.sh semantic-probes [选项]

套件 (--suite，可重复或用逗号分隔):
  all                     运行 legacy + numeric + strings + expr + typed + stdlib + coverage (默认)
  legacy                  旧 scripts/test_semantic_probes.mjs，固定 8 个配置
  numeric|strings         独立模块 regressions/semantic_probes/<suite>/index.mjs
  expr|typed|stdlib|coverage
                          独立模块 regressions/semantic_probes/<suite>/index.mjs
  probes                  legacy 的别名

选项:
  --suite <列表>          选择套件；支持 all,legacy,probes,numeric,strings,expr,typed,stdlib,coverage
  --seed <uint32>         基础种子，默认 1；相同种子可复现轮次种子
  --count <正整数>        目标总用例数，默认 100；expr 上限 ${EXPR_GENERATION_LIMITS.count}，
                          typed 上限 ${TYPED_COUNT_MAX}；stdlib 按每类 Math.ceil(count/${STDLIB_CATEGORY_COUNT}) 传入
                          （每类 1..${STDLIB_COUNT_MAX}，对应目标总数 1..${STDLIB_CATEGORY_COUNT * STDLIB_COUNT_MAX}）
  --depth <正整数>        生成深度，默认 4；expr 上限 ${EXPR_GENERATION_LIMITS.depth}
  --duration <秒>         仅 expr：连续多轮的时间预算，0 表示单轮，默认 0
  --rounds <正整数>       仅 expr：最多轮数；未指定时按 duration 或无时间时 1 轮
  --targets <列表>        生成套件的目标，默认 wasm,wasm-gc,js,native
  --modes <列表>          生成套件的构建模式，默认 debug,release
  --corpus <目录>         可写语料绝对目录，默认 out/semantic_probes_corpus（不存在则创建）；
                          typed/stdlib/coverage 使用 <目录>/<suite>，expr 直接使用 <目录>
  --out <目录>            隔离报告根目录，默认 <repo>/out/semantic_campaign
  --triage-store <目录>   triage 持久目录；也可用 MBTFUZZ_TRIAGE_STORE /
                          SEMANTIC_TRIAGE_STORE / TRIAGE_STORE，默认 out/semantic_probes_triage
  --run-id <id>           指定本次运行目录名；默认自动生成且不覆盖已有目录
  --no-emi                仅 expr：关闭等价模输入（EMI）变体
  --emi-poison <模式>     仅 expr：EMI 毒化 auto（默认）、trap、value
  -h, --help              显示帮助

说明:
  expr 校验 --count/--depth 上限，typed 选择时校验 --count <= ${TYPED_COUNT_MAX}，stdlib 选择时
  校验 Math.ceil(--count/${STDLIB_CATEGORY_COUNT}) <= ${STDLIB_COUNT_MAX}；未选择对应套件不受该上限限制。
  typed/stdlib/coverage 各单轮，corpus 分别传 <corpus>/<suite> 并携带各自 case.json 协议；
  expr 继续使用 <corpus> 原路径。numeric/strings 不接收 count/depth。
  expr 默认生成 EMI 变体（E 行，期望与同输入的 R 行相同）；--no-emi 关闭。
  all 运行时 coverage 传 requireCompilerCoverage:false，缺失外部覆盖显式标 unknown
  且不计为已跟踪；单独 --suite coverage 保持严格校验。
  legacy 套件固定运行 wasm/wasm-gc/js/native 的 debug 和 release 共 8 个配置，
  不能按 --targets 或 --modes 筛选；传入非默认筛选且包含 legacy 会直接报错。
  每次运行在运行目录写 report.json 和统一 metrics.json；报告后调用可选的
  regressions/semantic_probes/triage/index.mjs#triageReport，持久化到
  out/semantic_probes_triage。

退出码:
  0  全部通过
  1  任一检查失败、模块异常或结果格式无效
  2  参数错误或配置冲突
`;

class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
    this.exitCode = 2;
  }
}

function parseCsv(value, flag) {
  const items = String(value)
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
  if (items.length === 0) {
    throw new ConfigError(`${flag} 需要非空列表`);
  }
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

function parseDuration(value) {
  if (!/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value)) {
    throw new ConfigError(`--duration 需要非负秒数: ${value}`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw new ConfigError(`--duration 需要非负秒数: ${value}`);
  }
  return number;
}

function prepareCorpus({ root, cwd, rawCorpus, suites }) {
  const history = {
    enabled: suites.includes('expr'),
    source: null,
    imported: [],
    skipped: 0,
  };
  if (rawCorpus !== null) {
    const corpus = resolve(cwd, rawCorpus);
    let corpusStat;
    try {
      corpusStat = statSync(corpus);
    } catch {
      throw new ConfigError(`语料目录不存在: ${corpus}`);
    }
    if (!corpusStat.isDirectory()) {
      throw new ConfigError(`--corpus 不是目录: ${corpus}`);
    }
    return { corpus, explicit: true, history };
  }

  const corpus = resolve(root, ...DEFAULT_CORPUS_REL);
  const needsCorpus = suites.some(suite => suite !== 'legacy');
  if (!needsCorpus) {
    return { corpus, explicit: false, history };
  }
  let corpusStat = null;
  try {
    corpusStat = statSync(corpus);
  } catch {
    corpusStat = null;
  }
  if (corpusStat && !corpusStat.isDirectory()) {
    throw new ConfigError(`默认语料路径不是目录: ${corpus}`);
  }
  if (!corpusStat) mkdirSync(corpus, { recursive: true });

  const historyDir = resolve(root, ...TRACKED_EXPR_HISTORY_REL);
  if (history.enabled && existsSync(historyDir)) {
    const historyStat = statSync(historyDir);
    if (!historyStat.isDirectory()) {
      throw new ConfigError(`版本控制历史语料不是目录: ${historyDir}`);
    }
    history.source = relativePath(root, historyDir);
    for (const entry of readdirSync(historyDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sourceDir = join(historyDir, entry.name);
      if (!existsSync(join(sourceDir, 'case.json'))) continue;
      const destination = join(corpus, entry.name);
      if (existsSync(destination)) {
        history.skipped += 1;
        continue;
      }
      cpSync(sourceDir, destination, { recursive: true });
      history.imported.push(entry.name);
    }
  }
  return { corpus, explicit: false, history };
}

export function parseArgs(argv, context = {}) {
  const root = context.root ?? SCRIPT_ROOT;
  const cwd = context.cwd ?? process.cwd();
  const raw = {
    help: false,
    suites: [],
    targets: null,
    modes: null,
    seed: 1,
    count: 100,
    depth: 4,
    durationSeconds: 0,
    rounds: null,
    corpus: null,
    out: null,
    triageStore: null,
    runId: null,
    emi: true,
    emiPoison: 'auto',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      raw.help = true;
      continue;
    }
    if (!token.startsWith('--')) {
      throw new ConfigError(`未知位置参数: ${token}`);
    }
    let flag = token;
    let value;
    const eq = token.indexOf('=');
    if (eq !== -1) {
      flag = token.slice(0, eq);
      value = token.slice(eq + 1);
    }
    const takeValue = () => {
      if (value !== undefined) return value;
      if (i + 1 >= argv.length) {
        throw new ConfigError(`${flag} 缺少参数值`);
      }
      i += 1;
      return argv[i];
    };

    switch (flag) {
      case '--suite':
        raw.suites.push(...parseCsv(takeValue(), flag));
        break;
      case '--seed':
        raw.seed = parseInteger(takeValue(), flag, { min: 0, max: 0xffffffff });
        break;
      case '--count':
        raw.count = parseInteger(takeValue(), flag, { min: 1 });
        break;
      case '--depth':
        raw.depth = parseInteger(takeValue(), flag, { min: 1 });
        break;
      case '--duration':
        raw.durationSeconds = parseDuration(takeValue());
        break;
      case '--rounds':
        raw.rounds = parseInteger(takeValue(), flag, { min: 1 });
        break;
      case '--targets':
        raw.targets = parseCsv(takeValue(), flag);
        break;
      case '--modes':
        raw.modes = parseCsv(takeValue(), flag);
        break;
      case '--corpus':
        raw.corpus = takeValue();
        if (raw.corpus.length === 0) throw new ConfigError('--corpus 不能为空');
        break;
      case '--out':
        raw.out = takeValue();
        if (raw.out.length === 0) throw new ConfigError('--out 不能为空');
        break;
      case '--triage-store':
        raw.triageStore = takeValue();
        if (raw.triageStore.length === 0) {
          throw new ConfigError('--triage-store 不能为空');
        }
        break;
      case '--run-id':
        raw.runId = takeValue();
        if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(raw.runId)) {
          throw new ConfigError(`--run-id 格式无效: ${raw.runId}`);
        }
        break;
      case '--no-emi':
        raw.emi = false;
        break;
      case '--emi-poison':
        raw.emiPoison = takeValue();
        if (!['auto', 'trap', 'value'].includes(raw.emiPoison)) {
          throw new ConfigError(`--emi-poison 必须是 auto、trap 或 value: ${raw.emiPoison}`);
        }
        break;
      default:
        throw new ConfigError(`未知选项: ${flag}（使用 --help 查看用法）`);
    }
  }

  if (raw.help) return { help: true };

  let requestedSuites = raw.suites.length > 0 ? raw.suites : ['all'];
  const requestedAll =
    raw.suites.length === 0 ||
    raw.suites.some(item => item.toLowerCase() === 'all');
  const expanded = [];
  for (const item of requestedSuites) {
    const lower = item.toLowerCase();
    if (lower === 'all') {
      for (const suite of SUITES) expanded.push(suite);
    } else {
      const canonical = SUITE_ALIASES.get(lower) ?? lower;
      if (!SUITES.includes(canonical)) {
        throw new ConfigError(
          `未知 suite: ${item}（可用: all,legacy,probes,${GENERATED_SUITES.join(',')}）`,
        );
      }
      expanded.push(canonical);
    }
  }
  const suites = [...new Set(expanded)];

  if (suites.includes('expr')) {
    if (raw.count > EXPR_GENERATION_LIMITS.count) {
      throw new ConfigError(
        `--count ${raw.count} 超过 expr 上限 ${EXPR_GENERATION_LIMITS.count}`,
      );
    }
    if (raw.depth > EXPR_GENERATION_LIMITS.depth) {
      throw new ConfigError(
        `--depth ${raw.depth} 超过 expr 上限 ${EXPR_GENERATION_LIMITS.depth}`,
      );
    }
  }
  if (suites.includes('typed') && raw.count > TYPED_COUNT_MAX) {
    throw new ConfigError(
      `--count ${raw.count} 超过 typed 上限 ${TYPED_COUNT_MAX}`,
    );
  }
  const stdlibCount = Math.ceil(raw.count / STDLIB_CATEGORY_COUNT);
  if (suites.includes('stdlib') && stdlibCount > STDLIB_COUNT_MAX) {
    throw new ConfigError(
      `--count ${raw.count} 使 stdlib 每类数量 ${stdlibCount} 超过上限 ${STDLIB_COUNT_MAX}`,
    );
  }

  const normalizeChoiceList = (items, allowed, flag) => {
    const out = [];
    for (const item of items) {
      const lower = item.toLowerCase();
      if (!allowed.includes(lower)) {
        throw new ConfigError(`未知 ${flag}: ${item}（可用: ${allowed.join(',')}）`);
      }
      if (!out.includes(lower)) out.push(lower);
    }
    return out;
  };

  const targets = normalizeChoiceList(
    raw.targets ?? TARGETS,
    TARGETS,
    '--targets',
  );
  const modes = normalizeChoiceList(raw.modes ?? MODES, MODES, '--modes');
  const targetsSpecified = raw.targets !== null;
  const modesSpecified = raw.modes !== null;

  const sameList = (a, b) =>
    a.length === b.length && a.every((item, index) => item === b[index]);
  if (
    suites.includes('legacy') &&
    ((targetsSpecified && !sameList(targets, TARGETS)) ||
      (modesSpecified && !sameList(modes, MODES)))
  ) {
    throw new ConfigError(
      'legacy 套件固定运行 4 个后端 × debug/release 共 8 个配置，不能按 --targets/--modes 筛选；' +
        `请去掉筛选参数，或只选择 ${GENERATED_SUITES.join('/')} 套件`,
    );
  }

  const outRoot = resolve(cwd, raw.out ?? join(root, 'out', 'semantic_campaign'));
  const preparedCorpus = prepareCorpus({
    root,
    cwd,
    rawCorpus: raw.corpus,
    suites,
  });
  const durationMs = Math.round(raw.durationSeconds * 1000);

  const env = context.env ?? process.env;
  const envTriageStore = [
    env.MBTFUZZ_TRIAGE_STORE,
    env.SEMANTIC_TRIAGE_STORE,
    env.TRIAGE_STORE,
  ].find(value => typeof value === 'string' && value.trim().length > 0);
  let triageStore = resolve(root, ...DEFAULT_TRIAGE_STORE_REL);
  let triageStoreSource = 'default';
  if (raw.triageStore !== null) {
    triageStore = resolve(cwd, raw.triageStore);
    triageStoreSource = 'cli';
  } else if (envTriageStore) {
    triageStore = resolve(cwd, envTriageStore.trim());
    triageStoreSource = 'env';
  }
  let triageStoreExplicit = triageStoreSource !== 'default';
  if (triageStoreExplicit) {
    try {
      const stat = statSync(triageStore);
      if (!stat.isDirectory()) {
        throw new ConfigError(`triage 持久路径不是目录: ${triageStore}`);
      }
    } catch (error) {
      if (error instanceof ConfigError) throw error;
      if (error?.code !== 'ENOENT') throw error;
    }
  }

  return {
    help: false,
    root,
    cwd,
    suites,
    seed: raw.seed,
    count: raw.count,
    depth: raw.depth,
    durationSeconds: raw.durationSeconds,
    durationMs,
    rounds: raw.rounds,
    targets,
    modes,
    targetsSpecified,
    modesSpecified,
    corpus: preparedCorpus.corpus,
    corpusExplicit: preparedCorpus.explicit,
    corpusHistory: preparedCorpus.history,
    outRoot,
    triageStore,
    triageStoreExplicit,
    triageStoreSource,
    requestedAll,
    stdlibCount,
    runId: raw.runId,
    emi: raw.emi,
    emiPoison: raw.emiPoison,
  };
}

export function deriveSeed(baseSeed, suite, round) {
  const text = `${baseSeed}:${suite}:${round}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function safeJsonText(value) {
  const ancestors = [];
  try {
    return (
      JSON.stringify(
        value,
        function replacer(key, val) {
          if (typeof val === 'bigint') return val.toString();
          if (val instanceof Error) {
            return { name: val.name, message: val.message, stack: val.stack };
          }
          while (
            ancestors.length > 0 &&
            ancestors[ancestors.length - 1] !== this
          ) {
            ancestors.pop();
          }
          if (val && typeof val === 'object') {
            if (ancestors.includes(val)) return '[Circular]';
            ancestors.push(val);
          }
          return val;
        },
        2,
      ) + '\n'
    );
  } catch (error) {
    return (
      JSON.stringify(
        { serializationError: String(error?.message ?? error) },
        null,
        2,
      ) + '\n'
    );
  }
}

function writeJson(filePath, value) {
  writeFileSync(filePath, safeJsonText(value), 'utf8');
}

function errorText(error) {
  if (!error) return 'unknown error';
  if (typeof error === 'string') return error;
  return String(error.message ?? error);
}

function errorRecord(error) {
  const record = { error: errorText(error) };
  if (error && typeof error === 'object' && error.stack) {
    record.stack = String(error.stack);
  }
  return record;
}

function metricCount(value) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < 0
  ) {
    return null;
  }
  return value;
}

function extractModuleMetrics(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  let any = false;
  for (const field of METRIC_FIELDS) {
    if (!Object.hasOwn(raw, field)) continue;
    const value = metricCount(raw[field]);
    if (value === null) continue;
    const canonical = field === 'specUnclear' ? 'spec_unclear' : field;
    if (canonical === 'spec_unclear' && Object.hasOwn(out, canonical)) continue;
    out[canonical] = value;
    any = true;
  }
  return any ? out : null;
}

function addModuleMetrics(total, next) {
  if (!next) return total;
  const out = total ? { ...total } : {};
  for (const [field, value] of Object.entries(next)) {
    if (metricCount(value) === null) continue;
    out[field] = (out[field] ?? 0) + value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function extractConfigurations(source) {
  if (!source || typeof source !== 'object') return null;
  const configs = source.configs ?? source.configurations;
  if (!configs || typeof configs !== 'object' || Array.isArray(configs)) {
    return null;
  }
  const planned = metricCount(
    Object.hasOwn(configs, 'total') ? configs.total : configs.planned,
  );
  const passed = metricCount(configs.passed);
  const failed = metricCount(configs.failed);
  if (planned === null && passed === null && failed === null) return null;
  return { planned, passed, failed };
}

function addConfigurations(total, next) {
  if (!next) return total;
  const out = total ? { ...total } : { planned: null, passed: null, failed: null };
  for (const field of ['planned', 'passed', 'failed']) {
    if (next[field] === null || next[field] === undefined) continue;
    out[field] = (out[field] ?? 0) + next[field];
  }
  return out;
}

function extractSpecUnclear(source) {
  if (!source || typeof source !== 'object') return null;
  const countValue = metricCount(source.counts?.specUnclear);
  if (countValue !== null) return countValue;
  if (Array.isArray(source.specUnclear)) return source.specUnclear.length;
  return metricCount(source.specUnclear);
}

function deriveExprVerifiedFromDetails(details) {
  if (!Array.isArray(details) || details.length === 0) return null;
  let verified = 0;
  for (const detail of details) {
    if (!detail || typeof detail !== 'object') return null;
    if (detail.executionError) continue;
    if (detail.ok === true) {
      const checks = metricCount(detail.checks);
      const failures =
        detail.failures === undefined ? 0 : metricCount(detail.failures);
      if (checks === null || failures === null) return null;
      verified += Math.max(0, checks - failures);
    } else if (detail.ok === false) {
      // 失败配置不新增已验证；保守地整体按 0 计。
      continue;
    } else {
      return null;
    }
  }
  return verified;
}

function deriveRunShapeMetrics(source, options = {}) {
  const runs = Array.isArray(source?.runs) ? source.runs : null;
  let plannedSum = 0;
  let plannedKnown = 0;
  let plannedUnknown = 0;
  let verifiedSum = 0;
  let executedRuns = 0;
  let recognizedRuns = 0;
  let unusableRecognized = 0;
  let verifiedUnknown = false;
  let specObsSum = 0;
  let specObsKnown = 0;

  if (runs) {
    for (const run of runs) {
      if (!run || typeof run !== 'object') {
        plannedUnknown += 1;
        continue;
      }
      const hasError = Object.hasOwn(run, 'error') && Boolean(run.error);
      const hasResult = Object.hasOwn(run, 'result');
      const hasFlatCounts =
        Object.hasOwn(run, 'counts') &&
        run.counts &&
        typeof run.counts === 'object';
      if (!hasError && !hasResult && !hasFlatCounts) {
        plannedUnknown += 1;
        continue;
      }
      recognizedRuns += 1;
      if (hasError) {
        unusableRecognized += 1;
        plannedUnknown += 1;
        continue;
      }
      const result = run.result;
      const counts = hasFlatCounts
        ? run.counts
        : result && typeof result === 'object'
          ? result.counts
          : null;
      if (!counts || typeof counts !== 'object') {
        unusableRecognized += 1;
        plannedUnknown += 1;
        verifiedUnknown = true;
        continue;
      }
      executedRuns += 1;
      const expected = metricCount(counts.expected);
      if (expected !== null) {
        plannedSum += expected;
        plannedKnown += 1;
      } else {
        plannedUnknown += 1;
      }
      const passed = metricCount(counts.passed);
      if (passed !== null) verifiedSum += passed;
      else verifiedUnknown = true;
      const specUnclear = metricCount(counts.specUnclear);
      if (specUnclear !== null) {
        specObsSum += specUnclear;
        specObsKnown += 1;
      }
    }
  }

  let planned = null;
  if (
    runs &&
    runs.length > 0 &&
    plannedUnknown === 0 &&
    plannedKnown === runs.length
  ) {
    planned = plannedSum;
  } else {
    const perConfig =
      metricCount(options.checksPerConfig) ??
      metricCount(source?.checksPerConfig) ??
      metricCount(options.expectedRecordsPerRun) ??
      metricCount(source?.expectedRecordsPerRun);
    if (runs && runs.length > 0 && perConfig !== null) {
      planned = perConfig * runs.length;
    } else if (metricCount(options.checks) !== null) {
      planned = metricCount(options.checks);
    } else if (metricCount(source?.checks) !== null) {
      planned = metricCount(source.checks);
    }
  }

  let verified = null;
  if (runs && runs.length > 0) {
    if (verifiedUnknown) verified = null;
    else if (executedRuns > 0) verified = verifiedSum;
    else if (recognizedRuns > 0 && unusableRecognized === recognizedRuns) {
      verified = 0;
    }
  }

  return {
    planned,
    verified,
    specUnclearObservations: runs && specObsKnown > 0 ? specObsSum : null,
  };
}

function deriveShapeMetrics(suite, source, options = {}) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return null;
  }
  const hasRuns = Array.isArray(source.runs) && source.runs.length > 0;
  const hasConfigs =
    Boolean(source.configs) && typeof source.configs === 'object';
  const moduleMetrics =
    source.metrics && typeof source.metrics === 'object' && !Array.isArray(source.metrics)
      ? source.metrics
      : null;
  if (suite === 'numeric') {
    if (
      !hasRuns &&
      !hasConfigs &&
      metricCount(source.checksPerConfig) === null &&
      metricCount(source.passedChecks) === null &&
      metricCount(source.uniqueChecks) === null
    ) {
      return null;
    }
  } else if (suite === 'strings') {
    if (
      !hasRuns &&
      !hasConfigs &&
      metricCount(source.checksPassed) === null &&
      metricCount(source.expectedRecordsPerRun) === null
    ) {
      return null;
    }
  } else if (suite === 'expr') {
    if (
      !hasConfigs &&
      metricCount(source.expectedRows) === null &&
      metricCount(source.cases) === null
    ) {
      return null;
    }
  } else if (suite === 'legacy') {
    if (
      !hasRuns &&
      !hasConfigs &&
      metricCount(source.expectedRecordsPerRun) === null
    ) {
      return null;
    }
  } else if (suite === 'typed') {
    if (
      !hasRuns &&
      !hasConfigs &&
      !moduleMetrics &&
      metricCount(source.expectedRows) === null
    ) {
      return null;
    }
  } else if (suite === 'stdlib') {
    if (
      !hasRuns &&
      !hasConfigs &&
      !moduleMetrics &&
      metricCount(source.expectedRows) === null
    ) {
      return null;
    }
  } else if (suite === 'coverage') {
    if (!hasRuns && !hasConfigs && !moduleMetrics && !source.coverage) {
      return null;
    }
  } else if (!hasRuns && !hasConfigs) {
    return null;
  }

  const runShape = deriveRunShapeMetrics(source, options);
  const fields = {
    planned: runShape?.planned ?? null,
    generated: null,
    compiled: null,
    executed: null,
    verified: runShape?.verified ?? null,
    mismatched: null,
    compile_failed: null,
    errors: Array.isArray(source.failures) ? source.failures.length : null,
    inconclusive: null,
    spec_unclear: extractSpecUnclear(source),
    spec_unclear_observations: runShape?.specUnclearObservations ?? null,
  };
  let configurations = extractConfigurations(source) ?? options.configurations ?? null;

  if (suite === 'legacy') {
    const categories = [
      'numericMismatch',
      'textMismatch',
      'missing',
      'duplicate',
      'malformed',
      'unknown',
      'runErrors',
    ];
    let errors = 0;
    let any = false;
    for (const key of categories) {
      if (!Object.hasOwn(source, key)) continue;
      if (Array.isArray(source[key])) {
        errors += source[key].length;
        any = true;
      } else {
        const count = metricCount(source[key]);
        if (count !== null) {
          errors += count;
          any = true;
        }
      }
    }
    if (any) fields.errors = errors;
  } else if (suite === 'numeric') {
    if (fields.planned === null) {
      fields.planned = metricCount(source.checks) ?? null;
    }
    if (Array.isArray(source.numericFailures)) {
      fields.mismatched = source.numericFailures.length;
    }
    if (fields.inconclusive === null) {
      if (Array.isArray(source.ambiguities)) {
        fields.inconclusive = source.ambiguities.length;
      } else {
        const count = metricCount(source.observations?.ambiguityCount);
        if (count !== null) fields.inconclusive = count;
      }
    }
  } else if (suite === 'strings') {
    if (fields.planned === null) {
      fields.planned = metricCount(source.checks) ?? null;
    }
  } else if (suite === 'expr') {
    if (fields.planned === null) {
      fields.planned = metricCount(source.expectedRows) ?? null;
    }
    if (fields.planned === null) {
      fields.planned = metricCount(source.checks) ?? null;
    }
    if (fields.verified === null) {
      fields.verified = deriveExprVerifiedFromDetails(source.configs?.details);
    }
    if (Array.isArray(source.failures)) {
      fields.mismatched = source.failures.filter(
        item =>
          item &&
          (item.kind === 'value_mismatch' || item.category === 'value_mismatch'),
      ).length;
    }
  } else if (suite === 'typed') {
    if (moduleMetrics) {
      if (fields.verified === null) {
        fields.verified = metricCount(moduleMetrics.verifiedRows);
      }
      if (fields.planned === null) {
        fields.planned =
          metricCount(moduleMetrics.totalExpectedRows) ??
          metricCount(source.expectedRows);
      }
      if (
        fields.errors === null &&
        metricCount(moduleMetrics.failureCount) !== null
      ) {
        fields.errors = metricCount(moduleMetrics.failureCount);
      }
    }
    if (
      fields.planned === null &&
      configurations &&
      metricCount(source.expectedRowsPerConfig) !== null &&
      configurations.planned !== null
    ) {
      fields.planned =
        metricCount(source.expectedRowsPerConfig) * configurations.planned;
    }
    if (fields.verified === null && Array.isArray(source.configs?.details)) {
      fields.verified = deriveExprVerifiedFromDetails(source.configs.details);
    }
  } else if (suite === 'stdlib') {
    if (moduleMetrics) {
      if (fields.verified === null) {
        fields.verified = metricCount(moduleMetrics.checksCompleted);
      }
      if (fields.planned === null) {
        fields.planned =
          metricCount(moduleMetrics.expectedChecks) ??
          metricCount(source.expectedRows);
      }
    }
    if (fields.planned === null) {
      fields.planned = metricCount(source.expectedRows) ?? null;
    }
    if (fields.verified === null && Array.isArray(source.configs?.details)) {
      fields.verified = deriveExprVerifiedFromDetails(source.configs.details);
    }
  } else if (suite === 'coverage') {
    if (moduleMetrics) {
      if (fields.verified === null) {
        fields.verified =
          metricCount(moduleMetrics.verified) ??
          metricCount(moduleMetrics.coverage?.verifiedBehavior?.verifiedRows);
      }
      if (fields.planned === null) {
        fields.planned =
          metricCount(moduleMetrics.generated) ??
          metricCount(moduleMetrics.coverage?.verifiedBehavior?.generatedRows);
      }
      if (fields.inconclusive === null) {
        fields.inconclusive = metricCount(moduleMetrics.inconclusive);
      }
    }
    const verifiedBehavior =
      (moduleMetrics?.coverage ?? source.coverage)?.verifiedBehavior;
    if (!configurations && verifiedBehavior && typeof verifiedBehavior === 'object') {
      const planned = metricCount(verifiedBehavior.totalConfigs);
      const passed = metricCount(verifiedBehavior.passed);
      const failed = metricCount(verifiedBehavior.failed);
      if (planned !== null || passed !== null || failed !== null) {
        configurations = { planned, passed, failed };
      }
    }
  }

  if (fields.generated === null && fields.planned !== null) {
    fields.generated = fields.planned;
  }
  return { fields, configurations };
}

function mergeRoundMetrics(suite, explicit, derived) {
  const hasExplicit = explicit !== null && explicit !== undefined;
  if (!hasExplicit && !derived) {
    return { fields: null, configurations: null };
  }
  const fields = {};
  for (const field of CANONICAL_METRIC_FIELDS) {
    let value = null;
    if (hasExplicit && Object.hasOwn(explicit, field)) value = explicit[field];
    if (
      value === null &&
      derived?.fields &&
      !(hasExplicit && suite === 'expr' && field === 'verified')
    ) {
      const derivedValue = derived.fields[field];
      if (derivedValue !== null && derivedValue !== undefined) {
        value = derivedValue;
      }
    }
    if (value !== null && value !== undefined) fields[field] = value;
  }
  if (hasExplicit) {
    if (Object.hasOwn(explicit, 'planned')) {
      fields.planned = explicit.planned;
    } else if (Object.hasOwn(explicit, 'generated')) {
      fields.planned = explicit.generated;
    }
  }
  if (suite === 'typed' && metricCount(derived?.fields?.verified) !== null) {
    fields.verified = derived.fields.verified;
  }
  if (suite === 'stdlib' && metricCount(derived?.fields?.verified) !== null) {
    fields.verified = derived.fields.verified;
  }
  if (suite === 'expr') {
    if (fields.planned === undefined && fields.generated !== undefined) {
      fields.planned = fields.generated;
    }
    if (fields.generated === undefined && fields.planned !== undefined) {
      fields.generated = fields.planned;
    }
    if (fields.verified !== undefined) {
      if (
        (fields.compiled !== undefined && fields.compiled === 0) ||
        (fields.executed !== undefined && fields.executed === 0)
      ) {
        fields.verified = 0;
      } else if (
        fields.generated !== undefined &&
        fields.verified > fields.generated
      ) {
        delete fields.verified;
      }
    }
  }
  if (suite === 'coverage' && fields.verified !== undefined) {
    if (
      (fields.compiled !== undefined && fields.compiled === 0) ||
      (fields.executed !== undefined && fields.executed === 0)
    ) {
      fields.verified = 0;
    } else if (
      fields.generated !== undefined &&
      fields.verified > fields.generated
    ) {
      delete fields.verified;
    }
  }
  if (
    suite !== 'expr' &&
    fields.verified !== undefined &&
    fields.planned !== undefined &&
    fields.verified > fields.planned
  ) {
    delete fields.verified;
  }
  return {
    fields: Object.keys(fields).length > 0 ? fields : null,
    configurations: derived?.configurations ?? null,
  };
}

function normalizeSuiteMetrics(
  suiteResult,
  rawMetrics = null,
  configurations = null,
) {
  const raw = rawMetrics ?? null;
  const pick = (...fields) => {
    if (!raw) return null;
    for (const field of fields) {
      if (!Object.hasOwn(raw, field)) continue;
      const value = metricCount(raw[field]);
      if (value !== null) return value;
    }
    return null;
  };
  const generated = pick('generated');
  const compiled = pick('compiled');
  const executed = pick('executed');
  const verified = pick('verified');
  const mismatched = pick('mismatched');
  const compileFailed = pick('compile_failed');
  const inconclusive = pick('inconclusive');
  const specUnclear = pick('spec_unclear');
  const specUnclearObservations = pick('spec_unclear_observations');
  let planned = pick('planned', 'generated');
  let errors = pick('errors');
  if (errors === null && (mismatched !== null || compileFailed !== null)) {
    errors = (mismatched ?? 0) + (compileFailed ?? 0);
  }
  if (
    planned === null &&
    suiteResult?.suite === 'legacy' &&
    metricCount(suiteResult.plannedChecks) !== null
  ) {
    planned = metricCount(suiteResult.plannedChecks);
  }
  if (errors === null && Array.isArray(suiteResult?.failures)) {
    errors = suiteResult.failures.length;
  }
  const finalPlanned = planned ?? generated;
  const finalGenerated = generated ?? finalPlanned;
  return {
    planned: finalPlanned,
    generated: finalGenerated,
    compiled,
    executed,
    verified,
    mismatched,
    compile_failed: compileFailed,
    errors,
    inconclusive,
    spec_unclear: specUnclear,
    specUnclear,
    spec_unclear_observations: specUnclearObservations,
    configurations: configurations ?? {
      planned: null,
      passed: null,
      failed: null,
    },
    units: metricUnitsForSuite(suiteResult?.suite),
  };
}

function extractControlSummary(controls) {
  if (!controls || typeof controls !== 'object') return null;
  return {
    status:
      typeof controls.status === 'string' && controls.status
        ? controls.status
        : 'unknown',
    total: metricCount(controls.total),
    labeled:
      controls.labeled && typeof controls.labeled === 'object'
        ? {
            positive: metricCount(controls.labeled.positive),
            negative: metricCount(controls.labeled.negative),
          }
        : null,
    truePositive: metricCount(controls.truePositive),
    falsePositive: metricCount(controls.falsePositive),
    trueNegative: metricCount(controls.trueNegative),
    falseNegative: metricCount(controls.falseNegative),
    unmeasured: metricCount(controls.unmeasured),
    falsePositiveRate:
      typeof controls.falsePositiveRate === 'number'
        ? controls.falsePositiveRate
        : null,
    falseNegativeRate:
      typeof controls.falseNegativeRate === 'number'
        ? controls.falseNegativeRate
        : null,
    precision:
      typeof controls.precision === 'number' ? controls.precision : null,
    recall: typeof controls.recall === 'number' ? controls.recall : null,
  };
}

function extractSuiteDiagnostics(suite, result) {
  if (suite !== 'coverage' || !result || typeof result !== 'object') {
    return null;
  }
  const metrics =
    result.metrics && typeof result.metrics === 'object' ? result.metrics : {};
  const coverage =
    (metrics.coverage && typeof metrics.coverage === 'object'
      ? metrics.coverage
      : null) ??
    (result.coverage && typeof result.coverage === 'object'
      ? result.coverage
      : {});
  const compilerRaw = coverage.compiler ?? {};
  const status =
    typeof compilerRaw.status === 'string' && compilerRaw.status
      ? compilerRaw.status
      : 'unknown';
  const measured = status === 'measured' && compilerRaw.measured !== false;
  const compiler = {
    status,
    measured,
    tracked: measured,
    required:
      compilerRaw.required !== undefined
        ? compilerRaw.required
        : result.requireCompilerCoverage !== false,
    source:
      typeof compilerRaw.source === 'string' ? compilerRaw.source : 'historical',
  };
  const languageRaw = coverage.languageFeatures ?? {};
  const behaviorRaw = coverage.verifiedBehavior ?? {};
  const normalizedCoverage = {
    compiler,
    languageFeatures: {
      status:
        typeof languageRaw.status === 'string' && languageRaw.status
          ? languageRaw.status
          : 'unknown',
      ok: languageRaw.ok === true,
      covered: Array.isArray(languageRaw.covered)
        ? languageRaw.covered.length
        : null,
      missing: Array.isArray(languageRaw.missing)
        ? languageRaw.missing.length
        : null,
    },
    verifiedBehavior: {
      status:
        typeof behaviorRaw.status === 'string' && behaviorRaw.status
          ? behaviorRaw.status
          : 'unknown',
      ok: behaviorRaw.ok === true,
      checks: metricCount(behaviorRaw.checks),
      passed: metricCount(behaviorRaw.passed),
      failed: metricCount(behaviorRaw.failed),
      verifiedRows:
        metricCount(behaviorRaw.verifiedRows) ?? metricCount(metrics.verified),
      measuredInCurrentRun: behaviorRaw.measuredInCurrentRun === true,
    },
  };
  const controls = extractControlSummary(
    metrics.controls ?? result.controls ?? null,
  );
  const diagnostics = {
    external_coverage: { ...compiler },
    coverage: normalizedCoverage,
  };
  if (controls) diagnostics.controls = controls;
  return diagnostics;
}

function sumKnownMetric(suiteMetrics, field) {
  const known = suiteMetrics
    .map(item => item[field])
    .filter(value => value !== null);
  if (known.length === 0) return null;
  return known.reduce((sum, value) => sum + value, 0);
}

function buildMetricsDocument(report, suiteResults) {
  const suiteMetrics = suiteResults.map(result => ({
    suite: result.suite,
    ...result.metrics,
  }));
  const bySuite = Object.fromEntries(
    suiteMetrics.map(item => [item.suite, item]),
  );
  const totals = {};
  const unknownByField = {};
  const totalsByUnit = {};
  const mixedUnitsByField = {};
  for (const field of CANONICAL_METRIC_FIELDS) {
    const known = suiteMetrics
      .map(item => ({
        suite: item.suite,
        value: item[field],
        unit: item.units?.[field] ?? METRIC_UNITS[field] ?? 'unknown',
      }))
      .filter(item => item.value !== null);
    unknownByField[field] = suiteMetrics
      .filter(item => item[field] === null)
      .map(item => item.suite);
    const byUnit = new Map();
    for (const item of known) {
      if (!byUnit.has(item.unit)) byUnit.set(item.unit, []);
      byUnit.get(item.unit).push(item);
    }
    for (const [unit, items] of byUnit) {
      if (!totalsByUnit[unit]) totalsByUnit[unit] = {};
      totalsByUnit[unit][field] = items.reduce((sum, item) => sum + item.value, 0);
    }
    if (byUnit.size === 0) {
      totals[field] = null;
    } else if (byUnit.size === 1) {
      totals[field] = [...byUnit.values()][0].reduce(
        (sum, item) => sum + item.value,
        0,
      );
    } else {
      // 不同套件单位不一致时不相加，只在分组 totalsByUnit 中保留。
      totals[field] = null;
      mixedUnitsByField[field] = Object.fromEntries(
        [...byUnit.entries()].map(([unit, items]) => [
          unit,
          items.map(item => item.suite),
        ]),
      );
    }
  }
  totals.specUnclear = totals.spec_unclear;
  return {
    schemaVersion: SCHEMA_VERSION,
    runId: report.runId,
    ok: report.ok,
    finishedAt: report.finishedAt,
    durationMs: report.durationMs,
    policy:
      'unknown values are null; verified only counts confirmed executed observations; compile failures never increment verified; units are recorded per suite; compiled/executed are configuration counts for expr but observation rows for coverage, mixed units are never added; specUnclear and controls are reported separately from verified',
    units: { ...METRIC_UNITS },
    totalsByUnit,
    mixedUnitsByField,
    suites: suiteMetrics,
    bySuite,
    totals,
    unknownByField,
    triage: report.triage
      ? {
          status: report.triage.status,
          module: report.triage.module ?? TRIAGE_MODULE_REL,
          storeDir: report.triage.storeDir ?? null,
          reportFile: report.triage.reportFile ?? null,
        }
      : null,
  };
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function relativePath(from, to) {
  return relative(from, to).split(sep).join('/');
}

function compactUtcStamp(ms) {
  const iso = new Date(ms).toISOString();
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function createRunDirectory(outRoot, requestedId, nowMs) {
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

function rerunPairs(config) {
  const pairs = [
    ['--suite', config.requestedAll ? 'all' : config.suites.join(',')],
    ['--seed', String(config.seed)],
    ['--count', String(config.count)],
    ['--depth', String(config.depth)],
    ['--duration', String(config.durationSeconds)],
  ];
  if (config.rounds !== null) {
    pairs.push(['--rounds', String(config.rounds)]);
  }
  if (!config.suites.includes('legacy')) {
    pairs.push(['--targets', config.targets.join(',')]);
    pairs.push(['--modes', config.modes.join(',')]);
  }
  if (config.corpusExplicit) {
    pairs.push(['--corpus', config.corpus]);
  }
  if (config.triageStoreExplicit) {
    pairs.push(['--triage-store', config.triageStore]);
  }
  if (!config.emi) {
    pairs.push(['--no-emi']);
  }
  if (config.emiPoison !== 'auto') {
    pairs.push(['--emi-poison', config.emiPoison]);
  }
  pairs.push(['--out', config.outRoot]);
  return pairs;
}

function writeRerunFiles(runDir, config, root, startedAt) {
  const pairs = rerunPairs(config);
  const flatArgs = pairs
    .map(([flag, value]) => `${flag} ${shellQuote(value)}`)
    .join(' ');
  const rerunScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `cd ${shellQuote(root)}`,
    `exec node scripts/semantic_campaign.mjs ${flatArgs}`,
    '',
  ].join('\n');
  const scriptPath = join(runDir, 'rerun.sh');
  writeFileSync(scriptPath, rerunScript, 'utf8');
  chmodSync(scriptPath, 0o755);

  const markdownLines = [
    'node scripts/semantic_campaign.mjs \\',
    ...pairs.map(
      ([flag, value], index) =>
        `  ${flag} ${shellQuote(value)}${index === pairs.length - 1 ? '' : ' \\'}`,
    ),
  ];
  const markdown = [
    '# 历史复跑说明',
    '',
    `- 原运行目录：\`${runDir}\``,
    `- 生成时间：${startedAt}`,
    `- 基础种子：${config.seed}`,
    '',
    '## 直接复跑',
    '',
    '```bash',
    `bash ${shellQuote(scriptPath)}`,
    '```',
    '',
    '脚本会在原 `--out` 根目录下新建隔离运行目录，不会覆盖本次配置和报告。',
    '也可以回到仓库根目录后手动执行：',
    '',
    '```bash',
    `cd ${shellQuote(root)}`,
    ...markdownLines,
    '```',
    '',
    '## 配置与复现口径',
    '',
    `- 套件：${config.suites.join(', ')}`,
    `- 种子：${config.seed}；同一 seed 的第 0 轮使用基础种子，expr 后续第 n 轮使用`,
    '  `FNV-1a-32("${seed}:expr:${n}")`。',
    `- 计数/深度：目标总数 count=${config.count}, depth=${config.depth}；expr/typed/coverage 接收原 count（expr 上限 ${EXPR_GENERATION_LIMITS.count}，typed 上限 ${TYPED_COUNT_MAX}）；stdlib 传 Math.ceil(count/${STDLIB_CATEGORY_COUNT})=${Math.ceil(config.count / STDLIB_CATEGORY_COUNT)} 每类（10 类，1..${STDLIB_COUNT_MAX}）`,
    `- 生成套件过滤：targets=${config.targets.join(',')}; modes=${config.modes.join(',')}`,
    `- 语料子目录：expr=${config.corpus}；typed=${join(config.corpus, 'typed')}；stdlib=${join(config.corpus, 'stdlib')}；coverage=${join(config.corpus, 'coverage')}`,
    `- coverage 外部覆盖：all=${config.requestedAll ? 'requireCompilerCoverage=false（缺失标 unknown，不计为已跟踪）' : '严格（默认 requireCompilerCoverage=true）'}`,
    `- expr 时间预算/最多轮数：duration=${config.durationSeconds}s, rounds=${config.rounds ?? '未指定'}；typed/stdlib/coverage 各单轮`,
    `- 统一指标：metrics.json；报告后调用 ${TRIAGE_MODULE_REL}，triage 持久化目录：${config.triageStore}（来源 ${config.triageStoreSource}）`,
    `- 语料目录（绝对路径）：${config.corpus}` +
      (config.corpusExplicit ? '' : '（默认 out 下持久语料目录，不存在则创建）'),
    ...(config.corpusHistory?.source
      ? [
          `- 版本控制历史语料：${config.corpusHistory.source}（本次导入 ` +
            `${config.corpusHistory.imported.length} 项，跳过已存在 ` +
            `${config.corpusHistory.skipped} 项）`,
        ]
      : []),
    '- legacy 套件固定运行 4 个后端 × debug/release 共 8 个配置，不能用 `--targets`/`--modes` 筛选。',
    '- 相同工具链、仓库版本、模块内容和相同种子下，固定轮数的轮次种子可复现；',
    '  若使用墙钟 `--duration`，复跑时机器速度不同可能得到不同轮数，每轮实际 seed 见 `report.json`。',
    '',
  ].join('\n');
  writeFileSync(join(runDir, 'RERUN.md'), markdown, 'utf8');
}

function makeLogger(context) {
  if (typeof context.logger === 'function') return context.logger;
  const stream = context.stderr ?? process.stderr;
  return message => stream.write(`[semantic-campaign] ${message}\n`);
}

async function spawnLegacyScript(scriptPath, root, context) {
  const stderr = context.stderr ?? process.stderr;
  const env = { ...(context.env ?? process.env) };
  return new Promise(resolvePromise => {
    let settled = false;
    let stdout = '';
    let stderrText = '';
    let spawnError = null;
    let child;
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      resolvePromise({ stdout, stderr: stderrText, code, signal, error: spawnError });
    };
    try {
      child = spawn(process.execPath, [scriptPath], {
        cwd: root,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      spawnError = error;
      finish(null, null);
      return;
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      stderrText += chunk;
      if (context.forwardLegacyStderr !== false) stderr.write(chunk);
    });
    child.on('error', error => {
      spawnError = error;
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

function legacyFailuresFromSummary(parsed) {
  const categories = [
    'numericMismatch',
    'textMismatch',
    'missing',
    'duplicate',
    'unknown',
    'malformed',
    'runErrors',
  ];
  const failures = [];
  for (const category of categories) {
    const items = parsed[category];
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        failures.push({ ...item, suite: 'legacy', kind: category });
      } else {
        failures.push({ suite: 'legacy', kind: category, detail: item });
      }
    }
  }
  return failures;
}

async function runLegacySuite({ root, runDir, reportDir, config, context, now, logger }) {
  mkdirSync(reportDir, { recursive: true });
  const startedMs = now();
  const scriptPath = join(root, 'scripts', 'test_semantic_probes.mjs');
  const stdoutPath = join(reportDir, 'stdout.log');
  const stderrPath = join(reportDir, 'stderr.log');

  let execution;
  if (!existsSync(scriptPath)) {
    execution = {
      stdout: '',
      stderr: '',
      code: null,
      signal: null,
      error: new Error(`缺少旧脚本: ${relativePath(root, scriptPath)}`),
    };
  } else {
    execution = await spawnLegacyScript(scriptPath, root, context);
  }

  writeFileSync(stdoutPath, execution.stdout ?? '', 'utf8');
  writeFileSync(stderrPath, execution.stderr ?? '', 'utf8');

  const failures = [];
  let parsed = null;
  let parseError = null;
  let checks = 0;
  let configurationsTotal = 0;
  let expectedRecords = 0;
  let expectedRecordsValid = false;

  if (execution.error) {
    failures.push({
      suite: 'legacy',
      kind: 'spawn_error',
      ...errorRecord(execution.error),
    });
  }
  if (execution.code !== 0) {
    failures.push({
      suite: 'legacy',
      kind: 'legacy_exit',
      exitCode: execution.code,
      signal: execution.signal,
    });
  }
  try {
    parsed = JSON.parse(execution.stdout);
  } catch (error) {
    parseError = errorText(error);
    failures.push({
      suite: 'legacy',
      kind: 'parse_error',
      error: parseError,
    });
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    if (
      typeof parsed.expectedRecordsPerRun !== 'number' ||
      !Number.isFinite(parsed.expectedRecordsPerRun) ||
      parsed.expectedRecordsPerRun < 0
    ) {
      failures.push({
        suite: 'legacy',
        kind: 'invalid_legacy_summary',
        error: 'expectedRecordsPerRun must be a nonnegative finite number',
      });
    } else {
      expectedRecords = parsed.expectedRecordsPerRun;
      expectedRecordsValid = true;
    }
    if (
      parsed.configs &&
      typeof parsed.configs.total === 'number' &&
      Number.isFinite(parsed.configs.total)
    ) {
      configurationsTotal = parsed.configs.total;
    } else if (Array.isArray(parsed.runs)) {
      configurationsTotal = parsed.runs.length;
    }
    checks = expectedRecords * configurationsTotal;
    if (configurationsTotal !== LEGACY_FIXED_CONFIGURATIONS) {
      failures.push({
        suite: 'legacy',
        kind: 'unexpected_config_count',
        expected: LEGACY_FIXED_CONFIGURATIONS,
        actual: configurationsTotal,
      });
    }
    failures.push(...legacyFailuresFromSummary(parsed));
    if (parsed.ok === true && checks === 0) {
      failures.push({
        suite: 'legacy',
        kind: 'zero_checks',
        error: 'legacy summary returned ok=true but checks is 0',
      });
    }
    if (parsed.ok !== true) {
      if (failures.filter(item => item.suite === 'legacy').length === 0) {
        failures.push({
          suite: 'legacy',
          kind: 'not_ok',
          error: 'legacy summary returned ok=false',
        });
      }
    }
  } else if (!parseError) {
    failures.push({
      suite: 'legacy',
      kind: 'invalid_legacy_summary',
      error: 'legacy stdout must be a JSON object',
    });
  }

  const ok =
    !execution.error &&
    execution.code === 0 &&
    !parseError &&
    parsed !== null &&
    parsed.ok === true &&
    configurationsTotal === LEGACY_FIXED_CONFIGURATIONS &&
    failures.length === 0;
  const durationMs = now() - startedMs;
  const summary = parsed
    ? {
        ok: parsed.ok,
        toolchain: parsed.toolchain,
        expectedRecordsPerRun: parsed.expectedRecordsPerRun,
        configs: parsed.configs,
        numericMismatch: parsed.numericMismatch?.length,
        textMismatch: parsed.textMismatch?.length,
        missing: parsed.missing?.length,
        duplicate: parsed.duplicate?.length,
        malformed: parsed.malformed?.length,
        unknown: parsed.unknown?.length,
        runErrors: parsed.runErrors?.length,
        runs: Array.isArray(parsed.runs) ? parsed.runs.length : undefined,
      }
    : null;

  const result = {
    suite: 'legacy',
    ok,
    checks,
    failures,
    rounds: 1,
    durationMs,
    runner: 'scripts/test_semantic_probes.mjs',
    fixedConfigurations: LEGACY_FIXED_CONFIGURATIONS,
    configurationsTotal,
    plannedChecks: expectedRecordsValid
      ? expectedRecords * configurationsTotal
      : null,
    filterable: false,
    targets: [...TARGETS],
    modes: [...MODES],
    exitCode: execution.code,
    signal: execution.signal,
    parseError,
    summary,
    reportFile: relativePath(runDir, join(reportDir, 'result.json')),
    stdoutFile: relativePath(runDir, stdoutPath),
    stderrFile: relativePath(runDir, stderrPath),
  };
  const legacyShape =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? deriveShapeMetrics('legacy', parsed, {
          checksPerConfig: expectedRecordsValid ? expectedRecords : undefined,
          expectedRecordsPerRun: expectedRecordsValid ? expectedRecords : undefined,
          checks,
        })
      : null;
  const legacyMerged = mergeRoundMetrics('legacy', null, legacyShape);
  result.metrics = normalizeSuiteMetrics(
    result,
    legacyMerged.fields,
    legacyMerged.configurations,
  );
  writeJson(join(reportDir, 'result.json'), result);
  return result;
}

function normalizeModuleResult(result, meta) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return {
      ok: false,
      checks: 0,
      failures: [
        {
          ...meta,
          kind: 'invalid_result',
          error: 'run() must return an object',
        },
      ],
      metrics: null,
    };
  }
  const metrics = extractModuleMetrics(result.metrics);
  const failures = [];
  let valid = true;
  let checks = 0;
  if (
    typeof result.checks !== 'number' ||
    !Number.isFinite(result.checks) ||
    result.checks < 0
  ) {
    valid = false;
    failures.push({
      ...meta,
      kind: 'invalid_result',
      error: 'result.checks must be a nonnegative finite number',
    });
  } else {
    checks = result.checks;
  }
  if (typeof result.ok !== 'boolean') {
    valid = false;
    failures.push({
      ...meta,
      kind: 'invalid_result',
      error: 'result.ok must be boolean',
    });
  }
  if (!Array.isArray(result.failures)) {
    valid = false;
    failures.push({
      ...meta,
      kind: 'invalid_result',
      error: 'result.failures must be an array',
    });
  }
  if (!valid) {
    return { ok: false, checks, failures, metrics };
  }
  for (const item of result.failures) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      failures.push({ kind: 'failure', ...item, ...meta });
    } else {
      failures.push({ ...meta, kind: 'failure', detail: item });
    }
  }
  let ok = result.ok === true;
  if (ok && checks === 0) {
    failures.push({
      ...meta,
      kind: 'zero_checks',
      error: 'result.ok is true but result.checks is 0',
    });
    ok = false;
  }
  if (ok && result.failures.length > 0) {
    failures.push({
      ...meta,
      kind: 'inconsistent_result',
      error: 'result.ok is true but result.failures is not empty',
    });
    ok = false;
  } else if (!ok && result.failures.length === 0 && failures.length === 0) {
    failures.push({
      ...meta,
      kind: 'not_ok',
      error: 'result.ok is false without failure details',
    });
  }
  return { ok: ok && failures.length === 0, checks, failures, metrics };
}

async function runGeneratedSuite({
  suite,
  root,
  runDir,
  reportDir,
  config,
  now,
  logger,
}) {
  mkdirSync(reportDir, { recursive: true });
  const startedMs = now();
  const moduleRel = `regressions/semantic_probes/${suite}/index.mjs`;
  const modulePath = join(root, 'regressions', 'semantic_probes', suite, 'index.mjs');
  const isExpr = suite === 'expr';
  const receivesCountDepth = COUNT_DEPTH_SUITES.includes(suite);
  const effectiveMaxRounds = isExpr
    ? config.rounds !== null
      ? config.rounds
      : config.durationMs > 0
        ? Infinity
        : 1
    : 1;
  const timeLimited = isExpr && config.durationMs > 0;
  const rounds = [];
  const failures = [];
  let checks = 0;
  let ok = true;
  let rawMetrics = null;
  let rawConfigurations = null;
  let lastRawResult = null;
  let lastModuleOptions = null;

  let module;
  try {
    if (!existsSync(modulePath)) {
      throw new Error(`缺少套件模块: ${moduleRel}`);
    }
    module = await import(pathToFileURL(modulePath).href);
    if (typeof module.run !== 'function') {
      throw new Error(`${moduleRel} 必须导出 async run(options={})`);
    }
  } catch (error) {
    const failure = {
      suite,
      round: 0,
      seed: config.seed,
      kind: 'module_load_error',
      ...errorRecord(error),
    };
    failures.push(failure);
    const result = {
      suite,
      ok: false,
      checks: 0,
      failures,
      rounds: 0,
      roundRuns: [],
      durationMs: now() - startedMs,
      module: moduleRel,
      roundsPolicy: isExpr ? 'expr' : 'single',
      timeBudgetSeconds: isExpr ? config.durationSeconds : 0,
      maxRounds: Number.isFinite(effectiveMaxRounds) ? effectiveMaxRounds : null,
      reportFile: relativePath(runDir, join(reportDir, 'result.json')),
    };
    result.metrics = normalizeSuiteMetrics(result);
    writeJson(join(reportDir, 'result.json'), result);
    return result;
  }

  let round = 0;
  while (true) {
    if (round > 0) {
      if (round >= effectiveMaxRounds) break;
      if (timeLimited && now() - startedMs >= config.durationMs) break;
    }
    const seed = round === 0 ? config.seed : deriveSeed(config.seed, suite, round);
    const roundStartedMs = now();
    const moduleOptions = {
      targets: [...config.targets],
      modes: [...config.modes],
      seed,
      corpus: SUITE_CORPUS_DIRS.has(suite)
        ? join(config.corpus, suite)
        : config.corpus,
    };
    if (receivesCountDepth) {
      moduleOptions.count =
        suite === 'stdlib'
          ? Math.ceil(config.count / STDLIB_CATEGORY_COUNT)
          : config.count;
      moduleOptions.depth = config.depth;
      if (isExpr && round > 0) moduleOptions.replay = false;
    }
    if (isExpr) {
      // Equivalence-modulo-inputs variants: E rows beside the runtime rows.
      moduleOptions.emi = config.emi;
      moduleOptions.poison = config.emiPoison;
    }
    if (suite === 'coverage' && config.requestedAll) {
      moduleOptions.requireCompilerCoverage = false;
    }
    lastModuleOptions = moduleOptions;
    let rawResult;
    let thrown = null;
    try {
      rawResult = await module.run(moduleOptions);
    } catch (error) {
      thrown = error;
    }
    const roundDurationMs = now() - roundStartedMs;
    const roundFile = join(
      reportDir,
      `round-${String(round).padStart(3, '0')}.json`,
    );

    if (thrown) {
      lastRawResult = null;
      const failure = {
        suite,
        round,
        seed,
        kind: 'exception',
        ...errorRecord(thrown),
      };
      failures.push(failure);
      checks += 0;
      ok = false;
      const roundDocument = {
        suite,
        round,
        seed,
        options: moduleOptions,
        startedAt: new Date(roundStartedMs).toISOString(),
        durationMs: roundDurationMs,
        ok: false,
        checks: 0,
        failures: [failure],
        metrics: null,
        error: failure.error,
      };
      writeJson(roundFile, roundDocument);
      rounds.push({
        round,
        seed,
        ok: false,
        checks: 0,
        failureCount: 1,
        durationMs: roundDurationMs,
        reportFile: relativePath(runDir, roundFile),
      });
    } else {
      lastRawResult = rawResult;
      const normalized = normalizeModuleResult(rawResult, { suite, round, seed });
      checks += normalized.checks;
      if (!normalized.ok) ok = false;
      failures.push(...normalized.failures);
      const invalidResult = normalized.failures.some(
        item => item.kind === 'invalid_result',
      );
      const roundShape = invalidResult
        ? null
        : deriveShapeMetrics(suite, rawResult);
      const roundMerged = mergeRoundMetrics(
        suite,
        normalized.metrics,
        roundShape,
      );
      rawMetrics = addModuleMetrics(rawMetrics, roundMerged.fields);
      rawConfigurations = addConfigurations(
        rawConfigurations,
        roundMerged.configurations,
      );
      const roundDocument = {
        suite,
        round,
        seed,
        options: moduleOptions,
        startedAt: new Date(roundStartedMs).toISOString(),
        durationMs: roundDurationMs,
        ok: normalized.ok,
        checks: normalized.checks,
        metrics: roundMerged.fields,
        failures: normalized.failures,
        result: rawResult,
      };
      writeJson(roundFile, roundDocument);
      rounds.push({
        round,
        seed,
        ok: normalized.ok,
        checks: normalized.checks,
        metrics: roundMerged.fields,
        failureCount: normalized.failures.length,
        durationMs: roundDurationMs,
        reportFile: relativePath(runDir, roundFile),
      });
    }
    logger(
      `${suite} round=${round} seed=${seed} ${rounds[rounds.length - 1].ok ? 'PASS' : 'FAIL'} ` +
        `checks=${rounds[rounds.length - 1].checks} duration=${roundDurationMs}ms`,
    );
    round += 1;
  }

  const result = {
    suite,
    ok: ok && failures.length === 0,
    checks,
    failures,
    rounds: rounds.length,
    roundRuns: rounds,
    durationMs: now() - startedMs,
    module: moduleRel,
    roundsPolicy: isExpr
      ? timeLimited || config.rounds !== null
        ? 'expr-continuous'
        : 'single'
      : 'single',
    timeBudgetSeconds: isExpr ? config.durationSeconds : 0,
    maxRounds: isExpr && Number.isFinite(effectiveMaxRounds) ? effectiveMaxRounds : null,
    targets: [...config.targets],
    modes: [...config.modes],
    verdict: ok && failures.length === 0 ? 'pass' : 'fail',
    requestedCount: config.count,
    moduleCount:
      lastModuleOptions && Object.hasOwn(lastModuleOptions, 'count')
        ? lastModuleOptions.count
        : null,
    moduleCorpus: lastModuleOptions?.corpus ?? config.corpus,
    countPolicy:
      suite === 'stdlib'
        ? {
            requestedTotalCount: config.count,
            categories: STDLIB_CATEGORY_COUNT,
            perCategoryCount: Math.ceil(
              config.count / STDLIB_CATEGORY_COUNT,
            ),
            maxPerCategory: STDLIB_COUNT_MAX,
          }
        : receivesCountDepth
          ? {
              requestedTotalCount: config.count,
              moduleCount:
                lastModuleOptions && Object.hasOwn(lastModuleOptions, 'count')
                  ? lastModuleOptions.count
                  : null,
            }
          : null,
    coveragePolicy:
      suite === 'coverage'
        ? {
            requireCompilerCoverage: config.requestedAll ? false : true,
            relaxedForAll: config.requestedAll,
          }
        : null,
    reportFile: relativePath(runDir, join(reportDir, 'result.json')),
  };
  result.metrics = normalizeSuiteMetrics(
    result,
    rawMetrics,
    rawConfigurations,
  );
  const diagnostics = extractSuiteDiagnostics(suite, lastRawResult);
  if (diagnostics) Object.assign(result.metrics, diagnostics);
  writeJson(join(reportDir, 'result.json'), result);
  return result;
}

async function runTriage({
  root,
  runDir,
  reportPath,
  storeDir,
  now,
}) {
  const modulePath = join(root, 'regressions', 'semantic_probes', 'triage', 'index.mjs');
  const triageFile = join(runDir, 'triage.json');
  const base = {
    module: TRIAGE_MODULE_REL,
    storeDir,
    reportPath,
    reportFile: relativePath(runDir, triageFile),
  };
  if (!existsSync(modulePath)) {
    const skipped = {
      status: 'skipped',
      ok: true,
      reason: 'module_missing',
      ...base,
      durationMs: 0,
    };
    writeJson(triageFile, skipped);
    return skipped;
  }

  mkdirSync(storeDir, { recursive: true });
  const startedMs = now();
  let triageResult = null;
  let triageError = null;
  try {
    const module = await import(pathToFileURL(modulePath).href);
    if (typeof module.triageReport !== 'function') {
      throw new Error(`${TRIAGE_MODULE_REL} 必须导出 async triageReport({reportPath,storeDir})`);
    }
    triageResult = await module.triageReport({ reportPath, storeDir });
  } catch (error) {
    triageError = error;
  }
  const durationMs = now() - startedMs;
  if (triageError) {
    const failed = {
      status: 'error',
      ok: false,
      ...base,
      durationMs,
      ...errorRecord(triageError),
    };
    writeJson(triageFile, failed);
    return failed;
  }
  const returnedNotOk =
    triageResult &&
    typeof triageResult === 'object' &&
    triageResult.ok === false;
  const document = {
    status: returnedNotOk ? 'failed' : 'ok',
    ok: !returnedNotOk,
    ...base,
    durationMs,
    result: triageResult ?? null,
  };
  writeJson(triageFile, document);
  return document;
}

export async function runCampaign(config, context = {}) {
  const root = context.root ?? config.root ?? SCRIPT_ROOT;
  const cwd = context.cwd ?? config.cwd ?? process.cwd();
  const stdout = context.stdout ?? process.stdout;
  const stderr = context.stderr ?? process.stderr;
  const now = context.now ?? (() => Date.now());
  const logger = makeLogger({ ...context, stderr });

  const startedMs = now();
  const startedAt = new Date(startedMs).toISOString();
  const { runId, runDir } = createRunDirectory(
    config.outRoot,
    config.runId,
    startedMs,
  );
  const triageStoreDir =
    context.triageStoreDir ??
    config.triageStore ??
    resolve(root, ...DEFAULT_TRIAGE_STORE_REL);
  const triageStoreSource =
    context.triageStoreDir
      ? 'context'
      : (config.triageStoreSource ?? 'default');

  const environment = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    repoRoot: root,
    cwd,
    corpus: config.corpus,
  };

  const configDocument = {
    schemaVersion: SCHEMA_VERSION,
    tool: 'scripts/semantic_campaign.mjs',
    runId,
    runDir,
    startedAt,
    options: {
      suites: [...config.suites],
      seed: config.seed,
      count: config.count,
      depth: config.depth,
      durationSeconds: config.durationSeconds,
      durationMs: config.durationMs,
      rounds: config.rounds,
      targets: [...config.targets],
      modes: [...config.modes],
      targetsSpecified: config.targetsSpecified,
      modesSpecified: config.modesSpecified,
      requestedAll: config.requestedAll,
      stdlibCategoryCount: STDLIB_CATEGORY_COUNT,
      stdlibPerCategoryCount: Math.ceil(
        config.count / STDLIB_CATEGORY_COUNT,
      ),
      typedCountLimit: TYPED_COUNT_MAX,
      coverageRequireCompilerCoverage: config.requestedAll ? false : true,
      exprEmi: config.emi,
      exprEmiPoison: config.emiPoison,
      corpus: config.corpus,
      corpusIsAbsolute: true,
      corpusIsDefault: !config.corpusExplicit,
      outRoot: config.outRoot,
      triageStore: triageStoreDir,
      triageStoreIsDefault: triageStoreSource === 'default',
      triageStoreSource,
      requestedRunId: config.runId,
    },
    corpus: {
      path: config.corpus,
      absolute: true,
      explicit: config.corpusExplicit,
      defaultPersistent: !config.corpusExplicit,
      historySource: config.corpusHistory?.source ?? null,
      historyImported: config.corpusHistory?.imported ?? [],
      historySkipped: config.corpusHistory?.skipped ?? 0,
    },
    legacy: {
      suite: 'legacy',
      runner: 'scripts/test_semantic_probes.mjs',
      fixedConfigurations: LEGACY_FIXED_CONFIGURATIONS,
      targets: [...TARGETS],
      modes: [...MODES],
      filterable: false,
      note: 'legacy always runs four targets x debug/release; targets/modes do not filter it',
    },
    generatedSuiteModules: Object.fromEntries(
      GENERATED_SUITES.map(suite => [
        suite,
        `regressions/semantic_probes/${suite}/index.mjs`,
      ]),
    ),
    generationPolicy: {
      stdlib: {
        requestedTotalCount: config.count,
        categories: STDLIB_CATEGORY_COUNT,
        perCategoryCount: Math.ceil(config.count / STDLIB_CATEGORY_COUNT),
        minPerCategory: 1,
        maxPerCategory: STDLIB_COUNT_MAX,
        mapping: 'Math.ceil(count / 10)',
      },
      typed: { maxCount: TYPED_COUNT_MAX },
      corpora: Object.fromEntries(
        ['expr', 'typed', 'stdlib', 'coverage'].map(suite => [
          suite,
          SUITE_CORPUS_DIRS.has(suite)
            ? join(config.corpus, suite)
            : config.corpus,
        ]),
      ),
      coverage: {
        requireCompilerCoverage: config.requestedAll ? false : true,
        relaxedForAll: config.requestedAll,
        note: config.requestedAll
          ? 'all passes requireCompilerCoverage:false; missing external coverage stays unknown/untracked'
          : 'standalone coverage keeps strict compiler coverage requirement',
      },
    },
    triage: {
      module: TRIAGE_MODULE_REL,
      storeDir: triageStoreDir,
      persistent: true,
      explicit: triageStoreSource !== 'default',
      source: triageStoreSource,
      note: 'called after report.json is written; missing module is skipped, storeDir is retained across runs',
    },
    seedDerivation: {
      roundZero: 'base seed',
      laterRounds: 'fnv1a32(`${seed}:${suite}:${round}`)',
    },
    rerun: {
      markdown: 'RERUN.md',
      script: 'rerun.sh',
      note: 'rerun creates a new isolated directory under outRoot',
    },
    environment,
  };

  writeJson(join(runDir, 'config.json'), configDocument);
  writeRerunFiles(runDir, config, root, startedAt);
  logger(`run dir: ${runDir}`);
  logger(`suites: ${config.suites.join(',')} seed=${config.seed}`);

  const suiteResults = [];
  const allFailures = [];
  let totalChecks = 0;

  for (const suite of config.suites) {
    let suiteResult;
    if (suite === 'legacy') {
      suiteResult = await runLegacySuite({
        root,
        runDir,
        reportDir: join(runDir, 'suites', 'legacy'),
        config,
        context,
        now,
        logger,
      });
    } else {
      suiteResult = await runGeneratedSuite({
        suite,
        root,
        runDir,
        reportDir: join(runDir, 'suites', suite),
        config,
        now,
        logger,
      });
    }
    suiteResults.push(suiteResult);
    totalChecks += suiteResult.checks;
    allFailures.push(...suiteResult.failures);
    logger(
      `suite ${suite} ${suiteResult.ok ? 'PASS' : 'FAIL'} ` +
        `rounds=${suiteResult.rounds} checks=${suiteResult.checks} failures=${suiteResult.failures.length}`,
    );
  }

  const finishedMs = now();
  let ok =
    suiteResults.length > 0 &&
    suiteResults.every(suite => suite.ok) &&
    allFailures.length === 0;
  const reportPath = join(runDir, 'report.json');
  const report = {
    schemaVersion: SCHEMA_VERSION,
    ok,
    checks: totalChecks,
    failures: allFailures,
    runId,
    runDir,
    configFile: join(runDir, 'config.json'),
    metricsFile: join(runDir, 'metrics.json'),
    rerun: {
      markdown: join(runDir, 'RERUN.md'),
      script: join(runDir, 'rerun.sh'),
    },
    startedAt,
    finishedAt: new Date(finishedMs).toISOString(),
    durationMs: finishedMs - startedMs,
    options: configDocument.options,
    corpus: configDocument.corpus,
    environment,
    suitePlan: {
      suites: [...config.suites],
      legacyFixedConfigurations: LEGACY_FIXED_CONFIGURATIONS,
      legacyFilterable: false,
    },
    suites: suiteResults,
    triage: null,
  };
  report.metrics = buildMetricsDocument(report, suiteResults);
  writeJson(join(runDir, 'metrics.json'), report.metrics);
  writeJson(reportPath, report);

  const triage = await runTriage({
    root,
    runDir,
    reportPath,
    storeDir: triageStoreDir,
    now,
  });
  report.triage = triage;
  if (!triage.ok) {
    ok = false;
    const failure = {
      suite: 'triage',
      kind: triage.status === 'failed' ? 'triage_failed' : 'triage_error',
      error:
        triage.error ??
        (triage.status === 'failed'
          ? 'triageReport returned ok=false'
          : 'triage failed'),
    };
    if (triage.stack) failure.stack = triage.stack;
    report.failures.push(failure);
  }
  const postTriageMs = now();
  report.ok = ok;
  report.finishedAt = new Date(postTriageMs).toISOString();
  report.durationMs = postTriageMs - startedMs;
  const metricsDocument = buildMetricsDocument(report, suiteResults);
  writeJson(join(runDir, 'metrics.json'), metricsDocument);
  report.metrics = metricsDocument;
  writeJson(reportPath, report);
  logger(`triage ${triage.status} store=${triageStoreDir}`);
  logger(
    `${ok ? 'PASS' : 'FAIL'} checks=${report.checks} failures=${report.failures.length} ` +
      `metrics=${join(runDir, 'metrics.json')} report=${reportPath}`,
  );
  stdout.write(`${safeJsonText(report)}`);
  return { report, runDir, exitCode: ok ? 0 : 1 };
}

export async function main(argv, context = {}) {
  const root = context.root ?? SCRIPT_ROOT;
  const cwd = context.cwd ?? process.cwd();
  const stdout = context.stdout ?? process.stdout;
  const stderr = context.stderr ?? process.stderr;
  try {
    const config = parseArgs(argv, { root, cwd, env: context.env });
    if (config.help) {
      stdout.write(USAGE);
      return 0;
    }
    const result = await runCampaign(config, {
      ...context,
      root,
      cwd,
      stdout,
      stderr,
    });
    return result.exitCode;
  } catch (error) {
    if (error instanceof ConfigError || error?.exitCode === 2) {
      stderr.write(`semantic-campaign: ${error.message}\n`);
      return 2;
    }
    stderr.write(
      `semantic-campaign: ${error?.stack ?? error?.message ?? String(error)}\n`,
    );
    return 1;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  const code = await main(process.argv.slice(2));
  process.exitCode = code;
}
