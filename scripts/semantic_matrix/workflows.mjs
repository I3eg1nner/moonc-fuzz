import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { rotateSeed } from './seeds.mjs';

const REQUIRED_CAMPAIGN_SUITES = ['typed', 'stdlib', 'coverage'];
const FORBIDDEN_COMMANDS = [
  { label: 'git push', pattern: /\bgit\s+push\b/ },
  { label: 'npm publish', pattern: /\bnpm\s+publish\b/ },
  { label: 'gh release', pattern: /\bgh\s+release\b/ },
  { label: 'twine upload', pattern: /\btwine\s+upload\b/ },
  { label: 'hardcoded temporary toolchain path', pattern: /\/tmp\/opencode\/(?:moon-nightly|nightly)|\.moon-backups\/0\.10\.20-2026/ },
];

function checkRequired(text, requirements, file) {
  const errors = [];
  for (const [label, predicate] of requirements) {
    if (!predicate(text)) errors.push(`${file}: missing ${label}`);
  }
  for (const forbidden of FORBIDDEN_COMMANDS) {
    if (forbidden.pattern.test(text)) errors.push(`${file}: forbidden ${forbidden.label}`);
  }
  return errors;
}

function yamlIndent(line) {
  const match = /^[ ]*/.exec(line);
  return match ? match[0].length : 0;
}

export function extractBashBlocks(text) {
  const lines = text.split(/\r?\n/);
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const blockMatch = /^(\s*)(?:-\s+)?(?:run|bash):\s*[|>][-+]?\s*$/.exec(line);
    if (blockMatch) {
      const baseIndent = yamlIndent(line);
      const collected = [];
      let cursor = index + 1;
      while (cursor < lines.length) {
        const next = lines[cursor];
        if (next.trim() === '') {
          collected.push('');
          cursor += 1;
          continue;
        }
        if (yamlIndent(next) <= baseIndent) break;
        collected.push(next);
        cursor += 1;
      }
      const nonBlank = collected.filter(item => item.trim() !== '');
      const minIndent = nonBlank.length > 0
        ? Math.min(...nonBlank.map(item => yamlIndent(item)))
        : baseIndent + 2;
      const script = collected.map(item => item.slice(minIndent)).join('\n');
      blocks.push({ line: index + 1, script });
      index = cursor - 1;
      continue;
    }
    const inlineMatch = /^(\s*)(?:-\s+)?(?:run|bash):\s+(?![|>])(.+)$/.exec(line);
    if (inlineMatch) {
      const script = inlineMatch[2].replace(/\$\{\{[^}]*\}\}/g, 'github_expr');
      blocks.push({ line: index + 1, script });
    }
  }
  return blocks;
}

export function validateYamlBasic(text, file) {
  const errors = [];
  if (/^\s*\t/m.test(text)) errors.push(`${file}: YAML indentation contains tab`);
  for (const key of ['name', 'on', 'jobs']) {
    if (!new RegExp(`^${key}:`, 'm').test(text)) errors.push(`${file}: missing top-level YAML key ${key}`);
  }
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^(\s*)(?:-\s+)?(?:run|bash):\s*[|>][-+]?\s*$/.test(line)) {
      const baseIndent = yamlIndent(line);
      let hasContent = false;
      for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
        const next = lines[cursor];
        if (next.trim() === '') continue;
        if (yamlIndent(next) <= baseIndent) break;
        hasContent = true;
        break;
      }
      if (!hasContent) errors.push(`${file}: empty YAML block scalar at line ${index + 1}`);
    }
  }
  return errors;
}

export function validateBashSyntax(text, file) {
  const errors = [];
  const blocks = extractBashBlocks(text);
  for (const block of blocks) {
    const script = block.script.replace(/\$\{\{[\s\S]*?\}\}/g, 'github_expr');
    const checked = spawnSync('bash', ['-n'], {
      input: script,
      encoding: 'utf8',
    });
    if (checked.error) {
      errors.push(`${file}: cannot run bash -n for line ${block.line}: ${checked.error.message}`);
    } else if (checked.status !== 0) {
      const detail = String(checked.stderr ?? '').trim().split(/\r?\n/).slice(0, 3).join('; ');
      errors.push(`${file}: bash syntax error from line ${block.line}: ${detail}`);
    }
  }
  return { errors, blocks: blocks.length };
}

export function validateWorkflowTexts({ campaign, matrix }) {
  const errors = [];
  errors.push(...checkRequired(campaign, [
    ['name', text => /^name:\s*\S+/m.test(text)],
    ['permissions contents read', text => /permissions:\s*\n\s+contents:\s*read/m.test(text)],
    ['workflow_dispatch', text => /^\s{2}workflow_dispatch:/m.test(text)],
    ['schedule', text => /^\s{2}schedule:/m.test(text)],
    ['semantic_matrix seed rotation step', text => /scripts\/semantic_matrix\/index\.mjs\s+seed/.test(text)],
    ['seed record file', text => /SEMANTIC_SEED_INPUT|out\/semantic_campaign-ci\/seed\.json/.test(text)],
    ['campaign history record step', text => /scripts\/semantic_matrix\/index\.mjs\s+record-campaign/.test(text)],
    ['trend artifact path', text => /out\/semantic_matrix\//.test(text)],
    ['local CI equivalent test step', text => /node --test scripts\/semantic_matrix\/\*\.test\.mjs/.test(text)],
    ['semantic_workers local self-test step', text => /node --test scripts\/semantic_workers\/\*\.test\.mjs/.test(text)],
    ['workflow validator step', text => /scripts\/semantic_matrix\/index\.mjs\s+(local-ci|validate-workflows)/.test(text)],
    ['history restore/save', text => /actions\/cache\/(restore|save)@/.test(text)],
    ...REQUIRED_CAMPAIGN_SUITES.map(suite => [
      `suite test loop includes ${suite}`,
      text => new RegExp(`for suite in[^\\n]*\\b${suite}\\b`).test(text),
    ]),
    ['all includes new suites note', text => /all[^\n]*(typed|stdlib|coverage)/i.test(text)],
  ], '.github/workflows/semantic-campaign.yml'));

  errors.push(...checkRequired(matrix, [
    ['name', text => /^name:\s*\S+/m.test(text)],
    ['permissions contents read', text => /permissions:\s*\n\s+contents:\s*read/m.test(text)],
    ['workflow_dispatch', text => /^\s{2}workflow_dispatch:/m.test(text)],
    ['schedule', text => /^\s{2}schedule:/m.test(text)],
    ['matrix test step', text => /node --test scripts\/semantic_matrix\/\*\.test\.mjs/.test(text)],
    ['semantic_workers local self-test step', text => /node --test scripts\/semantic_workers\/\*\.test\.mjs/.test(text)],
    ['matrix CLI run step', text => /scripts\/semantic_matrix\/index\.mjs\s+run/.test(text)],
    ['workflow validator step', text => /scripts\/semantic_matrix\/index\.mjs\s+(local-ci|validate-workflows)/.test(text)],
    ['new suite test loop', text => REQUIRED_CAMPAIGN_SUITES.every(suite => new RegExp(`\\b${suite}\\b`).test(text))],
    ['#1416 triage tests', text => /regressions\/semantic_probes\/triage\/triage\.test\.mjs/.test(text)],
    ['per-config aggregate status note', text => /partial|spec_unclear|逐配置|per-configuration/i.test(text)],
    ['scheduled roles stable and nightly', text => /inputs\.roles\s*\|\|\s*'stable,nightly'/.test(text)],
    ['official installer isolated MOON_HOME', text => /MOON_HOME="\$dest"[\s\S]{0,120}(?:unix\.sh|installer)/.test(text)],
    ['role environment overrides', text => /SEMANTIC_MATRIX_[A-Z_%]*HOME|SEMANTIC_MATRIX_/.test(text)],
    ['role-scoped PATH verification', text => /PATH="\$dest\/bin:\$PATH"[\s\S]{0,160}moon version --all/.test(text)],
    ['latest/nightly channel inputs', text => /latest_version:/.test(text) && /nightly_version:/.test(text)],
    ['historical concrete version input', text => /historical_version:/.test(text)],
    ['historical unavailable explicit inconclusive branch', text => /HISTORICAL_VERSION[\s\S]{0,500}inconclusive/i.test(text)],
    ['artifact upload', text => /actions\/upload-artifact@/.test(text)],
    ['history path', text => /out\/semantic_matrix\//.test(text)],
  ], '.github/workflows/semantic-matrix.yml'));

  const syntax = {
    campaign: {
      yamlErrors: validateYamlBasic(campaign, '.github/workflows/semantic-campaign.yml'),
      bash: validateBashSyntax(campaign, '.github/workflows/semantic-campaign.yml'),
    },
    matrix: {
      yamlErrors: validateYamlBasic(matrix, '.github/workflows/semantic-matrix.yml'),
      bash: validateBashSyntax(matrix, '.github/workflows/semantic-matrix.yml'),
    },
  };
  for (const item of Object.values(syntax)) {
    errors.push(...item.yamlErrors, ...item.bash.errors);
  }
  return { ok: errors.length === 0, errors, syntax };
}

export function validateWorkflows(root) {
  const paths = {
    campaign: join(root, '.github', 'workflows', 'semantic-campaign.yml'),
    matrix: join(root, '.github', 'workflows', 'semantic-matrix.yml'),
  };
  const errors = [];
  const texts = {};
  for (const [key, file] of Object.entries(paths)) {
    if (!existsSync(file)) {
      errors.push(`${file}: file missing`);
      texts[key] = '';
    } else {
      texts[key] = readFileSync(file, 'utf8');
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors, files: paths, syntax: null };
  }
  const checked = validateWorkflowTexts(texts);
  return { ok: checked.ok, errors: checked.errors, files: paths, syntax: checked.syntax };
}

export function verifySeedRotation() {
  const first = rotateSeed({ date: '2026-12-22', attempt: 0 });
  const repeat = rotateSeed({ date: '2026-12-22', attempt: 0 });
  const nextDay = rotateSeed({ date: '2026-12-23', attempt: 0 });
  const nextAttempt = rotateSeed({ date: '2026-12-22', attempt: 1 });
  const replay = rotateSeed({ date: '2026-12-22', explicit: String(first.seed) });
  const checks = {
    deterministic: first.seed === repeat.seed,
    rotatesByDate: first.seed !== nextDay.seed,
    rotatesByAttempt: first.seed !== nextAttempt.seed,
    explicitReplay: replay.seed === first.seed && replay.source === 'explicit',
    uint32: first.seed >= 0 && first.seed <= 0xffffffff,
  };
  return {
    ok: Object.values(checks).every(Boolean),
    checks,
    sample: { date: '2026-12-22', seed: first.seed },
  };
}

export function localCiCheck(root) {
  const resolvedRoot = resolve(root);
  const workflow = validateWorkflows(resolvedRoot);
  const seedRotation = verifySeedRotation();
  const requiredFiles = [
    'scripts/semantic_matrix/index.mjs',
    'scripts/semantic_matrix/semantic_matrix.test.mjs',
    'scripts/semantic_matrix/workflow.test.mjs',
    'scripts/semantic_campaign.mjs',
    'scripts/semantic_campaign.test.mjs',
    'scripts/semantic_workers/index.mjs',
    'scripts/semantic_workers/semantic_workers.test.mjs',
    'regressions/semantic_probes/judge.test.mjs',
    'regressions/semantic_probes/triage/1416/check.mjs',
    'regressions/semantic_probes/triage/triage.test.mjs',
  ];
  const missing = requiredFiles.filter(file => !existsSync(join(resolvedRoot, file)));
  const commands = [
    'node --test scripts/semantic_matrix/*.test.mjs',
    'node --test scripts/semantic_workers/*.test.mjs',
    'node scripts/semantic_matrix/index.mjs validate-workflows',
    'node scripts/semantic_matrix/index.mjs local-ci --out out/semantic_matrix-ci/local-ci.json',
    'node scripts/semantic_matrix/index.mjs seed --date 2026-12-22',
    'node --test scripts/semantic_campaign.test.mjs',
    'node --test regressions/semantic_probes/triage/triage.test.mjs',
    'node scripts/semantic_matrix/index.mjs run --out out/semantic_matrix',
  ];
  return {
    ok: workflow.ok && seedRotation.ok && missing.length === 0,
    workflow,
    seedRotation,
    missing,
    commands,
    remoteOperations: false,
  };
}
