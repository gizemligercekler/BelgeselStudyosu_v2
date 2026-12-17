/**
 * Belgesel Stüdyosu v5.2.0 — Plan-Odaklı Sıfır-Sürpriz Efekt Hidrasyonu & Stok Meta Uyum Kalkanı
 *
 * - Yalnızca sahne planında (`plannedVisualFx` / `plannedSfx`) açıkça belirlenen efektleri
 *   doğrudan `atmosphereFxLayers` / `atmosphereFxOverride` / `customSfx` / `extraSfx` / `sfxLocked`
 *   alanlarına yazar (`user_sfx_defaults.json` dB değerleri korunur).
 * - Tema/ambiyans veya soyut kelimelerden (`temple.mp3`, `tapınak`, `ancient_desert`, `sanctuary` vb.)
 *   ASLA efekt uydurmaz.
 * - `stock_video` / `stock_image` seçildiğinde seçilen klibin meta verisi plandaki fiziksel efekti
 *   desteklemiyorsa o efektler otomatik temizlenir (`'none'` / sessiz).
 */

import {
  ATMOSPHERE_FX_PROFILES,
  MAX_SCENE_EXTRA_SFX,
  MAX_SCENE_VISUAL_FX,
  type AtmosphereFxOverride,
  type AtmosphereFxProfile,
  type SceneCustomSfxConfig,
} from '../types/editor';
import {
  inferPhysicalConceptFromSfxName,
  lookupUserSfxDefaultDbForRealSfx,
} from './sfxMatcher';

const VALID_VFX_SET: ReadonlySet<string> = new Set<string>(ATMOSPHERE_FX_PROFILES);
const MAX_TOTAL_SFX = 1 + MAX_SCENE_EXTRA_SFX; // 4

function foldAsciiLower(raw: string): string {
  return String(raw || '')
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

function normalizeSfxKey(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .toLowerCase();
}

function basenameOf(relPath: string): string {
  const parts = String(relPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean);
  return parts[parts.length - 1] || relPath;
}

export function normalizePlannedVisualFxList(raw: unknown): AtmosphereFxProfile[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const seen = new Set<AtmosphereFxProfile>();
  const out: AtmosphereFxProfile[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const norm = item.trim().toLowerCase();
    if (!VALID_VFX_SET.has(norm)) continue;
    const prof = norm as AtmosphereFxProfile;
    if (seen.has(prof)) continue;
    seen.add(prof);
    out.push(prof);
    if (out.length >= MAX_SCENE_VISUAL_FX) break;
  }
  return out;
}

export function resolvePlannedSfxAgainstLibrary(
  rawPlannedSfx: unknown,
  availableSfxRelPaths: ReadonlyArray<string>,
  userDefaults?: Record<string, number> | null
): SceneCustomSfxConfig[] {
  if (!Array.isArray(rawPlannedSfx) || rawPlannedSfx.length === 0) return [];
  if (!Array.isArray(availableSfxRelPaths) || availableSfxRelPaths.length === 0) return [];

  const exactByKey = new Map<string, string>();
  const byBase = new Map<string, string>();
  for (const rel of availableSfxRelPaths) {
    if (typeof rel !== 'string' || !rel.trim()) continue;
    const cleanRel = rel.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    const key = cleanRel.toLowerCase();
    if (!exactByKey.has(key)) exactByKey.set(key, cleanRel);
    const base = basenameOf(cleanRel).toLowerCase();
    if (base && !byBase.has(base)) byBase.set(base, cleanRel);
  }

  const out: SceneCustomSfxConfig[] = [];
  const seen = new Set<string>();

  for (const rawEntry of rawPlannedSfx) {
    if (typeof rawEntry !== 'string') continue;
    const cleanReq = rawEntry.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanReq || cleanReq.toLowerCase() === 'none') continue;
    const reqKey = normalizeSfxKey(cleanReq);
    const reqBase = basenameOf(reqKey);

    const verifiedRel = exactByKey.get(reqKey) || byBase.get(reqBase);
    if (!verifiedRel) continue;

    const dedupKey = normalizeSfxKey(verifiedRel);
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const label = basenameOf(verifiedRel);
    const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, verifiedRel, label);
    const volumeDb = userDefDb !== undefined ? userDefDb : -18;

    out.push({
      path: verifiedRel,
      label,
      volumeDb,
    });
    if (out.length >= MAX_TOTAL_SFX) break;
  }

  return out;
}

export interface ApplyPlannedEffectsOptions {
  availableSfxRelPaths: ReadonlyArray<string>;
  userDefaults?: Record<string, number> | null;
}

export function applyPlannedEffectsToScene<T extends Record<string, unknown>>(
  scene: T,
  options: ApplyPlannedEffectsOptions
): T {
  const mediaType = String(scene.mediaType || '').trim().toLowerCase();
  const isMotion = mediaType === 'motion_graphic';

  const layers = isMotion ? [] : normalizePlannedVisualFxList(scene.plannedVisualFx);
  const override: AtmosphereFxOverride = layers.length > 0 ? layers[0] : 'none';

  const sfxConfigs = resolvePlannedSfxAgainstLibrary(
    scene.plannedSfx,
    options.availableSfxRelPaths,
    options.userDefaults
  );

  const next: Record<string, unknown> = {
    ...scene,
    plannedVisualFx: layers,
    atmosphereFxLayers: layers,
    atmosphereFxOverride: override,
  };

  if (sfxConfigs.length > 0) {
    next.plannedSfx = sfxConfigs.map((c) => c.path);
    next.customSfx = sfxConfigs[0];
    next.extraSfx = sfxConfigs.slice(1);
    next.sfxVolumeDb = sfxConfigs[0].volumeDb;
    next.sfxLocked = true;
    delete next.muteAutoSfx;
  } else {
    next.plannedSfx = [];
    next.customSfx = null;
    next.extraSfx = [];
    next.sfxVolumeDb = null;
    next.muteAutoSfx = true;
    next.sfxLocked = true;
  }

  return next as T;
}

const DRY_LAND_AGRICULTURE_RE =
  /\b(?:wheat\s+field\w*|farmland\w*|farm\s+field\w*|plow(?:ing|ed|s)?|plough(?:ing|ed|s)?|farmer\w*|saban\w*|tarla\w*|ciftci\w*|dry\s+ruins?|stone\s+ruins?|ancient\s+ruin\w*|coastal\s+(?:wheat|farm\w*|plain\w*|hills?|valley\w*|village\w*|fields?|land\w*))\b/;

const STOCK_PHYSICAL_SUPPORT_RE: Readonly<Record<string, RegExp>> = {
  lightning:
    /\b(?:lightning(?:\s+bolts?|\s+strikes?|\s+flash(?:es)?)?|thunderbolt\w*|thunderstorm\w*|thunder(?:ing|clap\w*)?|simsek\w*|yildirim\w*|gok\s*gurultu\w*)\b/,
  thunder:
    /\b(?:lightning(?:\s+bolts?|\s+strikes?|\s+flash(?:es)?)?|thunderbolt\w*|thunderstorm\w*|thunder(?:ing|clap\w*)?|simsek\w*|yildirim\w*|gok\s*gurultu\w*)\b/,
  rain: /\b(?:rain|raining|rainy|rainfall|rainstorm|downpour|drizzle|monsoon|yagmur\w*|saganak\w*)\b/,
  smoke: /\b(?:smoke|smoky|incense|censer|fog|haze|steam|buhur\w*|tutsu\w*|duman\w*)\b/,
  embers:
    /\b(?:fire|flame\w*|torch\w*|ember\w*|spark\w*|campfire|bonfire|wildfire|inferno|blaze|blazing|ates\w*|alev\w*|mesale\w*|koz\w*|yangin\w*)\b/,
  fire: /\b(?:fire|flame\w*|torch\w*|ember\w*|spark\w*|campfire|bonfire|wildfire|inferno|blaze|blazing|ates\w*|alev\w*|mesale\w*|koz\w*|yangin\w*)\b/,
  mist_wind:
    /\b(?:mist\w*|fog\w*|sandstorm\w*|dust\s*storm|wind\w*|breeze|gale|blizzard|sis\w*|puslu\w*|ruzgar\w*)\b/,
  wind: /\b(?:sandstorm\w*|dust\s*storm|wind\w*|breeze|gale|blizzard|desert\s*wind|ruzgar\w*|tipi)\b/,
  god_rays:
    /\b(?:sunbeam\w*|sunray\w*|god\s*rays?|light\s+shaft\w*|light\s+rays?|rays?\s+of\s+light|sunlight\s+beams?|isik\s+huzme\w*|gunes\s+huzme\w*)\b/,
  sea: /\b(?:ocean\w*|sea\s+waves?|crashing\s+waves?|rolling\s+waves?|rough\s+sea|stormy\s+sea|open\s+sea|seascape|sailing\s+ship\w*|harbor\s+water|river\w*|stream\w*|waterfall\w*|deniz\w*|okyanus\w*|dalga\w*|nehir\w*|selale\w*|akarsu\w*)\b/,
  river: /\b(?:river\w*|stream\w*|brook\w*|waterfall\w*|creek\w*|rapids?|nehir\w*|irmak\w*|akarsu\w*|selale\w*)\b/,
  vulture:
    /\b(?:vulture\w*|hawk\w*|eagle\w*|falcon\w*|raptor\w*|birds?\s+of\s+prey|akbaba\w*|kartal\w*|sahin\w*)\b/,
  battle:
    /\b(?:battle\w*|warriors?\s+clashing|soldiers?\s+fighting|army\s+marching|angry\s+crowd|riot|savas\w*|carpisan\w*)\b/,
};

/**
 * Checks whether chosen stock media metadata (`title`, `filename`, `tags`, `category`)
 * visually supports a given physical VFX profile or SFX concept.
 */
export function doesStockMetaSupportEffect(stockMetaText: string, effectKey: string): boolean {
  const normKey = foldAsciiLower(effectKey).replace(/\s+/g, '_');
  const foldedMeta = foldAsciiLower(stockMetaText);
  if (!normKey || !foldedMeta) return false;

  const re = STOCK_PHYSICAL_SUPPORT_RE[normKey];
  if (!re) return false;
  if (normKey === 'sea' && DRY_LAND_AGRICULTURE_RE.test(foldedMeta)) {
    // Require strict water/wave match when dry-land/ruins tokens are present
    return /\b(?:ocean\s+waves?|sea\s+waves?|crashing\s+waves?|sailing\s+ship\w*|waterfall\w*|flowing\s+river|deniz\s+dalga\w*)\b/.test(
      foldedMeta
    );
  }
  return re.test(foldedMeta);
}

export function extractStockMetaTextFromScene(scene: Record<string, unknown>): string {
  const parts: string[] = [];
  if (Array.isArray(scene.candidatesUsed)) {
    for (const c of scene.candidatesUsed) {
      if (!c || typeof c !== 'object') continue;
      const obj = c as Record<string, unknown>;
      for (const k of ['title', 'filename', 'sourceFile']) {
        if (typeof obj[k] === 'string' && String(obj[k]).trim()) parts.push(String(obj[k]).trim());
      }
      if (Array.isArray(obj.tags)) {
        for (const t of obj.tags) {
          if (typeof t === 'string' && t.trim()) parts.push(t.trim());
        }
      }
    }
  }
  if (Array.isArray(scene.videoClips)) {
    for (const clip of scene.videoClips) {
      if (!clip || typeof clip !== 'object') continue;
      const obj = clip as Record<string, unknown>;
      for (const k of ['title', 'sourceFile', 'path']) {
        if (typeof obj[k] === 'string' && String(obj[k]).trim()) parts.push(String(obj[k]).trim());
      }
    }
  }
  const mm = scene.mediaMeta as Record<string, unknown> | undefined;
  if (mm && typeof mm === 'object') {
    for (const k of ['title', 'description', 'category', 'filename']) {
      if (typeof mm[k] === 'string' && String(mm[k]).trim()) parts.push(String(mm[k]).trim());
    }
    if (Array.isArray(mm.tags)) {
      for (const t of mm.tags) {
        if (typeof t === 'string' && t.trim()) parts.push(t.trim());
      }
    }
  }
  for (const k of ['filename', 'sourceFile']) {
    if (typeof scene[k] === 'string' && String(scene[k]).trim()) {
      parts.push(String(scene[k]).trim());
    }
  }
  return parts.join(' ');
}

/**
 * Reconciles planned/active physical visual FX and physical SFX against chosen stock clip metadata.
 * If the chosen stock clip's metadata does NOT support a physical effect, that effect is cleared
 * (`atmosphereFxOverride: 'none'`, `atmosphereFxLayers: []`, `muteAutoSfx: true`, `sfxLocked: true`).
 */
export function reconcilePlannedEffectsWithStockMeta<T extends Record<string, unknown>>(
  scene: T,
  stockMetaText: string
): T {
  const next: Record<string, unknown> = { ...scene };

  // 1. Visual FX reconciliation
  const existingLayers = normalizePlannedVisualFxList(scene.atmosphereFxLayers);
  const rawOverride = String(scene.atmosphereFxOverride || '').trim().toLowerCase();
  const candidateLayers: AtmosphereFxProfile[] =
    existingLayers.length > 0
      ? existingLayers
      : VALID_VFX_SET.has(rawOverride)
        ? [rawOverride as AtmosphereFxProfile]
        : normalizePlannedVisualFxList(scene.plannedVisualFx);

  if (candidateLayers.length > 0 || rawOverride !== 'none') {
    const keptLayers = candidateLayers.filter((prof) =>
      doesStockMetaSupportEffect(stockMetaText, prof)
    );
    next.atmosphereFxLayers = keptLayers;
    next.atmosphereFxOverride = keptLayers.length > 0 ? keptLayers[0] : 'none';
    if (Array.isArray(scene.plannedVisualFx)) {
      next.plannedVisualFx = keptLayers;
    }
  }

  // 2. Physical SFX reconciliation
  const activeSfxList: SceneCustomSfxConfig[] = [];
  const cs = scene.customSfx as SceneCustomSfxConfig | null | undefined;
  if (cs && typeof cs.path === 'string' && cs.path.trim()) {
    activeSfxList.push(cs);
  }
  if (Array.isArray(scene.extraSfx)) {
    for (const ex of scene.extraSfx) {
      if (ex && typeof ex === 'object' && typeof (ex as SceneCustomSfxConfig).path === 'string') {
        const p = (ex as SceneCustomSfxConfig).path.trim();
        if (p) activeSfxList.push(ex as SceneCustomSfxConfig);
      }
    }
  }

  if (activeSfxList.length > 0) {
    const keptSfx = activeSfxList.filter((cfg) => {
      const concept = inferPhysicalConceptFromSfxName(cfg.path);
      if (!concept) {
        // Non-physical / temple / abstract sound also cleared if stock meta doesn't support it
        const folded = foldAsciiLower(cfg.path);
        if (/\b(?:temple|sanctuary|shrine|tapinak)\b/.test(folded)) {
          return false;
        }
        return true;
      }
      return doesStockMetaSupportEffect(stockMetaText, concept);
    });

    if (keptSfx.length > 0) {
      next.customSfx = keptSfx[0];
      next.extraSfx = keptSfx.slice(1);
      next.sfxVolumeDb = keptSfx[0].volumeDb ?? scene.sfxVolumeDb ?? -18;
      next.sfxLocked = true;
      delete next.muteAutoSfx;
      if (Array.isArray(scene.plannedSfx)) {
        next.plannedSfx = keptSfx.map((c) => c.path);
      }
    } else {
      next.customSfx = null;
      next.extraSfx = [];
      next.sfxVolumeDb = null;
      next.muteAutoSfx = true;
      next.sfxLocked = true;
      if (Array.isArray(scene.plannedSfx)) {
        next.plannedSfx = [];
      }
    }
  }

  return next as T;
}
