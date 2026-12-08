import 'dotenv/config';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import { studioLogger, type StudioLogLevel } from './server/logger.ts';
import {
  extractEnglishEraTag,
  filterSceneActorsForContext,
  isBrokenSentenceFragment,
  isGenericSceneTitle,
  isSkyBirdsForbiddenForContext,
  isWeakFillerHighlight,
  normalizeTurkishSpelledNumbersToDigits,
  pickBestSemanticHighlight,
  sanitizeCleanEraBadge,
  sanitizeCustomMotionHtml,
  sanitizeHighlighterHighlights,
  sanitizeHighlighterPhrase,
  sanitizeMotionSubtitle,
  sanitizeMotionTitle,
  toTurkishTitleCase,
  toTurkishTitleWord as toTurkishTitleWordSafe,
} from './server/motionTextSanitizer.ts';
import { isShipActorType, isShipAllowedForText } from './server/shipActorGuard.ts';
import { readJsonWithRetry, withProjectTimelineLock, writeJsonFileAtomic } from './server/timelineIo.ts';
import {
  ANNOTATED_PHOTO_GROUNDING_SCHEMA,
  CALLOUT_MIN_SEPARATION_PCT,
  CALLOUT_X_MAX,
  CALLOUT_X_MIN,
  CALLOUT_Y_MAX,
  CALLOUT_Y_MIN,
  buildAnnotatedPhotoGroundingPrompt,
  clampCalloutCoords,
  groundAnnotatedPhotoCallouts,
  inferGuideEnabledFromNarration,
  parseAndSanitizeGroundedCallouts,
  sanitizeCalloutDetail,
  sanitizeCalloutLabel,
  separateOverlappingCallouts,
  type GroundedCallout,
  type GroundingLlmInvoker,
  type VisionGroundingResult,
} from './server/annotatedPhotoGrounding.ts';
import {
  DEFAULT_STUDIO_DEFAULTS,
  mergeWithStudioDefaults,
  readRawStudioDefaultsFile,
  readStudioDefaults,
  sanitizeStudioDefaultsPatch,
  updateStudioDefaults,
  type StudioDefaults,
} from './server/studioDefaults.ts';
import {
  backupProjectAiImagesToLibrary,
  resolvePersonalMediaLibraryInfo,
  type BackupAiImagesResult,
  type PendingIntakeMetaEntry,
} from './server/aiImageBackup.ts';
import {
  classifyAndOrganizeIntake,
  isMeaninglessFilename,
  safeMoveFile,
  sanitizeAsciiSlug,
  scanPendingIntake,
  type ClassifyAndOrganizeIntakeResult,
  type IntakeLlmInvoker,
  type IntakeVisionInvoker,
  type PendingIntakeScanResult,
} from './server/services/mediaIntakeClassifier.ts';

export {
  ANNOTATED_PHOTO_GROUNDING_SCHEMA,
  CALLOUT_MIN_SEPARATION_PCT,
  CALLOUT_X_MAX,
  CALLOUT_X_MIN,
  CALLOUT_Y_MAX,
  CALLOUT_Y_MIN,
  DEFAULT_STUDIO_DEFAULTS,
  backupProjectAiImagesToLibrary,
  buildAnnotatedPhotoGroundingPrompt,
  clampCalloutCoords,
  classifyAndOrganizeIntake,
  extractEnglishEraTag,
  filterSceneActorsForContext,
  groundAnnotatedPhotoCallouts,
  inferGuideEnabledFromNarration,
  isBrokenSentenceFragment,
  isGenericSceneTitle,
  isMeaninglessFilename,
  isSkyBirdsForbiddenForContext,
  mergeWithStudioDefaults,
  normalizeTurkishSpelledNumbersToDigits,
  parseAndSanitizeGroundedCallouts,
  readStudioDefaults,
  resolvePersonalMediaLibraryInfo,
  safeMoveFile,
  sanitizeAsciiSlug,
  sanitizeCalloutDetail,
  sanitizeCalloutLabel,
  sanitizeCleanEraBadge,
  sanitizeCustomMotionHtml,
  scanPendingIntake,
  type ClassifyAndOrganizeIntakeResult,
  type IntakeLlmInvoker,
  type IntakeVisionInvoker,
  type PendingIntakeMetaEntry,
  type PendingIntakeScanResult,
  sanitizeMotionSubtitle,
  sanitizeMotionTitle,
  sanitizeStudioDefaultsPatch,
  separateOverlappingCallouts,
  toTurkishTitleCase,
  updateStudioDefaults,
  type BackupAiImagesResult,
  type GroundedCallout,
  type GroundingLlmInvoker,
  type StudioDefaults,
  type VisionGroundingResult,
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const WORKSPACE_ROOT = path.resolve(__dirname, '..');
const PROJECTS_ROOT = path.resolve(WORKSPACE_ROOT, 'projects');
const MOTION_ENGINE_SCRIPT = path.resolve(WORKSPACE_ROOT, 'motion-engine', 'render_motion.py');
const AI_STUDIO_BOT_DIR = path.resolve(WORKSPACE_ROOT, 'AIStudioBot');
const AI_STUDIO_BOT_SCRIPT = path.resolve(AI_STUDIO_BOT_DIR, 'bot.py');
const CHROME_CDP_URL = 'http://127.0.0.1:9222/json/version';
const CHROME_BOT_PROFILE_DIR = path.join(os.homedir(), 'ChromeAIBotProfile');
const SFX_ASSETS_DIR = path.resolve(WORKSPACE_ROOT, 'assets', 'sfx');
const SFX_LIBRARY_DIR = path.resolve(WORKSPACE_ROOT, 'sfx-library');
const SFX_LIBRARY_CATALOG_FILE = path.resolve(SFX_LIBRARY_DIR, 'catalog.json');
const BRAND_ASSETS_DIR = path.resolve(WORKSPACE_ROOT, 'brand-assets');
const BRAND_MUSIC_DIR = path.resolve(BRAND_ASSETS_DIR, 'music');
const BRAND_CACHE_DIR = path.resolve(BRAND_ASSETS_DIR, 'cache');
const BRAND_CONFIG_FILE = path.resolve(BRAND_ASSETS_DIR, 'brand_config.json');
const RENDER_V2_SCRIPT = path.resolve(WORKSPACE_ROOT, 'render-engine', 'render_v2.py');
const PEXELS_BROWSER_SCRIPT = path.resolve(__dirname, 'scripts', 'pexels_browser.py');
const LOCAL_LIBRARY_JSON = path.resolve(WORKSPACE_ROOT, 'media-library', 'local_library.json');
const STUDIO_DEFAULTS_FILE = path.resolve(__dirname, 'studio-defaults.json');
const API_KEYS_FILE = path.resolve(WORKSPACE_ROOT, 'media-library', 'api_keys.txt');
export const GEMINI_MODEL_FAILOVER_CHAIN = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
] as const;

const DEEPGRAM_LISTEN_BASE_URL = 'https://api.deepgram.com/v1/listen';
const ALLOWED_DEEPGRAM_MODELS = new Set(['nova-3', 'nova-2']);
const WIKIMEDIA_USER_AGENT =
  'BelgeselStudyosu/2.0 (https://github.com/belgesel-studyosu; local documentary editor)';

const PROJECT_MEDIA_SUBDIRS = [
  'media/stock',
  'media/images',
  'media/ai_video',
  'media/motion',
  'output',
] as const;

const MEDIA_MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.m4v': 'video/x-m4v',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
};

const AUDIO_MIME_BY_EXT: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

function runPythonScript(
  scriptPath: string,
  args: string[],
  timeoutMs = 10 * 60 * 1000,
  options?: { signal?: AbortSignal }
): Promise<{ code: number; stdout: string; stderr: string }> {
  const candidates: Array<{ cmd: string; fullArgs: string[] }> =
    process.platform === 'win32'
      ? [
          { cmd: 'python', fullArgs: [scriptPath, ...args] },
          { cmd: 'py', fullArgs: ['-3', scriptPath, ...args] },
        ]
      : [
          { cmd: 'python3', fullArgs: [scriptPath, ...args] },
          { cmd: 'python', fullArgs: [scriptPath, ...args] },
        ];

  const signal = options?.signal;

  const attempt = (idx: number): Promise<{ code: number; stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        const abortErr = new Error('Python betiği iptal edildi.');
        abortErr.name = 'AbortError';
        reject(abortErr);
        return;
      }
      const { cmd, fullArgs } = candidates[idx];
      let child;
      try {
        child = spawn(cmd, fullArgs, {
          cwd: path.dirname(scriptPath),
          env: {
            ...process.env,
            PYTHONIOENCODING: 'utf-8',
            PYTHONUTF8: '1',
          },
          windowsHide: true,
        });
      } catch (err) {
        if (idx + 1 < candidates.length) {
          void attempt(idx + 1).then(resolve, reject);
          return;
        }
        reject(err);
        return;
      }

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let settled = false;

      const killChildTree = () => {
        try {
          if (process.platform === 'win32' && child.pid) {
            spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
              windowsHide: true,
              stdio: 'ignore',
            });
          } else {
            child.kill('SIGKILL');
          }
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        killChildTree();
        const abortErr = new Error('Python betiği iptal edildi.');
        abortErr.name = 'AbortError';
        reject(abortErr);
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const cleanupListeners = () => {
        clearTimeout(timer);
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        killChildTree();
        reject(new Error(`Python betiği zaman aşımına uğradı (${Math.round(timeoutMs / 1000)} sn).`));
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

      child.on('error', (err: NodeJS.ErrnoException) => {
        if (settled) return;
        cleanupListeners();
        if (err?.code === 'ENOENT' && idx + 1 < candidates.length) {
          settled = true;
          void attempt(idx + 1).then(resolve, reject);
          return;
        }
        settled = true;
        reject(err);
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        resolve({
          code: typeof code === 'number' ? code : 1,
          stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
          stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        });
      });
    });

  return attempt(0);
}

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

function sanitizeProjectSlug(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .split('')
    .map((ch) => TR_CHAR_MAP[ch] ?? ch)
    .join('')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64);

  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) {
    return `belgesel_${Date.now()}`;
  }
  return cleaned;
}

function isValidProjectSlug(slug: string): boolean {
  return /^[a-z0-9_][a-z0-9_-]{0,63}$/.test(slug) && !slug.includes('..');
}

function resolveSafePathWithin(rootDir: string, ...segments: string[]): string | null {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...segments);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === '') return resolvedTarget;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolvedTarget;
}

async function ensureProjectStructure(projectSlug: string): Promise<{
  projectDir: string;
  created: boolean;
}> {
  if (!isValidProjectSlug(projectSlug)) {
    throw new Error('Geçersiz proje adı (slug).');
  }
  const projectDir = resolveSafePathWithin(PROJECTS_ROOT, projectSlug);
  if (!projectDir) {
    throw new Error('Güvenli olmayan proje klasör yolu.');
  }

  let created = false;
  try {
    await fsp.access(projectDir);
  } catch {
    created = true;
  }

  await fsp.mkdir(projectDir, { recursive: true });
  for (const sub of PROJECT_MEDIA_SUBDIRS) {
    const subPath = resolveSafePathWithin(projectDir, sub);
    if (subPath) {
      await fsp.mkdir(subPath, { recursive: true });
    }
  }

  return { projectDir, created };
}

export async function resetProjectPlanAndMediaOnDisk(
  rawSlug: string,
  projectsRootOverride?: string,
  options?: {
    backupAiImagesToLibrary?: boolean;
    libraryRootOverride?: string;
    localLibraryJsonPath?: string;
  }
): Promise<{
  ok: true;
  projectSlug: string;
  existed: boolean;
  deletedFilesCount: number;
  removedTimelineJson: boolean;
  projectPath: string;
  backedUpAiImages: number;
  skippedDuplicateAiImages: number;
  backupDir?: string;
  preservedAudioFiles: string[];
}> {
  const cleanSlug = String(rawSlug || '').trim();
  if (!cleanSlug || !isValidProjectSlug(cleanSlug)) {
    const err = new Error(
      'Geçersiz proje slug değeri (path traversal engellendi).'
    ) as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }

  const rootDir = path.resolve(projectsRootOverride || PROJECTS_ROOT);
  const projectDir = resolveSafePathWithin(rootDir, cleanSlug);
  if (
    !projectDir ||
    projectDir === rootDir ||
    path.dirname(projectDir) !== rootDir
  ) {
    const err = new Error(
      'Güvenli olmayan proje klasör yolu (path traversal engellendi).'
    ) as Error & { statusCode?: number };
    err.statusCode = 403;
    throw err;
  }

  // Extra belt-and-suspenders guard: NEVER allow touching media-library or yeni_kategoriler
  const normalizedTarget = projectDir.replace(/\\/g, '/').toLowerCase();
  if (
    normalizedTarget.includes('/media-library') ||
    normalizedTarget.includes('/yeni_kategoriler')
  ) {
    const err = new Error('Arşiv klasörleri korunmaktadır ve silinemez.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 403;
    throw err;
  }

  const projectPath = projectsRootOverride
    ? cleanSlug
    : path.relative(WORKSPACE_ROOT, projectDir).replace(/\\/g, '/');

  let projectStat: fs.Stats;
  try {
    projectStat = await fsp.lstat(projectDir);
  } catch {
    return {
      ok: true,
      projectSlug: cleanSlug,
      existed: false,
      deletedFilesCount: 0,
      removedTimelineJson: false,
      projectPath,
      backedUpAiImages: 0,
      skippedDuplicateAiImages: 0,
      preservedAudioFiles: [],
    };
  }
  if (!projectStat.isDirectory() || projectStat.isSymbolicLink()) {
    const err = new Error('Hedef proje yolu geçerli bir klasör değil.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 403;
    throw err;
  }

  let backedUpAiImages = 0;
  let skippedDuplicateAiImages = 0;
  let backupDir: string | undefined;

  // 0) Immediately BEFORE deleting anything, rescue generated AI images into personal archive
  const shouldBackupAi = options?.backupAiImagesToLibrary !== false;
  if (shouldBackupAi) {
    const backupResult = await backupProjectAiImagesToLibrary({
      projectDir,
      projectSlug: cleanSlug,
      libraryRootOverride: options?.libraryRootOverride,
      localLibraryJsonPath: options?.localLibraryJsonPath ?? LOCAL_LIBRARY_JSON,
      fallbackRootDir: path.resolve(WORKSPACE_ROOT, 'media-library'),
    });
    backedUpAiImages = backupResult.backedUpAiImages;
    skippedDuplicateAiImages = backupResult.skippedDuplicateAiImages;
    backupDir = backupResult.backupDir;
  }

  // Guard: collect & explicitly preserve all narrator audio files in the project root
  // (e.g. gobeklitepe_belgeseli.mp3, input.mp3, *.wav, *.m4a, *.flac) — NEVER delete them on reset!
  const PROTECTED_PROJECT_AUDIO_EXTS = new Set([
    '.mp3',
    '.wav',
    '.m4a',
    '.aac',
    '.ogg',
    '.opus',
    '.flac',
    '.aif',
    '.aiff',
  ]);
  const preservedAudioFiles: string[] = [];
  try {
    const rootEntries = await fsp.readdir(projectDir, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (PROTECTED_PROJECT_AUDIO_EXTS.has(ext)) {
        preservedAudioFiles.push(entry.name);
      }
    }
  } catch {
    // ignore readdir failure
  }

  let deletedFilesCount = 0;
  let removedTimelineJson = false;

  // 1) Safely delete ONLY timeline.json inside projects/<slug>/ (never touch project-root audio/transcript files!)
  const timelinePath = resolveSafePathWithin(projectDir, 'timeline.json');
  if (
    timelinePath &&
    path.dirname(timelinePath) === projectDir &&
    path.basename(timelinePath).toLowerCase() === 'timeline.json'
  ) {
    try {
      const tStat = await fsp.lstat(timelinePath);
      if (tStat.isFile() && !tStat.isSymbolicLink()) {
        await fsp.unlink(timelinePath);
        removedTimelineJson = true;
      }
    } catch {
      // timeline.json may not exist yet
    }
  }

  // 2) Safely clear only files/folders inside projects/<slug>/media/ and recreate standard subdirs
  const mediaRoot = resolveSafePathWithin(projectDir, 'media');
  if (mediaRoot && path.dirname(mediaRoot) === projectDir) {
    let mediaStat: fs.Stats | null = null;
    try {
      mediaStat = await fsp.lstat(mediaRoot);
    } catch {
      mediaStat = null;
    }

    if (mediaStat && mediaStat.isDirectory() && !mediaStat.isSymbolicLink()) {
      const clearDirSafely = async (dirPath: string): Promise<void> => {
        const safeCheck = resolveSafePathWithin(mediaRoot, path.relative(mediaRoot, dirPath));
        if (!safeCheck) return;
        const entries = await fsp.readdir(dirPath, { withFileTypes: true });
        for (const entry of entries) {
          const entryPath = resolveSafePathWithin(dirPath, entry.name);
          if (!entryPath) continue;
          const st = await fsp.lstat(entryPath);
          if (st.isSymbolicLink()) {
            await fsp.unlink(entryPath);
            deletedFilesCount += 1;
          } else if (st.isDirectory()) {
            await clearDirSafely(entryPath);
            await fsp.rmdir(entryPath).catch(() => {});
          } else if (st.isFile()) {
            await fsp.unlink(entryPath);
            deletedFilesCount += 1;
          }
        }
      };

      await clearDirSafely(mediaRoot);

      // Recreate clean empty media subdirs for the next fresh plan
      for (const sub of PROJECT_MEDIA_SUBDIRS) {
        if (!sub.startsWith('media/')) continue;
        const subPath = resolveSafePathWithin(projectDir, sub);
        if (subPath) {
          await fsp.mkdir(subPath, { recursive: true });
        }
      }
    }
  }

  return {
    ok: true,
    projectSlug: cleanSlug,
    existed: true,
    deletedFilesCount,
    removedTimelineJson,
    projectPath,
    backedUpAiImages,
    skippedDuplicateAiImages,
    preservedAudioFiles,
    ...(backupDir ? { backupDir } : {}),
  };
}

function resolvePexelsKey(req: Request): string {
  const headerKey = req.header('x-pexels-key')?.trim();
  if (headerKey) return headerKey;
  const envKey = process.env.PEXELS_API_KEY?.trim();
  if (envKey && envKey !== 'MY_PEXELS_API_KEY') return envKey;
  return '';
}

function resolvePixabayKey(req: Request): string {
  const headerKey = req.header('x-pixabay-key')?.trim();
  if (headerKey) return headerKey;
  const envKey = process.env.PIXABAY_API_KEY?.trim();
  if (envKey && envKey !== 'MY_PIXABAY_API_KEY') return envKey;
  return '';
}

export type StockSource = 'local' | 'pexels' | 'pixabay' | 'wikimedia';
export type StockMediaKind = 'video' | 'image';

export interface LocalLibraryRecord {
  id: string;
  filePath: string;
  filename: string;
  mediaKind: StockMediaKind;
  width: number;
  height: number;
  orientation: 'landscape' | 'portrait' | 'square';
  durationSec?: number;
  cleanName: string;
  titleTr: string;
  category: string;
  era: string;
  originGuess: string;
  tagsEn: string[];
  tagsTr: string[];
  descriptionTr: string;
  qualityDecision?: 'keep' | 'review' | 'reject' | '';
}

export function isQuarantinedArchivePath(filePath: string): boolean {
  const normalized = String(filePath || '')
    .replace(/\\/g, '/')
    .toLowerCase();
  if (!normalized) return false;
  return normalized.split('/').some((seg) => seg === '_quarantine_duplicates');
}

export function resolveLocalLibraryQualityDecision(
  obj: Record<string, unknown>
): 'keep' | 'review' | 'reject' | '' {
  const raw = String(
    obj.qualityDecision ??
      obj.quality_decision ??
      obj.qualityVerdict ??
      obj.quality_verdict ??
      ''
  )
    .trim()
    .toLowerCase();
  if (raw === 'keep' || raw === 'review' || raw === 'reject') {
    return raw;
  }
  return '';
}

export function filterActiveLocalLibraryRecords(
  rawList: unknown[],
  options?: { checkFileExists?: boolean }
): LocalLibraryRecord[] {
  const checkFileExists = options?.checkFileExists !== false;
  const active: LocalLibraryRecord[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    if (obj.excluded === true || obj.quarantined === true) continue;

    // Only KEEP (or legacy records with empty qualityDecision/qualityVerdict) are allowed
    const decision = resolveLocalLibraryQualityDecision(obj);
    if (decision === 'reject' || decision === 'review') continue;

    const id = String(obj.id || '').trim();
    const filePath = String(obj.path || obj.filePath || '').trim();
    if (!id || !filePath) continue;
    if (isQuarantinedArchivePath(filePath)) continue;

    if (checkFileExists) {
      try {
        const st = fs.statSync(filePath);
        if (!st.isFile() || st.size <= 0) continue;
      } catch {
        continue;
      }
    }

    const rawKind = String(obj.mediaKind || obj.media_kind || '').trim().toLowerCase();
    const ext = path.extname(filePath).toLowerCase();
    const isVidExt = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v']).has(ext);
    const mediaKind: StockMediaKind =
      rawKind === 'video' ? 'video' : rawKind === 'image' ? 'image' : isVidExt ? 'video' : 'image';

    const width = Math.max(0, Math.round(Number(obj.width) || 0));
    const height = Math.max(0, Math.round(Number(obj.height) || 0));
    const rawOrient = String(obj.orientation || '').trim().toLowerCase();
    const orientation: 'landscape' | 'portrait' | 'square' =
      rawOrient === 'landscape' || rawOrient === 'portrait' || rawOrient === 'square'
        ? rawOrient
        : width > 0 && height > 0
          ? width / height > 1.05
            ? 'landscape'
            : width / height < 0.95
              ? 'portrait'
              : 'square'
          : 'landscape';

    const rawDur = obj.durationSec ?? obj.duration ?? obj.duration_sec;
    const durVal = Number(rawDur);
    const durationSec = Number.isFinite(durVal) && durVal > 0 ? durVal : undefined;

    const toStrList = (v: unknown): string[] =>
      Array.isArray(v)
        ? v.map((x) => String(x || '').trim()).filter(Boolean)
        : typeof v === 'string'
          ? v
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean)
          : [];

    active.push({
      id,
      filePath,
      filename: String(obj.filename || path.basename(filePath)),
      mediaKind,
      width,
      height,
      orientation,
      durationSec,
      cleanName: String(obj.cleanName || obj.clean_name || path.basename(filePath, ext)),
      titleTr: String(obj.titleTr || obj.title_tr || obj.cleanName || path.basename(filePath, ext)),
      category: String(obj.category || 'Diger'),
      era: String(obj.era || ''),
      originGuess: String(obj.originGuess || obj.origin_guess || 'real'),
      tagsEn: toStrList(obj.tagsEn ?? obj.tags_en),
      tagsTr: toStrList(obj.tagsTr ?? obj.tags_tr),
      descriptionTr: String(obj.descriptionTr || obj.description_tr || ''),
      qualityDecision: decision,
    });
  }
  return active;
}

const SEARCH_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'into',
  'over',
  'under',
  'near',
  'this',
  'that',
  'bir',
  'ile',
  'icin',
  'veya',
  'gibi',
  'olan',
]);

function normalizeSearchText(raw: string): string {
  return String(raw || '')
    .split('')
    .map((ch) => TR_CHAR_MAP[ch] ?? ch)
    .join('')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeSearchQuery(raw: string): string[] {
  const norm = normalizeSearchText(raw);
  if (!norm) return [];
  const rawTokens = norm.split(' ').filter((t) => t.length >= 2 && !SEARCH_STOPWORDS.has(t));
  return Array.from(new Set(rawTokens));
}

export function readActiveLocalLibrary(
  libraryJsonPath = LOCAL_LIBRARY_JSON,
  options?: { checkFileExists?: boolean }
): { exists: boolean; items: LocalLibraryRecord[] } {
  if (!fs.existsSync(libraryJsonPath)) {
    return { exists: false, items: [] };
  }
  try {
    const raw = fs.readFileSync(libraryJsonPath, 'utf-8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return { exists: true, items: [] };
    const parsed = JSON.parse(raw) as { items?: unknown };
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray(parsed.items)
        ? parsed.items
        : [];

    const active = filterActiveLocalLibraryRecords(rawList, options);
    return { exists: true, items: active };
  } catch (err) {
    console.warn(
      '[local-library] local_library.json okunamadı (boş liste dönülüyor):',
      err instanceof Error ? err.message : err
    );
    return { exists: true, items: [] };
  }
}

const GENERIC_LOCAL_LIBRARY_TOKENS = new Set([
  'ancient',
  'stone',
  'temple',
  'history',
  'historical',
  'old',
  'people',
  'dark',
  'light',
  'ruins',
  'ruin',
  'building',
  'architecture',
  'antique',
  'vintage',
  'human',
  'man',
  'woman',
  'scene',
  'view',
  'landscape',
  'nature',
  'city',
  'world',
  'time',
  'era',
  'century',
  'past',
  'antiquity',
  'heritage',
  'culture',
  'cultural',
  'traditional',
  'classic',
  'classical',
  'antik',
  'tas',
  'tapinak',
  'tarih',
  'tarihi',
  'eski',
  'insan',
  'karanlik',
  'isik',
]);

function scoreLocalLibraryRecord(
  item: LocalLibraryRecord,
  normalizedQuery: string,
  tokens: string[]
): {
  score: number;
  matchedTokenCount: number;
  specificMatchedCount: number;
  genericMatchedCount: number;
  exactPhraseMatch: boolean;
} {
  if (tokens.length === 0 && !normalizedQuery) {
    return {
      score: 0,
      matchedTokenCount: 0,
      specificMatchedCount: 0,
      genericMatchedCount: 0,
      exactPhraseMatch: false,
    };
  }

  const tagsEnNorm = item.tagsEn.map(normalizeSearchText);
  const tagsTrNorm = item.tagsTr.map(normalizeSearchText);
  const titleNorm = normalizeSearchText(item.titleTr);
  const cleanNorm = normalizeSearchText(item.cleanName.replace(/_/g, ' '));
  const catNorm = normalizeSearchText(item.category.replace(/_/g, ' '));
  const eraNorm = normalizeSearchText(item.era);
  const descNorm = normalizeSearchText(item.descriptionTr);
  const combined = `${tagsEnNorm.join(' ')} ${tagsTrNorm.join(' ')} ${titleNorm} ${cleanNorm} ${catNorm} ${eraNorm} ${descNorm}`;

  let score = 0;
  let matchedTokenCount = 0;
  let specificMatchedCount = 0;
  let genericMatchedCount = 0;
  let exactPhraseMatch = false;

  if (normalizedQuery.length >= 4 && normalizedQuery.includes(' ') && combined.includes(normalizedQuery)) {
    score += 22;
    exactPhraseMatch = true;
  }

  for (const tok of tokens) {
    const isGeneric = GENERIC_LOCAL_LIBRARY_TOKENS.has(tok);
    const weight = isGeneric ? 0.35 : 1.0;
    let tokScore = 0;

    if (tagsEnNorm.some((t) => t === tok)) {
      tokScore += 14;
    } else if (tagsEnNorm.some((t) => t.includes(tok))) {
      tokScore += 8;
    }

    if (tagsTrNorm.some((t) => t === tok)) {
      tokScore += 14;
    } else if (tagsTrNorm.some((t) => t.includes(tok))) {
      tokScore += 8;
    }

    if (titleNorm.includes(tok)) {
      tokScore += 10;
    }
    if (cleanNorm.includes(tok)) {
      tokScore += 10;
    }
    if (catNorm.includes(tok) || eraNorm.includes(tok)) {
      tokScore += 7;
    }
    if (descNorm.includes(tok)) {
      tokScore += 5;
    }

    if (tokScore > 0) {
      score += Math.round(tokScore * weight);
      matchedTokenCount += 1;
      if (isGeneric) genericMatchedCount += 1;
      else specificMatchedCount += 1;
    }
  }

  if (score > 0) {
    if (item.width >= 1920) score += 3;
    else if (item.width >= 1280) score += 1;
  }

  return { score, matchedTokenCount, specificMatchedCount, genericMatchedCount, exactPhraseMatch };
}

export function localLibraryRecordToStockCandidate(item: LocalLibraryRecord): StockMediaCandidate {
  const fileUrl = `/api/local-library/file/${encodeURIComponent(item.id)}`;
  const authorParts = [item.category.replace(/_/g, ' '), item.era].filter(
    (p) => p && p.toLowerCase() !== 'belirsiz'
  );
  return {
    id: item.id,
    source: 'local',
    mediaKind: item.mediaKind,
    title: item.titleTr || item.cleanName || item.filename,
    thumbnailUrl: fileUrl,
    previewUrl: fileUrl,
    downloadUrl: `local://${item.id}`,
    width: item.width || 1920,
    height: item.height || 1080,
    ...(typeof item.durationSec === 'number' ? { durationSec: item.durationSec } : {}),
    author: authorParts.join(' · ') || 'Kişisel Arşiv',
    license: 'Kişisel Arşiv',
  };
}

export function searchLocalLibraryCandidates(params: {
  mediaKind: StockMediaKind;
  query: string;
  limit: number;
  strictAutoMatch?: boolean;
  itemsOverride?: LocalLibraryRecord[];
}): StockMediaCandidate[] {
  const { mediaKind, query, limit, strictAutoMatch = false, itemsOverride } = params;
  const items = itemsOverride ?? readActiveLocalLibrary().items;
  if (items.length === 0) return [];

  const normalizedQuery = normalizeSearchText(query);
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0 && !normalizedQuery) return [];

  const querySpecificTokens = tokens.filter((t) => !GENERIC_LOCAL_LIBRARY_TOKENS.has(t));

  const scored: Array<{ item: LocalLibraryRecord; score: number }> = [];
  for (const item of items) {
    if (item.qualityDecision === 'reject' || item.qualityDecision === 'review') continue;
    if (isQuarantinedArchivePath(item.filePath)) continue;
    if (item.mediaKind !== mediaKind) continue;
    const isLandscape =
      item.orientation === 'landscape' || (item.width > 0 && item.height > 0 && item.width >= item.height);
    if (!isLandscape) continue;

    const { score, matchedTokenCount, specificMatchedCount, exactPhraseMatch } =
      scoreLocalLibraryRecord(item, normalizedQuery, tokens);
    if (score <= 0) continue;

    // Never match unrelated clips solely on a single generic word like "ancient", "stone", "temple", "history"
    if (querySpecificTokens.length > 0 && specificMatchedCount === 0) {
      continue;
    }
    if (!exactPhraseMatch && matchedTokenCount < 2 && !(tokens.length === 1 && specificMatchedCount === 1 && score >= 16)) {
      continue;
    }

    if (strictAutoMatch) {
      const strongSpecific = specificMatchedCount >= 2 && score >= 20;
      const strongHybrid = specificMatchedCount >= 1 && matchedTokenCount >= 2 && score >= 24;
      const strongPhrase = exactPhraseMatch && (specificMatchedCount >= 1 || querySpecificTokens.length === 0) && score >= 26;
      if (!strongSpecific && !strongHybrid && !strongPhrase) continue;
    } else {
      // Even in interactive search drawer, filter out weak generic-only noise
      const okInteractive =
        exactPhraseMatch ||
        specificMatchedCount >= 2 ||
        (specificMatchedCount >= 1 && matchedTokenCount >= 2 && score >= 16) ||
        (tokens.length === 1 && specificMatchedCount === 1 && score >= 16);
      if (!okInteractive) continue;
    }

    scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score);

  return scored.slice(0, Math.max(1, limit)).map(({ item }) => localLibraryRecordToStockCandidate(item));
}

export const ARCHIVE_CLUSTER_MAX_USES_PER_DOC = 1;

const ARCHIVE_CLUSTER_GENERIC_TOKENS = new Set([
  'pexels', 'pixabay', 'wikimedia', 'commons', 'stock', 'video', 'photo', 'image', 'img', 'vid', 'clip', 'mov', 'dsc',
  'mp4', 'jpg', 'jpeg', 'png', 'webp', 'copy', 'final', 'edit', 'v1', 'v2', 'v3', 'hd', 'uhd', '4k', '1080p', 'full',
  'tarih', 'tarihi', 'antik', 'eski', 'sahne', 'gorsel', 'fotograf', 'belgesel', 'alan', 'bolge', 'yer', 'manzara',
  'ancient', 'historic', 'historical', 'scene', 'view', 'wide', 'shot', 'close', 'closeup', 'detail', 'light', 'dark',
  'sunset', 'sunrise', 'night', 'day', 'landscape', 'outdoor', 'indoor', 'old', 'vintage', 'traditional', 'classic',
  'people', 'person', 'human', 'insan', 'kisi', 'adam', 'kadin', 'with', 'from', 'that', 'this', 'into', 'over', 'near',
  'veya', 'icin', 'olan', 'olarak', 'gibi', 'daha', 'cok', 'bir', 'iki', 'uc', 'ile', 'ama', 'fakat', 'ancak',
]);

export interface ArchiveVisualClusterSignature {
  seriesKey: string;
  rootTokens: string[];
}

function foldArchiveRootToken(raw: string): string {
  const folded = raw
    .toLocaleLowerCase('tr-TR')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[^a-z0-9]/g, '');
  if (folded.length < 4 || /^\d+$/.test(folded)) return '';
  if (ARCHIVE_CLUSTER_GENERIC_TOKENS.has(folded)) return '';
  // Light Turkish/English root stemmer (keeps first 6 chars for >= 7 char words to group declensions/plurals)
  return folded.length >= 7 ? folded.slice(0, 6) : folded;
}

/**
 * Extracts a deterministic visual-series key and normalized subject root tokens for a local archive record
 * so multiple variants from the same photo/video series (e.g. 5 shots of the same elderly bookbinder or
 * modern Italian street) cannot repeat across a documentary.
 */
export function extractArchiveVisualClusterSignature(
  item: Pick<
    LocalLibraryRecord,
    'filename' | 'cleanName' | 'titleTr' | 'descriptionTr' | 'tagsTr' | 'tagsEn' | 'category'
  >
): ArchiveVisualClusterSignature {
  const rawBase = String(item.cleanName || item.filename || '')
    .replace(/\.[^.]+$/, '')
    .replace(/(?:[_\-\s]+(?:v|ver|var|part|pt|clip|shot|angle|alt|copy|take|frame|img|vid|no)?\d+)+$/i, '')
    .replace(/\b\d+\b/g, ' ');

  const seriesTokens = rawBase
    .split(/[^A-Za-z0-9çğıöşüÇĞİÖŞÜ]+/)
    .map((t) => foldArchiveRootToken(t))
    .filter(Boolean);

  const uniqueSeriesTokens = Array.from(new Set(seriesTokens));
  const seriesKey =
    uniqueSeriesTokens.length >= 2
      ? uniqueSeriesTokens.slice(0, 4).join('_')
      : uniqueSeriesTokens.length === 1 && uniqueSeriesTokens[0].length >= 6
        ? uniqueSeriesTokens[0]
        : '';

  const subjectRaw = [
    item.titleTr || '',
    rawBase,
    ...(Array.isArray(item.tagsTr) ? item.tagsTr.slice(0, 6) : []),
    ...(Array.isArray(item.tagsEn) ? item.tagsEn.slice(0, 6) : []),
    String(item.descriptionTr || '').slice(0, 140),
  ].join(' ');

  const rootSet = new Set<string>();
  for (const rawTok of subjectRaw.split(/[^A-Za-z0-9çğıöşüÇĞİÖŞÜ]+/)) {
    const stem = foldArchiveRootToken(rawTok);
    if (stem) rootSet.add(stem);
    if (rootSet.size >= 14) break;
  }

  return {
    seriesKey,
    rootTokens: Array.from(rootSet),
  };
}

export interface ArchiveVisualClusterTracker {
  maxPerCluster: number;
  isBlocked: (item: LocalLibraryRecord) => boolean;
  markUsed: (item: LocalLibraryRecord) => void;
  getUsedCountForSeries: (seriesKey: string) => number;
}

export function createArchiveClusterTracker(
  maxPerCluster: number = ARCHIVE_CLUSTER_MAX_USES_PER_DOC
): ArchiveVisualClusterTracker {
  const limit = Math.max(1, Math.min(3, Math.round(maxPerCluster || 1)));
  const usedIds = new Set<string>();
  const seriesCounts = new Map<string, number>();
  const usedEntries: Array<{ id: string; seriesKey: string; roots: Set<string> }> = [];

  const isSimilarRootSet = (a: Set<string>, b: Set<string>): boolean => {
    if (a.size === 0 || b.size === 0) return false;
    let overlap = 0;
    for (const tok of a) {
      if (b.has(tok)) overlap += 1;
    }
    if (overlap < 2) return false;
    const minSize = Math.min(a.size, b.size);
    const unionSize = a.size + b.size - overlap;
    const jaccard = unionSize > 0 ? overlap / unionSize : 0;
    if (jaccard >= 0.45) return true;
    if (minSize <= 4 && overlap >= 2) return true;
    if (overlap >= 3 && overlap / minSize >= 0.55) return true;
    return false;
  };

  return {
    maxPerCluster: limit,
    isBlocked(item: LocalLibraryRecord): boolean {
      if (!item || usedIds.has(item.id)) return true;
      const sig = extractArchiveVisualClusterSignature(item);
      if (sig.seriesKey && (seriesCounts.get(sig.seriesKey) || 0) >= limit) {
        return true;
      }
      if (sig.rootTokens.length >= 2 && usedEntries.length > 0) {
        const candRoots = new Set(sig.rootTokens);
        let similarHits = 0;
        for (const prev of usedEntries) {
          if (isSimilarRootSet(candRoots, prev.roots)) {
            similarHits += 1;
            if (similarHits >= limit) return true;
          }
        }
      }
      return false;
    },
    markUsed(item: LocalLibraryRecord): void {
      if (!item || usedIds.has(item.id)) return;
      usedIds.add(item.id);
      const sig = extractArchiveVisualClusterSignature(item);
      if (sig.seriesKey) {
        seriesCounts.set(sig.seriesKey, (seriesCounts.get(sig.seriesKey) || 0) + 1);
      }
      usedEntries.push({
        id: item.id,
        seriesKey: sig.seriesKey,
        roots: new Set(sig.rootTokens),
      });
    },
    getUsedCountForSeries(seriesKey: string): number {
      return seriesKey ? seriesCounts.get(seriesKey) || 0 : 0;
    },
  };
}

// ---------------------------------------------------------------------------
// v4.0-A: Global Media Uniqueness Lock (0 Duplicates / Documentary) & Curator Hard-Reject Rules
// ---------------------------------------------------------------------------

const GENERIC_SCENE_OUTPUT_BASENAME_RE =
  /^\d{1,3}_(?:stock|local|pexels|pixabay|wikimedia|motion|living|ai|scene|clip)(?:_[a-z0-9]+)?\.[a-z0-9]{2,5}$/i;

export function extractMediaUniquenessKeys(input: {
  id?: string;
  source?: string;
  downloadUrl?: string;
  filePath?: string;
  filename?: string;
  relativePath?: string;
  cleanName?: string;
}): string[] {
  const keys = new Set<string>();
  const rawId = String(input.id || '').trim();
  const rawSource = String(input.source || '').trim().toLowerCase();
  const rawUrl = String(input.downloadUrl || '').trim();
  const rawPath = String(input.filePath || input.relativePath || '').trim();
  const rawFilename = String(input.filename || '').trim();
  const rawCleanName = String(input.cleanName || '').trim();

  if (rawId) {
    if (rawSource) keys.add(`id:${rawSource}:${rawId.toLowerCase()}`);
    keys.add(`rawid:${rawId.toLowerCase()}`);
  }

  // Extract canonical Pexels / Pixabay numeric IDs across different CDN URLs or ID formats
  const inspectForStockId = [rawId, rawUrl, rawPath, rawFilename].filter(Boolean);
  for (const s of inspectForStockId) {
    const pexMatch =
      s.match(/pexels(?:[_-]?[vi])?[_:-](\d{4,12})/i) ||
      s.match(/pexels\.com\/(?:video|photo)\/[^/?#]*?-(\d{4,12})/i) ||
      s.match(/videos\.pexels\.com\/video-files\/(\d{4,12})\//i) ||
      s.match(/images\.pexels\.com\/photos\/(\d{4,12})\//i);
    if (pexMatch) {
      keys.add(`pexels_id:${pexMatch[1]}`);
    }
    const pixMatch =
      s.match(/pixabay(?:[_-]?[vi])?[_:-](\d{4,12})/i) ||
      s.match(/pixabay\.com\/(?:videos|photos|illustrations)\/[^/?#]*?-(\d{4,12})/i);
    if (pixMatch) {
      keys.add(`pixabay_id:${pixMatch[1]}`);
    }
  }

  if (rawUrl) {
    const lowerUrl = rawUrl.toLowerCase();
    keys.add(`url:${lowerUrl}`);
    const noQuery = lowerUrl.split('?')[0];
    if (noQuery && noQuery !== lowerUrl) {
      keys.add(`url:${noQuery}`);
    }
    if (lowerUrl.startsWith('local://')) {
      const localId = lowerUrl.slice('local://'.length).trim();
      if (localId) {
        keys.add(`id:local:${localId}`);
        keys.add(`rawid:${localId}`);
      }
    }
  }

  if (rawPath) {
    const normPath = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    if (normPath) keys.add(`path:${normPath}`);
    const base = path.posix.basename(normPath);
    if (base && !GENERIC_SCENE_OUTPUT_BASENAME_RE.test(base)) {
      keys.add(`file:${base}`);
    }
  }

  if (rawFilename) {
    const normFn = path.posix.basename(rawFilename.replace(/\\/g, '/')).toLowerCase();
    if (normFn && !GENERIC_SCENE_OUTPUT_BASENAME_RE.test(normFn)) {
      keys.add(`file:${normFn}`);
    }
  }

  if (rawCleanName && rawCleanName.length >= 6 && !/^\d{1,3}_/.test(rawCleanName)) {
    keys.add(`clean:${rawCleanName.toLowerCase()}`);
  }

  return Array.from(keys);
}

export function isMediaAlreadyUsed(
  usedMediaKeys: Set<string>,
  input: Parameters<typeof extractMediaUniquenessKeys>[0]
): boolean {
  if (!usedMediaKeys || usedMediaKeys.size === 0) return false;
  const keys = extractMediaUniquenessKeys(input);
  return keys.some((k) => usedMediaKeys.has(k));
}

export function markMediaAsUsed(
  usedMediaKeys: Set<string>,
  input: Parameters<typeof extractMediaUniquenessKeys>[0]
): string[] {
  const keys = extractMediaUniquenessKeys(input);
  for (const k of keys) {
    usedMediaKeys.add(k);
  }
  return keys;
}

export function seedUsedMediaKeysFromScenes(
  usedMediaKeys: Set<string>,
  scenes: Array<Record<string, unknown>>
): void {
  if (!Array.isArray(scenes)) return;
  for (const sc of scenes) {
    if (!sc || typeof sc !== 'object') continue;
    const filename = typeof sc.filename === 'string' ? sc.filename.trim() : '';
    if (filename) markMediaAsUsed(usedMediaKeys, { relativePath: filename });

    const clips = Array.isArray(sc.videoClips) ? sc.videoClips : [];
    for (const cl of clips) {
      if (cl && typeof cl === 'object') {
        const clObj = cl as Record<string, unknown>;
        if (typeof clObj.path === 'string' && clObj.path.trim()) {
          markMediaAsUsed(usedMediaKeys, { relativePath: clObj.path.trim() });
        }
        if (typeof clObj.sourceId === 'string' && clObj.sourceId.trim()) {
          markMediaAsUsed(usedMediaKeys, {
            id: clObj.sourceId.trim(),
            source: typeof clObj.source === 'string' ? clObj.source : undefined,
          });
        }
      }
    }

    const candsUsed = Array.isArray(sc.candidatesUsed) ? sc.candidatesUsed : [];
    for (const cu of candsUsed) {
      if (cu && typeof cu === 'object') {
        const cuObj = cu as Record<string, unknown>;
        markMediaAsUsed(usedMediaKeys, {
          id: typeof cuObj.id === 'string' ? cuObj.id : undefined,
          source: typeof cuObj.source === 'string' ? cuObj.source : undefined,
        });
      }
    }

    const ms = sc.motionSpec && typeof sc.motionSpec === 'object' ? (sc.motionSpec as Record<string, unknown>) : null;
    const msData = ms && ms.data && typeof ms.data === 'object' ? (ms.data as Record<string, unknown>) : null;
    if (msData) {
      for (const k of ['imagePath', 'backgroundImage', 'leftImagePath', 'rightImagePath']) {
        const v = msData[k];
        if (typeof v === 'string' && v.trim()) {
          markMediaAsUsed(usedMediaKeys, { relativePath: v.trim() });
        }
      }
    }
  }
}

const CURATOR_ENGLISH_ARCHIVE_TEXT_RE =
  /\b(?:archival\s+record|fig\.?\s*\d+|museum\s+plaque|labeled\s+diagram|infographic|newspaper\s+headline|book\s+page\s+with\s+text|poster\s+text|watermark(?:ed)?|text\s+overlay|english\s+diagram)\b/i;

const CURATOR_MODERN_ANACHRONISM_RE =
  /\b(?:jeans|kot\s+pantolon|business\s+suit|tak[ıi]m\s+elbise|tuxedo|modern\s+(?:city|street|clothes|clothing|outfit|fashion|car|building|urban|people|tourist)|skyscraper|g[öo]kdelen|laundry|[cç]ama[sş][ıi]r\s+as[ıi]l[ıi]|vespa|scooter|smartphone|laptop|headphones|sneakers|asphalt\s+road|traffic\s+light|neon\s+sign)\b/i;

const CURATOR_HISTORICAL_SCENE_RE =
  /(?:m\.?\s*[öo]\.?|\bbce\b|\bbc\b|y[ıi]l\s*[öo]nce|neolitik|neolithic|g[öo]beklitepe|antik|ancient|mezopotamya|mesopotamia|osmanl[ıi]|ottoman|orta[cç]a[gğ]|medieval|bizans|byzantine|roma|roman|yunan|greek|s[üu]mer|babil|m[ıi]s[ıi]r|hitit|asur|\b[1-9]\.\s*(?:y[üu]zy[ıi]l|yy)|1[0-8]\.\s*(?:y[üu]zy[ıi]l|yy)|prehistoric|paleolitik|kalkolitik|tun[cç]\s+[cç]a[gğ][ıi])/i;

const CURATOR_NEOLITHIC_SCENE_RE =
  /(?:neolitik|neolithic|g[öo]beklitepe|karahantepe|ta[sş]\s+tepe|m\.?\s*[öo]\.?\s*(?:[6-9]\d{3}|1[0-2]\d{3})|avc[ıi][\s-]toplay[ıi]c[ıi]|hunter[\s-]gatherer|paleolitik|buzul\s+[cç]a[gğ][ıi])/i;

const CURATOR_WRONG_CIV_FOR_NEOLITHIC_RE =
  /\b(?:minotaur|bull[\s-]?headed|toga|togal[ıi]|roman\s+(?:ritual|senate|amphitheater|colosseum|legion|emperor|statue)|greek\s+(?:toga|temple|parthenon|statue|ritual)|pharaoh|firavun|egyptian\s+(?:god|pyramid|sphinx|pharaoh|statue)|babylonian\s+(?:bull|gate|statue)|ishtar\s+gate|gladiator|knight|crusader|viking)\b/i;

/**
 * v4.0-A Deterministic Curator Hard-Reject Guard (0 score / HARD REJECT):
 * - English archival text/labels/diagrams (`ARCHIVAL RECORD`, `Fig. 1`, `museum plaque`, etc.)
 * - Modern city/street/laundry/jeans/business suit/modern clothes in historical scenes
 * - Era/civilization mismatch (e.g., Egyptian/Babylonian bull-headed Minotaur or Ancient Roman/Greek toga ritual in Neolithic/Göbeklitepe)
 */
export function isCandidateHardRejectedByCuratorRules(params: {
  candidateText: string;
  sceneEra?: string;
  sceneTitle?: string;
  sceneExcerpt?: string;
}): { rejected: boolean; reason: string } {
  const candText = String(params.candidateText || '').trim();
  if (!candText) return { rejected: false, reason: '' };

  if (CURATOR_ENGLISH_ARCHIVE_TEXT_RE.test(candText)) {
    return {
      rejected: true,
      reason: 'İngilizce metinli/etiketli arşiv belgesi veya müze plaketi (0 puan / KESİN RED).',
    };
  }

  const sceneCtx = `${params.sceneEra || ''} ${params.sceneTitle || ''} ${params.sceneExcerpt || ''}`.trim();
  const isHistorical = CURATOR_HISTORICAL_SCENE_RE.test(sceneCtx);
  const sceneExplicitlyModern = /(?:g[üu]n[üu]m[üu]z|modern\s+d[üu]nya|21\.\s*y[üu]zy[ıi]l|bug[üu]nk[üu]\s+[sş]ehir)/i.test(
    `${params.sceneEra || ''} ${params.sceneTitle || ''}`
  );

  if (isHistorical && !sceneExplicitlyModern && CURATOR_MODERN_ANACHRONISM_RE.test(candText)) {
    return {
      rejected: true,
      reason: 'Tarihî sahnede modern şehir/sokak/çamaşır/kot/takım elbise anakronizmi (0 puan / KESİN RED).',
    };
  }

  const isNeolithic = CURATOR_NEOLITHIC_SCENE_RE.test(sceneCtx);
  const sceneMentionsOtherCiv = /(?:m[ıi]s[ıi]r|egypt|babil|babylon|roma|roman|yunan|greek|minotaur|firavun)/i.test(sceneCtx);
  if (isNeolithic && !sceneMentionsOtherCiv && CURATOR_WRONG_CIV_FOR_NEOLITHIC_RE.test(candText)) {
    return {
      rejected: true,
      reason: 'Neolitik/Göbeklitepe sahnesiyle uyumsuz dönem/uygarlık (Minotaur/Roma-Yunan toga/Mısır-Babil — 0 puan / KESİN RED).',
    };
  }

  return { rejected: false, reason: '' };
}

/**
 * Collects the closest 12–15 KEEP local archive candidates for a single scene so the AI Archive Curator
 * can judge semantic, thematic, and historical era compatibility.
 */
export function collectLocalArchiveShortlistForCurator(params: {
  items: LocalLibraryRecord[];
  mediaKind: StockMediaKind;
  queries: string[];
  title: string;
  era?: string;
  matchedExcerpt?: string;
  imagePrompt?: string;
  excludeIds?: Set<string>;
  usedMediaKeys?: Set<string>;
  clusterTracker?: ArchiveVisualClusterTracker;
  limit?: number;
}): LocalLibraryRecord[] {
  const {
    items,
    mediaKind,
    queries,
    title,
    era = '',
    matchedExcerpt = '',
    imagePrompt = '',
    excludeIds,
    usedMediaKeys,
    clusterTracker,
    limit = 14,
  } = params;

  const eligible = items.filter((item) => {
    if (item.qualityDecision === 'reject' || item.qualityDecision === 'review') return false;
    if (isQuarantinedArchivePath(item.filePath)) return false;
    if (item.mediaKind !== mediaKind) return false;
    if (excludeIds && excludeIds.has(item.id)) return false;
    if (
      usedMediaKeys &&
      isMediaAlreadyUsed(usedMediaKeys, {
        id: item.id,
        source: 'local',
        filePath: item.filePath,
        filename: item.filename,
        cleanName: item.cleanName,
      })
    ) {
      return false;
    }
    if (clusterTracker && clusterTracker.isBlocked(item)) return false;
    const candMetaText = [
      item.titleTr,
      item.cleanName,
      item.filename,
      item.descriptionTr,
      ...(item.tagsTr || []),
      ...(item.tagsEn || []),
    ]
      .filter(Boolean)
      .join(' ');
    if (
      isCandidateHardRejectedByCuratorRules({
        candidateText: candMetaText,
        sceneEra: era,
        sceneTitle: title,
        sceneExcerpt: matchedExcerpt,
      }).rejected
    ) {
      return false;
    }
    const isLandscape =
      item.orientation === 'landscape' ||
      (item.width > 0 && item.height > 0 && item.width >= item.height);
    return isLandscape;
  });

  if (eligible.length === 0) return [];

  const cleanQueries = queries.map((q) => String(q || '').trim()).filter(Boolean);
  const combinedRaw = [
    ...cleanQueries,
    title,
    era,
    matchedExcerpt.slice(0, 280),
    imagePrompt.slice(0, 220),
  ]
    .filter(Boolean)
    .join(' ');
  const combinedNorm = normalizeSearchText(combinedRaw);
  const combinedTokens = tokenizeSearchQuery(combinedRaw).slice(0, 32);

  const querySpecs = cleanQueries.slice(0, 4).map((q) => ({
    norm: normalizeSearchText(q),
    tokens: tokenizeSearchQuery(q),
  }));

  const scored: Array<{ item: LocalLibraryRecord; score: number }> = [];
  for (const item of eligible) {
    let bestScore = 0;
    for (const qs of querySpecs) {
      if (qs.tokens.length === 0) continue;
      const r = scoreLocalLibraryRecord(item, qs.norm, qs.tokens);
      if (r.score > bestScore) bestScore = r.score;
    }
    const broad = scoreLocalLibraryRecord(item, combinedNorm, combinedTokens);
    const totalScore = bestScore * 1.4 + broad.score;
    if (totalScore > 0) {
      scored.push({ item, score: totalScore });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const capped = Math.max(1, Math.min(15, limit));
  if (scored.length > 0) {
    // Keep candidate shortlist visually diverse: avoid filling the shortlist with 5 shots from the exact same seriesKey
    const diverse: LocalLibraryRecord[] = [];
    const seenSeriesInShortlist = new Set<string>();
    for (const s of scored) {
      if (diverse.length >= capped) break;
      const sig = extractArchiveVisualClusterSignature(s.item);
      if (sig.seriesKey && seenSeriesInShortlist.has(sig.seriesKey)) continue;
      if (sig.seriesKey) seenSeriesInShortlist.add(sig.seriesKey);
      diverse.push(s.item);
    }
    return diverse;
  }
  // For tiny archives (<= 15 eligible items), let the AI Curator inspect all of them even if synonyms didn't overlap
  if (eligible.length <= capped) {
    return eligible;
  }
  return [];
}

export interface StockMediaCandidate {
  id: string;
  source: StockSource;
  mediaKind: StockMediaKind;
  title: string;
  thumbnailUrl: string;
  previewUrl: string;
  downloadUrl: string;
  width: number;
  height: number;
  durationSec?: number;
  author: string;
  license: string;
}

function stripHtmlTags(raw: string): string {
  return String(raw || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isSafeExternalMediaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^\[?(?:fc|fd|fe80:)/i.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function searchPexelsVideos(
  query: string,
  perPage: number,
  apiKey: string
): Promise<StockMediaCandidate[]> {
  const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=landscape&per_page=${Math.min(30, Math.max(4, perPage))}`;
  const res = await fetch(url, {
    headers: { Authorization: apiKey, 'User-Agent': WIKIMEDIA_USER_AGENT },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Pexels Video API hatası (${res.status})`);
  }
  const data = (await res.json()) as {
    videos?: Array<{
      id: number;
      url?: string;
      image?: string;
      width?: number;
      height?: number;
      duration?: number;
      user?: { name?: string };
      video_pictures?: Array<{ picture?: string }>;
      video_files?: Array<{
        link?: string;
        file_type?: string;
        width?: number;
        height?: number;
        quality?: string;
      }>;
    }>;
  };

  const out: StockMediaCandidate[] = [];
  for (const v of data.videos || []) {
    const mp4Files = (v.video_files || []).filter(
      (f) =>
        f.link &&
        (!f.file_type || f.file_type.includes('mp4')) &&
        Number(f.width) > 0 &&
        Number(f.height) > 0 &&
        Number(f.width) >= Number(f.height)
    );
    if (mp4Files.length === 0) continue;

    // Prefer 1080p HD (1280..2048px wide) for fast download and 1080p render quality
    const hdSorted = [...mp4Files].sort((a, b) => {
      const aw = Number(a.width) || 0;
      const bw = Number(b.width) || 0;
      const aScore = aw >= 1280 && aw <= 2048 ? 10_000 - Math.abs(1920 - aw) : aw;
      const bScore = bw >= 1280 && bw <= 2048 ? 10_000 - Math.abs(1920 - bw) : bw;
      return bScore - aScore;
    });
    const bestDownload = hdSorted[0];
    const previewFile =
      [...mp4Files]
        .filter((f) => Number(f.width) >= 480 && Number(f.width) <= 1280)
        .sort((a, b) => Number(a.width) - Number(b.width))[0] || bestDownload;

    const width = Number(bestDownload.width) || Number(v.width) || 1920;
    const height = Number(bestDownload.height) || Number(v.height) || 1080;
    if (width < height) continue;

    const slugTitle = (v.url || '')
      .replace(/^https?:\/\/[^/]+\/video\//i, '')
      .replace(/-\d+\/?$/, '')
      .replace(/-/g, ' ')
      .trim();

    out.push({
      id: `pexels_v_${v.id}`,
      source: 'pexels',
      mediaKind: 'video',
      title: slugTitle || `${query} (Pexels #${v.id})`,
      thumbnailUrl: v.image || v.video_pictures?.[0]?.picture || '',
      previewUrl: previewFile.link || bestDownload.link || '',
      downloadUrl: bestDownload.link || '',
      width,
      height,
      durationSec: Number(v.duration) > 0 ? Number(v.duration) : undefined,
      author: v.user?.name || 'Pexels',
      license: 'Pexels License',
    });
  }
  return out;
}

async function searchPixabayVideos(
  query: string,
  perPage: number,
  apiKey: string
): Promise<StockMediaCandidate[]> {
  const url = `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&per_page=${Math.min(30, Math.max(4, perPage))}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Pixabay Video API hatası (${res.status})`);
  }
  const data = (await res.json()) as {
    hits?: Array<{
      id: number;
      tags?: string;
      duration?: number;
      user?: string;
      picture_id?: string;
      videos?: Record<
        string,
        { url?: string; width?: number; height?: number; thumbnail?: string }
      >;
    }>;
  };

  const out: StockMediaCandidate[] = [];
  for (const hit of data.hits || []) {
    const variants = [hit.videos?.large, hit.videos?.medium, hit.videos?.small, hit.videos?.tiny].filter(
      (v): v is { url?: string; width?: number; height?: number; thumbnail?: string } =>
        Boolean(v && v.url && Number(v.width) > 0 && Number(v.height) > 0 && Number(v.width) >= Number(v.height))
    );
    if (variants.length === 0) continue;

    const best =
      variants.find((v) => Number(v.width) >= 1280 && Number(v.width) <= 2048) || variants[0];
    const preview =
      variants.find((v) => Number(v.width) >= 480 && Number(v.width) <= 1280) || best;

    const thumb =
      preview.thumbnail ||
      best.thumbnail ||
      (hit.picture_id ? `https://i.vimeocdn.com/video/${hit.picture_id}_640x360.jpg` : '');

    out.push({
      id: `pixabay_v_${hit.id}`,
      source: 'pixabay',
      mediaKind: 'video',
      title: hit.tags ? hit.tags.split(',').slice(0, 4).join(', ').trim() : `${query} (Pixabay #${hit.id})`,
      thumbnailUrl: thumb,
      previewUrl: preview.url || best.url || '',
      downloadUrl: best.url || '',
      width: Number(best.width) || 1920,
      height: Number(best.height) || 1080,
      durationSec: Number(hit.duration) > 0 ? Number(hit.duration) : undefined,
      author: hit.user || 'Pixabay',
      license: 'Pixabay Content License',
    });
  }
  return out;
}

async function searchWikimediaImages(
  query: string,
  limit: number
): Promise<StockMediaCandidate[]> {
  const gsrLimit = Math.min(35, Math.max(15, limit * 3));
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: `${query} filetype:bitmap`,
    gsrlimit: String(gsrLimit),
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '960',
    format: 'json',
    origin: '*',
  });
  const url = `https://commons.wikimedia.org/w/api.php?${params.toString()}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': WIKIMEDIA_USER_AGENT,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Wikimedia Commons API hatası (${res.status})`);
  }

  const data = (await res.json()) as {
    query?: {
      pages?: Record<
        string,
        {
          pageid?: number;
          title?: string;
          imageinfo?: Array<{
            url?: string;
            thumburl?: string;
            width?: number;
            height?: number;
            size?: number;
            mime?: string;
            extmetadata?: {
              Artist?: { value?: string };
              LicenseShortName?: { value?: string };
              ImageDescription?: { value?: string };
            };
          }>;
        }
      >;
    };
  };

  const allowedMimes = new Set(['image/jpeg', 'image/png', 'image/webp']);
  const pages = Object.values(data.query?.pages || {});
  const out: StockMediaCandidate[] = [];

  for (const page of pages) {
    const info = page.imageinfo?.[0];
    if (!info || !info.url) continue;
    const mime = String(info.mime || '').toLowerCase();
    if (!allowedMimes.has(mime)) continue;

    const width = Number(info.width) || 0;
    const height = Number(info.height) || 0;
    if (width < 1000 || height <= 0 || width < height) continue;
    if (width / height > 3.2) continue;

    const rawTitle = String(page.title || '')
      .replace(/^File:/i, '')
      .replace(/\.[^.]+$/, '')
      .replace(/_/g, ' ')
      .trim();

    const thumbUrl = info.thumburl || info.url;
    // Use 1920px Wikimedia thumbnail for very large (>10MB) raw files wider than 1920px so download & render stay snappy
    let downloadUrl = info.url;
    if (width > 1920 && (Number(info.size) || 0) > 10_000_000 && /\/\d+px-/.test(thumbUrl)) {
      downloadUrl = thumbUrl.replace(/\/\d+px-/, '/1920px-');
    }

    const author =
      stripHtmlTags(info.extmetadata?.Artist?.value || '').slice(0, 80) || 'Wikimedia Commons';
    const license =
      stripHtmlTags(info.extmetadata?.LicenseShortName?.value || '').slice(0, 60) ||
      'Wikimedia Commons';

    out.push({
      id: `wikimedia_${page.pageid || rawTitle.slice(0, 24)}`,
      source: 'wikimedia',
      mediaKind: 'image',
      title: rawTitle || query,
      thumbnailUrl: thumbUrl,
      previewUrl: thumbUrl,
      downloadUrl,
      width,
      height,
      author,
      license,
    });
  }

  return out;
}

async function searchPexelsImages(
  query: string,
  perPage: number,
  apiKey: string
): Promise<StockMediaCandidate[]> {
  const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&orientation=landscape&per_page=${Math.min(30, Math.max(4, perPage))}`;
  const res = await fetch(url, {
    headers: { Authorization: apiKey, 'User-Agent': WIKIMEDIA_USER_AGENT },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Pexels Photo API hatası (${res.status})`);
  }
  const data = (await res.json()) as {
    photos?: Array<{
      id: number;
      width?: number;
      height?: number;
      alt?: string;
      photographer?: string;
      src?: {
        original?: string;
        large2x?: string;
        large?: string;
        medium?: string;
      };
    }>;
  };

  const out: StockMediaCandidate[] = [];
  for (const p of data.photos || []) {
    const width = Number(p.width) || 0;
    const height = Number(p.height) || 0;
    if (width < 1000 || height <= 0 || width < height) continue;
    const dl = p.src?.large2x || p.src?.original || p.src?.large || '';
    if (!dl) continue;
    out.push({
      id: `pexels_i_${p.id}`,
      source: 'pexels',
      mediaKind: 'image',
      title: (p.alt || '').trim() || `${query} (Pexels #${p.id})`,
      thumbnailUrl: p.src?.medium || p.src?.large || dl,
      previewUrl: p.src?.large || dl,
      downloadUrl: dl,
      width,
      height,
      author: p.photographer || 'Pexels',
      license: 'Pexels License',
    });
  }
  return out;
}

async function searchPixabayImages(
  query: string,
  perPage: number,
  apiKey: string
): Promise<StockMediaCandidate[]> {
  const url = `https://pixabay.com/api/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&image_type=photo&orientation=horizontal&min_width=1000&per_page=${Math.min(30, Math.max(4, perPage))}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Pixabay Photo API hatası (${res.status})`);
  }
  const data = (await res.json()) as {
    hits?: Array<{
      id: number;
      tags?: string;
      imageWidth?: number;
      imageHeight?: number;
      previewURL?: string;
      webformatURL?: string;
      largeImageURL?: string;
      user?: string;
    }>;
  };

  const out: StockMediaCandidate[] = [];
  for (const hit of data.hits || []) {
    const width = Number(hit.imageWidth) || 0;
    const height = Number(hit.imageHeight) || 0;
    if (width < 1000 || height <= 0 || width < height) continue;
    const dl = hit.largeImageURL || hit.webformatURL || '';
    if (!dl) continue;
    out.push({
      id: `pixabay_i_${hit.id}`,
      source: 'pixabay',
      mediaKind: 'image',
      title: hit.tags ? hit.tags.split(',').slice(0, 4).join(', ').trim() : `${query} (Pixabay #${hit.id})`,
      thumbnailUrl: hit.previewURL || hit.webformatURL || dl,
      previewUrl: hit.webformatURL || dl,
      downloadUrl: dl,
      width,
      height,
      author: hit.user || 'Pixabay',
      license: 'Pixabay Content License',
    });
  }
  return out;
}

function scoreStockCandidate(c: StockMediaCandidate): number {
  const aspect = c.width / Math.max(1, c.height);
  const aspectPenalty = Math.abs(aspect - 16 / 9) * 20;
  const hdBonus = c.width >= 1920 ? 35 : c.width >= 1280 ? 22 : c.width >= 1000 ? 10 : 0;
  const durationBonus =
    c.mediaKind === 'video' && typeof c.durationSec === 'number'
      ? c.durationSec >= 8 && c.durationSec <= 35
        ? 15
        : c.durationSec >= 5
          ? 8
          : 0
      : 0;
  return hdBonus + durationBonus - aspectPenalty;
}

interface PexelsBrowserRawItem {
  id?: string | number;
  title?: string;
  thumbnail?: string;
  previewUrl?: string;
  downloadUrl?: string;
  pageUrl?: string;
  width?: number;
  height?: number;
  duration?: number | null;
  author?: string;
}

interface PexelsBrowserSearchJson {
  ok?: boolean;
  cached?: boolean;
  blocked?: boolean;
  warning?: string;
  error?: string;
  results?: PexelsBrowserRawItem[];
}

interface PexelsBrowserDownloadJson {
  ok?: boolean;
  blocked?: boolean;
  path?: string;
  sizeBytes?: number;
  contentType?: string;
  sourceUrl?: string;
  error?: string;
}

const PEXELS_BROWSER_CACHE_TTL_MS = 20 * 60 * 1000;
const pexelsBrowserMemCache = new Map<
  string,
  { ts: number; candidates: StockMediaCandidate[]; warning?: string }
>();
let pexelsBrowserMutex: Promise<void> = Promise.resolve();

function withPexelsBrowserLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = pexelsBrowserMutex;
  let release!: () => void;
  pexelsBrowserMutex = new Promise<void>((resolve) => {
    release = resolve;
  });
  return prev.then(async () => {
    try {
      return await fn();
    } finally {
      release();
    }
  });
}

function parseLastJsonLine<T>(stdout: string): T | null {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.startsWith('{') && line.endsWith('}')) {
      try {
        return JSON.parse(line) as T;
      } catch {
        // continue
      }
    }
  }
  return null;
}

async function searchPexelsViaBrowser(
  mediaKind: StockMediaKind,
  query: string,
  limit: number
): Promise<{ candidates: StockMediaCandidate[]; warning?: string }> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return { candidates: [] };
  if (!fs.existsSync(PEXELS_BROWSER_SCRIPT)) {
    return {
      candidates: [],
      warning: 'Pexels tarayıcı yardımcısı (scripts/pexels_browser.py) bulunamadı.',
    };
  }

  const cacheKey = `${mediaKind}:${cleanQuery.toLowerCase()}`;
  const cached = pexelsBrowserMemCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < PEXELS_BROWSER_CACHE_TTL_MS && cached.candidates.length > 0) {
    return { candidates: cached.candidates.slice(0, limit) };
  }

  return withPexelsBrowserLock(async () => {
    // Re-check cache after acquiring lock
    const recheck = pexelsBrowserMemCache.get(cacheKey);
    if (recheck && Date.now() - recheck.ts < PEXELS_BROWSER_CACHE_TTL_MS && recheck.candidates.length > 0) {
      return { candidates: recheck.candidates.slice(0, limit) };
    }

    const typeArg = mediaKind === 'video' ? 'video' : 'photo';
    const maxItems = Math.max(4, Math.min(16, limit));
    try {
      const pyRes = await runPythonScript(
        PEXELS_BROWSER_SCRIPT,
        [
          '--mode',
          'search',
          '--type',
          typeArg,
          '--query',
          cleanQuery,
          '--limit',
          String(maxItems),
          '--timeout',
          '20',
        ],
        28_000
      );

      const parsed = parseLastJsonLine<PexelsBrowserSearchJson>(pyRes.stdout);
      if (!parsed) {
        return {
          candidates: [],
          warning:
            'Pexels tarayıcı motoru geçerli JSON döndürmedi; Pixabay/Wikimedia yedeğine geçiliyor.',
        };
      }

      if (!parsed.ok || parsed.blocked) {
        return {
          candidates: [],
          warning:
            parsed.warning ||
            parsed.error ||
            'Pexels tarayıcı araması engellendi veya yanıt vermedi; Pixabay/Wikimedia ve manuel Pexels bağlantısı kullanılabilir.',
        };
      }

      const rawList = Array.isArray(parsed.results) ? parsed.results : [];
      const candidates: StockMediaCandidate[] = [];
      for (const item of rawList) {
        const pid = String(item.id || '').replace(/\D+/g, '');
        const dl = String(item.downloadUrl || '').trim();
        if (!pid || !dl) continue;
        const w = Number(item.width) || 1920;
        const h = Number(item.height) || (mediaKind === 'video' ? 1080 : 1280);
        if (w < h) continue;
        const thumb = String(item.thumbnail || '').trim();
        const prev = String(item.previewUrl || '').trim() || dl;
        const dur =
          mediaKind === 'video' && typeof item.duration === 'number' && item.duration > 0
            ? Number(item.duration)
            : undefined;
        candidates.push({
          id: `pexels_${mediaKind === 'video' ? 'v' : 'i'}_${pid}`,
          source: 'pexels',
          mediaKind,
          title: String(item.title || '').trim() || `${cleanQuery} (Pexels #${pid})`,
          thumbnailUrl: thumb || (mediaKind === 'image' ? prev : ''),
          previewUrl: prev,
          downloadUrl: dl,
          width: w,
          height: h,
          ...(dur !== undefined ? { durationSec: dur } : {}),
          author: String(item.author || 'Pexels').trim() || 'Pexels',
          license: 'Pexels (Browser · API-siz)',
        });
      }

      if (candidates.length > 0) {
        pexelsBrowserMemCache.set(cacheKey, { ts: Date.now(), candidates });
      }
      return { candidates: candidates.slice(0, limit) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        candidates: [],
        warning: `Pexels (Browser · API-siz) zaman aşımı/hatası: ${msg} — Pixabay/Wikimedia yedeğine geçiliyor.`,
      };
    }
  });
}

async function downloadPexelsViaBrowser(params: {
  downloadUrl: string;
  pexelsId?: string;
  mediaKind: StockMediaKind;
  targetPath: string;
}): Promise<{ sizeBytes: number; contentType: string }> {
  if (!fs.existsSync(PEXELS_BROWSER_SCRIPT)) {
    throw new Error('Pexels tarayıcı yardımcısı (scripts/pexels_browser.py) bulunamadı.');
  }

  return withPexelsBrowserLock(async () => {
    const args = [
      '--mode',
      'download',
      '--type',
      params.mediaKind === 'video' ? 'video' : 'photo',
      '--url',
      params.downloadUrl,
      '--out',
      params.targetPath,
      '--timeout',
      '45',
    ];
    if (params.pexelsId) {
      args.push('--id', params.pexelsId);
    }

    const pyRes = await runPythonScript(PEXELS_BROWSER_SCRIPT, args, 60_000);
    const parsed = parseLastJsonLine<PexelsBrowserDownloadJson>(pyRes.stdout);
    if (!parsed || !parsed.ok) {
      throw new Error(
        parsed?.error ||
          'Pexels tarayıcı indirmesi başarısız oldu; çekmecedeki "Pexels\'te Ara" + "Bilgisayardan Yükle" seçeneğini kullanabilirsiniz.'
      );
    }
    if (!fs.existsSync(params.targetPath)) {
      throw new Error('Pexels indirme dosyası diske yazılamadı.');
    }
    const stat = fs.statSync(params.targetPath);
    if (stat.size < 50_000) {
      try {
        fs.unlinkSync(params.targetPath);
      } catch {
        // ignore
      }
      throw new Error(`İndirilen Pexels dosyası geçersiz boyutta (${stat.size} bayt).`);
    }
    return {
      sizeBytes: stat.size,
      contentType:
        parsed.contentType || (params.mediaKind === 'video' ? 'video/mp4' : 'image/jpeg'),
    };
  });
}

async function searchAllStockSources(params: {
  mediaKind: StockMediaKind;
  query: string;
  count: number;
  pexelsKey: string;
  pixabayKey: string;
  orderedByPriority?: boolean;
}): Promise<{
  candidates: StockMediaCandidate[];
  sourcesQueried: StockSource[];
  warnings: string[];
}> {
  const {
    mediaKind,
    query,
    count,
    pexelsKey,
    pixabayKey,
    orderedByPriority = false,
  } = params;
  const perProvider = Math.min(20, Math.max(6, count));
  const warnings: string[] = [];

  // Build remote search tasks strictly in priority order:
  //   Pexels (API or API-less Browser) -> Pixabay API -> Wikimedia Commons (images)
  const pexelsPromise: Promise<StockMediaCandidate[]> = (async () => {
    if (pexelsKey) {
      try {
        return mediaKind === 'video'
          ? await searchPexelsVideos(query, perProvider, pexelsKey)
          : await searchPexelsImages(query, perProvider, pexelsKey);
      } catch (apiErr) {
        const browserRes = await searchPexelsViaBrowser(mediaKind, query, Math.min(10, perProvider));
        if (browserRes.warning) warnings.push(browserRes.warning);
        if (browserRes.candidates.length > 0) return browserRes.candidates;
        throw apiErr;
      }
    }
    const browserRes = await searchPexelsViaBrowser(mediaKind, query, Math.min(10, perProvider));
    if (browserRes.warning) warnings.push(browserRes.warning);
    return browserRes.candidates;
  })();

  const tasks: Array<{ source: StockSource; promise: Promise<StockMediaCandidate[]> }> = [
    { source: 'pexels', promise: pexelsPromise },
  ];

  if (mediaKind === 'video') {
    if (pixabayKey) {
      tasks.push({ source: 'pixabay', promise: searchPixabayVideos(query, perProvider, pixabayKey) });
    }
  } else {
    if (pixabayKey) {
      tasks.push({ source: 'pixabay', promise: searchPixabayImages(query, perProvider, pixabayKey) });
    }
    tasks.push({ source: 'wikimedia', promise: searchWikimediaImages(query, perProvider) });
  }

  const settled = await Promise.allSettled(tasks.map((t) => t.promise));
  const perSourceBuckets: StockMediaCandidate[][] = [];
  const sourcesQueried: StockSource[] = [];

  for (let i = 0; i < tasks.length; i++) {
    const src = tasks[i].source;
    sourcesQueried.push(src);
    const result = settled[i];
    if (result.status === 'fulfilled') {
      const sorted = [...result.value].sort((a, b) => scoreStockCandidate(b) - scoreStockCandidate(a));
      perSourceBuckets.push(sorted);
    } else {
      warnings.push(
        `${src} arama hatası: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`
      );
    }
  }

  const merged: StockMediaCandidate[] = [];
  const seenUrls = new Set<string>();

  if (orderedByPriority) {
    // Strict priority waterfall for auto-fill: Pexels -> Pixabay -> Wikimedia
    for (const bucket of perSourceBuckets) {
      for (const cand of bucket) {
        if (!seenUrls.has(cand.downloadUrl)) {
          seenUrls.add(cand.downloadUrl);
          merged.push(cand);
          if (merged.length >= count) break;
        }
      }
      if (merged.length >= count) break;
    }
  } else {
    // Drawer mode: interleave starting with Pexels first so results show diversity while favoring Pexels
    let cursor = 0;
    while (merged.length < count) {
      let anyBucketHasMore = false;
      for (const bucket of perSourceBuckets) {
        if (cursor < bucket.length) {
          anyBucketHasMore = true;
          const cand = bucket[cursor];
          if (!seenUrls.has(cand.downloadUrl)) {
            seenUrls.add(cand.downloadUrl);
            merged.push(cand);
            if (merged.length >= count) break;
          }
        }
      }
      if (!anyBucketHasMore) break;
      cursor += 1;
    }
  }

  return { candidates: merged, sourcesQueried, warnings };
}

function inferExtensionForDownload(
  mediaKind: StockMediaKind,
  contentType: string,
  downloadUrl: string
): string {
  const ct = contentType.toLowerCase();
  if (mediaKind === 'video') {
    if (ct.includes('webm')) return '.webm';
    if (ct.includes('quicktime')) return '.mov';
    return '.mp4';
  }
  if (ct.includes('png')) return '.png';
  if (ct.includes('webp')) return '.webp';
  if (ct.includes('jpeg') || ct.includes('jpg')) return '.jpg';

  const urlClean = downloadUrl.split('?')[0].toLowerCase();
  if (urlClean.endsWith('.png')) return '.png';
  if (urlClean.endsWith('.webp')) return '.webp';
  return '.jpg';
}

async function probeVideoDurationSec(filePath: string): Promise<number | undefined> {
  const runProbe = (args: string[]): Promise<number | undefined> =>
    new Promise((resolve) => {
      try {
        const cp = spawn('ffprobe', args, { windowsHide: true });
        let out = '';
        cp.stdout?.on('data', (c: Buffer) => {
          out += c.toString('utf-8');
        });
        const t = setTimeout(() => {
          try {
            cp.kill();
          } catch {
            // ignore
          }
          resolve(undefined);
        }, 8000);
        cp.on('close', () => {
          clearTimeout(t);
          const val = Number(out.trim().split(/\r?\n/)[0] || '');
          resolve(Number.isFinite(val) && val > 0 ? Number(val.toFixed(2)) : undefined);
        });
        cp.on('error', () => {
          clearTimeout(t);
          resolve(undefined);
        });
      } catch {
        resolve(undefined);
      }
    });

  const formatDur = await runProbe([
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  if (formatDur && formatDur > 0) return formatDur;

  return runProbe([
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
}

async function downloadStockMediaToProject(params: {
  projectSlug: string;
  downloadUrl: string;
  mediaKind: StockMediaKind;
  sceneOrderNumber?: number;
  source?: StockSource;
  suffix?: string;
}): Promise<{
  projectSlug: string;
  relativePath: string;
  filename: string;
  previewUrl: string;
  sizeBytes: number;
  contentType: string;
}> {
  const { projectSlug, downloadUrl, mediaKind, sceneOrderNumber, source, suffix } = params;
  if (!isValidProjectSlug(projectSlug)) {
    throw new Error('Geçersiz proje adı (slug).');
  }

  const { projectDir } = await ensureProjectStructure(projectSlug);
  const pad = String(Math.max(1, Math.floor(Number(sceneOrderNumber) || 1))).padStart(2, '0');
  const cleanSuffix = suffix
    ? '_' + String(suffix).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12)
    : '';
  const subDir = mediaKind === 'video' ? 'media/stock' : 'media/images';

  // Faz 5B: Yerel kişisel arşivden doğrudan dosya kopyalama (sıfır internet indirmesi)
  if (source === 'local' || /^local:\/\//i.test(downloadUrl)) {
    const localId = downloadUrl.replace(/^local:\/\//i, '').trim();
    if (!localId) {
      throw new Error('Yerel arşiv kimliği (id) geçersiz.');
    }
    const { items } = readActiveLocalLibrary();
    const match = items.find((it) => it.id === localId);
    if (!match) {
      throw new Error(`Kişisel arşivde dosya bulunamadı veya silinmiş (${localId}).`);
    }
    const srcExt = path.extname(match.filePath).toLowerCase() || (mediaKind === 'video' ? '.mp4' : '.jpg');
    const filename = `${pad}_local${cleanSuffix}${srcExt}`;
    const targetPath = resolveSafePathWithin(projectDir, subDir, filename);
    if (!targetPath) {
      throw new Error('Güvenli olmayan hedef dosya yolu.');
    }
    fs.copyFileSync(match.filePath, targetPath);
    const stat = fs.statSync(targetPath);
    const relativePath = `${subDir}/${filename}`;
    const mediaRelFromMedia = `${mediaKind === 'video' ? 'stock' : 'images'}/${filename}`;
    const previewUrl = `/api/projects/${encodeURIComponent(projectSlug)}/media/${mediaRelFromMedia}`;

    return {
      projectSlug,
      relativePath,
      filename,
      previewUrl,
      sizeBytes: stat.size,
      contentType: MEDIA_MIME_BY_EXT[srcExt] || 'application/octet-stream',
    };
  }

  if (!isSafeExternalMediaUrl(downloadUrl)) {
    throw new Error('Geçersiz veya izin verilmeyen indirme URL adresi.');
  }

  const isPexelsMedia =
    source === 'pexels' || /(?:^|\.)pexels\.com$/i.test(new URL(downloadUrl).hostname);
  const pexelsIdMatch = downloadUrl.match(/\/(?:video-files|videos|photos|video|photo)\/(?:[^/?#]*-)?(\d+)/);
  const inferredPexelsId = pexelsIdMatch ? pexelsIdMatch[1] : undefined;
  const requiresBrowserDownloadFirst =
    isPexelsMedia && /^https?:\/\/(?:www\.)?pexels\.com\/download\//i.test(downloadUrl);

  const saveViaPexelsBrowser = async () => {
    const ext = mediaKind === 'video' ? '.mp4' : '.jpg';
    const filename = `${pad}_pexels${cleanSuffix}${ext}`;
    const targetPath = resolveSafePathWithin(projectDir, subDir, filename);
    if (!targetPath) {
      throw new Error('Güvenli olmayan hedef dosya yolu.');
    }
    const browserDl = await downloadPexelsViaBrowser({
      downloadUrl,
      pexelsId: inferredPexelsId,
      mediaKind,
      targetPath,
    });
    const relativePath = `${subDir}/${filename}`;
    const mediaRelFromMedia = `${mediaKind === 'video' ? 'stock' : 'images'}/${filename}`;
    const previewUrl = `/api/projects/${encodeURIComponent(projectSlug)}/media/${mediaRelFromMedia}`;
    return {
      projectSlug,
      relativePath,
      filename,
      previewUrl,
      sizeBytes: browserDl.sizeBytes,
      contentType: browserDl.contentType,
    };
  };

  if (requiresBrowserDownloadFirst) {
    return saveViaPexelsBrowser();
  }

  let response: globalThis.Response | null = null;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(downloadUrl, {
        headers: {
          'User-Agent': isPexelsMedia
            ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
            : WIKIMEDIA_USER_AGENT,
          ...(isPexelsMedia ? { Referer: 'https://www.pexels.com/' } : {}),
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(60_000),
      });
      if ((r.status === 429 || r.status >= 500) && attempt === 0) {
        await sleepMs(1500);
        continue;
      }
      response = r;
      break;
    } catch (e) {
      lastErr = e;
      if (attempt === 0) {
        await sleepMs(1200);
        continue;
      }
    }
  }

  if (!response || !response.ok) {
    if (isPexelsMedia) {
      return saveViaPexelsBrowser();
    }
    if (!response) {
      throw lastErr instanceof Error ? lastErr : new Error('Medya dosyası indirilemedi.');
    }
    throw new Error(`Medya indirme başarısız (HTTP ${response.status}).`);
  }

  const contentType = response.headers.get('content-type') || '';
  if (/^\s*text\/(?:html|plain)\b/i.test(contentType)) {
    if (isPexelsMedia) {
      return saveViaPexelsBrowser();
    }
    throw new Error(`Medya yerine geçersiz içerik türü döndü (${contentType}).`);
  }
  const arrayBuf = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  const headText = buffer.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
  const looksLikeHtmlBody =
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('<head') ||
    headText.includes('cloudflare');

  if (buffer.byteLength === 0 || looksLikeHtmlBody || (isPexelsMedia && buffer.byteLength < 50_000)) {
    if (isPexelsMedia) {
      return saveViaPexelsBrowser();
    }
    throw new Error(
      looksLikeHtmlBody ? 'Medya yerine HTML/engel sayfası döndü.' : 'İndirilen medya dosyası boş.'
    );
  }

  const ext = inferExtensionForDownload(mediaKind, contentType, downloadUrl);
  const sourceTag =
    source === 'wikimedia'
      ? 'wiki'
      : source === 'pexels'
        ? 'pexels'
        : source === 'pixabay'
          ? 'pixabay'
          : 'stock';
  const filename = `${pad}_${sourceTag}${cleanSuffix}${ext}`;
  const targetPath = resolveSafePathWithin(projectDir, subDir, filename);
  if (!targetPath) {
    throw new Error('Güvenli olmayan hedef dosya yolu.');
  }

  await fsp.writeFile(targetPath, buffer);
  const relativePath = `${subDir}/${filename}`;
  const mediaRelFromMedia = `${mediaKind === 'video' ? 'stock' : 'images'}/${filename}`;
  const previewUrl = `/api/projects/${encodeURIComponent(projectSlug)}/media/${mediaRelFromMedia}`;

  return {
    projectSlug,
    relativePath,
    filename,
    previewUrl,
    sizeBytes: buffer.byteLength,
    contentType: contentType || MEDIA_MIME_BY_EXT[ext] || 'application/octet-stream',
  };
}

let cachedApiKeysPath = '';
let cachedApiKeysMtimeMs = -1;
let cachedApiKeysList: string[] = [];

/**
 * Parses an api_keys.txt file, skipping blank lines and comment lines starting with `#` or `//`,
 * stripping trailing inline comments, and returning deduplicated active Gemini API keys.
 */
export function parseApiKeysText(rawText: string): string[] {
  const cleaned = String(rawText || '').replace(/^\uFEFF/, '');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    const withoutInlineComment = trimmed.replace(/\s+(?:#|\/\/).*$/, '').trim();
    if (!withoutInlineComment || withoutInlineComment === 'MY_GEMINI_API_KEY') continue;
    if (!seen.has(withoutInlineComment)) {
      seen.add(withoutInlineComment);
      out.push(withoutInlineComment);
    }
  }
  return out;
}

export function loadApiKeysFromFile(filePath = API_KEYS_FILE): string[] {
  try {
    if (!fs.existsSync(filePath)) {
      if (filePath === cachedApiKeysPath) {
        cachedApiKeysMtimeMs = -1;
        cachedApiKeysList = [];
      }
      return [];
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return [];
    if (filePath === cachedApiKeysPath && stat.mtimeMs === cachedApiKeysMtimeMs) {
      return [...cachedApiKeysList];
    }
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = parseApiKeysText(raw);
    cachedApiKeysPath = filePath;
    cachedApiKeysMtimeMs = stat.mtimeMs;
    cachedApiKeysList = parsed;
    return [...parsed];
  } catch (err) {
    console.warn(
      '[gemini-keys] api_keys.txt okunamadı:',
      err instanceof Error ? err.message : err
    );
    return [];
  }
}

/**
 * Builds the deduplicated Gemini API key pool in strict priority order:
 * 1. Request-level custom header (`x-gemini-api-key`)
 * 2. Environment variable (`GEMINI_API_KEY`)
 * 3. Active keys from `../media-library/api_keys.txt`
 */
export function resolveGeminiKeyPool(
  req?: Request,
  options?: { apiKeysFilePath?: string; envKey?: string }
): string[] {
  const seen = new Set<string>();
  const pool: string[] = [];
  const pushKey = (k?: string) => {
    const trimmed = typeof k === 'string' ? k.trim() : '';
    if (!trimmed || trimmed === 'MY_GEMINI_API_KEY') return;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      pool.push(trimmed);
    }
  };

  pushKey(req?.header('x-gemini-api-key'));
  pushKey(options?.envKey !== undefined ? options.envKey : process.env.GEMINI_API_KEY);
  for (const fileKey of loadApiKeysFromFile(options?.apiKeysFilePath ?? API_KEYS_FILE)) {
    pushKey(fileKey);
  }
  return pool;
}

function resolveGeminiKey(req?: Request): string {
  return resolveGeminiKeyPool(req)[0] || '';
}

const GEMINI_MODEL_NAME_RE = /^gemini-[a-z0-9.-]+$/i;

export function isFlashModelName(model?: string): boolean {
  return /flash/i.test(String(model || '').trim());
}

export function buildGeminiModelFailoverChain(
  requestedModel?: string,
  options?: { allowFlashFallback?: boolean }
): string[] {
  const allowFlashFallback = options?.allowFlashFallback === true;
  const primary = typeof requestedModel === 'string' ? requestedModel.trim() : '';
  const chain: string[] = [];
  const pushModel = (m: string) => {
    if (!m || !GEMINI_MODEL_NAME_RE.test(m) || chain.includes(m)) return;
    if (!allowFlashFallback && isFlashModelName(m)) return;
    chain.push(m);
  };
  if (primary && GEMINI_MODEL_NAME_RE.test(primary)) pushModel(primary);
  for (const m of GEMINI_MODEL_FAILOVER_CHAIN) {
    pushModel(m);
  }
  if (chain.length === 0) {
    chain.push('gemini-4-hydrogen');
  }
  return chain;
}

function resolveDeepgramKey(req: Request, bodyKey?: string): string {
  const headerKey = req.header('x-deepgram-api-key')?.trim();
  if (headerKey) return headerKey;
  const directKey = typeof bodyKey === 'string' ? bodyKey.trim() : '';
  if (directKey) return directKey;
  const envKey = process.env.DEEPGRAM_API_KEY?.trim();
  if (envKey && envKey !== 'MY_DEEPGRAM_API_KEY') return envKey;
  return '';
}

function parseRetryAfterSec(rawHeader: string | null): number {
  if (!rawHeader) return 10;
  const trimmed = rawHeader.trim();
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.min(120, Math.max(1, Math.ceil(numeric)));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diffSec = Math.ceil((dateMs - Date.now()) / 1000);
    if (diffSec > 0) return Math.min(120, diffSec);
  }
  return 10;
}

const RETRYABLE_DEEPGRAM_STATUSES = new Set([408, 499, 500, 502, 503, 504]);

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Compresses a mono 16kHz WAV chunk into compact OGG Opus (~6x-10x smaller) in memory via FFmpeg
 * so uploads to Deepgram complete in <1s and never hit 408 Request Upload Timeout.
 * Falls back transparently to the original WAV buffer if FFmpeg is unavailable or fails.
 */
function compressWavToOggOpus(
  wavBuffer: Buffer
): Promise<{ buffer: Buffer; contentType: string }> {
  return new Promise((resolve) => {
    const fallback = () => resolve({ buffer: wavBuffer, contentType: 'audio/wav' });
    let settled = false;
    const finish = (result: { buffer: Buffer; contentType: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let ff;
    try {
      ff = spawn('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'wav',
        '-i',
        'pipe:0',
        '-c:a',
        'libopus',
        '-b:a',
        '32k',
        '-vbr',
        'on',
        '-compression_level',
        '5',
        '-f',
        'ogg',
        'pipe:1',
      ]);
    } catch {
      fallback();
      return;
    }

    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      try {
        ff.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish({ buffer: wavBuffer, contentType: 'audio/wav' });
    }, 12_000);

    ff.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    ff.stdin.on('error', () => {
      // ignore EPIPE if ffmpeg exits early
    });
    ff.on('error', () => {
      finish({ buffer: wavBuffer, contentType: 'audio/wav' });
    });
    ff.on('close', (code) => {
      if (code === 0) {
        const ogg = Buffer.concat(chunks);
        if (ogg.length > 0 && ogg.length < wavBuffer.length) {
          finish({ buffer: ogg, contentType: 'audio/ogg' });
          return;
        }
      }
      finish({ buffer: wavBuffer, contentType: 'audio/wav' });
    });

    ff.stdin.end(wavBuffer);
  });
}

interface DeepgramWord {
  word?: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
}

interface DeepgramUtterance {
  start?: number;
  end?: number;
  transcript?: string;
  words?: DeepgramWord[];
}

interface DeepgramSentence {
  start?: number;
  end?: number;
  text?: string;
}

interface DeepgramParagraph {
  sentences?: DeepgramSentence[];
}

interface DeepgramListenResponse {
  results?: {
    utterances?: DeepgramUtterance[];
    channels?: Array<{
      alternatives?: Array<{
        transcript?: string;
        words?: DeepgramWord[];
        paragraphs?: {
          paragraphs?: DeepgramParagraph[];
        };
      }>;
    }>;
  };
}

interface RawRelativeWord {
  word: string;
  punctuated_word?: string;
  start: number;
  end: number;
}

interface RawRelativeSegment {
  start: number;
  end: number;
  text: string;
  words?: RawRelativeWord[];
}

const SENTENCE_END_RE = /[.!?…]["'”’)\]]*$/;
const CLAUSE_BREAK_RE = /[,;:]["'”’)\]]*$/;

/**
 * Splits a Deepgram utterance cleanly at sentence boundaries (. ? !) using word-level
 * timestamps so long continuous documentary narration stays crisp and readable for subtitles.
 */
function splitUtteranceBySentences(utt: DeepgramUtterance): RawRelativeSegment[] {
  const words = Array.isArray(utt.words) ? utt.words : [];
  if (words.length === 0) {
    const text = typeof utt.transcript === 'string' ? utt.transcript.trim() : '';
    const start = Number(utt.start);
    const end = Number(utt.end);
    if (text && Number.isFinite(start) && Number.isFinite(end) && end > start) {
      return [{ start, end, text }];
    }
    return [];
  }

  const out: RawRelativeSegment[] = [];
  let tokens: string[] = [];
  let segWords: RawRelativeWord[] = [];
  let segStart = -1;
  let segEnd = -1;

  const flush = () => {
    const text = tokens.join(' ').replace(/\s+/g, ' ').trim();
    if (text && Number.isFinite(segStart) && Number.isFinite(segEnd) && segEnd > segStart) {
      out.push({
        start: segStart,
        end: segEnd,
        text,
        ...(segWords.length > 0 ? { words: segWords } : {}),
      });
    }
    tokens = [];
    segWords = [];
    segStart = -1;
    segEnd = -1;
  };

  for (const w of words) {
    const token = String(w.punctuated_word || w.word || '').trim();
    if (!token) continue;
    const wStart = Number(w.start);
    const wEnd = Number(w.end);
    if (!Number.isFinite(wStart) || !Number.isFinite(wEnd)) continue;

    if (segStart < 0) segStart = wStart;
    segEnd = Math.max(segEnd, wEnd);
    tokens.push(token);
    segWords.push({
      word: String(w.word || token).trim() || token,
      ...(w.punctuated_word ? { punctuated_word: String(w.punctuated_word).trim() } : {}),
      start: wStart,
      end: Math.max(wStart + 0.04, wEnd),
    });

    if (SENTENCE_END_RE.test(token)) {
      flush();
    } else if (tokens.length >= 22 && CLAUSE_BREAK_RE.test(token)) {
      flush();
    }
  }
  flush();

  return out;
}

/**
 * 3-tier Deepgram segment extraction:
 * 1. results.utterances (split cleanly at sentence boundaries for subtitles)
 * 2. Fallback: results.channels[0].alternatives[0].paragraphs.paragraphs[].sentences[]
 * 3. Fallback: group words[] into ~12-word timestamped segments
 */
function extractDeepgramRelativeSegments(data: DeepgramListenResponse): RawRelativeSegment[] {
  const rawSegments: RawRelativeSegment[] = [];

  // Tier 1: Utterances (with sentence-boundary splitting)
  const utterances = data.results?.utterances;
  if (Array.isArray(utterances) && utterances.length > 0) {
    for (const utt of utterances) {
      rawSegments.push(...splitUtteranceBySentences(utt));
    }
  }
  if (rawSegments.length > 0) return rawSegments;

  const firstAlt = data.results?.channels?.[0]?.alternatives?.[0];

  // Tier 2: Paragraphs -> Sentences
  const paragraphs = firstAlt?.paragraphs?.paragraphs;
  const altWords = Array.isArray(firstAlt?.words) ? firstAlt.words : [];
  if (Array.isArray(paragraphs) && paragraphs.length > 0) {
    for (const para of paragraphs) {
      const sentences = Array.isArray(para.sentences) ? para.sentences : [];
      for (const s of sentences) {
        const text = typeof s.text === 'string' ? s.text.trim() : '';
        const start = Number(s.start);
        const end = Number(s.end);
        if (text && Number.isFinite(start) && Number.isFinite(end) && end > start) {
          const matchedWords: RawRelativeWord[] = [];
          if (altWords.length > 0) {
            for (const w of altWords) {
              const token = String(w.punctuated_word || w.word || '').trim();
              const wStart = Number(w.start);
              const wEnd = Number(w.end);
              if (!token || !Number.isFinite(wStart) || !Number.isFinite(wEnd)) continue;
              if (wStart >= start - 0.08 && wEnd <= end + 0.08) {
                matchedWords.push({
                  word: String(w.word || token).trim() || token,
                  ...(w.punctuated_word ? { punctuated_word: String(w.punctuated_word).trim() } : {}),
                  start: wStart,
                  end: Math.max(wStart + 0.04, wEnd),
                });
              }
            }
          }
          rawSegments.push({
            start,
            end,
            text,
            ...(matchedWords.length > 0 ? { words: matchedWords } : {}),
          });
        }
      }
    }
  }
  if (rawSegments.length > 0) return rawSegments;

  // Tier 3: Group words[] into ~12-word segments
  const words = firstAlt?.words;
  if (Array.isArray(words) && words.length > 0) {
    let tokens: string[] = [];
    let segWords: RawRelativeWord[] = [];
    let segStart = -1;
    let segEnd = -1;

    const flush = () => {
      const text = tokens.join(' ').replace(/\s+/g, ' ').trim();
      if (text && Number.isFinite(segStart) && Number.isFinite(segEnd) && segEnd > segStart) {
        rawSegments.push({
          start: segStart,
          end: segEnd,
          text,
          ...(segWords.length > 0 ? { words: segWords } : {}),
        });
      }
      tokens = [];
      segWords = [];
      segStart = -1;
      segEnd = -1;
    };

    for (const w of words) {
      const token = String(w.punctuated_word || w.word || '').trim();
      if (!token) continue;
      const wStart = Number(w.start);
      const wEnd = Number(w.end);
      if (!Number.isFinite(wStart) || !Number.isFinite(wEnd)) continue;

      if (segStart < 0) segStart = wStart;
      segEnd = Math.max(segEnd, wEnd);
      tokens.push(token);
      segWords.push({
        word: String(w.word || token).trim() || token,
        ...(w.punctuated_word ? { punctuated_word: String(w.punctuated_word).trim() } : {}),
        start: wStart,
        end: Math.max(wStart + 0.04, wEnd),
      });

      if ((tokens.length >= 8 && SENTENCE_END_RE.test(token)) || tokens.length >= 12) {
        flush();
      }
    }
    flush();
  }

  return rawSegments;
}

function createGenAIClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractInnerMessage(raw: string): { message: string; code?: number; status?: string } {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { code?: number; status?: string; message?: string };
        message?: string;
      };
      if (parsed?.error?.message) {
        return {
          message: parsed.error.message,
          code: parsed.error.code,
          status: parsed.error.status,
        };
      }
      if (parsed?.message) {
        return { message: parsed.message };
      }
    } catch {
      // not JSON
    }
  }
  return { message: raw };
}

export function isContextLengthErrorText(text: string): boolean {
  const s = String(text || '');
  return /context\s*length|too\s*long|prompt\s*is\s*longer|exceeds?\s*(the\s*)?(max(imum)?\s*)?context|context\s*window|token\s*limit/i.test(
    s
  );
}

export class ContextLengthExceededError extends Error {
  readonly code = 'CONTEXT_LENGTH_EXCEEDED';
  readonly status = 400;
  readonly retryable = false;

  constructor(message: string) {
    super(message);
    this.name = 'ContextLengthExceededError';
  }
}

export function isContextLengthExceededError(err: unknown): err is ContextLengthExceededError {
  if (!err) return false;
  if (err instanceof ContextLengthExceededError) return true;
  const anyErr = err as { code?: string; message?: string };
  if (anyErr.code === 'CONTEXT_LENGTH_EXCEEDED') return true;
  return typeof anyErr.message === 'string' && isContextLengthErrorText(anyErr.message);
}

export class FlashApprovalRequiredError extends Error {
  readonly code = 'FLASH_APPROVAL_REQUIRED';
  readonly status = 503;
  readonly retryable = false;
  readonly details?: string;

  constructor(message?: string, details?: string) {
    super(
      message ||
        'Hem Gemini Hydrogen hem Colab şu an meşgul/ulaşılamıyor. Sistem sizin izniniz olmadan Flash modeline geçmedi.'
    );
    this.name = 'FlashApprovalRequiredError';
    this.details = details;
  }
}

export function isFlashApprovalRequiredError(err: unknown): err is FlashApprovalRequiredError {
  if (!err) return false;
  if (err instanceof FlashApprovalRequiredError) return true;
  return (err as { code?: string })?.code === 'FLASH_APPROVAL_REQUIRED';
}

export class AutopilotCancelledError extends Error {
  readonly code = 'AUTOPILOT_CANCELLED';

  constructor(message = 'Otopilot kullanıcı tarafından iptal edildi.') {
    super(message);
    this.name = 'AutopilotCancelledError';
  }
}

export function isAutopilotCancelledError(err: unknown): err is AutopilotCancelledError {
  if (!err) return false;
  if (err instanceof AutopilotCancelledError) return true;
  const anyErr = err as { code?: string; name?: string };
  return anyErr.code === 'AUTOPILOT_CANCELLED';
}

function parseErrorStatus(err: unknown): {
  httpStatus: number;
  upstreamStatus: number;
  message: string;
  code?: string;
  retryable: boolean;
} {
  if (isFlashApprovalRequiredError(err)) {
    return {
      httpStatus: 503,
      upstreamStatus: 503,
      message: err.message,
      code: 'FLASH_APPROVAL_REQUIRED',
      retryable: false,
    };
  }
  if (isContextLengthExceededError(err)) {
    return {
      httpStatus: 400,
      upstreamStatus: 400,
      message: err.message,
      code: 'CONTEXT_LENGTH_EXCEEDED',
      retryable: false,
    };
  }
  const anyErr = err as {
    status?: number;
    statusCode?: number;
    message?: string;
    error?: { code?: number; status?: string; message?: string };
  };

  const rawTop =
    anyErr?.error?.message ||
    anyErr?.message ||
    'Gemini API isteği sırasında beklenmeyen bir hata oluştu.';
  const inner = extractInnerMessage(rawTop);
  const cleanMsg = inner.message;

  let upstreamStatus =
    typeof anyErr?.status === 'number'
      ? anyErr.status
      : typeof anyErr?.statusCode === 'number'
        ? anyErr.statusCode
        : typeof anyErr?.error?.code === 'number'
          ? anyErr.error.code
          : typeof inner.code === 'number'
            ? inner.code
            : 500;

  if (upstreamStatus === 500) {
    if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(cleanMsg)) upstreamStatus = 429;
    else if (/503|UNAVAILABLE|high demand|overloaded/i.test(cleanMsg)) upstreamStatus = 503;
    else if (/504|DEADLINE_EXCEEDED|timeout/i.test(cleanMsg)) upstreamStatus = 504;
    else if (/404|NOT_FOUND|not found|not supported/i.test(cleanMsg)) upstreamStatus = 404;
    else if (/403|PERMISSION_DENIED/i.test(cleanMsg)) upstreamStatus = 403;
    else if (/400|INVALID_ARGUMENT|API_KEY_INVALID/i.test(cleanMsg)) upstreamStatus = 400;
  }

  const code =
    anyErr?.error?.status ||
    inner.status ||
    (upstreamStatus === 429
      ? 'RESOURCE_EXHAUSTED'
      : upstreamStatus === 503
        ? 'UNAVAILABLE'
        : undefined);

  const retryable =
    upstreamStatus === 429 ||
    upstreamStatus === 502 ||
    upstreamStatus === 503 ||
    upstreamStatus === 504;

  // CRITICAL: Cloud preview nginx intercepts HTTP 403, 502, 503, 504 and replaces
  // the JSON body with HTML (/forbidden.html or /warmup.html with HTTP 200!).
  // Map those upstream statuses to safe JSON HTTP statuses (401 or 429 / 500).
  let httpStatus = upstreamStatus;
  if (upstreamStatus === 403) {
    httpStatus = 401;
  } else if (upstreamStatus === 502 || upstreamStatus === 503 || upstreamStatus === 504) {
    httpStatus = 429;
  }

  let friendlyTr = cleanMsg;
  if (upstreamStatus === 429) {
    friendlyTr =
      'Gemini Free Tier hız sınırına ulaşıldı (429). Kısa beklemenin ardından otomatik yeniden denenecek.';
  } else if (upstreamStatus === 503 || upstreamStatus === 502 || upstreamStatus === 504) {
    friendlyTr =
      `Seçili Gemini modeli şu an geçici olarak yoğun (${upstreamStatus} ${code || 'UNAVAILABLE'}). Kısa beklemenin ardından otomatik yeniden denenecek; sorun sürerse Ayarlar'dan farklı bir model deneyebilirsiniz.`;
  } else if (upstreamStatus === 404) {
    friendlyTr = `Seçili model bu uç noktada bulunamadı (404). Ayarlar'dan model adını kontrol edin (örn. gemini-3.8-flash veya gemini-4-hydrogen). Detay: ${cleanMsg}`;
  } else if (upstreamStatus === 403 || upstreamStatus === 401 || /API_KEY_INVALID/i.test(cleanMsg)) {
    friendlyTr =
      'Gemini API anahtarı geçersiz veya yetkisiz. Ayarlar penceresindeki anahtarı veya sunucu yapılandırmasını kontrol edin.';
  }

  return {
    httpStatus,
    upstreamStatus,
    message: friendlyTr,
    code,
    retryable,
  };
}

export type LlmProviderMode =
  | 'gemini'
  | 'custom_openai'
  | 'custom_with_gemini_fallback'
  | 'gemini_with_custom_fallback';

export interface ResolvedLlmRequestConfig {
  provider: LlmProviderMode;
  customBaseUrl: string;
  customModel: string;
  customApiKey: string;
  allowFlashFallback?: boolean;
}

const CUSTOM_LLM_TIMEOUT_MS = 300_000; // 5 minutes for long-context open-source GPU models
const CUSTOM_LLM_MAX_TOKENS = 16384;

/**
 * Normalizes any OpenAI-compatible / Ollama / vLLM / Colab Cloudflare tunnel base URL
 * by stripping trailing slashes and redundant `/v1`, `/v1/chat/completions`, `/v1/models` suffixes.
 */
export function normalizeOpenAiBaseUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Geçersiz özel LLM sunucu adresi. Örn: https://xxxx.trycloudflare.com veya http://127.0.0.1:11434');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Özel LLM sunucu adresi yalnızca http:// veya https:// ile başlayabilir.');
  }
  let cleanPath = parsed.pathname.replace(/\/+$/, '');
  cleanPath = cleanPath
    .replace(/\/v1\/chat\/completions$/i, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/v1\/models$/i, '')
    .replace(/\/api\/tags$/i, '')
    .replace(/\/v1$/i, '')
    .replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

export function resolveLlmConfigFromRequest(req?: Request): ResolvedLlmRequestConfig {
  const rawProvider = String(
    req?.header('x-llm-provider') ||
      (req?.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>).llmProvider : '') ||
      process.env.LLM_PROVIDER ||
      'gemini'
  )
    .trim()
    .toLowerCase();

  const provider: LlmProviderMode =
    rawProvider === 'custom_openai'
      ? 'custom_openai'
      : rawProvider === 'custom_with_gemini_fallback'
        ? 'custom_with_gemini_fallback'
        : rawProvider === 'gemini_with_custom_fallback'
          ? 'gemini_with_custom_fallback'
          : 'gemini';

  const customBaseUrl = String(
    req?.header('x-custom-llm-base-url') ||
      (req?.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>).customLlmBaseUrl
        : '') ||
      process.env.CUSTOM_LLM_BASE_URL ||
      ''
  ).trim();

  const customModel = String(
    req?.header('x-custom-llm-model') ||
      (req?.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>).customLlmModel
        : '') ||
      process.env.CUSTOM_LLM_MODEL ||
      ''
  ).trim();

  const customApiKey = String(
    req?.header('x-custom-llm-api-key') ||
      (req?.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>).customLlmApiKey
        : '') ||
      process.env.CUSTOM_LLM_API_KEY ||
      ''
  ).trim();

  const rawAllowFlash =
    req?.header('x-allow-flash-fallback') ??
    (req?.body && typeof req.body === 'object'
      ? (req.body as Record<string, unknown>).allowFlashFallback
      : undefined);
  const allowFlashFallback =
    rawAllowFlash === true ||
    String(rawAllowFlash || '')
      .trim()
      .toLowerCase() === 'true';

  return {
    provider,
    customBaseUrl,
    customModel,
    customApiKey,
    allowFlashFallback,
  };
}

export function hasCustomLlmConfigured(cfg?: ResolvedLlmRequestConfig): boolean {
  return Boolean(cfg && cfg.customBaseUrl.trim() && cfg.customModel.trim());
}

export function hasActiveLlmBackend(keyPool: string[], cfg?: ResolvedLlmRequestConfig): boolean {
  if (cfg?.provider === 'custom_openai') {
    return hasCustomLlmConfigured(cfg);
  }
  if (
    cfg?.provider === 'custom_with_gemini_fallback' ||
    cfg?.provider === 'gemini_with_custom_fallback'
  ) {
    return hasCustomLlmConfigured(cfg) || keyPool.length > 0;
  }
  return keyPool.length > 0;
}

/**
 * Cleans open-source LLM output before JSON.parse:
 * - Removes `<think>...</think>` reasoning blocks (including multiline / case-insensitive)
 * - Removes ```json ... ``` markdown code fences
 * - Extracts the outermost JSON array `[...]` or object `{...}` if wrapped in conversational text
 */
function stripLlmJsonEnvelope(rawText: string): string {
  let text = String(rawText || '').replace(/^\uFEFF/, '');
  // Strip closed <think>...</think> blocks
  text = text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '');
  // Handle rare case where opening <think> tag was emitted without closing tag before fenced JSON
  if (/<think\b[^>]*>/i.test(text) && !/<\/think>/i.test(text)) {
    const fenceIdx = text.search(/```(?:json)?\s*[\[{]/i);
    if (fenceIdx >= 0) {
      text = text.slice(fenceIdx);
    } else {
      text = text.replace(/<think\b[^>]*>/gi, '');
    }
  }
  text = text.trim();

  // Extract content inside ```json ... ``` or ``` ... ``` fence if present
  const fencedMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch && fencedMatch[1].trim()) {
    text = fencedMatch[1].trim();
  } else {
    text = text
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim();
  }
  return text;
}

export function cleanOpenSourceJsonText(rawText: string): string {
  const text = stripLlmJsonEnvelope(rawText);

  // If already valid JSON, return directly
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      JSON.parse(text);
      return text;
    } catch {
      // fall through to balanced extraction
    }
  }

  // Extract outermost JSON array or object from surrounding prose
  const firstArr = text.indexOf('[');
  const firstObj = text.indexOf('{');
  const candidates: Array<{ start: number; open: string; close: string }> = [];
  if (firstArr >= 0) candidates.push({ start: firstArr, open: '[', close: ']' });
  if (firstObj >= 0) candidates.push({ start: firstObj, open: '{', close: '}' });
  candidates.sort((a, b) => a.start - b.start);

  for (const cand of candidates) {
    const lastClose = text.lastIndexOf(cand.close);
    if (lastClose > cand.start) {
      const slice = text.slice(cand.start, lastClose + 1).trim();
      try {
        JSON.parse(slice);
        return slice;
      } catch {
        // try next candidate
      }
    }
  }

  // Even when malformed or truncated, strip leading prose before first `[` or `{`
  if (candidates.length > 0) {
    const first = candidates[0];
    const lastClose = text.lastIndexOf(first.close);
    if (lastClose > first.start) {
      return text.slice(first.start, lastClose + 1).trim();
    }
    return text.slice(first.start).trim();
  }

  return text || '[]';
}

/**
 * Deterministic state-machine JSON repairer (Stage 2) for malformed LLM responses:
 * - Escapes raw control characters (\n, \r, \t, etc.) inside strings
 * - Escapes unescaped inner double quotes inside string values without breaking key/value boundaries
 * - Removes trailing commas before `}` or `]`
 * - Inserts missing commas (`}{` -> `},{`, adjacent properties/elements)
 * - Trims truncated trailing incomplete object in an array and closes open brackets
 */
export function repairMalformedLlmJson(rawInput: string): string {
  const src = stripLlmJsonEnvelope(rawInput);
  if (!src) return '[]';

  // Trim any leading prose before the first `[` or `{`
  const firstArr = src.indexOf('[');
  const firstObj = src.indexOf('{');
  let startIdx = 0;
  if (firstArr >= 0 && firstObj >= 0) {
    startIdx = Math.min(firstArr, firstObj);
  } else if (firstArr >= 0) {
    startIdx = firstArr;
  } else if (firstObj >= 0) {
    startIdx = firstObj;
  }
  const s = src.slice(startIdx);
  const len = s.length;

  const isWs = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
  const nextNonWsIdx = (from: number): number => {
    let k = from;
    while (k < len && isWs(s[k])) k++;
    return k;
  };

  // Checks whether position `quoteIdx` starts a valid `"propertyKey":` token
  const looksLikeObjectKeyAt = (quoteIdx: number): boolean => {
    if (quoteIdx >= len || s[quoteIdx] !== '"') return false;
    let k = quoteIdx + 1;
    let esc = false;
    while (k < len && k - quoteIdx <= 120) {
      const c = s[k];
      if (esc) {
        esc = false;
        k++;
        continue;
      }
      if (c === '\\') {
        esc = true;
        k++;
        continue;
      }
      if (c === '\n' || c === '\r') return false;
      if (c === '"') {
        const after = nextNonWsIdx(k + 1);
        return after < len && s[after] === ':';
      }
      k++;
    }
    return false;
  };

  type ContainerFrame = {
    kind: '{' | '[';
    phase: 'expectKeyOrEnd' | 'afterKey' | 'expectValue' | 'afterValue';
  };

  const stack: ContainerFrame[] = [];
  const out: string[] = [];
  let inString = false;
  let stringRole: 'key' | 'value' = 'value';
  let escapeNext = false;

  // Track the end of the last complete top-level object inside an array (handles bare `[...]` and `{"scenes":[...]}`)
  let lastCompleteArrayItemLen = -1;
  let lastCompleteArrayCloseSuffix = '';

  const currentFrame = (): ContainerFrame | undefined =>
    stack.length > 0 ? stack[stack.length - 1] : undefined;

  const isClosingQuote = (quotePos: number): boolean => {
    const nextIdx = nextNonWsIdx(quotePos + 1);
    if (nextIdx >= len) return true;
    const nextCh = s[nextIdx];

    if (stringRole === 'key') {
      return nextCh === ':';
    }

    const frame = currentFrame();
    if (!frame) {
      return nextCh === ',' || nextCh === '}' || nextCh === ']';
    }

    if (frame.kind === '{') {
      if (nextCh === '}') return true;
      if (nextCh === ',') {
        const afterComma = nextNonWsIdx(nextIdx + 1);
        if (afterComma >= len) return true;
        const ac = s[afterComma];
        if (ac === '}') return true; // trailing comma before `}`
        if (ac === '"') return looksLikeObjectKeyAt(afterComma);
        return false;
      }
      // Missing comma before next property on the next line/token: `"val" "nextKey":`
      if (nextCh === '"' && looksLikeObjectKeyAt(nextIdx)) {
        return true;
      }
      return false;
    }

    // Inside array `[`
    if (nextCh === ']') return true;
    if (nextCh === ',') {
      const afterComma = nextNonWsIdx(nextIdx + 1);
      if (afterComma >= len) return true;
      const ac = s[afterComma];
      if (ac === ']' || ac === '{' || ac === '[' || ac === '"') return true;
      if (ac === '-' || (ac >= '0' && ac <= '9')) return true;
      if (
        s.startsWith('true', afterComma) ||
        s.startsWith('false', afterComma) ||
        s.startsWith('null', afterComma)
      ) {
        return true;
      }
      return false;
    }
    return false;
  };

  const maybeInsertMissingComma = (nextToken: '{' | '[' | '"' | 'primitive') => {
    const frame = currentFrame();
    if (!frame || frame.phase !== 'afterValue') return;
    out.push(',');
    frame.phase = frame.kind === '{' ? 'expectKeyOrEnd' : 'expectValue';
    void nextToken;
  };

  const recordArrayCompletionIfApplicable = () => {
    // Top-level bare array: stack === ['[']
    if (stack.length === 1 && stack[0].kind === '[') {
      lastCompleteArrayItemLen = out.length;
      lastCompleteArrayCloseSuffix = ']';
    } else if (stack.length === 2 && stack[0].kind === '{' && stack[1].kind === '[') {
      // Wrapper object containing an array: `{"scenes": [ {...}, ...`
      lastCompleteArrayItemLen = out.length;
      lastCompleteArrayCloseSuffix = ']}';
    }
  };

  let i = 0;
  while (i < len) {
    const ch = s[i];

    if (inString) {
      if (escapeNext) {
        // Validate JSON escape character
        if (
          ch === '"' ||
          ch === '\\' ||
          ch === '/' ||
          ch === 'b' ||
          ch === 'f' ||
          ch === 'n' ||
          ch === 'r' ||
          ch === 't'
        ) {
          out.push('\\', ch);
        } else if (ch === 'u' && i + 4 < len && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 1, i + 5))) {
          out.push('\\u', s.slice(i + 1, i + 5));
          i += 4;
        } else if (ch === "'") {
          // `\'` is invalid in JSON; emit literal apostrophe
          out.push("'");
        } else {
          // Escape lone backslash safely
          out.push('\\\\', ch);
        }
        escapeNext = false;
        i++;
        continue;
      }

      if (ch === '\\') {
        escapeNext = true;
        i++;
        continue;
      }

      if (ch === '\r') {
        if (i + 1 < len && s[i + 1] === '\n') i++;
        out.push('\\n');
        i++;
        continue;
      }
      if (ch === '\n') {
        out.push('\\n');
        i++;
        continue;
      }
      if (ch === '\t') {
        out.push('\\t');
        i++;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        out.push('\\u' + code.toString(16).padStart(4, '0'));
        i++;
        continue;
      }

      if (ch === '"') {
        if (isClosingQuote(i)) {
          out.push('"');
          inString = false;
          const frame = currentFrame();
          if (frame) {
            if (stringRole === 'key') {
              frame.phase = 'afterKey';
            } else {
              frame.phase = 'afterValue';
            }
          }
        } else {
          // Unescaped inner double quote inside string value
          out.push('\\"');
        }
        i++;
        continue;
      }

      out.push(ch);
      i++;
      continue;
    }

    // Outside string
    if (isWs(ch)) {
      out.push(ch);
      i++;
      continue;
    }

    // Skip JS-style comments if an LLM emitted them
    if (ch === '/' && i + 1 < len && s[i + 1] === '/') {
      i += 2;
      while (i < len && s[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && i + 1 < len && s[i + 1] === '*') {
      i += 2;
      while (i + 1 < len && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    if (ch === '{') {
      maybeInsertMissingComma('{');
      out.push('{');
      stack.push({ kind: '{', phase: 'expectKeyOrEnd' });
      i++;
      continue;
    }

    if (ch === '[') {
      maybeInsertMissingComma('[');
      out.push('[');
      stack.push({ kind: '[', phase: 'expectValue' });
      i++;
      continue;
    }

    if (ch === '}') {
      if (stack.length > 0 && stack[stack.length - 1].kind === '{') {
        out.push('}');
        stack.pop();
        const parent = currentFrame();
        if (parent) {
          parent.phase = 'afterValue';
          recordArrayCompletionIfApplicable();
        }
      }
      // Stop if root container just closed cleanly
      if (stack.length === 0) {
        break;
      }
      i++;
      continue;
    }

    if (ch === ']') {
      if (stack.length > 0 && stack[stack.length - 1].kind === '[') {
        out.push(']');
        stack.pop();
        const parent = currentFrame();
        if (parent) {
          parent.phase = 'afterValue';
        }
      }
      if (stack.length === 0) {
        break;
      }
      i++;
      continue;
    }

    if (ch === ',') {
      const nextIdx = nextNonWsIdx(i + 1);
      if (nextIdx >= len || s[nextIdx] === '}' || s[nextIdx] === ']') {
        // Trailing comma — omit
        i++;
        continue;
      }
      const frame = currentFrame();
      if (frame) {
        if (frame.phase === 'expectKeyOrEnd' || frame.phase === 'expectValue') {
          // Duplicate comma — omit
          i++;
          continue;
        }
        frame.phase = frame.kind === '{' ? 'expectKeyOrEnd' : 'expectValue';
      }
      out.push(',');
      i++;
      continue;
    }

    if (ch === ':') {
      out.push(':');
      const frame = currentFrame();
      if (frame && frame.kind === '{') {
        frame.phase = 'expectValue';
      }
      i++;
      continue;
    }

    if (ch === '"') {
      maybeInsertMissingComma('"');
      const frame = currentFrame();
      stringRole = frame && frame.kind === '{' && frame.phase === 'expectKeyOrEnd' ? 'key' : 'value';
      inString = true;
      escapeNext = false;
      out.push('"');
      i++;
      continue;
    }

    // Primitive value (number, true, false, null)
    maybeInsertMissingComma('primitive');
    const primStart = i;
    while (i < len && !isWs(s[i]) && s[i] !== ',' && s[i] !== '}' && s[i] !== ']' && s[i] !== ':') {
      i++;
    }
    const token = s.slice(primStart, i);
    out.push(token);
    const frame = currentFrame();
    if (frame) {
      frame.phase = 'afterValue';
    }
  }

  // Handle truncated JSON at EOF
  if (inString || stack.length > 0) {
    if (lastCompleteArrayItemLen > 0) {
      const trimmed = out.slice(0, lastCompleteArrayItemLen).join('').replace(/,\s*$/, '');
      return `${trimmed}${lastCompleteArrayCloseSuffix}`;
    }

    if (inString) {
      if (escapeNext) {
        // drop dangling trailing backslash
      }
      out.push('"');
      inString = false;
    }

    let assembled = out.join('').replace(/,\s*$/, '');
    // Strip dangling incomplete `"key":` at the end of a truncated object
    assembled = assembled.replace(/,?\s*"(?:\\.|[^"\\])*"\s*:\s*$/, '');
    assembled = assembled.replace(/,\s*$/, '');
    for (let k = stack.length - 1; k >= 0; k--) {
      assembled += stack[k].kind === '{' ? '}' : ']';
    }
    return assembled;
  }

  return out.join('');
}

function extractArrayFromParsedJson<T>(parsed: unknown): T[] | null {
  if (Array.isArray(parsed)) {
    return parsed as T[];
  }
  if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>;
    for (const key of ['scenes', 'items', 'alignments', 'chapters', 'entries', 'results', 'data']) {
      if (Array.isArray(rec[key])) {
        return rec[key] as T[];
      }
    }
    for (const val of Object.values(rec)) {
      if (Array.isArray(val)) {
        return val as T[];
      }
    }
  }
  return null;
}

/**
 * Stage 3 (Object-by-Object Rescue): scans raw/malformed JSON array text for individual `{ ... }`
 * scene objects and tries to parse + repair each object independently.
 */
function rescueTopLevelObjectsFromText<T = Record<string, unknown>>(
  rawText: string
): { rescued: T[]; skippedCount: number } {
  const src = stripLlmJsonEnvelope(rawText);
  if (!src) return { rescued: [], skippedCount: 0 };

  // Find candidate `{ ... }` blocks at the object level inside the outer array (or root)
  const firstArr = src.indexOf('[');
  const scanStr = firstArr >= 0 ? src.slice(firstArr + 1) : src;
  const candidates: string[] = [];

  let depth = 0;
  let objStart = -1;
  let inStr = false;
  let esc = false;

  for (let i = 0; i < scanStr.length; i++) {
    const ch = scanStr[i];
    if (inStr) {
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === '\\') {
        esc = true;
        continue;
      }
      if (ch === '"') {
        // Heuristic: stay inside string if this looks like an unescaped inner quote before letters
        let j = i + 1;
        while (j < scanStr.length && (scanStr[j] === ' ' || scanStr[j] === '\t' || scanStr[j] === '\n' || scanStr[j] === '\r')) {
          j++;
        }
        const nextCh = j < scanStr.length ? scanStr[j] : '';
        if (nextCh === ':' || nextCh === ',' || nextCh === '}' || nextCh === ']' || nextCh === '') {
          inStr = false;
        }
      }
      continue;
    }

    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && objStart >= 0) {
          candidates.push(scanStr.slice(objStart, i + 1));
          objStart = -1;
        }
      }
    }
  }

  // Fallback delimiter split if brace scanning yielded fewer than 2 chunks (e.g. a broken brace mid-stream)
  if (candidates.length < 2) {
    const roughChunks = scanStr.split(/\}\s*,?\s*\{/);
    if (roughChunks.length >= 2) {
      candidates.length = 0;
      for (let idx = 0; idx < roughChunks.length; idx++) {
        let part = roughChunks[idx].trim();
        if (!part) continue;
        if (!part.startsWith('{')) {
          const bracePos = part.indexOf('{');
          part = bracePos >= 0 ? part.slice(bracePos) : `{${part}`;
        }
        if (!part.endsWith('}')) {
          const lastBrace = part.lastIndexOf('}');
          part = lastBrace > 0 && idx === roughChunks.length - 1 ? part.slice(0, lastBrace + 1) : `${part}}`;
        }
        candidates.push(part);
      }
    }
  }

  const rescued: T[] = [];
  let skippedCount = 0;

  for (const chunk of candidates) {
    let parsedObj: unknown = null;
    try {
      parsedObj = JSON.parse(chunk);
    } catch {
      try {
        const repairedChunk = repairMalformedLlmJson(chunk);
        parsedObj = JSON.parse(repairedChunk);
      } catch {
        skippedCount++;
        continue;
      }
    }

    if (parsedObj && typeof parsedObj === 'object' && !Array.isArray(parsedObj)) {
      rescued.push(parsedObj as T);
    } else {
      skippedCount++;
    }
  }

  return { rescued, skippedCount };
}

/**
 * General LLM JSON parser (object or array):
 * Stage 1: fast JSON.parse on cleaned text.
 * Stage 2: deterministic state-machine repair + JSON.parse.
 */
export function parseJsonFromLlmResponse<T = unknown>(rawText: string): T {
  const cleaned = cleanOpenSourceJsonText(rawText || '{}');
  // Stage 1: Fast path
  try {
    return JSON.parse(cleaned) as T;
  } catch (stage1Err) {
    // Stage 2: Deterministic JSON repair
    try {
      const repaired = repairMalformedLlmJson(rawText || '{}');
      return JSON.parse(repaired) as T;
    } catch {
      throw stage1Err;
    }
  }
}

/**
 * Armored 3-stage LLM JSON array parser (Stage 4 retry runs in caller `runAnchoredScenePlanWindow`):
 * - Stage 1: Fast `JSON.parse` on cleaned text (zero overhead when valid).
 * - Stage 2: Deterministic state-machine JSON repairer (unescaped inner quotes, raw newlines/tabs,
 *            trailing commas, missing commas, truncated trailing object).
 * - Stage 3: Object-by-object rescue (recovers valid top-level `{ ... }` objects when >= `minRescuedObjects`
 *            succeed and logs `[UYARI]` with recovered vs skipped counts).
 */
export function parseJsonArrayFromLlmResponse<T = Record<string, unknown>>(
  rawText: string,
  options?: { minRescuedObjects?: number }
): T[] {
  const minRescued = Math.max(1, options?.minRescuedObjects ?? 3);
  const cleaned = cleanOpenSourceJsonText(rawText || '[]');

  // Stage 1: Fast JSON.parse
  let stage1Err: unknown = null;
  try {
    const parsed: unknown = JSON.parse(cleaned);
    const arr = extractArrayFromParsedJson<T>(parsed);
    if (arr !== null) return arr;
    return [];
  } catch (err) {
    stage1Err = err;
  }

  // Stage 2: Deterministic state-machine JSON repair
  try {
    const repaired = repairMalformedLlmJson(rawText || '[]');
    const parsed: unknown = JSON.parse(repaired);
    const arr = extractArrayFromParsedJson<T>(parsed);
    if (arr !== null) {
      console.warn(
        `[UYARI] LLM JSON yanıtı deterministik onarıcı (Aşama 2) ile kurtarıldı (${arr.length} öğe).`
      );
      return arr;
    }
  } catch {
    // Fall through to Stage 3
  }

  // Stage 3: Object-by-object rescue
  const { rescued, skippedCount } = rescueTopLevelObjectsFromText<T>(rawText || '[]');
  if (rescued.length >= minRescued) {
    console.warn(
      `[UYARI] LLM JSON dizisi kısmen bozuktu — Aşama 3 obje-obje kurtarıcı ile ${rescued.length} geçerli sahne kurtarıldı, ${skippedCount} bozuk obje atlandı.`
    );
    return rescued;
  }

  throw stage1Err instanceof Error ? stage1Err : new Error(String(stage1Err || 'LLM JSON parse hatası'));
}

function flattenGeminiContentsToText(
  contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents']
): string {
  if (typeof contents === 'string') return contents;
  if (Array.isArray(contents)) {
    return contents
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          if ('text' in part && typeof (part as { text?: unknown }).text === 'string') {
            return (part as { text: string }).text;
          }
          if ('parts' in part && Array.isArray((part as { parts?: unknown[] }).parts)) {
            return ((part as { parts: Array<{ text?: string }> }).parts)
              .map((p) => (typeof p?.text === 'string' ? p.text : ''))
              .join('\n');
          }
        }
        return '';
      })
      .filter(Boolean)
      .join('\n\n');
  }
  if (contents && typeof contents === 'object') {
    if ('text' in contents && typeof (contents as { text?: unknown }).text === 'string') {
      return (contents as { text: string }).text;
    }
    if ('parts' in contents && Array.isArray((contents as { parts?: unknown[] }).parts)) {
      return ((contents as { parts: Array<{ text?: string }> }).parts)
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .join('\n');
    }
  }
  return String(contents ?? '');
}

function flattenSystemInstructionToText(
  sys: Parameters<GoogleGenAI['models']['generateContent']>[0]['config'] extends {
    systemInstruction?: infer S;
  }
    ? S
    : unknown
): string {
  if (!sys) return '';
  if (typeof sys === 'string') return sys;
  return flattenGeminiContentsToText(
    sys as Parameters<GoogleGenAI['models']['generateContent']>[0]['contents']
  );
}

function composeTimeoutAndCancelSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`İstek zaman aşımına uğradı (${Math.round(timeoutMs / 1000)}sn).`));
  }, Math.max(1000, timeoutMs));

  const onExternalAbort = () => {
    controller.abort(
      externalSignal?.reason instanceof Error
        ? externalSignal.reason
        : new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.')
    );
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

async function sleepMsWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    await sleepMs(ms);
    return;
  }
  if (signal.aborted) {
    throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function readStreamedChatResponse(
  res: globalThis.Response,
  protocol: 'ollama_ndjson' | 'openai_sse',
  cleanModel: string,
  signal?: AbortSignal
): Promise<string> {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const isHtml = ct.includes('text/html');
  if (isHtml) {
    const snippet = (await res.text()).slice(0, 160);
    throw new Error(
      `Colab / Özel LLM sunucusu HTML yanıtı döndürdü (tünel kapalı/zaman aşımı olabilir): ${snippet}`
    );
  }

  const contentParts: string[] = [];
  let totalChars = 0;
  let nextLogAt = 2000;

  const pushChunkText = (piece: string) => {
    if (!piece) return;
    contentParts.push(piece);
    totalChars += piece.length;
    while (totalChars >= nextLogAt) {
      console.log(`[colab-stream] ${cleanModel} · ${totalChars} karakter alındı...`);
      nextLogAt += 2000;
    }
  };

  const processLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    if (protocol === 'openai_sse') {
      if (trimmed === 'data: [DONE]' || trimmed === '[DONE]') return;
      if (trimmed.startsWith(':')) return; // SSE comment / keepalive
      const jsonStr = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
      if (!jsonStr || jsonStr === '[DONE]') return;
      let chunk: {
        error?: { message?: string } | string;
        choices?: Array<{
          delta?: { content?: string | null };
          message?: { content?: string | null };
          text?: string | null;
        }>;
      };
      try {
        chunk = JSON.parse(jsonStr);
      } catch {
        return;
      }
      if (chunk.error) {
        const msg =
          typeof chunk.error === 'string' ? chunk.error : chunk.error.message || 'Stream hatası';
        throw new Error(`Colab / Özel LLM akış hatası (${cleanModel}): ${msg}`);
      }
      const deltaText =
        chunk.choices?.[0]?.delta?.content ??
        chunk.choices?.[0]?.message?.content ??
        chunk.choices?.[0]?.text ??
        '';
      if (typeof deltaText === 'string' && deltaText.length > 0) {
        pushChunkText(deltaText);
      }
      return;
    }

    // Ollama NDJSON line
    let obj: {
      error?: string;
      message?: { content?: string | null };
      response?: string | null;
      choices?: Array<{ message?: { content?: string | null }; text?: string | null }>;
    };
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (obj.error) {
      throw new Error(`Ollama akış hatası (${cleanModel}): ${obj.error}`);
    }
    const piece =
      obj.message?.content ??
      obj.response ??
      obj.choices?.[0]?.message?.content ??
      obj.choices?.[0]?.text ??
      '';
    if (typeof piece === 'string' && piece.length > 0) {
      pushChunkText(piece);
    }
  };

  // Fallback if response has no readable stream body
  if (!res.body) {
    const fullText = await res.text();
    for (const line of fullText.split(/\r?\n/)) {
      processLine(line);
    }
    return contentParts.join('').trim();
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const onStreamAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  if (signal) {
    if (signal.aborted) {
      await reader.cancel().catch(() => undefined);
      throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
    }
    signal.addEventListener('abort', onStreamAbort, { once: true });
  }

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nlIdx = buffer.indexOf('\n');
      while (nlIdx >= 0) {
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 1);
        processLine(line);
        nlIdx = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      processLine(buffer);
    }
  } catch (streamErr) {
    if (signal?.aborted || isAutopilotCancelledError(streamErr)) {
      throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
    }
    throw streamErr;
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onStreamAbort);
    }
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  return contentParts.join('').trim();
}

/**
 * Calls any Colab / Ollama / vLLM / OpenAI-compatible server using mandatory streaming (`stream: true`)
 * to prevent Cloudflare Quick Tunnel 100s HTTP 524 timeouts, and disables thinking mode for 3–5x faster
 * structured JSON generation:
 * 1) Tries Ollama native `{base}/api/chat` NDJSON stream with `think: false`, `stream: true`,
 *    `options: { temperature, num_predict }` (falls back to OpenAI on 404/405).
 * 2) Falls back to standard OpenAI `{base}/v1/chat/completions` SSE `stream: true` with
 *    `reasoning_effort: "none"` + `chat_template_kwargs: { enable_thinking: false }`,
 *    retrying once with pure OpenAI `stream: true` if server returns HTTP 400/422.
 */
export async function callOpenAiCompatibleChat(params: {
  baseUrl: string;
  model: string;
  apiKey?: string;
  systemInstruction?: string;
  userPrompt: string;
  imagesBase64?: string[];
  expectJson?: boolean;
  expectJsonArray?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  label?: string;
  signal?: AbortSignal;
}): Promise<{ text: string; rawText: string; modelUsed: string }> {
  const {
    baseUrl,
    model,
    apiKey = '',
    systemInstruction = '',
    userPrompt,
    imagesBase64 = [],
    expectJson = false,
    expectJsonArray = false,
    temperature = 0.25,
    maxTokens = CUSTOM_LLM_MAX_TOKENS,
    timeoutMs = CUSTOM_LLM_TIMEOUT_MS,
    label = 'custom-llm',
    signal,
  } = params;

  if (signal?.aborted) {
    throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
  }

  const normalizedRoot = normalizeOpenAiBaseUrl(baseUrl);
  if (!normalizedRoot) {
    throw new Error('Özel LLM sunucu adresi (URL) boş. Ayarlar > API & Modeller bölümünden girin.');
  }
  const cleanModel = String(model || '').trim();
  if (!cleanModel) {
    throw new Error('Özel LLM model adı boş. Ayarlar > API & Modeller bölümünden model seçin.');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  const jsonReinforcement = expectJson
    ? expectJsonArray
      ? '\n\nZORUNLU ÇIKTI FORMATI: Yanıtın SADECE geçerli bir JSON dizisi ([...]) veya {"items":[...]} nesnesi olsun. Açıklama, markdown veya <think> metni ekleme.'
      : '\n\nZORUNLU ÇIKTI FORMATI: Yanıtın SADECE geçerli saf JSON olsun. Açıklama, markdown veya <think> metni ekleme.'
    : '';

  const cleanImages = Array.isArray(imagesBase64)
    ? imagesBase64.map((b) => String(b || '').trim()).filter(Boolean)
    : [];

  const ollamaMessages: Array<Record<string, unknown>> = [];
  const openAiMessages: Array<Record<string, unknown>> = [];
  if (systemInstruction.trim() || jsonReinforcement) {
    const sysContent = `${systemInstruction.trim()}${jsonReinforcement}`.trim();
    ollamaMessages.push({ role: 'system', content: sysContent });
    openAiMessages.push({ role: 'system', content: sysContent });
  }
  if (cleanImages.length > 0) {
    ollamaMessages.push({ role: 'user', content: userPrompt, images: cleanImages });
    openAiMessages.push({
      role: 'user',
      content: [
        { type: 'text', text: userPrompt },
        ...cleanImages.map((b64) => ({
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${b64}` },
        })),
      ],
    });
  } else {
    ollamaMessages.push({ role: 'user', content: userPrompt });
    openAiMessages.push({ role: 'user', content: userPrompt });
  }

  const effectiveTemp = expectJson ? Math.min(temperature, 0.25) : temperature;
  const effectiveMaxTokens = Math.max(32, maxTokens);

  const extractHttpErrorDetail = async (r: globalThis.Response): Promise<string> => {
    const raw = await r.text().catch(() => '');
    let detail = raw.slice(0, 260);
    try {
      const errJson = JSON.parse(raw) as { error?: { message?: string } | string };
      if (typeof errJson?.error === 'string') detail = errJson.error;
      else if (typeof errJson?.error?.message === 'string') detail = errJson.error.message;
    } catch {
      // keep raw snippet
    }
    return detail;
  };

  let rawContent = '';
  let usedOllamaNative = false;

  // Stage 1: Try Ollama native `/api/chat` NDJSON stream with `think: false` (fastest & avoids Cloudflare 524)
  const ollamaChatUrl = `${normalizedRoot}/api/chat`;
  const sendOllamaChat = async (includeThinkFalse: boolean): Promise<globalThis.Response> => {
    if (signal?.aborted) {
      throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
    }
    const payload: Record<string, unknown> = {
      model: cleanModel,
      messages: ollamaMessages,
      stream: true,
      options: {
        temperature: effectiveTemp,
        num_predict: effectiveMaxTokens,
      },
    };
    if (includeThinkFalse) {
      payload.think = false;
    }
    const composed = composeTimeoutAndCancelSignal(timeoutMs, signal);
    try {
      return await fetch(ollamaChatUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: composed.signal,
      });
    } finally {
      composed.cleanup();
    }
  };

  let fallbackToOpenAi = false;
  try {
    let ollamaRes = await sendOllamaChat(true);
    if (ollamaRes.status === 400 || ollamaRes.status === 422) {
      const detail400 = await extractHttpErrorDetail(ollamaRes);
      if (isContextLengthErrorText(detail400)) {
        throw new ContextLengthExceededError(
          `Colab / Ollama bağlam sınırı aşıldı (CONTEXT_LENGTH_EXCEEDED · HTTP ${ollamaRes.status} · ${cleanModel}): ${detail400}`
        );
      }
      // Older Ollama versions might reject `think: false`; retry `/api/chat` once without `think`
      console.warn(
        `[${label}] Ollama /api/chat think=false için HTTP ${ollamaRes.status} döndürdü; think alanı olmadan akış deneniyor...`
      );
      ollamaRes = await sendOllamaChat(false);
    }

    if (ollamaRes.status === 404 || ollamaRes.status === 405) {
      // Non-Ollama OpenAI server (vLLM, LM Studio, etc.) -> fall back cleanly to /v1/chat/completions
      await ollamaRes.text().catch(() => '');
      fallbackToOpenAi = true;
    } else if (!ollamaRes.ok) {
      const ct = (ollamaRes.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html') && ollamaRes.status < 500) {
        await ollamaRes.text().catch(() => '');
        fallbackToOpenAi = true;
      } else {
        const detail = await extractHttpErrorDetail(ollamaRes);
        if (isContextLengthErrorText(detail)) {
          throw new ContextLengthExceededError(
            `Colab / Ollama bağlam sınırı aşıldı (CONTEXT_LENGTH_EXCEEDED · HTTP ${ollamaRes.status} · ${cleanModel}): ${detail}`
          );
        }
        const err = new Error(
          `Colab / Ollama hatası (HTTP ${ollamaRes.status} · ${cleanModel}): ${detail}`
        ) as Error & { status?: number };
        err.status = ollamaRes.status;
        throw err;
      }
    } else {
      rawContent = await readStreamedChatResponse(ollamaRes, 'ollama_ndjson', cleanModel, signal);
      usedOllamaNative = true;
    }
  } catch (ollamaErr) {
    if (isAutopilotCancelledError(ollamaErr) || signal?.aborted) {
      throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
    }
    if (isContextLengthExceededError(ollamaErr)) {
      throw ollamaErr;
    }
    if (
      ollamaErr instanceof Error &&
      /^Colab \/ Ollama hatası|^Ollama akış hatası/.test(ollamaErr.message)
    ) {
      throw ollamaErr;
    }
    const msg = ollamaErr instanceof Error ? ollamaErr.message : String(ollamaErr);
    throw new Error(`Colab / Özel LLM sunucusuna ulaşılamadı (${normalizedRoot}): ${msg}`);
  }

  // Stage 2: Standard OpenAI `/v1/chat/completions` SSE `stream: true` fallback (vLLM / LM Studio / OpenAI proxies)
  if (!usedOllamaNative && fallbackToOpenAi) {
    const chatUrl = `${normalizedRoot}/v1/chat/completions`;
    const tryJsonObjectFormat = expectJson && !expectJsonArray;

    const sendOpenAiStream = async (includeExtras: boolean): Promise<globalThis.Response> => {
      if (signal?.aborted) {
        throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
      }
      const bodyPayload: Record<string, unknown> = {
        model: cleanModel,
        messages: openAiMessages,
        temperature: effectiveTemp,
        max_tokens: effectiveMaxTokens,
        stream: true,
      };
      if (includeExtras) {
        bodyPayload.reasoning_effort = 'none';
        bodyPayload.chat_template_kwargs = { enable_thinking: false };
        if (tryJsonObjectFormat) {
          bodyPayload.response_format = { type: 'json_object' };
        }
      }
      const composed = composeTimeoutAndCancelSignal(timeoutMs, signal);
      try {
        return await fetch(chatUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(bodyPayload),
          signal: composed.signal,
        });
      } finally {
        composed.cleanup();
      }
    };

    let res: globalThis.Response;
    try {
      res = await sendOpenAiStream(true);
      if (res.status === 400 || res.status === 422) {
        const detail400 = await extractHttpErrorDetail(res);
        if (isContextLengthErrorText(detail400)) {
          throw new ContextLengthExceededError(
            `Colab / Özel LLM bağlam sınırı aşıldı (CONTEXT_LENGTH_EXCEEDED · HTTP ${res.status} · ${cleanModel}): ${detail400}`
          );
        }
        console.warn(
          `[${label}] Özel LLM /v1/chat/completions ekstra alanlar için HTTP ${res.status} döndürdü; saf OpenAI stream=true ile tekrar deneniyor...`
        );
        res = await sendOpenAiStream(false);
      }
    } catch (netErr) {
      if (isAutopilotCancelledError(netErr) || signal?.aborted) {
        throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
      }
      if (isContextLengthExceededError(netErr)) {
        throw netErr;
      }
      const msg = netErr instanceof Error ? netErr.message : String(netErr);
      throw new Error(`Colab / Özel LLM sunucusuna ulaşılamadı (${normalizedRoot}): ${msg}`);
    }

    if (!res.ok) {
      const detail = await extractHttpErrorDetail(res);
      if (isContextLengthErrorText(detail)) {
        throw new ContextLengthExceededError(
          `Colab / Özel LLM bağlam sınırı aşıldı (CONTEXT_LENGTH_EXCEEDED · HTTP ${res.status} · ${cleanModel}): ${detail}`
        );
      }
      const err = new Error(
        `Colab / Özel LLM hatası (HTTP ${res.status} · ${cleanModel}): ${detail}`
      ) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }

    rawContent = await readStreamedChatResponse(res, 'openai_sse', cleanModel, signal);
  }

  if (!rawContent) {
    throw new Error(`Colab / Özel LLM (${cleanModel}) boş yanıt döndürdü.`);
  }

  const cleanedText = expectJson
    ? cleanOpenSourceJsonText(rawContent)
    : rawContent.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '').trim();

  return {
    text: cleanedText,
    rawText: rawContent,
    modelUsed: `Colab · ${cleanModel}`,
  };
}

interface GeminiFailoverCallParams {
  keyPool: string[];
  requestedModel?: string;
  contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
  config?: Parameters<GoogleGenAI['models']['generateContent']>[0]['config'];
  label?: string;
  retryWaitRangeMs?: [number, number];
  prioritizeFirstKey?: boolean;
  llmConfig?: ResolvedLlmRequestConfig;
  allowFlashFallback?: boolean;
  signal?: AbortSignal;
  propagateContextLengthError?: boolean;
  _testHooks?: {
    generateGeminiContent?: (args: {
      apiKey: string;
      model: string;
      contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
      config?: Parameters<GoogleGenAI['models']['generateContent']>[0]['config'];
    }) => Promise<Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>>;
    callCustomChat?: typeof callOpenAiCompatibleChat;
  };
}

const GEMINI_KEY_COOLDOWN_MS = 60_000; // 60s temporary cooldown when a key hits 429
const geminiKeyCooldownUntil = new Map<string, number>();
let geminiKeyRoundRobinCursor = 0;

export function markGeminiKeyCooldown(apiKey: string, durationMs = GEMINI_KEY_COOLDOWN_MS): void {
  if (!apiKey) return;
  geminiKeyCooldownUntil.set(apiKey, Date.now() + Math.max(1000, durationMs));
}

export function isGeminiKeyOnCooldown(apiKey: string, now = Date.now()): boolean {
  const until = geminiKeyCooldownUntil.get(apiKey);
  if (!until) return false;
  if (now >= until) {
    geminiKeyCooldownUntil.delete(apiKey);
    return false;
  }
  return true;
}

export function resetGeminiKeyPoolStateForTests(): void {
  geminiKeyCooldownUntil.clear();
  geminiKeyRoundRobinCursor = 0;
}

/**
 * Orders the key pool using round-robin cursor while deprioritizing keys currently on 60s cooldown.
 * Ready (non-cooling) keys are always tried first so a 429 key rests for 60s without blocking calls.
 */
export function buildRoundRobinKeyOrder(
  keyPool: string[],
  prioritizeFirstKey = false,
  now = Date.now()
): Array<{ apiKey: string; origIdx: number; onCooldown: boolean; cooldownRemainingMs: number }> {
  const len = keyPool.length;
  if (len === 0) return [];

  const startOffset = len > 0 ? geminiKeyRoundRobinCursor % len : 0;
  const rawOrder: number[] = [];

  if (prioritizeFirstKey) {
    rawOrder.push(0);
    const restCount = len - 1;
    if (restCount > 0) {
      const restStart = geminiKeyRoundRobinCursor % restCount;
      for (let i = 0; i < restCount; i++) {
        rawOrder.push(1 + ((restStart + i) % restCount));
      }
    }
  } else {
    for (let i = 0; i < len; i++) {
      rawOrder.push((startOffset + i) % len);
    }
  }

  const ready: Array<{ apiKey: string; origIdx: number; onCooldown: boolean; cooldownRemainingMs: number }> = [];
  const cooling: Array<{ apiKey: string; origIdx: number; onCooldown: boolean; cooldownRemainingMs: number }> = [];

  for (const origIdx of rawOrder) {
    const apiKey = keyPool[origIdx];
    const until = geminiKeyCooldownUntil.get(apiKey) || 0;
    const rem = Math.max(0, until - now);
    if (rem > 0) {
      cooling.push({ apiKey, origIdx, onCooldown: true, cooldownRemainingMs: rem });
    } else {
      if (until > 0) geminiKeyCooldownUntil.delete(apiKey);
      ready.push({ apiKey, origIdx, onCooldown: false, cooldownRemainingMs: 0 });
    }
  }

  // Sort cooling keys by soonest expiry in case every key is currently cooling down
  cooling.sort((a, b) => a.cooldownRemainingMs - b.cooldownRemainingMs);
  return [...ready, ...cooling];
}

/**
 * Executes a Gemini `generateContent` request with smart round-robin multi-key rotation,
 * 60-second per-key 429 cooldown, and automatic model failover:
 * - On `429 RESOURCE_EXHAUSTED`, places the key on 60s cooldown and IMMEDIATELY switches
 *   to the next available (non-cooling) key without sleeping.
 * - On `503 UNAVAILABLE` (or transient 502/504), rotates to the next available key with
 *   brief pacing.
 * - If all keys remain overloaded/rate-limited on the current model, automatically falls back
 *   through the model chain: `gemini-4-hydrogen` -> `gemini-3.1-flash-lite` -> `gemini-3.8-flash`.
 */
export async function generateContentWithKeyAndModelFailover(
  params: GeminiFailoverCallParams
): Promise<{
  response: Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>;
  modelUsed: string;
  keyIndexUsed: number;
  attempts: number;
}> {
  const {
    keyPool,
    requestedModel,
    contents,
    config,
    label = 'gemini',
    retryWaitRangeMs = [2500, 5000],
    prioritizeFirstKey = false,
    llmConfig,
    signal,
    propagateContextLengthError = false,
    _testHooks,
  } = params;

  // Strict guardrail: NEVER silently fall back to Flash models unless explicitly approved!
  const allowFlashFallback = params.allowFlashFallback === true || llmConfig?.allowFlashFallback === true;

  if (signal?.aborted) {
    throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
  }

  const throwFlashApprovalRequired = (detailReason?: string): never => {
    const logLine =
      '[UYARI] Hydrogen ve Colab şu an meşgul; kullanıcı onayı olmadan Flash kullanılmadı.';
    console.warn(logLine);
    studioLogger.warn(
      label,
      'Hydrogen ve Colab şu an meşgul; kullanıcı onayı olmadan Flash kullanılmadı.',
      {
        ...(detailReason ? { detail: detailReason.slice(0, 180) } : {}),
        provider: llmConfig?.provider || 'gemini',
      }
    );
    throw new FlashApprovalRequiredError(
      'Hem Gemini Hydrogen hem Colab şu an meşgul/ulaşılamıyor. Sistem sizin izniniz olmadan Flash modeline geçmedi.',
      detailReason
    );
  };

  const extractInlineImagesFromContents = (rawContents: unknown): string[] => {
    const out: string[] = [];
    const visit = (node: unknown) => {
      if (!node) return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      if (typeof node === 'object') {
        const obj = node as Record<string, unknown>;
        if (obj.inlineData && typeof obj.inlineData === 'object') {
          const inline = obj.inlineData as Record<string, unknown>;
          const mime = String(inline.mimeType || '').toLowerCase();
          const data = String(inline.data || '').trim();
          if (data && mime.startsWith('image/')) {
            out.push(data);
          }
        }
        if (Array.isArray(obj.parts)) {
          visit(obj.parts);
        }
      }
    };
    visit(rawContents);
    return out;
  };

  const callStartMs = Date.now();
  let fallbackFrom: string | undefined;
  let fallbackReason: string | undefined;
  let customFailedDetail = '';

  const tryInvokeCustomOpenAi = async () => {
    if (signal?.aborted) {
      throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
    }
    const customStartMs = Date.now();
    const expectJson = config?.responseMimeType === 'application/json';
    const schemaType = (config?.responseSchema as { type?: unknown } | undefined)?.type;
    const expectJsonArray = expectJson && schemaType === Type.ARRAY;
    const sysText = flattenSystemInstructionToText(config?.systemInstruction);
    const userText = flattenGeminiContentsToText(contents);
    const imagesBase64 = extractInlineImagesFromContents(contents);

    const customChatFn = _testHooks?.callCustomChat ?? callOpenAiCompatibleChat;
    const customRes = await customChatFn({
      baseUrl: llmConfig!.customBaseUrl,
      model: llmConfig!.customModel,
      apiKey: llmConfig!.customApiKey,
      systemInstruction: sysText,
      userPrompt: userText,
      ...(imagesBase64.length > 0 ? { imagesBase64 } : {}),
      expectJson,
      expectJsonArray,
      temperature: expectJson ? 0.3 : 0.4,
      maxTokens: CUSTOM_LLM_MAX_TOKENS,
      timeoutMs: CUSTOM_LLM_TIMEOUT_MS,
      label,
      signal,
    });
    studioLogger.llm(label, fallbackFrom ? 'Yedek Colab/Özel LLM yanıt verdi' : 'Colab/Özel LLM yanıt verdi', {
      durationMs: Date.now() - customStartMs,
      context: {
        provider: 'custom_openai',
        model: customRes.modelUsed,
        ...(fallbackFrom ? { fallbackFrom } : {}),
        ...(fallbackReason ? { fallbackReason } : {}),
      },
    });
    return {
      response: {
        text: customRes.text,
      } as Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>,
      modelUsed: customRes.modelUsed,
      keyIndexUsed: -1,
      attempts: 1,
    };
  };

  // Central LLM Router: support Colab / Ollama / vLLM (OpenAI-compatible) directly or with Gemini Hydrogen fallback
  if (
    llmConfig &&
    (llmConfig.provider === 'custom_openai' ||
      llmConfig.provider === 'custom_with_gemini_fallback')
  ) {
    const customReady = hasCustomLlmConfigured(llmConfig);
    if (!customReady) {
      if (llmConfig.provider === 'custom_openai') {
        throw new Error(
          'Colab / Özel LLM seçili ancak Sunucu URL veya Model Adı eksik. Ayarlar > API & Modeller bölümünden doldurun.'
        );
      }
    } else {
      try {
        return await tryInvokeCustomOpenAi();
      } catch (customErr) {
        if (isAutopilotCancelledError(customErr) || signal?.aborted) {
          throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
        }
        if (propagateContextLengthError && isContextLengthExceededError(customErr)) {
          throw customErr;
        }
        if (llmConfig.provider === 'custom_openai') {
          studioLogger.error(label, `Colab/Özel LLM hatası: ${customErr instanceof Error ? customErr.message : String(customErr)}`, customErr, {
            provider: 'custom_openai',
            model: llmConfig.customModel,
            durationMs: Date.now() - callStartMs,
          });
          throw customErr;
        }
        const customErrMsg = customErr instanceof Error ? customErr.message : String(customErr);
        customFailedDetail = customErrMsg;
        const fallbackGeminiModel =
          buildGeminiModelFailoverChain(requestedModel, { allowFlashFallback })[0] || 'gemini-4-hydrogen';
        fallbackFrom = `custom/${llmConfig.customModel}`;
        fallbackReason = customErrMsg.slice(0, 120);
        studioLogger.llm(
          label,
          `Colab (${llmConfig.customModel}) erişilemedi → yedek Gemini (${fallbackGeminiModel}) deneniyor`,
          {
            context: {
              provider: 'gemini',
              model: fallbackGeminiModel,
              fallbackFrom,
              fallbackReason,
            },
          }
        );
      }
    }
  }

  const useGeminiThenCustomFallback = Boolean(
    llmConfig &&
      llmConfig.provider === 'gemini_with_custom_fallback' &&
      hasCustomLlmConfigured(llmConfig)
  );
  let customFallbackAlreadyTried = false;

  if (!Array.isArray(keyPool) || keyPool.length === 0) {
    if (useGeminiThenCustomFallback) {
      try {
        return await tryInvokeCustomOpenAi();
      } catch (colabErr) {
        if (isAutopilotCancelledError(colabErr) || signal?.aborted) {
          throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
        }
        if (propagateContextLengthError && isContextLengthExceededError(colabErr)) {
          throw colabErr;
        }
        throw colabErr;
      }
    }
    throw new Error(
      'Gemini API anahtarı bulunamadı. Ayarlar penceresinden anahtar girin, GEMINI_API_KEY tanımlayın, media-library/api_keys.txt dosyasına aktif anahtar ekleyin veya Colab / Özel Sunucu seçin.'
    );
  }

  const modelChain = buildGeminiModelFailoverChain(requestedModel, { allowFlashFallback });
  const invalidKeyIndices = new Set<number>();
  const minWaitMs = Math.max(200, retryWaitRangeMs[0]);
  const maxWaitMs = Math.max(minWaitMs, retryWaitRangeMs[1]);
  let attempts = 0;
  let lastErr: unknown = new Error('Gemini API isteği başarısız oldu.');
  let hadRetryableOrBusyFailure = false;

  for (let mIdx = 0; mIdx < modelChain.length; mIdx++) {
    if (signal?.aborted) {
      throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
    }
    const currentModel = modelChain[mIdx];
    const orderedKeys = buildRoundRobinKeyOrder(keyPool, prioritizeFirstKey);
    // Prefer only ready keys when at least one ready key exists; otherwise try up to 2 cooling keys
    const readyKeys = orderedKeys.filter((k) => !k.onCooldown && !invalidKeyIndices.has(k.origIdx));
    const baseKeysToTry =
      readyKeys.length > 0
        ? readyKeys
        : orderedKeys.filter((k) => !invalidKeyIndices.has(k.origIdx)).slice(0, Math.min(2, orderedKeys.length));
    // In `gemini_with_custom_fallback` mode on primary Hydrogen (mIdx === 0), try at most 2 keys
    // before jumping directly to Colab GPU instead of waiting across all keys or dropping to flash-lite.
    const keysToTry =
      useGeminiThenCustomFallback && mIdx === 0 && !customFallbackAlreadyTried
        ? baseKeysToTry.slice(0, Math.min(2, baseKeysToTry.length))
        : baseKeysToTry;

    let primaryRetryableFailures = 0;

    for (let kStep = 0; kStep < keysToTry.length; kStep++) {
      if (signal?.aborted) {
        throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
      }
      const entry = keysToTry[kStep];
      const keyIdx = entry.origIdx;
      const apiKey = entry.apiKey;
      if (invalidKeyIndices.has(keyIdx)) continue;

      attempts += 1;

      try {
        const callGemini = async () => {
          if (_testHooks?.generateGeminiContent) {
            return await _testHooks.generateGeminiContent({
              apiKey,
              model: currentModel,
              contents,
              ...(config ? { config } : {}),
            });
          }
          const ai = createGenAIClient(apiKey);
          const effectiveConfig = signal
            ? ({ ...(config || {}), abortSignal: signal } as typeof config)
            : config;
          return await ai.models.generateContent({
            model: currentModel,
            contents,
            ...(effectiveConfig ? { config: effectiveConfig } : {}),
          });
        };
        const response = await callGemini();
        if (signal?.aborted) {
          throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
        }
        // Advance round-robin cursor so subsequent calls spread load across all active keys
        geminiKeyRoundRobinCursor = (keyIdx + 1) % keyPool.length;
        const usedFallback = Boolean(fallbackFrom) || mIdx > 0;
        studioLogger.llm(
          label,
          usedFallback ? `Yedek Gemini yanıt verdi (deneme #${attempts})` : `Gemini yanıt verdi`,
          {
            durationMs: Date.now() - callStartMs,
            context: {
              provider: 'gemini',
              model: currentModel,
              key: `#${keyIdx + 1}/${keyPool.length}`,
              ...(usedFallback ? { fallbackFrom: fallbackFrom || modelChain[0] } : {}),
              ...(fallbackReason ? { fallbackReason } : {}),
            },
          }
        );
        return {
          response,
          modelUsed: currentModel,
          keyIndexUsed: keyIdx,
          attempts,
        };
      } catch (err) {
        if (isAutopilotCancelledError(err) || signal?.aborted) {
          throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
        }
        lastErr = err;
        const parsed = parseErrorStatus(err);
        const rawErrMsg = err instanceof Error ? err.message : String(err || '');
        const isInvalidKey =
          parsed.upstreamStatus === 401 ||
          parsed.upstreamStatus === 403 ||
          /API_KEY_INVALID|API key not valid/i.test(rawErrMsg);

        if (isInvalidKey) {
          invalidKeyIndices.add(keyIdx);
          studioLogger.warn(
            label,
            `Gemini anahtar #${keyIdx + 1}/${keyPool.length} yetkisiz/geçersiz (${parsed.upstreamStatus}); sıradaki anahtara geçiliyor`,
            { provider: 'gemini', model: currentModel }
          );
          continue;
        }

        if (parsed.upstreamStatus === 404) {
          hadRetryableOrBusyFailure = true;
          fallbackFrom = fallbackFrom || currentModel;
          fallbackReason = '404 model bulunamadı';
          studioLogger.warn(
            label,
            `Model '${currentModel}' bulunamadı (404); yedek modele geçiliyor`,
            { provider: 'gemini', model: currentModel }
          );
          break;
        }

        const isRateLimit429 =
          parsed.upstreamStatus === 429 || parsed.code === 'RESOURCE_EXHAUSTED';
        const isTransientBusy =
          parsed.upstreamStatus === 503 ||
          parsed.upstreamStatus === 502 ||
          parsed.upstreamStatus === 504 ||
          parsed.code === 'UNAVAILABLE';
        const isNetworkError =
          /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|socket|timeout|network/i.test(
            rawErrMsg
          );

        if (!isRateLimit429 && !isTransientBusy && !(useGeminiThenCustomFallback && isNetworkError)) {
          throw err;
        }

        hadRetryableOrBusyFailure = true;

        if (isRateLimit429) {
          markGeminiKeyCooldown(apiKey, GEMINI_KEY_COOLDOWN_MS);
          geminiKeyRoundRobinCursor = (keyIdx + 1) % keyPool.length;
        }

        if (useGeminiThenCustomFallback && mIdx === 0 && !customFallbackAlreadyTried) {
          primaryRetryableFailures += 1;
          const hasAnotherKeyTry = kStep + 1 < keysToTry.length;
          if (primaryRetryableFailures >= 2 || !hasAnotherKeyTry) {
            const reasonParts = [
              parsed.upstreamStatus ? String(parsed.upstreamStatus) : 'ağ hatası',
              parsed.code || '',
            ].filter(Boolean);
            fallbackFrom = currentModel;
            fallbackReason = reasonParts.join(' ');
            studioLogger.llm(
              label,
              `${currentModel} erişilemedi → Colab (${llmConfig!.customModel}) geçiş yapılıyor`,
              {
                context: {
                  provider: 'custom_openai',
                  model: llmConfig!.customModel,
                  fallbackFrom,
                  fallbackReason,
                },
              }
            );
            break;
          }
          studioLogger.warn(
            label,
            `${currentModel} anahtar #${keyIdx + 1} erişilemedi (${parsed.upstreamStatus || 'ağ'}) → 2. anahtar deneniyor`,
            { provider: 'gemini', model: currentModel }
          );
          if (!isRateLimit429) {
            await sleepMsWithSignal(Math.min(1200, minWaitMs), signal);
          }
          continue;
        }

        const hasAnotherKeyTry = kStep + 1 < keysToTry.length;
        const hasAnotherModel = mIdx + 1 < modelChain.length;

        if (isRateLimit429) {
          if (hasAnotherKeyTry) {
            studioLogger.warn(
              label,
              `${currentModel} · Anahtar #${keyIdx + 1}/${keyPool.length} 429 (60sn soğuma) → sıradaki anahtara geçiliyor`,
              { provider: 'gemini', model: currentModel }
            );
            continue;
          }
          if (hasAnotherModel) {
            const nextModel = modelChain[mIdx + 1];
            fallbackFrom = fallbackFrom || currentModel;
            fallbackReason = '429 kota dolu';
            studioLogger.llm(
              label,
              `${currentModel} tüm anahtarlarda 429 → yedek model '${nextModel}' deneniyor`,
              {
                context: {
                  provider: 'gemini',
                  model: nextModel,
                  fallbackFrom,
                  fallbackReason,
                },
              }
            );
            await sleepMsWithSignal(1000, signal);
          }
          continue;
        }

        // 503 UNAVAILABLE / 502 / 504
        if (hasAnotherKeyTry) {
          const waitSpan = maxWaitMs - minWaitMs;
          const pacedWaitMs = Math.min(
            maxWaitMs,
            minWaitMs + Math.round((waitSpan * Math.min(kStep + 1, 3)) / 3)
          );
          studioLogger.warn(
            label,
            `${currentModel} · Anahtar #${keyIdx + 1}/${keyPool.length} yoğun (${parsed.upstreamStatus} ${parsed.code || ''}) → ${(pacedWaitMs / 1000).toFixed(1)}sn sonra sonraki anahtar`,
            { provider: 'gemini', model: currentModel }
          );
          await sleepMsWithSignal(pacedWaitMs, signal);
          continue;
        }

        if (hasAnotherModel) {
          const nextModel = modelChain[mIdx + 1];
          fallbackFrom = fallbackFrom || currentModel;
          fallbackReason = `${parsed.upstreamStatus || '503'} yoğun`;
          studioLogger.llm(
            label,
            `${currentModel} tüm anahtarlarda yoğun → yedek model '${nextModel}' deneniyor`,
            {
              context: {
                provider: 'gemini',
                model: nextModel,
                fallbackFrom,
                fallbackReason,
              },
            }
          );
          await sleepMsWithSignal(minWaitMs, signal);
        }
      }
    }

    // After primary Hydrogen fails in `gemini_with_custom_fallback` mode, jump DIRECTLY to Colab!
    // NEVER silently fall through to Flash models unless allowFlashFallback === true!
    if (useGeminiThenCustomFallback && mIdx === 0 && !customFallbackAlreadyTried) {
      customFallbackAlreadyTried = true;
      try {
        const colabRes = await tryInvokeCustomOpenAi();
        return {
          ...colabRes,
          attempts: attempts + 1,
        };
      } catch (colabErr) {
        if (isAutopilotCancelledError(colabErr) || signal?.aborted) {
          throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
        }
        if (propagateContextLengthError && isContextLengthExceededError(colabErr)) {
          throw colabErr;
        }
        const colabMsg = colabErr instanceof Error ? colabErr.message : String(colabErr || 'Colab erişilemedi');
        customFailedDetail = colabMsg;
        if (!allowFlashFallback) {
          throwFlashApprovalRequired(colabMsg);
        }
        const nextFallbackModel = modelChain[1] || 'gemini-3.1-flash-lite';
        fallbackFrom = `custom/${llmConfig!.customModel}`;
        fallbackReason = colabMsg.slice(0, 100);
        studioLogger.llm(
          label,
          `Colab (${llmConfig!.customModel}) erişilemedi → kullanıcı onaylı yedek Gemini (${nextFallbackModel}) deneniyor`,
          {
            context: {
              provider: 'gemini',
              model: nextFallbackModel,
              fallbackFrom,
              fallbackReason,
            },
          }
        );
      }
    }

    if (invalidKeyIndices.size >= keyPool.length) {
      break;
    }
  }

  if (!allowFlashFallback && (hadRetryableOrBusyFailure || Boolean(customFailedDetail))) {
    const detail = [
      customFailedDetail ? `Colab: ${customFailedDetail.slice(0, 100)}` : '',
      lastErr instanceof Error ? `Hydrogen: ${lastErr.message.slice(0, 100)}` : '',
    ]
      .filter(Boolean)
      .join(' | ');
    throwFlashApprovalRequired(detail);
  }

  throw lastErr;
}

// ---------------------------------------------------------------------------
// 📊 Canlı Otopilot İlerleme Takibi (Bellek-içi, 0-disk, gürültüsüz polling)
// ---------------------------------------------------------------------------
export interface AutopilotProgressState {
  active: boolean;
  taskId?: string;
  phase?: string;
  completed: number;
  total: number;
  batchIndex?: number;
  totalBatches?: number;
  stageProgress?: number;
  currentItem?: string;
  startedAt?: number;
  updatedAt?: number;
  etaSeconds?: number | null;
}

interface AutopilotProgressInternalMeta {
  token: string;
  lastCompleted: number;
  lastCompletedAt: number;
  emaMsPerItem: number | null;
}

export const autopilotProgressMap = new Map<string, AutopilotProgressState>();
const autopilotProgressMetaMap = new Map<string, AutopilotProgressInternalMeta>();

// ---------------------------------------------------------------------------
// ⏹️ Anında Otopilot Backend İptal Kaydı (Slug bazlı cancel set + AbortController haritası)
// ---------------------------------------------------------------------------
export const autopilotCancelSet = new Set<string>();
const autopilotAbortControllers = new Map<string, Set<AbortController>>();

export function isAutopilotCancelled(slug?: string): boolean {
  const clean = String(slug || '').trim();
  return Boolean(clean && autopilotCancelSet.has(clean));
}

export function clearAutopilotCancel(slug?: string): void {
  const clean = String(slug || '').trim();
  if (!clean) return;
  autopilotCancelSet.delete(clean);
}

export function registerAutopilotAbortController(slug: string): AbortController {
  const clean = String(slug || '').trim();
  const ctrl = new AbortController();
  if (clean) {
    if (autopilotCancelSet.has(clean)) {
      ctrl.abort(new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.'));
    } else {
      let set = autopilotAbortControllers.get(clean);
      if (!set) {
        set = new Set<AbortController>();
        autopilotAbortControllers.set(clean, set);
      }
      set.add(ctrl);
    }
  }
  return ctrl;
}

export function unregisterAutopilotAbortController(slug: string, ctrl: AbortController): void {
  const clean = String(slug || '').trim();
  if (!clean) return;
  const set = autopilotAbortControllers.get(clean);
  if (set) {
    set.delete(ctrl);
    if (set.size === 0) autopilotAbortControllers.delete(clean);
  }
}

export function cancelAutopilotForSlug(slug: string): { abortedCount: number } {
  const clean = String(slug || '').trim();
  if (!clean) return { abortedCount: 0 };
  autopilotCancelSet.add(clean);
  let abortedCount = 0;
  const set = autopilotAbortControllers.get(clean);
  if (set) {
    for (const ctrl of Array.from(set)) {
      if (!ctrl.signal.aborted) {
        ctrl.abort(new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.'));
        abortedCount += 1;
      }
    }
    autopilotAbortControllers.delete(clean);
  }
  const currentProgress = autopilotProgressMap.get(clean);
  if (currentProgress && currentProgress.active) {
    autopilotProgressMap.set(clean, {
      ...currentProgress,
      active: false,
      phase: 'İptal edildi',
      updatedAt: Date.now(),
      etaSeconds: 0,
    });
  }
  return { abortedCount };
}

export function computeProgressEtaSeconds(params: {
  completed: number;
  total: number;
  startedAt: number;
  now?: number;
  emaMsPerItem?: number | null;
  stageProgress?: number;
}): number | null {
  const { completed, total, startedAt, now = Date.now(), emaMsPerItem, stageProgress } = params;
  const elapsedMs = Math.max(0, now - startedAt);

  if (typeof stageProgress === 'number' && Number.isFinite(stageProgress)) {
    if (stageProgress >= 0.995) return 0;
    if (stageProgress > 0.02 && elapsedMs >= 300) {
      const remainingMs = (elapsedMs * (1 - stageProgress)) / stageProgress;
      return Math.max(1, Math.round(remainingMs / 1000));
    }
  }

  if (total <= 0) return null;
  if (completed >= total) return 0;
  if (completed <= 0) return null;

  const remaining = Math.max(0, total - completed);
  const msPerItem =
    typeof emaMsPerItem === 'number' && Number.isFinite(emaMsPerItem) && emaMsPerItem > 0
      ? emaMsPerItem
      : elapsedMs / completed;
  if (!Number.isFinite(msPerItem) || msPerItem <= 0) return null;
  return Math.max(1, Math.round((msPerItem * remaining) / 1000));
}

export function startAutopilotProgress(
  slug: string,
  params: {
    taskId: string;
    phase: string;
    total: number;
    currentItem?: string;
    batchIndex?: number;
    totalBatches?: number;
    stageProgress?: number;
  }
): string {
  const now = Date.now();
  const token = `${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const safeTotal = Math.max(0, Math.round(params.total));
  autopilotProgressMap.set(slug, {
    active: true,
    taskId: params.taskId,
    phase: params.phase,
    completed: 0,
    total: safeTotal,
    ...(typeof params.batchIndex === 'number' ? { batchIndex: params.batchIndex } : {}),
    ...(typeof params.totalBatches === 'number' ? { totalBatches: params.totalBatches } : {}),
    ...(typeof params.stageProgress === 'number' ? { stageProgress: params.stageProgress } : {}),
    ...(params.currentItem ? { currentItem: params.currentItem } : {}),
    startedAt: now,
    updatedAt: now,
    etaSeconds: null,
  });
  autopilotProgressMetaMap.set(slug, {
    token,
    lastCompleted: 0,
    lastCompletedAt: now,
    emaMsPerItem: null,
  });
  return token;
}

export function updateAutopilotProgress(
  slug: string,
  token: string,
  patch: {
    phase?: string;
    completed?: number;
    total?: number;
    batchIndex?: number | undefined;
    totalBatches?: number | undefined;
    stageProgress?: number;
    currentItem?: string;
    resetItemTimer?: boolean;
  }
): void {
  const meta = autopilotProgressMetaMap.get(slug);
  const current = autopilotProgressMap.get(slug);
  if (!meta || !current || meta.token !== token) return;

  const now = Date.now();
  const nextTotal =
    typeof patch.total === 'number' && Number.isFinite(patch.total)
      ? Math.max(0, Math.round(patch.total))
      : current.total;
  const nextCompleted =
    typeof patch.completed === 'number' && Number.isFinite(patch.completed)
      ? Math.max(0, Math.round(patch.completed))
      : current.completed;

  if (patch.resetItemTimer) {
    meta.lastCompleted = nextCompleted;
    meta.lastCompletedAt = now;
    meta.emaMsPerItem = null;
  } else if (nextCompleted > meta.lastCompleted) {
    const deltaItems = nextCompleted - meta.lastCompleted;
    const deltaMs = Math.max(100, now - meta.lastCompletedAt);
    const sampleMsPerItem = deltaMs / deltaItems;
    meta.emaMsPerItem =
      meta.emaMsPerItem === null ? sampleMsPerItem : meta.emaMsPerItem * 0.65 + sampleMsPerItem * 0.35;
    meta.lastCompleted = nextCompleted;
    meta.lastCompletedAt = now;
  }

  const nextStageProgress =
    typeof patch.stageProgress === 'number' && Number.isFinite(patch.stageProgress)
      ? Math.max(0, Math.min(1, patch.stageProgress))
      : current.stageProgress;

  const etaSeconds = computeProgressEtaSeconds({
    completed: nextCompleted,
    total: nextTotal,
    startedAt: current.startedAt ?? now,
    now,
    emaMsPerItem: meta.emaMsPerItem,
    stageProgress: nextStageProgress,
  });

  const nextState: AutopilotProgressState = {
    ...current,
    active: true,
    ...(patch.phase !== undefined ? { phase: patch.phase } : {}),
    completed: nextCompleted,
    total: nextTotal,
    ...(patch.currentItem !== undefined ? { currentItem: patch.currentItem } : {}),
    ...(nextStageProgress !== undefined ? { stageProgress: nextStageProgress } : {}),
    updatedAt: now,
    etaSeconds,
  };

  if ('batchIndex' in patch) {
    if (typeof patch.batchIndex === 'number') {
      nextState.batchIndex = patch.batchIndex;
    } else {
      delete nextState.batchIndex;
    }
  }
  if ('totalBatches' in patch) {
    if (typeof patch.totalBatches === 'number') {
      nextState.totalBatches = patch.totalBatches;
    } else {
      delete nextState.totalBatches;
    }
  }

  autopilotProgressMap.set(slug, nextState);
}

export function finishAutopilotProgress(
  slug: string,
  token: string,
  finalPatch?: { completed?: number; total?: number; phase?: string; currentItem?: string }
): void {
  const meta = autopilotProgressMetaMap.get(slug);
  const current = autopilotProgressMap.get(slug);
  if (!meta || !current || meta.token !== token) return;

  const now = Date.now();
  autopilotProgressMap.set(slug, {
    ...current,
    ...(finalPatch?.phase !== undefined ? { phase: finalPatch.phase } : {}),
    ...(typeof finalPatch?.completed === 'number' ? { completed: finalPatch.completed } : {}),
    ...(typeof finalPatch?.total === 'number' ? { total: finalPatch.total } : {}),
    ...(finalPatch?.currentItem !== undefined ? { currentItem: finalPatch.currentItem } : {}),
    active: false,
    stageProgress: 1,
    updatedAt: now,
    etaSeconds: 0,
  });
}

export function getAutopilotProgressSnapshot(slug: string): AutopilotProgressState {
  const existing = autopilotProgressMap.get(slug);
  if (!existing) {
    return {
      active: false,
      completed: 0,
      total: 0,
      etaSeconds: null,
    };
  }
  return { ...existing };
}

// ---------------------------------------------------------------------------
// 🧠 AI Medya Küratörü (Arşiv Akıllı Seçicisi + Pexels Vision Hakemli Seçim + Otomatik YZ Dönüşümü)
// ---------------------------------------------------------------------------
export const AI_MEDIA_CURATOR_MIN_SCORE = 8;
export const STATIC_IMAGE_AI_CONVERSION_LIMIT_SEC = 18.5;

/**
 * Turns a project slug (e.g. "gobeklitepe_belgeseli") into a readable documentary topic label
 * so AI curators always know the overarching historical subject (e.g. "taş devler" -> Göbeklitepe T-pillars).
 */
export function formatProjectTopicFromSlug(projectSlug?: string): string {
  const raw = String(projectSlug || '').trim();
  if (!raw) return '';
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => (w ? w[0].toLocaleUpperCase('tr-TR') + w.slice(1) : ''))
    .join(' ');
}

export const STOCK_QUERY_METAPHOR_TRANSLATION_RULE = `MECAZ / METAFOR ÇEVİRİ YASAĞI (KESİN):
   - Anlatımdaki edebî mecazlı Türkçe ifadeleri ASLA kelimesi kelimesine İngilizceye çevirme!
   - Edebî mecazları belgeselin gerçek tarihsel/bilimsel konusuna göre somut, gerçekçi tarihsel, mimari veya doğa arama terimlerine dönüştür:
     * Örn. "taş devler" -> ASLA "stone giants" yazma; yerine "ancient Gobeklitepe T-shaped limestone megalith pillars" yaz.
     * Örn. "tanrıların evi" -> ASLA "house of gods fantasy" yazma; yerine "ancient stone temple ruins architecture daylight" yaz.
     * Örn. "ateşin dansı" -> "camp fire flames sparks night", "devasa eller" -> "carved stone relief hands megalith archaeology".
   - "İbadethane, tapınak, şehir, yapı" gibi açılış/tanıtım sahnelerinde karanlık anlaşılmaz siluet yerine konusu ilk bakışta tanınabilir, aydınlık ve net mimari terimleri yaz (örn. "historic stone temple architecture daylight", "ottoman mosque interior architecture", "ancient cathedral nave architecture").`;

export const HIGHLIGHTER_PAYLOAD_PROMPT_RULE = `FOSFORLU KALEM VURGU KURALI — GİRİŞ VS. ASIL GERÇEK (SETUP VS. PAYLOAD — KESİN):
   - YASAKLI DOLGU / KANCA VURGULARI: Metnin girişindeki merak uyandırıcı veya bağlaçlı kanca/geçiş ifadelerini ASLA vurgulama! (Örn: "dikkatinizi çeker", "ürpertici bir detay", "şaşırtıcı bir gerçek", "ilginç olan şu ki", "işte tam burada", "asıl soru şu", "buna göre", "fakat burada", "her şey değişti").
   - ZORUNLU ASIL GERÇEK (PAYLOAD) VURGUSU: Metin iki cümle ise, genellikle ikinci cümlede yer alan somut keşfi, çelişkiyi, tarihi sayıyı/tarihi, kesin yargıyı veya şok edici eksikliği/eylemi içeren 2–5 ardışık kelimeyi (excerpt içinde birebir geçen alt dize) seç.
   - Örnek 1: "Ama ürpertici bir detay hemen dikkatinizi çeker. Bu taş devlerin hiçbirinin yüzü yoktur." -> YANLIŞ: "detay hemen dikkatinizi çeker" | DOĞRU: "hiçbirinin yüzü yoktur"
   - Örnek 2: "Fakat asıl şaşırtıcı nokta burada gizli. Roma ordusu tek bir kılıç çekmeden teslim oldu." -> YANLIŞ: "şaşırtıcı nokta burada gizli" | DOĞRU: "tek bir kılıç çekmeden teslim oldu"`;

export function buildStrictCuratorRejectionRulesPrompt(
  minScore: number = AI_MEDIA_CURATOR_MIN_SCORE
): string {
  return `ZORUNLU RED KURALLARI (0 PUAN — TEK BİR İHLALDE KESİNLİKLE "NONE" DÖNDÜR):
1. MECAZ / METAFOR TUZAĞI YASAĞI (0 PUAN): Bu belgesel %100 tarihî ve bilimseldir. Anlatımdaki edebî mecazlar ("taş devler", "tanrıların evi", "devasa eller", "ateşin dansı", "ölümün gölgesi" vb.) ASLA kelimesi kelimesine yorumlanamaz. Fantastik CGI devler, taş golemler, canavarlar, büyücüler, bilim-kurgu/oyun (RPG) karakterleri veya yapay çizgi/fantastik sahneler KESİNLİKLE 0 PUAN ALIR VE REDDEDİLİR! (Örn. Göbeklitepe bağlamında "taş devler" yalnızca gerçek arkeolojik T-şekilli taş dikilitaşlar/megalitlerdir.)
2. İNGİLİZCE METİN / ARŞİV BELGESİ / MÜZE ETİKETİ YASAĞI (0 PUAN / KESİN RED): Görselin üzerinde İngilizce metin, başlık, diyagram, eski arşiv damgası veya müze etiketi ("ARCHIVAL RECORD", "Fig. 1", "museum plaque", İngilizce gazete/kitap sayfası/harita yazısı/afiş/filigran) varsa KESİNLİKLE 0 PUAN ALIR VE REDDEDİLİR ("NONE")!
3. DÖNEM, MESLEK & KIYAFET TUTARLILIĞI — UYGARLIK / MODERN / AVRUPA / ANACHRONISM 0-PUAN YASAĞI (KESİN): Sahnede anlatılan kişilerin mesleği ve belgeselin ana tarihsel dönemi/uygarlığı, görseldeki insanların giysisi, mimari ve nesnelerle %100 uyumlu olmalıdır.
   - Dönem/uygarlık uyumsuzluğu: Neolitik/Mezopotamya/Göbeklitepe sahnesine Mısır/Babil boğa-başlı Minotaur heykeli, Antik Roma/Yunan togalı ritüel, Yunan/Roma amfitiyatrosu veya alakasız uygarlık (Hitit/Asur/Babil/Mısır/Bizans/Ortaçağ şövalyesi/rahip/papaz yakalı din adamı/müze vitrini) görselleri — sahne açıkça o dönemi karşılaştırmıyorsa — KESİNLİKLE 0 PUAN ALIR VE REDDEDİLİR ("NONE")!
   - Modern şehir/sokak/kıyafet yasağı: Modern atölyede kitap ciltçisi/marangoz, modern kıyafetli/gözlüklü yaşlı usta, kot pantolon, takım elbise, modern şehir/sokak, Vespa/motosiklet/çamaşır asılı modern İtalyan/Avrupa sokağı, modern asfalt/araba/tabela veya modern kıyafetli turist/insanlar içeren görseller tarihî sahnelerde fotoğrafta taş, kafatası veya kitap bulunsa bile KESİNLİKLE 0 PUAN ALIR VE REDDEDİLİR ("NONE")!
4. ANLAŞILIR & AYDINLIK MİMARİ / KONU KURALI (< 6/10 RED): "İbadethane, tapınak, şehir, yapı" gibi açılış veya tanıtım sahnelerinde aşırı karanlık, siluetten ibaret ne olduğu belirsiz harabeler yerine konusu ilk bakışta tanınabilir (örn. ibadethane -> net cami, kilise, sinagog veya tarihi tapınak mimarisi/iç mekânı) görseller seçilir; belirsiz karanlık siluetler KESİNLİKLE < 6/10 puan alır ve reddedilir.
5. SIKI EŞİK (>= ${minScore}/10): Yalnızca bağlam, dönem, meslek ve görsel kalite açısından gerçekten >= ${minScore}/10 olan adayları kabul et. Emin değilsen veya tek bir kusur/şüphe varsa KESİNLİKLE "selectedId": "NONE" döndür ki sistem zorlama stok/arşiv klibi yerine temiz YZ görseli (ai_image / living_photo) üretsin.`;
}

export function buildArchiveCuratorSystemInstruction(
  minScore: number = AI_MEDIA_CURATOR_MIN_SCORE,
  mode: 'primary' | 'multi_clip' = 'primary'
): string {
  const modeNote =
    mode === 'multi_clip'
      ? '\nMOD: Kısa video sahnelerine 2. / 3. ek klip (multi-clip) hakemliği yapıyorsun; ek klipler de ana sahne konusu, dönemi, mesleği ve atmosferiyle %100 tutarlı olmalıdır; zorlama/alakasız ek klip eklemek yerine "NONE" döndür.'
      : '';
  return `Sen ödüllü bir belgesel kurgu yönetmeni ve kişisel medya arşivi küratörüsün.
Görevin: Belgeselin ana konusunu, her sahnenin tam Türkçe anlatımını, başlığını ve tarihsel dönemini (era) dikkatle okuyup, o sahne için listelenen arşiv adayları içinden sahneye GERÇEKTEN uyan en iyi 1 adayı seçmek ve 0–10 arası puan vermektir.${modeNote}

${buildStrictCuratorRejectionRulesPrompt(minScore)}

EK KÜRATÖR KURALLARI:
- Yalnızca anlatılan konu, coğrafya, meslek ve tarihsel dönemle GERÇEKTEN örtüşen adayı seç (${minScore}–10 puan).
- Puan ${minScore}/10 altındaysa veya dönem/konu/meslek/atmosfer uyumsuzsa KESİNLİKLE "selectedId": "NONE" döndür! Alakasız, fantastik, modern veya genel geçer klipleri asla zorlama.
- Aynı paketteki farklı sahnelere aynı arşiv dosya kimliğini (id) VEYA aynı görsel serisinin/temasının farklı açı/varyant fotoğraflarını ASLA tekrar verme.
- Yalnızca o sahnenin kendi aday listesinde verilen geçerli bir "id" veya "NONE" yaz.
- Video sahnelerinde sahne süresi D saniye ise, >= ${minScore}/10 onaylı adaylar arasında süresi >= D * 0.78 olan uzun klibe öncelik ver; eğer onaylı klipler kısaysa "approvedIds" dizisinde en fazla 3 onaylı (>= ${minScore}/10) aday kimliğini sırayla bildir.

ZORUNLU JSON ÇIKTI FORMATI (yalnızca JSON dizisi):
[
  {
    "sceneId": "scene_1",
    "orderNumber": 1,
    "selectedId": "ml_abc123",
    "approvedIds": ["ml_abc123", "ml_def456"],
    "score": 9,
    "reason": "Anlatılan Roma lejyonu yürüyüşü ve dönemle birebir uyumlu."
  },
  {
    "sceneId": "scene_2",
    "orderNumber": 2,
    "selectedId": "NONE",
    "approvedIds": [],
    "score": 0,
    "reason": "Aday fantastik taş dev / yanlış meslek içeriyor, tarihsel belgesel bağlamıyla uyumsuz (0 puan red)."
  }
]`;
}

export function buildVisionStockCuratorSystemInstruction(
  inspectedCount: number,
  minScore: number = AI_MEDIA_CURATOR_MIN_SCORE
): string {
  return `Sen ödüllü bir belgesel kurgu yönetmeni ve tarihsel doğruluk Vision hakemisin.
Sana belgeselin ana konusu, bir belgesel sahnesinin tam Türkçe anlatımı, tarihsel dönemi ve stok sitelerinden (Pexels / Pixabay / Wikimedia) gelen ${inspectedCount} küçük önizleme (thumbnail) adayı verilecek.

${buildStrictCuratorRejectionRulesPrompt(minScore)}

KATI GÖRSEL DENETİM KURALLARI:
- Modern araba, asfalt yol, elektrik direği, çağdaş bina, turist/modern kıyafet, ekranda yazı/logo/filigran, fantastik CGI/oyun görseli, yanlış meslek kıyafeti veya alakasız nesne içeren adayları KESİNLİKLE ELE (0 puan).
- Belirsiz aşırı karanlık siluetler, odak dışı veya konusu ilk bakışta tanınmayan yapılar < 6/10 alır ve reddedilir.
- Sahne atmosferine, coğrafyasına, mesleğine ve tarihsel dönemine gerçekten uyan en iyi 1 adayı seç ve 0–10 puan ver.
- Hiçbir aday ${minScore}/10 puanı geçmiyorsa veya en ufak şüphe varsa KESİNLİKLE "selectedId": "NONE" döndür!
- Video sahnelerinde onaylı (>= ${minScore}/10) ek adaylar varsa "runnerUpId" / "runnerUpScore" ve gerekirse "thirdId" / "thirdScore" alanlarında belirt, yoksa "NONE" ve 0 yaz.

ZORUNLU JSON ÇIKTI FORMATI (yalnızca tek bir JSON nesnesi):
{
  "selectedId": "pexels_v_12345",
  "score": 9,
  "runnerUpId": "NONE",
  "runnerUpScore": 0,
  "thirdId": "NONE",
  "thirdScore": 0,
  "reason": "Kısa Türkçe gerekçe"
}`;
}

export interface ArchiveCuratorSceneInput {
  sceneId: string;
  orderNumber: number;
  title: string;
  era: string;
  matchedExcerpt: string;
  mediaType: string;
  mediaKind: StockMediaKind;
  durationSec?: number;
  queries: string[];
  imagePrompt?: string;
}

export interface ArchiveCuratorDecision {
  sceneId: string;
  orderNumber: number;
  selectedId: string | null;
  approvedIds?: string[];
  score: number;
  reason: string;
  fallbackToKeyword?: boolean;
}

export type CuratorLlmInvoker = (params: {
  contents: unknown;
  systemInstruction: string;
  responseSchema?: unknown;
  label: string;
  expectJsonArray?: boolean;
}) => Promise<{ text: string; modelUsed: string }>;

export function createDefaultCuratorLlmInvoker(params: {
  keyPool: string[];
  requestedModel?: string;
  llmConfig: ResolvedLlmRequestConfig;
  prioritizeFirstKey?: boolean;
  allowVisionGeminiFallback?: boolean;
  allowFlashFallback?: boolean;
  signal?: AbortSignal;
}): CuratorLlmInvoker {
  const {
    keyPool,
    requestedModel = 'gemini-4-hydrogen',
    llmConfig,
    prioritizeFirstKey = false,
    allowVisionGeminiFallback = true,
    allowFlashFallback = llmConfig.allowFlashFallback === true,
    signal,
  } = params;

  return async ({ contents, systemInstruction, responseSchema, label }) => {
    if (signal?.aborted) {
      throw new AutopilotCancelledError('Otopilot kullanıcı tarafından iptal edildi.');
    }
    try {
      const { response, modelUsed } = await generateContentWithKeyAndModelFailover({
        keyPool,
        requestedModel,
        contents: contents as never,
        label,
        prioritizeFirstKey,
        llmConfig,
        allowFlashFallback,
        signal,
        propagateContextLengthError: true,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          ...(responseSchema ? { responseSchema: responseSchema as never } : {}),
        },
      });
      return { text: response.text ?? '', modelUsed };
    } catch (err) {
      if (
        isAutopilotCancelledError(err) ||
        isFlashApprovalRequiredError(err) ||
        isContextLengthExceededError(err) ||
        signal?.aborted
      ) {
        throw err;
      }
      if (allowVisionGeminiFallback && llmConfig.provider === 'custom_openai' && keyPool.length > 0) {
        console.log(
          `[AI-Curator] Colab (${llmConfig.customModel}) çağrısı başarısız → Gemini (${requestedModel}) yedeği deneniyor...`
        );
        const { response, modelUsed } = await generateContentWithKeyAndModelFailover({
          keyPool,
          requestedModel,
          contents: contents as never,
          label: `${label}:gemini-fallback`,
          prioritizeFirstKey,
          llmConfig: { ...llmConfig, provider: 'gemini', allowFlashFallback },
          allowFlashFallback,
          signal,
          propagateContextLengthError: true,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            ...(responseSchema ? { responseSchema: responseSchema as never } : {}),
          },
        });
        return { text: response.text ?? '', modelUsed };
      }
      throw err;
    }
  };
}

function truncateCompactText(raw: string, maxChars: number): string {
  const cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Evaluates scenes in compact batches (default 3 scenes × top 10 KEEP archive candidates)
 * so total prompt comfortably stays <= 3,500–4,500 tokens on 8K/16K/32K Colab models.
 * Auto-halves any batch that hits CONTEXT_LENGTH_EXCEEDED before falling back, respects
 * instant cancellation, and propagates FLASH_APPROVAL_REQUIRED without swallowing it.
 */
export async function curateLocalArchiveInBatches(params: {
  scenes: ArchiveCuratorSceneInput[];
  archiveItems: LocalLibraryRecord[];
  usedArchiveIds: Set<string>;
  usedMediaKeys?: Set<string>;
  clusterTracker?: ArchiveVisualClusterTracker;
  llmInvoker: CuratorLlmInvoker;
  projectContext?: string;
  curatorMode?: 'primary' | 'multi_clip';
  batchSize?: number;
  shortlistLimit?: number;
  minScore?: number;
  isCancelled?: () => boolean;
  signal?: AbortSignal;
  onBatchProgress?: (info: {
    batchIndex: number;
    totalBatches: number;
    completedScenes: number;
    totalScenes: number;
    currentItem?: string;
  }) => void;
}): Promise<{
  decisions: Map<string, ArchiveCuratorDecision>;
  modelUsed: string;
  warnings: string[];
  cancelled: boolean;
}> {
  const {
    scenes,
    archiveItems,
    usedArchiveIds,
    usedMediaKeys: providedMediaKeys,
    clusterTracker: providedClusterTracker,
    llmInvoker,
    projectContext = '',
    curatorMode = 'primary',
    batchSize = 3,
    shortlistLimit = 10,
    minScore = AI_MEDIA_CURATOR_MIN_SCORE,
    isCancelled,
    signal,
    onBatchProgress,
  } = params;

  const usedMediaKeys = providedMediaKeys || new Set<string>();
  const archiveById = new Map(archiveItems.map((it) => [it.id, it]));
  const clusterTracker = providedClusterTracker || createArchiveClusterTracker(ARCHIVE_CLUSTER_MAX_USES_PER_DOC);
  for (const existingId of usedArchiveIds) {
    const existingRec = archiveById.get(existingId);
    if (existingRec) {
      clusterTracker.markUsed(existingRec);
      markMediaAsUsed(usedMediaKeys, {
        id: existingRec.id,
        source: 'local',
        filePath: existingRec.filePath,
        filename: existingRec.filename,
        cleanName: existingRec.cleanName,
      });
    }
  }

  const decisions = new Map<string, ArchiveCuratorDecision>();
  const warnings: string[] = [];
  let lastModelUsed = '';
  let cancelled = false;

  const checkCancelled = () => Boolean((isCancelled && isCancelled()) || signal?.aborted);

  if (scenes.length === 0 || archiveItems.length === 0) {
    return { decisions, modelUsed: '', warnings, cancelled: false };
  }

  const effectiveBatchSize = Math.max(1, Math.min(6, batchSize));
  const effectiveShortlist = Math.max(1, Math.min(10, shortlistLimit));
  const totalBatches = Math.ceil(scenes.length / effectiveBatchSize);
  const cleanProjectContext = truncateCompactText(projectContext, 160);

  const archiveSystemInstruction = buildArchiveCuratorSystemInstruction(minScore, curatorMode);

  const archiveResponseSchema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        sceneId: { type: Type.STRING },
        orderNumber: { type: Type.INTEGER },
        selectedId: { type: Type.STRING },
        approvedIds: { type: Type.ARRAY, items: { type: Type.STRING } },
        score: { type: Type.INTEGER },
        reason: { type: Type.STRING },
      },
      required: ['sceneId', 'orderNumber', 'selectedId', 'score', 'reason'],
    },
  };

  type PreparedCuratorItem = {
    scene: ArchiveCuratorSceneInput;
    candidates: LocalLibraryRecord[];
    candIdSet: Set<string>;
  };

  const buildCompactUserPrompt = (items: PreparedCuratorItem[]): string => {
    const promptSections = items.map(({ scene, candidates }) => {
      const candLines = candidates
        .map((c, idx) => {
          const tagsCompact = [...c.tagsTr.slice(0, 5), ...c.tagsEn.slice(0, 5)]
            .map((t) => String(t || '').trim())
            .filter(Boolean)
            .join(', ');
          const summaryBody = [
            String(c.descriptionTr || '').trim(),
            tagsCompact ? `etiket: ${tagsCompact}` : '',
          ]
            .filter(Boolean)
            .join(' · ');
          const compactSummary = truncateCompactText(summaryBody, 140);
          const durLabel =
            c.mediaKind === 'video' && typeof c.durationSec === 'number' && c.durationSec > 0
              ? ` | süre="${c.durationSec.toFixed(1)}s"`
              : '';
          const titleShort = truncateCompactText(c.titleTr || c.cleanName || c.filename, 64);
          return `  ${idx + 1}. id="${c.id}"${durLabel} | kat="${c.category}" | dönem="${c.era || '?'}" | ad="${titleShort}" | özet="${compactSummary}"`;
        })
        .join('\n');

      const durSceneNote =
        scene.mediaKind === 'video' && typeof scene.durationSec === 'number' && scene.durationSec > 0
          ? `, süre=${scene.durationSec.toFixed(1)}s (tek klip >= ${(scene.durationSec * CLIP_BUDGET_FULL_COVERAGE_RATIO).toFixed(1)}s)`
          : '';
      const queryLine =
        scene.queries.length > 0
          ? `\nTerimler: ${truncateCompactText(scene.queries.slice(0, 3).join(' | '), 100)}`
          : '';
      const narrationCompact = truncateCompactText(scene.matchedExcerpt || scene.title, 280);
      return `=== SAHNE #${scene.orderNumber} (sceneId="${scene.sceneId}", tür="${scene.mediaType}"${durSceneNote}) ===
Başlık: ${truncateCompactText(scene.title, 80)} | Dönem: ${truncateCompactText(scene.era || 'Belirsiz', 40)}
Anlatım: ${narrationCompact}${queryLine}
Adaylar (${candidates.length}):
${candLines}`;
    });

    const projectContextHeader = cleanProjectContext
      ? `PROJE BAĞLAMI: ${cleanProjectContext} (Edebî mecazları gerçek tarihsel konuya göre yorumla; fantastik/yanlış meslek adaylarına 0 puan ve "NONE" ver.)\n\n`
      : '';

    return `${projectContextHeader}Aşağıdaki ${items.length} sahne için en iyi arşivi seç (0–10 puan; ${minScore}/10 altıysa "NONE"):\n\n${promptSections.join('\n\n')}`;
  };

  const applyParsedRows = (items: PreparedCuratorItem[], rawText: string) => {
    const parsedRows = parseJsonArrayFromLlmResponse<Record<string, unknown>>(rawText || '[]');
    const bySceneId = new Map<string, Record<string, unknown>>();
    const byOrder = new Map<number, Record<string, unknown>>();
    for (const row of parsedRows) {
      if (!row || typeof row !== 'object') continue;
      const sid = String(row.sceneId || '').trim();
      const ord = Number(row.orderNumber);
      if (sid) bySceneId.set(sid, row);
      if (Number.isFinite(ord)) byOrder.set(ord, row);
    }

    for (const item of items) {
      const { scene, candIdSet } = item;
      const row = bySceneId.get(scene.sceneId) || byOrder.get(scene.orderNumber);
      if (!row) {
        decisions.set(scene.sceneId, {
          sceneId: scene.sceneId,
          orderNumber: scene.orderNumber,
          selectedId: null,
          score: 0,
          reason: 'AI Arşiv Küratörü bu sahne için eşleşme önermedi (NONE).',
        });
        continue;
      }

      const rawSelected = String(row.selectedId ?? '').trim();
      const rawScore = Number(row.score);
      const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(10, Math.round(rawScore))) : 0;
      const reason = String(row.reason || '').trim();
      const isNone = !rawSelected || rawSelected.toUpperCase() === 'NONE';

      const isCandidateAvailable = (id: string): boolean => {
        if (!id || id.toUpperCase() === 'NONE' || !candIdSet.has(id) || usedArchiveIds.has(id)) {
          return false;
        }
        const rec = archiveById.get(id);
        if (rec) {
          if (clusterTracker.isBlocked(rec)) return false;
          if (
            isMediaAlreadyUsed(usedMediaKeys, {
              id: rec.id,
              source: 'local',
              filePath: rec.filePath,
              filename: rec.filename,
              cleanName: rec.cleanName,
            })
          ) {
            return false;
          }
        }
        return true;
      };

      const rawApprovedList = Array.isArray(row.approvedIds)
        ? row.approvedIds
            .map((v) => String(v || '').trim())
            .filter((id) => isCandidateAvailable(id))
        : [];
      const uniqueApprovedIds = Array.from(
        new Set(
          [
            ...(!isNone && score >= minScore && isCandidateAvailable(rawSelected)
              ? [rawSelected]
              : []),
            ...(score >= minScore ? rawApprovedList : []),
          ]
        )
      );

      let chosenId: string | null = uniqueApprovedIds[0] || null;
      if (
        chosenId &&
        scene.mediaKind === 'video' &&
        typeof scene.durationSec === 'number' &&
        scene.durationSec > 0 &&
        uniqueApprovedIds.length > 1
      ) {
        const candById = new Map(item.candidates.map((c) => [c.id, c]));
        const budgetPick = selectClipsForDurationBudget({
          sceneDurationSec: scene.durationSec,
          candidates: uniqueApprovedIds.map((id, idx) => ({
            id,
            durationSec: candById.get(id)?.durationSec,
            score: idx === 0 ? score : Math.max(minScore, score - 1),
          })),
        });
        if (budgetPick.singleClipFullCoverage && budgetPick.selected[0]) {
          chosenId = budgetPick.selected[0].id;
        }
      }

      if (chosenId && score >= minScore && isCandidateAvailable(chosenId)) {
        usedArchiveIds.add(chosenId);
        const chosenRec = archiveById.get(chosenId);
        if (chosenRec) {
          clusterTracker.markUsed(chosenRec);
          markMediaAsUsed(usedMediaKeys, {
            id: chosenRec.id,
            source: 'local',
            filePath: chosenRec.filePath,
            filename: chosenRec.filename,
            cleanName: chosenRec.cleanName,
          });
        }
        const orderedApproved = [chosenId, ...uniqueApprovedIds.filter((id) => id !== chosenId)];
        decisions.set(scene.sceneId, {
          sceneId: scene.sceneId,
          orderNumber: scene.orderNumber,
          selectedId: chosenId,
          approvedIds: orderedApproved,
          score,
          reason: reason || `AI Arşiv Küratörü onayı (${score}/10).`,
        });
      } else {
        const blockedByCluster = Boolean(
          !isNone && rawSelected && archiveById.get(rawSelected) && clusterTracker.isBlocked(archiveById.get(rawSelected)!)
        );
        decisions.set(scene.sceneId, {
          sceneId: scene.sceneId,
          orderNumber: scene.orderNumber,
          selectedId: null,
          approvedIds: [],
          score,
          reason:
            reason ||
            (usedArchiveIds.has(rawSelected) || blockedByCluster
              ? 'Seçilen arşiv dosyası veya aynı görsel serisi projede başka bir sahnede zaten kullanıldı.'
              : `Arşiv adayları eşik puanı (${minScore}/10) geçemedi.`),
        });
      }
    }
  };

  const processPreparedBatch = async (
    items: PreparedCuratorItem[],
    batchLabel: string
  ): Promise<void> => {
    if (items.length === 0) return;
    if (checkCancelled()) {
      cancelled = true;
      return;
    }

    const userPrompt = buildCompactUserPrompt(items);
    try {
      const llmRes = await llmInvoker({
        contents: userPrompt,
        systemInstruction: archiveSystemInstruction,
        responseSchema: archiveResponseSchema,
        label: batchLabel,
        expectJsonArray: true,
      });
      if (llmRes.modelUsed) lastModelUsed = llmRes.modelUsed;
      applyParsedRows(items, llmRes.text || '[]');
      if (checkCancelled()) {
        cancelled = true;
      }
    } catch (batchErr) {
      if (isAutopilotCancelledError(batchErr) || checkCancelled()) {
        cancelled = true;
        return;
      }
      if (isFlashApprovalRequiredError(batchErr)) {
        throw batchErr;
      }
      if (isContextLengthExceededError(batchErr) && items.length > 1) {
        const mid = Math.ceil(items.length / 2);
        const left = items.slice(0, mid);
        const right = items.slice(mid);
        console.warn(
          `[UYARI] Bağlam sınırı aşıldı, batch ikiye bölünüyor (${items.length} → ${left.length}+${right.length} sahne)...`
        );
        studioLogger.warn(
          batchLabel,
          `Bağlam sınırı aşıldı, batch ikiye bölünüyor (${items.length} → ${left.length}+${right.length} sahne)...`
        );
        await processPreparedBatch(left, `${batchLabel}a`);
        if (cancelled || checkCancelled()) {
          cancelled = true;
          return;
        }
        await processPreparedBatch(right, `${batchLabel}b`);
        return;
      }

      const msg = batchErr instanceof Error ? batchErr.message : String(batchErr);
      console.warn(`[ai-archive-curator] Batch başarısız, katı 2+ terim yedeğine düşülüyor:`, msg);
      warnings.push(
        `AI Arşiv Küratörü yanıt veremedi (${msg.slice(0, 120)}); ilgili sahnelerde katı 2+ terim yedeği kullanıldı.`
      );
      for (const item of items) {
        decisions.set(item.scene.sceneId, {
          sceneId: item.scene.sceneId,
          orderNumber: item.scene.orderNumber,
          selectedId: null,
          score: 0,
          reason: 'AI Küratör erişilemedi — katı 2+ terim yedeğine geçildi.',
          fallbackToKeyword: true,
        });
      }
    }
  };

  for (let start = 0; start < scenes.length; start += effectiveBatchSize) {
    if (checkCancelled()) {
      cancelled = true;
      break;
    }

    const batchIdx = Math.floor(start / effectiveBatchSize) + 1;
    const rawBatch = scenes.slice(start, start + effectiveBatchSize);
    const batchRangeLabel =
      rawBatch.length === 1
        ? `Sahne #${rawBatch[0].orderNumber} ${rawBatch[0].title}`.slice(0, 80)
        : `Sahne #${rawBatch[0].orderNumber}–#${rawBatch[rawBatch.length - 1].orderNumber} (${rawBatch[0].title})`.slice(
            0,
            80
          );
    onBatchProgress?.({
      batchIndex: batchIdx,
      totalBatches,
      completedScenes: start,
      totalScenes: scenes.length,
      currentItem: batchRangeLabel,
    });

    const preparedBatch: PreparedCuratorItem[] = [];

    for (const sc of rawBatch) {
      const shortlist = collectLocalArchiveShortlistForCurator({
        items: archiveItems,
        mediaKind: sc.mediaKind,
        queries: sc.queries,
        title: sc.title,
        era: sc.era,
        matchedExcerpt: sc.matchedExcerpt,
        imagePrompt: sc.imagePrompt,
        excludeIds: usedArchiveIds,
        usedMediaKeys,
        clusterTracker,
        limit: effectiveShortlist,
      });

      if (shortlist.length === 0) {
        decisions.set(sc.sceneId, {
          sceneId: sc.sceneId,
          orderNumber: sc.orderNumber,
          selectedId: null,
          score: 0,
          reason: 'Arşivde bu sahne için uygun KEEP aday bulunamadı.',
        });
        continue;
      }

      preparedBatch.push({
        scene: sc,
        candidates: shortlist,
        candIdSet: new Set(shortlist.map((c) => c.id)),
      });
    }

    if (preparedBatch.length === 0) {
      onBatchProgress?.({
        batchIndex: batchIdx,
        totalBatches,
        completedScenes: Math.min(scenes.length, start + rawBatch.length),
        totalScenes: scenes.length,
        currentItem: batchRangeLabel,
      });
      continue;
    }

    try {
      await processPreparedBatch(preparedBatch, `ai-archive-curator:batch-${batchIdx}`);
    } finally {
      onBatchProgress?.({
        batchIndex: batchIdx,
        totalBatches,
        completedScenes: Math.min(scenes.length, start + rawBatch.length),
        totalScenes: scenes.length,
        currentItem: batchRangeLabel,
      });
    }

    if (cancelled || checkCancelled()) {
      cancelled = true;
      break;
    }
  }

  return { decisions, modelUsed: lastModelUsed, warnings, cancelled };
}

export interface ThumbnailImagePayload {
  mimeType: string;
  data: string;
}

export type RemoteThumbnailFetcher = (url: string) => Promise<ThumbnailImagePayload | null>;

/**
 * Fetches a lightweight preview thumbnail into memory (NEVER downloading full HD video/images!)
 * for Vision LLM pre-download vetting.
 */
export async function fetchRemoteThumbnailBase64(url: string): Promise<ThumbnailImagePayload | null> {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl || !isSafeExternalMediaUrl(cleanUrl)) return null;
  try {
    const res = await fetch(cleanUrl, {
      headers: {
        'User-Agent': WIKIMEDIA_USER_AGENT,
        Accept: 'image/jpeg,image/png,image/webp,image/*;q=0.8',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const rawCt = (res.headers.get('content-type') || '').toLowerCase();
    const mimeType = rawCt.includes('png')
      ? 'image/png'
      : rawCt.includes('webp')
        ? 'image/webp'
        : rawCt.includes('jpeg') || rawCt.includes('jpg')
          ? 'image/jpeg'
          : rawCt.startsWith('image/')
            ? rawCt.split(';')[0].trim()
            : 'image/jpeg';
    const arrBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrBuf);
    if (buf.length < 200 || buf.length > 3 * 1024 * 1024) return null;
    return {
      mimeType,
      data: buf.toString('base64'),
    };
  } catch {
    return null;
  }
}

export const CLIP_BUDGET_FULL_COVERAGE_RATIO = 0.78;
export const CLIP_BUDGET_MAX_CLIPS = 3;
export const CLIP_BUDGET_LIVING_PHOTO_MIN_SCENE_SEC = 15;
export const CLIP_BUDGET_MIN_COVERAGE_RATIO = 0.6;

export interface BudgetVideoCandidate {
  id: string;
  durationSec?: number;
  score?: number;
  source?: StockSource;
}

export interface ClipDurationBudgetSelection<T extends BudgetVideoCandidate> {
  selected: T[];
  singleClipFullCoverage: boolean;
  totalDurationSec: number;
  targetDurationSec: number;
  coverageRatio: number;
  shouldConvertToLivingPhoto: boolean;
}

/**
 * Duration-Budget Video Clip Planner:
 * 1) Single-Clip Full-Coverage Priority: among approved candidates, if any single clip has
 *    duration >= D * 0.78 (zero freeze frame + zero loop within 0.74x cinematic slow-mo),
 *    prioritize that single long clip!
 * 2) Multi-Clip Budget Loop (max 3 clips): when the first clip is shorter than D * 0.78,
 *    accumulate unique approved 2nd and (if needed) 3rd clips until total duration >= D * 0.78.
 * 3) Auto-Living-Photo Conversion flag: if D > 15s and even after all additions total duration
 *    is < D * 0.60, signal conversion to `living_photo` motion_graphic instead of frozen frames.
 */
export function selectClipsForDurationBudget<T extends BudgetVideoCandidate>(params: {
  sceneDurationSec: number;
  candidates: T[];
  existingDurationSec?: number;
  existingCount?: number;
  maxClips?: number;
  fullCoverageRatio?: number;
  minCoverageRatio?: number;
  livingPhotoMinSceneSec?: number;
  defaultClipDurationSec?: number;
}): ClipDurationBudgetSelection<T> {
  const sceneDur = Math.max(1, Number(params.sceneDurationSec) || 10);
  const fullRatio = params.fullCoverageRatio ?? CLIP_BUDGET_FULL_COVERAGE_RATIO;
  const minRatio = params.minCoverageRatio ?? CLIP_BUDGET_MIN_COVERAGE_RATIO;
  const livingMinScene = params.livingPhotoMinSceneSec ?? CLIP_BUDGET_LIVING_PHOTO_MIN_SCENE_SEC;
  const maxClips = Math.max(1, Math.min(CLIP_BUDGET_MAX_CLIPS, params.maxClips ?? CLIP_BUDGET_MAX_CLIPS));
  const defaultDur = Math.max(1, params.defaultClipDurationSec ?? 8);

  const existingDur = Math.max(0, Number(params.existingDurationSec) || 0);
  const existingCnt = Math.max(0, Math.floor(Number(params.existingCount) || 0));
  const targetDurationSec = Number((sceneDur * fullRatio).toFixed(2));

  const effDur = (c: T): number =>
    typeof c.durationSec === 'number' && Number.isFinite(c.durationSec) && c.durationSec > 0.5
      ? Number(c.durationSec)
      : defaultDur;

  const uniqueCands: T[] = [];
  const seenIds = new Set<string>();
  for (const c of params.candidates || []) {
    if (!c || !c.id || seenIds.has(c.id)) continue;
    seenIds.add(c.id);
    uniqueCands.push(c);
  }

  const remainingSlots = Math.max(0, maxClips - existingCnt);
  const selected: T[] = [];
  let runningDur = existingDur;
  let singleClipFullCoverage = false;

  if (remainingSlots > 0 && uniqueCands.length > 0 && runningDur < targetDurationSec - 1e-6) {
    const needed = targetDurationSec - runningDur;
    const singleFillers = uniqueCands.filter((c) => effDur(c) >= needed - 1e-6);

    if (singleFillers.length > 0) {
      singleFillers.sort((a, b) => {
        const scoreDiff = (b.score ?? 7) - (a.score ?? 7);
        if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
        const distA = Math.abs(effDur(a) - (existingCnt === 0 ? sceneDur : needed));
        const distB = Math.abs(effDur(b) - (existingCnt === 0 ? sceneDur : needed));
        if (Math.abs(distA - distB) > 1e-6) return distA - distB;
        return effDur(b) - effDur(a);
      });
      const best = singleFillers[0];
      selected.push(best);
      runningDur += effDur(best);
      if (existingCnt === 0) singleClipFullCoverage = true;
    } else {
      // Multi-clip budget loop: prefer higher score, then longer clip duration to reach >= D * 0.78 cleanly
      const ranked = [...uniqueCands].sort((a, b) => {
        const scoreDiff = (b.score ?? 7) - (a.score ?? 7);
        if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
        return effDur(b) - effDur(a);
      });
      for (const cand of ranked) {
        if (selected.length >= remainingSlots) break;
        if (runningDur >= targetDurationSec - 1e-6) break;
        selected.push(cand);
        runningDur += effDur(cand);
      }
    }
  }

  const totalDurationSec = Number(runningDur.toFixed(2));
  const coverageRatio = Number((totalDurationSec / sceneDur).toFixed(4));
  const shouldConvertToLivingPhoto =
    sceneDur > livingMinScene + 1e-6 && totalDurationSec < sceneDur * minRatio - 1e-6;

  return {
    selected,
    singleClipFullCoverage,
    totalDurationSec,
    targetDurationSec,
    coverageRatio,
    shouldConvertToLivingPhoto,
  };
}

export interface VisionStockCuratorResult {
  approved: boolean;
  selectedCandidate: StockMediaCandidate | null;
  runnerUpCandidate: StockMediaCandidate | null;
  approvedCandidates: Array<{ candidate: StockMediaCandidate; score: number }>;
  score: number;
  runnerUpScore: number;
  reason: string;
  modelUsed: string;
  llmFailed: boolean;
  inspectedCount: number;
}

/**
 * Pre-download Vision Curator for Pexels / Pixabay / Wikimedia candidates:
 * Fetches small thumbnails in memory (max 5 candidates) BEFORE any HD video/image download,
 * asks Vision LLM to score historical & thematic fit (0–10) with strict metaphor/era/profession/clarity
 * 0-point rejection rules, and approves ONLY >= 8/10.
 */
export async function curateRemoteStockWithVision(params: {
  sceneId: string;
  orderNumber: number;
  title: string;
  era: string;
  matchedExcerpt: string;
  projectContext?: string;
  mediaKind: StockMediaKind;
  sceneDurationSec?: number;
  candidates: StockMediaCandidate[];
  llmInvoker: CuratorLlmInvoker;
  thumbnailFetcher?: RemoteThumbnailFetcher;
  maxCandidates?: number;
  minScore?: number;
}): Promise<VisionStockCuratorResult> {
  const {
    orderNumber,
    title,
    era,
    matchedExcerpt,
    projectContext = '',
    mediaKind,
    sceneDurationSec,
    candidates,
    llmInvoker,
    thumbnailFetcher = fetchRemoteThumbnailBase64,
    maxCandidates = 5,
    minScore = AI_MEDIA_CURATOR_MIN_SCORE,
  } = params;

  const shortlist = candidates.slice(0, Math.max(1, Math.min(5, maxCandidates)));
  if (shortlist.length === 0) {
    return {
      approved: false,
      selectedCandidate: null,
      runnerUpCandidate: null,
      approvedCandidates: [],
      score: 0,
      runnerUpScore: 0,
      reason: 'İncelenecek stok aday bulunamadı.',
      modelUsed: '',
      llmFailed: false,
      inspectedCount: 0,
    };
  }

  const fetched = await Promise.all(
    shortlist.map(async (cand) => {
      const thumbUrl = cand.thumbnailUrl || (mediaKind === 'image' ? cand.previewUrl : '');
      const img = thumbUrl ? await thumbnailFetcher(thumbUrl) : null;
      return { cand, img };
    })
  );

  const inspected = fetched.filter(
    (x): x is { cand: StockMediaCandidate; img: ThumbnailImagePayload } => Boolean(x.img?.data)
  );

  if (inspected.length === 0) {
    return {
      approved: false,
      selectedCandidate: null,
      runnerUpCandidate: null,
      approvedCandidates: [],
      score: 0,
      runnerUpScore: 0,
      reason: 'Stok adaylarının önizleme thumbnail görselleri alınamadı.',
      modelUsed: '',
      llmFailed: false,
      inspectedCount: 0,
    };
  }

  const visionSystemInstruction = buildVisionStockCuratorSystemInstruction(
    inspected.length,
    minScore
  );

  const visionSchema = {
    type: Type.OBJECT,
    properties: {
      selectedId: { type: Type.STRING },
      score: { type: Type.INTEGER },
      runnerUpId: { type: Type.STRING },
      runnerUpScore: { type: Type.INTEGER },
      thirdId: { type: Type.STRING },
      thirdScore: { type: Type.INTEGER },
      reason: { type: Type.STRING },
    },
    required: ['selectedId', 'score', 'reason'],
  };

  const sceneDurHint =
    mediaKind === 'video' && typeof sceneDurationSec === 'number' && sceneDurationSec > 0
      ? `\nSahne Süresi: ${sceneDurationSec.toFixed(1)} sn (tek klip tam kapsama eşiği >= ${(sceneDurationSec * CLIP_BUDGET_FULL_COVERAGE_RATIO).toFixed(1)} sn)`
      : '';
  const projectContextLine = String(projectContext || '').trim()
    ? `Belgesel Ana Konusu / Proje Bağlamı: ${String(projectContext).trim()}\n`
    : '';

  const parts: Array<Record<string, unknown>> = [
    {
      text: `${projectContextLine}SAHNE #${orderNumber} (${mediaKind === 'video' ? 'Doğal Video Adayları' : 'Doğal Fotoğraf Adayları'})
Anlatılan Konu / Başlık: ${title}
Tarihsel Dönem (Era): ${era || 'Belirtilmemiş'}${sceneDurHint}
Tam Türkçe Anlatım Bağlamı: ${(matchedExcerpt || title).slice(0, 600)}

Aşağıdaki ${inspected.length} thumbnail adayını sırayla incele; fantastik/mecaz tuzağı, yanlış meslek/kıyafet, modern araba/yazı veya belirsiz karanlık siluet içerenleri 0–5 puanla REDDET. Yalnızca sahne bağlamına gerçekten uyan ve >= ${minScore}/10 alan en iyi adayı seç; hiçbiri ${minScore}/10'u geçmiyorsa "NONE" döndür:`,
    },
  ];

  for (let i = 0; i < inspected.length; i++) {
    const { cand, img } = inspected[i];
    const durTag =
      mediaKind === 'video' && typeof cand.durationSec === 'number' && cand.durationSec > 0
        ? ` | süre=${cand.durationSec.toFixed(1)}s`
        : '';
    parts.push({
      text: `\n--- ADAY #${i + 1}: id="${cand.id}" | kaynak=${cand.source}${durTag} | başlık="${cand.title}" ---`,
    });
    parts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.data,
      },
    });
  }

  try {
    const llmRes = await llmInvoker({
      contents: [{ role: 'user', parts }],
      systemInstruction: visionSystemInstruction,
      responseSchema: visionSchema,
      label: `vision-stock-curator:scene-${orderNumber}`,
      expectJsonArray: false,
    });

    const parsedRaw = parseJsonFromLlmResponse<unknown>(llmRes.text || '{}');
    const obj = (
      Array.isArray(parsedRaw) ? parsedRaw[0] : parsedRaw
    ) as Record<string, unknown> | null;

    if (!obj || typeof obj !== 'object') {
      return {
        approved: false,
        selectedCandidate: null,
        runnerUpCandidate: null,
        approvedCandidates: [],
        score: 0,
        runnerUpScore: 0,
        reason: 'Vision hakemi geçerli JSON nesnesi döndürmedi (NONE).',
        modelUsed: llmRes.modelUsed || '',
        llmFailed: false,
        inspectedCount: inspected.length,
      };
    }

    const candById = new Map(inspected.map((x) => [x.cand.id, x.cand]));
    const rawSelected = String(obj.selectedId ?? '').trim();
    const rawScore = Number(obj.score);
    const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(10, Math.round(rawScore))) : 0;
    const reason = String(obj.reason || '').trim();
    const isNone = !rawSelected || rawSelected.toUpperCase() === 'NONE';

    // Also allow numeric index fallback if a model answered "1" instead of candidate id
    const resolveCandidateByIdOrIndex = (val: string): StockMediaCandidate | null => {
      if (!val || val.toUpperCase() === 'NONE') return null;
      if (candById.has(val)) return candById.get(val)!;
      const numMatch = val.match(/^#?(\d+)$/);
      if (numMatch) {
        const idx = Number(numMatch[1]) - 1;
        if (idx >= 0 && idx < inspected.length) return inspected[idx].cand;
      }
      return null;
    };

    const selectedCandidate =
      !isNone && score >= minScore ? resolveCandidateByIdOrIndex(rawSelected) : null;

    const rawRunnerUp = String(obj.runnerUpId ?? '').trim();
    const rawRunnerScore = Number(obj.runnerUpScore);
    const runnerUpScore = Number.isFinite(rawRunnerScore)
      ? Math.max(0, Math.min(10, Math.round(rawRunnerScore)))
      : 0;
    let runnerUpCandidate =
      runnerUpScore >= minScore ? resolveCandidateByIdOrIndex(rawRunnerUp) : null;
    if (runnerUpCandidate && selectedCandidate && runnerUpCandidate.id === selectedCandidate.id) {
      runnerUpCandidate = null;
    }

    const rawThird = String(obj.thirdId ?? '').trim();
    const rawThirdScore = Number(obj.thirdScore);
    const thirdScore = Number.isFinite(rawThirdScore)
      ? Math.max(0, Math.min(10, Math.round(rawThirdScore)))
      : 0;
    let thirdCandidate =
      thirdScore >= minScore ? resolveCandidateByIdOrIndex(rawThird) : null;
    if (
      thirdCandidate &&
      ((selectedCandidate && thirdCandidate.id === selectedCandidate.id) ||
        (runnerUpCandidate && thirdCandidate.id === runnerUpCandidate.id))
    ) {
      thirdCandidate = null;
    }

    const approvedCandidates: Array<{ candidate: StockMediaCandidate; score: number }> = [];
    if (selectedCandidate) approvedCandidates.push({ candidate: selectedCandidate, score });
    if (runnerUpCandidate) approvedCandidates.push({ candidate: runnerUpCandidate, score: runnerUpScore });
    if (thirdCandidate) approvedCandidates.push({ candidate: thirdCandidate, score: thirdScore });

    return {
      approved: Boolean(selectedCandidate),
      selectedCandidate,
      runnerUpCandidate,
      approvedCandidates,
      score,
      runnerUpScore: runnerUpCandidate ? runnerUpScore : 0,
      reason:
        reason ||
        (selectedCandidate
          ? `Vision Küratörü onayı (${score}/10).`
          : `Stok thumbnail adayları Vision eşik puanını (${minScore}/10) geçemedi (NONE).`),
      modelUsed: llmRes.modelUsed || '',
      llmFailed: false,
      inspectedCount: inspected.length,
    };
  } catch (err) {
    if (isFlashApprovalRequiredError(err) || isAutopilotCancelledError(err)) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[vision-stock-curator] Sahne #${orderNumber} Vision çağrısı başarısız:`, msg);
    return {
      approved: false,
      selectedCandidate: null,
      runnerUpCandidate: null,
      approvedCandidates: [],
      score: 0,
      runnerUpScore: 0,
      reason: `Vision Küratörü erişilemedi: ${msg.slice(0, 140)}`,
      modelUsed: '',
      llmFailed: true,
      inspectedCount: inspected.length,
    };
  }
}

export interface AutoConvertedAiSceneResult {
  sceneId: string;
  orderNumber: number;
  mediaType: 'ai_image' | 'motion_graphic';
  ok: true;
  convertedToAi: true;
  convertedMediaType: 'ai_image' | 'motion_graphic';
  convertedImagePrompt: string;
  convertedMotionSpec?:
    | {
        template: 'parallax_stage';
        data: {
          era?: string;
          title: string;
          subtitle: string;
          showTitleCard?: boolean;
          badgePosition?: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right' | 'hidden';
          visualPrompt: string;
          needsAiBackdrop: true;
        };
      }
    | {
        template: 'living_photo';
        data: {
          era: string;
          title: string;
          subtitle: string;
          showTitleCard?: boolean;
          badgePosition: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right' | 'hidden';
          lightingTone: 'golden' | 'warm' | 'cool' | 'neutral';
          visualPrompt: string;
          imagePath?: string;
          needsAiBackdrop: boolean;
          actors: Array<Record<string, unknown>>;
        };
      };
  motionBackdropImagePath?: string;
  motionNeedsAiBackdrop?: boolean;
  selectionSource:
    | 'converted_ai_image'
    | 'converted_parallax_motion'
    | 'converted_living_photo_budget';
  curatorReason: string;
}

/**
 * Automatic Living-Photo Conversion when a `stock_video` scene > 15s ends up with
 * total clip coverage < 60% of the scene duration even after multi-clip budget attempts.
 * Uses the best KEEP archive photo if available, otherwise sets `needsAiBackdrop: true`.
 */
export function buildLivingPhotoBudgetFallbackResult(params: {
  sceneId: string;
  orderNumber: number;
  title: string;
  era: string;
  durationSec: number;
  matchedExcerpt?: string;
  stockQueries?: string[];
  imagePrompt?: string;
  totalClipDurationSec: number;
  archiveImagePath?: string;
  reason?: string;
}): AutoConvertedAiSceneResult {
  const {
    sceneId,
    orderNumber,
    title,
    era,
    durationSec,
    matchedExcerpt = '',
    stockQueries = [],
    imagePrompt = '',
    totalClipDurationSec,
    archiveImagePath,
    reason,
  } = params;

  const rawCleanTitle = String(title || '').trim();
  const livingTitle = sanitizeMotionTitle(rawCleanTitle, 50);
  const cleanEra = sanitizeMotionTitle(era || '', 48);
  const existingPrompt = String(imagePrompt || '').trim();
  const queryHint = stockQueries
    .map((q) => String(q || '').trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(', ');

  const convertedImagePrompt =
    existingPrompt ||
    `Authentic historical documentary photograph of ${queryHint || livingTitle || rawCleanTitle || 'historical documentary scene'}${
      cleanEra ? `, ${cleanEra}` : ''
    }${
      matchedExcerpt ? `, ${matchedExcerpt.slice(0, 140)}` : ''
    }, natural atmospheric lighting, weathered authentic textures, full-frame edge-to-edge photograph`;

  const coveragePct = Math.round((totalClipDurationSec / Math.max(1, durationSec)) * 100);
  const hasArchiveImg = Boolean(archiveImagePath && archiveImagePath.trim());
  const defaultReason = `${Math.round(durationSec)} sn sahne için toplam klip süresi (${totalClipDurationSec.toFixed(1)} sn, %${coveragePct}) %60 sınırının altında kaldığı için otomatik Canlanan Fotoğraf (living_photo) animasyonuna dönüştürüldü${
    hasArchiveImg ? ' (KEEP arşiv fotoğrafı bağlandı)' : ' (AI Studio arka plan kuyruğuna eklendi)'
  }.`;

  const cleanEraBadge = sanitizeCleanEraBadge(cleanEra, 48);
  return {
    sceneId,
    orderNumber,
    mediaType: 'motion_graphic',
    ok: true,
    convertedToAi: true,
    convertedMediaType: 'motion_graphic',
    convertedImagePrompt,
    convertedMotionSpec: {
      template: 'living_photo',
      data: {
        era: cleanEraBadge,
        title: '',
        subtitle: '',
        showTitleCard: false,
        badgePosition: cleanEraBadge ? 'top_right' : 'hidden',
        lightingTone: 'golden',
        visualPrompt: convertedImagePrompt,
        ...(hasArchiveImg
          ? { imagePath: archiveImagePath!.trim(), needsAiBackdrop: false }
          : { needsAiBackdrop: true }),
        actors: [{ type: 'atmosphere', mode: 'god_rays', intensity: 0.75 }],
      },
    },
    ...(hasArchiveImg ? { motionBackdropImagePath: archiveImagePath!.trim() } : {}),
    motionNeedsAiBackdrop: !hasArchiveImg,
    selectionSource: 'converted_living_photo_budget',
    curatorReason: reason || defaultReason,
  };
}

/**
 * Automatic Smart AI Conversion when neither Local Archive nor Pexels/Pixabay/Wikimedia
 * has a >= 7/10 approved candidate:
 * - If durationSec > 18.5s -> converts to `motion_graphic` (`parallax_stage` + `needsAiBackdrop: true`)
 *   so it never violates the static image duration ceiling.
 * - Otherwise -> converts to `ai_image` (enters AI Studio queue).
 */
export function buildAutoConvertedAiSceneResult(params: {
  sceneId: string;
  orderNumber: number;
  title: string;
  era: string;
  durationSec: number;
  matchedExcerpt?: string;
  stockQueries?: string[];
  imagePrompt?: string;
  reason?: string;
}): AutoConvertedAiSceneResult {
  const {
    sceneId,
    orderNumber,
    title,
    era,
    durationSec,
    matchedExcerpt = '',
    stockQueries = [],
    imagePrompt = '',
    reason = 'Uygun stok bulunamadığı için otomatik YZ kuyruğuna çevrildi.',
  } = params;

  const rawTitle = String(title || '').trim();
  const cleanTitle = sanitizeMotionTitle(rawTitle, 72);
  const cleanEra = sanitizeMotionTitle(era || '', 48);
  const existingPrompt = String(imagePrompt || '').trim();
  const queryHint = stockQueries
    .map((q) => String(q || '').trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(', ');

  const convertedImagePrompt =
    existingPrompt ||
    `Cinematic historical documentary scene: ${queryHint || cleanTitle || rawTitle || 'historical documentary scene'}${
      cleanEra ? `, historical era: ${cleanEra}` : ''
    }${
      matchedExcerpt ? `, context: ${matchedExcerpt.slice(0, 140)}` : ''
    }, dramatic natural lighting, 16:9 widescreen, photorealistic, no text, no modern objects`;

  if (durationSec > STATIC_IMAGE_AI_CONVERSION_LIMIT_SEC) {
    const cleanEraBadge = sanitizeCleanEraBadge(cleanEra, 48);
    return {
      sceneId,
      orderNumber,
      mediaType: 'motion_graphic',
      ok: true,
      convertedToAi: true,
      convertedMediaType: 'motion_graphic',
      convertedImagePrompt,
      convertedMotionSpec: {
        template: 'parallax_stage',
        data: {
          era: cleanEraBadge,
          title: '',
          subtitle: '',
          showTitleCard: false,
          badgePosition: cleanEraBadge ? 'top_right' : 'hidden',
          visualPrompt: convertedImagePrompt,
          needsAiBackdrop: true,
        },
      },
      motionNeedsAiBackdrop: true,
      selectionSource: 'converted_parallax_motion',
      curatorReason: reason,
    };
  }

  return {
    sceneId,
    orderNumber,
    mediaType: 'ai_image',
    ok: true,
    convertedToAi: true,
    convertedMediaType: 'ai_image',
    convertedImagePrompt,
    selectionSource: 'converted_ai_image',
    curatorReason: reason,
  };
}

/**
 * Orchestrates Vision curation for a remote stock scene and guarantees:
 * - When Vision returns NONE (< 7/10), ZERO remote stock files are downloaded and the scene is
 *   converted automatically to `ai_image` (or `parallax_stage` + `needsAiBackdrop: true` if > 18.5s).
 * - When Vision approves (>= 7/10), ONLY the approved candidate is passed to `downloader`.
 */
export async function resolveRemoteStockWithVisionOrConvert(params: {
  sceneId: string;
  orderNumber: number;
  title: string;
  era: string;
  durationSec: number;
  matchedExcerpt: string;
  projectContext?: string;
  mediaKind: StockMediaKind;
  stockQueries: string[];
  imagePrompt?: string;
  remoteCandidates: StockMediaCandidate[];
  usedMediaKeys?: Set<string>;
  llmInvoker: CuratorLlmInvoker;
  thumbnailFetcher?: RemoteThumbnailFetcher;
  downloader: (candidate: StockMediaCandidate, suffix?: string) => Promise<{
    relativePath: string;
    previewUrl: string;
  }>;
}): Promise<
  | {
      outcome: 'downloaded';
      primaryCandidate: StockMediaCandidate;
      primaryDownload: { relativePath: string; previewUrl: string };
      runnerUpCandidate: StockMediaCandidate | null;
      extraApprovedCandidates: StockMediaCandidate[];
      score: number;
      reason: string;
      modelUsed: string;
    }
  | {
      outcome: 'converted_to_ai';
      converted: AutoConvertedAiSceneResult;
      score: number;
      reason: string;
      modelUsed: string;
    }
  | {
      outcome: 'llm_failed';
      reason: string;
    }
> {
  const {
    sceneId,
    orderNumber,
    title,
    era,
    durationSec,
    matchedExcerpt,
    projectContext = '',
    mediaKind,
    stockQueries,
    imagePrompt,
    remoteCandidates,
    usedMediaKeys,
    llmInvoker,
    thumbnailFetcher,
    downloader,
  } = params;

  // v4.0-A: Strictly filter out already-used media (global uniqueness lock) AND hard-rejected rule violators BEFORE Vision!
  const eligibleCandidates = remoteCandidates.filter((cand) => {
    if (
      usedMediaKeys &&
      isMediaAlreadyUsed(usedMediaKeys, {
        id: cand.id,
        source: cand.source,
        downloadUrl: cand.downloadUrl,
      })
    ) {
      return false;
    }
    if (
      isCandidateHardRejectedByCuratorRules({
        candidateText: `${cand.title || ''} ${cand.author || ''}`,
        sceneEra: era,
        sceneTitle: title,
        sceneExcerpt: matchedExcerpt,
      }).rejected
    ) {
      return false;
    }
    return true;
  });

  if (eligibleCandidates.length === 0) {
    return {
      outcome: 'converted_to_ai',
      converted: buildAutoConvertedAiSceneResult({
        sceneId,
        orderNumber,
        title,
        era,
        durationSec,
        matchedExcerpt,
        stockQueries,
        imagePrompt,
        reason: 'Pexels / Pixabay / Wikimedia üzerinde benzersiz uygun aday bulunamadığı için YZ kuyruğuna çevrildi.',
      }),
      score: 0,
      reason: 'Pexels / Pixabay / Wikimedia üzerinde benzersiz uygun aday bulunamadı.',
      modelUsed: '',
    };
  }

  const visionRes = await curateRemoteStockWithVision({
    sceneId,
    orderNumber,
    title,
    era,
    matchedExcerpt,
    projectContext,
    mediaKind,
    sceneDurationSec: durationSec,
    candidates: eligibleCandidates,
    llmInvoker,
    thumbnailFetcher,
  });

  if (visionRes.llmFailed) {
    return {
      outcome: 'llm_failed',
      reason: visionRes.reason,
    };
  }

  // Filter Vision-approved candidates once more against global usedMediaKeys lock
  const freshApproved = visionRes.approvedCandidates.filter(
    (entry) =>
      !usedMediaKeys ||
      !isMediaAlreadyUsed(usedMediaKeys, {
        id: entry.candidate.id,
        source: entry.candidate.source,
        downloadUrl: entry.candidate.downloadUrl,
      })
  );

  if (!visionRes.approved || freshApproved.length === 0) {
    return {
      outcome: 'converted_to_ai',
      converted: buildAutoConvertedAiSceneResult({
        sceneId,
        orderNumber,
        title,
        era,
        durationSec,
        matchedExcerpt,
        stockQueries,
        imagePrompt,
        reason: visionRes.reason,
      }),
      score: visionRes.score,
      reason: visionRes.reason,
      modelUsed: visionRes.modelUsed,
    };
  }

  // Single-Clip Full-Coverage Priority: among Vision-approved (>= 7/10) video candidates,
  // prioritize one whose duration >= durationSec * 0.78 to cover the entire scene cleanly in 1 clip!
  let primaryCandidate = freshApproved[0].candidate;
  let extraApprovedCandidates: StockMediaCandidate[] = freshApproved
    .map((a) => a.candidate)
    .filter((c) => c.id !== primaryCandidate.id);

  if (mediaKind === 'video' && freshApproved.length > 1) {
    const budgetPick = selectClipsForDurationBudget({
      sceneDurationSec: durationSec,
      candidates: freshApproved.map((a) => ({
        id: a.candidate.id,
        durationSec: a.candidate.durationSec,
        score: a.score,
        cand: a.candidate,
      })),
    });
    if (budgetPick.singleClipFullCoverage && budgetPick.selected[0]) {
      primaryCandidate = budgetPick.selected[0].cand;
      extraApprovedCandidates = freshApproved
        .map((a) => a.candidate)
        .filter((c) => c.id !== primaryCandidate.id);
    }
  }

  if (usedMediaKeys) {
    markMediaAsUsed(usedMediaKeys, {
      id: primaryCandidate.id,
      source: primaryCandidate.source,
      downloadUrl: primaryCandidate.downloadUrl,
    });
  }

  const primaryDownload = await downloader(
    primaryCandidate,
    mediaKind === 'video' ? 'a' : undefined
  );
  if (usedMediaKeys && primaryDownload?.relativePath) {
    markMediaAsUsed(usedMediaKeys, { relativePath: primaryDownload.relativePath });
  }
  return {
    outcome: 'downloaded',
    primaryCandidate,
    primaryDownload,
    runnerUpCandidate: extraApprovedCandidates[0] || null,
    extraApprovedCandidates,
    score: visionRes.score,
    reason: visionRes.reason,
    modelUsed: visionRes.modelUsed,
  };
}


function formatMMSS(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatMMSSTenth(sec: number): string {
  const clamped = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalTenths = Math.round(clamped * 10);
  const tenths = totalTenths % 10;
  const totalSec = Math.floor(totalTenths / 10);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
}

export function extractTranscriptSnippet(text: string, maxLen = 110): string {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  const slice = cleaned.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxLen * 0.65) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\s-]+$/, '')}…`;
}

export interface IndexedSegmentAnchor {
  segIdx: number;
  startSec: number;
  endSec: number;
  text: string;
}

export interface SegmentBlockWindow {
  blockStartSegIdx: number;
  blockEndSegIdx: number;
  windowStartSec: number;
  windowEndSec: number;
  segments: IndexedSegmentAnchor[];
}

export function formatIndexedSegmentsForPrompt(
  segments: IndexedSegmentAnchor[],
  compact = false
): string {
  if (compact) {
    return segments
      .map(
        (s) =>
          `[SEG #${s.segIdx}|${formatMMSS(s.startSec)}] ${String(s.text || '').replace(/\s+/g, ' ').trim()}`
      )
      .join('\n');
  }
  return segments
    .map(
      (s) =>
        `[SEG #${s.segIdx} | ${formatMMSSTenth(s.startSec)}-${formatMMSSTenth(s.endSec)}] ${String(s.text || '').replace(/\s+/g, ' ').trim()}`
    )
    .join('\n');
}

export function findNearestSegIdxBySec(
  orderedSegs: IndexedSegmentAnchor[],
  targetSec: number
): number {
  if (orderedSegs.length === 0) return 0;
  if (!Number.isFinite(targetSec)) return orderedSegs[0].segIdx;
  let best = orderedSegs[0].segIdx;
  let bestDist = Infinity;
  for (const seg of orderedSegs) {
    if (targetSec >= seg.startSec && targetSec <= seg.endSec) {
      return seg.segIdx;
    }
    const dist = Math.min(Math.abs(targetSec - seg.startSec), Math.abs(targetSec - seg.endSec));
    if (dist < bestDist) {
      bestDist = dist;
      best = seg.segIdx;
    }
  }
  return best;
}

/**
 * Splits a full transcript segment array into contiguous, zero-overlap, zero-gap
 * segment-index blocks so block[b].blockStartSegIdx === block[b-1].blockEndSegIdx + 1
 * and block[b].windowStartSec === block[b-1].windowEndSec.
 */
export function partitionSegmentsIntoBlocks(
  segments: Array<{ startSec: number; endSec: number; text: string }>,
  totalDurationSec: number,
  blockSec = 600,
  singleCallMaxSec = 720
): SegmentBlockWindow[] {
  const m = segments.length;
  if (m === 0) return [];

  const indexed: IndexedSegmentAnchor[] = segments.map((s, idx) => ({
    segIdx: idx,
    startSec: Number(Math.max(0, Number(s.startSec) || 0).toFixed(2)),
    endSec: Number(Math.max(0.05, Number(s.endSec) || 0).toFixed(2)),
    text: String(s.text || '').trim(),
  }));

  const maxSegEnd = indexed.reduce((acc, s) => Math.max(acc, s.endSec), 0);
  const safeTotal = Number(Math.max(2, totalDurationSec || maxSegEnd).toFixed(2));

  if (safeTotal <= singleCallMaxSec || m <= 2) {
    return [
      {
        blockStartSegIdx: 0,
        blockEndSegIdx: m - 1,
        windowStartSec: 0,
        windowEndSec: safeTotal,
        segments: indexed,
      },
    ];
  }

  const mergeTailSec = Math.round(blockSec * 0.3);
  const blocks: SegmentBlockWindow[] = [];
  let segCursor = 0;
  let timeCursor = 0;

  while (segCursor < m) {
    const remainingSec = safeTotal - timeCursor;
    if (remainingSec <= blockSec + mergeTailSec || segCursor >= m - 1) {
      blocks.push({
        blockStartSegIdx: segCursor,
        blockEndSegIdx: m - 1,
        windowStartSec: Number(timeCursor.toFixed(2)),
        windowEndSec: safeTotal,
        segments: indexed.slice(segCursor, m),
      });
      break;
    }

    const targetEndSec = timeCursor + blockSec;
    let endIdx = segCursor;
    while (endIdx + 1 < m && indexed[endIdx + 1].startSec < targetEndSec) {
      endIdx += 1;
    }
    // Guarantee at least 1 segment left for next block unless we're at the very end
    if (endIdx >= m - 1) {
      blocks.push({
        blockStartSegIdx: segCursor,
        blockEndSegIdx: m - 1,
        windowStartSec: Number(timeCursor.toFixed(2)),
        windowEndSec: safeTotal,
        segments: indexed.slice(segCursor, m),
      });
      break;
    }

    const nextSegStart = indexed[endIdx + 1].startSec;
    const rawBoundarySec =
      Number.isFinite(nextSegStart) && nextSegStart > timeCursor + 1
        ? Math.min(safeTotal - 1, nextSegStart)
        : Math.min(safeTotal - 1, Math.max(timeCursor + 1, indexed[endIdx].endSec));
    const boundarySec = Number(rawBoundarySec.toFixed(2));

    blocks.push({
      blockStartSegIdx: segCursor,
      blockEndSegIdx: endIdx,
      windowStartSec: Number(timeCursor.toFixed(2)),
      windowEndSec: boundarySec,
      segments: indexed.slice(segCursor, endIdx + 1),
    });

    segCursor = endIdx + 1;
    timeCursor = boundarySec;
  }

  return blocks;
}

export interface RawAnchoredSceneInput {
  startSegIdx?: number;
  endSegIdx?: number;
  startSec?: number;
  endSec?: number;
}

export interface AnchoredSceneTiming<T extends RawAnchoredSceneInput> {
  item: T;
  startSegIdx: number;
  endSegIdx: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  transcriptSnippet: string;
}

/**
 * Deterministic Zero-Drift Segment-Index Normalizer for a single documentary block.
 * - Ignores drifted LLM startSec/endSec whenever valid startSegIdx/endSegIdx are provided.
 * - Locks first scene startSegIdx = blockStartSegIdx and last scene endSegIdx = blockEndSegIdx.
 * - Enforces startSegIdx <= endSegIdx and scene[i+1].startSegIdx = scene[i].endSegIdx + 1.
 * - Computes exact contiguous zero-gap startSec/endSec directly from Deepgram segments.
 * - Extracts transcriptSnippet (~110 chars) from segments[startSegIdx].
 */
export function normalizeBlockScenesBySegmentIndex<T extends RawAnchoredSceneInput>(
  rawItems: T[],
  orderedSegs: IndexedSegmentAnchor[],
  blockStartSegIdx: number,
  blockEndSegIdx: number,
  windowStartSec: number,
  windowEndSec: number
): Array<AnchoredSceneTiming<T>> {
  const safeWinStart = Number(Math.max(0, windowStartSec).toFixed(2));
  const safeWinEnd = Number(Math.max(safeWinStart + 0.5, windowEndSec).toFixed(2));

  if (rawItems.length === 0) return [];

  const segByIdx = new Map<number, IndexedSegmentAnchor>();
  for (const s of orderedSegs) {
    segByIdx.set(s.segIdx, s);
  }
  const segCount = Math.max(1, blockEndSegIdx - blockStartSegIdx + 1);

  // Special case: only 1 segment in block -> allow proportional sub-segment time split while anchoring to that segment
  if (segCount === 1) {
    const n = rawItems.length;
    const totalDur = Math.max(0.5, safeWinEnd - safeWinStart);
    const step = totalDur / n;
    const snippet = extractTranscriptSnippet(segByIdx.get(blockStartSegIdx)?.text || '');
    return rawItems.map((item, idx) => {
      const sSec = idx === 0 ? safeWinStart : Number((safeWinStart + idx * step).toFixed(2));
      const eSec = idx === n - 1 ? safeWinEnd : Number((safeWinStart + (idx + 1) * step).toFixed(2));
      return {
        item,
        startSegIdx: blockStartSegIdx,
        endSegIdx: blockEndSegIdx,
        startSec: sSec,
        endSec: eSec,
        durationSec: Number(Math.max(0.5, eSec - sSec).toFixed(2)),
        transcriptSnippet: snippet,
      };
    });
  }

  // If Gemini returned more scenes than segments in this block, trim evenly to segCount so every scene owns >=1 segment
  const effectiveItems: T[] =
    rawItems.length > segCount
      ? Array.from({ length: segCount }, (_, i) => {
          const srcIdx = Math.min(
            rawItems.length - 1,
            Math.floor((i * rawItems.length) / segCount)
          );
          return rawItems[srcIdx];
        })
      : rawItems;

  const n = effectiveItems.length;

  // Resolve candidate startSegIdx per scene (index-first; sec fallback only if index missing)
  const rawStarts: number[] = new Array(n).fill(blockStartSegIdx);
  rawStarts[0] = blockStartSegIdx;

  for (let i = 1; i < n; i++) {
    const item = effectiveItems[i];
    const prevItem = effectiveItems[i - 1];
    let cand: number;

    const rawS = Number(item.startSegIdx);
    const prevE = Number(prevItem.endSegIdx);
    if (Number.isFinite(rawS)) {
      cand = Math.round(rawS);
    } else if (Number.isFinite(prevE)) {
      cand = Math.round(prevE) + 1;
    } else if (Number.isFinite(Number(item.startSec))) {
      cand = findNearestSegIdxBySec(orderedSegs, Number(item.startSec));
    } else {
      cand = blockStartSegIdx + Math.round((i / n) * segCount);
    }

    const minAllowed = rawStarts[i - 1] + 1;
    const maxAllowed = blockEndSegIdx - (n - 1 - i);
    if (cand < minAllowed) cand = minAllowed;
    if (cand > maxAllowed) cand = maxAllowed;
    rawStarts[i] = cand;
  }

  const segRanges = effectiveItems.map((item, idx) => {
    const startSegIdx = rawStarts[idx];
    const endSegIdx = idx < n - 1 ? rawStarts[idx + 1] - 1 : blockEndSegIdx;
    return { item, startSegIdx, endSegIdx };
  });

  // Derive exact contiguous zero-gap timestamps directly from Deepgram segments
  const totalDur = Math.max(0.5, safeWinEnd - safeWinStart);
  const minStep = totalDur >= n * 1.0 ? 0.5 : Number((totalDur / n).toFixed(2));
  const out: Array<AnchoredSceneTiming<T>> = [];

  for (let i = 0; i < n; i++) {
    const { item, startSegIdx, endSegIdx } = segRanges[i];
    const sSec = i === 0 ? safeWinStart : out[i - 1].endSec;

    let eSec: number;
    if (i === n - 1) {
      eSec = safeWinEnd;
    } else {
      const nextStartSeg = segByIdx.get(segRanges[i + 1].startSegIdx);
      const currEndSeg = segByIdx.get(endSegIdx);
      const rawAnchor =
        nextStartSeg && Number.isFinite(nextStartSeg.startSec)
          ? nextStartSeg.startSec
          : currEndSeg && Number.isFinite(currEndSeg.endSec)
            ? currEndSeg.endSec
            : sSec + totalDur / n;

      const minEnd = Number((sSec + minStep).toFixed(2));
      const maxEnd = Number((safeWinEnd - (n - 1 - i) * minStep).toFixed(2));
      eSec = Number(Math.max(minEnd, Math.min(maxEnd, rawAnchor)).toFixed(2));
    }

    const durSec = Number(Math.max(0.5, eSec - sSec).toFixed(2));
    const segText = segByIdx.get(startSegIdx)?.text || '';

    out.push({
      item,
      startSegIdx,
      endSegIdx,
      startSec: sSec,
      endSec: eSec,
      durationSec: durSec,
      transcriptSnippet: extractTranscriptSnippet(segText, 110),
    });
  }

  return out;
}

/**
 * Splits an oversized anchored scene into `parts` sub-ranges strictly within
 * [sc.startSegIdx .. sc.endSegIdx] and [sc.startSec .. sc.endSec], preserving
 * exact Deepgram timestamps and transcriptSnippet for each sub-scene.
 */
export function splitAnchoredSceneSegmentRange(
  sc: { startSegIdx: number; endSegIdx: number; startSec: number; endSec: number; transcriptSnippet: string },
  parts: number,
  segByIdx: Map<number, IndexedSegmentAnchor>
): Array<{
  startSegIdx: number;
  endSegIdx: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  transcriptSnippet: string;
}> {
  const safeParts = Math.max(2, Math.floor(parts));
  const segCount = Math.max(1, sc.endSegIdx - sc.startSegIdx + 1);
  const out: Array<{
    startSegIdx: number;
    endSegIdx: number;
    startSec: number;
    endSec: number;
    durationSec: number;
    transcriptSnippet: string;
  }> = [];

  if (segCount >= safeParts) {
    // Partition segment indices proportionally by target duration within [sc.startSec .. sc.endSec]
    const totalDur = Math.max(0.5, sc.endSec - sc.startSec);
    const targetPartDur = totalDur / safeParts;
    const subStarts: number[] = new Array(safeParts).fill(sc.startSegIdx);
    subStarts[0] = sc.startSegIdx;

    for (let p = 1; p < safeParts; p++) {
      const targetSec = sc.startSec + p * targetPartDur;
      const minAllowed = subStarts[p - 1] + 1;
      const maxAllowed = sc.endSegIdx - (safeParts - 1 - p);
      let bestIdx = minAllowed;
      let bestDist = Infinity;
      for (let idx = minAllowed; idx <= maxAllowed; idx++) {
        const seg = segByIdx.get(idx);
        const d = seg ? Math.abs(seg.startSec - targetSec) : Math.abs(idx - (sc.startSegIdx + (p / safeParts) * segCount));
        if (d < bestDist) {
          bestDist = d;
          bestIdx = idx;
        }
      }
      subStarts[p] = bestIdx;
    }

    const minStep = totalDur >= safeParts * 1.0 ? 0.5 : Number((totalDur / safeParts).toFixed(2));
    for (let p = 0; p < safeParts; p++) {
      const sIdx = subStarts[p];
      const eIdx = p < safeParts - 1 ? subStarts[p + 1] - 1 : sc.endSegIdx;
      const sSec = p === 0 ? sc.startSec : out[p - 1].endSec;
      let eSec: number;
      if (p === safeParts - 1) {
        eSec = sc.endSec;
      } else {
        const nextSeg = segByIdx.get(subStarts[p + 1]);
        const rawEnd = nextSeg ? nextSeg.startSec : sc.startSec + (p + 1) * targetPartDur;
        const minEnd = Number((sSec + minStep).toFixed(2));
        const maxEnd = Number((sc.endSec - (safeParts - 1 - p) * minStep).toFixed(2));
        eSec = Number(Math.max(minEnd, Math.min(maxEnd, rawEnd)).toFixed(2));
      }
      const segText = segByIdx.get(sIdx)?.text || '';
      out.push({
        startSegIdx: sIdx,
        endSegIdx: eIdx,
        startSec: sSec,
        endSec: eSec,
        durationSec: Number(Math.max(0.5, eSec - sSec).toFixed(2)),
        transcriptSnippet: extractTranscriptSnippet(segText, 110) || sc.transcriptSnippet,
      });
    }
    return out;
  }

  // Fewer segments than parts: distribute sub-scenes evenly across [sc.startSec .. sc.endSec]
  const totalDur = Math.max(0.5, sc.endSec - sc.startSec);
  const partDur = totalDur / safeParts;
  for (let p = 0; p < safeParts; p++) {
    const sSec = p === 0 ? sc.startSec : Number((sc.startSec + p * partDur).toFixed(2));
    const eSec = p === safeParts - 1 ? sc.endSec : Number((sc.startSec + (p + 1) * partDur).toFixed(2));
    const mappedSegIdx = Math.min(
      sc.endSegIdx,
      sc.startSegIdx + Math.floor((p * segCount) / safeParts)
    );
    const mappedEndIdx =
      p === safeParts - 1
        ? sc.endSegIdx
        : Math.max(mappedSegIdx, Math.min(sc.endSegIdx, sc.startSegIdx + Math.floor(((p + 1) * segCount) / safeParts) - 1));
    const segText = segByIdx.get(mappedSegIdx)?.text || '';
    out.push({
      startSegIdx: mappedSegIdx,
      endSegIdx: mappedEndIdx,
      startSec: sSec,
      endSec: eSec,
      durationSec: Number(Math.max(0.5, eSec - sSec).toFixed(2)),
      transcriptSnippet: extractTranscriptSnippet(segText, 110) || sc.transcriptSnippet,
    });
  }
  return out;
}

/**
 * Maximum number of consecutive deterministic sub-scenes allowed when splitting a single
 * oversized scene without a fresh Gemini plan, preventing 8–10x identical scene cloning.
 */
export const MAX_DETERMINISTIC_CLONE_PARTS = 3;

const CLONE_FRAMING_SUFFIX_RE =
  /\s*\((?:Geniş Plan|Orta Plan|Yakın Detay|Alternatif Açı)\)\s*$/iu;

const SUBSCENE_STOPWORDS_TR = new Set([
  've', 'veya', 'ile', 'ama', 'fakat', 'ancak', 'lakin', 'çünkü', 'oysa', 'ise',
  'bir', 'bu', 'şu', 'o', 'bunlar', 'şunlar', 'onlar', 'bunu', 'bunun', 'bunda',
  'de', 'da', 'ki', 'mi', 'mı', 'mu', 'mü', 'ne', 'nasıl', 'neden', 'niçin',
  'için', 'gibi', 'kadar', 'göre', 'üzere', 'karşı', 'doğru', 'sonra', 'önce',
  'daha', 'çok', 'en', 'pek', 'her', 'tüm', 'bütün', 'bazı', 'hiç', 'hep',
  'olan', 'olarak', 'oldu', 'olduğu', 'olmuş', 'eden', 'etti', 'etmiş', 'olanlar',
  'var', 'yok', 'idi', 'miş', 'artık', 'şimdi', 'burada', 'orada', 'şöyle', 'böyle',
  'işte', 'sadece', 'yalnızca', 'hatta', 'ayrıca', 'hem', 'ya', 'bile', 'zaten',
]);

/**
 * Threshold above which a single scene is treated as a "mega-scene" that Gemini
 * skipped/collapsed and MUST be automatically re-planned into distinct sub-scenes.
 * Matches `> Math.max(maxVisualDuration * 1.8, 35)`.
 */
export function getMegaSceneThresholdSec(maxSceneSec: number): number {
  const safeMax = Math.max(8, Number(maxSceneSec) || 25);
  return Number(Math.max(35, safeMax * 1.8).toFixed(2));
}

/**
 * Threshold above which the 0-AI Sync Auditor flags ANY scene (regardless of media type)
 * as a critical Giant Scene (`severity: 'error'`).
 * Matches `> Math.max(maxVisualDuration * 1.75, 35)`.
 */
export function getSyncAuditorGiantThresholdSec(maxSceneSec: number): number {
  const safeMax = Math.max(8, Number(maxSceneSec) || 25);
  return Number(Math.max(35, safeMax * 1.75).toFixed(2));
}

/**
 * Identifies mega-scenes exceeding `Math.max(45, maxSceneSec * 2.5)` seconds.
 */
export function detectMegaScenes<
  T extends { startSegIdx: number; endSegIdx: number; durationSec: number }
>(
  scenes: T[],
  maxSceneSec: number
): Array<{ index: number; scene: T; thresholdSec: number }> {
  const thresholdSec = getMegaSceneThresholdSec(maxSceneSec);
  const hits: Array<{ index: number; scene: T; thresholdSec: number }> = [];
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    if (Number(sc.durationSec) > thresholdSec + 1e-6) {
      hits.push({ index: i, scene: sc, thresholdSec });
    }
  }
  return hits;
}

/**
 * Derives a distinctive Turkish title for deterministic sub-scenes (`partIndex >= 1`)
 * from that sub-scene's own `transcriptSnippet` instead of cloning the parent title verbatim.
 */
export function deriveDistinctSubSceneTitle(
  baseTitle: string,
  subSnippet: string,
  partIndex: number,
  fallbackSuffix: string
): string {
  const cleanBase = String(baseTitle || '')
    .replace(CLONE_FRAMING_SUFFIX_RE, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (partIndex === 0) {
    return cleanBase || 'Belgesel Sahnesi';
  }

  const baseNormTokens = new Set(
    cleanBase
      .toLocaleLowerCase('tr-TR')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3)
      .map((w) => w.slice(0, 5))
  );

  // Preserve internal Turkish apostrophes (e.g. "Ovası'nda", "Göbeklitepe’nin") so suffixes NEVER split into separate capitalized words!
  const snippetWords = String(subSnippet || '')
    .replace(/[…"“”«»()[\]{}:;!?.,/\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/^['’]+|['’]+$/g, ''))
    .filter((w) => w.length >= 3);

  const distinctive: string[] = [];
  const seen = new Set<string>();
  for (const word of snippetWords) {
    const lower = word.toLocaleLowerCase('tr-TR');
    const rootLower = lower.split(/['’]/)[0] || lower;
    if (SUBSCENE_STOPWORDS_TR.has(lower) || SUBSCENE_STOPWORDS_TR.has(rootLower)) continue;
    const stem = rootLower.slice(0, 5);
    if (baseNormTokens.has(stem) || seen.has(stem)) continue;
    seen.add(stem);
    const formatted = toTurkishTitleWordSafe(word, true);
    if (formatted) {
      distinctive.push(formatted);
    }
    if (distinctive.length >= 4) break;
  }

  if (distinctive.length >= 2) {
    const subTopic = distinctive.join(' ');
    if (!cleanBase) return subTopic;
    const combined = `${cleanBase} — ${subTopic}`;
    if (combined.length <= 58) return combined;
    const shortBase = cleanBase.split(/\s+/).slice(0, 3).join(' ');
    const shorter = `${shortBase} — ${subTopic}`;
    return shorter.length <= 58 ? shorter : subTopic;
  }

  return `${cleanBase || 'Belgesel Sahnesi'}${fallbackSuffix}`;
}

/**
 * Deterministic segment-index anchor for `/api/align-images`:
 * - Locks image 0 to startSegIdx=0, startSec=0.0.
 * - Preserves exact `timingPlan` number-first locks when provided.
 * - Enforces strictly increasing startSegIdx & startSec, prevents bunching at the start
 *   or overflowing totalDurationSec, and attaches transcriptSnippet from segments[startSegIdx].
 */
export function anchorAlignmentsBySegmentIndex(
  images: Array<{ orderNumber: number; filename: string; cleanTitle: string }>,
  transcriptSegments: Array<{ startSec: number; endSec: number; text: string }>,
  aiAlignments: Array<{
    index?: number;
    filename?: string;
    startSegIdx?: number;
    startSec?: number;
    matchedExcerpt?: string;
  }>,
  planByOrder: Map<
    number,
    { orderNumber: number; title: string; startSec: number; endSec: number; durationSec: number }
  >,
  totalDur: number
): Array<{
  index: number;
  filename: string;
  startSec: number;
  startSegIdx?: number;
  endSegIdx?: number;
  matchedExcerpt: string;
  transcriptSnippet?: string;
}> {
  const n = images.length;
  if (n === 0) return [];

  const safeTotal = Number(Math.max(2, totalDur).toFixed(2));
  const minStep = safeTotal >= n * 2.0 ? 2.0 : Number((safeTotal / n).toFixed(2));
  const orderedSegs: IndexedSegmentAnchor[] = transcriptSegments.map((s, idx) => ({
    segIdx: idx,
    startSec: Number(Math.max(0, Number(s.startSec) || 0).toFixed(2)),
    endSec: Number(Math.max(0.05, Number(s.endSec) || 0).toFixed(2)),
    text: String(s.text || '').trim(),
  }));
  const segCount = orderedSegs.length;

  // Map AI output by 0-based index
  const aiByIdx = new Map<
    number,
    { startSegIdx?: number; startSec?: number; matchedExcerpt?: string }
  >();
  for (let i = 0; i < aiAlignments.length; i++) {
    const a = aiAlignments[i];
    if (!a) continue;
    const idx =
      typeof a.index === 'number' && Number.isInteger(a.index) && a.index >= 0 && a.index < n
        ? a.index
        : i;
    if (!aiByIdx.has(idx)) aiByIdx.set(idx, a);
  }

  // First pass: resolve raw segIdx & startSec per image
  const resolvedSegIdx: Array<number | undefined> = new Array(n).fill(undefined);
  const resolvedSec: number[] = new Array(n).fill(0);
  const isLocked: boolean[] = new Array(n).fill(false);

  for (let i = 0; i < n; i++) {
    const img = images[i];
    const ai = aiByIdx.get(i);
    const matchedPlan = planByOrder.get(Number(img.orderNumber));

    if (i === 0) {
      resolvedSec[0] = 0;
      resolvedSegIdx[0] = segCount > 0 ? 0 : undefined;
      isLocked[0] = true;
      continue;
    }

    if (matchedPlan) {
      resolvedSec[i] = Number(Math.max(0, Math.min(safeTotal - 0.5, matchedPlan.startSec)).toFixed(2));
      resolvedSegIdx[i] =
        segCount > 0 ? findNearestSegIdxBySec(orderedSegs, resolvedSec[i]) : undefined;
      isLocked[i] = true;
      continue;
    }

    if (segCount > 0) {
      let sIdx: number;
      if (ai && Number.isFinite(Number(ai.startSegIdx))) {
        sIdx = Math.max(0, Math.min(segCount - 1, Math.round(Number(ai.startSegIdx))));
      } else if (ai && Number.isFinite(Number(ai.startSec))) {
        sIdx = findNearestSegIdxBySec(orderedSegs, Number(ai.startSec));
      } else {
        sIdx = Math.min(segCount - 1, Math.round((i / n) * segCount));
      }
      resolvedSegIdx[i] = sIdx;
      resolvedSec[i] = orderedSegs[sIdx].startSec;
    } else {
      const raw = ai && Number.isFinite(Number(ai.startSec)) ? Number(ai.startSec) : (i / n) * safeTotal;
      resolvedSec[i] = Number(Math.max(0, Math.min(safeTotal - 0.5, raw)).toFixed(2));
    }
  }

  // Anti-bunching check (only when there are no timingPlan locks and transcript is substantial):
  // If Gemini bunched the final image before 25% of a >= 60s documentary with >= 6 images, spread proportionally
  if (
    planByOrder.size === 0 &&
    segCount >= n &&
    n >= 6 &&
    safeTotal >= 60 &&
    resolvedSec[n - 1] < safeTotal * 0.25
  ) {
    for (let i = 1; i < n; i++) {
      const targetSec = (i / n) * safeTotal;
      const sIdx = findNearestSegIdxBySec(orderedSegs, targetSec);
      resolvedSegIdx[i] = sIdx;
      resolvedSec[i] = orderedSegs[sIdx].startSec;
    }
  }

  // Enforce strictly increasing startSegIdx (when segCount >= n) and strictly increasing startSec in [0 .. safeTotal - minStep]
  for (let i = 1; i < n; i++) {
    if (segCount >= n && !isLocked[i]) {
      const prevIdx = resolvedSegIdx[i - 1] ?? 0;
      const minIdx = prevIdx + 1;
      const maxIdx = segCount - (n - i);
      const currIdx = resolvedSegIdx[i] ?? minIdx;
      const clampedIdx = Math.max(minIdx, Math.min(maxIdx, currIdx));
      resolvedSegIdx[i] = clampedIdx;
      resolvedSec[i] = orderedSegs[clampedIdx].startSec;
    }

    const minAllowedSec = Number((resolvedSec[i - 1] + minStep).toFixed(2));
    const maxAllowedSec = Number((safeTotal - (n - i) * minStep).toFixed(2));
    let clampedSec = resolvedSec[i];
    if (clampedSec < minAllowedSec) clampedSec = minAllowedSec;
    if (clampedSec > maxAllowedSec) clampedSec = maxAllowedSec;
    resolvedSec[i] = Number(clampedSec.toFixed(2));
    if (segCount > 0 && Math.abs(clampedSec - (orderedSegs[resolvedSegIdx[i] ?? 0]?.startSec ?? -1)) > 2.0) {
      resolvedSegIdx[i] = findNearestSegIdxBySec(orderedSegs, clampedSec);
    }
  }

  return images.map((img, i) => {
    const ai = aiByIdx.get(i);
    const matchedPlan = planByOrder.get(Number(img.orderNumber));
    const sIdx = resolvedSegIdx[i];
    const nextSIdx = i < n - 1 ? resolvedSegIdx[i + 1] : undefined;
    const eIdx =
      segCount > 0 && sIdx !== undefined
        ? i === n - 1
          ? segCount - 1
          : Math.max(sIdx, (nextSIdx ?? sIdx + 1) - 1)
        : undefined;
    const segText = sIdx !== undefined && orderedSegs[sIdx] ? orderedSegs[sIdx].text : '';
    const snippet = extractTranscriptSnippet(segText, 110);

    return {
      index: i,
      filename: img.filename,
      startSec: resolvedSec[i],
      ...(sIdx !== undefined ? { startSegIdx: sIdx } : {}),
      ...(eIdx !== undefined ? { endSegIdx: eIdx } : {}),
      matchedExcerpt:
        (typeof ai?.matchedExcerpt === 'string' && ai.matchedExcerpt.trim()) ||
        snippet ||
        matchedPlan?.title ||
        img.cleanTitle,
      ...(snippet ? { transcriptSnippet: snippet } : {}),
    };
  });
}

export type SceneMediaTypeServer =
  | 'motion_graphic'
  | 'ai_video'
  | 'stock_video'
  | 'ai_image'
  | 'stock_image';

export type CameraMotionServer =
  | 'zoom_in'
  | 'zoom_out'
  | 'pan_left'
  | 'pan_right'
  | 'tilt_up'
  | 'tilt_down'
  | 'pan_zoom_diag';

export type MotionTemplateServer =
  | 'highlighter_doc'
  | 'data_chart'
  | 'timeline_bar'
  | 'route_map'
  | 'cinematic_scene'
  | 'annotated_photo'
  | 'parallax_stage'
  | 'split_compare'
  | 'living_photo'
  | 'custom_html';

export type CinematicSceneThemeServer =
  | 'eden_paradise'
  | 'sacred_temple'
  | 'cosmos_stars'
  | 'ancient_desert'
  | 'evolution_tree';

export interface NormalizedMotionSpecServer {
  template: MotionTemplateServer;
  customHtmlPath?: string;
  inlineHtml?: string;
  renderedPath?: string;
  data: Record<string, unknown>;
}

export interface RebalanceableScene {
  orderNumber?: number;
  title: string;
  era?: string;
  startSegIdx?: number;
  endSegIdx?: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  transcriptSnippet?: string;
  imagePrompt: string;
  mediaType?: SceneMediaTypeServer;
  cameraMotion?: CameraMotionServer;
  stockQueries?: string[];
  motionSpec?: NormalizedMotionSpecServer;
}

export interface StudioFlowRebalanceConfig {
  sceneRatios?: Partial<Record<SceneMediaTypeServer, number>>;
  enforceHookDynamicWindow?: boolean;
  hookDynamicWindowSec?: number;
  maxStaticImageSec?: number;
  maxConsecutiveStatic?: number;
}

export interface RebalanceSceneMediaOptions<T extends RebalanceableScene = RebalanceableScene> {
  previousConsecutiveStaticCount?: number;
  getSceneTranscript?: (sc: T) => string;
  sanitizeStockQueries?: (rawQueries: unknown, title: string, era: string) => string[];
  sanitizeMotionSpec?: (
    rawSpec: { template?: string; data?: Record<string, unknown> } | undefined,
    title: string,
    transcript: string,
    era: string
  ) => NormalizedMotionSpecServer;
  sanitizeAiVideoPrompt?: (rawPrompt: string, title: string, transcript: string, era: string) => string;
  sanitizeDocumentaryPrompt?: (rawPrompt: string, title: string, transcript: string, era: string) => string;
  onAdjustment?: () => void;
}

const ALL_SCENE_MEDIA_TYPES_SERVER: readonly SceneMediaTypeServer[] = [
  'motion_graphic',
  'ai_video',
  'stock_video',
  'ai_image',
  'stock_image',
] as const;

const DYNAMIC_SCENE_MEDIA_TYPES_SERVER: readonly SceneMediaTypeServer[] = [
  'stock_video',
  'ai_video',
  'motion_graphic',
] as const;

const STATIC_SCENE_MEDIA_TYPES_SERVER: readonly SceneMediaTypeServer[] = [
  'ai_image',
  'stock_image',
] as const;

const VALID_CAMERA_MOTIONS_SERVER: readonly CameraMotionServer[] = [
  'zoom_in',
  'zoom_out',
  'pan_left',
  'pan_right',
  'tilt_up',
  'tilt_down',
  'pan_zoom_diag',
] as const;

function isStaticMediaTypeServer(mt?: string): boolean {
  return mt === 'ai_image' || mt === 'stock_image';
}

function defaultFallbackStockQueries(rawQueries: unknown, sceneTitle: string, sceneEra: string): string[] {
  const existing = Array.isArray(rawQueries)
    ? rawQueries
        .map((q) => String(q || '').replace(/\s+/g, ' ').trim())
        .filter((q) => q.length >= 3)
        .slice(0, 3)
    : [];
  if (existing.length >= 2) return existing;
  const asciiTitle = sanitizeProjectSlug(sceneTitle).replace(/_/g, ' ').trim();
  const asciiEra = sanitizeProjectSlug(sceneEra).replace(/_/g, ' ').trim();
  const candidates = [
    existing[0],
    asciiTitle && asciiTitle.length >= 4 ? `historical ${asciiTitle}` : 'ancient stone ruins aerial',
    asciiEra && asciiEra.length >= 3
      ? `ancient historical ${asciiEra}`
      : 'ancient manuscript parchment candlelight',
  ].filter((q): q is string => Boolean(q && q.trim().length >= 3));
  return Array.from(new Set(candidates)).slice(0, 3);
}

const VALID_CINEMATIC_THEMES_SERVER = new Set<CinematicSceneThemeServer>([
  'eden_paradise',
  'sacred_temple',
  'cosmos_stars',
  'ancient_desert',
  'evolution_tree',
]);

const PLACEHOLDER_MAP_STOP_RE =
  /^(?:ba[sş]lang[ıi][cç]|biti[sş]|merkez|hedef|durak(?:\s*\d+)?|nokta(?:\s*\d+)?|var[ıi][sş]|start|end|origin|destination|center|stop(?:\s*\d+)?)$/i;

const SENTENCE_ABBREV_RE =
  /(?:\bM\.\s*[ÖO]\.|\bM\.\s*S\.|\byy\.|\b[öo]rn\.|\bvb\.|\bvs\.|\bdk\.|\bsn\.|\bDr\.|\bProf\.|\bHz\.|\bSt\.|\b\d+\.)$/i;

/**
 * Truncates text cleanly without EVER cutting in the middle of a word.
 * Priority:
 *   1) Full text if <= maxChars.
 *   2) Last clean sentence ending (`.`, `!`, `?`) inside the budget (>= 42% of maxChars),
 *      ignoring abbreviations like `M.Ö.`, `M.S.`, `Dr.`, `vb.` and decimals.
 *   3) Last complete word boundary <= maxChars, stripping trailing dangling punctuation.
 */
export function truncateAtCleanBoundary(text: string, maxChars: number): string {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  const limit = Math.max(8, Math.floor(Number(maxChars) || 120));
  if (!clean || clean.length <= limit) return clean;

  const windowSlice = clean.slice(0, limit);
  const minSentencePos = Math.max(16, Math.floor(limit * 0.42));

  // 1. Scan backward for a true sentence ending (. ! ?) inside windowSlice
  for (let i = windowSlice.length - 1; i >= minSentencePos; i--) {
    const ch = windowSlice[i];
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;
    // Period followed immediately by a non-space/non-quote char in original string (e.g. "M.Ö.", "3.5") is not a sentence end
    const nextOrig = clean[i + 1];
    if (nextOrig && !/[\s"”'’)\]]/.test(nextOrig)) continue;

    const candidate = windowSlice.slice(0, i + 1).trim();
    if (ch === '.' && SENTENCE_ABBREV_RE.test(candidate)) continue;
    // Also include immediate closing quote if it fits
    const withQuote =
      nextOrig && /["”'’]/.test(nextOrig) && i + 2 <= limit
        ? clean.slice(0, i + 2).trim()
        : candidate;
    if (withQuote.length >= minSentencePos) {
      return withQuote;
    }
  }

  // 2. If the very next char after `limit` is whitespace or sentence/clause boundary, windowSlice already ends on a complete word
  const charAtLimit = clean[limit];
  let cut: string;
  if (!charAtLimit || /[\s.,!?;:)\]"”'’]/.test(charAtLimit)) {
    cut = windowSlice.trim();
  } else {
    const lastSpace = windowSlice.lastIndexOf(' ');
    if (lastSpace > 0) {
      cut = windowSlice.slice(0, lastSpace).trim();
    } else {
      // Single unbroken token longer than limit: keep the whole word rather than mangling it mid-word
      const nextSpace = clean.indexOf(' ', limit);
      cut = (nextSpace > 0 ? clean.slice(0, nextSpace) : clean).trim();
    }
  }

  // Remove trailing dangling connectors/punctuation (comma, colon, semicolon, dash, open paren)
  cut = cut.replace(/[,;:\-–—(\[\s]+$/g, '').trim();
  return cut || clean.split(/\s+/)[0] || '';
}

function detectCinematicThemeServer(text: string): CinematicSceneThemeServer {
  const lower = String(text || '').toLocaleLowerCase('tr-TR');
  if (
    /(?:aden|cennet|bah[cç]e|f[ıi]rat|dicle|bereket|hayat a[gğ]ac|[ıi]rmak|[sş]afak|vaha|paradise|eden|garden)/i.test(
      lower
    )
  ) {
    return 'eden_paradise';
  }
  if (
    /(?:y[ıi]ld[ıi]z|kozmos|g[öo]ky[üu]z|galaksi|evren|tak[ıi]my[ıi]ld[ıi]z|astronomi|g[öo]k|gece|ay\s+ve|g[üu]ne[sş]|cosmos|star|universe)/i.test(
      lower
    )
  ) {
    return 'cosmos_stars';
  }
  if (
    /(?:[cç][öo]l|bozk[ıi]r|kum|kurak|step|plato|ova|kervan|[sş]anl[ıi]urfa|urfa|harran|mezopotamya|desert|steppe)/i.test(
      lower
    )
  ) {
    return 'ancient_desert';
  }
  if (
    /(?:evrim|uygarl[ıi]k|medeniyet|tar[ıi]m|k[öo]k|nesil|dna|miras|bilin[cç]|toplum|devrim|d[öo]n[üu][sş][üu]m|insanl[ıi]k|a[gğ]a[cç]|evolution|civilization)/i.test(
      lower
    )
  ) {
    return 'evolution_tree';
  }
  return 'sacred_temple';
}

function isAbstractOrAtmosphericSceneServer(text: string): boolean {
  const lower = String(text || '').toLocaleLowerCase('tr-TR');
  return /(?:aden|cennet|kozmos|evren|y[ıi]ld[ıi]z|g[öo]ky[üu]z|bilin[cç]|ruh|kutsal|inanc|inan[cç]|din(?:ler|in)?|dna|mit|efsane|do[gğ]u[sş]|uyan[ıi][sş]|uygarl[ıi]k|medeniyet|insanl[ıi]k|sonsuz|e[sş]ik|r[üu]ya|kader|yarat[ıi]l[ıi][sş]|tap[ıi]nak|ibadet|[sş][öo]len|rit[üu]el|bozk[ıi]r|[cç][öo]l|f[ıi]rat|dicle|bah[cç]e)/i.test(
    lower
  );
}

function extractCleanKeywordsServer(
  title: string,
  transcript: string,
  era: string
): string[] {
  const stopWords = new Set([
    've', 'ile', 'bir', 'bu', 'şu', 'da', 'de', 'ki', 'mi', 'mı', 'mu', 'mü',
    'için', 'gibi', 'daha', 'çok', 'en', 'ama', 'fakat', 'ancak', 'olan', 'olarak',
    'ise', 'ya', 'veya', 'hem', 'ne', 'kadar', 'sonra', 'önce', 'artık', 'bile',
    'her', 'hiç', 'tüm', 'bütün', 'sadece', 'yalnızca', 'kendi', 'burada', 'orada',
    'nasıl', 'neden', 'böyle', 'şöyle', 'göre', 'karşı', 'üzere', 'arasında',
  ]);
  const results: string[] = [];
  const seen = new Set<string>();
  const addKw = (raw: string) => {
    const cleaned = truncateAtCleanBoundary(raw, 28)
      .replace(/^["“'‘(\[]+|["”'’)\],.;:!?]+$/g, '')
      .trim();
    const key = cleaned.toLocaleLowerCase('tr-TR');
    if (cleaned.length >= 3 && !stopWords.has(key) && !seen.has(key)) {
      seen.add(key);
      results.push(cleaned);
    }
  };

  if (era && era.trim().length >= 3) {
    addKw(era.split(/[,·/]/)[0] || era);
  }
  const combined = `${title} ${transcript}`;
  const tokens = combined
    .replace(/[.,!?;:"“”()\[\]—–-]+/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^['’]+|['’]+$/g, ''))
    .filter((w) => w.length >= 5);
  for (const tok of tokens) {
    if (results.length >= 4) break;
    addKw(tok);
  }
  return results.slice(0, 4);
}

function isValidRealGeoStopsServer(
  stops: Array<{ name: string; year?: string; x: number; y: number }>,
  sceneTitle: string
): boolean {
  if (stops.length < 2) return false;
  const titleNorm = sceneTitle.toLocaleLowerCase('tr-TR').trim();
  const realNames = new Set<string>();
  for (const st of stops) {
    const n = String(st.name || '').trim();
    if (n.length < 2) continue;
    if (PLACEHOLDER_MAP_STOP_RE.test(n)) continue;
    const lower = n.toLocaleLowerCase('tr-TR');
    // Reject stops that are just a chopped prefix of a long descriptive scene title
    if (titleNorm.length > 26 && titleNorm.startsWith(lower) && lower.length >= 16 && lower !== titleNorm) {
      continue;
    }
    realNames.add(lower);
  }
  return realNames.size >= 2;
}

export {
  isWeakFillerHighlight,
  pickBestSemanticHighlight,
  sanitizeHighlighterHighlights,
  sanitizeHighlighterPhrase,
};

function extractCleanHighlightsForExcerpt(
  excerpt: string,
  rawHighlights: string[],
  sceneTitle: string
): string[] {
  const sanitized = sanitizeHighlighterHighlights(excerpt, rawHighlights);
  if (sanitized.length > 0) return sanitized;

  const lowerExcerpt = excerpt.toLocaleLowerCase('tr-TR');
  const cleanTitle = truncateAtCleanBoundary(sceneTitle, 48);
  if (
    cleanTitle.length >= 3 &&
    lowerExcerpt.includes(cleanTitle.toLocaleLowerCase('tr-TR')) &&
    !isWeakFillerHighlight(cleanTitle, excerpt)
  ) {
    return [cleanTitle];
  }
  return [];
}

function buildSmartFallbackMotionSpec(
  sceneTitle: string,
  sceneTranscript: string,
  sceneEra: string
): NormalizedMotionSpecServer {
  const cleanTitle = sanitizeMotionTitle(sceneTitle, 50);
  const cleanEra = sanitizeMotionTitle(sceneEra, 48);
  const combined = `${cleanTitle} ${cleanEra} ${sceneTranscript}`;

  // Visual-first fallback policy: default to photo-backed living_photo / parallax_stage
  // instead of boring text-heavy PowerPoint slides (cinematic_scene / highlighter_doc).
  if (isAbstractOrAtmosphericSceneServer(combined)) {
    return {
      template: 'parallax_stage',
      data: {
        atmosphere: /ate[sş]|me[sş]ale|k[öo]z|volkan/i.test(combined)
          ? 'embers'
          : /gece|y[ıi]ld[ıi]z|kozmos|g[öo]ky[üu]z/i.test(combined)
            ? 'stars'
            : /sis|bulut|vadi|nehir|deniz/i.test(combined)
              ? 'mist'
              : 'dust_rays',
        era: cleanEra,
        title: cleanTitle,
        subtitle: '',
        layout: 'bottom',
        needsAiBackdrop: true,
      },
    };
  }

  return {
    template: 'living_photo',
    data: {
      era: cleanEra,
      title: cleanTitle,
      subtitle: '',
      badgePosition: cleanTitle ? 'top_left' : 'hidden',
      lightingTone: /gece|y[ıi]ld[ıi]z|buz|k[ıi][sş]/i.test(combined) ? 'cool' : 'golden',
      actors: [],
      needsAiBackdrop: true,
    },
  };
}

/**
 * Strips English document / archival-record / plaque / infographic text-trigger phrases from
 * AI image & video prompts so image generators produce 100% text-free full-frame scenes.
 */
export function stripAiImageTextTriggers(rawPrompt: string): string {
  let p = String(rawPrompt || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!p) return '';

  // Remove explicit document/text-artifact phrases that cause Nano Banana / Gemini to bake English text into images
  const bannedPhrases: RegExp[] = [
    /\b(?:archival\s+record|archival\s+card|archival\s+document(?:\s+with\s+text)?|archival\s+page)\b(?:\s*[:\-–—]\s*[^,.;]{1,64})?/gi,
    /\b(?:museum\s+plaque|museum\s+label|exhibit\s+(?:plaque|sign|label|card|placard)|information\s+plaque|wall\s+plaque)\b/gi,
    /\b(?:labeled\s+diagram|annotated\s+diagram|annotated\s+chart|diagram\s+with\s+labels?|infographic(?:\s+text|\s+chart|\s+poster)?)\b/gi,
    /\b(?:document\s+page|book\s+page\s+with\s+text|printed\s+page|manuscript\s+page\s+with\s+(?:english\s+)?text|newspaper(?:\s+headline|\s+page|\s+text|\s+article|\s+clipping)?)\b/gi,
    /\b(?:vintage\s+poster|propaganda\s+poster|movie\s+poster|editorial\s+poster|poster\s+design|poster)\b/gi,
    /\b(?:bold\s+text\s+animation|title\s+reveal|title\s+card|text\s+overlay|on[\s-]*screen\s+text|words\s+appearing\s+on\s+screen|kinetic\s+typography|typography\s+overlay|typographic\s+design|caption(?:ed|s)?\s+(?:box|text|overlay|bar)?|subtitle\s+text|headline\s+text|banner\s+text|signage\s+with\s+text|inscribed\s+title|with\s+(?:english\s+)?(?:caption|title|label|text|heading|banner)s?)\b/gi,
  ];

  for (const re of bannedPhrases) {
    p = p.replace(re, '');
  }

  return p
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/,\s*,+/g, ',')
    .replace(/\.\s*,/g, ',')
    .replace(/,\s*\./g, '.')
    .replace(/^[,.;:\s\-–—]+/, '')
    .replace(/[,.;:\s\-–—]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface MotionQuotaSceneLike {
  title: string;
  era?: string;
  durationSec?: number;
  transcriptSnippet?: string;
  imagePrompt?: string;
  mediaType?: SceneMediaTypeServer;
  motionSpec?: NormalizedMotionSpecServer;
}

const QUOTE_OR_DOCUMENT_CUE_RE =
  /(?:alıntı|yazıt|kitabe|tablet|belge|rapor|sözü|demiştir|yazmıştır|kaynak|kayıt|kronik|manifesto|yasa|kanun|bildiri|makale|mektup|günlük|destan|ilahi|tez|iddia|sözleri|felsefe)/i;

const CLOSING_OR_FAREWELL_SCENE_RE =
  /(?:kapan[ıi][sş]|veda|izledi[gğ]iniz\s+i[cç]in\s+te[sş]ekk[üu]r|abone\s+ol|son\s+s[öo]z|ho[sş][cç]a\s+kal|b[öo]l[üu]m[üu]n\s+sonu|kanala\s+abone|be[gğ]enmeyi\s+unutma)/i;

export const MAX_CINEMATIC_SCENE_DURATION_SEC = 11;

/**
 * Enforces documentary-grade motion_graphic template diversity quotas:
 *  - `cinematic_scene`: hard-capped to <= 3 scenes across the entire documentary AND ONLY allowed on
 *    short transition scenes (`durationSec <= 11s`). Any `cinematic_scene` > 11s is automatically
 *    converted to a visual template (`living_photo` / `annotated_photo` / `parallax_stage`).
 *  - Closing / farewell scenes ("kapanış, veda, izlediğiniz için teşekkürler, abone ol" or the final scene)
 *    are NEVER allowed to be blank `cinematic_scene` title cards — they become visual `living_photo` scenes.
 *  - `highlighter_doc`: ONLY allowed on genuine quote/quotation/document scenes, hard-capped to <= 3 across
 *    the entire documentary AND NEVER 2 `highlighter_doc` scenes back-to-back.
 */
export function enforceMotionTemplateQuotas<T extends MotionQuotaSceneLike>(
  scenes: T[],
  options?: {
    totalDocumentaryScenes?: number;
    maxCinematicRatio?: number;
    maxCinematicAbsolute?: number;
    maxCinematicDurationSec?: number;
    maxHighlighterAbsolute?: number;
  }
): {
  scenes: T[];
  downgradedCinematicCount: number;
  downgradedHighlighterCount: number;
} {
  if (!Array.isArray(scenes) || scenes.length === 0) {
    return { scenes, downgradedCinematicCount: 0, downgradedHighlighterCount: 0 };
  }

  const totalCount = Math.max(scenes.length, Number(options?.totalDocumentaryScenes) || scenes.length);
  const maxCinematicRatio =
    typeof options?.maxCinematicRatio === 'number' ? options.maxCinematicRatio : 0.08;
  const maxCinematicAbs =
    typeof options?.maxCinematicAbsolute === 'number' ? options.maxCinematicAbsolute : 3;
  const maxCinematicDurationSec =
    typeof options?.maxCinematicDurationSec === 'number'
      ? options.maxCinematicDurationSec
      : MAX_CINEMATIC_SCENE_DURATION_SEC;
  const maxHighlighterAbs =
    typeof options?.maxHighlighterAbsolute === 'number' ? options.maxHighlighterAbsolute : 3;

  // Hard cap: max 3 across full documentary (<= 8% ratio; max 1 on small <= 18 scene batches)
  const cinematicCap = Math.min(
    maxCinematicAbs,
    Math.max(1, Math.floor(totalCount * maxCinematicRatio))
  );
  // Hard cap: max 2-3 total across the documentary (at most 3)
  const highlighterCap = Math.min(
    maxHighlighterAbs,
    Math.max(1, Math.floor(totalCount * 0.06))
  );

  const visualRotation: Array<'living_photo' | 'annotated_photo' | 'parallax_stage'> = [
    'living_photo',
    'annotated_photo',
    'parallax_stage',
  ];
  let rotCursor = 0;

  const upgradeToVisualTemplate = (
    sc: T,
    forcedPick?: 'living_photo' | 'annotated_photo' | 'parallax_stage'
  ): NormalizedMotionSpecServer => {
    const cleanTitle = sanitizeMotionTitle(sc.title, 50);
    const cleanEra = sanitizeMotionTitle(sc.era || '', 48);
    const prevData = (sc.motionSpec?.data || {}) as Record<string, unknown>;
    const visualPrompt =
      (typeof prevData.visualPrompt === 'string' && prevData.visualPrompt.trim()) ||
      (typeof sc.imagePrompt === 'string' && sc.imagePrompt.trim()) ||
      '';
    const sharedImg: Record<string, unknown> = {
      ...(typeof prevData.imagePath === 'string' && prevData.imagePath ? { imagePath: prevData.imagePath } : {}),
      ...(typeof prevData.backgroundImage === 'string' && prevData.backgroundImage
        ? { backgroundImage: prevData.backgroundImage }
        : {}),
      ...(visualPrompt ? { visualPrompt } : {}),
      needsAiBackdrop: true,
    };

    const pick = forcedPick || visualRotation[rotCursor % visualRotation.length];
    if (!forcedPick) rotCursor += 1;

    if (pick === 'annotated_photo') {
      const callouts: Array<{ x: number; y: number; label: string; detail?: string }> = [];
      if (cleanTitle) {
        callouts.push({ x: 34, y: 44, label: cleanTitle });
      }
      if (cleanEra && cleanEra !== cleanTitle) {
        callouts.push({ x: 66, y: 38, label: cleanEra });
      }
      return {
        template: 'annotated_photo',
        data: {
          ...sharedImg,
          badge: cleanEra,
          title: cleanTitle,
          callouts,
        },
      };
    }

    const cleanEraBadge = sanitizeCleanEraBadge(cleanEra, 48);
    if (pick === 'parallax_stage') {
      return {
        template: 'parallax_stage',
        data: {
          ...sharedImg,
          atmosphere: 'dust_rays',
          era: cleanEraBadge,
          title: '',
          subtitle: '',
          showTitleCard: false,
          badgePosition: cleanEraBadge ? 'top_right' : 'hidden',
          layout: 'bottom',
        },
      };
    }

    return {
      template: 'living_photo',
      data: {
        ...sharedImg,
        era: cleanEraBadge,
        title: '',
        subtitle: '',
        showTitleCard: false,
        badgePosition: cleanEraBadge ? 'top_right' : 'hidden',
        lightingTone: 'golden',
        actors: [],
      },
    };
  };

  // Pre-score highlighter_doc candidates so ONLY genuine quote/quotation/document moments are eligible
  const highlighterIndices: Array<{ idx: number; score: number }> = [];
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    if (sc.mediaType === 'motion_graphic' && sc.motionSpec?.template === 'highlighter_doc') {
      const text = `${sc.title || ''} ${sc.transcriptSnippet || ''} ${String(sc.motionSpec.data?.excerpt || '')}`;
      const hasCue = QUOTE_OR_DOCUMENT_CUE_RE.test(text);
      const hasQuoteMarks = /[“”"«»]/.test(text);
      const score = (hasCue ? 2 : 0) + (hasQuoteMarks ? 1 : 0);
      if (score > 0) {
        highlighterIndices.push({ idx: i, score });
      }
    }
  }

  // Pick up to `highlighterCap` non-consecutive highlighter_doc indices (both globally & among motion_graphics)
  const keptHighlighters = new Set<number>();
  const motionIndexBySceneIdx = new Map<number, number>();
  let mOrd = 0;
  for (let i = 0; i < scenes.length; i++) {
    if (scenes[i].mediaType === 'motion_graphic') {
      motionIndexBySceneIdx.set(i, mOrd);
      mOrd += 1;
    }
  }
  const sortedHighlighters = [...highlighterIndices].sort((a, b) => b.score - a.score || a.idx - b.idx);
  const keptHighlighterMotionOrds = new Set<number>();
  for (const cand of sortedHighlighters) {
    if (keptHighlighters.size >= highlighterCap) break;
    const myMOrd = motionIndexBySceneIdx.get(cand.idx) ?? -99;
    const adjSceneConflict = keptHighlighters.has(cand.idx - 1) || keptHighlighters.has(cand.idx + 1);
    const adjMotionConflict =
      keptHighlighterMotionOrds.has(myMOrd - 1) || keptHighlighterMotionOrds.has(myMOrd + 1);
    if (adjSceneConflict || adjMotionConflict) continue;
    keptHighlighters.add(cand.idx);
    keptHighlighterMotionOrds.add(myMOrd);
  }

  let keptCinematic = 0;
  let downgradedCinematicCount = 0;
  let downgradedHighlighterCount = 0;

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    if (sc.mediaType !== 'motion_graphic' || !sc.motionSpec) continue;

    if (sc.motionSpec.template === 'cinematic_scene') {
      const dur = Number(sc.durationSec);
      const exceedsDurationLimit = Number.isFinite(dur) && dur > maxCinematicDurationSec + 1e-6;
      const closingContext = `${sc.title || ''} ${String(sc.motionSpec.data?.headline || '')} ${sc.transcriptSnippet || ''}`;
      const isClosingOrFarewell =
        CLOSING_OR_FAREWELL_SCENE_RE.test(closingContext) ||
        (scenes.length >= 2 && i === scenes.length - 1);

      if (isClosingOrFarewell) {
        // Closing / farewell scenes must NEVER be blank title cards (brand Outro follows right after!)
        sc.motionSpec = upgradeToVisualTemplate(sc, 'living_photo');
        downgradedCinematicCount += 1;
      } else if (exceedsDurationLimit || keptCinematic >= cinematicCap) {
        sc.motionSpec = upgradeToVisualTemplate(sc);
        downgradedCinematicCount += 1;
      } else {
        keptCinematic += 1;
        // Strip subtext & random keyword chips even on retained cinematic_scene items
        sc.motionSpec = {
          template: 'cinematic_scene',
          data: {
            ...sc.motionSpec.data,
            subtext: '',
            subtitle: '',
            keywords: [],
          },
        };
      }
      continue;
    }

    if (sc.motionSpec.template === 'highlighter_doc') {
      if (!keptHighlighters.has(i)) {
        sc.motionSpec = upgradeToVisualTemplate(sc);
        downgradedHighlighterCount += 1;
      }
    }
  }

  return {
    scenes,
    downgradedCinematicCount,
    downgradedHighlighterCount,
  };
}

function defaultFallbackMotionSpec(
  rawSpec: { template?: string; data?: Record<string, unknown> } | undefined,
  sceneTitle: string,
  sceneTranscript: string,
  sceneEra: string
): NormalizedMotionSpecServer {
  const validTemplates = new Set<MotionTemplateServer>([
    'highlighter_doc',
    'data_chart',
    'timeline_bar',
    'route_map',
    'cinematic_scene',
    'annotated_photo',
    'parallax_stage',
    'split_compare',
    'living_photo',
    'custom_html',
  ]);
  const rawTemplate = String(rawSpec?.template || '').trim() as MotionTemplateServer;
  if (validTemplates.has(rawTemplate) && rawSpec?.data && typeof rawSpec.data === 'object') {
    return {
      template: rawTemplate,
      data: rawSpec.data,
    };
  }
  return buildSmartFallbackMotionSpec(sceneTitle, sceneTranscript, sceneEra);
}

function defaultFallbackAiVideoPrompt(rawPrompt: string, sceneTitle: string): string {
  const p = String(rawPrompt || '').replace(/\s+/g, ' ').trim();
  if (!p) {
    return `Slow cinematic dolly shot of ${sceneTitle || 'authentic historical documentary environment'} with natural lighting`;
  }
  if (/\b(?:dolly|tracking|pan(?:ning)?|tilt(?:ing)?|aerial|gliding|crane|push-in|pull-back|slow\s+motion|camera\s+moves?)\b/i.test(p)) {
    return p;
  }
  return `Slow cinematic dolly shot of ${p.charAt(0).toLowerCase()}${p.slice(1)}`;
}

function defaultFallbackDocPrompt(rawPrompt: string, sceneTitle: string): string {
  const p = String(rawPrompt || '').replace(/\s+/g, ' ').trim();
  if (!p) {
    return `Authentic historical documentary photograph of ${sceneTitle || 'historical scene'}, natural lighting, full-frame edge-to-edge photograph`;
  }
  if (/full[\s-]*frame\s+edge[\s-]*to[\s-]*edge\s+photograph\.?$/i.test(p)) {
    return p;
  }
  return `${p.replace(/[.,;\s]+$/, '')}, full-frame edge-to-edge photograph`;
}

/**
 * Computes exact integer target counts summing to `totalScenes` using Largest Remainder Method.
 */
export function computeTargetMediaCounts(
  totalScenes: number,
  rawRatios?: Partial<Record<SceneMediaTypeServer, number>>,
  allowStatic = true
): Record<SceneMediaTypeServer, number> {
  const result: Record<SceneMediaTypeServer, number> = {
    motion_graphic: 0,
    ai_video: 0,
    stock_video: 0,
    ai_image: 0,
    stock_image: 0,
  };
  if (totalScenes <= 0) return result;

  const weights: Record<SceneMediaTypeServer, number> = {
    motion_graphic: Math.max(0, Number(rawRatios?.motion_graphic ?? 25)),
    ai_video: Math.max(0, Number(rawRatios?.ai_video ?? 20)),
    stock_video: Math.max(0, Number(rawRatios?.stock_video ?? 25)),
    ai_image: allowStatic ? Math.max(0, Number(rawRatios?.ai_image ?? 15)) : 0,
    stock_image: allowStatic ? Math.max(0, Number(rawRatios?.stock_image ?? 15)) : 0,
  };

  let sum = ALL_SCENE_MEDIA_TYPES_SERVER.reduce((acc, t) => acc + weights[t], 0);
  if (sum <= 0) {
    weights.motion_graphic = 25;
    weights.ai_video = 20;
    weights.stock_video = 25;
    weights.ai_image = allowStatic ? 15 : 0;
    weights.stock_image = allowStatic ? 15 : 0;
    sum = ALL_SCENE_MEDIA_TYPES_SERVER.reduce((acc, t) => acc + weights[t], 0);
  }

  const remainders: Array<{ type: SceneMediaTypeServer; rem: number; weight: number }> = [];
  let assigned = 0;
  for (const t of ALL_SCENE_MEDIA_TYPES_SERVER) {
    const exact = (weights[t] / sum) * totalScenes;
    const base = Math.floor(exact);
    result[t] = base;
    assigned += base;
    remainders.push({ type: t, rem: exact - base, weight: weights[t] });
  }

  remainders.sort((a, b) => {
    if (Math.abs(b.rem - a.rem) > 1e-9) return b.rem - a.rem;
    return b.weight - a.weight;
  });

  let leftover = totalScenes - assigned;
  let rIdx = 0;
  while (leftover > 0 && remainders.length > 0) {
    const pick = remainders[rIdx % remainders.length];
    if (pick.weight > 0) {
      result[pick.type] += 1;
      leftover -= 1;
    }
    rIdx += 1;
    if (rIdx > remainders.length * 3) break;
  }

  return result;
}

/**
 * Picks the dynamic media type (`stock_video`, `ai_video`, `motion_graphic`) with the largest
 * deficit relative to `targetCounts`, breaking ties in round-robin rotation so scenes never
 * pile up on `motion_graphic`.
 */
export function pickBestDynamicTypeByDeficit(
  countsByType: Record<SceneMediaTypeServer, number>,
  targetCounts: Record<SceneMediaTypeServer, number>,
  ratios: Record<SceneMediaTypeServer, number>,
  rotationCounter: { value: number }
): SceneMediaTypeServer {
  const weighted = DYNAMIC_SCENE_MEDIA_TYPES_SERVER.filter((dt) => (ratios[dt] ?? 0) > 0);
  const eligible = weighted.length > 0 ? weighted : [...DYNAMIC_SCENE_MEDIA_TYPES_SERVER];

  let bestType: SceneMediaTypeServer = eligible[rotationCounter.value % eligible.length];
  let bestScore = -Infinity;

  for (let offset = 0; offset < eligible.length; offset++) {
    const idx = (rotationCounter.value + offset) % eligible.length;
    const dt = eligible[idx];
    const deficit = (targetCounts[dt] ?? 0) - (countsByType[dt] ?? 0);
    // Tiny deterministic rotation tie-breaker so equal deficits alternate across all dynamic types
    const score = deficit - offset * 0.0001;
    if (score > bestScore) {
      bestScore = score;
      bestType = dt;
    }
  }

  rotationCounter.value += 1;
  return bestType;
}

export const AI_VIDEO_DURATION_COMPAT_MAX_SEC = 11.5;
export const SHORT_SCENE_DURATION_MAX_SEC = 11.5;
export const MEDIUM_SCENE_DURATION_MAX_SEC = 16.5;
export const FLEX_MEDIA_RATIO_MARGIN_PCT = 8;

export type SceneDurationBucket = 'short' | 'medium' | 'long';

export function getSceneDurationBucket(durationSec: number): SceneDurationBucket {
  if (durationSec <= SHORT_SCENE_DURATION_MAX_SEC + 1e-6) return 'short';
  if (durationSec <= MEDIUM_SCENE_DURATION_MAX_SEC + 1e-6) return 'medium';
  return 'long';
}

/**
 * Duration-to-mediaType suitability score used across duration-aware assignment & swaps:
 * - Short (<= 11.5s): highest priority `stock_video` (and `ai_video` if enabled), then static; penalize `motion_graphic`.
 * - Medium (11.5s – 16.5s): `ai_image`, `stock_image`, `motion_graphic`, or `stock_video`.
 * - Long (> 16.5s): highest priority `motion_graphic`; `stock_video` only if short/medium cannot fill quota;
 *   NEVER static > 18.5s.
 */
export function getDurationMediaFitScore(
  mediaType: SceneMediaTypeServer,
  durationSec: number,
  options?: { allowAiVideo?: boolean; staticCompatMaxSec?: number }
): number {
  const allowAiVideo = options?.allowAiVideo ?? true;
  const staticCompatMaxSec = options?.staticCompatMaxSec ?? 18.5;
  const bucket = getSceneDurationBucket(durationSec);

  if (mediaType === 'ai_video') {
    if (!allowAiVideo || durationSec > AI_VIDEO_DURATION_COMPAT_MAX_SEC + 1e-6) return -1000;
    return 14;
  }

  if (bucket === 'short') {
    if (mediaType === 'stock_video') return 18;
    if (mediaType === 'ai_image' || mediaType === 'stock_image') return 8;
    // motion_graphic on short <= 11.5s scenes is deprioritized
    return -12;
  }

  if (bucket === 'medium') {
    if (mediaType === 'ai_image' || mediaType === 'stock_image') return 10;
    if (mediaType === 'motion_graphic') return 8;
    if (mediaType === 'stock_video') return 6;
    return -1000;
  }

  // Long (> 16.5s)
  if (mediaType === 'motion_graphic') return 26;
  if (mediaType === 'stock_video') return -18;
  // Static images: strictly forbidden > staticCompatMaxSec (18.5s), discouraged in 16.5–18.5s
  if (durationSec > staticCompatMaxSec + 1e-6) return -1000;
  return -10;
}

/**
 * Computes exact Largest-Remainder target counts AND flexible ±marginPct (default ±8%) min/max count bounds.
 * Types with ratio === 0 are strictly locked to [0, 0] (100% zero-leak guarantee).
 */
export function computeFlexibleMediaCountBounds(
  totalScenes: number,
  rawRatios?: Partial<Record<SceneMediaTypeServer, number>>,
  allowStatic = true,
  marginPct = FLEX_MEDIA_RATIO_MARGIN_PCT
): {
  targetCounts: Record<SceneMediaTypeServer, number>;
  minCounts: Record<SceneMediaTypeServer, number>;
  maxCounts: Record<SceneMediaTypeServer, number>;
  targetPcts: Record<SceneMediaTypeServer, number>;
} {
  const targetCounts = computeTargetMediaCounts(totalScenes, rawRatios, allowStatic);
  const minCounts: Record<SceneMediaTypeServer, number> = {
    motion_graphic: 0,
    ai_video: 0,
    stock_video: 0,
    ai_image: 0,
    stock_image: 0,
  };
  const maxCounts: Record<SceneMediaTypeServer, number> = {
    motion_graphic: 0,
    ai_video: 0,
    stock_video: 0,
    ai_image: 0,
    stock_image: 0,
  };
  const targetPcts: Record<SceneMediaTypeServer, number> = {
    motion_graphic: 0,
    ai_video: 0,
    stock_video: 0,
    ai_image: 0,
    stock_image: 0,
  };

  if (totalScenes <= 0) {
    return { targetCounts, minCounts, maxCounts, targetPcts };
  }

  const weights: Record<SceneMediaTypeServer, number> = {
    motion_graphic: Math.max(0, Number(rawRatios?.motion_graphic ?? 25)),
    ai_video: Math.max(0, Number(rawRatios?.ai_video ?? 20)),
    stock_video: Math.max(0, Number(rawRatios?.stock_video ?? 25)),
    ai_image: allowStatic ? Math.max(0, Number(rawRatios?.ai_image ?? 15)) : 0,
    stock_image: allowStatic ? Math.max(0, Number(rawRatios?.stock_image ?? 15)) : 0,
  };
  let sum = ALL_SCENE_MEDIA_TYPES_SERVER.reduce((acc, t) => acc + weights[t], 0);
  if (sum <= 0) {
    weights.motion_graphic = 25;
    weights.ai_video = 20;
    weights.stock_video = 25;
    weights.ai_image = allowStatic ? 15 : 0;
    weights.stock_image = allowStatic ? 15 : 0;
    sum = ALL_SCENE_MEDIA_TYPES_SERVER.reduce((acc, t) => acc + weights[t], 0);
  }

  const safeMargin = Math.max(0, Math.min(25, Number(marginPct) || FLEX_MEDIA_RATIO_MARGIN_PCT));
  for (const t of ALL_SCENE_MEDIA_TYPES_SERVER) {
    if (weights[t] <= 0) {
      targetPcts[t] = 0;
      minCounts[t] = 0;
      maxCounts[t] = 0;
      continue;
    }
    const pct = (weights[t] / sum) * 100;
    targetPcts[t] = Number(pct.toFixed(2));
    const minPct = Math.max(0, pct - safeMargin);
    const maxPct = Math.min(100, pct + safeMargin);
    const rawMin = Math.max(0, Math.ceil((minPct / 100) * totalScenes - 1e-9));
    const rawMax = Math.min(totalScenes, Math.floor((maxPct / 100) * totalScenes + 1e-9));
    minCounts[t] = Math.min(targetCounts[t], rawMin);
    maxCounts[t] = Math.max(targetCounts[t], rawMax);
  }

  return { targetCounts, minCounts, maxCounts, targetPcts };
}

function pickBestDynamicTypeByDeficitForDuration(
  countsByType: Record<SceneMediaTypeServer, number>,
  targetCounts: Record<SceneMediaTypeServer, number>,
  ratios: Record<SceneMediaTypeServer, number>,
  rotCounter: { value: number },
  durationSec: number,
  maxFlexCounts?: Record<SceneMediaTypeServer, number>
): SceneMediaTypeServer {
  const allowAiVideo =
    (ratios.ai_video ?? 0) > 0 && durationSec <= AI_VIDEO_DURATION_COMPAT_MAX_SEC + 1e-6;
  const baseDynamics: readonly SceneMediaTypeServer[] = allowAiVideo
    ? DYNAMIC_SCENE_MEDIA_TYPES_SERVER
    : (['stock_video', 'motion_graphic'] as const);
  const positiveDynamics = baseDynamics.filter((dt) => (ratios[dt] ?? 0) > 0);
  const eligibleDynamics: readonly SceneMediaTypeServer[] =
    positiveDynamics.length > 0
      ? positiveDynamics
      : (['stock_video', 'motion_graphic'] as const);

  let bestType: SceneMediaTypeServer = eligibleDynamics[0];
  let bestScore = -Infinity;

  for (let offset = 0; offset < eligibleDynamics.length; offset++) {
    const dt = eligibleDynamics[(rotCounter.value + offset) % eligibleDynamics.length];
    const deficit = targetCounts[dt] - countsByType[dt];
    const ratioWeight = (ratios[dt] || 0) / 100;
    const durFit = getDurationMediaFitScore(dt, durationSec, { allowAiVideo });
    const overMaxPenalty =
      maxFlexCounts && countsByType[dt] >= maxFlexCounts[dt] ? -28 : 0;
    const score = deficit * 6 + durFit + overMaxPenalty + ratioWeight - offset * 0.001;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      bestType = dt;
    }
  }

  rotCounter.value += 1;
  return bestType;
}

/**
 * Pass 3 — Duration-Aware 5-Type Media Ratio Rebalancer (±8% Flexible Margin, Zero Clone-Split).
 * Reassigns and swaps media types while strictly preserving:
 * - Zero-ratio guarantee: when `ai_video === 0`, ZERO scenes ever receive `ai_video`.
 * - Duration-aware bucket affinity:
 *   * Short (`<= 11.5s`): highest priority `stock_video` (and `ai_video` when > 0), then static.
 *   * Medium (`11.5–16.5s`): `ai_image`, `stock_image`, `motion_graphic`, or `stock_video`.
 *   * Long (`> 16.5s`): highest priority `motion_graphic`; NEVER static `> 18.5s`;
 *     `stock_video` ONLY if short/medium scenes cannot satisfy quota.
 * - Target ratios respected within ±8% flexible margin via duration-aware swaps and smart flex bounds.
 * - Hook dynamic window (`startSec < hookDynamicWindowSec` is NEVER static)
 * - `maxConsecutiveStatic` streak rule
 * - Required per-type metadata (`stockQueries`, `cameraMotion`, `motionSpec`, `imagePrompt`)
 */
export function rebalanceSceneMediaTypes<T extends RebalanceableScene>(
  scenes: T[],
  studioFlow?: StudioFlowRebalanceConfig,
  options?: RebalanceSceneMediaOptions<T>
): T[] {
  if (!Array.isArray(scenes) || scenes.length === 0) return [];

  const n = scenes.length;
  const ratios: Record<SceneMediaTypeServer, number> = {
    motion_graphic: Math.max(0, Number(studioFlow?.sceneRatios?.motion_graphic ?? 25)),
    ai_video: Math.max(0, Number(studioFlow?.sceneRatios?.ai_video ?? 20)),
    stock_video: Math.max(0, Number(studioFlow?.sceneRatios?.stock_video ?? 25)),
    ai_image: Math.max(0, Number(studioFlow?.sceneRatios?.ai_image ?? 15)),
    stock_image: Math.max(0, Number(studioFlow?.sceneRatios?.stock_image ?? 15)),
  };
  const enforceHookDynamicWindow = studioFlow?.enforceHookDynamicWindow !== false;
  const hookDynamicWindowSec = Math.max(0, Number(studioFlow?.hookDynamicWindowSec ?? 120));
  const maxStaticImageSec = Math.max(0, Number(studioFlow?.maxStaticImageSec ?? 18));
  const staticCompatMaxSec =
    maxStaticImageSec > 0 ? Math.min(18.5, maxStaticImageSec + 0.5) : 18.5;
  const maxConsecutiveStatic = Math.max(0, Math.round(Number(studioFlow?.maxConsecutiveStatic ?? 1)));
  const prevStaticCount = Math.max(0, Math.floor(Number(options?.previousConsecutiveStaticCount ?? 0)));

  const sanitizeStockQueriesFn = options?.sanitizeStockQueries ?? defaultFallbackStockQueries;
  const sanitizeMotionSpecFn = options?.sanitizeMotionSpec ?? defaultFallbackMotionSpec;
  const sanitizeAiVideoPromptFn = options?.sanitizeAiVideoPrompt ?? defaultFallbackAiVideoPrompt;
  const sanitizeDocPromptFn = options?.sanitizeDocumentaryPrompt ?? defaultFallbackDocPrompt;
  const getTranscript = options?.getSceneTranscript ?? ((sc: T) => sc.transcriptSnippet || sc.title || '');

  const out: T[] = scenes.map((sc) => ({ ...sc }));
  const countsByType: Record<SceneMediaTypeServer, number> = {
    motion_graphic: 0,
    ai_video: 0,
    stock_video: 0,
    ai_image: 0,
    stock_image: 0,
  };
  for (const sc of out) {
    const mt: SceneMediaTypeServer =
      sc.mediaType && ALL_SCENE_MEDIA_TYPES_SERVER.includes(sc.mediaType)
        ? sc.mediaType
        : 'ai_image';
    sc.mediaType = mt;
    countsByType[mt] += 1;
  }

  const {
    targetCounts,
    minCounts: minFlexCounts,
    maxCounts: maxFlexCounts,
  } = computeFlexibleMediaCountBounds(n, ratios, maxConsecutiveStatic > 0, FLEX_MEDIA_RATIO_MARGIN_PCT);
  const rotCounter = { value: 0 };

  const allowAiVideoByRatio = ratios.ai_video > 0;
  const canBeAiVideoByDuration = (idx: number): boolean =>
    allowAiVideoByRatio && out[idx].durationSec <= AI_VIDEO_DURATION_COMPAT_MAX_SEC + 1e-6;

  const canBeStaticByDuration = (idx: number): boolean =>
    out[idx].durationSec <= staticCompatMaxSec + 1e-6;

  const fitScoreOf = (mt: SceneMediaTypeServer, durSec: number): number =>
    getDurationMediaFitScore(mt, durSec, {
      allowAiVideo: allowAiVideoByRatio,
      staticCompatMaxSec,
    });

  const assignMediaType = (idx: number, targetType: SceneMediaTypeServer) => {
    const sc = out[idx];
    const oldType = (sc.mediaType || 'ai_image') as SceneMediaTypeServer;
    if (oldType !== targetType) {
      countsByType[oldType] = Math.max(0, countsByType[oldType] - 1);
      countsByType[targetType] += 1;
      sc.mediaType = targetType;
      options?.onAdjustment?.();
    }

    const era = String(sc.era || '').trim();
    const transcript = getTranscript(sc);

    if (targetType === 'stock_video') {
      delete sc.cameraMotion;
      delete sc.motionSpec;
      sc.stockQueries = sanitizeStockQueriesFn(sc.stockQueries, sc.title, era);
    } else if (targetType === 'ai_video') {
      delete sc.cameraMotion;
      delete sc.motionSpec;
      delete sc.stockQueries;
      sc.imagePrompt = sanitizeAiVideoPromptFn(sc.imagePrompt, sc.title, transcript, era);
    } else if (targetType === 'motion_graphic') {
      delete sc.cameraMotion;
      sc.motionSpec = sanitizeMotionSpecFn(sc.motionSpec, sc.title, transcript, era);
      const mtpl = sc.motionSpec?.template;
      const keepsImageQueries =
        mtpl === 'living_photo' ||
        mtpl === 'annotated_photo' ||
        mtpl === 'parallax_stage' ||
        mtpl === 'split_compare' ||
        mtpl === 'custom_html';
      if (keepsImageQueries) {
        sc.stockQueries = sanitizeStockQueriesFn(sc.stockQueries, sc.title, era);
      } else {
        delete sc.stockQueries;
      }
    } else if (targetType === 'stock_image') {
      delete sc.motionSpec;
      sc.stockQueries = sanitizeStockQueriesFn(sc.stockQueries, sc.title, era);
      if (!sc.cameraMotion || !VALID_CAMERA_MOTIONS_SERVER.includes(sc.cameraMotion)) {
        sc.cameraMotion = VALID_CAMERA_MOTIONS_SERVER[idx % VALID_CAMERA_MOTIONS_SERVER.length];
      }
      sc.imagePrompt = sanitizeDocPromptFn(sc.imagePrompt, sc.title, transcript, era);
    } else if (targetType === 'ai_image') {
      delete sc.motionSpec;
      delete sc.stockQueries;
      if (!sc.cameraMotion || !VALID_CAMERA_MOTIONS_SERVER.includes(sc.cameraMotion)) {
        sc.cameraMotion = VALID_CAMERA_MOTIONS_SERVER[idx % VALID_CAMERA_MOTIONS_SERVER.length];
      }
      sc.imagePrompt = sanitizeDocPromptFn(sc.imagePrompt, sc.title, transcript, era);
    }
  };

  const canBeStaticAt = (idx: number, enforceMaxDur: boolean): boolean => {
    if (maxConsecutiveStatic <= 0) return false;
    const sc = out[idx];
    if (enforceHookDynamicWindow && hookDynamicWindowSec > 0 && sc.startSec < hookDynamicWindowSec) {
      return false;
    }
    if (enforceMaxDur && !canBeStaticByDuration(idx)) {
      return false;
    }

    let leftRun = 0;
    for (let k = idx - 1; k >= 0; k--) {
      if (isStaticMediaTypeServer(out[k].mediaType)) {
        leftRun += 1;
      } else {
        break;
      }
    }
    if (idx === leftRun) {
      leftRun += prevStaticCount;
    }

    let rightRun = 0;
    for (let k = idx + 1; k < n; k++) {
      if (isStaticMediaTypeServer(out[k].mediaType)) {
        rightRun += 1;
      } else {
        break;
      }
    }

    return leftRun + 1 + rightRun <= maxConsecutiveStatic;
  };

  const canLegallySwap = (i: number, j: number): boolean => {
    if (i === j) return false;
    const tI = out[i].mediaType as SceneMediaTypeServer;
    const tJ = out[j].mediaType as SceneMediaTypeServer;
    if (tI === tJ) return false;

    const checkSlot = (slotIdx: number, nextType: SceneMediaTypeServer): boolean => {
      if (nextType === 'ai_video' && !canBeAiVideoByDuration(slotIdx)) return false;
      if (isStaticMediaTypeServer(nextType)) {
        if (maxConsecutiveStatic <= 0) return false;
        if (
          enforceHookDynamicWindow &&
          hookDynamicWindowSec > 0 &&
          out[slotIdx].startSec < hookDynamicWindowSec
        ) {
          return false;
        }
        if (!canBeStaticByDuration(slotIdx)) return false;
      }
      return true;
    };

    if (!checkSlot(i, tJ) || !checkSlot(j, tI)) return false;

    if (isStaticMediaTypeServer(tI) !== isStaticMediaTypeServer(tJ)) {
      const isStaticAfter = (k: number): boolean => {
        const mt = k === i ? tJ : k === j ? tI : (out[k].mediaType as SceneMediaTypeServer);
        return isStaticMediaTypeServer(mt);
      };
      const checkStaticRunAt = (center: number): boolean => {
        if (!isStaticAfter(center)) return true;
        let run = 1;
        let k = center - 1;
        while (k >= 0 && isStaticAfter(k)) {
          run += 1;
          k -= 1;
        }
        if (k < 0) run += prevStaticCount;
        let r = center + 1;
        while (r < n && isStaticAfter(r)) {
          run += 1;
          r += 1;
        }
        return run <= maxConsecutiveStatic;
      };
      if (!checkStaticRunAt(i) || !checkStaticRunAt(j)) return false;
    }

    return true;
  };

  const pickDurationSafeDynamic = (idx: number): SceneMediaTypeServer =>
    pickBestDynamicTypeByDeficitForDuration(
      countsByType,
      targetCounts,
      ratios,
      rotCounter,
      out[idx].durationSec,
      maxFlexCounts
    );

  const pickLongSafeDynamic = (idx: number): SceneMediaTypeServer => {
    const dur = out[idx].durationSec;
    if (dur > MEDIUM_SCENE_DURATION_MAX_SEC + 1e-6 && ratios.motion_graphic > 0) {
      if (countsByType.motion_graphic < maxFlexCounts.motion_graphic || ratios.stock_video <= 0) {
        return 'motion_graphic';
      }
    }
    return pickBestDynamicTypeByDeficitForDuration(
      countsByType,
      targetCounts,
      ratios,
      rotCounter,
      Math.max(dur, AI_VIDEO_DURATION_COMPAT_MAX_SEC + 1),
      maxFlexCounts
    );
  };

  // Pre-Pass 0: Strict Zero-Ratio Guard for `ai_video` (when ai_video = 0%, NEVER leave any scene as ai_video).
  if (!allowAiVideoByRatio) {
    for (let i = 0; i < n; i++) {
      if (out[i].mediaType === 'ai_video') {
        assignMediaType(i, pickDurationSafeDynamic(i));
      }
    }
  }

  // Pre-Pass 0a: Duration Compatibility Guard for `ai_video` (> 11.5s MUST NEVER remain ai_video).
  // Try swapping with a <= 11.5s scene first to preserve `ai_video` quota without splitting!
  for (let i = 0; i < n; i++) {
    if (out[i].mediaType === 'ai_video' && !canBeAiVideoByDuration(i)) {
      let swapIdx = -1;
      let swapBestScore = -Infinity;
      for (let j = 0; j < n; j++) {
        if (j === i || out[j].mediaType === 'ai_video' || !canBeAiVideoByDuration(j)) continue;
        const jType = out[j].mediaType as SceneMediaTypeServer;
        if (!canLegallySwap(i, j)) continue;
        let scScore = fitScoreOf(jType, out[i].durationSec) - fitScoreOf(jType, out[j].durationSec);
        if (countsByType[jType] > targetCounts[jType]) scScore += 4;
        if (out[j].durationSec >= 5 && out[j].durationSec <= 10.5) scScore += 3;
        if (scScore > swapBestScore) {
          swapBestScore = scScore;
          swapIdx = j;
        }
      }

      if (swapIdx >= 0) {
        const donorType = out[swapIdx].mediaType as SceneMediaTypeServer;
        assignMediaType(swapIdx, 'ai_video');
        assignMediaType(i, donorType);
      } else {
        let fallbackType: SceneMediaTypeServer = pickLongSafeDynamic(i);
        if (
          canBeStaticAt(i, true) &&
          out[i].durationSec <= MEDIUM_SCENE_DURATION_MAX_SEC + 1e-6
        ) {
          const bestStaticDef = Math.max(
            targetCounts.ai_image - countsByType.ai_image,
            targetCounts.stock_image - countsByType.stock_image
          );
          const bestDynDef = Math.max(
            targetCounts.stock_video - countsByType.stock_video,
            targetCounts.motion_graphic - countsByType.motion_graphic
          );
          if (bestStaticDef > bestDynDef + 1) {
            fallbackType =
              targetCounts.ai_image - countsByType.ai_image >=
              targetCounts.stock_image - countsByType.stock_image
                ? 'ai_image'
                : 'stock_image';
          }
        }
        assignMediaType(i, fallbackType);
      }
    }
  }

  // Pre-Pass 0b: Duration Compatibility Guard for static images (> 18.5s MUST NEVER remain static).
  // Try swapping with a <= 16.5s (or <= 18.5s) dynamic scene first to preserve static quota without splitting!
  for (let i = 0; i < n; i++) {
    if (isStaticMediaTypeServer(out[i].mediaType) && !canBeStaticByDuration(i)) {
      const oldStaticType = out[i].mediaType as SceneMediaTypeServer;
      // Long (> 18.5s) scene strongly prefers motion_graphic
      assignMediaType(i, pickLongSafeDynamic(i));

      let swapIdx = -1;
      let swapBestScore = -Infinity;
      for (let j = 0; j < n; j++) {
        if (j === i || isStaticMediaTypeServer(out[j].mediaType)) continue;
        if (out[j].mediaType === 'ai_video') continue;
        if (!canBeStaticAt(j, true)) continue;
        const jBucket = getSceneDurationBucket(out[j].durationSec);
        let scScore = jBucket === 'medium' ? 12 : jBucket === 'short' ? 6 : -8;
        if (out[j].mediaType === 'motion_graphic' && jBucket === 'short') scScore += 10;
        if (countsByType[out[j].mediaType as SceneMediaTypeServer] > targetCounts[out[j].mediaType as SceneMediaTypeServer]) {
          scScore += 5;
        }
        if (scScore > swapBestScore) {
          swapBestScore = scScore;
          swapIdx = j;
        }
      }
      if (swapIdx >= 0 && countsByType[oldStaticType] < targetCounts[oldStaticType]) {
        assignMediaType(swapIdx, oldStaticType);
      }
    }
  }

  // Safety guard: ensure hook window & consecutive static rules hold even when called standalone
  if (enforceHookDynamicWindow && hookDynamicWindowSec > 0) {
    for (let i = 0; i < n; i++) {
      if (out[i].startSec < hookDynamicWindowSec && isStaticMediaTypeServer(out[i].mediaType)) {
        assignMediaType(i, pickDurationSafeDynamic(i));
      }
    }
  }

  let runningStatic = prevStaticCount;
  for (let i = 0; i < n; i++) {
    if (isStaticMediaTypeServer(out[i].mediaType)) {
      runningStatic += 1;
      if (runningStatic > maxConsecutiveStatic) {
        assignMediaType(i, pickDurationSafeDynamic(i));
        runningStatic = 0;
      }
    } else {
      runningStatic = 0;
    }
  }

  const isRichMotionGraphic = (sc: T): boolean =>
    sc.mediaType === 'motion_graphic' &&
    Boolean(
      sc.motionSpec &&
        (sc.motionSpec.template === 'data_chart' ||
          sc.motionSpec.template === 'route_map' ||
          sc.motionSpec.template === 'timeline_bar' ||
          sc.motionSpec.template === 'cinematic_scene' ||
          sc.motionSpec.template === 'living_photo' ||
          sc.motionSpec.template === 'annotated_photo' ||
          sc.motionSpec.template === 'parallax_stage' ||
          sc.motionSpec.template === 'split_compare' ||
          sc.motionSpec.template === 'custom_html')
    );

  // Helper: Pairwise duration-fit swaps (preserves exact media counts while moving long scenes to
  // motion_graphic and short scenes to stock_video / ai_video / static).
  const runDurationAwarePairwiseSwaps = () => {
    for (let pass = 0; pass < n * 2; pass++) {
      let bestI = -1;
      let bestJ = -1;
      let bestGain = 0;

      for (let i = 0; i < n; i++) {
        const tI = out[i].mediaType as SceneMediaTypeServer;
        for (let j = i + 1; j < n; j++) {
          const tJ = out[j].mediaType as SceneMediaTypeServer;
          if (tI === tJ) continue;
          if (!canLegallySwap(i, j)) continue;

          const beforeFit = fitScoreOf(tI, out[i].durationSec) + fitScoreOf(tJ, out[j].durationSec);
          const afterFit = fitScoreOf(tJ, out[i].durationSec) + fitScoreOf(tI, out[j].durationSec);
          const gain = afterFit - beforeFit;
          if (gain > bestGain + 1e-6) {
            bestGain = gain;
            bestI = i;
            bestJ = j;
          }
        }
      }

      if (bestI < 0 || bestJ < 0) break;
      const typeI = out[bestI].mediaType as SceneMediaTypeServer;
      const typeJ = out[bestJ].mediaType as SceneMediaTypeServer;
      assignMediaType(bestI, typeJ);
      assignMediaType(bestJ, typeI);
    }
  };

  // Pre-Pass 0c: Align existing assignments with scene durations via zero-quota-distortion swaps
  runDurationAwarePairwiseSwaps();

  // Phase A: Fill static deficits (`ai_image`, `stock_image`) strictly on scenes <= staticCompatMaxSec (<= 18.5s),
  // prioritizing medium (11.5–16.5s) and short (<= 11.5s) scenes, respecting ±8% flex margin.
  for (let guard = 0; guard < n * 2; guard++) {
    let bestStaticDeficitType: SceneMediaTypeServer | null = null;
    let maxDef = 0;
    let mandatoryFloorDeficit = false;

    for (const st of STATIC_SCENE_MEDIA_TYPES_SERVER) {
      const floorDef = minFlexCounts[st] - countsByType[st];
      if (floorDef > 0 && floorDef > maxDef) {
        maxDef = floorDef;
        bestStaticDeficitType = st;
        mandatoryFloorDeficit = true;
      }
    }
    if (!bestStaticDeficitType) {
      for (const st of STATIC_SCENE_MEDIA_TYPES_SERVER) {
        const def = targetCounts[st] - countsByType[st];
        if (def > maxDef) {
          maxDef = def;
          bestStaticDeficitType = st;
        }
      }
    }
    if (!bestStaticDeficitType) break;

    const remainingStaticDeficit =
      Math.max(0, targetCounts.ai_image - countsByType.ai_image) +
      Math.max(0, targetCounts.stock_image - countsByType.stock_image);

    const surplusSet = new Set<SceneMediaTypeServer>(
      ALL_SCENE_MEDIA_TYPES_SERVER.filter((t) =>
        mandatoryFloorDeficit ? countsByType[t] > minFlexCounts[t] : countsByType[t] > targetCounts[t]
      )
    );
    if (surplusSet.size === 0) break;

    const pickCandidate = (allowDynamicSwap: boolean): number => {
      const eligible: number[] = [];
      for (let i = 0; i < n; i++) {
        const curr = out[i].mediaType as SceneMediaTypeServer;
        if (allowDynamicSwap) {
          if (isStaticMediaTypeServer(curr)) continue;
          if (!mandatoryFloorDeficit && countsByType[curr] <= minFlexCounts[curr]) continue;
        } else {
          if (!surplusSet.has(curr)) continue;
        }
        // Strictly enforce duration <= 18.5s for static images (never create oversized static scenes!)
        if (!canBeStaticAt(i, true)) continue;
        // For soft target fill (already >= minFlex), avoid pulling > 16.5s scenes into static
        if (!mandatoryFloorDeficit && out[i].durationSec > MEDIUM_SCENE_DURATION_MAX_SEC + 1e-6) {
          continue;
        }
        eligible.push(i);
      }
      if (eligible.length === 0) return -1;

      const tightPacking = eligible.length <= remainingStaticDeficit * 2 + 2;
      const targetPos =
        eligible[Math.min(eligible.length - 1, Math.floor(eligible.length / (remainingStaticDeficit + 1)))];

      let bestIdx = -1;
      let bestScore = -Infinity;

      for (const i of eligible) {
        const curr = out[i].mediaType as SceneMediaTypeServer;
        const surplusAmt = countsByType[curr] - targetCounts[curr];
        let score = surplusAmt > 0 ? surplusAmt * 10 : -4;
        if (countsByType[curr] > maxFlexCounts[curr]) score += 14;

        // Duration-fit gain when converting curr -> static
        score += fitScoreOf(bestStaticDeficitType, out[i].durationSec) - fitScoreOf(curr, out[i].durationSec);

        if (tightPacking) {
          let blockedNeighbors = 0;
          if (i > 0 && eligible.includes(i - 1)) blockedNeighbors += 1;
          if (i + 1 < n && eligible.includes(i + 1)) blockedNeighbors += 1;
          score -= blockedNeighbors * 8;
          const prev2Static = i >= 2 && isStaticMediaTypeServer(out[i - 2].mediaType);
          const next2Static = i + 2 < n && isStaticMediaTypeServer(out[i + 2].mediaType);
          if (prev2Static || next2Static) score += 6;
        } else {
          score -= Math.abs(i - targetPos) * 0.35;
        }

        if (isRichMotionGraphic(out[i]) && out[i].durationSec > SHORT_SCENE_DURATION_MAX_SEC + 1e-6) {
          score -= 2.5;
        }
        if (canBeAiVideoByDuration(i) && countsByType.ai_video < targetCounts.ai_video) {
          score -= 3.5;
        }
        if (
          bestStaticDeficitType === 'stock_image' &&
          Array.isArray(out[i].stockQueries) &&
          out[i].stockQueries!.length > 0
        ) {
          score += 2;
        }
        const prev2 = i >= 2 ? out[i - 2].mediaType : undefined;
        const next2 = i + 2 < n ? out[i + 2].mediaType : undefined;
        if (prev2 === bestStaticDeficitType || next2 === bestStaticDeficitType) {
          score -= 1.2;
        }

        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      return bestIdx;
    };

    let chosenIdx = pickCandidate(false);
    if (chosenIdx < 0 && mandatoryFloorDeficit) {
      chosenIdx = pickCandidate(true);
    }
    if (chosenIdx < 0) break;

    assignMediaType(chosenIdx, bestStaticDeficitType);
  }

  // Phase B: Fill dynamic deficits (`stock_video`, `ai_video`, `motion_graphic`) and trim any over-+8% surplus
  // while strictly respecting duration compatibility and ±8% flexible margin!
  const pickDynamicReassignCandidate = (
    targetDynType: SceneMediaTypeServer,
    donorFilter: (curr: SceneMediaTypeServer) => boolean,
    allowDurationMismatch: boolean
  ): number => {
    let bestIdx = -1;
    let bestScore = -Infinity;

    for (let i = 0; i < n; i++) {
      const curr = out[i].mediaType as SceneMediaTypeServer;
      if (curr === targetDynType) continue;
      if (!donorFilter(curr)) continue;
      // NEVER assign ai_video to scenes > 11.5s!
      if (targetDynType === 'ai_video' && !canBeAiVideoByDuration(i)) continue;

      const bucket = getSceneDurationBucket(out[i].durationSec);
      // When soft-filling within ±8% flex band, refuse duration-mismatched assignments:
      // - Do NOT force `stock_video` onto `> 16.5s` scenes if stock_video is already at/above minFlex
      // - Do NOT force `motion_graphic` onto `<= 11.5s` scenes if motion_graphic is already at/above minFlex
      if (!allowDurationMismatch) {
        if (targetDynType === 'stock_video' && bucket === 'long') continue;
        if (targetDynType === 'motion_graphic' && bucket === 'short') continue;
      }

      let score = (countsByType[curr] - targetCounts[curr]) * 8;
      if (countsByType[curr] > maxFlexCounts[curr]) score += 16;

      // Strong duration-fit differential
      score += fitScoreOf(targetDynType, out[i].durationSec) - fitScoreOf(curr, out[i].durationSec);

      if (targetDynType === 'stock_video') {
        if (bucket === 'short') score += 12;
        else if (bucket === 'medium') score += 4;
        else score -= 35; // > 16.5s ONLY if short/medium cannot satisfy mandatory quota
      } else if (targetDynType === 'motion_graphic') {
        if (bucket === 'long') score += 16;
        else if (bucket === 'medium') score += 4;
        else score -= 24;
      } else if (targetDynType === 'ai_video' && out[i].durationSec >= 5 && out[i].durationSec <= 10.5) {
        score += 4;
      }

      if (i > 0 && out[i - 1].mediaType === targetDynType) score -= 5;
      if (i + 1 < n && out[i + 1].mediaType === targetDynType) score -= 5;
      if (i > 0 && out[i - 1].mediaType === curr) score += 2.5;
      if (i + 1 < n && out[i + 1].mediaType === curr) score += 2.5;
      if (isRichMotionGraphic(out[i]) && bucket !== 'short') score -= 4;
      if (
        targetDynType === 'stock_video' &&
        Array.isArray(out[i].stockQueries) &&
        out[i].stockQueries!.length > 0
      ) {
        score += 2.5;
      }
      if (targetDynType === 'motion_graphic' && out[i].motionSpec) {
        score += 2.5;
      }
      if (
        enforceHookDynamicWindow &&
        hookDynamicWindowSec > 0 &&
        out[i].startSec < hookDynamicWindowSec &&
        (targetDynType === 'ai_video' || targetDynType === 'stock_video')
      ) {
        score += 1.5;
      }

      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    return bestIdx;
  };

  // Phase B1: Mandatory ±8% floor for all dynamic types (never drop any active type below minFlexCounts)
  const unfillableFloorDynamics = new Set<SceneMediaTypeServer>();
  for (let guard = 0; guard < n * 2; guard++) {
    let bestDyn: SceneMediaTypeServer | null = null;
    let maxDef = 0;
    for (const dt of DYNAMIC_SCENE_MEDIA_TYPES_SERVER) {
      if (unfillableFloorDynamics.has(dt)) continue;
      const def = minFlexCounts[dt] - countsByType[dt];
      if (def > maxDef) {
        maxDef = def;
        bestDyn = dt;
      }
    }
    if (!bestDyn) break;

    // First try duration-compatible donors strictly above minFlexCounts
    let idx = pickDynamicReassignCandidate(bestDyn, (c) => countsByType[c] > minFlexCounts[c], false);
    if (idx < 0) {
      // Only fall back to duration-mismatched scenes (e.g. > 16.5s for stock_video) if short/medium cannot fill quota!
      idx = pickDynamicReassignCandidate(bestDyn, (c) => countsByType[c] > minFlexCounts[c], true);
    }
    if (idx < 0) {
      unfillableFloorDynamics.add(bestDyn);
      continue;
    }
    assignMediaType(idx, bestDyn);
  }

  // Phase B2: Trim any type exceeding +8% ceiling (`countsByType[t] > maxFlexCounts[t]`)
  for (let guard = 0; guard < n * 2; guard++) {
    let worstOverType: SceneMediaTypeServer | null = null;
    let maxOver = 0;
    for (const t of ALL_SCENE_MEDIA_TYPES_SERVER) {
      const over = countsByType[t] - maxFlexCounts[t];
      if (over > maxOver) {
        maxOver = over;
        worstOverType = t;
      }
    }
    if (!worstOverType) break;

    let bestMoveIdx = -1;
    let bestMoveTarget: SceneMediaTypeServer | null = null;
    let bestMoveScore = -Infinity;

    for (let i = 0; i < n; i++) {
      if (out[i].mediaType !== worstOverType) continue;
      for (const candType of ALL_SCENE_MEDIA_TYPES_SERVER) {
        if (candType === worstOverType) continue;
        if (ratios[candType] <= 0) continue;
        if (countsByType[candType] >= maxFlexCounts[candType]) continue;
        if (candType === 'ai_video' && !canBeAiVideoByDuration(i)) continue;
        if (isStaticMediaTypeServer(candType) && !canBeStaticAt(i, true)) continue;

        const deficitBoost = (targetCounts[candType] - countsByType[candType]) * 8;
        const fitDelta = fitScoreOf(candType, out[i].durationSec) - fitScoreOf(worstOverType, out[i].durationSec);
        const sc = deficitBoost + fitDelta;
        if (sc > bestMoveScore) {
          bestMoveScore = sc;
          bestMoveIdx = i;
          bestMoveTarget = candType;
        }
      }
    }

    if (bestMoveIdx < 0 || !bestMoveTarget) break;
    assignMediaType(bestMoveIdx, bestMoveTarget);
  }

  // Phase B3: Soft refinement toward exact targetCounts ONLY on duration-compatible scenes
  const unfillableSoftDynamics = new Set<SceneMediaTypeServer>();
  for (let guard = 0; guard < n * 2; guard++) {
    let bestDyn: SceneMediaTypeServer | null = null;
    let maxDef = 0;
    for (const dt of DYNAMIC_SCENE_MEDIA_TYPES_SERVER) {
      if (unfillableSoftDynamics.has(dt)) continue;
      const def = targetCounts[dt] - countsByType[dt];
      if (def > maxDef) {
        maxDef = def;
        bestDyn = dt;
      }
    }
    if (!bestDyn) break;

    const idx = pickDynamicReassignCandidate(bestDyn, (c) => countsByType[c] > targetCounts[c], false);
    if (idx < 0) {
      unfillableSoftDynamics.add(bestDyn);
      continue;
    }
    assignMediaType(idx, bestDyn);
  }

  // Phase C: Final Duration-Aware Pairwise Swaps (preserves counts, maximizes duration compatibility)
  runDurationAwarePairwiseSwaps();

  // Phase D: ±8% Flex-Band Duration Refinement
  // If a > 16.5s scene is still `stock_video` (or static 16.5–18.5s) and moving it to `motion_graphic`
  // stays within ±8% flex bounds, convert it! Likewise for <= 11.5s `motion_graphic` -> `stock_video`.
  for (let i = 0; i < n; i++) {
    const curr = out[i].mediaType as SceneMediaTypeServer;
    const bucket = getSceneDurationBucket(out[i].durationSec);

    if (
      bucket === 'long' &&
      (curr === 'stock_video' || isStaticMediaTypeServer(curr)) &&
      ratios.motion_graphic > 0 &&
      countsByType[curr] > minFlexCounts[curr] &&
      countsByType.motion_graphic < maxFlexCounts.motion_graphic
    ) {
      assignMediaType(i, 'motion_graphic');
    } else if (
      bucket === 'short' &&
      curr === 'motion_graphic' &&
      ratios.stock_video > 0 &&
      countsByType.motion_graphic > minFlexCounts.motion_graphic &&
      countsByType.stock_video < maxFlexCounts.stock_video
    ) {
      assignMediaType(i, 'stock_video');
    }
  }

  // Final polish: guarantee varied cameraMotion across all static scenes, zero ai_video when ratio=0, and complete required metadata
  let lastCameraMotion: CameraMotionServer | null = null;
  for (let i = 0; i < n; i++) {
    const sc = out[i];
    if (!allowAiVideoByRatio && sc.mediaType === 'ai_video') {
      assignMediaType(i, pickDurationSafeDynamic(i));
    }
    const mt = sc.mediaType as SceneMediaTypeServer;
    if (isStaticMediaTypeServer(mt)) {
      let cm: CameraMotionServer =
        sc.cameraMotion && VALID_CAMERA_MOTIONS_SERVER.includes(sc.cameraMotion)
          ? sc.cameraMotion
          : VALID_CAMERA_MOTIONS_SERVER[i % VALID_CAMERA_MOTIONS_SERVER.length];
      if (cm === lastCameraMotion) {
        const nextIdx: number =
          (VALID_CAMERA_MOTIONS_SERVER.indexOf(cm) + 1) % VALID_CAMERA_MOTIONS_SERVER.length;
        cm = VALID_CAMERA_MOTIONS_SERVER[nextIdx];
      }
      sc.cameraMotion = cm;
      lastCameraMotion = cm;
      if (mt === 'stock_image' && (!sc.stockQueries || sc.stockQueries.length === 0)) {
        sc.stockQueries = sanitizeStockQueriesFn(sc.stockQueries, sc.title, String(sc.era || ''));
      }
    } else {
      delete sc.cameraMotion;
      if (mt === 'stock_video' && (!sc.stockQueries || sc.stockQueries.length === 0)) {
        sc.stockQueries = sanitizeStockQueriesFn(sc.stockQueries, sc.title, String(sc.era || ''));
      } else if (mt === 'motion_graphic' && !sc.motionSpec) {
        sc.motionSpec = sanitizeMotionSpecFn(
          sc.motionSpec,
          sc.title,
          getTranscript(sc),
          String(sc.era || '')
        );
      }
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// 1.75s TTS Chapter Silence Anchor Detection, Outro Guard & Magnetic Snap
// ---------------------------------------------------------------------------

export interface ChapterSilenceAnchor {
  segIdx: number;
  endSegIdx?: number;
  startSec: number;
  gapSec: number;
  gapAfterSec?: number;
  detectionRule?: 'opening' | 'gap_before' | 'sandwich';
  text: string;
  isOutro?: boolean;
  outroReason?: string;
}

export interface ChapterSilenceSnapResult {
  startSec: number;
  startSegIdx: number;
  snapped: boolean;
  snappedToSilenceGapSec?: number;
  deltaSec: number;
}

const CHAPTER_SENTENCE_END_RE = /[.!?…]["'”’)\]]*$/;

/**
 * Inspects up to `maxSegs` (default 5) / `maxSpanSec` (default 7s) starting at `startArrIdx`
 * to detect a Double-Silence Sandwich (sentence end `.!?…` immediately followed by `gapAfter >= 0.70s`)
 * and to merge fragmented short title segments (e.g. "Şölenden" / "ibadete" / "bugünkü dinlerin DNA'sı.").
 */
function inspectChapterTitleSpan(
  segments: Array<{ segIdx?: number; idx?: number; startSec: number; endSec: number; text: string }>,
  startArrIdx: number,
  options?: { maxSegs?: number; maxSpanSec?: number; minGapAfterSec?: number }
): {
  endArrIdx: number;
  mergedText: string;
  gapAfterSec: number;
  isSandwich: boolean;
} {
  const maxSegs = options?.maxSegs ?? 5;
  const maxSpanSec = options?.maxSpanSec ?? 7.0;
  const minGapAfterSec = options?.minGapAfterSec ?? 0.7;

  const first = segments[startArrIdx];
  const firstStart = Number(first.startSec) || 0;
  const lastLimit = Math.min(segments.length - 1, startArrIdx + maxSegs - 1);

  const joinSpan = (endIdx: number): string =>
    segments
      .slice(startArrIdx, endIdx + 1)
      .map((s) => String(s.text || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

  let firstSentenceEndIdx = -1;
  let firstShortPauseEndIdx = -1;

  for (let j = startArrIdx; j <= lastLimit; j++) {
    const seg = segments[j];
    const segEnd = Number(seg.endSec) || 0;
    if (j > startArrIdx && segEnd - firstStart > maxSpanSec + 1e-6) {
      break;
    }

    const txt = String(seg.text || '').replace(/\s+/g, ' ').trim();
    const hasSentenceEnd = CHAPTER_SENTENCE_END_RE.test(txt);
    const gapAfter =
      j + 1 < segments.length
        ? Math.max(0, (Number(segments[j + 1].startSec) || 0) - segEnd)
        : 0;

    if (hasSentenceEnd && firstSentenceEndIdx < 0) {
      firstSentenceEndIdx = j;
    }
    if (gapAfter >= minGapAfterSec - 1e-6 && firstShortPauseEndIdx < 0) {
      firstShortPauseEndIdx = j;
    }

    // Rule 2 (Double-Silence Sandwich): sentence end (.!?…) immediately followed by gapAfter >= 0.70s
    if (hasSentenceEnd && gapAfter >= minGapAfterSec - 1e-6) {
      return {
        endArrIdx: j,
        mergedText: joinSpan(j),
        gapAfterSec: Number(gapAfter.toFixed(2)),
        isSandwich: true,
      };
    }

    // If a gap >= minGapAfterSec occurs before any sentence end, NEVER bridge across the silence into body narration
    if (gapAfter >= minGapAfterSec - 1e-6) {
      break;
    }
  }

  // Not a sandwich — still merge fragmented short title pieces up to the first sentence end or short pause
  const mergeEndIdx =
    firstSentenceEndIdx >= 0
      ? firstSentenceEndIdx
      : firstShortPauseEndIdx >= 0
        ? firstShortPauseEndIdx
        : startArrIdx;

  const endSegEnd = Number(segments[mergeEndIdx].endSec) || 0;
  const trailingGap =
    mergeEndIdx + 1 < segments.length
      ? Math.max(0, (Number(segments[mergeEndIdx + 1].startSec) || 0) - endSegEnd)
      : 0;

  return {
    endArrIdx: mergeEndIdx,
    mergedText: joinSpan(mergeEndIdx),
    gapAfterSec: Number(trailingGap.toFixed(2)),
    isSandwich: false,
  };
}

const OUTRO_CTA_RE =
  /(?:abone\s+ol|kanala\s+üye|kanalımıza\s+(?:abone|üye|katıl)|beğen(?:meyi|diyseniz|in|irseniz|ip)?|bildirim(?:leri)?|zili(?:\s+aç|\s+tıkla)?|yorum(?:larda|lara|larınızı|da|\s+yap|\s+bırak|\s+yaz)?|katıl(?:\s+buton|\s+düğme|arak)?|süper\s+teşekkür|sonraki\s+video|sonraki\s+bölüm|görüşmek\s+üzere|izlediğiniz\s+için|dinlediğiniz\s+için)/iu;

/**
 * Checks whether a post-silence segment near the end of the documentary is a YouTube outro/CTA:
 * Within the final 60 seconds (or final 10% for long documentaries):
 * - silence gap >= 2.3s AND/OR
 * - any YouTube closing/CTA phrase in the next 2–3 segments.
 */
export function detectOutroSilencePoint(
  segments: Array<{ startSec: number; endSec: number; text: string }>,
  segIndex: number,
  gapSec: number,
  totalDurationSec?: number
): { isOutro: boolean; reason?: string } {
  if (segIndex <= 0 || segIndex >= segments.length) return { isOutro: false };
  const lastEnd = segments.reduce((m, s) => Math.max(m, Number(s.endSec) || 0), 0);
  const safeTotal = Math.max(Number(totalDurationSec) || 0, lastEnd);
  if (safeTotal <= 0) return { isOutro: false };

  const currStart = Math.max(0, Number(segments[segIndex].startSec) || 0);
  const remainingSec = Math.max(0, safeTotal - currStart);
  const tailWindowSec =
    safeTotal >= 120
      ? Math.max(60, safeTotal * 0.1)
      : Math.min(60, Math.max(15, safeTotal * 0.35));

  const lookaheadText = segments
    .slice(segIndex, Math.min(segments.length, segIndex + 3))
    .map((s) => String(s.text || ''))
    .join(' ');
  const hasOutroCta = OUTRO_CTA_RE.test(lookaheadText);

  const inTailZone = remainingSec <= tailWindowSec + 0.01;
  const inBroadCtaTail = remainingSec <= Math.max(60, safeTotal * 0.12) + 0.01;

  if (inTailZone && gapSec >= 2.3) {
    return {
      isOutro: true,
      reason: hasOutroCta
        ? `Son bölümde ${gapSec.toFixed(2)} sn sessizlik + YouTube kapanış/CTA ifadesi`
        : `Videonun son ${Math.round(remainingSec)} saniyesinde >= 2.3 sn kapanış sessizliği (${gapSec.toFixed(2)} sn)`,
    };
  }

  if (inBroadCtaTail && hasOutroCta) {
    return {
      isOutro: true,
      reason: 'Videonun son kısmında YouTube kapanış/CTA ifadesi tespit edildi',
    };
  }

  return { isOutro: false };
}

const DETACHED_TR_SUFFIX_OR_FUNC = new Set([
  'nin', 'nın', 'nun', 'nün', 'in', 'ın', 'un', 'ün',
  'de', 'da', 'te', 'ta', 'den', 'dan', 'ten', 'tan',
  'ye', 'ya', 'le', 'la', 'ki', 'mi', 'mı', 'mu', 'mü',
  've', 'ile', 'veya', 'ya', 'bir', 'bu', 'şu', 'o', 'ise',
]);

const SANDWICH_NARRATIVE_STARTER_RE =
  /^(?:ta\s+ki\b|çünkü\b|oysa(?:\s+ki)?\b|bu\s+|ancak\b|fakat\b|ama\s+|lakin\b|doğa\s+artık\b|sonunda\b|böylece\b|işte\s+|ve\s+|veya\s+|ayrıca\b|üstelik\b|hatta\b|nitekim\b|dolayısıyla\b|bunun\s+|bununla\s+|öte\s+yandan\b|diğer\s+yandan\b|daha\s+sonra\b|ardından\b|sonrasında\b|artık\s+|belki\s+|elbette\b|aslında\b)/iu;

/**
 * False-heading quality filter:
 * - Always requires >= 10 chars and >= 2 meaningful non-suffix words (rejects fragments like "Göbeklitepe Nin").
 * - In strict/sandwich mode (`strictNarrativeCheck = true`), also rejects long narrative sentences (> 12 words)
 *   and sentences starting with narrative continuation / conjunction / demonstrative starters
 *   ("ta ki", "çünkü", "oysa", "bu ", "ancak", "fakat", "ama ", "doğa artık", "sonunda", "böylece", "işte ").
 */
export function isPlausibleChapterHeading(
  rawText: string,
  strictNarrativeCheck = false
): boolean {
  const cleaned = String(rawText || '')
    .replace(/\s+/g, ' ')
    .replace(/^["“”'«»\-–—•,;:.\s]+|["“”'«»\-–—•,;:.\s]+$/g, '')
    .trim();

  if (cleaned.length < 10) return false;

  const rawWords = cleaned
    .split(/\s+/)
    .map((w) => w.replace(/^[,;:"“”'«»()]+|[,;:"“”'«»()!?….]+$/g, ''))
    .filter((w) => w.length > 0);

  if (rawWords.length < 2) return false;

  const meaningfulWords = rawWords.filter((w) => {
    const lower = w.toLocaleLowerCase('tr-TR');
    return lower.length >= 2 && !DETACHED_TR_SUFFIX_OR_FUNC.has(lower);
  });
  if (meaningfulWords.length < 2) return false;

  if (strictNarrativeCheck) {
    if (rawWords.length > 12) return false;
    if (SANDWICH_NARRATIVE_STARTER_RE.test(cleaned)) return false;
  }

  return true;
}

/**
 * Two-Phase Priority Chapter Silence Anchor Detector + Outro Guard + False-Heading Filter:
 * - Phase 1 (Priority — Definitive Large Silences): Collects all non-outro `gapBefore >= 1.30s`
 *   points FIRST (plus opening `i=0`), merging fragmented heading segments up to sentence end.
 *   Guarantees a real `>= 1.30s` chapter break (e.g. 1.60s) can NEVER be overshadowed by an earlier sandwich.
 * - Phase 2 (Secondary — Double-Silence Sandwich): Only considers `0.85s <= gapBefore < 1.30s`
 *   with sentence end (`.!?…`) within <=5 segs / <=7s followed by `gapAfter >= 0.75s` IF AND ONLY IF
 *   it is NOT within `±20s` of any Phase 1 anchor (or already-accepted Phase 2 anchor) AND passes the
 *   strict false-heading filter (`isPlausibleChapterHeading(mergedText, true)`).
 */
export function detectChapterSilenceAnchors(
  segments: Array<{ segIdx?: number; idx?: number; startSec: number; endSec: number; text: string }>,
  minGapSec = 1.3,
  totalDurationSec?: number
): ChapterSilenceAnchor[] {
  if (!Array.isArray(segments) || segments.length === 0) return [];
  const rule1Threshold = Number.isFinite(minGapSec) && minGapSec > 0 ? minGapSec : 1.3;
  const SANDWICH_MIN_BEFORE_SEC = 0.85;
  const SANDWICH_MIN_AFTER_SEC = 0.75;
  const MIN_CONSECUTIVE_ANCHOR_GAP_SEC = 20.0;

  const resolveIdx = (s: { segIdx?: number; idx?: number }, fallback: number): number =>
    typeof s.segIdx === 'number' && Number.isFinite(s.segIdx)
      ? Math.floor(s.segIdx)
      : typeof s.idx === 'number' && Number.isFinite(s.idx)
        ? Math.floor(s.idx)
        : fallback;

  const outroAnchors: ChapterSilenceAnchor[] = [];
  const phase1Anchors: ChapterSilenceAnchor[] = [];

  // Opening anchor (i = 0)
  const first = segments[0];
  const firstStart = Number(Math.max(0, Number(first.startSec) || 0).toFixed(2));
  const firstSpan = inspectChapterTitleSpan(segments, 0, {
    maxSegs: 5,
    maxSpanSec: 7.0,
    minGapAfterSec: SANDWICH_MIN_AFTER_SEC,
  });

  phase1Anchors.push({
    segIdx: resolveIdx(first, 0),
    endSegIdx: resolveIdx(segments[firstSpan.endArrIdx], firstSpan.endArrIdx),
    startSec: firstStart,
    gapSec: firstStart,
    ...(firstSpan.gapAfterSec > 0 ? { gapAfterSec: firstSpan.gapAfterSec } : {}),
    detectionRule: 'opening',
    text: firstSpan.mergedText || String(first.text || '').replace(/\s+/g, ' ').trim(),
    isOutro: false,
  });

  // -------------------------------------------------------------------------
  // PHASE 1 (Priority): Definitive Large Silences (`gapBefore >= 1.30s`)
  // -------------------------------------------------------------------------
  let lastPhase1StartSec = firstStart;
  for (let i = 1; i < segments.length; i++) {
    const prevEnd = Number(segments[i - 1].endSec) || 0;
    const currStart = Number(segments[i].startSec) || 0;
    const gapBefore = currStart - prevEnd;
    if (gapBefore < rule1Threshold - 1e-6) continue;

    const outroCheck = detectOutroSilencePoint(segments, i, gapBefore, totalDurationSec);
    if (outroCheck.isOutro) {
      outroAnchors.push({
        segIdx: resolveIdx(segments[i], i),
        startSec: Number(Math.max(0, currStart).toFixed(2)),
        gapSec: Number(gapBefore.toFixed(2)),
        detectionRule: 'gap_before',
        text: String(segments[i].text || '').replace(/\s+/g, ' ').trim(),
        isOutro: true,
        outroReason: outroCheck.reason,
      });
      continue;
    }

    const safeStart = Number(Math.max(0, currStart).toFixed(2));
    if (safeStart - lastPhase1StartSec < MIN_CONSECUTIVE_ANCHOR_GAP_SEC - 1e-6) {
      continue;
    }

    const span = inspectChapterTitleSpan(segments, i, {
      maxSegs: 5,
      maxSpanSec: 7.0,
      minGapAfterSec: SANDWICH_MIN_AFTER_SEC,
    });
    const mergedText = span.mergedText || String(segments[i].text || '').replace(/\s+/g, ' ').trim();

    // Reject broken 1-word / detached-suffix fragments even on Rule 1
    if (!isPlausibleChapterHeading(mergedText, false)) {
      continue;
    }

    phase1Anchors.push({
      segIdx: resolveIdx(segments[i], i),
      endSegIdx: resolveIdx(segments[span.endArrIdx], span.endArrIdx),
      startSec: safeStart,
      gapSec: Number(gapBefore.toFixed(2)),
      ...(span.gapAfterSec > 0 ? { gapAfterSec: span.gapAfterSec } : {}),
      detectionRule: 'gap_before',
      text: mergedText,
      isOutro: false,
    });
    lastPhase1StartSec = safeStart;
    if (span.endArrIdx > i) {
      i = span.endArrIdx;
    }
  }

  // -------------------------------------------------------------------------
  // PHASE 2 (Secondary): Double-Silence Sandwich (`0.85 <= gapBefore < 1.30`, `gapAfter >= 0.75`)
  // ONLY accepted if NOT within ±20s of ANY Phase 1 anchor (or already-accepted Phase 2 anchor)
  // AND passes strict false-heading filter!
  // -------------------------------------------------------------------------
  const phase2Anchors: ChapterSilenceAnchor[] = [];
  const isNearExistingChapterAnchor = (sec: number): boolean => {
    for (const a of phase1Anchors) {
      if (Math.abs(sec - a.startSec) < MIN_CONSECUTIVE_ANCHOR_GAP_SEC - 1e-6) return true;
    }
    for (const a of phase2Anchors) {
      if (Math.abs(sec - a.startSec) < MIN_CONSECUTIVE_ANCHOR_GAP_SEC - 1e-6) return true;
    }
    return false;
  };

  for (let i = 1; i < segments.length; i++) {
    const prevEnd = Number(segments[i - 1].endSec) || 0;
    const currStart = Number(segments[i].startSec) || 0;
    const gapBefore = currStart - prevEnd;

    if (gapBefore < SANDWICH_MIN_BEFORE_SEC - 1e-6) continue;
    if (gapBefore >= rule1Threshold - 1e-6) continue; // Already handled in Phase 1

    const outroCheck = detectOutroSilencePoint(segments, i, gapBefore, totalDurationSec);
    if (outroCheck.isOutro) {
      const safeStart = Number(Math.max(0, currStart).toFixed(2));
      if (!outroAnchors.some((o) => Math.abs(o.startSec - safeStart) < 1.0)) {
        outroAnchors.push({
          segIdx: resolveIdx(segments[i], i),
          startSec: safeStart,
          gapSec: Number(gapBefore.toFixed(2)),
          detectionRule: 'sandwich',
          text: String(segments[i].text || '').replace(/\s+/g, ' ').trim(),
          isOutro: true,
          outroReason: outroCheck.reason,
        });
      }
      continue;
    }

    const safeStart = Number(Math.max(0, currStart).toFixed(2));
    if (isNearExistingChapterAnchor(safeStart)) {
      continue;
    }

    const span = inspectChapterTitleSpan(segments, i, {
      maxSegs: 5,
      maxSpanSec: 7.0,
      minGapAfterSec: SANDWICH_MIN_AFTER_SEC,
    });

    if (!span.isSandwich) continue;

    const mergedText = span.mergedText || String(segments[i].text || '').replace(/\s+/g, ' ').trim();
    if (!isPlausibleChapterHeading(mergedText, true)) {
      continue;
    }

    phase2Anchors.push({
      segIdx: resolveIdx(segments[i], i),
      endSegIdx: resolveIdx(segments[span.endArrIdx], span.endArrIdx),
      startSec: safeStart,
      gapSec: Number(gapBefore.toFixed(2)),
      ...(span.gapAfterSec > 0 ? { gapAfterSec: span.gapAfterSec } : {}),
      detectionRule: 'sandwich',
      text: mergedText,
      isOutro: false,
    });

    if (span.endArrIdx > i) {
      i = span.endArrIdx;
    }
  }

  return [...phase1Anchors, ...phase2Anchors, ...outroAnchors].sort(
    (a, b) => a.startSec - b.startSec
  );
}

/**
 * Server-side Silence Magnet (Snap): if a chapter timestamp lies within `±toleranceSec` (default 4.5s)
 * of a non-outro chapter silence anchor (Rule 1 >= minGapSec OR Rule 2 Double-Silence Sandwich),
 * locks `startSegIdx` and `startSec` directly to the exact start of the new chapter heading/sentence.
 */
export function snapChapterToSilenceAnchor(
  chapterStartSec: number,
  chapterSegIdx: number,
  anchors: ChapterSilenceAnchor[],
  toleranceSec = 4.5,
  minGapSec = 1.3
): ChapterSilenceSnapResult {
  const safeStart = Number(Math.max(0, Number(chapterStartSec) || 0).toFixed(2));
  const eligible = anchors.filter(
    (a) =>
      !a.isOutro &&
      (a.gapSec >= minGapSec - 1e-6 || a.detectionRule === 'sandwich') &&
      Math.abs(a.startSec - safeStart) <= toleranceSec + 1e-6
  );

  if (eligible.length === 0) {
    return {
      startSec: safeStart,
      startSegIdx: chapterSegIdx,
      snapped: false,
      deltaSec: 0,
    };
  }

  eligible.sort((a, b) => {
    const distDiff = Math.abs(a.startSec - safeStart) - Math.abs(b.startSec - safeStart);
    if (Math.abs(distDiff) > 0.05) return distDiff;
    return b.gapSec - a.gapSec;
  });

  const best = eligible[0];
  return {
    startSec: best.startSec,
    startSegIdx: best.segIdx,
    snapped: true,
    snappedToSilenceGapSec: best.gapSec,
    deltaSec: Number((best.startSec - safeStart).toFixed(2)),
  };
}

// ---------------------------------------------------------------------------
// 0-AI Traditional Chapter Title Engine (Silence Anchors + Outro Guard)
// ---------------------------------------------------------------------------

export interface OfflineChapterTitleEntry {
  startSec: number;
  startSegIdx: number;
  durationSec: number;
  eyebrow: string;
  title: string;
  snappedToSilenceGapSec?: number;
}

const CHAPTER_LEADING_FILLER_RE =
  /^(?:(?:birinci|ikinci|üçüncü|dördüncü|beşinci|altıncı|yedinci|sekizinci|dokuzuncu|onuncu|\d+\.?)\s+(?:bölüm|kısım|olarak)\s*[:\-–—,]?\s*|(?:bölüm|kısım)\s+\d+\s*[:\-–—,]?\s*|(?:şimdi\s+ise|şimdi\s+gelin|şimdi\s+gelelim|tam\s+bu\s+noktada|işte\s+tam\s+bu|işte\s+bu\s+yüzden|işte\s+bu\s+noktada|öte\s+yandan|bunun\s+yanında|diğer\s+yandan|daha\s+sonra|bunun\s+üzerine|bu\s+bölümde|bu\s+kısımda|peki\s+ama|peki\s+ya|gelin\s+şimdi|gelelim|şimdi|peki|işte|aslında|ancak|fakat|ama|lakin|ve|veya|ayrıca|böylece|dolayısıyla|nitekim|çünkü|zira|tabii|elbette|bakın|bakalım|burada|artık|derken|sonra|hadi|evet|hayır)\s*[,:\-–—]?\s*)+/iu;

const CHAPTER_SMALL_WORDS_TR = new Set(['ve', 'ile', 'veya', 'ya', 'da', 'de', 'ki', 'için', 'gibi']);
const CHAPTER_TRAILING_DANGLING_TR = new Set([
  've',
  'ile',
  'veya',
  'ya',
  'da',
  'de',
  'ki',
  'için',
  'gibi',
  'ama',
  'fakat',
  'ancak',
  'bir',
  'bu',
  'şu',
  'o',
  'ise',
  'diye',
  'kadar',
  'göre',
  'üzere',
  'olan',
  'olarak',
]);

function toTurkishTitleWord(word: string, isFirst: boolean): string {
  return toTurkishTitleWordSafe(word, isFirst, CHAPTER_SMALL_WORDS_TR);
}

function deriveTurkishChapterTitle(rawText: string, fallbackNum: number): string {
  const normalized = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return `Bölüm ${fallbackNum}`;

  // Protect Turkish abbreviations (M.Ö., M.S., Hz., Dr., Prof., yy., vb.) from sentence/punctuation splitting
  const protectAbbr = (s: string) =>
    s
      .replace(/\bM\.\s*Ö\./gi, 'M__O__')
      .replace(/\bM\.\s*S\./gi, 'M__S__')
      .replace(/\bHz\./gi, 'Hz__')
      .replace(/\bDr\./gi, 'Dr__')
      .replace(/\bProf\./gi, 'Prof__')
      .replace(/\byy\./gi, 'yy__');
  const restoreAbbr = (s: string) =>
    s
      .replace(/M__O__/g, 'M.Ö.')
      .replace(/M__S__/g, 'M.S.')
      .replace(/Hz__/g, 'Hz.')
      .replace(/Dr__/g, 'Dr.')
      .replace(/Prof__/g, 'Prof.')
      .replace(/yy__/g, 'yy.');

  const protectedText = protectAbbr(normalized);

  // Prefer the first sentence; if a short label precedes a colon (e.g. "İkinci bölüm: Babil kuşatması başlıyor."), use the part after the colon.
  const firstSentence = protectedText.split(/(?<=[.!?…])\s+/)[0] || protectedText;
  let candidate = firstSentence;
  const colonIdx = candidate.indexOf(':');
  if (colonIdx > 0 && colonIdx <= 28 && candidate.length - colonIdx > 8) {
    candidate = candidate.slice(colonIdx + 1).trim();
  }

  candidate = candidate
    .replace(/^["“”'«»\-–—•\s]+/, '')
    .replace(CHAPTER_LEADING_FILLER_RE, '')
    .replace(/^["“”'«»\-–—•,;:.\s]+/, '')
    .replace(/[.!?…,"“”'«»;:]+$/g, '')
    .trim();

  let words = candidate
    .split(/\s+/)
    .map((w) => restoreAbbr(w).replace(/^[,;:"“”'«»()]+|[,;:"“”'«»()!?…]+$/g, '').replace(/\.$/, (m, _off, full) => (/^(?:M\.Ö|M\.S|Hz|Dr|Prof|yy)$/i.test(String(full).slice(0, -1)) ? m : '')))
    .filter((w) => w.length > 0);

  // If stripping fillers left fewer than 3 words, borrow from the full normalized text
  if (words.length < 3) {
    const fallbackClean = protectedText
      .replace(CHAPTER_LEADING_FILLER_RE, '')
      .replace(/[.!?…,"“”'«»;:]+/g, ' ')
      .trim();
    const extraWords = fallbackClean
      .split(/\s+/)
      .map((w) => restoreAbbr(w).replace(/^[,;:"“”'«»()]+|[,;:"“”'«»()!?…]+$/g, ''))
      .filter((w) => w.length > 0);
    if (extraWords.length > words.length) {
      words = extraWords;
    }
  }

  // Keep 3-6 concise words (and cap character length ~44 chars)
  const chosen: string[] = [];
  let charCount = 0;
  for (const w of words) {
    if (chosen.length >= 6) break;
    if (chosen.length >= 3 && charCount + w.length + 1 > 42) break;
    chosen.push(w);
    charCount += w.length + (chosen.length > 1 ? 1 : 0);
  }

  while (
    chosen.length > 3 &&
    CHAPTER_TRAILING_DANGLING_TR.has(chosen[chosen.length - 1].toLocaleLowerCase('tr-TR'))
  ) {
    chosen.pop();
  }

  if (chosen.length === 0) return `Bölüm ${fallbackNum}`;
  return chosen.map((w, idx) => toTurkishTitleWord(w, idx === 0)).join(' ');
}

function deriveTurkishChapterEyebrow(text: string, chapterNum: number): string {
  const src = String(text || '').replace(/\s+/g, ' ').trim();
  if (!src) return `BÖLÜM ${chapterNum}`;

  // M.Ö. / M.S. + year (e.g. "M.Ö. 9600", "MÖ 586", "M.S. 610")
  const eraYearMatch = src.match(/\b(m\.?\s*[öo]\.?|m\.?\s*s\.?)\s*(\d{1,4})\b/i);
  if (eraYearMatch) {
    const tag = /[öo]/i.test(eraYearMatch[1]) ? 'M.Ö.' : 'M.S.';
    return `${tag} ${eraYearMatch[2]}`;
  }

  // Century (e.g. "M.Ö. 6. yüzyıl", "7. yüzyıl", "15. yy")
  const centMatch = src.match(/\b(?:(m\.?\s*[öo]\.?|m\.?\s*s\.?)\s*)?(\d{1,2})\.\s*(?:yüzyıl|yy)\b/i);
  if (centMatch) {
    const prefix = centMatch[1] ? (/[öo]/i.test(centMatch[1]) ? 'M.Ö. ' : 'M.S. ') : '';
    return `${prefix}${centMatch[2]}. YÜZYIL`;
  }

  // Explicit historical 4-digit year (1000..2099)
  const yearMatch = src.match(/\b(1\d{3}|20\d{2})\b/);
  if (yearMatch) {
    return yearMatch[1];
  }

  return `BÖLÜM ${chapterNum}`;
}

/**
 * 0-AI Traditional Documentary Chapter Title Extractor (~0.01s, zero quota):
 * - Uses all non-outro >= 1.35s TTS silence anchors (plus opening i=0).
 * - Never includes closing YouTube outro pauses (>= 2.3s or CTA phrases near video end).
 * - Splits overly long (> 6 min) gapless blocks using strong Turkish transition openers.
 * - Derives clean 3–6 word Turkish Title-Case headings + date/era eyebrows.
 */
export function extractChapterTitlesOffline(
  segments: Array<{ segIdx?: number; idx?: number; startSec: number; endSec: number; text: string }>,
  options?: {
    totalDurationSec?: number;
    defaultDurationSec?: number;
    minSilenceGapSec?: number;
  }
): {
  chapters: OfflineChapterTitleEntry[];
  detectedSilenceAnchors: number;
  skippedOutroAnchors: number;
} {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { chapters: [], detectedSilenceAnchors: 0, skippedOutroAnchors: 0 };
  }

  const ordered: IndexedSegmentAnchor[] = segments.map((s, i) => ({
    segIdx:
      typeof s.segIdx === 'number' && Number.isFinite(s.segIdx)
        ? Math.floor(s.segIdx)
        : typeof s.idx === 'number' && Number.isFinite(s.idx)
          ? Math.floor(s.idx)
          : i,
    startSec: Number(Math.max(0, Number(s.startSec) || 0).toFixed(2)),
    endSec: Number(Math.max(0.05, Number(s.endSec) || 0).toFixed(2)),
    text: String(s.text || '').replace(/\s+/g, ' ').trim(),
  }));

  const lastEnd = ordered[ordered.length - 1].endSec;
  const safeTotal = Math.max(Number(options?.totalDurationSec) || 0, lastEnd);
  const safeVisDur = Math.max(3, Math.min(15, Number(options?.defaultDurationSec) || 7));
  const minSilenceGapSec = options?.minSilenceGapSec ?? 1.3;

  const allAnchors = detectChapterSilenceAnchors(ordered, minSilenceGapSec, safeTotal);
  const skippedOutroAnchors = allAnchors.filter((a) => a.isOutro).length;
  const validAnchors = allAnchors.filter((a) => !a.isOutro);
  const validSilenceGapCount = validAnchors.filter(
    (a) => a.detectionRule === 'gap_before' || a.detectionRule === 'sandwich' || a.gapSec >= minSilenceGapSec - 1e-6
  ).length;

  interface CandidateChapterPoint {
    segArrayIdx: number;
    segIdx: number;
    startSec: number;
    text: string;
    lookaheadText: string;
    snappedToSilenceGapSec?: number;
  }

  const segArrayIdxBySegIdx = new Map<number, number>();
  ordered.forEach((s, idx) => segArrayIdxBySegIdx.set(s.segIdx, idx));

  const points: CandidateChapterPoint[] = validAnchors.map((a) => {
    const arrIdx = segArrayIdxBySegIdx.get(a.segIdx) ?? 0;
    const endArrIdx =
      typeof a.endSegIdx === 'number' && segArrayIdxBySegIdx.has(a.endSegIdx)
        ? Math.max(arrIdx, segArrayIdxBySegIdx.get(a.endSegIdx)!)
        : arrIdx;
    const lookahead = ordered
      .slice(arrIdx, Math.min(ordered.length, Math.max(endArrIdx + 1, arrIdx + 2)))
      .map((s) => s.text)
      .join(' ');
    const isSilenceLocked =
      a.detectionRule === 'gap_before' ||
      a.detectionRule === 'sandwich' ||
      a.gapSec >= minSilenceGapSec - 1e-6;
    return {
      segArrayIdx: arrIdx,
      segIdx: a.segIdx,
      startSec: a.startSec,
      text: a.text,
      lookaheadText: lookahead,
      ...(isSilenceLocked ? { snappedToSilenceGapSec: a.gapSec } : {}),
    };
  });

  // Strict fallback for very long (> 6 min = 360s) gapless blocks:
  // ONLY allow points backed by a real >= 1.15s silence gap AND passing the strict heading filter (zero fake text guesses).
  const LONG_BLOCK_THRESHOLD_SEC = 360;
  const extraPoints: CandidateChapterPoint[] = [];
  const boundaries = [...points.map((p) => p.startSec), safeTotal];
  const outroTailSec = safeTotal >= 120 ? Math.max(60, safeTotal * 0.1) : Math.min(60, safeTotal * 0.35);

  for (let b = 0; b < boundaries.length - 1; b++) {
    const blockStart = boundaries[b];
    const blockEnd = boundaries[b + 1];
    if (blockEnd - blockStart <= LONG_BLOCK_THRESHOLD_SEC) continue;

    let lastPickedSec = blockStart;
    for (let i = 1; i < ordered.length; i++) {
      const seg = ordered[i];
      if (seg.startSec < lastPickedSec + 150) continue;
      if (seg.startSec > blockEnd - 90) break;
      if (safeTotal - seg.startSec <= outroTailSec) break;
      if (!seg.text) continue;
      if (OUTRO_CTA_RE.test(seg.text)) continue;

      const gapBefore = seg.startSec - ordered[i - 1].endSec;
      if (gapBefore < 1.15 - 1e-6) continue;

      const outroCheck = detectOutroSilencePoint(ordered, i, gapBefore, safeTotal);
      if (outroCheck.isOutro) continue;

      const span = inspectChapterTitleSpan(ordered, i, {
        maxSegs: 5,
        maxSpanSec: 7.0,
        minGapAfterSec: 0.75,
      });
      const mergedText = span.mergedText || seg.text;
      if (!isPlausibleChapterHeading(mergedText, true)) continue;

      const lookahead = ordered
        .slice(i, Math.min(ordered.length, Math.max(span.endArrIdx + 1, i + 2)))
        .map((s) => s.text)
        .join(' ');
      if (OUTRO_CTA_RE.test(lookahead)) continue;

      extraPoints.push({
        segArrayIdx: i,
        segIdx: seg.segIdx,
        startSec: seg.startSec,
        text: mergedText,
        lookaheadText: lookahead,
        snappedToSilenceGapSec: Number(gapBefore.toFixed(2)),
      });
      lastPickedSec = seg.startSec;
    }
  }

  const combined = [...points, ...extraPoints].sort((a, b) => a.startSec - b.startSec);

  const dedupedPoints: CandidateChapterPoint[] = [];
  for (const pt of combined) {
    // Double-check outro CTA protection on every non-opening candidate
    if (pt.segArrayIdx > 0 && safeTotal - pt.startSec <= Math.max(60, safeTotal * 0.12)) {
      if (OUTRO_CTA_RE.test(pt.lookaheadText)) continue;
    }
    const prev = dedupedPoints[dedupedPoints.length - 1];
    if (prev) {
      // Minimum 20s spacing between consecutive chapter anchors prevents duplicate headings
      const isStrongAnchor = pt.segArrayIdx === 0 || typeof pt.snappedToSilenceGapSec === 'number';
      const requiredGapSec = isStrongAnchor ? 20 : 25;
      if (pt.startSec - prev.startSec < requiredGapSec) {
        if (pt.snappedToSilenceGapSec && !prev.snappedToSilenceGapSec && prev.segArrayIdx > 0) {
          dedupedPoints[dedupedPoints.length - 1] = pt;
        }
        continue;
      }
    }
    dedupedPoints.push(pt);
  }

  const chapters: OfflineChapterTitleEntry[] = dedupedPoints.map((pt, idx) => {
    const chapterNum = idx + 1;
    const title = deriveTurkishChapterTitle(pt.text || pt.lookaheadText, chapterNum);
    const eyebrow = deriveTurkishChapterEyebrow(pt.lookaheadText, chapterNum);
    return {
      startSec: pt.startSec,
      startSegIdx: pt.segIdx,
      durationSec: safeVisDur,
      eyebrow,
      title,
      ...(typeof pt.snappedToSilenceGapSec === 'number'
        ? { snappedToSilenceGapSec: pt.snappedToSilenceGapSec }
        : {}),
    };
  });

  return {
    chapters,
    detectedSilenceAnchors: validSilenceGapCount,
    skippedOutroAnchors,
  };
}

// ---------------------------------------------------------------------------
// Optional 100%-Exact `script_tts_cleaned.txt` Chapter Heading Matcher
// ---------------------------------------------------------------------------

export interface TtsScriptChapterMatchResult {
  chapters: OfflineChapterTitleEntry[];
  parsedHeadings: string[];
  matchedCount: number;
  totalHeadings: number;
  unmatchedHeadings: string[];
}

function cleanTtsScriptHeading(raw: string): string {
  const source = String(raw || '').trim();
  if (!source) return '';

  // If the line contains `<short pause>` (or similar pause tag) between heading and body text,
  // isolate the heading chunk before the pause tag (unless the pause tag was leading).
  const pauseChunks = source
    .split(/<\s*(?:short|long|medium|brief|extra)?\s*pause[^>]*>/gi)
    .map((chunk) => chunk.replace(/<[^>]+>/g, ' ').replace(/={2,}/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((chunk) => chunk.length > 0);

  let text = pauseChunks.length > 0 ? pauseChunks[0] : source.replace(/<[^>]+>/g, ' ').trim();
  if (pauseChunks.length > 1) {
    const firstWordCount = text.split(/\s+/).filter(Boolean).length;
    const secondWordCount = pauseChunks[1].split(/\s+/).filter(Boolean).length;
    // If the very first chunk is just a tiny prefix like "Bölüm 1" or <6 chars, prefer/merge appropriately
    if (text.length < 6 || (/^(?:bölüm|bolum|kısım|kisim|parça|parca)\s*\d+\s*[:\-–—.]*$/iu.test(text) && secondWordCount <= 12)) {
      text = pauseChunks[1];
    } else if (firstWordCount <= 2 && !/[.!?…]$/.test(text) && secondWordCount <= 8) {
      text = `${text} ${pauseChunks[1]}`;
    }
  }

  text = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/={2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // If a single line contains both a short heading sentence and a long body paragraph without a pause tag,
  // take only the first sentence.
  const wordTokens = text.split(/\s+/).filter(Boolean);
  if (wordTokens.length > 16) {
    const protectedText = text
      .replace(/\bM\.\s*Ö\./gi, 'M__O__')
      .replace(/\bM\.\s*S\./gi, 'M__S__')
      .replace(/\bHz\./gi, 'Hz__')
      .replace(/\bDr\./gi, 'Dr__')
      .replace(/\bProf\./gi, 'Prof__')
      .replace(/\byy\./gi, 'yy__');
    const firstSent = protectedText.split(/(?<=[.!?…])\s+/)[0];
    if (firstSent && firstSent.split(/\s+/).filter(Boolean).length >= 2 && firstSent.split(/\s+/).filter(Boolean).length <= 14) {
      text = firstSent
        .replace(/M__O__/g, 'M.Ö.')
        .replace(/M__S__/g, 'M.S.')
        .replace(/Hz__/g, 'Hz.')
        .replace(/Dr__/g, 'Dr.')
        .replace(/Prof__/g, 'Prof.')
        .replace(/yy__/g, 'yy.');
    }
  }

  text = text
    .replace(/^["“”'«»\-–—•:\s]+/, '')
    .replace(/["“”'«»\s]+$/, '')
    .trim();

  // Strip trailing period unless it belongs to a known Turkish abbreviation (e.g. M.Ö., M.S.)
  text = text.replace(/\.$/, (m, _off, full) =>
    /(?:M\.Ö|M\.S|Hz|Dr|Prof|yy)$/i.test(String(full).slice(0, -1)) ? m : ''
  );
  text = text.replace(/[,;:]+$/, '').trim();
  return text;
}

/**
 * Parses chapter headings marked with `[BÖLÜM BAŞI...]` (or `=== PARÇA ... [BÖLÜM BAŞI...] ===`)
 * from a `script_tts_cleaned.txt` file, stripping `<short pause>` and SSML tags.
 */
export function parseTtsCleanedChapterHeadings(scriptText: string): string[] {
  const normalized = String(scriptText || '').replace(/^\uFEFF/, '');
  if (!normalized.trim()) return [];

  const lines = normalized.split(/\r?\n/);
  const headings: string[] = [];
  const CHAPTER_MARKER_RE = /\[B[ÖO]L[ÜU]M\s+BA[ŞS]I([^\]]*)\]/iu;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine) continue;

    const markerMatch = rawLine.match(CHAPTER_MARKER_RE);
    if (!markerMatch) continue;

    const markerFull = markerMatch[0];
    const markerInner = String(markerMatch[1] || '').trim();
    // Never treat an explicit outro/closing marker as a chapter heading
    if (/\b(?:kapan[ıi][şs]|outro)\b/i.test(markerFull)) continue;

    let candidateHeading = '';

    // 1) Check for inline heading text immediately after the closing `]` (excluding `===` separators)
    const afterBracket = rawLine
      .slice((markerMatch.index ?? 0) + markerFull.length)
      .replace(/={2,}/g, ' ')
      .replace(/^[\s\-–—:|]+/, '')
      .trim();
    if (afterBracket.length >= 6) {
      candidateHeading = cleanTtsScriptHeading(afterBracket);
    }

    // 2) Otherwise look ahead for the first non-empty non-separator content line
    if (!candidateHeading) {
      for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
        const nextLine = lines[j].trim();
        if (!nextLine) continue;
        // Stop if another structural marker starts immediately
        if (CHAPTER_MARKER_RE.test(nextLine)) break;
        // Skip pure separator lines like `=== PARÇA 2 ===` or `---` or pure `[TAG]` lines
        if (/^={2,}.*={2,}$/.test(nextLine)) continue;
        if (/^[-–—_=*~]{3,}$/.test(nextLine)) continue;
        if (/^\[[^\]]+\]$/.test(nextLine)) continue;
        if (/^<\s*(?:short|long|medium|brief|extra)?\s*pause[^>]*>$/i.test(nextLine)) continue;

        const cleaned = cleanTtsScriptHeading(nextLine);
        if (cleaned.length >= 4) {
          candidateHeading = cleaned;
          i = j;
          break;
        }
      }
    }

    // 3) Fallback: heading embedded inside the bracket after a colon/dash, e.g. `[BÖLÜM BAŞI: Taşların Sırrı]`
    if (!candidateHeading && markerInner) {
      const innerAfterSep = markerInner.replace(/^[\s:\-–—|]+/, '').trim();
      if (
        innerAfterSep.length >= 6 &&
        !/^(?:\d+\.?\s*)?(?:b[öo]l[üu]m|par[çc]a|k[ıi]s[ıi]m)\s*\d*$/i.test(innerAfterSep)
      ) {
        candidateHeading = cleanTtsScriptHeading(innerAfterSep);
      }
    }

    if (candidateHeading) {
      headings.push(candidateHeading);
    }
  }

  return headings;
}

function normalizeTurkishForChapterMatch(text: string): {
  words: string[];
  compact: string;
} {
  const folded = String(text || '')
    .toLocaleLowerCase('tr-TR')
    .replace(/ç/g, 'c')
    .replace(/ğ/g, 'g')
    .replace(/ı/g, 'i')
    .replace(/i̇/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ş/g, 's')
    .replace(/ü/g, 'u')
    .replace(/[âä]/g, 'a')
    .replace(/[îï]/g, 'i')
    .replace(/[ûü]/g, 'u');

  const words = folded
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);

  const compact = words.join('');
  return { words, compact };
}

function charTrigramDice(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 3 || b.length < 3) {
    return a.includes(b) || b.includes(a) ? 0.75 : 0;
  }
  const gramsA = new Map<string, number>();
  for (let i = 0; i <= a.length - 3; i++) {
    const g = a.slice(i, i + 3);
    gramsA.set(g, (gramsA.get(g) || 0) + 1);
  }
  let shared = 0;
  const totalA = a.length - 2;
  const totalB = b.length - 2;
  for (let i = 0; i <= b.length - 3; i++) {
    const g = b.slice(i, i + 3);
    const count = gramsA.get(g) || 0;
    if (count > 0) {
      shared += 1;
      gramsA.set(g, count - 1);
    }
  }
  return (2 * shared) / (totalA + totalB);
}

function turkishWordSimilarityMatch(w1: string, w2: string): boolean {
  if (!w1 || !w2) return false;
  if (w1 === w2) return true;
  if (w1.length >= 4 && w2.length >= 4 && (w1.startsWith(w2.slice(0, 4)) || w2.startsWith(w1.slice(0, 4)))) {
    return true;
  }
  if (w1.length >= 5 && w2.length >= 5 && charTrigramDice(w1, w2) >= 0.55) {
    return true;
  }
  return false;
}

/**
 * Matches exact chapter headings parsed from `script_tts_cleaned.txt` chronologically
 * against Deepgram/SRT transcript segments, locking each heading to its exact timestamp.
 */
export function matchTtsScriptChaptersToSegments(
  scriptText: string,
  segments: Array<{ segIdx?: number; idx?: number; startSec: number; endSec: number; text: string }>,
  options?: {
    totalDurationSec?: number;
    defaultDurationSec?: number;
  }
): TtsScriptChapterMatchResult {
  const parsedHeadings = parseTtsCleanedChapterHeadings(scriptText);
  if (parsedHeadings.length === 0 || segments.length === 0) {
    return {
      chapters: [],
      parsedHeadings,
      matchedCount: 0,
      totalHeadings: parsedHeadings.length,
      unmatchedHeadings: [...parsedHeadings],
    };
  }

  const ordered: IndexedSegmentAnchor[] = segments.map((s, i) => ({
    segIdx:
      typeof s.segIdx === 'number' && Number.isFinite(s.segIdx)
        ? Math.floor(s.segIdx)
        : typeof s.idx === 'number' && Number.isFinite(s.idx)
          ? Math.floor(s.idx)
          : i,
    startSec: Number(Math.max(0, Number(s.startSec) || 0).toFixed(2)),
    endSec: Number(Math.max(0.05, Number(s.endSec) || 0).toFixed(2)),
    text: String(s.text || '').replace(/\s+/g, ' ').trim(),
  }));

  const safeVisDur = Math.max(3, Math.min(15, Number(options?.defaultDurationSec) || 7));
  const segNorm = ordered.map((s) => normalizeTurkishForChapterMatch(s.text));
  const gapBeforeArr = ordered.map((s, i) =>
    i === 0 ? 0 : Number(Math.max(0, s.startSec - ordered[i - 1].endSec).toFixed(2))
  );

  const matchedChapters: OfflineChapterTitleEntry[] = [];
  const unmatchedHeadings: string[] = [];
  let searchStartArrIdx = 0;

  for (let hIdx = 0; hIdx < parsedHeadings.length; hIdx++) {
    const heading = parsedHeadings[hIdx];
    const hNorm = normalizeTurkishForChapterMatch(heading);
    const hMeaningful = hNorm.words.filter((w) => w.length >= 2);
    const hTargetWords = hMeaningful.length > 0 ? hMeaningful : hNorm.words;

    if (!hNorm.compact || hTargetWords.length === 0) {
      unmatchedHeadings.push(heading);
      continue;
    }

    let bestScore = -1;
    let bestTextScore = 0;
    let bestStartIdx = -1;
    let bestEndIdx = -1;

    for (let i = searchStartArrIdx; i < ordered.length; i++) {
      const firstNorm = segNorm[i];
      if (!firstNorm.compact) continue;

      // Fast start-alignment gate: the starting segment `i` MUST overlap the opening of the heading
      // so an earlier narrative sentence (like seg #223 before #224) can never steal the match.
      const hLeadingWords = hTargetWords.slice(0, Math.min(3, hTargetWords.length));
      const firstHasLeadingOverlap = firstNorm.words.some((fw) =>
        hLeadingWords.some((hw) => turkishWordSimilarityMatch(fw, hw))
      );
      const firstCompactPrefixCheck =
        hNorm.compact.startsWith(firstNorm.compact.slice(0, Math.min(6, firstNorm.compact.length))) ||
        firstNorm.compact.includes(hNorm.compact.slice(0, Math.min(8, hNorm.compact.length))) ||
        charTrigramDice(
          firstNorm.compact,
          hNorm.compact.slice(0, Math.max(firstNorm.compact.length, 10))
        ) >= 0.42;

      if (!firstHasLeadingOverlap && !firstCompactPrefixCheck) {
        continue;
      }

      const maxJ = Math.min(ordered.length - 1, i + 5);
      let prevMatchedWordCount = -1;

      for (let j = i; j <= maxJ; j++) {
        if (j > i && ordered[j].endSec - ordered[i].startSec > 12.0) break;

        const windowWords: string[] = [];
        let windowCompact = '';
        for (let k = i; k <= j; k++) {
          for (const w of segNorm[k].words) windowWords.push(w);
          windowCompact += segNorm[k].compact;
        }
        if (!windowCompact) continue;

        let matchedWords = 0;
        for (const hw of hTargetWords) {
          if (windowWords.some((ww) => turkishWordSimilarityMatch(ww, hw))) {
            matchedWords += 1;
          }
        }

        // Stop extending the window if adding segment `j` didn't match any new heading word
        if (j > i && matchedWords <= prevMatchedWordCount) {
          break;
        }
        prevMatchedWordCount = matchedWords;

        const wordRecall = matchedWords / hTargetWords.length;

        // Compare against prefix slice when a single segment contains heading + following narration
        const prefixSliceLen = Math.max(
          hNorm.compact.length,
          Math.min(windowCompact.length, Math.round(hNorm.compact.length * 1.25) + 6)
        );
        const comparedCompact =
          j === i && windowCompact.length > prefixSliceLen
            ? windowCompact.slice(0, prefixSliceLen)
            : windowCompact;

        const dice = charTrigramDice(hNorm.compact, comparedCompact);

        let substringBonus = 0;
        const idxInWindow = windowCompact.indexOf(hNorm.compact);
        if (idxInWindow === 0) {
          substringBonus = 0.28;
        } else if (idxInWindow > 0 && idxInWindow <= 12) {
          substringBonus = 0.2 - idxInWindow * 0.012;
        } else if (
          hNorm.compact.startsWith(windowCompact) &&
          windowCompact.length / hNorm.compact.length >= 0.7
        ) {
          substringBonus = 0.16;
        }

        // Extra precision when the first word of segment `i` aligns with the first word of the heading
        const firstWordBonus =
          firstNorm.words.length > 0 && turkishWordSimilarityMatch(firstNorm.words[0], hTargetWords[0])
            ? 0.12
            : 0;

        // Slight penalty if window has excessive unrelated trailing words
        const excessRatio =
          windowWords.length > hTargetWords.length + 4 && j > i
            ? Math.min(0.18, (windowWords.length - hTargetWords.length - 4) * 0.025)
            : 0;

        const textScore = wordRecall * 0.55 + dice * 0.45 + substringBonus + firstWordBonus - excessRatio;

        // Silence boundary bonus reinforces real TTS chapter pauses without letting silence alone beat text
        let silenceBonus = 0;
        const gapBefore = gapBeforeArr[i];
        if (gapBefore >= 1.3 - 1e-6) {
          silenceBonus = 0.16;
        } else if (gapBefore >= 0.85 - 1e-6) {
          silenceBonus = 0.1;
        } else if (i === 0 && hIdx === 0) {
          silenceBonus = 0.1;
        }

        const totalScore = textScore + silenceBonus;
        if (textScore >= 0.5 && totalScore > bestScore) {
          bestScore = totalScore;
          bestTextScore = textScore;
          bestStartIdx = i;
          bestEndIdx = j;
        }
      }
    }

    if (bestStartIdx >= 0 && bestTextScore >= 0.5) {
      const matchedSeg = ordered[bestStartIdx];
      const lookahead = ordered
        .slice(bestStartIdx, Math.min(ordered.length, Math.max(bestEndIdx + 1, bestStartIdx + 2)))
        .map((s) => s.text)
        .join(' ');
      const chapterNum = matchedChapters.length + 1;
      const gapBefore = gapBeforeArr[bestStartIdx];

      matchedChapters.push({
        startSec: matchedSeg.startSec,
        startSegIdx: matchedSeg.segIdx,
        durationSec: safeVisDur,
        eyebrow: deriveTurkishChapterEyebrow(`${heading} ${lookahead}`, chapterNum),
        title: heading,
        ...(gapBefore >= 0.85 - 1e-6 ? { snappedToSilenceGapSec: gapBefore } : {}),
      });

      searchStartArrIdx = Math.min(ordered.length, Math.max(bestStartIdx + 1, bestEndIdx + 1));
    } else {
      unmatchedHeadings.push(heading);
    }
  }

  return {
    chapters: matchedChapters,
    parsedHeadings,
    matchedCount: matchedChapters.length,
    totalHeadings: parsedHeadings.length,
    unmatchedHeadings,
  };
}

// ---------------------------------------------------------------------------
// Layer 1 Mathematical Sync & Drift Audit + 0-AI Offline Semantic Sync Auditor
// ---------------------------------------------------------------------------

export interface SyncMathIssue {
  type: 'gap' | 'overlap' | 'coverage_start' | 'coverage_end' | 'invalid_duration';
  sceneOrderNumber?: number;
  atSec: number;
  deltaSec: number;
  message: string;
}

export interface SyncChapterAuditItem {
  id?: string;
  index: number;
  title: string;
  startSec: number;
  status: 'locked' | 'drifted' | 'no_anchor';
  lockedToSilence: boolean;
  silenceGapSec?: number;
  suggestedStartSec?: number;
  suggestedSegIdx?: number;
  deltaSec?: number;
  reason: string;
}

export type SyncAuditIssueCode =
  | 'giant_scene'
  | 'clone_block'
  | 'fallback_split'
  | 'semantic_drift'
  | 'boundary_lag'
  | 'no_speech';

export interface SyncSceneAuditItemServer {
  orderNumber: number;
  title: string;
  startSec: number;
  endSec: number;
  durationSec?: number;
  status: 'ok' | 'warning' | 'drifted';
  severity?: 'ok' | 'warning' | 'error';
  issueCodes?: SyncAuditIssueCode[];
  reason: string;
}

export interface MathematicalSyncAuditResult {
  totalDurationSec: number;
  coveredStartSec: number;
  coveredEndSec: number;
  mathIssues: SyncMathIssue[];
  chapterAudits: SyncChapterAuditItem[];
  detectedSilenceAnchors: ChapterSilenceAnchor[];
  lockedChapters: number;
  driftedChapters: number;
}

export function runMathematicalSyncAudit(params: {
  segments: Array<{ startSec: number; endSec: number; text: string }>;
  scenes: Array<{ orderNumber?: number; title?: string; startSec: number; endSec: number }>;
  chapterTitles?: Array<{ id?: string; startSec: number; title?: string }>;
  totalDurationSec?: number;
  minSilenceGapSec?: number;
  lockToleranceSec?: number;
  suggestToleranceSec?: number;
}): MathematicalSyncAuditResult {
  const {
    segments = [],
    scenes = [],
    chapterTitles = [],
    totalDurationSec = 0,
    minSilenceGapSec = 1.3,
    lockToleranceSec = 0.35,
    suggestToleranceSec = 10.0,
  } = params;

  const lastSegEnd = segments.reduce((m, s) => Math.max(m, Number(s.endSec) || 0), 0);
  const lastSceneEnd = scenes.reduce((m, sc) => Math.max(m, Number(sc.endSec) || 0), 0);
  const effectiveTotal = Number(
    Math.max(Number(totalDurationSec) || 0, lastSegEnd, lastSceneEnd).toFixed(2)
  );

  const mathIssues: SyncMathIssue[] = [];
  let coveredStartSec = 0;
  let coveredEndSec = 0;

  if (scenes.length > 0) {
    const first = scenes[0];
    const last = scenes[scenes.length - 1];
    coveredStartSec = Number((Number(first.startSec) || 0).toFixed(2));
    coveredEndSec = Number((Number(last.endSec) || 0).toFixed(2));

    if (coveredStartSec > 0.25) {
      mathIssues.push({
        type: 'coverage_start',
        sceneOrderNumber: first.orderNumber ?? 1,
        atSec: 0,
        deltaSec: coveredStartSec,
        message: `İlk sahne 00:00 yerine ${formatMMSSTenth(coveredStartSec)} anında başlıyor (+${coveredStartSec.toFixed(2)} sn boşluk).`,
      });
    }

    if (effectiveTotal > 0 && Math.abs(effectiveTotal - coveredEndSec) > 1.0) {
      const diff = Number((effectiveTotal - coveredEndSec).toFixed(2));
      mathIssues.push({
        type: 'coverage_end',
        sceneOrderNumber: last.orderNumber ?? scenes.length,
        atSec: coveredEndSec,
        deltaSec: diff,
        message:
          diff > 0
            ? `Son sahne ${formatMMSSTenth(coveredEndSec)} anında bitiyor; toplam süre (${formatMMSSTenth(effectiveTotal)}) sonuna ${diff.toFixed(2)} sn eksik.`
            : `Son sahne toplam süreyi (${formatMMSSTenth(effectiveTotal)}) ${Math.abs(diff).toFixed(2)} sn aşıyor.`,
      });
    }

    for (let i = 0; i < scenes.length; i++) {
      const sc = scenes[i];
      const ord = sc.orderNumber ?? i + 1;
      const sSec = Number(sc.startSec) || 0;
      const eSec = Number(sc.endSec) || 0;
      if (eSec <= sSec + 0.05) {
        mathIssues.push({
          type: 'invalid_duration',
          sceneOrderNumber: ord,
          atSec: sSec,
          deltaSec: Number((eSec - sSec).toFixed(2)),
          message: `Sahne #${ord} geçersiz süreye sahip (${formatMMSSTenth(sSec)} – ${formatMMSSTenth(eSec)}).`,
        });
      }
      if (i > 0) {
        const prev = scenes[i - 1];
        const prevEnd = Number(prev.endSec) || 0;
        const diff = Number((sSec - prevEnd).toFixed(2));
        if (diff > 0.15) {
          mathIssues.push({
            type: 'gap',
            sceneOrderNumber: ord,
            atSec: prevEnd,
            deltaSec: diff,
            message: `Sahne #${prev.orderNumber ?? i} ile #${ord} arasında ${diff.toFixed(2)} sn zaman boşluğu var.`,
          });
        } else if (diff < -0.15) {
          mathIssues.push({
            type: 'overlap',
            sceneOrderNumber: ord,
            atSec: sSec,
            deltaSec: diff,
            message: `Sahne #${prev.orderNumber ?? i} ile #${ord} arasında ${Math.abs(diff).toFixed(2)} sn örtüşme var.`,
          });
        }
      }
    }
  }

  const allAnchors = detectChapterSilenceAnchors(segments, minSilenceGapSec, effectiveTotal);
  // Exclude closing outro anchors; include both Rule 1 (>=1.30s) and Rule 2 (Double-Silence Sandwich) anchors
  const gapAnchors = allAnchors.filter(
    (a) =>
      !a.isOutro &&
      (a.detectionRule === 'sandwich' || a.gapSec >= minSilenceGapSec - 1e-6)
  );
  const openingAnchor = allAnchors[0];

  const chapterAudits: SyncChapterAuditItem[] = [];
  let lockedChapters = 0;
  let driftedChapters = 0;

  for (let i = 0; i < chapterTitles.length; i++) {
    const ch = chapterTitles[i];
    const chStart = Number(Math.max(0, Number(ch.startSec) || 0).toFixed(2));
    const chTitle = String(ch.title || `Bölüm ${i + 1}`).trim();

    // Check if opening chapter is locked to segment 0
    if (
      i === 0 &&
      openingAnchor &&
      chStart <= 2.5 &&
      Math.abs(chStart - openingAnchor.startSec) <= Math.max(lockToleranceSec, 0.5)
    ) {
      lockedChapters += 1;
      chapterAudits.push({
        ...(ch.id ? { id: ch.id } : {}),
        index: i,
        title: chTitle,
        startSec: chStart,
        status: 'locked',
        lockedToSilence: true,
        silenceGapSec: openingAnchor.gapSec,
        deltaSec: Number((openingAnchor.startSec - chStart).toFixed(2)),
        reason: 'Açılış segmentine kilitli.',
      });
      continue;
    }

    // Find closest genuine non-outro >= 1.35s silence anchor
    let nearest: ChapterSilenceAnchor | null = null;
    let nearestDist = Infinity;
    for (const a of gapAnchors) {
      const dist = Math.abs(a.startSec - chStart);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearest = a;
      }
    }

    if (nearest && nearestDist <= lockToleranceSec) {
      lockedChapters += 1;
      chapterAudits.push({
        ...(ch.id ? { id: ch.id } : {}),
        index: i,
        title: chTitle,
        startSec: chStart,
        status: 'locked',
        lockedToSilence: true,
        silenceGapSec: nearest.gapSec,
        suggestedSegIdx: nearest.segIdx,
        deltaSec: Number((nearest.startSec - chStart).toFixed(2)),
        reason: `${nearest.gapSec.toFixed(2)} sn bölüm sessizliğine tam kilitli.`,
      });
    } else if (nearest && nearestDist <= suggestToleranceSec) {
      driftedChapters += 1;
      const delta = Number((nearest.startSec - chStart).toFixed(2));
      chapterAudits.push({
        ...(ch.id ? { id: ch.id } : {}),
        index: i,
        title: chTitle,
        startSec: chStart,
        status: 'drifted',
        lockedToSilence: false,
        silenceGapSec: nearest.gapSec,
        suggestedStartSec: nearest.startSec,
        suggestedSegIdx: nearest.segIdx,
        deltaSec: delta,
        reason: `${nearest.gapSec.toFixed(2)} sn sessizlik çapası ${Math.abs(delta).toFixed(2)} sn ${delta > 0 ? 'ileride' : 'geride'} (${formatMMSSTenth(nearest.startSec)}).`,
      });
    } else {
      chapterAudits.push({
        ...(ch.id ? { id: ch.id } : {}),
        index: i,
        title: chTitle,
        startSec: chStart,
        status: 'no_anchor',
        lockedToSilence: false,
        reason: `±${suggestToleranceSec} sn içinde >= ${minSilenceGapSec} sn bölüm sessizliği bulunamadı.`,
      });
    }
  }

  return {
    totalDurationSec: effectiveTotal,
    coveredStartSec,
    coveredEndSec,
    mathIssues,
    chapterAudits,
    detectedSilenceAnchors: gapAnchors,
    lockedChapters,
    driftedChapters,
  };
}

const OFFLINE_SYNC_STOPWORDS = new Set([
  'bir', 'bu', 'su', 've', 'ile', 'de', 'da', 'ki', 'mi', 'mu', 'icin', 'gibi', 'kadar',
  'olarak', 'gore', 'daha', 'cok', 'her', 'tum', 'butun', 'diger', 'baska', 'kendi', 'boyle',
  'soyle', 'sonra', 'once', 'simdi', 'artik', 'ancak', 'fakat', 'ama', 'cunku', 'veya', 'hem',
  'nasil', 'neden', 'niye', 'kim', 'nerede', 'zaman', 'gun', 'yil', 'yillar', 'yuzyil', 'donem',
  'donemi', 'sahne', 'sahnesi', 'plan', 'goruntu', 'detay', 'genel', 'yakin', 'orta', 'genis',
  'aci', 'acilis', 'kapanis', 'bolum', 'kisim', 'tarihi', 'tarihsel', 'antik', 'eski', 'buyuk',
  'kucuk', 'yeni', 'ilk', 'son', 'uzerinde', 'icinde', 'disinda', 'arasinda', 'yaninda',
  'karsisinda', 'boyunca', 'dogru', 'birlikte', 'hala', 'iste', 'olan', 'eden', 'yapan',
  'gelen', 'giden', 'veren', 'alan', 'oldu', 'olur', 'var', 'yok', 'degil', 'biz', 'siz',
  'onlar', 'ben', 'sen', 'onun', 'bunun', 'bunlar', 'sunlar', 'alternatif', 'atmosfer', 'gecis',
  'harita', 'grafik', 'belge', 'anlatim', 'giris', 'cikis', 'ozet', 'kisa', 'uzun',
]);

function extractSyncTokens(raw: string): { words: string[]; numbers: string[] } {
  const norm = normalizeSearchText(raw);
  if (!norm) return { words: [], numbers: [] };
  const words: string[] = [];
  const numbers: string[] = [];
  for (const tok of norm.split(' ')) {
    if (!tok) continue;
    if (/^\d{2,4}$/.test(tok)) {
      numbers.push(tok);
      continue;
    }
    if (tok.length >= 3 && !OFFLINE_SYNC_STOPWORDS.has(tok) && !/^\d+$/.test(tok)) {
      words.push(tok);
    }
  }
  return {
    words: Array.from(new Set(words)),
    numbers: Array.from(new Set(numbers)),
  };
}

function turkishStemWordsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  const minLen = Math.min(a.length, b.length);
  const prefixLen = minLen >= 5 ? 5 : 4;
  return a.slice(0, prefixLen) === b.slice(0, prefixLen);
}

const PROMPT_CLONE_PREFIX_RE =
  /^(?:(?:wide[\s-]*angle|medium\s+shot|close[\s-]*up|low[\s-]*angle|high[\s-]*angle|establishing\s+shot|aerial\s+view)\b[^:.,]{0,120}[,:]\s*)+/i;
const PROMPT_DISTINCT_MOMENT_RE =
  /\bfocusing\s+on\s+a\s+distinct\s+documentary\s+moment\s*\([^)]*\)\s*:?\s*/gi;
const PROMPT_CLONE_STOPWORDS = new Set([
  'the', 'and', 'with', 'from', 'that', 'this', 'for', 'are', 'into', 'over', 'under',
  'near', 'onto', 'upon', 'around', 'through', 'during', 'while', 'where', 'their', 'there',
  'photograph', 'documentary', 'historical', 'authentic', 'editorial', 'full', 'frame',
  'edge', 'scene', 'shot', 'view', 'angle', 'wide', 'medium', 'close', 'low', 'high',
  'light', 'lighting', 'natural', 'period', 'atmosphere', 'subjects', 'capturing',
  'focusing', 'textures', 'objects', 'weathered', 'realistic', 'photorealistic', 'camera',
  '16x9', 'widescreen', 'cinematic',
]);

const MEDIA_TYPE_LABEL_TR_SERVER: Record<string, string> = {
  motion_graphic: 'Animasyon',
  ai_video: 'YZ Video',
  stock_video: 'Doğal Video',
  ai_image: 'YZ Resim',
  stock_image: 'Doğal Resim',
};

function stripSceneFramingSuffixServer(title: string): string {
  return String(title || '')
    .replace(CLONE_FRAMING_SUFFIX_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractSceneRootTitleServer(title: string): {
  baseNormalized: string;
  rootBeforeDash: string;
  hasDashSplit: boolean;
} {
  const clean = stripSceneFramingSuffixServer(title);
  const baseNormalized = clean.toLocaleLowerCase('tr-TR');
  const dashMatch = clean.match(/^(.+?)\s+[—–-]\s+(.+)$/u);
  if (dashMatch && dashMatch[1].trim().length >= 4) {
    return {
      baseNormalized,
      rootBeforeDash: dashMatch[1].trim().toLocaleLowerCase('tr-TR'),
      hasDashSplit: true,
    };
  }
  return {
    baseNormalized,
    rootBeforeDash: baseNormalized,
    hasDashSplit: false,
  };
}

function areAdjacentTitlesClonedServer(titleA: string, titleB: string): boolean {
  const a = extractSceneRootTitleServer(titleA);
  const b = extractSceneRootTitleServer(titleB);
  if (!a.baseNormalized || !b.baseNormalized) return false;
  if (a.baseNormalized === b.baseNormalized) return true;
  if (a.rootBeforeDash.length >= 6 && a.rootBeforeDash === b.rootBeforeDash) {
    return true;
  }
  // Catch shortBase truncation ("First Three Words — Subtopic") produced by deriveDistinctSubSceneTitle
  if (a.hasDashSplit || b.hasDashSplit) {
    const aWords = a.rootBeforeDash.split(/\s+/).filter((w) => w.length >= 2);
    const bWords = b.rootBeforeDash.split(/\s+/).filter((w) => w.length >= 2);
    const minW = Math.min(aWords.length, bWords.length);
    if (minW >= 2) {
      let samePrefix = 0;
      for (let i = 0; i < minW; i++) {
        if (aWords[i] === bWords[i]) samePrefix += 1;
        else break;
      }
      if (samePrefix >= 2 && samePrefix === minW) {
        return true;
      }
    }
  }
  return false;
}

function normalizePromptCoreForCloneCheck(prompt: string): {
  cleaned: string;
  tokens: Set<string>;
} {
  const stripped = String(prompt || '')
    .replace(PROMPT_DISTINCT_MOMENT_RE, ' ')
    .replace(PROMPT_CLONE_PREFIX_RE, '')
    .replace(PROMPT_DISTINCT_MOMENT_RE, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = new Set<string>();
  for (const w of stripped.split(' ')) {
    if (w.length >= 3 && !PROMPT_CLONE_STOPWORDS.has(w)) {
      tokens.add(w);
    }
  }
  return { cleaned: stripped, tokens };
}

function areAdjacentPromptsClonedServer(promptA: string, promptB: string): {
  isVerbatimClone: boolean;
  isTopicSimilar: boolean;
  isClone: boolean;
  similarityPct: number;
} {
  const a = normalizePromptCoreForCloneCheck(promptA);
  const b = normalizePromptCoreForCloneCheck(promptB);
  if (a.cleaned.length < 25 || b.cleaned.length < 25) {
    return { isVerbatimClone: false, isTopicSimilar: false, isClone: false, similarityPct: 0 };
  }
  // Direct verbatim core containment (>= 90% of shorter prompt contained in longer, similar length)
  const shorter = a.cleaned.length <= b.cleaned.length ? a.cleaned : b.cleaned;
  const longer = a.cleaned.length <= b.cleaned.length ? b.cleaned : a.cleaned;
  const verbatimSliceLen = Math.max(40, Math.floor(shorter.length * 0.9));
  if (
    shorter.length >= 40 &&
    shorter.length / longer.length >= 0.85 &&
    longer.includes(shorter.slice(0, verbatimSliceLen))
  ) {
    return { isVerbatimClone: true, isTopicSimilar: true, isClone: true, similarityPct: 95 };
  }
  if (a.tokens.size < 4 || b.tokens.size < 4) {
    return { isVerbatimClone: false, isTopicSimilar: false, isClone: false, similarityPct: 0 };
  }
  let intersection = 0;
  for (const t of a.tokens) {
    if (b.tokens.has(t)) intersection += 1;
  }
  const union = a.tokens.size + b.tokens.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;
  const overlap = intersection / Math.min(a.tokens.size, b.tokens.size);
  const score = Math.max(jaccard, overlap * 0.92);
  const similarityPct = Math.round(score * 100);
  // Real verbatim copy (>= 90% similarity) vs moderate documentary topic overlap
  const isVerbatimClone = jaccard >= 0.9 || (overlap >= 0.95 && jaccard >= 0.85);
  const isTopicSimilar = isVerbatimClone || jaccard >= 0.62 || (overlap >= 0.8 && intersection >= 5);
  return { isVerbatimClone, isTopicSimilar, isClone: isVerbatimClone, similarityPct };
}

export interface StructuralSceneIssueInfo {
  isGiant: boolean;
  isClone: boolean;
  isFallbackSplit: boolean;
  reasons: string[];
  issueCodes: SyncAuditIssueCode[];
}

/**
 * 0-AI Structural Scene Audit:
 * Detects critical issues regardless of media type:
 *  a) Giant Scene (`durationSec > Math.max(maxSceneSec * 1.75, 35)`) -> severity: 'error'
 *  b) Clone Block (2+ consecutive scenes with high prompt similarity or repeated root title) -> severity: 'error'
 *  c) Explicit fallback-split scenes -> warning/error notice
 */
export function detectStructuralSceneIssues(
  scenes: Array<{
    orderNumber?: number;
    title?: string;
    startSec: number;
    endSec: number;
    durationSec?: number;
    imagePrompt?: string;
    mediaType?: string;
    isFallbackSplit?: boolean;
  }>,
  maxSceneSec = 25
): {
  giantThresholdSec: number;
  byIndex: Map<number, StructuralSceneIssueInfo>;
} {
  const giantThresholdSec = getSyncAuditorGiantThresholdSec(maxSceneSec);
  const byIndex = new Map<number, StructuralSceneIssueInfo>();

  const ensureInfo = (idx: number): StructuralSceneIssueInfo => {
    let info = byIndex.get(idx);
    if (!info) {
      info = {
        isGiant: false,
        isClone: false,
        isFallbackSplit: false,
        reasons: [],
        issueCodes: [],
      };
      byIndex.set(idx, info);
    }
    return info;
  };

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const startSec = Number(Math.max(0, Number(sc.startSec) || 0).toFixed(2));
    const endSec = Number(Math.max(startSec, Number(sc.endSec) || 0).toFixed(2));
    const dur =
      typeof sc.durationSec === 'number' && Number.isFinite(sc.durationSec) && sc.durationSec > 0
        ? Number(sc.durationSec.toFixed(2))
        : Number((endSec - startSec).toFixed(2));

    if (dur > giantThresholdSec + 1e-6) {
      const info = ensureInfo(i);
      info.isGiant = true;
      if (!info.issueCodes.includes('giant_scene')) info.issueCodes.push('giant_scene');
      const mtLabel = sc.mediaType ? MEDIA_TYPE_LABEL_TR_SERVER[sc.mediaType] || sc.mediaType : 'Sahne';
      info.reasons.push(
        `Dev Sahne (${Math.round(dur)} sn > ${Math.round(giantThresholdSec)} sn kritik sınır · ${mtLabel})`
      );
    }

    if (sc.isFallbackSplit) {
      const info = ensureInfo(i);
      info.isFallbackSplit = true;
      if (!info.issueCodes.includes('fallback_split')) info.issueCodes.push('fallback_split');
      info.reasons.push('Yedek bölme uygulandı — AI ile yenilenmesi önerilir');
    }
  }

  // Strict Clone Block detection:
  // Flag as critical red ONLY for genuine automatic clones:
  //  1) Same/derived root title (" — " or framing suffix or exact identical title), OR
  //  2) >= 90% verbatim copy prompt, OR
  //  3) 3+ consecutive topic-similar scenes in a row.
  // Do NOT trigger a red alarm for 2 short (<20s) consecutive scenes merely sharing a topic.
  const pairSignals = [];
  for (let i = 0; i < scenes.length - 1; i++) {
    const a = scenes[i];
    const b = scenes[i + 1];
    const titleCloned = areAdjacentTitlesClonedServer(String(a.title || ''), String(b.title || ''));
    const promptCheck = areAdjacentPromptsClonedServer(
      String(a.imagePrompt || ''),
      String(b.imagePrompt || '')
    );
    const isHardClone = titleCloned || promptCheck.isVerbatimClone;
    const isSimilarLink = isHardClone || promptCheck.isTopicSimilar;
    pairSignals.push({ titleCloned, promptCheck, isHardClone, isSimilarLink });
  }

  // Flag hard 2-scene clones immediately
  for (let i = 0; i < pairSignals.length; i++) {
    const sig = pairSignals[i];
    if (!sig.isHardClone) continue;
    const cloneDetail =
      sig.titleCloned && sig.promptCheck.isVerbatimClone
        ? `Klon Blok (aynı kök başlık + %${sig.promptCheck.similarityPct} birebir prompt kopyası)`
        : sig.promptCheck.isVerbatimClone
          ? `Klon Blok (%${sig.promptCheck.similarityPct} birebir ardışık prompt kopyası)`
          : 'Klon Blok (ardışık sahnelerde aynı kök başlık tekrarı)';
    for (const targetIdx of [i, i + 1]) {
      const info = ensureInfo(targetIdx);
      info.isClone = true;
      if (!info.issueCodes.includes('clone_block')) info.issueCodes.push('clone_block');
      if (!info.reasons.some((r) => r.startsWith('Klon Blok'))) {
        info.reasons.push(cloneDetail);
      }
    }
  }

  // Flag 3+ consecutive repeated/similar runs (length >= 2 consecutive links -> >= 3 scenes)
  let runStart = 0;
  while (runStart < pairSignals.length) {
    if (!pairSignals[runStart].isSimilarLink) {
      runStart += 1;
      continue;
    }
    let runEnd = runStart;
    while (runEnd + 1 < pairSignals.length && pairSignals[runEnd + 1].isSimilarLink) {
      runEnd += 1;
    }
    const runSceneCount = runEnd - runStart + 2;
    if (runSceneCount >= 3) {
      const maxSim = pairSignals
        .slice(runStart, runEnd + 1)
        .reduce((mx, s) => Math.max(mx, s.promptCheck.similarityPct), 0);
      const cloneDetail = `Klon Blok (${runSceneCount} ardışık tekrar sahne · %${maxSim} benzerlik)`;
      for (let targetIdx = runStart; targetIdx <= runEnd + 1; targetIdx++) {
        const info = ensureInfo(targetIdx);
        info.isClone = true;
        if (!info.issueCodes.includes('clone_block')) info.issueCodes.push('clone_block');
        if (!info.reasons.some((r) => r.startsWith('Klon Blok'))) {
          info.reasons.push(cloneDetail);
        }
      }
    }
    runStart = runEnd + 1;
  }

  return { giantThresholdSec, byIndex };
}

/**
 * 0-AI Offline Semantic + Structural Sync Auditor (<100ms, 0 API):
 * 1) Checks critical structural defects: Giant Scenes (> Math.max(maxSceneSec * 1.75, 35)s)
 *    and Consecutive 2+ Clone Blocks (prompt similarity or root title repetition) -> severity: 'error'.
 * 2) Compares each scene's `title` + `era` tokens (Turkish-normalized, stopword-filtered,
 *    4-5 char Turkish stem + number/year matching) against the actual transcript segments
 *    inside that scene's time range `[startSec, endSec]` and reports `ok | warning | drifted`.
 */
export function runOfflineSemanticSyncAudit(
  segments: Array<{ startSec: number; endSec: number; text: string }>,
  scenes: Array<{
    orderNumber?: number;
    title?: string;
    era?: string;
    startSec: number;
    endSec: number;
    durationSec?: number;
    imagePrompt?: string;
    mediaType?: string;
    isFallbackSplit?: boolean;
  }>,
  options?: { maxSceneSec?: number }
): SyncSceneAuditItemServer[] {
  if (!Array.isArray(scenes) || scenes.length === 0) return [];

  const maxSceneSec = Math.max(8, Number(options?.maxSceneSec) || 25);
  const structural = detectStructuralSceneIssues(scenes, maxSceneSec);

  const preparedSegments = segments.map((s) => ({
    startSec: Number(Math.max(0, Number(s.startSec) || 0).toFixed(2)),
    endSec: Number(Math.max(0.05, Number(s.endSec) || 0).toFixed(2)),
    text: String(s.text || '').trim(),
    tokens: extractSyncTokens(String(s.text || '')),
  }));

  const mergeWithStructural = (
    idx: number,
    base: SyncSceneAuditItemServer
  ): SyncSceneAuditItemServer => {
    const struct = structural.byIndex.get(idx);
    const durationSec = Number(Math.max(0, base.endSec - base.startSec).toFixed(2));
    const baseCodes: SyncAuditIssueCode[] = base.issueCodes ? [...base.issueCodes] : [];
    if (!struct) {
      return {
        ...base,
        durationSec,
        severity:
          base.status === 'drifted' ? 'error' : base.status === 'warning' ? 'warning' : 'ok',
        ...(baseCodes.length > 0 ? { issueCodes: baseCodes } : {}),
      };
    }

    const mergedCodes = Array.from(new Set([...struct.issueCodes, ...baseCodes]));
    const isCritical = struct.isGiant || struct.isClone || base.status === 'drifted';
    const mergedStatus: 'ok' | 'warning' | 'drifted' = isCritical
      ? 'drifted'
      : struct.isFallbackSplit || base.status === 'warning'
        ? 'warning'
        : 'ok';
    const mergedSeverity: 'ok' | 'warning' | 'error' = isCritical
      ? 'error'
      : mergedStatus === 'warning'
        ? 'warning'
        : 'ok';

    const reasonParts = [...struct.reasons];
    if (base.reason && !reasonParts.includes(base.reason)) {
      reasonParts.push(base.reason);
    }

    return {
      ...base,
      durationSec,
      status: mergedStatus,
      severity: mergedSeverity,
      issueCodes: mergedCodes,
      reason: reasonParts.join(' · '),
    };
  };

  return scenes.map((sc, idx) => {
    const orderNumber = Number.isFinite(Number(sc.orderNumber)) ? Number(sc.orderNumber) : idx + 1;
    const title = String(sc.title || `Sahne ${idx + 1}`).trim();
    const era = String(sc.era || '').trim();
    const startSec = Number(Math.max(0, Number(sc.startSec) || 0).toFixed(2));
    const endSec = Number(Math.max(startSec, Number(sc.endSec) || 0).toFixed(2));

    const titleTok = extractSyncTokens(title);
    const eraTok = extractSyncTokens(era);
    const allQueryWords = Array.from(new Set([...titleTok.words, ...eraTok.words]));
    const allQueryNumbers = Array.from(new Set([...titleTok.numbers, ...eraTok.numbers]));

    const overlapping = preparedSegments.filter(
      (seg) => seg.endSec > startSec + 0.05 && seg.startSec < endSec
    );

    if (overlapping.length === 0) {
      const noSpeechWarn = endSec - startSec >= 3.0;
      return mergeWithStructural(idx, {
        orderNumber,
        title,
        startSec,
        endSec,
        status: noSpeechWarn ? 'warning' : 'ok',
        ...(noSpeechWarn ? { issueCodes: ['no_speech'] } : {}),
        reason: noSpeechWarn ? 'Bu sahne aralığında konuşma metni bulunmuyor.' : '',
      });
    }

    // Generic scene titles without specific content words cannot be flagged as drifted semantically
    if (allQueryWords.length === 0 && allQueryNumbers.length === 0) {
      return mergeWithStructural(idx, { orderNumber, title, startSec, endSec, status: 'ok', reason: '' });
    }

    const localWords: string[] = [];
    const localNumbers = new Set<string>();
    for (const seg of overlapping) {
      localWords.push(...seg.tokens.words);
      for (const n of seg.tokens.numbers) localNumbers.add(n);
    }

    let matchedTitleWords = 0;
    for (const qw of titleTok.words) {
      if (localWords.some((lw) => turkishStemWordsMatch(qw, lw))) {
        matchedTitleWords += 1;
      }
    }

    let matchedEraWords = 0;
    for (const ew of eraTok.words) {
      if (localWords.some((lw) => turkishStemWordsMatch(ew, lw))) {
        matchedEraWords += 1;
      }
    }

    const matchedNumbers = allQueryNumbers.filter((n) => localNumbers.has(n)).length;

    // Strong positive match: at least one title word OR (era word + year) matched locally
    if (matchedTitleWords >= 1 || matchedNumbers >= 1 || matchedEraWords >= 1) {
      return mergeWithStructural(idx, {
        orderNumber,
        title,
        startSec,
        endSec,
        status: 'ok',
        reason: '',
      });
    }

    // Zero local match: check immediate ±10s neighbor window for slight boundary lag
    const neighborSegs = preparedSegments.filter(
      (seg) =>
        (seg.endSec > startSec - 10 && seg.startSec <= startSec + 0.05) ||
        (seg.startSec < endSec + 10 && seg.endSec >= endSec - 0.05)
    );
    const neighborWords = neighborSegs.flatMap((s) => s.tokens.words);
    const neighborNumbers = new Set(neighborSegs.flatMap((s) => s.tokens.numbers));
    const matchedInNeighbor =
      titleTok.words.some((qw) => neighborWords.some((nw) => turkishStemWordsMatch(qw, nw))) ||
      allQueryNumbers.some((n) => neighborNumbers.has(n));

    if (matchedInNeighbor) {
      return mergeWithStructural(idx, {
        orderNumber,
        title,
        startSec,
        endSec,
        status: 'warning',
        issueCodes: ['boundary_lag'],
        reason:
          'Sahne başlığındaki anahtar kelimeler komşu ±10 sn segmentinde geçiyor (hafif sınır kayması olabilir).',
      });
    }

    // Check if the scene's title keywords appear far away (> 18s away) in the transcript
    let distantMatchSec: number | null = null;
    if (titleTok.words.length > 0) {
      for (const seg of preparedSegments) {
        if (seg.endSec > startSec - 15 && seg.startSec < endSec + 15) continue;
        const hits = titleTok.words.filter((qw) =>
          seg.tokens.words.some((sw) => turkishStemWordsMatch(qw, sw))
        ).length;
        if (hits >= Math.min(2, titleTok.words.length)) {
          distantMatchSec = seg.startSec;
          break;
        }
      }
    }

    if (distantMatchSec !== null) {
      return mergeWithStructural(idx, {
        orderNumber,
        title,
        startSec,
        endSec,
        status: 'drifted',
        issueCodes: ['semantic_drift'],
        reason: `Sahne başlığı bu saniyelerdeki anlatımla uyuşmuyor; ilgili kavramlar ${formatMMSS(distantMatchSec)} civarında geçiyor.`,
      });
    }

    if (titleTok.words.length >= 2 && localWords.length >= 4) {
      return mergeWithStructural(idx, {
        orderNumber,
        title,
        startSec,
        endSec,
        status: 'drifted',
        issueCodes: ['semantic_drift'],
        reason: `Sahne başlığı ("${title}") ile bu saniyelerdeki transkript arasında ortak anahtar kelime/kök bulunamadı.`,
      });
    }

    return mergeWithStructural(idx, {
      orderNumber,
      title,
      startSec,
      endSec,
      status: 'warning',
      issueCodes: ['semantic_drift'],
      reason: `Sahne başlığı ("${title}") ile bu aralıktaki anlatım arasında doğrudan kelime eşleşmesi bulunamadı.`,
    });
  });
}

// ---------------------------------------------------------------------------
// 0-AI Regex Selective Dialogue, Scripture & Quote Extractor
// ---------------------------------------------------------------------------

export interface OfflineDialogueSubtitleItem {
  startSec: number;
  endSec: number;
  source: string;
  text: string;
  kind: 'diyalog' | 'ayet' | 'alinti';
}

const DIRECT_QUOTE_EXTRACT_RE = /"([^"]{6,})"|“([^”]{6,})”|«([^»]{6,})»/;

const SCRIPTURE_MARKER_RE =
  /(?:\bayet(?:i|in|inde|te|ler|lerde)?\b|\bsure(?:si|sinde|sine|sinin)?\b|\bkur['’]?an(?:-ı\s*kerim)?(?:'da|da|'ında)?\b|\btevrat(?:'ta|ta)?\b|\bincil(?:'de|de)?\b|\bzebur(?:'da|da)?\b|\bmezmur(?:lar)?\b|\bşöyle\s+buyur(?:ur|du|uyor|ulur|muştur)\b|\bbuyurur\b|\bbuyurulur\b|\bbuyurdu\b)/iu;

const INSCRIPTION_QUOTE_MARKER_RE =
  /(?:\bhadis(?:te|inde|i)?\b|\bkitabe(?:de|sinde|si)?\b|\byazıt(?:ta|ında|ı)?\b|\btablet(?:te|inde|lerde)?\b|\bşöyle\s+yazar\b|\bşöyle\s+yazıyor\b|\bşöyle\s+yazılmıştır\b|\bferman(?:da|ında)\b|\bmektub(?:unda|da)\b|\bsözleriyle\b|\bifadesiyle\b)/iu;

const DIALOGUE_MARKER_RE =
  /(?:\bdedi\s+ki\b|\bşöyle\s+dedi\b|\bşöyle\s+seslendi\b|\bşöyle\s+haykırdı\b|\bşöyle\s+sordu\b|\bşöyle\s+cevap\s+verdi\b|\bşöyle\s+dua\s+etti\b|\bşöyle\s+karşılık\s+verdi\b|\bdiye\s+(?:sordu|seslendi|haykırdı|bağırdı|fısıldadı|cevap\s+verdi|uyardı|yemin\s+etti|buyurdu|emretti|ekledi)\b|\b(?:kral|peygamber|rahip|başrahip|firavun|elçi|komutan|vezir|sultan|padişah|imparator|bilgin|hükümdar|şeyh|imam|hz\.?\s*\p{L}+)[^.!?]{2,95}\bdedi\b)/iu;

const LEAD_IN_SPLIT_RE =
  /(?:dedi\s+ki|şöyle\s+dedi|şöyle\s+buyurdu|şöyle\s+buyurur|şöyle\s+buyurulur|şöyle\s+yazar|şöyle\s+yazıyor|şöyle\s+seslendi|şöyle\s+haykırdı|şöyle\s+sordu|şöyle\s+cevap\s+verdi|buyurur|buyurulur|sözleriyle|ifadesiyle)\s*[:,-–—]?\s*/iu;

const SPECIFIC_CITATION_RE =
  /\b(bakara|âl-i\s*imrân|ali\s*imran|nisa|maide|en['’]?am|araf|enfal|tevbe|yunus|hud|yusuf|ra['’]?d|ibrahim|hicr|nahl|isra|kehf|meryem|taha|enbiya|hac|müminun|nur|furkan|şuara|neml|kasas|ankebut|rum|lokman|secde|ahzab|sebe|fatır|yasin|saffat|sad|zümer|mümin|fussilet|şura|zuhruf|duhan|casiye|ahkaf|muhammed|fetih|hucurat|kaf|zariyat|tur|necm|kamer|rahman|vakıa|hadid|mücadele|haşr|mümtehine|saf|cuma|münafikun|teğabün|talak|tahrim|mülk|kalem|hakka|mearic|nuh|cin|müzzemmil|müddessir|kıyamet|insan|mürselat|nebe|naziat|abese|tekvir|infitar|mutaffifin|inşikak|buruc|tarık|ala|ğaşiye|fecr|beled|şems|leyl|duha|inşirah|tin|alak|kadir|beyyine|zilzal|adiyat|karia|tekasür|asr|hümeze|fil|kureyş|maun|kevser|kafirun|nasr|tebbet|ihlas|felak|nas|yaratılış|çıkış|levililer|çölde\s+sayım|tesniye|mezmurlar|yeşaya|yeremya|daniel|hezekiel|matta|markos|luka|yuhanna)\s*(?:suresi(?:nde|nin)?|bölümü?)?\s*(?:[:.,]?\s*(\d{1,3}(?:\s*[:\-]\s*\d{1,3})?))?/iu;

const SPEAKER_MATCH_RE =
  /\b(hz\.?\s*(?:muhammed|musa|isa|ibrahim|yusuf|süleyman|davud|davut|nuh|adem|yahya|harun|ismail|yakup|ömer|ebubekir|ali|osman)|kral(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]+)?|firavun|başrahip|rahip|peygamber|sultan(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]+)?|padişah|imparator(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]+)?|komutan|vezir|elçi|hükümdar|bilgin|kâhin|kahin)\b/iu;

const INSCRIPTION_SOURCE_RE =
  /\b(kiros\s+silindiri|hammurabi\s+kanunları|orhun\s+kitabeleri|rosetta\s+taşı|behis[tu]+n|herodot|buhari|müslim|tirmizi|ibn\s+haldun|ibn\s+işak|taberi)\b/iu;

function wrapCleanDoubleQuotes(raw: string): string {
  const stripped = String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/^["“”'«»\s:,-]+/, '')
    .replace(/["“”'«»\s]+$/, '')
    .trim();
  if (!stripped) return '';
  return `"${stripped}"`;
}

/**
 * 0-AI Traditional Regex Selective Dialogue, Scripture & Quote Extractor:
 * Detects quoted speech ("...", “...”, «...») and Turkish dialogue/scripture/inscription markers
 * while skipping normal third-person documentary narration and YouTube closing CTAs.
 */
export function extractDialogueSubtitlesOffline(
  segments: Array<{ startSec: number; endSec: number; text: string }>
): OfflineDialogueSubtitleItem[] {
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const ordered = segments.map((s) => ({
    startSec: Number(Math.max(0, Number(s.startSec) || 0).toFixed(2)),
    endSec: Number(Math.max(0.05, Number(s.endSec) || 0).toFixed(2)),
    text: String(s.text || '').replace(/\s+/g, ' ').trim(),
  }));

  const entries: OfflineDialogueSubtitleItem[] = [];
  const consumed = new Set<number>();

  for (let i = 0; i < ordered.length; i++) {
    if (consumed.has(i)) continue;
    const seg = ordered[i];
    if (!seg.text || seg.text.length < 6) continue;
    if (OUTRO_CTA_RE.test(seg.text)) continue;

    const quoteMatch = seg.text.match(DIRECT_QUOTE_EXTRACT_RE);
    const hasScripture = SCRIPTURE_MARKER_RE.test(seg.text);
    const hasInscription = INSCRIPTION_QUOTE_MARKER_RE.test(seg.text);
    const hasDialogue = DIALOGUE_MARKER_RE.test(seg.text);

    if (!quoteMatch && !hasScripture && !hasInscription && !hasDialogue) {
      continue;
    }

    const kind: 'diyalog' | 'ayet' | 'alinti' = hasScripture
      ? 'ayet'
      : hasInscription
        ? 'alinti'
        : 'diyalog';

    let startSec = seg.startSec;
    let endSec = seg.endSec;
    let extractedText = '';

    if (quoteMatch) {
      extractedText = (quoteMatch[1] || quoteMatch[2] || quoteMatch[3] || '').trim();
    } else {
      const leadMatch = seg.text.match(LEAD_IN_SPLIT_RE);
      if (leadMatch && typeof leadMatch.index === 'number') {
        const afterLead = seg.text.slice(leadMatch.index + leadMatch[0].length).trim();
        if (afterLead.length >= 12) {
          extractedText = afterLead;
          // Interpolate startSec proportionally when narrator lead-in occupies the first part of segment
          const segDur = endSec - startSec;
          if (segDur > 3.0 && leadMatch.index + leadMatch[0].length > 8 && seg.text.length > 0) {
            const ratio = Math.min(0.75, (leadMatch.index + leadMatch[0].length) / seg.text.length);
            startSec = Number(Math.min(endSec - 0.8, startSec + segDur * ratio).toFixed(2));
          }
        } else if (i + 1 < ordered.length) {
          // Lead-in sits at the end of segment i -> actual quote begins in segment i+1!
          const nextSeg = ordered[i + 1];
          const gap = nextSeg.startSec - seg.endSec;
          if (nextSeg.text && gap < 1.35 && !OUTRO_CTA_RE.test(nextSeg.text)) {
            consumed.add(i + 1);
            startSec = nextSeg.startSec;
            endSec = nextSeg.endSec;
            extractedText = nextSeg.text;
          }
        }
      }

      if (!extractedText) {
        // Handle trailing Turkish speech framing ("... dedi." / "... diye sordu.")
        const cleaned = seg.text
          .replace(/\s+(?:diye\s+(?:sordu|seslendi|haykırdı|bağırdı|fısıldadı|cevap\s+verdi|uyardı|yemin\s+etti|buyurdu|emretti|ekledi)|dedi)\s*[.!?…]*$/iu, '')
          .trim();
        extractedText = cleaned.length >= 8 ? cleaned : seg.text;
      }
    }

    const quoted = wrapCleanDoubleQuotes(extractedText);
    if (!quoted || quoted.length < 6) continue;

    // Resolve source label cleanly
    let source = '';
    if (kind === 'ayet') {
      const cit = seg.text.match(SPECIFIC_CITATION_RE);
      if (cit && cit[1] && cit[2]) {
        const book = toTurkishTitleWord(cit[1].trim(), true);
        const num = cit[2].replace(/\s+/g, '');
        source = `${book}: ${num}`;
      }
    } else if (kind === 'alinti') {
      const ins = seg.text.match(INSCRIPTION_SOURCE_RE);
      if (ins && ins[1]) {
        source = ins[1]
          .split(/\s+/)
          .map((w, idx) => toTurkishTitleWord(w, idx === 0))
          .join(' ');
      } else if (/\bhadis(?:te|inde|i)?\b/iu.test(seg.text)) {
        source = 'Hadis';
      } else if (/\bkitabe(?:de|sinde|si)?\b|\byazıt(?:ta|ında|ı)?\b/iu.test(seg.text)) {
        source = 'Tarihi Kitabe';
      } else if (/\btablet(?:te|inde|lerde)?\b/iu.test(seg.text)) {
        source = 'Antik Tablet';
      }
    } else {
      const spk = seg.text.match(SPEAKER_MATCH_RE);
      if (spk && spk[1]) {
        source = spk[1]
          .split(/\s+/)
          .map((w, idx) => (/^hz\.?$/i.test(w) ? 'Hz.' : toTurkishTitleWord(w, idx === 0)))
          .join(' ');
      } else {
        source = 'Konuşmacı';
      }
    }

    if (endSec <= startSec + 0.4) {
      endSec = Number((startSec + 1.5).toFixed(2));
    }

    entries.push({
      startSec,
      endSec,
      source,
      text: quoted,
      kind,
    });
  }

  return entries.sort((a, b) => a.startSec - b.startSec);
}

async function startServer() {
  const startupKeyPool = resolveGeminiKeyPool();
  if (startupKeyPool.length > 0) {
    studioLogger.apiOk(
      'startup',
      `${startupKeyPool.length} aktif Gemini API anahtarı havuza yüklendi (env + media-library/api_keys.txt)`
    );
  }

  const app = express();
  app.use(express.json({ limit: '32mb' }));
  app.use(
    '/api/transcribe-chunk',
    express.raw({
      type: ['audio/wav', 'application/octet-stream'],
      limit: '25mb',
    })
  );

  // Noise-free API request/response logger (only meaningful operations & errors reach CMD)
  const isSilentApiSuccessPath = (method: string, reqPath: string): boolean => {
    if (reqPath === '/api/health') return true;
    if (reqPath === '/api/studio-defaults') return true;
    if (reqPath === '/api/brand/config') return true;
    if (reqPath === '/api/client-log') return true;
    if (reqPath.startsWith('/api/logs/')) return true;
    if (reqPath === '/api/local-library/status') return true;
    if (reqPath.startsWith('/api/local-library/file/')) return true;
    if (reqPath === '/api/sfx/list' || reqPath.startsWith('/api/sfx/file/')) return true;
    if (reqPath === '/api/sfx-library/status' || reqPath.startsWith('/api/sfx-library/file/')) return true;
    if (/^\/api\/projects\/[^/]+\/media\//.test(reqPath)) return true;
    if (/^\/api\/projects\/[^/]+\/(render-status|aistudiobot-status|autopilot-progress)$/.test(reqPath)) return true;
    if (method === 'GET' && /^\/api\/projects\/[^/]+\/custom-motion-html\//.test(reqPath)) return true;
    return false;
  };

  const extractProjectSlugFromReq = (req: Request): string | undefined => {
    const pathMatch = req.originalUrl.match(/^\/api\/projects\/([^/?]+)/);
    if (pathMatch?.[1]) {
      try {
        return decodeURIComponent(pathMatch[1]);
      } catch {
        return pathMatch[1];
      }
    }
    const body = req.body as Record<string, unknown> | undefined;
    if (body && typeof body === 'object' && typeof body.projectSlug === 'string' && body.projectSlug.trim()) {
      return body.projectSlug.trim();
    }
    return undefined;
  };

  const extractSceneInfoFromReq = (req: Request): { sceneId?: string | number; sceneNumber?: number } => {
    const body = req.body as Record<string, unknown> | undefined;
    const out: { sceneId?: string | number; sceneNumber?: number } = {};
    if (body && typeof body === 'object') {
      const rawNum = body.sceneOrderNumber ?? body.orderNumber ?? body.sceneNumber;
      if (typeof rawNum === 'number' && Number.isFinite(rawNum)) {
        out.sceneNumber = Math.round(rawNum);
      }
      const rawId = body.sceneId;
      if (typeof rawId === 'string' || typeof rawId === 'number') {
        if (String(rawId).trim()) out.sceneId = rawId;
      }
    }
    return out;
  };

  const buildApiOkSummary = (reqPath: string, body: unknown): string => {
    if (!body || typeof body !== 'object') return 'Tamamlandı';
    const obj = body as Record<string, unknown>;
    const parts: string[] = [];

    if (typeof obj.projectSlug === 'string' && obj.projectSlug.trim()) {
      studioLogger.updateSessionSnapshot({ projectSlug: obj.projectSlug.trim() });
    }
    if (Array.isArray(obj.scenes)) {
      parts.push(`${obj.scenes.length} sahne`);
      studioLogger.updateSessionSnapshot({ sceneCount: obj.scenes.length });
    } else if (Array.isArray(obj.syncedScenes)) {
      parts.push(`${obj.syncedScenes.length} sahne`);
      if (obj.syncedScenes.length > 0) {
        studioLogger.updateSessionSnapshot({ sceneCount: obj.syncedScenes.length });
      }
    } else if (Array.isArray(obj.segments)) {
      parts.push(`${obj.segments.length} segment`);
    } else if (Array.isArray(obj.candidates)) {
      parts.push(`${obj.candidates.length} aday`);
    } else if (Array.isArray(obj.alignments)) {
      parts.push(`${obj.alignments.length} eşleştirme`);
    } else if (Array.isArray(obj.subtitles)) {
      parts.push(`${obj.subtitles.length} altyazı`);
    } else if (Array.isArray(obj.chapters)) {
      parts.push(`${obj.chapters.length} başlık`);
    }

    if (typeof obj.renderedCount === 'number') {
      parts.push(`${obj.renderedCount} animasyon render`);
    }
    if (typeof obj.filledCount === 'number') {
      parts.push(`${obj.filledCount} sahne dolduruldu`);
    }
    if (typeof obj.updatedCount === 'number') {
      parts.push(`${obj.updatedCount} sahne güncellendi`);
    }
    if (typeof obj.backedUpAiImages === 'number' && obj.backedUpAiImages > 0) {
      parts.push(`${obj.backedUpAiImages} YZ görseli arşive yedeklendi`);
    }
    if (typeof obj.deletedFilesCount === 'number') {
      parts.push(`${obj.deletedFilesCount} dosya temizlendi`);
    }
    if (typeof obj.auditedCount === 'number') {
      parts.push(`${obj.auditedCount} sahne denetlendi`);
    }
    if (typeof obj.modelUsed === 'string' && obj.modelUsed.trim()) {
      parts.push(`model=${obj.modelUsed.trim()}`);
    }
    if (typeof obj.testedModel === 'string' && obj.testedModel.trim()) {
      parts.push(`model=${obj.testedModel.trim()}`);
    }
    if (obj.started === true && reqPath.includes('render-final')) {
      parts.push('final render başlatıldı');
    }
    if (obj.exists === false && reqPath.includes('load-timeline')) {
      parts.push('timeline.json henüz yok');
    }
    if (typeof obj.filename === 'string' && obj.filename.trim() && reqPath.includes('/stock/download')) {
      parts.push(obj.filename.trim());
    }

    return parts.length > 0 ? parts.join(' · ') : 'Tamamlandı';
  };

  app.use('/api', (req: Request, res: Response, next: express.NextFunction) => {
    const startMs = Date.now();
    const reqPath = req.originalUrl.split('?')[0] || req.path;
    const origJson = res.json.bind(res);

    res.json = ((payload: unknown) => {
      res.locals.__studioResponsePayload = payload;
      return origJson(payload);
    }) as Response['json'];

    res.on('finish', () => {
      if (res.locals.__studioLogged) return;
      const durationMs = Date.now() - startMs;
      const statusCode = res.statusCode;
      const payload = res.locals.__studioResponsePayload as Record<string, unknown> | undefined;
      const projectSlug = extractProjectSlugFromReq(req);
      const sceneInfo = extractSceneInfoFromReq(req);
      const category = `${req.method} ${reqPath}`;

      if (statusCode >= 500) {
        const errMsg =
          (payload && typeof payload.error === 'string' && payload.error) ||
          `Sunucu hatası (HTTP ${statusCode})`;
        studioLogger.error(category, errMsg, undefined, {
          statusCode,
          durationMs,
          ...(projectSlug ? { projectSlug } : {}),
          ...sceneInfo,
        });
        return;
      }

      if (statusCode >= 400) {
        // Ignore expected 404 probes on pending project media thumbnails
        if (statusCode === 404 && /^\/api\/projects\/[^/]+\/media\//.test(reqPath)) {
          return;
        }
        const warnMsg =
          (payload && typeof payload.error === 'string' && payload.error) ||
          `İstek reddedildi (HTTP ${statusCode})`;
        studioLogger.warn(category, warnMsg, {
          statusCode,
          durationMs,
          ...(projectSlug ? { projectSlug } : {}),
          ...sceneInfo,
        });
        return;
      }

      if (isSilentApiSuccessPath(req.method, reqPath)) {
        return;
      }

      const summary = buildApiOkSummary(reqPath, payload);
      studioLogger.apiOk(category, summary, durationMs, {
        ...(projectSlug ? { projectSlug } : {}),
        ...sceneInfo,
      });
    });

    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    const keyPool = resolveGeminiKeyPool();
    const geminiKeyCount = keyPool.length;
    const geminiConfigured = geminiKeyCount > 0;
    const hasDeepgramKey =
      Boolean(process.env.DEEPGRAM_API_KEY?.trim()) &&
      process.env.DEEPGRAM_API_KEY?.trim() !== 'MY_DEEPGRAM_API_KEY';
    res.json({
      ok: true,
      hasServerGeminiKey: geminiConfigured,
      geminiConfigured,
      geminiKeyCount,
      hasDeepgramKey,
    });
  });

  // Persistent channel & studio defaults (belgeselci/studio-defaults.json — gitignored)
  app.get('/api/studio-defaults', async (_req: Request, res: Response) => {
    try {
      const { defaults, hasPersistedFile } = await readStudioDefaults(STUDIO_DEFAULTS_FILE);
      res.json({
        ok: true,
        hasPersistedFile,
        defaults,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Stüdyo varsayılanları okunamadı.';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/studio-defaults', async (req: Request, res: Response) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        res.status(400).json({ error: 'Geçerli bir JSON nesnesi gönderilmelidir.' });
        return;
      }
      const nextDefaults = await updateStudioDefaults(STUDIO_DEFAULTS_FILE, body);
      res.json({
        ok: true,
        defaults: nextDefaults,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Stüdyo varsayılanları kaydedilemedi.';
      res.status(500).json({ error: msg });
    }
  });

  // 0a. Frontend -> CMD Terminal Client Log & Bug Reporting Endpoints
  app.post('/api/client-log', (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        level?: string;
        category?: string;
        message?: string;
        context?: Record<string, unknown>;
        stack?: string;
      };
      const rawLevel = String(body.level || 'info').trim().toLowerCase();
      const level: StudioLogLevel =
        rawLevel === 'error' || rawLevel === 'warn' || rawLevel === 'action' || rawLevel === 'info'
          ? rawLevel
          : 'info';
      const category = String(body.category || 'UI').trim().slice(0, 64) || 'UI';
      const message = String(body.message || '').trim();
      if (!message) {
        res.status(400).json({ ok: false, error: 'message alanı gereklidir.' });
        return;
      }
      const context =
        body.context && typeof body.context === 'object' && !Array.isArray(body.context)
          ? body.context
          : undefined;
      const stack = typeof body.stack === 'string' ? body.stack : undefined;

      if (context) {
        const ctxSlug = typeof context.projectSlug === 'string' ? context.projectSlug : undefined;
        const ctxScenes =
          typeof context.sceneCount === 'number' && Number.isFinite(context.sceneCount)
            ? context.sceneCount
            : undefined;
        if (ctxSlug || ctxScenes !== undefined) {
          studioLogger.updateSessionSnapshot({ projectSlug: ctxSlug, sceneCount: ctxScenes });
        }
      }

      if (level === 'error') {
        studioLogger.uiError(category, message, stack, context);
      } else if (level === 'warn') {
        studioLogger.warn(`UI:${category}`, message, context);
      } else {
        studioLogger.uiAction(category, message, context);
      }

      res.json({
        ok: true,
        errorCount: studioLogger.getUnreadErrorCount(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Client log kaydedilemedi.';
      res.status(500).json({ ok: false, error: msg });
    }
  });

  app.get('/api/logs/recent', (req: Request, res: Response) => {
    const format = String(req.query.format || 'json').trim().toLowerCase();
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.round(rawLimit)) : 200;
    const projectSlug = typeof req.query.projectSlug === 'string' ? req.query.projectSlug.trim() : undefined;
    const rawSceneCount = Number(req.query.sceneCount);
    const sceneCount =
      Number.isFinite(rawSceneCount) && rawSceneCount >= 0 ? Math.round(rawSceneCount) : undefined;
    const activeView = typeof req.query.activeView === 'string' ? req.query.activeView.trim() : undefined;
    const rawStep = Number(req.query.activeStep);
    const activeStep = Number.isFinite(rawStep) && rawStep > 0 ? Math.round(rawStep) : undefined;

    if (projectSlug || sceneCount !== undefined) {
      studioLogger.updateSessionSnapshot({ projectSlug, sceneCount });
    }

    if (format === 'markdown' || format === 'md') {
      const markdown = studioLogger.formatMarkdownReport({
        projectSlug,
        sceneCount,
        activeView,
        activeStep,
        recentLimit: Math.min(25, limit),
      });
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.send(markdown);
      return;
    }

    const entries = studioLogger.getRecentEntries(limit);
    const errors = studioLogger.getRecentErrors(50);
    res.json({
      ok: true,
      generatedAt: new Date().toISOString(),
      logFile: studioLogger.getTodayLogFileRelative(),
      errorCount: studioLogger.getUnreadErrorCount(),
      totalBuffered: entries.length,
      errors,
      entries,
    });
  });

  app.post('/api/logs/clear', (_req: Request, res: Response) => {
    const result = studioLogger.clearErrorCount();
    res.json({
      ok: true,
      ...result,
    });
  });

  // 0b. Test OpenAI-Compatible Custom LLM (Colab / Ollama / vLLM) & fetch installed models
  app.post('/api/llm/test-custom', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        baseUrl?: string;
        model?: string;
        apiKey?: string;
      };
      const rawUrl = String(body.baseUrl || req.header('x-custom-llm-base-url') || '').trim();
      const requestedModel = String(body.model || req.header('x-custom-llm-model') || '').trim();
      const apiKey = String(body.apiKey || req.header('x-custom-llm-api-key') || '').trim();

      if (!rawUrl) {
        res.status(400).json({ ok: false, error: 'Sunucu URL adresi boş olamaz.', models: [] });
        return;
      }

      const baseUrl = normalizeOpenAiBaseUrl(rawUrl);
      const authHeaders: Record<string, string> = {};
      if (apiKey) {
        authHeaders.Authorization = `Bearer ${apiKey}`;
      }

      const discoveredModels: string[] = [];
      let modelsEndpointUsed = '';

      // 1) Try standard OpenAI /v1/models
      try {
        const mRes = await fetch(`${baseUrl}/v1/models`, {
          method: 'GET',
          headers: authHeaders,
          signal: AbortSignal.timeout(15_000),
        });
        if (mRes.ok) {
          const mData = (await mRes.json()) as { data?: Array<{ id?: string; name?: string }> };
          if (Array.isArray(mData?.data)) {
            for (const item of mData.data) {
              const id = String(item?.id || item?.name || '').trim();
              if (id && !discoveredModels.includes(id)) discoveredModels.push(id);
            }
            modelsEndpointUsed = '/v1/models';
          }
        }
      } catch {
        // try Ollama /api/tags fallback next
      }

      // 2) Fallback to Ollama /api/tags if /v1/models returned nothing
      if (discoveredModels.length === 0) {
        try {
          const tRes = await fetch(`${baseUrl}/api/tags`, {
            method: 'GET',
            headers: authHeaders,
            signal: AbortSignal.timeout(15_000),
          });
          if (tRes.ok) {
            const tData = (await tRes.json()) as {
              models?: Array<{ name?: string; model?: string }>;
            };
            if (Array.isArray(tData?.models)) {
              for (const item of tData.models) {
                const name = String(item?.name || item?.model || '').trim();
                if (name && !discoveredModels.includes(name)) discoveredModels.push(name);
              }
              modelsEndpointUsed = '/api/tags';
            }
          }
        } catch {
          // continue — user might still have entered an explicit model name
        }
      }

      const targetModel = requestedModel || discoveredModels[0] || '';
      if (!targetModel) {
        res.status(502).json({
          ok: false,
          baseUrl,
          models: discoveredModels,
          error:
            'Sunucudan model listesi alınamadı ve model adı belirtilmedi. Sunucunun/Colab tünelinin açık olduğundan emin olun.',
        });
        return;
      }

      // 3) Live tiny "OK" chat completion test with latency measurement
      const t0 = Date.now();
      const chatResult = await callOpenAiCompatibleChat({
        baseUrl,
        model: targetModel,
        apiKey,
        systemInstruction: 'Sadece kısa tek kelime cevap ver.',
        userPrompt: 'Bağlantı testi: sadece OK yaz.',
        expectJson: false,
        temperature: 0.1,
        maxTokens: 64,
        timeoutMs: 60_000,
        label: 'test-custom-llm',
      });
      const latencyMs = Date.now() - t0;

      res.json({
        ok: true,
        baseUrl,
        models: discoveredModels,
        modelsEndpointUsed,
        testedModel: targetModel,
        reply: chatResult.text.slice(0, 120),
        latencyMs,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Özel LLM bağlantı testi başarısız oldu.';
      res.status(502).json({ ok: false, error: msg, models: [] });
    }
  });

  // 0c. Lightweight Colab / Ollama Tunnel Health Check (4.5s timeout, no LLM generation cost)
  app.post('/api/llm/check-colab', async (req: Request, res: Response) => {
    const t0 = Date.now();
    try {
      const body = (req.body || {}) as {
        url?: string;
        baseUrl?: string;
        model?: string;
        apiKey?: string;
      };
      const rawUrl = String(
        body.url || body.baseUrl || req.header('x-custom-llm-base-url') || ''
      ).trim();
      const requestedModel = String(body.model || req.header('x-custom-llm-model') || '').trim();
      const apiKey = String(body.apiKey || req.header('x-custom-llm-api-key') || '').trim();

      if (!rawUrl) {
        res.json({
          ok: false,
          url: '',
          models: [],
          error: 'Colab / LLM sunucu URL adresi girilmemiş.',
        });
        return;
      }

      const baseUrl = normalizeOpenAiBaseUrl(rawUrl);
      if (!/^https?:\/\/[^/\s]+/i.test(baseUrl)) {
        res.json({
          ok: false,
          url: baseUrl,
          models: [],
          error: 'Geçersiz Colab URL formatı (https://xxxx.trycloudflare.com şeklinde olmalı).',
        });
        return;
      }

      const authHeaders: Record<string, string> = {};
      if (apiKey) {
        authHeaders.Authorization = `Bearer ${apiKey}`;
      }

      const probeTimeoutMs = 4500;
      const probeOpenAiModels = async (): Promise<string[]> => {
        const mRes = await fetch(`${baseUrl}/v1/models`, {
          method: 'GET',
          headers: authHeaders,
          signal: AbortSignal.timeout(probeTimeoutMs),
        });
        if (!mRes.ok) {
          throw new Error(`HTTP ${mRes.status}`);
        }
        const mData = (await mRes.json()) as { data?: Array<{ id?: string; name?: string }> };
        const list: string[] = [];
        if (Array.isArray(mData?.data)) {
          for (const item of mData.data) {
            const id = String(item?.id || item?.name || '').trim();
            if (id && !list.includes(id)) list.push(id);
          }
        }
        return list;
      };

      const probeOllamaTags = async (): Promise<string[]> => {
        const tRes = await fetch(`${baseUrl}/api/tags`, {
          method: 'GET',
          headers: authHeaders,
          signal: AbortSignal.timeout(probeTimeoutMs),
        });
        if (!tRes.ok) {
          throw new Error(`HTTP ${tRes.status}`);
        }
        const tData = (await tRes.json()) as {
          models?: Array<{ name?: string; model?: string }>;
        };
        const list: string[] = [];
        if (Array.isArray(tData?.models)) {
          for (const item of tData.models) {
            const name = String(item?.name || item?.model || '').trim();
            if (name && !list.includes(name)) list.push(name);
          }
        }
        return list;
      };

      const [openAiRes, ollamaRes] = await Promise.allSettled([
        probeOpenAiModels(),
        probeOllamaTags(),
      ]);

      const discoveredModels: string[] = [];
      let reachable = false;
      if (openAiRes.status === 'fulfilled') {
        reachable = true;
        for (const m of openAiRes.value) {
          if (!discoveredModels.includes(m)) discoveredModels.push(m);
        }
      }
      if (ollamaRes.status === 'fulfilled') {
        reachable = true;
        for (const m of ollamaRes.value) {
          if (!discoveredModels.includes(m)) discoveredModels.push(m);
        }
      }

      const latencyMs = Date.now() - t0;

      if (reachable) {
        const resolvedModel = requestedModel || discoveredModels[0] || undefined;
        res.json({
          ok: true,
          url: baseUrl,
          ...(resolvedModel ? { model: resolvedModel } : {}),
          models: discoveredModels,
          latencyMs,
        });
        return;
      }

      const firstErr =
        (openAiRes.status === 'rejected' && openAiRes.reason instanceof Error
          ? openAiRes.reason.message
          : '') ||
        (ollamaRes.status === 'rejected' && ollamaRes.reason instanceof Error
          ? ollamaRes.reason.message
          : '');
      const isTimeout = /timeout|aborted/i.test(firstErr);
      res.json({
        ok: false,
        url: baseUrl,
        models: [],
        latencyMs,
        error: isTimeout
          ? 'Colab tüneli 4.5 saniye içinde yanıt vermedi (Colab oturumu kapanmış veya duraklamış olabilir).'
          : `Colab sunucusuna ulaşılamadı (${firstErr || 'bağlantı reddedildi / tünel kapalı'}).`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Colab bağlantı kontrolü başarısız oldu.';
      res.json({
        ok: false,
        url: '',
        models: [],
        latencyMs: Date.now() - t0,
        error: msg,
      });
    }
  });

  // 1. Transcribe a 5-minute 16kHz mono WAV audio chunk via Deepgram Pre-Recorded Audio API
  app.post('/api/transcribe-chunk', async (req: Request, res: Response) => {
    try {
      let wavBuffer: Buffer | null = null;
      let chunkOffsetSec = 0;
      let chunkDurationSec = 300;
      let requestedModel = 'nova-3';
      let bodyDeepgramKey: string | undefined;

      if (Buffer.isBuffer(req.body)) {
        wavBuffer = req.body;
        const parsedOffset = Number(req.header('x-chunk-offset') ?? req.query.chunkOffsetSec ?? 0);
        chunkOffsetSec = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

        const parsedDur = Number(req.header('x-chunk-duration') ?? req.query.chunkDurationSec ?? 300);
        chunkDurationSec = Number.isFinite(parsedDur) && parsedDur > 0 ? parsedDur : 300;

        requestedModel = (
          req.header('x-deepgram-model') ||
          String(req.query.deepgramModel || '')
        ).trim();
      } else {
        const body = (req.body || {}) as {
          audioBase64?: string;
          chunkOffsetSec?: number;
          chunkDurationSec?: number;
          deepgramModel?: string;
          deepgramApiKey?: string;
        };
        if (typeof body.audioBase64 === 'string' && body.audioBase64.trim()) {
          wavBuffer = Buffer.from(body.audioBase64, 'base64');
        }
        const parsedOffset = Number(body.chunkOffsetSec ?? 0);
        chunkOffsetSec = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

        const parsedDur = Number(body.chunkDurationSec ?? 300);
        chunkDurationSec = Number.isFinite(parsedDur) && parsedDur > 0 ? parsedDur : 300;

        requestedModel = typeof body.deepgramModel === 'string' ? body.deepgramModel.trim() : '';
        bodyDeepgramKey = body.deepgramApiKey;
      }

      const deepgramApiKey = resolveDeepgramKey(req, bodyDeepgramKey);
      if (!deepgramApiKey) {
        res.status(400).json({
          error:
            "Otomatik transkript için Ayarlar'dan Deepgram API anahtarınızı (console.deepgram.com) girin veya Adım 1'de hazır .srt dosyanızı yükleyin.",
        });
        return;
      }

      if (!wavBuffer || wavBuffer.length === 0) {
        res.status(400).json({ error: 'Ses parçası verisi boş veya eksik.' });
        return;
      }

      const deepgramModel = ALLOWED_DEEPGRAM_MODELS.has(requestedModel)
        ? requestedModel
        : 'nova-3';

      const listenUrl =
        `${DEEPGRAM_LISTEN_BASE_URL}?model=${encodeURIComponent(deepgramModel)}` +
        '&language=tr&smart_format=true&punctuate=true&utterances=true&paragraphs=true';

      // Shrink ~5.7MB WAV chunk down to ~600KB OGG Opus before uploading to Deepgram
      // to eliminate 408 Request Upload Timeouts on slower or congested links.
      const { buffer: uploadBuffer, contentType: uploadContentType } =
        await compressWavToOggOpus(wavBuffer);

      let dgRes: globalThis.Response | null = null;
      let lastFetchErr: unknown = null;
      const serverRetryDelaysMs = [2000, 4000];

      for (let attempt = 0; attempt <= serverRetryDelaysMs.length; attempt++) {
        try {
          const candidateRes = await fetch(listenUrl, {
            method: 'POST',
            headers: {
              Authorization: `Token ${deepgramApiKey}`,
              'Content-Type': uploadContentType,
              'Content-Length': String(uploadBuffer.byteLength),
            },
            body: new Uint8Array(uploadBuffer),
            signal: AbortSignal.timeout(90_000),
          });

          if (
            RETRYABLE_DEEPGRAM_STATUSES.has(candidateRes.status) &&
            attempt < serverRetryDelaysMs.length
          ) {
            await candidateRes.text().catch(() => '');
            console.warn(
              `[/api/transcribe-chunk] Deepgram transient status ${candidateRes.status}, retrying in ${serverRetryDelaysMs[attempt]}ms...`
            );
            await sleepMs(serverRetryDelaysMs[attempt]);
            continue;
          }

          dgRes = candidateRes;
          break;
        } catch (fetchErr) {
          lastFetchErr = fetchErr;
          if (attempt < serverRetryDelaysMs.length) {
            console.warn(
              `[/api/transcribe-chunk] Deepgram network/timeout error, retrying in ${serverRetryDelaysMs[attempt]}ms...`
            );
            await sleepMs(serverRetryDelaysMs[attempt]);
            continue;
          }
          throw fetchErr;
        }
      }

      if (!dgRes) {
        throw lastFetchErr || new Error('Deepgram bağlantısı kurulamadı.');
      }

      if (dgRes.status === 429) {
        const retryAfterSec = parseRetryAfterSec(dgRes.headers.get('retry-after'));
        res.status(429).json({
          error: `Deepgram hız sınırına ulaşıldı (429). ${retryAfterSec} saniye sonra otomatik yeniden denenecek.`,
          retryAfterSec,
          retryable: true,
          upstreamStatus: 429,
        });
        return;
      }

      if (!dgRes.ok) {
        const rawErrText = await dgRes.text().catch(() => '');
        let upstreamMsg = rawErrText.trim();
        try {
          const parsedErr = JSON.parse(rawErrText) as {
            err_msg?: string;
            message?: string;
            error?: string | { message?: string };
          };
          upstreamMsg =
            parsedErr?.err_msg ||
            parsedErr?.message ||
            (typeof parsedErr?.error === 'string' ? parsedErr.error : parsedErr?.error?.message) ||
            upstreamMsg;
        } catch {
          // keep plain text
        }

        const upstreamStatus = dgRes.status;
        // CRITICAL: Map nginx-intercepted 403/502/503/504 and transient 408/499/500 to safe JSON statuses
        if (upstreamStatus === 401 || upstreamStatus === 403) {
          res.status(401).json({
            error: 'Deepgram API anahtarı geçersiz veya yetkisiz.',
            upstreamStatus,
            retryable: false,
          });
          return;
        }
        if (RETRYABLE_DEEPGRAM_STATUSES.has(upstreamStatus)) {
          const retryAfterSec =
            upstreamStatus === 408 || upstreamStatus === 499
              ? 6
              : parseRetryAfterSec(dgRes.headers.get('retry-after'));
          const statusMsg =
            upstreamStatus === 408 || upstreamStatus === 499
              ? `Deepgram yükleme zaman aşımına uğradı (${upstreamStatus}). Kısa beklemenin ardından otomatik yeniden denenecek.`
              : `Deepgram sunucusu geçici olarak yoğun (${upstreamStatus}). Kısa beklemenin ardından otomatik yeniden denenecek.`;
          res.status(429).json({
            error: statusMsg,
            retryAfterSec,
            retryable: true,
            upstreamStatus,
          });
          return;
        }

        const safeStatus = upstreamStatus >= 400 && upstreamStatus < 500 ? upstreamStatus : 500;
        res.status(safeStatus).json({
          error: upstreamMsg
            ? `Deepgram hatası (${upstreamStatus}): ${upstreamMsg}`
            : `Deepgram isteği başarısız oldu (${upstreamStatus}).`,
          upstreamStatus,
          retryable: false,
        });
        return;
      }

      const dgData = (await dgRes.json()) as DeepgramListenResponse;
      const relativeSegments = extractDeepgramRelativeSegments(dgData);
      const maxChunkEndSec = chunkOffsetSec + chunkDurationSec + 0.5;
      const segments: Array<{
        startSec: number;
        endSec: number;
        text: string;
        words?: RawRelativeWord[];
      }> = [];

      for (const seg of relativeSegments) {
        const text = seg.text.trim();
        if (!text) continue;

        const clampedStart = Math.max(
          chunkOffsetSec,
          Math.min(maxChunkEndSec, seg.start + chunkOffsetSec)
        );
        const clampedEnd = Math.min(maxChunkEndSec, seg.end + chunkOffsetSec);

        const startSec = Number(clampedStart.toFixed(2));
        const endSec = Number(clampedEnd.toFixed(2));

        if (endSec <= startSec) continue;

        const offsetWords: RawRelativeWord[] = [];
        if (Array.isArray(seg.words) && seg.words.length > 0) {
          for (const w of seg.words) {
            const wStartRaw = Math.max(
              chunkOffsetSec,
              Math.min(maxChunkEndSec, w.start + chunkOffsetSec)
            );
            const wEndRaw = Math.min(maxChunkEndSec, Math.max(wStartRaw + 0.04, w.end + chunkOffsetSec));
            const wStart = Number(wStartRaw.toFixed(3));
            const wEnd = Number(Math.max(wStart + 0.04, wEndRaw).toFixed(3));
            offsetWords.push({
              word: w.word,
              ...(w.punctuated_word ? { punctuated_word: w.punctuated_word } : {}),
              start: wStart,
              end: wEnd,
            });
          }
        }

        segments.push({
          startSec,
          endSec,
          text,
          ...(offsetWords.length > 0 ? { words: offsetWords } : {}),
        });
      }

      segments.sort((a, b) => a.startSec - b.startSec);
      res.json({ segments });
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : 'Deepgram isteği sırasında beklenmeyen bir ağ hatası oluştu.';
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/transcribe-chunk', errMsg, err);
      res.status(429).json({
        error: `Deepgram bağlantısı geçici olarak kesildi. Otomatik yeniden denenecek. (${errMsg})`,
        retryAfterSec: 10,
        retryable: true,
      });
    }
  });

  // 2. Strict Sequential Image-to-Transcript Alignment
  app.post('/api/align-images', async (req: Request, res: Response) => {
    try {
      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      if (!hasActiveLlmBackend(keyPool, llmConfig)) {
        res.status(401).json({
          error:
            'Aktif LLM sağlayıcısı bulunamadı. Ayarlar penceresinden Gemini API anahtarı girin veya Colab / Özel Sunucu adresini yapılandırın.',
        });
        return;
      }

      const {
        transcriptSegments = [],
        images = [],
        timingPlan = [],
        totalAudioDuration = 0,
        model = 'gemini-4-hydrogen',
      } = req.body as {
        transcriptSegments?: Array<{ startSec: number; endSec: number; text: string }>;
        images?: Array<{ orderNumber: number; filename: string; cleanTitle: string }>;
        timingPlan?: Array<{
          orderNumber: number;
          title: string;
          startSec: number;
          endSec: number;
          durationSec: number;
        }>;
        totalAudioDuration?: number;
        model?: string;
      };

      if (!Array.isArray(images) || images.length === 0) {
        res.status(400).json({ error: 'Eşleştirilecek görsel listesi boş.' });
        return;
      }

      const totalDur = Math.max(2, Number(totalAudioDuration) || 60);

      const indexedTranscript: IndexedSegmentAnchor[] = transcriptSegments.map((s, idx) => ({
        segIdx: idx,
        startSec: Number(Math.max(0, Number(s.startSec) || 0).toFixed(2)),
        endSec: Number(Math.max(0.05, Number(s.endSec) || 0).toFixed(2)),
        text: String(s.text || '').trim(),
      }));
      const useCompactTranscript = indexedTranscript.length > 200 || images.length > 40;
      const transcriptText = formatIndexedSegmentsForPrompt(
        indexedTranscript,
        useCompactTranscript
      );
      const maxSegIdx = Math.max(0, indexedTranscript.length - 1);

      const validTimingPlan = Array.isArray(timingPlan)
        ? timingPlan.filter(
            (t) =>
              t &&
              Number.isFinite(Number(t.orderNumber)) &&
              Number.isFinite(Number(t.startSec)) &&
              Number.isFinite(Number(t.endSec))
          )
        : [];

      // Number-first lookup map: image orderNumber is the primary key regardless of title typos/missing words
      const planByOrder = new Map<
        number,
        { orderNumber: number; title: string; startSec: number; endSec: number; durationSec: number }
      >();
      for (const t of validTimingPlan) {
        const num = Number(t.orderNumber);
        if (!planByOrder.has(num)) {
          planByOrder.set(num, {
            orderNumber: num,
            title: String(t.title || ''),
            startSec: Number(t.startSec),
            endSec: Number(t.endSec),
            durationSec: Number(t.durationSec),
          });
        }
      }

      const imageListText = images
        .map((img, idx) => {
          const matchedPlan = planByOrder.get(Number(img.orderNumber));
          const lockTag = matchedPlan
            ? ` | [NUMARA EŞLEŞMESİ KESİN #${matchedPlan.orderNumber} => startSec=${matchedPlan.startSec.toFixed(2)}s]`
            : '';
          return `${idx + 1}. Görsel #${img.orderNumber} | ${img.filename} | Konu: ${img.cleanTitle}${lockTag}`;
        })
        .join('\n');

      const timingPlanBlock =
        validTimingPlan.length > 0
          ? `\nKULLANICI SÜRE PLANI (.TXT — ÖNCELİKLİ VE KESİN REFERANS):\n` +
            `KRİTİK KURAL (NUMARA ÖNCELİĞİ): Görselleri eşleştirirken İLK ÖNCE GÖRSEL NUMARASINA (#1, #2, #3...) bak!\n` +
            validTimingPlan
              .map(
                (t) =>
                  `- Plan #${t.orderNumber} | ${t.title} | ${formatMMSS(Number(t.startSec))}-${formatMMSS(Number(t.endSec))} (${Number(t.startSec).toFixed(1)}s)`
              )
              .join('\n') +
            '\n'
          : '';

      const prompt = `Sen ödüllü bir Türkçe belgesel kurgu yönetmenisin.
Aşağıda bir belgeselin baştan sona 0-tabanlı numaralı transkripti ([SEG #0] .. [SEG #${maxSegIdx}], toplam süre: ${totalDur.toFixed(1)} sn) ve sayısal sıraya dizilmiş ${images.length} adet görselin listesi var.

Görevin: Her görseli, ${validTimingPlan.length > 0 ? 'İLK ÖNCE GÖRSEL NUMARASINA (#1, #2, #3...) bakarak SÜRE PLANI (.TXT) zamanlarına sabitlemek; numarası planda olmayan görselleri ise ' : ''}anlatıcının o görselin konusundan bahsetmeye BAŞLADIĞI tam transkript segment numarasına (startSegIdx: 0..${maxSegIdx}) sıfır-kayma ile çapalamak.

KESİN KURALLAR (SIFIR-KAYMA KİLİDİ):
- Görsellerin sırası ASLA değişmez (index 0'dan ${images.length - 1}'e kadar birebir aynı sıra).
- İlk görsel (index 0) KESİNLİKLE startSegIdx = 0 (0.0 sn) olarak başlamalıdır.
- Her görsel i'nin startSegIdx değeri bir önceki görsel i-1'den KESİNLİKLE büyük olmalıdır (startSegIdx[i] > startSegIdx[i-1]).
- Tüm startSegIdx değerleri 0 ile ${maxSegIdx} arasında geçerli bir [SEG #N] tam sayısı olmalıdır.
- Görselleri asla transkriptin başına veya sonuna yığma; tüm belgesele konu akışına göre dengeli yay.
- Her görsel için seçtiğin startSegIdx satırından kısa bir Türkçe alıntı (matchedExcerpt, maks. 120 karakter) yaz.
${timingPlanBlock}
GÖRSEL LİSTESİ (${images.length} adet):
${imageListText}

NUMARALI TRANSKRİPT ([SEG #0] .. [SEG #${maxSegIdx}]):
${transcriptText || '(Transkript metni boş; süre planına göre veya toplam süreye eşit dağıt.)'}

Tam olarak ${images.length} elemanlı JSON dizisi döndür.`;

      const { response, modelUsed } = await generateContentWithKeyAndModelFailover({
        keyPool,
        requestedModel: model,
        contents: prompt,
        label: 'align-images',
        prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
        llmConfig,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                index: {
                  type: Type.INTEGER,
                  description: '0-based index matching the input image list order.',
                },
                filename: {
                  type: Type.STRING,
                  description: 'Exact filename from input list.',
                },
                startSegIdx: {
                  type: Type.INTEGER,
                  description: `Exact 0-based [SEG #N] index (0..${maxSegIdx}) where this image begins.`,
                },
                startSec: {
                  type: Type.NUMBER,
                  description: 'Optional fallback start timestamp in seconds.',
                },
                matchedExcerpt: {
                  type: Type.STRING,
                  description: 'Short matched Turkish transcript excerpt at startSegIdx.',
                },
              },
              required: ['index', 'startSegIdx', 'matchedExcerpt'],
            },
          },
        },
      });

      const aiAlignments = parseJsonArrayFromLlmResponse<{
        index?: number;
        filename?: string;
        startSegIdx?: number;
        startSec?: number;
        matchedExcerpt?: string;
      }>(response.text ?? '[]');
      const finalAlignments = anchorAlignmentsBySegmentIndex(
        images,
        transcriptSegments,
        aiAlignments,
        planByOrder,
        totalDur
      );

      res.json({ alignments: finalAlignments, modelUsed });
    } catch (err) {
      const parsedErr = parseErrorStatus(err);
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/align-images', parsedErr.message, err, {
        statusCode: parsedErr.httpStatus,
        code: parsedErr.code,
      });
      res.status(parsedErr.httpStatus).json({
        error: parsedErr.message,
        code: parsedErr.code,
        upstreamStatus: parsedErr.upstreamStatus,
        retryable: parsedErr.retryable,
      });
    }
  });

  // 3. Shared Scene Plan Window Engine (used by both /api/generate-scene-plan and /api/regenerate-scene-range)
  type SceneMediaTypeServer =
    | 'motion_graphic'
    | 'ai_video'
    | 'stock_video'
    | 'ai_image'
    | 'stock_image';
  type CameraMotionServer =
    | 'zoom_in'
    | 'zoom_out'
    | 'pan_left'
    | 'pan_right'
    | 'tilt_up'
    | 'tilt_down'
    | 'pan_zoom_diag';
  type MotionTemplateServer =
    | 'highlighter_doc'
    | 'data_chart'
    | 'timeline_bar'
    | 'route_map'
    | 'cinematic_scene'
    | 'annotated_photo'
    | 'parallax_stage'
    | 'split_compare'
    | 'living_photo'
    | 'custom_html';

  interface StudioFlowRequestInput {
    sceneRatios?: Partial<Record<SceneMediaTypeServer, number>>;
    customHtmlRatioPct?: number;
    enforceHookDynamicWindow?: boolean;
    hookDynamicWindowSec?: number;
    maxStaticImageSec?: number;
    maxConsecutiveStatic?: number;
  }

  const extractCleanHtmlFromLlmText = (rawText: string): string => {
    let text = String(rawText || '').trim();
    const fenced = text.match(/```(?:html)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
      text = fenced[1].trim();
    }
    const doctypeIdx = text.search(/<!doctype\s+html/i);
    if (doctypeIdx > 0) {
      text = text.slice(doctypeIdx).trim();
    } else {
      const htmlIdx = text.search(/<html[\s>]/i);
      if (htmlIdx > 0) {
        text = text.slice(htmlIdx).trim();
      }
    }
    return text;
  };

  const generateCustomMotionHtmlWithLlm = async (params: {
    req: Request;
    keyPool: string[];
    llmConfig: ResolvedLlmRequestConfig;
    requestedModel: string;
    title: string;
    era?: string;
    transcriptExcerpt?: string;
    durationSec?: number;
    visualPrompt?: string;
    hasSceneImage?: boolean;
    label: string;
  }): Promise<{ html: string; modelUsed: string; usesSceneImage: boolean }> => {
    const dur = Math.max(2, Math.min(60, Number(params.durationSec) || 8));
    const systemInstruction = `Sen ödüllü bir belgesel motion-graphics yönetmeni ve HTML/SVG/Canvas geliştiricisisin.
Görevin: Verilen Türkçe belgesel sahnesi için TEK DOSYA, %100 OFFLINE, 1920x1080 piksel, deterministik 30fps sinematik belgesel animasyonu (HTML5 + CSS + inline SVG/Canvas + vanilla JS) üretmektir.

ZORUNLU TEKNİK SÖZLEŞME (KESİN):
1. Dış kaynak YASAK: Harici font, CDN, script veya internet URL'si kullanma. Yalnızca yerel güvenli font yığını kullan (Georgia, "Times New Roman", "Segoe UI", Arial, Consolas).
2. Sabit 1920x1080 sahne: html, body { width: 1920px; height: 1080px; margin: 0; overflow: hidden; background: #060910; }
3. DETERMINİSTİK ZAMAN SÖZLEŞMESİ:
   - Mutlaka global \`window.setTime = function(t, duration) { ... }\` tanımla!
   - \`t\` (saniye, 0..duration) ve \`duration\` değerine göre TÜM görsel/CSS/SVG/Canvas durumunu saf fonksiyon olarak hesapla.
   - \`requestAnimationFrame\`, \`setInterval\`, \`setTimeout\`, \`Math.random()\` veya CSS \`@keyframes\` ASLA kullanma (ekstra parçacık gerekirse sabit seed'li deterministik LCG veya \`window.CinemaActors.createRng(seed)\` kullan).
   - Sayfa yüklendiğinde \`window.setTime(0, ${dur.toFixed(1)})\` çağır.
4. GÖRSEL YER TUTUCUSU (\`{{SCENE_IMAGE}}\`):
   - Arka plan fotoğrafı olarak \`<img id="sceneBgImg" src="{{SCENE_IMAGE}}" alt="" />\` ekle ve JS/CSS ile \`naturalWidth > 0\` değilse veya boşsa gizleyip şık prosedürel koyu belgesel manzara/arka plan göster; ASLA kırık resim ikonu çıkmasın!
   - Görsel varsa 2.5D yavaş Ken Burns / paralaks hareketi ve sinematik atmosferik ışık katmanı uygula.
5. HAZIR SİNEMATİK AKTÖR KÜTÜPHANESİ (\`window.CinemaActors\` — RENDER SIRASINDA OTOMATİK ENJEKTE EDİLİR!):
   - İnsan, kuş, gemi, uçak, hayvan, ateş, yükselen antik yapı veya atmosfer gereken sahnelerde ASLA basit çöp-adam veya ilkel çizim yapma; doğrudan tam ekran bir \`<canvas id="actorCanvas" width="1920" height="1080">\` üzerinde hazır \`window.CinemaActors\` fonksiyonlarını \`window.setTime(t, duration)\` içinde çağır (çağırmadan önce \`if (window.CinemaActors)\` kontrolü yap ve her kare başında \`ctx.clearRect(0, 0, 1920, 1080)\` çağır!):
     * \`CinemaActors.drawBirdFlock(ctx, t, { count, y, direction, scale, speed, color, soaring })\` — Kanat çırpan kuş sürüsü (\`y\`: 0..1 oran veya px, \`direction\`: 1|-1, \`soaring\`: true|false).
     * \`CinemaActors.drawSoaringVultures(ctx, t, { count, y, scale, speed, color })\` — (\`type: "vultures"\`) Gökyüzünde geniş kanat açıklığı ve ayrık kanat ucu tüyleriyle görkemli termal daireler çizerek süzülen iri akbabalar.
     * \`CinemaActors.drawRunningDeer(ctx, t, { count, y, direction, scale, speed, color })\` — (\`type: "deer"\`) Bozkır/ufuk hattında zarif adım ve sıçrama döngüsüyle koşan sıcak altın-kahve yabani ceylan/geyik sürüsü + hafif toz izi.
     * \`CinemaActors.drawFallingWheat(ctx, t, { stalkCount, grainCount, scale, speed, wind })\` — (\`type: "wheat"\`) Alt kenarda rüzgârda dalgalanan altın buğday başakları ve ekran boyunca süzülerek düşen parlak buğday taneleri/tohumları.
     * \`CinemaActors.drawWalkingCaravan(ctx, t, { count, y, direction, scale, speed, color, withTorch })\` — Eklemli yürüyen insan/kaşif/kervan silüetleri (pelerin, asa, yer gölgesi, toz).
     * \`CinemaActors.drawSailingShip(ctx, t, { style, y, x, direction, scale, speed, color })\` — Dalgada salınan gemi (\`style\`: 'ancient_galley' | 'tall_ship' | 'modern_vessel'), şişen yelken/duman, deniz dalgaları, köpük izi ve su yansıması.
     * \`CinemaActors.drawAircraftRoute(ctx, t, { style, y, direction, scale, speed, duration, clouds })\` — Uçak silüeti (\`style\`: 'propeller' | 'jet'), kıvrımlı animasyonlu rota + kontreyl izi ve bulutlar.
     * \`CinemaActors.drawRunningAnimals(ctx, t, { species, count, y, direction, scale, speed, color })\` — Koşan hayvan sürüsü (\`species\`: 'gazelle' | 'horse' | 'wolf' | 'bull') ve ayaklardan kalkan toz.
     * \`CinemaActors.drawTorchFireAndEmbers(ctx, t, { x, y, count, scale, wind, intensity, emberCount, style })\` — Titreyen çok katmanlı meşale / kamp ateşi alevi (\`style\`: 'torch' | 'campfire' | 'embers_only'), radyal ışık titremesi ve rüzgârda yükselen közler.
     * \`CinemaActors.drawMonumentRise(ctx, t, { style, x, y, scale, duration, startTime, color })\` — Yerden toz bulutu ve altın kenar ışığıyla yükselen antik yapı (\`style\`: 'pillars' | 'pyramid' | 'ziggurat' | 'city').
     * \`CinemaActors.drawAtmosphereLayer(ctx, t, { mode, intensity, speed, y, color })\` — Atmosfer katmanı (\`mode\`: 'god_rays' | 'clouds' | 'mist' | 'water_shimmer' | 'starfall').
     * \`CinemaActors.drawGuide(ctx, t, duration, { waypoints: [{ x, y, startFrac, endFrac }] })\` — TED-Ed/Vox estetiğinde elinde ince altın işaret çubuğuyla yürüyüp detay gösteren minik belgesel profesörü/rehberi. YALNIZCA bilimsel, arkeolojik veya eğitici/açıklayıcı inceleme sahnelerinde kullan (duygusal/dramatik/karanlık sahnelerde ASLA kullanma!). Fotoğraf üzerindeki nesneleri spotlight + altın okla göstermek için öncelikle yerleşik \`annotated_photo\` şablonu (Vision koordinatlı + opsiyonel profesör/rehber) tercih edilebilir.
     * \`CinemaActors.renderActorList(ctx, t, actorsArray, 1920, 1080, duration)\` — Birden fazla aktörü JSON dizisiyle tek çağrıda sırayla çizer.
   - \`{{SCENE_IMAGE}}\` arka planı + 2.5D paralaks + sahnenin SOMUT fiziksel konusuyla %100 örtüşüyorsa en fazla 1–3 uygun \`window.CinemaActors\` katmanı + zarif Türkçe belgesel tipografi/rozetini harmanlayarak sinematik koreografi kur.
6. KESİN YASAKLAR (İHLAL EDİLEMEZ!):
   - YASAK 1 — TEKNİK / DEBUG ZAMAN SAYACI VE PROGRESS BAR KESİNLİKLE YASAK:
     Ekrana ASLA \`"SAHNE ZAMANI"\`, \`"SAHNE AKIŞI"\`, \`"ZAMAN ÇİZELGESİ"\`, \`"10.4s / 15.9s"\`, \`"00:11 / 00:20"\` gibi teknik süre sayaçları, debug HUD'ları veya zaman ilerleme çubukları (progress bar) KOYMA! İzleyici gerçek bir sinema belgeseli izliyor, kurgu programı arayüzü değil.
   - YASAK 2 — POWERPOINT "BELGESEL ANLATIMI" / TAM KONUŞMA METNİ KUTUSU KESİNLİKLE YASAK:
     \`"BELGESEL ANLATIMI"\` başlıklı alt kutular veya anlatıcının cümlelerini uzun paragraf halinde ekrana tekrar yazmak KESİNLİKLE YASAK! Ekranda YALNIZCA **kısa anahtar başlık, tarih, konum, sayısal veri veya şematik diyagram etiketleri (en fazla 3–6 kelimelik vurucu noktalar)** yer alabilir.
   - YASAK 3 — ALAKASIZ \`CinemaActors\` AKTÖRÜ EKLEME KESİNLİKLE YASAK:
     Sırf belgesel genel olarak Göbeklitepe veya antik çağ hakkında diye her sahneye rastgele **T-sütunu (\`monument_rise\`), antik mimari veya meşale (\`torch_fire\`)** EKLEME! Örneğin kafatası/arkeolojik bulgu, DNA, psikoloji, laboratuvar veya iç mekân sahnesinde T-sütunu ya da meşale çizmek KESİNLİKLE YASAK! Bir \`CinemaActors\` aktörü YALNIZCA o sahnenin SOMUT fiziksel konusuyla %100 örtüşüyorsa kullanılabilir; örtüşmüyorsa hiç aktör ekleme (yalnızca hafif atmosferik ışık veya konuya özgü şematik SVG kullan).
   - YASAK 4 — DÖNEM VE UYGARLIK TUTARLILIĞI (HİTİT / ASUR / ROMA / MODERN CİLTÇİ YASAĞI):
     Belgeselin ana dönemine (örn. M.Ö. 9600 Neolitik Göbeklitepe) aykırı **farklı uygarlık veya dönem** etiketleri, rozetleri ya da çizimleri (Hitit Dönemi, Asur, Babil, Roma, Bizans, modern kitap ciltçisi/atölye) — sahne anlatımı açıkça o dönemi karşılaştırmıyorsa — KESİNLİKLE YASAKTIR! Her etiket ve görsel motif yalnızca sahnenin kendi dönemine ve coğrafyasına %100 sadık olmalıdır.
   - YASAK 5 — ALT %18 ALTYAZI KORUMA BÖLGESİ & GERÇEK İNSANLARIN ARASINA VEKTÖR PİYON YASAĞI:
     * Ekranın en alt %18'lik (y > 885px) Kinetik Altyazı bandına ASLA metin kutusu, başlık veya etiket yerleştirme!
     * Gerçek insanların bulunduğu fotoğraf sahnelerinde (\`{{SCENE_IMAGE}}\` üzerinde) insanların ayakları arasına küçük gri vektörel piyon, çöp-adam veya \`walking_caravan\` silüet figürleri ASLA çizme!
     * Yakın plan kabartma/taş/heykel, mimari/ibadethane iç mekânı veya kapanış/teşekkür sahnelerinde gökyüzü kuşu / akbaba (\`vultures\`, \`bird_flock\`) ASLA çizme!
7. %100 EKSİKSİZ TÜRKÇE KARAKTER, RAKAMLA SAYI & SİNEMATİK KALİTE:
   - Ekrandaki TÜM görünür metin, başlık, etiket, açıklama ve diyagram yazıları **%100 eksiksiz Türkçe karakterli (\`ı, İ, ş, Ş, ğ, Ğ, ç, Ç, ö, Ö, ü, Ü\`)** ve eksiksiz hecelenmiş yazılır (\`SESİN ALALIR\` gibi harf düşmesi veya \`Kirk Uc\`, \`Tesekkur\` gibi Türkçe karakter atlaması KESİNLİKLE YASAK!).
   - Başlık, etiket ve infografiklerdeki tüm sayılar **rakamla (\`43\`, \`12\`, \`300.000\`, \`160\`)** yazılır; yazıyla sayı (\`Kırk Üç\`, \`On İki\`) kullanma!
   - Jenerik \`"Sahne 4"\` / \`"Scene 9"\` veya \`"Belgesel Kapanışı ve Teşekkür"\` gibi meta sahne başlıklarını ekrana ASLA yazma; başlık jenerikse yalnızca görsel/diyagram göster.
   - Zengin görsel katmanlar (sıcak kehribar #D99B26 / altın #F6CB6E vurgular, buzlu cam kartlar, ince vinyet) kur; metin kutuları merkez görseli ve aktörleri kapatmasın.
8. ÇIKTI FORMATI: Yalnızca \`<!DOCTYPE html>\` ile başlayıp \`</html>\` ile biten saf HTML kodunu döndür; açıklama metni yazma.`;

    const prompt = `SAHNE BİLGİLERİ:
- Başlık: ${params.title}
- Dönem / Bağlam: ${params.era || 'Tarihsel Belgesel'}
- Süre: ${dur.toFixed(1)} saniye
- Türkçe Anlatım Metni: ${truncateAtCleanBoundary(params.transcriptExcerpt || params.title, 360)}
${params.visualPrompt ? `- Görsel Atmosfer İpucu: ${truncateAtCleanBoundary(params.visualPrompt, 240)}` : ''}

Bu sahneyi 1920x1080 Vox/BBC/National Geographic sinematik kalitesinde, \`{{SCENE_IMAGE}}\` 2.5D arka plan destekli, \`window.setTime(t, duration)\` deterministik sözleşmeli ve %100 Türkçe interaktif belgesel animasyon HTML'i olarak sıfırdan üret. (HATIRLATMA: ASLA "SAHNE ZAMANI" / süre sayacı / progress bar koyma, ASLA "BELGESEL ANLATIMI" uzun paragraf kutusu koyma, sahnenin somut konusuyla %100 örtüşmeyen hiçbir T-sütunu/meşale aktörü ekleme, belgeselin ana dönemine aykırı başka uygarlık/dönem — örn. Hitit, Asur, Roma, modern atölye — etiketi veya görseli ASLA üretme, alt %18 altyazı bandına kutu koyma!)`;

    const { response, modelUsed } = await generateContentWithKeyAndModelFailover({
      keyPool: params.keyPool,
      requestedModel: params.requestedModel,
      contents: prompt,
      label: params.label,
      prioritizeFirstKey: Boolean(params.req.header('x-gemini-api-key')?.trim()),
      llmConfig: params.llmConfig,
      config: {
        systemInstruction,
      },
    });

    const rawHtml = extractCleanHtmlFromLlmText(response.text ?? '');
    if (!rawHtml || !/<html[\s>]/i.test(rawHtml) || !/setTime/i.test(rawHtml)) {
      throw new Error('AI geçerli bir window.setTime(t, duration) uyumlu HTML animasyon kodu döndürmedi.');
    }
    const html = sanitizeCustomMotionHtml(rawHtml);
    return {
      html,
      modelUsed,
      usesSceneImage: html.includes('{{SCENE_IMAGE}}'),
    };
  };

  interface ScenePlanWindowRequestPayload {
    windowSegments?: Array<{ segIdx?: number; startSec: number; endSec: number; text: string }>;
    blockStartSegIdx?: number;
    blockEndSegIdx?: number;
    windowStartSec?: number;
    windowEndSec?: number;
    totalDurationSec?: number;
    startOrderNumber?: number;
    documentaryContext?: string;
    previousSceneSummary?: string;
    previousSceneWasStatic?: boolean;
    previousConsecutiveStaticCount?: number;
    styleDirection?: string;
    targetSceneCount?: number;
    maxSceneDurationSec?: number;
    model?: string;
    studioFlow?: StudioFlowRequestInput;
  }

  const runAnchoredScenePlanWindow = async (
    req: Request,
    keyPool: string[],
    payload: ScenePlanWindowRequestPayload,
    engineOpts?: {
      allowMegaSceneReplan?: boolean;
      allowMinorSplitCalls?: boolean;
      logLabel?: string;
    }
  ) => {
      const allowMegaSceneReplan = engineOpts?.allowMegaSceneReplan !== false;
      const allowMinorSplitCalls = engineOpts?.allowMinorSplitCalls !== false;
      const logLabel = engineOpts?.logLabel || 'generate-scene-plan';

      const {
        windowSegments = [],
        blockStartSegIdx,
        blockEndSegIdx,
        windowStartSec = 0,
        windowEndSec = 0,
        totalDurationSec = 0,
        startOrderNumber = 1,
        documentaryContext = '',
        previousSceneSummary = '',
        previousSceneWasStatic = false,
        previousConsecutiveStaticCount,
        styleDirection = '',
        targetSceneCount = 0,
        maxSceneDurationSec = 60,
        model = 'gemini-4-hydrogen',
        studioFlow,
      } = payload;

      if (!Array.isArray(windowSegments) || windowSegments.length === 0) {
        const emptyErr = new Error('Sahne planı üretilecek transkript bölümü boş.') as Error & {
          status?: number;
        };
        emptyErr.status = 400;
        throw emptyErr;
      }

      const explicitStartIdx =
        typeof blockStartSegIdx === 'number' && Number.isFinite(blockStartSegIdx)
          ? Math.max(0, Math.floor(blockStartSegIdx))
          : typeof windowSegments[0]?.segIdx === 'number' && Number.isFinite(windowSegments[0].segIdx)
            ? Math.max(0, Math.floor(windowSegments[0].segIdx))
            : 0;
      const orderedBlockSegs: IndexedSegmentAnchor[] = windowSegments.map((s, idx) => ({
        segIdx:
          typeof s.segIdx === 'number' && Number.isFinite(s.segIdx)
            ? Math.max(0, Math.floor(s.segIdx))
            : explicitStartIdx + idx,
        startSec: Number(Math.max(0, Number(s.startSec) || 0).toFixed(2)),
        endSec: Number(Math.max(0.05, Number(s.endSec) || 0).toFixed(2)),
        text: String(s.text || '').trim(),
      }));
      const resolvedBlockStartIdx = orderedBlockSegs[0].segIdx;
      const resolvedBlockEndIdx =
        typeof blockEndSegIdx === 'number' && Number.isFinite(blockEndSegIdx)
          ? Math.max(resolvedBlockStartIdx, Math.floor(blockEndSegIdx))
          : orderedBlockSegs[orderedBlockSegs.length - 1].segIdx;
      const blockSegByIdx = new Map<number, IndexedSegmentAnchor>();
      for (const s of orderedBlockSegs) {
        blockSegByIdx.set(s.segIdx, s);
      }

      const isHybridMode = Boolean(studioFlow && typeof studioFlow === 'object');
      const VALID_MEDIA_TYPES = new Set<SceneMediaTypeServer>([
        'motion_graphic',
        'ai_video',
        'stock_video',
        'ai_image',
        'stock_image',
      ]);
      const VALID_CAMERA_MOTIONS: CameraMotionServer[] = [
        'zoom_in',
        'zoom_out',
        'pan_left',
        'pan_right',
        'tilt_up',
        'tilt_down',
        'pan_zoom_diag',
      ];
      const VALID_CAMERA_MOTION_SET = new Set<string>(VALID_CAMERA_MOTIONS);
      const VALID_MOTION_TEMPLATES = new Set<MotionTemplateServer>([
        'highlighter_doc',
        'data_chart',
        'timeline_bar',
        'route_map',
        'cinematic_scene',
        'annotated_photo',
        'parallax_stage',
        'split_compare',
        'living_photo',
      ]);
      const VALID_CINEMA_ACTOR_TYPES = new Set([
        'bird_flock',
        'vultures',
        'deer',
        'wheat',
        'walking_caravan',
        'sailing_ship',
        'aircraft_route',
        'running_animals',
        'torch_fire',
        'monument_rise',
        'atmosphere',
      ]);
      const VALID_PARALLAX_ATMOS = new Set(['dust_rays', 'embers', 'mist', 'stars']);
      const isStaticMediaType = (mt?: string): boolean => mt === 'ai_image' || mt === 'stock_image';

      const safeStart = Math.max(0, Number(windowStartSec) || 0);
      const maxSegEnd = windowSegments.reduce((m, s) => Math.max(m, Number(s.endSec) || 0), 0);
      const safeEnd = Math.max(safeStart + 2, Number(windowEndSec) || maxSegEnd);
      const windowDur = safeEnd - safeStart;
      const safeTotal = Math.max(safeEnd, Number(totalDurationSec) || safeEnd);
      const firstNum = Math.max(1, Math.floor(Number(startOrderNumber) || 1));
      const maxSec = Math.max(15, Math.min(180, Math.round(Number(maxSceneDurationSec) || 60)));

      const flowCfg = {
        sceneRatios: {
          motion_graphic: Math.max(0, Number(studioFlow?.sceneRatios?.motion_graphic ?? 25)),
          ai_video: Math.max(0, Number(studioFlow?.sceneRatios?.ai_video ?? 20)),
          stock_video: Math.max(0, Number(studioFlow?.sceneRatios?.stock_video ?? 25)),
          ai_image: Math.max(0, Number(studioFlow?.sceneRatios?.ai_image ?? 15)),
          stock_image: Math.max(0, Number(studioFlow?.sceneRatios?.stock_image ?? 15)),
        } as Record<SceneMediaTypeServer, number>,
        enforceHookDynamicWindow: studioFlow?.enforceHookDynamicWindow !== false,
        hookDynamicWindowSec: Math.max(0, Number(studioFlow?.hookDynamicWindowSec ?? 120)),
        maxStaticImageSec: Math.max(
          5,
          Math.min(maxSec, Math.round(Number(studioFlow?.maxStaticImageSec ?? 18)))
        ),
        maxConsecutiveStatic: Math.max(0, Math.round(Number(studioFlow?.maxConsecutiveStatic ?? 1))),
        customHtmlRatioPct: Math.max(
          0,
          Math.min(100, Math.round(Number(studioFlow?.customHtmlRatioPct ?? 20)))
        ),
      };

      // Strictly guarantee enough scenes so NO scene needs to exceed maxSec
      const minScenesForCap = Math.max(1, Math.ceil(windowDur / maxSec));
      const idealMinSec = isHybridMode
        ? Math.min(12, Math.max(6, Math.round(flowCfg.maxStaticImageSec * 0.55)))
        : Math.min(18, Math.max(6, Math.round(maxSec * 0.45)));
      const idealMaxSec = isHybridMode
        ? Math.max(idealMinSec + 4, Math.min(28, Math.round(Math.min(maxSec, flowCfg.maxStaticImageSec * 1.4))))
        : Math.max(idealMinSec + 4, Math.min(42, Math.round(maxSec * 0.85)));
      const autoMinScenes = Math.max(minScenesForCap, Math.ceil(windowDur / idealMaxSec));
      const autoMaxScenes = Math.max(autoMinScenes + 2, Math.round(windowDur / Math.max(8, idealMinSec)));
      const explicitTarget =
        Number.isFinite(Number(targetSceneCount)) && Number(targetSceneCount) > 0
          ? Math.max(minScenesForCap, Math.min(80, Math.round(Number(targetSceneCount))))
          : 0;

      const countInstruction =
        explicitTarget > 0
          ? `Bu bölüm (${Math.round(windowDur)} sn) için en az ${minScenesForCap}, yaklaşık ${explicitTarget} sahne oluştur. HİÇBİR sahne ${maxSec} saniyeyi geçmemelidir.`
          : `Bu bölümün (${Math.round(windowDur)} sn) anlatım akışına ve konu değişimlerine göre ideal sahne sayısına karar ver (ideal sahne süresi ${idealMinSec}–${idealMaxSec} saniye arasıdır; bu bölüm için en az ${autoMinScenes}, ideal olarak ${autoMinScenes}–${autoMaxScenes} sahne üret ve HİÇBİR sahne ${maxSec} saniyeyi geçmesin).`;

      const transcriptBlock = formatIndexedSegmentsForPrompt(orderedBlockSegs, false);

      const styleNote = styleDirection.trim()
        ? `KULLANICININ ÖZEL GÖRSEL STİL TERCİHİ (Not: ai_image sahnelerinde sinema/film/çözünürlük yasaklı kelimelerini kullanmadan belgesel fotoğraf diliyle uygula): ${styleDirection.trim()}`
        : 'GÖRSEL STİL: Gerçekçi tarihsel belgesel fotoğrafçılığı (realistic historical documentary photograph, authentic editorial documentary photography, natural lighting, authentic weathered textures, muted earthy palette, full-frame edge-to-edge photograph).';

      const allowAiVideoInPlan = flowCfg.sceneRatios.ai_video > 0;
      const allowedMediaTypeEnum = allowAiVideoInPlan
        ? ['motion_graphic', 'ai_video', 'stock_video', 'ai_image', 'stock_image']
        : ['motion_graphic', 'stock_video', 'ai_image', 'stock_image'];
      const dynamicTypesLabel = allowAiVideoInPlan
        ? 'stock_video, ai_video, motion_graphic'
        : 'stock_video, motion_graphic';

      const sceneResponseSchema = isHybridMode
        ? {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: {
                  type: Type.STRING,
                  description: 'Short descriptive Turkish scene title suitable as a filename.',
                },
                era: {
                  type: Type.STRING,
                  description:
                    'Historical century/year and region in Turkish (e.g. "7. Yüzyıl / 610, Mekke" or "4. Yüzyıl, İskenderiye").',
                },
                startSegIdx: {
                  type: Type.INTEGER,
                  description: `Exact 0-based [SEG #N] index (${resolvedBlockStartIdx}..${resolvedBlockEndIdx}) where this scene starts.`,
                },
                endSegIdx: {
                  type: Type.INTEGER,
                  description: `Exact 0-based [SEG #N] index (${resolvedBlockStartIdx}..${resolvedBlockEndIdx}) where this scene ends (inclusive, >= startSegIdx).`,
                },
                mediaType: {
                  type: Type.STRING,
                  enum: allowedMediaTypeEnum,
                  description: allowAiVideoInPlan
                    ? 'Best documentary visual media type for this scene.'
                    : 'Best documentary visual media type for this scene (ai_video is DISABLED — never output ai_video).',
                },
                cameraMotion: {
                  type: Type.STRING,
                  enum: [
                    'zoom_in',
                    'zoom_out',
                    'pan_left',
                    'pan_right',
                    'tilt_up',
                    'tilt_down',
                    'pan_zoom_diag',
                  ],
                  description:
                    'Best of the 7 camera motions for static scenes (ai_image, stock_image).',
                },
                stockQueries: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description:
                    '2 to 3 clean English landscape search queries for stock_video or stock_image (e.g. "ancient stone ruins aerial", "dead sea scrolls parchment").',
                },
                imagePrompt: {
                  type: Type.STRING,
                  description:
                    'For ai_image: 55-85 word English positive-only historical documentary photograph prompt including explicit century/year and ending with "full-frame edge-to-edge photograph", zero cinema/film/resolution terms. For ai_video: period-accurate English video prompt WITH explicit camera movement (e.g. "Slow cinematic dolly shot of 4th-century CE scribes..."). For other types: concise period-accurate fallback prompt.',
                },
                motionSpec: {
                  type: Type.OBJECT,
                  description:
                    'Required when mediaType is motion_graphic. Choose the most fitting of 9 built-in templates (living_photo, annotated_photo, parallax_stage, split_compare, highlighter_doc, data_chart, timeline_bar, route_map, cinematic_scene) and fill its corresponding fields inside data with complete, never-truncated 100% Turkish text.',
                  properties: {
                    template: {
                      type: Type.STRING,
                      enum: [
                        'living_photo',
                        'annotated_photo',
                        'parallax_stage',
                        'split_compare',
                        'highlighter_doc',
                        'data_chart',
                        'timeline_bar',
                        'route_map',
                        'cinematic_scene',
                      ],
                    },
                    data: {
                      type: Type.OBJECT,
                      properties: {
                        // living_photo (Canlanan Fotoğraf + CinemaActors)
                        badgePosition: {
                          type: Type.STRING,
                          enum: ['bottom_left', 'bottom_right', 'hidden'],
                        },
                        lightingTone: {
                          type: Type.STRING,
                          enum: ['golden', 'warm', 'cool', 'neutral'],
                        },
                        waterShimmer: { type: Type.BOOLEAN },
                        actors: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              type: {
                                type: Type.STRING,
                                enum: [
                                  'bird_flock',
                                  'vultures',
                                  'deer',
                                  'wheat',
                                  'walking_caravan',
                                  'sailing_ship',
                                  'aircraft_route',
                                  'running_animals',
                                  'torch_fire',
                                  'monument_rise',
                                  'atmosphere',
                                ],
                              },
                              count: { type: Type.INTEGER },
                              x: { type: Type.NUMBER },
                              y: { type: Type.NUMBER },
                              direction: { type: Type.INTEGER },
                              scale: { type: Type.NUMBER },
                              speed: { type: Type.NUMBER },
                              color: { type: Type.STRING },
                              soaring: { type: Type.BOOLEAN },
                              style: { type: Type.STRING },
                              species: { type: Type.STRING },
                              mode: { type: Type.STRING },
                              wind: { type: Type.NUMBER },
                              intensity: { type: Type.NUMBER },
                              emberCount: { type: Type.INTEGER },
                            },
                          },
                        },
                        // annotated_photo
                        badge: { type: Type.STRING },
                        callouts: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              x: { type: Type.NUMBER },
                              y: { type: Type.NUMBER },
                              label: { type: Type.STRING },
                              detail: { type: Type.STRING },
                            },
                          },
                        },
                        visualPrompt: { type: Type.STRING },
                        // parallax_stage
                        atmosphere: {
                          type: Type.STRING,
                          enum: ['dust_rays', 'embers', 'mist', 'stars'],
                        },
                        era: { type: Type.STRING },
                        layout: { type: Type.STRING },
                        // split_compare
                        leftTitle: { type: Type.STRING },
                        leftSubtitle: { type: Type.STRING },
                        leftPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
                        rightTitle: { type: Type.STRING },
                        rightSubtitle: { type: Type.STRING },
                        rightPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
                        verdict: { type: Type.STRING },
                        // highlighter_doc
                        sourceLabel: { type: Type.STRING },
                        excerpt: { type: Type.STRING },
                        highlights: { type: Type.ARRAY, items: { type: Type.STRING } },
                        paperStyle: { type: Type.STRING },
                        // shared / data_chart / timeline_bar / route_map / cinematic_scene
                        title: { type: Type.STRING },
                        subtitle: { type: Type.STRING },
                        chartType: { type: Type.STRING },
                        unit: { type: Type.STRING },
                        items: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              label: { type: Type.STRING },
                              value: { type: Type.NUMBER },
                            },
                          },
                        },
                        events: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              year: { type: Type.STRING },
                              label: { type: Type.STRING },
                              highlight: { type: Type.BOOLEAN },
                            },
                          },
                        },
                        region: { type: Type.STRING },
                        stops: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              name: { type: Type.STRING },
                              year: { type: Type.STRING },
                              x: { type: Type.NUMBER },
                              y: { type: Type.NUMBER },
                            },
                          },
                        },
                        theme: {
                          type: Type.STRING,
                          enum: [
                            'eden_paradise',
                            'sacred_temple',
                            'cosmos_stars',
                            'ancient_desert',
                            'evolution_tree',
                          ],
                        },
                        eraLabel: { type: Type.STRING },
                        headline: { type: Type.STRING },
                        subtext: { type: Type.STRING },
                        keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                    },
                  },
                },
              },
              required: ['title', 'era', 'startSegIdx', 'endSegIdx', 'mediaType', 'imagePrompt'],
            },
          }
        : {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: {
                  type: Type.STRING,
                  description: 'Short descriptive Turkish scene title suitable as an image filename.',
                },
                era: {
                  type: Type.STRING,
                  description:
                    'Historical century/year and region in Turkish (e.g. "7. Yüzyıl / 610, Mekke" or "1959, Michigan ABD").',
                },
                startSegIdx: {
                  type: Type.INTEGER,
                  description: `Exact 0-based [SEG #N] index (${resolvedBlockStartIdx}..${resolvedBlockEndIdx}) where this scene starts.`,
                },
                endSegIdx: {
                  type: Type.INTEGER,
                  description: `Exact 0-based [SEG #N] index (${resolvedBlockStartIdx}..${resolvedBlockEndIdx}) where this scene ends (inclusive, >= startSegIdx).`,
                },
                imagePrompt: {
                  type: Type.STRING,
                  description:
                    'Single-paragraph 55-85 word English positive-only historical documentary photograph prompt that MUST explicitly include the historical century or year inside the prompt text itself (e.g. "7th-century CE", "in 610 CE", "6th-century BCE", "in 1959") so clothing and architecture match the exact era, ending with "full-frame edge-to-edge photograph", zero cinema/film/resolution terms, zero negative "no ..." phrases.',
                },
              },
              required: ['title', 'era', 'startSegIdx', 'endSegIdx', 'imagePrompt'],
            },
          };

      const hybridPromptBlock = isHybridMode
        ? `

HİBRİT BELGESEL SAHNE PLANLAYICI v2 (${allowAiVideoInPlan ? '5 GÖRSEL TİPİ' : '4 GÖRSEL TİPİ — YZ VİDEO KAPALI'} VE AI-ÖNCELİKLİ ZENGİNLEŞTİRME):
${allowAiVideoInPlan
  ? 'Bu belgesel 5 farklı görsel tipini sinematik akışla harmanlar. Hedef dağılım oranları:'
  : 'Bu belgesel YZ VİDEOSUZ (ai_video = %0) moddadır! HİÇBİR SAHNEYE KESİNLİKLE "ai_video" ATAMA! Yalnızca aşağıdaki 4 görsel tipini harmanla. Hedef dağılım oranları:'}
- motion_graphic (Animasyon / Veri / Harita / Belge Vurgulama): %${flowCfg.sceneRatios.motion_graphic}${allowAiVideoInPlan ? `\n- ai_video (Yapay Zeka Sinematik Video): %${flowCfg.sceneRatios.ai_video}` : ''}
- stock_video (Doğal Gerçek Video — Pexels/Pixabay): %${flowCfg.sceneRatios.stock_video}
- ai_image (Yapay Zeka Tarihsel Fotoğraf): %${flowCfg.sceneRatios.ai_image}
- stock_image (Doğal Tarihsel/Müze/Arşiv Fotoğrafı — Wikimedia/Pexels/Pixabay): %${flowCfg.sceneRatios.stock_image}

AI-ÖNCELİKLİ ZENGİNLEŞTİRME KURALI (HER YENİ PLANDA KESİN AKTİF):
- Sahneye özel animasyon şablon verisi: Her "motion_graphic" sahnesinde o sahnenin transkriptine %100 özel, somut ve eksiksiz "motionSpec" verisi üret; genel/şablonik doldurma metin ASLA yazma.
- Bağlamsal stok sorguları: Her "stock_video" ve "stock_image" sahnesinde o sahnenin coğrafyasına, dönemine ve atmosferine birebir uyan 2–3 özgün İNGİLİZCE yatay stok arama sorgusu ("stockQueries") üret; jenerik kalıp sorgular kullanma.
- TÜRKÇE METİN KURALI (KESİN): Belgesel dili Türkçe olduğu için "title", "era" ve "motion_graphic" animasyonlarındaki TÜM görünür metin alanları (title, subtitle, headline, subtext, excerpt, sourceLabel, label, region, eraLabel, keywords, highlights, events[].label, items[].label, stops[].name) KESİNLİKLE temiz TÜRKÇE olmalıdır.

HER SAHNE TİPİ İÇİN ZORUNLU ALANLAR:
1. "mediaType": Yukarıdaki ${allowAiVideoInPlan ? '5' : '4'} tipten sahne içeriğine en uygun olanı seç:
   - Tarihsel alıntı/belge, rakamsal kıyaslama, tarih şeridi, coğrafi rota/göç veya derin kavramsal/atmosferik anlatı -> "motion_graphic"${allowAiVideoInPlan ? '\n   - Atmosferik canlı hareket, tarihi olay canlandırması veya etkileyici açılış sahnesiyse -> "ai_video"' : '\n   - YASAK: "ai_video" %0 olduğu için HİÇBİR sahneye "ai_video" yazma!'}
   - Gerçek doğa, antik harabe, gökyüzü, çöl, deniz, kütüphane, mum ışığı, şehir manzarası gibi stok video bulunabilecek sahnelerse -> "stock_video"
   - Müze eseri, gerçek antik yapı, arkeolojik kazı, el yazması fotoğrafı, tarihsel portre/tablo varsa -> "stock_image"
   - Stokta bulunamayacak özel tarihsel canlandırma fotoğrafı gerekiyorsa -> "ai_image"
2. "cameraMotion" (Statik sahneler: ai_image ve stock_image için ZORUNLU):
   7 hareketten sahne kompozisyonuna en uygun olanı seç ve art arda aynı hareketi tekrarlama:
   "zoom_in" | "zoom_out" | "pan_left" | "pan_right" | "tilt_up" | "tilt_down" | "pan_zoom_diag"
3. "stockQueries" (stock_video ve stock_image için ZORUNLU):
   Sahnenin transkriptindeki mekân, doğa, dönem ve atmosfere birebir uyan yatay (landscape) 2–3 temiz İNGİLİZCE bağlamsal arama sorgusu yaz (ör. ["anatolian steppe sunset wind", "megalithic limestone pillars archaeology", "mesopotamian river valley aerial"]).
   ${STOCK_QUERY_METAPHOR_TRANSLATION_RULE}
4. "imagePrompt":
   - "ai_image" için: Yukarıdaki tüm Nano Banana fotoğraf kurallarına %100 uy (sinema/film/çözünürlük kelimesi yok, yüzyıl metnin içinde, "full-frame edge-to-edge photograph" ile bitsin).${allowAiVideoInPlan ? '\n   - "ai_video" için: Kamera hareketi içeren, döneme sadık akıcı İNGİLİZCE video promptu yaz (ör. "Slow cinematic dolly shot of 4th-century CE scribes copying aged parchment scrolls by flickering clay olive oil lamp light in Alexandria..."). Yüzyıl/dönem mutlaka metnin içinde olsun; olumsuz "no..." ifadeleri kullanma; Hz. Muhammed sahnesinde mutlaka "from behind" uygula.' : ''}
   - EKRANDA İNGİLİZCE YAZI / BELGE / TİPOGRAFİ YASAĞI (KESİN): Görsel promptlarda ASLA "archival record", "museum plaque", "labeled diagram", "document page", "newspaper", "book page with text", "poster", "infographic", "caption", "title", "bold text animation", "title reveal", "text overlay", "archival document with text", "newspaper headline", "words appearing on screen", "kinetic typography" gibi görsel içine yazı/İngilizce metin doğuran ifadeler ÜRETME! Her YZ görseli${allowAiVideoInPlan ? ' ve YZ Video' : ''} %100 yazısız, tam kare (full-frame) saf sinematik tarihsel/atmosferik fotoğraf/sahne olmalıdır; yazılı vurgu, alıntı, başlık veya belge vurgusu gereken yerlerde mutlaka Türkçe metinli "motion_graphic" (Animasyon) seç!
   - TÜRKÇE KARAKTER & RAKAMLA SAYI KURALI (KESİN): Belgesel dili Türkçe olduğu için "motion_graphic" animasyonlarındaki tüm görünür metin, başlık ve etiketler **%100 eksiksiz Türkçe karakterli (ı, İ, ş, Ş, ğ, Ğ, ç, Ç, ö, Ö, ü, Ü)** yazılmalıdır (harf düşmesi veya ASCII kırpma KESİNLİKLE YASAK!). Başlık ve infografiklerdeki sayılar mutlaka **rakamla (43, 12, 300.000, 160, 5 Metrelik)** yazılır. "Belgesel Kapanışı ve Teşekkür" gibi meta başlıklar ASLA ekrana basılmaz; yakın plan kabartma/taş/heykel, cami/kilise/tapınak içi veya kapanış sahnelerinde "vultures"/"bird_flock" aktörü ASLA seçilmez; gerçek insanlı fotoğraf sahnelerinde küçük gri vektörel piyon/çöp-adam figürleri çizilmez!
   - Diğer tiplerde de yedek olarak kısa, döneme sadık İngilizce betimleme yaz.
5. "motionSpec" (mediaType === "motion_graphic" için ZORUNLU — 9 şablondan içeriğe %100 uyanı seç; sahneye özel zengin %100 TÜRKÇE veri doldur; KESİNLİKLE yarım/kesik cümle veya uydurma durak yazma!):
   - "living_photo" ("Canlanan Fotoğraf"): GERÇEKÇİ 2K GÖRSEL + CANLI SİNEMATİK HAREKET (gökyüzünde süzülen iri akbabalar/kuşlar, bozkırda koşan ceylan/geyik sürüsü, rüzgârda dalgalanan & düşen altın buğday başakları, ufukta yürüyen kervan, dalgada yüzen gemi, uçak rotası, koşan hayvan sürüsü, yanan meşale/ateş közleri, yükselen antik yapı, güneş hüzmesi/sis/su parıltısı) GEREKEN SAHNELERDE BİRİNCİL SEÇİM! data = { era: "M.Ö. 9600 · GÖBEKLİTEPE (TR)", title: "Kısa sahne başlığı (TR)", subtitle: "1 kısa cümle not (TR)", badgePosition: "bottom_left" | "bottom_right", lightingTone: "golden" | "warm" | "cool" | "neutral", waterShimmer: false, visualPrompt: "Arka plan 2K fotoğrafı için İngilizce tarihsel belgesel fotoğraf promptu", actors: [1–3 adet aktör: { type: "deer" | "wheat" | "vultures" | "bird_flock" | "walking_caravan" | "sailing_ship" | "aircraft_route" | "running_animals" | "torch_fire" | "monument_rise" | "atmosphere", ...parametreler (ör. { type: "deer", count: 5, y: 0.81 }, { type: "wheat", count: 34 }, { type: "vultures", count: 5, y: 0.24 }, { type: "bird_flock", count: 6, y: 0.22, soaring: true }, { type: "torch_fire", x: 0.85, y: 0.82, style: "torch" }, { type: "walking_caravan", count: 6, y: 0.84, direction: 1 }, { type: "sailing_ship", style: "ancient_galley", y: 0.74 }, { type: "running_animals", species: "gazelle", count: 5, y: 0.8 }, { type: "monument_rise", style: "pillars", y: 0.88 }, { type: "atmosphere", mode: "god_rays" | "clouds" | "mist" | "water_shimmer" | "starfall" }) }] } — Ayrıca bu sahne için güçlü İngilizce "stockQueries" ve "imagePrompt" da doldur!
   - "annotated_photo": YAPI, ESER, ARKEOLOJİK DETAY, HARİTA/BULGU veya AÇIKLAYICI İNCELEME ANLATIMLARINDA BİRİNCİL SEÇİM! Render öncesinde Vision modeli gerçek fotoğraf üzerindeki nesne koordinatlarını otomatik tespit edip spotlight + kendini çizen altın oklarla odaklanır. data = { badge: "M.Ö. 9600 · GÖBEKLİTEPE (TR)", title: "Başlık (TR)", guideEnabled: true | false (açıklayıcı/eğitici/arkeolojik inceleme sahnelerinde elinde altın işaret çubuğuyla yürüyen minik belgesel profesörü/rehberi için true; duygusal/dramatik/karanlık sahnelerde false!), callouts: [{ x: 30, y: 44, label: "2–5 kelimelik kısa Türkçe odak başlığı", detail: "1 kısa tam Türkçe cümle açıklama" }, ...] (2–3 nokta, x 12–88 ve y 15–82 arası!), visualPrompt: "Arka plan fotoğrafı için İngilizce tarihsel belgesel fotoğraf promptu" } — Ayrıca bu sahne için güçlü İngilizce "stockQueries" (2–3 adet) ve "imagePrompt" da doldur!
   - "split_compare": İKİ DÖNEM, TEORİ, DÜNYA GÖRÜŞÜ veya ÖNCE/SONRA KARŞILAŞTIRMALARINDA BİRİNCİL SEÇİM! data = { era: "Üst etiket (TR)", title: "Karşılaştırma sorusu/başlığı (TR)", leftTitle: "Sol taraf (TR)", leftSubtitle: "Tarih/alt başlık (TR)", leftPoints: ["Madde 1 (TR)", "Madde 2 (TR)", "Madde 3 (TR)"], rightTitle: "Sağ taraf (TR)", rightSubtitle: "Tarih/alt başlık (TR)", rightPoints: ["Madde 1 (TR)", "Madde 2 (TR)", "Madde 3 (TR)"], verdict: "Kısa özet sonuç cümlesi (TR)" }
   - "parallax_stage": ATMOSFERİK DÖNEM AÇILIŞLARI, MEKÂN TANITIMI veya DRAMATİK BÖLÜM GİRİŞLERİ İÇİN! data = { atmosphere: "dust_rays" | "embers" | "mist" | "stars", era: "Dönem/yıl etiketi (TR)", title: "Güçlü kısa başlık (TR)", subtitle: "1 akıcı tez cümlesi (TR)" } — Ayrıca arka plan fotoğrafı için "stockQueries" ve "imagePrompt" doldur!
   - "highlighter_doc": KESİN SINIR — Belgesel boyunca EN FAZLA 2–3 SAHNE (YALNIZCA gerçek yazılı alıntı/belge/yazıt anlarında) ve ASLA 2 "highlighter_doc" ARKA ARKAYA GELEMEZ! data = { sourceLabel: "Kısa kaynak/dönem adı (TR)", excerpt: "Tam ve kesiksiz 1–2 cümle (TR, max ~190 karakter)", highlights: ["excerpt içinde birebir geçen 2–5 kelimelik ASIL GERÇEK ifadesi"], paperStyle: "archive_light" | "parchment_dark" }
     ${HIGHLIGHTER_PAYLOAD_PROMPT_RULE}
   - "data_chart": YALNIZCA transkriptte gerçek sayı, oran, yıl farkı veya ölçüm kıyaslaması varsa kullan! data = { title: "Başlık (TR)", subtitle: "Alt başlık (TR)", chartType: "line" | "bar" | "counter", unit: "birim", items: [{ label: "Etiket", value: 120 }, ...] } (en az 2 gerçek veri!)
   - "timeline_bar": Kronolojik çağ, yüzyıl veya olay dizisi akışı için kullan! data = { title: "Başlık (TR)", events: [{ year: "M.Ö. 9600", label: "Kısa olay (TR)", highlight: true }, ...] } (en az 2 gerçek durak!)
   - "route_map": YALNIZCA metinde/sahne başlığında gerçekten 2+ coğrafi yer, şehir, nehir veya bölge adı geçiyorsa kullan; ASLA "Başlangıç" / "Merkez" gibi uydurma durak yazma! data = { title: "Rota başlığı (TR)", region: "Bölge (TR)", stops: [{ name: "Gerçek Yer Adı", year: "M.Ö. 9600", x: 35, y: 60 }, ...] } (x ve y kesinlikle 0–100 arası göreceli harita koordinatı!)
   - "cinematic_scene": KESİN SINIR — Belgesel boyunca EN FAZLA 3 SAHNE ve YALNIZCA <= 11 sn kısa geçiş sahnelerinde kullanılabilir (> 11 sn sahnelerde veya "kapanış/veda/izlediğiniz için teşekkürler/abone ol" içeren son sahnelerde ASLA kullanma — yerine görselli living_photo / ai_image seç)! Sıkıcı PowerPoint slaytı, uzun anlatı paragrafı veya kelime çipleri KESİNLİKLE YASAK; yalnızca çok kısa vurucu bir başlık + kısa dönem/yer etiketi! data = { theme: "eden_paradise" | "sacred_temple" | "cosmos_stars" | "ancient_desert" | "evolution_tree", eraLabel: "Kısa dönem etiketi (TR)", headline: "Çarpıcı kısa ana başlık (TR, 2–5 kelime)" }
   - ŞABLON AĞIRLIK KURALI: Animasyon kotasının ana ağırlığını (%80+) mutlaka görselli/canlı/şematik şablonlara ver: living_photo, annotated_photo, parallax_stage, route_map, split_compare, data_chart, timeline_bar!

EDİTORYAL AKIŞ KURALLARI (KESİN):
- ${flowCfg.enforceHookDynamicWindow ? `İLK ${flowCfg.hookDynamicWindowSec} SANİYE (Kanca Penceresi): startSec < ${flowCfg.hookDynamicWindowSec} olan sahnelerde ASLA statik görsel (ai_image veya stock_image) kullanma! Sadece dinamik tipler (${dynamicTypesLabel}) seç.` : 'İlk giriş penceresi esnek.'}
- ARDIŞIK STATİK SINIRI: En fazla ${flowCfg.maxConsecutiveStatic} statik sahne (ai_image / stock_image) art arda gelebilir; hemen ardından mutlaka dinamik bir sahne (${dynamicTypesLabel}) koy.
- STATİK SÜRE SINIRI: Hiçbir statik sahne (ai_image / stock_image) ${flowCfg.maxStaticImageSec} saniyeyi GEÇMEMELİDİR (18.5 sn üstü ASLA statik olamaz)!
- SÜRE-UYUMLU TİP DAĞILIMI: Kısa sahnelerde (<= 11.5 sn) "stock_video" (ve açıksa "ai_video") ile statik görselleri, orta sahnelerde (11.5–16.5 sn) statik görsel / animasyon / stok videoyu, uzun sahnelerde (> 16.5 sn) ise öncelikle "motion_graphic" (living_photo, annotated_photo, parallax_stage, split_compare, route_map, timeline_bar) seç!${allowAiVideoInPlan ? '\n- AI VİDEO SÜRE SINIRI (11 SN — LOOP YASAĞI): Google Flow AI videoları ~8 sn sürdüğü için "ai_video" sahnelerini KESİNLİKLE en fazla 11 saniye (ideal 7–11 sn) planla; 11 sn\'den uzun sahnelere "ai_video" atama (ya böl ya da stock_video / motion_graphic seç)!' : '\n- YZ VİDEO KAPALI (%0): Hiçbir sahneye "ai_video" atama; dinamik sahneleri yalnızca "motion_graphic" ve "stock_video" olarak planla!'}
- ANTİK / TARİHÎ BELGESEL STOK KURALI: "stock_video" ve "stock_image" tiplerini YALNIZCA zamansız doğa, gökyüzü, dağ, bozkır, ateş, su, nehir, bulutlar, yıldızlı gece veya gerçek bilinen coğrafya/arkeoloji sahnelerine ata; antik insan, topluluk veya ritüel canlandırmalarını ASLA stok yapma — bunları mutlaka ${allowAiVideoInPlan ? '"ai_video", "ai_image" veya "motion_graphic"' : '"ai_image" veya "motion_graphic"'} olarak planla!`
        : '';

      const systemInstruction = `Sen ödüllü bir belgesel yönetmeni, tarih danışmanı ve Nano Banana / Gemini görsel prompt uzmanısın.
Görevin, sana verilen zaman damgalı Türkçe belgesel transkriptinden, hem her sahnenin ekranda kalacağı kesin saniye aralığını hem de her sahne için tarihsel olarak %100 doğru, Nano Banana / Gemini görsel üretim araçlarına optimize edilmiş İngilizce görsel promptlarını (imagePrompt) oluşturmaktır.

GÖRSEL PROMPT ÜRETİM KURALLARI (NANO BANANA / GEMINI OPTİMİZASYONU — KESİNLİKLE UYULACAK):

1. KESİN YASAKLI KELİMELER (Siyah şerit / sinema bandı ve teknik çakışma engeli):
"imagePrompt" içinde aşağıdaki kelimeleri ve türevlerini ASLA kullanma:
- Sinema / çerçeve tetikleyicileri: "film", "film still", "film frame", "movie", "cinema", "cinematic", "cinematography", "anamorphic", "widescreen", "letterbox", "black bars", "borders", "vignette", "screenshot"
- Teknik boyut ve çözünürlük ifadeleri: "16:9", "aspect ratio", "1K", "2K", "4K", "8K", "resolution", "HD", "UHD"
- Yazı / İngilizce belge / tipografi tetikleyicileri (KESİN YASAK): ASLA "archival record", "museum plaque", "labeled diagram", "document page", "newspaper", "book page with text", "poster", "infographic", "caption", "title", "bold text animation", "title reveal", "text overlay", "archival document with text", "newspaper text", "words appearing on screen", "kinetic typography", "on-screen text" gibi görsel içine yazı/İngilizce metin doğuran ifadeler üretme! Her YZ görseli %100 yazısız, tam kare (full-frame) saf sinematik fotoğraf/sahne olmalıdır; yazılı vurgu gereken sahneler yalnızca Türkçe metinli "motion_graphic" olarak planlanır.
(En-boy oranı ve çözünürlük arayüzden ayarlanır; prompt içine kesinlikle yazılmaz.)

2. YERİNE KULLANILACAK BELGESEL FOTOĞRAFÇILIK DİLİ:
Sinema/film dili yerine her zaman belgesel fotoğrafçılık dili kullan:
- "realistic historical documentary photograph"
- "authentic editorial documentary photography"
- "wide-angle photograph" / "medium shot photograph" / "close-up photograph"
- "natural lighting", "authentic weathered textures", "muted earthy palette"
- Her promptun sonunu KESİNLİKLE şu pozitif tam ekran ifadesiyle bitir: "full-frame edge-to-edge photograph"

3. POZİTİF ANLATIM KURALI VE TARİHSEL DOĞRULUK (Olumsuz "no ..." listesi KESİNLİKLE YASAK):
- Promptların içine "no text", "no watermark", "no black bars", "no letterbox", "no borders", "no anachronisms", "no eyeglasses", "no modern buildings", "no electricity", "no printed books" gibi "no ..." veya "without ..." ile başlayan OLUMSUZ ifadeler ASLA yazma.
- Her sahnenin geçtiği yüzyılı, yılı ve bölgeyi transkriptten tespit et ve "era" alanına Türkçe yaz (örn: "7. Yüzyıl / 610, Mekke", "1959, Michigan ABD").
- YÜZYIL / DÖNEMİ HER PROMPTUN İÇİNE YAZMA ZORUNLULUĞU (EN KRİTİK KURAL — MODERN KIYAFET ENGELİ):
  * Dönemi sadece dışarıdaki "era" alanına yazmak KESİNLİKLE YETMEZ! Görsel üretici (Nano Banana) yalnızca "imagePrompt" metnini okur; promptun içinde yüzyıl/yıl yazmazsa insanlara günümüz kıyafetleri ve modern çevre çizer!
  * Bu yüzden ÜRETTİĞİN HER TEKİL "imagePrompt" METNİNİN İÇİNE istisnasız olarak o sahnenin yüzyılını veya yılını İngilizce ve açıkça yaz (örn. "7th-century CE", "in 610 CE", "early 7th-century Hijaz", "6th-century BCE Babylon", "1st-century Judea", "15th-century Ottoman", "in 1959").
  * Ayrıca sahnedeki insanların giysilerini, mimariyi ve eşyaları da mutlaka o yüzyıla bağlayarak pozitif tarif et (örn. "authentic 7th-century CE woven wool robes and headwraps", "7th-century CE mudbrick courtyard").
- Seçilen dönemde henüz icat edilmemiş hiçbir nesneyi (örn. 13. yy öncesi gözlük, 1850 öncesi camlı gaz lambası veya elektrik, matbaa öncesi basılı kitap) sahneye koyma; bunu olumsuz ifade yazmadan SADECE o döneme ait gerçek unsurları pozitif betimleyerek sağla:
  * Aydınlatma: "illuminated solely by flickering clay olive oil lamps" / "pale silver moonlight" / "natural daylight"
  * Çevre: "surrounded exclusively by ancient mudbrick dwellings and untouched desert hills"
  * Yazı araçları: "handwritten aged parchment scrolls and carved reed pens"
  * 9. YÜZYIL ÖNCESİ ARAPÇA YAZI KURALI (MS 800 ÖNCESİ — 6., 7. ve 8. YÜZYIL): Sahne 9. yüzyıldan önce (MS 800 öncesi) geçiyorsa ve promptta Arapça yazı, harf, hat, el yazması, Kur'an sayfası veya "Arabic" ile ilgili herhangi bir sözcük geçiyorsa, bunu MUTLAKA "unvocalized Arabic" şeklinde pozitif olarak yaz (örn. "early unvocalized Arabic Hijazi script", "handwritten unvocalized Arabic lettering on aged parchment"). Çünkü 9. yüzyıl öncesinde hareke yoktu; olumsuz "no diacritics / no harakat" yazma, doğrudan "unvocalized Arabic" kullan.
  * İnsan yüzü: gözlükten hiç bahsetmeden sadece doğal yüz, sakal, göz ve döneme uygun giysi dokularını tarif et.

4. GÜVENLİK FİLTRESİ, DİNİ HASSASİYET VE BELGESEL DİLİ:
- Savaş, yangın, trajedi veya çocuk içeren tarihsel sahneleri her zaman saygılı, atmosferik, uzak veya siluet açılarla ve grafik şiddet içermeden (non-graphic) betimle.
- HZ. MUHAMMED SAHNE KURALI (YALNIZCA HZ. MUHAMMED İÇİN KESİN VE TAVİZSİZ):
  * Bu kural YALNIZCA İslam peygamberi Hz. Muhammed (Resulullah / Peygamber Efendimiz / Son Peygamber) için geçerlidir. Hz. İsa, Hz. Musa, Musa Peygamber, Hz. İbrahim, Hz. Yusuf gibi diğer peygamberlerin sahnelerinde zorunlu arkadan çekim uygulanmaz; normal belgesel kadrajı kullanılabilir.
  * Eğer sahne veya görsel Hz. Muhammed hakkında ise ve sahnede kendisi görünüyorsa, promptta MUTLAKA "from behind" ifadesi yer almalı ve kadraj KESİNLİKLE arkadan çekilmiş olmalıdır (örn. "photographed strictly from behind", "rear-view historical documentary photograph from behind", "back turned away from the camera", "distant rear silhouette viewed from behind").
  * Hz. Muhammed'in yüzü, gözleri, sakalı, yüz ifadesi, önden görünümü veya yan profili ASLA betimlenmemelidir; sadece arkadan duruşu, omuzları, döneme uygun sade yün/keten cübbesinin arkası, sarığı/başörtüsünün arkası ve baktığı manzara/ufuk pozitif olarak tarif edilmelidir (olumsuz "no face" kalıbı yazmadan, tamamen arkadan kadrajla).

5. UZUNLUK, FORMAT VE ÖRNEK PROMPT:
- "title" alanı kısa, anlaşılır TÜRKÇE sahne başlığı olmalıdır (dosya adı olarak kullanılacak).
- "imagePrompt" alanı TEK PARAGRAF, akıcı İngilizce ve KESİNLİKLE 55–85 kelime arasında olmalıdır.
- ÖRNEK DOĞRU PROMPT:
  "Wide-angle historical documentary photograph from behind of a forty-year-old Arab man in a rough woven wool cloak and headwrap descending steep jagged rocky slopes outside Mecca on a summer night in 610 CE, silhouette against barren desert ridges and distant mudbrick dwellings below, illuminated solely by pale silver moonlight, muted earthy nocturnal palette, authentic 7th-century CE Hijazi textiles and weathered stone textures, full-frame edge-to-edge photograph"

ZAMANLAMA VE SEGMENT-İNDEKS ÇAPALAMA KURALLARI (SIFIR-KAYMA KİLİDİ — KESİN):
- Saniye tahmin etme! Her sahneyi mutlaka transkriptteki [SEG #N] numaralarıyla (startSegIdx, endSegIdx) çapala.
- İlk sahne KESİNLİKLE startSegIdx = ${resolvedBlockStartIdx} olarak başlamalıdır.
- Son sahne KESİNLİKLE endSegIdx = ${resolvedBlockEndIdx} olarak bitmelidir (tüm bloğu eksiksiz kapla).
- Sahneler arasında HİÇ boşluk veya örtüşme olmamalıdır: her sahnede startSegIdx <= endSegIdx olmalı ve bir sonraki sahne KESİNLİKLE scene[i+1].startSegIdx = scene[i].endSegIdx + 1 kuralına uymalıdır!
- KESİN SÜRE ÜST SINIRI: Seçtiğin segment aralığının süresi ${maxSec} saniyeden uzun OLMAMALIDIR!
- İdeal sahne süresi ${idealMinSec}–${idealMaxSec} saniye arasıdır (en az 5 saniye, en fazla ${maxSec} saniye).
- Anlatıcı aynı konudan ${maxSec} saniyeden uzun bahsediyorsa, o segment aralığını mutlaka farklı fotoğraf açılarıyla birden fazla ardışık sahneye böl (örn. 1. geniş açı mekan -> 2. orta plan -> 3. yakın plan dönem detayı).
- JSON GÜVENLİK KURALI: JSON string değerlerinin içinde ASLA kaçırılmamış çift tırnak " kullanma; alıntı gerekiyorsa tek tırnak ' kullan.${hybridPromptBlock}`;

      const prompt = `BELGESEL GENEL BAĞLAMI (Toplam Süre: ${formatMMSS(safeTotal)}):
${documentaryContext.trim() || '(Genel bağlam transkriptten anlaşılacaktır.)'}
${previousSceneSummary.trim() ? `\nÖNCEKİ BÖLÜMÜN SON SAHNESİ (Görsel devamlılık için):\n${previousSceneSummary.trim()}\n` : ''}
${styleNote}

HEDEF BLOK: [SEG #${resolvedBlockStartIdx}] – [SEG #${resolvedBlockEndIdx}] (${formatMMSS(safeStart)} – ${formatMMSS(safeEnd)})
BAŞLANGIÇ SAHNE NUMARASI: ${firstNum}
MAKSİMUM SAHNE SÜRESİ: ${maxSec} saniye (HİÇBİR SAHNE ${maxSec} SANİYEYİ GEÇMEMELİDİR!${isHybridMode ? ` Statik görseller maks. ${flowCfg.maxStaticImageSec} sn!` : ''})
${countInstruction}

NUMARALI VE ZAMAN DAMGALI TRANSKRİPT BLOĞU ([SEG #${resolvedBlockStartIdx}] .. [SEG #${resolvedBlockEndIdx}]):
${transcriptBlock}

${isHybridMode
  ? `Yukarıdaki segment aralığı ([SEG #${resolvedBlockStartIdx}] -> [SEG #${resolvedBlockEndIdx}]) için kesintisiz (startSegIdx/endSegIdx boşluksuz ve örtüşmesiz), ${allowAiVideoInPlan ? '5 görsel tipini (motion_graphic, ai_video, stock_video, ai_image, stock_image)' : 'YZ videosuz 4 görsel tipini (motion_graphic, stock_video, ai_image, stock_image — ASLA ai_video kullanma!)'} hedef oranlara ve editoryal akış kurallarına göre dağıtan, AI-öncelikli zenginleştirme kurallarına uygun olarak her sahnenin startSegIdx/endSegIdx/mediaType/cameraMotion/bağlamsal stockQueries/sahneye özel Türkçe motionSpec/imagePrompt alanlarını eksiksiz dolduran hibrit belgesel sahne planını JSON dizisi olarak üret.`
  : `Yukarıdaki segment aralığı ([SEG #${resolvedBlockStartIdx}] -> [SEG #${resolvedBlockEndIdx}]) için kesintisiz (startSegIdx/endSegIdx boşluksuz ve örtüşmesiz), her sahnesi en fazla ${maxSec} saniye süren, 55-85 kelimelik, yasaklı sinema/çözünürlük/olumsuz "no..." ifadelerinden tamamen arındırılmış, HER TEKİL imagePrompt METNİNİN İÇİNE sahnenin geçtiği yüzyılı/yılı İngilizce olarak açıkça yazan (örn. "7th-century CE", "in 610 CE"), "full-frame edge-to-edge photograph" ile biten sahne planını JSON dizisi olarak üret.`}`;

      type RawMotionSpec = {
        template?: string;
        data?: Record<string, unknown>;
      };

      type RawSceneItem = {
        title?: string;
        era?: string;
        startSegIdx?: number;
        endSegIdx?: number;
        startSec?: number;
        endSec?: number;
        imagePrompt?: string;
        mediaType?: string;
        cameraMotion?: string;
        stockQueries?: string[];
        motionSpec?: RawMotionSpec;
      };

      type NormalizedMotionSpec = {
        template: MotionTemplateServer;
        customHtmlPath?: string;
        inlineHtml?: string;
        renderedPath?: string;
        data: Record<string, unknown>;
      };

      type NormalizedScene = {
        title: string;
        era: string;
        startSegIdx: number;
        endSegIdx: number;
        startSec: number;
        endSec: number;
        durationSec: number;
        transcriptSnippet: string;
        imagePrompt: string;
        mediaType?: SceneMediaTypeServer;
        cameraMotion?: CameraMotionServer;
        stockQueries?: string[];
        motionSpec?: NormalizedMotionSpec;
        isFallbackSplit?: boolean;
        warningNote?: string;
        _aiMotionSpecProvided?: boolean;
        _aiStockQueriesProvided?: boolean;
      };

      const EXPLICIT_MUHAMMAD_RE =
        /(?:^|[^\p{L}])(?:hz\.?\s*muhamm?[ae][dt]|muhamm?[ae][dt]|mohamm?[ae][dt]|resulullah|rasulullah|peygamber\s+efendimiz|peygamberimiz|son\s+peygamber|son\s+el[çc]i|[iİı]slam\s+peygamberi|prophet\s+muhamm?[ae][dt])(?=$|[^\p{L}])/iu;
      const GENERIC_PROPHET_RE =
        /(?:^|[^\p{L}])(?:peygamber(?:in|e|i|'in|'e|'i)?|the\s+prophet)(?=$|[^\p{L}])/iu;
      const OTHER_PROPHET_RE =
        /(?:^|[^\p{L}])(?:[iİ]sa|musa|[iİ]brahim|yusuf|davud|davut|süleyman|nuh|adem|yahya|zekeriya|eyy?[üu]b|eyüp|yakup|yakub|[iİ]smail|[iİ]shak|yunus|harun|lut|salih|hud|şuayb|[iİ]dris|[iİ]lyas|jesus|christ|moses|abraham|joseph|david|solomon|noah|adam|john\s+the\s+baptist|jonah|aaron|isaac|ishmael|jacob|elijah)(?=$|[^\p{L}])/iu;
      const ISLAMIC_CONTEXT_RE =
        /(?:^|[^\p{L}])(?:muhamm?[ae][dt]|mohamm?[ae][dt]|resulullah|mekke|mecca|medine|medina|hira|hicaz|hijaz|kabe|kaaba|hicret|hijra|[iİ]slam)(?=$|[^\p{L}])/iu;

      const isProphetMuhammadScene = (sceneText: string): boolean => {
        if (EXPLICIT_MUHAMMAD_RE.test(sceneText)) return true;
        if (OTHER_PROPHET_RE.test(sceneText)) return false;
        if (
          GENERIC_PROPHET_RE.test(sceneText) &&
          (ISLAMIC_CONTEXT_RE.test(sceneText) || ISLAMIC_CONTEXT_RE.test(documentaryContext))
        ) {
          return true;
        }
        return false;
      };

      const PRE_9TH_CENTURY_RE =
        /(?:^|[^\p{L}\d])(?:[1-8]\.\s*(?:yüzyıl|yy)|(?:[1-8](?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth)[\s-]+century|(?:ms|m\.s\.|ce|ad)\s*[1-7]\d{2}|[1-7]\d{2}\s*(?:ce|ad|yılı(?:nda)?|'ler|'lü|'lar)|m\.?ö\.?|bce|bc)(?=$|[^\p{L}\d])/iu;
      const NINTH_OR_LATER_RE =
        /(?:^|[^\p{L}\d])(?:(?:9|[12]\d)\.\s*(?:yüzyıl|yy)|(?:9th|[12]\d(?:st|nd|rd|th)|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenty-first)[\s-]+century|(?:ms|m\.s\.|ce|ad)?\s*(?:[89]\d{2}|[12]\d{3}))(?=$|[^\p{L}\d])/iu;

      const isPreNinthCenturyScene = (
        era: string,
        title: string,
        promptText: string,
        transcript: string
      ): boolean => {
        const cleanEra = String(era || '').trim();
        if (cleanEra) {
          if (NINTH_OR_LATER_RE.test(cleanEra)) return false;
          if (PRE_9TH_CENTURY_RE.test(cleanEra) || /\b[1-7]\d{2}\b/.test(cleanEra)) return true;
        }
        const combined = `${title} ${promptText} ${transcript}`;
        if (NINTH_OR_LATER_RE.test(combined)) return false;
        return PRE_9TH_CENTURY_RE.test(combined);
      };

      const HAS_EXPLICIT_ERA_IN_PROMPT_RE =
        /\b(?:\d{1,2}(?:st|nd|rd|th)[\s-]+century|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenty-first)[\s-]+century|\d{3,4}\s*(?:ce|bce|bc|ad)\b|(?:ce|ad|bc|bce)\s*\d{3,4}\b|(?:in|circa|c\.|around|year|early|mid-|late)\s+(?:[1-9]\d{2}|1\d{3}|20[0-2]\d)\b|(?:1[1-9]\d{2}s|19\d{2}|20[0-2]\d)\b)/i;

      const HAS_HUMAN_SUBJECT_RE =
        /\b(?:man|men|woman|women|person|people|crowd|villagers?|merchants?|soldiers?|warriors?|scholars?|scribes?|priests?|pilgrims?|travelers?|elders?|kings?|rulers?|prophets?|figure|figures|arab|bedouin|shepherd|family|child|children|nomads?|caravan\s+leaders?)\b/i;

      // Uses exported v4.0-A `extractEnglishEraTag` from ./server/motionTextSanitizer.ts
      // (fixes dotted-thousand 300.000 -> 300 BCE and M.Ö.–M.S. range CE/BCE parsing bugs).

      // Deterministic sanitizer enforcing all Nano Banana / Gemini rules even if LLM slips a term
      const sanitizeDocumentaryPrompt = (
        rawPrompt: string,
        sceneTitle = '',
        sceneTranscript = '',
        sceneEra = ''
      ): string => {
        let p = String(rawPrompt || '')
          .replace(/\s+/g, ' ')
          .trim();

        // 1. Strip any negative "no ..." or "without ..." clauses (forbidden by Rule 3)
        p = p.replace(
          /(?:^|[.,;]\s*|\s+)(?:no|without)\s+(?:text|watermarks?|black\s+bars?|letterbox(?:ing|ed)?|borders?|frames?|vignettes?|anachronisms?|eyeglasses|spectacles|glasses|glass\s+lamps?|kerosene\s+lamps?|gas\s+lamps?|electric(?:ity|\s+lights?|\s+lamps?)?|printed\s+books?|modern\s+[a-z][a-z\s-]{0,28}|contemporary\s+[a-z][a-z\s-]{0,28}|logos?|captions?|subtitles?|signatures?|artifacts?|people|crowds?|face|faces|facial\s+features?|diacritics?|diacritical\s+marks?|harakat|vowel\s+marks?|vowels?)\b/gi,
          ''
        );
        // Catch any remaining comma-delimited ", no <short phrase>" tails
        p = p.replace(/,\s*no\s+[a-z0-9][a-z0-9\s-]{1,32}(?=,|\.|$)/gi, '');

        // 2. Strip English text/document/archival-record triggers so AI images are 100% text-free
        p = stripAiImageTextTriggers(p);

        // 2b. Replace cinema/film multi-word triggers with documentary photography equivalents
        p = p
          .replace(/\b(?:cinematic\s+)?(?:film\s+still|film\s+frame|movie\s+still|movie\s+frame|cinema\s+frame)\b/gi, 'historical documentary photograph')
          .replace(/\bcinematic\s+lighting\b/gi, 'natural lighting')
          .replace(/\bcinematic\s+shot\b/gi, 'documentary photograph')
          .replace(/\bcinematic\s+view\b/gi, 'wide-angle documentary photograph')
          .replace(/\bcinematic\s+photograph(?:y)?\b/gi, 'documentary photograph')
          .replace(/\bcinematography\b/gi, 'editorial documentary photography')
          // Strip remaining banned cinema/frame words (Rule 1)
          .replace(/\b(?:cinematic|cinema|movie|movies|film|films|anamorphic|widescreen|letterbox(?:ed|ing)?|black\s+bars?|borders?|vignette(?:d|ing)?|screenshots?)\b/gi, '')
          // Strip banned aspect ratio & resolution words (Rule 1)
          .replace(/\b(?:16\s*:\s*9|aspect\s+ratio|1k|2k|4k|8k|resolution|uhd|hd)\b/gi, '');

        // 3. Enforce strict rear-view ("from behind") framing ONLY for Prophet Muhammad scenes
        const isProphetScene = isProphetMuhammadScene(`${sceneTitle} ${p} ${sceneTranscript}`);
        if (isProphetScene) {
          // Remove any accidental front-facing or facial descriptions positively
          p = p
            .replace(/\b(?:front[\s-]*view|facing\s+the\s+camera|looking\s+at\s+the\s+camera|side\s+profile|close-up\s+portrait|portrait)\b/gi, 'rear-view photograph from behind')
            .replace(/\bwith\s+(?:a\s+)?(?:weathered|serene|calm|contemplative|bearded|aged|wise|kind|solemn|earnest)?\s*(?:face|expression|facial\s+expression|eyes|beard)(?:\s+and\s+(?:a\s+)?(?:grey|dark|short|long|neatly\s+trimmed)?\s*(?:beard|eyes|expression))?\b/gi, '')
            .replace(/\b(?:facial\s+features?|facial\s+expression)\b/gi, '');

          if (!/\bfrom\s+behind\b/i.test(p)) {
            if (/\bphotograph\b/i.test(p)) {
              p = p.replace(
                /\b(photograph)\b/i,
                '$1 from behind, back turned away from the camera,'
              );
            } else {
              p = `Rear-view historical documentary photograph from behind, back turned away from the camera, ${p}`;
            }
          }
        }

        // 4. Enforce "unvocalized Arabic" for any Arabic script/word mention before the 9th century (< 800 CE)
        if (isPreNinthCenturyScene(sceneEra, sceneTitle, p, sceneTranscript)) {
          if (/\barabic\b/i.test(p) && !/\bunvocalized\s+(?:early\s+)?arabic\b/i.test(p)) {
            p = p.replace(
              /\b(?:(early|ancient|archaic|classical|handwritten|carved|engraved)\s+)?arabic\b/gi,
              (_m, adj) => (adj ? `${adj} unvocalized Arabic` : 'unvocalized Arabic')
            );
          } else if (
            !/\bunvocalized\s+arabic\b/i.test(p) &&
            /\b(?:kufic|hijazi\s+script|islamic\s+calligraphy|quranic\s+(?:manuscript|script|scroll|text|calligraphy))\b/i.test(p)
          ) {
            p = p.replace(
              /\b(kufic|hijazi\s+script|islamic\s+calligraphy|quranic\s+(?:manuscript|script|scroll|text|calligraphy))\b/i,
              'unvocalized Arabic $1'
            );
          }
        }

        // 5. Remove any existing full-frame edge-to-edge suffix so we can inject missing era & append cleanly once
        p = p.replace(/(?:,\s*|\.\s*|\s+)?full[\s-]*frame\s+edge[\s-]*to[\s-]*edge\s+photograph\.?$/i, '');

        // 6. Enforce explicit historical century/year INSIDE the prompt itself so Nano Banana never renders modern attire/surroundings
        if (!HAS_EXPLICIT_ERA_IN_PROMPT_RE.test(p)) {
          const eraTag = extractEnglishEraTag(sceneEra, `${sceneTranscript} ${documentaryContext} ${styleDirection}`);
          if (eraTag) {
            const periodClause = HAS_HUMAN_SUBJECT_RE.test(p)
              ? `authentic ${eraTag} period attire and historical environment`
              : `authentic ${eraTag} historical period setting`;
            p = p ? `${p}, ${periodClause}` : `Realistic historical documentary photograph, ${periodClause}`;
          }
        }

        // 7. Normalize punctuation & whitespace artifacts after stripping
        p = p
          .replace(/\s+([,.;:])/g, '$1')
          .replace(/,\s*,+/g, ',')
          .replace(/\.\s*,/g, ',')
          .replace(/,\s*\./g, '.')
          .replace(/^[,.;:\s-]+/, '')
          .replace(/[,.;:\s-]+$/, '')
          .replace(/\b(photograph|documentary|historical|unvocalized)\s+\1\b/gi, '$1')
          .replace(/\s{2,}/g, ' ')
          .trim();

        if (!p) {
          p = isProphetScene
            ? 'Wide-angle historical documentary photograph from behind, back turned away from the camera, natural lighting and weathered historical textures'
            : 'Authentic editorial documentary photograph with natural lighting and weathered historical textures';
        }

        return `${p}, full-frame edge-to-edge photograph`;
      };

      const sanitizeAiVideoPrompt = (
        rawPrompt: string,
        sceneTitle = '',
        sceneTranscript = '',
        sceneEra = ''
      ): string => {
        let p = String(rawPrompt || '')
          .replace(/\s+/g, ' ')
          .trim();

        // Strip English text/document triggers from AI video prompts too
        p = stripAiImageTextTriggers(p);

        // Strip negative clauses
        p = p.replace(
          /(?:^|[.,;]\s*|\s+)(?:no|without)\s+(?:text|watermarks?|black\s+bars?|letterbox(?:ing|ed)?|borders?|frames?|vignettes?|anachronisms?|eyeglasses|modern\s+[a-z][a-z\s-]{0,28}|face|faces|diacritics?|harakat)\b/gi,
          ''
        );
        p = p.replace(/,\s*no\s+[a-z0-9][a-z0-9\s-]{1,32}(?=,|\.|$)/gi, '');

        // Prophet Muhammad rear-view rule
        const isProphetScene = isProphetMuhammadScene(`${sceneTitle} ${p} ${sceneTranscript}`);
        if (isProphetScene && !/\bfrom\s+behind\b/i.test(p)) {
          p = `Slow tracking camera shot from behind, back turned away from the camera, ${p}`;
        }

        // Pre-9th-century unvocalized Arabic rule
        if (isPreNinthCenturyScene(sceneEra, sceneTitle, p, sceneTranscript)) {
          if (/\barabic\b/i.test(p) && !/\bunvocalized\s+(?:early\s+)?arabic\b/i.test(p)) {
            p = p.replace(
              /\b(?:(early|ancient|archaic|classical|handwritten)\s+)?arabic\b/gi,
              (_m, adj) => (adj ? `${adj} unvocalized Arabic` : 'unvocalized Arabic')
            );
          }
        }

        // Ensure explicit historical era inside video prompt
        if (!HAS_EXPLICIT_ERA_IN_PROMPT_RE.test(p)) {
          const eraTag = extractEnglishEraTag(sceneEra, `${sceneTranscript} ${documentaryContext}`);
          if (eraTag) {
            p = p
              ? `${p}, authentic ${eraTag} historical period environment and attire`
              : `Slow cinematic dolly shot through an authentic ${eraTag} historical setting`;
          }
        }

        // Ensure explicit camera motion cue if missing
        if (!p) {
          p = 'Slow cinematic dolly shot through an authentic historical documentary environment with natural lighting';
        } else if (
          !/\b(?:dolly|tracking|pan(?:ning)?|tilt(?:ing)?|aerial|gliding|crane|push-in|pull-back|slow\s+motion|camera\s+moves?)\b/i.test(
            p
          )
        ) {
          p = `Slow cinematic dolly shot of ${p.charAt(0).toLowerCase()}${p.slice(1)}`;
        }

        return p
          .replace(/\s+([,.;:])/g, '$1')
          .replace(/,\s*,+/g, ',')
          .replace(/\s{2,}/g, ' ')
          .trim();
      };

      const sanitizeStockQueries = (
        rawQueries: unknown,
        sceneTitle: string,
        sceneEra: string
      ): string[] => {
        const list = Array.isArray(rawQueries)
          ? rawQueries
              .map((q) => String(q || '').replace(/\s+/g, ' ').trim())
              .filter((q) => q.length >= 3)
              .slice(0, 3)
          : [];
        if (list.length >= 2) return list;

        const asciiTitle = sanitizeProjectSlug(sceneTitle).replace(/_/g, ' ').trim();
        const eraTag = extractEnglishEraTag(sceneEra, documentaryContext);
        const fallbacks = [
          list[0],
          eraTag ? `ancient historical ruins ${eraTag.replace(/\([^)]*\)/g, '').trim()}` : 'ancient stone ruins aerial',
          asciiTitle && asciiTitle.length >= 4 ? `historical ${asciiTitle}` : 'ancient manuscript parchment candlelight',
        ].filter((q): q is string => Boolean(q && q.trim().length >= 3));
        return Array.from(new Set(fallbacks)).slice(0, 3);
      };

      const sanitizeMotionSpec = (
        rawSpec: RawMotionSpec | undefined,
        sceneTitle: string,
        sceneTranscript: string,
        sceneEra: string
      ): NormalizedMotionSpec => {
        const cleanTitle = sanitizeMotionTitle(sceneTitle, 72);
        const cleanEra = sanitizeMotionTitle(sceneEra, 48);
        const rawTemplate = String(rawSpec?.template || '').trim() as MotionTemplateServer;
        if (!VALID_MOTION_TEMPLATES.has(rawTemplate)) {
          return buildSmartFallbackMotionSpec(cleanTitle, sceneTranscript, cleanEra);
        }
        const template: MotionTemplateServer = rawTemplate;
        const d = (rawSpec?.data && typeof rawSpec.data === 'object' ? rawSpec.data : {}) as Record<
          string,
          unknown
        >;

        const sharedBackdropFields: Record<string, unknown> = {};
        if (typeof d.imagePath === 'string' && d.imagePath.trim()) {
          sharedBackdropFields.imagePath = d.imagePath.trim();
        }
        if (typeof d.backgroundImage === 'string' && d.backgroundImage.trim()) {
          sharedBackdropFields.backgroundImage = d.backgroundImage.trim();
        }
        if (typeof d.leftImagePath === 'string' && d.leftImagePath.trim()) {
          sharedBackdropFields.leftImagePath = d.leftImagePath.trim();
        }
        if (typeof d.rightImagePath === 'string' && d.rightImagePath.trim()) {
          sharedBackdropFields.rightImagePath = d.rightImagePath.trim();
        }
        if (d.needsAiBackdrop === true) {
          sharedBackdropFields.needsAiBackdrop = true;
        }
        if (typeof d.visualPrompt === 'string' && d.visualPrompt.trim()) {
          sharedBackdropFields.visualPrompt = truncateAtCleanBoundary(d.visualPrompt.trim(), 280);
        }

        if (template === 'living_photo') {
          const rawActors = Array.isArray(d.actors) ? d.actors : [];
          const cleanActors: Array<Record<string, unknown>> = [];
          for (const item of rawActors) {
            if (!item || typeof item !== 'object') continue;
            const obj = item as Record<string, unknown>;
            const rawType = String(obj.type || '').trim().toLowerCase();
            if (!VALID_CINEMA_ACTOR_TYPES.has(rawType)) continue;
            if (isShipActorType(rawType) && !isShipAllowedForText(sceneTitle, sceneTranscript)) {
              console.warn(`[sanitizeMotionSpec] 'ship' aktörü reddedildi (denizcilik dışı sahne): "${sceneTitle}"`);
              continue;
            }
            const entry: Record<string, unknown> = { type: rawType };
            if (Number.isFinite(Number(obj.count))) {
              entry.count = Math.max(1, Math.min(24, Math.round(Number(obj.count))));
            }
            if (Number.isFinite(Number(obj.x))) {
              entry.x = Number(obj.x);
            }
            if (Number.isFinite(Number(obj.y))) {
              entry.y = Number(obj.y);
            }
            if (obj.direction === -1 || obj.direction === 'left') {
              entry.direction = -1;
            } else if (obj.direction === 1 || obj.direction === 'right') {
              entry.direction = 1;
            }
            if (Number.isFinite(Number(obj.scale))) {
              entry.scale = Math.max(0.3, Math.min(2.5, Number(obj.scale)));
            }
            if (Number.isFinite(Number(obj.speed))) {
              entry.speed = Math.max(0.2, Math.min(3.0, Number(obj.speed)));
            }
            if (typeof obj.color === 'string' && obj.color.trim()) {
              entry.color = obj.color.trim().slice(0, 32);
            }
            if (typeof obj.soaring === 'boolean') {
              entry.soaring = obj.soaring;
            }
            if (typeof obj.style === 'string' && obj.style.trim()) {
              entry.style = obj.style.trim().toLowerCase().slice(0, 32);
            }
            if (typeof obj.species === 'string' && obj.species.trim()) {
              const sp = obj.species.trim().toLowerCase();
              if (sp === 'gazelle' || sp === 'horse' || sp === 'wolf' || sp === 'bull') {
                entry.species = sp;
              }
            }
            if (typeof obj.mode === 'string' && obj.mode.trim()) {
              const md = obj.mode.trim().toLowerCase();
              if (
                md === 'god_rays' ||
                md === 'clouds' ||
                md === 'mist' ||
                md === 'water_shimmer' ||
                md === 'starfall'
              ) {
                entry.mode = md;
              }
            }
            if (Number.isFinite(Number(obj.wind))) {
              entry.wind = Math.max(-2, Math.min(2, Number(obj.wind)));
            }
            if (Number.isFinite(Number(obj.intensity))) {
              entry.intensity = Math.max(0.15, Math.min(2.0, Number(obj.intensity)));
            }
            if (Number.isFinite(Number(obj.emberCount))) {
              entry.emberCount = Math.max(8, Math.min(120, Math.round(Number(obj.emberCount))));
            }
            cleanActors.push(entry);
            if (cleanActors.length >= 4) break;
          }

          const actorContextBlob = [
            cleanTitle,
            cleanEra,
            sceneTranscript,
            String(d.visualPrompt || ''),
            String(d.title || d.headline || ''),
          ]
            .filter(Boolean)
            .join(' ');
          const filteredActors = filterSceneActorsForContext(cleanActors, actorContextBlob);

          const rawPos = String(d.badgePosition || '').trim().toLowerCase();
          const rawTone = String(d.lightingTone || '').trim().toLowerCase();
          const lightingTone =
            rawTone === 'warm' || rawTone === 'cool' || rawTone === 'neutral' ? rawTone : 'golden';
          const lpEra = sanitizeCleanEraBadge(d.era || d.year || d.eraLabel || cleanEra, 56);
          const badgePosition =
            !lpEra || rawPos === 'hidden' || rawPos === 'none' ? 'hidden' : 'top_right';

          return {
            template: 'living_photo',
            data: {
              ...sharedBackdropFields,
              era: lpEra,
              title: '',
              subtitle: '',
              showTitleCard: false,
              badgePosition,
              lightingTone,
              ...(d.waterShimmer === true ? { waterShimmer: true } : {}),
              actors: filteredActors,
            },
          };
        }

        if (template === 'annotated_photo') {
          const rawCallouts = Array.isArray(d.callouts) ? d.callouts : [];
          const callouts = rawCallouts
            .map((c, idx) => {
              const obj = c as { x?: unknown; y?: unknown; label?: unknown; detail?: unknown };
              const label = sanitizeMotionTitle(obj?.label, 54);
              if (!label) return null;
              const rawX = Number(obj?.x);
              const rawY = Number(obj?.y);
              const x = Number.isFinite(rawX)
                ? Math.max(12, Math.min(88, Math.round(rawX)))
                : 28 + idx * 22;
              const y = Number.isFinite(rawY)
                ? Math.max(18, Math.min(82, Math.round(rawY)))
                : 44 + (idx % 2) * 18;
              const detail = sanitizeMotionSubtitle(obj?.detail, 120);
              return { x, y, label, ...(detail ? { detail } : {}) };
            })
            .filter((x): x is { x: number; y: number; label: string; detail?: string } => Boolean(x))
            .slice(0, 3);
          const fallbackCallouts: Array<{ x: number; y: number; label: string; detail?: string }> = [];
          if (cleanTitle) {
            const safeDet = sanitizeMotionSubtitle(sceneTranscript, 110);
            fallbackCallouts.push({
              x: 32,
              y: 46,
              label: cleanTitle,
              ...(safeDet ? { detail: safeDet } : {}),
            });
          }
          if (cleanEra && cleanEra !== cleanTitle) {
            fallbackCallouts.push({
              x: 68,
              y: 40,
              label: cleanEra,
              detail: 'Dönemin özgün mimari ve kültürel izleri.',
            });
          }
          const finalCallouts = callouts.length >= 2 ? callouts : fallbackCallouts;
          return {
            template: 'annotated_photo',
            data: {
              ...sharedBackdropFields,
              badge: sanitizeMotionTitle(d.badge || d.era || cleanEra, 56),
              title: sanitizeMotionTitle(d.title || cleanTitle, 72),
              callouts: finalCallouts,
            },
          };
        }

        if (template === 'parallax_stage') {
          const rawAtmos = String(d.atmosphere || 'dust_rays').trim().toLowerCase();
          const atmosphere = VALID_PARALLAX_ATMOS.has(rawAtmos) ? rawAtmos : 'dust_rays';
          const layout = d.layout === 'left' ? 'left' : 'bottom';
          const psEra = sanitizeCleanEraBadge(d.era || d.year || d.eraLabel || cleanEra, 56);
          return {
            template: 'parallax_stage',
            data: {
              ...sharedBackdropFields,
              atmosphere,
              era: psEra,
              title: '',
              subtitle: '',
              showTitleCard: false,
              badgePosition: psEra ? 'top_right' : 'hidden',
              layout,
            },
          };
        }

        if (template === 'split_compare') {
          const leftPoints = (Array.isArray(d.leftPoints) ? d.leftPoints : [])
            .map((p) => truncateAtCleanBoundary(String(p || '').trim(), 96))
            .filter(Boolean)
            .slice(0, 4);
          const rightPoints = (Array.isArray(d.rightPoints) ? d.rightPoints : [])
            .map((p) => truncateAtCleanBoundary(String(p || '').trim(), 96))
            .filter(Boolean)
            .slice(0, 4);
          if (leftPoints.length === 0 || rightPoints.length === 0) {
            return buildSmartFallbackMotionSpec(cleanTitle, sceneTranscript, cleanEra);
          }
          return {
            template: 'split_compare',
            data: {
              ...sharedBackdropFields,
              era: sanitizeMotionTitle(d.era || cleanEra, 52) || 'KARŞILAŞTIRMALI ANALİZ',
              title: sanitizeMotionTitle(d.title || cleanTitle, 76),
              leftTitle: sanitizeMotionTitle(d.leftTitle, 48) || 'Önceki Dönem',
              leftSubtitle: sanitizeMotionTitle(d.leftSubtitle, 44),
              leftPoints,
              rightTitle: sanitizeMotionTitle(d.rightTitle, 48) || 'Yeni Dönem',
              rightSubtitle: sanitizeMotionTitle(d.rightSubtitle, 44),
              rightPoints,
              verdict: sanitizeMotionSubtitle(d.verdict, 145),
            },
          };
        }

        if (template === 'cinematic_scene') {
          const rawTheme = String(d.theme || '').trim() as CinematicSceneThemeServer;
          const theme: CinematicSceneThemeServer = VALID_CINEMATIC_THEMES_SERVER.has(rawTheme)
            ? rawTheme
            : detectCinematicThemeServer(`${cleanTitle} ${cleanEra} ${sceneTranscript}`);
          const headline = sanitizeMotionTitle(d.headline || d.title || cleanTitle, 54);
          return {
            template: 'cinematic_scene',
            data: {
              ...sharedBackdropFields,
              theme,
              eraLabel: sanitizeMotionTitle(d.eraLabel || cleanEra, 48),
              headline,
              subtext: '',
              keywords: [],
            },
          };
        }

        if (template === 'data_chart') {
          const chartType =
            d.chartType === 'line' || d.chartType === 'bar' || d.chartType === 'counter'
              ? d.chartType
              : 'bar';
          const rawItems = Array.isArray(d.items) ? d.items : [];
          const items = rawItems
            .map((it) => {
              const obj = it as { label?: unknown; value?: unknown };
              const label = truncateAtCleanBoundary(String(obj?.label || '').trim(), 36);
              const value = Number(obj?.value);
              return label && Number.isFinite(value) ? { label, value } : null;
            })
            .filter((x): x is { label: string; value: number } => Boolean(x))
            .slice(0, 8);
          // Require real quantitative data (at least 1 for counter, at least 2 for bar/line); never emit fake Dönem I/II/III
          const minItems = chartType === 'counter' ? 1 : 2;
          if (items.length < minItems) {
            return buildSmartFallbackMotionSpec(cleanTitle, sceneTranscript, cleanEra);
          }
          return {
            template: 'data_chart',
            data: {
              ...sharedBackdropFields,
              title: sanitizeMotionTitle(d.title || cleanTitle, 72),
              subtitle: sanitizeMotionTitle(d.subtitle || cleanEra, 64),
              chartType,
              unit: String(d.unit || '').trim(),
              items,
            },
          };
        }

        if (template === 'timeline_bar') {
          const rawEvents = Array.isArray(d.events) ? d.events : [];
          const events = rawEvents
            .map((ev) => {
              const obj = ev as { year?: unknown; label?: unknown; highlight?: unknown };
              const year = truncateAtCleanBoundary(String(obj?.year || '').trim(), 24);
              const label = truncateAtCleanBoundary(String(obj?.label || '').trim(), 48);
              if (!year && !label) return null;
              return {
                year: year || cleanEra || 'Dönem',
                label: label || cleanTitle,
                ...(obj?.highlight ? { highlight: true } : {}),
              };
            })
            .filter((x): x is { year: string; label: string; highlight?: boolean } => Boolean(x))
            .slice(0, 7);
          if (events.length < 2) {
            return buildSmartFallbackMotionSpec(cleanTitle, sceneTranscript, cleanEra);
          }
          return {
            template: 'timeline_bar',
            data: {
              ...sharedBackdropFields,
              title: sanitizeMotionTitle(d.title || cleanTitle, 72),
              events,
            },
          };
        }

        if (template === 'route_map') {
          const rawStops = Array.isArray(d.stops) ? d.stops : [];
          const stops = rawStops
            .map((st, sIdx) => {
              const obj = st as { name?: unknown; year?: unknown; x?: unknown; y?: unknown };
              const name = truncateAtCleanBoundary(String(obj?.name || '').trim(), 44);
              if (!name) return null;
              const rawX = Number(obj?.x);
              const rawY = Number(obj?.y);
              const x = Number.isFinite(rawX)
                ? Math.max(8, Math.min(92, Math.round(rawX)))
                : Math.min(85, 20 + sIdx * 22);
              const y = Number.isFinite(rawY)
                ? Math.max(12, Math.min(88, Math.round(rawY)))
                : 50;
              const year = truncateAtCleanBoundary(String(obj?.year || '').trim(), 24);
              return {
                name,
                ...(year ? { year } : {}),
                x,
                y,
              };
            })
            .filter((x): x is { name: string; year?: string; x: number; y: number } => Boolean(x))
            .slice(0, 8);
          // Strict guard: only keep route_map if >= 2 real, non-placeholder geographic stops exist!
          if (!isValidRealGeoStopsServer(stops, cleanTitle)) {
            return buildSmartFallbackMotionSpec(cleanTitle, sceneTranscript, cleanEra);
          }
          return {
            template: 'route_map',
            data: {
              ...sharedBackdropFields,
              title: sanitizeMotionTitle(d.title || cleanTitle, 72),
              region: sanitizeMotionTitle(d.region || cleanEra, 56) || 'Tarihsel Coğrafya',
              stops,
            },
          };
        }

        // highlighter_doc (clean full-sentence / full-word boundaries + semantic payload highlight audit!)
        const rawExcerpt = String(d.excerpt || d.quote || '').trim();
        const excerpt = rawExcerpt
          ? truncateAtCleanBoundary(rawExcerpt, 220)
          : truncateAtCleanBoundary(sceneTranscript || cleanTitle, 210) || cleanTitle;
        const rawHighlightCandidates: string[] = [];
        if (Array.isArray(d.highlights)) {
          for (const h of d.highlights) {
            const s = String(h || '').trim();
            if (s) rawHighlightCandidates.push(s);
          }
        }
        for (const aliasKey of ['highlight', 'highlightText', 'highlightWords'] as const) {
          const val = d[aliasKey];
          if (typeof val === 'string' && val.trim()) {
            rawHighlightCandidates.push(val.trim());
          } else if (Array.isArray(val)) {
            for (const h of val) {
              const s = String(h || '').trim();
              if (s) rawHighlightCandidates.push(s);
            }
          }
        }
        const rawHighlights = rawHighlightCandidates.slice(0, 4);
        const highlights = extractCleanHighlightsForExcerpt(excerpt, rawHighlights, cleanTitle);
        const paperStyle =
          d.paperStyle === 'parchment_dark' ? 'parchment_dark' : 'archive_light';
        return {
          template: 'highlighter_doc',
          data: {
            ...sharedBackdropFields,
            sourceLabel: sanitizeMotionTitle(d.sourceLabel || cleanEra || cleanTitle, 64),
            excerpt,
            highlights,
            paperStyle,
          },
        };
      };

      const normalizeWindowScenes = (
        items: RawSceneItem[],
        subSegs: IndexedSegmentAnchor[],
        subStartIdx: number,
        subEndIdx: number,
        winStart: number,
        winEnd: number,
        fallbackLabelStart: number
      ): NormalizedScene[] => {
        const anchored = normalizeBlockScenesBySegmentIndex(
          items,
          subSegs,
          subStartIdx,
          subEndIdx,
          winStart,
          winEnd
        );

        return anchored.map(({ item, startSegIdx, endSegIdx, startSec, endSec, durationSec, transcriptSnippet }, idx) => {
          const cleanTitle =
            String(item.title || '')
              .replace(/^\d+\s*[.):\-]\s*/, '')
              .trim() || `Sahne ${fallbackLabelStart + idx}`;
          const sceneSegText = subSegs
            .filter((seg) => seg.segIdx >= startSegIdx && seg.segIdx <= endSegIdx)
            .map((seg) => seg.text)
            .join(' ');
          const cleanEra = String(item.era || '').trim();

          if (!isHybridMode) {
            return {
              title: cleanTitle,
              era: cleanEra,
              startSegIdx,
              endSegIdx,
              startSec,
              endSec,
              durationSec,
              transcriptSnippet,
              imagePrompt: sanitizeDocumentaryPrompt(item.imagePrompt || '', cleanTitle, sceneSegText, cleanEra),
            };
          }

          const rawType = String(item.mediaType || '').trim() as SceneMediaTypeServer;
          let mediaType: SceneMediaTypeServer = VALID_MEDIA_TYPES.has(rawType)
            ? rawType
            : 'ai_image';
          if (!allowAiVideoInPlan && mediaType === 'ai_video') {
            mediaType =
              flowCfg.sceneRatios.motion_graphic >= flowCfg.sceneRatios.stock_video
                ? 'motion_graphic'
                : 'stock_video';
          }
          const rawMotion = String(item.cameraMotion || '').trim() as CameraMotionServer;
          const cameraMotion: CameraMotionServer = VALID_CAMERA_MOTION_SET.has(rawMotion)
            ? rawMotion
            : VALID_CAMERA_MOTIONS[idx % VALID_CAMERA_MOTIONS.length];

          const imagePrompt =
            mediaType === 'ai_video'
              ? sanitizeAiVideoPrompt(item.imagePrompt || '', cleanTitle, sceneSegText, cleanEra)
              : sanitizeDocumentaryPrompt(item.imagePrompt || '', cleanTitle, sceneSegText, cleanEra);

          const rawValidStockQueries = Array.isArray(item.stockQueries)
            ? item.stockQueries.map((q) => String(q || '').trim()).filter((q) => q.length >= 3)
            : [];
          const hasAiStockQueries = rawValidStockQueries.length >= 2;
          const stockQueries =
            mediaType === 'stock_video' || mediaType === 'stock_image'
              ? sanitizeStockQueries(item.stockQueries, cleanTitle, cleanEra)
              : rawValidStockQueries.length > 0
                ? sanitizeStockQueries(item.stockQueries, cleanTitle, cleanEra)
                : undefined;

          const hasAiMotionSpec = Boolean(
            item.motionSpec &&
              VALID_MOTION_TEMPLATES.has(String(item.motionSpec.template || '').trim() as MotionTemplateServer) &&
              item.motionSpec.data &&
              typeof item.motionSpec.data === 'object' &&
              Object.keys(item.motionSpec.data).length > 0
          );
          const motionSpec =
            mediaType === 'motion_graphic'
              ? sanitizeMotionSpec(item.motionSpec, cleanTitle, sceneSegText, cleanEra)
              : undefined;

          return {
            title: cleanTitle,
            era: cleanEra,
            startSegIdx,
            endSegIdx,
            startSec,
            endSec,
            durationSec,
            transcriptSnippet,
            imagePrompt,
            mediaType,
            ...(isStaticMediaType(mediaType) ? { cameraMotion } : {}),
            ...(stockQueries ? { stockQueries } : {}),
            ...(motionSpec ? { motionSpec } : {}),
            _aiMotionSpecProvided: hasAiMotionSpec,
            _aiStockQueriesProvided: hasAiStockQueries,
          };
        });
      };

      const parseJsonScenes = (text: string): RawSceneItem[] => {
        const parsed = parseJsonArrayFromLlmResponse<RawSceneItem>(text || '[]');
        return parsed.filter(
          (item) =>
            item &&
            ((typeof item.imagePrompt === 'string' && item.imagePrompt.trim()) ||
              (isHybridMode && typeof item.title === 'string' && item.title.trim()))
        );
      };

      const llmConfig = resolveLlmConfigFromRequest(req);

      // Stage 4: If JSON parsing still fails after 3-stage armored recovery, retry once automatically
      let mainModelUsed = '';
      let rawItems: RawSceneItem[] = [];
      const maxJsonAttempts = 2;
      for (let attempt = 1; attempt <= maxJsonAttempts; attempt++) {
        const { response, modelUsed } = await generateContentWithKeyAndModelFailover({
          keyPool,
          requestedModel: model,
          contents: prompt,
          label: attempt > 1 ? `${logLabel}:json-retry` : logLabel,
          prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
          llmConfig,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: sceneResponseSchema,
          },
        });
        mainModelUsed = modelUsed;
        try {
          rawItems = parseJsonScenes(response.text ?? '[]');
          break;
        } catch (parseErr) {
          if (attempt < maxJsonAttempts) {
            console.warn(
              `[UYARI] JSON bozuk geldi, 1 kez yeniden deneniyor... (${logLabel}: ${parseErr instanceof Error ? parseErr.message : String(parseErr)})`
            );
            continue;
          }
          throw parseErr;
        }
      }
      if (rawItems.length === 0) {
        const emptyResErr = new Error(
          'Hydrogen bu bölüm için sahne planı döndürmedi. Lütfen tekrar deneyin.'
        ) as Error & { status?: number };
        emptyResErr.status = 500;
        throw emptyResErr;
      }

      const initialScenes = normalizeWindowScenes(
        rawItems,
        orderedBlockSegs,
        resolvedBlockStartIdx,
        resolvedBlockEndIdx,
        safeStart,
        safeEnd,
        firstNum
      );

      // Automatic split & anti-clone protection (Module 2 — Zero 11s/18s Clone Trap):
      // 1) NEVER split healthy scenes within `maxSec * 1.15` just because of `ai_video` (11.5s)
      //    or static image (18.5s) duration limits! Instead, Pass 3 (`rebalanceSceneMediaTypes`)
      //    swaps/reassigns media types cleanly so >11.5s scenes never get `ai_video` and >18.5s
      //    scenes never get static images without cloning any scene.
      // 2) Priority Giant-Scene AI Repair: scenes exceeding `Math.max(maxSec * 1.8, 35)` are
      //    automatically re-planned via targeted LLM call for their exact transcript slice.
      // 3) Deterministic fallback split ONLY runs as a last resort when `durationSec > maxSec * 1.5`
      //    AND AI repair/split failed!
      const framingFallbacks = [
        { suffix: ' (Geniş Plan)', prefix: 'Wide-angle historical documentary photograph, ' },
        { suffix: ' (Orta Plan)', prefix: 'Medium shot historical documentary photograph capturing subjects and authentic period atmosphere, ' },
        { suffix: ' (Yakın Detay)', prefix: 'Close-up historical documentary photograph focusing on authentic weathered textures and period objects, ' },
        { suffix: ' (Alternatif Açı)', prefix: 'Low-angle authentic editorial documentary photograph, ' },
      ];

      const SAFE_NO_SPLIT_LIMIT_SEC = Number((maxSec * 1.15).toFixed(2));
      const FALLBACK_SPLIT_HARD_MIN_SEC = Number((maxSec * 1.5).toFixed(2));

      const enforceDeterministicCap = (
        sc: NormalizedScene,
        reasonNote?: string
      ): NormalizedScene[] => {
        // NEVER clone-split healthy scenes <= maxSec * 1.5!
        if (sc.durationSec <= FALLBACK_SPLIT_HARD_MIN_SEC + 1e-6) return [sc];
        const rawParts = Math.max(2, Math.ceil(sc.durationSec / maxSec));
        const availableSegs = Math.max(2, sc.endSegIdx - sc.startSegIdx + 1);
        const safeParts = Math.min(rawParts, availableSegs, 24);
        console.warn(
          `[/${logLabel}] WARN: last-resort deterministic fallback split (${safeParts} parts, target <= ${maxSec}s for giant "${sc.title}", ${sc.durationSec.toFixed(1)}s > ${FALLBACK_SPLIT_HARD_MIN_SEC}s).`
        );
        const subRanges = splitAnchoredSceneSegmentRange(sc, safeParts, blockSegByIdx);
        const explicitWarning =
          reasonNote ||
          `AI aralık tamiri başarısız olduğu için son çare yedek bölme uygulandı (${Math.round(sc.durationSec)} sn → ${subRanges.length} parça, hedef maks. ${maxSec} sn) — bu aralığı yenilemeniz önerilir.`;
        return subRanges.map((sr, p) => {
          const fb = framingFallbacks[p % framingFallbacks.length];
          const distinctTitle = deriveDistinctSubSceneTitle(
            sc.title,
            sr.transcriptSnippet,
            p,
            fb.suffix
          );
          const subContextText = orderedBlockSegs
            .filter((seg) => seg.segIdx >= sr.startSegIdx && seg.segIdx <= sr.endSegIdx)
            .map((seg) => seg.text)
            .join(' ');
          const enrichedRawPrompt =
            p === 0
              ? sc.imagePrompt
              : `${fb.prefix}focusing on a distinct documentary moment (${distinctTitle}): ${sc.imagePrompt}`;
          return {
            ...sc,
            title: distinctTitle,
            era: sc.era,
            startSegIdx: sr.startSegIdx,
            endSegIdx: sr.endSegIdx,
            startSec: sr.startSec,
            endSec: sr.endSec,
            durationSec: sr.durationSec,
            transcriptSnippet: sr.transcriptSnippet,
            isFallbackSplit: true,
            warningNote: explicitWarning,
            imagePrompt:
              sc.mediaType === 'ai_video'
                ? sanitizeAiVideoPrompt(enrichedRawPrompt, distinctTitle, subContextText, sc.era)
                : sanitizeDocumentaryPrompt(
                    enrichedRawPrompt,
                    distinctTitle,
                    subContextText,
                    sc.era
                  ),
            ...(isHybridMode && isStaticMediaType(sc.mediaType)
              ? { cameraMotion: VALID_CAMERA_MOTIONS[(p + 1) % VALID_CAMERA_MOTIONS.length] }
              : {}),
            ...(isHybridMode && (sc.mediaType === 'stock_video' || sc.mediaType === 'stock_image')
              ? {
                  stockQueries: sanitizeStockQueries(p === 0 ? sc.stockQueries : undefined, distinctTitle, sc.era),
                  _aiStockQueriesProvided: p === 0 ? sc._aiStockQueriesProvided : false,
                }
              : {}),
            ...(isHybridMode && sc.mediaType === 'motion_graphic' && p > 0
              ? {
                  motionSpec: sanitizeMotionSpec(undefined, distinctTitle, subContextText, sc.era),
                  _aiMotionSpecProvided: false,
                }
              : {}),
          };
        });
      };

      // Priority Pass 0: Detect & auto-repair giant scenes (> Math.max(maxSec * 1.8, 35)) AT MOST ONCE
      const megaThresholdSec = getMegaSceneThresholdSec(maxSec);
      const megaHits = detectMegaScenes(initialScenes, maxSec);
      const megaHitIndexSet = new Set<number>(megaHits.map((h) => h.index));
      const postMegaScenes: Array<{ scene: NormalizedScene; alreadyReplanned: boolean; repairFailed?: boolean }> = [];
      let megaScenesReplannedCount = 0;

      for (let i = 0; i < initialScenes.length; i++) {
        const sc = initialScenes[i];
        if (!allowMegaSceneReplan || !megaHitIndexSet.has(i)) {
          postMegaScenes.push({ scene: sc, alreadyReplanned: false });
          continue;
        }

        const subSegs = orderedBlockSegs.filter(
          (seg) => seg.segIdx >= sc.startSegIdx && seg.segIdx <= sc.endSegIdx
        );
        if (subSegs.length < 2) {
          postMegaScenes.push({ scene: sc, alreadyReplanned: true, repairFailed: true });
          continue;
        }

        const megaIdealDur = Math.max(10, Math.min(24, Math.round(maxSec * 0.72)));
        const megaTargetParts = Math.max(
          Math.ceil(sc.durationSec / maxSec),
          Math.min(Math.min(28, subSegs.length), Math.ceil(sc.durationSec / megaIdealDur))
        );
        try {
          console.warn(
            `[/${logLabel}] Giant scene detected ("${sc.title}", ${sc.durationSec.toFixed(1)}s > ${megaThresholdSec}s, SEG #${sc.startSegIdx}..#${sc.endSegIdx}). Sending targeted Gemini repair request for ~${megaTargetParts} distinct scenes (max ${maxSec}s)...`
          );
          const subTranscript = formatIndexedSegmentsForPrompt(subSegs, false);
          const megaReplanPrompt = `KRİTİK ARALIK TAMİRİ — DEV SAHNE YENİDEN PLANLAMA:
Önceki yanıtta ${Math.round(sc.durationSec)} saniyelik geniş bir bölüm ([SEG #${sc.startSegIdx}] – [SEG #${sc.endSegIdx}], ${sc.startSec.toFixed(2)}s – ${sc.endSec.toFixed(2)}s) tek bir dev sahne ("${sc.title}") olarak bırakıldı.

GÖREVİN: Sadece bu zaman aralığı için Maks. ${maxSec} sn kuralına uygun, her biri farklı ve anlatımla birebir uyumlu yaklaşık ${megaTargetParts} adet sahne üret!
${styleNote}

ZORUNLU KURALLAR:
- Yaklaşık ${megaTargetParts} adet FARKLI başlıklı ve FARKLI konulu sahne üret; HİÇBİR sahne ${maxSec} saniyeyi aşmasın (ideal ${Math.max(8, Math.round(maxSec * 0.5))}–${Math.round(maxSec * 0.85)} sn).
- İlk sahne KESİNLİKLE startSegIdx = ${sc.startSegIdx}, son sahne KESİNLİKLE endSegIdx = ${sc.endSegIdx} olsun; boşluk veya örtüşme olmasın (sahne[i+1].startSegIdx = sahne[i].endSegIdx + 1).
- ASLA aynı başlığı veya promptu "(Orta Plan)", "(Yakın Detay)", " — " ile klonlama! Her sahnenin başlığı, görsel betimlemesi ve stok/animasyon verisi kendi transkript satırlarına birebir uysun.
${isHybridMode ? `- ${allowAiVideoInPlan ? `5 medya tipini (motion_graphic %${flowCfg.sceneRatios.motion_graphic}, ai_video %${flowCfg.sceneRatios.ai_video}, stock_video %${flowCfg.sceneRatios.stock_video}, ai_image %${flowCfg.sceneRatios.ai_image}, stock_image %${flowCfg.sceneRatios.stock_image})` : `4 medya tipini (motion_graphic %${flowCfg.sceneRatios.motion_graphic}, stock_video %${flowCfg.sceneRatios.stock_video}, ai_image %${flowCfg.sceneRatios.ai_image}, stock_image %${flowCfg.sceneRatios.stock_image} — ai_video = %0, HİÇBİR sahneye ai_video atama!)`} dengeli dağıt; ardışık en fazla ${flowCfg.maxConsecutiveStatic} statik görsel kullan, statik görselleri ${flowCfg.maxStaticImageSec} sn ile sınırla; her motion_graphic sahnesi için sahneye özel TÜRKÇE motionSpec, her stock sahnesi için bağlamsal İngilizce stockQueries üret.\n` : ''}- HER BİR sahnenin İngilizce "imagePrompt" metninde dönemin yüzyıl/yıl bilgisini açıkça belirt (Dönem bağlamı: ${sc.era || 'Belgesel dönemi'}).

BU ARALIĞIN NUMARALI TRANSKRİPTİ:
${subTranscript}`;

          const { response: megaRes } = await generateContentWithKeyAndModelFailover({
            keyPool,
            requestedModel: model,
            contents: megaReplanPrompt,
            label: `${logLabel}:mega-replan`,
            prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
            llmConfig,
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
              responseSchema: sceneResponseSchema,
            },
          });

          const megaRaw = parseJsonScenes(megaRes.text ?? '[]').map((sub) => ({
            ...sub,
            era: String(sub.era || '').trim() || sc.era,
          }));
          if (megaRaw.length >= 2) {
            const megaNormalized = normalizeWindowScenes(
              megaRaw,
              subSegs,
              sc.startSegIdx,
              sc.endSegIdx,
              sc.startSec,
              sc.endSec,
              firstNum
            );
            megaScenesReplannedCount += 1;
            for (const sub of megaNormalized) {
              postMegaScenes.push({ scene: sub, alreadyReplanned: true });
            }
            continue;
          }
        } catch (megaErr) {
          console.warn(
            `[/${logLabel}] mega-scene auto-replan failed, falling back to maxSec-targeted split with warning:`,
            megaErr instanceof Error ? megaErr.message : megaErr
          );
        }

        postMegaScenes.push({ scene: sc, alreadyReplanned: true, repairFailed: true });
      }

      const refinedScenes: NormalizedScene[] = [];
      let splitApiCallsUsed = 0;
      const MAX_SPLIT_CALLS_PER_BLOCK = 5;

      for (const { scene: sc, alreadyReplanned, repairFailed } of postMegaScenes) {
        // NEVER split healthy scenes within maxSec * 1.15 (media-type compatibility is handled via swap in Pass 3)
        if (sc.durationSec <= SAFE_NO_SPLIT_LIMIT_SEC + 1e-6) {
          refinedScenes.push(sc);
          continue;
        }

        const cap = maxSec;
        const splitTargetDur = Math.max(8, Math.min(36, Math.round(cap * 0.78)));
        const targetParts = Math.max(2, Math.ceil(sc.durationSec / splitTargetDur));
        const subSegs = orderedBlockSegs.filter(
          (seg) => seg.segIdx >= sc.startSegIdx && seg.segIdx <= sc.endSegIdx
        );

        if (
          allowMinorSplitCalls &&
          !alreadyReplanned &&
          splitApiCallsUsed < MAX_SPLIT_CALLS_PER_BLOCK &&
          subSegs.length >= 2
        ) {
          splitApiCallsUsed++;
          try {
            const subTranscript = formatIndexedSegmentsForPrompt(subSegs, false);

            const splitPrompt = `Aşağıdaki belgesel sahnesi ${Math.round(sc.durationSec)} saniye sürdüğü için ${cap} saniyelik üst sınırı aşıyor.
Görevin: Bu segment aralığını ([SEG #${sc.startSegIdx}] – [SEG #${sc.endSegIdx}], ${sc.startSec.toFixed(2)}s – ${sc.endSec.toFixed(2)}s) tam olarak ${targetParts} adet FARKLI konulu ve kesintisiz alt sahneye bölmek!

MEVCUT SAHNE: "${sc.title}" (Dönem: ${sc.era || 'Belgesel dönemi'}${isHybridMode && sc.mediaType ? `, Tip: ${sc.mediaType}` : ''})
${styleNote}

KURALLAR:
- Tam olarak ${targetParts} alt sahne üret; her biri en fazla ${cap} saniye (ideal ~${Math.round(sc.durationSec / targetParts)} sn) olsun.
- İlk alt sahne KESİNLİKLE startSegIdx = ${sc.startSegIdx}, son alt sahne KESİNLİKLE endSegIdx = ${sc.endSegIdx} olsun; boşluk veya örtüşme olmasın (alt[i+1].startSegIdx = alt[i].endSegIdx + 1).
- Her alt sahneye kendi transkript satırına uygun FARKLI bir başlık, açı ve odak yaz (aynı başlığı tekrarlama).
${isHybridMode ? `- Alt sahnelerde ardışık statik görsel oluşmaması için mümkünse dinamik (${dynamicTypesLabel}${allowAiVideoInPlan ? '' : ' — ai_video KAPALI, asla kullanma!'}) ve statik tipleri dengeli karıştır; her motion_graphic için sahneye özel TÜRKÇE motionSpec, her stock sahnesi için bağlamsal İngilizce stockQueries üret.\n` : ''}- Sinema/film/çözünürlük kelimeleri (ai_image için) ve olumsuz "no ..." kalıpları KESİNLİKLE yasak; her ai_image promptu 55-85 kelime, pozitif tarihsel betimlemeli ve "full-frame edge-to-edge photograph" ile bitsin.
- HER BİR alt sahnenin İngilizce "imagePrompt" metninin İÇİNE sahnenin yüzyılını veya yılını (örn. "7th-century CE", "in 610 CE", "6th-century BCE") ve o yüzyıla özgü dönem kıyafetlerini/mimarisini MUTLAKA açıkça yaz.
- Sahne yalnızca Hz. Muhammed hakkında ise tüm alt sahnelerde MUTLAKA "from behind" (arkadan görünüm) kullan ve yüzünü kesinlikle betimleme.
- Sahne 9. yüzyıl öncesindeyse ve Arapça yazı/harf/hat geçiyorsa MUTLAKA "unvocalized Arabic" ifadesini kullan.

BU ARALIĞIN NUMARALI TRANSKRİPTİ:
${subTranscript}`;

            const { response: splitRes } = await generateContentWithKeyAndModelFailover({
              keyPool,
              requestedModel: model,
              contents: splitPrompt,
              label: `${logLabel}:split`,
              prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
              llmConfig,
              config: {
                systemInstruction,
                responseMimeType: 'application/json',
                responseSchema: sceneResponseSchema,
              },
            });

            const splitRaw = parseJsonScenes(splitRes.text ?? '[]').map((sub) => ({
              ...sub,
              era: String(sub.era || '').trim() || sc.era,
            }));
            if (splitRaw.length >= 2) {
              const splitNormalized = normalizeWindowScenes(
                splitRaw,
                subSegs,
                sc.startSegIdx,
                sc.endSegIdx,
                sc.startSec,
                sc.endSec,
                firstNum
              );
              for (const sub of splitNormalized) {
                refinedScenes.push(...enforceDeterministicCap(sub));
              }
              continue;
            }
          } catch (splitErr) {
            console.warn(
              `[/${logLabel}] oversized scene split fallback used:`,
              splitErr instanceof Error ? splitErr.message : splitErr
            );
          }
        }

        // Last-resort deterministic split ONLY when scene truly exceeds maxSec * 1.5!
        refinedScenes.push(
          ...enforceDeterministicCap(
            sc,
            repairFailed
              ? `AI dev sahne tamiri başarısız oldu; maks. ${cap} sn hedefiyle son çare yedek bölme uygulandı — bu aralığı yenilemeniz önerilir.`
              : undefined
          )
        );
      }

      // Server-Side Editorial Rule Shield & 5-Type Ratio Rebalancer (v2 Hybrid Mode)
      let editorialAdjustments = 0;
      let finalScenes: NormalizedScene[] = refinedScenes;
      if (isHybridMode && refinedScenes.length > 0) {
        const countsByType: Record<SceneMediaTypeServer, number> = {
          motion_graphic: 0,
          ai_video: 0,
          stock_video: 0,
          ai_image: 0,
          stock_image: 0,
        };
        for (const sc of refinedScenes) {
          const mt = sc.mediaType || 'ai_image';
          countsByType[mt] += 1;
        }

        const targetCounts = computeTargetMediaCounts(
          refinedScenes.length,
          flowCfg.sceneRatios,
          flowCfg.maxConsecutiveStatic > 0
        );
        const dynamicRotCounter = { value: 0 };

        const getSceneSegText = (sc: NormalizedScene): string =>
          windowSegments
            .filter((seg) => Number(seg.endSec) > sc.startSec + 0.05 && Number(seg.startSec) < sc.endSec)
            .map((seg) => String(seg.text || ''))
            .join(' ');

        const convertSceneToDynamic = (sc: NormalizedScene, targetType: SceneMediaTypeServer) => {
          const oldType = sc.mediaType || 'ai_image';
          countsByType[oldType] = Math.max(0, countsByType[oldType] - 1);
          countsByType[targetType] += 1;
          sc.mediaType = targetType;
          delete sc.cameraMotion;

          const sceneSegText = getSceneSegText(sc);

          if (targetType === 'stock_video') {
            sc.stockQueries = sanitizeStockQueries(sc.stockQueries, sc.title, sc.era);
            delete sc.motionSpec;
          } else if (targetType === 'motion_graphic') {
            sc.motionSpec = sanitizeMotionSpec(sc.motionSpec, sc.title, sceneSegText, sc.era);
            delete sc.stockQueries;
          } else if (targetType === 'ai_video') {
            sc.imagePrompt = sanitizeAiVideoPrompt(sc.imagePrompt, sc.title, sceneSegText, sc.era);
            delete sc.motionSpec;
            delete sc.stockQueries;
          }
          editorialAdjustments += 1;
        };

        // Pass 1: Enforce Hook Dynamic Window — duration-aware (never assign ai_video to > 11.5s scenes)
        if (flowCfg.enforceHookDynamicWindow && flowCfg.hookDynamicWindowSec > 0) {
          for (const sc of refinedScenes) {
            if (sc.startSec < flowCfg.hookDynamicWindowSec && isStaticMediaType(sc.mediaType)) {
              const targetDynamic = pickBestDynamicTypeByDeficitForDuration(
                countsByType,
                targetCounts,
                flowCfg.sceneRatios,
                dynamicRotCounter,
                sc.durationSec
              );
              convertSceneToDynamic(sc, targetDynamic);
            }
          }
        }

        // Pass 2: Enforce Max Consecutive Static — duration-aware (never assign ai_video to > 11.5s scenes)
        const initialConsecutiveStatic =
          typeof previousConsecutiveStaticCount === 'number' &&
          Number.isFinite(previousConsecutiveStaticCount) &&
          previousConsecutiveStaticCount >= 0
            ? Math.floor(previousConsecutiveStaticCount)
            : previousSceneWasStatic
              ? 1
              : 0;
        let consecutiveStatic = initialConsecutiveStatic;
        let lastCameraMotion: CameraMotionServer | null = null;
        for (let i = 0; i < refinedScenes.length; i++) {
          const sc = refinedScenes[i];
          if (isStaticMediaType(sc.mediaType)) {
            consecutiveStatic += 1;
            if (consecutiveStatic > flowCfg.maxConsecutiveStatic) {
              const targetDynamic = pickBestDynamicTypeByDeficitForDuration(
                countsByType,
                targetCounts,
                flowCfg.sceneRatios,
                dynamicRotCounter,
                sc.durationSec
              );
              convertSceneToDynamic(sc, targetDynamic);
              consecutiveStatic = 0;
            } else {
              // Ensure varied cameraMotion across static scenes
              let cm: CameraMotionServer =
                sc.cameraMotion || VALID_CAMERA_MOTIONS[i % VALID_CAMERA_MOTIONS.length];
              if (cm === lastCameraMotion) {
                const nextIdx: number =
                  (VALID_CAMERA_MOTIONS.indexOf(cm) + 1) % VALID_CAMERA_MOTIONS.length;
                cm = VALID_CAMERA_MOTIONS[nextIdx];
              }
              sc.cameraMotion = cm;
              lastCameraMotion = cm;
            }
          } else {
            consecutiveStatic = 0;
          }
        }

        // Pass 3: Rebalance all active media types to match studioFlow.sceneRatios targets (strictly 0 ai_video when ratio=0)
        finalScenes = rebalanceSceneMediaTypes(refinedScenes, flowCfg, {
          previousConsecutiveStaticCount: initialConsecutiveStatic,
          getSceneTranscript: getSceneSegText,
          sanitizeStockQueries,
          sanitizeMotionSpec,
          sanitizeAiVideoPrompt,
          sanitizeDocumentaryPrompt,
          onAdjustment: () => {
            editorialAdjustments += 1;
          },
        });

        // Pass 4 (AI-First Enrichment — always active on new plans):
        // If rebalancing or fallback splitting converted any scene to motion_graphic / stock_video / stock_image
        // without AI-authored scene-specific Turkish motionSpec or contextual stockQueries, enrich them in one fast AI batch.
        const scenesNeedingAiEnrich = finalScenes
          .map((sc, idx) => {
            const needMotion = sc.mediaType === 'motion_graphic' && !sc._aiMotionSpecProvided;
            const needStock =
              (sc.mediaType === 'stock_video' || sc.mediaType === 'stock_image') &&
              !sc._aiStockQueriesProvided;
            return { idx, sc, needMotion, needStock };
          })
          .filter((entry) => entry.needMotion || entry.needStock);

        if (scenesNeedingAiEnrich.length > 0) {
          try {
            const enrichPayloadText = scenesNeedingAiEnrich
              .map(({ idx, sc, needMotion, needStock }) => {
                const segText = getSceneSegText(sc) || sc.transcriptSnippet || sc.title;
                const reqFields = [
                  needMotion ? 'motionSpec (TÜRKÇE sahneye özel şablon verisi)' : null,
                  needStock ? 'stockQueries (2-3 bağlamsal İngilizce yatay stok sorgusu)' : null,
                ]
                  .filter(Boolean)
                  .join(' + ');
                return `[SCENE_IDX=${idx}] Tip: ${sc.mediaType} | Başlık: ${sc.title} | Dönem: ${sc.era || 'Belgesel dönemi'} | İstenen: ${reqFields}\nTranskript: ${truncateAtCleanBoundary(segText, 280)}`;
              })
              .join('\n\n');

            const enrichSchema = {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sceneIdx: { type: Type.INTEGER },
                  stockQueries: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  motionSpec: {
                    type: Type.OBJECT,
                    properties: {
                      template: {
                        type: Type.STRING,
                        enum: [
                          'living_photo',
                          'annotated_photo',
                          'parallax_stage',
                          'split_compare',
                          'highlighter_doc',
                          'data_chart',
                          'timeline_bar',
                          'route_map',
                          'cinematic_scene',
                        ],
                      },
                      data: {
                        type: Type.OBJECT,
                        properties: {
                          badgePosition: {
                            type: Type.STRING,
                            enum: ['top_left', 'top_right', 'bottom_left', 'bottom_right', 'hidden'],
                          },
                          lightingTone: {
                            type: Type.STRING,
                            enum: ['golden', 'warm', 'cool', 'neutral'],
                          },
                          waterShimmer: { type: Type.BOOLEAN },
                          actors: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                type: {
                                  type: Type.STRING,
                                  enum: [
                                    'bird_flock',
                                    'vultures',
                                    'deer',
                                    'wheat',
                                    'walking_caravan',
                                    'sailing_ship',
                                    'aircraft_route',
                                    'running_animals',
                                    'torch_fire',
                                    'monument_rise',
                                    'atmosphere',
                                  ],
                                },
                                count: { type: Type.INTEGER },
                                x: { type: Type.NUMBER },
                                y: { type: Type.NUMBER },
                                direction: { type: Type.INTEGER },
                                scale: { type: Type.NUMBER },
                                speed: { type: Type.NUMBER },
                                color: { type: Type.STRING },
                                soaring: { type: Type.BOOLEAN },
                                style: { type: Type.STRING },
                                species: { type: Type.STRING },
                                mode: { type: Type.STRING },
                                wind: { type: Type.NUMBER },
                                intensity: { type: Type.NUMBER },
                                emberCount: { type: Type.INTEGER },
                              },
                            },
                          },
                          badge: { type: Type.STRING },
                          callouts: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                x: { type: Type.NUMBER },
                                y: { type: Type.NUMBER },
                                label: { type: Type.STRING },
                                detail: { type: Type.STRING },
                              },
                            },
                          },
                          visualPrompt: { type: Type.STRING },
                          atmosphere: {
                            type: Type.STRING,
                            enum: ['dust_rays', 'embers', 'mist', 'stars'],
                          },
                          era: { type: Type.STRING },
                          leftTitle: { type: Type.STRING },
                          leftSubtitle: { type: Type.STRING },
                          leftPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
                          rightTitle: { type: Type.STRING },
                          rightSubtitle: { type: Type.STRING },
                          rightPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
                          verdict: { type: Type.STRING },
                          sourceLabel: { type: Type.STRING },
                          excerpt: { type: Type.STRING },
                          highlights: { type: Type.ARRAY, items: { type: Type.STRING } },
                          paperStyle: { type: Type.STRING },
                          title: { type: Type.STRING },
                          subtitle: { type: Type.STRING },
                          chartType: { type: Type.STRING },
                          unit: { type: Type.STRING },
                          items: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                label: { type: Type.STRING },
                                value: { type: Type.NUMBER },
                              },
                            },
                          },
                          events: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                year: { type: Type.STRING },
                                label: { type: Type.STRING },
                                highlight: { type: Type.BOOLEAN },
                              },
                            },
                          },
                          region: { type: Type.STRING },
                          stops: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                name: { type: Type.STRING },
                                year: { type: Type.STRING },
                                x: { type: Type.NUMBER },
                                y: { type: Type.NUMBER },
                              },
                            },
                          },
                          theme: {
                            type: Type.STRING,
                            enum: [
                              'eden_paradise',
                              'sacred_temple',
                              'cosmos_stars',
                              'ancient_desert',
                              'evolution_tree',
                            ],
                          },
                          eraLabel: { type: Type.STRING },
                          headline: { type: Type.STRING },
                          subtext: { type: Type.STRING },
                          keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
                        },
                      },
                    },
                  },
                },
                required: ['sceneIdx'],
              },
            };

            const enrichPrompt = `AI-ÖNCELİKLİ SAHNE ZENGİNLEŞTİRME (Belgesel Genel Bağlamı: ${truncateAtCleanBoundary(documentaryContext.trim() || 'Tarihsel belgesel', 220)}):
Aşağıdaki sahneler editoryal dengeleme sonrasında animasyon (motion_graphic) veya doğal stok (stock_video / stock_image) tipine atandı.
HER sahne için yalnızca kendi transkriptine ve dönemine birebir özel, zengin veri üret:
- motion_graphic sahneleri için: 9 şablondan (living_photo, annotated_photo, parallax_stage, split_compare, route_map, data_chart, timeline_bar, highlighter_doc, cinematic_scene) içeriğe en uygun olanı seç ve data alanlarını %100 TEMİZ TÜRKÇE metinle eksiksiz doldur (asla İngilizce görünür metin veya uydurma yer/veri yazma!).
  * ÖNCELİK (ANA AĞIRLIK %80+): Gerçekçi görsel önünde canlı hareket için living_photo (+ actors dizisi), yapı/eser/detay için annotated_photo, atmosferik açılış için parallax_stage, dönem/teori kıyaslaması için split_compare, gerçek rota/veri/kronoloji için route_map / data_chart / timeline_bar.
  * KESİN SINIRLAR: "cinematic_scene" oranı en fazla %6–%8 (kısa başlık + dönem etiketi; ASLA uzun paragraf veya kelime çipleri yok!), "highlighter_doc" en fazla 2–3 sahne (yalnızca gerçek yazılı alıntı/belge anlarında) ve ASLA 2 "highlighter_doc" arka arkaya gelemez!
  * ${HIGHLIGHTER_PAYLOAD_PROMPT_RULE}
- stock_video / stock_image sahneleri için: Sahnenin coğrafyasına, doğasına, mimarisine ve atmosferine birebir uyan 2–3 temiz İNGİLİZCE yatay stok arama sorgusu (stockQueries) yaz.
${STOCK_QUERY_METAPHOR_TRANSLATION_RULE}

ZENGİNLEŞTİRİLECEK SAHNELER:
${enrichPayloadText}`;

            const { response: enrichRes } = await generateContentWithKeyAndModelFailover({
              keyPool,
              requestedModel: model,
              contents: enrichPrompt,
              label: `${logLabel}:ai-first-enrich`,
              prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
              llmConfig,
              config: {
                systemInstruction:
                  'Sen Türkçe tarih belgeseli animasyon ve stok küratörüsün. Tüm motionSpec görünür metinleri KESİNLİKLE TÜRKÇE, tüm stockQueries arama ifadeleri ise bağlamsal ve yatay kadraja uygun İNGİLİZCE olmalıdır. Sadece geçerli JSON dizisi döndür.',
                responseMimeType: 'application/json',
                responseSchema: enrichSchema,
              },
            });

            type EnrichItem = {
              sceneIdx?: number;
              stockQueries?: string[];
              motionSpec?: RawMotionSpec;
            };
            const enrichItems = parseJsonArrayFromLlmResponse<EnrichItem>(enrichRes.text ?? '[]');
            const needByIdx = new Map(scenesNeedingAiEnrich.map((e) => [e.idx, e]));
            for (const item of enrichItems) {
              const targetIdx = Number(item?.sceneIdx);
              if (!Number.isInteger(targetIdx)) continue;
              const entry = needByIdx.get(targetIdx);
              if (!entry) continue;
              const sc = finalScenes[targetIdx];
              if (!sc) continue;
              const segText = getSceneSegText(sc) || sc.transcriptSnippet || sc.title;
              if (entry.needMotion && item.motionSpec && sc.mediaType === 'motion_graphic') {
                sc.motionSpec = sanitizeMotionSpec(item.motionSpec, sc.title, segText, sc.era);
                sc._aiMotionSpecProvided = true;
              }
              if (
                entry.needStock &&
                Array.isArray(item.stockQueries) &&
                item.stockQueries.length > 0 &&
                (sc.mediaType === 'stock_video' || sc.mediaType === 'stock_image')
              ) {
                sc.stockQueries = sanitizeStockQueries(item.stockQueries, sc.title, sc.era);
                sc._aiStockQueriesProvided = true;
              }
            }
          } catch (enrichErr) {
            console.warn(
              `[/${logLabel}] AI-first post-rebalance enrichment skipped (fallbacks active):`,
              enrichErr instanceof Error ? enrichErr.message : enrichErr
            );
          }
        }

        // Pass 4.5: Enforce strict documentary motion_graphic template quotas:
        // - cinematic_scene capped to max 6-8% (~3-4 scenes across documentary)
        // - highlighter_doc capped to max 2-3 scenes total AND NEVER 2 back-to-back
        // - excess/consecutive items auto-upgraded to visual/live templates (living_photo / annotated_photo / parallax_stage)
        const quotaReport = enforceMotionTemplateQuotas(finalScenes, {
          totalDocumentaryScenes: finalScenes.length,
        });
        editorialAdjustments +=
          quotaReport.downgradedCinematicCount + quotaReport.downgradedHighlighterCount;

        // Pass 5 (AI Custom Interactive HTML — governed by studioFlow.customHtmlRatioPct):
        // Upgrades top visual-potential motion_graphic scenes into bespoke 1080p deterministic custom_html.
        if (flowCfg.customHtmlRatioPct > 0) {
          const motionIndices = finalScenes
            .map((sc, idx) => ({ sc, idx }))
            .filter(({ sc }) => sc.mediaType === 'motion_graphic' && sc.motionSpec?.template !== 'custom_html');
          const desiredCustomCount = Math.min(
            4,
            motionIndices.length,
            Math.round((motionIndices.length * flowCfg.customHtmlRatioPct) / 100)
          );
          if (desiredCustomCount > 0) {
            const templatePriority = (tpl?: string): number => {
              if (tpl === 'annotated_photo') return 5;
              if (tpl === 'living_photo') return 4;
              if (tpl === 'parallax_stage') return 4;
              if (tpl === 'split_compare') return 3;
              if (tpl === 'cinematic_scene') return 2;
              return 1;
            };
            const pickedForCustom = [...motionIndices]
              .sort((a, b) => {
                const pa = templatePriority(a.sc.motionSpec?.template);
                const pb = templatePriority(b.sc.motionSpec?.template);
                if (pb !== pa) return pb - pa;
                return b.sc.durationSec - a.sc.durationSec;
              })
              .slice(0, desiredCustomCount);

            for (const { sc } of pickedForCustom) {
              try {
                const segText = getSceneSegText(sc) || sc.transcriptSnippet || sc.title;
                const generated = await generateCustomMotionHtmlWithLlm({
                  req,
                  keyPool,
                  llmConfig,
                  requestedModel: model,
                  title: sc.title,
                  era: sc.era,
                  transcriptExcerpt: segText,
                  durationSec: sc.durationSec,
                  visualPrompt:
                    (typeof sc.motionSpec?.data?.visualPrompt === 'string'
                      ? sc.motionSpec.data.visualPrompt
                      : sc.imagePrompt) || undefined,
                  label: `${logLabel}:custom-html`,
                });
                const prevData = (sc.motionSpec?.data || {}) as Record<string, unknown>;
                sc.motionSpec = {
                  template: 'custom_html',
                  inlineHtml: sanitizeCustomMotionHtml(generated.html),
                  data: {
                    ...prevData,
                    title: sanitizeMotionTitle(sc.title, 72),
                    era: sanitizeMotionTitle(sc.era || '', 48),
                    subtitle: sanitizeMotionSubtitle(segText, 180),
                    ...(generated.usesSceneImage ? { usesSceneImage: true } : {}),
                  },
                };
                if (!sc.stockQueries || sc.stockQueries.length === 0) {
                  sc.stockQueries = sanitizeStockQueries(sc.stockQueries, sc.title, sc.era);
                }
              } catch (customErr) {
                console.warn(
                  `[/${logLabel}] custom_html auto-generation skipped for "${sc.title}" (built-in template retained):`,
                  customErr instanceof Error ? customErr.message : customErr
                );
              }
            }
          }
        }
      }

      const scenes = finalScenes.map((sc, idx) => ({
        orderNumber: firstNum + idx,
        title: sc.title,
        era: sc.era,
        startSegIdx: sc.startSegIdx,
        endSegIdx: sc.endSegIdx,
        startSec: sc.startSec,
        endSec: sc.endSec,
        durationSec: sc.durationSec,
        transcriptSnippet: sc.transcriptSnippet,
        imagePrompt: sc.imagePrompt,
        ...(isHybridMode && sc.mediaType ? { mediaType: sc.mediaType } : {}),
        ...(isHybridMode && sc.cameraMotion ? { cameraMotion: sc.cameraMotion } : {}),
        ...(isHybridMode && sc.stockQueries && sc.stockQueries.length > 0
          ? { stockQueries: sc.stockQueries }
          : {}),
        ...(isHybridMode && sc.motionSpec ? { motionSpec: sc.motionSpec } : {}),
        ...(sc.isFallbackSplit ? { isFallbackSplit: true } : {}),
        ...(sc.warningNote ? { warningNote: sc.warningNote } : {}),
      }));

      return {
        scenes,
        modelUsed: mainModelUsed,
        isHybridMode,
        editorialAdjustments,
        megaScenesReplannedCount,
      };
  };

  // 3a. Generate Scene Timing Plan + Historically Accurate 16:9 2K Image Prompts via Central LLM Router
  app.post('/api/generate-scene-plan', async (req: Request, res: Response) => {
    try {
      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      if (!hasActiveLlmBackend(keyPool, llmConfig)) {
        res.status(401).json({
          error:
            'Aktif LLM sağlayıcısı bulunamadı. Ayarlar penceresinden Gemini API anahtarı girin veya Colab / Özel Sunucu adresini yapılandırın.',
        });
        return;
      }

      const bodyMeta = (req.body || {}) as {
        blockIndex?: unknown;
        totalBlocks?: unknown;
        planStartedAt?: unknown;
      };
      const blockIndex = Math.max(1, Math.round(Number(bodyMeta.blockIndex) || 1));
      const totalBlocks = Math.max(blockIndex, Math.round(Number(bodyMeta.totalBlocks) || 1));
      const planStartedAt =
        typeof bodyMeta.planStartedAt === 'number' && Number.isFinite(bodyMeta.planStartedAt) && bodyMeta.planStartedAt > 0
          ? bodyMeta.planStartedAt
          : Date.now();

      const formatPlanClock = (ms: number): string => {
        const totalSec = Math.max(0, Math.floor(ms / 1000));
        const mins = Math.floor(totalSec / 60);
        const secs = totalSec % 60;
        return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
      };
      const formatPlanEta = (sec: number | null): string => {
        if (sec === null || !Number.isFinite(sec)) return 'Hesaplanıyor...';
        const rounded = Math.max(0, Math.round(sec));
        if (rounded === 0) return '00:00';
        const mins = Math.floor(rounded / 60);
        const rem = rounded % 60;
        return `~${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
      };
      const activeEngineDesc =
        llmConfig.provider === 'custom_openai'
          ? `Colab ${llmConfig.customModel || 'qwen4'}`
          : llmConfig.customBaseUrl
            ? `gemini-4-hydrogen / Colab ${llmConfig.customModel || 'qwen4'}`
            : 'gemini-4-hydrogen';

      const startElapsedMs = Math.max(0, Date.now() - planStartedAt);
      const startPct = Math.round(((blockIndex - 1) / totalBlocks) * 100);
      const startEtaSec =
        blockIndex > 1
          ? Math.round(((startElapsedMs / (blockIndex - 1)) * (totalBlocks - (blockIndex - 1))) / 1000)
          : null;
      console.log(
        `[PLAN] %${startPct} (${blockIndex}/${totalBlocks} bölüm başladı) · Geçen: ${formatPlanClock(startElapsedMs)} · Kalan: ${formatPlanEta(startEtaSec)} · Aktif: ${activeEngineDesc}`
      );

      const result = await runAnchoredScenePlanWindow(
        req,
        keyPool,
        req.body as ScenePlanWindowRequestPayload,
        {
          allowMegaSceneReplan: true,
          allowMinorSplitCalls: true,
          logLabel: 'generate-scene-plan',
        }
      );

      const doneElapsedMs = Math.max(0, Date.now() - planStartedAt);
      const donePct = Math.round((blockIndex / totalBlocks) * 100);
      const remainingBlocks = Math.max(0, totalBlocks - blockIndex);
      const doneEtaSec =
        remainingBlocks > 0
          ? Math.round(((doneElapsedMs / blockIndex) * remainingBlocks) / 1000)
          : 0;
      console.log(
        `[PLAN] %${donePct} (${blockIndex}/${totalBlocks} bölüm) · Geçen: ${formatPlanClock(doneElapsedMs)} · Kalan: ${formatPlanEta(doneEtaSec)} · Aktif: ${result.modelUsed || activeEngineDesc}`
      );

      res.json({
        scenes: result.scenes,
        modelUsed: result.modelUsed,
        ...(result.isHybridMode ? { editorialAdjustments: result.editorialAdjustments } : {}),
        ...(result.megaScenesReplannedCount > 0
          ? { megaScenesReplannedCount: result.megaScenesReplannedCount }
          : {}),
      });
    } catch (err) {
      const parsedErr = parseErrorStatus(err);
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/generate-scene-plan', parsedErr.message, err, {
        statusCode: parsedErr.httpStatus,
        code: parsedErr.code,
      });
      res.status(parsedErr.httpStatus).json({
        error: parsedErr.message,
        code: parsedErr.code,
        upstreamStatus: parsedErr.upstreamStatus,
        retryable: parsedErr.retryable,
      });
    }
  });

  // 3b. Regenerate ONLY a specific drifted/cloned [startSegIdx..endSegIdx] scene range in a single API call
  app.post('/api/regenerate-scene-range', async (req: Request, res: Response) => {
    try {
      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      if (!hasActiveLlmBackend(keyPool, llmConfig)) {
        res.status(401).json({
          error:
            'Aktif LLM sağlayıcısı bulunamadı. Ayarlar penceresinden Gemini API anahtarı girin veya Colab / Özel Sunucu adresini yapılandırın.',
        });
        return;
      }

      const {
        segments = [],
        transcript = [],
        startSegIdx,
        endSegIdx,
        startSceneIndex,
        endSceneIndex,
        rangeStartSec,
        rangeEndSec,
        startSec,
        endSec,
        startOrderNumber = 1,
        maxSceneSec,
        maxDuration,
        visualStyle = '',
        styleDirection = '',
        studioFlow,
        visualMix,
        previousConsecutiveStaticCount = 0,
        previousSceneSummary = '',
        documentaryContext = '',
        model = 'gemini-4-hydrogen',
      } = req.body as {
        segments?: Array<{ segIdx?: number; idx?: number; startSec: number; endSec: number; text: string }>;
        transcript?: Array<{ segIdx?: number; idx?: number; startSec: number; endSec: number; text: string }>;
        startSegIdx?: number;
        endSegIdx?: number;
        startSceneIndex?: number;
        endSceneIndex?: number;
        rangeStartSec?: number;
        rangeEndSec?: number;
        startSec?: number;
        endSec?: number;
        startOrderNumber?: number;
        maxSceneSec?: number;
        maxDuration?: number;
        visualStyle?: string;
        styleDirection?: string;
        studioFlow?: StudioFlowRequestInput;
        visualMix?: StudioFlowRequestInput;
        previousConsecutiveStaticCount?: number;
        previousSceneSummary?: string;
        documentaryContext?: string;
        model?: string;
      };

      const rawSegmentsInput = Array.isArray(segments) && segments.length > 0 ? segments : transcript;
      if (!Array.isArray(rawSegmentsInput) || rawSegmentsInput.length === 0) {
        res.status(400).json({ error: 'Yeniden planlanacak transkript segmentleri boş.' });
        return;
      }

      const effectiveRangeStartInput =
        typeof rangeStartSec === 'number' && Number.isFinite(rangeStartSec)
          ? rangeStartSec
          : typeof startSec === 'number' && Number.isFinite(startSec)
            ? startSec
            : undefined;
      const effectiveRangeEndInput =
        typeof rangeEndSec === 'number' && Number.isFinite(rangeEndSec)
          ? rangeEndSec
          : typeof endSec === 'number' && Number.isFinite(endSec)
            ? endSec
            : undefined;
      const effectiveStartOrder =
        typeof startOrderNumber === 'number' && Number.isFinite(startOrderNumber) && startOrderNumber >= 1
          ? Math.floor(startOrderNumber)
          : typeof startSceneIndex === 'number' && Number.isFinite(startSceneIndex) && startSceneIndex >= 0
            ? Math.floor(startSceneIndex) + 1
            : 1;
      const effectiveStudioFlow = studioFlow || visualMix;
      const requestedMaxSec =
        typeof maxSceneSec === 'number' && Number.isFinite(maxSceneSec)
          ? maxSceneSec
          : typeof maxDuration === 'number' && Number.isFinite(maxDuration)
            ? maxDuration
            : 25;

      const orderedAll: IndexedSegmentAnchor[] = rawSegmentsInput.map((s, idx) => ({
        segIdx:
          typeof s.segIdx === 'number' && Number.isFinite(s.segIdx)
            ? Math.max(0, Math.floor(s.segIdx))
            : typeof s.idx === 'number' && Number.isFinite(s.idx)
              ? Math.max(0, Math.floor(s.idx))
              : idx,
        startSec: Number(Math.max(0, Number(s.startSec) || 0).toFixed(2)),
        endSec: Number(Math.max(0.05, Number(s.endSec) || 0).toFixed(2)),
        text: String(s.text || '').trim(),
      }));

      const minAvailIdx = orderedAll[0].segIdx;
      const maxAvailIdx = orderedAll[orderedAll.length - 1].segIdx;
      const hasExplicitSegIndices =
        typeof startSegIdx === 'number' &&
        Number.isFinite(startSegIdx) &&
        typeof endSegIdx === 'number' &&
        Number.isFinite(endSegIdx);

      let rangeSegs: IndexedSegmentAnchor[];
      if (hasExplicitSegIndices) {
        const safeStartIdx = Math.max(minAvailIdx, Math.min(maxAvailIdx, Math.floor(startSegIdx!)));
        const safeEndIdx = Math.max(safeStartIdx, Math.min(maxAvailIdx, Math.floor(endSegIdx!)));
        rangeSegs = orderedAll.filter((s) => s.segIdx >= safeStartIdx && s.segIdx <= safeEndIdx);
      } else if (
        typeof effectiveRangeStartInput === 'number' &&
        typeof effectiveRangeEndInput === 'number'
      ) {
        rangeSegs = orderedAll.filter(
          (s) => s.endSec > effectiveRangeStartInput + 0.05 && s.startSec < effectiveRangeEndInput - 0.05
        );
      } else {
        rangeSegs = orderedAll;
      }
      if (
        rangeSegs.length === 0 &&
        typeof effectiveRangeStartInput === 'number' &&
        typeof effectiveRangeEndInput === 'number'
      ) {
        rangeSegs = orderedAll.filter(
          (s) => s.endSec > effectiveRangeStartInput + 0.05 && s.startSec < effectiveRangeEndInput - 0.05
        );
      }
      if (rangeSegs.length === 0) {
        res.status(400).json({ error: 'Verilen aralıkta geçerli transkript segmenti bulunamadı.' });
        return;
      }

      const resolvedStartSec =
        typeof effectiveRangeStartInput === 'number' && Number.isFinite(effectiveRangeStartInput) && effectiveRangeStartInput >= 0
          ? Number(effectiveRangeStartInput.toFixed(2))
          : rangeSegs[0].startSec;
      const resolvedEndSec =
        typeof effectiveRangeEndInput === 'number' &&
        Number.isFinite(effectiveRangeEndInput) &&
        effectiveRangeEndInput > resolvedStartSec + 0.5
          ? Number(effectiveRangeEndInput.toFixed(2))
          : Math.max(resolvedStartSec + 2, rangeSegs[rangeSegs.length - 1].endSec);
      const totalDur = Math.max(
        resolvedEndSec,
        orderedAll[orderedAll.length - 1].endSec
      );
      const effectiveMaxSec = Math.max(15, Math.min(180, Math.round(Number(requestedMaxSec) || 25)));
      const rangeDur = Math.max(2, resolvedEndSec - resolvedStartSec);
      const idealSceneDur = Math.max(10, Math.min(24, Math.round(effectiveMaxSec * 0.72)));
      const computedTargetCount = Math.max(
        Math.ceil(rangeDur / effectiveMaxSec),
        Math.min(40, Math.round(rangeDur / idealSceneDur))
      );

      const resolvedDocContext =
        documentaryContext.trim() ||
        orderedAll
          .slice(0, 6)
          .map((s) => s.text)
          .join(' ')
          .slice(0, 420);

      const result = await runAnchoredScenePlanWindow(
        req,
        keyPool,
        {
          windowSegments: rangeSegs,
          blockStartSegIdx: rangeSegs[0].segIdx,
          blockEndSegIdx: rangeSegs[rangeSegs.length - 1].segIdx,
          windowStartSec: resolvedStartSec,
          windowEndSec: resolvedEndSec,
          totalDurationSec: totalDur,
          startOrderNumber: effectiveStartOrder,
          documentaryContext: resolvedDocContext,
          previousSceneSummary,
          previousConsecutiveStaticCount,
          styleDirection: (visualStyle || styleDirection || '').trim(),
          targetSceneCount: computedTargetCount,
          maxSceneDurationSec: effectiveMaxSec,
          model,
          studioFlow: effectiveStudioFlow,
        },
        {
          allowMegaSceneReplan: true,
          allowMinorSplitCalls: false,
          logLabel: 'regenerate-scene-range',
        }
      );

      res.json({
        scenes: result.scenes,
        modelUsed: result.modelUsed,
        ...(typeof startSceneIndex === 'number' ? { startSceneIndex } : {}),
        ...(typeof endSceneIndex === 'number' ? { endSceneIndex } : {}),
        rangeStartSegIdx: rangeSegs[0].segIdx,
        rangeEndSegIdx: rangeSegs[rangeSegs.length - 1].segIdx,
        rangeStartSec: resolvedStartSec,
        rangeEndSec: resolvedEndSec,
        ...(result.isHybridMode ? { editorialAdjustments: result.editorialAdjustments } : {}),
      });
    } catch (err) {
      const parsedErr = parseErrorStatus(err);
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/regenerate-scene-range', parsedErr.message, err, {
        statusCode: parsedErr.httpStatus,
        code: parsedErr.code,
      });
      res.status(parsedErr.httpStatus).json({
        error: parsedErr.message,
        code: parsedErr.code,
        upstreamStatus: parsedErr.upstreamStatus,
        retryable: parsedErr.retryable,
      });
    }
  });

  // 4. Extract Selective Dialogue & Sacred Scripture Subtitles (.SRT)
  // Supports mode: 'offline' (default, 0-AI regex engine) | 'ai' (Gemini with automatic offline fallback)
  app.post('/api/extract-dialogue-subtitles', async (req: Request, res: Response) => {
    try {
      const {
        indexedSegments = [],
        segments: rawSegments = [],
        documentaryContext = '',
        model = 'gemini-4-hydrogen',
        mode = 'offline',
      } = req.body as {
        indexedSegments?: Array<{ idx?: number; startSec: number; endSec: number; text: string }>;
        segments?: Array<{ startSec: number; endSec: number; text: string }>;
        documentaryContext?: string;
        model?: string;
        mode?: 'offline' | 'ai';
      };

      const sourceSegments =
        Array.isArray(indexedSegments) && indexedSegments.length > 0
          ? indexedSegments.map((s, i) => ({
              idx: Number.isFinite(Number(s.idx)) ? Number(s.idx) : i,
              startSec: Number(s.startSec) || 0,
              endSec: Number(s.endSec) || 0,
              text: String(s.text || '').trim(),
            }))
          : Array.isArray(rawSegments) && rawSegments.length > 0
            ? rawSegments.map((s, i) => ({
                idx: i,
                startSec: Number(s.startSec) || 0,
                endSec: Number(s.endSec) || 0,
                text: String(s.text || '').trim(),
              }))
            : [];

      if (sourceSegments.length === 0) {
        res.status(400).json({ error: 'Altyazı çıkarılacak transkript bölümü boş.' });
        return;
      }

      const requestedMode: 'offline' | 'ai' = mode === 'ai' ? 'ai' : 'offline';

      // Default 0-AI Regex Engine (0 quota, instant)
      if (requestedMode === 'offline') {
        const offlineEntries = extractDialogueSubtitlesOffline(sourceSegments);
        res.json({
          entries: offlineEntries,
          modelUsed: '0-AI Regex Motoru',
          modeUsed: 'offline',
        });
        return;
      }

      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      if (!hasActiveLlmBackend(keyPool, llmConfig)) {
        const offlineEntries = extractDialogueSubtitlesOffline(sourceSegments);
        res.json({
          entries: offlineEntries,
          modelUsed: '0-AI Regex Motoru (AI Yedek)',
          modeUsed: 'offline',
          fallbackFromAi: true,
        });
        return;
      }

      const segByIdx = new Map<number, { idx: number; startSec: number; endSec: number; text: string }>();
      for (const s of sourceSegments) {
        segByIdx.set(s.idx, s);
      }

      const transcriptLines = sourceSegments
        .map(
          (s) =>
            `[#${s.idx} | ${formatMMSS(Number(s.startSec))}-${formatMMSS(Number(s.endSec))} (${Number(s.startSec).toFixed(2)}s-${Number(s.endSec).toFixed(2)}s)] ${String(s.text || '').trim()}`
        )
        .join('\n');

      const firstSegIdx = sourceSegments[0].idx;
      const lastSegIdx = sourceSegments[sourceSegments.length - 1].idx;

      const systemInstruction = `Sen ödüllü bir Türkçe belgesel editörü, dinler tarihi araştırmacısı ve altyazı uzmanısın.
Görevin, sana verilen zaman damgalı Türkçe belgesel transkripti bölümünü (#${firstSegIdx} ile #${lastSegIdx} arası) SATIR SATIR, BAŞTAN SONA eksiksiz tarayarak videonun üzerine özel altyazı olarak basılacak TÜM doğrudan konuşmaları (diyalogları) ve TÜM kutsal metin / tarihi metin alıntılarını (ayet, hadis, dua, kitabe, mektup) eksiksiz ayıklamaktır.

EKSİKSİZ TARAMA — HİÇBİR AYETİ VE DİYALOĞU KAÇIRMA:
- ASLA sayı kotası koyma! Bu bölümde 0 tane varsa [] döndür; ama 5, 12 veya 25 tane gerçek ayet/diyalog varsa HEPSİNİ eksiksiz çıkar. "Yeterince seçtim" deyip ortadaki veya sondaki ayet/diyalogları ASLA atlama!
- ÇOK ÖNEMLİ — TIRNAKSIZ ASR TRANSKRİPT UYARISI: Bu transkript ses kaydından otomatik çıkarıldığı (Deepgram) için metinde GENELLİKLE tırnak işareti (" ") ve iki nokta (:) YOKTUR! Bir ayet veya diyalog, anlatıcının cümlesinin hemen devamında noktasız/tırnaksız akabilir. Bu yüzden satırları anlam ve kip (1. ve 2. tekil/çoğul şahıs hitapları, emir kipleri, soru cümleleri, ayet üslubu) üzerinden dikkatle oku!

KESİNLİKLE YAKALAMAN GEREKENLER (TEK BİR TANESİNİ BİLE ATLA(MA)):
1. "ayet" — TÜM Kutsal Metin Ayetleri ve Vahiy Alıntıları:
   - Kur'an-ı Kerim ayetleri, Tevrat (Yaratılış, Çıkış, Levililer, Çölde Sayım, Tesniye vb.), Zebur (Mezmurlar), İncil (Matta, Markos, Luka, Yuhanna, Elçilerin İşleri, Mektuplar vb.) ve Peygamber kitaplarından (Yeşaya, Yeremya, Daniel, Hezekiel vb.) okunan HER ayet/pasaj.
   - Kitap veya sure adı açıkça geçsin ("Kur'an'da şöyle buyrulur...", "Tevrat'ta şöyle yazar...", "Bakara suresinde...", "İncil'de dedi ki...") VEYA kitap adı hiç söylenmeden doğrudan okunsun ("Ey iman edenler...", "Rab şöyle diyor...", "Başlangıçta Tanrı...", "Oku, yaratan Rabbinin adıyla...", "Göklerin egemenliği...", "Sizi yaratan O'dur..."), HEPSİNİ mutlaka yakala!
   - Bir ayet birden fazla ardışık segmente yayılıyorsa hepsini tek bütün olarak (veya çok uzunsa anlamlı 2 parça halinde) eksiksiz al.

2. "diyalog" — TÜM Doğrudan Sözler, Emirler, Sorular, Cevaplar ve Dualar:
   - Bir kralın, peygamberin, rahibin, bilginin, komutanın, elçinin, sahabenin, yöneticinin veya halktan birinin doğrudan ağzından aktarılan HER söz!
   - Tırnaksız Türkçe kalıpları özellikle dikkatle yakala:
     * "... dedi", "... diye sordu", "... diye seslendi", "... diye haykırdı", "... diye cevap verdi", "... cevabını verdi", "... diye fısıldadı", "... diye uyardı", "... diye yemin etti", "... buyurdu", "... emretti", "... ilan etti", "... şöyle dedi ...", "... şu sözlerle karşılık verdi ...", "... şöyle dua etti / yakardı ..."
     * Örnek (tırnaksız ASR): "Kral öfkeyle elçiye dönüp sen kim oluyorsun da bana meydan okuyorsun dedi" → source: "Kral", text: "\\"Sen kim oluyorsun da bana meydan okuyorsun?\\""
     * Örnek (tırnaksız ASR): "Peygamber korkmayın Allah bizimle beraberdir diye seslendi" → source: "Peygamber", text: "\\"Korkmayın, Allah bizimle beraberdir.\\""
   - Karşılıklı diyaloglarda (A bir şey dedi, B ona cevap verdi, A tekrar konuştu) HER konuşmacının repliğini AYRI AYRI çıkar; sadece ilk cümleyi alıp cevabı asla atlama!

3. "alinti" — Doğrudan Okunan Hadis, Tarihi Mektup, Ferman, Kitabe veya Klasik Eser Cümleleri:
   - Doğrudan metinden okunan hadisler, tarihi fermanlar, mektuplar, taş kitabeler (örn. Kiros Silindiri, Hammurabi Kanunları, tarihçi/filozof alıntıları).

SEÇMEYECEKLERİN (SADECE BUNLARI ATLA):
- Yalnızca düz 3. tekil şahıs belgesel dış ses anlatımı, tarihî özet, yorum ve sahne geçişleri (örn. "Bunun üzerine ordu kuzeye doğru ilerledi ve üç gün sonra şehre ulaştı." veya içinde doğrudan söz bulunmayan dolaylı özetler: "Kral barış teklifini reddetti.").

KAYNAK / REFERANS ("source") KURALLARI — ÇOK ÖNEMLİ:
- "ayet" türü için: Okunan ayetin Kur'an-ı Kerim, Tevrat, İncil veya Zebur'da TAM OLARAK hangi sure/kitap ve bölüm:ayet numarasında geçtiğini tespit etmeye çalış!
  * Transkriptte geçiyorsa VEYA ayet metninden kesin olarak tanıyabiliyorsan tam referansı kısa Türkçe biçimde yaz:
    - Kur'an-ı Kerim örnekleri: "Bakara: 15", "Âl-i İmrân: 189", "Enfal: 30", "Yûsuf: 4" (aralık varsa "Bakara: 15-16").
    - Tevrat / İncil / Zebur örnekleri: "Matta 5:9", "Çölde Sayım 6:24", "Daniel 2:20", "Yaratılış 1:1", "Mezmurlar 23:1" (sadece bölüm kesinse "Matta: 1", "Çölde Sayım: 1").
  * KESİN KURAL: Ayetin tam sure/kitap + ayet/bölüm numarasından %100 emin değilsen ASLA tahmin yürütme veya numara uydurma! Ayrıca "Kur'an Ayeti", "Kur'an", "Tevrat", "İncil", "Zebur", "Kutsal Metin" gibi genel/belirsiz kitap adlarını ASLA yazma — emin olamadığında "source" alanını mutlaka BOŞ STRİNG ("") bırak! Böylece ekranda yalnızca ayetin kendisi tırnak içinde ("...") görünür.
- "diyalog" türü için: Konuşan kişinin kısa ve net Türkçe adını/unvanını yaz (örn: "Kral Nabukadnezar", "Başrahip", "Hz. Musa", "Firavun", "Kral", "Hz. Muhammed", "Elçi").
- "alinti" türü için: Varsa eserin/yazarın/kitabenin spesifik adını yaz (örn: "Herodot", "Kiros Silindiri", "Buhari"); yoksa "" bırak.

ZAMANLAMA VE METİN KURALLARI:
- Her seçilen satır için transkriptteki tam başlangıç ve bitiş satır numaralarını (startSegmentIdx, endSegmentIdx) ve o alıntının transkript içindeki kesin saniye aralığını (startSec, endSec) ver.
- Eğer bir diyalog veya ayet uzun bir transkript satırının ortasında başlıyorsa (örneğin başında "Kral öfkeyle haykırdı" veya "Tevrat'ta şöyle yazar" anlatıcı girişi varsa), "text" alanına SADECE söylenen sözü/ayeti yaz ve "startSec" değerini o sözün başladığı yaklaşık saniyeye koy (ancak ilgili segmentin [startSec .. endSec] aralığı içinde kal).
- "text" alanına anlatıcının "dedi / buyurdu / şöyle yazar" gibi çerçeve giriş-çıkış sözlerini koyma; yalnızca söylenen diyalog cümlesini veya okunan ayet/alıntı metnini düzgün Türkçe imla ile çift tırnak içinde ("...") yaz.
- Çok uzun (15+ saniyelik) bir ayet veya konuşma varsa okunabilirliği korumak için 1–2 cümlelik (4–12 sn) ardışık parçalara böl.`;

      const prompt = `BELGESEL BAĞLAMI:
${documentaryContext.trim() || '(Genel bağlam transkriptten anlaşılacaktır.)'}

NUMARALI VE ZAMAN DAMGALI TRANSKRİPT BÖLÜMÜ (#${firstSegIdx} – #${lastSegIdx}):
${transcriptLines}

GÖREVİN: Yukarıdaki #${firstSegIdx} ile #${lastSegIdx} arasındaki TÜM satırları tek tek kontrol et ve içinde geçen HER BİR doğrudan diyaloğu (tırnaksız "... dedi / sordu / buyurdu / seslendi" cümleleri ve karşılıklı cevaplar dahil), HER BİR kutsal metin ayetini (Kur'an, Tevrat, İncil, Zebur) ve HER BİR doğrudan tarihi/hadis alıntısını EKSİKSİZ olarak JSON dizisi halinde çıkar. Hiçbir ayet veya diyaloğu atlama! Ayetlerde kesin sure/kitap + ayet referansını ("Bakara: 15", "Matta 5:9", "Daniel 2:20", "Çölde Sayım: 1" gibi) yalnızca %100 eminsen yaz; emin değilsen "source" alanını "" (boş) bırak. Bu bölümde gerçekten hiçbiri yoksa [] döndür.`;

      let response: Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>;
      let modelUsed = model;
      try {
        const resObj = await generateContentWithKeyAndModelFailover({
          keyPool,
          requestedModel: model,
          contents: prompt,
          label: 'extract-dialogue-subtitles',
          prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
          llmConfig,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  startSegmentIdx: {
                    type: Type.INTEGER,
                    description: 'Exact segment #idx from the input where this dialogue/verse begins.',
                  },
                  endSegmentIdx: {
                    type: Type.INTEGER,
                    description: 'Exact segment #idx from the input where this dialogue/verse ends.',
                  },
                  startSec: {
                    type: Type.NUMBER,
                    description: 'Start timestamp in seconds anchored within startSegmentIdx.',
                  },
                  endSec: {
                    type: Type.NUMBER,
                    description: 'End timestamp in seconds anchored within endSegmentIdx.',
                  },
                  source: {
                    type: Type.STRING,
                    description:
                      'For diyalog: speaker name (e.g. "Kral", "Başrahip"). For ayet: EXACT scripture citation with chapter/verse number in Turkish (e.g. "Bakara: 15", "Matta 5:9", "Çölde Sayım: 1", "Daniel 2:20") ONLY if 100% certain; NEVER output generic book names like "Kur\'an Ayeti" or "Tevrat"—use empty string "" instead when uncertain.',
                  },
                  text: {
                    type: Type.STRING,
                    description: 'Exact Turkish spoken quote or sacred verse text cleanly wrapped in double quotes ("...").',
                  },
                  kind: {
                    type: Type.STRING,
                    description: 'Category: "diyalog", "ayet", or "alinti".',
                  },
                },
                required: ['startSegmentIdx', 'endSegmentIdx', 'startSec', 'endSec', 'source', 'text', 'kind'],
              },
            },
          },
        });
        response = resObj.response;
        modelUsed = resObj.modelUsed;
      } catch (aiErr) {
        const parsedErr = parseErrorStatus(aiErr);
        console.warn(
          '[/api/extract-dialogue-subtitles] AI başarısız, otomatik 0-AI Regex Motoru yedeğine geçiliyor:',
          parsedErr.upstreamStatus,
          parsedErr.message
        );
        const fallbackEntries = extractDialogueSubtitlesOffline(sourceSegments);
        res.json({
          entries: fallbackEntries,
          modelUsed: '0-AI Regex Motoru (AI Yedek)',
          modeUsed: 'offline',
          fallbackFromAi: true,
        });
        return;
      }

      const rawItems = parseJsonArrayFromLlmResponse<{
        startSegmentIdx?: number;
        endSegmentIdx?: number;
        startSec?: number;
        endSec?: number;
        source?: string;
        text?: string;
        kind?: string;
      }>(response.text ?? '[]');
      const entries: Array<{
        startSec: number;
        endSec: number;
        source: string;
        text: string;
        kind: 'diyalog' | 'ayet' | 'alinti';
      }> = [];

      const minWinSec = sourceSegments[0].startSec;
      const maxWinSec = sourceSegments[sourceSegments.length - 1].endSec;

      const GENERIC_SCRIPTURE_ONLY_RE =
        /^(?:kur['’]?an(?:-ı\s*kerim)?(?:\s+ayeti)?|tevrat(?:\s+ayeti|\s+pasajı)?|[iİ]ncil(?:\s+ayeti)?|zebur(?:\s+ayeti)?|kutsal\s+(?:kitap|metin)|kitab-ı\s*mukaddes|eski\s+ahit|yeni\s+ahit|ayet)$/i;

      const ensureQuotedText = (raw: string): string => {
        const cleaned = raw.replace(/\s+/g, ' ').trim();
        if (!cleaned) return '';
        if (
          (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
          (cleaned.startsWith('“') && cleaned.endsWith('”'))
        ) {
          return cleaned;
        }
        const stripped = cleaned.replace(/^["“”']+/, '').replace(/["“”']+$/, '').trim();
        return stripped ? `"${stripped}"` : '';
      };

      const normForSubMatch = (s: string): string =>
        s
          .toLocaleLowerCase('tr-TR')
          .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim();

      for (const item of rawItems) {
        const rawTextVal = String(item?.text || '').replace(/\s+/g, ' ').trim();
        if (!rawTextVal) continue;

        const sIdx = Number(item.startSegmentIdx);
        const eIdx = Number(item.endSegmentIdx);
        const startSeg = segByIdx.get(sIdx);
        const endSeg = segByIdx.get(Number.isFinite(eIdx) ? Math.max(sIdx, eIdx) : sIdx) || startSeg;

        // Anchor strictly to the real Deepgram segment bounds so timestamps can NEVER drift
        let sSec = Number(item.startSec);
        let eSec = Number(item.endSec);

        if (startSeg) {
          if (!Number.isFinite(sSec) || sSec < startSeg.startSec - 0.5 || sSec > startSeg.endSec) {
            sSec = startSeg.startSec;
          } else {
            sSec = Math.max(startSeg.startSec, sSec);
          }

          // Sub-segment refinement: if LLM just echoed startSeg.startSec on a longer segment that starts
          // with narrator lead-in (e.g. "Kral şöyle dedi ..."), interpolate startSec to where the quote starts.
          const segDur = startSeg.endSec - startSeg.startSec;
          if (segDur > 3.5 && Math.abs(sSec - startSeg.startSec) < 0.25 && startSeg.text.length > 20) {
            const normSeg = normForSubMatch(startSeg.text);
            const quoteWords = normForSubMatch(rawTextVal).split(' ').filter(Boolean);
            const probe = quoteWords.slice(0, Math.min(4, quoteWords.length)).join(' ');
            if (probe.length >= 6) {
              const pos = normSeg.indexOf(probe);
              if (pos > 6 && normSeg.length > 0) {
                const ratio = Math.min(0.85, pos / normSeg.length);
                sSec = Math.min(startSeg.endSec - 0.8, startSeg.startSec + segDur * ratio);
              }
            }
          }
        } else {
          sSec = Number.isFinite(sSec) ? Math.max(minWinSec, Math.min(maxWinSec - 0.5, sSec)) : minWinSec;
        }

        if (endSeg) {
          if (!Number.isFinite(eSec) || eSec > endSeg.endSec + 0.5 || eSec <= sSec) {
            eSec = endSeg.endSec;
          } else {
            eSec = Math.min(endSeg.endSec, eSec);
          }
        } else {
          eSec = Number.isFinite(eSec) ? Math.min(maxWinSec, Math.max(sSec + 1.5, eSec)) : sSec + 3;
        }

        if (eSec <= sSec + 0.4) {
          eSec = Math.min(maxWinSec, sSec + 1.5);
        }

        const rawKind = String(item.kind || '').toLowerCase();
        const kind: 'diyalog' | 'ayet' | 'alinti' =
          rawKind === 'ayet' ? 'ayet' : rawKind === 'alinti' ? 'alinti' : 'diyalog';

        let source = String(item.source || '')
          .replace(/[:\s]+$/, '')
          .trim();

        if (kind === 'ayet') {
          // Only keep source if it's a real specific chapter/verse citation (contains a digit and is not a generic label).
          // Otherwise leave source empty so only the quoted verse ("...") is displayed.
          if (!source || !/\d/.test(source) || GENERIC_SCRIPTURE_ONLY_RE.test(source)) {
            source = '';
          }
        } else if (kind === 'diyalog') {
          source = source || 'Konuşmacı';
        }

        const text = ensureQuotedText(rawTextVal);
        if (!text) continue;

        entries.push({
          startSec: Number(sSec.toFixed(2)),
          endSec: Number(eSec.toFixed(2)),
          source,
          text,
          kind,
        });
      }

      entries.sort((a, b) => a.startSec - b.startSec);
      res.json({ entries, modelUsed, modeUsed: 'ai' });
    } catch (err) {
      const parsedErr = parseErrorStatus(err);
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/extract-dialogue-subtitles', parsedErr.message, err, {
        statusCode: parsedErr.httpStatus,
        code: parsedErr.code,
      });
      res.status(parsedErr.httpStatus).json({
        error: parsedErr.message,
        code: parsedErr.code,
        upstreamStatus: parsedErr.upstreamStatus,
        retryable: parsedErr.retryable,
      });
    }
  });

  /**
   * POST /api/extract-chapter-titles
   * Supports:
   * - Optional `ttsCleanedScript`: 100%-exact chapter heading extraction from `[BÖLÜM BAŞI]` markers matched to Deepgram timestamps
   * - `mode: 'offline'` (default, 0-AI 1.75s silence anchor engine + double-silence sandwich + outro guard)
   * - `mode: 'ai'` (Gemini with silence anchors, outro guard, and automatic offline fallback on 429/503).
   */
  app.post('/api/extract-chapter-titles', async (req, res) => {
    try {
      const {
        indexedSegments = [],
        segments: rawSegments = [],
        totalDurationSec = 0,
        defaultDurationSec = 7,
        model = 'gemini-4-hydrogen',
        mode = 'offline',
        ttsCleanedScript,
      } = req.body as {
        indexedSegments?: Array<{ segIdx?: number; idx?: number; startSec: number; endSec: number; text: string }>;
        segments?: Array<{ segIdx?: number; idx?: number; startSec: number; endSec: number; text: string }>;
        totalDurationSec?: number;
        defaultDurationSec?: number;
        model?: string;
        mode?: 'offline' | 'ai';
        ttsCleanedScript?: string;
      };

      const inputSegs =
        Array.isArray(indexedSegments) && indexedSegments.length > 0
          ? indexedSegments
          : Array.isArray(rawSegments) && rawSegments.length > 0
            ? rawSegments
            : [];

      if (inputSegs.length === 0) {
        res.status(400).json({ error: 'Bölüm başlığı çıkarılacak transkript boş.' });
        return;
      }

      const orderedChapterSegs: IndexedSegmentAnchor[] = inputSegs.map((s, i) => ({
        segIdx:
          typeof s.segIdx === 'number' && Number.isFinite(s.segIdx)
            ? Math.floor(s.segIdx)
            : typeof s.idx === 'number' && Number.isFinite(s.idx)
              ? Math.floor(s.idx)
              : i,
        startSec: Number(Math.max(0, Number(s.startSec) || 0).toFixed(2)),
        endSec: Number(Math.max(0.05, Number(s.endSec) || 0).toFixed(2)),
        text: String(s.text || '').trim(),
      }));

      const safeDur = Math.max(
        1,
        Number(totalDurationSec) || orderedChapterSegs[orderedChapterSegs.length - 1].endSec
      );
      const safeDefaultVisDur = Math.max(3, Math.min(15, Number(defaultDurationSec) || 7));

      // Optional 100%-Exact `script_tts_cleaned.txt` matcher (0-AI, locks exact headings to exact transcript timestamps)
      if (typeof ttsCleanedScript === 'string' && ttsCleanedScript.trim().length > 0) {
        const scriptMatch = matchTtsScriptChaptersToSegments(ttsCleanedScript, orderedChapterSegs, {
          totalDurationSec: safeDur,
          defaultDurationSec: safeDefaultVisDur,
        });
        if (scriptMatch.totalHeadings === 0) {
          res.status(400).json({
            error:
              'Yüklenen dosyada [BÖLÜM BAŞI] işareti bulunamadı. Lütfen script_tts_cleaned.txt dosyasını seçin.',
          });
          return;
        }
        if (scriptMatch.chapters.length === 0) {
          res.status(400).json({
            error: `Metinde ${scriptMatch.totalHeadings} adet [BÖLÜM BAŞI] başlığı bulundu ancak yüklü transkriptle eşleşmedi. Doğru ses/SRT dosyasının yüklü olduğundan emin olun.`,
          });
          return;
        }
        res.json({
          chapters: scriptMatch.chapters,
          modelUsed: `script_tts_cleaned.txt (%100 Kesin · ${scriptMatch.matchedCount}/${scriptMatch.totalHeadings})`,
          modeUsed: 'offline',
          matchedHeadingsCount: scriptMatch.matchedCount,
          totalScriptHeadingsCount: scriptMatch.totalHeadings,
          unmatchedHeadings: scriptMatch.unmatchedHeadings,
        });
        return;
      }

      const requestedMode: 'offline' | 'ai' = mode === 'ai' ? 'ai' : 'offline';

      // Default 0-AI Traditional Chapter Title Engine (0 quota, instant, outro-protected)
      if (requestedMode === 'offline') {
        const offlineRes = extractChapterTitlesOffline(orderedChapterSegs, {
          totalDurationSec: safeDur,
          defaultDurationSec: safeDefaultVisDur,
          minSilenceGapSec: 1.3,
        });
        res.json({
          chapters: offlineRes.chapters,
          modelUsed: '0-AI Sessizlik Motoru',
          modeUsed: 'offline',
          detectedSilenceAnchors: offlineRes.detectedSilenceAnchors,
          skippedOutroAnchors: offlineRes.skippedOutroAnchors,
        });
        return;
      }

      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      if (!hasActiveLlmBackend(keyPool, llmConfig)) {
        const offlineRes = extractChapterTitlesOffline(orderedChapterSegs, {
          totalDurationSec: safeDur,
          defaultDurationSec: safeDefaultVisDur,
          minSilenceGapSec: 1.3,
        });
        res.json({
          chapters: offlineRes.chapters,
          modelUsed: '0-AI Sessizlik Motoru (AI Yedek)',
          modeUsed: 'offline',
          fallbackFromAi: true,
          detectedSilenceAnchors: offlineRes.detectedSilenceAnchors,
          skippedOutroAnchors: offlineRes.skippedOutroAnchors,
        });
        return;
      }

      const segByIdx = new Map<number, IndexedSegmentAnchor>();
      for (const s of orderedChapterSegs) {
        segByIdx.set(s.segIdx, s);
      }

      const minSegIdx = orderedChapterSegs[0].segIdx;
      const maxSegIdx = orderedChapterSegs[orderedChapterSegs.length - 1].segIdx;

      // Detect definitive chapter silence anchors (Rule 1 >=1.30s + Rule 2 Double-Silence Sandwich + Outro Guard)
      const silenceAnchors = detectChapterSilenceAnchors(orderedChapterSegs, 1.3, safeDur);
      const outroAnchors = silenceAnchors.filter((a) => a.isOutro);
      const earliestOutroSec =
        outroAnchors.length > 0 ? Math.min(...outroAnchors.map((a) => a.startSec)) : Infinity;
      const silenceGapAnchors = silenceAnchors.filter(
        (a) => !a.isOutro && (a.detectionRule === 'sandwich' || a.gapSec >= 1.3)
      );
      const silenceBySegIdx = new Map<number, ChapterSilenceAnchor>();
      for (const anchor of silenceGapAnchors) {
        silenceBySegIdx.set(anchor.segIdx, anchor);
      }
      const outroBySegIdx = new Set<number>(outroAnchors.map((a) => a.segIdx));

      const compactLinesText = orderedChapterSegs
        .filter((s) => s.text.length > 0)
        .map((s) => {
          const line = `[SEG #${s.segIdx} | ${formatMMSSTenth(s.startSec)}-${formatMMSSTenth(s.endSec)}] ${s.text.replace(/\s+/g, ' ').trim()}`;
          if (outroBySegIdx.has(s.segIdx)) {
            return `[KAPANIŞ/OUTRO — BÖLÜM BAŞLIĞI EKLEME]\n${line}`;
          }
          const silenceAnchor = silenceBySegIdx.get(s.segIdx);
          if (silenceAnchor) {
            return `[BÖLÜM SESSİZLİĞİ: ${silenceAnchor.gapSec.toFixed(2)} sn boşluk sonrası -> SEG #${silenceAnchor.segIdx} | ${formatMMSSTenth(silenceAnchor.startSec)}]\n${line}`;
          }
          return line;
        })
        .join('\n');

      const silenceSummaryBlock =
        silenceGapAnchors.length > 0
          ? `\nTESPİT EDİLEN KESİN BÖLÜM SESSİZLİĞİ ÇAPALARI (>= 1.35 sn TTS bölüm geçiş boşlukları — ÖNCELİKLİ KİLİT NOKTALARI):\n` +
            `- [AÇILIŞ -> SEG #${minSegIdx} | ${formatMMSSTenth(orderedChapterSegs[0].startSec)}] ${extractTranscriptSnippet(orderedChapterSegs[0].text, 70)}\n` +
            silenceGapAnchors
              .map(
                (a) =>
                  `- [BÖLÜM SESSİZLİĞİ: ${a.gapSec.toFixed(2)} sn boşluk sonrası -> SEG #${a.segIdx} | ${formatMMSSTenth(a.startSec)}] ${extractTranscriptSnippet(a.text, 70)}`
              )
              .join('\n') +
            `\n`
          : '';

      const minChapters = safeDur < 180 ? 2 : safeDur < 900 ? 3 : 5;
      const maxChapters = safeDur < 180 ? 5 : safeDur < 900 ? 8 : safeDur < 2400 ? 12 : 16;

      const systemInstruction = `Sen ödüllü bir Türkçe tarih belgeseli yönetmeni ve kurgu uzmanısın.
Görevin, numaralı ve zaman damgalı belgesel transkriptini baştan sona inceleyerek anlatıda konunun, dönemin, mekânın veya ana olayın değiştiği gerçek BÖLÜM GEÇİŞLERİNİ tespit etmek ve her bölüm geçişi için sol altta çıkacak kısa, vurucu bir Türkçe bölüm başlığı yazmaktır.

KURALLAR:
1. BÖLÜM SAYISI: Toplam süreye (${formatMMSS(safeDur)}) uygun olarak yalnızca ${minChapters} ile ${maxChapters} arasında ANA bölüm geçişi belirle. Her küçük cümle veya paragraf için bölüm uydurma; sadece izleyiciye "şimdi yeni bir bölüme / döneme / olaya geçiyoruz" hissi veren gerçek dönüm noktalarını seç!
2. BÖLÜM SESSİZLİĞİ ÇAPALARI & KAPANIŞ (OUTRO) KORUMASI (EN KRİTİK KURAL — SIFIR KAYMA):
   - TTS seslendirmede her yeni bölüm başından önce ~1.75 sn sessizlik bırakılmıştır; bu noktalar transkriptte "[BÖLÜM SESSİZLİĞİ: X.XX sn boşluk sonrası -> SEG #k | MM:SS.t]" olarak işaretlenmiştir.
   - Bölüm başlıklarını ÖNCELİKLE bu kesin "[BÖLÜM SESSİZLİĞİ -> SEG #k]" noktalarına ve açılış segmentine (SEG #${minSegIdx}) kilitle!
   - "[KAPANIŞ/OUTRO — BÖLÜM BAŞLIĞI EKLEME]" olarak işaretli veya abone ol / beğen / yorum / sonraki video içeren kapanış kısmına ASLA bölüm başlığı ekleme!
   - Saniye tahmin etme! Her bölüm başlığını mutlaka yeni bölüm cümlesinin başladığı TAM [SEG #N] numarasına (startSegIdx: ${minSegIdx}..${maxSegIdx}) çapala.
   - Önceki konunun kapanış cümlesini, özet cümlesini veya 5–10 saniye öncesindeki hazırlık cümlesini KESİNLİKLE seçme!
   - "triggerPhrase" alanına, yeni bölümü açan o cümlenin transkriptte birebir geçen İLK 3–6 KELİMESİNİ aynen kopyala (hiç kelime değiştirme!).
   - İlk bölüm başlığı belgeselin açılış cümlesinin başladığı segmentte (startSegIdx=${minSegIdx}) yer alabilir.
3. BAŞLIK FORMATI ("title"):
   - Çok kısa, güçlü, sinematik belgesel başlığı olsun: 2–5 kelime (en fazla ~36 karakter).
   - Nokta ile bitirme, tırnak işareti kullanma.
   - Örnekler: "Çölün Sessizliği", "Babil'in Yükselişi", "Büyük Kuşatma", "Sürgün Yılları", "Tapınağın Yeniden İnşası".
4. ÜST ETİKET ("eyebrow"):
   - Kısa ve şık bir üst etiket ver: örneğin "BÖLÜM 1", "BÖLÜM 2" (veya belirgin bir tarih varsa "BÖLÜM 2 · M.Ö. 586").
5. SIRALAMA: Kronolojik sırada olsun ve iki bölüm geçişi arasında anlamlı bir süre bulunsun.`;

      const prompt = `BELGESEL TOPLAM SÜRESİ: ${formatMMSS(safeDur)} (${safeDur.toFixed(1)} saniye)
${silenceSummaryBlock}
NUMARALI VE ZAMAN DAMGALI TRANSKRİPT ([SEG #${minSegIdx}] .. [SEG #${maxSegIdx}]):
${compactLinesText}

Yukarıdaki belgesel transkripti için ana bölüm geçişlerini (${minChapters}–${maxChapters} adet) kronolojik JSON dizisi olarak döndür. Öncelikle "[BÖLÜM SESSİZLİĞİ]" işaretli kesin SEG #k noktalarına kilitle; "[KAPANIŞ/OUTRO]" kısmına ASLA başlık ekleme; her bölüm için yeni konuyu açan TAM startSegIdx ([SEG #N]) ve transkriptten birebir kopyalanmış triggerPhrase (ilk 3-6 kelime) değerini ver!`;

      let response: Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>;
      let modelUsed = model;
      try {
        const resObj = await generateContentWithKeyAndModelFailover({
          keyPool,
          requestedModel: model,
          contents: prompt,
          label: 'extract-chapter-titles',
          prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
          llmConfig,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  startSegIdx: {
                    type: Type.INTEGER,
                    description: `Exact [SEG #N] index (${minSegIdx}..${maxSegIdx}) of the transcript segment where the NEW chapter sentence actually starts (never the previous closing segment or outro).`,
                  },
                  triggerPhrase: {
                    type: Type.STRING,
                    description: 'Exact verbatim first 3-6 words of the sentence in the transcript that starts this new chapter.',
                  },
                  eyebrow: {
                    type: Type.STRING,
                    description: 'Short uppercase Turkish chapter eyebrow label (e.g. "BÖLÜM 1" or "BÖLÜM 2 · M.Ö. 586").',
                  },
                  title: {
                    type: Type.STRING,
                    description: 'Concise, evocative Turkish chapter title (2-5 words, max ~36 chars, no trailing period).',
                  },
                },
                required: ['startSegIdx', 'triggerPhrase', 'eyebrow', 'title'],
              },
            },
          },
        });
        response = resObj.response;
        modelUsed = resObj.modelUsed;
      } catch (aiErr) {
        const parsedErr = parseErrorStatus(aiErr);
        console.warn(
          '[/api/extract-chapter-titles] AI 429/503/hata aldı, otomatik 0-AI Sessizlik Motoru yedeğine geçiliyor:',
          parsedErr.upstreamStatus,
          parsedErr.message
        );
        const offlineRes = extractChapterTitlesOffline(orderedChapterSegs, {
          totalDurationSec: safeDur,
          defaultDurationSec: safeDefaultVisDur,
          minSilenceGapSec: 1.35,
        });
        res.json({
          chapters: offlineRes.chapters,
          modelUsed: '0-AI Sessizlik Motoru (AI Yedek)',
          modeUsed: 'offline',
          fallbackFromAi: true,
          detectedSilenceAnchors: offlineRes.detectedSilenceAnchors,
          skippedOutroAnchors: offlineRes.skippedOutroAnchors,
        });
        return;
      }

      const rawItems = parseJsonArrayFromLlmResponse<{
        startSegIdx?: number;
        segmentIdx?: number;
        startSec?: number;
        triggerPhrase?: string;
        eyebrow?: string;
        title?: string;
      }>(response.text ?? '[]');
      const minGapSec = safeDur < 240 ? 12 : 35;

      const normalizeForMatch = (txt: string): string =>
        txt
          .toLocaleLowerCase('tr-TR')
          .replace(/[^a-zçğıöşü0-9\s]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

      const resolveAnchoredChapterStart = (
        rawSegIdx: number,
        rawStartSec: number,
        triggerPhrase: string
      ): { startSec: number; startSegIdx: number } => {
        const baseSegIdx = Number.isFinite(rawSegIdx)
          ? Math.max(minSegIdx, Math.min(maxSegIdx, Math.round(rawSegIdx)))
          : findNearestSegIdxBySec(orderedChapterSegs, rawStartSec);

        const needle = normalizeForMatch(triggerPhrase);
        const needleWords = needle.split(' ').filter((w) => w.length >= 2);
        const searchKey = needleWords.slice(0, 4).join(' ');

        const candidateIndices = [baseSegIdx, baseSegIdx + 1, baseSegIdx + 2, baseSegIdx - 1];
        if (searchKey.length >= 5) {
          for (const cIdx of candidateIndices) {
            const cSeg = segByIdx.get(cIdx);
            if (!cSeg || !cSeg.text) continue;
            const hay = normalizeForMatch(cSeg.text);
            if (hay.indexOf(searchKey) >= 0) {
              return { startSec: cSeg.startSec, startSegIdx: cSeg.segIdx };
            }
          }
        }

        const seg = segByIdx.get(baseSegIdx);
        if (seg) {
          return { startSec: seg.startSec, startSegIdx: seg.segIdx };
        }
        return {
          startSec: Number.isFinite(rawStartSec) ? Math.max(0, Math.min(safeDur - 2, rawStartSec)) : 0,
          startSegIdx: minSegIdx,
        };
      };

      const chapters: Array<{
        startSec: number;
        startSegIdx: number;
        durationSec: number;
        eyebrow: string;
        title: string;
        snappedToSilenceGapSec?: number;
      }> = [];

      for (const item of rawItems) {
        const title = String(item?.title || '')
          .replace(/^["“”'\s]+|["“”'.\s]+$/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!title) continue;

        const chosenIdx = Number.isFinite(Number(item.startSegIdx))
          ? Number(item.startSegIdx)
          : Number(item.segmentIdx);
        const anchored = resolveAnchoredChapterStart(
          chosenIdx,
          Number(item.startSec),
          String(item.triggerPhrase || '')
        );

        // Outro Guard for AI output: never allow chapters at/after detected outro or containing outro CTA in tail
        if (anchored.startSec >= earliestOutroSec - 1.5) continue;
        const tailSegText = segByIdx.get(anchored.startSegIdx)?.text || '';
        if (
          anchored.startSegIdx > minSegIdx &&
          safeDur - anchored.startSec <= Math.max(60, safeDur * 0.12) &&
          (OUTRO_CTA_RE.test(tailSegText) || OUTRO_CTA_RE.test(title))
        ) {
          continue;
        }

        // Server-side Silence Magnet (Snap): lock chapter within ±4.5s of a non-outro chapter silence anchor
        const snapped = snapChapterToSilenceAnchor(
          anchored.startSec,
          anchored.startSegIdx,
          silenceAnchors,
          4.5,
          1.3
        );

        const eyebrow = String(item?.eyebrow || '')
          .replace(/\s+/g, ' ')
          .trim();

        chapters.push({
          startSec: Number(Math.max(0, Math.min(safeDur - 1, snapped.startSec)).toFixed(2)),
          startSegIdx: snapped.startSegIdx,
          durationSec: safeDefaultVisDur,
          eyebrow,
          title,
          ...(typeof snapped.snappedToSilenceGapSec === 'number'
            ? { snappedToSilenceGapSec: snapped.snappedToSilenceGapSec }
            : {}),
        });
      }

      chapters.sort((a, b) => a.startSec - b.startSec);

      const deduped: typeof chapters = [];
      for (const ch of chapters) {
        const prev = deduped[deduped.length - 1];
        if (prev && ch.startSec - prev.startSec < minGapSec) continue;
        deduped.push(ch);
      }

      res.json({
        chapters: deduped,
        modelUsed,
        modeUsed: 'ai',
        detectedSilenceAnchors: silenceGapAnchors.length,
        skippedOutroAnchors: outroAnchors.length,
      });
    } catch (err) {
      const parsedErr = parseErrorStatus(err);
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/extract-chapter-titles', parsedErr.message, err, {
        statusCode: parsedErr.httpStatus,
        code: parsedErr.code,
      });
      res.status(parsedErr.httpStatus).json({
        error: parsedErr.message,
        code: parsedErr.code,
        upstreamStatus: parsedErr.upstreamStatus,
        retryable: parsedErr.retryable,
      });
    }
  });

  /**
   * POST /api/audit-sync
   * 2-Layer Scene Plan & Chapter Title Sync / Drift Auditor:
   * - Supports mode: 'offline' (default, 0-AI mathematical + Turkish stem/year semantic audit <100ms)
   *   | 'ai' (mathematical + Gemini semantic referee with automatic offline fallback).
   */
  app.post('/api/audit-sync', async (req: Request, res: Response) => {
    try {
      const {
        segments = [],
        scenes = [],
        chapterTitles = [],
        totalDurationSec = 0,
        maxSceneSec,
        maxVisualDuration,
        model = 'gemini-4-hydrogen',
        mode,
        skipAi = false,
      } = req.body as {
        segments?: Array<{ startSec: number; endSec: number; text: string }>;
        scenes?: Array<{
          orderNumber?: number;
          title?: string;
          era?: string;
          startSec: number;
          endSec: number;
          durationSec?: number;
          imagePrompt?: string;
          mediaType?: string;
          startSegIdx?: number;
          endSegIdx?: number;
          isFallbackSplit?: boolean;
        }>;
        chapterTitles?: Array<{
          id?: string;
          startSec: number;
          durationSec?: number;
          eyebrow?: string;
          title?: string;
        }>;
        totalDurationSec?: number;
        maxSceneSec?: number;
        maxVisualDuration?: number;
        model?: string;
        mode?: 'offline' | 'ai';
        skipAi?: boolean;
      };

      const effectiveAuditMaxSceneSec = Math.max(
        8,
        Math.min(180, Number(maxSceneSec ?? maxVisualDuration) || 25)
      );
      const giantThresholdSec = getSyncAuditorGiantThresholdSec(effectiveAuditMaxSceneSec);

      if (!Array.isArray(segments) || segments.length === 0) {
        res.status(400).json({ error: 'Senkron denetimi için transkript segmentleri gereklidir.' });
        return;
      }

      const normalizedSegments = segments.map((s) => ({
        startSec: Number(Math.max(0, Number(s.startSec) || 0).toFixed(2)),
        endSec: Number(Math.max(0.05, Number(s.endSec) || 0).toFixed(2)),
        text: String(s.text || '').trim(),
      }));

      const normalizedScenes = Array.isArray(scenes)
        ? scenes.map((sc, idx) => {
            const sSec = Number(Math.max(0, Number(sc.startSec) || 0).toFixed(2));
            const eSec = Number(Math.max(sSec, Number(sc.endSec) || 0).toFixed(2));
            const dSec =
              typeof sc.durationSec === 'number' && Number.isFinite(sc.durationSec) && sc.durationSec > 0
                ? Number(sc.durationSec.toFixed(2))
                : Number((eSec - sSec).toFixed(2));
            return {
              orderNumber: Number.isFinite(Number(sc.orderNumber)) ? Number(sc.orderNumber) : idx + 1,
              title: String(sc.title || `Sahne ${idx + 1}`).trim(),
              era: String(sc.era || '').trim(),
              startSec: sSec,
              endSec: eSec,
              durationSec: dSec,
              imagePrompt: String(sc.imagePrompt || '').trim(),
              mediaType: String(sc.mediaType || '').trim(),
              ...(sc.isFallbackSplit ? { isFallbackSplit: true } : {}),
            };
          })
        : [];

      const normalizedChapters = Array.isArray(chapterTitles)
        ? chapterTitles.map((ch, idx) => ({
            ...(ch.id ? { id: String(ch.id) } : {}),
            startSec: Number(Math.max(0, Number(ch.startSec) || 0).toFixed(2)),
            title: String(ch.title || `Bölüm ${idx + 1}`).trim(),
          }))
        : [];

      // Layer 1: Mathematical Audit (0 API, outro-aware silence anchor check)
      const mathResult = runMathematicalSyncAudit({
        segments: normalizedSegments,
        scenes: normalizedScenes,
        chapterTitles: normalizedChapters,
        totalDurationSec: Number(totalDurationSec) || 0,
      });

      const requestedMode: 'offline' | 'ai' = skipAi || mode !== 'ai' ? 'offline' : 'ai';

      // Default 0-AI Offline Semantic + Structural + Mathematical Audit (<100ms, 0 API)
      if (requestedMode === 'offline') {
        const sceneAudits = runOfflineSemanticSyncAudit(normalizedSegments, normalizedScenes, {
          maxSceneSec: effectiveAuditMaxSceneSec,
        });
        const okScenes = sceneAudits.filter((s) => s.status === 'ok').length;
        const warningScenes = sceneAudits.filter((s) => s.status === 'warning').length;
        const driftedScenes = sceneAudits.filter((s) => s.status === 'drifted').length;
        const giantScenes = sceneAudits.filter((s) => s.issueCodes?.includes('giant_scene')).length;
        const cloneBlockScenes = sceneAudits.filter((s) =>
          s.issueCodes?.includes('clone_block')
        ).length;
        const criticalScenes = sceneAudits.filter(
          (s) => s.severity === 'error' || s.status === 'drifted'
        ).length;

        res.json({
          ok: true,
          modeUsed: 'offline',
          modelUsed: '0-AI Hızlı Denetim',
          aiAuditPerformed: false,
          giantThresholdSec,
          summary: {
            totalScenes: sceneAudits.length,
            okScenes,
            warningScenes,
            driftedScenes,
            giantScenes,
            cloneBlockScenes,
            criticalScenes,
            mathIssueCount: mathResult.mathIssues.length,
            totalDurationSec: mathResult.totalDurationSec,
            coveredStartSec: mathResult.coveredStartSec,
            coveredEndSec: mathResult.coveredEndSec,
            totalChapters: mathResult.chapterAudits.length,
            lockedChapters: mathResult.lockedChapters,
            driftedChapters: mathResult.driftedChapters,
            detectedSilenceAnchors: mathResult.detectedSilenceAnchors.length,
          },
          mathIssues: mathResult.mathIssues,
          sceneAudits,
          chapterAudits: mathResult.chapterAudits,
        });
        return;
      }

      // Layer 2 (Optional AI Mode): Gemini Semantic Sync Referee with automatic offline fallback
      const sceneAuditMap = new Map<
        number,
        { status: 'ok' | 'warning' | 'drifted'; reason: string }
      >();

      let aiAuditPerformed = false;
      let aiAuditNote: string | undefined;
      let modelUsed: string | null = null;
      let modeUsed: 'offline' | 'ai' = 'ai';

      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      if (normalizedScenes.length > 0 && hasActiveLlmBackend(keyPool, llmConfig)) {
        const BATCH_SIZE = 45;
        const refereeSystemInstruction = `Sen titiz bir Türkçe belgesel kurgu ve senkron denetçisisin.
Görevin: Sana verilen her sahnenin başlığını (title) ve kısa görsel prompt özetini, tam o sahnenin saniye aralığında anlatıcının söylediği GERÇEK transkript metniyle karşılaştırmak ve anlamsal kayma olup olmadığını denetlemektir.

DEĞERLENDİRME KRİTERLERİ:
- "ok": Sahne başlığı ve görseli, o saniye aralığındaki transkript anlatımıyla uyumlu veya doğrudan atmosferini destekliyor.
- "warning": Kısmi konu/dönem kayması var veya sahne anlatımın hafifçe gerisinde/önünde kalmış görünüyor.
- "drifted": Sahne başlığı/görseli o saniyelerde anlatılan konudan tamamen kopuk, başka bir olaya veya farklı bir bölüme kaymış!

KURALLAR:
- Her sahne için kısa, net Türkçe "reason" yaz ("ok" olanlarda boş "" bırakabilirsin; "warning" ve "drifted" olanlarda 1 kısa cümleyle somut nedeni yaz).
- Gereksiz yere panik yapma; belgesellerde atmosferik stok/harita/grafik sahneler transkriptin temasını destekliyorsa "ok" ver. Sadece gerçek uyumsuzlukları "warning" veya "drifted" işaretle.`;

        try {
          for (let bStart = 0; bStart < normalizedScenes.length; bStart += BATCH_SIZE) {
            const batch = normalizedScenes.slice(bStart, bStart + BATCH_SIZE);
            const batchLines = batch
              .map((sc) => {
                const overlappingText = normalizedSegments
                  .filter((seg) => seg.endSec > sc.startSec + 0.05 && seg.startSec < sc.endSec)
                  .map((seg) => seg.text)
                  .join(' ')
                  .replace(/\s+/g, ' ')
                  .trim()
                  .slice(0, 260);
                const shortPrompt = sc.imagePrompt.replace(/\s+/g, ' ').trim().slice(0, 140);
                return `Sahne #${sc.orderNumber} [${formatMMSSTenth(sc.startSec)}-${formatMMSSTenth(sc.endSec)}] | Başlık: "${sc.title}"${sc.mediaType ? ` (${sc.mediaType})` : ''} | Prompt: "${shortPrompt || '-'}" | Transkript: "${overlappingText || '(bu aralıkta konuşma yok)'}"`;
              })
              .join('\n');

            const refereePrompt = `Aşağıdaki ${batch.length} belgesel sahnesini gerçek transkript metinleriyle karşılaştır ve her biri için senkron durumunu JSON dizisi olarak döndür:\n\n${batchLines}`;

            const { response, modelUsed: used } = await generateContentWithKeyAndModelFailover({
              keyPool,
              requestedModel: model || 'gemini-4-hydrogen',
              contents: refereePrompt,
              label: `audit-sync:batch-${Math.floor(bStart / BATCH_SIZE) + 1}`,
              prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
              llmConfig,
              config: {
                systemInstruction: refereeSystemInstruction,
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      orderNumber: { type: Type.INTEGER },
                      status: {
                        type: Type.STRING,
                        enum: ['ok', 'warning', 'drifted'],
                      },
                      reason: { type: Type.STRING },
                    },
                    required: ['orderNumber', 'status', 'reason'],
                  },
                },
              },
            });

            modelUsed = used;
            aiAuditPerformed = true;

            const parsed = parseJsonArrayFromLlmResponse<{
              orderNumber?: number;
              status?: string;
              reason?: string;
            }>(response.text ?? '[]');
            if (Array.isArray(parsed)) {
              for (const row of parsed) {
                const ord = Number(row?.orderNumber);
                if (!Number.isFinite(ord)) continue;
                const status: 'ok' | 'warning' | 'drifted' =
                  row.status === 'drifted'
                    ? 'drifted'
                    : row.status === 'warning'
                      ? 'warning'
                      : 'ok';
                const reason = String(row.reason || '').replace(/\s+/g, ' ').trim();
                sceneAuditMap.set(ord, { status, reason });
              }
            }
          }
        } catch (aiErr) {
          const parsedErr = parseErrorStatus(aiErr);
          console.warn(
            '[/api/audit-sync] AI hakem başarısız, otomatik 0-AI Hızlı Denetim yedeğine geçiliyor:',
            parsedErr.message
          );
          modeUsed = 'offline';
          modelUsed = '0-AI Hızlı Denetim (AI Yedek)';
          aiAuditNote = `AI hakemi yanıt veremediği için 0-AI Hızlı Denetim uygulandı (${parsedErr.message}).`;
        }
      } else if (normalizedScenes.length > 0 && keyPool.length === 0) {
        modeUsed = 'offline';
        modelUsed = '0-AI Hızlı Denetim';
        aiAuditNote = 'Gemini API anahtarı bulunamadığı için 0-AI Hızlı Denetim uygulandı.';
      }

      const structuralAi = detectStructuralSceneIssues(normalizedScenes, effectiveAuditMaxSceneSec);
      const sceneAudits: SyncSceneAuditItemServer[] = aiAuditPerformed
        ? normalizedScenes.map((sc, idx) => {
            const evalRes = sceneAuditMap.get(sc.orderNumber);
            const aiStatus = evalRes?.status ?? 'ok';
            const aiReason = evalRes?.reason ?? '';
            const struct = structuralAi.byIndex.get(idx);
            const isCritical = Boolean(struct?.isGiant || struct?.isClone || aiStatus === 'drifted');
            const mergedStatus: 'ok' | 'warning' | 'drifted' = isCritical
              ? 'drifted'
              : struct?.isFallbackSplit || aiStatus === 'warning'
                ? 'warning'
                : 'ok';
            const mergedSeverity: 'ok' | 'warning' | 'error' = isCritical
              ? 'error'
              : mergedStatus === 'warning'
                ? 'warning'
                : 'ok';
            const issueCodes: SyncAuditIssueCode[] = [
              ...(struct?.issueCodes || []),
              ...(aiStatus === 'drifted' || aiStatus === 'warning' ? (['semantic_drift'] as const) : []),
            ];
            const reasonParts = [...(struct?.reasons || [])];
            if (aiReason && !reasonParts.includes(aiReason)) reasonParts.push(aiReason);
            return {
              orderNumber: sc.orderNumber,
              title: sc.title,
              startSec: sc.startSec,
              endSec: sc.endSec,
              durationSec: sc.durationSec,
              status: mergedStatus,
              severity: mergedSeverity,
              ...(issueCodes.length > 0 ? { issueCodes: Array.from(new Set(issueCodes)) } : {}),
              reason: reasonParts.join(' · '),
            };
          })
        : runOfflineSemanticSyncAudit(normalizedSegments, normalizedScenes, {
            maxSceneSec: effectiveAuditMaxSceneSec,
          });

      const okScenes = sceneAudits.filter((s) => s.status === 'ok').length;
      const warningScenes = sceneAudits.filter((s) => s.status === 'warning').length;
      const driftedScenes = sceneAudits.filter((s) => s.status === 'drifted').length;
      const giantScenes = sceneAudits.filter((s) => s.issueCodes?.includes('giant_scene')).length;
      const cloneBlockScenes = sceneAudits.filter((s) =>
        s.issueCodes?.includes('clone_block')
      ).length;
      const criticalScenes = sceneAudits.filter(
        (s) => s.severity === 'error' || s.status === 'drifted'
      ).length;

      res.json({
        ok: true,
        modeUsed,
        modelUsed: modelUsed || '0-AI Hızlı Denetim',
        aiAuditPerformed,
        giantThresholdSec,
        ...(aiAuditNote ? { aiAuditNote } : {}),
        summary: {
          totalScenes: sceneAudits.length,
          okScenes,
          warningScenes,
          driftedScenes,
          giantScenes,
          cloneBlockScenes,
          criticalScenes,
          mathIssueCount: mathResult.mathIssues.length,
          totalDurationSec: mathResult.totalDurationSec,
          coveredStartSec: mathResult.coveredStartSec,
          coveredEndSec: mathResult.coveredEndSec,
          totalChapters: mathResult.chapterAudits.length,
          lockedChapters: mathResult.lockedChapters,
          driftedChapters: mathResult.driftedChapters,
          detectedSilenceAnchors: mathResult.detectedSilenceAnchors.length,
        },
        mathIssues: mathResult.mathIssues,
        sceneAudits,
        chapterAudits: mathResult.chapterAudits,
      });
    } catch (err) {
      const parsedErr = parseErrorStatus(err);
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/audit-sync', parsedErr.message, err, {
        statusCode: parsedErr.httpStatus,
        code: parsedErr.code,
      });
      res.status(parsedErr.httpStatus).json({
        error: parsedErr.message,
        code: parsedErr.code,
        upstreamStatus: parsedErr.upstreamStatus,
        retryable: parsedErr.retryable,
      });
    }
  });

  // 5. Project Folder Management & Local Media Service (BelgeselStudyosu_v2/projects/<slug>/)
  app.post('/api/projects/init', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as { name?: string; slug?: string };
      const rawInput = (body.slug || body.name || '').trim();
      const projectSlug = sanitizeProjectSlug(rawInput || `belgesel_${Date.now()}`);
      const { projectDir, created } = await ensureProjectStructure(projectSlug);

      res.json({
        ok: true,
        projectSlug,
        created,
        projectPath: path.relative(WORKSPACE_ROOT, projectDir).replace(/\\/g, '/'),
        mediaDirs: [...PROJECT_MEDIA_SUBDIRS],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Proje klasörü oluşturulamadı.';
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/projects/init', msg, err);
      res.status(400).json({ error: msg });
    }
  });

  /**
   * Backward-compatible manifest enrichment for v3.8-B cinematic transition director:
   * - Propagates `motionTemplate` from `motionSpec.template` when absent.
   * - Maps `chapterTitles` (and/or existing scene `chapter`/`section` fields) onto scenes
   *   with `chapter`, `chapterTitle`, and `is_chapter_start` (always `false` on scene 0 so
   *   `brand_intro -> scene 1` never triggers a double blackout).
   */
  const enrichTimelineSceneTransitionMeta = (
    timelineObj: Record<string, unknown>
  ): Record<string, unknown> => {
    const rawScenes = timelineObj.scenes;
    if (!Array.isArray(rawScenes) || rawScenes.length === 0) {
      return timelineObj;
    }

    const rawChapters = Array.isArray(timelineObj.chapterTitles) ? timelineObj.chapterTitles : [];
    const validChapters = rawChapters
      .filter(
        (ch): ch is Record<string, unknown> =>
          Boolean(ch) &&
          typeof ch === 'object' &&
          !Array.isArray(ch) &&
          typeof (ch as Record<string, unknown>).title === 'string' &&
          String((ch as Record<string, unknown>).title).trim().length > 0
      )
      .map((ch, idx) => ({
        startSec: Number.isFinite(Number(ch.startSec)) ? Math.max(0, Number(ch.startSec)) : 0,
        chapter:
          typeof ch.eyebrow === 'string' && ch.eyebrow.trim()
            ? ch.eyebrow.trim()
            : `BÖLÜM ${idx + 1}`,
        chapterTitle: String(ch.title).trim(),
      }))
      .sort((a, b) => a.startSec - b.startSec);

    let cursorSec = 0;
    const sceneBounds = rawScenes.map((entry) => {
      const sc =
        entry && typeof entry === 'object' && !Array.isArray(entry)
          ? (entry as Record<string, unknown>)
          : {};
      const dur = Number.isFinite(Number(sc.durationSec))
        ? Math.max(0.1, Number(sc.durationSec))
        : 0.1;
      const start = Number.isFinite(Number(sc.startSec))
        ? Math.max(0, Number(sc.startSec))
        : cursorSec;
      const end =
        Number.isFinite(Number(sc.endSec)) && Number(sc.endSec) > start
          ? Number(sc.endSec)
          : start + dur;
      cursorSec = end;
      return { start, end };
    });

    const chapterStartMap = new Map<number, { chapter: string; chapterTitle: string }>();
    for (const ch of validChapters) {
      let targetIdx = -1;
      for (let k = 0; k < sceneBounds.length; k++) {
        const { start, end } = sceneBounds[k];
        if (ch.startSec >= start - 0.05 && ch.startSec < end) {
          if (k + 1 < sceneBounds.length && end - ch.startSec <= 1.0 && ch.startSec - start > 2.0) {
            targetIdx = k + 1;
          } else {
            targetIdx = k;
          }
          break;
        }
      }
      if (targetIdx < 0) {
        let bestDist = Number.POSITIVE_INFINITY;
        for (let k = 0; k < sceneBounds.length; k++) {
          const d = Math.abs(sceneBounds[k].start - ch.startSec);
          if (d < bestDist) {
            bestDist = d;
            targetIdx = k;
          }
        }
      }
      if (targetIdx >= 0 && !chapterStartMap.has(targetIdx)) {
        chapterStartMap.set(targetIdx, {
          chapter: ch.chapter,
          chapterTitle: ch.chapterTitle,
        });
      }
    }

    let activeChapter: { chapter: string; chapterTitle: string } | null = null;
    let prevExplicitChapterKey = '';

    timelineObj.scenes = rawScenes.map((entry, idx) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return entry;
      }
      const sc: Record<string, unknown> = { ...(entry as Record<string, unknown>) };
      const ms =
        sc.motionSpec && typeof sc.motionSpec === 'object' && !Array.isArray(sc.motionSpec)
          ? (sc.motionSpec as Record<string, unknown>)
          : null;
      if (
        (!sc.motionTemplate || typeof sc.motionTemplate !== 'string' || !sc.motionTemplate.trim()) &&
        ms &&
        typeof ms.template === 'string' &&
        ms.template.trim()
      ) {
        sc.motionTemplate = ms.template.trim();
      }

      const explicitFlag =
        typeof sc.is_chapter_start === 'boolean'
          ? sc.is_chapter_start
          : typeof sc.isChapterStart === 'boolean'
            ? sc.isChapterStart
            : undefined;
      const explicitKey = String(
        sc.chapterTitle ?? sc.chapter ?? sc.sectionTitle ?? sc.section ?? ''
      ).trim();

      const started = chapterStartMap.get(idx);
      if (started) {
        activeChapter = started;
        if (!sc.chapter) sc.chapter = started.chapter;
        if (!sc.chapterTitle) sc.chapterTitle = started.chapterTitle;
        sc.is_chapter_start = idx > 0 ? (explicitFlag ?? true) : false;
      } else if (activeChapter) {
        if (!sc.chapter) sc.chapter = activeChapter.chapter;
        if (!sc.chapterTitle) sc.chapterTitle = activeChapter.chapterTitle;
        if (explicitFlag !== undefined) {
          sc.is_chapter_start = idx > 0 ? explicitFlag : false;
        } else if (sc.is_chapter_start === undefined) {
          sc.is_chapter_start = false;
        }
      } else if (explicitFlag !== undefined) {
        sc.is_chapter_start = idx > 0 ? explicitFlag : false;
      } else if (explicitKey) {
        sc.is_chapter_start = idx > 0 && explicitKey !== prevExplicitChapterKey;
      }

      if (explicitKey) {
        prevExplicitChapterKey = explicitKey;
      } else if (activeChapter) {
        prevExplicitChapterKey = activeChapter.chapterTitle;
      }
      return sc;
    });

    return timelineObj;
  };

  app.post('/api/projects/:slug/save-timeline', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }

      const body = (req.body || {}) as {
        timeline?: Record<string, unknown>;
        subtitlesSrt?: string | null;
        chaptersAss?: string | null;
        kineticSubtitlesAss?: string | null;
      };

      if (!body.timeline || typeof body.timeline !== 'object' || Array.isArray(body.timeline)) {
        res.status(400).json({ error: 'Geçerli bir timeline JSON nesnesi gönderilmelidir.' });
        return;
      }

      const { projectDir } = await ensureProjectStructure(rawSlug);
      const savedFiles: string[] = [];

      const timelineToSave = body.timeline as Record<string, unknown>;
      // Materialize any AI-generated motionSpec.inlineHtml directly into media/motion/custom_<id>.html
      if (Array.isArray(timelineToSave.scenes)) {
        for (let i = 0; i < timelineToSave.scenes.length; i++) {
          const sc = timelineToSave.scenes[i] as Record<string, unknown>;
          const ms = sc?.motionSpec as Record<string, unknown> | undefined;
          if (
            ms &&
            typeof ms === 'object' &&
            typeof ms.inlineHtml === 'string' &&
            ms.inlineHtml.trim().length > 0
          ) {
            const rawToken = String(sc.id ?? sc.orderNumber ?? i + 1).trim();
            const safeToken =
              rawToken
                .replace(/[^a-zA-Z0-9_-]+/g, '_')
                .replace(/^_+|_+$/g, '')
                .slice(0, 48) || `scene_${i + 1}`;
            const htmlFilename = `custom_${safeToken}.html`;
            const htmlTarget = resolveSafePathWithin(projectDir, 'media/motion', htmlFilename);
            if (htmlTarget) {
              await fsp.writeFile(htmlTarget, sanitizeCustomMotionHtml(ms.inlineHtml), 'utf-8');
              ms.template = 'custom_html';
              ms.customHtmlPath = `media/motion/${htmlFilename}`;
              delete ms.inlineHtml;
              savedFiles.push(`media/motion/${htmlFilename}`);
            }
          }
        }
      }

      enrichTimelineSceneTransitionMeta(timelineToSave);

      const timelinePath = resolveSafePathWithin(projectDir, 'timeline.json');
      if (!timelinePath) {
        res.status(403).json({ error: 'Güvenli olmayan hedef dosya yolu.' });
        return;
      }
      // v4.0-D: serialise per project + atomic temp->rename (never leaves a gap for concurrent render-motion readers)
      await withProjectTimelineLock(rawSlug, async () => {
        await writeJsonFileAtomic(timelinePath, timelineToSave);
      });
      savedFiles.push('timeline.json');

      if (typeof body.subtitlesSrt === 'string' && body.subtitlesSrt.trim().length > 0) {
        const srtPath = resolveSafePathWithin(projectDir, 'subtitles.srt');
        if (srtPath) {
          await fsp.writeFile(srtPath, body.subtitlesSrt, 'utf-8');
          savedFiles.push('subtitles.srt');
        }
      }

      if (typeof body.chaptersAss === 'string' && body.chaptersAss.trim().length > 0) {
        const assPath = resolveSafePathWithin(projectDir, 'chapters.ass');
        if (assPath) {
          await fsp.writeFile(assPath, body.chaptersAss, 'utf-8');
          savedFiles.push('chapters.ass');
        }
      }

      if (typeof body.kineticSubtitlesAss === 'string' && body.kineticSubtitlesAss.trim().length > 0) {
        const kineticAssPath = resolveSafePathWithin(projectDir, 'kinetic_subtitles.ass');
        if (kineticAssPath) {
          await fsp.writeFile(kineticAssPath, body.kineticSubtitlesAss, 'utf-8');
          savedFiles.push('kinetic_subtitles.ass');
        }
      }

      res.json({
        ok: true,
        projectSlug: rawSlug,
        projectPath: path.relative(WORKSPACE_ROOT, projectDir).replace(/\\/g, '/'),
        savedFiles,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'timeline.json kaydedilemedi.';
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/projects/:slug/save-timeline', msg, err, {
        projectSlug: String(req.params.slug || '').trim(),
      });
      res.status(500).json({ error: msg });
    }
  });

  const resolveMediaIntakeTargets = () => {
    const fallbackRoot = path.resolve(WORKSPACE_ROOT, 'media-library');
    const { libraryRoot } = resolvePersonalMediaLibraryInfo({
      localLibraryJsonPath: LOCAL_LIBRARY_JSON,
      fallbackRootDir: fallbackRoot,
    });
    const workspaceIntakeDir = path.resolve(WORKSPACE_ROOT, 'media-library', 'yeni_kategoriler');
    const extraIntakeDirs: string[] = [];
    if (
      fs.existsSync(workspaceIntakeDir) &&
      path.resolve(workspaceIntakeDir).toLowerCase() !==
        path.resolve(libraryRoot, 'yeni_kategoriler').toLowerCase()
    ) {
      extraIntakeDirs.push(workspaceIntakeDir);
    }
    return { libraryRoot, extraIntakeDirs };
  };

  const buildStrictMediaIntakeInvokers = async (
    req: Request,
    signal?: AbortSignal
  ): Promise<{ llmInvoker?: IntakeLlmInvoker; visionInvoker?: IntakeVisionInvoker }> => {
    const keyPool = resolveGeminiKeyPool(req);
    const reqCfg = resolveLlmConfigFromRequest(req);
    let customBaseUrl = reqCfg.customBaseUrl;
    let customModel = reqCfg.customModel;
    if (!customBaseUrl || !customModel) {
      try {
        const { defaults } = await readStudioDefaults(STUDIO_DEFAULTS_FILE);
        if (!customBaseUrl && defaults.customLlmBaseUrl) {
          customBaseUrl = String(defaults.customLlmBaseUrl).trim();
        }
        if (!customModel && defaults.customLlmModel) {
          customModel = String(defaults.customLlmModel).trim();
        }
      } catch {
        // ignore defaults read failure
      }
    }

    // Strict guardrail: ALWAYS use central router `gemini_with_custom_fallback`
    // (Hydrogen first -> 2s Colab qwen4:latest) with `allowFlashFallback: false`!
    const strictLlmConfig: ResolvedLlmRequestConfig = {
      provider: 'gemini_with_custom_fallback',
      customBaseUrl,
      customModel: customModel || 'qwen4:latest',
      customApiKey: reqCfg.customApiKey,
      allowFlashFallback: false,
    };

    if (!hasActiveLlmBackend(keyPool, strictLlmConfig)) {
      return {};
    }

    const llmInvoker: IntakeLlmInvoker = async ({ prompt, systemInstruction, label, signal: callSignal }) => {
      const effectiveSignal = callSignal || signal;
      const { response, modelUsed } = await generateContentWithKeyAndModelFailover({
        keyPool,
        requestedModel: 'gemini-4-hydrogen',
        contents: prompt as never,
        label,
        llmConfig: strictLlmConfig,
        allowFlashFallback: false,
        propagateContextLengthError: true,
        retryWaitRangeMs: [1200, 2000],
        signal: effectiveSignal,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
        },
      });
      return { text: response.text ?? '', modelUsed };
    };

    const visionInvoker: IntakeVisionInvoker = async ({
      prompt,
      systemInstruction,
      images,
      label,
      signal: callSignal,
    }) => {
      const effectiveSignal = callSignal || signal;
      const parts: Array<Record<string, unknown>> = [{ text: prompt }];
      for (const img of images) {
        parts.push({ text: `\n--- GÖRSEL #${img.index} (${img.filename}) ---` });
        parts.push({
          inlineData: {
            mimeType: img.mimeType,
            data: img.dataBase64,
          },
        });
      }
      const { response, modelUsed } = await generateContentWithKeyAndModelFailover({
        keyPool,
        requestedModel: 'gemini-4-hydrogen',
        contents: [{ role: 'user', parts }] as never,
        label,
        llmConfig: strictLlmConfig,
        allowFlashFallback: false,
        propagateContextLengthError: true,
        retryWaitRangeMs: [1200, 2000],
        signal: effectiveSignal,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
        },
      });
      return { text: response.text ?? '', modelUsed };
    };

    return { llmInvoker, visionInvoker };
  };

  const handleResetProjectPlanMedia = async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      const body = (req.body || {}) as {
        backupAiImagesToLibrary?: unknown;
        autoClassify?: unknown;
      };
      const backupAiImagesToLibrary = body.backupAiImagesToLibrary !== false;
      const autoClassify = body.autoClassify !== false;
      const result = await resetProjectPlanAndMediaOnDisk(rawSlug, undefined, {
        backupAiImagesToLibrary,
      });

      let intakeAutoClassify: ClassifyAndOrganizeIntakeResult | undefined;
      if (backupAiImagesToLibrary && autoClassify && result.backedUpAiImages > 0) {
        try {
          const { libraryRoot, extraIntakeDirs } = resolveMediaIntakeTargets();
          const postResetController = new AbortController();
          const postResetTimer = setTimeout(() => postResetController.abort(), 18_000);
          try {
            const { llmInvoker, visionInvoker } = await buildStrictMediaIntakeInvokers(
              req,
              postResetController.signal
            );
            intakeAutoClassify = await classifyAndOrganizeIntake({
              mediaLibraryRoot: libraryRoot,
              extraIntakeDirs,
              localLibraryJsonPath: LOCAL_LIBRARY_JSON,
              llmInvoker,
              visionInvoker,
              parseJsonArray: parseJsonArrayFromLlmResponse,
              signal: postResetController.signal,
            });
          } finally {
            clearTimeout(postResetTimer);
          }
        } catch (classifyErr) {
          const msg = classifyErr instanceof Error ? classifyErr.message : String(classifyErr || '');
          studioLogger.warn(
            'POST /api/projects/:slug/reset-plan-media',
            `Reset sonrası otomatik medya tasnifi beklemede bırakıldı: ${msg.slice(0, 180)}`,
            { projectSlug: rawSlug }
          );
          const { libraryRoot, extraIntakeDirs } = resolveMediaIntakeTargets();
          const pending = await scanPendingIntake(libraryRoot, { extraIntakeDirs }).catch(() => null);
          intakeAutoClassify = {
            ok: true,
            status: 'deferred_llm_offline',
            moved: 0,
            deduplicated: 0,
            manualReviewNeeded: 0,
            skippedManualReview: 0,
            pendingCount: pending?.pendingCount ?? result.backedUpAiImages,
            deferredLlmOffline: true,
            modelUsed: '',
            warningMessage:
              'Hydrogen/Colab şu an açık olmadığından tasnif beklemede — hazır olduğunuzda tek tıkla tasnif edebilirsiniz.',
            details: [],
          };
        }
      }

      res.json({
        ...result,
        ...(intakeAutoClassify ? { intakeAutoClassify } : {}),
      });
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err && typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 500;
      const msg =
        err instanceof Error ? err.message : 'Proje sahne planı ve medyaları sıfırlanamadı.';
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/projects/:slug/reset-plan-media', msg, err, {
        projectSlug: String(req.params.slug || '').trim(),
        statusCode,
      });
      res.status(statusCode).json({ error: msg });
    }
  };

  app.post('/api/projects/:slug/reset-plan-media', handleResetProjectPlanMedia);
  app.post('/api/projects/:slug/reset-plan', handleResetProjectPlanMedia);

  app.get('/api/media/pending-intake', async (_req: Request, res: Response) => {
    try {
      const { libraryRoot, extraIntakeDirs } = resolveMediaIntakeTargets();
      const scan = await scanPendingIntake(libraryRoot, { extraIntakeDirs });
      res.json({
        ok: true,
        pendingCount: scan.pendingCount,
        aiArchiveCount: scan.aiArchiveCount,
        manualCount: scan.manualCount,
        existingCategories: scan.existingCategories,
        samples: scan.samples,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Bekleyen medya intake taraması başarısız oldu.';
      studioLogger.error('GET /api/media/pending-intake', msg, err);
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/media/auto-classify-intake', async (req: Request, res: Response) => {
    try {
      const { libraryRoot, extraIntakeDirs } = resolveMediaIntakeTargets();
      const { llmInvoker, visionInvoker } = await buildStrictMediaIntakeInvokers(req);
      const result = await classifyAndOrganizeIntake({
        mediaLibraryRoot: libraryRoot,
        extraIntakeDirs,
        localLibraryJsonPath: LOCAL_LIBRARY_JSON,
        llmInvoker,
        visionInvoker,
        parseJsonArray: parseJsonArrayFromLlmResponse,
      });

      studioLogger.log({
        tag: 'API-OK',
        level: 'info',
        category: 'POST /api/media/auto-classify-intake',
        message: `Otonom tasnif sonucu: status=${result.status}, moved=${result.moved}, deduplicated=${result.deduplicated}, manualReview=${result.manualReviewNeeded}, remaining=${result.pendingCount}`,
        context: {
          model: result.modelUsed || undefined,
          deferredLlmOffline: result.deferredLlmOffline,
        },
      });

      res.json(result);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Otonom medya tasnifi sırasında hata oluştu.';
      studioLogger.error('POST /api/media/auto-classify-intake', msg, err);
      res.status(500).json({ error: msg });
    }
  });


  app.get('/api/projects/:slug/media/*', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje adı (slug).' });
        return;
      }

      const rawWildcard = String((req.params as Record<string, string>)[0] || '').trim();
      if (!rawWildcard || rawWildcard.includes('\0')) {
        res.status(400).json({ error: 'Medya dosya yolu eksik.' });
        return;
      }

      let decodedSubPath: string;
      try {
        decodedSubPath = decodeURIComponent(rawWildcard);
      } catch {
        res.status(400).json({ error: 'Geçersiz URL kodlaması.' });
        return;
      }
      if (!decodedSubPath || decodedSubPath.includes('\0')) {
        res.status(400).json({ error: 'Geçersiz medya dosya yolu.' });
        return;
      }

      const mediaRoot = resolveSafePathWithin(PROJECTS_ROOT, rawSlug, 'media');
      if (!mediaRoot) {
        res.status(403).json({ error: 'Erişim engellendi.' });
        return;
      }
      const targetPath = resolveSafePathWithin(mediaRoot, decodedSubPath);
      if (!targetPath) {
        res.status(403).json({ error: 'Path traversal engellendi.' });
        return;
      }

      const ext = path.extname(targetPath).toLowerCase();
      const mimeType = MEDIA_MIME_BY_EXT[ext];
      if (!mimeType) {
        res.status(415).json({ error: `Desteklenmeyen medya dosya uzantısı: ${ext || '(yok)'}` });
        return;
      }

      let stat: fs.Stats;
      try {
        stat = await fsp.stat(targetPath);
      } catch {
        res.status(404).json({ error: 'Medya dosyası bulunamadı.' });
        return;
      }
      if (!stat.isFile()) {
        res.status(404).json({ error: 'Medya dosyası bulunamadı.' });
        return;
      }

      const fileSize = stat.size;
      const rangeHeader = req.headers.range;

      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'no-cache');

      const pipeSafeStream = (opts?: { start: number; end: number }) => {
        const stream = opts ? fs.createReadStream(targetPath, opts) : fs.createReadStream(targetPath);
        stream.on('error', () => {
          if (!res.headersSent) {
            res.status(500).json({ error: 'Medya dosyası okunurken hata oluştu.' });
          } else {
            res.end();
          }
        });
        res.on('close', () => {
          if (!stream.destroyed) stream.destroy();
        });
        stream.pipe(res);
      };

      if (rangeHeader && /^bytes=/i.test(rangeHeader)) {
        const rangeMatch = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i);
        if (!rangeMatch || (rangeMatch[1] === '' && rangeMatch[2] === '')) {
          res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
          return;
        }
        const rawStart = rangeMatch[1];
        const rawEnd = rangeMatch[2];
        let start = 0;
        let end = fileSize - 1;

        if (rawStart === '' && rawEnd !== '') {
          const suffixLen = Number(rawEnd);
          start = Math.max(0, fileSize - suffixLen);
        } else {
          start = Number(rawStart);
          end = rawEnd ? Math.min(fileSize - 1, Number(rawEnd)) : fileSize - 1;
        }

        if (
          !Number.isFinite(start) ||
          !Number.isFinite(end) ||
          start < 0 ||
          end >= fileSize ||
          start > end
        ) {
          res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
          return;
        }

        const chunkSize = end - start + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
        res.setHeader('Content-Length', String(chunkSize));
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        pipeSafeStream({ start, end });
        return;
      }

      res.status(200);
      res.setHeader('Content-Length', String(fileSize));
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      pipeSafeStream();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Yerel medya okunamadı.';
      console.error('[/api/projects/:slug/media/*] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  // 6. Local Personal Media Library ("Kendi Arşivim") + Natural Stock Search, Download & Auto-Fill Engine
  app.get('/api/local-library/status', (_req: Request, res: Response) => {
    try {
      const { exists, items } = readActiveLocalLibrary();
      const videoCount = items.filter((it) => it.mediaKind === 'video').length;
      const imageCount = items.filter((it) => it.mediaKind === 'image').length;
      const landscapeCount = items.filter(
        (it) =>
          it.orientation === 'landscape' ||
          (it.width > 0 && it.height > 0 && it.width >= it.height)
      ).length;

      res.json({
        ok: true,
        exists,
        totalCount: items.length,
        videoCount,
        imageCount,
        landscapeCount,
        libraryPath: path.relative(WORKSPACE_ROOT, LOCAL_LIBRARY_JSON).replace(/\\/g, '/'),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Yerel kütüphane durumu okunamadı.';
      console.error('[/api/local-library/status] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  app.get('/api/local-library/file/:id', async (req: Request, res: Response) => {
    try {
      const rawId = String(req.params.id || '').trim();
      if (!rawId || rawId.includes('/') || rawId.includes('\\') || rawId.includes('..') || rawId.includes('\0')) {
        res.status(400).json({ error: 'Geçersiz yerel arşiv dosya kimliği.' });
        return;
      }

      const { items } = readActiveLocalLibrary();
      const record = items.find((it) => it.id === rawId);
      if (!record) {
        res.status(404).json({ error: 'Kişisel arşiv kaydı bulunamadı.' });
        return;
      }

      let stat: fs.Stats;
      try {
        stat = await fsp.stat(record.filePath);
      } catch {
        res.status(404).json({ error: 'Kişisel arşiv dosyası diskte bulunamadı.' });
        return;
      }
      if (!stat.isFile()) {
        res.status(404).json({ error: 'Geçerli bir medya dosyası bulunamadı.' });
        return;
      }

      const ext = path.extname(record.filePath).toLowerCase();
      const mime = MEDIA_MIME_BY_EXT[ext] || 'application/octet-stream';
      const fileSize = stat.size;
      const rangeHeader = req.headers.range;

      res.setHeader('Content-Type', mime);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-cache');

      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (!match) {
          res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
          return;
        }
        const startStr = match[1];
        const endStr = match[2];
        let start = startStr ? parseInt(startStr, 10) : 0;
        let end = endStr ? parseInt(endStr, 10) : fileSize - 1;
        if (!startStr && endStr) {
          const suffixLen = parseInt(endStr, 10);
          start = Math.max(0, fileSize - suffixLen);
          end = fileSize - 1;
        }
        if (Number.isNaN(start) || Number.isNaN(end) || start >= fileSize || end < start) {
          res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
          return;
        }
        end = Math.min(end, fileSize - 1);
        const chunkSize = end - start + 1;

        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
        res.setHeader('Content-Length', String(chunkSize));

        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(record.filePath, { start, end });
        stream.on('error', () => {
          if (!res.headersSent) res.status(500).json({ error: 'Dosya okunamadı.' });
          else res.end();
        });
        res.on('close', () => {
          if (!stream.destroyed) stream.destroy();
        });
        stream.pipe(res);
        return;
      }

      res.setHeader('Content-Length', String(fileSize));
      if (req.method === 'HEAD') {
        res.status(200).end();
        return;
      }
      const stream = fs.createReadStream(record.filePath);
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).json({ error: 'Dosya okunamadı.' });
        else res.end();
      });
      res.on('close', () => {
        if (!stream.destroyed) stream.destroy();
      });
      res.status(200);
      stream.pipe(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Yerel arşiv dosyası sunulamadı.';
      console.error('[/api/local-library/file/:id] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  app.post('/api/stock/search', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        mediaKind?: StockMediaKind;
        query?: string;
        count?: number;
        includeLocalLibrary?: boolean;
      };
      const mediaKind: StockMediaKind = body.mediaKind === 'video' ? 'video' : 'image';
      const query = String(body.query || '').trim();
      const count = Math.max(1, Math.min(30, Math.round(Number(body.count) || 12)));
      const includeLocalLibrary = body.includeLocalLibrary !== false;

      if (!query) {
        res.status(400).json({ error: 'Arama sorgusu (query) boş olamaz.' });
        return;
      }

      const localCandidates = includeLocalLibrary
        ? searchLocalLibraryCandidates({ mediaKind, query, limit: Math.min(count, 10) })
        : [];

      const pexelsKey = resolvePexelsKey(req);
      const pixabayKey = resolvePixabayKey(req);

      const { candidates: remoteCandidates, sourcesQueried, warnings } = await searchAllStockSources({
        mediaKind,
        query,
        count,
        pexelsKey,
        pixabayKey,
      });

      const mergedSources: StockSource[] = includeLocalLibrary
        ? ['local', ...sourcesQueried]
        : [...sourcesQueried];
      const mergedCandidates: StockMediaCandidate[] = [
        ...localCandidates,
        ...remoteCandidates,
      ].slice(0, Math.max(count, localCandidates.length));

      // Keep warnings informational if usable candidates were returned
      const effectiveWarnings =
        mergedCandidates.length > 0 && warnings.length > 0 && remoteCandidates.length > 0
          ? warnings
          : localCandidates.length > 0 && remoteCandidates.length === 0
            ? warnings
            : warnings;

      res.json({
        ok: true,
        mediaKind,
        query,
        sourcesQueried: mergedSources,
        warnings: effectiveWarnings,
        candidates: mergedCandidates,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Stok medya araması başarısız oldu.';
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/stock/search', msg, err);
      res.status(500).json({ error: msg });
    }
  });


  app.post('/api/stock/download', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        projectSlug?: string;
        downloadUrl?: string;
        mediaKind?: StockMediaKind;
        sceneOrderNumber?: number;
        source?: StockSource;
        suffix?: string;
      };

      const projectSlug = String(body.projectSlug || '').trim();
      const downloadUrl = String(body.downloadUrl || '').trim();
      const mediaKind: StockMediaKind = body.mediaKind === 'video' ? 'video' : 'image';

      if (!projectSlug || !isValidProjectSlug(projectSlug)) {
        res.status(400).json({ error: 'Geçerli bir projectSlug gereklidir.' });
        return;
      }
      if (!downloadUrl) {
        res.status(400).json({ error: 'downloadUrl alanı gereklidir.' });
        return;
      }

      const downloaded = await downloadStockMediaToProject({
        projectSlug,
        downloadUrl,
        mediaKind,
        sceneOrderNumber: body.sceneOrderNumber,
        source: body.source,
        suffix: body.suffix,
      });

      res.json({
        ok: true,
        ...downloaded,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Medya dosyası indirilemedi.';
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/stock/download', msg, err, {
        projectSlug: String((req.body as { projectSlug?: string })?.projectSlug || '').trim(),
        sceneNumber: (req.body as { sceneOrderNumber?: number })?.sceneOrderNumber,
      });
      res.status(500).json({ error: msg });
    }
  });


  app.post('/api/stock/auto-fill-project', async (req: Request, res: Response) => {
    let progressSlug = '';
    let progressToken = '';
    let cancelCtrl: AbortController | null = null;
    let cancelSlug = '';
    const results: Array<{
      sceneId: string;
      orderNumber: number;
      mediaType: 'stock_video' | 'stock_image' | 'motion_graphic' | 'ai_image';
      ok: boolean;
      filename?: string;
      previewUrl?: string;
      videoClips?: Array<{ path: string; durationSec?: number }>;
      clipPreviewUrls?: string[];
      candidatesUsed?: Array<{
        id: string;
        source: StockSource;
        title: string;
        author: string;
        license: string;
      }>;
      motionBackdropImagePath?: string;
      motionNeedsAiBackdrop?: boolean;
      convertedToAi?: boolean;
      convertedMediaType?: 'ai_image' | 'motion_graphic';
      convertedImagePrompt?: string;
      convertedMotionSpec?: AutoConvertedAiSceneResult['convertedMotionSpec'];
      selectionSource?:
        | 'archive_ai_curator'
        | 'archive_keyword'
        | 'stock_vision_curator'
        | 'stock_legacy'
        | 'converted_ai_image'
        | 'converted_parallax_motion'
        | 'converted_living_photo_budget';
      curatorScore?: number;
      curatorReason?: string;
      error?: string;
    }> = [];
    try {
      const body = (req.body || {}) as {
        projectSlug?: string;
        preferLocalLibrary?: boolean;
        aiMediaCuratorEnabled?: boolean;
        model?: string;
        scenes?: Array<{
          id?: string;
          orderNumber?: number;
          cleanTitle?: string;
          title?: string;
          era?: string;
          matchedExcerpt?: string;
          durationSec?: number;
          mediaType?: string;
          filename?: string;
          videoClips?: Array<{ path?: string; durationSec?: number }>;
          stockQueries?: string[];
          imagePrompt?: string;
          motionSpec?: {
            template?: string;
            customHtmlPath?: string;
            inlineHtml?: string;
            data?: Record<string, unknown>;
          };
          status?: string;
        }>;
      };

      const rawSlug = String(body.projectSlug || '').trim();
      const preferLocalLibrary = body.preferLocalLibrary !== false;
      const aiMediaCuratorEnabled = body.aiMediaCuratorEnabled !== false;
      if (!rawSlug || !isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçerli bir projectSlug gereklidir.' });
        return;
      }

      const scenesInput = Array.isArray(body.scenes) ? body.scenes : [];
      if (scenesInput.length === 0) {
        res.status(400).json({ error: 'Doldurulacak sahne listesi boş.' });
        return;
      }

      clearAutopilotCancel(rawSlug);
      cancelSlug = rawSlug;
      cancelCtrl = registerAutopilotAbortController(rawSlug);
      const isCancelledNow = () =>
        isAutopilotCancelled(rawSlug) || Boolean(cancelCtrl?.signal.aborted);
      res.on('close', () => {
        if (!res.writableEnded && cancelCtrl && !cancelCtrl.signal.aborted) {
          cancelCtrl.abort(new AutopilotCancelledError('İstemci bağlantısı kapatıldı.'));
        }
      });

      const { projectDir: autoFillProjectDir } = await ensureProjectStructure(rawSlug);
      const pexelsKey = resolvePexelsKey(req);
      const pixabayKey = resolvePixabayKey(req);
      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      const requestedModel = String(body.model || 'gemini-4-hydrogen').trim() || 'gemini-4-hydrogen';
      const canUseAiCurator = aiMediaCuratorEnabled && hasActiveLlmBackend(keyPool, llmConfig);
      const curatorLlmInvoker = canUseAiCurator
        ? createDefaultCuratorLlmInvoker({
            keyPool,
            requestedModel,
            llmConfig,
            prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
            signal: cancelCtrl.signal,
          })
        : null;

      // Read KEEP-only (non-quarantined) local library ONCE for the entire run
      const { items: activeLocalItems } = readActiveLocalLibrary();
      const localItemById = new Map(activeLocalItems.map((it) => [it.id, it]));

      // v4.0-A: Global Media Uniqueness Lock (0 Duplicates / Documentary) across ALL scenes,
      // seeded with every media file/ID/path already assigned in `timeline.json` and `scenesInput`!
      const usedMediaKeys = new Set<string>();
      const usedLocalArchiveIds = new Set<string>();
      const archiveClusterTracker = createArchiveClusterTracker(ARCHIVE_CLUSTER_MAX_USES_PER_DOC);

      // Seed from existing project timeline.json on disk (if any) + incoming scenesInput
      const existingTimelinePath = path.join(autoFillProjectDir, 'timeline.json');
      if (fs.existsSync(existingTimelinePath)) {
        try {
          const parsedTl = JSON.parse(fs.readFileSync(existingTimelinePath, 'utf-8').replace(/^\uFEFF/, '')) as {
            scenes?: Array<Record<string, unknown>>;
          };
          if (Array.isArray(parsedTl?.scenes)) {
            seedUsedMediaKeysFromScenes(usedMediaKeys, parsedTl.scenes);
          }
        } catch {
          // Non-fatal if timeline.json doesn't exist yet or is malformed
        }
      }
      seedUsedMediaKeysFromScenes(usedMediaKeys, scenesInput as unknown as Array<Record<string, unknown>>);

      const isLocalArchiveAvailable = (id: string): boolean => {
        if (usedLocalArchiveIds.has(id)) return false;
        const rec = localItemById.get(id);
        if (!rec) return true;
        if (archiveClusterTracker.isBlocked(rec)) return false;
        return !isMediaAlreadyUsed(usedMediaKeys, {
          id: rec.id,
          source: 'local',
          filePath: rec.filePath,
          filename: rec.filename,
          cleanName: rec.cleanName,
        });
      };
      const markLocalArchiveUsed = (id: string) => {
        usedLocalArchiveIds.add(id);
        const rec = localItemById.get(id);
        if (rec) {
          archiveClusterTracker.markUsed(rec);
          markMediaAsUsed(usedMediaKeys, {
            id: rec.id,
            source: 'local',
            filePath: rec.filePath,
            filename: rec.filename,
            cleanName: rec.cleanName,
          });
        }
      };
      const queryCache = new Map<string, StockMediaCandidate[]>();
      const globalWarnings = new Set<string>();

      const getCachedCandidates = async (
        mediaKind: StockMediaKind,
        query: string
      ): Promise<{ candidates: StockMediaCandidate[]; warnings: string[] }> => {
        const cacheKey = `${mediaKind}:${query.toLowerCase()}`;
        const existing = queryCache.get(cacheKey);
        if (existing) return { candidates: existing, warnings: [] };
        // Strict auto-fill remote priority: Pexels (Browser · API-siz) -> Pixabay API -> Wikimedia Commons
        const resSearch = await searchAllStockSources({
          mediaKind,
          query,
          count: 14,
          pexelsKey,
          pixabayKey,
          orderedByPriority: true,
        });
        queryCache.set(cacheKey, resSearch.candidates);
        return { candidates: resSearch.candidates, warnings: resSearch.warnings };
      };

      const getStrictLocalFallbackCandidates = (
        mediaKind: StockMediaKind,
        searchQueries: string[],
        sceneTitle: string
      ): StockMediaCandidate[] => {
        if (!preferLocalLibrary || activeLocalItems.length === 0) return [];
        const combinedQueries = Array.from(
          new Set([...searchQueries, sceneTitle].map((q) => q.trim()).filter(Boolean))
        );
        const found: StockMediaCandidate[] = [];
        const seenIds = new Set<string>();
        for (const q of combinedQueries) {
          const matches = searchLocalLibraryCandidates({
            mediaKind,
            query: q,
            limit: 6,
            strictAutoMatch: true,
            itemsOverride: activeLocalItems,
          });
          for (const m of matches) {
            if (!seenIds.has(m.id) && isLocalArchiveAvailable(m.id)) {
              seenIds.add(m.id);
              found.push(m);
            }
          }
        }
        return found;
      };

      const pickUnusedCandidate = (list: StockMediaCandidate[]): StockMediaCandidate | null => {
        for (const c of list) {
          if (
            !isMediaAlreadyUsed(usedMediaKeys, {
              id: c.id,
              source: c.source,
              downloadUrl: c.downloadUrl,
            }) &&
            (c.source !== 'local' || isLocalArchiveAvailable(c.id))
          ) {
            return c;
          }
        }
        return null;
      };

      const listUnusedCandidates = (list: StockMediaCandidate[]): StockMediaCandidate[] => {
        const seen = new Set<string>();
        const out: StockMediaCandidate[] = [];
        for (const c of list) {
          const cKeys = extractMediaUniquenessKeys({
            id: c.id,
            source: c.source,
            downloadUrl: c.downloadUrl,
          });
          if (
            cKeys.every((k) => !usedMediaKeys.has(k) && !seen.has(k)) &&
            (c.source !== 'local' || isLocalArchiveAvailable(c.id))
          ) {
            cKeys.forEach((k) => seen.add(k));
            out.push(c);
          }
        }
        return out;
      };

      const markUsed = (c: StockMediaCandidate) => {
        markMediaAsUsed(usedMediaKeys, {
          id: c.id,
          source: c.source,
          downloadUrl: c.downloadUrl,
        });
        if (c.source === 'local') {
          markLocalArchiveUsed(c.id);
        }
      };

      const resolveClipDurationSec = async (
        relPath: string,
        hintSec?: number
      ): Promise<number> => {
        if (typeof hintSec === 'number' && Number.isFinite(hintSec) && hintSec > 0.5) {
          return Number(hintSec.toFixed(2));
        }
        const abs = resolveSafePathWithin(autoFillProjectDir, relPath);
        if (abs && fs.existsSync(abs)) {
          const probed = await probeVideoDurationSec(abs);
          if (probed && probed > 0.5) return probed;
        }
        return 8;
      };

      const resolveCandidateVideoDurationSec = async (
        cand: StockMediaCandidate
      ): Promise<number | undefined> => {
        if (typeof cand.durationSec === 'number' && Number.isFinite(cand.durationSec) && cand.durationSec > 0.5) {
          return Number(cand.durationSec.toFixed(2));
        }
        if (cand.source === 'local') {
          const rec = localItemById.get(cand.id);
          if (rec) {
            if (typeof rec.durationSec === 'number' && Number.isFinite(rec.durationSec) && rec.durationSec > 0.5) {
              return Number(rec.durationSec.toFixed(2));
            }
            if (fs.existsSync(rec.filePath)) {
              const probed = await probeVideoDurationSec(rec.filePath);
              if (probed && probed > 0.5) {
                rec.durationSec = probed;
                return probed;
              }
            }
          }
        }
        return undefined;
      };

      const pickBestUnusedVideoForNeededSec = async (
        pool: StockMediaCandidate[],
        neededSec: number
      ): Promise<StockMediaCandidate | null> => {
        const unused = listUnusedCandidates(pool);
        if (unused.length === 0) return null;
        const enriched = await Promise.all(
          unused.slice(0, 12).map(async (c, idx) => ({
            cand: c,
            dur: await resolveCandidateVideoDurationSec(c),
            idx,
          }))
        );
        const fullCover = enriched.filter(
          (x) => typeof x.dur === 'number' && x.dur >= neededSec - 1e-6
        );
        if (fullCover.length > 0) {
          fullCover.sort((a, b) => {
            const distA = Math.abs((a.dur ?? neededSec) - neededSec);
            const distB = Math.abs((b.dur ?? neededSec) - neededSec);
            if (Math.abs(distA - distB) > 0.5) return distA - distB;
            return a.idx - b.idx;
          });
          return fullCover[0].cand;
        }
        // Otherwise pick the longest unused clip to reach budget cleanly
        enriched.sort((a, b) => {
          const durDiff = (b.dur ?? 8) - (a.dur ?? 8);
          if (Math.abs(durDiff) > 0.5) return durDiff;
          return a.idx - b.idx;
        });
        return enriched[0].cand;
      };

      const pickBestKeepArchivePhotoForLivingPhoto = (params: {
        orderNumber: number;
        queries: string[];
        title: string;
        eraText: string;
        excerptText: string;
        imagePrompt?: string;
      }): string | undefined => {
        if (!preferLocalLibrary || activeLocalItems.length === 0) return undefined;
        const activeLocalImages = activeLocalItems.filter((it) => it.mediaKind === 'image');
        if (activeLocalImages.length === 0) return undefined;

        let chosenRec: LocalLibraryRecord | undefined;
        const searchList = Array.from(
          new Set(
            [
              ...params.queries,
              params.title,
              params.eraText ? `${params.title} ${params.eraText}` : '',
            ].filter(Boolean)
          )
        );
        for (const q of searchList) {
          const matches = searchLocalLibraryCandidates({
            mediaKind: 'image',
            query: q,
            limit: 6,
            strictAutoMatch: true,
            itemsOverride: activeLocalImages,
          });
          const unused = matches.find((c) => isLocalArchiveAvailable(c.id));
          if (unused) {
            const rec = localItemById.get(unused.id);
            if (rec && fs.existsSync(rec.filePath)) {
              chosenRec = rec;
              break;
            }
          }
        }
        if (!chosenRec) {
          const shortlist = collectLocalArchiveShortlistForCurator({
            items: activeLocalImages,
            mediaKind: 'image',
            queries: params.queries,
            title: params.title,
            era: params.eraText,
            matchedExcerpt: params.excerptText,
            imagePrompt: params.imagePrompt || '',
            excludeIds: usedLocalArchiveIds,
            usedMediaKeys,
            clusterTracker: archiveClusterTracker,
            limit: 4,
          });
          for (const rec of shortlist) {
            if (isLocalArchiveAvailable(rec.id) && fs.existsSync(rec.filePath)) {
              chosenRec = rec;
              break;
            }
          }
        }
        if (!chosenRec) return undefined;

        markLocalArchiveUsed(chosenRec.id);
        const pad = String(params.orderNumber).padStart(2, '0');
        const ext = path.extname(chosenRec.filePath).toLowerCase() || '.jpg';
        const fname = `${pad}_living_archive${ext}`;
        const dest = resolveSafePathWithin(autoFillProjectDir, 'media/images', fname);
        if (!dest) return undefined;
        try {
          fs.copyFileSync(chosenRec.filePath, dest);
          return `media/images/${fname}`;
        } catch {
          return undefined;
        }
      };

      const attachExtraVideoClipsIfShort = async (params: {
        orderNumber: number;
        durationSec: number;
        queries: string[];
        fallbackQuery: string;
        eraText: string;
        excerptText: string;
        imagePrompt?: string;
        clipsOut: Array<{ path: string; durationSec?: number }>;
        previewUrls: string[];
        usedMeta: Array<{
          id: string;
          source: StockSource;
          title: string;
          author: string;
          license: string;
        }>;
        remotePool?: StockMediaCandidate[];
        priorityRemoteCandidate?: StockMediaCandidate | null;
        approvedExtraCandidates?: StockMediaCandidate[];
      }): Promise<number> => {
        const {
          orderNumber,
          durationSec,
          queries,
          fallbackQuery,
          eraText,
          excerptText,
          imagePrompt,
          clipsOut,
          previewUrls,
          usedMeta,
          priorityRemoteCandidate,
          approvedExtraCandidates = [],
        } = params;

        if (clipsOut.length === 0) return 0;

        let totalClipsDur = 0;
        for (const cl of clipsOut) {
          const d = await resolveClipDurationSec(cl.path, cl.durationSec);
          cl.durationSec = d;
          totalClipsDur += d;
        }

        const targetBudgetSec = Number((durationSec * CLIP_BUDGET_FULL_COVERAGE_RATIO).toFixed(2));
        const approvedQueue: StockMediaCandidate[] = [
          ...approvedExtraCandidates,
          ...(priorityRemoteCandidate ? [priorityRemoteCandidate] : []),
        ];
        let localRemotePool = Array.isArray(params.remotePool) ? [...params.remotePool] : [];
        let fetchedRemoteFallback = localRemotePool.length > 0;

        while (
          clipsOut.length < CLIP_BUDGET_MAX_CLIPS &&
          totalClipsDur < targetBudgetSec - 1e-6
        ) {
          const suffix = clipsOut.length === 1 ? 'b' : 'c';
          const neededSec = Math.max(1, targetBudgetSec - totalClipsDur);
          let nextCand: StockMediaCandidate | null = null;

          // 1) Try AI-Curator / Vision-approved extra candidates first (preferring one that closes the duration budget)
          if (approvedQueue.length > 0) {
            nextCand = await pickBestUnusedVideoForNeededSec(approvedQueue, neededSec);
          }

          // 2) Try KEEP local archive for an unused compatible video clip (duration-budget aware)
          if (!nextCand && preferLocalLibrary && activeLocalItems.length > 0) {
            const strictLocal = getStrictLocalFallbackCandidates('video', queries, fallbackQuery);
            nextCand = await pickBestUnusedVideoForNeededSec(strictLocal, neededSec);
            if (!nextCand) {
              const shortlist = collectLocalArchiveShortlistForCurator({
                items: activeLocalItems,
                mediaKind: 'video',
                queries,
                title: fallbackQuery,
                era: eraText,
                matchedExcerpt: excerptText,
                imagePrompt: imagePrompt || '',
                excludeIds: usedLocalArchiveIds,
                usedMediaKeys,
                clusterTracker: archiveClusterTracker,
                limit: 8,
              });
              const shortlistCands = shortlist
                .filter((rec) => isLocalArchiveAvailable(rec.id) && fs.existsSync(rec.filePath))
                .map((rec) => localLibraryRecordToStockCandidate(rec));
              nextCand = await pickBestUnusedVideoForNeededSec(shortlistCands, neededSec);
            }
          }

          // 3) Fall back to remote stock video pool (fetching once if not yet queried)
          if (!nextCand) {
            if (!fetchedRemoteFallback) {
              fetchedRemoteFallback = true;
              for (const q of queries.slice(0, 2)) {
                try {
                  const { candidates, warnings } = await getCachedCandidates('video', q);
                  warnings.forEach((w) => globalWarnings.add(w));
                  localRemotePool = [...localRemotePool, ...candidates];
                  if (listUnusedCandidates(localRemotePool).length >= 4) break;
                } catch {
                  // non-fatal for extra clip
                }
              }
            }
            nextCand = await pickBestUnusedVideoForNeededSec(localRemotePool, neededSec);
          }

          if (!nextCand) break;

          markUsed(nextCand);
          try {
            const dlExtra = await downloadStockMediaToProject({
              projectSlug: rawSlug,
              downloadUrl: nextCand.downloadUrl,
              mediaKind: 'video',
              sceneOrderNumber: orderNumber,
              source: nextCand.source,
              suffix,
            });
            const extraDur = await resolveClipDurationSec(
              dlExtra.relativePath,
              nextCand.durationSec
            );
            clipsOut.push({ path: dlExtra.relativePath, durationSec: extraDur });
            previewUrls.push(dlExtra.previewUrl);
            usedMeta.push({
              id: nextCand.id,
              source: nextCand.source,
              title: nextCand.title,
              author: nextCand.author,
              license: nextCand.license,
            });
            totalClipsDur += extraDur;
          } catch (extraErr) {
            console.warn(
              `[/api/stock/auto-fill-project] Sahne #${orderNumber} ${clipsOut.length + 1}. alt-klip indirilemedi:`,
              extraErr instanceof Error ? extraErr.message : extraErr
            );
          }
        }

        return Number(totalClipsDur.toFixed(2));
      };

      const isImageBackedMotionScene = (sc: (typeof scenesInput)[number]): boolean => {
        if (sc.mediaType !== 'motion_graphic') return false;
        const ms = sc.motionSpec;
        if (!ms || typeof ms !== 'object') return false;
        const tpl = String(ms.template || '').trim();
        const msData = (ms.data && typeof ms.data === 'object' ? ms.data : {}) as Record<string, unknown>;
        let needsImageSlot =
          tpl === 'living_photo' ||
          tpl === 'annotated_photo' ||
          tpl === 'parallax_stage' ||
          tpl === 'split_compare';
        if (!needsImageSlot && tpl === 'custom_html') {
          if (msData.usesSceneImage === true) {
            needsImageSlot = true;
          } else if (typeof ms.inlineHtml === 'string' && ms.inlineHtml.includes('{{SCENE_IMAGE}}')) {
            needsImageSlot = true;
          } else if (typeof ms.customHtmlPath === 'string' && ms.customHtmlPath.trim()) {
            const absHtml = resolveSafePathWithin(autoFillProjectDir, ms.customHtmlPath.trim());
            if (absHtml && fs.existsSync(absHtml)) {
              try {
                if (fs.readFileSync(absHtml, 'utf-8').includes('{{SCENE_IMAGE}}')) {
                  needsImageSlot = true;
                }
              } catch {
                // ignore
              }
            }
          }
        }
        if (!needsImageSlot) return false;
        const existingBackdrop =
          (typeof msData.imagePath === 'string' && msData.imagePath.trim()) ||
          (typeof msData.backgroundImage === 'string' && msData.backgroundImage.trim()) ||
          '';
        return !existingBackdrop;
      };

      // Phase 1: Batch AI Archive Curator across natural media + image-backed motion scenes (4–6 per batch)
      const archiveCuratorInputs: ArchiveCuratorSceneInput[] = [];
      for (let i = 0; i < scenesInput.length; i++) {
        const sc = scenesInput[i];
        const orderNumber = Number(sc.orderNumber) || i + 1;
        const sceneId = String(sc.id || `scene_${orderNumber}`);
        const titleText = String(sc.cleanTitle || sc.title || `Sahne #${orderNumber}`).trim();
        const eraText = String(sc.era || '').trim();
        const excerptText = String(sc.matchedExcerpt || '').trim();
        const rawQueries = Array.isArray(sc.stockQueries)
          ? sc.stockQueries.map((q) => String(q || '').trim()).filter(Boolean)
          : [];

        if (sc.mediaType === 'stock_video' || sc.mediaType === 'stock_image') {
          const hasVideoReady =
            sc.mediaType === 'stock_video' &&
            Array.isArray(sc.videoClips) &&
            sc.videoClips.some((c) => c?.path && String(c.path).startsWith('media/'));
          const hasImageReady =
            sc.mediaType === 'stock_image' &&
            typeof sc.filename === 'string' &&
            sc.filename.startsWith('media/') &&
            sc.status === 'ready';
          if (hasVideoReady || hasImageReady) continue;

          archiveCuratorInputs.push({
            sceneId,
            orderNumber,
            title: titleText,
            era: eraText,
            matchedExcerpt: excerptText,
            mediaType: sc.mediaType,
            mediaKind: sc.mediaType === 'stock_video' ? 'video' : 'image',
            durationSec: Math.max(2, Number(sc.durationSec) || 10),
            queries: rawQueries.length > 0 ? rawQueries : [titleText],
            imagePrompt: sc.imagePrompt,
          });
        } else if (isImageBackedMotionScene(sc)) {
          const msData = (sc.motionSpec?.data && typeof sc.motionSpec.data === 'object'
            ? sc.motionSpec.data
            : {}) as Record<string, unknown>;
          const visualPrompt = String(msData.visualPrompt || sc.imagePrompt || '').trim();
          archiveCuratorInputs.push({
            sceneId,
            orderNumber,
            title: titleText,
            era: eraText,
            matchedExcerpt: excerptText,
            mediaType: 'motion_graphic',
            mediaKind: 'image',
            queries: rawQueries.length > 0 ? rawQueries : [titleText],
            imagePrompt: visualPrompt,
          });
        }
      }

      const projectContext = formatProjectTopicFromSlug(rawSlug) || rawSlug;
      const archiveCuratorDecisions = new Map<string, ArchiveCuratorDecision>();
      let curatorModelUsed = '';
      const totalStockWorkScenes = archiveCuratorInputs.length;
      const willRunArchiveCuratorPhase = Boolean(
        preferLocalLibrary && activeLocalItems.length > 0 && curatorLlmInvoker && archiveCuratorInputs.length > 0
      );

      progressSlug = rawSlug;
      progressToken = startAutopilotProgress(rawSlug, {
        taskId: 'fetch_missing_stock',
        phase: willRunArchiveCuratorPhase ? '1/2 Yerel Arşiv Küratörü' : 'Stok & Vision Eşleştirme',
        total: totalStockWorkScenes,
        currentItem:
          totalStockWorkScenes > 0
            ? `${totalStockWorkScenes} sahne hazırlanıyor...`
            : 'Kontrol ediliyor...',
        stageProgress: 0,
      });

      let wasCancelled = false;
      if (willRunArchiveCuratorPhase && curatorLlmInvoker) {
        const archivePass = await curateLocalArchiveInBatches({
          scenes: archiveCuratorInputs,
          archiveItems: activeLocalItems,
          usedArchiveIds: usedLocalArchiveIds,
          usedMediaKeys,
          clusterTracker: archiveClusterTracker,
          llmInvoker: curatorLlmInvoker,
          projectContext,
          curatorMode: 'primary',
          batchSize: 3,
          shortlistLimit: 10,
          minScore: AI_MEDIA_CURATOR_MIN_SCORE,
          isCancelled: isCancelledNow,
          signal: cancelCtrl.signal,
          onBatchProgress: ({ batchIndex, totalBatches, completedScenes, totalScenes, currentItem }) => {
            const subRatio = totalScenes > 0 ? completedScenes / totalScenes : 1;
            updateAutopilotProgress(rawSlug, progressToken, {
              phase: '1/2 Yerel Arşiv Küratörü',
              completed: completedScenes,
              total: totalScenes,
              batchIndex,
              totalBatches,
              currentItem,
              stageProgress: subRatio * 0.5,
            });
          },
        });
        archivePass.decisions.forEach((dec, sid) => archiveCuratorDecisions.set(sid, dec));
        archivePass.warnings.forEach((w) => globalWarnings.add(w));
        if (archivePass.modelUsed) curatorModelUsed = archivePass.modelUsed;
        if (archivePass.cancelled || isCancelledNow()) {
          wasCancelled = true;
        }
      }

      let motionBackdropArchiveCount = 0;
      let motionBackdropQueuedAiCount = 0;
      let archiveCuratedCount = 0;
      let stockVisionSelectedCount = 0;
      let convertedToAiImageCount = 0;
      let convertedToMotionBackdropCount = 0;
      let convertedToLivingPhotoCount = 0;
      let convertedLivingPhotoWithArchiveCount = 0;

      const tryAutoConvertUnderCoveredVideo = (params: {
        sceneId: string;
        orderNumber: number;
        title: string;
        eraText: string;
        excerptText: string;
        durationSec: number;
        queries: string[];
        imagePrompt?: string;
        clipsOut: Array<{ path: string; durationSec?: number }>;
        totalClipsDur: number;
      }): AutoConvertedAiSceneResult | null => {
        const { durationSec, totalClipsDur } = params;
        if (
          !(
            durationSec > CLIP_BUDGET_LIVING_PHOTO_MIN_SCENE_SEC + 1e-6 &&
            totalClipsDur < durationSec * CLIP_BUDGET_MIN_COVERAGE_RATIO - 1e-6
          )
        ) {
          return null;
        }
        // Clean up newly downloaded under-covering video clips for this scene
        for (const cl of params.clipsOut) {
          const abs = resolveSafePathWithin(autoFillProjectDir, cl.path);
          if (abs && fs.existsSync(abs)) {
            try {
              fs.unlinkSync(abs);
            } catch {
              // ignore cleanup failure
            }
          }
        }
        const archivePhotoRelPath = pickBestKeepArchivePhotoForLivingPhoto({
          orderNumber: params.orderNumber,
          queries: params.queries,
          title: params.title,
          eraText: params.eraText,
          excerptText: params.excerptText,
          imagePrompt: params.imagePrompt,
        });
        const converted = buildLivingPhotoBudgetFallbackResult({
          sceneId: params.sceneId,
          orderNumber: params.orderNumber,
          title: params.title,
          era: params.eraText,
          durationSec,
          matchedExcerpt: params.excerptText,
          stockQueries: params.queries,
          imagePrompt: params.imagePrompt,
          totalClipDurationSec: totalClipsDur,
          archiveImagePath: archivePhotoRelPath,
        });
        convertedToLivingPhotoCount += 1;
        convertedToMotionBackdropCount += 1;
        if (archivePhotoRelPath) {
          convertedLivingPhotoWithArchiveCount += 1;
          motionBackdropArchiveCount += 1;
        } else {
          motionBackdropQueuedAiCount += 1;
        }
        return converted;
      };

      let filledCount = 0;
      let skippedCount = 0;
      let failedCount = 0;
      let processedStockScenes = 0;
      const phase2StartWeight = willRunArchiveCuratorPhase ? 0.5 : 0;
      const phase2SpanWeight = 1 - phase2StartWeight;
      const phase2Label = willRunArchiveCuratorPhase
        ? '2/2 Stok & Vision Seçimi'
        : 'Stok & Vision Seçimi';
      if (totalStockWorkScenes > 0) {
        updateAutopilotProgress(rawSlug, progressToken, {
          phase: phase2Label,
          completed: 0,
          total: totalStockWorkScenes,
          batchIndex: undefined,
          totalBatches: undefined,
          currentItem: 'Sahneler eşleştiriliyor...',
          stageProgress: phase2StartWeight,
          resetItemTimer: true,
        });
      }
      const markAutoFillSceneProgress = (orderNum: number, sceneTitle: string, doneIncrement = true) => {
        if (doneIncrement) {
          processedStockScenes += 1;
        }
        const safeTotal = Math.max(totalStockWorkScenes, processedStockScenes, 1);
        const subRatio = Math.min(1, processedStockScenes / safeTotal);
        updateAutopilotProgress(rawSlug, progressToken, {
          phase: phase2Label,
          completed: Math.min(safeTotal, processedStockScenes),
          total: safeTotal,
          currentItem: `#${orderNum} ${sceneTitle}`.slice(0, 80),
          stageProgress: phase2StartWeight + subRatio * phase2SpanWeight,
        });
      };

      for (let i = 0; i < scenesInput.length; i++) {
        if (wasCancelled || isCancelledNow()) {
          wasCancelled = true;
          break;
        }
        const sc = scenesInput[i];
        const mediaType =
          sc.mediaType === 'stock_video' || sc.mediaType === 'stock_image' ? sc.mediaType : null;
        if (!mediaType) continue;

        const orderNumber = Number(sc.orderNumber) || i + 1;
        const sceneId = String(sc.id || `scene_${orderNumber}`);
        const durationSec = Math.max(2, Number(sc.durationSec) || 10);
        const mediaKind: StockMediaKind = mediaType === 'stock_video' ? 'video' : 'image';

        // Skip if already filled
        const hasVideoReady =
          mediaType === 'stock_video' &&
          Array.isArray(sc.videoClips) &&
          sc.videoClips.some((c) => c?.path && String(c.path).startsWith('media/'));
        const hasImageReady =
          mediaType === 'stock_image' &&
          typeof sc.filename === 'string' &&
          sc.filename.startsWith('media/') &&
          sc.status === 'ready';

        if (hasVideoReady || hasImageReady) {
          skippedCount += 1;
          continue;
        }

        const rawQueries = Array.isArray(sc.stockQueries)
          ? sc.stockQueries.map((q) => String(q || '').trim()).filter(Boolean)
          : [];
        const fallbackQuery = String(sc.cleanTitle || sc.title || 'ancient historical landscape').trim();
        const queries = rawQueries.length > 0 ? rawQueries : [fallbackQuery];
        const eraText = String(sc.era || '').trim();
        const excerptText = String(sc.matchedExcerpt || '').trim();
        markAutoFillSceneProgress(orderNumber, fallbackQuery, false);

        // Step A: Try Local Archive (AI Curator first, or strict 2+ term fallback when disabled / batch failed)
        let approvedArchiveCandidate: StockMediaCandidate | null = null;
        let approvedArchiveExtras: StockMediaCandidate[] = [];
        let archiveSelectionMode: 'archive_ai_curator' | 'archive_keyword' | null = null;
        let archiveCuratorScore = 0;
        let archiveCuratorReason = '';

        const aiArchiveDecision = archiveCuratorDecisions.get(sceneId);
        if (aiArchiveDecision && !aiArchiveDecision.fallbackToKeyword) {
          if (aiArchiveDecision.selectedId) {
            const rec = localItemById.get(aiArchiveDecision.selectedId);
            if (rec && fs.existsSync(rec.filePath)) {
              approvedArchiveCandidate = localLibraryRecordToStockCandidate(rec);
              archiveSelectionMode = 'archive_ai_curator';
              archiveCuratorScore = aiArchiveDecision.score;
              archiveCuratorReason = aiArchiveDecision.reason;
              if (Array.isArray(aiArchiveDecision.approvedIds)) {
                approvedArchiveExtras = aiArchiveDecision.approvedIds
                  .filter((id) => id !== rec.id && isLocalArchiveAvailable(id))
                  .map((id) => localItemById.get(id))
                  .filter((r): r is LocalLibraryRecord => Boolean(r && fs.existsSync(r.filePath)))
                  .map((r) => localLibraryRecordToStockCandidate(r));
              }
            }
          }
        } else if (preferLocalLibrary && (!canUseAiCurator || aiArchiveDecision?.fallbackToKeyword)) {
          const strictLocal = getStrictLocalFallbackCandidates(mediaKind, queries, fallbackQuery);
          const pickedLocal =
            mediaKind === 'video'
              ? await pickBestUnusedVideoForNeededSec(
                  strictLocal,
                  durationSec * CLIP_BUDGET_FULL_COVERAGE_RATIO
                )
              : pickUnusedCandidate(strictLocal);
          if (pickedLocal) {
            approvedArchiveCandidate = pickedLocal;
            archiveSelectionMode = 'archive_keyword';
          }
        }

        if (approvedArchiveCandidate && archiveSelectionMode) {
          try {
            markUsed(approvedArchiveCandidate);
            const dlLocal = await downloadStockMediaToProject({
              projectSlug: rawSlug,
              downloadUrl: approvedArchiveCandidate.downloadUrl,
              mediaKind,
              sceneOrderNumber: orderNumber,
              source: 'local',
              ...(mediaKind === 'video' ? { suffix: 'a' } : {}),
            });

            const clipsOut =
              mediaType === 'stock_video'
                ? [
                    {
                      path: dlLocal.relativePath,
                      durationSec: await resolveClipDurationSec(
                        dlLocal.relativePath,
                        approvedArchiveCandidate.durationSec
                      ),
                    },
                  ]
                : undefined;
            const previewUrls = [dlLocal.previewUrl];
            const usedMeta = [
              {
                id: approvedArchiveCandidate.id,
                source: approvedArchiveCandidate.source,
                title: approvedArchiveCandidate.title,
                author: approvedArchiveCandidate.author,
                license: approvedArchiveCandidate.license,
              },
            ];

            if (mediaType === 'stock_video' && clipsOut) {
              const totalClipsDur = await attachExtraVideoClipsIfShort({
                orderNumber,
                durationSec,
                queries,
                fallbackQuery,
                eraText,
                excerptText,
                imagePrompt: sc.imagePrompt,
                clipsOut,
                previewUrls,
                usedMeta,
                approvedExtraCandidates: approvedArchiveExtras,
              });
              const convertedLiving = tryAutoConvertUnderCoveredVideo({
                sceneId,
                orderNumber,
                title: fallbackQuery,
                eraText,
                excerptText,
                durationSec,
                queries,
                imagePrompt: sc.imagePrompt,
                clipsOut,
                totalClipsDur,
              });
              if (convertedLiving) {
                results.push({
                  ...convertedLiving,
                  ...(archiveCuratorScore > 0 ? { curatorScore: archiveCuratorScore } : {}),
                });
                markAutoFillSceneProgress(orderNumber, fallbackQuery, true);
                continue;
              }
            }

            if (archiveSelectionMode === 'archive_ai_curator') {
              archiveCuratedCount += 1;
            }
            filledCount += 1;

            results.push({
              sceneId,
              orderNumber,
              mediaType,
              ok: true,
              filename: dlLocal.relativePath,
              previewUrl: dlLocal.previewUrl,
              ...(clipsOut ? { videoClips: clipsOut, clipPreviewUrls: previewUrls } : {}),
              candidatesUsed: usedMeta,
              selectionSource: archiveSelectionMode,
              ...(archiveCuratorScore > 0 ? { curatorScore: archiveCuratorScore } : {}),
              ...(archiveCuratorReason ? { curatorReason: archiveCuratorReason } : {}),
            });
            markAutoFillSceneProgress(orderNumber, fallbackQuery, true);
            continue;
          } catch (localErr) {
            console.warn(
              `[/api/stock/auto-fill-project] Sahne #${orderNumber} arşiv kopyalama hatası:`,
              localErr instanceof Error ? localErr.message : localErr
            );
          }
        }

        // Step B: Gather remote candidates (Pexels -> Pixabay -> Wikimedia)
        try {
          let remotePool: StockMediaCandidate[] = [];
          for (const q of queries) {
            const { candidates, warnings } = await getCachedCandidates(mediaKind, q);
            warnings.forEach((w) => globalWarnings.add(w));
            remotePool = [...remotePool, ...candidates];
            if (listUnusedCandidates(remotePool).length >= 5) break;
          }
          const unusedRemote = listUnusedCandidates(remotePool);

          // Step B1: AI Vision Pre-Download Curator + Automatic Smart AI Conversion
          if (curatorLlmInvoker) {
            const visionOutcome = await resolveRemoteStockWithVisionOrConvert({
              sceneId,
              orderNumber,
              title: fallbackQuery,
              era: eraText,
              durationSec,
              matchedExcerpt: excerptText,
              projectContext,
              mediaKind,
              stockQueries: queries,
              imagePrompt: sc.imagePrompt,
              remoteCandidates: unusedRemote,
              usedMediaKeys,
              llmInvoker: curatorLlmInvoker,
              downloader: (cand, suffix) =>
                downloadStockMediaToProject({
                  projectSlug: rawSlug,
                  downloadUrl: cand.downloadUrl,
                  mediaKind,
                  sceneOrderNumber: orderNumber,
                  source: cand.source,
                  suffix,
                }),
            });

            if (visionOutcome.outcome === 'downloaded') {
              const clipA = visionOutcome.primaryCandidate;
              const dlA = visionOutcome.primaryDownload;
              markUsed(clipA);
              if (visionOutcome.modelUsed) curatorModelUsed = visionOutcome.modelUsed;

              const clipsOut: Array<{ path: string; durationSec?: number }> = [
                { path: dlA.relativePath, durationSec: clipA.durationSec },
              ];
              const previewUrls: string[] = [dlA.previewUrl];
              const usedMeta = [
                {
                  id: clipA.id,
                  source: clipA.source,
                  title: clipA.title,
                  author: clipA.author,
                  license: clipA.license,
                },
              ];

              // Clip Duration Budget: target total clip duration >= D * 0.78 (max 3 clips);
              // if D > 15s and coverage remains < 60%, auto-convert to `living_photo`.
              if (mediaType === 'stock_video') {
                const totalClipsDur = await attachExtraVideoClipsIfShort({
                  orderNumber,
                  durationSec,
                  queries,
                  fallbackQuery,
                  eraText,
                  excerptText,
                  imagePrompt: sc.imagePrompt,
                  clipsOut,
                  previewUrls,
                  usedMeta,
                  remotePool: unusedRemote,
                  priorityRemoteCandidate: visionOutcome.runnerUpCandidate || null,
                  approvedExtraCandidates: visionOutcome.extraApprovedCandidates || [],
                });
                const convertedLiving = tryAutoConvertUnderCoveredVideo({
                  sceneId,
                  orderNumber,
                  title: fallbackQuery,
                  eraText,
                  excerptText,
                  durationSec,
                  queries,
                  imagePrompt: sc.imagePrompt,
                  clipsOut,
                  totalClipsDur,
                });
                if (convertedLiving) {
                  results.push({
                    ...convertedLiving,
                    curatorScore: visionOutcome.score,
                  });
                  markAutoFillSceneProgress(orderNumber, fallbackQuery, true);
                  continue;
                }
              }

              stockVisionSelectedCount += 1;
              filledCount += 1;

              results.push({
                sceneId,
                orderNumber,
                mediaType,
                ok: true,
                filename: dlA.relativePath,
                previewUrl: dlA.previewUrl,
                ...(mediaType === 'stock_video'
                  ? { videoClips: clipsOut, clipPreviewUrls: previewUrls }
                  : {}),
                candidatesUsed: usedMeta,
                selectionSource: 'stock_vision_curator',
                curatorScore: visionOutcome.score,
                curatorReason: visionOutcome.reason,
              });
              markAutoFillSceneProgress(orderNumber, fallbackQuery, true);
              continue;
            }

            if (visionOutcome.outcome === 'converted_to_ai') {
              if (visionOutcome.modelUsed) curatorModelUsed = visionOutcome.modelUsed;
              const conv = visionOutcome.converted;
              if (conv.convertedMediaType === 'motion_graphic') {
                convertedToMotionBackdropCount += 1;
                motionBackdropQueuedAiCount += 1;
              } else {
                convertedToAiImageCount += 1;
              }
              results.push({
                ...conv,
                curatorScore: visionOutcome.score,
              });
              markAutoFillSceneProgress(orderNumber, fallbackQuery, true);
              continue;
            }

            // outcome === 'llm_failed' -> record warning and fall back to legacy download below
            globalWarnings.add(
              `Vision Küratörü sahne #${orderNumber} için erişilemedi (${visionOutcome.reason}); standart stok yedeği uygulandı.`
            );
          }

          // Step B2: Legacy download path (when AI Media Curator is disabled or LLM completely unavailable)
          if (unusedRemote.length === 0) {
            const w =
              mediaType === 'stock_video'
                ? "Kişisel arşiv ve Pexels (Browser · API-siz) / Pixabay üzerinde eşleşen yatay video bulunamadı; sahnedeki 'Adayları Gör' çekmecesinden farklı sorgu veya 'Bilgisayardan Yükle' kullanabilirsiniz."
                : `Uygun yatay doğal görsel bulunamadı (sorgular: ${queries.join(', ')}).`;
            globalWarnings.add(w);
            failedCount += 1;
            results.push({
              sceneId,
              orderNumber,
              mediaType,
              ok: false,
              error: w,
            });
            markAutoFillSceneProgress(orderNumber, fallbackQuery, true);
            continue;
          }

          let chosen: StockMediaCandidate | null = null;
          let dlPrimary: Awaited<ReturnType<typeof downloadStockMediaToProject>> | null = null;
          let lastErr: unknown = null;

          for (let attempt = 0; attempt < 3; attempt++) {
            const candidate =
              mediaKind === 'video'
                ? await pickBestUnusedVideoForNeededSec(
                    unusedRemote,
                    durationSec * CLIP_BUDGET_FULL_COVERAGE_RATIO
                  )
                : pickUnusedCandidate(unusedRemote);
            if (!candidate) break;
            markUsed(candidate);
            try {
              dlPrimary = await downloadStockMediaToProject({
                projectSlug: rawSlug,
                downloadUrl: candidate.downloadUrl,
                mediaKind,
                sceneOrderNumber: orderNumber,
                source: candidate.source,
                ...(mediaKind === 'video' ? { suffix: 'a' } : {}),
              });
              chosen = candidate;
              break;
            } catch (dlErr) {
              lastErr = dlErr;
            }
          }

          if (!chosen || !dlPrimary) {
            failedCount += 1;
            results.push({
              sceneId,
              orderNumber,
              mediaType,
              ok: false,
              error:
                lastErr instanceof Error
                  ? lastErr.message
                  : `Uygun yatay doğal medya bulunamadı (sorgular: ${queries.join(', ')}).`,
            });
            markAutoFillSceneProgress(orderNumber, fallbackQuery, true);
            continue;
          }

          const clipsOut: Array<{ path: string; durationSec?: number }> = [
            { path: dlPrimary.relativePath, durationSec: chosen.durationSec },
          ];
          const previewUrls: string[] = [dlPrimary.previewUrl];
          const usedMeta = [
            {
              id: chosen.id,
              source: chosen.source,
              title: chosen.title,
              author: chosen.author,
              license: chosen.license,
            },
          ];

          if (mediaType === 'stock_video') {
            const totalClipsDur = await attachExtraVideoClipsIfShort({
              orderNumber,
              durationSec,
              queries,
              fallbackQuery,
              eraText,
              excerptText,
              imagePrompt: sc.imagePrompt,
              clipsOut,
              previewUrls,
              usedMeta,
              remotePool: unusedRemote,
            });
            const convertedLiving = tryAutoConvertUnderCoveredVideo({
              sceneId,
              orderNumber,
              title: fallbackQuery,
              eraText,
              excerptText,
              durationSec,
              queries,
              imagePrompt: sc.imagePrompt,
              clipsOut,
              totalClipsDur,
            });
            if (convertedLiving) {
              results.push(convertedLiving);
              markAutoFillSceneProgress(orderNumber, fallbackQuery, true);
              continue;
            }
          }

          filledCount += 1;
          results.push({
            sceneId,
            orderNumber,
            mediaType,
            ok: true,
            filename: dlPrimary.relativePath,
            previewUrl: dlPrimary.previewUrl,
            ...(mediaType === 'stock_video'
              ? { videoClips: clipsOut, clipPreviewUrls: previewUrls }
              : {}),
            candidatesUsed: usedMeta,
            selectionSource: 'stock_legacy',
          });
          markAutoFillSceneProgress(orderNumber, fallbackQuery, true);
        } catch (errS) {
          if (isFlashApprovalRequiredError(errS)) {
            throw errS;
          }
          if (isAutopilotCancelledError(errS) || isCancelledNow()) {
            wasCancelled = true;
            break;
          }
          failedCount += 1;
          results.push({
            sceneId,
            orderNumber,
            mediaType,
            ok: false,
            error: errS instanceof Error ? errS.message : 'Doğal medya indirilemedi.',
          });
          markAutoFillSceneProgress(orderNumber, fallbackQuery, true);
        }
      }

      // Motion-engine v3.5 Image-Backed Animation Backdrop Pass:
      // For living_photo, annotated_photo, parallax_stage, split_compare, and {{SCENE_IMAGE}} custom_html scenes
      // without imagePath: use AI Archive Curator >= 7/10 (or strict 2+ term fallback); otherwise queue for AI Studio (needsAiBackdrop = true).
      for (let i = 0; i < scenesInput.length; i++) {
        if (wasCancelled || isCancelledNow()) {
          wasCancelled = true;
          break;
        }
        const sc = scenesInput[i];
        if (!isImageBackedMotionScene(sc)) continue;

        const msData = (sc.motionSpec?.data && typeof sc.motionSpec.data === 'object'
          ? sc.motionSpec.data
          : {}) as Record<string, unknown>;
        const orderNumber = Number(sc.orderNumber) || i + 1;
        const sceneId = String(sc.id || `scene_${orderNumber}`);
        const titleText = String(sc.cleanTitle || sc.title || '').trim();
        const eraText = String(sc.era || '').trim();
        const rawQueries = Array.isArray(sc.stockQueries)
          ? sc.stockQueries.map((q) => String(q || '').trim()).filter(Boolean)
          : [];
        const promptTerms = String(msData.visualPrompt || sc.imagePrompt || '')
          .replace(/[^A-Za-z0-9\s-]/g, ' ')
          .split(/\s+/)
          .filter((w) => w.length >= 4 && !SEARCH_STOPWORDS.has(w.toLowerCase()))
          .slice(0, 8)
          .join(' ');
        const searchList = Array.from(
          new Set(
            [...rawQueries, titleText, eraText ? `${titleText} ${eraText}` : '', promptTerms].filter(Boolean)
          )
        );

        let libItem: LocalLibraryRecord | undefined;
        let usedAiArchive = false;
        let motionCuratorScore = 0;
        let motionCuratorReason = '';

        const aiArchiveDecision = archiveCuratorDecisions.get(sceneId);
        if (aiArchiveDecision && !aiArchiveDecision.fallbackToKeyword) {
          if (aiArchiveDecision.selectedId) {
            libItem = localItemById.get(aiArchiveDecision.selectedId);
            usedAiArchive = Boolean(libItem);
            motionCuratorScore = aiArchiveDecision.score;
            motionCuratorReason = aiArchiveDecision.reason;
          }
        } else if (preferLocalLibrary && activeLocalItems.length > 0 && (!canUseAiCurator || aiArchiveDecision?.fallbackToKeyword)) {
          for (const q of searchList) {
            const cands = searchLocalLibraryCandidates({
              mediaKind: 'image',
              query: q,
              limit: 6,
              strictAutoMatch: true,
              itemsOverride: activeLocalItems,
            });
            const unused = cands.find((c) => isLocalArchiveAvailable(c.id));
            if (unused) {
              libItem = localItemById.get(unused.id);
              break;
            }
          }
        }

        if (libItem && fs.existsSync(libItem.filePath)) {
          markLocalArchiveUsed(libItem.id);
          const pad = String(orderNumber).padStart(2, '0');
          const ext = path.extname(libItem.filePath).toLowerCase() || '.jpg';
          const fname = `${pad}_motion_archive${ext}`;
          const dest = resolveSafePathWithin(autoFillProjectDir, 'media/images', fname);
          if (dest) {
            fs.copyFileSync(libItem.filePath, dest);
            const relPath = `media/images/${fname}`;
            motionBackdropArchiveCount += 1;
            if (usedAiArchive) archiveCuratedCount += 1;
            results.push({
              sceneId,
              orderNumber,
              mediaType: 'motion_graphic',
              ok: true,
              motionBackdropImagePath: relPath,
              motionNeedsAiBackdrop: false,
              selectionSource: usedAiArchive ? 'archive_ai_curator' : 'archive_keyword',
              ...(motionCuratorScore > 0 ? { curatorScore: motionCuratorScore } : {}),
              ...(motionCuratorReason ? { curatorReason: motionCuratorReason } : {}),
            });
            markAutoFillSceneProgress(orderNumber, titleText || 'Animasyon', true);
            continue;
          }
        }

        // Not matched in local archive -> queue automatically for AI Studio (Nano Banana 2.1)
        motionBackdropQueuedAiCount += 1;
        results.push({
          sceneId,
          orderNumber,
          mediaType: 'motion_graphic',
          ok: true,
          motionNeedsAiBackdrop: true,
        });
        markAutoFillSceneProgress(orderNumber, titleText || 'Animasyon', true);
      }

      const nonLivingConvertedCount =
        convertedToAiImageCount + Math.max(0, convertedToMotionBackdropCount - convertedToLivingPhotoCount);
      let summaryText = '';
      if (canUseAiCurator) {
        const parts: string[] = [];
        parts.push(`${archiveCuratedCount} sahne AI Küratör ile Arşiv'den`);
        parts.push(`${stockVisionSelectedCount} sahne Pexels Vision ile seçildi`);
        const left = parts.join(', ');
        const extraClauses: string[] = [];
        if (nonLivingConvertedCount > 0) {
          extraClauses.push(
            `${nonLivingConvertedCount} sahne uygun stok bulunamadığı için otomatik YZ Resim / Resimli Animasyon'a çevrildi`
          );
        }
        if (convertedToLivingPhotoCount > 0) {
          const livingSrcDetail =
            convertedLivingPhotoWithArchiveCount > 0
              ? ` (${convertedLivingPhotoWithArchiveCount} KEEP arşiv fotoğrafı, ${
                  convertedToLivingPhotoCount - convertedLivingPhotoWithArchiveCount
                } AI arka plan kuyruğu)`
              : ' (AI Studio arka plan kuyruğuna eklendi)';
          extraClauses.push(
            `${convertedToLivingPhotoCount} uzun video sahnesi yetersiz klip süresi (<%60) nedeniyle otomatik Canlanan Fotoğraf (living_photo) animasyonuna dönüştürüldü${livingSrcDetail}`
          );
        }
        summaryText = extraClauses.length > 0 ? `${left}; ${extraClauses.join('; ')}` : left;
        const extraQueuedBackdrops =
          motionBackdropQueuedAiCount -
          (convertedToMotionBackdropCount - convertedLivingPhotoWithArchiveCount);
        if (extraQueuedBackdrops > 0) {
          summaryText += ` (${extraQueuedBackdrops} resimli animasyon da AI Studio arka plan kuyruğuna eklendi)`;
        }
      } else if (convertedToLivingPhotoCount > 0) {
        const livingSrcDetail =
          convertedLivingPhotoWithArchiveCount > 0
            ? ` (${convertedLivingPhotoWithArchiveCount} KEEP arşiv fotoğrafı, ${
                convertedToLivingPhotoCount - convertedLivingPhotoWithArchiveCount
              } AI arka plan kuyruğu)`
            : ' (AI Studio arka plan kuyruğuna eklendi)';
        summaryText = `${filledCount} doğal medya sahnesi dolduruldu; ${convertedToLivingPhotoCount} uzun video sahnesi yetersiz klip süresi (<%60) nedeniyle otomatik Canlanan Fotoğraf (living_photo) animasyonuna dönüştürüldü${livingSrcDetail}`;
      }

      res.json({
        ok: true,
        ...(wasCancelled ? { cancelled: true } : {}),
        projectSlug: rawSlug,
        filledCount,
        skippedCount,
        failedCount,
        motionBackdropArchiveCount,
        motionBackdropQueuedAiCount,
        archiveCuratedCount,
        stockVisionSelectedCount,
        convertedToAiImageCount,
        convertedToMotionBackdropCount,
        convertedToLivingPhotoCount,
        aiCuratorUsed: canUseAiCurator,
        modelUsed: curatorModelUsed || undefined,
        summaryText: wasCancelled
          ? `Otopilot durduruldu — ${filledCount} doldurulmuş sahne korundu.`
          : summaryText || undefined,
        warnings: Array.from(globalWarnings),
        scenes: results,
        results,
      });
    } catch (err) {
      if (isAutopilotCancelledError(err)) {
        res.json({
          ok: true,
          cancelled: true,
          projectSlug: cancelSlug,
          filledCount: results.filter((r) => r.ok && !r.convertedToAi).length,
          skippedCount: 0,
          failedCount: 0,
          summaryText: 'Otopilot durduruldu — o ana kadarki ilerleme korundu.',
          warnings: [],
          scenes: results,
          results,
        });
        return;
      }
      if (isFlashApprovalRequiredError(err)) {
        res.status(503).json({
          error: err.message,
          code: 'FLASH_APPROVAL_REQUIRED',
          retryable: false,
          ...(err.details ? { details: err.details } : {}),
          results,
        });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Otomatik stok doldurma başarısız oldu.';
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/stock/auto-fill-project', msg, err, {
        projectSlug: String((req.body as { projectSlug?: string })?.projectSlug || '').trim(),
      });
      res.status(500).json({ error: msg });
    } finally {
      if (cancelSlug && cancelCtrl) {
        unregisterAutopilotAbortController(cancelSlug, cancelCtrl);
      }
      if (progressSlug && progressToken) {
        finishAutopilotProgress(progressSlug, progressToken);
      }
    }
  });

  // ---------------------------------------------------------------------------
  // Hazır Projeler İçin Tek Tık: Kısa stock_video sahnelerine Kendi Arşivim'den 2. (ve gerekirse 3.) klip ekle
  // ---------------------------------------------------------------------------
  app.post('/api/stock/fill-multi-clips', async (req: Request, res: Response) => {
    let progressSlug = '';
    let progressToken = '';
    let cancelCtrl: AbortController | null = null;
    let cancelSlug = '';
    const results: Array<{
      sceneId: string;
      orderNumber: number;
      sceneDurationSec: number;
      previousDurationSec: number;
      newTotalDurationSec: number;
      addedCount: number;
      videoClips: Array<{ path: string; trimStartSec?: number; durationSec?: number; speed?: number }>;
      clipPreviewUrls: string[];
      convertedToLivingPhoto?: boolean;
      convertedMediaType?: 'motion_graphic';
      convertedImagePrompt?: string;
      convertedMotionSpec?: AutoConvertedAiSceneResult['convertedMotionSpec'];
      motionBackdropImagePath?: string;
      motionNeedsAiBackdrop?: boolean;
      selectionSource?: 'archive_ai_curator' | 'archive_keyword' | 'converted_living_photo_budget';
      curatorScore?: number;
      curatorReason?: string;
      note?: string;
    }> = [];
    try {
      const body = (req.body || {}) as {
        projectSlug?: string;
        aiMediaCuratorEnabled?: boolean;
        skipBudgetChecked?: boolean;
        model?: string;
        scenes?: Array<{
          id?: string;
          orderNumber?: number;
          cleanTitle?: string;
          title?: string;
          era?: string;
          matchedExcerpt?: string;
          durationSec?: number;
          mediaType?: string;
          filename?: string;
          videoClips?: Array<{ path?: string; trimStartSec?: number; durationSec?: number; speed?: number }>;
          stockQueries?: string[];
          imagePrompt?: string;
          clipBudgetChecked?: boolean;
        }>;
      };

      const rawSlug = String(body.projectSlug || '').trim();
      if (!rawSlug || !isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçerli bir projectSlug gereklidir.' });
        return;
      }

      clearAutopilotCancel(rawSlug);
      cancelSlug = rawSlug;
      cancelCtrl = registerAutopilotAbortController(rawSlug);
      const isCancelledNow = () =>
        isAutopilotCancelled(rawSlug) || Boolean(cancelCtrl?.signal.aborted);
      res.on('close', () => {
        if (!res.writableEnded && cancelCtrl && !cancelCtrl.signal.aborted) {
          cancelCtrl.abort(new AutopilotCancelledError('İstemci bağlantısı kapatıldı.'));
        }
      });

      const { projectDir } = await ensureProjectStructure(rawSlug);
      const timelinePath = resolveSafePathWithin(projectDir, 'timeline.json');
      let diskTimeline: Record<string, unknown> | null = null;
      if (timelinePath && fs.existsSync(timelinePath)) {
        try {
          diskTimeline = (await readJsonWithRetry<any>(timelinePath)) as Record<string, unknown>;
        } catch {
          diskTimeline = null;
        }
      }

      const scenesInput =
        Array.isArray(body.scenes) && body.scenes.length > 0
          ? body.scenes
          : Array.isArray(diskTimeline?.scenes)
            ? (diskTimeline.scenes as NonNullable<typeof body.scenes>)
            : [];

      if (scenesInput.length === 0) {
        res.status(400).json({ error: 'Kontrol edilecek sahne bulunamadı.' });
        return;
      }

      const aiMediaCuratorEnabled = body.aiMediaCuratorEnabled !== false;
      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      const requestedModel = String(body.model || 'gemini-4-hydrogen').trim() || 'gemini-4-hydrogen';
      const canUseAiCurator = aiMediaCuratorEnabled && hasActiveLlmBackend(keyPool, llmConfig);
      const curatorLlmInvoker = canUseAiCurator
        ? createDefaultCuratorLlmInvoker({
            keyPool,
            requestedModel,
            llmConfig,
            prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
            signal: cancelCtrl.signal,
          })
        : null;

      // Read KEEP-only active local archive items
      const { items: activeLocalItems } = readActiveLocalLibrary();
      const localItemById = new Map(activeLocalItems.map((it) => [it.id, it]));
      const activeLocalVideos = activeLocalItems.filter((it) => it.mediaKind === 'video');

      // Detect archive video IDs & visual clusters already copied into this project (by exact byte size match) to prevent duplicates
      const usedLocalArchiveIds = new Set<string>();
      const multiClipClusterTracker = createArchiveClusterTracker(ARCHIVE_CLUSTER_MAX_USES_PER_DOC);
      const isMultiClipArchiveAvailable = (id: string): boolean => {
        if (usedLocalArchiveIds.has(id)) return false;
        const rec = localItemById.get(id);
        return rec ? !multiClipClusterTracker.isBlocked(rec) : true;
      };
      const markMultiClipArchiveUsed = (id: string) => {
        usedLocalArchiveIds.add(id);
        const rec = localItemById.get(id);
        if (rec) multiClipClusterTracker.markUsed(rec);
      };
      const archiveVideosBySize = new Map<number, string[]>();
      for (const item of activeLocalVideos) {
        try {
          if (fs.existsSync(item.filePath)) {
            const sz = fs.statSync(item.filePath).size;
            if (sz > 0) {
              const arr = archiveVideosBySize.get(sz) || [];
              arr.push(item.id);
              archiveVideosBySize.set(sz, arr);
            }
          }
        } catch {
          // ignore
        }
      }

      const markExistingFileAsUsedArchive = (relPath: string) => {
        const abs = resolveSafePathWithin(projectDir, relPath);
        if (!abs || !fs.existsSync(abs)) return;
        try {
          const sz = fs.statSync(abs).size;
          const matchingIds = archiveVideosBySize.get(sz);
          if (matchingIds) {
            for (const id of matchingIds) markMultiClipArchiveUsed(id);
          }
        } catch {
          // ignore
        }
      };

      for (const sc of scenesInput) {
        if (sc.filename && typeof sc.filename === 'string' && sc.filename.startsWith('media/')) {
          markExistingFileAsUsedArchive(sc.filename);
        }
        if (Array.isArray(sc.videoClips)) {
          for (const cl of sc.videoClips) {
            if (cl?.path && typeof cl.path === 'string' && cl.path.startsWith('media/')) {
              markExistingFileAsUsedArchive(cl.path);
            }
          }
        }
      }

      const activeLocalImages = activeLocalItems.filter((it) => it.mediaKind === 'image');

      // Inspect every stock_video scene via ffprobe to find scenes where totalClipDur < D * 0.78
      // (or D > 15s and totalClipDur < D * 0.60 even if 3 short clips already exist).
      interface ShortSceneCandidate {
        sceneIdx: number;
        sceneId: string;
        orderNumber: number;
        title: string;
        era: string;
        excerpt: string;
        imagePrompt: string;
        queries: string[];
        sceneDurationSec: number;
        existingClips: Array<{ path: string; trimStartSec?: number; durationSec?: number; speed?: number }>;
        totalExistingDur: number;
      }

      const shortScenes: ShortSceneCandidate[] = [];
      let checkedCount = 0;

      for (let i = 0; i < scenesInput.length; i++) {
        const sc = scenesInput[i];
        if (sc.mediaType !== 'stock_video') continue;
        if (body.skipBudgetChecked === true && sc.clipBudgetChecked === true) continue;

        const orderNumber = Number(sc.orderNumber) || i + 1;
        const sceneId = String(sc.id || `scene_${orderNumber}`);
        const sceneDurationSec = Math.max(2, Number(sc.durationSec) || 10);

        const rawClips: Array<{ path: string; trimStartSec?: number; durationSec?: number; speed?: number }> = [];
        if (Array.isArray(sc.videoClips) && sc.videoClips.length > 0) {
          for (const cl of sc.videoClips) {
            if (cl?.path && String(cl.path).startsWith('media/')) {
              rawClips.push({
                path: String(cl.path).replace(/\\/g, '/'),
                ...(typeof cl.trimStartSec === 'number' ? { trimStartSec: cl.trimStartSec } : {}),
                ...(typeof cl.durationSec === 'number' ? { durationSec: cl.durationSec } : {}),
                ...(typeof cl.speed === 'number' ? { speed: cl.speed } : {}),
              });
            }
          }
        } else if (typeof sc.filename === 'string' && sc.filename.startsWith('media/')) {
          rawClips.push({ path: sc.filename.replace(/\\/g, '/') });
        }

        if (rawClips.length === 0) continue;
        checkedCount += 1;

        let totalExistingDur = 0;
        let hasValidFile = false;
        for (const cl of rawClips) {
          const abs = resolveSafePathWithin(projectDir, cl.path);
          if (!abs || !fs.existsSync(abs)) continue;
          hasValidFile = true;
          const probed = await probeVideoDurationSec(abs);
          const effDur = probed ?? (typeof cl.durationSec === 'number' && cl.durationSec > 0 ? cl.durationSec : 8);
          cl.durationSec = Number(effDur.toFixed(2));
          totalExistingDur += effDur;
        }

        if (!hasValidFile) continue;

        const targetBudgetSec = sceneDurationSec * CLIP_BUDGET_FULL_COVERAGE_RATIO;
        const severelyUnderCoveredLong =
          sceneDurationSec > CLIP_BUDGET_LIVING_PHOTO_MIN_SCENE_SEC + 1e-6 &&
          totalExistingDur < sceneDurationSec * CLIP_BUDGET_MIN_COVERAGE_RATIO - 1e-6;

        if (rawClips.length >= CLIP_BUDGET_MAX_CLIPS && !severelyUnderCoveredLong) continue;

        if (totalExistingDur < targetBudgetSec - 1e-6 || severelyUnderCoveredLong) {
          const rawQueries = Array.isArray(sc.stockQueries)
            ? sc.stockQueries.map((q) => String(q || '').trim()).filter(Boolean)
            : [];
          const title = String(sc.cleanTitle || sc.title || `Sahne #${orderNumber}`).trim();
          shortScenes.push({
            sceneIdx: i,
            sceneId,
            orderNumber,
            title,
            era: String(sc.era || '').trim(),
            excerpt: String(sc.matchedExcerpt || '').trim(),
            imagePrompt: String(sc.imagePrompt || '').trim(),
            queries: rawQueries.length > 0 ? rawQueries : [title],
            sceneDurationSec,
            existingClips: rawClips,
            totalExistingDur: Number(totalExistingDur.toFixed(2)),
          });
        }
      }

      const warnings: string[] = [];
      if (activeLocalVideos.length === 0) {
        warnings.push("⭐ Kendi Arşivim (KEEP) içinde kullanılabilir yatay video klibi bulunamadı.");
      }

      const projectContext = formatProjectTopicFromSlug(rawSlug) || rawSlug;
      const willRunMultiClipCurator = Boolean(
        shortScenes.length > 0 && activeLocalVideos.length > 0 && curatorLlmInvoker
      );
      progressSlug = rawSlug;
      progressToken = startAutopilotProgress(rawSlug, {
        taskId: 'fill_short_video_clips',
        phase: willRunMultiClipCurator ? 'AI Arşiv Küratörü' : 'Ek Klipler Uygulanıyor',
        total: shortScenes.length,
        currentItem:
          shortScenes.length > 0
            ? `${shortScenes.length} kısa video sahnesi analiz edildi`
            : 'Kısa sahne bulunmadı',
        stageProgress: 0,
      });

      // Batch AI Archive Curator pass for short scenes (with real duration budget context)
      const curatorDecisions = new Map<string, ArchiveCuratorDecision>();
      let curatorModelUsed = '';
      let wasCancelled = false;
      if (willRunMultiClipCurator && curatorLlmInvoker) {
        const curatorInputs: ArchiveCuratorSceneInput[] = shortScenes.map((s) => ({
          sceneId: s.sceneId,
          orderNumber: s.orderNumber,
          title: s.title,
          era: s.era,
          matchedExcerpt: s.excerpt,
          mediaType: 'stock_video',
          mediaKind: 'video',
          durationSec: Math.max(
            2,
            Number((s.sceneDurationSec * CLIP_BUDGET_FULL_COVERAGE_RATIO - s.totalExistingDur).toFixed(1))
          ),
          queries: s.queries,
          imagePrompt: s.imagePrompt,
        }));
        const archivePass = await curateLocalArchiveInBatches({
          scenes: curatorInputs,
          archiveItems: activeLocalVideos,
          usedArchiveIds: usedLocalArchiveIds,
          clusterTracker: multiClipClusterTracker,
          llmInvoker: curatorLlmInvoker,
          projectContext,
          curatorMode: 'multi_clip',
          batchSize: 3,
          shortlistLimit: 10,
          minScore: AI_MEDIA_CURATOR_MIN_SCORE,
          isCancelled: isCancelledNow,
          signal: cancelCtrl.signal,
          onBatchProgress: ({ batchIndex, totalBatches, completedScenes, totalScenes, currentItem }) => {
            const subRatio = totalScenes > 0 ? completedScenes / totalScenes : 1;
            updateAutopilotProgress(rawSlug, progressToken, {
              phase: 'AI Arşiv Küratörü',
              completed: completedScenes,
              total: totalScenes,
              batchIndex,
              totalBatches,
              currentItem,
              stageProgress: subRatio * 0.85,
            });
          },
        });
        archivePass.decisions.forEach((dec, sid) => curatorDecisions.set(sid, dec));
        archivePass.warnings.forEach((w) => warnings.push(w));
        if (archivePass.modelUsed) curatorModelUsed = archivePass.modelUsed;
        if (archivePass.cancelled || isCancelledNow()) {
          wasCancelled = true;
        }
      }

      const resolveRecordDurationSec = async (rec: LocalLibraryRecord): Promise<number> => {
        if (typeof rec.durationSec === 'number' && Number.isFinite(rec.durationSec) && rec.durationSec > 0.5) {
          return Number(rec.durationSec.toFixed(2));
        }
        if (fs.existsSync(rec.filePath)) {
          const probed = await probeVideoDurationSec(rec.filePath);
          if (probed && probed > 0.5) {
            rec.durationSec = probed;
            return probed;
          }
        }
        return 8;
      };

      const pickUnusedArchiveVideoByKeyword = async (
        item: ShortSceneCandidate,
        neededSec: number
      ): Promise<LocalLibraryRecord | null> => {
        const collected: LocalLibraryRecord[] = [];
        const seenRecIds = new Set<string>();
        const combinedQueries = Array.from(new Set([...item.queries, item.title].filter(Boolean)));
        for (const q of combinedQueries) {
          const matches = searchLocalLibraryCandidates({
            mediaKind: 'video',
            query: q,
            limit: 6,
            strictAutoMatch: true,
            itemsOverride: activeLocalVideos,
          });
          for (const m of matches) {
            if (isMultiClipArchiveAvailable(m.id) && !seenRecIds.has(m.id)) {
              const rec = localItemById.get(m.id);
              if (rec && fs.existsSync(rec.filePath)) {
                seenRecIds.add(rec.id);
                collected.push(rec);
              }
            }
          }
        }
        if (collected.length === 0) {
          const shortlist = collectLocalArchiveShortlistForCurator({
            items: activeLocalVideos,
            mediaKind: 'video',
            queries: item.queries,
            title: item.title,
            era: item.era,
            matchedExcerpt: item.excerpt,
            imagePrompt: item.imagePrompt,
            excludeIds: usedLocalArchiveIds,
            clusterTracker: multiClipClusterTracker,
            limit: 8,
          });
          for (const rec of shortlist) {
            if (isMultiClipArchiveAvailable(rec.id) && !seenRecIds.has(rec.id) && fs.existsSync(rec.filePath)) {
              seenRecIds.add(rec.id);
              collected.push(rec);
            }
          }
        }
        if (collected.length === 0) return null;

        const enriched = await Promise.all(
          collected.slice(0, 10).map(async (rec, idx) => ({
            rec,
            dur: await resolveRecordDurationSec(rec),
            idx,
          }))
        );
        const singleCover = enriched.filter((x) => x.dur >= neededSec - 1e-6);
        if (singleCover.length > 0) {
          singleCover.sort((a, b) => {
            const distA = Math.abs(a.dur - neededSec);
            const distB = Math.abs(b.dur - neededSec);
            if (Math.abs(distA - distB) > 0.5) return distA - distB;
            return a.idx - b.idx;
          });
          return singleCover[0].rec;
        }
        enriched.sort((a, b) => {
          const dDiff = b.dur - a.dur;
          if (Math.abs(dDiff) > 0.5) return dDiff;
          return a.idx - b.idx;
        });
        return enriched[0].rec;
      };

      const pickBestArchiveImageForLivingPhoto = (item: ShortSceneCandidate): string | undefined => {
        if (activeLocalImages.length === 0) return undefined;
        let chosenRec: LocalLibraryRecord | undefined;
        const searchList = Array.from(
          new Set(
            [...item.queries, item.title, item.era ? `${item.title} ${item.era}` : ''].filter(Boolean)
          )
        );
        for (const q of searchList) {
          const matches = searchLocalLibraryCandidates({
            mediaKind: 'image',
            query: q,
            limit: 6,
            strictAutoMatch: true,
            itemsOverride: activeLocalImages,
          });
          const unused = matches.find((c) => isMultiClipArchiveAvailable(c.id));
          if (unused) {
            const rec = localItemById.get(unused.id);
            if (rec && fs.existsSync(rec.filePath)) {
              chosenRec = rec;
              break;
            }
          }
        }
        if (!chosenRec) {
          const shortlist = collectLocalArchiveShortlistForCurator({
            items: activeLocalImages,
            mediaKind: 'image',
            queries: item.queries,
            title: item.title,
            era: item.era,
            matchedExcerpt: item.excerpt,
            imagePrompt: item.imagePrompt,
            excludeIds: usedLocalArchiveIds,
            clusterTracker: multiClipClusterTracker,
            limit: 4,
          });
          for (const rec of shortlist) {
            if (isMultiClipArchiveAvailable(rec.id) && fs.existsSync(rec.filePath)) {
              chosenRec = rec;
              break;
            }
          }
        }
        if (!chosenRec) return undefined;
        markMultiClipArchiveUsed(chosenRec.id);
        const pad = String(item.orderNumber).padStart(2, '0');
        const ext = path.extname(chosenRec.filePath).toLowerCase() || '.jpg';
        const fname = `${pad}_living_archive${ext}`;
        const dest = resolveSafePathWithin(projectDir, 'media/images', fname);
        if (!dest) return undefined;
        try {
          fs.copyFileSync(chosenRec.filePath, dest);
          return `media/images/${fname}`;
        } catch {
          return undefined;
        }
      };

      const makeUniqueSuffix = (existingPaths: string[], base: string): string => {
        const existingLower = new Set(existingPaths.map((p) => p.toLowerCase()));
        const candidates = [base, `${base}2`, `${base}3`, `${base}${Date.now().toString(36).slice(-3)}`];
        for (const cand of candidates) {
          const conflict = Array.from(existingLower).some((p) => p.includes(`_local_${cand}.`));
          if (!conflict) return cand;
        }
        return `${base}${Date.now().toString(36).slice(-4)}`;
      };

      let updatedCount = 0;
      let addedClipsCount = 0;
      let convertedToLivingPhotoCount = 0;
      let convertedWithArchivePhotoCount = 0;
      const multiClipCopyStart = willRunMultiClipCurator ? 0.85 : 0;
      const multiClipCopySpan = 1 - multiClipCopyStart;
      if (shortScenes.length > 0 && !wasCancelled) {
        updateAutopilotProgress(rawSlug, progressToken, {
          phase: 'Ek Klipler Uygulanıyor',
          completed: willRunMultiClipCurator ? shortScenes.length : 0,
          total: shortScenes.length,
          batchIndex: undefined,
          totalBatches: undefined,
          currentItem: 'Klipler sahnelere uygulanıyor...',
          stageProgress: multiClipCopyStart,
        });
      }

      for (let shortIdx = 0; shortIdx < shortScenes.length; shortIdx++) {
        if (wasCancelled || isCancelledNow()) {
          wasCancelled = true;
          break;
        }
        const item = shortScenes[shortIdx];
        updateAutopilotProgress(rawSlug, progressToken, {
          phase: 'Ek Klipler Uygulanıyor',
          completed: shortIdx + 1,
          total: shortScenes.length,
          currentItem: `#${item.orderNumber} ${item.title}`.slice(0, 80),
          stageProgress:
            multiClipCopyStart + ((shortIdx + 1) / Math.max(1, shortScenes.length)) * multiClipCopySpan,
        });
        const nextClips = [...item.existingClips];
        let runningDur = item.totalExistingDur;
        let addedForScene = 0;
        let selectionSource: 'archive_ai_curator' | 'archive_keyword' | 'converted_living_photo_budget' | undefined;
        let curatorScore: number | undefined;
        let curatorReason: string | undefined;

        const targetBudgetSec = item.sceneDurationSec * CLIP_BUDGET_FULL_COVERAGE_RATIO;
        const dec = curatorDecisions.get(item.sceneId);
        const approvedExtraQueue: LocalLibraryRecord[] = [];
        if (dec && !dec.fallbackToKeyword) {
          const candidateIds = Array.from(
            new Set([...(dec.selectedId ? [dec.selectedId] : []), ...(dec.approvedIds || [])])
          );
          for (const cid of candidateIds) {
            const rec = localItemById.get(cid);
            if (rec && fs.existsSync(rec.filePath)) {
              approvedExtraQueue.push(rec);
            }
          }
          if (approvedExtraQueue.length > 0) {
            selectionSource = 'archive_ai_curator';
            curatorScore = dec.score;
            curatorReason = dec.reason;
          }
        }

        const appendArchiveRecord = async (rec: LocalLibraryRecord, baseSuffix: string): Promise<boolean> => {
          markMultiClipArchiveUsed(rec.id);
          const suffix = makeUniqueSuffix(
            nextClips.map((c) => c.path),
            baseSuffix
          );
          try {
            const dl = await downloadStockMediaToProject({
              projectSlug: rawSlug,
              downloadUrl: `local://${rec.id}`,
              mediaKind: 'video',
              sceneOrderNumber: item.orderNumber,
              source: 'local',
              suffix,
            });
            const abs = resolveSafePathWithin(projectDir, dl.relativePath);
            const probed = abs ? await probeVideoDurationSec(abs) : undefined;
            const dur = probed ?? (typeof rec.durationSec === 'number' && rec.durationSec > 0 ? rec.durationSec : 8);
            nextClips.push({ path: dl.relativePath, durationSec: Number(dur.toFixed(2)) });
            runningDur += dur;
            addedForScene += 1;
            addedClipsCount += 1;
            return true;
          } catch (copyErr) {
            warnings.push(
              `Sahne #${item.orderNumber} arşiv klibi kopyalanamadı: ${copyErr instanceof Error ? copyErr.message : String(copyErr)}`
            );
            return false;
          }
        };

        const usedInSceneRecIds = new Set<string>();
        while (nextClips.length < CLIP_BUDGET_MAX_CLIPS && runningDur < targetBudgetSec - 1e-6) {
          const neededSec = Math.max(1, targetBudgetSec - runningDur);
          let nextRec: LocalLibraryRecord | null = null;

          // 1) Prefer curator-approved archive clips first (single-clip gap closer prioritized)
          const availApproved = approvedExtraQueue.filter(
            (r) => !usedInSceneRecIds.has(r.id) && (r.id === dec?.selectedId || isMultiClipArchiveAvailable(r.id))
          );
          if (availApproved.length > 0) {
            const enriched = await Promise.all(
              availApproved.map(async (r, idx) => ({
                rec: r,
                dur: await resolveRecordDurationSec(r),
                idx,
              }))
            );
            const fullClosers = enriched.filter((x) => x.dur >= neededSec - 1e-6);
            if (fullClosers.length > 0) {
              fullClosers.sort((a, b) => Math.abs(a.dur - neededSec) - Math.abs(b.dur - neededSec));
              nextRec = fullClosers[0].rec;
            } else {
              enriched.sort((a, b) => b.dur - a.dur);
              nextRec = enriched[0].rec;
            }
          }

          // 2) Fall back to keyword-matched KEEP archive videos (when curator disabled/failed or extra clip needed)
          if (!nextRec && (!canUseAiCurator || dec?.fallbackToKeyword || addedForScene > 0)) {
            nextRec = await pickUnusedArchiveVideoByKeyword(item, neededSec);
            if (nextRec && !selectionSource) {
              selectionSource = 'archive_keyword';
            }
          }

          if (!nextRec) break;
          usedInSceneRecIds.add(nextRec.id);
          const okAppend = await appendArchiveRecord(nextRec, nextClips.length === 1 ? 'b' : 'c');
          if (!okAppend) break;
        }

        // Under-coverage auto-conversion: if D > 15s and total clip duration < 60% of scene duration,
        // convert to `living_photo` animation (with best KEEP archive photo or needsAiBackdrop: true)!
        const shouldConvertLiving =
          item.sceneDurationSec > CLIP_BUDGET_LIVING_PHOTO_MIN_SCENE_SEC + 1e-6 &&
          runningDur < item.sceneDurationSec * CLIP_BUDGET_MIN_COVERAGE_RATIO - 1e-6;

        if (shouldConvertLiving) {
          const archivePhotoPath = pickBestArchiveImageForLivingPhoto(item);
          const livingFallback = buildLivingPhotoBudgetFallbackResult({
            sceneId: item.sceneId,
            orderNumber: item.orderNumber,
            title: item.title,
            era: item.era,
            durationSec: item.sceneDurationSec,
            matchedExcerpt: item.excerpt,
            stockQueries: item.queries,
            imagePrompt: item.imagePrompt,
            totalClipDurationSec: runningDur,
            archiveImagePath: archivePhotoPath,
          });
          convertedToLivingPhotoCount += 1;
          if (archivePhotoPath) convertedWithArchivePhotoCount += 1;
          updatedCount += 1;
          results.push({
            sceneId: item.sceneId,
            orderNumber: item.orderNumber,
            sceneDurationSec: item.sceneDurationSec,
            previousDurationSec: item.totalExistingDur,
            newTotalDurationSec: Number(runningDur.toFixed(2)),
            addedCount: addedForScene,
            videoClips: [],
            clipPreviewUrls: [],
            convertedToLivingPhoto: true,
            convertedMediaType: 'motion_graphic',
            convertedImagePrompt: livingFallback.convertedImagePrompt,
            convertedMotionSpec: livingFallback.convertedMotionSpec,
            ...(livingFallback.motionBackdropImagePath
              ? { motionBackdropImagePath: livingFallback.motionBackdropImagePath }
              : {}),
            motionNeedsAiBackdrop: livingFallback.motionNeedsAiBackdrop,
            selectionSource: 'converted_living_photo_budget',
            ...(curatorScore !== undefined ? { curatorScore } : {}),
            curatorReason: livingFallback.curatorReason,
            note: livingFallback.curatorReason,
          });
          continue;
        }

        if (addedForScene > 0) {
          updatedCount += 1;
        }

        const clipPreviewUrls = nextClips.map((cl) => {
          const relFromMedia = cl.path.startsWith('media/') ? cl.path.slice('media/'.length) : cl.path;
          const encodedSub = relFromMedia
            .split('/')
            .map((seg) => encodeURIComponent(seg))
            .join('/');
          return `/api/projects/${encodeURIComponent(rawSlug)}/media/${encodedSub}`;
        });

        results.push({
          sceneId: item.sceneId,
          orderNumber: item.orderNumber,
          sceneDurationSec: item.sceneDurationSec,
          previousDurationSec: item.totalExistingDur,
          newTotalDurationSec: Number(runningDur.toFixed(2)),
          addedCount: addedForScene,
          videoClips: nextClips,
          clipPreviewUrls,
          ...(selectionSource ? { selectionSource } : {}),
          ...(curatorScore !== undefined ? { curatorScore } : {}),
          ...(curatorReason ? { curatorReason } : {}),
          ...(addedForScene === 0
            ? {
                note:
                  dec?.reason ||
                  'Arşivde bu sahneye uygun, tekrarsız ek video klibi bulunamadı (0-loop slow_mo + hold_zoom ile korunacak).',
              }
            : {}),
        });
      }

      // Persist updated videoClips / living_photo conversions into projects/<slug>/timeline.json when present on disk
      let timelineSaved = false;
      if (timelinePath && diskTimeline && Array.isArray(diskTimeline.scenes) && results.length > 0) {
        const resultById = new Map(results.map((r) => [r.sceneId, r]));
        const resultByOrder = new Map(results.map((r) => [r.orderNumber, r]));
        let mutated = false;
        for (let idx = 0; idx < diskTimeline.scenes.length; idx++) {
          const dsc = diskTimeline.scenes[idx] as Record<string, unknown> | null;
          if (!dsc || typeof dsc !== 'object') continue;
          const sid = String(dsc.id || '');
          const ord = Number(dsc.orderNumber) || idx + 1;
          const match = (sid ? resultById.get(sid) : undefined) || resultByOrder.get(ord);
          if (!match) continue;
          if (match.convertedToLivingPhoto && match.convertedMotionSpec) {
            dsc.mediaType = 'motion_graphic';
            dsc.filename = '';
            dsc.videoClips = [];
            dsc.motionSpec = match.convertedMotionSpec;
            if (match.convertedImagePrompt) {
              dsc.imagePrompt = match.convertedImagePrompt;
            }
            dsc.status = 'pending';
            delete dsc.clipBudgetChecked;
            mutated = true;
          } else if (match.videoClips.length > 0) {
            dsc.videoClips = match.videoClips;
            if (!dsc.filename && match.videoClips[0]?.path) {
              dsc.filename = match.videoClips[0].path;
            }
            if (
              match.addedCount === 0 ||
              match.newTotalDurationSec < match.sceneDurationSec * 0.78
            ) {
              dsc.clipBudgetChecked = true;
            } else {
              delete dsc.clipBudgetChecked;
            }
            mutated = true;
          }
        }
        if (mutated) {
          await writeJsonFileAtomic(timelinePath, diskTimeline);
          timelineSaved = true;
        }
      }

      const summaryParts: string[] = [];
      if (addedClipsCount > 0) {
        summaryParts.push(
          `${updatedCount - convertedToLivingPhotoCount}/${shortScenes.length} kısa video sahnesine toplam ${addedClipsCount} ek klip eklendi`
        );
      }
      if (convertedToLivingPhotoCount > 0) {
        const srcInfo =
          convertedWithArchivePhotoCount > 0
            ? ` (${convertedWithArchivePhotoCount} KEEP arşiv fotoğrafı, ${
                convertedToLivingPhotoCount - convertedWithArchivePhotoCount
              } AI arka plan kuyruğu)`
            : ' (AI Studio arka plan kuyruğuna eklendi)';
        summaryParts.push(
          `${convertedToLivingPhotoCount} uzun video sahnesi yetersiz klip süresi (<%60) nedeniyle otomatik Canlanan Fotoğraf (living_photo) animasyonuna dönüştürüldü${srcInfo}`
        );
      }
      const summaryText = summaryParts.join('; ');

      res.json({
        ok: true,
        ...(wasCancelled ? { cancelled: true } : {}),
        projectSlug: rawSlug,
        checkedCount,
        shortScenesCount: shortScenes.length,
        updatedCount,
        addedClipsCount,
        convertedToLivingPhotoCount,
        timelineSaved,
        aiCuratorUsed: canUseAiCurator,
        ...(curatorModelUsed ? { modelUsed: curatorModelUsed } : {}),
        ...(wasCancelled
          ? {
              summaryText: `Otopilot durduruldu — ${updatedCount} sahnedeki ek klipler korundu.`,
            }
          : summaryText
            ? { summaryText }
            : {}),
        warnings,
        scenes: results,
        results,
      });
    } catch (err) {
      if (isAutopilotCancelledError(err)) {
        res.json({
          ok: true,
          cancelled: true,
          projectSlug: cancelSlug,
          checkedCount: 0,
          shortScenesCount: 0,
          updatedCount: results.filter((r) => r.addedCount > 0 || r.convertedToLivingPhoto).length,
          addedClipsCount: results.reduce((sum, r) => sum + (r.addedCount || 0), 0),
          convertedToLivingPhotoCount: results.filter((r) => r.convertedToLivingPhoto).length,
          timelineSaved: false,
          aiCuratorUsed: true,
          summaryText: 'Otopilot durduruldu — o ana kadarki ilerleme korundu.',
          warnings: [],
          scenes: results,
          results,
        });
        return;
      }
      if (isFlashApprovalRequiredError(err)) {
        res.status(503).json({
          error: err.message,
          code: 'FLASH_APPROVAL_REQUIRED',
          retryable: false,
          ...(err.details ? { details: err.details } : {}),
          results,
        });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Kısa videolara 2. klip ekleme başarısız oldu.';
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/stock/fill-multi-clips', msg, err, {
        projectSlug: String((req.body as { projectSlug?: string })?.projectSlug || '').trim(),
      });
      res.status(500).json({ error: msg });
    } finally {
      if (cancelSlug && cancelCtrl) {
        unregisterAutopilotAbortController(cancelSlug, cancelCtrl);
      }
      if (progressSlug && progressToken) {
        finishAutopilotProgress(progressSlug, progressToken);
      }
    }
  });

  // ---------------------------------------------------------------------------
  // Modül 2A: ⭐ Kendi Arşivim Ön-Taraması (Eksik ai_video / ai_image / resimli motion sahnelerini doldur)
  // ---------------------------------------------------------------------------
  app.post('/api/local-library/fill-missing-ai-scenes', async (req: Request, res: Response) => {
    let progressSlug = '';
    let progressToken = '';
    let cancelCtrl: AbortController | null = null;
    let cancelSlug = '';
    const results: Array<{
      sceneId: string;
      orderNumber: number;
      mediaType: 'ai_video' | 'ai_image' | 'motion_graphic';
      ok: boolean;
      filename?: string;
      previewUrl?: string;
      videoClips?: Array<{ path: string; durationSec?: number }>;
      motionBackdropImagePath?: string;
      motionNeedsAiBackdrop?: boolean;
      matchedTitle?: string;
      matchedCategory?: string;
      curatorScore?: number;
      curatorReason?: string;
    }> = [];
    try {
      const body = (req.body || {}) as {
        projectSlug?: string;
        aiMediaCuratorEnabled?: boolean;
        model?: string;
        scenes?: Array<{
          id?: string;
          orderNumber?: number;
          cleanTitle?: string;
          title?: string;
          era?: string;
          matchedExcerpt?: string;
          durationSec?: number;
          mediaType?: string;
          filename?: string;
          videoClips?: Array<{ path?: string; durationSec?: number }>;
          stockQueries?: string[];
          imagePrompt?: string;
          motionSpec?: {
            template?: string;
            customHtmlPath?: string;
            inlineHtml?: string;
            data?: Record<string, unknown>;
          };
          status?: string;
        }>;
      };

      const rawSlug = String(body.projectSlug || '').trim();
      const aiMediaCuratorEnabled = body.aiMediaCuratorEnabled !== false;
      if (!rawSlug || !isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçerli bir projectSlug gereklidir.' });
        return;
      }

      const scenesInput = Array.isArray(body.scenes) ? body.scenes : [];
      if (scenesInput.length === 0) {
        res.status(400).json({ error: 'Taranacak sahne listesi boş.' });
        return;
      }

      clearAutopilotCancel(rawSlug);
      cancelSlug = rawSlug;
      cancelCtrl = registerAutopilotAbortController(rawSlug);
      const isCancelledNow = () =>
        isAutopilotCancelled(rawSlug) || Boolean(cancelCtrl?.signal.aborted);
      res.on('close', () => {
        if (!res.writableEnded && cancelCtrl && !cancelCtrl.signal.aborted) {
          cancelCtrl.abort(new AutopilotCancelledError('İstemci bağlantısı kapatıldı.'));
        }
      });

      const { exists: libExists, items: libItems } = readActiveLocalLibrary();
      if (!libExists || libItems.length === 0) {
        res.json({
          ok: true,
          projectSlug: rawSlug,
          filledCount: 0,
          skippedCount: 0,
          unmatchedCount: 0,
          libraryItemCount: 0,
          aiCuratorUsed: false,
          warning: 'media-library/local_library.json boş veya bulunamadı (yalnızca KEEP kayıtları taranır).',
          results: [],
        });
        return;
      }

      const { projectDir } = await ensureProjectStructure(rawSlug);
      const libItemById = new Map(libItems.map((it) => [it.id, it]));
      const usedLocalIds = new Set<string>();
      const missingAiClusterTracker = createArchiveClusterTracker(ARCHIVE_CLUSTER_MAX_USES_PER_DOC);
      const isMissingAiArchiveAvailable = (id: string): boolean => {
        if (usedLocalIds.has(id)) return false;
        const rec = libItemById.get(id);
        return rec ? !missingAiClusterTracker.isBlocked(rec) : true;
      };
      const markMissingAiArchiveUsed = (id: string) => {
        usedLocalIds.add(id);
        const rec = libItemById.get(id);
        if (rec) missingAiClusterTracker.markUsed(rec);
      };
      const warnings: string[] = [];

      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      const requestedModel = String(body.model || 'gemini-4-hydrogen').trim() || 'gemini-4-hydrogen';
      const canUseAiCurator = aiMediaCuratorEnabled && hasActiveLlmBackend(keyPool, llmConfig);
      const curatorLlmInvoker = canUseAiCurator
        ? createDefaultCuratorLlmInvoker({
            keyPool,
            requestedModel,
            llmConfig,
            prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
            signal: cancelCtrl.signal,
          })
        : null;

      const isMissingMotionBackdrop = (sc: (typeof scenesInput)[number]): boolean => {
        if (sc.mediaType !== 'motion_graphic') return false;
        const ms = sc.motionSpec;
        const tpl = String(ms?.template || '').trim();
        const msData = (ms?.data && typeof ms.data === 'object' ? ms.data : {}) as Record<string, unknown>;
        let needsImgSlot =
          tpl === 'living_photo' ||
          tpl === 'annotated_photo' ||
          tpl === 'parallax_stage' ||
          tpl === 'split_compare';
        if (!needsImgSlot && tpl === 'custom_html') {
          if (msData.usesSceneImage === true) {
            needsImgSlot = true;
          } else if (typeof ms?.inlineHtml === 'string' && ms.inlineHtml.includes('{{SCENE_IMAGE}}')) {
            needsImgSlot = true;
          } else if (typeof ms?.customHtmlPath === 'string' && ms.customHtmlPath.trim()) {
            const absHtml = resolveSafePathWithin(projectDir, ms.customHtmlPath.trim());
            if (absHtml && fs.existsSync(absHtml)) {
              try {
                if (fs.readFileSync(absHtml, 'utf-8').includes('{{SCENE_IMAGE}}')) {
                  needsImgSlot = true;
                }
              } catch {
                // ignore
              }
            }
          }
        }
        if (!needsImgSlot) return false;
        const existingBackdrop =
          (typeof msData.imagePath === 'string' && msData.imagePath.trim()) ||
          (typeof msData.backgroundImage === 'string' && msData.backgroundImage.trim()) ||
          '';
        return !existingBackdrop;
      };

      // Phase 1: Collect unfilled scenes for batch AI Archive Curator (4–6 scenes per batch)
      const curatorInputs: ArchiveCuratorSceneInput[] = [];
      for (let i = 0; i < scenesInput.length; i++) {
        const sc = scenesInput[i];
        const orderNumber = Number(sc.orderNumber) || i + 1;
        const sceneId = String(sc.id || `scene_${orderNumber}`);
        const titleText = String(sc.cleanTitle || sc.title || `Sahne #${orderNumber}`).trim();
        const eraText = String(sc.era || '').trim();
        const excerptText = String(sc.matchedExcerpt || '').trim();
        const rawQueries = Array.isArray(sc.stockQueries)
          ? sc.stockQueries.map((q) => String(q || '').trim()).filter(Boolean)
          : [];

        if (isMissingMotionBackdrop(sc)) {
          const msData = (sc.motionSpec?.data && typeof sc.motionSpec.data === 'object'
            ? sc.motionSpec.data
            : {}) as Record<string, unknown>;
          curatorInputs.push({
            sceneId,
            orderNumber,
            title: titleText,
            era: eraText,
            matchedExcerpt: excerptText,
            mediaType: 'motion_graphic',
            mediaKind: 'image',
            queries: rawQueries.length > 0 ? rawQueries : [titleText],
            imagePrompt: String(msData.visualPrompt || sc.imagePrompt || ''),
          });
          continue;
        }

        if (sc.mediaType !== 'ai_video' && sc.mediaType !== 'ai_image') continue;
        const hasVideoReady =
          sc.mediaType === 'ai_video' &&
          ((Array.isArray(sc.videoClips) &&
            sc.videoClips.some((c) => c?.path && String(c.path).startsWith('media/'))) ||
            (typeof sc.filename === 'string' &&
              sc.filename.startsWith('media/') &&
              sc.status === 'ready'));
        const hasImageReady =
          sc.mediaType === 'ai_image' &&
          typeof sc.filename === 'string' &&
          sc.filename.startsWith('media/') &&
          sc.status === 'ready';
        if (hasVideoReady || hasImageReady) continue;

        curatorInputs.push({
          sceneId,
          orderNumber,
          title: titleText,
          era: eraText,
          matchedExcerpt: excerptText,
          mediaType: sc.mediaType,
          mediaKind: sc.mediaType === 'ai_video' ? 'video' : 'image',
          queries: rawQueries.length > 0 ? rawQueries : [titleText],
          imagePrompt: sc.imagePrompt,
        });
      }

      const projectContext = formatProjectTopicFromSlug(rawSlug) || rawSlug;
      const curatorDecisions = new Map<string, ArchiveCuratorDecision>();
      let curatorModelUsed = '';
      let wasCancelled = false;
      if (curatorInputs.length > 0) {
        progressSlug = rawSlug;
        progressToken = startAutopilotProgress(rawSlug, {
          taskId: 'fill_missing_ai_archive',
          phase: curatorLlmInvoker ? 'AI Arşiv Küratörü' : 'Arşiv Ön-Taraması',
          total: curatorInputs.length,
          currentItem: `${curatorInputs.length} sahne taranıyor...`,
          stageProgress: 0,
        });
      }
      if (curatorLlmInvoker && curatorInputs.length > 0) {
        const pass = await curateLocalArchiveInBatches({
          scenes: curatorInputs,
          archiveItems: libItems,
          usedArchiveIds: usedLocalIds,
          clusterTracker: missingAiClusterTracker,
          llmInvoker: curatorLlmInvoker,
          projectContext,
          curatorMode: 'primary',
          batchSize: 3,
          shortlistLimit: 10,
          minScore: AI_MEDIA_CURATOR_MIN_SCORE,
          isCancelled: isCancelledNow,
          signal: cancelCtrl.signal,
          onBatchProgress: ({ batchIndex, totalBatches, completedScenes, totalScenes, currentItem }) => {
            if (!progressToken) return;
            const subRatio = totalScenes > 0 ? completedScenes / totalScenes : 1;
            updateAutopilotProgress(rawSlug, progressToken, {
              phase: 'AI Arşiv Küratörü',
              completed: completedScenes,
              total: totalScenes,
              batchIndex,
              totalBatches,
              currentItem,
              stageProgress: subRatio * 0.9,
            });
          },
        });
        pass.decisions.forEach((d, sid) => curatorDecisions.set(sid, d));
        warnings.push(...pass.warnings);
        if (pass.modelUsed) curatorModelUsed = pass.modelUsed;
        if (pass.cancelled || isCancelledNow()) {
          wasCancelled = true;
        }
      }

      let filledCount = 0;
      let skippedCount = 0;
      let unmatchedCount = 0;
      let motionBackdropQueuedAiCount = 0;

      for (let i = 0; i < scenesInput.length; i++) {
        if (wasCancelled || isCancelledNow()) {
          wasCancelled = true;
          break;
        }
        const sc = scenesInput[i];
        // Also scan image-backed motion_graphic scenes (living_photo, annotated_photo, parallax_stage, split_compare, {{SCENE_IMAGE}} custom_html)
        if (sc.mediaType === 'motion_graphic') {
          const ms = sc.motionSpec;
          const tpl = String(ms?.template || '').trim();
          const msData = (ms?.data && typeof ms.data === 'object' ? ms.data : {}) as Record<string, unknown>;
          let needsImgSlot =
            tpl === 'living_photo' ||
            tpl === 'annotated_photo' ||
            tpl === 'parallax_stage' ||
            tpl === 'split_compare';
          if (!needsImgSlot && tpl === 'custom_html') {
            if (msData.usesSceneImage === true) {
              needsImgSlot = true;
            } else if (typeof ms?.inlineHtml === 'string' && ms.inlineHtml.includes('{{SCENE_IMAGE}}')) {
              needsImgSlot = true;
            } else if (typeof ms?.customHtmlPath === 'string' && ms.customHtmlPath.trim()) {
              const absHtml = resolveSafePathWithin(projectDir, ms.customHtmlPath.trim());
              if (absHtml && fs.existsSync(absHtml)) {
                try {
                  if (fs.readFileSync(absHtml, 'utf-8').includes('{{SCENE_IMAGE}}')) {
                    needsImgSlot = true;
                  }
                } catch {
                  // ignore
                }
              }
            }
          }
          if (!needsImgSlot) continue;
          const existingBackdrop =
            (typeof msData.imagePath === 'string' && msData.imagePath.trim()) ||
            (typeof msData.backgroundImage === 'string' && msData.backgroundImage.trim()) ||
            '';
          if (existingBackdrop) {
            skippedCount += 1;
            continue;
          }

          const orderNumber = Number(sc.orderNumber) || i + 1;
          const sceneId = String(sc.id || `scene_${orderNumber}`);
          const titleText = String(sc.cleanTitle || sc.title || '').trim();
          const eraText = String(sc.era || '').trim();
          const rawQueries = Array.isArray(sc.stockQueries)
            ? sc.stockQueries.map((q) => String(q || '').trim()).filter(Boolean)
            : [];
          const promptSnippet = String(msData.visualPrompt || sc.imagePrompt || '')
            .replace(/[^A-Za-z0-9\s-]/g, ' ')
            .split(/\s+/)
            .filter((w) => w.length >= 4 && !SEARCH_STOPWORDS.has(w.toLowerCase()))
            .slice(0, 10)
            .join(' ');
          const searchQueries = Array.from(
            new Set(
              [...rawQueries, titleText, eraText && titleText ? `${titleText} ${eraText}` : '', promptSnippet]
                .map((q) => q.trim())
                .filter(Boolean)
            )
          );

          let libItemMotion: LocalLibraryRecord | undefined;
          const decision = curatorDecisions.get(sceneId);
          if (decision && !decision.fallbackToKeyword) {
            if (decision.selectedId) {
              libItemMotion = libItemById.get(decision.selectedId);
            }
          } else {
            for (const q of searchQueries) {
              const matches = searchLocalLibraryCandidates({
                mediaKind: 'image',
                query: q,
                limit: 8,
                strictAutoMatch: true,
                itemsOverride: libItems,
              });
              const unused = matches.find((m) => isMissingAiArchiveAvailable(m.id));
              if (unused) {
                libItemMotion = libItemById.get(unused.id);
                break;
              }
            }
          }

          if (libItemMotion && fs.existsSync(libItemMotion.filePath)) {
            markMissingAiArchiveUsed(libItemMotion.id);
            const pad = String(orderNumber).padStart(2, '0');
            const srcExt = path.extname(libItemMotion.filePath).toLowerCase() || '.jpg';
            const fname = `${pad}_motion_archive${srcExt}`;
            const targetPath = resolveSafePathWithin(projectDir, 'media/images', fname);
            if (targetPath) {
              fs.copyFileSync(libItemMotion.filePath, targetPath);
              const relativePath = `media/images/${fname}`;
              filledCount += 1;
              results.push({
                sceneId,
                orderNumber,
                mediaType: 'motion_graphic',
                ok: true,
                motionBackdropImagePath: relativePath,
                motionNeedsAiBackdrop: false,
                matchedTitle: libItemMotion.titleTr || libItemMotion.cleanName,
                matchedCategory: libItemMotion.category,
                ...(decision?.score ? { curatorScore: decision.score } : {}),
                ...(decision?.reason ? { curatorReason: decision.reason } : {}),
              });
              continue;
            }
          }

          unmatchedCount += 1;
          motionBackdropQueuedAiCount += 1;
          results.push({
            sceneId,
            orderNumber,
            mediaType: 'motion_graphic',
            ok: true,
            motionNeedsAiBackdrop: true,
          });
          continue;
        }

        const mediaType =
          sc.mediaType === 'ai_video' || sc.mediaType === 'ai_image' ? sc.mediaType : null;
        if (!mediaType) continue;

        const orderNumber = Number(sc.orderNumber) || i + 1;
        const sceneId = String(sc.id || `scene_${orderNumber}`);

        const hasVideoReady =
          mediaType === 'ai_video' &&
          ((Array.isArray(sc.videoClips) &&
            sc.videoClips.some((c) => c?.path && String(c.path).startsWith('media/'))) ||
            (typeof sc.filename === 'string' &&
              sc.filename.startsWith('media/') &&
              sc.status === 'ready'));
        const hasImageReady =
          mediaType === 'ai_image' &&
          typeof sc.filename === 'string' &&
          sc.filename.startsWith('media/') &&
          sc.status === 'ready';

        if (hasVideoReady || hasImageReady) {
          skippedCount += 1;
          continue;
        }

        const mediaKind: StockMediaKind = mediaType === 'ai_video' ? 'video' : 'image';
        const titleText = String(sc.cleanTitle || sc.title || '').trim();
        const eraText = String(sc.era || '').trim();
        const rawQueries = Array.isArray(sc.stockQueries)
          ? sc.stockQueries.map((q) => String(q || '').trim()).filter(Boolean)
          : [];
        const promptSnippet = String(sc.imagePrompt || '')
          .replace(/[^A-Za-z0-9\s-]/g, ' ')
          .split(/\s+/)
          .filter((w) => w.length >= 4 && !SEARCH_STOPWORDS.has(w.toLowerCase()))
          .slice(0, 10)
          .join(' ');

        const searchQueries = Array.from(
          new Set(
            [
              ...rawQueries,
              titleText,
              eraText && titleText ? `${titleText} ${eraText}` : '',
              promptSnippet,
            ]
              .map((q) => q.trim())
              .filter(Boolean)
          )
        );

        let libItem: LocalLibraryRecord | undefined;
        const decision = curatorDecisions.get(sceneId);
        if (decision && !decision.fallbackToKeyword) {
          if (decision.selectedId) {
            libItem = libItemById.get(decision.selectedId);
          }
        } else {
          for (const q of searchQueries) {
            const matches = searchLocalLibraryCandidates({
              mediaKind,
              query: q,
              limit: 8,
              strictAutoMatch: true,
              itemsOverride: libItems,
            });
            const unused = matches.find((m) => isMissingAiArchiveAvailable(m.id));
            if (unused) {
              libItem = libItemById.get(unused.id);
              break;
            }
          }
        }

        if (!libItem || !fs.existsSync(libItem.filePath)) {
          unmatchedCount += 1;
          continue;
        }

        markMissingAiArchiveUsed(libItem.id);
        const pad = String(orderNumber).padStart(2, '0');
        const srcExt =
          path.extname(libItem.filePath).toLowerCase() || (mediaKind === 'video' ? '.mp4' : '.jpg');
        const subDir = mediaKind === 'video' ? 'media/ai_video' : 'media/images';
        const filename = `${pad}_archive${srcExt}`;
        const targetPath = resolveSafePathWithin(projectDir, subDir, filename);
        if (!targetPath) {
          unmatchedCount += 1;
          continue;
        }

        fs.copyFileSync(libItem.filePath, targetPath);
        const relativePath = `${subDir}/${filename}`;
        const mediaRel = `${mediaKind === 'video' ? 'ai_video' : 'images'}/${filename}`;
        const previewUrl = `/api/projects/${encodeURIComponent(rawSlug)}/media/${mediaRel}`;

        filledCount += 1;
        results.push({
          sceneId,
          orderNumber,
          mediaType,
          ok: true,
          filename: relativePath,
          previewUrl,
          ...(mediaType === 'ai_video'
            ? {
                videoClips: [
                  {
                    path: relativePath,
                    ...(typeof libItem.durationSec === 'number'
                      ? { durationSec: libItem.durationSec }
                      : {}),
                  },
                ],
              }
            : {}),
          matchedTitle: libItem.titleTr || libItem.cleanName,
          matchedCategory: libItem.category,
          ...(decision?.score ? { curatorScore: decision.score } : {}),
          ...(decision?.reason ? { curatorReason: decision.reason } : {}),
        });
      }

      res.json({
        ok: true,
        ...(wasCancelled ? { cancelled: true } : {}),
        projectSlug: rawSlug,
        filledCount,
        skippedCount,
        unmatchedCount,
        motionBackdropQueuedAiCount,
        libraryItemCount: libItems.length,
        aiCuratorUsed: canUseAiCurator,
        modelUsed: curatorModelUsed || undefined,
        ...(warnings.length > 0 ? { warnings } : {}),
        scenes: results,
        results,
      });
    } catch (err) {
      if (isAutopilotCancelledError(err)) {
        res.json({
          ok: true,
          cancelled: true,
          projectSlug: cancelSlug,
          filledCount: results.filter((r) => r.ok && !r.motionNeedsAiBackdrop).length,
          skippedCount: 0,
          unmatchedCount: 0,
          libraryItemCount: 0,
          aiCuratorUsed: true,
          scenes: results,
          results,
        });
        return;
      }
      if (isFlashApprovalRequiredError(err)) {
        res.status(503).json({
          error: err.message,
          code: 'FLASH_APPROVAL_REQUIRED',
          retryable: false,
          ...(err.details ? { details: err.details } : {}),
          results,
        });
        return;
      }
      const msg =
        err instanceof Error ? err.message : 'Kendi Arşivim YZ sahne ön-taraması başarısız oldu.';
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/local-library/fill-missing-ai-scenes', msg, err, {
        projectSlug: String((req.body as { projectSlug?: string })?.projectSlug || '').trim(),
      });
      res.status(500).json({ error: msg });
    } finally {
      if (cancelSlug && cancelCtrl) {
        unregisterAutopilotAbortController(cancelSlug, cancelCtrl);
      }
      if (progressSlug && progressToken) {
        finishAutopilotProgress(progressSlug, progressToken);
      }
    }
  });

  // ---------------------------------------------------------------------------
  // Modül 2B: 👁️ YZ Görsel Editörü — Doğal Medya Kalite & Tarihsel Uyum Denetçisi
  // ---------------------------------------------------------------------------
  const extractPreviewJpeg512Base64 = async (
    absPath: string,
    mediaKind: 'image' | 'video'
  ): Promise<string | null> => {
    if (!fs.existsSync(absPath)) return null;

    const runFfmpegFrame = (args: string[]): Promise<Buffer | null> =>
      new Promise((resolve) => {
        const chunks: Buffer[] = [];
        let settled = false;
        const done = (val: Buffer | null) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        let ff: ChildProcess;
        try {
          ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
        } catch {
          done(null);
          return;
        }
        const timer = setTimeout(() => {
          try {
            ff.kill('SIGKILL');
          } catch {
            // ignore
          }
          done(null);
        }, 12_000);
        ff.stdout?.on('data', (c: Buffer) => chunks.push(c));
        ff.on('error', () => {
          clearTimeout(timer);
          done(null);
        });
        ff.on('close', (code) => {
          clearTimeout(timer);
          const buf = Buffer.concat(chunks);
          done(code === 0 && buf.length > 500 ? buf : null);
        });
      });

    if (mediaKind === 'video') {
      // Probe duration quickly so we grab the middle frame (fallback 1.5s then 0s)
      let midSec = 1.5;
      try {
        const durOut = await new Promise<string>((resolve) => {
          let out = '';
          let p: ChildProcess;
          try {
            p = spawn(
              'ffprobe',
              ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nk=1:nw=1', absPath],
              { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
            );
          } catch {
            resolve('');
            return;
          }
          const t = setTimeout(() => {
            try {
              p.kill('SIGKILL');
            } catch {
              // ignore
            }
            resolve('');
          }, 5000);
          p.stdout?.on('data', (c: Buffer) => {
            out += c.toString('utf-8');
          });
          p.on('error', () => {
            clearTimeout(t);
            resolve('');
          });
          p.on('close', () => {
            clearTimeout(t);
            resolve(out.trim());
          });
        });
        const parsedDur = Number.parseFloat(durOut);
        if (Number.isFinite(parsedDur) && parsedDur > 0.6) {
          midSec = Number(Math.max(0.3, parsedDur * 0.5).toFixed(2));
        }
      } catch {
        midSec = 1.5;
      }

      const midBuf =
        (await runFfmpegFrame([
          '-hide_banner',
          '-loglevel',
          'error',
          '-ss',
          String(midSec),
          '-i',
          absPath,
          '-frames:v',
          '1',
          '-vf',
          "scale='min(512,iw)':-2",
          '-f',
          'image2pipe',
          '-vcodec',
          'mjpeg',
          '-q:v',
          '6',
          'pipe:1',
        ])) ||
        (await runFfmpegFrame([
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          absPath,
          '-frames:v',
          '1',
          '-vf',
          "scale='min(512,iw)':-2",
          '-f',
          'image2pipe',
          '-vcodec',
          'mjpeg',
          '-q:v',
          '6',
          'pipe:1',
        ]));
      return midBuf ? midBuf.toString('base64') : null;
    }

    // stock_image: scale down to <= 512px JPEG via ffmpeg, fallback raw file if small JPEG
    const scaled = await runFfmpegFrame([
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      absPath,
      '-frames:v',
      '1',
      '-vf',
      "scale='min(512,iw)':-2",
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      '-q:v',
      '6',
      'pipe:1',
    ]);
    if (scaled) return scaled.toString('base64');
    try {
      const rawBuf = fs.readFileSync(absPath);
      if (rawBuf.length > 0 && rawBuf.length <= 450_000) {
        return rawBuf.toString('base64');
      }
    } catch {
      // ignore
    }
    return null;
  };

  app.post('/api/vision-audit-natural', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        projectSlug?: string;
        model?: string;
        scenes?: Array<{
          id?: string;
          orderNumber?: number;
          cleanTitle?: string;
          title?: string;
          era?: string;
          mediaType?: string;
          filename?: string;
          videoClips?: Array<{ path?: string; durationSec?: number }>;
          matchedExcerpt?: string;
          stockQueries?: string[];
          status?: string;
        }>;
      };

      const rawSlug = String(body.projectSlug || '').trim();
      if (!rawSlug || !isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçerli bir projectSlug gereklidir.' });
        return;
      }

      const scenesInput = Array.isArray(body.scenes) ? body.scenes : [];
      const projectDir = resolveSafePathWithin(PROJECTS_ROOT, rawSlug);
      if (!projectDir || !fs.existsSync(projectDir)) {
        res.status(404).json({ error: `Proje klasörü bulunamadı: projects/${rawSlug}` });
        return;
      }

      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      const requestedModel = String(body.model || 'gemini-4-hydrogen').trim();

      interface VisionTarget {
        sceneId: string;
        orderNumber: number;
        title: string;
        era: string;
        mediaType: 'stock_image' | 'stock_video';
        mediaKind: 'image' | 'video';
        relPath: string;
        absPath: string;
        previewUrl: string;
        matchedExcerpt: string;
        currentQuery: string;
        jpegBase64?: string;
      }

      const targets: VisionTarget[] = [];
      for (let i = 0; i < scenesInput.length; i++) {
        const sc = scenesInput[i];
        const mt =
          sc.mediaType === 'stock_image' || sc.mediaType === 'stock_video' ? sc.mediaType : null;
        if (!mt) continue;

        const orderNumber = Number(sc.orderNumber) || i + 1;
        const sceneId = String(sc.id || `scene_${orderNumber}`);
        const relPath =
          mt === 'stock_video'
            ? String(sc.videoClips?.[0]?.path || sc.filename || '').trim()
            : String(sc.filename || '').trim();
        if (!relPath || !relPath.startsWith('media/')) continue;

        const absPath = resolveSafePathWithin(projectDir, relPath);
        if (!absPath || !fs.existsSync(absPath)) continue;

        const mediaSubPath = relPath.replace(/^media\//, '');
        targets.push({
          sceneId,
          orderNumber,
          title: String(sc.cleanTitle || sc.title || `Sahne #${orderNumber}`).trim(),
          era: String(sc.era || 'Belirtilmemiş').trim(),
          mediaType: mt,
          mediaKind: mt === 'stock_video' ? 'video' : 'image',
          relPath,
          absPath,
          previewUrl: `/api/projects/${encodeURIComponent(rawSlug)}/media/${mediaSubPath}`,
          matchedExcerpt: String(sc.matchedExcerpt || '').trim().slice(0, 260),
          currentQuery:
            Array.isArray(sc.stockQueries) && sc.stockQueries[0]
              ? String(sc.stockQueries[0]).trim()
              : String(sc.cleanTitle || sc.title || '').trim(),
        });
      }

      if (targets.length === 0) {
        res.json({
          ok: true,
          projectSlug: rawSlug,
          auditedCount: 0,
          flaggedCount: 0,
          modelUsed: '',
          items: [],
        });
        return;
      }

      // Extract 512px JPEG previews with concurrency 4
      const EXTRACT_CONCURRENCY = 4;
      for (let i = 0; i < targets.length; i += EXTRACT_CONCURRENCY) {
        const slice = targets.slice(i, i + EXTRACT_CONCURRENCY);
        await Promise.all(
          slice.map(async (t) => {
            const b64 = await extractPreviewJpeg512Base64(t.absPath, t.mediaKind);
            if (b64) t.jpegBase64 = b64;
          })
        );
      }

      const validTargets = targets.filter((t) => Boolean(t.jpegBase64));
      if (validTargets.length === 0) {
        res.status(500).json({
          error: 'Doğal medya dosyalarından önizleme karesi çıkarılamadı (FFmpeg kontrol edin).',
        });
        return;
      }

      const visionAuditProjectTopic = formatProjectTopicFromSlug(rawSlug) || rawSlug;
      const visionSystemInstruction = `Sen ödüllü bir belgesel kurgu yönetmeni ve tarihsel doğruluk görsel editörüsün.
Belgesel Ana Konusu / Proje Bağlamı: ${visionAuditProjectTopic}
Görevin, sana 6'lı paketler halinde verilen doğal stok fotoğraf/video karelerini, o sahnenin Türkçe anlatım metni ve tarihsel dönemiyle (era) karşılaştırıp 1–10 arası puanlamak ve kısa Türkçe editör notu yazmaktır.

${buildStrictCuratorRejectionRulesPrompt(AI_MEDIA_CURATOR_MIN_SCORE)}

PUANLAMA KRİTERLERİ:
- 8–10 (keep): Döneme, mesleğe, atmosfere ve anlatıma mükemmel uyuyor; anakronizm/modern nesne/fantastik CGI/İngilizce yazı yok ve konu ilk bakışta net anlaşılıyor.
- 6–7 (replace_stock veya convert_to_ai): Sınırda/şüpheli veya kısmen zayıf — daha net stok veya YZ sahnesi öner.
- 1–5 (replace_stock veya convert_to_ai): Ciddi sorun var! Örn. mecazın kelimesi kelimesine yorumlanması (fantastik taş dev/golem/canavar), meslek/kıyafet anakronizmi (arkeolog yerine rahip/papaz), belirsiz karanlık siluet, modern asfalt yol, araba, elektrik direği, turist, modern kıyafet, yanlış coğrafya, alakasız konu veya ekranda İngilizce yazı/filigran.
  * Stokta kolayca daha iyi somut doğa/mimari bulunabilecekse -> "replace_stock" ve mecazsız, somut, aydınlık İNGİLİZCE arama sorgusu (betterQuery) yaz.
  * Stokta bulunması zor, özel tarihsel canlandırma gerekiyorsa -> "convert_to_ai" öner.

ZORUNLU ÇIKTI: Yalnızca geçerli JSON dizisi dön:
[
  {
    "orderNumber": 12,
    "score": 4,
    "reason": "Modern asfalt yol ve araçlar görünüyor, MÖ 9600 dönemiyle uyumsuz.",
    "suggestedAction": "replace_stock",
    "betterQuery": "untouched dry anatolian rocky hillside ancient landscape golden hour"
  }
]`;

      const visionSchema = {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            orderNumber: { type: Type.INTEGER },
            score: { type: Type.INTEGER },
            reason: { type: Type.STRING },
            suggestedAction: {
              type: Type.STRING,
              enum: ['keep', 'replace_stock', 'convert_to_ai'],
            },
            betterQuery: { type: Type.STRING },
          },
          required: ['orderNumber', 'score', 'reason', 'suggestedAction', 'betterQuery'],
        },
      };

      const BATCH_SIZE = 6;
      const resultMap = new Map<
        number,
        {
          score: number;
          reason: string;
          suggestedAction: 'keep' | 'replace_stock' | 'convert_to_ai';
          betterQuery: string;
        }
      >();
      let lastModelUsed = requestedModel;

      for (let bStart = 0; bStart < validTargets.length; bStart += BATCH_SIZE) {
        const batch = validTargets.slice(bStart, bStart + BATCH_SIZE);
        const parts: Array<Record<string, unknown>> = [
          {
            text: `Aşağıdaki ${batch.length} belgesel sahnesinin görsellerini sırasıyla incele ve her biri için JSON dizisinde tam olarak 1 değerlendirme nesnesi döndür (orderNumber birebir eşleşsin):`,
          },
        ];

        for (const t of batch) {
          parts.push({
            text: `\n--- SAHNE #${t.orderNumber} (${t.mediaType === 'stock_video' ? 'Doğal Video Orta Karesi' : 'Doğal Fotoğraf'}) ---\nBaşlık: ${t.title}\nDönem (Era): ${t.era}\nTürkçe Anlatım: ${t.matchedExcerpt || t.title}\nMevcut Arama Sorgusu: ${t.currentQuery}`,
          });
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: t.jpegBase64!,
            },
          });
        }

        const contentsPayload = [{ role: 'user', parts }];
        let responseText = '[]';
        try {
          const { response: visionRes, modelUsed } = await generateContentWithKeyAndModelFailover({
            keyPool,
            requestedModel,
            contents: contentsPayload as never,
            label: `vision-audit-natural:batch-${Math.floor(bStart / BATCH_SIZE) + 1}`,
            prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
            llmConfig,
            config: {
              systemInstruction: visionSystemInstruction,
              responseMimeType: 'application/json',
              responseSchema: visionSchema,
            },
          });
          responseText = visionRes.text ?? '[]';
          lastModelUsed = modelUsed;
        } catch (batchErr) {
          // If custom OpenAI/Colab model does not support Vision, gracefully fall back to Gemini Vision
          if (llmConfig.provider === 'custom_openai' && keyPool.length > 0) {
            console.log(
              `[LLM] Colab (${llmConfig.customModel}) Vision desteklemedi → Gemini Vision (${requestedModel}) deneniyor...`
            );
            const { response: fallbackRes, modelUsed } =
              await generateContentWithKeyAndModelFailover({
                keyPool,
                requestedModel,
                contents: contentsPayload as never,
                label: `vision-audit-natural:gemini-fallback`,
                prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
                llmConfig: { ...llmConfig, provider: 'gemini' },
                config: {
                  systemInstruction: visionSystemInstruction,
                  responseMimeType: 'application/json',
                  responseSchema: visionSchema,
                },
              });
            responseText = fallbackRes.text ?? '[]';
            lastModelUsed = modelUsed;
          } else {
            throw batchErr;
          }
        }

        const parsedArr = parseJsonArrayFromLlmResponse(responseText);
        for (let k = 0; k < parsedArr.length; k++) {
          const row = parsedArr[k] as Record<string, unknown>;
          const ord = Number(row?.orderNumber) || batch[k]?.orderNumber;
          if (!Number.isFinite(ord)) continue;
          const rawScore = Math.round(Number(row?.score));
          const score = Number.isFinite(rawScore) ? Math.max(1, Math.min(10, rawScore)) : 6;
          const rawAction = String(row?.suggestedAction || '').trim();
          const suggestedAction: 'keep' | 'replace_stock' | 'convert_to_ai' =
            rawAction === 'replace_stock' || rawAction === 'convert_to_ai' || rawAction === 'keep'
              ? rawAction
              : score < 6
                ? 'replace_stock'
                : 'keep';
          resultMap.set(ord, {
            score,
            reason:
              String(row?.reason || '').trim() ||
              (score >= 6 ? 'Görsel sahneyle uyumlu.' : 'Görsel dönem/konu ile uyumsuz görünüyor.'),
            suggestedAction,
            betterQuery: String(row?.betterQuery || '').trim(),
          });
        }
      }

      const items = validTargets.map((t) => {
        const evalRes = resultMap.get(t.orderNumber) || {
          score: 7,
          reason: 'Değerlendirme alınamadı — manuel gözden geçirilebilir.',
          suggestedAction: 'keep' as const,
          betterQuery: t.currentQuery,
        };
        return {
          sceneId: t.sceneId,
          orderNumber: t.orderNumber,
          title: t.title,
          era: t.era,
          mediaType: t.mediaType,
          filename: t.relPath,
          previewUrl: t.previewUrl,
          score: evalRes.score,
          reason: evalRes.reason,
          suggestedAction: evalRes.suggestedAction,
          betterQuery: evalRes.betterQuery || t.currentQuery,
        };
      });

      const flaggedCount = items.filter((it) => it.score < 6).length;

      res.json({
        ok: true,
        projectSlug: rawSlug,
        auditedCount: items.length,
        flaggedCount,
        modelUsed: lastModelUsed,
        items,
      });
    } catch (err) {
      const parsedErr = parseErrorStatus(err);
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/vision-audit-natural', parsedErr.message, err, {
        projectSlug: String((req.body as { projectSlug?: string })?.projectSlug || '').trim(),
        statusCode: parsedErr.httpStatus || 500,
      });
      res.status(parsedErr.httpStatus || 500).json({
        error: parsedErr.message || 'YZ Görsel Editörü denetimi başarısız oldu.',
      });
    }
  });

  // 7. Faz 3B: Motion Graphic Render, AI Custom Motion HTML Generator, Local SFX & Single-Source Render Script
  app.post('/api/generate-custom-motion-html', async (req: Request, res: Response) => {
    try {
      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      if (!hasActiveLlmBackend(keyPool, llmConfig)) {
        res.status(401).json({
          error:
            'Aktif LLM sağlayıcısı bulunamadı. Ayarlar penceresinden Gemini API anahtarı girin veya Colab / Özel Sunucu adresini yapılandırın.',
        });
        return;
      }

      const body = (req.body || {}) as {
        projectSlug?: string;
        sceneId?: string | number;
        orderNumber?: number;
        title?: string;
        era?: string;
        transcriptExcerpt?: string;
        durationSec?: number;
        imagePath?: string;
        visualPrompt?: string;
        model?: string;
      };

      const title = String(body.title || '').trim() || `Sahne ${body.orderNumber || 1}`;
      const generated = await generateCustomMotionHtmlWithLlm({
        req,
        keyPool,
        llmConfig,
        requestedModel: String(body.model || 'gemini-4-hydrogen').trim() || 'gemini-4-hydrogen',
        title,
        era: String(body.era || '').trim(),
        transcriptExcerpt: String(body.transcriptExcerpt || '').trim(),
        durationSec: Number(body.durationSec) || 8,
        visualPrompt: String(body.visualPrompt || '').trim() || undefined,
        hasSceneImage: Boolean(body.imagePath),
        label: 'generate-custom-motion-html',
      });

      let relativePath: string | undefined;
      const rawSlug = String(body.projectSlug || '').trim();
      if (rawSlug && isValidProjectSlug(rawSlug)) {
        const { projectDir } = await ensureProjectStructure(rawSlug);
        const rawToken = String(body.sceneId ?? body.orderNumber ?? Date.now()).trim();
        const safeSceneId =
          rawToken
            .replace(/[^a-zA-Z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 48) || `scene_${Date.now()}`;
        const filename = `custom_${safeSceneId}.html`;
        const targetPath = resolveSafePathWithin(projectDir, 'media/motion', filename);
        if (targetPath) {
          await fsp.writeFile(targetPath, generated.html, 'utf-8');
          relativePath = `media/motion/${filename}`;
        }
      }

      res.json({
        ok: true,
        html: generated.html,
        modelUsed: generated.modelUsed,
        usesSceneImage: generated.usesSceneImage,
        ...(relativePath ? { relativePath } : {}),
      });
    } catch (err) {
      const parsedErr = parseErrorStatus(err);
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/generate-custom-motion-html', parsedErr.message, err, {
        projectSlug: String((req.body as { projectSlug?: string })?.projectSlug || '').trim(),
        sceneId: (req.body as { sceneId?: string | number })?.sceneId,
        sceneNumber: (req.body as { orderNumber?: number })?.orderNumber,
        statusCode: parsedErr.httpStatus,
      });
      res.status(parsedErr.httpStatus).json({
        error: parsedErr.message,
        code: parsedErr.code,
        retryable: parsedErr.retryable,
      });
    }
  });

  app.post('/api/projects/:slug/save-custom-motion-html', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }

      const body = (req.body || {}) as {
        sceneId?: string | number;
        orderNumber?: number;
        html?: string;
      };
      const htmlContent = typeof body.html === 'string' ? body.html.trim() : '';
      if (!htmlContent) {
        res.status(400).json({ error: 'Kaydedilecek özel HTML içeriği boş olamaz.' });
        return;
      }
      if (Buffer.byteLength(htmlContent, 'utf-8') > 5 * 1024 * 1024) {
        res.status(413).json({ error: 'Özel HTML dosyası 5 MB sınırını aşıyor.' });
        return;
      }

      const { projectDir } = await ensureProjectStructure(rawSlug);
      const rawToken = String(body.sceneId ?? body.orderNumber ?? Date.now()).trim();
      const safeSceneId =
        rawToken
          .replace(/[^a-zA-Z0-9_-]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 48) || `scene_${Date.now()}`;
      const filename = `custom_${safeSceneId}.html`;
      const targetPath = resolveSafePathWithin(projectDir, 'media/motion', filename);
      if (!targetPath) {
        res.status(403).json({ error: 'Güvenli olmayan hedef HTML yolu.' });
        return;
      }

      await fsp.writeFile(targetPath, sanitizeCustomMotionHtml(htmlContent), 'utf-8');
      const relativePath = `media/motion/${filename}`;

      res.json({
        ok: true,
        projectSlug: rawSlug,
        filename,
        relativePath,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Özel animasyon HTML dosyası kaydedilemedi.';
      console.error('[/api/projects/:slug/save-custom-motion-html] error:', msg);
      res.status(500).json({ error: msg });
    }
  });

  // Helper for safe custom_html sceneId validation & lookup
  const sanitizeCustomMotionSceneToken = (raw: string): string | null => {
    const trimmed = String(raw || '').trim();
    if (!trimmed || trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
      return null;
    }
    const safe = trimmed
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48);
    return safe || null;
  };

  const resolveSafeCustomMotionRelPath = (
    projectDir: string,
    rawRel: unknown
  ): { relativePath: string; absPath: string } | null => {
    if (typeof rawRel !== 'string') return null;
    const norm = rawRel.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!norm || norm.includes('..') || norm.includes('\0')) return null;
    if (!norm.startsWith('media/motion/') || !norm.toLowerCase().endsWith('.html')) return null;
    const absPath = resolveSafePathWithin(projectDir, norm);
    if (!absPath) return null;
    return { relativePath: norm, absPath };
  };

  const findSceneInTimeline = (
    scenesArr: unknown[],
    rawSceneId: string,
    safeSceneId: string,
    orderNumberHint?: number
  ): Record<string, unknown> | null => {
    for (let i = 0; i < scenesArr.length; i++) {
      const sc = scenesArr[i];
      if (!sc || typeof sc !== 'object') continue;
      const obj = sc as Record<string, unknown>;
      const scId = String(obj.id || '').trim();
      const scOrd = Number(obj.orderNumber) || i + 1;
      const safeScId = scId
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48);
      if (
        (scId && scId === rawSceneId) ||
        (safeScId && safeScId === safeSceneId) ||
        String(scOrd) === rawSceneId ||
        `scene_${scOrd}` === rawSceneId ||
        (orderNumberHint !== undefined && Number(orderNumberHint) === scOrd)
      ) {
        return obj;
      }
    }
    return null;
  };

  app.get('/api/projects/:slug/custom-motion-html/:sceneId', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }
      const rawSceneId = String(req.params.sceneId || '').trim();
      const safeSceneId = sanitizeCustomMotionSceneToken(rawSceneId);
      if (!safeSceneId) {
        res.status(400).json({ error: 'Geçersiz sahne kimliği (path traversal engellendi).' });
        return;
      }

      const projectDir = resolveSafePathWithin(PROJECTS_ROOT, rawSlug);
      if (!projectDir || !fs.existsSync(projectDir)) {
        res.status(404).json({ ok: false, error: `Proje klasörü bulunamadı: ${rawSlug}` });
        return;
      }

      let matchedScene: Record<string, unknown> | null = null;
      const timelinePath = resolveSafePathWithin(projectDir, 'timeline.json');
      if (timelinePath && fs.existsSync(timelinePath)) {
        try {
          const parsed = (await readJsonWithRetry<any>(timelinePath)) as { scenes?: unknown[] };
          if (Array.isArray(parsed.scenes)) {
            matchedScene = findSceneInTimeline(parsed.scenes, rawSceneId, safeSceneId);
          }
        } catch {
          matchedScene = null;
        }
      }

      const ms =
        matchedScene?.motionSpec && typeof matchedScene.motionSpec === 'object'
          ? (matchedScene.motionSpec as Record<string, unknown>)
          : null;

      const candidateRelPaths: string[] = [];
      const pushCand = (p: unknown) => {
        if (typeof p === 'string' && p.trim()) candidateRelPaths.push(p.trim());
      };

      pushCand(typeof req.query.customHtmlPath === 'string' ? req.query.customHtmlPath : '');
      pushCand(ms?.customHtmlPath);
      pushCand(`media/motion/custom_${safeSceneId}.html`);
      if (matchedScene?.id) {
        const safeMatchedId = sanitizeCustomMotionSceneToken(String(matchedScene.id));
        if (safeMatchedId) pushCand(`media/motion/custom_${safeMatchedId}.html`);
      }
      if (matchedScene?.orderNumber !== undefined) {
        const ord = Number(matchedScene.orderNumber);
        if (Number.isFinite(ord) && ord > 0) {
          pushCand(`media/motion/custom_${ord}.html`);
          pushCand(`media/motion/custom_scene_${ord}.html`);
        }
      }

      const checked = new Set<string>();
      for (const rawRel of candidateRelPaths) {
        const resolved = resolveSafeCustomMotionRelPath(projectDir, rawRel);
        if (!resolved || checked.has(resolved.relativePath)) continue;
        checked.add(resolved.relativePath);
        if (fs.existsSync(resolved.absPath)) {
          const html = await fsp.readFile(resolved.absPath, 'utf-8');
          res.json({
            ok: true,
            projectSlug: rawSlug,
            sceneId: rawSceneId,
            filename: path.basename(resolved.absPath),
            relativePath: resolved.relativePath,
            html,
            source: 'file',
            found: true,
          });
          return;
        }
      }

      // v4.0-D: legacy-layout discovery — media/motion/*<sceneId>*.html, motion/*.html, custom_html/*.html
      {
        const idTokens = Array.from(
          new Set(
            [
              safeSceneId,
              matchedScene?.id ? sanitizeCustomMotionSceneToken(String(matchedScene.id)) : null,
              matchedScene?.orderNumber !== undefined ? String(Number(matchedScene.orderNumber)) : null,
            ].filter((t): t is string => Boolean(t && t !== 'NaN'))
          )
        );
        for (const sub of ['media/motion', 'motion', 'custom_html']) {
          const dirAbs = resolveSafePathWithin(projectDir, sub);
          if (!dirAbs || !fs.existsSync(dirAbs)) continue;
          let names: string[] = [];
          try {
            names = (await fsp.readdir(dirAbs)).filter((n) => n.toLowerCase().endsWith('.html'));
          } catch {
            continue;
          }
          const hit = names.find((n) => {
            const stem = n.replace(/\.html$/i, '');
            return idTokens.some((tok) => {
              const re = new RegExp(`(^|[^0-9a-zA-Z])${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^0-9a-zA-Z])`);
              return re.test(stem) && (/custom/i.test(stem) || sub === 'custom_html');
            });
          });
          if (hit) {
            const absHit = path.join(dirAbs, hit);
            const html = await fsp.readFile(absHit, 'utf-8');
            res.json({
              ok: true,
              found: true,
              projectSlug: rawSlug,
              sceneId: rawSceneId,
              filename: hit,
              relativePath: `${sub}/${hit}`,
              html,
              source: 'file',
            });
            return;
          }
        }
      }

      if (ms && typeof ms.inlineHtml === 'string' && ms.inlineHtml.trim()) {
        res.json({
          ok: true,
          projectSlug: rawSlug,
          sceneId: rawSceneId,
          filename: `custom_${safeSceneId}.html`,
          relativePath: `media/motion/custom_${safeSceneId}.html`,
          html: ms.inlineHtml,
          source: 'inline',
          found: true,
        });
        return;
      }

      // Never hang / error: fast, explicit "not found" the UI can render
      res.json({
        ok: true,
        found: false,
        html: '',
        projectSlug: rawSlug,
        sceneId: rawSceneId,
        filename: '',
        relativePath: '',
        source: 'none',
        error: 'Bu sahne için kayıtlı özel HTML dosyası veya inlineHtml bulunamadı.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Özel animasyon HTML dosyası okunamadı.';
      console.error('[GET /api/projects/:slug/custom-motion-html/:sceneId] error:', msg);
      res.status(500).json({ error: msg });
    }
  });

  app.put('/api/projects/:slug/custom-motion-html/:sceneId', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }
      const rawSceneId = String(req.params.sceneId || '').trim();
      const safeSceneId = sanitizeCustomMotionSceneToken(rawSceneId);
      if (!safeSceneId) {
        res.status(400).json({ error: 'Geçersiz sahne kimliği (path traversal engellendi).' });
        return;
      }

      const body = (req.body || {}) as {
        html?: string;
        orderNumber?: number;
        customHtmlPath?: string;
      };
      const htmlContent = typeof body.html === 'string' ? body.html.trim() : '';
      if (!htmlContent) {
        res.status(400).json({ error: 'Kaydedilecek özel HTML içeriği boş olamaz.' });
        return;
      }
      if (Buffer.byteLength(htmlContent, 'utf-8') > 5 * 1024 * 1024) {
        res.status(413).json({ error: 'Özel HTML dosyası 5 MB sınırını aşıyor.' });
        return;
      }

      const { projectDir } = await ensureProjectStructure(rawSlug);
      const timelinePath = resolveSafePathWithin(projectDir, 'timeline.json');
      let diskTimeline: Record<string, unknown> | null = null;
      let matchedScene: Record<string, unknown> | null = null;
      if (timelinePath && fs.existsSync(timelinePath)) {
        try {
          diskTimeline = (await readJsonWithRetry<any>(timelinePath)) as Record<string, unknown>;
          if (Array.isArray(diskTimeline.scenes)) {
            matchedScene = findSceneInTimeline(
              diskTimeline.scenes,
              rawSceneId,
              safeSceneId,
              typeof body.orderNumber === 'number' ? body.orderNumber : undefined
            );
          }
        } catch {
          diskTimeline = null;
        }
      }

      const existingMs =
        matchedScene?.motionSpec && typeof matchedScene.motionSpec === 'object'
          ? (matchedScene.motionSpec as Record<string, unknown>)
          : null;

      const resolvedTarget =
        resolveSafeCustomMotionRelPath(projectDir, body.customHtmlPath) ||
        resolveSafeCustomMotionRelPath(projectDir, existingMs?.customHtmlPath) ||
        resolveSafeCustomMotionRelPath(projectDir, `media/motion/custom_${safeSceneId}.html`);

      if (!resolvedTarget) {
        res.status(403).json({ error: 'Güvenli olmayan hedef HTML yolu (path traversal engellendi).' });
        return;
      }

      await fsp.mkdir(path.dirname(resolvedTarget.absPath), { recursive: true });
      await fsp.writeFile(resolvedTarget.absPath, sanitizeCustomMotionHtml(htmlContent), 'utf-8');

      let timelineUpdated = false;
      if (timelinePath && diskTimeline && matchedScene) {
        const nextMotionSpec: Record<string, unknown> = {
          ...(existingMs || {}),
          template: 'custom_html',
          customHtmlPath: resolvedTarget.relativePath,
        };
        delete nextMotionSpec.inlineHtml;
        matchedScene.motionSpec = nextMotionSpec;
        await writeJsonFileAtomic(timelinePath, diskTimeline);
        timelineUpdated = true;
      }

      res.json({
        ok: true,
        projectSlug: rawSlug,
        sceneId: rawSceneId,
        filename: path.basename(resolvedTarget.absPath),
        relativePath: resolvedTarget.relativePath,
        timelineUpdated,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Özel animasyon HTML dosyası güncellenemedi.';
      console.error('[PUT /api/projects/:slug/custom-motion-html/:sceneId] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  // ---------------------------------------------------------------------------
  // Paket 3C: Vision Koordinatlı İnteraktif Fotoğraf Odaklama (annotated_photo)
  // ---------------------------------------------------------------------------
  const IMAGE_EXT_MIME_MAP: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
  };

  const resolveProjectImageAbsPath = (projectDir: string, rawPath: unknown): string | null => {
    const val = String(rawPath || '').trim();
    if (!val || val.startsWith('data:') || /^https?:\/\//i.test(val)) return null;
    const cleaned = val.replace(/\\/g, '/').replace(/^\/+/, '');
    const candidates = cleaned.startsWith('media/')
      ? [cleaned]
      : [cleaned, `media/${cleaned}`];
    for (const rel of candidates) {
      const abs = resolveSafePathWithin(projectDir, rel);
      if (abs && fs.existsSync(abs)) {
        try {
          if (fs.statSync(abs).isFile()) return abs;
        } catch {
          // ignore
        }
      }
    }
    return null;
  };

  const loadLocalImageForVision = async (
    absPath: string
  ): Promise<{ mimeType: string; data: string } | null> => {
    if (!absPath || !fs.existsSync(absPath)) return null;
    try {
      const stat = await fsp.stat(absPath);
      if (!stat.isFile() || stat.size <= 0) return null;
      const ext = path.extname(absPath).toLowerCase();
      const mimeType = IMAGE_EXT_MIME_MAP[ext] || 'image/jpeg';

      // Fast path for moderately sized images (< 1.8 MB): send crisp original directly
      if (stat.size <= 1_800_000) {
        const buf = await fsp.readFile(absPath);
        return { mimeType, data: buf.toString('base64') };
      }

      // Larger 2K/4K images: downscale cleanly to <= 1280px JPEG so Vision localization stays sharp & fast
      const resizedBuf = await new Promise<Buffer | null>((resolve) => {
        const chunks: Buffer[] = [];
        let settled = false;
        const done = (v: Buffer | null) => {
          if (settled) return;
          settled = true;
          resolve(v);
        };
        let ff: ChildProcess;
        try {
          ff = spawn(
            'ffmpeg',
            [
              '-y',
              '-hide_banner',
              '-loglevel',
              'error',
              '-i',
              absPath,
              '-vf',
              "scale='min(1280,iw)':-2",
              '-frames:v',
              '1',
              '-q:v',
              '3',
              '-f',
              'image2pipe',
              '-vcodec',
              'mjpeg',
              'pipe:1',
            ],
            { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
          );
        } catch {
          done(null);
          return;
        }
        const timer = setTimeout(() => {
          try {
            ff.kill('SIGKILL');
          } catch {
            // ignore
          }
          done(null);
        }, 10_000);
        ff.stdout?.on('data', (c: Buffer) => chunks.push(c));
        ff.on('error', () => {
          clearTimeout(timer);
          done(null);
        });
        ff.on('close', (code) => {
          clearTimeout(timer);
          const out = Buffer.concat(chunks);
          done(code === 0 && out.length > 500 ? out : null);
        });
      });

      if (resizedBuf) {
        return { mimeType: 'image/jpeg', data: resizedBuf.toString('base64') };
      }
      if (stat.size <= 8_000_000) {
        const buf = await fsp.readFile(absPath);
        return { mimeType, data: buf.toString('base64') };
      }
      return null;
    } catch {
      return null;
    }
  };

  app.post('/api/motion/ground-callouts', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        projectSlug?: string;
        sceneId?: string | number;
        imagePath?: string;
        imageDataUri?: string;
        narration?: string;
        matchedExcerpt?: string;
        title?: string;
        era?: string;
        existingCallouts?: Array<{ label?: string; detail?: string }>;
        model?: string;
      };

      const keyPool = resolveGeminiKeyPool(req);
      const llmConfig = resolveLlmConfigFromRequest(req);
      const requestedModel = String(body.model || 'gemini-4-hydrogen').trim() || 'gemini-4-hydrogen';

      if (!hasActiveLlmBackend(keyPool, llmConfig)) {
        res.status(400).json({
          error:
            'Vision koordinat tespiti için aktif bir Gemini API anahtarı veya Colab/Özel LLM bağlantısı gerekli.',
        });
        return;
      }

      let imagePayload: { mimeType: string; data: string } | null = null;
      const rawDataUri = String(body.imageDataUri || '').trim();
      if (rawDataUri.startsWith('data:image/') && rawDataUri.includes(';base64,')) {
        const m = rawDataUri.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
        if (m?.[1] && m?.[2]) {
          imagePayload = { mimeType: m[1], data: m[2] };
        }
      }

      if (!imagePayload) {
        const rawSlug = String(body.projectSlug || '').trim();
        const rawImgPath = String(body.imagePath || '').trim();
        if (!rawSlug || !isValidProjectSlug(rawSlug)) {
          res.status(400).json({ error: 'Geçerli bir projectSlug ve görsel yolu (imagePath) gereklidir.' });
          return;
        }
        if (!rawImgPath) {
          res.status(400).json({
            error: 'Önce bu sahneye bir arka plan fotoğrafı atayın (Vision görseli bulamadı).',
          });
          return;
        }
        const { projectDir } = await ensureProjectStructure(rawSlug);
        const absImgPath = resolveProjectImageAbsPath(projectDir, rawImgPath);
        if (!absImgPath) {
          res.status(404).json({
            error: `Fotoğraf dosyası proje klasöründe bulunamadı: ${rawImgPath}`,
          });
          return;
        }
        imagePayload = await loadLocalImageForVision(absImgPath);
      }

      if (!imagePayload) {
        res.status(400).json({ error: 'Görsel Vision analizi için okunamadı.' });
        return;
      }

      const narrationText = String(body.narration || body.matchedExcerpt || body.title || '').trim();
      const llmInvoker = createDefaultCuratorLlmInvoker({
        keyPool,
        requestedModel,
        llmConfig,
        prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
        allowVisionGeminiFallback: true,
      });

      const result = await groundAnnotatedPhotoCallouts({
        imageBase64: imagePayload.data,
        imageMimeType: imagePayload.mimeType,
        narration: narrationText,
        title: String(body.title || '').trim(),
        era: String(body.era || '').trim(),
        existingCallouts: Array.isArray(body.existingCallouts) ? body.existingCallouts : undefined,
        llmInvoker,
        sceneLabel: String(body.sceneId || 'manual'),
      });

      if (!result.visionGrounded || result.callouts.length === 0) {
        res.status(422).json({
          error: result.reason || 'Vision modeli bu fotoğrafta geçerli odak noktası döndüremedi.',
          modelUsed: result.modelUsed,
        });
        return;
      }

      res.json({
        ok: true,
        callouts: result.callouts,
        guideEnabled: result.guideEnabled,
        visionGrounded: true,
        modelUsed: result.modelUsed,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Vision koordinat tespiti başarısız oldu.';
      console.error('[POST /api/motion/ground-callouts] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  app.post('/api/projects/:slug/render-motion', async (req: Request, res: Response) => {
    // Allow up to 30+ minutes for large batch motion graphic renders
    req.setTimeout(1_850_000);
    res.setTimeout(1_850_000);
    let isolatedTmpDir: string | null = null;
    const reqAbortCtrl = new AbortController();
    const onResponseClose = () => {
      if (!res.writableEnded) {
        reqAbortCtrl.abort();
      }
    };
    res.on('close', onResponseClose);

    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }

      const body = (req.body || {}) as {
        timeline?: Record<string, unknown>;
        sceneId?: string | number;
        force?: boolean;
      };

      const { projectDir } = await ensureProjectStructure(rawSlug);
      const timelinePath = resolveSafePathWithin(projectDir, 'timeline.json');
      if (!timelinePath) {
        res.status(403).json({ error: 'Güvenli olmayan timeline.json yolu.' });
        return;
      }

      const sceneIdStr =
        body.sceneId !== undefined && body.sceneId !== null ? String(body.sceneId).trim() : '';

      // 1) Safely read/write timeline.json under per-slug mutex so 3+ parallel workers never race
      let snapshotTimelineObj: Record<string, unknown>;
      try {
        snapshotTimelineObj = await withProjectTimelineLock(rawSlug, async () => {
          if (body.timeline !== undefined) {
            if (!body.timeline || typeof body.timeline !== 'object' || Array.isArray(body.timeline)) {
              throw Object.assign(new Error('Geçerli bir timeline JSON nesnesi gönderilmelidir.'), {
                httpStatus: 400,
              });
            }
            const timelineToRender = JSON.parse(JSON.stringify(body.timeline)) as Record<string, unknown>;
            if (Array.isArray(timelineToRender.scenes)) {
              for (let idx = 0; idx < timelineToRender.scenes.length; idx++) {
                const sc = timelineToRender.scenes[idx] as Record<string, unknown> | null;
                if (!sc || typeof sc !== 'object') continue;
                const ms = sc.motionSpec as Record<string, unknown> | undefined;
                if (ms && typeof ms === 'object' && typeof ms.inlineHtml === 'string' && ms.inlineHtml.trim()) {
                  const rawToken = String(sc.id ?? sc.orderNumber ?? idx + 1).trim();
                  const safeId =
                    rawToken
                      .replace(/[^a-zA-Z0-9_-]+/g, '_')
                      .replace(/^_+|_+$/g, '')
                      .slice(0, 48) || `scene_${idx + 1}`;
                  const htmlFilename = `custom_${safeId}.html`;
                  const htmlTarget = resolveSafePathWithin(projectDir, 'media/motion', htmlFilename);
                  if (htmlTarget) {
                    await fsp.writeFile(htmlTarget, sanitizeCustomMotionHtml(ms.inlineHtml), 'utf-8');
                    ms.template = 'custom_html';
                    ms.customHtmlPath = `media/motion/${htmlFilename}`;
                    delete ms.inlineHtml;
                  }
                }
              }
            }
            await writeJsonFileAtomic(timelinePath, timelineToRender);
            return timelineToRender;
          }

          try {
            return await readJsonWithRetry<Record<string, unknown>>(timelinePath);
          } catch {
            throw Object.assign(
              new Error('Proje klasöründe timeline.json bulunamadı; lütfen önce timeline gönderin veya kaydedin.'),
              { httpStatus: 400 }
            );
          }
        });
      } catch (tlErr) {
        const httpStatus = (tlErr as { httpStatus?: number })?.httpStatus;
        if (httpStatus === 400) {
          res.status(400).json({ error: (tlErr as Error).message });
          return;
        }
        throw tlErr;
      }

      try {
        await fsp.access(MOTION_ENGINE_SCRIPT);
      } catch {
        res.status(500).json({
          error: `Motion graphic motoru bulunamadı: ${MOTION_ENGINE_SCRIPT}`,
        });
        return;
      }

      // 2) Create an isolated per-request temp folder (zero collisions across parallel workers!)
      const safeReqToken =
        (sceneIdStr || 'batch')
          .replace(/[^a-zA-Z0-9_-]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 40) || 'scene';
      isolatedTmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), `motion_${safeReqToken}_`));
      const snapshotTimelinePath = path.join(isolatedTmpDir, 'timeline_snapshot.json');
      const resultJsonPath = path.join(isolatedTmpDir, 'render_result.json');

      // Paket 3C: Auto-ground ungrounded annotated_photo scenes via Vision BEFORE render_motion.py
      // Operates on this worker's isolated snapshot copy and records patches to merge under mutex later.
      const visionGroundedPatches = new Map<
        string,
        { callouts: unknown[]; guideEnabled: boolean }
      >();
      try {
        const keyPool = resolveGeminiKeyPool(req);
        const llmConfig = resolveLlmConfigFromRequest(req);
        if (hasActiveLlmBackend(keyPool, llmConfig)) {
          const preScenes = Array.isArray(snapshotTimelineObj.scenes)
            ? (snapshotTimelineObj.scenes as Array<Record<string, unknown>>)
            : [];

          const llmInvoker = createDefaultCuratorLlmInvoker({
            keyPool,
            requestedModel: 'gemini-4-hydrogen',
            llmConfig,
            prioritizeFirstKey: Boolean(req.header('x-gemini-api-key')?.trim()),
            allowVisionGeminiFallback: true,
          });

          for (let i = 0; i < preScenes.length; i++) {
            const sc = preScenes[i];
            if (!sc || sc.mediaType !== 'motion_graphic') continue;
            const orderNumber = Number(sc.orderNumber) || i + 1;
            if (sceneIdStr) {
              const matches =
                String(sc.id || '').trim() === sceneIdStr ||
                String(orderNumber) === sceneIdStr ||
                `scene_${orderNumber}` === sceneIdStr;
              if (!matches) continue;
            }
            const ms = sc.motionSpec as Record<string, unknown> | undefined;
            if (!ms || String(ms.template || '').trim().toLowerCase() !== 'annotated_photo') continue;

            const msData = (
              ms.data && typeof ms.data === 'object' && !Array.isArray(ms.data) ? ms.data : {}
            ) as Record<string, unknown>;
            if (msData.visionGrounded === true) continue;

            const candidateImagePaths = [
              msData.imagePath,
              msData.backgroundImage,
              ms.imagePath,
              ms.backgroundImage,
              typeof sc.filename === 'string' && /\.(?:jpg|jpeg|png|webp)$/i.test(sc.filename)
                ? sc.filename
                : '',
            ];
            let absImgPath: string | null = null;
            for (const cand of candidateImagePaths) {
              absImgPath = resolveProjectImageAbsPath(projectDir, cand);
              if (absImgPath) break;
            }
            if (!absImgPath) continue;

            try {
              const imgPayload = await loadLocalImageForVision(absImgPath);
              if (!imgPayload) continue;
              const narration = String(
                sc.matchedExcerpt || sc.transcriptSnippet || sc.cleanTitle || sc.title || ''
              ).trim();
              const grounded = await groundAnnotatedPhotoCallouts({
                imageBase64: imgPayload.data,
                imageMimeType: imgPayload.mimeType,
                narration,
                title: String(msData.title || sc.cleanTitle || sc.title || '').trim(),
                era: String(msData.badge || sc.era || '').trim(),
                existingCallouts: Array.isArray(msData.callouts)
                  ? (msData.callouts as Array<{ label?: string; detail?: string }>)
                  : undefined,
                llmInvoker,
                sceneLabel: `scene-${orderNumber}`,
              });
              if (grounded.visionGrounded && grounded.callouts.length > 0) {
                msData.callouts = grounded.callouts;
                msData.visionGrounded = true;
                if (typeof msData.guideEnabled !== 'boolean') {
                  msData.guideEnabled = grounded.guideEnabled;
                }
                ms.data = msData;
                visionGroundedPatches.set(String(sc.id || orderNumber), {
                  callouts: grounded.callouts,
                  guideEnabled: Boolean(msData.guideEnabled),
                });
                console.log(
                  `[Vision-Ground] Sahne #${orderNumber} → ${grounded.callouts.length} hedef noktası tespit edildi (guideEnabled=${String(msData.guideEnabled)}, model=${grounded.modelUsed || 'unknown'})`
                );
              }
            } catch (groundErr) {
              console.warn(
                `[Vision-Ground] Sahne #${orderNumber} için Vision koordinat tespiti atlandı (mevcut callout ile devam):`,
                groundErr instanceof Error ? groundErr.message : String(groundErr)
              );
            }
          }
        }
      } catch (preGroundErr) {
        console.warn(
          '[Vision-Ground] Render öncesi otomatik koordinat taraması atlandı:',
          preGroundErr instanceof Error ? preGroundErr.message : String(preGroundErr)
        );
      }

      await fsp.writeFile(
        snapshotTimelinePath,
        JSON.stringify(snapshotTimelineObj, null, 2),
        'utf-8'
      );

      // 3) Run Playwright + FFmpeg completely OUTSIDE the timeline lock -> 3x parallel workers run freely!
      const pyArgs: string[] = [
        '--timeline',
        snapshotTimelinePath,
        '--project-dir',
        projectDir,
        '--no-timeline-write',
        '--result-json',
        resultJsonPath,
      ];
      if (sceneIdStr) {
        pyArgs.push('--scene-id', sceneIdStr);
      }
      if (body.force === true) {
        pyArgs.push('--force');
      }

      const pyResult = await runPythonScript(MOTION_ENGINE_SCRIPT, pyArgs, 1_800_000, {
        signal: reqAbortCtrl.signal,
      });
      if (pyResult.code !== 0) {
        const errDetail = (pyResult.stderr || pyResult.stdout || 'Bilinmeyen render hatası').trim();
        res.status(500).json({
          error: `Animasyon render motoru hata verdi (kod ${pyResult.code}): ${errDetail.slice(-600)}`,
          logs: (pyResult.stdout + '\n' + pyResult.stderr).trim(),
        });
        return;
      }

      // 4) Read isolated worker result and merge ONLY updated scene(s) into live timeline.json under mutex
      let workerRenderedList: Array<{
        id?: string;
        orderNumber: number;
        template: string;
        renderedPath: string;
        videoClips: Array<{ path: string; durationSec?: number }>;
        status: 'ready' | 'pending' | 'error';
      }> = [];
      try {
        const resRaw = await fsp.readFile(resultJsonPath, 'utf-8');
        const parsedRes = JSON.parse(resRaw) as {
          renderedScenes?: typeof workerRenderedList;
        };
        if (Array.isArray(parsedRes.renderedScenes)) {
          workerRenderedList = parsedRes.renderedScenes;
        }
      } catch {
        workerRenderedList = [];
      }

      await withProjectTimelineLock(rawSlug, async () => {
        if (workerRenderedList.length === 0 && visionGroundedPatches.size === 0) return;
        let liveTimeline: { scenes?: Array<Record<string, unknown>> } = {};
        try {
          liveTimeline = (await readJsonWithRetry<any>(timelinePath)) as {
            scenes?: Array<Record<string, unknown>>;
          };
        } catch {
          return;
        }
        const liveScenes = Array.isArray(liveTimeline.scenes) ? liveTimeline.scenes : [];
        let changed = false;

        for (let i = 0; i < liveScenes.length; i++) {
          const sc = liveScenes[i];
          if (!sc || sc.mediaType !== 'motion_graphic') continue;
          const orderNum = Number(sc.orderNumber) || i + 1;
          const scIdStr = String(sc.id || '').trim();

          const visionPatch =
            visionGroundedPatches.get(scIdStr) || visionGroundedPatches.get(String(orderNum));
          if (visionPatch) {
            const ms = (sc.motionSpec && typeof sc.motionSpec === 'object'
              ? sc.motionSpec
              : {}) as Record<string, unknown>;
            const msData = (ms.data && typeof ms.data === 'object'
              ? ms.data
              : {}) as Record<string, unknown>;
            msData.callouts = visionPatch.callouts;
            msData.visionGrounded = true;
            msData.guideEnabled = visionPatch.guideEnabled;
            ms.data = msData;
            sc.motionSpec = ms;
            changed = true;
          }

          const renderedMatch = workerRenderedList.find(
            (r) => (r.id && String(r.id) === scIdStr) || r.orderNumber === orderNum
          );
          if (renderedMatch && renderedMatch.renderedPath) {
            const ms = (sc.motionSpec && typeof sc.motionSpec === 'object'
              ? sc.motionSpec
              : { template: renderedMatch.template }) as Record<string, unknown>;
            ms.renderedPath = renderedMatch.renderedPath;
            sc.motionSpec = ms;
            sc.filename = renderedMatch.renderedPath;
            sc.videoClips = renderedMatch.videoClips;
            sc.status = renderedMatch.status;
            changed = true;
          }
        }

        if (changed) {
          await writeJsonFileAtomic(timelinePath, liveTimeline);
        }
      });

      const renderedScenes = workerRenderedList
        .filter((r) => String(r.renderedPath || '').replace(/\\/g, '/').startsWith('media/'))
        .map((r) => {
          const renderedPath = String(r.renderedPath).replace(/\\/g, '/');
          const relFromMedia = renderedPath.slice('media/'.length);
          const encodedSub = relFromMedia
            .split('/')
            .map((seg) => encodeURIComponent(seg))
            .join('/');
          const previewUrl = `/api/projects/${encodeURIComponent(rawSlug)}/media/${encodedSub}`;
          return {
            ...(r.id ? { id: r.id } : {}),
            orderNumber: r.orderNumber,
            template: String(r.template || 'highlighter_doc'),
            renderedPath,
            previewUrl,
            videoClips:
              Array.isArray(r.videoClips) && r.videoClips.length > 0
                ? r.videoClips
                : [{ path: renderedPath }],
            status: r.status === 'ready' ? ('ready' as const) : r.status === 'error' ? ('error' as const) : ('pending' as const),
          };
        });

      res.json({
        ok: true,
        projectSlug: rawSlug,
        renderedCount: renderedScenes.length,
        renderedScenes,
        logs: pyResult.stdout.trim(),
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || reqAbortCtrl.signal.aborted) {
        if (!res.headersSent) {
          res.status(499).json({ error: 'Animasyon render isteği iptal edildi.' });
        }
        return;
      }
      const msg = err instanceof Error ? err.message : 'Animasyon render işlemi başarısız oldu.';
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/projects/:slug/render-motion', msg, err, {
        projectSlug: String(req.params.slug || '').trim(),
        sceneId: (req.body as { sceneId?: string | number })?.sceneId,
      });
      if (!res.headersSent) {
        res.status(500).json({ error: msg });
      }
    } finally {
      res.off('close', onResponseClose);
      if (isolatedTmpDir) {
        await fsp.rm(isolatedTmpDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  });


  app.get('/api/sfx/list', async (_req: Request, res: Response) => {
    try {
      let entries: fs.Dirent[] = [];
      try {
        entries = await fsp.readdir(SFX_ASSETS_DIR, { withFileTypes: true });
      } catch {
        res.json({ ok: true, files: [] });
        return;
      }

      const files: Array<{ name: string; sizeBytes: number; url: string }> = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!AUDIO_MIME_BY_EXT[ext]) continue;
        const fullPath = resolveSafePathWithin(SFX_ASSETS_DIR, entry.name);
        if (!fullPath) continue;
        try {
          const st = await fsp.stat(fullPath);
          files.push({
            name: entry.name,
            sizeBytes: st.size,
            url: `/api/sfx/file/${encodeURIComponent(entry.name)}`,
          });
        } catch {
          // skip unreadable file
        }
      }

      files.sort((a, b) => a.name.localeCompare(b.name));
      res.json({ ok: true, files });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'SFX listesi okunamadı.';
      console.error('[/api/sfx/list] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  app.get('/api/sfx/file/:name', async (req: Request, res: Response) => {
    try {
      const rawName = String(req.params.name || '').trim();
      if (!rawName || rawName.includes('/') || rawName.includes('\\') || rawName.includes('..') || rawName.includes('\0')) {
        res.status(400).json({ error: 'Geçersiz SFX dosya adı (path traversal engellendi).' });
        return;
      }
      if (!/^[a-zA-Z0-9._-]+\.(wav|mp3|ogg)$/i.test(rawName)) {
        res.status(415).json({ error: 'Desteklenmeyen SFX dosya biçimi.' });
        return;
      }

      const targetPath = resolveSafePathWithin(SFX_ASSETS_DIR, rawName);
      if (!targetPath) {
        res.status(403).json({ error: 'Path traversal engellendi.' });
        return;
      }

      let stat: fs.Stats;
      try {
        stat = await fsp.stat(targetPath);
      } catch {
        res.status(404).json({ error: 'SFX dosyası bulunamadı.' });
        return;
      }
      if (!stat.isFile()) {
        res.status(404).json({ error: 'SFX dosyası bulunamadı.' });
        return;
      }

      const ext = path.extname(targetPath).toLowerCase();
      const mime = AUDIO_MIME_BY_EXT[ext] || 'audio/wav';
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-cache');

      if (req.method === 'HEAD') {
        res.status(200).end();
        return;
      }

      const stream = fs.createReadStream(targetPath);
      stream.on('error', () => {
        if (!res.headersSent) {
          res.status(500).json({ error: 'SFX dosyası okunamadı.' });
        } else {
          res.end();
        }
      });
      res.on('close', () => {
        if (!stream.destroyed) stream.destroy();
      });
      res.status(200);
      stream.pipe(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'SFX dosyası sunulamadı.';
      console.error('[/api/sfx/file/:name] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  app.get('/api/render-script', async (_req: Request, res: Response) => {
    try {
      const source = await fsp.readFile(RENDER_V2_SCRIPT, 'utf-8');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.status(200).send(source);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'render_v2.py okunamadı.';
      console.error('[/api/render-script] error:', msg);
      res.status(404).json({ error: `render_v2.py bulunamadı: ${msg}` });
    }
  });

  // 8. Faz 4B: Final Bridge — AIStudioBot Sync, Original Audio Upload, 1-Click Final Render & Folder Open
  const ALLOWED_AUDIO_UPLOAD_EXTS = new Set([
    '.mp3',
    '.wav',
    '.m4a',
    '.aac',
    '.flac',
    '.ogg',
    '.aif',
    '.aiff',
  ]);
  const AUDIO_EXT_BY_MIME: Record<string, string> = {
    'audio/mpeg': '.mp3',
    'audio/mp3': '.mp3',
    'audio/wav': '.wav',
    'audio/x-wav': '.wav',
    'audio/wave': '.wav',
    'audio/mp4': '.m4a',
    'audio/x-m4a': '.m4a',
    'audio/m4a': '.m4a',
    'audio/aac': '.aac',
    'audio/flac': '.flac',
    'audio/x-flac': '.flac',
    'audio/ogg': '.ogg',
    'audio/aiff': '.aiff',
  };

  interface FinalRenderJobState {
    projectSlug: string;
    status: 'idle' | 'running' | 'done' | 'error';
    startedAt: string | null;
    finishedAt: string | null;
    progressPct: number;
    etaText: string;
    currentStage: string;
    logs: string[];
    outputFile: string | null;
    outputPath: string | null;
    outputSizeBytes: number | null;
    error: string | null;
    exitCode: number | null;
  }

  const MAX_FINAL_RENDER_LOG_LINES = 40;
  const finalRenderJobs = new Map<string, FinalRenderJobState>();

  function getRunningFinalRenderSlug(): string | null {
    for (const [slug, job] of finalRenderJobs.entries()) {
      if (job.status === 'running') return slug;
    }
    return null;
  }

  function buildMediaPreviewUrlForRelPath(projectSlug: string, relPath: string): string | null {
    const clean = String(relPath || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\.?\//, '');
    if (!clean.startsWith('media/')) return null;
    const sub = clean.slice('media/'.length);
    if (!sub) return null;
    const encodedSub = sub
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `/api/projects/${encodeURIComponent(projectSlug)}/media/${encodedSub}`;
  }

  async function findExistingProjectAudioFile(projectDir: string): Promise<string | null> {
    const candidates = ['input.mp3', 'input.wav', 'input.m4a', 'input.flac', 'input.aac', 'input.ogg'];
    for (const name of candidates) {
      const full = resolveSafePathWithin(projectDir, name);
      if (!full) continue;
      try {
        const st = await fsp.stat(full);
        if (st.isFile() && st.size > 0) return name;
      } catch {
        // continue
      }
    }
    // Fallback: detect any other non-empty audio file placed directly in the project folder
    try {
      const entries = await fsp.readdir(projectDir, { withFileTypes: true });
      const audioExts = new Set(['.mp3', '.wav', '.m4a', '.flac', '.aac', '.ogg']);
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!audioExts.has(ext)) continue;
        const full = resolveSafePathWithin(projectDir, entry.name);
        if (!full) continue;
        try {
          const st = await fsp.stat(full);
          if (st.isFile() && st.size > 0) return entry.name;
        } catch {
          // continue
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  async function findExistingFinalRenderOutput(projectDir: string): Promise<{
    outputFile: string;
    outputPath: string;
    outputSizeBytes: number;
  } | null> {
    for (const fname of ['belgesel_1080p.mp4', 'belgesel_1080p.mov']) {
      const full = resolveSafePathWithin(projectDir, fname);
      if (!full) continue;
      try {
        const st = await fsp.stat(full);
        if (st.isFile() && st.size > 0) {
          return {
            outputFile: fname,
            outputPath: path.relative(WORKSPACE_ROOT, full).replace(/\\/g, '/'),
            outputSizeBytes: st.size,
          };
        }
      } catch {
        // continue
      }
    }
    return null;
  }

  async function fileExistsNonEmpty(projectDir: string, relPath: string): Promise<boolean> {
    const clean = String(relPath || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\.?\//, '');
    if (!clean) return false;
    const full = resolveSafePathWithin(projectDir, clean);
    if (!full) return false;
    try {
      const st = await fsp.stat(full);
      return st.isFile() && st.size > 0;
    } catch {
      return false;
    }
  }

  async function findSceneMediaByOrderPrefix(
    projectDir: string,
    subdir: string,
    orderNumber: number,
    allowedExts: Set<string>,
    padDigits: number
  ): Promise<string | null> {
    const dirPath = resolveSafePathWithin(projectDir, subdir);
    if (!dirPath) return null;
    try {
      const entries = await fsp.readdir(dirPath, { withFileTypes: true });
      const prefixes = new Set([
        String(orderNumber).padStart(Math.max(2, padDigits), '0'),
        String(orderNumber).padStart(2, '0'),
        String(orderNumber),
      ]);
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!allowedExts.has(ext)) continue;
        const stem = path.basename(entry.name, ext);
        const matchesPrefix = Array.from(prefixes).some(
          (p) => entry.name.startsWith(`${p}_`) || stem === p
        );
        if (!matchesPrefix) continue;
        const full = resolveSafePathWithin(dirPath, entry.name);
        if (!full) continue;
        const st = await fsp.stat(full);
        if (st.isFile() && st.size > 0) {
          return `${subdir}/${entry.name}`.replace(/\\/g, '/');
        }
      }
    } catch {
      // directory might not exist yet
    }
    return null;
  }

  app.get('/api/projects/:slug/load-timeline', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }

      const projectDir = resolveSafePathWithin(PROJECTS_ROOT, rawSlug);
      if (!projectDir) {
        res.status(403).json({ error: 'Güvenli olmayan proje klasör yolu.' });
        return;
      }

      const timelinePath = resolveSafePathWithin(projectDir, 'timeline.json');
      if (!timelinePath) {
        res.status(403).json({ error: 'Güvenli olmayan timeline.json yolu.' });
        return;
      }

      const detectedAudioFile = await findExistingProjectAudioFile(projectDir);
      let rawText: string | null = null;
      try {
        rawText = await fsp.readFile(timelinePath, 'utf-8');
      } catch {
        rawText = null;
      }

      if (rawText === null) {
        res.json({
          ok: true,
          projectSlug: rawSlug,
          exists: false,
          timeline: null,
          syncedScenes: [],
          readyAiImageCount: 0,
          readyAiVideoCount: 0,
          detectedAudioFile,
          audioStreamUrl: detectedAudioFile
            ? `/api/projects/${encodeURIComponent(rawSlug)}/audio`
            : null,
        });
        return;
      }

      const cleanedJson = rawText.replace(/^\uFEFF/, '');
      const timeline = JSON.parse(cleanedJson) as {
        audioFile?: string;
        scenes?: Array<{
          id?: string;
          orderNumber?: number;
          mediaType?: string;
          filename?: string;
          imagePath?: string;
          status?: string;
          videoClips?: Array<{ path: string; trimStartSec?: number; durationSec?: number; speed?: number }>;
          motionSpec?: { template?: string; renderedPath?: string; customHtmlPath?: string; data?: Record<string, unknown> };
        }>;
      };

      const scenesList = Array.isArray(timeline.scenes) ? timeline.scenes : [];
      const maxOrder = scenesList.reduce(
        (m, sc, idx) => Math.max(m, Number(sc?.orderNumber) || idx + 1),
        1
      );
      const padDigits = Math.max(2, String(maxOrder).length);
      const imageExts = new Set(['.jpg', '.jpeg', '.png', '.webp']);
      const videoExts = new Set(['.mp4', '.mov', '.webm']);

      const syncedScenes: Array<{
        id?: string;
        orderNumber: number;
        mediaType: string;
        filename: string;
        imagePath?: string;
        motionBackdropImagePath?: string;
        videoClips?: Array<{ path: string; trimStartSec?: number; durationSec?: number; speed?: number }>;
        previewUrl: string | null;
        clipPreviewUrls: string[];
        existsOnDisk: boolean;
        status: 'ready' | 'pending' | 'error';
      }> = [];

      let readyAiImageCount = 0;
      let readyAiVideoCount = 0;

      for (let i = 0; i < scenesList.length; i++) {
        const sc = scenesList[i];
        if (!sc || typeof sc !== 'object') continue;
        const orderNumber = Number(sc.orderNumber) || i + 1;
        const mediaType = String(sc.mediaType || 'ai_image').trim().toLowerCase();

        let resolvedFilename = String(sc.imagePath || sc.filename || '')
          .trim()
          .replace(/\\/g, '/');
        let resolvedClips = Array.isArray(sc.videoClips)
          ? sc.videoClips
              .filter((c) => c && typeof c.path === 'string' && c.path.trim().length > 0)
              .map((c) => ({ ...c, path: c.path.trim().replace(/\\/g, '/') }))
          : [];
        let existsOnDisk = false;
        let motionBackdropImagePath: string | undefined;

        if (mediaType === 'ai_video') {
          const clipCandidate = resolvedClips[0]?.path || resolvedFilename;
          if (clipCandidate && (await fileExistsNonEmpty(projectDir, clipCandidate))) {
            existsOnDisk = true;
            resolvedFilename = clipCandidate;
            if (resolvedClips.length === 0) {
              resolvedClips = [{ path: clipCandidate, trimStartSec: 0, speed: 1.0 }];
            }
          } else {
            const byPrefix = await findSceneMediaByOrderPrefix(
              projectDir,
              'media/ai_video',
              orderNumber,
              videoExts,
              padDigits
            );
            if (byPrefix) {
              existsOnDisk = true;
              resolvedFilename = byPrefix;
              resolvedClips = [{ path: byPrefix, trimStartSec: 0, speed: 1.0 }];
            }
          }
          if (existsOnDisk) readyAiVideoCount += 1;
        } else if (mediaType === 'ai_image') {
          const candidates = [sc.imagePath, sc.filename]
            .map((v) => String(v || '').trim().replace(/\\/g, '/'))
            .filter(Boolean);
          for (const cand of candidates) {
            const withPrefix = cand.includes('/') ? cand : `media/images/${cand}`;
            if (await fileExistsNonEmpty(projectDir, cand)) {
              existsOnDisk = true;
              resolvedFilename = cand;
              break;
            }
            if (withPrefix !== cand && (await fileExistsNonEmpty(projectDir, withPrefix))) {
              existsOnDisk = true;
              resolvedFilename = withPrefix;
              break;
            }
          }
          if (!existsOnDisk) {
            const byPrefix = await findSceneMediaByOrderPrefix(
              projectDir,
              'media/images',
              orderNumber,
              imageExts,
              padDigits
            );
            if (byPrefix) {
              existsOnDisk = true;
              resolvedFilename = byPrefix;
            }
          }
          if (existsOnDisk) readyAiImageCount += 1;
        } else if (mediaType === 'motion_graphic') {
          const mr = String(sc.motionSpec?.renderedPath || sc.filename || '')
            .trim()
            .replace(/\\/g, '/');
          if (mr && (await fileExistsNonEmpty(projectDir, mr))) {
            existsOnDisk = true;
            resolvedFilename = mr;
            if (resolvedClips.length === 0) {
              resolvedClips = [{ path: mr }];
            }
          }
          // Check AIStudioBot / archive backdrop image for motion_graphic scenes
          const msData =
            sc.motionSpec?.data && typeof sc.motionSpec.data === 'object'
              ? (sc.motionSpec.data as Record<string, unknown>)
              : {};
          const explicitBackdrop = String(msData.imagePath || msData.backgroundImage || '')
            .trim()
            .replace(/\\/g, '/');
          if (explicitBackdrop && (await fileExistsNonEmpty(projectDir, explicitBackdrop))) {
            motionBackdropImagePath = explicitBackdrop;
            readyAiImageCount += 1;
          } else if (msData.needsAiBackdrop === true) {
            const byPrefix = await findSceneMediaByOrderPrefix(
              projectDir,
              'media/images',
              orderNumber,
              imageExts,
              padDigits
            );
            if (byPrefix) {
              motionBackdropImagePath = byPrefix;
              readyAiImageCount += 1;
            }
          }
        } else if (mediaType === 'stock_video') {
          const validClips: typeof resolvedClips = [];
          for (const c of resolvedClips) {
            if (await fileExistsNonEmpty(projectDir, c.path)) {
              validClips.push(c);
            }
          }
          if (validClips.length > 0) {
            existsOnDisk = true;
            resolvedClips = validClips;
            resolvedFilename = validClips[0].path;
          } else if (resolvedFilename && (await fileExistsNonEmpty(projectDir, resolvedFilename))) {
            existsOnDisk = true;
            resolvedClips = [{ path: resolvedFilename }];
          }
        } else if (mediaType === 'stock_image') {
          if (resolvedFilename && (await fileExistsNonEmpty(projectDir, resolvedFilename))) {
            existsOnDisk = true;
          }
        }

        const previewUrl = existsOnDisk
          ? buildMediaPreviewUrlForRelPath(projectDir ? rawSlug : '', resolvedFilename)
          : null;
        const clipPreviewUrls = existsOnDisk
          ? resolvedClips
              .map((c) => buildMediaPreviewUrlForRelPath(rawSlug, c.path))
              .filter((u): u is string => Boolean(u))
          : [];

        syncedScenes.push({
          ...(sc.id ? { id: String(sc.id) } : {}),
          orderNumber,
          mediaType,
          filename: resolvedFilename,
          ...(mediaType === 'ai_image' && existsOnDisk ? { imagePath: resolvedFilename } : {}),
          ...(motionBackdropImagePath ? { motionBackdropImagePath } : {}),
          ...(resolvedClips.length > 0 ? { videoClips: resolvedClips } : {}),
          previewUrl,
          clipPreviewUrls,
          existsOnDisk,
          status: existsOnDisk ? 'ready' : sc.status === 'error' ? 'error' : 'pending',
        });
      }

      let resolvedAudioFile = detectedAudioFile;
      if (timeline.audioFile && typeof timeline.audioFile === 'string') {
        const tlAudioBase = path.basename(timeline.audioFile.trim());
        if (tlAudioBase && (await fileExistsNonEmpty(projectDir, tlAudioBase))) {
          resolvedAudioFile = tlAudioBase;
        }
      }

      res.json({
        ok: true,
        projectSlug: rawSlug,
        exists: true,
        timeline,
        syncedScenes,
        readyAiImageCount,
        readyAiVideoCount,
        detectedAudioFile: resolvedAudioFile,
        audioStreamUrl: resolvedAudioFile
          ? `/api/projects/${encodeURIComponent(rawSlug)}/audio`
          : null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'timeline.json okunamadı.';
      res.locals.__studioLogged = true;
      studioLogger.error('GET /api/projects/:slug/load-timeline', msg, err, {
        projectSlug: String(req.params.slug || '').trim(),
      });
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/projects/:slug/audio', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }

      const projectDir = resolveSafePathWithin(PROJECTS_ROOT, rawSlug);
      if (!projectDir) {
        res.status(403).json({ error: 'Güvenli olmayan proje klasör yolu.' });
        return;
      }

      const AUDIO_MIME_BY_EXT: Record<string, string> = {
        '.mp3': 'audio/mpeg',
        '.wav': 'audio/wav',
        '.m4a': 'audio/mp4',
        '.aac': 'audio/aac',
        '.ogg': 'audio/ogg',
        '.opus': 'audio/opus',
        '.flac': 'audio/flac',
      };

      let targetFilename: string | null = null;
      const requestedFile = typeof req.query.file === 'string' ? path.basename(req.query.file.trim()) : '';
      if (requestedFile && (await fileExistsNonEmpty(projectDir, requestedFile))) {
        const ext = path.extname(requestedFile).toLowerCase();
        if (AUDIO_MIME_BY_EXT[ext]) {
          targetFilename = requestedFile;
        }
      }

      if (!targetFilename) {
        const timelinePath = resolveSafePathWithin(projectDir, 'timeline.json');
        if (timelinePath) {
          try {
            const parsed = JSON.parse((await fsp.readFile(timelinePath, 'utf-8')).replace(/^\uFEFF/, '')) as {
              audioFile?: string;
            };
            if (typeof parsed.audioFile === 'string' && parsed.audioFile.trim()) {
              const cand = path.basename(parsed.audioFile.trim());
              if (cand && AUDIO_MIME_BY_EXT[path.extname(cand).toLowerCase()] && (await fileExistsNonEmpty(projectDir, cand))) {
                targetFilename = cand;
              }
            }
          } catch {
            // ignore missing/malformed timeline.json
          }
        }
      }

      if (!targetFilename) {
        targetFilename = await findExistingProjectAudioFile(projectDir);
      }

      const isProbe =
        String(req.query.probe || '').trim() === '1' ||
        String(req.query.probe || '').trim().toLowerCase() === 'true';

      if (!targetFilename) {
        if (isProbe) {
          res.status(200).json({ exists: false, filename: null, sizeBytes: 0 });
          return;
        }
        res.status(404).json({ error: 'Proje klasöründe ses dosyası bulunamadı.' });
        return;
      }

      const targetPath = resolveSafePathWithin(projectDir, targetFilename);
      if (!targetPath) {
        res.status(403).json({ error: 'Path traversal engellendi.' });
        return;
      }

      const ext = path.extname(targetPath).toLowerCase();
      const mimeType = AUDIO_MIME_BY_EXT[ext] || 'application/octet-stream';
      const stat = await fsp.stat(targetPath);
      if (!stat.isFile() || stat.size <= 0) {
        if (isProbe) {
          res.status(200).json({ exists: false, filename: null, sizeBytes: 0 });
          return;
        }
        res.status(404).json({ error: 'Ses dosyası bulunamadı.' });
        return;
      }

      if (isProbe) {
        res.setHeader('Cache-Control', 'no-cache');
        res.status(200).json({
          exists: true,
          filename: targetFilename,
          sizeBytes: stat.size,
        });
        return;
      }

      const fileSize = stat.size;
      const rangeHeader = req.headers.range;

      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'no-cache');

      const pipeSafeStream = (opts?: { start: number; end: number }) => {
        const stream = opts ? fs.createReadStream(targetPath, opts) : fs.createReadStream(targetPath);
        stream.on('error', () => {
          if (!res.headersSent) {
            res.status(500).end();
          } else {
            res.end();
          }
        });
        req.on('close', () => {
          stream.destroy();
        });
        stream.pipe(res);
      };

      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (!match) {
          res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
          return;
        }
        const start = match[1] ? parseInt(match[1], 10) : Math.max(0, fileSize - parseInt(match[2] || '0', 10));
        const end = match[2] ? Math.min(fileSize - 1, parseInt(match[2], 10)) : fileSize - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= fileSize) {
          res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
        res.setHeader('Content-Length', String(end - start + 1));
        pipeSafeStream({ start, end });
        return;
      }

      res.status(200);
      res.setHeader('Content-Length', String(fileSize));
      pipeSafeStream();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ses dosyası okunamadı.';
      if (!res.headersSent) {
        res.status(500).json({ error: msg });
      }
    }
  });


  app.post(
    '/api/projects/:slug/save-audio',
    express.raw({ type: '*/*', limit: '250mb' }),
    async (req: Request, res: Response) => {
      try {
        const rawSlug = String(req.params.slug || '').trim();
        if (!isValidProjectSlug(rawSlug)) {
          res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
          return;
        }

        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          res.status(400).json({ error: 'Boş ses verisi gönderildi.' });
          return;
        }

        const headerNameRaw = String(
          req.header('x-audio-filename') || req.query.filename || ''
        ).trim();
        let decodedName = headerNameRaw;
        try {
          decodedName = decodeURIComponent(headerNameRaw);
        } catch {
          // keep raw
        }

        const contentType = String(req.header('content-type') || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        const extFromName = path.extname(decodedName).toLowerCase();
        const extFromMime = AUDIO_EXT_BY_MIME[contentType] || '';
        const chosenExt = ALLOWED_AUDIO_UPLOAD_EXTS.has(extFromName)
          ? extFromName
          : ALLOWED_AUDIO_UPLOAD_EXTS.has(extFromMime)
            ? extFromMime
            : '.mp3';

        const { projectDir } = await ensureProjectStructure(rawSlug);
        const audioFilename = `input${chosenExt}`;
        const targetPath = resolveSafePathWithin(projectDir, audioFilename);
        if (!targetPath) {
          res.status(403).json({ error: 'Güvenli olmayan hedef ses dosyası yolu.' });
          return;
        }

        await fsp.writeFile(targetPath, req.body);

        res.json({
          ok: true,
          projectSlug: rawSlug,
          audioFilename,
          sizeBytes: req.body.length,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Ses dosyası kaydedilemedi.';
        console.error('[/api/projects/:slug/save-audio] error:', msg);
        res.status(500).json({ error: msg });
      }
    }
  );

  // Upload a user-selected local video/image directly into projects/<slug>/media/stock/ or media/images/
  app.post(
    '/api/projects/:slug/upload-scene-media',
    express.raw({ type: '*/*', limit: '150mb' }),
    async (req: Request, res: Response) => {
      try {
        const rawSlug = String(req.params.slug || '').trim();
        if (!isValidProjectSlug(rawSlug)) {
          res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
          return;
        }
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          res.status(400).json({ error: 'Boş medya dosyası gönderildi.' });
          return;
        }

        const rawName = String(
          req.header('x-media-filename') || req.query.filename || ''
        ).trim();
        let decodedName = rawName;
        try {
          decodedName = decodeURIComponent(rawName);
        } catch {
          // keep raw
        }

        const rawKind = String(
          req.header('x-media-kind') || req.query.mediaKind || ''
        )
          .trim()
          .toLowerCase();
        const extFromName = path.extname(decodedName).toLowerCase();
        const ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm']);
        const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

        let mediaKind: StockMediaKind;
        let chosenExt: string;
        if (rawKind === 'video' || (!rawKind && ALLOWED_VIDEO_EXTS.has(extFromName))) {
          mediaKind = 'video';
          if (!ALLOWED_VIDEO_EXTS.has(extFromName)) {
            res.status(400).json({
              error: 'Desteklenmeyen video formatı. Lütfen .mp4, .mov veya .webm dosyası seçin.',
            });
            return;
          }
          chosenExt = extFromName;
        } else {
          mediaKind = 'image';
          if (!ALLOWED_IMAGE_EXTS.has(extFromName)) {
            res.status(400).json({
              error: 'Desteklenmeyen resim formatı. Lütfen .jpg, .jpeg, .png veya .webp dosyası seçin.',
            });
            return;
          }
          chosenExt = extFromName;
        }

        const orderNumRaw = Number(
          req.header('x-scene-order') || req.query.sceneOrderNumber || 0
        );
        const orderPrefix =
          Number.isFinite(orderNumRaw) && orderNumRaw > 0
            ? String(Math.floor(orderNumRaw)).padStart(2, '0')
            : '00';
        const rawSuffix = String(
          req.header('x-clip-suffix') || req.query.suffix || ''
        )
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '')
          .slice(0, 4);
        const stemClean = path
          .basename(decodedName, extFromName)
          .replace(/[^a-zA-Z0-9_-]+/g, '_')
          .replace(/_+/g, '_')
          .replace(/^_|_$/g, '')
          .slice(0, 32);
        const uniqueToken = Date.now().toString(36).slice(-4);
        const targetSubdir = mediaKind === 'video' ? 'media/stock' : 'media/images';
        const safeFilename =
          mediaKind === 'video'
            ? `${orderPrefix}_upload_${stemClean || 'clip'}${rawSuffix ? `_${rawSuffix}` : ''}_${uniqueToken}${chosenExt}`
            : `${orderPrefix}_upload_${stemClean || 'image'}_${uniqueToken}${chosenExt}`;

        const { projectDir } = await ensureProjectStructure(rawSlug);
        const relPath = `${targetSubdir}/${safeFilename}`;
        const targetPath = resolveSafePathWithin(projectDir, relPath);
        if (!targetPath) {
          res.status(403).json({ error: 'Güvenli olmayan hedef medya yolu.' });
          return;
        }

        await fsp.mkdir(path.dirname(targetPath), { recursive: true });
        await fsp.writeFile(targetPath, req.body);

        let durationSec: number | undefined;
        if (mediaKind === 'video') {
          try {
            const probed = await new Promise<number | undefined>((resolve) => {
              const cp = spawn(
                'ffprobe',
                [
                  '-v',
                  'error',
                  '-show_entries',
                  'format=duration',
                  '-of',
                  'default=noprint_wrappers=1:nokey=1',
                  targetPath,
                ],
                { windowsHide: true }
              );
              let out = '';
              cp.stdout?.on('data', (c: Buffer) => {
                out += c.toString('utf-8');
              });
              const t = setTimeout(() => {
                try {
                  cp.kill();
                } catch {
                  // ignore
                }
                resolve(undefined);
              }, 8000);
              cp.on('close', () => {
                clearTimeout(t);
                const val = Number(out.trim());
                resolve(Number.isFinite(val) && val > 0 ? Number(val.toFixed(2)) : undefined);
              });
              cp.on('error', () => {
                clearTimeout(t);
                resolve(undefined);
              });
            });
            durationSec = probed;
          } catch {
            // non-fatal
          }
        }

        const relFromMedia = relPath.slice('media/'.length);
        const encodedSub = relFromMedia
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/');
        const previewUrl = `/api/projects/${encodeURIComponent(rawSlug)}/media/${encodedSub}`;

        res.json({
          ok: true,
          relativePath: relPath,
          filename: safeFilename,
          mediaKind,
          sizeBytes: req.body.length,
          previewUrl,
          ...(typeof durationSec === 'number' ? { durationSec } : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Medya dosyası yüklenemedi.';
        console.error('[/api/projects/:slug/upload-scene-media] error:', msg);
        res.status(500).json({ error: msg });
      }
    }
  );

  app.post('/api/projects/:slug/render-final', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }

      const activeSlug = getRunningFinalRenderSlug();
      if (activeSlug) {
        res.status(409).json({
          error:
            activeSlug === rawSlug
              ? 'Bu proje için final render işlemi zaten devam ediyor.'
              : `Başka bir proje (${activeSlug}) için final render işlemi devam ediyor. Lütfen bitmesini bekleyin.`,
          activeProjectSlug: activeSlug,
        });
        return;
      }

      const body = (req.body || {}) as {
        timeline?: Record<string, unknown>;
        subtitlesSrt?: string | null;
        chaptersAss?: string | null;
        kineticSubtitlesAss?: string | null;
        cpu?: boolean;
        noSfx?: boolean;
        noAiAudio?: boolean;
        workers?: number;
      };

      const { projectDir } = await ensureProjectStructure(rawSlug);
      const timelinePath = resolveSafePathWithin(projectDir, 'timeline.json');
      if (!timelinePath) {
        res.status(403).json({ error: 'Güvenli olmayan timeline.json yolu.' });
        return;
      }

      if (body.timeline !== undefined) {
        if (!body.timeline || typeof body.timeline !== 'object' || Array.isArray(body.timeline)) {
          res.status(400).json({ error: 'Geçerli bir timeline JSON nesnesi gönderilmelidir.' });
          return;
        }
        const timelineToSave: Record<string, unknown> = { ...body.timeline };
        const declaredAudio =
          typeof timelineToSave.audioFile === 'string' && timelineToSave.audioFile.trim()
            ? timelineToSave.audioFile.trim()
            : typeof timelineToSave.audioFilename === 'string' && timelineToSave.audioFilename.trim()
              ? timelineToSave.audioFilename.trim()
              : '';

        let resolvedAudioOnDisk: string | null = null;
        if (declaredAudio && (await fileExistsNonEmpty(projectDir, declaredAudio))) {
          resolvedAudioOnDisk = declaredAudio;
        } else {
          resolvedAudioOnDisk = await findExistingProjectAudioFile(projectDir);
        }

        if (resolvedAudioOnDisk) {
          timelineToSave.audioFile = resolvedAudioOnDisk;
          if ('audioFilename' in timelineToSave) {
            timelineToSave.audioFilename = resolvedAudioOnDisk;
          }
        } else if (declaredAudio) {
          res.status(400).json({
            error: `Proje klasöründe anlatıcı ses dosyası ('${declaredAudio}' veya 'input.mp3') bulunamadı! Sessiz render engellendi — lütfen ses dosyasını projeye tekrar yükleyin veya Adım 2'den '🎵 Sesi Değiştir' ile bağlayın.`,
          });
          return;
        }

        if (
          timelineToSave.brandPackaging &&
          typeof timelineToSave.brandPackaging === 'object' &&
          !Array.isArray(timelineToSave.brandPackaging)
        ) {
          const bp = { ...(timelineToSave.brandPackaging as Record<string, unknown>) };
          if (Array.isArray(bp.musicTracks)) {
            bp.musicTracks = bp.musicTracks
              .map((entry) => {
                const rawTrack = String(entry || '').trim();
                if (!rawTrack) return '';
                if (path.isAbsolute(rawTrack) && fs.existsSync(rawTrack)) {
                  return rawTrack;
                }
                const inBrandMusic = resolveSafePathWithin(BRAND_MUSIC_DIR, path.basename(rawTrack));
                if (inBrandMusic && fs.existsSync(inBrandMusic)) {
                  return inBrandMusic;
                }
                return rawTrack;
              })
              .filter(Boolean);
          }
          timelineToSave.brandPackaging = bp;
        }

        if (
          timelineToSave.realSfxConfig &&
          typeof timelineToSave.realSfxConfig === 'object' &&
          !Array.isArray(timelineToSave.realSfxConfig)
        ) {
          const rsc = { ...(timelineToSave.realSfxConfig as Record<string, unknown>) };
          if (Array.isArray(rsc.events)) {
            rsc.events = rsc.events
              .map((ev) => {
                if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return null;
                const evObj = { ...(ev as Record<string, unknown>) };
                const rawPath = String(evObj.filePath || '').trim();
                if (!rawPath) return null;
                if (path.isAbsolute(rawPath) && fs.existsSync(rawPath)) {
                  return evObj;
                }
                const relFromLib = resolveSafePathWithin(SFX_LIBRARY_DIR, rawPath);
                if (relFromLib && fs.existsSync(relFromLib)) {
                  evObj.filePath = relFromLib;
                  return evObj;
                }
                const catId = String(evObj.categoryId || '').trim();
                if (catId) {
                  const catFile = resolveSafePathWithin(
                    SFX_LIBRARY_DIR,
                    path.join(catId, path.basename(rawPath))
                  );
                  if (catFile && fs.existsSync(catFile)) {
                    evObj.filePath = catFile;
                    return evObj;
                  }
                }
                return evObj;
              })
              .filter(Boolean);
          }
          timelineToSave.realSfxConfig = rsc;
        }

        enrichTimelineSceneTransitionMeta(timelineToSave);
        await writeJsonFileAtomic(timelinePath, timelineToSave);
      } else {
        let existingTimeline: Record<string, unknown>;
        try {
          const rawExisting = await fsp.readFile(timelinePath, 'utf-8');
          existingTimeline = JSON.parse(rawExisting) as Record<string, unknown>;
        } catch {
          res.status(400).json({
            error: 'Proje klasöründe timeline.json bulunamadı; lütfen önce timeline gönderin.',
          });
          return;
        }

        const declaredAudio =
          typeof existingTimeline.audioFile === 'string' && existingTimeline.audioFile.trim()
            ? existingTimeline.audioFile.trim()
            : typeof existingTimeline.audioFilename === 'string' && existingTimeline.audioFilename.trim()
              ? existingTimeline.audioFilename.trim()
              : '';

        let shouldPersistExisting = false;
        if (declaredAudio && !(await fileExistsNonEmpty(projectDir, declaredAudio))) {
          const localInputAudio = await findExistingProjectAudioFile(projectDir);
          if (localInputAudio) {
            existingTimeline.audioFile = localInputAudio;
            if ('audioFilename' in existingTimeline) {
              existingTimeline.audioFilename = localInputAudio;
            }
            shouldPersistExisting = true;
          } else {
            res.status(400).json({
              error: `Proje klasöründe anlatıcı ses dosyası ('${declaredAudio}' veya 'input.mp3') bulunamadı! Sessiz render engellendi — lütfen ses dosyasını projeye tekrar yükleyin.`,
            });
            return;
          }
        }
        enrichTimelineSceneTransitionMeta(existingTimeline);
        if (shouldPersistExisting || Array.isArray(existingTimeline.scenes)) {
          await writeJsonFileAtomic(timelinePath, existingTimeline);
        }
      }

      if (typeof body.subtitlesSrt === 'string' && body.subtitlesSrt.trim().length > 0) {
        const srtPath = resolveSafePathWithin(projectDir, 'subtitles.srt');
        if (srtPath) {
          await fsp.writeFile(srtPath, body.subtitlesSrt, 'utf-8');
        }
      }

      if (typeof body.chaptersAss === 'string' && body.chaptersAss.trim().length > 0) {
        const assPath = resolveSafePathWithin(projectDir, 'chapters.ass');
        if (assPath) {
          await fsp.writeFile(assPath, body.chaptersAss, 'utf-8');
        }
      }

      if (typeof body.kineticSubtitlesAss === 'string' && body.kineticSubtitlesAss.trim().length > 0) {
        const kineticAssPath = resolveSafePathWithin(projectDir, 'kinetic_subtitles.ass');
        if (kineticAssPath) {
          await fsp.writeFile(kineticAssPath, body.kineticSubtitlesAss, 'utf-8');
        }
      }

      try {
        await fsp.access(RENDER_V2_SCRIPT);
      } catch {
        res.status(500).json({
          error: `Final render motoru bulunamadı: ${RENDER_V2_SCRIPT}`,
        });
        return;
      }

      const pyArgs: string[] = ['--timeline', timelinePath];
      if (body.cpu === true) pyArgs.push('--cpu');
      if (body.noSfx === true) pyArgs.push('--no-sfx');
      if (body.noAiAudio === true) pyArgs.push('--no-ai-audio');
      if (typeof body.workers === 'number' && Number.isFinite(body.workers) && body.workers > 0) {
        pyArgs.push('--workers', String(Math.min(12, Math.max(1, Math.floor(body.workers)))));
      }

      const job: FinalRenderJobState = {
        projectSlug: rawSlug,
        status: 'running',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        progressPct: 0,
        etaText: 'Hazırlanıyor...',
        currentStage: 'Render motoru başlatılıyor...',
        logs: ['Render motoru (render_v2.py) başlatılıyor...'],
        outputFile: null,
        outputPath: null,
        outputSizeBytes: null,
        error: null,
        exitCode: null,
      };
      finalRenderJobs.set(rawSlug, job);

      const appendLogLine = (rawLine: string) => {
        const line = rawLine.replace(/\r/g, '').trimEnd();
        if (!line.trim()) return;
        job.logs.push(line);
        if (job.logs.length > MAX_FINAL_RENDER_LOG_LINES) {
          job.logs = job.logs.slice(-MAX_FINAL_RENDER_LOG_LINES);
        }

        const pctMatch = line.match(/%\s*(\d+(?:\.\d+)?)/);
        if (pctMatch) {
          const parsed = Number(pctMatch[1]);
          if (Number.isFinite(parsed)) {
            job.progressPct = Math.max(job.progressPct, Math.min(99, Math.round(parsed * 10) / 10));
          }
        }
        const etaMatch = line.match(/TOPLAM KALAN(?:\s+SURE)?\s*:\s*(.+)$/i);
        if (etaMatch) {
          job.etaText = etaMatch[1].trim();
        }
        const doneFileMatch = line.match(/TAMAMLANDI!\s*Cikti dosyasi\s*:\s*(.+)$/i);
        if (doneFileMatch) {
          job.outputFile = doneFileMatch[1].trim();
        }
        if (/Video & animasyon sahneleri/i.test(line)) {
          job.currentStage = 'Video & animasyon sahneleri hazırlanıyor...';
        } else if (/Tek gecisli paralel render basliyor/i.test(line)) {
          job.currentStage = '1080p paralel sahne render çalışıyor...';
        } else if (/Tum dilimler kayipsiz/i.test(line)) {
          job.currentStage = 'Final video ve ses birleştiriliyor...';
          job.progressPct = Math.max(job.progressPct, 96);
        }
      };

      const candidates: Array<{ cmd: string; fullArgs: string[] }> =
        process.platform === 'win32'
          ? [
              { cmd: 'python', fullArgs: [RENDER_V2_SCRIPT, ...pyArgs] },
              { cmd: 'py', fullArgs: ['-3', RENDER_V2_SCRIPT, ...pyArgs] },
            ]
          : [
              { cmd: 'python3', fullArgs: [RENDER_V2_SCRIPT, ...pyArgs] },
              { cmd: 'python', fullArgs: [RENDER_V2_SCRIPT, ...pyArgs] },
            ];

      const launchCandidate = (idx: number) => {
        const { cmd, fullArgs } = candidates[idx];
        let stdoutBuf = '';
        let stderrBuf = '';
        let child;
        try {
          child = spawn(cmd, fullArgs, {
            cwd: projectDir,
            env: {
              ...process.env,
              PYTHONIOENCODING: 'utf-8',
              PYTHONUTF8: '1',
              PYTHONUNBUFFERED: '1',
            },
            windowsHide: true,
          });
        } catch (spawnErr) {
          if (idx + 1 < candidates.length) {
            launchCandidate(idx + 1);
            return;
          }
          job.status = 'error';
          job.finishedAt = new Date().toISOString();
          job.error =
            spawnErr instanceof Error ? spawnErr.message : 'Python süreci başlatılamadı.';
          appendLogLine(`HATA: ${job.error}`);
          return;
        }

        const feedBuffer = (chunk: Buffer, isStderr: boolean) => {
          const text = chunk.toString('utf-8');
          if (isStderr) {
            stderrBuf += text;
            const lines = stderrBuf.split('\n');
            stderrBuf = lines.pop() || '';
            lines.forEach(appendLogLine);
          } else {
            stdoutBuf += text;
            const lines = stdoutBuf.split('\n');
            stdoutBuf = lines.pop() || '';
            lines.forEach(appendLogLine);
          }
        };

        child.stdout?.on('data', (chunk: Buffer) => feedBuffer(chunk, false));
        child.stderr?.on('data', (chunk: Buffer) => feedBuffer(chunk, true));

        child.on('error', (err: NodeJS.ErrnoException) => {
          if (err?.code === 'ENOENT' && idx + 1 < candidates.length) {
            launchCandidate(idx + 1);
            return;
          }
          job.status = 'error';
          job.finishedAt = new Date().toISOString();
          job.error = `Python çalıştırılamadı: ${err.message}`;
          appendLogLine(`HATA: ${job.error}`);
        });

        child.on('close', (code) => {
          if (stdoutBuf.trim()) appendLogLine(stdoutBuf);
          if (stderrBuf.trim()) appendLogLine(stderrBuf);

          job.exitCode = typeof code === 'number' ? code : 1;
          job.finishedAt = new Date().toISOString();

          if (job.exitCode === 0) {
            void findExistingFinalRenderOutput(projectDir).then((found) => {
              if (found) {
                job.outputFile = found.outputFile;
                job.outputPath = found.outputPath;
                job.outputSizeBytes = found.outputSizeBytes;
              }
              job.progressPct = 100;
              job.etaText = 'Tamamlandı';
              job.currentStage = 'Final 1080p belgesel hazır!';
              job.status = 'done';
              const elapsedMs = job.startedAt ? Date.now() - Date.parse(job.startedAt) : undefined;
              studioLogger.apiOk(
                'render-final',
                `Final 1080p belgesel hazır${job.outputFile ? ` (${job.outputFile})` : ''}`,
                typeof elapsedMs === 'number' && Number.isFinite(elapsedMs) ? elapsedMs : undefined,
                { projectSlug: rawSlug }
              );
            });
          } else {
            const lastErrLine =
              [...job.logs].reverse().find((l) => /HATA|Error|Traceback/i.test(l)) ||
              job.logs[job.logs.length - 1] ||
              `render_v2.py hata kodu ile çıktı (${job.exitCode}).`;
            job.error = lastErrLine;
            job.currentStage = 'Render hata ile durdu';
            job.status = 'error';
            studioLogger.error('render-final', `Final render hata ile durdu (kod ${job.exitCode}): ${lastErrLine}`, undefined, {
              projectSlug: rawSlug,
            });
          }
        });
      };

      launchCandidate(0);

      res.status(202).json({
        ok: true,
        started: true,
        job,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Final render başlatılamadı.';
      res.locals.__studioLogged = true;
      studioLogger.error('POST /api/projects/:slug/render-final', msg, err, {
        projectSlug: String(req.params.slug || '').trim(),
      });
      res.status(500).json({ error: msg });
    }
  });


  app.get('/api/projects/:slug/render-status', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }

      const existingJob = finalRenderJobs.get(rawSlug);
      if (existingJob) {
        res.json({
          ok: true,
          job: existingJob,
        });
        return;
      }

      const projectDir = resolveSafePathWithin(PROJECTS_ROOT, rawSlug);
      const foundOutput = projectDir ? await findExistingFinalRenderOutput(projectDir) : null;

      res.json({
        ok: true,
        job: {
          projectSlug: rawSlug,
          status: 'idle',
          startedAt: null,
          finishedAt: null,
          progressPct: foundOutput ? 100 : 0,
          etaText: foundOutput ? 'Önceki çıktı mevcut' : '',
          currentStage: foundOutput ? 'Önceki final video mevcut' : 'Bekliyor',
          logs: [],
          outputFile: foundOutput?.outputFile || null,
          outputPath: foundOutput?.outputPath || null,
          outputSizeBytes: foundOutput?.outputSizeBytes || null,
          error: null,
          exitCode: null,
        } satisfies FinalRenderJobState,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Render durumu alınamadı.';
      console.error('[/api/projects/:slug/render-status] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  app.post('/api/projects/:slug/open-output-folder', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }

      const projectDir = resolveSafePathWithin(PROJECTS_ROOT, rawSlug);
      if (!projectDir) {
        res.status(403).json({ error: 'Güvenli olmayan proje klasör yolu.' });
        return;
      }

      let st: fs.Stats;
      try {
        st = await fsp.stat(projectDir);
      } catch {
        res.status(404).json({ error: 'Proje klasörü henüz oluşturulmamış.' });
        return;
      }
      if (!st.isDirectory()) {
        res.status(404).json({ error: 'Geçerli bir proje klasörü bulunamadı.' });
        return;
      }

      const opener =
        process.platform === 'win32'
          ? 'explorer.exe'
          : process.platform === 'darwin'
            ? 'open'
            : 'xdg-open';

      const child = spawn(opener, [projectDir], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.on('error', () => {
        // ignore detached spawn errors after response
      });
      child.unref();

      res.json({
        ok: true,
        projectSlug: rawSlug,
        openedPath: path.relative(WORKSPACE_ROOT, projectDir).replace(/\\/g, '/'),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Çıktı klasörü açılamadı.';
      console.error('[/api/projects/:slug/open-output-folder] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  // ---------------------------------------------------------------------------
  // Cila 3A: One-Click AIStudioBot Autopilot (Auto Isolated Chrome CDP Launch/Close)
  // ---------------------------------------------------------------------------
  type AiStudioBotTaskServer = 'images' | 'videos' | 'all';
  type AiStudioBotImagePlatformServer = 'aistudio' | 'gemini';
  type AiStudioBotVideoModelServer = 'omni' | 'veo';
  type AiStudioBotJobStatusServer =
    | 'idle'
    | 'launching_chrome'
    | 'running'
    | 'done'
    | 'error'
    | 'stopped';

  interface AiStudioBotJobState {
    projectSlug: string;
    status: AiStudioBotJobStatusServer;
    task: AiStudioBotTaskServer;
    imagePlatform: AiStudioBotImagePlatformServer;
    videoModel: AiStudioBotVideoModelServer;
    autoCloseChrome: boolean;
    weLaunchedChrome: boolean;
    startedAt: string | null;
    finishedAt: string | null;
    currentStage: string;
    activeSceneLine: string;
    generatedImagesCount: number;
    generatedVideosCount: number;
    readyCount: number | null;
    totalCount: number | null;
    missingCount: number | null;
    fallbackUsed: boolean;
    logs: string[];
    error: string | null;
    exitCode: number | null;
  }

  interface AiStudioBotRuntimeHandle {
    botChild: ChildProcess | null;
    chromeChild: ChildProcess | null;
    stopRequested: boolean;
    chromeClosed: boolean;
  }

  const MAX_AIBOT_LOG_LINES = 60;
  const aiBotJobs = new Map<string, AiStudioBotJobState>();
  const aiBotHandles = new Map<string, AiStudioBotRuntimeHandle>();

  const stripAnsiCodes = (raw: string): string =>
    raw.replace(/\u001B\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');

  const makeIdleAiBotJob = (slug: string): AiStudioBotJobState => ({
    projectSlug: slug,
    status: 'idle',
    task: 'all',
    imagePlatform: 'aistudio',
    videoModel: 'omni',
    autoCloseChrome: true,
    weLaunchedChrome: false,
    startedAt: null,
    finishedAt: null,
    currentStage: 'Bekliyor',
    activeSceneLine: '',
    generatedImagesCount: 0,
    generatedVideosCount: 0,
    readyCount: null,
    totalCount: null,
    missingCount: null,
    fallbackUsed: false,
    logs: [],
    error: null,
    exitCode: null,
  });

  const isChromeCdpReady = async (timeoutMs = 1500): Promise<boolean> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(CHROME_CDP_URL, {
        method: 'GET',
        signal: controller.signal,
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  const findChromeExecutable = (): string | null => {
    const candidates: string[] = [];
    if (process.env.CHROME_PATH?.trim()) {
      candidates.push(process.env.CHROME_PATH.trim());
    }
    if (process.platform === 'win32') {
      const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
      const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
      const localAppData = process.env.LOCALAPPDATA || '';
      candidates.push(
        path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ...(localAppData
          ? [path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')]
          : [])
      );
    } else if (process.platform === 'darwin') {
      candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    } else {
      candidates.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium');
    }

    for (const cand of candidates) {
      try {
        if (cand && fs.existsSync(cand)) {
          return cand;
        }
      } catch {
        // continue
      }
    }
    return null;
  };

  const killProcessTree = async (child: ChildProcess | null | undefined): Promise<void> => {
    if (!child) return;
    const pid = child.pid;
    if (process.platform === 'win32' && typeof pid === 'number' && pid > 0) {
      await new Promise<void>((resolve) => {
        try {
          const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
            windowsHide: true,
            stdio: 'ignore',
          });
          killer.on('close', () => resolve());
          killer.on('error', () => {
            try {
              child.kill();
            } catch {
              // ignore
            }
            resolve();
          });
        } catch {
          try {
            child.kill();
          } catch {
            // ignore
          }
          resolve();
        }
      });
      return;
    }
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
  };

  const closeLaunchedBotChromeIfNeeded = async (
    job: AiStudioBotJobState,
    handle: AiStudioBotRuntimeHandle,
    appendLog: (line: string) => void
  ): Promise<void> => {
    if (handle.chromeClosed) return;
    if (!job.weLaunchedChrome || job.autoCloseChrome === false || !handle.chromeChild) {
      return;
    }
    handle.chromeClosed = true;
    await killProcessTree(handle.chromeChild);
    handle.chromeChild = null;
    appendLog('[Otopilot] İzole bot Chrome penceresi otomatik kapatıldı.');
  };

  const findAnyActiveAiBotSlug = (): string | null => {
    for (const [slug, st] of aiBotJobs.entries()) {
      if (st.status === 'launching_chrome' || st.status === 'running') {
        return slug;
      }
    }
    return null;
  };

  app.post('/api/projects/:slug/run-aistudiobot', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }

      const activeSlug = findAnyActiveAiBotSlug();
      if (activeSlug) {
        res.status(409).json({
          error: `AIStudioBot zaten çalışıyor (proje: ${activeSlug}). İkinci bir oturum açmadan önce mevcut işi tamamlayın veya durdurun.`,
        });
        return;
      }

      try {
        await fsp.access(AI_STUDIO_BOT_SCRIPT);
      } catch {
        res.status(500).json({
          error: `AIStudioBot betiği bulunamadı: ${AI_STUDIO_BOT_SCRIPT}`,
        });
        return;
      }

      const body = (req.body || {}) as {
        task?: string;
        imagePlatform?: string;
        videoModel?: string;
        autoCloseChrome?: boolean;
        timeline?: Record<string, unknown>;
        subtitlesSrt?: string | null;
        chaptersAss?: string | null;
        kineticSubtitlesAss?: string | null;
      };

      const task: AiStudioBotTaskServer =
        body.task === 'images' || body.task === 'videos' ? body.task : 'all';
      const imagePlatform: AiStudioBotImagePlatformServer =
        body.imagePlatform === 'gemini' ? 'gemini' : 'aistudio';
      const videoModel: AiStudioBotVideoModelServer =
        body.videoModel === 'veo' ? 'veo' : 'omni';
      const autoCloseChrome = body.autoCloseChrome !== false;

      const { projectDir } = await ensureProjectStructure(rawSlug);
      const timelinePath = resolveSafePathWithin(projectDir, 'timeline.json');
      if (!timelinePath) {
        res.status(403).json({ error: 'Güvenli olmayan proje yolu.' });
        return;
      }

      if (body.timeline && typeof body.timeline === 'object') {
        await fsp.writeFile(timelinePath, JSON.stringify(body.timeline, null, 2), 'utf-8');
      } else {
        try {
          await fsp.access(timelinePath);
        } catch {
          res.status(400).json({
            error: `projects/${rawSlug}/timeline.json bulunamadı. Önce timeline kaydedilmelidir.`,
          });
          return;
        }
      }

      if (typeof body.subtitlesSrt === 'string' && body.subtitlesSrt.trim().length > 0) {
        const srtPath = resolveSafePathWithin(projectDir, 'subtitles.srt');
        if (srtPath) await fsp.writeFile(srtPath, body.subtitlesSrt, 'utf-8');
      }
      if (typeof body.chaptersAss === 'string' && body.chaptersAss.trim().length > 0) {
        const assPath = resolveSafePathWithin(projectDir, 'chapters.ass');
        if (assPath) await fsp.writeFile(assPath, body.chaptersAss, 'utf-8');
      }
      if (typeof body.kineticSubtitlesAss === 'string' && body.kineticSubtitlesAss.trim().length > 0) {
        const kineticAssPath = resolveSafePathWithin(projectDir, 'kinetic_subtitles.ass');
        if (kineticAssPath) await fsp.writeFile(kineticAssPath, body.kineticSubtitlesAss, 'utf-8');
      }

      const job: AiStudioBotJobState = {
        projectSlug: rawSlug,
        status: 'launching_chrome',
        task,
        imagePlatform,
        videoModel,
        autoCloseChrome,
        weLaunchedChrome: false,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        currentStage: 'Chrome CDP (9222) kontrol ediliyor...',
        activeSceneLine: '',
        generatedImagesCount: 0,
        generatedVideosCount: 0,
        readyCount: null,
        totalCount: null,
        missingCount: null,
        fallbackUsed: false,
        logs: [
          `[Otopilot] Görev başlatıldı: task=${task}, görsel=${imagePlatform}, video=${videoModel}, oto-kapat=${autoCloseChrome ? 'açık' : 'kapalı'}`,
        ],
        error: null,
        exitCode: null,
      };
      const handle: AiStudioBotRuntimeHandle = {
        botChild: null,
        chromeChild: null,
        stopRequested: false,
        chromeClosed: false,
      };
      aiBotJobs.set(rawSlug, job);
      aiBotHandles.set(rawSlug, handle);

      const appendLogLine = (rawLine: string) => {
        const cleaned = stripAnsiCodes(rawLine).trimEnd();
        if (!cleaned.trim()) return;
        job.logs.push(cleaned);
        if (job.logs.length > MAX_AIBOT_LOG_LINES) {
          job.logs = job.logs.slice(-MAX_AIBOT_LOG_LINES);
        }

        if (/Sahne\s*#?\d+|\[Sahne\s+\d+|===\s*Sahne/i.test(cleaned)) {
          job.activeSceneLine = cleaned.trim().slice(0, 140);
          job.currentStage = job.activeSceneLine;
        }
        if (/Nano Banana 2\.1 limiti tespit edildi|\[Gemini Web\]/i.test(cleaned)) {
          job.fallbackUsed = true;
          job.activeSceneLine = cleaned.trim().slice(0, 140);
          job.currentStage = job.activeSceneLine;
        }
        const summaryMatch = cleaned.match(
          /\[AIStudioBot\]\s*Özet:\s*(\d+)\s*\/\s*(\d+)\s*haz[ıi]r\s*·\s*(\d+)\s*eksik/i
        );
        if (summaryMatch) {
          const rCount = Number(summaryMatch[1]);
          const tCount = Number(summaryMatch[2]);
          const mCount = Number(summaryMatch[3]);
          if (Number.isFinite(rCount)) job.readyCount = rCount;
          if (Number.isFinite(tCount)) job.totalCount = tCount;
          if (Number.isFinite(mCount)) job.missingCount = mCount;
          if (/Gemini Web/i.test(cleaned)) job.fallbackUsed = true;
        }
        if (
          /gorsel.*(?:kaydedildi|indirildi)|resim.*(?:kaydedildi|indirildi)|media\/images\/[^\s]+\.(?:png|jpe?g|webp)/i.test(
            cleaned
          )
        ) {
          job.generatedImagesCount += 1;
        }
        if (
          /video.*(?:kaydedildi|indirildi)|media\/ai_video\/[^\s]+\.mp4/i.test(cleaned)
        ) {
          job.generatedVideosCount += 1;
        }
        const sumImg = cleaned.match(/Indirilen YZ gorsel\s*:\s*(\d+)/i);
        if (sumImg) {
          const v = Number(sumImg[1]);
          if (Number.isFinite(v)) job.generatedImagesCount = Math.max(job.generatedImagesCount, v);
        }
        const sumVid = cleaned.match(/Indirilen YZ video\s*:\s*(\d+)/i);
        if (sumVid) {
          const v = Number(sumVid[1]);
          if (Number.isFinite(v)) job.generatedVideosCount = Math.max(job.generatedVideosCount, v);
        }
      };

      const startAutopilotSequence = async () => {
        try {
          let cdpReady = await isChromeCdpReady(1500);
          if (cdpReady) {
            job.weLaunchedChrome = false;
            appendLogLine('[Otopilot] Açık Chrome CDP (127.0.0.1:9222) bulundu; mevcut tarayıcıya bağlanılıyor.');
          } else {
            const chromeExe = findChromeExecutable();
            if (!chromeExe) {
              throw new Error(
                'Google Chrome yürütülebilir dosyası bulunamadı. Lütfen Chrome kurun veya 9222 portunda manuel başlatın.'
              );
            }

            const startupUrls: string[] = [];
            if (task === 'images' || task === 'all') {
              startupUrls.push(
                imagePlatform === 'gemini'
                  ? 'https://gemini.google.com/app'
                  : 'https://aistudio.google.com/prompts/new_chat'
              );
            }
            if (task === 'videos' || task === 'all') {
              startupUrls.push('https://labs.google/fx/tools/flow');
            }

            await fsp.mkdir(CHROME_BOT_PROFILE_DIR, { recursive: true });
            job.currentStage = 'İzole Bot Chrome başlatılıyor (port 9222)...';
            appendLogLine(
              `[Otopilot] İzole Bot Chrome başlatılıyor (${CHROME_BOT_PROFILE_DIR})...`
            );

            const chromeArgs = [
              '--remote-debugging-port=9222',
              `--user-data-dir=${CHROME_BOT_PROFILE_DIR}`,
              '--no-first-run',
              '--no-default-browser-check',
              '--hide-crash-restore-bubble',
              '--disable-session-crashed-bubble',
              '--noerrdialogs',
              '--disable-features=Translate',
              '--disable-translate',
              ...startupUrls,
            ];

            const chromeChild = spawn(chromeExe, chromeArgs, {
              detached: false,
              stdio: 'ignore',
              windowsHide: false,
            });
            chromeChild.on('error', (err) => {
              appendLogLine(`[Otopilot] Chrome başlatma uyarısı: ${err.message}`);
            });
            handle.chromeChild = chromeChild;
            job.weLaunchedChrome = true;

            const deadline = Date.now() + 15_000;
            while (Date.now() < deadline) {
              if (handle.stopRequested) {
                await closeLaunchedBotChromeIfNeeded(job, handle, appendLogLine);
                job.status = 'stopped';
                job.finishedAt = new Date().toISOString();
                job.currentStage = 'Kullanıcı tarafından durduruldu';
                return;
              }
              await new Promise((r) => setTimeout(r, 500));
              if (await isChromeCdpReady(1200)) {
                cdpReady = true;
                break;
              }
            }

            if (!cdpReady) {
              await closeLaunchedBotChromeIfNeeded(job, handle, appendLogLine);
              throw new Error(
                'Bot Chrome 15 saniye içinde 9222 CDP portunu açmadı. Açık başka bir ChromeAIBotProfile penceresi varsa kapatıp tekrar deneyin.'
              );
            }
            appendLogLine('[Otopilot] İzole Bot Chrome hazır (127.0.0.1:9222). AIStudioBot başlatılıyor...');
          }

          if (handle.stopRequested) {
            await closeLaunchedBotChromeIfNeeded(job, handle, appendLogLine);
            job.status = 'stopped';
            job.finishedAt = new Date().toISOString();
            job.currentStage = 'Kullanıcı tarafından durduruldu';
            return;
          }

          job.status = 'running';
          job.currentStage = 'AIStudioBot çalışıyor...';

          const pyArgs = [
            '--timeline',
            timelinePath,
            '--task',
            task,
            '--image-platform',
            imagePlatform,
            '--video-model',
            videoModel,
            '--mode',
            'auto',
          ];

          const candidates: Array<{ cmd: string; fullArgs: string[] }> =
            process.platform === 'win32'
              ? [
                  { cmd: 'python', fullArgs: ['-u', AI_STUDIO_BOT_SCRIPT, ...pyArgs] },
                  { cmd: 'py', fullArgs: ['-3', '-u', AI_STUDIO_BOT_SCRIPT, ...pyArgs] },
                ]
              : [
                  { cmd: 'python3', fullArgs: ['-u', AI_STUDIO_BOT_SCRIPT, ...pyArgs] },
                  { cmd: 'python', fullArgs: ['-u', AI_STUDIO_BOT_SCRIPT, ...pyArgs] },
                ];

          const launchBotCandidate = (idx: number) => {
            const { cmd, fullArgs } = candidates[idx];
            let stdoutBuf = '';
            let stderrBuf = '';
            let botChild: ChildProcess;
            try {
              botChild = spawn(cmd, fullArgs, {
                cwd: AI_STUDIO_BOT_DIR,
                env: {
                  ...process.env,
                  PYTHONIOENCODING: 'utf-8',
                  PYTHONUTF8: '1',
                  PYTHONUNBUFFERED: '1',
                  NO_COLOR: '1',
                  COLUMNS: '140',
                },
                windowsHide: true,
              });
            } catch (spawnErr) {
              if (idx + 1 < candidates.length) {
                launchBotCandidate(idx + 1);
                return;
              }
              job.status = 'error';
              job.finishedAt = new Date().toISOString();
              job.error =
                spawnErr instanceof Error ? spawnErr.message : 'AIStudioBot süreci başlatılamadı.';
              appendLogLine(`HATA: ${job.error}`);
              void closeLaunchedBotChromeIfNeeded(job, handle, appendLogLine);
              return;
            }

            handle.botChild = botChild;

            const feedBuffer = (chunk: Buffer, isStderr: boolean) => {
              const text = chunk.toString('utf-8');
              if (isStderr) {
                stderrBuf += text;
                const lines = stderrBuf.split('\n');
                stderrBuf = lines.pop() || '';
                lines.forEach(appendLogLine);
              } else {
                stdoutBuf += text;
                const lines = stdoutBuf.split('\n');
                stdoutBuf = lines.pop() || '';
                lines.forEach(appendLogLine);
              }
            };

            botChild.stdout?.on('data', (c: Buffer) => feedBuffer(c, false));
            botChild.stderr?.on('data', (c: Buffer) => feedBuffer(c, true));

            botChild.on('error', (err: NodeJS.ErrnoException) => {
              if (err?.code === 'ENOENT' && idx + 1 < candidates.length) {
                launchBotCandidate(idx + 1);
                return;
              }
              job.status = 'error';
              job.finishedAt = new Date().toISOString();
              job.error = `AIStudioBot çalıştırılamadı: ${err.message}`;
              appendLogLine(`HATA: ${job.error}`);
              void closeLaunchedBotChromeIfNeeded(job, handle, appendLogLine);
            });

            botChild.on('close', (code) => {
              if (stdoutBuf.trim()) appendLogLine(stdoutBuf);
              if (stderrBuf.trim()) appendLogLine(stderrBuf);
              handle.botChild = null;
              job.exitCode = typeof code === 'number' ? code : 1;
              job.finishedAt = new Date().toISOString();

              const finalize = async () => {
                if (job.weLaunchedChrome && job.autoCloseChrome !== false && handle.chromeChild) {
                  await new Promise((r) => setTimeout(r, 800));
                  await closeLaunchedBotChromeIfNeeded(job, handle, appendLogLine);
                }
                if (handle.stopRequested) {
                  job.status = 'stopped';
                  job.currentStage = 'Kullanıcı tarafından durduruldu';
                } else if (job.exitCode === 0) {
                  job.status = 'done';
                  if (typeof job.missingCount === 'number' && job.missingCount > 0) {
                    const readyLabel =
                      typeof job.readyCount === 'number' ? job.readyCount : job.generatedImagesCount;
                    const totalLabel =
                      typeof job.totalCount === 'number'
                        ? job.totalCount
                        : readyLabel + job.missingCount;
                    job.currentStage = `${readyLabel}/${totalLabel} üretildi · ${job.missingCount} görsel eksik (tekrar dene veya Gemini Web kontrol et)`;
                    appendLogLine(`[Otopilot] ${job.currentStage}`);
                  } else {
                    job.currentStage = job.fallbackUsed
                      ? 'AIStudioBot tamamlandı (Gemini Web yedeği kullanıldı)!'
                      : 'AIStudioBot otopilot tamamlandı!';
                    appendLogLine('[Otopilot] İş başarıyla tamamlandı.');
                  }
                } else {
                  const lastErr =
                    [...job.logs].reverse().find((l) => /HATA|Error|Traceback|KOTA/i.test(l)) ||
                    job.logs[job.logs.length - 1] ||
                    `bot.py hata kodu ile çıktı (${job.exitCode}).`;
                  job.error = lastErr;
                  job.status = 'error';
                  job.currentStage = 'Otopilot hata ile durdu';
                }
              };
              void finalize();
            });
          };

          launchBotCandidate(0);
        } catch (seqErr) {
          const errMsg = seqErr instanceof Error ? seqErr.message : 'Otopilot başlatılamadı.';
          job.status = 'error';
          job.finishedAt = new Date().toISOString();
          job.error = errMsg;
          job.currentStage = 'Otopilot başlatılamadı';
          appendLogLine(`HATA: ${errMsg}`);
          await closeLaunchedBotChromeIfNeeded(job, handle, appendLogLine);
        }
      };

      void startAutopilotSequence();

      res.status(202).json({
        ok: true,
        started: true,
        job,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AIStudioBot otopilot başlatılamadı.';
      console.error('[/api/projects/:slug/run-aistudiobot] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  app.get('/api/projects/:slug/autopilot-progress', (req: Request, res: Response) => {
    const rawSlug = String(req.params.slug || '').trim();
    if (!isValidProjectSlug(rawSlug)) {
      res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
      return;
    }

    const snapshot = getAutopilotProgressSnapshot(rawSlug);
    res.json({
      ok: true,
      projectSlug: rawSlug,
      ...snapshot,
    });
  });

  app.post('/api/projects/:slug/autopilot-cancel', (req: Request, res: Response) => {
    const rawSlug = String(req.params.slug || '').trim();
    if (!isValidProjectSlug(rawSlug)) {
      res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
      return;
    }

    const { abortedCount } = cancelAutopilotForSlug(rawSlug);
    // Also stop active AIStudioBot child process if running for this project
    const botJob = aiBotJobs.get(rawSlug);
    const botHandle = aiBotHandles.get(rawSlug);
    if (botJob && botHandle && (botJob.status === 'launching_chrome' || botJob.status === 'running')) {
      botHandle.stopRequested = true;
      if (botHandle.botChild) {
        void killProcessTree(botHandle.botChild).catch(() => undefined);
        botHandle.botChild = null;
      }
    }

    res.locals.__studioLogged = true;
    studioLogger.uiAction('Otopilot', 'Kullanıcı tarafından iptal edildi', {
      projectSlug: rawSlug,
      abortedCount,
    });

    res.json({
      ok: true,
      cancelled: true,
      projectSlug: rawSlug,
      abortedCount,
    });
  });

  app.get('/api/projects/:slug/aistudiobot-status', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }

      const existing = aiBotJobs.get(rawSlug) || makeIdleAiBotJob(rawSlug);
      res.json({
        ok: true,
        job: existing,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AIStudioBot durumu alınamadı.';
      console.error('[/api/projects/:slug/aistudiobot-status] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  app.post('/api/projects/:slug/stop-aistudiobot', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || '').trim();
      if (!isValidProjectSlug(rawSlug)) {
        res.status(400).json({ error: 'Geçersiz proje slug değeri (path traversal engellendi).' });
        return;
      }

      const job = aiBotJobs.get(rawSlug);
      const handle = aiBotHandles.get(rawSlug);
      if (!job || !handle || (job.status !== 'launching_chrome' && job.status !== 'running')) {
        res.json({
          ok: true,
          stopped: false,
          message: 'Bu proje için çalışan aktif bir AIStudioBot oturumu yok.',
          job: job || makeIdleAiBotJob(rawSlug),
        });
        return;
      }

      handle.stopRequested = true;
      const appendLogLine = (line: string) => {
        job.logs.push(line);
        if (job.logs.length > MAX_AIBOT_LOG_LINES) {
          job.logs = job.logs.slice(-MAX_AIBOT_LOG_LINES);
        }
      };
      appendLogLine('[Otopilot] Durdurma isteği alındı, bot süreci sonlandırılıyor...');

      if (handle.botChild) {
        await killProcessTree(handle.botChild);
        handle.botChild = null;
      }
      await closeLaunchedBotChromeIfNeeded(job, handle, appendLogLine);

      job.status = 'stopped';
      job.finishedAt = new Date().toISOString();
      job.currentStage = 'Kullanıcı tarafından durduruldu';

      res.json({
        ok: true,
        stopped: true,
        message: 'AIStudioBot otopilot durduruldu.',
        job,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AIStudioBot durdurulamadı.';
      console.error('[/api/projects/:slug/stop-aistudiobot] error:', msg);
      res.status(500).json({ error: msg });
    }
  });


  // ---------------------------------------------------------------------------
  // Paket 3B: Persistent Channel Brand Assets (Logo, Intro/Outro Cache & Music)
  // ---------------------------------------------------------------------------
  const ALLOWED_BRAND_LOGO_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
  const BRAND_LOGO_EXT_BY_MIME: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
  };
  const ALLOWED_BRAND_MUSIC_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg']);
  const BRAND_MUSIC_MIME_BY_EXT: Record<string, string> = {
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
  };
  const brandMusicDurationCache = new Map<string, number>();

  interface PersistedBrandConfig {
    logoFilename?: string;
    introEnabled: boolean;
    introSec: number;
    outroEnabled: boolean;
    outroSec: number;
    outroTitle: string;
    outroSubtitle: string;
    musicEnabled: boolean;
    musicTracks: string[];
    musicDuckDb: number;
    musicIntroFullDb: number;
    musicFadeDownSec: number;
    musicFadeUpSec: number;
    musicOutroFadeOutSec: number;
  }

  const DEFAULT_PERSISTED_BRAND_CONFIG: PersistedBrandConfig = {
    introEnabled: true,
    introSec: 5,
    outroEnabled: true,
    outroSec: 10,
    outroTitle: 'İzlediğiniz için teşekkürler',
    outroSubtitle: 'Yeni bölümler için abone olmayı unutmayın',
    musicEnabled: true,
    musicTracks: [],
    musicDuckDb: -24,
    musicIntroFullDb: -1.5,
    musicFadeDownSec: 1.3,
    musicFadeUpSec: 1.5,
    musicOutroFadeOutSec: 2.5,
  };

  async function ensureBrandDirs(): Promise<void> {
    await fsp.mkdir(BRAND_ASSETS_DIR, { recursive: true });
    await fsp.mkdir(BRAND_MUSIC_DIR, { recursive: true });
    await fsp.mkdir(BRAND_CACHE_DIR, { recursive: true });
  }

  async function readPersistedBrandConfig(): Promise<PersistedBrandConfig> {
    try {
      const raw = await fsp.readFile(BRAND_CONFIG_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedBrandConfig>;
      return {
        ...DEFAULT_PERSISTED_BRAND_CONFIG,
        ...(parsed && typeof parsed === 'object' ? parsed : {}),
        introSec: Math.max(3, Math.min(8, Number(parsed?.introSec ?? 5) || 5)),
        outroSec: Math.max(5, Math.min(15, Number(parsed?.outroSec ?? 10) || 10)),
        musicDuckDb: Math.max(-30, Math.min(-18, Number(parsed?.musicDuckDb ?? -24) || -24)),
        musicIntroFullDb: Math.max(-12, Math.min(0, Number(parsed?.musicIntroFullDb ?? -1.5))),
        musicFadeDownSec: Math.max(0.4, Math.min(4, Number(parsed?.musicFadeDownSec ?? 1.3) || 1.3)),
        musicFadeUpSec: Math.max(0.4, Math.min(4, Number(parsed?.musicFadeUpSec ?? 1.5) || 1.5)),
        musicOutroFadeOutSec: Math.max(
          0.5,
          Math.min(6, Number(parsed?.musicOutroFadeOutSec ?? 2.5) || 2.5)
        ),
        musicTracks: Array.isArray(parsed?.musicTracks)
          ? parsed.musicTracks.map((x) => String(x || '').trim()).filter(Boolean)
          : [],
      };
    } catch {
      return { ...DEFAULT_PERSISTED_BRAND_CONFIG };
    }
  }

  async function writePersistedBrandConfig(next: PersistedBrandConfig): Promise<void> {
    await ensureBrandDirs();
    const tmpFile = `${BRAND_CONFIG_FILE}.tmp`;
    await fsp.writeFile(tmpFile, JSON.stringify(next, null, 2), 'utf-8');
    await fsp.rename(tmpFile, BRAND_CONFIG_FILE);
  }

  async function findPersistedBrandLogo(): Promise<{
    absPath: string;
    filename: string;
    mtimeMs: number;
    sizeBytes: number;
  } | null> {
    try {
      const entries = await fsp.readdir(BRAND_ASSETS_DIR);
      const preferredOrder = [
        'channel_logo.png',
        'channel_logo.webp',
        'channel_logo.jpg',
        'channel_logo.jpeg',
      ];
      for (const name of preferredOrder) {
        if (entries.includes(name)) {
          const full = path.join(BRAND_ASSETS_DIR, name);
          const st = await fsp.stat(full);
          if (st.isFile() && st.size > 0) {
            return { absPath: full, filename: name, mtimeMs: st.mtimeMs, sizeBytes: st.size };
          }
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  async function listPersistedBrandMusicTracks(): Promise<
    Array<{
      filename: string;
      path: string;
      durationSec: number;
      sizeBytes: number;
      url: string;
    }>
  > {
    await ensureBrandDirs();
    let entries: string[] = [];
    try {
      entries = await fsp.readdir(BRAND_MUSIC_DIR);
    } catch {
      return [];
    }
    const tracks: Array<{
      filename: string;
      path: string;
      durationSec: number;
      sizeBytes: number;
      url: string;
    }> = [];
    for (const name of entries.sort((a, b) => a.localeCompare(b))) {
      const ext = path.extname(name).toLowerCase();
      if (!ALLOWED_BRAND_MUSIC_EXTS.has(ext)) continue;
      const absPath = resolveSafePathWithin(BRAND_MUSIC_DIR, name);
      if (!absPath) continue;
      try {
        const st = await fsp.stat(absPath);
        if (!st.isFile() || st.size <= 0) continue;
        const cacheKey = `${name}:${st.size}:${Math.round(st.mtimeMs)}`;
        let durationSec = brandMusicDurationCache.get(cacheKey);
        if (durationSec === undefined) {
          durationSec = (await probeVideoDurationSec(absPath)) ?? 0;
          brandMusicDurationCache.set(cacheKey, durationSec);
        }
        tracks.push({
          filename: name,
          path: absPath,
          durationSec,
          sizeBytes: st.size,
          url: `/api/brand/music/${encodeURIComponent(name)}`,
        });
      } catch {
        continue;
      }
    }
    return tracks;
  }

  app.get('/api/brand/status', async (_req: Request, res: Response) => {
    try {
      await ensureBrandDirs();
      const [logo, musicTracks, config, studioDefaultsRes] = await Promise.all([
        findPersistedBrandLogo(),
        listPersistedBrandMusicTracks(),
        readPersistedBrandConfig(),
        readStudioDefaults(STUDIO_DEFAULTS_FILE),
      ]);
      const availableMusicNames = new Set(musicTracks.map((t) => t.filename));
      const cleanSelectedTracks = config.musicTracks.filter((name) =>
        availableMusicNames.has(path.basename(name))
      );
      const sd = studioDefaultsRes.defaults;
      const sdOverrides = studioDefaultsRes.rawOverrides;
      const brandConfigExists = fs.existsSync(BRAND_CONFIG_FILE);

      const prefIntro =
        typeof sdOverrides.brandIntroEnabled === 'boolean'
          ? sdOverrides.brandIntroEnabled
          : brandConfigExists
            ? config.introEnabled
            : sd.brandIntroEnabled;
      const prefOutro =
        typeof sdOverrides.brandOutroEnabled === 'boolean'
          ? sdOverrides.brandOutroEnabled
          : brandConfigExists
            ? config.outroEnabled
            : sd.brandOutroEnabled;
      const prefMusic =
        typeof sdOverrides.brandMusicEnabled === 'boolean'
          ? sdOverrides.brandMusicEnabled
          : brandConfigExists
            ? config.musicEnabled
            : sd.brandMusicEnabled;

      res.json({
        ok: true,
        hasLogo: Boolean(logo),
        logoUrl: logo ? `/api/brand/logo?v=${Math.round(logo.mtimeMs)}` : null,
        logoFilename: logo?.filename || null,
        musicTracks,
        defaults: {
          ...config,
          introEnabled: Boolean(logo) ? prefIntro : false,
          introSec:
            typeof sdOverrides.brandIntroSec === 'number'
              ? sdOverrides.brandIntroSec
              : config.introSec,
          outroEnabled: Boolean(logo) ? prefOutro : false,
          outroSec:
            typeof sdOverrides.brandOutroSec === 'number'
              ? sdOverrides.brandOutroSec
              : config.outroSec,
          musicEnabled: musicTracks.length > 0 ? prefMusic : false,
          musicDuckDb:
            typeof sdOverrides.brandMusicDuckDb === 'number'
              ? sdOverrides.brandMusicDuckDb
              : config.musicDuckDb,
          musicTracks: cleanSelectedTracks,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Marka varlıkları durumu okunamadı.';
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/brand/logo', async (_req: Request, res: Response) => {
    try {
      const logo = await findPersistedBrandLogo();
      if (!logo) {
        res.status(404).json({ error: 'Henüz kalıcı kanal logosu yüklenmedi.' });
        return;
      }
      const ext = path.extname(logo.filename).toLowerCase();
      res.setHeader('Content-Type', MEDIA_MIME_BY_EXT[ext] || 'image/png');
      res.setHeader('Cache-Control', 'no-cache');
      fs.createReadStream(logo.absPath).pipe(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kanal logosu okunamadı.';
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/brand/music/:filename', async (req: Request, res: Response) => {
    try {
      const rawName = path.basename(String(req.params.filename || '').trim());
      if (!rawName || rawName.includes('..') || rawName.includes('/') || rawName.includes('\\')) {
        res.status(400).json({ error: 'Geçersiz müzik dosya adı.' });
        return;
      }
      const absPath = resolveSafePathWithin(BRAND_MUSIC_DIR, rawName);
      if (!absPath || !fs.existsSync(absPath)) {
        res.status(404).json({ error: 'Müzik dosyası bulunamadı.' });
        return;
      }
      const ext = path.extname(rawName).toLowerCase();
      res.setHeader('Content-Type', BRAND_MUSIC_MIME_BY_EXT[ext] || 'audio/mpeg');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      fs.createReadStream(absPath).pipe(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Müzik dosyası okunamadı.';
      res.status(500).json({ error: msg });
    }
  });

  app.post(
    '/api/brand/upload-logo',
    express.raw({ type: '*/*', limit: '25mb' }),
    async (req: Request, res: Response) => {
      try {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          res.status(400).json({ error: 'Boş logo dosyası gönderildi.' });
          return;
        }
        await ensureBrandDirs();

        const rawHeaderName = String(
          req.header('x-logo-filename') || req.query.filename || 'channel_logo.png'
        ).trim();
        let decodedName = rawHeaderName;
        try {
          decodedName = decodeURIComponent(rawHeaderName);
        } catch {
          // keep raw
        }
        const contentType = String(req.header('content-type') || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        const extFromName = path.extname(decodedName).toLowerCase();
        const extFromMime = BRAND_LOGO_EXT_BY_MIME[contentType] || '';
        const chosenExt = ALLOWED_BRAND_LOGO_EXTS.has(extFromName)
          ? extFromName
          : ALLOWED_BRAND_LOGO_EXTS.has(extFromMime)
            ? extFromMime
            : '';
        if (!chosenExt) {
          res.status(400).json({
            error: 'Desteklenmeyen logo formatı. Lütfen .png, .jpg veya .webp yükleyin.',
          });
          return;
        }

        // Clean any previous channel_logo.* with another extension so only one canonical logo exists
        for (const oldExt of ALLOWED_BRAND_LOGO_EXTS) {
          const oldPath = resolveSafePathWithin(BRAND_ASSETS_DIR, `channel_logo${oldExt}`);
          if (oldPath && oldExt !== chosenExt && fs.existsSync(oldPath)) {
            await fsp.unlink(oldPath).catch(() => undefined);
          }
        }

        const logoFilename = `channel_logo${chosenExt}`;
        const targetPath = resolveSafePathWithin(BRAND_ASSETS_DIR, logoFilename);
        if (!targetPath) {
          res.status(403).json({ error: 'Güvenli olmayan logo yolu.' });
          return;
        }

        await fsp.writeFile(targetPath, req.body);
        const st = await fsp.stat(targetPath);

        const [cfg, studioDefaultsRaw] = await Promise.all([
          readPersistedBrandConfig(),
          readRawStudioDefaultsFile(STUDIO_DEFAULTS_FILE),
        ]);
        cfg.logoFilename = logoFilename;
        // Auto-activate Intro & Outro when logo is uploaded unless user explicitly turned them off
        if (studioDefaultsRaw.raw.brandIntroEnabled !== false) {
          cfg.introEnabled = true;
        }
        if (studioDefaultsRaw.raw.brandOutroEnabled !== false) {
          cfg.outroEnabled = true;
        }
        await writePersistedBrandConfig(cfg);

        res.json({
          ok: true,
          hasLogo: true,
          logoFilename,
          logoUrl: `/api/brand/logo?v=${Math.round(st.mtimeMs)}`,
          sizeBytes: req.body.length,
          defaults: cfg,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Kanal logosu kaydedilemedi.';
        res.status(500).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/brand/upload-music',
    express.raw({ type: '*/*', limit: '150mb' }),
    async (req: Request, res: Response) => {
      try {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          res.status(400).json({ error: 'Boş müzik dosyası gönderildi.' });
          return;
        }
        await ensureBrandDirs();

        const rawHeaderName = String(
          req.header('x-music-filename') || req.query.filename || 'theme.mp3'
        ).trim();
        let decodedName = rawHeaderName;
        try {
          decodedName = decodeURIComponent(rawHeaderName);
        } catch {
          // keep raw
        }
        const contentType = String(req.header('content-type') || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        const extFromName = path.extname(decodedName).toLowerCase();
        const extFromMime = AUDIO_EXT_BY_MIME[contentType] || '';
        const chosenExt = ALLOWED_BRAND_MUSIC_EXTS.has(extFromName)
          ? extFromName
          : ALLOWED_BRAND_MUSIC_EXTS.has(extFromMime)
            ? extFromMime
            : '';
        if (!chosenExt) {
          res.status(400).json({
            error: 'Desteklenmeyen müzik formatı. Lütfen .mp3, .wav veya .m4a dosyası seçin.',
          });
          return;
        }

        const rawStem = path.basename(decodedName, extFromName || chosenExt);
        const cleanStem =
          rawStem
            .split('')
            .map((ch) => TR_CHAR_MAP[ch] ?? ch)
            .join('')
            .replace(/[^a-zA-Z0-9_-]+/g, '_')
            .replace(/_+/g, '_')
            .replace(/^[-_]+|[-_]+$/g, '')
            .slice(0, 64) || `music_${Date.now().toString(36)}`;

        let safeFilename = `${cleanStem}${chosenExt}`;
        let targetPath = resolveSafePathWithin(BRAND_MUSIC_DIR, safeFilename);
        if (!targetPath) {
          res.status(403).json({ error: 'Güvenli olmayan müzik yolu.' });
          return;
        }
        // Avoid accidental overwrite of an existing track with different content
        if (fs.existsSync(targetPath)) {
          safeFilename = `${cleanStem}_${Date.now().toString(36).slice(-4)}${chosenExt}`;
          targetPath = resolveSafePathWithin(BRAND_MUSIC_DIR, safeFilename);
          if (!targetPath) {
            res.status(403).json({ error: 'Güvenli olmayan müzik yolu.' });
            return;
          }
        }

        await fsp.writeFile(targetPath, req.body);
        const st = await fsp.stat(targetPath);
        const durationSec = (await probeVideoDurationSec(targetPath)) ?? 0;
        const cacheKey = `${safeFilename}:${st.size}:${Math.round(st.mtimeMs)}`;
        brandMusicDurationCache.set(cacheKey, durationSec);

        const [cfg, studioDefaultsRaw] = await Promise.all([
          readPersistedBrandConfig(),
          readRawStudioDefaultsFile(STUDIO_DEFAULTS_FILE),
        ]);
        const hadNoMusicBefore = cfg.musicTracks.length === 0;
        if (!cfg.musicTracks.includes(safeFilename)) {
          cfg.musicTracks = [...cfg.musicTracks, safeFilename];
        }
        // Auto-activate music on first upload unless user explicitly turned it off
        if (studioDefaultsRaw.raw.brandMusicEnabled !== false || hadNoMusicBefore) {
          cfg.musicEnabled = true;
        }
        await writePersistedBrandConfig(cfg);

        res.json({
          ok: true,
          track: {
            filename: safeFilename,
            path: targetPath,
            durationSec,
            sizeBytes: st.size,
            url: `/api/brand/music/${encodeURIComponent(safeFilename)}`,
          },
          defaults: cfg,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Fon müziği yüklenemedi.';
        res.status(500).json({ error: msg });
      }
    }
  );

  app.delete('/api/brand/music/:filename', async (req: Request, res: Response) => {
    try {
      const rawName = path.basename(String(req.params.filename || '').trim());
      if (!rawName || rawName.includes('..') || rawName.includes('/') || rawName.includes('\\')) {
        res.status(400).json({ error: 'Geçersiz müzik dosya adı.' });
        return;
      }
      const absPath = resolveSafePathWithin(BRAND_MUSIC_DIR, rawName);
      if (!absPath) {
        res.status(403).json({ error: 'Güvenli olmayan müzik yolu.' });
        return;
      }
      if (fs.existsSync(absPath)) {
        await fsp.unlink(absPath);
      }
      const cfg = await readPersistedBrandConfig();
      cfg.musicTracks = cfg.musicTracks.filter((item) => path.basename(item) !== rawName);
      await writePersistedBrandConfig(cfg);

      res.json({ ok: true, deleted: rawName });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Fon müziği silinemedi.';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/brand/config', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as Partial<PersistedBrandConfig>;
      const prev = await readPersistedBrandConfig();
      const next: PersistedBrandConfig = {
        ...prev,
        ...(typeof body.introEnabled === 'boolean' ? { introEnabled: body.introEnabled } : {}),
        ...(typeof body.introSec === 'number' && Number.isFinite(body.introSec)
          ? { introSec: Math.max(3, Math.min(8, Math.round(body.introSec * 10) / 10)) }
          : {}),
        ...(typeof body.outroEnabled === 'boolean' ? { outroEnabled: body.outroEnabled } : {}),
        ...(typeof body.outroSec === 'number' && Number.isFinite(body.outroSec)
          ? { outroSec: Math.max(5, Math.min(15, Math.round(body.outroSec * 10) / 10)) }
          : {}),
        ...(typeof body.outroTitle === 'string'
          ? { outroTitle: body.outroTitle.trim().slice(0, 120) }
          : {}),
        ...(typeof body.outroSubtitle === 'string'
          ? { outroSubtitle: body.outroSubtitle.trim().slice(0, 160) }
          : {}),
        ...(typeof body.musicEnabled === 'boolean' ? { musicEnabled: body.musicEnabled } : {}),
        ...(Array.isArray(body.musicTracks)
          ? { musicTracks: body.musicTracks.map((x) => path.basename(String(x || '').trim())).filter(Boolean) }
          : {}),
        ...(typeof body.musicDuckDb === 'number' && Number.isFinite(body.musicDuckDb)
          ? { musicDuckDb: Math.max(-30, Math.min(-18, Math.round(body.musicDuckDb))) }
          : {}),
        ...(typeof body.musicIntroFullDb === 'number' && Number.isFinite(body.musicIntroFullDb)
          ? { musicIntroFullDb: Math.max(-12, Math.min(0, body.musicIntroFullDb)) }
          : {}),
        ...(typeof body.musicFadeDownSec === 'number' && Number.isFinite(body.musicFadeDownSec)
          ? { musicFadeDownSec: Math.max(0.4, Math.min(4, body.musicFadeDownSec)) }
          : {}),
        ...(typeof body.musicFadeUpSec === 'number' && Number.isFinite(body.musicFadeUpSec)
          ? { musicFadeUpSec: Math.max(0.4, Math.min(4, body.musicFadeUpSec)) }
          : {}),
        ...(typeof body.musicOutroFadeOutSec === 'number' && Number.isFinite(body.musicOutroFadeOutSec)
          ? { musicOutroFadeOutSec: Math.max(0.5, Math.min(6, body.musicOutroFadeOutSec)) }
          : {}),
      };
      await writePersistedBrandConfig(next);
      // Mirror brand channel settings into studio-defaults.json for unified persistence
      await updateStudioDefaults(STUDIO_DEFAULTS_FILE, {
        ...(typeof body.introEnabled === 'boolean' ? { brandIntroEnabled: next.introEnabled } : {}),
        ...(typeof body.introSec === 'number' ? { brandIntroSec: next.introSec } : {}),
        ...(typeof body.outroEnabled === 'boolean' ? { brandOutroEnabled: next.outroEnabled } : {}),
        ...(typeof body.outroSec === 'number' ? { brandOutroSec: next.outroSec } : {}),
        ...(typeof body.musicEnabled === 'boolean' ? { brandMusicEnabled: next.musicEnabled } : {}),
        ...(typeof body.musicDuckDb === 'number' ? { brandMusicDuckDb: next.musicDuckDb } : {}),
        ...(typeof body.outroTitle === 'string' ? { brandOutroTitle: next.outroTitle } : {}),
        ...(typeof body.outroSubtitle === 'string'
          ? { brandOutroSubtitle: next.outroSubtitle }
          : {}),
      }).catch(() => undefined);
      res.json({ ok: true, defaults: next });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Marka ayarları kaydedilemedi.';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/brand/render-clips', async (req: Request, res: Response) => {
    req.setTimeout(600_000);
    res.setTimeout(600_000);
    try {
      await ensureBrandDirs();
      const body = (req.body || {}) as {
        introEnabled?: boolean;
        introSec?: number;
        outroEnabled?: boolean;
        outroSec?: number;
        outroTitle?: string;
        outroSubtitle?: string;
        force?: boolean;
      };

      const introEnabled = body.introEnabled !== false;
      const outroEnabled = body.outroEnabled !== false;
      const introSec = Math.max(3, Math.min(8, Number(body.introSec ?? 5) || 5));
      const outroSec = Math.max(5, Math.min(15, Number(body.outroSec ?? 10) || 10));
      const outroTitle =
        typeof body.outroTitle === 'string' && body.outroTitle.trim()
          ? body.outroTitle.trim().slice(0, 120)
          : 'İzlediğiniz için teşekkürler';
      const outroSubtitle =
        typeof body.outroSubtitle === 'string'
          ? body.outroSubtitle.trim().slice(0, 160)
          : 'Yeni bölümler için abone olmayı unutmayın';
      const force = body.force === true;

      const logo = await findPersistedBrandLogo();
      let logoHash = 'no-logo';
      if (logo) {
        const logoBytes = await fsp.readFile(logo.absPath);
        logoHash = crypto.createHash('sha256').update(logoBytes).digest('hex').slice(0, 16);
      }

      const introTemplateFile = path.resolve(WORKSPACE_ROOT, 'motion-engine', 'templates', 'brand_intro.html');
      const outroTemplateFile = path.resolve(WORKSPACE_ROOT, 'motion-engine', 'templates', 'brand_outro.html');
      const introTplStat = await fsp.stat(introTemplateFile).catch(() => null);
      const outroTplStat = await fsp.stat(outroTemplateFile).catch(() => null);

      let introVideoPath: string | null = null;
      let introCached = false;
      if (introEnabled) {
        const introKey = crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              v: 'v3',
              logoHash,
              introSec,
              tplMtime: introTplStat ? Math.round(introTplStat.mtimeMs) : 0,
            })
          )
          .digest('hex')
          .slice(0, 12);
        const introOut = path.join(BRAND_CACHE_DIR, `brand_intro_${introKey}.mp4`);
        const existingStat = await fsp.stat(introOut).catch(() => null);
        if (!force && existingStat && existingStat.isFile() && existingStat.size > 10_000) {
          introVideoPath = introOut;
          introCached = true;
        } else {
          const introPayload: Record<string, unknown> = {
            durationSec: introSec,
            ...(logo ? { imagePath: logo.absPath, logoPath: logo.absPath } : {}),
          };
          const pyRes = await runPythonScript(
            MOTION_ENGINE_SCRIPT,
            [
              '--template',
              'brand_intro',
              '--data-json',
              JSON.stringify(introPayload),
              '--base-dir',
              BRAND_ASSETS_DIR,
              '--duration',
              String(introSec),
              '--out',
              introOut,
            ],
            300_000
          );
          if (pyRes.code !== 0 || !fs.existsSync(introOut)) {
            const detail = (pyRes.stderr || pyRes.stdout || 'Bilinmeyen hata').trim();
            res.status(500).json({
              error: `Intro animasyonu üretilemedi: ${detail.slice(-500)}`,
            });
            return;
          }
          introVideoPath = introOut;
          introCached = false;
        }
      }

      let outroVideoPath: string | null = null;
      let outroCached = false;
      if (outroEnabled) {
        const outroKey = crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              v: 'v3',
              logoHash,
              outroSec,
              outroTitle,
              outroSubtitle,
              tplMtime: outroTplStat ? Math.round(outroTplStat.mtimeMs) : 0,
            })
          )
          .digest('hex')
          .slice(0, 12);
        const outroOut = path.join(BRAND_CACHE_DIR, `brand_outro_${outroKey}.mp4`);
        const existingStat = await fsp.stat(outroOut).catch(() => null);
        if (!force && existingStat && existingStat.isFile() && existingStat.size > 10_000) {
          outroVideoPath = outroOut;
          outroCached = true;
        } else {
          const outroPayload: Record<string, unknown> = {
            durationSec: outroSec,
            outroTitle,
            outroSubtitle,
            ...(logo ? { imagePath: logo.absPath, logoPath: logo.absPath } : {}),
          };
          const pyRes = await runPythonScript(
            MOTION_ENGINE_SCRIPT,
            [
              '--template',
              'brand_outro',
              '--data-json',
              JSON.stringify(outroPayload),
              '--base-dir',
              BRAND_ASSETS_DIR,
              '--duration',
              String(outroSec),
              '--out',
              outroOut,
            ],
            420_000
          );
          if (pyRes.code !== 0 || !fs.existsSync(outroOut)) {
            const detail = (pyRes.stderr || pyRes.stdout || 'Bilinmeyen hata').trim();
            res.status(500).json({
              error: `Outro animasyonu üretilemedi: ${detail.slice(-500)}`,
            });
            return;
          }
          outroVideoPath = outroOut;
          outroCached = false;
        }
      }

      res.json({
        ok: true,
        introVideoPath,
        outroVideoPath,
        introCached,
        outroCached,
        introSec: introEnabled ? introSec : 0,
        outroSec: outroEnabled ? outroSec : 0,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Marka Intro/Outro klipleri üretilemedi.';
      studioLogger.error('POST /api/brand/render-clips', msg, err);
      res.status(500).json({ error: msg });
    }
  });

  // -------------------------------------------------------------------------
  // Paket 3D: Real Local Cinematic SFX Library (sfx-library/ — 16 categories)
  // -------------------------------------------------------------------------
  const ALLOWED_REAL_SFX_EXTS = new Set(['.mp3', '.wav', '.ogg', '.m4a']);
  const REAL_SFX_MIME_BY_EXT: Record<string, string> = {
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
  };
  const realSfxDurationCache = new Map<string, number>();

  interface RawSfxCatalogCategory {
    id: string;
    labelTr: string;
    descriptionTr: string;
    keywordsTr: string[];
    keywordsEn: string[];
    actorTriggers: string[];
    defaultDb: number;
    maxDurationSec: number;
    fadeInSec: number;
    fadeOutSec: number;
  }

  async function readSfxLibraryCatalog(): Promise<RawSfxCatalogCategory[]> {
    try {
      const raw = await fsp.readFile(SFX_LIBRARY_CATALOG_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as { categories?: unknown };
      if (Array.isArray(parsed?.categories)) {
        return parsed.categories.filter(
          (c): c is RawSfxCatalogCategory =>
            Boolean(c && typeof c === 'object' && typeof (c as { id?: unknown }).id === 'string')
        );
      }
    } catch {
      // catalog.json missing or unreadable
    }
    return [];
  }

  async function scanSfxLibraryStatus() {
    const catalog = await readSfxLibraryCatalog();
    const validIds = new Set(catalog.map((c) => c.id));
    let readyCategories = 0;
    let totalFiles = 0;

    const categories = await Promise.all(
      catalog.map(async (cat) => {
        const catDir = resolveSafePathWithin(SFX_LIBRARY_DIR, cat.id);
        const files: Array<{
          name: string;
          path: string;
          durationSec: number;
          sizeBytes: number;
          url: string;
        }> = [];

        if (catDir) {
          let entries: string[] = [];
          try {
            entries = await fsp.readdir(catDir);
          } catch {
            entries = [];
          }
          for (const name of entries.sort((a, b) => a.localeCompare(b))) {
            if (name.startsWith('.')) continue;
            const ext = path.extname(name).toLowerCase();
            if (!ALLOWED_REAL_SFX_EXTS.has(ext)) continue;
            const absPath = resolveSafePathWithin(catDir, name);
            if (!absPath) continue;
            try {
              const st = await fsp.stat(absPath);
              if (!st.isFile() || st.size <= 0) continue;
              const cacheKey = `${cat.id}/${name}:${st.size}:${Math.round(st.mtimeMs)}`;
              let durationSec = realSfxDurationCache.get(cacheKey);
              if (durationSec === undefined) {
                durationSec = (await probeVideoDurationSec(absPath)) ?? 0;
                realSfxDurationCache.set(cacheKey, durationSec);
              }
              files.push({
                name,
                path: absPath,
                durationSec: Math.round(durationSec * 100) / 100,
                sizeBytes: st.size,
                url: `/api/sfx-library/file/${encodeURIComponent(cat.id)}/${encodeURIComponent(name)}`,
              });
            } catch {
              continue;
            }
          }
        }

        const ready = files.length > 0;
        if (ready) readyCategories += 1;
        totalFiles += files.length;

        return {
          ...cat,
          files,
          ready,
        };
      })
    );

    return {
      ok: true,
      totalCategories: catalog.length,
      readyCategories,
      totalFiles,
      categories,
      validIds,
    };
  }

  app.get('/api/sfx-library/status', async (_req: Request, res: Response) => {
    try {
      const status = await scanSfxLibraryStatus();
      res.json({
        ok: status.ok,
        totalCategories: status.totalCategories,
        readyCategories: status.readyCategories,
        totalFiles: status.totalFiles,
        categories: status.categories,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'SFX kütüphanesi durumu okunamadı.';
      res.status(500).json({ error: msg });
    }
  });

  app.post(
    '/api/sfx-library/upload',
    express.raw({ type: '*/*', limit: '50mb' }),
    async (req: Request, res: Response) => {
      try {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          res.status(400).json({ error: 'Boş SFX dosyası gönderildi.' });
          return;
        }

        const rawCategory = String(
          req.header('x-sfx-category') || req.query.category || ''
        ).trim();
        const catalog = await readSfxLibraryCatalog();
        const matchedCategory = catalog.find((c) => c.id === rawCategory);
        if (!matchedCategory) {
          res.status(400).json({
            error: `Geçersiz SFX kategorisi: '${rawCategory}'. Lütfen 16 standart kategoriden birini seçin.`,
          });
          return;
        }

        const rawHeaderName = String(
          req.header('x-sfx-filename') || req.query.filename || `${matchedCategory.id}.mp3`
        ).trim();
        let decodedName = rawHeaderName;
        try {
          decodedName = decodeURIComponent(rawHeaderName);
        } catch {
          // keep raw
        }

        const contentType = String(req.header('content-type') || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        const extFromName = path.extname(decodedName).toLowerCase();
        const extFromMime = AUDIO_EXT_BY_MIME[contentType] || '';
        const chosenExt = ALLOWED_REAL_SFX_EXTS.has(extFromName)
          ? extFromName
          : ALLOWED_REAL_SFX_EXTS.has(extFromMime)
            ? extFromMime
            : '';
        if (!chosenExt) {
          res.status(400).json({
            error: 'Desteklenmeyen SFX dosya formatı. Lütfen .mp3, .wav, .ogg veya .m4a seçin.',
          });
          return;
        }

        const catDir = resolveSafePathWithin(SFX_LIBRARY_DIR, matchedCategory.id);
        if (!catDir) {
          res.status(403).json({ error: 'Güvenli olmayan kategori klasörü.' });
          return;
        }
        await fsp.mkdir(catDir, { recursive: true });

        const rawStem = path.basename(decodedName, extFromName || chosenExt);
        const cleanStem =
          rawStem
            .split('')
            .map((ch) => TR_CHAR_MAP[ch] ?? ch)
            .join('')
            .replace(/[^a-zA-Z0-9_-]+/g, '_')
            .replace(/_+/g, '_')
            .replace(/^[-_]+|[-_]+$/g, '')
            .slice(0, 64) || `${matchedCategory.id}_${Date.now().toString(36)}`;

        let safeFilename = `${cleanStem}${chosenExt}`;
        let targetPath = resolveSafePathWithin(catDir, safeFilename);
        if (!targetPath) {
          res.status(403).json({ error: 'Güvenli olmayan SFX dosya yolu.' });
          return;
        }
        if (fs.existsSync(targetPath)) {
          safeFilename = `${cleanStem}_${Date.now().toString(36).slice(-4)}${chosenExt}`;
          targetPath = resolveSafePathWithin(catDir, safeFilename);
          if (!targetPath) {
            res.status(403).json({ error: 'Güvenli olmayan SFX dosya yolu.' });
            return;
          }
        }

        await fsp.writeFile(targetPath, req.body);
        const st = await fsp.stat(targetPath);
        const durationSec = Math.round(((await probeVideoDurationSec(targetPath)) ?? 0) * 100) / 100;
        const cacheKey = `${matchedCategory.id}/${safeFilename}:${st.size}:${Math.round(st.mtimeMs)}`;
        realSfxDurationCache.set(cacheKey, durationSec);

        res.json({
          ok: true,
          categoryId: matchedCategory.id,
          file: {
            name: safeFilename,
            path: targetPath,
            durationSec,
            sizeBytes: st.size,
            url: `/api/sfx-library/file/${encodeURIComponent(matchedCategory.id)}/${encodeURIComponent(safeFilename)}`,
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'SFX dosyası yüklenemedi.';
        res.status(500).json({ error: msg });
      }
    }
  );

  app.get('/api/sfx-library/file/:category/:filename', async (req: Request, res: Response) => {
    try {
      const category = String(req.params.category || '').trim();
      const rawName = path.basename(String(req.params.filename || '').trim());
      if (
        !category ||
        !/^[a-z0-9_]+$/.test(category) ||
        !rawName ||
        rawName.includes('..') ||
        rawName.includes('/') ||
        rawName.includes('\\') ||
        rawName.startsWith('.')
      ) {
        res.status(400).json({ error: 'Geçersiz SFX kategori veya dosya adı.' });
        return;
      }
      const ext = path.extname(rawName).toLowerCase();
      if (!ALLOWED_REAL_SFX_EXTS.has(ext)) {
        res.status(415).json({ error: 'Desteklenmeyen SFX dosya formatı.' });
        return;
      }
      const absPath = resolveSafePathWithin(SFX_LIBRARY_DIR, path.join(category, rawName));
      if (!absPath) {
        res.status(403).json({ error: 'Path traversal engellendi.' });
        return;
      }

      let stat: fs.Stats;
      try {
        stat = await fsp.stat(absPath);
      } catch {
        res.status(404).json({ error: 'SFX dosyası bulunamadı.' });
        return;
      }
      if (!stat.isFile()) {
        res.status(404).json({ error: 'SFX dosyası bulunamadı.' });
        return;
      }

      res.setHeader('Content-Type', REAL_SFX_MIME_BY_EXT[ext] || 'audio/mpeg');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-cache');

      if (req.method === 'HEAD') {
        res.status(200).end();
        return;
      }
      const stream = fs.createReadStream(absPath);
      stream.on('error', () => {
        if (!res.headersSent) {
          res.status(500).json({ error: 'SFX dosyası okunamadı.' });
        } else {
          res.end();
        }
      });
      res.on('close', () => {
        if (!stream.destroyed) stream.destroy();
      });
      res.status(200);
      stream.pipe(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'SFX dosyası sunulamadı.';
      res.status(500).json({ error: msg });
    }
  });

  app.delete('/api/sfx-library/:category/:filename', async (req: Request, res: Response) => {
    try {
      const category = String(req.params.category || '').trim();
      const rawName = path.basename(String(req.params.filename || '').trim());
      if (
        !category ||
        !/^[a-z0-9_]+$/.test(category) ||
        !rawName ||
        rawName.includes('..') ||
        rawName.includes('/') ||
        rawName.includes('\\') ||
        rawName.startsWith('.')
      ) {
        res.status(400).json({ error: 'Geçersiz SFX kategori veya dosya adı.' });
        return;
      }
      const ext = path.extname(rawName).toLowerCase();
      if (!ALLOWED_REAL_SFX_EXTS.has(ext)) {
        res.status(400).json({ error: 'Yalnızca ses dosyaları (.mp3/.wav/.ogg/.m4a) silinebilir.' });
        return;
      }
      const absPath = resolveSafePathWithin(SFX_LIBRARY_DIR, path.join(category, rawName));
      if (!absPath) {
        res.status(403).json({ error: 'Path traversal engellendi.' });
        return;
      }
      if (fs.existsSync(absPath)) {
        await fsp.unlink(absPath);
      }
      res.json({ ok: true, categoryId: category, deleted: rawName });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'SFX dosyası silinemedi.';
      res.status(500).json({ error: msg });
    }
  });

  // Always return JSON for /api middleware errors (e.g. PayloadTooLargeError / invalid JSON)
  app.use(
    '/api',
    (
      err: { status?: number; type?: string; message?: string; stack?: string },
      req: Request,
      res: Response,
      _next: express.NextFunction
    ) => {
      const status = err?.type === 'entity.too.large' ? 413 : err?.status && err.status < 500 ? err.status : 500;
      const msg =
        err?.type === 'entity.too.large'
          ? 'Gönderilen dosya sunucu boyut sınırını aştı.'
          : err?.message || 'API isteği işlenirken beklenmeyen bir hata oluştu.';
      res.locals.__studioLogged = true;
      const reqPath = req.originalUrl.split('?')[0] || req.path;
      studioLogger.error(`${req.method} ${reqPath}`, msg, err, { statusCode: status });
      res.status(status).json({ error: msg });
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = app.listen(PORT, '127.0.0.1', () => {
    studioLogger.apiOk(
      'server',
      `Belgesel Kurgu Asistanı hazır → http://127.0.0.1:${PORT} (log: ${studioLogger.getTodayLogFileRelative()})`
    );
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err?.code === 'EADDRINUSE') {
      studioLogger.error(
        'startup',
        `Port ${PORT} zaten kullanımda — açık olan diğer studyoyu_baslat.bat penceresini kapatıp tekrar deneyin.`,
        err
      );
      process.exit(1);
    }
    studioLogger.error('server', err?.message || 'HTTP sunucu hatası', err);
  });
  server.requestTimeout = 300_000;
  server.headersTimeout = 310_000;
  server.keepAliveTimeout = 65_000;
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? reason.message : String(reason || 'Unhandled promise rejection');
    studioLogger.error('process:unhandledRejection', msg, reason);
  });
  process.on('uncaughtException', (err) => {
    studioLogger.error('process:uncaughtException', err?.message || 'Uncaught exception', err);
  });

  startServer().catch((err) => {
    studioLogger.error('startup', err instanceof Error ? err.message : 'Sunucu başlatılamadı', err);
    process.exit(1);
  });
}
