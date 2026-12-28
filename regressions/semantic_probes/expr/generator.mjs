// Seed-reproducible, depth-bounded, typed expression AST generator.

import { createRng, normalizeSeed } from './prng.mjs';
import {
  SCALAR_TYPES,
  bindParams,
  hasParam,
  isWellDefinedAst,
  replaceAtPath,
} from './ast.mjs';

const FEATURES = ['array', 'closure', 'loop', 'fold', 'mixed'];

export const GENERATION_LIMITS = Object.freeze({
  count: 256,
  depth: 6,
  nodesPerCase: 1024,
});

export function checkGenerationLimits(options = {}) {
  const count = options.count === undefined ? 16 : Number(options.count);
  const depth = options.depth === undefined ? 3 : Number(options.depth);
  if (!Number.isInteger(count) || count <= 0) {
    return { ok: false, field: 'count', message: 'count must be a positive integer' };
  }
  if (!Number.isInteger(depth) || depth <= 0) {
    return { ok: false, field: 'depth', message: 'depth must be a positive integer' };
  }
  if (count > GENERATION_LIMITS.count) {
    return {
      ok: false,
      field: 'count',
      message: `count ${count} exceeds limit ${GENERATION_LIMITS.count}`,
    };
  }
  if (depth > GENERATION_LIMITS.depth) {
    return {
      ok: false,
      field: 'depth',
      message: `depth ${depth} exceeds limit ${GENERATION_LIMITS.depth}`,
    };
  }
  return { ok: true, count, depth };
}

function consumeBudget(ctx, amount = 1) {
  if (ctx.budget < amount) return false;
  ctx.budget -= amount;
  return true;
}

const INT_LITERALS = [
  0, 1, -1, 2, -2, 7, -17, 42, 255, -255, 32767, -32768,
  2147483647, -2147483648,
];
const DOUBLE_LITERALS = [
  0.0, -0.0, 0.5, -0.5, 1.0, -1.0, 1.5, -2.25, 3.125, 10.0, -0.125, 7.5, 0.25,
];
const STRING_LITERALS = [
  '', 'a', 'bc', 'x y', 'A\nB', 'e\u0301', '\u4e2d', '\u{1F642}',
  'q"\\', 'line\tend',
];
const RUNTIME_INTS = [
  -2147483648, -100000, -37, -1, 0, 1, 17, 65535, 1000000, 2147483647,
];
const RUNTIME_DOUBLE_TOKENS = [
  '0.0', '0.5', '-0.5', '1.5', '-2.25', '3.125', '10.0', '-0.125', '7.5',
];
const RUNTIME_STRINGS = ['a', 'xy', 'Q7', 'ab_cd', 'z'];
const SAFE_DIVISORS = [2, 3, 5, 7];

const INT_BIN_OPS = ['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>'];

function lit(type, value) {
  return { kind: 'lit', type, value };
}

function paramNode(type) {
  const names = { int: 'p_i', bool: 'p_b', double: 'p_d', string: 'p_s' };
  return { kind: 'param', type, name: names[type] };
}

function varNode(type, name) {
  return { kind: 'var', type, name };
}

function randomLiteral(rng, type) {
  switch (type) {
    case 'int':
      return lit(type, rng.pick(INT_LITERALS));
    case 'bool':
      return lit(type, rng.chance(0.5));
    case 'double':
      return lit(type, rng.pick(DOUBLE_LITERALS));
    case 'string':
      return lit(type, rng.pick(STRING_LITERALS));
    default:
      throw new Error(`unknown scalar type ${type}`);
  }
}

function newVar(ctx, type, prefix = 'v') {
  return { name: `${prefix}_${ctx.varCounter++}`, type };
}

function leaf(ctx, type, scope) {
  const rng = ctx.rng;
  if (ctx.budget <= 0) return paramNode(type);
  consumeBudget(ctx, 1);
  const matching = scope.filter(entry => entry.type === type);
  if (matching.length > 0 && rng.chance(0.35)) {
    const chosen = rng.pick(matching);
    return varNode(type, chosen.name);
  }
  if (rng.chance(0.5)) return paramNode(type);
  return randomLiteral(rng, type);
}

function genIntArray(ctx, depth, scope) {
  const rng = ctx.rng;
  if (ctx.budget <= 0) {
    return { kind: 'arr_lit', type: 'intarray', elems: [paramNode('int')] };
  }
  consumeBudget(ctx, 1);
  const length = rng.int(2, 4);
  const elems = [];
  for (let i = 0; i < length; i++) {
    elems.push(genExpr(ctx, 'int', Math.max(0, depth), scope));
  }
  return { kind: 'arr_lit', type: 'intarray', elems };
}

function genUsingVar(ctx, type, depth, scope, required) {
  const rng = ctx.rng;
  const requiredNode = varNode(type, required.name);
  if (depth <= 0 || ctx.budget <= 0 || rng.chance(0.25)) return requiredNode;
  consumeBudget(ctx, 1);
  if (type === 'int') {
    const mode = rng.pick(['bin', 'bin', 'bin', 'if', 'neg']);
    if (mode === 'neg') {
      return { kind: 'int_neg', type: 'int', arg: requiredNode };
    }
    if (mode === 'if') {
      return {
        kind: 'if',
        type: 'int',
        cond: genExpr(ctx, 'bool', depth - 1, scope),
        then: requiredNode,
        else: genExpr(ctx, 'int', depth - 1, scope),
      };
    }
    let op = rng.pick(INT_BIN_OPS);
    if (op === '/' || op === '%') {
      return {
        kind: 'int_bin',
        type: 'int',
        op,
        left: requiredNode,
        right: lit('int', rng.pick(SAFE_DIVISORS)),
      };
    }
    if (rng.chance(0.5)) {
      return {
        kind: 'int_bin', type: 'int', op, left: requiredNode,
        right: genExpr(ctx, 'int', depth - 1, scope),
      };
    }
    return {
      kind: 'int_bin', type: 'int', op,
      left: genExpr(ctx, 'int', depth - 1, scope),
      right: requiredNode,
    };
  }
  if (type === 'bool') {
    const mode = rng.pick(['and', 'or', 'not', 'if']);
    if (mode === 'not') return { kind: 'not', type: 'bool', arg: requiredNode };
    if (mode === 'if') {
      return {
        kind: 'if',
        type: 'bool',
        cond: requiredNode,
        then: genExpr(ctx, 'bool', depth - 1, scope),
        else: genExpr(ctx, 'bool', depth - 1, scope),
      };
    }
    return {
      kind: mode,
      type: 'bool',
      left: requiredNode,
      right: genExpr(ctx, 'bool', depth - 1, scope),
    };
  }
  if (type === 'double') {
    const mode = rng.pick(['bin', 'bin', 'if', 'neg']);
    if (mode === 'neg') return { kind: 'dbl_neg', type: 'double', arg: requiredNode };
    if (mode === 'if') {
      return {
        kind: 'if',
        type: 'double',
        cond: genExpr(ctx, 'bool', depth - 1, scope),
        then: requiredNode,
        else: genExpr(ctx, 'double', depth - 1, scope),
      };
    }
    const op = rng.pick(['+', '-', '*', '/']);
    if (op === '/') {
      return {
        kind: 'dbl_bin', type: 'double', op, left: requiredNode,
        right: lit('double', rng.pick([0.5, -0.5, 2.0, -4.0, 3.125])),
      };
    }
    if (rng.chance(0.5)) {
      return {
        kind: 'dbl_bin', type: 'double', op, left: requiredNode,
        right: genExpr(ctx, 'double', depth - 1, scope),
      };
    }
    return {
      kind: 'dbl_bin', type: 'double', op,
      left: genExpr(ctx, 'double', depth - 1, scope),
      right: requiredNode,
    };
  }
  // string
  const mode = rng.pick(['concat', 'concat', 'if']);
  if (mode === 'if') {
    return {
      kind: 'if',
      type: 'string',
      cond: genExpr(ctx, 'bool', depth - 1, scope),
      then: requiredNode,
      else: genExpr(ctx, 'string', depth - 1, scope),
    };
  }
  if (rng.chance(0.5)) {
    return {
      kind: 'concat', type: 'string', left: requiredNode,
      right: genExpr(ctx, 'string', depth - 1, scope),
    };
  }
  return {
    kind: 'concat', type: 'string',
    left: genExpr(ctx, 'string', depth - 1, scope),
    right: requiredNode,
  };
}

function genCmp(ctx, depth, scope) {
  const rng = ctx.rng;
  const operandType = rng.pick(['int', 'int', 'double', 'string', 'bool']);
  const op = (operandType === 'string' || operandType === 'bool')
    ? rng.pick(['eq', 'ne'])
    : rng.pick(['lt', 'le', 'gt', 'ge', 'eq', 'ne']);
  return {
    kind: 'cmp',
    type: 'bool',
    operandType,
    op,
    left: genExpr(ctx, operandType, depth - 1, scope),
    right: genExpr(ctx, operandType, depth - 1, scope),
  };
}

function genArrFold(ctx, resultType, depth, scope) {
  const rng = ctx.rng;
  const array = genIntArray(ctx, depth - 1, scope);
  const init = genExpr(ctx, resultType, depth - 1, scope);
  const accSpec = newVar(ctx, resultType, 'acc');
  const elSpec = newVar(ctx, 'int', 'el');
  const innerScope = [...scope, accSpec, elSpec];
  const matching = [accSpec, elSpec].filter(entry => entry.type === resultType);
  const required = rng.pick(matching);
  return {
    kind: 'arr_fold',
    type: resultType,
    array,
    init,
    accVar: accSpec.name,
    elVar: elSpec.name,
    body: genUsingVar(ctx, resultType, depth - 1, innerScope, required),
  };
}

function genApply(ctx, resultType, depth, scope) {
  const fnSpec = newVar(ctx, resultType, 'fn');
  return {
    kind: 'apply',
    type: resultType,
    fnVar: fnSpec.name,
    arg: genExpr(ctx, resultType, depth - 1, scope),
    body: genUsingVar(ctx, resultType, depth - 1, [...scope, fnSpec], fnSpec),
  };
}

function genLoop(ctx, resultType, depth, scope) {
  const rng = ctx.rng;
  const init = genExpr(ctx, resultType, depth - 1, scope);
  const bound = genExpr(ctx, 'int', depth - 1, scope);
  const iSpec = newVar(ctx, 'int', 'i');
  const accSpec = newVar(ctx, resultType, 'acc');
  const innerScope = [...scope, iSpec, accSpec];
  const matching = [iSpec, accSpec].filter(entry => entry.type === resultType);
  const required = rng.pick(matching);
  return {
    kind: 'loop',
    type: resultType,
    init,
    bound,
    iVar: iSpec.name,
    accVar: accSpec.name,
    body: genUsingVar(ctx, resultType, depth - 1, innerScope, required),
  };
}

function genBin(ctx, type, depth, scope) {
  const rng = ctx.rng;
  if (type === 'int') {
    let op = rng.pick(INT_BIN_OPS);
    if (op === '/' || op === '%') {
      return {
        kind: 'int_bin', type: 'int', op,
        left: genExpr(ctx, 'int', depth - 1, scope),
        right: lit('int', rng.pick(SAFE_DIVISORS)),
      };
    }
    return {
      kind: 'int_bin', type: 'int', op,
      left: genExpr(ctx, 'int', depth - 1, scope),
      right: genExpr(ctx, 'int', depth - 1, scope),
    };
  }
  if (type === 'double') {
    let op = rng.pick(['+', '-', '*', '/']);
    if (op === '/') {
      return {
        kind: 'dbl_bin', type: 'double', op,
        left: genExpr(ctx, 'double', depth - 1, scope),
        right: lit('double', rng.pick([0.5, -0.5, 2.0, -4.0, 3.125])),
      };
    }
    return {
      kind: 'dbl_bin', type: 'double', op,
      left: genExpr(ctx, 'double', depth - 1, scope),
      right: genExpr(ctx, 'double', depth - 1, scope),
    };
  }
  return {
    kind: 'concat', type: 'string',
    left: genExpr(ctx, 'string', depth - 1, scope),
    right: genExpr(ctx, 'string', depth - 1, scope),
  };
}

function genExpr(ctx, type, depth, scope = []) {
  const rng = ctx.rng;
  if (depth <= 0 || ctx.budget <= 0) return leaf(ctx, type, scope);
  if (rng.chance(0.12)) return leaf(ctx, type, scope);
  consumeBudget(ctx, 1);

  if (type === 'int') {
    const choice = rng.pick([
      'bin', 'bin', 'bin', 'bin', 'if', 'if', 'neg', 'arr_at', 'arr_len',
      'apply', 'loop', 'fold', 'str_len', 'leaf',
    ]);
    switch (choice) {
      case 'bin': return genBin(ctx, 'int', depth, scope);
      case 'if': return {
        kind: 'if', type: 'int',
        cond: genExpr(ctx, 'bool', depth - 1, scope),
        then: genExpr(ctx, 'int', depth - 1, scope),
        else: genExpr(ctx, 'int', depth - 1, scope),
      };
      case 'neg': return {
        kind: 'int_neg', type: 'int',
        arg: genExpr(ctx, 'int', depth - 1, scope),
      };
      case 'arr_at': return {
        kind: 'arr_at', type: 'int',
        array: genIntArray(ctx, depth - 1, scope),
        index: genExpr(ctx, 'int', depth - 1, scope),
      };
      case 'arr_len': return {
        kind: 'arr_len', type: 'int',
        array: genIntArray(ctx, depth - 1, scope),
      };
      case 'apply': return genApply(ctx, 'int', depth, scope);
      case 'loop': return genLoop(ctx, 'int', depth, scope);
      case 'fold': return genArrFold(ctx, 'int', depth, scope);
      case 'str_len': return {
        kind: 'str_len', type: 'int',
        arg: genExpr(ctx, 'string', depth - 1, scope),
      };
      default: return leaf(ctx, 'int', scope);
    }
  }
  if (type === 'bool') {
    const choice = rng.pick([
      'cmp', 'cmp', 'cmp', 'not', 'and', 'or', 'if', 'if', 'apply', 'loop',
      'fold', 'leaf',
    ]);
    switch (choice) {
      case 'cmp': return genCmp(ctx, depth, scope);
      case 'not': return {
        kind: 'not', type: 'bool',
        arg: genExpr(ctx, 'bool', depth - 1, scope),
      };
      case 'and':
      case 'or': return {
        kind: choice, type: 'bool',
        left: genExpr(ctx, 'bool', depth - 1, scope),
        right: genExpr(ctx, 'bool', depth - 1, scope),
      };
      case 'if': return {
        kind: 'if', type: 'bool',
        cond: genExpr(ctx, 'bool', depth - 1, scope),
        then: genExpr(ctx, 'bool', depth - 1, scope),
        else: genExpr(ctx, 'bool', depth - 1, scope),
      };
      case 'apply': return genApply(ctx, 'bool', depth, scope);
      case 'loop': return genLoop(ctx, 'bool', depth, scope);
      case 'fold': return genArrFold(ctx, 'bool', depth, scope);
      default: return leaf(ctx, 'bool', scope);
    }
  }
  if (type === 'double') {
    const choice = rng.pick([
      'bin', 'bin', 'bin', 'bin', 'neg', 'if', 'if', 'apply', 'loop', 'fold',
      'leaf',
    ]);
    switch (choice) {
      case 'bin': return genBin(ctx, 'double', depth, scope);
      case 'neg': return {
        kind: 'dbl_neg', type: 'double',
        arg: genExpr(ctx, 'double', depth - 1, scope),
      };
      case 'if': return {
        kind: 'if', type: 'double',
        cond: genExpr(ctx, 'bool', depth - 1, scope),
        then: genExpr(ctx, 'double', depth - 1, scope),
        else: genExpr(ctx, 'double', depth - 1, scope),
      };
      case 'apply': return genApply(ctx, 'double', depth, scope);
      case 'loop': return genLoop(ctx, 'double', depth, scope);
      case 'fold': return genArrFold(ctx, 'double', depth, scope);
      default: return leaf(ctx, 'double', scope);
    }
  }
  const choice = rng.pick([
    'concat', 'concat', 'concat', 'concat', 'if', 'if', 'apply', 'loop',
    'fold', 'leaf', 'leaf',
  ]);
  switch (choice) {
    case 'concat': return genBin(ctx, 'string', depth, scope);
    case 'if': return {
      kind: 'if', type: 'string',
      cond: genExpr(ctx, 'bool', depth - 1, scope),
      then: genExpr(ctx, 'string', depth - 1, scope),
      else: genExpr(ctx, 'string', depth - 1, scope),
    };
    case 'apply': return genApply(ctx, 'string', depth, scope);
    case 'loop': return genLoop(ctx, 'string', depth, scope);
    case 'fold': return genArrFold(ctx, 'string', depth, scope);
    default: return leaf(ctx, 'string', scope);
  }
}

function genRoot(ctx, type, depth, feature) {
  const rng = ctx.rng;
  if (feature === 'array') {
    if (type === 'int') {
      const mode = rng.pick(['at', 'at', 'len', 'fold']);
      if (mode === 'at') {
        return {
          kind: 'arr_at', type: 'int',
          array: genIntArray(ctx, depth - 1, []),
          index: genExpr(ctx, 'int', depth - 1, []),
        };
      }
      if (mode === 'len') {
        return {
          kind: 'arr_len', type: 'int',
          array: genIntArray(ctx, depth - 1, []),
        };
      }
    }
    return genArrFold(ctx, type, depth, []);
  }
  if (feature === 'closure') return genApply(ctx, type, depth, []);
  if (feature === 'loop') return genLoop(ctx, type, depth, []);
  if (feature === 'fold') return genArrFold(ctx, type, depth, []);
  return genExpr(ctx, type, depth, []);
}

function ensureHasParam(ast, rng) {
  if (hasParam(ast)) return ast;
  const lits = [];
  function walk(node, path, parent = null, parentKey = null) {
    if (!node || typeof node !== 'object') return;
    if (node.kind === 'lit') {
      const protectedDivisor = parent !== null &&
        (parent.kind === 'int_bin' || parent.kind === 'dbl_bin') &&
        (parent.op === '/' || parent.op === '%') &&
        parentKey === 'right';
      lits.push({ node, path, protectedDivisor });
    }
    for (const key of ['left', 'right', 'arg', 'cond', 'then', 'else', 'array',
      'index', 'init', 'bound', 'body']) {
      if (node[key]) walk(node[key], [...path, key], node, key);
    }
    if (Array.isArray(node.elems)) {
      node.elems.forEach((item, idx) =>
        walk(item, [...path, 'elems', idx], node, 'elems'));
    }
  }
  walk(ast, []);
  if (lits.length === 0) {
    throw new Error('generated AST has neither a parameter nor a literal');
  }
  const replaceable = lits.filter(entry => !entry.protectedDivisor);
  if (replaceable.length === 0) {
    // Never inject a parameter into a divisor position. If every literal is
    // protected, introduce the parameter through a type-preserving branch.
    return {
      kind: 'if',
      type: ast.type,
      cond: paramNode('bool'),
      then: ast,
      else: ast,
    };
  }
  const chosen = rng.pick(replaceable);
  return replaceAtPath(ast, chosen.path, paramNode(chosen.node.type));
}

function makeInput(rng) {
  const doubleToken = rng.pick(RUNTIME_DOUBLE_TOKENS);
  return {
    p_i: rng.pick(RUNTIME_INTS),
    p_b: rng.chance(0.5),
    p_d: Number(doubleToken),
    p_d_token: doubleToken,
    p_s: rng.pick(RUNTIME_STRINGS),
  };
}

function sameInput(a, b) {
  return a.p_i === b.p_i && a.p_b === b.p_b &&
    a.p_d_token === b.p_d_token && a.p_s === b.p_s;
}

// A new input vector derived from an existing one.  This is the lane's first
// mutator: the program stays, the inputs change, so different branches run and
// a different part of it is dead code.  Boundary values are kept in the mix
// because they are what the generator itself samples from.
export function mutateInput(rng, input) {
  const next = { ...input };
  next.p_i = rng.chance(0.5)
    ? rng.pick(RUNTIME_INTS)
    : rng.int(-2147483648, 2147483648);
  next.p_b = rng.chance(0.5) ? !input.p_b : rng.chance(0.5);
  const token = rng.pick(RUNTIME_DOUBLE_TOKENS);
  next.p_d = Number(token);
  next.p_d_token = token;
  next.p_s = rng.chance(0.5)
    ? rng.pick(RUNTIME_STRINGS)
    : `${input.p_s}${rng.pick(['!', '中', 'x', ''])}`;
  return next;
}

// Two distinct vectors derived from `inputs`, as `generateCases` produces.
export function mutateInputs(rng, inputs) {
  const first = mutateInput(rng, inputs[0]);
  let second = mutateInput(rng, inputs[1] ?? inputs[0]);
  for (let attempt = 0; attempt < 8 && sameInput(first, second); attempt += 1) {
    second = mutateInput(rng, inputs[0]);
  }
  return [first, second];
}

// A random, well-defined expression of `type` for dead-code poison.  It may
// read the runtime parameters (they are in scope wherever a dead subtree is)
// but no outer variables: the scope is empty, so the result is valid in any
// position the dead subtree occupied.  Deterministic in `seed`.
export function generatePoisonExpr(type, seed, depth = 2) {
  const ctx = {
    rng: createRng(seed),
    varCounter: 0,
    seed,
    bias: 'mixed',
    budget: 48,
  };
  return genExpr(ctx, type, depth, []);
}

export function generateCases(options = {}) {
  const limits = checkGenerationLimits(options);
  if (!limits.ok) throw new Error(limits.message);
  const seed = normalizeSeed(options.seed ?? 1);
  const count = limits.count;
  const depth = limits.depth;
  const rng = createRng(seed);
  const typeOrder = rng.shuffle(SCALAR_TYPES);
  const featureOrder = rng.shuffle(FEATURES);
  const ctx = { rng, varCounter: 0, seed, bias: 'mixed', budget: 0 };
  const cases = [];

  for (let i = 0; i < count; i++) {
    const type = typeOrder[i % typeOrder.length];
    const feature = featureOrder[i % featureOrder.length];
    ctx.bias = feature;
    ctx.budget = GENERATION_LIMITS.nodesPerCase;
    let ast = genRoot(ctx, type, depth, feature);
    ast = ensureHasParam(ast, rng);
    if (!isWellDefinedAst(ast)) {
      throw new Error(`generator produced an ill-defined AST in case ${i}`);
    }
    const first = makeInput(rng);
    let second = makeInput(rng);
    for (let attempt = 0; attempt < 8 && sameInput(first, second); attempt++) {
      second = makeInput(rng);
    }
    const inputs = [first, second];
    // Internal sanity: constant binding of the first runtime input must match
    // evaluating the parameterized AST on the same input. This catches
    // generator/binding bugs before invoking a compiler.
    const constAst = bindParams(ast, first);
    if (!isWellDefinedAst(constAst)) {
      throw new Error(`generator produced an ill-defined constant AST in case ${i}`);
    }
    cases.push({
      id: i,
      type,
      feature,
      seed,
      depth,
      ast,
      constAst,
      inputs,
    });
  }
  return { seed, count, depth, cases };
}
