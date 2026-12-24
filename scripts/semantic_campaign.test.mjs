import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  MODES,
  TARGETS,
  deriveSeed,
  main,
} from './semantic_campaign.mjs';
import { GENERATION_LIMITS } from '../regressions/semantic_probes/expr/generator.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const RUN_SH = join(REPO_ROOT, 'run.sh');

function captureStream() {
  let text = '';
  return {
    stream: {
      write(chunk) {
        text += String(chunk);
        return true;
      },
    },
    text() {
      return text;
    },
  };
}

function validLegacyScript(overrides = {}) {
  const summary = {
    ok: true,
    toolchain: 'stub-toolchain',
    expectedRecordsPerRun: 5,
    configs: { total: 8, passed: 8, failed: 0 },
    numericMismatch: [],
    textMismatch: [],
    missing: [],
    duplicate: [],
    malformed: [],
    unknown: [],
    runErrors: [],
    runs: Array.from({ length: 8 }, (_, index) => ({ index })),
    ...overrides,
  };
  return [
    "console.error('legacy stub started');",
    `console.log(${JSON.stringify(JSON.stringify(summary))});`,
    summary.ok ? '' : 'process.exitCode = 1;',
  ].join('\n');
}

function stubModuleSource(suite, logPath, behavior = 'pass') {
  const lines = [
    "import { appendFileSync } from 'node:fs';",
    `const logPath = ${JSON.stringify(logPath)};`,
    'export async function run(options = {}) {',
    `  appendFileSync(logPath, JSON.stringify({ suite: ${JSON.stringify(suite)}, options }) + '\\n');`,
  ];
  if (behavior === 'fail') {
    lines.push(
      "  return { ok: false, checks: options.count ?? 1, failures: [{ id: 'stub.failure', expected: 1, observed: 2 }] };",
    );
  } else if (behavior === 'throw') {
    lines.push("  throw new Error('stub module exploded');");
  } else if (behavior === 'invalid') {
    lines.push("  return { ok: 'yes', checks: -1, failures: 'nope' };");
  } else if (behavior === 'inconsistent') {
    lines.push(
      "  return { ok: true, checks: 1, failures: [{ id: 'contradiction' }] };",
    );
  } else if (behavior === 'zero') {
    lines.push('  return { ok: true, checks: 0, failures: [] };');
  } else if (typeof behavior === 'object' && behavior.delayMs) {
    lines.push(
      `  await new Promise(resolve => setTimeout(resolve, ${behavior.delayMs}));`,
      '  return { ok: true, checks: 1, failures: [], extra: true };',
    );
  } else {
    lines.push(
      '  return { ok: true, checks: options.count ?? 1, failures: [], extra: true };',
    );
  }
  lines.push('}', '');
  return lines.join('\n');
}

function makeFixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'semantic-campaign-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, 'scripts');
  const corpus = join(root, 'corpus');
  const logPath = join(root, 'calls.jsonl');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(corpus, { recursive: true });
  mkdirSync(join(root, 'regressions', 'semantic_probes'), { recursive: true });

  const legacy = options.legacy;
  if (legacy !== false) {
    writeFileSync(
      join(scripts, 'test_semantic_probes.mjs'),
      typeof legacy === 'string' ? legacy : validLegacyScript(),
      'utf8',
    );
  }

  const modules = options.modules ?? {};
  const behaviors = new Set(['pass', 'fail', 'throw', 'invalid', 'inconsistent', 'zero']);
  const suiteNames = ['numeric', 'strings', 'expr', 'typed', 'stdlib', 'coverage'];
  for (const suite of suiteNames) {
    const value = modules[suite];
    if (value === false) continue;
    const dir = join(root, 'regressions', 'semantic_probes', suite);
    mkdirSync(dir, { recursive: true });
    const isBehavior =
      value === undefined ||
      typeof value === 'object' ||
      (typeof value === 'string' && behaviors.has(value));
    const source = isBehavior
      ? stubModuleSource(suite, logPath, value ?? 'pass')
      : value;
    writeFileSync(join(dir, 'index.mjs'), source, 'utf8');
  }

  if (typeof options.triage === 'string') {
    const dir = join(root, 'regressions', 'semantic_probes', 'triage');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.mjs'), options.triage, 'utf8');
  }

  return { root, corpus, logPath };
}

function readCalls(logPath) {
  if (!existsSync(logPath)) return [];
  const text = readFileSync(logPath, 'utf8').trim();
  if (!text) return [];
  return text.split('\n').map(line => JSON.parse(line));
}

async function runFixture(fixture, args, contextOverrides = {}) {
  const stdout = captureStream();
  const stderr = captureStream();
  const code = await main(args, {
    root: fixture.root,
    cwd: fixture.root,
    stdout: stdout.stream,
    stderr: stderr.stream,
    logger: () => {},
    env: process.env,
    forwardLegacyStderr: false,
    ...contextOverrides,
  });
  let report = null;
  if (stdout.text().trim()) {
    try {
      report = JSON.parse(stdout.text());
    } catch {
      report = null;
    }
  }
  return {
    code,
    stdout: stdout.text(),
    stderr: stderr.text(),
    report,
  };
}

function runDirNames(outRoot) {
  if (!existsSync(outRoot)) return [];
  return readdirSync(outRoot)
    .filter(name => statSync(join(outRoot, name)).isDirectory())
    .sort();
}

test('--help prints usage and run.sh semantic-probes forwards help', () => {
  const result = spawnSync('bash', [RUN_SH, 'semantic-probes', '--help'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /semantic_campaign\.mjs/);
  assert.match(result.stdout, /legacy/);
  assert.match(result.stdout, /固定 8 个配置/);
});

test('legacy suite runs aliases, fixed eight configs, and saves isolated files', async t => {
  const fixture = makeFixture(t);
  const outRoot = join(fixture.root, 'out');
  const result = await runFixture(fixture, [
    '--suite', 'probes',
    '--seed', '7',
    '--count', '5',
    '--depth', '2',
    '--corpus', 'corpus',
    '--out', outRoot,
    '--run-id', 'legacy-run',
  ]);

  assert.equal(result.code, 0);
  assert.ok(result.report);
  assert.equal(result.report.ok, true);
  assert.equal(result.report.checks, 40);
  assert.deepEqual(result.report.failures, []);
  assert.equal(result.report.suites.length, 1);

  const legacy = result.report.suites[0];
  assert.equal(legacy.suite, 'legacy');
  assert.equal(legacy.ok, true);
  assert.equal(legacy.fixedConfigurations, 8);
  assert.equal(legacy.configurationsTotal, 8);
  assert.equal(legacy.filterable, false);
  assert.deepEqual(legacy.targets, TARGETS);
  assert.deepEqual(legacy.modes, MODES);
  assert.equal(legacy.rounds, 1);
  assert.equal(legacy.failures.length, 0);

  const runDir = join(outRoot, 'legacy-run');
  assert.equal(result.report.runDir, runDir);
  assert.ok(existsSync(join(runDir, 'config.json')));
  assert.ok(existsSync(join(runDir, 'report.json')));
  assert.ok(existsSync(join(runDir, 'RERUN.md')));
  assert.ok(existsSync(join(runDir, 'rerun.sh')));
  assert.ok(existsSync(join(runDir, 'suites', 'legacy', 'stdout.log')));
  assert.ok(existsSync(join(runDir, 'suites', 'legacy', 'stderr.log')));
  assert.match(
    readFileSync(join(runDir, 'suites', 'legacy', 'stderr.log'), 'utf8'),
    /legacy stub started/,
  );
  assert.match(readFileSync(join(runDir, 'RERUN.md'), 'utf8'), /固定运行/);
  assert.match(readFileSync(join(runDir, 'RERUN.md'), 'utf8'), /--seed '7'/);

  const config = JSON.parse(readFileSync(join(runDir, 'config.json'), 'utf8'));
  assert.deepEqual(config.options.suites, ['legacy']);
  assert.equal(config.options.seed, 7);
  assert.equal(config.options.corpus, fixture.corpus);
  assert.equal(config.options.corpusIsAbsolute, true);
  assert.equal(config.legacy.fixedConfigurations, 8);
  assert.equal(config.legacy.filterable, false);
  assert.equal(readCalls(fixture.logPath).length, 0);
});

test('legacy rejects target/mode filters instead of pretending to filter', async t => {
  const fixture = makeFixture(t);
  const filtered = await runFixture(fixture, [
    '--suite', 'legacy',
    '--targets', 'wasm',
    '--modes', 'debug',
    '--out', join(fixture.root, 'out'),
  ]);
  assert.equal(filtered.code, 2);
  assert.match(filtered.stderr, /固定运行/);
  assert.match(filtered.stderr, /不能按 --targets\/--modes 筛选/);
  assert.equal(existsSync(join(fixture.root, 'out')), false);

  const allFiltered = await runFixture(fixture, [
    '--suite', 'all',
    '--modes', 'release',
    '--out', join(fixture.root, 'out'),
  ]);
  assert.equal(allFiltered.code, 2);
  assert.match(allFiltered.stderr, /legacy/);
});

test('suite selection forwards targets/modes/seed/absolute corpus and hides expr-only count/depth', async t => {
  const fixture = makeFixture(t);
  const outRoot = join(fixture.root, 'out');
  const result = await runFixture(fixture, [
    '--suite', 'numeric,strings',
    '--seed', '42',
    '--count', '9',
    '--depth', '3',
    '--targets', 'wasm,js',
    '--modes', 'release',
    '--corpus', 'corpus',
    '--out', outRoot,
    '--run-id', 'select-run',
  ]);

  assert.equal(result.code, 0);
  assert.ok(result.report);
  assert.equal(result.report.ok, true);
  assert.equal(result.report.checks, 2);
  assert.deepEqual(
    result.report.suites.map(suite => suite.suite),
    ['numeric', 'strings'],
  );
  assert.equal(existsSync(join(outRoot, 'select-run', 'suites', 'legacy')), false);
  assert.equal(existsSync(join(outRoot, 'select-run', 'suites', 'expr')), false);

  const calls = readCalls(fixture.logPath);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.suite), ['numeric', 'strings']);
  for (const call of calls) {
    assert.deepEqual(call.options, {
      targets: ['wasm', 'js'],
      modes: ['release'],
      seed: 42,
      corpus: fixture.corpus,
    });
  }
});

test('module failures, exceptions, invalid results, and missing modules exit 1', async t => {
  const fixture = makeFixture(t, {
    legacy: false,
    modules: {
      numeric: 'fail',
      strings: 'invalid',
      expr: false,
    },
  });
  const outRoot = join(fixture.root, 'out');
  const result = await runFixture(fixture, [
    '--suite', 'numeric,strings,expr',
    '--seed', '3',
    '--count', '2',
    '--out', outRoot,
    '--run-id', 'failure-run',
  ]);

  assert.equal(result.code, 1);
  assert.ok(result.report);
  assert.equal(result.report.ok, false);
  assert.ok(result.report.failures.length >= 4);

  const bySuite = Object.fromEntries(
    result.report.suites.map(suite => [suite.suite, suite]),
  );
  assert.equal(bySuite.numeric.ok, false);
  assert.equal(bySuite.numeric.failures.length, 1);
  assert.equal(bySuite.numeric.failures[0].id, 'stub.failure');
  assert.equal(bySuite.numeric.failures[0].kind, 'failure');
  assert.equal(bySuite.numeric.failures[0].suite, 'numeric');
  assert.equal(bySuite.numeric.failures[0].seed, 3);
  assert.equal(bySuite.numeric.failures[0].round, 0);

  assert.equal(bySuite.strings.ok, false);
  const kinds = bySuite.strings.failures.map(item => item.kind);
  assert.ok(kinds.includes('invalid_result'));
  assert.ok(kinds.length >= 3);

  assert.equal(bySuite.expr.ok, false);
  assert.equal(bySuite.expr.failures[0].kind, 'module_load_error');
  assert.match(bySuite.expr.failures[0].error, /缺少套件模块/);

  const runDir = join(outRoot, 'failure-run');
  assert.ok(existsSync(join(runDir, 'report.json')));
  assert.ok(existsSync(join(runDir, 'suites', 'numeric', 'round-000.json')));
  assert.ok(existsSync(join(runDir, 'suites', 'strings', 'result.json')));
});

test('module exception and inconsistent ok/failures are reported', async t => {
  const fixture = makeFixture(t, {
    modules: {
      numeric: 'throw',
      strings: 'inconsistent',
      expr: 'pass',
    },
  });
  const sameModule = makeFixture(t, {
    modules: {
      expr: 'pass',
    },
  });
  const result = await runFixture(fixture, [
    '--suite', 'numeric,strings,expr',
    '--out', join(fixture.root, 'out'),
    '--run-id', 'mixed',
  ]);
  assert.equal(result.code, 1);
  const suiteMap = Object.fromEntries(
    result.report.suites.map(suite => [suite.suite, suite]),
  );
  assert.equal(suiteMap.numeric.failures[0].kind, 'exception');
  assert.match(suiteMap.numeric.failures[0].error, /stub module exploded/);
  assert.ok(
    suiteMap.strings.failures.some(item => item.kind === 'inconsistent_result'),
  );
  assert.equal(suiteMap.expr.ok, true);

  const okResult = await runFixture(sameModule, [
    '--suite', 'expr',
    '--out', join(sameModule.root, 'out'),
    '--run-id', 'ok-run',
  ]);
  assert.equal(okResult.code, 0);
  assert.equal(okResult.report.ok, true);
});

test('expr multi-round seeds are reproducible and output dirs are isolated', async t => {
  const fixture = makeFixture(t);
  const outRoot = join(fixture.root, 'out');
  const baseArgs = [
    '--suite', 'expr',
    '--seed', '123',
    '--count', '2',
    '--depth', '1',
    '--rounds', '3',
    '--corpus', 'corpus',
    '--out', outRoot,
  ];
  const first = await runFixture(fixture, [...baseArgs, '--run-id', 'expr-a']);
  const second = await runFixture(fixture, [...baseArgs, '--run-id', 'expr-b']);
  assert.equal(first.code, 0);
  assert.equal(second.code, 0);
  assert.equal(first.report.ok, true);
  assert.equal(second.report.ok, true);

  const expectedSeeds = [123, deriveSeed(123, 'expr', 1), deriveSeed(123, 'expr', 2)];
  assert.deepEqual(
    first.report.suites[0].roundRuns.map(item => item.seed),
    expectedSeeds,
  );
  assert.deepEqual(
    second.report.suites[0].roundRuns.map(item => item.seed),
    expectedSeeds,
  );
  assert.equal(first.report.checks, 6);
  assert.equal(second.report.checks, 6);
  assert.equal(first.report.suites[0].rounds, 3);
  assert.equal(first.report.suites[0].roundsPolicy, 'expr-continuous');

  const calls = readCalls(fixture.logPath);
  assert.equal(calls.length, 6);
  assert.deepEqual(
    calls.slice(0, 3).map(call => call.options.seed),
    expectedSeeds,
  );
  assert.equal('replay' in calls[0].options, false);
  assert.equal(calls[1].options.replay, false);
  assert.equal(calls[2].options.replay, false);
  assert.deepEqual(
    calls.slice(3, 6).map(call => call.options.seed),
    expectedSeeds,
  );
  assert.equal('replay' in calls[3].options, false);
  assert.equal(calls[4].options.replay, false);
  assert.equal(calls[5].options.replay, false);

  const firstReport = JSON.parse(
    readFileSync(join(outRoot, 'expr-a', 'report.json'), 'utf8'),
  );
  const secondReport = JSON.parse(
    readFileSync(join(outRoot, 'expr-b', 'report.json'), 'utf8'),
  );
  assert.equal(firstReport.runId, 'expr-a');
  assert.equal(secondReport.runId, 'expr-b');
  assert.ok(existsSync(join(outRoot, 'expr-a', 'suites', 'expr', 'round-002.json')));
  assert.ok(existsSync(join(outRoot, 'expr-b', 'suites', 'expr', 'round-002.json')));
  const roundDoc = JSON.parse(
    readFileSync(
      join(outRoot, 'expr-a', 'suites', 'expr', 'round-002.json'),
      'utf8',
    ),
  );
  assert.equal(roundDoc.result.extra, true);
  assert.equal(roundDoc.seed, expectedSeeds[2]);
});

test('expr continuous rounds stop at the time budget and respect --rounds', async t => {
  const fixture = makeFixture(t, {
    modules: { expr: { delayMs: 60 } },
  });
  const outRoot = join(fixture.root, 'out');
  const started = Date.now();
  const timed = await runFixture(fixture, [
    '--suite', 'expr',
    '--seed', '5',
    '--count', '1',
    '--duration', '0.5',
    '--out', outRoot,
    '--run-id', 'timed',
  ]);
  const elapsed = Date.now() - started;

  assert.equal(timed.code, 0);
  assert.ok(timed.report);
  assert.equal(timed.report.ok, true);
  const exprSuite = timed.report.suites[0];
  assert.ok(exprSuite.rounds >= 2, `expected multiple rounds, got ${exprSuite.rounds}`);
  assert.ok(exprSuite.rounds <= 20, `time budget did not limit rounds: ${exprSuite.rounds}`);
  assert.ok(elapsed < 5000, `timed run took too long: ${elapsed}ms`);
  assert.equal(exprSuite.timeBudgetSeconds, 0.5);
  assert.equal(exprSuite.maxRounds, null);
  assert.equal(exprSuite.roundsPolicy, 'expr-continuous');
  for (let round = 0; round < exprSuite.roundRuns.length; round += 1) {
    const expected = round === 0 ? 5 : deriveSeed(5, 'expr', round);
    assert.equal(exprSuite.roundRuns[round].seed, expected);
  }

  const callsBefore = readCalls(fixture.logPath).length;
  const bounded = await runFixture(fixture, [
    '--suite', 'expr',
    '--seed', '5',
    '--count', '1',
    '--duration', '30',
    '--rounds', '2',
    '--out', outRoot,
    '--run-id', 'bounded',
  ]);
  assert.equal(bounded.code, 0);
  assert.equal(bounded.report.suites[0].rounds, 2);
  assert.equal(bounded.report.suites[0].maxRounds, 2);
  assert.equal(readCalls(fixture.logPath).length, callsBefore + 2);
});

test('repeated runs use distinct directories, refuse run-id clobbering, and save rerun files', async t => {
  const fixture = makeFixture(t);
  const outRoot = join(fixture.root, 'out');
  const args = [
    '--suite', 'numeric',
    '--seed', '8',
    '--count', '4',
    '--depth', '2',
    '--targets', 'wasm-gc',
    '--modes', 'debug',
    '--corpus', 'corpus',
    '--out', outRoot,
  ];
  const first = await runFixture(fixture, args);
  const second = await runFixture(fixture, args);
  assert.equal(first.code, 0);
  assert.equal(second.code, 0);
  assert.notEqual(first.report.runId, second.report.runId);
  assert.notEqual(first.report.runDir, second.report.runDir);
  assert.equal(runDirNames(outRoot).length, 2);

  const originalReport = readFileSync(
    join(first.report.runDir, 'report.json'),
    'utf8',
  );
  const duplicate = await runFixture(fixture, [
    ...args,
    '--run-id', first.report.runId,
  ]);
  assert.equal(duplicate.code, 2);
  assert.match(duplicate.stderr, /拒绝覆盖/);
  assert.equal(
    readFileSync(join(first.report.runDir, 'report.json'), 'utf8'),
    originalReport,
  );

  const rerunScript = join(first.report.runDir, 'rerun.sh');
  const rerunText = readFileSync(rerunScript, 'utf8');
  assert.match(rerunText, /^#!\/usr\/bin\/env bash/m);
  assert.match(rerunText, /--suite 'numeric'/);
  assert.match(rerunText, /--targets 'wasm-gc'/);
  assert.match(rerunText, /--modes 'debug'/);
  assert.match(rerunText, /--seed '8'/);
  assert.match(rerunText, /--corpus/);
  assert.ok((statSync(rerunScript).mode & 0o111) !== 0);
  assert.match(readFileSync(join(first.report.runDir, 'RERUN.md'), 'utf8'), /历史复跑说明/);
  assert.match(readFileSync(join(first.report.runDir, 'RERUN.md'), 'utf8'), /FNV-1a-32/);

  const config = JSON.parse(
    readFileSync(join(first.report.runDir, 'config.json'), 'utf8'),
  );
  assert.deepEqual(config.options.suites, ['numeric']);
  assert.deepEqual(config.options.targets, ['wasm-gc']);
  assert.deepEqual(config.options.modes, ['debug']);
  assert.equal(config.options.seed, 8);
  assert.equal(config.options.corpus, fixture.corpus);
  assert.equal(config.legacy.fixedConfigurations, 8);
  assert.equal(config.rerun.script, 'rerun.sh');
});

test('rerun keeps --suite all for all/default runs and explicit suite lists for explicit runs', async t => {
  const allFixture = makeFixture(t);
  const allOut = join(allFixture.root, 'out');
  const allRun = await runFixture(allFixture, [
    '--suite', 'all',
    '--seed', '9',
    '--count', '2',
    '--depth', '1',
    '--corpus', 'corpus',
    '--out', allOut,
    '--run-id', 'rerun-all',
  ]);
  assert.equal(allRun.code, 0);
  assert.equal(allRun.report.options.requestedAll, true);
  const allScript = readFileSync(join(allOut, 'rerun-all', 'rerun.sh'), 'utf8');
  const allMarkdown = readFileSync(join(allOut, 'rerun-all', 'RERUN.md'), 'utf8');
  assert.match(allScript, /--suite 'all'/);
  assert.doesNotMatch(allScript, /legacy,numeric,strings,expr,typed,stdlib,coverage/);
  assert.match(allMarkdown, /--suite 'all'/);
  assert.doesNotMatch(allMarkdown, /legacy,numeric,strings,expr,typed,stdlib,coverage/);

  const defaultFixture = makeFixture(t);
  const defaultOut = join(defaultFixture.root, 'out');
  const defaultRun = await runFixture(defaultFixture, [
    '--seed', '10',
    '--count', '2',
    '--depth', '1',
    '--corpus', 'corpus',
    '--out', defaultOut,
    '--run-id', 'rerun-default-all',
  ]);
  assert.equal(defaultRun.code, 0);
  assert.equal(defaultRun.report.options.requestedAll, true);
  assert.match(
    readFileSync(join(defaultOut, 'rerun-default-all', 'rerun.sh'), 'utf8'),
    /--suite 'all'/,
  );
  assert.match(
    readFileSync(join(defaultOut, 'rerun-default-all', 'RERUN.md'), 'utf8'),
    /--suite 'all'/,
  );

  const explicitFixture = makeFixture(t);
  const explicitOut = join(explicitFixture.root, 'out');
  const explicitRun = await runFixture(explicitFixture, [
    '--suite', 'typed,coverage',
    '--seed', '11',
    '--count', '4',
    '--depth', '1',
    '--corpus', 'corpus',
    '--out', explicitOut,
    '--run-id', 'rerun-explicit',
  ]);
  assert.equal(explicitRun.code, 0);
  assert.equal(explicitRun.report.options.requestedAll, false);
  const explicitScript = readFileSync(
    join(explicitOut, 'rerun-explicit', 'rerun.sh'),
    'utf8',
  );
  const explicitMarkdown = readFileSync(
    join(explicitOut, 'rerun-explicit', 'RERUN.md'),
    'utf8',
  );
  assert.match(explicitScript, /--suite 'typed,coverage'/);
  assert.doesNotMatch(explicitScript, /--suite 'all'/);
  assert.match(explicitMarkdown, /--suite 'typed,coverage'/);
  assert.doesNotMatch(explicitMarkdown, /--suite 'all'/);
  assert.equal(
    JSON.parse(
      readFileSync(join(explicitOut, 'rerun-explicit', 'config.json'), 'utf8'),
    ).generationPolicy.coverage.relaxedForAll,
    false,
  );
});

test('default expr corpus lives under out, is created, and reloads tracked history', async t => {
  const fixture = makeFixture(t);
  const historyDir = join(
    fixture.root,
    'regressions',
    'semantic_probes',
    'expr',
    'corpus',
    'history_one',
  );
  mkdirSync(historyDir, { recursive: true });
  writeFileSync(join(historyDir, 'case.json'), '{"id":"history_one"}\n', 'utf8');

  const defaultCorpus = join(fixture.root, 'out', 'semantic_probes_corpus');
  const keptDir = join(defaultCorpus, 'keep_one');
  mkdirSync(keptDir, { recursive: true });
  writeFileSync(join(keptDir, 'case.json'), '{"id":"keep_one"}\n', 'utf8');

  const outRoot = join(fixture.root, 'reports');
  const args = [
    '--suite', 'expr',
    '--seed', '11',
    '--count', '1',
    '--depth', '1',
    '--out', outRoot,
  ];
  const first = await runFixture(fixture, [...args, '--run-id', 'corpus-a']);
  assert.equal(first.code, 0);
  assert.equal(first.report.options.corpus, defaultCorpus);
  assert.notEqual(first.report.options.corpus, fixture.root);
  assert.equal(statSync(defaultCorpus).isDirectory(), true);
  assert.ok(existsSync(join(defaultCorpus, 'history_one', 'case.json')));
  assert.equal(
    readFileSync(join(keptDir, 'case.json'), 'utf8'),
    '{"id":"keep_one"}\n',
  );

  const config = JSON.parse(
    readFileSync(join(outRoot, 'corpus-a', 'config.json'), 'utf8'),
  );
  assert.equal(config.options.corpusIsDefault, true);
  assert.equal(config.corpus.defaultPersistent, true);
  assert.equal(
    config.corpus.historySource,
    'regressions/semantic_probes/expr/corpus',
  );
  assert.deepEqual(config.corpus.historyImported, ['history_one']);
  assert.equal(config.corpus.historySkipped, 0);
  const calls = readCalls(fixture.logPath);
  assert.equal(calls[0].options.corpus, defaultCorpus);

  const second = await runFixture(fixture, [...args, '--run-id', 'corpus-b']);
  assert.equal(second.code, 0);
  const secondConfig = JSON.parse(
    readFileSync(join(outRoot, 'corpus-b', 'config.json'), 'utf8'),
  );
  assert.deepEqual(secondConfig.corpus.historyImported, []);
  assert.equal(secondConfig.corpus.historySkipped, 1);
});

test('ok:true with checks=0 is rejected for generated and legacy suites', async t => {
  const fixture = makeFixture(t, {
    legacy: false,
    modules: { numeric: 'zero' },
  });
  const zeroResult = await runFixture(fixture, [
    '--suite', 'numeric',
    '--out', join(fixture.root, 'out'),
    '--run-id', 'zero-run',
  ]);
  assert.equal(zeroResult.code, 1);
  assert.equal(zeroResult.report.ok, false);
  assert.equal(zeroResult.report.checks, 0);
  assert.equal(zeroResult.report.suites[0].ok, false);
  assert.ok(
    zeroResult.report.failures.some(item => item.kind === 'zero_checks'),
  );

  const legacyFixture = makeFixture(t, {
    legacy: validLegacyScript({ expectedRecordsPerRun: 0 }),
  });
  const legacyResult = await runFixture(legacyFixture, [
    '--suite', 'legacy',
    '--out', join(legacyFixture.root, 'out'),
    '--run-id', 'zero-legacy',
  ]);
  assert.equal(legacyResult.code, 1);
  assert.equal(legacyResult.report.ok, false);
  assert.ok(
    legacyResult.report.failures.some(
      item => item.suite === 'legacy' && item.kind === 'zero_checks',
    ),
  );
});

test('CLI --seed raw value is used unchanged in the reproducible first round', async t => {
  const fixture = makeFixture(t);
  const outRoot = join(fixture.root, 'out');
  const args = [
    '--suite', 'expr',
    '--seed', '4000000000',
    '--count', '2',
    '--depth', '1',
    '--rounds', '2',
    '--corpus', 'corpus',
    '--out', outRoot,
  ];
  const first = await runFixture(fixture, [...args, '--run-id', 'seed-a']);
  const second = await runFixture(fixture, [...args, '--run-id', 'seed-b']);
  assert.equal(first.code, 0);
  assert.equal(second.code, 0);
  assert.equal(first.report.options.seed, 4000000000);
  const expected = [4000000000, deriveSeed(4000000000, 'expr', 1)];
  assert.deepEqual(
    first.report.suites[0].roundRuns.map(item => item.seed),
    expected,
  );
  assert.deepEqual(
    second.report.suites[0].roundRuns.map(item => item.seed),
    expected,
  );
  const calls = readCalls(fixture.logPath);
  assert.deepEqual(
    calls.slice(0, 2).map(call => call.options.seed),
    expected,
  );
  assert.deepEqual(
    calls.slice(2, 4).map(call => call.options.seed),
    expected,
  );
  const config = JSON.parse(
    readFileSync(join(outRoot, 'seed-a', 'config.json'), 'utf8'),
  );
  assert.equal(config.options.seed, 4000000000);
});

test('workflow installs unzip/curl, runs present suite tests, and uploads corpus', () => {
  const workflow = readFileSync(
    join(REPO_ROOT, '.github', 'workflows', 'semantic-campaign.yml'),
    'utf8',
  );
  assert.match(workflow, /unzip/);
  assert.match(workflow, /curl/);
  assert.match(workflow, /libmpfr-dev/);
  assert.match(workflow, /regressions\/semantic_probes\/judge\.test\.mjs/);
  assert.match(workflow, /\*\.test\.mjs/);
  assert.match(workflow, /node --test/);
  assert.match(workflow, /out\/semantic_probes_corpus/);
  assert.match(workflow, /regressions\/semantic_probes\/expr\/corpus/);
  assert.match(workflow, /round-000\.json/);
  assert.match(workflow, /softfloat\.get\('available'\) is not True/);
  assert.match(workflow, /mpfr\.get\('providerUsed'\) != 'libmpfr'/);
  assert.match(workflow, /referenceDisagreements/);
});

test('legacy failures and non-eight summaries are surfaced', async t => {
  const fixture = makeFixture(t, {
    legacy: validLegacyScript({
      ok: false,
      configs: { total: 8, passed: 7, failed: 1 },
      numericMismatch: [{ id: 'float.add', expected: '0', observed: '1' }],
    }),
  });
  const result = await runFixture(fixture, [
    '--suite', 'legacy',
    '--out', join(fixture.root, 'out'),
    '--run-id', 'legacy-fail',
  ]);
  assert.equal(result.code, 1);
  assert.equal(result.report.ok, false);
  const legacy = result.report.suites[0];
  assert.equal(legacy.ok, false);
  assert.equal(legacy.fixedConfigurations, 8);
  assert.ok(legacy.failures.some(item => item.kind === 'numericMismatch'));
  assert.ok(legacy.failures.some(item => item.kind === 'legacy_exit'));

  const wrongCount = makeFixture(t, {
    legacy: validLegacyScript({
      configs: { total: 4, passed: 4, failed: 0 },
      runs: Array.from({ length: 4 }, (_, index) => ({ index })),
    }),
  });
  const wrongCountResult = await runFixture(wrongCount, [
    '--suite', 'legacy',
    '--out', join(wrongCount.root, 'out'),
    '--run-id', 'legacy-four',
  ]);
  assert.equal(wrongCountResult.code, 1);
  assert.equal(wrongCountResult.report.ok, false);
  assert.ok(
    wrongCountResult.report.failures.some(
      item => item.kind === 'unexpected_config_count' && item.expected === 8,
    ),
  );
});

test('expr GENERATION_LIMITS apply only when expr is selected', async t => {
  const fixture = makeFixture(t);
  const outRoot = join(fixture.root, 'out');
  const overCount = await runFixture(fixture, [
    '--suite', 'expr',
    '--count', String(GENERATION_LIMITS.count + 1),
    '--out', outRoot,
  ]);
  assert.equal(overCount.code, 2);
  assert.match(overCount.stderr, new RegExp(String(GENERATION_LIMITS.count)));

  const overDepth = await runFixture(fixture, [
    '--suite', 'all',
    '--depth', String(GENERATION_LIMITS.depth + 1),
    '--out', outRoot,
  ]);
  assert.equal(overDepth.code, 2);
  assert.match(overDepth.stderr, new RegExp(String(GENERATION_LIMITS.depth)));
  assert.equal(existsSync(outRoot), false);

  const numericOver = await runFixture(fixture, [
    '--suite', 'numeric',
    '--seed', '17',
    '--count', String(GENERATION_LIMITS.count + 1),
    '--depth', String(GENERATION_LIMITS.depth + 1),
    '--out', outRoot,
    '--run-id', 'numeric-over',
  ]);
  assert.equal(numericOver.code, 0);
  const boundary = await runFixture(fixture, [
    '--suite', 'expr',
    '--seed', '17',
    '--count', String(GENERATION_LIMITS.count),
    '--depth', String(GENERATION_LIMITS.depth),
    '--out', outRoot,
    '--run-id', 'expr-limit',
  ]);
  assert.equal(boundary.code, 0);
  assert.equal(boundary.report.suites[0].checks, GENERATION_LIMITS.count);

  const calls = readCalls(fixture.logPath);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].suite, 'numeric');
  assert.equal('count' in calls[0].options, false);
  assert.equal('depth' in calls[0].options, false);
  assert.equal(calls[1].suite, 'expr');
  assert.equal(calls[1].options.count, GENERATION_LIMITS.count);
  assert.equal(calls[1].options.depth, GENERATION_LIMITS.depth);
});

test('configuration errors return exit code 2', async t => {
  const fixture = makeFixture(t);
  const cases = [
    ['--suite', 'unknown'],
    ['--seed', '4294967296'],
    ['--count', '0'],
    ['--depth', '-1'],
    ['--depth', '0'],
    ['--duration', '-1'],
    ['--rounds', '0'],
    ['--targets', 'bogus'],
    ['--modes', 'fast'],
    ['--corpus', 'missing-dir'],
    ['--triage-store', ''],
    ['--unknown-flag'],
    ['positional'],
  ];
  for (const args of cases) {
    const result = await runFixture(fixture, [
      ...args,
      '--out', join(fixture.root, 'out'),
    ]);
    assert.equal(result.code, 2, `expected exit 2 for ${args.join(' ')}`);
    assert.match(result.stderr, /semantic-campaign:/);
  }
  assert.equal(existsSync(join(fixture.root, 'out')), false);
});

test('typed/stdlib/coverage receive full options, run single-round, and all includes all suites', async t => {
  const fixture = makeFixture(t);
  const outRoot = join(fixture.root, 'out');
  const result = await runFixture(fixture, [
    '--suite', 'typed,stdlib,coverage',
    '--seed', '42',
    '--count', '9',
    '--depth', '3',
    '--targets', 'wasm,js',
    '--modes', 'release',
    '--corpus', 'corpus',
    '--out', outRoot,
    '--run-id', 'new-suites',
    '--rounds', '2',
    '--duration', '1',
  ]);
  assert.equal(result.code, 0);
  assert.ok(result.report);
  assert.deepEqual(
    result.report.suites.map(suite => suite.suite),
    ['typed', 'stdlib', 'coverage'],
  );
  const expectedChecks = { typed: 9, stdlib: 1, coverage: 9 };
  for (const suite of result.report.suites) {
    assert.equal(suite.ok, true);
    assert.equal(suite.rounds, 1);
    assert.equal(suite.roundRuns.length, 1);
    assert.equal(suite.roundsPolicy, 'single');
    assert.equal(suite.checks, expectedChecks[suite.suite]);
    assert.equal(suite.timeBudgetSeconds, 0);
    assert.equal(suite.maxRounds, null);
    assert.equal(suite.roundRuns[0].metrics, null);
    assert.equal(suite.moduleCorpus, join(fixture.corpus, suite.suite));
    assert.equal(suite.requestedCount, 9);
    if (suite.suite === 'stdlib') {
      assert.equal(suite.moduleCount, 1);
      assert.deepEqual(suite.countPolicy, {
        requestedTotalCount: 9,
        categories: 10,
        perCategoryCount: 1,
        maxPerCategory: 32,
      });
    } else {
      assert.equal(suite.moduleCount, 9);
    }
  }
  const calls = readCalls(fixture.logPath);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.deepEqual(call.options, {
      targets: ['wasm', 'js'],
      modes: ['release'],
      seed: 42,
      corpus: join(fixture.corpus, call.suite),
      count: call.suite === 'stdlib' ? 1 : 9,
      depth: 3,
    });
    assert.equal('replay' in call.options, false);
    assert.equal('requireCompilerCoverage' in call.options, false);
  }

  const allFixture = makeFixture(t);
  const allResult = await runFixture(allFixture, [
    '--suite', 'all',
    '--seed', '5',
    '--count', '2',
    '--depth', '1',
    '--corpus', 'corpus',
    '--out', join(allFixture.root, 'out'),
    '--run-id', 'all-run',
  ]);
  assert.equal(allResult.code, 0);
  assert.deepEqual(
    allResult.report.suites.map(suite => suite.suite),
    ['legacy', 'numeric', 'strings', 'expr', 'typed', 'stdlib', 'coverage'],
  );
  assert.equal(allResult.report.checks, 49);
  const allCalls = readCalls(allFixture.logPath);
  assert.deepEqual(
    allCalls.map(call => call.suite),
    ['numeric', 'strings', 'expr', 'typed', 'stdlib', 'coverage'],
  );
  for (const call of allCalls) {
    assert.equal('count' in call.options, ['typed', 'stdlib', 'coverage', 'expr'].includes(call.suite));
    if (['typed', 'stdlib', 'coverage', 'expr'].includes(call.suite)) {
      assert.equal(
        call.options.count,
        call.suite === 'stdlib' ? 1 : 2,
      );
      assert.equal(call.options.depth, 1);
    }
    if (['typed', 'stdlib', 'coverage'].includes(call.suite)) {
      assert.equal(call.options.corpus, join(allFixture.corpus, call.suite));
    } else if (call.suite === 'expr') {
      assert.equal(call.options.corpus, allFixture.corpus);
    }
    if (call.suite === 'coverage') {
      assert.equal(call.options.requireCompilerCoverage, false);
    } else {
      assert.equal('requireCompilerCoverage' in call.options, false);
    }
  }
});

test('count bounds validate typed/stdlib only when selected and stdlib maps total to per-category', async t => {
  const fixture = makeFixture(t);
  const outRoot = join(fixture.root, 'out');
  const overTyped = await runFixture(fixture, [
    '--suite', 'typed',
    '--count', '129',
    '--out', outRoot,
  ]);
  assert.equal(overTyped.code, 2);
  assert.match(overTyped.stderr, /typed/);
  assert.match(overTyped.stderr, /128/);
  assert.equal(existsSync(outRoot), false);

  const typedBoundary = await runFixture(fixture, [
    '--suite', 'typed',
    '--count', '128',
    '--targets', 'js',
    '--modes', 'release',
    '--corpus', 'corpus',
    '--out', outRoot,
    '--run-id', 'typed-128',
  ]);
  assert.equal(typedBoundary.code, 0);
  assert.equal(readCalls(fixture.logPath).at(-1).options.count, 128);
  assert.equal(typedBoundary.report.options.typedCountLimit, 128);

  const numericUnbounded = await runFixture(fixture, [
    '--suite', 'numeric',
    '--count', '129',
    '--out', outRoot,
    '--run-id', 'numeric-129',
  ]);
  assert.equal(numericUnbounded.code, 0);
  assert.equal(
    'count' in readCalls(fixture.logPath).at(-1).options,
    false,
  );

  const overStdlib = await runFixture(fixture, [
    '--suite', 'stdlib',
    '--count', '321',
    '--out', outRoot,
  ]);
  assert.equal(overStdlib.code, 2);
  assert.match(overStdlib.stderr, /stdlib/);
  assert.match(overStdlib.stderr, /33/);

  const stdlibBoundary = await runFixture(fixture, [
    '--suite', 'stdlib',
    '--count', '320',
    '--targets', 'js',
    '--modes', 'release',
    '--corpus', 'corpus',
    '--out', outRoot,
    '--run-id', 'stdlib-320',
  ]);
  assert.equal(stdlibBoundary.code, 0);
  const stdlibCall = readCalls(fixture.logPath).at(-1);
  assert.equal(stdlibCall.suite, 'stdlib');
  assert.equal(stdlibCall.options.count, 32);
  assert.deepEqual(stdlibBoundary.report.suites[0].countPolicy, {
    requestedTotalCount: 320,
    categories: 10,
    perCategoryCount: 32,
    maxPerCategory: 32,
  });
  assert.equal(stdlibBoundary.report.options.stdlibPerCategoryCount, 32);

  const help = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts', 'semantic_campaign.mjs'), '--help'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /typed 上限 128/);
  assert.match(help.stdout, /Math\.ceil\(count\/10\)/);
  assert.match(help.stdout, /1\.\.320/);
});

test('unified metrics.json uses expr metrics, sums rounds, and keeps unknown non-expr counters null', async t => {
  const exprSource = [
    'export async function run() {',
    '  return {',
    '    ok: true,',
    '    checks: 99,',
    '    failures: [],',
    '    metrics: {',
    '      generated: 4,',
    '      compiled: 3,',
    '      executed: 2,',
    '      verified: 1,',
    '      mismatched: 1,',
    '      compile_failed: 1,',
    '      inconclusive: 1,',
    '    },',
    '  };',
    '}',
    '',
  ].join('\n');
  const fixture = makeFixture(t, { modules: { expr: exprSource } });
  const outRoot = join(fixture.root, 'out');
  const result = await runFixture(fixture, [
    '--suite', 'expr',
    '--seed', '123',
    '--count', '4',
    '--depth', '1',
    '--rounds', '2',
    '--corpus', 'corpus',
    '--out', outRoot,
    '--run-id', 'metrics-expr',
  ]);
  assert.equal(result.code, 0);
  assert.equal(result.report.checks, 198);

  const metricsPath = join(outRoot, 'metrics-expr', 'metrics.json');
  assert.ok(existsSync(metricsPath));
  assert.equal(result.report.metricsFile, metricsPath);
  const metrics = JSON.parse(readFileSync(metricsPath, 'utf8'));
  assert.deepEqual(result.report.metrics, metrics);
  const exprMetrics = metrics.suites.find(item => item.suite === 'expr');
  assert.ok(exprMetrics);
  assert.deepEqual(metrics.bySuite.expr, exprMetrics);
  assert.equal(exprMetrics.planned, 8);
  assert.equal(exprMetrics.generated, 8);
  assert.equal(exprMetrics.compiled, 6);
  assert.equal(exprMetrics.executed, 4);
  assert.equal(exprMetrics.verified, 2);
  assert.equal(exprMetrics.mismatched, 2);
  assert.equal(exprMetrics.compile_failed, 2);
  assert.equal(exprMetrics.errors, 4);
  assert.equal(exprMetrics.inconclusive, 2);
  assert.equal(exprMetrics.units.generated, 'observation_rows');
  assert.equal(exprMetrics.units.verified, 'observation_rows');
  assert.equal(exprMetrics.units.compiled, 'configurations');
  assert.equal(exprMetrics.units.executed, 'configurations');
  assert.equal(metrics.totals.planned, 8);
  assert.equal(metrics.totals.generated, 8);
  assert.equal(metrics.totals.verified, 2);
  assert.equal(metrics.totals.compiled, 6);
  assert.equal(metrics.totals.executed, 4);
  assert.equal(metrics.totals.errors, 4);
  assert.equal(metrics.totals.inconclusive, 2);
  assert.equal(metrics.totalsByUnit.observation_rows.verified, 2);
  assert.equal(metrics.totalsByUnit.configurations.compiled, 6);
  const roundDoc = JSON.parse(
    readFileSync(
      join(outRoot, 'metrics-expr', 'suites', 'expr', 'round-000.json'),
      'utf8',
    ),
  );
  assert.equal(roundDoc.metrics.compile_failed, 1);
  assert.equal(roundDoc.result.metrics.verified, 1);

  const typedSource = [
    'export async function run() {',
    "  return { ok: true, checks: 9, failures: [], metrics: { planned: 5, verified: 2, errors: 0 } };",
    '}',
    '',
  ].join('\n');
  const partialFixture = makeFixture(t, {
    modules: { typed: typedSource, stdlib: 'pass' },
  });
  const partialOut = join(partialFixture.root, 'out');
  const partial = await runFixture(partialFixture, [
    '--suite', 'typed,stdlib',
    '--seed', '17',
    '--out', partialOut,
    '--run-id', 'metrics-partial',
  ]);
  assert.equal(partial.code, 0);
  const partialMetrics = JSON.parse(
    readFileSync(join(partialOut, 'metrics-partial', 'metrics.json'), 'utf8'),
  );
  const typedMetrics = partialMetrics.bySuite.typed;
  const stdlibMetrics = partialMetrics.bySuite.stdlib;
  assert.equal(typedMetrics.planned, 5);
  assert.equal(typedMetrics.verified, 2);
  assert.equal(typedMetrics.errors, 0);
  assert.equal(typedMetrics.inconclusive, null);
  assert.equal(stdlibMetrics.planned, null);
  assert.equal(stdlibMetrics.verified, null);
  assert.equal(stdlibMetrics.inconclusive, null);
  assert.equal(stdlibMetrics.errors, 0);
  assert.equal(partialMetrics.totals.planned, 5);
  assert.equal(partialMetrics.totals.verified, 2);
  assert.equal(partialMetrics.totals.inconclusive, null);
  assert.deepEqual(partialMetrics.unknownByField.verified, ['stdlib']);
  assert.deepEqual(partialMetrics.unknownByField.inconclusive, ['typed', 'stdlib']);
});

test('real legacy/numeric/strings/expr shapes populate known metrics and separate specUnclear', async t => {
  const legacyRuns = Array.from({ length: 8 }, (_, index) => ({
    target: ['wasm', 'wasm-gc', 'js', 'native'][Math.floor(index / 2)],
    mode: index % 2 === 0 ? 'debug' : 'release',
    result: {
      ok: true,
      counts: {
        expected: 892,
        validRecords: 892,
        passed: 892,
        numericMismatch: 0,
        textMismatch: 0,
        missing: 0,
        duplicate: 0,
        malformed: 0,
        unknown: 0,
      },
    },
  }));
  const legacyFixture = makeFixture(t, {
    legacy: validLegacyScript({ runs: legacyRuns }),
  });
  const legacyOut = join(legacyFixture.root, 'out');
  const legacyResult = await runFixture(legacyFixture, [
    '--suite', 'legacy',
    '--out', legacyOut,
    '--run-id', 'real-legacy',
  ]);
  assert.equal(legacyResult.code, 0);
  const legacyMetrics = JSON.parse(
    readFileSync(join(legacyOut, 'real-legacy', 'metrics.json'), 'utf8'),
  ).bySuite.legacy;
  assert.equal(legacyMetrics.planned, 7136);
  assert.equal(legacyMetrics.generated, 7136);
  assert.equal(legacyMetrics.verified, 7136);
  assert.equal(legacyMetrics.errors, 0);
  assert.deepEqual(legacyMetrics.configurations, {
    planned: 8,
    passed: 8,
    failed: 0,
  });
  assert.equal(legacyMetrics.units.verified, 'observation_rows');

  const numericResult = {
    ok: true,
    checks: 29032,
    checksPerConfig: 3629,
    passedChecks: 29032,
    uniqueChecks: 3629,
    configs: { total: 8, passed: 8, failed: 0 },
    failures: [],
    numericFailures: [],
    referenceDisagreements: [],
    ambiguities: [],
    missing: [],
    duplicate: [],
    malformed: [],
    unknown: [],
    runErrors: [],
    observations: { maxMathUlp: 1, nanPayloadVariations: 1361, ambiguityCount: 0 },
    runs: Array.from({ length: 8 }, (_, index) => ({
      target: ['wasm', 'wasm-gc', 'js', 'native'][Math.floor(index / 2)],
      mode: index % 2 === 0 ? 'debug' : 'release',
      result: {
        ok: true,
        counts: {
          expected: 3629,
          validRecords: 3629,
          passed: 3629,
          failures: 0,
          ambiguities: 0,
          missing: 0,
          duplicate: 0,
          malformed: 0,
          unknown: 0,
        },
      },
    })),
  };
  const stringsResult = {
    ok: true,
    checks: 3576,
    checksPassed: 3576,
    expectedRecordsPerRun: 447,
    configs: { total: 8, passed: 8, failed: 0 },
    failures: [],
    specUnclear: Array.from({ length: 4 }, (_, id) => ({ id: `lit.${id}` })),
    counts: {
      missing: 0,
      duplicate: 0,
      malformed: 0,
      unknown: 0,
      numericMismatch: 0,
      formatMismatch: 0,
      parseMismatch: 0,
      literalMismatch: 0,
      textMismatch: 0,
      specUnclear: 4,
    },
    runs: Array.from({ length: 8 }, (_, index) => ({
      target: ['wasm', 'wasm-gc', 'js', 'native'][Math.floor(index / 2)],
      mode: index % 2 === 0 ? 'debug' : 'release',
      ok: true,
      counts: {
        expected: 447,
        validRecords: 447,
        passed: 447,
        specUnclear: 4,
      },
    })),
  };
  const exprResult = {
    ok: true,
    checks: 1664,
    failures: [],
    expectedRowsPerConfig: 208,
    expectedRows: 1664,
    cases: 64,
    configs: {
      total: 8,
      passed: 8,
      failed: 0,
      details: Array.from({ length: 8 }, () => ({
        ok: true,
        checks: 208,
        failures: 0,
      })),
    },
  };
  const asModule = value =>
    `export async function run() { return ${JSON.stringify(value)}; }\n`;
  const fixture = makeFixture(t, {
    modules: {
      numeric: asModule(numericResult),
      strings: asModule(stringsResult),
      expr: asModule(exprResult),
    },
  });
  const outRoot = join(fixture.root, 'out');
  const result = await runFixture(fixture, [
    '--suite', 'numeric,strings,expr',
    '--corpus', 'corpus',
    '--out', outRoot,
    '--run-id', 'real-shapes',
  ]);
  assert.equal(result.code, 0);
  const metrics = JSON.parse(
    readFileSync(join(outRoot, 'real-shapes', 'metrics.json'), 'utf8'),
  );
  const numeric = metrics.bySuite.numeric;
  assert.equal(numeric.planned, 29032);
  assert.equal(numeric.generated, 29032);
  assert.equal(numeric.verified, 29032);
  assert.equal(numeric.errors, 0);
  assert.equal(numeric.inconclusive, 0);
  assert.equal(numeric.configurations.planned, 8);
  assert.equal(numeric.configurations.passed, 8);

  const strings = metrics.bySuite.strings;
  assert.equal(strings.planned, 3576);
  assert.equal(strings.generated, 3576);
  assert.equal(strings.verified, 3576);
  assert.equal(strings.errors, 0);
  assert.equal(strings.spec_unclear, 4);
  assert.equal(strings.specUnclear, 4);
  assert.equal(strings.spec_unclear_observations, 32);
  assert.equal(strings.inconclusive, null);
  assert.equal(strings.units.spec_unclear, 'cases');

  const expr = metrics.bySuite.expr;
  assert.equal(expr.planned, 1664);
  assert.equal(expr.generated, 1664);
  assert.equal(expr.verified, 1664);
  assert.equal(expr.compiled, null);
  assert.equal(expr.executed, null);
  assert.equal(expr.configurations.planned, 8);
  assert.equal(expr.configurations.passed, 8);
  assert.equal(metrics.totals.planned, 29032 + 3576 + 1664);
  assert.equal(metrics.totals.verified, 29032 + 3576 + 1664);
  assert.equal(metrics.totals.spec_unclear, 4);
  assert.equal(metrics.totals.specUnclear, 4);
  assert.equal(metrics.totals.compiled, null);
  assert.equal(metrics.totalsByUnit.configurations?.compiled ?? null, null);
});

test('typed/stdlib/coverage real metrics adapt verifiedRows/checksCompleted/new fields and keep controls separate', async t => {
  const asModule = value =>
    `export async function run() { return ${JSON.stringify(value)}; }\n`;
  const typed = {
    ok: true,
    checks: 352,
    failures: [],
    expectedRows: 352,
    expectedRowsPerConfig: 44,
    configs: {
      total: 8,
      passed: 8,
      failed: 0,
      details: Array.from({ length: 8 }, () => ({
        ok: true,
        checks: 44,
        failures: 0,
      })),
    },
    metrics: {
      generatedCases: 22,
      transformedCases: 22,
      totalExpectedRows: 352,
      generated: 352,
      verified: 999,
      verifiedRows: 352,
      failureCount: 0,
    },
  };
  const stdlib = {
    ok: true,
    checks: 320,
    failures: [],
    expectedRows: 320,
    expectedRowsPerConfig: 40,
    configs: { total: 8, passed: 8, failed: 0 },
    metrics: {
      expectedChecks: 320,
      generated: 320,
      verified: 999,
      checksCompleted: 320,
      failureCounts: {},
    },
  };
  const coverage = {
    ok: true,
    checks: 500,
    failures: [],
    warnings: ['untested_compiler_coverage'],
    requireCompilerCoverage: false,
    metrics: {
      generated: 40,
      compiled: 40,
      executed: 40,
      verified: 32,
      mismatched: 2,
      compile_failed: 0,
      inconclusive: 6,
      coverage: {
        compiler: {
          status: 'unknown',
          measured: false,
          required: false,
          source: 'historical',
        },
        languageFeatures: {
          status: 'measured',
          ok: true,
          covered: ['type:int'],
          missing: [],
        },
        verifiedBehavior: {
          status: 'measured',
          ok: true,
          checks: 40,
          passed: 1,
          failed: 0,
          verifiedRows: 32,
          totalConfigs: 1,
          measuredInCurrentRun: true,
        },
      },
      controls: {
        status: 'measured',
        total: 60,
        labeled: { positive: 48, negative: 12 },
        truePositive: 48,
        falsePositive: 0,
        trueNegative: 12,
        falseNegative: 0,
        unmeasured: 0,
        falsePositiveRate: 0,
        falseNegativeRate: 0,
        precision: 1,
        recall: 1,
      },
    },
  };
  const fixture = makeFixture(t, {
    modules: {
      typed: asModule(typed),
      stdlib: asModule(stdlib),
      coverage: asModule(coverage),
    },
  });
  const outRoot = join(fixture.root, 'out');
  const result = await runFixture(fixture, [
    '--suite', 'typed,stdlib,coverage',
    '--count', '100',
    '--seed', '1214',
    '--targets', 'js',
    '--modes', 'release',
    '--corpus', 'corpus',
    '--out', outRoot,
    '--run-id', 'real-new-metrics',
  ]);
  assert.equal(result.code, 0);
  const metrics = JSON.parse(
    readFileSync(join(outRoot, 'real-new-metrics', 'metrics.json'), 'utf8'),
  );
  const typedMetrics = metrics.bySuite.typed;
  assert.equal(typedMetrics.planned, 352);
  assert.equal(typedMetrics.generated, 352);
  assert.equal(typedMetrics.verified, 352);
  assert.equal(typedMetrics.errors, 0);
  assert.equal(typedMetrics.configurations.planned, 8);
  assert.equal(typedMetrics.configurations.passed, 8);

  const stdlibMetrics = metrics.bySuite.stdlib;
  assert.equal(stdlibMetrics.planned, 320);
  assert.equal(stdlibMetrics.generated, 320);
  assert.equal(stdlibMetrics.verified, 320);
  assert.equal(stdlibMetrics.errors, 0);

  const coverageMetrics = metrics.bySuite.coverage;
  assert.equal(coverageMetrics.planned, 40);
  assert.equal(coverageMetrics.generated, 40);
  assert.equal(coverageMetrics.compiled, 40);
  assert.equal(coverageMetrics.executed, 40);
  assert.equal(coverageMetrics.verified, 32);
  assert.equal(coverageMetrics.mismatched, 2);
  assert.equal(coverageMetrics.compile_failed, 0);
  assert.equal(coverageMetrics.inconclusive, 6);
  assert.equal(coverageMetrics.units.compiled, 'observation_rows');
  assert.equal(coverageMetrics.units.executed, 'observation_rows');
  assert.equal(coverageMetrics.units.compile_failed, 'configurations');
  assert.equal(coverageMetrics.configurations.planned, 1);
  assert.equal(coverageMetrics.external_coverage.status, 'unknown');
  assert.equal(coverageMetrics.external_coverage.measured, false);
  assert.equal(coverageMetrics.external_coverage.tracked, false);
  assert.equal(coverageMetrics.external_coverage.required, false);
  assert.equal(coverageMetrics.coverage.compiler.status, 'unknown');
  assert.equal(coverageMetrics.controls.total, 60);
  assert.equal(coverageMetrics.controls.truePositive, 48);
  assert.equal(coverageMetrics.controls.trueNegative, 12);
  assert.equal(coverageMetrics.controls.falsePositive, 0);
  assert.notEqual(coverageMetrics.verified, 500);
  assert.notEqual(coverageMetrics.verified, 32 + 60);

  const expr = {
    ok: true,
    checks: 999,
    failures: [],
    metrics: {
      generated: 160,
      compiled: 8,
      executed: 8,
      verified: 80,
      mismatched: 4,
      compile_failed: 0,
      inconclusive: 2,
    },
  };
  const mixedFixture = makeFixture(t, {
    modules: {
      expr: asModule(expr),
      coverage: asModule(coverage),
    },
  });
  const mixedOut = join(mixedFixture.root, 'out');
  const mixed = await runFixture(mixedFixture, [
    '--suite', 'expr,coverage',
    '--corpus', 'corpus',
    '--out', mixedOut,
    '--run-id', 'mixed-units',
  ]);
  assert.equal(mixed.code, 0);
  const mixedMetrics = JSON.parse(
    readFileSync(join(mixedOut, 'mixed-units', 'metrics.json'), 'utf8'),
  );
  assert.equal(mixedMetrics.totals.verified, 112);
  assert.equal(mixedMetrics.totals.compiled, null);
  assert.deepEqual(mixedMetrics.mixedUnitsByField.compiled, {
    observation_rows: ['coverage'],
    configurations: ['expr'],
  });
  assert.equal(mixedMetrics.totalsByUnit.observation_rows.compiled, 40);
  assert.equal(mixedMetrics.totalsByUnit.configurations.compiled, 8);
});

test('coverage/typed/stdlib negative metrics do not inflate verified and strict standalone coverage stays strict', async t => {
  const asModule = value =>
    `export async function run(options) { return ${JSON.stringify(value)}; }\n`;
  const typed = {
    ok: false,
    checks: 0,
    failures: [{ kind: 'execution' }],
    expectedRows: 80,
    configs: { total: 1, passed: 0, failed: 1, details: [] },
    metrics: { totalExpectedRows: 80, verifiedRows: 0, failureCount: 1 },
  };
  const stdlib = {
    ok: false,
    checks: 0,
    failures: [{ kind: 'execution_error' }],
    expectedRows: 40,
    configs: { total: 1, passed: 0, failed: 1, details: [] },
    metrics: { expectedChecks: 40, checksCompleted: 0 },
  };
  const coverage = {
    ok: false,
    checks: 500,
    failures: [{ kind: 'control_false_positive' }],
    requireCompilerCoverage: true,
    metrics: {
      generated: 40,
      compiled: 40,
      executed: 40,
      verified: 32,
      mismatched: 2,
      compile_failed: 0,
      inconclusive: 6,
      coverage: {
        compiler: {
          status: 'unknown',
          measured: false,
          required: true,
          source: 'historical',
        },
        languageFeatures: { status: 'measured', ok: true },
        verifiedBehavior: {
          status: 'measured',
          ok: false,
          checks: 40,
          passed: 0,
          failed: 1,
          verifiedRows: 32,
          totalConfigs: 1,
        },
      },
      controls: {
        status: 'measured',
        total: 60,
        labeled: { positive: 48, negative: 12 },
        truePositive: 47,
        falsePositive: 1,
        trueNegative: 11,
        falseNegative: 0,
        unmeasured: 0,
        falsePositiveRate: 1 / 12,
        falseNegativeRate: 0,
      },
    },
  };
  const fixture = makeFixture(t, {
    modules: {
      typed: asModule(typed),
      stdlib: asModule(stdlib),
      coverage: asModule(coverage),
    },
  });
  const outRoot = join(fixture.root, 'out');
  const result = await runFixture(fixture, [
    '--suite', 'typed,stdlib,coverage',
    '--out', outRoot,
    '--run-id', 'negative-new-metrics',
  ]);
  assert.equal(result.code, 1);
  const metrics = JSON.parse(
    readFileSync(join(outRoot, 'negative-new-metrics', 'metrics.json'), 'utf8'),
  );
  assert.equal(metrics.bySuite.typed.verified, 0);
  assert.equal(metrics.bySuite.stdlib.verified, 0);
  assert.equal(metrics.bySuite.coverage.verified, 32);
  assert.equal(metrics.bySuite.coverage.controls.falsePositive, 1);
  assert.equal(metrics.bySuite.coverage.controls.total, 60);
  assert.equal(metrics.bySuite.coverage.external_coverage.status, 'unknown');
  assert.equal(metrics.bySuite.coverage.external_coverage.tracked, false);
  assert.equal(metrics.bySuite.coverage.external_coverage.required, true);

  const inflated = makeFixture(t, {
    modules: {
      typed: asModule({
        ok: true,
        checks: 40,
        failures: [],
        expectedRows: 40,
        configs: { total: 1, passed: 1, failed: 0, details: [] },
        metrics: { totalExpectedRows: 40, verifiedRows: 999, failureCount: 0 },
      }),
      stdlib: asModule({
        ok: true,
        checks: 40,
        failures: [],
        expectedRows: 40,
        configs: { total: 1, passed: 1, failed: 0, details: [] },
        metrics: { expectedChecks: 40, checksCompleted: 999 },
      }),
    },
  });
  const inflatedOut = join(inflated.root, 'out');
  const inflatedRun = await runFixture(inflated, [
    '--suite', 'typed,stdlib',
    '--out', inflatedOut,
    '--run-id', 'inflated',
  ]);
  assert.equal(inflatedRun.code, 0);
  const inflatedMetrics = JSON.parse(
    readFileSync(join(inflatedOut, 'inflated', 'metrics.json'), 'utf8'),
  );
  assert.equal(inflatedMetrics.bySuite.typed.verified, null);
  assert.equal(inflatedMetrics.bySuite.stdlib.verified, null);
});

test('real-shape negative controls never inflate verified and keep configuration units separate', async t => {
  const legacyFixture = makeFixture(t, {
    legacy: validLegacyScript({
      runs: Array.from({ length: 8 }, (_, index) => ({ index })),
    }),
  });
  const legacyOut = join(legacyFixture.root, 'out');
  await runFixture(legacyFixture, [
    '--suite', 'legacy',
    '--out', legacyOut,
    '--run-id', 'neg-legacy',
  ]);
  const legacyMetrics = JSON.parse(
    readFileSync(join(legacyOut, 'neg-legacy', 'metrics.json'), 'utf8'),
  ).bySuite.legacy;
  assert.equal(legacyMetrics.planned, 40);
  assert.equal(legacyMetrics.verified, null);

  const asModule = value =>
    `export async function run() { return ${JSON.stringify(value)}; }\n`;
  const numeric = {
    ok: false,
    checks: 20,
    checksPerConfig: 10,
    passedChecks: 999,
    configs: { total: 2, passed: 1, failed: 1 },
    failures: [{ id: 'run:js/debug', category: 'run_error' }],
    numericFailures: [],
    ambiguities: [],
    runs: [
      {
        target: 'wasm',
        mode: 'debug',
        result: {
          ok: true,
          counts: { expected: 10, passed: 6, failures: 0, ambiguities: 0 },
        },
      },
      { target: 'js', mode: 'debug', error: 'compile failed' },
    ],
  };
  const strings = {
    ok: false,
    checks: 6,
    checksPassed: 6,
    expectedRecordsPerRun: 3,
    configs: { total: 2, passed: 1, failed: 1 },
    failures: [{ kind: 'run_error' }],
    specUnclear: [{ id: 'lit.1' }, { id: 'lit.2' }],
    counts: { specUnclear: 2 },
    runs: [
      {
        target: 'wasm',
        mode: 'debug',
        ok: true,
        counts: { expected: 3, passed: 3, specUnclear: 1 },
      },
      { target: 'js', mode: 'debug', error: 'compile failed' },
    ],
  };
  const exprBad = {
    ok: true,
    checks: 999,
    failures: [],
    metrics: {
      generated: 160,
      compiled: 0,
      executed: 0,
      verified: 80,
      mismatched: 0,
      compile_failed: 8,
      inconclusive: 0,
    },
  };
  const exprUnits = {
    ok: true,
    checks: 999,
    failures: [],
    metrics: {
      generated: 160,
      compiled: 8,
      executed: 8,
      verified: 80,
      mismatched: 4,
      compile_failed: 0,
      inconclusive: 2,
    },
  };
  const fixture = makeFixture(t, {
    legacy: false,
    modules: {
      numeric: asModule(numeric),
      strings: asModule(strings),
      expr: asModule(exprBad),
    },
  });
  const outRoot = join(fixture.root, 'out');
  const result = await runFixture(fixture, [
    '--suite', 'numeric,strings,expr',
    '--corpus', 'corpus',
    '--out', outRoot,
    '--run-id', 'neg-shapes',
  ]);
  assert.equal(result.code, 1);
  const metrics = JSON.parse(
    readFileSync(join(outRoot, 'neg-shapes', 'metrics.json'), 'utf8'),
  );
  assert.equal(metrics.bySuite.numeric.planned, 20);
  assert.equal(metrics.bySuite.numeric.verified, 6);
  assert.equal(metrics.bySuite.numeric.configurations.planned, 2);
  assert.equal(metrics.bySuite.numeric.configurations.failed, 1);
  assert.equal(metrics.bySuite.strings.planned, 6);
  assert.equal(metrics.bySuite.strings.verified, 3);
  assert.equal(metrics.bySuite.strings.spec_unclear, 2);
  assert.equal(metrics.bySuite.strings.spec_unclear_observations, 1);
  assert.equal(metrics.bySuite.expr.generated, 160);
  assert.equal(metrics.bySuite.expr.verified, 0);
  assert.equal(metrics.bySuite.expr.compiled, 0);
  assert.equal(metrics.bySuite.expr.executed, 0);
  assert.equal(metrics.bySuite.expr.compile_failed, 8);

  const unitsFixture = makeFixture(t, {
    legacy: false,
    modules: { expr: asModule(exprUnits) },
  });
  const unitsOut = join(unitsFixture.root, 'out');
  const unitsRun = await runFixture(unitsFixture, [
    '--suite', 'expr',
    '--out', unitsOut,
    '--run-id',
    'units-run',
  ]);
  assert.equal(unitsRun.code, 0);
  const unitsMetrics = JSON.parse(
    readFileSync(join(unitsOut, 'units-run', 'metrics.json'), 'utf8'),
  );
  const exprMetrics = unitsMetrics.bySuite.expr;
  assert.equal(exprMetrics.planned, 160);
  assert.equal(exprMetrics.generated, 160);
  assert.equal(exprMetrics.compiled, 8);
  assert.equal(exprMetrics.executed, 8);
  assert.equal(exprMetrics.verified, 80);
  assert.equal(unitsMetrics.totals.verified, 80);
  assert.equal(unitsMetrics.totals.compiled, 8);
  assert.equal(unitsMetrics.totalsByUnit.observation_rows.verified, 80);
  assert.equal(unitsMetrics.totalsByUnit.configurations.compiled, 8);
});

test('triage runs after report persistence, keeps a shared store, and records failures', async t => {
  const triageSource = [
    "import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    "const logPath = fileURLToPath(new URL('../../../triage-calls.jsonl', import.meta.url));",
    'export async function triageReport({ reportPath, storeDir }) {',
    '  const reportExists = existsSync(reportPath);',
    "  const report = JSON.parse(readFileSync(reportPath, 'utf8'));",
    "  appendFileSync(logPath, JSON.stringify({ reportPath, storeDir, reportExists, runId: report.runId }) + '\\n');",
    '  mkdirSync(storeDir, { recursive: true });',
    "  const statePath = join(storeDir, 'state.json');",
    '  let state = { count: 0 };',
    "  try { state = JSON.parse(readFileSync(statePath, 'utf8')); } catch {}",
    '  state = { count: (state.count || 0) + 1, lastRunId: report.runId };',
    "  writeFileSync(statePath, JSON.stringify(state));",
    '  return { ok: true, count: state.count, runId: report.runId };',
    '}',
    '',
  ].join('\n');
  const fixture = makeFixture(t, { triage: triageSource });
  const outRoot = join(fixture.root, 'out');
  const storeDir = join(fixture.root, 'out', 'semantic_probes_triage');
  const first = await runFixture(fixture, [
    '--suite', 'numeric',
    '--seed', '3',
    '--out', outRoot,
    '--run-id', 'triage-a',
  ]);
  assert.equal(first.code, 0);
  assert.equal(first.report.triage.status, 'ok');
  assert.equal(first.report.triage.storeDir, storeDir);
  assert.equal(first.report.triage.result.count, 1);
  assert.ok(existsSync(join(outRoot, 'triage-a', 'triage.json')));
  assert.equal(
    JSON.parse(
      readFileSync(join(outRoot, 'triage-a', 'triage.json'), 'utf8'),
    ).result.count,
    1,
  );

  const second = await runFixture(fixture, [
    '--suite', 'strings',
    '--seed', '4',
    '--out', outRoot,
    '--run-id', 'triage-b',
  ]);
  assert.equal(second.code, 0);
  assert.equal(second.report.triage.result.count, 2);
  assert.equal(
    JSON.parse(readFileSync(join(storeDir, 'state.json'), 'utf8')).count,
    2,
  );
  const calls = readFileSync(join(fixture.root, 'triage-calls.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.runId), ['triage-a', 'triage-b']);
  for (const call of calls) {
    assert.equal(call.reportExists, true);
    assert.equal(call.storeDir, storeDir);
    assert.equal(call.reportPath, join(outRoot, call.runId, 'report.json'));
  }

  const customStore = join(fixture.root, 'custom-triage-store');
  const cliStore = await runFixture(fixture, [
    '--suite', 'numeric',
    '--seed', '5',
    '--out', outRoot,
    '--run-id', 'triage-cli-store',
    '--triage-store', 'custom-triage-store',
  ]);
  assert.equal(cliStore.code, 0);
  assert.equal(cliStore.report.triage.storeDir, customStore);
  assert.equal(cliStore.report.triage.result.count, 1);
  assert.equal(cliStore.report.options.triageStoreSource, 'cli');
  assert.equal(cliStore.report.options.triageStoreIsDefault, false);
  assert.match(
    readFileSync(join(outRoot, 'triage-cli-store', 'rerun.sh'), 'utf8'),
    /--triage-store '\//,
  );

  const envStore = join(fixture.root, 'env-triage-store');
  const env = { ...process.env, MBTFUZZ_TRIAGE_STORE: 'env-triage-store' };
  delete env.SEMANTIC_TRIAGE_STORE;
  delete env.TRIAGE_STORE;
  const envRun = await runFixture(
    fixture,
    [
      '--suite', 'numeric',
      '--seed', '6',
      '--out', outRoot,
      '--run-id', 'triage-env-store',
    ],
    { env },
  );
  assert.equal(envRun.code, 0);
  assert.equal(envRun.report.triage.storeDir, envStore);
  assert.equal(envRun.report.triage.result.count, 1);
  assert.equal(envRun.report.options.triageStoreSource, 'env');
  const envConfig = JSON.parse(
    readFileSync(join(outRoot, 'triage-env-store', 'config.json'), 'utf8'),
  );
  assert.equal(envConfig.triage.storeDir, envStore);
  assert.equal(envConfig.triage.source, 'env');

  const missingFixture = makeFixture(t);
  const missing = await runFixture(missingFixture, [
    '--suite', 'numeric',
    '--out', join(missingFixture.root, 'out'),
    '--run-id', 'triage-missing',
  ]);
  assert.equal(missing.code, 0);
  assert.equal(missing.report.triage.status, 'skipped');
  assert.equal(missing.report.triage.reason, 'module_missing');
  assert.equal(
    existsSync(join(missingFixture.root, 'out', 'semantic_probes_triage')),
    false,
  );

  const badFixture = makeFixture(t, {
    triage: "export async function triageReport() { throw new Error('triage exploded'); }\n",
  });
  const badOut = join(badFixture.root, 'out');
  const bad = await runFixture(badFixture, [
    '--suite', 'numeric',
    '--out', badOut,
    '--run-id', 'triage-bad',
  ]);
  assert.equal(bad.code, 1);
  assert.equal(bad.report.ok, false);
  assert.equal(bad.report.triage.status, 'error');
  assert.match(bad.report.triage.error, /triage exploded/);
  assert.ok(
    bad.report.failures.some(
      item => item.suite === 'triage' && item.kind === 'triage_error',
    ),
  );
  assert.ok(existsSync(join(badOut, 'triage-bad', 'triage.json')));
});

test('run.sh exposes semantic workers/matrix and optional triage dependency build', () => {
  const source = readFileSync(RUN_SH, 'utf8');
  assert.match(source, /scripts\/semantic_workers\/index\.mjs/);
  assert.match(source, /scripts\/semantic_matrix\/index\.mjs/);
  assert.match(source, /build cmd\/triage --target native --debug/);
  assert.match(source, /build cmd\/minimize --target native --debug/);
  assert.match(source, /FUZZ_ARGS\+=\(--triage\)/);

  const syntax = spawnSync('bash', ['-n', RUN_SH], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(syntax.status, 0, syntax.stderr);

  const help = spawnSync('bash', [RUN_SH, '--help'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /semantic-workers/);
  assert.match(help.stdout, /semantic-matrix/);
  assert.match(help.stdout, /--triage/);

  const tmp = mkdtempSync(join(tmpdir(), 'semantic-campaign-runsh-'));
  try {
    const dry = spawnSync(
      'bash',
      [RUN_SH, 'hybrid', '2', '10', 'mbt', '--triage'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          OUT: tmp,
          RUN_ID: 'triage-dry',
          SUPERVISOR_DRYRUN: '1',
        },
      },
    );
    assert.equal(dry.status, 0, dry.stderr);
    assert.ok(existsSync(join(tmp, 'triage-dry', 'supervisor.limits')));

    const missingValue = spawnSync('bash', [RUN_SH, '--triage-only'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(missingValue.status, 2);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
