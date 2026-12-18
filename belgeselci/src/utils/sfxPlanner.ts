import {
  AutoSfxPlanPreviewItem,
  ChapterTitleEntry,
  RealSfxEvent,
  SfxEvent,
  StudioFlowSettings,
  TimelineScene,
} from '../types/editor';
import {
  isStaticSceneMediaType,
  resolveSceneMediaType,
  round2,
} from './timelineMath';
import { hasExplicitVisualRaptor } from './sfxMatcher';

export const DEFAULT_SFX_CATALOG: ReadonlyArray<{
  file: string;
  label: string;
}> = [
  { file: 'chapter_whoosh.wav', label: 'Bölüm Geçiş Rüzgârı (Whoosh)' },
  { file: 'marker_highlight.wav', label: 'Fosforlu Kalem Sürtme (Marker)' },
  { file: 'chart_tick.wav', label: 'Veri / Kronoloji Tıkı (Tick)' },
  { file: 'map_chime.wav', label: 'Harita Durağı Tınısı (Chime)' },
  { file: 'scene_swell.wav', label: 'Yumuşak Sahne Nefesi (Swell)' },
  { file: 'thunder_crack_rumble.mp3', label: 'Şimşek & Gök Gürültüsü (Thunder)' },
];

const MIN_SFX_COLLISION_GAP_SEC = 1.5;
const MIN_SWELL_GAP_SEC = 14.0;
const MIN_THUNDER_GAP_SEC = 35.0;

interface CandidateSfx {
  atSec: number;
  file: string;
  volumeDb: number;
  label: string;
  priority: number; // lower number = higher priority
}

function clampVolumeDb(db: number): number {
  return Math.max(-40, Math.min(0, Math.round(db)));
}

function clampSceneSfxLevelDb(db: number): number {
  return Math.max(-30, Math.min(-4, Math.round(db)));
}

function normalizeSfxCompareKey(rawPath?: string | null): string {
  return String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .toLowerCase();
}

export function resolveUserDefaultDbForSfxFile(
  userSfxDefaults: Record<string, number> | null | undefined,
  fileOrRelPath?: string | null
): number | undefined {
  if (!userSfxDefaults || typeof userSfxDefaults !== 'object') return undefined;
  const norm = normalizeSfxCompareKey(fileOrRelPath);
  if (!norm) return undefined;
  const targetBase = norm.split('/').pop() || norm;
  for (const [k, v] of Object.entries(userSfxDefaults)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const nk = normalizeSfxCompareKey(k);
    if (nk === norm) return clampSceneSfxLevelDb(v);
  }
  for (const [k, v] of Object.entries(userSfxDefaults)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const nk = normalizeSfxCompareKey(k);
    const kBase = nk.split('/').pop() || nk;
    if (kBase === targetBase) return clampSceneSfxLevelDb(v);
  }
  return undefined;
}

/**
 * v5.0.4: Mapping from dedicated SFX category subfolders to real `sfx-library/ambience/`
 * fallback filenames when the category subfolder is empty (e.g. contains only `.gitkeep`).
 */
export const AMBIENCE_SFX_FALLBACK_FILENAMES: Readonly<Record<string, readonly string[]>> = {
  fire_crackle: ['fire.mp3'],
  fire: ['fire.mp3'],
  rain_storm: ['rain.mp3'],
  rain: ['rain.mp3'],
  wind_desert: ['wind.mp3'],
  wind: ['wind.mp3'],
  water_river: ['river.mp3', 'sea.mp3'],
  sea: ['sea.mp3', 'river.mp3'],
  temple_ambience: ['temple.mp3'],
  temple: ['temple.mp3'],
  crowd_ritual: ['crowd.mp3'],
  crowd_voices: ['crowd.mp3'],
  crowd: ['crowd.mp3'],
};

export function resolveAmbienceFallbackRelPath(
  categoryOrConcept: string,
  availableRelPaths: ReadonlyArray<string>
): string | null {
  const key = String(categoryOrConcept || '').trim().toLowerCase();
  const candidates = AMBIENCE_SFX_FALLBACK_FILENAMES[key];
  if (!candidates || !Array.isArray(availableRelPaths) || availableRelPaths.length === 0) {
    return null;
  }
  const normalizedAvailable = availableRelPaths.map((p) => ({
    raw: p,
    norm: normalizeSfxCompareKey(p),
  }));
  for (const filename of candidates) {
    const stem = filename.replace(/\.[^.]+$/, '').toLowerCase();
    const exact = normalizedAvailable.find((entry) => entry.norm === `ambience/${filename}`);
    if (exact) return exact.raw;
    const prefixMatch = normalizedAvailable.find((entry) => {
      if (!entry.norm.startsWith('ambience/')) return false;
      const base = entry.norm.split('/').pop() || '';
      return base.startsWith(stem);
    });
    if (prefixMatch) return prefixMatch.raw;
  }
  return null;
}

function foldSceneVisualAscii(scene: TimelineScene): string {
  const scRec = scene as unknown as Record<string, unknown>;
  const raw = [
    scene.imagePrompt || '',
    typeof scRec.visualPrompt === 'string' ? scRec.visualPrompt : '',
    typeof scRec.visualDescription === 'string' ? scRec.visualDescription : '',
    scene.filename || '',
    typeof scRec.sourceFile === 'string' ? scRec.sourceFile : '',
  ].join('. ');
  return raw
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .replace(/ı/g, 'i')
    .replace(/[Şş]/g, 's')
    .replace(/[Ğğ]/g, 'g')
    .replace(/[Üü]/g, 'u')
    .replace(/[Öö]/g, 'o')
    .replace(/[Çç]/g, 'c')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isVultureOrRaptorSfxPath(rawPath?: string | null): boolean {
  const norm = normalizeSfxCompareKey(rawPath);
  if (!norm) return false;
  return /(?:^|\/|_|-)(?:vulture|vulture_hawk|hawk|eagle|akbaba|kartal)(?:$|\/|_|-|\.)/.test(norm);
}

/**
 * Resolves the effective SFX path active on a scene (customSfx.path takes precedence over autoMatch.relPath).
 * v5.0.4: Defense-in-depth guard — automatic `vulture_hawk` / `vulture.mp3` matches are rejected unless
 * the scene's visual prompt/description/filename explicitly confirms a bird of prey.
 */
export function resolveEffectiveSceneSfxPath(
  scene: TimelineScene,
  autoMatch?: AutoSfxPlanPreviewItem | null
): string | null {
  if (scene.customSfx?.path && scene.customSfx.path.trim()) {
    return scene.customSfx.path.trim();
  }
  if (!scene.muteAutoSfx && autoMatch && autoMatch.kind !== 'none' && autoMatch.relPath) {
    const rel = autoMatch.relPath.trim();
    if (isVultureOrRaptorSfxPath(rel) && !hasExplicitVisualRaptor(foldSceneVisualAscii(scene))) {
      return null;
    }
    return rel;
  }
  return null;
}

function getSfxBasename(rawPath?: string | null): string {
  const parts = String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean);
  return parts[parts.length - 1] || String(rawPath || '').trim();
}

export function isSameSfxPathOrBasename(
  candidatePath?: string | null,
  targetSfxPath?: string | null
): boolean {
  const normCand = normalizeSfxCompareKey(candidatePath);
  const normTarget = normalizeSfxCompareKey(targetSfxPath);
  if (!normCand || !normTarget) return false;
  if (normCand === normTarget) return true;
  const candBase = normCand.split('/').pop() || normCand;
  const targetBase = normTarget.split('/').pop() || normTarget;
  return Boolean(candBase && candBase === targetBase);
}

function resolveRealSfxPath(ev?: RealSfxEvent | null): string | null {
  if (!ev) return null;
  if (ev.relPath && ev.relPath.trim()) return ev.relPath.trim();
  const norm = String(ev.filePath || '').replace(/\\/g, '/');
  const idx = norm.toLowerCase().lastIndexOf('/sfx-library/');
  if (idx >= 0) return norm.slice(idx + '/sfx-library/'.length).replace(/^\/+/, '');
  const base = ev.fileName || getSfxBasename(norm);
  return ev.categoryId && base ? `${ev.categoryId}/${base}` : base || null;
}

function findMatchingPrimaryAutoPath(
  sc: TimelineScene,
  autoMatch: AutoSfxPlanPreviewItem | null | undefined,
  matchedRealSfx: RealSfxEvent | null | undefined,
  targetSfxPath: string
): string | null {
  if (sc.muteAutoSfx === true) return null;
  if (sc.customSfx?.path && sc.customSfx.path.trim()) return null;

  if (!sc.sfxLocked) {
    const realPath = resolveRealSfxPath(matchedRealSfx);
    if (realPath && isSameSfxPathOrBasename(realPath, targetSfxPath)) {
      return realPath;
    }
  }

  const autoEff = resolveEffectiveSceneSfxPath(sc, autoMatch);
  if (autoEff && isSameSfxPathOrBasename(autoEff, targetSfxPath)) {
    return autoEff;
  }

  if (!sc.sfxLocked && Array.isArray(sc.plannedSfx)) {
    for (const rawPlanned of sc.plannedSfx) {
      const plannedPath = String(rawPlanned || '').trim();
      if (plannedPath && isSameSfxPathOrBasename(plannedPath, targetSfxPath)) {
        return plannedPath;
      }
    }
  }

  return null;
}

function sceneMatchesSfxPath(
  sc: TimelineScene,
  autoMatch: AutoSfxPlanPreviewItem | null | undefined,
  matchedRealSfx: RealSfxEvent | null | undefined,
  targetSfxPath: string
): boolean {
  if (sc.customSfx?.path && isSameSfxPathOrBasename(sc.customSfx.path, targetSfxPath)) {
    return true;
  }
  if (findMatchingPrimaryAutoPath(sc, autoMatch, matchedRealSfx, targetSfxPath)) {
    return true;
  }
  if (Array.isArray(sc.extraSfx)) {
    for (const item of sc.extraSfx) {
      if (item?.path && isSameSfxPathOrBasename(item.path, targetSfxPath)) {
        return true;
      }
    }
  }
  const rawSfxList = (sc as unknown as { sfxList?: unknown }).sfxList;
  if (Array.isArray(rawSfxList)) {
    for (const entry of rawSfxList) {
      if (typeof entry === 'string' && isSameSfxPathOrBasename(entry, targetSfxPath)) {
        return true;
      }
      if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        const p = typeof rec.path === 'string' ? rec.path : typeof rec.file === 'string' ? rec.file : '';
        if (p && isSameSfxPathOrBasename(p, targetSfxPath)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * v5.2.20: Counts ALL scenes (index 0..N-1: previous + active + next) in the active project
 * that share `targetSfxPath` across customSfx, extraSfx, plannedSfx, matchedRealSfx, autoMatch, and sfxList.
 */
export function countScenesSharingSfx(
  scenes: readonly TimelineScene[],
  autoMatchByKey: Record<string, AutoSfxPlanPreviewItem | null | undefined>,
  targetSfxPath: string | null | undefined,
  matchedRealSfxBySceneIndex?: ReadonlyMap<number, RealSfxEvent> | null
): number {
  const normTarget = normalizeSfxCompareKey(targetSfxPath);
  if (!normTarget) return 0;
  let count = 0;
  for (let idx = 0; idx < scenes.length; idx++) {
    const sc = scenes[idx];
    const autoMatch = autoMatchByKey[sc.id] || autoMatchByKey[`order:${sc.orderNumber}`] || null;
    const matchedRealSfx = matchedRealSfxBySceneIndex?.get(idx) ?? null;
    if (sceneMatchesSfxPath(sc, autoMatch, matchedRealSfx, normTarget)) {
      count += 1;
    }
  }
  return count;
}

/**
 * v5.2.20 Atomic Full-Project Batch SFX Update:
 * Applies a dB level or mute state to ALL matching scenes from index 0 to scenes.length - 1
 * (previous + active + next) across `customSfx`, `extraSfx`, `plannedSfx`, `matchedRealSfx`,
 * `autoMatch`, and legacy `sfxList`, materializing `customSfx` when locking auto/planned scenes
 * so every matching scene persists and plays at the exact updated dB level.
 */
export function applySfxPatchToMatchingScenes(params: {
  scenes: readonly TimelineScene[];
  autoMatchByKey: Record<string, AutoSfxPlanPreviewItem | null | undefined>;
  matchedRealSfxBySceneIndex?: ReadonlyMap<number, RealSfxEvent> | null;
  targetSfxPath: string;
  volumeDb?: number | null;
  muteAutoSfx?: boolean;
}): { scenes: TimelineScene[]; matchedIndices: number[]; matchedCount: number } {
  const normTarget = normalizeSfxCompareKey(params.targetSfxPath);
  if (!normTarget) {
    return { scenes: [...params.scenes], matchedIndices: [], matchedCount: 0 };
  }

  const matchedIndices: number[] = [];
  const nextScenes = params.scenes.map((sc, idx) => {
    const autoMatch =
      params.autoMatchByKey[sc.id] || params.autoMatchByKey[`order:${sc.orderNumber}`] || null;
    const matchedRealSfx = params.matchedRealSfxBySceneIndex?.get(idx) ?? null;

    const matchesCustom = Boolean(
      sc.customSfx?.path && isSameSfxPathOrBasename(sc.customSfx.path, params.targetSfxPath)
    );
    const matchedPrimaryAutoPath = findMatchingPrimaryAutoPath(
      sc,
      autoMatch,
      matchedRealSfx,
      params.targetSfxPath
    );
    const hasExtraMatch =
      Array.isArray(sc.extraSfx) &&
      sc.extraSfx.some((item) => item?.path && isSameSfxPathOrBasename(item.path, params.targetSfxPath));

    const rawSfxList = (sc as unknown as { sfxList?: unknown }).sfxList;
    const hasLegacySfxListMatch =
      Array.isArray(rawSfxList) &&
      rawSfxList.some((entry) => {
        if (typeof entry === 'string') return isSameSfxPathOrBasename(entry, params.targetSfxPath);
        if (entry && typeof entry === 'object') {
          const rec = entry as Record<string, unknown>;
          const p = typeof rec.path === 'string' ? rec.path : typeof rec.file === 'string' ? rec.file : '';
          return Boolean(p && isSameSfxPathOrBasename(p, params.targetSfxPath));
        }
        return false;
      });

    if (!matchesCustom && !matchedPrimaryAutoPath && !hasExtraMatch && !hasLegacySfxListMatch) {
      return sc;
    }
    matchedIndices.push(idx);

    if (params.muteAutoSfx === true) {
      const nextExtra = Array.isArray(sc.extraSfx)
        ? sc.extraSfx.filter((item) => !isSameSfxPathOrBasename(item?.path, params.targetSfxPath))
        : sc.extraSfx;
      const mutePrimary = matchesCustom || Boolean(matchedPrimaryAutoPath);
      return {
        ...sc,
        ...(mutePrimary ? { muteAutoSfx: true, customSfx: null, sfxLocked: true } : {}),
        ...(hasExtraMatch
          ? { extraSfx: nextExtra && nextExtra.length > 0 ? nextExtra : undefined }
          : {}),
      };
    }

    if (typeof params.volumeDb === 'number' && Number.isFinite(params.volumeDb)) {
      const clampedDb = clampVolumeDb(params.volumeDb);
      const updated: TimelineScene = { ...sc };

      if (matchesCustom && sc.customSfx) {
        updated.muteAutoSfx = undefined;
        updated.sfxVolumeDb = clampedDb;
        updated.sfxLocked = true;
        updated.customSfx = {
          ...sc.customSfx,
          volumeDb: clampedDb,
        };
      } else if (matchedPrimaryAutoPath) {
        updated.muteAutoSfx = undefined;
        updated.sfxVolumeDb = clampedDb;
        updated.sfxLocked = true;
        updated.customSfx = {
          path: matchedPrimaryAutoPath,
          label: getSfxBasename(matchedPrimaryAutoPath),
          volumeDb: clampedDb,
        };
      }

      if (hasExtraMatch && Array.isArray(sc.extraSfx)) {
        updated.extraSfx = sc.extraSfx.map((item) =>
          item?.path && isSameSfxPathOrBasename(item.path, params.targetSfxPath)
            ? { ...item, volumeDb: clampedDb }
            : item
        );
      }

      if (hasLegacySfxListMatch && Array.isArray(rawSfxList)) {
        const nextSfxList = rawSfxList.map((entry) => {
          if (typeof entry === 'string' && isSameSfxPathOrBasename(entry, params.targetSfxPath)) {
            return { path: entry, volumeDb: clampedDb };
          }
          if (entry && typeof entry === 'object') {
            const rec = entry as Record<string, unknown>;
            const p = typeof rec.path === 'string' ? rec.path : typeof rec.file === 'string' ? rec.file : '';
            if (p && isSameSfxPathOrBasename(p, params.targetSfxPath)) {
              return { ...rec, volumeDb: clampedDb };
            }
          }
          return entry;
        });
        (updated as unknown as Record<string, unknown>).sfxList = nextSfxList;
      }

      return updated;
    }

    // Reset volume on matching scenes while preserving lock when explicitly requested
    return {
      ...sc,
      ...(matchesCustom || matchedPrimaryAutoPath ? { sfxVolumeDb: null } : {}),
      ...(matchesCustom && sc.customSfx
        ? {
            customSfx: (() => {
              const { volumeDb: _omit, ...rest } = sc.customSfx;
              return rest;
            })(),
          }
        : {}),
      ...(hasExtraMatch && Array.isArray(sc.extraSfx)
        ? {
            extraSfx: sc.extraSfx.map((item) => {
              if (!item?.path || !isSameSfxPathOrBasename(item.path, params.targetSfxPath)) {
                return item;
              }
              const { volumeDb: _omit, ...rest } = item;
              return rest;
            }),
          }
        : {}),
    };
  });

  return {
    scenes: nextScenes,
    matchedIndices,
    matchedCount: matchedIndices.length,
  };
}

function sceneHasVisualOrAtmosphereLightning(sc: TimelineScene): boolean {
  if (sc.muteAutoSfx === true) return false;
  if ((sc as unknown as Record<string, unknown>).sfxMuted === true) return false;
  if (sc.sfxLocked === true) return false;
  if (sc.customSfx?.path && sc.customSfx.path.trim().length > 0) return false;
  const scRec = sc as unknown as Record<string, unknown>;
  const atm = [
    typeof scRec.atmosphereFx === 'string' ? scRec.atmosphereFx : '',
    typeof scRec.atmosphereTag === 'string' ? scRec.atmosphereTag : '',
    typeof sc.motionSpec?.data?.atmosphere === 'string' ? sc.motionSpec.data.atmosphere : '',
  ]
    .join(' ')
    .toLowerCase();
  if (
    atm.includes('lightning') ||
    atm.includes('thunder') ||
    atm.includes('simsek') ||
    atm.includes('şimşek') ||
    atm.includes('yildirim') ||
    atm.includes('yıldırım')
  ) {
    return true;
  }
  const visual = [
    sc.imagePrompt || '',
    typeof scRec.visualDescription === 'string' ? scRec.visualDescription : '',
    typeof scRec.visualPrompt === 'string' ? scRec.visualPrompt : '',
    sc.filename || '',
    typeof scRec.sourceFile === 'string' ? scRec.sourceFile : '',
  ]
    .join(' ')
    .toLowerCase();
  return /\b(?:lightning|thunderbolt|thunderstorm|bolt\s*of\s*lightning|şimşek|simsek|yıldırım|yildirim|gök\s*gürültü|gok\s*gurultu)\b/.test(
    visual
  );
}

/**
 * Generates a balanced, non-overlapping automatic documentary SFX track:
 * - 0.25s before each chapter title -> chapter_whoosh.wav (volumeDb)
 * - motion_graphic scenes by template:
 *     * highlighter_doc -> startSec + 0.9s: marker_highlight.wav (volumeDb + 2)
 *     * data_chart / timeline_bar -> startSec + 0.3s: chart_tick.wav (volumeDb)
 *     * route_map -> startSec + 0.4s: map_chime.wav (volumeDb)
 * - v4.9.7: Visually/atmosphere-confirmed lightning/storm scenes (`atmo_v495_lightning_subtle`,
 *   storm/lightning visual prompt) -> thunder_crack_rumble.mp3 (NEVER triggered from narration alone!)
 * - Major transitions (static image -> video) if >= 14s since last SFX -> scene_swell.wav (volumeDb - 3)
 * - Collision guard: skips any second SFX within 1.5s of an already-placed SFX, clamps negative times to 0.
 */
export function generateAutoSfxTrack(
  scenes: TimelineScene[],
  chapterTitles: ChapterTitleEntry[],
  studioFlow: Pick<StudioFlowSettings, 'sfxVolumeDb'>,
  userSfxDefaults?: Record<string, number>
): SfxEvent[] {
  const baseDb =
    typeof studioFlow?.sfxVolumeDb === 'number' && Number.isFinite(studioFlow.sfxVolumeDb)
      ? studioFlow.sfxVolumeDb
      : -20;

  const resolveDb = (file: string, fallbackDb: number): number => {
    const userPref = resolveUserDefaultDbForSfxFile(userSfxDefaults, file);
    return userPref !== undefined ? userPref : clampVolumeDb(fallbackDb);
  };

  const primaryCandidates: CandidateSfx[] = [];

  // 1. Chapter title transitions (highest priority)
  for (const ch of chapterTitles) {
    if (!Number.isFinite(ch.startSec)) continue;
    const atSec = round2(Math.max(0, ch.startSec - 0.25));
    primaryCandidates.push({
      atSec,
      file: 'chapter_whoosh.wav',
      volumeDb: resolveDb('chapter_whoosh.wav', baseDb),
      label: `Bölüm Geçişi: ${ch.title}`,
      priority: 1,
    });
  }

  // 2. Motion graphic scene triggers by template + v4.9.7 visual/atmosphere lightning auto-discovery
  let lastThunderAt = -Infinity;
  for (const sc of scenes) {
    if (sceneHasVisualOrAtmosphereLightning(sc)) {
      const thunderAt = round2(Math.max(0, sc.startSec + 0.35));
      if (thunderAt - lastThunderAt >= MIN_THUNDER_GAP_SEC) {
        primaryCandidates.push({
          atSec: thunderAt,
          file: 'thunder_crack_rumble.mp3',
          volumeDb: resolveDb('thunder_crack_rumble.mp3', baseDb + 1),
          label: `Şimşek & Gök Gürültüsü (#${sc.orderNumber})`,
          priority: 2,
        });
        lastThunderAt = thunderAt;
      }
    }

    const mediaType = resolveSceneMediaType(sc);
    if (mediaType !== 'motion_graphic') continue;

    const tpl = String(sc.motionSpec?.template || 'highlighter_doc').trim();
    if (tpl === 'highlighter_doc') {
      primaryCandidates.push({
        atSec: round2(Math.max(0, sc.startSec + 0.9)),
        file: 'marker_highlight.wav',
        volumeDb: resolveDb('marker_highlight.wav', baseDb + 2),
        label: `Fosforlu Vurgu (#${sc.orderNumber})`,
        priority: 2,
      });
    } else if (tpl === 'route_map' || tpl === 'empire_map') {
      primaryCandidates.push({
        atSec: round2(Math.max(0, sc.startSec + 0.4)),
        file: 'map_chime.wav',
        volumeDb: resolveDb('map_chime.wav', baseDb),
        label: `${tpl === 'empire_map' ? 'Tarihsel Harita' : 'Harita Rotası'} (#${sc.orderNumber})`,
        priority: 2,
      });
    } else if (tpl === 'data_chart' || tpl === 'timeline_bar') {
      primaryCandidates.push({
        atSec: round2(Math.max(0, sc.startSec + 0.3)),
        file: 'chart_tick.wav',
        volumeDb: resolveDb('chart_tick.wav', baseDb),
        label: `${tpl === 'data_chart' ? 'Veri Grafiği' : 'Zaman Çizelgesi'} (#${sc.orderNumber})`,
        priority: 2,
      });
    } else {
      primaryCandidates.push({
        atSec: round2(Math.max(0, sc.startSec + 0.3)),
        file: 'chart_tick.wav',
        volumeDb: resolveDb('chart_tick.wav', baseDb),
        label: `Özel Animasyon (#${sc.orderNumber})`,
        priority: 2,
      });
    }
  }

  // Sort primary candidates by time (ties broken by priority: chapters before motion/thunder)
  primaryCandidates.sort((a, b) => a.atSec - b.atSec || a.priority - b.priority);

  const placed: CandidateSfx[] = [];
  const hasCollision = (atSec: number): boolean =>
    placed.some((ev) => Math.abs(ev.atSec - atSec) < MIN_SFX_COLLISION_GAP_SEC);

  for (const cand of primaryCandidates) {
    if (hasCollision(cand.atSec)) continue;
    placed.push(cand);
  }

  // 3. Major visual transitions: static image -> video (stock_video / ai_video), at least 14s after previous SFX
  for (let i = 1; i < scenes.length; i++) {
    const prevType = resolveSceneMediaType(scenes[i - 1]);
    const currType = resolveSceneMediaType(scenes[i]);
    const isStaticToVideo =
      isStaticSceneMediaType(prevType) &&
      (currType === 'stock_video' || currType === 'ai_video');
    if (!isStaticToVideo) continue;

    const atSec = round2(Math.max(0, scenes[i].startSec));
    if (hasCollision(atSec)) continue;

    let lastBeforeSec = -Infinity;
    for (const ev of placed) {
      if (ev.atSec <= atSec && ev.atSec > lastBeforeSec) {
        lastBeforeSec = ev.atSec;
      }
    }

    if (lastBeforeSec !== -Infinity && atSec - lastBeforeSec < MIN_SWELL_GAP_SEC) {
      continue;
    }

    placed.push({
      atSec,
      file: 'scene_swell.wav',
      volumeDb: resolveDb('scene_swell.wav', baseDb - 3),
      label: `Sahne Geçişi (#${scenes[i].orderNumber})`,
      priority: 3,
    });
  }

  placed.sort((a, b) => a.atSec - b.atSec);

  return placed.map((ev, idx) => ({
    id: `sfx_${idx + 1}_${Math.round(ev.atSec * 100)}_${ev.file.replace(/\.[^.]+$/, '')}`,
    atSec: ev.atSec,
    file: ev.file,
    volumeDb: ev.volumeDb,
    label: ev.label,
  }));
}
