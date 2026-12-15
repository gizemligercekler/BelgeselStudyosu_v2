/**
 * v4.9.9 — 0-LLM Deterministic Stock / Archive Appropriateness Shield
 *
 * Prevents era, civilization, epigraphy/alphabet, unique-setting, generic-office,
 * and irrelevant-craft mismatches in local archive & remote stock curation, routing
 * doubtful or mismatched scenes cleanly to `ai_image` generation instead of forcing
 * absurd or low-confidence stock clips/photos.
 */

export interface StockAppropriatenessSceneContext {
  title?: string;
  cleanTitle?: string;
  era?: string;
  matchedExcerpt?: string;
  transcriptSnippet?: string;
  imagePrompt?: string;
  visualPrompt?: string;
  visualDescription?: string;
  projectContext?: string;
}

export interface StockAppropriatenessCandidate {
  filename?: string;
  cleanName?: string;
  title?: string;
  titleTr?: string;
  description?: string;
  descriptionTr?: string;
  category?: string;
  tags?: string[];
  tagsTr?: string[];
  tagsEn?: string[];
  source?: string;
}

export interface StockAppropriatenessCheckResult {
  allowed: boolean;
  reasonCode?:
    | 'irrelevant_profession_craft'
    | 'epigraphy_alphabet_mismatch'
    | 'civilization_iconography_mismatch'
    | 'unique_setting_irrelevant_stock'
    | 'sacrifice_symbolism_mismatch';
  reasonTr?: string;
  fallbackAction?: 'ai_image';
}

function foldAscii(raw: string): string {
  return String(raw || '')
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .replace(/ı/g, 'i')
    .replace(/Ş/g, 's')
    .replace(/ş/g, 's')
    .replace(/Ğ/g, 'g')
    .replace(/ğ/g, 'g')
    .replace(/Ü/g, 'u')
    .replace(/ü/g, 'u')
    .replace(/Ö/g, 'o')
    .replace(/ö/g, 'o')
    .replace(/Ç/g, 'c')
    .replace(/ç/g, 'c')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildSceneText(ctx: StockAppropriatenessSceneContext): string {
  return foldAscii(
    [
      ctx.projectContext,
      ctx.title,
      ctx.cleanTitle,
      ctx.era,
      ctx.matchedExcerpt,
      ctx.transcriptSnippet,
      ctx.imagePrompt,
      ctx.visualPrompt,
      ctx.visualDescription,
    ]
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .join(' ')
  );
}

function buildCandidateText(cand: StockAppropriatenessCandidate): string {
  return foldAscii(
    [
      cand.filename,
      cand.cleanName,
      cand.title,
      cand.titleTr,
      cand.description,
      cand.descriptionTr,
      cand.category,
      ...(Array.isArray(cand.tags) ? cand.tags : []),
      ...(Array.isArray(cand.tagsTr) ? cand.tagsTr : []),
      ...(Array.isArray(cand.tagsEn) ? cand.tagsEn : []),
    ]
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .join(' ')
  );
}

// Irrelevant craft/profession/corporate stock patterns that frequently pollute ancient/documentary searches
const IRRELEVANT_CRAFT_RULES: ReadonlyArray<{
  candRe: RegExp;
  sceneAllowRe: RegExp;
  labelTr: string;
}> = [
  {
    candRe: /\b(?:boatmaker|boat\s*maker|boat\s*builder|shipwright|kayik\s*yapan|kayikci\s*atoly\w*|tekne\s*yapim\w*)\b/,
    sceneAllowRe: /\b(?:boatmaker|boat\s*builder|shipwright|kayik\s*yap\w*|tekne\s*yap\w*|gemi\s*insa\w*|nuh\s*gemisi)\b/,
    labelTr: 'kayık yapan adam / tekne ustası stoğu',
  },
  {
    candRe: /\b(?:carpenter|carpentry|woodworker|woodworking|marangoz\w*)\b/,
    sceneAllowRe: /\b(?:carpenter|carpentry|woodwork\w*|marangoz\w*|ahsap\s*oyma\w*)\b/,
    labelTr: 'marangoz / ahşap atölyesi stoğu',
  },
  {
    candRe: /\b(?:watchmaker|clockmaker|watch\s*repair|saat\s*tamirci\w*|saatci)\b/,
    sceneAllowRe: /\b(?:watchmaker|clockmaker|saat\s*tamir\w*|saat\s*ustasi|mekanik\s*saat)\b/,
    labelTr: 'saat tamircisi stoğu',
  },
  {
    candRe: /\b(?:corporate\s*office|business\s*meeting|coworking|office\s*desk|laptop\s*typing|modern\s*office|ofis\s*toplant\w*|plaza\s*ofis)\b/,
    sceneAllowRe: /\b(?:office|corporate|startup|sirket|ofis|bilgisayar|laptop|modern\s*is\s*dunyasi|banka\s*yonet\w*)\b/,
    labelTr: 'genel modern ofis / iş toplantısı stoğu',
  },
];

/**
 * Deterministically evaluates whether a stock/archive candidate is appropriate for a documentary scene.
 * Returns `{ allowed: false, fallbackAction: 'ai_image', ... }` on concrete contradictions so the
 * pipeline immediately falls back to `ai_image` generation instead of assigning mismatched stock.
 */
export function checkStockArchiveAppropriateness(
  scene: StockAppropriatenessSceneContext,
  candidate: StockAppropriatenessCandidate
): StockAppropriatenessCheckResult {
  const sceneText = buildSceneText(scene);
  const candText = buildCandidateText(candidate);
  if (!sceneText || !candText) {
    return { allowed: true };
  }

  // 1) Irrelevant profession / craft / generic office stock shield
  for (const rule of IRRELEVANT_CRAFT_RULES) {
    if (rule.candRe.test(candText) && !rule.sceneAllowRe.test(sceneText)) {
      return {
        allowed: false,
        reasonCode: 'irrelevant_profession_craft',
        reasonTr: `Alakasız meslek/atölye stoğu reddedildi (${rule.labelTr}); sahne bağlamı bu mesleği anlatmıyor -> ai_image üretilmeli.`,
        fallbackAction: 'ai_image',
      };
    }
  }

  // 2) Epigraphy & Alphabet Shield (Ugaritic, Hebrew, Islamic/Quran)
  const sceneWantsUgaritic =
    /\b(?:ugarit\w*|ras\s*shamra|civi\s*yazi\w*|cuneiform|kil\s*tablet\w*|clay\s*tablet\w*)\b/.test(
      sceneText
    );
  if (sceneWantsUgaritic) {
    const candHasWrongScript =
      /\b(?:arabic|arapca|arap\s*harf\w*|islamic\s*calligraphy|hat\s*sanati|quran|kuran|latin\s*inscription|latin\s*text|roman\s*inscription|greek\s*inscription|greek\s*alphabet|yunanca|yunan\s*harf\w*|cyrillic|kiril|bitlim|gibberish)\b/.test(
        candText
      );
    const sceneExplicitlyMentionsArabicOrGreek =
      /\b(?:arabic|arapca|greek|yunanca|latin|roman\s*inscription)\b/.test(sceneText);
    if (candHasWrongScript && !sceneExplicitlyMentionsArabicOrGreek) {
      return {
        allowed: false,
        reasonCode: 'epigraphy_alphabet_mismatch',
        reasonTr:
          'Epigrafi/alfabe çelişkisi: Ugaritçe/çivi yazılı kil tablet sahnesine Arapça, Latin veya Yunanca yazıt stoğu atanamaz -> ai_image üretilmeli.',
        fallbackAction: 'ai_image',
      };
    }
  }

  const sceneWantsHebrew =
    /\b(?:ibrani\w*|hebrew|paleo\s*hebrew|olu\s*deniz\s*parsomen\w*|dead\s*sea\s*scroll\w*|tevrat|torah)\b/.test(
      sceneText
    );
  if (sceneWantsHebrew) {
    const candHasWrongHebrewScript =
      /\b(?:greek\s*(?:text|script|scroll|inscription|alphabet|manuscript)|yunanca|yunan\s*harf\w*|cyrillic|kiril|arabic\s*(?:script|calligraphy|text)|arapca|chinese|japanese|bitlim|latin\s*text|garbled\s*text)\b/.test(
        candText
      );
    const sceneExplicitlyMentionsGreekOrCyrillic =
      /\b(?:septuagint|yunanca|greek\s*translation|cyrillic|kiril)\b/.test(sceneText);
    if (candHasWrongHebrewScript && !sceneExplicitlyMentionsGreekOrCyrillic) {
      return {
        allowed: false,
        reasonCode: 'epigraphy_alphabet_mismatch',
        reasonTr:
          'Epigrafi/alfabe çelişkisi: İbranice / Ölü Deniz parşömeni sahnesine Yunanca/Kiril/bozuk Latin yazıt stoğu atanamaz -> ai_image üretilmeli.',
        fallbackAction: 'ai_image',
      };
    }
  }

  const sceneWantsIslamicScript =
    /\b(?:kuran|quran|islami\s*hat|vahiy\s*metni|ayet\s*yaz\w*|mushaf)\b/.test(sceneText);
  if (sceneWantsIslamicScript) {
    const candHasWrongIslamicScript =
      /\b(?:latin\s*text|greek\s*(?:text|inscription|alphabet)|yunanca|cyrillic|kiril|bitlim|garbled\s*text|gibberish|fake\s*arabic)\b/.test(
        candText
      );
    if (candHasWrongIslamicScript) {
      return {
        allowed: false,
        reasonCode: 'epigraphy_alphabet_mismatch',
        reasonTr:
          'Epigrafi/alfabe çelişkisi: İslami/Kur\'an sahnesine uydurma veya uyumsuz alfabe stoğu atanamaz -> ai_image üretilmeli.',
        fallbackAction: 'ai_image',
      };
    }
  }

  // 3) Civilization & Iconography Shield (Canaanite / Ugaritic / Phoenician / Baal)
  const sceneIsCanaanBaal =
    /\b(?:baal|kenan\w*|canaan\w*|ugarit\w*|fenike\w*|phoenici\w*|kartaca\w*|carthag\w*)\b/.test(
      sceneText
    );
  if (sceneIsCanaanBaal) {
    const foreignCivs: ReadonlyArray<{
      candRe: RegExp;
      sceneAllowRe: RegExp;
      labelTr: string;
    }> = [
      {
        candRe: /\b(?:gobekli\s*tepe|gobeklitepe|t\s*pillar|t\s*sutun\w*|karahan\s*tepe)\b/,
        sceneAllowRe: /\b(?:gobekli\s*tepe|gobeklitepe|karahan\s*tepe)\b/,
        labelTr: 'Göbeklitepe T-sütunu',
      },
      {
        candRe: /\b(?:persian|achaemenid|persepolis|ahamenis|pers\s*kabartma\w*|darius|cyrus)\b/,
        sceneAllowRe: /\b(?:persian|achaemenid|persepolis|ahamenis|pers\s*imparator\w*|persler)\b/,
        labelTr: 'Pers / Ahameniş kabartması',
      },
      {
        candRe: /\b(?:assyrian|lamassu|winged\s*bull|kanatli\s*boga|asur\s*kabartma\w*|nineveh|nimrud)\b/,
        sceneAllowRe: /\b(?:assyrian|lamassu|asur\w*|ninova|nineveh)\b/,
        labelTr: 'Asur kanatlı boğası / kabartması',
      },
      {
        candRe: /\b(?:ashera|asherah|asera|broken\s*goddess|tanrica\s*heykel\w*)\b/,
        sceneAllowRe: /\b(?:ashera|asherah|asera|astarte|ishtar|tanrica)\b/,
        labelTr: 'alakasız başka tanrıça (Ashera) heykeli',
      },
      {
        candRe: /\b(?:medieval\s*castle|european\s*castle|gothic\s*cathedral|orta\s*cag\s*sato\w*|avrupa\s*satosu|knight\s*armor|sovalye|viking)\b/,
        sceneAllowRe: /\b(?:medieval|orta\s*cag|avrupa\s*satosu|gotik|hacli|viking)\b/,
        labelTr: 'Orta Çağ Avrupa şatosu / gotik mimari',
      },
    ];

    for (const fc of foreignCivs) {
      if (fc.candRe.test(candText) && !fc.sceneAllowRe.test(sceneText)) {
        return {
          allowed: false,
          reasonCode: 'civilization_iconography_mismatch',
          reasonTr: `Medeniyet/ikonografi çelişkisi: Kenan/Ugarit/Fenike (Baal) sahnesine ${fc.labelTr} stoğu atanamaz -> ai_image üretilmeli.`,
          fallbackAction: 'ai_image',
        };
      }
    }
  }

  // 4) Unique Setting / Named Monument Shield (Bohemian Grove, specific ancient temples)
  const sceneIsBohemianGrove =
    /\b(?:bohemian\s*grove|bohemian\s*club|dev\s*baykus|beton\s*baykus|stone\s*owl\s*statue|giant\s*owl|cremation\s*of\s*care)\b/.test(
      sceneText
    );
  if (sceneIsBohemianGrove) {
    const hasUniqueMatch =
      /\b(?:bohemian\s*grove|owl\s*statue|stone\s*owl|concrete\s*owl|redwood|sequoia|sekoya|baykus\s*heykel\w*)\b/.test(
        candText
      );
    if (!hasUniqueMatch) {
      return {
        allowed: false,
        reasonCode: 'unique_setting_irrelevant_stock',
        reasonTr:
          'Özgün mekan kalkanı: Bohemian Grove / dev baykuş heykeli sahnesinde tam eşleşmeyen stok reddedildi -> doğrudan ai_image üretilmeli.',
        fallbackAction: 'ai_image',
      };
    }
  }

  const sceneIsUniqueTemple =
    /\b(?:baal\s*tapinag\w*|temple\s*of\s*baal|suleyman\s*mabed\w*|solomon\s*temple|ahit\s*sandig\w*|ark\s*of\s*the\s*covenant)\b/.test(
      sceneText
    );
  if (sceneIsUniqueTemple) {
    const hasGenericModernOrUnrelated =
      /\b(?:office|modern\s*city|skyscraper|highway|tourist\s*crowd|shopping\s*mall|factory|workshop|boat|watch|carpenter|medieval\s*castle)\b/.test(
        candText
      );
    if (hasGenericModernOrUnrelated) {
      return {
        allowed: false,
        reasonCode: 'unique_setting_irrelevant_stock',
        reasonTr:
          'Özgün antik tapınak kalkanı: Uyumsuz genel stok reddedildi -> doğrudan ai_image üretilmeli.',
        fallbackAction: 'ai_image',
      };
    }
  }

  // 5) Dignified Sacrifice & Prophet Story Symbolism Shield
  const sceneIsSacrificeStory =
    /\b(?:ibrahim|abraham|ishak|isaac|ismail|ishmael|kurban\s*kissa\w*|kurban\s*et\w*|child\s*sacrifice|cocuk\s*kurban\w*|moloch|molek|tophet)\b/.test(
      sceneText
    );
  if (sceneIsSacrificeStory) {
    const forbiddenStock =
      /\b(?:cute\s*lamb|farm\s*lamb|baby\s*sheep|fluffy\s*lamb|lamb\s*grazing|kuzu\s*fotograf\w*|sevimli\s*kuzu|bloody\s*knife|knife\s*blade|slaughterhouse|child\s*crying|blood\s*ritual)\b/.test(
        candText
      );
    if (forbiddenStock) {
      return {
        allowed: false,
        reasonCode: 'sacrifice_symbolism_mismatch',
        reasonTr:
          'Kıssa/kurban sembolizm kalkanı: Sıradan çiftlik kuzusu veya şiddet/kan/bıçak stoğu yerine saygın sinematik sembolizm ile ai_image üretilmeli.',
        fallbackAction: 'ai_image',
      };
    }
  }

  return { allowed: true };
}
