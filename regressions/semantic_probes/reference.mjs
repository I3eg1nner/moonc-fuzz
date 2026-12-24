// Independent expectations for the MoonBit semantic probes.
// The Float addition model uses exact BigInt arithmetic and round-to-nearest-even.

export const FLOAT_EXPONENTS = [25, 64, 103, 126, 127, 128, 150, 200, 253];
export const FLOAT_MANTISSAS = [0x000000, 0x000001, 0x7ffffe, 0x7fffff];
export const RADICES = [2, 3, 5, 8, 10, 12, 16, 36];

export const INT32_VALUES = [
  0n,
  1n,
  -1n,
  123456789n,
  -123456789n,
  2147483647n,
  -2147483648n,
  255n,
  -255n,
];

export const UINT32_VALUES = [
  0n,
  1n,
  0xffffffffn,
  0x80000000n,
  123456789n,
  0x12345678n,
];

export const INT64_VALUES = [
  0n,
  1n,
  -1n,
  9223372036854775807n,
  -9223372036854775808n,
  1234567890123456789n,
  -1234567890123456789n,
  0x123456789abcdefn,
];

export const UINT64_VALUES = [
  0n,
  1n,
  0xffffffffffffffffn,
  0x8000000000000000n,
  1234567890123456789n,
  0x123456789abcdefn,
];

const OP_NAMES = ['lt', 'le', 'gt', 'ge', 'eq', 'ne'];

const DOUBLE_PAIRS = [
  ['nan_one', 0x7ff8000000000000n, 0x3ff0000000000000n],
  ['one_nan', 0x3ff0000000000000n, 0x7ff8000000000000n],
  ['nan_nan', 0x7ff8000000000000n, 0x7ff8000000000000n],
  ['negnan_one', 0xfff8000000000000n, 0x3ff0000000000000n],
  ['one_negnan', 0x3ff0000000000000n, 0xfff8000000000000n],
  ['one_zero', 0x3ff0000000000000n, 0x0000000000000000n],
];

const FLOAT_PAIRS = [
  ['nan_one', 0x7fc00000, 0x3f800000],
  ['one_nan', 0x3f800000, 0x7fc00000],
  ['nan_nan', 0x7fc00000, 0x7fc00000],
];

export function encodeUtf16(text) {
  let units = '';
  for (let i = 0; i < text.length; i++) {
    units += text.charCodeAt(i).toString(16).padStart(4, '0');
  }
  return `${text.length}:${units}`;
}

function decodeFloat32(bits) {
  const sign = (bits >>> 31) & 1;
  const expField = (bits >>> 23) & 0xff;
  const frac = bits & 0x7fffff;
  if (expField === 0xff) {
    return { special: frac === 0 ? (sign ? '-inf' : 'inf') : 'nan' };
  }
  if (expField === 0) {
    return { sign, sig: BigInt(frac), exp: -149, zero: frac === 0 };
  }
  return {
    sign,
    sig: BigInt(0x800000 | frac),
    exp: expField - 150,
    zero: false,
  };
}

function packFloat32(signed, scale) {
  if (signed === 0n) return 0;
  const negative = signed < 0n;
  let mag = negative ? -signed : signed;
  const bitLen = mag.toString(2).length;
  let exponent = bitLen - 1 + scale;
  const signBits = negative ? 0x80000000 : 0;

  if (exponent > 127) return signBits | 0x7f800000;

  if (exponent >= -126) {
    const shift = bitLen - 24;
    let significand;
    if (shift > 0) {
      significand = mag >> BigInt(shift);
      const remainder = mag - (significand << BigInt(shift));
      const half = 1n << BigInt(shift - 1);
      if (remainder > half ||
          (remainder === half && (significand & 1n) === 1n)) {
        significand += 1n;
      }
    } else {
      significand = mag << BigInt(-shift);
    }
    if (significand === (1n << 24n)) {
      significand >>= 1n;
      exponent += 1;
    }
    if (exponent > 127) return signBits | 0x7f800000;
    const expField = exponent + 127;
    const frac = Number(significand & 0x7fffffn);
    return (signBits | (expField << 23) | frac) >>> 0;
  }

  // Subnormal or zero. All binary32 finite values are multiples of 2^-149.
  const shift = scale + 149;
  let units;
  if (shift >= 0) {
    units = mag << BigInt(shift);
  } else {
    const right = -shift;
    units = mag >> BigInt(right);
    const remainder = mag - (units << BigInt(right));
    const half = 1n << BigInt(right - 1);
    if (remainder > half || (remainder === half && (units & 1n) === 1n)) {
      units += 1n;
    }
  }
  if (units >= (1n << 23n)) {
    const expField = 1;
    const frac = Number(units - (1n << 23n));
    return (signBits | (expField << 23) | frac) >>> 0;
  }
  return (signBits | Number(units)) >>> 0;
}

export function binary32Add(aBits, bBits) {
  const a = decodeFloat32(aBits >>> 0);
  const b = decodeFloat32(bBits >>> 0);
  if (a.special || b.special) {
    throw new Error('binary32Add only models finite inputs');
  }
  const minExp = Math.min(a.exp, b.exp);
  const aMag = a.zero ? 0n : a.sig << BigInt(a.exp - minExp);
  const bMag = b.zero ? 0n : b.sig << BigInt(b.exp - minExp);
  const aSigned = a.sign ? -aMag : aMag;
  const bSigned = b.sign ? -bMag : bMag;
  return packFloat32(aSigned + bSigned, minExp);
}

function evaluateComparison(op, a, b) {
  switch (op) {
    case 0: return a < b;
    case 1: return a <= b;
    case 2: return a > b;
    case 3: return a >= b;
    case 4: return a == b;
    case 5: return a != b;
    default: throw new Error(`unknown comparison op ${op}`);
  }
}

function doubleFromBits(bits) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(bits);
  return buffer.readDoubleBE(0);
}

function floatFromBits(bits) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(bits >>> 0);
  return buffer.readFloatBE(0);
}

function addComparisonProbes(probes, prefix, pairs, decode) {
  for (const [label, aBits, bBits] of pairs) {
    const a = decode(aBits);
    const b = decode(bBits);
    for (let op = 0; op < OP_NAMES.length; op++) {
      const result = evaluateComparison(op, a, b);
      const base = `${prefix}.${label}.${OP_NAMES[op]}`;
      probes.push(
        { id: `${base}.direct`, category: 'numeric', expected: String(result) },
        { id: `${base}.negated`, category: 'numeric', expected: String(!result) },
        { id: `${base}.branch`, category: 'numeric', expected: result ? '1' : '2' },
        { id: `${base}.loop`, category: 'numeric', expected: result ? '3' : '0' },
      );
    }
  }
}

export function buildProbes() {
  const probes = [];

  for (const exp of FLOAT_EXPONENTS) {
    for (const mantissa of FLOAT_MANTISSAS) {
      for (const baseSign of [0, 1]) {
        for (const deltaSign of [0, 1]) {
          for (const neighbor of [-1, 0, 1]) {
            const baseBits =
              ((baseSign << 31) | (exp << 23) | mantissa) >>> 0;
            const deltaBits =
              ((deltaSign << 31) | (((exp - 24) << 23) + neighbor)) >>> 0;
            const resultBits = binary32Add(baseBits, deltaBits);
            const id = [
              'float.add',
              String(exp),
              mantissa.toString(16),
              String(baseSign),
              String(deltaSign),
              String(neighbor),
            ].join('.');
            probes.push({
              id,
              category: 'numeric',
              expected: resultBits.toString(16),
            });
          }
        }
      }
    }
  }

  addComparisonProbes(probes, 'nan.dcmp', DOUBLE_PAIRS, doubleFromBits);
  addComparisonProbes(probes, 'nan.fcmp', FLOAT_PAIRS, floatFromBits);

  const integerGroups = [
    ['i32', INT32_VALUES],
    ['u32', UINT32_VALUES],
    ['i64', INT64_VALUES],
    ['u64', UINT64_VALUES],
  ];
  for (const [typeName, values] of integerGroups) {
    for (let i = 0; i < values.length; i++) {
      for (const radix of RADICES) {
        probes.push({
          id: `int.radix.${typeName}.${i}.${radix}`,
          category: 'text',
          expected: encodeUtf16(values[i].toString(radix)),
        });
      }
    }
  }

  const textRecords = new Map([
    ['str.interp.evals', '3'],
    ['str.interp.shows', '3'],
    ['str.interp.content', encodeUtf16('1|2|3')],
    ['str.interp.mixed.evals', '2'],
    ['str.interp.mixed.shows', '2'],
    ['str.interp.mixed.content', encodeUtf16('中1|2🙂')],
    ['str.unicode.empty', encodeUtf16('')],
    ['str.unicode.newline', encodeUtf16('Ax\nyB')],
    ['str.unicode.combining', encodeUtf16('Ce\u0301D')],
    ['str.unicode.combining_distinct', 'true'],
    ['str.unicode.nonbmp', encodeUtf16('前🙂后')],
    ['str.unicode.nonbmp.codepoints', '3'],
  ]);
  for (const [id, expected] of textRecords) {
    probes.push({ id, category: 'text', expected });
  }

  return probes;
}
