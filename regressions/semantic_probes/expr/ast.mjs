// Typed AST helpers: deterministic canonicalization, parameter binding,
// free-variable analysis, feature extraction and semantic shrink candidates.

import { createHash } from 'node:crypto';
import { wrapInt32 } from './interpreter.mjs';

export const SCALAR_TYPES = ['int', 'bool', 'double', 'string'];

export const DEFAULT_LITERALS = {
  int: 0,
  bool: false,
  double: 0.0,
  string: '',
};

export function canonicalString(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && Object.is(value, -0)) return '"-0"';
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalString).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalString(value[key])}`).join(',')}}`;
}

export function astHash(node) {
  return createHash('sha256').update(canonicalString(node)).digest('hex');
}

export function astSize(node) {
  if (!node || typeof node !== 'object') return 0;
  let total = 1;
  for (const key of ['left', 'right', 'arg', 'cond', 'then', 'else', 'array',
    'index', 'init', 'bound', 'body']) {
    if (node[key] && typeof node[key] === 'object') total += astSize(node[key]);
  }
  if (Array.isArray(node.elems)) {
    for (const elem of node.elems) total += astSize(elem);
  }
  return total;
}

export function hasParam(node) {
  if (!node) return false;
  if (node.kind === 'param') return true;
  for (const key of ['left', 'right', 'arg', 'cond', 'then', 'else', 'array',
    'index', 'init', 'bound', 'body']) {
    if (node[key] && hasParam(node[key])) return true;
  }
  if (Array.isArray(node.elems) && node.elems.some(hasParam)) return true;
  return false;
}

// Guard against generated or reduced ASTs whose evaluation is not total:
// integer / and % use a positive literal divisor, Double / uses a nonzero
// finite literal divisor, arrays are non-empty, and every child is valid.
export function isWellDefinedAst(node) {
  if (!node || typeof node !== 'object') return false;
  const checkBinary = () => isWellDefinedAst(node.left) && isWellDefinedAst(node.right);
  switch (node.kind) {
    case 'lit':
      if (node.type === 'int') {
        return Number.isInteger(node.value) &&
          node.value >= -2147483648 && node.value <= 2147483647;
      }
      if (node.type === 'bool') return typeof node.value === 'boolean';
      if (node.type === 'double') {
        return typeof node.value === 'number' && Number.isFinite(node.value);
      }
      if (node.type === 'string') return typeof node.value === 'string';
      return false;
    case 'param':
    case 'var':
      return typeof node.name === 'string' &&
        ['int', 'bool', 'double', 'string'].includes(node.type);
    case 'trap':
      // Equivalence-modulo-inputs poison; see emi.mjs.  It carries the type of
      // the dead subtree it replaces and a site tag for the abort message.
      // A dead subtree can be an array, so `intarray` is allowed here.
      return typeof node.tag === 'string' &&
        ['int', 'bool', 'double', 'string', 'intarray'].includes(node.type);
    case 'int_bin':
      if (!checkBinary()) return false;
      if (node.op === '/' || node.op === '%') {
        return node.right.kind === 'lit' &&
          node.right.type === 'int' &&
          node.right.value > 0;
      }
      return ['+', '-', '*', '&', '|', '^', '<<', '>>'].includes(node.op);
    case 'dbl_bin':
      if (!checkBinary()) return false;
      if (node.op === '/') {
        return node.right.kind === 'lit' &&
          node.right.type === 'double' &&
          Number.isFinite(node.right.value) &&
          node.right.value !== 0;
      }
      return ['+', '-', '*'].includes(node.op);
    case 'int_neg':
    case 'dbl_neg':
    case 'not':
    case 'str_len':
      return isWellDefinedAst(node.arg);
    case 'and':
    case 'or':
    case 'cmp':
    case 'concat':
      return checkBinary();
    case 'if':
      return isWellDefinedAst(node.cond) &&
        isWellDefinedAst(node.then) &&
        isWellDefinedAst(node.else);
    case 'arr_lit':
      return Array.isArray(node.elems) && node.elems.length > 0 &&
        node.elems.every(isWellDefinedAst);
    case 'arr_at':
      return isWellDefinedAst(node.array) && isWellDefinedAst(node.index);
    case 'arr_len':
      return isWellDefinedAst(node.array);
    case 'arr_fold':
      return isWellDefinedAst(node.array) &&
        isWellDefinedAst(node.init) &&
        isWellDefinedAst(node.body);
    case 'apply':
      return isWellDefinedAst(node.arg) && isWellDefinedAst(node.body);
    case 'loop':
      return isWellDefinedAst(node.init) &&
        isWellDefinedAst(node.bound) &&
        isWellDefinedAst(node.body);
    default:
      return false;
  }
}

export function featuresOf(node, out = new Set()) {
  if (!node) return out;
  if (node.kind === 'param') out.add('param');
  if (node.kind === 'arr_lit') out.add('array');
  if (node.kind === 'arr_fold') out.add('foreach');
  if (node.kind === 'apply') out.add('closure');
  if (node.kind === 'apply' || node.kind === 'arr_fold') out.add('generic');
  if (node.kind === 'loop') out.add('loop');
  if (node.kind === 'arr_fold') out.add('array');
  for (const key of ['left', 'right', 'arg', 'cond', 'then', 'else', 'array',
    'index', 'init', 'bound', 'body']) {
    if (node[key]) featuresOf(node[key], out);
  }
  if (Array.isArray(node.elems)) {
    for (const elem of node.elems) featuresOf(elem, out);
  }
  return out;
}

export function bindParams(node, input) {
  if (!node) return node;
  if (node.kind === 'param') {
    if (!Object.prototype.hasOwnProperty.call(input, node.name)) {
      throw new Error(`cannot bind missing parameter ${node.name}`);
    }
    const value = node.type === 'int'
      ? wrapInt32(input[node.name])
      : input[node.name];
    return { kind: 'lit', type: node.type, value };
  }
  if (node.kind === 'lit' || node.kind === 'var') return node;
  if (node.kind === 'arr_lit') {
    return { ...node, elems: node.elems.map(item => bindParams(item, input)) };
  }
  if (node.kind === 'int_bin' || node.kind === 'dbl_bin' ||
      node.kind === 'concat' || node.kind === 'and' || node.kind === 'or' ||
      node.kind === 'cmp') {
    return {
      ...node,
      left: bindParams(node.left, input),
      right: bindParams(node.right, input),
    };
  }
  if (node.kind === 'int_neg' || node.kind === 'dbl_neg' ||
      node.kind === 'not' || node.kind === 'str_len') {
    return { ...node, arg: bindParams(node.arg, input) };
  }
  if (node.kind === 'if') {
    return {
      ...node,
      cond: bindParams(node.cond, input),
      then: bindParams(node.then, input),
      else: bindParams(node.else, input),
    };
  }
  if (node.kind === 'arr_at') {
    return {
      ...node,
      array: bindParams(node.array, input),
      index: bindParams(node.index, input),
    };
  }
  if (node.kind === 'arr_len') {
    return { ...node, array: bindParams(node.array, input) };
  }
  if (node.kind === 'arr_fold') {
    return {
      ...node,
      array: bindParams(node.array, input),
      init: bindParams(node.init, input),
      body: bindParams(node.body, input),
    };
  }
  if (node.kind === 'apply') {
    return {
      ...node,
      arg: bindParams(node.arg, input),
      body: bindParams(node.body, input),
    };
  }
  if (node.kind === 'loop') {
    return {
      ...node,
      init: bindParams(node.init, input),
      bound: bindParams(node.bound, input),
      body: bindParams(node.body, input),
    };
  }
  throw new Error(`unknown AST node kind ${node.kind}`);
}

export function freeVars(node, bound = new Set(), out = new Set()) {
  if (!node) return out;
  if (node.kind === 'var') {
    if (!bound.has(node.name)) out.add(node.name);
    return out;
  }
  if (node.kind === 'lit' || node.kind === 'param') return out;
  if (node.kind === 'arr_lit') {
    for (const elem of node.elems) freeVars(elem, bound, out);
    return out;
  }
  if (node.kind === 'int_bin' || node.kind === 'dbl_bin' ||
      node.kind === 'concat' || node.kind === 'and' || node.kind === 'or' ||
      node.kind === 'cmp') {
    freeVars(node.left, bound, out);
    freeVars(node.right, bound, out);
    return out;
  }
  if (node.kind === 'int_neg' || node.kind === 'dbl_neg' ||
      node.kind === 'not' || node.kind === 'str_len') {
    return freeVars(node.arg, bound, out);
  }
  if (node.kind === 'if') {
    freeVars(node.cond, bound, out);
    freeVars(node.then, bound, out);
    freeVars(node.else, bound, out);
    return out;
  }
  if (node.kind === 'arr_at') {
    freeVars(node.array, bound, out);
    freeVars(node.index, bound, out);
    return out;
  }
  if (node.kind === 'arr_len') return freeVars(node.array, bound, out);
  if (node.kind === 'arr_fold') {
    freeVars(node.array, bound, out);
    freeVars(node.init, bound, out);
    const inner = new Set(bound);
    inner.add(node.accVar);
    inner.add(node.elVar);
    freeVars(node.body, inner, out);
    return out;
  }
  if (node.kind === 'apply') {
    freeVars(node.arg, bound, out);
    const inner = new Set(bound);
    inner.add(node.fnVar);
    freeVars(node.body, inner, out);
    return out;
  }
  if (node.kind === 'loop') {
    freeVars(node.init, bound, out);
    freeVars(node.bound, bound, out);
    const inner = new Set(bound);
    inner.add(node.iVar);
    inner.add(node.accVar);
    freeVars(node.body, inner, out);
    return out;
  }
  throw new Error(`unknown AST node kind ${node.kind}`);
}

function childRefs(node) {
  switch (node.kind) {
    case 'lit':
    case 'param':
    case 'var':
      return [];
    case 'int_bin':
    case 'dbl_bin':
    case 'concat':
    case 'and':
    case 'or':
    case 'cmp':
      return [['left', node.left], ['right', node.right]];
    case 'int_neg':
    case 'dbl_neg':
    case 'not':
    case 'str_len':
      return [['arg', node.arg]];
    case 'if':
      return [['cond', node.cond], ['then', node.then], ['else', node.else]];
    case 'arr_lit':
      return node.elems.map((item, idx) => [[idx], item]);
    case 'arr_at':
      return [['array', node.array], ['index', node.index]];
    case 'arr_len':
      return [['array', node.array]];
    case 'arr_fold':
      return [['array', node.array], ['init', node.init], ['body', node.body]];
    case 'apply':
      return [['arg', node.arg], ['body', node.body]];
    case 'loop':
      return [['init', node.init], ['bound', node.bound], ['body', node.body]];
    default:
      throw new Error(`unknown AST node kind ${node.kind}`);
  }
}

function walkScoped(node, path, scope, visit) {
  visit(node, path, scope);
  if (node.kind === 'arr_fold') {
    walkScoped(node.array, [...path, 'array'], scope, visit);
    walkScoped(node.init, [...path, 'init'], scope, visit);
    const inner = new Set(scope);
    inner.add(node.accVar);
    inner.add(node.elVar);
    walkScoped(node.body, [...path, 'body'], inner, visit);
    return;
  }
  if (node.kind === 'apply') {
    walkScoped(node.arg, [...path, 'arg'], scope, visit);
    const inner = new Set(scope);
    inner.add(node.fnVar);
    walkScoped(node.body, [...path, 'body'], inner, visit);
    return;
  }
  if (node.kind === 'loop') {
    walkScoped(node.init, [...path, 'init'], scope, visit);
    walkScoped(node.bound, [...path, 'bound'], scope, visit);
    const inner = new Set(scope);
    inner.add(node.iVar);
    inner.add(node.accVar);
    walkScoped(node.body, [...path, 'body'], inner, visit);
    return;
  }
  for (const [key, child] of childRefs(node)) {
    if (Array.isArray(key)) {
      walkScoped(child, [...path, 'elems', key[0]], scope, visit);
    } else {
      walkScoped(child, [...path, key], scope, visit);
    }
  }
}

export function replaceAtPath(node, path, replacement) {
  if (path.length === 0) return replacement;
  const [key, ...rest] = path;
  if (key === 'elems') {
    const index = rest[0];
    const elems = node.elems.slice();
    elems[index] = replaceAtPath(node.elems[index], rest.slice(1), replacement);
    return { ...node, elems };
  }
  return { ...node, [key]: replaceAtPath(node[key], rest, replacement) };
}

function replacementConstants(type) {
  const scalar = value => ({ kind: 'lit', type, value });
  switch (type) {
    case 'int':
      return [0, 1, -1].map(scalar);
    case 'bool':
      return [false, true].map(scalar);
    case 'double':
      return [0.0, 1.0, -1.0].map(scalar);
    case 'string':
      return ['', 'a'].map(scalar);
    case 'intarray':
      return [{
        kind: 'arr_lit',
        type: 'intarray',
        elems: [{ kind: 'lit', type: 'int', value: 0 }],
      }];
    default:
      return [];
  }
}

// Enumerate strictly smaller ASTs reachable by replacing one subtree with a
// same-typed literal or a same-typed descendant that is in scope there.
export function shrinkCandidates(root, { limit = 1000 } = {}) {
  const originalSize = astSize(root);
  const seen = new Set([astHash(root)]);
  const candidates = [];
  const occurrences = [];
  walkScoped(root, [], new Set(), (node, path, scope) => {
    occurrences.push({ node, path, scope });
  });

  for (const target of occurrences) {
    const targetSize = astSize(target.node);
    if (targetSize <= 1) continue;
    const replacements = replacementConstants(target.node.type);
    const descendants = [];
    walkScoped(target.node, [], new Set(), (node, path, _scope) => {
      if (path.length === 0) return;
      if (node.type === target.node.type) descendants.push(node);
    });
    for (const candidate of descendants) {
      const free = freeVars(candidate);
      let valid = true;
      for (const name of free) {
        if (!target.scope.has(name)) {
          valid = false;
          break;
        }
      }
      if (valid) replacements.push(candidate);
    }
    for (const replacement of replacements) {
      if (astSize(replacement) >= targetSize) continue;
      const next = replaceAtPath(root, target.path, replacement);
      if (astSize(next) >= originalSize) continue;
      if (!isWellDefinedAst(next)) continue;
      const hash = astHash(next);
      if (seen.has(hash)) continue;
      seen.add(hash);
      candidates.push(next);
    }
  }

  candidates.sort((a, b) => {
    const sizeDiff = astSize(a) - astSize(b);
    if (sizeDiff !== 0) return sizeDiff;
    return astHash(a).localeCompare(astHash(b));
  });
  return candidates.slice(0, limit);
}
