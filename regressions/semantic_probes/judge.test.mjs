import test from 'node:test';
import assert from 'node:assert/strict';
import { runSelfTests } from './self_test.mjs';

test('semantic probe judge negative-case self-tests', () => {
  const result = runSelfTests();
  assert.equal(result.ok, true);
  assert.ok(result.cases.includes('common-numeric-error'));
  assert.ok(result.cases.includes('common-text-error'));
  assert.ok(result.cases.includes('missing-record'));
  assert.ok(result.cases.includes('duplicate-record'));
});
