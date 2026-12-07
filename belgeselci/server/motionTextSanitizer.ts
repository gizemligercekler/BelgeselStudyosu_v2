/**
 * Deterministic Turkish typography, motion-template text sanitization,
 * and custom_html post-sanitization safety net.
 */

export const GENERIC_SCENE_TITLE_RE =
  /^(?:sahne|scene|clip|klip|b[öo]l[üu]m\s*yok|b[öo]l[üu]m|k[ıi]s[ıi]m|kare|g[öo]rsel|slide|shot|part|untitled|ba[şs]l[ıi]ks[ıi]z|tarihsel\s+sahne|belgesel\s+sahnesi)\s*(?:#|no\.?)?\s*\d*$/iu;

const SENTENCE_ABBREV_RE =
  /(?:M\.?\s*[ÖO]|M\.?\s*S|Dr|Prof|Hz|yy|vb|vd|vs|bkz|sf|st|No)\.$/i;

export const DEFAULT_TR_TITLE_SMALL_WORDS = new Set<string>([
  've',
  'veya',
  'ile',
  'da',
  'de',
  'ki',
  'mi',
  'mı',
  'mu',
  'mü',
  'için',
  'gibi',
  'ama',
  'fakat',
  'ancak',
  'ya',
  'bir',
  'bu',
  'şu',
  'o',
  'ise',
  'hem',
  'ne',
  'kadar',
  'göre',
  'karşı',
  'üzere',
  'olan',
  'olarak',
]);

const TR_DANGLING_END_WORDS = new Set<string>([
  've',
  'veya',
  'ama',
  'fakat',
  'ancak',
  'lakin',
  'ile',
  'için',
  'icin',
  'gibi',
  'kadar',
  'göre',
  'gore',
  'karşı',
  'karsi',
  'üzere',
  'uzere',
  'ki',
  'da',
  'de',
  'hem',
  'ya',
  'ne',
  'çünkü',
  'cunku',
  'eğer',
  'eger',
  'oysa',
  'halbuki',
  'olan',
  'olarak',
  'bu',
  'şu',
  'su',
  'o',
  'bir',
  'her',
  'tüm',
  'tum',
  'bütün',
  'butun',
  'sonra',
  'önce',
  'once',
  'daha',
  'çok',
  'cok',
  'en',
  'bile',
  'artık',
  'artik',
  'hatta',
  'sadece',
  'yalnızca',
  'yalnizca',
  'ise',
  'diye',
  'rağmen',
  'ragmen',
]);

// Turkish converb endings like "düzenleyip", "giderek" when standing at end of a fragment without period
const TR_CONVERB_END_RE = /^[a-zçğıöşü]{3,}(?:[ıiuü]p|[ae]r[ae]k)$/iu;

/**
 * Returns true if the string is empty or a generic placeholder label like
 * "Sahne 4", "Sahne #13", "Scene 9", "Clip 2", "Klip 3", "Bölüm Yok".
 */
export function isGenericSceneTitle(raw: unknown): boolean {
  const clean = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return true;
  return GENERIC_SCENE_TITLE_RE.test(clean);
}

/**
 * Cleans a motion-template title; returns "" for empty or generic labels ("Sahne 4", etc.).
 */
export function sanitizeMotionTitle(raw: unknown, maxChars = 72): string {
  let clean = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || isGenericSceneTitle(clean)) return '';
  if (maxChars > 0 && clean.length > maxChars) {
    let cut = clean.slice(0, maxChars);
    const nextChar = clean[maxChars];
    if (nextChar && !/[\s.,!?;:)\]]/.test(nextChar)) {
      const sp = cut.lastIndexOf(' ');
      if (sp > 0) cut = cut.slice(0, sp);
    }
    clean = cut.replace(/[,;:\-–—(\[\s]+$/g, '').trim();
  }
  return isGenericSceneTitle(clean) ? '' : clean;
}

/**
 * Detects broken / half-cut narrative fragments that must NEVER be displayed as
 * subtitle/caption text (e.g., "Ama o tepede,", "Arkeologların", "...şölenler düzenleyip").
 */
export function isBrokenSentenceFragment(raw: unknown): boolean {
  const clean = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return true;

  // Starts with ellipsis or dangling punctuation
  if (/^(?:\.\.\.|…|[,;:\-–—])/.test(clean)) return true;

  // Starts with a lowercase letter (continuation from mid-sentence)
  const firstAlpha = clean.match(/[A-Za-zÇĞİÖŞÜçğıöşü]/);
  if (firstAlpha) {
    const ch = firstAlpha[0];
    if (ch === ch.toLocaleLowerCase('tr-TR') && ch !== ch.toLocaleUpperCase('tr-TR')) {
      return true;
    }
  }

  // Ends with comma, semicolon, colon, dash, open bracket, or ellipsis
  if (/(?:\.\.\.|…|[,;:\-–—(\[])$/.test(clean)) return true;

  const hasTerminalPunct = /[.!?]["”'’)\]]*$/.test(clean);
  const words = clean.split(/\s+/).filter(Boolean);

  // 1-3 word disconnected fragments without sentence-ending punctuation
  if (words.length <= 3 && !hasTerminalPunct) return true;

  const lastWord = words[words.length - 1]
    .replace(/^["“”'’(\[]+|["“”'’)\].!?,;:]+$/g, '')
    .toLocaleLowerCase('tr-TR');

  if (!hasTerminalPunct) {
    if (TR_DANGLING_END_WORDS.has(lastWord)) return true;
    if (TR_CONVERB_END_RE.test(lastWord)) return true;
  }

  return false;
}

/**
 * Sanitizes a subtitle/caption string:
 * - If longer than `maxChars`, ONLY cuts at a full sentence boundary (`.`, `!`, `?`),
 *   respecting Turkish abbreviations (`M.Ö.`, `M.S.`, `Dr.`, `Prof.`, `Hz.`, `yy.`, `vb.`).
 * - If no full sentence fits inside `maxChars`, returns `""` instead of cutting mid-sentence.
 * - Rejects any broken / partial / comma-terminated / 1-3 word fragment (`""`).
 */
export function sanitizeMotionSubtitle(raw: unknown, maxChars = 160): string {
  const clean = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';

  const limit = Math.max(24, Math.floor(Number(maxChars) || 160));
  let candidate = clean;

  if (clean.length > limit) {
    const windowSlice = clean.slice(0, limit);
    let foundSentence = '';
    for (let i = windowSlice.length - 1; i >= 16; i--) {
      const ch = windowSlice[i];
      if (ch !== '.' && ch !== '!' && ch !== '?') continue;
      const nextOrig = clean[i + 1];
      if (nextOrig && !/[\s"”'’)\]]/.test(nextOrig)) continue;
      const sub = windowSlice.slice(0, i + 1).trim();
      if (ch === '.' && SENTENCE_ABBREV_RE.test(sub)) continue;
      const withQuote =
        nextOrig && /["”'’]/.test(nextOrig) && i + 2 <= limit
          ? clean.slice(0, i + 2).trim()
          : sub;
      foundSentence = withQuote;
      break;
    }
    if (!foundSentence) {
      return '';
    }
    candidate = foundSentence;
  }

  return isBrokenSentenceFragment(candidate) ? '' : candidate;
}

const KNOWN_UPPERCASE_ACRONYMS = new Set<string>([
  'DNA', 'RNA', 'ABD', 'TBMM', 'UNESCO', 'NATO', 'BBC', 'NASA', 'ESA', 'CERN',
  'CIA', 'FBI', 'MIT', 'AI', 'SFX', 'MP4', 'SRT', 'HTML', 'SVG', 'GPS', 'BM',
  'AB', 'TC', 'TTK', 'TSK', 'MÖ', 'MS', 'SSCB', 'OSB', 'TRT',
]);

function isLikelyAcronym(root: string, wholePhraseIsAllCaps: boolean): boolean {
  if (!/^[A-ZÇĞİÖŞÜ]{2,}$/.test(root)) return false;
  if (KNOWN_UPPERCASE_ACRONYMS.has(root)) return true;
  if (wholePhraseIsAllCaps) return false;
  // In mixed-case text, treat short <= 4-char all-caps tokens (not common small words) as acronyms
  return root.length <= 4 && !DEFAULT_TR_TITLE_SMALL_WORDS.has(root.toLocaleLowerCase('tr-TR'));
}

function titleCaseTurkishSegment(
  segment: string,
  isFirstWord: boolean,
  smallWords: Set<string>,
  wholePhraseIsAllCaps = false
): string {
  if (!segment) return '';

  // Preserve leading/trailing brackets or double quotes while keeping internal apostrophes intact
  const edgeMatch = segment.match(/^([("“«\[]*)(.+?)([)"”»\].,!?;:]*)$/);
  const lead = edgeMatch ? edgeMatch[1] : '';
  const core = edgeMatch ? edgeMatch[2] : segment;
  const trail = edgeMatch ? edgeMatch[3] : '';

  // Era / honorific abbreviations (avoid doubling trailing period already captured in `trail`)
  const trailNoLeadDot = trail.replace(/^\.+/, '');
  if (/^m\.?\s*[öo]\.?$/i.test(core)) return `${lead}M.Ö.${trailNoLeadDot}`;
  if (/^m\.?\s*s\.?$/i.test(core)) return `${lead}M.S.${trailNoLeadDot}`;
  if (/^hz\.?$/i.test(core)) return `${lead}Hz.${trailNoLeadDot}`;
  if (/^dr\.?$/i.test(core)) return `${lead}Dr.${trailNoLeadDot}`;
  if (/^prof\.?$/i.test(core)) return `${lead}Prof.${trailNoLeadDot}`;
  if (/^yy\.?$/i.test(core)) return `${lead}yy.${trailNoLeadDot}`;

  // Split on the FIRST internal apostrophe (' or ’): suffix MUST stay lowercase in tr-TR!
  const aposMatch = core.match(/^([^'’]+)(['’])(.*)$/);
  const root = aposMatch ? aposMatch[1] : core;
  const apos = aposMatch ? aposMatch[2] : '';
  const suffix = aposMatch ? aposMatch[3] : '';

  // Preserve genuine uppercase acronyms (e.g. DNA'sı, ABD'nin, TBMM'de) without breaking ALL-CAPS headings
  if (isLikelyAcronym(root, wholePhraseIsAllCaps)) {
    const cleanSuffix = suffix ? `${apos}${suffix.toLocaleLowerCase('tr-TR')}` : '';
    return `${lead}${root}${cleanSuffix}${trail}`;
  }

  // Numbers with apostrophe suffix (e.g. 9600'de, 1994'te)
  if (/^\d+(?:[.,]\d+)*$/.test(root)) {
    const cleanSuffix = suffix ? `${apos}${suffix.toLocaleLowerCase('tr-TR')}` : '';
    return `${lead}${root}${cleanSuffix}${trail}`;
  }

  const lowerRoot = root.toLocaleLowerCase('tr-TR');
  const titledRoot =
    !isFirstWord && !apos && smallWords.has(lowerRoot)
      ? lowerRoot
      : lowerRoot.charAt(0).toLocaleUpperCase('tr-TR') + lowerRoot.slice(1);

  const lowerSuffix = suffix ? `${apos}${suffix.toLocaleLowerCase('tr-TR')}` : '';
  return `${lead}${titledRoot}${lowerSuffix}${trail}`;
}

/**
 * Formats a single Turkish word to Title Case without ever capitalizing
 * suffixes after an apostrophe (`'` or `’`) and fully obeying Turkish i->İ / ı->I rules.
 */
export function toTurkishTitleWord(
  word: string,
  isFirst: boolean,
  smallWords: Set<string> = DEFAULT_TR_TITLE_SMALL_WORDS,
  wholePhraseIsAllCaps = false
): string {
  const clean = String(word || '').trim();
  if (!clean) return '';

  // Handle hyphenated Turkish compounds like "avcı-toplayıcı'nın" -> "Avcı-Toplayıcı'nın"
  if (clean.includes('-') && !/^-+$/.test(clean)) {
    return clean
      .split('-')
      .map((part, idx) =>
        titleCaseTurkishSegment(part, isFirst && idx === 0, smallWords, wholePhraseIsAllCaps)
      )
      .join('-');
  }

  return titleCaseTurkishSegment(clean, isFirst, smallWords, wholePhraseIsAllCaps);
}

/**
 * Converts a Turkish phrase/heading into proper Turkish Title Case:
 * - Never splits on apostrophes (`'`, `’`) or capitalizes suffixes (`Ovası'nda`, `Göbeklitepe’nin`).
 * - Properly handles Turkish `i -> İ`, `ı -> I`, `İ -> i`, `I -> ı`.
 * - Preserves acronyms (`DNA'sı`) and era markers (`M.Ö.`, `M.S.`).
 */
export function toTurkishTitleCase(
  input: string,
  smallWords: Set<string> = DEFAULT_TR_TITLE_SMALL_WORDS
): string {
  const normalized = String(input || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return '';
  const hasLowerAlpha = /[a-zçğıöşü]/.test(normalized);
  const wholePhraseIsAllCaps = !hasLowerAlpha && /[A-ZÇĞİÖŞÜ]/.test(normalized);
  return normalized
    .split(' ')
    .map((word, idx) => toTurkishTitleWord(word, idx === 0, smallWords, wholePhraseIsAllCaps))
    .join(' ');
}

const FORBIDDEN_CUSTOM_HTML_TEXT_RE =
  /(?:SAHNE\s+ZAMANI|SAHNE\s+AKI[ŞS]I|BELGESEL\s+ANLATIMI|\b\d+(?:[.,]\d+)?\s*(?:s|sn)\s*\/\s*\d+(?:[.,]\d+)?\s*(?:s|sn)\b|\b\d{1,2}:\d{2}(?:\.\d+)?\s*\/\s*\d{1,2}:\d{2}(?:\.\d+)?\b)/iu;

const CUSTOM_HTML_RUNTIME_SANITIZER = `<style data-motion-sanitizer="1">
[data-sanitized-forbidden="1"] { display: none !important; visibility: hidden !important; opacity: 0 !important; pointer-events: none !important; }
</style>
<script data-motion-sanitizer="1">
(function () {
  if (window.__MOTION_SANITIZER_INSTALLED__) return;
  window.__MOTION_SANITIZER_INSTALLED__ = true;
  var LABEL_RE = /(?:SAHNE\\s+ZAMANI|SAHNE\\s+AKI[ŞS]I|BELGESEL\\s+ANLATIMI)/i;
  var TIMER_RE = /(?:\\b\\d+(?:[.,]\\d+)?\\s*(?:s|sn)\\s*\\/\\s*\\d+(?:[.,]\\d+)?\\s*(?:s|sn)\\b|\\b\\d{1,2}:\\d{2}(?:\\.\\d+)?\\s*\\/\\s*\\d{1,2}:\\d{2}(?:\\.\\d+)?\\b)/i;
  var SKIP_TAGS = { HTML: 1, BODY: 1, HEAD: 1, MAIN: 1, ARTICLE: 1, SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, TITLE: 1, SVG: 1, CANVAS: 1, IMG: 1 };
  var PROTECTED_ID_CLASS_RE = /(?:^|\\b)(?:stage|app|root|scene|main|viewport|canvas-wrap|scene-container|content-wrap|wrapper)(?:\\b|$)/i;

  function isProtectedContainer(el) {
    if (!el || SKIP_TAGS[el.tagName] || el === document.body || el === document.documentElement) return true;
    var id = String(el.id || '');
    var cls = typeof el.className === 'string' ? el.className : '';
    if (PROTECTED_ID_CLASS_RE.test(id) || PROTECTED_ID_CLASS_RE.test(cls)) return true;
    if (el.querySelector && el.querySelector('canvas, img, main, article, h1')) return true;
    var svgs = el.querySelectorAll ? el.querySelectorAll('svg') : [];
    for (var i = 0; i < svgs.length; i++) {
      var r = svgs[i].getBoundingClientRect ? svgs[i].getBoundingClientRect() : null;
      if (!r || r.width >= 240 || r.height >= 180) return true;
    }
    return false;
  }

  function isSmallHudWidget(el) {
    if (!el || isProtectedContainer(el)) return false;
    var txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    if (!txt || txt.length > 260) return false;
    var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.height > 0) {
      // Strictly protect main scene wrappers: only hide small leaf/HUD widget blocks (height < 220px)
      if (rect.height >= 220 || rect.width >= 1100 || (rect.width * rect.height) >= 1920 * 1080 * 0.16) {
        return false;
      }
    }
    return true;
  }

  function hideNode(el) {
    if (!isSmallHudWidget(el)) return;
    el.setAttribute('data-sanitized-forbidden', '1');
    el.style.setProperty('display', 'none', 'important');
    el.style.setProperty('visibility', 'hidden', 'important');
  }

  function sweepForbiddenDom() {
    if (!document || !document.body) return;
    var nodes = document.body.querySelectorAll('div, aside, section, footer, header, p, span, small, h2, h3, h4, label');
    // Traverse BOTTOM-UP (leaf widgets first) so ancestor layout containers are NEVER hidden!
    for (var i = nodes.length - 1; i >= 0; i--) {
      var el = nodes[i];
      if (!el || SKIP_TAGS[el.tagName] || el.getAttribute('data-sanitized-forbidden') === '1') continue;
      if (el.querySelector && el.querySelector('[data-sanitized-forbidden="1"]')) continue;
      if (!isSmallHudWidget(el)) continue;
      var txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!LABEL_RE.test(txt) && !TIMER_RE.test(txt)) continue;
      var target = el;
      var parent = el.parentElement;
      if (
        parent &&
        parent !== document.body &&
        parent.children.length <= 3 &&
        isSmallHudWidget(parent)
      ) {
        target = parent;
      }
      hideNode(target);
    }
  }

  function wrapSetTime() {
    if (typeof window.setTime === 'function' && !window.setTime.__motionSanitizedWrapped) {
      var origSetTime = window.setTime;
      var wrapped = function (t, d) {
        var res = origSetTime.apply(this, arguments);
        try { sweepForbiddenDom(); } catch (_) {}
        return res;
      };
      wrapped.__motionSanitizedWrapped = true;
      window.setTime = wrapped;
    }
  }

  wrapSetTime();
  try { sweepForbiddenDom(); } catch (_) {}
  window.addEventListener('DOMContentLoaded', function () { wrapSetTime(); sweepForbiddenDom(); });
  window.addEventListener('load', function () { wrapSetTime(); sweepForbiddenDom(); });
  window.__sweepForbiddenMotionDom = sweepForbiddenDom;
})();
</script>`;

/**
 * Deterministic post-sanitizer for AI-generated custom_html scenes:
 * - Marks & hides ONLY small leaf/HUD containers labeled SAHNE ZAMANI / SAHNE AKIŞI / BELGESEL ANLATIMI
 *   or containing debug duration ratios like "10.4s / 15.9s" or "00:11 / 00:20".
 * - Strictly preserves main/app/stage/wrapper/content containers so scene content can never vanish.
 * - Injects an idempotent bottom-up runtime DOM guard so dynamic setTime() debug timers/boxes are also hidden.
 */
export function sanitizeCustomMotionHtml(rawHtml: string): string {
  if (!rawHtml || typeof rawHtml !== 'string') return rawHtml;

  const tagRe =
    /(<(?:div|aside|section|footer|header|p|span|small)\b[^>]*>)((?:(?!<(?:div|aside|section|footer|header)\b)[\s\S])*?)(<\/(?:div|aside|section|footer|header|p|span|small)>)/gi;

  let sanitized = rawHtml.replace(tagRe, (full, openTag: string, inner: string, closeTag: string) => {
    if (/<(?:canvas|img|svg|main|article|body|h1)\b/i.test(inner)) return full;
    if (
      /\b(?:id|class)\s*=\s*["'][^"']*\b(?:stage|app|root|scene|main|viewport|wrapper|container|content)\b/i.test(
        openTag
      )
    ) {
      return full;
    }
    const plainText = inner
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!plainText || plainText.length > 260) return full;
    if (!FORBIDDEN_CUSTOM_HTML_TEXT_RE.test(plainText)) return full;
    if (openTag.includes('data-sanitized-forbidden="1"')) return full;
    const injectedOpen = `${openTag.slice(0, -1)} data-sanitized-forbidden="1" style="display:none !important;visibility:hidden !important;">`;
    return `${injectedOpen}${inner}${closeTag}`;
  });

  if (!sanitized.includes('data-motion-sanitizer="1"')) {
    const bodyCloseIdx = sanitized.search(/<\/body\s*>/i);
    if (bodyCloseIdx >= 0) {
      sanitized =
        sanitized.slice(0, bodyCloseIdx) +
        '\n' +
        CUSTOM_HTML_RUNTIME_SANITIZER +
        '\n' +
        sanitized.slice(bodyCloseIdx);
    } else {
      sanitized = `${sanitized}\n${CUSTOM_HTML_RUNTIME_SANITIZER}`;
    }
  }

  return sanitized;
}
