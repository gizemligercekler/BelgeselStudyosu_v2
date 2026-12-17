/**
 * Belgesel Stüdyosu v5.0.0 — 0-LLM Olasılıksal Ön-Plan Risk Motoru (`preFlightPlanScorer.ts`)
 *
 * Sahne planlaması (Pass 1/2/3) tamamlanır tamamlanmaz, tek bir görsel veya video üretmeden
 * ÖNCE her sahne için 5 boyutta deterministik 0-LLM hata olasılığı skoru (`0.00–1.00`) hesaplar
 * ve yüksek riskli sahne planlarını otomatik normalize eder:
 *   1. `flashCutRisk`       : `< 2.5s` mikro flaş sahneleri komşusuyla birleştirir veya >= 2.5s yapar
 *   2. `aiTextGibberishRisk`: AI promptunda bozuk yazı doğuran ifadeleri temizler + no-text kilidi ekler
 *   3. `stockMismatchRisk`  : Stok eşleşme olasılığı `< 0.78` olan özgün mekan/dönem sahnesini doğrudan `ai_image` yapar
 *   4. `pacingMonotonyRisk` : Arka arkaya `4+` aynı durağan kamera hareketi/görsel tipini çeşitlendirir
 *   5. `audioVisualSfxRisk` : Planlama çıktısındaki `atmosphereTag`/`atmosphereFx` ve `sfx` uyumunu atomik hizalar
 *
 * %100 Evrensel · 0 LLM Çağrısı · Deterministik · Geriye Uyumlu
 */

import {
  autoSyncSingleSceneSfx,
  detectSceneSfxVisualMismatch,
  inferPhysicalConceptFromSfxName,
} from '../src/utils/sfxMatcher.ts';
import {
  applyPlannedEffectsToScene,
  normalizePlannedVisualFxList,
} from '../src/utils/plannedEffects.ts';
import { sanitizeSceneTurkishTextFields } from './turkishProperNounSanitizer.ts';

export const PREFLIGHT_MIN_SCENE_DURATION_SEC = 2.5;
export const PREFLIGHT_STOCK_CONFIDENCE_THRESHOLD = 0.78;
export const PREFLIGHT_MONOTONY_STREAK_THRESHOLD = 4;
export const PREFLIGHT_NO_TEXT_LOCK_SUFFIX = 'strictly no text, no letters, no watermark';

export const RETENTION_CAMERA_MOTIONS = [
  'zoom_breathe',
  'orbit_drift',
  'pan_left',
  'pan_right',
  'zoom_in',
  'zoom_out',
  'pan_zoom_diag',
] as const;

export interface PreFlightSceneInput {
  id?: string;
  orderNumber?: number;
  title?: string;
  cleanTitle?: string;
  era?: string;
  startSegIdx?: number;
  endSegIdx?: number;
  startSec?: number;
  endSec?: number;
  durationSec?: number;
  transcriptSnippet?: string;
  matchedExcerpt?: string;
  imagePrompt?: string;
  visualPrompt?: string;
  visualDescription?: string;
  mediaType?: string;
  cameraMotion?: string;
  stockQueries?: string[];
  atmosphereTag?: string;
  atmosphereFx?: string;
  atmosphereFxOverride?: string;
  atmosphereFxLayers?: string[];
  effectsConfidence?: 'high' | 'medium' | 'low';
  plannedVisualFx?: string[];
  plannedSfx?: string[];
  sfx?: string;
  muteAutoSfx?: boolean;
  sfxLocked?: boolean;
  customSfx?: {
    path?: string;
    label?: string;
    volumeDb?: number;
  } | null;
  extraSfx?: Array<{
    path?: string;
    label?: string;
    volumeDb?: number;
  }>;
  sfxVolumeDb?: number | null;
  motionSpec?: {
    template?: string;
    renderedPath?: string;
    customHtmlPath?: string;
    inlineHtml?: string;
    data?: Record<string, unknown>;
  };
  isFallbackSplit?: boolean;
  warningNote?: string;
  [key: string]: unknown;
}

export interface PreFlightRiskBreakdown {
  flashCutRisk: number;
  aiTextGibberishRisk: number;
  stockMismatchRisk: number;
  pacingMonotonyRisk: number;
  audioVisualSfxRisk: number;
  overallRisk: number;
  estimatedStockMatchProb: number;
}

export interface PreFlightNormalizationAction {
  sceneIndex: number;
  orderNumber: number;
  dimension:
    | 'flashCutRisk'
    | 'aiTextGibberishRisk'
    | 'stockMismatchRisk'
    | 'pacingMonotonyRisk'
    | 'audioVisualSfxRisk';
  riskBefore: number;
  detailTr: string;
}

export interface PreFlightSceneScoreEntry {
  sceneIndex: number;
  orderNumber: number;
  title: string;
  risks: PreFlightRiskBreakdown;
  normalized: boolean;
  actions: string[];
}

export interface PreFlightPlanSummary {
  totalInputScenes: number;
  totalOutputScenes: number;
  mergedFlashCuts: number;
  scrubbedAiTextPrompts: number;
  reroutedStockToAiImage: number;
  diversifiedCameraMotions: number;
  alignedAudioVisualSfx: number;
  averageRiskBefore: number;
  summaryTr: string;
}

export interface PreFlightPlanOptions {
  minSceneDurationSec?: number;
  stockConfidenceThreshold?: number;
  monotonyStreakThreshold?: number;
  projectContext?: string;
  /** v5.2.0: sfx-library/ içi doğrulanabilir göreli SFX yolları */
  availableSfxRelPaths?: ReadonlyArray<string>;
  /** v5.2.0: sfx-library/user_sfx_defaults.json haritası */
  userDefaults?: Record<string, number> | null;
  /** v5.2.0: varsayılan true — planlanmamış hiçbir sahneye kelime tahmininden otomatik SFX/VFX atamaz */
  strictPlannedOnly?: boolean;
}

export interface PreFlightPlanResult<T extends PreFlightSceneInput> {
  scenes: T[];
  sceneScores: PreFlightSceneScoreEntry[];
  actions: PreFlightNormalizationAction[];
  summary: PreFlightPlanSummary;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return round2(Math.max(0, Math.min(1, n)));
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
    .replace(/\s+/g, ' ')
    .trim();
}

function getSceneDuration(sc: PreFlightSceneInput): number {
  if (typeof sc.durationSec === 'number' && Number.isFinite(sc.durationSec) && sc.durationSec >= 0) {
    return sc.durationSec;
  }
  if (
    typeof sc.startSec === 'number' &&
    typeof sc.endSec === 'number' &&
    Number.isFinite(sc.startSec) &&
    Number.isFinite(sc.endSec) &&
    sc.endSec > sc.startSec
  ) {
    return sc.endSec - sc.startSec;
  }
  return 8.0;
}

// ---------------------------------------------------------------------------
// 1. AI Text Gibberish Risk Detector & Scrubber
// ---------------------------------------------------------------------------

const RISKY_AI_TEXT_PHRASE_PATTERNS: ReadonlyArray<{
  re: RegExp;
  replacement: string;
  weight: number;
}> = [
  {
    re: /\b(?:ancient\s+)?parchment\s+with\s+(?:readable\s+)?(?:words|text|writing|letters|script|calligraphy)\b/gi,
    replacement: 'weathered blank ancient parchment surface',
    weight: 0.92,
  },
  {
    re: /\b(?:scroll|manuscript|book\s+page|stone\s+tablet|clay\s+tablet)\s+with\s+(?:readable\s+)?(?:words|text|writing|letters|inscriptions?)\b/gi,
    replacement: 'weathered ancient artifact surface viewed from a distance',
    weight: 0.88,
  },
  {
    re: /\bclose[-\s]?up\s+(?:of\s+)?(?:readable\s+)?(?:arabic|hebrew|latin|greek|cuneiform|ancient)?\s*(?:text|words|letters|writing|inscription|script)\b/gi,
    replacement: 'distant atmospheric view of ancient carved stone texture',
    weight: 0.94,
  },
  {
    re: /\b(?:text|sign|signpost|banner|plaque|poster|headline|caption)\s+(?:saying|reading|with\s+words|that\s+says)\s*(?:["'“”][^"'“”]{0,80}["'“”])?/gi,
    replacement: '',
    weight: 0.95,
  },
  {
    re: /\binscription\s+text\b/gi,
    replacement: 'weathered carved stone pattern',
    weight: 0.88,
  },
  {
    re: /\b(?:readable\s+(?:words|text|letters|writing|script|inscriptions?)|legible\s+(?:words|text|letters))\b/gi,
    replacement: 'subtle abstract weathered texture',
    weight: 0.92,
  },
  {
    re: /\b(?:museum\s+plaque|archival\s+record|newspaper\s+headline|book\s+cover\s+title|title\s+text|labeled\s+diagram|with\s+labels?|diagram\s+label(?:s)?|label(?:s|ed)?)\b/gi,
    replacement: '',
    weight: 0.82,
  },
  {
    re: /\b(?:üzerinde\s+[^,.;]{1,40}\s+yazan|okunabilir\s+(?:yaz[ıi]|harf|metin)|yaz[ıi]l[ıi]\s+(?:tabela|levha|pankart|kitabe|afiş))\b/giu,
    replacement: '',
    weight: 0.9,
  },
];

const HAS_NO_TEXT_LOCK_RE = /\bstrictly\s+no\s+text\b|\bno\s+text\s*,\s*no\s+letters\b/i;

export function assessAndScrubAiTextPrompt(promptRaw: string): {
  risk: number;
  cleanedPrompt: string;
  changed: boolean;
  matchedTerms: string[];
} {
  const original = String(promptRaw || '').trim();
  if (!original) {
    return { risk: 0, cleanedPrompt: original, changed: false, matchedTerms: [] };
  }

  let risk = 0;
  let cleaned = original;
  const matchedTerms: string[] = [];

  for (const rule of RISKY_AI_TEXT_PHRASE_PATTERNS) {
    const m = cleaned.match(rule.re);
    if (m && m.length > 0) {
      risk = Math.max(risk, rule.weight);
      matchedTerms.push(m[0]);
      cleaned = cleaned.replace(rule.re, rule.replacement);
    }
  }

  const hasLock = HAS_NO_TEXT_LOCK_RE.test(cleaned);
  if (!hasLock) {
    risk = Math.max(risk, 0.45);
  }

  // Clean dangling punctuation / double commas / double spaces
  cleaned = cleaned
    .replace(/\s*,\s*,+/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;.-]+/, '')
    .replace(/[\s,;]+$/, '')
    .trim();

  if (!HAS_NO_TEXT_LOCK_RE.test(cleaned)) {
    cleaned = cleaned
      ? `${cleaned}, ${PREFLIGHT_NO_TEXT_LOCK_SUFFIX}`
      : PREFLIGHT_NO_TEXT_LOCK_SUFFIX;
  }

  return {
    risk: clamp01(risk),
    cleanedPrompt: cleaned,
    changed: cleaned !== original,
    matchedTerms,
  };
}

// ---------------------------------------------------------------------------
// 2. Stock Match Probability Estimator (Universal, 0-LLM)
// ---------------------------------------------------------------------------

// Bespoke / unique historical, mythological, archaeological, or specific named settings
// where generic Pexels/Pixabay stock clips have very low match probability (< 0.78).
const BESPOKE_UNIQUE_SETTING_PATTERNS: ReadonlyArray<{ re: RegExp; penalty: number; reason: string }> = [
  {
    re: /\b(?:bohemian\s+grove|dev\s+baykus|giant\s+(?:concrete\s+)?owl\s+statue|12\s*m(?:etre)?\s*baykus)\b/,
    penalty: 0.55,
    reason: 'Özgün ikonografik anıt/mekan',
  },
  {
    re: /\b(?:baal|ashera|asera|moloch|molek|el\s+tanri|ugarit|kenan\s+(?:tapinak|sunak|rahip|kral|toren)|fenike\s+(?:tapinak|sunak|kral)|gobeklitepe|karahantepe|t[-\s]?sutun|t[-\s]?shaped\s+pillar)\b/,
    penalty: 0.42,
    reason: 'Özgün antik medeniyet/arkeoloji mekanı',
  },
  {
    re: /\b(?:peygamber|vahiy|mucize|kurban\s+sunag|kissa|hazreti\s+[a-z]+|hz\.\s*[a-z]+|prophet\s+silhouette|divine\s+revelation|sacred\s+altar\s+ritual)\b/,
    penalty: 0.45,
    reason: 'Özel dini/tarihi sembolik sahne',
  },
  {
    re: /\b(?:civi\s+yazili\s+kil\s+tablet|ugaritce|paleo[-\s]?ibranice|cuneiform\s+clay\s+tablet|ancient\s+semitic\s+tablet|babil\s+ziggurat|sumer\s+ziggurat|hitit\s+tapinag|antik\s+kurban\s+toreni)\b/,
    penalty: 0.4,
    reason: 'Özgün epigrafi veya antik mimari detay',
  },
  {
    re: /\b(?:m\.?\s*o\.?\s*\d{3,5}|\d{3,5}\s*bce?|tunc\s+cagi|neolitik|kalkolitik|demir\s+cagi|bronze\s+age|neolithic|ancient\s+canaan|ancient\s+mesopotamia)\b/,
    penalty: 0.24,
    reason: 'Antik dönem özgünlüğü',
  },
  {
    re: /\b(?:ritual|ayin|tapinak\s+ici|temple\s+interior|altar\s+sacrifice|priests?\s+performing|ancient\s+throne\s+room|mythological|mitolojik|tanri\s+heykeli|idol\s+statue)\b/,
    penalty: 0.3,
    reason: 'Özgün ritüel/mitolojik sahne',
  },
];

// Generic B-roll environments where Pexels/Pixabay stock usually matches cleanly (>= 0.80)
const GENERIC_STOCK_FRIENDLY_RE =
  /\b(?:desert\s+dunes|ocean\s+waves|aerial\s+mountains|forest\s+mist|night\s+sky\s+stars|storm\s+clouds|sunset\s+horizon|flowing\s+river|mediterranean\s+coast|city\s+skyline|modern\s+library|museum\s+hall|rain\s+falling|camp\s*fire\s+flames|col\s+kumullari|deniz\s+dalgalari|gece\s+gokyuzu|firtina\s+bulutlari)\b/;

export function estimateStockMatchProbability(
  scene: PreFlightSceneInput,
  _projectContext = ''
): { matchProb: number; stockMismatchRisk: number; reason: string } {
  const mt = String(scene.mediaType || 'ai_image').trim().toLowerCase();
  if (mt !== 'stock_image' && mt !== 'stock_video') {
    return { matchProb: 1.0, stockMismatchRisk: 0, reason: 'Stok medya değil' };
  }

  // Evaluate ONLY the scene's own visual/editorial fields so a project-wide title (e.g. "Baal")
  // never penalizes a clean generic nature B-Roll scene (e.g. Mediterranean ocean waves).
  const hay = foldAscii(
    [
      scene.title,
      scene.cleanTitle,
      scene.era,
      scene.imagePrompt,
      scene.visualPrompt,
      scene.visualDescription,
      scene.transcriptSnippet,
      scene.matchedExcerpt,
      Array.isArray(scene.stockQueries) ? scene.stockQueries.join(' ') : '',
    ]
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .join(' ')
  );

  let prob = 0.86;
  const reasons: string[] = [];

  for (const rule of BESPOKE_UNIQUE_SETTING_PATTERNS) {
    if (rule.re.test(hay)) {
      prob -= rule.penalty;
      reasons.push(rule.reason);
    }
  }

  // If the scene explicitly targets pure generic nature/landscape B-roll (without bespoke ritual/monument tokens)
  if (GENERIC_STOCK_FRIENDLY_RE.test(hay) && reasons.length === 0) {
    prob = Math.min(0.95, prob + 0.08);
  }

  // Missing or overly specific stock queries also lower stock match probability
  const queries = Array.isArray(scene.stockQueries)
    ? scene.stockQueries.filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
    : [];
  if (queries.length === 0 && reasons.length > 0) {
    prob -= 0.08;
  }

  const matchProb = clamp01(prob);
  const stockMismatchRisk = clamp01(1 - matchProb);
  return {
    matchProb,
    stockMismatchRisk,
    reason: reasons[0] || 'Genel B-Roll uyumu',
  };
}

// ---------------------------------------------------------------------------
// 3. Main 0-LLM Probabilistic Pre-Flight Plan Scorer & Normalizer
// ---------------------------------------------------------------------------

function isStaticVisualType(sc: PreFlightSceneInput): boolean {
  const mt = String(sc.mediaType || 'ai_image').trim().toLowerCase();
  return mt === 'ai_image' || mt === 'stock_image' || mt === 'stock_photo';
}

export function scoreAndNormalizeScenePlan<T extends PreFlightSceneInput>(
  inputScenes: ReadonlyArray<T>,
  options?: PreFlightPlanOptions
): PreFlightPlanResult<T> {
  const minDur =
    typeof options?.minSceneDurationSec === 'number' && options.minSceneDurationSec > 0
      ? options.minSceneDurationSec
      : PREFLIGHT_MIN_SCENE_DURATION_SEC;
  const stockThreshold =
    typeof options?.stockConfidenceThreshold === 'number' &&
    options.stockConfidenceThreshold > 0 &&
    options.stockConfidenceThreshold <= 1
      ? options.stockConfidenceThreshold
      : PREFLIGHT_STOCK_CONFIDENCE_THRESHOLD;
  const monotonyThreshold =
    typeof options?.monotonyStreakThreshold === 'number' && options.monotonyStreakThreshold >= 2
      ? Math.floor(options.monotonyStreakThreshold)
      : PREFLIGHT_MONOTONY_STREAK_THRESHOLD;
  const projectContext = String(options?.projectContext || '').trim();

  if (!Array.isArray(inputScenes) || inputScenes.length === 0) {
    return {
      scenes: [],
      sceneScores: [],
      actions: [],
      summary: {
        totalInputScenes: 0,
        totalOutputScenes: 0,
        mergedFlashCuts: 0,
        scrubbedAiTextPrompts: 0,
        reroutedStockToAiImage: 0,
        diversifiedCameraMotions: 0,
        alignedAudioVisualSfx: 0,
        averageRiskBefore: 0,
        summaryTr: 'Plan boş olduğu için ön-uçuş risk analizi atlandı.',
      },
    };
  }

  const firstOrderNumber =
    typeof inputScenes[0]?.orderNumber === 'number' && Number.isFinite(inputScenes[0].orderNumber)
      ? inputScenes[0].orderNumber
      : 1;

  const actions: PreFlightNormalizationAction[] = [];
  let mergedFlashCuts = 0;
  let scrubbedAiTextPrompts = 0;
  let reroutedStockToAiImage = 0;
  let diversifiedCameraMotions = 0;
  let alignedAudioVisualSfx = 0;

  // Deep-shallow copy scenes before mutation
  let working: T[] = inputScenes.map((sc) => ({
    ...sc,
    ...(sc.customSfx ? { customSfx: { ...sc.customSfx } } : {}),
    ...(Array.isArray(sc.stockQueries) ? { stockQueries: [...sc.stockQueries] } : {}),
  }));

  // -------------------------------------------------------------------------
  // PASS A: `flashCutRisk` — Eliminate every `< 2.5s` micro flash-cut scene!
  // -------------------------------------------------------------------------
  if (working.length === 1) {
    const dur = getSceneDuration(working[0]);
    if (dur < minDur) {
      const risk = dur < 1.5 ? 1.0 : 0.85;
      const startSec = typeof working[0].startSec === 'number' ? working[0].startSec : 0;
      working[0].durationSec = round2(minDur);
      working[0].endSec = round2(startSec + minDur);
      mergedFlashCuts += 1;
      actions.push({
        sceneIndex: 0,
        orderNumber: working[0].orderNumber ?? firstOrderNumber,
        dimension: 'flashCutRisk',
        riskBefore: risk,
        detailTr: `Tekil mikro sahne (${dur.toFixed(2)}s < ${minDur}s) minimum güvenli süreye (${minDur}s) yükseltildi.`,
      });
    }
  } else {
    const merged: T[] = [];
    for (let i = 0; i < working.length; i++) {
      const sc = working[i];
      const dur = getSceneDuration(sc);
      const ord = sc.orderNumber ?? firstOrderNumber + i;

      if (dur < minDur) {
        const risk = dur < 1.5 ? 1.0 : 0.85;
        if (merged.length > 0) {
          // Merge into previous neighbor cleanly
          const prev = merged[merged.length - 1];
          const prevStart = typeof prev.startSec === 'number' ? prev.startSec : 0;
          const nextEnd =
            typeof sc.endSec === 'number' && Number.isFinite(sc.endSec)
              ? sc.endSec
              : prevStart + getSceneDuration(prev) + dur;
          prev.endSec = round2(nextEnd);
          prev.durationSec = round2(Math.max(minDur, nextEnd - prevStart));
          if (typeof sc.endSegIdx === 'number') {
            prev.endSegIdx = sc.endSegIdx;
          }
          const extraText = String(sc.transcriptSnippet || sc.matchedExcerpt || '').trim();
          if (extraText) {
            const prevText = String(prev.transcriptSnippet || prev.matchedExcerpt || '').trim();
            const joined = prevText ? `${prevText} ${extraText}` : extraText;
            if ('transcriptSnippet' in prev || 'transcriptSnippet' in sc) {
              prev.transcriptSnippet = joined;
            }
            if ('matchedExcerpt' in prev || 'matchedExcerpt' in sc) {
              prev.matchedExcerpt = joined;
            }
          }
          mergedFlashCuts += 1;
          actions.push({
            sceneIndex: merged.length - 1,
            orderNumber: ord,
            dimension: 'flashCutRisk',
            riskBefore: risk,
            detailTr: `Sahne #${ord} (${dur.toFixed(2)}s < ${minDur}s) flaş kesim önleme kalkanıyla önceki sahneyle birleştirildi.`,
          });
          continue;
        } else if (i + 1 < working.length) {
          // Index 0 is a micro flash-cut -> absorb into next neighbor
          const next = working[i + 1];
          const scStart = typeof sc.startSec === 'number' ? sc.startSec : 0;
          const nextEnd =
            typeof next.endSec === 'number' && Number.isFinite(next.endSec)
              ? next.endSec
              : scStart + dur + getSceneDuration(next);
          next.startSec = round2(scStart);
          next.endSec = round2(nextEnd);
          next.durationSec = round2(Math.max(minDur, nextEnd - scStart));
          if (typeof sc.startSegIdx === 'number') {
            next.startSegIdx = sc.startSegIdx;
          }
          const leadText = String(sc.transcriptSnippet || sc.matchedExcerpt || '').trim();
          if (leadText) {
            const nextText = String(next.transcriptSnippet || next.matchedExcerpt || '').trim();
            const joined = nextText ? `${leadText} ${nextText}` : leadText;
            if ('transcriptSnippet' in next || 'transcriptSnippet' in sc) {
              next.transcriptSnippet = joined;
            }
            if ('matchedExcerpt' in next || 'matchedExcerpt' in sc) {
              next.matchedExcerpt = joined;
            }
          }
          mergedFlashCuts += 1;
          actions.push({
            sceneIndex: 0,
            orderNumber: ord,
            dimension: 'flashCutRisk',
            riskBefore: risk,
            detailTr: `Açılış mikro sahnesi #${ord} (${dur.toFixed(2)}s < ${minDur}s) sonraki sahneyle birleştirildi.`,
          });
          continue;
        }
      }
      merged.push(sc);
    }
    working = merged;
  }

  // Re-number sequentially after any flash-cut merges
  for (let i = 0; i < working.length; i++) {
    working[i].orderNumber = firstOrderNumber + i;
  }

  // -------------------------------------------------------------------------
  // PASS B: Per-scene scoring & normalization (Stock -> AI, AI Text Scrub,
  //         4+ Monotony Camera Diversification, Atomic Audio-Visual SFX Sync)
  // -------------------------------------------------------------------------
  const sceneScores: PreFlightSceneScoreEntry[] = [];
  let staticStreak = 0;
  let sameCameraStreak = 0;
  let lastCameraMotion = '';
  let totalOverallRisk = 0;

  for (let i = 0; i < working.length; i++) {
    const sc = working[i];
    const ord = sc.orderNumber ?? firstOrderNumber + i;
    const title = String(sc.title || sc.cleanTitle || `Sahne #${ord}`).trim();
    const sceneActionTexts: string[] = [];

    // 1) flashCutRisk (post-merge check)
    const dur = getSceneDuration(sc);
    const flashCutRisk = dur < 1.5 ? 1.0 : dur < minDur ? 0.85 : 0;

    // 2) stockMismatchRisk (< 0.78 probability -> direct ai_image)
    const stockEval = estimateStockMatchProbability(sc, projectContext);
    if (
      (sc.mediaType === 'stock_image' || sc.mediaType === 'stock_video') &&
      stockEval.matchProb < stockThreshold
    ) {
      sc.mediaType = 'ai_image';
      if (!sc.imagePrompt || !String(sc.imagePrompt).trim()) {
        const baseDesc = String(sc.visualPrompt || sc.visualDescription || title).trim();
        sc.imagePrompt = `Cinematic historical documentary wide shot of ${baseDesc}, realistic natural lighting, 16:9, ${PREFLIGHT_NO_TEXT_LOCK_SUFFIX}`;
      }
      reroutedStockToAiImage += 1;
      const msg = `Düşük stok eşleşme olasılığı (%${Math.round(stockEval.matchProb * 100)} < %${Math.round(stockThreshold * 100)}: ${stockEval.reason}) → doğrudan ai_image olarak yönlendirildi.`;
      sceneActionTexts.push(msg);
      actions.push({
        sceneIndex: i,
        orderNumber: ord,
        dimension: 'stockMismatchRisk',
        riskBefore: stockEval.stockMismatchRisk,
        detailTr: msg,
      });
    }

    // 3) aiTextGibberishRisk (scrub risky text-producing phrases + enforce no-text lock)
    const promptKey: 'imagePrompt' | 'visualPrompt' | null =
      typeof sc.imagePrompt === 'string' && sc.imagePrompt.trim().length > 0
        ? 'imagePrompt'
        : typeof sc.visualPrompt === 'string' && sc.visualPrompt.trim().length > 0
          ? 'visualPrompt'
          : null;
    let aiTextGibberishRisk = 0;
    const isAiImageOrHasPrompt = sc.mediaType === 'ai_image' || promptKey !== null;
    if (isAiImageOrHasPrompt && promptKey) {
      const promptEval = assessAndScrubAiTextPrompt(String(sc[promptKey] || ''));
      aiTextGibberishRisk = promptEval.risk;
      if (promptEval.changed && (sc.mediaType === 'ai_image' || promptEval.matchedTerms.length > 0)) {
        sc[promptKey] = promptEval.cleanedPrompt;
        scrubbedAiTextPrompts += 1;
        const msg =
          promptEval.matchedTerms.length > 0
            ? `AI promptundaki yazı-üreten riskli ifadeler (${promptEval.matchedTerms.slice(0, 2).join(', ')}) temizlendi ve '${PREFLIGHT_NO_TEXT_LOCK_SUFFIX}' kilidi eklendi.`
            : `AI promptuna '${PREFLIGHT_NO_TEXT_LOCK_SUFFIX}' kilidi eklendi.`;
        sceneActionTexts.push(msg);
        actions.push({
          sceneIndex: i,
          orderNumber: ord,
          dimension: 'aiTextGibberishRisk',
          riskBefore: aiTextGibberishRisk,
          detailTr: msg,
        });
      }
    }

    // 4) pacingMonotonyRisk (4+ consecutive static scenes or identical cameraMotion)
    const isStatic = isStaticVisualType(sc);
    const currentCam = String(sc.cameraMotion || 'zoom_in').trim().toLowerCase();
    if (isStatic) {
      staticStreak += 1;
    } else {
      staticStreak = 0;
    }
    if (currentCam === lastCameraMotion) {
      sameCameraStreak += 1;
    } else {
      sameCameraStreak = 1;
    }

    let pacingMonotonyRisk = 0;
    const maxStreak = Math.max(staticStreak, sameCameraStreak);
    if (maxStreak >= monotonyThreshold) {
      pacingMonotonyRisk = clamp01(0.65 + (maxStreak - monotonyThreshold) * 0.1);
    } else if (maxStreak === monotonyThreshold - 1) {
      pacingMonotonyRisk = 0.45;
    }

    if (maxStreak >= monotonyThreshold && isStatic) {
      // Pick a distinct dynamic 2026 retention camera motion different from previous scene
      const prevCam = i > 0 ? String(working[i - 1]?.cameraMotion || '') : '';
      const preferredOrder = ['zoom_breathe', 'orbit_drift', 'pan_left', 'pan_right', 'zoom_out', 'pan_zoom_diag'];
      const candidate =
        preferredOrder[(i + diversifiedCameraMotions) % preferredOrder.length] !== prevCam
          ? preferredOrder[(i + diversifiedCameraMotions) % preferredOrder.length]
          : preferredOrder.find((m) => m !== prevCam && m !== currentCam) || 'orbit_drift';
      sc.cameraMotion = candidate;
      diversifiedCameraMotions += 1;
      sameCameraStreak = 1;
      const msg = `${maxStreak} sahnelik statik/monoton kamera serisi kırıldı → '${candidate}' atandı.`;
      sceneActionTexts.push(msg);
      actions.push({
        sceneIndex: i,
        orderNumber: ord,
        dimension: 'pacingMonotonyRisk',
        riskBefore: pacingMonotonyRisk,
        detailTr: msg,
      });
    }
    lastCameraMotion = String(sc.cameraMotion || currentCam).trim().toLowerCase();

    // 5) audioVisualSfxRisk (v5.2.0 plan-first hydration & strict zero-surprise seal)
    // v5.0.7: Deterministic 0-LLM Turkish proper noun / spelling guard on plan titles & motionSpec data
    sanitizeSceneTurkishTextFields(sc, { mutate: true });

    const strictPlannedOnly = options?.strictPlannedOnly !== false;
    let audioVisualSfxRisk = 0;

    if (strictPlannedOnly) {
      // Hydrate plannedVisualFx -> atmosphereFxLayers / atmosphereFxOverride and
      // plannedSfx -> customSfx / extraSfx / sfxLocked / muteAutoSfx (0 guessing!)
      const hasExplicitLibrary = Array.isArray(options?.availableSfxRelPaths);
      if (hasExplicitLibrary) {
        const hydrated = applyPlannedEffectsToScene(sc as Record<string, unknown>, {
          availableSfxRelPaths: options!.availableSfxRelPaths!,
          userDefaults: options?.userDefaults ?? null,
        });
        Object.assign(sc, hydrated);
      } else {
        const mediaTypeNorm = String(sc.mediaType || '').trim().toLowerCase();
        const isMotion = mediaTypeNorm === 'motion_graphic';
        const layers = isMotion
          ? []
          : normalizePlannedVisualFxList(
              Array.isArray(sc.plannedVisualFx)
                ? sc.plannedVisualFx
                : sc.atmosphereFxLayers,
              sc.effectsConfidence
            );
        sc.plannedVisualFx = layers;
        sc.atmosphereFxLayers = layers;
        sc.atmosphereFxOverride = layers.length > 0 ? layers[0] : 'none';
        if (sc.sfxLocked !== true && !(sc.customSfx && sc.customSfx.path)) {
          sc.plannedSfx = [];
          sc.customSfx = null;
          sc.extraSfx = [];
          sc.sfxVolumeDb = null;
          sc.muteAutoSfx = true;
          sc.sfxLocked = true;
        }
      }
    } else if (sc.sfxLocked !== true) {
      const promptOnlyText = foldAscii(
        [sc.imagePrompt, sc.visualPrompt, sc.visualDescription]
          .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
          .join(' ')
      );
      const isDryOrStaticPrompt =
        promptOnlyText.length > 0 &&
        /\b(?:dry|sunlit|indoor|boatmaker|carpenter|woodworker|workshop|museum|statue|parchment|scroll|tablet|office|library|clear\s+sky|desert\s+ruins|wheat\s+field|farmland|plow|soil)\b/.test(
          promptOnlyText
        );
      const explicitFxActive = Boolean(
        typeof sc.atmosphereFx === 'string' && /atmo_v\d+/i.test(sc.atmosphereFx)
      );

      // If the LLM hallucinated a wet/fire/storm atmosphereTag on a clearly dry/indoor visual prompt
      // (and no explicit visual atmosphereFx overlay is active), strip the hallucinated atmosphereTag first
      // so detectSceneSfxVisualMismatch does not treat the hallucinated tag as self-proof!
      const rawAtmoConcept = inferPhysicalConceptFromSfxName(String(sc.atmosphereTag || ''));
      const promptConfirmsRawAtmo =
        rawAtmoConcept !== null &&
        detectSceneSfxVisualMismatch({
          startSec: 0,
          durationSec: dur,
          mediaType: sc.mediaType,
          filename: typeof sc.filename === 'string' ? sc.filename : undefined,
          sourceFile: typeof sc.sourceFile === 'string' ? sc.sourceFile : undefined,
          candidatesUsed: Array.isArray(sc.candidatesUsed) ? (sc.candidatesUsed as never) : undefined,
          videoClips: Array.isArray(sc.videoClips) ? (sc.videoClips as never) : undefined,
          imagePrompt: sc.imagePrompt,
          visualPrompt: sc.visualPrompt,
          visualDescription: sc.visualDescription,
        }).detectedVisualConcepts.includes(rawAtmoConcept);

      let clearedHallucinatedAtmo = false;
      if (rawAtmoConcept && isDryOrStaticPrompt && !explicitFxActive && !promptConfirmsRawAtmo) {
        sc.atmosphereTag = 'none';
        clearedHallucinatedAtmo = true;
      }

      const sfxMismatch = detectSceneSfxVisualMismatch({
        id: sc.id,
        orderNumber: ord,
        startSec: typeof sc.startSec === 'number' ? sc.startSec : 0,
        durationSec: dur,
        cleanTitle: sc.cleanTitle,
        title: sc.title,
        matchedExcerpt: sc.matchedExcerpt,
        transcriptSnippet: sc.transcriptSnippet,
        imagePrompt: sc.imagePrompt,
        visualPrompt: sc.visualPrompt,
        visualDescription: sc.visualDescription,
        mediaType: sc.mediaType,
        filename: typeof sc.filename === 'string' ? sc.filename : undefined,
        sourceFile: typeof sc.sourceFile === 'string' ? sc.sourceFile : undefined,
        candidatesUsed: Array.isArray(sc.candidatesUsed) ? (sc.candidatesUsed as never) : undefined,
        videoClips: Array.isArray(sc.videoClips) ? (sc.videoClips as never) : undefined,
        atmosphereTag: sc.atmosphereTag,
        atmosphereFx: sc.atmosphereFx,
        customSfx: sc.customSfx,
        muteAutoSfx: sc.muteAutoSfx,
        sfxLocked: sc.sfxLocked,
        sfx: sc.sfx,
        motionSpec: sc.motionSpec as never,
      });

      if (sfxMismatch.hasMismatch || clearedHallucinatedAtmo) {
        audioVisualSfxRisk =
          sfxMismatch.kind === 'contradictory_sfx' || clearedHallucinatedAtmo ? 0.92 : 0.72;
        const synced = autoSyncSingleSceneSfx({
          id: sc.id,
          orderNumber: ord,
          startSec: typeof sc.startSec === 'number' ? sc.startSec : 0,
          durationSec: dur,
          cleanTitle: sc.cleanTitle,
          title: sc.title,
          matchedExcerpt: sc.matchedExcerpt,
          transcriptSnippet: sc.transcriptSnippet,
          imagePrompt: sc.imagePrompt,
          visualPrompt: sc.visualPrompt,
          visualDescription: sc.visualDescription,
          mediaType: sc.mediaType,
          filename: typeof sc.filename === 'string' ? sc.filename : undefined,
          sourceFile: typeof sc.sourceFile === 'string' ? sc.sourceFile : undefined,
          candidatesUsed: Array.isArray(sc.candidatesUsed) ? (sc.candidatesUsed as never) : undefined,
          videoClips: Array.isArray(sc.videoClips) ? (sc.videoClips as never) : undefined,
          atmosphereTag: sc.atmosphereTag,
          atmosphereFx: sc.atmosphereFx,
          customSfx: sc.customSfx,
          muteAutoSfx: sc.muteAutoSfx,
          sfxLocked: sc.sfxLocked,
          sfx: sc.sfx,
          motionSpec: sc.motionSpec as never,
        });

        if (synced.changed || clearedHallucinatedAtmo) {
          if (synced.changed) {
            sc.muteAutoSfx = synced.scene.muteAutoSfx;
            if (synced.scene.customSfx) {
              sc.customSfx = synced.scene.customSfx;
              sc.sfx = synced.scene.customSfx.label || synced.scene.customSfx.path;
              if (synced.concept && (!sc.atmosphereTag || sc.atmosphereTag === 'none')) {
                sc.atmosphereTag = synced.concept === 'thunder' ? 'storm' : synced.concept;
              }
            } else {
              delete sc.customSfx;
              delete sc.sfx;
              if (synced.action === 'cleared_contradictory') {
                sc.atmosphereTag = 'none';
              }
            }
          }
          alignedAudioVisualSfx += 1;
          const msg =
            synced.detailTr ||
            'Kuru/statik görselle çelişen atmosfer etiketi ve SFX atomik olarak temizlendi.';
          sceneActionTexts.push(msg);
          actions.push({
            sceneIndex: i,
            orderNumber: ord,
            dimension: 'audioVisualSfxRisk',
            riskBefore: audioVisualSfxRisk,
            detailTr: msg,
          });
        }
      }
    }

    const overallRisk = clamp01(
      Math.max(
        flashCutRisk,
        aiTextGibberishRisk,
        stockEval.stockMismatchRisk,
        pacingMonotonyRisk,
        audioVisualSfxRisk
      )
    );
    totalOverallRisk += overallRisk;

    sceneScores.push({
      sceneIndex: i,
      orderNumber: ord,
      title,
      risks: {
        flashCutRisk,
        aiTextGibberishRisk,
        stockMismatchRisk: stockEval.stockMismatchRisk,
        pacingMonotonyRisk,
        audioVisualSfxRisk,
        overallRisk,
        estimatedStockMatchProb: stockEval.matchProb,
      },
      normalized: sceneActionTexts.length > 0,
      actions: sceneActionTexts,
    });
  }

  const avgRiskBefore = working.length > 0 ? round2(totalOverallRisk / working.length) : 0;
  const totalNorm =
    mergedFlashCuts +
    scrubbedAiTextPrompts +
    reroutedStockToAiImage +
    diversifiedCameraMotions +
    alignedAudioVisualSfx;

  const summaryTr =
    totalNorm > 0
      ? `Ön-uçuş kalkanı ${totalNorm} riskli plan detayını 0 LLM ile normalize etti (flaş kesim: ${mergedFlashCuts}, AI yazı kilidi: ${scrubbedAiTextPrompts}, stok→AI: ${reroutedStockToAiImage}, kamera ritmi: ${diversifiedCameraMotions}, SFX uyum: ${alignedAudioVisualSfx}).`
      : 'Ön-uçuş risk analizi temiz (0 normalizasyon gerekti).';

  return {
    scenes: working,
    sceneScores,
    actions,
    summary: {
      totalInputScenes: inputScenes.length,
      totalOutputScenes: working.length,
      mergedFlashCuts,
      scrubbedAiTextPrompts,
      reroutedStockToAiImage,
      diversifiedCameraMotions,
      alignedAudioVisualSfx,
      averageRiskBefore: avgRiskBefore,
      summaryTr,
    },
  };
}
