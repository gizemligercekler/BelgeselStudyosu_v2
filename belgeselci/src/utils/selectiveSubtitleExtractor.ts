/**
 * Belgesel Stüdyosu v4.8.4 — 0-LLM Selective Subtitle Extractor
 *
 * Pure, deterministic regex & linguistic pattern extractor for:
 *  - Quoted direct speech ("...", “...”, «...»)
 *  - Unquoted Turkish speech, scripture, and historical inscription attributions
 *    ("şöyle der", "şöyle diyor", "der ki", "dedi ki", "şöyle buyurur", "buyurur ki",
 *     "diye haykırır", "diye fısıldar", "diye seslenir", "şöyle seslenir",
 *     "şöyle dua eder", "şöyle yazar", "diye yazar", "diye okunur",
 *     "tablette şöyle", "yazıtında şöyle", "kitabında şöyle", "kitabında ... geçer",
 *     "sözleriyle", "şu sözleri kaydeder", plus past-tense equivalents)
 *
 * Enforces strict noise & false-positive guards:
 *  - Minimum 4 words for extracted quote text
 *  - Filters ordinary narrator connectors and YouTube closing CTAs
 *  - Deduplicates exact and overlapping entries
 *  - Preserves millisecond timestamp precision from SRT segments
 *
 * 100% universal across all documentary genres (history, religion, mythology,
 * science, biography, literature, journalism) — 0 LLM calls.
 */

export interface SelectiveSubtitleSegmentInput {
  startSec: number;
  endSec: number;
  text: string;
}

export interface ExtractedSelectiveSubtitle {
  startSec: number;
  endSec: number;
  source: string;
  text: string;
  kind: 'diyalog' | 'ayet' | 'alinti';
}

const OUTRO_CTA_RE =
  /(?:abone\s+ol|kanala\s+üye|kanalımıza\s+(?:abone|üye|katıl)|beğen(?:meyi|diyseniz|in|irseniz|ip)?|bildirim(?:leri)?|zili(?:\s+aç|\s+tıkla)?|yorum(?:larda|lara|larınızı|da|\s+yap|\s+bırak|\s+yaz)?|katıl(?:\s+buton|\s+düğme|arak)?|süper\s+teşekkür|sonraki\s+video|sonraki\s+bölüm|görüşmek\s+üzere|izlediğiniz\s+için|dinlediğiniz\s+için)/iu;

const DIRECT_QUOTE_GLOBAL_RE = /"([^"]{6,})"|“([^”]{6,})”|«([^»]{6,})»/g;

const SCRIPTURE_MARKER_RE =
  /(?:(?<![\p{L}\p{N}_])ayet(?:i|in|inde|te|ler|lerde)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])sure(?:si|sinde|sine|sinin)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])kur['’]?an(?:-ı\s*kerim)?(?:'da|da|'ında)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])tevrat(?:'ta|ta)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])incil(?:'de|de)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])zebur(?:'da|da)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])mezmur(?:lar|larda)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])şöyle\s+buyur(?:ur|du|uyor|ulur|muştur)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])buyurur\s+ki(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])buyurdu\s+ki(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])buyurur(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])buyurulur(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])buyurdu(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])kitabında\s+şöyle(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])kitabında(?![\p{L}\p{N}_])[^.!?]{6,140}(?<![\p{L}\p{N}_])geçer(?![\p{L}\p{N}_]))/iu;

const INSCRIPTION_MARKER_RE =
  /(?:(?<![\p{L}\p{N}_])hadis(?:te|inde|i|ler|lerde)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])kitabe(?:de|sinde|si|ler|leri|lerde|lerinde)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])yazıt(?:ta|ında|ı|lar|ları|larda|larında)?(?:\s+şöyle)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])tablet(?:te|inde|i|ler|leri|lerde|lerinde)?(?:\s+şöyle)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])tablette\s+şöyle(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])yazıtında\s+şöyle(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])kitabında\s+şöyle(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])şöyle\s+yazar(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])şöyle\s+yazıyor(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])şöyle\s+yazılmıştır(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])d[iı]ye\s+yazar(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])diye\s+okunur(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])ferman(?:da|ında)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])mektub(?:unda|da)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])sözleriyle(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])ifadesiyle(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])şu\s+sözleri\s+(?:kaydeder|kaydetmiştir|aktarır|nakleder|bırakır|yazar)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])kitabında(?![\p{L}\p{N}_])[^.!?]{6,140}(?<![\p{L}\p{N}_])geçer(?![\p{L}\p{N}_]))/iu;

const DIALOGUE_MARKER_RE =
  /(?:(?<![\p{L}\p{N}_])şöyle\s+(?:der|diyor|dedi|seslenir|seslendi|haykırır|haykırdı|fısıldar|fısıldadı|dua\s+eder|dua\s+etti|sorar|sordu|cevap\s+verir|cevap\s+verdi|karşılık\s+verir|karşılık\s+verdi|yakarır|yakardı)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])der\s+ki(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])dedi\s+ki(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])buyurur\s+ki(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])buyurdu\s+ki(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])diye\s+(?:haykırır|haykırdı|fısıldar|fısıldadı|seslenir|seslendi|sorar|sordu|bağırır|bağırdı|cevap\s+verir|cevap\s+verdi|uyarır|uyardı|yemin\s+eder|yemin\s+etti|buyurur|buyurdu|emreder|emretti|ekler|ekledi|yakarır|yakardı|dua\s+eder|dua\s+etti)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])(?:kral|peygamber|rahip|başrahip|firavun|elçi|komutan|vezir|sultan|padişah|imparator|bilgin|hükümdar|şeyh|imam|kâhin|kahin|hz\.?\s*\p{L}+)[^.!?]{2,95}(?<![\p{L}\p{N}_])(?:dedi|der|haykırdı|seslendi|fısıldadı)(?![\p{L}\p{N}_]))/iu;

/**
 * Attribution lead-in patterns that introduce a quote/scripture/inscription AFTER the marker.
 */
const LEAD_IN_SPLIT_RE =
  /(?:(?:tablette|tabletinde|yazıtında|yazıtta|kitabesinde|kitabında|metinde|kayıtlarda|belgede|fermanda|mektubunda)\s+şöyle(?:\s+(?:yazar|yazıyor|yazılmıştır|geçer|okunur|denir|anlatılır|buyurulur|buyurur|kaydedilir|der|diyor))?|şu\s+sözleri\s+(?:kaydeder|kaydetmiştir|aktarır|nakleder|bırakır|yazar)|şöyle\s+(?:der|diyor|dedi|buyurur|buyurdu|buyurulur|yazar|yazıyor|yazılmıştır|seslenir|seslendi|haykırır|haykırdı|fısıldar|fısıldadı|dua\s+eder|dua\s+etti|sorar|sordu|cevap\s+verir|cevap\s+verdi|karşılık\s+verir|karşılık\s+verdi|okunur|geçer)|der\s+ki|dedi\s+ki|buyurur\s+ki|buyurdu\s+ki|buyurulur\s+ki|sözleriyle\s+(?:başlar|aktarır|kaydeder|anlatır|seslenir|haykırır|ifade\s+eder|vurgular|özetler)?|ifadesiyle)\s*[:,\-–—]?\s*/iu;

/**
 * Trailing attribution framing where the actual quote comes BEFORE the verb/phrase:
 * e.g., "Ey göklerin efendisi yağmur gönder diye haykırır."
 * or    "Kral şehri koruyacağım sözleriyle halka seslenir."
 */
const TRAILING_ATTRIBUTION_RE =
  /\s+(?:diye\s+(?:haykırır|haykırdı|fısıldar|fısıldadı|seslenir|seslendi|yazar|yazdı|okunur|okundu|sorar|sordu|bağırır|bağırdı|cevap\s+verir|cevap\s+verdi|uyarır|uyardı|yemin\s+eder|yemin\s+etti|buyurur|buyurdu|emreder|emretti|ekler|ekledi|yakarır|yakardı|dua\s+eder|dua\s+etti)|sözleriyle(?:\s+[^.!?]{0,48})?|ifadesiyle(?:\s+[^.!?]{0,48})?|dedi|der)\s*[.!?…]*$/iu;

/**
 * Pattern for "... kitabında <quote/passage> geçer." when no explicit colon/şöyle split exists.
 */
const BOOK_PASSAGE_GECER_RE =
  /^(.*?(?<![\p{L}\p{N}_])kitabında)\s+([^.!?]{12,240}?)\s+(?:diye\s+)?(?:geçer|yazmaktadır|yazar|okunur|yer\s+alır)\s*[.!?…]*$/iu;

/**
 * Ordinary third-person documentary narrator connectors that should NOT be emitted
 * as standalone quotes when they are just bare narrative transitions.
 */
const NARRATOR_NOISE_ONLY_RE =
  /^(?:ancak|fakat|ama|lakin|oysa(?:\s+ki)?|çünkü|zira|böylece|dolayısıyla|nitekim|bunun(?:la)?\s+(?:birlikte|üzerine|sonucunda|yanında)|öte\s+yandan|diğer\s+yandan|daha\s+sonra|ardından|şimdi\s+(?:ise|gelin|gelelim)|işte\s+bu\s+(?:yüzden|nedenle|noktada)|peki\s+ama|bu\s+(?:durumda|nedenle|yüzden|sebeple|dönemde|süreçte))(?![\p{L}\p{N}_])/iu;

const SPECIFIC_CITATION_RE =
  /(?<![\p{L}\p{N}_])(bakara|âl-i\s*imrân|ali\s*imran|nisa|maide|en['’]?am|araf|enfal|tevbe|yunus|hud|yusuf|ra['’]?d|ibrahim|hicr|nahl|isra|kehf|meryem|taha|enbiya|hac|müminun|nur|furkan|şuara|neml|kasas|ankebut|rum|lokman|secde|ahzab|sebe|fatır|yasin|saffat|sad|zümer|mümin|fussilet|şura|zuhruf|duhan|casiye|ahkaf|muhammed|fetih|hucurat|kaf|zariyat|tur|necm|kamer|rahman|vakıa|hadid|mücadele|haşr|mümtehine|saf|cuma|münafikun|teğabün|talak|tahrim|mülk|kalem|hakka|mearic|nuh|cin|müzzemmil|müddessir|kıyamet|insan|mürselat|nebe|naziat|abese|tekvir|infitar|mutaffifin|inşikak|buruc|tarık|ala|ğaşiye|fecr|beled|şems|leyl|duha|inşirah|tin|alak|kadir|beyyine|zilzal|adiyat|karia|tekasür|asr|hümeze|fil|kureyş|maun|kevser|kafirun|nasr|tebbet|ihlas|felak|nas|yaratılış|çıkış|levililer|çölde\s+sayım|tesniye|krallar|samuel|tarihler|mezmurlar|yeşaya|yeremya|daniel|hezekiel|hoşea|matta|markos|luka|yuhanna)\s*(?:suresi(?:nde|nin)?|kitabı(?:nda|nın)?|bölümü?)?\s*(?:[:.,]?\s*(\d{1,3}(?:\s*[:\-]\s*\d{1,3})?))?/iu;

const SPEAKER_MATCH_RE =
  /(?<![\p{L}\p{N}_])(hz\.?\s*(?:muhammed|musa|isa|ibrahim|yusuf|süleyman|davud|davut|nuh|adem|yahya|harun|ismail|yakup|ilyas|ömer|ebubekir|ali|osman)|kral(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]+)?|firavun|başrahip|rahip|peygamber|sultan(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]+)?|padişah|imparator(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]+)?|komutan|vezir|elçi|hükümdar|bilgin|kâhin|kahin|tarihçi|yazar|şair|filozof)(?![\p{L}\p{N}_])/iu;

const INSCRIPTION_SOURCE_RE =
  /(?<![\p{L}\p{N}_])(kiros\s+silindiri|hammurabi\s+kanunları|orhun\s+kitabeleri|rosetta\s+taşı|behis[tu]+n|ugarit\s+tablet(?:i|leri)|amarn[ae]\s+mektuplar[ıi]|gilgameş\s+destan[ıi]|enuma\s+eliş|herodot|buhari|müslim|tirmizi|ibn\s+haldun|ibn\s+işak|taberi)(?![\p{L}\p{N}_])/iu;

const SMALL_TR_WORDS = new Set(['ve', 'ile', 'veya', 'ya', 'da', 'de', 'ki', 'için', 'gibi']);

function roundMs(sec: number): number {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  return Math.round(safe * 1000) / 1000;
}

function toTrTitleWord(word: string, isFirst: boolean): string {
  const clean = word.trim();
  if (!clean) return '';
  const lower = clean.toLocaleLowerCase('tr-TR');
  if (!isFirst && SMALL_TR_WORDS.has(lower)) return lower;
  return lower.charAt(0).toLocaleUpperCase('tr-TR') + lower.slice(1);
}

function countMeaningfulWords(raw: string): number {
  const tokens = String(raw || '')
    .replace(/^["“”'«»\s:,\-–—]+|["“”'«»\s:,\-–—]+$/g, '')
    .split(/\s+/)
    .map((w) => w.replace(/^[,;:"“”'«»()!?….\-–—]+|[,;:"“”'«»()!?….\-–—]+$/g, ''))
    .filter((w) => /\p{L}|\p{N}/u.test(w));
  return tokens.length;
}

function stripOuterQuotes(raw: string): string {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/^["“”'«»\s:,\-–—]+/, '')
    .replace(/["“”'«»\s]+$/, '')
    .trim();
}

function wrapCleanDoubleQuotes(raw: string): string {
  const stripped = stripOuterQuotes(raw);
  if (!stripped) return '';
  return `"${stripped}"`;
}

function normalizeForDedup(raw: string): string {
  return stripOuterQuotes(raw)
    .toLocaleLowerCase('tr-TR')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isLikelyNarratorNoise(rawExtracted: string, fromDirectQuotes: boolean): boolean {
  const stripped = stripOuterQuotes(rawExtracted);
  if (!stripped || stripped.length < 12) return true;
  if (countMeaningfulWords(stripped) < 4) return true;
  if (OUTRO_CTA_RE.test(stripped)) return true;

  if (!fromDirectQuotes) {
    // Reject bare narrator transition sentences that accidentally leaked through
    if (NARRATOR_NOISE_ONLY_RE.test(stripped)) {
      return true;
    }
    // Reject fragments that are merely narrator framing without speech content
    if (
      /^(?:bu\s+sözleri|şöyle|diye|olarak|tarafından|hakkında|üzerine|konusunda)\b/iu.test(
        stripped
      ) &&
      countMeaningfulWords(stripped) <= 5
    ) {
      return true;
    }
  }

  return false;
}

function stripLeadingSpeakerSubject(raw: string): string {
  // When trailing attribution was stripped (e.g. "Kral halka ey dostlarım bana kulak verin diye seslenir"),
  // trim short narrator intro before a colon or comma if present.
  const colonIdx = raw.indexOf(':');
  if (colonIdx > 0 && colonIdx <= 48) {
    const afterColon = raw.slice(colonIdx + 1).trim();
    if (countMeaningfulWords(afterColon) >= 4) {
      return afterColon;
    }
  }
  return raw.trim();
}

function resolveKind(contextText: string): 'diyalog' | 'ayet' | 'alinti' {
  if (SCRIPTURE_MARKER_RE.test(contextText)) return 'ayet';
  if (INSCRIPTION_MARKER_RE.test(contextText)) return 'alinti';
  return 'diyalog';
}

function resolveSourceLabel(
  contextText: string,
  kind: 'diyalog' | 'ayet' | 'alinti'
): string {
  if (kind === 'ayet') {
    const cit = contextText.match(SPECIFIC_CITATION_RE);
    if (cit && cit[1]) {
      const book = cit[1]
        .trim()
        .split(/\s+/)
        .map((w, idx) => toTrTitleWord(w, idx === 0))
        .join(' ');
      if (cit[2]) {
        return `${book}: ${cit[2].replace(/\s+/g, '')}`;
      }
      return book;
    }
    if (/\bkur['’]?an/iu.test(contextText)) return "Kur'an-ı Kerim";
    if (/\btevrat/iu.test(contextText)) return 'Tevrat';
    if (/\bincil/iu.test(contextText)) return 'İncil';
    if (/\bzebur|\bmezmur/iu.test(contextText)) return 'Mezmurlar';
    return 'Kutsal Metin';
  }

  if (kind === 'alinti') {
    const ins = contextText.match(INSCRIPTION_SOURCE_RE);
    if (ins && ins[1]) {
      return ins[1]
        .split(/\s+/)
        .map((w, idx) => toTrTitleWord(w, idx === 0))
        .join(' ');
    }
    if (/\bhadis(?:te|inde|i)?\b/iu.test(contextText)) return 'Hadis';
    if (/\bkitabe(?:de|sinde|si)?\b|\byazıt(?:ta|ında|ı)?\b/iu.test(contextText)) {
      return 'Tarihi Yazıt';
    }
    if (/\btablet(?:te|inde|lerde)?\b/iu.test(contextText)) return 'Antik Tablet';
    if (/\bkitabında\b/iu.test(contextText)) {
      const cit = contextText.match(SPECIFIC_CITATION_RE);
      if (cit && cit[1]) {
        return cit[1]
          .trim()
          .split(/\s+/)
          .map((w, idx) => toTrTitleWord(w, idx === 0))
          .join(' ');
      }
      return 'Tarihi Metin';
    }
    return 'Tarihi Alıntı';
  }

  const spk = contextText.match(SPEAKER_MATCH_RE);
  if (spk && spk[1]) {
    return spk[1]
      .split(/\s+/)
      .map((w, idx) => (/^hz\.?$/i.test(w) ? 'Hz.' : toTrTitleWord(w, idx === 0)))
      .join(' ');
  }
  return 'Konuşmacı';
}

function deduplicateSelectiveSubtitles(
  items: ExtractedSelectiveSubtitle[]
): ExtractedSelectiveSubtitle[] {
  const sorted = [...items].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const out: ExtractedSelectiveSubtitle[] = [];

  for (const item of sorted) {
    const norm = normalizeForDedup(item.text);
    if (!norm) continue;

    let mergedOrSkipped = false;
    for (let j = out.length - 1; j >= 0; j--) {
      const prev = out[j];
      const prevNorm = normalizeForDedup(prev.text);
      const exactSame = norm === prevNorm;
      const overlapsTime = item.startSec <= prev.endSec + 0.35 && item.endSec >= prev.startSec - 0.35;
      const nearInTime = Math.abs(item.startSec - prev.startSec) <= 1.5;

      if (exactSame && (overlapsTime || nearInTime)) {
        mergedOrSkipped = true;
        break;
      }

      if (overlapsTime && (prevNorm.includes(norm) || norm.includes(prevNorm))) {
        // Keep the richer / longer version while keeping earliest valid start
        if (norm.length > prevNorm.length) {
          out[j] = {
            ...item,
            startSec: Math.min(prev.startSec, item.startSec),
            endSec: Math.max(prev.endSec, item.endSec),
          };
        }
        mergedOrSkipped = true;
        break;
      }
    }

    if (!mergedOrSkipped) {
      out.push(item);
    }
  }

  return out;
}

/**
 * 0-AI Deterministic Selective Subtitle Extractor (Dialogue, Scripture & Historical Quotes).
 * Preserves millisecond SRT timestamps and filters out short (< 4 words), noisy,
 * narrator-only, or duplicate captures.
 */
export function extractSelectiveSubtitlesOffline(
  segments: SelectiveSubtitleSegmentInput[]
): ExtractedSelectiveSubtitle[] {
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const ordered = segments.map((s) => {
    const startSec = roundMs(Number(s.startSec) || 0);
    const rawEnd = roundMs(Number(s.endSec) || 0);
    const endSec = rawEnd > startSec ? rawEnd : roundMs(startSec + 0.5);
    return {
      startSec,
      endSec,
      text: String(s.text || '').replace(/\s+/g, ' ').trim(),
    };
  });

  const rawEntries: ExtractedSelectiveSubtitle[] = [];
  const consumed = new Set<number>();

  for (let i = 0; i < ordered.length; i++) {
    if (consumed.has(i)) continue;
    const seg = ordered[i];
    if (!seg.text || seg.text.length < 6) continue;
    if (OUTRO_CTA_RE.test(seg.text)) continue;

    // 1. Direct quoted speech ("...", “...”, «...») — supports multiple quotes per segment
    const directQuotes: string[] = [];
    DIRECT_QUOTE_GLOBAL_RE.lastIndex = 0;
    let qm: RegExpExecArray | null;
    while ((qm = DIRECT_QUOTE_GLOBAL_RE.exec(seg.text)) !== null) {
      const candidate = (qm[1] || qm[2] || qm[3] || '').trim();
      if (candidate && !isLikelyNarratorNoise(candidate, true)) {
        directQuotes.push(candidate);
      }
    }

    if (directQuotes.length > 0) {
      const kind = resolveKind(seg.text);
      const source = resolveSourceLabel(seg.text, kind);
      for (const qText of directQuotes) {
        const quoted = wrapCleanDoubleQuotes(qText);
        if (!quoted) continue;
        rawEntries.push({
          startSec: seg.startSec,
          endSec: seg.endSec,
          source,
          text: quoted,
          kind,
        });
      }
      continue;
    }

    // 2. Unquoted Turkish attribution / scripture / inscription patterns
    const hasScripture = SCRIPTURE_MARKER_RE.test(seg.text);
    const hasInscription = INSCRIPTION_MARKER_RE.test(seg.text);
    const hasDialogue = DIALOGUE_MARKER_RE.test(seg.text);

    if (!hasScripture && !hasInscription && !hasDialogue) {
      continue;
    }

    const kind = resolveKind(seg.text);
    let startSec = seg.startSec;
    let endSec = seg.endSec;
    let extractedText = '';

    // 2a. Explicit lead-in split ("şöyle der", "der ki", "buyurur ki", "tablette şöyle", "şu sözleri kaydeder", etc.)
    const leadMatch = seg.text.match(LEAD_IN_SPLIT_RE);
    if (leadMatch && typeof leadMatch.index === 'number') {
      const afterLead = seg.text.slice(leadMatch.index + leadMatch[0].length).trim();
      const beforeLead = seg.text.slice(0, leadMatch.index).trim();

      if (countMeaningfulWords(afterLead) >= 4 && !isLikelyNarratorNoise(afterLead, false)) {
        extractedText = afterLead;
      } else if (
        /\b(?:sözleriyle|ifadesiyle)\b/iu.test(leadMatch[0]) &&
        countMeaningfulWords(beforeLead) >= 4 &&
        !isLikelyNarratorNoise(stripLeadingSpeakerSubject(beforeLead), false)
      ) {
        extractedText = stripLeadingSpeakerSubject(beforeLead);
      } else if (afterLead.length < 12 && i + 1 < ordered.length) {
        // Lead-in sits at the end of segment i -> actual quote begins in segment i+1
        const nextSeg = ordered[i + 1];
        const gap = nextSeg.startSec - seg.endSec;
        if (
          nextSeg.text &&
          gap < 1.8 &&
          !OUTRO_CTA_RE.test(nextSeg.text) &&
          !isLikelyNarratorNoise(nextSeg.text, false)
        ) {
          consumed.add(i + 1);
          startSec = nextSeg.startSec;
          endSec = nextSeg.endSec;
          extractedText = nextSeg.text;
        }
      }
    }

    // 2b. "kitabında ... geçer" pattern without explicit "şöyle"
    if (!extractedText) {
      const bookPassage = seg.text.match(BOOK_PASSAGE_GECER_RE);
      if (bookPassage && bookPassage[2]) {
        const clause = stripOuterQuotes(bookPassage[2]);
        if (!isLikelyNarratorNoise(clause, false)) {
          extractedText = clause;
        }
      }
    }

    // 2c. Trailing Turkish framing ("... diye haykırır.", "... diye fısıldar.", "... diye okunur.", "... sözleriyle.")
    if (!extractedText && TRAILING_ATTRIBUTION_RE.test(seg.text)) {
      const strippedTrailing = stripLeadingSpeakerSubject(
        seg.text.replace(TRAILING_ATTRIBUTION_RE, '').trim()
      );
      if (!isLikelyNarratorNoise(strippedTrailing, false)) {
        extractedText = strippedTrailing;
      }
    }

    if (!extractedText || isLikelyNarratorNoise(extractedText, false)) {
      continue;
    }

    const quoted = wrapCleanDoubleQuotes(extractedText);
    if (!quoted) continue;

    const source = resolveSourceLabel(seg.text, kind);
    const safeEnd = endSec > startSec + 0.35 ? endSec : roundMs(startSec + 1.5);

    rawEntries.push({
      startSec,
      endSec: safeEnd,
      source,
      text: quoted,
      kind,
    });
  }

  return deduplicateSelectiveSubtitles(rawEntries);
}
