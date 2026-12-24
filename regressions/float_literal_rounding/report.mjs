import { inputs } from './reference.mjs';

const TARGETS = ['wasm', 'wasm-gc', 'js', 'native'];
const MODES = ['debug', 'release'];
const CONFIGS = TARGETS.flatMap(target => MODES.map(mode => ({ target, mode })));
const BACKEND_FIELDS = ['literal', 'converted', 'intermediate', 'narrowed'];
const REFERENCE_FIELDS = ['single', 'wide', 'staged'];
const CANONICAL_FIELDS = [...BACKEND_FIELDS, ...REFERENCE_FIELDS];
const FAILURE_FIELDS = new Map([
  ['UInt64 to Float', 'converted'],
  ['UInt64 to Double', 'intermediate'],
  ['UInt64 via Double to Float', 'narrowed'],
  ['literal outside both models', 'literal'],
]);

function isRow(value) {
  return value !== null && typeof value === 'object';
}

function validRow(row, input) {
  if (!isRow(row) || String(row.input) !== String(input)) return false;
  if (!Array.isArray(row.failures) || !Array.isArray(row.referenceDisagreements)) {
    return false;
  }
  return [
    'literal', 'converted', 'intermediate', 'narrowed',
    'single', 'wide', 'staged', 'literalVerdict',
  ].every(field => row[field] !== undefined && row[field] !== null);
}

function completeMatrix(runs) {
  if (!Array.isArray(runs) || runs.length !== CONFIGS.length) return null;
  const byConfig = new Map();
  const seen = new Set();
  for (const run of runs) {
    if (!isRow(run)) return null;
    if (!TARGETS.includes(run.target) || !MODES.includes(run.mode)) return null;
    const key = `${run.target}\0${run.mode}`;
    if (seen.has(key)) return null;
    seen.add(key);
    if (!Array.isArray(run.rows) || run.rows.length !== inputs.length) return null;
    for (let i = 0; i < inputs.length; i++) {
      if (!validRow(run.rows[i], inputs[i])) return null;
    }
    byConfig.set(key, run.rows);
  }
  if (seen.size !== CONFIGS.length) return null;
  return byConfig;
}

function orderedFields(fieldSet) {
  const fields = CANONICAL_FIELDS.filter(field => fieldSet.has(field));
  for (const field of fieldSet) {
    if (!CANONICAL_FIELDS.includes(field)) fields.push(field);
  }
  return fields;
}

export function summarize(runs) {
  const matrix = completeMatrix(runs);
  const inconsistentLiterals = [];
  const literalDifferences = [];

  const cases = inputs.map((input, index) => {
    const inputText = String(input);
    if (!matrix) {
      return { input: inputText, verdict: 'inconclusive', fields: [] };
    }

    const rows = CONFIGS.map(({ target, mode }) =>
      matrix.get(`${target}\0${mode}`)[index]);

    if (rows.some(row => row.literal !== rows[0].literal)) {
      inconsistentLiterals.push(inputText);
    }

    const referenceFields = new Set();
    for (const row of rows) {
      for (const field of row.referenceDisagreements) {
        referenceFields.add(String(field));
      }
    }
    const hasReferenceDisagreement = referenceFields.size > 0;

    if (!hasReferenceDisagreement &&
        rows.some(row => row.literal !== row.single)) {
      literalDifferences.push(inputText);
    }

    const backendFields = new Set(
      BACKEND_FIELDS.filter(field =>
        rows.some(row => row[field] !== rows[0][field]))
    );

    const failureFields = new Set();
    for (const row of rows) {
      for (const failure of row.failures) {
        const field = FAILURE_FIELDS.get(failure);
        if (field) failureFields.add(field);
      }
    }

    const hasFailures = rows.some(row => row.failures.length > 0);
    const hasSpecUnclear = rows.some(row =>
      row.literalVerdict === 'spec_unclear');

    let verdict;
    let fields;
    if (hasReferenceDisagreement) {
      verdict = 'reference_disagreement';
      fields = orderedFields(referenceFields);
    } else if (backendFields.size > 0) {
      verdict = 'backend_mismatch';
      fields = orderedFields(backendFields);
    } else if (hasFailures) {
      verdict = 'value_mismatch';
      fields = orderedFields(failureFields);
    } else if (hasSpecUnclear) {
      verdict = 'spec_unclear';
      fields = ['literal'];
    } else {
      verdict = 'verified';
      fields = [];
    }
    return { input: inputText, verdict, fields };
  });

  const ok = matrix !== null &&
    Array.isArray(runs) &&
    runs.every(run => isRow(run) && run.ok === true) &&
    cases.every(({ verdict }) =>
      verdict === 'verified' || verdict === 'spec_unclear');

  return { ok, inconsistentLiterals, literalDifferences, cases };
}
