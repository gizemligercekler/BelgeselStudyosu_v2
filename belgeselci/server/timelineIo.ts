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

export interface PersistMotionBackdropInput {
  projectSlug: string;
  timelinePath: string;
  sceneId?: string;
  orderNumber?: number;
  motionSpec: Record<string, unknown>;
}

export interface PersistMotionBackdropResult {
  updated: boolean;
  sceneId?: string;
  orderNumber?: number;
  staleMotionBackdrop: boolean;
  previousBackdropPath: string | null;
  nextBackdropPath: string | null;
  backdropChanged: boolean;
}

function normalizeBackdropStr(val: unknown): string {
  return typeof val === 'string' ? val.trim().replace(/\\/g, '/') : '';
}

function extractBackdropFingerprint(motionSpec: unknown): {
  primaryPath: string | null;
  signature: string;
} {
  const spec =
    motionSpec && typeof motionSpec === 'object' ? (motionSpec as Record<string, unknown>) : {};
  const data =
    spec.data && typeof spec.data === 'object' ? (spec.data as Record<string, unknown>) : {};
  const imagePath = normalizeBackdropStr(data.imagePath || data.backgroundImage);
  const leftImagePath = normalizeBackdropStr(data.leftImagePath);
  const rightImagePath = normalizeBackdropStr(data.rightImagePath);
  const needsAiBackdrop = data.needsAiBackdrop === true ? '1' : '0';
  const primaryPath = imagePath || leftImagePath || rightImagePath || null;
  return {
    primaryPath,
    signature: `${imagePath}|${leftImagePath}|${rightImagePath}|${needsAiBackdrop}`,
  };
}

/**
 * v4.9.6: Atomically persists an animation (`motion_graphic` / `custom_html`) backdrop change
 * into `timeline.json` under the per-project mutex and immediately marks `staleMotionBackdrop: true`
 * whenever the backdrop changes so page reloads never lose the new image or forget stale status.
 */
export async function persistMotionBackdropChangeAtomic(
  input: PersistMotionBackdropInput
): Promise<PersistMotionBackdropResult> {
  const targetId = typeof input.sceneId === 'string' ? input.sceneId.trim() : '';
  const targetOrder =
    typeof input.orderNumber === 'number' && Number.isFinite(input.orderNumber)
      ? Math.round(input.orderNumber)
      : -1;

  return withProjectTimelineLock(input.projectSlug, async () => {
    const freshTimeline = await readJsonWithRetry<Record<string, unknown>>(input.timelinePath);
    const scenesArr = Array.isArray(freshTimeline.scenes)
      ? (freshTimeline.scenes as Array<Record<string, unknown>>)
      : [];

    let matchIdx = -1;
    if (targetId) {
      matchIdx = scenesArr.findIndex((sc) => sc && String(sc.id || '').trim() === targetId);
    }
    if (matchIdx < 0 && targetOrder > 0) {
      matchIdx = scenesArr.findIndex(
        (sc) => sc && Number(sc.orderNumber) === targetOrder
      );
    }
    if (matchIdx < 0) {
      return {
        updated: false,
        staleMotionBackdrop: false,
        previousBackdropPath: null,
        nextBackdropPath: null,
        backdropChanged: false,
      };
    }

    const sc = scenesArr[matchIdx];
    const prevSpec =
      sc.motionSpec && typeof sc.motionSpec === 'object'
        ? (sc.motionSpec as Record<string, unknown>)
        : {};
    const prevFp = extractBackdropFingerprint(prevSpec);

    const incomingSpec =
      input.motionSpec && typeof input.motionSpec === 'object' ? input.motionSpec : {};
    const incomingData =
      incomingSpec.data && typeof incomingSpec.data === 'object'
        ? (incomingSpec.data as Record<string, unknown>)
        : {};
    const prevData =
      prevSpec.data && typeof prevSpec.data === 'object'
        ? (prevSpec.data as Record<string, unknown>)
        : {};

    const mergedData: Record<string, unknown> = {
      ...prevData,
      ...incomingData,
    };
    // Explicitly remove cleared backdrop fields so stale aliases cannot linger
    for (const key of ['imagePath', 'leftImagePath', 'rightImagePath', 'backgroundImage']) {
      if (key in incomingData && !normalizeBackdropStr(incomingData[key])) {
        delete mergedData[key];
      }
    }
    if (incomingData.needsAiBackdrop === false) {
      delete mergedData.needsAiBackdrop;
    }

    const mergedSpec: Record<string, unknown> = {
      ...prevSpec,
      ...incomingSpec,
      ...(prevSpec.renderedPath && !incomingSpec.renderedPath
        ? { renderedPath: prevSpec.renderedPath }
        : {}),
      data: mergedData,
    };

    const nextFp = extractBackdropFingerprint(mergedSpec);
    const backdropChanged = prevFp.signature !== nextFp.signature;
    const hasExistingRenderedMp4 = Boolean(
      normalizeBackdropStr(mergedSpec.renderedPath) ||
        normalizeBackdropStr(sc.filename).toLowerCase().endsWith('.mp4')
    );
    const nextStale = Boolean(
      sc.staleMotionBackdrop === true || (backdropChanged && (hasExistingRenderedMp4 || true))
    );

    sc.motionSpec = mergedSpec;
    if (nextStale) {
      sc.staleMotionBackdrop = true;
    }

    await writeJsonFileAtomic(input.timelinePath, freshTimeline);

    return {
      updated: true,
      sceneId: typeof sc.id === 'string' ? sc.id : undefined,
      orderNumber: Number(sc.orderNumber) || undefined,
      staleMotionBackdrop: nextStale,
      previousBackdropPath: prevFp.primaryPath,
      nextBackdropPath: nextFp.primaryPath,
      backdropChanged,
    };
  });
}

