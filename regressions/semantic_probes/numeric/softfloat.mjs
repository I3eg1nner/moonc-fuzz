// Fetch, verify, build and invoke Berkeley SoftFloat 3e as an independent
// reference. Third-party sources and binaries stay in a temporary cache and
// are never written into the repository.
//
// Two fixed Release 3e sources are pinned by SHA-256:
//   1. the official GitHub repository at the Release 3e commit
//      (f74b1e48110ac3a27dd49b787d164e55e42d81d1), which is fast to fetch;
//   2. the official jhauser.us SoftFloat-3e.zip archive as a fallback.
// Each downloaded or cached archive is verified before extraction.

import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SOFTFLOAT_VERSION = '3e';
export const SOFTFLOAT_URL = 'https://www.jhauser.us/arithmetic/SoftFloat-3e.zip';
export const SOFTFLOAT_SHA256 =
  '21130ce885d35c1fe73fc1e1bf2244178167e05c6747cad5f450cc991714c746';
export const SOFTFLOAT_GITHUB_COMMIT =
  'f74b1e48110ac3a27dd49b787d164e55e42d81d1';
export const SOFTFLOAT_GITHUB_URL =
  `https://github.com/ucb-bar/berkeley-softfloat-3/archive/${SOFTFLOAT_GITHUB_COMMIT}.tar.gz`;
export const SOFTFLOAT_GITHUB_SHA256 =
  '24a169613b2d005cc2b4f6d28d8e0d9af67913b7182c772eb22c6afea6a2518a';

export const SOFTFLOAT_SOURCES = Object.freeze([
  Object.freeze({
    id: 'official-github-release-3e',
    url: SOFTFLOAT_GITHUB_URL,
    sha256: SOFTFLOAT_GITHUB_SHA256,
    archiveName: 'SoftFloat-3e-github.tar.gz',
  }),
  Object.freeze({
    id: 'official-release-3e-zip',
    url: SOFTFLOAT_URL,
    sha256: SOFTFLOAT_SHA256,
    archiveName: 'SoftFloat-3e.zip',
  }),
]);

export function getDefaultCacheDir(env = process.env, home = homedir()) {
  const xdg = env.XDG_CACHE_HOME;
  const base = typeof xdg === 'string' && xdg.length > 0 && isAbsolute(xdg)
    ? xdg
    : join(home, '.cache');
  return join(base, 'mbtfuzz-semantic-numeric', `softfloat-${SOFTFLOAT_VERSION}`);
}

export const DEFAULT_CACHE_DIR = getDefaultCacheDir();

const HELPER_C = fileURLToPath(new URL('./softfloat_helper.c', import.meta.url));

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(path) {
  return sha256Buffer(readFileSync(path));
}

export function verifySha256Buffer(buffer, expected = SOFTFLOAT_SHA256) {
  const actual = sha256Buffer(buffer);
  if (actual !== expected) {
    throw new Error(
      `SoftFloat archive SHA-256 mismatch: expected ${expected}, got ${actual}`,
    );
  }
  return actual;
}

function onlineDownload(url, destination, expectedSha256, timeoutSeconds = 15) {
  const temp = `${destination}.${process.pid}.tmp`;
  rmSync(temp, { force: true });
  try {
    try {
      execFileSync(
        'curl',
        [
          '-fsSL',
          '--connect-timeout',
          '6',
          '--max-time',
          String(timeoutSeconds),
          '-o',
          temp,
          url,
        ],
        {
          stdio: ['ignore', 'ignore', 'pipe'],
          timeout: (timeoutSeconds + 4) * 1000,
        },
      );
    } catch (curlError) {
      // Only fall back to wget when curl itself is unavailable. Retrying a
      // timed-out network with another client would double the offline delay.
      if (curlError.code !== 'ENOENT') {
        throw new Error(`download failed via curl: ${curlError.message}`);
      }
      try {
        execFileSync(
          'wget',
          ['-q', `--timeout=${timeoutSeconds}`, '--tries=1', '-O', temp, url],
          {
            stdio: ['ignore', 'ignore', 'pipe'],
            timeout: (timeoutSeconds + 4) * 1000,
          },
        );
      } catch (wgetError) {
        throw new Error(
          `download failed (curl unavailable; wget: ${wgetError.message})`,
        );
      }
    }
    if (!existsSync(temp)) throw new Error('download produced no file');
    verifySha256Buffer(readFileSync(temp), expectedSha256);
    renameSync(temp, destination);
  } finally {
    rmSync(temp, { force: true });
  }
}

function ensureArchive(cacheDir, offline) {
  const badCached = [];
  for (const source of SOFTFLOAT_SOURCES) {
    const archivePath = join(cacheDir, source.archiveName);
    if (!existsSync(archivePath)) continue;
    const actual = sha256File(archivePath);
    if (actual === source.sha256) {
      return { archivePath, source, downloaded: false };
    }
    badCached.push(`${source.id}: ${actual}`);
    if (!offline) rmSync(archivePath, { force: true });
  }
  if (offline) {
    const suffix = badCached.length
      ? ` (rejected cached archives: ${badCached.join(', ')})`
      : '';
    throw new Error(
      `SoftFloat archive is not cached and offline mode is enabled${suffix}`,
    );
  }

  const failures = [];
  for (const source of SOFTFLOAT_SOURCES) {
    const archivePath = join(cacheDir, source.archiveName);
    try {
      onlineDownload(source.url, archivePath, source.sha256);
      return { archivePath, source, downloaded: true };
    } catch (error) {
      failures.push(`${source.id}: ${error.message}`);
    }
  }
  throw new Error(`all pinned SoftFloat sources failed: ${failures.join('; ')}`);
}

function ensureSource(cacheDir, archivePath, source) {
  const sourceRoot = join(cacheDir, `SoftFloat-${SOFTFLOAT_VERSION}`);
  const marker = join(sourceRoot, '.mbtfuzz-verified-sha256');
  if (existsSync(marker) && existsSync(sourceRoot)) {
    const value = readFileSync(marker, 'utf8').trim();
    if (value === source.sha256 && existsSync(join(sourceRoot, 'source', 'include', 'softfloat.h'))) {
      return { sourceRoot, extracted: false };
    }
  }
  const tempRoot = join(
    cacheDir,
    `SoftFloat-${SOFTFLOAT_VERSION}.${process.pid}.extract`,
  );
  rmSync(tempRoot, { recursive: true, force: true });
  mkdirSync(tempRoot, { recursive: true, mode: 0o700 });
  try {
    if (archivePath.endsWith('.zip')) {
      execFileSync('unzip', ['-q', archivePath, '-d', tempRoot], {
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 60000,
      });
    } else {
      execFileSync('tar', ['-xzf', archivePath, '-C', tempRoot], {
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 60000,
      });
    }
    const entries = readdirSync(tempRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name);
    const extractedName = entries.length === 1 ? entries[0] : null;
    if (!extractedName) {
      throw new Error('extracted SoftFloat archive has unexpected layout');
    }
    const extracted = join(tempRoot, extractedName);
    if (!existsSync(join(extracted, 'source', 'include', 'softfloat.h'))) {
      throw new Error('extracted SoftFloat archive is missing source/include');
    }
    writeFileSync(
      join(extracted, '.mbtfuzz-verified-sha256'),
      `${source.sha256}\n`,
      { mode: 0o600 },
    );
    rmSync(sourceRoot, { recursive: true, force: true });
    renameSync(extracted, sourceRoot);
    return { sourceRoot, extracted: true };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function readBuildMarker(markerPath) {
  try {
    const parsed = JSON.parse(readFileSync(markerPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function inspectCachedBinary(binary, markerPath, sourceSha256, helperSha256) {
  if (!existsSync(binary)) return null;
  const marker = readBuildMarker(markerPath);
  if (!marker || marker.version !== 1) return null;
  if (marker.sourceSha256 !== sourceSha256) return null;
  if (marker.helperSha256 !== helperSha256) return null;
  if (typeof marker.binarySha256 !== 'string' || !/^[0-9a-f]{64}$/.test(marker.binarySha256)) {
    return null;
  }
  try {
    if (sha256File(binary) !== marker.binarySha256) return null;
  } catch {
    return null;
  }
  return marker.binarySha256;
}

function buildHelper(cacheDir, sourceRoot, source, forceRebuild = false) {
  const buildDir = join(sourceRoot, 'build', 'Linux-x86_64-GCC');
  const binDir = join(cacheDir, 'bin');
  const binary = join(binDir, 'softfloat_ref');
  const marker = `${binary}.build.json`;
  const helperHash = sha256File(HELPER_C);
  if (!forceRebuild) {
    const cachedSha = inspectCachedBinary(
      binary,
      marker,
      source.sha256,
      helperHash,
    );
    if (cachedSha) {
      return { binary, built: false, binarySha256: cachedSha };
    }
  }
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  if (!existsSync(join(buildDir, 'Makefile'))) {
    throw new Error(`SoftFloat build directory missing: ${buildDir}`);
  }
  execFileSync('make', ['-s', '-C', buildDir, '-j4', 'all'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: 120000,
  });
  const lib = join(buildDir, 'softfloat.a');
  if (!existsSync(lib)) throw new Error('SoftFloat build did not produce softfloat.a');
  const tempBin = `${binary}.${process.pid}.tmp`;
  try {
    execFileSync(
      'gcc',
      [
        '-O2',
        '-std=c11',
        '-I',
        join(sourceRoot, 'source', 'include'),
        '-I',
        join(sourceRoot, 'source', '8086-SSE'),
        '-I',
        buildDir,
        HELPER_C,
        lib,
        '-o',
        tempBin,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 120000 },
    );
    const smoke = spawnSync(tempBin, {
      input: 'f32_add 3f800000 3f800000\nf64_sqrt 4010000000000000\n',
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 1024 * 1024,
    });
    if (
      smoke.status !== 0 ||
      smoke.stdout.trim() !== ['40000000', '4000000000000000'].join('\n')
    ) {
      throw new Error(
        `SoftFloat helper smoke test failed: status=${smoke.status} stderr=${smoke.stderr} stdout=${smoke.stdout}`,
      );
    }
    renameSync(tempBin, binary);
    const binarySha256 = sha256File(binary);
    writeFileSync(
      marker,
      `${JSON.stringify({
        version: 1,
        sourceSha256: source.sha256,
        helperSha256: helperHash,
        binarySha256,
      }, null, 2)}\n`,
      { mode: 0o600 },
    );
    return { binary, built: true, binarySha256 };
  } finally {
    rmSync(tempBin, { force: true });
  }
}

export async function getSoftFloatReference(options = {}) {
  const explicitCacheDir = options.cacheDir || options.softfloatCache ||
    process.env.MBTFUZZ_SOFTFLOAT_CACHE ||
    null;
  const cacheDir = explicitCacheDir || getDefaultCacheDir();
  const privateDefaultCache = !explicitCacheDir;
  const offline = Boolean(
    options.offline ||
    process.env.MBTFUZZ_SOFTFLOAT_OFFLINE === '1',
  );
  const base = {
    provider: 'berkeley-softfloat-3e',
    version: SOFTFLOAT_VERSION,
    url: SOFTFLOAT_URL,
    sha256: SOFTFLOAT_SHA256,
    sources: SOFTFLOAT_SOURCES.map(source => ({
      id: source.id,
      url: source.url,
      sha256: source.sha256,
    })),
    cacheDir,
    offline,
  };
  try {
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    if (privateDefaultCache) {
      // The default cache is user-private; an explicitly supplied cache path
      // keeps whatever permissions the caller already chose.
      chmodSync(cacheDir, 0o700);
    }
    const lockDir = join(cacheDir, '.lock');
    const start = Date.now();
    for (;;) {
      try {
        mkdirSync(lockDir);
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (Date.now() - start > 180000) {
          throw new Error('timed out waiting for SoftFloat cache lock');
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    let info;
    try {
      const { archivePath, source, downloaded } = ensureArchive(cacheDir, offline);
      const { sourceRoot, extracted } = ensureSource(cacheDir, archivePath, source);
      const { binary, built, binarySha256 } = buildHelper(
        cacheDir,
        sourceRoot,
        source,
        extracted,
      );
      info = {
        archivePath,
        source,
        sourceRoot,
        binary,
        binarySha256,
        downloaded,
        extracted,
        built,
      };
    } finally {
      rmSync(lockDir, { recursive: true, force: true });
    }
    return {
      ...base,
      cacheDir,
      cachePrivateDefault: privateDefaultCache,
      url: info.source.url,
      sha256: info.source.sha256,
      source: info.source.id,
      sourceSha256: info.source.sha256,
      available: true,
      fetched: info.downloaded,
      extracted: info.extracted,
      built: info.built,
      binarySha256: info.binarySha256,
      sourceDir: info.sourceRoot,
      binary: info.binary,
    };
  } catch (error) {
    return {
      ...base,
      available: false,
      reason: error.message,
    };
  }
}

export function evaluateSoftFloat(reference, requests) {
  if (!reference || !reference.available) {
    throw new Error(
      `SoftFloat reference unavailable: ${reference?.reason || 'unknown'}`,
    );
  }
  if (
    !reference.binarySha256 ||
    sha256File(reference.binary) !== reference.binarySha256
  ) {
    throw new Error('SoftFloat helper binary hash changed after cache validation');
  }
  const input = requests.map(request => String(request).trim()).join('\n') + '\n';
  const result = spawnSync(reference.binary, [], {
    input,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `SoftFloat helper exited ${result.status}: ${result.stderr || ''}`,
    );
  }
  const lines = result.stdout.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length !== requests.length) {
    throw new Error(
      `SoftFloat helper returned ${lines.length} results for ${requests.length} requests`,
    );
  }
  return lines;
}

// Kept exported for the automated negative self-test.
export function verifyArchiveFileForTest(path, expected) {
  return verifySha256Buffer(readFileSync(path), expected);
}
