// Automated negative and model self-tests. No MoonBit invocation is required;
// simulated compiler faults validate reduction, dedupe, replay and history.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  astHash,
  astSize,
  bindParams,
  featuresOf,
  hasParam,
  isWellDefinedAst,
  SCALAR_TYPES,
  shrinkCandidates,
} from './ast.mjs';
import {
  CONTEXT_KINDS,
  transformInput,
} from './contexts.mjs';
import {
  corpusEntryId,
  loadCorpus,
  reproduceEntry,
  saveCorpusEntry,
} from './corpus.mjs';
import { buildProgram, emitStringLiteral } from './emit.mjs';
import {
  checkGenerationLimits,
  GENERATION_LIMITS,
  generateCases,
} from './generator.mjs';
import {
  canonicalValue,
  doubleBitsHex,
  encodeUtf16,
  evaluateExpr,
  loopBound,
  wrapInt32,
} from './interpreter.mjs';
import {
  failureSignature,
  firstFailure,
  minimizeAst,
  runHasSignature,
  signatureKey,
} from './minimize.mjs';
import {
  classifyExecutionError,
  compareProgramOutput,
} from './runner.mjs';
import { run as runIndex } from './index.mjs';

const intLit = value => ({ kind: 'lit', type: 'int', value });
const boolLit = value => ({ kind: 'lit', type: 'bool', value });
const doubleLit = value => ({ kind: 'lit', type: 'double', value });
const stringLit = value => ({ kind: 'lit', type: 'string', value });
const param = type => ({ kind: 'param', type, name: { int: 'p_i', bool: 'p_b', double: 'p_d', string: 'p_s' }[type] });

function sampleInput(overrides = {}) {
  return {
    p_i: 10,
    p_b: true,
    p_d: 1.5,
    p_d_token: '1.5',
    p_s: 'a',
    ...overrides,
  };
}

function hasIntPlus(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.kind === 'int_bin' && node.op === '+') return true;
  for (const key of ['left', 'right', 'arg', 'cond', 'then', 'else', 'array',
    'index', 'init', 'bound', 'body']) {
    if (node[key] && hasIntPlus(node[key])) return true;
  }
  if (Array.isArray(node.elems) && node.elems.some(hasIntPlus)) return true;
  return false;
}

// Simulated faulty compiler: int runtime expressions containing both a
// parameter and an addition return expected+delta (mod 2^32). Const rows have
// parameters folded away, so they do not trigger the simulated bug.
// contextFault restricts the simulated error to one context row kind.
function simulateRun(ast, inputs, type, caseId, options = {}) {
  const {
    fault = 'add1',
    contextFault = null,
    includeContexts = true,
  } = options;
  const failures = [];
  const constAst = bindParams(ast, inputs[0]);
  const constExpected = canonicalValue(type, evaluateExpr(constAst, {}, inputs[0]));
  // Const row is always correct in this simulation.
  void constExpected;
  const triggers = type === 'int' && hasParam(ast) && hasIntPlus(ast);

  const mutate = (rowKind, expected) => {
    if (!triggers) return expected;
    if (contextFault !== null && rowKind !== contextFault) return expected;
    if (fault === 'add1') return String(wrapInt32(Number(expected) + 1));
    if (fault === 'add2') return String(wrapInt32(Number(expected) + 2));
    return expected;
  };

  const pushMismatch = (rowKind, inputIndex, expected, observed) => {
    if (observed === expected) return;
    failures.push({
      kind: 'value_mismatch',
      id: `${caseId}.${rowKind}.${inputIndex}`,
      caseId: String(caseId),
      rowKind,
      inputIndex,
      type,
      expected,
      observed,
    });
  };

  for (let j = 0; j < inputs.length; j++) {
    const expected = canonicalValue(type, evaluateExpr(ast, {}, inputs[j]));
    const observed = mutate('R', expected);
    pushMismatch('R', j, expected, observed);
  }
  if (includeContexts) {
    for (const kind of CONTEXT_KINDS) {
      const transformed = transformInput(kind, inputs[0]);
      const expected = canonicalValue(type, evaluateExpr(ast, {}, transformed));
      const observed = mutate(kind, expected);
      pushMismatch(kind, 0, expected, observed);
    }
  }
  return {
    ok: failures.length === 0,
    checks: 1 + inputs.length + (includeContexts ? CONTEXT_KINDS.length : 0),
    all: failures,
    mismatches: failures,
    missing: [],
    duplicate: [],
    malformed: [],
    unknown: [],
    stdout: '',
  };
}

function expectedLine(caseId, rowKind, inputIndex, payload) {
  return `X ${caseId} ${rowKind} ${inputIndex} ${payload}`;
}

export async function runSelfTests() {
  let checks = 0;
  const cases = [];
  const ok = (condition, message) => {
    checks += 1;
    assert.ok(condition, message);
  };
  const eq = (actual, expected, message) => {
    checks += 1;
    assert.deepEqual(actual, expected, message);
  };

  // 1. Seeded deterministic, typed, bounded generation.
  {
    const first = generateCases({ seed: 20261218, count: 10, depth: 3 });
    const second = generateCases({ seed: 20261218, count: 10, depth: 3 });
    const other = generateCases({ seed: 20261219, count: 10, depth: 3 });
    eq(first.cases.map(c => c.ast), second.cases.map(c => c.ast),
      'same seed must reproduce identical ASTs');
    ok(astHash(first.cases[0].ast) !== astHash(other.cases[0].ast),
      'different seed should change generated AST');
    const types = new Set(first.cases.map(c => c.type));
    for (const type of SCALAR_TYPES) ok(types.has(type), `missing type ${type}`);
    const features = new Set();
    for (const item of first.cases) {
      ok(hasParam(item.ast), `case ${item.id} must reference runtime input`);
      for (const feature of featuresOf(item.ast)) features.add(feature);
      for (const input of item.inputs) {
        const value = evaluateExpr(item.ast, {}, input);
        if (item.type === 'int') {
          ok(typeof value === 'number' && Number.isInteger(value) &&
            value >= -2147483648 && value <= 2147483647,
          `int result out of range in case ${item.id}`);
        } else if (item.type === 'bool') {
          ok(typeof value === 'boolean', `bool result type in case ${item.id}`);
        } else if (item.type === 'double') {
          ok(typeof value === 'number', `double result type in case ${item.id}`);
        } else {
          ok(typeof value === 'string', `string result type in case ${item.id}`);
        }
      }
      const constValue = evaluateExpr(item.constAst, {}, item.inputs[0]);
      const runtimeValue = evaluateExpr(item.ast, {}, item.inputs[0]);
      eq(canonicalValue(item.type, constValue),
        canonicalValue(item.type, runtimeValue),
        `constant binding mismatch in case ${item.id}`);
      ok(astSize(item.ast) > 0 && astSize(item.ast) < 500,
        `AST size not bounded in case ${item.id}`);
    }
    for (const feature of ['array', 'closure', 'generic', 'loop', 'param']) {
      ok(features.has(feature), `generation did not cover ${feature}`);
    }
    const shallow = generateCases({ seed: 5, count: 4, depth: 1 });
    ok(shallow.cases.every(item => astSize(item.ast) > 0),
      'depth=1 generation should still produce valid expressions');
    ok(checkGenerationLimits({ count: 64, depth: 4 }).ok,
      'required acceptance shape must be inside limits');
    const tooMany = checkGenerationLimits({ count: GENERATION_LIMITS.count + 1, depth: 3 });
    ok(!tooMany.ok && tooMany.field === 'count',
      'count above limit must be rejected');
    const tooDeep = checkGenerationLimits({ count: 4, depth: GENERATION_LIMITS.depth + 1 });
    ok(!tooDeep.ok && tooDeep.field === 'depth',
      'depth above limit must be rejected');
    for (const bad of [0, -1, 1.5, 'x']) {
      ok(!checkGenerationLimits({ count: bad, depth: 3 }).ok,
        `invalid count ${String(bad)} must be rejected`);
    }
    let threw = false;
    try { generateCases({ seed: 1, count: 100000, depth: 3 }); } catch { threw = true; }
    ok(threw, 'extreme count must be rejected before generation');
    const deepBounded = generateCases({ seed: 1214, count: 2, depth: GENERATION_LIMITS.depth });
    ok(deepBounded.cases.every(item =>
      astSize(item.ast) <= GENERATION_LIMITS.nodesPerCase * 3),
      'node budget must bound deep AST size');
    const limitedCount = await runIndex({ count: 100000, skipToolchain: true });
    ok(!limitedCount.ok && limitedCount.checks === 0 &&
      limitedCount.failures[0].kind === 'limit' &&
      limitedCount.failures[0].field === 'count',
      'run() must report extreme count as a limit failure without building');
    const limitedDepth = await runIndex({ depth: 100000, skipToolchain: true });
    ok(!limitedDepth.ok && limitedDepth.failures[0].kind === 'limit' &&
      limitedDepth.failures[0].field === 'depth',
      'run() must report extreme depth as a limit failure without building');
    cases.push('deterministic-typed-bounded-generation');
  }

  // 2. Independent interpreter language-contract checks.
  {
    const ev = (node) => evaluateExpr(node, {}, sampleInput());
    eq(ev({ kind: 'int_bin', type: 'int', op: '+', left: intLit(2147483647), right: intLit(1) }),
      -2147483648, 'Int32 addition must wrap');
    eq(ev({ kind: 'int_bin', type: 'int', op: '/', left: intLit(-7), right: intLit(2) }),
      -3, 'division truncates toward zero');
    eq(ev({ kind: 'int_bin', type: 'int', op: '%', left: intLit(-7), right: intLit(2) }),
      -1, 'remainder has dividend sign');
    eq(ev({ kind: 'int_bin', type: 'int', op: '<<', left: intLit(1), right: intLit(33) }),
      2, 'shift count masks to low 5 bits');
    eq(ev({ kind: 'int_bin', type: 'int', op: '>>', left: intLit(-8), right: intLit(1) }),
      -4, 'right shift is arithmetic');
    eq(ev({ kind: 'int_neg', type: 'int', arg: intLit(-2147483648) }),
      -2147483648, 'negating min wraps');
    eq(loopBound(-7), 2, 'loop bound uses abs(x % 5)');
    eq(ev({ kind: 'int_bin', type: 'int', op: '%', left: intLit(-7), right: intLit(-2) }),
      -1, 'negative divisor keeps dividend sign remainder');
    eq(canonicalValue('double', -0), '8000000000000000', 'negative zero bits');
    eq(doubleBitsHex(1.5), '3ff8000000000000', 'binary64 bits');
    eq(canonicalValue('double', NaN), 'nan', 'NaN compared by category');
    eq(encodeUtf16('A\u{1F642}'), '3:0041d83dde42', 'UTF-16 units');

    const arr = { kind: 'arr_lit', type: 'intarray', elems: [intLit(4), intLit(9), intLit(16)] };
    eq(ev({ kind: 'arr_at', type: 'int', array: arr, index: intLit(-1) }), 16,
      'negative array index wraps');
    eq(ev({ kind: 'arr_len', type: 'int', array: arr }), 3, 'array length');
    const fold = {
      kind: 'arr_fold', type: 'int', array: arr,
      init: intLit(1),
      accVar: 'acc0', elVar: 'el0',
      body: {
        kind: 'int_bin', type: 'int', op: '+',
        left: { kind: 'var', type: 'int', name: 'acc0' },
        right: { kind: 'var', type: 'int', name: 'el0' },
      },
    };
    eq(ev(fold), 30, 'array fold runs loop and closure body');
    const apply = {
      kind: 'apply', type: 'int', fnVar: 'fn0',
      arg: intLit(41),
      body: {
        kind: 'int_bin', type: 'int', op: '+',
        left: { kind: 'var', type: 'int', name: 'fn0' },
        right: intLit(1),
      },
    };
    eq(ev(apply), 42, 'generic apply invokes closure');
    const loop = {
      kind: 'loop', type: 'int', init: intLit(0), bound: intLit(3),
      iVar: 'i0', accVar: 'acc1',
      body: {
        kind: 'int_bin', type: 'int', op: '+',
        left: { kind: 'var', type: 'int', name: 'acc1' },
        right: { kind: 'var', type: 'int', name: 'i0' },
      },
    };
    eq(ev(loop), 3, 'bounded loop accumulator');
    eq(ev({ kind: 'cmp', type: 'bool', operandType: 'double', op: 'lt',
      left: doubleLit(1.5), right: param('double') }), false, 'double comparison');
    eq(ev({ kind: 'concat', type: 'string', left: stringLit('x'), right: param('string') }),
      'xa', 'string concatenation');
    eq(ev({ kind: 'str_len', type: 'int', arg: stringLit('A\u{1F642}') }), 3,
      'string length is UTF-16 code units');
    cases.push('independent-interpreter-contract');
  }

  // 3. Emitter protocol and escaping checks.
  {
    const item = {
      id: 7,
      type: 'string',
      ast: {
        kind: 'concat', type: 'string',
        left: param('string'),
        right: stringLit('x\n\u{1F642}'),
      },
      inputs: [sampleInput({ p_s: 'ab' }), sampleInput({ p_s: 'cd', p_i: 3 })],
    };
    const built = buildProgram([item]);
    ok(built.source.includes('@env.args()'), 'source must read runtime args');
    ok(built.source.includes('@@MBT_EXPR_ARGS@@'), 'source must use args marker');
    ok(built.source.includes('case_0(p_i : Int32, p_b : Bool, p_d : Double, p_s : String)'),
      'runtime function signature');
    ok(built.argTokens.length === item.inputs.length * 4, 'four tokens per runtime input');
    ok(built.expectedRows.length === 1 + item.inputs.length + CONTEXT_KINDS.length,
      'one const row, runtime rows, and representative context rows');
    for (const kind of CONTEXT_KINDS) {
      const row = built.expectedRows.find(candidate =>
        candidate.caseId === String(item.id) && candidate.rowKind === kind);
      ok(row, `context row ${kind} must exist`);
      const transformed = transformInput(kind, item.inputs[0]);
      eq(row.payload,
        canonicalValue(item.type, evaluateExpr(item.ast, {}, transformed)),
        `context row ${kind} must use transformed runtime input`);
    }
    ok(built.source.includes('fn ctx_array('), 'array context helper must be emitted');
    ok(built.source.includes('fn ctx_capture('), 'closure context helper must be emitted');
    ok(built.source.includes('fn ctx_generic('), 'generic context helper must be emitted');
    ok(built.source.includes('fn ctx_loop('), 'loop context helper must be emitted');
    ok(built.source.includes(`println("X ${item.id} A 0 `), 'array context row ID');
    ok(built.source.includes(`println("X ${item.id} F 0 `), 'closure context row ID');
    ok(built.source.includes(`println("X ${item.id} G 0 `), 'generic context row ID');
    ok(built.source.includes(`println("X ${item.id} L 0 `), 'loop context row ID');
    const noContext = buildProgram([item], { contextCases: 0 });
    eq(noContext.expectedRows.length, 1 + item.inputs.length,
      'contextCases=0 must omit representative context rows');
    ok(!noContext.source.includes('= ctx_array(') &&
      !noContext.source.includes(`println("X ${item.id} A 0 `),
    'contextCases=0 must avoid emitting context call sites');

    const arrBase = sampleInput({ p_i: 1, p_b: true, p_d: 1.5, p_s: 'a' });
    const arrTransformed = transformInput('A', arrBase);
    eq(arrTransformed.p_i, 2, 'array context uses runtime index 1');
    eq(arrTransformed.p_b, false, 'array context selects flipped bool');
    eq(arrTransformed.p_d, -1.5, 'array context selects negated double');
    eq(arrTransformed.p_s, 'a!', 'array context appends marker string');
    const loopTransformed = transformInput('L', sampleInput({
      p_i: -7, p_b: true, p_d: 1.5, p_s: 'a',
    }));
    eq(loopBound(-7), 2, 'loop context selector bound');
    eq(loopTransformed.p_i, -5, 'loop context increments int');
    eq(loopTransformed.p_b, true, 'loop context toggles bool twice');
    eq(loopTransformed.p_d, 3.5, 'loop context increments double twice');
    eq(loopTransformed.p_s, 'a!!', 'loop context appends twice');

    const subset = generateCases({ seed: 11, count: 8, depth: 2 });
    const subsetBuilt = buildProgram(subset.cases);
    const subsetContextRows = subsetBuilt.expectedRows.filter(row =>
      CONTEXT_KINDS.includes(row.rowKind));
    eq(subsetContextRows.length, CONTEXT_KINDS.length * 4,
      'only the first four representative ASTs get context rows');
    for (const caseId of ['0', '1', '2', '3']) {
      for (const kind of CONTEXT_KINDS) {
        ok(subsetBuilt.expectedRows.some(row =>
          row.caseId === caseId && row.rowKind === kind && row.inputIndex === 0),
        `representative case ${caseId} missing context ${kind}`);
      }
    }
    for (const caseId of ['4', '5', '6', '7']) {
      ok(!subsetBuilt.expectedRows.some(row =>
        row.caseId === caseId && CONTEXT_KINDS.includes(row.rowKind)),
      `non-representative case ${caseId} must not add context rows`);
    }
    const twoContexts = buildProgram(subset.cases, { contextCases: 2 });
    eq(twoContexts.expectedRows.filter(row =>
      CONTEXT_KINDS.includes(row.rowKind)).length, CONTEXT_KINDS.length * 2,
    'contextCases=2 must cover exactly two leading ASTs');
    ok(!emitStringLiteral('x\n\u{1F642}').includes('\n'),
      'string literal emission must escape newlines');
    ok(emitStringLiteral('\u{1F642}').includes('\\u{1F642}'),
      'non-BMP literal should be escaped');
    cases.push('emitter-runtime-protocol');
  }

  // 4. Simulated fault: reduction must preserve signature, replay, and resolve.
  {
    const ast = {
      kind: 'if',
      type: 'int',
      cond: {
        kind: 'cmp', type: 'bool', operandType: 'int', op: 'gt',
        left: param('int'), right: intLit(5),
      },
      then: {
        kind: 'int_bin', type: 'int', op: '*',
        left: {
          kind: 'int_bin', type: 'int', op: '+',
          left: param('int'), right: intLit(3),
        },
        right: intLit(2),
      },
      else: {
        kind: 'int_bin', type: 'int', op: '-',
        left: param('int'), right: intLit(1),
      },
    };
    const inputs = [sampleInput({ p_i: 10 }), sampleInput({ p_i: 2 })];
    const originalRun = simulateRun(ast, inputs, 'int', '0', { fault: 'add1' });
    const first = firstFailure(originalRun, 'int');
    ok(first !== null, 'simulated fault must produce a failure');
    const targetSignature = first.signature;
    eq(targetSignature.kind, 'value_mismatch', 'simulated failure kind');
    eq(targetSignature.delta, '1', 'simulated int error delta');

    const executeWithFault = async candidate =>
      simulateRun(candidate, inputs, 'int', '0', { fault: 'add1' });
    const reduced = await minimizeAst({
      ast,
      resultType: 'int',
      targetSignature,
      execute: executeWithFault,
      maxSteps: 80,
      maxEvaluations: 240,
    });
    ok(reduced.size < astSize(ast), 'reducer must shrink the AST');
    ok(reduced.ast.kind === 'int_bin' && reduced.ast.op === '+',
      'minimal repro should keep the faulty addition');
    ok(hasParam(reduced.ast), 'minimal repro should retain runtime parameter');
    const replayRun = await executeWithFault(reduced.ast);
    ok(runHasSignature(replayRun, targetSignature, 'int'),
      'minimized AST must reproduce the same failure signature');
    eq(signatureKey(failureSignature(firstFailure(replayRun, 'int').failure, 'int')),
      signatureKey(targetSignature), 'replay signature key must match');
    const fixedRun = simulateRun(reduced.ast, inputs, 'int', '0', { fault: 'none' });
    ok(fixedRun.all.length === 0, 'disabled simulated fault should resolve');

    // Each context row kind has its own ID and must survive reduction/replay.
    for (const kind of CONTEXT_KINDS) {
      const contextRun = simulateRun(ast, inputs, 'int', '0', { contextFault: kind });
      const contextFailure = contextRun.all.find(item => item.rowKind === kind);
      ok(contextFailure, `context ${kind} must have an observable failure row`);
      eq(contextFailure.id, `0.${kind}.0`, `context ${kind} row ID`);
      const contextSig = failureSignature(contextFailure, 'int');
      const executeContext = async candidate =>
        simulateRun(candidate, inputs, 'int', '0', { contextFault: kind });
      const reducedContext = await minimizeAst({
        ast,
        resultType: 'int',
        targetSignature: contextSig,
        execute: executeContext,
        maxSteps: 80,
        maxEvaluations: 240,
      });
      ok(reducedContext.size < astSize(ast),
        `context ${kind} reducer must shrink the AST`);
      ok(hasParam(reducedContext.ast) && hasIntPlus(reducedContext.ast),
        `context ${kind} minimal repro keeps runtime fault`);
      const contextReplay = await executeContext(reducedContext.ast);
      ok(runHasSignature(contextReplay, contextSig, 'int'),
        `context ${kind} replay must keep the same failure signature`);
      const replayFailure = contextReplay.all.find(item =>
        signatureKey(failureSignature(item, 'int')) === signatureKey(contextSig));
      ok(replayFailure && replayFailure.id === `0.${kind}.0`,
        `context ${kind} replay must keep its row ID`);
      const contextFixed = simulateRun(reducedContext.ast, inputs, 'int', '0',
        { fault: 'none' });
      ok(contextFixed.all.length === 0,
        `context ${kind} disabled fault should resolve`);
    }
    cases.push('simulated-fault-reduction-replay');
  }

  // 5. Corpus save, dedupe, historical replay statuses.
  {
    const ast = {
      kind: 'int_bin', type: 'int', op: '+',
      left: param('int'), right: intLit(0),
    };
    const inputs = [sampleInput({ p_i: 10 }), sampleInput({ p_i: 2 })];
    const sim = simulateRun(ast, inputs, 'int', '0', { fault: 'add1' });
    const first = firstFailure(sim, 'int');
    const signature = first.signature;
    const id = corpusEntryId({ signature, type: 'int', ast, inputs });
    eq(id, corpusEntryId({ signature, type: 'int', ast, inputs }),
      'corpus id must be deterministic');
    ok(id !== corpusEntryId({
      signature, type: 'int', ast, inputs: [inputs[0]],
    }), 'corpus id includes runtime inputs');

    const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-expr-selftest-'));
    try {
      const entry = {
        version: 1,
        id,
        caseId: '0',
        type: 'int',
        inputs,
        ast,
        signature,
        failure: plain(first.failure),
        config: { target: 'sim', mode: 'debug' },
        argTokens: [],
        expectedRows: [],
      };
      const built = buildProgram([{ id: '0', type: 'int', ast, inputs }]);
      entry.expectedRows = built.expectedRows;
      entry.argTokens = built.argTokens;
      const saved = saveCorpusEntry({
        corpusDir,
        id,
        entry,
        source: built.source,
        originalSource: built.source,
        expectedText: built.expectedRows
          .map(row => expectedLine(row.caseId, row.rowKind, row.inputIndex, row.payload))
          .join('\n') + '\n',
        observedText: expectedLine('0', 'R', 0, String(11)) + '\n',
        originalObservedText: expectedLine('0', 'R', 0, String(11)) + '\n',
      });
      ok(saved.saved && !saved.duplicate, 'first save must create corpus entry');
      for (const name of ['case.json', 'repro.mbt',
        'expected.txt', 'observed.txt', 'moon.mod', 'moon.pkg']) {
        ok(readFileSync(join(saved.path, name), 'utf8').length > 0,
          `missing saved artifact ${name}`);
      }
      ok(readFileSync(join(saved.path, 'original', 'original.mbt'), 'utf8').length > 0,
        'missing saved artifact original/original.mbt');
      const duplicate = saveCorpusEntry({
        corpusDir, id, entry, source: built.source,
      });
      ok(!duplicate.saved && duplicate.duplicate,
        'second save with same id must be deduplicated');
      const loaded = loadCorpus(corpusDir);
      eq(loaded.entries.length, 1, 'one corpus entry loaded');
      eq(loaded.errors.length, 0, 'corpus load must not error');
      eq(loaded.entries[0].ast, ast, 'saved AST round-trips');

      const reproduced = reproduceEntry(loaded.entries[0], {
        runEntry: item => simulateRun(item.ast, item.inputs, item.type, item.caseId,
          { fault: 'add1' }),
      });
      eq(reproduced.status, 'reproduced', 'fault replay must reproduce history');
      const resolved = reproduceEntry(loaded.entries[0], {
        runEntry: item => simulateRun(item.ast, item.inputs, item.type, item.caseId,
          { fault: 'none' }),
      });
      eq(resolved.status, 'resolved', 'fixed replay must report resolved');
      const changed = reproduceEntry(loaded.entries[0], {
        runEntry: item => simulateRun(item.ast, item.inputs, item.type, item.caseId,
          { fault: 'add2' }),
      });
      eq(changed.status, 'changed', 'different error signature must report changed');
    } finally {
      rmSync(corpusDir, { recursive: true, force: true });
    }
    cases.push('corpus-dedupe-save-reproduce-history');
  }

  // 6. End-to-end simulated failure pipeline: minimize, save, dedupe, history.
  {
    const simulateProgramCases = ({ cases: generatedCases }) => {
      const all = [];
      let totalChecks = 0;
      const contextCases = Math.min(4, generatedCases.length);
      for (let index = 0; index < generatedCases.length; index++) {
        const item = generatedCases[index];
        const result = simulateRun(item.ast, item.inputs, item.type,
          String(item.id), {
            fault: 'add1',
            includeContexts: index < contextCases,
          });
        totalChecks += result.checks;
        all.push(...result.all);
      }
      return {
        ok: all.length === 0,
        checks: totalChecks,
        expectedRows: totalChecks,
        all,
        mismatches: all,
        missing: [],
        duplicate: [],
        malformed: [],
        unknown: [],
        stdout: '',
        stderr: '',
      };
    };
    const simulateSingle = ({ ast: candidate, type, inputs, caseId }) =>
      simulateRun(candidate, inputs, type, caseId, { fault: 'add1' });
    const replayFault = fault => entry =>
      simulateRun(entry.ast, entry.inputs, entry.type, entry.caseId, { fault });
    const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-expr-e2e-'));
    try {
      const baseOptions = {
        seed: 2,
        count: 16,
        depth: 3,
        targets: ['js'],
        modes: ['debug'],
        corpus: corpusDir,
        skipToolchain: true,
        runProgramHook: simulateProgramCases,
        runSingleHook: simulateSingle,
        replayEntryHook: replayFault('add1'),
      };
      const first = await runIndex(baseOptions);
      ok(!first.ok && first.minimized.length > 0,
        'simulated fault must fail and produce minimized entries');
      ok(first.minimized.every(item => item.saved && item.reproduced &&
        item.minimizedSize < item.originalSize),
      'every minimized entry must shrink, reproduce, and be saved');
      const firstSaved = first.minimized.map(item => item.id);
      const loaded = loadCorpus(corpusDir);
      eq(loaded.entries.length, firstSaved.length,
        'saved entries must be loadable from corpus directory');
      ok(loaded.entries.every(entry =>
        readFileSync(join(entry.dir, 'repro.mbt'), 'utf8').includes('fn main')),
      'each saved entry must contain runnable repro source');

      const second = await runIndex(baseOptions);
      ok(!second.ok, 'historical failing entry must keep run failing');
      ok(second.minimized.length > 0 &&
        second.minimized.every(item => item.duplicate && !item.saved),
      'repeated failure must be deduplicated');
      eq(second.corpus.saved.length, 0, 'second run must save no new entries');
      ok(second.history && second.history.reproduced === firstSaved.length,
        'history must replay every saved failure as reproduced');
      ok(second.failures.some(item => item.kind === 'historical_failure'),
        'history reproduction must appear in failures');

      const resolved = await runIndex({
        seed: 2,
        replayOnly: true,
        corpus: corpusDir,
        skipToolchain: true,
        replayEntryHook: replayFault('none'),
      });
      ok(resolved.ok && resolved.history.resolved === firstSaved.length &&
        resolved.history.reproduced === 0,
      'fixed replay must resolve the historical corpus');

      const changed = await runIndex({
        seed: 2,
        replayOnly: true,
        corpus: corpusDir,
        skipToolchain: true,
        replayEntryHook: replayFault('add2'),
      });
      ok(!changed.ok && changed.history.changed === firstSaved.length,
        'changed error signature must be reported as changed');

      // Context-row failure through the same pipeline keeps its own ID/signature.
      const contextCorpusDir = mkdtempSync(join(tmpdir(), 'mbt-expr-e2e-ctx-'));
      try {
        const simulateContextA = kwargs => {
          const all = [];
          let totalChecks = 0;
          const limit = Math.min(4, kwargs.cases.length);
          kwargs.cases.forEach((item, index) => {
            const result = simulateRun(item.ast, item.inputs, item.type,
              String(item.id), {
                contextFault: 'A',
                includeContexts: index < limit,
              });
            totalChecks += result.checks;
            all.push(...result.all);
          });
          return {
            ok: all.length === 0,
            checks: totalChecks,
            expectedRows: totalChecks,
            all,
            mismatches: all,
            missing: [],
            duplicate: [],
            malformed: [],
            unknown: [],
            stdout: '',
            stderr: '',
          };
        };
        const contextOptions = {
          ...baseOptions,
          corpus: contextCorpusDir,
          runProgramHook: simulateContextA,
          runSingleHook: ({ ast: candidate, type, inputs, caseId }) =>
            simulateRun(candidate, inputs, type, caseId, { contextFault: 'A' }),
          replayEntryHook: entry =>
            simulateRun(entry.ast, entry.inputs, entry.type, entry.caseId,
              { contextFault: 'A' }),
        };
        const contextFirst = await runIndex(contextOptions);
        ok(!contextFirst.ok && contextFirst.minimized.length > 0 &&
          contextFirst.minimized.every(item =>
            item.saved && item.reproduced &&
            item.signature.rowKind === 'A' &&
            item.signature.inputIndex === 0 &&
            item.failure.id === `${item.caseId}.A.0`),
        'array context failure must minimize/reproduce/save with A row ID');
        const contextResolved = await runIndex({
          ...contextOptions,
          replayOnly: true,
          replayEntryHook: entry =>
            simulateRun(entry.ast, entry.inputs, entry.type, entry.caseId,
              { fault: 'none' }),
        });
        ok(contextResolved.ok && contextResolved.history.resolved > 0,
          'array context historical entry must resolve when fault is fixed');
      } finally {
        rmSync(contextCorpusDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(corpusDir, { recursive: true, force: true });
    }
    cases.push('end-to-end-simulated-failure-history');
  }

  // 7. Output protocol negative cases.
  {
    const expectedRows = [
      { id: '0.C.0', caseId: '0', rowKind: 'C', inputIndex: 0, type: 'int', payload: '3' },
      { id: '0.R.0', caseId: '0', rowKind: 'R', inputIndex: 0, type: 'int', payload: '3' },
    ];
    const baseline = compareProgramOutput(
      'X 0 C 0 3\nX 0 R 0 3\n', expectedRows);
    ok(baseline.ok, 'baseline protocol output should pass');
    const contextExpected = [
      { id: '0.A.0', caseId: '0', rowKind: 'A', inputIndex: 0, type: 'int', payload: '5' },
    ];
    const contextBaseline = compareProgramOutput(
      'X 0 A 0 5\n', contextExpected);
    ok(contextBaseline.ok, 'array context protocol row must parse');
    const contextWrong = compareProgramOutput(
      'X 0 A 0 6\n', contextExpected);
    ok(!contextWrong.ok && contextWrong.mismatches[0].kind === 'value_mismatch' &&
      contextWrong.mismatches[0].rowKind === 'A',
    'wrong array context value must be value_mismatch with ID');
    const wrong = compareProgramOutput(
      'X 0 C 0 4\nX 0 R 0 3\n', expectedRows);
    ok(!wrong.ok && wrong.mismatches[0].kind === 'value_mismatch',
      'wrong value must be value_mismatch');
    const missing = compareProgramOutput('X 0 C 0 3\n', expectedRows);
    ok(!missing.ok && missing.missing.length === 1 && missing.missing[0].kind === 'missing',
      'missing row must be reported separately');
    const duplicate = compareProgramOutput(
      'X 0 C 0 3\nX 0 R 0 3\nX 0 R 0 3\n', expectedRows);
    ok(!duplicate.ok && duplicate.duplicate.length === 1,
      'duplicate row must be reported separately');
    const malformed = compareProgramOutput(
      'X 0 C 0 3\nbroken line\nX 0 R 0 3\n', expectedRows);
    ok(!malformed.ok && malformed.malformed.length === 1,
      'malformed line must be reported separately');
    const unknown = compareProgramOutput(
      'X 0 C 0 3\nX 0 R 0 3\nX 99 C 0 3\n', expectedRows);
    ok(!unknown.ok && unknown.unknown.length === 1,
      'unknown row must be reported separately');
    cases.push('protocol-negative-outputs');
  }

  // 8. Seed batch generation/evaluation and always-defined shrink candidates.
  {
    const seedBatch = [
      3084500607,
      3000612512,
      1214,
      1,
      2,
      42,
      4294967295,
      4294967296,
    ];
    for (const seed of seedBatch) {
      const generated = generateCases({ seed, count: 100, depth: 4 });
      const built = buildProgram(generated.cases);
      eq(built.expectedRows.length, 100 * 3 + 4 * 4,
        `seed ${seed} expected row count`);
      for (const item of generated.cases) {
        ok(isWellDefinedAst(item.ast), `seed ${seed} case ${item.id} must be well-defined`);
        ok(isWellDefinedAst(item.constAst),
          `seed ${seed} case ${item.id} const AST must be well-defined`);
        for (const input of item.inputs) {
          const value = evaluateExpr(item.ast, {}, input);
          ok(canonicalValue(item.type, value) !== undefined,
            `seed ${seed} case ${item.id} runtime evaluation`);
        }
        for (const kind of CONTEXT_KINDS) {
          const transformed = transformInput(kind, item.inputs[0]);
          ok(Number.isInteger(transformed.p_i) &&
            transformed.p_i >= -2147483648 && transformed.p_i <= 2147483647 &&
            typeof transformed.p_b === 'boolean' &&
            typeof transformed.p_d === 'number' && Number.isFinite(transformed.p_d) &&
            typeof transformed.p_s === 'string',
          `seed ${seed} context ${kind} transform types`);
          const value = evaluateExpr(item.ast, {}, transformed);
          ok(canonicalValue(item.type, value) !== undefined,
            `seed ${seed} case ${item.id} context ${kind} evaluation`);
        }
      }
    }
    // The reported regression seed had a parameter injected into a divisor.
    const regression = generateCases({ seed: 3084500607, count: 100, depth: 4 });
    const case79 = regression.cases.find(item => item.id === 79);
    ok(case79, 'reported seed must still contain case 79');
    ok(isWellDefinedAst(case79.ast), 'case 79 must remain well-defined');
    for (const candidate of shrinkCandidates(case79.ast, { limit: 500 })) {
      ok(isWellDefinedAst(candidate), 'every shrink candidate must be well-defined');
    }
    ok(!isWellDefinedAst({
      kind: 'int_bin', type: 'int', op: '/',
      left: intLit(10), right: param('int'),
    }), 'runtime/parameter divisor must be rejected');
    ok(!isWellDefinedAst({
      kind: 'int_bin', type: 'int', op: '%',
      left: intLit(10), right: intLit(0),
    }), 'zero literal divisor must be rejected');
    ok(!isWellDefinedAst({
      kind: 'dbl_bin', type: 'double', op: '/',
      left: doubleLit(1), right: doubleLit(0),
    }), 'double zero divisor must be rejected');

    // A wider deterministic batch guards against common random runtime failures.
    for (let i = 0; i < 24; i++) {
      const seed = (Math.imul(i + 1, 2654435761) >>> 0);
      const generated = generateCases({ seed, count: 32, depth: 4 });
      const built = buildProgram(generated.cases);
      ok(built.expectedRows.length === 32 * 3 + 4 * 4,
        `batch seed ${seed} row count`);
      ok(generated.cases.every(item => isWellDefinedAst(item.ast)),
        `batch seed ${seed} well-defined ASTs`);
    }
    cases.push('seed-batch-definedness');
  }

  // 9. Execution failure truncation keeps head and tail; ICE evidence is saved.
  {
    ok(classifyExecutionError(
      'Oops, the compiler has encountered an unexpected situation.\nThis is a bug in the compiler.\nError: Not_found',
      'moon exited 1',
    ) === 'toolchain_ice', 'compiler ICE banner must classify as toolchain_ice');
    ok(classifyExecutionError('ordinary compiler error', 'moon exited 1') ===
      'execution_error', 'ordinary failure must classify as execution_error');

    const longStderr = 'HEAD_DIAGNOSTIC\n' + 'x'.repeat(30000) +
      '\nTAIL_DIAGNOSTIC\nOops, the compiler has encountered an unexpected situation.\n' +
      'This is a bug in the compiler.\nError: Not_found\n';
    const corpusDir = mkdtempSync(join(tmpdir(), 'mbt-expr-exec-evidence-'));
    try {
      const hook = args => ({
        ok: false,
        checks: args.expectedRows.length,
        expectedRows: args.expectedRows.length,
        executionError: {
          kind: 'execution',
          config: args.config,
          message: 'moon exited 1',
          stdout: 'OUT_HEAD\n' + 'y'.repeat(10000) + '\nOUT_TAIL\n',
          stderr: longStderr,
        },
        all: [],
        mismatches: [],
        missing: [],
        duplicate: [],
        malformed: [],
        unknown: [],
      });
      const report = await runIndex({
        seed: 3084500607,
        count: 4,
        depth: 2,
        targets: ['js'],
        modes: ['release'],
        corpus: corpusDir,
        skipToolchain: true,
        runProgramHook: hook,
        replay: false,
      });
      ok(!report.ok, 'execution failure must keep run failing');
      eq(report.failures.length, 1, 'one execution failure reported');
      const failure = report.failures[0];
      eq(failure.kind, 'toolchain_ice', 'ICE failure kind');
      eq(failure.classification, 'toolchain_ice', 'ICE classification');
      ok(failure.toolchainIssue === true, 'toolchainIssue flag');
      ok(failure.stderr.startsWith('HEAD_DIAGNOSTIC'),
        'truncated stderr must preserve the head');
      ok(failure.stderr.includes('TAIL_DIAGNOSTIC') &&
        failure.stderr.includes('This is a bug in the compiler'),
      'truncated stderr must preserve the tail diagnostic');
      ok(failure.stderr.includes('truncated'),
        'truncated stderr must mark omitted middle');
      ok(failure.evidence && failure.evidence.saved &&
        existsSync(join(failure.evidence.path, 'stderr.log')) &&
        existsSync(join(failure.evidence.path, 'repro.mbt')),
      'raw execution evidence must be saved with source and stderr');
      eq(readFileSync(join(failure.evidence.path, 'stderr.log'), 'utf8'), longStderr,
        'raw stderr log must be byte-for-byte preserved');
      const evidenceCase = JSON.parse(readFileSync(
        join(failure.evidence.path, 'case.json'), 'utf8'));
      eq(evidenceCase.kind, 'execution_evidence', 'evidence case kind');
      eq(evidenceCase.classification, 'toolchain_ice', 'evidence classification');
      ok(evidenceCase.source.length > 0, 'evidence must retain generated source');
    } finally {
      rmSync(corpusDir, { recursive: true, force: true });
    }
    cases.push('execution-evidence-head-tail');
  }

  return {
    ok: true,
    checks,
    failures: [],
    selfTest: { cases },
  };
}

function plain(failure) {
  return { ...failure };
}

async function main() {
  try {
    const report = await runSelfTests();
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      checks: 0,
      failures: [{ kind: 'self_test', message: error.message, stack: error.stack }],
    }, null, 2));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
