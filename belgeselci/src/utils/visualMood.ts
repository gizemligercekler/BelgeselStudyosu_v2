/**
 * v4.9.6: Proje Geneli Görsel Ruh Hali (Visual Mood Preset) + Sahne Bazlı Duygu Işığı (`lightingMood`).
 *
 * 0-LLM, %100 deterministik, proje-izole (varsayılan: 'neutral' — eski projeler bozulmaz).
 * Step2Timeline canlı 16:9 önizleme CSS katmanı ile render-engine/render_v2.py FFmpeg
 * video zinciri (`eq` + `colorbalance` + `vignette`) birebir 1:1 senkronize çalışır.
 *
 * KIRMIZI ÇİZGİ: `motion_graphic` ve `custom_html` sahneleri ile `brand_intro` ASLA
 * karartılmaz / parlatılmaz (metin okunabilirliği %100 korunur).
 */

export type VisualMoodPreset =
  | 'neutral'
  | 'cinematic_dim'
  | 'dark_ominous'
  | 'bright_archive';

export type SceneLightingMood =
  | 'auto'
  | 'none'
  | 'tragic_dim'
  | 'dark_ominous'
  | 'divine_glow';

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
  'cinematic_dim',
  'dark_ominous',
  'bright_archive',
] as const;

export const VISUAL_MOOD_PRESETS: Record<VisualMoodPreset, VisualMoodPresetMeta> = {
  neutral: {
    id: 'neutral',
    labelTr: 'Nötr Belgesel',
    shortLabelTr: 'Nötr',
    hintTr: 'Doğal pozlama ve orijinal renk dengesi (varsayılan)',
    swatchHex: '#94A3B8',
  },
  cinematic_dim: {
    id: 'cinematic_dim',
    labelTr: 'Sinematik Loş',
    shortLabelTr: 'Sinematik Loş',
    hintTr: 'Hafif koyu pozlama ve yumuşak sinematik kenar vignette',
    swatchHex: '#64748B',
  },
  dark_ominous: {
    id: 'dark_ominous',
    labelTr: 'Kasvetli / Karanlık',
    shortLabelTr: 'Kasvetli',
    hintTr: 'Mitoloji, gizem ve gerilim için derin gölge ve belirgin karartma',
    swatchHex: '#334155',
  },
  bright_archive: {
    id: 'bright_archive',
    labelTr: 'Aydınlık / Sıcak Arşiv',
    shortLabelTr: 'Sıcak Arşiv',
    hintTr: 'Ferah, sıcak ve berrak belgesel tonu',
    swatchHex: '#D99B26',
  },
};

export const SCENE_LIGHTING_MOOD_IDS: readonly SceneLightingMood[] = [
  'auto',
  'none',
  'tragic_dim',
  'dark_ominous',
  'divine_glow',
] as const;

export const SCENE_LIGHTING_MOODS: Record<SceneLightingMood, SceneLightingMoodMeta> = {
  auto: {
    id: 'auto',
    labelTr: 'Işık: Oto (0-LLM)',
    shortLabelTr: 'Işık: Oto',
    hintTr: 'Yalnızca belirgin trajedi/kurban, karanlık veya vahiy sahnelerinde otomatik devreye girer',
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
    hintTr: 'Gizem, korku ve gerilim sahneleri için derin gölge ve vignette',
  },
  divine_glow: {
    id: 'divine_glow',
    labelTr: 'Işık: İlahi / Umut Parıltısı',
    shortLabelTr: 'İlahi Işık',
    hintTr: 'Vahiy, gökten emir, melek ve umut anları için üst-merkez sıcak ışık hüzmesi',
  },
};

export function isValidVisualMoodPreset(value: unknown): value is VisualMoodPreset {
  return (
    typeof value === 'string' &&
    (VISUAL_MOOD_PRESET_IDS as readonly string[]).includes(value.trim())
  );
}

export function resolveVisualMoodPreset(value: unknown): VisualMoodPreset {
  if (isValidVisualMoodPreset(value)) return value.trim() as VisualMoodPreset;
  return DEFAULT_VISUAL_MOOD_PRESET;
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
}

export function isSceneExemptFromVisualMood(scene?: MoodSceneLike | null): boolean {
  if (!scene) return false;
  const mt = String(scene.mediaType || '').trim().toLowerCase();
  if (mt === 'motion_graphic' || mt === 'custom_html') return true;
  if (scene.motionSpec?.template && String(scene.motionSpec.template).trim().toLowerCase() === 'custom_html') {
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

/**
 * 0-LLM auto detector for rare emotional lighting inflection scenes.
 * Always returns 'none' for motion_graphic/custom_html and for ordinary informative scenes.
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

  // Priority: divine revelation > tragic sacrifice > dark ominous
  if (DIVINE_GLOW_RE.test(haystack)) return 'divine_glow';
  if (TRAGIC_DIM_RE.test(haystack)) return 'tragic_dim';
  if (DARK_OMINOUS_RE.test(haystack)) return 'dark_ominous';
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
  /** CSS filter string for 1:1 Step2Timeline preview */
  mediaFilterCss: string;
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
      mediaFilterCss: 'none',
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
  let vignetteStrength = 0; // 0..1
  let topShadowStrength = 0; // 0..1
  let warmLift = 0; // 0..1
  let divineGlow = 0; // 0..1

  // 1) Project-level atmosphere base
  if (visualMoodPreset === 'cinematic_dim') {
    eqBrightness -= 0.055;
    eqContrast += 0.06;
    eqSaturation -= 0.08;
    vignetteStrength = Math.max(vignetteStrength, 0.34);
  } else if (visualMoodPreset === 'dark_ominous') {
    eqBrightness -= 0.11;
    eqContrast += 0.12;
    eqSaturation -= 0.2;
    vignetteStrength = Math.max(vignetteStrength, 0.56);
    topShadowStrength = Math.max(topShadowStrength, 0.22);
  } else if (visualMoodPreset === 'bright_archive') {
    eqBrightness += 0.045;
    eqContrast += 0.03;
    eqSaturation += 0.06;
    warmLift = Math.max(warmLift, 0.35);
  }

  // 2) Per-scene emotional lighting refinement
  if (effectiveLightingMood === 'tragic_dim') {
    eqBrightness -= 0.07;
    eqContrast += 0.05;
    eqSaturation -= 0.14;
    vignetteStrength = Math.max(vignetteStrength, 0.54);
    topShadowStrength = Math.max(topShadowStrength, 0.36);
  } else if (effectiveLightingMood === 'dark_ominous') {
    eqBrightness -= 0.095;
    eqContrast += 0.08;
    eqSaturation -= 0.18;
    vignetteStrength = Math.max(vignetteStrength, 0.68);
    topShadowStrength = Math.max(topShadowStrength, 0.44);
  } else if (effectiveLightingMood === 'divine_glow') {
    eqBrightness += 0.04;
    eqContrast += 0.04;
    eqSaturation += 0.05;
    // Keep divine glow radiant even on dim/dark projects
    eqBrightness = Math.max(eqBrightness, -0.02);
    vignetteStrength = Math.min(vignetteStrength, 0.24);
    topShadowStrength = 0;
    divineGlow = 1.0;
  }

  // Clamp to broadcast-safe ranges so highlights never clip or crush to pure black
  eqBrightness = Math.round(Math.max(-0.22, Math.min(0.12, eqBrightness)) * 1000) / 1000;
  eqContrast = Math.round(Math.max(0.85, Math.min(1.24, eqContrast)) * 1000) / 1000;
  eqSaturation = Math.round(Math.max(0.58, Math.min(1.22, eqSaturation)) * 1000) / 1000;

  const cssBrightness = Math.round((1 + eqBrightness * 1.45) * 1000) / 1000;
  const filterParts: string[] = [];
  if (Math.abs(cssBrightness - 1) > 0.005) filterParts.push(`brightness(${cssBrightness})`);
  if (Math.abs(eqContrast - 1) > 0.005) filterParts.push(`contrast(${eqContrast})`);
  if (Math.abs(eqSaturation - 1) > 0.005) filterParts.push(`saturate(${eqSaturation})`);
  if (warmLift > 0) filterParts.push(`sepia(${(warmLift * 0.18).toFixed(3)})`);

  const vignetteLayers: string[] = [];
  if (topShadowStrength > 0) {
    vignetteLayers.push(
      `linear-gradient(180deg, rgba(4,6,12,${topShadowStrength.toFixed(2)}) 0%, rgba(4,6,12,${(topShadowStrength * 0.35).toFixed(2)}) 26%, rgba(0,0,0,0) 56%)`
    );
  }
  if (vignetteStrength > 0) {
    vignetteLayers.push(
      `radial-gradient(ellipse 80% 76% at 50% 50%, rgba(0,0,0,0) 44%, rgba(3,5,10,${(vignetteStrength * 0.45).toFixed(2)}) 76%, rgba(2,4,8,${vignetteStrength.toFixed(2)}) 100%)`
    );
  }

  const glowOverlayCss =
    divineGlow > 0
      ? 'radial-gradient(ellipse 68% 48% at 50% 0%, rgba(255,228,162,0.30) 0%, rgba(255,212,126,0.12) 42%, rgba(255,196,100,0.0) 76%)'
      : warmLift > 0
        ? 'radial-gradient(ellipse 85% 65% at 50% 20%, rgba(255,222,164,0.09) 0%, rgba(0,0,0,0) 72%)'
        : null;

  const isActive =
    filterParts.length > 0 || vignetteLayers.length > 0 || Boolean(glowOverlayCss);

  return {
    exempt: false,
    visualMoodPreset,
    requestedLightingMood,
    effectiveLightingMood,
    eqBrightness,
    eqContrast,
    eqSaturation,
    mediaFilterCss: filterParts.length > 0 ? filterParts.join(' ') : 'none',
    vignetteOverlayCss: vignetteLayers.length > 0 ? vignetteLayers.join(', ') : null,
    glowOverlayCss,
    isActive,
  };
}
