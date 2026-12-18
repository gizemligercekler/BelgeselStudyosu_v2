import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  isValidMotionThemeId,
  normalizeCulturalMotifOrUndefined,
  type CulturalMotifId,
  type MotionThemeId,
} from './motionThemes.ts';
import {
  normalizeVisualMoodPresetOrUndefined,
  type VisualMoodPreset,
} from '../src/utils/visualMood.ts';

export const ALLOWED_BRAND_LOGO_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const BRAND_LOGO_EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
};

export const ALLOWED_BRAND_MUSIC_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg']);
export const BRAND_MUSIC_MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
};

const AUDIO_EXT_BY_MIME: Record<string, string> = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/wave': '.wav',
  'audio/x-wav': '.wav',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/ogg': '.ogg',
  'application/ogg': '.ogg',
};

const TR_CHAR_MAP: Record<string, string> = {
  ç: 'c',
  Ç: 'C',
  ğ: 'g',
  Ğ: 'G',
  ı: 'i',
  İ: 'I',
  ö: 'o',
  Ö: 'O',
  ş: 's',
  Ş: 'S',
  ü: 'u',
  Ü: 'U',
};

export interface PersistedBrandConfig {
  channelName?: string;
  logoFilename?: string;
  introEnabled: boolean;
  introSec: number;
  introPlacement: 'after_hook' | 'start';
  chapterPauseSec: number;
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
  motionThemeId?: MotionThemeId;
  visualMoodPreset?: VisualMoodPreset;
  culturalMotif?: CulturalMotifId;
}

export const DEFAULT_PERSISTED_BRAND_CONFIG: PersistedBrandConfig = {
  introEnabled: true,
  introSec: 5,
  introPlacement: 'after_hook',
  chapterPauseSec: 3,
  outroEnabled: true,
  outroSec: 10,
  outroTitle: 'İzlediğiniz için teşekkürler',
  outroSubtitle: 'Yeni bölümler için abone olmayı unutmayın',
  musicEnabled: false,
  musicTracks: [],
  musicDuckDb: -24,
  musicIntroFullDb: -1.5,
  musicFadeDownSec: 1.3,
  musicFadeUpSec: 1.5,
  musicOutroFadeOutSec: 2.5,
};

export interface BrandStoreContext {
  projectsRootDir: string;
  brandAssetsDir: string;
  brandMusicDir: string;
  brandCacheDir: string;
  globalBrandConfigFile: string;
}

export interface ProjectBrandMusicTrack {
  filename: string;
  path: string;
  durationSec: number;
  sizeBytes: number;
  url: string;
}

export interface SharedBrandLogoInfo {
  absPath: string;
  filename: string;
  mtimeMs: number;
  sizeBytes: number;
}

export interface ProjectBrandStatusResult {
  ok: true;
  projectSlug?: string;
  hasProjectBrandConfig: boolean;
  hasLogo: boolean;
  logoUrl: string | null;
  logoFilename: string | null;
  channelName?: string | null;
  musicTracks: ProjectBrandMusicTrack[];
  defaults: PersistedBrandConfig;
}

export interface BrandStatusStudioDefaultsInput {
  defaults: {
    channelName?: string;
    brandIntroEnabled?: boolean;
    brandIntroSec?: number;
    brandIntroPlacement?: 'after_hook' | 'start';
    chapterPauseSec?: number;
    brandOutroEnabled?: boolean;
    brandOutroSec?: number;
    brandMusicEnabled?: boolean;
    brandMusicDuckDb?: number;
  };
  rawOverrides: Record<string, unknown>;
}

const musicDurationCache = new Map<string, number>();

export function isLegacyGobeklitepeSlug(slug: string | undefined | null): boolean {
  const clean = String(slug || '').trim().toLowerCase();
  if (!clean) return false;
  return clean.includes('gobeklitepe');
}

export function isSafeBrandProjectSlug(slug: string | undefined | null): boolean {
  const clean = String(slug || '').trim();
  if (!clean || clean.includes('..') || clean.includes('/') || clean.includes('\\')) {
    return false;
  }
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(clean);
}

export function resolveSafeChildPath(baseDir: string, relOrChild: string): string | null {
  const trimmed = String(relOrChild || '').trim();
  if (!trimmed || trimmed.includes('\0')) return null;
  const root = path.resolve(baseDir);
  const candidate = path.resolve(root, trimmed);
  if (candidate === root || candidate.startsWith(root + path.sep)) {
    return candidate;
  }
  return null;
}

export function resolveProjectBrandPaths(
  ctx: BrandStoreContext,
  projectSlug: string
): {
  projectSlug: string;
  projectDir: string;
  musicDir: string;
  legacyProjectMusicDir: string;
  configFile: string;
} | null {
  const slug = String(projectSlug || '').trim();
  if (!isSafeBrandProjectSlug(slug)) return null;
  const projectDir = resolveSafeChildPath(ctx.projectsRootDir, slug);
  if (!projectDir) return null;
  return {
    projectSlug: slug,
    projectDir,
    musicDir: path.join(projectDir, 'media', 'music'),
    legacyProjectMusicDir: path.join(projectDir, 'music'),
    configFile: path.join(projectDir, 'brand_config.json'),
  };
}

export const GENERIC_BRAND_CHANNEL_PLACEHOLDERS: ReadonlySet<string> = new Set([
  'belgesel kanali',
  'belgesel studyosu',
  'belgesel studyosu v2',
  'kanal adi',
  'youtube kanali',
  'kanal',
  'kanalim',
  'belgesel',
  'channel name',
  'documentary channel',
  'youtube channel',
  'your channel',
]);

export const BRAND_CHANNEL_NAME_KEYS = [
  'channelName',
  'channel_name',
  'brandName',
  'brand_name',
  'channelTitle',
  'introTitle',
  'name',
  'title',
] as const;

function normalizeBrandPlaceholderKey(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

export function isGenericBrandChannelPlaceholder(value?: string | null): boolean {
  const raw = String(value || '').trim();
  if (!raw) return false;
  return GENERIC_BRAND_CHANNEL_PLACEHOLDERS.has(normalizeBrandPlaceholderKey(raw));
}

/**
 * v5.2.20: Single-source-of-truth real channel name validator.
 * Must be non-empty, not a generic placeholder ("Belgesel Kanalı", "Kanal Adı", "YouTube Kanalı", ...),
 * and at least 2 trimmed characters long (prevents 1-char broken fragments like "S").
 */
export function isValidRealChannelName(value?: string | null): boolean {
  const clean = String(value || '').trim();
  if (clean.length < 2) return false;
  return !isGenericBrandChannelPlaceholder(clean);
}

/**
 * v5.2.20: Determines whether an existing global `channelName` (in `brand-assets/brand_config.json`
 * or `studio-defaults.json`) should be automatically healed/updated with a newly saved valid full name:
 * - true if global is empty, generic placeholder, 1-char broken remnant (e.g. "S"),
 *   or a 1-2 char partial prefix of the new full channel name.
 * - false if `newRealName` itself is invalid (< 2 chars or generic) or global already holds a distinct valid full name.
 */
export function shouldAutoHealGlobalChannelName(
  existingGlobalRaw: string | null | undefined,
  newRealName: string | null | undefined
): boolean {
  const nextClean = String(newRealName || '').trim();
  if (!isValidRealChannelName(nextClean)) return false;

  const prevClean = String(existingGlobalRaw || '').trim();
  if (!prevClean) return true;
  if (isGenericBrandChannelPlaceholder(prevClean)) return true;
  if (prevClean.length < 2) return true;
  if (
    prevClean.length <= 2 &&
    nextClean.length > prevClean.length &&
    nextClean.toLocaleLowerCase('tr-TR').startsWith(prevClean.toLocaleLowerCase('tr-TR'))
  ) {
    return true;
  }
  return false;
}

export function pickFirstRealBrandChannelName(
  ...candidates: Array<string | null | undefined>
): string | undefined {
  for (const cand of candidates) {
    const clean = String(cand || '').trim().slice(0, 80);
    if (isValidRealChannelName(clean)) {
      return clean;
    }
  }
  return undefined;
}

export function extractRawChannelNameFromRecord(
  obj: unknown,
  opts?: { includeTitleName?: boolean }
): string {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return '';
  const rec = obj as Record<string, unknown>;
  const keys =
    opts?.includeTitleName === false
      ? (['channelName', 'channel_name', 'brandName', 'brand_name', 'channelTitle', 'introTitle'] as const)
      : BRAND_CHANNEL_NAME_KEYS;
  let firstFallback = '';
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === 'string') {
      const clean = val.trim().slice(0, 80);
      if (!clean) continue;
      if (isValidRealChannelName(clean)) {
        return clean;
      }
      if (!firstFallback) firstFallback = clean;
    }
  }
  // Also inspect nested brandPackaging / brand / settings sub-objects when present
  for (const nestedKey of ['brandPackaging', 'brand', 'settings'] as const) {
    const nested = rec[nestedKey];
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const nestedVal = extractRawChannelNameFromRecord(nested, { includeTitleName: false });
      if (isValidRealChannelName(nestedVal)) {
        return nestedVal;
      }
    }
  }
  return firstFallback;
}

export function extractRealChannelNameFromRecord(
  obj: unknown,
  opts?: { includeTitleName?: boolean }
): string | undefined {
  const raw = extractRawChannelNameFromRecord(obj, opts);
  return pickFirstRealBrandChannelName(raw);
}

async function readAlternateBrandChannelName(dir: string): Promise<string | undefined> {
  for (const filename of ['brand.json', 'brand_settings.json'] as const) {
    try {
      const raw = await fsp.readFile(path.join(dir, filename), 'utf-8');
      const parsed = JSON.parse(raw) as unknown;
      const found = extractRealChannelNameFromRecord(parsed);
      if (found) return found;
    } catch {
      // Optional legacy/alternate brand file — ignore if absent or malformed
    }
  }
  return undefined;
}

async function readProjectTimelineChannelName(projectDir: string): Promise<string | undefined> {
  try {
    const raw = await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    // Do NOT read top-level timeline `title` (that is the documentary episode title, not channel name!)
    return extractRealChannelNameFromRecord(parsed, { includeTitleName: false });
  } catch {
    return undefined;
  }
}

export function normalizePersistedBrandConfig(
  parsed?: Partial<PersistedBrandConfig> | Record<string, unknown> | null
): PersistedBrandConfig {
  const src = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<PersistedBrandConfig> &
    Record<string, unknown>;
  const normalizedChannelName = extractRawChannelNameFromRecord(src);
  const out: PersistedBrandConfig = {
    ...DEFAULT_PERSISTED_BRAND_CONFIG,
    ...src,
    introEnabled:
      typeof src.introEnabled === 'boolean'
        ? src.introEnabled
        : DEFAULT_PERSISTED_BRAND_CONFIG.introEnabled,
    introSec: Math.max(3, Math.min(8, Number(src.introSec ?? 5) || 5)),
    introPlacement: src.introPlacement === 'start' ? 'start' : 'after_hook',
    chapterPauseSec:
      src.chapterPauseSec !== undefined && Number.isFinite(Number(src.chapterPauseSec))
        ? Math.round(Math.max(0, Math.min(5, Number(src.chapterPauseSec))) * 10) / 10
        : 3,
    outroEnabled:
      typeof src.outroEnabled === 'boolean'
        ? src.outroEnabled
        : DEFAULT_PERSISTED_BRAND_CONFIG.outroEnabled,
    outroSec: Math.max(5, Math.min(15, Number(src.outroSec ?? 10) || 10)),
    outroTitle:
      typeof src.outroTitle === 'string'
        ? src.outroTitle.trim().slice(0, 120)
        : DEFAULT_PERSISTED_BRAND_CONFIG.outroTitle,
    outroSubtitle:
      typeof src.outroSubtitle === 'string'
        ? src.outroSubtitle.trim().slice(0, 160)
        : DEFAULT_PERSISTED_BRAND_CONFIG.outroSubtitle,
    musicEnabled:
      typeof src.musicEnabled === 'boolean'
        ? src.musicEnabled
        : DEFAULT_PERSISTED_BRAND_CONFIG.musicEnabled,
    musicDuckDb: Math.max(-30, Math.min(-18, Number(src.musicDuckDb ?? -24) || -24)),
    musicIntroFullDb: Math.max(-12, Math.min(0, Number(src.musicIntroFullDb ?? -1.5))),
    musicFadeDownSec: Math.max(0.4, Math.min(4, Number(src.musicFadeDownSec ?? 1.3) || 1.3)),
    musicFadeUpSec: Math.max(0.4, Math.min(4, Number(src.musicFadeUpSec ?? 1.5) || 1.5)),
    musicOutroFadeOutSec: Math.max(
      0.5,
      Math.min(6, Number(src.musicOutroFadeOutSec ?? 2.5) || 2.5)
    ),
    musicTracks: Array.isArray(src.musicTracks)
      ? Array.from(
          new Set(
            src.musicTracks
              .map((x) => path.basename(String(x || '').trim()))
              .filter(Boolean)
          )
        )
      : [],
    ...(isValidMotionThemeId(src.motionThemeId) ? { motionThemeId: src.motionThemeId } : {}),
    ...(() => {
      const normalizedMood = normalizeVisualMoodPresetOrUndefined(src.visualMoodPreset);
      return normalizedMood ? { visualMoodPreset: normalizedMood } : {};
    })(),
    ...(() => {
      const normalizedMotif = normalizeCulturalMotifOrUndefined(src.culturalMotif);
      return normalizedMotif ? { culturalMotif: normalizedMotif } : {};
    })(),
  };
  if (normalizedChannelName) {
    out.channelName = normalizedChannelName;
  } else {
    delete out.channelName;
  }
  return out;
}

export function applyBrandConfigPatch(
  prev: PersistedBrandConfig,
  patch: Partial<PersistedBrandConfig>
): PersistedBrandConfig {
  const next: PersistedBrandConfig = {
    ...prev,
    ...(typeof patch.introEnabled === 'boolean' ? { introEnabled: patch.introEnabled } : {}),
    ...(typeof patch.introSec === 'number' && Number.isFinite(patch.introSec)
      ? { introSec: Math.max(3, Math.min(8, Math.round(patch.introSec * 10) / 10)) }
      : {}),
    ...(patch.introPlacement === 'start' || patch.introPlacement === 'after_hook'
      ? { introPlacement: patch.introPlacement }
      : {}),
    ...(typeof patch.chapterPauseSec === 'number' && Number.isFinite(patch.chapterPauseSec)
      ? {
          chapterPauseSec:
            Math.round(Math.max(0, Math.min(5, patch.chapterPauseSec)) * 10) / 10,
        }
      : {}),
    ...(typeof patch.outroEnabled === 'boolean' ? { outroEnabled: patch.outroEnabled } : {}),
    ...(typeof patch.outroSec === 'number' && Number.isFinite(patch.outroSec)
      ? { outroSec: Math.max(5, Math.min(15, Math.round(patch.outroSec * 10) / 10)) }
      : {}),
    ...(typeof patch.outroTitle === 'string'
      ? { outroTitle: patch.outroTitle.trim().slice(0, 120) }
      : {}),
    ...(typeof patch.outroSubtitle === 'string'
      ? { outroSubtitle: patch.outroSubtitle.trim().slice(0, 160) }
      : {}),
    ...(typeof patch.musicEnabled === 'boolean' ? { musicEnabled: patch.musicEnabled } : {}),
    ...(Array.isArray(patch.musicTracks)
      ? {
          musicTracks: Array.from(
            new Set(
              patch.musicTracks
                .map((x) => path.basename(String(x || '').trim()))
                .filter(Boolean)
            )
          ),
        }
      : {}),
    ...(typeof patch.musicDuckDb === 'number' && Number.isFinite(patch.musicDuckDb)
      ? { musicDuckDb: Math.max(-30, Math.min(-18, Math.round(patch.musicDuckDb))) }
      : {}),
    ...(typeof patch.musicIntroFullDb === 'number' && Number.isFinite(patch.musicIntroFullDb)
      ? { musicIntroFullDb: Math.max(-12, Math.min(0, patch.musicIntroFullDb)) }
      : {}),
    ...(typeof patch.musicFadeDownSec === 'number' && Number.isFinite(patch.musicFadeDownSec)
      ? { musicFadeDownSec: Math.max(0.4, Math.min(4, patch.musicFadeDownSec)) }
      : {}),
    ...(typeof patch.musicFadeUpSec === 'number' && Number.isFinite(patch.musicFadeUpSec)
      ? { musicFadeUpSec: Math.max(0.4, Math.min(4, patch.musicFadeUpSec)) }
      : {}),
    ...(typeof patch.musicOutroFadeOutSec === 'number' &&
    Number.isFinite(patch.musicOutroFadeOutSec)
      ? { musicOutroFadeOutSec: Math.max(0.5, Math.min(6, patch.musicOutroFadeOutSec)) }
      : {}),
    ...(isValidMotionThemeId(patch.motionThemeId) ? { motionThemeId: patch.motionThemeId } : {}),
    ...(() => {
      const normalizedMood = normalizeVisualMoodPresetOrUndefined(patch.visualMoodPreset);
      return normalizedMood ? { visualMoodPreset: normalizedMood } : {};
    })(),
    ...(() => {
      const normalizedMotif = normalizeCulturalMotifOrUndefined(patch.culturalMotif);
      return normalizedMotif ? { culturalMotif: normalizedMotif } : {};
    })(),
  };
  const patchRecord = patch as Record<string, unknown>;
  const hasExplicitChannelPatch = BRAND_CHANNEL_NAME_KEYS.some(
    (k) => typeof patchRecord[k] === 'string'
  );
  if (hasExplicitChannelPatch) {
    const cleanChannel = extractRawChannelNameFromRecord(patchRecord);
    if (cleanChannel.length === 1) {
      // v5.2.20: Single-character partial input (e.g. "S") must NEVER overwrite a valid channelName or seed config
      if (!isValidRealChannelName(prev.channelName)) {
        delete next.channelName;
      }
    } else if (cleanChannel) {
      next.channelName = cleanChannel;
    } else {
      delete next.channelName;
    }
  }
  return normalizePersistedBrandConfig(next);
}

export async function ensureSharedBrandDirs(ctx: BrandStoreContext): Promise<void> {
  await fsp.mkdir(ctx.brandAssetsDir, { recursive: true });
  await fsp.mkdir(ctx.brandCacheDir, { recursive: true });
}

export async function readGlobalBrandConfig(
  ctx: BrandStoreContext
): Promise<{ config: PersistedBrandConfig; exists: boolean }> {
  try {
    const raw = await fsp.readFile(ctx.globalBrandConfigFile, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PersistedBrandConfig>;
    return {
      config: normalizePersistedBrandConfig(parsed),
      exists: true,
    };
  } catch {
    return {
      config: { ...DEFAULT_PERSISTED_BRAND_CONFIG },
      exists: false,
    };
  }
}

export async function writeGlobalBrandConfig(
  ctx: BrandStoreContext,
  next: PersistedBrandConfig
): Promise<void> {
  await ensureSharedBrandDirs(ctx);
  // Global brand_config.json only holds shared channel intro/outro preferences; never store project musicTracks globally
  const sanitized: PersistedBrandConfig = {
    ...normalizePersistedBrandConfig(next),
    musicEnabled: false,
    musicTracks: [],
  };
  delete sanitized.motionThemeId;
  delete sanitized.visualMoodPreset;
  delete sanitized.culturalMotif;
  const tmpFile = `${ctx.globalBrandConfigFile}.tmp`;
  await fsp.writeFile(tmpFile, JSON.stringify(sanitized, null, 2), 'utf-8');
  await fsp.rename(tmpFile, ctx.globalBrandConfigFile);
}

export async function readProjectBrandConfig(
  ctx: BrandStoreContext,
  projectSlug: string
): Promise<{ config: PersistedBrandConfig; exists: boolean }> {
  const paths = resolveProjectBrandPaths(ctx, projectSlug);
  if (!paths) {
    throw new Error('Geçersiz projectSlug.');
  }

  try {
    const raw = await fsp.readFile(paths.configFile, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PersistedBrandConfig>;
    return {
      config: normalizePersistedBrandConfig(parsed),
      exists: true,
    };
  } catch {
    // Inherit ONLY channel intro/outro preferences from global brand_config.json;
    // ALWAYS start with musicTracks: [], musicEnabled: false (zero cross-project music leakage!).
    const globalRes = await readGlobalBrandConfig(ctx);
    const inherited: PersistedBrandConfig = {
      ...globalRes.config,
      musicEnabled: false,
      musicTracks: [],
    };

    // Legacy Gobeklitepe backwards compatibility ONLY when its own media/music/ is empty
    if (isLegacyGobeklitepeSlug(projectSlug)) {
      const ownEntries = await fsp.readdir(paths.musicDir).catch(() => []);
      const hasOwnAudio = ownEntries.some((name) =>
        ALLOWED_BRAND_MUSIC_EXTS.has(path.extname(name).toLowerCase())
      );
      if (!hasOwnAudio && globalRes.exists && globalRes.config.musicTracks.length > 0) {
        inherited.musicTracks = [...globalRes.config.musicTracks];
        inherited.musicEnabled = globalRes.config.musicEnabled;
      }
    }

    return {
      config: inherited,
      exists: false,
    };
  }
}

export async function writeProjectBrandConfig(
  ctx: BrandStoreContext,
  projectSlug: string,
  next: PersistedBrandConfig
): Promise<void> {
  const paths = resolveProjectBrandPaths(ctx, projectSlug);
  if (!paths) {
    throw new Error('Geçersiz projectSlug.');
  }
  await fsp.mkdir(paths.projectDir, { recursive: true });
  const normalized = normalizePersistedBrandConfig(next);
  const tmpFile = `${paths.configFile}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmpFile, JSON.stringify(normalized, null, 2), 'utf-8');
  await fsp.rename(tmpFile, paths.configFile);
}

export async function patchProjectBrandConfig(
  ctx: BrandStoreContext,
  projectSlug: string,
  patch: Partial<PersistedBrandConfig>
): Promise<PersistedBrandConfig> {
  const prevRes = await readProjectBrandConfig(ctx, projectSlug);
  const next = applyBrandConfigPatch(prevRes.config, patch);
  await writeProjectBrandConfig(ctx, projectSlug, next);
  return next;
}

/**
 * v5.2.20: Seeds or heals global `brand-assets/brand_config.json` (and optionally studio-defaults)
 * when a valid full channelName (`isValidRealChannelName`) is saved, and global is empty, generic,
 * a broken 1-char fragment (e.g. "S"), or a 1-2 char partial prefix of the new full name.
 * Single-character inputs NEVER seed or mutate global config.
 */
export async function syncGlobalBrandChannelIfNeeded(
  ctx: BrandStoreContext,
  candidateChannelName: string | null | undefined,
  opts?: {
    readStudioChannel?: () => Promise<string | undefined>;
    writeStudioChannel?: (nextChannelName: string) => Promise<void>;
  }
): Promise<{ healedGlobal: boolean; healedStudioDefaults: boolean; channelName?: string }> {
  const realSavedChannel = pickFirstRealBrandChannelName(candidateChannelName);
  if (!realSavedChannel) {
    return { healedGlobal: false, healedStudioDefaults: false };
  }

  let healedGlobal = false;
  let healedStudioDefaults = false;

  const globalRes = await readGlobalBrandConfig(ctx);
  if (shouldAutoHealGlobalChannelName(globalRes.config.channelName, realSavedChannel)) {
    await writeGlobalBrandConfig(ctx, {
      ...globalRes.config,
      channelName: realSavedChannel,
    });
    healedGlobal = true;
  }

  if (opts?.readStudioChannel && opts?.writeStudioChannel) {
    const existingStudioRaw = await opts.readStudioChannel().catch(() => undefined);
    if (shouldAutoHealGlobalChannelName(existingStudioRaw, realSavedChannel)) {
      await opts.writeStudioChannel(realSavedChannel).catch(() => undefined);
      healedStudioDefaults = true;
    }
  }

  return { healedGlobal, healedStudioDefaults, channelName: realSavedChannel };
}

export async function findSharedBrandLogo(
  ctx: BrandStoreContext
): Promise<SharedBrandLogoInfo | null> {
  try {
    const entries = await fsp.readdir(ctx.brandAssetsDir);
    const preferredOrder = [
      'channel_logo.png',
      'channel_logo.webp',
      'channel_logo.jpg',
      'channel_logo.jpeg',
    ];
    for (const name of preferredOrder) {
      if (entries.includes(name)) {
        const full = path.join(ctx.brandAssetsDir, name);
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

export async function findProjectOrSharedBrandLogo(
  ctx: BrandStoreContext,
  projectSlug?: string | null,
  preferredFilename?: string | null
): Promise<SharedBrandLogoInfo | null> {
  const cleanSlug = String(projectSlug || '').trim();
  const preferredBase = preferredFilename ? path.basename(String(preferredFilename).trim()) : '';
  const candidateNames = Array.from(
    new Set([
      ...(preferredBase && ALLOWED_BRAND_LOGO_EXTS.has(path.extname(preferredBase).toLowerCase())
        ? [preferredBase]
        : []),
      'channel_logo.png',
      'channel_logo.webp',
      'channel_logo.jpg',
      'channel_logo.jpeg',
      'logo.png',
    ])
  );

  if (cleanSlug) {
    const paths = resolveProjectBrandPaths(ctx, cleanSlug);
    if (paths) {
      for (const baseDir of [paths.projectDir, path.join(paths.projectDir, 'brand'), path.join(paths.projectDir, 'media')]) {
        for (const name of candidateNames) {
          const full = resolveSafeChildPath(baseDir, name);
          if (!full) continue;
          try {
            const st = await fsp.stat(full);
            if (st.isFile() && st.size > 0) {
              return { absPath: full, filename: name, mtimeMs: st.mtimeMs, sizeBytes: st.size };
            }
          } catch {
            // continue
          }
        }
      }
    }
  }

  return findSharedBrandLogo(ctx);
}

async function listAudioFilesInDir(
  dirPath: string,
  projectSlug: string,
  probeDuration?: (absPath: string) => Promise<number | null | undefined>
): Promise<ProjectBrandMusicTrack[]> {
  let entries: string[] = [];
  try {
    entries = await fsp.readdir(dirPath);
  } catch {
    return [];
  }
  const tracks: ProjectBrandMusicTrack[] = [];
  for (const name of entries.sort((a, b) => a.localeCompare(b))) {
    const ext = path.extname(name).toLowerCase();
    if (!ALLOWED_BRAND_MUSIC_EXTS.has(ext)) continue;
    const absPath = resolveSafeChildPath(dirPath, name);
    if (!absPath) continue;
    try {
      const st = await fsp.stat(absPath);
      if (!st.isFile() || st.size <= 0) continue;
      const cacheKey = `${absPath}:${st.size}:${Math.round(st.mtimeMs)}`;
      let durationSec = musicDurationCache.get(cacheKey);
      if (durationSec === undefined) {
        durationSec = probeDuration ? ((await probeDuration(absPath)) ?? 0) : 0;
        musicDurationCache.set(cacheKey, durationSec);
      }
      tracks.push({
        filename: name,
        path: absPath,
        durationSec,
        sizeBytes: st.size,
        url: `/api/brand/music/${encodeURIComponent(name)}?projectSlug=${encodeURIComponent(projectSlug)}`,
      });
    } catch {
      continue;
    }
  }
  return tracks;
}

export async function listProjectMusicTracks(
  ctx: BrandStoreContext,
  projectSlug: string,
  probeDuration?: (absPath: string) => Promise<number | null | undefined>
): Promise<ProjectBrandMusicTrack[]> {
  const paths = resolveProjectBrandPaths(ctx, projectSlug);
  if (!paths) return [];

  // Primary: strictly projects/<slug>/media/music/
  const ownTracks = await listAudioFilesInDir(paths.musicDir, paths.projectSlug, probeDuration);
  if (ownTracks.length > 0) {
    return ownTracks;
  }

  // Legacy Gobeklitepe backwards compatibility ONLY (read-only fallback if its own media/music/ is empty)
  if (isLegacyGobeklitepeSlug(paths.projectSlug)) {
    return listAudioFilesInDir(ctx.brandMusicDir, paths.projectSlug, probeDuration);
  }

  // All other projects: 100% isolated empty list (brand-assets/music/ is NEVER listed!)
  return [];
}

export function resolveProjectMusicTrackPath(
  ctx: BrandStoreContext,
  projectSlug: string,
  rawFilename: string
): string | null {
  const paths = resolveProjectBrandPaths(ctx, projectSlug);
  if (!paths) return null;
  const cleanName = path.basename(String(rawFilename || '').trim());
  if (!cleanName || cleanName.includes('..') || cleanName.includes('/') || cleanName.includes('\\')) {
    return null;
  }

  const inMediaMusic = resolveSafeChildPath(paths.musicDir, cleanName);
  if (inMediaMusic && fs.existsSync(inMediaMusic)) {
    return inMediaMusic;
  }

  const inLegacyProjMusic = resolveSafeChildPath(paths.legacyProjectMusicDir, cleanName);
  if (inLegacyProjMusic && fs.existsSync(inLegacyProjMusic)) {
    return inLegacyProjMusic;
  }

  if (isLegacyGobeklitepeSlug(paths.projectSlug)) {
    const inLegacyBrandMusic = resolveSafeChildPath(ctx.brandMusicDir, cleanName);
    if (inLegacyBrandMusic && fs.existsSync(inLegacyBrandMusic)) {
      return inLegacyBrandMusic;
    }
  }

  return null;
}

export async function saveProjectMusicTrack(
  ctx: BrandStoreContext,
  projectSlug: string,
  params: {
    filename: string;
    contentType?: string;
    data: Buffer;
    probeDuration?: (absPath: string) => Promise<number | null | undefined>;
  }
): Promise<{
  track: ProjectBrandMusicTrack;
  defaults: PersistedBrandConfig;
}> {
  const paths = resolveProjectBrandPaths(ctx, projectSlug);
  if (!paths) {
    throw new Error('Geçersiz projectSlug.');
  }
  if (!Buffer.isBuffer(params.data) || params.data.length === 0) {
    throw new Error('Boş müzik dosyası gönderildi.');
  }

  const contentType = String(params.contentType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const extFromName = path.extname(params.filename).toLowerCase();
  const extFromMime = AUDIO_EXT_BY_MIME[contentType] || '';
  const chosenExt = ALLOWED_BRAND_MUSIC_EXTS.has(extFromName)
    ? extFromName
    : ALLOWED_BRAND_MUSIC_EXTS.has(extFromMime)
      ? extFromMime
      : '';
  if (!chosenExt) {
    throw new Error(
      'Desteklenmeyen müzik formatı. Lütfen .mp3, .wav veya .m4a dosyası seçin.'
    );
  }

  await fsp.mkdir(paths.musicDir, { recursive: true });

  const rawStem = path.basename(params.filename, extFromName || chosenExt);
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
  let targetPath = resolveSafeChildPath(paths.musicDir, safeFilename);
  if (!targetPath) {
    throw new Error('Güvenli olmayan müzik yolu.');
  }
  if (fs.existsSync(targetPath)) {
    safeFilename = `${cleanStem}_${Date.now().toString(36).slice(-4)}${chosenExt}`;
    targetPath = resolveSafeChildPath(paths.musicDir, safeFilename);
    if (!targetPath) {
      throw new Error('Güvenli olmayan müzik yolu.');
    }
  }

  await fsp.writeFile(targetPath, params.data);
  const st = await fsp.stat(targetPath);
  const durationSec = params.probeDuration ? ((await params.probeDuration(targetPath)) ?? 0) : 0;
  const cacheKey = `${targetPath}:${st.size}:${Math.round(st.mtimeMs)}`;
  musicDurationCache.set(cacheKey, durationSec);

  const prevRes = await readProjectBrandConfig(ctx, paths.projectSlug);
  const nextCfg: PersistedBrandConfig = {
    ...prevRes.config,
    musicTracks: prevRes.config.musicTracks.includes(safeFilename)
      ? prevRes.config.musicTracks
      : [...prevRes.config.musicTracks, safeFilename],
    musicEnabled: true,
  };
  await writeProjectBrandConfig(ctx, paths.projectSlug, nextCfg);

  return {
    track: {
      filename: safeFilename,
      path: targetPath,
      durationSec,
      sizeBytes: st.size,
      url: `/api/brand/music/${encodeURIComponent(safeFilename)}?projectSlug=${encodeURIComponent(paths.projectSlug)}`,
    },
    defaults: nextCfg,
  };
}

export async function deleteProjectMusicTrack(
  ctx: BrandStoreContext,
  projectSlug: string,
  rawFilename: string
): Promise<{ deleted: string; defaults: PersistedBrandConfig }> {
  const paths = resolveProjectBrandPaths(ctx, projectSlug);
  if (!paths) {
    throw new Error('Geçersiz projectSlug.');
  }
  const cleanName = path.basename(String(rawFilename || '').trim());
  if (!cleanName || cleanName.includes('..') || cleanName.includes('/') || cleanName.includes('\\')) {
    throw new Error('Geçersiz müzik dosya adı.');
  }

  // Strictly delete ONLY inside projects/<slug>/media/music/ (never touch legacy brand-assets/music/)
  const absPath = resolveSafeChildPath(paths.musicDir, cleanName);
  if (!absPath) {
    throw new Error('Güvenli olmayan müzik yolu.');
  }
  if (fs.existsSync(absPath)) {
    await fsp.unlink(absPath);
  }

  const prevRes = await readProjectBrandConfig(ctx, paths.projectSlug);
  const remainingTracks = prevRes.config.musicTracks.filter(
    (item) => path.basename(item) !== cleanName
  );
  const nextCfg: PersistedBrandConfig = {
    ...prevRes.config,
    musicTracks: remainingTracks,
    ...(remainingTracks.length === 0 ? { musicEnabled: false } : {}),
  };
  await writeProjectBrandConfig(ctx, paths.projectSlug, nextCfg);

  return {
    deleted: cleanName,
    defaults: nextCfg,
  };
}

export async function getProjectBrandStatus(
  ctx: BrandStoreContext,
  projectSlug?: string,
  opts?: {
    studioDefaults?: BrandStatusStudioDefaultsInput;
    probeDuration?: (absPath: string) => Promise<number | null | undefined>;
  }
): Promise<ProjectBrandStatusResult> {
  await ensureSharedBrandDirs(ctx);
  const cleanSlug = String(projectSlug || '').trim();
  const sd = opts?.studioDefaults?.defaults;
  const sdOverrides = opts?.studioDefaults?.rawOverrides || {};
  const studioDefaultChannelName = pickFirstRealBrandChannelName(
    typeof sdOverrides.channelName === 'string' ? sdOverrides.channelName : undefined,
    typeof sd?.channelName === 'string' ? sd.channelName : undefined
  );

  // Global status (no projectSlug): ONLY shared logo + channel intro/outro defaults, 0 music tracks!
  if (!cleanSlug) {
    const [globalRes, globalAltChannel, logo] = await Promise.all([
      readGlobalBrandConfig(ctx),
      readAlternateBrandChannelName(ctx.brandAssetsDir),
      findSharedBrandLogo(ctx),
    ]);
    const prefIntro =
      typeof sdOverrides.brandIntroEnabled === 'boolean'
        ? sdOverrides.brandIntroEnabled
        : globalRes.exists
          ? globalRes.config.introEnabled
          : (sd?.brandIntroEnabled ?? true);
    const prefOutro =
      typeof sdOverrides.brandOutroEnabled === 'boolean'
        ? sdOverrides.brandOutroEnabled
        : globalRes.exists
          ? globalRes.config.outroEnabled
          : (sd?.brandOutroEnabled ?? true);
    const resolvedGlobalChannel = pickFirstRealBrandChannelName(
      globalRes.config.channelName,
      globalAltChannel,
      studioDefaultChannelName
    );
    const cleanGlobalDefaults: PersistedBrandConfig = { ...globalRes.config };
    if (resolvedGlobalChannel) {
      cleanGlobalDefaults.channelName = resolvedGlobalChannel;
    } else if (!isValidRealChannelName(cleanGlobalDefaults.channelName)) {
      delete cleanGlobalDefaults.channelName;
    }

    return {
      ok: true,
      hasProjectBrandConfig: false,
      hasLogo: Boolean(logo),
      logoUrl: logo ? `/api/brand/logo?v=${Math.round(logo.mtimeMs)}` : null,
      logoFilename: logo?.filename || null,
      channelName: resolvedGlobalChannel || null,
      musicTracks: [],
      defaults: {
        ...cleanGlobalDefaults,
        introEnabled: Boolean(logo) ? prefIntro : false,
        introSec:
          typeof sdOverrides.brandIntroSec === 'number'
            ? sdOverrides.brandIntroSec
            : globalRes.config.introSec,
        introPlacement:
          sdOverrides.brandIntroPlacement === 'start' ||
          sdOverrides.brandIntroPlacement === 'after_hook'
            ? sdOverrides.brandIntroPlacement
            : globalRes.config.introPlacement,
        chapterPauseSec:
          typeof sdOverrides.chapterPauseSec === 'number' &&
          Number.isFinite(sdOverrides.chapterPauseSec)
            ? Math.round(Math.max(0, Math.min(5, sdOverrides.chapterPauseSec)) * 10) / 10
            : globalRes.exists
              ? globalRes.config.chapterPauseSec
              : (sd?.chapterPauseSec ?? 3),
        outroEnabled: Boolean(logo) ? prefOutro : false,
        outroSec:
          typeof sdOverrides.brandOutroSec === 'number'
            ? sdOverrides.brandOutroSec
            : globalRes.config.outroSec,
        musicEnabled: false,
        musicDuckDb:
          typeof sdOverrides.brandMusicDuckDb === 'number'
            ? sdOverrides.brandMusicDuckDb
            : globalRes.config.musicDuckDb,
        musicTracks: [],
      },
    };
  }

  if (!isSafeBrandProjectSlug(cleanSlug)) {
    throw new Error('Geçersiz projectSlug.');
  }

  const paths = resolveProjectBrandPaths(ctx, cleanSlug);
  const [musicTracks, projConfigRes, globalRes, projAltChannel, globalAltChannel, timelineChannel] =
    await Promise.all([
      listProjectMusicTracks(ctx, cleanSlug, opts?.probeDuration),
      readProjectBrandConfig(ctx, cleanSlug),
      readGlobalBrandConfig(ctx),
      paths ? readAlternateBrandChannelName(paths.projectDir) : Promise.resolve(undefined),
      readAlternateBrandChannelName(ctx.brandAssetsDir),
      paths ? readProjectTimelineChannelName(paths.projectDir) : Promise.resolve(undefined),
    ]);

  const cfg = projConfigRes.config;
  const logo = await findProjectOrSharedBrandLogo(ctx, cleanSlug, cfg.logoFilename);
  const availableNames = new Set(musicTracks.map((t) => t.filename));
  const cleanSelectedTracks = cfg.musicTracks.filter((name) =>
    availableNames.has(path.basename(name))
  );
  const resolvedChannelName = pickFirstRealBrandChannelName(
    cfg.channelName,
    projAltChannel,
    globalRes.config.channelName,
    globalAltChannel,
    studioDefaultChannelName,
    timelineChannel
  );
  const cleanProjDefaults: PersistedBrandConfig = { ...cfg };
  if (resolvedChannelName) {
    cleanProjDefaults.channelName = resolvedChannelName;
  } else if (!isValidRealChannelName(cleanProjDefaults.channelName)) {
    delete cleanProjDefaults.channelName;
  }

  return {
    ok: true,
    projectSlug: cleanSlug,
    hasProjectBrandConfig: projConfigRes.exists,
    hasLogo: Boolean(logo),
    logoUrl: logo
      ? `/api/brand/logo?projectSlug=${encodeURIComponent(cleanSlug)}&v=${Math.round(logo.mtimeMs)}`
      : null,
    logoFilename: logo?.filename || null,
    channelName: resolvedChannelName || null,
    musicTracks,
    defaults: {
      ...cleanProjDefaults,
      introEnabled: Boolean(logo) ? cfg.introEnabled : false,
      outroEnabled: Boolean(logo) ? cfg.outroEnabled : false,
      musicEnabled: musicTracks.length > 0 ? cfg.musicEnabled : false,
      musicTracks: cleanSelectedTracks,
    },
  };
}

export function resolveRenderMusicTracksForProject(
  ctx: BrandStoreContext,
  projectSlug: string,
  projectDir: string,
  rawTracks: unknown[],
  detectCrossProjectLeak: (
    raw: string,
    projDir: string,
    slug: string
  ) => { isCrossProject: boolean }
): string[] {
  const paths = resolveProjectBrandPaths(ctx, projectSlug);
  const allowLegacyBrandMusic = isLegacyGobeklitepeSlug(projectSlug);
  const resolvedProjectRoot = path.resolve(projectDir);
  const resolvedBrandMusicRoot = path.resolve(ctx.brandMusicDir);

  return rawTracks
    .map((entry) => {
      const rawTrack = String(entry || '').trim();
      if (!rawTrack) return '';
      if (detectCrossProjectLeak(rawTrack, projectDir, projectSlug).isCrossProject) {
        return '';
      }
      const base = path.basename(rawTrack);
      // 1) Strictly prefer projects/<slug>/media/music/<basename>
      if (paths) {
        const inMediaMusic = resolveSafeChildPath(paths.musicDir, base);
        if (inMediaMusic && fs.existsSync(inMediaMusic)) {
          return inMediaMusic;
        }
        const inLegacyProjMusic = resolveSafeChildPath(paths.legacyProjectMusicDir, base);
        if (inLegacyProjMusic && fs.existsSync(inLegacyProjMusic)) {
          return inLegacyProjMusic;
        }
      }
      // 2) Relative path inside this project directory
      if (!path.isAbsolute(rawTrack)) {
        const inProj = resolveSafeChildPath(projectDir, rawTrack);
        if (inProj && fs.existsSync(inProj)) {
          return inProj;
        }
      } else {
        // 3) Absolute path ONLY if inside THIS projectDir (or legacy brand-assets/music for Gobeklitepe ONLY)
        const absResolved = path.resolve(rawTrack);
        const insideProject =
          absResolved === resolvedProjectRoot ||
          absResolved.startsWith(resolvedProjectRoot + path.sep);
        const insideLegacyBrandMusic =
          allowLegacyBrandMusic &&
          (absResolved === resolvedBrandMusicRoot ||
            absResolved.startsWith(resolvedBrandMusicRoot + path.sep));
        if ((insideProject || insideLegacyBrandMusic) && fs.existsSync(absResolved)) {
          return absResolved;
        }
      }
      // 4) Legacy Gobeklitepe fallback ONLY
      if (allowLegacyBrandMusic) {
        const inBrandMusic = resolveSafeChildPath(ctx.brandMusicDir, base);
        if (inBrandMusic && fs.existsSync(inBrandMusic)) {
          return inBrandMusic;
        }
      }
      return '';
    })
    .filter(Boolean);
}
