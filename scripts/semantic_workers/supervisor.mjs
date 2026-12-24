#!/usr/bin/env node
// Linux process-group supervisor for one semantic campaign task.
// Node built-ins only. The child is started with setsid() semantics
// (spawn detached) so the whole process tree can be measured and reclaimed.

import { spawn } from 'node:child_process';
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { endianness } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ORPHAN_GRACE_MS = 200;

function readAuxvWord(buffer, offset, wordSize, littleEndian) {
  if (wordSize === 8) {
    const value = littleEndian
      ? buffer.readBigUInt64LE(offset)
      : buffer.readBigUInt64BE(offset);
    return Number(value);
  }
  return littleEndian
    ? buffer.readUInt32LE(offset)
    : buffer.readUInt32BE(offset);
}

function detectSystemConstants() {
  let pageSize = null;
  let clkTck = null;
  try {
    const buffer = readFileSync('/proc/self/auxv');
    const wordSize = process.arch === 'ia32' || process.arch === 'arm' ? 4 : 8;
    const littleEndian = endianness() === 'LE';
    for (let offset = 0; offset + wordSize * 2 <= buffer.length; offset += wordSize * 2) {
      const type = readAuxvWord(buffer, offset, wordSize, littleEndian);
      if (type === 0) break;
      if (type === 6) pageSize = readAuxvWord(buffer, offset + wordSize, wordSize, littleEndian);
      if (type === 17) clkTck = readAuxvWord(buffer, offset + wordSize, wordSize, littleEndian);
    }
  } catch {
    // Fall through to getconf/defaults below.
  }
  if (!Number.isInteger(pageSize) || pageSize < 1024 || pageSize > 1024 * 1024) {
    try {
      const value = Number(
        execFileSync('getconf', ['PAGESIZE'], {
          encoding: 'utf8',
          timeout: 1000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim(),
      );
      if (Number.isInteger(value) && value > 0) pageSize = value;
    } catch {
      pageSize = null;
    }
  }
  if (!Number.isInteger(clkTck) || clkTck <= 0) {
    try {
      const value = Number(
        execFileSync('getconf', ['CLK_TCK'], {
          encoding: 'utf8',
          timeout: 1000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim(),
      );
      if (Number.isInteger(value) && value > 0) clkTck = value;
    } catch {
      clkTck = null;
    }
  }
  return {
    pageSize: pageSize ?? 4096,
    clkTck: clkTck ?? 100,
  };
}

const SYSTEM_CONSTANTS = detectSystemConstants();

export function getSystemConstants() {
  return { ...SYSTEM_CONSTANTS };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Read /proc without spawning ps. Fields are parsed after the final ')'
// so process names containing spaces/parentheses are safe.
export function measureProcessGroup(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 1) {
    return { procs: 0, rssKb: 0, cpuTicks: 0, pids: [] };
  }
  let entries;
  try {
    entries = readdirSync('/proc');
  } catch {
    return null;
  }
  let procs = 0;
  let rssKb = 0;
  let cpuTicks = 0;
  let leaderCutime = 0;
  const pids = [];
  for (const name of entries) {
    if (!/^[0-9]+$/.test(name)) continue;
    let text;
    try {
      text = readFileSync(`/proc/${name}/stat`, 'utf8');
    } catch {
      continue;
    }
    const closeParen = text.lastIndexOf(')');
    if (closeParen < 0) continue;
    const fields = text.slice(closeParen + 2).trim().split(/\s+/);
    // fields[0] is proc field 3 (state); field N maps to fields[N - 3].
    if (fields.length < 22) continue;
    const pgrp = Number(fields[2]);
    if (pgrp !== pgid) continue;
    const pid = Number(name);
    const utime = Number(fields[11]);
    const stime = Number(fields[12]);
    const cutime = Number(fields[13]);
    const cstime = Number(fields[14]);
    const rssPages = Number(fields[21]);
    if (![utime, stime, cutime, cstime, rssPages].every(Number.isFinite)) continue;
    procs += 1;
    pids.push(pid);
    rssKb += Math.round((rssPages * SYSTEM_CONSTANTS.pageSize) / 1024);
    cpuTicks += utime + stime;
    if (pid === pgid) leaderCutime = cutime + cstime;
  }
  return { procs, rssKb, cpuTicks: cpuTicks + leaderCutime, pids };
}

export function directorySizeBytes(root) {
  if (!root) return 0;
  let total = 0;
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      let names;
      try {
        names = readdirSync(current);
      } catch {
        continue;
      }
      for (const name of names) stack.push(join(current, name));
    } else if (stat.isFile()) {
      total += stat.size;
    }
  }
  return total;
}

function killGroup(pgid, signal) {
  if (!Number.isInteger(pgid) || pgid <= 1) return false;
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    return false;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export async function runSupervised(options) {
  const {
    command,
    args = [],
    cwd,
    env,
    stdoutFile,
    stderrFile,
    timeoutMs = 0,
    maxProcs = 0,
    maxRssMb = 0,
    cpuSeconds = 0,
    diskDir = null,
    diskLimitBytes = 0,
    pollMs = 100,
    killGraceMs = 300,
    heartbeatIntervalMs = 1000,
    onHeartbeat = null,
    abortSignal = null,
  } = options;

  const startedAt = Date.now();
  const result = {
    command,
    args,
    exitCode: null,
    signal: null,
    reason: null,
    spawnError: null,
    elapsedMs: 0,
    peakRssKb: 0,
    peakProcs: 0,
    cpuMs: 0,
    diskBytes: 0,
    orphansKilled: 0,
    stdoutFile,
    stderrFile,
  };

  if (abortSignal?.aborted) {
    result.reason = abortSignal.reason?.classification ?? 'interrupted';
    result.spawnError = abortSignal.reason?.message ?? 'aborted before start';
    return result;
  }

  let outFd;
  let errFd;
  let child;
  try {
    outFd = openSync(stdoutFile, 'w');
    errFd = openSync(stderrFile, 'w');
    child = spawn(command, args, {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', outFd, errFd],
    });
  } catch (error) {
    result.spawnError = String(error?.message ?? error);
    result.elapsedMs = Date.now() - startedAt;
    return result;
  } finally {
    if (outFd !== undefined) closeSync(outFd);
    if (errFd !== undefined) closeSync(errFd);
  }

  return await new Promise(resolvePromise => {
    let settled = false;
    let pollTimer = null;
    let forceKillTimer = null;
    let terminateReason = null;
    let forceKilled = false;
    let lastHeartbeatAt = 0;
    let pollCount = 0;
    let finalMetrics = { procs: 0, rssKb: 0, cpuTicks: 0, pids: [] };
    let onAbort = null;

    const finish = async (code, signal) => {
      if (settled) return;
      settled = true;
      if (pollTimer) clearInterval(pollTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (abortSignal && onAbort) {
        abortSignal.removeEventListener('abort', onAbort);
      }

      const pid = child.pid;
      let orphans = 0;
      if (Number.isInteger(pid)) {
        let live = measureProcessGroup(pid);
        if (!live || live.procs > 0) {
          let remaining = live?.procs ?? 0;
          if (remaining > 0) {
            if (!terminateReason) terminateReason = 'orphan';
            orphans = remaining;
            killGroup(pid, 'SIGTERM');
            await sleep(ORPHAN_GRACE_MS);
            live = measureProcessGroup(pid);
            if (live && live.procs > 0) {
              killGroup(pid, 'SIGKILL');
              for (let i = 0; i < 10; i += 1) {
                await sleep(50);
                live = measureProcessGroup(pid);
                if (!live || live.procs === 0) break;
              }
            }
          }
        }
      }

      if (diskLimitBytes > 0 && diskDir) {
        result.diskBytes = directorySizeBytes(diskDir);
        if (!terminateReason && result.diskBytes > diskLimitBytes) {
          terminateReason = 'disk';
        }
      } else if (diskDir) {
        result.diskBytes = directorySizeBytes(diskDir);
      }

      result.exitCode = code;
      result.signal = signal;
      result.reason = terminateReason;
      result.elapsedMs = Date.now() - startedAt;
      result.orphansKilled = orphans;
      if (forceKilled && !result.signal) result.reason = terminateReason ?? result.reason;
      resolvePromise(result);
    };

    const trigger = reason => {
      if (terminateReason) return;
      terminateReason = reason;
      const pid = child.pid;
      if (!Number.isInteger(pid)) return;
      killGroup(pid, 'SIGTERM');
      forceKillTimer = setTimeout(() => {
        forceKilled = true;
        killGroup(pid, 'SIGKILL');
        if (isAlive(pid)) killGroup(pid, 'SIGKILL');
      }, killGraceMs);
    };

    const poll = () => {
      pollCount += 1;
      const pid = child.pid;
      if (!Number.isInteger(pid)) return;
      const now = Date.now();
      const elapsedMs = now - startedAt;
      const metrics = measureProcessGroup(pid);
      if (metrics) {
        finalMetrics = metrics;
        if (metrics.procs > result.peakProcs) result.peakProcs = metrics.procs;
        if (metrics.rssKb > result.peakRssKb) result.peakRssKb = metrics.rssKb;
        const cpuMs = Math.round(
          (metrics.cpuTicks * 1000) / SYSTEM_CONSTANTS.clkTck,
        );
        if (cpuMs > result.cpuMs) result.cpuMs = cpuMs;
      }

      if (onHeartbeat && now - lastHeartbeatAt >= heartbeatIntervalMs) {
        lastHeartbeatAt = now;
        try {
          onHeartbeat({
            elapsedMs,
            rssKb: metrics?.rssKb ?? 0,
            procs: metrics?.procs ?? 0,
            cpuMs: Math.round(
              ((metrics?.cpuTicks ?? 0) * 1000) / SYSTEM_CONSTANTS.clkTck,
            ),
          });
        } catch {
          // Health reporting must never break supervision.
        }
      }

      if (abortSignal?.aborted) {
        trigger(abortSignal.reason?.classification ?? 'interrupted');
        return;
      }
      if (timeoutMs > 0 && elapsedMs >= timeoutMs) {
        trigger('deadline');
        return;
      }
      if (maxProcs > 0 && (metrics?.procs ?? 0) > maxProcs) {
        trigger('procs');
        return;
      }
      if (maxRssMb > 0 && (metrics?.rssKb ?? 0) > maxRssMb * 1024) {
        trigger('rss');
        return;
      }
      if (cpuSeconds > 0) {
        const cpuMs = Math.round(
          ((metrics?.cpuTicks ?? 0) * 1000) / SYSTEM_CONSTANTS.clkTck,
        );
        if (cpuMs >= cpuSeconds * 1000) {
          trigger('cpu');
          return;
        }
      }
      if (diskLimitBytes > 0 && diskDir && pollCount % 5 === 0) {
        if (directorySizeBytes(diskDir) > diskLimitBytes) trigger('disk');
      }
    };

    if (abortSignal) {
      onAbort = () => trigger(abortSignal.reason?.classification ?? 'interrupted');
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    child.on('error', error => {
      result.spawnError = String(error?.message ?? error);
      if (!terminateReason) terminateReason = 'spawn_error';
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));

    pollTimer = setInterval(poll, Math.max(10, pollMs));
    poll();
  });
}
