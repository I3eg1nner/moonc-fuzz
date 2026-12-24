// Small process runner using only Node built-ins with bounded output capture.
import { spawn } from 'node:child_process';

export function runProcess(file, args, {
  cwd,
  env = process.env,
  timeoutMs = 120000,
  maxBytes = 128 * 1024,
} = {}) {
  const started = Date.now();
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let spawnError = null;
    let settled = false;
    let child;
    try {
      child = spawn(file, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: '',
        stderr: '',
        durationMs: Date.now() - started,
        error: String(error?.message ?? error),
      });
      return;
    }

    const append = (current, chunk) => {
      if (current.length >= maxBytes) return current;
      const next = current + chunk.toString('utf8');
      return next.length > maxBytes ? next.slice(0, maxBytes) : next;
    };
    child.stdout.on('data', chunk => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on('data', chunk => {
      stderr = append(stderr, chunk);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    timer.unref?.();

    const finish = (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode,
        signal,
        timedOut,
        stdout,
        stderr,
        durationMs: Date.now() - started,
        error: spawnError ? String(spawnError?.message ?? spawnError) : null,
      });
    };
    child.on('error', error => {
      spawnError = error;
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

export function toolchainEnv(toolchainPath, baseEnv = process.env) {
  const env = { ...baseEnv };
  const bin = `${toolchainPath}/bin`;
  env.MOON_HOME = toolchainPath;
  env.PATH = baseEnv.PATH ? `${bin}:${baseEnv.PATH}` : bin;
  delete env.MOON_CORE_OVERRIDE;
  return env;
}
