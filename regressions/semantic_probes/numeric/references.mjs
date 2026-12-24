// Independently compute expected results for every generated case.
// Primary exact reference: Berkeley SoftFloat 3e, cross-checked against the
// exact BigInt model; complex math: system MPFR (or a declared fallback).

import {
  F32,
  F64,
  addBits,
  subBits,
  mulBits,
  divBits,
  sqrtBits,
  fmodBits,
  ieeeRemainderBits,
  fmaBits,
  f32ToF64,
  f64ToF32,
  intToFloatBits,
  floatToIntBits,
  truncBits,
  floorBits,
  ceilBits,
  roundBits,
  isNaNBits,
  maskBits,
} from './builtin_ref.mjs';
import { evaluateSoftFloat } from './softfloat.mjs';
import {
  compileMpfrReference,
  evaluateMpfr,
  createNodeMathFallback,
  evaluateNodeMathFallback,
} from './mpfr.mjs';

export const MATH_ULP_TOLERANCE = Object.freeze({ f32: 8, f64: 4 });

const fmtOf = name => (name === 'f32' ? F32 : F64);

function bitsHex(bits, fmt) {
  return maskBits(bits, fmt).toString(16);
}

function absBits(bits, fmt) {
  const b = maskBits(bits, fmt);
  const sign = 1n << BigInt(fmt.bits - 1);
  return b & ~sign;
}

function negBits(bits, fmt) {
  const b = maskBits(bits, fmt);
  const sign = 1n << BigInt(fmt.bits - 1);
  return b ^ sign;
}

function expectedResult(bits, fmt, extras = {}) {
  if (isNaNBits(bits, fmt)) {
    return {
      expectedKind: 'nan',
      expectedBits: maskBits(bits, fmt),
      ...extras,
    };
  }
  return {
    expectedKind: 'bits',
    expectedBits: maskBits(bits, fmt),
    ...extras,
  };
}

function equalReferenceResult(a, b, fmt) {
  const aNaN = isNaNBits(a, fmt);
  const bNaN = isNaNBits(b, fmt);
  if (aNaN || bNaN) return aNaN && bNaN;
  return maskBits(a, fmt) === maskBits(b, fmt);
}

export function computeReferences(checks, options = {}) {
  const softRef = options.softfloat;
  const softAvailable = Boolean(
    softRef && softRef.available && options.evaluateSoftFloat !== false,
  );
  const softRequests = [];
  const mpfrRequests = [];
  const mpfrRequestMeta = [];

  const addSoftRequest = (check, kind, op, args, expectedBuiltin, extra = {}) => {
    if (!softAvailable) return;
    softRequests.push({
      checkId: check.id,
      kind,
      op,
      args: args.map(a => BigInt(a)),
      expectedBuiltin,
      extra,
      fmt: check.outputFmt || check.fmt,
    });
  };

  for (const check of checks) {
    const fmt = fmtOf(check.fmt);
    if (!check.outputFmt && check.op !== 'float_to_int') {
      check.outputFmt = check.fmt;
    }
    if (check.group === 'binary') {
      const [a, b] = check.args;
      let expected;
      let sfOp = null;
      if (check.op === 'add') {
        expected = addBits(a, b, fmt);
        sfOp = `${check.fmt}_add`;
      } else if (check.op === 'sub') {
        expected = subBits(a, b, fmt);
        sfOp = `${check.fmt}_sub`;
      } else if (check.op === 'mul') {
        expected = mulBits(a, b, fmt);
        sfOp = `${check.fmt}_mul`;
      } else if (check.op === 'div') {
        expected = divBits(a, b, fmt);
        sfOp = `${check.fmt}_div`;
      } else {
        expected = fmodBits(a, b, fmt);
      }
      const ieee = ieeeRemainderBits(a, b, fmt);
      const extras = {};
      if (check.op === 'mod' || check.op === 'mod_method') {
        extras.semantics = 'fmod-truncated-quotient';
        extras.ieeeRemainderBits = maskBits(ieee, fmt);
        extras.ieeeRemainderKind = isNaNBits(ieee, fmt) ? 'nan' : 'bits';
        addSoftRequest(
          check,
          'ieee_remainder',
          `${check.fmt}_rem`,
          [a, b],
          ieee,
          { note: 'SoftFloat rem cross-check; MoonBit Mod uses fmod semantics' },
        );
      } else if (sfOp) {
        addSoftRequest(check, 'value', sfOp, [a, b], expected);
      }
      Object.assign(check, expectedResult(expected, fmt), extras);
      check.referenceSources = softAvailable && sfOp
        ? ['builtin-exact-bigint', 'berkeley-softfloat-3e']
        : ['builtin-exact-bigint'];
    } else if (check.group === 'unary') {
      const [bits] = check.args;
      let expected;
      let sfOp = null;
      switch (check.op) {
        case 'sqrt':
          expected = sqrtBits(bits, fmt);
          sfOp = `${check.fmt}_sqrt`;
          break;
        case 'trunc':
          expected = truncBits(bits, fmt);
          break;
        case 'floor':
          expected = floorBits(bits, fmt);
          break;
        case 'ceil':
          expected = ceilBits(bits, fmt);
          break;
        case 'round':
          expected = roundBits(bits, fmt);
          break;
        case 'abs':
          expected = isNaNBits(bits, fmt)
            ? bits
            : absBits(bits, fmt);
          break;
        default:
          expected = isNaNBits(bits, fmt)
            ? bits
            : negBits(bits, fmt);
          break;
      }
      if (sfOp) addSoftRequest(check, 'value', sfOp, [bits], expected);
      Object.assign(check, expectedResult(expected, fmt));
      check.referenceSources = sfOp && softAvailable
        ? ['builtin-exact-bigint', 'berkeley-softfloat-3e']
        : ['builtin-exact-bigint'];
    } else if (check.group === 'chain') {
      const [a, b, c] = check.args;
      let expected;
      if (check.kind === 'mul_add') {
        const prod = mulBits(a, b, fmt);
        expected = addBits(prod, c, fmt);
        const fused = fmaBits(a, b, c, fmt);
        check.alternateFusedBits = maskBits(fused, fmt);
        check.alternateFusedKind = isNaNBits(fused, fmt) ? 'nan' : 'bits';
        check.fusedDiffers = !equalReferenceResult(expected, fused, fmt);
        addSoftRequest(check, 'fused', `${check.fmt}_mulAdd`, [a, b, c], fused);
      } else if (check.kind === 'add_mul') {
        expected = mulBits(addBits(a, b, fmt), c, fmt);
      } else if (check.kind === 'sub_div') {
        expected = divBits(subBits(a, b, fmt), c, fmt);
      } else {
        expected = mulBits(divBits(a, b, fmt), c, fmt);
      }
      Object.assign(check, expectedResult(expected, fmt));
      check.referenceSources = check.kind === 'mul_add' && softAvailable
        ? ['builtin-exact-bigint', 'berkeley-softfloat-3e-fma-alt']
        : ['builtin-exact-bigint'];
    } else if (check.group === 'convert') {
      const [input] = check.args;
      if (check.op === 'f32_to_f64') {
        const expected = f32ToF64(input);
        check.outputFmt = 'f64';
        addSoftRequest(check, 'value', 'f32_to_f64', [input], expected);
        Object.assign(check, expectedResult(expected, F64));
        check.referenceSources = softAvailable
          ? ['builtin-exact-bigint', 'berkeley-softfloat-3e']
          : ['builtin-exact-bigint'];
      } else if (check.op === 'f64_to_f32') {
        const expected = f64ToF32(input);
        check.outputFmt = 'f32';
        addSoftRequest(check, 'value', 'f64_to_f32', [input], expected);
        Object.assign(check, expectedResult(expected, F32));
        check.referenceSources = softAvailable
          ? ['builtin-exact-bigint', 'berkeley-softfloat-3e']
          : ['builtin-exact-bigint'];
      } else if (check.op === 'f32_roundtrip') {
        // f32 -> f64 -> f32; the intermediate f64 is exact.
        const staged = f64ToF32(f32ToF64(input));
        check.outputFmt = 'f32';
        Object.assign(check, expectedResult(staged, F32));
        check.referenceSources = ['builtin-exact-bigint'];
      } else if (check.op === 'int_to_float') {
        const expected = intToFloatBits(check.rawValue, fmt);
        check.outputFmt = check.fmt;
        const sfArg = check.signed
          ? BigInt.asUintN(64, check.rawValue)
          : check.rawValue;
        addSoftRequest(check, 'value', check.opName, [sfArg], expected);
        Object.assign(check, expectedResult(expected, fmt));
        check.referenceSources = softAvailable
          ? ['builtin-exact-bigint', 'berkeley-softfloat-3e']
          : ['builtin-exact-bigint'];
      } else {
        const bits = check.opCode === 0 || check.opCode === 1 ? 32 : 64;
        const signed = check.opCode === 0 || check.opCode === 2;
        const value = floatToIntBits(input, fmt, bits, signed);
        check.expectedKind = 'int';
        check.expectedInt = value.toString();
        check.signed = signed;
        check.width = bits;
        check.referenceSources = ['builtin-exact-bigint'];
      }
    } else if (check.group === 'math') {
      const mpfrPrecision = check.fmt;
      const inputArgs = check.binary ? check.args : [check.args[0]];
      const mpfrArgs = inputArgs.map(bits =>
        check.fmt === 'f32' ? f32ToF64(bits) : maskBits(bits, F64),
      );
      mpfrRequests.push({
        precision: mpfrPrecision,
        op: check.op,
        args: mpfrArgs,
      });
      mpfrRequestMeta.push({
        check,
        fallbackRequest: {
          precision: check.fmt,
          op: check.op,
          args: inputArgs.map(bits => BigInt(bits)),
        },
      });
    } else {
      throw new Error(`unknown check group ${check.group}`);
    }
  }

  const referenceDisagreements = [];
  if (softAvailable && softRequests.length > 0) {
    const lines = evaluateSoftFloat(
      softRef,
      softRequests.map(request => {
        const args = request.args.map(a => a.toString(16));
        return [request.op, ...args].join(' ');
      }),
    );
    for (let i = 0; i < softRequests.length; i++) {
      const request = softRequests[i];
      const line = lines[i];
      if (line === 'ERR' || !/^[0-9a-fA-F]+$/.test(line)) {
        referenceDisagreements.push({
          id: request.checkId,
          kind: 'softfloat-helper-error',
          detail: `helper returned ${line}`,
          op: request.op,
        });
        continue;
      }
      const bits = BigInt(`0x${line}`);
      const fmt = fmtOf(request.fmt);
      if (
        request.kind === 'value' ||
        request.kind === 'ieee_remainder'
      ) {
        if (!equalReferenceResult(bits, request.expectedBuiltin, fmt)) {
          referenceDisagreements.push({
            id: request.checkId,
            kind: 'softfloat-vs-builtin',
            op: request.op,
            expectedBuiltin: maskBits(request.expectedBuiltin, fmt).toString(16),
            softfloat: maskBits(bits, fmt).toString(16),
          });
        }
      } else if (request.kind === 'fused') {
        if (!equalReferenceResult(bits, request.expectedBuiltin, fmt)) {
          referenceDisagreements.push({
            id: request.checkId,
            kind: 'softfloat-fma-vs-builtin',
            op: request.op,
            expectedBuiltin: maskBits(request.expectedBuiltin, fmt).toString(16),
            softfloat: maskBits(bits, fmt).toString(16),
          });
        }
      }
    }
  }
  if (referenceDisagreements.length > 0) {
    const byId = new Map(referenceDisagreements.map(item => [item.id, item]));
    for (const check of checks) {
      const disagreement = byId.get(check.id);
      if (disagreement) check.referenceDisagreement = disagreement;
    }
  }

  let mpfrRef = null;
  let mpfrRequested = null;
  let mathProvider = 'libmpfr';
  if (mpfrRequests.length > 0) {
    mpfrRequested = compileMpfrReference(options.tempDir);
    mpfrRef = mpfrRequested.available
      ? mpfrRequested
      : createNodeMathFallback();
    if (!mpfrRequested.available) {
      mathProvider = 'node-math-libm-fallback';
    }
    let results;
    if (mpfrRef.provider === 'libmpfr') {
      results = evaluateMpfr(mpfrRef, mpfrRequests);
    } else {
      results = evaluateNodeMathFallback(
        mpfrRequestMeta.map(meta => meta.fallbackRequest),
      );
    }
    for (let i = 0; i < mpfrRequestMeta.length; i++) {
      const check = mpfrRequestMeta[i].check;
      const bits = results[i];
      if (bits === null || bits === undefined) {
        check.referenceFailure = {
          kind: 'math-reference-error',
          op: check.op,
        };
        continue;
      }
      const fmt = fmtOf(check.fmt);
      check.outputFmt = check.fmt;
      if (isNaNBits(bits, fmt)) {
        check.expectedKind = 'nan';
        check.expectedBits = maskBits(bits, fmt);
      } else {
        check.expectedKind = 'tolerance';
        check.expectedBits = maskBits(bits, fmt);
        check.maxUlp = MATH_ULP_TOLERANCE[check.fmt];
      }
      check.referenceSources = [
        mpfrRef.provider === 'libmpfr' ? 'mpfr' : 'node-math-libm',
      ];
    }
  }

  const softFloatRequests = softRequests.length;
  const references = {
    builtin: {
      available: true,
      provider: 'builtin-exact-bigint',
      version: '1',
    },
    softfloat: {
      ...(softRef || { available: false, provider: 'berkeley-softfloat-3e' }),
      requests: softFloatRequests,
      crossCheckDisagreements: referenceDisagreements.filter(
        item => item.kind.startsWith('softfloat'),
      ).length,
    },
    mpfr: {
      ...(mpfrRef || { available: false, provider: 'libmpfr' }),
      requestedProvider: mpfrRequested?.provider || 'libmpfr',
      ...(mpfrRequested && !mpfrRequested.available
        ? { fallbackReason: mpfrRequested.reason }
        : {}),
      requests: mpfrRequests.length,
      toleranceUlp: MATH_ULP_TOLERANCE,
      providerUsed: mathProvider,
    },
    referenceDisagreements,
  };
  return { checks, references };
}
