// Independent exact-integer reference for UInt64 binary32/binary64 rounding.
// No host floating-point conversions are used for the mathematical data.

const UINT64_MAX = (1n << 64n) - 1n;
const FIELDS = ['single', 'wide', 'staged'];

function decodeScaled(bits, fracBits, bias) {
  const exponent = (bits >> fracBits) - bias;
  const significand = (1n << fracBits) | (bits & ((1n << fracBits) - 1n));
  // Exact value multiplied by 2^fracBits.
  return significand << exponent;
}

// Round a nonnegative integer to the nearest positive normal IEEE encoding in
// [1.0, 2^64], using ties-to-even. Zero is represented specially as +0.
function roundInteger(n, precision, bias) {
  if (n === 0n) return 0n;

  const fracBits = precision - 1n;
  const biasBig = BigInt(bias);
  const first = biasBig << fracBits;             // encoding of 1.0
  const last = (biasBig + 64n) << fracBits;      // encoding of 2^64
  const target = n << fracBits;

  // Find the first positive IEEE encoding whose exact value is >= n.
  let left = first;
  let right = last;
  while (left < right) {
    const mid = (left + right) >> 1n;
    if (decodeScaled(mid, fracBits, biasBig) < target) {
      left = mid + 1n;
    } else {
      right = mid;
    }
  }

  const upper = left;
  const upperScaled = decodeScaled(upper, fracBits, biasBig);
  if (upperScaled === target) return upper;

  const lower = upper - 1n;
  const lowerScaled = decodeScaled(lower, fracBits, biasBig);
  const lowerDistance = target - lowerScaled;
  const upperDistance = upperScaled - target;

  if (lowerDistance < upperDistance) return lower;
  if (upperDistance < lowerDistance) return upper;
  // Equal midpoint distances: select the encoding with an even significand.
  return (lower & 1n) === 0n ? lower : upper;
}

function decodeInteger(bits, precision, bias) {
  if (bits === 0n) return 0n;
  const fracBits = precision - 1n;
  const exponent = (bits >> fracBits) - BigInt(bias);
  const significand = (1n << fracBits) | (bits & ((1n << fracBits) - 1n));
  if (exponent >= fracBits) return significand << (exponent - fracBits);
  // Rounded UInt64 values in binary64 are always integral.
  return significand >> (fracBits - exponent);
}

export function intervalReference(n) {
  if (typeof n !== 'bigint') throw new TypeError('input must be a BigInt');
  if (n < 0n || n > UINT64_MAX) throw new RangeError('input outside UInt64 range');

  const single = roundInteger(n, 24n, 127n);
  const wide = roundInteger(n, 53n, 1023n);
  const wideValue = decodeInteger(wide, 53n, 1023n);
  const staged = roundInteger(wideValue, 24n, 127n);
  return { single, wide, staged };
}

export function compareReferences(a, b) {
  return FIELDS.filter(field => a[field] !== b[field]);
}
