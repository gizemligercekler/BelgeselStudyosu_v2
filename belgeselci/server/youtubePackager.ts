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
  isChapterStart?: boolean;
  is_chapter_start?: boolean;
  chapterTitle?: string;
  chapter_title?: string;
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
}

export interface CompiledYoutubePackagerPromptResult {
  prompt: string;
  estimatedPromptTokens: number;
  projectTitle: string;
  coldOpenSummary: string;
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

/**
 * Compiles a zero-quota, zero-placeholder Neon High Master Prompt combining
 * `harnesses/06_youtube_packager.md`, project title, exact `00:00` chapters,
 * Cold Open hook summary, and optional director focus note.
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
  ];

  if (focusNote) {
    paramLines.push('', `### YÖNETMEN ODAK NOTU\n${focusNote}`);
  }

  paramLines.push(
    '',
    'TESLİM TALİMATI: Saygı & Merak Altın Çizgisine uyarak (hakaret/karikatür/provokasyon YASAK; tarihsel çelişki, belge/tablet, keşif ve entelektüel soru odaklı) 5 başlık (50–65 karakter), 3 adet sade tek-odaklı Nano Banana 3 16:9 İngilizce thumbnail promptu (+ maks 2–3 kelimelik mobil-okunur Türkçe kapak metni + net font stili ve ekrandaki tam yerleştirme konumu), 0 HASHTAG içeren kompakt açıklama (en fazla 2–3 giriş cümlesi + yukarıdaki kesin 00:00 bölüm zaman damgaları tek saniye değiştirilmeden + tek parça 5–7 güvenilir akademik/tarihsel kaynak + 2 satırlık yasal & YZ şeffaflık notu), 15 etiket (# işaretsiz) ve 2026 YouTube Studio "Değiştirilmiş veya sentetik içerik" kontrol notunu eksiksiz üret.'
  );

  const prompt = `${harness}\n\n${paramLines.join('\n')}`.trim();

  return {
    prompt,
    estimatedPromptTokens: Math.ceil(prompt.length / 4),
    projectTitle,
    coldOpenSummary,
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
