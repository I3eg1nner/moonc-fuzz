// Small deterministic PRNG used by the typed AST generator.
// No external dependencies and no host entropy.

export function seedToU32(seed) {
  const n = Number(seed);
  if (!Number.isFinite(n)) throw new Error('seed must be a finite number');
  return Math.trunc(n) >>> 0;
}

export class Prng {
  constructor(seed) {
    this.state = (seedToU32(seed) || 0x9e3779b9) >>> 0;
  }

  nextU32() {
    let x = this.state | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = (x >>> 0) || 0x9e3779b9;
    return this.state >>> 0;
  }

  int(min, max) {
    if (max < min) throw new Error('invalid PRNG range');
    const span = max - min + 1;
    return min + Math.floor((this.nextU32() / 0x100000000) * span);
  }

  bool(probability = 0.5) {
    return this.int(0, 9999) < probability * 10000;
  }

  pick(values) {
    if (!values.length) throw new Error('cannot pick from empty list');
    return values[this.int(0, values.length - 1)];
  }
}

export function hashString(text) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
