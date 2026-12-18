/**
 * v5.2.11 — 0-Quota Perceptual Visual & Trimmed-Video Duplicate Finder (`dHash`)
 *
 * Detects visual twins that byte-level SHA-256 misses:
 *  - Images: dual 64-bit dHash (`fullDHash` for format/resize/recompression +
 *    `centerDHash` / `centerRectDHash` on central 65% square/rect to catch 4:3 -> 16:9
 *    outpainted or center-cropped copies).
 *  - Videos: multi-frame 64-bit dHash array (`frameDHashes`) sampled across 8 normalized
 *    timestamps (`10%..92%`) with order-preserving 1-to-1 Hamming alignment (`<= 9`)
 *    to catch head/tail trimmed or re-encoded clips.
 *  - Persistent atomic cache: `media-library/visual_fingerprints.cache.json`
 *    (already git-ignored via `*.cache.json`) keyed by `relPath + sizeBytes + mtimeMs`.
 *  - Golden safety rule: NEVER deletes any file; strictly read-only analysis + cache write
 *    confined inside `mediaLibraryRoot`, excluding `_nano_banana_16_9_paket/`.
 */
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { computeDHashFromGray9x8, dHashHammingDistance } from '../mediaFingerprint.ts';
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../qualityAuditor.ts';
import { writeJsonFileAtomic } from '../timelineIo.ts';

export const VISUAL_FINGERPRINT_CACHE_FILENAME = 'visual_fingerprints.cache.json';
export const VISUAL_FINGERPRINT_SCHEMA_VERSION = 1;
export const NANO_BANANA_PACK_EXCLUDED_DIR = '_nano_banana_16_9_paket';

export const VIDEO_SAMPLE_FRACTIONS = [0.1, 0.22, 0.34, 0.46, 0.58, 0.7, 0.82, 0.92] as const;
export const IMAGE_FULL_DHASH_MAX_DIST = 8;
export const IMAGE_CENTER_DHASH_MAX_DIST = 7;
export const IMAGE_CENTER_RECT_DHASH_MAX_DIST = 6;
export const VIDEO_FRAME_DHASH_MAX_DIST = 9;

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
  centerDHash?: string | null;
  centerRectDHash?: string | null;
  frameDHashes?: string[];
  computedAt: string;
}

export interface VisualFingerprintCacheDoc {
  schemaVersion: number;
  updatedAt: string;
  entries: Record<string, VisualFingerprintEntry>;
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

function isCacheEntryFresh(
  entry: VisualFingerprintEntry | undefined,
  sizeBytes: number,
  mtimeMs: number,
  mediaKind: 'image' | 'video'
): entry is VisualFingerprintEntry {
  if (!entry) return false;
  if (entry.mediaKind !== mediaKind) return false;
  if (entry.sizeBytes !== sizeBytes) return false;
  if (Math.abs(entry.mtimeMs - mtimeMs) > 2) return false;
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
      schemaVersion: VISUAL_FINGERPRINT_SCHEMA_VERSION,
      updatedAt: '',
      entries: {},
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as Partial<VisualFingerprintCacheDoc>;
    if (
      raw &&
      raw.schemaVersion === VISUAL_FINGERPRINT_SCHEMA_VERSION &&
      raw.entries &&
      typeof raw.entries === 'object'
    ) {
      return {
        schemaVersion: VISUAL_FINGERPRINT_SCHEMA_VERSION,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
        entries: raw.entries as Record<string, VisualFingerprintEntry>,
      };
    }
  } catch {
    // Corrupted cache -> rebuild cleanly
  }
  return {
    schemaVersion: VISUAL_FINGERPRINT_SCHEMA_VERSION,
    updatedAt: '',
    entries: {},
  };
}

async function writeVisualFingerprintCacheAtomic(
  mediaLibraryRoot: string,
  entries: Record<string, VisualFingerprintEntry>
): Promise<string> {
  const rootReal = getRealRoot(mediaLibraryRoot);
  const cachePath = path.join(rootReal, VISUAL_FINGERPRINT_CACHE_FILENAME);
  const check = resolveInsideRoot(rootReal, cachePath);
  if (!check.safe) {
    throw new Error('Görsel parmak izi önbellek yolu arşiv kök klasörü dışına taşamaz.');
  }
  const doc: VisualFingerprintCacheDoc = {
    schemaVersion: VISUAL_FINGERPRINT_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    entries,
  };
  await writeJsonFileAtomic(check.absPath, doc);
  return check.absPath;
}

function runFfmpegStdoutBytes(
  ffmpegBin: string,
  args: string[],
  timeoutMs: number,
  maxBytes: number,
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
      if (code === 0 && totalBytes >= 72) {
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
 * Extracts full-frame + center-square (65% of min dimension) + center-rect (65% W x 65% H)
 * 64-bit `dHash` signatures in ONE fast FFmpeg invocation.
 */
export async function computeImageVisualFingerprint(
  absPath: string,
  options?: { ffmpegBin?: string; signal?: AbortSignal }
): Promise<{
  fullDHash: string | null;
  centerDHash: string | null;
  centerRectDHash: string | null;
} | null> {
  const ffmpegBin = options?.ffmpegBin || resolveFfmpegBinary();
  const filterComplex =
    'split=3[a][b][c];' +
    '[a]scale=9:8:flags=area,setsar=1,format=gray[out1];' +
    '[b]crop=max(2\\,min(iw\\,ih)*0.65):max(2\\,min(iw\\,ih)*0.65):(iw-ow)/2:(ih-oh)/2,scale=9:8:flags=area,setsar=1,format=gray[out2];' +
    '[c]crop=max(2\\,iw*0.65):max(2\\,ih*0.65):(iw-ow)/2:(ih-oh)/2,scale=9:8:flags=area,setsar=1,format=gray[out3];' +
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
      '-fps_mode',
      'passthrough',
      '-an',
      '-sn',
      '-dn',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1',
    ],
    12_000,
    4096,
    options?.signal
  );

  if (!buf || buf.length < 72) {
    return null;
  }

  const fullDHash = computeDHashFromGray9x8(buf.subarray(0, 72));
  const centerDHash = buf.length >= 144 ? computeDHashFromGray9x8(buf.subarray(72, 144)) : null;
  const centerRectDHash =
    buf.length >= 216 ? computeDHashFromGray9x8(buf.subarray(144, 216)) : null;

  return { fullDHash, centerDHash, centerRectDHash };
}

/**
 * Samples 7–8 evenly spaced frames across a video (`10%..92%`) in a single fast
 * multi-seek FFmpeg invocation and returns their 64-bit `dHash` signatures.
 */
export async function computeVideoVisualFingerprint(
  absPath: string,
  options?: { ffmpegBin?: string; ffprobeBin?: string; signal?: AbortSignal }
): Promise<{
  frameDHashes: string[];
  durationSec: number | null;
  width: number;
  height: number;
} | null> {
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
      `[${i}:v]trim=end_frame=1,setpts=PTS-STARTPTS,scale=9:8:flags=area,setsar=1,format=gray[v${i}]`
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
    '-fps_mode',
    'passthrough',
    '-an',
    '-sn',
    '-dn',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'gray',
    'pipe:1'
  );

  let raw = await runFfmpegStdoutBytes(
    ffmpegBin,
    args,
    25_000,
    72 * (timestamps.length + 2),
    options?.signal
  );

  // Fallback for quirky containers where multi-seek concat fails: single-pass fps sampling
  if (!raw || raw.length < 72) {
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
        `fps=${targetFps},scale=9:8:flags=area,format=gray`,
        '-frames:v',
        '8',
        '-an',
        '-sn',
        '-dn',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'gray',
        'pipe:1',
      ],
      25_000,
      72 * 10,
      options?.signal
    );
  }

  if (!raw || raw.length < 72) {
    return null;
  }

  const frameCount = Math.floor(raw.length / 72);
  const frameDHashes: string[] = [];
  for (let f = 0; f < frameCount; f += 1) {
    const slice = raw.subarray(f * 72, (f + 1) * 72);
    const h = computeDHashFromGray9x8(slice);
    if (h) {
      frameDHashes.push(h);
    }
  }

  return {
    frameDHashes,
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
 * Compares two video `frameDHashes` arrays using order-preserving 1-to-1 DP alignment.
 * Catches head/tail-trimmed and re-encoded clips while rejecting unrelated videos.
 */
export function compareVideoFrameDHashes(
  hashesA: string[],
  hashesB: string[],
  maxHamming = VIDEO_FRAME_DHASH_MAX_DIST
): {
  isMatch: boolean;
  matchedFrames: number;
  overlapRatio: number;
  avgDistance: number;
  similarityPct: number;
} {
  const m = hashesA.length;
  const n = hashesB.length;
  if (m === 0 || n === 0) {
    return { isMatch: false, matchedFrames: 0, overlapRatio: 0, avgDistance: 64, similarityPct: 0 };
  }

  const staticPair = isNearStaticFrameSequence(hashesA) || isNearStaticFrameSequence(hashesB);
  const effectiveMaxDist = staticPair ? Math.min(6, maxHamming) : maxHamming;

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

      // Option 3: match A[i-1] with B[j-1] if within Hamming threshold
      const d = dHashHammingDistance(hashesA[i - 1], hashesB[j - 1]);
      if (d <= effectiveMaxDist) {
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

  let isMatch = false;
  if (staticPair) {
    isMatch = matchedFrames >= Math.max(2, Math.ceil(minLen * 0.5)) && avgDistance <= 6;
  } else if (minLen >= 4) {
    isMatch = matchedFrames >= 2;
  } else {
    // Short clips (< 4 valid frames): require >= 35% overlap (and tight dist if only 1 frame)
    isMatch =
      matchedFrames >= 2 || (overlapRatio >= 0.35 && matchedFrames >= 1 && avgDistance <= 6);
  }

  const similarityPct = Math.max(0, Math.min(100, Math.round(((64 - avgDistance) / 64) * 100)));
  return {
    isMatch,
    matchedFrames,
    overlapRatio: Number(overlapRatio.toFixed(3)),
    avgDistance: Number(avgDistance.toFixed(2)),
    similarityPct,
  };
}

/**
 * Compares two image fingerprints (`fullDHash`, `centerDHash`, `centerRectDHash`).
 */
export function compareImageVisualFingerprints(
  fpA: Pick<VisualFingerprintEntry, 'fullDHash' | 'centerDHash' | 'centerRectDHash' | 'width' | 'height'>,
  fpB: Pick<VisualFingerprintEntry, 'fullDHash' | 'centerDHash' | 'centerRectDHash' | 'width' | 'height'>,
  dimsA?: { width?: number; height?: number },
  dimsB?: { width?: number; height?: number }
): {
  isMatch: boolean;
  similarityPct: number;
  matchReason: VisualMatchReason | null;
  distance: number;
} {
  const fullDist =
    fpA.fullDHash && fpB.fullDHash ? dHashHammingDistance(fpA.fullDHash, fpB.fullDHash) : 64;
  const centerDist =
    fpA.centerDHash && fpB.centerDHash
      ? dHashHammingDistance(fpA.centerDHash, fpB.centerDHash)
      : 64;
  const centerRectDist =
    fpA.centerRectDHash && fpB.centerRectDHash
      ? dHashHammingDistance(fpA.centerRectDHash, fpB.centerRectDHash)
      : 64;

  const wA = dimsA?.width || fpA.width || 0;
  const hA = dimsA?.height || fpA.height || 0;
  const wB = dimsB?.width || fpB.width || 0;
  const hB = dimsB?.height || fpB.height || 0;
  const aspectDiff =
    wA > 0 && hA > 0 && wB > 0 && hB > 0 ? Math.abs(wA / hA - wB / hB) : 0;

  if (fullDist <= IMAGE_FULL_DHASH_MAX_DIST) {
    const similarityPct = Math.max(0, Math.min(100, Math.round(((64 - fullDist) / 64) * 100)));
    const matchReason: VisualMatchReason =
      aspectDiff > 0.22
        ? '16:9 Genişletilmiş / Kırpılmış İkiz'
        : 'Görsel İkiz (Format/Boyut)';
    return { isMatch: true, similarityPct, matchReason, distance: fullDist };
  }

  if (
    centerDist <= IMAGE_CENTER_DHASH_MAX_DIST ||
    centerRectDist <= IMAGE_CENTER_RECT_DHASH_MAX_DIST
  ) {
    const bestDist = Math.min(centerDist, centerRectDist);
    const similarityPct = Math.max(0, Math.min(100, Math.round(((64 - bestDist) / 64) * 100)));
    return {
      isMatch: true,
      similarityPct,
      matchReason: '16:9 Genişletilmiş / Kırpılmış İkiz',
      distance: bestDist,
    };
  }

  return {
    isMatch: false,
    similarityPct: 0,
    matchReason: null,
    distance: Math.min(fullDist, centerDist, centerRectDist),
  };
}

/**
 * Pure in-memory perceptual similarity clustering from cached fingerprints (0 FFmpeg / 0 LLM).
 * Skips pure exact SHA-256 duplicate pairs so SHA-256 duplicates remain separate from perceptual twins.
 */
export function computeVisualSimilarityGroups(
  items: VisualComparableItem[],
  cacheEntries: Record<string, VisualFingerprintEntry>
): {
  groups: VisualSimilarityGroup[];
  annotationsByRelPath: Record<string, VisualSimilarityAnnotation>;
} {
  interface Node {
    idx: number;
    item: VisualComparableItem;
    fp: VisualFingerprintEntry;
  }

  const imageNodes: Node[] = [];
  const videoNodes: Node[] = [];

  for (const item of items) {
    const key = makeCacheKey(item.relPath);
    const fp = cacheEntries[key];
    if (!isCacheEntryFresh(fp, item.sizeBytes, Math.round(item.mtimeMs), item.mediaKind)) {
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

  const groups: VisualSimilarityGroup[] = [];
  const annotationsByRelPath: Record<string, VisualSimilarityAnnotation> = {};

  const clusterPartition = (
    nodes: Node[],
    mediaKind: 'image' | 'video',
    comparePair: (
      a: Node,
      b: Node
    ) => { isMatch: boolean; similarityPct: number; matchReason: VisualMatchReason | null }
  ) => {
    const n = nodes.length;
    if (n < 2) return;

    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x: number): number => {
      let r = x;
      while (parent[r] !== r) r = parent[r];
      let cur = x;
      while (parent[cur] !== r) {
        const nxt = parent[cur];
        parent[cur] = r;
        cur = nxt;
      }
      return r;
    };
    const unite = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    const bestEdgeByNode = new Map<
      number,
      { similarityPct: number; matchReason: VisualMatchReason }
    >();
    let matchedAny = false;

    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const shaA = (nodes[i].item.sha256 || '').toLowerCase();
        const shaB = (nodes[j].item.sha256 || '').toLowerCase();
        if (shaA && shaB && shaA === shaB) {
          // Pure byte-identical SHA-256 duplicates are already handled by SHA-256 dedupe
          continue;
        }
        const cmp = comparePair(nodes[i], nodes[j]);
        if (!cmp.isMatch || !cmp.matchReason) continue;
        matchedAny = true;
        unite(i, j);

        const prevI = bestEdgeByNode.get(i);
        if (!prevI || cmp.similarityPct > prevI.similarityPct) {
          bestEdgeByNode.set(i, {
            similarityPct: cmp.similarityPct,
            matchReason: cmp.matchReason,
          });
        }
        const prevJ = bestEdgeByNode.get(j);
        if (!prevJ || cmp.similarityPct > prevJ.similarityPct) {
          bestEdgeByNode.set(j, {
            similarityPct: cmp.similarityPct,
            matchReason: cmp.matchReason,
          });
        }
      }
    }

    if (!matchedAny) return;

    const compMap = new Map<number, number[]>();
    for (let i = 0; i < n; i += 1) {
      if (!bestEdgeByNode.has(i)) continue;
      const root = find(i);
      const list = compMap.get(root) || [];
      list.push(i);
      compMap.set(root, list);
    }

    for (const memberIndices of compMap.values()) {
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
      for (const idx of memberIndices) {
        const edge = bestEdgeByNode.get(idx);
        if (edge && edge.similarityPct >= groupSimPct) {
          groupSimPct = edge.similarityPct;
          groupReason = edge.matchReason;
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
        const edge = bestEdgeByNode.get(idx);
        annotationsByRelPath[makeCacheKey(rel)] = {
          visualSimilarGroupId: groupId,
          visualSimilarityPct: edge?.similarityPct ?? groupSimPct,
          visualMatchReason: edge?.matchReason ?? groupReason,
        };
      }
    }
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
    const cmp = compareVideoFrameDHashes(a.fp.frameDHashes || [], b.fp.frameDHashes || []);
    return {
      isMatch: cmp.isMatch,
      similarityPct: cmp.similarityPct,
      matchReason: cmp.isMatch ? 'Kesilmiş Video İkizi' : null,
    };
  });

  groups.sort((a, b) => b.similarityPct - a.similarityPct || a.groupId.localeCompare(b.groupId));
  return { groups, annotationsByRelPath };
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

  // Retain only fresh entries that still exist on disk
  const missingFiles: typeof diskFiles = [];
  for (const df of diskFiles) {
    const key = makeCacheKey(df.relPath);
    const existing = cacheDoc.entries[key];
    if (!options.forceRescan && isCacheEntryFresh(existing, df.sizeBytes, df.mtimeMs, df.mediaKind)) {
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
  let aborted = false;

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
            centerDHash: res.centerDHash,
            centerRectDHash: res.centerRectDHash,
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
            centerDHash: null,
            centerRectDHash: null,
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
            computedAt: new Date().toISOString(),
          };
          failedCount += 1;
        }
      }
    } catch {
      failedCount += 1;
    }
  }

  // Persist atomically whenever entries changed or stale entries were pruned
  const cacheFilePath = await writeVisualFingerprintCacheAtomic(rootReal, nextEntries);

  const remainingToCompute = Math.max(0, missingFiles.length - (computedNow + failedCount));
  const comparableItems: VisualComparableItem[] = diskFiles.map((df) => ({
    relPath: df.relPath,
    mediaKind: df.mediaKind,
    sha256: options.shaByRelPath?.get(makeCacheKey(df.relPath)),
    sizeBytes: df.sizeBytes,
    mtimeMs: df.mtimeMs,
  }));

  const { groups, annotationsByRelPath } = computeVisualSimilarityGroups(
    comparableItems,
    nextEntries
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
