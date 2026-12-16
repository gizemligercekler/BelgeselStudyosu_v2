"""
Belgesel Stüdyosu v4.9.2 — Motion Engine v6.1 Broadcast Theme Palettes (Python Mirror).

Mirrors `belgeselci/server/motionThemes.ts` 1:1 with identical theme IDs, hex palettes,
0-LLM `suggest_motion_theme_for_project`, and CSS `:root` injector helper.
"""

from __future__ import annotations

import re
from typing import Any

DEFAULT_MOTION_THEME_ID = "gold_obsidian"
DEFAULT_CULTURAL_MOTIF_ID = "classic"

CULTURAL_MOTIF_IDS: tuple[str, ...] = (
    "classic",
    "mesopotamian",
    "islamic_arabesque",
    "levant_hebraic",
)

CULTURAL_MOTIFS: dict[str, dict[str, str]] = {
    "classic": {
        "id": "classic",
        "nameTr": "Klasik Editoryal",
        "shortLabelTr": "Klasik",
        "hintTr": "Sade düz çizgi, 0 motif katmanı",
    },
    "mesopotamian": {
        "id": "mesopotamian",
        "nameTr": "Mezopotamya / Sümer",
        "shortLabelTr": "Mezopotamya",
        "hintTr": "1px ziggurat köşeler + 8-yapraklı İştar rozeti + çivi yazısı ritmi",
    },
    "islamic_arabesque": {
        "id": "islamic_arabesque",
        "nameTr": "İslami / Arap Geometrisi",
        "shortLabelTr": "İslami Geometri",
        "hintTr": "8-köşeli Selçuklu yıldız düğümü + ince geometrik köşe süsleri",
    },
    "levant_hebraic": {
        "id": "levant_hebraic",
        "nameTr": "Antik Levant / İbrani",
        "shortLabelTr": "Antik Levant",
        "hintTr": "Antik taş/parşömen köşe kilitleri + zeytin dalı / nar çizgisel ayırıcıları",
    },
}

MOTION_THEMES: dict[str, dict[str, str]] = {
    "gold_obsidian": {
        "id": "gold_obsidian",
        "nameTr": "Antik Altın & Obsidyen",
        "domainHintTr": "Mezopotamya, Sümer, Arkeoloji, Klasik Tarih",
        "bg": "#080B11",
        "surface": "#121824",
        "accent": "#D9A043",
        "accent2": "#F5CD78",
        "paper": "#1A1510",
        "ink": "#F4EEE1",
        "muted": "#9E9484",
        "glow": "#E8B85C",
    },
    "terracotta_sand": {
        "id": "terracotta_sand",
        "nameTr": "Kızıl Terracotta & Kumtaşı",
        "domainHintTr": "Kenan, Fenike, Kartaca, Antik Akdeniz, Mitoloji",
        "bg": "#120B09",
        "surface": "#211511",
        "accent": "#C95D3A",
        "accent2": "#E9A678",
        "paper": "#261A14",
        "ink": "#F6ECE2",
        "muted": "#B29A8C",
        "glow": "#E07A52",
    },
    "slate_silver": {
        "id": "slate_silver",
        "nameTr": "Soğuk Arduvaz & Gümüş",
        "domainHintTr": "Siyaset, Haber, Modern Arşiv, Komplo, Biyografi",
        "bg": "#0A0F16",
        "surface": "#151E2B",
        "accent": "#8FA8C8",
        "accent2": "#C8D8EC",
        "paper": "#1A222E",
        "ink": "#EEF3F9",
        "muted": "#8E9CAE",
        "glow": "#A9C2E0",
    },
    "emerald_papyrus": {
        "id": "emerald_papyrus",
        "nameTr": "Zümrüt & Papirüs",
        "domainHintTr": "Bilim, Doğa Tarihi, Tıp, Coğrafya, Keşif",
        "bg": "#081210",
        "surface": "#11221E",
        "accent": "#2E9E7A",
        "accent2": "#7AD4B4",
        "paper": "#1B231D",
        "ink": "#EEF5F0",
        "muted": "#8FA89D",
        "glow": "#49BA94",
    },
    "royal_copper": {
        "id": "royal_copper",
        "nameTr": "Kraliyet Laciverti & Bakır",
        "domainHintTr": "Dinler Tarihi, Yazmalar, Filoloji, Klasik Romanlar",
        "bg": "#0A0E1B",
        "surface": "#141B30",
        "accent": "#C87643",
        "accent2": "#E8A87C",
        "paper": "#1C1924",
        "ink": "#F4EFE6",
        "muted": "#9A98AC",
        "glow": "#DC8D59",
    },
}


def _fold_tr_ascii(text: str) -> str:
    s = str(text or "").replace("\u0130", "i").replace("I", "i").lower()
    s = (
        s.replace("ı", "i")
        .replace("ğ", "g")
        .replace("ü", "u")
        .replace("ş", "s")
        .replace("ö", "o")
        .replace("ç", "c")
        .replace("â", "a")
        .replace("î", "i")
        .replace("û", "u")
    )
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


_THEME_RULES: tuple[tuple[str, tuple[str, ...], tuple[str, ...]], ...] = (
    (
        "terracotta_sand",
        (
            r"\bbaal\b", r"\bkenan\w*", r"\bcanaan\w*", r"\bfenike\w*", r"\bphoenic\w*",
            r"\bkartaca\w*", r"\bcarthag\w*", r"\bugarit\w*", r"\bmitoloji\w*",
            r"\bmytholog\w*", r"\bakdeniz\b", r"\bmediterranean\b",
        ),
        (
            r"\blevant\w*", r"\bpanteon\w*", r"\bpantheon\w*", r"\btroya\w*",
            r"\bminoa\w*", r"\bmiken\w*", r"\betrusk\w*", r"\bpompeii\b",
            r"\broma\b", r"\byunan\w*", r"\bsparta\w*", r"\batina\b",
            r"\bhitit\w*", r"\bhittit\w*", r"\bputperest\w*", r"\btanrica\w*",
        ),
    ),
    (
        "royal_copper",
        (
            r"\bdinler\s+tarihi\b", r"\bel\s+yazma\w*", r"\byazmalar?\b",
            r"\bmanuscript\w*", r"\bfiloloji\w*", r"\bphilolog\w*",
            r"\bklasik\s+roman\w*", r"\bteoloji\w*", r"\btheolog\w*",
            r"\bkodeks\w*", r"\bcodex\b",
        ),
        (
            r"\bparsomen\w*", r"\bparchment\w*", r"\bedebiyat\w*", r"\broman\w*",
            r"\bincil\w*", r"\btevrat\w*", r"\bkuran\w*", r"\bkutsal\s+kitap\w*",
            r"\bmezhep\w*", r"\btasavvuf\w*", r"\bkilise\s+tarihi\b",
            r"\bmanastir\w*", r"\bhadis\w*", r"\btefsir\w*", r"\bfelsefe\w*",
        ),
    ),
    (
        "emerald_papyrus",
        (
            r"\bbilim\w*", r"\bscien\w*", r"\bdoga\s+tarihi\b", r"\bnatural\s+history\b",
            r"\btip\s+tarihi\b", r"\bmedicin\w*", r"\bcografya\w*", r"\bgeograph\w*",
            r"\bbiyoloji\w*", r"\bgenetik\w*", r"\bevrim\w*", r"\bastronomi\w*",
        ),
        (
            r"\bkesif\w*", r"\bdiscover\w*", r"\bdna\b", r"\bdoga\b", r"\bnature\b",
            r"\btip\b", r"\bekoloji\w*", r"\biklim\w*", r"\bclimate\b",
            r"\buzay\w*", r"\bspace\b", r"\bfizik\w*", r"\bkimya\w*",
            r"\bbotanik\w*", r"\bjeoloji\w*", r"\bokyanus\w*", r"\bamazon\b",
        ),
    ),
    (
        "slate_silver",
        (
            r"\bsiyaset\w*", r"\bpolitic\w*", r"\bhaber\w*", r"\bnews\b",
            r"\bmodern\s+arsiv\w*", r"\bkomplo\w*", r"\bconspirac\w*",
            r"\bbiyografi\w*", r"\bbiograph\w*", r"\bistihbarat\w*",
            r"\bsoguk\s+savas\w*",
        ),
        (
            r"\barsiv\w*", r"\bekonomi\w*", r"\bfinans\w*", r"\bdarbe\w*",
            r"\bsecim\w*", r"\bdiplomasi\w*", r"\bhukuk\w*", r"\bmahkeme\w*",
            r"\bskandal\w*", r"\bdosya\w*", r"\bkriz\w*", r"\bdevlet\b",
            r"\bbaskan\w*", r"\bgunumuz\b", r"\bmodern\b",
        ),
    ),
    (
        "gold_obsidian",
        (
            r"\bsumer\w*", r"\bmezopotamya\w*", r"\bmesopotam\w*",
            r"\bgobeklitepe\w*", r"\bkarahantepe\w*", r"\barkeoloji\w*",
            r"\barchaeolog\w*", r"\bneolitik\w*", r"\bklasik\s+tarih\b",
        ),
        (
            r"\bbabil\w*", r"\bbabylon\w*", r"\basur\w*", r"\bassyri\w*",
            r"\bakad\w*", r"\bmisir\w*", r"\begypt\w*", r"\bfiravun\w*",
            r"\bpiramit\w*", r"\bziggurat\w*", r"\buruk\b", r"\bcivi\s+yazisi\b",
            r"\bkazi\w*", r"\bantik\s+tarih\b",
        ),
    ),
)


def resolve_motion_theme(theme_id: Any = None, fallback_id: str = DEFAULT_MOTION_THEME_ID) -> dict[str, str]:
    clean = str(theme_id or "").strip().lower()
    if clean in MOTION_THEMES:
        return dict(MOTION_THEMES[clean])
    return dict(MOTION_THEMES.get(fallback_id, MOTION_THEMES[DEFAULT_MOTION_THEME_ID]))


def is_valid_cultural_motif_id(value: Any) -> bool:
    return isinstance(value, str) and value.strip().lower() in CULTURAL_MOTIFS


def resolve_cultural_motif(motif_id: Any = None) -> dict[str, str]:
    clean = str(motif_id or "").strip().lower()
    if clean in CULTURAL_MOTIFS:
        return dict(CULTURAL_MOTIFS[clean])
    return dict(CULTURAL_MOTIFS[DEFAULT_CULTURAL_MOTIF_ID])


def suggest_motion_theme_for_project(title: str = "", topic: str = "", era: str = "") -> str:
    haystack = _fold_tr_ascii(f"{title or ''} {topic or ''} {era or ''}")
    if not haystack:
        return DEFAULT_MOTION_THEME_ID
    best_id = DEFAULT_MOTION_THEME_ID
    best_score = 0
    for tid, strong_pats, normal_pats in _THEME_RULES:
        score = 0
        for pat in strong_pats:
            if re.search(pat, haystack):
                score += 3
        for pat in normal_pats:
            if re.search(pat, haystack):
                score += 1
        if score > best_score:
            best_score = score
            best_id = tid
    return best_id if best_score > 0 else DEFAULT_MOTION_THEME_ID


def _hex_to_rgb_tuple(hex_color: str) -> tuple[int, int, int]:
    cleaned = str(hex_color or "").strip().lstrip("#")
    if len(cleaned) == 3:
        cleaned = "".join(ch * 2 for ch in cleaned)
    if len(cleaned) != 6 or not re.fullmatch(r"[0-9a-fA-F]{6}", cleaned):
        return (217, 160, 67)
    return (int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16))


def _hex_to_rgb_csv(hex_color: str) -> str:
    r, g, b = _hex_to_rgb_tuple(hex_color)
    return f"{r}, {g}, {b}"


def _rgb_tuple_to_hex(rgb: tuple[int, int, int]) -> str:
    r = max(0, min(255, int(round(rgb[0]))))
    g = max(0, min(255, int(round(rgb[1]))))
    b = max(0, min(255, int(round(rgb[2]))))
    return f"#{r:02X}{g:02X}{b:02X}"


def _srgb_channel_linear(c255: int) -> float:
    v = max(0.0, min(1.0, c255 / 255.0))
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


def _relative_luminance(r: int, g: int, b: int) -> float:
    return (
        0.2126 * _srgb_channel_linear(r)
        + 0.7152 * _srgb_channel_linear(g)
        + 0.0722 * _srgb_channel_linear(b)
    )


def _rgb_to_hsl(r: int, g: int, b: int) -> tuple[float, float, float]:
    rf = r / 255.0
    gf = g / 255.0
    bf = b / 255.0
    mx = max(rf, gf, bf)
    mn = min(rf, gf, bf)
    l = (mx + mn) * 0.5
    d = mx - mn
    if d <= 1e-9:
        return (0.0, 0.0, l)
    s = d / (2.0 - mx - mn) if l > 0.5 else d / (mx + mn)
    if mx == rf:
        h = ((gf - bf) / d + (6.0 if gf < bf else 0.0)) * 60.0
    elif mx == gf:
        h = ((bf - rf) / d + 2.0) * 60.0
    else:
        h = ((rf - gf) / d + 4.0) * 60.0
    return (h % 360.0, s, l)


def _algorithmic_remap_rgb(
    r: int,
    g: int,
    b: int,
    pal: dict[str, str],
) -> tuple[int, int, int] | None:
    """
    v4.9.5 Algorithmic Color Normalizer (mirrors `motionThemes.ts` 1:1):
    - Preserves pure black shadows (0,0,0) and readable light whites/creams (rel_lum > 0.72).
    - Remaps dark cool/navy/slate & dark neutral backgrounds (rel_lum < 0.14) into the target
      theme's bg/surface color space while preserving relative luminance & gradient depth.
    - Remaps saturated warm gold/yellow accents (e.g. #f6cb6e, #ffd57a, #d4af37) to target
      theme's accent / accent2 tones.
    """
    # Preserve pure black shadows (e.g. rgba(0, 0, 0, 0.5))
    if r == 0 and g == 0 and b == 0:
        return None

    rel_lum = _relative_luminance(r, g, b)
    # Preserve light readable whites / creams (e.g. #ece3d2, #f4eee1, #ffffff)
    if rel_lum > 0.72:
        return None

    h, s, l = _rgb_to_hsl(r, g, b)
    chroma = (max(r, g, b) - min(r, g, b)) / 255.0

    # 1) Dark backgrounds (rel_lum < 0.14): cool navy/slate/blue/teal OR dark neutral/charcoal
    if rel_lum < 0.14:
        is_cool_dark = (b >= r and b >= g and (b - r) >= 2) or (175.0 <= h <= 265.0 and s >= 0.08)
        is_neutral_dark = chroma < 0.08 or s < 0.35 or rel_lum < 0.035
        if is_cool_dark or is_neutral_dark:
            bg_r, bg_g, bg_b = _hex_to_rgb_tuple(pal["bg"])
            sf_r, sf_g, sf_b = _hex_to_rgb_tuple(pal["surface"])
            y_in = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0
            y_bg = max(0.035, (0.2126 * bg_r + 0.7152 * bg_g + 0.0722 * bg_b) / 255.0)
            y_sf = max(0.060, (0.2126 * sf_r + 0.7152 * sf_g + 0.0722 * sf_b) / 255.0)

            if y_in <= 0.055:
                scale = max(0.58, min(1.05, y_in / y_bg))
                nr = int(round(bg_r * scale))
                ng = int(round(bg_g * scale))
                nb = int(round(bg_b * scale))
            elif y_in <= 0.135:
                t = max(0.0, min(1.0, (y_in - 0.055) / 0.080))
                nr = int(round(bg_r + (sf_r - bg_r) * t))
                ng = int(round(bg_g + (sf_g - bg_g) * t))
                nb = int(round(bg_b + (sf_b - bg_b) * t))
            else:
                scale = max(1.05, min(2.20, y_in / y_sf))
                nr = int(round(sf_r * scale))
                ng = int(round(sf_g * scale))
                nb = int(round(sf_b * scale))

            return (
                max(0, min(255, nr)),
                max(0, min(255, ng)),
                max(0, min(255, nb)),
            )

    # 2) Saturated warm gold / amber / yellow accents (#f6cb6e, #ffd57a, #d4af37, etc.)
    if 28.0 <= h <= 64.0 and s >= 0.35 and chroma >= 0.24 and 0.28 <= l <= 0.82:
        target_hex = pal["accent2"] if l >= 0.60 else pal["accent"]
        return _hex_to_rgb_tuple(target_hex)

    return None


_PROTECTED_BRAND_NAMES = frozenset({
    "brand_intro",
    "brand_intro.html",
    "brand_outro",
    "brand_outro.html",
    "youtube_cta_overlay",
    "youtube_cta_overlay.html",
})

_PROTECTED_BRAND_HTML_RES = (
    re.compile(r'data-cinema-v5-skip=["\']1["\']', flags=re.IGNORECASE),
    re.compile(r"<title>[^<]*Brand\s+(?:Intro|Outro)\b", flags=re.IGNORECASE),
    re.compile(r"youtube_cta_overlay", flags=re.IGNORECASE),
    re.compile(r'id=["\']brandLogo["\']', flags=re.IGNORECASE),
    re.compile(r'id=["\']channelLogoImg["\']', flags=re.IGNORECASE),
)

_LEGACY_GOLD_ACCENT_HEXES = (
    "#d9a043",
    "#d4af37",
    "#c89b3c",
    "#f59e0b",
    "#b8860b",
    "#d99b26",
    "#c9982e",
    "#c59b27",
    "#b98a2f",
    "#e0a838",
    "#e6a825",
    "#d49b35",
)

_LEGACY_GOLD_ACCENT2_HEXES = (
    "#e5b85e",
    "#e2b857",
    "#f5c451",
    "#f5cd78",
    "#e8b85c",
    "#fbbf24",
    "#facc15",
    "#fcd34d",
    "#f6d07a",
    "#fde68a",
)

_LEGACY_DARK_BG_HEXES = (
    "#05080e",
    "#060910",
    "#080b11",
    "#070a10",
    "#04070d",
    "#090d16",
    "#0a0e17",
    "#05070c",
)

_LEGACY_DARK_SURFACE_HEXES = (
    "#0d131f",
    "#121824",
    "#0f1521",
    "#111827",
    "#0e1420",
    "#141b29",
    "#131926",
    "#161e2e",
)

_LEGACY_GOLD_ACCENT_RGBS = (
    (217, 160, 67),
    (212, 175, 55),
    (245, 158, 11),
    (200, 155, 60),
    (184, 134, 11),
    (217, 155, 38),
)

_LEGACY_GOLD_GLOW_RGBS = (
    (245, 205, 120),
    (232, 184, 92),
    (229, 184, 94),
    (226, 184, 87),
    (245, 196, 81),
    (251, 191, 36),
)

_LEGACY_DARK_BG_RGBS = (
    (5, 8, 14),
    (6, 9, 16),
    (8, 11, 17),
)

_LEGACY_DARK_SURFACE_RGBS = (
    (13, 19, 31),
    (18, 24, 36),
    (15, 21, 33),
)

_AMBIENT_BLUR_EXEMPT_RE = re.compile(
    r"bg-photo|bg-layer|bg-blur|ambient|light-shaft|cv5-light-shaft|nebula|mist|fog|halo|orb",
    flags=re.IGNORECASE,
)

_RGB_CALL_RE = re.compile(
    r"(rgba?)\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(\s*,\s*[^)]+)?\)",
    flags=re.IGNORECASE,
)

_ANY_HEX_COLOR_RE = re.compile(
    r"(?<=[:\s,(\['\"=])#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])"
)

_STATIC_FILTER_BLUR_RE = re.compile(
    r"((?<!backdrop-)filter\s*[:=][^;\n]*?\bblur\(\s*)(\d+(?:\.\d+)?)(\s*px\s*\))",
    flags=re.IGNORECASE,
)

_INLINE_ANY_BLUR_RE = re.compile(
    r"(\bblur\(\s*)(\d+(?:\.\d+)?)(\s*px\s*\))",
    flags=re.IGNORECASE,
)

_JS_TEMPLATE_BLUR_RE = re.compile(
    r"blur\(\s*\$\{[^}]+\}\s*px\s*\)",
    flags=re.IGNORECASE,
)

_JS_CONCAT_BLUR_RE = re.compile(
    r"blur\(\s*['\"]\s*\+[^;\n]*?\+\s*['\"]\s*px\s*\)",
    flags=re.IGNORECASE,
)

_EXISTING_THEME_STYLE_RE = re.compile(
    r"\n?<style\b[^>]*(?:id=[\"']cinema-theme-override[\"']|data-motion-theme=[\"']1[\"'])[^>]*>[\s\S]*?</style>\s*",
    flags=re.IGNORECASE,
)

_EXISTING_V498_HOLD_SCRIPT_RE = re.compile(
    r"\n?<script\b[^>]*id=[\"']cinema-v498-flat-hold[\"'][^>]*>[\s\S]*?</script>\s*",
    flags=re.IGNORECASE,
)

_EXISTING_CULTURAL_MOTIF_RE = re.compile(
    r"\n?<div\b[^>]*id=[\"']cinema-cultural-motif[\"'][^>]*>[\s\S]*?</div>[ \t]*\n?",
    flags=re.IGNORECASE,
)


def build_cultural_motif_overlay_html(motif_id: Any = None, theme_id: Any = None) -> str:
    """
    Belgesel Stüdyosu v5.0.1 — Aristocratic low-opacity (0.18-0.20) architectural hairline SVG
    overlay for `custom_html` scenes. Returns empty string for `'classic'`.
    Strictly positioned along the outer 18-46px perimeter & top/bottom hairline dividers so
    foreground editorial typography is NEVER obscured.
    """
    motif = resolve_cultural_motif(motif_id)
    mid = motif["id"]
    if mid == "classic":
        return ""
    pal = resolve_motion_theme(theme_id)
    stroke_col = f"var(--theme-accent, {pal['accent']})"
    stroke_col2 = f"var(--theme-accent-2, {pal['accent2']})"

    if mid == "mesopotamian":
        # 1px stepped ziggurat corner brackets + 8-petal Ishtar rosette dividers + subtle cuneiform ticks
        cuneiform_ticks = "".join(
            f'<path d="M{x} 24 l4 -2.5 l-4 -2.5 z M{x} 1056 l4 -2.5 l-4 -2.5 z" fill="{stroke_col}" opacity="0.48"/>'
            for x in range(180, 880, 96)
        ) + "".join(
            f'<path d="M{x} 24 l-4 -2.5 l4 -2.5 z M{x} 1056 l-4 -2.5 l4 -2.5 z" fill="{stroke_col}" opacity="0.48"/>'
            for x in range(1040, 1741, 96)
        )
        rosette = (
            '<g transform="translate(960,24)">'
            f'<circle r="11" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<circle r="3.2" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<path d="M0 -11 L2.4 -3.2 L11 0 L2.4 3.2 L0 11 L-2.4 3.2 L-11 0 L-2.4 -3.2 Z" stroke="{stroke_col}" stroke-width="1"/>'
            f'<path d="M-7.8 -7.8 L-2.1 -2.1 M7.8 -7.8 L2.1 -2.1 M7.8 7.8 L2.1 2.1 M-7.8 7.8 L-2.1 2.1" stroke="{stroke_col}" stroke-width="1"/>'
            "</g>"
            '<g transform="translate(960,1056)">'
            f'<circle r="11" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<circle r="3.2" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<path d="M0 -11 L2.4 -3.2 L11 0 L2.4 3.2 L0 11 L-2.4 3.2 L-11 0 L-2.4 -3.2 Z" stroke="{stroke_col}" stroke-width="1"/>'
            f'<path d="M-7.8 -7.8 L-2.1 -2.1 M7.8 -7.8 L2.1 -2.1 M7.8 7.8 L2.1 2.1 M-7.8 7.8 L-2.1 2.1" stroke="{stroke_col}" stroke-width="1"/>'
            "</g>"
        )
        inner_svg = (
            # 4 stepped ziggurat corners (1px hairline)
            f'<path d="M24 92 V46 H46 V24 H92 M34 80 V54 H54 V34 H80" stroke="{stroke_col}" stroke-width="1"/>'
            f'<path d="M1896 92 V46 H1874 V24 H1828 M1886 80 V54 H1866 V34 H1840" stroke="{stroke_col}" stroke-width="1"/>'
            f'<path d="M24 988 V1034 H46 V1056 H92 M34 1000 V1026 H54 V1046 H80" stroke="{stroke_col}" stroke-width="1"/>'
            f'<path d="M1896 988 V1034 H1874 V1056 H1828 M1886 1000 V1026 H1866 V1046 H1840" stroke="{stroke_col}" stroke-width="1"/>'
            # Top & bottom hairline rules broken cleanly for Ishtar rosettes
            f'<path d="M108 24 H938 M982 24 H1812 M108 1056 H938 M982 1056 H1812" stroke="{stroke_col}" stroke-width="1" opacity="0.65"/>'
            + rosette
            + cuneiform_ticks
        )
        opacity_val = "0.20"
    elif mid == "islamic_arabesque":
        # Refined 8-pointed Seljuk star-knot dividers + interlaced geometric corner brackets
        star_knot = (
            '<g transform="translate(960,24)">'
            f'<rect x="-8.5" y="-8.5" width="17" height="17" stroke="{stroke_col}" stroke-width="1"/>'
            f'<rect x="-8.5" y="-8.5" width="17" height="17" transform="rotate(45)" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<circle r="3.5" stroke="{stroke_col2}" stroke-width="1"/>'
            "</g>"
            '<g transform="translate(960,1056)">'
            f'<rect x="-8.5" y="-8.5" width="17" height="17" stroke="{stroke_col}" stroke-width="1"/>'
            f'<rect x="-8.5" y="-8.5" width="17" height="17" transform="rotate(45)" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<circle r="3.5" stroke="{stroke_col2}" stroke-width="1"/>'
            "</g>"
        )
        corner_star = (
            f'<path d="M24 88 V34 L34 24 H88 M32 72 V42 L42 32 H72" stroke="{stroke_col}" stroke-width="1"/>'
            f'<polygon points="44,44 50,38 56,44 50,50" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<path d="M1896 88 V34 L1886 24 H1832 M1888 72 V42 L1878 32 H1848" stroke="{stroke_col}" stroke-width="1"/>'
            f'<polygon points="1876,44 1870,38 1864,44 1870,50" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<path d="M24 992 V1046 L34 1056 H88 M32 1008 V1038 L42 1048 H72" stroke="{stroke_col}" stroke-width="1"/>'
            f'<polygon points="44,1036 50,1030 56,1036 50,1042" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<path d="M1896 992 V1046 L1886 1056 H1832 M1888 1008 V1038 L1878 1048 H1848" stroke="{stroke_col}" stroke-width="1"/>'
            f'<polygon points="1876,1036 1870,1030 1864,1036 1870,1042" stroke="{stroke_col2}" stroke-width="1"/>'
        )
        inner_svg = (
            corner_star
            + f'<path d="M104 24 H934 M986 24 H1816 M104 1056 H934 M986 1056 H1816" stroke="{stroke_col}" stroke-width="1" opacity="0.65"/>'
            + f'<path d="M24 104 V976 M1896 104 V976" stroke="{stroke_col}" stroke-width="1" opacity="0.34"/>'
            + star_knot
        )
        opacity_val = "0.20"
    else:  # levant_hebraic
        # Ancient stone/parchment notched corner keystones + olive-branch / pomegranate linear dividers
        olive_divider = (
            '<g transform="translate(960,24)">'
            # Stylized central pomegranate emblem + twin olive sprigs
            f'<circle r="6.5" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<path d="M-3.5 -6.5 L-1.5 -10.5 L0 -7.5 L1.5 -10.5 L3.5 -6.5" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<path d="M-14 0 Q-34 -1 -58 0 M-22 0 Q-28 -7 -36 -5 Q-29 0 -22 0 M-34 0 Q-40 7 -48 5 Q-41 0 -34 0 M-46 0 Q-52 -6 -58 -4" stroke="{stroke_col}" stroke-width="1"/>'
            f'<path d="M14 0 Q34 -1 58 0 M22 0 Q28 -7 36 -5 Q29 0 22 0 M34 0 Q40 7 48 5 Q41 0 34 0 M46 0 Q52 -6 58 -4" stroke="{stroke_col}" stroke-width="1"/>'
            "</g>"
            '<g transform="translate(960,1056)">'
            f'<circle r="6.5" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<path d="M-3.5 6.5 L-1.5 10.5 L0 7.5 L1.5 10.5 L3.5 6.5" stroke="{stroke_col2}" stroke-width="1"/>'
            f'<path d="M-14 0 Q-34 1 -58 0 M-22 0 Q-28 -7 -36 -5 Q-29 0 -22 0 M-34 0 Q-40 7 -48 5 Q-41 0 -34 0 M-46 0 Q-52 -6 -58 -4" stroke="{stroke_col}" stroke-width="1"/>'
            f'<path d="M14 0 Q34 1 58 0 M22 0 Q28 -7 36 -5 Q29 0 22 0 M34 0 Q40 7 48 5 Q41 0 34 0 M46 0 Q52 -6 58 -4" stroke="{stroke_col}" stroke-width="1"/>'
            "</g>"
        )
        keystones = (
            f'<path d="M24 86 V24 H86 M24 44 H44 V24 M34 74 V34 H74" stroke="{stroke_col}" stroke-width="1"/>'
            f'<path d="M1896 86 V24 H1834 M1896 44 H1876 V24 M1886 74 V34 H1846" stroke="{stroke_col}" stroke-width="1"/>'
            f'<path d="M24 994 V1056 H86 M24 1036 H44 V1056 M34 1006 V1046 H74" stroke="{stroke_col}" stroke-width="1"/>'
            f'<path d="M1896 994 V1056 H1834 M1896 1036 H1876 V1056 M1886 1006 V1046 H1846" stroke="{stroke_col}" stroke-width="1"/>'
        )
        inner_svg = (
            keystones
            + f'<path d="M102 24 H890 M1030 24 H1818 M102 1056 H890 M1030 1056 H1818" stroke="{stroke_col}" stroke-width="1" opacity="0.62"/>'
            + olive_divider
        )
        opacity_val = "0.20"

    return (
        f'<div id="cinema-cultural-motif" data-cultural-motif="{mid}" aria-hidden="true" '
        f'style="position:fixed;inset:0;pointer-events:none;z-index:2;overflow:hidden;opacity:{opacity_val};">'
        '<svg viewBox="0 0 1920 1080" width="1920" height="1080" fill="none" '
        'preserveAspectRatio="none" style="display:block;width:100%;height:100%;">'
        f"{inner_svg}"
        "</svg>"
        "</div>"
    )

_V498_FLAT_HOLD_SCRIPT = """<script id="cinema-v498-flat-hold" data-v498-flat-2d="1">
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
</script>"""


def _is_protected_brand_html(html_text: str, template_name: str = "") -> bool:
    base = str(template_name or "").replace("\\", "/").split("/")[-1].strip().lower()
    if base and base in _PROTECTED_BRAND_NAMES:
        return True
    src = str(html_text or "")
    return any(pat.search(src) for pat in _PROTECTED_BRAND_HTML_RES)


def build_motion_theme_css(theme_id: Any = None, *, style_id: str | None = None) -> str:
    pal = resolve_motion_theme(theme_id)
    accent_rgb = _hex_to_rgb_csv(pal["accent"])
    glow_rgb = _hex_to_rgb_csv(pal["glow"])
    bg_rgb = _hex_to_rgb_csv(pal["bg"])
    surface_rgb = _hex_to_rgb_csv(pal["surface"])
    id_attr = f' id="{style_id}"' if style_id else ""
    return (
        f'<style{id_attr} data-motion-theme="1" data-theme-id="{pal["id"]}">\n'
        ":root {\n"
        f'  --theme-bg: {pal["bg"]};\n'
        f'  --theme-surface: {pal["surface"]};\n'
        f'  --theme-accent: {pal["accent"]};\n'
        f'  --theme-accent-2: {pal["accent2"]};\n'
        f'  --theme-paper: {pal["paper"]};\n'
        f'  --theme-ink: {pal["ink"]};\n'
        f'  --theme-muted: {pal["muted"]};\n'
        f'  --theme-glow: {pal["glow"]};\n'
        f"  --theme-accent-rgb: {accent_rgb};\n"
        f"  --theme-glow-rgb: {glow_rgb};\n"
        f"  --theme-bg-rgb: {bg_rgb};\n"
        f"  --theme-surface-rgb: {surface_rgb};\n"
        f'  --cv5-bg-obsidian: {pal["bg"]};\n'
        f'  --cv5-bg-slate: {pal["surface"]};\n'
        f'  --cv5-bg-parchment: {pal["paper"]};\n'
        f'  --cv5-accent: {pal["accent"]};\n'
        f'  --cv5-accent-bright: {pal["accent2"]};\n'
        f'  --cv5-ink-primary: {pal["ink"]};\n'
        f'  --cv5-ink-muted: {pal["muted"]};\n'
        "}\n"
        "/* Motion Engine v6.1 + v4.9.8 Flat 2D Sharpness & 4-Edge Broadcast Safe-Box Shield */\n"
        "*, *::before, *::after { box-sizing: border-box; }\n"
        ":root {\n"
        "  --safe-pad-top: 52px;\n"
        "  --safe-pad-bottom: 52px;\n"
        "  --safe-pad-x: 64px;\n"
        "}\n"
        "html, body {\n"
        "  width: 1920px;\n"
        "  height: 1080px;\n"
        "  max-width: 1920px;\n"
        "  max-height: 1080px;\n"
        "  overflow: hidden !important;\n"
        "  box-sizing: border-box !important;\n"
        "}\n"
        'body > *:not(style):not(script):not(canvas):not(svg):not([class*="bg"]):not([class*="backdrop"]):not([class*="vignette"]):not([class*="grain"]):not([class*="light"]) {\n'
        "  max-width: 100vw;\n"
        "  max-height: 100vh;\n"
        "  box-sizing: border-box;\n"
        "}\n"
        '.stage, .cv5-stage, .cv6-3d-stage, #stage, .scene, main, section, [class*="grid"], [class*="panel"], [class*="card"], [class*="col"] {\n'
        "  min-width: 0;\n"
        "  max-width: 100%;\n"
        "  box-sizing: border-box;\n"
        "  overflow-wrap: break-word;\n"
        "  word-wrap: break-word;\n"
        "}\n"
        ".stage, .cv5-stage, .cv6-3d-stage, #stage, .scene {\n"
        "  overflow: hidden !important;\n"
        "  max-width: 1920px;\n"
        "  max-height: 1080px;\n"
        "  perspective: none !important;\n"
        "  transform-style: flat !important;\n"
        "}\n"
        "/* 4-Edge Broadcast Safe-Box padding for primary foreground layout wrappers */\n"
        '.cv5-safe-box, .safe-frame, .layout-grid, .content-grid, .main-layout, .editorial-shell {\n'
        "  padding-top: max(52px, env(safe-area-inset-top, 52px));\n"
        "  padding-bottom: max(52px, env(safe-area-inset-bottom, 52px));\n"
        "  padding-left: max(64px, env(safe-area-inset-left, 64px));\n"
        "  padding-right: max(64px, env(safe-area-inset-right, 64px));\n"
        "}\n"
        '[class*="panel"] > *, [class*="card"] > *, [class*="col"] > * {\n'
        "  min-width: 0;\n"
        "  max-width: 100%;\n"
        "  overflow-wrap: break-word;\n"
        "}\n"
        '[class*="right-panel"], [class*="panel-right"], [class*="side-panel"], [class*="sidebar"] {\n'
        "  max-width: calc(100vw - 128px);\n"
        "  padding-right: 28px;\n"
        "}\n"
        ".cv5-editorial-card, .cv6-depth-card, .card, .callout-card, .info-card, aside {\n"
        "  box-sizing: border-box;\n"
        "  min-width: 0;\n"
        "  max-width: calc(100vw - 128px);\n"
        "  max-height: calc(100vh - 104px);\n"
        "  overflow-wrap: break-word;\n"
        "  word-wrap: break-word;\n"
        "}\n"
        '/* Horizontal timeline / scale / badge row collision shield */\n'
        '[class*="timeline"] [class*="label"], [class*="scale"] [class*="label"], [class*="axis"] > *, [class*="ticks"] > *, [class*="era-row"] > * {\n'
        "  box-sizing: border-box;\n"
        "  padding-left: 6px;\n"
        "  padding-right: 6px;\n"
        "}\n"
        '[class*="timeline-labels"], [class*="scale-labels"], [class*="axis-labels"], [class*="tick-row"], [class*="meta-row"], [class*="badge-row"] {\n'
        "  column-gap: max(12px, 0.8vw);\n"
        "  row-gap: 6px;\n"
        "}\n"
        ".cv5-rack-fg, .cv5-rack-bg { filter: none !important; }\n"
        "</style>"
    )


def build_motion_theme_override_style(theme_id: Any = None) -> str:
    """Returns `<style id="cinema-theme-override" ...>` with theme tokens + v4.9.8 flat 2D & safe-box shield."""
    return build_motion_theme_css(theme_id, style_id="cinema-theme-override")


_EXCESSIVE_SCALE_RE = re.compile(
    r"(\bscale(?:3d|X|Y)?\s*\(\s*)(\d+(?:\.\d+)?)(\s*(?:,\s*\d+(?:\.\d+)?)*\s*\))",
    flags=re.IGNORECASE,
)
_PERSPECTIVE_PROP_RE = re.compile(
    r"(\bperspective\s*:\s*)(?!none\b)([^;}\n]+)",
    flags=re.IGNORECASE,
)
_TRANSFORM_STYLE_3D_RE = re.compile(
    r"(\btransform-style\s*:\s*)preserve-3d\b",
    flags=re.IGNORECASE,
)
_PERSPECTIVE_FN_RE = re.compile(
    r"\bperspective\(\s*(?:\$\{[^}]*\}|['\"]\s*\+[^;\n]*?\+\s*['\"]|[^()]+)\s*\)\s*",
    flags=re.IGNORECASE,
)
_ROTATE_3D_AXIS_FN_RE = re.compile(
    r"\b(rotate(?:X|Y|Z))\(\s*(?:\$\{[^}]*\}[^()]*|['\"]\s*\+[^;\n]*?\+\s*['\"][^()]*|[^()]+)\s*\)",
    flags=re.IGNORECASE,
)
_ROTATE_3D_TUPLE_FN_RE = re.compile(
    r"\brotate3d\(\s*(?:\$\{[^}]*\}[^()]*|[^()]+)\s*\)",
    flags=re.IGNORECASE,
)
_SKEW_FN_RE = re.compile(
    r"\b(skew(?:X|Y)?)\(\s*(?:\$\{[^}]*\}[^()]*|['\"]\s*\+[^;\n]*?\+\s*['\"][^()]*|[^()]+)\s*\)",
    flags=re.IGNORECASE,
)


def _clamp_excessive_3d_tilt_and_scale(html_text: str) -> str:
    """
    v4.9.8 Flat 2D Broadcast Shield:
    - Eliminates ALL 3D perspective(...), perspective:, transform-style: preserve-3d,
      rotateX/Y/Z(...), rotate3d(...) and skew/skewX/skewY(...) warps -> flat 2D (0deg / none).
    - Caps extreme foreground CSS scale(>1.045) to 1.04 while keeping background Ken Burns untouched.
    """
    lines = html_text.splitlines(keepends=True)
    out_lines: list[str] = []
    for idx, line in enumerate(lines):
        has_3d = bool(
            re.search(
                r"perspective|preserve-3d|rotate(?:[XYZ]|3d)\s*\(|skew(?:[XY])?\s*\(",
                line,
                flags=re.IGNORECASE,
            )
        )
        has_scale = bool(re.search(r"\bscale(?:3d|X|Y)?\s*\(", line, flags=re.IGNORECASE))
        if not has_3d and not has_scale:
            out_lines.append(line)
            continue

        updated = line
        if has_3d:
            updated = _PERSPECTIVE_PROP_RE.sub(r"\g<1>none", updated)
            updated = _TRANSFORM_STYLE_3D_RE.sub(r"\g<1>flat", updated)
            updated = _PERSPECTIVE_FN_RE.sub("", updated)
            updated = _ROTATE_3D_AXIS_FN_RE.sub(r"\g<1>(0deg)", updated)
            updated = _ROTATE_3D_TUPLE_FN_RE.sub("rotate3d(0, 0, 1, 0deg)", updated)
            updated = _SKEW_FN_RE.sub(r"\g<1>(0deg)", updated)

        if has_scale:
            raw_ctx = (
                (lines[idx - 2] if idx >= 2 else "")
                + " "
                + (lines[idx - 1] if idx >= 1 else "")
                + " "
                + line
            )
            last_close = raw_ctx.rfind("}", 0, max(0, len(raw_ctx) - len(line)))
            ctx = raw_ctx[last_close + 1 :] if last_close >= 0 else raw_ctx
            if not (
                _AMBIENT_BLUR_EXEMPT_RE.search(ctx)
                or re.search(
                    r"backdrop|photo-bg|bg-layer|bg-img|bg-media|bg-wrap|background-(?:layer|img|wrap|photo)|canvas|grain|vignette|ken-burns|parallax-bg",
                    ctx,
                    flags=re.IGNORECASE,
                )
            ):
                def _cap_scale(m: re.Match[str]) -> str:
                    try:
                        val = float(m.group(2))
                    except ValueError:
                        return m.group(0)
                    if val > 1.045:
                        return f"{m.group(1)}1.04{m.group(3)}"
                    return m.group(0)

                updated = _EXCESSIVE_SCALE_RE.sub(_cap_scale, updated)

        out_lines.append(updated)
    return "".join(out_lines)


def _sharpen_heavy_entrance_blur(html_text: str) -> str:
    """v4.9.8: Zeroes ALL non-backdrop filter: blur(>0px) & dynamic JS blur() to 0px while preserving backdrop-filter."""
    lines = html_text.splitlines(keepends=True)
    out_lines: list[str] = []

    for line in lines:
        if not re.search(r"blur\s*\(|data-rack-max-blur", line, flags=re.IGNORECASE):
            out_lines.append(line)
            continue

        # Strictly preserve glassmorphism backdrop-filter / -webkit-backdrop-filter / style.backdropFilter
        if re.search(r"(?:backdrop-filter|backdropFilter)\b", line, flags=re.IGNORECASE) and not re.search(
            r"(?<!backdrop-)\bfilter\s*[:=]", line, flags=re.IGNORECASE
        ):
            out_lines.append(line)
            continue

        updated = line

        def _repl_static(m: re.Match[str]) -> str:
            try:
                px = float(m.group(2))
            except ValueError:
                return m.group(0)
            return f"{m.group(1)}0{m.group(3)}" if px > 0.0 else m.group(0)

        updated = _STATIC_FILTER_BLUR_RE.sub(_repl_static, updated)

        # Also catch bare JS blur(Npx) assignments (e.g. `el.style.filter = 'blur(8px)'` or multi-line filter values)
        if not re.search(r"(?:backdrop-filter|backdropFilter)\b", updated, flags=re.IGNORECASE):
            updated = _INLINE_ANY_BLUR_RE.sub(_repl_static, updated)
            updated = _JS_TEMPLATE_BLUR_RE.sub("blur(0px)", updated)
            updated = _JS_CONCAT_BLUR_RE.sub("blur(0px)", updated)

        if re.search(r"data-rack-max-blur\s*=", updated, flags=re.IGNORECASE):
            def _repl_rack(m: re.Match[str]) -> str:
                try:
                    px = float(m.group(2))
                except ValueError:
                    return m.group(0)
                return f"{m.group(1)}0{m.group(3)}" if px > 0.0 else m.group(0)

            updated = re.sub(
                r'(data-rack-max-blur\s*=\s*["\'])(\d+(?:\.\d+)?)(["\'])',
                _repl_rack,
                updated,
                flags=re.IGNORECASE,
            )

        out_lines.append(updated)

    return "".join(out_lines)


_BG_PHOTO_SELECTOR_RE = re.compile(
    r"(?:#sceneBgImg|#bgImg|#bgPhoto|\.bg-photo|\.bg-img|\.bg-image|\.scene-bg-img|\.photo-bg|\.cv5-photo-backdrop|\[id\*=['\"]?bgImg['\"]?\])",
    flags=re.IGNORECASE,
)
_CSS_RULE_BLOCK_RE = re.compile(r"([^{}@/][^{}]*)\{([^{}]+)\}")
_CSS_OPACITY_DECL_RE = re.compile(
    r"(\bopacity\s*:\s*)([0-9]*\.?[0-9]+)(\s*(?:!important)?)",
    flags=re.IGNORECASE,
)
_BG_IMG_TAG_RE = re.compile(r"<img\b[^>]*>", flags=re.IGNORECASE)
_BG_IMG_ATTR_RE = re.compile(
    r'(?:\bid\s*=\s*["\'][^"\']*(?:sceneBgImg|bgImg|bg[-_]?img|bg[-_]?photo|scene[-_]?bg)[^"\']*["\']|\bclass\s*=\s*["\'][^"\']*\b(?:bg-photo|bg-img|bg-image|scene-bg-img|photo-bg|cv5-photo-backdrop)\b[^"\']*["\'])',
    flags=re.IGNORECASE,
)


def _ensure_opening_bg_photo_visible(html_text: str) -> str:
    """
    v5.0.6 Opening Frame-0 Background Photo Shield:
    Prevents loaded background photo layers (`#sceneBgImg`, `.bg-photo`, `.bg-img`, etc.)
    from starting hidden at `opacity: 0` (or `< 0.75`) in CSS / inline styles so frame 0
    (and chapter_pause holds) NEVER display an empty dark-brown canvas.
    """
    if not html_text or not isinstance(html_text, str):
        return html_text

    def _bump_opacity(m: re.Match[str]) -> str:
        try:
            val = float(m.group(2))
        except ValueError:
            return m.group(0)
        if val < 0.75:
            return f"{m.group(1)}0.88{m.group(3)}"
        return m.group(0)

    def _fix_style_block(style_m: re.Match[str]) -> str:
        open_tag, body, close_tag = style_m.group(1), style_m.group(2), style_m.group(3)

        def _fix_rule(rule_m: re.Match[str]) -> str:
            selector = rule_m.group(1)
            decls = rule_m.group(2)
            if not _BG_PHOTO_SELECTOR_RE.search(selector):
                return rule_m.group(0)
            if not _CSS_OPACITY_DECL_RE.search(decls):
                return rule_m.group(0)
            fixed_decls = _CSS_OPACITY_DECL_RE.sub(_bump_opacity, decls)
            return f"{selector}{{{fixed_decls}}}"

        return open_tag + _CSS_RULE_BLOCK_RE.sub(_fix_rule, body) + close_tag

    out = re.sub(
        r"(<style\b[^>]*>)([\s\S]*?)(</style>)",
        _fix_style_block,
        html_text,
        flags=re.IGNORECASE,
    )

    def _fix_img_tag(img_m: re.Match[str]) -> str:
        tag = img_m.group(0)
        if not _BG_IMG_ATTR_RE.search(tag):
            return tag
        if not re.search(r'\bstyle\s*=', tag, flags=re.IGNORECASE):
            return tag
        return re.sub(
            r'(\bstyle\s*=\s*["\'])([^"\']*)(["\'])',
            lambda sm: sm.group(1) + _CSS_OPACITY_DECL_RE.sub(_bump_opacity, sm.group(2)) + sm.group(3),
            tag,
            flags=re.IGNORECASE,
        )

    return _BG_IMG_TAG_RE.sub(_fix_img_tag, out)


def _prevent_early_fadeout_exit(html_text: str) -> str:
    """
    v4.9.8 + v5.0.6 Anti-Dead-Frame Shield:
    Injects deterministic flat-2D, frame-0 opening background photo visibility & end-of-scene
    visibility hold script so custom_html scenes never open or end on a blank dark/brown screen.
    """
    out = _EXISTING_V498_HOLD_SCRIPT_RE.sub("", html_text)
    body_close = re.search(r"</body\s*>", out, flags=re.IGNORECASE)
    if body_close:
        return out[: body_close.start()] + "\n" + _V498_FLAT_HOLD_SCRIPT + "\n" + out[body_close.start() :]
    return out + "\n" + _V498_FLAT_HOLD_SCRIPT


def retheme_and_sharpen_custom_html(
    html_text: str,
    theme_id: Any = None,
    *,
    template_name: str = "",
    cultural_motif: Any = None,
) -> str:
    """
    Belgesel Stüdyosu v5.0.1 — 0-LLM deterministic Broadcast Theme + Flat 2D (0deg) + 0px Sharpness
    + Anti-Dead-Frame + Cultural Architectural Motif converter for custom_html scenes.
    - Strictly leaves brand_intro.html / brand_outro.html / youtube_cta_overlay.html completely untouched.
    - Idempotently injects/replaces `<div id="cinema-cultural-motif">` (removed when `cultural_motif='classic'`).
    """
    if not html_text or not isinstance(html_text, str):
        return html_text
    if _is_protected_brand_html(html_text, template_name):
        return html_text

    pal = resolve_motion_theme(theme_id)
    target_id = pal["id"]
    resolved_motif_id = resolve_cultural_motif(cultural_motif)["id"]
    accent_rgb = _hex_to_rgb_csv(pal["accent"])
    glow_rgb = _hex_to_rgb_csv(pal["glow"])
    bg_rgb = _hex_to_rgb_csv(pal["bg"])
    surface_rgb = _hex_to_rgb_csv(pal["surface"])

    # Remove any previous injected override / motif blocks before remapping so switches stay 100% idempotent
    out = _EXISTING_THEME_STYLE_RE.sub("", html_text)
    out = _EXISTING_V498_HOLD_SCRIPT_RE.sub("", out)
    out = _EXISTING_CULTURAL_MOTIF_RE.sub("", out)

    # Build single-pass hex & rgb lookup tables
    hex_map: dict[str, str] = {}
    rgb_map: dict[tuple[int, int, int], str] = {}

    if target_id != DEFAULT_MOTION_THEME_ID:
        for h in _LEGACY_GOLD_ACCENT_HEXES:
            hex_map[h.lower()] = pal["accent"]
        for h in _LEGACY_GOLD_ACCENT2_HEXES:
            hex_map[h.lower()] = pal["accent2"]
        for h in _LEGACY_DARK_BG_HEXES:
            hex_map[h.lower()] = pal["bg"]
        for h in _LEGACY_DARK_SURFACE_HEXES:
            hex_map[h.lower()] = pal["surface"]

        for tup in _LEGACY_GOLD_ACCENT_RGBS:
            rgb_map[tup] = accent_rgb
        for tup in _LEGACY_GOLD_GLOW_RGBS:
            rgb_map[tup] = glow_rgb
        for tup in _LEGACY_DARK_BG_RGBS:
            rgb_map[tup] = bg_rgb
        for tup in _LEGACY_DARK_SURFACE_RGBS:
            rgb_map[tup] = surface_rgb

    # Also allow switching cleanly from any other registered Broadcast theme -> target theme
    for other_id, other_pal in MOTION_THEMES.items():
        if other_id == target_id:
            continue
        hex_map[other_pal["accent"].lower()] = pal["accent"]
        hex_map[other_pal["accent2"].lower()] = pal["accent2"]
        hex_map[other_pal["glow"].lower()] = pal["glow"]
        hex_map[other_pal["bg"].lower()] = pal["bg"]
        hex_map[other_pal["surface"].lower()] = pal["surface"]
        hex_map[other_pal["paper"].lower()] = pal["paper"]

        rgb_map[_hex_to_rgb_tuple(other_pal["accent"])] = accent_rgb
        rgb_map[_hex_to_rgb_tuple(other_pal["accent2"])] = glow_rgb
        rgb_map[_hex_to_rgb_tuple(other_pal["glow"])] = glow_rgb
        rgb_map[_hex_to_rgb_tuple(other_pal["bg"])] = bg_rgb
        rgb_map[_hex_to_rgb_tuple(other_pal["surface"])] = surface_rgb

    if hex_map or target_id != DEFAULT_MOTION_THEME_ID:
        def _repl_any_hex(m: re.Match[str]) -> str:
            raw_hex = m.group(0)
            digits = m.group(1)
            norm_full = (
                "#" + "".join(ch * 2 for ch in digits)
                if len(digits) == 3
                else "#" + digits
            ).lower()
            exact = hex_map.get(norm_full)
            if exact:
                return exact
            if target_id == DEFAULT_MOTION_THEME_ID:
                return raw_hex
            r, g, b = _hex_to_rgb_tuple(norm_full)
            mapped_rgb = _algorithmic_remap_rgb(r, g, b, pal)
            return _rgb_tuple_to_hex(mapped_rgb) if mapped_rgb is not None else raw_hex

        out = _ANY_HEX_COLOR_RE.sub(_repl_any_hex, out)

        if hex_map:
            hex_pattern = re.compile(
                r"(?<![0-9a-fA-F])(" + "|".join(re.escape(k) for k in hex_map.keys()) + r")(?![0-9a-fA-F])",
                flags=re.IGNORECASE,
            )
            out = hex_pattern.sub(lambda m: hex_map[m.group(1).lower()], out)

    if rgb_map or target_id != DEFAULT_MOTION_THEME_ID:
        def _repl_rgb(m: re.Match[str]) -> str:
            fn_name = m.group(1)
            r, g, b = int(m.group(2)), int(m.group(3)), int(m.group(4))
            alpha_part = m.group(5) or ""
            mapped = rgb_map.get((r, g, b))
            if mapped:
                return f"{fn_name}({mapped}{alpha_part})"
            if target_id == DEFAULT_MOTION_THEME_ID:
                return m.group(0)
            algo = _algorithmic_remap_rgb(r, g, b, pal)
            if algo is None:
                return m.group(0)
            return f"{fn_name}({algo[0]}, {algo[1]}, {algo[2]}{alpha_part})"

        out = _RGB_CALL_RE.sub(_repl_rgb, out)

    # v4.9.8 + v5.0.6: Zero all non-backdrop blur(>0px), flatten all 3D perspective/rotate/skew to 0deg,
    # prevent frame-0 hidden background photos (#sceneBgImg/.bg-photo/.bg-img opacity:0), and hold end visibility
    out = _sharpen_heavy_entrance_blur(out)
    out = _clamp_excessive_3d_tilt_and_scale(out)
    out = _ensure_opening_bg_photo_visible(out)
    out = _prevent_early_fadeout_exit(out)

    # Inject `<style id="cinema-theme-override">` with full theme variables + v4.9.8 flat 2D & safe-box shield
    override_style = build_motion_theme_override_style(target_id)
    head_close = re.search(r"</head\s*>", out, flags=re.IGNORECASE)
    if head_close:
        out = out[: head_close.start()] + "\n" + override_style + "\n" + out[head_close.start() :]
    else:
        body_open = re.search(r"<body\b[^>]*>", out, flags=re.IGNORECASE)
        if body_open:
            out = out[: body_open.start()] + "\n" + override_style + "\n" + out[body_open.start() :]
        else:
            out = override_style + "\n" + out

    # v5.0.1: Inject idempotent architectural cultural motif overlay (classic => none; brand templates already returned early)
    motif_html = build_cultural_motif_overlay_html(resolved_motif_id, target_id)
    if motif_html:
        body_open = re.search(r"<body\b[^>]*>", out, flags=re.IGNORECASE)
        if body_open:
            out = out[: body_open.end()] + "\n" + motif_html + "\n" + out[body_open.end() :]
        else:
            out = motif_html + "\n" + out

    return out


