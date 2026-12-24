import test from 'node:test';
import assert from 'node:assert/strict';
import { runSelfTests } from './self_test.mjs';

test('strings probe reference and judge negative self-tests', () => {
  const result = runSelfTests();
  assert.equal(result.ok, true);
  assert.ok(result.cases.includes('common-numeric-error'));
  assert.ok(result.cases.includes('literal-staged-alternative-not-failure'));
  assert.ok(result.cases.includes('malformed-line'));
});
