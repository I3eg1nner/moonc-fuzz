// Labelled positive/negative controls for the semantic output oracle.
// Negative controls are known-good rows (must be accepted). Positive controls
// are deliberately mutated/broken outputs (must be rejected). False positives
// are rejected negative controls; false negatives are accepted positive ones.

import { wrapInt32 } from '../expr/interpreter.mjs';
import { compareProgramOutput } from '../expr/runner.mjs';

function outputLine(row, payload = row.payload) {
  return `X ${row.caseId} ${row.rowKind} ${row.inputIndex} ${payload}`;
}

function mutatePayload(row) {
  const value = String(row.payload);
  if (row.type === 'int') {
    const n = Number(value);
    if (Number.isFinite(n) && String(wrapInt32(n)) === value) {
      return String(wrapInt32(n + 1));
    }
    return value === '0' ? '1' : '0';
  }
  if (row.type === 'bool') return value === 'true' ? 'false' : 'true';
  if (row.type === 'double') return value === '0' ? '8000000000000000' : '0';
  return value === '00' ? '01' : '00';
}

function pickRows(rows, maxRows) {
  const selected = [];
  const seen = new Set();
  for (const row of rows) {
    const key = `${row.type}:${row.rowKind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(row);
    if (selected.length >= maxRows) return selected;
  }
  for (const row of rows) {
    if (selected.includes(row)) continue;
    selected.push(row);
    if (selected.length >= maxRows) break;
  }
  return selected;
}

export function evaluateLabelledControls(expectedRows, options = {}) {
  const compare = options.compare ?? compareProgramOutput;
  const maxRows = Number.isInteger(options.maxRows) && options.maxRows > 0
    ? options.maxRows : 6;
  if (!Array.isArray(expectedRows) || expectedRows.length === 0) {
    return {
      ok: false,
      status: 'unknown',
      total: 0,
      labeled: { positive: 0, negative: 0 },
      truePositive: 0,
      falsePositive: 0,
      trueNegative: 0,
      falseNegative: 0,
      unmeasured: 0,
      falsePositiveRate: null,
      falseNegativeRate: null,
      precision: null,
      recall: null,
      entries: [],
    };
  }
  const rows = pickRows(expectedRows, maxRows);
  const entries = [];
  for (const row of rows) {
    const good = outputLine(row);
    const badPayload = mutatePayload(row);
    const cases = [
      {
        label: 'negative',
        controlKind: 'known_good',
        output: `${good}\n`,
        expectedDetected: false,
      },
      {
        label: 'positive',
        controlKind: 'value_mismatch',
        output: `${outputLine(row, badPayload)}\n`,
        expectedDetected: true,
      },
      {
        label: 'positive',
        controlKind: 'missing',
        output: '',
        expectedDetected: true,
      },
      {
        label: 'positive',
        controlKind: 'duplicate',
        output: `${good}\n${good}\n`,
        expectedDetected: true,
      },
      {
        label: 'positive',
        controlKind: 'malformed',
        output: `not-a-valid-record ${row.id}\n`,
        expectedDetected: true,
      },
    ];
    for (const item of cases) {
      let judged;
      try {
        judged = compare(item.output, [row]);
      } catch (error) {
        judged = { ok: false, error: error.message };
      }
      const detected = typeof judged === 'boolean' ? !judged : judged?.ok !== true;
      let outcome;
      if (item.label === 'negative') {
        outcome = detected ? 'FP' : 'TN';
      } else {
        outcome = detected ? 'TP' : 'FN';
      }
      entries.push({
        id: `${row.id}:${item.controlKind}`,
        rowId: row.id,
        label: item.label,
        controlKind: item.controlKind,
        expectedDetected: item.expectedDetected,
        detected,
        outcome,
      });
    }
  }
  const truePositive = entries.filter(entry => entry.outcome === 'TP').length;
  const falsePositive = entries.filter(entry => entry.outcome === 'FP').length;
  const trueNegative = entries.filter(entry => entry.outcome === 'TN').length;
  const falseNegative = entries.filter(entry => entry.outcome === 'FN').length;
  const positives = truePositive + falseNegative;
  const negatives = trueNegative + falsePositive;
  return {
    ok: falsePositive === 0 && falseNegative === 0 && entries.length > 0,
    status: 'measured',
    total: entries.length,
    labeled: { positive: positives, negative: negatives },
    truePositive,
    falsePositive,
    trueNegative,
    falseNegative,
    unmeasured: 0,
    falsePositiveRate: negatives > 0 ? falsePositive / negatives : null,
    falseNegativeRate: positives > 0 ? falseNegative / positives : null,
    precision: truePositive + falsePositive > 0
      ? truePositive / (truePositive + falsePositive) : null,
    recall: positives > 0 ? truePositive / positives : null,
    entries,
  };
}

export function mergeControlStats(results) {
  const totals = {
    status: results.some(result => result.status === 'measured') ? 'measured' : 'unknown',
    total: 0,
    labeled: { positive: 0, negative: 0 },
    truePositive: 0,
    falsePositive: 0,
    trueNegative: 0,
    falseNegative: 0,
    unmeasured: 0,
    entries: [],
  };
  for (const result of results) {
    totals.total += result.total ?? 0;
    totals.labeled.positive += result.labeled?.positive ?? 0;
    totals.labeled.negative += result.labeled?.negative ?? 0;
    totals.truePositive += result.truePositive ?? 0;
    totals.falsePositive += result.falsePositive ?? 0;
    totals.trueNegative += result.trueNegative ?? 0;
    totals.falseNegative += result.falseNegative ?? 0;
    totals.unmeasured += result.unmeasured ?? 0;
    if (Array.isArray(result.entries)) totals.entries.push(...result.entries);
  }
  const positives = totals.labeled.positive;
  const negatives = totals.labeled.negative;
  totals.falsePositiveRate = negatives > 0 ? totals.falsePositive / negatives : null;
  totals.falseNegativeRate = positives > 0 ? totals.falseNegative / positives : null;
  totals.precision = totals.truePositive + totals.falsePositive > 0
    ? totals.truePositive / (totals.truePositive + totals.falsePositive) : null;
  totals.recall = positives > 0 ? totals.truePositive / positives : null;
  totals.ok = totals.status === 'measured' && totals.total > 0 &&
    totals.falsePositive === 0 && totals.falseNegative === 0;
  return totals;
}
