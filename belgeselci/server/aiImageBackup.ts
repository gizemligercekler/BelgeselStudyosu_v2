import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
]);

const KNOWN_ARCHIVE_CATEGORIES = new Set([
  'antik_mimari',
  'el_yazmalari_ve_metinler',
  'dinler_tarihi',
  'bilim_ve_astronomi',
  'savas_ve_tarih',
  'col_ve_doga',
  'deniz_ve_sehir',
  'harita_ve_arsiv',
  'insan_ve_portre',
  'soyut_ve_atmosfer',
  'diger',
  '_yz_arsiv',
]);

const EXCLUDED_SUBDIRS = new Set([
  'media/motion',
  'media/stock',
  'media/ai_video',
  'motion',
  'stock',
  'ai_video',
  'output',
]);

const CANDIDATE_AI_IMAGE_DIRS = [
  'media/images',
  'media/ai_images',
  'ai_images',
  'images',
] as const;

const STOCK_OR_ARCHIVE_FILENAME_RE =
  /(?:^|[_-])(local|pexels|pixabay|wikimedia|stock|living_archive|motion_archive)(?:$|[_-])/i;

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

function resolveSafePathWithin(rootDir: string, ...segments: string[]): string | null {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...segments);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === '') return resolvedTarget;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolvedTarget;
}

function normalizeRelPath(relPath: string): string {
  return String(relPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .replace(/\/+/g, '/');
}

function isInExcludedSubdir(relPath: string): boolean {
  const norm = normalizeRelPath(relPath).toLowerCase();
  for (const dir of EXCLUDED_SUBDIRS) {
    if (norm === dir || norm.startsWith(`${dir}/`)) {
      return true;
    }
  }
  return false;
}

function isStockOrArchiveFilename(filename: string): boolean {
  const stem = path.basename(filename, path.extname(filename));
  return STOCK_OR_ARCHIVE_FILENAME_RE.test(stem);
}

function sanitizeBackupFilename(rawName: string, fallbackExt: string): { stem: string; ext: string } {
  const rawExt = path.extname(rawName).toLowerCase();
  const ext = IMAGE_EXTENSIONS.has(rawExt) ? rawExt : fallbackExt;
  const rawStem = path.basename(rawName, rawExt || ext);
  const cleanStem = rawStem
    .split('')
    .map((ch) => TR_CHAR_MAP[ch] ?? ch)
    .join('')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 80);
  return {
    stem: cleanStem || 'ai_image',
    ext,
  };
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export interface LocalLibraryRootResolution {
  libraryRoot: string;
  knownSha256s: Set<string>;
}

/**
 * Resolves the user's real personal media library root directory (e.g.
 * `C:\Users\lener\Desktop\youtube\yeni_kategoriler`) from `local_library.json`
 * (or explicit override / env) and collects already-indexed SHA-256 hashes
 * so existing personal archive photos are never duplicated.
 */
export function resolvePersonalMediaLibraryInfo(options?: {
  libraryRootOverride?: string;
  localLibraryJsonPath?: string;
  fallbackRootDir?: string;
}): LocalLibraryRootResolution {
  const knownSha256s = new Set<string>();
  const jsonPath = options?.localLibraryJsonPath;

  let parsedJson: Record<string, unknown> | null = null;
  let itemsList: unknown[] = [];

  if (jsonPath && fs.existsSync(jsonPath)) {
    try {
      const raw = fs.readFileSync(jsonPath, 'utf-8').replace(/^\uFEFF/, '');
      if (raw.trim()) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          itemsList = parsed;
        } else if (parsed && typeof parsed === 'object') {
          parsedJson = parsed as Record<string, unknown>;
          if (Array.isArray(parsedJson.items)) {
            itemsList = parsedJson.items;
          }
        }
      }
    } catch {
      // ignore malformed local_library.json
    }
  }

  const rootVotes = new Map<string, number>();
  const voteRoot = (dirPath: string) => {
    const normalized = path.resolve(dirPath);
    rootVotes.set(normalized, (rootVotes.get(normalized) || 0) + 1);
  };

  for (const rawItem of itemsList) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<string, unknown>;
    const sha = typeof item.sha256 === 'string' ? item.sha256.trim().toLowerCase() : '';
    if (sha && /^[a-f0-9]{64}$/.test(sha)) {
      knownSha256s.add(sha);
    }

    const itemPath = typeof item.path === 'string' ? item.path.trim() : '';
    if (!itemPath || !path.isAbsolute(itemPath)) continue;

    const parentDir = path.dirname(itemPath);
    const parentName = path.basename(parentDir);
    const parentLower = parentName.toLowerCase();
    const grandParentDir = path.dirname(parentDir);
    const grandParentLower = path.basename(grandParentDir).toLowerCase();
    const category = typeof item.category === 'string' ? item.category.trim().toLowerCase() : '';

    if (grandParentLower === '_yz_arsiv') {
      voteRoot(path.dirname(grandParentDir));
    } else if ((category && parentLower === category) || KNOWN_ARCHIVE_CATEGORIES.has(parentLower)) {
      voteRoot(grandParentDir);
    } else {
      voteRoot(parentDir);
    }
  }

  // 1) Explicit override (primarily for isolated tests)
  if (options?.libraryRootOverride && options.libraryRootOverride.trim()) {
    return {
      libraryRoot: path.resolve(options.libraryRootOverride.trim()),
      knownSha256s,
    };
  }

  // 2) Optional explicit env var
  const envRoot = process.env.LOCAL_MEDIA_LIBRARY_ROOT?.trim();
  if (envRoot && fs.existsSync(envRoot)) {
    return {
      libraryRoot: path.resolve(envRoot),
      knownSha256s,
    };
  }

  // 3) Explicit top-level root field in local_library.json if present
  if (parsedJson) {
    for (const key of ['libraryRoot', 'rootDir', 'targetRoot', 'archiveRoot']) {
      const val = parsedJson[key];
      if (typeof val === 'string' && val.trim() && fs.existsSync(val.trim())) {
        return {
          libraryRoot: path.resolve(val.trim()),
          knownSha256s,
        };
      }
    }
  }

  // 4) Most frequent existing parent root from local_library.json items
  if (rootVotes.size > 0) {
    const ranked = Array.from(rootVotes.entries()).sort((a, b) => b[1] - a[1]);
    for (const [candidate] of ranked) {
      if (fs.existsSync(candidate)) {
        return { libraryRoot: candidate, knownSha256s };
      }
    }
    // Even if disk drive is temporarily unmounted, prefer top inferred path only if fallback doesn't exist
  }

  // 5) Safe fallback to media-library directory (or jsonPath parent)
  const fallback =
    options?.fallbackRootDir ||
    (jsonPath ? path.dirname(path.resolve(jsonPath)) : path.resolve(process.cwd(), 'media-library'));

  return {
    libraryRoot: path.resolve(fallback),
    knownSha256s,
  };
}

export interface PendingIntakeMetaEntry {
  sha256: string;
  originalName: string;
  archivedFilename?: string;
  archivedRelPath?: string;
  projectSlug: string;
  imagePrompt: string;
  narration: string;
  chapterTitle: string;
  visualStyle: string;
  archivedAt: string;
}

export interface PendingIntakeMetaFile {
  schemaVersion: '1.0';
  updatedAt: string;
  items: PendingIntakeMetaEntry[];
}

interface ExtractedSceneAiMeta {
  imagePrompt: string;
  narration: string;
  chapterTitle: string;
  visualStyle: string;
}

async function retryWinFsOp<T>(fn: () => Promise<T>, maxRetries = 5, delayMs = 120): Promise<T> {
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

export async function atomicWriteJsonFile(targetPath: string, data: unknown): Promise<void> {
  const dir = path.dirname(targetPath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  try {
    const content = `${JSON.stringify(data, null, 2)}\n`;
    await fsp.writeFile(tmpPath, content, 'utf-8');
    await retryWinFsOp(() => fsp.rename(tmpPath, targetPath));
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

function readExistingPendingMetaEntries(metaFilePath: string): PendingIntakeMetaEntry[] {
  if (!fs.existsSync(metaFilePath)) return [];
  try {
    const raw = fs.readFileSync(metaFilePath, 'utf-8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return [];
    const parsed = JSON.parse(raw) as unknown;
    const rawItems = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
        ? ((parsed as { items: unknown[] }).items)
        : parsed && typeof parsed === 'object'
          ? Object.values(parsed as Record<string, unknown>)
          : [];
    const out: PendingIntakeMetaEntry[] = [];
    for (const entry of rawItems) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const sha256 = typeof obj.sha256 === 'string' ? obj.sha256.trim().toLowerCase() : '';
      const originalName = typeof obj.originalName === 'string' ? obj.originalName.trim() : '';
      if (!sha256 && !originalName) continue;
      out.push({
        sha256,
        originalName,
        ...(typeof obj.archivedFilename === 'string' && obj.archivedFilename.trim()
          ? { archivedFilename: obj.archivedFilename.trim() }
          : {}),
        ...(typeof obj.archivedRelPath === 'string' && obj.archivedRelPath.trim()
          ? { archivedRelPath: obj.archivedRelPath.trim() }
          : {}),
        projectSlug: typeof obj.projectSlug === 'string' ? obj.projectSlug.trim() : '',
        imagePrompt: typeof obj.imagePrompt === 'string' ? obj.imagePrompt.trim() : '',
        narration: typeof obj.narration === 'string' ? obj.narration.trim().slice(0, 280) : '',
        chapterTitle: typeof obj.chapterTitle === 'string' ? obj.chapterTitle.trim() : '',
        visualStyle: typeof obj.visualStyle === 'string' ? obj.visualStyle.trim() : '',
        archivedAt:
          typeof obj.archivedAt === 'string' && obj.archivedAt.trim()
            ? obj.archivedAt.trim()
            : new Date().toISOString(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function appendPendingMetaEntriesAtomic(
  metaFilePath: string,
  newEntries: PendingIntakeMetaEntry[]
): Promise<void> {
  if (newEntries.length === 0) return;
  const existing = readExistingPendingMetaEntries(metaFilePath);
  const byKey = new Map<string, PendingIntakeMetaEntry>();
  for (const item of existing) {
    const key = item.sha256 || `name:${item.originalName.toLowerCase()}`;
    byKey.set(key, item);
  }
  for (const item of newEntries) {
    const key = item.sha256 || `name:${item.originalName.toLowerCase()}`;
    byKey.set(key, item);
  }
  const payload: PendingIntakeMetaFile = {
    schemaVersion: '1.0',
    updatedAt: new Date().toISOString(),
    items: Array.from(byKey.values()),
  };
  await atomicWriteJsonFile(metaFilePath, payload);
}

export interface BackupAiImagesResult {
  backedUpAiImages: number;
  skippedDuplicateAiImages: number;
  scannedCandidates: number;
  backupDir?: string;
  pendingMetaPath?: string;
  libraryRoot: string;
}

/**
 * Scans ONLY generated AI images inside `projectDir` (from `timeline.json` `ai_image` /
 * `needsAiBackdrop` references plus `media/images/`, `ai_images/`, `images/`) and copies
 * unique files (deduplicated via SHA-256) into `<libraryRoot>/_yz_arsiv/<projectSlug>/`.
 *
 * Strictly EXCLUDES:
 * - `media/motion/` (MP4 animations & custom HTML)
 * - `media/stock/` and `media/ai_video/`
 * - Stock/personal-archive copies (`*_local.*`, `*_pexels.*`, `*_pixabay.*`, `*_wikimedia.*`,
 *   `*_stock.*`, `*_living_archive.*`, `*_motion_archive.*`, `stock_image` scenes, or files
 *   whose SHA-256 already exists in `local_library.json`).
 */
export async function backupProjectAiImagesToLibrary(params: {
  projectDir: string;
  projectSlug: string;
  libraryRootOverride?: string;
  localLibraryJsonPath?: string;
  fallbackRootDir?: string;
}): Promise<BackupAiImagesResult> {
  const projectDir = path.resolve(params.projectDir);
  const cleanSlug = String(params.projectSlug || '').trim();
  const { libraryRoot, knownSha256s } = resolvePersonalMediaLibraryInfo({
    libraryRootOverride: params.libraryRootOverride,
    localLibraryJsonPath: params.localLibraryJsonPath,
    fallbackRootDir: params.fallbackRootDir,
  });

  const excludedRelPaths = new Set<string>();
  const explicitAiRelPaths = new Set<string>();
  const sceneMetaByKey = new Map<string, ExtractedSceneAiMeta>();

  const registerSceneMetaForPath = (rawPath: unknown, meta: ExtractedSceneAiMeta) => {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return;
    const norm = normalizeRelPath(rawPath);
    if (!norm || path.isAbsolute(norm) || norm.includes('..')) return;
    const normLower = norm.toLowerCase();
    sceneMetaByKey.set(normLower, meta);
    const baseLower = path.basename(normLower);
    if (baseLower && !sceneMetaByKey.has(`base:${baseLower}`)) {
      sceneMetaByKey.set(`base:${baseLower}`, meta);
    }
    if (!normLower.includes('/')) {
      sceneMetaByKey.set(`media/images/${normLower}`, meta);
      sceneMetaByKey.set(`ai_images/${normLower}`, meta);
      sceneMetaByKey.set(`images/${normLower}`, meta);
    }
  };

  const addCandidateRel = (set: Set<string>, rawPath: unknown) => {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return;
    const norm = normalizeRelPath(rawPath);
    if (!norm || path.isAbsolute(norm) || norm.includes('..')) return;
    set.add(norm.toLowerCase());
    if (!norm.includes('/')) {
      set.add(`media/images/${norm}`.toLowerCase());
      set.add(`ai_images/${norm}`.toLowerCase());
      set.add(`images/${norm}`.toLowerCase());
    }
  };

  // 1) Read timeline.json if available for authoritative mediaType, needsAiBackdrop flags, and 0-AI metadata
  const timelinePath = resolveSafePathWithin(projectDir, 'timeline.json');
  let timelineVisualStyle = '';
  if (timelinePath) {
    try {
      const rawTimeline = await fsp.readFile(timelinePath, 'utf-8');
      const parsed = JSON.parse(rawTimeline.replace(/^\uFEFF/, '')) as {
        visualStyle?: unknown;
        studioFlow?: Record<string, unknown>;
        chapterTitles?: Array<{ startSec?: unknown; title?: unknown; eyebrow?: unknown }>;
        scenes?: Array<Record<string, unknown>>;
      };
      const flow =
        parsed?.studioFlow && typeof parsed.studioFlow === 'object' ? parsed.studioFlow : null;
      timelineVisualStyle = String(
        parsed?.visualStyle ||
          flow?.visualStyle ||
          flow?.stylePreset ||
          flow?.imageStyle ||
          flow?.documentaryStyle ||
          ''
      ).trim();

      const chapterList = Array.isArray(parsed?.chapterTitles)
        ? parsed.chapterTitles
            .filter((c) => c && typeof c === 'object' && typeof c.title === 'string' && c.title.trim())
            .map((c) => ({
              startSec: Number(c.startSec) || 0,
              title: String(c.title).trim(),
            }))
            .sort((a, b) => a.startSec - b.startSec)
        : [];

      const resolveChapterForScene = (sc: Record<string, unknown>): string => {
        const direct = String(sc.chapterTitle || sc.chapter || '').trim();
        if (direct) return direct;
        const startSec = Number(sc.startSec);
        if (Number.isFinite(startSec) && chapterList.length > 0) {
          let active = '';
          for (const ch of chapterList) {
            if (ch.startSec <= startSec + 0.5) {
              active = ch.title;
            } else {
              break;
            }
          }
          return active;
        }
        return '';
      };

      const buildSceneMeta = (
        sc: Record<string, unknown>,
        extraPrompt?: unknown
      ): ExtractedSceneAiMeta => {
        const imagePrompt = String(
          extraPrompt || sc.imagePrompt || sc.prompt || sc.cleanTitle || ''
        )
          .replace(/\s+/g, ' ')
          .trim();
        const narration = String(
          sc.matchedExcerpt || sc.narration || sc.excerpt || sc.cleanTitle || ''
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 280);
        const chapterTitle = resolveChapterForScene(sc);
        const visualStyle = String(sc.visualStyle || timelineVisualStyle || '').trim();
        return { imagePrompt, narration, chapterTitle, visualStyle };
      };

      const scenes = Array.isArray(parsed?.scenes) ? parsed.scenes : [];
      for (const sc of scenes) {
        if (!sc || typeof sc !== 'object') continue;
        const mediaType = String(sc.mediaType || 'ai_image').trim().toLowerCase();

        if (mediaType === 'stock_image' || mediaType === 'stock_video' || mediaType === 'ai_video') {
          addCandidateRel(excludedRelPaths, sc.imagePath);
          addCandidateRel(excludedRelPaths, sc.filename);
          if (Array.isArray(sc.videoClips)) {
            for (const clip of sc.videoClips) {
              if (clip && typeof clip === 'object') {
                addCandidateRel(excludedRelPaths, (clip as Record<string, unknown>).path);
              }
            }
          }
        } else if (mediaType === 'motion_graphic') {
          addCandidateRel(excludedRelPaths, sc.filename);
          const ms =
            sc.motionSpec && typeof sc.motionSpec === 'object'
              ? (sc.motionSpec as Record<string, unknown>)
              : null;
          if (ms) {
            addCandidateRel(excludedRelPaths, ms.renderedPath);
            addCandidateRel(excludedRelPaths, ms.customHtmlPath);
            const msData =
              ms.data && typeof ms.data === 'object'
                ? (ms.data as Record<string, unknown>)
                : null;
            if (msData) {
              const backdropPath = msData.imagePath || msData.backgroundImage;
              if (msData.needsAiBackdrop === false) {
                // Explicitly sourced from archive / non-AI backdrop
                addCandidateRel(excludedRelPaths, backdropPath);
              } else if (
                msData.needsAiBackdrop === true ||
                msData.aiBackdrop === true ||
                (typeof backdropPath === 'string' &&
                  backdropPath.trim() &&
                  !isStockOrArchiveFilename(backdropPath))
              ) {
                addCandidateRel(explicitAiRelPaths, backdropPath);
                const meta = buildSceneMeta(
                  sc,
                  msData.backdropPrompt || msData.imagePrompt || msData.prompt
                );
                registerSceneMetaForPath(backdropPath, meta);
              }
            }
          }
        } else if (mediaType === 'ai_image') {
          addCandidateRel(explicitAiRelPaths, sc.imagePath);
          addCandidateRel(explicitAiRelPaths, sc.filename);
          const meta = buildSceneMeta(sc);
          registerSceneMetaForPath(sc.imagePath, meta);
          registerSceneMetaForPath(sc.filename, meta);
        }
      }
    } catch {
      // timeline.json missing or unreadable; fall back to directory scan
    }
  }

  // 2) Gather candidate absolute image files inside projectDir
  const candidateFiles = new Map<string, string>(); // absPath (lowercased key on win32) -> actual absPath

  const tryRegisterCandidate = async (absPath: string) => {
    const safeAbs = resolveSafePathWithin(projectDir, path.relative(projectDir, absPath));
    if (!safeAbs) return;
    const rel = normalizeRelPath(path.relative(projectDir, safeAbs));
    if (!rel || isInExcludedSubdir(rel)) return;
    if (excludedRelPaths.has(rel.toLowerCase())) return;

    const ext = path.extname(safeAbs).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext)) return;
    if (isStockOrArchiveFilename(path.basename(safeAbs))) return;

    try {
      const st = await fsp.lstat(safeAbs);
      if (!st.isFile() || st.isSymbolicLink() || st.size <= 0) return;
    } catch {
      return;
    }

    const dedupeKey = process.platform === 'win32' ? safeAbs.toLowerCase() : safeAbs;
    candidateFiles.set(dedupeKey, safeAbs);
  };

  // 2a) Explicitly referenced AI images from timeline.json
  for (const relLower of explicitAiRelPaths) {
    if (excludedRelPaths.has(relLower) || isInExcludedSubdir(relLower)) continue;
    const abs = resolveSafePathWithin(projectDir, relLower);
    if (abs) {
      await tryRegisterCandidate(abs);
    }
  }

  // 2b) Standard AI image directories inside the project
  const scanImageDir = async (dirAbs: string) => {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const entryAbs = resolveSafePathWithin(dirAbs, entry.name);
      if (!entryAbs) continue;
      try {
        const st = await fsp.lstat(entryAbs);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          const rel = normalizeRelPath(path.relative(projectDir, entryAbs));
          if (!isInExcludedSubdir(rel)) {
            await scanImageDir(entryAbs);
          }
        } else if (st.isFile()) {
          await tryRegisterCandidate(entryAbs);
        }
      } catch {
        continue;
      }
    }
  };

  for (const sub of CANDIDATE_AI_IMAGE_DIRS) {
    const dirAbs = resolveSafePathWithin(projectDir, sub);
    if (dirAbs) {
      await scanImageDir(dirAbs);
    }
  }

  const orderedCandidates = Array.from(candidateFiles.values()).sort((a, b) => a.localeCompare(b));
  if (orderedCandidates.length === 0) {
    return {
      backedUpAiImages: 0,
      skippedDuplicateAiImages: 0,
      scannedCandidates: 0,
      libraryRoot,
    };
  }

  // 3) Prepare destination folder <libraryRoot>/_yz_arsiv/<projectSlug>/ and hash existing files
  const safeSlugFolder = cleanSlug.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'belgesel_projesi';
  const yzArsivRoot = path.join(libraryRoot, '_yz_arsiv');
  const backupDir = path.join(yzArsivRoot, safeSlugFolder);
  const pendingMetaPath = path.join(yzArsivRoot, '_pending_meta.json');

  const existingHashes = new Set<string>(knownSha256s);
  if (fs.existsSync(backupDir)) {
    try {
      const existingEntries = await fsp.readdir(backupDir, { withFileTypes: true });
      for (const entry of existingEntries) {
        if (!entry.isFile()) continue;
        const full = path.join(backupDir, entry.name);
        try {
          const sha = await computeFileSha256(full);
          existingHashes.add(sha.toLowerCase());
        } catch {
          // ignore unreadable existing file
        }
      }
    } catch {
      // ignore
    }
  }

  let backedUpAiImages = 0;
  let skippedDuplicateAiImages = 0;
  let backupDirCreated = false;
  const newPendingMetaEntries: PendingIntakeMetaEntry[] = [];

  for (const srcPath of orderedCandidates) {
    let sha: string;
    try {
      sha = (await computeFileSha256(srcPath)).toLowerCase();
    } catch {
      continue;
    }

    if (existingHashes.has(sha)) {
      skippedDuplicateAiImages += 1;
      continue;
    }

    if (!backupDirCreated) {
      await fsp.mkdir(backupDir, { recursive: true });
      backupDirCreated = true;
    }

    const originalName = path.basename(srcPath);
    const { stem, ext } = sanitizeBackupFilename(originalName, '.png');
    let destName = `${stem}${ext}`;
    let destPath = path.join(backupDir, destName);

    if (fs.existsSync(destPath)) {
      destName = `${stem}_${sha.slice(0, 8)}${ext}`;
      destPath = path.join(backupDir, destName);
    }

    await fsp.copyFile(srcPath, destPath);
    existingHashes.add(sha);
    backedUpAiImages += 1;

    const relFromProject = normalizeRelPath(path.relative(projectDir, srcPath)).toLowerCase();
    const matchedMeta =
      sceneMetaByKey.get(relFromProject) ||
      sceneMetaByKey.get(`base:${originalName.toLowerCase()}`);

    newPendingMetaEntries.push({
      sha256: sha,
      originalName,
      archivedFilename: destName,
      archivedRelPath: normalizeRelPath(path.relative(yzArsivRoot, destPath)),
      projectSlug: cleanSlug || safeSlugFolder,
      imagePrompt: matchedMeta?.imagePrompt || '',
      narration: (matchedMeta?.narration || '').slice(0, 280),
      chapterTitle: matchedMeta?.chapterTitle || '',
      visualStyle: matchedMeta?.visualStyle || timelineVisualStyle || '',
      archivedAt: new Date().toISOString(),
    });
  }

  if (newPendingMetaEntries.length > 0) {
    await appendPendingMetaEntriesAtomic(pendingMetaPath, newPendingMetaEntries);
  }

  return {
    backedUpAiImages,
    skippedDuplicateAiImages,
    scannedCandidates: orderedCandidates.length,
    ...(backedUpAiImages > 0 || fs.existsSync(backupDir) ? { backupDir } : {}),
    ...(newPendingMetaEntries.length > 0 || fs.existsSync(pendingMetaPath) ? { pendingMetaPath } : {}),
    libraryRoot,
  };
}
