import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export type StudioKineticSubtitleMode = 'off' | 'highlights' | 'all';
export type StudioBrandIntroPlacement = 'after_hook' | 'start';
export type StudioAtmosphereFxMode = 'off' | 'subtle' | 'vivid';
export type StudioLlmProviderMode =
  | 'gemini'
  | 'custom_openai'
  | 'custom_with_gemini_fallback'
  | 'gemini_with_custom_fallback';

export const DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC = 2.2;

export function clampChapterSilenceThresholdSec(val: unknown): number {
  if (val === null || val === undefined || typeof val === 'boolean') {
    return DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC;
  }
  if (typeof val === 'string' && val.trim() === '') {
    return DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC;
  }
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC;
  return Number(Math.max(1.0, Math.min(4.0, n)).toFixed(2));
}

export const DEFAULT_SUBTITLE_SYNC_OFFSET_SEC = 0.22;

export function clampSubtitleSyncOffsetSec(val: unknown): number {
  if (val === null || val === undefined || typeof val === 'boolean') {
    return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC;
  }
  if (typeof val === 'string' && val.trim() === '') {
    return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC;
  }
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC;
  const clamped = Number(Math.max(-0.6, Math.min(0.6, n)).toFixed(2));
  return Object.is(clamped, -0) ? 0 : clamped;
}

export interface StudioDefaults {
  kineticSubtitleMode: StudioKineticSubtitleMode;
  subtitleSyncOffsetSec?: number;
  chaptersEnabled: boolean;
  ambientAudioEnabled: boolean;
  syntheticSfxEnabled: boolean;
  realSfxEnabled: boolean;
  realSfxMasterDb: number;
  brandIntroEnabled: boolean;
  brandIntroSec: number;
  brandIntroPlacement?: StudioBrandIntroPlacement;
  chapterPauseSec?: number;
  chapterSilenceThresholdSec?: number;
  brandOutroEnabled: boolean;
  brandOutroSec: number;
  brandMusicEnabled: boolean;
  brandMusicDuckDb: number;
  youtubeCtaEnabled: boolean;
  atmosphereFxMode?: StudioAtmosphereFxMode;
  ambienceAudioEnabled?: boolean;
  enableMicroSfx?: boolean;
  zoomRate: number; // percent per second, e.g. 0.25 => 0.25%/sn (0.0025 decimal/sn)
  playerVolume: number; // 0..1
  playerMuted: boolean;
  // Optional non-secret channel/editor preferences that also survive resets
  burnSubtitles?: boolean;
  subtitleSourceMode?: 'selective' | 'full';
  aiVideoAudioVolumeDb?: number;
  sfxVolumeDb?: number;
  brandOutroTitle?: string;
  brandOutroSubtitle?: string;
  channelName?: string;
  ctaFarewellText?: string;
  llmProvider?: StudioLlmProviderMode;
  alignmentModel?: string;
  customLlmBaseUrl?: string;
  customLlmModel?: string;
  allowFlashFallback?: boolean;
  updatedAt?: string;
}

export const DEFAULT_STUDIO_DEFAULTS: Readonly<StudioDefaults> = Object.freeze({
  kineticSubtitleMode: 'highlights',
  subtitleSyncOffsetSec: DEFAULT_SUBTITLE_SYNC_OFFSET_SEC,
  chaptersEnabled: true,
  ambientAudioEnabled: true,
  syntheticSfxEnabled: false,
  realSfxEnabled: true,
  realSfxMasterDb: -14,
  brandIntroEnabled: true,
  brandIntroSec: 5,
  brandIntroPlacement: 'after_hook',
  chapterPauseSec: 3,
  chapterSilenceThresholdSec: DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC,
  brandOutroEnabled: true,
  brandOutroSec: 10,
  brandMusicEnabled: true,
  brandMusicDuckDb: -24,
  youtubeCtaEnabled: true,
  atmosphereFxMode: 'subtle',
  ambienceAudioEnabled: true,
  enableMicroSfx: true,
  zoomRate: 0.65,
  playerVolume: 1.0,
  playerMuted: false,
  alignmentModel: 'gemini-4-helium',
  allowFlashFallback: true,
});

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeZoomRate(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  // Support legacy decimal-per-second inputs (e.g. 0.0065 -> 0.65)
  const asPct = n < 0.05 ? n * 100 : n;
  return Number(Math.max(0.1, Math.min(1.2, asPct)).toFixed(4));
}

function sanitizeOptionalString(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  return val.trim().slice(0, maxLen);
}

export function sanitizeStudioDefaultsPatch(
  raw: unknown
): Partial<StudioDefaults> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  const out: Partial<StudioDefaults> = {};

  if (
    obj.kineticSubtitleMode === 'off' ||
    obj.kineticSubtitleMode === 'highlights' ||
    obj.kineticSubtitleMode === 'all'
  ) {
    out.kineticSubtitleMode = obj.kineticSubtitleMode;
  }
  if (obj.subtitleSyncOffsetSec !== undefined) {
    const n = Number(obj.subtitleSyncOffsetSec);
    if (Number.isFinite(n)) {
      out.subtitleSyncOffsetSec = clampSubtitleSyncOffsetSec(n);
    }
  }
  if (typeof obj.chaptersEnabled === 'boolean') {
    out.chaptersEnabled = obj.chaptersEnabled;
  }
  if (typeof obj.ambientAudioEnabled === 'boolean') {
    out.ambientAudioEnabled = obj.ambientAudioEnabled;
  }
  if (typeof obj.syntheticSfxEnabled === 'boolean') {
    out.syntheticSfxEnabled = obj.syntheticSfxEnabled;
  }
  if (typeof obj.realSfxEnabled === 'boolean') {
    out.realSfxEnabled = obj.realSfxEnabled;
  }
  if (obj.realSfxMasterDb !== undefined) {
    const n = Number(obj.realSfxMasterDb);
    if (Number.isFinite(n)) {
      out.realSfxMasterDb = Math.round(Math.max(-24, Math.min(-6, n)));
    }
  }
  if (typeof obj.brandIntroEnabled === 'boolean') {
    out.brandIntroEnabled = obj.brandIntroEnabled;
  }
  if (obj.brandIntroSec !== undefined) {
    const n = Number(obj.brandIntroSec);
    if (Number.isFinite(n)) {
      out.brandIntroSec = Math.round(Math.max(3, Math.min(8, n)) * 10) / 10;
    }
  }
  if (obj.brandIntroPlacement === 'after_hook' || obj.brandIntroPlacement === 'start') {
    out.brandIntroPlacement = obj.brandIntroPlacement;
  }
  if (obj.chapterPauseSec !== undefined) {
    const n = Number(obj.chapterPauseSec);
    if (Number.isFinite(n)) {
      out.chapterPauseSec = Math.round(Math.max(0, Math.min(5, n)) * 10) / 10;
    }
  }
  if (obj.chapterSilenceThresholdSec !== undefined) {
    const n = Number(obj.chapterSilenceThresholdSec);
    if (Number.isFinite(n)) {
      out.chapterSilenceThresholdSec = clampChapterSilenceThresholdSec(n);
    }
  }
  if (typeof obj.brandOutroEnabled === 'boolean') {
    out.brandOutroEnabled = obj.brandOutroEnabled;
  }
  if (obj.brandOutroSec !== undefined) {
    const n = Number(obj.brandOutroSec);
    if (Number.isFinite(n)) {
      out.brandOutroSec = Math.round(Math.max(5, Math.min(15, n)) * 10) / 10;
    }
  }
  if (typeof obj.brandMusicEnabled === 'boolean') {
    out.brandMusicEnabled = obj.brandMusicEnabled;
  }
  if (typeof obj.youtubeCtaEnabled === 'boolean') {
    out.youtubeCtaEnabled = obj.youtubeCtaEnabled;
  }
  if (
    obj.atmosphereFxMode === 'off' ||
    obj.atmosphereFxMode === 'subtle' ||
    obj.atmosphereFxMode === 'vivid'
  ) {
    out.atmosphereFxMode = obj.atmosphereFxMode;
  }
  if (typeof obj.ambienceAudioEnabled === 'boolean') {
    out.ambienceAudioEnabled = obj.ambienceAudioEnabled;
  }
  if (typeof obj.enableMicroSfx === 'boolean') {
    out.enableMicroSfx = obj.enableMicroSfx;
  }
  if (obj.brandMusicDuckDb !== undefined) {
    const n = Number(obj.brandMusicDuckDb);
    if (Number.isFinite(n)) {
      out.brandMusicDuckDb = Math.round(Math.max(-30, Math.min(-18, n)));
    }
  }
  if (obj.zoomRate !== undefined) {
    const n = Number(obj.zoomRate);
    if (Number.isFinite(n) && n > 0) {
      out.zoomRate = normalizeZoomRate(n, DEFAULT_STUDIO_DEFAULTS.zoomRate);
    }
  }
  if (obj.playerVolume !== undefined) {
    const n = Number(obj.playerVolume);
    if (Number.isFinite(n)) {
      out.playerVolume = Number(Math.max(0, Math.min(1, n)).toFixed(3));
    }
  }
  if (typeof obj.playerMuted === 'boolean') {
    out.playerMuted = obj.playerMuted;
  }

  // Optional non-secret channel/editor preferences
  if (typeof obj.burnSubtitles === 'boolean') {
    out.burnSubtitles = obj.burnSubtitles;
  }
  if (obj.subtitleSourceMode === 'selective' || obj.subtitleSourceMode === 'full') {
    out.subtitleSourceMode = obj.subtitleSourceMode;
  }
  if (obj.aiVideoAudioVolumeDb !== undefined) {
    const n = Number(obj.aiVideoAudioVolumeDb);
    if (Number.isFinite(n)) {
      out.aiVideoAudioVolumeDb = Math.round(Math.max(-36, Math.min(0, n)));
    }
  }
  if (obj.sfxVolumeDb !== undefined) {
    const n = Number(obj.sfxVolumeDb);
    if (Number.isFinite(n)) {
      out.sfxVolumeDb = Math.round(Math.max(-36, Math.min(0, n)));
    }
  }
  const outroTitle = sanitizeOptionalString(obj.brandOutroTitle, 120);
  if (outroTitle !== undefined) out.brandOutroTitle = outroTitle;
  const outroSubtitle = sanitizeOptionalString(obj.brandOutroSubtitle, 160);
  if (outroSubtitle !== undefined) out.brandOutroSubtitle = outroSubtitle;
  const channelName = sanitizeOptionalString(
    obj.channelName ?? obj.channel_name ?? obj.brandName ?? obj.brand_name ?? obj.channelTitle,
    80
  );
  if (channelName !== undefined) out.channelName = channelName;
  const ctaFarewellText = sanitizeOptionalString(obj.ctaFarewellText, 120);
  if (ctaFarewellText !== undefined) out.ctaFarewellText = ctaFarewellText;

  if (
    obj.llmProvider === 'gemini' ||
    obj.llmProvider === 'custom_openai' ||
    obj.llmProvider === 'custom_with_gemini_fallback' ||
    obj.llmProvider === 'gemini_with_custom_fallback'
  ) {
    out.llmProvider = obj.llmProvider;
  }
  const alignmentModel = sanitizeOptionalString(obj.alignmentModel, 120);
  if (alignmentModel !== undefined) out.alignmentModel = alignmentModel;
  const customLlmBaseUrl = sanitizeOptionalString(obj.customLlmBaseUrl, 300);
  if (customLlmBaseUrl !== undefined) out.customLlmBaseUrl = customLlmBaseUrl;
  const customLlmModel = sanitizeOptionalString(obj.customLlmModel, 160);
  if (customLlmModel !== undefined) out.customLlmModel = customLlmModel;
  if (typeof obj.allowFlashFallback === 'boolean') {
    out.allowFlashFallback = obj.allowFlashFallback;
  }

  return out;
}

export function mergeWithStudioDefaults(
  rawPersisted?: unknown,
  rawPatch?: unknown
): StudioDefaults {
  const basePatch = sanitizeStudioDefaultsPatch(rawPersisted);
  const nextPatch = sanitizeStudioDefaultsPatch(rawPatch);
  const merged: StudioDefaults = {
    ...DEFAULT_STUDIO_DEFAULTS,
    ...basePatch,
    ...nextPatch,
  };

  // Final defensive clamping
  merged.realSfxMasterDb = Math.round(
    clampNumber(merged.realSfxMasterDb, -24, -6, DEFAULT_STUDIO_DEFAULTS.realSfxMasterDb)
  );
  merged.brandIntroSec =
    Math.round(clampNumber(merged.brandIntroSec, 3, 8, DEFAULT_STUDIO_DEFAULTS.brandIntroSec) * 10) /
    10;
  merged.chapterPauseSec =
    Math.round(
      clampNumber(merged.chapterPauseSec, 0, 5, DEFAULT_STUDIO_DEFAULTS.chapterPauseSec ?? 3) * 10
    ) / 10;
  merged.chapterSilenceThresholdSec = clampChapterSilenceThresholdSec(
    merged.chapterSilenceThresholdSec
  );
  merged.subtitleSyncOffsetSec = clampSubtitleSyncOffsetSec(merged.subtitleSyncOffsetSec);
  merged.brandOutroSec =
    Math.round(
      clampNumber(merged.brandOutroSec, 5, 15, DEFAULT_STUDIO_DEFAULTS.brandOutroSec) * 10
    ) / 10;
  merged.brandMusicDuckDb = Math.round(
    clampNumber(merged.brandMusicDuckDb, -30, -18, DEFAULT_STUDIO_DEFAULTS.brandMusicDuckDb)
  );
  merged.zoomRate = normalizeZoomRate(merged.zoomRate, DEFAULT_STUDIO_DEFAULTS.zoomRate);
  merged.playerVolume = Number(
    clampNumber(merged.playerVolume, 0, 1, DEFAULT_STUDIO_DEFAULTS.playerVolume).toFixed(3)
  );

  return merged;
}

export async function readRawStudioDefaultsFile(
  filePath: string
): Promise<{ exists: boolean; raw: Partial<StudioDefaults> }> {
  try {
    const content = await fsp.readFile(filePath, 'utf-8');
    if (!content.trim()) return { exists: true, raw: {} };
    const parsed = JSON.parse(content.replace(/^\uFEFF/, '')) as unknown;
    return { exists: true, raw: sanitizeStudioDefaultsPatch(parsed) };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') {
      return { exists: false, raw: {} };
    }
    return { exists: false, raw: {} };
  }
}

export async function readStudioDefaults(filePath: string): Promise<{
  defaults: StudioDefaults;
  hasPersistedFile: boolean;
  rawOverrides: Partial<StudioDefaults>;
}> {
  const { exists, raw } = await readRawStudioDefaultsFile(filePath);
  return {
    defaults: mergeWithStudioDefaults(raw),
    hasPersistedFile: exists,
    rawOverrides: raw,
  };
}

export async function updateStudioDefaults(
  filePath: string,
  partialPatch: unknown
): Promise<StudioDefaults> {
  const { raw: existingRaw } = await readRawStudioDefaultsFile(filePath);
  const sanitizedPatch = sanitizeStudioDefaultsPatch(partialPatch);
  const nextMerged: StudioDefaults = {
    ...mergeWithStudioDefaults(existingRaw, sanitizedPatch),
    updatedAt: new Date().toISOString(),
  };

  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });

  // Atomic write via unique temp file in the same directory
  const tmpFile = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  await fsp.writeFile(tmpFile, JSON.stringify(nextMerged, null, 2) + '\n', 'utf-8');
  try {
    await fsp.rename(tmpFile, filePath);
  } catch {
    // Windows fallback when destination is briefly locked by an AV/reader
    await fsp.copyFile(tmpFile, filePath);
    await fsp.unlink(tmpFile).catch(() => undefined);
  }
  return nextMerged;
}

export function readStudioDefaultsSync(filePath: string): {
  defaults: StudioDefaults;
  hasPersistedFile: boolean;
} {
  try {
    if (!fs.existsSync(filePath)) {
      return { defaults: { ...DEFAULT_STUDIO_DEFAULTS }, hasPersistedFile: false };
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '')) as unknown;
    return { defaults: mergeWithStudioDefaults(raw), hasPersistedFile: true };
  } catch {
    return { defaults: { ...DEFAULT_STUDIO_DEFAULTS }, hasPersistedFile: false };
  }
}
