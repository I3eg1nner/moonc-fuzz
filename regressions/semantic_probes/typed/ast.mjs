// Typed AST helpers shared by the generator, interpreter and emitter.

import { createHash } from 'node:crypto';

export const SCALAR_TYPES = [
  'i32', 'u32', 'i64', 'u64', 'f32', 'f64',
  'byte', 'char', 'bytes', 'bool',
];

export const ALL_TYPES = [
  ...SCALAR_TYPES,
  'string', 'tuple', 'point', 'shape', 'opt', 'result',
];

export const MOON_TYPE = {
  i32: 'Int32',
  u32: 'UInt32',
  i64: 'Int64',
  u64: 'UInt64',
  f32: 'Float',
  f64: 'Double',
  byte: 'Byte',
  char: 'Char',
  bytes: 'Bytes',
  string: 'String',
  bool: 'Bool',
  tuple: '(Int32, Int32)',
  point: 'Point',
  shape: 'Shape',
  opt: 'Int32?',
  result: 'Result[Int32, String]',
};

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map(stableStringify).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return '{' + keys.map(key => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
}

export function astHash(ast) {
  return createHash('sha256').update(stableStringify(ast)).digest('hex');
}

export function astSize(ast) {
  if (ast === null || typeof ast !== 'object') return 0;
  let size = 1;
  for (const key of Object.keys(ast)) {
    if (key === 'name' || key === 'op') continue;
    const value = ast[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        size += item && typeof item === 'object' ? astSize(item) : 0;
      }
    } else if (value && typeof value === 'object') {
      size += astSize(value);
    }
  }
  return size;
}

export function featuresOf(ast) {
  const out = new Set();
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.kind) out.add(node.kind);
    switch (node.kind) {
      case 'bin':
        out.add(`bin:${node.type}:${node.op}`);
        visit(node.left);
        visit(node.right);
        break;
      case 'un':
        out.add(`un:${node.type}:${node.op}`);
        visit(node.arg);
        break;
      case 'cast':
        out.add(`cast:${node.op}`);
        visit(node.arg);
        break;
      case 'cmp':
        out.add(`cmp:${node.op}`);
        visit(node.left);
        visit(node.right);
        break;
      case 'if':
        visit(node.cond);
        visit(node.then);
        visit(node.else);
        break;
      case 'tuple_probe':
        visit(node.left);
        visit(node.right);
        break;
      case 'point_probe':
        visit(node.x);
        visit(node.y);
        visit(node.dx);
        break;
      case 'shape_probe':
        visit(node.a);
        visit(node.b);
        visit(node.bias);
        visit(node.fallback);
        break;
      case 'option_probe':
        visit(node.value);
        visit(node.offset);
        visit(node.fallback);
        break;
      case 'result_probe':
        visit(node.value);
        visit(node.offset);
        visit(node.fallback);
        break;
      case 'match_probe':
        visit(node.a);
        visit(node.b);
        visit(node.limit);
        break;
      case 'generic_probe':
        for (const item of node.items) {
          visit(item.value);
          visit(item.weight);
        }
        break;
      case 'trait_dynamic_probe':
        for (const item of node.items) {
          visit(item.value);
          visit(item.weight);
        }
        break;
      case 'error_probe':
        visit(node.amount);
        break;
      case 'async_probe':
        visit(node.value);
        break;
      case 'mutable_probe':
        visit(node.init);
        for (const step of node.steps) visit(step.value);
        break;
      case 'wrap': {
        out.add(`wrap:${node.wrap}`);
        const inner = node.value ?? node.inner;
        visit(inner);
        break;
      }
      default:
        break;
    }
  };
  visit(ast);
  return [...out].sort();
}

export function typeOf(ast) {
  if (!ast || typeof ast !== 'object' || typeof ast.type !== 'string') {
    throw new Error('AST node has no type');
  }
  return ast.type;
}
