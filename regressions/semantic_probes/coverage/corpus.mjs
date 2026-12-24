// Persistent coverage corpus: atomic JSON state, input deduplication and
// coverage-preserving pruning.

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export const CORPUS_SCHEMA = 'semantic_coverage_corpus/v1';
export const STATE_FILE = 'state.json';

export class CorpusError extends Error {
  constructor(message, path) {
    super(message);
    this.name = 'CorpusError';
    this.path = path;
  }
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && Object.is(value, -0)) return '"-0"';
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map(key =>
    `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

export function sha256(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

export function entryId(key) {
  return `e_${sha256(key).slice(0, 20)}`;
}

export function normalizeEntry(entry) {
  const features = [...new Set((entry.features ?? []).map(String))].sort();
  return {
    ...entry,
    features,
    id: entry.id ?? entryId(entry.key),
  };
}

export function emptyState() {
  return {
    schema: CORPUS_SCHEMA,
    version: 1,
    entries: [],
    seenKeys: [],
    history: [],
    evidence: null,
    lastPrune: null,
  };
}

export function validateState(value, path = STATE_FILE) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CorpusError('corpus state must be an object', path);
  }
  if (value.schema !== CORPUS_SCHEMA) {
    throw new CorpusError(`unsupported corpus schema ${JSON.stringify(value.schema)}`, path);
  }
  if (!Array.isArray(value.entries)) {
    throw new CorpusError('corpus entries must be an array', path);
  }
  for (const [index, entry] of value.entries.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new CorpusError(`corpus entry ${index} must be an object`, path);
    }
    if (typeof entry.key !== 'string' || entry.key.length === 0) {
      throw new CorpusError(`corpus entry ${index} has no key`, path);
    }
    if (!Array.isArray(entry.features) ||
        entry.features.some(feature => typeof feature !== 'string')) {
      throw new CorpusError(`corpus entry ${index} features must be strings`, path);
    }
  }
  return value;
}

export function loadState(corpusDir) {
  const statePath = join(corpusDir, STATE_FILE);
  if (!existsSync(statePath)) {
    return { exists: false, state: emptyState(), path: statePath };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (error) {
    throw new CorpusError(`cannot parse corpus state: ${error.message}`, statePath);
  }
  const state = validateState(parsed, statePath);
  if (!Array.isArray(state.history)) state.history = [];
  if (!Array.isArray(state.seenKeys)) {
    state.seenKeys = state.entries.map(entry => entry.key);
  } else {
    state.seenKeys = [...new Set([
      ...state.seenKeys,
      ...state.entries.map(entry => entry.key),
    ])];
  }
  if (state.lastPrune === undefined) state.lastPrune = null;
  if (state.evidence === undefined) state.evidence = null;
  return { exists: true, state, path: statePath };
}

export function saveState(corpusDir, state) {
  const statePath = join(corpusDir, STATE_FILE);
  mkdirSync(dirname(statePath), { recursive: true });
  const tempPath = `${statePath}.tmp-${process.pid}`;
  const seenKeys = [...new Set([
    ...(Array.isArray(state.seenKeys) ? state.seenKeys : []),
    ...state.entries.map(entry => entry.key),
  ])];
  const text = `${JSON.stringify({
    ...state,
    schema: CORPUS_SCHEMA,
    version: 1,
    seenKeys,
    entries: state.entries.map(normalizeEntry),
  }, null, 2)}\n`;
  writeFileSync(tempPath, text, 'utf8');
  renameSync(tempPath, statePath);
  return statePath;
}

export function mergeEntry(state, incoming) {
  const entry = normalizeEntry(incoming);
  if (!Array.isArray(state.seenKeys)) {
    state.seenKeys = state.entries.map(item => item.key);
  }
  const existing = state.entries.find(item => item.key === entry.key);
  if (!existing) {
    if (state.seenKeys.includes(entry.key)) {
      return { added: false, duplicate: true, updated: false, entry };
    }
    state.entries.push(entry);
    state.seenKeys.push(entry.key);
    return { added: true, duplicate: false, updated: false, entry };
  }
  if (!state.seenKeys.includes(entry.key)) state.seenKeys.push(entry.key);
  let updated = false;
  if (entry.verified !== undefined && entry.verified !== null &&
      (existing.verified === undefined || existing.verified === null)) {
    existing.verified = entry.verified;
    updated = true;
  } else if (entry.verified === false && existing.verified !== false) {
    existing.verified = false;
    updated = true;
  }
  if (entry.verification && entry.verification.checks > 0) {
    const previous = existing.verification?.checks ?? 0;
    if (entry.verification.checks > previous) {
      existing.verification = entry.verification;
      updated = true;
    }
  }
  const before = existing.features.length;
  existing.features = [...new Set([...existing.features, ...entry.features])].sort();
  if (existing.features.length !== before) updated = true;
  return { added: false, duplicate: true, updated, entry: existing };
}

export function upsertEntries(state, entries) {
  const result = {
    added: [],
    duplicates: [],
    updated: [],
  };
  for (const incoming of entries) {
    const merge = mergeEntry(state, incoming);
    if (merge.added) result.added.push(merge.entry.id);
    else {
      result.duplicates.push(merge.entry.id);
      if (merge.updated) result.updated.push(merge.entry.id);
    }
  }
  return result;
}

export function featureUnionOf(entries) {
  const features = new Set();
  for (const entry of entries) {
    for (const feature of entry.features ?? []) features.add(feature);
  }
  return [...features].sort();
}

// Coverage-preserving prune: protected entries (external evidence) stay; for
// prunable entries, greedily keep a deterministic set cover of every feature.
// If maxEntries is too small, coverage wins and capExceeded is reported.
export function pruneEntries(entries, options = {}) {
  const normalized = entries.map(normalizeEntry);
  const coverageBefore = featureUnionOf(normalized);
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0
    ? options.maxEntries
    : null;
  const protectedEntries = normalized.filter(entry => entry.prunable === false);
  const candidates = normalized.filter(entry => entry.prunable !== false);
  const chosen = new Set(protectedEntries.map(entry => entry.key));
  const covered = new Set();
  for (const entry of protectedEntries) {
    for (const feature of entry.features) covered.add(feature);
  }
  const uncovered = () => coverageBefore.filter(feature => !covered.has(feature));
  while (uncovered().length > 0) {
    let best = null;
    let bestGain = 0;
    for (const entry of candidates) {
      if (chosen.has(entry.key)) continue;
      let gain = 0;
      for (const feature of entry.features) {
        if (!covered.has(feature)) gain += 1;
      }
      if (gain <= 0) continue;
      const cost = Number.isFinite(entry.astSize) ? Number(entry.astSize) : 1;
      if (best === null || gain > bestGain ||
          (gain === bestGain && (cost < best.cost ||
            (cost === best.cost && entry.id < best.entry.id)))) {
        best = { entry, cost };
        bestGain = gain;
      }
    }
    if (best === null) break;
    chosen.add(best.entry.key);
    for (const feature of best.entry.features) covered.add(feature);
  }
  const retained = normalized.filter(entry => chosen.has(entry.key));
  const coverageAfter = featureUnionOf(retained);
  const preserved = coverageBefore.length === coverageAfter.length &&
    coverageBefore.every((feature, index) => feature === coverageAfter[index]);
  const capExceeded = maxEntries !== null && retained.length > maxEntries;
  return {
    entries: retained,
    before: normalized.length,
    after: retained.length,
    removed: normalized.length - retained.length,
    coverageBefore,
    coverageAfter,
    coveragePreserved: preserved,
    uniqueFeatures: coverageAfter.length,
    maxEntries,
    capExceeded,
  };
}
