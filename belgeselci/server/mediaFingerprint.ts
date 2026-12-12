/**
 * v4.7.1: 0-Quota SHA-256 Content-Fingerprint Duplicate Media Shield
 *
 * Computes deterministic, cached content fingerprints (`<size>:<sha256>`) for local media files:
 *  - Files <= 32 MB (all images and short clips): full-file SHA-256 (`size:sha256(allBytes)`).
 *  - Files > 32 MB (large videos): constant-cost sampled SHA-256
 *    (`size:sha256(first 2MB + middle 2MB + last 2MB)`).
 *  - In-memory `Map<absPath, { mtimeMs, size, fingerprint }>` cache avoids redundant disk reads
 *    whenever `mtimeMs` and `size` are unchanged.
 *  - Safe local URL/path resolver (`resolveLocalMediaPath`) handles `/api/projects/:slug/media/...`,
 *    `/api/local-library/file/:id`, `local://<id>`, relative project paths, `media/`,
 *    `media-library/`, and existing absolute local paths without ever throwing or fetching remote URLs.
 */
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
