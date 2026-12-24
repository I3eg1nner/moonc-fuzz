// Independent expectations for Float/Double <-> String and Unicode probes.
// Numeric expectations come from exact BigInt arithmetic in float_ref.mjs,
// not from any MoonBit backend output.

import {
  F32,
  F64,
  decodeBits,
  formatDoubleBits,
  formatFloatBits,
  makeRng,
  normalizeSeed,
  parseDecimalToBits,
  randomDecimalString,
  randomFloatString,
  roundBytesToF32Bits,
} from './float_ref.mjs';

export const TARGETS = ['wasm', 'wasm-gc', 'js', 'native'];
export const MODES = ['debug', 'release'];
export const DEFAULT_SEED = 1;

export const CURATED_DOUBLE_BITS = [
  0x0000000000000000n, // +0
  0x8000000000000000n, // -0
  0x0000000000000001n, // smallest positive subnormal
  0x8000000000000001n,
  0x000fffffffffffffn, // largest subnormal
  0x0010000000000000n, // smallest normal
  0x8010000000000000n,
  0x3ff0000000000000n, // 1
  0xbff0000000000000n,
  0x3fb999999999999an, // 0.1
  0x3fe0000000000000n, // 0.5
  0x4000000000000000n, // 2
  0x400921fb54442d18n, // pi
  0x3fd3333333333334n, // 0.30000000000000004
  0x3eb0c6f7a0b5ed8dn, // 1e-6
  0x3e7ad7f29abcaf48n, // 1e-7
  0x4415af1d78b58c40n, // 1e20
  0x444b1ae4d6e2ef50n, // 1e21
  0x4340000000000000n, // 2^53
  0x4340000000000001n, // 2^53 + 2
  0x43e0000000000000n, // 2^60
  0x7fefffffffffffffn, // max finite
  0xffefffffffffffffn,
  0x7fe1ccf385ebc8a0n, // 1e308
  0x7ff0000000000000n, // +Infinity
  0xfff0000000000000n, // -Infinity
  0x7ff8000000000000n, // quiet NaN
  0xfff8000000000000n, // negative quiet NaN
  0x7ff0000000000001n, // signaling NaN payload
  0xffffffffffffffffn, // all-ones NaN
];

export const CURATED_FLOAT_BITS = [
  0x00000000n,
  0x80000000n,
  0x00000001n, // smallest positive subnormal
  0x80000001n,
  0x007fffffn, // largest subnormal
  0x00800000n, // smallest normal
  0x80800000n,
  0x3f800000n, // 1
  0xbf800000n,
  0x3dcccccdn, // 0.1
  0x3f000000n, // 0.5
  0x40000000n, // 2
  0x4048f5c3n, // 3.14
  0x42f6e979n, // 123.456
  0x4b800000n, // 2^24
  0x4b800001n,
  0x4f000000n, // 2^31 -> 2147483600
  0x4f800000n, // 2^32
  0x60ad78ecn, // 1e20
  0x6258d727n, // 1e21
  0x358637bdn, // 1e-6
  0x33d6bf95n, // 1e-7
  0x7f7fffffn, // max finite
  0xff7fffffn,
  0x430e3400n, // 142.203125 tie case
  0x43463400n, // 198.203125 tie case
  0x7f800000n, // +Infinity
  0xff800000n, // -Infinity
  0x7fc00000n, // quiet NaN
  0xffc00000n, // negative quiet NaN
  0x7f800001n, // signaling NaN
  0xffffffffn, // all-ones NaN
];

// Curated parse_double inputs, mirrored in order by probe/main.mbt.
export const CURATED_PARSE_DOUBLE_STRINGS = [
  '0', '-0', '+0', '0.0', '-0.0', '0e0', '-0e0',
  '0e+999999999999999999999999999999999999',
  '-0e-999999999999999999999999999999999999',
  '1', '-1', '+1', '0.1', '-0.1', '1.5', '123.456', '.5',
  '1e5', '1E5', '1e+5', '1e-5', '1.2e-3', '6.62607015e-34',
  '1_234.5', '1_23.50_0_0e+1_2',
  'inf', 'Inf', '+Infinity', '-INFINITY', 'NaN', 'nan', '-NaN',
  '1.7976931348623157e308', '-1.7976931348623157e308',
  '1.7976931348623158e308',
  '2.2250738585072014e-308', '2.2250738585072012e-308',
  '2.2250738585072011e-308',
  '5e-324', '4e-324', '3e-324', '2e-324', '1e-400',
  '9007199254740992', '9007199254740993', '9007199254740995',
  '1.9999999999999999', '9007199254740991.5',
  // long inputs are appended below in the same order as the MoonBit probe
  '1e400', '1e999999999999999999999999999999999999',
  '1e-999999999999999999999999999999999999',
  '-1e-999999999999999999999999999999999999',
  '', ' ', ' 1', '1 ', '1x', '1.1.', '1e', '1e+', '1e-', '.e-1', '.',
  '+', '-', '++1', '1__2', '_1', '+_1', '-_1', '1_.5', '1._5',
  '1.5_e2', '1e_2', '1e+_2', '1e2_', '1_', 'abc', '0x1p2',
  'infinityx', 'nan1', '1,5', '2e308',
  '1.7976931348623159e308', '-1.7976931348623159e308',
];

export const LONG_PARSE_DOUBLE_STRINGS = [
  '1' + '0'.repeat(400) + 'e-400',
  '-1' + '0'.repeat(800) + 'e-800',
  '1.' + '0'.repeat(800),
  '0.' + '0'.repeat(2000) + '1',
];

export function parseDoubleInputs() {
  const list = [...CURATED_PARSE_DOUBLE_STRINGS];
  // Insert long strings before the final overflow/invalid block, matching the
  // MoonBit probe's explicit push order.
  const marker = list.indexOf('1e400');
  list.splice(marker, 0, ...LONG_PARSE_DOUBLE_STRINGS);
  return list;
}

export const CURATED_PARSE_FLOAT_STRINGS = [
  '0', '-0', '0.1', '-0.1', '1', '1e21', '1e-7',
  '3.4028235e38', '3.4028236e38', '3.5e38', '1e39', '-1e39',
  '1e-45', '7e-46', '8e-46', '1e-46', '1.17549435e-38',
  '2.2250738585072014e-308',
  '1.000000059604644775390625',
  '1.000000059604644775390626',
  'nan', 'inf', '-inf', '1e400', 'bad',
];

// Decimal literal texts, mirrored in order by probe/main.mbt.
export const DOUBLE_LITERAL_TEXTS = [
  '0.0', '-0.0', '0.1', '1.5', '1.0e21', '1.0e-7',
  '1.7976931348623157e308', '5.0e-324', '2.2250738585072014e-308',
  '9007199254740993.0', '9007199254740995.0', '0.30000000000000004',
  '123456789.123456789', '1.2345678901234567e-200', '4.9e-324',
];

export const FLOAT_LITERAL_TEXTS = [
  '0.0', '-0.0', '0.1', '1.5', '3.1415927', '1.0e-45',
  '1.1754944e-38', '3.4028235e38', '16777217.0',
  '9007199791611905.0', '9007200865353727.0',
  '16777217', '9007199791611905', '9007200865353727',
  '1.0e21', '1.0e-7', '0.30000000000000004',
];

export function encodeUtf16(text) {
  return `${text.length}:${Buffer.from(text, 'utf16le').swap16().toString('hex')}`;
}

export function scalarsOf(text) {
  const out = [];
  for (const ch of text) out.push(ch.codePointAt(0).toString(16));
  return out.length === 0 ? 'none' : out.join(',');
}

export function metaOf(text) {
  const cps = [...text].length;
  return `${text.length}:${cps}:${cps}`;
}

export function fnv1a32Utf16(text) {
  let h = 0x811c9dc5n;
  for (let i = 0; i < text.length; i++) {
    h = ((h ^ BigInt(text.charCodeAt(i))) * 0x01000193n) & 0xffffffffn;
  }
  return h.toString(16);
}

function bitsHex(bits) {
  return BigInt(bits).toString(16);
}

function tokenFromF64Bits(bits) {
  const info = decodeBits(bits, F64);
  if (info.kind === 'nan') return 'nan';
  if (info.kind === 'inf') return info.sign ? '-inf' : '+inf';
  return `bits:${bitsHex(bits)}`;
}

function tokenFromF32Bits(bits) {
  const info = decodeBits(bits, F32);
  if (info.kind === 'nan') return 'nan';
  if (info.kind === 'inf') return info.sign ? '-inf' : '+inf';
  return `bits:${bitsHex(bits)}`;
}

function parseDoubleToken(text) {
  const r = parseDecimalToBits(text, F64);
  if (r.kind === 'syntax' || r.kind === 'range') return 'err';
  if (r.kind === 'nan') return 'nan';
  if (r.kind === 'inf') return r.sign ? '-inf' : '+inf';
  return `bits:${bitsHex(r.bits)}`;
}

function parseFloatToken(text) {
  const r = parseDecimalToBits(text, F64);
  if (r.kind === 'syntax' || r.kind === 'range') return 'err';
  if (r.kind === 'nan') return 'nan';
  if (r.kind === 'inf') return r.sign ? '-inf' : '+inf';
  return tokenFromF32Bits(roundBytesToF32Bits(r.bits).bits);
}

function roundtripDoubleToken(text) {
  const r = parseDecimalToBits(text, F64);
  if (r.kind === 'syntax' || r.kind === 'range') return 'err';
  if (r.kind === 'nan') return 'nan';
  if (r.kind === 'inf') return r.sign ? '-inf' : '+inf';
  if (r.kind === 'zero') return `bits:${bitsHex(r.bits)}`;
  return tokenFromF64Bits(r.bits);
}

function roundtripFloatToken(text) {
  return parseFloatToken(text);
}

const UNICODE_CASES = [
  ['empty', ''],
  ['controls', 'A\u0000B\nC\r\nD\tE\\F"G'],
  [
    'boundaries',
    '\u007f|\u0080|\u07ff|\u0800|\ud7ff|\ue000|\ufffd|\ufffe|\uffff|\u{10000}|\u{1f642}|\u{10ffff}',
  ],
  ['combining', 'e\u0301'],
  ['precomposed', '\u00e9'],
  ['nonbmp', '\u{10000}\u{1f642}\u{10ffff}'],
  ['zwj', '👩\u200d👩\u200d👧\u200d👦'],
  ['from_array', '\u{10000}\u{1f642}\u{10ffff}'],
  ['concat', '\u{1f642}\u{10000}'],
  ['slice_emoji', '\u{1f642}'],
  ['slice_prefix', 'a\u{1f642}'],
  ['make_emoji', '\u{1f642}'.repeat(3)],
];

const LONG_STRINGS = {
  ascii: 'x'.repeat(100000),
  emoji: 'ab\u{1f642}'.repeat(20000),
  make_emoji: '\u{1f642}'.repeat(5),
  mixed: 'a'.repeat(70000) + '\u{1f642}' + 'b'.repeat(70000),
  concat_loop: Array.from({ length: 2048 }, (_, i) => `${i % 10}\u{1f642}`).join(''),
};

export function buildProbes(seed = DEFAULT_SEED) {
  const probes = [];
  const add = (id, category, expected, extra = {}) => {
    probes.push({ id, category, expected, ...extra });
  };
  const addEncoded = (id, text) => add(id, 'text', encodeUtf16(text));

  // Curated Double/Float -> string and string -> same float roundtrips.
  CURATED_DOUBLE_BITS.forEach((bits, i) => {
    const text = formatDoubleBits(bits);
    add(`d.ts.${i}`, 'format', text);
    add(`d.rt.${i}`, 'numeric', roundtripDoubleToken(text));
  });
  CURATED_FLOAT_BITS.forEach((bits, i) => {
    const text = formatFloatBits(bits);
    add(`f.ts.${i}`, 'format', text);
    add(`f.rt.${i}`, 'numeric', roundtripFloatToken(text));
  });

  // Seeded random vectors: same xorshift64 stream on both sides.
  const rng = makeRng(seed);
  for (let i = 0; i < 16; i++) {
    const bits = rng.next();
    const text = formatDoubleBits(bits);
    add(`d.rnd.${i}.ts`, 'format', text);
    add(`d.rnd.${i}.rt`, 'numeric', roundtripDoubleToken(text));
  }
  for (let i = 0; i < 16; i++) {
    const bits = rng.next() & 0xffffffffn;
    const text = formatFloatBits(bits);
    add(`f.rnd.${i}.ts`, 'format', text);
    add(`f.rnd.${i}.rt`, 'numeric', roundtripFloatToken(text));
  }
  for (let i = 0; i < 12; i++) {
    const text = randomDecimalString(rng);
    add(`parse.rnd.d.${i}`, 'parse', parseDoubleToken(text));
    add(`parse.rnd.f.${i}`, 'parse', parseFloatToken(text));
  }
  for (let i = 0; i < 8; i++) {
    const text = randomFloatString(rng);
    add(`parse.rndf.d.${i}`, 'parse', parseDoubleToken(text));
    add(`parse.rndf.f.${i}`, 'parse', parseFloatToken(text));
  }

  // Curated parse_double / parse-to-Float inputs.
  parseDoubleInputs().forEach((text, i) => {
    add(`parse.d.${i}`, 'parse', parseDoubleToken(text));
  });
  CURATED_PARSE_FLOAT_STRINGS.forEach((text, i) => {
    add(`parse.f.${i}`, 'parse', parseFloatToken(text));
  });

  // Numeric decimal literals.
  DOUBLE_LITERAL_TEXTS.forEach((text, i) => {
    const r = parseDecimalToBits(text, F64);
    if (r.kind !== 'finite' && r.kind !== 'zero') {
      throw new Error(`bad double literal fixture ${text}`);
    }
    add(`lit.d.${i}`, 'literal', `bits:${bitsHex(r.bits)}`);
  });
  FLOAT_LITERAL_TEXTS.forEach((text, i) => {
    const direct = parseDecimalToBits(text, F32);
    const wide = parseDecimalToBits(text, F64);
    if (direct.kind !== 'finite' && direct.kind !== 'zero') {
      throw new Error(`bad float literal fixture ${text}`);
    }
    if (wide.kind !== 'finite' && wide.kind !== 'zero') {
      throw new Error(`bad float literal wide fixture ${text}`);
    }
    const staged = roundBytesToF32Bits(wide.bits).bits;
    const directToken = `bits:${bitsHex(direct.bits)}`;
    const stagedToken = `bits:${bitsHex(staged)}`;
    add(`lit.f.${i}`, 'literal', directToken, {
      alternatives: directToken === stagedToken ? [directToken] : [directToken, stagedToken],
      staged: stagedToken,
    });
  });

  // Unicode, surrogate pairs, bounded code-point operations.
  for (const [name, text] of UNICODE_CASES) {
    addEncoded(`str.u.${name}.enc`, text);
    add(`str.u.${name}.meta`, 'text', metaOf(text));
    add(`str.u.${name}.cps`, 'text', scalarsOf(text));
  }

  // Nested interpolation and generic/custom Show.
  addEncoded('str.interp.multi', '0123');
  addEncoded('str.interp.nested_unicode', 'xy\u{1f642}\nzw');
  addEncoded('str.interp.empty', '[]');
  addEncoded('str.interp.nested.content', 'A<a>-N[B<b>:<c>]');
  add('str.interp.nested.evals', 'text', '3');
  add('str.interp.nested.shows', 'text', '3');

  addEncoded('str.show.generic.counted.content', 'G[<one>]');
  add('str.show.generic.counted.evals', 'text', '1');
  add('str.show.generic.counted.shows', 'text', '1');
  addEncoded('str.show.generic.wrapped.content', 'G[W(<in>)]/G[W(<in>)]');
  add('str.show.generic.wrapped.outer_shows', 'text', '2');
  add('str.show.generic.wrapped.inner_shows', 'text', '2');
  addEncoded('str.show.generic.nested.content', 'N(G[<q>])');
  add('str.show.generic.nested.evals', 'text', '1');
  add('str.show.generic.nested.shows', 'text', '1');
  addEncoded(
    'str.show.generic.primitives',
    'G[s]|G[42]|G[1.5]|G[1]|G[true]',
  );
  addEncoded('str.show.custom.tostring.content', '<t>');
  add('str.show.custom.tostring.shows', 'text', '1');

  // Long strings and repeated concatenation.
  const emitLong = (name, text, extraUnits) => {
    add(`str.long.${name}.len`, 'text', String(text.length));
    add(`str.long.${name}.chars`, 'text', String([...text].length));
    add(`str.long.${name}.hash`, 'text', fnv1a32Utf16(text));
    if (extraUnits) {
      const units = extraUnits.map(i => String(text.charCodeAt(i))).join(':');
      add(`str.long.${name}.units`, 'text', units);
    }
  };
  emitLong('ascii', LONG_STRINGS.ascii, [0, 50000, 99999]);
  emitLong('emoji', LONG_STRINGS.emoji, [0, 1, 2, 3]);
  emitLong('make_emoji', LONG_STRINGS.make_emoji);
  emitLong('mixed', LONG_STRINGS.mixed, [0, 70000, 70001, 140001]);
  const loop = LONG_STRINGS.concat_loop;
  emitLong('concat_loop', loop, [
    0, 1, 2, 3, loop.length - 3, loop.length - 2, loop.length - 1,
  ]);

  // Guard against accidental duplicate ids.
  const seen = new Set();
  for (const probe of probes) {
    if (seen.has(probe.id)) throw new Error(`duplicate probe id: ${probe.id}`);
    seen.add(probe.id);
  }
  return probes;
}

export {
  F32,
  F64,
  decodeBits,
  formatDoubleBits,
  formatFloatBits,
  makeRng,
  normalizeSeed,
  parseDecimalToBits,
  roundBytesToF32Bits,
};
