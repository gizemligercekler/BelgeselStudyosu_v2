/**
 * Belgesel Stüdyosu v5.2.3 — Plan-Odaklı "%100 Eminsen Ata" Efekt Hidrasyonu,
 * Kesinlik Kalkanı (`effectsConfidence`), Mecaz/Nötr Sahne Filtresi,
 * `celestial_voice` (-22 dB) ve Stok Meta Uyum Kalkanı
 *
 * - Yalnızca sahne planında (`plannedVisualFx` / `plannedSfx`) açıkça belirlenen ve
 *   %100 kesin (`effectsConfidence !== 'medium' && effectsConfidence !== 'low'`) efektleri
 *   `atmosphereFxLayers` / `atmosphereFxOverride` / `customSfx` / `extraSfx` / `sfxLocked`
 *   alanlarına yazar (`user_sfx_defaults.json` dB değerleri korunur).
 * - Mecazi ifadelerde (`"fırtınalı dönem"`, `"ateşli sözler"`, `"karanlık çağ"`, `"bulutlu tarih"`)
 *   ve nötr harabe/müze/portre/iç mekân sahnelerinde fiziksel kanıt yoksa efektleri temizler (`[]`).
 * - Tema/ambiyans veya soyut kelimelerden (`temple.mp3`, `tapınak`, `ancient_desert`, `sanctuary` vb.)
 *   ASLA efekt uydurmaz.
 * - `celestial_voice` (-22 dB varsayılan) yalnızca ilahi vahiy / gökten gelen ses anında veya
 *   kullanıcı elle eklediğinde çalar; sıradan gökyüzü/bulut stoklarında temizlenir.
 */

import {
  ATMOSPHERE_FX_PROFILES,
  MAX_SCENE_EXTRA_SFX,
  MAX_SCENE_VISUAL_FX,
  type AtmosphereFxOverride,
  type AtmosphereFxProfile,
  type EffectsConfidence,
  type SceneCustomSfxConfig,
} from '../types/editor';
import {
  inferPhysicalConceptFromSfxName,
  lookupUserSfxDefaultDbForRealSfx,
} from './sfxMatcher';

const VALID_VFX_SET: ReadonlySet<string> = new Set<string>(ATMOSPHERE_FX_PROFILES);
const MAX_TOTAL_SFX = 1 + MAX_SCENE_EXTRA_SFX; // 4

export const DEFAULT_CELESTIAL_SFX_DB = -22;
export const CELESTIAL_VOICE_REL_PATH = 'celestial_voice/celestial_sky_echo.mp3';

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

export function isCelestialVoiceSfxPath(rawPath: string | null | undefined): boolean {
  const key = normalizeSfxKey(String(rawPath || ''));
  if (!key) return false;
  return (
    key.startsWith('celestial_voice/') ||
    key.includes('/celestial_voice/') ||
    /(?:^|\/)celestial[_-]?sky[_-]?echo\b/.test(key) ||
    key === 'celestial_voice'
  );
}

export function getDefaultDbForPlannedSfxPath(relPath: string): number {
  if (isCelestialVoiceSfxPath(relPath)) {
    return DEFAULT_CELESTIAL_SFX_DB;
  }
  return -18;
}

/**
 * Normalizes optional `effectsConfidence` from LLM planner output.
 */
export function normalizeEffectsConfidence(raw: unknown): EffectsConfidence | undefined {
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'high' || norm === 'medium' || norm === 'low') {
    return norm;
  }
  return undefined;
}

/**
 * v5.2.3 "If not 100% sure, NEVER assign" Confidence Gate:
 * - `'low'` or `'medium'` -> strictly rejected (`false`) -> effects cleared to `[]`.
 * - `'high'` -> explicitly accepted (`true`).
 * - `undefined` -> accepted only if the scene does not trip the metaphorical/neutral shield.
 */
export function isEffectPlanHighConfidence(rawConfidence: unknown): boolean {
  const norm = normalizeEffectsConfidence(rawConfidence);
  if (norm === 'low' || norm === 'medium') return false;
  return true;
}

const METAPHORICAL_ONLY_PHRASE_RE =
  /\b(?:firtinali\s+(?:donem\w*|yillar\w*|tarih\w*|cag\w*|surec\w*|gecmis\w*|siyaset\w*|gunler\w*)|atesli\s+(?:sozler\w*|konusma\w*|tartisma\w*|nutuk\w*|hitap\w*|vaaz\w*|mucadele\w*)|karanlik\s+(?:cag\w*|donem\w*|tarih\w*|yillar\w*|gecmis\w*|sayfa\w*)|bulutlu\s+(?:tarih\w*|donem\w*|gelecek\w*|gecmis\w*)|stormy\s+(?:era|period|times|years|history|politics|debates?)|fiery\s+(?:words|speech|speeches|debate|rhetoric|sermon)|dark\s+(?:ages?|era|period|chapter|history)|cloudy\s+(?:history|past|era|period))\b/;

const NEUTRAL_STATIC_SCENE_RE =
  /\b(?:museum\s+(?:hall|interior|display|vitrine|lighting|exhibit|gallery)|portrait\s+of|close[\s-]?up\s+portrait|stone\s+relief\s+in\s+(?:soft\s+)?museum|calm\s+(?:sunlight|daylight|museum|library|interior)|dry\s+(?:limestone|stone)\s+(?:ruins?|courtyard|wall)|muze\s+(?:salonu|vitrini|isigi|ic\s+mekan)|portre\s+cekimi|sakin\s+ic\s+mekan)\b/;

const EXPLICIT_PHYSICAL_VISUAL_PROOF_RE =
  /\b(?:pouring\s+rain\w*|heavy\s+rain\w*|rainstorm\w*|lightning\s+(?:bolt\w*|strike\w*|flash\w*)|thunderbolt\w*|thunderstorm\w*|burning\s+(?:flames?|fire|torch\w*|pyre|altar)|open\s+fire|blazing\s+fire|flickering\s+torch\w*|rising\s+smoke|incense\s+smoke|thick\s+smoke|crashing\s+waves?|rough\s+sea|flowing\s+river|waterfall\w*|sandstorm\w*|dust\s+storm|howling\s+wind|sunbeams?\s+piercing|shafts?\s+of\s+light|god\s*rays?|circling\s+vultures?|soaring\s+vultures?|divine\s+(?:voice|revelation|call\s+from\s+(?:the\s+)?sky|sky\s+echo)|voice\s+from\s+(?:the\s+)?(?:sky|heavens?)|ilahi\s+(?:vahiy|ses|nida)|gokten\s+gelen\s+ses|saganak\s+yagmur|simsek\s+cak\w*|yanan\s+(?:ates|mesale|alev)|tuten\s+(?:buhur|duman))\b/;

/**
 * Returns true if the scene relies only on metaphorical language ("fırtınalı dönem", "ateşli sözler",
 * "karanlık çağ", "bulutlu tarih") or is a calm/neutral museum/portrait/ruins interior WITHOUT
 * concrete physical visual proof in its prompt/description.
 */
export function hasMetaphoricalOrNeutralEffectGuard(scene: Record<string, unknown>): boolean {
  const narrationBlob = foldAsciiLower(
    [scene.title, scene.cleanTitle, scene.transcriptSnippet, scene.matchedExcerpt]
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .join(' ')
  );
  const visualBlob = foldAsciiLower(
    [scene.imagePrompt, scene.visualPrompt, scene.visualDescription]
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .join(' ')
  );
  const combined = `${narrationBlob} ${visualBlob}`.trim();
  if (!combined) return false;

  const hasPhysicalProofInVisual =
    visualBlob.length > 0 && EXPLICIT_PHYSICAL_VISUAL_PROOF_RE.test(visualBlob);

  if (METAPHORICAL_ONLY_PHRASE_RE.test(combined) && !hasPhysicalProofInVisual) {
    return true;
  }
  if (visualBlob.length > 0 && NEUTRAL_STATIC_SCENE_RE.test(visualBlob) && !hasPhysicalProofInVisual) {
    return true;
  }
  return false;
}

const TEMPLE_PHANTOM_RE = /(?:^|\/)(?:temple_ambience\/.*|.*(?:^|[_/-])temple(?:[_.-]|$).*)/i;

export function normalizePlannedVisualFxList(
  raw: unknown,
  effectsConfidence?: unknown
): AtmosphereFxProfile[] {
  if (!isEffectPlanHighConfidence(effectsConfidence)) return [];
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
  userDefaults?: Record<string, number> | null,
  effectsConfidence?: unknown
): SceneCustomSfxConfig[] {
  if (!isEffectPlanHighConfidence(effectsConfidence)) return [];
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
    if (TEMPLE_PHANTOM_RE.test(cleanReq)) continue;
    const reqKey = normalizeSfxKey(cleanReq);
    const reqBase = basenameOf(reqKey);

    const verifiedRel = exactByKey.get(reqKey) || byBase.get(reqBase);
    if (!verifiedRel) continue;
    if (TEMPLE_PHANTOM_RE.test(verifiedRel)) continue;

    const dedupKey = normalizeSfxKey(verifiedRel);
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const label = basenameOf(verifiedRel);
    const userDefDb = lookupUserSfxDefaultDbForRealSfx(userDefaults, verifiedRel, label);
    const defaultDb = getDefaultDbForPlannedSfxPath(verifiedRel);
    const volumeDb = userDefDb !== undefined ? userDefDb : defaultDb;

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
  const confidence = normalizeEffectsConfidence(scene.effectsConfidence);
  const blockedByConfidence = !isEffectPlanHighConfidence(confidence);
  const blockedByMetaphorOrNeutral = hasMetaphoricalOrNeutralEffectGuard(scene);
  const allowEffects = !blockedByConfidence && !blockedByMetaphorOrNeutral;

  const layers =
    isMotion || !allowEffects
      ? []
      : normalizePlannedVisualFxList(scene.plannedVisualFx, confidence);
  const override: AtmosphereFxOverride = layers.length > 0 ? layers[0] : 'none';

  const sfxConfigs = allowEffects
    ? resolvePlannedSfxAgainstLibrary(
        scene.plannedSfx,
        options.availableSfxRelPaths,
        options.userDefaults,
        confidence
      )
    : [];

  const next: Record<string, unknown> = {
    ...scene,
    ...(confidence ? { effectsConfidence: confidence } : {}),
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
  celestial_voice:
    /\b(?:divine\s+(?:light|revelation|voice|beam|rays?)|heavenly\s+(?:light|beam|rays?|revelation)|celestial\s+(?:light|voice|echo|revelation)|ilahi\s+(?:vahiy|isik|nida|ses)|gokten\s+gelen\s+ses|uhrevi)\b/,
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
      if (isCelestialVoiceSfxPath(cfg.path)) {
        // Strict celestial_voice shield: never keep on ordinary sky/cloud stock unless divine revelation context
        return doesStockMetaSupportEffect(stockMetaText, 'celestial_voice');
      }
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
      next.sfxVolumeDb =
        keptSfx[0].volumeDb ??
        scene.sfxVolumeDb ??
        getDefaultDbForPlannedSfxPath(keptSfx[0].path);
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
