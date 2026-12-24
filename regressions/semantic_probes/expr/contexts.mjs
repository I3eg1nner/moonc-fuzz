// Independent context wrappers for representative ASTs.
// Each context feeds runtime parameters through a different language feature
// before calling the same expression function. The JS transforms mirror the
// emitted MoonBit helper functions in emit.mjs.

import { loopBound, wrapInt32 } from './interpreter.mjs';

export const CONTEXT_KINDS = ['A', 'F', 'G', 'L'];
export const CONTEXT_NAMES = {
  A: 'array-index',
  F: 'closure-capture',
  G: 'generic',
  L: 'bounded-loop',
};
export const DEFAULT_CONTEXT_CASES = 4;

export function transformInput(kind, input) {
  const p_i = wrapInt32(input.p_i);
  const p_b = input.p_b;
  const p_d = input.p_d;
  const p_s = input.p_s;

  if (kind === 'A') {
    const selector = p_i & 1;
    const ints = [p_i, wrapInt32(p_i + 1)];
    const bools = [p_b, !p_b];
    const doubles = [p_d, -p_d];
    const strings = [p_s, p_s + '!'];
    const idx = selector === 0 ? 0 : 1;
    return {
      ...input,
      p_i: ints[idx],
      p_b: bools[idx],
      p_d: doubles[idx],
      p_s: strings[idx],
    };
  }
  if (kind === 'F' || kind === 'G') {
    // Closure capture and generic identity preserve all parameter values.
    return { ...input };
  }
  if (kind === 'L') {
    const k = loopBound(p_i);
    let ri = p_i;
    let rb = p_b;
    let rd = p_d;
    let rs = p_s;
    for (let i = 0; i < k; i++) {
      ri = wrapInt32(ri + 1);
      rb = !rb;
      rd = rd + 1.0;
      rs = rs + '!';
    }
    return { ...input, p_i: ri, p_b: rb, p_d: rd, p_s: rs };
  }
  throw new Error(`unknown context kind ${kind}`);
}
