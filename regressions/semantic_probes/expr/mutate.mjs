// Type-preserving expression mutators.
//
// Every operator returns a new AST or null.  A mutant is only accepted after
// three independent checks, so a broken operator cannot poison a round:
//   1. `typeOf` agrees with the case's result type (types and scopes);
//   2. `isWellDefinedAst` holds (safe divisors, non-empty arrays);
//   3. the independent interpreter evaluates every row without throwing.
//
// Operators never introduce a variable that is not in scope at the target:
// candidates are re-typechecked against the target's scope, which rejects both
// unbound names and names bound to another type.

import { astHash, freeVars, isWellDefinedAst, replaceAtPath } from './ast.mjs';
import { PARAM_NAMES, evaluateExpr } from './interpreter.mjs';

const INT_BIN_OPS = new Set(['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>']);
const DBL_BIN_OPS = new Set(['+', '-', '*', '/']);
const CMP_OPS = new Set(['lt', 'le', 'gt', 'ge', 'eq', 'ne']);
const COMPARABLE = new Set(['int', 'bool', 'double', 'string']);

export const OPERATORS = [
  'replace_same_type',
  'splice_donor',
  'wrap_if_same',
  'wrap_if_alt',
  'wrap_apply_dup',
  'wrap_loop',
  'wrap_array_index',
  'wrap_fold',
  'negate',
  'commute',
  'identity_bin',
  'literal_edge',
];

function expect(node, type, scope, what) {
  const actual = typeOf(node, scope);
  if (actual !== type) {
    throw new Error(`${what}: expected ${type}, got ${actual}`);
  }
  return actual;
}

// Result type of an expression, checking operand types and scopes.  Throws on
// any mismatch; this is the type discipline the emitter relies on.
export function typeOf(node, scope = new Map()) {
  if (!node || typeof node !== 'object') throw new Error('not an AST node');
  const inner = new Map(scope);
  switch (node.kind) {
    case 'lit':
    case 'param':
      break;
    case 'var': {
      if (!inner.has(node.name)) throw new Error(`unbound variable ${node.name}`);
      const bound = inner.get(node.name);
      if (bound !== node.type) throw new Error(`variable ${node.name} is ${bound}, not ${node.type}`);
      break;
    }
    case 'int_bin':
      if (!INT_BIN_OPS.has(node.op)) throw new Error(`bad int op ${node.op}`);
      expect(node.left, 'int', inner, 'int_bin.left');
      expect(node.right, 'int', inner, 'int_bin.right');
      break;
    case 'dbl_bin':
      if (!DBL_BIN_OPS.has(node.op)) throw new Error(`bad double op ${node.op}`);
      expect(node.left, 'double', inner, 'dbl_bin.left');
      expect(node.right, 'double', inner, 'dbl_bin.right');
      break;
    case 'concat':
      expect(node.left, 'string', inner, 'concat.left');
      expect(node.right, 'string', inner, 'concat.right');
      break;
    case 'and':
    case 'or':
      expect(node.left, 'bool', inner, `${node.kind}.left`);
      expect(node.right, 'bool', inner, `${node.kind}.right`);
      break;
    case 'cmp': {
      if (!CMP_OPS.has(node.op)) throw new Error(`bad cmp op ${node.op}`);
      const left = typeOf(node.left, inner);
      if (!COMPARABLE.has(left)) throw new Error(`cmp on ${left}`);
      expect(node.right, left, inner, 'cmp.right');
      break;
    }
    case 'int_neg':
      expect(node.arg, 'int', inner, 'int_neg.arg');
      break;
    case 'dbl_neg':
      expect(node.arg, 'double', inner, 'dbl_neg.arg');
      break;
    case 'not':
      expect(node.arg, 'bool', inner, 'not.arg');
      break;
    case 'str_len':
      expect(node.arg, 'string', inner, 'str_len.arg');
      break;
    case 'if':
      expect(node.cond, 'bool', inner, 'if.cond');
      expect(node.then, node.type, inner, 'if.then');
      expect(node.else, node.type, inner, 'if.else');
      break;
    case 'arr_lit':
      for (const elem of node.elems) expect(elem, 'int', inner, 'arr_lit.elem');
      break;
    case 'arr_at':
      expect(node.array, 'intarray', inner, 'arr_at.array');
      expect(node.index, 'int', inner, 'arr_at.index');
      break;
    case 'arr_len':
      expect(node.array, 'intarray', inner, 'arr_len.array');
      break;
    case 'arr_fold': {
      expect(node.array, 'intarray', inner, 'arr_fold.array');
      expect(node.init, node.type, inner, 'arr_fold.init');
      const bodyScope = new Map(inner);
      bodyScope.set(node.accVar, node.type);
      bodyScope.set(node.elVar, 'int');
      expect(node.body, node.type, bodyScope, 'arr_fold.body');
      break;
    }
    case 'apply': {
      expect(node.arg, node.type, inner, 'apply.arg');
      const bodyScope = new Map(inner);
      bodyScope.set(node.fnVar, node.type);
      expect(node.body, node.type, bodyScope, 'apply.body');
      break;
    }
    case 'loop': {
      expect(node.init, node.type, inner, 'loop.init');
      expect(node.bound, 'int', inner, 'loop.bound');
      const bodyScope = new Map(inner);
      bodyScope.set(node.iVar, 'int');
      bodyScope.set(node.accVar, node.type);
      expect(node.body, node.type, bodyScope, 'loop.body');
      break;
    }
    default:
      throw new Error(`unknown AST node kind ${node.kind}`);
  }
  const computed = node.kind === 'cmp' ? 'bool' : node.type;
  if (typeof computed !== 'string') throw new Error(`${node.kind} has no type`);
  return computed;
}

const CHILD_KEYS = {
  int_bin: ['left', 'right'],
  dbl_bin: ['left', 'right'],
  concat: ['left', 'right'],
  and: ['left', 'right'],
  or: ['left', 'right'],
  cmp: ['left', 'right'],
  int_neg: ['arg'],
  dbl_neg: ['arg'],
  not: ['arg'],
  str_len: ['arg'],
  if: ['cond', 'then', 'else'],
  arr_at: ['array', 'index'],
  arr_len: ['array'],
};

const SCOPED = {
  arr_fold: { outer: ['array', 'init'], inner: ['body'], bind: node => [[node.accVar, node.type], [node.elVar, 'int']] },
  apply: { outer: ['arg'], inner: ['body'], bind: node => [[node.fnVar, node.type]] },
  loop: { outer: ['init', 'bound'], inner: ['body'], bind: node => [[node.iVar, 'int'], [node.accVar, node.type]] },
};

// Every node with its path, result type and the variables in scope there.
export function enumerate(ast, scope = new Map(), path = []) {
  const out = [];
  const visit = (node, nodeScope, nodePath) => {
    if (!node || typeof node !== 'object') return;
    let type;
    try {
      type = typeOf(node, nodeScope);
    } catch {
      return;
    }
    out.push({ path: nodePath, node, type, scope: nodeScope });
    for (const key of CHILD_KEYS[node.kind] ?? []) {
      visit(node[key], nodeScope, [...nodePath, key]);
    }
    const scoped = SCOPED[node.kind];
    if (scoped) {
      for (const key of scoped.outer) visit(node[key], nodeScope, [...nodePath, key]);
      const innerScope = new Map(nodeScope);
      for (const [name, boundType] of scoped.bind(node)) innerScope.set(name, boundType);
      for (const key of scoped.inner) visit(node[key], innerScope, [...nodePath, key]);
    }
    if (Array.isArray(node.elems)) {
      node.elems.forEach((elem, index) => visit(elem, nodeScope, [...nodePath, 'elems', index]));
    }
  };
  visit(ast, scope, path);
  return out;
}

function pathKey(path) {
  return path.map(part => String(part)).join('.');
}

const lit = (type, value) => ({ kind: 'lit', type, value });
const param = (type) => ({ kind: 'param', type, name: PARAM_NAMES[type] });

function freshInt(rng) {
  return rng.pick([
    lit('int', rng.pick([0, 1, 2, 3, -1, 2147483647, -2147483648])),
    param('int'),
    { kind: 'int_bin', type: 'int', op: '+', left: param('int'), right: lit('int', 1) },
  ]);
}

function freshBool(rng) {
  return rng.pick([
    param('bool'),
    lit('bool', rng.chance(0.5)),
    {
      kind: 'cmp',
      type: 'bool',
      op: rng.pick(['lt', 'le', 'gt', 'ge', 'eq', 'ne']),
      left: param('int'),
      right: lit('int', rng.pick([0, 1, -1, 2147483647, -2147483648])),
    },
    { kind: 'and', type: 'bool', left: param('bool'), right: param('bool') },
  ]);
}

function freshOfType(type, rng) {
  if (type === 'int') return freshInt(rng);
  if (type === 'bool') return freshBool(rng);
  if (type === 'double') {
    return rng.pick([lit('double', rng.pick([0.0, 1.0, -1.0, 0.5])), param('double')]);
  }
  return rng.pick([lit('string', ''), param('string')]);
}

function duplicateOf(type, value, name) {
  // op(value, value) through a one-argument binding; the operator is the
  // type's own addition, so the result type cannot change.
  if (type === 'int') return { kind: 'int_bin', type, op: '+', left: value, right: value };
  if (type === 'double') return { kind: 'dbl_bin', type, op: '+', left: value, right: value };
  if (type === 'string') return { kind: 'concat', type, left: value, right: value };
  return { kind: 'and', type, left: value, right: value };
}

function identityOf(type, value) {
  if (type === 'int') return { kind: 'int_bin', type, op: '+', left: value, right: lit('int', 0) };
  if (type === 'double') return { kind: 'dbl_bin', type, op: '+', left: value, right: lit('double', 0.0) };
  if (type === 'string') return { kind: 'concat', type, left: value, right: lit('string', '') };
  return { kind: 'or', type, left: value, right: lit('bool', false) };
}

function edgeLiteral(type, rng) {
  if (type === 'int') return lit('int', rng.pick([0, 1, -1, 2147483647, -2147483648, 255, 65535]));
  if (type === 'bool') return lit('bool', rng.chance(0.5));
  if (type === 'double') return lit('double', rng.pick([0.0, -0.0, 1.0, -1.0, 0.5, 2.5]));
  return lit('string', rng.pick(['', 'a', '中', 'ab_cd', '\n', '😀']));
}

// A same-typed replacement for `target`, taken from `entries` (the same AST or
// a donor AST).  Only subtrees that typecheck in the target's scope qualify.
function pickReplacement(target, entries, rng, exclude) {
  const candidates = entries.filter(entry =>
    entry.type === target.type &&
    pathKey(entry.path) !== exclude &&
    entry.node !== target.node);
  const usable = [];
  for (const entry of candidates) {
    try {
      if (typeOf(entry.node, target.scope) === target.type) usable.push(entry);
    } catch {
      // Not valid in this scope.
    }
  }
  if (usable.length === 0) return null;
  return rng.pick(usable).node;
}

const COMMUTATIVE = {
  int_bin: new Set(['+', '*', '&', '|', '^']),
  dbl_bin: new Set(['+', '*']),
};

function isCommutative(node) {
  if (node.kind === 'and' || node.kind === 'or') return true;
  if (node.kind === 'cmp') return node.op === 'eq' || node.op === 'ne';
  const set = COMMUTATIVE[node.kind];
  return Boolean(set && set.has(node.op));
}

function applyOperator(name, ast, entries, rng, donors) {
  const inner = entries.filter(entry => entry.path.length > 0);
  const targets = inner.length > 0 ? inner : entries;
  switch (name) {
    case 'replace_same_type': {
      const target = rng.pick(targets);
      const replacement = pickReplacement(target, entries, rng, pathKey(target.path));
      if (!replacement) return null;
      return replaceAtPath(ast, target.path, replacement);
    }
    case 'splice_donor': {
      if (donors.length === 0) return null;
      const donorEntries = rng.pick(donors);
      const target = rng.pick(targets);
      // Donor subtrees may only mention the runtime parameters: those are in
      // scope everywhere, so no loop or fold variable can leak out.
      const usable = donorEntries.filter(entry =>
        entry.type === target.type &&
        [...freeVars(entry.node)].every(name => name.startsWith('p_')));
      if (usable.length === 0) return null;
      const replacement = rng.pick(usable).node;
      try {
        if (typeOf(replacement, target.scope) !== target.type) return null;
      } catch {
        return null;
      }
      return replaceAtPath(ast, target.path, replacement);
    }
    case 'wrap_if_same': {
      const target = rng.pick(targets);
      const cond = freshBool(rng);
      return replaceAtPath(ast, target.path, {
        kind: 'if',
        type: target.type,
        cond,
        then: target.node,
        else: target.node,
      });
    }
    case 'wrap_if_alt': {
      const target = rng.pick(targets);
      const cond = freshBool(rng);
      const alternative = rng.chance(0.5)
        ? freshOfType(target.type, rng)
        : pickReplacement(target, entries, rng, pathKey(target.path));
      if (!alternative) return null;
      return replaceAtPath(ast, target.path, {
        kind: 'if',
        type: target.type,
        cond,
        then: target.node,
        else: alternative,
      });
    }
    case 'wrap_apply_dup': {
      const target = rng.pick(targets);
      const name0 = `fn_${target.path.length}_${rng.int(0, 100000)}`;
      return replaceAtPath(ast, target.path, {
        kind: 'apply',
        type: target.type,
        fnVar: name0,
        arg: target.node,
        body: duplicateOf(target.type, { kind: 'var', type: target.type, name: name0 }),
      });
    }
    case 'wrap_loop': {
      const target = rng.pick(targets);
      const tag = rng.int(0, 100000);
      const accVar = `acc_${target.path.length}_${tag}`;
      const iVar = `i_${target.path.length}_${tag}`;
      return replaceAtPath(ast, target.path, {
        kind: 'loop',
        type: target.type,
        init: target.node,
        bound: rng.chance(0.5) ? lit('int', rng.int(0, 4)) : param('int'),
        iVar,
        accVar,
        body: rng.chance(0.5)
          ? { kind: 'var', type: target.type, name: accVar }
          : duplicateOf(target.type, { kind: 'var', type: target.type, name: accVar }),
      });
    }
    case 'wrap_array_index': {
      const candidates = targets.filter(entry => entry.type === 'int');
      if (candidates.length === 0) return null;
      const target = rng.pick(candidates);
      return replaceAtPath(ast, target.path, {
        kind: 'arr_at',
        type: 'int',
        array: { kind: 'arr_lit', type: 'intarray', elems: [target.node] },
        index: lit('int', 0),
      });
    }
    case 'wrap_fold': {
      const target = rng.pick(targets);
      const tag = rng.int(0, 100000);
      // The folded array holds ints; for a non-int target the element is a
      // fresh int and the accumulator starts at the target.
      const element = target.type === 'int' ? target.node : freshInt(rng);
      return replaceAtPath(ast, target.path, {
        kind: 'arr_fold',
        type: target.type,
        array: { kind: 'arr_lit', type: 'intarray', elems: [element] },
        init: target.node,
        accVar: `acc_${target.path.length}_${tag}`,
        elVar: `el_${target.path.length}_${tag}`,
        body: { kind: 'var', type: target.type, name: `acc_${target.path.length}_${tag}` },
      });
    }
    case 'negate': {
      const target = rng.pick(targets);
      if (target.type === 'int') {
        return replaceAtPath(ast, target.path, { kind: 'int_neg', type: 'int', arg: target.node });
      }
      if (target.type === 'double') {
        return replaceAtPath(ast, target.path, { kind: 'dbl_neg', type: 'double', arg: target.node });
      }
      if (target.type === 'bool') {
        return replaceAtPath(ast, target.path, { kind: 'not', type: 'bool', arg: target.node });
      }
      return null;
    }
    case 'commute': {
      const candidates = targets.filter(entry => isCommutative(entry.node));
      if (candidates.length === 0) return null;
      const target = rng.pick(candidates);
      return replaceAtPath(ast, target.path, { ...target.node, left: target.node.right, right: target.node.left });
    }
    case 'identity_bin': {
      const target = rng.pick(targets);
      return replaceAtPath(ast, target.path, identityOf(target.type, target.node));
    }
    case 'literal_edge': {
      const candidates = targets.filter(entry => entry.node.kind === 'lit');
      if (candidates.length === 0) return null;
      const target = rng.pick(candidates);
      const replacement = edgeLiteral(target.type, rng);
      if (astHash(replacement) === astHash(target.node)) return null;
      return replaceAtPath(ast, target.path, replacement);
    }
    default:
      return null;
  }
}

// The three checks every mutant must pass.  `inputs` are the case's runtime
// vectors; `contextCases`/`index` decide whether context rows are evaluated.
export function validateMutant(ast, type, inputs, options = {}) {
  try {
    if (typeOf(ast) !== type) return { ok: false, reason: 'type' };
  } catch (error) {
    return { ok: false, reason: `type: ${error.message}` };
  }
  if (!isWellDefinedAst(ast)) return { ok: false, reason: 'ill_defined' };
  try {
    for (const input of inputs) evaluateExpr(ast, {}, input);
  } catch (error) {
    return { ok: false, reason: `evaluate: ${error.message}` };
  }
  return { ok: true, reason: null };
}

// One named operator, with the same validation `mutateAst` applies.  Used by
// the tests and available for operator-specific scheduling.
export function mutateWith(name, ast, type, inputs, rng, options = {}) {
  const entries = enumerate(ast);
  if (entries.length === 0) return null;
  const donors = (options.donors ?? []).map(donor => enumerate(donor));
  const candidate = applyOperator(name, ast, entries, rng, donors);
  if (!candidate) return null;
  const check = validateMutant(candidate, type, inputs);
  if (!check.ok) return null;
  if (astHash(candidate) === astHash(ast)) return null;
  return { ast: candidate, ops: [name] };
}

// Apply `steps` operators.  Returns `{ ast, ops }` or null when nothing
// applicable was found.  Deterministic in `rng`.
export function mutateAst(ast, type, inputs, rng, options = {}) {
  const steps = options.steps ?? 1;
  const donorAsts = options.donors ?? [];
  const donors = donorAsts.map(donor => enumerate(donor));
  let current = ast;
  const ops = [];
  for (let step = 0; step < steps; step += 1) {
    const entries = enumerate(current);
    if (entries.length === 0) return null;
    const order = rng.shuffle([...OPERATORS]);
    let applied = null;
    for (const name of order) {
      const candidate = applyOperator(name, current, entries, rng, donors);
      if (!candidate) continue;
      const check = validateMutant(candidate, type, inputs);
      if (!check.ok) continue;
      applied = { name, ast: candidate };
      break;
    }
    if (!applied) break;
    if (astHash(applied.ast) === astHash(current)) continue;
    current = applied.ast;
    ops.push(applied.name);
  }
  if (ops.length === 0) return null;
  return { ast: current, ops };
}
