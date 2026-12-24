// Independent reference model for typed ASTs. It deliberately shares no code
// with the MoonBit emitter; expected values are computed from AST directly.

function toBig(x) {
  return typeof x === 'bigint' ? x : BigInt(Math.trunc(x));
}
export function i32Wrap(x) {
  return Number(BigInt.asIntN(32, toBig(x)));
}
export function u32Wrap(x) {
  return Number(BigInt.asUintN(32, toBig(x)));
}
function i64Wrap(x) {
  return BigInt.asIntN(64, typeof x === 'bigint' ? x : BigInt(x));
}
function u64Wrap(x) {
  return BigInt.asUintN(64, typeof x === 'bigint' ? x : BigInt(x));
}

function hex(value, width) {
  return BigInt(value).toString(16).padStart(width, '0');
}

export function f32Bits(value) {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setFloat32(0, Math.fround(value), false);
  return view.getUint32(0, false);
}

export function f64Bits(value) {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setFloat64(0, value, false);
  return view.getBigUint64(0, false);
}

export function bitsToF32(bitsHex) {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setUint32(0, Number.parseInt(bitsHex, 16) >>> 0, false);
  return view.getFloat32(0, false);
}

export function bitsToF64(bitsHex) {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setBigUint64(0, BigInt('0x' + bitsHex), false);
  return view.getFloat64(0, false);
}

function wrapInt(type, value) {
  switch (type) {
    case 'i32': return i32Wrap(value);
    case 'u32': return u32Wrap(value);
    case 'i64': return i64Wrap(value);
    case 'u64': return u64Wrap(value);
    default: throw new Error(`not an integer type: ${type}`);
  }
}

function intBig(value) {
  return typeof value === 'bigint' ? value : BigInt(value);
}

function applyBin(type, op, a, b) {
  if (type === 'f32' || type === 'f64') {
    const round = type === 'f32' ? Math.fround : x => x;
    const x = round(a);
    const y = round(b);
    if (op === '+') return round(x + y);
    if (op === '-') return round(x - y);
    if (op === '*') return round(x * y);
    throw new Error(`unknown float op ${op}`);
  }
  const width = type === 'i32' || type === 'u32' ? 32 : 64;
  const x = intBig(a);
  const y = intBig(b);
  let result;
  switch (op) {
    case '+': result = x + y; break;
    case '-': result = x - y; break;
    case '*': result = x * y; break;
    case '&': result = x & y; break;
    case '|': result = x | y; break;
    case '^': result = x ^ y; break;
    default: throw new Error(`unknown int op ${op}`);
  }
  if (width === 32) {
    return type === 'i32'
      ? Number(BigInt.asIntN(32, result))
      : Number(BigInt.asUintN(32, result));
  }
  return type === 'i64' ? i64Wrap(result) : u64Wrap(result);
}

function evalLit(node) {
  switch (node.type) {
    case 'i32': return i32Wrap(node.value);
    case 'u32': return u32Wrap(node.value);
    case 'i64': return i64Wrap(BigInt(node.value));
    case 'u64': return u64Wrap(BigInt(node.value));
    case 'f32': return bitsToF32(node.bits);
    case 'f64': return bitsToF64(node.bits);
    case 'byte': return node.value & 0xff;
    case 'char': return node.value >>> 0;
    case 'bytes': return [...node.value];
    case 'string': return String(node.value);
    case 'bool': return Boolean(node.value);
    case 'tuple': return [i32Wrap(node.value[0]), i32Wrap(node.value[1])];
    case 'point': return { x: i32Wrap(node.value.x), y: i32Wrap(node.value.y) };
    default: throw new Error(`unknown literal type ${node.type}`);
  }
}

function evalCast(node) {
  const value = evaluate(node.arg);
  switch (node.op) {
    case 'i32_to_i64': return i64Wrap(BigInt(value));
    case 'i64_to_i32': return i32Wrap(value);
    case 'i32_to_u32': return u32Wrap(value);
    case 'u32_to_i32': return i32Wrap(value);
    case 'i64_to_u64': return u64Wrap(value);
    case 'u64_to_i64': return i64Wrap(value);
    case 'i32_to_byte': return value & 0xff;
    case 'byte_to_i32': return i32Wrap(value);
    case 'char_to_i32': return i32Wrap(value);
    case 'i32_to_char': {
      const code = i32Wrap(value);
      return code >= 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? code : 63;
    }
    default: throw new Error(`unknown cast ${node.op}`);
  }
}

function scoreOf(impl, value, weight) {
  const v = i32Wrap(value);
  if (impl === 'meter') return v;
  if (impl === 'gain') return i32Wrap(i32Wrap(Math.imul(v, i32Wrap(weight))) + 1);
  throw new Error(`unknown trait impl ${impl}`);
}

function evalNode(node) {
  switch (node.kind) {
    case 'lit':
      return evalLit(node);
    case 'bin':
      return applyBin(node.type, node.op, evaluate(node.left), evaluate(node.right));
    case 'un': {
      const v = evaluate(node.arg);
      if (node.type === 'f32') return Math.fround(-v);
      if (node.type === 'f64') return -v;
      return wrapInt(node.type, -intBig(v));
    }
    case 'cast':
      return evalCast(node);
    case 'cmp': {
      const a = evaluate(node.left);
      const b = evaluate(node.right);
      switch (node.op) {
        case '<': return a < b;
        case '<=': return a <= b;
        case '>': return a > b;
        case '>=': return a >= b;
        case '==': return a === b;
        case '!=': return a !== b;
        default: throw new Error(`unknown cmp ${node.op}`);
      }
    }
    case 'if':
      return evaluate(node.cond) ? evaluate(node.then) : evaluate(node.else);
    case 'tuple_probe': {
      const a = evaluate(node.left);
      const b = evaluate(node.right);
      return [a, b];
    }
    case 'point_probe': {
      const x = evaluate(node.x);
      const y = evaluate(node.y);
      const dx = evaluate(node.dx);
      return { x: i32Wrap(x + dx), y };
    }
    case 'shape_probe': {
      const a = evaluate(node.a);
      const b = evaluate(node.b);
      const bias = evaluate(node.bias);
      const fallback = evaluate(node.fallback);
      if (node.tag === 'num') return i32Wrap(a + bias);
      if (node.tag === 'pair') {
        return i32Wrap((a > b ? a - b : b - a) + bias);
      }
      return fallback;
    }
    case 'option_probe': {
      const value = evaluate(node.value);
      const offset = evaluate(node.offset);
      const fallback = evaluate(node.fallback);
      if (!node.present) return fallback;
      if (value >= node.threshold) return i32Wrap(value + offset);
      return i32Wrap(value - offset);
    }
    case 'result_probe': {
      const value = evaluate(node.value);
      const offset = evaluate(node.offset);
      const fallback = evaluate(node.fallback);
      if (node.ok) return i32Wrap(value + offset);
      return i32Wrap(fallback + node.err.length);
    }
    case 'match_probe': {
      const a = evaluate(node.a);
      const b = evaluate(node.b);
      const limit = evaluate(node.limit);
      if (!node.present) {
        return i32Wrap(i32Wrap(a + limit) * 10 + 3);
      }
      let result;
      let hits;
      if (i32Wrap(a + b) > limit) {
        result = i32Wrap(i32Wrap(a * 2) + b);
        hits = 1;
      } else {
        result = i32Wrap(a - b);
        hits = 2;
      }
      return i32Wrap(i32Wrap(result * 10) + hits);
    }
    case 'generic_probe': {
      const [a, b] = node.items;
      if (node.mode === 'single') {
        return scoreOf(node.impl, evaluate(a.value), a.weight ? evaluate(a.weight) : 0);
      }
      const sa = scoreOf(node.impl, evaluate(a.value), a.weight ? evaluate(a.weight) : 0);
      const sb = scoreOf(node.impl, evaluate(b.value), b.weight ? evaluate(b.weight) : 0);
      return i32Wrap(i32Wrap(sa * 31) + sb);
    }
    case 'trait_dynamic_probe': {
      const items = node.items.map(item => ({
        impl: item.impl,
        value: evaluate(item.value),
        weight: item.weight ? evaluate(item.weight) : 0,
      }));
      const scores = items.map(item => scoreOf(item.impl, item.value, item.weight));
      if (node.swap && scores.length >= 2) {
        const tmp = scores[0];
        scores[0] = scores[1];
        scores[1] = tmp;
      }
      let total = 0;
      for (const score of scores) total = i32Wrap(i32Wrap(total * 31) + score);
      return total;
    }
    case 'bytes_probe': {
      const mask = node.mask & 0xff;
      return node.bytes.map(v => (v ^ mask) & 0xff);
    }
    case 'array_view_probe': {
      const arr = node.elements.map(i32Wrap);
      arr[node.writeIndex] = i32Wrap(node.writeValue);
      const view = arr.slice(node.start, node.end);
      return `${view.length}:${node.start}:${view.map(v => String(v)).join(',')}`;
    }
    case 'string_view_probe': {
      const units = [];
      let charIndex = 0;
      let startUnit = -1;
      let endUnit = -1;
      for (const ch of node.text) {
        const code = ch.codePointAt(0);
        if (charIndex === node.startChar) startUnit = units.length;
        if (charIndex === node.endChar) endUnit = units.length;
        if (code > 0xffff) {
          const hi = Math.floor((code - 0x10000) / 0x400) + 0xd800;
          const lo = ((code - 0x10000) % 0x400) + 0xdc00;
          units.push(hi, lo);
        } else {
          units.push(code);
        }
        charIndex += 1;
      }
      if (startUnit < 0 && node.startChar === charIndex) startUnit = units.length;
      if (endUnit < 0 && node.endChar === charIndex) endUnit = units.length;
      if (startUnit < 0 || endUnit < 0 || startUnit > endUnit) {
        throw new Error('invalid string view bounds');
      }
      const slice = units.slice(startUnit, endUnit);
      const sum = slice.reduce((a, b) => a + b, 0);
      const charLength = [...String.fromCharCode(...slice)].length;
      return `${slice.length}:${charLength}:${sum}`;
    }
    case 'error_probe': {
      const code = node.code | 0;
      const amount = evaluate(node.amount);
      const log = ['open'];
      let value;
      if (code < 0) {
        log.push('close', 'caught');
        value = i32Wrap(i32Wrap(code * 10) + amount);
      } else if (code === 0) {
        log.push('zero', 'close');
        value = amount;
      } else {
        log.push('commit', 'close');
        value = i32Wrap(amount + code);
      }
      return `${value}:${log.join('+')}`;
    }
    case 'async_probe': {
      let value = evaluate(node.value);
      value = i32Wrap(value + node.delta);
      if (node.stages >= 2) value = i32Wrap(value * node.factor);
      return value;
    }
    case 'mutable_probe': {
      let state = evaluate(node.init);
      for (const step of node.steps) {
        const v = evaluate(step.value);
        if (step.op === 'add') state = i32Wrap(state + v);
        else if (step.op === 'sub') state = i32Wrap(state - v);
        else if (step.op === 'mul') state = Math.imul(state, v);
        else throw new Error(`unknown mutable op ${step.op}`);
      }
      return state;
    }
    case 'wrap': {
      const inner = node.value ?? node.inner;
      return evaluate(inner);
    }
    default:
      throw new Error(`unknown AST node kind ${node.kind}`);
  }
}

export function evaluate(ast) {
  return evalNode(ast);
}

export function encodeBytes(bytes) {
  return bytes.length + ':' + bytes.map(b => (b & 0xff).toString(16).padStart(2, '0')).join('');
}

export function canonical(type, value) {
  switch (type) {
    case 'i32': return String(i32Wrap(value));
    case 'u32': return String(u32Wrap(value));
    case 'i64': return i64Wrap(value).toString(10);
    case 'u64': return u64Wrap(value).toString(10);
    case 'f32': return hex(f32Bits(value), 8);
    case 'f64': return hex(f64Bits(value), 16);
    case 'byte': return (value & 0xff).toString(16).padStart(2, '0');
    case 'char': return String(value >>> 0);
    case 'bytes': return encodeBytes(value);
    case 'string': return String(value);
    case 'bool': return value ? 'true' : 'false';
    case 'tuple': return `${i32Wrap(value[0])}|${i32Wrap(value[1])}`;
    case 'point': return `${i32Wrap(value.x)}|${i32Wrap(value.y)}`;
    case 'shape':
      if (value.tag === 'num') return `num.${i32Wrap(value.value)}`;
      if (value.tag === 'pair') return `pair.${i32Wrap(value.a)}.${i32Wrap(value.b)}`;
      return 'empty';
    case 'opt':
      return value.tag === 'some' ? `some.${i32Wrap(value.value)}` : 'none';
    case 'result':
      return value.tag === 'ok'
        ? `ok.${i32Wrap(value.value)}`
        : `err.${encodeBytes([...Buffer.from(String(value.error), 'utf8')])}`;
    default:
      throw new Error(`unknown canonical type ${type}`);
  }
}

export function expectedOf(ast) {
  return canonical(ast.type, evaluate(ast));
}
