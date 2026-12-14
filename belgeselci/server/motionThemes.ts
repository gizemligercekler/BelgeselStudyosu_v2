/**
 * Belgesel Stüdyosu v4.9.2 — Motion Engine v6.1 Broadcast Tema Motoru
 *
 * 5 özgün, yüksek kontrastlı broadcast belgesel tema paleti + 0-LLM deterministik
 * proje tema önericisi (`suggestMotionThemeForProject`) + `custom_html` LLM hex
 * direktif üreteci (`formatMotionThemePromptBlock`).
 */

export type MotionThemeId =
  | 'gold_obsidian'
  | 'terracotta_sand'
  | 'slate_silver'
  | 'emerald_papyrus'
  | 'royal_copper';

export interface MotionThemePalette {
  id: MotionThemeId;
  nameTr: string;
  domainHintTr: string;
  bg: string;
  surface: string;
  accent: string;
  accent2: string;
  paper: string;
  ink: string;
  muted: string;
  glow: string;
}

export const DEFAULT_MOTION_THEME_ID: MotionThemeId = 'gold_obsidian';

export const MOTION_THEME_IDS: readonly MotionThemeId[] = [
  'gold_obsidian',
  'terracotta_sand',
  'slate_silver',
  'emerald_papyrus',
  'royal_copper',
] as const;

export const MOTION_THEMES: Readonly<Record<MotionThemeId, MotionThemePalette>> = {
  gold_obsidian: {
    id: 'gold_obsidian',
    nameTr: 'Antik Altın & Obsidyen',
    domainHintTr: 'Mezopotamya, Sümer, Arkeoloji, Klasik Tarih',
    bg: '#080B11',
    surface: '#121824',
    accent: '#D9A043',
    accent2: '#F5CD78',
    paper: '#1A1510',
    ink: '#F4EEE1',
    muted: '#9E9484',
    glow: '#E8B85C',
  },
  terracotta_sand: {
    id: 'terracotta_sand',
    nameTr: 'Kızıl Terracotta & Kumtaşı',
    domainHintTr: 'Kenan, Fenike, Kartaca, Antik Akdeniz, Mitoloji',
    bg: '#120B09',
    surface: '#211511',
    accent: '#C95D3A',
    accent2: '#E9A678',
    paper: '#261A14',
    ink: '#F6ECE2',
    muted: '#B29A8C',
    glow: '#E07A52',
  },
  slate_silver: {
    id: 'slate_silver',
    nameTr: 'Soğuk Arduvaz & Gümüş',
    domainHintTr: 'Siyaset, Haber, Modern Arşiv, Komplo, Biyografi',
    bg: '#0A0F16',
    surface: '#151E2B',
    accent: '#8FA8C8',
    accent2: '#C8D8EC',
    paper: '#1A222E',
    ink: '#EEF3F9',
    muted: '#8E9CAE',
    glow: '#A9C2E0',
  },
  emerald_papyrus: {
    id: 'emerald_papyrus',
    nameTr: 'Zümrüt & Papirüs',
    domainHintTr: 'Bilim, Doğa Tarihi, Tıp, Coğrafya, Keşif',
    bg: '#081210',
    surface: '#11221E',
    accent: '#2E9E7A',
    accent2: '#7AD4B4',
    paper: '#1B231D',
    ink: '#EEF5F0',
    muted: '#8FA89D',
    glow: '#49BA94',
  },
  royal_copper: {
    id: 'royal_copper',
    nameTr: 'Kraliyet Laciverti & Bakır',
    domainHintTr: 'Dinler Tarihi, Yazmalar, Filoloji, Klasik Romanlar',
    bg: '#0A0E1B',
    surface: '#141B30',
    accent: '#C87643',
    accent2: '#E8A87C',
    paper: '#1C1924',
    ink: '#F4EFE6',
    muted: '#9A98AC',
    glow: '#DC8D59',
  },
};

export function isValidMotionThemeId(value: unknown): value is MotionThemeId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(MOTION_THEMES, value.trim())
  );
}

export function resolveMotionTheme(
  themeId?: string | null,
  fallbackId: MotionThemeId = DEFAULT_MOTION_THEME_ID
): MotionThemePalette {
  const clean = String(themeId || '').trim().toLowerCase();
  if (isValidMotionThemeId(clean)) {
    return MOTION_THEMES[clean];
  }
  return MOTION_THEMES[fallbackId] || MOTION_THEMES.gold_obsidian;
}

function foldTurkishAscii(input: string): string {
  return String(input || '')
    .replace(/\u0130/g, 'i')
    .replace(/I/g, 'i')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/â/g, 'a')
    .replace(/î/g, 'i')
    .replace(/û/g, 'u')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const THEME_SIGNAL_RULES: ReadonlyArray<{
  id: MotionThemeId;
  strong: readonly RegExp[];
  normal: readonly RegExp[];
}> = [
  {
    id: 'terracotta_sand',
    strong: [
      /\bbaal\b/,
      /\bkenan\w*/,
      /\bcanaan\w*/,
      /\bfenike\w*/,
      /\bphoenic\w*/,
      /\bkartaca\w*/,
      /\bcarthag\w*/,
      /\bugarit\w*/,
      /\bmitoloji\w*/,
      /\bmytholog\w*/,
      /\bakdeniz\b/,
      /\bmediterranean\b/,
    ],
    normal: [
      /\blevant\w*/,
      /\bpanteon\w*/,
      /\bpantheon\w*/,
      /\btroya\w*/,
      /\bminoa\w*/,
      /\bmiken\w*/,
      /\betrusk\w*/,
      /\bpompeii\b/,
      /\broma\b/,
      /\byunan\w*/,
      /\bsparta\w*/,
      /\batina\b/,
      /\bhitit\w*/,
      /\bhittit\w*/,
      /\bputperest\w*/,
      /\btanrica\w*/,
    ],
  },
  {
    id: 'royal_copper',
    strong: [
      /\bdinler\s+tarihi\b/,
      /\bel\s+yazma\w*/,
      /\byazmalar?\b/,
      /\bmanuscript\w*/,
      /\bfiloloji\w*/,
      /\bphilolog\w*/,
      /\bklasik\s+roman\w*/,
      /\bteoloji\w*/,
      /\btheolog\w*/,
      /\bkodeks\w*/,
      /\bcodex\b/,
    ],
    normal: [
      /\bparsomen\w*/,
      /\bparchment\w*/,
      /\bedebiyat\w*/,
      /\broman\w*/,
      /\bincil\w*/,
      /\btevrat\w*/,
      /\bkuran\w*/,
      /\bkutsal\s+kitap\w*/,
      /\bmezhep\w*/,
      /\btasavvuf\w*/,
      /\bkilise\s+tarihi\b/,
      /\bmanastir\w*/,
      /\bhadis\w*/,
      /\btefsir\w*/,
      /\bfelsefe\w*/,
      /\bdini\s+metin\w*/,
    ],
  },
  {
    id: 'emerald_papyrus',
    strong: [
      /\bbilim\w*/,
      /\bscien\w*/,
      /\bdoga\s+tarihi\b/,
      /\bnatural\s+history\b/,
      /\btip\s+tarihi\b/,
      /\bmedicin\w*/,
      /\bcografya\w*/,
      /\bgeograph\w*/,
      /\bbiyoloji\w*/,
      /\bgenetik\w*/,
      /\bevrim\w*/,
      /\bastronomi\w*/,
    ],
    normal: [
      /\bkesif\w*/,
      /\bdiscover\w*/,
      /\bdna\b/,
      /\bdoga\b/,
      /\bnature\b/,
      /\btip\b/,
      /\bekoloji\w*/,
      /\biklim\w*/,
      /\bclimate\b/,
      /\buzay\w*/,
      /\bspace\b/,
      /\bfizik\w*/,
      /\bkimya\w*/,
      /\bbotanik\w*/,
      /\bjeoloji\w*/,
      /\bokyanus\w*/,
      /\bamazon\b/,
      /\bantarktika\b/,
      /\blaboratuvar\w*/,
    ],
  },
  {
    id: 'slate_silver',
    strong: [
      /\bsiyaset\w*/,
      /\bpolitic\w*/,
      /\bhaber\w*/,
      /\bnews\b/,
      /\bmodern\s+arsiv\w*/,
      /\bkomplo\w*/,
      /\bconspirac\w*/,
      /\bbiyografi\w*/,
      /\bbiograph\w*/,
      /\bistihbarat\w*/,
      /\bsoguk\s+savas\w*/,
    ],
    normal: [
      /\barsiv\w*/,
      /\bekonomi\w*/,
      /\bfinans\w*/,
      /\bdarbe\w*/,
      /\bsecim\w*/,
      /\bdiplomasi\w*/,
      /\bhukuk\w*/,
      /\bmahkeme\w*/,
      /\bskandal\w*/,
      /\bdosya\w*/,
      /\bkriz\w*/,
      /\bdevlet\b/,
      /\bbaskan\w*/,
      /\b20\s*yy\b/,
      /\b21\s*yy\b/,
      /\bgunumuz\b/,
      /\bmodern\b/,
    ],
  },
  {
    id: 'gold_obsidian',
    strong: [
      /\bsumer\w*/,
      /\bmezopotamya\w*/,
      /\bmesopotam\w*/,
      /\bgobeklitepe\w*/,
      /\bkarahantepe\w*/,
      /\barkeoloji\w*/,
      /\barchaeolog\w*/,
      /\bneolitik\w*/,
      /\bklasik\s+tarih\b/,
    ],
    normal: [
      /\bbabil\w*/,
      /\bbabylon\w*/,
      /\basur\w*/,
      /\bassyri\w*/,
      /\bakad\w*/,
      /\bmisir\w*/,
      /\begypt\w*/,
      /\bfiravun\w*/,
      /\bpiramit\w*/,
      /\bziggurat\w*/,
      /\buruk\b/,
      /\bcivi\s+yazisi\b/,
      /\bkazi\w*/,
      /\bantik\s+tarih\b/,
    ],
  },
];

/**
 * 0-LLM deterministic broadcast theme recommender based on project title, topic, and era.
 * Defaults to `gold_obsidian` when no strong domain signal is present.
 */
export function suggestMotionThemeForProject(
  title?: string,
  topic?: string,
  era?: string
): MotionThemeId {
  const haystack = foldTurkishAscii([title || '', topic || '', era || ''].join(' '));
  if (!haystack) return DEFAULT_MOTION_THEME_ID;

  let bestId: MotionThemeId = DEFAULT_MOTION_THEME_ID;
  let bestScore = 0;

  for (const rule of THEME_SIGNAL_RULES) {
    let score = 0;
    for (const re of rule.strong) {
      if (re.test(haystack)) score += 3;
    }
    for (const re of rule.normal) {
      if (re.test(haystack)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestId = rule.id;
    }
  }

  return bestScore > 0 ? bestId : DEFAULT_MOTION_THEME_ID;
}

/**
 * Formats the exact hex color palette directive block for `custom_html` LLM prompts.
 */
export function formatMotionThemePromptBlock(
  themeOrId?: MotionThemeId | MotionThemePalette | string | null
): string {
  const palette =
    themeOrId && typeof themeOrId === 'object' && 'bg' in themeOrId
      ? themeOrId
      : resolveMotionTheme(typeof themeOrId === 'string' ? themeOrId : undefined);

  return `AKTİF PROJE BROADCAST TEMA PALETİ ("${palette.id}" — ${palette.nameTr}):
    - Bu projenin görsel kimliği için AŞAĞIDAKİ KESİN HEX RENKLERİ ve CSS değişkenlerini kullan (rastgele palet uydurma!):
      * \`--theme-bg: ${palette.bg}\` (ana koyu zemin)
      * \`--theme-surface: ${palette.surface}\` (kart & panel yüzeyi)
      * \`--theme-accent: ${palette.accent}\` (birincil vurgu & çizgi rengi)
      * \`--theme-accent-2: ${palette.accent2}\` (parlak ikincil vurgu & sayaç/başlık)
      * \`--theme-paper: ${palette.paper}\` (arşiv/belge/parşömen katmanı)
      * \`--theme-ink: ${palette.ink}\` (ana okunaklı metin rengi)
      * \`--theme-muted: ${palette.muted}\` (ikincil açıklama/etiket rengi)
      * \`--theme-glow: ${palette.glow}\` (ışık hüzmesi & optik hale rengi)`;
}
