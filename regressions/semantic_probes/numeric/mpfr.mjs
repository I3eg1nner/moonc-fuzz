// Compile and run the optional MPFR-backed complex-math reference. When
// libmpfr is unavailable, a platform-libm fallback is reported explicitly and
// compared with the same documented ULP tolerance.

import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER_C = fileURLToPath(new URL('./mpfr_helper.c', import.meta.url));

const NODE_MATH = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  exp: Math.exp,
  ln: Math.log,
  log2: Math.log2,
  log10: Math.log10,
  pow: Math.pow,
  hypot: Math.hypot,
  cbrt: Math.cbrt,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  atan2: Math.atan2,
  expm1: Math.expm1,
  ln_1p: Math.log1p,
};

function bitsToDouble(bits) {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setBigUint64(0, bits, false);
  return view.getFloat64(0, false);
}

function bitsToFloat(bits) {
  const buffer = new ArrayBuffer(4);
  const view = new DataView(buffer);
  view.setUint32(0, Number(bits), false);
  return view.getFloat32(0, false);
}

function doubleToBits(value) {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, value, false);
  return view.getBigUint64(0, false);
}

function floatToBits(value) {
  const buffer = new ArrayBuffer(4);
  const view = new DataView(buffer);
  view.setFloat32(0, value, false);
  return BigInt(view.getUint32(0, false));
}

export function compileMpfrReference(tempDir) {
  const binDir = join(tempDir, 'mpfr-bin');
  const binary = join(binDir, 'mpfr_ref');
  try {
    mkdirSync(binDir, { recursive: true });
    execFileSync(
      'gcc',
      ['-O2', '-std=c11', HELPER_C, '-lmpfr', '-lgmp', '-o', binary],
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 60000 },
    );
    if (!existsSync(binary)) {
      return { available: false, provider: 'libmpfr', reason: 'compiler produced no binary' };
    }
    const versionRun = spawnSync(binary, ['--version'], {
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 1024 * 1024,
    });
    if (versionRun.status !== 0) {
      return {
        available: false,
        provider: 'libmpfr',
        reason: `mpfr helper --version failed: ${versionRun.stderr}`,
      };
    }
    return {
      available: true,
      provider: 'libmpfr',
      version: versionRun.stdout.trim(),
      binary,
    };
  } catch (error) {
    return { available: false, provider: 'libmpfr', reason: error.message };
  }
}

// requests: [{ precision: 'f32'|'f64', op, args: [bitsBigInt, ...] }]
export function evaluateMpfr(reference, requests) {
  if (!reference || reference.available !== true) {
    throw new Error('MPFR reference unavailable');
  }
  const lines = requests.map(request => {
    const args = request.args.map(bits => BigInt(bits).toString(16));
    return [request.precision, request.op, ...args].join(' ');
  });
  const result = spawnSync(reference.binary, [], {
    input: lines.join('\n') + '\n',
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`MPFR helper exited ${result.status}: ${result.stderr || ''}`);
  }
  const out = result.stdout.split('\n');
  if (out.length > 0 && out[out.length - 1] === '') out.pop();
  if (out.length !== requests.length) {
    throw new Error(
      `MPFR helper returned ${out.length} results for ${requests.length} requests`,
    );
  }
  return out.map(line => {
    if (line === 'ERR') return null;
    return BigInt(`0x${line}`);
  });
}

export function createNodeMathFallback() {
  return {
    available: true,
    provider: 'node-math-libm-fallback',
    version: process.versions.node,
  };
}

export function evaluateNodeMathFallback(requests) {
  return requests.map(request => {
    const fn = NODE_MATH[request.op];
    if (!fn) return null;
    const precision = request.precision;
    const values = request.args.map(bits => {
      if (precision === 'f32') return bitsToFloat(bits);
      return bitsToDouble(BigInt(bits));
    });
    let result;
    try {
      result = fn(...values);
    } catch {
      return null;
    }
    if (Number.isNaN(result)) {
      return precision === 'f32' ? 0x7fc00000n : 0x7ff8000000000000n;
    }
    const bits = precision === 'f32' ? floatToBits(result) : doubleToBits(result);
    return bits;
  });
}

export function helperSourceHash() {
  return createHash('sha256').update(readFileSync(HELPER_C)).digest('hex');
}
