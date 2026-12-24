// Seed-reproducible composable typed AST generator.

import { Prng, seedToU32, hashString } from './prng.mjs';
import { astHash } from './ast.mjs';
import {
  canonical,
  evaluate,
  f32Bits,
  f64Bits,
} from './interpreter.mjs';
import { transformAst, transformSummary } from './transforms.mjs';

export const FEATURES = [
  'i32', 'u32', 'i64', 'u64', 'f32', 'f64',
  'byte', 'char', 'bytes',
  'tuple', 'struct', 'enum', 'option', 'result', 'match',
  'generic', 'trait_dynamic',
  'error', 'async', 'mutable',
  'array_view', 'string_view',
];

export const DEFAULT_COUNT = FEATURES.length;
export const DEFAULT_DEPTH = 3;

export const GENERATION_LIMITS = {
  minCount: 1,
  maxCount: 128,
  minDepth: 0,
  maxDepth: 6,
};

export function checkGenerationLimits({ count, depth } = {}) {
  const c = count === undefined ? DEFAULT_COUNT : count;
  const d = depth === undefined ? DEFAULT_DEPTH : depth;
  if (!Number.isInteger(c) || c < GENERATION_LIMITS.minCount || c > GENERATION_LIMITS.maxCount) {
    return {
      ok: false,
      field: 'count',
      message: `count must be an integer in [${GENERATION_LIMITS.minCount}, ${GENERATION_LIMITS.maxCount}]`,
    };
  }
  if (!Number.isInteger(d) || d < GENERATION_LIMITS.minDepth || d > GENERATION_LIMITS.maxDepth) {
    return {
      ok: false,
      field: 'depth',
      message: `depth must be an integer in [${GENERATION_LIMITS.minDepth}, ${GENERATION_LIMITS.maxDepth}]`,
    };
  }
  return { ok: true, count: c, depth: d };
}

const INT_TYPES = ['i32', 'u32', 'i64', 'u64'];
const SIGNED_INT_TYPES = new Set(['i32', 'i64']);
const INT_OPS = ['+', '-', '*', '&', '|', '^'];
const FLOAT_OPS = ['+', '-', '*'];
const CMP_OPS = ['<', '<=', '>', '>=', '==', '!='];
const CHARS = ['A', 'z', '0', '_', 'é', 'Ω', '中', '😀'];

function lit(type, value) {
  return { kind: 'lit', type, value };
}

function i64Lit(rng) {
  const boundaries = [
    '-9223372036854775808',
    '9223372036854775807',
    '-1',
    '0',
    '1',
    '2147483647',
    '-2147483648',
  ];
  if (rng.bool(0.35)) return lit('i64', rng.pick(boundaries));
  const hi = BigInt(rng.nextU32());
  const lo = BigInt(rng.nextU32());
  return lit('i64', BigInt.asIntN(64, (hi << 32n) | lo).toString());
}

function u64Lit(rng) {
  const boundaries = [
    '0',
    '1',
    '18446744073709551615',
    '18446744073709551614',
    '9223372036854775808',
    '4294967295',
  ];
  if (rng.bool(0.35)) return lit('u64', rng.pick(boundaries));
  const hi = BigInt(rng.nextU32());
  const lo = BigInt(rng.nextU32());
  return lit('u64', BigInt.asUintN(64, (hi << 32n) | lo).toString());
}

function intLit(type, rng) {
  if (type === 'i64') return i64Lit(rng);
  if (type === 'u64') return u64Lit(rng);
  if (type === 'i32') {
    if (rng.bool(0.35)) {
      return lit('i32', rng.pick([-2147483648, 2147483647, -1, 0, 1, 255, 65535]));
    }
    return lit('i32', rng.int(-2147483648, 2147483647));
  }
  if (type === 'u32') {
    if (rng.bool(0.35)) {
      return lit('u32', rng.pick([0, 1, 4294967295, 4294967294, 2147483648, 65535]));
    }
    return lit('u32', rng.int(0, 4294967295));
  }
  throw new Error(`not an integer type: ${type}`);
}

function charCode(rng) {
  const ranges = [
    [0x20, 0x7e],
    [0xa0, 0xd7ff],
    [0xe000, 0xfffd],
    [0x10000, 0x10ffff],
  ];
  const [lo, hi] = rng.pick(ranges);
  return rng.int(lo, hi);
}

function genCharExpr(rng, depth) {
  const code = charCode(rng);
  if (depth > 0 && rng.bool(0.45)) {
    return {
      kind: 'cast',
      type: 'char',
      op: 'i32_to_char',
      arg: lit('i32', code),
    };
  }
  return lit('char', code);
}

function genByteExpr(rng, depth) {
  if (depth > 0 && rng.bool(0.45)) {
    return {
      kind: 'cast',
      type: 'byte',
      op: 'i32_to_byte',
      arg: lit('i32', rng.int(-1000, 1000)),
    };
  }
  return lit('byte', rng.int(0, 255));
}

function genFloatExpr(type, rng, depth) {
  const floatLit = () => {
    const whole = rng.int(-24, 24);
    const frac = rng.pick([0, 0.25, 0.5, 0.75, -0.25, -0.5]);
    const value = whole + frac;
    return type === 'f32'
      ? { kind: 'lit', type, bits: f32Bits(value).toString(16).padStart(8, '0') }
      : { kind: 'lit', type, bits: f64Bits(value).toString(16).padStart(16, '0') };
  };
  if (depth <= 0 || rng.bool(0.32)) return floatLit();
  const choice = rng.int(0, 99);
  if (choice < 70) {
    return {
      kind: 'bin',
      type,
      op: rng.pick(FLOAT_OPS),
      left: genFloatExpr(type, rng, depth - 1),
      right: genFloatExpr(type, rng, depth - 1),
    };
  }
  if (choice < 85) {
    return {
      kind: 'un',
      type,
      op: 'neg',
      arg: genFloatExpr(type, rng, depth - 1),
    };
  }
  return {
    kind: 'if',
    type,
    cond: genCmpExpr(type, rng, depth - 1),
    then: genFloatExpr(type, rng, depth - 1),
    else: genFloatExpr(type, rng, depth - 1),
  };
}

function castSourceType(op) {
  switch (op) {
    case 'i32_to_i64':
    case 'i32_to_u32':
    case 'i32_to_byte':
    case 'i32_to_char': return 'i32';
    case 'u32_to_i32': return 'u32';
    case 'i64_to_i32':
    case 'i64_to_u64': return 'i64';
    case 'u64_to_i64': return 'u64';
    case 'byte_to_i32': return 'byte';
    case 'char_to_i32': return 'char';
    default: throw new Error(`unknown cast op ${op}`);
  }
}

function genIntExpr(type, rng, depth) {
  if (depth <= 0 || rng.bool(0.32)) return intLit(type, rng);
  const choice = rng.int(0, 99);
  if (choice < 62) {
    return {
      kind: 'bin',
      type,
      op: rng.pick(INT_OPS),
      left: genIntExpr(type, rng, depth - 1),
      right: genIntExpr(type, rng, depth - 1),
    };
  }
  if (choice < 74 && SIGNED_INT_TYPES.has(type)) {
    return {
      kind: 'un',
      type,
      op: 'neg',
      arg: genIntExpr(type, rng, depth - 1),
    };
  }
  if (choice < 88) {
    const ops = {
      i32: ['u32_to_i32', 'i64_to_i32', 'byte_to_i32', 'char_to_i32'],
      u32: ['i32_to_u32'],
      i64: ['i32_to_i64', 'u64_to_i64'],
      u64: ['i64_to_u64'],
    }[type];
    const op = rng.pick(ops);
    const source = castSourceType(op);
    let arg;
    if (source === 'byte') arg = genByteExpr(rng, depth - 1);
    else if (source === 'char') arg = genCharExpr(rng, depth - 1);
    else arg = genIntExpr(source, rng, depth - 1);
    return { kind: 'cast', type, op, arg };
  }
  return {
    kind: 'if',
    type,
    cond: genCmpExpr(type, rng, depth - 1),
    then: genIntExpr(type, rng, depth - 1),
    else: genIntExpr(type, rng, depth - 1),
  };
}

function genCmpExpr(type, rng, depth) {
  const operand = () => {
    if (type === 'f32' || type === 'f64') {
      return genFloatExpr(type, rng, Math.max(0, depth - 1));
    }
    return genIntExpr(type, rng, Math.max(0, depth - 1));
  };
  return {
    kind: 'cmp',
    type: 'bool',
    op: rng.pick(CMP_OPS),
    left: operand(),
    right: operand(),
  };
}

function genI32(rng, depth) {
  return genIntExpr('i32', rng, depth);
}

function genBytesProbe(rng) {
  const length = rng.int(1, 7);
  const bytes = [];
  for (let i = 0; i < length; i++) bytes.push(rng.int(0, 255));
  return { kind: 'bytes_probe', type: 'bytes', bytes, mask: rng.int(0, 255) };
}

function genTupleProbe(rng, depth) {
  return {
    kind: 'tuple_probe',
    type: 'tuple',
    left: genI32(rng, depth),
    right: genI32(rng, depth),
  };
}

function genPointProbe(rng, depth) {
  return {
    kind: 'point_probe',
    type: 'point',
    x: genI32(rng, depth),
    y: genI32(rng, depth),
    dx: genI32(rng, depth),
  };
}

function genShapeProbe(rng, depth) {
  return {
    kind: 'shape_probe',
    type: 'i32',
    tag: rng.pick(['num', 'pair', 'empty']),
    a: genI32(rng, depth),
    b: genI32(rng, depth),
    bias: genI32(rng, depth),
    fallback: genI32(rng, depth),
  };
}

function genOptionProbe(rng, depth) {
  return {
    kind: 'option_probe',
    type: 'i32',
    present: rng.bool(0.7),
    value: genI32(rng, depth),
    threshold: rng.int(-10, 10),
    offset: genI32(rng, depth),
    fallback: genI32(rng, depth),
  };
}

function genResultProbe(rng, depth) {
  return {
    kind: 'result_probe',
    type: 'i32',
    ok: rng.bool(0.65),
    value: genI32(rng, depth),
    err: rng.pick(['bad', 'denied', 'E', 'no']),
    offset: genI32(rng, depth),
    fallback: genI32(rng, depth),
  };
}

function genMatchProbe(rng, depth) {
  return {
    kind: 'match_probe',
    type: 'i32',
    present: rng.bool(0.7),
    a: genI32(rng, depth),
    b: genI32(rng, depth),
    limit: genI32(rng, depth),
  };
}

function genReceiver(rng, depth, impl) {
  return {
    impl,
    value: genI32(rng, depth),
    weight: impl === 'gain' ? genI32(rng, depth) : null,
  };
}

function genGenericProbe(rng, depth) {
  const impl = rng.pick(['meter', 'gain']);
  const mode = rng.pick(['single', 'pair']);
  const items = [genReceiver(rng, depth, impl)];
  if (mode === 'pair') items.push(genReceiver(rng, depth, impl));
  return { kind: 'generic_probe', type: 'i32', impl, mode, items };
}

function genTraitDynamicProbe(rng, depth) {
  const count = rng.int(2, 4);
  const items = [];
  for (let i = 0; i < count; i++) {
    items.push(genReceiver(rng, depth, rng.pick(['meter', 'gain'])));
  }
  return {
    kind: 'trait_dynamic_probe',
    type: 'i32',
    items,
    swap: rng.bool(0.5),
  };
}

function genArrayViewProbe(rng) {
  const length = rng.int(3, 7);
  const elements = [];
  for (let i = 0; i < length; i++) elements.push(rng.int(-100, 100));
  const start = rng.int(0, length);
  const end = rng.int(start, length);
  return {
    kind: 'array_view_probe',
    type: 'string',
    elements,
    start,
    end,
    writeIndex: rng.int(0, length - 1),
    writeValue: rng.int(-200, 200),
  };
}

function genStringViewProbe(rng) {
  const length = rng.int(2, 6);
  let text = '';
  for (let i = 0; i < length; i++) text += rng.pick(CHARS);
  const chars = [...text];
  const startChar = rng.int(0, chars.length);
  const endChar = rng.int(startChar, chars.length);
  return {
    kind: 'string_view_probe',
    type: 'string',
    text,
    startChar,
    endChar,
  };
}

function genErrorProbe(rng, depth) {
  return {
    kind: 'error_probe',
    type: 'string',
    code: rng.int(-3, 3),
    amount: genI32(rng, depth),
  };
}

function genAsyncProbe(rng, depth) {
  return {
    kind: 'async_probe',
    type: 'i32',
    value: genI32(rng, depth),
    delta: rng.int(-25, 25),
    factor: rng.int(-5, 5),
    stages: rng.pick([1, 2]),
  };
}

function genMutableProbe(rng, depth) {
  const count = rng.int(2, 5);
  const steps = [];
  for (let i = 0; i < count; i++) {
    steps.push({
      op: rng.pick(['add', 'sub', 'mul']),
      value: genI32(rng, Math.max(0, depth - 1)),
    });
  }
  return {
    kind: 'mutable_probe',
    type: 'i32',
    init: genI32(rng, depth),
    steps,
  };
}

function genFeatureAst(feature, rng, depth) {
  switch (feature) {
    case 'i32': return genIntExpr('i32', rng, depth);
    case 'u32': return genIntExpr('u32', rng, depth);
    case 'i64': return genIntExpr('i64', rng, depth);
    case 'u64': return genIntExpr('u64', rng, depth);
    case 'f32': return genFloatExpr('f32', rng, depth);
    case 'f64': return genFloatExpr('f64', rng, depth);
    case 'byte': return genByteExpr(rng, depth);
    case 'char': return genCharExpr(rng, depth);
    case 'bytes': return genBytesProbe(rng);
    case 'tuple': return genTupleProbe(rng, Math.max(0, depth - 1));
    case 'struct': return genPointProbe(rng, Math.max(0, depth - 1));
    case 'enum': return genShapeProbe(rng, Math.max(0, depth - 1));
    case 'option': return genOptionProbe(rng, Math.max(0, depth - 1));
    case 'result': return genResultProbe(rng, Math.max(0, depth - 1));
    case 'match': return genMatchProbe(rng, Math.max(0, depth - 1));
    case 'generic': return genGenericProbe(rng, Math.max(0, depth - 1));
    case 'trait_dynamic': return genTraitDynamicProbe(rng, Math.max(0, depth - 1));
    case 'error': return genErrorProbe(rng, Math.max(0, depth - 1));
    case 'async': return genAsyncProbe(rng, Math.max(0, depth - 1));
    case 'mutable': return genMutableProbe(rng, Math.max(0, depth - 1));
    case 'array_view': return genArrayViewProbe(rng);
    case 'string_view': return genStringViewProbe(rng);
    default: throw new Error(`unknown feature ${feature}`);
  }
}

export function generateCases({ seed = 1, count, depth } = {}) {
  const limits = checkGenerationLimits({ count, depth });
  if (!limits.ok) throw new Error(limits.message);
  const normalizedSeed = seedToU32(seed);
  const master = new Prng(normalizedSeed);
  const offset = master.int(0, FEATURES.length - 1);
  const cases = [];
  const featureCounts = {};
  const transformCounts = {};
  const typeCounts = {};

  for (let i = 0; i < limits.count; i++) {
    const feature = FEATURES[(offset + i) % FEATURES.length];
    const caseSeed = (master.nextU32() ^ hashString(feature) ^ Math.imul(i + 1, 0x45d9f3b)) >>> 0;
    const rng = new Prng(caseSeed);
    const ast = genFeatureAst(feature, rng, limits.depth);
    const expected = canonical(ast.type, evaluate(ast));
    const transformed = transformAst(ast, rng);
    const transformedExpected = canonical(transformed.ast.type, evaluate(transformed.ast));
    if (transformedExpected !== expected) {
      throw new Error(
        `semantics-preserving transform changed expected value for case ${i} (${feature}): ` +
        `${expected} -> ${transformedExpected}`,
      );
    }
    const transformName = transformSummary(transformed);
    featureCounts[feature] = (featureCounts[feature] ?? 0) + 1;
    transformCounts[transformName] = (transformCounts[transformName] ?? 0) + 1;
    typeCounts[ast.type] = (typeCounts[ast.type] ?? 0) + 1;
    cases.push({
      id: String(i),
      feature,
      type: ast.type,
      ast,
      expected,
      transformed: {
        ast: transformed.ast,
        ops: transformed.ops,
        name: transformName,
        expected: transformedExpected,
      },
      astHash: astHash(ast),
      transformedHash: astHash(transformed.ast),
    });
  }

  return {
    seed: normalizedSeed,
    count: limits.count,
    depth: limits.depth,
    cases,
    featureCounts,
    transformCounts,
    typeCounts,
  };
}
