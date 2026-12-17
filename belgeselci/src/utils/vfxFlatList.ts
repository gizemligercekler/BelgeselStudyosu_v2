/**
 * Belgesel Stüdyosu v5.1.4 — Saf Apple Tek-Liste Multi-VFX Dönüştürücü (`vfxFlatList.ts`)
 *
 * Mevcut `TimelineScene` veri modelini (`atmosphereFxOverride` + yeni `atmosphereFxLayers`, maks. 3)
 * %100 geriye uyumlu biçimde tek bir düz aktif görsel efekt listesine (`ActiveFlatVfxItem[]`) dönüştürür
 * ve her ekleme/çıkarma/sıfırlama işlemini atomik `TimelineScene` yamasına serileştirir.
 */

import {
  ATMOSPHERE_FX_PROFILES,
  MAX_SCENE_VISUAL_FX,
  type AtmosphereFxOverride,
  type AtmosphereFxProfile,
  type TimelineScene,
} from '../types/editor';
import {
  normalizeAtmosphereFxOverrideProfile,
  resolveAutoPreviewAtmosphereProfile,
} from '../components/CinemaVfxPreviewOverlay';

export const MAX_ACTIVE_FLAT_VFX = MAX_SCENE_VISUAL_FX; // 3

const VALID_VFX_PROFILE_SET: ReadonlySet<string> = new Set<string>(ATMOSPHERE_FX_PROFILES);

export interface ActiveFlatVfxItem {
  /** 6 sinema-kalitesi volumetrik profilden biri (`lightning | rain | smoke | embers | mist_wind | god_rays`) */
  profile: AtmosphereFxProfile;
  /** Otomatik bağlam algılamasından geliyorsa true, elle eklenmiş/sabitlenmişse false */
  isAuto: boolean;
}

export interface SceneVfxPatch {
  atmosphereFxLayers: AtmosphereFxProfile[] | undefined;
  atmosphereFxOverride: AtmosphereFxOverride;
}

export function isValidAtmosphereFxProfile(raw: unknown): raw is AtmosphereFxProfile {
  if (typeof raw !== 'string') return false;
  return VALID_VFX_PROFILE_SET.has(raw.trim().toLowerCase());
}

/**
 * Verilen diziyi geçerli, tekilleştirilmiş ve en fazla `MAX_SCENE_VISUAL_FX` (3) öğeli
 * `AtmosphereFxProfile[]` listesine temizler.
 */
export function normalizeAtmosphereFxLayers(raw: unknown): AtmosphereFxProfile[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const seen = new Set<AtmosphereFxProfile>();
  const out: AtmosphereFxProfile[] = [];
  for (const item of raw) {
    const candidate =
      typeof item === 'string'
        ? item
        : item && typeof item === 'object' && 'profile' in item
          ? (item as { profile?: unknown }).profile
          : '';
    const norm = String(candidate || '').trim().toLowerCase();
    if (!VALID_VFX_PROFILE_SET.has(norm)) continue;
    const prof = norm as AtmosphereFxProfile;
    if (seen.has(prof)) continue;
    seen.add(prof);
    out.push(prof);
    if (out.length >= MAX_SCENE_VISUAL_FX) break;
  }
  return out;
}

/**
 * Sahnede o an aktif olan tüm görsel efektleri tek düz liste (`ActiveFlatVfxItem[]`) olarak döndürür:
 *  - `atmosphereFxOverride === 'none'` ve `atmosphereFxLayers` boş/tanımsızsa -> `[]`
 *  - `atmosphereFxLayers` doluysa -> o listedeki her profil (`isAuto: false`)
 *  - `atmosphereFxLayers` yoksa ama `atmosphereFxOverride` 6 geçerli profilden biriyse -> `[atmosphereFxOverride]` (`isAuto: false`)
 *  - Açık `plannedVisualFx` varsa -> o listedeki profiller (`isAuto: false`)
 *  - `strictPlannedOnly: true` (varsayılan) -> `[]` (asla kelimeden/temadan otomatik uydurmaz!)
 *  - Yalnızca opt-in `allowAutoGuess: true` verilirse `resolveAutoPreviewAtmosphereProfile` sonucu döner.
 */
export function buildActiveFlatVfxList(
  scene: TimelineScene | null | undefined,
  options?: { strictPlannedOnly?: boolean; allowAutoGuess?: boolean }
): ActiveFlatVfxItem[] {
  if (!scene) return [];

  const strictPlannedOnly =
    options?.allowAutoGuess === true ? false : options?.strictPlannedOnly !== false;
  const layers = normalizeAtmosphereFxLayers(scene.atmosphereFxLayers);
  const override = normalizeAtmosphereFxOverrideProfile(scene.atmosphereFxOverride);

  if (override === 'none' && layers.length === 0) {
    return [];
  }

  if (layers.length > 0) {
    return layers.map((profile) => ({
      profile,
      isAuto: false,
    }));
  }

  if (override !== 'auto' && override !== 'none') {
    return [
      {
        profile: override,
        isAuto: false,
      },
    ];
  }

  const planned = normalizeAtmosphereFxLayers(scene.plannedVisualFx);
  if (planned.length > 0) {
    return planned.map((profile) => ({
      profile,
      isAuto: false,
    }));
  }

  if (strictPlannedOnly) {
    return [];
  }

  const autoProfile = resolveAutoPreviewAtmosphereProfile(scene);
  if (autoProfile) {
    return [
      {
        profile: autoProfile,
        isAuto: true,
      },
    ];
  }

  return [];
}

/**
 * Mevcut aktif listeye yeni bir görsel efekti (mevcutları silmeden, maks. 3) ekler.
 */
export function appendProfileToFlatVfxList(
  currentList: ReadonlyArray<ActiveFlatVfxItem>,
  profile: AtmosphereFxProfile
): ActiveFlatVfxItem[] {
  if (!isValidAtmosphereFxProfile(profile)) return [...currentList];
  if (currentList.length >= MAX_ACTIVE_FLAT_VFX) return [...currentList];
  if (currentList.some((entry) => entry.profile === profile)) return [...currentList];
  return [
    ...currentList,
    {
      profile,
      isAuto: false,
    },
  ];
}

/**
 * Mevcut aktif listeden belirtilen görsel efekti çıkarır (diğerleri korunur).
 */
export function removeProfileFromFlatVfxList(
  currentList: ReadonlyArray<ActiveFlatVfxItem>,
  profile: AtmosphereFxProfile
): ActiveFlatVfxItem[] {
  return currentList.filter((entry) => entry.profile !== profile);
}

/**
 * Düz görsel efekt listesini (`AtmosphereFxProfile[]` veya `ActiveFlatVfxItem[]`)
 * geriye %100 uyumlu temiz `TimelineScene` yamasına serileştirir:
 *  - Tekilleştirir, en fazla `MAX_SCENE_VISUAL_FX` (3) profil tutar.
 *  - `nextProfiles.length === 0` -> `{ atmosphereFxLayers: [], atmosphereFxOverride: 'none' }`
 *    (çıkarılan otomatik efekt arkadan gizlice geri gelmez).
 *  - `nextProfiles.length === 1` -> `{ atmosphereFxLayers: [p0], atmosphereFxOverride: p0 }`
 *  - `nextProfiles.length >= 2` -> `{ atmosphereFxLayers: nextProfiles, atmosphereFxOverride: p0 }`
 */
export function serializeFlatVfxListToScenePatch(
  nextProfiles: ReadonlyArray<AtmosphereFxProfile | Pick<ActiveFlatVfxItem, 'profile'>>
): SceneVfxPatch {
  const cleaned = normalizeAtmosphereFxLayers(nextProfiles);

  if (cleaned.length === 0) {
    return {
      atmosphereFxLayers: [],
      atmosphereFxOverride: 'none',
    };
  }

  if (cleaned.length === 1) {
    return {
      atmosphereFxLayers: [cleaned[0]],
      atmosphereFxOverride: cleaned[0],
    };
  }

  return {
    atmosphereFxLayers: cleaned,
    atmosphereFxOverride: cleaned[0],
  };
}

/**
 * Sahneyi tüm manuel VFX değişikliklerinden arındırıp otomatik bağlam algılamasına sıfırlar.
 */
export function buildResetAutoVfxPatch(): SceneVfxPatch {
  return {
    atmosphereFxLayers: undefined,
    atmosphereFxOverride: 'auto',
  };
}
