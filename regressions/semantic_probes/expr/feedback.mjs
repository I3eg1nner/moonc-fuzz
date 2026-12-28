// Per-case compiler feedback for the expression lane.
//
// One generated case is compiled twice as a small library package with
// `moonc build-package`: once with `-O0` and once with the compiler default.
// The two `.core` files are compared by size and digest.  That is a cheap
// optimization signal -- about 40 ms per case, no linking and no execution --
// and it is per case, which the whole-program run cannot give.
//
// What it does not give: correctness.  The lane's oracle is still the
// independent interpreter plus the eight-configuration run.  This module only
// says whether the optimizer changed the case, by how much, and which
// diagnostics the compiler emitted for it.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCaseLibrary } from './emit.mjs';

export const FEEDBACK_TARGET = 'wasm';

function defaultMoonHome(env) {
  return env.MOON_HOME ?? join(env.HOME ?? '/home/user', '.moon');
}

export function mooncPath(env = process.env) {
  return join(defaultMoonHome(env), 'bin', 'moonc');
}

export function coreBundleDir(env = process.env, target = FEEDBACK_TARGET) {
  return join(defaultMoonHome(env), 'lib', 'core', '_build', target, 'release', 'bundle');
}

export function feedbackAvailable(env = process.env) {
  const moonc = mooncPath(env);
  const bundle = coreBundleDir(env);
  return existsSync(moonc) && existsSync(join(bundle, 'builtin', 'builtin.mi')) &&
    existsSync(join(bundle, 'prelude', 'prelude.mi'));
}

export function diagnosticCodes(text) {
  const codes = new Set();
  for (const match of String(text ?? '').matchAll(/\[([EW]\d{4})\]/g)) {
    codes.add(match[1]);
  }
  return [...codes].sort();
}

function fileSize(path) {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
}

function fileDigest(path) {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

function deltaBucket(o0Bytes, optBytes) {
  if (o0Bytes === null || optBytes === null || o0Bytes === 0) return 'unknown';
  const ratio = (o0Bytes - optBytes) / o0Bytes;
  if (ratio < 0) return 'grow';
  if (ratio === 0) return 'none';
  if (ratio < 0.25) return 'small';
  if (ratio < 0.5) return 'mid';
  if (ratio < 1) return 'large';
  return 'empty';
}

function sizeBucket(bytes) {
  if (bytes === null) return 'unknown';
  if (bytes < 4096) return 'lt4k';
  if (bytes < 8192) return 'lt8k';
  if (bytes < 16384) return 'lt16k';
  return 'ge16k';
}

// Features and energy for one measured case.  Energy is only a scheduling
// weight: a case the optimizer changed more is a better parent, nothing more.
export function feedbackSummary(measured) {
  const o0Bytes = measured.o0Bytes;
  const optBytes = measured.optBytes;
  const delta = o0Bytes !== null && optBytes !== null ? o0Bytes - optBytes : null;
  const fired = measured.o0Digest !== null && measured.optDigest !== null &&
    measured.o0Digest !== measured.optDigest;
  const features = [
    fired ? 'fb:fired' : 'fb:same',
    `fb:delta:${deltaBucket(o0Bytes, optBytes)}`,
    `fb:o0:${sizeBucket(o0Bytes)}`,
    ...measured.diagnostics.map(code => `fb:diag:${code}`),
  ].sort();
  const energy = fired && delta !== null && delta > 0
    ? 1 + Math.log2(1 + delta / 256)
    : 0;
  return {
    ok: measured.ok,
    fired,
    o0Bytes,
    optBytes,
    delta,
    diagnostics: measured.diagnostics,
    features,
    energy,
    ms: measured.ms,
  };
}

function buildArgs(bundle, o0) {
  return [
    'build-package', 'in.mbt',
    '-o', o0 ? 'o0.core' : 'opt.core',
    '-pkg', 'local/fb',
    '-pkg-type', 'library',
    '-pkg-sources', 'local/fb:.',
    '-target', FEEDBACK_TARGET,
    '-g',
    ...(o0 ? ['-O0'] : []),
    '-workspace-path', '.',
    '-i', `${bundle}/builtin/builtin.mi:moonbitlang/core/builtin`,
    '-i', `${bundle}/prelude/prelude.mi:prelude`,
  ];
}

// Compile one case twice and compare the results.  Never throws: a failed
// measurement is reported as `ok: false` with the diagnostic codes, so a
// broken case cannot take a round down.
export function measureCase(item, options = {}) {
  const env = options.env ?? process.env;
  const moonc = options.moonc ?? mooncPath(env);
  const bundle = options.bundle ?? coreBundleDir(env);
  const timeout = options.timeout ?? 20000;
  const started = Date.now();
  const root = mkdtempSync(join(tmpdir(), 'mbt-expr-fb-'));
  try {
    writeFileSync(join(root, 'in.mbt'), buildCaseLibrary([item]).source);
    const r0 = spawnSync(moonc, buildArgs(bundle, true), { cwd: root, encoding: 'utf8', timeout });
    const r1 = spawnSync(moonc, buildArgs(bundle, false), { cwd: root, encoding: 'utf8', timeout });
    const o0Bytes = fileSize(join(root, 'o0.core'));
    const optBytes = fileSize(join(root, 'opt.core'));
    const measured = {
      ok: r0.status === 0 && r1.status === 0 && o0Bytes !== null && optBytes !== null &&
        !r0.error && !r1.error,
      o0Bytes,
      optBytes,
      o0Digest: fileDigest(join(root, 'o0.core')),
      optDigest: fileDigest(join(root, 'opt.core')),
      diagnostics: diagnosticCodes(`${r0.stderr ?? ''}\n${r1.stderr ?? ''}`),
      ms: Date.now() - started,
    };
    return feedbackSummary(measured);
  } catch (error) {
    return feedbackSummary({
      ok: false,
      o0Bytes: null,
      optBytes: null,
      o0Digest: null,
      optDigest: null,
      diagnostics: diagnosticCodes(String(error?.message ?? error)),
      ms: Date.now() - started,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Aggregate one round's per-case feedback for the report.
export function summarizeFeedback(cases) {
  const summary = {
    measured: 0,
    failed: 0,
    fired: 0,
    same: 0,
    energy: 0,
    diagnostics: new Set(),
    features: new Set(),
    ms: 0,
  };
  for (const item of cases) {
    const feedback = item.feedback;
    if (!feedback) continue;
    summary.measured += 1;
    if (!feedback.ok) summary.failed += 1;
    if (feedback.fired) summary.fired += 1;
    else if (feedback.ok) summary.same += 1;
    summary.energy += feedback.energy ?? 0;
    summary.ms += feedback.ms ?? 0;
    for (const code of feedback.diagnostics ?? []) summary.diagnostics.add(code);
    for (const feature of feedback.features ?? []) summary.features.add(feature);
  }
  return {
    measured: summary.measured,
    failed: summary.failed,
    fired: summary.fired,
    same: summary.same,
    energy: summary.energy,
    diagnostics: [...summary.diagnostics].sort(),
    features: [...summary.features].sort(),
    ms: summary.ms,
  };
}
