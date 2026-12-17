/**
 * Belgesel Stüdyosu v5.2.0 — Saf Toplu Efekt Yönetimi Yardımcıları (`bulkEffectsManager.ts`)
 *
 * - Tüm projedeki aktif ses efektlerini (dosya yoluna göre gruplu) ve görsel efektleri
 *   (profile göre gruplu) deterministik olarak özetler.
 * - Tek sahneden veya tüm projeden hedeflenen bir ses/görsel efekti diğer efektlere
 *   dokunmadan çıkarır ya da tümünü tek tıkla temizler.
 */

import type {
  AtmosphereFxProfile,
  AutoSfxPlanPreviewItem,
  RealSfxEvent,
  SceneCustomSfxConfig,
  TimelineScene,
} from '../types/editor';
import {
  buildActiveFlatSfxList,
  clampFlatSfxDb,
  FLAT_SFX_DEFAULT_CUSTOM_DB,
  normalizeFlatSfxPathKey,
  serializeFlatSfxListToScenePatch,
  type ActiveFlatSfxItem,
} from './sfxFlatList';
import {
  buildActiveFlatVfxList,
  normalizeAtmosphereFxLayers,
  serializeFlatVfxListToScenePatch,
  syncEmbeddedMotionAtmosphereForVfxChange,
} from './vfxFlatList';

export const VFX_PROFILE_META_TR: Record<
  AtmosphereFxProfile,
  { labelTr: string; emoji: string }
> = {
  lightning: { labelTr: 'Şimşek', emoji: '🌩️' },
  rain: { labelTr: 'Yağmur', emoji: '🌧️' },
  smoke: { labelTr: 'Duman', emoji: '🌫️' },
  embers: { labelTr: 'Köz / Kıvılcım', emoji: '🔥' },
  mist_wind: { labelTr: 'Sis & Rüzgar', emoji: '💨' },
  god_rays: { labelTr: 'Güneş Hüzmesi', emoji: '☀️' },
};

export interface SummarizeProjectEffectsOptions {
  matchedRealSfxBySceneIndex?: ReadonlyMap<number, RealSfxEvent> | null;
  autoMatchByKey?: Record<string, AutoSfxPlanPreviewItem> | null;
  userDefaults?: Record<string, number> | null;
  strictPlannedOnly?: boolean;
  allowAutoGuess?: boolean;
}

export interface ProjectSfxSummaryItem {
  key: string;
  path: string;
  label: string;
  count: number;
  sceneNumbers: number[];
  sceneIndices: number[];
  volumeDb: number;
}

export interface ProjectVfxSummaryItem {
  profile: AtmosphereFxProfile;
  labelTr: string;
  emoji: string;
  count: number;
  sceneNumbers: number[];
  sceneIndices: number[];
}

export interface ProjectEffectsSummary {
  sfx: ProjectSfxSummaryItem[];
  vfx: ProjectVfxSummaryItem[];
  totalSfxCount: number;
  totalVfxCount: number;
}

function getBaseFilename(relPath: string): string {
  const clean = String(relPath || '').trim().replace(/\\/g, '/');
  const parts = clean.split('/').filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function stripAudioExt(name: string): string {
  return name.replace(/\.(?:mp3|wav|ogg|m4a|flac|aac)$/i, '');
}

/**
 * Matches an SFX path against either a full relative path (`ambience/temple.mp3`),
 * a filename (`temple.mp3`), or a bare token/stem (`temple`).
 */
export function doesSfxPathMatchTarget(
  candidatePath: string,
  targetPath: string
): boolean {
  const candNorm = normalizeFlatSfxPathKey(candidatePath);
  const targetNorm = normalizeFlatSfxPathKey(targetPath);
  if (!candNorm || !targetNorm) return false;
  if (candNorm === targetNorm) return true;

  const candBase = getBaseFilename(candNorm);
  const targetBase = getBaseFilename(targetNorm);
  if (!targetNorm.includes('/') && candBase === targetBase) {
    return true;
  }

  const targetLooksLikeFilename = /\.(?:mp3|wav|ogg|m4a|flac|aac)$/i.test(targetNorm);
  if (!targetLooksLikeFilename && !targetNorm.includes('/')) {
    const candStem = stripAudioExt(candBase);
    const targetStem = stripAudioExt(targetBase);
    if (candStem === targetStem) return true;
    if (targetStem.length >= 3 && candNorm.includes(targetStem)) {
      return true;
    }
  }
  return false;
}

function resolveAutoMatchForScene(
  scene: TimelineScene,
  autoMatchByKey?: Record<string, AutoSfxPlanPreviewItem> | null
): AutoSfxPlanPreviewItem | null {
  if (!autoMatchByKey) return null;
  if (scene.id && autoMatchByKey[scene.id]) return autoMatchByKey[scene.id];
  if (typeof scene.orderNumber === 'number') {
    return autoMatchByKey[`order:${scene.orderNumber}`] ?? null;
  }
  return null;
}

export function summarizeProjectEffects(
  scenes: ReadonlyArray<TimelineScene>,
  options: SummarizeProjectEffectsOptions = {}
): ProjectEffectsSummary {
  if (!Array.isArray(scenes) || scenes.length === 0) {
    return { sfx: [], vfx: [], totalSfxCount: 0, totalVfxCount: 0 };
  }

  const strictPlannedOnly =
    options.allowAutoGuess === true ? false : options.strictPlannedOnly !== false;

  const sfxMap = new Map<
    string,
    {
      key: string;
      path: string;
      label: string;
      sceneNumbers: number[];
      sceneIndices: number[];
      volumeDb: number;
    }
  >();

  const vfxMap = new Map<
    AtmosphereFxProfile,
    {
      profile: AtmosphereFxProfile;
      labelTr: string;
      emoji: string;
      sceneNumbers: number[];
      sceneIndices: number[];
    }
  >();

  let totalSfxCount = 0;
  let totalVfxCount = 0;

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    if (!sc) continue;
    const orderNumber = typeof sc.orderNumber === 'number' ? sc.orderNumber : i + 1;

    const flatSfx = buildActiveFlatSfxList({
      scene: sc,
      matchedRealSfx: options.matchedRealSfxBySceneIndex?.get(i) ?? null,
      autoMatch: resolveAutoMatchForScene(sc, options.autoMatchByKey),
      userDefaults: options.userDefaults ?? null,
    });

    for (const item of flatSfx) {
      const key = normalizeFlatSfxPathKey(item.path);
      if (!key) continue;
      totalSfxCount += 1;
      const existing = sfxMap.get(key);
      if (existing) {
        if (!existing.sceneIndices.includes(i)) {
          existing.sceneIndices.push(i);
          existing.sceneNumbers.push(orderNumber);
        }
      } else {
        sfxMap.set(key, {
          key,
          path: item.path,
          label: item.label || getBaseFilename(item.path),
          sceneIndices: [i],
          sceneNumbers: [orderNumber],
          volumeDb: item.volumeDb,
        });
      }
    }

    const flatVfx = buildActiveFlatVfxList(sc, { strictPlannedOnly });
    for (const v of flatVfx) {
      totalVfxCount += 1;
      const meta = VFX_PROFILE_META_TR[v.profile] || { labelTr: v.profile, emoji: '✨' };
      const existing = vfxMap.get(v.profile);
      if (existing) {
        if (!existing.sceneIndices.includes(i)) {
          existing.sceneIndices.push(i);
          existing.sceneNumbers.push(orderNumber);
        }
      } else {
        vfxMap.set(v.profile, {
          profile: v.profile,
          labelTr: meta.labelTr,
          emoji: meta.emoji,
          sceneIndices: [i],
          sceneNumbers: [orderNumber],
        });
      }
    }
  }

  const sfx: ProjectSfxSummaryItem[] = Array.from(sfxMap.values())
    .map((entry) => ({
      ...entry,
      count: entry.sceneIndices.length,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const vfx: ProjectVfxSummaryItem[] = Array.from(vfxMap.values())
    .map((entry) => ({
      ...entry,
      count: entry.sceneIndices.length,
    }))
    .sort((a, b) => b.count - a.count || a.labelTr.localeCompare(b.labelTr));

  return { sfx, vfx, totalSfxCount, totalVfxCount };
}

export interface RemoveSfxFromSceneOptions {
  matchedRealSfx?: RealSfxEvent | null;
  autoMatch?: AutoSfxPlanPreviewItem | null;
  userDefaults?: Record<string, number> | null;
}

export function removeSfxFromScene(
  scene: TimelineScene,
  targetPath: string,
  options: RemoveSfxFromSceneOptions = {}
): { scene: TimelineScene; removed: boolean } {
  if (!scene || !targetPath || !targetPath.trim()) {
    return { scene, removed: false };
  }

  const flatSfx = buildActiveFlatSfxList({
    scene,
    matchedRealSfx: options.matchedRealSfx ?? null,
    autoMatch: options.autoMatch ?? null,
    userDefaults: options.userDefaults ?? null,
  });

  const remainingFlat: ActiveFlatSfxItem[] = flatSfx.filter(
    (item) => !doesSfxPathMatchTarget(item.path, targetPath)
  );

  const plannedArr = Array.isArray(scene.plannedSfx) ? scene.plannedSfx : null;
  const remainingPlanned = plannedArr
    ? plannedArr.filter((p) => !doesSfxPathMatchTarget(p, targetPath))
    : null;

  const removedFromFlat = remainingFlat.length < flatSfx.length;
  const removedFromPlanned =
    plannedArr !== null &&
    remainingPlanned !== null &&
    remainingPlanned.length < plannedArr.length;

  // Also check raw customSfx / extraSfx directly in case buildActiveFlatSfxList omitted anything edge-case
  const rawList: ActiveFlatSfxItem[] = [];
  if (!removedFromFlat && flatSfx.length === 0) {
    if (scene.customSfx?.path && doesSfxPathMatchTarget(scene.customSfx.path, targetPath)) {
      if (Array.isArray(scene.extraSfx)) {
        for (const ex of scene.extraSfx) {
          if (ex?.path && !doesSfxPathMatchTarget(ex.path, targetPath)) {
            rawList.push({
              path: ex.path,
              label: ex.label || getBaseFilename(ex.path),
              volumeDb: clampFlatSfxDb(ex.volumeDb, FLAT_SFX_DEFAULT_CUSTOM_DB),
              isAuto: false,
            });
          }
        }
      }
      const patch = serializeFlatSfxListToScenePatch(rawList);
      return {
        scene: {
          ...scene,
          ...patch,
          ...(remainingPlanned !== null ? { plannedSfx: remainingPlanned } : {}),
        },
        removed: true,
      };
    }
  }

  if (!removedFromFlat && !removedFromPlanned) {
    return { scene, removed: false };
  }

  const patch = serializeFlatSfxListToScenePatch(remainingFlat);
  return {
    scene: {
      ...scene,
      ...patch,
      ...(remainingPlanned !== null ? { plannedSfx: remainingPlanned } : {}),
    },
    removed: true,
  };
}

export interface RemoveSfxAllOptions {
  matchedRealSfxBySceneIndex?: ReadonlyMap<number, RealSfxEvent> | null;
  autoMatchByKey?: Record<string, AutoSfxPlanPreviewItem> | null;
  userDefaults?: Record<string, number> | null;
}

export function removeSfxFromAllScenes(
  scenes: ReadonlyArray<TimelineScene>,
  targetPath: string,
  options: RemoveSfxAllOptions = {}
): {
  scenes: TimelineScene[];
  removedFromCount: number;
  modifiedSceneIndices: number[];
} {
  if (!Array.isArray(scenes) || scenes.length === 0 || !targetPath || !targetPath.trim()) {
    return {
      scenes: Array.isArray(scenes) ? [...scenes] : [],
      removedFromCount: 0,
      modifiedSceneIndices: [],
    };
  }

  const modifiedSceneIndices: number[] = [];
  const nextScenes = scenes.map((sc, idx) => {
    const res = removeSfxFromScene(sc, targetPath, {
      matchedRealSfx: options.matchedRealSfxBySceneIndex?.get(idx) ?? null,
      autoMatch: resolveAutoMatchForScene(sc, options.autoMatchByKey),
      userDefaults: options.userDefaults ?? null,
    });
    if (res.removed) {
      modifiedSceneIndices.push(idx);
      return res.scene;
    }
    return sc;
  });

  return {
    scenes: nextScenes,
    removedFromCount: modifiedSceneIndices.length,
    modifiedSceneIndices,
  };
}

export function removeVfxFromScene(
  scene: TimelineScene,
  targetProfile: AtmosphereFxProfile,
  options: { strictPlannedOnly?: boolean; allowAutoGuess?: boolean } = {}
): { scene: TimelineScene; removed: boolean } {
  if (!scene || !targetProfile) {
    return { scene, removed: false };
  }

  const strictPlannedOnly =
    options.allowAutoGuess === true ? false : options.strictPlannedOnly !== false;
  const activeVfx = buildActiveFlatVfxList(scene, { strictPlannedOnly });
  const remainingProfiles = activeVfx
    .map((v) => v.profile)
    .filter((prof) => prof !== targetProfile);

  const plannedArr = Array.isArray(scene.plannedVisualFx) ? scene.plannedVisualFx : null;
  const remainingPlanned = plannedArr
    ? normalizeAtmosphereFxLayers(plannedArr.filter((p) => p !== targetProfile))
    : null;

  const removedFromActive = remainingProfiles.length < activeVfx.length;
  const removedFromPlanned =
    plannedArr !== null &&
    remainingPlanned !== null &&
    remainingPlanned.length < plannedArr.length;

  if (!removedFromActive && !removedFromPlanned) {
    return { scene, removed: false };
  }

  const patch = serializeFlatVfxListToScenePatch(remainingProfiles);
  const syncedMotionSpec = syncEmbeddedMotionAtmosphereForVfxChange(scene, remainingProfiles);
  return {
    scene: {
      ...scene,
      atmosphereFxLayers: patch.atmosphereFxLayers ?? [],
      atmosphereFxOverride: remainingProfiles.length > 0 ? patch.atmosphereFxOverride : 'none',
      ...(remainingPlanned !== null ? { plannedVisualFx: remainingPlanned } : {}),
      ...(syncedMotionSpec
        ? { motionSpec: syncedMotionSpec, staleMotionBackdrop: true }
        : {}),
    },
    removed: true,
  };
}

export function removeVfxFromAllScenes(
  scenes: ReadonlyArray<TimelineScene>,
  targetProfile: AtmosphereFxProfile,
  options: { strictPlannedOnly?: boolean; allowAutoGuess?: boolean } = {}
): {
  scenes: TimelineScene[];
  removedFromCount: number;
  modifiedSceneIndices: number[];
} {
  if (!Array.isArray(scenes) || scenes.length === 0 || !targetProfile) {
    return {
      scenes: Array.isArray(scenes) ? [...scenes] : [],
      removedFromCount: 0,
      modifiedSceneIndices: [],
    };
  }

  const modifiedSceneIndices: number[] = [];
  const nextScenes = scenes.map((sc, idx) => {
    const res = removeVfxFromScene(sc, targetProfile, options);
    if (res.removed) {
      modifiedSceneIndices.push(idx);
      return res.scene;
    }
    return sc;
  });

  return {
    scenes: nextScenes,
    removedFromCount: modifiedSceneIndices.length,
    modifiedSceneIndices,
  };
}

export function clearAllEffectsFromScene(scene: TimelineScene): TimelineScene {
  if (!scene) return scene;

  let nextMotionSpec = scene.motionSpec;
  if (
    scene.motionSpec &&
    scene.motionSpec.template === 'living_photo' &&
    scene.motionSpec.data &&
    typeof scene.motionSpec.data === 'object'
  ) {
    const data = scene.motionSpec.data as Record<string, unknown>;
    const hadActors = Array.isArray(data.actors) && data.actors.length > 0;
    const hadShimmer = data.waterShimmer === true;
    if (hadActors || hadShimmer) {
      nextMotionSpec = {
        ...scene.motionSpec,
        data: {
          ...data,
          ...(hadActors ? { actors: [] } : {}),
          ...(hadShimmer ? { waterShimmer: false } : {}),
        },
      };
    }
  }

  const baseMotionScene: TimelineScene =
    nextMotionSpec !== scene.motionSpec ? { ...scene, motionSpec: nextMotionSpec } : scene;
  const clearedAtmoSpec = syncEmbeddedMotionAtmosphereForVfxChange(baseMotionScene, []);
  if (clearedAtmoSpec) {
    nextMotionSpec = clearedAtmoSpec;
  }

  return {
    ...scene,
    customSfx: null,
    extraSfx: [],
    sfxVolumeDb: null,
    muteAutoSfx: true,
    sfxLocked: true,
    atmosphereFxLayers: [],
    atmosphereFxOverride: 'none',
    ...(Array.isArray(scene.plannedSfx) ? { plannedSfx: [] } : {}),
    ...(Array.isArray(scene.plannedVisualFx) ? { plannedVisualFx: [] } : {}),
    ...(nextMotionSpec !== scene.motionSpec
      ? { motionSpec: nextMotionSpec, staleMotionBackdrop: true }
      : {}),
  };
}

export function clearAllSfxAcrossProject(
  scenes: ReadonlyArray<TimelineScene>
): {
  scenes: TimelineScene[];
  clearedSceneCount: number;
  modifiedSceneIndices: number[];
} {
  if (!Array.isArray(scenes) || scenes.length === 0) {
    return { scenes: [], clearedSceneCount: 0, modifiedSceneIndices: [] };
  }

  const modifiedSceneIndices: number[] = [];
  const nextScenes = scenes.map((sc, idx) => {
    const hadCustom = Boolean(sc.customSfx && sc.customSfx.path);
    const hadExtra = Array.isArray(sc.extraSfx) && sc.extraSfx.length > 0;
    const hadPlanned = Array.isArray(sc.plannedSfx) && sc.plannedSfx.length > 0;
    const needsLockMute = sc.muteAutoSfx !== true || sc.sfxLocked !== true;
    const hadDb = sc.sfxVolumeDb !== null && sc.sfxVolumeDb !== undefined;

    if (hadCustom || hadExtra || hadPlanned || needsLockMute || hadDb) {
      modifiedSceneIndices.push(idx);
    }

    return {
      ...sc,
      customSfx: null,
      extraSfx: [] as SceneCustomSfxConfig[],
      sfxVolumeDb: null,
      muteAutoSfx: true,
      sfxLocked: true,
      ...(Array.isArray(sc.plannedSfx) ? { plannedSfx: [] } : {}),
    };
  });

  return {
    scenes: nextScenes,
    clearedSceneCount: modifiedSceneIndices.length,
    modifiedSceneIndices,
  };
}

export function clearAllVfxAcrossProject(
  scenes: ReadonlyArray<TimelineScene>
): {
  scenes: TimelineScene[];
  clearedSceneCount: number;
  modifiedSceneIndices: number[];
} {
  if (!Array.isArray(scenes) || scenes.length === 0) {
    return { scenes: [], clearedSceneCount: 0, modifiedSceneIndices: [] };
  }

  const modifiedSceneIndices: number[] = [];
  const nextScenes = scenes.map((sc, idx) => {
    const hadLayers = Array.isArray(sc.atmosphereFxLayers) && sc.atmosphereFxLayers.length > 0;
    const hadPlanned = Array.isArray(sc.plannedVisualFx) && sc.plannedVisualFx.length > 0;
    const hadOverride = sc.atmosphereFxOverride !== 'none';

    if (hadLayers || hadPlanned || hadOverride) {
      modifiedSceneIndices.push(idx);
    }

    return {
      ...sc,
      atmosphereFxLayers: [] as AtmosphereFxProfile[],
      atmosphereFxOverride: 'none' as const,
      ...(Array.isArray(sc.plannedVisualFx) ? { plannedVisualFx: [] } : {}),
    };
  });

  return {
    scenes: nextScenes,
    clearedSceneCount: modifiedSceneIndices.length,
    modifiedSceneIndices,
  };
}
