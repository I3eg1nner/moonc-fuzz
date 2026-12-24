// Synthetic evidence fixture for coverage tests only. Everything is fixed,
// temporary data created under a caller-provided directory; no repository
// history or real local reports are read or copied.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const FIXTURE_SAMPLE = 'fn fixture_add(x : Int32) -> Int32 { x + 1 }\n';

export function writeSyntheticEvidence(root) {
  const summaryPath = join(root, 'out', 'fixture-run', 'snapshot', 'summary.json');
  const metricsPath = join(root, 'out', 'fixture-run', 'snapshot', 'metrics.json');
  const campaignPath = join(root, 'out', 'semantic_campaign', 'fixture', 'report.json');
  const samplePath = join(root, 'seeds_real_fixture', 'sample.mbt');

  for (const path of [summaryPath, metricsPath, campaignPath, samplePath]) {
    mkdirSync(dirname(path), { recursive: true });
  }

  writeFileSync(summaryPath, `${JSON.stringify({
    observed_funcs: 120,
    baseline_funcs: 20,
    edge_new_t1: 6,
    edge_new_t2: 0,
    edge_keys: 64,
    trace_completed: 4,
    trace_accepted: 2,
    coverage_adds: 9,
  }, null, 2)}\n`, 'utf8');

  writeFileSync(metricsPath, `${JSON.stringify({
    tool: 'afl-showmap-edge',
    slots: 64,
    per_input_new: [2, 3, 1],
    cumulative: [2, 5, 6],
  }, null, 2)}\n`, 'utf8');

  writeFileSync(campaignPath, `${JSON.stringify({
    runId: 'fixture',
    ok: true,
    checks: 12,
    durationMs: 1,
    suites: [{
      suite: 'expr',
      ok: true,
      checks: 12,
      rounds: 1,
      durationMs: 1,
      targets: ['js'],
      modes: ['release'],
      roundRuns: [],
    }],
  }, null, 2)}\n`, 'utf8');

  writeFileSync(samplePath, FIXTURE_SAMPLE, 'utf8');
  return root;
}
