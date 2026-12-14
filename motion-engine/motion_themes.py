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


def build_motion_theme_css(theme_id: Any = None) -> str:
    pal = resolve_motion_theme(theme_id)
    return (
        f'<style data-motion-theme="1" data-theme-id="{pal["id"]}">\n'
        ":root {\n"
        f'  --theme-bg: {pal["bg"]};\n'
        f'  --theme-surface: {pal["surface"]};\n'
        f'  --theme-accent: {pal["accent"]};\n'
        f'  --theme-accent-2: {pal["accent2"]};\n'
        f'  --theme-paper: {pal["paper"]};\n'
        f'  --theme-ink: {pal["ink"]};\n'
        f'  --theme-muted: {pal["muted"]};\n'
        f'  --theme-glow: {pal["glow"]};\n'
        f'  --cv5-bg-obsidian: {pal["bg"]};\n'
        f'  --cv5-bg-slate: {pal["surface"]};\n'
        f'  --cv5-bg-parchment: {pal["paper"]};\n'
        f'  --cv5-accent: {pal["accent"]};\n'
        f'  --cv5-accent-bright: {pal["accent2"]};\n'
        f'  --cv5-ink-primary: {pal["ink"]};\n'
        f'  --cv5-ink-muted: {pal["muted"]};\n'
        "}\n"
        "/* Motion Engine v6.1 Broadcast Safe-Area & Right/Bottom Overflow Shield */\n"
        "html, body { box-sizing: border-box; overflow: hidden !important; }\n"
        ".cv5-stage, .stage, #stage { box-sizing: border-box; overflow: hidden !important; max-width: 1920px; max-height: 1080px; }\n"
        ".cv5-editorial-card, .cv6-depth-card, .card, .callout-card, .info-card, aside {\n"
        "  box-sizing: border-box;\n"
        "  max-width: calc(1920px - 96px);\n"
        "  overflow-wrap: break-word;\n"
        "  word-wrap: break-word;\n"
        "}\n"
        ".cv5-rack-fg { filter: none !important; }\n"
        "</style>"
    )
