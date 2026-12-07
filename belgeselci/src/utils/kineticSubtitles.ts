import {
  ChapterTitleEntry,
  KineticSubtitleMode,
  TimelineScene,
  TranscriptSegment,
} from '../types/editor';

export interface KineticWordToken {
  text: string;
  startSec: number;
  endSec: number;
  segmentIndex: number;
}

export interface KineticCueGroup {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  words: KineticWordToken[];
  segmentIndex: number;
  sceneIndex: number;
  highlightScore: number;
  highlightReasons: string[];
  isHighlight: boolean;
}

export interface KineticSubtitleBuildOptions {
  mode: KineticSubtitleMode;
  scenes?: TimelineScene[];
  chapterTitles?: ChapterTitleEntry[];
  /** Avoid colliding with the opening window of lower-left chapter titles in highlights mode (default 4.0s). */
  chapterAvoidWindowSec?: number;
  /** Minimum spacing between consecutive highlight groups in seconds (default 6.0s). */
  minHighlightGapSec?: number;
  /** Maximum words per single-line documentary cue group (default 6). */
  maxWordsPerGroup?: number;
  /** Minimum preferred words per cue group (default 3). */
  minWordsPerGroup?: number;
  /** Maximum characters per single-line cue group (default 42). */
  maxCharsPerGroup?: number;
}

export interface KineticAssOptions {
  fontName?: string;
  fontSize?: number;
  /** Calm word color in #RRGGBB (default #E8E6DF off-white). */
  baseColorHex?: string;
  /** Active spoken word color in #RRGGBB (default #F5C451 warm documentary gold). */
  activeColorHex?: string;
  /** Active spoken word scale percentage (default 112 -> \fscx112\fscy112). */
  activeScalePct?: number;
  /** Bottom vertical margin in 1080p pixels (default 68; clear of lower-left chapters.ass). */
  marginV?: number;
}

export interface ActiveKineticPreviewState {
  group: KineticCueGroup;
  activeWordIndex: number; // -1 during inter-word silence/pause within group
}

export interface ExtractedTimedWordsResult {
  words: KineticWordToken[];
  hasNativeWordTimestamps: boolean;
}

const SENTENCE_END_RE = /[.!?…]["'”’)\]]*$/;
const CLAUSE_BREAK_RE = /[,;:]["'”’)\]]*$/;
const QUOTE_CHAR_RE = /["“”«»]/;
const TURKISH_CONJUNCTIONS = new Set([
  've',
  'veya',
  'ama',
  'fakat',
  'ancak',
  'çünkü',
  'oysa',
  'lakin',
  'ile',
  'ki',
  'hatta',
  'fakat',
  'yahut',
]);

const DIALOGUE_VERB_RE =
  /\b(dedi|söyledi|haykırdı|fısıldadı|emretti|yazıyordu|anlattı|ilan etti|seslendi|buyurdu)\b/i;
const QUESTION_WORD_RE =
  /(\?|(\b(neden|niçin|niye|nasıl|acaba|kimdi|neydi|hangi|gerçekten mi|mıydı|miydi|muydu|müydü)\b))/i;
const DATE_NUMBER_STAT_RE =
  /(m\.?\s*ö\.?|m\.?\s*s\.?|%|yüzde|\b\d+(?:[.,]\d+)?\b|\b(bin|milyon|milyar|yüzyıl|asır|yıl önce|kilometre|metre|ton|kat daha)\b)/i;
const EMPHASIS_KEYWORD_RE =
  /([!…]|\b(ilk kez|tarihte ilk|en eski|en büyük|en gizemli|insanlık|gizem|sır|mucize|devrim|imkansız|inanılmaz|tamamen|asla|kayıp|keşif|kanıt|felaket|değiştirdi|yok oldu|sıradışı|olağanüstü|tarihi)\b)/i;

function roundMs(sec: number): number {
  return Math.round(Math.max(0, sec) * 1000) / 1000;
}

function normalizeWordForCheck(token: string): string {
  return token
    .toLocaleLowerCase('tr-TR')
    .replace(/^[^a-zçğıöşü0-9]+|[^a-zçğıöşü0-9]+$/gi, '');
}

function computeWordWeight(token: string): number {
  const alnum = token.replace(/[^a-zA-Z0-9çğıöşüÇĞİÖŞÜ]/g, '');
  let weight = Math.max(2, alnum.length);
  if (SENTENCE_END_RE.test(token)) {
    weight += 2.2;
  } else if (CLAUSE_BREAK_RE.test(token)) {
    weight += 1.3;
  }
  return weight;
}

/**
 * Extracts word-level timestamps from transcript segments.
 * - Uses native Deepgram `words[]` timestamps with millisecond precision when available.
 * - Automatically falls back to deterministic character-length weighted 0-AI interpolation
 *   for legacy segment-only transcripts or imported `.SRT` files.
 */
export function extractTimedWordsFromSegments(
  segments: TranscriptSegment[]
): ExtractedTimedWordsResult {
  const words: KineticWordToken[] = [];
  let hasNativeWordTimestamps = false;

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    const seg = segments[segIdx];
    if (!seg) continue;

    const segStart = Number.isFinite(seg.startSec) ? Math.max(0, seg.startSec) : 0;
    const segEnd = Number.isFinite(seg.endSec) ? Math.max(segStart + 0.05, seg.endSec) : segStart + 0.5;

    const nativeWords = Array.isArray(seg.words) ? seg.words : [];
    const validNative: KineticWordToken[] = [];

    for (const w of nativeWords) {
      if (!w) continue;
      const text = String(w.punctuated_word || w.word || '').trim();
      const rawStart = Number(w.start);
      const rawEnd = Number(w.end);
      if (!text || !Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
      const startSec = roundMs(Math.max(0, rawStart));
      const endSec = roundMs(Math.max(startSec + 0.04, rawEnd));
      validNative.push({
        text,
        startSec,
        endSec,
        segmentIndex: segIdx,
      });
    }

    if (validNative.length > 0) {
      hasNativeWordTimestamps = true;
      words.push(...validNative);
      continue;
    }

    // 0-AI deterministic character-length weighted interpolation fallback
    const cleanText = String(seg.text || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleanText) continue;

    const rawTokens = cleanText.split(' ').filter(Boolean);
    if (rawTokens.length === 0) continue;

    const weights = rawTokens.map(computeWordWeight);
    const totalWeight = weights.reduce((sum, v) => sum + v, 0) || rawTokens.length;
    const totalDur = Math.max(0.08 * rawTokens.length, segEnd - segStart);

    let cursor = segStart;
    for (let i = 0; i < rawTokens.length; i++) {
      const share = (weights[i] / totalWeight) * totalDur;
      const nextCursor = i === rawTokens.length - 1 ? segStart + totalDur : cursor + share;
      const wStart = roundMs(cursor);
      const wEnd = roundMs(Math.max(wStart + 0.04, nextCursor));
      words.push({
        text: rawTokens[i],
        startSec: wStart,
        endSec: wEnd,
        segmentIndex: segIdx,
      });
      cursor = nextCursor;
    }
  }

  // Enforce strict chronological order and non-overlapping boundaries across all words
  words.sort((a, b) => a.startSec - b.startSec || a.segmentIndex - b.segmentIndex);

  for (let i = 0; i < words.length; i++) {
    const cur = words[i];
    if (i > 0) {
      const prev = words[i - 1];
      if (cur.startSec < prev.endSec) {
        if (cur.startSec > prev.startSec + 0.04) {
          prev.endSec = cur.startSec;
        } else {
          cur.startSec = prev.endSec;
        }
      }
    }
    if (cur.endSec <= cur.startSec) {
      cur.endSec = roundMs(cur.startSec + 0.04);
    }
  }

  return { words, hasNativeWordTimestamps };
}

function splitWordsIntoUtterances(words: KineticWordToken[]): KineticWordToken[][] {
  if (words.length === 0) return [];
  const utterances: KineticWordToken[][] = [];
  let current: KineticWordToken[] = [];

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (current.length > 0) {
      const prev = current[current.length - 1];
      const gap = w.startSec - prev.endSec;
      const segmentChanged = w.segmentIndex !== prev.segmentIndex;
      if (
        SENTENCE_END_RE.test(prev.text) ||
        gap >= 0.72 ||
        (segmentChanged && gap >= 0.35 && CLAUSE_BREAK_RE.test(prev.text))
      ) {
        utterances.push(current);
        current = [];
      }
    }
    current.push(w);
  }

  if (current.length > 0) {
    utterances.push(current);
  }

  return utterances;
}

function joinWordsText(words: KineticWordToken[]): string {
  return words.map((w) => w.text).join(' ');
}

function partitionUtteranceIntoCleanChunks(
  utterance: KineticWordToken[],
  minWords: number,
  maxWords: number,
  maxChars: number
): KineticWordToken[][] {
  const n = utterance.length;
  if (n === 0) return [];
  if (n <= maxWords && joinWordsText(utterance).length <= maxChars) {
    return [utterance];
  }

  const chunks: KineticWordToken[][] = [];
  let idx = 0;

  while (idx < n) {
    const remaining = n - idx;
    const remSlice = utterance.slice(idx);
    if (remaining <= maxWords && joinWordsText(remSlice).length <= maxChars) {
      chunks.push(remSlice);
      break;
    }

    // Determine maximum count that fits within maxWords & maxChars
    let maxFit = 1;
    let charLen = utterance[idx].text.length;
    for (let k = 2; k <= Math.min(maxWords, remaining); k++) {
      const nextLen = charLen + 1 + utterance[idx + k - 1].text.length;
      if (nextLen > maxChars) break;
      charLen = nextLen;
      maxFit = k;
    }

    // Avoid leaving a 1-word orphan when possible
    let upperBound = maxFit;
    if (remaining - upperBound === 1 && upperBound >= 3) {
      upperBound = Math.max(2, Math.ceil(remaining / 2));
    }

    const lowerBound = Math.min(minWords, upperBound);
    let bestCut = upperBound;
    let bestScore = -Infinity;

    for (let k = lowerBound; k <= upperBound; k++) {
      const tailLen = remaining - k;
      if (tailLen === 1 && upperBound >= 3) {
        continue;
      }

      const slice = utterance.slice(idx, idx + k);
      const lastWord = slice[slice.length - 1];
      const nextWord = idx + k < n ? utterance[idx + k] : null;
      const textLen = joinWordsText(slice).length;

      let score = 0;

      // Strong bonus for breaking right after clause punctuation
      if (CLAUSE_BREAK_RE.test(lastWord.text)) {
        score += 4.5;
      }

      // Bonus for breaking on a natural micro-pause
      if (nextWord && nextWord.startSec - lastWord.endSec >= 0.28) {
        score += 2.8;
      }

      // Bonus for breaking right before a Turkish conjunction
      if (nextWord && TURKISH_CONJUNCTIONS.has(normalizeWordForCheck(nextWord.text))) {
        score += 2.2;
      }

      // Slight penalty for ending a line on a conjunction
      if (TURKISH_CONJUNCTIONS.has(normalizeWordForCheck(lastWord.text))) {
        score -= 2.0;
      }

      // Prefer comfortable documentary chunk length (4-5 words, ~26-38 chars)
      const idealWords = Math.min(5, maxWords);
      score -= Math.abs(k - idealWords) * 0.45;
      if (textLen >= 20 && textLen <= maxChars) {
        score += 0.9;
      }

      // If tail would fit in one clean final chunk of 3..maxWords, reward balanced split
      if (tailLen >= minWords && tailLen <= maxWords) {
        const tailTextLen = joinWordsText(utterance.slice(idx + k)).length;
        if (tailTextLen <= maxChars) {
          score += 1.6 - Math.abs(k - tailLen) * 0.35;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestCut = k;
      }
    }

    chunks.push(utterance.slice(idx, idx + bestCut));
    idx += bestCut;
  }

  // Final orphan guard: if last chunk ended up with 1 word and previous has >= 4 words, rebalance
  if (chunks.length >= 2) {
    const last = chunks[chunks.length - 1];
    const prev = chunks[chunks.length - 2];
    if (last.length === 1 && prev.length >= 4) {
      const moved = prev.pop()!;
      last.unshift(moved);
      if (prev.length >= 4 && joinWordsText([prev[prev.length - 1], ...last]).length <= maxChars) {
        const moved2 = prev.pop()!;
        last.unshift(moved2);
      }
    }
  }

  return chunks;
}

function findSceneIndexAtTime(scenes: TimelineScene[] | undefined, t: number): number {
  if (!scenes || scenes.length === 0) return -1;
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    if (t >= sc.startSec && t < sc.endSec) {
      return i;
    }
  }
  const last = scenes[scenes.length - 1];
  if (last && t >= last.startSec && t <= last.endSec + 0.5) {
    return scenes.length - 1;
  }
  return -1;
}

function isBlockedByChapterIntroWindow(
  startSec: number,
  endSec: number,
  chapterTitles: ChapterTitleEntry[] | undefined,
  avoidWindowSec: number
): boolean {
  if (!chapterTitles || chapterTitles.length === 0 || avoidWindowSec <= 0) return false;
  for (const ch of chapterTitles) {
    if (!ch || !ch.title?.trim()) continue;
    const rawStart = Number.isFinite(ch.startSec) ? Math.max(0, ch.startSec) : 0;
    const assStart = rawStart < 0.5 ? 0.5 : rawStart;
    const winStart = Math.max(0, Math.min(rawStart, assStart) - 0.25);
    const winEnd = assStart + avoidWindowSec;
    if (endSec >= winStart && startSec <= winEnd) {
      return true;
    }
  }
  return false;
}

function scoreHighlightGroup(
  groupText: string,
  utteranceText: string,
  wordCount: number,
  isWholeUtterance: boolean,
  scene: TimelineScene | undefined
): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];

  if (QUOTE_CHAR_RE.test(groupText) || QUOTE_CHAR_RE.test(utteranceText) || DIALOGUE_VERB_RE.test(groupText)) {
    score += 4.0;
    reasons.push('alinti');
  }

  if (QUESTION_WORD_RE.test(groupText) || (isWholeUtterance && QUESTION_WORD_RE.test(utteranceText))) {
    score += 3.4;
    reasons.push('soru');
  }

  if (DATE_NUMBER_STAT_RE.test(groupText)) {
    score += 3.1;
    reasons.push('tarih_sayi');
  }

  if (EMPHASIS_KEYWORD_RE.test(groupText)) {
    score += 2.3;
    reasons.push('vurgu');
  }

  if (isWholeUtterance && wordCount >= 3 && wordCount <= 6 && SENTENCE_END_RE.test(groupText)) {
    score += 1.2;
    reasons.push('kisa_guclu');
  }

  if (scene?.mediaType === 'motion_graphic') {
    score += 1.0;
    reasons.push('animasyon_ani');
  }

  return { score: Number(score.toFixed(2)), reasons };
}

/**
 * Builds clean 3–6 word single-line documentary cue groups with active-word timing.
 * Supports:
 * - `mode === 'off'` -> returns []
 * - `mode === 'all'` -> returns all cue groups (respecting per-scene `force_off`)
 * - `mode === 'highlights'` -> 0-AI deterministic selector picking ~20%–30% punchy moments
 *   (quotes, questions, dates/numbers, emphasis, motion scenes) spaced >= 6s apart and
 *   politely avoiding the opening 4s of lower-left chapter title cards.
 */
export function buildKineticCueGroups(
  segments: TranscriptSegment[],
  options: KineticSubtitleBuildOptions
): KineticCueGroup[] {
  if (!options || options.mode === 'off' || !Array.isArray(segments) || segments.length === 0) {
    return [];
  }

  const minWords = Math.max(2, Math.min(4, options.minWordsPerGroup ?? 3));
  const maxWords = Math.max(minWords, Math.min(8, options.maxWordsPerGroup ?? 6));
  const maxChars = Math.max(24, Math.min(64, options.maxCharsPerGroup ?? 42));
  const chapterAvoidWindowSec = Math.max(0, options.chapterAvoidWindowSec ?? 4.0);
  const minHighlightGapSec = Math.max(0, options.minHighlightGapSec ?? 6.0);

  const { words } = extractTimedWordsFromSegments(segments);
  if (words.length === 0) return [];

  const utterances = splitWordsIntoUtterances(words);
  const allCandidates: Array<{
    group: KineticCueGroup;
    forceOn: boolean;
    blockedByChapter: boolean;
  }> = [];

  let groupCounter = 0;

  for (const utterance of utterances) {
    const utteranceText = joinWordsText(utterance);
    const chunks = partitionUtteranceIntoCleanChunks(utterance, minWords, maxWords, maxChars);

    for (const chunk of chunks) {
      if (chunk.length === 0) continue;
      const startSec = chunk[0].startSec;
      const endSec = chunk[chunk.length - 1].endSec;
      const midSec = (startSec + endSec) / 2;
      const sceneIndex = findSceneIndexAtTime(options.scenes, midSec);
      const scene = sceneIndex >= 0 ? options.scenes?.[sceneIndex] : undefined;

      if (scene?.kineticSubtitleOverride === 'force_off') {
        continue;
      }

      const forceOn = scene?.kineticSubtitleOverride === 'force_on';
      const text = joinWordsText(chunk);
      const isWholeUtterance = chunks.length === 1;
      const { score, reasons } = scoreHighlightGroup(
        text,
        utteranceText,
        chunk.length,
        isWholeUtterance,
        scene
      );

      const blockedByChapter =
        !forceOn &&
        isBlockedByChapterIntroWindow(
          startSec,
          endSec,
          options.chapterTitles,
          chapterAvoidWindowSec
        );

      groupCounter += 1;
      allCandidates.push({
        group: {
          id: `kin_${groupCounter}`,
          startSec,
          endSec,
          text,
          words: chunk,
          segmentIndex: chunk[0].segmentIndex,
          sceneIndex,
          highlightScore: forceOn ? Math.max(score, 10) : score,
          highlightReasons: forceOn ? Array.from(new Set([...reasons, 'sahne_zorunlu'])) : reasons,
          isHighlight: options.mode === 'all' || forceOn,
        },
        forceOn,
        blockedByChapter,
      });
    }
  }

  if (options.mode === 'all') {
    return allCandidates.map((c) => c.group);
  }

  // mode === 'highlights': 0-AI deterministic selection (~20%-30%, min gap, chapter collision guard)
  const totalCount = allCandidates.length;
  if (totalCount === 0) return [];

  const selected: KineticCueGroup[] = [];

  const fitsSpacing = (cand: KineticCueGroup, minGap: number): boolean => {
    for (const existing of selected) {
      const gapAfter = cand.startSec - existing.endSec;
      const gapBefore = existing.startSec - cand.endSec;
      if (gapAfter < minGap && gapBefore < minGap) {
        return false;
      }
    }
    return true;
  };

  // 1) Always include scene-level force_on groups first (preventing exact overlap only)
  for (const item of allCandidates) {
    if (item.forceOn && fitsSpacing(item.group, 0.05)) {
      selected.push({ ...item.group, isHighlight: true });
    }
  }

  // 2) Target ~26% of all cue groups (clamped sensibly for short clips)
  const eligible = allCandidates.filter((c) => !c.forceOn && !c.blockedByChapter);
  if (eligible.length > 0) {
    const desiredTotal = Math.max(
      1,
      Math.min(eligible.length + selected.length, Math.round(totalCount * 0.26))
    );

    const highRanked = [...eligible]
      .filter((c) => c.group.highlightScore >= 1.5)
      .sort(
        (a, b) =>
          b.group.highlightScore - a.group.highlightScore ||
          a.group.startSec - b.group.startSec
      );

    for (const item of highRanked) {
      if (selected.length >= desiredTotal) break;
      if (fitsSpacing(item.group, minHighlightGapSec)) {
        selected.push({ ...item.group, isHighlight: true });
      }
    }

    // If narration was very plain and fewer than ~20% were selected, backfill gracefully with well-spaced lines
    const minFallbackTarget = Math.max(1, Math.min(eligible.length, Math.round(totalCount * 0.2)));
    if (selected.length < minFallbackTarget) {
      const remaining = [...eligible]
        .filter((c) => !selected.some((s) => s.id === c.group.id))
        .sort(
          (a, b) =>
            b.group.highlightScore - a.group.highlightScore ||
            a.group.startSec - b.group.startSec
        );
      for (const item of remaining) {
        if (selected.length >= minFallbackTarget) break;
        if (fitsSpacing(item.group, minHighlightGapSec)) {
          selected.push({ ...item.group, isHighlight: true });
        }
      }
    }
  }

  selected.sort((a, b) => a.startSec - b.startSec);
  return selected;
}

/**
 * Finds the active kinetic cue group and exact spoken word index at `currentTimeSec`
 * for the live 16:9 preview canvas.
 */
export function findActiveKineticState(
  groups: KineticCueGroup[],
  currentTimeSec: number
): ActiveKineticPreviewState | null {
  if (!groups || groups.length === 0 || !Number.isFinite(currentTimeSec)) return null;

  let lo = 0;
  let hi = groups.length - 1;
  let matchedGroup: KineticCueGroup | null = null;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const g = groups[mid];
    if (currentTimeSec < g.startSec) {
      hi = mid - 1;
    } else if (currentTimeSec > g.endSec + 0.04) {
      lo = mid + 1;
    } else {
      matchedGroup = g;
      break;
    }
  }

  if (!matchedGroup) return null;

  let activeWordIndex = -1;
  for (let i = 0; i < matchedGroup.words.length; i++) {
    const w = matchedGroup.words[i];
    if (currentTimeSec >= w.startSec - 0.015 && currentTimeSec <= w.endSec + 0.015) {
      activeWordIndex = i;
      break;
    }
  }

  return {
    group: matchedGroup,
    activeWordIndex,
  };
}

function hexToAssAlphaBgr(hex: string, opacityPct = 100): string {
  const clean = (hex || '#E8E6DF').replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0');
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  const op = Math.max(0, Math.min(100, opacityPct));
  const alpha = Math.round((1 - op / 100) * 255);
  const toHex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
  return `&H${toHex(alpha)}${toHex(b)}${toHex(g)}${toHex(r)}`;
}

function hexToAssInlineBgr(hex: string): string {
  const clean = (hex || '#F5C451').replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0');
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  const toHex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
  return `&H${toHex(b)}${toHex(g)}${toHex(r)}&`;
}

function formatAssCentiseconds(totalCs: number): string {
  const safeCs = Math.max(0, Math.round(totalCs));
  const cs = safeCs % 100;
  const totalSec = Math.floor(safeCs / 100);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAssTextPreserveTurkish(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, ' ')
    .trim();
}

/**
 * Generates a 1920x1080 UTF-8 `.ASS` kinetic subtitle script (`kinetic_subtitles.ass`).
 *
 * Uses strictly non-overlapping per-word `Dialogue` slices so ONLY the word being spoken
 * at that exact millisecond pops with warm documentary gold (`#F5C451`), subtle 112% scale
 * (`\fscx112\fscy112`), and bold emphasis, then immediately returns to calm off-white (`#E8E6DF`).
 * 100% compatible with all libass / FFmpeg builds and positioned bottom-center (`Alignment=2, MarginV=68`)
 * to stay cleanly clear of lower-left `chapters.ass`.
 */
export function generateKineticAss(
  groups: KineticCueGroup[],
  options: KineticAssOptions = {}
): string {
  if (!Array.isArray(groups) || groups.length === 0) {
    return '';
  }

  const fontName = (options.fontName || 'Segoe UI Semibold').replace(/,/g, '').trim() || 'Segoe UI Semibold';
  const fontSize = Math.max(32, Math.min(68, Math.round(options.fontSize ?? 48)));
  const baseColorAss = hexToAssAlphaBgr(options.baseColorHex || '#E8E6DF', 100);
  const activeInlineColor = hexToAssInlineBgr(options.activeColorHex || '#F5C451');
  const activeScale = Math.max(104, Math.min(125, Math.round(options.activeScalePct ?? 112)));
  const marginV = Math.max(40, Math.min(140, Math.round(options.marginV ?? 68)));

  // Soft translucent dark outline + crisp drop shadow (BorderStyle=1 avoids per-run box seam glitches on active word scale)
  const outlineCol = '&H26080C14';
  const shadowCol = '&H96000000';

  const header = `[Script Info]
Title: Belgesel Kurgu Asistani - Kinetik Belgesel Altyazisi (1080p)
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: KineticBase,${fontName},${fontSize},${baseColorAss},${baseColorAss},${outlineCol},${shadowCol},0,0,0,0,100,100,0.4,0,1,3.2,2.6,2,120,120,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

  const sortedGroups = [...groups]
    .filter((g) => Array.isArray(g.words) && g.words.length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  if (sortedGroups.length === 0) return '';

  const activeOpenTag = `{\\b1\\c${activeInlineColor}\\fscx${activeScale}\\fscy${activeScale}}`;
  const activeCloseTag = `{\\r}`;

  interface PendingSlice {
    startCs: number;
    endCs: number;
    activeWordIdx: number; // -1 = calm neutral pause slice
    escapedWords: string[];
    isGroupFirst: boolean;
    isGroupLast: boolean;
  }

  const slices: PendingSlice[] = [];
  let cursorEndCs = 0;

  for (const group of sortedGroups) {
    const escapedWords = group.words.map((w) => escapeAssTextPreserveTurkish(w.text));
    const groupSlices: PendingSlice[] = [];

    for (let i = 0; i < group.words.length; i++) {
      const w = group.words[i];
      const rawStartCs = Math.round(Math.max(0, w.startSec) * 100);
      const rawEndCs = Math.round(Math.max(0, w.endSec) * 100);

      const startCs = Math.max(cursorEndCs, rawStartCs);

      // If there is an inter-word gap inside the same group, emit a calm neutral slice
      // so the previous word immediately returns to off-white without flickering the line
      if (i > 0 && groupSlices.length > 0 && startCs > cursorEndCs) {
        groupSlices.push({
          startCs: cursorEndCs,
          endCs: startCs,
          activeWordIdx: -1,
          escapedWords,
          isGroupFirst: false,
          isGroupLast: false,
        });
      }

      let endCs = Math.max(startCs + 1, rawEndCs);
      if (i + 1 < group.words.length) {
        const nextStartCs = Math.round(Math.max(0, group.words[i + 1].startSec) * 100);
        if (nextStartCs > startCs && endCs > nextStartCs) {
          endCs = nextStartCs;
        }
      }

      groupSlices.push({
        startCs,
        endCs,
        activeWordIdx: i,
        escapedWords,
        isGroupFirst: false,
        isGroupLast: false,
      });

      cursorEndCs = endCs;
    }

    if (groupSlices.length > 0) {
      groupSlices[0].isGroupFirst = true;
      groupSlices[groupSlices.length - 1].isGroupLast = true;
      slices.push(...groupSlices);
    }
  }

  if (slices.length === 0) return '';

  const events: string[] = [];
  for (const sl of slices) {
    const durCs = sl.endCs - sl.startCs;
    if (durCs <= 0) continue;

    const fadeIn = sl.isGroupFirst && durCs >= 14 ? 70 : 0;
    const fadeOut = sl.isGroupLast && durCs >= 16 ? 90 : 0;
    const fadPrefix = fadeIn > 0 || fadeOut > 0 ? `{\\fad(${fadeIn},${fadeOut})}` : '';

    const renderedLine = sl.escapedWords
      .map((wordText, idx) =>
        idx === sl.activeWordIdx ? `${activeOpenTag}${wordText}${activeCloseTag}` : wordText
      )
      .join(' ');

    events.push(
      `Dialogue: 5,${formatAssCentiseconds(sl.startCs)},${formatAssCentiseconds(sl.endCs)},KineticBase,,0,0,0,,${fadPrefix}${renderedLine}`
    );
  }

  return `${header}\n${events.join('\n')}\n`;
}
