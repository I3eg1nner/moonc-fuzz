#!/usr/bin/env node
// Run MoonBit semantic probes on four backends in debug and release.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { delimiter, join } from 'node:path';
import { buildProbes } from '../regressions/semantic_probes/reference.mjs';
import {
  judgeRun,
  summarizeRuns,
} from '../regressions/semantic_probes/judge.mjs';
import { runSelfTests } from '../regressions/semantic_probes/self_test.mjs';

const cwd = fileURLToPath(new URL('../regressions/semantic_probes/', import.meta.url));
const env = { ...process.env };
if (env.MOON_HOME) env.PATH = join(env.MOON_HOME, 'bin') + delimiter + env.PATH;
const run = (...args) => execFileSync('moon', args, {
  cwd,
  env,
  encoding: 'utf8',
  timeout: 120000,
  stdio: ['ignore', 'pipe', 'inherit'],
});

try {
  const selfTest = runSelfTests();
  console.error('judge self-test PASS', selfTest.cases.length, 'cases');
} catch (error) {
  console.error('judge self-test FAIL', error.stack || error.message);
  process.exit(1);
}

const probes = buildProbes();
const toolchain = run('version', '--all').trim();
const build = mkdtempSync(join(tmpdir(), 'mbt-semantic-probes-'));
process.on('exit', () => rmSync(build, { recursive: true, force: true }));

const runs = [];
for (const target of ['wasm', 'wasm-gc', 'js', 'native']) {
  for (const mode of ['debug', 'release']) {
    try {
      const flags = mode === 'release' ? ['--release'] : [];
      const output = run(
        'run',
        'probes',
        '--target-dir',
        build,
        '--target',
        target,
        ...flags,
      );
      const result = judgeRun(output, probes);
      runs.push({ target, mode, result });
      const c = result.counts;
      console.error(
        target,
        mode,
        result.ok ? 'PASS' : 'FAIL',
        `numeric=${c.numericMismatch}`,
        `text=${c.textMismatch}`,
        `missing=${c.missing}`,
        `duplicate=${c.duplicate}`,
        `malformed=${c.malformed}`,
        `unknown=${c.unknown}`,
      );
    } catch (error) {
      const message = error.message;
      runs.push({ target, mode, error: message });
      console.error(target, mode, 'ERROR', message);
    }
  }
}

const summary = summarizeRuns(runs, probes);
console.log(JSON.stringify({
  toolchain,
  ...summary,
  runs,
}, null, 2));
if (!summary.ok) process.exitCode = 1;
