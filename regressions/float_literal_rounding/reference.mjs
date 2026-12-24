import { intervalReference, compareReferences } from './interval.mjs';

// Fixed UInt64 observations. All nonzero inputs are normal in both formats.
// The reference never converts the input to a JS Number.
function round(n, precision, bias) {
  if (n === 0n) return { value: 0n, bits: 0n };
  const width = BigInt(n.toString(2).length);
  const step = 1n << (width > precision ? width - precision : 0n);
  const q = n / step;
  const twice = 2n * (n % step);
  const up = twice > step || (twice === step && (q & 1n) === 1n);
  const value = (q + BigInt(up)) * step;
  // Rounding may carry into the next exponent.
  const exponent = BigInt(value.toString(2).length) - 1n;
  const fraction = ((value - (1n << exponent)) << (precision - 1n)) >> exponent;
  return { value, bits: ((exponent + bias) << (precision - 1n)) | fraction };
}

const f32 = n => round(n, 24n, 127n);
const f64 = n => round(n, 53n, 1023n);
const hex = bits => '0x' + bits.toString(16).toUpperCase().padStart(8, '0');

export function reference(n) {
  const wide = f64(n);
  return { single: f32(n).bits, wide: wide.bits, staged: f32(wide.value).bits };
}

const midpoint = k => (1n << 53n) + k * (1n << 29n);
export const originalInputs = [
  ...[0n, 1n, 2n, 3n].map(i => (1n << 24n) + i),
  ...[1n, 3n].flatMap(k => [-1n, 0n, 1n].map(i => midpoint(k) + i)),
];
export const inputs = [
  ...originalInputs,
  0n,
  1n,
  (1n << 24n) - 1n,
  (1n << 25n) - 1n,
  1n << 25n,
  (1n << 32n) - 1n,
  1n << 32n,
  (1n << 32n) + 1n,
  (1n << 53n) - 1n,
  1n << 53n,
  (1n << 53n) + 1n,
  (1n << 53n) + 2n,
  (1n << 53n) + 3n,
  (1n << 63n) - 1n,
  1n << 63n,
  (1n << 63n) + 1n,
  (1n << 64n) - 1n,
  ...[25n, 32n, 52n, 63n].flatMap(e =>
    [1n, 3n].flatMap(k =>
      [-1n, 0n, 1n].map(delta => (1n << e) + k * (1n << (e - 24n)) + delta))),
];

export function check(text, secondReference = intervalReference) {
  const lines = text.trimEnd().split(/\r?\n/);
  if (lines.length !== inputs.length) throw Error('incomplete or extra observations');
  return inputs.map((n, i) => {
    if (!/^\d+( \d+){4}$/.test(lines[i])) throw Error('malformed row ' + (i + 1));
    const [input, literal, converted, intermediate, narrowed] = lines[i].split(' ').map(BigInt);
    if (input !== n) throw Error('wrong input at row ' + (i + 1));
    const expected = reference(n);
    const independent = secondReference(n);
    const referenceDisagreements = compareReferences(expected, independent);
    const { single, wide, staged } = expected;
    const failures = [];
    let literalVerdict;
    if (referenceDisagreements.length) {
      failures.push('reference disagreement');
      literalVerdict = 'reference_disagreement';
    } else {
      if (converted !== single) failures.push('UInt64 to Float');
      if (intermediate !== wide) failures.push('UInt64 to Double');
      if (narrowed !== staged) failures.push('UInt64 via Double to Float');
      // Matching either model is an observation, not a language guarantee.
      if (literal !== single && literal !== staged) failures.push('literal outside both models');
      if (literal === single && literal === staged) literalVerdict = 'verified';
      else if (literal === single || literal === staged) literalVerdict = 'spec_unclear';
      else literalVerdict = 'value_mismatch';
    }
    return {
      input: String(n), literal: hex(literal), converted: hex(converted),
      intermediate: hex(intermediate), narrowed: hex(narrowed),
      single: hex(single), wide: hex(wide), staged: hex(staged), failures,
      referenceDisagreements, literalVerdict,
      ...(referenceDisagreements.length && {
        independent: {
          single: hex(independent.single),
          wide: hex(independent.wide),
          staged: hex(independent.staged),
        },
      }),
    };
  });
}
