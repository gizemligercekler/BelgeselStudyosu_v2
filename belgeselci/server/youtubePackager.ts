import { loadHarness } from './harnessLoader.ts';

/**
 * Mandatory guardrail: YouTube Packager NEVER silently falls back to Flash models.
 */
export const YOUTUBE_PACKAGER_ALLOW_FLASH_FALLBACK = false as const;

export const YOUTUBE_PACKAGER_HYDROGEN_TIMEOUT_MS = 120_000;
export const YOUTUBE_PACKAGER_COLAB_TIMEOUT_MS = 180_000;
export const YOUTUBE_PACKAGER_NOTES_MAX_CHARS = 2000;
export const YOUTUBE_PACKAGER_DEFAULT_FPS = 30;

export const YOUTUBE_PACKAGER_NEON_HIGH_SUGGESTION =
  'En yüksek CTR kalitesi ve 0 kota için "Neon High İçin Paket Promptu Kopyala (0 Kota)" seçeneğini kullanabilirsiniz.';

export type YoutubeIntroPlacement = 'start' | 'after_hook';

export interface YoutubePackagerSceneInput {
  id?: string | number;
  startSec?: number;
  endSec?: number;
  durationSec?: number;
  text?: string;
  title?: string;
  cleanTitle?: string;
  matchedExcerpt?: string;
  transcriptSnippet?: string;
  era?: string;
  chapter?: string | number;
  isChapterStart?: boolean;
  is_chapter_start?: boolean;
  chapterTitle?: string;
  chapter_title?: string;
}

export interface YoutubePackagerTranscriptSegment {
  start?: number;
  end?: number;
  startSec?: number;
  endSec?: number;
  text?: string;
}

export interface YoutubePackagerEraAnchorInput {
  genre?: string;
  era?: string;
  region?: string;
  allowedArchitecture?: string[];
  allowedProps?: string[];
  timelineEras?: Array<{ label?: string; era?: string; region?: string }>;
}

export interface DocumentaryContentBriefInput {
  scenes?: YoutubePackagerSceneInput[];
  chapterTitles?: YoutubePackagerChapterInput[];
  chaptersResult?: ComputeYoutubeChaptersResult;
  transcript?:
    | YoutubePackagerTranscriptSegment[]
    | { segments?: YoutubePackagerTranscriptSegment[]; text?: string }
    | string
    | null;
  transcriptSegments?: YoutubePackagerTranscriptSegment[];
  scriptText?: string;
  eraAnchor?: YoutubePackagerEraAnchorInput | null;
  maxChars?: number;
}

export interface YoutubePackagerChapterInput {
  id?: string;
  title: string;
  startSec: number;
  endSec?: number;
  sceneIndex?: number;
}

export interface ComputeYoutubeChaptersOptions {
  introEnabled?: boolean;
  introPlacement?: YoutubeIntroPlacement | string;
  introDurationSec?: number;
  chapterPauseSec?: number;
  chapterTitles?: YoutubePackagerChapterInput[];
  coldOpenLabel?: string;
  fps?: number;
}

export interface YoutubeChapterEntry {
  index: number;
  timestamp: string;
  globalStartSec: number;
  origStartSec: number;
  shiftedBySec: number;
  title: string;
  isColdOpen: boolean;
}

export interface ComputeYoutubeChaptersResult {
  chapters: YoutubeChapterEntry[];
  formattedText: string;
  effectiveIntroPlacement: YoutubeIntroPlacement;
  effectiveIntroDurationSec: number;
  hookEndOrigSec: number;
  chapterPauseSec: number;
  totalOriginalDurationSec: number;
  totalFinalDurationSec: number;
  hasHoursFormat: boolean;
}

export interface YoutubePackagerPromptInput {
  projectTitle: string;
  scenes?: YoutubePackagerSceneInput[];
  chapterOptions?: ComputeYoutubeChaptersOptions;
  precomputedChapters?: ComputeYoutubeChaptersResult;
  coldOpenSummary?: string;
  focusNote?: string;
  transcript?: DocumentaryContentBriefInput['transcript'];
  transcriptSegments?: YoutubePackagerTranscriptSegment[];
  scriptText?: string;
  eraAnchor?: YoutubePackagerEraAnchorInput | null;
}

export interface CompiledYoutubePackagerPromptResult {
  prompt: string;
  estimatedPromptTokens: number;
  projectTitle: string;
  coldOpenSummary: string;
  contentBrief: string;
  chaptersResult: ComputeYoutubeChaptersResult;
}

export interface YoutubePackagerLlmCallParams {
  systemInstruction: string;
  prompt: string;
  label: string;
  allowFlashFallback: false;
  maxTokens: number;
  hydrogenTimeoutMs: number;
  colabTimeoutMs: number;
  signal?: AbortSignal;
}

export type YoutubePackagerLlmInvoker = (
  params: YoutubePackagerLlmCallParams
) => Promise<{
  text: string;
  modelUsed?: string;
}>;

export interface GenerateYoutubePackageResult {
  packageText: string;
  modelUsed: string;
  projectTitle: string;
  chaptersResult: ComputeYoutubeChaptersResult;
}

interface TimelineOffsetEvent {
  kind: 'intro' | 'chapter_pause';
  origT: number;
  rawOrigT: number;
  dur: number;
  globalStartSec: number;
  sceneIndex?: number;
  chapterTitle?: string;
}

interface NormalizedSceneSpan {
  index: number;
  origStartSec: number;
  origEndSec: number;
  durationSec: number;
  raw: YoutubePackagerSceneInput;
}

function round4(n: number): number {
  return Number(n.toFixed(4));
}

function cleanChapterLabel(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .replace(/\r?\n/g, ' ')
    .replace(/^#{1,6}\s*/, '')
    .replace(/^\*{1,2}|\*{1,2}$/g, '')
    .replace(/^\[B[ÖO]L[ÜU]M\s+BA[ŞS]I\s*[:\-–—]?\s*([^\]]*)\]$/iu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || fallback).slice(0, 120);
}

/**
 * Formats seconds for YouTube chapter timestamps:
 * - `< 3600s`: `MM:SS` (e.g. `00:00`, `04:25`, `59:59`)
 * - `>= 3600s`: `H:MM:SS` (e.g. `1:00:00`, `1:14:08`)
 * Note: `0` always formats as `00:00` unless `forceHours` is explicitly true.
 */
export function formatYoutubeTimestamp(seconds: number, forceHours = false): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  // +1e-4 guards floating-point frame boundary rounding like 29.999999 -> 30 without jumping ahead of narration
  const totalSec = Math.floor(safe + 1e-4);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  if (hours > 0 || forceHours) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Exact TypeScript counterpart of `select_after_hook_boundary` in `render-engine/render_v2.py`.
 */
function selectAfterHookBoundary(
  origBoundaryFrames: number[],
  fps: number
): { cutIndex: number; cutFrame: number; cutSec: number } | null {
  const numScenes = Math.max(0, origBoundaryFrames.length - 1);
  if (numScenes < 2) return null;

  const candidates: Array<{ idx: number; endFrame: number; endSec: number }> = [];
  for (let k = 0; k < numScenes - 1; k++) {
    const endFrame = origBoundaryFrames[k + 1];
    candidates.push({ idx: k, endFrame, endSec: endFrame / fps });
  }
  if (candidates.length === 0) return null;

  if (candidates[0].endSec >= 14.0) {
    return {
      cutIndex: candidates[0].idx,
      cutFrame: candidates[0].endFrame,
      cutSec: candidates[0].endSec,
    };
  }

  for (const c of candidates) {
    if (c.endSec >= 14.0 && c.endSec <= 35.0) {
      return { cutIndex: c.idx, cutFrame: c.endFrame, cutSec: c.endSec };
    }
  }

  let best = candidates[0];
  for (const c of candidates) {
    const bestDist = Math.abs(best.endSec - 20.0);
    const curDist = Math.abs(c.endSec - 20.0);
    if (curDist < bestDist || (curDist === bestDist && c.idx < best.idx)) {
      best = c;
    }
  }
  return { cutIndex: best.idx, cutFrame: best.endFrame, cutSec: best.endSec };
}

function normalizeSceneSpans(
  scenes: YoutubePackagerSceneInput[],
  fps: number
): { spans: NormalizedSceneSpan[]; origBoundaryFrames: number[] } {
  const origBoundaryFrames: number[] = [0];
  const spans: NormalizedSceneSpan[] = [];
  let cumSec = 0;

  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i] || {};
    let dur: number;
    if (typeof s.durationSec === 'number' && Number.isFinite(s.durationSec) && s.durationSec > 0) {
      dur = s.durationSec;
    } else if (
      typeof s.startSec === 'number' &&
      typeof s.endSec === 'number' &&
      Number.isFinite(s.startSec) &&
      Number.isFinite(s.endSec) &&
      s.endSec > s.startSec
    ) {
      dur = s.endSec - s.startSec;
    } else {
      dur = 5.0;
    }

    const safeDur = Math.max(0.1, dur);
    cumSec += safeDur;
    const prevFrame = origBoundaryFrames[origBoundaryFrames.length - 1];
    const nextFrame = Math.max(prevFrame + 2, Math.round(cumSec * fps));
    origBoundaryFrames.push(nextFrame);

    spans.push({
      index: i,
      origStartSec: prevFrame / fps,
      origEndSec: nextFrame / fps,
      durationSec: (nextFrame - prevFrame) / fps,
      raw: s,
    });
  }

  return { spans, origBoundaryFrames };
}

function mapChapterStartToSceneIndex(chStart: number, spans: NormalizedSceneSpan[]): number {
  const n = spans.length;
  if (n === 0) return -1;

  for (let i = 0; i < n; i++) {
    const sStart = spans[i].origStartSec;
    const sEnd = spans[i].origEndSec;
    if (sStart - 0.05 <= chStart && chStart < sEnd) {
      if (i + 1 < n && sEnd - chStart <= 1.0 && chStart - sStart > 2.0) {
        return i + 1;
      }
      return i;
    }
  }

  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < n; i++) {
    const dist = Math.abs(spans[i].origStartSec - chStart);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Deterministically computes YouTube `00:00` chapter timestamps with `0.0000s` parity
 * to `render-engine/render_v2.py`'s `select_after_hook_boundary` and `TimelineOffsetMapper`.
 * Zero LLM quota.
 */
export function computeYoutubeChapters(
  scenes: YoutubePackagerSceneInput[],
  options?: ComputeYoutubeChaptersOptions
): ComputeYoutubeChaptersResult {
  const fps =
    typeof options?.fps === 'number' && Number.isFinite(options.fps) && options.fps > 0
      ? options.fps
      : YOUTUBE_PACKAGER_DEFAULT_FPS;
  const safeScenes = Array.isArray(scenes) ? scenes : [];
  const { spans, origBoundaryFrames } = normalizeSceneSpans(safeScenes, fps);
  const numScenes = spans.length;
  const totalOriginalDurationSec =
    origBoundaryFrames.length > 0 ? origBoundaryFrames[origBoundaryFrames.length - 1] / fps : 0;

  const introEnabled = options?.introEnabled !== false;
  const rawIntroDur = Number(options?.introDurationSec);
  const effectiveIntroDurationSec =
    introEnabled && Number.isFinite(rawIntroDur) && rawIntroDur > 0
      ? Math.min(60, Math.max(0, rawIntroDur))
      : 0;

  const requestedPlacement: YoutubeIntroPlacement =
    String(options?.introPlacement || 'start').trim().toLowerCase() === 'after_hook'
      ? 'after_hook'
      : 'start';

  const rawPause = Number(options?.chapterPauseSec);
  const chapterPauseSec =
    Number.isFinite(rawPause) && rawPause > 0 ? Math.min(5.0, Math.max(0, rawPause)) : 0;

  let effectiveIntroPlacement: YoutubeIntroPlacement = requestedPlacement;
  let hookEndOrigSec = 0;
  if (effectiveIntroDurationSec > 0 && requestedPlacement === 'after_hook') {
    const hookSel = selectAfterHookBoundary(origBoundaryFrames, fps);
    if (hookSel) {
      hookEndOrigSec = hookSel.cutSec;
    } else {
      effectiveIntroPlacement = 'start';
      hookEndOrigSec = 0;
    }
  }

  // Gather canonical chapter markers (from explicit chapterTitles or scene metadata)
  interface RawChapterMarker {
    title: string;
    rawStartSec: number;
    sceneIndex: number;
    origStartSec: number;
  }

  const rawChapters: RawChapterMarker[] = [];
  const explicitChapters = Array.isArray(options?.chapterTitles)
    ? options!.chapterTitles
        .filter((c) => c && typeof c.startSec === 'number' && Number.isFinite(c.startSec))
        .slice()
        .sort((a, b) => a.startSec - b.startSec)
    : [];

  if (explicitChapters.length > 0) {
    for (let idx = 0; idx < explicitChapters.length; idx++) {
      const ch = explicitChapters[idx];
      const mappedIdx =
        numScenes > 0
          ? typeof ch.sceneIndex === 'number' &&
            Number.isInteger(ch.sceneIndex) &&
            ch.sceneIndex >= 0 &&
            ch.sceneIndex < numScenes
            ? ch.sceneIndex
            : mapChapterStartToSceneIndex(ch.startSec, spans)
          : -1;
      const origStartSec =
        mappedIdx >= 0 ? spans[mappedIdx].origStartSec : Math.max(0, ch.startSec);
      rawChapters.push({
        title: cleanChapterLabel(ch.title, `Bölüm ${idx + 1}`),
        rawStartSec: Math.max(0, ch.startSec),
        sceneIndex: mappedIdx,
        origStartSec,
      });
    }
  } else if (numScenes > 0) {
    for (let i = 0; i < numScenes; i++) {
      const raw = spans[i].raw;
      const chTitle = raw.chapterTitle || raw.chapter_title;
      const isStart = Boolean(raw.isChapterStart || raw.is_chapter_start || chTitle);
      if (isStart) {
        rawChapters.push({
          title: cleanChapterLabel(
            String(chTitle || raw.title || ''),
            `Bölüm ${rawChapters.length + 1}`
          ),
          rawStartSec: spans[i].origStartSec,
          sceneIndex: i,
          origStartSec: spans[i].origStartSec,
        });
      }
    }
  }

  // Build TimelineOffsetMapper events in exact render_v2.py order
  const events: TimelineOffsetEvent[] = [];

  if (effectiveIntroDurationSec > 0) {
    const introOrigT = effectiveIntroPlacement === 'after_hook' ? hookEndOrigSec : 0;
    events.push({
      kind: 'intro',
      origT: introOrigT,
      rawOrigT: introOrigT,
      dur: effectiveIntroDurationSec,
      globalStartSec: introOrigT,
    });
  }

  if (chapterPauseSec > 0 && numScenes > 1 && rawChapters.length > 0) {
    const usedPauseScenes = new Set<number>();
    for (let cIdx = 0; cIdx < rawChapters.length; cIdx++) {
      // Exact render_v2.py rule: Chapter 1 (index 0) never receives a chapter breathing pause
      if (cIdx === 0) continue;
      const ch = rawChapters[cIdx];
      const targetIdx = ch.sceneIndex;
      if (targetIdx <= 0 || usedPauseScenes.has(targetIdx)) continue;
      const origT = spans[targetIdx].origStartSec;
      if (origT <= 1.0) continue;
      usedPauseScenes.add(targetIdx);
      events.push({
        kind: 'chapter_pause',
        origT,
        rawOrigT: ch.rawStartSec,
        dur: chapterPauseSec,
        globalStartSec: origT,
        sceneIndex: targetIdx,
        chapterTitle: ch.title,
      });
    }
  }

  // Chronological sort; at identical origT, intro (0) plays before chapter_pause (1)
  events.sort((a, b) => {
    const diff = Number(a.origT.toFixed(6)) - Number(b.origT.toFixed(6));
    if (diff !== 0) return diff;
    return (a.kind === 'intro' ? 0 : 1) - (b.kind === 'intro' ? 0 : 1);
  });

  let cumAdded = 0;
  for (const ev of events) {
    ev.globalStartSec = ev.origT + cumAdded;
    cumAdded += ev.dur;
  }

  const mapNarration = (tOrig: number): number => {
    let shift = 0;
    for (const ev of events) {
      if ((ev.kind === 'intro' && ev.origT <= 1e-6) || tOrig >= ev.origT - 1e-4) {
        shift += ev.dur;
      }
    }
    return tOrig + shift;
  };

  const mapChapterCard = (tOrig: number): number => {
    if (tOrig > 0.8) {
      for (const ev of events) {
        if (ev.kind === 'chapter_pause') {
          if (Math.abs(tOrig - ev.origT) <= 0.55 || Math.abs(tOrig - ev.rawOrigT) <= 0.55) {
            return ev.globalStartSec;
          }
        }
      }
    }
    return mapNarration(tOrig);
  };

  const totalFinalDurationSec = round4(totalOriginalDurationSec + cumAdded);
  const defaultColdOpenLabel = cleanChapterLabel(
    options?.coldOpenLabel || (effectiveIntroPlacement === 'after_hook' ? 'Cold Open / Giriş' : 'Giriş'),
    'Giriş'
  );

  // Build final YouTube chapter list; line 1 MUST always be 00:00
  const entries: YoutubeChapterEntry[] = [];

  if (rawChapters.length === 0) {
    entries.push({
      index: 0,
      timestamp: '00:00',
      globalStartSec: 0,
      origStartSec: 0,
      shiftedBySec: 0,
      title: defaultColdOpenLabel,
      isColdOpen: true,
    });
  } else {
    const mappedChapters = rawChapters.map((ch) => {
      const globalSec = round4(mapChapterCard(ch.origStartSec));
      return {
        ...ch,
        globalSec,
        shiftedBySec: round4(globalSec - ch.origStartSec),
      };
    });

    const firstCh = mappedChapters[0];
    const firstStartsAtZero = firstCh.globalSec <= 0.5;

    if (firstStartsAtZero) {
      entries.push({
        index: 0,
        timestamp: '00:00',
        globalStartSec: 0,
        origStartSec: round4(firstCh.origStartSec),
        shiftedBySec: 0,
        title: firstCh.title,
        isColdOpen: true,
      });
    } else {
      entries.push({
        index: 0,
        timestamp: '00:00',
        globalStartSec: 0,
        origStartSec: 0,
        shiftedBySec: 0,
        title: defaultColdOpenLabel,
        isColdOpen: true,
      });
      entries.push({
        index: 1,
        timestamp: formatYoutubeTimestamp(firstCh.globalSec, false),
        globalStartSec: firstCh.globalSec,
        origStartSec: round4(firstCh.origStartSec),
        shiftedBySec: firstCh.shiftedBySec,
        title: firstCh.title,
        isColdOpen: false,
      });
    }

    for (let i = 1; i < mappedChapters.length; i++) {
      const ch = mappedChapters[i];
      const prev = entries[entries.length - 1];
      // Guarantee strictly monotonic order
      const clampedGlobal = Math.max(prev.globalStartSec, ch.globalSec);
      const ts = formatYoutubeTimestamp(clampedGlobal, false);
      if (ts === prev.timestamp && ch.title === prev.title) continue;
      entries.push({
        index: entries.length,
        timestamp: ts,
        globalStartSec: round4(clampedGlobal),
        origStartSec: round4(ch.origStartSec),
        shiftedBySec: round4(clampedGlobal - ch.origStartSec),
        title: ch.title,
        isColdOpen: false,
      });
    }
  }

  const hasHoursFormat =
    totalFinalDurationSec >= 3600 || entries.some((item) => item.globalStartSec >= 3600);
  const formattedText = entries.map((item) => `${item.timestamp} ${item.title}`).join('\n');

  return {
    chapters: entries,
    formattedText,
    effectiveIntroPlacement,
    effectiveIntroDurationSec: round4(effectiveIntroDurationSec),
    hookEndOrigSec: round4(hookEndOrigSec),
    chapterPauseSec: round4(chapterPauseSec),
    totalOriginalDurationSec: round4(totalOriginalDurationSec),
    totalFinalDurationSec,
    hasHoursFormat,
  };
}

/**
 * Extracts a concise Cold Open hook summary from the opening scenes (up to ~35s / 450 chars)
 * when the caller does not pass an explicit summary.
 */
export function extractColdOpenSummary(
  scenes: YoutubePackagerSceneInput[],
  maxChars = 520
): string {
  const safeScenes = Array.isArray(scenes) ? scenes : [];
  if (safeScenes.length === 0) return '';

  const parts: string[] = [];
  let accSec = 0;
  for (const s of safeScenes.slice(0, 6)) {
    const text = String(s?.text || s?.title || '').replace(/\s+/g, ' ').trim();
    if (text) parts.push(text);
    const dur =
      typeof s?.durationSec === 'number' && s.durationSec > 0
        ? s.durationSec
        : typeof s?.startSec === 'number' && typeof s?.endSec === 'number' && s.endSec > s.startSec
          ? s.endSec - s.startSec
          : 6;
    accSec += dur;
    if (accSec >= 35 || parts.join(' ').length >= maxChars) break;
  }

  const combined = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (combined.length <= maxChars) return combined;
  return `${combined.slice(0, maxChars - 1).trimEnd()}…`;
}

export const DOCUMENTARY_BRIEF_HEADER =
  '### BELGESEL İÇERİK & KANIT ÖZETİ (OTOMATİK — 0 KOTA)' as const;
export const DOCUMENTARY_BRIEF_DEFAULT_MAX_CHARS = 1950;
export const DOCUMENTARY_BRIEF_HARD_MAX_CHARS = 2200;

const BRIEF_STOPWORDS_TR_EN = new Set<string>([
  'bir', 'bu', 'şu', 'o', 've', 'ile', 'ama', 'ancak', 'fakat', 'lakin', 'peki',
  'neden', 'nasıl', 'niçin', 'çünkü', 'daha', 'çok', 'az', 'her', 'tüm', 'bütün',
  'büyük', 'küçük', 'yeni', 'eski', 'ilk', 'son', 'bölüm', 'giriş', 'sahne', 'final',
  'olarak', 'şimdi', 'burada', 'orada', 'onlar', 'bunun', 'şunun', 'işte', 'eğer',
  'yani', 'belki', 'hatta', 'sadece', 'yalnızca', 'artık', 'böylece', 'böyle', 'farklı',
  'aynı', 'diğer', 'bazı', 'kendi', 'oysa', 'üstelik', 'buna', 'nitekim', 'ardından',
  'sonra', 'önce', 'için', 'gibi', 'kadar', 'göre', 'karşı', 'üzere', 'arasında',
  'içinde', 'üzerinde', 'altında', 'hakkında', 'tarafından', 'bugün', 'yarın', 'dün',
  'yıllar', 'yıl', 'yüzyıl', 'dönem', 'zaman', 'insan', 'insanlar', 'dünya', 'tarih',
  'tarihte', 'belgesel', 'anlatı', 'hikaye', 'hikâye', 'gerçek', 'gerçekten', 'aslında',
  'özellikle', 'genellikle', 'tam', 'hiç', 'hiçbir', 'hep', 'hem', 'veya', 'ya', 'de',
  'da', 'ki', 'mi', 'mı', 'mu', 'mü', 'ne', 'kim', 'nerede', 'hangi', 'kime', 'neyi',
  'bize', 'bizi', 'bizim', 'sizin', 'onun', 'onların', 'bu', 'bunlar', 'şunlar',
  'the', 'this', 'that', 'these', 'those', 'with', 'from', 'into', 'about', 'after',
  'before', 'during', 'chapter', 'scene', 'part', 'intro', 'cold', 'open', 'outro',
]);

function normalizeBriefText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function foldForDedupe(raw: string): string {
  return raw
    .toLocaleLowerCase('tr-TR')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function trimAtWordBoundary(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;
  if (maxLen <= 3) return text.slice(0, maxLen);
  const sliced = text.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  const base = lastSpace >= Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${base.replace(/[,;:\-–—\s]+$/u, '')}…`;
}

function stripTurkishApostropheSuffix(token: string): string {
  const idx = token.search(/['’]/);
  if (idx >= 2) {
    return token.slice(0, idx);
  }
  return token;
}

/**
 * Extracts concrete proper nouns, acronyms, and dates/centuries from Turkish or international text.
 * 100% deterministic, zero-quota, topic-agnostic.
 */
function extractConcreteTerms(texts: string[], maxTerms = 5): string[] {
  const counts = new Map<string, { display: string; score: number }>();
  const register = (rawTerm: string, bonus = 1) => {
    const cleaned = stripTurkishApostropheSuffix(rawTerm)
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length < 2 || cleaned.length > 44) return;
    const key = cleaned.toLocaleLowerCase('tr-TR');
    if (BRIEF_STOPWORDS_TR_EN.has(key)) return;
    if (/^\d{1,2}$/.test(cleaned)) return;
    const existing = counts.get(key);
    if (existing) {
      existing.score += bonus;
    } else {
      counts.set(key, { display: cleaned, score: bonus });
    }
  };

  for (const raw of texts) {
    const text = normalizeBriefText(raw);
    if (!text) continue;

    // 1) Historical dates / centuries (e.g. M.Ö. 9600, M.S. 325, 1994, 12. yüzyıl)
    const dateMatches = text.match(
      /\b(?:M\.?Ö\.?\s*\d{2,5}|M\.?S\.?\s*\d{1,4}|\d{1,2}\.\s*yüzyıl|\d{4})\b/giu
    );
    if (dateMatches) {
      for (const m of dateMatches) register(m, 2);
    }

    // 2) Acronyms / scientific codes (e.g. DNA, CERN, UNESCO, C14)
    const acronymMatches = text.match(/\b[A-ZÇĞİÖŞÜ]{2,6}\d{0,2}\b/gu);
    if (acronymMatches) {
      for (const m of acronymMatches) {
        if (m !== 'BÖLÜM' && m !== 'SAHNE') register(m, 2);
      }
    }

    // 3) Capitalized single or multi-word proper names (preferring mid-sentence or multi-word)
    const sentences = text.split(/(?<=[.!?…])\s+/u);
    for (const sentence of sentences) {
      const phraseRegex =
        /\b\p{Lu}\p{Ll}{1,24}(?:['’]\p{L}+)?(?:\s+\p{Lu}\p{Ll}{1,24}(?:['’]\p{L}+)?){0,2}\b/gu;
      let match: RegExpExecArray | null;
      while ((match = phraseRegex.exec(sentence)) !== null) {
        const phrase = match[0];
        const isStartOfSentence = match.index === 0;
        const words = phrase.split(/\s+/);
        if (words.length >= 2) {
          const filteredWords = words.filter(
            (w) => !BRIEF_STOPWORDS_TR_EN.has(stripTurkishApostropheSuffix(w).toLocaleLowerCase('tr-TR'))
          );
          if (filteredWords.length >= 2) {
            register(filteredWords.join(' '), 3);
            continue;
          }
          if (filteredWords.length === 1) {
            register(filteredWords[0], 2);
            continue;
          }
        }
        const single = stripTurkishApostropheSuffix(phrase);
        const key = single.toLocaleLowerCase('tr-TR');
        if (BRIEF_STOPWORDS_TR_EN.has(key)) continue;
        // Mid-sentence capitalized words are strong proper noun signals in Turkish
        if (!isStartOfSentence) {
          register(single, 2);
        } else if (single.length >= 4 && /['’]/.test(phrase)) {
          register(single, 2);
        }
      }
    }
  }

  const ranked = Array.from(counts.values()).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.display.length - a.display.length;
  });

  // Avoid keeping a single word if a multi-word phrase containing it is already selected
  const picked: string[] = [];
  for (const item of ranked) {
    const low = item.display.toLocaleLowerCase('tr-TR');
    const redundant = picked.some((p) => {
      const pLow = p.toLocaleLowerCase('tr-TR');
      return pLow.includes(low) || low.includes(pLow);
    });
    if (redundant) continue;
    picked.push(item.display);
    if (picked.length >= maxTerms) break;
  }
  return picked;
}

function normalizeTranscriptSegmentsInput(
  input: DocumentaryContentBriefInput
): Array<{ start: number; end: number; text: string }> {
  const rawList: YoutubePackagerTranscriptSegment[] = [];
  if (Array.isArray(input.transcriptSegments)) {
    rawList.push(...input.transcriptSegments);
  }
  if (Array.isArray(input.transcript)) {
    rawList.push(...input.transcript);
  } else if (
    input.transcript &&
    typeof input.transcript === 'object' &&
    Array.isArray(input.transcript.segments)
  ) {
    rawList.push(...input.transcript.segments);
  }

  const out: Array<{ start: number; end: number; text: string }> = [];
  let cursor = 0;
  for (const seg of rawList) {
    const text = normalizeBriefText(seg?.text);
    if (!text) continue;
    const rawStart =
      typeof seg?.start === 'number' && Number.isFinite(seg.start)
        ? seg.start
        : typeof seg?.startSec === 'number' && Number.isFinite(seg.startSec)
          ? seg.startSec
          : cursor;
    const start = Math.max(0, rawStart);
    const rawEnd =
      typeof seg?.end === 'number' && Number.isFinite(seg.end)
        ? seg.end
        : typeof seg?.endSec === 'number' && Number.isFinite(seg.endSec)
          ? seg.endSec
          : start + 4;
    const end = rawEnd > start ? rawEnd : start + 4;
    cursor = end;
    out.push({ start, end, text });
  }
  return out;
}

function normalizeScriptTextInput(input: DocumentaryContentBriefInput): string {
  const parts: string[] = [];
  if (typeof input.scriptText === 'string' && input.scriptText.trim()) {
    parts.push(input.scriptText);
  }
  if (typeof input.transcript === 'string' && input.transcript.trim()) {
    parts.push(input.transcript);
  } else if (
    input.transcript &&
    typeof input.transcript === 'object' &&
    !Array.isArray(input.transcript) &&
    typeof input.transcript.text === 'string' &&
    input.transcript.text.trim()
  ) {
    parts.push(input.transcript.text);
  }
  return normalizeBriefText(parts.join(' '));
}

function formatEraAnchorLine(
  eraAnchor: YoutubePackagerEraAnchorInput | null | undefined,
  scenes: YoutubePackagerSceneInput[]
): string {
  if (eraAnchor && typeof eraAnchor === 'object') {
    const coreParts = [eraAnchor.genre, eraAnchor.era, eraAnchor.region]
      .map((v) => normalizeBriefText(v))
      .filter(Boolean);
    const subEras = Array.isArray(eraAnchor.timelineEras)
      ? Array.from(
          new Set(
            eraAnchor.timelineEras
              .map((te) => normalizeBriefText(te?.label || te?.era))
              .filter(Boolean)
          )
        ).slice(0, 3)
      : [];
    if (subEras.length > 0) {
      coreParts.push(`Alt dönemler: ${subEras.join(', ')}`);
    }
    if (coreParts.length > 0) {
      return `- Dönem & Alan: ${trimAtWordBoundary(coreParts.join(' · '), 185)}`;
    }
  }

  const sceneEras = Array.from(
    new Set(scenes.map((s) => normalizeBriefText(s?.era)).filter(Boolean))
  ).slice(0, 4);
  if (sceneEras.length > 0) {
    return `- Dönem & Alan: ${trimAtWordBoundary(sceneEras.join(' · '), 185)}`;
  }

  return '';
}

function dedupeSnippets(items: string[]): string[] {
  const result: string[] = [];
  const seenFolded: string[] = [];
  for (const raw of items) {
    const clean = normalizeBriefText(raw);
    if (!clean) continue;
    const folded = foldForDedupe(clean);
    if (!folded || folded.length < 3) continue;
    const duplicate = seenFolded.some(
      (prev) => prev === folded || (prev.length >= 16 && (prev.includes(folded) || folded.includes(prev)))
    );
    if (duplicate) continue;
    seenFolded.push(folded);
    result.push(clean);
  }
  return result;
}

/**
 * 0-Quota, 100% universal documentary content & evidence brief builder.
 * Balances coverage across ALL chapters (opening, middle, AND final chapter — never chopping off the ending),
 * combining EraAnchorSheet, scene titles/excerpts, transcript segments, and extracted concrete entities
 * within a compact token-optimum character budget (~1,400–2,000 chars, strictly <= maxChars).
 */
export function buildDocumentaryContentBrief(input: DocumentaryContentBriefInput): string {
  const safeInput = input || {};
  const scenes = Array.isArray(safeInput.scenes) ? safeInput.scenes : [];
  const requestedMax = Number(safeInput.maxChars);
  const maxChars =
    Number.isFinite(requestedMax) && requestedMax >= 400
      ? Math.min(DOCUMENTARY_BRIEF_HARD_MAX_CHARS, Math.floor(requestedMax))
      : DOCUMENTARY_BRIEF_DEFAULT_MAX_CHARS;

  const { spans } = normalizeSceneSpans(scenes, YOUTUBE_PACKAGER_DEFAULT_FPS);
  const segments = normalizeTranscriptSegmentsInput(safeInput);
  const scriptText = normalizeScriptTextInput(safeInput);

  const totalSecFromScenes = spans.length > 0 ? spans[spans.length - 1].origEndSec : 0;
  const totalSecFromSegs = segments.length > 0 ? segments[segments.length - 1].end : 0;
  const totalSec = Math.max(totalSecFromScenes, totalSecFromSegs, 1);

  const headerLines: string[] = [DOCUMENTARY_BRIEF_HEADER];
  const eraLine = formatEraAnchorLine(safeInput.eraAnchor, scenes);
  if (eraLine) {
    headerLines.push(eraLine);
  }

  interface ChapterBucket {
    title: string;
    startSec: number;
    endSec: number;
    sceneTitles: string[];
    excerpts: string[];
  }

  // 1) Determine chapter boundaries in original timeline seconds
  const rawBoundaries: Array<{ title: string; startSec: number }> = [];

  if (Array.isArray(safeInput.chapterTitles) && safeInput.chapterTitles.length > 0) {
    const sorted = safeInput.chapterTitles
      .filter((c) => c && typeof c.startSec === 'number' && Number.isFinite(c.startSec))
      .slice()
      .sort((a, b) => a.startSec - b.startSec);
    for (let i = 0; i < sorted.length; i++) {
      rawBoundaries.push({
        title: cleanChapterLabel(sorted[i].title, `Bölüm ${i + 1}`),
        startSec: Math.max(0, sorted[i].startSec),
      });
    }
  } else if (
    safeInput.chaptersResult &&
    Array.isArray(safeInput.chaptersResult.chapters) &&
    safeInput.chaptersResult.chapters.length > 1
  ) {
    for (let i = 0; i < safeInput.chaptersResult.chapters.length; i++) {
      const ch = safeInput.chaptersResult.chapters[i];
      rawBoundaries.push({
        title: cleanChapterLabel(ch.title, `Bölüm ${i + 1}`),
        startSec: Math.max(0, ch.origStartSec),
      });
    }
  } else if (spans.length > 0) {
    let lastChapterKey = '';
    for (let i = 0; i < spans.length; i++) {
      const raw = spans[i].raw;
      const explicitTitle = normalizeBriefText(raw.chapterTitle || raw.chapter_title);
      const chapterTag =
        raw.chapter !== undefined && raw.chapter !== null && String(raw.chapter).trim() !== ''
          ? String(raw.chapter).trim()
          : '';
      const isStart = Boolean(raw.isChapterStart || raw.is_chapter_start || explicitTitle);
      if (isStart) {
        const label = cleanChapterLabel(
          explicitTitle || (chapterTag ? `Bölüm ${chapterTag}` : raw.cleanTitle || raw.title || ''),
          `Bölüm ${rawBoundaries.length + 1}`
        );
        rawBoundaries.push({ title: label, startSec: spans[i].origStartSec });
        lastChapterKey = chapterTag || label;
      } else if (chapterTag && chapterTag !== lastChapterKey) {
        const label = /^\d+$/.test(chapterTag)
          ? `Bölüm ${chapterTag}`
          : cleanChapterLabel(chapterTag, `Bölüm ${rawBoundaries.length + 1}`);
        rawBoundaries.push({ title: label, startSec: spans[i].origStartSec });
        lastChapterKey = chapterTag;
      }
    }
  }

  // Deduplicate close boundaries
  const mergedBoundaries: Array<{ title: string; startSec: number }> = [];
  for (const b of rawBoundaries.sort((a, b) => a.startSec - b.startSec)) {
    const prev = mergedBoundaries[mergedBoundaries.length - 1];
    if (prev && Math.abs(b.startSec - prev.startSec) < 0.5) {
      if (b.title.length > prev.title.length) prev.title = b.title;
      continue;
    }
    mergedBoundaries.push({ ...b });
  }

  // If first chapter starts noticeably after 0s and earlier content exists, capture Cold Open / Giriş
  if (mergedBoundaries.length > 0 && mergedBoundaries[0].startSec > 5) {
    const hasEarlyContent =
      spans.some((sp) => sp.origStartSec < mergedBoundaries[0].startSec - 1) ||
      segments.some((sg) => sg.start < mergedBoundaries[0].startSec - 1);
    if (hasEarlyContent) {
      mergedBoundaries.unshift({ title: 'Giriş / Kanca', startSec: 0 });
    }
  }

  // Fallback when no chapter markers exist: split evenly into up to 3 balanced acts (Giriş / Gelişme / Final)
  if (mergedBoundaries.length === 0) {
    const hasTimedContent = spans.length > 0 || segments.length > 0;
    if (hasTimedContent) {
      const unitCount = spans.length > 0 ? spans.length : segments.length;
      const actCount = unitCount >= 6 ? 3 : unitCount >= 2 ? 2 : 1;
      const actLabels =
        actCount === 3
          ? ['Bölüm 1 (Giriş)', 'Bölüm 2 (Gelişme)', 'Bölüm 3 (Final)']
          : actCount === 2
            ? ['Bölüm 1 (Giriş)', 'Bölüm 2 (Final)']
            : ['Genel Akış'];
      for (let i = 0; i < actCount; i++) {
        mergedBoundaries.push({
          title: actLabels[i],
          startSec: (totalSec * i) / actCount,
        });
      }
    } else if (scriptText) {
      const actCount = scriptText.length >= 450 ? 3 : 1;
      const actLabels =
        actCount === 3
          ? ['Bölüm 1 (Giriş)', 'Bölüm 2 (Gelişme)', 'Bölüm 3 (Final)']
          : ['Genel Anlatı'];
      for (let i = 0; i < actCount; i++) {
        mergedBoundaries.push({
          title: actLabels[i],
          startSec: i,
        });
      }
    }
  }

  const buckets: ChapterBucket[] = mergedBoundaries.map((b, idx) => ({
    title: b.title,
    startSec: b.startSec,
    endSec: idx + 1 < mergedBoundaries.length ? mergedBoundaries[idx + 1].startSec : totalSec + 1,
    sceneTitles: [],
    excerpts: [],
  }));

  if (buckets.length === 0) {
    headerLines.push(
      '- İçerik Özeti: Sahne veya transkript detayı sağlanmadı; yalnızca proje başlığı ve bölüm planına sadık kal, belgeselde geçmeyen uydurma bilgi ekleme.'
    );
    return trimAtWordBoundary(headerLines.join('\n'), maxChars);
  }

  const findBucketIndex = (tSec: number): number => {
    for (let i = buckets.length - 1; i >= 0; i--) {
      if (tSec >= buckets[i].startSec - 0.15) return i;
    }
    return 0;
  };

  // 2) Populate buckets from scenes
  for (const sp of spans) {
    const mid = sp.origStartSec + sp.durationSec * 0.25;
    const bIdx = findBucketIndex(mid);
    const bucket = buckets[bIdx];
    const title = normalizeBriefText(sp.raw.cleanTitle || sp.raw.title);
    const excerpt = normalizeBriefText(
      sp.raw.matchedExcerpt || sp.raw.transcriptSnippet || sp.raw.text
    );
    if (title) bucket.sceneTitles.push(title);
    if (excerpt) bucket.excerpts.push(excerpt);
  }

  // 3) Populate buckets from transcript segments
  for (const seg of segments) {
    const mid = (seg.start + seg.end) / 2;
    const bIdx = findBucketIndex(mid);
    buckets[bIdx].excerpts.push(seg.text);
  }

  // 4) Populate any empty bucket from proportional scriptText slices (guarantees start, middle, final)
  if (scriptText) {
    const sentences = scriptText
      .split(/(?<=[.!?…])\s+/u)
      .map((s) => s.trim())
      .filter(Boolean);
    const units = sentences.length >= buckets.length ? sentences : null;

    for (let i = 0; i < buckets.length; i++) {
      if (buckets[i].excerpts.length > 0) continue;
      if (units) {
        const sIdx = Math.floor((i * units.length) / buckets.length);
        const eIdx = Math.max(sIdx + 1, Math.floor(((i + 1) * units.length) / buckets.length));
        buckets[i].excerpts.push(units.slice(sIdx, eIdx).join(' '));
      } else {
        const startPos = Math.floor((i * scriptText.length) / buckets.length);
        const endPos = Math.floor(((i + 1) * scriptText.length) / buckets.length);
        const slice = scriptText.slice(startPos, endPos).trim();
        if (slice) buckets[i].excerpts.push(slice);
      }
    }
  }

  // 5) Build balanced per-chapter lines strictly within character budget
  const headerText = headerLines.join('\n');
  const remainingBudget = Math.max(200, maxChars - headerText.length - 1);
  const perBucketBudget = Math.max(
    80,
    Math.floor((remainingBudget - Math.max(0, buckets.length - 1)) / buckets.length)
  );

  const chapterLines: string[] = [];

  for (const bucket of buckets) {
    const uniqueExcerpts = dedupeSnippets(bucket.excerpts);
    const uniqueTitles = dedupeSnippets(bucket.sceneTitles);
    const concreteTerms = extractConcreteTerms(
      [bucket.title, ...uniqueTitles, ...uniqueExcerpts],
      5
    );

    const prefix = `- **${trimAtWordBoundary(bucket.title, 48)}**: `;
    const bodyBudget = Math.max(36, perBucketBudget - prefix.length);

    // Pick balanced excerpts from within the chapter (opening + middle/closing if multiple)
    let chosenNarrative = '';
    if (uniqueExcerpts.length === 1) {
      chosenNarrative = uniqueExcerpts[0];
    } else if (uniqueExcerpts.length === 2) {
      chosenNarrative = `${uniqueExcerpts[0]} ${uniqueExcerpts[1]}`;
    } else if (uniqueExcerpts.length >= 3) {
      const first = uniqueExcerpts[0];
      const mid = uniqueExcerpts[Math.floor(uniqueExcerpts.length / 2)];
      const last = uniqueExcerpts[uniqueExcerpts.length - 1];
      chosenNarrative = dedupeSnippets([first, mid, last]).join(' · ');
    }

    // Add distinct scene titles not already mentioned in the narrative
    const foldedNarrative = foldForDedupe(chosenNarrative);
    const extraTitles = uniqueTitles
      .filter((t) => {
        const ft = foldForDedupe(t);
        return ft.length >= 3 && !foldedNarrative.includes(ft);
      })
      .slice(0, 3);

    let coreText = chosenNarrative;
    if (!coreText && extraTitles.length > 0) {
      coreText = extraTitles.join(' · ');
    } else if (coreText && extraTitles.length > 0 && coreText.length < Math.floor(bodyBudget * 0.55)) {
      coreText = `${coreText} (${extraTitles.join(', ')})`;
    }

    if (!coreText) {
      coreText = 'Bölüm başlığına paralel anlatı akışı.';
    }

    // Reserve compact entity tag if concrete terms add evidence not already verbatim
    const missingTerms = concreteTerms.filter(
      (term) => !foldForDedupe(coreText).includes(foldForDedupe(term))
    );
    const termsToShow = (missingTerms.length > 0 ? missingTerms : concreteTerms).slice(0, 4);
    const tagSuffix = termsToShow.length > 0 ? ` [${termsToShow.join(', ')}]` : '';

    let lineBody: string;
    if (tagSuffix && bodyBudget >= tagSuffix.length + 48) {
      const narrativeBudget = bodyBudget - tagSuffix.length;
      lineBody = `${trimAtWordBoundary(coreText, narrativeBudget)}${tagSuffix}`;
    } else {
      lineBody = trimAtWordBoundary(coreText, bodyBudget);
    }

    chapterLines.push(`${prefix}${lineBody}`);
  }

  let combined = `${headerText}\n${chapterLines.join('\n')}`;
  if (combined.length > maxChars) {
    // Secondary proportional shrink across all chapter lines (still never dropping the final chapter!)
    const over = combined.length - maxChars;
    const shrinkEach = Math.ceil(over / Math.max(1, chapterLines.length)) + 1;
    const tightened = chapterLines.map((line) =>
      trimAtWordBoundary(line, Math.max(60, line.length - shrinkEach))
    );
    combined = `${headerText}\n${tightened.join('\n')}`;
    if (combined.length > maxChars) {
      combined = trimAtWordBoundary(combined, maxChars);
    }
  }

  return combined;
}

/**
 * Compiles a zero-quota, zero-placeholder Neon High Master Prompt combining
 * `harnesses/06_youtube_packager.md`, project title, exact `00:00` chapters,
 * Cold Open hook summary, automatic 0-quota documentary content & evidence brief,
 * and optional director focus note.
 */
export function buildYoutubePackagerPrompt(
  input: YoutubePackagerPromptInput,
  options?: { harnessesDir?: string }
): CompiledYoutubePackagerPromptResult {
  const projectTitle = String(input.projectTitle || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260);
  if (!projectTitle) {
    throw new Error('Proje başlığı / belgesel konusu zorunludur.');
  }

  const scenes = Array.isArray(input.scenes) ? input.scenes : [];
  const chaptersResult =
    input.precomputedChapters ?? computeYoutubeChapters(scenes, input.chapterOptions);

  const explicitHook = String(input.coldOpenSummary || '').replace(/\s+/g, ' ').trim().slice(0, 800);
  const coldOpenSummary =
    explicitHook ||
    extractColdOpenSummary(scenes) ||
    'Cold Open kanca metni henüz eklenmemiş; proje başlığı ve bölüm akışından en güçlü merak boşluğunu çıkar.';

  const focusNote = String(input.focusNote || '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, YOUTUBE_PACKAGER_NOTES_MAX_CHARS);

  const contentBrief = buildDocumentaryContentBrief({
    scenes,
    chapterTitles: input.chapterOptions?.chapterTitles,
    chaptersResult,
    transcript: input.transcript,
    transcriptSegments: input.transcriptSegments,
    scriptText: input.scriptText,
    eraAnchor: input.eraAnchor,
  });

  const harness = loadHarness('youtube_packager', undefined, {
    ...(options?.harnessesDir ? { baseDir: options.harnessesDir } : {}),
  });

  const placementLabel =
    chaptersResult.effectiveIntroPlacement === 'after_hook'
      ? `Cold Open Sonrası (after_hook · +${chaptersResult.effectiveIntroDurationSec}s intro @ ${formatYoutubeTimestamp(chaptersResult.hookEndOrigSec)})`
      : chaptersResult.effectiveIntroDurationSec > 0
        ? `Video Başı (start · +${chaptersResult.effectiveIntroDurationSec}s intro)`
        : 'İntro Yok';

  const durationFormatted = formatYoutubeTimestamp(chaptersResult.totalFinalDurationSec);

  const paramLines: string[] = [
    '## YAYIN PAKETİ SİPARİŞ PARAMETRELERİ',
    `- Belgesel Proje Başlığı / Konu: ${projectTitle}`,
    `- Final Video Süresi (Tahmini): ${durationFormatted} · İntro Yerleşimi: ${placementLabel} · Bölüm Nefes Boşluğu: ${chaptersResult.chapterPauseSec}s`,
    `- Görsel Üretim Motoru (Thumbnail): Nano Banana 3 (gemini-nano-banana-3, öncelikli; Nano Banana 2.1 güvenli yedek)`,
    `- Cold Open Kanca Özeti: ${coldOpenSummary}`,
    '',
    '### OTOMATİK HESAPLANAN KESİN YOUTUBE BÖLÜM ZAMAN DAMGALARI (DEĞİŞTİRMEDEN KULLAN)',
    chaptersResult.formattedText,
    '',
    contentBrief,
  ];

  if (focusNote) {
    paramLines.push('', `### YÖNETMEN ODAK NOTU\n${focusNote}`);
  }

  paramLines.push(
    '',
    'TESLİM TALİMATI: Yukarıdaki BELGESEL İÇERİK & KANIT ÖZETİ bloğuna sıkı sıkıya sadık kalarak (uydurma bilgi eklemeden), Saygı & Merak Altın Çizgisi ve Kutuplaşma Kalkanına uyarak (hakaret/karikatür/provokasyon ve "X vs Y" çatışma dili YASAK; tarihsel/bilimsel çelişki, belge/tablet, keşif ve ortak entelektüel soru odaklı) 5 başlık (50–65 karakter), 3 adet sade tek-odaklı Nano Banana 3 16:9 İngilizce thumbnail promptu (+ maks 2–3 kelimelik mobil-okunur Türkçe kapak metni + net font stili ve ekrandaki tam yerleştirme konumu), 0 HASHTAG içeren kompakt açıklama (en fazla 2–3 giriş cümlesi + yukarıdaki kesin 00:00 bölüm zaman damgaları tek saniye değiştirilmeden + tek parça 5–7 güvenilir akademik/tarihsel kaynak + 2 satırlık yasal & YZ şeffaflık notu), 15 etiket (# işaretsiz), 2026 YouTube Studio "Değiştirilmiş veya sentetik içerik" kontrol notu ve son olarak 💬 Sabitlenecek İlk Yorum (1–2 cümle, saygılı ve kutuplaştırmayan) önerisini eksiksiz üret.'
  );

  const prompt = `${harness}\n\n${paramLines.join('\n')}`.trim();

  return {
    prompt,
    estimatedPromptTokens: Math.ceil(prompt.length / 4),
    projectTitle,
    coldOpenSummary,
    contentBrief,
    chaptersResult,
  };
}

function stripWrappingCodeFence(raw: string): string {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/^```(?:[a-z0-9_-]+)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : trimmed;
}

/**
 * Generates the YouTube Publish & CTR Package inside the studio using the centralized LLM invoker.
 * Strictly enforces `allowFlashFallback: false` (gemini-4-hydrogen -> Colab qwen4:latest ONLY).
 */
export async function generateYoutubePackageWithAi(params: {
  input: YoutubePackagerPromptInput;
  llmInvoker: YoutubePackagerLlmInvoker;
  harnessesDir?: string;
  signal?: AbortSignal;
}): Promise<GenerateYoutubePackageResult> {
  const compiled = buildYoutubePackagerPrompt(params.input, {
    ...(params.harnessesDir ? { harnessesDir: params.harnessesDir } : {}),
  });

  const harnessSystemInstruction = loadHarness('youtube_packager', undefined, {
    ...(params.harnessesDir ? { baseDir: params.harnessesDir } : {}),
  });

  const paramsMarker = '## YAYIN PAKETİ SİPARİŞ PARAMETRELERİ';
  const markerIdx = compiled.prompt.indexOf(paramsMarker);
  const userPrompt =
    markerIdx >= 0 ? compiled.prompt.slice(markerIdx).trim() : compiled.prompt;

  try {
    const res = await params.llmInvoker({
      systemInstruction: harnessSystemInstruction,
      prompt: userPrompt,
      label: 'youtube-packager:generate',
      allowFlashFallback: YOUTUBE_PACKAGER_ALLOW_FLASH_FALLBACK,
      maxTokens: 4096,
      hydrogenTimeoutMs: YOUTUBE_PACKAGER_HYDROGEN_TIMEOUT_MS,
      colabTimeoutMs: YOUTUBE_PACKAGER_COLAB_TIMEOUT_MS,
      signal: params.signal,
    });

    const packageText = stripWrappingCodeFence(res.text || '');
    if (!packageText) {
      throw new Error(`Model boş yayın paketi döndürdü. ${YOUTUBE_PACKAGER_NEON_HIGH_SUGGESTION}`);
    }

    return {
      packageText,
      modelUsed: res.modelUsed || 'gemini-4-hydrogen',
      projectTitle: compiled.projectTitle,
      chaptersResult: compiled.chaptersResult,
    };
  } catch (err) {
    const rawMsg =
      err instanceof Error ? err.message : String(err || 'YouTube yayın paketi üretilemedi.');
    const withHint = rawMsg.includes('Neon High')
      ? rawMsg
      : `${rawMsg} ${YOUTUBE_PACKAGER_NEON_HIGH_SUGGESTION}`;
    const wrapped = new Error(withHint) as Error & { code?: string };
    const origCode = (err as { code?: string } | null)?.code;
    if (typeof origCode === 'string' && origCode) {
      wrapped.code = origCode;
    }
    throw wrapped;
  }
}
