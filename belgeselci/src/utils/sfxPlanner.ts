import {
  AutoSfxPlanPreviewItem,
  ChapterTitleEntry,
  SfxEvent,
  StudioFlowSettings,
  TimelineScene,
} from '../types/editor';
import {
  isStaticSceneMediaType,
  resolveSceneMediaType,
  round2,
} from './timelineMath';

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
 * Resolves the effective SFX path active on a scene (customSfx.path takes precedence over autoMatch.relPath).
 */
export function resolveEffectiveSceneSfxPath(
  scene: TimelineScene,
  autoMatch?: AutoSfxPlanPreviewItem | null
): string | null {
  if (scene.customSfx?.path && scene.customSfx.path.trim()) {
    return scene.customSfx.path.trim();
  }
  if (!scene.muteAutoSfx && autoMatch && autoMatch.kind !== 'none' && autoMatch.relPath) {
    return autoMatch.relPath.trim();
  }
  return null;
}

/**
 * Counts how many scenes in the active project currently share the same SFX file path.
 */
export function countScenesSharingSfx(
  scenes: readonly TimelineScene[],
  autoMatchByKey: Record<string, AutoSfxPlanPreviewItem | null | undefined>,
  targetSfxPath: string | null | undefined
): number {
  const normTarget = normalizeSfxCompareKey(targetSfxPath);
  if (!normTarget) return 0;
  let count = 0;
  for (const sc of scenes) {
    const autoMatch = autoMatchByKey[sc.id] || autoMatchByKey[`order:${sc.orderNumber}`] || null;
    const eff = resolveEffectiveSceneSfxPath(sc, autoMatch);
    if (eff && normalizeSfxCompareKey(eff) === normTarget) {
      count += 1;
    }
  }
  return count;
}

/**
 * v5.0.1 Atomic Batch SFX Update:
 * Applies a dB level or mute state to ALL scenes in the active project that share `targetSfxPath`,
 * protecting every affected scene with `sfxLocked: true` so auto-SFX never overwrites it.
 */
export function applySfxPatchToMatchingScenes(params: {
  scenes: readonly TimelineScene[];
  autoMatchByKey: Record<string, AutoSfxPlanPreviewItem | null | undefined>;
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
    const eff = resolveEffectiveSceneSfxPath(sc, autoMatch);
    if (!eff || normalizeSfxCompareKey(eff) !== normTarget) {
      return sc;
    }
    matchedIndices.push(idx);

    if (params.muteAutoSfx === true) {
      return {
        ...sc,
        muteAutoSfx: true,
        customSfx: null,
        sfxLocked: true,
      };
    }

    if (typeof params.volumeDb === 'number' && Number.isFinite(params.volumeDb)) {
      const clampedDb = clampSceneSfxLevelDb(params.volumeDb);
      if (sc.customSfx && sc.customSfx.path) {
        return {
          ...sc,
          muteAutoSfx: undefined,
          sfxVolumeDb: clampedDb,
          sfxLocked: true,
          customSfx: {
            ...sc.customSfx,
            volumeDb: clampedDb,
          },
        };
      }
      return {
        ...sc,
        muteAutoSfx: undefined,
        sfxVolumeDb: clampedDb,
        sfxLocked: true,
      };
    }

    // Reset volume on matching scenes while preserving lock when explicitly requested
    return {
      ...sc,
      sfxVolumeDb: null,
      ...(sc.customSfx
        ? {
            customSfx: (() => {
              const { volumeDb: _omit, ...rest } = sc.customSfx;
              return rest;
            })(),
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
    atm.includes('storm') ||
    atm.includes('simsek')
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
  return /\b(?:lightning|thunderbolt|thunderstorm|storm\s*cloud|bolt\s*of\s*lightning|şimşek|simsek|yıldırım|yildirim)\b/.test(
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
    } else if (tpl === 'route_map') {
      primaryCandidates.push({
        atSec: round2(Math.max(0, sc.startSec + 0.4)),
        file: 'map_chime.wav',
        volumeDb: resolveDb('map_chime.wav', baseDb),
        label: `Harita Rotası (#${sc.orderNumber})`,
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
