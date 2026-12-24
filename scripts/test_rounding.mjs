#!/usr/bin/env node
// Compare the fixed numeric regression cases with the exact integer model.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { delimiter, join } from 'node:path';
import { check } from '../regressions/float_literal_rounding/reference.mjs';
import { summarize } from '../regressions/float_literal_rounding/report.mjs';

const cwd = fileURLToPath(new URL('../regressions/float_literal_rounding/', import.meta.url));
const env = { ...process.env };
if (env.MOON_HOME) env.PATH = join(env.MOON_HOME, 'bin') + delimiter + env.PATH;
const run = (...args) => execFileSync('moon', args, {
  cwd, env, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'inherit'],
});
const toolchain = run('version', '--all').trim();
const build = mkdtempSync(join(tmpdir(), 'mbt-rounding-'));
process.on('exit', () => rmSync(build, { recursive: true, force: true }));
const runs = [];
for (const target of ['wasm', 'wasm-gc', 'js', 'native']) {
  for (const mode of ['debug', 'release']) {
    try {
      const flags = mode === 'release' ? ['--release'] : [];
      const rows = check(run('run', 'observations', '--target-dir', build, '--target', target, ...flags));
      const divergent = rows.filter(row => !row.referenceDisagreements?.length && row.literal !== row.single);
      const ok = rows.every(row => !row.failures.length);
      runs.push({ target, mode, ok, rows });
      console.error(target, mode, ok ? 'PASS' : 'FAIL', 'literal vs single:', divergent.length);
    } catch (error) {
      runs.push({ target, mode, ok: false, error: error.message });
      console.error(target, mode, error.message);
    }
  }
}
const summary = summarize(runs);
console.log(JSON.stringify({
  toolchain, ...summary, runs,
}, null, 2));
if (!summary.ok) process.exitCode = 1;
