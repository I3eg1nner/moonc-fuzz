// Independent exact arithmetic reference for IEEE-754 binary32/binary64
// decimal conversion and shortest decimal formatting.
// Uses BigInt rational arithmetic only; does not rely on host float formatting
// for binary32, and is cross-checked against host ECMAScript formatting for
// binary64 in the self-tests.

const MASK64 = (1n << 64n) - 1n;

export function decodeBits(bits, { fracBits, expBits, bias }) {
  const b = BigInt(bits) & ((1n << BigInt(fracBits + expBits + 1)) - 1n);
  const sign = b >> BigInt(fracBits + expBits);
  const expField = (b >> BigInt(fracBits)) & ((1n << BigInt(expBits)) - 1n);
  const frac = b & ((1n << BigInt(fracBits)) - 1n);
  const expMask = (1n << BigInt(expBits)) - 1n;
  if (expField === expMask) {
    if (frac !== 0n) return { kind: 'nan', sign };
    return { kind: 'inf', sign };
  }
  if (expField === 0n) {
    if (frac === 0n) return { kind: 'zero', sign };
    return { kind: 'finite', sign, m: frac, e2: 1 - bias - fracBits };
  }
  return {
    kind: 'finite',
    sign,
    m: (1n << BigInt(fracBits)) | frac,
    e2: Number(expField) - bias - fracBits,
    normal: true,
    expField: Number(expField),
    frac,
  };
}

export const F32 = { fracBits: 23, expBits: 8, bias: 127, maxDigits: 9 };
export const F64 = { fracBits: 52, expBits: 11, bias: 1023, maxDigits: 17 };

function bitLen(n) {
  return n === 0n ? 0 : n.toString(2).length;
}

function comparePow2(num, den, e) {
  // Compare num/den with 2^e.
  if (e >= 0) {
    const rhs = den << BigInt(e);
    return num < rhs ? -1 : num > rhs ? 1 : 0;
  }
  const lhs = num << BigInt(-e);
  return lhs < den ? -1 : lhs > den ? 1 : 0;
}

function roundRatioToInt(num, den) {
  // Nearest integer, exact ties to even. Inputs positive.
  const q = num / den;
  const r = num - q * den;
  const twice = r << 1n;
  if (twice > den) return q + 1n;
  if (twice < den) return q;
  return (q & 1n) === 0n ? q : q + 1n;
}

export function roundRationalToBits(sign, num, den, fmt) {
  // Round positive rational num/den to fmt; returns {bits, overflow}.
  const { fracBits, expBits, bias } = fmt;
  const signBit = sign ? (1n << BigInt(fracBits + expBits)) : 0n;
  if (num === 0n) return { bits: signBit, overflow: false };
  if (num < 0n || den <= 0n) throw new Error('invalid rational');
  // e = floor(log2(num/den))
  let e = bitLen(num) - bitLen(den);
  while (comparePow2(num, den, e) < 0) e -= 1;
  while (comparePow2(num, den, e + 1) >= 0) e += 1;
  const minExp = 1 - bias;
  const maxExp = bias;

  if (e < minExp) {
    // Round to subnormal quantum 2^(minExp - fracBits).
    const qExp = minExp - fracBits;
    let scaledNum = num;
    let scaledDen = den;
    if (qExp >= 0) scaledDen <<= BigInt(qExp);
    else scaledNum <<= BigInt(-qExp);
    let m = roundRatioToInt(scaledNum, scaledDen);
    if (m === 0n) return { bits: signBit, overflow: false };
    if (m >= (1n << BigInt(fracBits))) {
      // Rounded up to the smallest normal (or, in principle, beyond).
      if (m === (1n << BigInt(fracBits))) {
        return {
          bits: signBit | (1n << BigInt(fracBits)),
          overflow: false,
        };
      }
    }
    return { bits: signBit | m, overflow: false };
  }

  // Normal rounding: quantum is 2^(e - fracBits).
  const qExp = e - fracBits;
  let scaledNum = num;
  let scaledDen = den;
  if (qExp >= 0) scaledDen <<= BigInt(qExp);
  else scaledNum <<= BigInt(-qExp);
  let m = roundRatioToInt(scaledNum, scaledDen);
  if (m === (1n << BigInt(fracBits + 1))) {
    m >>= 1n;
    e += 1;
  }
  if (e > maxExp) {
    const inf = signBit | (((1n << BigInt(expBits)) - 1n) << BigInt(fracBits));
    return { bits: inf, overflow: true };
  }
  const expField = BigInt(e + bias);
  const frac = m - (1n << BigInt(fracBits));
  return {
    bits: signBit | (expField << BigInt(fracBits)) | frac,
    overflow: false,
  };
}

export function roundBytesToF32Bits(bits64) {
  // Convert exact binary64 value to nearest binary32 (ties-to-even).
  const d = decodeBits(bits64, F64);
  if (d.kind === 'nan') {
    return { bits: 0x7fc00000n, overflow: false, special: 'nan' };
  }
  if (d.kind === 'inf') {
    return {
      bits: d.sign ? 0xff800000n : 0x7f800000n,
      overflow: false,
      special: 'inf',
    };
  }
  if (d.kind === 'zero') {
    return { bits: d.sign ? 0x80000000n : 0n, overflow: false, special: 'zero' };
  }
  const sign = d.sign !== 0n;
  let num = d.m;
  let den = 1n;
  if (d.e2 >= 0) num <<= BigInt(d.e2);
  else den <<= BigInt(-d.e2);
  return roundRationalToBits(sign, num, den, F32);
}

export function decimalToRational(text) {
  // Contract grammar: optional sign, decimal digits with optional point,
  // optional e/E exponent, underscores only between digits; and
  // inf/infinity/nan case-insensitive with optional sign.
  if (typeof text !== 'string' || text.length === 0) return { kind: 'syntax' };
  const special = /^([+-]?)(nan|inf(?:inity)?)$/i.exec(text);
  if (special) {
    const neg = special[1] === '-';
    const name = special[2].toLowerCase();
    if (name === 'nan') return { kind: 'nan' };
    return { kind: 'inf', sign: neg ? 1n : 0n };
  }
  // Validate underscores: each underscore must be immediately between two
  // decimal digits.
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '_') continue;
    const prev = text[i - 1];
    const next = text[i + 1];
    if (!(prev >= '0' && prev <= '9') || !(next >= '0' && next <= '9')) {
      return { kind: 'syntax' };
    }
  }
  const noUnder = text.replaceAll('_', '');
  const m = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?)(\d+))?$/.exec(
    noUnder,
  );
  if (!m) return { kind: 'syntax' };
  const sign = m[1] === '-' ? 1n : 0n;
  const intPart = m[2] ?? '';
  const fracPart = m[3] ?? m[4] ?? '';
  const expPart = m[5] ?? '';
  const expDigits = m[6] ?? '0';
  const allDigits = intPart + fracPart;
  if (!/^\d+$/.test(allDigits)) return { kind: 'syntax' };
  const trimmed = allDigits.replace(/^0+/, '');
  if (trimmed.length === 0) {
    return { kind: 'zero', sign };
  }
  // Exponents beyond this are clamped by magnitude checks below.
  let expText = expDigits.replace(/^0+/, '') || '0';
  let expMagnitude;
  if (expText.length > 6) {
    expMagnitude = expPart === '-' ? -1000000 : 1000000;
  } else {
    expMagnitude = Number(expText);
    if (expPart === '-') expMagnitude = -expMagnitude;
  }
  const exp = expMagnitude - fracPart.length;
  const significantDigits = trimmed;
  const order = significantDigits.length - 1 + exp;
  if (order > 309) return { kind: 'range' };
  if (order < -400) return { kind: 'zero', sign };
  const N = BigInt(significantDigits);
  let num = N;
  let den = 1n;
  if (exp >= 0) num *= 10n ** BigInt(exp);
  else den = 10n ** BigInt(-exp);
  return { kind: 'finite', sign, num, den };
}

export function parseDecimalToBits(text, fmt = F64) {
  const r = decimalToRational(text);
  if (r.kind === 'syntax') return { kind: 'syntax' };
  if (r.kind === 'range') return { kind: 'range' };
  if (r.kind === 'nan') {
    return { kind: 'nan', bits: fmt === F32 ? 0x7fc00000n : 0x7ff8000000000000n };
  }
  if (r.kind === 'inf') {
    const bits = fmt === F32
      ? (r.sign ? 0xff800000n : 0x7f800000n)
      : (r.sign ? 0xfff0000000000000n : 0x7ff0000000000000n);
    return { kind: 'inf', sign: r.sign, bits };
  }
  if (r.kind === 'zero') {
    const bits = r.sign
      ? (fmt === F32 ? 0x80000000n : 0x8000000000000000n)
      : 0n;
    return { kind: 'zero', sign: r.sign, bits };
  }
  const rounded = roundRationalToBits(r.sign !== 0n, r.num, r.den, fmt);
  if (rounded.overflow) return { kind: 'range' };
  return { kind: 'finite', bits: rounded.bits };
}

const POW10_CACHE = new Map();
function pow10(k) {
  let v = POW10_CACHE.get(k);
  if (v === undefined) {
    v = 10n ** BigInt(k);
    POW10_CACHE.set(k, v);
  }
  return v;
}

function compareBinaryToPow10(m, e2, k) {
  // compare m * 2^e2 with 10^k
  if (k >= 0) {
    const p = pow10(k);
    if (e2 >= 0) {
      const left = m << BigInt(e2);
      return left < p ? -1 : left > p ? 1 : 0;
    }
    const right = p << BigInt(-e2);
    return m < right ? -1 : m > right ? 1 : 0;
  }
  // 10^k = 1 / 10^(-k)
  const p = pow10(-k);
  if (e2 >= 0) return 1; // m*2^e2 >= 1, p >= 1; > unless both 1 (m=1,e2=0,p=1,k=0 not here)
  const left = m * p;
  const right = 1n << BigInt(-e2);
  return left < right ? -1 : left > right ? 1 : 0;
}

function decimalExponent(m, e2) {
  let E = Math.floor((bitLen(m) - 1 + e2) * Math.LOG10E * Math.LN2);
  while (compareBinaryToPow10(m, e2, E) < 0) E -= 1;
  while (compareBinaryToPow10(m, e2, E + 1) >= 0) E += 1;
  return E;
}

function floorDiv(a, b) {
  return a / b;
}
function ceilDiv(a, b) {
  return (a + b - 1n) / b;
}

function formatDecimalDigits(sign, d, e10) {
  let digits = d.toString();
  // Defensive normalization (should already be minimal).
  while (digits.length > 1 && digits.endsWith('0')) {
    digits = digits.slice(0, -1);
    e10 += 1;
  }
  const len = digits.length;
  const exp = e10 + len - 1;
  let out = sign ? '-' : '';
  if (exp >= -6 && exp < 21) {
    if (exp < 0) {
      out += '0.' + '0'.repeat(-exp - 1) + digits;
    } else if (exp + 1 >= len) {
      out += digits + '0'.repeat(exp + 1 - len);
    } else {
      out += digits.slice(0, exp + 1) + '.' + digits.slice(exp + 1);
    }
  } else {
    out += digits[0];
    if (len > 1) out += '.' + digits.slice(1);
    out += exp < 0 ? `e-${-exp}` : `e+${exp}`;
  }
  return out;
}

export function shortestDecimalString(bits, fmt) {
  const info = decodeBits(bits, fmt);
  if (info.kind === 'nan') return 'NaN';
  if (info.kind === 'inf') return info.sign ? '-Infinity' : 'Infinity';
  if (info.kind === 'zero') return '0';
  const sign = info.sign !== 0n;
  const m = info.m;
  const e2 = info.e2;
  const { fracBits, expBits } = fmt;
  const maxExpField = (1 << expBits) - 1;
  const expField = Number((BigInt(bits) >> BigInt(fracBits)) & BigInt(maxExpField));
  const frac = BigInt(bits) & ((1n << BigInt(fracBits)) - 1n);
  const isPowerOfTwoBoundary = info.normal && frac === 0n && expField > 1;
  // Interval scaled by 2^(e2 - 2), where Vscaled = m * 4.
  const vScaled = m << 2n;
  const lowerDelta = isPowerOfTwoBoundary ? 1n : 2n;
  const upperDelta = 2n;
  const lowerScaled = vScaled - lowerDelta;
  const upperScaled = vScaled + upperDelta;
  const inclusive = (m & 1n) === 0n;
  let lNum = lowerScaled;
  let uNum = upperScaled;
  let den = 1n;
  const baseExp = e2 - 2;
  if (baseExp >= 0) {
    lNum <<= BigInt(baseExp);
    uNum <<= BigInt(baseExp);
  } else {
    den = 1n << BigInt(-baseExp);
  }
  const E = decimalExponent(m, e2);
  const maxDigits = fmt.maxDigits;
  let result = null;
  for (let len = 1; len <= maxDigits && result === null; len++) {
    const e0 = E - (len - 1);
    const minD = 10n ** BigInt(len - 1);
    const maxD = 10n ** BigInt(len) - 1n;
    let bestCandidate = null;
    for (let e = e0 - 2; e <= e0 + 2; e++) {
      const p = e >= 0 ? pow10(e) : 1n;
      const pNeg = e < 0 ? pow10(-e) : 1n;
      // inequality: d * scaleL vs boundR
      const scaleL = e >= 0 ? den * p : den;
      const lR = e >= 0 ? lNum : lNum * pNeg;
      const uR = e >= 0 ? uNum : uNum * pNeg;
      let low = ceilDiv(lR, scaleL);
      if (!inclusive && low * scaleL === lR) low += 1n;
      let high = floorDiv(uR, scaleL);
      if (!inclusive && high * scaleL === uR) high -= 1n;
      if (low < minD) low = minD;
      if (high > maxD) high = maxD;
      if (low > high) continue;

      // Target V / 10^e as a rational.
      let tNum = m;
      let tDen = 1n;
      if (e2 >= 0) tNum <<= BigInt(e2);
      else tDen <<= BigInt(-e2);
      if (e >= 0) tDen *= p;
      else tNum *= pNeg;
      let d;
      const q = tNum / tDen;
      const r = tNum - q * tDen;
      const twice = r << 1n;
      if (twice > tDen) d = q + 1n;
      else if (twice < tDen) d = q;
      else d = (q & 1n) === 0n ? q : q + 1n;
      if (d < low) d = low;
      if (d > high) d = high;

      // Exact distance |d * 10^e - V| as a rational for comparing
      // candidates that may have different decimal orders.
      let dNum = d;
      let dDen = 1n;
      if (e >= 0) dNum *= p;
      else dDen *= pNeg;
      let vNum = m;
      let vDen = 1n;
      if (e2 >= 0) vNum <<= BigInt(e2);
      else vDen <<= BigInt(-e2);
      const left = dNum * vDen;
      const right = vNum * dDen;
      const distNum = left >= right ? left - right : right - left;
      const distDen = dDen * vDen;
      if (bestCandidate === null) {
        bestCandidate = { d, e, distNum, distDen };
      } else {
        const cmp = distNum * bestCandidate.distDen -
          bestCandidate.distNum * distDen;
        if (cmp < 0n || (cmp === 0n && (d & 1n) === 0n && (bestCandidate.d & 1n) === 1n)) {
          bestCandidate = { d, e, distNum, distDen };
        }
      }
    }
    if (bestCandidate !== null) result = bestCandidate;
  }
  if (result === null) throw new Error('failed to find shortest decimal');
  return formatDecimalDigits(sign, result.d, result.e);
}

export function formatDoubleBits(bits) {
  return shortestDecimalString(BigInt(bits), F64);
}
export function formatFloatBits(bits) {
  return shortestDecimalString(BigInt(bits), F32);
}

// Deterministic xorshift64 used identically by the MoonBit probe and this
// reference so --seed selects the same vectors on both sides.
export function normalizeSeed(seed) {
  if (typeof seed === 'bigint') {
    let s = seed & MASK64;
    if (s === 0n) s = 0x9e3779b97f4a7c15n;
    return s;
  }
  if (typeof seed !== 'number' || !Number.isFinite(seed) || !Number.isInteger(seed)) {
    throw new TypeError('seed must be an integer number');
  }
  let s = BigInt(seed) & MASK64;
  if (s === 0n) s = 0x9e3779b97f4a7c15n;
  return s;
}

export function makeRng(seed) {
  let state = normalizeSeed(seed);
  return {
    next() {
      let x = state;
      x ^= (x << 13n) & MASK64;
      x ^= x >> 7n;
      x ^= (x << 17n) & MASK64;
      x &= MASK64;
      state = x;
      return x;
    },
  };
}

// Decimal string generator mirrored in the MoonBit probe.
function randomDecimalShape(rng, maxDigits, minExp, expSpan) {
  const sign = (rng.next() & 1n) === 1n ? '-' : '';
  const digitCount = Number((rng.next() % BigInt(maxDigits)) + 1n);
  let digits = String(Number((rng.next() % 9n) + 1n)); // first digit 1..9
  for (let i = 1; i < digitCount; i++) {
    digits += String(Number(rng.next() % 10n));
  }
  const dotPos = Number(rng.next() % BigInt(digitCount + 1));
  const mantissa = dotPos === 0
    ? '0.' + digits
    : dotPos === digitCount
      ? digits
      : digits.slice(0, dotPos) + '.' + digits.slice(dotPos);
  const exp = Number(rng.next() % BigInt(expSpan)) + minExp;
  return `${sign}${mantissa}e${exp >= 0 ? '+' : ''}${exp}`;
}

export function randomDecimalString(rng) {
  return randomDecimalShape(rng, 18, -360, 721);
}

export function randomFloatString(rng) {
  return randomDecimalShape(rng, 9, -50, 101);
}

export const __test__ = { decodeBits, roundRationalToBits, decimalToRational };
