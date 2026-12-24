#!/usr/bin/env node
// #1416 固定最小样例与对照的独立检查器。
// 在隔离临时目录中对四个后端 × debug/release 运行两个小程序：
//   main     issue 的最小程序，预期输出 2；已知差异显式归类，不静默忽略；
//   control  只把嵌套条件换成 `if b`，八个配置都必须输出 2。
// 只依赖 Node 内置模块和本地 moon 命令，不联网。

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const TARGETS = ['wasm', 'wasm-gc', 'js', 'native'];
export const MODES = ['debug', 'release'];
export const ISSUE_URL = 'https://github.com/moonbitlang/moonbit-docs/issues/1416';
export const EXPECTED_OUTPUT = '2';

// issue 表格记录的已观测差异；出现任何其他结果都算 unexpected。
export const KNOWN_DIFFERENCES = Object.freeze([
  Object.freeze({
    target: 'js',
    mode: 'debug',
    kind: 'stdout',
    observed: 'false',
    reason: 'issue #1416: js/debug 输出 false（预期 2）',
  }),
  Object.freeze({
    target: 'js',
    mode: 'release',
    kind: 'ice',
    observed: 'link-core: Not_found',
    reason: 'issue #1416: js/release 在 moonc link-core 报 ICE Error: Not_found',
  }),
  ...['wasm', 'wasm-gc', 'native'].flatMap(target =>
    MODES.map(mode => Object.freeze({
      target,
      mode,
      kind: 'stdout',
      observed: '0',
      reason: `issue #1416: ${target}/${mode} 输出 0（预期 2）`,
    })),
  ),
]);

const FIXTURE_DIR = dirname(fileURLToPath(import.meta.url));

function moonEnvironment() {
  const env = { ...process.env };
  if (env.MOON_HOME) env.PATH = join(env.MOON_HOME, 'bin') + delimiter + (env.PATH ?? '');
  return env;
}

function trimExcerpt(text, max = 700) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  const head = Math.floor(max * 0.3);
  const tail = max - head - 40;
  return `${value.slice(0, head)}\n...[truncated ${value.length - head - tail} chars]...\n${value.slice(-tail)}`;
}

function hasIceNotfound(result) {
  const text = `${result.stderr ?? ''}\n${result.stdout ?? ''}`;
  const hasNotFound = /Error:\s*Not_found\b/.test(text) || /\bNot_found\b/.test(text);
  const hasLinkCore = /link-core/.test(text);
  const hasIce = /Oops, the compiler has encountered an unexpected situation|This is a bug in the compiler/i.test(text);
  return hasNotFound && hasLinkCore && hasIce;
}

export function classifyMain(target, mode, result) {
  const expectedKnown = KNOWN_DIFFERENCES.find(item => item.target === target && item.mode === mode);
  const base = { group: 'main', target, mode };
  if (result.ok && String(result.stdout ?? '').trim() === EXPECTED_OUTPUT) {
    return {
      ...base,
      status: 'fixed',
      ok: true,
      reason: `输出 ${EXPECTED_OUTPUT}，符合预期；此前记录的已知差异当前未复现`,
    };
  }
  if (target === 'js' && mode === 'release' && hasIceNotfound(result)) {
    return {
      ...base,
      status: 'known-difference',
      ok: true,
      reason: expectedKnown?.reason ?? 'known js/release link-core Not_found ICE',
    };
  }
  if (expectedKnown?.kind === 'stdout' && result.ok &&
      String(result.stdout ?? '').trim() === expectedKnown.observed) {
    return {
      ...base,
      status: 'known-difference',
      ok: true,
      reason: expectedKnown.reason,
    };
  }
  return {
    ...base,
    status: 'unexpected',
    ok: false,
    reason: `未记录的差异：rc=${result.rc} stdout=${JSON.stringify(String(result.stdout ?? '').trim())}`,
  };
}

export function classifyControl(target, mode, result) {
  const base = { group: 'control', target, mode };
  if (result.ok && String(result.stdout ?? '').trim() === EXPECTED_OUTPUT) {
    return { ...base, status: 'pass', ok: true, reason: `对照程序输出 ${EXPECTED_OUTPUT}` };
  }
  return {
    ...base,
    status: 'unexpected',
    ok: false,
    reason: `对照程序未输出 ${EXPECTED_OUTPUT}：rc=${result.rc} stdout=${JSON.stringify(String(result.stdout ?? '').trim())}`,
  };
}

function copyPackage(sourceDir, workDir) {
  mkdirSync(workDir, { recursive: true });
  for (const file of ['moon.mod', 'moon.pkg', 'main.mbt']) {
    copyFileSync(join(sourceDir, file), join(workDir, file));
  }
}

function runOne({ sourceDir, workDir, target, mode, timeoutMs, env }) {
  copyPackage(sourceDir, workDir);
  const buildDir = join(workDir, '_build');
  const args = ['run', '.', '--target-dir', buildDir, '--target', target];
  if (mode === 'release') args.push('--release');
  const spawned = spawnSync('moon', args, {
    cwd: workDir,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  const stdout = spawned.stdout ?? '';
  const stderr = spawned.stderr ?? '';
  const rc = typeof spawned.status === 'number' ? spawned.status : (spawned.signal ? 128 : -1);
  const ok = !spawned.error && spawned.status === 0;
  return {
    ok,
    rc,
    signal: spawned.signal ?? null,
    error: spawned.error?.message ?? null,
    stdout,
    stderr,
  };
}

function parseArgs(argv) {
  const options = {
    help: false,
    targets: TARGETS.slice(),
    modes: MODES.slice(),
    timeoutMs: 120000,
    jsonPath: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      options.help = true;
    } else if (token === '--targets' || token === '--modes' || token === '--timeout-ms' || token === '--json') {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${token} 缺少参数值`);
      i += 1;
      if (token === '--targets') options.targets = value.split(',').map(x => x.trim()).filter(Boolean);
      else if (token === '--modes') options.modes = value.split(',').map(x => x.trim()).filter(Boolean);
      else if (token === '--timeout-ms') {
        options.timeoutMs = Number(value);
        if (!Number.isInteger(options.timeoutMs) || options.timeoutMs <= 0) {
          throw new Error(`--timeout-ms 需要正整数: ${value}`);
        }
      } else options.jsonPath = resolve(value);
    } else {
      throw new Error(`未知参数: ${token}`);
    }
  }
  for (const target of options.targets) {
    if (!TARGETS.includes(target)) throw new Error(`未知 target: ${target}`);
  }
  for (const mode of options.modes) {
    if (!MODES.includes(mode)) throw new Error(`未知 mode: ${mode}`);
  }
  if (options.targets.length === 0 || options.modes.length === 0) {
    throw new Error('targets/modes 不能为空');
  }
  return options;
}

export function runCheck(options = {}) {
  const targets = options.targets ?? TARGETS.slice();
  const modes = options.modes ?? MODES.slice();
  const timeoutMs = options.timeoutMs ?? 120000;
  const env = options.env ?? moonEnvironment();
  const root = mkdtempSync(join(tmpdir(), 'mbt-1416-'));
  const startedAt = new Date().toISOString();
  const results = [];
  try {
    for (const group of ['main', 'control']) {
      const sourceDir = group === 'main' ? FIXTURE_DIR : join(FIXTURE_DIR, 'control');
      for (const target of targets) {
        for (const mode of modes) {
          const workDir = join(root, group, `${target}-${mode}`);
          const raw = runOne({ sourceDir, workDir, target, mode, timeoutMs, env });
          const judged = group === 'main'
            ? classifyMain(target, mode, raw)
            : classifyControl(target, mode, raw);
          results.push({
            ...judged,
            rc: raw.rc,
            signal: raw.signal,
            error: raw.error,
            stdout: trimExcerpt(raw.stdout, 500),
            stderr: trimExcerpt(raw.stderr, 900),
          });
        }
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const ok = results.length > 0 && results.every(item => item.ok);
  return {
    schemaVersion: 1,
    issue: 1416,
    url: ISSUE_URL,
    fixture: 'regressions/semantic_probes/triage/1416',
    startedAt,
    finishedAt: new Date().toISOString(),
    ok,
    expectedMainOutput: EXPECTED_OUTPUT,
    knownDifferences: KNOWN_DIFFERENCES,
    counts: {
      total: results.length,
      pass: results.filter(item => item.status === 'pass' || item.status === 'fixed').length,
      fixed: results.filter(item => item.status === 'fixed').length,
      knownDifference: results.filter(item => item.status === 'known-difference').length,
      unexpected: results.filter(item => item.status === 'unexpected').length,
    },
    results,
  };
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`1416 check: ${error.message}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(
      '用法: node regressions/semantic_probes/triage/1416/check.mjs ' +
      '[--targets wasm,wasm-gc,js,native] [--modes debug,release] [--timeout-ms N] [--json PATH]\n',
    );
    return 0;
  }
  const report = runCheck(options);
  if (options.jsonPath) writeFileSync(options.jsonPath, JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  return report.ok ? 0 : 1;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main().then(code => {
    process.exitCode = code;
  });
}
