/**
 * v5.0.8: Pure mathematical & timeline resolution helpers for the Live Documentary Player (0 sn Render).
 * Kept DOM-free so both the React cinema player and automated Node/TS tests share one source of truth.
 */

import {
  MAX_SCENE_EXTRA_SFX,
  type AutoSfxPlanPreviewItem,
  type BrandMusicTrackInfo,
  type ChapterTitleEntry,
  type RealSfxEvent,
  type TimelineScene,
  type TranscriptSegment,
} from '../types/editor';
import { lookupUserSfxDefaultDbForRealSfx } from './sfxMatcher';
import { resolveEffectiveSceneSfxPath } from './sfxPlanner';

export interface LiveSubtitleCue {
  id: number;
  startSec: number;
  endSec: number;
  text: string;
}

export interface ActiveSceneSnapshot {
  index: number;
  scene: TimelineScene;
  localTimeSec: number;
  durationSec: number;
  progress: number;
  nextIndex: number | null;
  nextScene: TimelineScene | null;
  /** 0 when fully showing current scene, ramps 0 -> 1 across the last `dissolveDurationSec` */
  dissolveAlpha: number;
}

export interface SceneJumpTarget {
  targetIndex: number;
  orderNumber: number;
  seekSec: number;
  scene: TimelineScene;
}

export interface EffectiveLiveSfxPlan {
  active: boolean;
  source: 'custom' | 'auto' | 'muted' | 'none';
  filePath?: string;
  label?: string;
  categoryId?: string;
  volumeDb: number;
  linearGain: number;
  fadeInSec: number;
  fadeOutSec: number;
}

export interface EffectiveLiveSfxTrack {
  key: string;
  layer: 'primary' | 'extra';
  extraIndex?: number;
  source: 'custom' | 'auto' | 'extra';
  filePath: string;
  previewUrl: string;
  label: string;
  categoryId?: string;
  volumeDb: number;
  linearGain: number;
  fadeInSec: number;
  fadeOutSec: number;
}

export interface ResolveSceneLiveSfxListParams {
  scene: TimelineScene | undefined | null;
  sceneIndex: number;
  matchedRealSfxByIndex: Map<number, RealSfxEvent>;
  userDefaults?: Record<string, number> | null;
  autoSfxMatch?: AutoSfxPlanPreviewItem | null;
}

/**
 * Converts decibels (`-60..+6 dB`) into Web Audio linear amplitude gain (`10^(dB/20)`).
 * Values <= -60 dB smoothly return 0 to guarantee total silence.
 */
export function dbToLinearGain(db: number): number {
  if (!Number.isFinite(db)) return 0;
  if (db <= -60) return 0;
  const clamped = Math.max(-60, Math.min(6, db));
  return Math.pow(10, clamped / 20);
}

/**
 * Parses an SRT timestamp (`HH:MM:SS,mmm` or `HH:MM:SS.mmm`) into seconds.
 */
export function parseSrtTimestampToSec(raw: string): number {
  const m = String(raw || '')
    .trim()
    .match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return NaN;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = Number(m[4].padEnd(3, '0'));
  if (![h, min, sec, ms].every(Number.isFinite)) return NaN;
  return h * 3600 + min * 60 + sec + ms / 1000;
}

/**
 * Parses raw `.srt` text into sorted `LiveSubtitleCue[]`.
 */
export function parseSrtText(srtText: string): LiveSubtitleCue[] {
  const normalized = String(srtText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];
  const blocks = normalized.split(/\n{2,}/);
  const cues: LiveSubtitleCue[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const lines = blocks[i]
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) continue;
    const tsIdx = lines.findIndex((l) => l.includes('-->'));
    if (tsIdx < 0) continue;
    const [rawStart, rawEnd] = lines[tsIdx].split('-->').map((s) => s.trim().split(/\s+/)[0]);
    const startSec = parseSrtTimestampToSec(rawStart);
    const endSec = parseSrtTimestampToSec(rawEnd);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) continue;
    const text = lines
      .slice(tsIdx + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (!text) continue;
    cues.push({
      id: cues.length + 1,
      startSec,
      endSec,
      text,
    });
  }
  return cues.sort((a, b) => a.startSec - b.startSec);
}

/**
 * Converts project `TranscriptSegment[]` into `LiveSubtitleCue[]`.
 */
export function subtitleSegmentsToLiveCues(segments?: TranscriptSegment[] | null): LiveSubtitleCue[] {
  if (!Array.isArray(segments) || segments.length === 0) return [];
  return segments
    .filter((s) => s && Number.isFinite(s.startSec) && Number.isFinite(s.endSec) && s.endSec > s.startSec && String(s.text || '').trim().length > 0)
    .map((s, idx) => ({
      id: idx + 1,
      startSec: s.startSec,
      endSec: s.endSec,
      text: String(s.text).trim(),
    }))
    .sort((a, b) => a.startSec - b.startSec);
}

/**
 * Finds the active subtitle cue at `currentTimeSec` honoring `subtitleSyncOffsetSec`
 * (identical shift semantics to `render_v2.py`: effective cue window is `[startSec + offset, endSec + offset]`).
 */
export function findActiveSubtitleCue(
  cues: LiveSubtitleCue[],
  currentTimeSec: number,
  syncOffsetSec: number = 0
): LiveSubtitleCue | null {
  if (!Array.isArray(cues) || cues.length === 0 || !Number.isFinite(currentTimeSec)) return null;
  const offset = Number.isFinite(syncOffsetSec) ? syncOffsetSec : 0;
  for (let i = 0; i < cues.length; i += 1) {
    const c = cues[i];
    const effStart = Math.max(0, c.startSec + offset);
    const effEnd = Math.max(effStart, c.endSec + offset);
    if (currentTimeSec >= effStart && currentTimeSec <= effEnd) {
      return c;
    }
  }
  return null;
}

/**
 * Finds the active scene at `currentTimeSec` plus smooth cross-fade dissolve alpha into the next scene.
 */
export function findActiveSceneAtTime(
  scenes: TimelineScene[],
  currentTimeSec: number,
  dissolveDurationSec: number = 0.8
): ActiveSceneSnapshot | null {
  if (!Array.isArray(scenes) || scenes.length === 0) return null;
  const t = Math.max(0, Number.isFinite(currentTimeSec) ? currentTimeSec : 0);

  let idx = scenes.length - 1;
  for (let i = 0; i < scenes.length; i += 1) {
    const sc = scenes[i];
    if (t >= sc.startSec && t < sc.endSec) {
      idx = i;
      break;
    }
    if (i === 0 && t < sc.startSec) {
      idx = 0;
      break;
    }
  }

  const scene = scenes[idx];
  const durationSec = Math.max(0.1, Number(scene.durationSec || scene.endSec - scene.startSec || 1));
  const localTimeSec = Math.max(0, Math.min(durationSec, t - scene.startSec));
  const progress = Math.max(0, Math.min(1, localTimeSec / durationSec));

  const nextIndex = idx + 1 < scenes.length ? idx + 1 : null;
  const nextScene = nextIndex !== null ? scenes[nextIndex] : null;
  const safeDissolve = Math.max(0, Math.min(2.0, Number.isFinite(dissolveDurationSec) ? dissolveDurationSec : 0.8));
  let dissolveAlpha = 0;
  if (nextScene && safeDissolve > 0.05 && durationSec > safeDissolve * 1.4) {
    const remaining = durationSec - localTimeSec;
    if (remaining <= safeDissolve && remaining >= 0) {
      dissolveAlpha = Math.max(0, Math.min(1, 1 - remaining / safeDissolve));
    }
  }

  return {
    index: idx,
    scene,
    localTimeSec,
    durationSec,
    progress,
    nextIndex,
    nextScene,
    dissolveAlpha,
  };
}

/**
 * v5.2.1: Resolves a safe jump target (`targetIndex`, `orderNumber`, `seekSec`, `scene`) for any scene index.
 * Adds `+0.02s` inside the scene start so boundary floating-point rounding never snaps back to the previous scene,
 * while guaranteeing `seekSec` never exceeds the scene's `endSec` (even on ultra-short scenes).
 */
export function resolveSceneJumpByIndex(
  scenes: TimelineScene[],
  targetIndex: number
): SceneJumpTarget | null {
  if (!Array.isArray(scenes) || scenes.length === 0) return null;
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= scenes.length) return null;
  const targetScene = scenes[targetIndex];
  if (!targetScene) return null;

  const rawStart = Number.isFinite(targetScene.startSec) ? Math.max(0, targetScene.startSec) : 0;
  const rawEnd =
    Number.isFinite(targetScene.endSec) && targetScene.endSec > rawStart
      ? targetScene.endSec
      : Number.isFinite(targetScene.durationSec) && targetScene.durationSec > 0
        ? rawStart + targetScene.durationSec
        : rawStart;
  const span = Math.max(0, rawEnd - rawStart);
  const desired = Math.max(0, rawStart + 0.02);
  const seekSec =
    rawEnd > rawStart
      ? desired < rawEnd
        ? desired
        : Math.max(rawStart, rawStart + span * 0.5)
      : rawStart;

  const orderNumber =
    typeof targetScene.orderNumber === 'number' && Number.isFinite(targetScene.orderNumber)
      ? targetScene.orderNumber
      : targetIndex + 1;

  return {
    targetIndex,
    orderNumber,
    seekSec,
    scene: targetScene,
  };
}

/**
 * v5.2.1: Resolves the previous or next scene jump target from `currentIndex`.
 * Returns `null` at boundaries (first scene + `prev`, last scene + `next`) or on empty timelines.
 */
export function resolveAdjacentSceneJumpTarget(
  scenes: TimelineScene[],
  currentIndex: number,
  direction: 'prev' | 'next'
): SceneJumpTarget | null {
  if (!Array.isArray(scenes) || scenes.length === 0) return null;
  if (!Number.isInteger(currentIndex)) return null;
  if (direction === 'prev' && currentIndex <= 0) return null;
  if (direction === 'next' && currentIndex >= scenes.length - 1) return null;
  const nextIndex = direction === 'prev' ? currentIndex - 1 : currentIndex + 1;
  return resolveSceneJumpByIndex(scenes, nextIndex);
}

/**
 * Computes a smooth GPU-composited CSS Ken Burns transform for still-image scenes.
 */
export function computeKenBurnsCssTransform(
  scene: Pick<TimelineScene, 'cameraMotion' | 'startScale' | 'endScale' | 'durationSec'>,
  progress: number,
  zoomSpeedPerSec: number = 0.0085
): string {
  const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  // Smooth cubic ease-in-out slightly blended with linear for documentary glide
  const eased = p * 0.75 + (p * p * (3 - 2 * p)) * 0.25;
  const motion = String(scene.cameraMotion || 'zoom_in').trim().toLowerCase();
  const dur = Math.max(1, Number(scene.durationSec || 6));
  const defaultDelta = Math.min(0.16, Math.max(0.04, zoomSpeedPerSec * dur));

  const rawStart = Number.isFinite(scene.startScale) ? Number(scene.startScale) : 1.0;
  const rawEnd = Number.isFinite(scene.endScale) ? Number(scene.endScale) : 1.0 + defaultDelta;

  let scale = rawStart + (rawEnd - rawStart) * eased;
  let txPct = 0;
  let tyPct = 0;

  if (motion === 'static') {
    scale = 1.0;
  } else if (motion === 'zoom_out' || motion === 'zoom_out_pan_left' || motion === 'zoom_out_pan_right') {
    const hi = Math.max(rawStart, rawEnd, 1.0 + defaultDelta);
    scale = hi - (hi - 1.0) * eased;
    if (motion === 'zoom_out_pan_left') txPct = 1.5 - 3.0 * eased;
    if (motion === 'zoom_out_pan_right') txPct = -1.5 + 3.0 * eased;
  } else if (motion === 'pan_left') {
    scale = Math.max(1.08, rawStart);
    txPct = 2.0 - 4.0 * eased;
  } else if (motion === 'pan_right') {
    scale = Math.max(1.08, rawStart);
    txPct = -2.0 + 4.0 * eased;
  } else if (motion === 'pan_up' || motion === 'tilt_up') {
    scale = Math.max(1.08, rawStart);
    tyPct = 1.8 - 3.6 * eased;
  } else if (motion === 'pan_down' || motion === 'tilt_down') {
    scale = Math.max(1.08, rawStart);
    tyPct = -1.8 + 3.6 * eased;
  } else if (motion === 'zoom_in_pan_left') {
    scale = 1.02 + defaultDelta * eased;
    txPct = 1.4 - 2.8 * eased;
  } else if (motion === 'zoom_in_pan_right') {
    scale = 1.02 + defaultDelta * eased;
    txPct = -1.4 + 2.8 * eased;
  } else {
    scale = Math.max(1.0, rawStart) + Math.max(0.03, Math.abs(rawEnd - rawStart)) * eased;
  }

  return `translate3d(${txPct.toFixed(2)}%, ${tyPct.toFixed(2)}%, 0) scale(${scale.toFixed(4)})`;
}

/**
 * Returns the active ChapterTitleEntry if `currentTimeSec` falls within its display window.
 */
export function findActiveChapterAtTime(
  chapters: ChapterTitleEntry[] | undefined | null,
  currentTimeSec: number
): ChapterTitleEntry | null {
  if (!Array.isArray(chapters) || chapters.length === 0 || !Number.isFinite(currentTimeSec)) return null;
  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i];
    const start = Number(ch.startSec);
    const dur = Math.max(1.5, Number(ch.durationSec || 4.0));
    if (Number.isFinite(start) && currentTimeSec >= start && currentTimeSec <= start + dur) {
      return ch;
    }
  }
  return null;
}

/**
 * v5.1.0: Resolves the exact live SFX playback plan for a scene (100% WYSIWYG with `SceneSfxPopover`):
 *  1) `scene.muteAutoSfx` -> silent (`muted`)
 *  2) `scene.customSfx` -> user-pinned SFX file with `scene.sfxVolumeDb` > `userDefaults` > `scene.customSfx.volumeDb` > `-16 dB`
 *  3) `matchedRealSfxByIndex.get(sceneIndex)` (realSfxConfig, skipped when `sfxLocked`) -> `scene.sfxVolumeDb` > `userDefaults` > `event.volumeDb`
 *  4) `autoSfxMatch` (the `Oto: Yağmur / Sağanak` badge shown on the scene card) -> `scene.sfxVolumeDb` > `userDefaults` > `defaultVolumeDb` > `-14 dB`
 */
export function resolveSceneEffectiveLiveSfx(
  scene: TimelineScene | undefined | null,
  sceneIndex: number,
  matchedRealSfxByIndex: Map<number, RealSfxEvent>,
  userDefaults?: Record<string, number> | null,
  autoSfxMatch?: AutoSfxPlanPreviewItem | null
): EffectiveLiveSfxPlan {
  const none: EffectiveLiveSfxPlan = {
    active: false,
    source: 'none',
    volumeDb: -60,
    linearGain: 0,
    fadeInSec: 0.25,
    fadeOutSec: 0.45,
  };
  if (!scene) return none;
  if (scene.muteAutoSfx === true) {
    return { ...none, source: 'muted' };
  }

  const sceneOverrideDb =
    typeof scene.sfxVolumeDb === 'number' && Number.isFinite(scene.sfxVolumeDb)
      ? Math.max(-40, Math.min(0, scene.sfxVolumeDb))
      : undefined;

  const customSfxPath = String(scene.customSfx?.path || '').trim();
  if (customSfxPath) {
    const baseName = customSfxPath.split(/[\\/]/).pop() || customSfxPath;
    const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, customSfxPath, baseName);
    const customVolDb =
      typeof scene.customSfx?.volumeDb === 'number' && Number.isFinite(scene.customSfx.volumeDb)
        ? scene.customSfx.volumeDb
        : undefined;
    const volDb = sceneOverrideDb ?? userDefDb ?? customVolDb ?? -16;
    return {
      active: true,
      source: 'custom',
      filePath: customSfxPath,
      label: scene.customSfx?.label || baseName,
      volumeDb: volDb,
      linearGain: dbToLinearGain(volDb),
      fadeInSec: 0.25,
      fadeOutSec: 0.55,
    };
  }

  const autoEv = scene.sfxLocked === true ? undefined : matchedRealSfxByIndex.get(sceneIndex);
  if (autoEv && (autoEv.relPath || autoEv.filePath)) {
    const relOrPath = autoEv.relPath || autoEv.filePath;
    const baseName = autoEv.fileName || relOrPath.split(/[\\/]/).pop() || relOrPath;
    const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, relOrPath, baseName);
    const volDb = sceneOverrideDb ?? userDefDb ?? autoEv.volumeDb;
    return {
      active: true,
      source: 'auto',
      filePath: relOrPath,
      label: baseName,
      categoryId: autoEv.categoryId,
      volumeDb: volDb,
      linearGain: dbToLinearGain(volDb),
      fadeInSec: Math.max(0.05, Number(autoEv.fadeInSec || 0.35)),
      fadeOutSec: Math.max(0.1, Number(autoEv.fadeOutSec || 0.7)),
    };
  }

  // v5.1.0: the scene-card auto badge (`Oto: Yağmur / Sağanak`) is playable too.
  const autoRel = autoSfxMatch && autoSfxMatch.kind !== 'none' ? String(autoSfxMatch.relPath || '').trim() : '';
  if (autoRel && autoSfxMatch) {
    const effPath = resolveEffectiveSceneSfxPath(scene, autoSfxMatch);
    if (effPath) {
      const baseName = autoSfxMatch.fileName || effPath.split(/[\\/]/).pop() || effPath;
      const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, effPath, baseName);
      const defDb =
        typeof autoSfxMatch.defaultVolumeDb === 'number' && Number.isFinite(autoSfxMatch.defaultVolumeDb)
          ? autoSfxMatch.defaultVolumeDb
          : undefined;
      const volDb = sceneOverrideDb ?? userDefDb ?? defDb ?? -14;
      return {
        active: true,
        source: 'auto',
        filePath: effPath,
        label: autoSfxMatch.labelTr || autoSfxMatch.concept || baseName,
        volumeDb: volDb,
        linearGain: dbToLinearGain(volDb),
        fadeInSec: 0.35,
        fadeOutSec: 0.7,
      };
    }
  }

  return none;
}

function buildLiveSfxPreviewUrl(relPath: string): string {
  const clean = String(relPath || '').trim();
  return `/api/sfx-preview?path=${encodeURIComponent(clean)}`;
}

function normalizeLiveSfxPathKey(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .toLowerCase();
}

/**
 * v5.1.2: Multi-SFX resolver for the Live Studio Player.
 * Returns ALL simultaneous SFX tracks for a scene:
 *  - Layer 1 (primary): 100% identical priority to `resolveSceneEffectiveLiveSfx` (`muteAutoSfx: true` skips Layer 1)
 *  - Extra layers (`scene.extraSfx`, up to 3): ALWAYS layered simultaneously on top (even when Layer 1 is auto/custom or muted)
 */
export function resolveSceneEffectiveLiveSfxList(
  params: ResolveSceneLiveSfxListParams
): EffectiveLiveSfxTrack[] {
  const { scene, sceneIndex, matchedRealSfxByIndex, userDefaults, autoSfxMatch } = params;
  if (!scene) return [];

  const tracks: EffectiveLiveSfxTrack[] = [];
  const seenKeys = new Set<string>();

  const primary = resolveSceneEffectiveLiveSfx(
    scene,
    sceneIndex,
    matchedRealSfxByIndex,
    userDefaults,
    autoSfxMatch
  );
  if (primary.active && primary.filePath) {
    const cleanPrimaryPath = primary.filePath.trim();
    const baseName = cleanPrimaryPath.split(/[\\/]/).pop() || cleanPrimaryPath;
    seenKeys.add(normalizeLiveSfxPathKey(cleanPrimaryPath));
    tracks.push({
      key: `primary:${cleanPrimaryPath}`,
      layer: 'primary',
      source: primary.source === 'custom' ? 'custom' : 'auto',
      filePath: cleanPrimaryPath,
      previewUrl: buildLiveSfxPreviewUrl(cleanPrimaryPath),
      label: primary.label || baseName,
      categoryId: primary.categoryId,
      volumeDb: primary.volumeDb,
      linearGain: primary.linearGain,
      fadeInSec: primary.fadeInSec,
      fadeOutSec: primary.fadeOutSec,
    });
  }

  if (Array.isArray(scene.extraSfx) && scene.extraSfx.length > 0) {
    let addedExtra = 0;
    for (let extraIdx = 0; extraIdx < scene.extraSfx.length; extraIdx += 1) {
      if (addedExtra >= MAX_SCENE_EXTRA_SFX) break;
      const item = scene.extraSfx[extraIdx];
      if (!item || typeof item.path !== 'string') continue;
      const cleanPath = item.path.trim();
      if (!cleanPath) continue;
      const dedupKey = normalizeLiveSfxPathKey(cleanPath);
      if (!dedupKey || seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);

      const baseName = cleanPath.split(/[\\/]/).pop() || cleanPath;
      const explicitDb =
        typeof item.volumeDb === 'number' && Number.isFinite(item.volumeDb)
          ? item.volumeDb
          : undefined;
      const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, cleanPath, baseName);
      const rawVolDb = explicitDb ?? userDefDb ?? -18;
      const volDb = Math.max(-40, Math.min(0, rawVolDb));
      const fadeInSec =
        typeof item.fadeInSec === 'number' && Number.isFinite(item.fadeInSec) && item.fadeInSec >= 0.02
          ? item.fadeInSec
          : 0.25;
      const fadeOutSec =
        typeof item.fadeOutSec === 'number' && Number.isFinite(item.fadeOutSec) && item.fadeOutSec >= 0.05
          ? item.fadeOutSec
          : 0.55;

      tracks.push({
        key: `extra:${extraIdx}:${cleanPath}`,
        layer: 'extra',
        extraIndex: extraIdx,
        source: 'extra',
        filePath: cleanPath,
        previewUrl: buildLiveSfxPreviewUrl(cleanPath),
        label: (typeof item.label === 'string' && item.label.trim()) || baseName,
        volumeDb: volDb,
        linearGain: dbToLinearGain(volDb),
        fadeInSec,
        fadeOutSec,
      });
      addedExtra += 1;
    }
  }

  return tracks;
}

// ---------------------------------------------------------------------------
// v5.1.0 Unified Live Studio Player — selectable layer state (preview only, never touches timeline.json)
// ---------------------------------------------------------------------------

export type LiveLayerKey = 'music' | 'sfx' | 'vfx' | 'animations' | 'chapters' | 'subtitles';
export type LiveLayerState = Record<LiveLayerKey, boolean>;

export const LIVE_LAYER_KEYS: readonly LiveLayerKey[] = [
  'music',
  'sfx',
  'vfx',
  'animations',
  'chapters',
  'subtitles',
] as const;

export const LIVE_LAYERS_STORAGE_KEY = 'belgesel.liveStudioLayers.v1';

export function getDefaultLiveLayers(): LiveLayerState {
  return { music: true, sfx: true, vfx: true, animations: true, chapters: true, subtitles: true };
}

export function normalizeLiveLayers(raw: unknown): LiveLayerState {
  const out = getDefaultLiveLayers();
  if (raw && typeof raw === 'object') {
    for (const k of LIVE_LAYER_KEYS) {
      const v = (raw as Record<string, unknown>)[k];
      if (typeof v === 'boolean') out[k] = v;
    }
  }
  return out;
}

export function toggleLiveLayer(state: LiveLayerState, key: LiveLayerKey, next?: boolean): LiveLayerState {
  return { ...state, [key]: typeof next === 'boolean' ? next : !state[key] };
}

type MinimalStorage = Pick<Storage, 'getItem' | 'setItem'>;

function resolveStorage(storage?: MinimalStorage | null): MinimalStorage | null {
  if (storage) return storage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // storage blocked
  }
  return null;
}

export function loadLiveLayers(storage?: MinimalStorage | null): LiveLayerState {
  const st = resolveStorage(storage);
  if (!st) return getDefaultLiveLayers();
  try {
    const raw = st.getItem(LIVE_LAYERS_STORAGE_KEY);
    return raw ? normalizeLiveLayers(JSON.parse(raw)) : getDefaultLiveLayers();
  } catch {
    return getDefaultLiveLayers();
  }
}

export function saveLiveLayers(state: LiveLayerState, storage?: MinimalStorage | null): void {
  const st = resolveStorage(storage);
  if (!st) return;
  try {
    st.setItem(LIVE_LAYERS_STORAGE_KEY, JSON.stringify(normalizeLiveLayers(state)));
  } catch {
    // quota / blocked
  }
}

/**
 * Resolves the project's active BGM track URL (brand_config `musicTracks` selection, else first project track).
 * Returns `null` when BGM is disabled or the project has no music file.
 */
export function resolveLiveBgmTrack(
  cfg: { musicEnabled?: boolean; musicTracks?: string[] } | null | undefined,
  tracks: BrandMusicTrackInfo[] | null | undefined
): BrandMusicTrackInfo | null {
  if (!cfg || cfg.musicEnabled === false || !Array.isArray(tracks) || tracks.length === 0) return null;
  const selected = Array.isArray(cfg.musicTracks) ? cfg.musicTracks : [];
  if (selected.length > 0) {
    const m = tracks.find((t) => selected.includes(t.filename) || selected.includes(t.path));
    if (m) return m;
  }
  return tracks[0] || null;
}

/** BGM preview gain under narration (`musicDuckDb`, default -24 dB -> clamped to an audible 0.04..0.5 volume). */
export function resolveLiveBgmVolume(cfg: { musicDuckDb?: number } | null | undefined): number {
  const db = typeof cfg?.musicDuckDb === 'number' && Number.isFinite(cfg.musicDuckDb) ? cfg.musicDuckDb : -24;
  return Math.max(0.04, Math.min(0.5, dbToLinearGain(db)));
}

export function formatLiveTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = Math.floor(safe % 60);
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export {
  MAX_ACTIVE_FLAT_SFX,
  FLAT_SFX_MIN_DB,
  FLAT_SFX_MAX_DB,
  FLAT_SFX_DEFAULT_CUSTOM_DB,
  FLAT_SFX_DEFAULT_AUTO_DB,
  normalizeFlatSfxPathKey,
  clampFlatSfxDb,
  buildActiveFlatSfxList,
  appendLibraryItemToFlatSfxList,
  serializeFlatSfxListToScenePatch,
  buildResetAutoSfxPatch,
  type ActiveFlatSfxItem,
  type BuildActiveFlatSfxListParams,
  type SceneSfxPatch,
} from './sfxFlatList';
