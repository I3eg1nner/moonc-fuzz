// Exact independent IEEE-754 binary32/binary64 reference using BigInt arithmetic.
// This is also the offline fallback when Berkeley SoftFloat 3e cannot be
// fetched or compiled. All results are represented as unsigned integer bit
// patterns (BigInt); NaNs use a canonical quiet NaN bit pattern, and callers
// must compare NaNs by classification rather than by payload bits.

export const F32 = Object.freeze({
  name: 'f32',
  bits: 32,
  expBits: 8,
  fracBits: 23,
  bias: 127,
  emin: -126,
  emax: 127,
  maxExpField: 0xff,
});

export const F64 = Object.freeze({
  name: 'f64',
  bits: 64,
  expBits: 11,
  fracBits: 52,
  bias: 1023,
  emin: -1022,
  emax: 1023,
  maxExpField: 0x7ff,
});

const fmtMask = fmt => (1n << BigInt(fmt.bits)) - 1n;
const signMask = fmt => 1n << BigInt(fmt.bits - 1);
const fracMask = fmt => (1n << BigInt(fmt.fracBits)) - 1n;

export function maskBits(bits, fmt) {
  return BigInt(bits) & fmtMask(fmt);
}

export function zeroBits(sign, fmt) {
  return sign ? signMask(fmt) : 0n;
}

export function infBits(sign, fmt) {
  return (sign ? signMask(fmt) : 0n) |
    (BigInt(fmt.maxExpField) << BigInt(fmt.fracBits));
}

export function canonicalNaN(fmt) {
  return (BigInt(fmt.maxExpField) << BigInt(fmt.fracBits)) |
    (1n << BigInt(fmt.fracBits - 1));
}

export function isNaNBits(bits, fmt) {
  const b = maskBits(bits, fmt);
  const frac = b & fracMask(fmt);
  const exp = (b >> BigInt(fmt.fracBits)) &
    ((1n << BigInt(fmt.expBits)) - 1n);
  return exp === BigInt(fmt.maxExpField) && frac !== 0n;
}

export function isInfBits(bits, fmt) {
  const b = maskBits(bits, fmt);
  const frac = b & fracMask(fmt);
  const exp = (b >> BigInt(fmt.fracBits)) &
    ((1n << BigInt(fmt.expBits)) - 1n);
  return exp === BigInt(fmt.maxExpField) && frac === 0n;
}

export function isZeroBits(bits, fmt) {
  return (maskBits(bits, fmt) & ~signMask(fmt)) === 0n ||
    maskBits(bits, fmt) === 0n;
}

export function decode(bits, fmt) {
  const b = maskBits(bits, fmt);
  const sign = Number((b >> BigInt(fmt.bits - 1)) & 1n);
  const expField = Number(
    (b >> BigInt(fmt.fracBits)) &
      ((1n << BigInt(fmt.expBits)) - 1n),
  );
  const frac = b & fracMask(fmt);
  if (expField === fmt.maxExpField) {
    if (frac === 0n) return { kind: 'inf', sign };
    return { kind: 'nan', sign };
  }
  if (expField === 0) {
    if (frac === 0n) {
      return { kind: 'finite', sign, sig: 0n, exp: 0n, zero: true };
    }
    return {
      kind: 'finite',
      sign,
      sig: frac,
      exp: BigInt(1 - fmt.bias - fmt.fracBits),
      zero: false,
    };
  }
  return {
    kind: 'finite',
    sign,
    sig: (1n << BigInt(fmt.fracBits)) | frac,
    exp: BigInt(expField - fmt.bias - fmt.fracBits),
    zero: false,
  };
}

export function bitsFromNumber(value, fmt) {
  if (fmt.bits === 32) {
    const buffer = new ArrayBuffer(4);
    const view = new DataView(buffer);
    view.setFloat32(0, value, false);
    return BigInt(view.getUint32(0, false));
  }
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, value, false);
  return view.getBigUint64(0, false);
}

export function numberFromBits(bits, fmt) {
  if (fmt.bits === 32) {
    const buffer = new ArrayBuffer(4);
    const view = new DataView(buffer);
    view.setUint32(0, Number(maskBits(bits, fmt)), false);
    return view.getFloat32(0, false);
  }
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setBigUint64(0, maskBits(bits, fmt), false);
  return view.getFloat64(0, false);
}

function bitLengthBigInt(n) {
  return n === 0n ? 0 : n.toString(2).length;
}

function floorLog2Rational(numer, denom) {
  let e = BigInt(bitLengthBigInt(numer) - bitLengthBigInt(denom));
  if (e >= 0n) {
    if (numer < (denom << e)) e -= 1n;
  } else if ((numer << -e) < denom) {
    e -= 1n;
  }
  return e;
}

function roundDivScaled(numer, denom, pow2) {
  let sn = numer;
  let sd = denom;
  if (pow2 >= 0n) sn <<= pow2;
  else sd <<= -pow2;
  let q = sn / sd;
  const rem = sn % sd;
  const twice = rem * 2n;
  if (twice > sd || (twice === sd && (q & 1n) === 1n)) q += 1n;
  return q;
}

// Round (-1)^sign * (numer / denom) * 2^exp2 to the target format, RNE.
export function packRational(sign, numer, denom, exp2, fmt) {
  if (numer === 0n) return zeroBits(sign ? 1 : 0, fmt);
  if (numer < 0n) {
    numer = -numer;
    sign ^= 1;
  }
  if (denom < 0n) {
    denom = -denom;
    sign ^= 1;
  }
  const p = BigInt(fmt.fracBits + 1);
  let e = floorLog2Rational(numer, denom) + exp2;
  const signBit = sign ? signMask(fmt) : 0n;
  if (e > BigInt(fmt.emax)) return infBits(sign, fmt);

  if (e >= BigInt(fmt.emin)) {
    // Value = 1.xxx * 2^e. Round to p significant bits.
    const pow2 = exp2 - e + p - 1n;
    let q = roundDivScaled(numer, denom, pow2);
    if (q === (1n << p)) {
      q >>= 1n;
      e += 1n;
      if (e > BigInt(fmt.emax)) return infBits(sign, fmt);
    }
    const expField = Number(e) + fmt.bias;
    const frac = q - (1n << (p - 1n));
    return signBit |
      (BigInt(expField) << BigInt(fmt.fracBits)) |
      frac;
  }

  // Subnormal or underflow to zero: round to units of 2^(emin-fracBits).
  const unitExp = BigInt(fmt.emin - fmt.fracBits);
  const q = roundDivScaled(numer, denom, exp2 - unitExp);
  if (q === 0n) return zeroBits(sign, fmt);
  const fracBits = BigInt(fmt.fracBits);
  if (q >= (1n << fracBits)) {
    // Rounded up to the smallest normal (or, for any illegal larger value,
    // clamp to the smallest normal; q cannot exceed 2^fracBits here).
    return signBit | (1n << fracBits);
  }
  return signBit | q;
}

export function packDyadic(sign, sig, exp, fmt) {
  if (sig === 0n) return zeroBits(sign, fmt);
  return packRational(sign, sig, 1n, BigInt(exp), fmt);
}

function addDecoded(a, b, fmt) {
  if (a.kind === 'nan' || b.kind === 'nan') return canonicalNaN(fmt);
  if (a.kind === 'inf' && b.kind === 'inf') {
    if (a.sign === b.sign) return infBits(a.sign, fmt);
    return canonicalNaN(fmt);
  }
  if (a.kind === 'inf') return infBits(a.sign, fmt);
  if (b.kind === 'inf') return infBits(b.sign, fmt);
  if (a.zero && b.zero) {
    const sign = a.sign === b.sign ? a.sign : 0;
    return zeroBits(sign, fmt);
  }
  const minExp = a.zero ? b.exp : b.zero ? a.exp
    : a.exp < b.exp ? a.exp : b.exp;
  const aMag = a.zero ? 0n : a.sig << (a.exp - minExp);
  const bMag = b.zero ? 0n : b.sig << (b.exp - minExp);
  const sum = (a.sign ? -aMag : aMag) + (b.sign ? -bMag : bMag);
  if (sum === 0n) return zeroBits(0, fmt);
  const sign = sum < 0n ? 1 : 0;
  return packRational(sign, sum < 0n ? -sum : sum, 1n, minExp, fmt);
}

export function addBits(aBits, bBits, fmt) {
  return addDecoded(decode(aBits, fmt), decode(bBits, fmt), fmt);
}

export function subBits(aBits, bBits, fmt) {
  const a = decode(aBits, fmt);
  const b = decode(bBits, fmt);
  if (b.kind === 'nan' || a.kind === 'nan') return canonicalNaN(fmt);
  const negB = b.kind === 'inf'
    ? { ...b, sign: b.sign ^ 1 }
    : { ...b, sign: b.sign ^ 1 };
  return addDecoded(a, negB, fmt);
}

export function mulBits(aBits, bBits, fmt) {
  const a = decode(aBits, fmt);
  const b = decode(bBits, fmt);
  if (a.kind === 'nan' || b.kind === 'nan') return canonicalNaN(fmt);
  const sign = a.sign ^ b.sign;
  if ((a.kind === 'inf' && b.zero) || (a.zero && b.kind === 'inf')) {
    return canonicalNaN(fmt);
  }
  if (a.kind === 'inf' || b.kind === 'inf') return infBits(sign, fmt);
  if (a.zero || b.zero) return zeroBits(sign, fmt);
  return packRational(sign, a.sig * b.sig, 1n, a.exp + b.exp, fmt);
}

export function divBits(aBits, bBits, fmt) {
  const a = decode(aBits, fmt);
  const b = decode(bBits, fmt);
  if (a.kind === 'nan' || b.kind === 'nan') return canonicalNaN(fmt);
  if ((a.kind === 'inf' && b.kind === 'inf') || (a.zero && b.zero)) {
    return canonicalNaN(fmt);
  }
  const sign = a.sign ^ b.sign;
  if (a.kind === 'inf') return infBits(sign, fmt);
  if (b.kind === 'inf' || a.zero) return zeroBits(sign, fmt);
  if (b.zero) return infBits(sign, fmt);
  return packRational(sign, a.sig, b.sig, a.exp - b.exp, fmt);
}

function isqrt(n) {
  if (n < 2n) return n;
  let x = 1n << BigInt((bitLengthBigInt(n) + 1) >> 1);
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) break;
    x = y;
  }
  while ((x + 1n) * (x + 1n) <= n) x += 1n;
  while (x * x > n) x -= 1n;
  return x;
}

export function sqrtBits(aBits, fmt) {
  const a = decode(aBits, fmt);
  if (a.kind === 'nan') return canonicalNaN(fmt);
  if (a.kind === 'inf') {
    return a.sign ? canonicalNaN(fmt) : infBits(0, fmt);
  }
  if (a.zero) return zeroBits(a.sign, fmt);
  if (a.sign) return canonicalNaN(fmt);
  const p = BigInt(fmt.fracBits + 1);
  const e = BigInt(bitLengthBigInt(a.sig) - 1) + a.exp;
  const eS = (e >= 0n ? e : e - 1n) / 2n;
  const expArg = a.exp - 2n * (eS - (p - 1n));
  if (expArg < 0n) {
    throw new Error('internal sqrt scaling underflow');
  }
  const r = a.sig << expArg;
  const s = isqrt(r);
  const rem = r - s * s;
  let q = rem > s ? s + 1n : s;
  let outExp = eS;
  if (q === (1n << p)) {
    q >>= 1n;
    outExp += 1n;
  }
  return packRational(0, q, 1n, outExp - (p - 1n), fmt);
}

// Truncated-quotient remainder, matching MoonBit's `Mod` / `%` and C fmod.
export function fmodBits(aBits, bBits, fmt) {
  const a = decode(aBits, fmt);
  const b = decode(bBits, fmt);
  if (a.kind === 'nan' || b.kind === 'nan') return canonicalNaN(fmt);
  if (a.kind === 'inf' || (b.kind === 'finite' && b.zero)) {
    return canonicalNaN(fmt);
  }
  if (b.kind === 'inf') return maskBits(aBits, fmt);
  if (a.zero) return zeroBits(a.sign, fmt);
  const minExp = a.exp < b.exp ? a.exp : b.exp;
  const x = a.sig << (a.exp - minExp);
  const y = b.sig << (b.exp - minExp);
  const q = x / y;
  const r = x - q * y;
  if (r === 0n) return zeroBits(a.sign, fmt);
  return packRational(a.sign, r, 1n, minExp, fmt);
}

// IEEE-754 remainder (round-to-nearest-even quotient), matching C remainder()
// and SoftFloat f32_rem/f64_rem. This differs from MoonBit `%` on purpose.
export function ieeeRemainderBits(aBits, bBits, fmt) {
  const a = decode(aBits, fmt);
  const b = decode(bBits, fmt);
  if (a.kind === 'nan' || b.kind === 'nan') return canonicalNaN(fmt);
  if (a.kind === 'inf' || (b.kind === 'finite' && b.zero)) {
    return canonicalNaN(fmt);
  }
  if (b.kind === 'inf') return maskBits(aBits, fmt);
  if (a.zero) return zeroBits(a.sign, fmt);
  const minExp = a.exp < b.exp ? a.exp : b.exp;
  const x = a.sig << (a.exp - minExp);
  const y = b.sig << (b.exp - minExp);
  const q0 = x / y;
  const rem = x % y;
  const twice = rem * 2n;
  const up = twice > y || (twice === y && (q0 & 1n) === 1n);
  const q = up ? q0 + 1n : q0;
  const diff = x - q * y;
  if (diff === 0n) return zeroBits(a.sign, fmt);
  const sign = diff < 0n ? (a.sign ^ 1) : a.sign;
  const mag = diff < 0n ? -diff : diff;
  return packRational(sign, mag, 1n, minExp, fmt);
}

export function fmaBits(aBits, bBits, cBits, fmt) {
  const a = decode(aBits, fmt);
  const b = decode(bBits, fmt);
  const c = decode(cBits, fmt);
  if (a.kind === 'nan' || b.kind === 'nan' || c.kind === 'nan') {
    return canonicalNaN(fmt);
  }
  if ((a.kind === 'inf' && b.zero) || (a.zero && b.kind === 'inf')) {
    return canonicalNaN(fmt);
  }
  const signP = a.sign ^ b.sign;
  if (a.kind === 'inf' || b.kind === 'inf') {
    if (c.kind === 'inf' && c.sign !== signP) return canonicalNaN(fmt);
    return infBits(signP, fmt);
  }
  if (c.kind === 'inf') return infBits(c.sign, fmt);

  // Product is exact in (pSig, pExp).
  const prodZero = a.zero || b.zero;
  if (prodZero) {
    if (c.zero) {
      const sign = c.sign === signP ? signP : 0;
      return zeroBits(sign, fmt);
    }
    return maskBits(cBits, fmt);
  }
  const pSig = a.sig * b.sig;
  const pExp = a.exp + b.exp;
  if (c.zero) return packRational(signP, pSig, 1n, pExp, fmt);
  const minExp = pExp < c.exp ? pExp : c.exp;
  const pMag = pSig << (pExp - minExp);
  const cMag = c.sig << (c.exp - minExp);
  const sum = (signP ? -pMag : pMag) + (c.sign ? -cMag : cMag);
  if (sum === 0n) return zeroBits(0, fmt);
  return packRational(sum < 0n ? 1 : 0, sum < 0n ? -sum : sum, 1n, minExp, fmt);
}

export function convertFloatBits(bits, fromFmt, toFmt) {
  const a = decode(bits, fromFmt);
  if (a.kind === 'nan') return canonicalNaN(toFmt);
  if (a.kind === 'inf') return infBits(a.sign, toFmt);
  if (a.zero) return zeroBits(a.sign, toFmt);
  return packRational(a.sign, a.sig, 1n, a.exp, toFmt);
}

export function f32ToF64(bits) {
  return convertFloatBits(bits, F32, F64);
}

export function f64ToF32(bits) {
  return convertFloatBits(bits, F64, F32);
}

export function intToFloatBits(value, fmt) {
  let v = BigInt(value);
  if (v === 0n) return zeroBits(0, fmt);
  const sign = v < 0n ? 1 : 0;
  if (sign) v = -v;
  return packRational(sign, v, 1n, 0n, fmt);
}

export function floatToIntBits(bits, fmt, targetBits, signed) {
  const a = decode(bits, fmt);
  if (a.kind === 'nan') return 0n;
  const min = signed ? -(1n << BigInt(targetBits - 1)) : 0n;
  const max = signed
    ? (1n << BigInt(targetBits - 1)) - 1n
    : (1n << BigInt(targetBits)) - 1n;
  if (a.kind === 'inf') {
    if (signed) return a.sign ? min : max;
    return a.sign ? 0n : max;
  }
  if (a.zero) return 0n;
  let mag;
  if (a.exp >= 0n) mag = a.sig << a.exp;
  else {
    const shift = -a.exp;
    mag = shift >= BigInt(bitLengthBigInt(a.sig)) ? 0n : a.sig >> shift;
  }
  if (!signed) {
    if (a.sign) return 0n;
    return mag > max ? max : mag;
  }
  const val = a.sign ? -mag : mag;
  if (val > max) return max;
  if (val < min) return min;
  return val;
}

function packIntegerResult(sign, mag, fmt, negativeZero) {
  if (mag === 0n) return zeroBits(negativeZero ? 1 : 0, fmt);
  return packRational(sign, mag, 1n, 0n, fmt);
}

function splitFraction(a) {
  // Assumes finite non-zero and exp < 0.
  const shift = -a.exp;
  const intPart = a.sig >> shift;
  const rem = a.sig - (intPart << shift);
  return { intPart, rem, hasFraction: rem !== 0n };
}

export function truncBits(bits, fmt) {
  const a = decode(bits, fmt);
  if (a.kind === 'nan') return canonicalNaN(fmt);
  if (a.kind === 'inf') return infBits(a.sign, fmt);
  if (a.zero || a.exp >= 0n) return maskBits(bits, fmt);
  const { intPart } = splitFraction(a);
  return packIntegerResult(a.sign, intPart, fmt, a.sign === 1);
}

export function floorBits(bits, fmt) {
  const a = decode(bits, fmt);
  if (a.kind === 'nan') return canonicalNaN(fmt);
  if (a.kind === 'inf') return infBits(a.sign, fmt);
  if (a.zero || a.exp >= 0n) return maskBits(bits, fmt);
  const { intPart, hasFraction } = splitFraction(a);
  if (a.sign) {
    return packIntegerResult(1, intPart + (hasFraction ? 1n : 0n), fmt, true);
  }
  return packIntegerResult(0, intPart, fmt, false);
}

export function ceilBits(bits, fmt) {
  const a = decode(bits, fmt);
  if (a.kind === 'nan') return canonicalNaN(fmt);
  if (a.kind === 'inf') return infBits(a.sign, fmt);
  if (a.zero || a.exp >= 0n) return maskBits(bits, fmt);
  const { intPart, hasFraction } = splitFraction(a);
  if (a.sign) return packIntegerResult(1, intPart, fmt, true);
  return packIntegerResult(0, intPart + (hasFraction ? 1n : 0n), fmt, false);
}

// MoonBit's round(): nearest integer, ties toward positive infinity.
// Values in [-0.5, 0) yield -0.0; [0, 0.5) yield +0.0.
export function roundBits(bits, fmt) {
  const a = decode(bits, fmt);
  if (a.kind === 'nan') return canonicalNaN(fmt);
  if (a.kind === 'inf') return infBits(a.sign, fmt);
  if (a.zero || a.exp >= 0n) return maskBits(bits, fmt);
  const shift = -a.exp;
  const half = 1n << (shift - 1n);
  const floorVal = a.sign
    ? (-a.sig + half) >> shift
    : (a.sig + half) >> shift;
  if (floorVal === 0n) return zeroBits(a.sign, fmt);
  const sign = floorVal < 0n ? 1 : 0;
  const mag = floorVal < 0n ? -floorVal : floorVal;
  return packRational(sign, mag, 1n, 0n, fmt);
}

export const BUILTIN = Object.freeze({
  provider: 'builtin-exact-bigint',
  version: '1',
});
