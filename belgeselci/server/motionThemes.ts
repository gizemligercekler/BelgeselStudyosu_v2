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

export type CulturalMotifId =
  | 'classic'
  | 'mesopotamian'
  | 'islamic_arabesque'
  | 'levant_hebraic';

export interface CulturalMotifMeta {
  id: CulturalMotifId;
  nameTr: string;
  shortLabelTr: string;
  hintTr: string;
}

export const DEFAULT_CULTURAL_MOTIF_ID: CulturalMotifId = 'classic';

export const CULTURAL_MOTIF_IDS: readonly CulturalMotifId[] = [
  'classic',
  'mesopotamian',
  'islamic_arabesque',
  'levant_hebraic',
] as const;

export const CULTURAL_MOTIFS: Readonly<Record<CulturalMotifId, CulturalMotifMeta>> = {
  classic: {
    id: 'classic',
    nameTr: 'Klasik Editoryal',
    shortLabelTr: 'Klasik',
    hintTr: 'Sade düz çizgi, 0 motif katmanı',
  },
  mesopotamian: {
    id: 'mesopotamian',
    nameTr: 'Mezopotamya / Sümer',
    shortLabelTr: 'Mezopotamya',
    hintTr: '1px ziggurat köşeler + 8-yapraklı İştar rozeti + çivi yazısı ritmi',
  },
  islamic_arabesque: {
    id: 'islamic_arabesque',
    nameTr: 'İslami / Arap Geometrisi',
    shortLabelTr: 'İslami Geometri',
    hintTr: '8-köşeli Selçuklu yıldız düğümü + ince geometrik köşe süsleri',
  },
  levant_hebraic: {
    id: 'levant_hebraic',
    nameTr: 'Antik Levant / İbrani',
    shortLabelTr: 'Antik Levant',
    hintTr: 'Antik taş/parşömen köşe kilitleri + zeytin dalı / nar çizgisel ayırıcıları',
  },
};

export function isValidCulturalMotifId(value: unknown): value is CulturalMotifId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(CULTURAL_MOTIFS, value.trim().toLowerCase())
  );
}

export function normalizeCulturalMotifOrUndefined(value: unknown): CulturalMotifId | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.trim().toLowerCase();
  if (isValidCulturalMotifId(clean)) return clean;
  return undefined;
}

export function resolveCulturalMotif(motifId?: string | null): CulturalMotifMeta {
  const clean = String(motifId || '').trim().toLowerCase();
  if (isValidCulturalMotifId(clean)) {
    return CULTURAL_MOTIFS[clean];
  }
  return CULTURAL_MOTIFS[DEFAULT_CULTURAL_MOTIF_ID];
}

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

function hexToRgbTuple(hexColor: string): [number, number, number] {
  let cleaned = String(hexColor || '').trim().replace(/^#/, '');
  if (cleaned.length === 3) {
    cleaned = cleaned
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return [217, 160, 67];
  }
  return [
    Number.parseInt(cleaned.slice(0, 2), 16),
    Number.parseInt(cleaned.slice(2, 4), 16),
    Number.parseInt(cleaned.slice(4, 6), 16),
  ];
}

function hexToRgbCsv(hexColor: string): string {
  const [r, g, b] = hexToRgbTuple(hexColor);
  return `${r}, ${g}, ${b}`;
}

function rgbTupleToHex(rgb: [number, number, number]): string {
  const toByte = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toByte(rgb[0])}${toByte(rgb[1])}${toByte(rgb[2])}`;
}

function srgbChannelLinear(c255: number): number {
  const v = Math.max(0, Math.min(1, c255 / 255));
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function relativeLuminance(r: number, g: number, b: number): number {
  return (
    0.2126 * srgbChannelLinear(r) +
    0.7152 * srgbChannelLinear(g) +
    0.0722 * srgbChannelLinear(b)
  );
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rf = r / 255;
  const gf = g / 255;
  const bf = b / 255;
  const mx = Math.max(rf, gf, bf);
  const mn = Math.min(rf, gf, bf);
  const l = (mx + mn) * 0.5;
  const d = mx - mn;
  if (d <= 1e-9) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h = 0;
  if (mx === rf) {
    h = ((gf - bf) / d + (gf < bf ? 6 : 0)) * 60;
  } else if (mx === gf) {
    h = ((bf - rf) / d + 2) * 60;
  } else {
    h = ((rf - gf) / d + 4) * 60;
  }
  return [((h % 360) + 360) % 360, s, l];
}

/**
 * v4.9.5 Algorithmic Color Normalizer (1:1 mirror of `motion-engine/motion_themes.py`):
 * - Preserves pure black shadows (0,0,0) and readable light whites/creams (relLum > 0.72).
 * - Remaps dark cool/navy/slate & dark neutral backgrounds (relLum < 0.14) into the target
 *   theme's bg/surface color space while preserving relative luminance & gradient depth.
 * - Remaps saturated warm gold/yellow accents (e.g. #f6cb6e, #ffd57a, #d4af37) to target
 *   theme's accent / accent2 tones.
 */
function algorithmicRemapRgb(
  r: number,
  g: number,
  b: number,
  pal: MotionThemePalette
): [number, number, number] | null {
  if (r === 0 && g === 0 && b === 0) return null;

  const relLum = relativeLuminance(r, g, b);
  if (relLum > 0.72) return null;

  const [h, s, l] = rgbToHsl(r, g, b);
  const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;

  if (relLum < 0.14) {
    const isCoolDark =
      (b >= r && b >= g && b - r >= 2) || (h >= 175 && h <= 265 && s >= 0.08);
    const isNeutralDark = chroma < 0.08 || s < 0.35 || relLum < 0.035;
    if (isCoolDark || isNeutralDark) {
      const [bgR, bgG, bgB] = hexToRgbTuple(pal.bg);
      const [sfR, sfG, sfB] = hexToRgbTuple(pal.surface);
      const yIn = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const yBg = Math.max(0.035, (0.2126 * bgR + 0.7152 * bgG + 0.0722 * bgB) / 255);
      const ySf = Math.max(0.06, (0.2126 * sfR + 0.7152 * sfG + 0.0722 * sfB) / 255);

      let nr: number;
      let ng: number;
      let nb: number;
      if (yIn <= 0.055) {
        const scale = Math.max(0.58, Math.min(1.05, yIn / yBg));
        nr = Math.round(bgR * scale);
        ng = Math.round(bgG * scale);
        nb = Math.round(bgB * scale);
      } else if (yIn <= 0.135) {
        const t = Math.max(0, Math.min(1, (yIn - 0.055) / 0.08));
        nr = Math.round(bgR + (sfR - bgR) * t);
        ng = Math.round(bgG + (sfG - bgG) * t);
        nb = Math.round(bgB + (sfB - bgB) * t);
      } else {
        const scale = Math.max(1.05, Math.min(2.2, yIn / ySf));
        nr = Math.round(sfR * scale);
        ng = Math.round(sfG * scale);
        nb = Math.round(sfB * scale);
      }

      return [
        Math.max(0, Math.min(255, nr)),
        Math.max(0, Math.min(255, ng)),
        Math.max(0, Math.min(255, nb)),
      ];
    }
  }

  if (h >= 28 && h <= 64 && s >= 0.35 && chroma >= 0.24 && l >= 0.28 && l <= 0.82) {
    const targetHex = l >= 0.6 ? pal.accent2 : pal.accent;
    return hexToRgbTuple(targetHex);
  }

  return null;
}

const PROTECTED_BRAND_TEMPLATE_NAMES = new Set([
  'brand_intro',
  'brand_intro.html',
  'brand_outro',
  'brand_outro.html',
  'youtube_cta_overlay',
  'youtube_cta_overlay.html',
]);

const PROTECTED_BRAND_HTML_PATTERNS: readonly RegExp[] = [
  /data-cinema-v5-skip=["']1["']/i,
  /<title>[^<]*Brand\s+(?:Intro|Outro)\b/i,
  /youtube_cta_overlay/i,
  /id=["']brandLogo["']/i,
  /id=["']channelLogoImg["']/i,
];

const LEGACY_GOLD_ACCENT_HEXES: readonly string[] = [
  '#d9a043',
  '#d4af37',
  '#c89b3c',
  '#f59e0b',
  '#b8860b',
  '#d99b26',
  '#c9982e',
  '#c59b27',
  '#b98a2f',
  '#e0a838',
  '#e6a825',
  '#d49b35',
];

const LEGACY_GOLD_ACCENT2_HEXES: readonly string[] = [
  '#e5b85e',
  '#e2b857',
  '#f5c451',
  '#f5cd78',
  '#e8b85c',
  '#fbbf24',
  '#facc15',
  '#fcd34d',
  '#f6d07a',
  '#fde68a',
];

const LEGACY_DARK_BG_HEXES: readonly string[] = [
  '#05080e',
  '#060910',
  '#080b11',
  '#070a10',
  '#04070d',
  '#090d16',
  '#0a0e17',
  '#05070c',
];

const LEGACY_DARK_SURFACE_HEXES: readonly string[] = [
  '#0d131f',
  '#121824',
  '#0f1521',
  '#111827',
  '#0e1420',
  '#141b29',
  '#131926',
  '#161e2e',
];

const LEGACY_GOLD_ACCENT_RGB_KEYS: readonly string[] = [
  '217,160,67',
  '212,175,55',
  '245,158,11',
  '200,155,60',
  '184,134,11',
  '217,155,38',
];

const LEGACY_GOLD_GLOW_RGB_KEYS: readonly string[] = [
  '245,205,120',
  '232,184,92',
  '229,184,94',
  '226,184,87',
  '245,196,81',
  '251,191,36',
];

const LEGACY_DARK_BG_RGB_KEYS: readonly string[] = [
  '5,8,14',
  '6,9,16',
  '8,11,17',
];

const LEGACY_DARK_SURFACE_RGB_KEYS: readonly string[] = [
  '13,19,31',
  '18,24,36',
  '15,21,33',
];

const AMBIENT_BLUR_EXEMPT_RE =
  /bg-photo|bg-layer|bg-blur|ambient|light-shaft|cv5-light-shaft|nebula|mist|fog|halo|orb/i;

const EXISTING_THEME_STYLE_RE =
  /[ \t]*(?:\r?\n)*<style\b[^>]*(?:id=["']cinema-theme-override["']|data-motion-theme=["']1["'])[^>]*>[\s\S]*?<\/style>[ \t]*(?:\r?\n)*/gi;

const EXISTING_V498_HOLD_SCRIPT_RE =
  /[ \t]*(?:\r?\n)*<script\b[^>]*id=["']cinema-v498-flat-hold["'][^>]*>[\s\S]*?<\/script>[ \t]*(?:\r?\n)*/gi;

const EXISTING_CULTURAL_MOTIF_RE =
  /[ \t]*(?:\r?\n)*<div\b[^>]*id=["']cinema-cultural-motif["'][^>]*>[\s\S]*?<\/div>[ \t]*(?:\r?\n)*/gi;

/**
 * Belgesel Stüdyosu v5.0.1 — Aristocratic low-opacity (0.18–0.20) inline SVG architectural
 * frame/divider layer for `custom_html` scenes (1:1 mirror of `motion_themes.py`).
 * Returns `""` for `'classic'`.
 */
export function buildCulturalMotifOverlayHtml(
  motifId?: CulturalMotifId | string | null,
  themeId?: MotionThemeId | string | null
): string {
  const motif = resolveCulturalMotif(motifId);
  if (motif.id === 'classic') return '';
  const pal = resolveMotionTheme(themeId);
  const strokeCol = `var(--theme-accent, ${pal.accent})`;
  const strokeCol2 = `var(--theme-accent-2, ${pal.accent2})`;

  let innerSvg = '';
  const opacityVal = '0.20';

  if (motif.id === 'mesopotamian') {
    const ticks: string[] = [];
    for (let x = 180; x < 880; x += 96) {
      ticks.push(
        `<path d="M${x} 24 l4 -2.5 l-4 -2.5 z M${x} 1056 l4 -2.5 l-4 -2.5 z" fill="${strokeCol}" opacity="0.48"/>`
      );
    }
    for (let x = 1040; x <= 1740; x += 96) {
      ticks.push(
        `<path d="M${x} 24 l-4 -2.5 l4 -2.5 z M${x} 1056 l-4 -2.5 l4 -2.5 z" fill="${strokeCol}" opacity="0.48"/>`
      );
    }
    const rosette =
      '<g transform="translate(960,24)">' +
      `<circle r="11" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<circle r="3.2" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<path d="M0 -11 L2.4 -3.2 L11 0 L2.4 3.2 L0 11 L-2.4 3.2 L-11 0 L-2.4 -3.2 Z" stroke="${strokeCol}" stroke-width="1"/>` +
      `<path d="M-7.8 -7.8 L-2.1 -2.1 M7.8 -7.8 L2.1 -2.1 M7.8 7.8 L2.1 2.1 M-7.8 7.8 L-2.1 2.1" stroke="${strokeCol}" stroke-width="1"/>` +
      '</g>' +
      '<g transform="translate(960,1056)">' +
      `<circle r="11" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<circle r="3.2" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<path d="M0 -11 L2.4 -3.2 L11 0 L2.4 3.2 L0 11 L-2.4 3.2 L-11 0 L-2.4 -3.2 Z" stroke="${strokeCol}" stroke-width="1"/>` +
      `<path d="M-7.8 -7.8 L-2.1 -2.1 M7.8 -7.8 L2.1 -2.1 M7.8 7.8 L2.1 2.1 M-7.8 7.8 L-2.1 2.1" stroke="${strokeCol}" stroke-width="1"/>` +
      '</g>';
    innerSvg =
      `<path d="M24 92 V46 H46 V24 H92 M34 80 V54 H54 V34 H80" stroke="${strokeCol}" stroke-width="1"/>` +
      `<path d="M1896 92 V46 H1874 V24 H1828 M1886 80 V54 H1866 V34 H1840" stroke="${strokeCol}" stroke-width="1"/>` +
      `<path d="M24 988 V1034 H46 V1056 H92 M34 1000 V1026 H54 V1046 H80" stroke="${strokeCol}" stroke-width="1"/>` +
      `<path d="M1896 988 V1034 H1874 V1056 H1828 M1886 1000 V1026 H1866 V1046 H1840" stroke="${strokeCol}" stroke-width="1"/>` +
      `<path d="M108 24 H938 M982 24 H1812 M108 1056 H938 M982 1056 H1812" stroke="${strokeCol}" stroke-width="1" opacity="0.65"/>` +
      rosette +
      ticks.join('');
  } else if (motif.id === 'islamic_arabesque') {
    const starKnot =
      '<g transform="translate(960,24)">' +
      `<rect x="-8.5" y="-8.5" width="17" height="17" stroke="${strokeCol}" stroke-width="1"/>` +
      `<rect x="-8.5" y="-8.5" width="17" height="17" transform="rotate(45)" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<circle r="3.5" stroke="${strokeCol2}" stroke-width="1"/>` +
      '</g>' +
      '<g transform="translate(960,1056)">' +
      `<rect x="-8.5" y="-8.5" width="17" height="17" stroke="${strokeCol}" stroke-width="1"/>` +
      `<rect x="-8.5" y="-8.5" width="17" height="17" transform="rotate(45)" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<circle r="3.5" stroke="${strokeCol2}" stroke-width="1"/>` +
      '</g>';
    const cornerStar =
      `<path d="M24 88 V34 L34 24 H88 M32 72 V42 L42 32 H72" stroke="${strokeCol}" stroke-width="1"/>` +
      `<polygon points="44,44 50,38 56,44 50,50" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<path d="M1896 88 V34 L1886 24 H1832 M1888 72 V42 L1878 32 H1848" stroke="${strokeCol}" stroke-width="1"/>` +
      `<polygon points="1876,44 1870,38 1864,44 1870,50" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<path d="M24 992 V1046 L34 1056 H88 M32 1008 V1038 L42 1048 H72" stroke="${strokeCol}" stroke-width="1"/>` +
      `<polygon points="44,1036 50,1030 56,1036 50,1042" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<path d="M1896 992 V1046 L1886 1056 H1832 M1888 1008 V1038 L1878 1048 H1848" stroke="${strokeCol}" stroke-width="1"/>` +
      `<polygon points="1876,1036 1870,1030 1864,1036 1870,1042" stroke="${strokeCol2}" stroke-width="1"/>`;
    innerSvg =
      cornerStar +
      `<path d="M104 24 H934 M986 24 H1816 M104 1056 H934 M986 1056 H1816" stroke="${strokeCol}" stroke-width="1" opacity="0.65"/>` +
      `<path d="M24 104 V976 M1896 104 V976" stroke="${strokeCol}" stroke-width="1" opacity="0.34"/>` +
      starKnot;
  } else {
    // levant_hebraic
    const oliveDivider =
      '<g transform="translate(960,24)">' +
      `<circle r="6.5" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<path d="M-3.5 -6.5 L-1.5 -10.5 L0 -7.5 L1.5 -10.5 L3.5 -6.5" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<path d="M-14 0 Q-34 -1 -58 0 M-22 0 Q-28 -7 -36 -5 Q-29 0 -22 0 M-34 0 Q-40 7 -48 5 Q-41 0 -34 0 M-46 0 Q-52 -6 -58 -4" stroke="${strokeCol}" stroke-width="1"/>` +
      `<path d="M14 0 Q34 -1 58 0 M22 0 Q28 -7 36 -5 Q29 0 22 0 M34 0 Q40 7 48 5 Q41 0 34 0 M46 0 Q52 -6 58 -4" stroke="${strokeCol}" stroke-width="1"/>` +
      '</g>' +
      '<g transform="translate(960,1056)">' +
      `<circle r="6.5" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<path d="M-3.5 6.5 L-1.5 10.5 L0 7.5 L1.5 10.5 L3.5 6.5" stroke="${strokeCol2}" stroke-width="1"/>` +
      `<path d="M-14 0 Q-34 1 -58 0 M-22 0 Q-28 -7 -36 -5 Q-29 0 -22 0 M-34 0 Q-40 7 -48 5 Q-41 0 -34 0 M-46 0 Q-52 -6 -58 -4" stroke="${strokeCol}" stroke-width="1"/>` +
      `<path d="M14 0 Q34 1 58 0 M22 0 Q28 -7 36 -5 Q29 0 22 0 M34 0 Q40 7 48 5 Q41 0 34 0 M46 0 Q52 -6 58 -4" stroke="${strokeCol}" stroke-width="1"/>` +
      '</g>';
    const keystones =
      `<path d="M24 86 V24 H86 M24 44 H44 V24 M34 74 V34 H74" stroke="${strokeCol}" stroke-width="1"/>` +
      `<path d="M1896 86 V24 H1834 M1896 44 H1876 V24 M1886 74 V34 H1846" stroke="${strokeCol}" stroke-width="1"/>` +
      `<path d="M24 994 V1056 H86 M24 1036 H44 V1056 M34 1006 V1046 H74" stroke="${strokeCol}" stroke-width="1"/>` +
      `<path d="M1896 994 V1056 H1834 M1896 1036 H1876 V1056 M1886 1006 V1046 H1846" stroke="${strokeCol}" stroke-width="1"/>`;
    innerSvg =
      keystones +
      `<path d="M102 24 H890 M1030 24 H1818 M102 1056 H890 M1030 1056 H1818" stroke="${strokeCol}" stroke-width="1" opacity="0.62"/>` +
      oliveDivider;
  }

  return (
    `<div id="cinema-cultural-motif" data-cultural-motif="${motif.id}" aria-hidden="true" ` +
    `style="position:fixed;inset:0;pointer-events:none;z-index:2;overflow:hidden;opacity:${opacityVal};">` +
    `<svg viewBox="0 0 1920 1080" width="1920" height="1080" fill="none" ` +
    `preserveAspectRatio="none" style="display:block;width:100%;height:100%;">${innerSvg}</svg>` +
    `</div>`
  );
}

const V498_FLAT_HOLD_SCRIPT = `<script id="cinema-v498-flat-hold" data-v498-flat-2d="1">
(function(){
  if (window.__v498FlatHoldInstalled) return;
  window.__v498FlatHoldInstalled = true;
  function flattenTransformStr(tf) {
    if (!tf || tf === 'none') return tf;
    var out = String(tf)
      .replace(/perspective\\([^)]*\\)/gi, '')
      .replace(/rotate(?:X|Y|Z)\\([^)]*\\)/gi, '')
      .replace(/rotate3d\\([^)]*\\)/gi, '')
      .replace(/skew(?:X|Y)?\\([^)]*\\)/gi, '')
      .replace(/\\s{2,}/g, ' ')
      .trim();
    return out || 'none';
  }
  function stripNonBackdropBlur(fl) {
    if (!fl || fl === 'none' || !/blur\\s*\\(/i.test(fl)) return fl;
    var out = String(fl).replace(/blur\\(\\s*[^)]*\\)/gi, 'blur(0px)').trim();
    return out || 'none';
  }
  function isLoadedBgPhotoImg(el) {
    if (!el || (el.tagName || '').toUpperCase() !== 'IMG') return false;
    var id = String(el.id || '');
    if (/^(?:brandLogo|channelLogoImg)$/i.test(id)) return false;
    if (!el.complete || !(el.naturalWidth > 0)) return false;
    var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
    var cls = typeof el.className === 'string' ? el.className : '';
    if (/(?:sceneBgImg|bgImg|bg[-_]?img|bg[-_]?photo|scene[-_]?bg|photo[-_]?backdrop)/i.test(id)) return true;
    if (/(?:^|\\s)(?:bg-photo|bg-img|bg-image|scene-bg-img|photo-bg|cv5-photo-backdrop|backdrop-img|backdrop-photo)(?:\\s|$)/i.test(cls)) return true;
    var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (r && r.width >= 1440 && r.height >= 810) return true;
    return false;
  }
  function enforceOpeningBgPhotoVisible(t) {
    try {
      var imgs = document.querySelectorAll('img');
      var atStart = (typeof t !== 'number' || !isFinite(t) || t <= 0.05);
      for (var i = 0; i < imgs.length; i++) {
        var img = imgs[i];
        if (!isLoadedBgPhotoImg(img)) continue;
        var cs = window.getComputedStyle ? window.getComputedStyle(img) : null;
        var curOp = cs ? parseFloat(cs.opacity || '1') : parseFloat(img.style.opacity || '1');
        if (!isFinite(curOp)) curOp = 1;
        var effOp = curOp;
        var hiddenAncs = [];
        var anc = img.parentElement;
        while (anc && anc !== document.body && anc !== document.documentElement) {
          var acs = window.getComputedStyle ? window.getComputedStyle(anc) : null;
          var aop = acs ? parseFloat(acs.opacity || '1') : 1;
          if (isFinite(aop)) {
            effOp *= aop;
            if (aop < 0.75) hiddenAncs.push(anc);
          }
          anc = anc.parentElement;
        }
        var hasFloor = img.getAttribute('data-v506-bg-floor') === '0.88';
        if ((atStart && (curOp < 0.75 || effOp < 0.75)) || (hasFloor && curOp < 0.88)) {
          img.setAttribute('data-v506-bg-floor', '0.88');
          img.style.opacity = '0.88';
          var afterOp = window.getComputedStyle ? parseFloat(window.getComputedStyle(img).opacity || '0') : 0.88;
          if (!isFinite(afterOp) || afterOp < 0.85) {
            img.style.setProperty('opacity', '0.88', 'important');
          }
          for (var j = 0; j < hiddenAncs.length; j++) {
            hiddenAncs[j].setAttribute('data-v506-bg-wrap-floor', '1');
            hiddenAncs[j].style.opacity = '1';
          }
        } else if (hasFloor && hiddenAncs.length > 0) {
          for (var k = 0; k < hiddenAncs.length; k++) {
            if (hiddenAncs[k].getAttribute('data-v506-bg-wrap-floor') === '1') {
              hiddenAncs[k].style.opacity = '1';
            }
          }
        }
      }
    } catch (_e) {}
  }
  function enforceV498FlatAndAlive(t, dur) {
    try {
      enforceOpeningBgPhotoVisible(t);
      var nodes = document.querySelectorAll('*');
      var nearEnd = (typeof dur === 'number' && dur > 0 && typeof t === 'number' && t >= Math.max(0.5, dur * 0.72));
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!el || !el.style) continue;
        var st = el.style;
        if (st.perspective && st.perspective !== 'none') st.perspective = 'none';
        if (st.transformStyle && st.transformStyle !== 'flat') st.transformStyle = 'flat';
        if (st.transform && /(?:perspective|rotate[XYZ]|rotate3d|skew)/i.test(st.transform)) {
          st.transform = flattenTransformStr(st.transform);
        }
        if (st.filter && /blur\\s*\\(/i.test(st.filter)) {
          st.filter = stripNonBackdropBlur(st.filter);
        }
        if (nearEnd) {
          var cls = String(el.className || '');
          var tag = (el.tagName || '').toLowerCase();
          var isPrimary = (
            tag === 'main' || tag === 'section' || tag === 'article' ||
            /(?:^|\\s)(?:cv5-stage|stage|scene|doc-card|card|cv5-editorial-card|cv6-depth-card|content|wrapper|panel|callout-card|info-card|layout-grid|main-layout)(?:\\s|$)/i.test(cls) ||
            el.id === 'stage' || el.id === 'scene'
          );
          if (isPrimary) {
            var op = parseFloat(st.opacity);
            if (!isNaN(op) && op < 0.92) {
              st.opacity = '1';
            }
          }
        }
      }
    } catch (_e) {}
  }
  function wrapSetTime() {
    if (typeof window.setTime !== 'function' || window.setTime.__v498Wrapped) return;
    var orig = window.setTime;
    var wrapped = function(t, duration) {
      var res = orig.apply(this, arguments);
      enforceV498FlatAndAlive(Number(t) || 0, Number(duration) || 0);
      return res;
    };
    wrapped.__v498Wrapped = true;
    window.setTime = wrapped;
  }
  wrapSetTime();
  enforceOpeningBgPhotoVisible(0);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function(){ wrapSetTime(); enforceOpeningBgPhotoVisible(0); });
  }
  window.addEventListener('load', function(){ wrapSetTime(); enforceOpeningBgPhotoVisible(0); });
})();
</script>`;

function isProtectedBrandHtml(htmlText: string, templateName = ''): boolean {
  const base = String(templateName || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.trim()
    .toLowerCase();
  if (base && PROTECTED_BRAND_TEMPLATE_NAMES.has(base)) {
    return true;
  }
  return PROTECTED_BRAND_HTML_PATTERNS.some((re) => re.test(htmlText));
}

export function buildMotionThemeOverrideStyle(
  themeId?: MotionThemeId | string | null
): string {
  const pal = resolveMotionTheme(themeId);
  const accentRgb = hexToRgbCsv(pal.accent);
  const glowRgb = hexToRgbCsv(pal.glow);
  const bgRgb = hexToRgbCsv(pal.bg);
  const surfaceRgb = hexToRgbCsv(pal.surface);
  return [
    `<style id="cinema-theme-override" data-motion-theme="1" data-theme-id="${pal.id}">`,
    ':root {',
    `  --theme-bg: ${pal.bg};`,
    `  --theme-surface: ${pal.surface};`,
    `  --theme-accent: ${pal.accent};`,
    `  --theme-accent-2: ${pal.accent2};`,
    `  --theme-paper: ${pal.paper};`,
    `  --theme-ink: ${pal.ink};`,
    `  --theme-muted: ${pal.muted};`,
    `  --theme-glow: ${pal.glow};`,
    `  --theme-accent-rgb: ${accentRgb};`,
    `  --theme-glow-rgb: ${glowRgb};`,
    `  --theme-bg-rgb: ${bgRgb};`,
    `  --theme-surface-rgb: ${surfaceRgb};`,
    `  --cv5-bg-obsidian: ${pal.bg};`,
    `  --cv5-bg-slate: ${pal.surface};`,
    `  --cv5-bg-parchment: ${pal.paper};`,
    `  --cv5-accent: ${pal.accent};`,
    `  --cv5-accent-bright: ${pal.accent2};`,
    `  --cv5-ink-primary: ${pal.ink};`,
    `  --cv5-ink-muted: ${pal.muted};`,
    '}',
    '/* Motion Engine v6.1 + v4.9.8 Flat 2D Sharpness & 4-Edge Broadcast Safe-Box Shield */',
    '*, *::before, *::after { box-sizing: border-box; }',
    ':root {',
    '  --safe-pad-top: 52px;',
    '  --safe-pad-bottom: 52px;',
    '  --safe-pad-x: 64px;',
    '}',
    'html, body {',
    '  width: 1920px;',
    '  height: 1080px;',
    '  max-width: 1920px;',
    '  max-height: 1080px;',
    '  overflow: hidden !important;',
    '  box-sizing: border-box !important;',
    '}',
    'body > *:not(style):not(script):not(canvas):not(svg):not([class*="bg"]):not([class*="backdrop"]):not([class*="vignette"]):not([class*="grain"]):not([class*="light"]) {',
    '  max-width: 100vw;',
    '  max-height: 100vh;',
    '  box-sizing: border-box;',
    '}',
    '.stage, .cv5-stage, .cv6-3d-stage, #stage, .scene, main, section, [class*="grid"], [class*="panel"], [class*="card"], [class*="col"] {',
    '  min-width: 0;',
    '  max-width: 100%;',
    '  box-sizing: border-box;',
    '  overflow-wrap: break-word;',
    '  word-wrap: break-word;',
    '}',
    '.stage, .cv5-stage, .cv6-3d-stage, #stage, .scene {',
    '  overflow: hidden !important;',
    '  max-width: 1920px;',
    '  max-height: 1080px;',
    '  perspective: none !important;',
    '  transform-style: flat !important;',
    '}',
    '/* 4-Edge Broadcast Safe-Box padding for primary foreground layout wrappers */',
    '.cv5-safe-box, .safe-frame, .layout-grid, .content-grid, .main-layout, .editorial-shell {',
    '  padding-top: max(52px, env(safe-area-inset-top, 52px));',
    '  padding-bottom: max(52px, env(safe-area-inset-bottom, 52px));',
    '  padding-left: max(64px, env(safe-area-inset-left, 64px));',
    '  padding-right: max(64px, env(safe-area-inset-right, 64px));',
    '}',
    '[class*="panel"] > *, [class*="card"] > *, [class*="col"] > * {',
    '  min-width: 0;',
    '  max-width: 100%;',
    '  overflow-wrap: break-word;',
    '}',
    '[class*="right-panel"], [class*="panel-right"], [class*="side-panel"], [class*="sidebar"] {',
    '  max-width: calc(100vw - 128px);',
    '  padding-right: 28px;',
    '}',
    '.cv5-editorial-card, .cv6-depth-card, .card, .callout-card, .info-card, aside {',
    '  box-sizing: border-box;',
    '  min-width: 0;',
    '  max-width: calc(100vw - 128px);',
    '  max-height: calc(100vh - 104px);',
    '  overflow-wrap: break-word;',
    '  word-wrap: break-word;',
    '}',
    '/* Horizontal timeline / scale / badge row collision shield */',
    '[class*="timeline"] [class*="label"], [class*="scale"] [class*="label"], [class*="axis"] > *, [class*="ticks"] > *, [class*="era-row"] > * {',
    '  box-sizing: border-box;',
    '  padding-left: 6px;',
    '  padding-right: 6px;',
    '}',
    '[class*="timeline-labels"], [class*="scale-labels"], [class*="axis-labels"], [class*="tick-row"], [class*="meta-row"], [class*="badge-row"] {',
    '  column-gap: max(12px, 0.8vw);',
    '  row-gap: 6px;',
    '}',
    '.cv5-rack-fg, .cv5-rack-bg { filter: none !important; }',
    '</style>',
  ].join('\n');
}

function clampExcessive3dTiltAndScale(htmlText: string): string {
  const lines = htmlText.split(/(\r?\n)/);
  const pureLines: string[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    pureLines.push(lines[i] ?? '');
  }

  for (let idx = 0; idx < pureLines.length; idx++) {
    const line = pureLines[idx];
    const has3d = /perspective|preserve-3d|rotate(?:[XYZ]|3d)\s*\(|skew(?:[XY])?\s*\(/i.test(line);
    const hasScale = /\bscale(?:3d|X|Y)?\s*\(/i.test(line);
    if (!has3d && !hasScale) continue;

    let updated = line;
    if (has3d) {
      updated = updated
        .replace(/(\bperspective\s*:\s*)(?!none\b)([^;}\n]+)/gi, '$1none')
        .replace(/(\btransform-style\s*:\s*)preserve-3d\b/gi, '$1flat')
        .replace(
          /\bperspective\(\s*(?:\$\{[^}]*\}|['"]\s*\+[^;\n]*?\+\s*['"]|[^()]+)\s*\)\s*/gi,
          ''
        )
        .replace(
          /\b(rotate(?:X|Y|Z))\(\s*(?:\$\{[^}]*\}[^()]*|['"]\s*\+[^;\n]*?\+\s*['"][^()]*|[^()]+)\s*\)/gi,
          '$1(0deg)'
        )
        .replace(/\brotate3d\(\s*(?:\$\{[^}]*\}[^()]*|[^()]+)\s*\)/gi, 'rotate3d(0, 0, 1, 0deg)')
        .replace(
          /\b(skew(?:X|Y)?)\(\s*(?:\$\{[^}]*\}[^()]*|['"]\s*\+[^;\n]*?\+\s*['"][^()]*|[^()]+)\s*\)/gi,
          '$1(0deg)'
        );
    }

    if (hasScale) {
      const rawCtx = `${pureLines[idx - 2] || ''} ${pureLines[idx - 1] || ''} ${line}`;
      const lastClose = rawCtx.lastIndexOf('}', Math.max(0, rawCtx.length - line.length));
      const ctx = lastClose >= 0 ? rawCtx.slice(lastClose + 1) : rawCtx;
      if (
        !(
          AMBIENT_BLUR_EXEMPT_RE.test(ctx) ||
          /backdrop|photo-bg|bg-layer|bg-img|bg-media|bg-wrap|background-(?:layer|img|wrap|photo)|canvas|grain|vignette|ken-burns|parallax-bg/i.test(
            ctx
          )
        )
      ) {
        updated = updated.replace(
          /(\bscale(?:3d|X|Y)?\s*\(\s*)(\d+(?:\.\d+)?)(\s*(?:,\s*\d+(?:\.\d+)?)*\s*\))/gi,
          (full, pre: string, numStr: string, suf: string) => {
            const val = Number.parseFloat(numStr);
            return Number.isFinite(val) && val > 1.045 ? `${pre}1.04${suf}` : full;
          }
        );
      }
    }

    lines[idx * 2] = updated;
  }

  return lines.join('');
}

function sharpenHeavyEntranceBlur(htmlText: string): string {
  const lines = htmlText.split(/(\r?\n)/);
  const pureLines: string[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    pureLines.push(lines[i] ?? '');
  }

  for (let idx = 0; idx < pureLines.length; idx++) {
    const line = pureLines[idx];
    if (!/blur\s*\(|data-rack-max-blur/i.test(line)) continue;

    // Strictly preserve glassmorphism backdrop-filter / -webkit-backdrop-filter / style.backdropFilter
    if (
      /(?:backdrop-filter|backdropFilter)\b/i.test(line) &&
      !/(?<!backdrop-)\bfilter\s*[:=]/i.test(line)
    ) {
      continue;
    }

    let updated = line.replace(
      /((?<!backdrop-)filter\s*[:=][^;\n]*?\bblur\(\s*)(\d+(?:\.\d+)?)(\s*px\s*\))/gi,
      (full, prefix: string, numStr: string, suffix: string) => {
        const px = Number.parseFloat(numStr);
        return Number.isFinite(px) && px > 0 ? `${prefix}0${suffix}` : full;
      }
    );

    if (!/(?:backdrop-filter|backdropFilter)\b/i.test(updated)) {
      updated = updated.replace(
        /(\bblur\(\s*)(\d+(?:\.\d+)?)(\s*px\s*\))/gi,
        (full, prefix: string, numStr: string, suffix: string) => {
          const px = Number.parseFloat(numStr);
          return Number.isFinite(px) && px > 0 ? `${prefix}0${suffix}` : full;
        }
      );
      updated = updated.replace(/blur\(\s*\$\{[^}]+\}\s*px\s*\)/gi, 'blur(0px)');
      updated = updated.replace(
        /blur\(\s*['"]\s*\+[^;\n]*?\+\s*['"]\s*px\s*\)/gi,
        'blur(0px)'
      );
    }

    if (/data-rack-max-blur\s*=/i.test(updated)) {
      updated = updated.replace(
        /(data-rack-max-blur\s*=\s*["'])(\d+(?:\.\d+)?)(["'])/gi,
        (full, pre: string, numStr: string, suf: string) => {
          const px = Number.parseFloat(numStr);
          return Number.isFinite(px) && px > 0 ? `${pre}0${suf}` : full;
        }
      );
    }

    lines[idx * 2] = updated;
  }

  return lines.join('');
}

const BG_PHOTO_SELECTOR_RE =
  /(?:#sceneBgImg|#bgImg|#bgPhoto|\.bg-photo|\.bg-img|\.bg-image|\.scene-bg-img|\.photo-bg|\.cv5-photo-backdrop|\[id\*=['"]?bgImg['"]?\])/i;
const BG_IMG_ATTR_RE =
  /(?:\bid\s*=\s*["'][^"']*(?:sceneBgImg|bgImg|bg[-_]?img|bg[-_]?photo|scene[-_]?bg)[^"']*["']|\bclass\s*=\s*["'][^"']*\b(?:bg-photo|bg-img|bg-image|scene-bg-img|photo-bg|cv5-photo-backdrop)\b[^"']*["'])/i;

/**
 * v5.0.6 Opening Frame-0 Background Photo Shield (1:1 mirror of `motion_themes.py`):
 * Prevents `#sceneBgImg`, `.bg-photo`, `.bg-img`, etc. from starting hidden at `opacity: 0`
 * (or `< 0.75`) in CSS or inline styles so frame 0 / chapter_pause never opens blank dark-brown.
 */
function ensureOpeningBgPhotoVisible(htmlText: string): string {
  if (!htmlText || typeof htmlText !== 'string') return htmlText;
  const bumpOpacity = (full: string, pre: string, numStr: string, suf: string) => {
    const val = Number.parseFloat(numStr);
    return Number.isFinite(val) && val < 0.75 ? `${pre}0.88${suf}` : full;
  };

  let out = htmlText.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_m, openTag: string, body: string, closeTag: string) => {
      const fixedBody = body.replace(
        /([^{}@/][^{}]*)\{([^{}]+)\}/g,
        (ruleFull, selector: string, decls: string) => {
          if (!BG_PHOTO_SELECTOR_RE.test(selector)) return ruleFull;
          if (!/\bopacity\s*:\s*[0-9]*\.?[0-9]+/i.test(decls)) return ruleFull;
          const fixedDecls = decls.replace(
            /(\bopacity\s*:\s*)([0-9]*\.?[0-9]+)(\s*(?:!important)?)/gi,
            bumpOpacity
          );
          return `${selector}{${fixedDecls}}`;
        }
      );
      return `${openTag}${fixedBody}${closeTag}`;
    }
  );

  out = out.replace(/<img\b[^>]*>/gi, (tag: string) => {
    if (!BG_IMG_ATTR_RE.test(tag)) return tag;
    if (!/\bstyle\s*=/i.test(tag)) return tag;
    return tag.replace(
      /(\bstyle\s*=\s*["'])([^"']*)(["'])/gi,
      (_sm, pre: string, styleBody: string, suf: string) =>
        `${pre}${styleBody.replace(/(\bopacity\s*:\s*)([0-9]*\.?[0-9]+)(\s*(?:!important)?)/gi, bumpOpacity)}${suf}`
    );
  });

  return out;
}

function preventEarlyFadeoutExit(htmlText: string): string {
  const cleaned = htmlText.replace(EXISTING_V498_HOLD_SCRIPT_RE, '\n');
  const bodyCloseMatch = /<\/body\s*>/i.exec(cleaned);
  if (bodyCloseMatch) {
    const idx = bodyCloseMatch.index;
    const before = cleaned.slice(0, idx).replace(/[ \t\r\n]+$/, '');
    const after = cleaned.slice(idx);
    return `${before}\n${V498_FLAT_HOLD_SCRIPT}\n${after}`;
  }
  return `${cleaned.replace(/[ \t\r\n]+$/, '')}\n${V498_FLAT_HOLD_SCRIPT}`;
}

/**
 * Belgesel Stüdyosu v4.9.8 + v5.2.4 — 0-LLM deterministic, strictly idempotent
 * Broadcast Theme + Flat 2D (0deg) + 0px Sharpness + Anti-Dead-Frame converter
 * for custom_html scenes (mirrors `motion-engine/motion_themes.py` 1:1).
 */
export function rethemeAndSharpenCustomHtml(
  htmlText: string,
  themeId?: MotionThemeId | string | null,
  templateName = '',
  culturalMotif?: CulturalMotifId | string | null
): string {
  if (!htmlText || typeof htmlText !== 'string') return htmlText;
  if (isProtectedBrandHtml(htmlText, templateName)) return htmlText;

  const pal = resolveMotionTheme(themeId);
  const targetId = pal.id;
  const resolvedMotifId = resolveCulturalMotif(culturalMotif).id;
  const accentRgb = hexToRgbCsv(pal.accent);
  const glowRgb = hexToRgbCsv(pal.glow);
  const bgRgb = hexToRgbCsv(pal.bg);
  const surfaceRgb = hexToRgbCsv(pal.surface);

  // v5.2.4: Detect if this exact theme override was already baked in so we don't re-run
  // iterative algorithmic RGB remapping and cause an infinite Auto-Heal rewrite loop!
  const escapedTargetId = targetId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const alreadyHasSameTheme = new RegExp(
    `<style\\b[^>]*id=["']cinema-theme-override["'][^>]*data-theme-id=["']${escapedTargetId}["']`,
    'i'
  ).test(htmlText);

  let out = htmlText
    .replace(/\r\n/g, '\n')
    .replace(EXISTING_THEME_STYLE_RE, '\n')
    .replace(EXISTING_V498_HOLD_SCRIPT_RE, '\n')
    .replace(EXISTING_CULTURAL_MOTIF_RE, '\n');

  const hexMap = new Map<string, string>();
  const rgbMap = new Map<string, string>();

  if (targetId !== DEFAULT_MOTION_THEME_ID) {
    for (const h of LEGACY_GOLD_ACCENT_HEXES) hexMap.set(h.toLowerCase(), pal.accent);
    for (const h of LEGACY_GOLD_ACCENT2_HEXES) hexMap.set(h.toLowerCase(), pal.accent2);
    for (const h of LEGACY_DARK_BG_HEXES) hexMap.set(h.toLowerCase(), pal.bg);
    for (const h of LEGACY_DARK_SURFACE_HEXES) hexMap.set(h.toLowerCase(), pal.surface);

    for (const k of LEGACY_GOLD_ACCENT_RGB_KEYS) rgbMap.set(k, accentRgb);
    for (const k of LEGACY_GOLD_GLOW_RGB_KEYS) rgbMap.set(k, glowRgb);
    for (const k of LEGACY_DARK_BG_RGB_KEYS) rgbMap.set(k, bgRgb);
    for (const k of LEGACY_DARK_SURFACE_RGB_KEYS) rgbMap.set(k, surfaceRgb);
  }

  for (const otherId of MOTION_THEME_IDS) {
    if (otherId === targetId) continue;
    const otherPal = MOTION_THEMES[otherId];
    hexMap.set(otherPal.accent.toLowerCase(), pal.accent);
    hexMap.set(otherPal.accent2.toLowerCase(), pal.accent2);
    hexMap.set(otherPal.glow.toLowerCase(), pal.glow);
    hexMap.set(otherPal.bg.toLowerCase(), pal.bg);
    hexMap.set(otherPal.surface.toLowerCase(), pal.surface);
    hexMap.set(otherPal.paper.toLowerCase(), pal.paper);

    const toKey = (hex: string) => hexToRgbTuple(hex).join(',');
    rgbMap.set(toKey(otherPal.accent), accentRgb);
    rgbMap.set(toKey(otherPal.accent2), glowRgb);
    rgbMap.set(toKey(otherPal.glow), glowRgb);
    rgbMap.set(toKey(otherPal.bg), bgRgb);
    rgbMap.set(toKey(otherPal.surface), surfaceRgb);
  }

  if (!alreadyHasSameTheme && (hexMap.size > 0 || targetId !== DEFAULT_MOTION_THEME_ID)) {
    out = out.replace(
      /(?<=[:\s,(\['"=])#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/g,
      (rawHex: string, digits: string) => {
        const normFull = (
          digits.length === 3
            ? `#${digits
                .split('')
                .map((c) => c + c)
                .join('')}`
            : `#${digits}`
        ).toLowerCase();
        const exact = hexMap.get(normFull);
        if (exact) return exact;
        if (targetId === DEFAULT_MOTION_THEME_ID) return rawHex;
        const [r, g, b] = hexToRgbTuple(normFull);
        const algo = algorithmicRemapRgb(r, g, b, pal);
        return algo ? rgbTupleToHex(algo) : rawHex;
      }
    );

    if (hexMap.size > 0) {
      const escapedKeys = Array.from(hexMap.keys()).map((k) =>
        k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      );
      const hexRe = new RegExp(`(?<![0-9a-fA-F])(${escapedKeys.join('|')})(?![0-9a-fA-F])`, 'gi');
      out = out.replace(hexRe, (match) => hexMap.get(match.toLowerCase()) ?? match);
    }
  }

  if (!alreadyHasSameTheme && (rgbMap.size > 0 || targetId !== DEFAULT_MOTION_THEME_ID)) {
    out = out.replace(
      /(rgba?)\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(\s*,\s*[^)]+)?\)/gi,
      (full, fnName: string, rStr: string, gStr: string, bStr: string, alpha?: string) => {
        const r = Number.parseInt(rStr, 10);
        const g = Number.parseInt(gStr, 10);
        const b = Number.parseInt(bStr, 10);
        const key = `${r},${g},${b}`;
        const mapped = rgbMap.get(key);
        if (mapped) {
          return `${fnName}(${mapped}${alpha || ''})`;
        }
        if (targetId === DEFAULT_MOTION_THEME_ID) return full;
        const algo = algorithmicRemapRgb(r, g, b, pal);
        if (!algo) return full;
        return `${fnName}(${algo[0]}, ${algo[1]}, ${algo[2]}${alpha || ''})`;
      }
    );
  }

  out = sharpenHeavyEntranceBlur(out);
  out = clampExcessive3dTiltAndScale(out);
  out = ensureOpeningBgPhotoVisible(out);
  out = preventEarlyFadeoutExit(out);

  const overrideStyle = buildMotionThemeOverrideStyle(targetId);
  const headCloseMatch = /<\/head\s*>/i.exec(out);
  if (headCloseMatch) {
    const idx = headCloseMatch.index;
    const before = out.slice(0, idx).replace(/[ \t\r\n]+$/, '');
    out = `${before}\n${overrideStyle}\n${out.slice(idx)}`;
  } else {
    const bodyOpenMatch = /<body\b[^>]*>/i.exec(out);
    if (bodyOpenMatch) {
      const idx = bodyOpenMatch.index;
      const before = out.slice(0, idx).replace(/[ \t\r\n]+$/, '');
      out = `${before}\n${overrideStyle}\n${out.slice(idx)}`;
    } else {
      out = `${overrideStyle}\n${out.replace(/^[ \t\r\n]+/, '')}`;
    }
  }

  // v5.0.1 + v5.2.4: Inject idempotent architectural cultural motif overlay (classic => none; brand_intro/brand_outro exempt)
  const motifHtml = buildCulturalMotifOverlayHtml(resolvedMotifId, targetId);
  if (motifHtml) {
    const bodyOpenMatch = /<body\b[^>]*>/i.exec(out);
    if (bodyOpenMatch) {
      const insertAt = bodyOpenMatch.index + bodyOpenMatch[0].length;
      const after = out.slice(insertAt).replace(/^[ \t\r\n]+/, '');
      out = `${out.slice(0, insertAt)}\n${motifHtml}\n${after}`;
    } else {
      out = `${motifHtml}\n${out.replace(/^[ \t\r\n]+/, '')}`;
    }
  }

  return out;
}


