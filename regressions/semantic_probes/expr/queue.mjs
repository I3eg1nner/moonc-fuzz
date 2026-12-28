// Interesting queue: generated cases kept because they introduced features the
// universe had not seen.  It is the lane's parent pool for later mutation and
// scheduling, kept apart from the failure corpus (`<corpus>/<id>/case.json`)
// so that failure replay never picks it up.
//
// Layout:
//   <corpus>/interesting/index.json      insertion order of the kept ids
//   <corpus>/interesting/universe.json   feature counts
//   <corpus>/interesting/<id>/case.json  one kept case (ast, inputs, variants)

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { canonicalString } from './ast.mjs';
import { FeatureUniverse } from './coverage.mjs';

export const INTERESTING_DIR = 'interesting';
export const INTERESTING_CAP_DEFAULT = 1000;

export function interestingDir(corpusDir) {
  return join(corpusDir, INTERESTING_DIR);
}

export function interestingEntryId({ features, ast, inputs, emi }) {
  const material = canonicalString({ features, ast, inputs, emi: emi ?? null });
  return 'i_' + createHash('sha256').update(material).digest('hex').slice(0, 20);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function loadUniverse(corpusDir) {
  const value = readJson(join(interestingDir(corpusDir), 'universe.json'));
  return FeatureUniverse.fromJSON(value);
}

export function saveUniverse(corpusDir, universe) {
  const dir = interestingDir(corpusDir);
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, 'universe.json'), universe.toJSON());
}

function loadIndex(corpusDir) {
  const value = readJson(join(interestingDir(corpusDir), 'index.json'));
  const ids = value && Array.isArray(value.ids) ? value.ids.filter(id => typeof id === 'string') : [];
  return ids;
}

function saveIndex(corpusDir, ids) {
  const dir = interestingDir(corpusDir);
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, 'index.json'), { version: 1, ids });
}

export function loadInteresting(corpusDir) {
  const dir = interestingDir(corpusDir);
  const entries = [];
  const errors = [];
  if (!existsSync(dir)) return { entries, errors, ids: [] };
  const ids = loadIndex(corpusDir);
  for (const name of readdirSync(dir)) {
    const casePath = join(dir, name, 'case.json');
    if (!existsSync(casePath)) continue;
    try {
      const entry = JSON.parse(readFileSync(casePath, 'utf8'));
      if (entry.kind !== 'interesting') continue;
      entries.push({ ...entry, dir: join(dir, name) });
    } catch (error) {
      errors.push({ dir: join(dir, name), message: error.message });
    }
  }
  // Index order first, then anything the index does not know about.
  const rank = new Map(ids.map((id, position) => [id, position]));
  entries.sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length) ||
    String(a.id).localeCompare(String(b.id)));
  return { entries, errors, ids };
}

// Save one kept case.  Duplicates (same id) are refused.  When the queue is
// over `cap`, the oldest entries are removed; the universe is not rolled back,
// because "this feature was seen once" stays true.
export function saveInterestingEntry({ corpusDir, id, entry, cap = INTERESTING_CAP_DEFAULT }) {
  const dir = join(interestingDir(corpusDir), id);
  if (existsSync(join(dir, 'case.json'))) {
    return { saved: false, duplicate: true, id, path: dir, evicted: [] };
  }
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, 'case.json'), { version: 1, kind: 'interesting', id, ...entry });
  const ids = loadIndex(corpusDir).filter(known => known !== id);
  ids.push(id);
  const evicted = [];
  while (ids.length > cap) {
    const victim = ids.shift();
    evicted.push(victim);
    rmSync(join(interestingDir(corpusDir), victim), { recursive: true, force: true });
  }
  saveIndex(corpusDir, ids);
  return { saved: true, duplicate: false, id, path: dir, evicted };
}
