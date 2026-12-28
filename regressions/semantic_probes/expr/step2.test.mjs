// Step 2: type-preserving expression mutators.  No MoonBit here; mutants are
// validated by the type checker, `isWellDefinedAst` and the interpreter, and
// the pipeline is driven by a model compiler.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { astHash, bindParams, isWellDefinedAst, replaceAtPath } from './ast.mjs';
import { transformInput } from './contexts.mjs';
import { buildEmiVariants } from './emi.mjs';
import { generateCases } from './generator.mjs';
import { run } from './index.mjs';
import { canonicalValue, evaluateExpr } from './interpreter.mjs';
import {
  OPERATORS,
  enumerate,
  mutateAst,
  mutateWith,
  typeOf,
  validateMutant,
} from './mutate.mjs';
import { createRng } from './prng.mjs';
import { loadInteresting } from './queue.mjs';

const BASE = {
  count: 8,
  depth: 3,
  targets: ['js'],
  modes: ['debug'],
  skipToolchain: true,
};

function modelHook({ cases, expectedRows }) {
  const all = [];
  for (const row of expectedRows) {
    const item = cases.find(candidate => String(candidate.id) === row.caseId);
    let observed;
    if (row.rowKind === 'E') {
      const variant = item.emi[row.inputIndex];
      observed = canonicalValue(item.type,
        evaluateExpr(variant.ast, {}, item.inputs[row.inputIndex]));
    } else if (row.rowKind === 'C') {
      observed = canonicalValue(item.type,
        evaluateExpr(bindParams(item.ast, item.inputs[0]), {}, item.inputs[0]));
    } else if (row.rowKind === 'R') {
      observed = canonicalValue(item.type,
        evaluateExpr(item.ast, {}, item.inputs[row.inputIndex]));
    } else {
      observed = canonicalValue(item.type,
        evaluateExpr(item.ast, {}, transformInput(row.rowKind, item.inputs[0])));
    }
    if (observed !== row.payload) {
      all.push({
        kind: 'value_mismatch',
        id: row.id,
        caseId: row.caseId,
        rowKind: row.rowKind,
        inputIndex: row.inputIndex,
        type: row.type,
        expected: row.payload,
        observed,
      });
    }
  }
  return {
    ok: all.length === 0,
    checks: expectedRows.length,
    expectedRows: expectedRows.length,
    all,
    mismatches: all,
    missing: [],
    duplicate: [],
    malformed: [],
    unknown: [],
    stdout: '',
    stderr: '',
  };
}

function measureStub(item) {
  const k = Number.parseInt(String(item.id).replace(/\D+/g, '') || '0', 10);
  const o0Bytes = 4096 + (k % 7) * 512;
  const fired = k % 3 !== 0;
  const optBytes = fired ? o0Bytes - ((k % 5) + 1) * 256 : o0Bytes;
  return {
    ok: true,
    fired,
    o0Bytes,
    optBytes,
    delta: o0Bytes - optBytes,
    diagnostics: [],
    features: fired ? ['fb:fired'] : ['fb:same'],
    energy: fired ? 1 + Math.log2(1 + (o0Bytes - optBytes) / 256) : 0,
    ms: 1,
  };
}

test('types: every generated case typechecks, malformed ones do not', () => {
  const { cases } = generateCases({ seed: 1214, count: 24, depth: 4 });
  for (const item of cases) {
    assert.equal(typeOf(item.ast), item.type);
  }
  const intLit = { kind: 'lit', type: 'int', value: 1 };
  const boolLit = { kind: 'lit', type: 'bool', value: true };
  const strLit = { kind: 'lit', type: 'string', value: 'a' };
  const bad = [
    { kind: 'var', type: 'int', name: 'nope' },
    { kind: 'int_bin', type: 'int', op: '+', left: intLit, right: boolLit },
    { kind: 'cmp', type: 'bool', op: 'lt', left: intLit, right: strLit },
    { kind: 'if', type: 'int', cond: boolLit, then: intLit, else: strLit },
    { kind: 'loop', type: 'int', init: intLit, bound: boolLit, iVar: 'i0', accVar: 'a0', body: intLit },
    { kind: 'arr_fold', type: 'int', array: { kind: 'arr_lit', type: 'intarray', elems: [intLit] }, init: intLit, accVar: 'a0', elVar: 'e0', body: boolLit },
    { kind: 'apply', type: 'int', arg: intLit, fnVar: 'f0', body: { kind: 'var', type: 'int', name: 'f1' } },
    { kind: 'int_bin', type: 'int', op: '**', left: intLit, right: intLit },
    { kind: 'mystery', type: 'int' },
  ];
  for (const node of bad) assert.throws(() => typeOf(node), /./);
});

test('types: enumeration carries scopes that open inside loop, fold and apply bodies', () => {
  const ast = {
    kind: 'loop',
    type: 'int',
    init: { kind: 'lit', type: 'int', value: 0 },
    bound: { kind: 'lit', type: 'int', value: 2 },
    iVar: 'i0',
    accVar: 'acc0',
    body: {
      kind: 'arr_fold',
      type: 'int',
      array: { kind: 'arr_lit', type: 'intarray', elems: [{ kind: 'lit', type: 'int', value: 1 }] },
      init: { kind: 'var', type: 'int', name: 'acc0' },
      accVar: 'acc1',
      elVar: 'el1',
      body: {
        kind: 'apply',
        type: 'int',
        arg: { kind: 'var', type: 'int', name: 'el1' },
        fnVar: 'fn1',
        body: { kind: 'var', type: 'int', name: 'fn1' },
      },
    },
  };
  assert.equal(typeOf(ast), 'int');
  const entries = enumerate(ast);
  const byPath = new Map(entries.map(entry => [entry.path.map(String).join('.'), entry]));
  assert.equal(byPath.get('').scope.size, 0);
  assert.equal(byPath.get('init').scope.size, 0);
  assert.equal(byPath.get('body').scope.has('acc0'), true);
  assert.equal(byPath.get('body.init').scope.has('acc1'), false);
  assert.equal(byPath.get('body.body').scope.has('el1'), true);
  assert.equal(byPath.get('body.body.body').scope.has('fn1'), true);
  // A variable of the outer loop is not in scope in the fold's own init.
  const escaped = {
    kind: 'arr_fold',
    type: 'int',
    array: { kind: 'arr_lit', type: 'intarray', elems: [{ kind: 'lit', type: 'int', value: 1 }] },
    init: { kind: 'var', type: 'int', name: 'acc0' },
    accVar: 'acc1',
    elVar: 'el1',
    body: { kind: 'var', type: 'int', name: 'acc1' },
  };
  assert.throws(() => typeOf(escaped), /unbound variable acc0/);
});

test('mutators: every operator yields only validated, different mutants', () => {
  const { cases } = generateCases({ seed: 1214, count: 24, depth: 4 });
  const reached = new Set();
  for (const item of cases) {
    const donors = cases.filter(other => other !== item).slice(0, 4).map(other => other.ast);
    for (const name of OPERATORS) {
      for (let k = 0; k < 3; k += 1) {
        const rng = createRng((item.id + 1) * 7919 + k * 31 + name.length);
        const mutant = mutateWith(name, item.ast, item.type, item.inputs, rng, { donors });
        if (!mutant) continue;
        reached.add(name);
        assert.equal(typeOf(mutant.ast), item.type);
        assert.equal(isWellDefinedAst(mutant.ast), true);
        assert.notEqual(astHash(mutant.ast), astHash(item.ast));
        for (const input of item.inputs) {
          assert.doesNotThrow(() => evaluateExpr(mutant.ast, {}, input));
        }
        assert.deepEqual(mutant.ops, [name]);
      }
    }
  }
  assert.deepEqual([...reached].sort(), [...OPERATORS].sort(),
    'every operator must be reachable on the generated corpus');
});

test('mutators: mutateAst is deterministic and never returns an invalid mutant', () => {
  const { cases } = generateCases({ seed: 7, count: 16, depth: 4 });
  for (const item of cases) {
    const donors = cases.filter(other => other !== item).slice(0, 4).map(other => other.ast);
    for (let k = 0; k < 5; k += 1) {
      const first = mutateAst(item.ast, item.type, item.inputs,
        createRng(1000 + item.id * 13 + k), { steps: 2, donors });
      const second = mutateAst(item.ast, item.type, item.inputs,
        createRng(1000 + item.id * 13 + k), { steps: 2, donors });
      assert.deepEqual(first, second);
      if (!first) continue;
      assert.ok(first.ops.length >= 1 && first.ops.length <= 2);
      assert.equal(validateMutant(first.ast, item.type, item.inputs).ok, true);
    }
  }
});

test('mutators: validation rejects scope escapes and ill-defined mutants', () => {
  const inputs = [{ p_i: 1, p_b: true, p_d: 1.0, p_s: 'a' }];
  const escaped = {
    kind: 'int_bin',
    type: 'int',
    op: '+',
    left: { kind: 'lit', type: 'int', value: 1 },
    right: { kind: 'var', type: 'int', name: 'acc9' },
  };
  const result = validateMutant(escaped, 'int', inputs);
  assert.equal(result.ok, false);
  assert.match(result.reason, /^type: unbound variable/);

  const zeroDivisor = {
    kind: 'int_bin',
    type: 'int',
    op: '/',
    left: { kind: 'param', type: 'int', name: 'p_i' },
    right: { kind: 'lit', type: 'int', value: 0 },
  };
  assert.equal(validateMutant(zeroDivisor, 'int', inputs).ok, false);
  assert.equal(validateMutant(zeroDivisor, 'int', inputs).reason, 'ill_defined');

  const wrongType = { kind: 'lit', type: 'string', value: 'a' };
  assert.equal(validateMutant(wrongType, 'int', inputs).reason, 'type');
});

test('pipeline: parents get expression mutants that the model compiler verifies', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-expr-mutate-'));
  try {
    const options = {
      ...BASE,
      corpus: corpusDir,
      emi: true,
      feedback: true,
      interesting: true,
      runProgramHook: modelHook,
      measureHook: measureStub,
      replay: false,
    };
    const first = await run({ ...options, seed: 1214 });
    assert.equal(first.ok, true);
    assert.ok(loadInteresting(corpusDir).entries.length > 0);

    const second = await run({ ...options, seed: 1215, parents: 2, mutate: 3 });
    assert.equal(second.ok, true, JSON.stringify(second.failures.slice(0, 2)));
    assert.equal(second.parents.used, 2);
    assert.equal(second.parents.mutantsRequested, 6);
    assert.ok(second.parents.mutants > 0, 'expected at least one mutant');
    // One fresh case always stays: 8 - 1 - 2 parents leaves five slots.
    assert.ok(second.parents.mutants <= BASE.count - 1 - second.parents.used);
    const ops = Object.keys(second.parents.mutantOps);
    assert.ok(ops.length > 0);
    for (const op of ops) assert.ok(OPERATORS.includes(op));
    // count programs in total: fresh + parents + mutants.
    assert.equal(second.cases ?? BASE.count, BASE.count);
    assert.equal(second.feedback.measured, BASE.count);
    // Mutants that add features reach the queue like any other case.
    assert.equal(second.interesting.skipped, null);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('pipeline: mutate without parents does nothing', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-expr-mutate-none-'));
  try {
    const report = await run({
      ...BASE,
      seed: 3,
      corpus: corpusDir,
      emi: true,
      runProgramHook: modelHook,
      replay: false,
      mutate: 4,
    });
    assert.equal(report.ok, true);
    assert.equal(report.parents, null);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('emi: a dead array-typed branch is trapped, never poisoned with a literal', () => {
  const { cases } = generateCases({ seed: 1214, count: 24, depth: 4 });
  const item = cases.find(candidate =>
    enumerate(candidate.ast).some(entry => entry.node.kind === 'arr_lit' && entry.path.length > 0));
  assert.ok(item, 'expected a case with an array literal');
  const entry = enumerate(item.ast).find(candidate =>
    candidate.node.kind === 'arr_lit' && candidate.path.length > 0);
  // An `if` whose branches are arrays: legal for the type checker, and a dead
  // branch then has a type with no canonical value.  The branches are distinct
  // nodes; with the same node in both the shared-node rule applies instead.
  const arr = value => ({ kind: 'arr_lit', type: 'intarray', elems: [{ kind: 'lit', type: 'int', value }] });
  const wrapped = replaceAtPath(item.ast, entry.path, {
    kind: 'if',
    type: 'intarray',
    cond: { kind: 'param', type: 'bool', name: 'p_b' },
    then: arr(1),
    else: arr(2),
  });
  assert.equal(typeOf(wrapped), item.type);
  const shared = replaceAtPath(item.ast, entry.path, {
    kind: 'if',
    type: 'intarray',
    cond: { kind: 'param', type: 'bool', name: 'p_b' },
    then: entry.node,
    else: entry.node,
  });
  for (const variant of buildEmiVariants({ ...item, ast: shared }, { mode: 'auto' })) {
    // A branch shared with the live side is never poisoned, and nothing throws.
    assert.equal(variant.reason === 'no_dead_code' || variant.ok, true);
  }
  for (const mode of ['auto', 'trap', 'value']) {
    const variants = buildEmiVariants({ ...item, ast: wrapped }, { mode });
    variants.forEach((variant, j) => {
      assert.equal(variant.ok, true, `${mode} input ${j}: ${variant.reason}`);
      assert.doesNotThrow(() => evaluateExpr(variant.ast, {}, item.inputs[j]));
      const branches = [];
      const walk = node => {
        if (!node || typeof node !== 'object') return;
        if (node.kind === 'if' && node.type === 'intarray') {
          branches.push(node.then, node.else);
        }
        for (const key of ['left', 'right', 'arg', 'cond', 'then', 'else', 'array', 'index', 'init', 'bound', 'body']) {
          walk(node[key]);
        }
        if (Array.isArray(node.elems)) node.elems.forEach(walk);
      };
      walk(variant.ast);
      assert.ok(branches.length > 0, 'the array-typed if must survive in the variant');
      const traps = branches.filter(branch => branch.kind === 'trap');
      assert.equal(traps.length, 1, `${mode}: exactly one dead array branch is trapped`);
      assert.equal(traps[0].type, 'intarray');
    });
  }
});
