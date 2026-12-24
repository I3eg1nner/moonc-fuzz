#!/usr/bin/env node
// Cross-process run-directory lock with stale-owner recovery.
// Linux uses /proc start ticks + boot_id to distinguish a live owner from
// PID reuse after a crash.

import { randomBytes } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

export class RunLockError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RunLockError';
    this.exitCode = 2;
  }
}

let cachedBootId;

function getBootId() {
  if (cachedBootId !== undefined) return cachedBootId;
  try {
    cachedBootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null;
  } catch {
    cachedBootId = null;
  }
  return cachedBootId;
}

function readProcStartTicks(pid) {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const closeParen = text.lastIndexOf(')');
    if (closeParen < 0) return { state: 'unknown', ticks: null };
    const fields = text.slice(closeParen + 2).trim().split(/\s+/);
    // Field 22 (starttime) maps to fields[19].
    const ticks = fields[19];
    if (!/^[0-9]+$/.test(ticks ?? '')) return { state: 'unknown', ticks: null };
    return { state: 'ok', ticks };
  } catch (error) {
    if (error?.code === 'ENOENT') return { state: 'missing', ticks: null };
    return { state: 'unknown', ticks: null };
  }
}

export function currentProcessOwner(extra = {}) {
  const proc = readProcStartTicks(process.pid);
  return {
    schemaVersion: 1,
    pid: process.pid,
    startTicks: proc.state === 'ok' ? proc.ticks : null,
    bootId: getBootId(),
    hostname: hostname(),
    ...extra,
  };
}

function fallbackPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function isOwnerAlive(owner) {
  if (!owner || !Number.isInteger(owner.pid) || owner.pid <= 1) return false;
  if (owner.hostname && owner.hostname !== hostname()) {
    // Local path but a different hostname: do not steal an unverifiable lock.
    return true;
  }
  const bootId = getBootId();
  if (owner.bootId && bootId && owner.bootId !== bootId) {
    return false;
  }
  if (owner.bootId && bootId && owner.bootId === bootId) {
    const proc = readProcStartTicks(owner.pid);
    if (proc.state === 'missing') return false;
    if (proc.state === 'ok') {
      if (owner.startTicks && String(owner.startTicks) !== String(proc.ticks)) {
        return false;
      }
      return true;
    }
  }
  return fallbackPidAlive(owner.pid);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function readLockFile(lockPath) {
  let text;
  try {
    text = readFileSync(lockPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, owner: null, token: null };
    throw new RunLockError(`无法读取锁文件 ${lockPath}: ${error?.message ?? error}`);
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') {
      return { exists: true, owner: null, token: null };
    }
    return {
      exists: true,
      owner: parsed,
      token: typeof parsed.token === 'string' ? parsed.token : null,
    };
  } catch {
    return { exists: true, owner: null, token: null };
  }
}

function tryCreateLockFile(lockPath, owner) {
  const tmp = `${lockPath}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
  writeFileSync(tmp, JSON.stringify(owner) + '\n', {
    encoding: 'utf8',
    flag: 'wx',
    mode: 0o600,
  });
  try {
    linkSync(tmp, lockPath);
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      // Best effort temp cleanup.
    }
  }
}

function activeLockError(runDir, owner) {
  const pid = owner?.pid ?? 'unknown';
  const purpose = owner?.purpose ?? 'unknown';
  const started = owner?.createdAt ?? 'unknown';
  return new RunLockError(
    `运行目录正被活跃管理进程占用（pid=${pid}，purpose=${purpose}，started=${started}），拒绝并发运行: ${runDir}`,
  );
}

async function acquireReclaimGuard(lockPath) {
  const guardPath = `${lockPath}.reclaim`;
  const owner = currentProcessOwner({
    token: `${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`,
  });
  for (let attempt = 0; attempt < 400; attempt += 1) {
    try {
      mkdirSync(guardPath);
      try {
        writeFileSync(join(guardPath, 'owner.json'), JSON.stringify(owner) + '\n', {
          encoding: 'utf8',
          flag: 'wx',
          mode: 0o600,
        });
      } catch (error) {
        try {
          rmSync(guardPath, { recursive: true, force: true });
        } catch {
          // Ignore cleanup failure.
        }
        throw error;
      }
      return {
        release() {
          try {
            const current = JSON.parse(
              readFileSync(join(guardPath, 'owner.json'), 'utf8'),
            );
            if (current?.token === owner.token) {
              rmSync(guardPath, { recursive: true, force: true });
            }
          } catch {
            // Owner file may already be gone; never remove another owner.
          }
        },
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let existing = null;
      try {
        existing = JSON.parse(readFileSync(join(guardPath, 'owner.json'), 'utf8'));
      } catch {
        existing = null;
      }
      if (existing && isOwnerAlive(existing)) {
        await sleep(25);
        continue;
      }
      if (!existing) {
        let stat = null;
        try {
          stat = statSync(guardPath);
        } catch (statError) {
          if (statError?.code === 'ENOENT') continue;
          throw statError;
        }
        if (stat && Date.now() - stat.mtimeMs < 1000) {
          await sleep(25);
          continue;
        }
      }
      const stalePath = `${guardPath}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
      try {
        renameSync(guardPath, stalePath);
        rmSync(stalePath, { recursive: true, force: true });
      } catch (renameError) {
        if (renameError?.code !== 'ENOENT') throw renameError;
      }
    }
  }
  throw new RunLockError(`无法获取锁回收互斥，稍后重试: ${guardPath}`);
}

export async function acquireRunLock(runDir, { purpose = 'run' } = {}) {
  mkdirSync(runDir, { recursive: true });
  const lockPath = join(runDir, '.worker.lock');
  const owner = currentProcessOwner({
    token: `${process.pid}-${Date.now()}-${randomBytes(8).toString('hex')}`,
    createdAt: new Date().toISOString(),
    purpose,
  });

  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (tryCreateLockFile(lockPath, owner)) {
      return {
        lockPath,
        token: owner.token,
        owner,
        release() {
          releaseRunLock(this);
        },
      };
    }

    const existing = readLockFile(lockPath);
    if (!existing.exists) continue;
    if (existing.owner && isOwnerAlive(existing.owner)) {
      throw activeLockError(runDir, existing.owner);
    }

    const guard = await acquireReclaimGuard(lockPath);
    try {
      const fresh = readLockFile(lockPath);
      if (!fresh.exists) continue;
      if (fresh.owner && isOwnerAlive(fresh.owner)) {
        throw activeLockError(runDir, fresh.owner);
      }
      try {
        unlinkSync(lockPath);
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    } finally {
      guard.release();
    }
  }
  throw new RunLockError(`无法获取运行目录锁，请重试: ${runDir}`);
}

export function releaseRunLock(handle) {
  if (!handle?.lockPath || !handle?.token) return false;
  try {
    const current = readLockFile(handle.lockPath);
    if (current.exists && current.token === handle.token) {
      unlinkSync(handle.lockPath);
      return true;
    }
  } catch {
    // Never remove a lock owned by another process.
  }
  return false;
}
