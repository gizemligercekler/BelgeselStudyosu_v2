/**
 * Belgesel Stüdyosu v5.2.21 — Tek Tıkla YouTube Bölüm Zaman Damgası Üreticisi (`youtubeChapters.ts`)
 *
 * Saf, deterministik, 0-kota yardımcı:
 * - Her zaman `00:00 Giriş` (veya ilk bölüm 00:00'da başlıyorsa onun başlığı) ile başlar.
 * - Video `< 1 saat` iken `MM:SS`, `>= 1 saat` (`>= 3600s`) iken `H:MM:SS` biçimlendirir.
 * - YouTube kuralı gereği `< 10 sn` aralıklı sıkışık bölümleri ve ardışık tekrar başlıkları temizler,
 *   `< 3` bölüm durumunda bilgilendirici Türkçe uyarı ekler.
 */

export const YOUTUBE_CHAPTER_MIN_GAP_SEC = 10;
export const YOUTUBE_CHAPTER_MIN_COUNT = 3;

export interface YouTubeChapterSceneLike {
  startSec?: number;
  endSec?: number;
  startTime?: number;
  endTime?: number;
  durationSec?: number;
  title?: string;
  cleanTitle?: string;
  chapterTitle?: string;
  chapter_title?: string;
  isChapterStart?: boolean;
  is_chapter_start?: boolean;
  chapterPause?: boolean | number;
  chapter_pause?: boolean | number;
}

export interface YouTubeChapterMarkerLike {
  id?: string;
  title: string;
  startSec: number;
  eyebrow?: string;
}

export interface FormatYouTubeChaptersOptions {
  chapterTitles?: readonly YouTubeChapterMarkerLike[];
  totalDurationSec?: number;
  introLabel?: string;
  minGapSec?: number;
}

export interface FormattedYouTubeChapter {
  timestamp: string;
  startSec: number;
  title: string;
}

export interface FormatYouTubeChaptersResult {
  text: string;
  chapters: FormattedYouTubeChapter[];
  hasHoursFormat: boolean;
  isYouTubeValid: boolean;
  skippedShortGapCount: number;
  skippedDuplicateCount: number;
  warnings: string[];
}

function cleanYouTubeChapterTitle(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .replace(/\r?\n/g, ' ')
    .replace(/^#{1,6}\s*/, '')
    .replace(/^\*{1,2}|\*{1,2}$/g, '')
    .replace(/^\[B[ÖO]L[ÜU]M\s+BA[ŞS]I\s*[:\-–—]?\s*([^\]]*)\]$/iu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || fallback).slice(0, 100);
}

function normalizeTitleForDedupe(title: string): string {
  return title
    .toLocaleLowerCase('tr-TR')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Formats a timestamp for YouTube chapter descriptions:
 * - `0` -> `'00:00'` (unless `forceHours` is explicitly true)
 * - `< 3600s` (when `!forceHours`) -> `MM:SS` (e.g. `01:42`, `59:59`)
 * - `>= 3600s` (or `forceHours`) -> `H:MM:SS` (e.g. `1:00:00`, `1:14:08`)
 */
export function formatYouTubeTimestamp(seconds: number, forceHours = false): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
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
 * Deterministically builds a copy-ready YouTube Chapter list (`00:00 Giriş\n01:42 ...`)
 * from either explicit `options.chapterTitles` or scene chapter markers.
 */
export function formatYouTubeChapters(
  scenes: readonly YouTubeChapterSceneLike[],
  options?: FormatYouTubeChaptersOptions
): FormatYouTubeChaptersResult {
  const safeScenes = Array.isArray(scenes) ? scenes : [];
  const introLabel = cleanYouTubeChapterTitle(options?.introLabel || 'Giriş', 'Giriş');
  const minGapSec =
    typeof options?.minGapSec === 'number' && Number.isFinite(options.minGapSec) && options.minGapSec >= 0
      ? options.minGapSec
      : YOUTUBE_CHAPTER_MIN_GAP_SEC;

  interface RawMarker {
    startSec: number;
    title: string;
  }

  const rawMarkers: RawMarker[] = [];
  let maxObservedSec =
    typeof options?.totalDurationSec === 'number' && Number.isFinite(options.totalDurationSec)
      ? Math.max(0, options.totalDurationSec)
      : 0;

  // Walk scenes once to compute total duration and (if needed) collect scene-embedded chapter markers
  const sceneEmbeddedMarkers: RawMarker[] = [];
  let cursorSec = 0;

  for (let i = 0; i < safeScenes.length; i++) {
    const sc = safeScenes[i] || {};
    const startRaw =
      typeof sc.startSec === 'number' && Number.isFinite(sc.startSec)
        ? sc.startSec
        : typeof sc.startTime === 'number' && Number.isFinite(sc.startTime)
          ? sc.startTime
          : cursorSec;
    const endRaw =
      typeof sc.endSec === 'number' && Number.isFinite(sc.endSec)
        ? sc.endSec
        : typeof sc.endTime === 'number' && Number.isFinite(sc.endTime)
          ? sc.endTime
          : typeof sc.durationSec === 'number' && Number.isFinite(sc.durationSec) && sc.durationSec > 0
            ? startRaw + sc.durationSec
            : startRaw;

    const start = Math.max(0, startRaw);
    const end = Math.max(start, endRaw);
    cursorSec = Math.max(cursorSec, end);
    if (end > maxObservedSec) maxObservedSec = end;

    const explicitTitle = sc.chapterTitle || sc.chapter_title;
    const hasPauseFlag =
      sc.chapterPause === true ||
      sc.chapter_pause === true ||
      (typeof sc.chapterPause === 'number' && sc.chapterPause > 0) ||
      (typeof sc.chapter_pause === 'number' && sc.chapter_pause > 0);
    const isChapter = Boolean(sc.isChapterStart || sc.is_chapter_start || explicitTitle || hasPauseFlag);

    if (isChapter) {
      const title = cleanYouTubeChapterTitle(
        String(explicitTitle || sc.cleanTitle || sc.title || ''),
        `Bölüm ${sceneEmbeddedMarkers.length + 1}`
      );
      sceneEmbeddedMarkers.push({ startSec: start, title });
    }
  }

  const explicitChapterTitles = Array.isArray(options?.chapterTitles)
    ? options!.chapterTitles.filter(
        (ch) => ch && typeof ch.startSec === 'number' && Number.isFinite(ch.startSec)
      )
    : [];

  if (explicitChapterTitles.length > 0) {
    for (let i = 0; i < explicitChapterTitles.length; i++) {
      const ch = explicitChapterTitles[i];
      const start = Math.max(0, ch.startSec);
      if (start > maxObservedSec) maxObservedSec = start;
      rawMarkers.push({
        startSec: start,
        title: cleanYouTubeChapterTitle(ch.title, `Bölüm ${i + 1}`),
      });
    }
  } else {
    rawMarkers.push(...sceneEmbeddedMarkers);
  }

  rawMarkers.sort((a, b) => a.startSec - b.startSec);

  const warnings: string[] = [];
  let skippedShortGapCount = 0;
  let skippedDuplicateCount = 0;

  const accepted: Array<{ startSec: number; title: string }> = [];

  if (rawMarkers.length === 0) {
    accepted.push({ startSec: 0, title: introLabel });
  } else {
    const first = rawMarkers[0];
    if (first.startSec <= 0.5) {
      accepted.push({ startSec: 0, title: first.title });
    } else {
      accepted.push({ startSec: 0, title: introLabel });
      if (first.startSec < minGapSec) {
        skippedShortGapCount += 1;
      } else if (normalizeTitleForDedupe(first.title) === normalizeTitleForDedupe(introLabel)) {
        skippedDuplicateCount += 1;
      } else {
        accepted.push({ startSec: first.startSec, title: first.title });
      }
    }

    for (let i = 1; i < rawMarkers.length; i++) {
      const marker = rawMarkers[i];
      const prev = accepted[accepted.length - 1];
      if (marker.startSec - prev.startSec < minGapSec) {
        skippedShortGapCount += 1;
        continue;
      }
      if (normalizeTitleForDedupe(marker.title) === normalizeTitleForDedupe(prev.title)) {
        skippedDuplicateCount += 1;
        continue;
      }
      accepted.push({ startSec: marker.startSec, title: marker.title });
    }
  }

  const hasHoursFormat =
    maxObservedSec >= 3600 || accepted.some((item) => item.startSec >= 3600);

  const chapters: FormattedYouTubeChapter[] = accepted.map((item, idx) => ({
    // Line 1 is ALWAYS `00:00` (YouTube canonical anchor), subsequent entries >= 3600s use `H:MM:SS`
    timestamp: idx === 0 ? '00:00' : formatYouTubeTimestamp(item.startSec, hasHoursFormat && item.startSec >= 3600),
    startSec: Math.floor(item.startSec + 1e-4),
    title: item.title,
  }));

  if (skippedShortGapCount > 0) {
    warnings.push(
      `YouTube kuralı (< ${minGapSec} sn aralık) nedeniyle ${skippedShortGapCount} yakın bölüm atlandı.`
    );
  }
  if (skippedDuplicateCount > 0) {
    warnings.push(`Ardışık tekrar eden ${skippedDuplicateCount} bölüm başlığı temizlendi.`);
  }
  if (chapters.length < YOUTUBE_CHAPTER_MIN_COUNT) {
    warnings.push(
      `YouTube otomatik bölüm çubuğu için en az ${YOUTUBE_CHAPTER_MIN_COUNT} bölüm gerekir (mevcut: ${chapters.length}).`
    );
  }

  const text = chapters.map((c) => `${c.timestamp} ${c.title}`).join('\n');

  return {
    text,
    chapters,
    hasHoursFormat,
    isYouTubeValid: chapters.length >= YOUTUBE_CHAPTER_MIN_COUNT,
    skippedShortGapCount,
    skippedDuplicateCount,
    warnings,
  };
}
