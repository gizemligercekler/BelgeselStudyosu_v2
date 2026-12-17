#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v5.0.1 — Sinema-Kalitesi Volumetrik VFX Motoru & Deterministik Atmosfer Siniflandirici
---------------------------------------------------------------------------------------------------------
- Yalnizca standart Python + FFmpeg (Playwright/Chrome yok, ucuncu parti kutuphane yok, 0 random, 0 LLM).
- %100 evrensel cok-turlu tasarim (tarih, din, mitoloji, bilim, siyaset, haber, roman).
- Infografik / ozel HTML / marka kliplerine ASLA gorsel efekt uygulamaz.
- 6 Sinema-Kalitesi Volumetrik Profil (`lightning`, `rain`, `smoke`, `embers`, `mist_wind`, `god_rays`)
  + tam geriye donuk uyumlu klasik profiller (`fire`, `storm`, `wind`, `temple`, `sea`, `river`, `crowd`).
- Ortam sesleri icin ASLA sentetik ses uretmez; yalnizca gercek lokal `sfx-library/ambience/` (ve yedek `sfx-library/`)
  dosyalarini tarar.
"""
from __future__ import annotations

import math
import os
from pathlib import Path
import re
import subprocess
import unicodedata

# ---------------------------------------------------------------------------
# Public Constants & Configuration
# ---------------------------------------------------------------------------

FX_CACHE_VERSION = "v525"
FX_WIDTH = 960
FX_HEIGHT = 540
FX_FPS = 30
FX_DURATION_SEC = 6.0
FX_TOTAL_FRAMES = int(round(FX_DURATION_SEC * FX_FPS))  # 180 frames seamless periodic loop

ALL_AMBIENCE_PROFILES: tuple[str, ...] = (
    "lightning",
    "rain",
    "smoke",
    "embers",
    "mist_wind",
    "god_rays",
    "fire",
    "sea",
    "river",
    "storm",
    "wind",
    "temple",
    "crowd",
)

# Canonical 7 local ambience audio discovery slots (keeps discover_ambience_library 100% deterministic & compatible)
_AMBIENCE_DISCOVERY_ORDER: tuple[str, ...] = (
    "lightning",
    "fire",
    "sea",
    "river",
    "storm",
    "wind",
    "temple",
    "crowd",
)

# Fallback mapping so new visual VFX profiles reuse real local ambience audio seamlessly
_AMBIENCE_AUDIO_FALLBACK: dict[str, str] = {
    "rain": "storm",
    "embers": "fire",
    "mist_wind": "wind",
    "god_rays": "temple",
    "smoke": "temple",
}

VISUAL_FX_PROFILES: tuple[str, ...] = (
    "lightning",
    "rain",
    "smoke",
    "embers",
    "mist_wind",
    "god_rays",
    "fire",
    "temple",
    "wind",
    "storm",
    "sea",
    "river",
)
VALID_FX_OVERRIDE_PROFILES: tuple[str, ...] = (
    "lightning",
    "rain",
    "smoke",
    "embers",
    "mist_wind",
    "god_rays",
)
MAX_SCENE_VISUAL_FX_LAYERS: int = 3
VALID_ATMOSPHERE_TAGS: frozenset[str] = frozenset(ALL_AMBIENCE_PROFILES) | frozenset({"none"})
VALID_FX_INTENSITIES: tuple[str, ...] = ("off", "subtle", "vivid")

EXCLUDED_VISUAL_TEMPLATES: frozenset[str] = frozenset({
    "custom_html",
    "data_chart",
    "route_map",
    "empire_map",
    "timeline_bar",
    "highlighter_doc",
    "split_compare",
    "brand_intro",
    "brand_outro",
})

REAL_AUDIO_EXTS: frozenset[str] = frozenset({".mp3", ".wav", ".ogg", ".m4a", ".flac"})

# v5.2.5 Calibrated cinema screen-blend opacities: H.264 5 Mbps resilient & boosted smoke clarity (0.38 / 0.56)
PROFILE_OPACITY: dict[str, dict[str, float]] = {
    "lightning": {"subtle": 0.50, "vivid": 0.72},
    "rain": {"subtle": 0.56, "vivid": 0.82},
    "smoke": {"subtle": 0.38, "vivid": 0.56},
    "embers": {"subtle": 0.36, "vivid": 0.54},
    "mist_wind": {"subtle": 0.28, "vivid": 0.44},
    "god_rays": {"subtle": 0.34, "vivid": 0.52},
    "fire": {"subtle": 0.24, "vivid": 0.38},
    "temple": {"subtle": 0.22, "vivid": 0.35},
    "wind": {"subtle": 0.20, "vivid": 0.32},
    "storm": {"subtle": 0.48, "vivid": 0.72},
    "sea": {"subtle": 0.16, "vivid": 0.26},
    "river": {"subtle": 0.16, "vivid": 0.26},
}

# v4.4-A Refined, non-fatiguing ambience levels & breathing-room policy
AMBIENCE_DEFAULT_DB: float = -30.0
AMBIENCE_PROFILE_DB: dict[str, float] = {
    "lightning": -29.0,
    "rain": -30.0,
    "smoke": -31.0,
    "embers": -31.0,
    "mist_wind": -30.0,
    "god_rays": -31.0,
    "fire": -31.0,
    "crowd": -34.0,
    "sea": -30.0,
    "river": -30.0,
    "storm": -30.0,
    "wind": -30.0,
    "temple": -30.0,
}
AMBIENCE_COOLDOWN_SEC: float = 20.0
AMBIENCE_MAX_COVERAGE_RATIO: float = 0.40


def get_ambience_profile_db(profile: str) -> float:
    """Returns the refined v4.4-A default ambience volume (dB) for a given profile."""
    return float(AMBIENCE_PROFILE_DB.get(str(profile or "").strip().lower(), AMBIENCE_DEFAULT_DB))


# Local ambience filename/folder prefixes (ASCII-normalized lowercase stems)
AMBIENCE_PROFILE_PREFIXES: dict[str, tuple[str, ...]] = {
    "lightning": ("thunder", "lightning", "simsek", "yildirim", "storm"),
    "fire": ("fire", "ates", "flame", "torch", "ember"),
    "sea": ("sea", "ocean", "waves", "deniz", "seagull", "marti"),
    "river": ("river", "water", "stream", "nehir"),
    "storm": ("storm", "rain", "thunder", "firtina", "yagmur"),
    "wind": ("wind", "desert", "steppe", "ruzgar", "mist"),
    "temple": ("temple", "sanctuary", "room_tone", "tapinak", "smoke", "incense"),
    "crowd": ("crowd", "city", "market", "bazaar", "kalabalik", "sehir"),
    "rain": ("rain", "yagmur", "saganak", "drizzle"),
    "smoke": ("smoke", "incense", "buhur", "duman"),
    "embers": ("ember", "fire", "ates", "kor"),
    "mist_wind": ("mist", "fog", "wind", "ruzgar", "sis"),
    "god_rays": ("temple", "sanctuary", "room_tone", "cathedral"),
}

# Tie-breaker specificity priority (higher specificity wins equal scores)
_PROFILE_TIE_PRIORITY: dict[str, int] = {
    "lightning": 13,
    "rain": 12,
    "embers": 11,
    "smoke": 10,
    "god_rays": 9,
    "mist_wind": 8,
    "storm": 7,
    "fire": 6,
    "river": 5,
    "sea": 4,
    "temple": 3,
    "crowd": 2,
    "wind": 1,
}

# Turkish + English ASCII-folded regex patterns (pattern, weight)
# v4.4-A + v5.0.1: Concrete, high-precision visual cues only
_CLASSIFIER_RULES: dict[str, tuple[tuple[re.Pattern[str], int], ...]] = {
    "lightning": (
        (re.compile(r"\bgok\s+gurultu\w*\b"), 5),
        (re.compile(r"\bgok\s+gurle\w*\b"), 5),
        (re.compile(r"\b(simsek\w*|yildirim\w*)\b"), 5),
        (re.compile(r"\b(lightning\w*|thunderbolt\w*|thunderstorm\w*|thunder\w*)\b"), 5),
    ),
    "rain": (
        (re.compile(r"\b(saganak\s+yagmur\w*|yagmur\s+damla\w*|yagan\s+yagmur\w*|ince\s+yagmur\w*)\b"), 5),
        (re.compile(r"\b(heavy\s+rain|gentle\s+rain|falling\s+rain|rainfall|raindrop\w*|downpour\w*|drizzle\w*)\b"), 5),
        (re.compile(r"\b(yagmur\w*|saganak\w*|rain(?:ing|y)?)\b"), 4),
    ),
    "smoke": (
        (re.compile(r"\b(buhur\w*|tutsu\w*|buhurdan\w*|duman\s+bulut\w*|yukselen\s+duman\w*|sunak\s+duman\w*)\b"), 5),
        (re.compile(r"\b(incense\w*|censer\w*|rising\s+smoke|curling\s+smoke|smoke\s+plume\w*|ritual\s+smoke|battlefield\s+smoke)\b"), 5),
        (re.compile(r"\b(duman\w*|smoke\w*|smoky)\b"), 3),
    ),
    "embers": (
        (re.compile(r"\b(ucusan\s+kor\w*|kor\s+yagmur\w*|kivilcim\w*|sicak\s+kor\w*|yanan\s+kivilcim\w*)\b"), 5),
        (re.compile(r"\b(flying\s+embers?|glowing\s+embers?|floating\s+sparks?|burning\s+embers?|cinders?|sparks?\s+rising)\b"), 5),
        (re.compile(r"\b(embers?|sparks?)\b"), 4),
    ),
    "mist_wind": (
        (re.compile(r"\b(suruklenen\s+sis\w*|sis\s+bulut\w*|sisli\s+(?:dag|tepe|vadi|harabe)\w*|toz\s+bulut\w*|kum\s+firtina\w*)\b"), 5),
        (re.compile(r"\b(drifting\s+mist|swirling\s+mist|rolling\s+fog|misty\s+(?:mountain|valley|ruins?|hill\w*)|sandstorm\w*|dust\s+(?:storm|cloud\w*|wind))\b"), 5),
        (re.compile(r"\b(sisli\w*|puslu\w*|misty|foggy|mist|fog)\b"), 3),
    ),
    "god_rays": (
        (re.compile(r"\b(gok\s+isig\w*|isik\s+huzme\w*|ilahi\s+isik\w*|isik\s+demet\w*|vahiy\s+isig\w*|gunes\s+huzme\w*)\b"), 5),
        (re.compile(r"\b(god\s*rays?|light\s+shafts?|sunbeams?|sunrays?|shafts?\s+of\s+light|heavenly\s+light|divine\s+light|volumetric\s+light|cathedral\s+light)\b"), 5),
        (re.compile(r"\b(huzme\w*|celestial\s+rays?)\b"), 4),
    ),
    "fire": (
        (re.compile(r"\bsunak\s+ates\w*\b"), 4),
        (re.compile(r"\baltar\s+fire\w*\b"), 4),
        (re.compile(r"\b(yanan\s+ocak\w*|ates\s+ocag\w*|ocak\s+ates\w*|ates\s+basi\w*|yanan\s+ates\w*)\b"), 4),
        (re.compile(r"\b(campfire|bonfire|wildfire|hearth\s+fire|firepit|blazing\s+fire)\b"), 4),
        (re.compile(r"\b(torch(?:es|light)?|flame\w*)\b"), 3),
        (re.compile(r"\b(ates(?:i|in|e|te|ten|ler\w*|li)?|mesale\w*|alev\w*|yangin\w*)\b"), 3),
        (re.compile(r"\b(yanan\s+kor\w*|kor\s+alev\w*|koz(?:ler\w*|de|u)?)\b"), 3),
    ),
    "storm": (
        (re.compile(r"\b(firtina\w*|storm\w*|tempest\w*)\b"), 4),
    ),
    "river": (
        (re.compile(r"\bvadi\s+suyu\w*\b"), 4),
        (re.compile(r"\b(firat\w*|dicle\w*|euphrates|tigris)\b"), 4),
        (re.compile(r"\b(nehir\w*|nehr\w*|irmak\w*|irmag\w*|akarsu\w*|havza\w*)\b"), 3),
        (re.compile(r"\b(river\w*|stream\w*|creek\w*|brook\w*)\b"), 3),
        (re.compile(r"\bdere(?:si|de|ye|den|ler\w*|nin|yi)?\b"), 2),
    ),
    "sea": (
        (re.compile(r"\b(deniz\w*|okyanus\w*|sahil\w*|liman\w*|marti\w*|dalga\w*)\b"), 3),
        (re.compile(r"\b(ocean\w*|coast\w*|waves?|harbou?r\w*|seagull\w*|maritime)\b"), 3),
        (re.compile(r"\bseas?\b"), 3),
        (re.compile(r"\b(akdeniz\w*|karadeniz\w*|ege\s+deniz\w*|mediterranean|fenike\s+deniz\w*|phoenician\s+sea)\b"), 4),
        (re.compile(r"\bada(?:si|da|ya|dan|lar\w*|nin)?\b"), 2),
        (re.compile(r"\bkiyi\w*\b"), 1),
    ),
    "temple": (
        (re.compile(r"\bkutsal\s+alan\w*\b"), 4),
        (re.compile(r"\b(tapinak\w*|tapinag\w*|ibadethane\w*|magara\w*|katedral\w*|sinagog\w*|kilise\w*|mabed\w*|mabet\w*)\b"), 3),
        (re.compile(r"\bcami(?:i|si|de|ye|ler\w*|nin)?\b"), 3),
        (re.compile(r"\b(temple\w*|sanctuar\w*|cathedral\w*|mosque\w*|cave\w*|shrine\w*)\b"), 3),
        (re.compile(r"\b(sunak\w*|altar\w*)\b"), 2),
    ),
    "crowd": (
        (re.compile(r"\b(carsi\w*|pazar\w*|kalabalik\w*|kalabalig\w*|meydan\w*|meclis\w*|parlamento\w*|sokak\w*|sokag\w*|miting\w*)\b"), 3),
        (re.compile(r"\b(sehir\w*|sehr\w*)\b"), 2),
        (re.compile(r"\b(market\w*|bazaar\w*|city|cities|crowd\w*|parliament\w*|agora|plaza|protest\w*)\b"), 3),
    ),
    "wind": (
        (re.compile(r"\b(bozkir\w*|col(?:de|un|u|ler\w*|e|den)?|plato\w*|ruzgar\w*)\b"), 3),
        (re.compile(r"\b(steppe\w*|desert\w*|plateau\w*|mountain\w*|wind(?:y|s)?)\b"), 3),
        (re.compile(r"\bdag(?:i|da|dan|a|lar\w*|lik\w*|in)?\b"), 2),
        (re.compile(r"\btepe(?:si|de|ye|den|ler\w*|nin)?\b"), 2),
        (re.compile(r"\bkum(?:u|da|dan|lar\w*|sal\w*|firtina\w*)?\b"), 2),
        (re.compile(r"\b(antik\s+kalinti\w*|harabe\w*|ruins?)\b"), 1),
    ),
}

# v4.4-A + v5.0.1 Negative Context Shield
_NEGATIVE_CONTEXT_RULES: dict[str, re.Pattern[str]] = {
    "lightning": re.compile(
        r"\b("
        r"simsek\s+yok\w*|yildirim\s+yok\w*|firtina\s+yok\w*|yagmur\s+yok\w*|"
        r"no\s+lightning|no\s+thunder|no\s+storm|metafor\w*|mecaz\w*|yazi\s+yok\w*"
        r")\b"
    ),
    "rain": re.compile(
        r"\b("
        r"yagmur\s+yok\w*|firtina\s+yok\w*|kuru(?:mus\w*|luk\w*)?|kurak\w*|"
        r"no\s+rain|no\s+storm|dry\s+(?:climate|land|earth|stone|air|weather)|"
        r"metafor\w*|mecaz\w*|yazi\s+yok\w*"
        r")\b"
    ),
    "smoke": re.compile(
        r"\b("
        r"duman\s+yok\w*|no\s+smoke|sonmus\w*|soguk\s+ocak\w*|ocak\s+iz\w*|"
        r"extinguished|cold\s+hearth|metafor\w*|mecaz\w*|yazi\s+yok\w*"
        r")\b"
    ),
    "embers": re.compile(
        r"\b("
        r"sonmus\w*|ocak\s+iz\w*|eski\s+ocak\w*|soguk\s+ocak\w*|kalinti\s+ocak\w*|"
        r"kul(?:u|un|ler\w*|de|den|e)?|ates\s+yok\w*|alev\s+yok\w*|kor\s+yok\w*|"
        r"no\s+fire|no\s+embers|extinguished|cold\s+hearth|hearth\s+traces?|ash(?:es)?|"
        r"metafor\w*|mecaz\w*|yazi\s+yok\w*"
        r")\b"
    ),
    "fire": re.compile(
        r"\b("
        r"sonmus\w*|ocak\s+iz\w*|eski\s+ocak\w*|soguk\s+ocak\w*|kalinti\s+ocak\w*|"
        r"kul(?:u|un|ler\w*|de|den|e)?|ates\s+yok\w*|alev\s+yok\w*|mesale\s+yok\w*|"
        r"no\s+fire|no\s+flame|extinguished|cold\s+hearth|hearth\s+traces?|ash(?:es)?|"
        r"metafor\w*|mecaz\w*|yazi\s+yok\w*"
        r")\b"
    ),
    "storm": re.compile(
        r"\b("
        r"yagmur\s+yok\w*|firtina\s+yok\w*|kuru(?:mus\w*|luk\w*)?|kurak\w*|"
        r"no\s+rain|no\s+storm|dry\s+(?:climate|land|earth|stone|air|weather)|"
        r"metafor\w*|mecaz\w*|yazi\s+yok\w*"
        r")\b"
    ),
}
_GENERAL_METAPHOR_RE = re.compile(r"\b(metafor\w*|mecaz\w*|simgesel\w*|yazi\s+yok\w*)\b")

_SEA_WATER_HINT_RE = re.compile(
    r"\b(deniz\w*|okyanus\w*|sahil\w*|liman\w*|marti\w*|dalga\w*|akdeniz\w*|karadeniz\w*|ege|"
    r"sea|seas|ocean\w*|coast\w*|waves?|harbou?r\w*|seagull\w*|island\w*|mediterranean|maritime)\b"
)
_RIVER_WATER_HINT_RE = re.compile(
    r"\b(nehir\w*|nehr\w*|firat\w*|dicle\w*|irmak\w*|irmag\w*|akarsu\w*|havza\w*|vadi|"
    r"dere(?:si|de|ye|den|ler\w*)?|river\w*|euphrates|tigris|stream\w*|creek\w*|brook\w*|valley)\b"
)


# ---------------------------------------------------------------------------
# Normalization & Scene Classification (0 LLM, 100% Deterministic)
# ---------------------------------------------------------------------------

def normalize_tr_ascii(text: str) -> str:
    """Normalizes Turkish + English text to clean lowercase ASCII for deterministic matching."""
    if not text:
        return ""
    s = (
        text.replace("\u0130", "i")
        .replace("I", "i")
        .replace("\u0131", "i")
        .replace("\u011e", "g")
        .replace("\u011f", "g")
        .replace("\u00dc", "u")
        .replace("\u00fc", "u")
        .replace("\u015e", "s")
        .replace("\u015f", "s")
        .replace("\u00d6", "o")
        .replace("\u00f6", "o")
        .replace("\u00c7", "c")
        .replace("\u00e7", "c")
        .replace("\u00c2", "a")
        .replace("\u00e2", "a")
        .replace("\u00ce", "i")
        .replace("\u00ee", "i")
        .replace("\u00db", "u")
        .replace("\u00fb", "u")
    )
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode("ascii")
    return s.lower()


def _iter_scene_dicts(scene: dict | None) -> list[dict]:
    """Returns [scene, scene['raw']] when present, filtering non-dicts."""
    out: list[dict] = []
    if isinstance(scene, dict):
        out.append(scene)
        raw = scene.get("raw")
        if isinstance(raw, dict):
            out.append(raw)
    return out


def is_excluded_atmosphere_scene(scene: dict | None) -> bool:
    """
    Returns True if the scene is an infographic, custom HTML, data chart, route map,
    timeline bar, highlighter doc, split compare, or brand intro/outro — these MUST
    ALWAYS stay 100% crisp with profile `'none'`.
    """
    for d in _iter_scene_dicts(scene):
        for key in (
            "motionTemplate",
            "motion_template",
            "template",
            "visualType",
            "visual_type",
            "mediaType",
            "media_type",
            "fit_strategy",
            "fitStrategy",
        ):
            val = d.get(key)
            if isinstance(val, str) and val.strip().lower() in EXCLUDED_VISUAL_TEMPLATES:
                return True
        if bool(d.get("is_brand")):
            return True
        for html_key in ("customHtmlPath", "custom_html_path", "inlineHtml", "inline_html"):
            hv = d.get(html_key)
            if isinstance(hv, str) and hv.strip():
                return True
        ms = d.get("motionSpec")
        if isinstance(ms, dict):
            tmpl = str(ms.get("template") or "").strip().lower()
            if tmpl in EXCLUDED_VISUAL_TEMPLATES:
                return True
            if str(ms.get("customHtmlPath") or "").strip() or str(ms.get("inlineHtml") or "").strip():
                return True
    return False


def is_brand_packaging_scene(scene: dict | None) -> bool:
    """Returns True strictly for brand intro/outro packaging scenes that must never get VFX overlays."""
    for d in _iter_scene_dicts(scene):
        if bool(d.get("is_brand")):
            return True
        for key in ("template", "visualType", "visual_type", "mediaType", "media_type", "fit_strategy", "fitStrategy"):
            val = d.get(key)
            if isinstance(val, str) and val.strip().lower() in ("brand_intro", "brand_outro"):
                return True
        ms = d.get("motionSpec")
        if isinstance(ms, dict):
            tmpl = str(ms.get("template") or "").strip().lower()
            if tmpl in ("brand_intro", "brand_outro"):
                return True
    return False


def _normalize_filename_tokens(raw_name: str) -> str:
    """Extracts human-readable tokens from a relative filename/label (e.g. `media/04_night_torch.png`)."""
    s = str(raw_name or "").strip()
    if not s:
        return ""
    stem = Path(s).stem
    cleaned = re.sub(r"[^A-Za-z0-9\u00C0-\u024F\u0100-\u017F]+", " ", stem).strip()
    return cleaned


_STOCK_PROVIDER_RE = re.compile(
    r"(?:^|[^a-z0-9])(?:pexels|pixabay|wikimedia)(?:$|[^a-z0-9])",
    re.IGNORECASE,
)


def is_stock_media_scene(scene: dict | None) -> bool:
    """
    v5.1.1 Stock Media Shield:
    Returns True when the scene displays a real stock video/image (`stock_video`/`stock_image`)
    or has Pexels/Pixabay/Wikimedia provenance in `candidatesUsed`, `videoClips`, or `filename`.
    For stock scenes, unused planner `imagePrompt` and `stockQueries` MUST NEVER trigger
    physical fire/water/nature atmosphere profiles.
    """
    for d in _iter_scene_dicts(scene):
        for mt_key in ("mediaType", "media_type"):
            mt = str(d.get(mt_key) or "").strip().lower()
            if mt in ("stock_video", "stock_image"):
                return True
        cands = d.get("candidatesUsed")
        if isinstance(cands, list):
            for c in cands:
                if not isinstance(c, dict):
                    continue
                probe = " ".join(
                    str(c.get(k) or "")
                    for k in ("source", "provider", "id", "filename", "sourceFile")
                )
                if probe and _STOCK_PROVIDER_RE.search(probe):
                    return True
        for vc_key in ("videoClips", "video_clips"):
            clips = d.get(vc_key)
            if isinstance(clips, list):
                for clip in clips:
                    if not isinstance(clip, dict):
                        continue
                    probe = " ".join(
                        str(clip.get(k) or "")
                        for k in ("source", "path", "sourceFile")
                    )
                    if probe and _STOCK_PROVIDER_RE.search(probe):
                        return True
        file_probe = " ".join(
            str(d.get(k) or "")
            for k in ("filename", "sourceFile", "file")
        )
        if file_probe and _STOCK_PROVIDER_RE.search(file_probe):
            return True
    return False


def _collect_scene_text_buckets(scene: dict | None) -> tuple[str, str]:
    """
    Collects `(visual_text, narration_text)` from both parsed and raw scene dicts.
    Visual/prompt/title/filename cues take strict precedence over narration text.
    v5.1.1: For `stock_video` / `stock_image` (or Pexels/Pixabay/Wikimedia) scenes,
    unused `imagePrompt` / `visualPrompt` / `visualDescription` / `stockQueries` are
    strictly ignored; only real chosen stock metadata (`candidatesUsed[].title`,
    `videoClips`, filename) and `cleanTitle` are inspected.
    """
    visual_parts: list[str] = []
    narration_parts: list[str] = []
    stock_scene = is_stock_media_scene(scene)

    for d in _iter_scene_dicts(scene):
        if not stock_scene:
            for k in (
                "visualPrompt",
                "visual_prompt",
                "imagePrompt",
                "image_prompt",
                "visualDescription",
                "visual_description",
                "stockQuery",
                "stock_query",
            ):
                v = d.get(k)
                if isinstance(v, str) and v.strip():
                    visual_parts.append(v.strip())
            sq = d.get("stockQueries")
            if isinstance(sq, list):
                for item in sq:
                    if isinstance(item, str) and item.strip():
                        visual_parts.append(item.strip())

        for k in ("title", "cleanTitle", "clean_title"):
            v = d.get(k)
            if isinstance(v, str) and v.strip():
                visual_parts.append(v.strip())

        cands = d.get("candidatesUsed")
        if isinstance(cands, list):
            for c in cands:
                if not isinstance(c, dict):
                    continue
                ct = c.get("title")
                if isinstance(ct, str) and ct.strip():
                    visual_parts.append(ct.strip())
                ctags = c.get("tags")
                if isinstance(ctags, list):
                    for tag in ctags:
                        if isinstance(tag, str) and tag.strip():
                            visual_parts.append(tag.strip())
                for cfk in ("filename", "sourceFile"):
                    cfv = c.get(cfk)
                    if isinstance(cfv, str) and cfv.strip():
                        tok = _normalize_filename_tokens(cfv)
                        if tok:
                            visual_parts.append(tok)

        for vc_key in ("videoClips", "video_clips"):
            clips = d.get(vc_key)
            if isinstance(clips, list):
                for clip in clips:
                    if not isinstance(clip, dict):
                        continue
                    clt = clip.get("title")
                    if isinstance(clt, str) and clt.strip():
                        visual_parts.append(clt.strip())
                    for clfk in ("path", "sourceFile"):
                        clfv = clip.get(clfk)
                        if isinstance(clfv, str) and clfv.strip():
                            tok = _normalize_filename_tokens(clfv)
                            if tok:
                                visual_parts.append(tok)

        mm = d.get("mediaMeta")
        if isinstance(mm, dict):
            for mk in ("title", "description", "category"):
                mv = mm.get(mk)
                if isinstance(mv, str) and mv.strip():
                    visual_parts.append(mv.strip())
            mtags = mm.get("tags")
            if isinstance(mtags, list):
                for tag in mtags:
                    if isinstance(tag, str) and tag.strip():
                        visual_parts.append(tag.strip())
            mf = mm.get("filename")
            if isinstance(mf, str) and mf.strip():
                tok = _normalize_filename_tokens(mf)
                if tok:
                    visual_parts.append(tok)

        for fk in ("filename", "sourceFile", "file", "label"):
            fv = d.get(fk)
            if isinstance(fv, str) and fv.strip():
                tok = _normalize_filename_tokens(fv)
                if tok:
                    visual_parts.append(tok)

        for k in ("narration", "matchedExcerpt", "matched_excerpt", "transcriptSnippet", "transcript_snippet", "text"):
            v = d.get(k)
            if isinstance(v, str) and v.strip():
                narration_parts.append(v.strip())

    return (
        normalize_tr_ascii(" ".join(visual_parts)),
        normalize_tr_ascii(" ".join(narration_parts)),
    )


def get_scene_atmosphere_fx_override(scene: dict | None) -> str:
    """
    v5.0.9: Extracts the explicit per-scene `atmosphereFxOverride` directive with strict precedence.
    Returns:
      - `'none'` when explicitly disabled (`'none'` or `'off'`)
      - One of `VALID_FX_OVERRIDE_PROFILES` (`lightning|rain|smoke|embers|mist_wind|god_rays`) when manually forced
      - `'auto'` otherwise (defer to automatic classification).
    """
    for d in _iter_scene_dicts(scene):
        for key in ("atmosphereFxOverride", "atmosphere_fx_override"):
            raw = d.get(key)
            if isinstance(raw, str) and raw.strip():
                norm = normalize_tr_ascii(raw.strip())
                if norm in ("none", "off"):
                    return "none"
                if norm in VALID_FX_OVERRIDE_PROFILES:
                    return norm
                if norm == "auto":
                    return "auto"
    return "auto"


def get_scene_atmosphere_fx_layers(scene: dict | None) -> list[str] | None:
    """
    v5.1.4: Extracts explicit multi-layer `atmosphereFxLayers` (`list[str]`, max 3 valid `VISUAL_FX_PROFILES`).
    Returns:
      - `list[str]` (possibly empty `[]` if explicitly set empty) when `atmosphereFxLayers` key is present as a list/tuple
      - `None` when not present (defer to `atmosphereFxOverride` / auto-classification).
    """
    for d in _iter_scene_dicts(scene):
        for key in ("atmosphereFxLayers", "atmosphere_fx_layers"):
            raw = d.get(key)
            if isinstance(raw, (list, tuple)):
                cleaned: list[str] = []
                seen: set[str] = set()
                for item in raw:
                    if not isinstance(item, str) or not item.strip():
                        continue
                    norm = normalize_tr_ascii(item.strip())
                    if norm not in VISUAL_FX_PROFILES or norm in seen:
                        continue
                    seen.add(norm)
                    cleaned.append(norm)
                    if len(cleaned) >= MAX_SCENE_VISUAL_FX_LAYERS:
                        break
                return cleaned
    return None


def is_scene_effects_confidence_rejected(scene: dict | None) -> bool:
    """
    v5.2.3: Returns True when the planner explicitly marked `effectsConfidence` as
    `'medium'` or `'low'` (only `'high'` or omitted passes the 100%-certainty shield).
    """
    for d in _iter_scene_dicts(scene):
        for key in ("effectsConfidence", "effects_confidence"):
            raw = d.get(key)
            if isinstance(raw, str) and raw.strip():
                norm = raw.strip().lower()
                if norm in ("low", "medium"):
                    return True
    return False


def get_scene_planned_visual_fx(scene: dict | None) -> list[str]:
    """
    v5.2.0 + v5.2.3: Extracts explicit `plannedVisualFx` / `planned_visual_fx` profiles (max 3).
    Returns `[]` if `effectsConfidence` is `'medium'` or `'low'`.
    """
    if is_scene_effects_confidence_rejected(scene):
        return []
    for d in _iter_scene_dicts(scene):
        for key in ("plannedVisualFx", "planned_visual_fx"):
            raw = d.get(key)
            if isinstance(raw, (list, tuple)):
                cleaned: list[str] = []
                seen: set[str] = set()
                for item in raw:
                    if not isinstance(item, str) or not item.strip():
                        continue
                    norm = normalize_tr_ascii(item.strip())
                    if norm not in VISUAL_FX_PROFILES or norm in seen:
                        continue
                    seen.add(norm)
                    cleaned.append(norm)
                    if len(cleaned) >= MAX_SCENE_VISUAL_FX_LAYERS:
                        break
                return cleaned
    return []


def resolve_scene_atmosphere_fx_profiles(
    scene: dict | None,
    intensity: str = "subtle",
    strict_planned_only: bool = True,
    allow_explicit_on_motion: bool = False,
) -> list[str]:
    """
    v5.2.4: Resolves ALL simultaneous visual Atmosphere VFX profiles (max 3) for a scene.
    Strict priority (`strict_planned_only=True` default):
      1. Global `intensity == 'off'` -> `[]`
      2. Brand intro/outro packaging scenes -> `[]` (always protected)
      3. When `allow_explicit_on_motion=False`, excluded infographic/custom HTML templates -> `[]`
         When `allow_explicit_on_motion=True` (used by render_v2.py), explicit `atmosphereFxLayers`,
         `atmosphereFxOverride`, and `plannedVisualFx` work on ALL scene types including
         `motion_graphic` and `custom_html`.
      4. Non-empty `atmosphereFxLayers` -> deduplicated valid `VISUAL_FX_PROFILES` (max 3)
      5. `atmosphereFxOverride == 'none' | 'off'` (with no layers) -> `[]` (blocks all auto-detection)
      6. `atmosphereFxOverride` in 6 cinema profiles -> `[override]`
      7. Explicit `plannedVisualFx` (only if `effectsConfidence` is NOT `'medium'`/`'low'`) -> max 3
      8. If `strict_planned_only` is True -> `[]` (never guess from prompt/narration/theme!)
      9. Otherwise (opt-in `strict_planned_only=False`) -> `[classify_scene_atmosphere(scene)]`.
    """
    if normalize_fx_intensity(intensity) == "off":
        return []
    if not isinstance(scene, dict):
        return []
    if is_brand_packaging_scene(scene):
        return []
    if not allow_explicit_on_motion and is_excluded_atmosphere_scene(scene):
        return []

    layers = get_scene_atmosphere_fx_layers(scene)
    if layers:
        return layers

    override = get_scene_atmosphere_fx_override(scene)
    if override == "none":
        return []
    if override in VALID_FX_OVERRIDE_PROFILES:
        return [override]

    planned = get_scene_planned_visual_fx(scene)
    if planned:
        return planned

    if strict_planned_only or is_excluded_atmosphere_scene(scene):
        return []

    prof = classify_scene_atmosphere(scene)
    return [prof] if prof in VISUAL_FX_PROFILES else []


def resolve_scene_atmosphere_fx_profile(
    scene: dict | None,
    global_mode: str = "subtle",
    strict_planned_only: bool = True,
    allow_explicit_on_motion: bool = False,
) -> str | None:
    """
    v5.0.9 + v5.2.4 backward-compatible primary visual Atmosphere VFX profile resolver.
    Returns the primary (first) profile from `resolve_scene_atmosphere_fx_profiles`, or `None`.
    """
    profiles = resolve_scene_atmosphere_fx_profiles(
        scene,
        intensity=global_mode,
        strict_planned_only=strict_planned_only,
        allow_explicit_on_motion=allow_explicit_on_motion,
    )
    return profiles[0] if profiles else None


def classify_scene_atmosphere(scene: dict | None) -> str:
    """
    Universal 0-LLM deterministic atmosphere classifier (v5.1.4 multi-layer + v5.0.9 override + v5.0.1 strict visual-first + negative shield).
    Returns one of:
      `'lightning' | 'rain' | 'smoke' | 'embers' | 'mist_wind' | 'god_rays' |
       'fire' | 'sea' | 'river' | 'storm' | 'wind' | 'temple' | 'crowd' | 'none'`.
    """
    if not isinstance(scene, dict):
        return "none"

    if is_excluded_atmosphere_scene(scene):
        return "none"

    # 0) v5.1.4 multi-layer & v5.0.9 strict per-scene manual override precedence
    layers = get_scene_atmosphere_fx_layers(scene)
    if layers:
        return layers[0]

    override = get_scene_atmosphere_fx_override(scene)
    if override == "none":
        return "none"
    if override in VALID_FX_OVERRIDE_PROFILES:
        return override

    visual_text, narration_text = _collect_scene_text_buckets(scene)
    combined_text = f"{visual_text} {narration_text}".strip()

    # 1) Honor explicit manual/planner atmosphereTag first
    for d in _iter_scene_dicts(scene):
        for tag_key in ("atmosphereTag", "atmosphere_tag", "atmosphere"):
            raw_tag = d.get(tag_key)
            if isinstance(raw_tag, str) and raw_tag.strip():
                norm_tag = normalize_tr_ascii(raw_tag.strip())
                if norm_tag in VALID_ATMOSPHERE_TAGS:
                    return norm_tag
                if norm_tag == "water":
                    sea_hits = len(_SEA_WATER_HINT_RE.findall(combined_text))
                    river_hits = len(_RIVER_WATER_HINT_RE.findall(combined_text))
                    if river_hits > sea_hits:
                        return "river"
                    if sea_hits > 0:
                        return "sea"
                    return "river"

    if not combined_text:
        return "none"

    visual_alpha_words = [
        w for w in re.findall(r"[a-z]{3,}", visual_text)
        if w not in {"scene", "sahne", "media", "img", "image", "photo", "video", "clip", "frame"}
    ]
    has_visual_description = len(visual_alpha_words) > 0
    has_general_metaphor = bool(_GENERAL_METAPHOR_RE.search(combined_text))

    # 2) Strict visual-first weighted keyword scoring with negative-context shield
    visual_scores: dict[str, int] = {p: 0 for p in ALL_AMBIENCE_PROFILES}
    visual_hits: dict[str, int] = {p: 0 for p in ALL_AMBIENCE_PROFILES}
    narration_scores: dict[str, int] = {p: 0 for p in ALL_AMBIENCE_PROFILES}
    narration_hits: dict[str, int] = {p: 0 for p in ALL_AMBIENCE_PROFILES}

    for profile, rules in _CLASSIFIER_RULES.items():
        neg_re = _NEGATIVE_CONTEXT_RULES.get(profile)
        if neg_re is not None and neg_re.search(combined_text):
            continue

        v_sc = 0
        v_ht = 0
        n_sc = 0
        n_ht = 0
        for pat, weight in rules:
            if visual_text and pat.search(visual_text):
                v_sc += weight
                v_ht += 1
            if narration_text and pat.search(narration_text):
                n_sc += weight
                n_ht += 1

        visual_scores[profile] = v_sc
        visual_hits[profile] = v_ht
        narration_scores[profile] = n_sc
        narration_hits[profile] = n_ht

    scores: dict[str, int] = {p: 0 for p in ALL_AMBIENCE_PROFILES}
    any_visual_match = any(visual_hits[p] >= 1 and visual_scores[p] >= 3 for p in ALL_AMBIENCE_PROFILES)

    for profile in ALL_AMBIENCE_PROFILES:
        if visual_hits[profile] >= 1 and visual_scores[profile] >= 3:
            scores[profile] = visual_scores[profile] * 2 + narration_scores[profile]
        elif (
            profile == "lightning"
            and not has_general_metaphor
            and narration_hits["lightning"] >= 1
            and narration_scores["lightning"] >= 4
        ):
            scores["lightning"] = narration_scores["lightning"] * 2
        elif (
            not any_visual_match
            and not has_visual_description
            and not has_general_metaphor
            and narration_hits[profile] >= 2
            and narration_scores[profile] >= 6
        ):
            scores[profile] = narration_scores[profile]

    # Guard: inland river scenes mentioning "kiyi" ("Firat nehri kiyisi") never false-trigger sea
    if scores["river"] >= 3 and not _SEA_WATER_HINT_RE.search(combined_text):
        scores["sea"] = 0

    best_profile = "none"
    best_score = 0
    best_prio = -1
    for profile in ALL_AMBIENCE_PROFILES:
        sc = scores[profile]
        if sc <= 0:
            continue
        prio = _PROFILE_TIE_PRIORITY.get(profile, 0)
        if sc > best_score or (sc == best_score and prio > best_prio):
            best_score = sc
            best_prio = prio
            best_profile = profile

    return best_profile


def normalize_fx_intensity(intensity: str | None) -> str:
    raw = str(intensity or "off").strip().lower()
    if raw in VALID_FX_INTENSITIES:
        return raw
    return "off"


def get_profile_opacity(profile: str, intensity: str) -> float:
    norm_int = normalize_fx_intensity(intensity)
    if norm_int == "off" or profile not in PROFILE_OPACITY:
        return 0.0
    return float(PROFILE_OPACITY[profile][norm_int])


# ---------------------------------------------------------------------------
# v5.0.1 Cinema-Quality Volumetric VFX Synthesizer
# (Pure stdlib Python + FFmpeg — 0 random, 100% deterministic seamless 6.0s loop)
# ---------------------------------------------------------------------------

def _qrand(idx: int, salt: float) -> float:
    """Deterministic quasi-random number in [0.0, 1.0) using golden-ratio Weyl sequence (0 random)."""
    v = (idx + 1) * 0.6180339887498949 + salt * 0.7548776662466927
    return v - math.floor(v)


def _eval_lightning_envelope(t_sec: float, strike_t0: float) -> float:
    """
    v5.0.1 Cinema Double-Flash Envelope:
      - ~40ms initial leader flash  [0.000 .. 0.040]
      - ~30ms dark inter-stroke dip [0.040 .. 0.070]
      - ~80ms return-stroke peak    [0.070 .. 0.150] (peaks right at dt=0.10s!)
      - ~280ms smooth optical decay [0.150 .. 0.430]
    Strictly periodic over FX_DURATION_SEC (6.0s).
    """
    dt = (t_sec - strike_t0) % FX_DURATION_SEC
    if dt < 0.040:
        return 0.66 * math.sin(math.pi * (dt / 0.040))
    if dt < 0.070:
        return 0.06
    if dt < 0.150:
        p = (dt - 0.070) / 0.080
        return 0.25 + 0.75 * math.sin(math.pi * p)
    if dt < 0.430:
        p = (dt - 0.150) / 0.280
        return 0.58 * ((1.0 - p) ** 2.3)
    return 0.0


def _make_gaussian_sprite(
    radius: int,
    color_rgb: tuple[int, int, int],
    peak_scale: float = 1.0,
) -> list[tuple[int, int, int, int, int]]:
    """Precomputes a soft radial Gaussian sprite as sparse `(dx, dy, r, g, b)` offsets."""
    r_max = max(1, int(radius))
    sigma = max(0.8, r_max * 0.46)
    inv_2s2 = 1.0 / (2.0 * sigma * sigma)
    cr, cg, cb = color_rgb
    pts: list[tuple[int, int, int, int, int]] = []
    for dy in range(-r_max, r_max + 1):
        for dx in range(-r_max, r_max + 1):
            d2 = dx * dx + dy * dy
            if d2 > r_max * r_max:
                continue
            w = math.exp(-d2 * inv_2s2) * peak_scale
            pr = int(cr * w)
            pg = int(cg * w)
            pb = int(cb * w)
            if pr > 1 or pg > 1 or pb > 1:
                pts.append((dx, dy, pr, pg, pb))
    return pts


def _make_bokeh_ember_sprite(
    radius: int,
    core_rgb: tuple[int, int, int],
    rim_rgb: tuple[int, int, int],
    peak_scale: float = 1.0,
) -> list[tuple[int, int, int, int, int]]:
    """
    v5.0.1 Out-of-Focus Cinema Bokeh Disc Sprite for foreground depth-of-field embers:
    Soft luminous optical disc with gentle catadioptric rim bloom & feathered falloff.
    """
    r_max = max(3, int(radius))
    cr, cg, cb = core_rgb
    rr, rg, rb = rim_rgb
    pts: list[tuple[int, int, int, int, int]] = []
    inv_r = 1.0 / float(r_max)
    for dy in range(-r_max, r_max + 1):
        for dx in range(-r_max, r_max + 1):
            dist = math.hypot(dx, dy) * inv_r
            if dist > 1.0:
                continue
            # Soft disc body + subtle optical ring around 0.62..0.82 radius
            body = math.exp(-dist * dist * 2.1) * 0.68
            ring = math.exp(-((dist - 0.66) / 0.19) ** 2) * 0.42
            edge_fade = max(0.0, 1.0 - max(0.0, (dist - 0.72) / 0.28) ** 2)
            w_body = body * edge_fade * peak_scale
            w_ring = ring * edge_fade * peak_scale
            pr = int(cr * w_body + rr * w_ring)
            pg = int(cg * w_body + rg * w_ring)
            pb = int(cb * w_body + rb * w_ring)
            if pr > 1 or pg > 1 or pb > 1:
                pts.append((dx, dy, min(255, pr), min(255, pg), min(255, pb)))
    return pts


def _make_organic_wisp_sprite(
    rx: int,
    ry: int,
    color_rgb: tuple[int, int, int],
    seed_salt: float,
    peak_scale: float = 1.0,
) -> list[tuple[int, int, int, int, int]]:
    """
    v5.0.1 Organic FBM-Modulated Smoke / Mist Wisp Sprite:
    Breaks circular symmetry using multi-octave sinusoidal domain warping so plumes
    never look like stamped geometric circles.
    """
    rx_i = max(4, int(rx))
    ry_i = max(4, int(ry))
    cr, cg, cb = color_rgb
    p1 = seed_salt * 1.73
    p2 = seed_salt * 2.91
    pts: list[tuple[int, int, int, int, int]] = []
    inv_rx = 1.0 / float(rx_i)
    inv_ry = 1.0 / float(ry_i)
    for dy in range(-ry_i, ry_i + 1):
        ny = dy * inv_ry
        for dx in range(-rx_i, rx_i + 1):
            nx = dx * inv_rx
            # Domain warp for curling organic smoke/mist contours
            wx = nx + 0.24 * math.sin(ny * 3.6 + p1) + 0.11 * math.cos(nx * 5.2 - p2)
            wy = ny + 0.20 * math.cos(nx * 3.4 + p2) + 0.09 * math.sin(ny * 4.8 + p1)
            d2 = wx * wx + wy * wy
            if d2 > 1.15:
                continue
            env = math.exp(-d2 * 2.85)
            # Multi-octave wispy internal density variation
            fbm = (
                0.56
                + 0.24 * math.sin(nx * 4.5 + ny * 2.8 + p1)
                + 0.14 * math.cos(nx * 8.1 - ny * 6.3 + p2)
                + 0.06 * math.sin(nx * 13.0 + ny * 9.5)
            )
            w = max(0.0, env * fbm * peak_scale)
            pr = int(cr * w)
            pg = int(cg * w)
            pb = int(cb * w)
            if pr > 1 or pg > 1 or pb > 1:
                pts.append((dx, dy, min(255, pr), min(255, pg), min(255, pb)))
    return pts


def _make_ellipse_sprite(
    rx: int,
    ry: int,
    color_rgb: tuple[int, int, int],
    peak_scale: float = 1.0,
) -> list[tuple[int, int, int, int, int]]:
    """Precomputes a wide horizontal elliptical soft glint sprite for water shimmer."""
    rx_i = max(1, int(rx))
    ry_i = max(1, int(ry))
    cr, cg, cb = color_rgb
    pts: list[tuple[int, int, int, int, int]] = []
    for dy in range(-ry_i, ry_i + 1):
        ny = dy / float(ry_i)
        for dx in range(-rx_i, rx_i + 1):
            nx = dx / float(rx_i)
            d2 = nx * nx + ny * ny
            if d2 > 1.0:
                continue
            w = math.exp(-d2 * 3.2) * peak_scale
            pr = int(cr * w)
            pg = int(cg * w)
            pb = int(cb * w)
            if pr > 1 or pg > 1 or pb > 1:
                pts.append((dx, dy, pr, pg, pb))
    return pts


def _stamp_additive(
    buf: bytearray,
    width: int,
    height: int,
    cx: int,
    cy: int,
    sprite: list[tuple[int, int, int, int, int]],
    alpha: float,
) -> None:
    """Additively stamps a precomputed soft sprite into an RGB24 bytearray with clamping."""
    if alpha <= 0.015:
        return
    a = min(1.0, alpha)
    row_stride = width * 3
    for dx, dy, sr, sg, sb in sprite:
        px = cx + dx
        py = cy + dy
        if 0 <= px < width and 0 <= py < height:
            off = py * row_stride + px * 3
            nr = buf[off] + int(sr * a)
            ng = buf[off + 1] + int(sg * a)
            nb = buf[off + 2] + int(sb * a)
            buf[off] = 255 if nr > 255 else nr
            buf[off + 1] = 255 if ng > 255 else ng
            buf[off + 2] = 255 if nb > 255 else nb


def _blend_subpixel_rgb(
    buf: bytearray,
    width: int,
    height: int,
    fx: float,
    fy: float,
    r: float,
    g: float,
    b: float,
) -> None:
    """Bilinear sub-pixel additive pixel deposition for razor-fine anti-aliased rain & lightning cores."""
    ix = int(math.floor(fx))
    iy = int(math.floor(fy))
    if ix < 0 or iy < 0 or ix >= width - 1 or iy >= height - 1:
        return
    tx = fx - ix
    ty = fy - iy
    w00 = (1.0 - tx) * (1.0 - ty)
    w10 = tx * (1.0 - ty)
    w01 = (1.0 - tx) * ty
    w11 = tx * ty
    row_stride = width * 3
    o00 = iy * row_stride + ix * 3
    for off, w in ((o00, w00), (o00 + 3, w10), (o00 + row_stride, w01), (o00 + row_stride + 3, w11)):
        if w <= 0.01:
            continue
        nr = buf[off] + int(r * w)
        ng = buf[off + 1] + int(g * w)
        nb = buf[off + 2] + int(b * w)
        buf[off] = 255 if nr > 255 else nr
        buf[off + 1] = 255 if ng > 255 else ng
        buf[off + 2] = 255 if nb > 255 else nb


def _draw_cinematic_rain_streak(
    buf: bytearray,
    width: int,
    height: int,
    x0: float,
    y0: float,
    dx_total: float,
    dy_total: float,
    color_rgb: tuple[int, int, int],
    alpha: float,
    layer: int = 1,
) -> None:
    """
    v5.2.4 3-Layer H.264 5 Mbps Resilient Wind-Angled Cinematic Rain Renderer (960x540 -> 1920x1080):
      - layer 0 (far mist curtain): delicate fine 1px silver-blue veil streak
      - layer 1 (mid crisp ~1.3px at 1080p): crisp wind-angled silver-white teardrop streak
        with subtle perpendicular AA shoulder so 5 Mbps H.264 never drops fine streaks
      - layer 2 (near foreground ~1.8-2.4px at 1080p): prominent luminous wind-angled silver-white
        raindrop streak with bright leading head + soft perpendicular feather
    """
    if alpha <= 0.015:
        return
    dist = math.hypot(dx_total, dy_total)
    steps = max(5, int(dist * (1.25 if layer <= 1 else 1.15)))
    cr, cg, cb = color_rgb
    inv_s = 1.0 / float(steps)
    nx = -dy_total / (dist + 1e-6)
    ny = dx_total / (dist + 1e-6)

    if layer == 2:
        # Foreground luminous 1.8-2.4px silver-white streak + soft bokeh shoulder
        for s in range(steps + 1):
            u = s * inv_s
            head_taper = (u ** 1.15) * math.sin(math.pi * (0.06 + 0.94 * u))
            a = min(1.0, head_taper * alpha)
            if a <= 0.01:
                continue
            fx = x0 + dx_total * u
            fy = y0 + dy_total * u
            _blend_subpixel_rgb(buf, width, height, fx, fy, cr * a * 0.96, cg * a * 0.96, cb * a * 0.96)
            for perp, pw in ((-0.75, 0.56), (0.75, 0.56), (-1.45, 0.24), (1.45, 0.24)):
                _blend_subpixel_rgb(
                    buf, width, height,
                    fx + nx * perp, fy + ny * perp,
                    cr * a * pw, cg * a * pw, cb * a * pw,
                )
        return

    if layer == 1:
        # Mid-plane ~1.3px crisp silver-white wind-angled streak (survives H.264 5 Mbps cleanly)
        for s in range(steps + 1):
            u = s * inv_s
            taper = min(1.0, (u ** 1.15) * math.sin(math.pi * (0.05 + 0.95 * u)) * alpha)
            if taper <= 0.01:
                continue
            fx = x0 + dx_total * u
            fy = y0 + dy_total * u
            _blend_subpixel_rgb(buf, width, height, fx, fy, cr * taper, cg * taper, cb * taper)
            side = taper * 0.34
            _blend_subpixel_rgb(buf, width, height, fx - nx * 0.6, fy - ny * 0.6, cr * side, cg * side, cb * side)
            _blend_subpixel_rgb(buf, width, height, fx + nx * 0.6, fy + ny * 0.6, cr * side, cg * side, cb * side)
        return

    # Layer 0 (far curtain): fine silver-blue rain veil
    for s in range(steps + 1):
        u = s * inv_s
        taper = min(1.0, (u ** 1.2) * math.sin(math.pi * u) * alpha)
        if taper <= 0.01:
            continue
        fx = x0 + dx_total * u
        fy = y0 + dy_total * u
        _blend_subpixel_rgb(buf, width, height, fx, fy, cr * taper, cg * taper, cb * taper)


def _midpoint_displace_bolt(
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    depth: int,
    disp_scale: float,
    seed_idx: int,
) -> list[tuple[float, float]]:
    """
    v5.0.1 Deterministic Midpoint-Displacement Fractal Path Generator (0 random):
    Recursively subdivides a segment with decaying perpendicular offset to create
    authentic organic atmospheric lightning channels instead of coarse zigzags.
    """
    pts: list[tuple[float, float]] = [(x0, y0), (x1, y1)]
    cur_disp = disp_scale
    for level in range(depth):
        next_pts: list[tuple[float, float]] = [pts[0]]
        for i in range(len(pts) - 1):
            ax, ay = pts[i]
            bx, by = pts[i + 1]
            mx = (ax + bx) * 0.5
            my = (ay + by) * 0.5
            seg_dx = bx - ax
            seg_dy = by - ay
            seg_len = math.hypot(seg_dx, seg_dy)
            if seg_len > 1e-4:
                px = -seg_dy / seg_len
                py = seg_dx / seg_len
                jitter = (_qrand(seed_idx * 131 + level * 37 + i * 17, 43.7 + level * 5.1) - 0.5) * 2.0
                # Taper jitter slightly near endpoints for clean cloud attachment
                mx += px * jitter * cur_disp
                my += py * jitter * cur_disp * 0.35
            next_pts.append((mx, my))
            next_pts.append((bx, by))
        pts = next_pts
        cur_disp *= 0.54
    return pts


def _draw_fractal_lightning_segment(
    buf: bytearray,
    width: int,
    height: int,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    core_alpha: float,
    halo_alpha: float,
    core_radius: float = 1.0,
    halo_radius: int = 5,
) -> None:
    """
    Draws a razor-fine hot white-gold core (1-1.5px sub-pixel AA) wrapped in a wide,
    silky blue-silver/lavender atmospheric halo. Never renders thick static bars.
    """
    if core_alpha <= 0.015 and halo_alpha <= 0.015:
        return
    dx = x1 - x0
    dy = y1 - y0
    dist = math.hypot(dx, dy)
    steps = max(2, int(dist * 1.45))
    inv_s = 1.0 / float(steps)
    row_stride = width * 3

    # Warm white-gold electric core + cool blue-lavender atmospheric halo
    core_r, core_g, core_b = (252.0, 250.0, 255.0)
    halo_r, halo_g, halo_b = (162.0, 194.0, 252.0)

    # Precompute sparse circular halo taps for this segment thickness
    hr = max(2, int(halo_radius))
    inv_2s2 = 1.0 / (2.0 * (hr * 0.44) ** 2)
    halo_taps: list[tuple[int, int, float]] = []
    for oy in range(-hr, hr + 1):
        for ox in range(-hr, hr + 1):
            d2 = ox * ox + oy * oy
            if d2 == 0 or d2 > hr * hr:
                continue
            w = math.exp(-d2 * inv_2s2) * 0.24
            if w > 0.012:
                halo_taps.append((ox, oy, w))

    for s in range(steps + 1):
        u = s * inv_s
        fx = x0 + dx * u
        fy = y0 + dy * u
        # 1) Razor-fine hot white core (1-1.5px sub-pixel antialiased)
        if core_alpha > 0.015:
            _blend_subpixel_rgb(
                buf, width, height, fx, fy,
                core_r * core_alpha, core_g * core_alpha, core_b * core_alpha,
            )
            if core_radius > 1.1:
                side_a = core_alpha * 0.36
                _blend_subpixel_rgb(buf, width, height, fx - 0.65, fy, core_r * side_a, core_g * side_a, core_b * side_a)
                _blend_subpixel_rgb(buf, width, height, fx + 0.65, fy, core_r * side_a, core_g * side_a, core_b * side_a)

        # 2) Wide soft atmospheric halo (every 2nd sample for speed + optical smoothness)
        if halo_alpha > 0.02 and (s % 2 == 0 or s == steps):
            ix = int(round(fx))
            iy = int(round(fy))
            if hr <= ix < width - hr and hr <= iy < height - hr:
                for ox, oy, hw in halo_taps:
                    eff = halo_alpha * hw
                    ho = (iy + oy) * row_stride + (ix + ox) * 3
                    nr = buf[ho] + int(halo_r * eff)
                    ng = buf[ho + 1] + int(halo_g * eff)
                    nb = buf[ho + 2] + int(halo_b * eff)
                    buf[ho] = 255 if nr > 255 else nr
                    buf[ho + 1] = 255 if ng > 255 else ng
                    buf[ho + 2] = 255 if nb > 255 else nb


def _draw_fractal_lightning_bolt(
    buf: bytearray,
    width: int,
    height: int,
    anchor_x: float,
    envelope: float,
    variant: int,
) -> None:
    """
    v5.0.1 Organic Midpoint-Displacement Fractal Lightning Core + Capillary Side Branches
    (25% visual share paired with 75% volumetric cloud sheet illumination).
    """
    if envelope <= 0.03:
        return

    # Subtle upper-cloud origin scatter glow directly around bolt exit point
    exit_x = max(width * 0.14, min(width * 0.86, anchor_x))
    end_dx = (0.045 if variant % 2 == 0 else -0.052) * width
    drop_h = height * (0.43 if variant % 2 == 0 else 0.39)
    main_pts = _midpoint_displace_bolt(
        exit_x, 0.0,
        max(width * 0.10, min(width * 0.90, exit_x + end_dx)), drop_h,
        depth=5,  # 32 organic fractal micro-segments
        disp_scale=width * 0.036,
        seed_idx=17 + variant * 29,
    )

    # Render main channel: thin 1.3px hot white core tapering naturally toward tip
    n_seg = len(main_pts) - 1
    for i in range(n_seg):
        frac = i / float(max(1, n_seg))
        tip_taper = 1.0 - 0.55 * (frac ** 1.8)
        _draw_fractal_lightning_segment(
            buf, width, height,
            main_pts[i][0], main_pts[i][1],
            main_pts[i + 1][0], main_pts[i + 1][1],
            core_alpha=min(1.0, envelope * 0.96 * tip_taper),
            halo_alpha=min(1.0, envelope * 0.72 * tip_taper),
            core_radius=1.25 if frac < 0.55 else 1.0,
            halo_radius=6 if frac < 0.45 else 4,
        )

    # 3 primary fractal side branches + 2 micro-capillary twigs (progressively tapering to 0)
    branch_nodes = (
        (int(n_seg * 0.22), 1.0 if variant % 2 == 0 else -1.0, 0.11, 0.14, 0.62),
        (int(n_seg * 0.44), -1.0 if variant % 2 == 0 else 1.0, 0.09, 0.13, 0.54),
        (int(n_seg * 0.66), 1.0 if variant % 2 == 0 else -1.0, 0.07, 0.10, 0.42),
    )
    for b_idx, (node_i, sign, bw_f, bh_f, b_gain) in enumerate(branch_nodes):
        bx0, by0 = main_pts[min(len(main_pts) - 1, max(1, node_i))]
        bx1 = max(8.0, min(width - 8.0, bx0 + sign * width * bw_f))
        by1 = min(height * 0.62, by0 + height * bh_f)
        b_pts = _midpoint_displace_bolt(
            bx0, by0, bx1, by1,
            depth=3,
            disp_scale=width * 0.018,
            seed_idx=91 + variant * 41 + b_idx * 13,
        )
        bn = len(b_pts) - 1
        for j in range(bn):
            bf = j / float(max(1, bn))
            fade = (1.0 - bf * 0.85) * b_gain
            _draw_fractal_lightning_segment(
                buf, width, height,
                b_pts[j][0], b_pts[j][1],
                b_pts[j + 1][0], b_pts[j + 1][1],
                core_alpha=envelope * fade * 0.82,
                halo_alpha=envelope * fade * 0.46,
                core_radius=0.95,
                halo_radius=3,
            )

        # Capillary micro-twig off midpoint of primary branch
        if b_idx < 2 and len(b_pts) >= 5:
            tx0, ty0 = b_pts[len(b_pts) // 2]
            tx1 = max(8.0, min(width - 8.0, tx0 + sign * width * 0.042))
            ty1 = min(height * 0.66, ty0 + height * 0.068)
            t_pts = _midpoint_displace_bolt(
                tx0, ty0, tx1, ty1,
                depth=2,
                disp_scale=width * 0.009,
                seed_idx=173 + variant * 19 + b_idx * 7,
            )
            tn = len(t_pts) - 1
            for k in range(tn):
                tf = k / float(max(1, tn))
                tfade = (1.0 - tf * 0.90) * b_gain * 0.58
                _draw_fractal_lightning_segment(
                    buf, width, height,
                    t_pts[k][0], t_pts[k][1],
                    t_pts[k + 1][0], t_pts[k + 1][1],
                    core_alpha=envelope * tfade * 0.72,
                    halo_alpha=envelope * tfade * 0.30,
                    core_radius=0.85,
                    halo_radius=2,
                )


def _build_smooth_field_filter(profile: str, intensity: str) -> str:
    """
    Returns an FFmpeg C-speed `geq` + `scale` + `gblur` filter chain that synthesizes a
    seamless 6.0s periodic volumetric atmospheric base layer at 160x90 and optically
    upscales to 960x540 for band-free cinema softness.
    """
    vivid = intensity == "vivid"
    gain = 1.20 if vivid else 1.00
    w1 = "(2*PI*T/6.0)"
    w2 = "(4*PI*T/6.0)"

    if profile == "lightning":
        # v5.2.4: Natural 3.3s rhythm (t0=0.85s & t0=4.15s in 6.0s seamless loop -> guaranteed 1-2 crisp flashes in any 10s scene)
        # 40ms leader flash -> 30ms dip -> 80ms bright peak -> 280ms optical decay (ZERO full-screen white strobe)
        def _pulse_expr(t0: float) -> str:
            dt = f"mod(T-{t0:.2f}+6.0,6.0)"
            return (
                f"(if(lt({dt},0.04),0.74*sin(PI*{dt}/0.04),"
                f"if(lt({dt},0.07),0.08,"
                f"if(lt({dt},0.15),0.32+0.68*sin(PI*({dt}-0.07)/0.08),"
                f"if(lt({dt},0.43),0.64*pow(1-({dt}-0.15)/0.28,2.1),0)))))"
            )

        p1 = _pulse_expr(0.85)
        p2 = _pulse_expr(4.15)
        cloud_tex = "(0.66+0.22*sin(X/W*7.5+Y/H*5.0+0.8)+0.12*cos(X/W*13.0-Y/H*8.0))"
        m1 = f"pow(max(0,1.0-Y/H/0.56),1.45)*(0.74*exp(-pow((X/W-0.68)/0.38,2))+0.26*exp(-pow((X/W-0.50)/0.50,2)))"
        m2 = f"pow(max(0,1.0-Y/H/0.54),1.45)*(0.74*exp(-pow((X/W-0.30)/0.38,2))+0.26*exp(-pow((X/W-0.46)/0.50,2)))"
        sky_base = "0.11*pow(max(0,1.0-Y/H/0.46),1.9)"
        glow = f"({sky_base}+({m1}*{p1}+0.95*{m2}*{p2})*{cloud_tex})"
        r_expr = f"clip({214 * gain:.1f}*{glow},0,255)"
        g_expr = f"clip({224 * gain:.1f}*{glow},0,255)"
        b_expr = f"clip({255 * gain:.1f}*{glow},0,255)"
        blur_sigma = 17

    elif profile in ("rain", "storm"):
        # v5.2.4: Atmospheric rain mist veil + subtle lower splash haze framing the 3-layer silver-white rain streaks
        bot_mist = (
            f"pow(max(0,(Y/H-0.70)/0.30),1.7)*"
            f"(0.64+0.36*sin(X/W*4.2-{w1}+sin(Y/H*8.0)*0.6))"
        )
        rain_veil = (
            f"0.32*(0.55+0.45*sin((X/W*5.5+Y/H*2.2)-{w1}))*"
            f"pow(sin(PI*clip(Y/H,0.02,0.98)),0.9)"
        )
        if profile == "storm":
            cloud_pulse = f"(0.28+0.62*pow(max(0,cos(PI*clip((T-2.4)/1.8,-0.5,0.5))),2.2))"
            top_cloud = f"pow(max(0,1.0-Y/H/0.48),1.75)*(0.55+0.45*sin(PI*X/W+0.4))*{cloud_pulse}"
            r_expr = f"clip({100 * gain:.1f}*{top_cloud}+{96 * gain:.1f}*{bot_mist}+{54 * gain:.1f}*{rain_veil},0,255)"
            g_expr = f"clip({116 * gain:.1f}*{top_cloud}+{110 * gain:.1f}*{bot_mist}+{64 * gain:.1f}*{rain_veil},0,255)"
            b_expr = f"clip({146 * gain:.1f}*{top_cloud}+{132 * gain:.1f}*{bot_mist}+{80 * gain:.1f}*{rain_veil},0,255)"
        else:
            r_expr = f"clip({94 * gain:.1f}*{bot_mist}+{58 * gain:.1f}*{rain_veil},0,255)"
            g_expr = f"clip({108 * gain:.1f}*{bot_mist}+{68 * gain:.1f}*{rain_veil},0,255)"
            b_expr = f"clip({128 * gain:.1f}*{bot_mist}+{84 * gain:.1f}*{rain_veil},0,255)"
        blur_sigma = 16

    elif profile == "smoke":
        # v5.0.1: Rising organic multi-octave FBM curling incense/ritual smoke with warm backlight
        curl1 = f"sin(X/W*4.6+sin(Y/H*5.2+{w1})*1.25+0.5*cos(Y/H*3.1+{w1}))"
        curl2 = f"cos(X/W*8.4-Y/H*6.5-{w2}+sin(X/W*3.2)*0.9)"
        plume_mask = f"pow(max(0,1.0-abs(Y/H-0.62)/0.56),1.35)*(0.45+0.55*sin(PI*X/W))"
        fbm = f"pow(max(0,0.48+0.34*{curl1}+0.18*{curl2}),1.55)*{plume_mask}"
        r_expr = f"clip({182 * gain:.1f}*{fbm},0,255)"
        g_expr = f"clip({164 * gain:.1f}*{fbm},0,255)"
        b_expr = f"clip({142 * gain:.1f}*{fbm},0,255)"
        blur_sigma = 14

    elif profile == "embers":
        # v5.0.1: Rich warm burnt-amber furnace/altar underglow along bottom 38% (0 face washout)
        glow = (
            f"pow(max(0,(Y/H-0.60)/0.40),1.75)*"
            f"(0.70+0.30*sin({w1}+X/W*3.5)*cos({w2}-X/W*2.1))*"
            f"(0.64+0.36*sin(PI*X/W))"
        )
        r_expr = f"clip({235 * gain:.1f}*{glow},0,255)"
        g_expr = f"clip({106 * gain:.1f}*{glow},0,255)"
        b_expr = f"clip({24 * gain:.1f}*{glow},0,255)"
        blur_sigma = 15

    elif profile == "mist_wind":
        # v5.0.1: Multi-layer horizontal drifting organic mist & desert/mountain dust ribbons
        band1 = f"(0.50+0.50*sin(Y/H*6.2+sin(X/W*3.4-{w1})*1.15))"
        band2 = f"(0.50+0.50*cos(Y/H*10.5-X/W*2.2+{w1}))"
        v_mask = f"pow(sin(PI*clip((Y/H-0.15)/0.85,0,1)),1.25)"
        mist = f"(0.62*{band1}+0.38*{band2})*{v_mask}*(0.58+0.42*sin(X/W*2.6-{w1}))"
        r_expr = f"clip({158 * gain:.1f}*{mist},0,255)"
        g_expr = f"clip({150 * gain:.1f}*{mist},0,255)"
        b_expr = f"clip({136 * gain:.1f}*{mist},0,255)"
        blur_sigma = 16

    elif profile == "god_rays":
        # v5.2.4: 3-Layer Cinema Sun Optics (ZERO hard sharp triangle edges):
        #  1) Soft upper golden-amber radial sun bloom from upper-left sky
        #  2) Feather-edged Gaussian volumetric radial fan sunbeams that gently breathe & scatter
        #  3) Paired with golden bokeh dust motes in _generate_particle_frames
        sun_dx = "(X/W-0.18)"
        sun_dy = "(Y/H+0.12)"
        sun_dist2 = f"({sun_dx}*{sun_dx}*1.05+{sun_dy}*{sun_dy}*1.35)"
        upper_bloom = (
            f"exp(-{sun_dist2}/0.22)*"
            f"(0.82+0.18*sin({w1}+0.5))"
        )
        # Smooth angular volumetric scattering fan from upper sun origin (soft feathering, no ruler edges)
        fan_ang = f"atan2({sun_dy},{sun_dx}+0.001)"
        ray_a = f"pow(0.5+0.5*sin({fan_ang}*7.0-0.6+0.14*sin({w1})),2.4)"
        ray_b = f"pow(0.5+0.5*cos({fan_ang}*11.0+1.1-0.12*cos({w1})),3.0)"
        radial_decay = f"exp(-{sun_dist2}/0.92)*pow(max(0,1.0-Y/H*0.78),1.05)"
        breathe = f"(0.76+0.24*sin({w1}+X/W*1.9))"
        vol_rays = f"(0.64*{ray_a}+0.36*{ray_b})*{radial_decay}*{breathe}"
        combined = f"(0.68*{upper_bloom}+0.72*{vol_rays})"
        r_expr = f"clip({244 * gain:.1f}*{combined},0,255)"
        g_expr = f"clip({206 * gain:.1f}*{combined},0,255)"
        b_expr = f"clip({138 * gain:.1f}*{combined},0,255)"
        blur_sigma = 15

    elif profile == "fire":
        r_expr = (
            f"clip({230 * gain:.1f}*pow(max(0,(Y/H-0.54)/0.46),1.65)*"
            f"(0.72+0.28*sin({w1}+X/W*3.2)*cos({w2}-X/W*1.9))*"
            f"(0.68+0.32*sin(PI*X/W))+"
            f"{36 * gain:.1f}*pow(max(0,(Y/H-0.30)/0.70),1.8)*(0.5+0.5*sin(X/W*5.0-{w1})),0,255)"
        )
        g_expr = (
            f"clip({112 * gain:.1f}*pow(max(0,(Y/H-0.58)/0.42),1.85)*"
            f"(0.70+0.30*sin({w1}+X/W*3.2)*cos({w2}-X/W*1.9))*"
            f"(0.68+0.32*sin(PI*X/W))+"
            f"{20 * gain:.1f}*pow(max(0,(Y/H-0.35)/0.65),1.9)*(0.5+0.5*sin(X/W*5.0-{w1})),0,255)"
        )
        b_expr = (
            f"clip({28 * gain:.1f}*pow(max(0,(Y/H-0.66)/0.34),2.1)*"
            f"(0.70+0.30*sin({w1}+X/W*3.2)),0,255)"
        )
        blur_sigma = 14

    elif profile == "temple":
        ray = (
            f"pow(max(0,sin((X/W*0.74-Y/H*0.58)*11.5+0.6+0.18*sin({w1}))),3.2)*"
            f"pow(max(0,1.0-Y/H*0.88),1.35)*"
            f"(0.74+0.26*sin({w1}+X/W*2.2))"
        )
        r_expr = f"clip({215 * gain:.1f}*{ray},0,255)"
        g_expr = f"clip({194 * gain:.1f}*{ray},0,255)"
        b_expr = f"clip({148 * gain:.1f}*{ray},0,255)"
        blur_sigma = 10

    elif profile == "wind":
        haze = (
            f"(0.50+0.50*sin(Y/H*5.5+sin(X/W*3.0-{w1})*0.9))*"
            f"pow(sin(PI*Y/H),1.3)*"
            f"(0.60+0.40*sin(X/W*2.5-{w1}))"
        )
        r_expr = f"clip({132 * gain:.1f}*{haze},0,255)"
        g_expr = f"clip({114 * gain:.1f}*{haze},0,255)"
        b_expr = f"clip({86 * gain:.1f}*{haze},0,255)"
        blur_sigma = 16

    elif profile == "sea":
        band = f"exp(-pow((Y/H-0.73)/0.16,2))"
        wave = (
            f"pow(0.5+0.5*sin(Y/H*26.0-{w1}+sin(X/W*5.0+{w1})*1.1),2.0)*"
            f"(0.45+0.55*sin(PI*X/W))"
        )
        r_expr = f"clip({165 * gain:.1f}*{band}*{wave},0,255)"
        g_expr = f"clip({182 * gain:.1f}*{band}*{wave},0,255)"
        b_expr = f"clip({196 * gain:.1f}*{band}*{wave},0,255)"
        blur_sigma = 11

    else:  # river
        band = f"exp(-pow((Y/H-0.74)/0.15,2))"
        flow = (
            f"pow(0.5+0.5*sin(X/W*9.0-{w2}+sin(Y/H*14.0)*0.7),2.2)*"
            f"(0.50+0.50*sin(PI*X/W))"
        )
        r_expr = f"clip({172 * gain:.1f}*{band}*{flow},0,255)"
        g_expr = f"clip({180 * gain:.1f}*{band}*{flow},0,255)"
        b_expr = f"clip({162 * gain:.1f}*{band}*{flow},0,255)"
        blur_sigma = 11

    return (
        f"color=c=black:s=160x90:r={FX_FPS}:d={FX_DURATION_SEC:.4f},"
        f"format=rgb24,"
        f"geq=r='{r_expr}':g='{g_expr}':b='{b_expr}',"
        f"scale={FX_WIDTH}:{FX_HEIGHT}:flags=bicubic,"
        f"gblur=sigma={blur_sigma},format=gbrp"
    )


def _build_3layer_rain_drops(vivid: bool, salt_base: float, density_scale: float = 1.0) -> list[tuple[float, float, int, float, float, int]]:
    """
    v5.2.4 Precomputes 3 depth layers of H.264 5 Mbps resilient wind-angled cinema raindrops:
      (x0, y0, cycles_per_6s, length_px, alpha, layer_id)
      - layer 0 (far curtain): dense, short, cool fine rain mist
      - layer 1 (mid crisp ~1.3px): wind-angled bright silver-white streaks
      - layer 2 (near foreground ~1.8-2.4px): prominent bright fast silver-white drops
    """
    n_far = int(round((140 if vivid else 108) * density_scale))
    n_mid = int(round((108 if vivid else 82) * density_scale))
    n_near = int(round((34 if vivid else 24) * density_scale))
    drops: list[tuple[float, float, int, float, float, int]] = []
    for i in range(n_far):
        drops.append((
            _qrand(i, salt_base + 1.1),
            _qrand(i, salt_base + 2.3),
            3 + (i % 2),
            14.0 + _qrand(i, salt_base + 3.7) * 11.0,
            0.24 + _qrand(i, salt_base + 4.9) * 0.18,
            0,
        ))
    for i in range(n_mid):
        drops.append((
            _qrand(i + 300, salt_base + 5.3),
            _qrand(i + 300, salt_base + 6.7),
            5 + (i % 3),
            24.0 + _qrand(i + 300, salt_base + 7.9) * 18.0,
            0.46 + _qrand(i + 300, salt_base + 8.3) * 0.28,
            1,
        ))
    for i in range(n_near):
        drops.append((
            _qrand(i + 600, salt_base + 9.1),
            _qrand(i + 600, salt_base + 10.7),
            7 + (i % 2),
            38.0 + _qrand(i + 600, salt_base + 11.9) * 22.0,
            0.54 + _qrand(i + 600, salt_base + 12.5) * 0.30,
            2,
        ))
    return drops


def _generate_particle_frames(profile: str, intensity: str):
    """
    Yields exact `FX_TOTAL_FRAMES` (180) raw RGB24 `bytearray` frames (`960x540`)
    for the procedural foreground VFX layer with 100% seamless periodic 6.0s wrapping & 0 random.
    """
    w, h = FX_WIDTH, FX_HEIGHT
    n_frames = FX_TOTAL_FRAMES
    vivid = intensity == "vivid"
    frame_bytes = w * h * 3

    if profile == "lightning":
        # v5.2.4: Crisp storm rain veil + natural 3.3s fractal midpoint-displaced bolts (t0=0.85s & t0=4.15s)
        drops = _build_3layer_rain_drops(vivid, salt_base=51.0, density_scale=0.64)
        rain_cols = ((176, 198, 230), (206, 224, 246), (232, 242, 255))
        strikes = (
            (0.85, w * 0.68, 0),  # peak at t = 0.95s
            (4.15, w * 0.30, 1),  # peak at t = 4.25s
        )
        for f in range(n_frames):
            u = f / float(n_frames)
            t_sec = u * FX_DURATION_SEC
            buf = bytearray(frame_bytes)
            for x0, y0, cycles, length, amp, layer in drops:
                prog = (y0 + u * cycles) % 1.0
                py = prog * (h + 70.0) - 35.0
                px = ((x0 - prog * (0.14 + layer * 0.04)) % 1.0) * w
                dx_s = -length * (0.24 + layer * 0.03)
                dy_s = length
                _draw_cinematic_rain_streak(buf, w, h, px, py, dx_s, dy_s, rain_cols[layer], amp, layer=layer)
            for s_t0, s_anchor_x, s_var in strikes:
                env = _eval_lightning_envelope(t_sec, s_t0)
                if env > 0.04:
                    _draw_fractal_lightning_bolt(
                        buf, w, h, s_anchor_x,
                        min(1.0, env * (1.08 if vivid else 0.96)),
                        s_var,
                    )
            yield buf

    elif profile in ("rain", "storm"):
        drops = _build_3layer_rain_drops(vivid, salt_base=31.0, density_scale=1.12 if profile == "storm" else 1.05)
        rain_cols = ((186, 206, 232), (218, 232, 248), (242, 248, 255))
        wind_slant = 0.27 if profile == "storm" else 0.22
        for f in range(n_frames):
            u = f / float(n_frames)
            buf = bytearray(frame_bytes)
            for x0, y0, cycles, length, amp, layer in drops:
                prog = (y0 + u * cycles) % 1.0
                py = prog * (h + 72.0) - 36.0
                px = ((x0 - prog * (0.11 + layer * 0.035)) % 1.0) * w
                dx_s = -length * (wind_slant + layer * 0.025)
                dy_s = length
                _draw_cinematic_rain_streak(buf, w, h, px, py, dx_s, dy_s, rain_cols[layer], amp, layer=layer)
            yield buf

    elif profile == "smoke":
        # v5.0.1 Organic curling FBM incense / ritual smoke wisps (zero hard circles!)
        wisp_sprites = [
            _make_organic_wisp_sprite(34, 24, (198, 180, 158), 1.7, 0.36),
            _make_organic_wisp_sprite(46, 30, (176, 162, 146), 3.3, 0.30),
            _make_organic_wisp_sprite(28, 22, (216, 194, 166), 5.1, 0.34),
            _make_organic_wisp_sprite(54, 34, (164, 156, 148), 7.9, 0.24),
        ]
        count = 36 if vivid else 26
        wisps = [
            (
                _qrand(i, 61.3) * w,
                _qrand(i, 62.9),
                1,  # gentle slow seamless 6s rise
                22.0 + _qrand(i, 64.1) * 42.0,
                _qrand(i, 65.7) * 2.0 * math.pi,
                i % len(wisp_sprites),
                0.42 + 0.48 * _qrand(i, 67.3),
            )
            for i in range(count)
        ]
        for f in range(n_frames):
            u = f / float(n_frames)
            buf = bytearray(frame_bytes)
            for bx, y_off, cycles, sway, phase, sp_idx, amp in wisps:
                prog = (y_off + u * cycles) % 1.0
                cy = int((1.06 - prog * 0.96) * h)
                curl = (
                    math.sin(2.0 * math.pi * u + phase) * sway
                    + math.cos(4.0 * math.pi * u - phase * 0.7) * (sway * 0.38)
                )
                cx = int((bx + curl + prog * 34.0) % w)
                life_fade = math.sin(math.pi * prog) ** 1.25
                _stamp_additive(buf, w, h, cx, cy, wisp_sprites[sp_idx], amp * life_fade)
            yield buf

    elif profile in ("embers", "fire"):
        # v5.0.1 Depth-of-field Bokeh Embers: far crisp sparks + mid glowing cinders + near bokeh discs
        is_embers = profile == "embers"
        sp_far = _make_gaussian_sprite(2, (255, 232, 152), 0.98)
        sp_mid1 = _make_gaussian_sprite(4, (255, 164, 58), 0.90)
        sp_mid2 = _make_gaussian_sprite(6, (242, 112, 34), 0.74)
        sp_bokeh1 = _make_bokeh_ember_sprite(9, (255, 162, 54), (255, 214, 118), 0.62)
        sp_bokeh2 = _make_bokeh_ember_sprite(12, (244, 118, 36), (255, 178, 76), 0.48)
        sprites = [sp_far, sp_far, sp_mid1, sp_mid2, sp_bokeh1, sp_bokeh2]

        count = (76 if vivid else 54) if is_embers else (58 if vivid else 42)
        particles = []
        for i in range(count):
            # Depth tier: ~45% far crisp, ~37% mid, ~18% near large soft bokeh
            r_tier = _qrand(i, 9.7)
            if r_tier < 0.45:
                sp_idx = 0
                cycles = 2 + (i % 2)
                sway = 14.0 + _qrand(i, 5.9) * 20.0
                amp = 0.62 + 0.38 * _qrand(i, 9.1)
            elif r_tier < 0.82:
                sp_idx = 2 + (i % 2)
                cycles = 1 + (i % 2)
                sway = 20.0 + _qrand(i, 5.9) * 32.0
                amp = 0.58 + 0.40 * _qrand(i, 9.1)
            else:
                sp_idx = 4 + (i % 2)
                cycles = 2
                sway = 30.0 + _qrand(i, 5.9) * 44.0
                amp = 0.44 + 0.34 * _qrand(i, 9.1)
            particles.append((
                _qrand(i, 1.3) * w,
                _qrand(i, 2.7),
                cycles,
                sway,
                _qrand(i, 7.3) * 2.0 * math.pi,
                sp_idx,
                amp,
                (18.0 + _qrand(i, 3.1) * 48.0) * (1.0 if i % 3 != 0 else -0.5),
            ))
        for f in range(n_frames):
            u = f / float(n_frames)
            buf = bytearray(frame_bytes)
            for bx, y_off, cycles, sway, phase, sp_idx, amp, wind_drift in particles:
                prog = (y_off + u * cycles) % 1.0
                cy = int((1.05 - prog * 0.96) * h)
                turb = (
                    math.sin(2.0 * math.pi * u * cycles + phase) * sway
                    + math.cos(4.0 * math.pi * u * cycles - phase * 1.3) * (sway * 0.35)
                )
                cx = int((bx + turb + wind_drift * prog) % w)
                life_fade = math.sin(math.pi * prog)
                flicker = 0.68 + 0.32 * math.sin(2.0 * math.pi * u * (3.0 + (sp_idx % 2)) + phase)
                _stamp_additive(buf, w, h, cx, cy, sprites[sp_idx], amp * life_fade * flicker)
            yield buf

    elif profile in ("mist_wind", "wind"):
        # v5.0.1 Horizontal drifting organic mist ribbons + fine airborne dust specks
        is_mist = profile == "mist_wind"
        mist_sprites = [
            _make_organic_wisp_sprite(56, 18, (186, 180, 168), 2.3, 0.30 if is_mist else 0.22),
            _make_organic_wisp_sprite(42, 14, (206, 194, 172), 4.7, 0.26 if is_mist else 0.20),
        ]
        dust_sprites = [
            _make_gaussian_sprite(2, (228, 210, 178), 0.72),
            _make_gaussian_sprite(3, (214, 194, 160), 0.52),
        ]
        n_ribbons = (22 if vivid else 16) if is_mist else (14 if vivid else 10)
        n_specks = (64 if vivid else 46)
        ribbons = [
            (
                _qrand(i, 71.1),
                0.22 + _qrand(i, 72.7) * 0.68,
                1,
                10.0 + _qrand(i, 74.3) * 16.0,
                _qrand(i, 75.9) * 2.0 * math.pi,
                i % len(mist_sprites),
                0.45 + 0.45 * _qrand(i, 77.5),
            )
            for i in range(n_ribbons)
        ]
        specks = [
            (
                _qrand(i, 21.3),
                0.08 + _qrand(i, 22.9) * 0.84,
                1 + (i % 2),
                8.0 + _qrand(i, 24.5) * 14.0,
                _qrand(i, 26.1) * 2.0 * math.pi,
                i % len(dust_sprites),
                0.36 + 0.44 * _qrand(i, 27.7),
            )
            for i in range(n_specks)
        ]
        for f in range(n_frames):
            u = f / float(n_frames)
            buf = bytearray(frame_bytes)
            for x0, y0, wraps, wave_y, phase, sp_idx, amp in ribbons:
                px = int(((x0 + u * wraps) % 1.0) * w)
                py = int(y0 * h + math.sin(2.0 * math.pi * u + phase) * wave_y)
                _stamp_additive(buf, w, h, px, py, mist_sprites[sp_idx], amp)
            for x0, y0, wraps, wave_y, phase, sp_idx, amp in specks:
                px = ((x0 + u * wraps) % 1.0) * w
                py = y0 * h + math.sin(2.0 * math.pi * u * wraps + phase) * wave_y
                if sp_idx == 0:
                    _draw_cinematic_rain_streak(buf, w, h, px, py, 16.0, 1.8, (224, 206, 174), amp * 0.45, layer=0)
                else:
                    _stamp_additive(buf, w, h, int(px), int(py), dust_sprites[sp_idx], amp * 0.72)
            yield buf

    elif profile in ("god_rays", "temple"):
        # v5.2.4 Slow-drifting golden bokeh dust motes inside the volumetric sunbeam corridor
        count = 86 if vivid else 62
        sprites = [
            _make_gaussian_sprite(2, (255, 244, 206), 0.92),
            _make_gaussian_sprite(3, (250, 226, 168), 0.76),
            _make_bokeh_ember_sprite(6, (252, 224, 152), (255, 242, 194), 0.56),
            _make_bokeh_ember_sprite(9, (242, 206, 134), (255, 232, 176), 0.40),
        ]
        motes = [
            (
                _qrand(i, 11.1) * w,
                _qrand(i, 12.7) * h * 0.88,
                14.0 + _qrand(i, 14.3) * 26.0,
                8.0 + _qrand(i, 15.9) * 16.0,
                _qrand(i, 17.5) * 2.0 * math.pi,
                1 + (i % 2),
                i % len(sprites),
                0.48 + 0.48 * _qrand(i, 19.3),
            )
            for i in range(count)
        ]
        for f in range(n_frames):
            u = f / float(n_frames)
            buf = bytearray(frame_bytes)
            for bx, by, ax, ay, phase, freq, sp_idx, amp in motes:
                cx = int((bx + math.sin(2.0 * math.pi * u + phase) * ax) % w)
                cy = int((by + math.cos(2.0 * math.pi * u + phase * 0.7) * ay) % h)
                # Corridor weighting aligned to upper-left sun origin radial beams
                ang = math.atan2((cy / float(h)) + 0.12, (cx / float(w)) - 0.18 + 0.001)
                corridor = 0.42 + 0.58 * (0.5 + 0.5 * math.sin(ang * 7.0 - 0.6))
                pulse = 0.42 + 0.58 * (0.5 + 0.5 * math.sin(2.0 * math.pi * u * freq + phase))
                _stamp_additive(buf, w, h, cx, cy, sprites[sp_idx], amp * pulse * corridor)
            yield buf

    else:  # sea & river
        is_sea = profile == "sea"
        count = (44 if vivid else 32) if is_sea else (40 if vivid else 28)
        glint_col = (220, 232, 240) if is_sea else (232, 224, 198)
        sprites = [
            _make_ellipse_sprite(10, 2, glint_col, 0.80),
            _make_ellipse_sprite(16, 3, glint_col, 0.62),
        ]
        glints = [
            (
                _qrand(i, 41.3),
                0.56 + _qrand(i, 42.9) * 0.34,
                1 + (i % 2),
                _qrand(i, 44.5) * 2.0 * math.pi,
                i % len(sprites),
                0.45 + 0.45 * _qrand(i, 46.1),
            )
            for i in range(count)
        ]
        for f in range(n_frames):
            u = f / float(n_frames)
            buf = bytearray(frame_bytes)
            for x0, y0, freq, phase, sp_idx, amp in glints:
                if is_sea:
                    cx = int(((x0 + 0.02 * math.sin(2.0 * math.pi * u + phase)) % 1.0) * w)
                    cy = int(y0 * h + math.sin(2.0 * math.pi * u * freq + phase) * 4.0)
                else:
                    cx = int(((x0 + u * 1.0) % 1.0) * w)
                    cy = int(y0 * h + math.sin(2.0 * math.pi * u * 2.0 + phase) * 2.5)
                twinkle = pow(0.5 + 0.5 * math.sin(2.0 * math.pi * u * freq + phase), 2.2)
                _stamp_additive(buf, w, h, cx, cy, sprites[sp_idx], amp * twinkle)
            yield buf


def ensure_atmosphere_fx_clip(
    profile: str,
    intensity: str,
    cache_dir: Path | str,
    ffmpeg_bin: str = "ffmpeg",
) -> Path | None:
    """
    Returns a cached deterministic 6-second seamless MP4 overlay clip (black background,
    `blend=all_mode=screen` ready) for any profile in `VISUAL_FX_PROFILES`
    and `intensity` (`subtle|vivid`).

    Returns `None` for `'off'`, `'none'`, `'crowd'`, or unknown profiles.
    Uses atomic temp-file + `os.replace` so concurrent workers never observe partial clips.
    """
    norm_prof = str(profile or "").strip().lower()
    norm_int = normalize_fx_intensity(intensity)
    if norm_int == "off" or norm_prof not in VISUAL_FX_PROFILES:
        return None

    cdir = Path(cache_dir)
    cdir.mkdir(parents=True, exist_ok=True)
    target_path = cdir / f"atmo_{FX_CACHE_VERSION}_{norm_prof}_{norm_int}_{FX_WIDTH}x{FX_HEIGHT}_{FX_FPS}fps.mp4"

    try:
        if target_path.is_file() and target_path.stat().st_size > 2048:
            return target_path
    except OSError:
        pass

    tmp_path = cdir / f".{target_path.stem}.{os.getpid()}.tmp.mp4"
    smooth_fc = _build_smooth_field_filter(norm_prof, norm_int)
    filter_complex = (
        f"{smooth_fc}[bg];"
        f"[0:v]format=gbrp[fg];"
        f"[bg][fg]blend=all_mode=screen:all_opacity=1.0:shortest=1,"
        f"setsar=1,fps={FX_FPS},format=yuv420p[vout]"
    )

    cmd = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel", "error",
        "-f", "rawvideo",
        "-pix_fmt", "rgb24",
        "-s", f"{FX_WIDTH}x{FX_HEIGHT}",
        "-r", str(FX_FPS),
        "-i", "pipe:0",
        "-filter_complex", filter_complex,
        "-map", "[vout]",
        "-frames:v", str(FX_TOTAL_FRAMES),
        "-r", str(FX_FPS),
        "-vsync", "cfr",
        "-c:v", "libx264",
        "-preset", "fast",
        "-crf", "18",
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        "-an",
        str(tmp_path),
    ]

    popen_kwargs: dict = {
        "stdin": subprocess.PIPE,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.PIPE,
    }
    if os.name == "nt":
        popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)

    proc = subprocess.Popen(cmd, **popen_kwargs)
    stderr_bytes = b""
    try:
        assert proc.stdin is not None
        for frame_buf in _generate_particle_frames(norm_prof, norm_int):
            proc.stdin.write(frame_buf)
        proc.stdin.close()
        proc.stdin = None
        _, stderr_bytes = proc.communicate(timeout=120)
    except Exception:
        try:
            proc.kill()
            proc.wait(timeout=5)
        except Exception:
            pass
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise

    if proc.returncode != 0 or not tmp_path.is_file() or tmp_path.stat().st_size <= 0:
        err_txt = stderr_bytes.decode("utf-8", errors="replace").strip()
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise RuntimeError(f"Atmosphere FX clip synthesis failed ({norm_prof}/{norm_int}): {err_txt}")

    os.replace(tmp_path, target_path)
    return target_path


# ---------------------------------------------------------------------------
# Real Local Ambience Library Scanner (ZERO Synthetic Audio!)
# ---------------------------------------------------------------------------

def _match_profile_by_prefix(raw_name: str) -> str | None:
    """Matches a filename stem or folder name against the canonical local ambience profile prefixes."""
    stem = normalize_tr_ascii(raw_name).strip()
    if not stem:
        return None
    for profile in _AMBIENCE_DISCOVERY_ORDER:
        for prefix in AMBIENCE_PROFILE_PREFIXES[profile]:
            if stem == prefix or stem.startswith(prefix):
                return profile
    return None


def _is_valid_audio_file(p: Path) -> bool:
    try:
        return p.is_file() and p.suffix.lower() in REAL_AUDIO_EXTS and p.stat().st_size > 0
    except OSError:
        return False


def discover_ambience_library(sfx_root: Path | str) -> dict[str, Path]:
    """
    Scans ONLY real local audio files (`.mp3/.wav/.ogg/.m4a/.flac`) inside
    `<sfx_root>/ambience/` (priority 1) and fallback `<sfx_root>/` (priority 2)
    matching each of the canonical universal ambience profiles by prefix.

    - NEVER synthesizes audio.
    - Silently omits missing profiles (returns dict with only available profiles).
    """
    root = Path(sfx_root) if sfx_root else None
    found: dict[str, Path] = {}
    if root is None or not root.is_dir():
        return found

    ambience_dir = root / "ambience"

    # Pass 1 (Highest priority): sfx-library/ambience/ direct files
    if ambience_dir.is_dir():
        try:
            entries = sorted(ambience_dir.iterdir(), key=lambda p: p.name.lower())
        except OSError:
            entries = []
        for item in entries:
            if item.name.startswith("."):
                continue
            if _is_valid_audio_file(item):
                prof = _match_profile_by_prefix(item.stem)
                if prof and prof not in found:
                    found[prof] = item.resolve()
        # Pass 1b: sfx-library/ambience/<subfolder>/*
        for item in entries:
            if item.name.startswith(".") or not item.is_dir():
                continue
            dir_prof = _match_profile_by_prefix(item.name)
            try:
                sub_files = sorted(item.iterdir(), key=lambda p: p.name.lower())
            except OSError:
                sub_files = []
            for sf in sub_files:
                if sf.name.startswith(".") or not _is_valid_audio_file(sf):
                    continue
                prof = _match_profile_by_prefix(sf.stem) or dir_prof
                if prof and prof not in found:
                    found[prof] = sf.resolve()

    # Pass 2 (Fallback): sfx-library/ root files & matching subdirectories
    try:
        root_entries = sorted(root.iterdir(), key=lambda p: p.name.lower())
    except OSError:
        root_entries = []

    for item in root_entries:
        if item.name.startswith(".") or item.name.lower() == "ambience":
            continue
        if _is_valid_audio_file(item):
            prof = _match_profile_by_prefix(item.stem)
            if prof and prof not in found:
                found[prof] = item.resolve()

    for item in root_entries:
        if item.name.startswith(".") or item.name.lower() == "ambience" or not item.is_dir():
            continue
        dir_prof = _match_profile_by_prefix(item.name)
        try:
            sub_files = sorted(item.iterdir(), key=lambda p: p.name.lower())
        except OSError:
            sub_files = []
        for sf in sub_files:
            if sf.name.startswith(".") or not _is_valid_audio_file(sf):
                continue
            prof = _match_profile_by_prefix(sf.stem) or dir_prof
            if prof and prof not in found:
                found[prof] = sf.resolve()

    return found


def plan_merged_ambience_blocks(
    scene_profiles: list[dict],
    ambience_library: dict[str, Path],
    merge_gap_tol_sec: float = 0.15,
    cooldown_sec: float = AMBIENCE_COOLDOWN_SEC,
    max_coverage_ratio: float = AMBIENCE_MAX_COVERAGE_RATIO,
    total_timeline_sec: float | None = None,
) -> list[dict]:
    """
    Merges consecutive scenes sharing the same ambience profile into continuous
    global-timeline audio blocks (never bridging across brand intro gaps), then applies
    v4.4-A ear-rest pacing rules. Also maps v5.0.1 visual VFX profiles (`rain`, `embers`,
    `mist_wind`, `god_rays`, `smoke`) gracefully to matching real local ambience tracks.
    """
    if not scene_profiles or not ambience_library:
        return []

    raw_blocks: list[dict] = []
    max_observed_end = 0.0
    for item in scene_profiles:
        g_start = max(0.0, float(item.get("global_start_sec", 0.0)))
        g_end = max(g_start, float(item.get("global_end_sec", g_start)))
        if g_end > max_observed_end:
            max_observed_end = g_end
        raw_prof = str(item.get("profile") or "none").strip().lower()
        if raw_prof == "none":
            continue
        prof = raw_prof if raw_prof in ambience_library else _AMBIENCE_AUDIO_FALLBACK.get(raw_prof, raw_prof)
        if prof not in ambience_library:
            continue
        if g_end - g_start < 0.25:
            continue
        scene_num = int(item.get("scene_num", 0))

        if (
            raw_blocks
            and raw_blocks[-1]["profile"] == prof
            and abs(g_start - raw_blocks[-1]["globalEndSec"]) <= merge_gap_tol_sec
        ):
            raw_blocks[-1]["globalEndSec"] = round(max(raw_blocks[-1]["globalEndSec"], g_end), 4)
            raw_blocks[-1]["durationSec"] = round(
                raw_blocks[-1]["globalEndSec"] - raw_blocks[-1]["globalStartSec"], 4
            )
            raw_blocks[-1]["sceneNums"].append(scene_num)
        else:
            raw_blocks.append({
                "profile": prof,
                "path": ambience_library[prof],
                "globalStartSec": round(g_start, 4),
                "globalEndSec": round(g_end, 4),
                "durationSec": round(g_end - g_start, 4),
                "volumeDb": get_ambience_profile_db(prof),
                "sceneNums": [scene_num],
            })

    if not raw_blocks:
        return []

    eff_cooldown = max(0.0, float(cooldown_sec))
    eff_max_ratio = max(0.0, min(1.0, float(max_coverage_ratio)))
    eff_total_span = (
        float(total_timeline_sec)
        if (total_timeline_sec is not None and float(total_timeline_sec) > 0.0)
        else max_observed_end
    )
    max_total_ambience_sec = (
        eff_total_span * eff_max_ratio
        if (eff_total_span > 0.0 and eff_max_ratio < 1.0)
        else float("inf")
    )

    accepted: list[dict] = []
    used_ambience_sec = 0.0

    for blk in raw_blocks:
        b_start = float(blk["globalStartSec"])
        b_end = float(blk["globalEndSec"])
        b_dur = b_end - b_start
        if b_dur < 0.25:
            continue

        if accepted and eff_cooldown > 0.0:
            prev_end = float(accepted[-1]["globalEndSec"])
            if (b_start - prev_end) < (eff_cooldown - 1e-6):
                continue

        remaining_budget = max_total_ambience_sec - used_ambience_sec
        if remaining_budget <= 0.25:
            break
        if b_dur > remaining_budget + 1e-4:
            if remaining_budget < 2.5 and accepted:
                continue
            b_end = round(b_start + remaining_budget, 4)
            b_dur = round(b_end - b_start, 4)
            if b_dur < 0.25:
                continue
            blk = {
                **blk,
                "globalEndSec": b_end,
                "durationSec": b_dur,
            }

        accepted.append(blk)
        used_ambience_sec += float(blk["durationSec"])

    return accepted
