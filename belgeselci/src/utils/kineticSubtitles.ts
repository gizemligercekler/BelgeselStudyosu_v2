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
  /** Calm word text color in #RRGGBB (default #F4F1EA warm off-white). */
  baseColorHex?: string;
  /** Active spoken word text color in #RRGGBB (default #121212 high-contrast dark obsidian). */
  activeColorHex?: string;
  /** Active spoken word pill background color in #RRGGBB (default #F5B82E vibrant warm amber/gold). */
  activePillColorHex?: string;
  /** Active spoken word scale percentage (default 105 -> \fscx105\fscy105). */
  activeScalePct?: number;
  /** Bottom vertical margin in 1080p pixels (default 58; clear of lower-left chapters.ass). */
  marginV?: number;
  /** Horizontal gap between adjacent word pills in pixels (default 9; clamped 7..14). */
  pillGapPx?: number;
}

export interface KineticWordPillLayoutItem {
  word: string;
  left: number;
  right: number;
  width: number;
  height: number;
  top: number;
  centerX: number;
  centerY: number;
}

export interface KineticWordPillLineLayout {
  items: KineticWordPillLayoutItem[];
  totalWidth: number;
  startX: number;
  endX: number;
  pillGap: number;
  pillHeight: number;
  pillRadius: number;
  effectiveFontSize: number;
  centerY: number;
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

function isTextHeavyDocumentScene(scene: TimelineScene | undefined): boolean {
  if (!scene) return false;
  const tpl = String(scene.motionSpec?.template || '')
    .trim()
    .toLowerCase();
  if (tpl === 'highlighter_doc') return true;
  if (scene.mediaType === 'motion_graphic') {
    const data = scene.motionSpec?.data as Record<string, unknown> | undefined;
    if (data && typeof data.excerpt === 'string' && data.excerpt.trim().length >= 30) {
      return true;
    }
  }
  return false;
}

function overlapsTextHeavyDocumentScene(
  startSec: number,
  endSec: number,
  scenes: TimelineScene[] | undefined
): boolean {
  if (!scenes || scenes.length === 0) return false;
  for (const sc of scenes) {
    if (!isTextHeavyDocumentScene(sc)) continue;
    if (sc.kineticSubtitleOverride === 'force_on') continue;
    if (endSec > sc.startSec + 0.05 && startSec < sc.endSec - 0.05) {
      return true;
    }
  }
  return false;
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

      // Smart double-text protection: automatically suppress kinetic subtitles over text-heavy
      // document cards (`highlighter_doc` or excerpt document cards) unless user explicitly sets `force_on`.
      if (
        !forceOn &&
        (isTextHeavyDocumentScene(scene) ||
          overlapsTextHeavyDocumentScene(startSec, endSec, options.scenes))
      ) {
        continue;
      }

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
 * Proportional character width factors (in em units of fontSize) calibrated for
 * Bold Segoe UI / Arial at 1920x1080, including full Turkish character metrics.
 */
const CHAR_WIDTH_EM_TABLE: Record<string, number> = {
  // Very narrow
  i: 0.30,
  ı: 0.30,
  l: 0.30,
  I: 0.34,
  İ: 0.34,
  j: 0.32,
  '|': 0.28,
  '.': 0.30,
  ',': 0.30,
  ':': 0.30,
  ';': 0.32,
  '!': 0.34,
  "'": 0.28,
  '’': 0.28,
  '‘': 0.28,
  '`': 0.30,
  // Narrow
  f: 0.38,
  t: 0.40,
  r: 0.42,
  '(': 0.38,
  ')': 0.38,
  '[': 0.38,
  ']': 0.38,
  '"': 0.44,
  '“': 0.46,
  '”': 0.46,
  '-': 0.42,
  '–': 0.52,
  '—': 0.72,
  '/': 0.44,
  ' ': 0.30,
  // Standard lowercase (including Turkish)
  a: 0.57,
  b: 0.62,
  c: 0.53,
  ç: 0.53,
  d: 0.62,
  e: 0.57,
  g: 0.62,
  ğ: 0.62,
  h: 0.61,
  k: 0.56,
  n: 0.61,
  o: 0.62,
  ö: 0.62,
  p: 0.62,
  q: 0.62,
  s: 0.50,
  ş: 0.50,
  u: 0.61,
  ü: 0.61,
  v: 0.55,
  x: 0.55,
  y: 0.56,
  z: 0.52,
  // Wide lowercase
  m: 0.90,
  w: 0.84,
  // Digits & symbols
  '0': 0.60,
  '1': 0.56,
  '2': 0.60,
  '3': 0.60,
  '4': 0.60,
  '5': 0.60,
  '6': 0.60,
  '7': 0.60,
  '8': 0.60,
  '9': 0.60,
  '%': 0.86,
  '?': 0.54,
  '…': 0.84,
  '«': 0.56,
  '»': 0.56,
  // Uppercase (including Turkish)
  A: 0.70,
  B: 0.66,
  C: 0.67,
  Ç: 0.67,
  D: 0.74,
  E: 0.58,
  F: 0.55,
  G: 0.74,
  Ğ: 0.74,
  H: 0.75,
  J: 0.44,
  K: 0.66,
  L: 0.55,
  M: 0.94,
  N: 0.78,
  O: 0.78,
  Ö: 0.78,
  P: 0.64,
  Q: 0.78,
  R: 0.67,
  S: 0.60,
  Ş: 0.60,
  T: 0.62,
  U: 0.73,
  Ü: 0.73,
  V: 0.68,
  W: 0.98,
  X: 0.68,
  Y: 0.64,
  Z: 0.62,
};

export function estimateWordPixelWidth(word: string, fontSize: number): number {
  let emSum = 0;
  for (const ch of word) {
    const known = CHAR_WIDTH_EM_TABLE[ch];
    if (known !== undefined) {
      emSum += known;
    } else if (ch >= 'A' && ch <= 'Z') {
      emSum += 0.70;
    } else {
      emSum += 0.60;
    }
  }
  // Small safety multiplier (1.06) accounts for bold stroke weight & kerning variance so text never clips its pill
  return Math.max(fontSize * 0.45, emSum * fontSize * 1.06);
}

/**
 * Generates an ASS `\p1` rounded-rectangle vector path from (0,0) to (width,height).
 */
export function buildAssRoundedRectPath(width: number, height: number, radius: number): string {
  const w = Math.max(12, Math.round(width));
  const h = Math.max(12, Math.round(height));
  const r = Math.max(2, Math.min(Math.round(radius), Math.floor(w / 2), Math.floor(h / 2)));
  const k = Math.round(r * 0.5523);
  return [
    `m ${r} 0`,
    `l ${w - r} 0`,
    `b ${w - r + k} 0 ${w} ${r - k} ${w} ${r}`,
    `l ${w} ${h - r}`,
    `b ${w} ${h - r + k} ${w - r + k} ${h} ${w - r} ${h}`,
    `l ${r} ${h}`,
    `b ${r - k} ${h} 0 ${h - r + k} 0 ${h - r}`,
    `l 0 ${r}`,
    `b 0 ${r - k} ${r - k} 0 ${r} 0`,
  ].join(' ');
}

/**
 * Computes symmetric, non-overlapping 1920x1080 word-pill geometry for a single cue line.
 * Guarantees crisp compact inter-pill gaps (default 9px) and horizontal symmetry around x=960.
 */
export function computeKineticWordPillLayout(
  words: string[],
  options: {
    fontSize?: number;
    marginV?: number;
    pillGapPx?: number;
    playResX?: number;
    playResY?: number;
  } = {}
): KineticWordPillLineLayout {
  const playResX = options.playResX ?? 1920;
  const playResY = options.playResY ?? 1080;
  const baseFontSize = Math.max(32, Math.min(72, Math.round(options.fontSize ?? 48)));
  const marginV = Math.max(36, Math.min(140, Math.round(options.marginV ?? 58)));
  const pillGap = Math.max(7, Math.min(14, Math.round(options.pillGapPx ?? 9)));
  const maxSafeWidth = playResX - 160; // >= 80px safe margin on each side

  const measureWithFont = (fs: number) => {
    const padX = Math.max(11, Math.round(fs * 0.28));
    const pillHeight = Math.round(fs * 1.32);
    const pillWidths = words.map((w) =>
      Math.max(Math.round(fs * 0.95), Math.round(estimateWordPixelWidth(w, fs) + padX * 2))
    );
    const totalWidth =
      pillWidths.reduce((sum, pw) => sum + pw, 0) + Math.max(0, words.length - 1) * pillGap;
    return { padX, pillHeight, pillWidths, totalWidth };
  };

  let effectiveFontSize = baseFontSize;
  let measured = measureWithFont(effectiveFontSize);
  if (measured.totalWidth > maxSafeWidth && words.length > 0) {
    const ratio = maxSafeWidth / measured.totalWidth;
    effectiveFontSize = Math.max(30, Math.floor(baseFontSize * ratio));
    measured = measureWithFont(effectiveFontSize);
  }

  const startX = Math.round((playResX - measured.totalWidth) / 2);
  const bottomY = playResY - marginV;
  const pillTop = bottomY - measured.pillHeight;
  const centerY = Math.round(pillTop + measured.pillHeight / 2);
  const pillRadius = Math.max(8, Math.min(14, Math.round(measured.pillHeight * 0.19)));

  const items: KineticWordPillLayoutItem[] = [];
  let cursorX = startX;
  for (let i = 0; i < words.length; i++) {
    const w = measured.pillWidths[i];
    const left = cursorX;
    const right = left + w;
    items.push({
      word: words[i],
      left,
      right,
      width: w,
      height: measured.pillHeight,
      top: pillTop,
      centerX: Math.round(left + w / 2),
      centerY,
    });
    cursorX = right + pillGap;
  }

  return {
    items,
    totalWidth: measured.totalWidth,
    startX,
    endX: startX + measured.totalWidth,
    pillGap,
    pillHeight: measured.pillHeight,
    pillRadius,
    effectiveFontSize,
    centerY,
  };
}

/**
 * Generates a 1920x1080 UTF-8 `.ASS` kinetic word-pill subtitle script (`kinetic_subtitles.ass`).
 *
 * Uses a 100% libass/FFmpeg-compatible 2-layer architecture:
 * - Layer 0: Positioned compact rounded-rectangle vector pills (`\p1`) per word — dark translucent
 *   glass `&H42121418` for calm words, vibrant warm gold `&H002EB8F5` (`#F5B82E` in ASS BGR) for the
 *   currently spoken word — with clean 9px inter-pill spacing and zero overlap.
 * - Layer 1: Crisp refined bold (`Fontsize: 48`, `Bold: -1`, `MarginV: 58`) word text centered at
 *   the exact same `(x, y)` coordinates — off-white `&H00EAF1F4` (`#F4F1EA`) on calm pills,
 *   high-contrast dark obsidian `&H00121212` (`#121212`) + subtle `\fscx105\fscy105` pop on the active gold pill.
 */
export function generateKineticAss(
  groups: KineticCueGroup[],
  options: KineticAssOptions = {}
): string {
  if (!Array.isArray(groups) || groups.length === 0) {
    return '';
  }

  const fontName = (options.fontName || 'Segoe UI').replace(/,/g, '').trim() || 'Segoe UI';
  const fontSize = Math.max(32, Math.min(72, Math.round(options.fontSize ?? 48)));
  const baseTextColorAss = hexToAssAlphaBgr(options.baseColorHex || '#F4F1EA', 100);
  const activeTextColorAss = hexToAssAlphaBgr(options.activeColorHex || '#121212', 100);
  const activePillColorAss = hexToAssAlphaBgr(options.activePillColorHex || '#F5B82E', 100);
  const basePillColorAss = '&H42121418';
  const activeScale = Math.max(102, Math.min(114, Math.round(options.activeScalePct ?? 105)));
  const marginV = Math.max(36, Math.min(140, Math.round(options.marginV ?? 58)));
  const pillGapPx = Math.max(7, Math.min(14, Math.round(options.pillGapPx ?? 9)));

  const header = `[Script Info]
Title: Belgesel Kurgu Asistani - Modern Kutulu Kinetik Altyazi (1080p)
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: KineticPillBase,${fontName},${fontSize},${basePillColorAss},${basePillColorAss},&H55000000,&H88000000,0,0,0,0,100,100,0,0,1,1,2,7,0,0,0,1
Style: KineticPillActive,${fontName},${fontSize},${activePillColorAss},${activePillColorAss},&H401A7CB8,&H80000000,0,0,0,0,100,100,0,0,1,1.5,3,7,0,0,0,1
Style: KineticTextBase,${fontName},${fontSize},${baseTextColorAss},${baseTextColorAss},&H70080A0E,&H90000000,-1,0,0,0,100,100,0.3,0,1,1.2,1.2,5,0,0,${marginV},1
Style: KineticTextActive,${fontName},${fontSize},${activeTextColorAss},${activeTextColorAss},&H00000000,&H00000000,-1,0,0,0,100,100,0.3,0,1,0,0,5,0,0,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

  const sortedGroups = [...groups]
    .filter((g) => Array.isArray(g.words) && g.words.length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  if (sortedGroups.length === 0) return '';

  interface PendingSlice {
    startCs: number;
    endCs: number;
    activeWordIdx: number; // -1 = calm neutral pause slice
    rawWords: string[];
    escapedWords: string[];
    layout: KineticWordPillLineLayout;
    isGroupFirst: boolean;
    isGroupLast: boolean;
  }

  const slices: PendingSlice[] = [];
  let cursorEndCs = 0;

  for (const group of sortedGroups) {
    const rawWords = group.words.map((w) => w.text.replace(/\r?\n/g, ' ').trim());
    const escapedWords = rawWords.map((w) => escapeAssTextPreserveTurkish(w));
    const layout = computeKineticWordPillLayout(rawWords, {
      fontSize,
      marginV,
      pillGapPx,
    });
    const groupSlices: PendingSlice[] = [];

    for (let i = 0; i < group.words.length; i++) {
      const w = group.words[i];
      const rawStartCs = Math.round(Math.max(0, w.startSec) * 100);
      const rawEndCs = Math.round(Math.max(0, w.endSec) * 100);

      const startCs = Math.max(cursorEndCs, rawStartCs);

      // If there is an inter-word gap inside the same group, emit a calm neutral slice
      // so the previous word immediately returns to its dark pill without flickering the line
      if (i > 0 && groupSlices.length > 0 && startCs > cursorEndCs) {
        groupSlices.push({
          startCs: cursorEndCs,
          endCs: startCs,
          activeWordIdx: -1,
          rawWords,
          escapedWords,
          layout,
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
        rawWords,
        escapedWords,
        layout,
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
    const fadTag = fadeIn > 0 || fadeOut > 0 ? `\\fad(${fadeIn},${fadeOut})` : '';
    const startTs = formatAssCentiseconds(sl.startCs);
    const endTs = formatAssCentiseconds(sl.endCs);
    const fsOverride =
      sl.layout.effectiveFontSize !== fontSize ? `\\fs${sl.layout.effectiveFontSize}` : '';

    // Active pill grows subtly around its center while preserving clean >= 7px gap to neighbors
    const activeGrowX = Math.max(0, Math.min(1, Math.floor((sl.layout.pillGap - 6) / 2)));
    const activeGrowY = 2;

    // Layer 0: Individual rounded pill boxes
    for (let idx = 0; idx < sl.layout.items.length; idx++) {
      const box = sl.layout.items[idx];
      const isActive = idx === sl.activeWordIdx;
      const drawW = isActive ? box.width + activeGrowX * 2 : box.width;
      const drawH = isActive ? box.height + activeGrowY * 2 : box.height;
      const posX = isActive ? box.left - activeGrowX : box.left;
      const posY = isActive ? box.top - activeGrowY : box.top;
      const pathStr = buildAssRoundedRectPath(drawW, drawH, sl.layout.pillRadius);
      const pillStyle = isActive ? 'KineticPillActive' : 'KineticPillBase';
      events.push(
        `Dialogue: 0,${startTs},${endTs},${pillStyle},,0,0,0,,{${fadTag}\\an7\\pos(${posX},${posY})\\p1}${pathStr}{\\p0}`
      );
    }

    // Layer 1: Crisp bold word text centered at identical (centerX, centerY)
    for (let idx = 0; idx < sl.layout.items.length; idx++) {
      const box = sl.layout.items[idx];
      const isActive = idx === sl.activeWordIdx;
      const textStyle = isActive ? 'KineticTextActive' : 'KineticTextBase';
      const scaleTag = isActive ? `\\fscx${activeScale}\\fscy${activeScale}` : '';
      const wordText = sl.escapedWords[idx];
      events.push(
        `Dialogue: 1,${startTs},${endTs},${textStyle},,0,0,0,,{${fadTag}\\an5\\pos(${box.centerX},${box.centerY})${fsOverride}${scaleTag}}${wordText}`
      );
    }
  }

  return `${header}\n${events.join('\n')}\n`;
}
