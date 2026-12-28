// Node test entry for the equivalence-modulo-inputs pilot.  These tests never
// invoke MoonBit: they pin the dead-code analysis, the poison guarantees, the
// "equivalent only modulo the chosen input" property and the emission protocol.
// The real-toolchain run is the emi_run.mjs entry point.

import test from 'node:test';
import assert from 'node:assert/strict';
import { astHash, isWellDefinedAst } from './ast.mjs';
import { buildProgram } from './emit.mjs';
import {
  buildEmiVariant,
  buildEmiVariants,
  buildFaultVariant,
  collectDead,
  summarizeEmi,
} from './emi.mjs';
import { generateCases } from './generator.mjs';
import { canonicalValue, evaluateExpr } from './interpreter.mjs';

const lit = (type, value) => ({ kind: 'lit', type, value });
const param = (type, name) => ({ kind: 'param', type, name });
const input = (over = {}) => ({ p_i: 3, p_b: true, p_d: 1.5, p_s: 'a', ...over });

test('observer reports dead branches without changing any value', () => {
  const { cases } = generateCases({ seed: 1214, count: 32, depth: 4 });
  let deadReports = 0;
  for (const item of cases) {
    for (const vector of item.inputs) {
      const plain = evaluateExpr(item.ast, {}, vector);
      let visited = 0;
      const observed = evaluateExpr(item.ast, {}, vector, {
        visited() { visited += 1; },
        skipped() { deadReports += 1; },
      });
      assert.deepEqual(observed, plain);
      assert.ok(visited > 0);
    }
  }
  assert.ok(deadReports > 0, 'expected at least one skipped subtree');
});

test('collectDead names the untaken branch of an if', () => {
  const ast = {
    kind: 'if',
    type: 'int',
    cond: param('bool', 'p_b'),
    then: lit('int', 1),
    else: lit('int', 2),
  };
  const whenTrue = collectDead(ast, input({ p_b: true }));
  assert.equal(whenTrue.value, 1);
  assert.equal(whenTrue.dead.size, 1);
  assert.ok(whenTrue.dead.has(ast.else));
  const whenFalse = collectDead(ast, input({ p_b: false }));
  assert.equal(whenFalse.value, 2);
  assert.equal(whenFalse.dead.size, 1);
  assert.ok(whenFalse.dead.has(ast.then));
});

test('collectDead reports short-circuited operands and a loop body that never runs', () => {
  const and = {
    kind: 'and',
    type: 'bool',
    left: param('bool', 'p_b'),
    right: param('bool', 'p_b'),
  };
  const short = collectDead(and, input({ p_b: false }));
  assert.equal(short.value, false);
  assert.equal(short.dead.size, 1);
  assert.ok(short.dead.has(and.right));
  const both = collectDead(and, input({ p_b: true }));
  assert.equal(both.dead.size, 0);

  const loop = {
    kind: 'loop',
    type: 'int',
    init: lit('int', 7),
    bound: param('int', 'p_i'),
    body: lit('int', 1),
    iVar: 'i0',
    accVar: 'acc0',
  };
  const zero = collectDead(loop, input({ p_i: 0 }));
  assert.equal(zero.value, 7);
  assert.equal(zero.dead.size, 1);
  assert.ok(zero.dead.has(loop.body));
  assert.equal(collectDead(loop, input({ p_i: 2 })).dead.size, 0);
});

test('a node shared between a live and a dead position is never poisoned', () => {
  const shared = lit('int', 5);
  const ast = {
    kind: 'if',
    type: 'int',
    cond: param('bool', 'p_b'),
    then: shared,
    else: shared,
  };
  const { dead, shared: sharedSet } = collectDead(ast, input({ p_b: true }));
  assert.equal(dead.size, 0);
  assert.equal(sharedSet.size, 1);
  const built = buildEmiVariant(ast, 'int', input({ p_b: true }));
  assert.equal(built.ok, false);
  assert.equal(built.reason, 'no_dead_code');
});

test('a variant is equivalent for its own input and not for another one', () => {
  const ast = {
    kind: 'if',
    type: 'int',
    cond: param('bool', 'p_b'),
    then: { kind: 'int_bin', type: 'int', op: '+', left: param('int', 'p_i'), right: lit('int', 1) },
    else: { kind: 'int_bin', type: 'int', op: '*', left: param('int', 'p_i'), right: lit('int', 2) },
  };
  const chosen = input({ p_b: true, p_i: 4 });
  const other = input({ p_b: false, p_i: 4 });
  for (const mode of ['auto', 'trap']) {
    const built = buildEmiVariant(ast, 'int', chosen, { mode });
    assert.equal(built.ok, true, `${mode}: ${built.reason}`);
    assert.equal(isWellDefinedAst(built.ast), true);
    // Equivalent modulo the chosen input.
    assert.equal(canonicalValue('int', evaluateExpr(built.ast, {}, chosen)), built.expected);
    assert.equal(built.expected, '5');
    if (mode === 'trap') {
      // Not equivalent in general: under another input the poison is live.
      assert.throws(() => evaluateExpr(built.ast, {}, other), /emi trap executed/);
    } else {
      // An expression or literal poison is only guaranteed to differ from the
      // live value of its own input, which the check above already covers.
      assert.ok(built.stats.exprPoison + built.stats.valuePoison === 1);
    }
  }
});

test('value poison differs from the live value for every scalar type', () => {
  const shapes = [
    ['int', param('int', 'p_i'), lit('int', 0), { p_i: 2147483647 }],
    ['bool', param('bool', 'p_b'), { kind: 'not', type: 'bool', arg: lit('bool', true) }, { p_b: true }],
    ['double', param('double', 'p_d'), lit('double', 0.0), { p_d: -0.5 }],
    ['string', param('string', 'p_s'), lit('string', ''), { p_s: 'x' }],
  ];
  for (const [type, then, otherwise, over] of shapes) {
    const ast = { kind: 'if', type, cond: param('bool', 'p_b'), then, else: otherwise };
    const vector = input({ p_b: true, ...over });
    const built = buildEmiVariant(ast, type, vector, { mode: 'value' });
    assert.equal(built.ok, true, `${type}: ${built.reason}`);
    assert.equal(built.stats.valuePoison, 1);
    assert.equal(built.stats.trapPoison, 0);
    const live = canonicalValue(type, evaluateExpr(then, {}, vector));
    const poisonNode = built.ast.else;
    assert.equal(poisonNode.kind, 'lit');
    assert.notEqual(canonicalValue(type, poisonNode.value), live);
    assert.equal(canonicalValue(type, evaluateExpr(built.ast, {}, vector)), live);
  }
});

test('dead code inside a repeated scope is poisoned with a trap in auto mode', () => {
  const ast = {
    kind: 'loop',
    type: 'int',
    init: lit('int', 0),
    bound: param('int', 'p_i'),
    iVar: 'i0',
    accVar: 'acc0',
    body: {
      kind: 'if',
      type: 'int',
      cond: param('bool', 'p_b'),
      then: lit('int', 1),
      else: lit('int', 2),
    },
  };
  const built = buildEmiVariant(ast, 'int', input({ p_i: 2, p_b: true }));
  assert.equal(built.ok, true, built.reason);
  assert.equal(built.stats.trapPoison, 1);
  assert.equal(built.stats.valuePoison, 0);
  assert.equal(built.ast.body.else.kind, 'trap');
  // The body returns 1 on both iterations, so the loop's value is 1.
  assert.equal(canonicalValue('int', evaluateExpr(built.ast, {}, input({ p_i: 2, p_b: true }))), '1');
  // With a different bound the body would run zero times and the poison would
  // still be dead; with the other branch selected it must abort.
  assert.throws(() => evaluateExpr(built.ast, {}, input({ p_i: 2, p_b: false })),
    /emi trap executed/);
});

test('generated variants are deterministic and self-certified', () => {
  const { cases } = generateCases({ seed: 1214, count: 64, depth: 4 });
  const first = cases.map(item => buildEmiVariants(item, { mode: 'auto' }));
  const second = cases.map(item => buildEmiVariants(item, { mode: 'auto' }));
  const summary = summarizeEmi(cases, first);
  assert.deepEqual(summarizeEmi(cases, second), summary);
  assert.equal(summary.inputs, 128);
  assert.ok(summary.variants > 0);
  assert.equal(summary.rejected, 0);
  cases.forEach((item, index) => {
    first[index].forEach((variant, j) => {
      if (!variant.ok) return;
      assert.equal(astHash(variant.ast), astHash(second[index][j].ast));
      assert.equal(isWellDefinedAst(variant.ast), true);
      assert.equal(
        canonicalValue(item.type, evaluateExpr(variant.ast, {}, item.inputs[j])),
        canonicalValue(item.type, evaluateExpr(item.ast, {}, item.inputs[j])),
      );
    });
  });
});

test('emission: E rows mirror R rows and traps carry their site tag', () => {
  const { cases } = generateCases({ seed: 7, count: 16, depth: 3 });
  cases.forEach(item => {
    item.emi = buildEmiVariants(item, { mode: 'auto' });
  });
  const built = buildProgram(cases);
  const rRows = built.expectedRows.filter(row => row.rowKind === 'R');
  const eRows = built.expectedRows.filter(row => row.rowKind === 'E');
  assert.ok(eRows.length > 0);
  for (const row of eRows) {
    const runtime = rRows.find(candidate =>
      candidate.caseId === row.caseId && candidate.inputIndex === row.inputIndex);
    assert.ok(runtime, `E row ${row.id} has no runtime counterpart`);
    assert.equal(row.payload, runtime.payload);
  }
  const variants = cases.flatMap(item => item.emi.filter(variant => variant.ok));
  assert.equal(eRows.length, variants.length);
  // The tag in the abort message identifies the poisoned site.
  const tagged = variants.filter(variant => variant.stats.trapPoison > 0);
  if (tagged.length > 0) {
    assert.match(built.source, /abort\("emi:\d+:[0-9a-f]{8}"\)/);
  }
  // Without variants the program is unchanged: no E row, no EMI function.
  const plain = generateCases({ seed: 7, count: 16, depth: 3 });
  const plainBuilt = buildProgram(plain.cases);
  assert.equal(plainBuilt.expectedRows.filter(row => row.rowKind === 'E').length, 0);
  assert.equal(plainBuilt.source.includes('_e_0('), false);
});

test('negative control: a fault variant aborts under its own input', () => {
  const { cases } = generateCases({ seed: 1214, count: 16, depth: 3 });
  let checked = 0;
  for (const item of cases) {
    const fault = buildFaultVariant(item.ast, item.type, item.inputs[0]);
    if (!fault.ok) continue;
    checked += 1;
    assert.equal(fault.fault, true);
    assert.equal(fault.expected,
      canonicalValue(item.type, evaluateExpr(item.ast, {}, item.inputs[0])));
    // The poisoned leaf is live, so evaluating the variant must abort.
    assert.throws(() => evaluateExpr(fault.ast, {}, item.inputs[0]), /emi trap executed: fault/);
  }
  assert.ok(checked > 0);
});

// --- Integrated pipeline (index.mjs) with a simulated compiler -------------

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindParams } from './ast.mjs';
import { transformInput } from './contexts.mjs';
import { loadCorpus } from './corpus.mjs';
import { run } from './index.mjs';
import { wrapInt32 } from './interpreter.mjs';

const BASE = {
  seed: 1214,
  count: 16,
  depth: 3,
  targets: ['js'],
  modes: ['debug'],
  skipToolchain: true,
};

function emptyResult(all, checks) {
  return {
    ok: all.length === 0,
    checks,
    expectedRows: checks,
    all,
    mismatches: all.filter(item => item.kind === 'value_mismatch'),
    missing: [],
    duplicate: [],
    malformed: [],
    unknown: [],
    stdout: '',
    stderr: '',
  };
}

function mismatch(row, observed) {
  return {
    kind: 'value_mismatch',
    id: row.id,
    caseId: row.caseId,
    rowKind: row.rowKind,
    inputIndex: row.inputIndex,
    type: row.type,
    expected: row.payload,
    observed,
  };
}

// A compiler that adds 1 to every int E row and is correct everywhere else.
function faultyProgram({ expectedRows }) {
  const all = [];
  for (const row of expectedRows) {
    const observed = row.rowKind === 'E' && row.type === 'int'
      ? String(wrapInt32(Number(row.payload) + 1))
      : row.payload;
    if (observed !== row.payload) all.push(mismatch(row, observed));
  }
  return emptyResult(all, expectedRows.length);
}

function faultySingle({ ast, type, inputs, caseId, inputIndex }) {
  const expected = canonicalValue(type, evaluateExpr(ast, {}, inputs[inputIndex]));
  const observed = type === 'int' ? String(wrapInt32(Number(expected) + 1)) : expected;
  const all = observed === expected ? [] : [mismatch({
    id: `${caseId}.E.${inputIndex}`,
    caseId: String(caseId),
    rowKind: 'E',
    inputIndex,
    type,
    payload: expected,
  }, observed)];
  return emptyResult(all, 1);
}

// A compiler that is exactly the independent interpreter: every row is
// recomputed from the AST, so any inconsistency in the emitted expectations
// shows up as a mismatch and any reachable trap aborts.
function modelProgram({ cases, expectedRows }) {
  const all = [];
  for (const row of expectedRows) {
    const item = cases.find(candidate => String(candidate.id) === row.caseId);
    let observed;
    try {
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
        const transformed = transformInput(row.rowKind, item.inputs[0]);
        observed = canonicalValue(item.type, evaluateExpr(item.ast, {}, transformed));
      }
    } catch (error) {
      return {
        ok: false,
        checks: 0,
        expectedRows: expectedRows.length,
        all: [],
        mismatches: [],
        missing: [],
        duplicate: [],
        malformed: [],
        unknown: [],
        stdout: '',
        stderr: `abort("emi:fault")\n${error.message}\n`,
        executionError: {
          kind: 'execution',
          config: { target: 'js', mode: 'debug' },
          message: 'moon exited 1',
          stdout: '',
          stderr: `abort("emi:fault")\n${error.message}\n`,
        },
      };
    }
    if (observed !== row.payload) all.push(mismatch(row, observed));
  }
  return emptyResult(all, expectedRows.length);
}

test('pipeline: a model compiler agrees with every emitted row, EMI rows included', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-emi-model-'));
  try {
    const report = await run({
      ...BASE,
      corpus: corpusDir,
      emi: true,
      runProgramHook: modelProgram,
      replay: false,
    });
    assert.equal(report.ok, true, JSON.stringify(report.failures.slice(0, 2)));
    assert.ok(report.emi.variants > 0);
    assert.equal(report.emiRows, report.emi.variants);
    assert.equal(report.emi.rejected, 0);
    assert.equal(report.minimized.length, 0);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('pipeline: an E-row mismatch minimizes the variant, verifies, saves, dedupes and replays', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-emi-e2e-'));
  try {
    const options = {
      ...BASE,
      corpus: corpusDir,
      emi: true,
      runProgramHook: faultyProgram,
      runSingleEmiHook: faultySingle,
      replayEntryHook: entry => ({
        all: faultySingle({
          ast: entry.ast,
          type: entry.type,
          inputs: entry.inputs,
          caseId: entry.caseId,
          inputIndex: entry.emi.inputIndex,
        }).all,
        executionError: null,
        stdout: '',
        stderr: '',
      }),
    };
    const first = await run(options);
    assert.equal(first.ok, false);
    assert.ok(first.emiRows > 0);
    assert.ok(first.minimized.length > 0, 'expected at least one minimized EMI entry');
    for (const item of first.minimized) {
      assert.equal(item.emi, true);
      assert.equal(item.signature.rowKind, 'E');
      assert.equal(item.saved, true);
      assert.equal(item.reproduced, true);
      assert.ok(item.minimizedSize <= item.originalSize);
    }
    const saved = loadCorpus(corpusDir);
    assert.equal(saved.entries.length, first.minimized.length);
    for (const entry of saved.entries) {
      assert.ok(entry.emiVariant, 'entry must keep the minimized variant');
      assert.equal(entry.emi.inputIndex >= 0, true);
      assert.ok(readFileSync(join(entry.dir, 'repro.mbt'), 'utf8').includes('fn main'));
      // The minimized variant is still equivalent modulo the input.
      const input = entry.inputs[entry.emi.inputIndex];
      assert.equal(
        canonicalValue(entry.type, evaluateExpr(entry.emiVariant, {}, input)),
        entry.emi.expected,
      );
    }
    const second = await run(options);
    assert.equal(second.ok, false);
    assert.ok(second.minimized.every(item => item.duplicate && !item.saved));
    assert.equal(second.corpus.saved.length, 0);
    assert.equal(second.history.reproduced, first.minimized.length);

    const resolved = await run({
      seed: 1214,
      replayOnly: true,
      corpus: corpusDir,
      skipToolchain: true,
      replayEntryHook: () => ({ all: [], executionError: null, stdout: '', stderr: '' }),
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.history.resolved, first.minimized.length);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('pipeline: an executed trap is classified emi_trap, saved as evidence and replayed', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-emi-trap-'));
  try {
    const trapHook = () => ({
      ok: false,
      checks: 0,
      expectedRows: 0,
      all: [],
      mismatches: [],
      missing: [],
      duplicate: [],
      malformed: [],
      unknown: [],
      stdout: 'X 0 R 0 1\n',
      stderr: 'emi:1:deadbeef\nRuntimeError: unreachable\n',
      executionError: {
        kind: 'execution',
        config: { target: 'js', mode: 'debug' },
        message: 'moon exited 1',
        stdout: 'X 0 R 0 1\n',
        stderr: 'emi:1:deadbeef\nRuntimeError: unreachable\n',
      },
    });
    const report = await run({
      ...BASE,
      corpus: corpusDir,
      emi: true,
      poison: 'trap',
      runProgramHook: trapHook,
      replay: false,
    });
    assert.equal(report.ok, false);
    const failure = report.failures.find(item => item.kind === 'emi_trap');
    assert.ok(failure, 'expected an emi_trap failure');
    assert.equal(failure.classification, 'emi_trap');
    assert.equal(failure.emiTag, '1');
    assert.equal(report.executionEvidence.length, 1);
    assert.equal(report.executionEvidence[0].saved, true);

    const replayed = await run({
      seed: 1214,
      replayOnly: true,
      corpus: corpusDir,
      skipToolchain: true,
      replayEntryHook: trapHook,
    });
    assert.equal(replayed.history.reproduced, 1);

    const resolved = await run({
      seed: 1214,
      replayOnly: true,
      corpus: corpusDir,
      skipToolchain: true,
      replayEntryHook: () => ({ all: [], executionError: null, stdout: '', stderr: '' }),
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.history.resolved, 1);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('pipeline: the injected fault fails a model compiler run', async () => {
  const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-emi-fault-'));
  try {
    const report = await run({
      ...BASE,
      corpus: corpusDir,
      emi: true,
      injectFault: 'auto',
      runProgramHook: modelProgram,
      replay: false,
    });
    assert.equal(report.ok, false);
    assert.ok(report.emi.injected, 'the injection must be recorded');
    assert.ok(report.failures.some(item => item.kind === 'emi_trap'),
      JSON.stringify(report.failures.slice(0, 2)));
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('auto mode poisons unique contexts with an expression that differs from the live value', () => {
  const shapes = [
    ['int', param('int', 'p_i'), lit('int', 0), { p_i: 2147483647 }],
    ['bool', param('bool', 'p_b'), { kind: 'not', type: 'bool', arg: lit('bool', true) }, { p_b: true }],
    ['double', param('double', 'p_d'), lit('double', 0.0), { p_d: -0.5 }],
    ['string', param('string', 'p_s'), lit('string', ''), { p_s: 'x' }],
  ];
  let exprPoison = 0;
  for (const [type, then, otherwise, over] of shapes) {
    for (const extra of [0, 1, 2, 3]) {
      const ast = { kind: 'if', type, cond: param('bool', 'p_b'), then, else: otherwise };
      const vector = input({ p_b: true, p_s: `x${extra}`, ...over });
      const built = buildEmiVariant(ast, type, vector, { mode: 'auto' });
      assert.equal(built.ok, true, `${type}: ${built.reason}`);
      assert.equal(built.stats.trapPoison, 0);
      assert.equal(built.stats.exprPoison + built.stats.valuePoison, 1);
      const live = canonicalValue(type, evaluateExpr(then, {}, vector));
      const poisonNode = built.ast.else;
      if (built.stats.exprPoison === 1) {
        exprPoison += 1;
        // The generator may also return a leaf; it is still never a trap.
        assert.notEqual(poisonNode.kind, 'trap');
        assert.equal(isWellDefinedAst(poisonNode), true);
      }
      // Whichever poison was used, executing it would not reproduce the live
      // value, and the variant is still equivalent for its own input.
      assert.notEqual(canonicalValue(type, evaluateExpr(poisonNode, {}, vector)), live);
      assert.equal(canonicalValue(type, evaluateExpr(built.ast, {}, vector)), live);
    }
  }
  assert.ok(exprPoison > 0, 'expected at least one expression poison');
});

test('expression poison is deterministic and may read the runtime parameters', () => {
  const { cases } = generateCases({ seed: 1214, count: 32, depth: 4 });
  let withParams = 0;
  let total = 0;
  for (const item of cases) {
    for (const [j, vector] of item.inputs.entries()) {
      const first = buildEmiVariant(item.ast, item.type, vector, { mode: 'auto' });
      const second = buildEmiVariant(item.ast, item.type, vector, { mode: 'auto' });
      assert.equal(first.ok, second.ok);
      if (!first.ok) continue;
      assert.equal(astHash(first.ast), astHash(second.ast));
      total += first.stats.exprPoison;
      const text = JSON.stringify(first.ast);
      if (first.stats.exprPoison > 0 && /"kind":"param"/.test(text)) withParams += 1;
      assert.equal(canonicalValue(item.type, evaluateExpr(first.ast, {}, vector)),
        canonicalValue(item.type, evaluateExpr(item.ast, {}, vector)));
      assert.equal(j >= 0, true);
    }
  }
  assert.ok(total > 0);
  assert.ok(withParams > 0, 'expected poison that reads parameters');
});
