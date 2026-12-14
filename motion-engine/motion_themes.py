"""
Belgesel Stüdyosu v4.9.2 — Motion Engine v6.1 Broadcast Theme Palettes (Python Mirror).

Mirrors `belgeselci/server/motionThemes.ts` 1:1 with identical theme IDs, hex palettes,
0-LLM `suggest_motion_theme_for_project`, and CSS `:root` injector helper.
"""

from __future__ import annotations

import re
from typing import Any

DEFAULT_MOTION_THEME_ID = "gold_obsidian"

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

_STATIC_FILTER_BLUR_RE = re.compile(
    r"((?<!backdrop-)filter\s*[:=][^;\n]*?\bblur\(\s*)(\d+(?:\.\d+)?)(\s*px\s*\))",
    flags=re.IGNORECASE,
)

_JS_TEMPLATE_BLUR_RE = re.compile(
    r"blur\(\s*\$\{[^}]*?\*\s*(\d+(?:\.\d+)?)[^}]*\}\s*px\s*\)",
    flags=re.IGNORECASE,
)

_JS_CONCAT_BLUR_RE = re.compile(
    r"blur\(\s*['\"]\s*\+[^+;\n]*?\*\s*(\d+(?:\.\d+)?)[^;\n]*?\+\s*['\"]\s*px\s*\)",
    flags=re.IGNORECASE,
)

_EXISTING_THEME_STYLE_RE = re.compile(
    r"<style\b[^>]*(?:id=[\"']cinema-theme-override[\"']|data-motion-theme=[\"']1[\"'])[^>]*>[\s\S]*?</style>\s*",
    flags=re.IGNORECASE,
)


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
        "/* Motion Engine v6.1 + v4.9.4 Broadcast Safe-Area & Right-Edge Overflow Shield */\n"
        "*, *::before, *::after { box-sizing: border-box; }\n"
        "html, body {\n"
        "  max-width: 1920px;\n"
        "  max-height: 1080px;\n"
        "  overflow: hidden !important;\n"
        "  box-sizing: border-box !important;\n"
        "}\n"
        'body > *:not(style):not(script):not(canvas):not(svg):not([class*="bg"]):not([class*="backdrop"]):not([class*="vignette"]):not([class*="grain"]):not([class*="light"]) {\n'
        "  max-width: 100vw;\n"
        "  box-sizing: border-box;\n"
        "}\n"
        '.stage, .cv5-stage, #stage, .scene, main, section, [class*="grid"], [class*="panel"], [class*="card"], [class*="col"] {\n'
        "  min-width: 0;\n"
        "  max-width: 100%;\n"
        "  box-sizing: border-box;\n"
        "  overflow-wrap: break-word;\n"
        "  word-wrap: break-word;\n"
        "}\n"
        ".stage, .cv5-stage, #stage, .scene {\n"
        "  overflow: hidden !important;\n"
        "  max-width: 1920px;\n"
        "  max-height: 1080px;\n"
        "}\n"
        '[class*="panel"] > *, [class*="card"] > *, [class*="col"] > * {\n'
        "  min-width: 0;\n"
        "  max-width: 100%;\n"
        "  overflow-wrap: break-word;\n"
        "}\n"
        '[class*="right-panel"], [class*="panel-right"], [class*="side-panel"], [class*="sidebar"] {\n'
        "  max-width: calc(100vw - 64px);\n"
        "  padding-right: 28px;\n"
        "}\n"
        ".cv5-editorial-card, .cv6-depth-card, .card, .callout-card, .info-card, aside {\n"
        "  box-sizing: border-box;\n"
        "  min-width: 0;\n"
        "  max-width: calc(100vw - 64px);\n"
        "  overflow-wrap: break-word;\n"
        "  word-wrap: break-word;\n"
        "}\n"
        ".cv5-rack-fg { filter: none !important; }\n"
        "</style>"
    )


def build_motion_theme_override_style(theme_id: Any = None) -> str:
    """Returns `<style id="cinema-theme-override" ...>` with theme tokens + v4.9.4 right-edge overflow shield."""
    return build_motion_theme_css(theme_id, style_id="cinema-theme-override")


def _sharpen_heavy_entrance_blur(html_text: str) -> str:
    """Reduces heavy foreground entrance blur(>4px) to 0px while preserving backdrop-filter & ambient layers."""
    lines = html_text.splitlines(keepends=True)
    out_lines: list[str] = []

    for idx, line in enumerate(lines):
        if not re.search(r"blur\s*\(|data-rack-max-blur", line, flags=re.IGNORECASE):
            out_lines.append(line)
            continue

        prev_ctx = (
            (lines[idx - 2] if idx >= 2 else "")
            + " "
            + (lines[idx - 1] if idx >= 1 else "")
            + " "
            + line
        )
        if _AMBIENT_BLUR_EXEMPT_RE.search(prev_ctx):
            out_lines.append(line)
            continue

        updated = line

        def _repl_static(m: re.Match[str]) -> str:
            try:
                px = float(m.group(2))
            except ValueError:
                return m.group(0)
            return f"{m.group(1)}0{m.group(3)}" if px > 4.0 else m.group(0)

        updated = _STATIC_FILTER_BLUR_RE.sub(_repl_static, updated)

        def _repl_js_dynamic(m: re.Match[str]) -> str:
            try:
                px = float(m.group(1))
            except ValueError:
                return m.group(0)
            return "blur(0px)" if px > 4.0 else m.group(0)

        updated = _JS_TEMPLATE_BLUR_RE.sub(_repl_js_dynamic, updated)
        updated = _JS_CONCAT_BLUR_RE.sub(_repl_js_dynamic, updated)

        if re.search(r'data-rack-focus\s*=\s*["\']fg["\']', updated, flags=re.IGNORECASE):
            def _repl_rack(m: re.Match[str]) -> str:
                try:
                    px = float(m.group(2))
                except ValueError:
                    return m.group(0)
                return f'{m.group(1)}0{m.group(3)}' if px > 4.0 else m.group(0)

            updated = re.sub(
                r'(data-rack-max-blur\s*=\s*["\'])(\d+(?:\.\d+)?)(["\'])',
                _repl_rack,
                updated,
                flags=re.IGNORECASE,
            )

        out_lines.append(updated)

    return "".join(out_lines)


def retheme_and_sharpen_custom_html(
    html_text: str,
    theme_id: Any = None,
    *,
    template_name: str = "",
) -> str:
    """
    Belgesel Stüdyosu v4.9.3 — 0-LLM deterministic theme + 0px sharp-opening converter for custom_html scenes.
    - Strictly leaves brand_intro.html / brand_outro.html / youtube_cta_overlay.html completely untouched.
    - Remaps hardcoded legacy gold/amber & dark navy/obsidian hex + rgba() colors to the selected broadcast theme
      (preserving readable light ink colors like #F4EEE1 / #F8FAFC and DOM structure).
    - Supports clean round-trip switching across all 5 broadcast themes in a single pass.
    - Sharpen heavy foreground entrance filter: blur(>4px) declarations and dynamic JS blur interpolations to 0px.
    - Injects/replaces `<style id="cinema-theme-override" data-motion-theme="1" data-theme-id="...">`.
    """
    if not html_text or not isinstance(html_text, str):
        return html_text
    if _is_protected_brand_html(html_text, template_name):
        return html_text

    pal = resolve_motion_theme(theme_id)
    target_id = pal["id"]
    accent_rgb = _hex_to_rgb_csv(pal["accent"])
    glow_rgb = _hex_to_rgb_csv(pal["glow"])
    bg_rgb = _hex_to_rgb_csv(pal["bg"])
    surface_rgb = _hex_to_rgb_csv(pal["surface"])

    # Remove any previous injected override block before remapping so theme switches stay clean & idempotent
    out = _EXISTING_THEME_STYLE_RE.sub("", html_text)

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

    if hex_map:
        hex_pattern = re.compile(
            r"(?<![0-9a-fA-F])(" + "|".join(re.escape(k) for k in hex_map.keys()) + r")(?![0-9a-fA-F])",
            flags=re.IGNORECASE,
        )
        out = hex_pattern.sub(lambda m: hex_map[m.group(1).lower()], out)

    if rgb_map:
        def _repl_rgb(m: re.Match[str]) -> str:
            fn_name = m.group(1)
            tup = (int(m.group(2)), int(m.group(3)), int(m.group(4)))
            mapped = rgb_map.get(tup)
            if not mapped:
                return m.group(0)
            alpha_part = m.group(5) or ""
            return f"{fn_name}({mapped}{alpha_part})"

        out = _RGB_CALL_RE.sub(_repl_rgb, out)

    # Sharpen heavy entrance blur(>4px) -> 0px
    out = _sharpen_heavy_entrance_blur(out)

    # Inject `<style id="cinema-theme-override">` with full theme variables + v4.9.4 overflow shield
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

    return out

