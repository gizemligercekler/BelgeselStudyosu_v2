/**
 * v5.2.13 — Sharp 2-Axis (`Horizontal + Vertical dHash`) + `8x8 RGB` Color-Shielded
 * 0-Quota Perceptual Visual & Trimmed-Video Duplicate Finder
 *
 * Detects visual twins that byte-level SHA-256 misses while eliminating false positives
 * from unrelated scenes that happen to share a similar left-to-right lighting layout:
 *  - Images (ONE fast FFmpeg invocation via 72x72 area-scaled RGB24 -> exact 9x8 gray,
 *    8x9 gray, and 8x8 RGB):
 *      * Full frame: `fullDHash` (<= 5) AND `fullVDHash` (<= 6) AND `fullRgbHex` MAD <= 26
 *      * Center 65% square: `centerDHash` (<= 4) AND `centerVDHash` (<= 5) AND `centerRgbHex` MAD <= 28
 *      * Center 65% rect: `centerRectDHash` (<= 4) AND `centerRectVDHash` (<= 5) AND `centerRectRgbHex` MAD <= 28
 *  - Videos: multi-frame 2-axis dHash + 8x8 RGB sampled across 8 normalized timestamps
 *    (`10%..92%`) with order-preserving 1-to-1 DP alignment (`hDist <= 6`, `vDist <= 7`,
 *    `rgbMad <= 30`, >= 3 matched frames or >= 2 for `<= 4`-frame clips, `avgDist <= 5.0`).
 *  - Persistent atomic cache: `media-library/visual_fingerprints.cache.json`
 *    (already git-ignored via `*.cache.json`) with `VISUAL_FINGERPRINT_CACHE_VERSION = 2`
 *    so stale v1 single-axis caches automatically require a fresh v2 scan.
 *  - Golden safety rule: NEVER deletes any file; strictly read-only analysis + cache write
 *    confined inside `mediaLibraryRoot`, excluding `_nano_banana_16_9_paket/`.
 */
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  computeDHashFromGray9x8,
  computeRgbMeanAbsDiff,
  computeVerticalDHashFromGray8x9,
  dHashHammingDistance,
} from '../mediaFingerprint.ts';
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../qualityAuditor.ts';
import { writeJsonFileAtomic } from '../timelineIo.ts';

export const VISUAL_FINGERPRINT_CACHE_FILENAME = 'visual_fingerprints.cache.json';
export const VISUAL_FINGERPRINT_CACHE_VERSION = 2;
export const VISUAL_FINGERPRINT_SCHEMA_VERSION = VISUAL_FINGERPRINT_CACHE_VERSION;
export const NANO_BANANA_PACK_EXCLUDED_DIR = '_nano_banana_16_9_paket';

export const VIDEO_SAMPLE_FRACTIONS = [0.1, 0.22, 0.34, 0.46, 0.58, 0.7, 0.82, 0.92] as const;

// v5.2.13 Strict 2-Axis + RGB Thresholds (0 False Positives)
export const IMAGE_FULL_DHASH_MAX_DIST = 5;
export const IMAGE_FULL_VDHASH_MAX_DIST = 6;
export const IMAGE_FULL_RGB_MAX_MAD = 26;

export const IMAGE_CENTER_DHASH_MAX_DIST = 4;
export const IMAGE_CENTER_VDHASH_MAX_DIST = 5;
export const IMAGE_CENTER_RGB_MAX_MAD = 28;

export const IMAGE_CENTER_RECT_DHASH_MAX_DIST = 4;
export const IMAGE_CENTER_RECT_VDHASH_MAX_DIST = 5;
export const IMAGE_CENTER_RECT_RGB_MAX_MAD = 28;

export const VIDEO_FRAME_DHASH_MAX_DIST = 6;
export const VIDEO_FRAME_VDHASH_MAX_DIST = 7;
export const VIDEO_FRAME_RGB_MAX_MAD = 30;
export const VIDEO_FRAME_AVG_MAX_DIST = 5.0;

// 72 = lcm(9, 8): ONE 72x72 area-scaled RGB24 frame yields exact 9x8 gray, 8x9 gray, and 8x8 RGB
const SAMPLE_GRID_DIM = 72;
const SAMPLE_FRAME_RGB_BYTES = SAMPLE_GRID_DIM * SAMPLE_GRID_DIM * 3; // 15,552 bytes

export type VisualMatchReason =
  | 'Görsel İkiz (Format/Boyut)'
  | '16:9 Genişletilmiş / Kırpılmış İkiz'
  | 'Kesilmiş Video İkizi';

export interface VisualFingerprintEntry {
  relPath: string;
  mediaKind: 'image' | 'video';
  sizeBytes: number;
  mtimeMs: number;
  width?: number;
  height?: number;
  durationSec?: number | null;
  fullDHash?: string | null;
  fullVDHash?: string | null;
  fullRgbHex?: string | null;
  centerDHash?: string | null;
  centerVDHash?: string | null;
  centerRgbHex?: string | null;
  centerRectDHash?: string | null;
  centerRectVDHash?: string | null;
  centerRectRgbHex?: string | null;
  frameDHashes?: string[];
  frameVDHashes?: string[];
  frameRgbHexes?: string[];
  computedAt: string;
}

export interface VisualFingerprintCacheDoc {
  schemaVersion: number;
  updatedAt: string;
  entries: Record<string, VisualFingerprintEntry>;
  dismissedPairs?: string[];
  cachedFingerprint?: string;
  cachedGroups?: VisualSimilarityGroup[];
  cachedAnnotations?: Record<string, VisualSimilarityAnnotation>;
}

export interface VisualSimilarityAnnotation {
  visualSimilarGroupId: string;
  visualSimilarityPct: number;
  visualMatchReason: VisualMatchReason;
}

export interface VisualSimilarityGroup {
  groupId: string;
  mediaKind: 'image' | 'video';
  similarityPct: number;
  matchReason: VisualMatchReason;
  memberRelPaths: string[];
}

export interface VisualComparableItem {
  relPath: string;
  mediaKind: 'image' | 'video';
  sha256?: string;
  sizeBytes: number;
  mtimeMs: number;
  width?: number;
  height?: number;
  durationSec?: number | null;
}

export interface ScanVisualDuplicatesOptions {
  mediaLibraryRoot: string;
  shaByRelPath?: Map<string, string>;
  maxItems?: number;
  forceRescan?: boolean;
  signal?: AbortSignal;
  ffmpegBin?: string;
  ffprobeBin?: string;
}

export interface ScanVisualDuplicatesResult {
  ok: true;
  totalMediaCount: number;
  cachedCount: number;
  computedNow: number;
  failedCount: number;
  remainingToCompute: number;
  done: boolean;
  aborted: boolean;
  cacheFilePath: string;
  groups: VisualSimilarityGroup[];
  similarItemCount: number;
  annotationsByRelPath: Record<string, VisualSimilarityAnnotation>;
}

export interface ImageVisualFingerprint {
  fullDHash: string | null;
  fullVDHash: string | null;
  fullRgbHex: string | null;
  centerDHash: string | null;
  centerVDHash: string | null;
  centerRgbHex: string | null;
  centerRectDHash: string | null;
  centerRectVDHash: string | null;
  centerRectRgbHex: string | null;
}

export interface VideoVisualFingerprint {
  frameDHashes: string[];
  frameVDHashes: string[];
  frameRgbHexes: string[];
  durationSec: number | null;
  width: number;
  height: number;
}

export interface CompareVideoFramesOptions {
  maxHamming?: number;
  vHashesA?: string[];
  vHashesB?: string[];
  maxVHamming?: number;
  rgbHexesA?: string[];
  rgbHexesB?: string[];
  maxRgbMad?: number;
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.m4v', '.mkv']);
const SKIP_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  '_trash',
  '__pycache__',
  '.cache',
  NANO_BANANA_PACK_EXCLUDED_DIR,
]);

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function getRealRoot(rootDir: string): string {
  const abs = path.resolve(rootDir);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

function resolveInsideRoot(
  rootReal: string,
  candidate: string
): { safe: true; absPath: string; relPath: string } | { safe: false } {
  const raw = String(candidate || '').trim();
  if (!raw || raw.includes('\0')) return { safe: false };
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootReal, raw);
  if (abs === rootReal || !abs.startsWith(rootReal + path.sep)) {
    return { safe: false };
  }
  const relPath = toPosix(path.relative(rootReal, abs));
  if (!relPath || relPath.startsWith('..') || path.isAbsolute(relPath)) {
    return { safe: false };
  }
  return { safe: true, absPath: abs, relPath };
}

function scanMediaFilesForVisualSimilarity(rootReal: string): Array<{
  absPath: string;
  relPath: string;
  mediaKind: 'image' | 'video';
  sizeBytes: number;
  mtimeMs: number;
}> {
  const results: Array<{
    absPath: string;
    relPath: string;
    mediaKind: 'image' | 'video';
    sizeBytes: number;
    mtimeMs: number;
  }> = [];
  if (!fs.existsSync(rootReal)) return results;

  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      if (SKIP_DIR_NAMES.has(ent.name.toLowerCase())) continue;
      if (ent.isSymbolicLink()) continue;
      const fullPath = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(fullPath, depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      const mediaKind: 'image' | 'video' | null = IMAGE_EXTS.has(ext)
        ? 'image'
        : VIDEO_EXTS.has(ext)
          ? 'video'
          : null;
      if (!mediaKind) continue;
      try {
        const st = fs.statSync(fullPath);
        if (st.size <= 0) continue;
        const relPath = toPosix(path.relative(rootReal, fullPath));
        results.push({
          absPath: fullPath,
          relPath,
          mediaKind,
          sizeBytes: st.size,
          mtimeMs: Math.round(st.mtimeMs),
        });
      } catch {
        // Ignore unreadable file
      }
    }
  };

  walk(rootReal, 0);
  results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return results;
}

function makeCacheKey(relPath: string): string {
  return toPosix(relPath).toLowerCase();
}

/**
 * v5.2.14: Canonical alphabetically-ordered key for an unordered media pair (`relPathA || relPathB`).
 */
export function makeCanonicalPairKey(relPathA: string, relPathB: string): string {
  const a = toPosix(String(relPathA || '').trim()).toLowerCase();
  const b = toPosix(String(relPathB || '').trim()).toLowerCase();
  if (!a || !b || a === b) return '';
  return a < b ? `${a}||${b}` : `${b}||${a}`;
}

function normalizeDismissedPairsList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const parts = item.split('||');
    if (parts.length !== 2) continue;
    const key = makeCanonicalPairKey(parts[0], parts[1]);
    if (key) unique.add(key);
  }
  return Array.from(unique).sort((a, b) => a.localeCompare(b));
}

export function isVisualFingerprintEntryFresh(
  entry: VisualFingerprintEntry | undefined,
  sizeBytes: number,
  mtimeMs: number,
  mediaKind: 'image' | 'video'
): entry is VisualFingerprintEntry {
  if (!entry) return false;
  if (entry.mediaKind !== mediaKind) return false;
  if (entry.sizeBytes !== sizeBytes) return false;
  if (Math.abs(entry.mtimeMs - mtimeMs) > 2) return false;
  if (mediaKind === 'image') {
    // v5.2.13: require v2 2-axis + 8x8 RGB fields to be present (null allowed for corrupt/low-contrast files)
    if (entry.fullVDHash === undefined || entry.fullRgbHex === undefined) {
      return false;
    }
  } else {
    if (
      !Array.isArray(entry.frameDHashes) ||
      !Array.isArray(entry.frameVDHashes) ||
      !Array.isArray(entry.frameRgbHexes)
    ) {
      return false;
    }
  }
  return true;
}

export function getVisualFingerprintCachePath(mediaLibraryRoot: string): string {
  const rootReal = getRealRoot(mediaLibraryRoot);
  return path.join(rootReal, VISUAL_FINGERPRINT_CACHE_FILENAME);
}

export function readVisualFingerprintCacheSync(
  mediaLibraryRoot: string
): VisualFingerprintCacheDoc {
  const cachePath = getVisualFingerprintCachePath(mediaLibraryRoot);
  if (!fs.existsSync(cachePath)) {
    return {
      schemaVersion: VISUAL_FINGERPRINT_CACHE_VERSION,
      updatedAt: '',
      entries: {},
      dismissedPairs: [],
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as Partial<VisualFingerprintCacheDoc>;
    const dismissedPairs = normalizeDismissedPairsList(raw?.dismissedPairs);
    if (
      raw &&
      raw.schemaVersion === VISUAL_FINGERPRINT_CACHE_VERSION &&
      raw.entries &&
      typeof raw.entries === 'object'
    ) {
      const hasCachedGroups =
        typeof raw.cachedFingerprint === 'string' &&
        raw.cachedFingerprint.length > 0 &&
        Array.isArray(raw.cachedGroups) &&
        raw.cachedAnnotations &&
        typeof raw.cachedAnnotations === 'object';
      return {
        schemaVersion: VISUAL_FINGERPRINT_CACHE_VERSION,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
        entries: raw.entries as Record<string, VisualFingerprintEntry>,
        dismissedPairs,
        ...(hasCachedGroups
          ? {
              cachedFingerprint: raw.cachedFingerprint,
              cachedGroups: raw.cachedGroups,
              cachedAnnotations: raw.cachedAnnotations,
            }
          : {}),
      };
    }
    return {
      schemaVersion: VISUAL_FINGERPRINT_CACHE_VERSION,
      updatedAt: '',
      entries: {},
      dismissedPairs,
    };
  } catch {
    // Corrupted or older schemaVersion cache -> rebuild cleanly with v5.2.13 2-axis + RGB signatures
  }
  return {
    schemaVersion: VISUAL_FINGERPRINT_CACHE_VERSION,
    updatedAt: '',
    entries: {},
    dismissedPairs: [],
  };
}

interface CachedVisualSimilarityPayload {
  cachedFingerprint: string;
  cachedGroups: VisualSimilarityGroup[];
  cachedAnnotations: Record<string, VisualSimilarityAnnotation>;
}

async function writeVisualFingerprintCacheAtomic(
  mediaLibraryRoot: string,
  entries: Record<string, VisualFingerprintEntry>,
  dismissedPairs?: string[],
  cachedResult?: CachedVisualSimilarityPayload
): Promise<string> {
  const rootReal = getRealRoot(mediaLibraryRoot);
  const cachePath = path.join(rootReal, VISUAL_FINGERPRINT_CACHE_FILENAME);
  const check = resolveInsideRoot(rootReal, cachePath);
  if (!check.safe) {
    throw new Error('Görsel parmak izi önbellek yolu arşiv kök klasörü dışına taşamaz.');
  }
  const normalizedDismissed = normalizeDismissedPairsList(dismissedPairs);
  const doc: VisualFingerprintCacheDoc = {
    schemaVersion: VISUAL_FINGERPRINT_CACHE_VERSION,
    updatedAt: new Date().toISOString(),
    entries,
    ...(normalizedDismissed.length > 0 ? { dismissedPairs: normalizedDismissed } : {}),
    ...(cachedResult
      ? {
          cachedFingerprint: cachedResult.cachedFingerprint,
          cachedGroups: cachedResult.cachedGroups,
          cachedAnnotations: cachedResult.cachedAnnotations,
        }
      : {}),
  };
  await writeJsonFileAtomic(check.absPath, doc);
  return check.absPath;
}

/**
 * v5.2.15: Persists precomputed visual similarity groups/annotations into
 * `visual_fingerprints.cache.json` so subsequent `listArchiveItems` calls skip O(N^2) work.
 */
export async function persistVisualSimilarityGroupsCache(
  mediaLibraryRoot: string,
  cacheDoc: VisualFingerprintCacheDoc,
  cachedResult: CachedVisualSimilarityPayload
): Promise<string> {
  return writeVisualFingerprintCacheAtomic(
    mediaLibraryRoot,
    cacheDoc.entries,
    cacheDoc.dismissedPairs,
    cachedResult
  );
}

/**
 * v5.2.14: Permanently dismisses all unordered pairs among the supplied archive relative paths
 * inside `media-library/visual_fingerprints.cache.json` (`dismissedPairs`).
 * Strictly confined inside `mediaLibraryRoot`.
 */
export async function dismissVisualSimilarityPairs(options: {
  mediaLibraryRoot: string;
  relPaths: string[];
}): Promise<{
  ok: true;
  addedPairCount: number;
  dismissedPairCount: number;
  addedPairs: string[];
  cacheFilePath: string;
}> {
  const rootReal = getRealRoot(options.mediaLibraryRoot);
  await fsp.mkdir(rootReal, { recursive: true });

  const safeRelPaths: string[] = [];
  const seenRel = new Set<string>();
  for (const raw of options.relPaths || []) {
    const check = resolveInsideRoot(rootReal, raw);
    if (!check.safe) continue;
    const key = makeCacheKey(check.relPath);
    if (!seenRel.has(key)) {
      seenRel.add(key);
      safeRelPaths.push(check.relPath);
    }
  }

  const cacheDoc = readVisualFingerprintCacheSync(rootReal);
  const dismissedSet = new Set<string>(normalizeDismissedPairsList(cacheDoc.dismissedPairs));
  const addedPairs: string[] = [];

  for (let i = 0; i < safeRelPaths.length; i += 1) {
    for (let j = i + 1; j < safeRelPaths.length; j += 1) {
      const pairKey = makeCanonicalPairKey(safeRelPaths[i], safeRelPaths[j]);
      if (!pairKey) continue;
      if (!dismissedSet.has(pairKey)) {
        dismissedSet.add(pairKey);
        addedPairs.push(pairKey);
      }
    }
  }

  const nextDismissed = Array.from(dismissedSet).sort((a, b) => a.localeCompare(b));
  const cacheFilePath = await writeVisualFingerprintCacheAtomic(
    rootReal,
    cacheDoc.entries,
    nextDismissed
  );

  return {
    ok: true,
    addedPairCount: addedPairs.length,
    dismissedPairCount: nextDismissed.length,
    addedPairs,
    cacheFilePath,
  };
}

function runFfmpegStdoutBytes(
  ffmpegBin: string,
  args: string[],
  timeoutMs: number,
  maxBytes: number,
  minBytes = SAMPLE_FRAME_RGB_BYTES,
  signal?: AbortSignal
): Promise<Buffer | null> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(null);
      return;
    }

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(ffmpegBin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
    } catch {
      resolve(null);
      return;
    }

    let settled = false;
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    const cleanupAndResolve = (result: Buffer | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const killChild = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    };

    const onAbort = () => {
      killChild();
      cleanupAndResolve(null);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      killChild();
      cleanupAndResolve(null);
    }, Math.max(1500, timeoutMs));

    child.stdout?.on('data', (chunk: Buffer) => {
      if (totalBytes >= maxBytes) return;
      const take = Math.min(chunk.length, maxBytes - totalBytes);
      chunks.push(take === chunk.length ? chunk : chunk.subarray(0, take));
      totalBytes += take;
    });

    // Always drain stderr to prevent Windows pipe buffer deadlock
    child.stderr?.on('data', () => {
      // intentionally drained
    });

    child.on('error', () => {
      cleanupAndResolve(null);
    });

    child.on('close', (code) => {
      if (code === 0 && totalBytes >= minBytes) {
        cleanupAndResolve(Buffer.concat(chunks, totalBytes));
      } else {
        cleanupAndResolve(null);
      }
    });
  });
}

function probeVideoMeta(
  ffprobeBin: string,
  absPath: string,
  signal?: AbortSignal
): Promise<{ durationSec: number | null; width: number; height: number }> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ durationSec: null, width: 0, height: 0 });
      return;
    }
    execFile(
      ffprobeBin,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'format=duration:stream=width,height,duration',
        '-of',
        'json',
        absPath,
      ],
      {
        timeout: 12_000,
        windowsHide: true,
        maxBuffer: 512 * 1024,
        signal,
      },
      (err, stdout) => {
        if (err || !stdout) {
          resolve({ durationSec: null, width: 0, height: 0 });
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout)) as {
            format?: { duration?: string | number };
            streams?: Array<{ width?: number; height?: number; duration?: string | number }>;
          };
          const stream = Array.isArray(parsed.streams) ? parsed.streams[0] : undefined;
          const durRaw = parsed.format?.duration ?? stream?.duration;
          const durNum = Number.parseFloat(String(durRaw ?? ''));
          const durationSec = Number.isFinite(durNum) && durNum > 0 ? Number(durNum.toFixed(3)) : null;
          const width = Number.isFinite(Number(stream?.width)) ? Number(stream?.width) : 0;
          const height = Number.isFinite(Number(stream?.height)) ? Number(stream?.height) : 0;
          resolve({ durationSec, width, height });
        } catch {
          resolve({ durationSec: null, width: 0, height: 0 });
        }
      }
    );
  });
}

/**
 * Computes exact horizontal `9x8` dHash, vertical `8x9` vDHash, and `8x8` RGB (384-char hex)
 * from a single `72x72` area-scaled RGB24 frame (`72 = lcm(9, 8)` -> integer block averaging).
 */
function extractDualAxisAndRgbFromFrame72(rgb72x72: Uint8Array): {
  hDHash: string | null;
  vDHash: string | null;
  rgbHex: string | null;
} {
  if (rgb72x72.length < SAMPLE_FRAME_RGB_BYTES) {
    return { hDHash: null, vDHash: null, rgbHex: null };
  }

  // Precompute BT.601 luma plane (72x72) once for exact horizontal 9x8 & vertical 8x9 averages
  const luma = new Float32Array(SAMPLE_GRID_DIM * SAMPLE_GRID_DIM);
  for (let i = 0, p = 0; i < luma.length; i += 1, p += 3) {
    luma[i] = 0.299 * rgb72x72[p] + 0.587 * rgb72x72[p + 1] + 0.114 * rgb72x72[p + 2];
  }

  // 1) Horizontal 9x8 grayscale (each cell = 8 cols x 9 rows = 72 pixels)
  const gray9x8 = new Uint8Array(72);
  for (let row = 0; row < 8; row += 1) {
    const y0 = row * 9;
    for (let col = 0; col < 9; col += 1) {
      const x0 = col * 8;
      let sum = 0;
      for (let dy = 0; dy < 9; dy += 1) {
        const base = (y0 + dy) * SAMPLE_GRID_DIM + x0;
        for (let dx = 0; dx < 8; dx += 1) {
          sum += luma[base + dx];
        }
      }
      gray9x8[row * 9 + col] = Math.min(255, Math.max(0, Math.round(sum / 72)));
    }
  }

  // 2) Vertical 8x9 grayscale (each cell = 9 cols x 8 rows = 72 pixels)
  const gray8x9 = new Uint8Array(72);
  for (let row = 0; row < 9; row += 1) {
    const y0 = row * 8;
    for (let col = 0; col < 8; col += 1) {
      const x0 = col * 9;
      let sum = 0;
      for (let dy = 0; dy < 8; dy += 1) {
        const base = (y0 + dy) * SAMPLE_GRID_DIM + x0;
        for (let dx = 0; dx < 9; dx += 1) {
          sum += luma[base + dx];
        }
      }
      gray8x9[row * 8 + col] = Math.min(255, Math.max(0, Math.round(sum / 72)));
    }
  }

  // 3) 8x8 RGB color grid (each cell = 9 cols x 9 rows = 81 pixels -> 192 bytes)
  const rgb8x8 = Buffer.allocUnsafe(192);
  let outIdx = 0;
  for (let row = 0; row < 8; row += 1) {
    const y0 = row * 9;
    for (let col = 0; col < 8; col += 1) {
      const x0 = col * 9;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      for (let dy = 0; dy < 9; dy += 1) {
        const rowBase = ((y0 + dy) * SAMPLE_GRID_DIM + x0) * 3;
        for (let dx = 0; dx < 9; dx += 1) {
          const px = rowBase + dx * 3;
          sumR += rgb72x72[px];
          sumG += rgb72x72[px + 1];
          sumB += rgb72x72[px + 2];
        }
      }
      rgb8x8[outIdx++] = Math.min(255, Math.max(0, Math.round(sumR / 81)));
      rgb8x8[outIdx++] = Math.min(255, Math.max(0, Math.round(sumG / 81)));
      rgb8x8[outIdx++] = Math.min(255, Math.max(0, Math.round(sumB / 81)));
    }
  }

  return {
    hDHash: computeDHashFromGray9x8(gray9x8),
    vDHash: computeVerticalDHashFromGray8x9(gray8x9),
    rgbHex: rgb8x8.toString('hex'),
  };
}

/**
 * Extracts full-frame + center-square (65% of min dim) + center-rect (65% W x 65% H)
 * horizontal dHash + vertical vDHash + 8x8 RGB signatures in ONE fast FFmpeg invocation.
 */
export async function computeImageVisualFingerprint(
  absPath: string,
  options?: { ffmpegBin?: string; signal?: AbortSignal }
): Promise<ImageVisualFingerprint | null> {
  const ffmpegBin = options?.ffmpegBin || resolveFfmpegBinary();
  const filterComplex =
    'split=3[a][b][c];' +
    `[a]scale=${SAMPLE_GRID_DIM}:${SAMPLE_GRID_DIM}:flags=area,setsar=1,format=rgb24[out1];` +
    `[b]crop=max(2\\,min(iw\\,ih)*0.65):max(2\\,min(iw\\,ih)*0.65):(iw-ow)/2:(ih-oh)/2,scale=${SAMPLE_GRID_DIM}:${SAMPLE_GRID_DIM}:flags=area,setsar=1,format=rgb24[out2];` +
    `[c]crop=max(2\\,iw*0.65):max(2\\,ih*0.65):(iw-ow)/2:(ih-oh)/2,scale=${SAMPLE_GRID_DIM}:${SAMPLE_GRID_DIM}:flags=area,setsar=1,format=rgb24[out3];` +
    '[out1][out2][out3]concat=n=3:v=1:a=0';

  const buf = await runFfmpegStdoutBytes(
    ffmpegBin,
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      absPath,
      '-filter_complex',
      filterComplex,
      '-vsync',
      '0',
      '-an',
      '-sn',
      '-dn',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    12_000,
    SAMPLE_FRAME_RGB_BYTES * 4,
    SAMPLE_FRAME_RGB_BYTES,
    options?.signal
  );

  if (!buf || buf.length < SAMPLE_FRAME_RGB_BYTES) {
    return null;
  }

  const full = extractDualAxisAndRgbFromFrame72(buf.subarray(0, SAMPLE_FRAME_RGB_BYTES));
  const center =
    buf.length >= SAMPLE_FRAME_RGB_BYTES * 2
      ? extractDualAxisAndRgbFromFrame72(
          buf.subarray(SAMPLE_FRAME_RGB_BYTES, SAMPLE_FRAME_RGB_BYTES * 2)
        )
      : { hDHash: null, vDHash: null, rgbHex: null };
  const centerRect =
    buf.length >= SAMPLE_FRAME_RGB_BYTES * 3
      ? extractDualAxisAndRgbFromFrame72(
          buf.subarray(SAMPLE_FRAME_RGB_BYTES * 2, SAMPLE_FRAME_RGB_BYTES * 3)
        )
      : { hDHash: null, vDHash: null, rgbHex: null };

  return {
    fullDHash: full.hDHash,
    fullVDHash: full.vDHash,
    fullRgbHex: full.rgbHex,
    centerDHash: center.hDHash,
    centerVDHash: center.vDHash,
    centerRgbHex: center.rgbHex,
    centerRectDHash: centerRect.hDHash,
    centerRectVDHash: centerRect.vDHash,
    centerRectRgbHex: centerRect.rgbHex,
  };
}

/**
 * Samples 7–8 evenly spaced frames across a video (`10%..92%`) in a single fast
 * multi-seek FFmpeg invocation and returns aligned horizontal dHash, vertical vDHash,
 * and 8x8 RGB hex signatures.
 */
export async function computeVideoVisualFingerprint(
  absPath: string,
  options?: { ffmpegBin?: string; ffprobeBin?: string; signal?: AbortSignal }
): Promise<VideoVisualFingerprint | null> {
  const ffmpegBin = options?.ffmpegBin || resolveFfmpegBinary();
  const ffprobeBin = options?.ffprobeBin || resolveFfprobeBinary();

  const meta = await probeVideoMeta(ffprobeBin, absPath, options?.signal);
  if (options?.signal?.aborted) return null;

  const durationSec = meta.durationSec;
  let timestamps: number[];
  if (durationSec !== null && durationSec >= 0.4) {
    const safeMaxT = Math.max(0.05, durationSec - 0.08);
    const seen = new Set<string>();
    timestamps = [];
    for (const frac of VIDEO_SAMPLE_FRACTIONS) {
      const t = Number(Math.max(0.02, Math.min(safeMaxT, durationSec * frac)).toFixed(3));
      const key = t.toFixed(2);
      if (!seen.has(key)) {
        seen.add(key);
        timestamps.push(t);
      }
    }
  } else {
    timestamps = [0.0, 0.25, 0.5];
  }

  const args: string[] = ['-nostdin', '-hide_banner', '-loglevel', 'error'];
  for (const t of timestamps) {
    if (t > 0) {
      args.push('-ss', String(t));
    }
    args.push('-i', absPath);
  }

  const filterParts: string[] = [];
  const concatInputs: string[] = [];
  for (let i = 0; i < timestamps.length; i += 1) {
    filterParts.push(
      `[${i}:v]trim=end_frame=1,setpts=PTS-STARTPTS,scale=${SAMPLE_GRID_DIM}:${SAMPLE_GRID_DIM}:flags=area,setsar=1,format=rgb24[v${i}]`
    );
    concatInputs.push(`[v${i}]`);
  }
  const filterComplex =
    timestamps.length > 1
      ? `${filterParts.join(';')};${concatInputs.join('')}concat=n=${timestamps.length}:v=1:a=0`
      : `${filterParts[0]}`;

  args.push(
    '-filter_complex',
    filterComplex,
    '-vsync',
    '0',
    '-an',
    '-sn',
    '-dn',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1'
  );

  let raw = await runFfmpegStdoutBytes(
    ffmpegBin,
    args,
    25_000,
    SAMPLE_FRAME_RGB_BYTES * (timestamps.length + 2),
    SAMPLE_FRAME_RGB_BYTES,
    options?.signal
  );

  // Fallback for quirky containers where multi-seek concat fails: single-pass fps sampling
  if (!raw || raw.length < SAMPLE_FRAME_RGB_BYTES) {
    const targetFps =
      durationSec && durationSec > 0.5
        ? Math.max(0.1, Math.min(8, Number((8 / durationSec).toFixed(3))))
        : 2;
    raw = await runFfmpegStdoutBytes(
      ffmpegBin,
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        absPath,
        '-vf',
        `fps=${targetFps},scale=${SAMPLE_GRID_DIM}:${SAMPLE_GRID_DIM}:flags=area,setsar=1,format=rgb24`,
        '-frames:v',
        '8',
        '-an',
        '-sn',
        '-dn',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        'pipe:1',
      ],
      25_000,
      SAMPLE_FRAME_RGB_BYTES * 10,
      SAMPLE_FRAME_RGB_BYTES,
      options?.signal
    );
  }

  if (!raw || raw.length < SAMPLE_FRAME_RGB_BYTES) {
    return null;
  }

  const frameCount = Math.floor(raw.length / SAMPLE_FRAME_RGB_BYTES);
  const frameDHashes: string[] = [];
  const frameVDHashes: string[] = [];
  const frameRgbHexes: string[] = [];
  for (let f = 0; f < frameCount; f += 1) {
    const slice = raw.subarray(f * SAMPLE_FRAME_RGB_BYTES, (f + 1) * SAMPLE_FRAME_RGB_BYTES);
    const sig = extractDualAxisAndRgbFromFrame72(slice);
    if (sig.hDHash) {
      frameDHashes.push(sig.hDHash);
      frameVDHashes.push(sig.vDHash ?? '');
      frameRgbHexes.push(sig.rgbHex ?? '');
    }
  }

  return {
    frameDHashes,
    frameVDHashes,
    frameRgbHexes,
    durationSec,
    width: meta.width,
    height: meta.height,
  };
}

function isNearStaticFrameSequence(hashes: string[]): boolean {
  if (hashes.length <= 1) return true;
  const first = hashes[0];
  let maxSpread = 0;
  for (let i = 1; i < hashes.length; i += 1) {
    const d = dHashHammingDistance(first, hashes[i]);
    if (d > maxSpread) maxSpread = d;
  }
  return maxSpread <= 2;
}

/**
 * Compares two video frame signature arrays using order-preserving 1-to-1 DP alignment.
 * v5.2.13: tightens horizontal dHash (`<= 6`), enforces optional vertical `vDHash <= 7` and
 * `8x8 RGB MAD <= 30`, requires >= 3 matched frames (>= 2 for `<= 4`-frame short clips),
 * and `avgDistance <= 5.0` to eliminate unrelated dark-video collisions.
 */
export function compareVideoFrameDHashes(
  hashesA: string[],
  hashesB: string[],
  maxHammingOrOptions: number | CompareVideoFramesOptions = VIDEO_FRAME_DHASH_MAX_DIST
): {
  isMatch: boolean;
  matchedFrames: number;
  overlapRatio: number;
  avgDistance: number;
  similarityPct: number;
} {
  const opts: CompareVideoFramesOptions =
    typeof maxHammingOrOptions === 'number'
      ? { maxHamming: maxHammingOrOptions }
      : maxHammingOrOptions || {};
  const maxHamming = opts.maxHamming ?? VIDEO_FRAME_DHASH_MAX_DIST;
  const maxVHamming = opts.maxVHamming ?? VIDEO_FRAME_VDHASH_MAX_DIST;
  const maxRgbMad = opts.maxRgbMad ?? VIDEO_FRAME_RGB_MAX_MAD;
  const vHashesA = opts.vHashesA;
  const vHashesB = opts.vHashesB;
  const rgbHexesA = opts.rgbHexesA;
  const rgbHexesB = opts.rgbHexesB;

  const m = hashesA.length;
  const n = hashesB.length;
  if (m === 0 || n === 0) {
    return { isMatch: false, matchedFrames: 0, overlapRatio: 0, avgDistance: 64, similarityPct: 0 };
  }

  const staticPair = isNearStaticFrameSequence(hashesA) || isNearStaticFrameSequence(hashesB);
  const effectiveMaxDist = staticPair ? Math.min(5, maxHamming) : maxHamming;

  // Order-preserving 1-to-1 DP: maximize matched frame count, minimize total Hamming distance
  const dpCount: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  const dpDist: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      // Option 1: skip A[i-1]
      let bestC = dpCount[i - 1][j];
      let bestD = dpDist[i - 1][j];

      // Option 2: skip B[j-1]
      if (
        dpCount[i][j - 1] > bestC ||
        (dpCount[i][j - 1] === bestC && dpDist[i][j - 1] < bestD)
      ) {
        bestC = dpCount[i][j - 1];
        bestD = dpDist[i][j - 1];
      }

      // Option 3: match A[i-1] with B[j-1] if within horizontal + vertical + RGB thresholds
      const d = dHashHammingDistance(hashesA[i - 1], hashesB[j - 1]);
      let frameEligible = d <= effectiveMaxDist;

      if (frameEligible && vHashesA && vHashesB) {
        const vA = vHashesA[i - 1];
        const vB = vHashesB[j - 1];
        if (vA && vB) {
          if (dHashHammingDistance(vA, vB) > maxVHamming) {
            frameEligible = false;
          }
        }
      }

      if (frameEligible && rgbHexesA && rgbHexesB) {
        const rA = rgbHexesA[i - 1];
        const rB = rgbHexesB[j - 1];
        if (rA && rB) {
          if (computeRgbMeanAbsDiff(rA, rB) > maxRgbMad) {
            frameEligible = false;
          }
        }
      }

      if (frameEligible) {
        const candC = dpCount[i - 1][j - 1] + 1;
        const candD = dpDist[i - 1][j - 1] + d;
        if (candC > bestC || (candC === bestC && candD < bestD)) {
          bestC = candC;
          bestD = candD;
        }
      }

      dpCount[i][j] = bestC;
      dpDist[i][j] = bestD;
    }
  }

  const matchedFrames = dpCount[m][n];
  if (matchedFrames === 0) {
    return { isMatch: false, matchedFrames: 0, overlapRatio: 0, avgDistance: 64, similarityPct: 0 };
  }

  const minLen = Math.min(m, n);
  const overlapRatio = matchedFrames / minLen;
  const avgDistance = dpDist[m][n] / matchedFrames;

  const baseMinMatches = minLen <= 4 ? 2 : 3;
  const requiredMatches = staticPair
    ? Math.max(baseMinMatches, Math.ceil(minLen * 0.5))
    : baseMinMatches;
  const isMatch = matchedFrames >= requiredMatches && avgDistance <= VIDEO_FRAME_AVG_MAX_DIST;

  const similarityPct = Math.max(0, Math.min(100, Math.round(((64 - avgDistance) / 64) * 100)));
  return {
    isMatch,
    matchedFrames,
    overlapRatio: Number(overlapRatio.toFixed(3)),
    avgDistance: Number(avgDistance.toFixed(2)),
    similarityPct,
  };
}

export interface ImageVisualComparisonResult {
  isMatch: boolean;
  similarityPct: number;
  matchReason: VisualMatchReason | null;
  distance: number;
  hDist: number;
  vDist: number;
  rgbMad: number;
  matchedAxis: 'full' | 'center' | 'centerRect' | null;
}

/**
 * Compares two image fingerprints using strict v5.2.13 2-axis (`hDHash + vDHash`) + `8x8 RGB` rules:
 *  - Full frame: `hDist <= 5` AND `vDist <= 6` AND `rgbMad <= 26`
 *  - Center 65% square: `hDist <= 4` AND `vDist <= 5` AND `rgbMad <= 28`
 *  - Center 65% rect: `hDist <= 4` AND `vDist <= 5` AND `rgbMad <= 28`
 */
export function compareImageVisualFingerprints(
  fpA: Pick<
    VisualFingerprintEntry,
    | 'fullDHash'
    | 'fullVDHash'
    | 'fullRgbHex'
    | 'centerDHash'
    | 'centerVDHash'
    | 'centerRgbHex'
    | 'centerRectDHash'
    | 'centerRectVDHash'
    | 'centerRectRgbHex'
    | 'width'
    | 'height'
  >,
  fpB: Pick<
    VisualFingerprintEntry,
    | 'fullDHash'
    | 'fullVDHash'
    | 'fullRgbHex'
    | 'centerDHash'
    | 'centerVDHash'
    | 'centerRgbHex'
    | 'centerRectDHash'
    | 'centerRectVDHash'
    | 'centerRectRgbHex'
    | 'width'
    | 'height'
  >,
  dimsA?: { width?: number; height?: number },
  dimsB?: { width?: number; height?: number }
): ImageVisualComparisonResult {
  const fullHDist =
    fpA.fullDHash && fpB.fullDHash ? dHashHammingDistance(fpA.fullDHash, fpB.fullDHash) : 64;
  const fullVDist =
    fpA.fullVDHash && fpB.fullVDHash ? dHashHammingDistance(fpA.fullVDHash, fpB.fullVDHash) : 64;
  const fullRgbMad = computeRgbMeanAbsDiff(fpA.fullRgbHex, fpB.fullRgbHex);

  const centerHDist =
    fpA.centerDHash && fpB.centerDHash
      ? dHashHammingDistance(fpA.centerDHash, fpB.centerDHash)
      : 64;
  const centerVDist =
    fpA.centerVDHash && fpB.centerVDHash
      ? dHashHammingDistance(fpA.centerVDHash, fpB.centerVDHash)
      : 64;
  const centerRgbMad = computeRgbMeanAbsDiff(fpA.centerRgbHex, fpB.centerRgbHex);

  const centerRectHDist =
    fpA.centerRectDHash && fpB.centerRectDHash
      ? dHashHammingDistance(fpA.centerRectDHash, fpB.centerRectDHash)
      : 64;
  const centerRectVDist =
    fpA.centerRectVDHash && fpB.centerRectVDHash
      ? dHashHammingDistance(fpA.centerRectVDHash, fpB.centerRectVDHash)
      : 64;
  const centerRectRgbMad = computeRgbMeanAbsDiff(fpA.centerRectRgbHex, fpB.centerRectRgbHex);

  const wA = dimsA?.width || fpA.width || 0;
  const hA = dimsA?.height || fpA.height || 0;
  const wB = dimsB?.width || fpB.width || 0;
  const hB = dimsB?.height || fpB.height || 0;
  const aspectDiff =
    wA > 0 && hA > 0 && wB > 0 && hB > 0 ? Math.abs(wA / hA - wB / hB) : 0;

  if (
    fullHDist <= IMAGE_FULL_DHASH_MAX_DIST &&
    fullVDist <= IMAGE_FULL_VDHASH_MAX_DIST &&
    fullRgbMad <= IMAGE_FULL_RGB_MAX_MAD
  ) {
    const similarityPct = Math.max(
      0,
      Math.min(100, Math.round(((128 - (fullHDist + fullVDist)) / 128) * 100))
    );
    const matchReason: VisualMatchReason =
      aspectDiff > 0.22
        ? '16:9 Genişletilmiş / Kırpılmış İkiz'
        : 'Görsel İkiz (Format/Boyut)';
    return {
      isMatch: true,
      similarityPct,
      matchReason,
      distance: fullHDist,
      hDist: fullHDist,
      vDist: fullVDist,
      rgbMad: fullRgbMad,
      matchedAxis: 'full',
    };
  }

  const centerMatch =
    centerHDist <= IMAGE_CENTER_DHASH_MAX_DIST &&
    centerVDist <= IMAGE_CENTER_VDHASH_MAX_DIST &&
    centerRgbMad <= IMAGE_CENTER_RGB_MAX_MAD;
  const centerRectMatch =
    centerRectHDist <= IMAGE_CENTER_RECT_DHASH_MAX_DIST &&
    centerRectVDist <= IMAGE_CENTER_RECT_VDHASH_MAX_DIST &&
    centerRectRgbMad <= IMAGE_CENTER_RECT_RGB_MAX_MAD;

  if (centerMatch || centerRectMatch) {
    const useCenter =
      centerMatch &&
      (!centerRectMatch || centerHDist + centerVDist <= centerRectHDist + centerRectVDist);
    const hDist = useCenter ? centerHDist : centerRectHDist;
    const vDist = useCenter ? centerVDist : centerRectVDist;
    const rgbMad = useCenter ? centerRgbMad : centerRectRgbMad;
    const similarityPct = Math.max(
      0,
      Math.min(100, Math.round(((128 - (hDist + vDist)) / 128) * 100))
    );
    return {
      isMatch: true,
      similarityPct,
      matchReason: '16:9 Genişletilmiş / Kırpılmış İkiz',
      distance: hDist,
      hDist,
      vDist,
      rgbMad,
      matchedAxis: useCenter ? 'center' : 'centerRect',
    };
  }

  return {
    isMatch: false,
    similarityPct: 0,
    matchReason: null,
    distance: Math.min(fullHDist, centerHDist, centerRectHDist),
    hDist: fullHDist,
    vDist: fullVDist,
    rgbMad: fullRgbMad,
    matchedAxis: null,
  };
}

// =============================================================================
// v5.2.15 — Grouped Visual Similarity Result Cache + Event-Loop Friendly Async
// =============================================================================

const VISUAL_SIMILARITY_MEMORY_CACHE_MAX = 16;
const visualSimilarityMemoryCache = new Map<
  string,
  {
    groups: VisualSimilarityGroup[];
    annotationsByRelPath: Record<string, VisualSimilarityAnnotation>;
  }
>();

let visualSimilarityCacheHits = 0;
let visualSimilarityRecomputations = 0;

export function getVisualSimilarityComputeStats(): {
  cacheHits: number;
  recomputations: number;
  memoryCacheSize: number;
} {
  return {
    cacheHits: visualSimilarityCacheHits,
    recomputations: visualSimilarityRecomputations,
    memoryCacheSize: visualSimilarityMemoryCache.size,
  };
}

export function resetVisualSimilarityGroupCache(): void {
  visualSimilarityMemoryCache.clear();
  visualSimilarityCacheHits = 0;
  visualSimilarityRecomputations = 0;
}

function setMemoryCachedVisualGroups(
  fingerprint: string,
  value: {
    groups: VisualSimilarityGroup[];
    annotationsByRelPath: Record<string, VisualSimilarityAnnotation>;
  }
): void {
  if (visualSimilarityMemoryCache.has(fingerprint)) {
    visualSimilarityMemoryCache.delete(fingerprint);
  }
  visualSimilarityMemoryCache.set(fingerprint, value);
  while (visualSimilarityMemoryCache.size > VISUAL_SIMILARITY_MEMORY_CACHE_MAX) {
    const oldestKey = visualSimilarityMemoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    visualSimilarityMemoryCache.delete(oldestKey);
  }
}

/**
 * Computes a deterministic fingerprint over `VISUAL_FINGERPRINT_CACHE_VERSION`,
 * `dismissedPairs`, and every comparable item's `relPath + sizeBytes + mtimeMs + sha256 + fp`.
 * When unchanged, `listArchiveItems` reads `cachedGroups`/`cachedAnnotations` in O(1) without
 * re-running O(N^2) pairwise comparisons.
 */
export function buildVisualSimilarityCacheFingerprint(
  items: VisualComparableItem[],
  cacheEntries: Record<string, VisualFingerprintEntry>,
  dismissedPairs?: Iterable<string>
): string {
  const hash = crypto.createHash('sha1');
  hash.update(`v=${VISUAL_FINGERPRINT_CACHE_VERSION}\n`);

  const dismissedList: string[] = [];
  if (dismissedPairs) {
    for (const raw of dismissedPairs) {
      if (typeof raw !== 'string') continue;
      const parts = raw.split('||');
      if (parts.length !== 2) continue;
      const key = makeCanonicalPairKey(parts[0], parts[1]);
      if (key) dismissedList.push(key);
    }
  }
  dismissedList.sort((a, b) => a.localeCompare(b));
  hash.update(`d=${dismissedList.join(',')}\n`);

  const sortedItems = [...items].sort((a, b) =>
    makeCacheKey(a.relPath).localeCompare(makeCacheKey(b.relPath))
  );

  for (const item of sortedItems) {
    const key = makeCacheKey(item.relPath);
    const mtimeRounded = Math.round(item.mtimeMs);
    const fp = cacheEntries[key];
    const isFresh = isVisualFingerprintEntryFresh(fp, item.sizeBytes, mtimeRounded, item.mediaKind);
    const fpSig = isFresh
      ? item.mediaKind === 'image'
        ? `${fp.fullDHash || ''}:${fp.fullVDHash || ''}:${fp.fullRgbHex?.slice(0, 16) || ''}:${fp.centerDHash || ''}:${fp.centerRectDHash || ''}`
        : `${(fp.frameDHashes || []).join('.')}:${(fp.frameVDHashes || []).length}`
      : 'stale';
    hash.update(
      `${key}|${item.mediaKind}|${item.sizeBytes}|${mtimeRounded}|${(item.sha256 || '').toLowerCase()}|${item.width || 0}x${item.height || 0}|${fpSig}\n`
    );
  }

  return hash.digest('hex');
}

function yieldVisualLoopImmediate(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function prepareVisualNodesAndDismissed(
  items: VisualComparableItem[],
  cacheEntries: Record<string, VisualFingerprintEntry>,
  dismissedPairs?: Iterable<string>
) {
  const dismissedSet = new Set<string>();
  if (dismissedPairs) {
    for (const raw of dismissedPairs) {
      if (typeof raw !== 'string') continue;
      const parts = raw.split('||');
      if (parts.length !== 2) continue;
      const key = makeCanonicalPairKey(parts[0], parts[1]);
      if (key) dismissedSet.add(key);
    }
  }

  interface VisualClusterNode {
    idx: number;
    item: VisualComparableItem;
    fp: VisualFingerprintEntry;
  }

  const imageNodes: VisualClusterNode[] = [];
  const videoNodes: VisualClusterNode[] = [];

  for (const item of items) {
    const key = makeCacheKey(item.relPath);
    const fp = cacheEntries[key];
    if (
      !isVisualFingerprintEntryFresh(fp, item.sizeBytes, Math.round(item.mtimeMs), item.mediaKind)
    ) {
      continue;
    }
    if (item.mediaKind === 'image') {
      if (fp.fullDHash || fp.centerDHash || fp.centerRectDHash) {
        imageNodes.push({ idx: imageNodes.length, item, fp });
      }
    } else if (item.mediaKind === 'video') {
      if (Array.isArray(fp.frameDHashes) && fp.frameDHashes.length > 0) {
        videoNodes.push({ idx: videoNodes.length, item, fp });
      }
    }
  }

  return { dismissedSet, imageNodes, videoNodes };
}

function finalizeVisualCliques(params: {
  nodes: Array<{ idx: number; item: VisualComparableItem; fp: VisualFingerprintEntry }>;
  mediaKind: 'image' | 'video';
  dismissedSet: Set<string>;
  adj: Map<number, Map<number, { similarityPct: number; matchReason: VisualMatchReason }>>;
  edges: Array<{ i: number; j: number; similarityPct: number; matchReason: VisualMatchReason }>;
  groups: VisualSimilarityGroup[];
  annotationsByRelPath: Record<string, VisualSimilarityAnnotation>;
}): void {
  const { nodes, mediaKind, dismissedSet, adj, edges, groups, annotationsByRelPath } = params;
  if (edges.length === 0) return;

  const isPairDismissed = (i: number, j: number): boolean => {
    if (dismissedSet.size === 0) return false;
    const pairKey = makeCanonicalPairKey(nodes[i].item.relPath, nodes[j].item.relPath);
    return Boolean(pairKey && dismissedSet.has(pairKey));
  };

  const isSameSha256 = (i: number, j: number): boolean => {
    const shaA = (nodes[i].item.sha256 || '').toLowerCase();
    const shaB = (nodes[j].item.sha256 || '').toLowerCase();
    return Boolean(shaA && shaB && shaA === shaB);
  };

  // Sort strongest direct matches first for deterministic highest-similarity disjoint cliques
  edges.sort(
    (a, b) =>
      b.similarityPct - a.similarityPct ||
      nodes[a.i].item.relPath.localeCompare(nodes[b.i].item.relPath) ||
      nodes[a.j].item.relPath.localeCompare(nodes[b.j].item.relPath)
  );

  // Pairwise compatibility for Complete-Linkage Clique membership:
  // Every member in a clique MUST directly match every other member (or be byte-identical SHA-256)
  // AND must NOT be in dismissedPairs.
  const areDirectlyCompatible = (u: number, v: number): boolean => {
    if (u === v) return true;
    if (isPairDismissed(u, v)) return false;
    if (adj.get(u)?.has(v)) return true;
    return isSameSha256(u, v);
  };

  const assigned = new Set<number>();
  const cliques: number[][] = [];

  for (const seed of edges) {
    if (assigned.has(seed.i) || assigned.has(seed.j)) continue;
    const clique: number[] = [seed.i, seed.j];

    // Gather unassigned candidates that are directly compatible with BOTH seed endpoints
    const seedNeighbors = new Set<number>();
    for (const nb of adj.get(seed.i)?.keys() ?? []) {
      if (!assigned.has(nb) && nb !== seed.j && areDirectlyCompatible(nb, seed.j)) {
        seedNeighbors.add(nb);
      }
    }
    for (const nb of adj.get(seed.j)?.keys() ?? []) {
      if (!assigned.has(nb) && nb !== seed.i && areDirectlyCompatible(nb, seed.i)) {
        seedNeighbors.add(nb);
      }
    }

    // Rank candidates by highest average direct similarity to the seed pair
    const rankedCandidates = Array.from(seedNeighbors).sort((a, b) => {
      const score = (idx: number) =>
        (adj.get(idx)?.get(seed.i)?.similarityPct ?? 100) +
        (adj.get(idx)?.get(seed.j)?.similarityPct ?? 100);
      return score(b) - score(a) || nodes[a].item.relPath.localeCompare(nodes[b].item.relPath);
    });

    // Strict Complete-Linkage gate: candidate joins ONLY if directly compatible with ALL current clique members
    for (const cand of rankedCandidates) {
      if (clique.every((member) => areDirectlyCompatible(cand, member))) {
        clique.push(cand);
      }
    }

    for (const member of clique) {
      assigned.add(member);
    }
    cliques.push(clique);
  }

  for (const memberIndices of cliques) {
    if (memberIndices.length < 2) continue;
    const memberRelPaths = memberIndices
      .map((idx) => nodes[idx].item.relPath)
      .sort((a, b) => a.localeCompare(b));
    const groupHash = crypto
      .createHash('sha1')
      .update(`${mediaKind}|${memberRelPaths.join('|').toLowerCase()}`)
      .digest('hex')
      .slice(0, 10);
    const groupId = `vsim_${groupHash}`;

    let groupSimPct = 0;
    let groupReason: VisualMatchReason =
      mediaKind === 'video' ? 'Kesilmiş Video İkizi' : 'Görsel İkiz (Format/Boyut)';
    const bestWithinClique = new Map<
      number,
      { similarityPct: number; matchReason: VisualMatchReason }
    >();

    for (let a = 0; a < memberIndices.length; a += 1) {
      const u = memberIndices[a];
      for (let b = a + 1; b < memberIndices.length; b += 1) {
        const v = memberIndices[b];
        const edge = adj.get(u)?.get(v);
        if (!edge) continue;
        if (edge.similarityPct >= groupSimPct) {
          groupSimPct = edge.similarityPct;
          groupReason = edge.matchReason;
        }
        const prevU = bestWithinClique.get(u);
        if (!prevU || edge.similarityPct > prevU.similarityPct) {
          bestWithinClique.set(u, edge);
        }
        const prevV = bestWithinClique.get(v);
        if (!prevV || edge.similarityPct > prevV.similarityPct) {
          bestWithinClique.set(v, edge);
        }
      }
    }

    groups.push({
      groupId,
      mediaKind,
      similarityPct: groupSimPct,
      matchReason: groupReason,
      memberRelPaths,
    });

    for (const idx of memberIndices) {
      const rel = nodes[idx].item.relPath;
      const edge = bestWithinClique.get(idx);
      annotationsByRelPath[makeCacheKey(rel)] = {
        visualSimilarGroupId: groupId,
        visualSimilarityPct: edge?.similarityPct ?? groupSimPct,
        visualMatchReason: edge?.matchReason ?? groupReason,
      };
    }
  }
}

/**
 * Pure in-memory perceptual similarity clustering from cached fingerprints (0 FFmpeg / 0 LLM).
 * v5.2.14: Uses STRICT CLIQUE (Complete-Linkage) clustering instead of transitive Union-Find
 * so A↔B + B↔C with A↮C can NEVER snowball into false 3+/13-item chains, and permanently
 * skips user-dismissed pairs (`dismissedPairs`).
 * v5.2.15: Checks disk/memory grouped result cache (`cachedFingerprint` + `cachedGroups` +
 * `cachedAnnotations`) before running O(N^2) comparisons.
 */
export function computeVisualSimilarityGroups(
  items: VisualComparableItem[],
  cacheEntries: Record<string, VisualFingerprintEntry>,
  dismissedPairs?: Iterable<string>,
  options?: { cacheDoc?: VisualFingerprintCacheDoc; bypassCache?: boolean }
): {
  groups: VisualSimilarityGroup[];
  annotationsByRelPath: Record<string, VisualSimilarityAnnotation>;
} {
  const fingerprint = buildVisualSimilarityCacheFingerprint(items, cacheEntries, dismissedPairs);

  if (!options?.bypassCache) {
    if (
      options?.cacheDoc &&
      options.cacheDoc.cachedFingerprint === fingerprint &&
      Array.isArray(options.cacheDoc.cachedGroups) &&
      options.cacheDoc.cachedAnnotations
    ) {
      visualSimilarityCacheHits += 1;
      const hit = {
        groups: options.cacheDoc.cachedGroups,
        annotationsByRelPath: options.cacheDoc.cachedAnnotations,
      };
      setMemoryCachedVisualGroups(fingerprint, hit);
      return hit;
    }

    const memHit = visualSimilarityMemoryCache.get(fingerprint);
    if (memHit) {
      visualSimilarityCacheHits += 1;
      return memHit;
    }
  }

  visualSimilarityRecomputations += 1;
  const { dismissedSet, imageNodes, videoNodes } = prepareVisualNodesAndDismissed(
    items,
    cacheEntries,
    dismissedPairs
  );

  const groups: VisualSimilarityGroup[] = [];
  const annotationsByRelPath: Record<string, VisualSimilarityAnnotation> = {};

  const clusterPartition = (
    nodes: typeof imageNodes,
    mediaKind: 'image' | 'video',
    comparePair: (
      a: (typeof imageNodes)[number],
      b: (typeof imageNodes)[number]
    ) => { isMatch: boolean; similarityPct: number; matchReason: VisualMatchReason | null }
  ) => {
    const n = nodes.length;
    if (n < 2) return;

    const adj = new Map<number, Map<number, { similarityPct: number; matchReason: VisualMatchReason }>>();
    const edges: Array<{ i: number; j: number; similarityPct: number; matchReason: VisualMatchReason }> = [];

    for (let i = 0; i < n; i += 1) {
      const shaA = (nodes[i].item.sha256 || '').toLowerCase();
      for (let j = i + 1; j < n; j += 1) {
        if (dismissedSet.size > 0) {
          const pairKey = makeCanonicalPairKey(nodes[i].item.relPath, nodes[j].item.relPath);
          if (pairKey && dismissedSet.has(pairKey)) continue;
        }
        const shaB = (nodes[j].item.sha256 || '').toLowerCase();
        if (shaA && shaB && shaA === shaB) {
          continue;
        }
        const cmp = comparePair(nodes[i], nodes[j]);
        if (!cmp.isMatch || !cmp.matchReason) continue;

        const info = { similarityPct: cmp.similarityPct, matchReason: cmp.matchReason };
        if (!adj.has(i)) adj.set(i, new Map());
        if (!adj.has(j)) adj.set(j, new Map());
        adj.get(i)!.set(j, info);
        adj.get(j)!.set(i, info);
        edges.push({ i, j, similarityPct: cmp.similarityPct, matchReason: cmp.matchReason });
      }
    }

    finalizeVisualCliques({
      nodes,
      mediaKind,
      dismissedSet,
      adj,
      edges,
      groups,
      annotationsByRelPath,
    });
  };

  clusterPartition(imageNodes, 'image', (a, b) =>
    compareImageVisualFingerprints(
      a.fp,
      b.fp,
      { width: a.item.width, height: a.item.height },
      { width: b.item.width, height: b.item.height }
    )
  );

  clusterPartition(videoNodes, 'video', (a, b) => {
    const cmp = compareVideoFrameDHashes(a.fp.frameDHashes || [], b.fp.frameDHashes || [], {
      vHashesA: a.fp.frameVDHashes,
      vHashesB: b.fp.frameVDHashes,
      rgbHexesA: a.fp.frameRgbHexes,
      rgbHexesB: b.fp.frameRgbHexes,
    });
    return {
      isMatch: cmp.isMatch,
      similarityPct: cmp.similarityPct,
      matchReason: cmp.isMatch ? 'Kesilmiş Video İkizi' : null,
    };
  });

  groups.sort((a, b) => b.similarityPct - a.similarityPct || a.groupId.localeCompare(b.groupId));
  const result = { groups, annotationsByRelPath };
  setMemoryCachedVisualGroups(fingerprint, result);
  return result;
}

/**
 * v5.2.15: Non-blocking Event-Loop-friendly visual similarity clustering with
 * `cachedFingerprint` / `cachedGroups` / `cachedAnnotations` O(1) cache lookup.
 * On cache miss, yields via `setImmediate` every 25 outer iterations so concurrent
 * HTTP requests (`pending-intake`, file streaming, `Durdur` aborts) never starve.
 */
export async function computeVisualSimilarityGroupsAsync(
  items: VisualComparableItem[],
  cacheEntries: Record<string, VisualFingerprintEntry>,
  dismissedPairs?: Iterable<string>,
  options?: {
    cacheDoc?: VisualFingerprintCacheDoc;
    bypassCache?: boolean;
    signal?: AbortSignal;
    yieldEveryOuter?: number;
    onYield?: () => void;
  }
): Promise<{
  groups: VisualSimilarityGroup[];
  annotationsByRelPath: Record<string, VisualSimilarityAnnotation>;
  cachedFingerprint: string;
  fromCache: boolean;
}> {
  const fingerprint = buildVisualSimilarityCacheFingerprint(items, cacheEntries, dismissedPairs);

  if (!options?.bypassCache) {
    if (
      options?.cacheDoc &&
      options.cacheDoc.cachedFingerprint === fingerprint &&
      Array.isArray(options.cacheDoc.cachedGroups) &&
      options.cacheDoc.cachedAnnotations
    ) {
      visualSimilarityCacheHits += 1;
      const hit = {
        groups: options.cacheDoc.cachedGroups,
        annotationsByRelPath: options.cacheDoc.cachedAnnotations,
      };
      setMemoryCachedVisualGroups(fingerprint, hit);
      return { ...hit, cachedFingerprint: fingerprint, fromCache: true };
    }

    const memHit = visualSimilarityMemoryCache.get(fingerprint);
    if (memHit) {
      visualSimilarityCacheHits += 1;
      return { ...memHit, cachedFingerprint: fingerprint, fromCache: true };
    }
  }

  visualSimilarityRecomputations += 1;
  const yieldStride = Math.max(5, Math.min(50, options?.yieldEveryOuter ?? 25));
  const { dismissedSet, imageNodes, videoNodes } = prepareVisualNodesAndDismissed(
    items,
    cacheEntries,
    dismissedPairs
  );

  const groups: VisualSimilarityGroup[] = [];
  const annotationsByRelPath: Record<string, VisualSimilarityAnnotation> = {};

  const clusterPartitionAsync = async (
    nodes: typeof imageNodes,
    mediaKind: 'image' | 'video',
    comparePair: (
      a: (typeof imageNodes)[number],
      b: (typeof imageNodes)[number]
    ) => { isMatch: boolean; similarityPct: number; matchReason: VisualMatchReason | null }
  ) => {
    const n = nodes.length;
    if (n < 2) return;

    const adj = new Map<number, Map<number, { similarityPct: number; matchReason: VisualMatchReason }>>();
    const edges: Array<{ i: number; j: number; similarityPct: number; matchReason: VisualMatchReason }> = [];

    for (let i = 0; i < n; i += 1) {
      if (options?.signal?.aborted) return;
      if (i > 0 && i % yieldStride === 0) {
        options?.onYield?.();
        await yieldVisualLoopImmediate();
        if (options?.signal?.aborted) return;
      }
      const shaA = (nodes[i].item.sha256 || '').toLowerCase();
      for (let j = i + 1; j < n; j += 1) {
        if (dismissedSet.size > 0) {
          const pairKey = makeCanonicalPairKey(nodes[i].item.relPath, nodes[j].item.relPath);
          if (pairKey && dismissedSet.has(pairKey)) continue;
        }
        const shaB = (nodes[j].item.sha256 || '').toLowerCase();
        if (shaA && shaB && shaA === shaB) continue;

        const cmp = comparePair(nodes[i], nodes[j]);
        if (!cmp.isMatch || !cmp.matchReason) continue;

        const info = { similarityPct: cmp.similarityPct, matchReason: cmp.matchReason };
        if (!adj.has(i)) adj.set(i, new Map());
        if (!adj.has(j)) adj.set(j, new Map());
        adj.get(i)!.set(j, info);
        adj.get(j)!.set(i, info);
        edges.push({ i, j, similarityPct: cmp.similarityPct, matchReason: cmp.matchReason });
      }
    }

    finalizeVisualCliques({
      nodes,
      mediaKind,
      dismissedSet,
      adj,
      edges,
      groups,
      annotationsByRelPath,
    });
  };

  await clusterPartitionAsync(imageNodes, 'image', (a, b) =>
    compareImageVisualFingerprints(
      a.fp,
      b.fp,
      { width: a.item.width, height: a.item.height },
      { width: b.item.width, height: b.item.height }
    )
  );

  if (!options?.signal?.aborted) {
    await clusterPartitionAsync(videoNodes, 'video', (a, b) => {
      const cmp = compareVideoFrameDHashes(a.fp.frameDHashes || [], b.fp.frameDHashes || [], {
        vHashesA: a.fp.frameVDHashes,
        vHashesB: b.fp.frameVDHashes,
        rgbHexesA: a.fp.frameRgbHexes,
        rgbHexesB: b.fp.frameRgbHexes,
      });
      return {
        isMatch: cmp.isMatch,
        similarityPct: cmp.similarityPct,
        matchReason: cmp.isMatch ? 'Kesilmiş Video İkizi' : null,
      };
    });
  }

  groups.sort((a, b) => b.similarityPct - a.similarityPct || a.groupId.localeCompare(b.groupId));
  const result = { groups, annotationsByRelPath };
  if (!options?.signal?.aborted) {
    setMemoryCachedVisualGroups(fingerprint, result);
  }
  return { ...result, cachedFingerprint: fingerprint, fromCache: false };
}

/**
 * Computes missing perceptual fingerprints (images + videos) in batches with atomic
 * cache persistence (`media-library/visual_fingerprints.cache.json`) and returns
 * visual similarity groups + per-item annotations.
 */
export async function scanVisualDuplicatesInArchive(
  options: ScanVisualDuplicatesOptions
): Promise<ScanVisualDuplicatesResult> {
  const rootReal = getRealRoot(options.mediaLibraryRoot);
  await fsp.mkdir(rootReal, { recursive: true });

  const diskFiles = scanMediaFilesForVisualSimilarity(rootReal);
  const cacheDoc = readVisualFingerprintCacheSync(rootReal);
  const nextEntries: Record<string, VisualFingerprintEntry> = {};

  // Retain only fresh v2 entries that still exist on disk
  const missingFiles: typeof diskFiles = [];
  for (let idx = 0; idx < diskFiles.length; idx += 1) {
    if (options.signal?.aborted) break;
    if (idx > 0 && idx % 35 === 0) {
      await yieldVisualLoopImmediate();
    }
    const df = diskFiles[idx];
    const key = makeCacheKey(df.relPath);
    const existing = cacheDoc.entries[key];
    if (
      !options.forceRescan &&
      isVisualFingerprintEntryFresh(existing, df.sizeBytes, df.mtimeMs, df.mediaKind)
    ) {
      nextEntries[key] = existing;
    } else {
      missingFiles.push(df);
    }
  }

  const maxItems =
    typeof options.maxItems === 'number' && Number.isFinite(options.maxItems) && options.maxItems > 0
      ? Math.max(1, Math.min(200, Math.floor(options.maxItems)))
      : missingFiles.length;

  const toProcess = missingFiles.slice(0, maxItems);
  const ffmpegBin = options.ffmpegBin || resolveFfmpegBinary();
  const ffprobeBin = options.ffprobeBin || resolveFfprobeBinary();

  let computedNow = 0;
  let failedCount = 0;
  let aborted = Boolean(options.signal?.aborted);

  for (const df of toProcess) {
    if (options.signal?.aborted) {
      aborted = true;
      break;
    }

    const key = makeCacheKey(df.relPath);
    try {
      if (df.mediaKind === 'image') {
        const res = await computeImageVisualFingerprint(df.absPath, {
          ffmpegBin,
          signal: options.signal,
        });
        if (options.signal?.aborted) {
          aborted = true;
          break;
        }
        if (res) {
          nextEntries[key] = {
            relPath: df.relPath,
            mediaKind: 'image',
            sizeBytes: df.sizeBytes,
            mtimeMs: df.mtimeMs,
            fullDHash: res.fullDHash,
            fullVDHash: res.fullVDHash,
            fullRgbHex: res.fullRgbHex,
            centerDHash: res.centerDHash,
            centerVDHash: res.centerVDHash,
            centerRgbHex: res.centerRgbHex,
            centerRectDHash: res.centerRectDHash,
            centerRectVDHash: res.centerRectVDHash,
            centerRectRgbHex: res.centerRectRgbHex,
            computedAt: new Date().toISOString(),
          };
          computedNow += 1;
        } else {
          // Cache null fingerprint so corrupt/solid files aren't re-processed endlessly
          nextEntries[key] = {
            relPath: df.relPath,
            mediaKind: 'image',
            sizeBytes: df.sizeBytes,
            mtimeMs: df.mtimeMs,
            fullDHash: null,
            fullVDHash: null,
            fullRgbHex: null,
            centerDHash: null,
            centerVDHash: null,
            centerRgbHex: null,
            centerRectDHash: null,
            centerRectVDHash: null,
            centerRectRgbHex: null,
            computedAt: new Date().toISOString(),
          };
          failedCount += 1;
        }
      } else {
        const res = await computeVideoVisualFingerprint(df.absPath, {
          ffmpegBin,
          ffprobeBin,
          signal: options.signal,
        });
        if (options.signal?.aborted) {
          aborted = true;
          break;
        }
        if (res) {
          nextEntries[key] = {
            relPath: df.relPath,
            mediaKind: 'video',
            sizeBytes: df.sizeBytes,
            mtimeMs: df.mtimeMs,
            width: res.width || undefined,
            height: res.height || undefined,
            durationSec: res.durationSec,
            frameDHashes: res.frameDHashes,
            frameVDHashes: res.frameVDHashes,
            frameRgbHexes: res.frameRgbHexes,
            computedAt: new Date().toISOString(),
          };
          computedNow += 1;
        } else {
          nextEntries[key] = {
            relPath: df.relPath,
            mediaKind: 'video',
            sizeBytes: df.sizeBytes,
            mtimeMs: df.mtimeMs,
            frameDHashes: [],
            frameVDHashes: [],
            frameRgbHexes: [],
            computedAt: new Date().toISOString(),
          };
          failedCount += 1;
        }
      }
    } catch {
      failedCount += 1;
    }
  }

  const remainingToCompute = Math.max(0, missingFiles.length - (computedNow + failedCount));
  const comparableItems: VisualComparableItem[] = diskFiles.map((df) => ({
    relPath: df.relPath,
    mediaKind: df.mediaKind,
    sha256: options.shaByRelPath?.get(makeCacheKey(df.relPath)),
    sizeBytes: df.sizeBytes,
    mtimeMs: df.mtimeMs,
  }));

  const { groups, annotationsByRelPath, cachedFingerprint } = aborted
    ? {
        groups: cacheDoc.cachedGroups || [],
        annotationsByRelPath: cacheDoc.cachedAnnotations || {},
        cachedFingerprint: '',
      }
    : await computeVisualSimilarityGroupsAsync(
        comparableItems,
        nextEntries,
        cacheDoc.dismissedPairs,
        {
          cacheDoc,
          signal: options.signal,
        }
      );

  // Persist atomically whenever entries changed or stale entries were pruned (preserving dismissedPairs + cachedGroups!)
  const cacheFilePath = await writeVisualFingerprintCacheAtomic(
    rootReal,
    nextEntries,
    cacheDoc.dismissedPairs,
    cachedFingerprint
      ? {
          cachedFingerprint,
          cachedGroups: groups,
          cachedAnnotations: annotationsByRelPath,
        }
      : undefined
  );

  return {
    ok: true,
    totalMediaCount: diskFiles.length,
    cachedCount: Object.keys(nextEntries).length,
    computedNow,
    failedCount,
    remainingToCompute,
    done: remainingToCompute === 0 && !aborted,
    aborted,
    cacheFilePath,
    groups,
    similarItemCount: Object.keys(annotationsByRelPath).length,
    annotationsByRelPath,
  };
}
