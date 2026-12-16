/**
 * Deterministic Turkish typography, motion-template text sanitization,
 * and custom_html post-sanitization safety net.
 */
import { sanitizeTurkishProperNouns } from './turkishProperNounSanitizer.ts';

export const GENERIC_SCENE_TITLE_RE =
  /^(?:sahne|scene|clip|klip|b[öo]l[üu]m\s*yok|b[öo]l[üu]m|k[ıi]s[ıi]m|kare|g[öo]rsel|slide|shot|part|untitled|ba[şs]l[ıi]ks[ıi]z|tarihsel\s+sahne|belgesel\s+sahnesi|belgesel\s+kapan[ıi][sş][ıi]?(?:\s+ve\s+te[sş]ekk[üu]r)?|kapan[ıi][sş](?:\s+ve\s+te[sş]ekk[üu]r)?|te[sş]ekk[üu]r(?:ler)?|veda(?:\s+sahnesi)?|outro|intro)\s*(?:#|no\.?)?\s*\d*$/iu;

export const META_CLOSING_TITLE_RE =
  /(?:^|[\s·\-–—])(?:belgesel\s+kapan[ıi][sş][ıi]?|kapan[ıi][sş]\s+ve\s+te[sş]ekk[üu]r|izledi[gğ]iniz\s+i[cç]in\s+te[sş]ekk[üu]r|son\s+s[öo]z\s+ve\s+te[sş]ekk[üu]r)(?:$|[\s·\-–—.,!?])/iu;

export const GENERIC_ERA_BADGE_RE =
  /^(?:g[üu]n[üu]m[üu]z(?:de)?|bug[üu]n|tarih\s+boyunca|zamans[ıi]z|insanl[ıi]k\s+tarihi|tarihsel\s+belgesel|tarihsel\s+sahne|belgesel\s+kapan[ıi][sş][ıi]?(?:\s+ve\s+te[sş]ekk[üu]r)?|kapan[ıi][sş](?:\s+ve\s+te[sş]ekk[üu]r)?|te[sş]ekk[üu]r(?:ler)?|veda|outro|intro|giri[sş]|sonu[cç]|belirsiz|bilinmiyor|genel|yok|none|unknown|modern\s+day|present\s+day|timeless|sahne\s*\d*|b[öo]l[üu]m\s*\d*)$/iu;

export const FORBID_SKY_BIRDS_CONTEXT_RE =
  /(?:^|[^a-zçğıöşü])(?:close[\s-]?up|closeup|yak[ıi]n\s?plan|relief|kabartma|oyma|carving|ta[sş](?:lar|ta|ı|tan)?|stone|pillar|dikilita[sş]|s[üu]tun|statue|heyk(?:el|eli|eller)?|b[üu]st|bust|mosque|cathedral|church|synagogue|cami(?:i|si|de)?|kilise(?:si|de)?|sinagog|havra|mabet|tap[ıi]nak\s+i[cç]i|temple\s+interior|interior|i[cç]\s?mek[aâ]n|ev\s+i[cç]i|indoor|room|oda(?:s[ıi]|da)?|hall|nave|altar|dome|kubbe|kapan[ıi][sş]|te[sş]ekk[üu]r|veda|outro|farewell|abone\s+ol|izledi[gğ]iniz|kafatas[ıi]|skull|portre|portrait|y[üu]z[üu]?|face|artifact|bulgu|tablet|yaz[ıi]t|seramik|m[üu]ze|museum)(?=$|[^a-zçğıöşü])/iu;

const SKY_BIRD_ACTOR_TYPES = new Set<string>([
  'vultures',
  'soaring_vultures',
  'raptors',
  'akbaba',
  'akbabalar',
  'bird_flock',
  'birds',
]);

const TORCH_FIRE_ACTOR_TYPES = new Set<string>([
  'torch_fire',
  'torch',
  'fire',
  'campfire',
  'embers',
]);

const DAYLIGHT_OUTDOOR_TORCH_GUARD_RE =
  /(?:^|[^a-zçğıöşü])(?:daylight|daytime|afternoon\s+sun(?:light)?|morning\s+sun(?:light)?|midday\s+sun(?:light)?|harsh\s+sun(?:light)?|bright\s+sun(?:light)?|golden\s+sunlight|sunlit|sunny|under\s+(?:the\s+)?(?:bright\s+|harsh\s+|golden\s+)?sun|open\s+sky\s+sun|g[üu]nd[üu]z|g[üu]ne[şs]li|[öo][ğg]le\s+g[üu]ne[şs]i|ikindi\s+g[üu]ne[şs]i|g[üu]n\s+[ıi][şs][ıi][ğg][ıi])(?=$|[^a-zçğıöşü])/iu;

const NIGHT_OR_DARK_INDOOR_RE =
  /(?:^|[^a-zçğıöşü])(?:night(?:time)?|midnight|nocturnal|pitch\s+dark|dark\s+cave|dark\s+chamber|underground\s+(?:cave|chamber|tomb|tunnel|sanctuary)|torchlit|candlelit|dim\s+interior|gece|karanl[ıi]k\s+(?:ma[ğg]ara|oda|tap[ıi]nak|mezar)|ma[ğg]ara\s+i[cç]i)(?=$|[^a-zçğıöşü])/iu;

const EXPLICIT_VISUAL_FIRE_OVERRIDE_RE =
  /(?:^|[^a-zçğıöşü])(?:wildfire|forest\s+fire|burning\s+(?:city|village|temple|altar|pyre|forest|ships?)|ritual\s+fire|sacrificial\s+fire|funeral\s+pyre|bonfire|campfire|flaming\s+altar|blazing\s+fire|fire\s+pit|yang[ıi]n|rit[üu]el\s+ate[şs]\w*|kurban\s+ate[şs]\w*|kamp\s+ate[şs]\w*|yanan\s+(?:[şs]ehir|tap[ıi]nak|sunak|orman))(?=$|[^a-zçğıöşü])/iu;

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
 * Returns true if the string is empty, a generic placeholder label like
 * "Sahne 4", "Scene 9", "Bölüm Yok", OR a closing/farewell meta title like
 * "Belgesel Kapanışı", "Belgesel Kapanisi ve Tesekkur", "Kapanış ve Teşekkür".
 */
export function isGenericSceneTitle(raw: unknown): boolean {
  const clean = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return true;
  return GENERIC_SCENE_TITLE_RE.test(clean) || META_CLOSING_TITLE_RE.test(clean);
}

/**
 * Cleans an era/location badge string; rejects generic/meta labels like
 * "Günümüz", "Tarih Boyunca", "Zamansız", "İnsanlık Tarihi", "Belgesel Kapanışı".
 */
export function sanitizeCleanEraBadge(raw: unknown, maxChars = 56): string {
  const clean = sanitizeTurkishProperNouns(
    String(raw ?? '')
      .replace(/\s+/g, ' ')
      .trim()
  ).text;
  if (!clean || clean.length < 3) return '';
  const trLower = clean.toLocaleLowerCase('tr-TR');
  if (GENERIC_ERA_BADGE_RE.test(trLower) || isGenericSceneTitle(clean) || isGenericSceneTitle(trLower)) return '';
  if (maxChars > 0 && clean.length > maxChars) return '';
  return clean;
}

/**
 * Returns true if sky bird / vulture overlay actors are forbidden for the given scene context
 * (close-ups, stone reliefs, statues, architecture, religious interiors, or closing/outro scenes).
 */
export function isSkyBirdsForbiddenForContext(contextText: string): boolean {
  const clean = String(contextText || '').trim().toLocaleLowerCase('tr-TR');
  return Boolean(clean && FORBID_SKY_BIRDS_CONTEXT_RE.test(clean));
}

/**
 * v5.0.7 (#113 Dersi): Returns true when a living_photo scene's visual/mood context clearly depicts
 * sunny daylight outdoors WITHOUT an explicit wildfire/ritual fire/campfire/burning altar, so
 * auto-assigned `torch_fire`/`torch`/`fire`/`campfire`/`embers` actors must be stripped.
 * (Narration mentioning abstract "ateş" alone must NEVER override this guard.)
 */
export function isDaylightOutdoorTorchForbidden(
  visualContextText: string,
  lightingMood?: string
): boolean {
  const mood = String(lightingMood || '').trim().toLowerCase();
  if (mood === 'dark_ominous' || mood === 'night') return false;
  const blob = `${String(visualContextText || '')} ${mood}`.trim();
  if (!blob) return false;
  if (!DAYLIGHT_OUTDOOR_TORCH_GUARD_RE.test(blob)) return false;
  if (NIGHT_OR_DARK_INDOOR_RE.test(blob)) return false;
  if (EXPLICIT_VISUAL_FIRE_OVERRIDE_RE.test(blob)) return false;
  return true;
}

/**
 * Filters and scales CinemaActors array according to v4.0-A + v5.0.7 visual rules:
 * - Removes vultures/bird_flock actors on close-up, relief, pillar, statue, architecture, interior, or outro scenes.
 * - Keeps vultures/birds small & refined on open-sky landscapes.
 * - v5.0.7 (#113): Removes auto-assigned `torch_fire`/`torch`/`fire`/`campfire`/`embers` on sunny daylight
 *   outdoor scenes (unless explicitly user-added via `userManual: true` or explicit wildfire/ritual fire).
 */
export function filterSceneActorsForContext<T extends Record<string, unknown>>(
  actors: T[],
  contextText: string,
  options?: { visualContext?: string; lightingMood?: string }
): T[] {
  if (!Array.isArray(actors) || actors.length === 0) return [];
  const forbidBirds = isSkyBirdsForbiddenForContext(contextText);
  const torchContext =
    typeof options?.visualContext === 'string' && options.visualContext.trim().length > 0
      ? options.visualContext
      : contextText;
  const forbidDaylightTorch = isDaylightOutdoorTorchForbidden(torchContext, options?.lightingMood);
  const out: T[] = [];
  for (const act of actors) {
    if (!act || typeof act !== 'object') continue;
    const rawType = String(act.type || '').trim().toLowerCase();
    if (TORCH_FIRE_ACTOR_TYPES.has(rawType)) {
      if (act.userManual !== true && forbidDaylightTorch) {
        continue;
      }
      out.push(act);
      continue;
    }
    if (SKY_BIRD_ACTOR_TYPES.has(rawType)) {
      if (forbidBirds) continue;
      const copy: Record<string, unknown> = { ...act };
      const origScale = Number(copy.scale);
      copy.scale = Number.isFinite(origScale)
        ? Number(Math.min(0.75, Math.max(0.35, origScale * 0.72)).toFixed(3))
        : 0.65;
      const origOp = Number(copy.opacity);
      copy.opacity = Number.isFinite(origOp)
        ? Number(Math.min(0.68, Math.max(0.25, origOp)).toFixed(3))
        : 0.62;
      if (copy.count !== undefined && Number.isFinite(Number(copy.count))) {
        copy.count = Math.min(4, Math.max(2, Math.round(Number(copy.count))));
      }
      out.push(copy as T);
      continue;
    }
    out.push(act);
  }
  return out;
}

// ---------------------------------------------------------------------------
// v4.0-A: Turkish Spelled-Out Number -> Digit Normalizer (Titles & Labels)
// ---------------------------------------------------------------------------

const TR_NUM_ONES: Record<string, number> = {
  sifir: 0,
  bir: 1,
  iki: 2,
  uc: 3,
  dort: 4,
  bes: 5,
  alti: 6,
  yedi: 7,
  sekiz: 8,
  dokuz: 9,
};

const TR_NUM_TENS: Record<string, number> = {
  on: 10,
  yirmi: 20,
  otuz: 30,
  kirk: 40,
  elli: 50,
  altmis: 60,
  yetmis: 70,
  seksen: 80,
  doksan: 90,
};

const TR_NUM_SCALES: Record<string, number> = {
  yuz: 100,
  bin: 1000,
  milyon: 1_000_000,
  milyar: 1_000_000_000,
};

function foldTurkishNumberToken(token: string): string {
  return token
    .toLocaleLowerCase('tr-TR')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/i̇/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');
}

function isTurkishNumberWord(folded: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(TR_NUM_ONES, folded) ||
    Object.prototype.hasOwnProperty.call(TR_NUM_TENS, folded) ||
    Object.prototype.hasOwnProperty.call(TR_NUM_SCALES, folded)
  );
}

function parseTurkishNumberSequence(foldedTokens: string[]): number | null {
  if (foldedTokens.length === 0) return null;
  let total = 0;
  let current = 0;
  let hasAny = false;

  for (const w of foldedTokens) {
    if (Object.prototype.hasOwnProperty.call(TR_NUM_ONES, w)) {
      current += TR_NUM_ONES[w];
      hasAny = true;
    } else if (Object.prototype.hasOwnProperty.call(TR_NUM_TENS, w)) {
      current += TR_NUM_TENS[w];
      hasAny = true;
    } else if (w === 'yuz') {
      current = (current === 0 ? 1 : current) * 100;
      hasAny = true;
    } else if (w === 'bin') {
      total += (current === 0 ? 1 : current) * 1000;
      current = 0;
      hasAny = true;
    } else if (w === 'milyon') {
      total += (current === 0 ? 1 : current) * 1_000_000;
      current = 0;
      hasAny = true;
    } else if (w === 'milyar') {
      total += (current === 0 ? 1 : current) * 1_000_000_000;
      current = 0;
      hasAny = true;
    } else {
      return null;
    }
  }
  return hasAny ? total + current : null;
}

function formatNormalizedTurkishDigit(val: number): string {
  const rounded = Math.round(val);
  if (rounded >= 10_000) {
    return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }
  return String(rounded);
}

/**
 * Normalizes spelled-out Turkish numbers into digits inside titles and infographic labels
 * (both accented and ASCII forms):
 * - "Kırk Üç" / "Kirk Uc" -> "43"
 * - "On İki" / "On Iki" -> "12"
 * - "Yüz Altmış" / "Yuz Altmis" -> "160"
 * - "Üç Yüz Bin" / "Uc Yuz Bin" -> "300.000"
 * - "Beş Metrelik" -> "5 Metrelik", "Dört Dinde" -> "4 Dinde"
 * Safely preserves Turkish indefinite article "bir" ("Bir Tapınak") and noun "yüz" ("İnsan Yüzü").
 */
export function normalizeTurkishSpelledNumbersToDigits(raw: string): string {
  const input = String(raw ?? '');
  if (!input.trim()) return input;

  const rawParts = input.split(/(\s+)/);
  // Extract non-space token indices so we preserve exact spacing and punctuation
  const wordIndices: number[] = [];
  const parsedTokens: Array<{
    lead: string;
    core: string;
    trail: string;
    folded: string;
    isNum: boolean;
  }> = [];

  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i];
    if (!part || /^\s+$/.test(part)) continue;
    const m = part.match(/^([("“«\[]*)([A-Za-zÇĞİÖŞÜçğıöşü]+)([)"”»\].,!?;:'’]*)$/);
    const lead = m ? m[1] : '';
    const core = m ? m[2] : part;
    const trail = m ? m[3] : '';
    const folded = m ? foldTurkishNumberToken(core) : '';
    const isNum = Boolean(m && !trail.includes("'") && !trail.includes('’') && isTurkishNumberWord(folded));
    wordIndices.push(i);
    parsedTokens.push({ lead, core, trail, folded, isNum });
  }

  const outParts = [...rawParts];
  let idx = 0;
  while (idx < parsedTokens.length) {
    const tk = parsedTokens[idx];
    if (!tk.isNum) {
      idx += 1;
      continue;
    }

    // Collect maximal contiguous run of Turkish number words (stop if punctuation separates them)
    let end = idx;
    while (end < parsedTokens.length && parsedTokens[end].isNum) {
      if (end > idx && (parsedTokens[end - 1].trail || parsedTokens[end].lead)) {
        break;
      }
      end += 1;
    }

    const seq = parsedTokens.slice(idx, end);
    const foldedSeq = seq.map((s) => s.folded);

    // Guard 1: NEVER convert standalone indefinite article "bir" (e.g. "Bir Tapınak")
    if (foldedSeq.length === 1 && foldedSeq[0] === 'bir') {
      idx = end;
      continue;
    }

    // Guard 2: Standalone "yüz" can mean "face" unless followed by a countable/unit word
    if (foldedSeq.length === 1 && foldedSeq[0] === 'yuz') {
      const nextToken = end < parsedTokens.length ? foldTurkishNumberToken(parsedTokens[end].core) : '';
      const isCountableNext = /^(?:yil|yillik|asir|metre|metrelik|ton|tonluk|kisi|insan|sutun|tas|bin|kez|defa|adet|numara|numarali|yuzde)/.test(
        nextToken
      );
      if (!isCountableNext) {
        idx = end;
        continue;
      }
    }

    // Guard 3: "bir yüz" / "bir yuz" is usually "a face", not 100
    if (foldedSeq.length === 2 && foldedSeq[0] === 'bir' && foldedSeq[1] === 'yuz') {
      idx = end;
      continue;
    }

    // Guard 4: Avoid converting "iki" in idiom "ikiye" (already excluded by exact match) or standalone "on" before unrelated words if ambiguous?
    // "On" in Turkish is only number 10 ("ön" folds to "on" ONLY if we fold ö->o! Wait: "ön" ("front") MUST NOT fold to "on" (10)!)
    // Protect Turkish "ön" ("front") vs "on" (10) and "üç" vs "uç" ("tip")!
    const hasOriginalFrontWord = seq.some((s) => {
      const low = s.core.toLocaleLowerCase('tr-TR');
      return low === 'ön' || low === 'uç';
    });
    if (hasOriginalFrontWord && foldedSeq.length === 1) {
      idx = end;
      continue;
    }

    const numericVal = parseTurkishNumberSequence(foldedSeq);
    if (numericVal !== null && Number.isFinite(numericVal)) {
      const formatted = formatNormalizedTurkishDigit(numericVal);
      const firstPartIdx = wordIndices[idx];
      const lastPartIdx = wordIndices[end - 1];
      outParts[firstPartIdx] = `${seq[0].lead}${formatted}${seq[seq.length - 1].trail}`;
      for (let k = firstPartIdx + 1; k <= lastPartIdx; k++) {
        outParts[k] = '';
      }
    }

    idx = end;
  }

  return outParts.join('').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// v4.0-A: Accurate Historical Era Extractor (Fixes 300.000 -> 300 BCE & M.S. -> BCE bugs)
// ---------------------------------------------------------------------------

function toEnglishOrdinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/**
 * Extracts a clean English historical century/year tag from `sceneEra` (or fallback text)
 * so AI image prompts always carry the accurate era without misparsing dotted thousands
 * ("300.000 Yıl Öncesinden" != "300 BCE") or confusing M.S. with M.Ö. in ranges
 * ("M.Ö. 1000 – M.S. 7. Yüzyıl" -> "1000 BCE to 7th-century CE", NOT "7th-century BCE").
 */
export function extractEnglishEraTag(era: string, fallbackText = ''): string {
  const candidates: Array<{ src: string; strictYear: boolean }> = [];
  const cleanEraSrc = String(era || '').trim();
  const cleanFallbackSrc = String(fallbackText || '').trim();
  if (cleanEraSrc) candidates.push({ src: cleanEraSrc, strictYear: false });
  if (cleanFallbackSrc) candidates.push({ src: cleanFallbackSrc, strictYear: true });

  const formatSingleEndpoint = (rawToken: string): string => {
    const s = rawToken.trim();
    if (!s) return '';

    // 1. Prehistoric / "X yıl önce" / "X years ago" (handles dotted thousands like 300.000, 12.000)
    const agoMatch = s.match(
      /(?:^|[^\d.])(\d{1,3}(?:[.,]\d{3})+|\d{2,7})\s*(?:y[ıi]l\s*[öo]nce(?:si|sinden|ki)?|years?\s+ago)/iu
    );
    if (agoMatch) {
      const normalizedNum = agoMatch[1].replace(/\./g, ',');
      return `${normalizedNum} years ago`;
    }

    // 2. Local Turkish century with its OWN attached era prefix (M.Ö. vs M.S.)
    const trCent = s.match(
      /(?:(m\.?\s*[öo]\.?|m\.?\s*s\.?|bce|bc|ce|ad)\s*)?(?<![\d.])(\d{1,2})\.\s*(?:y[üu]zy[ıi]l|yy\b)/iu
    );
    if (trCent) {
      const prefix = (trCent[1] || '').toLowerCase();
      const c = Number(trCent[2]);
      if (c >= 1 && c <= 21) {
        if (/^(?:m\.?\s*[öo]|bce|bc)/.test(prefix)) return `${toEnglishOrdinal(c)}-century BCE`;
        if (/^(?:m\.?\s*s|ce|ad)/.test(prefix)) return `${toEnglishOrdinal(c)}-century CE`;
        // No local prefix on century token: only inherit BCE if string has BCE AND NO M.S./CE marker
        const hasOnlyBce =
          /(?:m\.?\s*[öo]\.?|\bbce\b|\bbc\b)/iu.test(s) &&
          !/(?:m\.?\s*s\.?|\bce\b|\bad\b)/iu.test(s);
        if (hasOnlyBce) return `${toEnglishOrdinal(c)}-century BCE`;
        return c <= 14 ? `${toEnglishOrdinal(c)}-century CE` : `${toEnglishOrdinal(c)}-century`;
      }
    }

    // 3. Local English century: "7th century CE", "6th-century BCE"
    const enCent = s.match(
      /(?:^|[^\d.])(\d{1,2})(?:st|nd|rd|th)[\s-]+century(?:\s+(bce|bc|ce|ad))?/iu
    );
    if (enCent) {
      const c = Number(enCent[1]);
      const suffix = (enCent[2] || '').toUpperCase();
      if (c >= 1 && c <= 21) {
        if (suffix === 'BCE' || suffix === 'BC') return `${toEnglishOrdinal(c)}-century BCE`;
        if (suffix === 'CE' || suffix === 'AD') return `${toEnglishOrdinal(c)}-century CE`;
        return c <= 14 ? `${toEnglishOrdinal(c)}-century CE` : `${toEnglishOrdinal(c)}-century`;
      }
    }

    // 4. Explicit era-prefixed/suffixed year (supports M.Ö. 9600, M.Ö. 1000, M.S. 610, etc.; NEVER slices 300.000!)
    const explicitYear = s.match(
      /(?:(m\.?\s*[öo]\.?|m\.?\s*s\.?|bce|bc|ce|ad)\s*(?<![\d.])([1-9]\d{2,4})(?![\d.])|(?<![\d.])([1-9]\d{2,4})(?![\d.])\s*(bce|bc|ce|ad)\b)/iu
    );
    if (explicitYear) {
      const marker = (explicitYear[1] || explicitYear[4] || '').toLowerCase();
      const yr = Number(explicitYear[2] || explicitYear[3]);
      if (Number.isFinite(yr) && yr >= 100 && yr <= 50000) {
        const isBceMarker = /^(?:m\.?\s*[öo]|bce|bc)/.test(marker);
        if (isBceMarker) {
          if (yr >= 2000) return `${yr} BCE`;
          const cent = Math.floor((yr - 1) / 100) + 1;
          return `${toEnglishOrdinal(cent)}-century BCE (${yr} BCE)`;
        }
        if (yr < 1000) {
          const cent = Math.floor((yr - 1) / 100) + 1;
          return `${toEnglishOrdinal(cent)}-century CE (${yr} CE)`;
        }
        if (yr < 1900) {
          const cent = Math.floor((yr - 1) / 100) + 1;
          return `${toEnglishOrdinal(cent)}-century (${yr})`;
        }
        return `${yr}`;
      }
    }

    return '';
  };

  for (const { src, strictYear } of candidates) {
    // Check explicit era range separated by dash/en-dash/em-dash (e.g. "M.Ö. 1000 – M.S. 7. Yüzyıl")
    const rangeParts = src.split(/\s*[–—-]\s*/).filter(Boolean);
    if (rangeParts.length === 2) {
      const leftTag = formatSingleEndpoint(rangeParts[0]);
      const rightTag = formatSingleEndpoint(rangeParts[1]);
      if (leftTag && rightTag && leftTag !== rightTag) {
        return `${leftTag} to ${rightTag}`;
      }
      if (rightTag) return rightTag;
      if (leftTag) return leftTag;
    }

    // Try single structured match first (ago, century, explicit era year)
    const directTag = formatSingleEndpoint(src);
    if (directTag) return directTag;

    // Bare year fallback ONLY after stripping dotted thousands (300.000, 12.000) so they are never sliced!
    const withoutDottedThousands = src.replace(/(?<![\d.])\d{1,3}(?:\.\d{3})+(?![\d.])/g, ' ');
    const bareYearMatch = strictYear
      ? withoutDottedThousands.match(
          /(?:(?:in|circa|around|y[ıi]l[ıi]nda|senesinde)\s+(?<![\d.])([1-9]\d{2}|1\d{3}|20[0-2]\d)(?![\d.])|(?<![\d.])([1-9]\d{2}|1\d{3}|20[0-2]\d)(?![\d.])\s*(?:y[ıi]l[ıi]nda|y[ıi]l[ıi]|senesinde)\b)/iu
        )
      : withoutDottedThousands.match(/(?<![\d.])([1-9]\d{2}|1\d{3}|20[0-2]\d)(?![\d.])/);
    const yrStr = bareYearMatch ? bareYearMatch[1] || bareYearMatch[2] : '';
    if (yrStr) {
      const yr = Number(yrStr);
      if (yr < 1000) {
        const cent = Math.floor((yr - 1) / 100) + 1;
        return `${toEnglishOrdinal(cent)}-century CE (${yr} CE)`;
      }
      if (yr < 1900) {
        const cent = Math.floor((yr - 1) / 100) + 1;
        return `${toEnglishOrdinal(cent)}-century (${yr})`;
      }
      return `${yr}`;
    }
  }
  return '';
}

/**
 * Cleans a motion-template title; returns "" for empty, generic, or closing meta labels
 * ("Sahne 4", "Belgesel Kapanisi ve Tesekkur", etc.) and normalizes spelled-out Turkish numbers to digits.
 */
export function sanitizeMotionTitle(raw: unknown, maxChars = 72): string {
  let clean = sanitizeTurkishProperNouns(
    String(raw ?? '')
      .replace(/\s+/g, ' ')
      .trim()
  ).text;
  if (!clean || isGenericSceneTitle(clean)) return '';
  clean = normalizeTurkishSpelledNumbersToDigits(clean);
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
  const clean = sanitizeTurkishProperNouns(
    String(raw ?? '')
      .replace(/\s+/g, ' ')
      .trim()
  ).text;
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

// ---------------------------------------------------------------------------
// v3.8-C: 0-AI Semantic Highlight Auditor & Rescuer (Universal Turkish Rules)
// ---------------------------------------------------------------------------

const HL_PURE_STOPWORDS = new Set<string>([
  've', 'veya', 'ile', 'bir', 'bu', 'şu', 'o', 'da', 'de', 'ki', 'mi', 'mı', 'mu', 'mü',
  'için', 'gibi', 'ama', 'fakat', 'ancak', 'lakin', 'oysa', 'halbuki', 'çünkü', 'eğer',
  'ise', 'ya', 'hem', 'ne', 'kadar', 'göre', 'karşı', 'üzere', 'olan', 'olarak',
  'daha', 'çok', 'en', 'bile', 'hatta', 'diye', 'buna', 'şuna', 'ona', 'bunun', 'şunun',
]);

const HL_DANGLING_START_WORDS = new Set<string>([
  've', 'veya', 'ama', 'fakat', 'ancak', 'lakin', 'oysa', 'halbuki', 'çünkü', 'eğer',
  'ile', 'için', 'gibi', 'ki', 'da', 'de', 'bu', 'şu', 'o', 'bir', 'olan', 'olarak',
  'ise', 'ya', 'hem', 'hatta', 'bile', 'buna', 'şuna', 'ona', 'diye', 'mi', 'mı', 'mu', 'mü',
]);

const HL_DANGLING_END_WORDS = new Set<string>([
  've', 'veya', 'ama', 'fakat', 'ancak', 'lakin', 'oysa', 'halbuki', 'çünkü', 'eğer',
  'ile', 'için', 'gibi', 'ki', 'da', 'de', 'bu', 'şu', 'o', 'bir', 'her', 'tüm', 'bütün',
  'en', 'çok', 'daha', 'olan', 'olarak', 'ise', 'ya', 'hem', 'kadar', 'göre', 'karşı',
  'üzere', 'tam', 'hemen', 'asıl', 'işte', 'diye',
]);

const HL_LIGHT_AUX_VERBS = new Set<string>([
  'oldu', 'olur', 'olmuş', 'olmuştur', 'olacak', 'oluyor', 'olmaz', 'olmadı',
  'etti', 'eder', 'etmiş', 'etmiştir', 'edecek', 'ediyor', 'etmez', 'etmedi',
  'edildi', 'edilir', 'edilmiş', 'edilmiştir', 'ediliyor',
  'erdi', 'erer', 'ermiş', 'verdi', 'kaldı', 'kıldı', 'yaptı',
]);

// Rhetorical hook / setup / transition stems (universal across all Turkish documentary domains)
const HL_FILLER_WORD_RE =
  /^(?:dikkat(?:iniz|in|imiz|ler|i|e|le)?|çek(?:er|iyor|ti|mekte|mektedir|ecek|ici)?|detay(?:ı|ı?n|lar|ları|dır)?|nokta(?:da|sı|ya|dan|yı|lar|dır)?|şaşırt(?:ıcı|an|ıyor|tı|ır)?|ürpert(?:ici|en|iyor)?|ilginç(?:tir|liği)?|gizli(?:dir|yor)?|gizlen(?:iyor|miş|en)?|burada|orada|şurada|şöyle|böyle|öyle|ancak|fakat|ama|lakin|oysa|halbuki|işte|hemen|asıl|tam|bakalım|görelim|unutma(?:mak|yın|yalım)?|hatırla(?:yalım|yın)?|düşün(?:ün|elim)?|baktığımızda|bakıldığında|incelendiğinde|görüldüğü|anlaşılacağı|önemli(?:dir|si)?|mühim|gerçek(?:ten|tir)?|soru(?:su|dur)?|mesele(?:si)?|şey(?:in|i|ler|leri)?|her|tuhaf(?:tır|lık)?|garip(?:tir)?|hayret|merak(?:la)?|buna|şuna|aslında|göre)$/iu;

const HL_FILLER_PHRASE_PATTERNS: RegExp[] = [
  /dikkatiniz[iı]?\s+çek/iu,
  /dikkat\s+çek/iu,
  /hemen\s+dikkat/iu,
  /(?:ürpertici|şaşırtıcı|ilginç|tuhaf|garip|önemli|kritik)\s+(?:bir\s+)?(?:detay|nokta|gerçek|soru|mesele|olan)/iu,
  /\bbir\s+detay\b/iu,
  /\bişte\s+tam\b/iu,
  /\btam\s+bu\s+nokta/iu,
  /\btam\s+burada\b/iu,
  /\bburada\s+gizli/iu,
  /\basıl\s+(?:soru|gerçek|mesele|nokta|şaşırtıcı|ilginç|detay)/iu,
  /\bgerçek\s+şu\b/iu,
  /\bsoru\s+şu\b/iu,
  /\bilginç\s+olan\b/iu,
  /\bher\s+şey\s+değiş/iu,
  /\bher\s+şey\b/iu,
  /\bbuna\s+göre\b/iu,
  /\b(?:fakat|ancak|ama)\s+burada\b/iu,
  /\bunutmamak\s+gerek/iu,
];

// Universal numeric/date/measurement units
const HL_UNIT_OR_ERA_RE =
  /^(?:m\.?ö\.?|m\.?s\.?|yüzyıl(?:da|ın|a)?|yıl(?:da|dır|lık|ı|ın)?|bin(?:lerce)?|milyon(?:larca)?|milyar|kilometre(?:lik)?|metre(?:lik)?|santimetre|ton(?:luk)?|kilo(?:gram)?|saniye(?:de|lik)?|dakika(?:da)?|saat(?:te)?|yüzde|derece|kat(?:ı|ına)?|km|kg|cm|mm)$/iu;

// Universal decisive negation / absence / uniqueness / absolute payload markers
const HL_DECISIVE_NEGATION_RE =
  /^(?:hiçbir(?:inin|ini|i|ine|inde)?|yoktur|yoktu|yok|asla|sıfır|tamamen|bütünüyle|sadece|yalnızca|yasak(?:tı|landı|lanmış)?|imkansız(?:dı|dır)?|olanaksız|değildir|değildi|değil|kalmadı|kalmamış|bulunamadı|görülmemiş|bilinmiyor|bilinmeyen|çözülemedi|yapılamadı|ilk(?:i|tir)?)$/iu;

// Universal dramatic action / historical-scientific turning-point predicates
const HL_DRAMATIC_PREDICATE_RE =
  /^(?:teslim|yıkıl(?:dı|mış|ışı)?|çök(?:tü|üş|müş)?|değiştir(?:di|miştir|en)?|keşf(?:etti|edildi|edilen|i)|icat|bulundu|kuruldu|feth(?:etti|edildi)|fetih|öldür(?:üldü|dü)|yasakla(?:ndı|dı)|sürgün|devrim(?:i|ini)?|bağımsız(?:lık)?|kurtuluş|zafer(?:i)?|yenilgi(?:si)?|kaybol(?:du|muş)|tükendi|ilerler|ulaşır|aşıyor|parçalan(?:dı|mış)|yandı|battı|doğdu|inşa|ekti|yak(?:tı|ıldı)|başlattı|sona)$/iu;

const HL_STRONG_IDIOM_PATTERNS: RegExp[] = [
  /\btek\s+bir\b/iu,
  /\bilk\s+(?:kez|defa)\b/iu,
  /\ben\s+(?:eski|büyük|küçük|yüksek|hızlı|uzun|derin|ağır|güçlü)\b/iu,
  /\btam\s+tersi(?:ne)?\b/iu,
  /\bhiç\s+(?:bir|kimse)\b/iu,
  /\btek\s+başına\b/iu,
  /\bson\s+verdi\b|\bsona\s+erdi\b/iu,
];

// Turkish privative converb "-madan / -meden" (e.g. "çekmeden", "savaşmadan", "bilmeden")
const HL_PRIVATIVE_MEDEN_RE = /^[a-zçğıöşü]{3,}m[ae]d[ae]n$/iu;

function cleanEdgePunctuation(raw: string): string {
  let s = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim();
  s = s.replace(/^[\s"“”'‘’«»(\[—–\-.,;:!?]+/, '');
  // Keep trailing dot if it completes a known abbreviation like M.Ö. / M.S. / Dr.
  if (!SENTENCE_ABBREV_RE.test(s)) {
    s = s.replace(/[\s"“”'‘’«»)\],.;:!?—–\-]+$/, '');
  } else {
    s = s.replace(/[\s"“”'‘’«»)\],;:!?—–\-]+$/, '');
  }
  return s.trim();
}

function normalizeHlWord(raw: string): string {
  return String(raw || '')
    .replace(/^["“”'‘’«»(\[—–\-.,;:!?]+|["“”'‘’«»)\],.;:!?—–\-]+$/g, '')
    .toLocaleLowerCase('tr-TR');
}

export interface TurkishSentenceSpan {
  text: string;
  start: number;
  end: number;
}

/**
 * Splits Turkish documentary text into sentences without falsely breaking on
 * abbreviations (`M.Ö.`, `M.S.`, `Dr.`, `Prof.`, `Hz.`, `yy.`, `vb.`) or
 * formatted numbers (`300.000`, `12.000`, `3.5`).
 */
export function splitTurkishSentences(text: string): TurkishSentenceSpan[] {
  const src = String(text || '');
  const results: TurkishSentenceSpan[] = [];
  if (!src.trim()) return results;

  let segStart = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;

    const next = src[i + 1];
    // Period followed immediately by a non-whitespace / non-quote character (e.g. "300.000", "M.Ö.")
    if (next && !/[\s"”'’»)\]]/.test(next)) continue;

    const sliceToHere = src.slice(segStart, i + 1).trim();
    if (ch === '.' && SENTENCE_ABBREV_RE.test(sliceToHere)) continue;

    let endIdx = i + 1;
    if (next && /["”'’»)\]]/.test(next)) {
      endIdx = i + 2;
    }

    const rawChunk = src.slice(segStart, endIdx);
    const trimmed = rawChunk.trim();
    if (trimmed) {
      const leadOffset = rawChunk.indexOf(trimmed);
      results.push({
        text: trimmed,
        start: segStart + Math.max(0, leadOffset),
        end: segStart + Math.max(0, leadOffset) + trimmed.length,
      });
    }
    segStart = endIdx;
    while (segStart < src.length && /\s/.test(src[segStart])) segStart += 1;
  }

  if (segStart < src.length) {
    const rawTail = src.slice(segStart);
    const trimmed = rawTail.trim();
    if (trimmed) {
      const leadOffset = rawTail.indexOf(trimmed);
      results.push({
        text: trimmed,
        start: segStart + Math.max(0, leadOffset),
        end: segStart + Math.max(0, leadOffset) + trimmed.length,
      });
    }
  }

  return results;
}

function countConcreteWords(text: string): number {
  const tokens = String(text || '')
    .split(/\s+/)
    .map(normalizeHlWord)
    .filter(Boolean);
  let count = 0;
  for (const w of tokens) {
    if (w.length < 2) continue;
    if (HL_PURE_STOPWORDS.has(w)) continue;
    if (HL_FILLER_WORD_RE.test(w)) continue;
    count += 1;
  }
  return count;
}

function hasStrongPayloadInText(phrase: string, tokens: string[]): boolean {
  if (/\d/.test(phrase)) return true;
  if (HL_STRONG_IDIOM_PATTERNS.some((re) => re.test(phrase))) return true;
  for (const w of tokens) {
    if (HL_DECISIVE_NEGATION_RE.test(w)) return true;
    if (HL_PRIVATIVE_MEDEN_RE.test(w)) return true;
    if (HL_UNIT_OR_ERA_RE.test(w)) return true;
  }
  return false;
}

/**
 * Returns true if the candidate highlight is a weak rhetorical hook / filler / setup phrase
 * (e.g. "detay hemen dikkatinizi çeker", "şaşırtıcı detay burada gizli", "tam bu noktada her şey")
 * AND the remaining excerpt contains real concrete factual content.
 */
export function isWeakFillerHighlight(candidate: string, fullExcerpt?: string): boolean {
  const cleanCand = cleanEdgePunctuation(candidate);
  if (!cleanCand || cleanCand.length < 3) return true;

  const lowerCand = cleanCand.toLocaleLowerCase('tr-TR');
  const words = cleanCand
    .split(/\s+/)
    .map(normalizeHlWord)
    .filter((w) => w.length > 0);
  if (words.length === 0) return true;

  // If fullExcerpt is provided, ensure there is real concrete payload elsewhere before rejecting
  if (typeof fullExcerpt === 'string' && fullExcerpt.trim().length > 0) {
    const lowerFull = fullExcerpt.toLocaleLowerCase('tr-TR');
    const pos = lowerFull.indexOf(lowerCand);
    const remainder =
      pos >= 0
        ? `${fullExcerpt.slice(0, pos)} ${fullExcerpt.slice(pos + cleanCand.length)}`
        : fullExcerpt;
    if (countConcreteWords(remainder) < 2) {
      return false;
    }
  }

  const matchesFillerPhrase = HL_FILLER_PHRASE_PATTERNS.some((re) => re.test(cleanCand));

  let nonStopCount = 0;
  let fillerWordCount = 0;
  let concreteWordCount = 0;

  for (const w of words) {
    const isFiller = HL_FILLER_WORD_RE.test(w);
    const isPureStop = HL_PURE_STOPWORDS.has(w);

    if (isFiller) {
      fillerWordCount += 1;
      nonStopCount += 1;
      continue;
    }
    if (isPureStop) {
      continue;
    }
    nonStopCount += 1;
    concreteWordCount += 1;
  }

  // Entirely stopwords / rhetorical fillers (e.g. "tam bu noktada her şey")
  if (nonStopCount === 0 || concreteWordCount === 0) {
    return true;
  }

  const fillerRatio = fillerWordCount / Math.max(1, nonStopCount);
  const strongPayload = hasStrongPayloadInText(cleanCand, words);

  // Explicit rhetorical hook phrase with <= 1 concrete word
  if (matchesFillerPhrase && concreteWordCount <= 1) {
    return true;
  }

  // Strong concrete payload without filler-hook pattern is NEVER rejected
  if (strongPayload && !matchesFillerPhrase && fillerRatio < 0.5) {
    return false;
  }

  // >= 50% of meaningful words are rhetorical hook/filler words -> WEAK
  if (fillerRatio >= 0.5) {
    return true;
  }

  // Awkward dangling boundary combined with heavy filler presence
  const startsDangling = HL_DANGLING_START_WORDS.has(words[0]);
  const endsDangling = HL_DANGLING_END_WORDS.has(words[words.length - 1]);
  if ((startsDangling || endsDangling) && fillerRatio >= 0.35) {
    return true;
  }

  return false;
}

/**
 * Deterministically picks the highest-impact 2–5 consecutive word verbatim payload substring
 * from a Turkish documentary excerpt (numbers, dates, decisive negations, privatives,
 * concrete verdicts, and conclusion-sentence priority).
 */
export function pickBestSemanticHighlight(excerpt: string): string {
  const text = String(excerpt || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';

  const sentences = splitTurkishSentences(text);
  if (sentences.length === 0) return '';

  let bestPhrase = '';
  let bestScore = -Infinity;

  for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
    const sent = sentences[sIdx];
    const tokenRe = /\S+/g;
    const words: Array<{
      raw: string;
      clean: string;
      lower: string;
      start: number;
      end: number;
    }> = [];
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(sent.text)) !== null) {
      const raw = m[0];
      const lower = normalizeHlWord(raw);
      if (!lower) continue;
      words.push({
        raw,
        clean: cleanEdgePunctuation(raw),
        lower,
        start: sent.start + m.index,
        end: sent.start + m.index + raw.length,
      });
    }

    if (words.length === 0) continue;
    if (words.length === 1) {
      const single = cleanEdgePunctuation(words[0].raw);
      if (single.length >= 3 && !bestPhrase) bestPhrase = single;
      continue;
    }

    // Measure filler density of this sentence to detect setup-hook first sentences
    let sentFillerCount = 0;
    let sentMeaningfulCount = 0;
    for (const w of words) {
      if (HL_FILLER_WORD_RE.test(w.lower)) {
        sentFillerCount += 1;
        sentMeaningfulCount += 1;
      } else if (!HL_PURE_STOPWORDS.has(w.lower)) {
        sentMeaningfulCount += 1;
      }
    }
    const sentFillerDensity =
      sentMeaningfulCount > 0 ? sentFillerCount / sentMeaningfulCount : 0;

    const maxWindow = Math.min(5, words.length);
    for (let i = 0; i < words.length; i++) {
      for (let len = 2; len <= maxWindow && i + len <= words.length; len++) {
        const slice = words.slice(i, i + len);
        const rawSub = text.slice(slice[0].start, slice[len - 1].end);
        const phrase = cleanEdgePunctuation(rawSub);
        if (phrase.length < 4) continue;

        let score = 0;

        // 1. Setup vs. Payload sentence priority (strong priority to final conclusion sentence)
        if (sentences.length >= 2) {
          if (sIdx === sentences.length - 1) {
            score += 28;
          } else if (sIdx > 0) {
            score += 12;
          } else if (sentFillerDensity >= 0.35) {
            score -= 16;
          }
        }

        // Turkish SOV order: punchline/predicate lands in the second half & end of sentence
        const midPos = (i + len / 2) / words.length;
        score += Math.round(midPos * 14);
        if (i + len === words.length) {
          score += 6;
        }

        // 2. Concrete numbers, years, percentages, measurements
        const hasDigits = /\d/.test(phrase);
        if (hasDigits) score += 28;

        let unitBonus = 0;
        let negationBonus = 0;
        let predicateBonus = 0;
        let privativeBonus = 0;
        let concreteBonus = 0;
        let properNounBonus = 0;
        let fillerPenalty = 0;

        for (let k = 0; k < slice.length; k++) {
          const w = slice[k];
          const lw = w.lower;
          const isFiller = HL_FILLER_WORD_RE.test(lw);
          const isStop = HL_PURE_STOPWORDS.has(lw);

          if (isFiller) {
            fillerPenalty += 22;
          }
          if (HL_UNIT_OR_ERA_RE.test(lw) || w.raw.includes('%')) {
            unitBonus += 10;
          }
          if (HL_DECISIVE_NEGATION_RE.test(lw)) {
            negationBonus += 16;
          }
          if (HL_DRAMATIC_PREDICATE_RE.test(lw)) {
            predicateBonus += 10;
          }
          if (HL_PRIVATIVE_MEDEN_RE.test(lw)) {
            privativeBonus += 12;
          }
          if (!isFiller && !isStop && lw.length >= 3) {
            concreteBonus += 4;
          }
          // Mid-sentence proper noun (capitalized & not sentence-initial)
          const globalWordIdx = i + k;
          if (
            globalWordIdx > 0 &&
            /^[A-ZÇĞİÖŞÜ]/.test(w.clean) &&
            !isFiller &&
            !isStop
          ) {
            properNounBonus += 4;
          }
        }

        score += Math.min(20, unitBonus);
        score += Math.min(36, negationBonus);
        score += Math.min(24, predicateBonus);
        score += Math.min(18, privativeBonus);
        score += Math.min(12, concreteBonus);
        score += Math.min(8, properNounBonus);
        score -= fillerPenalty;

        // Strong universal multi-word idioms ("ilk kez", "tek bir", "en eski", "tam tersine")
        if (HL_STRONG_IDIOM_PATTERNS.some((re) => re.test(phrase))) {
          score += 16;
        }

        // Heavy penalty for rhetorical filler phrases
        if (HL_FILLER_PHRASE_PATTERNS.some((re) => re.test(phrase))) {
          score -= 42;
        }

        // Never split Turkish light-verb compounds right before sentence-final auxiliary ("teslim" | "oldu")
        if (i + len === words.length - 1 && HL_LIGHT_AUX_VERBS.has(words[words.length - 1].lower)) {
          score -= 34;
        }

        // Length sweet spot (3-4 words ideal, 5 solid, 2 acceptable)
        if (len === 3 || len === 4) score += 8;
        else if (len === 5) score += 5;
        else if (len === 2) score += 2;

        if (phrase.length > 48) score -= 6;
        if (phrase.length < 8) score -= 10;

        // Penalize awkward starts/ends, dangling Turkish converbs before the main predicate, & internal clause breaks
        if (HL_DANGLING_START_WORDS.has(slice[0].lower)) score -= 18;
        if (HL_DANGLING_END_WORDS.has(slice[len - 1].lower)) score -= 22;
        if (
          i + len < words.length &&
          (HL_PRIVATIVE_MEDEN_RE.test(slice[len - 1].lower) ||
            TR_CONVERB_END_RE.test(slice[len - 1].lower))
        ) {
          score -= 22;
        }
        if (/[,;:—–]/.test(phrase)) score -= 16;

        if (score > bestScore) {
          bestScore = score;
          bestPhrase = phrase;
        }
      }
    }
  }

  return bestPhrase;
}

/**
 * Audits a single candidate highlight phrase against the full excerpt:
 * - Preserves valid verbatim LLM highlights that are NOT rhetorical filler traps.
 * - Automatically rescues empty, non-matching, or weak filler highlights using
 *   `pickBestSemanticHighlight(excerpt)`.
 */
export function sanitizeHighlighterPhrase(
  excerpt: string,
  candidate?: string | null
): string {
  const cleanExcerpt = String(excerpt || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanExcerpt) return '';

  const lowerExcerpt = cleanExcerpt.toLocaleLowerCase('tr-TR');
  const rawCand = String(candidate || '')
    .replace(/\s+/g, ' ')
    .trim();

  if (rawCand.length >= 3) {
    // Try exact trimmed match first, then edge-punctuation-cleaned match
    const cleanedCand = cleanEdgePunctuation(rawCand);
    const matchVariants = [rawCand, cleanedCand].filter((v) => v.length >= 3);
    for (const variant of matchVariants) {
      const pos = lowerExcerpt.indexOf(variant.toLocaleLowerCase('tr-TR'));
      if (pos >= 0) {
        const verbatim = cleanEdgePunctuation(cleanExcerpt.slice(pos, pos + variant.length));
        if (verbatim.length >= 3 && !isWeakFillerHighlight(verbatim, cleanExcerpt)) {
          return verbatim;
        }
      }
    }
  }

  return pickBestSemanticHighlight(cleanExcerpt);
}

/**
 * Audits & rescues a highlighter_doc `highlights` array (or single highlight string):
 * - Keeps all valid non-filler verbatim highlights (up to 3).
 * - If all provided highlights are empty, non-matching, or weak filler traps, rescues
 *   with `[pickBestSemanticHighlight(excerpt)]`.
 */
export function sanitizeHighlighterHighlights(
  excerpt: string,
  rawHighlights?: string[] | string | null
): string[] {
  const cleanExcerpt = String(excerpt || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanExcerpt) return [];

  const lowerExcerpt = cleanExcerpt.toLocaleLowerCase('tr-TR');
  const inputs: string[] = Array.isArray(rawHighlights)
    ? rawHighlights.map((h) => String(h || '').trim()).filter(Boolean)
    : typeof rawHighlights === 'string' && rawHighlights.trim()
      ? [rawHighlights.trim()]
      : [];

  const kept: string[] = [];
  const seen = new Set<string>();

  for (const rawCand of inputs) {
    const cleanedCand = cleanEdgePunctuation(rawCand);
    const variants = [rawCand, cleanedCand].filter((v) => v.length >= 3);
    for (const variant of variants) {
      const pos = lowerExcerpt.indexOf(variant.toLocaleLowerCase('tr-TR'));
      if (pos >= 0) {
        const verbatim = cleanEdgePunctuation(cleanExcerpt.slice(pos, pos + variant.length));
        const key = verbatim.toLocaleLowerCase('tr-TR');
        if (
          verbatim.length >= 3 &&
          !seen.has(key) &&
          !isWeakFillerHighlight(verbatim, cleanExcerpt)
        ) {
          seen.add(key);
          kept.push(verbatim);
        }
        break;
      }
    }
    if (kept.length >= 3) break;
  }

  if (kept.length > 0) return kept;

  const rescued = pickBestSemanticHighlight(cleanExcerpt);
  return rescued ? [rescued] : [];
}
