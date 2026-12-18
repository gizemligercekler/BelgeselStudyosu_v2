import {
  ChapterTitleEntry,
  clampSubtitleSyncOffsetSec,
  KineticHighlightSelectionMap,
  KineticSubtitleMode,
  TimelineScene,
  TranscriptSegment,
} from '../types/editor';
import {
  TEXT_FOCUSED_MOTION_TEMPLATES,
  sceneSuppressesOverlaySubtitles,
} from './subtitleOverlapShield';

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
  /** v4.9.6: Selective subtitle intervals to pre-exclude colliding kinetic candidates in UI & output. */
  selectiveSubtitles?: Array<{ startSec: number; endSec: number; text?: string }>;
  /** Explicit user checkbox overrides (candidate.key -> true | false) for highlights mode. */
  highlightSelection?: KineticHighlightSelectionMap;
  /** Avoid colliding with the opening window of lower-left chapter titles in highlights mode (default 4.0s). */
  chapterAvoidWindowSec?: number;
  /** Minimum spacing between consecutive highlight groups in seconds (v4.9.6: default 18.0s, hard floor 14.0s). */
  minHighlightGapSec?: number;
  /** Maximum number of auto-selected highlights across a documentary (default 18). */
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
  /(?:^|[\s"“‘'(\[.,!?;:])(ilk\s+(tarım\w*|ev\w*|tapına[kğ]\w*|ibadet\w*|yazı\w*|şehir\w*|kent\w*|devlet\w*|imparatorlu[kğ]\w*|medeniyet\w*|uygarlı[kğ]\w*|keşif\w*|insan\w*|ateş\w*|tekerle[kğ]\w*|yasa\w*|kanun\w*|anıt\w*|savaş\w*|sefer\w*|devrim\w*|kez|defa|defasında|defadır)|tarihte\s+ilk|dünyanın\s+ilk|insanlığın\s+ilk|bilinen\s+en\s+eski|dönüm\s+noktası)/i;
const DIALOGUE_VERB_RE =
  /(?:^|[\s"“‘'(\[.,!?;:])(dedi|söyledi|haykırdı|fısıldadı|emretti|yazıyordu|ilan etti|seslendi|buyurdu)(?:$|[\s"”’')\].,!?;:…])/i;
const QUESTION_WORD_RE =
  /(\?|(?:^|[\s"“‘'(\[.,!?;:])(neden|niçin|niye|nasıl|acaba|kimdi|neydi|hangi|gerçekten mi|mıydı|miydi|muydu|müydü)(?:$|[\s"”’')\].,!?;:…]))/i;
const DATE_NUMBER_STAT_RE =
  /(m\.?\s*ö\.?|m\.?\s*s\.?|%|yüzde|\b\d{2,}(?:[.,]\d+)?\b|\b\d+\s*(?:bin|milyon|milyar|yıl|asır|yüzyıl|metre|kilometre|ton|kat|kişi|asker|şehir|tanrı))/i;
const CONTRAST_TURNING_RE =
  /(?:^|[\s"“‘'(\[.,!?;:])(oysa|aksine|tam\s+tersine|sanılanın\s+aksine|buna\s+karşın|gerçekte\s+ise|değil\s*,|asla\s+değil|bir\s+anda|yok\s+oldu|çöktü|yıktı|yırttı|fethedildi|değiştirdi|parçalandı|yeniden\s+yazıldı)/i;
const THESIS_EMPHASIS_RE =
  /([!…]|(?:^|[\s"“‘'(\[.,!?;:])(en eski|en büyük|en gizemli|gizem|sır|mucize|devrim|imkansız|kayıp|keşif|kanıt|felaket|değiştirdi|yok oldu|yıktı|yırttı|başlattı|çöktü|doğdu|olağanüstü|dönüm noktası|hakikat|kurban|kehanet|yasak|lanet|yeniden yazıldı))/i;

/**
 * v4.9.6: Broad Turkish ordinary filler, conjunction, pronoun & auxiliary-verb blacklist
 * so mundane transitional sentences never trigger kinetic highlights.
 */
const TURKISH_ORDINARY_STOPWORDS = new Set([
  've', 'veya', 'ya', 'yahut', 'ama', 'fakat', 'ancak', 'lakin', 'çünkü', 'oysa', 'halbuki',
  'ile', 'için', 'gibi', 'kadar', 'göre', 'karşı', 'üzere', 'rağmen', 'ki', 'da', 'de', 'hem',
  'ise', 'diye', 'bile', 'hatta', 'sadece', 'yalnızca', 'henüz', 'artık', 'şimdi', 'sonra',
  'önce', 'daha', 'çok', 'en', 'pek', 'oldukça', 'biraz', 'fazla', 'böyle', 'şöyle', 'öyle',
  'böylece', 'dolayısıyla', 'aslında', 'ayrıca', 'üstelik', 'kısaca', 'özetle', 'sonuçta',
  'işte', 'zaten', 'elbette', 'tabii', 'belki', 'muhtemelen', 'genellikle', 'çoğunlukla',
  'bir', 'bu', 'şu', 'o', 'bunlar', 'şunlar', 'onlar', 'bunu', 'buna', 'bunda', 'bundan',
  'her', 'tüm', 'bütün', 'bazı', 'birçok', 'hiç', 'kendi', 'biz', 'siz', 'ben', 'sen', 'bizim',
  'var', 'yok', 'değil', 'olan', 'olarak', 'oldu', 'olur', 'oluyor', 'olmuş', 'olmuştur',
  'olabilir', 'olacaktı', 'olacaktır', 'olduğu', 'olduğunu', 'olması', 'etmek', 'etti',
  'eder', 'ediyor', 'edildi', 'edilmiştir', 'yapmak', 'yaptı', 'yapar', 'yapıyor', 'yapıldı',
  'gelmek', 'geldi', 'geliyor', 'gitmek', 'gitti', 'gidiyor', 'bulunuyor', 'bulunmaktadır',
  'görülüyor', 'görülmektedir', 'söylenebilir', 'anlaşılıyor', 'bakalım', 'görelim', 'geçelim',
  'durum', 'konu', 'şekil', 'şekilde', 'zaman', 'yer', 'şey', 'şeyler', 'insan', 'insanlar',
  'burada', 'orada', 'şurada', 'nasıl', 'neden', 'bununla', 'birlikte', 'önemli', 'önemlidir',
]);

const ORDINARY_FILLER_SENTENCE_RE =
  /^(?:şimdi\s+(?:de\s+)?(?:buna|buraya|gelelim|bakalım|geçelim)|işte\s+(?:tam\s+da\s+)?bu\s+(?:yüzden|nedenle|noktada)|bununla\s+birlikte|bir\s+diğer\s+(?:önemli\s+)?(?:nokta|konu|detay)|ancak\s+(?:hepsi|mesele|durum)\s+bu\s+kadar|bu\s+(?:durum|konu|süreç|olay)\s+(?:oldukça|son\s+derece|gerçekten)\s+önemli|devam\s+edelim|gelin\s+(?:şimdi\s+)?(?:yakından\s+)?bakalım)/i;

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

    const segRaw = seg as TranscriptSegment & { start?: number; end?: number };
    const rawStartSec = Number.isFinite(segRaw.startSec)
      ? segRaw.startSec
      : Number(segRaw.start);
    const rawEndSec = Number.isFinite(segRaw.endSec)
      ? segRaw.endSec
      : Number(segRaw.end);
    const segStart = Number.isFinite(rawStartSec) ? Math.max(0, rawStartSec) : 0;
    const segEnd = Number.isFinite(rawEndSec)
      ? Math.max(segStart + 0.05, rawEndSec)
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
  if (tpl && TEXT_FOCUSED_MOTION_TEMPLATES.has(tpl)) return true;
  if (scene.mediaType === 'motion_graphic') {
    if (scene.motionSpec?.customHtmlPath || scene.motionSpec?.inlineHtml) return true;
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
  scenes: TimelineScene[] | undefined,
  candidateText = ''
): boolean {
  if (!scenes || scenes.length === 0) return false;
  for (const sc of scenes) {
    if (sc.kineticSubtitleOverride === 'force_on') continue;
    if (endSec > sc.startSec + 0.05 && startSec < sc.endSec - 0.05) {
      if (isTextHeavyDocumentScene(sc)) return true;
      if (candidateText && sceneSuppressesOverlaySubtitles(sc, candidateText)) {
        return true;
      }
    }
  }
  return false;
}

function overlapsSelectiveSubtitles(
  startSec: number,
  endSec: number,
  selectiveSubtitles: Array<{ startSec: number; endSec: number }> | undefined,
  padSec = 0.15
): boolean {
  if (!selectiveSubtitles || selectiveSubtitles.length === 0) return false;
  for (const sel of selectiveSubtitles) {
    if (!sel) continue;
    const s = Number(sel.startSec);
    const e = Number(sel.endSec);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
    if (endSec > s - padSec && startSec < e + padSec) {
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

function countNonInitialProperNouns(sentenceText: string): number {
  const tokens = sentenceText.trim().split(/\s+/).filter(Boolean);
  let count = 0;
  for (let i = 1; i < tokens.length; i++) {
    const clean = tokens[i].replace(/^["“‘'(\[]+|["”’')\].,!?;:…]+$/g, '');
    if (clean.length < 3) continue;
    const first = clean[0];
    const rest = clean.slice(1);
    if (
      first === first.toLocaleUpperCase('tr-TR') &&
      first !== first.toLocaleLowerCase('tr-TR') &&
      rest !== rest.toLocaleUpperCase('tr-TR')
    ) {
      const norm = normalizeWordForCheck(clean);
      if (!TURKISH_ORDINARY_STOPWORDS.has(norm)) {
        count += 1;
      }
    }
  }
  return count;
}

function computeMeaningfulWordRatio(sentenceText: string): {
  meaningfulCount: number;
  totalCount: number;
  ratio: number;
} {
  const tokens = sentenceText.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { meaningfulCount: 0, totalCount: 0, ratio: 0 };
  let meaningfulCount = 0;
  for (const tok of tokens) {
    const norm = normalizeWordForCheck(tok);
    if (!norm) continue;
    if (/\d/.test(norm)) {
      meaningfulCount += 1;
      continue;
    }
    if (norm.length >= 3 && !TURKISH_ORDINARY_STOPWORDS.has(norm)) {
      meaningfulCount += 1;
    }
  }
  return {
    meaningfulCount,
    totalCount: tokens.length,
    ratio: meaningfulCount / tokens.length,
  };
}

function scoreCompleteHighlightSentence(
  sentenceText: string,
  wordCount: number,
  _scene: TimelineScene | undefined
): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];

  const lowerTr = sentenceText.toLocaleLowerCase('tr-TR');
  const hasMilestone = FIRST_MILESTONE_RE.test(lowerTr);
  const hasDateNum = DATE_NUMBER_STAT_RE.test(lowerTr);
  const hasContrast = CONTRAST_TURNING_RE.test(lowerTr);
  const hasQuote = QUOTE_CHAR_RE.test(sentenceText) || DIALOGUE_VERB_RE.test(lowerTr);
  const hasQuestion = QUESTION_WORD_RE.test(lowerTr);
  const hasThesis = THESIS_EMPHASIS_RE.test(lowerTr);
  const properCount = countNonInitialProperNouns(sentenceText);
  const { meaningfulCount, ratio } = computeMeaningfulWordRatio(sentenceText);

  if (hasMilestone) {
    score += 4.8;
    reasons.push('ilk_donum');
  }

  if (hasDateNum) {
    score += 4.0;
    reasons.push('tarih_sayi');
  }

  if (hasContrast) {
    score += 3.8;
    reasons.push('guclu_tezat');
  }

  if (hasQuote) {
    score += 3.0;
    reasons.push('alinti');
  }

  if (hasQuestion) {
    score += 4.2;
    reasons.push('soru');
  }

  if (properCount >= 1) {
    score += Math.min(3.2, properCount * 1.8);
    reasons.push('ozel_kavram');
  }

  if (hasThesis) {
    score += 2.2;
    reasons.push('keskin_tez');
  }

  if (wordCount >= 3 && wordCount <= 6 && isSentenceTerminatingToken(sentenceText) && (hasDateNum || hasMilestone || hasContrast || hasQuestion || properCount >= 1)) {
    score += 0.9;
    reasons.push('kisa_tez');
  }

  // v4.9.6: Penalize ordinary/filler Turkish sentences heavily unless backed by hard factual signal
  if (ORDINARY_FILLER_SENTENCE_RE.test(sentenceText.trim()) && !hasDateNum && !hasMilestone) {
    score -= 4.5;
    reasons.push('dolgu_elendi');
  }
  if (meaningfulCount < 2 || ratio < 0.35) {
    score -= 3.5;
    reasons.push('dusuk_bilgi_yogunlugu');
  }

  return { score: Number(score.toFixed(2)), reasons };
}

/**
 * Returns ALL eligible complete short sentences (2–8 words, or high-impact <= 9 words)
 * for the pre-render highlight editor and the `highlights` mode selector.
 *
 * v4.9.6 Guarantees:
 * - Zero chopped mid-sentence fragments (ONLY complete sentences ending in . ! ? …).
 * - Automatic double-text protection on ALL text-focused motion scenes (`custom_html`,
 *   `highlighter_doc`, `quote_card`, `split_compare`, etc.) AND selective subtitle windows.
 * - Strict editorial selectivity: max ~1.5–1.8 highlights/min, >= 14s min spacing,
 *   broad Turkish filler/stopword/auxiliary blacklist, prioritizing dates, numbers,
 *   named concepts, turning points, and strong contrasts.
 * - Honors `options.highlightSelection` user checkbox overrides 1:1.
 */
export function getKineticHighlightCandidates(
  segments: TranscriptSegment[],
  options: Omit<KineticSubtitleBuildOptions, 'mode'> = {}
): KineticHighlightCandidate[] {
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const chapterAvoidWindowSec = Math.max(0, options.chapterAvoidWindowSec ?? 4.0);
  // v4.9.6: Strict minimum 14s gap between consecutive auto-highlights (default 18s)
  const minHighlightGapSec = Math.max(14.0, options.minHighlightGapSec ?? 18.0);
  const maxAutoHighlights = Math.max(1, Math.min(24, options.maxAutoHighlights ?? 18));
  const closingFarewellGuardSec = Math.max(0, options.closingFarewellGuardSec ?? 15.0);
  const selectionMap = options.highlightSelection || {};
  // v5.2.19: Guard against legacy full-transcript .srt arrays accidentally passed as `selectiveSubtitles`
  // (which cover 70%+ of all segments and would otherwise wipe out every kinetic candidate to `0 aday`).
  const rawSelective = options.selectiveSubtitles;
  const selectiveSubtitles =
    Array.isArray(rawSelective) &&
    rawSelective.length >= 100 &&
    segments.length > 0 &&
    rawSelective.length >= segments.length * 0.7
      ? undefined
      : rawSelective;

  const { words } = extractTimedWordsFromSegments(segments);
  if (words.length === 0) return [];

  const lastWordEndSec = words[words.length - 1].endSec;
  const lastSceneEndSec =
    options.scenes && options.scenes.length > 0
      ? Math.max(...options.scenes.map((s) => (Number.isFinite(s.endSec) ? s.endSec : 0)))
      : 0;
  const effectiveClosingEndSec = Math.max(lastWordEndSec, lastSceneEndSec);
  const closingGuardStartSec = Math.max(0, effectiveClosingEndSec - closingFarewellGuardSec);
  const totalSpanSec = Math.max(1, lastWordEndSec - words[0].startSec);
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

    // v4.9.6: Pre-filter colliding selective subtitle windows at UI/generation stage
    if (!forceOn && overlapsSelectiveSubtitles(startSec, endSec, selectiveSubtitles, 0.15)) {
      continue;
    }

    // Smart double-text protection over ALL high-text motion/custom_html scenes
    if (
      !forceOn &&
      (isTextHeavyDocumentScene(scene) ||
        overlapsTextHeavyDocumentScene(startSec, endSec, options.scenes, text))
    ) {
      continue;
    }

    // v4.0-B: Never select generic closing/farewell/subscribe CTA sentences in the final 15s
    if (
      !forceOn &&
      closingFarewellGuardSec > 0 &&
      endSec >= closingGuardStartSec &&
      isClosingFarewellCtaSentence(text)
    ) {
      continue;
    }

    const { score, reasons } = scoreCompleteHighlightSentence(text, utterance.length, scene);
    const isHighImpact = score >= 3.5;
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

  // v4.9.6 Strict Editorial Density Cap: max ~1.5–1.8 highlights/min (50%+ leaner than legacy)
  const durationMin = Math.max(0.5, totalSpanSec / 60.0);
  const densityCap = Math.max(1, Math.floor(durationMin * 1.65));
  const desiredAutoCount = Math.min(densityCap, maxAutoHighlights, rawCandidates.length);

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

  // 2) Pick ONLY high-editorial-value sentences (score >= 3.2) respecting chapter guard & >= 14s spacing
  const eligible = rawCandidates
    .filter((item) => !item.forceOn && !item.cand.blockedByChapter)
    .sort(
      (a, b) =>
        b.cand.highlightScore - a.cand.highlightScore ||
        a.cand.startSec - b.cand.startSec
    );

  for (const item of eligible) {
    if (autoPicked.length >= desiredAutoCount) break;
    if (item.cand.highlightScore < 3.2) continue;
    if (fitsSpacing(item.cand, minHighlightGapSec)) {
      item.cand.isAutoSelected = true;
      autoPicked.push(item.cand);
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

  const rawSelectiveForAll = options.selectiveSubtitles;
  const effectiveSelectiveForAll =
    Array.isArray(rawSelectiveForAll) &&
    rawSelectiveForAll.length >= 100 &&
    segments.length > 0 &&
    rawSelectiveForAll.length >= segments.length * 0.7
      ? undefined
      : rawSelectiveForAll;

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

      const text = joinWordsText(chunk);
      if (
        !forceOn &&
        overlapsSelectiveSubtitles(startSec, endSec, effectiveSelectiveForAll, 0.15)
      ) {
        continue;
      }
      if (
        !forceOn &&
        (isTextHeavyDocumentScene(scene) ||
          overlapsTextHeavyDocumentScene(startSec, endSec, options.scenes, text))
      ) {
        continue;
      }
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
 * v5.0.3: Applies ear-sync fine-tuning offset (`-0.60 .. +0.60` sec, default `+0.22`)
 * to a subtitle display timestamp for live preview without mutating raw source cues.
 */
export function applySubtitleSyncOffsetSec(
  rawSec: number,
  syncOffsetSec: number,
  maxSec?: number
): number {
  const base = Number.isFinite(rawSec) ? Math.max(0, rawSec) : 0;
  const safeOff = Number.isFinite(syncOffsetSec) ? clampSubtitleSyncOffsetSec(syncOffsetSec) : 0;
  let shifted = Math.max(0, base + safeOff);
  if (typeof maxSec === 'number' && Number.isFinite(maxSec) && maxSec > 0) {
    shifted = Math.min(maxSec, shifted);
  }
  return Math.round(shifted * 1000) / 1000;
}

/**
 * Finds the active kinetic cue group and exact spoken word index at `currentTimeSec`
 * for the live 16:9 preview canvas.
 * When `syncOffsetSec` is provided (v5.0.3, default `0` for backward compatibility),
 * cue & word display windows shift by `clampSubtitleSyncOffsetSec(syncOffsetSec)` so
 * the preview matches the final burned `kinetic_burn.ass` timing 1:1.
 */
export function findActiveKineticState(
  groups: KineticCueGroup[],
  currentTimeSec: number,
  syncOffsetSec = 0
): ActiveKineticPreviewState | null {
  if (!groups || groups.length === 0 || !Number.isFinite(currentTimeSec)) return null;
  const safeOff =
    syncOffsetSec === 0
      ? 0
      : Number.isFinite(syncOffsetSec)
        ? clampSubtitleSyncOffsetSec(syncOffsetSec)
        : 0;

  let lo = 0;
  let hi = groups.length - 1;
  let matchedGroup: KineticCueGroup | null = null;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const g = groups[mid];
    const gStart = Math.max(0, g.startSec + safeOff);
    const gEnd = Math.max(gStart + 0.04, g.endSec + safeOff);
    if (currentTimeSec < gStart) {
      hi = mid - 1;
    } else if (currentTimeSec > gEnd + 0.04) {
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
    const wStart = Math.max(0, w.startSec + safeOff);
    const wEnd = Math.max(wStart + 0.04, w.endSec + safeOff);
    if (currentTimeSec >= wStart - 0.015 && currentTimeSec <= wEnd + 0.015) {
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

    let groupCursorEndCs = cursorEndCs;
    for (let i = 0; i < group.words.length; i++) {
      const w = group.words[i];
      const rawStartCs = Math.round(Math.max(0, w.startSec) * 100);
      const rawEndCs = Math.round(Math.max(0, w.endSec) * 100);

      const startCs = i === 0 ? Math.max(cursorEndCs, rawStartCs) : Math.max(groupCursorEndCs, rawStartCs);

      if (i > 0 && groupSlices.length > 0 && startCs > groupCursorEndCs) {
        groupSlices.push({
          startCs: groupCursorEndCs,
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

      groupCursorEndCs = endCs;
    }
    cursorEndCs = groupCursorEndCs;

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

export interface KineticAssCapsuleWindow {
  startSec: number;
  endSec: number;
}

function parseAssTimestampToSec(raw: string): number | null {
  const m = String(raw || '')
    .trim()
    .match(/^(\d+):(\d{2}):(\d{2})\.(\d{1,3})$/);
  if (!m) return null;
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  const sec = Number.parseInt(m[3], 10);
  const fracRaw = m[4];
  const frac =
    fracRaw.length === 1
      ? Number.parseInt(fracRaw, 10) / 10
      : fracRaw.length === 2
        ? Number.parseInt(fracRaw, 10) / 100
        : Number.parseInt(fracRaw.slice(0, 3), 10) / 1000;
  if (!Number.isFinite(h) || !Number.isFinite(min) || !Number.isFinite(sec) || !Number.isFinite(frac)) {
    return null;
  }
  return roundMs(h * 3600 + min * 60 + sec + frac);
}

/**
 * v5.2.19: Pure helper that extracts original `KineticCapsule` display windows
 * (`{ startSec, endSec }[]`) from an existing `kinetic_subtitles.ass` script.
 */
export function parseKineticCapsuleWindowsFromAss(assText: string): KineticAssCapsuleWindow[] {
  if (typeof assText !== 'string' || !assText.trim()) return [];
  const lines = assText.split(/\r?\n/);
  const windows: KineticAssCapsuleWindow[] = [];

  for (const line of lines) {
    if (!line.startsWith('Dialogue:')) continue;
    const body = line.slice('Dialogue:'.length);
    const parts = body.split(',');
    if (parts.length < 4) continue;
    const style = (parts[3] || '').trim();
    if (style !== 'KineticCapsule') continue;
    const startSec = parseAssTimestampToSec(parts[1] || '');
    const endSec = parseAssTimestampToSec(parts[2] || '');
    if (startSec === null || endSec === null || endSec <= startSec) continue;
    windows.push({ startSec, endSec });
  }

  windows.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  return windows;
}

/**
 * v5.2.19: Returns true iff the given `.ass` content contains at least one real
 * `Dialogue:` event (e.g. `KineticCapsule`), protecting existing non-empty disk `.ass`
 * files from ever being overwritten by an empty/header-only `.ass`.
 */
export function hasKineticAssDialogueEvents(assText: string | null | undefined): boolean {
  if (typeof assText !== 'string' || !assText.trim()) return false;
  if (parseKineticCapsuleWindowsFromAss(assText).length > 0) return true;
  return /^Dialogue:\s*\d+,/m.test(assText);
}

/**
 * v5.2.19: Recovers a project's `KineticHighlightSelectionMap` by matching original
 * `KineticCapsule` time windows from `kinetic_subtitles.ass` against
 * `getKineticHighlightCandidates(...)`.
 */
export function recoverKineticHighlightSelectionFromAss(
  assText: string,
  candidates: ReadonlyArray<KineticHighlightCandidate>,
  toleranceSec = 0.45
): {
  selection: KineticHighlightSelectionMap;
  matchedCount: number;
  totalCapsules: number;
} {
  const windows = parseKineticCapsuleWindowsFromAss(assText);
  if (windows.length === 0 || !Array.isArray(candidates) || candidates.length === 0) {
    return { selection: {}, matchedCount: 0, totalCapsules: windows.length };
  }

  const tol = Math.max(0.1, Number.isFinite(toleranceSec) ? toleranceSec : 0.45);
  const matchedKeys = new Set<string>();

  for (const win of windows) {
    const winDur = Math.max(0.05, win.endSec - win.startSec);
    let bestCand: KineticHighlightCandidate | null = null;
    let bestDist = Number.POSITIVE_INFINITY;

    for (const cand of candidates) {
      if (matchedKeys.has(cand.key)) continue;
      const startDiff = Math.abs(cand.startSec - win.startSec);
      const endDiff = Math.abs(cand.endSec - win.endSec);
      const ovStart = Math.max(cand.startSec, win.startSec);
      const ovEnd = Math.min(cand.endSec, win.endSec);
      const ovDur = Math.max(0, ovEnd - ovStart);
      const candDur = Math.max(0.05, cand.endSec - cand.startSec);
      const ovRatio = ovDur / Math.min(winDur, candDur);

      const isCloseMatch = startDiff <= tol && endDiff <= tol;
      const isStrongOverlap = ovRatio >= 0.7 && startDiff <= Math.max(tol, 0.8);
      if (!isCloseMatch && !isStrongOverlap) continue;

      const dist = startDiff + endDiff;
      if (dist < bestDist) {
        bestDist = dist;
        bestCand = cand;
      }
    }

    if (bestCand) {
      matchedKeys.add(bestCand.key);
    }
  }

  if (matchedKeys.size === 0) {
    return { selection: {}, matchedCount: 0, totalCapsules: windows.length };
  }

  const selection: KineticHighlightSelectionMap = {};
  for (const cand of candidates) {
    if (matchedKeys.has(cand.key)) {
      selection[cand.key] = true;
    } else if (cand.isAutoSelected) {
      selection[cand.key] = false;
    }
  }

  return {
    selection,
    matchedCount: matchedKeys.size,
    totalCapsules: windows.length,
  };
}
