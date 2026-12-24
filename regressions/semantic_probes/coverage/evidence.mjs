// Ingest existing local evidence without touching or rewriting it:
//   - legacy cmd/fuzz summaries and afl/qemu coverage reports;
//   - existing real MoonBit sample files (seeds_real*, package seeds);
//   - semantic_campaign reports and per-round result files.

import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { entryId, sha256 } from './corpus.mjs';

const LEGACY_DISCOVERY_SKIP = new Set([
  'semantic_campaign',
  'semantic_probes_corpus',
  'semantic_probes',
  'corpus',
  '_build',
  '_build_emit',
]);

const REAL_FEATURE_PATTERNS = [
  ['async', /\basync\b/],
  ['extern-c', /extern\s+"C"/],
  ['cfg', /(?:#|@)cfg\b/],
  ['struct', /\bstruct\s+[A-Za-z_]/],
  ['enum', /\benum\s+[A-Za-z_]/],
  ['trait', /\btrait\s+[A-Za-z_]/],
  ['impl', /\bimpl\b/],
  ['match', /\bmatch\s+/],
  ['for', /\bfor\s+[A-Za-z_].*\bin\b/],
  ['while', /\bwhile\s+/],
  ['fn', /\bfn\s+[A-Za-z_]/],
  ['derive', /\bderive\s*\(/],
  ['test', /(?:@test\b|\btest\s+")/],
  ['option', /\bOption\[/],
  ['result', /\bResult\[/],
  ['error', /\b(?:Error|raise)\b/],
  ['bytes', /\bBytes\b/],
  ['char', /\bChar\b/],
  ['map', /\bMap\[/],
  ['set', /\bSet\[/],
  ['view', /\bView\b|\.view\(/],
  ['json', /\bJson\b|\.to_json\(/],
];

const REAL_TYPE_PATTERNS = [
  ['int32', /\bInt32\b/],
  ['int64', /\bInt64\b/],
  ['uint32', /\bUInt32\b/],
  ['uint64', /\bUInt64\b/],
  ['float', /\bFloat\b/],
  ['double', /\bDouble\b/],
  ['bool', /\bBool\b/],
  ['byte', /\bByte\b/],
  ['string', /\bString\b/],
  ['array', /\bArray\[/],
];

function safeReadText(path, maxBytes = 4 * 1024 * 1024) {
  const info = statSync(path);
  if (info.size > maxBytes) {
    return {
      text: readFileSync(path).subarray(0, maxBytes).toString('utf8'),
      bytes: info.size,
      truncated: true,
    };
  }
  const buffer = readFileSync(path);
  return { text: buffer.toString('utf8'), bytes: info.size, truncated: false };
}

function relativePath(root, path) {
  const rel = relative(root, path);
  return rel && !rel.startsWith('..') ? rel : path;
}

function listFiles(path, options = {}) {
  const maxDepth = options.maxDepth ?? 3;
  const maxFiles = options.maxFiles ?? 200;
  const extensions = options.extensions ?? null;
  const out = [];
  if (!existsSync(path)) return out;
  const info = statSync(path);
  if (info.isFile()) return [path];
  const queue = [{ dir: path, depth: 0 }];
  while (queue.length > 0 && out.length < maxFiles) {
    const { dir, depth } = queue.shift();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= maxFiles) break;
      if (entry.name === '_build' || entry.name === 'corpus' ||
          entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) queue.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile()) {
        if (!extensions || extensions.some(ext => entry.name.endsWith(ext))) {
          out.push(full);
        }
      }
    }
  }
  return out.sort();
}

function sampleCurve(perInputNew, cumulative, maxPoints = 48) {
  const per = Array.isArray(perInputNew) ? perInputNew.map(Number) : [];
  const cum = Array.isArray(cumulative)
    ? cumulative.map(Number)
    : per.map((_, index) => per.slice(0, index + 1).reduce((a, b) => a + b, 0));
  const length = Math.max(per.length, cum.length);
  if (length === 0) return [];
  const indices = new Set([0, length - 1]);
  if (length <= maxPoints) {
    for (let i = 0; i < length; i += 1) indices.add(i);
  } else {
    for (let i = 1; i < maxPoints - 1; i += 1) {
      indices.add(Math.floor((i * (length - 1)) / (maxPoints - 1)));
    }
  }
  return [...indices].sort((a, b) => a - b).map(index => ({
    input: index + 1,
    new: Number.isFinite(per[index]) ? per[index] : null,
    cumulative: Number.isFinite(cum[index]) ? cum[index] : null,
  }));
}

function numericFields(doc, names) {
  const out = {};
  for (const name of names) {
    if (Number.isFinite(doc[name])) out[name] = doc[name];
  }
  return out;
}

export function normalizeLegacyDocument(doc, source) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return {
      source,
      kind: 'legacy_unknown',
      measured: false,
      reason: 'document is not an object',
    };
  }
  if (typeof doc.schema === 'string' && doc.schema.startsWith('coverage_state')) {
    return null;
  }
  const perInputNew = Array.isArray(doc.per_input_new) ? doc.per_input_new : [];
  const cumulative = Array.isArray(doc.cumulative) ? doc.cumulative : [];
  if (Array.isArray(doc.union_slots) || 'slots' in doc || doc.map_size !== undefined &&
      (doc.tool || '').includes('edge')) {
    const slots = Number.isFinite(doc.slots)
      ? doc.slots
      : Array.isArray(doc.union_slots) ? doc.union_slots.length : null;
    const measured = slots !== null || perInputNew.length > 0;
    return {
      source,
      kind: 'legacy_edges',
      measured,
      tool: doc.tool ?? null,
      corpus: doc.corpus ?? null,
      stage: doc.stage ?? null,
      inputs: Number.isFinite(doc.n) ? doc.n : perInputNew.length,
      mapSize: doc.map_size ?? null,
      slots,
      density: doc.density ?? null,
      newSlots: cumulative.length > 0 ? cumulative[cumulative.length - 1] : null,
      curve: sampleCurve(perInputNew, cumulative),
    };
  }
  if ('funcs' in doc || 'func_count' in doc || 'modules' in doc) {
    const funcCount = Number.isFinite(doc.func_count)
      ? doc.func_count
      : Array.isArray(doc.funcs) ? doc.funcs.length
        : Number.isFinite(doc.funcs) ? doc.funcs : null;
    const measured = funcCount !== null || perInputNew.length > 0;
    return {
      source,
      kind: 'legacy_functions',
      measured,
      tool: doc.tool ?? null,
      corpus: doc.corpus ?? null,
      stage: doc.stage ?? null,
      inputs: Number.isFinite(doc.n) ? doc.n : perInputNew.length,
      funcs: funcCount,
      moduleCount: doc.modules && typeof doc.modules === 'object'
        ? Object.keys(doc.modules).length : null,
      newFuncs: cumulative.length > 0 ? cumulative[cumulative.length - 1] : null,
      curve: sampleCurve(perInputNew, cumulative),
    };
  }
  const fuzzKeys = [
    'it', 't1', 't2', 't2_ok', 't3_ok', 'observed_funcs', 'baseline_funcs',
    'cov_funcs', 'cov_samples', 'coverage_adds', 'edge_new_baseline',
    'edge_new_t1', 'edge_new_t2', 'edge_new_t3', 'trace_completed',
    'trace_failed', 'edge_keys', 'edge_saturated', 'unique_inputs',
  ];
  const hasFuzzFields = fuzzKeys.some(key => key in doc);
  if (hasFuzzFields) {
    const traceCompleted = Number.isFinite(doc.trace_completed)
      ? doc.trace_completed : null;
    const observed = Number.isFinite(doc.observed_funcs) ? doc.observed_funcs : null;
    const baseline = Number.isFinite(doc.baseline_funcs) ? doc.baseline_funcs : null;
    const covFuncs = Number.isFinite(doc.cov_funcs) ? doc.cov_funcs : null;
    const covSamples = Number.isFinite(doc.cov_samples) ? doc.cov_samples : null;
    const edgeNew = ['edge_new_baseline', 'edge_new_t1', 'edge_new_t2', 'edge_new_t3']
      .reduce((sum, key) => sum + (Number.isFinite(doc[key]) ? doc[key] : 0), 0);
    let measured;
    if (traceCompleted !== null) {
      measured = traceCompleted > 0 && (doc.trace_accepted > 0 ||
        (observed ?? 0) > 0 || (baseline ?? 0) > 0 || edgeNew > 0 ||
        (doc.coverage_adds ?? 0) > 0 || (doc.coverage_records ?? 0) > 0);
    } else if (covSamples !== null) {
      measured = covSamples > 0 && (covFuncs ?? 0) > 0;
    } else {
      measured = (observed ?? 0) > 0 || (baseline ?? 0) > 0 || edgeNew > 0 ||
        (doc.coverage_adds ?? 0) > 0;
    }
    return {
      source,
      kind: 'legacy_fuzz_summary',
      measured,
      numbers: numericFields(doc, fuzzKeys),
      baselineFuncs: baseline,
      observedFuncs: observed ?? covFuncs,
      covFuncs,
      covSamples,
      edgeNew,
      edgeSaturated: typeof doc.edge_saturated === 'boolean' ? doc.edge_saturated : null,
      traceCompleted,
      traceFailed: doc.trace_failed ?? null,
      coverageAdds: doc.coverage_adds ?? null,
      uniqueInputs: doc.unique_inputs ?? null,
    };
  }
  return {
    source,
    kind: 'legacy_unknown',
    measured: false,
    reason: 'no recognized coverage fields',
  };
}

function normalizeStateLine(line) {
  let doc;
  try {
    doc = JSON.parse(line);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== 'object' ||
      !String(doc.schema ?? '').startsWith('coverage_state')) return null;
  return {
    kind: 'legacy_state',
    measured: Number.isFinite(doc.cases) || Number.isFinite(doc.adds),
    epoch: doc.epoch ?? null,
    cases: doc.cases ?? null,
    adds: doc.adds ?? null,
    owners: doc.owners ?? null,
  };
}

function discoverLegacyReports(root) {
  const outDir = resolve(root, 'out');
  if (!existsSync(outDir) || !statSync(outDir).isDirectory()) return [];
  const directoryReports = [];
  const rootReports = [];
  const queue = [{ dir: outDir, depth: 1 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.') || LEGACY_DISCOVERY_SKIP.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 3) queue.push({ dir: full, depth: depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      if (depth === 1) {
        if (/(cov|coverage|fuzz|metrics|summary|report).*\.(json|jsonl)$/i.test(entry.name)) {
          rootReports.push(full);
        }
      } else if (entry.name === 'summary.json' ||
                 entry.name === 'coverage_state.jsonl' ||
                 entry.name === 'metrics.json') {
        directoryReports.push(full);
      }
    }
  }
  const withMtime = rootReports.map(path => {
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(path).mtimeMs;
    } catch {
      mtimeMs = 0;
    }
    return { path, mtimeMs };
  });
  withMtime.sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.path.localeCompare(b.path));
  const selected = [
    ...directoryReports.sort(),
    ...withMtime.slice(0, 24).map(item => item.path),
  ];
  return [...new Set(selected)];
}

function discoverCampaignReports(root) {
  const base = resolve(root, 'out', 'semantic_campaign');
  if (!existsSync(base) || !statSync(base).isDirectory()) return [];
  const out = [];
  const direct = join(base, 'report.json');
  if (existsSync(direct) && statSync(direct).isFile()) out.push(direct);
  for (const name of readdirSync(base).sort()) {
    const report = join(base, name, 'report.json');
    if (existsSync(report) && statSync(report).isFile()) out.push(report);
  }
  return out;
}

function discoverRealSampleRoots(root) {
  const out = [];
  try {
    const entries = readdirSync(root, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith('seeds_real')) {
        out.push(join(root, entry.name));
      }
    }
  } catch {
    // Root is not listable; no real samples are discovered.
  }
  const packageSeeds = resolve(root, 'regressions', 'package_seeds');
  if (existsSync(packageSeeds) && statSync(packageSeeds).isDirectory()) {
    out.push(packageSeeds);
  }
  return out;
}

function collectSpecFiles(spec, root, kind) {
  if (spec === undefined) {
    if (kind === 'legacy') return discoverLegacyReports(root);
    if (kind === 'campaign') return discoverCampaignReports(root);
    return discoverRealSampleRoots(root);
  }
  const list = Array.isArray(spec) ? spec : [spec];
  const out = [];
  for (const item of list) {
    const path = isAbsolute(item) ? item : resolve(root, item);
    if (!existsSync(path)) {
      out.push({ missing: path });
      continue;
    }
    const info = statSync(path);
    if (info.isFile()) {
      out.push(path);
      continue;
    }
    if (kind === 'campaign') {
      const direct = join(path, 'report.json');
      if (existsSync(direct)) out.push(direct);
      for (const name of readdirSync(path).sort()) {
        const child = join(path, name, 'report.json');
        if (existsSync(child) && statSync(child).isFile()) out.push(child);
      }
    } else if (kind === 'real') {
      out.push(path);
    } else {
      out.push(...listFiles(path, {
        maxDepth: 3,
        maxFiles: 200,
        extensions: ['.json', '.jsonl'],
      }));
    }
  }
  return out;
}

function legacyFeatures(report) {
  const features = new Set([`compiler:${report.kind}`]);
  if (report.measured) features.add('compiler:coverage:measured');
  else features.add('compiler:coverage:unknown');
  if (report.corpus) features.add(`compiler:corpus:${report.corpus}`);
  if (report.stage) features.add(`compiler:stage:${report.stage}`);
  if (report.tool) features.add(`compiler:tool:${report.tool}`);
  return [...features].sort();
}

function ingestLegacy({ root, spec, errors }) {
  const explicit = spec !== undefined;
  const files = collectSpecFiles(spec, root, 'legacy');
  const reports = [];
  const entries = [];
  for (const item of files) {
    if (item && typeof item === 'object' && item.missing) {
      errors.push({
        origin: 'legacy_cmd_fuzz',
        source: item.missing,
        kind: 'evidence_missing',
        message: 'legacy report does not exist',
      });
      continue;
    }
    const rel = relativePath(root, item);
    let text;
    try {
      text = readFileSync(item, 'utf8');
    } catch (error) {
      errors.push({
        origin: 'legacy_cmd_fuzz',
        source: rel,
        kind: 'evidence_read_error',
        message: error.message,
      });
      continue;
    }
    const hash = sha256(text);
    const docs = [];
    if (item.endsWith('.jsonl')) {
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        const doc = normalizeStateLine(line);
        if (doc) docs.push(doc);
      }
    } else {
      try {
        docs.push(normalizeLegacyDocument(JSON.parse(text), rel));
      } catch (error) {
        errors.push({
          origin: 'legacy_cmd_fuzz',
          source: rel,
          kind: 'evidence_parse_error',
          message: error.message,
        });
        continue;
      }
    }
    const useful = docs.filter(Boolean);
    if (useful.length === 0) {
      reports.push({
        source: rel,
        kind: 'legacy_non_tracking',
        measured: false,
        reason: 'no coverage tracking records',
      });
      entries.push({
        key: `legacy:${rel}:${hash}`,
        kind: 'evidence_legacy_report',
        source: 'historical',
        origin: 'legacy_cmd_fuzz',
        features: ['compiler:coverage:unknown'],
        payload: { source: rel, measured: false, historical: true },
        prunable: false,
      });
      if (explicit) {
        errors.push({
          origin: 'legacy_cmd_fuzz',
          source: rel,
          kind: 'evidence_tracking_unusable',
          message: 'explicit legacy report has no usable coverage tracking fields',
        });
      }
      continue;
    }
    for (const report of useful) {
      reports.push(report);
      const features = report.kind === 'legacy_state'
        ? ['compiler:legacy_state', report.measured ? 'compiler:coverage:measured' : 'compiler:coverage:unknown']
        : legacyFeatures(report);
      entries.push({
        key: `legacy:${rel}:${hash}:${report.kind}`,
        kind: 'evidence_legacy_report',
        source: 'historical',
        origin: 'legacy_cmd_fuzz',
        features: [...new Set(features)].sort(),
        payload: { source: rel, kind: report.kind, measured: report.measured, historical: true },
        prunable: false,
      });
      if (explicit && !report.measured) {
        errors.push({
          origin: 'legacy_cmd_fuzz',
          source: rel,
          kind: 'evidence_tracking_unusable',
          message: `explicit legacy report ${report.kind} has no usable tracking data`,
        });
      }
    }
  }
  const measuredReports = reports.filter(report => report.measured);
  const summary = {
    source: 'historical',
    measuredInCurrentRun: false,
    explicit,
    discovered: !explicit,
    status: measuredReports.length > 0 ? 'measured' : 'unknown',
    reportCount: reports.length,
    measuredCount: measuredReports.length,
    sources: [...new Set(reports.map(report => report.source))],
    observedFuncs: null,
    baselineFuncs: null,
    edgeKeys: null,
    edgeNew: null,
    coverageAdds: null,
    traceCompleted: null,
    traceFailed: null,
    edgeSaturated: null,
    curves: [],
  };
  for (const report of measuredReports) {
    if (report.kind === 'legacy_edges') {
      summary.edgeKeys = Math.max(summary.edgeKeys ?? 0, report.slots ?? 0);
      summary.edgeNew = (summary.edgeNew ?? 0) + (report.newSlots ?? 0);
      if (report.curve.length > 0) {
        summary.curves.push({ source: report.source, kind: 'edges', curve: report.curve });
      }
    } else if (report.kind === 'legacy_functions') {
      summary.observedFuncs = Math.max(summary.observedFuncs ?? 0, report.funcs ?? 0);
      if (report.curve.length > 0) {
        summary.curves.push({ source: report.source, kind: 'functions', curve: report.curve });
      }
    } else if (report.kind === 'legacy_fuzz_summary') {
      if (report.observedFuncs !== null) {
        summary.observedFuncs = Math.max(summary.observedFuncs ?? 0, report.observedFuncs);
      }
      if (report.baselineFuncs !== null) {
        summary.baselineFuncs = Math.max(summary.baselineFuncs ?? 0, report.baselineFuncs);
      }
      if (report.numbers.edge_keys !== undefined) {
        summary.edgeKeys = Math.max(summary.edgeKeys ?? 0, report.numbers.edge_keys);
      }
      summary.edgeNew = (summary.edgeNew ?? 0) + (report.edgeNew ?? 0);
      if (report.coverageAdds !== null) {
        summary.coverageAdds = (summary.coverageAdds ?? 0) + report.coverageAdds;
      }
      if (report.traceCompleted !== null) {
        summary.traceCompleted = (summary.traceCompleted ?? 0) + report.traceCompleted;
      }
      if (report.traceFailed !== null) {
        summary.traceFailed = (summary.traceFailed ?? 0) + report.traceFailed;
      }
      if (report.edgeSaturated !== null) {
        summary.edgeSaturated = summary.edgeSaturated === null
          ? report.edgeSaturated : summary.edgeSaturated || report.edgeSaturated;
      }
    } else if (report.kind === 'legacy_state') {
      if (report.adds !== null) {
        summary.coverageAdds = (summary.coverageAdds ?? 0) + report.adds;
      }
    }
  }
  return { reports, entries, summary };
}

function ingestRealSamples({ root, spec, maxSamplesPerRoot, errors }) {
  const roots = collectSpecFiles(spec, root, 'real');
  const entries = [];
  const samples = [];
  const rootSummaries = [];
  const seenHashes = new Set();
  let duplicates = 0;
  const limit = Number.isInteger(maxSamplesPerRoot) && maxSamplesPerRoot > 0
    ? maxSamplesPerRoot : 16;
  for (const item of roots) {
    if (item && typeof item === 'object' && item.missing) {
      errors.push({
        origin: 'real_project_sample',
        source: item.missing,
        kind: 'evidence_missing',
        message: 'real sample root does not exist',
      });
      continue;
    }
    const files = listFiles(item, {
      maxDepth: 3,
      maxFiles: 200,
      extensions: ['.mbt'],
    }).slice(0, limit);
    const rootLabel = relativePath(root, item);
    rootSummaries.push({ root: rootLabel, sampled: files.length });
    for (const file of files) {
      const rel = relativePath(root, file);
      let content;
      try {
        content = safeReadText(file, 256 * 1024);
      } catch (error) {
        errors.push({
          origin: 'real_project_sample',
          source: rel,
          kind: 'evidence_read_error',
          message: error.message,
        });
        continue;
      }
      const hash = sha256(`${content.bytes}:${content.text}`);
      if (seenHashes.has(hash)) {
        duplicates += 1;
        continue;
      }
      seenHashes.add(hash);
      const features = new Set(['real:sample']);
      for (const [name, pattern] of REAL_FEATURE_PATTERNS) {
        if (pattern.test(content.text)) features.add(`real:construct:${name}`);
      }
      for (const [name, pattern] of REAL_TYPE_PATTERNS) {
        if (pattern.test(content.text)) features.add(`real:type:${name}`);
      }
      const sample = {
        path: rel,
        root: rootLabel,
        bytes: content.bytes,
        hash,
        truncated: content.truncated,
        features: [...features].sort(),
        key: `real:${hash}`,
        kind: 'evidence_real_sample',
        source: 'historical',
        origin: 'real_project_sample',
        prunable: false,
        payload: {
          path: rel,
          root: rootLabel,
          bytes: content.bytes,
          truncated: content.truncated,
          historical: true,
        },
      };
      entries.push(sample);
      samples.push({
        id: entryId(sample.key),
        path: rel,
        root: rootLabel,
        bytes: content.bytes,
        features: sample.features,
      });
    }
  }
  const featureCounts = {};
  for (const sample of samples) {
    for (const feature of sample.features) {
      featureCounts[feature] = (featureCounts[feature] ?? 0) + 1;
    }
  }
  return {
    entries,
    summary: {
      source: 'historical',
      measuredInCurrentRun: false,
      status: samples.length > 0 ? 'measured' : 'unknown',
      roots: rootSummaries,
      sampled: samples.length,
      duplicates,
      featureCounts,
      samples,
    },
  };
}

function ingestCampaigns({ root, spec, errors }) {
  const explicit = spec !== undefined;
  const files = collectSpecFiles(spec, root, 'campaign');
  const reports = [];
  const entries = [];
  const campaigns = [];
  for (const item of files) {
    if (item && typeof item === 'object' && item.missing) {
      errors.push({
        origin: 'semantic_campaign',
        source: item.missing,
        kind: 'evidence_missing',
        message: 'campaign report does not exist',
      });
      continue;
    }
    const rel = relativePath(root, item);
    let text;
    let report;
    try {
      text = readFileSync(item, 'utf8');
      report = JSON.parse(text);
    } catch (error) {
      errors.push({
        origin: 'semantic_campaign',
        source: rel,
        kind: 'evidence_parse_error',
        message: error.message,
      });
      continue;
    }
    if (!report || typeof report !== 'object' || !Array.isArray(report.suites)) {
      reports.push({ source: rel, measured: false, reason: 'missing suites array' });
      if (explicit) {
        errors.push({
          origin: 'semantic_campaign',
          source: rel,
          kind: 'evidence_tracking_unusable',
          message: 'explicit semantic_campaign report has no suites array',
        });
      }
      continue;
    }
    const hash = sha256(text);
    const runDir = report.runDir && existsSync(report.runDir)
      ? report.runDir : resolve(item, '..');
    const normalized = {
      source: rel,
      runId: report.runId ?? basename(resolve(item, '..')),
      ok: report.ok === true,
      checks: Number.isFinite(report.checks) ? report.checks : 0,
      durationMs: Number.isFinite(report.durationMs) ? report.durationMs : null,
      options: report.options ?? null,
      suites: [],
      rounds: [],
      measured: false,
    };
    for (const suite of report.suites) {
      if (!suite || typeof suite !== 'object') continue;
      const suiteInfo = {
        suite: suite.suite ?? 'unknown',
        ok: suite.ok === true,
        checks: Number.isFinite(suite.checks) ? suite.checks : 0,
        rounds: Number.isFinite(suite.rounds) ? suite.rounds : null,
        durationMs: Number.isFinite(suite.durationMs) ? suite.durationMs : null,
        targets: Array.isArray(suite.targets) ? suite.targets : null,
        modes: Array.isArray(suite.modes) ? suite.modes : null,
      };
      normalized.suites.push(suiteInfo);
      if (suiteInfo.checks > 0) normalized.measured = true;
      const features = new Set([
        `campaign:suite:${suiteInfo.suite}`,
        `campaign:run:${normalized.runId}`,
      ]);
      if (suiteInfo.ok) features.add('campaign:suite_ok');
      const roundSummaries = [];
      const roundRuns = Array.isArray(suite.roundRuns) ? suite.roundRuns : [];
      for (const run of roundRuns.slice(0, 64)) {
        const file = run?.reportFile;
        if (!file) continue;
        const roundPath = isAbsolute(file) ? file : join(runDir, file);
        if (!existsSync(roundPath)) continue;
        let doc;
        try {
          doc = JSON.parse(readFileSync(roundPath, 'utf8'));
        } catch (error) {
          errors.push({
            origin: 'semantic_campaign',
            source: relativePath(root, roundPath),
            kind: 'evidence_parse_error',
            message: error.message,
          });
          continue;
        }
        const result = doc.result && typeof doc.result === 'object' ? doc.result : doc;
        const types = Array.isArray(result.coveredTypes) ? result.coveredTypes : [];
        const featureCounts = result.featureCounts && typeof result.featureCounts === 'object'
          ? result.featureCounts : {};
        const missing = Array.isArray(result.missingFeatures) ? result.missingFeatures : [];
        const configs = result.configs && typeof result.configs === 'object'
          ? {
            total: result.configs.total ?? null,
            passed: result.configs.passed ?? null,
            failed: result.configs.failed ?? null,
          } : null;
        const round = {
          suite: suiteInfo.suite,
          round: doc.round ?? run.round ?? roundSummaries.length,
          seed: result.seed ?? doc.seed ?? null,
          count: result.count ?? null,
          depth: result.depth ?? null,
          ok: doc.ok === true || result.ok === true,
          checks: Number.isFinite(result.checks) ? result.checks
            : Number.isFinite(doc.checks) ? doc.checks : 0,
          durationMs: Number.isFinite(doc.durationMs) ? doc.durationMs : result.durationMs ?? null,
          coveredTypes: types,
          featureCounts,
          missingFeatures: missing,
          configs,
          corpus: result.corpus ? {
            saved: Array.isArray(result.corpus.saved) ? result.corpus.saved.length : 0,
            duplicates: Array.isArray(result.corpus.duplicates) ? result.corpus.duplicates.length : 0,
          } : null,
          features: [],
        };
        for (const type of types) {
          features.add(`campaign:type:${type}`);
          features.add(`expr:type:${type}`);
        }
        for (const name of Object.keys(featureCounts)) {
          features.add(`campaign:feature:${name}`);
          features.add(`expr:feature:${name}`);
        }
        for (const name of missing) features.add(`campaign:missing_feature:${name}`);
        for (const config of result.configs?.details ?? []) {
          if (config?.ok) features.add(`campaign:config:${config.target}/${config.mode}`);
          if (config?.ok) round.features.push(`campaign:config:${config.target}/${config.mode}`);
        }
        round.features.unshift(`campaign:suite:${suiteInfo.suite}`);
        roundSummaries.push(round);
        normalized.rounds.push(round);
      }
      const entry = {
        key: `campaign:${rel}:${hash}:${suiteInfo.suite}`,
        kind: 'evidence_campaign_suite',
        source: 'historical',
        origin: 'semantic_campaign',
        features: [...features].sort(),
        payload: {
          source: rel,
          suite: suiteInfo.suite,
          checks: suiteInfo.checks,
          rounds: roundSummaries.length,
          historical: true,
        },
        prunable: false,
      };
      entries.push(entry);
    }
    campaigns.push(normalized);
    reports.push({ source: rel, measured: normalized.measured, runId: normalized.runId });
  }
  const measured = campaigns.filter(campaign => campaign.measured);
  return {
    entries,
    summary: {
      source: 'historical',
      measuredInCurrentRun: false,
      explicit,
      status: measured.length > 0 ? 'measured' : 'unknown',
      reportCount: reports.length,
      measuredCount: measured.length,
      sources: campaigns.map(campaign => campaign.source),
      verifiedChecks: measured.reduce((sum, campaign) => sum + campaign.checks, 0),
      suites: campaigns.flatMap(campaign => campaign.suites.map(suite => ({
        source: campaign.source,
        runId: campaign.runId,
        ...suite,
      }))),
      rounds: campaigns.flatMap(campaign => campaign.rounds.map(round => ({
        source: campaign.source,
        runId: campaign.runId,
        ...round,
      }))),
      reports,
    },
  };
}

export function importEvidence(options = {}) {
  const root = resolve(options.root ?? process.cwd());
  const errors = [];
  const legacy = ingestLegacy({
    root,
    spec: options.legacyReports,
    errors,
  });
  const campaigns = ingestCampaigns({
    root,
    spec: options.campaignReports,
    errors,
  });
  const realSamples = ingestRealSamples({
    root,
    spec: options.realSamples,
    maxSamplesPerRoot: options.maxRealSamplesPerRoot,
    errors,
  });
  return {
    root,
    errors,
    legacy: {
      ...legacy.summary,
      errors: errors.filter(item => item.origin === 'legacy_cmd_fuzz'),
    },
    campaigns: {
      ...campaigns.summary,
      errors: errors.filter(item => item.origin === 'semantic_campaign'),
    },
    realSamples: {
      ...realSamples.summary,
      errors: errors.filter(item => item.origin === 'real_project_sample'),
    },
    entries: [...legacy.entries, ...campaigns.entries, ...realSamples.entries],
  };
}
