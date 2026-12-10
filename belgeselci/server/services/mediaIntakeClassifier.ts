import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  atomicWriteJsonFile,
  PendingIntakeMetaEntry,
  PendingIntakeMetaFile,
} from '../aiImageBackup.ts';

export const INTAKE_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const INTAKE_VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm']);
export const INTAKE_MEDIA_EXTS = new Set([...INTAKE_IMAGE_EXTS, ...INTAKE_VIDEO_EXTS]);

const EXCLUDED_INTAKE_DIR_NAMES = new Set([
  '_manuel_inceleme',
  '_elenenler',
  '_quarantine_duplicates',
  '__pycache__',
  'node_modules',
  '$recycle.bin',
  'system volume information',
  '@eadir',
  '.spotlight-v100',
  '.trashes',
  '.fseventsd',
]);

const IGNORED_SYSTEM_FILENAMES = new Set([
  'desktop.ini',
  'thumbs.db',
  'ehthumbs.db',
  'ehthumbs_vista.db',
  '.ds_store',
  'icon\r',
  'ntuser.dat',
  'pagefile.sys',
]);

const IGNORED_TEMP_EXTENSIONS = new Set([
  '.tmp',
  '.temp',
  '.part',
  '.partial',
  '.crdownload',
  '.download',
  '.bak',
  '.swp',
  '.swo',
  '.lck',
  '.lock',
]);

/**
 * Returns true if an entry name is a hidden/system/ghost/temp file that must NEVER
 * be counted as pending media inside `yeni_kategoriler/` or `_yz_arsiv/`.
 */
export function isIgnoredIntakeEntryName(name: string): boolean {
  const raw = String(name || '');
  if (raw.toLowerCase() === 'icon\r') return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('.') || trimmed.startsWith('~$')) return true;
  const lower = trimmed.toLowerCase();
  if (IGNORED_SYSTEM_FILENAMES.has(lower)) return true;
  const ext = path.extname(lower);
  if (ext && IGNORED_TEMP_EXTENSIONS.has(ext)) return true;
  return false;
}

const EXCLUDED_CATEGORY_DIR_NAMES = new Set([
  'yeni_kategoriler',
  '_yz_arsiv',
  '_manuel_inceleme',
  '_elenenler',
  '_quarantine_duplicates',
  '__pycache__',
  'node_modules',
  '.git',
]);

const PENDING_META_FILENAME = '_pending_meta.json';
const MAX_BATCH_SIZE = 8;
const MAX_VISION_BATCH_SIZE = 4;
const MAX_VISION_IMAGE_BYTES = 15 * 1024 * 1024;
const DEFAULT_MIN_CONFIDENCE = 0.65;
const MAX_SLUG_LENGTH = 48;

const TR_CHAR_MAP: Record<string, string> = {
  ç: 'c',
  ğ: 'g',
  ı: 'i',
  İ: 'i',
  ö: 'o',
  ş: 's',
  ü: 'u',
  Ç: 'c',
  Ğ: 'g',
  I: 'i',
  Ö: 'o',
  Ş: 's',
  Ü: 'u',
};

export interface PendingIntakeFile {
  id: string;
  filePath: string;
  filename: string;
  ext: string;
  mediaKind: 'image' | 'video';
  sizeBytes: number;
  sha256: string;
  source: 'ai_archive' | 'manual';
  relativeIntakePath: string;
  meta?: PendingIntakeMetaEntry;
  metaFilePath?: string;
}

export interface PendingIntakeSample {
  filename: string;
  relativePath: string;
  source: 'ai_archive' | 'manual';
  mediaKind: 'image' | 'video';
  hasMeta: boolean;
  projectSlug?: string;
}

export interface PendingIntakeScanResult {
  mediaLibraryRoot: string;
  pendingCount: number;
  aiArchiveCount: number;
  manualCount: number;
  pendingSignature: string;
  existingCategories: string[];
  files: PendingIntakeFile[];
  samples: PendingIntakeSample[];
}

export interface IntakeLlmCallParams {
  prompt: string;
  systemInstruction: string;
  label: string;
  expectJsonArray: true;
  signal?: AbortSignal;
}

export type IntakeLlmInvoker = (
  params: IntakeLlmCallParams
) => Promise<{ text: string; modelUsed: string }>;

export interface IntakeVisionImageInput {
  index: number;
  filename: string;
  mimeType: string;
  dataBase64: string;
}

export interface IntakeVisionCallParams {
  prompt: string;
  systemInstruction: string;
  images: IntakeVisionImageInput[];
  label: string;
  expectJsonArray: true;
  signal?: AbortSignal;
}

export type IntakeVisionInvoker = (
  params: IntakeVisionCallParams
) => Promise<{ text: string; modelUsed: string }>;

export interface RawIntakeLlmDecision {
  index?: number;
  id?: string;
  filename?: string;
  category?: string;
  slugName?: string;
  slug_name?: string;
  cleanName?: string;
  clean_name?: string;
  titleTr?: string;
  title_tr?: string;
  era?: string;
  descriptionTr?: string;
  description_tr?: string;
  tags?: string[];
  tagsTr?: string[];
  tagsEn?: string[];
  confidence?: number;
  needsManualReview?: boolean;
  needs_manual_review?: boolean;
  reason?: string;
}

export type IntakeItemAction =
  | 'moved'
  | 'deduplicated'
  | 'manual_review'
  | 'deferred_llm_offline'
  | 'error';

export interface IntakeItemResultDetail {
  originalPath: string;
  filename: string;
  sha256: string;
  source: 'ai_archive' | 'manual';
  action: IntakeItemAction;
  category?: string;
  targetPath?: string;
  targetFilename?: string;
  tags?: string[];
  confidence?: number;
  reason?: string;
}

export type IntakeClassifyStatus =
  | 'completed'
  | 'nothing_pending'
  | 'partial_manual_review'
  | 'deferred_llm_offline';

export interface ClassifyAndOrganizeIntakeResult {
  ok: true;
  status: IntakeClassifyStatus;
  moved: number;
  deduplicated: number;
  manualReviewNeeded: number;
  skippedManualReview: number;
  failedCount?: number;
  pendingCount: number;
  deferredLlmOffline: boolean;
  modelUsed: string;
  warningMessage?: string;
  details: IntakeItemResultDetail[];
}

export interface ClassifyAndOrganizeIntakeParams {
  mediaLibraryRoot: string;
  extraIntakeDirs?: string[];
  localLibraryJsonPath?: string;
  llmInvoker?: IntakeLlmInvoker;
  visionInvoker?: IntakeVisionInvoker;
  parseJsonArray?: <T = Record<string, unknown>>(rawText: string) => T[];
  batchSize?: number;
  minConfidence?: number;
  signal?: AbortSignal;
}

function normalizeRelPath(relPath: string): string {
  return String(relPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .replace(/\/+/g, '/');
}

function resolveSafePathWithin(rootDir: string, ...segments: string[]): string | null {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...segments);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === '') return resolvedTarget;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolvedTarget;
}

export function sanitizeAsciiSlug(raw: string, maxLen = MAX_SLUG_LENGTH): string {
  const cleaned = String(raw || '')
    .split('')
    .map((ch) => TR_CHAR_MAP[ch] ?? ch)
    .join('')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen)
    .replace(/_+$/g, '');
  return cleaned;
}

export function sanitizeCategoryFolderName(raw: string): string {
  const clean = sanitizeAsciiSlug(raw, 40);
  if (!clean || EXCLUDED_CATEGORY_DIR_NAMES.has(clean)) {
    return 'diger';
  }
  return clean;
}

export function isMeaninglessFilename(filename: string): boolean {
  const stem = path.basename(filename, path.extname(filename)).trim();
  if (!stem || stem.length <= 2) return true;
  const lower = stem.toLowerCase();

  // Camera / phone / download / screenshot / hex-hash / generic numbered stems
  if (
    /^(img|dsc|dcim|pxl|vid|mov|mvi|clip|video|photo|pic|image|picture|foto|resim|gorsel|download|indirilen|untitled|adsiz|new|file|media|asset|scene|sahne|frame|shot|capture|screenshot|ekran_goruntusu|whatsapp_image|wa|snap)[_\-\s()]*\d*$/i.test(
      lower
    )
  ) {
    return true;
  }
  if (/^(img|dsc|pxl|vid|mov|mvi)[_\-\s]?\d{3,}/i.test(lower)) return true;
  if (/^(download|indirilen|image|photo|video|untitled)\s*\(\d+\)$/i.test(lower)) return true;
  if (/^[0-9_\-\s]+$/.test(lower)) return true;
  if (/^[a-f0-9]{6,64}$/i.test(lower)) return true; // pure hex hash
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(lower)) return true; // UUID
  return false;
}

function humanizeSlugTr(slug: string): string {
  const words = slug
    .split('_')
    .map((w) => w.trim())
    .filter(Boolean);
  if (words.length === 0) return 'Belgesel Medyası';
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function retryWinFileOp<T>(fn: () => Promise<T>, maxRetries = 5, delayMs = 120): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
        throw err;
      }
      await new Promise((r) => setTimeout(r, delayMs * (attempt + 1)));
    }
  }
  throw lastErr;
}

/**
 * Windows WinError 5 (EPERM/EBUSY/EACCES) & cross-device (EXDEV) safe move.
 */
export async function safeMoveFile(srcPath: string, destPath: string): Promise<void> {
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  try {
    await retryWinFileOp(() => fsp.rename(srcPath, destPath));
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
      throw err;
    }
  }
  const tmpDest = `${destPath}.${process.pid}.${Date.now()}.part`;
  try {
    await retryWinFileOp(() => fsp.copyFile(srcPath, tmpDest));
    await retryWinFileOp(() => fsp.rename(tmpDest, destPath));
    await retryWinFileOp(() => fsp.unlink(srcPath));
  } catch (err) {
    await fsp.unlink(tmpDest).catch(() => undefined);
    throw err;
  }
}

interface LoadedMetaStore {
  metaFilePath: string;
  entries: PendingIntakeMetaEntry[];
}

function readPendingMetaFileEntries(metaFilePath: string): PendingIntakeMetaEntry[] {
  if (!fs.existsSync(metaFilePath)) return [];
  try {
    const raw = fs.readFileSync(metaFilePath, 'utf-8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return [];
    const parsed = JSON.parse(raw) as unknown;

    let rawList: Array<[string | null, unknown]> = [];
    if (Array.isArray(parsed)) {
      rawList = parsed.map((v) => [null, v]);
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.items)) {
        rawList = obj.items.map((v) => [null, v]);
      } else {
        rawList = Object.entries(obj);
      }
    }

    const result: PendingIntakeMetaEntry[] = [];
    for (const [mapKey, val] of rawList) {
      if (!val || typeof val !== 'object') continue;
      const item = val as Record<string, unknown>;
      const sha256 = String(item.sha256 || '').trim().toLowerCase();
      const originalName = String(
        item.originalName || (mapKey && !/^[a-f0-9]{64}$/i.test(mapKey) ? mapKey : '')
      ).trim();
      const inferredSha =
        sha256 || (mapKey && /^[a-f0-9]{64}$/i.test(mapKey) ? mapKey.toLowerCase() : '');
      if (!inferredSha && !originalName) continue;
      result.push({
        sha256: inferredSha,
        originalName,
        ...(typeof item.archivedFilename === 'string' && item.archivedFilename.trim()
          ? { archivedFilename: item.archivedFilename.trim() }
          : {}),
        ...(typeof item.archivedRelPath === 'string' && item.archivedRelPath.trim()
          ? { archivedRelPath: item.archivedRelPath.trim() }
          : {}),
        projectSlug: String(item.projectSlug || '').trim(),
        imagePrompt: String(item.imagePrompt || '').trim(),
        narration: String(item.narration || '').trim().slice(0, 280),
        chapterTitle: String(item.chapterTitle || '').trim(),
        visualStyle: String(item.visualStyle || '').trim(),
        archivedAt: String(item.archivedAt || '').trim() || new Date().toISOString(),
      });
    }
    return result;
  } catch {
    return [];
  }
}

async function removeMetaEntryFromFile(
  metaFilePath: string,
  match: { sha256: string; filename: string }
): Promise<void> {
  if (!metaFilePath || !fs.existsSync(metaFilePath)) return;
  const entries = readPendingMetaFileEntries(metaFilePath);
  const shaLower = match.sha256.toLowerCase();
  const nameLower = match.filename.toLowerCase();
  const remaining = entries.filter((entry) => {
    if (shaLower && entry.sha256 && entry.sha256.toLowerCase() === shaLower) return false;
    if (entry.archivedFilename && entry.archivedFilename.toLowerCase() === nameLower) return false;
    if (entry.originalName && entry.originalName.toLowerCase() === nameLower) return false;
    return true;
  });
  if (remaining.length === entries.length) return;
  const payload: PendingIntakeMetaFile = {
    schemaVersion: '1.0',
    updatedAt: new Date().toISOString(),
    items: remaining,
  };
  await atomicWriteJsonFile(metaFilePath, payload);
}

function listExistingCategoryDirs(mediaLibraryRoot: string): string[] {
  if (!fs.existsSync(mediaLibraryRoot)) return [];
  try {
    const entries = fs.readdirSync(mediaLibraryRoot, { withFileTypes: true });
    const categories: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const name = entry.name.trim();
      if (!name || name.startsWith('.') || name.startsWith('_')) continue;
      if (EXCLUDED_CATEGORY_DIR_NAMES.has(name.toLowerCase())) continue;
      categories.push(name);
    }
    return categories.sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function resolveIntakeRoots(
  mediaLibraryRoot: string,
  extraIntakeDirs?: string[]
): Array<{ dirPath: string; defaultSource: 'ai_archive' | 'manual' }> {
  const resolvedRoot = path.resolve(mediaLibraryRoot);
  const seen = new Set<string>();
  const roots: Array<{ dirPath: string; defaultSource: 'ai_archive' | 'manual' }> = [];

  const addRoot = (candidate: string, defaultSource: 'ai_archive' | 'manual') => {
    const abs = path.resolve(candidate);
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key)) return;
    if (!fs.existsSync(abs)) return;
    try {
      const st = fs.lstatSync(abs);
      if (!st.isDirectory() || st.isSymbolicLink()) return;
    } catch {
      return;
    }
    seen.add(key);
    roots.push({ dirPath: abs, defaultSource });
  };

  addRoot(path.join(resolvedRoot, 'yeni_kategoriler'), 'manual');
  addRoot(path.join(resolvedRoot, '_yz_arsiv'), 'ai_archive');

  if (Array.isArray(extraIntakeDirs)) {
    for (const extra of extraIntakeDirs) {
      if (typeof extra !== 'string' || !extra.trim()) continue;
      const absExtra = path.resolve(extra.trim());
      // Avoid scanning mediaLibraryRoot itself as an intake dir
      const normExtra = process.platform === 'win32' ? absExtra.toLowerCase() : absExtra;
      const normLib = process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot;
      if (normExtra === normLib) continue;
      addRoot(absExtra, 'manual');
    }
  }

  return roots;
}

/**
 * Scans `yeni_kategoriler/` (including `_yz_arsiv/`) and `<mediaLibraryRoot>/_yz_arsiv/`
 * for pending media files without calling any LLM.
 */
export async function scanPendingIntake(
  mediaLibraryRoot: string,
  options?: { extraIntakeDirs?: string[] }
): Promise<PendingIntakeScanResult> {
  const resolvedRoot = path.resolve(mediaLibraryRoot);
  const existingCategories = listExistingCategoryDirs(resolvedRoot);
  const intakeRoots = resolveIntakeRoots(resolvedRoot, options?.extraIntakeDirs);

  const metaStores: LoadedMetaStore[] = [];
  const metaBySha = new Map<string, { entry: PendingIntakeMetaEntry; metaFilePath: string }>();
  const metaByName = new Map<string, { entry: PendingIntakeMetaEntry; metaFilePath: string }>();

  const registerMetaFile = (metaFilePath: string) => {
    const entries = readPendingMetaFileEntries(metaFilePath);
    if (entries.length === 0) return;
    metaStores.push({ metaFilePath, entries });
    for (const entry of entries) {
      if (entry.sha256) {
        metaBySha.set(entry.sha256.toLowerCase(), { entry, metaFilePath });
      }
      if (entry.archivedRelPath) {
        metaByName.set(normalizeRelPath(entry.archivedRelPath).toLowerCase(), {
          entry,
          metaFilePath,
        });
      }
      if (entry.archivedFilename) {
        metaByName.set(entry.archivedFilename.toLowerCase(), { entry, metaFilePath });
      }
      if (entry.originalName) {
        metaByName.set(entry.originalName.toLowerCase(), { entry, metaFilePath });
      }
    }
  };

  const discoveredFiles: Array<{
    absPath: string;
    sizeBytes: number;
    source: 'ai_archive' | 'manual';
    relFromIntake: string;
    intakeRootDir: string;
  }> = [];
  const seenFileKeys = new Set<string>();

  const walkIntakeDir = async (
    currentDir: string,
    intakeRootDir: string,
    inheritedSource: 'ai_archive' | 'manual'
  ) => {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    // Load _pending_meta.json in this folder first if present
    const localMetaPath = path.join(currentDir, PENDING_META_FILENAME);
    if (fs.existsSync(localMetaPath)) {
      registerMetaFile(localMetaPath);
    }

    for (const entry of entries) {
      const name = entry.name;
      if (isIgnoredIntakeEntryName(name)) continue;
      const lowerName = name.toLowerCase();
      if (lowerName === PENDING_META_FILENAME) continue;

      const absPath = path.join(currentDir, name);
      let st: fs.Stats;
      try {
        st = await fsp.lstat(absPath);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;

      if (st.isDirectory()) {
        if (EXCLUDED_INTAKE_DIR_NAMES.has(lowerName)) continue;
        const nextSource = lowerName === '_yz_arsiv' ? 'ai_archive' : inheritedSource;
        await walkIntakeDir(absPath, intakeRootDir, nextSource);
      } else if (st.isFile()) {
        if (st.size <= 0) continue;
        const ext = path.extname(name).toLowerCase();
        if (!INTAKE_MEDIA_EXTS.has(ext)) continue;

        const fileKey = process.platform === 'win32' ? absPath.toLowerCase() : absPath;
        if (seenFileKeys.has(fileKey)) continue;
        seenFileKeys.add(fileKey);

        const relFromIntake = normalizeRelPath(path.relative(intakeRootDir, absPath));
        discoveredFiles.push({
          absPath,
          sizeBytes: st.size,
          source: inheritedSource,
          relFromIntake,
          intakeRootDir,
        });
      }
    }
  };

  for (const root of intakeRoots) {
    await walkIntakeDir(root.dirPath, root.dirPath, root.defaultSource);
  }

  discoveredFiles.sort((a, b) => a.absPath.localeCompare(b.absPath));

  const files: PendingIntakeFile[] = [];
  for (let i = 0; i < discoveredFiles.length; i++) {
    const item = discoveredFiles[i];
    let sha256: string;
    try {
      sha256 = (await computeFileSha256(item.absPath)).toLowerCase();
    } catch {
      continue;
    }

    const filename = path.basename(item.absPath);
    const ext = path.extname(filename).toLowerCase();
    const mediaKind: 'image' | 'video' = INTAKE_VIDEO_EXTS.has(ext) ? 'video' : 'image';

    const matchedMeta =
      metaBySha.get(sha256) ||
      metaByName.get(item.relFromIntake.toLowerCase()) ||
      metaByName.get(filename.toLowerCase());

    const relFromLibrary = normalizeRelPath(path.relative(resolvedRoot, item.absPath));
    const displayRel = relFromLibrary.startsWith('..') ? item.relFromIntake : relFromLibrary;

    files.push({
      id: `intake_${i}`,
      filePath: item.absPath,
      filename,
      ext,
      mediaKind,
      sizeBytes: item.sizeBytes,
      sha256,
      source: item.source,
      relativeIntakePath: displayRel,
      ...(matchedMeta ? { meta: matchedMeta.entry, metaFilePath: matchedMeta.metaFilePath } : {}),
    });
  }

  const aiArchiveCount = files.filter((f) => f.source === 'ai_archive').length;
  const manualCount = files.length - aiArchiveCount;

  const samples: PendingIntakeSample[] = files.slice(0, 12).map((f) => ({
    filename: f.filename,
    relativePath: f.relativeIntakePath,
    source: f.source,
    mediaKind: f.mediaKind,
    hasMeta: Boolean(f.meta),
    ...(f.meta?.projectSlug ? { projectSlug: f.meta.projectSlug } : {}),
  }));

  const pendingSignature =
    files.length === 0
      ? ''
      : `${files.length}:${crypto
          .createHash('sha256')
          .update(
            files
              .map((f) => `${f.source}|${f.relativeIntakePath}|${f.sizeBytes}`)
              .sort()
              .join('\n')
          )
          .digest('hex')
          .slice(0, 16)}`;

  return {
    mediaLibraryRoot: resolvedRoot,
    pendingCount: files.length,
    aiArchiveCount,
    manualCount,
    pendingSignature,
    existingCategories,
    files,
    samples,
  };
}

/**
 * Lightweight header-only image dimension probe (PNG / JPEG / WebP) with zero dependencies.
 */
function probeImageDimensionsSync(filePath: string): { width: number; height: number } {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(65536);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      if (bytesRead < 24) return { width: 0, height: 0 };

      // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width@16, height@20 (big-endian)
      if (
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47
      ) {
        return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
      }

      // WebP: RIFF....WEBP
      if (
        buf.toString('ascii', 0, 4) === 'RIFF' &&
        buf.toString('ascii', 8, 12) === 'WEBP'
      ) {
        const chunk = buf.toString('ascii', 12, 16);
        if (chunk === 'VP8X' && bytesRead >= 30) {
          const w = 1 + buf.readUIntLE(24, 3);
          const h = 1 + buf.readUIntLE(27, 3);
          return { width: w, height: h };
        }
        if (chunk === 'VP8 ' && bytesRead >= 30) {
          const w = buf.readUInt16LE(26) & 0x3fff;
          const h = buf.readUInt16LE(28) & 0x3fff;
          return { width: w, height: h };
        }
        if (chunk === 'VP8L' && bytesRead >= 25) {
          const bits = buf.readUInt32LE(21);
          const w = (bits & 0x3fff) + 1;
          const h = ((bits >> 14) & 0x3fff) + 1;
          return { width: w, height: h };
        }
      }

      // JPEG: FF D8
      if (buf[0] === 0xff && buf[1] === 0xd8) {
        let offset = 2;
        while (offset + 8 < bytesRead) {
          if (buf[offset] !== 0xff) break;
          const marker = buf[offset + 1];
          if (marker === 0xd9 || marker === 0xda) break;
          const segLen = buf.readUInt16BE(offset + 2);
          if (segLen < 2) break;
          if (
            (marker >= 0xc0 && marker <= 0xc3) ||
            (marker >= 0xc5 && marker <= 0xc7) ||
            (marker >= 0xc9 && marker <= 0xcb) ||
            (marker >= 0xcd && marker <= 0xcf)
          ) {
            if (offset + 9 <= bytesRead) {
              const height = buf.readUInt16BE(offset + 5);
              const width = buf.readUInt16BE(offset + 7);
              return { width, height };
            }
            break;
          }
          offset += 2 + segLen;
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // ignore non-standard/mock byte payloads
  }
  return { width: 0, height: 0 };
}

/**
 * Collects SHA-256 hashes of all files already living inside the target `mediaLibraryRoot`
 * (using `local_library.json` first for instant speed, then hashing any unindexed files on disk
 * inside category folders).
 */
async function collectExistingLibrarySha256s(
  mediaLibraryRoot: string,
  localLibraryJsonPath?: string
): Promise<Set<string>> {
  const knownShas = new Set<string>();
  const indexedPaths = new Set<string>();

  if (localLibraryJsonPath && fs.existsSync(localLibraryJsonPath)) {
    try {
      const raw = fs.readFileSync(localLibraryJsonPath, 'utf-8').replace(/^\uFEFF/, '');
      if (raw.trim()) {
        const parsed = JSON.parse(raw) as { items?: unknown[] } | unknown[];
        const items = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object' && Array.isArray(parsed.items)
            ? parsed.items
            : [];
        for (const entry of items) {
          if (!entry || typeof entry !== 'object') continue;
          const obj = entry as Record<string, unknown>;
          if (obj.excluded === true || obj.quarantined === true) continue;
          const sha = typeof obj.sha256 === 'string' ? obj.sha256.trim().toLowerCase() : '';
          const p = typeof obj.path === 'string' ? obj.path.trim() : '';
          if (p) {
            const norm = process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
            indexedPaths.add(norm);
          }
          if (sha && /^[a-f0-9]{64}$/.test(sha)) {
            knownShas.add(sha);
          }
        }
      }
    } catch {
      // ignore malformed local_library.json
    }
  }

  const categoryDirs = listExistingCategoryDirs(mediaLibraryRoot);
  const scanCategory = async (dirPath: string) => {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith('.')) continue;
      const full = path.join(dirPath, entry.name);
      let st: fs.Stats;
      try {
        st = await fsp.lstat(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await scanCategory(full);
      } else if (st.isFile() && st.size > 0) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!INTAKE_MEDIA_EXTS.has(ext)) continue;
        const norm = process.platform === 'win32' ? path.resolve(full).toLowerCase() : path.resolve(full);
        if (indexedPaths.has(norm)) continue; // already hashed via local_library.json
        try {
          const sha = (await computeFileSha256(full)).toLowerCase();
          knownShas.add(sha);
        } catch {
          // ignore unreadable file
        }
      }
    }
  };

  for (const cat of categoryDirs) {
    await scanCategory(path.join(mediaLibraryRoot, cat));
  }

  return knownShas;
}

interface NewlyIndexedLibraryItem {
  sha256: string;
  mediaKind: 'image' | 'video';
  destPath: string;
  originalPath: string;
  sizeBytes: number;
  cleanName: string;
  titleTr: string;
  category: string;
  era: string;
  originGuess: 'ai' | 'real';
  tagsTr: string[];
  tagsEn: string[];
  descriptionTr: string;
}

async function syncMovedItemsToLocalLibrary(
  localLibraryJsonPath: string,
  newItems: NewlyIndexedLibraryItem[]
): Promise<void> {
  if (!localLibraryJsonPath || newItems.length === 0) return;
  const parentDir = path.dirname(localLibraryJsonPath);
  if (!fs.existsSync(parentDir)) return;

  let schemaVersion = '1.0';
  let existingItems: Record<string, unknown>[] = [];
  if (fs.existsSync(localLibraryJsonPath)) {
    try {
      const raw = fs.readFileSync(localLibraryJsonPath, 'utf-8').replace(/^\uFEFF/, '');
      if (raw.trim()) {
        const parsed = JSON.parse(raw) as { schemaVersion?: string; items?: unknown[] } | unknown[];
        if (Array.isArray(parsed)) {
          existingItems = parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
        } else if (parsed && typeof parsed === 'object') {
          if (typeof parsed.schemaVersion === 'string' && parsed.schemaVersion.trim()) {
            schemaVersion = parsed.schemaVersion.trim();
          }
          if (Array.isArray(parsed.items)) {
            existingItems = parsed.items.filter((x): x is Record<string, unknown> =>
              Boolean(x && typeof x === 'object')
            );
          }
        }
      }
    } catch {
      existingItems = [];
    }
  }

  const existingIndexBySha = new Map<string, number>();
  for (let i = 0; i < existingItems.length; i++) {
    const sha = typeof existingItems[i].sha256 === 'string'
      ? String(existingItems[i].sha256).trim().toLowerCase()
      : '';
    if (sha) existingIndexBySha.set(sha, i);
  }

  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
  for (const item of newItems) {
    const dims = item.mediaKind === 'image' ? probeImageDimensionsSync(item.destPath) : { width: 0, height: 0 };
    const orientation: 'landscape' | 'portrait' | 'square' =
      dims.width > 0 && dims.height > 0
        ? dims.width / dims.height > 1.05
          ? 'landscape'
          : dims.width / dims.height < 0.95
            ? 'portrait'
            : 'square'
        : 'landscape';

    const record: Record<string, unknown> = {
      id: `ml_${item.sha256.slice(0, 12)}`,
      sha256: item.sha256,
      mediaKind: item.mediaKind,
      path: item.destPath,
      originalPath: item.originalPath,
      filename: path.basename(item.destPath),
      extension: path.extname(item.destPath).toLowerCase(),
      sizeBytes: item.sizeBytes,
      width: dims.width,
      height: dims.height,
      orientation,
      durationSec: null,
      fps: null,
      cleanName: item.cleanName,
      titleTr: item.titleTr,
      category: item.category,
      era: item.era,
      originGuess: item.originGuess,
      tagsEn: item.tagsEn,
      tagsTr: item.tagsTr,
      descriptionTr: item.descriptionTr,
      reviewed: false,
      excluded: false,
      duplicatePaths: [],
      indexedAt: nowIso,
      qualityScore: 8,
      qualityVerdict: 'keep',
      qualityReasons: [],
    };

    const existingIdx = existingIndexBySha.get(item.sha256.toLowerCase());
    if (typeof existingIdx === 'number') {
      existingItems[existingIdx] = { ...existingItems[existingIdx], ...record };
    } else {
      existingIndexBySha.set(item.sha256.toLowerCase(), existingItems.length);
      existingItems.push(record);
    }
  }

  await atomicWriteJsonFile(localLibraryJsonPath, {
    schemaVersion,
    updatedAt: nowIso,
    items: existingItems,
  });
}

function isFlashApprovalErr(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { code?: string; message?: string };
  if (anyErr.code === 'FLASH_APPROVAL_REQUIRED') return true;
  return typeof anyErr.message === 'string' && /FLASH_APPROVAL_REQUIRED/i.test(anyErr.message);
}

function isContextLengthErr(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { code?: string; message?: string };
  if (anyErr.code === 'CONTEXT_LENGTH_EXCEEDED') return true;
  return (
    typeof anyErr.message === 'string' &&
    /context length|too many tokens|maximum context|exceeds the available context|prompt is too long|token limit/i.test(
      anyErr.message
    )
  );
}

function isLlmOfflineOrUnreachableErr(err: unknown): boolean {
  if (isFlashApprovalErr(err)) return true;
  const msg = err instanceof Error ? err.message : String(err || '');
  return /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|fetch failed|network|timeout|503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|ulaşılamıyor|erişilemedi|meşgul|anahtarı bulunamadı|sunucu.*kapalı|AbortError/i.test(
    msg
  );
}

function fallbackParseJsonArray<T = Record<string, unknown>>(rawText: string): T[] {
  let text = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenceMatch) {
    text = fenceMatch[1].trim();
  }
  const parsed = JSON.parse(text) as unknown;
  if (Array.isArray(parsed)) return parsed as T[];
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    for (const key of ['items', 'results', 'files', 'decisions']) {
      if (Array.isArray(obj[key])) return obj[key] as T[];
    }
  }
  throw new Error('LLM yanıtı geçerli bir JSON dizisi değil.');
}

function buildIntakeClassifierSystemInstruction(existingCategories: string[]): string {
  const categoryList =
    existingCategories.length > 0 ? existingCategories.join(', ') : '(henüz kategori klasörü yok)';
  return [
    'Sen bir belgesel medya kütüphanesi otonom tasnif ve adlandırma uzmanısın.',
    'Sana verilen her medya dosyasını (metadata ve dosya adı ipuçlarıyla birlikte) analiz et ve YALNIZCA geçerli bir JSON DİZİSİ (array) döndür (markdown/açıklama ekleme).',
    `Mevcut kütüphane kategori klasörleri: [${categoryList}]`,
    'Her eleman için gerekli JSON alanları:',
    '- index: girişteki tam sayı index (0, 1, 2, ...)',
    '- category: ÖNCELİKLE mevcut kategori klasörlerinden en uygun olanını TAM ADIYLA seç. Gerçekten hiçbiri uymuyorsa küçük harf ASCII snake_case yeni kategori öner.',
    '- slugName: İçeriği net anlatan, Türkçe/evrensel aranabilir, küçük harf ASCII snake_case kısa dosya adı (uzantısız, maks 48 karakter; örn: neolitik_gobeklitepe_t_sutun_tilki_kabartma).',
    '- titleTr: 3-8 kelimelik net Türkçe başlık.',
    '- era: Tarihsel dönem veya atmosfer (örn. "Neolitik Çağ", "Roma Dönemi", "Belirsiz").',
    '- descriptionTr: 1 kısa Türkçe açıklama cümlesi.',
    '- tags: 4-8 adet kısa arama etiketi (Türkçe + dönem/bölge).',
    '- tagsEn: 4-8 adet kısa İngilizce arama etiketi.',
    '- confidence: 0.0 ile 1.0 arası sayısal güven skoru.',
    '- needsManualReview: boolean. ÇOK ÖNEMLİ KURAL: Eğer dosyanın metadata açıklaması (imagePrompt/narration) YOKSA ve dosya adı anlamsızsa (örn. IMG_4821.jpg, download (3).png, a8f2c1.png, screenshot_1.png gibi), ASLA tahmin uydurma — needsManualReview: true ve confidence <= 0.45 döndür!',
    '- reason: Kısa Türkçe gerekçe (1 cümle).',
  ].join('\n');
}

function buildIntakeBatchPrompt(
  batch: PendingIntakeFile[],
  existingCategories: string[]
): string {
  const payload = batch.map((file, idx) => ({
    index: idx,
    filename: file.filename,
    mediaKind: file.mediaKind,
    source: file.source,
    hasMetadata: Boolean(file.meta),
    ...(file.meta
      ? {
          projectSlug: file.meta.projectSlug || undefined,
          chapterTitle: file.meta.chapterTitle || undefined,
          visualStyle: file.meta.visualStyle || undefined,
          imagePrompt: file.meta.imagePrompt ? file.meta.imagePrompt.slice(0, 320) : undefined,
          narration: file.meta.narration ? file.meta.narration.slice(0, 280) : undefined,
        }
      : {}),
  }));

  return [
    `Mevcut kategoriler: ${JSON.stringify(existingCategories)}`,
    'Aşağıdaki medya dosyalarını sınıflandır ve her index için tam 1 JSON nesnesi içeren JSON dizisi döndür:',
    JSON.stringify(payload, null, 2),
  ].join('\n');
}

function buildIntakeVisionSystemInstruction(existingCategories: string[]): string {
  const categoryList =
    existingCategories.length > 0 ? existingCategories.join(', ') : '(henüz kategori klasörü yok)';
  return [
    'Sen bir belgesel medya kütüphanesi görsel analiz (Vision), otonom tasnif ve adlandırma uzmanısın.',
    'Sana verilen her görseli (pixel içeriğini bizzat inceleyerek) analiz et ve YALNIZCA geçerli bir JSON DİZİSİ (array) döndür (markdown/açıklama ekleme).',
    `Mevcut kütüphane kategori klasörleri: [${categoryList}]`,
    'Her eleman için gerekli JSON alanları:',
    '- index: girişteki tam sayı index (0, 1, 2, ...)',
    '- category: ÖNCELİKLE mevcut kategori klasörlerinden en uygun olanını TAM ADIYLA seç. Hiçbiri uymuyorsa küçük harf ASCII snake_case yeni kategori öner.',
    '- slugName: Görseldeki dönem, konu ve ana detayı net anlatan Türkçe/ASCII küçük harf snake_case dosya adı (uzantısız, maks 48 karakter; biçim: <donem_konu_detay>, örn: neolitik_gobeklitepe_t_sutun_kabartma).',
    '- titleTr: 3-8 kelimelik net Türkçe başlık.',
    '- era: Tarihsel dönem veya atmosfer (örn. "Neolitik Çağ", "Roma Dönemi", "Doğa / Belgesel").',
    '- descriptionTr: Görselde görülen sahneyi 1 kısa Türkçe cümleyle anlat.',
    '- tags: 4-8 adet kısa Türkçe arama etiketi.',
    '- tagsEn: 4-8 adet kısa İngilizce arama etiketi.',
    '- confidence: 0.0 ile 1.0 arası sayısal güven skoru.',
    '- needsManualReview: boolean. Görsel bozuk, tamamen siyah/bulanık veya konusu kesinlikle anlaşılamıyorsa needsManualReview: true ve confidence <= 0.45 döndür.',
    '- reason: Görselden ne gördüğünü özetleyen 1 kısa Türkçe gerekçe.',
  ].join('\n');
}

function getImageMimeTypeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.jpg':
    case '.jpeg':
    default:
      return 'image/jpeg';
  }
}

function resolveCategoryMatch(
  rawCategory: string | undefined,
  existingCategories: string[]
): string {
  const raw = String(rawCategory || '').trim();
  if (!raw) return existingCategories.find((c) => c.toLowerCase() === 'diger') || 'diger';

  // 1) Exact / case-insensitive match against existing folders
  const exact = existingCategories.find((c) => c.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;

  // 2) Sanitized ASCII snake_case match against existing folders
  const cleanRequested = sanitizeCategoryFolderName(raw);
  const byClean = existingCategories.find((c) => sanitizeAsciiSlug(c, 40) === cleanRequested);
  if (byClean) return byClean;

  // 3) New clean lowercase ASCII snake_case category
  return cleanRequested;
}

async function cleanupEmptySubdirIfUnderIntake(
  fileDir: string,
  mediaLibraryRoot: string
): Promise<void> {
  const resolvedRoot = path.resolve(mediaLibraryRoot);
  const protectedDirs = new Set([
    resolvedRoot.toLowerCase(),
    path.join(resolvedRoot, 'yeni_kategoriler').toLowerCase(),
    path.join(resolvedRoot, '_yz_arsiv').toLowerCase(),
    path.join(resolvedRoot, 'yeni_kategoriler', '_yz_arsiv').toLowerCase(),
  ]);
  const dirLower = path.resolve(fileDir).toLowerCase();
  if (protectedDirs.has(dirLower)) return;
  try {
    const remaining = await fsp.readdir(fileDir);
    if (remaining.length === 0) {
      await fsp.rmdir(fileDir).catch(() => undefined);
    }
  } catch {
    // ignore
  }
}

/**
 * Autonomous media intake classifier & organizer:
 * 1. Scans pending files in `yeni_kategoriler/` & `_yz_arsiv/`
 * 2. Deduplicates against existing library SHA-256s (0-AI waste)
 * 3. Classifies & renames remaining files via central LLM router
 *    (`gemini_with_custom_fallback`, `allowFlashFallback: false`) in compact batches (<=8)
 *    with auto-halve on context overflow and 4-stage JSON repair
 * 4. Protects library from pollution (`needsManualReview` or `confidence < 0.65` stay safe)
 * 5. Atomically moves, cleans `_pending_meta.json`, and syncs `local_library.json`
 * 6. Never crashes when Hydrogen & Colab are offline (`deferred_llm_offline`)
 */
export async function classifyAndOrganizeIntake(
  params: ClassifyAndOrganizeIntakeParams
): Promise<ClassifyAndOrganizeIntakeResult> {
  const resolvedRoot = path.resolve(params.mediaLibraryRoot);
  const batchSize = Math.max(1, Math.min(MAX_BATCH_SIZE, Math.round(params.batchSize ?? MAX_BATCH_SIZE)));
  const minConfidence =
    typeof params.minConfidence === 'number' && Number.isFinite(params.minConfidence)
      ? Math.max(0, Math.min(1, params.minConfidence))
      : DEFAULT_MIN_CONFIDENCE;
  const parseArray = params.parseJsonArray || fallbackParseJsonArray;

  const scan = await scanPendingIntake(resolvedRoot, {
    extraIntakeDirs: params.extraIntakeDirs,
  });

  if (scan.pendingCount === 0) {
    return {
      ok: true,
      status: 'nothing_pending',
      moved: 0,
      deduplicated: 0,
      manualReviewNeeded: 0,
      skippedManualReview: 0,
      pendingCount: 0,
      deferredLlmOffline: false,
      modelUsed: '',
      details: [],
    };
  }

  const details: IntakeItemResultDetail[] = [];
  let moved = 0;
  let deduplicated = 0;
  let manualReviewNeeded = 0;
  let failedCount = 0;
  let firstErrorReason = '';
  let modelUsed = '';

  // Step A: Zero-LLM SHA-256 deduplication against existing library + intra-batch duplicates
  const existingLibraryShas = await collectExistingLibrarySha256s(
    resolvedRoot,
    params.localLibraryJsonPath
  );
  const toClassify: PendingIntakeFile[] = [];

  for (const file of scan.files) {
    if (existingLibraryShas.has(file.sha256)) {
      try {
        await retryWinFileOp(() => fsp.unlink(file.filePath));
        if (file.metaFilePath) {
          await removeMetaEntryFromFile(file.metaFilePath, {
            sha256: file.sha256,
            filename: file.filename,
          });
        }
        await cleanupEmptySubdirIfUnderIntake(path.dirname(file.filePath), resolvedRoot);
        deduplicated += 1;
        details.push({
          originalPath: file.filePath,
          filename: file.filename,
          sha256: file.sha256,
          source: file.source,
          action: 'deduplicated',
          reason: 'Aynı SHA-256 içeriği kütüphanede zaten kayıtlı; mükerrer intake kopyası temizlendi.',
        });
      } catch (err) {
        const errReason = err instanceof Error ? err.message : 'Duplikat temizlenemedi.';
        failedCount += 1;
        if (!firstErrorReason) firstErrorReason = errReason;
        details.push({
          originalPath: file.filePath,
          filename: file.filename,
          sha256: file.sha256,
          source: file.source,
          action: 'error',
          reason: errReason,
        });
      }
    } else {
      existingLibraryShas.add(file.sha256);
      toClassify.push(file);
    }
  }

  if (toClassify.length === 0) {
    return {
      ok: true,
      status: 'completed',
      moved,
      deduplicated,
      manualReviewNeeded,
      skippedManualReview: manualReviewNeeded,
      pendingCount: 0,
      deferredLlmOffline: false,
      modelUsed: '',
      details,
    };
  }

  if (!params.llmInvoker && !params.visionInvoker) {
    const remainingPending = toClassify.length;
    return {
      ok: true,
      status: 'deferred_llm_offline',
      moved,
      deduplicated,
      manualReviewNeeded,
      skippedManualReview: manualReviewNeeded,
      pendingCount: remainingPending,
      deferredLlmOffline: true,
      modelUsed: '',
      warningMessage:
        'Hydrogen ve Colab şu an yapılandırılmamış veya çevrimdışı (izinsiz Flash kullanılmadı). Dosyalar güvenle yeni_kategoriler/ içinde bırakıldı.',
      details: [
        ...details,
        ...toClassify.map((f) => ({
          originalPath: f.filePath,
          filename: f.filename,
          sha256: f.sha256,
          source: f.source,
          action: 'deferred_llm_offline' as const,
          reason: 'LLM erişilemediği için dosya güvenle beklemede bırakıldı.',
        })),
      ],
    };
  }

  const systemInstruction = buildIntakeClassifierSystemInstruction(scan.existingCategories);
  const visionSystemInstruction = buildIntakeVisionSystemInstruction(scan.existingCategories);

  const matchParsedDecisionsToChunk = (
    parsed: RawIntakeLlmDecision[],
    chunk: PendingIntakeFile[]
  ): Map<string, RawIntakeLlmDecision> => {
    const map = new Map<string, RawIntakeLlmDecision>();
    for (const decision of parsed) {
      if (!decision || typeof decision !== 'object') continue;
      let matchedFile: PendingIntakeFile | undefined;
      if (
        typeof decision.index === 'number' &&
        Number.isInteger(decision.index) &&
        decision.index >= 0 &&
        decision.index < chunk.length
      ) {
        matchedFile = chunk[decision.index];
      } else if (typeof decision.id === 'string' && decision.id.trim()) {
        matchedFile = chunk.find((f) => f.id === decision.id?.trim());
      } else if (typeof decision.filename === 'string' && decision.filename.trim()) {
        const targetLower = decision.filename.trim().toLowerCase();
        matchedFile = chunk.find((f) => f.filename.toLowerCase() === targetLower);
      }
      if (matchedFile && !map.has(matchedFile.id)) {
        map.set(matchedFile.id, decision);
      }
    }
    return map;
  };

  // Recursive text batch classifier with auto-halve on context overflow or malformed multi-item output
  const classifyChunk = async (
    chunk: PendingIntakeFile[],
    batchLabel: string
  ): Promise<Map<string, RawIntakeLlmDecision>> => {
    const prompt = buildIntakeBatchPrompt(chunk, scan.existingCategories);
    try {
      const res = await params.llmInvoker!({
        prompt,
        systemInstruction,
        label: batchLabel,
        expectJsonArray: true,
        signal: params.signal,
      });
      if (res.modelUsed) modelUsed = res.modelUsed;

      let parsed: RawIntakeLlmDecision[];
      try {
        parsed = parseArray<RawIntakeLlmDecision>(res.text);
      } catch (parseErr) {
        if (chunk.length > 1) {
          const mid = Math.ceil(chunk.length / 2);
          const left = await classifyChunk(chunk.slice(0, mid), `${batchLabel}a`);
          const right = await classifyChunk(chunk.slice(mid), `${batchLabel}b`);
          return new Map([...left, ...right]);
        }
        throw parseErr;
      }

      return matchParsedDecisionsToChunk(parsed, chunk);
    } catch (err) {
      if (isContextLengthErr(err) && chunk.length > 1) {
        const mid = Math.ceil(chunk.length / 2);
        const left = await classifyChunk(chunk.slice(0, mid), `${batchLabel}a`);
        const right = await classifyChunk(chunk.slice(mid), `${batchLabel}b`);
        return new Map([...left, ...right]);
      }
      throw err;
    }
  };

  // Recursive Vision batch classifier for metadata-less images with meaningless filenames
  const classifyVisionChunk = async (
    chunk: PendingIntakeFile[],
    batchLabel: string
  ): Promise<Map<string, RawIntakeLlmDecision>> => {
    const images: IntakeVisionImageInput[] = [];
    const readableChunk: PendingIntakeFile[] = [];
    for (const file of chunk) {
      if (file.sizeBytes > MAX_VISION_IMAGE_BYTES) continue;
      try {
        const bytes = await fsp.readFile(file.filePath);
        if (bytes.length === 0) continue;
        const idx = readableChunk.length;
        readableChunk.push(file);
        images.push({
          index: idx,
          filename: file.filename,
          mimeType: getImageMimeTypeForExt(file.ext),
          dataBase64: bytes.toString('base64'),
        });
      } catch {
        // unreadable image will be sent to _manuel_inceleme/
      }
    }

    if (readableChunk.length === 0) {
      return new Map();
    }

    const prompt = [
      `Mevcut kategoriler: ${JSON.stringify(scan.existingCategories)}`,
      `Aşağıdaki ${readableChunk.length} adet metadata'sız görseli bizzat incele ve her index (0..${readableChunk.length - 1}) için tam 1 JSON nesnesi içeren JSON dizisi döndür.`,
      `Dosya listesi: ${JSON.stringify(readableChunk.map((f, idx) => ({ index: idx, filename: f.filename, source: f.source })))}`,
    ].join('\n');

    try {
      const res = await params.visionInvoker!({
        prompt,
        systemInstruction: visionSystemInstruction,
        images,
        label: batchLabel,
        expectJsonArray: true,
        signal: params.signal,
      });
      if (res.modelUsed) modelUsed = res.modelUsed;

      let parsed: RawIntakeLlmDecision[];
      try {
        parsed = parseArray<RawIntakeLlmDecision>(res.text);
      } catch (parseErr) {
        if (readableChunk.length > 1) {
          const mid = Math.ceil(readableChunk.length / 2);
          const left = await classifyVisionChunk(readableChunk.slice(0, mid), `${batchLabel}a`);
          const right = await classifyVisionChunk(readableChunk.slice(mid), `${batchLabel}b`);
          return new Map([...left, ...right]);
        }
        throw parseErr;
      }

      return matchParsedDecisionsToChunk(parsed, readableChunk);
    } catch (err) {
      if (isContextLengthErr(err) && readableChunk.length > 1) {
        const mid = Math.ceil(readableChunk.length / 2);
        const left = await classifyVisionChunk(readableChunk.slice(0, mid), `${batchLabel}a`);
        const right = await classifyVisionChunk(readableChunk.slice(mid), `${batchLabel}b`);
        return new Map([...left, ...right]);
      }
      throw err;
    }
  };

  // Infinite-loop guard: move unclassifiable / low-confidence files into yeni_kategoriler/_manuel_inceleme/
  // so scanPendingIntake never loops on them again.
  const moveToManualReviewFolder = async (
    file: PendingIntakeFile
  ): Promise<{ targetPath: string; targetFilename: string }> => {
    const manualDir = path.join(resolvedRoot, 'yeni_kategoriler', '_manuel_inceleme');
    await fsp.mkdir(manualDir, { recursive: true });
    const baseStem = path.basename(file.filename, file.ext);
    const extLower = file.ext.toLowerCase();
    let targetFilename = file.filename;
    let targetPath = path.join(manualDir, targetFilename);
    if (fs.existsSync(targetPath)) {
      const sha6 = file.sha256.slice(0, 6);
      targetFilename = `${baseStem}_${sha6}${extLower}`;
      targetPath = path.join(manualDir, targetFilename);
      let suffix = 2;
      while (fs.existsSync(targetPath) && suffix < 1000) {
        targetFilename = `${baseStem}_${sha6}_${suffix}${extLower}`;
        targetPath = path.join(manualDir, targetFilename);
        suffix += 1;
      }
    }
    await safeMoveFile(file.filePath, targetPath);
    if (file.metaFilePath) {
      await removeMetaEntryFromFile(file.metaFilePath, {
        sha256: file.sha256,
        filename: file.filename,
      });
    }
    await cleanupEmptySubdirIfUnderIntake(path.dirname(file.filePath), resolvedRoot);
    return { targetPath, targetFilename };
  };

  const newlyIndexedItems: NewlyIndexedLibraryItem[] = [];
  let deferredLlmOffline = false;
  let offlineWarning = '';

  const applyDecisionForFile = async (
    file: PendingIntakeFile,
    dec: RawIntakeLlmDecision | undefined,
    classifiedByVision: boolean
  ): Promise<void> => {
    const sendToManualReview = async (confidence: number, reason: string) => {
      try {
        const { targetPath, targetFilename } = await moveToManualReviewFolder(file);
        manualReviewNeeded += 1;
        details.push({
          originalPath: file.filePath,
          filename: file.filename,
          sha256: file.sha256,
          source: file.source,
          action: 'manual_review',
          category: '_manuel_inceleme',
          targetPath,
          targetFilename,
          confidence,
          reason,
        });
      } catch (moveErr) {
        const errMsg = moveErr instanceof Error ? moveErr.message : String(moveErr);
        failedCount += 1;
        if (!firstErrorReason) firstErrorReason = `_manuel_inceleme taşınamadı: ${errMsg}`;
        details.push({
          originalPath: file.filePath,
          filename: file.filename,
          sha256: file.sha256,
          source: file.source,
          action: 'error',
          confidence,
          reason: `${reason} (_manuel_inceleme taşınamadı: ${errMsg})`,
        });
      }
    };

    if (!dec) {
      await sendToManualReview(
        0,
        'LLM bu dosya için sınıflandırma kararı döndürmedi; _manuel_inceleme/ klasörüne ayrıldı.'
      );
      return;
    }

    const rawConfidence = Number(dec.confidence);
    const confidence = Number.isFinite(rawConfidence)
      ? Math.max(0, Math.min(1, rawConfidence))
      : 0;
    const llmNeedsManual =
      dec.needsManualReview === true || dec.needs_manual_review === true;
    const opaqueWithoutMeta = !file.meta && isMeaninglessFilename(file.filename);

    if (
      llmNeedsManual ||
      confidence < minConfidence ||
      (!classifiedByVision && opaqueWithoutMeta && confidence < 0.85)
    ) {
      await sendToManualReview(
        confidence,
        dec.reason ||
          (opaqueWithoutMeta
            ? 'Metadata yok ve dosya adı anlamsız; _manuel_inceleme/ klasörüne ayrıldı.'
            : `Güven skoru (${confidence.toFixed(2)}) eşik değerin (${minConfidence.toFixed(2)}) altında; _manuel_inceleme/ klasörüne ayrıldı.`)
      );
      return;
    }

    const targetCategory = resolveCategoryMatch(dec.category, scan.existingCategories);
    const targetCategoryDir = resolveSafePathWithin(resolvedRoot, targetCategory);
    if (!targetCategoryDir) {
      await sendToManualReview(
        confidence,
        'Geçersiz hedef kategori yolu engellendi; _manuel_inceleme/ klasörüne ayrıldı.'
      );
      return;
    }

    const rawSlug =
      dec.slugName ||
      dec.slug_name ||
      dec.cleanName ||
      dec.clean_name ||
      path.basename(file.filename, file.ext);
    const cleanSlug =
      sanitizeAsciiSlug(rawSlug, MAX_SLUG_LENGTH) ||
      sanitizeAsciiSlug(path.basename(file.filename, file.ext), MAX_SLUG_LENGTH) ||
      'medya_dosyasi';

    const sha6 = file.sha256.slice(0, 6);
    const extLower = file.ext.toLowerCase();
    let targetFilename = `${cleanSlug}_${sha6}${extLower}`;
    let targetPath = path.join(targetCategoryDir, targetFilename);

    // Collision guard
    if (fs.existsSync(targetPath)) {
      try {
        const existingDestSha = (await computeFileSha256(targetPath)).toLowerCase();
        if (existingDestSha === file.sha256) {
          await retryWinFileOp(() => fsp.unlink(file.filePath));
          if (file.metaFilePath) {
            await removeMetaEntryFromFile(file.metaFilePath, {
              sha256: file.sha256,
              filename: file.filename,
            });
          }
          await cleanupEmptySubdirIfUnderIntake(path.dirname(file.filePath), resolvedRoot);
          deduplicated += 1;
          details.push({
            originalPath: file.filePath,
            filename: file.filename,
            sha256: file.sha256,
            source: file.source,
            action: 'deduplicated',
            category: targetCategory,
            targetPath,
            targetFilename,
            reason: 'Hedef konumda birebir aynı SHA-256 dosyası zaten mevcut.',
          });
          return;
        }
      } catch {
        // fall through to numbered suffix
      }

      let suffix = 2;
      while (fs.existsSync(targetPath) && suffix < 1000) {
        targetFilename = `${cleanSlug}_${sha6}_${suffix}${extLower}`;
        targetPath = path.join(targetCategoryDir, targetFilename);
        suffix += 1;
      }
    }

    try {
      await safeMoveFile(file.filePath, targetPath);
      if (file.metaFilePath) {
        await removeMetaEntryFromFile(file.metaFilePath, {
          sha256: file.sha256,
          filename: file.filename,
        });
      }
      await cleanupEmptySubdirIfUnderIntake(path.dirname(file.filePath), resolvedRoot);

      const tagsTr = Array.isArray(dec.tagsTr)
        ? dec.tagsTr.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 12)
        : Array.isArray(dec.tags)
          ? dec.tags.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 12)
          : [];
      const tagsEn = Array.isArray(dec.tagsEn)
        ? dec.tagsEn.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 12)
        : tagsTr;

      moved += 1;
      newlyIndexedItems.push({
        sha256: file.sha256,
        mediaKind: file.mediaKind,
        destPath: targetPath,
        originalPath: file.filePath,
        sizeBytes: file.sizeBytes,
        cleanName: cleanSlug,
        titleTr: String(dec.titleTr || dec.title_tr || '').trim() || humanizeSlugTr(cleanSlug),
        category: targetCategory,
        era: String(dec.era || '').trim(),
        originGuess: file.source === 'ai_archive' ? 'ai' : 'real',
        tagsTr,
        tagsEn,
        descriptionTr:
          String(dec.descriptionTr || dec.description_tr || '').trim() ||
          file.meta?.imagePrompt?.slice(0, 220) ||
          file.meta?.narration?.slice(0, 220) ||
          '',
      });

      details.push({
        originalPath: file.filePath,
        filename: file.filename,
        sha256: file.sha256,
        source: file.source,
        action: 'moved',
        category: targetCategory,
        targetPath,
        targetFilename,
        tags: tagsTr,
        confidence,
        reason:
          dec.reason ||
          `${targetCategory} kategorisine ${classifiedByVision ? 'Vision ile ' : ''}tasnif edildi.`,
      });
    } catch (moveErr) {
      const errReason = moveErr instanceof Error ? moveErr.message : 'Dosya taşınamadı.';
      failedCount += 1;
      if (!firstErrorReason) firstErrorReason = errReason;
      details.push({
        originalPath: file.filePath,
        filename: file.filename,
        sha256: file.sha256,
        source: file.source,
        action: 'error',
        category: targetCategory,
        reason: errReason,
      });
    }
  };

  // Partition: metadata-less opaque images go to Vision (if visionInvoker available),
  // everything else goes to text classification.
  const visionQueue: PendingIntakeFile[] = [];
  const textQueue: PendingIntakeFile[] = [];
  for (const file of toClassify) {
    const needsVision =
      Boolean(params.visionInvoker) &&
      file.mediaKind === 'image' &&
      !file.meta &&
      isMeaninglessFilename(file.filename);
    if (needsVision) {
      visionQueue.push(file);
    } else {
      textQueue.push(file);
    }
  }

  // Pass 1: Vision classification for opaque metadata-less images (allowFlashFallback: false enforced by caller)
  if (visionQueue.length > 0 && params.visionInvoker) {
    const visionBatchSize = Math.min(MAX_VISION_BATCH_SIZE, batchSize);
    const totalVisionBatches = Math.ceil(visionQueue.length / visionBatchSize);
    for (let vb = 0; vb < totalVisionBatches; vb++) {
      const chunk = visionQueue.slice(vb * visionBatchSize, (vb + 1) * visionBatchSize);
      let decisionsMap: Map<string, RawIntakeLlmDecision>;
      try {
        decisionsMap = await classifyVisionChunk(chunk, `media-intake-vision-b${vb + 1}`);
      } catch (err) {
        if (isFlashApprovalErr(err) || isLlmOfflineOrUnreachableErr(err)) {
          deferredLlmOffline = true;
          offlineWarning = isFlashApprovalErr(err)
            ? 'Hydrogen ve Colab şu an meşgul/ulaşılamıyor; izinsiz Flash kullanılmadı. Bekleyen dosyalar güvenle yeni_kategoriler/ içinde bırakıldı.'
            : 'Hydrogen ve Colab Vision şu an erişilemiyor. Bekleyen dosyalar güvenle yeni_kategoriler/ içinde bırakıldı; hazır olduğunuzda tek tıkla tasnif edebilirsiniz.';
          for (const rem of [...visionQueue.slice(vb * visionBatchSize), ...textQueue]) {
            details.push({
              originalPath: rem.filePath,
              filename: rem.filename,
              sha256: rem.sha256,
              source: rem.source,
              action: 'deferred_llm_offline',
              reason: offlineWarning,
            });
          }
          break;
        }
        // Vision not supported or non-network parse failure: move chunk to _manuel_inceleme/ safely
        decisionsMap = new Map();
      }

      for (const file of chunk) {
        await applyDecisionForFile(file, decisionsMap.get(file.id), true);
      }
    }
  }

  // Pass 2: Standard metadata / filename LLM classification
  if (!deferredLlmOffline && textQueue.length > 0) {
    if (!params.llmInvoker) {
      deferredLlmOffline = true;
      offlineWarning =
        'Hydrogen ve Colab şu an yapılandırılmamış veya çevrimdışı (izinsiz Flash kullanılmadı). Dosyalar güvenle yeni_kategoriler/ içinde bırakıldı.';
      for (const rem of textQueue) {
        details.push({
          originalPath: rem.filePath,
          filename: rem.filename,
          sha256: rem.sha256,
          source: rem.source,
          action: 'deferred_llm_offline',
          reason: offlineWarning,
        });
      }
    } else {
      const totalBatches = Math.ceil(textQueue.length / batchSize);
      for (let b = 0; b < totalBatches; b++) {
        const chunk = textQueue.slice(b * batchSize, (b + 1) * batchSize);
        let decisionsMap: Map<string, RawIntakeLlmDecision>;
        try {
          decisionsMap = await classifyChunk(chunk, `media-intake-b${b + 1}`);
        } catch (err) {
          if (isFlashApprovalErr(err) || isLlmOfflineOrUnreachableErr(err)) {
            deferredLlmOffline = true;
            offlineWarning = isFlashApprovalErr(err)
              ? 'Hydrogen ve Colab şu an meşgul/ulaşılamıyor; izinsiz Flash kullanılmadı. Bekleyen dosyalar güvenle yeni_kategoriler/ içinde bırakıldı.'
              : 'Hydrogen ve Colab şu an erişilemiyor. Bekleyen dosyalar güvenle yeni_kategoriler/ içinde bırakıldı; hazır olduğunuzda tek tıkla tasnif edebilirsiniz.';
            for (const rem of textQueue.slice(b * batchSize)) {
              details.push({
                originalPath: rem.filePath,
                filename: rem.filename,
                sha256: rem.sha256,
                source: rem.source,
                action: 'deferred_llm_offline',
                reason: offlineWarning,
              });
            }
            break;
          }
          // Unexpected non-network error: keep remaining files safely without crashing
          deferredLlmOffline = true;
          offlineWarning = `Tasnif sırasında LLM yanıtı alınamadı (${err instanceof Error ? err.message : String(err)}). Dosyalar güvenle beklemede bırakıldı.`;
          for (const rem of textQueue.slice(b * batchSize)) {
            details.push({
              originalPath: rem.filePath,
              filename: rem.filename,
              sha256: rem.sha256,
              source: rem.source,
              action: 'deferred_llm_offline',
              reason: offlineWarning,
            });
          }
          break;
        }

        for (const file of chunk) {
          await applyDecisionForFile(file, decisionsMap.get(file.id), false);
        }
      }
    }
  }

  // Sync newly moved files into local_library.json so AI Media Curator sees them immediately
  if (newlyIndexedItems.length > 0) {
    const libraryJsonTarget =
      params.localLibraryJsonPath ||
      (fs.existsSync(path.join(resolvedRoot, 'local_library.json'))
        ? path.join(resolvedRoot, 'local_library.json')
        : undefined);
    if (libraryJsonTarget) {
      await syncMovedItemsToLocalLibrary(libraryJsonTarget, newlyIndexedItems);
    }
  }

  // Rescan remaining pending count accurately (_manuel_inceleme/ is excluded -> pendingCount === 0!)
  const postScan = await scanPendingIntake(resolvedRoot, {
    extraIntakeDirs: params.extraIntakeDirs,
  });

  const status: IntakeClassifyStatus = deferredLlmOffline
    ? 'deferred_llm_offline'
    : manualReviewNeeded > 0
      ? 'partial_manual_review'
      : 'completed';

  let warningMessage = offlineWarning || undefined;
  if (!warningMessage && postScan.pendingCount > 0) {
    const reasonSuffix = firstErrorReason
      ? firstErrorReason
      : 'dosya kilitli, çakışmalı veya desteklenmeyen durumda';
    warningMessage = `${moved} dosya taşındı, ${postScan.pendingCount} dosya şu sebeple kaldı: ${reasonSuffix}`;
  } else if (!warningMessage && manualReviewNeeded > 0) {
    warningMessage = `${moved} dosya otomatik tasnif edildi · ${manualReviewNeeded} dosya _manuel_inceleme/ klasörüne ayrıldı`;
  }

  return {
    ok: true,
    status,
    moved,
    deduplicated,
    manualReviewNeeded,
    skippedManualReview: manualReviewNeeded,
    ...(failedCount > 0 ? { failedCount } : {}),
    pendingCount: postScan.pendingCount,
    deferredLlmOffline,
    modelUsed,
    ...(warningMessage ? { warningMessage } : {}),
    details,
  };
}
