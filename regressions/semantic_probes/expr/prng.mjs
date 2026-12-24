// Small deterministic PRNG utilities. No Date/Math.random/process entropy.

export function normalizeSeed(seed) {
  const n = Number(seed);
  if (!Number.isFinite(n)) return 1;
  return Math.trunc(n) >>> 0;
}

export function createRng(seed) {
  let state = (normalizeSeed(seed) ^ 0x9e3779b9) >>> 0;
  if (state === 0) state = 0x6d2b79f5;

  function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0);
  }

  function nextFloat() {
    return nextU32() / 0x100000000;
  }

  function int(min, maxExclusive) {
    if (!Number.isInteger(min) || !Number.isInteger(maxExclusive) ||
        maxExclusive <= min) {
      throw new Error(`invalid rng.int range ${min}..${maxExclusive}`);
    }
    return min + Math.floor(nextFloat() * (maxExclusive - min));
  }

  function pick(array) {
    if (!Array.isArray(array) || array.length === 0) {
      throw new Error('rng.pick requires a non-empty array');
    }
    return array[int(0, array.length)];
  }

  function chance(probability) {
    return nextFloat() < probability;
  }

  function shuffle(array) {
    const copy = array.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = int(0, i + 1);
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  return { seed: normalizeSeed(seed), nextU32, nextFloat, int, pick, chance, shuffle };
}
