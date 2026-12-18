/**
 * v4.7.1 + v4.7.2: 0-Quota SHA-256 Content-Fingerprint & Cross-Format dHash Duplicate Media Shield
 *
 * Computes deterministic, cached content fingerprints (`<size>:<sha256>`) and 64-bit visual
 * perceptual hashes (`dHash`, 9x8 grayscale via ffmpeg) for local media files:
 *  - Files <= 32 MB (all images and short clips): full-file SHA-256 (`size:sha256(allBytes)`).
 *  - Files > 32 MB (large videos): constant-cost sampled SHA-256
 *    (`size:sha256(first 2MB + middle 2MB + last 2MB)`).
 *  - Cross-format visual `dHash` (JPG <-> MP4 / PNG <-> JPG): 64-bit horizontal gradient hash
 *    cached by `(absPath, mtimeMs, size)` with low-contrast / uniform-frame rejection.
 *  - Universal scene media reference extractor (`extractSceneMediaRefs`) covering top-level media
 *    fields, `motionSpec.data` image keys (`imagePath`, `backdropPath`, `images[]`, etc.), and
 *    `videoClips[].path` with within-scene deduplication.
 *  - Safe local URL/path resolver (`resolveLocalMediaPath`) handles `/api/projects/:slug/media/...`,
 *    `/api/local-library/file/:id`, `local://<id>`, relative project paths, `media/`,
 *    `media-library/`, and existing absolute local paths without ever throwing or fetching remote URLs.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const FULL_HASH_MAX_BYTES = 32 * 1024 * 1024; // 32 MB
export const LARGE_FILE_SAMPLE_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB
const STREAM_READ_BUFFER_BYTES = 1024 * 1024; // 1 MB chunk for full-file streaming hash
const FINGERPRINT_CACHE_MAX_ENTRIES = 10_000;

export interface FingerprintCacheEntry {
  mtimeMs: number;
  size: number;
  fingerprint: string;
}

export interface LocalMediaPathResolveContext {
  projectDir?: string;
  projectSlug?: string;
  projectsRoot?: string;
  mediaLibraryDir?: string;
  localLibraryLookup?: (token: string) => string | null | undefined;
}

export interface ResolvedMediaFingerprint {
  absPath: string;
  fingerprint: string;
}

const VALID_PROJECT_SLUG_RE = /^[a-zA-Z0-9_-]{1,120}$/;
const EXTERNAL_OR_INLINE_SCHEME_RE = /^(?:https?|data|blob|ftp|mailto|javascript):/i;
const WINDOWS_DRIVE_PATH_RE = /^[a-zA-Z]:[\\/]/;
const GENERIC_URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const PROJECT_RELATIVE_SUBDIRS: readonly string[] = [
  '',
  'media',
  'media/images',
  'media/stock',
  'media/ai_images',
  'media/ai_videos',
  'media/videos',
  'media/motion',
  'images',
  'custom_html',
  'custom_scenes',
  'motion',
];

const fingerprintCache = new Map<string, FingerprintCacheEntry>();
let cacheHits = 0;
let cacheMisses = 0;

function setCachedFingerprint(absPath: string, entry: FingerprintCacheEntry): void {
  if (fingerprintCache.size >= FINGERPRINT_CACHE_MAX_ENTRIES && !fingerprintCache.has(absPath)) {
    const oldestKey = fingerprintCache.keys().next().value;
    if (oldestKey !== undefined) {
      fingerprintCache.delete(oldestKey);
    }
  }
  fingerprintCache.set(absPath, entry);
}

export function clearMediaFingerprintCache(): void {
  fingerprintCache.clear();
  cacheHits = 0;
  cacheMisses = 0;
  clearDHashCache();
}

export function getMediaFingerprintCacheStats(): {
  size: number;
  hits: number;
  misses: number;
} {
  return {
    size: fingerprintCache.size,
    hits: cacheHits,
    misses: cacheMisses,
  };
}

export function fingerprintToMediaKey(fingerprint: string): string {
  return `fp:${fingerprint.trim().toLowerCase()}`;
}

export function shortFingerprint(fingerprint: string, hexChars = 12): string {
  const parts = String(fingerprint || '').split(':');
  const digest = parts.length >= 2 ? parts[1] : parts[0];
  const cleanHex = digest.trim().slice(0, Math.max(6, hexChars));
  return cleanHex ? `SHA-256:${cleanHex}` : 'SHA-256';
}

function resolveInsideDir(baseDir: string, ...segments: string[]): string | null {
  if (!baseDir || baseDir.includes('\0')) return null;
  for (const seg of segments) {
    if (typeof seg !== 'string' || seg.includes('\0')) return null;
  }
  const root = path.resolve(baseDir);
  const candidate = path.resolve(root, ...segments);
  if (candidate === root) return candidate;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (!candidate.startsWith(prefix)) return null;
  return candidate;
}

function existingRegularFileOrNull(candidatePath: string | null): string | null {
  if (!candidatePath || candidatePath.includes('\0')) return null;
  try {
    const abs = path.resolve(candidatePath);
    const stat = fs.statSync(abs);
    return stat.isFile() ? abs : null;
  } catch {
    return null;
  }
}

function safeDecodePathSegments(rawPath: string): string | null {
  const segments = rawPath.split('/');
  const decoded: string[] = [];
  for (const seg of segments) {
    if (!seg) continue;
    let d: string;
    try {
      d = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (!d || d.includes('\0') || d.includes('/') || d.includes('\\') || d === '..' || d === '.') {
      return null;
    }
    decoded.push(d);
  }
  return decoded.length > 0 ? decoded.join('/') : null;
}

function updateHashFromFdRange(
  fd: number,
  offset: number,
  length: number,
  hash: crypto.Hash
): boolean {
  if (length <= 0) return true;
  const bufSize = Math.min(length, STREAM_READ_BUFFER_BYTES);
  const buffer = Buffer.allocUnsafe(bufSize);
  let remaining = length;
  let position = offset;

  while (remaining > 0) {
    const toRead = Math.min(remaining, bufSize);
    const bytesRead = fs.readSync(fd, buffer, 0, toRead, position);
    if (bytesRead <= 0) return false;
    hash.update(bytesRead === bufSize ? buffer : buffer.subarray(0, bytesRead));
    position += bytesRead;
    remaining -= bytesRead;
  }

  return true;
}

/**
 * Computes the deterministic content fingerprint for an in-memory Buffer using the exact same
 * size + SHA-256 algorithm as `computeMediaFileFingerprint`.
 * Returns `null` for empty/invalid buffers.
 */
export function computeBufferFingerprint(buf: Buffer): string | null {
  if (!Buffer.isBuffer(buf) || buf.length <= 0) return null;
  const size = buf.length;
  const hash = crypto.createHash('sha256');

  if (size <= FULL_HASH_MAX_BYTES) {
    hash.update(buf);
  } else {
    const midOffset = Math.floor((size - LARGE_FILE_SAMPLE_CHUNK_BYTES) / 2);
    const endOffset = size - LARGE_FILE_SAMPLE_CHUNK_BYTES;
    hash.update(buf.subarray(0, LARGE_FILE_SAMPLE_CHUNK_BYTES));
    hash.update(buf.subarray(midOffset, midOffset + LARGE_FILE_SAMPLE_CHUNK_BYTES));
    hash.update(buf.subarray(endOffset, size));
  }

  return `${size}:${hash.digest('hex')}`;
}

/**
 * Computes a deterministic, `mtimeMs + size`-cached content fingerprint (`<size>:<sha256>`)
 * for a local media file on disk.
 *
 * - Files <= 32 MB: full SHA-256 over all bytes (`size:fullSha256`).
 * - Files > 32 MB: constant-cost SHA-256 over first 2 MB + middle 2 MB + last 2 MB.
 * - Never throws; returns `null` for missing, non-regular, unreadable, or 0-byte files.
 */
export function computeMediaFileFingerprint(filePath: string): string | null {
  if (typeof filePath !== 'string') return null;
  const trimmed = filePath.trim();
  if (!trimmed || trimmed.includes('\0')) return null;

  const absPath = path.resolve(trimmed);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size <= 0) {
    return null;
  }

  const cached = fingerprintCache.get(absPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    cacheHits += 1;
    return cached.fingerprint;
  }

  cacheMisses += 1;
  let fd: number | null = null;
  try {
    fd = fs.openSync(absPath, 'r');
    const hash = crypto.createHash('sha256');
    const size = stat.size;

    if (size <= FULL_HASH_MAX_BYTES) {
      if (!updateHashFromFdRange(fd, 0, size, hash)) {
        return null;
      }
    } else {
      const midOffset = Math.floor((size - LARGE_FILE_SAMPLE_CHUNK_BYTES) / 2);
      const endOffset = size - LARGE_FILE_SAMPLE_CHUNK_BYTES;
      const okFirst = updateHashFromFdRange(fd, 0, LARGE_FILE_SAMPLE_CHUNK_BYTES, hash);
      const okMid = okFirst && updateHashFromFdRange(fd, midOffset, LARGE_FILE_SAMPLE_CHUNK_BYTES, hash);
      const okEnd = okMid && updateHashFromFdRange(fd, endOffset, LARGE_FILE_SAMPLE_CHUNK_BYTES, hash);
      if (!okEnd) {
        return null;
      }
    }

    const fingerprint = `${size}:${hash.digest('hex')}`;
    setCachedFingerprint(absPath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      fingerprint,
    });
    return fingerprint;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

/**
 * Safely resolves `/api/...`, `local://...`, relative project paths, `media/`,
 * `media-library/`, or absolute local paths into an existing regular file path on disk.
 *
 * - Never throws.
 * - Immediately returns `null` for external HTTP/HTTPS/data/blob URLs, path-traversal attempts,
 *   or missing files.
 */
export function resolveLocalMediaPath(
  rawRef: unknown,
  ctx?: LocalMediaPathResolveContext
): string | null {
  if (typeof rawRef !== 'string') return null;
  const rawTrimmed = rawRef.trim();
  if (!rawTrimmed || rawTrimmed.includes('\0')) return null;

  if (EXTERNAL_OR_INLINE_SCHEME_RE.test(rawTrimmed)) {
    return null;
  }

  // Strip URL fragment and query string
  const cleaned = rawTrimmed.split('#')[0].split('?')[0].trim();
  if (!cleaned || cleaned.includes('\0')) return null;

  // 1) local://<id|filename>
  if (/^local:\/\//i.test(cleaned)) {
    const rawToken = cleaned.slice('local://'.length).trim();
    if (!rawToken) return null;
    let token = rawToken;
    try {
      token = decodeURIComponent(rawToken);
    } catch {
      // keep raw token
    }
    if (!token || token.includes('\0')) return null;
    if (ctx?.localLibraryLookup) {
      const lookedUp = ctx.localLibraryLookup(token);
      const hit = existingRegularFileOrNull(lookedUp ?? null);
      if (hit) return hit;
    }
    if (ctx?.mediaLibraryDir) {
      const hit = existingRegularFileOrNull(resolveInsideDir(ctx.mediaLibraryDir, token));
      if (hit) return hit;
    }
    return null;
  }

  // 2) /api/local-library/file/<id>
  const localLibApiMatch = cleaned.match(/^\/api\/local-library\/file\/([^/]+)$/i);
  if (localLibApiMatch) {
    let id = localLibApiMatch[1];
    try {
      id = decodeURIComponent(id);
    } catch {
      return null;
    }
    if (!id || id.includes('/') || id.includes('\\') || id.includes('..') || id.includes('\0')) {
      return null;
    }
    if (ctx?.localLibraryLookup) {
      const lookedUp = ctx.localLibraryLookup(id);
      return existingRegularFileOrNull(lookedUp ?? null);
    }
    return null;
  }

  // 3) /api/projects/<slug>/media/<subpath>
  const projectMediaApiMatch = cleaned.match(/^\/api\/projects\/([^/]+)\/media\/(.+)$/i);
  if (projectMediaApiMatch) {
    let slug = projectMediaApiMatch[1];
    try {
      slug = decodeURIComponent(slug).trim();
    } catch {
      return null;
    }
    if (!VALID_PROJECT_SLUG_RE.test(slug)) return null;

    const decodedSubPath = safeDecodePathSegments(projectMediaApiMatch[2]);
    if (!decodedSubPath) return null;

    const candidateMediaRoots: string[] = [];
    if (ctx?.projectDir && (!ctx.projectSlug || ctx.projectSlug === slug)) {
      candidateMediaRoots.push(path.resolve(ctx.projectDir, 'media'));
    }
    if (ctx?.projectsRoot) {
      const rootMedia = resolveInsideDir(ctx.projectsRoot, slug, 'media');
      if (rootMedia) candidateMediaRoots.push(rootMedia);
    } else if (ctx?.projectDir) {
      const inferredRoot = path.dirname(path.resolve(ctx.projectDir));
      const siblingMedia = resolveInsideDir(inferredRoot, slug, 'media');
      if (siblingMedia) candidateMediaRoots.push(siblingMedia);
    }

    for (const mediaRoot of candidateMediaRoots) {
      const confined = resolveInsideDir(mediaRoot, decodedSubPath);
      const hit = existingRegularFileOrNull(confined);
      if (hit) return hit;
    }
    return null;
  }

  // Reject any other /api/... route rather than treating it as a filesystem path
  if (/^\/api\//i.test(cleaned)) {
    return null;
  }

  // Reject unknown URI schemes while allowing Windows drive letters (e.g. C:\...)
  if (!WINDOWS_DRIVE_PATH_RE.test(cleaned) && GENERIC_URI_SCHEME_RE.test(cleaned)) {
    return null;
  }

  // 4) Absolute local path (POSIX or Windows drive)
  if (path.isAbsolute(cleaned) || WINDOWS_DRIVE_PATH_RE.test(cleaned)) {
    const absHit = existingRegularFileOrNull(cleaned);
    if (absHit) return absHit;
  }

  // 5) Relative path inside projectDir / mediaLibraryDir / projectsRoot
  const normalizedRel = cleaned
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/');

  if (!normalizedRel) return null;

  const effectiveProjectDir =
    ctx?.projectDir ||
    (ctx?.projectsRoot && ctx?.projectSlug && VALID_PROJECT_SLUG_RE.test(ctx.projectSlug)
      ? resolveInsideDir(ctx.projectsRoot, ctx.projectSlug)
      : null);

  if (effectiveProjectDir) {
    for (const sub of PROJECT_RELATIVE_SUBDIRS) {
      const candidate = sub
        ? resolveInsideDir(effectiveProjectDir, sub, normalizedRel)
        : resolveInsideDir(effectiveProjectDir, normalizedRel);
      const hit = existingRegularFileOrNull(candidate);
      if (hit) return hit;
    }
  }

  if (ctx?.mediaLibraryDir) {
    const libCandidates = [normalizedRel];
    if (normalizedRel.toLowerCase().startsWith('media-library/')) {
      libCandidates.push(normalizedRel.slice('media-library/'.length));
    }
    for (const cand of libCandidates) {
      if (!cand) continue;
      const hit = existingRegularFileOrNull(resolveInsideDir(ctx.mediaLibraryDir, cand));
      if (hit) return hit;
    }
  }

  if (ctx?.localLibraryLookup) {
    const base = path.posix.basename(normalizedRel);
    if (base) {
      const lookedUp = ctx.localLibraryLookup(base);
      const hit = existingRegularFileOrNull(lookedUp ?? null);
      if (hit) return hit;
    }
  }

  return null;
}

/**
 * Convenience helper: resolves a local media reference to disk and computes its cached
 * SHA-256 content fingerprint. Returns `null` if unresolvable, remote, missing, or empty.
 */
export function computeMediaRefFingerprint(
  rawRef: unknown,
  ctx?: LocalMediaPathResolveContext
): ResolvedMediaFingerprint | null {
  const absPath = resolveLocalMediaPath(rawRef, ctx);
  if (!absPath) return null;
  const fingerprint = computeMediaFileFingerprint(absPath);
  if (!fingerprint) return null;
  return { absPath, fingerprint };
}

// ---------------------------------------------------------------------------
// v4.7.2: Universal Scene Media Reference Extractor (including motionSpec.data)
// ---------------------------------------------------------------------------

export const MOTION_DATA_IMAGE_KEYS = [
  'imagePath',
  'backdropPath',
  'backgroundImage',
  'photoPath',
  'sourceImage',
  'imageUrl',
  'leftImagePath',
  'rightImagePath',
  'sourceFile',
  'localPath',
] as const;

export interface SceneMediaRefItem {
  raw: string;
  sourceField: string;
}

const INLINE_NON_FILE_URI_RE = /^(?:data|blob|javascript|mailto):/i;
const LOCAL_PREVIEW_URL_RE = /^(?:\/api\/projects\/[^/]+\/media\/|\/api\/local-library\/file\/|local:\/\/)/i;

function normalizeSceneRefDedupeKey(raw: string): string {
  return raw
    .trim()
    .split('#')[0]
    .split('?')[0]
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/\/{2,}/g, '/')
    .trim()
    .toLowerCase();
}

/**
 * Extracts all media path references from a scene object (deduplicated within the same scene):
 *  - `scene.filename`, `scene.imagePath`, `scene.videoPath`
 *  - Local `scene.previewUrl` (`/api/projects/.../media/...`, `/api/local-library/file/...`, `local://...`)
 *  - `scene.motionSpec?.renderedPath`
 *  - `scene.motionSpec?.data` string paths (`imagePath`, `backdropPath`, `backgroundImage`,
 *    `photoPath`, `sourceImage`, `imageUrl`, `leftImagePath`, `rightImagePath`, `sourceFile`, `localPath`)
 *  - `scene.motionSpec?.data?.images[]` string paths (or object entries with `path`/`imagePath`/`src`/`url`)
 *  - `scene.videoClips[].path` (plus `videoPath`, `filename`)
 */
export function extractSceneMediaRefs(scene: unknown): SceneMediaRefItem[] {
  if (!scene || typeof scene !== 'object') return [];
  const sc = scene as Record<string, unknown>;
  const results: SceneMediaRefItem[] = [];
  const seenKeys = new Set<string>();

  const pushRef = (raw: unknown, sourceField: string) => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes('\0')) return;
    if (INLINE_NON_FILE_URI_RE.test(trimmed)) return;
    const key = normalizeSceneRefDedupeKey(trimmed);
    if (!key || seenKeys.has(key)) return;
    seenKeys.add(key);
    results.push({ raw: trimmed, sourceField });
  };

  pushRef(sc.filename, 'filename');
  pushRef(sc.imagePath, 'imagePath');
  pushRef(sc.videoPath, 'videoPath');

  if (typeof sc.previewUrl === 'string' && LOCAL_PREVIEW_URL_RE.test(sc.previewUrl.trim())) {
    pushRef(sc.previewUrl, 'previewUrl');
  }

  const ms = sc.motionSpec && typeof sc.motionSpec === 'object' ? (sc.motionSpec as Record<string, unknown>) : null;
  if (ms) {
    pushRef(ms.renderedPath, 'motionSpec.renderedPath');
    const msData = ms.data && typeof ms.data === 'object' ? (ms.data as Record<string, unknown>) : null;
    if (msData) {
      for (const key of MOTION_DATA_IMAGE_KEYS) {
        pushRef(msData[key], `motionSpec.data.${key}`);
      }
      if (Array.isArray(msData.images)) {
        for (let i = 0; i < msData.images.length; i += 1) {
          const entry = msData.images[i];
          if (typeof entry === 'string') {
            pushRef(entry, `motionSpec.data.images[${i}]`);
          } else if (entry && typeof entry === 'object') {
            const obj = entry as Record<string, unknown>;
            pushRef(obj.path, `motionSpec.data.images[${i}].path`);
            pushRef(obj.imagePath, `motionSpec.data.images[${i}].imagePath`);
            pushRef(obj.src, `motionSpec.data.images[${i}].src`);
            pushRef(obj.url, `motionSpec.data.images[${i}].url`);
          }
        }
      }
    }
  }

  if (Array.isArray(sc.videoClips)) {
    for (let i = 0; i < sc.videoClips.length; i += 1) {
      const clip = sc.videoClips[i];
      if (typeof clip === 'string') {
        pushRef(clip, `videoClips[${i}]`);
      } else if (clip && typeof clip === 'object') {
        const cl = clip as Record<string, unknown>;
        pushRef(cl.path, `videoClips[${i}].path`);
        pushRef(cl.videoPath, `videoClips[${i}].videoPath`);
        pushRef(cl.filename, `videoClips[${i}].filename`);
      }
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// v4.7.2: 0-Quota Cross-Format 64-Bit Perceptual Hash (dHash via ffmpeg)
// ---------------------------------------------------------------------------

export const DHASH_MAX_HAMMING_DISTANCE = 4;
export const DHASH_MIN_GRAY_STDDEV = 10;
export const DHASH_MIN_ACTIVE_BITS = 4; // Reject <= 3 ones or >= 61 ones (near-constant gradients)
export const DHASH_DEFAULT_TIMEOUT_MS = 8_000;
export const DHASH_DEFAULT_CONCURRENCY = 6;
const DHASH_VIDEO_SEEK_SEC = 0.4;
const DHASH_HEX_RE = /^[0-9a-f]{16}$/i;

const DHASH_IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.bmp',
  '.tif',
  '.tiff',
  '.avif',
]);

const DHASH_VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.webm',
  '.mkv',
  '.m4v',
  '.avi',
  '.wmv',
  '.ts',
  '.mts',
]);

interface DHashCacheEntry {
  mtimeMs: number;
  size: number;
  dhash: string | null;
}

const dHashCache = new Map<string, DHashCacheEntry>();
let dHashCacheHits = 0;
let dHashCacheMisses = 0;
let ffmpegMissingForDHash = false;

function setCachedDHash(absPath: string, entry: DHashCacheEntry): void {
  if (dHashCache.size >= FINGERPRINT_CACHE_MAX_ENTRIES && !dHashCache.has(absPath)) {
    const oldestKey = dHashCache.keys().next().value;
    if (oldestKey !== undefined) {
      dHashCache.delete(oldestKey);
    }
  }
  dHashCache.set(absPath, entry);
}

export function clearDHashCache(): void {
  dHashCache.clear();
  dHashCacheHits = 0;
  dHashCacheMisses = 0;
  ffmpegMissingForDHash = false;
}

export function getDHashCacheStats(): {
  size: number;
  hits: number;
  misses: number;
} {
  return {
    size: dHashCache.size,
    hits: dHashCacheHits,
    misses: dHashCacheMisses,
  };
}

export function isVisualMediaFilePath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return DHASH_IMAGE_EXTENSIONS.has(ext) || DHASH_VIDEO_EXTENSIONS.has(ext);
}

/**
 * Computes a 64-bit horizontal difference hash (dHash) from a 9x8 (72-byte) 8-bit grayscale frame.
 *
 * False-positive shield:
 *  - Returns `null` if grayscale pixel standard deviation < `DHASH_MIN_GRAY_STDDEV` (10)
 *    (black fade-ins, solid-color slates, ultra-low-contrast frames).
 *  - Returns `null` if the resulting 64-bit hash has <= 3 or >= 61 set bits (near-monotonic ramp).
 */
export function computeDHashFromGray9x8(pixels: Uint8Array | Buffer): string | null {
  if (!pixels || pixels.length < 72) return null;

  let sum = 0;
  for (let i = 0; i < 72; i += 1) {
    sum += pixels[i];
  }
  const mean = sum / 72;

  let varianceSum = 0;
  for (let i = 0; i < 72; i += 1) {
    const diff = pixels[i] - mean;
    varianceSum += diff * diff;
  }
  const stdDev = Math.sqrt(varianceSum / 72);
  if (!Number.isFinite(stdDev) || stdDev < DHASH_MIN_GRAY_STDDEV) {
    return null;
  }

  let hash = 0n;
  let onesCount = 0;
  for (let row = 0; row < 8; row += 1) {
    const rowOffset = row * 9;
    for (let col = 0; col < 8; col += 1) {
      const bit = pixels[rowOffset + col] > pixels[rowOffset + col + 1] ? 1n : 0n;
      hash = (hash << 1n) | bit;
      if (bit === 1n) onesCount += 1;
    }
  }

  if (onesCount < DHASH_MIN_ACTIVE_BITS || onesCount > 64 - DHASH_MIN_ACTIVE_BITS) {
    return null;
  }

  return hash.toString(16).padStart(16, '0');
}

/**
 * v5.2.13: Computes a 64-bit vertical difference hash (`vDHash`, top -> bottom)
 * from an 8x9 (72-byte) 8-bit grayscale frame.
 *
 * False-positive shield mirrors `computeDHashFromGray9x8`:
 *  - Rejects low-contrast frames (`stdDev < DHASH_MIN_GRAY_STDDEV`).
 *  - Rejects near-monotonic vertical ramps (`onesCount < 4` or `> 60`).
 */
export function computeVerticalDHashFromGray8x9(gray8x9: Uint8Array | Buffer): string | null {
  if (!gray8x9 || gray8x9.length < 72) return null;

  let sum = 0;
  for (let i = 0; i < 72; i += 1) {
    sum += gray8x9[i];
  }
  const mean = sum / 72;

  let varianceSum = 0;
  for (let i = 0; i < 72; i += 1) {
    const diff = gray8x9[i] - mean;
    varianceSum += diff * diff;
  }
  const stdDev = Math.sqrt(varianceSum / 72);
  if (!Number.isFinite(stdDev) || stdDev < DHASH_MIN_GRAY_STDDEV) {
    return null;
  }

  let hash = 0n;
  let onesCount = 0;
  for (let row = 0; row < 8; row += 1) {
    const topOffset = row * 8;
    const bottomOffset = (row + 1) * 8;
    for (let col = 0; col < 8; col += 1) {
      const bit = gray8x9[topOffset + col] > gray8x9[bottomOffset + col] ? 1n : 0n;
      hash = (hash << 1n) | bit;
      if (bit === 1n) onesCount += 1;
    }
  }

  if (onesCount < DHASH_MIN_ACTIVE_BITS || onesCount > 64 - DHASH_MIN_ACTIVE_BITS) {
    return null;
  }

  return hash.toString(16).padStart(16, '0');
}

const RGB8X8_BYTE_LEN = 8 * 8 * 3; // 192 bytes
const RGB8X8_HEX_RE = /^[0-9a-f]{384}$/i;

function coerceRgb8x8Bytes(input: Uint8Array | Buffer | string | null | undefined): Uint8Array | null {
  if (!input) return null;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!RGB8X8_HEX_RE.test(trimmed)) return null;
    return Buffer.from(trimmed, 'hex');
  }
  if (input instanceof Uint8Array) {
    return input.length >= RGB8X8_BYTE_LEN ? input : null;
  }
  return null;
}

/**
 * v5.2.13: Computes Mean Absolute Difference (0..255) between two 8x8 RGB color grids
 * (192 bytes each, accepted as `Uint8Array`/`Buffer` or 384-char hex string).
 * Returns `255` when either input is missing or invalid.
 */
export function computeRgbMeanAbsDiff(
  rgbA: Uint8Array | Buffer | string | null | undefined,
  rgbB: Uint8Array | Buffer | string | null | undefined
): number {
  const bytesA = coerceRgb8x8Bytes(rgbA);
  const bytesB = coerceRgb8x8Bytes(rgbB);
  if (!bytesA || !bytesB) return 255;

  let diffSum = 0;
  for (let i = 0; i < RGB8X8_BYTE_LEN; i += 1) {
    diffSum += Math.abs(bytesA[i] - bytesB[i]);
  }
  return Number((diffSum / RGB8X8_BYTE_LEN).toFixed(2));
}

/**
 * Computes the Hamming distance (0..64) between two 16-char hex 64-bit dHash strings.
 * Returns `64` if either hash is invalid.
 */
export function dHashHammingDistance(hashA: string, hashB: string): number {
  if (typeof hashA !== 'string' || typeof hashB !== 'string') return 64;
  const a = hashA.trim();
  const b = hashB.trim();
  if (!DHASH_HEX_RE.test(a) || !DHASH_HEX_RE.test(b)) return 64;
  let xor = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let dist = 0;
  while (xor !== 0n) {
    xor &= xor - 1n;
    dist += 1;
  }
  return dist;
}

function extractGray9x8ViaFfmpeg(
  absPath: string,
  seekSec: number | null,
  timeoutMs: number
): Promise<{ pixels: Buffer | null; enoent?: boolean }> {
  return new Promise((resolve) => {
    const args: string[] = ['-nostdin', '-hide_banner', '-loglevel', 'error'];
    if (seekSec !== null && seekSec > 0) {
      args.push('-ss', String(seekSec));
    }
    args.push(
      '-i',
      absPath,
      '-frames:v',
      '1',
      '-an',
      '-sn',
      '-dn',
      '-vf',
      'scale=9:8:flags=area,format=gray',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1'
    );

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('ffmpeg', args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      resolve({ pixels: null, enoent: code === 'ENOENT' });
      return;
    }

    let settled = false;
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const MAX_STDOUT_BYTES = 4096;

    const finish = (result: { pixels: Buffer | null; enoent?: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore kill error
      }
      finish({ pixels: null });
    }, Math.max(1000, timeoutMs));

    child.stdout?.on('data', (chunk: Buffer) => {
      if (totalBytes >= MAX_STDOUT_BYTES) return;
      chunks.push(chunk);
      totalBytes += chunk.length;
    });

    // Drain stderr so child process can never block on full stderr buffer
    child.stderr?.on('data', () => {
      // intentionally drained
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      finish({ pixels: null, enoent: err?.code === 'ENOENT' });
    });

    child.on('close', (code) => {
      if (code === 0 && totalBytes >= 72) {
        const merged = Buffer.concat(chunks, totalBytes);
        finish({ pixels: merged.subarray(0, 72) });
      } else {
        finish({ pixels: null });
      }
    });
  });
}

/**
 * Computes a cached 64-bit visual perceptual hash (`dHash`) for a local image or video file
 * using `ffmpeg` (0 LLM quota).
 *
 * - Cached by `(absPath, mtimeMs, size)`.
 * - Videos seek to `0.4s` first (to bypass black fade-ins), falling back to `0s` if frame extraction fails.
 * - Never throws; silently returns `null` if `ffmpeg` is missing, file is unreadable, or frame is low-contrast.
 */
export async function computeMediaFileDHash(
  filePath: string,
  options?: { timeoutMs?: number }
): Promise<string | null> {
  if (typeof filePath !== 'string') return null;
  const trimmed = filePath.trim();
  if (!trimmed || trimmed.includes('\0')) return null;

  const absPath = path.resolve(trimmed);
  if (!isVisualMediaFilePath(absPath)) return null;

  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size <= 0) return null;

  const cached = dHashCache.get(absPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    dHashCacheHits += 1;
    return cached.dhash;
  }

  if (ffmpegMissingForDHash) {
    return null;
  }

  dHashCacheMisses += 1;
  const timeoutMs = options?.timeoutMs ?? DHASH_DEFAULT_TIMEOUT_MS;
  const ext = path.extname(absPath).toLowerCase();
  const isVideo = DHASH_VIDEO_EXTENSIONS.has(ext);

  let pixels: Buffer | null = null;
  if (isVideo) {
    const firstTry = await extractGray9x8ViaFfmpeg(absPath, DHASH_VIDEO_SEEK_SEC, timeoutMs);
    if (firstTry.enoent) {
      ffmpegMissingForDHash = true;
      return null;
    }
    pixels = firstTry.pixels;
    if (!pixels) {
      const fallbackTry = await extractGray9x8ViaFfmpeg(absPath, 0, timeoutMs);
      if (fallbackTry.enoent) {
        ffmpegMissingForDHash = true;
        return null;
      }
      pixels = fallbackTry.pixels;
    }
  } else {
    const imgTry = await extractGray9x8ViaFfmpeg(absPath, null, timeoutMs);
    if (imgTry.enoent) {
      ffmpegMissingForDHash = true;
      return null;
    }
    pixels = imgTry.pixels;
  }

  const dhash = pixels ? computeDHashFromGray9x8(pixels) : null;
  setCachedDHash(absPath, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    dhash,
  });
  return dhash;
}

/**
 * Computes `dHash` values for a list of local media paths with bounded concurrency.
 * Returns a `Map<resolvedAbsPath, string | null>`. Never throws.
 */
export async function computeMediaFilesDHashBatch(
  filePaths: string[],
  options?: { concurrency?: number; timeoutMs?: number }
): Promise<Map<string, string | null>> {
  const uniquePaths = Array.from(
    new Set(
      filePaths
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0 && !p.includes('\0'))
        .map((p) => path.resolve(p.trim()))
    )
  );
  const results = new Map<string, string | null>();
  if (uniquePaths.length === 0) return results;

  const concurrency = Math.max(1, Math.min(16, Math.floor(options?.concurrency ?? DHASH_DEFAULT_CONCURRENCY)));
  let nextIdx = 0;

  const worker = async () => {
    while (nextIdx < uniquePaths.length) {
      const idx = nextIdx;
      nextIdx += 1;
      const absPath = uniquePaths[idx];
      const dhash = await computeMediaFileDHash(absPath, { timeoutMs: options?.timeoutMs });
      results.set(absPath, dhash);
    }
  };

  const workerCount = Math.min(concurrency, uniquePaths.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
