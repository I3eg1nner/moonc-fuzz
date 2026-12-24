// Deterministic 32-bit PRNG. No Math.random, clock or process entropy.

export function normalizeSeed(seed) {
  const value = Number(seed);
  if (!Number.isFinite(value)) throw new Error('seed must be a finite number');
  return value >>> 0;
}

export class PRNG {
  constructor(seed) {
    this.state = normalizeSeed(seed);
  }

  nextU32() {
    let t = (this.state += 0x6d2b79f5) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0);
  }

  int(min, max) {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new Error(`invalid int range ${min}..${max}`);
    }
    const span = max - min + 1;
    return min + (this.nextU32() % span);
  }

  bool() {
    return (this.nextU32() & 1) === 1;
  }

  pick(items) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('pick requires a non-empty array');
    }
    return items[this.int(0, items.length - 1)];
  }

  shuffle(items) {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
}
