import {
  ChapterTitleEntry,
  KineticHighlightSelectionMap,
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
  /** Stable deterministic key (rounded start time + normalized text) for user tick persistence */
  key?: string;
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

export interface KineticHighlightCandidate extends KineticCueGroup {
  key: string;
  isAutoSelected: boolean;
  isSelected: boolean;
  blockedByChapter: boolean;
}

export interface KineticSubtitleBuildOptions {
  mode: KineticSubtitleMode;
  scenes?: TimelineScene[];
  chapterTitles?: ChapterTitleEntry[];
  /** Explicit user checkbox overrides (candidate.key -> true | false) for highlights mode. */
  highlightSelection?: KineticHighlightSelectionMap;
  /** Avoid colliding with the opening window of lower-left chapter titles in highlights mode (default 4.0s). */
  chapterAvoidWindowSec?: number;
  /** Minimum spacing between consecutive highlight groups in seconds (default 16.0s). */
  minHighlightGapSec?: number;
  /** Maximum number of auto-selected highlights across a documentary (default 22). */
  maxAutoHighlights?: number;
  /** Maximum words per single-line documentary cue group in `all` mode (default 6). */
  maxWordsPerGroup?: number;
  /** Minimum preferred words per cue group in `all` mode (default 3). */
  minWordsPerGroup?: number;
  /** Maximum characters per single-line cue group in `all` mode (default 42). */
  maxCharsPerGroup?: number;
  /** Exclude generic closing/farewell/subscribe CTA sentences in the final N seconds of `highlights` mode (default 15.0s). */
  closingFarewellGuardSec?: number;
}

export interface KineticAssOptions {
  fontName?: string;
  /** Compact 1080p ASS font size (default 42). */
  fontSize?: number;
  /** Calm word text color in #RRGGBB (default #F2F4F7 crisp off-white). */
  baseColorHex?: string;
  /** Active spoken word text color in #RRGGBB (default #111111 high-contrast dark obsidian). */
  activeColorHex?: string;
  /** Active spoken word pill background color in #RRGGBB (default #F5B82E warm amber/gold). */
  activePillColorHex?: string;
  /** Single outer dark glass capsule color in ASS &HAABBGGRR (default &H46101218). */
  capsuleColorAss?: string;
  /** Active spoken word scale percentage (default 103 -> \fscx103\fscy103). */
  activeScalePct?: number;
  /** Bottom vertical margin in 1080p pixels (default 54; clear of lower-left chapters.ass). */
  marginV?: number;
  /** Tight natural gap between active pill edge & neighbor word in pixels (default 7; clamped 6..10). */
  pillGapPx?: number;
}

export interface KineticWordPillLayoutItem {
  word: string;
  /** Word text bounding box left/right/width */
  textLeft: number;
  textRight: number;
  textWidth: number;
  /** Active golden pill bounding box (tightly hugging word with 8px X / 4px Y padding) */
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
  /** Outer single dark-glass capsule geometry */
  capsuleLeft: number;
  capsuleTop: number;
  capsuleWidth: number;
  capsuleHeight: number;
  capsuleRadius: number;
  totalWidth: number;
  startX: number;
  endX: number;
  /** Tight inter-word visual gap (6–8px between golden pill & adjacent word) */
  pillGap: number;
  wordTextGap: number;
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
const ABBREV_END_RE =
  /(?:^|[\s("“])(?:M\.?\s*[ÖO]|M\.?\s*S|Dr|Prof|Hz|yy|vb|vd|vs|bkz|sf|st|No)\.$/i;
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
  'yahut',
]);

const DANGLING_END_WORDS = new Set([
  've',
  'veya',
  'ama',
  'fakat',
  'ancak',
  'lakin',
  'ile',
  'için',
  'gibi',
  'kadar',
  'göre',
  'karşı',
  'üzere',
  'ki',
  'da',
  'de',
  'hem',
  'ya',
  'ne',
  'çünkü',
  'eğer',
  'oysa',
  'halbuki',
  'olan',
  'olarak',
  'bir',
  'bu',
  'şu',
  'o',
  'her',
  'tüm',
  'bütün',
  'daha',
  'çok',
  'en',
  'bile',
  'hatta',
  'henüz',
  'sadece',
  'yalnızca',
  'ise',
  'diye',
  'rağmen',
]);

const FIRST_MILESTONE_RE =
  /\b(ilk\s+(tarım|ev|tapınak|ibadet|yazı|şehir|kent|devlet|imparatorluk|medeniyet|uygarlık|keşif|insan|ateş|tekerlek|yasa|kanun|anıt|savaş|sefer|devrim|kez|defa|defasında|defadır)|tarihte\s+ilk|dünyanın\s+ilk|insanlığın\s+ilk|bilinen\s+en\s+eski)\b/i;
const DIALOGUE_VERB_RE =
  /\b(dedi|söyledi|haykırdı|fısıldadı|emretti|yazıyordu|anlattı|ilan etti|seslendi|buyurdu)\b/i;
const QUESTION_WORD_RE =
  /(\?|(\b(neden|niçin|niye|nasıl|acaba|kimdi|neydi|hangi|gerçekten mi|mıydı|miydi|muydu|müydü)\b))/i;
const DATE_NUMBER_STAT_RE =
  /(m\.?\s*ö\.?|m\.?\s*s\.?|%|yüzde|\b\d+(?:[.,]\d+)?\b|\b(bin|milyon|milyar|yüzyıl|asır|yıl önce|kilometre|metre|ton|kat daha)\b)/i;
const THESIS_EMPHASIS_RE =
  /([!…]|\b(en eski|en büyük|en gizemli|insanlık|gizem|sır|mucize|devrim|imkansız|inanılmaz|tamamen|asla|kayıp|keşif|kanıt|felaket|değiştirdi|yok oldu|yıktı|yırttı|başlattı|çöktü|doğdu|sıradışı|olağanüstü|tarihi|dönüm noktası|geride kalıyor|bambaşka|artık|her şey|kaderi|hakikat)\b)/i;

/**
 * v4.0-B: Matches generic closing / farewell / YouTube engagement CTA sentences
 * so `highlights` mode never places a kinetic subtitle over the lower-center
 * `closing_farewell` prestige glass bar during the final 15 seconds.
 */
const CLOSING_FAREWELL_CTA_RE =
  /(?:izledi(?:ğin|ğiniz)\s+için\s+teşekkür|belgesel(?:imiz)?i\s+izledi(?:ğin|ğiniz)|abone\s+ol(?:mayı|un|ursanız|arak|up)?|bildirim(?:leri)?\s+aç|zil(?:i|e)?\s+(?:aç|tıkla|bas)|beğen(?:meyi|ip|in)?\s+(?:ve|unutma|hype|paylaş)|videoyu\s+beğen|hype'?la|yorum(?:larda|lara)?\s+(?:yaz|belirt|paylaş|unutma)|bir\s+sonraki\s+(?:bölümde|videoda|belgeselde|yolculukta)\s+görüşmek|görüşmek\s+üzere|hoşça\s+kal(?:ın)?|esen\s+kal(?:ın)?|kendinize\s+iyi\s+bakın|kanala\s+(?:abone|destek)|bizi\s+takip\s+et)/i;

export function isClosingFarewellCtaSentence(text: string): boolean {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;
  return CLOSING_FAREWELL_CTA_RE.test(clean);
}

function roundMs(sec: number): number {
  return Math.round(Math.max(0, sec) * 1000) / 1000;
}

function normalizeWordForCheck(token: string): string {
  return token
    .toLocaleLowerCase('tr-TR')
    .replace(/^[^a-zçğıöşü0-9]+|[^a-zçğıöşü0-9]+$/gi, '');
}

function isSentenceTerminatingToken(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed || !SENTENCE_END_RE.test(trimmed)) return false;
  if (ABBREV_END_RE.test(trimmed)) return false;
  return true;
}

export function buildKineticCueKey(startSec: number, text: string): string {
  const dec = Math.round(Math.max(0, startSec) * 10);
  const slug = text
    .toLocaleLowerCase('tr-TR')
    .replace(/[^a-zçğıöşü0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return `k_${dec}_${slug || 'cue'}`;
}

function computeWordWeight(token: string): number {
  const alnum = token.replace(/[^a-zA-Z0-9çğıöşüÇĞİÖŞÜ]/g, '');
  let weight = Math.max(2, alnum.length);
  if (isSentenceTerminatingToken(token)) {
    weight += 2.2;
  } else if (CLAUSE_BREAK_RE.test(token)) {
    weight += 1.3;
  }
  return weight;
}

/**
 * v4.0-A: Cleans common Deepgram Turkish era abbreviation glitches in kinetic subtitles:
 * standalone word `MO` / `MÖ` -> `M.Ö.`, `MS` -> `M.S.` (strict word boundary, preserving words like MODERN/OSMAN).
 */
export function cleanDeepgramTurkishAbbreviations(raw: string): string {
  const s = String(raw ?? '');
  if (!s) return s;
  return s
    .replace(/(?<![A-Za-zÇĞİÖŞÜçğıöşü])M[ÖO]\.?(?![A-Za-zÇĞİÖŞÜçğıöşü])/g, 'M.Ö.')
    .replace(/(?<![A-Za-zÇĞİÖŞÜçğıöşü])MS\.?(?![A-Za-zÇĞİÖŞÜçğıöşü])/g, 'M.S.');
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
    const segEnd = Number.isFinite(seg.endSec)
      ? Math.max(segStart + 0.05, seg.endSec)
      : segStart + 0.5;

    const nativeWords = Array.isArray(seg.words) ? seg.words : [];
    const validNative: KineticWordToken[] = [];

    for (const w of nativeWords) {
      if (!w) continue;
      const text = cleanDeepgramTurkishAbbreviations(String(w.punctuated_word || w.word || '').trim());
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
    const cleanText = cleanDeepgramTurkishAbbreviations(
      String(seg.text || '')
        .replace(/\s+/g, ' ')
        .trim()
    );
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
        isSentenceTerminatingToken(prev.text) ||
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

/**
 * Strict completeness check for `highlights` mode:
 * NEVER allows mid-sentence chopped fragments (e.g. "Ona göre burası ıssız bir",
 * "hatta insanlık henüz buğdayı"). Requires a self-contained complete sentence
 * ending in terminal punctuation (. ! ? …) with clean capitalization and 2–8 words
 * (up to 9 words if compact <= 68 chars and high impact).
 */
export function isCompleteHighlightSentence(
  utterance: KineticWordToken[],
  allowExtendedHighImpact = false
): boolean {
  if (!Array.isArray(utterance) || utterance.length < 2) return false;
  const maxAllowedWords = allowExtendedHighImpact ? 9 : 8;
  if (utterance.length > maxAllowedWords) return false;

  const text = joinWordsText(utterance).trim();
  if (!text) return false;
  if (text.length > (allowExtendedHighImpact ? 68 : 62)) return false;

  // Must start cleanly (not continuation punctuation or lowercase letter)
  if (/^(?:\.\.\.|…|[,;:\-–—)\]])/.test(text)) return false;
  const firstAlphaMatch = text.match(/[A-Za-zÇĞİÖŞÜçğıöşü]/);
  if (firstAlphaMatch) {
    const ch = firstAlphaMatch[0];
    if (ch === ch.toLocaleLowerCase('tr-TR') && ch !== ch.toLocaleUpperCase('tr-TR')) {
      return false;
    }
  }

  // Must end with genuine terminal sentence punctuation (not abbreviation like M.Ö. or comma/colon)
  const lastToken = utterance[utterance.length - 1].text.trim();
  if (!isSentenceTerminatingToken(lastToken)) return false;

  // Reject dangling final function words even if mistakenly punctuated
  const lastClean = normalizeWordForCheck(lastToken);
  if (DANGLING_END_WORDS.has(lastClean)) return false;

  return true;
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

    let maxFit = 1;
    let charLen = utterance[idx].text.length;
    for (let k = 2; k <= Math.min(maxWords, remaining); k++) {
      const nextLen = charLen + 1 + utterance[idx + k - 1].text.length;
      if (nextLen > maxChars) break;
      charLen = nextLen;
      maxFit = k;
    }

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
      if (CLAUSE_BREAK_RE.test(lastWord.text)) score += 4.5;
      if (nextWord && nextWord.startSec - lastWord.endSec >= 0.28) score += 2.8;
      if (nextWord && TURKISH_CONJUNCTIONS.has(normalizeWordForCheck(nextWord.text))) score += 2.2;
      if (TURKISH_CONJUNCTIONS.has(normalizeWordForCheck(lastWord.text))) score -= 2.0;

      const idealWords = Math.min(5, maxWords);
      score -= Math.abs(k - idealWords) * 0.45;
      if (textLen >= 20 && textLen <= maxChars) score += 0.9;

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

function scoreCompleteHighlightSentence(
  sentenceText: string,
  wordCount: number,
  scene: TimelineScene | undefined
): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];

  if (FIRST_MILESTONE_RE.test(sentenceText)) {
    score += 4.5;
    reasons.push('ilk_donum');
  }

  if (QUOTE_CHAR_RE.test(sentenceText) || DIALOGUE_VERB_RE.test(sentenceText)) {
    score += 3.8;
    reasons.push('alinti');
  }

  if (QUESTION_WORD_RE.test(sentenceText)) {
    score += 3.6;
    reasons.push('soru');
  }

  if (DATE_NUMBER_STAT_RE.test(sentenceText)) {
    score += 3.2;
    reasons.push('tarih_sayi');
  }

  if (THESIS_EMPHASIS_RE.test(sentenceText)) {
    score += 2.6;
    reasons.push('keskin_tez');
  }

  if (wordCount >= 2 && wordCount <= 6 && isSentenceTerminatingToken(sentenceText)) {
    score += 1.4;
    reasons.push('kisa_tez');
  }

  if (scene?.mediaType === 'motion_graphic') {
    score += 0.8;
    reasons.push('animasyon_ani');
  }

  return { score: Number(score.toFixed(2)), reasons };
}

/**
 * Returns ALL eligible complete short sentences (2–8 words, or high-impact <= 9 words)
 * for the pre-render highlight editor and the `highlights` mode selector.
 *
 * Guarantees:
 * - Zero chopped mid-sentence fragments (ONLY complete sentences ending in . ! ? …).
 * - Automatic double-text protection on `highlighter_doc` scenes (unless `force_on`).
 * - Elite density: ~12–22 strongest key sentences across a full documentary spaced >= 16s apart.
 * - Honors `options.highlightSelection` user checkbox overrides 1:1.
 */
export function getKineticHighlightCandidates(
  segments: TranscriptSegment[],
  options: Omit<KineticSubtitleBuildOptions, 'mode'> = {}
): KineticHighlightCandidate[] {
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const chapterAvoidWindowSec = Math.max(0, options.chapterAvoidWindowSec ?? 4.0);
  const minHighlightGapSec = Math.max(0, options.minHighlightGapSec ?? 16.0);
  const maxAutoHighlights = Math.max(1, Math.min(30, options.maxAutoHighlights ?? 22));
  const closingFarewellGuardSec = Math.max(0, options.closingFarewellGuardSec ?? 15.0);
  const selectionMap = options.highlightSelection || {};

  const { words } = extractTimedWordsFromSegments(segments);
  if (words.length === 0) return [];

  const lastWordEndSec = words[words.length - 1].endSec;
  const lastSceneEndSec =
    options.scenes && options.scenes.length > 0
      ? Math.max(...options.scenes.map((s) => (Number.isFinite(s.endSec) ? s.endSec : 0)))
      : 0;
  const effectiveClosingEndSec = Math.max(lastWordEndSec, lastSceneEndSec);
  const closingGuardStartSec = Math.max(0, effectiveClosingEndSec - closingFarewellGuardSec);
  const totalSpanSec = Math.max(
    1,
    lastWordEndSec - words[0].startSec
  );
  const utterances = splitWordsIntoUtterances(words);

  const rawCandidates: Array<{
    cand: KineticHighlightCandidate;
    forceOn: boolean;
  }> = [];

  let counter = 0;

  for (const utterance of utterances) {
    if (utterance.length < 2) continue;

    const text = joinWordsText(utterance);
    const startSec = utterance[0].startSec;
    const endSec = utterance[utterance.length - 1].endSec;
    const midSec = (startSec + endSec) / 2;
    const sceneIndex = findSceneIndexAtTime(options.scenes, midSec);
    const scene = sceneIndex >= 0 ? options.scenes?.[sceneIndex] : undefined;

    if (scene?.kineticSubtitleOverride === 'force_off') {
      continue;
    }

    const forceOn = scene?.kineticSubtitleOverride === 'force_on';

    // Smart double-text protection over text-heavy document scenes (`highlighter_doc`)
    if (
      !forceOn &&
      (isTextHeavyDocumentScene(scene) ||
        overlapsTextHeavyDocumentScene(startSec, endSec, options.scenes))
    ) {
      continue;
    }

    // v4.0-B: Never select generic closing/farewell/subscribe CTA sentences in the final 15s
    // so lower-center kinetic subtitles never collide with `closing_farewell` glass bar.
    if (
      !forceOn &&
      closingFarewellGuardSec > 0 &&
      endSec >= closingGuardStartSec &&
      isClosingFarewellCtaSentence(text)
    ) {
      continue;
    }

    const { score, reasons } = scoreCompleteHighlightSentence(text, utterance.length, scene);
    const isHighImpact = score >= 3.0;
    const isComplete = isCompleteHighlightSentence(utterance, isHighImpact);

    // Strictly reject mid-sentence chopped fragments!
    if (!isComplete) {
      continue;
    }

    const blockedByChapter =
      !forceOn &&
      isBlockedByChapterIntroWindow(
        startSec,
        endSec,
        options.chapterTitles,
        chapterAvoidWindowSec
      );

    counter += 1;
    const key = buildKineticCueKey(startSec, text);
    rawCandidates.push({
      cand: {
        id: `kin_hl_${counter}`,
        key,
        startSec,
        endSec,
        text,
        words: utterance,
        segmentIndex: utterance[0].segmentIndex,
        sceneIndex,
        highlightScore: forceOn ? Math.max(score, 10) : score,
        highlightReasons: forceOn ? Array.from(new Set([...reasons, 'sahne_zorunlu'])) : reasons,
        isHighlight: false,
        isAutoSelected: false,
        isSelected: false,
        blockedByChapter,
      },
      forceOn,
    });
  }

  if (rawCandidates.length === 0) return [];

  // Elite documentary density target: ~12–22 key sentences for full documentaries, scaled cleanly for shorter clips
  let desiredAutoCount: number;
  if (totalSpanSec >= 300) {
    desiredAutoCount = Math.max(12, Math.min(maxAutoHighlights, Math.round(totalSpanSec / 45)));
  } else {
    desiredAutoCount = Math.max(1, Math.min(12, Math.round(totalSpanSec / 22)));
  }
  desiredAutoCount = Math.min(desiredAutoCount, maxAutoHighlights, rawCandidates.length);

  const autoPicked: KineticHighlightCandidate[] = [];

  const fitsSpacing = (cand: KineticHighlightCandidate, minGap: number): boolean => {
    for (const existing of autoPicked) {
      const gapAfter = cand.startSec - existing.endSec;
      const gapBefore = existing.startSec - cand.endSec;
      if (gapAfter < minGap && gapBefore < minGap) {
        return false;
      }
    }
    return true;
  };

  // 1) Always auto-include scene-level force_on complete sentences first
  for (const item of rawCandidates) {
    if (item.forceOn && fitsSpacing(item.cand, 0.05)) {
      item.cand.isAutoSelected = true;
      autoPicked.push(item.cand);
    }
  }

  // 2) Pick highest-scoring complete sentences respecting chapter guard & >= 16s spacing
  const eligible = rawCandidates
    .filter((item) => !item.forceOn && !item.cand.blockedByChapter)
    .sort(
      (a, b) =>
        b.cand.highlightScore - a.cand.highlightScore ||
        a.cand.startSec - b.cand.startSec
    );

  for (const item of eligible) {
    if (autoPicked.length >= desiredAutoCount) break;
    if (item.cand.highlightScore < 1.4) continue;
    if (fitsSpacing(item.cand, minHighlightGapSec)) {
      item.cand.isAutoSelected = true;
      autoPicked.push(item.cand);
    }
  }

  // Graceful fallback if narration was very plain and fewer than minimum complete sentences were picked
  const minFallback = Math.min(
    eligible.length,
    totalSpanSec >= 300 ? Math.min(12, desiredAutoCount) : Math.max(1, Math.min(3, desiredAutoCount))
  );
  if (autoPicked.length < minFallback) {
    for (const item of eligible) {
      if (autoPicked.length >= minFallback) break;
      if (item.cand.isAutoSelected) continue;
      if (fitsSpacing(item.cand, minHighlightGapSec)) {
        item.cand.isAutoSelected = true;
        autoPicked.push(item.cand);
      }
    }
  }

  // 3) Apply explicit user checkbox overrides (true/false)
  const finalList = rawCandidates.map(({ cand }) => {
    const override = selectionMap[cand.key];
    const isSelected = typeof override === 'boolean' ? override : cand.isAutoSelected;
    return {
      ...cand,
      isSelected,
      isHighlight: isSelected,
    };
  });

  finalList.sort((a, b) => a.startSec - b.startSec);
  return finalList;
}

/**
 * Builds clean documentary cue groups with active-word timing.
 * Supports:
 * - `mode === 'off'` -> returns []
 * - `mode === 'all'` -> returns all cue groups (3–6 word chunks, respecting `force_off` & `highlighter_doc` guard)
 * - `mode === 'highlights'` -> strictly selects ONLY complete punchy key sentences (2–8 words, zero fragments!),
 *   ~12–22 per documentary spaced >= 16s apart, honoring user checkbox overrides in `highlightSelection`.
 */
export function buildKineticCueGroups(
  segments: TranscriptSegment[],
  options: KineticSubtitleBuildOptions
): KineticCueGroup[] {
  if (!options || options.mode === 'off' || !Array.isArray(segments) || segments.length === 0) {
    return [];
  }

  if (options.mode === 'highlights') {
    const candidates = getKineticHighlightCandidates(segments, options);
    const chosen = candidates.filter((c) => c.isSelected);
    // Guard against overlapping cues if user manually checked adjacent overlapping items
    const nonOverlapping: KineticCueGroup[] = [];
    for (const c of chosen) {
      const prev = nonOverlapping[nonOverlapping.length - 1];
      if (prev && c.startSec < prev.endSec) continue;
      nonOverlapping.push(c);
    }
    return nonOverlapping;
  }

  // mode === 'all': clean 3–6 word single-line cue groups across entire narration
  const minWords = Math.max(2, Math.min(4, options.minWordsPerGroup ?? 3));
  const maxWords = Math.max(minWords, Math.min(8, options.maxWordsPerGroup ?? 6));
  const maxChars = Math.max(24, Math.min(64, options.maxCharsPerGroup ?? 42));

  const { words } = extractTimedWordsFromSegments(segments);
  if (words.length === 0) return [];

  const utterances = splitWordsIntoUtterances(words);
  const results: KineticCueGroup[] = [];
  let groupCounter = 0;

  for (const utterance of utterances) {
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

      if (
        !forceOn &&
        (isTextHeavyDocumentScene(scene) ||
          overlapsTextHeavyDocumentScene(startSec, endSec, options.scenes))
      ) {
        continue;
      }

      const text = joinWordsText(chunk);
      const { score, reasons } = scoreCompleteHighlightSentence(text, chunk.length, scene);

      groupCounter += 1;
      results.push({
        id: `kin_${groupCounter}`,
        key: buildKineticCueKey(startSec, text),
        startSec,
        endSec,
        text,
        words: chunk,
        segmentIndex: chunk[0].segmentIndex,
        sceneIndex,
        highlightScore: forceOn ? Math.max(score, 10) : score,
        highlightReasons: forceOn ? Array.from(new Set([...reasons, 'sahne_zorunlu'])) : reasons,
        isHighlight: true,
      });
    }
  }

  return results;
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
  const clean = (hex || '#F2F4F7').replace('#', '').trim();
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
 * Calibrated Segoe UI Bold proportional advance widths (in units of ASS Fontsize)
 * at 1920x1080 — zero bloat!
 * - Narrow glyphs (i, ı, l, t, f, j, r, ., ,): 0.26–0.35 * fontSize
 * - Standard glyphs: ~0.49 * fontSize
 * - Wide glyphs (m, w, M, W, G, Ö, Ü): 0.72–0.82 * fontSize
 */
const CHAR_WIDTH_EM_TABLE: Record<string, number> = {
  // Very narrow (0.24 - 0.30)
  i: 0.27,
  ı: 0.27,
  l: 0.27,
  I: 0.29,
  İ: 0.29,
  j: 0.28,
  '|': 0.26,
  '.': 0.26,
  ',': 0.26,
  ':': 0.26,
  ';': 0.27,
  '!': 0.29,
  "'": 0.24,
  '’': 0.24,
  '‘': 0.24,
  '`': 0.26,
  // Narrow (0.31 - 0.36)
  f: 0.32,
  t: 0.33,
  r: 0.35,
  '(': 0.32,
  ')': 0.32,
  '[': 0.32,
  ']': 0.32,
  '"': 0.38,
  '“': 0.39,
  '”': 0.39,
  '-': 0.35,
  '–': 0.44,
  '—': 0.64,
  '/': 0.36,
  ' ': 0.26,
  // Standard lowercase (centered around 0.49, including Turkish)
  a: 0.49,
  b: 0.52,
  c: 0.45,
  ç: 0.45,
  d: 0.52,
  e: 0.49,
  g: 0.52,
  ğ: 0.52,
  h: 0.51,
  k: 0.48,
  n: 0.51,
  o: 0.52,
  ö: 0.52,
  p: 0.52,
  q: 0.52,
  s: 0.43,
  ş: 0.43,
  u: 0.51,
  ü: 0.51,
  v: 0.47,
  x: 0.47,
  y: 0.48,
  z: 0.44,
  // Wide lowercase
  m: 0.76,
  w: 0.72,
  // Digits & symbols
  '0': 0.50,
  '1': 0.46,
  '2': 0.50,
  '3': 0.50,
  '4': 0.50,
  '5': 0.50,
  '6': 0.50,
  '7': 0.50,
  '8': 0.50,
  '9': 0.50,
  '%': 0.72,
  '?': 0.45,
  '…': 0.70,
  '«': 0.46,
  '»': 0.46,
  // Uppercase (including Turkish)
  A: 0.62,
  B: 0.58,
  C: 0.58,
  Ç: 0.58,
  D: 0.64,
  E: 0.50,
  F: 0.48,
  G: 0.72,
  Ğ: 0.72,
  H: 0.66,
  J: 0.38,
  K: 0.58,
  L: 0.47,
  M: 0.80,
  N: 0.68,
  O: 0.72,
  Ö: 0.72,
  P: 0.56,
  Q: 0.72,
  R: 0.59,
  S: 0.52,
  Ş: 0.52,
  T: 0.54,
  U: 0.68,
  Ü: 0.72,
  V: 0.59,
  W: 0.82,
  X: 0.59,
  Y: 0.56,
  Z: 0.54,
};

export function estimateWordPixelWidth(word: string, fontSize: number): number {
  let emSum = 0;
  for (const ch of word) {
    const known = CHAR_WIDTH_EM_TABLE[ch];
    if (known !== undefined) {
      emSum += known;
    } else if (ch >= 'A' && ch <= 'Z') {
      emSum += 0.60;
    } else {
      emSum += 0.49;
    }
  }
  // libass Fontsize includes WinAscent+WinDescent (~1.18x CSS em-square for Segoe UI Bold),
  // so 0.84 calibrates advance widths millimetrically to actual libass pixel output.
  return Math.max(fontSize * 0.30, emSum * fontSize * 0.84);
}

/**
 * Generates an ASS `\p1` rounded-rectangle vector path from (0,0) to (width,height).
 */
export function buildAssRoundedRectPath(width: number, height: number, radius: number): string {
  const w = Math.max(10, Math.round(width));
  const h = Math.max(10, Math.round(height));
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
 * Computes symmetric 1920x1080 Single-Capsule + Active-Gold-Pill geometry for a single cue line:
 * - Outer single dark glass capsule wraps the entire line (horizontal pad 18px, vertical pad 9px).
 * - Adjacent words sit at tight, natural spacing (`pillGap` = 6–8px from active pill edge to neighbor word,
 *   i.e., ~15px text-to-text at 42px Segoe UI Bold — cohesive sentence flow, never fragmented).
 * - Active golden pill hugs ONLY the spoken word millimetrically (horizontal pad 8px, vertical pad 4px).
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
  const baseFontSize = Math.max(28, Math.min(64, Math.round(options.fontSize ?? 42)));
  const marginV = Math.max(36, Math.min(140, Math.round(options.marginV ?? 54)));
  const pillGap = Math.max(6, Math.min(10, Math.round(options.pillGapPx ?? 7)));
  const activePadX = 8;
  const activePadY = 4;
  const capsulePadX = 18;
  const capsulePadY = 9;
  const maxSafeWidth = playResX - 160; // >= 80px safe margin on each side

  const measureWithFont = (fs: number) => {
    const scaleRatio = fs / 42;
    const effActivePadX = Math.max(6, Math.round(activePadX * scaleRatio));
    const effActivePadY = Math.max(3, Math.round(activePadY * scaleRatio));
    const effCapsulePadX = Math.max(14, Math.round(capsulePadX * scaleRatio));
    const effCapsulePadY = Math.max(7, Math.round(capsulePadY * scaleRatio));
    // Text-to-text gap = activePadX + pillGap so the golden pill (extending activePadX past the word)
    // leaves a crisp, tight `pillGap` (6–8px) before the adjacent word's letters!
    const wordTextGap = effActivePadX + pillGap;
    const textWidths = words.map((w) => Math.max(Math.round(fs * 0.36), Math.round(estimateWordPixelWidth(w, fs))));
    const innerTextLineWidth =
      textWidths.reduce((sum, tw) => sum + tw, 0) + Math.max(0, words.length - 1) * wordTextGap;
    const capsuleWidth = innerTextLineWidth + effCapsulePadX * 2;
    const pillHeight = Math.round(fs + effActivePadY * 2);
    const capsuleHeight = Math.round(fs + effCapsulePadY * 2);
    return {
      effActivePadX,
      effActivePadY,
      effCapsulePadX,
      effCapsulePadY,
      wordTextGap,
      textWidths,
      innerTextLineWidth,
      capsuleWidth,
      pillHeight,
      capsuleHeight,
    };
  };

  let effectiveFontSize = baseFontSize;
  let measured = measureWithFont(effectiveFontSize);
  if (measured.capsuleWidth > maxSafeWidth && words.length > 0) {
    const ratio = maxSafeWidth / measured.capsuleWidth;
    effectiveFontSize = Math.max(28, Math.floor(baseFontSize * ratio));
    measured = measureWithFont(effectiveFontSize);
  }

  const capsuleLeft = Math.round((playResX - measured.capsuleWidth) / 2);
  const capsuleBottom = playResY - marginV;
  const capsuleTop = capsuleBottom - measured.capsuleHeight;
  const centerY = Math.round(capsuleTop + measured.capsuleHeight / 2);
  const pillTop = Math.round(centerY - measured.pillHeight / 2);
  const capsuleRadius = Math.max(11, Math.min(18, Math.round(measured.capsuleHeight * 0.25)));
  const pillRadius = Math.max(7, Math.min(12, Math.round(measured.pillHeight * 0.19)));

  const items: KineticWordPillLayoutItem[] = [];
  let cursorX = capsuleLeft + measured.effCapsulePadX;
  for (let i = 0; i < words.length; i++) {
    const tw = measured.textWidths[i];
    const textLeft = cursorX;
    const textRight = textLeft + tw;
    const pillLeft = textLeft - measured.effActivePadX;
    const pillRight = textRight + measured.effActivePadX;
    const pillWidth = pillRight - pillLeft;
    items.push({
      word: words[i],
      textLeft,
      textRight,
      textWidth: tw,
      left: pillLeft,
      right: pillRight,
      width: pillWidth,
      height: measured.pillHeight,
      top: pillTop,
      centerX: Math.round(textLeft + tw / 2),
      centerY,
    });
    cursorX = textRight + measured.wordTextGap;
  }

  return {
    items,
    capsuleLeft,
    capsuleTop,
    capsuleWidth: measured.capsuleWidth,
    capsuleHeight: measured.capsuleHeight,
    capsuleRadius,
    totalWidth: measured.capsuleWidth,
    startX: capsuleLeft,
    endX: capsuleLeft + measured.capsuleWidth,
    pillGap,
    wordTextGap: measured.wordTextGap,
    pillHeight: measured.pillHeight,
    pillRadius,
    effectiveFontSize,
    centerY,
  };
}

/**
 * Generates a 1920x1080 UTF-8 `.ASS` Single-Capsule + Active-Gold-Pill kinetic subtitle script
 * (`kinetic_subtitles.ass`) using a 100% libass/FFmpeg-compatible 3-layer architecture:
 * - Layer 0: Single sleek rounded dark translucent glass capsule (`&H46101218`) wrapping the entire line
 *   (18px horizontal padding, 9px vertical padding, thin crisp border).
 * - Layer 1: Bright warm amber/gold pill (`&H002EB8F5`) fitting millimetrically ONLY behind the currently
 *   spoken word (8px horizontal padding, 4px vertical padding).
 * - Layer 2: Crisp Segoe UI Bold (`Fontsize: 42`, `Bold: -1`, `MarginV: 54`) words aligned cleanly —
 *   off-white (`#F2F4F7`) for normal words, dark obsidian (`#111111`) + subtle `\fscx103\fscy103` for the active word.
 */
export function generateKineticAss(
  groups: KineticCueGroup[],
  options: KineticAssOptions = {}
): string {
  if (!Array.isArray(groups) || groups.length === 0) {
    return '';
  }

  const fontName = (options.fontName || 'Segoe UI').replace(/,/g, '').trim() || 'Segoe UI';
  const fontSize = Math.max(28, Math.min(64, Math.round(options.fontSize ?? 42)));
  const baseTextColorAss = hexToAssAlphaBgr(options.baseColorHex || '#F2F4F7', 100);
  const activeTextColorAss = hexToAssAlphaBgr(options.activeColorHex || '#111111', 100);
  const activePillColorAss = hexToAssAlphaBgr(options.activePillColorHex || '#F5B82E', 100);
  const capsuleColorAss = (options.capsuleColorAss || '&H46101218').replace(/&$/, '');
  const activeScale = Math.max(101, Math.min(110, Math.round(options.activeScalePct ?? 103)));
  const marginV = Math.max(36, Math.min(140, Math.round(options.marginV ?? 54)));
  const pillGapPx = Math.max(6, Math.min(10, Math.round(options.pillGapPx ?? 7)));

  const header = `[Script Info]
Title: Belgesel Kurgu Asistani - Tek-Kapsul Kompakt Kinetik Altyazi (1080p)
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: KineticCapsule,${fontName},${fontSize},${capsuleColorAss},${capsuleColorAss},&H64424856,&H96000000,0,0,0,0,100,100,0,0,1,1.2,2.2,7,0,0,0,1
Style: KineticPillActive,${fontName},${fontSize},${activePillColorAss},${activePillColorAss},&H401A7CB8,&H80000000,0,0,0,0,100,100,0,0,1,0.8,1.5,7,0,0,0,1
Style: KineticTextBase,${fontName},${fontSize},${baseTextColorAss},${baseTextColorAss},&H80080A0E,&H90000000,-1,0,0,0,100,100,0.2,0,1,1.0,1.0,5,0,0,${marginV},1
Style: KineticTextActive,${fontName},${fontSize},${activeTextColorAss},${activeTextColorAss},&H00000000,&H00000000,-1,0,0,0,100,100,0.2,0,1,0,0,5,0,0,${marginV},1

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

  const events: string[] = [];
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

    if (groupSlices.length === 0) continue;

    groupSlices[0].isGroupFirst = true;
    groupSlices[groupSlices.length - 1].isGroupLast = true;

    const groupStartCs = groupSlices[0].startCs;
    const groupEndCs = groupSlices[groupSlices.length - 1].endCs;
    const groupDurCs = groupEndCs - groupStartCs;
    const groupFadeIn = groupDurCs >= 14 ? 70 : 0;
    const groupFadeOut = groupDurCs >= 16 ? 90 : 0;
    const groupFadTag =
      groupFadeIn > 0 || groupFadeOut > 0 ? `\\fad(${groupFadeIn},${groupFadeOut})` : '';

    // Layer 0: Single sleek dark-glass capsule spanning the whole line & entire cue group
    const capsulePath = buildAssRoundedRectPath(
      layout.capsuleWidth,
      layout.capsuleHeight,
      layout.capsuleRadius
    );
    events.push(
      `Dialogue: 0,${formatAssCentiseconds(groupStartCs)},${formatAssCentiseconds(groupEndCs)},KineticCapsule,,0,0,0,,{${groupFadTag}\\an7\\pos(${layout.capsuleLeft},${layout.capsuleTop})\\p1}${capsulePath}{\\p0}`
    );

    for (const sl of groupSlices) {
      const durCs = sl.endCs - sl.startCs;
      if (durCs <= 0) continue;

      const fadeIn = sl.isGroupFirst && durCs >= 14 ? 70 : 0;
      const fadeOut = sl.isGroupLast && durCs >= 16 ? 90 : 0;
      const fadTag = fadeIn > 0 || fadeOut > 0 ? `\\fad(${fadeIn},${fadeOut})` : '';
      const startTs = formatAssCentiseconds(sl.startCs);
      const endTs = formatAssCentiseconds(sl.endCs);
      const fsOverride =
        sl.layout.effectiveFontSize !== fontSize ? `\\fs${sl.layout.effectiveFontSize}` : '';

      // Layer 1: Warm amber/gold pill ONLY behind the currently spoken word
      if (sl.activeWordIdx >= 0 && sl.activeWordIdx < sl.layout.items.length) {
        const activeBox = sl.layout.items[sl.activeWordIdx];
        const activePath = buildAssRoundedRectPath(
          activeBox.width,
          activeBox.height,
          sl.layout.pillRadius
        );
        events.push(
          `Dialogue: 1,${startTs},${endTs},KineticPillActive,,0,0,0,,{${fadTag}\\an7\\pos(${activeBox.left},${activeBox.top})\\p1}${activePath}{\\p0}`
        );
      }

      // Layer 2: Crisp bold word text aligned accurately at (centerX, centerY - 2) to compensate Segoe UI ascender metric
      const textCenterY = sl.layout.centerY - 2;
      for (let idx = 0; idx < sl.layout.items.length; idx++) {
        const box = sl.layout.items[idx];
        const isActive = idx === sl.activeWordIdx;
        const textStyle = isActive ? 'KineticTextActive' : 'KineticTextBase';
        const scaleTag = isActive ? `\\fscx${activeScale}\\fscy${activeScale}` : '';
        const wordText = sl.escapedWords[idx];
        events.push(
          `Dialogue: 2,${startTs},${endTs},${textStyle},,0,0,0,,{${fadTag}\\an5\\pos(${box.centerX},${textCenterY})${fsOverride}${scaleTag}}${wordText}`
        );
      }
    }
  }

  if (events.length === 0) return '';
  return `${header}\n${events.join('\n')}\n`;
}
