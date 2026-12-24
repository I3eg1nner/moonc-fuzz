// Seed-determined probe generation and independent JavaScript expectations.

import { PRNG } from './prng.mjs';
import {
  emitByteLiteral,
  emitDouble,
  emitI32,
  emitI64,
  emitStringLiteral,
  emitU32,
  emitU64,
} from './emit.mjs';

export const CATEGORIES = [
  'int_boundary',
  'shift',
  'numeric_conversion',
  'slices',
  'unicode',
  'map_set',
  'sorting',
  'regex',
  'json',
  'error_cleanup',
];

export const GENERATION_LIMITS = { count: 32, depth: 6 };

// ---------- independent JS reference helpers ----------

export function encodeUtf16Hex(s) {
  let out = `${s.length}:`;
  for (let i = 0; i < s.length; i++) {
    out += s.charCodeAt(i).toString(16).padStart(4, '0');
  }
  return out;
}

export function encodeUtf8Bytes(s) {
  const bytes = [];
  for (let i = 0; i < s.length;) {
    const cp = s.codePointAt(i);
    i += cp > 0xffff ? 2 : 1;
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return bytes;
}

export function encodeUtf8Hex(s) {
  return encodeUtf8Bytes(s).map(b => b.toString(16).padStart(2, '0')).join('');
}

export function hex32(value) {
  return (Number(value) >>> 0).toString(16).padStart(8, '0');
}

export function u64Hex(value) {
  return BigInt.asUintN(64, BigInt(value)).toString(16).padStart(16, '0');
}

const f64 = new Float64Array(1);
const u64View = new BigUint64Array(f64.buffer);
export function doubleBitsHex(value) {
  if (Number.isNaN(value)) return '7ff8000000000000';
  f64[0] = value;
  return u64View[0].toString(16).padStart(16, '0');
}

export function encInts(values) {
  return `[${values.map(x => String(x)).join(',')}]`;
}

// MoonBit Compare for String is shortlex by UTF-16 code units (core contract).
export function shortlexCompare(a, b) {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  for (let i = 0; i < a.length; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export function encStrSet(values) {
  return `[${[...values].sort(shortlexCompare).join(',')}]`;
}

const isLead = u => u >= 0xd800 && u <= 0xdbff;
const isTrail = u => u >= 0xdc00 && u <= 0xdfff;
const unitsOf = s => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
function sliceUnits(units, start, end) {
  let out = '';
  for (let i = start; i < end; i++) out += String.fromCharCode(units[i]);
  return out;
}

function clampedStringRange(units, baseStart, len, start, end) {
  let lo;
  if (start <= 0) lo = 0;
  else if (start >= len) lo = len;
  else if (isTrail(units[baseStart + start]) &&
    isLead(units[baseStart + start - 1])) lo = start + 1;
  else lo = start;

  let hi;
  if (end === undefined) hi = len;
  else if (end <= 0) hi = 0;
  else if (end >= len) hi = len;
  else if (isTrail(units[baseStart + end]) &&
    isLead(units[baseStart + end - 1])) hi = end - 1;
  else hi = end;

  if (lo >= hi) return { start: baseStart + lo, end: baseStart + lo };
  return { start: baseStart + lo, end: baseStart + hi };
}

function getStringRange(units, baseStart, len, start, end) {
  if (start < 0 || start > end || end > len) return null;
  const absStart = baseStart + start;
  const absEnd = baseStart + end;
  if (absStart < units.length && isTrail(units[absStart])) return null;
  if (absEnd < units.length && isTrail(units[absEnd])) return null;
  return { start: absStart, end: absEnd };
}

function clampOffset(value, len) {
  return Math.max(0, Math.min(len, value));
}

function clampedArrayRange(values, start, end) {
  const lo = clampOffset(start, values.length);
  const hi0 = clampOffset(end, values.length);
  const hi = hi0 > lo ? hi0 : lo;
  return values.slice(lo, hi);
}

function getArrayRange(values, start, end) {
  if (start < 0 || start > end || end > values.length) return null;
  return values.slice(start, end);
}

function splitAtString(s, at) {
  const units = unitsOf(s);
  const len = units.length;
  let cut = at < 0 ? 0 : at > len ? len : at;
  if (cut > 0 && cut < len && isTrail(units[cut]) && isLead(units[cut - 1])) cut -= 1;
  return [s.slice(0, cut), s.slice(cut)];
}

function clampConversionInt32(d) {
  if (Number.isNaN(d)) return 0n;
  if (d >= 2147483647) return 2147483647n;
  if (d <= -2147483648) return -2147483648n;
  return BigInt(Math.trunc(d));
}

function clampConversionUInt32(d) {
  if (Number.isNaN(d)) return 0n;
  if (d >= 4294967295) return 4294967295n;
  if (d <= 0) return 0n;
  return BigInt(Math.trunc(d));
}

function clampConversionInt64(d) {
  if (Number.isNaN(d)) return 0n;
  if (d >= 9223372036854775808) return 9223372036854775807n;
  if (d <= -9223372036854775808) return -9223372036854775808n;
  return BigInt(Math.trunc(d));
}

function clampConversionUInt64(d) {
  if (Number.isNaN(d)) return 0n;
  if (d >= 18446744073709551616) return 18446744073709551615n;
  if (d <= 0) return 0n;
  return BigInt(Math.trunc(d));
}

function doubleConversionsExpected(d) {
  return [
    clampConversionInt32(d),
    clampConversionUInt32(d),
    clampConversionInt64(d),
    clampConversionUInt64(d),
  ].map(String).join(',');
}

// ---------- integer helpers ----------

const INT_TYPES = [
  {
    key: 'i32',
    moon: 'Int32',
    bits: 32,
    signed: true,
    lit: emitI32,
    pool: [
      -2147483648n, 2147483647n, -1n, 0n, 1n,
      0x55555555n, -0x55555556n, 0x12345678n,
    ],
  },
  {
    key: 'u32',
    moon: 'UInt32',
    bits: 32,
    signed: false,
    lit: emitU32,
    pool: [
      0n, 1n, 0xffffffffn, 0x80000000n, 0x7fffffffn,
      0x55555555n, 0xaaaaaaaan, 0x12345678n,
    ],
  },
  {
    key: 'i64',
    moon: 'Int64',
    bits: 64,
    signed: true,
    lit: emitI64,
    pool: [
      -9223372036854775808n, 9223372036854775807n, -1n, 0n, 1n,
      0x5555555555555555n, -0x5555555555555556n, 0x123456789abcdefn,
    ],
  },
  {
    key: 'u64',
    moon: 'UInt64',
    bits: 64,
    signed: false,
    lit: emitU64,
    pool: [
      0n, 1n, 0xffffffffffffffffn, 0x8000000000000000n,
      0x7fffffffffffffffn, 0x5555555555555555n,
      0xaaaaaaaaaaaaaaaan, 0x123456789abcdefn,
    ],
  },
];

function intDomain(t, value) {
  return t.signed ? BigInt.asIntN(t.bits, value) : BigInt.asUintN(t.bits, value);
}

function compareBig(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function bitCount(u) {
  let x = BigInt.asUintN(64, u);
  let count = 0;
  while (x > 0n) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

function clzBig(t, u) {
  const bits = BigInt.asUintN(t.bits, u);
  if (bits === 0n) return t.bits;
  return t.bits - bits.toString(2).length;
}

function ctzBig(t, u) {
  const bits = BigInt.asUintN(t.bits, u);
  if (bits === 0n) return t.bits;
  let n = 0;
  let x = bits;
  while ((x & 1n) === 0n) {
    n += 1;
    x >>= 1n;
  }
  return n;
}

const INT_OPS = [
  'identity', 'add', 'sub', 'mul', 'min', 'max', 'clamp',
  'lnot', 'popcnt', 'clz', 'ctz', 'compare',
];

function makeIntBoundary(rng, i, depth, id, p) {
  const op = i === 0 ? 'identity' : INT_OPS[rng.int(0, INT_OPS.length - 1)];
  const code = [];
  const expectedParts = [];
  const exprParts = [];
  for (const t of INT_TYPES) {
    const a = i === 0
      ? (t.signed ? -(1n << BigInt(t.bits - 1)) : (1n << BigInt(t.bits)) - 1n)
      : rng.pick(t.pool);
    const b = i === 0
      ? (t.signed ? (1n << BigInt(t.bits - 1)) - 1n : 1n)
      : rng.pick(t.pool);
    const va = `${p}_${t.key}_a`;
    const vb = `${p}_${t.key}_b`;
    const vr = `${p}_${t.key}_r`;
    code.push(`let ${va} : ${t.moon} = ${t.lit(a)}`);
    code.push(`let ${vb} : ${t.moon} = ${t.lit(b)}`);
    const half = 1n << BigInt(t.bits - 2);
    const lo = t.signed ? -half : 0n;
    const hi = t.signed ? half - 1n : half * 2n - 1n;
    let expr;
    let expected;
    switch (op) {
      case 'identity':
        expr = `${va}.to_string() + "/" + ${vb}.to_string()`;
        expected = `${a}/${b}`;
        break;
      case 'add':
        expr = `(${va} + ${vb}).to_string()`;
        expected = String(intDomain(t, a + b));
        break;
      case 'sub':
        expr = `(${va} - ${vb}).to_string()`;
        expected = String(intDomain(t, a - b));
        break;
      case 'mul':
        expr = `(${va} * ${vb}).to_string()`;
        expected = String(intDomain(t, a * b));
        break;
      case 'min':
        expr = `${va}.min(${vb}).to_string()`;
        expected = String(a < b ? a : b);
        break;
      case 'max':
        expr = `${va}.max(${vb}).to_string()`;
        expected = String(a > b ? a : b);
        break;
      case 'clamp':
        expr = `${va}.clamp(min=${t.lit(lo)}, max=${t.lit(hi)}).to_string()`;
        expected = String(a < lo ? lo : a > hi ? hi : a);
        break;
      case 'lnot':
        expr = `${va}.lnot().to_string()`;
        expected = String(intDomain(t, ~a));
        break;
      case 'popcnt':
        expr = `${va}.popcnt().to_string()`;
        expected = String(bitCount(BigInt.asUintN(t.bits, a)));
        break;
      case 'clz':
        expr = `${va}.clz().to_string()`;
        expected = String(clzBig(t, a));
        break;
      case 'ctz':
        expr = `${va}.ctz().to_string()`;
        expected = String(ctzBig(t, a));
        break;
      case 'compare':
        expr = `${va}.compare(${vb}).to_string()`;
        expected = String(compareBig(a, b));
        break;
      default:
        throw new Error(`unknown int op ${op}`);
    }
    code.push(`let ${vr} = ${expr}`);
    exprParts.push(`"${t.key}:" + ${vr}`);
    expectedParts.push(`${t.key}:${expected}`);
  }
  code.push(`let ${p}_payload = ${exprParts.join(' + "," + ')}`);
  return { code, payloadExpr: `${p}_payload`, expected: expectedParts.join(',') };
}
const genIntBoundaryCase = makeIntBoundary;

function genShift(rng, i, depth, id, p) {
  const code = [];
  const exprParts = [];
  const expectedParts = [];
  const shift32 = i === 0 ? 31 : rng.pick([0, 1, 5, 8, 15, 16, 31, 32, 33, 63]);
  const shift64 = i === 0 ? 63 : rng.pick([0, 1, 8, 31, 32, 33, 63, 64, 65, 127]);
  for (const t of INT_TYPES) {
    const a = i === 0
      ? (t.signed ? -(1n << BigInt(t.bits - 1)) : 0x8000000000000000n >> BigInt(64 - t.bits))
      : rng.pick(t.pool);
    const count = t.bits === 32 ? shift32 : shift64;
    const va = `${p}_${t.key}_a`;
    const vl = `${p}_${t.key}_l`;
    const vr = `${p}_${t.key}_r`;
    code.push(`let ${va} : ${t.moon} = ${t.lit(a)}`);
    code.push(`let ${vl} = (${va} << ${emitI32(count)}).to_string()`);
    code.push(`let ${vr} = (${va} >> ${emitI32(count)}).to_string()`);
    const mask = BigInt(count & (t.bits - 1));
    const u = BigInt.asUintN(t.bits, a);
    const left = intDomain(t, u << mask);
    const right = t.signed
      ? BigInt.asIntN(t.bits, BigInt.asIntN(t.bits, a) >> mask)
      : (u >> mask);
    exprParts.push(`"${t.key}:" + ${vl} + "/" + ${vr}`);
    expectedParts.push(`${t.key}:${left}/${right}`);
  }
  code.push(`let ${p}_payload = ${exprParts.join(' + "," + ')}`);
  return { code, payloadExpr: `${p}_payload`, expected: expectedParts.join(',') };
}

const DOUBLE_POOL = [
  { value: 42.75, expr: '42.75' },
  { value: -42.75, expr: '(-42.75)' },
  { value: 0, expr: '0.0' },
  { value: -0, expr: '(-0.0)' },
  { value: 2147483647, expr: '2147483647.0' },
  { value: 2147483648, expr: '2147483648.0' },
  { value: 4294967295, expr: '4294967295.0' },
  { value: 4294967296, expr: '4294967296.0' },
  { value: -2147483648, expr: '(-2147483648.0)' },
  { value: -2147483649, expr: '(-2147483649.0)' },
  { value: 1e20, expr: '100000000000000000000.0' },
  { value: -1e20, expr: '(-100000000000000000000.0)' },
  { value: NaN, expr: '0x7ff8000000000000UL.reinterpret_as_double()' },
  { value: Infinity, expr: '0x7ff0000000000000UL.reinterpret_as_double()' },
  { value: -Infinity, expr: '0xfff0000000000000UL.reinterpret_as_double()' },
  { value: 9223372036854775808, expr: '9223372036854775808.0' },
  { value: 18446744073709551616, expr: '18446744073709551616.0' },
];

function genNumericConversion(rng, i, depth, id, p) {
  const code = [];
  const spec = i === 0 ? DOUBLE_POOL[0] : rng.pick(DOUBLE_POOL);
  const i32v = i === 0 ? -2147483648n : rng.pick(INT_TYPES[0].pool);
  const u32v = i === 0 ? 0xffffffffn : rng.pick(INT_TYPES[1].pool);
  const i64v = i === 0 ? 0x20000000000001n : rng.pick(INT_TYPES[2].pool);
  const u64v = i === 0 ? 0xffffffffffffffffn : rng.pick(INT_TYPES[3].pool);
  const cp = i === 0 ? 0x1f642 : rng.pick([65, 233, 0x4e2d, 0x1f642, 0x10ffff]);

  code.push(`let ${p}_i32 : Int32 = ${emitI32(i32v)}`);
  code.push(`let ${p}_u32 : UInt32 = ${emitU32(u32v)}`);
  code.push(`let ${p}_i64 : Int64 = ${emitI64(i64v)}`);
  code.push(`let ${p}_u64 : UInt64 = ${emitU64(u64v)}`);
  code.push(`let ${p}_d : Double = ${spec.expr}`);
  code.push(`let ${p}_nan : Double = 0x7ff8000000000000UL.reinterpret_as_double()`);
  code.push(`let ${p}_inf : Double = 0x7ff0000000000000UL.reinterpret_as_double()`);
  code.push(`let ${p}_ninf : Double = 0xfff0000000000000UL.reinterpret_as_double()`);
  code.push(`let ${p}_reinterp = ${p}_i32.reinterpret_as_uint().to_string() + "," + ${p}_u32.reinterpret_as_int().to_string() + "," + ${p}_i64.reinterpret_as_uint64().to_string() + "," + ${p}_u64.reinterpret_as_int64().to_string()`);
  code.push(`let ${p}_widen = ${p}_i32.to_int64().to_string() + "," + ${p}_i64.to_int().to_string() + "," + ${p}_u32.to_uint64().to_string() + "," + ${p}_u64.to_uint().to_string()`);
  code.push(`let ${p}_dblbits = u64_hex(${p}_i64.to_double().reinterpret_as_uint64()) + "," + u64_hex(${p}_u64.to_double().reinterpret_as_uint64()) + "," + u64_hex(${p}_d.reinterpret_as_uint64())`);
  code.push(`let ${p}_dconv = ${p}_d.to_int().to_string() + "," + ${p}_d.to_uint().to_string() + "," + ${p}_d.to_int64().to_string() + "," + ${p}_d.to_uint64().to_string()`);
  code.push(`let ${p}_special = (${p}_nan.to_int().to_string() + "," + ${p}_nan.to_uint().to_string() + "," + ${p}_nan.to_int64().to_string() + "," + ${p}_nan.to_uint64().to_string()) + "/" + (${p}_inf.to_int().to_string() + "," + ${p}_inf.to_uint().to_string() + "," + ${p}_inf.to_int64().to_string() + "," + ${p}_inf.to_uint64().to_string()) + "/" + (${p}_ninf.to_int().to_string() + "," + ${p}_ninf.to_uint().to_string() + "," + ${p}_ninf.to_int64().to_string() + "," + ${p}_ninf.to_uint64().to_string())`);
  code.push(`let ${p}_byte = ${p}_i32.to_byte().to_int().to_string() + "," + ${p}_u32.to_uint16().to_int().to_string() + "," + hex32(${p}_i32.to_byte().to_char().to_int()) + "," + hex32(Char::from_int(${emitI32(cp)}).to_int()) + "," + Char::from_int(${emitI32(cp)}).utf16_len().to_string()`);

  const expectedReinterp = [
    BigInt.asUintN(32, i32v),
    BigInt.asIntN(32, u32v),
    BigInt.asUintN(64, i64v),
    BigInt.asIntN(64, u64v),
  ].map(String).join(',');
  const expectedWiden = [
    BigInt.asIntN(64, i32v),
    BigInt.asIntN(32, i64v),
    BigInt.asUintN(64, u32v),
    BigInt.asUintN(32, u64v),
  ].map(String).join(',');
  const expectedBits = [
    doubleBitsHex(Number(i64v)),
    doubleBitsHex(Number(u64v)),
    doubleBitsHex(spec.value),
  ].join(',');
  const expectedDconv = doubleConversionsExpected(spec.value);
  const expectedSpecial = [
    doubleConversionsExpected(NaN),
    doubleConversionsExpected(Infinity),
    doubleConversionsExpected(-Infinity),
  ].join('/');
  const byteVal = Number(BigInt.asUintN(8, i32v));
  const u16Val = Number(BigInt.asUintN(16, u32v));
  const expectedByte = [
    byteVal,
    u16Val,
    hex32(byteVal),
    hex32(cp),
    cp > 0xffff ? 2 : 1,
  ].join(',');

  code.push(`let ${p}_payload = "reinterp:" + ${p}_reinterp + ";widen:" + ${p}_widen + ";dblbits:" + ${p}_dblbits + ";dconv:" + ${p}_dconv + ";special:" + ${p}_special + ";byte:" + ${p}_byte`);
  const expected = `reinterp:${expectedReinterp};widen:${expectedWiden};dblbits:${expectedBits};dconv:${expectedDconv};special:${expectedSpecial};byte:${expectedByte}`;
  return { code, payloadExpr: `${p}_payload`, expected };
}

const SLICE_STRINGS = ['', 'abc', 'a😀b', 'é中🙂', 'x\u0301y', '𝄞z'];

function genSlices(rng, i, depth, id, p) {
  const code = [];
  const arr = [];
  const arrLen = 5 + (i % 3);
  for (let j = 0; j < arrLen; j++) arr.push(rng.int(-20, 20));
  const bytes = [];
  const bytesLen = 4 + (i % 4);
  for (let j = 0; j < bytesLen; j++) bytes.push(rng.int(0, 255));
  const s = i === 0 ? 'A😀B中' : rng.pick(SLICE_STRINGS);
  const units = unitsOf(s);
  const sLen = units.length;

  const offsetPool = n => [-2, -1, 0, 1, n - 1, n, n + 1, n + 2];
  let aStart;
  let aEnd;
  let bStart;
  let bEnd;
  let sStart;
  let sEnd;
  if (i === 0) {
    aStart = -1; aEnd = 3;
    bStart = 1; bEnd = 99;
    sStart = 2; sEnd = sLen;
  } else {
    aStart = rng.pick(offsetPool(arr.length));
    aEnd = rng.pick(offsetPool(arr.length));
    bStart = rng.pick(offsetPool(bytes.length));
    bEnd = rng.pick(offsetPool(bytes.length));
    sStart = rng.pick(offsetPool(sLen));
    sEnd = rng.pick(offsetPool(sLen));
  }
  const exAStart = rng.int(0, arr.length);
  const exAEnd = rng.int(exAStart, arr.length);
  const exBStart = rng.int(0, bytes.length);
  const exBEnd = rng.int(exBStart, bytes.length);
  const boundaries = [0];
  for (let idx = 0; idx < s.length;) {
    const cp = s.codePointAt(idx);
    idx += cp > 0xffff ? 2 : 1;
    boundaries.push(idx);
  }
  const eb1 = rng.pick(boundaries);
  const eb2 = rng.pick(boundaries);
  const exSStart = Math.min(eb1, eb2);
  const exSEnd = Math.max(eb1, eb2);

  let bBaseStart = rng.pick(offsetPool(sLen));
  let bBaseEnd = rng.pick(offsetPool(sLen));
  if (i === 0) { bBaseStart = 1; bBaseEnd = 4; }
  const baseRange = clampedStringRange(units, 0, sLen, bBaseStart, bBaseEnd);
  const baseLen = baseRange.end - baseRange.start;
  let rStart = rng.pick(offsetPool(baseLen));
  let rEnd = rng.pick(offsetPool(baseLen));
  if (i === 0) { rStart = 1; rEnd = 2; }
  const nestedBase = clampedStringRange(units, baseRange.start, baseLen, rStart, rEnd);
  const nestedGet = getStringRange(units, baseRange.start, baseLen, rStart, rEnd);
  const splitAt = i === 0 ? 2 : rng.pick(offsetPool(sLen));
  const splitRes = splitAtString(s, splitAt);

  code.push(`let ${p}_arr : Array[Int32] = [${arr.map(emitI32).join(', ')}]`);
  code.push(`let ${p}_bs : Bytes = Bytes::from_array([${bytes.map(emitByteLiteral).join(', ')}])`);
  code.push(`let ${p}_s = ${emitStringLiteral(s)}`);
  code.push(`let ${p}_arr_cl = enc_ints(${p}_arr.clamped_view(start=${emitI32(aStart)}, end=${emitI32(aEnd)}))`);
  code.push(`let ${p}_arr_get = enc_opt_ints(${p}_arr.get_view(start=${emitI32(aStart)}, end=${emitI32(aEnd)}))`);
  code.push(`let ${p}_arr_exact = enc_ints(${p}_arr.exact_view(start=${emitI32(exAStart)}, end=${emitI32(exAEnd)}))`);
  code.push(`let ${p}_arr_nested = enc_ints(${p}_arr.clamped_view(start=${emitI32(aStart)}, end=${emitI32(aEnd)}).clamped_view(start=${emitI32(rStart)}, end=${emitI32(rEnd)}))`);
  code.push(`let ${p}_bs_cl = enc_bytes(${p}_bs.clamped_view(start=${emitI32(bStart)}, end=${emitI32(bEnd)}))`);
  code.push(`let ${p}_bs_get = enc_opt_bytes(${p}_bs.get_view(start=${emitI32(bStart)}, end=${emitI32(bEnd)}))`);
  code.push(`let ${p}_bs_exact = enc_bytes(${p}_bs.exact_view(start=${emitI32(exBStart)}, end=${emitI32(exBEnd)}))`);
  code.push(`let ${p}_s_cl = encode_utf16(${p}_s.clamped_view(start=${emitI32(sStart)}, end=${emitI32(sEnd)}).to_owned())`);
  code.push(`let ${p}_s_get = enc_sview_opt(${p}_s.get_view(start=${emitI32(sStart)}, end=${emitI32(sEnd)}))`);
  code.push(`let ${p}_s_exact = encode_utf16(${p}_s.exact_view(start=${emitI32(exSStart)}, end=${emitI32(exSEnd)}).to_owned())`);
  code.push(`let ${p}_sv_base = ${p}_s.clamped_view(start=${emitI32(bBaseStart)}, end=${emitI32(bBaseEnd)})`);
  code.push(`let ${p}_sv_cl = encode_utf16(${p}_sv_base.clamped_view(start=${emitI32(rStart)}, end=${emitI32(rEnd)}).to_owned())`);
  code.push(`let ${p}_sv_get = enc_sview_opt(${p}_sv_base.get_view(start=${emitI32(rStart)}, end=${emitI32(rEnd)}))`);
  code.push(`let (${p}_sp1, ${p}_sp2) = ${p}_s.split_at(${emitI32(splitAt)})`);
  code.push(`let ${p}_split = encode_utf16(${p}_sp1.to_owned()) + "/" + encode_utf16(${p}_sp2.to_owned())`);
  code.push(`let ${p}_payload = "arr:cl=" + ${p}_arr_cl + ",get=" + ${p}_arr_get + ",ex=" + ${p}_arr_exact + ",n=" + ${p}_arr_nested + ";bytes:cl=" + ${p}_bs_cl + ",get=" + ${p}_bs_get + ",ex=" + ${p}_bs_exact + ";str:cl=" + ${p}_s_cl + ",get=" + ${p}_s_get + ",ex=" + ${p}_s_exact + ";sv:cl=" + ${p}_sv_cl + ",get=" + ${p}_sv_get + ";split=" + ${p}_split`);

  const arrCl = clampedArrayRange(arr, aStart, aEnd);
  const arrGet = getArrayRange(arr, aStart, aEnd);
  const arrExact = arr.slice(exAStart, exAEnd);
  const arrNestedInner = clampedArrayRange(arr, aStart, aEnd);
  const arrNested = clampedArrayRange(arrNestedInner, rStart, rEnd);
  const bsCl = clampedArrayRange(bytes, bStart, bEnd);
  const bsGet = getArrayRange(bytes, bStart, bEnd);
  const bsExact = bytes.slice(exBStart, exBEnd);
  const strCl = sliceUnits(units, ...Object.values(clampedStringRange(units, 0, sLen, sStart, sEnd)));
  const strGetRange = getStringRange(units, 0, sLen, sStart, sEnd);
  const strGet = strGetRange ? `S:${encodeUtf16Hex(sliceUnits(units, strGetRange.start, strGetRange.end))}` : 'N';
  const strExact = sliceUnits(units, exSStart, exSEnd);
  const svCl = sliceUnits(units, nestedBase.start, nestedBase.end);
  const svGet = nestedGet ? `S:${encodeUtf16Hex(sliceUnits(units, nestedGet.start, nestedGet.end))}` : 'N';
  const expected = [
    `arr:cl=${encInts(arrCl)},get=${arrGet ? 'S' + encInts(arrGet) : 'N'},ex=${encInts(arrExact)},n=${encInts(arrNested)}`,
    `bytes:cl=${encInts(bsCl)},get=${bsGet ? 'S' + encInts(bsGet) : 'N'},ex=${encInts(bsExact)}`,
    `str:cl=${encodeUtf16Hex(strCl)},get=${strGet},ex=${encodeUtf16Hex(strExact)}`,
    `sv:cl=${encodeUtf16Hex(svCl)},get=${svGet}`,
    `split=${encodeUtf16Hex(splitRes[0])}/${encodeUtf16Hex(splitRes[1])}`,
  ].join(';');
  return { code, payloadExpr: `${p}_payload`, expected };
}

const UNICODE_COMPONENTS = [
  'A', 'z', '0', 'é', '中', '文', 'Ω', 'Ж', '🙂', '𝄞', '\u0301', '\u200d',
];

function genUnicode(rng, i, depth, id, p) {
  let s;
  if (i === 0) s = 'A\u00e9\u4e2d\ud83d\ude42e\u0301';
  else {
    const n = rng.int(0, 7);
    const parts = [];
    for (let j = 0; j < n; j++) parts.push(rng.pick(UNICODE_COMPONENTS));
    s = parts.join('');
  }
  const code = [];
  code.push(`let ${p}_s = ${emitStringLiteral(s)}`);
  code.push(`let ${p}_chars = ${p}_s.to_array()`);
  code.push(`let ${p}_char_list = ${p}_chars.map(c => hex32(c.to_int())).join(",")`);
  code.push(`let ${p}_len_list = ${p}_chars.map(c => c.utf16_len().to_string()).join(",")`);
  code.push(`let ${p}_get_parts : Array[String] = []`);
  code.push(`for ${p}_i in 0..<${p}_s.length() {`);
  code.push(`  let ${p}_label = match ${p}_s.get_char(${p}_i) {`);
  code.push(`    Some(c) => hex32(c.to_int())`);
  code.push(`    None => "-"`);
  code.push(`  }`);
  code.push(`  ${p}_get_parts.push(${p}_label)`);
  code.push(`}`);
  code.push(`let ${p}_get = ${p}_get_parts.join(",")`);
  code.push(`let ${p}_rev = encode_utf16(${p}_s.rev())`);
  const utf8Bytes = encodeUtf8Bytes(s);
  code.push(`let ${p}_utf8 = enc_bytes_hex(@utf8.encode(${p}_s))`);
  code.push(`let ${p}_utf8_input = Bytes::from_array([${utf8Bytes.map(emitByteLiteral).join(', ')}])`);
  code.push(`let ${p}_utf8_decoded = utf8_decode_utf16(${p}_utf8_input)`);
  code.push(`let ${p}_utf8_roundtrip = utf8_decode_utf16(@utf8.encode(${p}_s))`);
  code.push(`let ${p}_payload = "len:" + ${p}_s.length().to_string() + ",clen:" + ${p}_s.char_length().to_string() + ";units:" + encode_utf16(${p}_s) + ";chars:" + ${p}_char_list + ";lens:" + ${p}_len_list + ";get:" + ${p}_get + ";rev:" + ${p}_rev + ";utf8:" + ${p}_utf8 + ",decoded=" + ${p}_utf8_decoded + ",roundtrip=" + ${p}_utf8_roundtrip`);

  const chars = Array.from(s);
  const units = unitsOf(s);
  const getParts = [];
  for (let idx = 0; idx < units.length; idx++) {
    const u = units[idx];
    if (isLead(u) && idx + 1 < units.length && isTrail(units[idx + 1])) {
      getParts.push(hex32((u - 0xd800) * 0x400 + (units[idx + 1] - 0xdc00) + 0x10000));
    } else if (isTrail(u) || isLead(u)) {
      getParts.push('-');
    } else {
      getParts.push(hex32(u));
    }
  }
  const expected = [
    `len:${s.length},clen:${chars.length}`,
    `units:${encodeUtf16Hex(s)}`,
    `chars:${chars.map(c => hex32(c.codePointAt(0))).join(',')}`,
    `lens:${chars.map(c => (c.codePointAt(0) > 0xffff ? 2 : 1)).join(',')}`,
    `get:${getParts.join(',')}`,
    `rev:${encodeUtf16Hex(chars.reverse().join(''))}`,
    `utf8:${encodeUtf8Hex(s)},decoded=${encodeUtf16Hex(s)},roundtrip=${encodeUtf16Hex(s)}`,
  ].join(';');
  return { code, payloadExpr: `${p}_payload`, expected };
}

const MAP_KEYS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta'];

function mapEqualJs(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (!b.has(k) || b.get(k) !== v) return false;
  return true;
}

function genMapSet(rng, i, depth, id, p) {
  const shuffled = rng.shuffle(MAP_KEYS);
  const keys = shuffled.slice(0, 5);
  const missing = 'absent_key';
  const vals = keys.map(() => rng.int(-40, 180));
  const [k0, k1, k2, k3, k4] = keys;
  const [v0, v1, v2, v3, v4] = vals;
  const code = [];
  for (let j = 0; j < 5; j++) code.push(`let ${p}_k${j} = ${emitStringLiteral(keys[j])}`);
  for (let j = 0; j < 5; j++) code.push(`let ${p}_v${j} : Int32 = ${emitI32(vals[j])}`);
  code.push(`let ${p}_missing = ${emitStringLiteral(missing)}`);
  code.push(`let ${p}_map : Map[String, Int32] = Map([])`);
  code.push(`${p}_map.set(${p}_k0, ${p}_v0)`);
  code.push(`${p}_map.set(${p}_k1, ${p}_v1)`);
  code.push(`${p}_map.set(${p}_k0, ${p}_v2)`);
  code.push(`${p}_map.update_or_default(${p}_k0, 99, x => x + 5)`);
  code.push(`${p}_map.update_or_default(${p}_k2, ${p}_v3, x => x + 7)`);
  code.push(`let ${p}_init_calls : Ref[Int32] = Ref(0)`);
  code.push(`let ${p}_gi1 = ${p}_map.get_or_init(${p}_k2, () => { ${p}_init_calls.val += 1; 123 })`);
  code.push(`let ${p}_gi2 = ${p}_map.get_or_init(${p}_k3, () => { ${p}_init_calls.val += 1; ${p}_v4 })`);
  code.push(`let ${p}_gi3 = ${p}_map.get_or_init(${p}_k3, () => { ${p}_init_calls.val += 1; 999 })`);
  code.push(`let ${p}_rv1 = ${p}_map.remove_and_get(${p}_k1)`);
  code.push(`let ${p}_rv2 = ${p}_map.remove_and_get(${p}_missing)`);
  code.push(`${p}_map.remove(${p}_missing)`);
  code.push(`let ${p}_copied = ${p}_map.copy()`);
  code.push(`${p}_copied.set(${p}_k4, 777)`);
  code.push(`let ${p}_entries = ${p}_map.to_array()`);
  code.push(`${p}_entries.sort_by((a, b) => a.0.compare(b.0))`);
  code.push(`let ${p}_map_entries = ${p}_entries.map(kv => kv.0 + "=" + kv.1.to_string()).join(",")`);
  code.push(`let ${p}_map_summary = "g=" + enc_opt_int(${p}_map.get(${p}_k0)) + "," + enc_opt_int(${p}_map.get(${p}_missing)) + ";c=" + ${p}_map.contains(${p}_k1).to_string() + "/" + ${p}_map.contains(${p}_missing).to_string() + ";u=" + ${p}_map.get_or_default(${p}_k0, 0).to_string() + "/" + ${p}_map.get_or_default(${p}_k2, 0).to_string() + ";i=" + ${p}_gi1.to_string() + "," + ${p}_gi2.to_string() + "," + ${p}_gi3.to_string() + "," + ${p}_init_calls.val.to_string() + ";r=" + enc_opt_int(${p}_rv1) + "/" + enc_opt_int(${p}_rv2) + ";eq=" + ${p}_map.equal(${p}_copied).to_string() + "/" + ${p}_map.equal(${p}_map).to_string() + ";len=" + ${p}_map.length().to_string() + ";e=" + ${p}_map_entries`);
  code.push(`let ${p}_set : Set[String] = Set([])`);
  code.push(`let ${p}_si1 = ${p}_set.insert_and_check(${p}_k0)`);
  code.push(`let ${p}_si2 = ${p}_set.insert_and_check(${p}_k1)`);
  code.push(`let ${p}_si3 = ${p}_set.insert_and_check(${p}_k0)`);
  code.push(`let ${p}_set2 : Set[String] = Set([${p}_k2, ${p}_k3, ${p}_k0])`);
  code.push(`let ${p}_su = enc_str_set(${p}_set.union(${p}_set2))`);
  code.push(`let ${p}_si = enc_str_set(${p}_set.intersection(${p}_set2))`);
  code.push(`let ${p}_sd = enc_str_set(${p}_set.difference(${p}_set2))`);
  code.push(`let ${p}_sx = enc_str_set(${p}_set.symmetric_difference(${p}_set2))`);
  code.push(`let ${p}_sr1 = ${p}_set.remove_and_check(${p}_k0)`);
  code.push(`let ${p}_sr2 = ${p}_set.remove_and_check(${p}_k0)`);
  code.push(`${p}_set.insert(${p}_k4)`);
  code.push(`let ${p}_s_before = enc_str_set(${p}_set)`);
  code.push(`${p}_set.retain(k => k != ${p}_k1)`);
  code.push(`let ${p}_s_after = enc_str_set(${p}_set)`);
  code.push(`let ${p}_set_eq = ${p}_set.equal(Set([${p}_k4]))`);
  code.push(`let ${p}_set_summary = "u=" + ${p}_su + ",i=" + ${p}_si + ",d=" + ${p}_sd + ",x=" + ${p}_sx + ";si=" + ${p}_si1.to_string() + "/" + ${p}_si2.to_string() + "/" + ${p}_si3.to_string() + ";r=" + ${p}_sr1.to_string() + "/" + ${p}_sr2.to_string() + ";b=" + ${p}_s_before + ",a=" + ${p}_s_after + ";c=" + ${p}_set.contains(${p}_k1).to_string() + ";l=" + ${p}_set.length().to_string() + ";eq=" + ${p}_set_eq.to_string()`);
  code.push(`let ${p}_payload = "map:" + ${p}_map_summary + ";set:" + ${p}_set_summary`);

  // Independent JS Map/Set simulation.
  const map = new Map();
  map.set(k0, v0);
  map.set(k1, v1);
  map.set(k0, v2);
  if (map.has(k0)) map.set(k0, map.get(k0) + 5); else map.set(k0, 99);
  if (map.has(k2)) map.set(k2, map.get(k2) + 7); else map.set(k2, v3);
  let initCalls = 0;
  const getOrInit = (m, k, fn) => {
    if (m.has(k)) return m.get(k);
    const val = fn();
    m.set(k, val);
    return val;
  };
  const gi1 = getOrInit(map, k2, () => { initCalls++; return 123; });
  const gi2 = getOrInit(map, k3, () => { initCalls++; return v4; });
  const gi3 = getOrInit(map, k3, () => { initCalls++; return 999; });
  const rv1 = map.has(k1) ? `S${map.get(k1)}` : 'N';
  map.delete(k1);
  const rv2 = map.has(missing) ? `S${map.get(missing)}` : 'N';
  map.delete(missing);
  const copied = new Map(map);
  copied.set(k4, 777);
  const mapEntries = [...map.entries()]
    .sort((a, b) => shortlexCompare(a[0], b[0]))
    .map(([k, v]) => `${k}=${v}`).join(',');
  const finalMg1 = map.has(k0) ? `S${map.get(k0)}` : 'N';
  const finalMg2 = map.has(missing) ? `S${map.get(missing)}` : 'N';
  const finalMc = `${map.has(k1)}/${map.has(missing)}`;
  const mapSummary = `g=${finalMg1},${finalMg2};c=${finalMc};u=${map.get(k0)}/${map.get(k2)};i=${gi1},${gi2},${gi3},${initCalls};r=${rv1}/${rv2};eq=${mapEqualJs(map, copied)}/${mapEqualJs(map, map)};len=${map.size};e=${mapEntries}`;

  const set = new Set();
  const insertAndCheck = (s, k) => {
    if (s.has(k)) return false;
    s.add(k);
    return true;
  };
  const si1 = insertAndCheck(set, k0);
  const si2 = insertAndCheck(set, k1);
  const si3 = insertAndCheck(set, k0);
  const set2 = new Set([k2, k3, k0]);
  const union = new Set([...set, ...set2]);
  const inter = new Set([...set].filter(k => set2.has(k)));
  const diff = new Set([...set].filter(k => !set2.has(k)));
  const sym = new Set([
    ...[...set].filter(k => !set2.has(k)),
    ...[...set2].filter(k => !set.has(k)),
  ]);
  const sr1 = set.delete(k0);
  const sr2 = set.delete(k0);
  set.add(k4);
  const sBefore = encStrSet(set);
  for (const k of [...set]) if (k === k1) set.delete(k);
  const sAfter = encStrSet(set);
  const setEq = encStrSet(set) === encStrSet(new Set([k4]));
  const setSummary = `u=${encStrSet(union)},i=${encStrSet(inter)},d=${encStrSet(diff)},x=${encStrSet(sym)};si=${si1}/${si2}/${si3};r=${sr1}/${sr2};b=${sBefore},a=${sAfter};c=${set.has(k1)};l=${set.size};eq=${setEq}`;
  return {
    code,
    payloadExpr: `${p}_payload`,
    expected: `map:${mapSummary};set:${setSummary}`,
  };
}

const SORT_STRING_POOL = ['', 'A', 'Z', 'a', 'aa', 'ab', 'b', 'ba', 'z', 'abc', '0', '9'];

function genSorting(rng, i, depth, id, p) {
  const len = 5 + (i % 4);
  const ints = [];
  while (ints.length < len) {
    const x = rng.int(-100, 100);
    if (!ints.includes(x)) ints.push(x);
  }
  let sortedCheck = ints.slice().sort((a, b) => a - b);
  if (ints.every((x, j) => x === sortedCheck[j])) {
    [ints[0], ints[ints.length - 1]] = [ints[ints.length - 1], ints[0]];
  }
  const strSet = new Set();
  const countStr = 4 + (i % 3);
  while (strSet.size < countStr) strSet.add(rng.pick(SORT_STRING_POOL));
  const strs = [...strSet];
  const tuples = [];
  for (let j = 0; j < len; j++) tuples.push([(j * 3 + i) % 4, j]);
  const code = [];
  const lit = arr => `[${arr.map(emitI32).join(', ')}]`;
  code.push(`let ${p}_s1 : Array[Int32] = ${lit(ints)}`);
  code.push(`${p}_s1.sort()`);
  code.push(`let ${p}_sorted = enc_ints(${p}_s1)`);
  code.push(`let ${p}_s2 : Array[Int32] = ${lit(ints)}`);
  code.push(`${p}_s2.sort_by((a, b) => a.compare(b))`);
  code.push(`let ${p}_by = enc_ints(${p}_s2)`);
  code.push(`let ${p}_s3 : Array[Int32] = ${lit(ints)}`);
  code.push(`${p}_s3.sort_by_key(x => -x)`);
  code.push(`let ${p}_key = enc_ints(${p}_s3)`);
  code.push(`let ${p}_s4 : Array[Int32] = ${lit(ints)}`);
  code.push(`let mut ${p}_flags = ${p}_s4.is_sorted().to_string()`);
  code.push(`${p}_s4.sort()`);
  code.push(`${p}_flags = ${p}_flags + "/" + ${p}_s4.is_sorted().to_string()`);
  code.push(`let ${p}_s5 : Array[Int32] = ${lit(ints)}`);
  code.push(`${p}_s5.mut_view(start=1, end=${emitI32(len - 1)}).sort()`);
  code.push(`let ${p}_partial = enc_ints(${p}_s5)`);
  code.push(`let ${p}_tuples : Array[(Int32, Int32)] = [${tuples.map(([k, v]) => `(${emitI32(k)}, ${emitI32(v)})`).join(', ')}]`);
  code.push(`${p}_tuples.mut_view().stable_sort_by((a, b) => a.0.compare(b.0))`);
  code.push(`let ${p}_stable = ${p}_tuples.map(x => x.0.to_string() + ":" + x.1.to_string()).join(",")`);
  code.push(`let ${p}_strs = [${strs.map(emitStringLiteral).join(', ')}]`);
  code.push(`${p}_strs.sort()`);
  code.push(`let ${p}_str_sorted = ${p}_strs.map(s => encode_utf16(s)).join(",")`);
  code.push(`let ${p}_empty : Array[Int32] = []`);
  code.push(`${p}_empty.sort()`);
  code.push(`let ${p}_single : Array[Int32] = [7]`);
  code.push(`${p}_single.sort()`);
  code.push(`let ${p}_edge = enc_ints(${p}_empty) + "/" + enc_ints(${p}_single) + "/" + ${p}_empty.is_sorted().to_string()`);
  code.push(`let ${p}_payload = "ints:" + ${p}_sorted + ";by:" + ${p}_by + ";key:" + ${p}_key + ";flags:" + ${p}_flags + ";partial:" + ${p}_partial + ";stable:" + ${p}_stable + ";strs:" + ${p}_str_sorted + ";edge:" + ${p}_edge`);

  const sortedAsc = ints.slice().sort((a, b) => a - b);
  const desc = ints.slice().sort((a, b) => b - a);
  const partial = ints.slice();
  const middle = partial.slice(1, len - 1).sort((a, b) => a - b);
  for (let j = 1; j < len - 1; j++) partial[j] = middle[j - 1];
  const stable = tuples.map(([k, v], idx) => ({ k, v, idx }))
    .sort((a, b) => a.k - b.k || a.idx - b.idx)
    .map(x => `${x.k}:${x.v}`).join(',');
  const sortedStrs = strs.slice().sort(shortlexCompare);
  const expected = [
    `ints:${encInts(sortedAsc)}`,
    `by:${encInts(sortedAsc)}`,
    `key:${encInts(desc)}`,
    `flags:false/true`,
    `partial:${encInts(partial)}`,
    `stable:${stable}`,
    `strs:${sortedStrs.map(encodeUtf16Hex).join(',')}`,
    `edge:[]/[7]/true`,
  ].join(';');
  return { code, payloadExpr: `${p}_payload`, expected };
}

// ---------- regex ----------

const REGEX_TEMPLATES = [
  {
    pattern: '[a-z]+',
    groups: 0,
    input(rng) {
      const words = [];
      for (let i = 0; i < 3 + rng.int(0, 2); i++) {
        let w = '';
        const n = rng.int(1, 6);
        for (let j = 0; j < n; j++) w += String.fromCharCode(97 + rng.int(0, 25));
        words.push(w);
      }
      return words.join(rng.pick([' ', '-', ',', '=']));
    },
  },
  {
    pattern: '[0-9]+',
    groups: 0,
    input(rng) {
      const parts = [];
      for (let i = 0; i < 3 + rng.int(0, 2); i++) {
        let w = '';
        const n = rng.int(1, 4);
        for (let j = 0; j < n; j++) w += String(rng.int(0, 9));
        parts.push(w);
      }
      return parts.join(rng.pick(['a', ' ', ':', '/']));
    },
  },
  {
    pattern: '([a-z]+)=([0-9]+)',
    groups: 2,
    input(rng) {
      const parts = [];
      for (let i = 0; i < 2 + rng.int(0, 2); i++) {
        const w = String.fromCharCode(97 + rng.int(0, 25)) +
          String.fromCharCode(97 + rng.int(0, 25));
        parts.push(`${w}=${rng.int(0, 999)}`);
      }
      return `xx ${parts.join(' yy ')} zz`;
    },
  },
  {
    pattern: '(foo|bar)+',
    groups: 1,
    input(rng) {
      const pool = ['foo', 'bar', 'baz', 'x', 'foobar', 'barfoo'];
      return rng.shuffle(pool).slice(0, 3).join(rng.pick([' ', '-', '']));
    },
  },
  {
    pattern: '^[a-z0-9_]+$',
    groups: 0,
    input(rng) {
      let s = '';
      const n = rng.int(3, 8);
      for (let i = 0; i < n; i++) {
        const chars = 'abcdefghijklmnopqrstuvwxyz0123456789_';
        s += chars[rng.int(0, chars.length - 1)];
      }
      if (rng.int(0, 1) === 0) s += rng.pick(['-', ' ', 'A']);
      return s;
    },
  },
  {
    pattern: '(?<word>[a-z]+)-([0-9]+)',
    groups: 2,
    named: 'word',
    input(rng) {
      const w = String.fromCharCode(97 + rng.int(0, 25)) +
        String.fromCharCode(97 + rng.int(0, 25));
      return `pre ${w}-${rng.int(0, 999)} post`;
    },
  },
  {
    pattern: '[a-z]{2,4}',
    groups: 0,
    input(rng) {
      const words = [];
      for (let i = 0; i < 3; i++) {
        let w = '';
        for (let j = 0; j < rng.int(1, 6); j++) w += String.fromCharCode(97 + rng.int(0, 25));
        words.push(w);
      }
      return words.join(' ');
    },
  },
  {
    pattern: 'a+?',
    groups: 0,
    input(rng) {
      let s = '';
      for (let i = 0; i < 5; i++) s += rng.pick(['a', 'aa', 'b', 'x']);
      return s;
    },
  },
  {
    pattern: '[^0-9]+',
    groups: 0,
    input(rng) {
      let s = '';
      for (let i = 0; i < 6; i++) s += rng.pick(['a', 'B', '1', '2', '-', 'é']);
      return s;
    },
  },
  {
    pattern: '\\b[a-z]+\\b',
    groups: 0,
    input(rng) {
      const words = [];
      for (let i = 0; i < 3; i++) {
        let w = '';
        for (let j = 0; j < rng.int(2, 5); j++) w += String.fromCharCode(97 + rng.int(0, 25));
        words.push(w);
      }
      return words.join(rng.pick([' ', ',', ' 42 ']));
    },
  },
  {
    pattern: '^.$',
    groups: 0,
    input(rng) {
      return rng.pick(['a', 'Z', '0', '中', '🙂', '𝄞']);
    },
  },
];

function regexReferenceScenario(template, input, limit) {
  const re = new RegExp(template.pattern, 'u');
  const m = re.exec(input);
  let execText;
  if (!m) execText = 'N';
  else {
    let out = `S:${encodeUtf16Hex(input.slice(0, m.index))}:${encodeUtf16Hex(m[0])}`;
    for (let g = 1; g <= template.groups; g++) {
      const v = m[g];
      out += `:${v === undefined ? 'N' : `S:${encodeUtf16Hex(v)}`}`;
    }
    if (template.named) {
      const v = m.groups?.[template.named];
      out += `:named=${v === undefined ? 'N' : `S:${encodeUtf16Hex(v)}`}`;
    }
    out += `:${encodeUtf16Hex(input.slice(m.index + m[0].length))}`;
    execText = out;
  }
  const g = new RegExp(template.pattern, 'gu');
  const found = [];
  let fm;
  while ((fm = g.exec(input)) !== null) {
    found.push(encodeUtf16Hex(fm[0]));
    if (fm[0].length === 0) g.lastIndex += 1;
  }
  const findText = found.join(',');
  const rg = new RegExp(template.pattern, 'gu');
  let out = '';
  let last = 0;
  let count = 0;
  let rm;
  while (count < limit && (rm = rg.exec(input)) !== null) {
    out += input.slice(last, rm.index) + '#';
    last = rm.index + rm[0].length;
    count += 1;
    if (rm[0].length === 0) {
      out += input.slice(last, rg.lastIndex);
      last = rg.lastIndex;
      rg.lastIndex += 1;
    }
  }
  out += input.slice(last);
  return `e=${execText};f=${findText};r=${encodeUtf16Hex(out)}`;
}

function makeSplitInput(rng) {
  const tokens = ['a', 'bb', '', 'c', 'dd', 'e'];
  const chosen = [];
  const n = rng.int(3, 6);
  for (let i = 0; i < n; i++) chosen.push(rng.pick(tokens));
  let out = '';
  for (let i = 0; i < chosen.length; i++) {
    out += chosen[i];
    if (i + 1 < chosen.length) out += rng.pick([';', ',', ':', ';;', ',,', '::']);
  }
  if (rng.int(0, 2) === 0) out = ';' + out;
  if (rng.int(0, 3) === 0) out = out + ',';
  return out;
}

function genRegex(rng, i, depth, id, p) {
  const code = [];
  const expectedParts = [];
  const scenarioVars = [];
  for (let k = 0; k < 3; k++) {
    const template = REGEX_TEMPLATES[(i * 3 + k) % REGEX_TEMPLATES.length];
    const input = template.input(rng);
    const limit = i === 0 && k === 0 ? 2 : rng.pick([0, 1, 2, 5]);
    const s = `${p}_r${k}`;
    code.push(`let ${s}_pat = ${emitStringLiteral(template.pattern)}`);
    code.push(`let ${s}_inp = ${emitStringLiteral(input)}`);
    code.push(`let ${s}_result = match compile_regex(${s}_pat) {`);
    code.push(`  Some(re) => {`);
    code.push(`    let exec_v = match re.execute(${s}_inp) {`);
    code.push(`      Some(m) => {`);
    const execParts = [];
    execParts.push(`"S:" + encode_utf16(m.before().to_owned()) + ":" + encode_utf16(m.content().to_owned())`);
    for (let g = 1; g <= template.groups; g++) {
      execParts.push(`enc_sview_opt(m.group(${emitI32(g)}))`);
    }
    if (template.named) {
      execParts.push(`"named=" + enc_sview_opt(m.named_group("${template.named}"))`);
    }
    execParts.push(`encode_utf16(m.after().to_owned())`);
    code.push(`        ${execParts.join(' + ":" + ')}`);
    code.push(`      }`);
    code.push(`      None => "N"`);
    code.push(`    }`);
    code.push(`    let found_parts : Array[String] = []`);
    code.push(`    for m in re.find(${s}_inp) {`);
    code.push(`      found_parts.push(encode_utf16(m.content().to_owned()))`);
    code.push(`    }`);
    code.push(`    let repl_v = encode_utf16(re.replace_by(${s}_inp, _ => "#", limit=${emitI32(limit)}).to_owned())`);
    code.push(`    "e=" + exec_v + ";f=" + found_parts.join(",") + ";r=" + repl_v`);
    code.push(`  }`);
    code.push(`  None => "CERR"`);
    code.push(`}`);
    scenarioVars.push(`${s}_result`);
    expectedParts.push(regexReferenceScenario(template, input, limit));
  }
  const splitInput = makeSplitInput(rng);
  const splitExpected = splitInput.split(/[;,:]+/u).map(encodeUtf16Hex).join(',');
  const badPattern = i % 2 === 0 ? '(' : '[abc';
  let badExpected = 'ok';
  try {
    new RegExp(badPattern, 'u');
  } catch {
    badExpected = 'err';
  }
  code.push(`let ${p}_split_inp = ${emitStringLiteral(splitInput)}`);
  code.push(`let ${p}_bad_pat = ${emitStringLiteral(badPattern)}`);
  code.push(`let ${p}_payload = ${scenarioVars.map((v, idx) => `"r${idx}=" + ${v}`).join(' + ";" + ')} + ";split=" + split_parts(${p}_split_inp) + ";bad=" + invalid_regex_result(${p}_bad_pat)`);
  const expected = `${expectedParts.map((x, idx) => `r${idx}=${x}`).join(';')};split=${splitExpected};bad=${badExpected}`;
  return { code, payloadExpr: `${p}_payload`, expected };
}

// ---------- JSON ----------

const JSON_STRING_POOL = [
  '', 'plain', 'quote"slash\\', 'line\nbreak\ttab', 'é中', '🙂emoji',
  'e\u0301', 'control\u0001', 'a/b',
];
const JSON_NUMBER_POOL = [
  0, 1, -1, 2, 42, -17, 1000, 123456789,
  0.5, -2.25, 1.25, 1024.5, 3.141592653589793,
];
const JSON_KEYS = ['a', 'b', 'c', 'key', 'x', 'y', 'zz'];

function randomJsonPrimitive(rng) {
  switch (rng.int(0, 3)) {
    case 0: return null;
    case 1: return rng.bool();
    case 2: return rng.pick(JSON_NUMBER_POOL);
    default: return rng.pick(JSON_STRING_POOL);
  }
}

function randomJsonValue(rng, level, maxLevel) {
  if (level >= maxLevel) return randomJsonPrimitive(rng);
  if (rng.bool()) {
    const arr = [];
    const n = rng.int(1, 3);
    arr.push(randomJsonValue(rng, level + 1, maxLevel));
    for (let i = 1; i < n; i++) arr.push(randomJsonPrimitive(rng));
    return arr;
  }
  const obj = {};
  const keys = rng.shuffle(JSON_KEYS).slice(0, rng.int(1, 3));
  obj[keys[0]] = randomJsonValue(rng, level + 1, maxLevel);
  for (let i = 1; i < keys.length; i++) obj[keys[i]] = randomJsonPrimitive(rng);
  return obj;
}

export function encJsonReference(value) {
  if (value === null) return 'null';
  if (value === true) return 'true';
  if (value === false) return 'false';
  if (typeof value === 'number') return `n${doubleBitsHex(value)}`;
  if (typeof value === 'string') return `s${encodeUtf16Hex(value)}`;
  if (Array.isArray(value)) return `a[${value.map(encJsonReference).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort(shortlexCompare);
    return `o{${keys.map(k => `${encodeUtf16Hex(k)}:${encJsonReference(value[k])}`).join(',')}}`;
  }
  throw new Error(`unsupported JSON value ${String(value)}`);
}

const BAD_JSON_POOL = ['{', '[1,', 'tru', '{"a":}', '"\\u12"'];

function genJson(rng, i, depth, id, p) {
  const maxLevel = Math.max(1, Math.min(depth, 6));
  const value = randomJsonValue(rng, 0, maxLevel);
  const text = JSON.stringify(value);
  const bad = i === 0 ? BAD_JSON_POOL[3] : rng.pick(BAD_JSON_POOL);
  const code = [];
  code.push(`let ${p}_text = ${emitStringLiteral(text)}`);
  code.push(`let ${p}_valid = @json.valid(${p}_text).to_string()`);
  code.push(`let ${p}_jopt = parse_json_opt(${p}_text)`);
  code.push(`let ${p}_parse = match ${p}_jopt {`);
  code.push(`  Some(j) => enc_json(j)`);
  code.push(`  None => "PARSE_ERR"`);
  code.push(`}`);
  code.push(`let ${p}_sv = match ${p}_jopt {`);
  code.push(`  Some(j) => @json.valid(j.stringify()).to_string()`);
  code.push(`  None => "false"`);
  code.push(`}`);
  code.push(`let ${p}_rt = match ${p}_jopt {`);
  code.push(`  Some(j) => match parse_json_opt(j.stringify()) {`);
  code.push(`    Some(j2) => enc_json(j2)`);
  code.push(`    None => "RT_ERR"`);
  code.push(`  }`);
  code.push(`  None => "RT_ERR"`);
  code.push(`}`);
  code.push(`let ${p}_bad = ${emitStringLiteral(bad)}`);
  code.push(`let ${p}_bv = @json.valid(${p}_bad).to_string()`);
  code.push(`let ${p}_bs = json_parse_status(${p}_bad)`);
  code.push(`let ${p}_payload = "valid=" + ${p}_valid + ";parse=" + ${p}_parse + ";rt=" + ${p}_rt + ";sv=" + ${p}_sv + ";bv=" + ${p}_bv + ";bs=" + ${p}_bs`);
  const canon = encJsonReference(value);
  const expected = `valid=true;parse=${canon};rt=${canon};sv=true;bv=false;bs=err`;
  return { code, payloadExpr: `${p}_payload`, expected };
}

// ---------- error propagation and cleanup ----------

function genErrorCleanup(rng, i, depth, id, p) {
  const msg = `q${i}_${rng.int(0, 99)}`;
  const codeVal = rng.int(1, 99);
  const msgLit = emitStringLiteral(msg);
  const codeLit = emitI32(codeVal);
  const code = [];
  code.push(`let ${p}_msg = ${msgLit}`);
  code.push(`let ${p}_code : Int32 = ${codeLit}`);
  code.push(`let ${p}_payload = "m0=" + cleanup_run(0, ${p}_msg, ${p}_code) + ";m1=" + cleanup_run(1, ${p}_msg, ${p}_code) + ";m2=" + cleanup_run(2, ${p}_msg, ${p}_code) + ";rok=" + result_run(true, ${p}_msg, ${p}_code) + ";rerr=" + result_run(false, ${p}_msg, ${p}_code) + ";lifo=" + lifo_run()`);
  const expected = [
    `m0=ok:${codeVal + 11}|start,d_try,after,d_outer`,
    `m1=errq:${msg}:${codeVal}|start,d_try,caught,d_outer`,
    `m2=errio:${codeVal + 1}|start,d_try,caught,d_outer`,
    `rok=ok:${codeVal + 5}`,
    `rerr=errq:${msg}:${codeVal}`,
    `lifo=ok:9|body,d3,d2,d1`,
  ].join(';');
  return { code, payloadExpr: `${p}_payload`, expected };
}

const GENERATORS = {
  int_boundary: genIntBoundaryCase,
  shift: genShift,
  numeric_conversion: genNumericConversion,
  slices: genSlices,
  unicode: genUnicode,
  map_set: genMapSet,
  sorting: genSorting,
  regex: genRegex,
  json: genJson,
  error_cleanup: genErrorCleanup,
};

export function checkGenerationLimits(options = {}) {
  const count = options.count === undefined ? 4 : options.count;
  const depth = options.depth === undefined ? 3 : options.depth;
  if (!Number.isInteger(count) || count < 1 || count > GENERATION_LIMITS.count) {
    return {
      ok: false,
      field: 'count',
      message: `count must be an integer in 1..${GENERATION_LIMITS.count}`,
      limits: GENERATION_LIMITS,
    };
  }
  if (!Number.isInteger(depth) || depth < 1 || depth > GENERATION_LIMITS.depth) {
    return {
      ok: false,
      field: 'depth',
      message: `depth must be an integer in 1..${GENERATION_LIMITS.depth}`,
      limits: GENERATION_LIMITS,
    };
  }
  return { ok: true, count, depth };
}

export function generateCases(options = {}) {
  const limitCheck = checkGenerationLimits(options);
  if (!limitCheck.ok) throw new Error(limitCheck.message);
  const seed = options.seed === undefined ? 1 : Number(options.seed);
  if (!Number.isFinite(seed)) throw new Error('seed must be a finite number');
  const rng = new PRNG(seed);
  const { count, depth } = limitCheck;
  const cases = [];
  let counter = 0;
  for (const category of CATEGORIES) {
    const generator = GENERATORS[category];
    for (let i = 0; i < count; i++) {
      const id = `${category}.${i}`;
      const p = `c${counter++}`;
      const generated = generator(rng, i, depth, id, p);
      if (!generated || !Array.isArray(generated.code) || typeof generated.expected !== 'string') {
        throw new Error(`generator ${category} returned an invalid case`);
      }
      generated.code.push(`emit(${JSON.stringify(id)}, ${generated.payloadExpr})`);
      cases.push({
        id,
        category,
        index: i,
        code: generated.code,
        expected: generated.expected,
      });
    }
  }
  return { seed: Number(seed) >>> 0, count, depth, cases };
}

export const reference = {
  encodeUtf16Hex,
  encodeUtf8Bytes,
  encodeUtf8Hex,
  hex32,
  u64Hex,
  doubleBitsHex,
  encInts,
  encStrSet,
  shortlexCompare,
  encJsonReference,
  clampedStringRange,
  getStringRange,
  clampedArrayRange,
  getArrayRange,
  splitAtString,
  doubleConversionsExpected,
  regexReferenceScenario,
};
