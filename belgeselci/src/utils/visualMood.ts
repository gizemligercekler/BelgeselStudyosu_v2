/**
 * v4.9.9: 6 Yaratıcı Broadcast-Kalibresi Sinematik Color Grading Teması (`VisualMoodPreset`)
 * + Sahne Bazlı Duygu Işığı (`SceneLightingMood`, `sepia_memory` dahil).
 *
 * 0-LLM, %100 deterministik, proje-izole (varsayılan: 'neutral' — eski projeler bozulmaz).
 * Geriye Dönük Uyumluluk: Eski `brand_config.json` / `timeline.json` kayıtlarındaki
 * `'dark_ominous'` çökmeden otomatik `'cinematic_dim'` olarak, `'bright_archive'` ise
 * `'warm_amber'` olarak normalize edilir (`dark_ominous` yalnızca tekil sahnede isteğe bağlı kalır).
 *
 * Step2Timeline canlı 16:9 önizleme CSS katmanı ile render-engine/render_v2.py FFmpeg
 * video zinciri (`eq` + `colorbalance` + `curves` + `colorchannelmixer` + `vignette` + `unsharp`)
 * birebir 1:1 senkronize çalışır; orta tonlar ve yüzler ASLA boğulmaz/karartılmaz.
 *
 * KIRMIZI ÇİZGİ: `motion_graphic`, `custom_html`, `brand_intro` ve `brand_outro` sahneleri
 * kesinlikle muaf kalır (metin okunabilirliği %100 korunur).
 */

export type VisualMoodPreset =
  | 'neutral'
  | 'warm_amber'
  | 'cinema_teal_amber'
  | 'editorial_matte'
  | 'nordic_slate'
  | 'cinematic_dim';

export type SceneLightingMood =
  | 'auto'
  | 'none'
  | 'tragic_dim'
  | 'dark_ominous'
  | 'divine_glow'
  | 'sepia_memory';

export type ResolvedSceneLightingMood = Exclude<SceneLightingMood, 'auto'>;

export interface VisualMoodPresetMeta {
  id: VisualMoodPreset;
  labelTr: string;
  shortLabelTr: string;
  hintTr: string;
  swatchHex: string;
}

export interface SceneLightingMoodMeta {
  id: SceneLightingMood;
  labelTr: string;
  shortLabelTr: string;
  hintTr: string;
}

export const DEFAULT_VISUAL_MOOD_PRESET: VisualMoodPreset = 'neutral';

export const VISUAL_MOOD_PRESET_IDS: readonly VisualMoodPreset[] = [
  'neutral',
  'warm_amber',
  'cinema_teal_amber',
  'editorial_matte',
  'nordic_slate',
  'cinematic_dim',
] as const;

export const VISUAL_MOOD_PRESETS: Record<VisualMoodPreset, VisualMoodPresetMeta> = {
  neutral: {
    id: 'neutral',
    labelTr: '🎞️ Nötr Belgesel',
    shortLabelTr: 'Nötr',
    hintTr: 'Orijinal temiz renkler ve doğal pozlama (0 müdahale, varsayılan)',
    swatchHex: '#94A3B8',
  },
  warm_amber: {
    id: 'warm_amber',
    labelTr: '🏺 Antik Kehribar / Bronz',
    shortLabelTr: 'Antik Kehribar',
    hintTr: 'Gölgelerde ince sıcak bronz, ışıklarda yumuşak kehribar/altın — tarih, Mezopotamya ve mitoloji estetiği',
    swatchHex: '#C88A2E',
  },
  cinema_teal_amber: {
    id: 'cinema_teal_amber',
    labelTr: '🎬 Sinematik Teal & Amber',
    shortLabelTr: 'Teal & Amber',
    hintTr: 'Gölgelerde ince petrol-mavi, cilt tonları ve ışıklarda sıcak kehribar — gizem, siyaset ve sinema armonisi',
    swatchHex: '#2E7D8A',
  },
  editorial_matte: {
    id: 'editorial_matte',
    labelTr: '📜 Müze & Film Matı',
    shortLabelTr: 'Müze Matı',
    hintTr: 'Siyahları yumuşatan zarif lifted-blacks ve %10-12 incelmiş doygunluk — organik ARTE / 35mm film dokusu',
    swatchHex: '#8B8175',
  },
  nordic_slate: {
    id: 'nordic_slate',
    labelTr: '❄️ Bilim & Nordik Gümüş',
    shortLabelTr: 'Nordik Gümüş',
    hintTr: 'Berrak, hafif soğuk arduvaz-gümüş ton ve ince keskinlik — bilim, teknoloji ve haber analizi',
    swatchHex: '#7C93A8',
  },
  cinematic_dim: {
    id: 'cinematic_dim',
    labelTr: '🕯️ Yumuşak Sinematik Loş',
    shortLabelTr: 'Sinematik Loş',
    hintTr: 'Orta tonları ve yüzleri koruyan çok nazik kenar vignette ve hafif sinematik derinlik',
    swatchHex: '#5B6472',
  },
};

export const SCENE_LIGHTING_MOOD_IDS: readonly SceneLightingMood[] = [
  'auto',
  'none',
  'tragic_dim',
  'dark_ominous',
  'divine_glow',
  'sepia_memory',
] as const;

export const SCENE_LIGHTING_MOODS: Record<SceneLightingMood, SceneLightingMoodMeta> = {
  auto: {
    id: 'auto',
    labelTr: 'Işık: Oto (0-LLM)',
    shortLabelTr: 'Işık: Oto',
    hintTr: 'Yalnızca belirgin trajedi/kurban, karanlık, vahiy veya eski anı sahnelerinde otomatik devreye girer',
  },
  none: {
    id: 'none',
    labelTr: 'Işık: Kapalı',
    shortLabelTr: 'Işık: Yok',
    hintTr: 'Ek sahne duygu ışığı yok (yalnızca proje atmosferi uygulanır)',
  },
  tragic_dim: {
    id: 'tragic_dim',
    labelTr: 'Işık: Trajik Karartma',
    shortLabelTr: 'Trajik Loş',
    hintTr: 'Kurban, yas ve ağır karar sahneleri için estetik üst/kenar karartması',
  },
  dark_ominous: {
    id: 'dark_ominous',
    labelTr: 'Işık: Karanlık Gerilim',
    shortLabelTr: 'Karanlık',
    hintTr: 'Tekil gizem, korku ve gerilim sahneleri için derin gölge ve vignette',
  },
  divine_glow: {
    id: 'divine_glow',
    labelTr: 'Işık: İlahi / Umut Parıltısı',
    shortLabelTr: 'İlahi Işık',
    hintTr: 'Vahiy, gökten emir, melek ve umut anları için üst-merkez sıcak ışık hüzmesi',
  },
  sepia_memory: {
    id: 'sepia_memory',
    labelTr: 'Işık: Sepya Anı / Arşiv',
    shortLabelTr: 'Sepya Anı',
    hintTr: 'Geçmişe dönüş, anı ve eski arşiv kırılma sahneleri için sıcak nostaljik sepya dokusu',
  },
};

const LEGACY_VISUAL_MOOD_ALIASES: Record<string, VisualMoodPreset> = {
  dark_ominous: 'cinematic_dim',
  bright_archive: 'warm_amber',
};

export function isValidVisualMoodPreset(value: unknown): value is VisualMoodPreset {
  return (
    typeof value === 'string' &&
    (VISUAL_MOOD_PRESET_IDS as readonly string[]).includes(value.trim())
  );
}

/**
 * Normalizes current 6 presets AND legacy project presets (`dark_ominous` -> `cinematic_dim`,
 * `bright_archive` -> `warm_amber`). Returns `undefined` for empty or unrecognized inputs.
 */
export function normalizeVisualMoodPresetOrUndefined(
  value: unknown
): VisualMoodPreset | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.trim().toLowerCase();
  if (!clean) return undefined;
  if ((VISUAL_MOOD_PRESET_IDS as readonly string[]).includes(clean)) {
    return clean as VisualMoodPreset;
  }
  if (Object.prototype.hasOwnProperty.call(LEGACY_VISUAL_MOOD_ALIASES, clean)) {
    return LEGACY_VISUAL_MOOD_ALIASES[clean];
  }
  return undefined;
}

export function resolveVisualMoodPreset(value: unknown): VisualMoodPreset {
  return normalizeVisualMoodPresetOrUndefined(value) ?? DEFAULT_VISUAL_MOOD_PRESET;
}

export function isValidSceneLightingMood(value: unknown): value is SceneLightingMood {
  return (
    typeof value === 'string' &&
    (SCENE_LIGHTING_MOOD_IDS as readonly string[]).includes(value.trim())
  );
}

export function resolveSceneLightingMoodInput(value: unknown): SceneLightingMood {
  if (isValidSceneLightingMood(value)) return value.trim() as SceneLightingMood;
  return 'auto';
}

export interface MoodSceneLike {
  mediaType?: string | null;
  lightingMood?: SceneLightingMood | string | null;
  cleanTitle?: string | null;
  matchedExcerpt?: string | null;
  imagePrompt?: string | null;
  motionSpec?: { template?: string | null } | null;
  fit_strategy?: string | null;
  is_brand?: boolean | null;
}

export function isSceneExemptFromVisualMood(scene?: MoodSceneLike | null): boolean {
  if (!scene) return false;
  if (scene.is_brand) return true;
  const fit = String(scene.fit_strategy || '').trim().toLowerCase();
  if (fit === 'brand_intro' || fit === 'brand_outro') return true;
  const mt = String(scene.mediaType || '').trim().toLowerCase();
  if (mt === 'motion_graphic' || mt === 'custom_html') return true;
  const tpl = String(scene.motionSpec?.template || '').trim().toLowerCase();
  if (tpl === 'custom_html' || tpl === 'brand_intro' || tpl === 'brand_outro') {
    return true;
  }
  return false;
}

// High-precision 0-LLM keyword regexes (Turkish + English) for rare emotional inflection scenes
const DIVINE_GLOW_RE =
  /(?:\bvahiy\b|\bmelek(?:ler|i|in)?\b|\bgökten\s+emir\b|\bgök(?:ler)?\s+yarıldı\b|\bilahi\s+(?:ışık|nur|emir|ses)\b|\bmucize(?:vi)?\b|\bkutsal\s+ışık\b|\bpeygamber(?:e|in)?\s+(?:gelen|inen)\b|\bdivine\s+(?:light|command|voice|glow)\b|\bheavenly\s+light\b|\barchangel\b|\bangelic\b|\brevelation\b|\bcelestial\s+ray)/i;

const TRAGIC_DIM_RE =
  /(?:\bkurban\s+(?:ed|edil|sunu|tören|ayin|bıçağ|ateş|çocuk|insan)\w*|\bçocuk\s+kurban|\byas\s+(?:tut|içinde|günü)\w*|\bkatliam\b|\bsoykırım\b|\bidam\b|\bağır\s+bedel\b|\bacı\s+karar\b|\bölüm\s+sessizliği\b|\byıkım\s+ve\s+kayıp\b|\bchild\s+sacrifice\b|\bhuman\s+sacrifice\b|\bsacrificial\s+altar\b|\btragedy\b|\bmourning\b|\bslaughter\b|\bexecution\b)/i;

const DARK_OMINOUS_RE =
  /(?:\blanet(?:li|lenmiş)?\b|\bkaranlık\s+(?:ayin|ritüel|güç|tarikat|dönem|gölge)\w*|\buğursuz\b|\bdehşet(?:e|in)?\b|\byeraltı\s+(?:dünyası|tanrısı|tapınağı)\b|\bşeytani\b|\bkanlı\s+ayin\b|\bgölge\s+komplo\b|\bominous\b|\bdark\s+ritual\b|\bcursed\b|\bunderworld\b|\bblood\s+ritual\b|\babysmal\b|\bdread\b)/i;

const SEPIA_MEMORY_RE =
  /(?:\bgeçmişe\s+dönüş\b|\beski\s+(?:anı|hatıra|arşiv\s+kaydı|fotoğraf\s+arşivi)\w*|\bçocukluk\s+anısı\b|\bnostaljik\s+(?:anı|hatıra)\b|\bflashback\b|\bsepia\s+memory\b|\bnostalgic\s+memory\b|\barchival\s+memory\b)/i;

/**
 * 0-LLM auto detector for rare emotional lighting inflection scenes.
 * Always returns 'none' for motion_graphic/custom_html/brand clips and for ordinary informative scenes.
 */
export function classifyAutoSceneLightingMood(
  scene?: MoodSceneLike | null
): ResolvedSceneLightingMood {
  if (!scene || isSceneExemptFromVisualMood(scene)) return 'none';
  const haystack = [scene.cleanTitle, scene.matchedExcerpt, scene.imagePrompt]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ')
    .slice(0, 1400);
  if (!haystack) return 'none';

  // Priority: divine revelation > tragic sacrifice > dark ominous > sepia memory
  if (DIVINE_GLOW_RE.test(haystack)) return 'divine_glow';
  if (TRAGIC_DIM_RE.test(haystack)) return 'tragic_dim';
  if (DARK_OMINOUS_RE.test(haystack)) return 'dark_ominous';
  if (SEPIA_MEMORY_RE.test(haystack)) return 'sepia_memory';
  return 'none';
}

export interface ResolvedVisualMoodGrade {
  exempt: boolean;
  visualMoodPreset: VisualMoodPreset;
  requestedLightingMood: SceneLightingMood;
  effectiveLightingMood: ResolvedSceneLightingMood;
  /** FFmpeg eq parameters (identical math mirrored in render-engine/render_v2.py) */
  eqBrightness: number;
  eqContrast: number;
  eqSaturation: number;
  eqGamma: number;
  /** CSS filter string for 1:1 Step2Timeline preview */
  mediaFilterCss: string;
  /** Optional split-tone / matte / slate / sepia tint overlay CSS background (soft-light/screen) */
  tintOverlayCss: string | null;
  tintBlendMode?: 'soft-light' | 'screen' | 'lighten';
  /** Optional dark vignette/shadow overlay CSS background */
  vignetteOverlayCss: string | null;
  /** Optional warm upper-center glow overlay CSS background */
  glowOverlayCss: string | null;
  /** Active grading exists? */
  isActive: boolean;
}

export function resolveEffectiveSceneMoodGrade(
  rawProjectPreset: VisualMoodPreset | string | undefined | null,
  scene?: MoodSceneLike | null
): ResolvedVisualMoodGrade {
  const visualMoodPreset = resolveVisualMoodPreset(rawProjectPreset);
  const requestedLightingMood = resolveSceneLightingMoodInput(scene?.lightingMood);

  if (isSceneExemptFromVisualMood(scene)) {
    return {
      exempt: true,
      visualMoodPreset,
      requestedLightingMood,
      effectiveLightingMood: 'none',
      eqBrightness: 0,
      eqContrast: 1,
      eqSaturation: 1,
      eqGamma: 1,
      mediaFilterCss: 'none',
      tintOverlayCss: null,
      vignetteOverlayCss: null,
      glowOverlayCss: null,
      isActive: false,
    };
  }

  const effectiveLightingMood: ResolvedSceneLightingMood =
    requestedLightingMood === 'auto'
      ? classifyAutoSceneLightingMood(scene)
      : requestedLightingMood;

  let eqBrightness = 0;
  let eqContrast = 1.0;
  let eqSaturation = 1.0;
  let eqGamma = 1.0;
  let vignetteStrength = 0; // 0..1
  let topShadowStrength = 0; // 0..1
  let sepiaCssAmount = 0; // 0..1
  let divineGlow = 0; // 0..1
  let tintOverlayCss: string | null = null;
  let tintBlendMode: 'soft-light' | 'screen' | 'lighten' | undefined;
  let warmAmberGlow = false;

  // 1) Project-level 6 broadcast-calibrated Color Grading presets (midtones & faces NEVER crushed)
  if (visualMoodPreset === 'warm_amber') {
    eqBrightness += 0.012;
    eqContrast += 0.035;
    eqSaturation += 0.05;
    vignetteStrength = Math.max(vignetteStrength, 0.18);
    sepiaCssAmount = Math.max(sepiaCssAmount, 0.11);
    warmAmberGlow = true;
    tintOverlayCss =
      'linear-gradient(180deg, rgba(242,190,98,0.10) 0%, rgba(154,96,36,0.06) 100%)';
    tintBlendMode = 'soft-light';
  } else if (visualMoodPreset === 'cinema_teal_amber') {
    eqBrightness += 0.018;
    eqContrast += 0.045;
    eqSaturation += 0.04;
    eqGamma = 1.02;
    vignetteStrength = Math.max(vignetteStrength, 0.14);
    tintOverlayCss =
      'linear-gradient(180deg, rgba(245,186,104,0.11) 0%, rgba(18,96,118,0.10) 100%)';
    tintBlendMode = 'soft-light';
  } else if (visualMoodPreset === 'editorial_matte') {
    eqBrightness += 0.01;
    eqContrast -= 0.035;
    eqSaturation -= 0.115;
    vignetteStrength = Math.max(vignetteStrength, 0.14);
    sepiaCssAmount = Math.max(sepiaCssAmount, 0.05);
    tintOverlayCss = 'rgba(34,32,28,0.10)';
    tintBlendMode = 'lighten';
  } else if (visualMoodPreset === 'nordic_slate') {
    eqBrightness += 0.02;
    eqContrast += 0.04;
    eqSaturation -= 0.09;
    eqGamma = 1.02;
    vignetteStrength = Math.max(vignetteStrength, 0.12);
    tintOverlayCss =
      'linear-gradient(180deg, rgba(164,196,226,0.09) 0%, rgba(84,116,148,0.10) 100%)';
    tintBlendMode = 'soft-light';
  } else if (visualMoodPreset === 'cinematic_dim') {
    // Gentle outer edge vignette + lifted midtone gamma (1.04) so faces & night/torch scenes stay clear
    eqBrightness += 0.004;
    eqContrast += 0.035;
    eqSaturation -= 0.055;
    eqGamma = 1.04;
    vignetteStrength = Math.max(vignetteStrength, 0.15);
  }

  // 2) Per-scene emotional lighting refinement (optional; scene-only dark_ominous & sepia_memory)
  if (effectiveLightingMood === 'tragic_dim') {
    eqBrightness -= 0.055;
    eqContrast += 0.045;
    eqSaturation -= 0.14;
    vignetteStrength = Math.max(vignetteStrength, 0.5);
    topShadowStrength = Math.max(topShadowStrength, 0.32);
  } else if (effectiveLightingMood === 'dark_ominous') {
    eqBrightness -= 0.08;
    eqContrast += 0.07;
    eqSaturation -= 0.18;
    vignetteStrength = Math.max(vignetteStrength, 0.62);
    topShadowStrength = Math.max(topShadowStrength, 0.4);
  } else if (effectiveLightingMood === 'divine_glow') {
    eqBrightness += 0.038;
    eqContrast += 0.035;
    eqSaturation += 0.05;
    // Keep divine glow radiant even on dim projects
    eqBrightness = Math.max(eqBrightness, -0.015);
    vignetteStrength = Math.min(vignetteStrength, 0.22);
    topShadowStrength = 0;
    divineGlow = 1.0;
  } else if (effectiveLightingMood === 'sepia_memory') {
    eqBrightness += 0.008;
    eqContrast -= 0.03;
    eqSaturation = Math.min(eqSaturation, 0.62);
    sepiaCssAmount = Math.max(sepiaCssAmount, 0.54);
    vignetteStrength = Math.max(vignetteStrength, 0.34);
    tintOverlayCss =
      'radial-gradient(ellipse 85% 75% at 50% 45%, rgba(214,168,104,0.11) 0%, rgba(112,74,36,0.08) 100%)';
    tintBlendMode = 'soft-light';
  }

  // Clamp to broadcast-safe ranges so highlights never clip and midtones/faces never crush
  eqBrightness = Math.round(Math.max(-0.16, Math.min(0.12, eqBrightness)) * 1000) / 1000;
  eqContrast = Math.round(Math.max(0.86, Math.min(1.22, eqContrast)) * 1000) / 1000;
  eqSaturation = Math.round(Math.max(0.54, Math.min(1.22, eqSaturation)) * 1000) / 1000;
  eqGamma = Math.round(Math.max(0.92, Math.min(1.12, eqGamma)) * 1000) / 1000;

  const cssBrightness =
    Math.round((1 + eqBrightness * 1.35 + (eqGamma - 1) * 0.45) * 1000) / 1000;
  const filterParts: string[] = [];
  if (Math.abs(cssBrightness - 1) > 0.005) filterParts.push(`brightness(${cssBrightness})`);
  if (Math.abs(eqContrast - 1) > 0.005) filterParts.push(`contrast(${eqContrast})`);
  if (Math.abs(eqSaturation - 1) > 0.005) filterParts.push(`saturate(${eqSaturation})`);
  if (sepiaCssAmount > 0.005) filterParts.push(`sepia(${sepiaCssAmount.toFixed(3)})`);

  const vignetteLayers: string[] = [];
  if (topShadowStrength > 0) {
    vignetteLayers.push(
      `linear-gradient(180deg, rgba(4,6,12,${topShadowStrength.toFixed(2)}) 0%, rgba(4,6,12,${(topShadowStrength * 0.35).toFixed(2)}) 26%, rgba(0,0,0,0) 56%)`
    );
  }
  if (vignetteStrength > 0) {
    vignetteLayers.push(
      `radial-gradient(ellipse 82% 78% at 50% 50%, rgba(0,0,0,0) 48%, rgba(3,5,10,${(vignetteStrength * 0.42).toFixed(2)}) 78%, rgba(2,4,8,${vignetteStrength.toFixed(2)}) 100%)`
    );
  }

  const glowOverlayCss =
    divineGlow > 0
      ? 'radial-gradient(ellipse 68% 48% at 50% 0%, rgba(255,228,162,0.30) 0%, rgba(255,212,126,0.12) 42%, rgba(255,196,100,0.0) 76%)'
      : warmAmberGlow
        ? 'radial-gradient(ellipse 85% 65% at 50% 20%, rgba(242,188,104,0.08) 0%, rgba(0,0,0,0) 72%)'
        : null;

  const isActive =
    filterParts.length > 0 ||
    vignetteLayers.length > 0 ||
    Boolean(glowOverlayCss) ||
    Boolean(tintOverlayCss);

  return {
    exempt: false,
    visualMoodPreset,
    requestedLightingMood,
    effectiveLightingMood,
    eqBrightness,
    eqContrast,
    eqSaturation,
    eqGamma,
    mediaFilterCss: filterParts.length > 0 ? filterParts.join(' ') : 'none',
    tintOverlayCss,
    tintBlendMode,
    vignetteOverlayCss: vignetteLayers.length > 0 ? vignetteLayers.join(', ') : null,
    glowOverlayCss,
    isActive,
  };
}
