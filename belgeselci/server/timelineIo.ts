/**
 * v4.0-D: Windows-safe timeline.json I/O.
 *  - per-project async mutex (writes + merges are serialised),
 *  - atomic write: temp file `<name>.<ts>.<rand>.tmp` -> rename with EPERM/EBUSY/EACCES retry
 *    (the old timeline.json is NEVER deleted first, so readers never observe a gap),
 *  - tolerant reader: ENOENT/EBUSY/EPERM/partial-JSON retried 3x (100ms -> 250ms -> 400ms).
 */
import { promises as fsp } from 'node:fs';
import path from 'node:path';

const projectTimelineMutexMap = new Map<string, Promise<unknown>>();

export function withProjectTimelineLock<T>(slug: string, fn: () => Promise<T>): Promise<T> {
  const key = String(slug || '_default').trim().toLowerCase();
  const prev = projectTimelineMutexMap.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.then(
    () => {
      if (projectTimelineMutexMap.get(key) === cleanup) projectTimelineMutexMap.delete(key);
    },
    () => {
      if (projectTimelineMutexMap.get(key) === cleanup) projectTimelineMutexMap.delete(key);
    }
  );
  projectTimelineMutexMap.set(key, cleanup);
  return next;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const RETRYABLE_RENAME = new Set(['EPERM', 'EBUSY', 'EACCES', 'EEXIST']);

export async function renameWithRetry(from: string, to: string, attempts = 8): Promise<void> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code || '';
      if (!RETRYABLE_RENAME.has(code) || i === attempts - 1) break;
      await sleep(25 * (i + 1) + Math.floor(Math.random() * 15));
    }
  }
  throw lastErr;
}

export async function writeJsonFileAtomic(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(
    dir,
    `${base}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  await fsp.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  try {
    await renameWithRetry(tmpPath, filePath);
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

const READ_RETRY_DELAYS_MS = [100, 250, 400];

/** Reads + parses JSON; retries transient ENOENT/EBUSY/EPERM/partial reads 3 times. */
export async function readJsonWithRetry<T = unknown>(filePath: string): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i <= READ_RETRY_DELAYS_MS.length; i++) {
    try {
      const raw = await fsp.readFile(filePath, 'utf-8');
      return JSON.parse(raw) as T;
    } catch (err) {
      lastErr = err;
      if (i === READ_RETRY_DELAYS_MS.length) break;
      await sleep(READ_RETRY_DELAYS_MS[i]);
    }
  }
  throw lastErr;
}
