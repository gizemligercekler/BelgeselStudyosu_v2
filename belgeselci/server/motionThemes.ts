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
  /<style\b[^>]*(?:id=["']cinema-theme-override["']|data-motion-theme=["']1["'])[^>]*>[\s\S]*?<\/style>\s*/gi;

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
    '/* Motion Engine v6.1 + v4.9.6 4-Edge Broadcast Safe-Box & Label Spacing Shield */',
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
    '.stage, .cv5-stage, #stage, .scene, main, section, [class*="grid"], [class*="panel"], [class*="card"], [class*="col"] {',
    '  min-width: 0;',
    '  max-width: 100%;',
    '  box-sizing: border-box;',
    '  overflow-wrap: break-word;',
    '  word-wrap: break-word;',
    '}',
    '.stage, .cv5-stage, #stage, .scene {',
    '  overflow: hidden !important;',
    '  max-width: 1920px;',
    '  max-height: 1080px;',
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
    '.cv5-rack-fg { filter: none !important; }',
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
    if (!/scale|rotate[XY]/i.test(line)) continue;
    const rawCtx = `${pureLines[idx - 2] || ''} ${pureLines[idx - 1] || ''} ${line}`;
    const lastClose = rawCtx.lastIndexOf('}', Math.max(0, rawCtx.length - line.length));
    const ctx = lastClose >= 0 ? rawCtx.slice(lastClose + 1) : rawCtx;
    if (
      AMBIENT_BLUR_EXEMPT_RE.test(ctx) ||
      /backdrop|photo-bg|bg-layer|bg-img|bg-media|bg-wrap|background-(?:layer|img|wrap|photo)|canvas|grain|vignette|ken-burns|parallax-bg/i.test(ctx)
    ) {
      continue;
    }

    let updated = line.replace(
      /(\bscale(?:3d|X|Y)?\s*\(\s*)(\d+(?:\.\d+)?)(\s*(?:,\s*\d+(?:\.\d+)?)*\s*\))/gi,
      (full, pre: string, numStr: string, suf: string) => {
        const val = Number.parseFloat(numStr);
        return Number.isFinite(val) && val > 1.045 ? `${pre}1.04${suf}` : full;
      }
    );

    updated = updated.replace(
      /(\brotate(?:X|Y)\s*\(\s*)(-?\d+(?:\.\d+)?)(\s*deg\s*\))/gi,
      (full, pre: string, numStr: string, suf: string) => {
        const deg = Number.parseFloat(numStr);
        if (!Number.isFinite(deg) || Math.abs(deg) <= 6.0) return full;
        const clamped = deg > 0 ? 6 : -6;
        return `${pre}${clamped}${suf}`;
      }
    );

    lines[idx * 2] = updated;
  }

  return lines.join('');
}

function sharpenHeavyEntranceBlur(htmlText: string): string {
  const lines = htmlText.split(/(\r?\n)/);
  // lines contains alternating [lineText, lineBreak, lineText, ...]
  const pureLines: string[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    pureLines.push(lines[i] ?? '');
  }

  for (let idx = 0; idx < pureLines.length; idx++) {
    const line = pureLines[idx];
    if (!/blur\s*\(|data-rack-max-blur/i.test(line)) continue;
    const prevCtx = `${pureLines[idx - 2] || ''} ${pureLines[idx - 1] || ''} ${line}`;
    if (AMBIENT_BLUR_EXEMPT_RE.test(prevCtx)) continue;

    let updated = line.replace(
      /((?<!backdrop-)filter\s*[:=][^;\n]*?\bblur\(\s*)(\d+(?:\.\d+)?)(\s*px\s*\))/gi,
      (full, prefix: string, numStr: string, suffix: string) => {
        const px = Number.parseFloat(numStr);
        return Number.isFinite(px) && px > 4 ? `${prefix}0${suffix}` : full;
      }
    );

    updated = updated.replace(
      /blur\(\s*\$\{[^}]*?\*\s*(\d+(?:\.\d+)?)[^}]*\}\s*px\s*\)/gi,
      (full, numStr: string) => {
        const px = Number.parseFloat(numStr);
        return Number.isFinite(px) && px > 4 ? 'blur(0px)' : full;
      }
    );

    updated = updated.replace(
      /blur\(\s*['"]\s*\+[^+;\n]*?\*\s*(\d+(?:\.\d+)?)[^;\n]*?\+\s*['"]\s*px\s*\)/gi,
      (full, numStr: string) => {
        const px = Number.parseFloat(numStr);
        return Number.isFinite(px) && px > 4 ? 'blur(0px)' : full;
      }
    );

    if (/data-rack-focus\s*=\s*["']fg["']/i.test(updated)) {
      updated = updated.replace(
        /(data-rack-max-blur\s*=\s*["'])(\d+(?:\.\d+)?)(["'])/gi,
        (full, pre: string, numStr: string, suf: string) => {
          const px = Number.parseFloat(numStr);
          return Number.isFinite(px) && px > 4 ? `${pre}0${suf}` : full;
        }
      );
    }

    lines[idx * 2] = updated;
  }

  return lines.join('');
}

/**
 * Belgesel Stüdyosu v4.9.3 — 0-LLM deterministic Broadcast Theme + 0px Sharp-Opening converter
 * for custom_html scenes (mirrors `motion-engine/motion_themes.py:retheme_and_sharpen_custom_html` 1:1).
 */
export function rethemeAndSharpenCustomHtml(
  htmlText: string,
  themeId?: MotionThemeId | string | null,
  templateName = ''
): string {
  if (!htmlText || typeof htmlText !== 'string') return htmlText;
  if (isProtectedBrandHtml(htmlText, templateName)) return htmlText;

  const pal = resolveMotionTheme(themeId);
  const targetId = pal.id;
  const accentRgb = hexToRgbCsv(pal.accent);
  const glowRgb = hexToRgbCsv(pal.glow);
  const bgRgb = hexToRgbCsv(pal.bg);
  const surfaceRgb = hexToRgbCsv(pal.surface);

  let out = htmlText.replace(EXISTING_THEME_STYLE_RE, '');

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

  if (hexMap.size > 0 || targetId !== DEFAULT_MOTION_THEME_ID) {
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

  if (rgbMap.size > 0 || targetId !== DEFAULT_MOTION_THEME_ID) {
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

  const overrideStyle = buildMotionThemeOverrideStyle(targetId);
  const headCloseMatch = /<\/head\s*>/i.exec(out);
  if (headCloseMatch) {
    const idx = headCloseMatch.index;
    out = `${out.slice(0, idx)}\n${overrideStyle}\n${out.slice(idx)}`;
  } else {
    const bodyOpenMatch = /<body\b[^>]*>/i.exec(out);
    if (bodyOpenMatch) {
      const idx = bodyOpenMatch.index;
      out = `${out.slice(0, idx)}\n${overrideStyle}\n${out.slice(idx)}`;
    } else {
      out = `${overrideStyle}\n${out}`;
    }
  }

  return out;
}

