// CPU accounting with child-process time on Linux.
// /proc/self/stat utime/stime cover the process, cutime/cstime cover reaped
// children (e.g. moon/moonc/moonrun spawned by the runner). If the source is
// unavailable we report unknown rather than substituting wall-clock time.

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

let cachedClockTicks = null;

export function getClockTicks() {
  if (cachedClockTicks !== null) return cachedClockTicks;
  let ticks = 100;
  try {
    const result = spawnSync('getconf', ['CLK_TCK'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const parsed = Number((result.stdout ?? '').trim());
    if (result.status === 0 && Number.isFinite(parsed) && parsed > 0) {
      ticks = parsed;
    }
  } catch {
    ticks = 100;
  }
  cachedClockTicks = ticks;
  return ticks;
}

export function parseProcStat(text, clockTicks = 100) {
  const source = String(text ?? '');
  const close = source.lastIndexOf(')');
  if (close < 0 || !Number.isFinite(clockTicks) || clockTicks <= 0) {
    return { ok: false, source: 'proc_self_stat', reason: 'malformed /proc/self/stat' };
  }
  const fields = source.slice(close + 1).trim().split(/\s+/);
  // fields[0] is state (field 3); utime/stime/cutime/cstime are fields 14..17.
  if (fields.length < 15) {
    return { ok: false, source: 'proc_self_stat', reason: 'truncated /proc/self/stat' };
  }
  const utime = Number(fields[11]);
  const stime = Number(fields[12]);
  const cutime = Number(fields[13]);
  const cstime = Number(fields[14]);
  if (![utime, stime, cutime, cstime].every(Number.isFinite)) {
    return { ok: false, source: 'proc_self_stat', reason: 'non-numeric CPU ticks' };
  }
  const selfTicks = utime + stime;
  const childTicks = cutime + cstime;
  const totalTicks = selfTicks + childTicks;
  return {
    ok: true,
    source: 'proc_self_stat',
    clockTicks,
    selfTicks,
    childTicks,
    totalTicks,
    selfSeconds: selfTicks / clockTicks,
    childSeconds: childTicks / clockTicks,
    totalSeconds: totalTicks / clockTicks,
  };
}

export function snapshotProcessCpu() {
  if (process.platform !== 'linux') {
    return {
      ok: false,
      source: 'unavailable',
      reason: `child CPU accounting unavailable on ${process.platform}`,
    };
  }
  try {
    const text = readFileSync('/proc/self/stat', 'utf8');
    return parseProcStat(text, getClockTicks());
  } catch (error) {
    return {
      ok: false,
      source: 'unavailable',
      reason: `cannot read /proc/self/stat: ${error.message}`,
    };
  }
}
