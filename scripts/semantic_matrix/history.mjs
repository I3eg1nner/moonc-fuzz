import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export function loadHistory(filePath) {
  if (!filePath || !existsSync(filePath)) return [];
  const entries = [];
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
      entries.push(parsed);
    } catch (error) {
      throw new Error(`invalid history line ${index + 1} in ${filePath}: ${error.message}`);
    }
  }
  return entries;
}

export function appendHistory(filePath, entries) {
  if (!entries || entries.length === 0) return;
  mkdirSync(dirname(filePath), { recursive: true });
  const text = entries.map(entry => JSON.stringify(entry)).join('\n') + '\n';
  appendFileSync(filePath, text, 'utf8');
}

function observationKey(entry) {
  const base = `${entry.probe}@${entry.role}`;
  if (entry.config) return `${base}@${entry.group ?? 'main'}:${entry.config}`;
  if (entry.group && entry.group !== 'default') return `${base}@${entry.group}`;
  return base;
}

export function latestRawStatus(history, probe, role, selector = {}) {
  const wantedGroup = selector.group ?? null;
  const wantedConfig = selector.config ?? null;
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index];
    if (entry.kind !== 'matrix-observation' || entry.probe !== probe || entry.role !== role) continue;
    if ((entry.group ?? null) !== wantedGroup || (entry.config ?? null) !== wantedConfig) continue;
    return entry.rawStatus ?? entry.status ?? null;
  }
  return null;
}

export function computeTrend(history, now = new Date().toISOString()) {
  const matrix = {};
  const transitions = [];
  const regressions = [];
  const campaigns = [];
  let skipped = 0;

  for (const entry of history) {
    if (!entry || typeof entry !== 'object') {
      skipped += 1;
      continue;
    }
    if (entry.kind === 'matrix-observation') {
      const key = observationKey(entry);
      const current = entry.rawStatus ?? entry.status ?? 'inconclusive';
      if (!matrix[key]) {
        matrix[key] = {
          probe: entry.probe,
          role: entry.role,
          group: entry.group ?? null,
          config: entry.config ?? null,
          firstStatus: current,
          latestStatus: current,
          observations: 0,
          transitions: [],
          toolchain: entry.toolchain ?? null,
          updatedAt: entry.recordedAt ?? null,
        };
      }
      const item = matrix[key];
      const previous = item.latestStatus;
      if (item.observations > 0 && previous !== current) {
        const transition = {
          probe: entry.probe,
          role: entry.role,
          group: entry.group ?? null,
          config: entry.config ?? null,
          from: previous,
          to: current,
          at: entry.recordedAt ?? null,
        };
        transitions.push(transition);
        item.transitions.push(transition);
        if ((entry.group ?? null) !== 'control' && previous === 'fixed' && current === 'unfixed') {
          regressions.push(transition);
        }
      }
      item.latestStatus = current;
      item.observations += 1;
      item.toolchain = entry.toolchain ?? item.toolchain;
      item.updatedAt = entry.recordedAt ?? item.updatedAt;
    } else if (entry.kind === 'campaign') {
      campaigns.push({
        runId: entry.runId ?? null,
        recordedAt: entry.recordedAt ?? null,
        seed: entry.seed ?? null,
        toolchain: entry.toolchain ?? null,
        ok: entry.ok === true,
        checks: Number.isFinite(entry.checks) ? entry.checks : 0,
        failures: Number.isFinite(entry.failures) ? entry.failures : 0,
        suites: Array.isArray(entry.suites) ? entry.suites : [],
      });
    } else {
      skipped += 1;
    }
  }

  const latestCampaign = campaigns.length > 0 ? campaigns[campaigns.length - 1] : null;
  const previousCampaign = campaigns.length > 1 ? campaigns[campaigns.length - 2] : null;
  const campaignDelta = latestCampaign && previousCampaign
    ? {
        checks: latestCampaign.checks - previousCampaign.checks,
        failures: latestCampaign.failures - previousCampaign.failures,
        okChanged: latestCampaign.ok !== previousCampaign.ok,
      }
    : null;

  return {
    schemaVersion: 1,
    kind: 'semantic-matrix-trend',
    generatedAt: now,
    entries: history.length,
    skipped,
    matrix: {
      latest: Object.values(matrix).sort((a, b) => (
        String(a.probe).localeCompare(String(b.probe)) ||
        String(a.role).localeCompare(String(b.role)) ||
        String(a.group ?? '').localeCompare(String(b.group ?? '')) ||
        String(a.config ?? '').localeCompare(String(b.config ?? ''))
      )),
      transitions,
      regressions,
    },
    campaigns: {
      count: campaigns.length,
      latest: latestCampaign,
      delta: campaignDelta,
      items: campaigns.slice(-20),
    },
  };
}

export function renderTrendMarkdown(trend) {
  const lines = [
    '# 语义矩阵历史趋势',
    '',
    `- 生成时间：${trend.generatedAt}`,
    `- 历史记录数：${trend.entries}（跳过 ${trend.skipped} 条）`,
    `- 检出回归：${trend.matrix.regressions.length}`,
    '',
    '## 版本矩阵最新状态',
    '',
    '| 探针 | 角色 | 配置 | 首次 | 最近 | 观测次数 | 工具链 |',
    '|---|---|---|---|---|---:|---|',
  ];
  for (const item of trend.matrix.latest) {
    const toolchain = item.toolchain?.versions?.moonc ?? item.toolchain?.moonc ?? '';
    const config = item.config ? `${item.group ?? 'main'}:${item.config}` : '-';
    lines.push(
      `| #${item.probe} | ${item.role} | ${config} | ${item.firstStatus} | ${item.latestStatus} | ` +
      `${item.observations} | ${String(toolchain).replace(/\|/g, '\\|')} |`,
    );
  }
  if (trend.matrix.latest.length === 0) lines.push('| - | - | - | - | - | 0 | - |');
  lines.push('', '## 状态变化与回归', '');
  if (trend.matrix.transitions.length === 0) {
    lines.push('- 暂无状态变化记录。');
  } else {
    for (const change of trend.matrix.transitions.slice(-30)) {
      const config = change.config ? `:${change.group ?? 'main'}/${change.config}` : '';
      lines.push(
        `- #${change.probe}@${change.role}${config}: ${change.from} → ${change.to} (${change.at ?? 'unknown'})`,
      );
    }
  }
  lines.push('', '## 语义 campaign 历史趋势', '');
  if (trend.campaigns.count === 0) {
    lines.push('- 暂无 campaign 记录。');
  } else {
    lines.push('| 时间 | runId | seed | ok | checks | failures | suites |');
    lines.push('|---|---|---:|---|---:|---:|---|');
    for (const item of trend.campaigns.items) {
      lines.push(
        `| ${item.recordedAt ?? ''} | ${item.runId ?? ''} | ${item.seed ?? ''} | ` +
        `${item.ok} | ${item.checks} | ${item.failures} | ${item.suites.join(',')} |`,
      );
    }
    if (trend.campaigns.delta) {
      lines.push(
        '',
        `最近两次差值：checks ${trend.campaigns.delta.checks >= 0 ? '+' : ''}` +
        `${trend.campaigns.delta.checks}，failures ${trend.campaigns.delta.failures >= 0 ? '+' : ''}` +
        `${trend.campaigns.delta.failures}。`,
      );
    }
  }
  lines.push('');
  return lines.join('\n');
}

export function writeTrendFiles(outDir, trend) {
  mkdirSync(outDir, { recursive: true });
  const jsonPath = join(outDir, 'trend.json');
  const markdownPath = join(outDir, 'trend.md');
  writeFileSync(jsonPath, JSON.stringify(trend, null, 2) + '\n', 'utf8');
  writeFileSync(markdownPath, renderTrendMarkdown(trend), 'utf8');
  return { jsonPath, markdownPath };
}
