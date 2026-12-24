// Deterministic test-case generation for Float and Double numeric probes.
// Inputs are emitted once for the MoonBit probe and the same case list is used
// to compute independent expectations in Node.js.

import { F32, F64, bitsFromNumber, f32ToF64 } from './builtin_ref.mjs';

export const BIN_OPS = ['add', 'sub', 'mul', 'div', 'mod', 'mod_method'];
export const UNARY_OPS = ['sqrt', 'trunc', 'floor', 'ceil', 'round', 'abs', 'neg'];
export const CHAIN_KINDS = ['mul_add', 'add_mul', 'sub_div', 'div_mul'];
export const INT_TO_FLOAT_OPS = [
  'i32_to_f32',
  'u32_to_f32',
  'i64_to_f32',
  'u64_to_f32',
  'i32_to_f64',
  'u32_to_f64',
  'i64_to_f64',
  'u64_to_f64',
];
export const FLOAT_TO_INT_OPS = ['i32', 'u32', 'i64', 'u64'];
export const DOUBLE_MATH_OPS = [
  'sin', 'cos', 'tan', 'exp', 'ln', 'ln_1p', 'expm1', 'pow', 'hypot',
  'cbrt', 'sinh', 'cosh', 'tanh', 'asin', 'acos', 'atan', 'atan2',
  'log2', 'log10',
];
export const FLOAT_MATH_OPS = DOUBLE_MATH_OPS.slice(0, 17);

const hex32 = bits => `0x${(BigInt(bits) & 0xffffffffn).toString(16)}U`;
const hex64 = bits => `0x${(BigInt(bits) & 0xffffffffffffffffn).toString(16)}UL`;

function dedupePairs(pairs) {
  const seen = new Set();
  const out = [];
  for (const [a, b] of pairs) {
    const key = `${a.toString(16)}:${b.toString(16)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([a, b]);
  }
  return out;
}

function splitmix64(seedNumber) {
  let state = BigInt.asUintN(64, BigInt(seedNumber)) + 0x9e3779b97f4a7c15n;
  return () => {
    state = BigInt.asUintN(64, state + 0x9e3779b97f4a7c15n);
    let z = state;
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
    return BigInt.asUintN(64, z ^ (z >> 31n));
  };
}

const F32_SPECIALS = [
  0x00000000n, 0x80000000n, 0x00000001n, 0x80000001n,
  0x007fffffn, 0x00800000n, 0x7f7fffffn,
  0x3f800000n, 0xbf800000n, 0x3f800001n, 0x3f7fffffn,
  0x7f800000n, 0xff800000n, 0x7fc00000n,
];

const F64_SPECIALS = [
  0x0000000000000000n, 0x8000000000000000n,
  0x0000000000000001n, 0x8000000000000001n,
  0x000fffffffffffffn, 0x0010000000000000n,
  0x7fefffffffffffffn, 0x3ff0000000000000n,
  0xbff0000000000000n, 0x3ff0000000000001n,
  0x3fefffffffffffffn, 0x7ff0000000000000n,
  0xfff0000000000000n, 0x7ff8000000000000n,
];

const f32Value = x => bitsFromNumber(x, F32);
const f64Value = x => bitsFromNumber(x, F64);

function f32ExtraPairs() {
  const bits = [
    0x33800000n, // 2^-24
    0x33800001n, // next above half ulp
    0x337fffffn, // next below half ulp
  ];
  const pairs = [];
  for (const base of [0x3f800000n, 0x3f800001n, 0x3f7fffffn]) {
    for (const delta of [...bits, 0xbf800000n, 0x7f7fffffn, 0x00800000n]) {
      pairs.push([base, delta]);
    }
  }
  pairs.push(
    [f32Value(2), f32Value(0.5)],
    [f32Value(3), f32Value(0.5)],
    [f32Value(5), f32Value(3)],
    [f32Value(-5), f32Value(3)],
    [f32Value(5), f32Value(-3)],
    [f32Value(1), f32Value(0)],
    [f32Value(-0), f32Value(0)],
    [f32Value(0), f32Value(-0)],
    [0x7f7fffffn, f32Value(2)],
    [0xff7fffffn, f32Value(2)],
    [0x00000001n, f32Value(0.5)],
    [0x80000001n, f32Value(0.5)],
    [0x00000003n, f32Value(0.5)],
    [0x00800000n, f32Value(0.5)],
    [0x7f7fffffn, f32Value(1.0000001)],
    [f32Value(1), 0x7f800000n],
    [f32Value(-0), 0x7f800000n],
    [0x7f800000n, f32Value(1)],
    [0x7fc00000n, f32Value(1)],
    [f32Value(1), 0x7fc00000n],
    [f32Value(1), 0x7f800001n], // signaling NaN input, classification only
  );
  return pairs;
}

function f64ExtraPairs() {
  const pairs = [];
  for (const base of [0x3ff0000000000000n, 0x3ff0000000000001n, 0x3fefffffffffffffn]) {
    for (const delta of [
      0x3ca0000000000000n, // 2^-53
      0x3ca0000000000001n,
      0x3c9fffffffffffffn,
      0xbff0000000000000n,
      0x7fefffffffffffffn,
      0x0010000000000000n,
    ]) {
      pairs.push([base, delta]);
    }
  }
  // 2^53 and its neighbours are only representable as explicit bit patterns
  // around integer arithmetic; subnormal and overflow edges are included too.
  pairs.push(
    [f64Value(2), f64Value(0.5)],
    [f64Value(3), f64Value(0.5)],
    [f64Value(2), f64Value(3)],
    [f64Value(5), f64Value(3)],
    [f64Value(-5), f64Value(3)],
    [f64Value(5), f64Value(-3)],
    [f64Value(1), f64Value(0)],
    [f64Value(1), f64Value(-0)],
    [0x8000000000000000n, 0x0000000000000000n],
    [0x0000000000000000n, 0x8000000000000000n],
    [0x7fefffffffffffffn, f64Value(2)],
    [0xffefffffffffffff, f64Value(2)],
    [0x0000000000000001n, f64Value(0.5)],
    [0x8000000000000001n, f64Value(0.5)],
    [0x0000000000000003n, f64Value(0.5)],
    [0x0010000000000000n, f64Value(0.5)],
    [0x7fefffffffffffffn, f64Value(1.0000000000000002)],
    [0x4340000000000000n, f64Value(1)], // 2^53 + 1 tie
    [0x4340000000000001n, f64Value(1)], // 2^53 + 2 + 1 tie
    [0x433fffffffffffffn, f64Value(1)],
    [f64Value(1), 0x7ff0000000000000n],
    [0x8000000000000000n, 0x7ff0000000000000n],
    [0x7ff0000000000000n, f64Value(1)],
    [0x7ff8000000000000n, f64Value(1)],
    [f64Value(1), 0x7ff8000000000000n],
    [f64Value(1), 0x7ff0000000000001n],
  );
  return pairs;
}

function f32UnaryValues() {
  const extra = [
    0x3f000000n, 0xbf000000n, // ±0.5
    0x3fc00000n, 0xbfc00000n, // ±1.5
    0x40200000n, 0xc0200000n, // ±2.5
    0x3ecccccdn, 0xbecccccdn, // ±0.4
    0x3f19999an, 0xbf19999an, // ±0.6
    0x4b800001n, 0x4b7fffffn, // near 2^24
    0x7f7fffffn, 0xff7fffffn,
    0x00800001n, 0x007fffffn,
    0x7f800000n, 0xff800000n, 0x7fc00000n,
  ];
  return [...new Set([...F32_SPECIALS, ...extra].map(x => x.toString()))].map(BigInt);
}

function f64UnaryValues() {
  const extra = [
    f64Value(0.5), f64Value(-0.5),
    f64Value(1.5), f64Value(-1.5),
    f64Value(2.5), f64Value(-2.5),
    f64Value(0.4), f64Value(-0.4),
    f64Value(0.6), f64Value(-0.6),
    bitsFromNumber(2 ** 52 - 1, F64),
    bitsFromNumber(2 ** 52 + 2, F64),
    0x7fefffffffffffffn, 0xffefffffffffffff,
    0x0010000000000001n, 0x000fffffffffffffn,
    0x7ff0000000000000n, 0xfff0000000000000n, 0x7ff8000000000000n,
  ];
  return [...new Set([...F64_SPECIALS, ...extra].map(x => x.toString()))].map(BigInt);
}

function f32ToF64Cases(rand) {
  const values = new Set(F32_SPECIALS.map(x => x.toString()));
  for (const bits of [
    0x3f800001n, 0xbf800001n, 0x00800001n, 0x807fffffn,
    0x00000002n, 0x7f7fffffn, 0x7f800001n,
  ]) values.add(bits.toString());
  for (let i = 0; i < 16; i++) values.add((rand() & 0xffffffffn).toString());
  return [...values].map(BigInt);
}

function f64ToF32Cases(rand) {
  const values = new Set(F64_SPECIALS.map(x => x.toString()));
  for (const bits of [
    0x3ff0000000000001n, 0x3ff0000010000000n, // above 1 with extra mantissa
    0x3ff000000fffffffn, 0x3ff0000010000001n,
    0x3fd0000000000000n, 0x3fd0000010000000n, // 0.25 midpoint-ish
    0x0000000000000002n, 0x0010000000000001n,
    0x47efffffe0000000n, 0x47effffff0000000n, // near f32 max
    0x47effffff0000001n, 0x47f0000000000000n, // f32 overflow edge
    0x36a0000000000000n, 0x3690000000000000n, // f32 subnormal edge
    0x7ff0000000000001n,
  ]) values.add(bits.toString());
  const subnormalEdge = [
    f64Value(2 ** -149),
    f64Value(2 ** -150),
    f64Value(3 * 2 ** -150),
    f64Value(2 ** -151),
    f64Value(-(2 ** -150)),
  ];
  // Include f32 rounding midpoints constructed from an exact f32 widening.
  for (const base of [
    0x3f800000n, 0x3f800001n, 0x7f7fffffn, 0x00000001n, 0x00800000n,
  ]) {
    const wide = f32ToF64(base);
    values.add((wide | (1n << 28n)).toString());
    values.add((wide | (1n << 28n) + 1n).toString());
    values.add((wide + (1n << 28n) - 1n).toString());
  }
  for (const bits of subnormalEdge) values.add(bits.toString());
  for (let i = 0; i < 24; i++) values.add(rand().toString());
  return [...values].map(BigInt);
}

function f32RoundtripCases(rand) {
  const values = new Set(
    [...F32_SPECIALS, ...f32UnaryValues()].map(x => x.toString()),
  );
  for (let i = 0; i < 8; i++) values.add((rand() & 0xffffffffn).toString());
  return [...values]
    .map(BigInt)
    .filter(bits => {
      // JavaScript hosts may quiet signaling NaNs while constructing a Float;
      // keep sNaN out of exact round-trip bit checks and test it via category
      // in the f32-to-f64 case instead.
      const exp = (bits >> 23n) & 0xffn;
      const frac = bits & 0x7fffffn;
      return !(exp === 0xffn && frac !== 0n && (frac & 0x400000n) === 0n);
    });
}

function intToFloatCases() {
  const i32 = [
    0n, 1n, -1n, 2147483647n, -2147483648n,
    16777215n, 16777216n, 16777217n, 16777218n, 16777219n,
    33554431n, 33554433n, 0x12345678n, -123456789n,
  ];
  const u32 = [
    0n, 1n, 4294967295n, 2147483648n,
    16777215n, 16777216n, 16777217n, 16777218n,
    33554431n, 0x12345678n, 0xdeadbeefn,
  ];
  const i64 = [
    0n, 1n, -1n,
    9223372036854775807n, -9223372036854775808n,
    9007199254740991n, 9007199254740992n, 9007199254740993n,
    9007199791611905n, 9007200865353727n,
    9223372036854774784n, -9223372036854774784n,
    0x123456789abcdefn, -0x123456789abcdefn,
  ];
  const u64 = [
    0n, 1n, 18446744073709551615n, 9223372036854775808n,
    9007199254740991n, 9007199254740992n, 9007199254740993n,
    9007199791611905n, 9007200865353727n,
    0x123456789abcdefn, 0xfedcba9876543210n,
  ];
  const groups = [
    [i32, 32, true], [u32, 32, false],
    [i64, 64, true], [u64, 64, false],
  ];
  const cases = [];
  for (let op = 0; op < 8; op++) {
    const group = groups[op % 4];
    const [values, width, signed] = group;
    for (const value of values) {
      const raw = BigInt.asUintN(width, value);
      cases.push({ op, input: raw, value, signed, width });
    }
  }
  return cases;
}

function floatToIntCases(rand) {
  const f64Values = [
    f64Value(0), f64Value(-0), f64Value(0.9), f64Value(-0.9),
    f64Value(1.9), f64Value(-1.9),
    f64Value(2147483647), f64Value(2147483647.9),
    f64Value(2147483648), f64Value(-2147483648),
    f64Value(-2147483648.9), f64Value(4294967295),
    f64Value(4294967296), f64Value(18446744073709551615),
    f64Value(18446744073709551616),
    0x43dfffffffffffffn, // largest binary64 below 2^63
    0x43e0000000000000n, // 2^63
    0xc3e0000000000000n, // -2^63
    0x43efffffffffffffn, // largest binary64 below 2^64
    0x43f0000000000000n, // 2^64
    0x0000000000000001n, 0x7fefffffffffffffn,
    0x7ff0000000000000n, 0xfff0000000000000n,
    0x7ff8000000000000n, 0xfff8000000000000n,
  ];
  for (let i = 0; i < 12; i++) f64Values.push(rand());
  const f32Values = [
    f32Value(0), f32Value(-0), f32Value(0.9), f32Value(-0.9),
    f32Value(1.9), f32Value(-1.9),
    f32Value(2147483648), f32Value(-2147483648),
    f32Value(4294967296),
    f32Value(9223372036854775808),
    f32Value(-9223372036854775808),
    f32Value(18446744073709551616),
    0x4effffffn, // largest f32 below 2^31
    0x4f000000n, // 2^31
    0xcf000000n, // -2^31
    0x4f7fffffn, 0x4f800000n,
    0x00000001n, 0x7f7fffffn,
    0x7f800000n, 0xff800000n, 0x7fc00000n,
  ];
  for (let i = 0; i < 8; i++) f32Values.push(rand() & 0xffffffffn);
  const cases = [];
  for (let target = 0; target < 4; target++) {
    for (const bits of f32Values) cases.push({ fmt: 'f32', target, input: bits });
  }
  for (let target = 0; target < 4; target++) {
    for (const bits of f64Values) cases.push({ fmt: 'f64', target, input: bits });
  }
  return cases;
}

const DOUBLE_MATH_INPUTS = {
  sin: [0.5, 1.0, -2.0, 3.141592653589793, 10.0, 100000.0],
  cos: [0.5, 1.0, -2.0, 3.141592653589793, 10.0, 100000.0],
  tan: [0.5, 1.0, -0.7, 2.0, 10.0],
  exp: [0.5, -1.0, 2.0, 10.0, -10.0, 100.0],
  ln: [0.5, 2.0, 10.0, 3.5, 1e300, 1e-300],
  log2: [0.5, 2.0, 10.0, 3.5],
  log10: [0.5, 2.0, 10.0, 3.5],
  pow: [[2, 3], [2, 0.5], [10, 2.5], [0.5, -2], [1.0001, 1000], [3.7, 0.33]],
  hypot: [[3, 4], [1e150, 1e150], [1e-150, 1e-150], [0.3, 0.4]],
  cbrt: [8, -27, 2, 1e300],
  sinh: [0.5, -1, 2],
  cosh: [0.5, -1, 2, 10],
  tanh: [0.5, -1, 2, 10],
  asin: [0.5, -0.5, 0.123, 0.99],
  acos: [0.5, -0.5, 0.123, 0.99],
  atan: [0.5, -1, 2, 1e100],
  atan2: [[1, 1], [1, -1], [-1, -1], [0.3, 0.4], [-0.5, 2]],
  expm1: [1e-8, 0.5, -0.5, 1],
  ln_1p: [1e-8, 0.5, -0.5, 2],
};

const FLOAT_MATH_INPUTS = {
  sin: [0.5, 1.0, -2.0, 3.1415927, 10.0],
  cos: [0.5, 1.0, -2.0, 3.1415927, 10.0],
  tan: [0.5, 1.0, -0.7, 2.0],
  exp: [0.5, -1.0, 2.0, 10.0, -10.0],
  ln: [0.5, 2.0, 10.0, 3.5, 1e30, 1e-30],
  ln_1p: [1e-6, 0.5, -0.5, 2.0],
  expm1: [1e-6, 0.5, -0.5, 1.0],
  pow: [[2, 3], [2, 0.5], [10, 2.5], [0.5, -2], [3.7, 0.33]],
  hypot: [[3, 4], [1e30, 1e30], [1e-30, 1e-30], [0.3, 0.4]],
  cbrt: [8, -27, 2, 1e30],
  sinh: [0.5, -1, 2],
  cosh: [0.5, -1, 2, 10],
  tanh: [0.5, -1, 2, 10],
  asin: [0.5, -0.5, 0.123, 0.99],
  acos: [0.5, -0.5, 0.123, 0.99],
  atan: [0.5, -1, 2, 1e30],
  atan2: [[1, 1], [1, -1], [-1, -1], [0.3, 0.4], [-0.5, 2]],
};

function mathCases(fmt, opNames, inputs, valueToBits) {
  const cases = [];
  for (let op = 0; op < opNames.length; op++) {
    const name = opNames[op];
    const values = inputs[name];
    if (!values) continue;
    for (const spec of values) {
      const args = Array.isArray(spec) ? spec : [spec, 0];
      const aBits = valueToBits(args[0]);
      const bBits = valueToBits(args[1] ?? 0);
      cases.push({
        op,
        opName: name,
        fmt,
        args: [aBits, bBits],
        unary: !Array.isArray(spec) || ['atan2', 'pow', 'hypot'].includes(name) === false,
        binary: ['atan2', 'pow', 'hypot'].includes(name),
      });
    }
  }
  return cases;
}

export function buildCases(seed = 20261218) {
  if (typeof seed !== 'number' || !Number.isFinite(seed)) {
    throw new TypeError('options.seed must be a finite number');
  }
  const rand = splitmix64(Math.trunc(seed));
  const checks = [];
  const sourceLines = ['// Generated numeric probe cases. Do not edit by hand.'];

  const f32Pairs = dedupePairs([
    ...F32_SPECIALS.flatMap(a => F32_SPECIALS.map(b => [a, b])),
    ...f32ExtraPairs(),
  ]);
  for (let i = 0; i < 32; i++) {
    const a = rand() & 0xffffffffn;
    const b = rand() & 0xffffffffn;
    f32Pairs.push([a, b]);
  }
  const f64Pairs = dedupePairs([
    ...F64_SPECIALS.flatMap(a => F64_SPECIALS.map(b => [a, b])),
    ...f64ExtraPairs(),
  ]);
  for (let i = 0; i < 32; i++) {
    const a = rand();
    const b = rand();
    f64Pairs.push([a, b]);
  }

  const f32BinEntries = [];
  const f64BinEntries = [];
  const modMethodPairs = f32Pairs.slice(0, 10);
  const modMethodPairs64 = f64Pairs.slice(0, 10);

  const addBinCases = (fmt, pairs, entries, prefix) => {
    for (const [a, b] of pairs) {
      for (let op = 0; op < 5; op++) {
        const index = entries.length;
        entries.push([op, a, b]);
        checks.push({
          id: `${prefix}.${BIN_OPS[op]}.${index}`,
          group: 'binary',
          fmt,
          op: BIN_OPS[op],
          opCode: op,
          args: [a, b],
          arrayIndex: index,
        });
      }
    }
    for (const [a, b] of fmt === 'f32' ? modMethodPairs : modMethodPairs64) {
      const index = entries.length;
      entries.push([5, a, b]);
      checks.push({
        id: `${prefix}.${BIN_OPS[5]}.${index}`,
        group: 'binary',
        fmt,
        op: BIN_OPS[5],
        opCode: 5,
        args: [a, b],
        arrayIndex: index,
      });
    }
  };
  addBinCases('f32', f32Pairs, f32BinEntries, 'f32');
  addBinCases('f64', f64Pairs, f64BinEntries, 'f64');

  const f32UnaryEntries = [];
  const f64UnaryEntries = [];
  const addUnaryCases = (fmt, values, entries, prefix) => {
    for (const bits of values) {
      for (let op = 0; op < UNARY_OPS.length; op++) {
        const index = entries.length;
        entries.push([op, bits]);
        checks.push({
          id: `${prefix}.${UNARY_OPS[op]}.${index}`,
          group: 'unary',
          fmt,
          op: UNARY_OPS[op],
          opCode: op,
          args: [bits],
          arrayIndex: index,
        });
      }
    }
  };
  addUnaryCases('f32', f32UnaryValues(), f32UnaryEntries, 'f32');
  addUnaryCases('f64', f64UnaryValues(), f64UnaryEntries, 'f64');

  const f32ChainEntries = [];
  const f64ChainEntries = [];
  const addChainCases = (fmt, entries, prefix) => {
    const value = fmt === 'f32' ? f32Value : f64Value;
    const d = fmt === 'f32' ? 2 ** -13 : 2 ** -27;
    const maxFinite = fmt === 'f32' ? 0x7f7fffffn : 0x7fefffffffffffffn;
    const minSub = 0x00000001n;
    const two = fmt === 'f32' ? 0x40000000n : 0x4000000000000000n;
    const half = fmt === 'f32' ? 0x3f000000n : 0x3fe0000000000000n;
    const minNormal = fmt === 'f32' ? 0x00800000n : 0x0010000000000000n;
    const witnesses = [
      [0, value(1 + d), value(1 - d), value(-1)],
      [0, value(1 + d * 2), value(1 - d * 2), value(-1)],
      [0, value(1 + 2 ** -(fmt === 'f32' ? 24 : 53)), value(1), value(-1)],
      [0, maxFinite, two, 0n],
      [0, minSub, half, 0n],
      [1, value(1), value(1), value(0.5)],
      [1, value(1 + 2 ** -20), value(-1), value(2)],
      [2, value(5), value(3), value(0.5)],
      [2, maxFinite, maxFinite, value(2)],
      [3, value(1), value(3), value(3)],
      [3, minSub, minNormal, value(0.5)],
    ];
    for (const [kind, a, b, c] of witnesses) {
      const aa = fmt === 'f64' ? BigInt(a) : BigInt(a) & 0xffffffffn;
      const bb = fmt === 'f64' ? BigInt(b) : BigInt(b) & 0xffffffffn;
      const cc = fmt === 'f64' ? BigInt(c) : BigInt(c) & 0xffffffffn;
      const index = entries.length;
      entries.push([kind, aa, bb, cc]);
      checks.push({
        id: `${prefix}.chain.${CHAIN_KINDS[kind]}.${index}`,
        group: 'chain',
        fmt,
        kind: CHAIN_KINDS[kind],
        opCode: kind,
        args: [aa, bb, cc],
        arrayIndex: index,
      });
    }
    // Several seeded random chains exercise sequential rounding away from the
    // hand-picked witnesses.
    for (let i = 0; i < 8; i++) {
      const a = fmt === 'f32' ? rand() & 0xffffffffn : rand();
      const b = fmt === 'f32' ? rand() & 0xffffffffn : rand();
      const c = fmt === 'f32' ? rand() & 0xffffffffn : rand();
      const kind = i % 4;
      const index = entries.length;
      entries.push([kind, a, b, c]);
      checks.push({
        id: `${prefix}.chain.${CHAIN_KINDS[kind]}.${index}`,
        group: 'chain',
        fmt,
        kind: CHAIN_KINDS[kind],
        opCode: kind,
        args: [a, b, c],
        arrayIndex: index,
      });
    }
  };
  addChainCases('f32', f32ChainEntries, 'f32');
  addChainCases('f64', f64ChainEntries, 'f64');

  const f32ToF64 = f32ToF64Cases(rand);
  f32ToF64.forEach((bits, index) => {
    checks.push({
      id: `conv.f32_to_f64.${index}`,
      group: 'convert',
      fmt: 'f32',
      op: 'f32_to_f64',
      args: [bits],
      arrayIndex: index,
    });
  });
  const f64ToF32 = f64ToF32Cases(rand);
  f64ToF32.forEach((bits, index) => {
    checks.push({
      id: `conv.f64_to_f32.${index}`,
      group: 'convert',
      fmt: 'f64',
      op: 'f64_to_f32',
      args: [bits],
      arrayIndex: index,
    });
  });
  const f32Roundtrip = f32RoundtripCases(rand);
  f32Roundtrip.forEach((bits, index) => {
    checks.push({
      id: `conv.f32_roundtrip.${index}`,
      group: 'convert',
      fmt: 'f32',
      op: 'f32_roundtrip',
      args: [bits],
      arrayIndex: index,
    });
  });

  const intToFloat = intToFloatCases();
  intToFloat.forEach((item, index) => {
    checks.push({
      id: `conv.${INT_TO_FLOAT_OPS[item.op]}.${index}`,
      group: 'convert',
      fmt: item.op < 4 ? 'f32' : 'f64',
      op: 'int_to_float',
      opCode: item.op,
      opName: INT_TO_FLOAT_OPS[item.op],
      args: [item.input],
      rawValue: item.value,
      signed: item.signed,
      width: item.width,
      arrayIndex: index,
    });
  });

  const floatToInt = floatToIntCases(rand);
  const floatToIntLocal = { f32: 0, f64: 0 };
  floatToInt.forEach(item => {
    const index = floatToIntLocal[item.fmt]++;
    checks.push({
      id: `conv.${item.fmt}_to_${FLOAT_TO_INT_OPS[item.target]}.${index}`,
      group: 'convert',
      fmt: item.fmt,
      op: 'float_to_int',
      opCode: item.target,
      opName: FLOAT_TO_INT_OPS[item.target],
      args: [item.input],
      arrayIndex: index,
    });
  });

  const mathDouble = mathCases('f64', DOUBLE_MATH_OPS, DOUBLE_MATH_INPUTS, f64Value);
  mathDouble.forEach((item, index) => {
    checks.push({
      id: `math.double.${item.opName}.${index}`,
      group: 'math',
      fmt: 'f64',
      op: item.opName,
      opCode: item.op,
      args: item.args,
      binary: item.binary,
      arrayIndex: index,
    });
  });
  const mathFloat = mathCases('f32', FLOAT_MATH_OPS, FLOAT_MATH_INPUTS, f32Value);
  mathFloat.forEach((item, index) => {
    checks.push({
      id: `math.float.${item.opName}.${index}`,
      group: 'math',
      fmt: 'f32',
      op: item.opName,
      opCode: item.op,
      args: item.args,
      binary: item.binary,
      arrayIndex: index,
    });
  });

  const emitArray = (name, type, entries, formatEntry) => {
    sourceLines.push(`let ${name} : Array[${type}] = [`);
    for (const entry of entries) sourceLines.push(`  ${formatEntry(entry)},`);
    sourceLines.push(']');
  };

  emitArray(
    'f32_bin_cases',
    '(Int32, UInt32, UInt32)',
    f32BinEntries,
    ([op, a, b]) => `(${op}, ${hex32(a)}, ${hex32(b)})`,
  );
  emitArray(
    'f64_bin_cases',
    '(Int32, UInt64, UInt64)',
    f64BinEntries,
    ([op, a, b]) => `(${op}, ${hex64(a)}, ${hex64(b)})`,
  );
  emitArray(
    'f32_unary_cases',
    '(Int32, UInt32)',
    f32UnaryEntries,
    ([op, a]) => `(${op}, ${hex32(a)})`,
  );
  emitArray(
    'f64_unary_cases',
    '(Int32, UInt64)',
    f64UnaryEntries,
    ([op, a]) => `(${op}, ${hex64(a)})`,
  );
  emitArray(
    'f32_chain_cases',
    '(Int32, UInt32, UInt32, UInt32)',
    f32ChainEntries,
    ([op, a, b, c]) => `(${op}, ${hex32(a)}, ${hex32(b)}, ${hex32(c)})`,
  );
  emitArray(
    'f64_chain_cases',
    '(Int32, UInt64, UInt64, UInt64)',
    f64ChainEntries,
    ([op, a, b, c]) => `(${op}, ${hex64(a)}, ${hex64(b)}, ${hex64(c)})`,
  );
  emitArray(
    'f32_to_f64_cases',
    'UInt32',
    f32ToF64,
    bits => hex32(bits),
  );
  emitArray(
    'f64_to_f32_cases',
    'UInt64',
    f64ToF32,
    bits => hex64(bits),
  );
  emitArray(
    'f32_roundtrip_cases',
    'UInt32',
    f32Roundtrip,
    bits => hex32(bits),
  );
  emitArray(
    'int_to_float_cases',
    '(Int32, UInt64)',
    intToFloat.map(item => [item.op, item.input]),
    ([op, bits]) => `(${op}, ${hex64(bits)})`,
  );
  emitArray(
    'f32_to_int_cases',
    '(Int32, UInt32)',
    floatToInt.filter(x => x.fmt === 'f32').map(item => [item.target, item.input]),
    ([op, bits]) => `(${op}, ${hex32(bits)})`,
  );
  emitArray(
    'f64_to_int_cases',
    '(Int32, UInt64)',
    floatToInt.filter(x => x.fmt === 'f64').map(item => [item.target, item.input]),
    ([op, bits]) => `(${op}, ${hex64(bits)})`,
  );
  emitArray(
    'math_double_cases',
    '(Int32, UInt64, UInt64)',
    mathDouble.map(item => [item.op, item.args[0], item.args[1]]),
    ([op, a, b]) => `(${op}, ${hex64(a)}, ${hex64(b)})`,
  );
  emitArray(
    'math_float_cases',
    '(Int32, UInt32, UInt32)',
    mathFloat.map(item => [item.op, item.args[0], item.args[1]]),
    ([op, a, b]) => `(${op}, ${hex32(a)}, ${hex32(b)})`,
  );

  return { checks, moonSource: sourceLines.join('\n') + '\n' };
}
