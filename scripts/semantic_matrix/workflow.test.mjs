import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  localCiCheck,
  validateWorkflowTexts,
  validateWorkflows,
} from './workflows.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = fileURLToPath(new URL('./index.mjs', import.meta.url));
const CAMPAIGN = join(REPO_ROOT, '.github', 'workflows', 'semantic-campaign.yml');
const MATRIX = join(REPO_ROOT, '.github', 'workflows', 'semantic-matrix.yml');

function workflowTexts() {
  return {
    campaign: readFileSync(CAMPAIGN, 'utf8'),
    matrix: readFileSync(MATRIX, 'utf8'),
  };
}

test('positive: repository workflows validate locally without network operations', () => {
  const result = validateWorkflows(REPO_ROOT);
  assert.equal(result.ok, true, result.errors.join('\n'));
  const ci = localCiCheck(REPO_ROOT);
  assert.equal(ci.ok, true, JSON.stringify(ci, null, 2));
  assert.equal(ci.remoteOperations, false);
  assert.equal(ci.seedRotation.ok, true);
  assert.equal(ci.workflow.syntax.campaign.bash.errors.length, 0);
  assert.equal(ci.workflow.syntax.matrix.bash.errors.length, 0);
  assert.ok(ci.commands.includes('node --test scripts/semantic_workers/*.test.mjs'));
  assert.ok(ci.commands.includes('node --test scripts/semantic_matrix/*.test.mjs'));
  assert.ok(ci.commands.includes('node scripts/semantic_matrix/index.mjs run --out out/semantic_matrix'));
});

test('campaign workflow includes new suites, seed rotation, history trend and local CI', () => {
  const texts = workflowTexts();
  assert.match(texts.campaign, /for suite in numeric strings expr typed stdlib coverage/);
  assert.match(texts.campaign, /semantic_matrix\/index\.mjs seed/);
  assert.match(texts.campaign, /SEMANTIC_SEED_INPUT/);
  assert.match(texts.campaign, /semantic_matrix\/index\.mjs record-campaign/);
  assert.match(texts.campaign, /actions\/cache\/restore@/);
  assert.match(texts.campaign, /actions\/cache\/save@/);
  assert.match(texts.campaign, /node --test scripts\/semantic_matrix\/\*\.test\.mjs/);
  assert.match(texts.campaign, /node --test scripts\/semantic_workers\/\*\.test\.mjs/);
  assert.match(texts.campaign, /index\.mjs local-ci/);
  assert.match(texts.campaign, /out\/semantic_matrix\//);
  assert.match(texts.matrix, /for suite in numeric strings expr typed stdlib coverage/);
  assert.match(texts.matrix, /regressions\/semantic_probes\/triage\/triage\.test\.mjs/);
  assert.match(texts.matrix, /node --test scripts\/semantic_workers\/\*\.test\.mjs/);
  assert.match(texts.matrix, /semantic_matrix\/index\.mjs run/);
  assert.match(texts.matrix, /actions\/upload-artifact@/);
  assert.match(texts.matrix, /per-configuration|partial|spec_unclear/);
  assert.match(texts.matrix, /MATRIX_ROLES: \$\{\{ inputs\.roles \|\| 'stable,nightly' \}\}/);
  assert.match(texts.matrix, /historical_version:/);
  assert.match(texts.matrix, /MOON_HOME="\$dest"/);
  assert.match(texts.matrix, /SEMANTIC_MATRIX_%s_HOME/);
  assert.match(texts.matrix, /inconclusive/);
});

test('negative: workflow validator reports missing suite/seed/history steps', () => {
  const texts = workflowTexts();
  const brokenCampaign = texts.campaign
    .replace('for suite in numeric strings expr typed stdlib coverage', 'for suite in numeric strings expr')
    .replace(/scripts\/semantic_matrix\/index\.mjs seed/g, 'echo skipped-seed')
    .replace(/scripts\/semantic_matrix\/index\.mjs record-campaign/g, 'echo skipped-history');
  const broken = validateWorkflowTexts({ campaign: brokenCampaign, matrix: texts.matrix });
  assert.equal(broken.ok, false);
  assert.ok(broken.errors.some(error => /typed/.test(error)));
  assert.ok(broken.errors.some(error => /seed rotation/.test(error)));
  assert.ok(broken.errors.some(error => /history record/.test(error)));
});

test('negative: matrix workflow validator requires #1416 triage 8-config/control test step', () => {
  const texts = workflowTexts();
  const brokenMatrix = texts.matrix
    .replace(/regressions\/semantic_probes\/triage\/triage\.test\.mjs/g, 'echo skipped-triage')
    .replace(/partial|spec_unclear|per-configuration/gi, 'generic');
  const broken = validateWorkflowTexts({ campaign: texts.campaign, matrix: brokenMatrix });
  assert.equal(broken.ok, false);
  assert.ok(broken.errors.some(error => /#1416 triage tests/.test(error)));
  assert.ok(broken.errors.some(error => /per-config|aggregate status/i.test(error)));
});

test('negative: YAML tab/empty scalar and bash syntax errors are reported', () => {
  const texts = workflowTexts();
  const badYaml = texts.campaign.replace(/^on:/m, '\ton:');
  const yamlResult = validateWorkflowTexts({ campaign: badYaml, matrix: texts.matrix });
  assert.equal(yamlResult.ok, false);
  assert.ok(yamlResult.errors.some(error => /YAML indentation contains tab/.test(error)));
  const badBash = `${texts.matrix}\n      - run: |\n          if then\n`;
  const bashResult = validateWorkflowTexts({ campaign: texts.campaign, matrix: badBash });
  assert.equal(bashResult.ok, false);
  assert.ok(bashResult.errors.some(error => /bash syntax error/.test(error)));
});

test('negative: workflows must include semantic_workers self-test and isolated installer rules', () => {
  const texts = workflowTexts();
  const noWorkers = texts.campaign.replace(/node --test scripts\/semantic_workers\/\*\.test\.mjs/g, 'echo skipped-workers');
  const campaignBroken = validateWorkflowTexts({ campaign: noWorkers, matrix: texts.matrix });
  assert.equal(campaignBroken.ok, false);
  assert.ok(campaignBroken.errors.some(error => /semantic_workers local self-test/.test(error)));
  const noIsolation = texts.matrix
    .replace(/MOON_HOME="\$dest"/g, 'echo no-isolation')
    .replace(/SEMANTIC_MATRIX_(?:%s|[A-Z]+)_HOME/g, 'NO_ENV')
    .replace(/historical_version:/g, 'other_version:');
  const matrixBroken = validateWorkflowTexts({ campaign: texts.campaign, matrix: noIsolation });
  assert.equal(matrixBroken.ok, false);
  assert.ok(matrixBroken.errors.some(error => /isolated MOON_HOME/.test(error)));
  assert.ok(matrixBroken.errors.some(error => /role environment overrides/.test(error)));
  assert.ok(matrixBroken.errors.some(error => /historical concrete version input/.test(error)));
});

test('negative: forbidden remote publishing commands fail validation', () => {
  const texts = workflowTexts();
  const badMatrix = `${texts.matrix}\n      - run: git push origin main\n`;
  const result = validateWorkflowTexts({ campaign: texts.campaign, matrix: badMatrix });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(error => /forbidden git push/.test(error)));
});

test('local equivalent CLI commands work and write reports', t => {
  const root = mkdtempSync(join(tmpdir(), 'semantic-matrix-ci-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const validated = spawnSync(process.execPath, [
    CLI, 'validate-workflows', '--root', REPO_ROOT,
  ], { encoding: 'utf8', cwd: REPO_ROOT });
  assert.equal(validated.status, 0, validated.stderr);
  assert.equal(JSON.parse(validated.stdout).ok, true);

  const localOut = join(root, 'local-ci.json');
  const local = spawnSync(process.execPath, [
    CLI, 'local-ci', '--root', REPO_ROOT, '--out', localOut,
  ], { encoding: 'utf8', cwd: REPO_ROOT });
  assert.equal(local.status, 0, local.stderr);
  assert.ok(existsSync(localOut));
  assert.equal(JSON.parse(readFileSync(localOut, 'utf8')).ok, true);

  const seedA = JSON.parse(spawnSync(process.execPath, [
    CLI, 'seed', '--date', '2026-12-22',
  ], { encoding: 'utf8', cwd: REPO_ROOT }).stdout);
  const seedB = JSON.parse(spawnSync(process.execPath, [
    CLI, 'seed', '--explicit', String(seedA.seed), '--date', '2026-12-22',
  ], { encoding: 'utf8', cwd: REPO_ROOT }).stdout);
  assert.equal(seedB.seed, seedA.seed);
  assert.equal(seedB.source, 'explicit');

  const history = join(root, 'history.jsonl');
  const report = join(root, 'report.json');
  writeFileSync(report, JSON.stringify({
    runId: 'campaign-1',
    ok: true,
    checks: 12,
    failures: [],
    options: { seed: 99 },
    suites: [{ suite: 'typed', ok: true, checks: 12, failures: [] }],
  }), 'utf8');
  const recorded = spawnSync(process.execPath, [
    CLI, 'record-campaign',
    '--report', report,
    '--history', history,
    '--out', join(root, 'trend'),
    '--toolchain-version', 'moon test',
  ], { encoding: 'utf8', cwd: REPO_ROOT });
  assert.equal(recorded.status, 0, recorded.stderr);
  const output = JSON.parse(recorded.stdout);
  assert.equal(output.recorded.seed, 99);
  assert.equal(output.trend.campaigns.count, 1);
  assert.ok(existsSync(join(root, 'trend', 'trend.md')));
  assert.ok(existsSync(join(root, 'trend', 'trend.json')));
});
