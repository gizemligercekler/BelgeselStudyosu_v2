/**
 * v4.9.7 — Single-Screen Media Archive Management Center (`media-library/`)
 *
 * Security & Isolation Guarantees:
 *  - Every project's `projects/<slug>/media/` directory is a permanent isolated copy.
 *  - Exporting from a project to `media-library/` ALWAYS copies independently (never moves/deletes project files)
 *    with SHA-256 deduplication (`mediaFingerprint.ts` / `mediaIntakeClassifier.ts`).
 *  - Deleting from the archive ONLY ever unlinks files strictly confined inside `mediaLibraryRoot`
 *    (strict lexical + realpath symlink root-jail; path traversal and `projects/` are unconditionally blocked).
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeJsonFileAtomic } from './timelineIo.ts';
import {
  APPROVED_ARCHIVE_CATEGORIES_TR,
  auditArchiveItemsWithVision,
  buildCleanTurkishArchiveSlug,
  canonicalizeArchiveCategory,
  cleanArchiveItemNamesWithLlm,
  computeFileSha256,
  detectBrokenArchiveName,
  hasMojibake,
  IntakeLlmInvoker,
  IntakeVideoFrameExtractor,
  IntakeVisionInvoker,
  isMeaninglessFilename,
  isOfficialArchiveCategory,
  normalizeApprovedArchiveEra,
  OFFICIAL_ARCHIVE_CATEGORIES,
  repairTurkishMojibake,
  safeMoveFile,
  sanitizeAsciiSlug,
  sanitizeCategoryFolderName,
  sanitizeCleanTurkishTitle,
} from './services/mediaIntakeClassifier.ts';
import {
  computeVisualSimilarityGroupsAsync,
  dismissVisualSimilarityPairs,
  isVisualFingerprintEntryFresh,
  persistVisualSimilarityGroupsCache,
  readVisualFingerprintCacheSync,
  scanVisualDuplicatesInArchive,
  ScanVisualDuplicatesResult,
  VisualMatchReason,
  VisualSimilarityGroup,
} from './services/mediaVisualSimilarity.ts';

export {
  canonicalizeArchiveCategory,
  hasMojibake,
  isOfficialArchiveCategory,
  OFFICIAL_ARCHIVE_CATEGORIES,
  repairTurkishMojibake,
};

function probeImageDimensionsSync(filePath: string): { width: number; height: number } | null {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(65536);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      if (bytesRead < 24) return null;

      // PNG: 8-byte signature + IHDR chunk (width at 16, height at 20)
      if (
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      ) {
        const width = buf.readUInt32BE(16);
        const height = buf.readUInt32BE(20);
        if (width > 0 && height > 0) return { width, height };
      }

      // JPEG: FF D8 ... SOF0..SOF3/SOF5..SOF7/SOF9..SOF11/SOF13..SOF15
      if (buf[0] === 0xff && buf[1] === 0xd8) {
        let offset = 2;
        while (offset + 9 < bytesRead) {
          if (buf[offset] !== 0xff) {
            offset += 1;
            continue;
          }
          const marker = buf[offset + 1];
          if (marker === 0xd9 || marker === 0xda) break;
          if (
            (marker >= 0xc0 && marker <= 0xc3) ||
            (marker >= 0xc5 && marker <= 0xc7) ||
            (marker >= 0xc9 && marker <= 0xcb) ||
            (marker >= 0xcd && marker <= 0xcf)
          ) {
            const height = buf.readUInt16BE(offset + 5);
            const width = buf.readUInt16BE(offset + 7);
            if (width > 0 && height > 0) return { width, height };
            break;
          }
          const segLen = buf.readUInt16BE(offset + 2);
          if (segLen < 2) break;
          offset += 2 + segLen;
        }
      }

      // WebP: RIFF....WEBP (VP8X / VP8L / VP8 )
      if (
        bytesRead >= 30 &&
        buf.toString('ascii', 0, 4) === 'RIFF' &&
        buf.toString('ascii', 8, 12) === 'WEBP'
      ) {
        const chunk = buf.toString('ascii', 12, 16);
        if (chunk === 'VP8X') {
          const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
          const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
          if (width > 0 && height > 0) return { width, height };
        } else if (chunk === 'VP8L' && buf[20] === 0x2f) {
          const bits = buf.readUInt32LE(21);
          const width = (bits & 0x3fff) + 1;
          const height = ((bits >> 14) & 0x3fff) + 1;
          if (width > 0 && height > 0) return { width, height };
        } else if (chunk === 'VP8 ') {
          const width = buf.readUInt16LE(26) & 0x3fff;
          const height = buf.readUInt16LE(28) & 0x3fff;
          if (width > 0 && height > 0) return { width, height };
        }
      }
      return null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export type ArchiveQualityFlag =
  | 'corrupt'
  | 'low_res'
  | 'non_16_9'
  | 'duplicate'
  | 'untagged'
  | 'bad_name'
  | 'ok';

export interface ArchiveLibraryRecord {
  id: string;
  filePath: string;
  filename: string;
  cleanName?: string;
  mediaKind: 'image' | 'video';
  category: string;
  era?: string;
  titleTr?: string;
  descriptionTr?: string;
  tagsTr?: string[];
  tagsEn?: string[];
  width?: number;
  height?: number;
  sizeBytes?: number;
  durationSec?: number;
  orientation?: string;
  qualityScore?: number;
  qualityDecision?: string;
  qualityNote?: string;
  sha256?: string;
  addedAt?: string;
  sourceProject?: string;
  deepAuditedAt?: string;
  deepAuditVersion?: string;
  [key: string]: unknown;
}

export interface ArchiveManagedItem {
  id: string;
  relPath: string;
  filename: string;
  mediaKind: 'image' | 'video';
  sizeBytes: number;
  mtimeMs: number;
  width: number;
  height: number;
  aspectRatio: number | null;
  durationSec: number | null;
  category: string;
  suggestedCategory?: string;
  hasNonOfficialCategory?: boolean;
  era: string;
  titleTr: string;
  descriptionTr?: string;
  tagsTr: string[];
  tagsEn: string[];
  qualityNote: string;
  qualityFlags: ArchiveQualityFlag[];
  hasProblem: boolean;
  hasBadName: boolean;
  badNameReasons?: string[];
  isDuplicate: boolean;
  duplicateGroupHash?: string;
  visualSimilarGroupId?: string;
  visualSimilarityPct?: number;
  visualMatchReason?: VisualMatchReason;
  deepAuditedAt?: string;
  deepAuditVersion?: string;
  sha256: string;
  indexed: boolean;
  previewUrl: string;
}

export interface ArchiveListStats {
  total: number;
  images: number;
  videos: number;
  ok: number;
  problematic: number;
  lowRes: number;
  non169: number;
  non16By9Count: number;
  duplicates: number;
  extraDuplicates: number;
  duplicateGroups: number;
  visualSimilarCount: number;
  visualSimilarGroups: number;
  unifiedSimilarCount: number;
  unifiedSimilarGroups: number;
  visualFingerprintsCached: number;
  unscannedVisualCount: number;
  deepAuditedCount: number;
  deepUnauditedCount: number;
  unauditedDeepCount: number;
  untagged: number;
  badNames: number;
  totalSizeBytes: number;
}

export interface ArchiveListFilters {
  kind?: 'all' | 'image' | 'video' | string;
  quality?:
    | 'all'
    | 'problematic'
    | 'non_16_9'
    | 'duplicate'
    | 'visual_similar'
    | 'similar_or_duplicate'
    | 'bad_name'
    | 'ok'
    | 'untagged'
    | string;
  category?: string;
  era?: string;
  search?: string;
}

export interface ArchiveListResponse {
  items: ArchiveManagedItem[];
  stats: ArchiveListStats;
  categories: string[];
  eras: string[];
}

export interface ArchivePatchInput {
  category?: string;
  era?: string;
  titleTr?: string;
  descriptionTr?: string;
  tagsTr?: string[];
  tagsEn?: string[];
  qualityNote?: string;
}

export interface ArchiveRenameInput extends ArchivePatchInput {
  titleTr: string;
  renameDiskFile?: boolean;
}

export interface ArchiveRenameResult {
  ok: true;
  item: ArchiveManagedItem;
  renamedOnDisk: boolean;
  oldFilename: string;
  newFilename: string;
  oldRelPath: string;
  newRelPath: string;
}

export interface ArchiveDeleteResult {
  ok: boolean;
  deletedCount: number;
  movedToRecycleBinCount?: number;
  deletedIds: string[];
  deletedRelPaths: string[];
  rejected: Array<{ target: string; reason: string }>;
}

export interface ArchiveExportApprovedResult {
  ok: boolean;
  projectSlug: string;
  exportedCount: number;
  skippedDuplicateCount: number;
  skippedLowQualityOrExcludedCount: number;
  exportedItems: Array<{
    id: string;
    sourceRelPath: string;
    archiveRelPath: string;
    category: string;
    mediaKind: 'image' | 'video';
  }>;
  summaryTr: string;
}

export interface ArchiveDeduplicateResult {
  ok: boolean;
  duplicateGroups: number;
  keptCount: number;
  deletedCount: number;
  freedBytes: number;
  keptRelPaths: string[];
  deletedRelPaths: string[];
  deletedIds: string[];
  rejected: Array<{ target: string; reason: string }>;
  summaryTr: string;
}

export interface ArchiveCopyPackResult {
  ok: boolean;
  copyOnly: true;
  copiedCount: number;
  skippedCount: number;
  targetFolderName: string;
  targetFolderRelPath: string;
  targetFolderAbsPath: string;
  manifestRelPath: string;
  manifestAbsPath: string;
  copiedItems: Array<{
    id: string;
    sourceRelPath: string;
    sourceFilename: string;
    copiedRelPath: string;
    copiedFilename: string;
    width: number;
    height: number;
    aspectRatio: number | null;
    category: string;
    titleTr: string;
  }>;
  summaryTr: string;
}

export const NANO_BANANA_PACK_DIR_NAME = '_nano_banana_16_9_paket';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.m4v', '.mkv']);
const SKIP_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  '_trash',
  '__pycache__',
  '.cache',
  NANO_BANANA_PACK_DIR_NAME,
]);
const UNTAGGED_CATEGORIES = new Set(['', 'genel', 'uncategorized', '_bekleyen', 'bekleyen', 'other', 'diger']);
const OFFICIAL_CLOSED_CATEGORY_IDS = new Set(APPROVED_ARCHIVE_CATEGORIES_TR.map((c) => c.id.toLowerCase()));
const PENDING_INTAKE_OR_UNTAGGED_FOLDERS = new Set([
  '',
  'yeni_kategoriler',
  '_yz_arsiv',
  'genel',
  'uncategorized',
  '_bekleyen',
  'bekleyen',
  'other',
  'diger',
]);
const QUARANTINE_FOLDERS = new Set(['_manuel_inceleme', '_elenenler', '_quarantine_duplicates', '_trash']);

function getRecordPath(rec: unknown): string {
  if (!rec || typeof rec !== 'object') return '';
  const obj = rec as Record<string, unknown>;
  if (typeof obj.filePath === 'string' && obj.filePath.trim()) return obj.filePath.trim();
  if (typeof obj.path === 'string' && obj.path.trim()) return obj.path.trim();
  return '';
}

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

/**
 * Strictly confines a relative or candidate path inside `mediaLibraryRoot`.
 * Blocks null bytes, `..` traversal, symlink escapes, root directory itself,
 * and any path containing `projects/` outside `mediaLibraryRoot`.
 */
export function resolveStrictlyInsideMediaLibrary(
  mediaLibraryRoot: string,
  candidatePath: string
): { safe: true; absPath: string; relPath: string } | { safe: false; reason: string } {
  const raw = String(candidatePath || '').trim();
  if (!raw || raw.includes('\0')) {
    return { safe: false, reason: 'Geçersiz veya boş dosya yolu.' };
  }

  const rootReal = getRealRoot(mediaLibraryRoot);

  // Reject explicit traversal segments immediately when relative
  if (!path.isAbsolute(raw)) {
    const normalizedRel = raw.replace(/\\/g, '/');
    const parts = normalizedRel.split('/');
    if (parts.some((seg) => seg === '..')) {
      return { safe: false, reason: 'Dizin dışına çıkış (path traversal) engellendi.' };
    }
  }

  const resolvedLexical = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootReal, raw);
  if (resolvedLexical === rootReal) {
    return { safe: false, reason: 'Arşiv kök klasörü silinemez.' };
  }
  if (!resolvedLexical.startsWith(rootReal + path.sep)) {
    return { safe: false, reason: 'Hedef dosya media-library dışındadır (erişim reddedildi).' };
  }

  // Symlink confinement check: if path exists, verify lstat and realpath stay inside rootReal
  if (fs.existsSync(resolvedLexical)) {
    try {
      const lst = fs.lstatSync(resolvedLexical);
      if (lst.isSymbolicLink()) {
        const targetReal = fs.realpathSync(resolvedLexical);
        if (!targetReal.startsWith(rootReal + path.sep)) {
          return { safe: false, reason: 'Symlink arşiv kök klasörü dışına taşıyor (engellendi).' };
        }
      }
      const realTarget = fs.realpathSync(resolvedLexical);
      if (realTarget === rootReal || !realTarget.startsWith(rootReal + path.sep)) {
        return { safe: false, reason: 'Gerçek dosya yolu media-library dışındadır (engellendi).' };
      }
    } catch {
      return { safe: false, reason: 'Dosya gerçek yolu doğrulanamadı (engellendi).' };
    }
  } else {
    // Also verify nearest existing ancestor is inside rootReal
    let probe = path.dirname(resolvedLexical);
    while (probe && probe !== path.dirname(probe) && !fs.existsSync(probe)) {
      probe = path.dirname(probe);
    }
    if (fs.existsSync(probe)) {
      try {
        const parentReal = fs.realpathSync(probe);
        if (parentReal !== rootReal && !parentReal.startsWith(rootReal + path.sep)) {
          return { safe: false, reason: 'Üst klasör media-library dışındadır (engellendi).' };
        }
      } catch {
        return { safe: false, reason: 'Üst klasör yolu doğrulanamadı.' };
      }
    }
  }

  const relPath = toPosix(path.relative(rootReal, resolvedLexical));
  if (!relPath || relPath.startsWith('..') || path.isAbsolute(relPath)) {
    return { safe: false, reason: 'Güvensiz göreli arşiv yolu.' };
  }

  return { safe: true, absPath: resolvedLexical, relPath };
}

function readLocalLibraryDoc(localLibraryJsonPath: string): {
  rawDoc: Record<string, unknown>;
  items: ArchiveLibraryRecord[];
} {
  if (!fs.existsSync(localLibraryJsonPath)) {
    return { rawDoc: { version: 1, items: [] }, items: [] };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(localLibraryJsonPath, 'utf-8')) as Record<string, unknown>;
    const items = Array.isArray(raw.items) ? (raw.items as ArchiveLibraryRecord[]) : [];
    return { rawDoc: raw, items };
  } catch {
    return { rawDoc: { version: 1, items: [] }, items: [] };
  }
}

async function writeLocalLibraryDoc(
  localLibraryJsonPath: string,
  rawDoc: Record<string, unknown>,
  items: ArchiveLibraryRecord[]
): Promise<void> {
  await fsp.mkdir(path.dirname(localLibraryJsonPath), { recursive: true });
  const nextDoc = {
    ...rawDoc,
    updatedAt: new Date().toISOString(),
    totalItems: items.length,
    items,
  };
  await writeJsonFileAtomic(localLibraryJsonPath, nextDoc);
}

function buildDeterministicFsId(relPath: string): string {
  const hash = crypto.createHash('sha1').update(toPosix(relPath).toLowerCase()).digest('hex').slice(0, 12);
  return `arch_${hash}`;
}

export function buildArchivePreviewUrl(
  id: string,
  sha256?: string,
  sizeBytes?: number,
  mtimeMs?: number
): string {
  const cleanSha = typeof sha256 === 'string' ? sha256.trim() : '';
  const versionTag =
    cleanSha.length >= 8
      ? cleanSha.slice(0, 8)
      : `${Math.max(0, Number(sizeBytes) || 0)}_${Math.round(Number(mtimeMs) || 0)}`;
  return `/api/archive/file/${encodeURIComponent(id)}?v=${encodeURIComponent(versionTag)}`;
}

function scanMediaFilesRecursive(rootDir: string): Array<{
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
  if (!fs.existsSync(rootDir)) return results;

  const rootReal = getRealRoot(rootDir);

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
      const fullPath = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue; // Never follow symlinks during scan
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
        const relPath = toPosix(path.relative(rootReal, fullPath));
        results.push({
          absPath: fullPath,
          relPath,
          mediaKind,
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
        });
      } catch {
        // Ignore unreadable file
      }
    }
  };

  walk(rootReal, 0);
  return results;
}

function computeQualityFlags(params: {
  mediaKind: 'image' | 'video';
  width: number;
  height: number;
  isDuplicate: boolean;
  isBadName?: boolean;
  category: string;
  tagsTr: string[];
  tagsEn: string[];
}): ArchiveQualityFlag[] {
  const flags: ArchiveQualityFlag[] = [];
  const { mediaKind, width, height, isDuplicate, isBadName, category, tagsTr, tagsEn } = params;

  if (mediaKind === 'image' && (width === 0 || height === 0)) {
    flags.push('corrupt');
  } else if (width > 0 && height > 0) {
    if (width < 1280 || height < 720) {
      flags.push('low_res');
    }
    const aspect = width / height;
    const targetAspect = 16 / 9;
    if (Math.abs(aspect - targetAspect) > 0.22) {
      flags.push('non_16_9');
    }
  }

  if (isDuplicate) {
    flags.push('duplicate');
  }

  if (isBadName) {
    flags.push('bad_name');
  }

  const catLower = String(category || '').trim().toLowerCase();
  if (UNTAGGED_CATEGORIES.has(catLower) && tagsTr.length === 0 && tagsEn.length === 0) {
    flags.push('untagged');
  }

  if (flags.length === 0) {
    flags.push('ok');
  }
  return flags;
}

const ARCHIVE_EVENT_LOOP_YIELD_EVERY = 30;

async function yieldToEventLoop(onYield?: () => void): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  onYield?.();
}

interface ArchiveBaseScanSnapshot {
  managedItems: ArchiveManagedItem[];
  stats: ArchiveListStats;
  categories: string[];
  eras: string[];
}

const inFlightArchiveBasePromises = new Map<string, Promise<ArchiveBaseScanSnapshot>>();

async function buildArchiveBaseSnapshot(options: {
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
  signal?: AbortSignal;
  onEventLoopYield?: () => void;
}): Promise<ArchiveBaseScanSnapshot> {
  const rootReal = getRealRoot(options.mediaLibraryRoot);
  const { rawDoc, items: indexedRecords } = readLocalLibraryDoc(options.localLibraryJsonPath);

  const byRelPath = new Map<string, ArchiveLibraryRecord>();
  for (let i = 0; i < indexedRecords.length; i++) {
    const rec = indexedRecords[i];
    const recPath = getRecordPath(rec);
    if (!rec || !recPath) continue;
    const check = resolveStrictlyInsideMediaLibrary(rootReal, recPath);
    if (check.safe) {
      byRelPath.set(check.relPath.toLowerCase(), rec);
    }
    if (i > 0 && i % 120 === 0) {
      await yieldToEventLoop(options.onEventLoopYield);
    }
  }

  const throwIfAborted = () => {
    if (options.signal?.aborted) {
      const abortErr = new Error('Arşiv taraması iptal edildi.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
  };
  throwIfAborted();

  const diskFiles = scanMediaFilesRecursive(rootReal);
  throwIfAborted();

  // v5.2.15-hotfix: Strictly check sizeBytes staleness! If disk file size changed (e.g. overwritten
  // with a new 16:9 Nano Banana render) or sizeBytes is missing, NEVER reuse stale width/height/sha256.
  const isRecordMetaStale = (rec: ArchiveLibraryRecord | undefined, sizeBytes: number): boolean =>
    !rec ||
    typeof rec.sizeBytes !== 'number' ||
    !Number.isFinite(rec.sizeBytes) ||
    rec.sizeBytes <= 0 ||
    rec.sizeBytes !== sizeBytes;

  // Compute SHA-256 fingerprints to detect exact duplicates deterministically.
  // Skip disk hashing ONLY when local_library.json has matching sizeBytes and a valid sha256.
  const hashCounts = new Map<string, number>();
  const fileHashes = new Map<string, string>();
  for (let i = 0; i < diskFiles.length; i++) {
    throwIfAborted();
    const df = diskFiles[i];
    const rec = byRelPath.get(df.relPath.toLowerCase());
    const metaStale = isRecordMetaStale(rec, df.sizeBytes);
    let sha =
      !metaStale && typeof rec?.sha256 === 'string' && rec.sha256.length >= 16
        ? rec.sha256
        : '';
    if (!sha && df.sizeBytes > 0) {
      try {
        sha = await computeFileSha256(df.absPath);
      } catch {
        sha = '';
      }
    }
    fileHashes.set(df.relPath.toLowerCase(), sha);
    if (sha) {
      hashCounts.set(sha, (hashCounts.get(sha) || 0) + 1);
    }
    if (i > 0 && i % ARCHIVE_EVENT_LOOP_YIELD_EVERY === 0) {
      await yieldToEventLoop(options.onEventLoopYield);
    }
  }

  let duplicateGroups = 0;
  let extraDuplicates = 0;
  for (const count of hashCounts.values()) {
    if (count > 1) {
      duplicateGroups += 1;
      extraDuplicates += count - 1;
    }
  }

  const managedItems: ArchiveManagedItem[] = [];
  const categoriesSet = new Set<string>();
  const erasSet = new Set<string>();
  const visualCacheDoc = readVisualFingerprintCacheSync(rootReal);
  let staleIndexedRecordsUpdated = 0;

  for (let i = 0; i < diskFiles.length; i++) {
    throwIfAborted();
    const df = diskFiles[i];
    const rec = byRelPath.get(df.relPath.toLowerCase());
    const cachedFp = visualCacheDoc.entries[df.relPath.toLowerCase()];
    const sha = fileHashes.get(df.relPath.toLowerCase()) || '';
    const isDuplicate = Boolean(sha && (hashCounts.get(sha) || 0) > 1);

    const metaStale = isRecordMetaStale(rec, df.sizeBytes);
    let width = !metaStale && typeof rec?.width === 'number' && rec.width > 0 ? rec.width : 0;
    let height = !metaStale && typeof rec?.height === 'number' && rec.height > 0 ? rec.height : 0;
    if (df.mediaKind === 'image') {
      if (df.sizeBytes === 0) {
        width = 0;
        height = 0;
      } else if (metaStale || width === 0 || height === 0) {
        const dims = probeImageDimensionsSync(df.absPath);
        if (dims) {
          width = dims.width;
          height = dims.height;
        }
      }
    } else if (df.mediaKind === 'video' && (metaStale || width === 0 || height === 0)) {
      const fpFresh = Boolean(
        cachedFp &&
          cachedFp.sizeBytes === df.sizeBytes &&
          typeof cachedFp.width === 'number' &&
          cachedFp.width > 0 &&
          typeof cachedFp.height === 'number' &&
          cachedFp.height > 0
      );
      if (fpFresh && cachedFp) {
        width = cachedFp.width!;
        height = cachedFp.height!;
      } else if (typeof rec?.width === 'number' && rec.width > 0 && typeof rec?.height === 'number' && rec.height > 0) {
        width = rec.width;
        height = rec.height;
      }
    }

    // Heal stale indexed record in local_library.json while preserving titleTr, category, era, tagsTr, descriptionTr
    if (rec) {
      const needsSync =
        metaStale ||
        (width > 0 && height > 0 && (rec.width !== width || rec.height !== height)) ||
        (Boolean(sha) && rec.sha256 !== sha);
      if (needsSync) {
        rec.sizeBytes = df.sizeBytes;
        if (width > 0 && height > 0) {
          rec.width = width;
          rec.height = height;
          rec.orientation = width > height ? 'landscape' : height > width ? 'portrait' : 'square';
        }
        if (sha) {
          rec.sha256 = sha;
        }
        staleIndexedRecordsUpdated += 1;
      }
    }
    const resolvedDurationSec =
      typeof rec?.durationSec === 'number' && rec.durationSec > 0
        ? rec.durationSec
        : typeof cachedFp?.durationSec === 'number' && cachedFp.durationSec > 0
          ? cachedFp.durationSec
          : null;

    const topFolder = df.relPath.includes('/') ? df.relPath.split('/')[0] : '';
    const topFolderLower = topFolder.toLowerCase();
    const isPendingFolder =
      !df.relPath.includes('/') ||
      topFolderLower === 'yeni_kategoriler' ||
      topFolderLower === '_yz_arsiv';
    const category = String(rec?.category || topFolder || 'genel').trim();
    const era = repairTurkishMojibake(String(rec?.era || '').trim());
    const rawTitleTr = String(rec?.titleTr || rec?.cleanName || path.basename(df.relPath)).trim();
    const filename = path.basename(df.relPath);
    const titleTr = hasMojibake(rawTitleTr) ? repairTurkishMojibake(rawTitleTr) : rawTitleTr;
    const tagsTr = Array.isArray(rec?.tagsTr)
      ? rec.tagsTr.map((t) => repairTurkishMojibake(String(t).trim())).filter(Boolean)
      : [];
    const tagsEn = Array.isArray(rec?.tagsEn)
      ? rec.tagsEn.map((t) => String(t).trim()).filter(Boolean)
      : [];
    const descriptionTr = repairTurkishMojibake(String(rec?.descriptionTr || '').trim());

    // Check broken/mojibake/semantic-hallucination/trailing-conjunction status on RAW disk filename, RAW title, and tags before display repair
    const badNameCheck = detectBrokenArchiveName({
      filename,
      titleTr: rawTitleTr,
      relPath: df.relPath,
      tagsTr,
      tagsEn,
      descriptionTr,
      category,
    });

    const hasNonOfficialCategory =
      isPendingFolder || !isOfficialArchiveCategory(category) || !isOfficialArchiveCategory(topFolder);
    const suggestedCategory = hasNonOfficialCategory
      ? canonicalizeArchiveCategory(
          isPendingFolder ? (isOfficialArchiveCategory(category) ? category : '') : category,
          `${titleTr} ${filename} ${tagsTr.join(' ')} ${tagsEn.join(' ')}`
        )
      : undefined;

    const combinedBadNameReasons = [...badNameCheck.reasons];
    if (isPendingFolder) {
      combinedBadNameReasons.push(
        `Tasnif bekleme kutusunda (önerilen resmi kategori: ${suggestedCategory})`
      );
    } else if (hasNonOfficialCategory) {
      combinedBadNameReasons.push(
        `Resmi kategori listesi dışında (${category} → ${suggestedCategory})`
      );
    }
    const isBadName = combinedBadNameReasons.length > 0;
    const rawQualityNote = repairTurkishMojibake(String(rec?.qualityNote || '').trim());
    const id = String(rec?.id || buildDeterministicFsId(df.relPath));

    const qualityFlags = computeQualityFlags({
      mediaKind: df.mediaKind,
      width,
      height,
      isDuplicate,
      isBadName,
      category,
      tagsTr,
      tagsEn,
    });
    const qualityNote =
      qualityFlags.includes('corrupt') &&
      !rawQualityNote.toLocaleLowerCase('tr-TR').includes('bozuk görsel')
        ? rawQualityNote
          ? `Bozuk Görsel · ${rawQualityNote}`
          : 'Bozuk Görsel'
        : rawQualityNote;
    // Keep hasProblem focused on corrupt/low-res/aspect/duplicate so bulk-delete never targets good high-res images that only need renaming.
    const hasProblem = qualityFlags.some(
      (f) => f === 'corrupt' || f === 'low_res' || f === 'non_16_9' || f === 'duplicate'
    );

    if (category) categoriesSet.add(category);
    if (era) erasSet.add(era);

    managedItems.push({
      id,
      relPath: df.relPath,
      filename,
      mediaKind: df.mediaKind,
      sizeBytes: df.sizeBytes,
      mtimeMs: df.mtimeMs,
      width,
      height,
      aspectRatio: width > 0 && height > 0 ? Number((width / height).toFixed(3)) : null,
      durationSec: resolvedDurationSec,
      category,
      ...(suggestedCategory ? { suggestedCategory } : {}),
      ...(hasNonOfficialCategory ? { hasNonOfficialCategory: true } : {}),
      era,
      titleTr,
      ...(descriptionTr ? { descriptionTr } : {}),
      tagsTr,
      tagsEn,
      qualityNote,
      qualityFlags,
      hasProblem,
      hasBadName: isBadName,
      ...(isBadName ? { badNameReasons: combinedBadNameReasons } : {}),
      isDuplicate,
      ...(isDuplicate && sha ? { duplicateGroupHash: sha.slice(0, 12) } : {}),
      ...(typeof rec?.deepAuditedAt === 'string' && rec.deepAuditedAt.trim()
        ? { deepAuditedAt: rec.deepAuditedAt.trim() }
        : {}),
      ...(typeof rec?.deepAuditVersion === 'string' && rec.deepAuditVersion.trim()
        ? { deepAuditVersion: rec.deepAuditVersion.trim() }
        : {}),
      sha256: sha,
      indexed: Boolean(rec),
      previewUrl: buildArchivePreviewUrl(id, sha, df.sizeBytes, df.mtimeMs),
    });

    if (i > 0 && i % ARCHIVE_EVENT_LOOP_YIELD_EVERY === 0) {
      await yieldToEventLoop(options.onEventLoopYield);
    }
  }

  // Persist atomically healed sizeBytes/width/height/orientation/sha256 back to local_library.json
  // so overwritten Nano Banana 16:9 files permanently replace stale 4:3 dimensions on first open.
  if (
    staleIndexedRecordsUpdated > 0 &&
    !options.signal?.aborted &&
    fs.existsSync(options.localLibraryJsonPath)
  ) {
    await writeLocalLibraryDoc(options.localLibraryJsonPath, rawDoc, indexedRecords).catch(
      () => undefined
    );
  }

  // v5.2.15: Read cached grouped similarity results first (0ms cache hit), or compute asynchronously
  // with Event-Loop yielding and persist back to visual_fingerprints.cache.json so subsequent calls are instant!
  const visualSim = await computeVisualSimilarityGroupsAsync(
    managedItems.map((it) => ({
      relPath: it.relPath,
      mediaKind: it.mediaKind,
      sha256: it.sha256,
      sizeBytes: it.sizeBytes,
      mtimeMs: it.mtimeMs,
      width: it.width,
      height: it.height,
      durationSec: it.durationSec,
    })),
    visualCacheDoc.entries,
    visualCacheDoc.dismissedPairs,
    {
      cacheDoc: visualCacheDoc,
      signal: options.signal,
      onYield: options.onEventLoopYield,
    }
  );
  if (
    !visualSim.fromCache &&
    !options.signal?.aborted &&
    Object.keys(visualCacheDoc.entries).length > 0
  ) {
    await persistVisualSimilarityGroupsCache(rootReal, visualCacheDoc, {
      cachedFingerprint: visualSim.cachedFingerprint,
      cachedGroups: visualSim.groups,
      cachedAnnotations: visualSim.annotationsByRelPath,
    }).catch(() => undefined);
  }
  for (const it of managedItems) {
    const ann = visualSim.annotationsByRelPath[it.relPath.toLowerCase()];
    if (ann) {
      it.visualSimilarGroupId = ann.visualSimilarGroupId;
      it.visualSimilarityPct = ann.visualSimilarityPct;
      it.visualMatchReason = ann.visualMatchReason;
    }
  }

  managedItems.sort((a, b) => b.mtimeMs - a.mtimeMs || a.filename.localeCompare(b.filename));

  const non169Count = managedItems.filter((i) => i.qualityFlags.includes('non_16_9')).length;
  const visualSimilarCount = managedItems.filter((i) => Boolean(i.visualSimilarGroupId)).length;
  const unifiedSimilarCount = managedItems.filter(
    (i) => i.isDuplicate || Boolean(i.visualSimilarGroupId)
  ).length;
  const deepAuditedCount = managedItems.filter((i) => Boolean(i.deepAuditedAt)).length;
  const unauditedDeepCount = Math.max(0, managedItems.length - deepAuditedCount);
  const freshVisualFingerprintsCount = managedItems.filter((i) =>
    isVisualFingerprintEntryFresh(
      visualCacheDoc.entries[i.relPath.toLowerCase()],
      i.sizeBytes,
      Math.round(i.mtimeMs),
      i.mediaKind
    )
  ).length;
  const unscannedVisualCount = Math.max(0, managedItems.length - freshVisualFingerprintsCount);
  const stats: ArchiveListStats = {
    total: managedItems.length,
    images: managedItems.filter((i) => i.mediaKind === 'image').length,
    videos: managedItems.filter((i) => i.mediaKind === 'video').length,
    ok: managedItems.filter((i) => i.qualityFlags.includes('ok')).length,
    problematic: managedItems.filter((i) => i.hasProblem).length,
    lowRes: managedItems.filter((i) => i.qualityFlags.includes('low_res')).length,
    non169: non169Count,
    non16By9Count: non169Count,
    duplicates: managedItems.filter((i) => i.isDuplicate).length,
    extraDuplicates,
    duplicateGroups,
    visualSimilarCount,
    visualSimilarGroups: visualSim.groups.length,
    unifiedSimilarCount,
    unifiedSimilarGroups: duplicateGroups + visualSim.groups.length,
    visualFingerprintsCached: freshVisualFingerprintsCount,
    unscannedVisualCount,
    deepAuditedCount,
    deepUnauditedCount: unauditedDeepCount,
    unauditedDeepCount,
    untagged: managedItems.filter((i) => i.qualityFlags.includes('untagged')).length,
    badNames: managedItems.filter((i) => i.hasBadName).length,
    totalSizeBytes: managedItems.reduce((sum, i) => sum + i.sizeBytes, 0),
  };

  return {
    managedItems,
    stats,
    categories: Array.from(categoriesSet).sort((a, b) => a.localeCompare(b, 'tr')),
    eras: Array.from(erasSet).sort((a, b) => a.localeCompare(b, 'tr')),
  };
}

/**
 * Lists and analyzes every image & video inside `media-library/` with 0-LLM quality flags
 * (`low_res`, `non_16_9`, `duplicate`, `bad_name`, `untagged`, `ok`) merged with `local_library.json`.
 * v5.2.15: Uses cached visual similarity groups, skips redundant disk reads, yields to Event Loop,
 * and deduplicates concurrent in-flight scans for the same archive root.
 */
export async function listArchiveItems(options: {
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
  filters?: ArchiveListFilters;
  signal?: AbortSignal;
  onEventLoopYield?: () => void;
}): Promise<ArchiveListResponse> {
  const rootReal = getRealRoot(options.mediaLibraryRoot);
  const dedupeKey = `${rootReal}|${path.resolve(options.localLibraryJsonPath)}`;

  let baseSnapshot: ArchiveBaseScanSnapshot;
  if (!options.signal && !options.onEventLoopYield) {
    let inFlight = inFlightArchiveBasePromises.get(dedupeKey);
    if (!inFlight) {
      inFlight = buildArchiveBaseSnapshot(options).finally(() => {
        if (inFlightArchiveBasePromises.get(dedupeKey) === inFlight) {
          inFlightArchiveBasePromises.delete(dedupeKey);
        }
      });
      inFlightArchiveBasePromises.set(dedupeKey, inFlight);
    }
    baseSnapshot = await inFlight;
  } else {
    baseSnapshot = await buildArchiveBaseSnapshot(options);
  }

  let filteredItems = baseSnapshot.managedItems;
  const filters = options.filters;
  if (filters) {
    const kind = String(filters.kind || '').trim().toLowerCase();
    if (kind === 'image' || kind === 'video') {
      filteredItems = filteredItems.filter((it) => it.mediaKind === kind);
    }

    const quality = String(filters.quality || '').trim().toLowerCase();
    if (quality === 'problematic') {
      filteredItems = filteredItems.filter((it) => it.hasProblem);
    } else if (quality === 'non_16_9') {
      filteredItems = filteredItems.filter((it) => it.qualityFlags.includes('non_16_9'));
    } else if (quality === 'duplicate') {
      filteredItems = filteredItems.filter((it) => it.isDuplicate);
    } else if (quality === 'visual_similar' || quality === 'similar_or_duplicate') {
      filteredItems = filteredItems.filter(
        (it) => it.isDuplicate || Boolean(it.visualSimilarGroupId)
      );
    } else if (quality === 'bad_name') {
      filteredItems = filteredItems.filter((it) => it.hasBadName);
    } else if (quality === 'untagged') {
      filteredItems = filteredItems.filter((it) => it.qualityFlags.includes('untagged'));
    } else if (quality === 'ok') {
      filteredItems = filteredItems.filter((it) => it.qualityFlags.includes('ok'));
    }

    const catFilter = String(filters.category || '').trim().toLowerCase();
    if (catFilter) {
      filteredItems = filteredItems.filter((it) => it.category.toLowerCase() === catFilter);
    }

    const eraFilter = String(filters.era || '').trim().toLowerCase();
    if (eraFilter) {
      filteredItems = filteredItems.filter((it) => it.era.toLowerCase() === eraFilter);
    }

    const search = String(filters.search || '').trim().toLocaleLowerCase('tr-TR');
    if (search) {
      filteredItems = filteredItems.filter((it) => {
        const haystack = [
          it.titleTr,
          it.descriptionTr || '',
          it.filename,
          it.relPath,
          it.category,
          it.era,
          it.qualityNote,
          ...(it.tagsTr || []),
          ...(it.tagsEn || []),
        ]
          .join(' ')
          .toLocaleLowerCase('tr-TR');
        return haystack.includes(search);
      });
    }
  }

  return {
    items: filteredItems,
    stats: baseSnapshot.stats,
    categories: baseSnapshot.categories,
    eras: baseSnapshot.eras,
  };
}

/**
 * Resolves a safe file path inside `mediaLibraryRoot` by archive item ID for preview streaming.
 */
export async function resolveArchiveItemFileById(options: {
  id: string;
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
}): Promise<{ absPath: string; relPath: string; mediaKind: 'image' | 'video' } | null> {
  const cleanId = String(options.id || '').trim();
  if (!cleanId) return null;
  const rootReal = getRealRoot(options.mediaLibraryRoot);
  const { items } = readLocalLibraryDoc(options.localLibraryJsonPath);

  const rec = items.find((it) => it && it.id === cleanId);
  const recPath = getRecordPath(rec);
  if (rec && recPath) {
    const check = resolveStrictlyInsideMediaLibrary(rootReal, recPath);
    if (check.safe && fs.existsSync(check.absPath)) {
      return {
        absPath: check.absPath,
        relPath: check.relPath,
        mediaKind: rec.mediaKind === 'video' ? 'video' : 'image',
      };
    }
  }

  // Fallback for unindexed files scanned directly inside media-library/
  const diskFiles = scanMediaFilesRecursive(rootReal);
  for (const df of diskFiles) {
    if (buildDeterministicFsId(df.relPath) === cleanId) {
      return {
        absPath: df.absPath,
        relPath: df.relPath,
        mediaKind: df.mediaKind,
      };
    }
  }
  return null;
}

/**
 * Updates metadata (category, era, tags, qualityNote, titleTr) for an archive item
 * and writes `local_library.json` atomically.
 */
export async function updateArchiveItemMeta(options: {
  id: string;
  patch: ArchivePatchInput;
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
}): Promise<ArchiveManagedItem> {
  const cleanId = String(options.id || '').trim();
  if (!cleanId) throw new Error('Güncellenecek arşiv öğesi ID boş olamaz.');

  const rootReal = getRealRoot(options.mediaLibraryRoot);
  const { rawDoc, items } = readLocalLibraryDoc(options.localLibraryJsonPath);

  let idx = items.findIndex((it) => it && it.id === cleanId);
  if (idx < 0) {
    // Index on-disk file if it wasn't in local_library.json yet
    const found = await resolveArchiveItemFileById({
      id: cleanId,
      mediaLibraryRoot: rootReal,
      localLibraryJsonPath: options.localLibraryJsonPath,
    });
    if (!found) {
      throw new Error(`Arşiv öğesi bulunamadı: ${cleanId}`);
    }
    const dims = found.mediaKind === 'image' ? probeImageDimensionsSync(found.absPath) : null;
    const sha = await computeFileSha256(found.absPath).catch(() => '');
    const topFolder = found.relPath.includes('/') ? found.relPath.split('/')[0] : 'genel';
    const newRec: ArchiveLibraryRecord = {
      id: cleanId,
      filePath: found.absPath,
      filename: path.basename(found.absPath),
      cleanName: path.basename(found.absPath),
      mediaKind: found.mediaKind,
      category: topFolder,
      era: '',
      titleTr: path.basename(found.absPath),
      tagsTr: [],
      tagsEn: [],
      width: dims?.width || 0,
      height: dims?.height || 0,
      orientation: dims && dims.width >= dims.height ? 'landscape' : 'unknown',
      sha256: sha,
      addedAt: new Date().toISOString(),
    };
    items.push(newRec);
    idx = items.length - 1;
  }

  const target = { ...items[idx] };
  if (typeof options.patch.category === 'string' && options.patch.category.trim()) {
    target.category = canonicalizeArchiveCategory(
      options.patch.category.trim(),
      `${options.patch.titleTr || target.titleTr || ''} ${target.filename || ''}`
    );
  }
  if (typeof options.patch.era === 'string') {
    target.era = options.patch.era.trim().slice(0, 80);
  }
  if (typeof options.patch.titleTr === 'string' && options.patch.titleTr.trim()) {
    target.titleTr = options.patch.titleTr.trim().slice(0, 140);
  }
  if (typeof options.patch.descriptionTr === 'string') {
    target.descriptionTr = repairTurkishMojibake(options.patch.descriptionTr.trim()).slice(0, 360);
  }
  if (Array.isArray(options.patch.tagsTr)) {
    target.tagsTr = Array.from(
      new Set(options.patch.tagsTr.map((t) => String(t).trim()).filter(Boolean))
    ).slice(0, 20);
  }
  if (Array.isArray(options.patch.tagsEn)) {
    target.tagsEn = Array.from(
      new Set(options.patch.tagsEn.map((t) => String(t).trim()).filter(Boolean))
    ).slice(0, 20);
  }
  if (typeof options.patch.qualityNote === 'string') {
    target.qualityNote = options.patch.qualityNote.trim().slice(0, 240);
  }

  items[idx] = target;
  await writeLocalLibraryDoc(options.localLibraryJsonPath, rawDoc, items);

  const refreshed = await listArchiveItems({
    mediaLibraryRoot: rootReal,
    localLibraryJsonPath: options.localLibraryJsonPath,
  });
  const updated = refreshed.items.find((it) => it.id === cleanId);
  if (!updated) {
    throw new Error('Güncellenen arşiv öğesi tekrar okunamadı.');
  }
  return updated;
}

/**
 * v5.0.5 — Atomically renames an archive item's Turkish title, taxonomy metadata,
 * and (optionally) on-disk filename STRICTLY inside `media-library/`.
 *
 * Security Guarantees:
 *  - Rejects path traversal (`..`, `/`, `\`, null bytes) in ID or target paths.
 *  - Verifies BOTH source and destination paths with `resolveStrictlyInsideMediaLibrary`
 *    so `projects/` and external directories can NEVER be touched.
 *  - Automatically appends `_02`, `_03`, ... on filename collisions and syncs `local_library.json` atomically.
 */
export async function renameArchiveItem(options: {
  id: string;
  input: ArchiveRenameInput;
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
  skipFullListRefresh?: boolean;
}): Promise<ArchiveRenameResult> {
  const cleanId = String(options.id || '').trim();
  if (!cleanId || cleanId.includes('..') || cleanId.includes('/') || cleanId.includes('\\') || cleanId.includes('\0')) {
    throw new Error('Geçersiz arşiv öğesi ID (dizin karakteri yasak).');
  }

  const rawTitle = String(options.input?.titleTr || '').trim();
  if (!rawTitle) {
    throw new Error('Temiz Türkçe başlık (titleTr) boş olamaz.');
  }
  const cleanTitleTr = sanitizeCleanTurkishTitle(rawTitle);

  const rootReal = getRealRoot(options.mediaLibraryRoot);
  const { rawDoc, items } = readLocalLibraryDoc(options.localLibraryJsonPath);

  let idx = items.findIndex((it) => it && it.id === cleanId);
  let sourceAbsPath = '';
  let sourceRelPath = '';
  let mediaKind: 'image' | 'video' = 'image';

  const recPathAtIdx = idx >= 0 ? getRecordPath(items[idx]) : '';
  if (idx >= 0 && recPathAtIdx) {
    const srcCheck = resolveStrictlyInsideMediaLibrary(rootReal, recPathAtIdx);
    if (!srcCheck.safe) {
      throw new Error(`Güvenlik engeli (kaynak media-library dışında): ${srcCheck.reason}`);
    }
    if (!fs.existsSync(srcCheck.absPath)) {
      throw new Error('Arşiv dosyası diskte bulunamadı.');
    }
    sourceAbsPath = srcCheck.absPath;
    sourceRelPath = srcCheck.relPath;
    mediaKind = items[idx].mediaKind === 'video' ? 'video' : 'image';
  } else {
    const found = await resolveArchiveItemFileById({
      id: cleanId,
      mediaLibraryRoot: rootReal,
      localLibraryJsonPath: options.localLibraryJsonPath,
    });
    if (!found) {
      throw new Error(`Arşiv öğesi bulunamadı: ${cleanId}`);
    }
    const srcCheck = resolveStrictlyInsideMediaLibrary(rootReal, found.absPath);
    if (!srcCheck.safe) {
      throw new Error(`Güvenlik engeli: ${srcCheck.reason}`);
    }
    sourceAbsPath = srcCheck.absPath;
    sourceRelPath = srcCheck.relPath;
    mediaKind = found.mediaKind;

    const dims = mediaKind === 'image' ? probeImageDimensionsSync(sourceAbsPath) : null;
    const sha = await computeFileSha256(sourceAbsPath).catch(() => '');
    const stInit = fs.statSync(sourceAbsPath);
    const topFolder = sourceRelPath.includes('/') ? sourceRelPath.split('/')[0] : 'genel';
    const newRec: ArchiveLibraryRecord = {
      id: cleanId,
      filePath: sourceAbsPath,
      filename: path.basename(sourceAbsPath),
      cleanName: cleanTitleTr,
      mediaKind,
      category: topFolder,
      era: '',
      titleTr: cleanTitleTr,
      tagsTr: [],
      tagsEn: [],
      sizeBytes: stInit.size,
      width: dims?.width || 0,
      height: dims?.height || 0,
      orientation: dims && dims.width >= dims.height ? 'landscape' : 'unknown',
      sha256: sha,
      addedAt: new Date().toISOString(),
    };
    items.push(newRec);
    idx = items.length - 1;
  }

  const lst = fs.lstatSync(sourceAbsPath);
  if (!lst.isFile() || lst.isSymbolicLink()) {
    throw new Error('Yalnızca media-library/ içindeki normal medya dosyaları yeniden adlandırılabilir.');
  }

  const oldFilename = path.basename(sourceAbsPath);
  const ext = path.extname(oldFilename).toLowerCase();
  if (!IMAGE_EXTS.has(ext) && !VIDEO_EXTS.has(ext)) {
    throw new Error(`Desteklenmeyen medya uzantısı: ${ext}`);
  }

  let finalAbsPath = sourceAbsPath;
  let finalRelPath = sourceRelPath;
  let finalFilename = oldFilename;
  let renamedOnDisk = false;

  const sourceTopFolder = sourceRelPath.includes('/') ? sourceRelPath.split('/')[0] : '';
  const sourceTopLower = sourceTopFolder.toLowerCase();
  const isSourceInPendingOrNonOfficialFolder =
    !sourceRelPath.includes('/') ||
    sourceTopLower === 'yeni_kategoriler' ||
    sourceTopLower === '_yz_arsiv' ||
    !isOfficialArchiveCategory(sourceTopFolder);

  const rawRequestedCategory =
    typeof options.input.category === 'string' && options.input.category.trim()
      ? options.input.category.trim()
      : String(items[idx]?.category || '').trim();
  const resolvedCategory = canonicalizeArchiveCategory(
    rawRequestedCategory,
    `${cleanTitleTr} ${oldFilename} ${(options.input.tagsTr || items[idx]?.tagsTr || []).join(' ')}`
  );

  const shouldRenameDisk = options.input.renameDiskFile !== false;
  if (shouldRenameDisk) {
    const requestedCategoryChanged =
      typeof options.input.category === 'string' &&
      options.input.category.trim().length > 0 &&
      sourceTopFolder !== resolvedCategory;
    const shouldMoveToOfficialCategoryDir =
      isSourceInPendingOrNonOfficialFolder || requestedCategoryChanged;

    const targetDir = shouldMoveToOfficialCategoryDir
      ? path.join(rootReal, resolvedCategory)
      : path.dirname(sourceAbsPath);

    const targetDirCheck = resolveStrictlyInsideMediaLibrary(rootReal, targetDir);
    if (!targetDirCheck.safe) {
      throw new Error(`Hedef kategori klasörü güvenlik kontrolünden geçemedi: ${targetDirCheck.reason}`);
    }

    const readSiblings = (): string[] => {
      try {
        if (fs.existsSync(targetDirCheck.absPath)) {
          const sameDir =
            path.resolve(targetDirCheck.absPath).toLowerCase() ===
            path.resolve(path.dirname(sourceAbsPath)).toLowerCase();
          return fs
            .readdirSync(targetDirCheck.absPath)
            .filter((name) => !sameDir || name.toLowerCase() !== oldFilename.toLowerCase());
        }
      } catch {
        // ignore
      }
      return [];
    };

    const siblingNames = readSiblings();
    const candidateFilename = buildCleanTurkishArchiveSlug(cleanTitleTr, ext, siblingNames);
    const destCandidate = path.join(targetDirCheck.absPath, candidateFilename);
    let destCheck = resolveStrictlyInsideMediaLibrary(rootReal, destCandidate);
    if (!destCheck.safe) {
      throw new Error(`Hedef dosya adı güvenlik kontrolünden geçemedi: ${destCheck.reason}`);
    }

    if (path.resolve(destCheck.absPath).toLowerCase() !== path.resolve(sourceAbsPath).toLowerCase()) {
      try {
        // Collision safety: if destination appeared concurrently, allocate a fresh unique suffix (_02, _03, ...)
        if (fs.existsSync(destCheck.absPath)) {
          const refreshedSiblings = [...readSiblings(), path.basename(destCheck.absPath)];
          const uniqueFilename = buildCleanTurkishArchiveSlug(cleanTitleTr, ext, refreshedSiblings);
          const uniqueCheck = resolveStrictlyInsideMediaLibrary(
            rootReal,
            path.join(targetDirCheck.absPath, uniqueFilename)
          );
          if (!uniqueCheck.safe) {
            throw new Error(`Benzersiz hedef dosya adı güvenlik kontrolünden geçemedi: ${uniqueCheck.reason}`);
          }
          destCheck = uniqueCheck;
        }
        await safeMoveFile(sourceAbsPath, destCheck.absPath);
      } catch (moveErr) {
        const code = (moveErr as NodeJS.ErrnoException)?.code;
        if (code === 'EEXIST' || code === 'EPERM' || code === 'EBUSY') {
          const retrySiblings = [...readSiblings(), path.basename(destCheck.absPath)];
          const fallbackName = buildCleanTurkishArchiveSlug(
            `${cleanTitleTr}_${Date.now().toString().slice(-4)}`,
            ext,
            retrySiblings
          );
          const retryCheck = resolveStrictlyInsideMediaLibrary(
            rootReal,
            path.join(targetDirCheck.absPath, fallbackName)
          );
          if (!retryCheck.safe) {
            throw moveErr;
          }
          await safeMoveFile(sourceAbsPath, retryCheck.absPath);
          destCheck = retryCheck;
        } else {
          throw moveErr;
        }
      }

      // Clean up empty nested subfolders inside yeni_kategoriler/ (never removing yeni_kategoriler itself)
      const oldParent = path.dirname(sourceAbsPath);
      const oldParentLower = path.resolve(oldParent).toLowerCase();
      const intakeRootLower = path.resolve(rootReal, 'yeni_kategoriler').toLowerCase();
      if (oldParentLower.startsWith(intakeRootLower + path.sep)) {
        const rem = await fsp.readdir(oldParent).catch(() => ['keep']);
        if (rem.length === 0) {
          await fsp.rmdir(oldParent).catch(() => undefined);
        }
      }
      finalAbsPath = destCheck.absPath;
      finalRelPath = destCheck.relPath;
      finalFilename = path.basename(destCheck.absPath);
      renamedOnDisk = true;
    }
  }

  const target = { ...items[idx] };
  target.filePath = finalAbsPath;
  if ('path' in target) {
    target.path = finalAbsPath;
  }
  target.filename = finalFilename;
  target.titleTr = cleanTitleTr;
  target.cleanName = path.basename(finalFilename, ext);
  target.category = resolvedCategory;
  target.sizeBytes = lst.size;
  if (typeof options.input.era === 'string') {
    target.era = options.input.era.trim()
      ? normalizeApprovedArchiveEra(options.input.era.trim())
      : '';
  }
  if (typeof options.input.descriptionTr === 'string' && options.input.descriptionTr.trim()) {
    target.descriptionTr = repairTurkishMojibake(options.input.descriptionTr.trim()).slice(0, 360);
  }
  if (Array.isArray(options.input.tagsTr)) {
    target.tagsTr = Array.from(
      new Set(options.input.tagsTr.map((t) => String(t).trim()).filter(Boolean))
    ).slice(0, 20);
  }
  if (Array.isArray(options.input.tagsEn)) {
    target.tagsEn = Array.from(
      new Set(options.input.tagsEn.map((t) => String(t).trim()).filter(Boolean))
    ).slice(0, 20);
  }
  if (typeof options.input.qualityNote === 'string') {
    target.qualityNote = options.input.qualityNote.trim().slice(0, 240);
  }

  items[idx] = target;
  await writeLocalLibraryDoc(options.localLibraryJsonPath, rawDoc, items);

  let updated: ArchiveManagedItem | undefined;
  if (options.skipFullListRefresh) {
    const finalStat = fs.statSync(finalAbsPath);
    const width = typeof target.width === 'number' ? target.width : 0;
    const height = typeof target.height === 'number' ? target.height : 0;
    const tagsTr = Array.isArray(target.tagsTr) ? target.tagsTr : [];
    const tagsEn = Array.isArray(target.tagsEn) ? target.tagsEn : [];
    const descriptionTr = typeof target.descriptionTr === 'string' ? target.descriptionTr : '';
    const badCheck = detectBrokenArchiveName({
      filename: finalFilename,
      titleTr: cleanTitleTr,
      relPath: finalRelPath,
      tagsTr,
      tagsEn,
      descriptionTr,
      category: resolvedCategory,
    });
    const qualityFlags = computeQualityFlags({
      mediaKind,
      width,
      height,
      isDuplicate: false,
      isBadName: badCheck.isBroken,
      category: resolvedCategory,
      tagsTr,
      tagsEn,
    });
    updated = {
      id: cleanId,
      relPath: finalRelPath,
      filename: finalFilename,
      mediaKind,
      sizeBytes: finalStat.size,
      mtimeMs: finalStat.mtimeMs,
      width,
      height,
      aspectRatio: width > 0 && height > 0 ? Number((width / height).toFixed(3)) : null,
      durationSec: typeof target.durationSec === 'number' ? target.durationSec : null,
      category: resolvedCategory,
      era: String(target.era || ''),
      titleTr: cleanTitleTr,
      ...(descriptionTr ? { descriptionTr } : {}),
      tagsTr,
      tagsEn,
      qualityNote: String(target.qualityNote || ''),
      qualityFlags,
      hasProblem: qualityFlags.some(
        (f) => f === 'corrupt' || f === 'low_res' || f === 'non_16_9' || f === 'duplicate'
      ),
      hasBadName: badCheck.isBroken,
      ...(badCheck.isBroken ? { badNameReasons: badCheck.reasons } : {}),
      isDuplicate: false,
      ...(typeof target.deepAuditedAt === 'string' && target.deepAuditedAt
        ? { deepAuditedAt: target.deepAuditedAt }
        : {}),
      ...(typeof target.deepAuditVersion === 'string' && target.deepAuditVersion
        ? { deepAuditVersion: target.deepAuditVersion }
        : {}),
      sha256: String(target.sha256 || ''),
      indexed: true,
      previewUrl: buildArchivePreviewUrl(
        cleanId,
        String(target.sha256 || ''),
        finalStat.size,
        finalStat.mtimeMs
      ),
    };
  } else {
    const refreshed = await listArchiveItems({
      mediaLibraryRoot: rootReal,
      localLibraryJsonPath: options.localLibraryJsonPath,
    });
    updated = refreshed.items.find((it) => it.id === cleanId);
  }

  if (!updated) {
    throw new Error('Yeniden adlandırılan arşiv öğesi tekrar okunamadı.');
  }

  return {
    ok: true,
    item: updated,
    renamedOnDisk,
    oldFilename,
    newFilename: finalFilename,
    oldRelPath: sourceRelPath,
    newRelPath: finalRelPath,
  };
}

export interface CleanArchiveNameItemResult {
  id: string;
  ok: boolean;
  oldFilename: string;
  newFilename: string;
  titleTr: string;
  category: string;
  era: string;
  renamedOnDisk: boolean;
  reason?: string;
  errorDetail?: string;
}

export interface CleanArchiveNamesBatchResult {
  ok: true;
  processedCount: number;
  appliedCount: number;
  remainingBadNamesCount: number;
  modelUsed: string;
  usedLlm: boolean;
  aborted?: boolean;
  suggestions: Array<{
    id: string;
    titleTr: string;
    category: string;
    era: string;
    suggestedFilename: string;
    tagsTr: string[];
    reason: string;
  }>;
  applied: Array<{
    id: string;
    oldFilename: string;
    newFilename: string;
    titleTr: string;
    category: string;
    era: string;
    renamedOnDisk: boolean;
  }>;
  results: CleanArchiveNameItemResult[];
  errors: Array<{ id: string; reason: string; errorDetail: string }>;
}

/**
 * v5.2.15: High-throughput bulk archive name cleaner without N× full-archive rescans.
 * Reports exact `errorDetail` per failed/missing ID in both `results` and `errors`,
 * yields periodically to Event Loop, and stops immediately on `signal.aborted`.
 */
export async function cleanArchiveNames(options: {
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
  ids?: string[];
  onlyBadNames?: boolean;
  maxItems?: number;
  apply?: boolean;
  renameDiskFile?: boolean;
  llmInvoker?: IntakeLlmInvoker;
  parseJsonArray?: <T = Record<string, unknown>>(rawText: string) => T[];
  signal?: AbortSignal;
}): Promise<CleanArchiveNamesBatchResult> {
  const rootReal = getRealRoot(options.mediaLibraryRoot);
  const requestedIds = Array.isArray(options.ids)
    ? options.ids.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const onlyBadNames = options.onlyBadNames !== false;
  const maxItems = Math.max(1, Math.min(25, Number(options.maxItems) || 12));
  const applyChanges = options.apply !== false;
  const renameDiskFile = options.renameDiskFile !== false;

  const listed = await listArchiveItems({
    mediaLibraryRoot: rootReal,
    localLibraryJsonPath: options.localLibraryJsonPath,
    signal: options.signal,
  });

  const itemById = new Map(listed.items.map((it) => [it.id, it]));
  const results: CleanArchiveNameItemResult[] = [];
  const errors: Array<{ id: string; reason: string; errorDetail: string }> = [];

  let targets: ArchiveManagedItem[];
  if (requestedIds.length > 0) {
    targets = [];
    for (const reqId of requestedIds) {
      const found = itemById.get(reqId);
      if (!found) {
        const detail = `İstenen arşiv öğesi bulunamadı veya diskten silinmiş (${reqId}).`;
        console.error(`[archive-clean-names] ${detail}`);
        errors.push({ id: reqId, reason: detail, errorDetail: detail });
        results.push({
          id: reqId,
          ok: false,
          oldFilename: '',
          newFilename: '',
          titleTr: '',
          category: '',
          era: '',
          renamedOnDisk: false,
          reason: detail,
          errorDetail: detail,
        });
      } else {
        targets.push(found);
      }
    }
  } else {
    targets = onlyBadNames ? listed.items.filter((it) => it.hasBadName) : listed.items;
  }

  const totalMatchingBeforeBatch = targets.length;
  const batchTargets = targets.slice(0, maxItems);

  if (batchTargets.length === 0 || options.signal?.aborted) {
    return {
      ok: true,
      processedCount: 0,
      appliedCount: 0,
      remainingBadNamesCount: Math.max(0, totalMatchingBeforeBatch),
      modelUsed: '',
      usedLlm: false,
      ...(options.signal?.aborted ? { aborted: true } : {}),
      suggestions: [],
      applied: [],
      results,
      errors,
    };
  }

  const existingByDir = new Map<string, string[]>();
  for (const it of listed.items) {
    const dirKey = path.dirname(it.relPath).toLowerCase();
    const list = existingByDir.get(dirKey) || [];
    list.push(it.filename);
    existingByDir.set(dirKey, list);
  }

  const cleaned = await cleanArchiveItemNamesWithLlm({
    items: batchTargets.map((it) => ({
      id: it.id,
      filename: it.filename,
      titleTr: it.titleTr,
      category: it.category,
      era: it.era,
      tagsTr: it.tagsTr,
      tagsEn: it.tagsEn,
      relPath: it.relPath,
      existingFilenames: (existingByDir.get(path.dirname(it.relPath).toLowerCase()) || []).filter(
        (fn) => fn.toLowerCase() !== it.filename.toLowerCase()
      ),
    })),
    llmInvoker: options.llmInvoker,
    parseJsonArray: options.parseJsonArray,
    signal: options.signal,
  });

  const applied: CleanArchiveNamesBatchResult['applied'] = [];
  let aborted = Boolean(options.signal?.aborted);

  if (applyChanges && !aborted) {
    for (let i = 0; i < cleaned.suggestions.length; i++) {
      if (options.signal?.aborted) {
        aborted = true;
        break;
      }
      const sug = cleaned.suggestions[i];
      const sourceItem = itemById.get(sug.id);
      try {
        const res = await renameArchiveItem({
          id: sug.id,
          input: {
            titleTr: sug.titleTr,
            category: sug.category,
            era: sug.era,
            tagsTr: sug.tagsTr,
            renameDiskFile,
          },
          mediaLibraryRoot: rootReal,
          localLibraryJsonPath: options.localLibraryJsonPath,
          skipFullListRefresh: true,
        });
        applied.push({
          id: sug.id,
          oldFilename: res.oldFilename,
          newFilename: res.newFilename,
          titleTr: res.item.titleTr,
          category: res.item.category,
          era: res.item.era,
          renamedOnDisk: res.renamedOnDisk,
        });
        results.push({
          id: sug.id,
          ok: true,
          oldFilename: res.oldFilename,
          newFilename: res.newFilename,
          titleTr: res.item.titleTr,
          category: res.item.category,
          era: res.item.era,
          renamedOnDisk: res.renamedOnDisk,
          reason: sug.reason,
        });
      } catch (itemErr) {
        const rawMsg =
          itemErr instanceof Error ? itemErr.message : String(itemErr || 'Yeniden adlandırma hatası');
        const errCode = (itemErr as NodeJS.ErrnoException)?.code;
        const errorDetail = errCode ? `[${errCode}] ${rawMsg}` : rawMsg;
        console.error(
          `[archive-clean-names] Öğe işlenemedi id=${sug.id} file=${sourceItem?.filename || '?'}: ${errorDetail}`
        );
        errors.push({ id: sug.id, reason: errorDetail, errorDetail });
        results.push({
          id: sug.id,
          ok: false,
          oldFilename: sourceItem?.filename || '',
          newFilename: sug.suggestedFilename || '',
          titleTr: sug.titleTr,
          category: sug.category,
          era: sug.era,
          renamedOnDisk: false,
          reason: errorDetail,
          errorDetail,
        });
      }

      if (i > 0 && i % 8 === 0) {
        await yieldToEventLoop();
      }
    }
  } else if (!applyChanges) {
    for (const sug of cleaned.suggestions) {
      const sourceItem = itemById.get(sug.id);
      results.push({
        id: sug.id,
        ok: true,
        oldFilename: sourceItem?.filename || '',
        newFilename: sug.suggestedFilename,
        titleTr: sug.titleTr,
        category: sug.category,
        era: sug.era,
        renamedOnDisk: false,
        reason: sug.reason,
      });
    }
  }

  return {
    ok: true,
    processedCount: batchTargets.length,
    appliedCount: applied.length,
    remainingBadNamesCount: Math.max(0, totalMatchingBeforeBatch - batchTargets.length),
    modelUsed: cleaned.modelUsed,
    usedLlm: cleaned.usedLlm,
    ...(aborted ? { aborted: true } : {}),
    suggestions: cleaned.suggestions,
    applied,
    results,
    errors,
  };
}

function isPathInsideOsTmpDir(targetAbsPath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    const tmpBase = (() => {
      const rawTmp = path.resolve(os.tmpdir());
      try {
        return fs.realpathSync(rawTmp);
      } catch {
        return rawTmp;
      }
    })();
    const candidateReal = (() => {
      const resolved = path.resolve(targetAbsPath);
      try {
        return fs.realpathSync(resolved);
      } catch {
        return resolved;
      }
    })();
    const normTmp = platform === 'win32' ? tmpBase.toLowerCase() : tmpBase;
    const normCand = platform === 'win32' ? candidateReal.toLowerCase() : candidateReal;
    const prefix = normTmp.endsWith(path.sep) ? normTmp : `${normTmp}${path.sep}`;
    return normCand === normTmp || normCand.startsWith(prefix);
  } catch {
    return false;
  }
}

function sendFileToWindowsRecycleBin(targetAbsPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const psScript =
      "Add-Type -AssemblyName Microsoft.VisualBasic; " +
      "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(" +
      "$env:BELGESELCI_TRASH_PATH, " +
      "[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, " +
      "[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)";

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        env: { ...process.env, BELGESELCI_TRASH_PATH: targetAbsPath },
        windowsHide: true,
        timeout: 15_000,
        maxBuffer: 512 * 1024,
      },
      (err, _stdout, stderr) => {
        if (err) {
          reject(new Error(stderr ? String(stderr).trim() : err.message));
          return;
        }
        resolve();
      }
    );
  });
}

/**
 * v5.2.14: Windows Recycle Bin deletion shield for verified archive files.
 * - On Windows (`win32`), for real archive files outside `os.tmpdir()` (and when `permanentDelete` is false),
 *   moves the file to Windows Recycle Bin via `Microsoft.VisualBasic.FileIO.FileSystem.DeleteFile`
 *   (path passed via environment variable with `shell: false` -> zero command injection risk).
 * - Outside Windows, inside `os.tmpdir()`, or if Recycle Bin fails, safely falls back to `fs.promises.unlink`.
 */
export async function moveArchiveFileToTrashOrDelete(
  absPath: string,
  options?: {
    permanentDelete?: boolean;
    platform?: NodeJS.Platform;
    recycleBinInvoker?: (targetAbsPath: string) => Promise<void>;
  }
): Promise<{ recycleBin: boolean }> {
  const platform = options?.platform ?? process.platform;
  const shouldUseRecycleBin =
    platform === 'win32' && !options?.permanentDelete && !isPathInsideOsTmpDir(absPath, platform);

  if (shouldUseRecycleBin) {
    try {
      const invoker = options?.recycleBinInvoker ?? sendFileToWindowsRecycleBin;
      await invoker(absPath);
      if (!fs.existsSync(absPath)) {
        return { recycleBin: true };
      }
    } catch {
      // Safe fallback to direct unlink below
    }
  }

  await fsp.unlink(absPath);
  return { recycleBin: false };
}

/**
 * Safely deletes one or more files STRICTLY inside `media-library/`.
 * Unconditionally blocks path traversal, symlink escapes, and any `projects/` path.
 * Uses Windows Recycle Bin for real local archive deletions on `win32` (with safe unlink fallback).
 */
export async function deleteArchiveItems(options: {
  ids?: string[];
  relPaths?: string[];
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
  permanentDelete?: boolean;
}): Promise<ArchiveDeleteResult> {
  const rootReal = getRealRoot(options.mediaLibraryRoot);
  const { rawDoc, items } = readLocalLibraryDoc(options.localLibraryJsonPath);

  const targetIds = Array.isArray(options.ids) ? options.ids.map((s) => String(s || '').trim()).filter(Boolean) : [];
  const targetRelPaths = Array.isArray(options.relPaths)
    ? options.relPaths.map((s) => String(s || '').trim()).filter(Boolean)
    : [];

  const deletedIds: string[] = [];
  const deletedRelPaths: string[] = [];
  const rejected: Array<{ target: string; reason: string }> = [];
  let movedToRecycleBinCount = 0;

  const byId = new Map<string, ArchiveLibraryRecord>();
  for (const it of items) {
    if (it?.id) byId.set(it.id, it);
  }
  const diskFiles = scanMediaFilesRecursive(rootReal);
  const fsIdToFile = new Map<string, { absPath: string; relPath: string }>();
  for (const df of diskFiles) {
    fsIdToFile.set(buildDeterministicFsId(df.relPath), { absPath: df.absPath, relPath: df.relPath });
  }

  const removedRelSet = new Set<string>();
  const removedIdSet = new Set<string>();

  const tryDeleteSingle = async (label: string, candidatePath: string, itemId?: string) => {
    const check = resolveStrictlyInsideMediaLibrary(rootReal, candidatePath);
    if (!check.safe) {
      rejected.push({ target: label, reason: check.reason });
      return;
    }
    if (!fs.existsSync(check.absPath)) {
      // Remove stale index record if it existed
      if (itemId) removedIdSet.add(itemId);
      rejected.push({ target: label, reason: 'Dosya diskte bulunamadı.' });
      return;
    }
    const lst = fs.lstatSync(check.absPath);
    if (!lst.isFile() || lst.isSymbolicLink()) {
      rejected.push({ target: label, reason: 'Yalnızca normal arşiv dosyaları silinebilir.' });
      return;
    }
    const delRes = await moveArchiveFileToTrashOrDelete(check.absPath, {
      permanentDelete: options.permanentDelete,
    });
    if (delRes.recycleBin) {
      movedToRecycleBinCount += 1;
    }
    removedRelSet.add(check.relPath.toLowerCase());
    if (itemId) {
      removedIdSet.add(itemId);
      deletedIds.push(itemId);
    }
    deletedRelPaths.push(check.relPath);
  };

  for (const id of targetIds) {
    // Reject obvious path-traversal attempts passed in id field
    if (id.includes('..') || id.includes('/') || id.includes('\\')) {
      rejected.push({ target: id, reason: 'Geçersiz arşiv ID (dizin karakteri yasak).' });
      continue;
    }
    const rec = byId.get(id);
    const recPath = getRecordPath(rec);
    if (rec && recPath) {
      await tryDeleteSingle(id, recPath, id);
      continue;
    }
    const unindexed = fsIdToFile.get(id);
    if (unindexed) {
      await tryDeleteSingle(id, unindexed.absPath, id);
      continue;
    }
    rejected.push({ target: id, reason: 'Arşiv öğesi bulunamadı.' });
  }

  for (const rel of targetRelPaths) {
    await tryDeleteSingle(rel, rel, buildDeterministicFsId(rel));
  }

  if (removedIdSet.size > 0 || removedRelSet.size > 0) {
    const remaining = items.filter((it) => {
      if (!it) return false;
      if (it.id && removedIdSet.has(it.id)) return false;
      const itPath = getRecordPath(it);
      if (itPath) {
        const check = resolveStrictlyInsideMediaLibrary(rootReal, itPath);
        if (check.safe && removedRelSet.has(check.relPath.toLowerCase())) return false;
      }
      return true;
    });
    await writeLocalLibraryDoc(options.localLibraryJsonPath, rawDoc, remaining);
  }

  return {
    ok: deletedRelPaths.length > 0 && rejected.length === 0,
    deletedCount: deletedRelPaths.length,
    movedToRecycleBinCount,
    deletedIds,
    deletedRelPaths,
    rejected,
  };
}

function scoreDuplicateKeepCandidate(params: {
  relPath: string;
  rec?: ArchiveLibraryRecord;
}): number {
  const relPosix = toPosix(params.relPath);
  const parts = relPosix.split('/');
  const topFolder = parts.length > 1 ? parts[0] : '';
  const topLower = topFolder.toLowerCase();
  const inQuarantineOrManual =
    QUARANTINE_FOLDERS.has(topLower) ||
    relPosix.toLowerCase().includes('/_manuel_inceleme/') ||
    relPosix.toLowerCase().includes('/_elenenler/') ||
    relPosix.toLowerCase().includes('/_quarantine_duplicates/');

  let score = 0;

  // Priority 1: File inside an official closed category folder (or categorized subfolder) beats pending/rootless
  if (OFFICIAL_CLOSED_CATEGORY_IDS.has(topLower)) {
    score += 20000;
  } else if (
    topLower &&
    !PENDING_INTAKE_OR_UNTAGGED_FOLDERS.has(topLower) &&
    !inQuarantineOrManual
  ) {
    score += 10000;
  } else if (inQuarantineOrManual) {
    score -= 10000;
  }

  // Priority 2: Cleaner titleTr & richer Turkish metadata beats raw/broken/empty metadata
  const rec = params.rec;
  const filename = path.basename(relPosix);
  const rawTitleTr = String(rec?.titleTr || rec?.cleanName || '').trim();
  const repairedTitleTr = repairTurkishMojibake(rawTitleTr);
  const badCheck = detectBrokenArchiveName({
    filename,
    titleTr: rawTitleTr || filename,
    relPath: relPosix,
  });

  if (!badCheck.isBroken) {
    score += 2000;
  }
  if (!isMeaninglessFilename(filename)) {
    score += 400;
  }
  if (repairedTitleTr && repairedTitleTr !== filename && repairedTitleTr.length >= 4 && !hasMojibake(rawTitleTr)) {
    score += 600;
  } else if (repairedTitleTr && repairedTitleTr !== filename && repairedTitleTr.length >= 4) {
    score += 350;
  }
  if (/[çğıöşüÇĞİÖŞÜ]/.test(repairedTitleTr)) {
    score += 250;
  }
  if (Array.isArray(rec?.tagsTr) && rec.tagsTr.length > 0) {
    score += 200 + Math.min(rec.tagsTr.length, 6) * 20;
  }
  if (typeof rec?.era === 'string' && rec.era.trim()) {
    score += 150;
  }
  if (
    (typeof rec?.descriptionTr === 'string' && rec.descriptionTr.trim()) ||
    (typeof rec?.qualityNote === 'string' && rec.qualityNote.trim())
  ) {
    score += 100;
  }
  if (rec) {
    score += 80;
  }

  // Prefer files without obvious duplicate copy suffixes like `_copy`, `_kopya`, `(1)`
  if (/(?:_copy|_kopya|\(\d+\)|_dup)(?=\.[^.]+$)/i.test(filename)) {
    score -= 120;
  }

  // Prefer shallower clean category paths over nested leftovers
  if (parts.length === 2) {
    score += 40;
  }

  return score;
}

/**
 * v5.2.7 — Smart 0-Quota SHA-256 Archive Deduplication (`media-library/` ONLY).
 * Keeps EXACTLY ONE master copy per identical SHA-256 group:
 *  1) Official / categorized folder (`Antik_Mimari`, `Dinler_Tarihi`, `mimari_tapinak`, etc.) over `yeni_kategoriler/` or rootless.
 *  2) Cleaner / richer Turkish `titleTr` and metadata over raw/broken metadata.
 * Unlinks redundant copies STRICTLY inside `media-library/` and syncs `local_library.json` atomically.
 */
export async function deduplicateArchiveItems(options: {
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
  dryRun?: boolean;
}): Promise<ArchiveDeduplicateResult> {
  const rootReal = getRealRoot(options.mediaLibraryRoot);
  const { rawDoc, items } = readLocalLibraryDoc(options.localLibraryJsonPath);

  const byRelPath = new Map<string, ArchiveLibraryRecord>();
  for (const rec of items) {
    const recPath = getRecordPath(rec);
    if (!rec || !recPath) continue;
    const check = resolveStrictlyInsideMediaLibrary(rootReal, recPath);
    if (check.safe) {
      byRelPath.set(check.relPath.toLowerCase(), rec);
    }
  }

  const diskFiles = scanMediaFilesRecursive(rootReal);
  const groupsBySha = new Map<
    string,
    Array<{
      absPath: string;
      relPath: string;
      sizeBytes: number;
      rec?: ArchiveLibraryRecord;
      score: number;
    }>
  >();

  for (const df of diskFiles) {
    if (df.sizeBytes <= 0) continue;
    let sha = '';
    try {
      sha = (await computeFileSha256(df.absPath)).toLowerCase();
    } catch {
      sha = '';
    }
    if (!sha) continue;
    const rec = byRelPath.get(df.relPath.toLowerCase());
    const score = scoreDuplicateKeepCandidate({ relPath: df.relPath, rec });
    const list = groupsBySha.get(sha) || [];
    list.push({
      absPath: df.absPath,
      relPath: df.relPath,
      sizeBytes: df.sizeBytes,
      rec,
      score,
    });
    groupsBySha.set(sha, list);
  }

  const keptRelPaths: string[] = [];
  const deletedRelPaths: string[] = [];
  const deletedIds: string[] = [];
  const removedRelSet = new Set<string>();
  const removedIdSet = new Set<string>();
  const rejected: Array<{ target: string; reason: string }> = [];
  let duplicateGroups = 0;
  let freedBytes = 0;

  for (const group of groupsBySha.values()) {
    if (group.length <= 1) continue;
    duplicateGroups += 1;

    group.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.relPath.localeCompare(b.relPath);
    });

    const master = group[0];
    keptRelPaths.push(master.relPath);

    const extras = group.slice(1);
    for (const extra of extras) {
      const check = resolveStrictlyInsideMediaLibrary(rootReal, extra.absPath);
      if (!check.safe) {
        rejected.push({ target: extra.relPath, reason: check.reason });
        continue;
      }
      if (check.relPath.toLowerCase() === master.relPath.toLowerCase()) {
        continue;
      }
      try {
        const lst = fs.lstatSync(check.absPath);
        if (!lst.isFile() || lst.isSymbolicLink()) {
          rejected.push({
            target: extra.relPath,
            reason: 'Yalnızca normal arşiv dosyaları silinebilir.',
          });
          continue;
        }
        if (!options.dryRun) {
          await fsp.unlink(check.absPath);
          // Clean up empty subfolders inside yeni_kategoriler/ only
          const parentLower = path.dirname(check.absPath).toLowerCase();
          const intakeRootLower = path.join(rootReal, 'yeni_kategoriler').toLowerCase();
          if (parentLower.startsWith(intakeRootLower + path.sep)) {
            const rem = await fsp.readdir(path.dirname(check.absPath)).catch(() => ['keep']);
            if (rem.length === 0) {
              await fsp.rmdir(path.dirname(check.absPath)).catch(() => undefined);
            }
          }
        }
        deletedRelPaths.push(check.relPath);
        removedRelSet.add(check.relPath.toLowerCase());
        const recId = extra.rec?.id || buildDeterministicFsId(check.relPath);
        deletedIds.push(recId);
        if (extra.rec?.id) removedIdSet.add(extra.rec.id);
        freedBytes += extra.sizeBytes;
      } catch (err) {
        rejected.push({
          target: extra.relPath,
          reason: err instanceof Error ? err.message : 'Duble dosya silinemedi.',
        });
      }
    }
  }

  if (!options.dryRun && (removedRelSet.size > 0 || removedIdSet.size > 0)) {
    const remaining = items
      .filter((it) => {
        if (!it) return false;
        if (it.id && removedIdSet.has(it.id)) return false;
        const itPath = getRecordPath(it);
        if (itPath) {
          const check = resolveStrictlyInsideMediaLibrary(rootReal, itPath);
          if (check.safe && removedRelSet.has(check.relPath.toLowerCase())) return false;
        }
        return true;
      })
      .map((it) => {
        const next = { ...it };
        if (typeof next.titleTr === 'string' && hasMojibake(next.titleTr)) {
          next.titleTr = repairTurkishMojibake(next.titleTr);
        }
        if (Array.isArray(next.tagsTr)) {
          next.tagsTr = next.tagsTr.map((t) => repairTurkishMojibake(String(t)));
        }
        return next;
      });
    await writeLocalLibraryDoc(options.localLibraryJsonPath, rawDoc, remaining);
  }

  const deletedCount = deletedRelPaths.length;
  const keptCount = keptRelPaths.length;
  const freedMb = (freedBytes / (1024 * 1024)).toFixed(1);
  const summaryTr =
    duplicateGroups === 0
      ? 'Arşivde silinecek birebir SHA-256 duble kopya bulunamadı.'
      : options.dryRun
        ? `${duplicateGroups} duble grupta ${keptCount} ana kopya korunacak, ${deletedCount} fazla kopya (${freedMb} MB) temizlenmeye hazır.`
        : `${duplicateGroups} duble gruptan ${deletedCount} fazla kopya güvenle silindi (${keptCount} ana kopya korundu · ${freedMb} MB açıldı).`;

  return {
    ok: rejected.length === 0,
    duplicateGroups,
    keptCount,
    deletedCount,
    freedBytes,
    keptRelPaths,
    deletedRelPaths,
    deletedIds,
    rejected,
    summaryTr,
  };
}

/**
 * Copies ONLY high-quality, approved AI images & videos from `projects/<slug>/media/`
 * into `media-library/` with SHA-256 deduplication and clean category classification.
 * NEVER modifies, moves, or deletes any file inside `projects/<slug>/`!
 */
export async function exportApprovedProjectMediaToArchive(params: {
  projectSlug: string;
  projectDir: string;
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
  rejectedSceneIndices?: Set<number>;
}): Promise<ArchiveExportApprovedResult> {
  const projectReal = getRealRoot(params.projectDir);
  const archiveReal = getRealRoot(params.mediaLibraryRoot);
  await fsp.mkdir(archiveReal, { recursive: true });

  const timelinePath = path.join(projectReal, 'timeline.json');
  if (!fs.existsSync(timelinePath)) {
    throw new Error(`Proje timeline.json bulunamadı (${params.projectSlug}).`);
  }

  const timeline = JSON.parse(await fsp.readFile(timelinePath, 'utf-8')) as {
    title?: string;
    projectTitle?: string;
    eraAnchor?: { era?: string; genre?: string };
    scenes?: Array<Record<string, unknown>>;
  };
  const scenes = Array.isArray(timeline.scenes) ? timeline.scenes : [];

  // Read optional qa_audit_report.json to exclude scenes with unresolved critical visual issues
  const criticalQaSceneIndices = new Set<number>(params.rejectedSceneIndices || []);
  const qaPath = path.join(projectReal, 'qa_audit_report.json');
  if (fs.existsSync(qaPath)) {
    try {
      const qaDoc = JSON.parse(await fsp.readFile(qaPath, 'utf-8')) as {
        issues?: Array<{ sceneIndex?: number; severity?: string; dismissed?: boolean }>;
      };
      for (const iss of qaDoc.issues || []) {
        if (
          iss &&
          !iss.dismissed &&
          iss.severity === 'critical' &&
          typeof iss.sceneIndex === 'number'
        ) {
          criticalQaSceneIndices.add(iss.sceneIndex);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // Build existing archive SHA-256 index for zero-duplicate export
  const existingHashes = new Set<string>();
  const existingDisk = scanMediaFilesRecursive(archiveReal);
  for (const df of existingDisk) {
    try {
      const sha = await computeFileSha256(df.absPath);
      if (sha) existingHashes.add(sha);
    } catch {
      // Ignore
    }
  }

  const { rawDoc, items: libraryItems } = readLocalLibraryDoc(params.localLibraryJsonPath);
  for (const rec of libraryItems) {
    if (typeof rec?.sha256 === 'string' && rec.sha256) {
      existingHashes.add(rec.sha256);
    }
  }

  const exportedItems: ArchiveExportApprovedResult['exportedItems'] = [];
  let skippedDuplicateCount = 0;
  let skippedLowQualityOrExcludedCount = 0;
  const seenProjectHashes = new Set<string>();

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i] || {};
    if (criticalQaSceneIndices.has(i)) {
      skippedLowQualityOrExcludedCount += 1;
      continue;
    }

    const mediaType = String(sc.mediaType || '').toLowerCase();
    const source = String(sc.source || sc.stockSource || '').toLowerCase();
    // Skip motion graphics / custom_html and already-local/remote stock clips
    if (
      mediaType === 'motion_graphic' ||
      mediaType === 'stock_photo' ||
      mediaType === 'stock_video' ||
      source === 'local' ||
      source === 'pexels' ||
      source === 'pixabay' ||
      source === 'wikimedia'
    ) {
      skippedLowQualityOrExcludedCount += 1;
      continue;
    }

    const relMedia = String(sc.filename || sc.imagePath || sc.videoPath || '').trim();
    if (!relMedia || relMedia.includes('..') || path.isAbsolute(relMedia)) {
      skippedLowQualityOrExcludedCount += 1;
      continue;
    }

    const srcAbs = path.resolve(projectReal, relMedia);
    if (!srcAbs.startsWith(projectReal + path.sep) || !fs.existsSync(srcAbs)) {
      skippedLowQualityOrExcludedCount += 1;
      continue;
    }

    const ext = path.extname(srcAbs).toLowerCase();
    const mediaKind: 'image' | 'video' | null = IMAGE_EXTS.has(ext)
      ? 'image'
      : VIDEO_EXTS.has(ext)
        ? 'video'
        : null;
    if (!mediaKind) {
      skippedLowQualityOrExcludedCount += 1;
      continue;
    }

    const st = await fsp.stat(srcAbs).catch(() => null);
    if (!st || !st.isFile() || st.size < 1024) {
      skippedLowQualityOrExcludedCount += 1;
      continue;
    }

    let width = 0;
    let height = 0;
    if (mediaKind === 'image') {
      const dims = probeImageDimensionsSync(srcAbs);
      if (dims) {
        width = dims.width;
        height = dims.height;
        if (width < 640 || height < 360) {
          skippedLowQualityOrExcludedCount += 1;
          continue;
        }
      }
    }

    const sha = await computeFileSha256(srcAbs);
    if (!sha || existingHashes.has(sha) || seenProjectHashes.has(sha)) {
      skippedDuplicateCount += 1;
      continue;
    }
    seenProjectHashes.add(sha);
    existingHashes.add(sha);

    const rawCategory =
      String(timeline.eraAnchor?.genre || '').trim() ||
      sanitizeCategoryFolderName(params.projectSlug.replace(/_belgeseli$/i, ''));
    const era = String(sc.era || timeline.eraAnchor?.era || '').trim();
    const titleTr = String(sc.cleanTitle || sc.title || path.basename(srcAbs, ext)).trim();
    const category = canonicalizeArchiveCategory(
      rawCategory,
      `${titleTr} ${era} ${params.projectSlug}`
    );
    const slugBase = sanitizeAsciiSlug(`${params.projectSlug}_s${i + 1}_${titleTr}`, 56);
    const destDir = path.join(archiveReal, category);
    await fsp.mkdir(destDir, { recursive: true });

    let destFilename = `${slugBase}${ext}`;
    let destAbs = path.join(destDir, destFilename);
    if (fs.existsSync(destAbs)) {
      destFilename = `${slugBase}_${sha.slice(0, 6)}${ext}`;
      destAbs = path.join(destDir, destFilename);
    }

    const safeCheck = resolveStrictlyInsideMediaLibrary(archiveReal, destAbs);
    if (!safeCheck.safe) {
      skippedLowQualityOrExcludedCount += 1;
      continue;
    }

    // COPY ONLY — never moves or modifies project media!
    await fsp.copyFile(srcAbs, safeCheck.absPath);

    const newId = `arch_${sha.slice(0, 12)}`;
    const newRecord: ArchiveLibraryRecord = {
      id: newId,
      filePath: safeCheck.absPath,
      filename: destFilename,
      cleanName: titleTr,
      mediaKind,
      category,
      era,
      titleTr,
      descriptionTr: String(sc.visualDescription || sc.matchedExcerpt || titleTr).slice(0, 220),
      tagsTr: [category, ...(era ? [era] : []), 'yz_uretim'],
      tagsEn: [mediaKind === 'video' ? 'ai_video' : 'ai_image'],
      width,
      height,
      orientation: width >= height && width > 0 ? 'landscape' : 'landscape',
      qualityScore: 9,
      qualityDecision: 'keep',
      qualityNote: `Projeden aktarıldı (${params.projectSlug})`,
      sha256: sha,
      sourceProject: params.projectSlug,
      addedAt: new Date().toISOString(),
    };

    libraryItems.push(newRecord);
    exportedItems.push({
      id: newId,
      sourceRelPath: toPosix(relMedia),
      archiveRelPath: safeCheck.relPath,
      category,
      mediaKind,
    });
  }

  if (exportedItems.length > 0) {
    await writeLocalLibraryDoc(params.localLibraryJsonPath, rawDoc, libraryItems);
  }

  const summaryTr =
    exportedItems.length > 0
      ? `${exportedItems.length} onaylı medya arşive güvenle kopyalandı${
          skippedDuplicateCount > 0 ? ` (${skippedDuplicateCount} tekrar atlandı)` : ''
        }. Proje dosyalarınız olduğu gibi korundu.`
      : skippedDuplicateCount > 0
        ? `Tüm onaylı medyalar zaten arşivde mevcut (${skippedDuplicateCount} tekrar atlandı).`
        : 'Aktarılabilecek yeni onaylı YZ görseli/videosu bulunamadı.';

  return {
    ok: true,
    projectSlug: params.projectSlug,
    exportedCount: exportedItems.length,
    skippedDuplicateCount,
    skippedLowQualityOrExcludedCount,
    exportedItems,
    summaryTr,
  };
}

export interface ArchiveExportAllProjectsCopiedItem {
  projectSlug: string;
  subFolder: 'images' | 'ai_video' | 'stock';
  sourceRelPath: string;
  copiedRelPath: string;
  mediaKind: 'image' | 'video';
  sha256: string;
}

export interface ArchiveExportAllProjectsResult {
  ok: true;
  copyOnly: true;
  scannedProjects: number;
  scannedProjectSlugs: string[];
  copiedCount: number;
  skippedDuplicateCount: number;
  skippedCorruptOrExcludedCount: number;
  targetDirRelPath: string;
  copiedItems: ArchiveExportAllProjectsCopiedItem[];
  summaryTr: string;
}

const ALL_PROJECTS_ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const ALL_PROJECTS_ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv']);
const ALL_PROJECTS_EXCLUDED_SUBDIRS = new Set([
  'motion',
  'music',
  'output',
  '_trash',
  '.git',
  'node_modules',
  '__pycache__',
]);
const ALL_PROJECTS_ALLOWED_SOURCES: ReadonlyArray<{
  subFolder: 'images' | 'ai_video' | 'stock';
  relParts: readonly [string, string];
}> = [
  { subFolder: 'images', relParts: ['media', 'images'] },
  { subFolder: 'ai_video', relParts: ['media', 'ai_video'] },
  { subFolder: 'stock', relParts: ['media', 'stock'] },
];

/**
 * v5.2.12 — Copy-Only All-Projects Media Collector.
 * Scans ALL project folders inside `projectsRoot`, reading ONLY `media/images`, `media/ai_video`,
 * and `media/stock` (strictly excluding `media/motion/`, `media/music/`, `output/`, and `< 1024 B`
 * corrupt files). Deduplicates by SHA-256 against all existing files in `media-library/` and
 * `local_library.json`, and copies ONLY missing new media into `media-library/yeni_kategoriler/`.
 * NEVER moves, renames, modifies, or deletes ANY file inside `projects/`.
 */
export async function exportAllProjectsMediaToArchive(params: {
  projectsRoot: string;
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
}): Promise<ArchiveExportAllProjectsResult> {
  const projectsReal = getRealRoot(params.projectsRoot);
  const archiveReal = getRealRoot(params.mediaLibraryRoot);
  await fsp.mkdir(archiveReal, { recursive: true });

  // Build SHA-256 index of everything already present in media-library/ (including yeni_kategoriler/)
  const existingHashes = new Set<string>();
  const existingDisk = scanMediaFilesRecursive(archiveReal);
  for (const df of existingDisk) {
    try {
      const sha = await computeFileSha256(df.absPath);
      if (sha) existingHashes.add(sha);
    } catch {
      // Ignore unreadable archive file
    }
  }
  const { items: libraryItems } = readLocalLibraryDoc(params.localLibraryJsonPath);
  for (const rec of libraryItems) {
    if (typeof rec?.sha256 === 'string' && rec.sha256.trim()) {
      existingHashes.add(rec.sha256.trim().toLowerCase());
    }
  }

  const intakeDirRel = 'yeni_kategoriler';
  const intakeDirAbs = path.join(archiveReal, intakeDirRel);

  const scannedProjectSlugs: string[] = [];
  const copiedItems: ArchiveExportAllProjectsCopiedItem[] = [];
  let skippedDuplicateCount = 0;
  let skippedCorruptOrExcludedCount = 0;

  if (!fs.existsSync(projectsReal)) {
    return {
      ok: true,
      copyOnly: true,
      scannedProjects: 0,
      scannedProjectSlugs: [],
      copiedCount: 0,
      skippedDuplicateCount: 0,
      skippedCorruptOrExcludedCount: 0,
      targetDirRelPath: intakeDirRel,
      copiedItems: [],
      summaryTr: 'projects/ klasörü bulunamadı; taranacak proje yok.',
    };
  }

  let projectEntries: fs.Dirent[] = [];
  try {
    projectEntries = fs
      .readdirSync(projectsReal, { withFileTypes: true })
      .filter((ent) => ent.isDirectory() && !ent.isSymbolicLink() && !ent.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    projectEntries = [];
  }

  const collectFilesInAllowedDir = (
    dirAbs: string,
    projectRealDir: string,
    depth: number,
    out: string[]
  ) => {
    if (depth > 4 || !fs.existsSync(dirAbs)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      if (ent.isSymbolicLink()) continue;
      const fullPath = path.resolve(dirAbs, ent.name);
      if (!fullPath.startsWith(projectRealDir + path.sep)) continue;
      if (ent.isDirectory()) {
        if (ALL_PROJECTS_EXCLUDED_SUBDIRS.has(ent.name.toLowerCase())) continue;
        collectFilesInAllowedDir(fullPath, projectRealDir, depth + 1, out);
      } else if (ent.isFile()) {
        out.push(fullPath);
      }
    }
  };

  for (const projEnt of projectEntries) {
    const projectSlug = projEnt.name;
    const projectAbs = path.resolve(projectsReal, projectSlug);
    if (!projectAbs.startsWith(projectsReal + path.sep)) continue;
    let projectRealDir: string;
    try {
      projectRealDir = fs.realpathSync(projectAbs);
    } catch {
      continue;
    }
    if (!projectRealDir.startsWith(projectsReal + path.sep)) continue;

    scannedProjectSlugs.push(projectSlug);

    for (const srcSpec of ALL_PROJECTS_ALLOWED_SOURCES) {
      const subDirAbs = path.resolve(projectRealDir, srcSpec.relParts[0], srcSpec.relParts[1]);
      if (!subDirAbs.startsWith(projectRealDir + path.sep) || !fs.existsSync(subDirAbs)) {
        continue;
      }
      let subDirReal: string;
      try {
        const subSt = fs.lstatSync(subDirAbs);
        if (subSt.isSymbolicLink() || !subSt.isDirectory()) continue;
        subDirReal = fs.realpathSync(subDirAbs);
      } catch {
        continue;
      }
      if (!subDirReal.startsWith(projectRealDir + path.sep)) continue;

      const candidateFiles: string[] = [];
      collectFilesInAllowedDir(subDirReal, projectRealDir, 0, candidateFiles);

      for (const srcFileAbs of candidateFiles) {
        let srcFileReal: string;
        try {
          const lst = fs.lstatSync(srcFileAbs);
          if (lst.isSymbolicLink() || !lst.isFile()) {
            skippedCorruptOrExcludedCount += 1;
            continue;
          }
          srcFileReal = fs.realpathSync(srcFileAbs);
        } catch {
          skippedCorruptOrExcludedCount += 1;
          continue;
        }
        if (!srcFileReal.startsWith(projectRealDir + path.sep)) {
          skippedCorruptOrExcludedCount += 1;
          continue;
        }

        const ext = path.extname(srcFileReal).toLowerCase();
        const mediaKind: 'image' | 'video' | null = ALL_PROJECTS_ALLOWED_IMAGE_EXTS.has(ext)
          ? 'image'
          : ALL_PROJECTS_ALLOWED_VIDEO_EXTS.has(ext)
            ? 'video'
            : null;
        if (!mediaKind) {
          skippedCorruptOrExcludedCount += 1;
          continue;
        }

        const st = await fsp.stat(srcFileReal).catch(() => null);
        if (!st || !st.isFile() || st.size < 1024) {
          skippedCorruptOrExcludedCount += 1;
          continue;
        }

        const sha = (await computeFileSha256(srcFileReal)).toLowerCase();
        if (!sha) {
          skippedCorruptOrExcludedCount += 1;
          continue;
        }
        if (existingHashes.has(sha)) {
          skippedDuplicateCount += 1;
          continue;
        }

        await fsp.mkdir(intakeDirAbs, { recursive: true });
        const cleanProjSlug = sanitizeAsciiSlug(projectSlug, 36);
        const cleanFileBase = sanitizeAsciiSlug(path.basename(srcFileReal, ext), 48);
        let destFilename = `${cleanProjSlug}_${srcSpec.subFolder}_${cleanFileBase}${ext}`;
        let destAbs = path.join(intakeDirAbs, destFilename);
        if (fs.existsSync(destAbs)) {
          destFilename = `${cleanProjSlug}_${srcSpec.subFolder}_${cleanFileBase}_${sha.slice(0, 6)}${ext}`;
          destAbs = path.join(intakeDirAbs, destFilename);
        }

        const safeCheck = resolveStrictlyInsideMediaLibrary(archiveReal, destAbs);
        if (!safeCheck.safe) {
          skippedCorruptOrExcludedCount += 1;
          continue;
        }

        // STRICTLY COPY-ONLY: never modifies, moves, or deletes any project file!
        await fsp.copyFile(srcFileReal, safeCheck.absPath);
        existingHashes.add(sha);

        copiedItems.push({
          projectSlug,
          subFolder: srcSpec.subFolder,
          sourceRelPath: toPosix(path.relative(projectsReal, srcFileReal)),
          copiedRelPath: safeCheck.relPath,
          mediaKind,
          sha256: sha,
        });
      }
    }
  }

  const scannedProjects = scannedProjectSlugs.length;
  const copiedCount = copiedItems.length;
  const summaryTr =
    scannedProjects === 0
      ? 'projects/ klasöründe taranacak proje bulunamadı.'
      : copiedCount > 0
        ? `${scannedProjects} proje tarandı: ${copiedCount} yeni medya tasnif kutusuna kopyalandı${
            skippedDuplicateCount > 0
              ? `, ${skippedDuplicateCount} zaten kütüphanede olduğu için atlandı`
              : ''
          }${
            skippedCorruptOrExcludedCount > 0
              ? `, ${skippedCorruptOrExcludedCount} bozuk/uygunsuz dosya hariç tutuldu`
              : ''
          }.`
        : skippedDuplicateCount > 0
          ? `${scannedProjects} proje tarandı: yeni medya bulunamadı (${skippedDuplicateCount} medya zaten kütüphanede olduğu için atlandı).`
          : `${scannedProjects} proje tarandı: aktarılacak uygun medya bulunamadı.`;

  return {
    ok: true,
    copyOnly: true,
    scannedProjects,
    scannedProjectSlugs,
    copiedCount,
    skippedDuplicateCount,
    skippedCorruptOrExcludedCount,
    targetDirRelPath: intakeDirRel,
    copiedItems,
    summaryTr,
  };
}

/**
 * Copy-only exporter for `non_16_9` (or explicitly selected) archive media items
 * into `media-library/_nano_banana_16_9_paket/` for Nano Banana 16:9 outpainting.
 * NEVER moves, renames, or deletes any original archive file!
 */
export async function exportArchiveItemsCopyPack(options: {
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
  ids?: string[];
  onlyImages?: boolean;
  onlyNon16By9?: boolean;
}): Promise<ArchiveCopyPackResult> {
  const archiveReal = getRealRoot(options.mediaLibraryRoot);
  await fsp.mkdir(archiveReal, { recursive: true });

  const targetDirAbs = path.join(archiveReal, NANO_BANANA_PACK_DIR_NAME);
  const targetDirCheck = resolveStrictlyInsideMediaLibrary(archiveReal, targetDirAbs);
  if (!targetDirCheck.safe) {
    throw new Error(`Güvenli paket klasörü çözümlenemedi: ${targetDirCheck.reason}`);
  }
  await fsp.mkdir(targetDirCheck.absPath, { recursive: true });

  const cleanIds = Array.isArray(options.ids)
    ? options.ids.map((v) => String(v || '').trim()).filter(Boolean)
    : [];
  const enforceNon16By9 =
    typeof options.onlyNon16By9 === 'boolean' ? options.onlyNon16By9 : cleanIds.length === 0;

  const listed = await listArchiveItems({
    mediaLibraryRoot: archiveReal,
    localLibraryJsonPath: options.localLibraryJsonPath,
    filters: cleanIds.length > 0 ? undefined : { quality: 'non_16_9' },
  });

  const requestedSet = cleanIds.length > 0 ? new Set(cleanIds) : null;
  let candidates = requestedSet
    ? listed.items.filter((it) => requestedSet.has(it.id))
    : listed.items;

  if (enforceNon16By9) {
    candidates = candidates.filter((it) => it.qualityFlags.includes('non_16_9'));
  }

  if (options.onlyImages) {
    candidates = candidates.filter((it) => it.mediaKind === 'image');
  }

  const copiedItems: ArchiveCopyPackResult['copiedItems'] = [];
  let skippedCount = 0;

  for (const item of candidates) {
    const srcCheck = resolveStrictlyInsideMediaLibrary(archiveReal, item.relPath);
    if (!srcCheck.safe || !fs.existsSync(srcCheck.absPath)) {
      skippedCount += 1;
      continue;
    }

    const ext = path.extname(item.filename) || path.extname(srcCheck.absPath) || '.png';
    const rawBase = path.basename(item.filename, ext);
    const catPrefix = sanitizeAsciiSlug(item.category || 'genel', 24);
    const fileSlug = sanitizeAsciiSlug(rawBase || item.titleTr || item.id, 64);
    const baseName = `${catPrefix}_${fileSlug}`;

    let destFilename = `${baseName}${ext.toLowerCase()}`;
    let destAbs = path.join(targetDirCheck.absPath, destFilename);
    let collisionIdx = 1;
    while (fs.existsSync(destAbs)) {
      const existingSha = await computeFileSha256(destAbs).catch(() => '');
      if (existingSha && item.sha256 && existingSha === item.sha256) {
        break;
      }
      collisionIdx += 1;
      destFilename = `${baseName}_${collisionIdx}${ext.toLowerCase()}`;
      destAbs = path.join(targetDirCheck.absPath, destFilename);
    }

    const destCheck = resolveStrictlyInsideMediaLibrary(archiveReal, destAbs);
    if (!destCheck.safe) {
      skippedCount += 1;
      continue;
    }

    await fsp.copyFile(srcCheck.absPath, destCheck.absPath);
    copiedItems.push({
      id: item.id,
      sourceRelPath: srcCheck.relPath,
      sourceFilename: item.filename,
      copiedRelPath: destCheck.relPath,
      copiedFilename: destFilename,
      width: item.width,
      height: item.height,
      aspectRatio: item.aspectRatio,
      category: item.category,
      titleTr: item.titleTr,
    });
  }

  const manifestAbs = path.join(targetDirCheck.absPath, 'manifest.json');
  const manifestCheck = resolveStrictlyInsideMediaLibrary(archiveReal, manifestAbs);
  if (!manifestCheck.safe) {
    throw new Error('manifest.json hedef yolu arşiv dışına taştı.');
  }

  const manifestPayload = {
    schemaVersion: '1.0',
    generatedAt: new Date().toISOString(),
    copyOnly: true,
    noteTr:
      'Bu klasördeki dosyalar yalnızca Nano Banana 16:9 düzenlemesi için kopyalanmıştır; media-library/ içindeki orijinal dosyalara dokunulmamıştır.',
    targetFolderName: NANO_BANANA_PACK_DIR_NAME,
    targetFolderRelPath: targetDirCheck.relPath,
    targetFolderAbsPath: targetDirCheck.absPath,
    copiedCount: copiedItems.length,
    skippedCount,
    items: copiedItems,
  };
  await fsp.writeFile(manifestCheck.absPath, `${JSON.stringify(manifestPayload, null, 2)}\n`, 'utf-8');

  const summaryTr =
    copiedItems.length > 0
      ? `${copiedItems.length} adet 16:9 dışı medya orijinallerine dokunulmadan KOPYA olarak hazırlandı → ${targetDirCheck.absPath}`
      : '16:9 dışı kopyalanacak uygun medya bulunamadı.';

  return {
    ok: true,
    copyOnly: true,
    copiedCount: copiedItems.length,
    skippedCount,
    targetFolderName: NANO_BANANA_PACK_DIR_NAME,
    targetFolderRelPath: targetDirCheck.relPath,
    targetFolderAbsPath: targetDirCheck.absPath,
    manifestRelPath: manifestCheck.relPath,
    manifestAbsPath: manifestCheck.absPath,
    copiedItems,
    summaryTr,
  };
}

// =============================================================================
// v5.2.11 — Perceptual Visual/Video Duplicate Scanner & Resumable Deep Audit
// =============================================================================

export const DEEP_AUDIT_VERSION = 'v5.2.11';

export interface ArchiveVisualDuplicateScanResponse extends ScanVisualDuplicatesResult {
  groups: VisualSimilarityGroup[];
  summaryTr: string;
}

/**
 * 0-Quota perceptual visual/video duplicate scan (`dHash` / `centerDHash` / multi-frame video `dHash`)
 * with atomic cache persistence (`media-library/visual_fingerprints.cache.json`).
 * NEVER auto-deletes any file.
 */
export async function scanArchiveVisualDuplicates(options: {
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
  maxItems?: number;
  forceRescan?: boolean;
  signal?: AbortSignal;
  ffmpegBin?: string;
  ffprobeBin?: string;
}): Promise<ArchiveVisualDuplicateScanResponse> {
  const listed = await listArchiveItems({
    mediaLibraryRoot: options.mediaLibraryRoot,
    localLibraryJsonPath: options.localLibraryJsonPath,
    signal: options.signal,
  });
  const shaByRelPath = new Map<string, string>();
  for (const it of listed.items) {
    if (it.sha256) {
      shaByRelPath.set(it.relPath.toLowerCase(), it.sha256);
    }
  }

  const scanRes = await scanVisualDuplicatesInArchive({
    mediaLibraryRoot: options.mediaLibraryRoot,
    shaByRelPath,
    maxItems: options.maxItems,
    forceRescan: options.forceRescan,
    signal: options.signal,
    ffmpegBin: options.ffmpegBin,
    ffprobeBin: options.ffprobeBin,
  });

  const summaryTr = scanRes.aborted
    ? `Görsel/Video ikiz taraması durduruldu (${scanRes.cachedCount}/${scanRes.totalMediaCount} önbellekte · ${scanRes.groups.length} ikiz grubu).`
    : scanRes.done
      ? scanRes.groups.length > 0
        ? `${scanRes.totalMediaCount} medya tarandı · ${scanRes.groups.length} algısal ikiz grubunda ${scanRes.similarItemCount} benzer öğe bulundu (hiçbir dosya otomatik silinmedi).`
        : `${scanRes.totalMediaCount} medya tarandı · algısal görsel/video ikizi bulunamadı.`
      : `${scanRes.cachedCount}/${scanRes.totalMediaCount} parmak izi hazır (kalan ${scanRes.remainingToCompute}) · şu ana kadar ${scanRes.groups.length} ikiz grubu.`;

  return {
    ...scanRes,
    summaryTr,
  };
}

export interface ArchiveDismissVisualPairResult {
  ok: true;
  addedPairCount: number;
  dismissedPairCount: number;
  resolvedRelPaths: string[];
}

/**
 * v5.2.14: Resolves `itemIds` and/or `relPaths` strictly inside `mediaLibraryRoot`
 * and permanently persists all pairwise combinations into `visual_fingerprints.cache.json`
 * (`dismissedPairs`) so they never re-appear as visual twins.
 */
export async function dismissArchiveVisualPairs(options: {
  itemIds?: string[];
  relPaths?: string[];
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
}): Promise<ArchiveDismissVisualPairResult> {
  const rootReal = getRealRoot(options.mediaLibraryRoot);
  const { items } = readLocalLibraryDoc(options.localLibraryJsonPath);

  const byId = new Map<string, ArchiveLibraryRecord>();
  for (const it of items) {
    if (it?.id) byId.set(it.id, it);
  }
  const diskFiles = scanMediaFilesRecursive(rootReal);
  const fsIdToRel = new Map<string, string>();
  for (const df of diskFiles) {
    fsIdToRel.set(buildDeterministicFsId(df.relPath), df.relPath);
  }

  const resolvedRelPaths: string[] = [];
  const seen = new Set<string>();
  const pushSafeRel = (candidate: string) => {
    const check = resolveStrictlyInsideMediaLibrary(rootReal, candidate);
    if (!check.safe) return;
    const key = check.relPath.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      resolvedRelPaths.push(check.relPath);
    }
  };

  const targetIds = Array.isArray(options.itemIds)
    ? options.itemIds.slice(0, 200).map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  for (const id of targetIds) {
    if (id.includes('..') || id.includes('/') || id.includes('\\') || id.includes('\0')) continue;
    const rec = byId.get(id);
    const recPath = getRecordPath(rec);
    if (recPath) {
      pushSafeRel(recPath);
      continue;
    }
    const unindexedRel = fsIdToRel.get(id);
    if (unindexedRel) {
      pushSafeRel(unindexedRel);
    }
  }

  const targetRels = Array.isArray(options.relPaths)
    ? options.relPaths.slice(0, 200).map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  for (const rel of targetRels) {
    pushSafeRel(rel);
  }

  if (resolvedRelPaths.length < 2) {
    throw new Error('İkiz çifti ayırmak için en az 2 geçerli arşiv öğesi belirtilmelidir.');
  }

  const res = await dismissVisualSimilarityPairs({
    mediaLibraryRoot: rootReal,
    relPaths: resolvedRelPaths,
  });

  return {
    ok: true,
    addedPairCount: res.addedPairCount,
    dismissedPairCount: res.dismissedPairCount,
    resolvedRelPaths,
  };
}

export interface DeepArchiveAuditDetail {
  id: string;
  action: 'verified' | 'fixed' | 'skipped' | 'error';
  oldTitleTr: string;
  newTitleTr: string;
  oldCategory: string;
  newCategory: string;
  oldRelPath: string;
  newRelPath: string;
  reason: string;
}

export interface DeepArchiveAuditResult {
  ok: true;
  processed: number;
  verifiedCount: number;
  fixedCount: number;
  skippedCount: number;
  remainingCount: number;
  totalScopeCount: number;
  auditedScopeCount: number;
  resetApplied: boolean;
  modelUsed: string;
  deferredLlmOffline?: boolean;
  warningMessage?: string;
  details: DeepArchiveAuditDetail[];
}

export interface RunDeepArchiveAuditOptions {
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
  category?: string;
  onlyUnaudited?: boolean;
  maxItems?: number;
  resetAuditMarks?: boolean;
  visionInvoker?: IntakeVisionInvoker;
  extractVideoFrame?: IntakeVideoFrameExtractor;
  parseJsonArray?: <T = Record<string, unknown>>(rawText: string) => T[];
  signal?: AbortSignal;
}

/**
 * v5.2.11 — Optional Resumable Deep Archive Audit (`Deep Archive Audit`).
 * Inspects actual image/video frames with Vision + 22-rule Universal Iconography Dictionary
 * + Closed 10 Official Category Lock. Stamps `deepAuditedAt` / `deepAuditVersion` atomically
 * so stopping today and resuming tomorrow continues right where it left off.
 */
export async function runDeepArchiveAudit(
  options: RunDeepArchiveAuditOptions
): Promise<DeepArchiveAuditResult> {
  const rootReal = getRealRoot(options.mediaLibraryRoot);
  const categoryFilter = String(options.category || '').trim();
  const onlyUnaudited = options.onlyUnaudited !== false;
  const resetAuditMarks = options.resetAuditMarks === true;
  const rawMax =
    typeof options.maxItems === 'number' && Number.isFinite(options.maxItems)
      ? Math.floor(options.maxItems)
      : 6;
  const maxItems = Math.max(0, Math.min(25, rawMax));

  const listScope = async () =>
    listArchiveItems({
      mediaLibraryRoot: rootReal,
      localLibraryJsonPath: options.localLibraryJsonPath,
      filters: categoryFilter ? { category: categoryFilter } : undefined,
    });

  let listed = await listScope();
  let resetApplied = false;

  if (resetAuditMarks && listed.items.length > 0) {
    const scopeIds = new Set(listed.items.map((it) => it.id));
    const scopeRels = new Set(listed.items.map((it) => it.relPath.toLowerCase()));
    const { rawDoc, items: libItems } = readLocalLibraryDoc(options.localLibraryJsonPath);
    let mutated = false;
    for (const rec of libItems) {
      if (!rec) continue;
      const recPath = getRecordPath(rec);
      const check = recPath ? resolveStrictlyInsideMediaLibrary(rootReal, recPath) : null;
      const inScope =
        scopeIds.has(rec.id) || (check?.safe === true && scopeRels.has(check.relPath.toLowerCase()));
      if (inScope && (rec.deepAuditedAt || rec.deepAuditVersion)) {
        delete rec.deepAuditedAt;
        delete rec.deepAuditVersion;
        mutated = true;
      }
    }
    if (mutated) {
      await writeLocalLibraryDoc(options.localLibraryJsonPath, rawDoc, libItems);
      listed = await listScope();
    }
    resetApplied = true;
  }

  const totalScopeCount = listed.items.length;
  const candidates = onlyUnaudited
    ? listed.items.filter((it) => !it.deepAuditedAt)
    : listed.items;

  if (candidates.length === 0 || maxItems === 0) {
    const auditedScopeCount = listed.items.filter((it) => Boolean(it.deepAuditedAt)).length;
    return {
      ok: true,
      processed: 0,
      verifiedCount: 0,
      fixedCount: 0,
      skippedCount: 0,
      remainingCount: Math.max(0, totalScopeCount - auditedScopeCount),
      totalScopeCount,
      auditedScopeCount,
      resetApplied,
      modelUsed: '',
      details: [],
    };
  }

  const batchItems = candidates.slice(0, maxItems);
  const visionTargets = [];
  for (const it of batchItems) {
    const check = resolveStrictlyInsideMediaLibrary(rootReal, it.relPath);
    if (!check.safe || !fs.existsSync(check.absPath)) continue;
    visionTargets.push({
      id: it.id,
      absPath: check.absPath,
      relPath: check.relPath,
      filename: it.filename,
      mediaKind: it.mediaKind,
      titleTr: it.titleTr,
      category: it.category,
      era: it.era,
      tagsTr: it.tagsTr,
      tagsEn: it.tagsEn,
      hasBadName: it.hasBadName,
    });
  }

  const visionRes = await auditArchiveItemsWithVision({
    items: visionTargets,
    visionInvoker: options.visionInvoker,
    extractVideoFrame: options.extractVideoFrame,
    parseJsonArray: options.parseJsonArray,
    signal: options.signal,
  });

  const decisionById = new Map(visionRes.decisions.map((d) => [d.id, d]));
  const unreadableSet = new Set(visionRes.unreadableIds);

  const stampDeepAuditMark = async (
    item: ArchiveManagedItem,
    updatedRelPath?: string,
    descriptionTr?: string
  ) => {
    const { rawDoc, items: libItems } = readLocalLibraryDoc(options.localLibraryJsonPath);
    const nowIso = new Date().toISOString();
    const targetRel = (updatedRelPath || item.relPath).toLowerCase();
    const cleanDesc =
      typeof descriptionTr === 'string' && descriptionTr.trim()
        ? repairTurkishMojibake(descriptionTr.trim()).slice(0, 360)
        : '';
    let idx = libItems.findIndex((rec) => {
      if (!rec) return false;
      if (rec.id === item.id) return true;
      const p = getRecordPath(rec);
      if (!p) return false;
      const check = resolveStrictlyInsideMediaLibrary(rootReal, p);
      return check.safe && check.relPath.toLowerCase() === targetRel;
    });

    if (idx < 0) {
      const check = resolveStrictlyInsideMediaLibrary(rootReal, updatedRelPath || item.relPath);
      if (!check.safe) return;
      const newRec: ArchiveLibraryRecord = {
        id: item.id,
        filePath: check.absPath,
        filename: path.basename(check.absPath),
        cleanName: item.titleTr,
        mediaKind: item.mediaKind,
        category: item.category,
        era: item.era,
        titleTr: item.titleTr,
        ...(cleanDesc ? { descriptionTr: cleanDesc } : {}),
        tagsTr: item.tagsTr,
        tagsEn: item.tagsEn,
        sizeBytes: item.sizeBytes,
        width: item.width,
        height: item.height,
        ...(item.durationSec ? { durationSec: item.durationSec } : {}),
        sha256: item.sha256,
        addedAt: nowIso,
        deepAuditedAt: nowIso,
        deepAuditVersion: DEEP_AUDIT_VERSION,
      };
      libItems.push(newRec);
    } else {
      libItems[idx] = {
        ...libItems[idx],
        ...(cleanDesc ? { descriptionTr: cleanDesc } : {}),
        sizeBytes: item.sizeBytes || libItems[idx].sizeBytes,
        deepAuditedAt: nowIso,
        deepAuditVersion: DEEP_AUDIT_VERSION,
      };
    }
    await writeLocalLibraryDoc(options.localLibraryJsonPath, rawDoc, libItems);
  };

  let verifiedCount = 0;
  let fixedCount = 0;
  let skippedCount = 0;
  const details: DeepArchiveAuditDetail[] = [];

  for (const item of batchItems) {
    if (options.signal?.aborted) break;

    if (unreadableSet.has(item.id)) {
      skippedCount += 1;
      await stampDeepAuditMark(item);
      details.push({
        id: item.id,
        action: 'skipped',
        oldTitleTr: item.titleTr,
        newTitleTr: item.titleTr,
        oldCategory: item.category,
        newCategory: item.category,
        oldRelPath: item.relPath,
        newRelPath: item.relPath,
        reason: 'Görsel/video karesi okunamadığı için denetimden atlandı.',
      });
      continue;
    }

    const dec = decisionById.get(item.id);
    if (!dec) {
      // Deferred or omitted -> do not stamp so next run retries it
      continue;
    }

    if (dec.isConsistent) {
      await stampDeepAuditMark(item, undefined, dec.descriptionTr);
      verifiedCount += 1;
      details.push({
        id: item.id,
        action: 'verified',
        oldTitleTr: item.titleTr,
        newTitleTr: item.titleTr,
        oldCategory: item.category,
        newCategory: item.category,
        oldRelPath: item.relPath,
        newRelPath: item.relPath,
        reason: dec.reason,
      });
      continue;
    }

    try {
      const renamed = await renameArchiveItem({
        id: item.id,
        input: {
          titleTr: dec.titleTr,
          category: dec.category,
          era: dec.era,
          tagsTr: dec.tagsTr,
          ...(dec.descriptionTr ? { descriptionTr: dec.descriptionTr } : {}),
          renameDiskFile: true,
        },
        mediaLibraryRoot: rootReal,
        localLibraryJsonPath: options.localLibraryJsonPath,
        skipFullListRefresh: true,
      });
      await stampDeepAuditMark(renamed.item, renamed.newRelPath, dec.descriptionTr);
      fixedCount += 1;
      details.push({
        id: item.id,
        action: 'fixed',
        oldTitleTr: item.titleTr,
        newTitleTr: renamed.item.titleTr,
        oldCategory: item.category,
        newCategory: renamed.item.category,
        oldRelPath: item.relPath,
        newRelPath: renamed.newRelPath,
        reason: dec.reason,
      });
    } catch (err) {
      skippedCount += 1;
      details.push({
        id: item.id,
        action: 'error',
        oldTitleTr: item.titleTr,
        newTitleTr: dec.titleTr,
        oldCategory: item.category,
        newCategory: dec.category,
        oldRelPath: item.relPath,
        newRelPath: item.relPath,
        reason: err instanceof Error ? err.message : 'Düzeltme uygulanamadı.',
      });
    }
  }

  const afterScope = await listScope();
  const auditedScopeCount = afterScope.items.filter((it) => Boolean(it.deepAuditedAt)).length;
  const remainingCount = Math.max(0, afterScope.items.length - auditedScopeCount);

  return {
    ok: true,
    processed: verifiedCount + fixedCount + skippedCount,
    verifiedCount,
    fixedCount,
    skippedCount,
    remainingCount,
    totalScopeCount: afterScope.items.length,
    auditedScopeCount,
    resetApplied,
    modelUsed: visionRes.modelUsed,
    ...(visionRes.deferredLlmOffline ? { deferredLlmOffline: true } : {}),
    ...(visionRes.warningMessage ? { warningMessage: visionRes.warningMessage } : {}),
    details,
  };
}

export interface ArchiveReplaceFileResult {
  ok: true;
  item: ArchiveManagedItem;
  oldFilename: string;
  newFilename: string;
  oldRelPath: string;
  newRelPath: string;
  width: number;
  height: number;
  sizeBytes: number;
  is16By9: boolean;
}

const MAX_ARCHIVE_REPLACE_FILE_BYTES = 40 * 1024 * 1024;

function detectImageFormatFromBuffer(
  buf: Buffer
): { ext: '.png' | '.jpg' | '.webp'; compatibleExts: string[] } | null {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: '.png', compatibleExts: ['.png'] };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', compatibleExts: ['.jpg', '.jpeg'] };
  }
  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { ext: '.webp', compatibleExts: ['.webp'] };
  }
  return null;
}

/**
 * v5.2.15-hotfix: Safely replaces an existing archive image file inside `media-library/`
 * (strict root-jail, magic-byte & dimension verified, atomic write, preserves titleTr/category/era/tagsTr/descriptionTr).
 * NEVER writes outside `mediaLibraryRoot` and NEVER touches `projects/`.
 */
export async function replaceArchiveItemFile(options: {
  id: string;
  fileBuffer: Buffer;
  originalFilename?: string;
  mediaLibraryRoot: string;
  localLibraryJsonPath: string;
}): Promise<ArchiveReplaceFileResult> {
  const cleanId = String(options.id || '').trim();
  if (
    !cleanId ||
    cleanId.includes('..') ||
    cleanId.includes('/') ||
    cleanId.includes('\\') ||
    cleanId.includes('\0')
  ) {
    throw new Error('Geçersiz arşiv öğesi ID.');
  }

  const fileBuffer = options.fileBuffer;
  if (!Buffer.isBuffer(fileBuffer) || fileBuffer.length < 24) {
    throw new Error('Yüklenen görsel dosyası boş veya geçersiz.');
  }
  if (fileBuffer.length > MAX_ARCHIVE_REPLACE_FILE_BYTES) {
    throw new Error('Yüklenen görsel dosyası çok büyük (en fazla 40 MB).');
  }

  const detectedFormat = detectImageFormatFromBuffer(fileBuffer);
  if (!detectedFormat) {
    throw new Error('Desteklenmeyen dosya biçimi. Yalnızca geçerli PNG, JPG veya WebP görselleri kabul edilir.');
  }

  const rootReal = getRealRoot(options.mediaLibraryRoot);
  const listed = await listArchiveItems({
    mediaLibraryRoot: rootReal,
    localLibraryJsonPath: options.localLibraryJsonPath,
  });
  const existing = listed.items.find((it) => it.id === cleanId);
  if (!existing) {
    throw new Error(`Arşiv öğesi bulunamadı (${cleanId}).`);
  }
  if (existing.mediaKind !== 'image') {
    throw new Error('Tek tık 16:9 görsel değiştirme yalnızca resim öğeleri için desteklenir.');
  }

  const srcCheck = resolveStrictlyInsideMediaLibrary(rootReal, existing.relPath);
  if (!srcCheck.safe) {
    throw new Error(`Güvenlik kalkanı: ${srcCheck.reason}`);
  }

  const targetDirAbs = path.dirname(srcCheck.absPath);
  const oldExt = path.extname(srcCheck.absPath).toLowerCase();
  const oldStem = path.basename(srcCheck.absPath, path.extname(srcCheck.absPath));
  const keepSameExt = detectedFormat.compatibleExts.includes(oldExt);

  let finalAbsPath = srcCheck.absPath;
  if (!keepSameExt) {
    let candidateAbs = path.join(targetDirAbs, `${oldStem}${detectedFormat.ext}`);
    let suffix = 2;
    while (
      fs.existsSync(candidateAbs) &&
      path.resolve(candidateAbs).toLowerCase() !== path.resolve(srcCheck.absPath).toLowerCase()
    ) {
      candidateAbs = path.join(targetDirAbs, `${oldStem}_${suffix}${detectedFormat.ext}`);
      suffix += 1;
    }
    finalAbsPath = candidateAbs;
  }

  const destCheck = resolveStrictlyInsideMediaLibrary(rootReal, finalAbsPath);
  if (!destCheck.safe) {
    throw new Error(`Güvenlik kalkanı (hedef yol): ${destCheck.reason}`);
  }

  const tempName = `.replace_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${detectedFormat.ext}`;
  const tempAbs = path.join(targetDirAbs, tempName);
  const tempCheck = resolveStrictlyInsideMediaLibrary(rootReal, tempAbs);
  if (!tempCheck.safe) {
    throw new Error(`Güvenlik kalkanı (geçici yol): ${tempCheck.reason}`);
  }

  let dims: { width: number; height: number } | null = null;
  try {
    await fsp.writeFile(tempCheck.absPath, fileBuffer);
    dims = probeImageDimensionsSync(tempCheck.absPath);
    if (!dims || dims.width <= 0 || dims.height <= 0) {
      throw new Error('Yüklenen görselin genişlik/yükseklik bilgisi okunamadı (bozuk görsel).');
    }
    await fsp.rename(tempCheck.absPath, destCheck.absPath);
  } catch (err) {
    await fsp.unlink(tempCheck.absPath).catch(() => undefined);
    throw err;
  }

  const pathChanged =
    path.resolve(destCheck.absPath).toLowerCase() !== path.resolve(srcCheck.absPath).toLowerCase();
  if (pathChanged && fs.existsSync(srcCheck.absPath)) {
    await fsp.unlink(srcCheck.absPath).catch(() => undefined);
  }

  const finalStat = await fsp.stat(destCheck.absPath);
  const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
  const width = dims.width;
  const height = dims.height;
  const orientation = width > height ? 'landscape' : height > width ? 'portrait' : 'square';
  const newFilename = path.basename(destCheck.absPath);

  const { rawDoc, items } = readLocalLibraryDoc(options.localLibraryJsonPath);
  const existingRelLower = srcCheck.relPath.toLowerCase();
  let recIdx = items.findIndex((r) => String(r.id || '') === cleanId);
  if (recIdx < 0) {
    recIdx = items.findIndex((r) => {
      const p = getRecordPath(r);
      if (!p) return false;
      const c = resolveStrictlyInsideMediaLibrary(rootReal, p);
      return c.safe && c.relPath.toLowerCase() === existingRelLower;
    });
  }

  if (recIdx >= 0) {
    const rec = items[recIdx];
    items[recIdx] = {
      ...rec,
      id: cleanId,
      filePath: destCheck.relPath,
      filename: newFilename,
      mediaKind: 'image',
      sizeBytes: finalStat.size,
      width,
      height,
      orientation,
      sha256,
    };
  } else {
    items.push({
      id: cleanId,
      filePath: destCheck.relPath,
      filename: newFilename,
      mediaKind: 'image',
      sizeBytes: finalStat.size,
      width,
      height,
      orientation,
      sha256,
      category: existing.category,
      era: existing.era,
      titleTr: existing.titleTr,
      ...(existing.descriptionTr ? { descriptionTr: existing.descriptionTr } : {}),
      tagsTr: existing.tagsTr,
      tagsEn: existing.tagsEn,
      qualityNote: existing.qualityNote,
    });
  }

  await writeLocalLibraryDoc(options.localLibraryJsonPath, rawDoc, items);

  // Clear in-flight archive base scan cache for this root so subsequent calls read fresh dimensions immediately
  const dedupeKey = `${rootReal}|${path.resolve(options.localLibraryJsonPath)}`;
  inFlightArchiveBasePromises.delete(dedupeKey);

  const qualityFlags = computeQualityFlags({
    mediaKind: 'image',
    width,
    height,
    isDuplicate: false,
    isBadName: existing.hasBadName,
    category: existing.category,
    tagsTr: existing.tagsTr,
    tagsEn: existing.tagsEn,
  });

  const updatedItem: ArchiveManagedItem = {
    ...existing,
    id: cleanId,
    relPath: destCheck.relPath,
    filename: newFilename,
    sizeBytes: finalStat.size,
    mtimeMs: finalStat.mtimeMs,
    width,
    height,
    aspectRatio: Number((width / height).toFixed(3)),
    qualityFlags,
    hasProblem: qualityFlags.some(
      (f) => f === 'corrupt' || f === 'low_res' || f === 'non_16_9' || f === 'duplicate'
    ),
    sha256,
    indexed: true,
    previewUrl: buildArchivePreviewUrl(cleanId, sha256, finalStat.size, finalStat.mtimeMs),
  };

  return {
    ok: true,
    item: updatedItem,
    oldFilename: existing.filename,
    newFilename,
    oldRelPath: srcCheck.relPath,
    newRelPath: destCheck.relPath,
    width,
    height,
    sizeBytes: finalStat.size,
    is16By9: !qualityFlags.includes('non_16_9'),
  };
}


