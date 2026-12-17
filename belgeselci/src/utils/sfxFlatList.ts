/**
 * Belgesel Stüdyosu v5.1.3 — Saf Apple Tek-Liste SFX Dönüştürücü (`sfxFlatList.ts`)
 *
 * Mevcut `TimelineScene` veri modelini (`customSfx`, `extraSfx`, `muteAutoSfx`, `sfxLocked`,
 * `sfxVolumeDb`) ve `render_v2.py` / `useLiveStudioAudio.ts` sözleşmesini %100 koruyarak
 * sahnedeki tüm aktif sesleri (otomatik + manuel + ek katmanlar) tek bir düz listeye dönüştürür
 * ve her ekleme/çıkarma/dB değişikliğini atomik `TimelineScene` yamasına serileştirir.
 */

import {
  MAX_SCENE_EXTRA_SFX,
  type AutoSfxPlanPreviewItem,
  type RealSfxEvent,
  type SceneCustomSfxConfig,
  type SfxLibraryEntryItem,
  type TimelineScene,
} from '../types/editor';
import { lookupUserSfxDefaultDbForRealSfx } from './sfxMatcher';
import { resolveEffectiveSceneSfxPath } from './sfxPlanner';

export const MAX_ACTIVE_FLAT_SFX = 1 + MAX_SCENE_EXTRA_SFX; // 4
export const FLAT_SFX_MIN_DB = -40;
export const FLAT_SFX_MAX_DB = 0;
export const FLAT_SFX_DEFAULT_CUSTOM_DB = -18;
export const FLAT_SFX_DEFAULT_CELESTIAL_DB = -22;
export const FLAT_SFX_DEFAULT_AUTO_DB = -14;

function getDefaultDbForFlatSfxPath(relPath: string): number {
  const key = normalizeFlatSfxPathKey(relPath);
  if (key.startsWith('celestial_voice/') || key.includes('celestial_sky_echo')) {
    return FLAT_SFX_DEFAULT_CELESTIAL_DB;
  }
  return FLAT_SFX_DEFAULT_CUSTOM_DB;
}

export interface ActiveFlatSfxItem {
  /** `sfx-library/` içi göreli yol (ör. `ambience/rain.mp3`, `thunder_lightning/thunder_crack_rumble.mp3`) */
  path: string;
  /** Kullanıcıya gösterilen temiz ad */
  label: string;
  /** Etkin ses seviyesi (-40..0 dB) */
  volumeDb: number;
  /** Otomatik eşleşmeden geliyorsa true, elle eklenmiş/sabitlenmişse false */
  isAuto: boolean;
  /** Opsiyonel kategori / gerekçe bilgisi (tooltip için) */
  categoryLabelTr?: string;
  reasonTr?: string;
  fadeInSec?: number;
  fadeOutSec?: number;
}

export interface BuildActiveFlatSfxListParams {
  scene: TimelineScene;
  matchedRealSfx?: RealSfxEvent | null;
  autoMatch?: AutoSfxPlanPreviewItem | null;
  userDefaults?: Record<string, number> | null;
  savedUserDefaultDb?: number | null;
}

export interface SceneSfxPatch {
  customSfx: SceneCustomSfxConfig | null;
  extraSfx: SceneCustomSfxConfig[];
  muteAutoSfx?: boolean;
  sfxLocked: boolean;
  sfxVolumeDb: number | null;
}

export function normalizeFlatSfxPathKey(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .toLowerCase();
}

export function clampFlatSfxDb(
  db: number | null | undefined,
  fallback: number = FLAT_SFX_DEFAULT_CUSTOM_DB
): number {
  if (typeof db !== 'number' || !Number.isFinite(db)) return fallback;
  return Math.max(FLAT_SFX_MIN_DB, Math.min(FLAT_SFX_MAX_DB, Math.round(db)));
}

function getBaseFilename(relPath: string): string {
  const parts = String(relPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean);
  return parts[parts.length - 1] || relPath;
}

function finiteOrUndefined(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

export function resolveRealSfxRelPathForFlatList(ev?: RealSfxEvent | null): string | null {
  if (!ev) return null;
  if (ev.relPath && ev.relPath.trim()) return ev.relPath.trim();
  const norm = String(ev.filePath || '').replace(/\\/g, '/');
  const idx = norm.toLowerCase().lastIndexOf('/sfx-library/');
  if (idx >= 0) return norm.slice(idx + '/sfx-library/'.length).replace(/^\/+/, '');
  const base = ev.fileName || getBaseFilename(norm);
  return ev.categoryId && base ? `${ev.categoryId}/${base}` : base || null;
}

/**
 * Sahnedeki tüm aktif sesleri (Katman 1 — özel `customSfx` veya susturulmadıysa
 * `matchedRealSfx` / `autoMatch` — artı tüm `scene.extraSfx` öğeleri) tek bir düz dizi
 * (`ActiveFlatSfxItem[]`, maks. 4 ses) olarak döndürür.
 */
export function buildActiveFlatSfxList(
  params: BuildActiveFlatSfxListParams
): ActiveFlatSfxItem[] {
  const { scene, matchedRealSfx = null, autoMatch = null, userDefaults = null, savedUserDefaultDb = null } = params;
  if (!scene) return [];

  const items: ActiveFlatSfxItem[] = [];
  const seenKeys = new Set<string>();

  const isMuted = scene.muteAutoSfx === true;
  const isSfxLocked = scene.sfxLocked === true;
  const customPath = String(scene.customSfx?.path || '').trim();
  const sceneVolumeOverrideDb = finiteOrUndefined(scene.sfxVolumeDb);
  const savedDefDb = finiteOrUndefined(savedUserDefaultDb);

  // 1. Katman 1 (özel customSfx veya susturulmadıysa otomatik real/auto SFX)
  if (!isMuted) {
    if (customPath) {
      const key = normalizeFlatSfxPathKey(customPath);
      if (key) {
        const baseName = getBaseFilename(customPath);
        const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, customPath, baseName);
        const customDb = finiteOrUndefined(scene.customSfx?.volumeDb);
        const pathFallbackDb = getDefaultDbForFlatSfxPath(customPath);
        const volDb = clampFlatSfxDb(
          sceneVolumeOverrideDb ?? customDb ?? userDefDb ?? savedDefDb ?? pathFallbackDb,
          pathFallbackDb
        );
        seenKeys.add(key);
        items.push({
          path: customPath,
          label: (scene.customSfx?.label || '').trim() || baseName,
          volumeDb: volDb,
          isAuto: false,
          fadeInSec: finiteOrUndefined(scene.customSfx?.fadeInSec),
          fadeOutSec: finiteOrUndefined(scene.customSfx?.fadeOutSec),
        });
      }
    } else {
      const realRelPath = !isSfxLocked ? resolveRealSfxRelPathForFlatList(matchedRealSfx) : null;
      if (realRelPath && matchedRealSfx) {
        const key = normalizeFlatSfxPathKey(realRelPath);
        if (key) {
          const baseName = matchedRealSfx.fileName || getBaseFilename(realRelPath);
          const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, realRelPath, baseName);
          const volDb = clampFlatSfxDb(
            sceneVolumeOverrideDb ??
              userDefDb ??
              savedDefDb ??
              finiteOrUndefined(matchedRealSfx.volumeDb) ??
              FLAT_SFX_DEFAULT_AUTO_DB,
            FLAT_SFX_DEFAULT_AUTO_DB
          );
          seenKeys.add(key);
          items.push({
            path: realRelPath,
            label: baseName,
            volumeDb: volDb,
            isAuto: true,
            categoryLabelTr: matchedRealSfx.categoryLabelTr || matchedRealSfx.categoryId,
            reasonTr: matchedRealSfx.reasonTr,
            fadeInSec: finiteOrUndefined(matchedRealSfx.fadeInSec),
            fadeOutSec: finiteOrUndefined(matchedRealSfx.fadeOutSec),
          });
        }
      } else if (autoMatch && autoMatch.kind !== 'none') {
        const effPath = resolveEffectiveSceneSfxPath(scene, autoMatch);
        if (effPath) {
          const key = normalizeFlatSfxPathKey(effPath);
          if (key) {
            const baseName = autoMatch.fileName || getBaseFilename(effPath);
            const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, effPath, baseName);
            const volDb = clampFlatSfxDb(
              sceneVolumeOverrideDb ??
                userDefDb ??
                savedDefDb ??
                finiteOrUndefined(autoMatch.defaultVolumeDb) ??
                FLAT_SFX_DEFAULT_AUTO_DB,
              FLAT_SFX_DEFAULT_AUTO_DB
            );
            seenKeys.add(key);
            items.push({
              path: effPath,
              label: (autoMatch.labelTr || autoMatch.concept || baseName).trim(),
              volumeDb: volDb,
              isAuto: true,
            });
          }
        }
      } else if (!isSfxLocked && Array.isArray(scene.plannedSfx) && scene.plannedSfx.length > 0) {
        const plannedPath = String(scene.plannedSfx[0] || '').trim();
        const key = normalizeFlatSfxPathKey(plannedPath);
        if (key) {
          const baseName = getBaseFilename(plannedPath);
          const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, plannedPath, baseName);
          const pathFallbackDb = getDefaultDbForFlatSfxPath(plannedPath);
          const volDb = clampFlatSfxDb(
            sceneVolumeOverrideDb ?? userDefDb ?? savedDefDb ?? pathFallbackDb,
            pathFallbackDb
          );
          seenKeys.add(key);
          items.push({
            path: plannedPath,
            label: baseName,
            volumeDb: volDb,
            isAuto: true,
          });
        }
      }
    }
  }

  // 2. Ek katmanlar (`scene.extraSfx`) tek düz listeye eklenir (tekilleştirilmiş, maks. 4 toplam)
  if (Array.isArray(scene.extraSfx) && scene.extraSfx.length > 0) {
    for (const extra of scene.extraSfx) {
      if (items.length >= MAX_ACTIVE_FLAT_SFX) break;
      if (!extra || typeof extra.path !== 'string') continue;
      const cleanPath = extra.path.trim();
      if (!cleanPath) continue;
      const key = normalizeFlatSfxPathKey(cleanPath);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      const baseName = getBaseFilename(cleanPath);
      const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, cleanPath, baseName);
      const pathFallbackDb = getDefaultDbForFlatSfxPath(cleanPath);
      const volDb = clampFlatSfxDb(
        finiteOrUndefined(extra.volumeDb) ?? userDefDb ?? pathFallbackDb,
        pathFallbackDb
      );
      items.push({
        path: cleanPath,
        label: (typeof extra.label === 'string' && extra.label.trim()) || baseName,
        volumeDb: volDb,
        isAuto: false,
        fadeInSec: finiteOrUndefined(extra.fadeInSec),
        fadeOutSec: finiteOrUndefined(extra.fadeOutSec),
      });
    }
  }

  return items;
}

/**
 * Kütüphaneden yeni bir sesi mevcut aktif ses listesine (mevcutları silmeden) ekler.
 * `user_sfx_defaults.json` kaydı varsa doğrudan o dB değeriyle başlatır.
 */
export function appendLibraryItemToFlatSfxList(
  currentList: readonly ActiveFlatSfxItem[],
  item: Pick<SfxLibraryEntryItem, 'relPath' | 'name'>,
  userDefaults?: Record<string, number> | null
): ActiveFlatSfxItem[] {
  const cleanPath = String(item?.relPath || '').trim();
  const key = normalizeFlatSfxPathKey(cleanPath);
  if (!key) return [...currentList];
  if (currentList.length >= MAX_ACTIVE_FLAT_SFX) return [...currentList];
  if (currentList.some((entry) => normalizeFlatSfxPathKey(entry.path) === key)) {
    return [...currentList];
  }
  const baseName = item.name?.trim() || getBaseFilename(cleanPath);
  const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, cleanPath, baseName);
  const pathFallbackDb = getDefaultDbForFlatSfxPath(cleanPath);
  const initialDb = clampFlatSfxDb(userDefDb ?? pathFallbackDb, pathFallbackDb);
  return [
    ...currentList,
    {
      path: cleanPath,
      label: baseName,
      volumeDb: initialDb,
      isAuto: false,
    },
  ];
}

/**
 * Düz aktif ses listesini (`ActiveFlatSfxItem[]`) `TimelineScene` yamasına dönüştürür:
 *  - Aynı dosya yolunu tekilleştirir, en fazla `4` ses (`1 + MAX_SCENE_EXTRA_SFX`) tutar,
 *    dB'yi `-40..0` aralığında korur.
 *  - Liste boşsa (`nextList.length === 0`): `{ customSfx: null, extraSfx: [], muteAutoSfx: true, sfxLocked: true, sfxVolumeDb: null }`.
 *  - Liste doluysa (`nextList.length >= 1`): `{ customSfx: nextList[0], extraSfx: nextList.slice(1), muteAutoSfx: undefined, sfxLocked: true, sfxVolumeDb: nextList[0].volumeDb }`.
 */
export function serializeFlatSfxListToScenePatch(
  nextList: ReadonlyArray<
    Pick<ActiveFlatSfxItem, 'path' | 'label' | 'volumeDb' | 'fadeInSec' | 'fadeOutSec'>
  >
): SceneSfxPatch {
  const cleaned: SceneCustomSfxConfig[] = [];
  const seen = new Set<string>();

  if (Array.isArray(nextList)) {
    for (const raw of nextList) {
      if (!raw || typeof raw.path !== 'string') continue;
      const cleanPath = raw.path.trim();
      if (!cleanPath) continue;
      const key = normalizeFlatSfxPathKey(cleanPath);
      if (!key || seen.has(key)) continue;
      seen.add(key);

      const pathFallbackDb = getDefaultDbForFlatSfxPath(cleanPath);
      const db = clampFlatSfxDb(raw.volumeDb, pathFallbackDb);
      const label =
        typeof raw.label === 'string' && raw.label.trim()
          ? raw.label.trim()
          : getBaseFilename(cleanPath);

      const cfg: SceneCustomSfxConfig = {
        path: cleanPath,
        label,
        volumeDb: db,
      };
      if (typeof raw.fadeInSec === 'number' && Number.isFinite(raw.fadeInSec) && raw.fadeInSec >= 0) {
        cfg.fadeInSec = raw.fadeInSec;
      }
      if (typeof raw.fadeOutSec === 'number' && Number.isFinite(raw.fadeOutSec) && raw.fadeOutSec >= 0) {
        cfg.fadeOutSec = raw.fadeOutSec;
      }
      cleaned.push(cfg);
      if (cleaned.length >= MAX_ACTIVE_FLAT_SFX) break;
    }
  }

  if (cleaned.length === 0) {
    return {
      customSfx: null,
      extraSfx: [],
      muteAutoSfx: true,
      sfxLocked: true,
      sfxVolumeDb: null,
    };
  }

  const primary = cleaned[0];
  return {
    customSfx: primary,
    extraSfx: cleaned.slice(1),
    muteAutoSfx: undefined,
    sfxLocked: true,
    sfxVolumeDb: primary.volumeDb ?? FLAT_SFX_DEFAULT_CUSTOM_DB,
  };
}

/**
 * Sahneyi tüm manuel SFX değişikliklerinden arındırıp otomatik moda sıfırlar.
 */
export function buildResetAutoSfxPatch(): SceneSfxPatch {
  return {
    customSfx: null,
    extraSfx: [],
    muteAutoSfx: undefined,
    sfxLocked: false,
    sfxVolumeDb: null,
  };
}
