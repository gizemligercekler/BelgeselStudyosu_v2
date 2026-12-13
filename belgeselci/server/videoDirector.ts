import fsp from 'node:fs/promises';
import path from 'node:path';
import { loadHarness } from './harnessLoader.ts';

/**
 * Mandatory guardrail: Video Director NEVER silently falls back to Flash models.
 * Route is strictly `gemini-4-hydrogen` -> `Colab qwen4:latest`.
 */
export const VIDEO_DIRECTOR_ALLOW_FLASH_FALLBACK = false as const;

export const VIDEO_DIRECTOR_HYDROGEN_TIMEOUT_MS = 120_000;
export const VIDEO_DIRECTOR_COLAB_TIMEOUT_MS = 180_000;
export const VIDEO_DIRECTOR_NOTES_MAX_CHARS = 2000;
export const VIDEO_DIRECTOR_DEFAULT_MAX_CLIPS = 8;
export const VIDEO_DIRECTOR_MIN_CLIPS = 5;
export const VIDEO_DIRECTOR_MAX_CLIPS = 10;
export const VIDEO_DIRECTOR_DEFAULT_DURATION_SEC = 8;
export const VIDEO_DIRECTOR_MIN_DURATION_SEC = 5;
export const VIDEO_DIRECTOR_MAX_DURATION_SEC = 15;

export const OMNI_VIDEO_MODEL_LABEL = 'Gemini Omni 1.2 Flash' as const;
export const OMNI_VIDEO_MODEL_ID = 'gemini-omni-1.2-flash' as const;
export const OMNI_VIDEO_ASPECT_RATIO = '16:9' as const;
export const OMNI_VIDEO_RESOLUTION = '1080p' as const;
export const OMNI_VIDEO_SILENT_SUFFIX =
  'silent ambient motion, no speech, no dialogue, no music, no text overlay, no modern objects';

export const VIDEO_DIRECTOR_NEON_HIGH_SUGGESTION =
  'En yüksek sinematik kalite ve 0 kota için "Neon High Video Promptu Kopyala (0 Kota)" seçeneğini kullanabilirsiniz.';

export interface VideoDirectorSceneInput {
  id?: string | number;
  orderNumber?: number;
  title?: string;
  cleanTitle?: string;
  text?: string;
  matchedExcerpt?: string;
  startSec?: number;
  endSec?: number;
  durationSec?: number;
  mediaType?: string;
  visualType?: string;
  motionTemplate?: string;
  motionSpec?: {
    template?: string;
    data?: Record<string, unknown>;
  } | null;
  filename?: string;
  imagePath?: string;
  imagePrompt?: string;
  videoPrompt?: string;
  visualDescription?: string;
  videoClips?: Array<{ path?: string; durationSec?: number }>;
  isChapterStart?: boolean;
  is_chapter_start?: boolean;
  chapterTitle?: string;
  chapter_title?: string;
  era?: string;
}

export interface VideoDirectorEraAnchorInput {
  era?: string;
  timeRange?: string;
  geography?: string;
  visualStyle?: string;
  forbiddenAnachronisms?: string[];
  timelineEras?: Array<{ label?: string; range?: string }>;
}

export interface GoldenVideoScene {
  sceneIndex: number;
  sceneId: string;
  title: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  score: number;
  reasons: string[];
  reasonSummary: string;
  generationType: 'image_to_video' | 'text_to_video';
  imagePath?: string | null;
  minorSafetyEnforced?: boolean;
  suggestedDurationSec: number;
  outputFilename: string;
  text: string;
  imagePrompt: string;
  era: string;
}

export interface VideoJobSpec {
  sceneIndex: number;
  sceneId?: string;
  title: string;
  prompt: string;
  imagePath?: string | null;
  durationSec: number;
  outputFilename: string;
}

export interface VideoDirectorPromptInput {
  projectTitle: string;
  scenes: VideoDirectorSceneInput[];
  maxClips?: number;
  defaultDurationSec?: number;
  eraAnchor?: VideoDirectorEraAnchorInput | null;
  focusNote?: string;
  preselectedScenes?: GoldenVideoScene[];
}

export interface CompiledVideoDirectorPromptResult {
  prompt: string;
  estimatedPromptTokens: number;
  projectTitle: string;
  selectedScenes: GoldenVideoScene[];
  eligibleCount: number;
  skippedCount: number;
}

export interface VideoDirectorLlmCallParams {
  systemInstruction: string;
  prompt: string;
  label: string;
  allowFlashFallback: false;
  maxTokens: number;
  hydrogenTimeoutMs: number;
  colabTimeoutMs: number;
  signal?: AbortSignal;
}

export type VideoDirectorLlmInvoker = (
  params: VideoDirectorLlmCallParams
) => Promise<{
  text: string;
  modelUsed?: string;
}>;

export interface GenerateVideoJobsResult {
  jobs: VideoJobSpec[];
  modelUsed: string;
  projectTitle: string;
  selectedScenes: GoldenVideoScene[];
  savedPath?: string;
}

const VIDEO_EXT_RE = /\.(?:mp4|mov|webm|mkv|m4v|avi)$/i;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp)$/i;
const EXCLUDED_MOTION_TEMPLATES = new Set([
  'custom_html',
  'data_chart',
  'timeline_bar',
  'route_map',
  'highlighter_doc',
  'split_compare',
  'annotated_photo',
  'kpi_counter',
  'quote_card',
]);

// Universal visual atmosphere / scale / architecture / nature cues (TR + EN, domain-agnostic)
const ATMOSPHERE_CUES_RE =
  /\b(wide\s+shot|establishing|aerial|panoramic|landscape|horizon|temple|monument|cathedral|mosque|palace|citadel|ruins|ancient\s+city|metropolis|laboratory|observatory|space|cosmos|nebula|planet|ocean|sea|storm|lightning|volcano|mountain|desert|valley|forest|mist|fog|torch|fire|candle|smoke|dust|sunbeam|sunrise|sunset|twilight|shadow|battlefield|fleet|expedition|architecture|interior\s+hall|vault|megalith|tap[ıi]nak|an[ıi]t|[şs]ehir|kale|saray|harabe|laboratuvar|uzay|evren|gezegen|okyanus|deniz|f[ıi]rt[ıi]na|da[ğg]|[çc][öo]l|vadi|orman|sis|me[şs]ale|ate[şs]|duman|g[üu]ne[şs]|g[öo]ky[üu]z[üu]|mimari|atmosfer|geni[şs]\s+plan|ufuk|sava[şs])\b/iu;

// Close-up text/manuscript/face distortion risk cues (penalized so wide atmospheric shots win)
const DISTORTION_RISK_RE =
  /\b(extreme\s+close[- ]?up|macro\s+shot|manuscript|parchment|inscription|calligraphy|handwriting|newspaper|document\s+page|book\s+page|spreadsheet|infographic|diagram|chart|el\s+yazmas[ıi]|par[şs][öo]men|yaz[ıi]t|gazete|belge\s+sayfas[ıi]|grafik|tablo|harita)\b/iu;

const CHAPTER_TEXT_RE = /\b(b[öo]l[üu]m\s*\d+|chapter\s*\d+|part\s*\d+)\b/iu;

export const OMNI_MINOR_SAFETY_REASON = 'Güvenlik: T2V (referanssız)' as const;

export const OMNI_MINOR_SAFETY_DIRECTIVE =
  'GÜVENLİK KALKANI (ZORUNLU): Gemini Omni 1.2 Flash, içinde fotogerçekçi çocuk/bebek/aile/ebeveyn/yetim/reşit olmayan kişi bulunan referans görselleri ve promptları engeller. Hiçbir video promptunda çocuk, bebek, oğlan, kız, ergen, aile, anne, baba, ebeveyn, yetim veya reşit olmayan kişi (child, children, kid, boy, girl, infant, baby, toddler, teen, minor, youth, son, daughter, family, families, mother, father, parent, parents, orphan) tasviri YER ALMAMALIDIR; bunun yerine mimari, antik kalıntı, doğa, ışık, atmosfer ve mekân odaklı sinematik belgesel tasviri yazılmalıdır.';

// v4.8.6 + v4.9.0: 0-LLM TR/EN minor & family subject detection patterns (Unicode word-boundary safe; avoids false positives like "kızıl", "boyut", "son bölüm", "Babil")
const MINOR_EN_UNAMBIGUOUS_RE =
  /(?<![\p{L}\p{N}_])(?:child(?:ren|hood)?|kids?|boys|girls?|girlhood|boyhood|infants?|bab(?:y|ies)|toddlers?|teens?|teenagers?|minors?|youths?|sons|daughters?|newborns?|schoolboys?|schoolgirls?|preteens?|adolescents?|juveniles?|famil(?:y|ies)|mothers?|fathers?|parents?|orphans?)(?![\p{L}\p{N}_])/iu;

const MINOR_EN_BOY_RE =
  /(?<!(?:orta|tam|uzun|k[ıi]sa)\s)(?<![\p{L}\p{N}_])boy(?![\p{L}\p{N}_])/iu;

const MINOR_EN_SON_RE =
  /(?<!\ben\s)(?<![\p{L}\p{N}_])son(?![\p{L}\p{N}_])(?!\s+(?:b[öo]l[üu]m[\p{L}]*|g[üu]n[\p{L}]*|y[ıi]l[\p{L}]*|d[öo]nem[\p{L}]*|kontrol|nefes|kez|defa|sahne[\p{L}]*|sava[şs][\p{L}]*|an\b|s[öo]z|durak|nokta|derece|[çc]are|umut|[şs]ans|dakika|saniye|y[üu]zy[ıi]l[\p{L}]*|a[şs]ama|ad[ıi]m|s[üu]r[üu]m|karar|hamle|hal|hali|imparator|kral|sultan|kale|d[öo]n[üu][şs]))/iu;

const MINOR_TR_RE =
  /(?<![\p{L}\p{N}_])(?:[çc]ocu[kğg][\p{L}]*|bebe[kğg][\p{L}]*|o[ğg]lan[\p{L}]*|k[ıi]z(?:lar[ıi]?[mn]?[aıi]?|lar[ıi]n[aıi]?|lar|c[ıi][ğg][ıi]?|[çc]a[ğg][ıi]z|[ıi]m|[ıi]n|[ıi]na|[ıi]n[ıi]|[ıi]yla|[ıi]|a|e|da|de|dan|den|l[ıi]k)?|yavru(?:lar[ıi]?|su|sun[auıi]?|m|n|[ıi]n|ya|yu|da|dan|ca[ğg][ıi]z)?|ergen(?:ler|lik|li[ğg]i?)?|re[şs]it\s+olmayan|k[üu][çc][üu]k\s+ya[şs][\p{L}]*|aile(?:ler[iı]?|si|sin[\p{L}]*|ye|yi|de|den|m|n)?|yetim[\p{L}]*|ebeveyn[\p{L}]*|anne(?:ler[iı]?|si|sin[\p{L}]*)?|baba(?:lar[ıi]?|s[ıi][\p{L}]*)?)(?![\p{L}\p{N}_])/iu;

function textContainsMinorCue(raw: string): boolean {
  const s = String(raw || '').trim();
  if (!s) return false;
  return (
    MINOR_EN_UNAMBIGUOUS_RE.test(s) ||
    MINOR_EN_BOY_RE.test(s) ||
    MINOR_EN_SON_RE.test(s) ||
    MINOR_TR_RE.test(s)
  );
}

/**
 * Pure 0-LLM safety detector for AI Studio Gemini Omni 1.2 Flash video generation.
 * Scans TR/EN minor/child cues across title, imagePrompt, matchedExcerpt, text, era, and visualDescription.
 */
export function containsMinorSubjectForOmniVideo(scene: VideoDirectorSceneInput | null | undefined): boolean {
  if (!scene || typeof scene !== 'object') return false;
  const fields = [
    scene.title,
    scene.cleanTitle,
    scene.imagePrompt,
    scene.videoPrompt,
    scene.matchedExcerpt,
    scene.text,
    scene.era,
    scene.visualDescription,
  ];
  for (const field of fields) {
    if (typeof field === 'string' && textContainsMinorCue(field)) {
      return true;
    }
  }
  return false;
}

const SANITIZE_MINOR_PHRASE_EN_RE =
  /(?<![\p{L}\p{N}_])(?:photorealistic\s+)?(?:young\s+|little\s+|small\s+|newborn\s+|tiny\s+|innocent\s+|firstborn\s+|farming\s+|ancient\s+|local\s+|village\s+)?(?:child(?:ren|hood)?|kids?|boys?|girls?|girlhood|boyhood|infants?|bab(?:y|ies)|toddlers?|teens?|teenagers?|minors?|youths?|sons?|daughters?|newborns?|schoolboys?|schoolgirls?|preteens?|adolescents?|juveniles?|famil(?:y|ies)|mothers?|fathers?|parents?|orphans?)(?![\p{L}\p{N}_])/giu;

const SANITIZE_MINOR_PHRASE_TR_RE =
  /(?<![\p{L}\p{N}_])(?:[çc]ocu[kğg][\p{L}]*|bebe[kğg][\p{L}]*|o[ğg]lan[\p{L}]*|k[ıi]z(?:lar[ıi]?[mn]?[aıi]?|lar[ıi]n[aıi]?|lar|c[ıi][ğg][ıi]?|[çc]a[ğg][ıi]z|[ıi]m|[ıi]n|[ıi]na|[ıi]n[ıi]|[ıi]yla|[ıi]|a|e|da|de|dan|den|l[ıi]k)?|yavru(?:lar[ıi]?|su|sun[auıi]?|m|n|[ıi]n|ya|yu|da|dan|ca[ğg][ıi]z)?|ergen(?:ler|lik|li[ğg]i?)?|re[şs]it\s+olmayan|k[üu][çc][üu]k\s+ya[şs][\p{L}]*|aile(?:ler[iı]?|si|sin[\p{L}]*|ye|yi|de|den|m|n)?|yetim[\p{L}]*|ebeveyn[\p{L}]*|anne(?:ler[iı]?|si|sin[\p{L}]*)?|baba(?:lar[ıi]?|s[ıi][\p{L}]*)?)(?![\p{L}\p{N}_])/giu;

/**
 * Pure 0-LLM local prompt sanitizer that removes TR/EN minor/child descriptors
 * and steers Omni 1.2 Flash toward safe architectural, landscape, and atmospheric imagery.
 */
export function sanitizeOmniVideoPromptForSafety(prompt: string): string {
  const raw = String(prompt || '').replace(/\s+/g, ' ').trim();
  if (!raw) {
    return `Slow cinematic documentary push-in across weathered historic architecture and quiet atmospheric landscape with soft natural light, ${OMNI_VIDEO_SILENT_SUFFIX}`;
  }
  if (!textContainsMinorCue(raw)) {
    return raw;
  }

  let cleaned = raw
    .replace(SANITIZE_MINOR_PHRASE_EN_RE, 'historic stone sanctuary')
    .replace(SANITIZE_MINOR_PHRASE_TR_RE, 'historic stone sanctuary');

  cleaned = cleaned
    .replace(/\b(a|an|the|his|her|their)\s+historic stone sanctuary\b/gi, 'the historic stone sanctuary')
    .replace(/(?:historic stone sanctuary[\s,]*){2,}/gi, 'historic stone sanctuary ')
    .replace(/\s*,\s*(?:,\s*)+/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (cleaned.length < 28 || textContainsMinorCue(cleaned)) {
    cleaned =
      'Slow cinematic documentary camera glide across ancient weathered architecture, dramatic natural light rays, drifting dust and quiet landscape atmosphere';
  } else if (!/architecture|landscape|atmosphere|sanctuary|ruins|environment/i.test(cleaned)) {
    cleaned = `${cleaned.replace(/[\s,.;]+$/, '')}, focusing solely on architecture, weathered stone details and quiet natural atmosphere`;
  }

  return cleaned;
}

const TR_CHAR_MAP: Record<string, string> = {
  ç: 'c',
  Ç: 'C',
  ğ: 'g',
  Ğ: 'G',
  ı: 'i',
  İ: 'I',
  ö: 'o',
  Ö: 'O',
  ş: 's',
  Ş: 'S',
  ü: 'u',
  Ü: 'U',
};

function sanitizeAsciiSlug(raw: string, fallback = 'Scene'): string {
  const mapped = String(raw || '').replace(/[çÇğĞıİöÖşŞüÜ]/g, (ch) => TR_CHAR_MAP[ch] || ch);
  const cleaned = mapped
    .replace(/[^A-Za-z0-9\s_-]/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 44);
  return cleaned || fallback;
}

export function buildSafeOmniOutputFilename(sceneIndex: number, title: string): string {
  const padded = String(Math.max(1, Math.floor(sceneIndex))).padStart(3, '0');
  const slug = sanitizeAsciiSlug(title, 'Scene');
  return `${padded}_${slug}_omni.mp4`;
}

function sanitizeOutputFilename(rawName: string | undefined, sceneIndex: number, title: string): string {
  if (!rawName || typeof rawName !== 'string') {
    return buildSafeOmniOutputFilename(sceneIndex, title);
  }
  const base = path.basename(rawName.replace(/\\/g, '/')).trim();
  const clean = base
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  if (!clean) {
    return buildSafeOmniOutputFilename(sceneIndex, title);
  }
  if (/\.mp4$/i.test(clean)) {
    return clean;
  }
  const stem = clean.replace(/\.[^.]+$/, '');
  return `${stem || `scene_${String(sceneIndex).padStart(3, '0')}_omni`}.mp4`;
}

function clampDurationSec(raw: unknown, fallback = VIDEO_DIRECTOR_DEFAULT_DURATION_SEC): number {
  const num = Number(raw);
  const base = Number.isFinite(num) && num > 0 ? Math.round(num) : fallback;
  return Math.max(VIDEO_DIRECTOR_MIN_DURATION_SEC, Math.min(VIDEO_DIRECTOR_MAX_DURATION_SEC, base));
}

function isCustomHtmlOrInfographicScene(scene: VideoDirectorSceneInput): boolean {
  const mediaType = String(scene.mediaType || '').trim().toLowerCase();
  const visualType = String(scene.visualType || '').trim().toLowerCase();
  const tmpl = String(scene.motionTemplate || scene.motionSpec?.template || '')
    .trim()
    .toLowerCase();

  if (mediaType === 'motion_graphic' || mediaType === 'custom_html') return true;
  if (visualType === 'custom_html' || visualType === 'motion_graphic') return true;
  if (tmpl && EXCLUDED_MOTION_TEMPLATES.has(tmpl)) return true;
  if (scene.motionSpec && typeof scene.motionSpec === 'object' && tmpl === 'custom_html') return true;
  return false;
}

function isAlreadyVideoScene(scene: VideoDirectorSceneInput): boolean {
  const mediaType = String(scene.mediaType || '').trim().toLowerCase();
  if (mediaType === 'ai_video' || mediaType === 'stock_video') return true;

  const fname = String(scene.filename || '').trim();
  if (fname && VIDEO_EXT_RE.test(fname)) return true;

  if (Array.isArray(scene.videoClips) && scene.videoClips.length > 0) {
    for (const clip of scene.videoClips) {
      if (clip && typeof clip.path === 'string' && VIDEO_EXT_RE.test(clip.path.trim())) {
        return true;
      }
    }
  }
  return false;
}

function resolveApprovedImagePath(scene: VideoDirectorSceneInput): string | undefined {
  const candidates = [scene.imagePath, scene.filename];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim().replace(/\\/g, '/');
    if (!trimmed || VIDEO_EXT_RE.test(trimmed)) continue;
    if (IMAGE_EXT_RE.test(trimmed) || trimmed.startsWith('media/images/')) {
      return trimmed.replace(/^\.?\//, '');
    }
  }
  return undefined;
}

function formatMmSs(sec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Deterministically selects the 5-10 highest-impact "Golden Scenes" for Gemini Omni 1.2 Flash
 * 16:9 1080p video generation (0 LLM quota).
 *
 * Rules:
 * - Strictly excludes `custom_html` / motion infographic scenes and scenes already backed by `.mp4`.
 * - Prioritizes Cold Open (first 30s), chapter openings (`BÖLÜM` transitions), existing approved
 *   still images (Image-to-Video = zero anachronism), longer cinematic shots, and rich atmosphere/scale cues.
 * - Enforces timeline spacing so golden clips distribute naturally across the whole documentary.
 */
export function selectGoldenVideoScenes(
  scenes: VideoDirectorSceneInput[],
  maxClips = VIDEO_DIRECTOR_DEFAULT_MAX_CLIPS,
  defaultDurationSec = VIDEO_DIRECTOR_DEFAULT_DURATION_SEC
): GoldenVideoScene[] {
  const safeScenes = Array.isArray(scenes) ? scenes : [];
  if (safeScenes.length === 0) return [];

  const targetCount = Math.max(
    1,
    Math.min(VIDEO_DIRECTOR_MAX_CLIPS, Math.round(Number(maxClips) || VIDEO_DIRECTOR_DEFAULT_MAX_CLIPS))
  );
  const safeDefaultDur = clampDurationSec(defaultDurationSec);

  interface ScoredCandidate {
    item: GoldenVideoScene;
    arrayIdx: number;
    isColdOpen: boolean;
    isChapterStart: boolean;
    hasRisk: boolean;
    hasMinorSubject: boolean;
  }

  const candidates: ScoredCandidate[] = [];
  let cursorSec = 0;

  for (let i = 0; i < safeScenes.length; i++) {
    const sc = safeScenes[i];
    if (!sc || typeof sc !== 'object') continue;

    const rawStart =
      typeof sc.startSec === 'number' && Number.isFinite(sc.startSec) ? Math.max(0, sc.startSec) : cursorSec;
    const rawDur =
      typeof sc.durationSec === 'number' && Number.isFinite(sc.durationSec) && sc.durationSec > 0
        ? sc.durationSec
        : typeof sc.endSec === 'number' && Number.isFinite(sc.endSec) && sc.endSec > rawStart
          ? sc.endSec - rawStart
          : 6.0;
    const rawEnd =
      typeof sc.endSec === 'number' && Number.isFinite(sc.endSec) && sc.endSec > rawStart
        ? sc.endSec
        : rawStart + rawDur;
    cursorSec = Math.max(cursorSec, rawEnd);

    if (isCustomHtmlOrInfographicScene(sc)) continue;
    if (isAlreadyVideoScene(sc)) continue;

    const sceneIndex =
      typeof sc.orderNumber === 'number' && Number.isFinite(sc.orderNumber) && sc.orderNumber > 0
        ? Math.floor(sc.orderNumber)
        : i + 1;
    const sceneId = String(sc.id ?? `scene_${sceneIndex}`);
    const title = String(sc.cleanTitle || sc.title || `Sahne ${sceneIndex}`).replace(/\s+/g, ' ').trim();
    const text = String(sc.text || sc.matchedExcerpt || '').replace(/\s+/g, ' ').trim();
    const imagePrompt = String(sc.imagePrompt || sc.videoPrompt || '').replace(/\s+/g, ' ').trim();
    const visualDescription = String(sc.visualDescription || '').replace(/\s+/g, ' ').trim();
    const era = String(sc.era || '').replace(/\s+/g, ' ').trim();
    const approvedImagePath = resolveApprovedImagePath(sc);
    const hasMinorSubject = containsMinorSubjectForOmniVideo(sc);

    const combinedText = `${title} ${text} ${imagePrompt} ${visualDescription}`;
    const isColdOpen = rawStart < 30.0;
    const isChapterStart = Boolean(
      sc.isChapterStart ||
        sc.is_chapter_start ||
        (sc.chapterTitle && String(sc.chapterTitle).trim()) ||
        (sc.chapter_title && String(sc.chapter_title).trim()) ||
        CHAPTER_TEXT_RE.test(title) ||
        CHAPTER_TEXT_RE.test(text)
    );
    const hasAtmosphere = ATMOSPHERE_CUES_RE.test(combinedText);
    const hasRisk = DISTORTION_RISK_RE.test(combinedText);

    let score = 20;
    const reasons: string[] = [];

    if (isColdOpen) {
      score += i === 0 ? 60 : 35;
      reasons.push('Cold Open (ilk 30 sn)');
    }
    if (isChapterStart) {
      score += 50;
      reasons.push('Bölüm açılışı');
    }
    if (approvedImagePath && !hasMinorSubject) {
      score += 25;
      reasons.push('Image-to-Video hazır');
    }
    if (rawDur >= 7.0) {
      score += Math.min(20, Math.round((rawDur - 5.0) * 3));
      reasons.push(`Uzun sinematik plan (${rawDur.toFixed(1)}s)`);
    } else if (rawDur >= 5.0) {
      score += 8;
    } else if (rawDur < 3.5) {
      score -= 22;
    }
    if (hasAtmosphere) {
      score += 18;
      reasons.push('Atmosfer / mimari / doğa doruğu');
    }
    if (hasRisk) {
      score -= 35;
    }
    if (hasMinorSubject) {
      // Heavy penalty so child-free atmospheric scenes always win I2V selection;
      // if selected as fallback, strictly force Text-to-Video with imagePath: null.
      score -= 120;
      reasons.push(OMNI_MINOR_SAFETY_REASON);
    }

    if (reasons.length === 0) {
      reasons.push('Sinematik akış vurgusu');
    }

    const suggestedDurationSec = clampDurationSec(
      rawDur >= VIDEO_DIRECTOR_MIN_DURATION_SEC && rawDur <= VIDEO_DIRECTOR_MAX_DURATION_SEC
        ? Math.min(10, Math.max(VIDEO_DIRECTOR_DEFAULT_DURATION_SEC, Math.round(rawDur)))
        : safeDefaultDur,
      safeDefaultDur
    );

    const generationType: 'image_to_video' | 'text_to_video' =
      hasMinorSubject || !approvedImagePath ? 'text_to_video' : 'image_to_video';

    candidates.push({
      arrayIdx: i,
      isColdOpen,
      isChapterStart,
      hasRisk,
      hasMinorSubject,
      item: {
        sceneIndex,
        sceneId,
        title,
        startSec: Number(rawStart.toFixed(2)),
        endSec: Number(rawEnd.toFixed(2)),
        durationSec: Number(rawDur.toFixed(2)),
        score,
        reasons,
        reasonSummary: reasons.join(' · '),
        generationType,
        ...(hasMinorSubject
          ? { imagePath: null, minorSafetyEnforced: true }
          : approvedImagePath
            ? { imagePath: approvedImagePath }
            : {}),
        suggestedDurationSec,
        outputFilename: buildSafeOmniOutputFilename(sceneIndex, title),
        text: text.slice(0, 320),
        imagePrompt: imagePrompt.slice(0, 420),
        era,
      },
    });
  }

  if (candidates.length <= targetCount) {
    return candidates
      .map((c) => c.item)
      .sort((a, b) => a.startSec - b.startSec || a.sceneIndex - b.sceneIndex);
  }

  // Sort by score descending (non-minor always outranks minor), deterministic tie-breaking by earlier timeline position
  const sorted = [...candidates].sort((a, b) => {
    if (a.hasMinorSubject !== b.hasMinorSubject) return a.hasMinorSubject ? 1 : -1;
    if (b.item.score !== a.item.score) return b.item.score - a.item.score;
    return a.arrayIdx - b.arrayIdx;
  });

  const picked: ScoredCandidate[] = [];
  const pickedIds = new Set<string>();

  const tryPick = (cand: ScoredCandidate, minIndexGap: number): boolean => {
    if (picked.length >= targetCount) return false;
    if (pickedIds.has(cand.item.sceneId)) return false;
    if (minIndexGap > 0) {
      const tooClose = picked.some(
        (p) => Math.abs(p.arrayIdx - cand.arrayIdx) < minIndexGap && !cand.isChapterStart
      );
      if (tooClose) return false;
    }
    picked.push(cand);
    pickedIds.add(cand.item.sceneId);
    return true;
  };

  // Pass 1: Guarantee top non-minor Cold Open hook if eligible
  const bestColdOpen =
    sorted.find((c) => c.isColdOpen && !c.hasRisk && !c.hasMinorSubject) ||
    sorted.find((c) => c.isColdOpen && !c.hasMinorSubject);
  if (bestColdOpen) {
    tryPick(bestColdOpen, 0);
  }

  // Pass 2: Pick chapter starts & top non-risky, non-minor shots with minimum spacing
  const spacingGap = safeScenes.length >= targetCount * 3 ? 2 : 1;
  for (const cand of sorted) {
    if (picked.length >= targetCount) break;
    if (cand.hasRisk || cand.hasMinorSubject) continue;
    tryPick(cand, spacingGap);
  }

  // Pass 3: Relax spacing if still below targetCount (preferring non-risky, non-minor first)
  for (const cand of sorted) {
    if (picked.length >= targetCount) break;
    if (cand.hasRisk || cand.hasMinorSubject) continue;
    tryPick(cand, 0);
  }

  // Pass 4: Only if documentary has very few non-risky eligible scenes, fill remaining non-minor scenes
  for (const cand of sorted) {
    if (picked.length >= targetCount) break;
    if (cand.hasMinorSubject) continue;
    tryPick(cand, 0);
  }

  // Pass 5: Absolute last resort if fewer than targetCount non-minor scenes exist (already forced to T2V + imagePath: null)
  for (const cand of sorted) {
    if (picked.length >= targetCount) break;
    tryPick(cand, 0);
  }

  return picked
    .map((c) => c.item)
    .sort((a, b) => a.startSec - b.startSec || a.sceneIndex - b.sceneIndex);
}

/**
 * Compiles a zero-quota, zero-placeholder Neon High Master Prompt combining
 * `harnesses/07_video_director.md`, the deterministically selected 5-10 golden scenes,
 * and optional `EraAnchorSheet` constraints.
 */
export function buildVideoDirectorPrompt(
  input: VideoDirectorPromptInput,
  options?: { harnessesDir?: string }
): CompiledVideoDirectorPromptResult {
  const projectTitle = String(input.projectTitle || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260);
  if (!projectTitle) {
    throw new Error('Proje başlığı / belgesel konusu zorunludur.');
  }

  const allScenes = Array.isArray(input.scenes) ? input.scenes : [];
  const selectedScenes =
    Array.isArray(input.preselectedScenes) && input.preselectedScenes.length > 0
      ? input.preselectedScenes
      : selectGoldenVideoScenes(allScenes, input.maxClips, input.defaultDurationSec);

  const eligibleCount = allScenes.filter(
    (s) => s && !isCustomHtmlOrInfographicScene(s) && !isAlreadyVideoScene(s)
  ).length;
  const skippedCount = Math.max(0, allScenes.length - eligibleCount);

  const harness = loadHarness('video_director', undefined, {
    ...(options?.harnessesDir ? { baseDir: options.harnessesDir } : {}),
  });

  const focusNote = String(input.focusNote || '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, VIDEO_DIRECTOR_NOTES_MAX_CHARS);

  const paramLines: string[] = [
    '## OMNI 1.2 FLASH VİDEO YÖNETMENİ SİPARİŞİ',
    `- Belgesel Proje Başlığı / Konu: ${projectTitle}`,
    `- Hedef Motor: ${OMNI_VIDEO_MODEL_LABEL} (${OMNI_VIDEO_MODEL_ID}) · ${OMNI_VIDEO_ASPECT_RATIO} · ${OMNI_VIDEO_RESOLUTION} · System instructions: KAPALI`,
    `- Seçilen Altın Sahne Sayısı: ${selectedScenes.length} (Toplam sahne: ${allScenes.length}, infografik/mevcut MP4 hariç: ${skippedCount})`,
  ];

  if (input.eraAnchor && typeof input.eraAnchor === 'object') {
    const ea = input.eraAnchor;
    const anchorBits: string[] = [];
    if (ea.era) anchorBits.push(`Dönem/Alan: ${ea.era}`);
    if (ea.timeRange) anchorBits.push(`Zaman Aralığı: ${ea.timeRange}`);
    if (ea.geography) anchorBits.push(`Coğrafya: ${ea.geography}`);
    if (ea.visualStyle) anchorBits.push(`Görsel Üslup: ${ea.visualStyle}`);
    if (Array.isArray(ea.forbiddenAnachronisms) && ea.forbiddenAnachronisms.length > 0) {
      anchorBits.push(`Yasak Anakronizmler: ${ea.forbiddenAnachronisms.slice(0, 14).join(', ')}`);
    }
    if (anchorBits.length > 0) {
      paramLines.push('', '### DÖNEM ÇIPASI (EraAnchorSheet — SIFIR ANAKRONİZM)', ...anchorBits.map((b) => `- ${b}`));
    }
  }

  paramLines.push('', '### SEÇİLİ ALTIN SAHNELER');
  if (selectedScenes.length === 0) {
    paramLines.push('- Uygun altın sahne bulunamadı (tüm sahneler infografik veya halihazırda MP4).');
  } else {
    for (const sc of selectedScenes) {
      const modeTag = sc.imagePath
        ? `Image-to-Video (referans: ${sc.imagePath})`
        : 'Text-to-Video (referans görsel yok)';
      paramLines.push(
        `- Sahne #${sc.sceneIndex} [${formatMmSs(sc.startSec)}–${formatMmSs(sc.endSec)} · ${sc.durationSec}s] — "${sc.title}"`,
        `  * Mod: ${modeTag} | Hedef Süre: ${sc.suggestedDurationSec}s | Çıktı: ${sc.outputFilename} | Sebep: ${sc.reasonSummary}`
      );
      if (sc.text) {
        paramLines.push(`  * Anlatım: ${sc.text}`);
      }
      if (sc.imagePrompt) {
        paramLines.push(`  * Mevcut Görsel Tanımı: ${sc.imagePrompt}`);
      }
    }
  }

  if (focusNote) {
    paramLines.push('', `### YÖNETMEN ODAK NOTU\n${focusNote}`);
  }

  paramLines.push(
    '',
    `### ${OMNI_MINOR_SAFETY_DIRECTIVE}`,
    '',
    `TESLİM TALİMATI: Yukarıdaki ${selectedScenes.length} altın sahnenin her biri için AIStudioBot \`video_jobs.json\` formatında geçerli JSON dizisi üret: \`[{ "sceneIndex", "title", "prompt", "imagePath"?, "durationSec", "outputFilename" }]\`. Her \`prompt\` İngilizce, tek ağır belgesel kamera planı (45–80 kelime), fotogerçekçi çocuk/bebek/reşit olmayan kişi tasviri İÇERMEYEN (mimari, doğa, kalıntı ve atmosfer odaklı) bir sahne tanımı olmalı ve daima "${OMNI_VIDEO_SILENT_SUFFIX}" ile bitmelidir. Referanssız (Text-to-Video) işaretlenen sahnelere \`imagePath\` EKLEME.`
  );

  const prompt = `${harness}\n\n${paramLines.join('\n')}`.trim();

  return {
    prompt,
    estimatedPromptTokens: Math.ceil(prompt.length / 4),
    projectTitle,
    selectedScenes,
    eligibleCount,
    skippedCount,
  };
}

function ensureSilentVideoSuffix(prompt: string): string {
  const clean = String(prompt || '').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return `Slow cinematic documentary orbital push-in across the scene with subtle atmospheric depth and natural light, ${OMNI_VIDEO_SILENT_SUFFIX}`;
  }
  const lower = clean.toLowerCase();
  if (lower.includes('no speech') && lower.includes('no music') && lower.includes('no modern objects')) {
    return clean;
  }
  return `${clean.replace(/[\s,.;]+$/, '')}, ${OMNI_VIDEO_SILENT_SUFFIX}`;
}

function extractJsonArrayFromLlmText(rawText: string): unknown[] {
  const trimmed = String(rawText || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    const parsed = JSON.parse(candidate);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { jobs?: unknown[] }).jobs)) {
      return (parsed as { jobs: unknown[] }).jobs;
    }
  } catch {
    // Fallback: locate outermost JSON array brackets
    const firstBracket = candidate.indexOf('[');
    const lastBracket = candidate.lastIndexOf(']');
    if (firstBracket >= 0 && lastBracket > firstBracket) {
      const sliced = candidate.slice(firstBracket, lastBracket + 1);
      const parsed = JSON.parse(sliced);
      if (Array.isArray(parsed)) return parsed;
    }
  }
  throw new Error('Model yanıtından geçerli video_jobs.json dizisi ayrıştırılamadı.');
}

function normalizeVideoJobs(
  rawItems: unknown[],
  selectedScenes: GoldenVideoScene[],
  defaultDurationSec: number
): VideoJobSpec[] {
  const sceneByIndex = new Map<number, GoldenVideoScene>();
  for (const sc of selectedScenes) {
    sceneByIndex.set(sc.sceneIndex, sc);
  }

  const jobs: VideoJobSpec[] = [];
  const usedFilenames = new Set<string>();

  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;

    const fallbackScene = selectedScenes[i];
    const parsedIdx = Number(rec.sceneIndex);
    const sceneIndex =
      Number.isInteger(parsedIdx) && parsedIdx > 0
        ? parsedIdx
        : fallbackScene?.sceneIndex ?? i + 1;

    const matched = sceneByIndex.get(sceneIndex) || fallbackScene;
    const title = String(rec.title || matched?.title || `Sahne ${sceneIndex}`)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
    const rawPromptStr = String(rec.prompt || matched?.imagePrompt || `${title}, documentary atmosphere`);
    const minorRestricted = Boolean(
      matched?.minorSafetyEnforced ||
        matched?.imagePath === null ||
        (matched &&
          containsMinorSubjectForOmniVideo({
            title: matched.title,
            text: matched.text,
            imagePrompt: matched.imagePrompt,
            era: matched.era,
          })) ||
        containsMinorSubjectForOmniVideo({ title, imagePrompt: rawPromptStr })
    );

    const prompt = ensureSilentVideoSuffix(sanitizeOmniVideoPromptForSafety(rawPromptStr));
    const durationSec = clampDurationSec(
      rec.durationSec ?? matched?.suggestedDurationSec ?? defaultDurationSec,
      defaultDurationSec
    );

    let outputFilename = sanitizeOutputFilename(
      typeof rec.outputFilename === 'string' ? rec.outputFilename : matched?.outputFilename,
      sceneIndex,
      title
    );
    if (usedFilenames.has(outputFilename)) {
      outputFilename = `${outputFilename.replace(/\.mp4$/i, '')}_${i + 1}.mp4`;
    }
    usedFilenames.add(outputFilename);

    const rawImg = minorRestricted
      ? null
      : typeof rec.imagePath === 'string' && rec.imagePath.trim()
        ? rec.imagePath.trim()
        : typeof matched?.imagePath === 'string' && matched.imagePath.trim()
          ? matched.imagePath.trim()
          : undefined;

    jobs.push({
      sceneIndex,
      ...(matched?.sceneId ? { sceneId: matched.sceneId } : {}),
      title,
      prompt,
      ...(rawImg === null ? { imagePath: null } : rawImg ? { imagePath: rawImg } : {}),
      durationSec,
      outputFilename,
    });
  }

  return jobs;
}

/**
 * Safely writes `video_jobs.json` inside `projectDir` with strict path confinement and atomic rename.
 */
export async function saveVideoJobsFile(
  projectDir: string,
  jobs: VideoJobSpec[],
  filename = 'video_jobs.json'
): Promise<string> {
  const safeBase = path.resolve(projectDir);
  const safeName = path.basename(filename);
  if (!safeName || safeName !== filename || !safeName.endsWith('.json')) {
    throw new Error('Geçersiz video_jobs dosya adı.');
  }
  const targetPath = path.resolve(safeBase, safeName);
  if (!targetPath.startsWith(safeBase + path.sep)) {
    throw new Error('Güvenli olmayan proje yolu (path traversal engellendi).');
  }

  await fsp.mkdir(safeBase, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  const payload = JSON.stringify(jobs, null, 2) + '\n';
  await fsp.writeFile(tmpPath, payload, 'utf-8');
  await fsp.rename(tmpPath, targetPath);
  return targetPath;
}

/**
 * Generates ready-to-run `video_jobs.json` specs inside the studio via the centralized LLM invoker.
 * Strictly enforces `allowFlashFallback: false` (`gemini-4-hydrogen` -> `Colab qwen4:latest` ONLY).
 */
export async function generateVideoJobsWithAi(params: {
  input: VideoDirectorPromptInput;
  llmInvoker: VideoDirectorLlmInvoker;
  projectDir?: string;
  harnessesDir?: string;
  signal?: AbortSignal;
}): Promise<GenerateVideoJobsResult> {
  const compiled = buildVideoDirectorPrompt(params.input, {
    ...(params.harnessesDir ? { harnessesDir: params.harnessesDir } : {}),
  });

  if (compiled.selectedScenes.length === 0) {
    throw new Error(
      'Omni 1.2 Flash için uygun altın sahne bulunamadı (tüm sahneler infografik veya halihazırda MP4).'
    );
  }

  const harnessSystemInstruction = `${loadHarness('video_director', undefined, {
    ...(params.harnessesDir ? { baseDir: params.harnessesDir } : {}),
  })}\n\n${OMNI_MINOR_SAFETY_DIRECTIVE}`;

  const marker = '## OMNI 1.2 FLASH VİDEO YÖNETMENİ SİPARİŞİ';
  const markerIdx = compiled.prompt.indexOf(marker);
  const userPrompt = markerIdx >= 0 ? compiled.prompt.slice(markerIdx).trim() : compiled.prompt;
  const defaultDuration = clampDurationSec(params.input.defaultDurationSec);

  try {
    const res = await params.llmInvoker({
      systemInstruction: harnessSystemInstruction,
      prompt: userPrompt,
      label: 'video-director:generate-jobs',
      allowFlashFallback: VIDEO_DIRECTOR_ALLOW_FLASH_FALLBACK,
      maxTokens: 4096,
      hydrogenTimeoutMs: VIDEO_DIRECTOR_HYDROGEN_TIMEOUT_MS,
      colabTimeoutMs: VIDEO_DIRECTOR_COLAB_TIMEOUT_MS,
      signal: params.signal,
    });

    const rawArray = extractJsonArrayFromLlmText(res.text || '');
    const jobs = normalizeVideoJobs(rawArray, compiled.selectedScenes, defaultDuration);
    if (jobs.length === 0) {
      throw new Error(`Model boş video_jobs listesi döndürdü. ${VIDEO_DIRECTOR_NEON_HIGH_SUGGESTION}`);
    }

    let savedPath: string | undefined;
    if (params.projectDir) {
      savedPath = await saveVideoJobsFile(params.projectDir, jobs);
    }

    return {
      jobs,
      modelUsed: res.modelUsed || 'gemini-4-hydrogen',
      projectTitle: compiled.projectTitle,
      selectedScenes: compiled.selectedScenes,
      ...(savedPath ? { savedPath } : {}),
    };
  } catch (err) {
    const rawMsg =
      err instanceof Error ? err.message : String(err || 'Omni video iş listesi üretilemedi.');
    const withHint = rawMsg.includes('Neon High')
      ? rawMsg
      : `${rawMsg} ${VIDEO_DIRECTOR_NEON_HIGH_SUGGESTION}`;
    const wrapped = new Error(withHint) as Error & { code?: string };
    const origCode = (err as { code?: string } | null)?.code;
    if (typeof origCode === 'string' && origCode) {
      wrapped.code = origCode;
    }
    throw wrapped;
  }
}
