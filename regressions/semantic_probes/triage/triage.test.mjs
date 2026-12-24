import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  KNOWN_TABLE,
  triageReport,
  main,
} from './index.mjs';
import {
  classifyMain,
  classifyControl,
  KNOWN_DIFFERENCES,
} from './1416/check.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mbt-triage-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJson(path, value) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

function runCliAsync(script, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolvePromise({ code, stdout, stderr }));
  });
}

function makeSemanticReport(root, { includeTopDecoy = true } = {}) {
  const reportDir = join(root, 'campaign');
  const round0 = join(reportDir, 'suites/expr/round-000.json');
  const round1 = join(reportDir, 'suites/expr/round-001.json');
  writeJson(round0, {
    suite: 'expr',
    round: 0,
    seed: 1,
    startedAt: '2026-01-01T00:00:00.000Z',
    failures: [
      {
        kind: 'toolchain_ice',
        config: { target: 'js', mode: 'release' },
        message: 'moon exited 1',
        stderr: 'Error: failed to link ... moonc link-core ...\nOops, the compiler has encountered an unexpected situation.\nError: Not_found\n',
        stdout: '',
        evidence: { id: 'x_abc123', sourceFile: '/tmp/x/repro.mbt' },
      },
      {
        kind: 'value_mismatch',
        config: { target: 'js', mode: 'debug' },
        type: 'int',
        rowKind: 'R',
        inputIndex: 1,
        delta: '-1',
        expected: '2',
        observed: '1',
        caseId: '7',
      },
    ],
  });
  writeJson(round1, {
    suite: 'expr',
    round: 1,
    seed: 2,
    startedAt: '2026-01-02T00:00:00.000Z',
    failures: [
      {
        kind: 'historical_error',
        historical: true,
        corpusEntryId: 'x_abc123',
        status: 'error',
        config: { target: 'js', mode: 'release' },
        message: 'moon exited 1',
        classification: 'toolchain_ice',
        toolchainIssue: true,
        stderr: 'Error: failed to link local/expr_probe (js): ... moonc link-core ...\nOops, the compiler has encountered an unexpected situation.\nError: Not_found\n',
        stdout: '',
        entryDir: '/tmp/x/corpus/x_abc123',
      },
    ],
  });
  const reportPath = join(reportDir, 'report.json');
  writeJson(reportPath, {
    schemaVersion: 1,
    ok: false,
    runDir: reportDir,
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-02T00:00:10.000Z',
    failures: includeTopDecoy
      ? [{
        kind: 'toolchain_ice',
        message: 'TOP_LEVEL_DECOY_should_not_be_counted',
        config: { target: 'wasm', mode: 'debug' },
        stderr: 'Oops, the compiler has encountered an unexpected situation.\nError: Decoy\n',
      }]
      : [],
    suites: [{
      suite: 'expr',
      ok: false,
      checks: 2,
      failures: [],
      roundRuns: [
        { round: 0, seed: 1, reportFile: 'suites/expr/round-000.json' },
        { round: 1, seed: 2, reportFile: 'suites/expr/round-001.json' },
      ],
    }],
  });
  return { reportPath, reportDir };
}

test('semantic report: 读取 round 文件，按签名聚类并识别 #1416 已知 ICE', async t => {
  const root = tempDir(t);
  const storeDir = join(root, 'store');
  const { reportPath } = makeSemanticReport(root);
  const result = await triageReport({ reportPath, storeDir });
  assert.equal(result.ok, true);
  assert.equal(result.input.rawEvents, 3);
  assert.equal(result.input.processedEvents, 3);
  assert.equal(result.clusters.length, 2);
  assert.equal(result.clusters.some(c => c.signature.includes('TOP_LEVEL_DECOY')), false);

  const ice = result.clusters.find(c => c.status === 'known');
  assert.ok(ice);
  assert.equal(ice.knownId, '#1416');
  assert.deepEqual(ice.upstreamIssueIds, [1416]);
  assert.equal(ice.target, 'js');
  assert.equal(ice.mode, 'release');
  assert.equal(ice.stage, 'build');
  assert.equal(ice.occurrences, 2);
  assert.equal(ice.inputs.length, 1, '实时失败与历史回放的同内容输入应去重');
  assert.equal(ice.firstSeen, '2026-01-01T00:00:00.000Z');
  assert.equal(ice.lastSeen, '2026-01-02T00:00:00.000Z');

  const unknown = result.clusters.find(c => c.status !== 'known');
  assert.equal(unknown.status, 'inconclusive');
  assert.equal(unknown.reason, 'unreviewed');
  assert.equal(result.findings.length, 0, '无复核证据不得自动进入新清单');
  assert.equal(result.counts.known, 1);
  assert.equal(result.counts.new, 0);
  assert.equal(result.counts.unreviewed, 1);

  const persisted = JSON.parse(readFileSync(join(storeDir, 'store.json'), 'utf8'));
  assert.equal(persisted.clusters.length, 2);
  const findingsDoc = JSON.parse(readFileSync(join(storeDir, 'findings.json'), 'utf8'));
  assert.deepEqual(findingsDoc.findings, []);
  assert.ok(KNOWN_TABLE.some(entry => entry.id === '#1416' && entry.upstreamIssue === 1416));
});

test('store: 同一报告重复运行幂等，相同输入跨轮只累加出现次数', async t => {
  const root = tempDir(t);
  const storeDir = join(root, 'store');
  const { reportPath, reportDir } = makeSemanticReport(root);
  const first = await triageReport({ reportPath, storeDir });
  const second = await triageReport({ reportPath, storeDir });
  assert.equal(second.input.processedEvents, 0);
  assert.equal(second.input.duplicateEvents, 3);
  assert.equal(second.counts.events, first.counts.events);
  assert.equal(second.counts.clusters, 2);
  assert.equal(second.clusters.find(c => c.knownId === '#1416').occurrences, 2);

  // 再追加一个 round 文件，模拟后续 campaign 再次观察到同一输入/签名。
  const round2 = join(reportDir, 'suites/expr/round-002.json');
  writeJson(round2, {
    suite: 'expr',
    round: 2,
    seed: 3,
    startedAt: '2026-01-03T00:00:00.000Z',
    failures: [{
      kind: 'historical_error',
      historical: true,
      corpusEntryId: 'x_abc123',
      config: { target: 'js', mode: 'release' },
      message: 'moon exited 1',
      classification: 'toolchain_ice',
      toolchainIssue: true,
      stderr: 'Oops, the compiler has encountered an unexpected situation.\nmoonc link-core\nError: Not_found\n',
    }],
  });
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  report.suites[0].roundRuns.push({
    round: 2,
    seed: 3,
    reportFile: 'suites/expr/round-002.json',
  });
  writeJson(reportPath, report);
  const third = await triageReport({ reportPath, storeDir });
  const ice = third.clusters.find(c => c.knownId === '#1416');
  assert.equal(ice.occurrences, 3);
  assert.equal(ice.inputs.length, 1);
  assert.equal(ice.lastSeen, '2026-01-03T00:00:00.000Z');
  assert.equal(third.counts.clusters, 2);
});

test('旧版 cmd/fuzz triage JSONL：仅 confirmed 且未知的问题进入 findings', async t => {
  const root = tempDir(t);
  const storeDir = join(root, 'store');
  const mkCase = (name, meta = null, source = null) => {
    const dir = join(root, 'findings', 'build', 'ICE', name);
    mkdirSync(dir, { recursive: true });
    if (meta) writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta));
    if (source) writeFileSync(join(dir, 'in.mbt'), source);
    return dir;
  };
  const confirmedDir = mkCase('sig_new', null, 'fn main { println(1) }\n');
  const knownF2Dir = mkCase(
    'sig_char',
    { signature: 'crash|ICE|Invalid_argument("Char.chr")', kind: 'ICE', stage: 'build' },
    'fn main { println(2) }\n',
  );
  const known1416Dir = mkCase('sig_1416', { signature: 'crash|ICE|link-core Not_found', kind: 'ICE', stage: 'build' }, 'fn main { println(3) }\n');
  const flakyDir = mkCase('sig_flaky', null, 'fn main { println(4) }\n');
  const inconclusiveDir = mkCase('sig_inc', null, 'fn main { println(5) }\n');
  const unreviewedDir = mkCase('sig_candidate', null, 'fn main { println(6) }\n');
  const jsonlPath = join(root, 'triage.jsonl');
  const lines = [
    { dir: confirmedDir, status: 'confirmed', known: '' },
    { dir: knownF2Dir, status: 'confirmed', known: '' },
    { dir: known1416Dir, status: 'confirmed', known: '#1416' },
    { dir: flakyDir, status: 'flaky', known: '' },
    { dir: inconclusiveDir, status: 'timeout-only', known: '' },
    { dir: unreviewedDir, status: 'candidate', known: '' },
  ];
  writeFileSync(jsonlPath, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
  const result = await triageReport({ reportPath: jsonlPath, storeDir });
  assert.equal(result.input.kind, 'cmd_fuzz_triage');
  assert.equal(result.input.rawEvents, 6);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].status, 'new');
  assert.equal(result.findings[0].inputs.length, 1);
  assert.equal(result.counts.new, 1);
  assert.equal(result.counts.known, 2);
  assert.equal(result.counts.flaky, 1);
  assert.equal(result.counts.inconclusive, 2);
  const f2 = result.clusters.find(c => c.knownId === 'F2');
  assert.ok(f2);
  assert.equal(f2.status, 'known');
  const issue1416 = result.clusters.find(c => c.knownId === '#1416');
  assert.ok(issue1416);
  assert.deepEqual(issue1416.upstreamIssueIds, [1416]);
  const flaky = result.clusters.find(c => c.status === 'flaky');
  assert.ok(flaky);
  const unreviewed = result.clusters.find(c => c.reason === 'unreviewed');
  assert.ok(unreviewed);
  assert.equal(unreviewed.status, 'inconclusive');
  const storedFindings = JSON.parse(readFileSync(join(storeDir, 'findings.json'), 'utf8')).findings;
  assert.equal(storedFindings.length, 1);
});

test('#1416 匹配收紧：无关 Not_found 保守不归已知也不自动转新', async t => {
  const root = tempDir(t);
  const storeDir = join(root, 'store');
  const reportDir = join(root, 'report');
  writeJson(join(reportDir, 'suites/expr/round-000.json'), {
    suite: 'expr',
    round: 0,
    seed: 1,
    startedAt: '2026-02-01T00:00:00.000Z',
    failures: [
      {
        kind: 'execution',
        config: { target: 'js', mode: 'release' },
        message: 'unrelated failure',
        stderr: 'Error: Not_found\n',
      },
      {
        kind: 'execution',
        config: { target: 'js', mode: 'release' },
        message: 'link error without compiler ICE banner',
        stderr: 'moonc link-core ... Error: Not_found\n',
      },
      {
        kind: 'execution',
        config: { target: 'js', mode: 'release' },
        message: 'ICE but unrelated diagnostic',
        stderr: 'Oops, the compiler has encountered an unexpected situation.\nThis is a bug in the compiler.\nError: Something_else\n',
      },
    ],
  });
  const reportPath = join(reportDir, 'report.json');
  writeJson(reportPath, {
    suites: [{ suite: 'expr', roundRuns: [{ round: 0, reportFile: 'suites/expr/round-000.json' }] }],
    failures: [],
  });
  const result = await triageReport({ reportPath, storeDir });
  assert.equal(result.counts.known, 0);
  assert.equal(result.findings.length, 0);
  assert.equal(result.clusters.length, 3);
  for (const cluster of result.clusters) {
    assert.notEqual(cluster.status, 'known');
    assert.notEqual(cluster.knownId, '#1416');
    assert.equal(cluster.status, 'inconclusive');
    assert.equal(cluster.reason, 'unreviewed');
  }
});

test('verification 证据有效读取，但无明确复核不转新', async t => {
  const root = tempDir(t);
  const storeDir = join(root, 'store');
  const jsonl = join(root, 'triage.jsonl');
  const lines = [
    {
      dir: join(root, 'case-reviewed-new'),
      status: 'confirmed',
      known: '',
      signature: 'crash|ICE|Reviewed.New',
      stage: 'build',
      kind: 'ICE',
      config: { target: 'js', mode: 'debug' },
      verification: { status: 'stable', runs: 3, matched: 3 },
    },
    {
      dir: join(root, 'case-stable-unreviewed'),
      signature: 'crash|ICE|Stable.NoReview',
      stage: 'build',
      kind: 'ICE',
      config: { target: 'wasm-gc', mode: 'debug' },
      verification: { status: 'stable', runs: 3, matched: 3 },
    },
    {
      dir: join(root, 'case-flaky'),
      signature: 'crash|ICE|Verified.Flaky',
      stage: 'build',
      kind: 'ICE',
      config: { target: 'wasm-gc', mode: 'release' },
      verification: { status: 'flaky', runs: 3, matched: 1 },
    },
    {
      dir: join(root, 'case-mismatch'),
      status: 'confirmed',
      known: '',
      signature: 'crash|ICE|Confirmed.ButMismatch',
      stage: 'build',
      kind: 'ICE',
      config: { target: 'native', mode: 'debug' },
      verification: { status: 'stable', runs: 3, matched: 2 },
    },
    {
      dir: join(root, 'case-too-few-runs'),
      status: 'confirmed',
      known: '',
      signature: 'crash|ICE|Confirmed.TwoRuns',
      stage: 'build',
      kind: 'ICE',
      config: { target: 'native', mode: 'release' },
      verification: { status: 'stable', runs: 2, matched: 2 },
    },
  ];
  writeFileSync(jsonl, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
  const result = await triageReport({ reportPath: jsonl, storeDir });
  assert.equal(result.counts.new, 1);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].signature, 'v1|build|js|debug|ICE|crash|ICE|Reviewed.New');
  assert.deepEqual(result.findings[0].verification, {
    status: 'stable',
    runs: 3,
    matched: 3,
    stable: true,
    reproduced: true,
  });

  const byCode = suffix => result.clusters.find(c => c.signature.endsWith(`|${suffix}`));
  const stableNoReview = byCode('crash|ICE|Stable.NoReview');
  assert.equal(stableNoReview.status, 'inconclusive');
  assert.equal(stableNoReview.reason, 'unreviewed');
  assert.equal(stableNoReview.verification.status, 'stable');
  assert.equal(stableNoReview.verification.runs, 3);
  assert.equal(stableNoReview.verification.matched, 3);

  const flaky = byCode('crash|ICE|Verified.Flaky');
  assert.equal(flaky.status, 'flaky');
  assert.equal(flaky.reason, 'verification-flaky');

  const mismatch = byCode('crash|ICE|Confirmed.ButMismatch');
  assert.equal(mismatch.status, 'flaky');
  assert.equal(mismatch.reason, 'verification-flaky');
  assert.equal(mismatch.verification.matched, 2);

  const tooFewRuns = byCode('crash|ICE|Confirmed.TwoRuns');
  assert.equal(tooFewRuns.status, 'inconclusive');
  assert.notEqual(tooFewRuns.status, 'new');
});

test('expr 新代码的 verification 可从 failure、round.result.minimized 和 case.json 读取', async t => {
  const root = tempDir(t);
  const storeDir = join(root, 'store');
  const caseDir = join(root, 'corpus/x_case');
  mkdirSync(caseDir, { recursive: true });
  writeJson(join(caseDir, 'case.json'), {
    id: 'x_case',
    minimization: {
      verification: { status: 'stable', runs: 3, matched: 3 },
    },
  });
  const reportDir = join(root, 'report');
  writeJson(join(reportDir, 'suites/expr/round-000.json'), {
    suite: 'expr',
    round: 0,
    seed: 9,
    startedAt: '2026-03-01T00:00:00.000Z',
    failures: [
      {
        kind: 'value_mismatch',
        config: { target: 'js', mode: 'debug' },
        type: 'int',
        rowKind: 'R',
        inputIndex: 0,
        delta: '1',
        caseId: '1',
        corpusEntryId: 'e_verify_round',
        verificationStatus: 'stable',
      },
      {
        kind: 'historical_failure',
        historical: true,
        corpusEntryId: 'x_case',
        config: { target: 'wasm-gc', mode: 'release' },
        failure: { kind: 'value_mismatch', type: 'int', rowKind: 'R', inputIndex: 0, delta: '2' },
        entryDir: caseDir,
      },
      {
        kind: 'value_mismatch',
        config: { target: 'native', mode: 'debug' },
        type: 'bool',
        rowKind: 'R',
        inputIndex: 0,
        caseId: '3',
        corpusEntryId: 'e_verified_reviewed',
        review: { status: 'confirmed' },
        verification: { status: 'stable', runs: 3, matched: 3 },
      },
    ],
    result: {
      minimized: [{
        id: 'e_verify_round',
        caseId: '1',
        verification: { status: 'stable', runs: 3, matched: 3 },
      }],
    },
  });
  const reportPath = join(reportDir, 'report.json');
  writeJson(reportPath, {
    suites: [{ suite: 'expr', roundRuns: [{ round: 0, reportFile: 'suites/expr/round-000.json' }] }],
    failures: [],
  });
  const result = await triageReport({ reportPath, storeDir });
  const roundCluster = result.clusters.find(c => c.signature.includes('value_mismatch:type=int:row=R:input=0:delta=1'));
  assert.ok(roundCluster);
  assert.equal(roundCluster.status, 'inconclusive');
  assert.equal(roundCluster.reason, 'unreviewed');
  assert.equal(roundCluster.verification.status, 'stable');
  assert.equal(roundCluster.verification.runs, 3);
  assert.equal(roundCluster.verification.matched, 3);

  const historicalCluster = result.clusters.find(c => c.signature.includes('value_mismatch:type=int:row=R:input=0:delta=2'));
  assert.ok(historicalCluster);
  assert.equal(historicalCluster.status, 'inconclusive');
  assert.equal(historicalCluster.verification.status, 'stable');
  assert.equal(historicalCluster.verification.runs, 3);
  assert.equal(historicalCluster.verification.matched, 3);

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].signature.includes('value_mismatch:type=bool'), true);
  assert.equal(result.findings[0].status, 'new');
});

test('兼容新旧 expr：stage=link 与旧版缺 stage 合并为单一 #1416，保留阶段与复核摘要', async t => {
  const root = tempDir(t);
  const storeDir = join(root, 'store');
  const iceStderr = 'Error: failed to link local/expr_probe (js): moonc link-core ...\n' +
    'Oops, the compiler has encountered an unexpected situation.\n' +
    'This is a bug in the compiler.\nError: Not_found\n';

  const oldDir = join(root, 'old-report');
  writeJson(join(oldDir, 'suites/expr/round-000.json'), {
    suite: 'expr',
    round: 0,
    seed: 1,
    startedAt: '2026-12-18T08:08:23.955Z',
    failures: [{
      kind: 'toolchain_ice',
      config: { target: 'js', mode: 'release' },
      message: 'moon exited 1',
      stderr: iceStderr,
      stdout: '',
      evidence: { id: 'x_same_hash', sourceFile: '/tmp/old/repro.mbt' },
    }],
  });
  const oldReport = join(oldDir, 'report.json');
  writeJson(oldReport, {
    suites: [{ suite: 'expr', roundRuns: [{ round: 0, reportFile: 'suites/expr/round-000.json' }] }],
    failures: [],
  });

  const newDir = join(root, 'new-report');
  writeJson(join(newDir, 'suites/expr/round-000.json'), {
    suite: 'expr',
    round: 0,
    seed: 2,
    startedAt: '2026-12-22T10:14:21.923Z',
    failures: [
      {
        kind: 'toolchain_ice',
        config: { target: 'js', mode: 'release' },
        message: 'moon exited 1',
        stderr: iceStderr,
        stdout: '',
        configLabel: 'js/release',
        classification: 'toolchain_ice',
        stage: 'link',
        errorType: 'toolchain_ice',
        toolchainIssue: true,
        evidence: { id: 'x_same_hash', sourceFile: '/tmp/new/repro.mbt' },
        reproduction: { runs: 3, matched: 3, status: 'stable', label: '3/3', stable: true },
        autoReduction: {
          attempted: true,
          ok: true,
          fallback: false,
          reproduction: { runs: 3, matched: 3, status: 'stable', label: '3/3', stable: true },
          crossVerification: {
            ok: true,
            skipped: false,
            configs: [
              { config: { target: 'wasm', mode: 'debug' }, ok: true, status: 'verified' },
              { config: { target: 'js', mode: 'debug' }, ok: true, status: 'verified' },
            ],
          },
        },
      },
      {
        // 普通同名错误：即使 stage=link + 复验稳定，也不能匹配 #1416 或自动转新。
        kind: 'execution',
        config: { target: 'js', mode: 'release' },
        message: 'ordinary missing symbol',
        stderr: 'Error: Not_found\n',
        stdout: '',
        stage: 'link',
        reproduction: { runs: 3, matched: 3, status: 'stable', label: '3/3', stable: true },
        autoReduction: {
          attempted: true,
          ok: true,
          fallback: false,
          reproduction: { runs: 3, matched: 3, status: 'stable', label: '3/3', stable: true },
          crossVerification: { ok: true, skipped: false, configs: [] },
        },
      },
    ],
  });
  const newReport = join(newDir, 'report.json');
  writeJson(newReport, {
    suites: [{ suite: 'expr', roundRuns: [{ round: 0, reportFile: 'suites/expr/round-000.json' }] }],
    failures: [],
  });

  const result = await triageReport({ reportPath: [oldReport, newReport], storeDir });
  assert.equal(result.counts.clusters, 2, '新旧同类 #1416 合并为同一簇，普通 Not_found 单独保守归类');
  assert.equal(result.counts.known, 1);
  assert.equal(result.counts.new, 0);
  assert.equal(result.findings.length, 0);
  assert.equal(result.counts.inconclusive, 1);
  const ice = result.clusters.find(cluster => cluster.status === 'known');
  assert.ok(ice);
  assert.equal(ice.knownId, '#1416');
  assert.deepEqual(ice.upstreamIssueIds, [1416]);
  assert.equal(ice.signature, 'v1|build|js|release|toolchain_ice|link-core:Not_found');
  assert.equal(ice.stage, 'build');
  assert.equal(ice.rawStage, 'link');
  assert.deepEqual(ice.rawStages, ['build', 'link']);
  assert.deepEqual(ice.stageMetadata, {
    normalized: 'build',
    rawStages: ['build', 'link'],
  });
  assert.equal(ice.occurrences, 2);
  assert.equal(ice.inputs.length, 1);
  assert.equal(ice.verification.status, 'stable');
  assert.equal(ice.verification.runs, 3);
  assert.equal(ice.verification.matched, 3);
  assert.equal(ice.verification.label, '3/3');
  assert.deepEqual(ice.reproduction, ice.verification);
  assert.equal(ice.autoReduction.attempted, true);
  assert.equal(ice.autoReduction.ok, true);
  assert.equal(ice.autoReduction.fallback, false);
  assert.equal(ice.autoReduction.reproduction.status, 'stable');
  assert.equal(ice.autoReduction.reproduction.runs, 3);
  assert.equal(ice.autoReduction.reproduction.matched, 3);
  assert.equal(ice.autoReduction.reproduction.label, '3/3');
  assert.equal(ice.autoReduction.crossVerification.ok, true);
  assert.equal(ice.autoReduction.crossVerification.configs, 2);
  assert.equal(ice.autoReduction.crossVerification.verified, 2);

  const ordinary = result.clusters.find(cluster => cluster !== ice);
  assert.ok(ordinary);
  assert.equal(ordinary.status, 'inconclusive');
  assert.equal(ordinary.reason, 'unreviewed');
  assert.notEqual(ordinary.status, 'known');
  assert.equal(ordinary.knownId, null);
  assert.equal(ordinary.verification.status, 'stable');
  assert.equal(ordinary.autoReduction.reproduction.status, 'stable');
  assert.equal(ordinary.stage, 'build');
  assert.equal(ordinary.rawStage, 'link');
});

test('load 多报告：同一新问题 findings 不累计重复', async t => {
  const root = tempDir(t);
  const storeDir = join(root, 'store');
  const caseDir = join(root, 'case-shared');
  mkdirSync(caseDir, { recursive: true });
  writeFileSync(join(caseDir, 'in.mbt'), 'fn main { println(42) }\n');
  const makeReport = name => {
    const path = join(root, `${name}.jsonl`);
    writeFileSync(path, JSON.stringify({
      dir: caseDir,
      status: 'confirmed',
      known: '',
      signature: 'crash|ICE|Shared.Loaded.New',
      stage: 'build',
      kind: 'ICE',
      config: { target: 'wasm-gc', mode: 'debug' },
      verification: { status: 'stable', runs: 3, matched: 3 },
    }) + '\n');
    return path;
  };
  const r1 = makeReport('r1');
  const r2 = makeReport('r2');
  const r3 = makeReport('r3');
  const combined = await triageReport({ reportPath: [r1, r2], storeDir });
  assert.equal(combined.input.rawEvents, 2);
  assert.equal(combined.counts.clusters, 1);
  assert.equal(combined.counts.new, 1);
  assert.equal(combined.counts.findings, 1);
  assert.equal(combined.findings.length, 1);
  assert.equal(combined.findings[0].occurrences, 2);
  assert.equal(combined.findings[0].inputs.length, 1);

  const sequential = await triageReport({ reportPath: r3, storeDir });
  assert.equal(sequential.findings.length, 1);
  assert.equal(sequential.findings[0].occurrences, 3);
  const repeat = await triageReport({ reportPath: r1, storeDir });
  assert.equal(repeat.input.processedEvents, 0);
  assert.equal(repeat.findings.length, 1);
  assert.equal(repeat.findings[0].occurrences, 3);
  const persisted = JSON.parse(readFileSync(join(storeDir, 'findings.json'), 'utf8'));
  assert.equal(persisted.findings.length, 1);
});

test('跨进程锁：多 worker 并发导入同一 store 不丢更新', { timeout: 120000 }, async t => {
  const root = tempDir(t);
  const storeDir = join(root, 'store');
  const script = join(HERE, 'index.mjs');
  const workers = 6;
  const reports = [];
  for (let i = 0; i < workers; i += 1) {
    const caseDir = join(root, `case-${i}`);
    mkdirSync(caseDir, { recursive: true });
    writeFileSync(join(caseDir, 'in.mbt'), `fn main { println(${i}) }\n`);
    const reportPath = join(root, `report-${i}.jsonl`);
    writeFileSync(reportPath, JSON.stringify({
      dir: caseDir,
      status: 'confirmed',
      known: '',
      signature: `crash|ICE|Concurrent.${i}`,
      stage: 'build',
      kind: 'ICE',
      config: { target: 'wasm-gc', mode: 'debug' },
      verification: { status: 'stable', runs: 3, matched: 3 },
    }) + '\n');
    reports.push(reportPath);
  }
  const results = await Promise.all(
    reports.map(reportPath => runCliAsync(script, ['--report', reportPath, '--store', storeDir])),
  );
  for (const result of results) {
    assert.equal(result.code, 0, result.stderr);
  }
  const store = JSON.parse(readFileSync(join(storeDir, 'store.json'), 'utf8'));
  assert.equal(store.clusters.length, workers);
  assert.equal(store.clusters.filter(cluster => cluster.status === 'new').length, workers);
  assert.equal(new Set(store.clusters.map(cluster => cluster.signature)).size, workers);
  assert.equal(store.seenEvents.length, workers);
  const findings = JSON.parse(readFileSync(join(storeDir, 'findings.json'), 'utf8'));
  assert.equal(findings.findings.length, workers);
  assert.equal(existsSync(join(storeDir, '.triage.lock')), false);
});

test('负例：无复核、损坏输入、缺失 round 文件、损坏 store 都保守失败', async t => {
  const root = tempDir(t);
  const storeDir = join(root, 'store');

  await assert.rejects(
    () => triageReport({ reportPath: '', storeDir }),
    /reportPath/,
  );
  await assert.rejects(
    () => triageReport({ reportPath: join(root, 'missing.json'), storeDir }),
    /读取失败/,
  );

  const malformedJsonl = join(root, 'bad.jsonl');
  writeFileSync(malformedJsonl, '{"dir":"/tmp/a","status":"confirmed"}\n{not json}\n');
  await assert.rejects(
    () => triageReport({ reportPath: malformedJsonl, storeDir }),
    /第 2 行解析失败/,
  );

  const badShape = join(root, 'bad-report.json');
  writeJson(badShape, { hello: 'world' });
  await assert.rejects(
    () => triageReport({ reportPath: badShape, storeDir }),
    /无法识别/,
  );

  const missingRoundReport = join(root, 'missing-round.json');
  writeJson(missingRoundReport, {
    suites: [{ suite: 'expr', roundRuns: [{ round: 0, reportFile: 'suites/expr/round-000.json' }] }],
    failures: [],
  });
  await assert.rejects(
    () => triageReport({ reportPath: missingRoundReport, storeDir }),
    /round 文件不存在/,
  );

  // 损坏的持久 store 不能被静默覆盖。
  const validReport = makeSemanticReport(join(root, 'valid-corrupt-case')).reportPath;
  const corruptStore = join(root, 'corrupt-store');
  mkdirSync(corruptStore, { recursive: true });
  writeFileSync(join(corruptStore, 'store.json'), '{broken');
  await assert.rejects(
    () => triageReport({ reportPath: validReport, storeDir: corruptStore }),
    /store\.json 解析失败/,
  );

  // 带 status=confirmed 但 known 编号存在时，旧 triage 规则保守按 known。
  const oldRoot = join(root, 'old-known');
  const dir = join(oldRoot, 'findings', 'build', 'ICE', 'sig');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'in.mbt'), 'fn main {}\n');
  const jsonl = join(oldRoot, 'triage.jsonl');
  writeFileSync(jsonl, JSON.stringify({ dir, status: 'confirmed', known: 'F2' }) + '\n');
  const knownResult = await triageReport({ reportPath: jsonl, storeDir: join(oldRoot, 'store') });
  assert.equal(knownResult.findings.length, 0);
  assert.equal(knownResult.counts.known, 1);

  // 没有 findings 目录结构也没有 meta 的旧 JSONL：不同 dir 仍各自成簇，
  // 无复核状态不得进入 findings。
  const bareRoot = join(root, 'bare');
  mkdirSync(bareRoot, { recursive: true });
  const bareJsonl = join(bareRoot, 'triage.jsonl');
  writeFileSync(
    bareJsonl,
    [
      JSON.stringify({ dir: join(bareRoot, 'case-a'), status: 'confirmed' }),
      JSON.stringify({ dir: join(bareRoot, 'case-b'), status: 'candidate' }),
    ].join('\n') + '\n',
  );
  const bareResult = await triageReport({ reportPath: bareJsonl, storeDir: join(bareRoot, 'store') });
  assert.equal(bareResult.clusters.length, 2);
  assert.equal(bareResult.findings.length, 1);
  assert.equal(bareResult.findings[0].status, 'new');
});

test('CLI：--report/--store 成功输出 JSON，缺失参数退出 2', async t => {
  const root = tempDir(t);
  const { reportPath } = makeSemanticReport(root, { includeTopDecoy: false });
  const storeDir = join(root, 'store-cli');
  const script = join(HERE, 'index.mjs');
  const okRun = spawnSync(process.execPath, [script, '--report', reportPath, '--store', storeDir], {
    encoding: 'utf8',
  });
  assert.equal(okRun.status, 0, okRun.stderr);
  const parsed = JSON.parse(okRun.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.counts.known, 1);
  assert.equal(parsed.findings.length, 0);

  const badRun = spawnSync(process.execPath, [script, '--report', reportPath], { encoding: 'utf8' });
  assert.equal(badRun.status, 2);
  assert.match(badRun.stderr, /缺少 --store/);

  // 通过导出的 main 检查负例退出码，不产生子进程噪音。
  let err = '';
  const code = await main(['--report', join(root, 'missing.json'), '--store', storeDir], {
    stdout: { write() {} },
    stderr: { write(text) { err += text; } },
  });
  assert.equal(code, 1);
  assert.match(err, /读取失败/);
});

test('#1416 动态运行检查器，不提交 result.json', { timeout: 180000 }, async t => {
  const moonProbe = spawnSync('moon', ['version', '--all'], { encoding: 'utf8', timeout: 30000 });
  if (moonProbe.status !== 0) {
    t.skip('本机没有 moon 工具链');
    return;
  }
  const outPath = join(tempDir(t), '1416-result.json');
  const run = spawnSync(
    process.execPath,
    [join(HERE, '1416', 'check.mjs'), '--json', outPath],
    { encoding: 'utf8', timeout: 160000, maxBuffer: 4 * 1024 * 1024 },
  );
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(readFileSync(outPath, 'utf8'));
  assert.equal(report.ok, true);
  assert.equal(report.counts.total, 16);
  assert.equal(report.counts.unexpected, 0);
  assert.equal(report.results.filter(item => item.group === 'control' && item.status === 'pass').length, 8);
  const mainResults = report.results.filter(item => item.group === 'main');
  assert.equal(mainResults.length, 8);
  assert.equal(mainResults.filter(item => item.status === 'fixed' || item.status === 'known-difference').length, 8);
});

test('#1416 固定样例与对照：正负归类与文件完整', () => {
  const issueDir = join(HERE, '1416');
  for (const file of ['moon.mod', 'moon.pkg', 'main.mbt', 'control/moon.mod', 'control/moon.pkg', 'control/main.mbt']) {
    assert.equal(existsSync(join(issueDir, file)), true, `缺少 ${file}`);
  }
  const mainSource = readFileSync(join(issueDir, 'main.mbt'), 'utf8');
  assert.match(mainSource, /if \(if b && b \{ true \|\| b \} else \{ b && true \}\)/);
  assert.match(mainSource, /println\(run\(false, 1\)\)/);
  const controlSource = readFileSync(join(issueDir, 'control/main.mbt'), 'utf8');
  assert.match(controlSource, /if b \{/);
  assert.equal(KNOWN_DIFFERENCES.length, 8);

  const ice = classifyMain('js', 'release', {
    ok: false,
    rc: 1,
    stdout: '',
    stderr: 'Oops, the compiler has encountered an unexpected situation.\nThis is a bug in the compiler.\nmoonc link-core\nError: Not_found\n',
  });
  assert.equal(ice.status, 'known-difference');
  assert.equal(ice.ok, true);

  // 标记位于很长 stderr 的中间：分类必须基于完整 stderr，不能基于截断摘录。
  const longStderr = 'Error: failed to link local/expr_probe (js): moonc link-core ' +
    '/toolchain/lib/core/'.repeat(120) +
    '\nOops, the compiler has encountered an unexpected situation.\n' +
    'This is a bug in the compiler.\nError: Not_found\n' +
    '/toolchain/lib/core/'.repeat(120);
  const longIce = classifyMain('js', 'release', {
    ok: false,
    rc: 1,
    stdout: '',
    stderr: longStderr,
  });
  assert.equal(longIce.status, 'known-difference');
  assert.equal(longIce.ok, true);
  const unrelatedNotFound = classifyMain('js', 'release', {
    ok: false,
    rc: 1,
    stdout: '',
    stderr: 'Error: Not_found\n',
  });
  assert.equal(unrelatedNotFound.status, 'unexpected');
  assert.equal(unrelatedNotFound.ok, false);

  const jsDebug = classifyMain('js', 'debug', { ok: true, rc: 0, stdout: 'false\n', stderr: '' });
  assert.equal(jsDebug.status, 'known-difference');
  const wasmZero = classifyMain('wasm', 'release', { ok: true, rc: 0, stdout: '0\n', stderr: '' });
  assert.equal(wasmZero.status, 'known-difference');
  const fixed = classifyMain('native', 'debug', { ok: true, rc: 0, stdout: '2\n', stderr: '' });
  assert.equal(fixed.status, 'fixed');
  assert.equal(fixed.ok, true);
  const unexpected = classifyMain('wasm-gc', 'debug', { ok: true, rc: 0, stdout: '1\n', stderr: '' });
  assert.equal(unexpected.status, 'unexpected');
  assert.equal(unexpected.ok, false);
  const wrongControl = classifyControl('js', 'release', { ok: false, rc: 1, stdout: '', stderr: 'boom' });
  assert.equal(wrongControl.status, 'unexpected');
  const goodControl = classifyControl('js', 'release', { ok: true, rc: 0, stdout: '2\n', stderr: '' });
  assert.equal(goodControl.status, 'pass');
  assert.equal(goodControl.ok, true);
});
