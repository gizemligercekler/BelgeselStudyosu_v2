#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v4.2-E — Deterministik Atmosfer Siniflandirici, Hafif FX Motoru & Lokal Ortam Sesi Tarayicisi
----------------------------------------------------------------------------------------------------------------
- Yalnizca standart Python + FFmpeg (Playwright/Chrome yok, ucuncu parti kutuphane yok, 0 random, 0 LLM).
- %100 evrensel cok-turlu tasarim (tarih, din, mitoloji, bilim, siyaset, haber, roman).
- Infografik / ozel HTML / marka kliplerine ASLA gorsel efekt uygulamaz.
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

FX_CACHE_VERSION = "v495"
FX_WIDTH = 960
FX_HEIGHT = 540
FX_FPS = 30
FX_DURATION_SEC = 6.0
FX_TOTAL_FRAMES = int(round(FX_DURATION_SEC * FX_FPS))  # 180 frames seamless periodic loop

ALL_AMBIENCE_PROFILES: tuple[str, ...] = (
    "lightning",
    "fire",
    "sea",
    "river",
    "storm",
    "wind",
    "temple",
    "crowd",
)
VISUAL_FX_PROFILES: tuple[str, ...] = (
    "lightning",
    "fire",
    "temple",
    "wind",
    "storm",
    "sea",
    "river",
)
VALID_ATMOSPHERE_TAGS: frozenset[str] = frozenset(ALL_AMBIENCE_PROFILES) | frozenset({"none"})
VALID_FX_INTENSITIES: tuple[str, ...] = ("off", "subtle", "vivid")

EXCLUDED_VISUAL_TEMPLATES: frozenset[str] = frozenset({
    "custom_html",
    "data_chart",
    "route_map",
    "timeline_bar",
    "highlighter_doc",
    "split_compare",
    "brand_intro",
    "brand_outro",
})

REAL_AUDIO_EXTS: frozenset[str] = frozenset({".mp3", ".wav", ".ogg", ".m4a", ".flac"})

# Restrained, non-fatiguing screen-blend opacities per profile & intensity
PROFILE_OPACITY: dict[str, dict[str, float]] = {
    "lightning": {"subtle": 0.22, "vivid": 0.34},
    "fire": {"subtle": 0.16, "vivid": 0.26},
    "temple": {"subtle": 0.13, "vivid": 0.21},
    "wind": {"subtle": 0.11, "vivid": 0.18},
    "storm": {"subtle": 0.14, "vivid": 0.22},
    "sea": {"subtle": 0.09, "vivid": 0.15},
    "river": {"subtle": 0.09, "vivid": 0.15},
}

# v4.4-A Refined, non-fatiguing ambience levels & breathing-room policy
AMBIENCE_DEFAULT_DB: float = -30.0
AMBIENCE_PROFILE_DB: dict[str, float] = {
    "lightning": -29.0,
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
    "fire": ("fire", "ates", "flame", "torch"),
    "sea": ("sea", "ocean", "waves", "deniz", "seagull", "marti"),
    "river": ("river", "water", "stream", "nehir"),
    "storm": ("storm", "rain", "thunder", "firtina", "yagmur"),
    "wind": ("wind", "desert", "steppe", "ruzgar"),
    "temple": ("temple", "sanctuary", "room_tone", "tapinak"),
    "crowd": ("crowd", "city", "market", "bazaar", "kalabalik", "sehir"),
}

# Tie-breaker specificity priority (higher specificity wins equal scores)
_PROFILE_TIE_PRIORITY: dict[str, int] = {
    "lightning": 8,
    "storm": 7,
    "fire": 6,
    "river": 5,
    "sea": 4,
    "temple": 3,
    "crowd": 2,
    "wind": 1,
}

# Turkish + English ASCII-folded regex patterns (pattern, weight)
# v4.4-A: Concrete, high-precision visual cues only (bare "ocak" removed so "ocak izleri" never false-triggers fire)
# v4.9.5: Dedicated `lightning` profile for explicit lightning / thunder scenes (0 LLM auto-detect)
_CLASSIFIER_RULES: dict[str, tuple[tuple[re.Pattern[str], int], ...]] = {
    "lightning": (
        (re.compile(r"\bgok\s+gurultu\w*\b"), 5),
        (re.compile(r"\bgok\s+gurle\w*\b"), 5),
        (re.compile(r"\b(simsek\w*|yildirim\w*)\b"), 5),
        (re.compile(r"\b(lightning\w*|thunderbolt\w*|thunderstorm\w*|thunder\w*)\b"), 5),
    ),
    "fire": (
        (re.compile(r"\bsunak\s+ates\w*\b"), 4),
        (re.compile(r"\baltar\s+fire\w*\b"), 4),
        (re.compile(r"\b(yanan\s+ocak\w*|ates\s+ocag\w*|ocak\s+ates\w*|ates\s+basi\w*|yanan\s+ates\w*)\b"), 4),
        (re.compile(r"\b(campfire|bonfire|wildfire|hearth\s+fire|firepit|blazing\s+fire)\b"), 4),
        (re.compile(r"\b(torch(?:es|light)?|flame\w*|ember\w*)\b"), 3),
        (re.compile(r"\b(ates(?:i|in|e|te|ten|ler\w*|li)?|mesale\w*|alev\w*|yangin\w*)\b"), 3),
        (re.compile(r"\b(yanan\s+kor\w*|kor\s+alev\w*|koz(?:ler\w*|de|u)?)\b"), 3),
    ),
    "storm": (
        (re.compile(r"\b(firtina\w*|yagmur\w*|saganak\w*)\b"), 3),
        (re.compile(r"\b(storm\w*|rain(?:ing|fall|drop\w*|y)?|tempest\w*|downpour\w*)\b"), 3),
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
        (re.compile(r"\bantik\s+kalinti\w*\b"), 3),
        (re.compile(r"\b(bozkir\w*|col(?:de|un|u|ler\w*|e|den)?|plato\w*|harabe\w*|ruzgar\w*)\b"), 3),
        (re.compile(r"\b(steppe\w*|desert\w*|plateau\w*|mountain\w*|ruins?|wind(?:y|s)?)\b"), 3),
        (re.compile(r"\bdag(?:i|da|dan|a|lar\w*|lik\w*|in)?\b"), 2),
        (re.compile(r"\btepe(?:si|de|ye|den|ler\w*|nin)?\b"), 2),
        (re.compile(r"\bkum(?:u|da|dan|lar\w*|sal\w*|firtina\w*)?\b"), 2),
    ),
}

# v4.4-A Negative Context Shield: explicitly blocks false-positive ambience on extinguished/dry/metaphor contexts
_NEGATIVE_CONTEXT_RULES: dict[str, re.Pattern[str]] = {
    "lightning": re.compile(
        r"\b("
        r"simsek\s+yok\w*|yildirim\s+yok\w*|firtina\s+yok\w*|yagmur\s+yok\w*|"
        r"no\s+lightning|no\s+thunder|no\s+storm|metafor\w*|mecaz\w*|yazi\s+yok\w*"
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
    # Handle Turkish dotted/dotless I explicitly before lowercasing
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


def _normalize_filename_tokens(raw_name: str) -> str:
    """Extracts human-readable tokens from a relative filename/label (e.g. `media/04_night_torch.png`)."""
    s = str(raw_name or "").strip()
    if not s:
        return ""
    stem = Path(s).stem
    cleaned = re.sub(r"[^A-Za-z0-9\u00C0-\u024F\u0100-\u017F]+", " ", stem).strip()
    return cleaned


def _collect_scene_text_buckets(scene: dict | None) -> tuple[str, str]:
    """
    Collects `(visual_text, narration_text)` from both parsed and raw scene dicts.
    Visual/prompt/title/filename cues take strict precedence over narration text.
    """
    visual_parts: list[str] = []
    narration_parts: list[str] = []

    for d in _iter_scene_dicts(scene):
        for k in (
            "visualPrompt",
            "visual_prompt",
            "imagePrompt",
            "image_prompt",
            "visualDescription",
            "visual_description",
            "stockQuery",
            "stock_query",
            "title",
            "cleanTitle",
            "clean_title",
        ):
            v = d.get(k)
            if isinstance(v, str) and v.strip():
                visual_parts.append(v.strip())
        for fk in ("filename", "file", "label"):
            fv = d.get(fk)
            if isinstance(fv, str) and fv.strip():
                tok = _normalize_filename_tokens(fv)
                if tok:
                    visual_parts.append(tok)
        sq = d.get("stockQueries")
        if isinstance(sq, list):
            for item in sq:
                if isinstance(item, str) and item.strip():
                    visual_parts.append(item.strip())
        for k in ("narration", "matchedExcerpt", "matched_excerpt", "transcriptSnippet", "transcript_snippet", "text"):
            v = d.get(k)
            if isinstance(v, str) and v.strip():
                narration_parts.append(v.strip())

    return (
        normalize_tr_ascii(" ".join(visual_parts)),
        normalize_tr_ascii(" ".join(narration_parts)),
    )


def classify_scene_atmosphere(scene: dict | None) -> str:
    """
    Universal 0-LLM deterministic atmosphere classifier (v4.4-A strict visual-first + negative shield).
    Returns one of: `'fire' | 'sea' | 'river' | 'storm' | 'wind' | 'temple' | 'crowd' | 'none'`.

    Strict precision rules:
      1. Infographics / custom_html / brand clips ALWAYS return `'none'`.
      2. Explicit `atmosphereTag` is honored (except excluded templates).
      3. Negative Context Shield blocks `fire`/`storm` in extinguished/ash/dry/metaphor contexts
         (e.g. `"sönmüş"`, `"ocak izleri"`, `"kül"`, `"ateş yok"`, `"yağmur yok"`, `"kuru"`, `"yazı yok"`, `"metafor"`).
      4. Visual-first gating:
         - A profile qualifies immediately when visual description / prompt / filename / title
           contains a concrete visual cue (`visual_hits >= 1` and `visual_score >= 3`).
         - Otherwise (if no visual text describes a concrete atmosphere), narration alone can ONLY
           trigger when there is NO contradicting non-empty visual description AND narration contains
           at least 2 independent strong cues (`narration_hits >= 2` and `narration_score >= 6`)
           without metaphor/absence markers.
    """
    if not isinstance(scene, dict):
        return "none"

    if is_excluded_atmosphere_scene(scene):
        return "none"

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

    # Determine if scene actually carries descriptive visual text (beyond bare scene_01 tokens)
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

    # Compute eligible final scores
    scores: dict[str, int] = {p: 0 for p in ALL_AMBIENCE_PROFILES}
    any_visual_match = any(visual_hits[p] >= 1 and visual_scores[p] >= 3 for p in ALL_AMBIENCE_PROFILES)

    for profile in ALL_AMBIENCE_PROFILES:
        if visual_hits[profile] >= 1 and visual_scores[profile] >= 3:
            # Concrete visual cue confirmed: visual carries double weight + corroborating narration
            scores[profile] = visual_scores[profile] * 2 + narration_scores[profile]
        elif (
            profile == "lightning"
            and not has_general_metaphor
            and narration_hits["lightning"] >= 1
            and narration_scores["lightning"] >= 4
        ):
            # v4.9.5: Explicit şimşek/yıldırım/thunder/lightning cue auto-enables lightning FX (0 LLM)
            scores["lightning"] = narration_scores["lightning"] * 2
        elif (
            not any_visual_match
            and not has_visual_description
            and not has_general_metaphor
            and narration_hits[profile] >= 2
            and narration_scores[profile] >= 6
        ):
            # No visual text at all: allow narration ONLY when >= 2 independent strong cues agree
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
# Deterministic Periodic Sparse-Particle + Smooth-Field FX Synthesizer
# (Pure stdlib Python + FFmpeg — 0 random, <1s per cached 6s 960x540 clip)
# ---------------------------------------------------------------------------

def _qrand(idx: int, salt: float) -> float:
    """Deterministic quasi-random number in [0.0, 1.0) using golden-ratio Weyl sequence (0 random)."""
    v = (idx + 1) * 0.6180339887498949 + salt * 0.7548776662466927
    return v - math.floor(v)


def _make_gaussian_sprite(radius: int, color_rgb: tuple[int, int, int], peak_scale: float = 1.0) -> list[tuple[int, int, int, int, int]]:
    """Precomputes a soft radial Gaussian sprite as sparse `(dx, dy, r, g, b)` offsets."""
    r_max = max(1, int(radius))
    sigma = max(0.8, r_max * 0.48)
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


def _make_ellipse_sprite(rx: int, ry: int, color_rgb: tuple[int, int, int], peak_scale: float = 1.0) -> list[tuple[int, int, int, int, int]]:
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
    if alpha <= 0.02:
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


def _draw_soft_streak(
    buf: bytearray,
    width: int,
    height: int,
    x0: float,
    y0: float,
    dx_total: float,
    dy_total: float,
    steps: int,
    color_rgb: tuple[int, int, int],
    alpha: float,
) -> None:
    """Draws a tapered, anti-aliased diagonal rain/wind streak into an RGB24 bytearray."""
    if alpha <= 0.02 or steps <= 1:
        return
    cr, cg, cb = color_rgb
    row_stride = width * 3
    inv_s = 1.0 / float(steps)
    for s in range(steps):
        u = s * inv_s
        # Soft fade at head & tail of streak
        taper = math.sin(math.pi * u) * alpha
        px = int(x0 + dx_total * u)
        py = int(y0 + dy_total * u)
        if 1 <= px < width - 1 and 0 <= py < height:
            pr = int(cr * taper)
            pg = int(cg * taper)
            pb = int(cb * taper)
            off = py * row_stride + px * 3
            nr = buf[off] + pr
            ng = buf[off + 1] + pg
            nb = buf[off + 2] + pb
            buf[off] = 255 if nr > 255 else nr
            buf[off + 1] = 255 if ng > 255 else ng
            buf[off + 2] = 255 if nb > 255 else nb
            # Soft 1px lateral feather for anti-aliased filmic rain
            fr = pr >> 2
            fg = pg >> 2
            fb = pb >> 2
            if fr > 0 or fg > 0 or fb > 0:
                off_r = off + 3
                buf[off_r] = min(255, buf[off_r] + fr)
                buf[off_r + 1] = min(255, buf[off_r + 1] + fg)
                buf[off_r + 2] = min(255, buf[off_r + 2] + fb)


def _draw_lightning_segment(
    buf: bytearray,
    width: int,
    height: int,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    core_rgb: tuple[int, int, int],
    halo_rgb: tuple[int, int, int],
    alpha: float,
    thick: bool = True,
) -> None:
    """Draws a crisp anti-aliased lightning bolt segment with soft blue-white halo (0 random)."""
    if alpha <= 0.02:
        return
    dx = x1 - x0
    dy = y1 - y0
    dist = math.hypot(dx, dy)
    steps = max(2, int(dist * 1.4))
    cr, cg, cb = core_rgb
    hr, hg, hb = halo_rgb
    row_stride = width * 3
    a = min(1.0, alpha)
    inv_s = 1.0 / float(steps)
    halo_offsets = ((-2, 0), (-1, 0), (1, 0), (2, 0), (0, -1), (0, 1)) if thick else ((-1, 0), (1, 0))
    for s in range(steps + 1):
        u = s * inv_s
        px = int(round(x0 + dx * u))
        py = int(round(y0 + dy * u))
        if 2 <= px < width - 2 and 1 <= py < height - 1:
            off = py * row_stride + px * 3
            buf[off] = min(255, buf[off] + int(cr * a))
            buf[off + 1] = min(255, buf[off + 1] + int(cg * a))
            buf[off + 2] = min(255, buf[off + 2] + int(cb * a))
            for ox, oy in halo_offsets:
                w_h = 0.48 if (abs(ox) + abs(oy)) == 1 else 0.22
                ho = (py + oy) * row_stride + (px + ox) * 3
                buf[ho] = min(255, buf[ho] + int(hr * a * w_h))
                buf[ho + 1] = min(255, buf[ho + 1] + int(hg * a * w_h))
                buf[ho + 2] = min(255, buf[ho + 2] + int(hb * a * w_h))


def _draw_branched_lightning_bolt(
    buf: bytearray,
    width: int,
    height: int,
    anchor_x: float,
    alpha: float,
    variant: int,
) -> None:
    """Draws a deterministic branched natural sky lightning bolt in the upper ~50% of the frame."""
    if alpha <= 0.02:
        return
    core_rgb = (242, 249, 255)
    halo_rgb = (158, 206, 255)
    pts: list[tuple[float, float]] = [(anchor_x, 0.0)]
    cx = anchor_x
    drop_h = height * (0.44 if variant % 2 == 0 else 0.40)
    segs = 7
    for s in range(1, segs + 1):
        jitter = (_qrand(variant * 19 + s * 7, 61.3) - 0.5) * (width * 0.055)
        cx = max(width * 0.12, min(width * 0.88, cx + jitter))
        cy = (drop_h * s) / float(segs)
        pts.append((cx, cy))

    for i in range(len(pts) - 1):
        _draw_lightning_segment(
            buf, width, height,
            pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1],
            core_rgb, halo_rgb, alpha, thick=True,
        )

    # Two natural secondary branches
    for fk, idx in enumerate((2, 4)):
        ox, oy = pts[idx]
        sign = 1.0 if ((variant + fk) % 2 == 0) else -1.0
        fx1 = ox + sign * (width * (0.032 + 0.018 * _qrand(variant * 11 + fk, 73.1)))
        fy1 = oy + height * (0.065 + 0.03 * _qrand(variant * 11 + fk, 79.7))
        fx2 = fx1 + sign * (width * (0.025 + 0.015 * _qrand(variant * 13 + fk, 83.9)))
        fy2 = fy1 + height * (0.055 + 0.025 * _qrand(variant * 13 + fk, 89.3))
        _draw_lightning_segment(
            buf, width, height, ox, oy, fx1, fy1,
            core_rgb, halo_rgb, alpha * 0.68, thick=False,
        )
        _draw_lightning_segment(
            buf, width, height, fx1, fy1, fx2, fy2,
            core_rgb, halo_rgb, alpha * 0.48, thick=False,
        )


def _build_smooth_field_filter(profile: str, intensity: str) -> str:
    """
    Returns an FFmpeg C-speed `geq` + `scale` + `gblur` filter chain that synthesizes a
    seamless 6.0s periodic smooth volumetric atmospheric layer (bottom fire glow, diagonal
    temple god rays, desert haze, gentle upper-storm cloud breath, or water shimmer band).
    Runs at 160x90 and smoothly upscales to 960x540 for band-free optical softness.
    """
    vivid = intensity == "vivid"
    gain = 1.18 if vivid else 1.00
    # Periodic phase over exact 6.0s loop: 2*PI*T/6.0
    w1 = "(2*PI*T/6.0)"
    w2 = "(4*PI*T/6.0)"

    if profile == "fire":
        # Warm breathing amber glow along bottom 42% + subtle rising warm smoke wisp
        # Pure black in upper 55% of frame -> zero tinting of faces/sky!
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
        # Upper-diagonal soft volumetric god rays slanting top-left -> lower-right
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
        # Subtle warm-sand horizontal atmospheric haze drifting left-to-right
        haze = (
            f"(0.50+0.50*sin(Y/H*5.5+sin(X/W*3.0-{w1})*0.9))*"
            f"pow(sin(PI*Y/H),1.3)*"
            f"(0.60+0.40*sin(X/W*2.5-{w1}))"
        )
        r_expr = f"clip({132 * gain:.1f}*{haze},0,255)"
        g_expr = f"clip({114 * gain:.1f}*{haze},0,255)"
        b_expr = f"clip({86 * gain:.1f}*{haze},0,255)"
        blur_sigma = 16
    elif profile == "lightning":
        # v4.9.5: Two localized upper-sky lightning cloud glow swells over 6.0s loop (at t=1.1s & t=4.2s)
        # Strictly localized to upper ~46% of frame -> natural sky illumination, ZERO full-white strobe!
        p1 = "pow(max(0,cos(PI*clip((T-1.10)/0.55,-0.5,0.5))),3.0)"
        p2 = "pow(max(0,cos(PI*clip((T-4.20)/0.55,-0.5,0.5))),3.0)"
        m1 = "pow(max(0,1.0-Y/H/0.46),1.7)*exp(-pow((X/W-0.68)/0.34,2))"
        m2 = "pow(max(0,1.0-Y/H/0.44),1.7)*exp(-pow((X/W-0.30)/0.34,2))"
        sky_base = "0.14*pow(max(0,1.0-Y/H/0.42),1.9)"
        glow = f"({sky_base}+0.86*{m1}*{p1}+0.78*{m2}*{p2})"
        r_expr = f"clip({172 * gain:.1f}*{glow},0,255)"
        g_expr = f"clip({198 * gain:.1f}*{glow},0,255)"
        b_expr = f"clip({236 * gain:.1f}*{glow},0,255)"
        blur_sigma = 16
    elif profile == "storm":
        # Very gentle, slow upper-cloud cool silver-blue luminance swell (NEVER harsh flash/strobe!)
        # Single smooth raised-cosine pulse centered at t=2.4s (width ~2.0s)
        cloud_pulse = f"(0.28+0.72*pow(max(0,cos(PI*clip((T-2.4)/1.9,-0.5,0.5))),2.4))"
        mask = f"pow(max(0,1.0-Y/H/0.46),1.8)*(0.55+0.45*sin(PI*X/W+0.5))"
        r_expr = f"clip({128 * gain:.1f}*{mask}*{cloud_pulse},0,255)"
        g_expr = f"clip({148 * gain:.1f}*{mask}*{cloud_pulse},0,255)"
        b_expr = f"clip({178 * gain:.1f}*{mask}*{cloud_pulse},0,255)"
        blur_sigma = 18
    elif profile == "sea":
        # Gentle lower-mid water reflection / sunlit wave shimmer band (0.52H .. 0.94H)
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
        # Smooth flowing downstream river shimmer across lower-mid band (0.54H .. 0.92H)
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


def _generate_particle_frames(profile: str, intensity: str):
    """
    Yields exact `FX_TOTAL_FRAMES` (180) raw RGB24 `bytearray` frames (`960x540`)
    for the sparse particle layer with 100% seamless periodic 6.0s wrapping & 0 random.
    """
    w, h = FX_WIDTH, FX_HEIGHT
    n_frames = FX_TOTAL_FRAMES
    vivid = intensity == "vivid"
    frame_bytes = w * h * 3

    if profile == "fire":
        count = 54 if vivid else 40
        sprites = [
            _make_gaussian_sprite(3, (255, 195, 95), 0.95),
            _make_gaussian_sprite(5, (255, 145, 55), 0.85),
            _make_gaussian_sprite(7, (235, 105, 35), 0.65),
        ]
        particles = [
            (
                _qrand(i, 1.3) * w,
                _qrand(i, 2.7),
                1 + int(_qrand(i, 4.1) * 2),  # integer cycles per 6s -> seamless loop!
                10.0 + _qrand(i, 5.9) * 24.0,
                _qrand(i, 7.3) * 2.0 * math.pi,
                i % len(sprites),
                0.55 + 0.45 * _qrand(i, 9.1),
            )
            for i in range(count)
        ]
        for f in range(n_frames):
            u = f / float(n_frames)
            buf = bytearray(frame_bytes)
            for bx, y_off, cycles, sway, phase, sp_idx, amp in particles:
                prog = (y_off + u * cycles) % 1.0
                # Rise smoothly from bottom (1.03*h) up to upper-mid (0.18*h)
                cy = int((1.03 - prog * 0.85) * h)
                cx = int((bx + math.sin(2.0 * math.pi * u * cycles + phase) * sway) % w)
                # Smooth fade in at bottom, fade out near top
                life_fade = math.sin(math.pi * prog)
                flicker = 0.72 + 0.28 * math.sin(2.0 * math.pi * u * 3.0 + phase)
                _stamp_additive(buf, w, h, cx, cy, sprites[sp_idx], amp * life_fade * flicker)
            yield buf

    elif profile == "temple":
        count = 60 if vivid else 44
        sprites = [
            _make_gaussian_sprite(2, (255, 244, 212), 0.85),
            _make_gaussian_sprite(4, (245, 228, 185), 0.65),
            _make_gaussian_sprite(6, (230, 208, 160), 0.45),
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
                0.45 + 0.45 * _qrand(i, 19.3),
            )
            for i in range(count)
        ]
        for f in range(n_frames):
            u = f / float(n_frames)
            buf = bytearray(frame_bytes)
            for bx, by, ax, ay, phase, freq, sp_idx, amp in motes:
                cx = int((bx + math.sin(2.0 * math.pi * u + phase) * ax) % w)
                cy = int((by + math.cos(2.0 * math.pi * u + phase * 0.7) * ay) % h)
                pulse = 0.45 + 0.55 * (0.5 + 0.5 * math.sin(2.0 * math.pi * u * freq + phase))
                _stamp_additive(buf, w, h, cx, cy, sprites[sp_idx], amp * pulse)
            yield buf

    elif profile == "wind":
        count = 68 if vivid else 48
        sprites = [
            _make_gaussian_sprite(2, (226, 206, 170), 0.75),
            _make_gaussian_sprite(4, (212, 188, 150), 0.55),
        ]
        grains = [
            (
                _qrand(i, 21.3),
                0.08 + _qrand(i, 22.9) * 0.84,
                1 + (i % 2),  # exact integer horizontal wraps per 6s
                10.0 + _qrand(i, 24.5) * 18.0,
                _qrand(i, 26.1) * 2.0 * math.pi,
                i % len(sprites),
                0.42 + 0.48 * _qrand(i, 27.7),
            )
            for i in range(count)
        ]
        for f in range(n_frames):
            u = f / float(n_frames)
            buf = bytearray(frame_bytes)
            for x0, y0, wraps, wave_y, phase, sp_idx, amp in grains:
                px = ((x0 + u * wraps) % 1.0) * w
                py = y0 * h + math.sin(2.0 * math.pi * u * wraps + phase) * wave_y
                if sp_idx == 0:
                    _draw_soft_streak(buf, w, h, px, py, 20.0, 2.0, 12, (225, 204, 168), amp * 0.75)
                else:
                    _stamp_additive(buf, w, h, int(px), int(py), sprites[sp_idx], amp * 0.85)
            yield buf

    elif profile == "lightning":
        count = 86 if vivid else 62
        drops = [
            (
                _qrand(i, 51.1),
                _qrand(i, 52.7),
                3 + (i % 3),
                26.0 + _qrand(i, 54.3) * 24.0,
                0.34 + 0.38 * _qrand(i, 55.9),
            )
            for i in range(count)
        ]
        rain_col = (188, 212, 240)
        # Two deterministic branched sky strikes over 6.0s loop (synced with smooth sky glow at t=1.1s & t=4.2s)
        strikes = (
            (1.10, w * 0.68, 0),
            (4.20, w * 0.30, 1),
        )
        for f in range(n_frames):
            u = f / float(n_frames)
            t_sec = u * FX_DURATION_SEC
            buf = bytearray(frame_bytes)
            for x0, y0, cycles, length, amp in drops:
                prog = (y0 + u * cycles) % 1.0
                py = prog * (h + 60) - 30.0
                px = ((x0 - prog * 0.16) % 1.0) * w
                dx_s = -length * 0.26
                dy_s = length
                _draw_soft_streak(buf, w, h, px, py, dx_s, dy_s, int(length * 0.65), rain_col, amp)
            for s_time, s_anchor_x, s_var in strikes:
                dt = t_sec - s_time
                pulse = 0.0
                if -0.06 <= dt <= 0.14:
                    p = (dt + 0.06) / 0.20
                    pulse = math.sin(p * math.pi)
                elif 0.18 <= dt <= 0.34:
                    p = (dt - 0.18) / 0.16
                    pulse = 0.65 * math.sin(p * math.pi)
                if pulse > 0.04:
                    _draw_branched_lightning_bolt(buf, w, h, s_anchor_x, pulse * (0.95 if vivid else 0.80), s_var)
            yield buf

    elif profile == "storm":
        count = 92 if vivid else 68
        drops = [
            (
                _qrand(i, 31.1),
                _qrand(i, 32.7),
                3 + (i % 3),  # integer fall cycles per 6s -> smooth steady rain
                28.0 + _qrand(i, 34.3) * 26.0,
                0.38 + 0.42 * _qrand(i, 35.9),
            )
            for i in range(count)
        ]
        rain_col = (195, 215, 238)
        for f in range(n_frames):
            u = f / float(n_frames)
            buf = bytearray(frame_bytes)
            for x0, y0, cycles, length, amp in drops:
                prog = (y0 + u * cycles) % 1.0
                # Diagonal rain falling slightly right-to-left
                py = prog * (h + 60) - 30.0
                px = ((x0 - prog * 0.14) % 1.0) * w
                dx_s = -length * 0.24
                dy_s = length
                _draw_soft_streak(buf, w, h, px, py, dx_s, dy_s, int(length * 0.65), rain_col, amp)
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
                    # River glints flow gently downstream left-to-right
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
    `blend=all_mode=screen` ready) for `profile` (`fire|temple|wind|storm|sea|river`)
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

    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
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
    """Matches a filename stem or folder name against the 7 ambience profile prefixes."""
    stem = normalize_tr_ascii(raw_name).strip()
    if not stem:
        return None
    for profile in ALL_AMBIENCE_PROFILES:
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
    matching each of the 7 universal ambience profiles by prefix.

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
    v4.4-A ear-rest pacing rules:
      - Unbroken same-profile continuation merges freely within `merge_gap_tol_sec`.
      - After an ambience block closes, enforces a silent breathing cooldown of at least
        `cooldown_sec` (default `20.0s`) before the next distinct ambience block can start.
      - Caps total ambience duration across the documentary to `max_coverage_ratio`
        (default `0.40`, ~35-40% of total timeline) so ears never fatigue.
      - Attaches refined per-profile `volumeDb` (`-30.0 dB` general, `-31.0 dB` fire, `-34.0 dB` crowd).

    Each input entry in `scene_profiles` must have:
      `{"scene_num": int, "profile": str, "global_start_sec": float, "global_end_sec": float}`
    Returns list of:
      `{"profile": str, "path": Path, "globalStartSec": float, "globalEndSec": float, "durationSec": float, "volumeDb": float, "sceneNums": list[int]}`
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
        prof = str(item.get("profile") or "none").strip().lower()
        if prof == "none" or prof not in ambience_library:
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

        # Enforce mandatory silent ear-rest gap after previous ambience block closed
        if accepted and eff_cooldown > 0.0:
            prev_end = float(accepted[-1]["globalEndSec"])
            if (b_start - prev_end) < (eff_cooldown - 1e-6):
                continue

        # Enforce total documentary ambience density budget (~35-40% max)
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
