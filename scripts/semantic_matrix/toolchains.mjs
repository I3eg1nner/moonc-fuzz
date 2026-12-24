import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { runProcess, toolchainEnv } from './proc.mjs';

export const ROLE_ORDER = ['historical', 'stable', 'latest', 'nightly'];
export const ROLE_ENV = {
  historical: 'SEMANTIC_MATRIX_HISTORICAL_HOME',
  stable: 'SEMANTIC_MATRIX_STABLE_HOME',
  latest: 'SEMANTIC_MATRIX_LATEST_HOME',
  nightly: 'SEMANTIC_MATRIX_NIGHTLY_HOME',
};

export function defaultToolchainPaths(env = process.env) {
  const home = env.HOME || homedir();
  return {
    historical: env[ROLE_ENV.historical] || join(home, '.moon-historical'),
    stable: env[ROLE_ENV.stable] || join(home, '.moon'),
    latest: env[ROLE_ENV.latest] || join(home, '.moon-latest'),
    nightly: env[ROLE_ENV.nightly] || join(home, '.moon-nightly'),
  };
}

function expandPath(value, env = process.env) {
  if (value === '~') return env.HOME || homedir();
  if (value.startsWith('~/')) return join(env.HOME || homedir(), value.slice(2));
  if (value.startsWith('/')) return value;
  return resolve(process.cwd(), value);
}

function parseVersionLines(text) {
  const versions = { moon: null, moonc: null, moonrun: null };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('moon ')) versions.moon = line;
    else if (line.startsWith('moonc ')) versions.moonc = line;
    else if (line.startsWith('moonrun ')) versions.moonrun = line;
  }
  return versions;
}

function versionDate(version) {
  const match = /\b0\.1\.(\d{8})\b/.exec(version ?? '');
  return match ? Number(match[1]) : null;
}

export async function detectToolchains({
  roles = ROLE_ORDER,
  paths = {},
  env = process.env,
  timeoutMs = 30000,
} = {}) {
  const defaults = defaultToolchainPaths(env);
  const detected = {};
  await Promise.all(roles.map(async role => {
    const cliPath = paths[role];
    const envPath = env[ROLE_ENV[role]];
    const configured = cliPath ?? envPath ?? defaults[role];
    const source = cliPath ? 'cli' : (envPath ? 'env' : 'default');
    const path = configured ? expandPath(configured, env) : null;
    const record = {
      role,
      path,
      configuredPath: configured ?? null,
      source,
      envVar: ROLE_ENV[role],
      available: false,
      coreManifest: false,
      versions: { moon: null, moonc: null, moonrun: null },
      notes: [],
      reason: null,
    };
    if (!path || !existsSync(path)) {
      record.reason = 'toolchain-path-missing';
      record.notes.push('toolchain path does not exist');
      detected[role] = record;
      return;
    }
    const moonBin = join(path, 'bin', 'moon');
    const mooncBin = join(path, 'bin', 'moonc');
    if (!existsSync(moonBin) || !existsSync(mooncBin)) {
      record.reason = 'toolchain-binary-missing';
      record.notes.push('missing bin/moon or bin/moonc');
      detected[role] = record;
      return;
    }
    record.available = true;
    record.coreManifest = existsSync(join(path, 'lib', 'core', 'moon.mod'));
    if (!record.coreManifest) {
      record.notes.push('missing lib/core/moon.mod; build/run probes are inconclusive');
    }
    const result = await runProcess(moonBin, ['version', '--all'], {
      env: toolchainEnv(path, env),
      timeoutMs,
      maxBytes: 32 * 1024,
    });
    if (result.timedOut) {
      record.reason = 'version-timeout';
      record.notes.push('moon version --all timed out');
    } else if (result.exitCode !== 0) {
      record.reason = 'version-command-failed';
      record.notes.push(`moon version --all exit=${result.exitCode}`);
    } else {
      record.versions = parseVersionLines(result.stdout);
    }
    detected[role] = record;
  }));

  if (detected.stable && detected.latest) {
    const stableDate = versionDate(detected.stable.versions.moon);
    const latestDate = versionDate(detected.latest.versions.moon);
    if (stableDate !== null && latestDate !== null && latestDate < stableDate) {
      detected.latest.notes.push(
        'path named latest reports an older moon version than stable; labels use real versions',
      );
    }
  }
  return detected;
}

export function toolchainLabel(record) {
  if (!record) return 'missing';
  if (!record.available) return `missing (${record.reason ?? 'unavailable'})`;
  const moon = /moon\s+([^\s]+)/.exec(record.versions.moon ?? '')?.[1] ?? 'unknown';
  const moonc = /moonc\s+([^\s]+)/.exec(record.versions.moonc ?? '')?.[1] ?? 'unknown';
  return `moon=${moon}, moonc=${moonc}`;
}

export function resolveRoleSelection(value) {
  const roles = value
    ? String(value).split(',').map(item => item.trim()).filter(Boolean)
    : [...ROLE_ORDER];
  const unknown = roles.filter(role => !ROLE_ORDER.includes(role));
  if (unknown.length > 0) {
    throw new Error(`unknown role: ${unknown.join(',')} (available: ${ROLE_ORDER.join(',')})`);
  }
  return [...new Set(roles)];
}

export function makePathRecord(role, path) {
  return { role, path: path ? expandPath(path) : null };
}

export function isAbsolutePath(value) {
  return typeof value === 'string' && isAbsolute(value);
}
