// Constrained semantics-preserving AST transformations. Every wrapper binds or
// duplicates only already-computed values, and arithmetic rewrites are limited
// to integer types where wrapping identities are exact.

import { astHash } from './ast.mjs';

const INT_TYPES = new Set(['i32', 'u32', 'i64', 'u64']);
const SIGNED_INT_TYPES = new Set(['i32', 'i64']);
const COMMUTATIVE_INT = new Set(['+', '*', '&', '|', '^']);

export const GENERIC_WRAPPERS = [
  'let_alias',
  'shadow',
  'tuple_destructure',
  'identity_fn',
  'option_match',
  'result_match',
  'if_true',
];

export const TRANSFORM_CONSTRAINTS = {
  let_alias: 'any',
  shadow: 'any',
  tuple_destructure: 'any',
  identity_fn: 'any',
  option_match: 'any',
  result_match: 'any',
  if_true: 'any',
  commute: 'integer-commutative-bin',
  add_zero: 'integer',
  double_neg: 'signed-integer',
};

function wrapNode(type, wrap, value) {
  return { kind: 'wrap', type, wrap, value };
}

function zeroLit(type) {
  if (type === 'i32' || type === 'u32' || type === 'byte' || type === 'char') {
    return { kind: 'lit', type, value: 0 };
  }
  return { kind: 'lit', type, value: '0' };
}

export function transformAst(ast, rng) {
  const type = ast.type;
  let current = ast;
  const ops = [];

  // Interior rewrite: commute operands of an integer commutative bin op.
  if (ast.kind === 'bin' && INT_TYPES.has(type) && COMMUTATIVE_INT.has(ast.op) && rng.bool(0.5)) {
    const swapped = { ...ast, left: ast.right, right: ast.left };
    if (astHash(swapped) !== astHash(current)) {
      current = swapped;
      ops.push('commute');
    }
  }

  const candidates = [...GENERIC_WRAPPERS];
  if (INT_TYPES.has(type)) candidates.push('add_zero');
  if (SIGNED_INT_TYPES.has(type)) candidates.push('double_neg');
  const chosen = rng.pick(candidates);
  ops.push(chosen);

  switch (chosen) {
    case 'add_zero':
      current = {
        kind: 'bin',
        type,
        op: '+',
        left: current,
        right: zeroLit(type),
      };
      break;
    case 'double_neg':
      current = {
        kind: 'un',
        type,
        op: 'neg',
        arg: { kind: 'un', type, op: 'neg', arg: current },
      };
      break;
    default:
      current = wrapNode(type, chosen, current);
      break;
  }
  return { ast: current, ops };
}

export function transformSummary(transformed) {
  return transformed.ops.length ? transformed.ops.join('+') : 'none';
}
