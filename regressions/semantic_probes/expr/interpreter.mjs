// Independent typed AST interpreter for the MoonBit expression probes.
// The semantics here mirror the documented MoonBit/core contract, not any
// backend implementation:
//   - Int32 arithmetic wraps modulo 2^32, division truncates toward zero,
//     remainder has the sign of the dividend, shifts mask the shift count to
//     the low 5 bits.
//   - Double values are IEEE-754 binary64; NaN is compared by category only.
//   - String length and code_units() count UTF-16 code units.

import { Buffer } from 'node:buffer';

export const PARAM_NAMES = {
  int: 'p_i',
  bool: 'p_b',
  double: 'p_d',
  string: 'p_s',
};

export function wrapInt32(value) {
  const big = typeof value === 'bigint' ? value : BigInt(Math.trunc(Number(value)));
  return Number(BigInt.asIntN(32, big));
}

export function loopBound(value) {
  const x = wrapInt32(value);
  const m = x % 5;
  return m < 0 ? -m : m;
}

export function encodeUtf16(text) {
  let units = '';
  for (let i = 0; i < text.length; i++) {
    units += text.charCodeAt(i).toString(16).padStart(4, '0');
  }
  return `${text.length}:${units}`;
}

export function doubleBitsHex(x) {
  const buffer = Buffer.alloc(8);
  buffer.writeDoubleBE(x, 0);
  return buffer.readBigUInt64BE(0).toString(16);
}

export function canonicalValue(type, value) {
  switch (type) {
    case 'int':
      return String(wrapInt32(value));
    case 'bool':
      return value ? 'true' : 'false';
    case 'double':
      if (Number.isNaN(value)) return 'nan';
      return doubleBitsHex(value);
    case 'string':
      return encodeUtf16(value);
    default:
      throw new Error(`cannot canonicalize type ${type}`);
  }
}

function intBinary(op, a, b) {
  const x = wrapInt32(a);
  const y = wrapInt32(b);
  switch (op) {
    case '+':
      return wrapInt32(BigInt(x) + BigInt(y));
    case '-':
      return wrapInt32(BigInt(x) - BigInt(y));
    case '*':
      return wrapInt32(BigInt(x) * BigInt(y));
    case '/':
      if (y === 0) throw new Error('division by zero in AST');
      if (x === -2147483648 && y === -1) {
        throw new Error('non-portable MinInt32 / -1 must not be generated');
      }
      return wrapInt32(BigInt(x) / BigInt(y));
    case '%':
      if (y === 0) throw new Error('remainder by zero in AST');
      if (x === -2147483648 && y === -1) {
        throw new Error('non-portable MinInt32 % -1 must not be generated');
      }
      return wrapInt32(BigInt(x) % BigInt(y));
    case '&':
      return wrapInt32(BigInt(x) & BigInt(y));
    case '|':
      return wrapInt32(BigInt(x) | BigInt(y));
    case '^':
      return wrapInt32(BigInt(x) ^ BigInt(y));
    case '<<':
      return wrapInt32(BigInt(x) << BigInt(y & 31));
    case '>>':
      return x >> (y & 31);
    default:
      throw new Error(`unknown int op ${op}`);
  }
}

function compare(op, a, b) {
  switch (op) {
    case 'lt': return a < b;
    case 'le': return a <= b;
    case 'gt': return a > b;
    case 'ge': return a >= b;
    case 'eq': return a === b;
    case 'ne': return a !== b;
    default: throw new Error(`unknown comparison op ${op}`);
  }
}

// `observer` is optional and never changes the value: it only reports which
// subtrees are evaluated (`visited`) and which are skipped by a branch
// decision (`skipped`, called with the environment in force at that point).
// The equivalence-modulo-inputs variant builder uses it to find code that the
// chosen input never executes; every other caller omits it.
export function evaluateExpr(node, env, input, observer = null) {
  if (observer?.visited) observer.visited(node);
  switch (node.kind) {
    case 'lit':
      return node.value;
    case 'param':
      if (!Object.prototype.hasOwnProperty.call(input, node.name)) {
        throw new Error(`missing input for ${node.name}`);
      }
      return input[node.name];
    case 'var':
      if (!Object.prototype.hasOwnProperty.call(env, node.name)) {
        throw new Error(`unbound variable ${node.name}`);
      }
      return env[node.name];
    case 'trap':
      // Only ever placed in code the chosen input does not execute.  Reaching
      // it means the variant was not equivalent modulo that input.
      throw new Error(`emi trap executed: ${node.tag ?? ''}`);
    case 'int_bin':
      return intBinary(node.op, evaluateExpr(node.left, env, input, observer),
        evaluateExpr(node.right, env, input, observer));
    case 'int_neg':
      return wrapInt32(-BigInt(wrapInt32(evaluateExpr(node.arg, env, input, observer))));
    case 'dbl_bin': {
      const a = evaluateExpr(node.left, env, input, observer);
      const b = evaluateExpr(node.right, env, input, observer);
      switch (node.op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return a / b;
        default: throw new Error(`unknown double op ${node.op}`);
      }
    }
    case 'dbl_neg':
      return -evaluateExpr(node.arg, env, input, observer);
    case 'not':
      return !evaluateExpr(node.arg, env, input, observer);
    case 'and': {
      const a = evaluateExpr(node.left, env, input, observer);
      if (!a) {
        if (observer?.skipped) observer.skipped(node.right, a, env, input);
        return a;
      }
      return evaluateExpr(node.right, env, input, observer);
    }
    case 'or': {
      const a = evaluateExpr(node.left, env, input, observer);
      if (a) {
        if (observer?.skipped) observer.skipped(node.right, a, env, input);
        return a;
      }
      return evaluateExpr(node.right, env, input, observer);
    }
    case 'cmp':
      return compare(node.op,
        evaluateExpr(node.left, env, input, observer),
        evaluateExpr(node.right, env, input, observer));
    case 'concat':
      return evaluateExpr(node.left, env, input, observer) +
        evaluateExpr(node.right, env, input, observer);
    case 'str_len':
      return evaluateExpr(node.arg, env, input, observer).length;
    case 'if': {
      const taken = evaluateExpr(node.cond, env, input, observer);
      const live = taken ? node.then : node.else;
      const dead = taken ? node.else : node.then;
      const value = evaluateExpr(live, env, input, observer);
      if (observer?.skipped) observer.skipped(dead, value, env, input);
      return value;
    }
    case 'arr_lit':
      return node.elems.map(item => wrapInt32(evaluateExpr(item, env, input, observer)));
    case 'arr_at': {
      const array = evaluateExpr(node.array, env, input, observer);
      const raw = wrapInt32(evaluateExpr(node.index, env, input, observer));
      const len = array.length;
      if (len <= 0) throw new Error('arr_at on empty array');
      const m = raw % len;
      const idx = m < 0 ? m + len : m;
      return wrapInt32(array[idx]);
    }
    case 'arr_len':
      return evaluateExpr(node.array, env, input, observer).length;
    case 'arr_fold': {
      const array = evaluateExpr(node.array, env, input, observer);
      let acc = evaluateExpr(node.init, env, input, observer);
      for (const el of array) {
        const inner = { ...env, [node.accVar]: acc, [node.elVar]: el };
        acc = evaluateExpr(node.body, inner, input, observer);
      }
      return acc;
    }
    case 'apply': {
      const arg = evaluateExpr(node.arg, env, input, observer);
      const inner = { ...env, [node.fnVar]: arg };
      return evaluateExpr(node.body, inner, input, observer);
    }
    case 'loop': {
      let acc = evaluateExpr(node.init, env, input, observer);
      const bound = loopBound(evaluateExpr(node.bound, env, input, observer));
      if (bound === 0 && observer?.skipped) observer.skipped(node.body, acc, env, input);
      for (let i = 0; i < bound; i++) {
        const inner = { ...env, [node.iVar]: i, [node.accVar]: acc };
        acc = evaluateExpr(node.body, inner, input, observer);
      }
      return acc;
    }
    default:
      throw new Error(`unknown AST node kind ${node.kind}`);
  }
}

export function evaluateCanonical(node, type, input) {
  return canonicalValue(type, evaluateExpr(node, {}, input));
}
