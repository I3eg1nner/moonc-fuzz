#!/usr/bin/env node
// 语义探针与旧版 cmd/fuzz triage 结果的保守归类器。
//
// 只读取本地报告/JSONL，不运行编译器、不联网、不使用凭据。归类规则：
//   known      已知表或已有复核证据明确标为 known；
//   new        已有复核证据明确标为 confirmed/new，且不命中已知表；
//   flaky      已有复核证据明确标为 flaky；
//   inconclusive 其余情况（包括没有复核证据的 unreviewed）。
// 没有复核证据的候选绝不会自动进入 findings（新问题清单）。

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA_VERSION = 1;
export const STORE_FILE = 'store.json';
export const FINDINGS_FILE = 'findings.json';

const SCRIPT_PATH = fileURLToPath(import.meta.url);

// 已知表：可序列化、按归一化签名/诊断与目标/模式匹配。
// 旧的 F2/F3/F4/F7/F8/F9/F10/F11/415 规则与 cmd/triage 保持一致。
export const KNOWN_TABLE = Object.freeze([
  {
    id: '#1416',
    upstreamIssue: 1416,
    url: 'https://github.com/moonbitlang/moonbit-docs/issues/1416',
    title: 'ICE: JS release link-core raises Not_found on a nested if with short-circuit operators',
    stage: 'build',
    targets: ['js'],
    modes: ['release'],
    category: 'toolchain_ice',
    diagnosticCodes: ['link-core:Not_found'],
    markers: ['link-core', 'not_found'],
    requiresCompilerIce: true,
    note: '固定最小样例与对照在 1416/；只有 link-core + Not_found + 编译器 ICE 横幅同时匹配才归入 #1416',
  },
  { id: 'F7', stage: null, targets: [], modes: [], markers: ['lower_array_make'] },
  { id: 'F9', stage: null, targets: [], modes: [], markers: ['finish_stub_wrapper_shell'] },
  { id: 'F2', stage: null, targets: [], modes: [], markers: ['char.chr'] },
  { id: 'F4', stage: null, targets: [], modes: [], markers: ['basic_utf8_decode'] },
  { id: 'F8', stage: null, targets: [], modes: [], markers: ['assertion failed'] },
  { id: 'F3', stage: null, targets: [], modes: [], markers: ['out of memory'] },
  { id: 'F10', stage: null, targets: [], modes: [], markers: ['request not supported yet'] },
  { id: 'F11', stage: null, targets: [], modes: [], markers: ['-32602'] },
  { id: 'F11', stage: null, targets: [], modes: [], markers: ['-32601'] },
  { id: '415', stage: null, targets: [], modes: [], markers: ['invalid_wasm'] },
].map(entry => Object.freeze({
  ...entry,
  targets: Object.freeze(entry.targets ?? []),
  modes: Object.freeze(entry.modes ?? []),
  markers: Object.freeze(entry.markers ?? []),
  diagnosticCodes: Object.freeze(entry.diagnosticCodes ?? []),
})));

const STAGE_ALIASES = new Map([
  ['t1', 'check'],
  ['syncheck', 'check'],
  ['check', 'check'],
  ['t2', 'build'],
  ['t3', 'build'],
  ['build', 'build'],
  ['compile', 'build'],
  ['link', 'build'],
  ['test', 'test'],
  ['run', 'run'],
  ['runtime', 'run'],
  ['execute', 'run'],
  ['execution', 'run'],
  ['semantic', 'run'],
]);

const USAGE = `用法:
  node regressions/semantic_probes/triage/index.mjs --report REPORT --store DIR [--report FILE ...]

选项:
  --report <路径>   semantic_campaign 的 report.json，或旧版 cmd/fuzz triage JSONL；可重复
  --store <目录>    持久化目录，保存去重后的聚类、计数和 only-new findings.json
  -h, --help        显示帮助

退出码:
  0  成功
  1  输入/存储内容无效或读取失败
  2  命令行参数错误
`;

class InputError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'InputError';
    this.exitCode = exitCode;
  }
}

function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function shortHash(value, length = 20) {
  return sha256(value).slice(0, length);
}

function stripAnsi(text) {
  return String(text ?? '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

function normalizeDiagnosticText(value) {
  let text = stripAnsi(value).replace(/\r\n?/g, '\n');
  text = text
    .replace(/[A-Za-z]:\\(?:[^\\\s"'`]+\\?)+/g, '<path>')
    .replace(/(?:\/[\w.@%+~:-]+){2,}/g, '<path>')
    .replace(/mbt-expr-[A-Za-z0-9]+/g, 'mbt-expr-<tmp>')
    .replace(/\b0x[0-9a-fA-F]+\b/g, '<hex>')
    .replace(/\b[0-9a-fA-F]{12,}\b/g, '<hash>')
    .replace(/:\d+:\d+/g, ':<loc>')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > 480) text = `${text.slice(0, 360)}...${text.slice(-80)}`;
  return text;
}

function normalizeStage(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return 'unknown';
  return STAGE_ALIASES.get(raw) ?? raw;
}

function normalizeTarget(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return 'unknown';
  if (raw === 'wasm_gc' || raw === 'wasmgc') return 'wasm-gc';
  return raw;
}

function normalizeMode(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  return raw || 'unknown';
}

function parseConfigLabel(label) {
  const text = String(label ?? '').trim();
  const match = /^([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)$/.exec(text);
  if (!match) return { target: '', mode: '' };
  return { target: match[1], mode: match[2] };
}

function normalizeTime(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function parseUpstreamNumber(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  const match = /^#?(\d+)$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function normalizeKnownId(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text || text.toLowerCase() === 'null' || text.toLowerCase() === 'none') return null;
  return text;
}

function toNonNegativeInteger(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : null;
}

// 读取旧 cmd/triage、cmd/fuzz 和 expr 新代码常见的复验证据形状：
//   verification: { status: "stable", runs: 3, matched: 3 }
//   以及 minimization.verification / reduced.verification / verificationStatus /
//   reproduced: "3/3" 等字段。这里只提取证据，不把 stable 当作复核确认。
function normalizeVerification(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const candidates = [
    raw.verification,
    raw.verify,
    raw.reproduction,
    raw.autoReduction?.reproduction,
    raw.minimization?.verification,
    raw.minimized?.verification,
    raw.minimized?.reproduction,
    raw.reduced?.verification,
    raw.reduced?.reproduction,
    raw.review?.verification,
    raw.review?.reproduction,
    raw.triage?.verification,
    raw.triage?.reproduction,
    raw.meta?.verification,
    raw.meta?.reproduction,
    raw.meta?.autoReduction?.reproduction,
  ];
  let source = null;
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      source = { status: candidate.trim() };
      break;
    }
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      source = candidate;
      break;
    }
  }
  if (!source && ['runs', 'matched', 'runsCount', 'matchedRuns', 'stable', 'label']
    .some(key => key in raw)) {
    source = raw;
  }
  let status = source?.status ?? raw.verificationStatus ?? raw.reproductionStatus ??
    raw.verification_status ?? null;
  let runs = toNonNegativeInteger(
    source?.runs ?? source?.runsCount ?? source?.total ??
      raw.verifyRuns ?? raw.verificationRuns ?? raw.runs,
  );
  let matched = toNonNegativeInteger(
    source?.matched ?? source?.matchedRuns ?? source?.matches ??
      raw.matched ?? raw.verificationMatched,
  );
  let stable = typeof source?.stable === 'boolean'
    ? source.stable
    : (typeof raw.verificationStable === 'boolean' ? raw.verificationStable : undefined);
  let reproduced = typeof source?.reproduced === 'boolean'
    ? source.reproduced
    : (typeof raw.reproduced === 'boolean' ? raw.reproduced : undefined);
  for (const candidate of [source?.reproduced, raw.reproduced]) {
    if (typeof candidate !== 'string') continue;
    const match = /^(\d+)\s*\/\s*(\d+)$/.exec(candidate.trim());
    if (match) {
      if (matched === null) matched = Number(match[1]);
      if (runs === null) runs = Number(match[2]);
      break;
    }
  }
  if (!status && stable === true) status = 'stable';
  if (!status && reproduced === true) status = 'stable';
  if (!status && runs !== null && matched !== null) {
    if (runs > 0 && matched === runs) status = 'stable';
    else if (matched > 0) status = 'flaky';
    else status = 'not_reproduced';
  }
  if (stable === undefined && status) stable = status === 'stable';
  if (reproduced === undefined && runs !== null && matched !== null) {
    reproduced = runs > 0 && matched === runs;
  }
  const hasEvidence = Boolean(status) || runs !== null || matched !== null ||
    stable !== undefined || reproduced !== undefined;
  if (!hasEvidence) return null;
  const normalized = {
    status: status ? String(status).trim().toLowerCase() : null,
    runs,
    matched,
    stable: stable ?? null,
    reproduced: reproduced ?? null,
  };
  const label = source?.label ?? raw.reproductionLabel;
  if (typeof label === 'string' && label.trim()) normalized.label = label.trim();
  if (source?.classification) normalized.classification = String(source.classification);
  if (source?.stage) normalized.stage = String(source.stage);
  return normalized;
}

function normalizeAutoReduction(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const auto = raw.autoReduction ?? raw.meta?.autoReduction ?? raw.review?.autoReduction;
  if (!auto || typeof auto !== 'object' || Array.isArray(auto)) return null;
  const reproduction = normalizeVerification(auto.reproduction);
  const cross = auto.crossVerification;
  let crossSummary = null;
  if (cross && typeof cross === 'object' && !Array.isArray(cross)) {
    const configs = Array.isArray(cross.configs) ? cross.configs : [];
    crossSummary = {
      ok: typeof cross.ok === 'boolean' ? cross.ok : null,
      skipped: typeof cross.skipped === 'boolean' ? cross.skipped : null,
      configs: configs.length,
      verified: configs.filter(item => item && item.status === 'verified').length,
    };
  }
  const normalized = {
    attempted: typeof auto.attempted === 'boolean' ? auto.attempted : null,
    ok: typeof auto.ok === 'boolean' ? auto.ok : null,
    fallback: typeof auto.fallback === 'boolean' ? auto.fallback : null,
    reproduction,
    crossVerification: crossSummary,
  };
  if (typeof auto.error === 'string' && auto.error.trim()) {
    normalized.error = auto.error.length > 240
      ? `${auto.error.slice(0, 200)}...`
      : auto.error;
  }
  return normalized;
}

function mergeAutoReduction(a, b) {
  if (!a) return b ? { ...b, reproduction: b.reproduction ? { ...b.reproduction } : null, crossVerification: b.crossVerification ? { ...b.crossVerification } : null } : null;
  if (!b) return { ...a, reproduction: a.reproduction ? { ...a.reproduction } : null, crossVerification: a.crossVerification ? { ...a.crossVerification } : null };
  const out = { ...a };
  for (const key of ['attempted', 'ok', 'fallback', 'error']) {
    if (b[key] !== null && b[key] !== undefined) out[key] = b[key];
  }
  out.reproduction = mergeVerification(a.reproduction, b.reproduction);
  if (b.crossVerification) {
    out.crossVerification = a.crossVerification
      ? { ...a.crossVerification, ...b.crossVerification }
      : { ...b.crossVerification };
  } else if (a.crossVerification) {
    out.crossVerification = { ...a.crossVerification };
  }
  return out;
}

function mergeVerification(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  const out = { ...a };
  for (const key of ['status', 'stable', 'reproduced', 'classification', 'stage']) {
    if (b[key] !== null && b[key] !== undefined) out[key] = b[key];
  }
  for (const key of ['runs', 'matched']) {
    if (b[key] !== null && b[key] !== undefined) out[key] = b[key];
  }
  return out;
}

function verificationFlags(verification) {
  if (!verification) {
    return { stable: false, flaky: false, environment: false, notReproduced: false };
  }
  const status = verification.status ?? null;
  const runs = verification.runs;
  const matched = verification.matched;
  const countsKnown = runs !== null && matched !== null;
  const explicitFlaky = status === 'flaky' || status === 'unstable';
  const environment = [
    'environment_failure',
    'environment-failure',
    'env_failure',
    'infra',
    'timeout',
  ].includes(status);
  const notReproduced = [
    'not_reproduced',
    'not-reproduced',
    'resolved',
    'not_matched',
  ].includes(status) || (countsKnown && matched === 0);
  const countStable = countsKnown && runs >= 3 && matched === runs;
  const countFlaky = countsKnown && matched > 0 && matched < runs;
  const statusStable = status === 'stable' || verification.stable === true;
  const stable = countsKnown
    ? countStable && !explicitFlaky && !environment && !notReproduced &&
      verification.stable !== false
    : statusStable && !explicitFlaky && !environment && !notReproduced;
  const flaky = explicitFlaky || countFlaky;
  return { stable, flaky, environment, notReproduced };
}

function readCaseVerification(raw) {
  const dirs = [raw?.entryDir, raw?.evidence?.path, raw?.evidenceDir, raw?.corpusEntryDir, raw?.dir]
    .filter(value => typeof value === 'string' && value);
  for (const dir of dirs) {
    const casePath = join(dir, 'case.json');
    if (!existsSync(casePath)) continue;
    try {
      const entry = JSON.parse(readFileSync(casePath, 'utf8'));
      const verification = normalizeVerification(entry);
      if (verification) return verification;
    } catch {
      // 损坏的旁路语料不影响主报告归类。
    }
  }
  return null;
}

function directedStrings(value, depth = 0) {
  if (value === null || value === undefined) return [];
  if (typeof value === 'string') return [value];
  if (typeof value === 'number' || typeof value === 'boolean') return [String(value)];
  if (depth >= 4) return [];
  if (Array.isArray(value)) return value.flatMap(item => directedStrings(item, depth + 1));
  if (typeof value === 'object') {
    const parts = [];
    for (const key of ['message', 'stderr', 'stdout', 'error', 'detail', 'signature', 'kind', 'classification', 'type', 'rowKind', 'expected', 'observed']) {
      if (key in value) parts.push(...directedStrings(value[key], depth + 1));
    }
    return parts;
  }
  return [];
}

function rawSearchText(raw) {
  const parts = [];
  for (const key of ['message', 'stderr', 'stdout', 'error', 'detail', 'signature', 'classification', 'kind', 'known']) {
    if (raw && raw[key] !== undefined) parts.push(...directedStrings(raw[key]));
  }
  if (raw?.failure) parts.push(...directedStrings(raw.failure));
  if (raw?.meta) parts.push(...directedStrings(raw.meta));
  return stripAnsi(parts.join('\n')).toLowerCase();
}

function hasCompilerIce(searchText) {
  return /oops, the compiler has encountered an unexpected situation|this is a bug in the compiler/.test(searchText);
}

function semanticCode(raw) {
  const kind = String(raw?.kind ?? raw?.failure?.kind ?? '').trim();
  if (!kind) return '';
  if (kind === 'value_mismatch') {
    const type = raw.type ?? raw.failure?.type ?? 'unknown';
    const parts = [
      'value_mismatch',
      `type=${type}`,
      `row=${raw.rowKind ?? raw.failure?.rowKind ?? '-'}`,
      `input=${raw.inputIndex ?? raw.failure?.inputIndex ?? '-'}`,
    ];
    if (raw.delta !== undefined) parts.push(`delta=${raw.delta}`);
    if (raw.mismatch !== undefined) parts.push(`mismatch=${raw.mismatch}`);
    if (raw.category !== undefined) parts.push(`category=${raw.category}`);
    return parts.join(':');
  }
  if (['missing', 'duplicate', 'unknown', 'malformed'].includes(kind)) {
    const source = raw.failure ?? raw;
    return [
      kind,
      `type=${source.type ?? '-'}`,
      `row=${source.rowKind ?? '-'}`,
      `input=${source.inputIndex ?? '-'}`,
    ].join(':');
  }
  if (kind === 'historical_failure' || kind === 'historical_changed') {
    const inner = raw.failure ? semanticCode(raw.failure) : '';
    return inner || kind;
  }
  return kind;
}

function extractErrorCode(raw, searchText) {
  const semantic = semanticCode(raw);
  if (semantic && !['toolchain_ice', 'execution', 'historical_error', 'ICE', 'BUILD_FAIL', 'TEST_FAIL', 'INVALID_WASM'].includes(semantic)) {
    return semantic;
  }
  if (searchText.includes('link-core') && searchText.includes('not_found') && hasCompilerIce(searchText)) {
    return 'link-core:Not_found';
  }
  if (hasCompilerIce(searchText)) {
    const lines = stripAnsi([
      raw?.message,
      raw?.failure?.message,
      raw?.stderr,
      raw?.failure?.stderr,
      raw?.stdout,
    ].filter(Boolean).join('\n')).split(/\r?\n/);
    const errorLine = lines.find(line => /^\s*Error:\s*\S/.test(line));
    if (errorLine) return normalizeDiagnosticText(errorLine);
    return 'compiler-ice';
  }
  const explicit = raw?.signature ?? raw?.failure?.signature;
  if (explicit) return normalizeDiagnosticText(explicit);
  const message = raw?.message ?? raw?.failure?.message ?? raw?.error ?? raw?.detail;
  if (message) return normalizeDiagnosticText(message);
  const firstLine = stripAnsi(raw?.stderr ?? raw?.failure?.stderr ?? '').split(/\r?\n/)
    .map(line => line.trim()).find(Boolean);
  if (firstLine) return normalizeDiagnosticText(firstLine);
  if (raw?.dir) return `dir:${resolve(String(raw.dir))}`;
  return '';
}

function rawStageValue(raw) {
  const explicit = raw?.stage ?? raw?.meta?.stage;
  if (explicit !== undefined && explicit !== null && String(explicit).trim()) {
    return String(explicit).trim().toLowerCase();
  }
  const dir = typeof raw?.dir === 'string' ? raw.dir : '';
  const fromDir = /(?:^|[\\/])findings[\\/]([^\\/]+)[\\/]/.exec(dir);
  if (fromDir) return String(fromDir[1]).trim().toLowerCase();
  return null;
}

function inferRawStage(raw) {
  return rawStageValue(raw) ?? inferStage(raw);
}

function inferStage(raw) {
  const explicit = rawStageValue(raw);
  if (explicit) return normalizeStage(explicit);
  const kind = String(raw?.kind ?? raw?.failure?.kind ?? '');
  if (['value_mismatch', 'missing', 'duplicate', 'unknown', 'malformed', 'coverage'].includes(kind)) {
    return 'run';
  }
  if (kind === 'toolchain_ice' || kind === 'execution') return 'build';
  if (kind.startsWith('historical_')) {
    const classification = raw?.classification ?? raw?.failure?.classification;
    if (classification === 'toolchain_ice') return 'build';
    if (kind === 'historical_failure' || kind === 'historical_changed') {
      const inner = semanticCode(raw);
      return inner.startsWith('value_mismatch') || inner.startsWith('missing') ? 'run' : 'build';
    }
  }
  if (raw?.signature) {
    const text = String(raw.signature);
    if (text.startsWith('test|')) return 'test';
    if (text.startsWith('crash|')) return 'build';
  }
  return 'unknown';
}

function inferTargetMode(raw) {
  const label = parseConfigLabel(raw?.configLabel);
  const config = raw?.config && typeof raw.config === 'object' ? raw.config : {};
  const target = raw?.target ?? config.target ?? label.target ?? '';
  const mode = raw?.mode ?? config.mode ?? label.mode ?? '';
  return { target: normalizeTarget(target), mode: normalizeMode(mode) };
}

function inferCategory(raw, searchText, errorCode) {
  const classification = String(raw?.classification ?? raw?.failure?.classification ?? '').trim();
  const kind = String(raw?.kind ?? raw?.failure?.kind ?? '').trim();
  if (classification === 'toolchain_ice' || errorCode === 'link-core:Not_found') return 'toolchain_ice';
  if (kind === 'toolchain_ice') return 'toolchain_ice';
  if (hasCompilerIce(searchText)) return 'toolchain_ice';
  if (kind) return kind;
  if (classification) return classification;
  const signature = String(raw?.signature ?? raw?.meta?.signature ?? '');
  if (signature.includes('|')) return signature.split('|')[0] || 'diagnostic';
  return 'diagnostic';
}

function chooseNormalizedDiagnostic(errorCode, raw, searchText) {
  if (errorCode === 'link-core:Not_found') {
    return 'moonc link-core: Error: Not_found (compiler ICE)';
  }
  if (errorCode) return normalizeDiagnosticText(errorCode);
  const text = raw?.stderr ?? raw?.failure?.stderr ?? raw?.message ?? raw?.failure?.message;
  if (text) return normalizeDiagnosticText(text);
  return normalizeDiagnosticText(searchText);
}

function readSourceFromDir(dir) {
  if (typeof dir !== 'string' || !dir) return null;
  const resolved = resolve(dir);
  if (!existsSync(resolved)) return null;
  let stat;
  try {
    stat = statSync(resolved);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) return null;
  let names;
  try {
    names = readdirSync(resolved, { withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
      .filter(name => !['meta.json', 'capsule.json', 'formatted.mbt', 'triage.jsonl', 'manifest.json', 'baseline.mbt'].includes(name))
      .filter(name => /^(?:in\.|main\.|repro\.).*\.mbt$/.test(name) || name.endsWith('.mbt'))
      .sort((a, b) => {
        const rank = name => name.startsWith('in.') || name.startsWith('main.') ? 0 : 1;
        return rank(a) - rank(b) || a.localeCompare(b);
      });
  } catch {
    return null;
  }
  for (const name of names) {
    const file = join(resolved, name);
    try {
      const content = readFileSync(file, 'utf8');
      return { file, hash: shortHash(content, 24) };
    } catch {
      // 读不到源码时退回目录身份，不猜测内容。
    }
  }
  return null;
}

function determineInputIdentity(raw, context) {
  const explicitHash = raw?.inputHash ?? raw?.inputSha ?? raw?.sourceHash ?? raw?.source_sha;
  if (typeof explicitHash === 'string' && explicitHash.trim()) {
    const value = explicitHash.trim();
    return { inputKey: shortHash(`explicit:${value}`, 24), inputRef: value };
  }
  // 同一份语料/证据在实时失败与历史回放中可能分别出现在
  // evidence.id 与 corpusEntryId；两者是同一内容哈希，归一为同一输入。
  const artifactId = normalizeKnownId(raw?.corpusEntryId ?? raw?.evidence?.id ?? raw?.evidenceId);
  if (artifactId) {
    return {
      inputKey: shortHash(`artifact:${artifactId}`, 24),
      inputRef: `artifact:${artifactId}`,
    };
  }
  if (typeof raw?.source === 'string' && raw.source.length > 0) {
    const hash = shortHash(raw.source, 24);
    return { inputKey: hash, inputRef: `source:${hash}` };
  }
  if (typeof raw?.dir === 'string' && raw.dir) {
    const fromDir = readSourceFromDir(raw.dir);
    if (fromDir) {
      return {
        inputKey: fromDir.hash,
        inputRef: `source:${fromDir.hash}`,
        sourceFile: fromDir.file,
      };
    }
    const resolved = resolve(raw.dir);
    return { inputKey: shortHash(`dir:${resolved}`, 24), inputRef: resolved };
  }
  if (raw?.caseId !== undefined && raw.caseId !== null) {
    const material = [
      'case',
      context.seed ?? '-',
      raw.caseId,
      raw.rowKind ?? raw.failure?.rowKind ?? '-',
      raw.inputIndex ?? raw.failure?.inputIndex ?? '-',
      raw.type ?? raw.failure?.type ?? '-',
    ].join(':');
    return { inputKey: shortHash(material, 24), inputRef: material };
  }
  if (raw?.input !== undefined) {
    const text = typeof raw.input === 'string' ? raw.input : JSON.stringify(raw.input);
    const hash = shortHash(text, 24);
    return { inputKey: hash, inputRef: `input:${hash}` };
  }
  const fallback = JSON.stringify({
    kind: raw?.kind ?? raw?.failure?.kind ?? null,
    message: raw?.message ?? raw?.failure?.message ?? null,
    config: raw?.config ?? null,
    signature: raw?.signature ?? null,
    known: raw?.known ?? null,
  });
  const hash = shortHash(fallback, 24);
  return { inputKey: hash, inputRef: `record:${hash}` };
}

function matchKnown(norm) {
  for (const entry of KNOWN_TABLE) {
    if (entry.stage && norm.stage !== 'unknown' && norm.stage !== entry.stage) continue;
    if (entry.targets.length > 0 && !entry.targets.includes(norm.target)) continue;
    if (entry.modes.length > 0 && norm.mode !== 'unknown' && !entry.modes.includes(norm.mode)) continue;
    if (entry.category && norm.category !== entry.category) continue;
    if (entry.diagnosticCodes.length > 0 && !entry.diagnosticCodes.includes(norm.code)) continue;
    if (entry.markers.length > 0 && !entry.markers.every(marker => norm.searchText.includes(marker))) continue;
    if (entry.requiresCompilerIce && !hasCompilerIce(norm.searchText)) continue;
    return entry;
  }
  return null;
}

function extractExplicitReview(raw, sourceKind) {
  const review = raw && typeof raw.review === 'object' && raw.review !== null
    ? raw.review
    : (raw && typeof raw.triage === 'object' && raw.triage !== null ? raw.triage : null);
  let status = review?.status ?? raw?.reviewStatus ?? raw?.triageStatus ?? null;
  let knownId = normalizeKnownId(review?.knownId ?? review?.known ?? raw?.known);
  if (!status && sourceKind === 'cmd_fuzz_triage') {
    status = raw?.status ?? null;
  } else if (!status && raw?.reviewed === true) {
    status = raw?.status ?? null;
  }
  const normalizedStatus = status === null || status === undefined
    ? null
    : String(status).trim().toLowerCase();
  let mapped = null;
  let reason = null;
  if (normalizedStatus) {
    if (normalizedStatus === 'confirmed' || normalizedStatus === 'new') {
      mapped = 'new';
      reason = 'review-confirmed';
    } else if (normalizedStatus === 'known') {
      mapped = 'known';
      reason = 'review-known';
    } else if (normalizedStatus === 'flaky') {
      mapped = 'flaky';
      reason = 'review-flaky';
    } else if ([
      'inconclusive',
      'timeout-only',
      'timeout_only',
      'pin_refused',
      'pin_unavailable',
      'schema_invalid',
      'unreviewed',
      'candidate',
    ].includes(normalizedStatus)) {
      mapped = 'inconclusive';
      reason = normalizedStatus === 'unreviewed' || normalizedStatus === 'candidate'
        ? 'unreviewed'
        : `review-${normalizedStatus}`;
    } else {
      mapped = 'inconclusive';
      reason = `review-${normalizedStatus}`;
    }
  }
  if (knownId !== null && mapped !== 'new') {
    if (mapped === null) {
      mapped = 'known';
      reason = 'review-known';
    }
  }
  if (knownId !== null && mapped === 'new') {
    // 若同时带 confirmed 和 known 编号，保守按已知处理。
    mapped = 'known';
    reason = 'review-known';
  }
  return { status: mapped, reason, knownId };
}

function parseRawUpstreamIds(raw) {
  const ids = [];
  const sources = [
    raw?.upstreamIssue,
    raw?.upstreamIssueId,
    raw?.issue,
    raw?.issues,
    raw?.upstreamIssueIds,
    raw?.known,
    raw?.review?.known,
  ];
  for (const source of sources) {
    const list = Array.isArray(source) ? source : [source];
    for (const item of list) {
      const number = parseUpstreamNumber(item);
      if (number !== null) ids.push(number);
    }
  }
  return ids;
}

function inferDirMetadata(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const dir = typeof raw.dir === 'string' ? raw.dir : '';
  const meta = {};
  if (dir && existsSync(join(dir, 'meta.json'))) {
    try {
      const parsed = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
      if (parsed && typeof parsed === 'object') Object.assign(meta, parsed);
    } catch {
      // 损坏的旁路证据忽略，主记录仍按 JSONL 字段保守归类。
    }
  }
  const fromDir = /(?:^|[\\/])findings[\\/]([^\\/]+)[\\/]([^\\/]+)[\\/]([^\\/]+)/.exec(dir);
  if (fromDir) {
    meta.stage ??= fromDir[1];
    meta.kind ??= fromDir[2];
    meta.signature ??= fromDir[3];
  }
  return meta;
}

function buildNormalizedEvent(rawInput, context) {
  const raw = { ...context.meta, ...(rawInput && typeof rawInput === 'object' ? rawInput : {}) };
  if (context.meta?.signature && !rawInput?.signature) raw.signature = context.meta.signature;
  const searchText = rawSearchText(raw);
  const errorCode = extractErrorCode(raw, searchText);
  const stage = inferStage(raw);
  const rawStage = inferRawStage(raw);
  const { target, mode } = inferTargetMode(raw);
  const category = inferCategory(raw, searchText, errorCode);
  const normalizedDiagnostic = chooseNormalizedDiagnostic(errorCode, raw, searchText);
  const code = errorCode || normalizedDiagnostic;
  const signature = ['v1', stage, target, mode, category, code].join('|');
  const identity = determineInputIdentity(raw, context);
  const review = extractExplicitReview(raw, context.sourceKind);
  const verification = normalizeVerification(raw);
  const autoReduction = normalizeAutoReduction(raw);
  const verified = verificationFlags(verification);
  const known = matchKnown({ stage, target, mode, category, code, searchText });
  const upstreamIds = new Set(parseRawUpstreamIds(raw));
  let status;
  let reason;
  let knownId = null;
  if (known) {
    status = 'known';
    reason = 'known-table';
    knownId = known.id;
    if (known.upstreamIssue) upstreamIds.add(known.upstreamIssue);
  } else if (review.status === 'known') {
    status = 'known';
    reason = review.reason ?? 'review-known';
    knownId = review.knownId ?? 'known';
  } else if (review.status === 'new') {
    if (verification && !verified.stable) {
      // 明确复核说 confirmed，但复验证据显示未稳定复现：保守不晋级。
      if (verified.flaky) {
        status = 'flaky';
        reason = 'verification-flaky';
      } else if (verified.environment) {
        status = 'inconclusive';
        reason = 'verification-environment-failure';
      } else if (verified.notReproduced) {
        status = 'inconclusive';
        reason = 'verification-not-reproduced';
      } else {
        status = 'inconclusive';
        reason = `verification-${verification.status ?? 'unstable'}`;
      }
    } else {
      status = 'new';
      reason = review.reason ?? 'review-confirmed';
    }
  } else if (review.status === 'flaky') {
    status = 'flaky';
    reason = review.reason ?? 'review-flaky';
  } else if (review.status === 'inconclusive') {
    status = 'inconclusive';
    reason = review.reason ?? 'review-inconclusive';
  } else if (verified.flaky) {
    status = 'flaky';
    reason = 'verification-flaky';
  } else if (verified.environment) {
    status = 'inconclusive';
    reason = 'verification-environment-failure';
  } else if (verified.notReproduced) {
    status = 'inconclusive';
    reason = 'verification-not-reproduced';
  } else {
    // stable 复验只是复现证据，没有明确复核时仍保持 unreviewed，不转新。
    status = 'inconclusive';
    reason = 'unreviewed';
  }
  if (review.knownId) {
    const reviewUpstream = parseUpstreamNumber(review.knownId);
    if (reviewUpstream !== null) upstreamIds.add(reviewUpstream);
    if (knownId === null && status === 'known') knownId = review.knownId;
  }
  if (knownId === null && review.knownId && (status === 'known')) knownId = review.knownId;
  const timestamp = normalizeTime(
    raw.timestamp ?? raw.at ?? raw.startedAt ?? raw.finishedAt ??
      context.startedAt ?? context.finishedAt,
  ) ?? context.importedAt;
  const eventMaterial = [
    context.sourceKind,
    context.sourceFile,
    context.location,
    signature,
    identity.inputKey,
    review.status ?? 'none',
    review.knownId ?? 'none',
  ].join('|');
  return {
    eventId: `ev_${shortHash(eventMaterial, 24)}`,
    signature,
    normalizedDiagnostic,
    code,
    category,
    stage,
    rawStage,
    target,
    mode,
    inputKey: identity.inputKey,
    inputRef: identity.inputRef,
    sourceFile: identity.sourceFile ?? raw?.evidence?.sourceFile ?? raw?.sourceFile ??
      raw?.entryDir ?? raw?.dir ?? context.sourceFile,
    timestamp,
    status,
    reason,
    knownId,
    verification,
    autoReduction,
    upstreamIssueIds: [...upstreamIds].sort((a, b) => a - b),
    location: context.location,
    source: context.sourceFile,
  };
}

function readJsonFile(filePath, label) {
  let text;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new InputError(`${label} 读取失败: ${filePath}: ${error.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new InputError(`${label} JSON 解析失败: ${filePath}: ${error.message}`);
  }
}

function resolveRoundFile(reportPath, report, reportFile) {
  const reportDir = dirname(resolve(reportPath));
  const candidates = [];
  if (typeof report?.runDir === 'string' && report.runDir) {
    candidates.push(resolve(report.runDir, reportFile));
  }
  candidates.push(resolve(reportDir, reportFile));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new InputError(`report.json 引用的 round 文件不存在: ${reportFile}（报告 ${reportPath}）`);
}

function enrichFailureVerification(failure, roundDoc = null) {
  if (!failure || typeof failure !== 'object') return failure;
  let merged = readCaseVerification(failure);
  const minimized = Array.isArray(roundDoc?.result?.minimized) ? roundDoc.result.minimized : [];
  for (const item of minimized) {
    if (!item || typeof item !== 'object') continue;
    const matchesId =
      (failure.corpusEntryId && (item.id === failure.corpusEntryId || item.corpusEntryId === failure.corpusEntryId)) ||
      (failure.id && item.id === failure.id);
    const matchesCase = failure.caseId !== undefined && item.caseId !== undefined &&
      String(failure.caseId) === String(item.caseId);
    if (!matchesId && !matchesCase) continue;
    merged = mergeVerification(merged, normalizeVerification(item));
  }
  merged = mergeVerification(merged, normalizeVerification(failure));
  if (!merged) return failure;
  return { ...failure, verification: merged };
}

function semanticEventsFromReport(reportPath, report) {
  const resolvedReport = resolve(reportPath);
  const events = [];
  const warnings = [];
  const sourceFiles = [];
  const seenRoundFiles = new Set();
  const importedAt = new Date().toISOString();

  const pushFailure = (failure, meta, location) => {
    const normalized = buildNormalizedEvent(failure, {
      sourceKind: 'semantic_report',
      sourceFile: meta.sourceFile,
      location,
      importedAt,
      startedAt: meta.startedAt,
      finishedAt: meta.finishedAt,
      seed: meta.seed,
      meta: meta.meta ?? {},
    });
    events.push(normalized);
  };

  const hasSuites = Array.isArray(report?.suites) && report.suites.length > 0;
  let readAnyRound = false;
  for (const suite of Array.isArray(report?.suites) ? report.suites : []) {
    if (!suite || typeof suite !== 'object') continue;
    const roundRuns = Array.isArray(suite.roundRuns) ? suite.roundRuns : [];
    if (roundRuns.length === 0) {
      if (Array.isArray(suite.failures)) {
        const suiteName = String(suite.suite ?? suite.name ?? 'unknown');
        for (let index = 0; index < suite.failures.length; index += 1) {
          pushFailure(
            enrichFailureVerification(suite.failures[index]),
            {
              sourceFile: resolvedReport,
              startedAt: report.startedAt,
              finishedAt: report.finishedAt,
              seed: suite.seed,
            },
            `suite:${suiteName}|inline|failure:${index}`,
          );
        }
      }
      continue;
    }
    for (const roundRun of roundRuns) {
      if (!roundRun || typeof roundRun !== 'object' || typeof roundRun.reportFile !== 'string') {
        throw new InputError(`suite ${suite.suite ?? suite.name ?? 'unknown'} 的 roundRuns 缺少 reportFile`);
      }
      const roundFile = resolveRoundFile(resolvedReport, report, roundRun.reportFile);
      if (seenRoundFiles.has(roundFile)) continue;
      seenRoundFiles.add(roundFile);
      const roundDoc = readJsonFile(roundFile, 'round 报告');
      if (!roundDoc || typeof roundDoc !== 'object' || Array.isArray(roundDoc)) {
        throw new InputError(`round 报告格式无效: ${roundFile}`);
      }
      if (Array.isArray(roundDoc.failures)) {
        readAnyRound = true;
        sourceFiles.push(roundFile);
        const suiteName = String(roundDoc.suite ?? suite.suite ?? suite.name ?? 'unknown');
        const round = roundDoc.round ?? roundRun.round ?? 0;
        const seed = roundDoc.seed ?? roundRun.seed;
        for (let index = 0; index < roundDoc.failures.length; index += 1) {
          const failure = enrichFailureVerification(roundDoc.failures[index], roundDoc);
          pushFailure(
            failure,
            {
              sourceFile: roundFile,
              startedAt: roundDoc.startedAt ?? report.startedAt,
              finishedAt: report.finishedAt,
              seed,
            },
            `suite:${suiteName}|round:${round}|seed:${seed}|failure:${index}`,
          );
        }
      } else {
        warnings.push(`round 报告没有 failures 数组: ${roundFile}`);
      }
    }
  }

  if (!hasSuites && !readAnyRound) {
    // 没有 suites/roundRuns 的合法旧版聚合报告：退回顶层 failures。
    const failures = Array.isArray(report?.failures) ? report.failures : [];
    if (!Array.isArray(report?.failures)) {
      throw new InputError(`report.json 既没有 suites roundRuns 也没有 failures 数组: ${resolvedReport}`);
    }
    for (let index = 0; index < failures.length; index += 1) {
      pushFailure(
        enrichFailureVerification(failures[index]),
        {
          sourceFile: resolvedReport,
          startedAt: report.startedAt,
          finishedAt: report.finishedAt,
        },
        `report|failure:${index}`,
      );
    }
  }
  return { events, warnings, sourceFiles };
}

function parseJsonl(path, text) {
  const lines = text.split(/\r?\n/);
  const entries = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('不是 JSON 对象');
      }
      entries.push({ parsed, lineNumber: index + 1 });
    } catch (error) {
      throw new InputError(`triage JSONL 第 ${index + 1} 行解析失败: ${path}: ${error.message}`);
    }
  }
  return entries;
}

function cmdFuzzEventsFromJsonl(path, entries) {
  const resolvedPath = resolve(path);
  const importedAt = new Date().toISOString();
  const events = [];
  for (const { parsed, lineNumber } of entries) {
    const meta = inferDirMetadata(parsed);
    const raw = { ...parsed };
    if (meta.signature && !raw.signature) raw.signature = meta.signature;
    if (meta.stage && !raw.stage) raw.stage = meta.stage;
    if (meta.kind && !raw.kind) raw.kind = meta.kind;
    if (meta.status && !raw.status) raw.status = meta.status;
    const normalized = buildNormalizedEvent(raw, {
      sourceKind: 'cmd_fuzz_triage',
      sourceFile: resolvedPath,
      location: `line:${lineNumber}`,
      importedAt,
      meta,
    });
    events.push(normalized);
  }
  return { events, warnings: [], sourceFiles: [resolvedPath] };
}

function loadJsonlOrReport(reportPath) {
  const resolved = resolve(reportPath);
  let text;
  try {
    text = readFileSync(resolved, 'utf8');
  } catch (error) {
    throw new InputError(`--report 读取失败: ${resolved}: ${error.message}`);
  }
  const extension = extname(resolved).toLowerCase();
  if (extension === '.jsonl') {
    return { kind: 'cmd_fuzz_triage', ...cmdFuzzEventsFromJsonl(resolved, parseJsonl(resolved, text)) };
  }
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      // 允许把多行 JSONL 文件误命名为 .json：按行解析，若仍失败则报错。
      try {
        const lines = parseJsonl(resolved, text);
        return {
          kind: 'cmd_fuzz_triage',
          ...cmdFuzzEventsFromJsonl(resolved, lines),
        };
      } catch {
        throw new InputError(`--report JSON 解析失败: ${resolved}: ${error.message}`);
      }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new InputError(`--report 顶层必须是 JSON 对象: ${resolved}`);
    }
    if (Array.isArray(parsed.suites) || Array.isArray(parsed.failures)) {
      return {
        kind: 'semantic_report',
        ...semanticEventsFromReport(resolved, parsed),
      };
    }
    if ('dir' in parsed || 'status' in parsed) {
      return {
        kind: 'cmd_fuzz_triage',
        ...cmdFuzzEventsFromJsonl(resolved, [{ parsed, lineNumber: 1 }]),
      };
    }
    throw new InputError(`无法识别 --report 格式（需要 semantic_campaign report.json 或 cmd/fuzz triage JSONL）: ${resolved}`);
  }
  const lines = parseJsonl(resolved, text);
  return {
    kind: 'cmd_fuzz_triage',
    ...cmdFuzzEventsFromJsonl(resolved, lines),
  };
}

function mergeStatus(oldStatus, newStatus) {
  if (oldStatus === 'known' || newStatus === 'known') return 'known';
  if (oldStatus === 'new' || newStatus === 'new') return 'new';
  if (oldStatus === 'flaky' || newStatus === 'flaky') return 'flaky';
  return 'inconclusive';
}

function mergeReason(oldStatus, oldReason, newStatus, newReason) {
  const merged = mergeStatus(oldStatus, newStatus);
  if (merged === 'known') {
    if (oldStatus === 'known' && oldReason && oldReason !== 'unreviewed') return oldReason;
    if (newStatus === 'known' && newReason) return newReason;
  }
  if (merged === 'new') {
    if (oldStatus === 'new' && oldReason) return oldReason;
    if (newStatus === 'new' && newReason) return newReason;
  }
  if (merged === 'flaky') {
    if (oldStatus === 'flaky' && oldReason) return oldReason;
    if (newStatus === 'flaky' && newReason) return newReason;
  }
  if (oldReason === 'unreviewed' && newReason !== 'unreviewed') return newReason;
  return oldReason ?? newReason ?? 'unreviewed';
}

function minTime(a, b) {
  if (!a) return b;
  if (!b) return a;
  return a <= b ? a : b;
}

function maxTime(a, b) {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

function emptyStore() {
  return {
    schemaVersion: SCHEMA_VERSION,
    updatedAt: null,
    clusters: [],
    seenEvents: [],
  };
}

function loadStore(storeDir) {
  const storePath = join(storeDir, STORE_FILE);
  if (!existsSync(storePath)) return { store: emptyStore(), existed: false, storePath };
  let store;
  try {
    store = JSON.parse(readFileSync(storePath, 'utf8'));
  } catch (error) {
    throw new InputError(`store.json 解析失败: ${storePath}: ${error.message}`);
  }
  if (!store || typeof store !== 'object' || Array.isArray(store) ||
      store.schemaVersion !== SCHEMA_VERSION ||
      !Array.isArray(store.clusters) ||
      !Array.isArray(store.seenEvents)) {
    throw new InputError(`store.json 格式无效或版本不兼容: ${storePath}`);
  }
  for (const cluster of store.clusters) {
    if (!cluster || typeof cluster !== 'object' || typeof cluster.signature !== 'string') {
      throw new InputError(`store.json 中存在无效聚类记录: ${storePath}`);
    }
  }
  return { store, existed: true, storePath };
}

async function acquireLock(lockPath, options = {}) {
  const timeoutMs = options.timeoutMs ?? 30000;
  const retryMs = options.retryMs ?? 20;
  const staleMs = options.staleMs ?? 30000;
  const started = Date.now();
  while (true) {
    try {
      const fd = openSync(lockPath, 'wx');
      try {
        writeFileSync(fd, JSON.stringify({
          pid: process.pid,
          acquiredAt: new Date().toISOString(),
        }));
      } finally {
        closeSync(fd);
      }
      return () => {
        try {
          unlinkSync(lockPath);
        } catch {
          // 锁已被清理或不存在时忽略。
        }
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') {
        throw new InputError(`无法创建 store 锁 ${lockPath}: ${error.message}`);
      }
      try {
        const info = statSync(lockPath);
        if (Date.now() - info.mtimeMs > staleMs) {
          try {
            unlinkSync(lockPath);
            continue;
          } catch {
            // 其他进程可能已接管，继续重试。
          }
        }
      } catch {
        // 锁文件可能刚被释放，直接重试。
      }
      if (Date.now() - started > timeoutMs) {
        throw new InputError(`等待 store 锁超时: ${lockPath}`);
      }
      await new Promise(resolveSleep => setTimeout(resolveSleep, retryMs));
    }
  }
}

function writeStore(storeDir, store, findings) {
  mkdirSync(storeDir, { recursive: true });
  const storePath = join(storeDir, STORE_FILE);
  const findingsPath = join(storeDir, FINDINGS_FILE);
  const storeText = JSON.stringify(store, null, 2) + '\n';
  const findingsText = JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    updatedAt: store.updatedAt,
    findings,
  }, null, 2) + '\n';
  const suffix = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const tmpStore = `${storePath}.tmp-${suffix}`;
  const tmpFindings = `${findingsPath}.tmp-${suffix}`;
  writeFileSync(tmpStore, storeText);
  renameSync(tmpStore, storePath);
  writeFileSync(tmpFindings, findingsText);
  renameSync(tmpFindings, findingsPath);
  return { storePath, findingsPath };
}

function cloneCluster(cluster) {
  const rawStages = Array.isArray(cluster.rawStages) && cluster.rawStages.length > 0
    ? [...new Set(cluster.rawStages.map(String))].sort()
    : (cluster.stage ? [String(cluster.stage)] : []);
  const verification = cluster.verification ? { ...cluster.verification } : null;
  return {
    ...cluster,
    rawStage: cluster.rawStage ?? (rawStages.length === 1 ? rawStages[0] : null),
    rawStages,
    stageMetadata: {
      normalized: cluster.stage ?? 'unknown',
      rawStages: [...rawStages],
    },
    verification,
    reproduction: verification ? { ...verification } : null,
    autoReduction: cluster.autoReduction
      ? mergeAutoReduction(null, cluster.autoReduction)
      : null,
    upstreamIssueIds: [...(cluster.upstreamIssueIds ?? [])],
    inputs: (cluster.inputs ?? []).map(item => ({ ...item })),
    sources: [...(cluster.sources ?? [])],
  };
}

function mergeEventsIntoStore(store, events) {
  const seen = new Set(store.seenEvents);
  const clustersBySignature = new Map();
  for (const cluster of store.clusters) {
    clustersBySignature.set(cluster.signature, cloneCluster(cluster));
  }
  let processedEvents = 0;
  let duplicateEvents = 0;
  for (const event of events) {
    if (seen.has(event.eventId)) {
      duplicateEvents += 1;
      continue;
    }
    seen.add(event.eventId);
    processedEvents += 1;
    let cluster = clustersBySignature.get(event.signature);
    if (!cluster) {
      cluster = {
        id: `c_${shortHash(event.signature, 16)}`,
        signature: event.signature,
        normalizedDiagnostic: event.normalizedDiagnostic,
        code: event.code,
        category: event.category,
        stage: event.stage,
        rawStage: event.rawStage ?? event.stage,
        rawStages: [event.rawStage ?? event.stage],
        stageMetadata: {
          normalized: event.stage,
          rawStages: [event.rawStage ?? event.stage],
        },
        target: event.target,
        mode: event.mode,
        status: event.status,
        reason: event.reason,
        knownId: event.knownId,
        verification: event.verification ? { ...event.verification } : null,
        reproduction: event.verification ? { ...event.verification } : null,
        autoReduction: event.autoReduction
          ? mergeAutoReduction(null, event.autoReduction)
          : null,
        upstreamIssueIds: [...event.upstreamIssueIds],
        firstSeen: event.timestamp,
        lastSeen: event.timestamp,
        occurrences: 0,
        inputs: [],
        sources: [],
      };
      clustersBySignature.set(event.signature, cluster);
    }
    const mergedStatus = mergeStatus(cluster.status, event.status);
    const mergedReason = mergeReason(cluster.status, cluster.reason, event.status, event.reason);
    cluster.status = mergedStatus;
    cluster.reason = mergedReason;
    if (event.verification) {
      cluster.verification = mergeVerification(cluster.verification, event.verification);
      cluster.reproduction = { ...cluster.verification };
    }
    if (event.autoReduction) {
      cluster.autoReduction = mergeAutoReduction(cluster.autoReduction, event.autoReduction);
    }
    const observedStage = event.rawStage ?? event.stage;
    if (!Array.isArray(cluster.rawStages)) {
      cluster.rawStages = cluster.stage ? [cluster.stage] : [];
    }
    if (observedStage && !cluster.rawStages.includes(observedStage)) {
      cluster.rawStages.push(observedStage);
    }
    cluster.rawStages = [...new Set(cluster.rawStages.map(String))].sort();
    if (event.rawStage) cluster.rawStage = event.rawStage;
    cluster.stageMetadata = {
      normalized: cluster.stage,
      rawStages: [...cluster.rawStages],
    };
    if (cluster.knownId === null && event.knownId !== null) cluster.knownId = event.knownId;
    if (cluster.status === 'known' && cluster.knownId === null && event.knownId !== null) {
      cluster.knownId = event.knownId;
    }
    const upstream = new Set([...(cluster.upstreamIssueIds ?? []), ...(event.upstreamIssueIds ?? [])]);
    cluster.upstreamIssueIds = [...upstream].sort((a, b) => a - b);
    cluster.firstSeen = minTime(cluster.firstSeen, event.timestamp);
    cluster.lastSeen = maxTime(cluster.lastSeen, event.timestamp);
    cluster.occurrences = Number(cluster.occurrences ?? 0) + 1;
    if (event.source && !cluster.sources.includes(event.source)) {
      cluster.sources.push(event.source);
      if (cluster.sources.length > 32) cluster.sources = cluster.sources.slice(-32);
    }
    let input = cluster.inputs.find(item => item.inputKey === event.inputKey);
    if (!input) {
      input = {
        inputKey: event.inputKey,
        inputRef: event.inputRef,
        sourceFile: event.sourceFile ?? null,
        occurrences: 0,
        firstSeen: event.timestamp,
        lastSeen: event.timestamp,
      };
      cluster.inputs.push(input);
    }
    input.occurrences = Number(input.occurrences ?? 0) + 1;
    input.firstSeen = minTime(input.firstSeen, event.timestamp);
    input.lastSeen = maxTime(input.lastSeen, event.timestamp);
    if (!input.sourceFile && event.sourceFile) input.sourceFile = event.sourceFile;
  }
  const clusters = [...clustersBySignature.values()].sort((a, b) => a.signature.localeCompare(b.signature));
  store.clusters = clusters;
  store.seenEvents = [...seen].sort();
  return { processedEvents, duplicateEvents };
}

function summarizeClusters(clusters) {
  const counts = {
    events: 0,
    clusters: clusters.length,
    inputs: 0,
    known: 0,
    new: 0,
    unknown: 0,
    flaky: 0,
    inconclusive: 0,
    unreviewed: 0,
    confirmedNew: 0,
    findings: 0,
  };
  for (const cluster of clusters) {
    counts.events += Number(cluster.occurrences ?? 0);
    counts.inputs += Array.isArray(cluster.inputs) ? cluster.inputs.length : 0;
    if (cluster.status === 'known') counts.known += 1;
    else if (cluster.status === 'new') counts.new += 1;
    else if (cluster.status === 'flaky') counts.flaky += 1;
    else {
      counts.inconclusive += 1;
      if (typeof cluster.reason === 'string' && cluster.reason.includes('unreviewed')) {
        counts.unreviewed += 1;
      }
    }
  }
  counts.unknown = counts.new;
  counts.confirmedNew = counts.new;
  counts.findings = counts.new;
  return counts;
}

export async function triageReport({ reportPath, storeDir } = {}) {
  const validReportPath = (typeof reportPath === 'string' && reportPath.trim() !== '') ||
    (Array.isArray(reportPath) && reportPath.length > 0 &&
      reportPath.every(item => typeof item === 'string' && item.trim() !== ''));
  if (!validReportPath) {
    throw new InputError('triageReport 需要 reportPath', 2);
  }
  if (typeof storeDir !== 'string' || storeDir.trim() === '') {
    throw new InputError('triageReport 需要 storeDir', 2);
  }
  const absoluteStoreDir = resolve(storeDir);
  const reportFiles = Array.isArray(reportPath) ? reportPath : [reportPath];
  if (reportFiles.length === 0) throw new InputError('至少需要一个 reportPath', 2);
  const allEvents = [];
  const allSources = [];
  const allWarnings = [];
  const inputs = [];
  for (const rawPath of reportFiles) {
    if (typeof rawPath !== 'string' || rawPath.trim() === '') {
      throw new InputError('reportPath 必须是非空字符串', 2);
    }
    const loaded = loadJsonlOrReport(rawPath);
    inputs.push({
      path: resolve(rawPath),
      kind: loaded.kind,
      rawEvents: loaded.events.length,
      files: loaded.sourceFiles.length,
    });
    allEvents.push(...loaded.events);
    allSources.push(...loaded.sourceFiles);
    allWarnings.push(...loaded.warnings);
  }
  mkdirSync(absoluteStoreDir, { recursive: true });
  const releaseLock = await acquireLock(join(absoluteStoreDir, '.triage.lock'));
  try {
    const { store, existed, storePath } = loadStore(absoluteStoreDir);
    const { processedEvents, duplicateEvents } = mergeEventsIntoStore(store, allEvents);
    const counts = summarizeClusters(store.clusters);
    const findings = store.clusters
      .filter(cluster => cluster.status === 'new')
      .map(cluster => cloneCluster(cluster));
    const updatedAt = processedEvents > 0 || !existed
      ? new Date().toISOString()
      : store.updatedAt;
    store.updatedAt = updatedAt;
    const { storePath: writtenStorePath, findingsPath } = writeStore(
      absoluteStoreDir,
      store,
      findings,
    );
    const clusters = store.clusters.map(cluster => cloneCluster(cluster));
    return {
      schemaVersion: SCHEMA_VERSION,
      ok: true,
      reportPath: reportFiles.length === 1 ? resolve(reportFiles[0]) : reportFiles.map(item => resolve(item)),
      storeDir: absoluteStoreDir,
      storeFile: writtenStorePath ?? storePath,
      findingsFile: findingsPath,
      input: {
        kind: inputs.length === 1 ? inputs[0].kind : 'mixed',
        files: [...new Set(allSources)],
        inputs,
        rawEvents: allEvents.length,
        processedEvents,
        duplicateEvents,
      },
      knownTable: KNOWN_TABLE,
      counts,
      clusters,
      records: clusters,
      findings,
      warnings: allWarnings,
    };
  } finally {
    releaseLock();
  }
}

export function parseCliArgs(argv) {
  const result = { help: false, reports: [], store: null };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      result.help = true;
      continue;
    }
    if (!token.startsWith('--')) throw new InputError(`未知位置参数: ${token}`, 2);
    let flag = token;
    let value;
    const eq = token.indexOf('=');
    if (eq !== -1) {
      flag = token.slice(0, eq);
      value = token.slice(eq + 1);
    }
    const takeValue = () => {
      if (value !== undefined) return value;
      if (i + 1 >= argv.length) throw new InputError(`${flag} 缺少参数值`, 2);
      i += 1;
      return argv[i];
    };
    if (flag === '--report' || flag === '--triage') {
      const item = takeValue();
      if (!item) throw new InputError(`${flag} 不能为空`, 2);
      result.reports.push(item);
    } else if (flag === '--store') {
      const item = takeValue();
      if (!item) throw new InputError('--store 不能为空', 2);
      result.store = item;
    } else {
      throw new InputError(`未知选项: ${flag}（使用 --help 查看用法）`, 2);
    }
  }
  return result;
}

export async function main(argv = process.argv.slice(2), context = {}) {
  const stdout = context.stdout ?? process.stdout;
  const stderr = context.stderr ?? process.stderr;
  try {
    const args = parseCliArgs(argv);
    if (args.help) {
      stdout.write(USAGE);
      return 0;
    }
    if (args.reports.length === 0) throw new InputError('缺少 --report', 2);
    if (!args.store) throw new InputError('缺少 --store', 2);
    const result = await triageReport({
      reportPath: args.reports.length === 1 ? args.reports[0] : args.reports,
      storeDir: args.store,
    });
    stdout.write(JSON.stringify(result, null, 2) + '\n');
    return 0;
  } catch (error) {
    stderr.write(`triage: ${error?.message ?? String(error)}\n`);
    return error?.exitCode ?? 1;
  }
}

if (resolve(process.argv[1] ?? '') === SCRIPT_PATH) {
  main().then(code => {
    process.exitCode = code;
  });
}
