import type {
  RealSfxEvent,
  SceneMotionSpec,
  SfxLibraryCategoryStatus,
  SfxLibraryFileItem,
  TimelineScene,
} from '../types/editor';

export interface SfxMatchableScene {
  id?: string;
  orderNumber?: number;
  startSec: number;
  endSec?: number;
  durationSec: number;
  cleanTitle?: string;
  title?: string;
  matchedExcerpt?: string;
  transcriptSnippet?: string;
  narration?: string;
  visualDescription?: string;
  visualPrompt?: string;
  imagePrompt?: string;
  era?: string;
  mediaType?: string;
  filename?: string;
  sourceFile?: string;
  atmosphereTag?: string;
  atmosphereFx?: string;
  /** v5.0.9: Per-scene WYSIWYG Atmosfer VFX manual override ('auto' | 'none' | 6 cinema profiles) */
  atmosphereFxOverride?: string;
  /** v5.1.4: Çoklu görsel efekt katmanları (maks. 3 profil) */
  atmosphereFxLayers?: string[];
  mediaMeta?: {
    title?: string;
    description?: string;
    category?: string;
    tags?: string[];
    filename?: string;
  };
  customSfx?: {
    path?: string;
    label?: string;
    volumeDb?: number;
  } | null;
  /** v5.2.3: Sahne efektlerinin %100 kesinlik güven seviyesi ('high' dışındakiler otomatik temizlenir) */
  effectsConfidence?: 'high' | 'medium' | 'low';
  /** v5.2.0: Sahne planında belirlenen görsel ve ses efektleri */
  plannedVisualFx?: string[];
  plannedSfx?: string[];
  muteAutoSfx?: boolean;
  sfxMuted?: boolean;
  /** v5.0.0: Kullanıcı elle SFX seçtiğinde veya susturduğunda oto-SFX tarafından asla ezilmez */
  sfxLocked?: boolean;
  /** v5.0.7: Sahneye özel ses seviyesi (-30..-4 dB), realSfxConfig olayına yansır */
  sfxVolumeDb?: number | null;
  /** v5.0.7: Gerçek seçilen stok medya kanıtı (stock_video/stock_image kalkanı için) */
  candidatesUsed?: Array<{
    source?: string;
    provider?: string;
    id?: string;
    title?: string;
    filename?: string;
    sourceFile?: string;
    tags?: string[];
  }>;
  videoClips?: Array<{
    path?: string;
    sourceFile?: string;
    source?: string;
    title?: string;
    durationSec?: number;
  }>;
  stockQueries?: string[];
  sfx?: string;
  template?: string;
  guideEnabled?: boolean;
  customHtml?: string;
  actors?: Array<string | { type?: string; mode?: string; species?: string; soaring?: boolean }>;
  motionSpec?: SceneMotionSpec;
}

export interface MatchRealSfxOptions {
  minSceneDurationSec?: number;
  minCategoryGapScenes?: number;
  minCategoryGapSec?: number;
  maxDensityRatio?: number;
  minScore?: number;
  /** v5.0.8: sfx-library/user_sfx_defaults.json haritası (ör. {"thunder_lightning/thunder_crack_rumble.mp3": -25}) */
  userDefaults?: Record<string, number> | null;
  /** v5.2.0 (varsayılan true): Kelime/tema tahminini kapatır; yalnızca plannedSfx / customSfx oynar */
  strictPlannedOnly?: boolean;
  /** v5.2.0: Eski otomatik kelime tahmini davranışını yalnızca test/opt-in için açar */
  allowAutoGuess?: boolean;
}

export function lookupUserSfxDefaultDbForRealSfx(
  userDefaults: Record<string, number> | null | undefined,
  relPath?: string | null,
  fileName?: string | null
): number | undefined {
  if (!userDefaults || typeof userDefaults !== 'object') return undefined;
  const normalizeKey = (raw: string): string =>
    String(raw || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .toLowerCase();

  const normRel = relPath ? normalizeKey(relPath) : '';
  if (normRel) {
    for (const [k, v] of Object.entries(userDefaults)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      if (normalizeKey(k) === normRel) {
        return Math.max(-40, Math.min(0, Math.round(v)));
      }
    }
  }

  const baseTarget = normalizeKey(fileName || (normRel ? normRel.split('/').pop() || '' : ''));
  if (baseTarget) {
    for (const [k, v] of Object.entries(userDefaults)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const nk = normalizeKey(k);
      const kBase = nk.split('/').pop() || nk;
      if (kBase === baseTarget) {
        return Math.max(-40, Math.min(0, Math.round(v)));
      }
    }
  }

  return undefined;
}

export interface RealSfxCategorySummary {
  categoryId: string;
  labelTr: string;
  count: number;
}

export type PhysicalSfxConcept = 'rain' | 'thunder' | 'fire' | 'sea' | 'wind' | 'battle' | 'vulture';

export interface SceneSfxVisualMismatchResult {
  hasMismatch: boolean;
  userApproved?: boolean;
  kind?: 'contradictory_sfx' | 'missing_sfx_for_visual';
  severity?: 'critical' | 'warning';
  detectedVisualConcepts: PhysicalSfxConcept[];
  assignedConcept: PhysicalSfxConcept | null;
  assignedSfxName?: string;
  recommendedConcept?: PhysicalSfxConcept;
  recommendedSfxFile?: string;
  reasonTr?: string;
  fixHintTr?: string;
}

const DEFAULT_MIN_SCENE_DURATION_SEC = 3.5;
const DEFAULT_MIN_CATEGORY_GAP_SCENES = 2;
const DEFAULT_MIN_CATEGORY_GAP_SEC = 25.0;
const DEFAULT_MAX_DENSITY_RATIO = 0.45;
const DEFAULT_MIN_SCORE = 4.0;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normalizeTr(raw: string): string {
  return String(raw || '')
    .toLocaleLowerCase('tr-TR')
    .replace(/\s+/g, ' ')
    .trim();
}

function foldAscii(raw: string): string {
  return String(raw || '')
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .replace(/ı/g, 'i')
    .replace(/Ş/g, 's')
    .replace(/ş/g, 's')
    .replace(/Ğ/g, 'g')
    .replace(/ğ/g, 'g')
    .replace(/Ü/g, 'u')
    .replace(/ü/g, 'u')
    .replace(/Ö/g, 'o')
    .replace(/ö/g, 'o')
    .replace(/Ç/g, 'c')
    .replace(/ç/g, 'c')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesKeyword(normalizedText: string, rawKeyword: string): boolean {
  if (!normalizedText) return false;
  const kw = normalizeTr(rawKeyword);
  if (!kw) return false;
  const escaped = escapeRegExp(kw);
  // Short keywords (<= 3 chars like "su", "at", "ok", "av", "car") require strict word boundaries
  // on both sides to prevent false matches inside unrelated words.
  if (kw.length <= 3) {
    const re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, 'u');
    return re.test(normalizedText);
  }
  // Longer words allow Turkish agglutinative suffixes on the right while requiring left word boundary.
  const re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}`, 'u');
  return re.test(normalizedText);
}

// v4.9.7: Physical / nature SFX categories that strictly require visual/atmosphere confirmation
// (NEVER triggered from narration text alone!).
const PHYSICAL_CATEGORY_TO_CONCEPT: Readonly<Record<string, PhysicalSfxConcept>> = {
  rain: 'rain',
  rain_storm: 'rain',
  rain_ambient: 'rain',
  thunder: 'thunder',
  thunder_lightning: 'thunder',
  thunder_storm: 'thunder',
  lightning: 'thunder',
  fire: 'fire',
  fire_crackle: 'fire',
  fire_torch: 'fire',
  sea: 'sea',
  ocean: 'sea',
  sea_ocean: 'sea',
  water_river: 'sea',
  water_waves: 'sea',
  wind: 'wind',
  wind_desert: 'wind',
  wind_storm: 'wind',
  battle: 'battle',
  battle_clash: 'battle',
  battle_crowd: 'battle',
  crowd: 'battle',
  crowd_voices: 'battle',
  crowd_ritual: 'battle',
  vulture: 'vulture',
  vulture_hawk: 'vulture',
  hawk: 'vulture',
  eagle: 'vulture',
};

// v5.0.4 Strict Visual Raptor Regex: ONLY explicit bird-of-prey tokens in visualPrompt/visualDescription/filename
const STRICT_RAPTOR_VISUAL_PATTERN =
  /\b(?:akbaba\w*|kartal\w*|sahin\w*|atmaca\w*|yirtici\s+kus\w*|vultures?|hawks?|eagles?|falcons?|birds?\s+of\s+prey|circling\s+birds?)\b/;

const RAPTOR_NEGATION_BEFORE_RE =
  /\b(?:no|not|without|never|zero|0|sifir|hic|hicbir|olmadan|olmayan)\s*$/;
const RAPTOR_NEGATION_AFTER_RE =
  /^\s*(?:yok|yoktu|yoktur|degil|olmadan|absent|not\s+present)\b/;
const RAPTOR_DEPICTION_CONTEXT_RE =
  /\b(?:reliefs?|carvings?|carved|statues?|statuettes?|sculptures?|kabartma\w*|rolyef\w*|heykel\w*|tasvir\w*|motif\w*|stele?s?|pillars?|diagram\w*|infografi[kg]\w*)\b/;

export function hasExplicitVisualRaptor(visualFolded: string): boolean {
  if (!visualFolded) return false;
  const sentences = visualFolded.split(/[.!?;:\n]+/);
  for (const sent of sentences) {
    const clean = sent.trim();
    if (!clean) continue;
    const re = new RegExp(STRICT_RAPTOR_VISUAL_PATTERN.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(clean)) !== null) {
      const before = clean.slice(Math.max(0, m.index - 24), m.index);
      const after = clean.slice(m.index + m[0].length, Math.min(clean.length, m.index + m[0].length + 28));
      if (RAPTOR_NEGATION_BEFORE_RE.test(before) || RAPTOR_NEGATION_AFTER_RE.test(after)) {
        continue;
      }
      const localWindow = clean.slice(
        Math.max(0, m.index - 40),
        Math.min(clean.length, m.index + m[0].length + 40)
      );
      if (RAPTOR_DEPICTION_CONTEXT_RE.test(localWindow)) {
        continue;
      }
      return true;
    }
  }
  return false;
}

// v5.0.5 Strict Visual Lightning Guard: thunder_lightning NEVER triggers from dark clouds,
// dark sky, smoke, siege, or generic stormy sky alone — strictly requires explicit lightning/thunder.
const STRICT_THUNDER_VISUAL_PATTERN =
  /\b(?:lightning(?:\s+bolts?|\s+strikes?|\s+flash(?:es)?)?|bolts?\s+of\s+lightning|thunderbolt\w*|thunderstorm\w*|thunder(?:ing|clap\w*)?|atmo[_\s]+[a-z0-9_\s]*lightning[a-z0-9_]*|simsek\w*|yildirim\w*|gok\s*gurultu\w*|gokgurultu\w*)\b/;

export function hasExplicitVisualLightning(visualFolded: string, atmosphereFolded = ''): boolean {
  const normalizedAtmo = atmosphereFolded ? atmosphereFolded.replace(/[_-]+/g, ' ') : '';
  if (
    normalizedAtmo &&
    /\b(?:lightning|thunder|thunderbolt|thunderstorm|simsek\w*|yildirim\w*|gok\s*gurultu\w*|gokgurultu\w*)\b/.test(
      normalizedAtmo
    )
  ) {
    return true;
  }
  if (!visualFolded) return false;
  const sentences = visualFolded.split(/[.!?;:\n]+/);
  for (const sent of sentences) {
    const clean = sent.trim();
    if (!clean) continue;
    const re = new RegExp(STRICT_THUNDER_VISUAL_PATTERN.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(clean)) !== null) {
      const before = clean.slice(Math.max(0, m.index - 24), m.index);
      const after = clean.slice(m.index + m[0].length, Math.min(clean.length, m.index + m[0].length + 28));
      if (RAPTOR_NEGATION_BEFORE_RE.test(before) || RAPTOR_NEGATION_AFTER_RE.test(after)) {
        continue;
      }
      if (!m[0].startsWith('atmo')) {
        const localWindow = clean.slice(
          Math.max(0, m.index - 40),
          Math.min(clean.length, m.index + m[0].length + 40)
        );
        if (RAPTOR_DEPICTION_CONTEXT_RE.test(localWindow)) {
          continue;
        }
      }
      return true;
    }
  }
  return false;
}

// v5.0.7 Coastal / Farmland / Dry-Land Water Shield (Scene #3 Lesson):
// Geographic/agricultural land descriptors ("coastal wheat field", "coastal hills", "kıyısında çiftçinin sabanı",
// "farmland", "plow", "soil", "excavation", "ruins") MUST NEVER trigger water/river/sea SFX!
const DRY_LAND_AGRICULTURE_OR_RUINS_RE =
  /\b(?:wheat\s+field\w*|farmland\w*|farm\s+field\w*|agricultural\s+field\w*|crop\s+field\w*|plow(?:ing|ed|s)?|plough(?:ing|ed|s)?|ox\s+drawn|farmer\w*|saban\w*|tarla\w*|ciftci\w*|bugday\s+tarla\w*|ekili\s+arazi|toprak\s+sur\w*|rich\s+soil|dark\s+soil|dirt\s+field|\bsoil\b|toprak|excavation\w*|tomb\s+slabs?|burial\s+chamber|dry\s+ruins?|stone\s+ruins?|ancient\s+ruin\w*|coastal\s+(?:wheat|farm\w*|plain\w*|hills?|valley\w*|village\w*|town\w*|region\w*|road\w*|path\w*|fields?|land\w*|settlement\w*))\b/;

// Strong water-body/flow/wave visual proof (NEVER bare "coastal", "kıyı", "kıyısında", "sahil")
const STRICT_WATER_VISUAL_PATTERN =
  /\b(?:ocean\s+waves?|sea\s+waves?|crashing\s+waves?|rolling\s+waves?|rough\s+sea|stormy\s+sea|open\s+sea|deep\s+sea|open\s+ocean|wide\s+ocean|turbulent\s+sea|seascape|seashore\s+waves?|ocean\s+surf|sea\s+surf|ship\s+sailing|sailing\s+ship\w*|boat\s+sailing|harbor\s+water|port\s+water|flowing\s+river|rushing\s+river|river\s+rapids?|river\s+water|river\s+current|waterfall\w*|cascading\s+water|mountain\s+stream|flowing\s+stream|rushing\s+stream|babbling\s+brook|waves?\s+crashing|deniz\s+dalga\w*|dalgalar\w*|okyanus\s+dalga\w*|hircin\s+deniz|firtinali\s+deniz|acik\s+deniz|denizde\s+yelken\w*|akan\s+nehir\w*|coskun\s+nehir\w*|nehir\s+suyu|selale\w*|caglayan\w*|akarsu\w*)\b/;

// Secondary general water nouns allowed ONLY when scene is NOT predominantly dry-land farmland/plow/excavation/ruins
const SECONDARY_WATER_BODY_PATTERN =
  /\b(?:ocean|waves?|waterfall\w*|river(?:\s+rapids)?|stream|deniz\w*|okyanus\w*|dalga\w*|nehir\w*|irmak\w*|akarsu\w*|selale\w*)\b/;

const MARINE_CUE_PATTERN =
  /\b(?:ocean|sea\s+waves?|rough\s+sea|stormy\s+sea|open\s+sea|deep\s+sea|seascape|crashing\s+waves?|rolling\s+waves?|waves?|surf|sailing\s+ship\w*|ship\s+sailing|harbor\s+water|deniz\w*|okyanus\w*|dalga\w*)\b/;

const FRESHWATER_CUE_PATTERN =
  /\b(?:river\w*|stream\w*|brook\w*|waterfall\w*|rapids?|nehir\w*|irmak\w*|akarsu\w*|selale\w*|caglayan\w*)\b/;

export function hasExplicitVisualWater(
  visualFolded: string,
  atmosphereFolded = '',
  actorTokens?: ReadonlySet<string>
): boolean {
  const normalizedAtmo = atmosphereFolded ? atmosphereFolded.replace(/[_-]+/g, ' ') : '';
  if (
    normalizedAtmo &&
    /\b(?:sea|ocean|water|wave|waves|river|stream|deniz|dalga|nehir)\b/.test(normalizedAtmo)
  ) {
    return true;
  }
  if (
    actorTokens &&
    (actorTokens.has('water') ||
      actorTokens.has('water_shimmer') ||
      actorTokens.has('sailing_ship'))
  ) {
    return true;
  }
  if (!visualFolded) return false;

  // Strip negated water mentions and depiction/carving contexts sentence-by-sentence
  const sentences = visualFolded.split(/[.!?;:\n]+/);
  let hasStrictWater = false;
  let hasSecondaryWater = false;

  for (const sent of sentences) {
    const clean = sent.trim();
    if (!clean) continue;

    const strictRe = new RegExp(STRICT_WATER_VISUAL_PATTERN.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = strictRe.exec(clean)) !== null) {
      const before = clean.slice(Math.max(0, m.index - 24), m.index);
      const after = clean.slice(m.index + m[0].length, Math.min(clean.length, m.index + m[0].length + 28));
      if (RAPTOR_NEGATION_BEFORE_RE.test(before) || RAPTOR_NEGATION_AFTER_RE.test(after)) {
        continue;
      }
      hasStrictWater = true;
      break;
    }
    if (hasStrictWater) break;

    const secRe = new RegExp(SECONDARY_WATER_BODY_PATTERN.source, 'g');
    while ((m = secRe.exec(clean)) !== null) {
      const before = clean.slice(Math.max(0, m.index - 24), m.index);
      const after = clean.slice(m.index + m[0].length, Math.min(clean.length, m.index + m[0].length + 28));
      if (RAPTOR_NEGATION_BEFORE_RE.test(before) || RAPTOR_NEGATION_AFTER_RE.test(after)) {
        continue;
      }
      hasSecondaryWater = true;
      break;
    }
  }

  if (hasStrictWater) return true;
  if (!hasSecondaryWater) return false;

  // Block secondary water nouns when the visual is predominantly farmland/plow/excavation/dry ruins
  if (DRY_LAND_AGRICULTURE_OR_RUINS_RE.test(visualFolded)) {
    return false;
  }
  return true;
}

/**
 * v5.0.7 Stock Media Shield (Scene #2 Lesson):
 * True when the scene displays a real stock video/image (Pexels/Pixabay/Wikimedia) rather than
 * an AI-generated visual matching `imagePrompt`. For such scenes, leftover `imagePrompt` / `stockQueries`
 * MUST NEVER be used as physical SFX visual proof!
 */
export function isStockMediaScene(scene: SfxMatchableScene): boolean {
  const mt = String(scene.mediaType || '').trim().toLowerCase();
  if (mt === 'stock_video' || mt === 'stock_image') return true;

  const stockProviderRe = /(?:^|[^a-z0-9])(?:pexels|pixabay|wikimedia)(?:$|[^a-z0-9])/i;
  if (Array.isArray(scene.candidatesUsed)) {
    for (const c of scene.candidatesUsed) {
      if (!c || typeof c !== 'object') continue;
      const probe = `${c.source || ''} ${c.provider || ''} ${c.id || ''} ${c.filename || ''} ${c.sourceFile || ''}`;
      if (stockProviderRe.test(probe)) return true;
    }
  }
  if (Array.isArray(scene.videoClips)) {
    for (const clip of scene.videoClips) {
      if (!clip || typeof clip !== 'object') continue;
      const probe = `${clip.source || ''} ${clip.path || ''} ${clip.sourceFile || ''}`;
      if (stockProviderRe.test(probe)) return true;
    }
  }
  const fileProbe = `${scene.filename || ''} ${scene.sourceFile || ''}`;
  if (stockProviderRe.test(fileProbe)) return true;
  return false;
}

const PHYSICAL_CONCEPT_VISUAL_PATTERNS: Readonly<Record<PhysicalSfxConcept, RegExp>> = {
  thunder: STRICT_THUNDER_VISUAL_PATTERN,
  rain:
    /\b(?:rain|raining|rainy|rainfall|raindrop\w*|rainstorm|downpour|drizzle|monsoon|pouring\s*rain|wet\s*rain|yagmur\w*|saganak\w*)\b/,
  fire:
    /\b(?:fire|flame\w*|flaming|torch\w*|campfire|bonfire|wildfire|inferno|blaze|blazing|ember\w*|burning\s*(?:altar|wood|fire|city|temple|torch|pyre)|hearth|brazier|ates\w*|alev\w*|mesale\w*|koz\w*|yangin\w*|ocak\s*ates\w*)\b/,
  sea: STRICT_WATER_VISUAL_PATTERN,
  wind:
    /\b(?:sandstorm|dust\s*storm|desert\s*wind|howling\s*wind|windstorm|strong\s*wind|blowing\s*wind|gale|blizzard|swirling\s*sand|blowing\s*dust|col\s*firtina\w*|kum\s*firtina\w*|ruzgar\w*|tipi)\b/,
  battle:
    /\b(?:battlefield|ancient\s*battle|warriors?\s*clashing|army\s+marching|soldiers?\s*fighting|sword\s*fight|clash\s*of\s*armies|angry\s*crowd|riot|protesting\s*crowd|savas\s*alani|meydan\s*savas\w*|carpisan\s*ordu\w*|kalabalik\s*isyan\w*)\b/,
  vulture: STRICT_RAPTOR_VISUAL_PATTERN,
};

// Dry / static / unrelated visual scenes that contradict wet/fire/storm physical SFX
// when the visual does NOT explicitly contain the matching physical cue.
const CONTRADICTING_STATIC_OR_CRAFT_RE =
  /\b(?:boatmaker|boat\s*maker|boat\s*builder|carpenter|woodworker|watchmaker|clockmaker|blacksmith\s*statue|museum\s*(?:statue|bust|display|artifact|exhibit|gallery|showcase|sculpture)|marble\s*statue|stone\s*statue|bronze\s*statue|clay\s*tablet|parchment|scroll|manuscript|library\s*books?|dry\s*desert|arid\s*desert|sunlit\s*desert|indoor\s*office|kayik\s*yapan|marangoz|saat\s*tamirci\w*|muze\s*heykel\w*|kuru\s*col)\b/;

const RECOMMENDED_SFX_FILE_BY_CONCEPT: Readonly<Record<PhysicalSfxConcept, string>> = {
  thunder: 'thunder_crack_rumble.mp3',
  rain: 'rain_heavy_loop.mp3',
  fire: 'fire_crackle_loop.mp3',
  sea: 'sea_waves_loop.mp3',
  wind: 'desert_wind_loop.mp3',
  battle: 'battle_clash_loop.mp3',
  vulture: 'vulture.mp3',
};

const PHYSICAL_CONCEPT_LABEL_TR: Readonly<Record<PhysicalSfxConcept, string>> = {
  thunder: 'Şimşek & Gök Gürültüsü',
  rain: 'Yağmur',
  fire: 'Ateş / Meşale',
  sea: 'Deniz / Dalga / Su',
  wind: 'Rüzgar / Fırtına',
  battle: 'Savaş / Kalabalık',
  vulture: 'Akbaba / Yırtıcı Kuş',
};

export function inferPhysicalConceptFromSfxName(rawNameOrPath: string): PhysicalSfxConcept | null {
  const folded = foldAscii(rawNameOrPath);
  if (!folded) return null;
  if (/\b(?:vulture|hawk|eagle|falcon|akbaba|kartal|sahin|atmaca)\b/.test(folded)) {
    return 'vulture';
  }
  if (/\b(?:thunder|lightning|simsek|yildirim|gokgurultusu|gok\s*gurultusu)\b/.test(folded)) {
    return 'thunder';
  }
  if (/\b(?:rain|downpour|drizzle|yagmur|saganak)\b/.test(folded)) {
    return 'rain';
  }
  if (/\b(?:fire|flame|torch|ember|campfire|bonfire|ates|alev|mesale|koz)\b/.test(folded)) {
    return 'fire';
  }
  if (/\b(?:ocean|sea|wave|waves|surf|water|river|waterfall|deniz|okyanus|dalga|nehir)\b/.test(folded)) {
    return 'sea';
  }
  if (/\b(?:wind|gale|sandstorm|blizzard|breeze|ruzgar|firtina\s*ruzgar)\b/.test(folded)) {
    return 'wind';
  }
  if (/\b(?:battle|clash|war|combat|crowd|riot|mob|savas|kalabalik)\b/.test(folded)) {
    return 'battle';
  }
  return null;
}

interface ExtractedSceneSignals {
  narrationText: string;
  visualText: string;
  visualFolded: string;
  atmosphereFolded: string;
  combinedText: string;
  template: string;
  theme: string;
  guideEnabled: boolean;
  actorTokens: Set<string>;
  soaringBirdHint: boolean;
  visualPhysicalConcepts: Set<PhysicalSfxConcept>;
  hasContradictingStaticVisual: boolean;
  /** v5.0.9: true when user explicitly set atmosphereFxOverride === 'none' */
  atmosphereFxSuppressed: boolean;
}

function detectVisualPhysicalConcepts(
  visualFolded: string,
  atmosphereFolded: string,
  actorTokens: Set<string>
): Set<PhysicalSfxConcept> {
  const detected = new Set<PhysicalSfxConcept>();

  // 1. Explicit atmosphereFx / atmosphereTag triggers (highest reliability — Rule 2)
  // v5.0.5: Strictly require explicit lightning/thunder (NEVER generic storm/firtina/clouds/smoke!)
  if (
    atmosphereFolded.includes('lightning') ||
    atmosphereFolded.includes('thunder') ||
    atmosphereFolded.includes('simsek') ||
    atmosphereFolded.includes('yildirim') ||
    atmosphereFolded.includes('gok gurultu') ||
    atmosphereFolded.includes('gokgurultu')
  ) {
    detected.add('thunder');
  }
  if (atmosphereFolded.includes('rain') || atmosphereFolded.includes('yagmur')) {
    detected.add('rain');
  }
  if (
    atmosphereFolded.includes('fire') ||
    atmosphereFolded.includes('ember') ||
    atmosphereFolded.includes('torch') ||
    atmosphereFolded.includes('ates') ||
    atmosphereFolded.includes('alev') ||
    actorTokens.has('fire') ||
    actorTokens.has('torch') ||
    actorTokens.has('torch_fire') ||
    actorTokens.has('embers')
  ) {
    detected.add('fire');
  }
  if (
    atmosphereFolded.includes('sea') ||
    atmosphereFolded.includes('ocean') ||
    atmosphereFolded.includes('water') ||
    atmosphereFolded.includes('wave') ||
    atmosphereFolded.includes('river') ||
    actorTokens.has('water') ||
    actorTokens.has('water_shimmer') ||
    actorTokens.has('sailing_ship')
  ) {
    detected.add('sea');
  }
  if (
    atmosphereFolded.includes('wind') ||
    atmosphereFolded.includes('sandstorm') ||
    atmosphereFolded.includes('duststorm') ||
    atmosphereFolded.includes('ruzgar')
  ) {
    detected.add('wind');
  }

  // 2. Concrete visualPrompt / imagePrompt / mediaMeta / filename patterns
  if (visualFolded) {
    for (const [concept, pattern] of Object.entries(PHYSICAL_CONCEPT_VISUAL_PATTERNS) as Array<
      [PhysicalSfxConcept, RegExp]
    >) {
      if (concept === 'vulture') {
        if (hasExplicitVisualRaptor(visualFolded)) {
          detected.add('vulture');
        }
        continue;
      }
      if (concept === 'thunder') {
        if (hasExplicitVisualLightning(visualFolded, atmosphereFolded)) {
          detected.add('thunder');
        }
        continue;
      }
      if (concept === 'sea') {
        if (hasExplicitVisualWater(visualFolded, atmosphereFolded, actorTokens)) {
          detected.add('sea');
        }
        continue;
      }
      if (pattern.test(visualFolded)) {
        detected.add(concept);
      }
    }
  }
  if (actorTokens.has('vulture')) {
    detected.add('vulture');
  }
  if (actorTokens.has('lightning')) {
    detected.add('thunder');
  }

  return detected;
}

function extractSceneSignals(scene: SfxMatchableScene): ExtractedSceneSignals {
  const ms = scene.motionSpec;
  const msData = (ms?.data && typeof ms.data === 'object' ? ms.data : {}) as Record<
    string,
    unknown
  >;

  const template = normalizeTr(scene.template || ms?.template || '');
  const theme = normalizeTr(String(msData.theme || ''));
  const customHtml = String(scene.customHtml || ms?.inlineHtml || '');

  const narrationParts = [
    scene.narration,
    scene.matchedExcerpt,
    scene.transcriptSnippet,
    scene.cleanTitle,
    scene.title,
    typeof msData.title === 'string' ? msData.title : '',
    typeof msData.subtitle === 'string' ? msData.subtitle : '',
  ].filter((s): s is string => typeof s === 'string' && s.trim().length > 0);

  const metaTags = Array.isArray(scene.mediaMeta?.tags) ? scene.mediaMeta!.tags.join(' ') : '';
  const stockScene = isStockMediaScene(scene);

  // Collect real chosen stock clip metadata (candidatesUsed & videoClips)
  const stockMetaParts: string[] = [];
  if (Array.isArray(scene.candidatesUsed)) {
    for (const c of scene.candidatesUsed) {
      if (!c || typeof c !== 'object') continue;
      if (typeof c.title === 'string' && c.title.trim()) stockMetaParts.push(c.title.trim());
      if (typeof c.filename === 'string' && c.filename.trim()) stockMetaParts.push(c.filename.trim());
      if (typeof c.sourceFile === 'string' && c.sourceFile.trim()) stockMetaParts.push(c.sourceFile.trim());
      if (Array.isArray(c.tags) && c.tags.length > 0) {
        stockMetaParts.push(c.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).join(' '));
      }
    }
  }
  if (Array.isArray(scene.videoClips)) {
    for (const clip of scene.videoClips) {
      if (!clip || typeof clip !== 'object') continue;
      if (typeof clip.title === 'string' && clip.title.trim()) stockMetaParts.push(clip.title.trim());
      if (typeof clip.path === 'string' && clip.path.trim()) stockMetaParts.push(clip.path.trim());
      if (typeof clip.sourceFile === 'string' && clip.sourceFile.trim()) stockMetaParts.push(clip.sourceFile.trim());
    }
  }

  // v5.0.7 Stock Media Shield: For `stock_video` / `stock_image` (or Pexels/Pixabay/Wikimedia clips),
  // NEVER read leftover planner `imagePrompt`, `visualPrompt`, `visualDescription`, or `stockQueries`!
  const visualParts = (
    stockScene
      ? [
          ...stockMetaParts,
          scene.filename,
          scene.sourceFile,
          scene.mediaMeta?.title,
          scene.mediaMeta?.description,
          scene.mediaMeta?.category,
          scene.mediaMeta?.filename,
          metaTags,
        ]
      : [
          scene.visualDescription,
          scene.visualPrompt,
          scene.imagePrompt,
          ...stockMetaParts,
          scene.filename,
          scene.sourceFile,
          scene.mediaMeta?.title,
          scene.mediaMeta?.description,
          scene.mediaMeta?.category,
          scene.mediaMeta?.filename,
          metaTags,
          typeof msData.description === 'string' ? msData.description : '',
        ]
  ).filter((s): s is string => typeof s === 'string' && s.trim().length > 0);

  const rawAtmoOverride = foldAscii(String(scene.atmosphereFxOverride || ''));
  const validAtmoLayers = Array.isArray(scene.atmosphereFxLayers)
    ? scene.atmosphereFxLayers
        .map((item) => foldAscii(String(item || '')))
        .filter((item) => item && item !== 'auto' && item !== 'none' && item !== 'off')
    : [];
  const atmosphereFxSuppressed =
    (rawAtmoOverride === 'none' || rawAtmoOverride === 'off') && validAtmoLayers.length === 0;
  const explicitAtmoOverride =
    !atmosphereFxSuppressed &&
    rawAtmoOverride &&
    rawAtmoOverride !== 'auto'
      ? rawAtmoOverride
      : '';

  const rawMotionAtmo =
    typeof msData.atmosphere === 'string' ? foldAscii(msData.atmosphere) : '';
  const motionAtmoSuppressed = rawMotionAtmo === 'none' || rawMotionAtmo === 'off';

  const atmosphereParts = atmosphereFxSuppressed
    ? []
    : [
        ...validAtmoLayers,
        explicitAtmoOverride,
        scene.atmosphereFx,
        scene.atmosphereTag,
        !motionAtmoSuppressed && typeof msData.atmosphere === 'string' ? msData.atmosphere : '',
        typeof msData.atmosphereFx === 'string' ? msData.atmosphereFx : '',
      ].filter((s): s is string => typeof s === 'string' && s.trim().length > 0);

  const narrationText = normalizeTr(narrationParts.join(' '));
  const visualText = normalizeTr(visualParts.join(' '));
  const visualFolded = foldAscii(visualParts.join(' '));
  const atmosphereFolded = foldAscii(atmosphereParts.join(' '));
  const combinedText = normalizeTr(`${narrationText} ${visualText}`);

  const actorTokens = new Set<string>();
  let soaringBirdHint = false;

  // 1. Explicit guideEnabled flag (scene top-level or motionSpec.data.guideEnabled)
  let guideEnabled = scene.guideEnabled === true || msData.guideEnabled === true;

  // 2. Parse CinemaActors calls inside custom_html / inlineHtml
  if (customHtml) {
    if (/CinemaActors\.drawGuide\s*\(/i.test(customHtml)) {
      guideEnabled = true;
      actorTokens.add('guide');
      actorTokens.add('drawguide');
      actorTokens.add('walk');
    }
    if (/CinemaActors\.drawBirdFlock\s*\(/i.test(customHtml)) {
      actorTokens.add('birds');
      actorTokens.add('bird_flock');
      if (/soaring\s*:\s*true|vulture|akbaba|hawk|eagle/i.test(customHtml)) {
        actorTokens.add('vulture');
        soaringBirdHint = true;
      }
    }
    if (/CinemaActors\.drawTorchFireAndEmbers\s*\(/i.test(customHtml)) {
      actorTokens.add('fire');
      actorTokens.add('torch');
      actorTokens.add('embers');
      actorTokens.add('torch_fire');
    }
    if (/CinemaActors\.drawWalkingCaravan\s*\(/i.test(customHtml)) {
      actorTokens.add('caravan');
      actorTokens.add('walking_caravan');
      actorTokens.add('horse');
    }
    if (/CinemaActors\.drawRunningAnimals\s*\(/i.test(customHtml)) {
      actorTokens.add('running_animals');
      actorTokens.add('horse');
      actorTokens.add('caravan');
    }
    if (/CinemaActors\.drawSailingShip\s*\(/i.test(customHtml)) {
      actorTokens.add('sailing_ship');
      actorTokens.add('water');
    }
    if (/CinemaActors\.drawMonumentRise\s*\(/i.test(customHtml)) {
      actorTokens.add('monument_rise');
      actorTokens.add('stone');
    }
    if (/CinemaActors\.drawAtmosphereLayer\s*\(/i.test(customHtml)) {
      if (/water_shimmer/i.test(customHtml)) {
        actorTokens.add('water_shimmer');
        actorTokens.add('water');
      } else if (/embers/i.test(customHtml)) {
        actorTokens.add('embers');
        actorTokens.add('fire');
      } else {
        actorTokens.add('atmosphere');
        actorTokens.add('dust');
      }
    }
    if (/lightning|thunder/i.test(customHtml)) {
      actorTokens.add('lightning');
    }
  }

  // 3. Parse structured actors arrays (scene.actors + motionSpec.data.actors)
  const rawActorLists: unknown[] = [];
  if (Array.isArray(scene.actors)) rawActorLists.push(...scene.actors);
  if (Array.isArray(msData.actors)) rawActorLists.push(...msData.actors);

  for (const item of rawActorLists) {
    if (typeof item === 'string') {
      const tok = normalizeTr(item);
      if (tok) actorTokens.add(tok);
      if (tok === 'guide' || tok === 'walk' || tok === 'human') guideEnabled = true;
      if (tok === 'vulture') soaringBirdHint = true;
      continue;
    }
    if (item && typeof item === 'object') {
      const obj = item as {
        type?: string;
        mode?: string;
        species?: string;
        soaring?: boolean;
      };
      const t = normalizeTr(obj.type || '');
      const m = normalizeTr(obj.mode || '');
      const sp = normalizeTr(obj.species || '');
      if (t) actorTokens.add(t);
      if (m) actorTokens.add(m);
      if (sp) actorTokens.add(sp);
      if (t === 'bird_flock') {
        actorTokens.add('birds');
        if (obj.soaring === true) {
          actorTokens.add('vulture');
          soaringBirdHint = true;
        }
      } else if (t === 'torch_fire') {
        actorTokens.add('fire');
        actorTokens.add('torch');
        actorTokens.add('embers');
      } else if (t === 'walking_caravan') {
        actorTokens.add('caravan');
        actorTokens.add('horse');
      } else if (t === 'running_animals') {
        actorTokens.add('horse');
        actorTokens.add('caravan');
      } else if (t === 'sailing_ship') {
        actorTokens.add('water');
      } else if (t === 'monument_rise') {
        actorTokens.add('stone');
      } else if (t === 'atmosphere') {
        if (m === 'water_shimmer') {
          actorTokens.add('water');
        } else {
          actorTokens.add('dust');
        }
      }
    }
  }

  // 4. Parallax / scene atmosphere field
  const parallaxAtm = normalizeTr(String(msData.atmosphere || ''));
  if (parallaxAtm === 'embers') {
    actorTokens.add('embers');
    actorTokens.add('fire');
  } else if (parallaxAtm === 'dust_rays' || parallaxAtm === 'mist') {
    actorTokens.add(parallaxAtm);
    actorTokens.add('atmosphere');
    actorTokens.add('dust');
  } else if (parallaxAtm === 'lightning') {
    actorTokens.add('lightning');
  }

  if (guideEnabled) {
    actorTokens.add('guide');
    actorTokens.add('walk');
    actorTokens.add('human');
  }

  if (template) {
    actorTokens.add(template);
  }
  if (theme) {
    actorTokens.add(theme);
  }

  const visualPhysicalConcepts = detectVisualPhysicalConcepts(
    visualFolded,
    atmosphereFolded,
    actorTokens
  );
  if (atmosphereFxSuppressed) {
    visualPhysicalConcepts.delete('thunder');
    visualPhysicalConcepts.delete('rain');
    visualPhysicalConcepts.delete('fire');
  }
  const hasContradictingStaticVisual = CONTRADICTING_STATIC_OR_CRAFT_RE.test(visualFolded);

  return {
    narrationText,
    visualText,
    visualFolded,
    atmosphereFolded,
    combinedText,
    template,
    theme,
    guideEnabled,
    actorTokens,
    soaringBirdHint,
    visualPhysicalConcepts,
    hasContradictingStaticVisual,
    atmosphereFxSuppressed,
  };
}

/**
 * v4.9.7 — 0-LLM Deterministic Audio-Visual SFX Contradiction & Omission Detector.
 * Used by both server (`qualityAuditor.ts`) and client (`Step3Export.tsx` health strip):
 *  (i) Detects physical/nature SFX assigned to a scene whose visual/atmosphere contradicts or lacks it.
 * (ii) Detects scenes with active visual/atmosphere physical cues (lightning/storm/rain/fire/sea/wind)
 *      that have NO matching SFX assigned.
 */
export function detectSceneSfxVisualMismatch(
  scene: SfxMatchableScene,
  autoPlannedSfx?: { concept?: string; fileName?: string; relPath?: string } | null,
  options?: { strictPlannedOnly?: boolean; allowAutoGuess?: boolean; ignoreUserCustomSfx?: boolean }
): SceneSfxVisualMismatchResult {
  const strictPlannedOnly =
    options?.allowAutoGuess === true ? false : options?.strictPlannedOnly !== false;
  const sig = extractSceneSignals(scene);
  const detectedVisualConcepts = Array.from(sig.visualPhysicalConcepts);

  const customPath = String(
    scene.customSfx?.path ||
      (scene.customSfx as { file?: string } | undefined)?.file ||
      scene.sfx ||
      ''
  ).trim();
  const autoPath = !scene.muteAutoSfx
    ? String(autoPlannedSfx?.relPath || autoPlannedSfx?.fileName || autoPlannedSfx?.concept || '').trim()
    : '';
  const effectiveSfxName = customPath || autoPath;
  const assignedConcept = effectiveSfxName ? inferPhysicalConceptFromSfxName(effectiveSfxName) : null;

  // v5.2.4: Kullanıcı tarafından elle kilitlenen (`sfxLocked: true`) veya özel onaylı SFX asla çelişki sayılmaz
  const hasExplicitCustomSfx = Boolean(scene.customSfx?.path && String(scene.customSfx.path).trim());
  if (scene.sfxLocked === true || (options?.ignoreUserCustomSfx === true && hasExplicitCustomSfx)) {
    return {
      hasMismatch: false,
      userApproved: true,
      detectedVisualConcepts,
      assignedConcept,
      ...(effectiveSfxName ? { assignedSfxName: effectiveSfxName } : {}),
    };
  }

  // Case (i): Contradictory physical SFX assigned without visual confirmation
  if (assignedConcept && !sig.visualPhysicalConcepts.has(assignedConcept)) {
    const label = PHYSICAL_CONCEPT_LABEL_TR[assignedConcept];
    return {
      hasMismatch: true,
      kind: 'contradictory_sfx',
      severity: 'critical',
      detectedVisualConcepts,
      assignedConcept,
      assignedSfxName: effectiveSfxName,
      reasonTr: `Sahneye fiziksel "${label}" SFX'i (${effectiveSfxName}) atanmış ancak sahnenin görsel/atmosfer bağlamında bu unsur doğrulanmıyor.`,
      fixHintTr: 'Görselle çelişen fiziksel SFX kaldırılmalı veya sahne otomatik SFX sessize (muteAutoSfx) alınmalı.',
    };
  }

  // v5.2.0: In strictPlannedOnly (default), never demand adding missing SFX from words/atmosphere
  if (strictPlannedOnly) {
    return {
      hasMismatch: false,
      detectedVisualConcepts,
      assignedConcept,
      ...(effectiveSfxName ? { assignedSfxName: effectiveSfxName } : {}),
    };
  }

  // Case (ii): Active high-signal visual/atmosphere cue (lightning, rain, fire) with NO SFX assigned (opt-in auto-guess only)
  // (skip if user explicitly muted auto SFX)
  if (!scene.muteAutoSfx && !effectiveSfxName) {
    const highPriorityOrder: PhysicalSfxConcept[] = ['thunder', 'rain', 'fire', 'sea', 'wind'];
    const isStrongAtmosphereCue = (c: PhysicalSfxConcept): boolean => {
      if (c === 'thunder') {
        return hasExplicitVisualLightning(sig.visualFolded, sig.atmosphereFolded);
      }
      if (c === 'rain') {
        return (
          sig.atmosphereFolded.includes('rain') ||
          /\b(?:heavy\s*rain|pouring\s*rain|rainstorm|downpour|yagmur|saganak)\b/.test(sig.visualFolded)
        );
      }
      if (c === 'fire') {
        return (
          sig.atmosphereFolded.includes('fire') ||
          sig.atmosphereFolded.includes('ember') ||
          sig.actorTokens.has('torch_fire') ||
          /\b(?:blazing\s*fire|burning\s*(?:temple|city|altar|pyre)|wildfire|inferno|bonfire|campfire|flaming\s*torch|yangin|alevler)\b/.test(
            sig.visualFolded
          )
        );
      }
      if (c === 'sea') {
        return (
          sig.atmosphereFolded.includes('sea') ||
          sig.atmosphereFolded.includes('ocean') ||
          sig.atmosphereFolded.includes('wave') ||
          /\b(?:crashing\s*waves|rough\s*sea|stormy\s*sea|ocean\s*waves|deniz\s*dalga\w*)\b/.test(
            sig.visualFolded
          )
        );
      }
      if (c === 'wind') {
        return (
          sig.atmosphereFolded.includes('wind') ||
          sig.atmosphereFolded.includes('sandstorm') ||
          /\b(?:sandstorm|dust\s*storm|howling\s*wind|col\s*firtina\w*|kum\s*firtina\w*)\b/.test(
            sig.visualFolded
          )
        );
      }
      return false;
    };

    for (const c of highPriorityOrder) {
      if (sig.visualPhysicalConcepts.has(c) && isStrongAtmosphereCue(c)) {
        const recFile = RECOMMENDED_SFX_FILE_BY_CONCEPT[c];
        const label = PHYSICAL_CONCEPT_LABEL_TR[c];
        return {
          hasMismatch: true,
          kind: 'missing_sfx_for_visual',
          severity: 'warning',
          detectedVisualConcepts,
          assignedConcept: null,
          recommendedConcept: c,
          recommendedSfxFile: recFile,
          reasonTr: `Sahnede aktif "${label}" görsel/atmosfer efekti var ancak eşleşen SFX atanmamış.`,
          fixHintTr: `Görsel-işitsel uyum için "${recFile}" (${label}) SFX'i atanabilir.`,
        };
      }
    }
  }

  return {
    hasMismatch: false,
    detectedVisualConcepts,
    assignedConcept,
    ...(effectiveSfxName ? { assignedSfxName: effectiveSfxName } : {}),
  };
}

interface CategoryScoreResult {
  category: SfxLibraryCategoryStatus;
  score: number;
  reasonTr: string;
}

function scoreCategoryForScene(
  category: SfxLibraryCategoryStatus,
  sig: ExtractedSceneSignals
): CategoryScoreResult {
  let score = 0;
  const reasons: string[] = [];

  const catNorm = foldAscii(category.id).replace(/\s+/g, '_');
  const physicalConcept = PHYSICAL_CATEGORY_TO_CONCEPT[catNorm] ?? null;

  // v5.2.3 Strict Plan Shield for `celestial_voice` (Gökten Gelen Ses / Uhrevi Yankı):
  // NEVER auto-assigned from ordinary sky/cloud/narration keywords! Only plays when
  // explicitly planned (`plannedSfx` with high confidence) or manually selected by the user.
  if (catNorm === 'celestial_voice' || category.id === 'celestial_voice') {
    return {
      category,
      score: 0,
      reasonTr: 'celestial_voice yalnızca %100 kesin plan veya elle ekleme ile çalar',
    };
  }

  // v5.0.4 Strict Visual Raptor Guard for `vulture_hawk` (`vulture.mp3`):
  // NEVER triggers on generic words (dağ, tepe, kaya, çöl, kurban, sunak, ölüm, vadi, gökyüzü)
  // or narration alone; strictly requires explicit raptor visual proof or soaring vulture actor.
  if (physicalConcept === 'vulture' || category.id === 'vulture_hawk') {
    const raptorVisuallyConfirmed =
      sig.visualPhysicalConcepts.has('vulture') ||
      sig.actorTokens.has('vulture') ||
      sig.soaringBirdHint;
    if (!raptorVisuallyConfirmed) {
      return {
        category,
        score: 0,
        reasonTr: 'Görselde yırtıcı kuş doğrulaması yok (vulture_hawk kalkanı)',
      };
    }
    score += 15.0;
    reasons.push(
      sig.actorTokens.has('vulture') || sig.soaringBirdHint
        ? 'Akbaba/yırtıcı kuş aktörü'
        : 'Görselde açık yırtıcı kuş doğrulaması'
    );
    return {
      category,
      score: round2(score),
      reasonTr: reasons.join(' · '),
    };
  }

  // v4.9.7 Rule 1 — Physical/Nature SFX Visual Confirmation Gate (Anti-Hallucination):
  // Physical nature ambient categories (rain, thunder, fire, sea/water, wind, battle/crowd)
  // MUST NEVER be assigned solely from narration text! Visual/atmosphere/actor proof is required.
  if (category.id === 'temple_ambience') {
    return {
      category,
      score: 0,
      reasonTr: 'v5.2.0: Tema/ambiyans otomatik tapınak sesi kapalı',
    };
  }
  if (physicalConcept) {
    if (
      sig.atmosphereFxSuppressed &&
      (physicalConcept === 'thunder' || physicalConcept === 'rain' || physicalConcept === 'fire')
    ) {
      return {
        category,
        score: 0,
        reasonTr: `Sahnede görsel atmosfer efekti kapalı (atmosphereFxOverride=none)`,
      };
    }
    const visuallyConfirmed =
      sig.visualPhysicalConcepts.has(physicalConcept) ||
      (physicalConcept === 'wind' &&
        (sig.actorTokens.has('dust_rays') || sig.actorTokens.has('atmosphere')));

    if (!visuallyConfirmed) {
      return {
        category,
        score: 0,
        reasonTr: `Görsel doğrulama yok (${PHYSICAL_CONCEPT_LABEL_TR[physicalConcept]})`,
      };
    }

    // Rule 2 — Visual & Atmosphere Auto-Discovery (Anti-Omission):
    // When visualPrompt / atmosphereFx / actors confirm the physical element, boost score directly
    // even if the narration does NOT mention the word at all!
    if (physicalConcept === 'thunder') {
      score += sig.atmosphereFolded.includes('lightning') ? 16.5 : 14.0;
      reasons.push(
        sig.atmosphereFolded.includes('lightning')
          ? 'Atmosfer şimşek efekti (otomatik görsel-işitsel eşleşme)'
          : 'Görsel fırtına/şimşek doğrulaması'
      );
    } else if (physicalConcept === 'rain') {
      score += 13.5;
      reasons.push('Görsel/atmosfer yağmur doğrulaması');
    } else if (physicalConcept === 'fire') {
      score += 15.0;
      reasons.push(
        sig.actorTokens.has('torch_fire') || sig.actorTokens.has('embers')
          ? 'Ateş / meşale / köz aktörü'
          : 'Görsel/atmosfer ateş doğrulaması'
      );
    } else if (physicalConcept === 'sea') {
      score += 13.0;
      reasons.push('Görsel/atmosfer deniz/su doğrulaması');
    } else if (physicalConcept === 'wind') {
      score += sig.visualPhysicalConcepts.has('wind') ? 11.5 : 8.5;
      reasons.push('Görsel/atmosfer rüzgar doğrulaması');
    } else if (physicalConcept === 'battle') {
      score += 12.5;
      reasons.push('Görsel savaş/kalabalık doğrulaması');
    }
  }

  // A. Dedicated high-priority director signals (non-physical & actor triggers)
  if (category.id === 'footsteps_stone' && sig.guideEnabled) {
    score += 14.0;
    reasons.push('Rehber/profesör yürüyüşü (guideEnabled)');
  }

  if (category.id === 'birds_ambient') {
    if (
      (sig.actorTokens.has('bird_flock') || sig.actorTokens.has('birds')) &&
      !sig.soaringBirdHint
    ) {
      score += 9.0;
      reasons.push('Kuş sürüsü doğa atmosferi');
    }
  }

  if (category.id === 'horses_caravan') {
    if (
      sig.actorTokens.has('walking_caravan') ||
      sig.actorTokens.has('caravan') ||
      sig.actorTokens.has('running_animals')
    ) {
      score += 14.0;
      reasons.push('Kervan / koşan sürü aktörü');
    }
  }

  if (category.id === 'stone_chisel' && sig.actorTokens.has('monument_rise')) {
    score += 13.0;
    reasons.push('Dikilitaş / anıt yükselişi aktörü');
  }

  if (
    category.id === 'page_turn' &&
    (sig.template === 'highlighter_doc' ||
      sig.template === 'route_map' ||
      sig.template === 'empire_map')
  ) {
    score += 9.5;
    reasons.push(
      sig.template === 'route_map' || sig.template === 'empire_map'
        ? 'Tarihsel harita şablonu'
        : 'Tarihi belge şablonu'
    );
  }

  if (
    category.id === 'whoosh_reveal' &&
    (sig.template === 'annotated_photo' || sig.template === 'split_compare')
  ) {
    score += 8.0;
    reasons.push(
      sig.template === 'split_compare'
        ? 'Önce/sonra karşılaştırma şablonu'
        : 'İşaretli fotoğraf analiz şablonu'
    );
  }

  // B. Generic actorTriggers from catalog (if not already rewarded above)
  if (score === 0 && Array.isArray(category.actorTriggers)) {
    for (const trig of category.actorTriggers) {
      const normTrig = normalizeTr(trig);
      if (normTrig && sig.actorTokens.has(normTrig)) {
        score += 10.0;
        reasons.push(`Aktör tetikleyicisi (${trig})`);
        break;
      }
    }
  }

  // C. Narration & Visual Keyword Matching (Turkish + English)
  const matchedKeywords: string[] = [];
  const allKeywords = [
    ...(Array.isArray(category.keywordsTr) ? category.keywordsTr : []),
    ...(Array.isArray(category.keywordsEn) ? category.keywordsEn : []),
  ];

  let keywordPoints = 0;
  for (const kw of allKeywords) {
    const cleanKw = kw.trim();
    if (!cleanKw) continue;
    const inNarration = matchesKeyword(sig.narrationText, cleanKw);
    const inVisual = matchesKeyword(sig.visualText, cleanKw);
    if (!inNarration && !inVisual) continue;

    const multiWordBonus = cleanKw.includes(' ') ? 1.5 : 0;
    if (inVisual) {
      // Visual match carries highest weight in v4.9.7 Audio-Visual Harmony
      keywordPoints += 5.0 + multiWordBonus;
    } else if (inNarration) {
      keywordPoints += 4.0 + multiWordBonus;
    }
    if (matchedKeywords.length < 3) {
      matchedKeywords.push(cleanKw);
    }
  }
  // Cap keyword accumulation so a single verbose paragraph doesn't completely drown out explicit actors
  score += Math.min(18.0, keywordPoints);

  if (matchedKeywords.length > 0) {
    reasons.push(`Eşleşme: "${matchedKeywords.join('", "')}"`);
  }

  return {
    category,
    score: round2(score),
    reasonTr: reasons.length > 0 ? reasons.join(' · ') : category.labelTr,
  };
}

/**
 * Deterministic 0-AI Cinematic Real SFX Matcher.
 *
 * Strictly selects ONLY from categories that contain at least one real audio file on disk.
 * Never invents or synthesizes SFX for empty categories.
 *
 * Enforces documentary taste / noise-protection rules:
 *  - Max 1 SFX per scene; skips short scenes (< 3.5s)
 *  - No back-to-back repeats of the same category (min 2 scenes & 25s cooldown)
 *  - Global density cap <= ~45% of documentary scenes (prioritizing highest-confidence scenes)
 *  - Deterministic round-robin file variety when a category has multiple real files
 */
export function matchRealSfxForScenes(
  scenes: ReadonlyArray<SfxMatchableScene | TimelineScene>,
  categories: ReadonlyArray<SfxLibraryCategoryStatus>,
  options: MatchRealSfxOptions = {}
): RealSfxEvent[] {
  if (!Array.isArray(scenes) || scenes.length === 0) return [];
  if (!Array.isArray(categories) || categories.length === 0) return [];

  const availableCategories = categories.filter(
    (cat) =>
      cat &&
      Array.isArray(cat.files) &&
      cat.files.some(
        (f: SfxLibraryFileItem) => f && typeof f.path === 'string' && f.path.trim().length > 0
      )
  );
  if (availableCategories.length === 0) {
    return [];
  }

  const strictPlannedOnly =
    options.allowAutoGuess === true ? false : options.strictPlannedOnly !== false;

  const deriveRelPathFromFile = (file: SfxLibraryFileItem, categoryId: string): string => {
    if (typeof file.url === 'string' && file.url.trim()) {
      const previewMatch = file.url.match(/[?&]path=([^&#]+)/i);
      if (previewMatch && previewMatch[1]) {
        try {
          const decoded = decodeURIComponent(previewMatch[1]).replace(/^\/+/, '');
          if (decoded && !decoded.includes('..')) return decoded;
        } catch {
          // fall through
        }
      }
      const m = file.url.match(/\/api\/sfx-library\/file\/([^?#]+)/i);
      if (m && m[1]) {
        try {
          return decodeURIComponent(m[1]).replace(/^\/+/, '');
        } catch {
          return m[1].replace(/^\/+/, '');
        }
      }
    }
    const normPath = String(file.path || '').replace(/\\/g, '/').trim();
    const marker = '/sfx-library/';
    const idx = normPath.toLowerCase().lastIndexOf(marker);
    if (idx >= 0) {
      return normPath.slice(idx + marker.length).replace(/^\/+/, '');
    }
    if (
      normPath &&
      normPath.includes('/') &&
      !normPath.startsWith('/') &&
      !/^[a-zA-Z]:\//.test(normPath) &&
      !normPath.includes('..')
    ) {
      return normPath.replace(/^\/+/, '');
    }
    return `${categoryId}/${file.name}`;
  };

  // v5.2.0 Sıfır-Sürpriz Plan-Odaklı Mod (varsayılan strictPlannedOnly=true):
  // Kelime veya tema tahmininden ASLA yeni ses üretmez; yalnızca sahnede açıkça
  // planlanmış (`plannedSfx`) ve henüz susturulmamış/özel sesi olmayan sahneler çalar.
  if (strictPlannedOnly) {
    const fileIndex: Array<{
      cat: SfxLibraryCategoryStatus;
      file: SfxLibraryFileItem;
      relPath: string;
      relKey: string;
      baseKey: string;
    }> = [];
    for (const cat of availableCategories) {
      for (const f of cat.files) {
        if (!f || typeof f.path !== 'string' || !f.path.trim()) continue;
        const relPath = deriveRelPathFromFile(f, cat.id);
        fileIndex.push({
          cat,
          file: f,
          relPath,
          relKey: relPath.toLowerCase(),
          baseKey: f.name.trim().toLowerCase(),
        });
      }
    }

    const plannedEvents: RealSfxEvent[] = [];
    for (let i = 0; i < scenes.length; i++) {
      const sc = scenes[i] as SfxMatchableScene;
      const hasCustomSfxPath = Boolean(
        sc.customSfx && typeof sc.customSfx.path === 'string' && sc.customSfx.path.trim().length > 0
      );
      if (
        sc.muteAutoSfx === true ||
        sc.sfxMuted === true ||
        hasCustomSfxPath ||
        sc.sfxLocked === true
      ) {
        continue;
      }
      const rawConf = typeof sc.effectsConfidence === 'string' ? sc.effectsConfidence.trim().toLowerCase() : '';
      if (rawConf === 'low' || rawConf === 'medium') {
        continue;
      }
      const plannedList = Array.isArray(sc.plannedSfx) ? sc.plannedSfx : [];
      if (plannedList.length === 0) continue;

      const reqRaw = String(plannedList[0] || '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      if (!reqRaw) continue;
      const reqKey = reqRaw.toLowerCase();
      const reqBase = (reqKey.split('/').pop() || reqKey).trim();

      const matched =
        fileIndex.find((entry) => entry.relKey === reqKey) ||
        fileIndex.find((entry) => entry.baseKey === reqBase);
      if (!matched) continue;

      const baseStart = Number.isFinite(sc.startSec) ? Math.max(0, sc.startSec) : 0;
      const dur = Math.max(0, Number.isFinite(sc.durationSec) ? sc.durationSec : 0);
      const startSec = round2(baseStart);
      const maxCatDur =
        typeof matched.cat.maxDurationSec === 'number' && matched.cat.maxDurationSec > 0.5
          ? matched.cat.maxDurationSec
          : Math.max(dur, 6.0);
      const fileDur =
        typeof matched.file.durationSec === 'number' && matched.file.durationSec > 0.2
          ? matched.file.durationSec
          : Math.max(dur, maxCatDur);
      const durationSec = round2(Math.max(1.0, Math.min(dur > 0 ? dur : maxCatDur, fileDur)));
      const fadeInSec = round2(
        Math.min(
          typeof matched.cat.fadeInSec === 'number' ? Math.max(0.05, matched.cat.fadeInSec) : 0.4,
          durationSec * 0.35
        )
      );
      const fadeOutSec = round2(
        Math.min(
          typeof matched.cat.fadeOutSec === 'number' ? Math.max(0.1, matched.cat.fadeOutSec) : 0.8,
          durationSec * 0.45
        )
      );
      const isCelestialMatch =
        matched.cat.id === 'celestial_voice' ||
        matched.relKey.startsWith('celestial_voice/') ||
        matched.baseKey.includes('celestial_sky_echo');
      const baseDb =
        typeof matched.cat.defaultDb === 'number' && Number.isFinite(matched.cat.defaultDb)
          ? matched.cat.defaultDb
          : isCelestialMatch
            ? -22
            : -18;
      const userDefaultDb = lookupUserSfxDefaultDbForRealSfx(
        options.userDefaults,
        matched.relPath,
        matched.file.name
      );
      const sceneOverrideDb =
        typeof sc.sfxVolumeDb === 'number' && Number.isFinite(sc.sfxVolumeDb)
          ? Math.max(-40, Math.min(0, Math.round(sc.sfxVolumeDb)))
          : null;
      const volumeDb =
        sceneOverrideDb !== null
          ? sceneOverrideDb
          : userDefaultDb !== undefined
            ? userDefaultDb
            : baseDb;

      plannedEvents.push({
        sceneIndex: i,
        ...(typeof sc.orderNumber === 'number' ? { orderNumber: sc.orderNumber } : {}),
        categoryId: matched.cat.id,
        categoryLabelTr: matched.cat.labelTr,
        filePath: matched.file.path,
        fileName: matched.file.name,
        relPath: matched.relPath,
        previewUrl: `/api/sfx-preview?path=${encodeURIComponent(matched.relPath)}`,
        startSec,
        durationSec,
        volumeDb,
        fadeInSec,
        fadeOutSec,
        reasonTr: 'Sahne planında belirlenen SFX (v5.2.0)',
      });
    }
    return plannedEvents;
  }

  const minSceneDurationSec =
    typeof options.minSceneDurationSec === 'number' && Number.isFinite(options.minSceneDurationSec)
      ? Math.max(0, options.minSceneDurationSec)
      : DEFAULT_MIN_SCENE_DURATION_SEC;
  const minCategoryGapScenes =
    typeof options.minCategoryGapScenes === 'number' && Number.isFinite(options.minCategoryGapScenes)
      ? Math.max(1, Math.floor(options.minCategoryGapScenes))
      : DEFAULT_MIN_CATEGORY_GAP_SCENES;
  const minCategoryGapSec =
    typeof options.minCategoryGapSec === 'number' && Number.isFinite(options.minCategoryGapSec)
      ? Math.max(0, options.minCategoryGapSec)
      : DEFAULT_MIN_CATEGORY_GAP_SEC;
  const maxDensityRatio =
    typeof options.maxDensityRatio === 'number' && Number.isFinite(options.maxDensityRatio)
      ? Math.max(0.05, Math.min(1.0, options.maxDensityRatio))
      : DEFAULT_MAX_DENSITY_RATIO;
  const minScore =
    typeof options.minScore === 'number' && Number.isFinite(options.minScore)
      ? Math.max(0.5, options.minScore)
      : DEFAULT_MIN_SCORE;

  // Global cinematic density cap (~45% of scenes; single-scene test still allows 1)
  const maxEvents =
    scenes.length <= 1
      ? scenes.length
      : Math.max(1, Math.floor(scenes.length * maxDensityRatio));

  interface SceneCandidate {
    sceneIndex: number;
    scene: SfxMatchableScene;
    sig: ExtractedSceneSignals;
    ranked: CategoryScoreResult[];
    bestScore: number;
  }

  const sceneCandidates: SceneCandidate[] = [];

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i] as SfxMatchableScene;

    // v5.0.7 Single Source of Truth User Lock & Mute Shield:
    // NEVER generate a realSfxConfig event if the user muted auto SFX, assigned a customSfx,
    // or locked the scene to silence (sfxLocked === true without customSfx).
    const hasCustomSfxPath = Boolean(
      sc.customSfx && typeof sc.customSfx.path === 'string' && sc.customSfx.path.trim().length > 0
    );
    if (
      sc.muteAutoSfx === true ||
      sc.sfxMuted === true ||
      hasCustomSfxPath ||
      sc.sfxLocked === true
    ) {
      continue;
    }

    const dur = Number.isFinite(sc.durationSec) ? sc.durationSec : 0;
    if (dur < minSceneDurationSec) continue;

    const sig = extractSceneSignals(sc);
    const scored = availableCategories
      .map((cat) => scoreCategoryForScene(cat, sig))
      .filter((r) => r.score >= minScore)
      .sort((a, b) => b.score - a.score || a.category.id.localeCompare(b.category.id));

    if (scored.length > 0) {
      sceneCandidates.push({
        sceneIndex: i,
        scene: sc,
        sig,
        ranked: scored,
        bestScore: scored[0].score,
      });
    }
  }

  if (sceneCandidates.length === 0) return [];

  // Rank scenes by confidence (highest score first, deterministic tie-break by sceneIndex)
  // so the ~45% cap distributes tasteful accents across the entire documentary rather than front-loading.
  sceneCandidates.sort((a, b) => b.bestScore - a.bestScore || a.sceneIndex - b.sceneIndex);

  interface PlacedDraft {
    sceneIndex: number;
    orderNumber?: number;
    scene: SfxMatchableScene;
    sig: ExtractedSceneSignals;
    category: SfxLibraryCategoryStatus;
    startSec: number;
    score: number;
    reasonTr: string;
  }

  const selected: PlacedDraft[] = [];

  const computeStartSec = (sc: SfxMatchableScene, catId: string): number => {
    const baseStart = Number.isFinite(sc.startSec) ? Math.max(0, sc.startSec) : 0;
    const dur = Math.max(0, sc.durationSec || 0);
    const offset =
      catId === 'whoosh_reveal' || catId === 'page_turn'
        ? Math.min(0.25, dur * 0.05)
        : Math.min(0.6, Math.max(0.25, dur * 0.08));
    return round2(baseStart + offset);
  };

  const violatesCategoryCooldown = (
    catId: string,
    sceneIndex: number,
    startSec: number
  ): boolean => {
    for (const prev of selected) {
      if (prev.category.id !== catId) continue;
      const sceneDist = Math.abs(sceneIndex - prev.sceneIndex);
      const timeDist = Math.abs(startSec - prev.startSec);
      // Never back-to-back (sceneDist <= 1) AND require minCategoryGapScenes AND minCategoryGapSec
      if (sceneDist <= 1 || sceneDist < minCategoryGapScenes || timeDist < minCategoryGapSec) {
        return true;
      }
    }
    return false;
  };

  for (const cand of sceneCandidates) {
    if (selected.length >= maxEvents) break;

    for (const option of cand.ranked) {
      const startSec = computeStartSec(cand.scene, option.category.id);
      if (violatesCategoryCooldown(option.category.id, cand.sceneIndex, startSec)) {
        continue;
      }
      selected.push({
        sceneIndex: cand.sceneIndex,
        orderNumber: cand.scene.orderNumber,
        scene: cand.scene,
        sig: cand.sig,
        category: option.category,
        startSec,
        score: option.score,
        reasonTr: option.reasonTr,
      });
      break; // Max 1 SFX per scene
    }
  }

  // Sort chronologically for final timeline and deterministic round-robin file variety
  selected.sort((a, b) => a.startSec - b.startSec || a.sceneIndex - b.sceneIndex);

  const deriveRelPath = (file: SfxLibraryFileItem, categoryId: string): string => {
    if (typeof file.url === 'string' && file.url.trim()) {
      const previewMatch = file.url.match(/[?&]path=([^&#]+)/i);
      if (previewMatch && previewMatch[1]) {
        try {
          const decoded = decodeURIComponent(previewMatch[1]).replace(/^\/+/, '');
          if (decoded && !decoded.includes('..')) return decoded;
        } catch {
          // fall through
        }
      }
      const m = file.url.match(/\/api\/sfx-library\/file\/([^?#]+)/i);
      if (m && m[1]) {
        try {
          return decodeURIComponent(m[1]).replace(/^\/+/, '');
        } catch {
          return m[1].replace(/^\/+/, '');
        }
      }
    }
    const normPath = String(file.path || '').replace(/\\/g, '/').trim();
    const marker = '/sfx-library/';
    const idx = normPath.toLowerCase().lastIndexOf(marker);
    if (idx >= 0) {
      return normPath.slice(idx + marker.length).replace(/^\/+/, '');
    }
    if (
      normPath &&
      normPath.includes('/') &&
      !normPath.startsWith('/') &&
      !/^[a-zA-Z]:\//.test(normPath) &&
      !normPath.includes('..')
    ) {
      return normPath.replace(/^\/+/, '');
    }
    return `${categoryId}/${file.name}`;
  };

  const fileCursorByCategory = new Map<string, number>();
  const events: RealSfxEvent[] = [];

  for (const item of selected) {
    const validFiles = item.category.files.filter(
      (f) => f && typeof f.path === 'string' && f.path.trim().length > 0
    );
    if (validFiles.length === 0) continue;

    // v5.0.7: For water/sea categories (`water_river`, `sea`, `sea_ocean`, `ocean`, `water_waves`),
    // prefer `sea*`/`ocean*`/`wave*` files when scene cues are marine, and `river*`/`stream*`/`water*`
    // when scene cues are freshwater.
    const catNorm = foldAscii(item.category.id).replace(/\s+/g, '_');
    const isWaterCat = PHYSICAL_CATEGORY_TO_CONCEPT[catNorm] === 'sea';
    let candidateFiles = validFiles;
    if (isWaterCat && validFiles.length > 1) {
      const cueProbe = `${item.sig.visualFolded} ${item.sig.atmosphereFolded}`;
      const wantsMarine =
        MARINE_CUE_PATTERN.test(cueProbe) || item.sig.actorTokens.has('sailing_ship');
      const wantsFresh = FRESHWATER_CUE_PATTERN.test(cueProbe);
      if (wantsMarine && !wantsFresh) {
        const marineFiles = validFiles.filter((f) =>
          /\b(?:sea|ocean|wave|waves|surf|deniz)\b/.test(foldAscii(f.name))
        );
        if (marineFiles.length > 0) candidateFiles = marineFiles;
      } else if (wantsFresh && !wantsMarine) {
        const freshFiles = validFiles.filter((f) =>
          /\b(?:river|stream|brook|waterfall|nehir|akarsu)\b/.test(foldAscii(f.name))
        );
        if (freshFiles.length > 0) candidateFiles = freshFiles;
      }
    }

    const cursor = fileCursorByCategory.get(item.category.id) ?? 0;
    const chosenFile = candidateFiles[cursor % candidateFiles.length];
    fileCursorByCategory.set(item.category.id, cursor + 1);

    const relPath = deriveRelPath(chosenFile, item.category.id);
    const previewUrl = `/api/sfx-preview?path=${encodeURIComponent(relPath)}`;

    const sceneEndSec = Math.max(item.startSec, item.scene.startSec + item.scene.durationSec);
    const availableInScene = Math.max(1.2, sceneEndSec - item.startSec - 0.25);
    const maxCatDur =
      typeof item.category.maxDurationSec === 'number' && item.category.maxDurationSec > 0.5
        ? item.category.maxDurationSec
        : 6.0;
    const fileDur =
      typeof chosenFile.durationSec === 'number' && chosenFile.durationSec > 0.2
        ? chosenFile.durationSec
        : maxCatDur;

    const durationSec = round2(Math.max(1.0, Math.min(maxCatDur, availableInScene, fileDur)));
    const fadeInSec = round2(
      Math.min(
        typeof item.category.fadeInSec === 'number' ? Math.max(0.05, item.category.fadeInSec) : 0.4,
        durationSec * 0.35
      )
    );
    const fadeOutSec = round2(
      Math.min(
        typeof item.category.fadeOutSec === 'number'
          ? Math.max(0.1, item.category.fadeOutSec)
          : 0.8,
        durationSec * 0.45
      )
    );
    const baseDb =
      typeof item.category.defaultDb === 'number' && Number.isFinite(item.category.defaultDb)
        ? item.category.defaultDb
        : -14;
    const userDefaultDb = lookupUserSfxDefaultDbForRealSfx(
      options.userDefaults,
      relPath,
      chosenFile.name
    );
    const sceneOverrideDb =
      typeof item.scene.sfxVolumeDb === 'number' && Number.isFinite(item.scene.sfxVolumeDb)
        ? Math.max(-40, Math.min(0, Math.round(item.scene.sfxVolumeDb)))
        : null;
    const volumeDb =
      sceneOverrideDb !== null
        ? sceneOverrideDb
        : userDefaultDb !== undefined
          ? userDefaultDb
          : baseDb;

    events.push({
      sceneIndex: item.sceneIndex,
      ...(typeof item.orderNumber === 'number' ? { orderNumber: item.orderNumber } : {}),
      categoryId: item.category.id,
      categoryLabelTr: item.category.labelTr,
      filePath: chosenFile.path,
      fileName: chosenFile.name,
      relPath,
      previewUrl,
      startSec: item.startSec,
      durationSec,
      volumeDb,
      fadeInSec,
      fadeOutSec,
      reasonTr: item.reasonTr,
    });
  }

  return events;
}

/**
 * Produces a concise Turkish summary of matched Real SFX events by category,
 * e.g. "14 sahneye gerçek SFX yerleşti: 3 akbaba, 4 ateş, 3 ayak sesi..."
 */
export function summarizeRealSfxEvents(
  events: ReadonlyArray<RealSfxEvent>,
  categories?: ReadonlyArray<Pick<SfxLibraryCategoryStatus, 'id' | 'labelTr'>>
): {
  totalCount: number;
  breakdown: RealSfxCategorySummary[];
  summaryTextTr: string;
} {
  if (!Array.isArray(events) || events.length === 0) {
    return {
      totalCount: 0,
      breakdown: [],
      summaryTextTr: 'Henüz sahnelere yerleşen gerçek SFX yok.',
    };
  }

  const labelById = new Map<string, string>();
  if (Array.isArray(categories)) {
    for (const c of categories) labelById.set(c.id, c.labelTr);
  }

  const counts = new Map<string, { labelTr: string; count: number }>();
  for (const ev of events) {
    const existing = counts.get(ev.categoryId);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(ev.categoryId, {
        labelTr: ev.categoryLabelTr || labelById.get(ev.categoryId) || ev.categoryId,
        count: 1,
      });
    }
  }

  const breakdown: RealSfxCategorySummary[] = Array.from(counts.entries())
    .map(([categoryId, info]) => ({
      categoryId,
      labelTr: info.labelTr,
      count: info.count,
    }))
    .sort((a, b) => b.count - a.count || a.categoryId.localeCompare(b.categoryId));

  const shortParts = breakdown.slice(0, 4).map((b) => `${b.count} ${b.labelTr.split('/')[0].trim().toLocaleLowerCase('tr-TR')}`);
  const moreSuffix = breakdown.length > 4 ? ` +${breakdown.length - 4} kategori` : '';
  const summaryTextTr = `${events.length} sahneye gerçek SFX yerleşti: ${shortParts.join(', ')}${moreSuffix}`;

  return {
    totalCount: events.length,
    breakdown,
    summaryTextTr,
  };
}

// ---------------------------------------------------------------------------
// v5.0.0 — 100% Automatic Audio-Visual SFX Lifecycle (`sfxLocked` protected)
// ---------------------------------------------------------------------------

export interface AutoSyncSingleSceneSfxResult<T extends SfxMatchableScene> {
  scene: T;
  changed: boolean;
  action: 'none' | 'skipped_locked' | 'cleared_contradictory' | 'assigned_visual_sfx';
  detailTr?: string;
  concept?: PhysicalSfxConcept;
}

export interface AutoSyncSceneAudioVisualSfxResult<T extends SfxMatchableScene> {
  scenes: T[];
  changedCount: number;
  repairedIndices: number[];
  skippedLockedIndices: number[];
  actions: Array<{
    sceneIndex: number;
    action: 'cleared_contradictory' | 'assigned_visual_sfx';
    detailTr: string;
    concept?: PhysicalSfxConcept;
  }>;
}

export function resolveRecommendedSfxRelPath(
  concept: PhysicalSfxConcept,
  recommendedFile?: string,
  availableRelPaths?: ReadonlyArray<string>
): { relPath: string; label: string } {
  const defaultFile = recommendedFile || RECOMMENDED_SFX_FILE_BY_CONCEPT[concept];
  if (Array.isArray(availableRelPaths) && availableRelPaths.length > 0) {
    // 1) Prefer dedicated events/ or category subfolder match first
    const dedicated = availableRelPaths.find(
      (rel) =>
        !rel.toLowerCase().startsWith('ambience/') &&
        inferPhysicalConceptFromSfxName(rel) === concept
    );
    if (dedicated) {
      const parts = dedicated.split('/');
      return { relPath: dedicated, label: parts[parts.length - 1] || defaultFile };
    }
    // 2) v5.0.4 + v5.0.7: Fall back to real `sfx-library/ambience/` MP3 (`fire.mp3`, `rain.mp3`, `wind.mp3`, `sea.mp3`, `river.mp3`, `crowd.mp3`)
    // For `sea` concept, prefer `sea*`/`ocean*`/`wave*` over `river*` unless freshwater was explicitly requested.
    const ambienceMatches = availableRelPaths.filter(
      (rel) =>
        rel.toLowerCase().startsWith('ambience/') &&
        inferPhysicalConceptFromSfxName(rel) === concept
    );
    let ambienceMatch = ambienceMatches[0];
    if (concept === 'sea' && ambienceMatches.length > 1) {
      const wantsFresh = /\b(?:river|stream|waterfall)\b/i.test(defaultFile);
      const preferred = ambienceMatches.find((rel) =>
        wantsFresh
          ? /\b(?:river|stream|waterfall)\b/i.test(rel)
          : /\b(?:sea|ocean|wave|waves|surf)\b/i.test(rel)
      );
      if (preferred) ambienceMatch = preferred;
    }
    if (ambienceMatch) {
      const parts = ambienceMatch.split('/');
      return { relPath: ambienceMatch, label: parts[parts.length - 1] || defaultFile };
    }
  }
  const relPath =
    concept === 'thunder'
      ? `thunder_lightning/${defaultFile}`
      : concept === 'vulture'
        ? `vulture_hawk/${defaultFile}`
        : `events/${defaultFile}`;
  return { relPath, label: defaultFile };
}

/**
 * v5.0.0: Synchronizes a single scene's audio-visual SFX deterministically (0 LLM).
 * - Strictly skips scenes where `scene.sfxLocked === true`.
 * - Clears contradictory physical SFX (sets `muteAutoSfx = true`, removes conflicting `customSfx`/`sfx`).
 * - Auto-assigns matching physical SFX when visual/atmosphere confirms thunder/rain/fire/sea/wind.
 */
export function autoSyncSingleSceneSfx<T extends SfxMatchableScene>(
  scene: T,
  options?: {
    availableSfxRelPaths?: ReadonlyArray<string>;
    strictPlannedOnly?: boolean;
    allowAutoGuess?: boolean;
  }
): AutoSyncSingleSceneSfxResult<T> {
  if (!scene || typeof scene !== 'object') {
    return { scene, changed: false, action: 'none' };
  }
  if (scene.sfxLocked === true) {
    return { scene, changed: false, action: 'skipped_locked' };
  }

  const strictPlannedOnly =
    options?.allowAutoGuess === true ? false : options?.strictPlannedOnly !== false;

  // First check current scene state
  let check = detectSceneSfxVisualMismatch(scene, null, {
    strictPlannedOnly,
    allowAutoGuess: options?.allowAutoGuess,
  });

  // If scene was previously auto-muted (NOT locked by user) and visual/atmosphere now strongly
  // depicts a physical cue (opt-in allowAutoGuess only), re-check unmuted
  if (
    !strictPlannedOnly &&
    !check.hasMismatch &&
    scene.muteAutoSfx === true &&
    !scene.customSfx?.path &&
    !scene.sfx
  ) {
    const unmutedProbe = detectSceneSfxVisualMismatch(
      { ...scene, muteAutoSfx: false },
      null,
      { strictPlannedOnly: false, allowAutoGuess: true }
    );
    if (unmutedProbe.hasMismatch && unmutedProbe.kind === 'missing_sfx_for_visual') {
      check = unmutedProbe;
    }
  }

  if (!check.hasMismatch) {
    return { scene, changed: false, action: 'none' };
  }

  if (check.kind === 'contradictory_sfx') {
    const next: T = { ...scene };
    delete next.customSfx;
    delete next.sfx;
    next.muteAutoSfx = true;
    return {
      scene: next,
      changed: true,
      action: 'cleared_contradictory',
      concept: check.assignedConcept ?? undefined,
      detailTr: `Görselle çelişen fiziksel SFX temizlendi (${check.assignedSfxName || check.assignedConcept || 'SFX'})`,
    };
  }

  if (check.kind === 'missing_sfx_for_visual' && check.recommendedConcept) {
    const resolved = resolveRecommendedSfxRelPath(
      check.recommendedConcept,
      check.recommendedSfxFile,
      options?.availableSfxRelPaths
    );
    const next: T = {
      ...scene,
      muteAutoSfx: false,
      customSfx: {
        path: resolved.relPath,
        label: resolved.label,
        volumeDb: -18,
      },
    };
    return {
      scene: next,
      changed: true,
      action: 'assigned_visual_sfx',
      concept: check.recommendedConcept,
      detailTr: `Görsel-işitsel SFX otomatik atandı (${resolved.label})`,
    };
  }

  return { scene, changed: false, action: 'none' };
}

/**
 * v5.0.0: Runs 0-LLM automatic audio-visual SFX sync across an array of scenes,
 * strictly honoring user-locked (`sfxLocked: true`) scenes.
 */
export function autoSyncSceneAudioVisualSfx<T extends SfxMatchableScene>(
  scenes: ReadonlyArray<T>,
  options?: {
    availableSfxRelPaths?: ReadonlyArray<string>;
    strictPlannedOnly?: boolean;
    allowAutoGuess?: boolean;
  }
): AutoSyncSceneAudioVisualSfxResult<T> {
  const nextScenes: T[] = [];
  const repairedIndices: number[] = [];
  const skippedLockedIndices: number[] = [];
  const actions: AutoSyncSceneAudioVisualSfxResult<T>['actions'] = [];

  for (let i = 0; i < scenes.length; i++) {
    const res = autoSyncSingleSceneSfx(scenes[i], options);
    nextScenes.push(res.scene);
    if (res.action === 'skipped_locked') {
      skippedLockedIndices.push(i);
    } else if (res.changed && (res.action === 'cleared_contradictory' || res.action === 'assigned_visual_sfx')) {
      repairedIndices.push(i);
      actions.push({
        sceneIndex: i,
        action: res.action,
        detailTr: res.detailTr || 'SFX otomatik eşitlendi',
        ...(res.concept ? { concept: res.concept } : {}),
      });
    }
  }

  return {
    scenes: nextScenes,
    changedCount: repairedIndices.length,
    repairedIndices,
    skippedLockedIndices,
    actions,
  };
}
