#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v2 — v4.3-D Micro-SFX Gecis Sesleri Motoru (micro_sfx.py)
---------------------------------------------------------------------------
%100 Evrensel · 0 Sentetik Ses · 0 LLM · 0.0000s Drift · Anti-Spam (>= 3.5s)

Kurallar:
  1. KESIN KURAL: ASLA yapay/sentetik ton veya gurultu uretmez.
     Yalnizca `sfx-library/sfx/` ve `sfx-library/` klasorlerindeki gercek
     lokal ses dosyalarini (`.wav`, `.mp3`, `.ogg`, `.flac`) kesfeder.
  2. 4 Evrensel Gecis Kategorisi:
     - `chapter`     : `impact`, `bell`, `chapter`, `boom`, `hit` (BOLUM 2+ girisleri)
     - `infographic` : `whoosh`, `swoosh`, `slide`, `transition` (`custom_html` / motion infografik girisleri)
     - `cta`         : `click`, `pop`, `cta`, `chime`, `notify` (YouTube CTA bindirmesi girisleri)
     - `reveal`      : `reveal`, `riser`, `intro`, `swell` (`after_hook` kanca sonrasi intro gecisi)
  3. Kulak Dostu Miksaj & Anti-Spam Kalkani:
     - Tum zaman damgalari `TimelineOffsetMapper` uzerinden `0.0000s` drift ile hesaplanir
       (`after_hook` + `chapter_pause_sec` dahil).
     - Iki mikro SFX arasinda en az `3.5s` soguma suresi (*anti-spam*) zorunludur.
     - Rafine dusuk seviye (`-26.0 dB` — anlaticiyi ASLA bastirmaz), yumusak fade-in/out ile
       2-pass `-14.0 LUFS` + True-Peak limitleyici hattina beslenir.
     - Kutuphanede dosya yoksa sifir hata ile sessizce atlar ve
       `[MICRO_SFX] 0/4 local files ready -> skipped gracefully` loglar.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable
import json
import math
import re

MICRO_SFX_EXTENSIONS: frozenset[str] = frozenset({".wav", ".mp3", ".ogg", ".flac"})

MICRO_SFX_CATEGORIES: tuple[str, ...] = ("chapter", "infographic", "cta", "reveal")

MICRO_SFX_KEYWORDS: dict[str, tuple[str, ...]] = {
    "chapter": ("impact", "bell", "chapter", "boom", "hit"),
    "infographic": ("whoosh", "swoosh", "slide", "transition"),
    "cta": ("click", "pop", "cta", "chime", "notify"),
    "reveal": ("reveal", "riser", "intro", "swell"),
}

MICRO_SFX_LABELS_TR: dict[str, str] = {
    "chapter": "Bölüm Geçişi",
    "infographic": "İnfografik / Motion",
    "cta": "YouTube CTA",
    "reveal": "Kanca Sonrası Intro",
}

MICRO_SFX_PRIORITY: dict[str, int] = {
    "reveal": 0,
    "chapter": 1,
    "cta": 2,
    "infographic": 3,
}

MICRO_SFX_COOLDOWN_SEC: float = 3.5
MICRO_SFX_DEFAULT_DB: float = -26.0
MICRO_SFX_FADE_IN_SEC: float = 0.015
MICRO_SFX_FADE_OUT_SEC: float = 0.22
MICRO_SFX_MAX_DURATION_SEC: float = 2.4

_TR_FOLD_MAP = str.maketrans({
    "ç": "c",
    "ğ": "g",
    "ı": "i",
    "İ": "i",
    "ö": "o",
    "ş": "s",
    "ü": "u",
    "Ç": "c",
    "Ğ": "g",
    "Ö": "o",
    "Ş": "s",
    "Ü": "u",
    "â": "a",
    "î": "i",
    "û": "u",
    "Â": "a",
    "Î": "i",
    "Û": "u",
})


def _fold_ascii_lower(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(text or "").translate(_TR_FOLD_MAP).lower()).strip()


def _match_category_for_stem(stem: str) -> str | None:
    """Deterministically matches a filename stem against the 4 Micro-SFX categories."""
    raw = str(stem or "").translate(_TR_FOLD_MAP).lower()
    if not raw:
        return None
    for category in MICRO_SFX_CATEGORIES:
        for kw in MICRO_SFX_KEYWORDS[category]:
            if kw in raw:
                return category
    return None


def _iter_candidate_audio_files(sfx_root: Path) -> list[tuple[int, Path]]:
    """
    Yields real, non-empty local audio files inside `sfx-library/sfx/` (priority 0)
    and `sfx-library/` (priority 1), explicitly skipping `ambience/`.
    Sorted deterministically for 100% reproducible selection.
    """
    candidates: list[tuple[int, Path]] = []
    if not sfx_root.exists() or not sfx_root.is_dir():
        return candidates

    sfx_sub = sfx_root / "sfx"
    if sfx_sub.exists() and sfx_sub.is_dir():
        for entry in sorted(sfx_sub.rglob("*"), key=lambda p: p.as_posix().lower()):
            if not entry.is_file():
                continue
            if entry.suffix.lower() not in MICRO_SFX_EXTENSIONS:
                continue
            try:
                if entry.stat().st_size <= 0:
                    continue
            except OSError:
                continue
            candidates.append((0, entry))

    for entry in sorted(sfx_root.iterdir(), key=lambda p: p.name.lower()):
        if entry.is_dir():
            name_low = entry.name.lower()
            if name_low in ("ambience", "sfx", "events"):
                continue
            # Also support shallow category subfolders like sfx-library/chapter/*.wav
            for sub_entry in sorted(entry.iterdir(), key=lambda p: p.name.lower()):
                if not sub_entry.is_file():
                    continue
                if sub_entry.suffix.lower() not in MICRO_SFX_EXTENSIONS:
                    continue
                try:
                    if sub_entry.stat().st_size <= 0:
                        continue
                except OSError:
                    continue
                candidates.append((1, sub_entry))
            continue
        if not entry.is_file():
            continue
        if entry.suffix.lower() not in MICRO_SFX_EXTENSIONS:
            continue
        try:
            if entry.stat().st_size <= 0:
                continue
        except OSError:
            continue
        candidates.append((1, entry))

    return candidates


def discover_micro_sfx_library(sfx_root: Path | str) -> dict[str, Path]:
    """
    Discovers ONLY real existing non-empty local audio files in `sfx-library/` and
    `sfx-library/sfx/` across the 4 universal categories (`chapter`, `infographic`,
    `cta`, `reveal`). Never creates or synthesizes any audio file.
    """
    root = Path(sfx_root)
    found: dict[str, Path] = {}
    candidates = _iter_candidate_audio_files(root)

    # First pass: exact stem/filename match in deterministic priority order
    for _prio, fpath in candidates:
        cat = _match_category_for_stem(fpath.stem)
        if cat is None and fpath.parent != root and fpath.parent.name.lower() != "sfx":
            cat = _match_category_for_stem(fpath.parent.name)
        if cat is not None and cat not in found:
            found[cat] = fpath
            if len(found) == len(MICRO_SFX_CATEGORIES):
                break

    return found


def inspect_micro_sfx_library(sfx_root: Path | str) -> dict[str, Any]:
    """
    Returns a JSON-serializable status report of the 4 Micro-SFX categories (`X/4`).
    """
    root = Path(sfx_root)
    discovered = discover_micro_sfx_library(root)
    categories: dict[str, dict[str, Any]] = {}
    for cat in MICRO_SFX_CATEGORIES:
        fpath = discovered.get(cat)
        rel_file: str | None = None
        if fpath is not None:
            try:
                rel_file = fpath.relative_to(root).as_posix()
            except ValueError:
                rel_file = fpath.name
        categories[cat] = {
            "ready": fpath is not None,
            "file": rel_file,
            "labelTr": MICRO_SFX_LABELS_TR[cat],
            "keywords": list(MICRO_SFX_KEYWORDS[cat]),
        }

    return {
        "readyCount": len(discovered),
        "totalCategories": len(MICRO_SFX_CATEGORIES),
        "categories": categories,
    }


def is_infographic_scene(scene: dict[str, Any]) -> bool:
    """
    Detects whether a scene is a custom_html / motion infographic scene (universal,
    content-agnostic).
    """
    if not isinstance(scene, dict):
        return False
    media_type = str(scene.get("mediaType") or scene.get("media_type") or "").strip().lower()
    if media_type == "motion_graphic":
        return True
    motion_spec = scene.get("motionSpec")
    if isinstance(motion_spec, dict):
        tpl = str(motion_spec.get("template") or "").strip().lower()
        if tpl == "custom_html" or tpl:
            return True
        if str(motion_spec.get("customHtmlPath") or "").strip():
            return True
        if str(motion_spec.get("inlineHtml") or "").strip():
            return True
    for key in ("customHtmlPath", "inlineHtml", "motionTemplate"):
        if str(scene.get(key) or "").strip():
            return True
    fname = str(scene.get("filename") or scene.get("file") or "").strip().lower()
    if "motion" in fname and fname.endswith((".mp4", ".mov", ".webm")):
        return True
    return False


def _extract_chapter_two_plus_times(
    raw_chapter_titles: list[dict[str, Any]] | None,
    transitions: list[dict[str, Any]] | None = None,
) -> list[float]:
    """
    Extracts original narration start times for BÖLÜM 2+ chapter entrances
    (ignoring opening title at t <= 0.5s).
    """
    times: list[float] = []
    if isinstance(raw_chapter_titles, list):
        for idx, ch in enumerate(raw_chapter_titles):
            if not isinstance(ch, dict):
                continue
            try:
                t_val = float(ch.get("startSec", ch.get("timeSec", ch.get("start", 0.0))))
            except (TypeError, ValueError):
                continue
            if not math.isfinite(t_val):
                continue
            if idx == 0 and t_val <= 1.0:
                continue
            if t_val <= 0.5:
                continue
            if all(abs(t_val - existing) > 0.5 for existing in times):
                times.append(t_val)

    if isinstance(transitions, list):
        for tr in transitions:
            if not isinstance(tr, dict) or tr.get("reason") != "chapter_start":
                continue
            try:
                t_val = float(tr.get("orig_start_sec", tr.get("start_sec", 0.0)))
            except (TypeError, ValueError):
                continue
            if not math.isfinite(t_val) or t_val <= 0.5:
                continue
            if all(abs(t_val - existing) > 0.5 for existing in times):
                times.append(t_val)

    times.sort()
    return times


def _resolve_after_hook_intro_global_time(
    timeline_mapper: Any,
    is_after_hook_intro: bool,
    hook_end_orig_sec: float,
    hook_end_sec: float,
) -> float | None:
    """
    Computes the exact 0.0000s-drift global timestamp where the `after_hook`
    intro begins on the final rendered timeline.
    """
    if not is_after_hook_intro:
        return None
    if timeline_mapper is not None:
        events = getattr(timeline_mapper, "events", None)
        if isinstance(events, list):
            for ev in events:
                if isinstance(ev, dict) and ev.get("kind") == "intro":
                    g_t = float(ev.get("global_start_sec", 0.0))
                    if math.isfinite(g_t) and g_t > 0.0:
                        return round(g_t, 4)
    fallback = float(hook_end_sec or hook_end_orig_sec or 0.0)
    return round(fallback, 4) if (math.isfinite(fallback) and fallback > 0.0) else None


def plan_micro_sfx_events(
    *,
    sfx_library: dict[str, Path],
    timeline_mapper: Any,
    scenes: list[dict[str, Any]] | None = None,
    raw_chapter_titles: list[dict[str, Any]] | None = None,
    transitions: list[dict[str, Any]] | None = None,
    cta_overlays: list[dict[str, Any]] | None = None,
    is_after_hook_intro: bool = False,
    hook_end_orig_sec: float = 0.0,
    hook_end_sec: float = 0.0,
    total_timeline_sec: float | None = None,
    cooldown_sec: float = MICRO_SFX_COOLDOWN_SEC,
    level_db: float = MICRO_SFX_DEFAULT_DB,
    occupied_global_times: list[float] | None = None,
    probe_duration_fn: Callable[[Path], float] | None = None,
    sfx_root: Path | str | None = None,
    user_sfx_defaults: dict[str, float] | None = None,
) -> list[dict[str, Any]]:
    """
    Plans deterministic, 0.0000s-drift, ear-friendly Micro-SFX events across the
    4 categories (`chapter`, `infographic`, `cta`, `reveal`) with strict `>= 3.5s`
    anti-spam cooldown filtering.
    """
    if not sfx_library:
        return []

    eff_cooldown = max(0.0, float(cooldown_sec))
    eff_db = max(-30.0, min(-12.0, float(level_db)))
    resolved_user_defaults = (
        dict(user_sfx_defaults)
        if user_sfx_defaults is not None
        else (load_user_sfx_defaults(sfx_root) if sfx_root is not None else {})
    )
    raw_candidates: list[dict[str, Any]] = []

    # 1. `reveal` — after_hook intro entrance
    if "reveal" in sfx_library:
        reveal_t = _resolve_after_hook_intro_global_time(
            timeline_mapper=timeline_mapper,
            is_after_hook_intro=is_after_hook_intro,
            hook_end_orig_sec=hook_end_orig_sec,
            hook_end_sec=hook_end_sec,
        )
        if reveal_t is not None:
            raw_candidates.append({
                "category": "reveal",
                "globalStartSec": reveal_t,
                "path": sfx_library["reveal"],
                "reason": "after_hook_intro_reveal",
            })

    # v4.7.7: Identify scenes with explicit `muteAutoSfx: true` so scene-based Micro-SFX is skipped
    muted_scene_starts: list[float] = []
    if isinstance(scenes, list):
        _m_cur = 0.0
        for _sc in scenes:
            if not isinstance(_sc, dict):
                continue
            try:
                _s_start = float(_sc.get("startTime", _sc.get("startSec", _m_cur)))
            except (TypeError, ValueError):
                _s_start = _m_cur
            try:
                _s_dur = max(0.0, float(_sc.get("durationSec", 0.0)))
            except (TypeError, ValueError):
                _s_dur = 0.0
            _m_cur = _s_start + _s_dur
            if is_scene_auto_sfx_muted(_sc):
                muted_scene_starts.append(_s_start)

    # 2. `chapter` — BÖLÜM 2+ chapter title entrances via TimelineOffsetMapper.map_chapter_card
    if "chapter" in sfx_library:
        ch_times = _extract_chapter_two_plus_times(raw_chapter_titles, transitions)
        for t_orig in ch_times:
            if any(abs(t_orig - m_t) <= 0.5 for m_t in muted_scene_starts):
                continue
            if timeline_mapper is not None and hasattr(timeline_mapper, "map_chapter_card"):
                g_t = float(timeline_mapper.map_chapter_card(t_orig)[0])
            elif timeline_mapper is not None and hasattr(timeline_mapper, "map_narration"):
                g_t = float(timeline_mapper.map_narration(t_orig))
            else:
                g_t = float(t_orig)
            if math.isfinite(g_t) and g_t >= 0.0:
                raw_candidates.append({
                    "category": "chapter",
                    "globalStartSec": round(g_t, 4),
                    "path": sfx_library["chapter"],
                    "reason": "chapter_entrance",
                })

    # 3. `cta` — YouTube CTA overlay entrances (already mapped to global timeline)
    if "cta" in sfx_library and isinstance(cta_overlays, list):
        for cta in cta_overlays:
            if not isinstance(cta, dict):
                continue
            g_val = cta.get("globalStartSec", cta.get("global_start_sec", cta.get("start_sec")))
            if g_val is None and cta.get("orig_start_sec") is not None and timeline_mapper is not None:
                g_val = timeline_mapper.map_narration(float(cta["orig_start_sec"]))
            try:
                g_t = float(g_val)
            except (TypeError, ValueError):
                continue
            if math.isfinite(g_t) and g_t >= 0.0:
                raw_candidates.append({
                    "category": "cta",
                    "globalStartSec": round(g_t, 4),
                    "path": sfx_library["cta"],
                    "reason": f"cta_{str(cta.get('kind') or 'overlay')}",
                })

    # 4. `infographic` — custom_html / motion infographic scene entrances
    if "infographic" in sfx_library and isinstance(scenes, list):
        cur_orig = 0.0
        for idx, sc in enumerate(scenes):
            if not isinstance(sc, dict):
                continue
            try:
                sc_start = float(sc.get("startTime", sc.get("startSec", cur_orig)))
            except (TypeError, ValueError):
                sc_start = cur_orig
            try:
                sc_dur = max(0.0, float(sc.get("durationSec", 0.0)))
            except (TypeError, ValueError):
                sc_dur = 0.0
            cur_orig = sc_start + sc_dur

            if is_scene_auto_sfx_muted(sc):
                continue
            if not is_infographic_scene(sc):
                continue
            if timeline_mapper is not None and hasattr(timeline_mapper, "map_narration"):
                g_t = float(timeline_mapper.map_narration(sc_start))
            else:
                g_t = float(sc_start)
            # Avoid harsh impulse right at 0.000s when no intro precedes scene 0
            if idx == 0 and g_t < 0.15:
                continue
            if math.isfinite(g_t) and g_t >= 0.0:
                raw_candidates.append({
                    "category": "infographic",
                    "globalStartSec": round(g_t, 4),
                    "path": sfx_library["infographic"],
                    "reason": f"infographic_scene_{idx + 1}",
                })

    # Deterministic chronological sort; ties broken by editorial priority
    raw_candidates.sort(
        key=lambda item: (
            round(float(item["globalStartSec"]), 4),
            MICRO_SFX_PRIORITY.get(str(item["category"]), 99),
        )
    )

    # Anti-spam cooldown shield (>= 3.5s between consecutive Micro-SFX events)
    # Also avoids clashing within 0.75s of pre-existing explicit SFX events if provided.
    external_occupied = [
        float(t)
        for t in (occupied_global_times or [])
        if isinstance(t, (int, float)) and math.isfinite(float(t))
    ]
    duration_cache: dict[Path, float] = {}
    planned: list[dict[str, Any]] = []
    last_micro_t: float | None = None

    for cand in raw_candidates:
        g_t = float(cand["globalStartSec"])
        if total_timeline_sec is not None and g_t >= max(0.0, float(total_timeline_sec) - 0.15):
            continue
        if last_micro_t is not None and (g_t - last_micro_t) < (eff_cooldown - 1e-6):
            continue
        if any(abs(g_t - ext_t) < 0.75 for ext_t in external_occupied):
            continue

        fpath: Path = cand["path"]
        if fpath not in duration_cache:
            probed = 0.0
            if probe_duration_fn is not None:
                try:
                    probed = max(0.0, float(probe_duration_fn(fpath) or 0.0))
                except Exception:
                    probed = 0.0
            duration_cache[fpath] = probed if probed > 0.05 else 1.2

        probed_dur = duration_cache[fpath]
        clip_dur = min(probed_dur, MICRO_SFX_MAX_DURATION_SEC)
        if total_timeline_sec is not None:
            remaining = max(0.0, float(total_timeline_sec) - g_t)
            if remaining < 0.12:
                continue
            clip_dur = min(clip_dur, remaining)

        fade_in = min(MICRO_SFX_FADE_IN_SEC, clip_dur * 0.25)
        fade_out = min(MICRO_SFX_FADE_OUT_SEC, clip_dur * 0.45)
        user_def_db = resolve_user_sfx_default_db(resolved_user_defaults, fpath, sfx_root)
        final_micro_db = user_def_db if user_def_db is not None else eff_db

        planned.append({
            "path": fpath,
            "category": cand["category"],
            "reason": cand["reason"],
            "source": "micro_sfx",
            "startSec": round(g_t, 4),
            "globalStartSec": round(g_t, 4),
            "durationSec": round(clip_dur, 4),
            "probedDurationSec": round(probed_dur, 4),
            "fadeInSec": round(fade_in, 4),
            "fadeOutSec": round(fade_out, 4),
            "effectiveDb": round(final_micro_db, 2),
        })
        last_micro_t = g_t

    return planned


def format_micro_sfx_log(
    *,
    enabled: bool,
    ready_count: int,
    planned_count: int,
    total_categories: int = len(MICRO_SFX_CATEGORIES),
    cooldown_sec: float = MICRO_SFX_COOLDOWN_SEC,
    level_db: float = MICRO_SFX_DEFAULT_DB,
) -> str:
    """Formats the standardized single-line [MICRO_SFX] telemetry log."""
    if not enabled:
        return f"[MICRO_SFX] disabled by flag ({ready_count}/{total_categories} local files ready)"
    if ready_count <= 0:
        return f"[MICRO_SFX] 0/{total_categories} local files ready -> skipped gracefully"
    return (
        f"[MICRO_SFX] {ready_count}/{total_categories} local files ready -> "
        f"planned {planned_count} events (cooldown>={cooldown_sec:.1f}s, level={level_db:.1f}dB)"
    )


# =============================================================================
# v4.4-B — `sfx-library/events/` Ozel Kulturel & Doga Olay Sesleri Motoru
# 0 Sentetik Ses · 0 LLM · Negatif Baglam Kalkani · Maks 1/Sahne · >=45s · -27dB
# =============================================================================

EVENT_SFX_COOLDOWN_SEC: float = 45.0
EVENT_SFX_DEFAULT_DB: float = -27.0
EVENT_SFX_FADE_IN_SEC: float = 0.25
EVENT_SFX_FADE_OUT_SEC: float = 0.65
EVENT_SFX_MAX_DURATION_SEC: float = 5.5

# v5.0.0 — Cinematic J/L-Cut Smooth Fade Envelope (0.4s–0.8s) for ambient/nature SFX clips
# Prevents knife-edge abrupt cuts at scene boundaries for rain, wind, fire, ocean/sea, and thunder.
AMBIENT_JL_CUT_CONCEPTS: frozenset[str] = frozenset({
    "rain", "wind", "fire", "sea", "ocean", "thunder",
})
AMBIENT_JL_CUT_FADE_MIN_SEC: float = 0.40
AMBIENT_JL_CUT_FADE_MAX_SEC: float = 0.80
AMBIENT_JL_CUT_FADE_IN_SEC: float = 0.50
AMBIENT_JL_CUT_FADE_OUT_SEC: float = 0.70

_AMBIENT_JL_CUT_NAME_RE = re.compile(
    r"(?:rain|yagmur|saganak|downpour|drizzle|"
    r"wind|ruzgar|sandstorm|gale|blizzard|"
    r"fire|flame|torch|ember|campfire|bonfire|ates|alev|mesale|"
    r"ocean|sea|waves?|surf|waterfall|river|deniz|okyanus|dalga|"
    r"thunder|lightning|storm|simsek|yildirim|gok\s*gurultu)"
)


def is_ambient_jl_cut_sfx(
    *,
    concept: str | None = None,
    file_name: str | None = None,
    file_path: Path | str | None = None,
) -> bool:
    """Returns True if an SFX clip belongs to ambient/nature categories requiring 0.4s–0.8s J/L-Cut fades."""
    c_norm = _fold_ascii_lower(str(concept or ""))
    if c_norm in AMBIENT_JL_CUT_CONCEPTS:
        return True
    name_hay = _fold_ascii_lower(
        " ".join(
            part
            for part in (
                str(concept or ""),
                str(file_name or ""),
                Path(file_path).as_posix() if file_path else "",
            )
            if part
        )
    )
    return bool(name_hay and _AMBIENT_JL_CUT_NAME_RE.search(name_hay))


def compute_jl_cut_sfx_envelope(
    clip_dur: float,
    *,
    concept: str | None = None,
    file_name: str | None = None,
    file_path: Path | str | None = None,
    requested_fade_in: float | None = None,
    requested_fade_out: float | None = None,
) -> tuple[float, float]:
    """
    v5.0.0: Guarantees cinematic J/L-Cut fade-in / fade-out envelopes (0.4s–0.8s)
    for ambient/nature SFX clips (`rain`, `wind`, `fire`, `ocean`/`sea`, `thunder`)
    so they never cut abruptly at scene boundaries.
    """
    dur = max(0.25, float(clip_dur))
    if is_ambient_jl_cut_sfx(concept=concept, file_name=file_name, file_path=file_path):
        raw_in = (
            float(requested_fade_in)
            if requested_fade_in is not None and math.isfinite(float(requested_fade_in))
            else AMBIENT_JL_CUT_FADE_IN_SEC
        )
        raw_out = (
            float(requested_fade_out)
            if requested_fade_out is not None and math.isfinite(float(requested_fade_out))
            else AMBIENT_JL_CUT_FADE_OUT_SEC
        )
        target_in = max(AMBIENT_JL_CUT_FADE_MIN_SEC, min(AMBIENT_JL_CUT_FADE_MAX_SEC, raw_in))
        target_out = max(AMBIENT_JL_CUT_FADE_MIN_SEC, min(AMBIENT_JL_CUT_FADE_MAX_SEC, raw_out))
        # Ensure fade_in + fade_out never exceeds 85% of very short clips
        if dur < (target_in + target_out) / 0.85:
            scale = (dur * 0.85) / (target_in + target_out)
            fade_in = max(0.05, round(target_in * scale, 4))
            fade_out = max(0.08, round(target_out * scale, 4))
        else:
            fade_in = round(target_in, 4)
            fade_out = round(target_out, 4)
        return (fade_in, fade_out)

    # Standard non-ambient event/custom SFX envelope
    base_in = (
        float(requested_fade_in)
        if requested_fade_in is not None and math.isfinite(float(requested_fade_in))
        else EVENT_SFX_FADE_IN_SEC
    )
    base_out = (
        float(requested_fade_out)
        if requested_fade_out is not None and math.isfinite(float(requested_fade_out))
        else EVENT_SFX_FADE_OUT_SEC
    )
    fade_in = round(max(0.02, min(base_in, dur * 0.25)), 4)
    fade_out = round(max(0.05, min(base_out, dur * 0.40)), 4)
    return (fade_in, fade_out)

# Curated universal cultural & nature event catalog (file-stem aliases -> concrete TR/EN text cues)
EVENT_SFX_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "concept": "vulture",
        "file_aliases": ("vulture", "akbaba"),
        "text_terms": (
            "akbaba", "akbabalar", "akbabalara", "akbabalari", "akbabalarin",
            "akbabalarda", "akbabalardan", "akbabanin", "akbabasi", "akbabayi",
            "akbabaya", "akbabada", "akbabadan", "vulture", "vultures",
        ),
    },
    {
        "concept": "ezan",
        "file_aliases": ("ezan", "adhan", "azan", "mosque", "cami"),
        "text_terms": ("ezan", "ezani", "ezanin", "adhan", "azan", "cami", "camii", "camisi", "camide", "camiden", "camiler", "camileri", "minare", "minareden", "mosque", "mosques"),
    },
    {
        "concept": "church_bell",
        "file_aliases": ("church_bell", "church", "kilise", "can", "bell", "cathedral", "katedral"),
        "text_terms": ("kilise", "kilisesi", "kilisede", "kiliseden", "kiliseler", "kiliseleri", "katedral", "katedrali", "kilise cani", "can sesi", "canlar", "canlari", "church bell", "church bells", "church", "churches", "cathedral"),
    },
    {
        "concept": "synagogue",
        "file_aliases": ("synagogue", "shofar", "sinagog", "havra"),
        "text_terms": ("sinagog", "sinagogu", "sinagogda", "sinagogdan", "sinagoglar", "havra", "havrasi", "havrada", "shofar", "sofar", "synagogue", "synagogues"),
    },
    {
        "concept": "horse",
        "file_aliases": ("horse", "horses", "gallop", "at_nal", "at_sesi", "at_kisneme", "suvari", "cavalry", "at"),
        "text_terms": ("atlar", "atlarin", "atli", "atlilar", "at nali", "at kisneme", "kisneme", "kisnedi", "dortnala", "suvari", "suvariler", "horse", "horses", "cavalry", "gallop", "galloping"),
    },
    {
        "concept": "sword",
        "file_aliases": ("sword", "swords", "kilic", "blade"),
        "text_terms": ("kilic", "kilici", "kilicini", "kiliclar", "kiliclari", "kiliclarin", "sword", "swords"),
    },
    {
        "concept": "thunder",
        "file_aliases": (
            "thunder", "thunder_lightning", "thunder_crack", "thunder_rumble",
            "gokgurultusu", "simsek", "yildirim", "lightning",
        ),
        "text_terms": (
            "gokgurultusu", "gok gurultusu", "gok gurultu", "gok gurultuleri",
            "gok gurledi", "yildirim", "yildirimlar", "yildirimi", "yildirimlari",
            "simsek", "simsekler", "simsegi", "simsekleri",
            "thunder", "thunderbolt", "thunderstorm", "lightning",
        ),
    },
    {
        "concept": "eagle",
        "file_aliases": ("eagle", "kartal"),
        "text_terms": ("kartal", "kartallar", "kartalin", "eagle", "eagles"),
    },
    {
        "concept": "crow",
        "file_aliases": ("crow", "raven", "karga", "kuzgun"),
        "text_terms": ("karga", "kargalar", "kuzgun", "kuzgunlar", "crow", "crows", "raven", "ravens"),
    },
    {
        "concept": "wolf",
        "file_aliases": ("wolf", "wolves", "kurt", "howl"),
        "text_terms": ("kurt ulumasi", "kurt uludu", "kurtlar", "bozkurt", "wolf", "wolves"),
    },
    {
        "concept": "war_drum",
        "file_aliases": ("war_drum", "davul", "drum", "drums", "mehter"),
        "text_terms": ("savas davulu", "davullar", "davul sesi", "mehter", "war drum", "war drums"),
    },
    {
        "concept": "cannon",
        "file_aliases": ("cannon", "top_atisi", "artillery"),
        "text_terms": ("top atisi", "top atislari", "top sesleri", "cannon", "cannons", "artillery"),
    },
    # v4.9.7: Concrete physical/nature ambient concepts (strictly visual/atmosphere confirmed!)
    {
        "concept": "rain",
        "file_aliases": ("rain", "rainfall", "rainstorm", "downpour", "yagmur", "saganak"),
        "text_terms": ("yagmur", "yagmuru", "yagmurlar", "saganak", "rain", "raining", "rainfall", "rainstorm", "downpour", "drizzle"),
    },
    {
        "concept": "fire",
        "file_aliases": ("fire", "fire_crackle", "flame", "flames", "torch", "campfire", "embers", "ates", "alev", "mesale"),
        "text_terms": ("ates", "atesi", "alev", "alevler", "mesale", "mesaleler", "koz", "yangin", "fire", "flame", "flames", "torch", "campfire", "bonfire", "embers", "wildfire", "inferno", "blaze"),
    },
    {
        "concept": "sea",
        "file_aliases": ("sea", "ocean", "waves", "water_river", "river", "stream", "surf", "deniz", "okyanus", "dalga", "nehir"),
        "text_terms": ("deniz", "denizi", "okyanus", "dalga", "dalgalar", "sahil", "kiyi", "selale", "nehir", "nehri", "irmak", "akarsu", "sea", "ocean", "waves", "shoreline", "coastline", "waterfall", "rough sea", "river", "stream"),
    },
    {
        "concept": "wind",
        "file_aliases": ("wind", "wind_desert", "sandstorm", "gale", "ruzgar", "firtina_ruzgar"),
        "text_terms": ("ruzgar", "ruzgari", "col firtinasi", "kum firtinasi", "tipi", "wind", "sandstorm", "dust storm", "desert wind", "howling wind", "gale", "blizzard"),
    },
    {
        "concept": "temple",
        "file_aliases": ("temple", "temple_ambience", "sanctuary", "shrine", "tapinak", "mabed", "mabet"),
        "text_terms": ("tapinak", "tapinagi", "mabed", "mabet", "ibadethane", "kutsal mekan", "temple", "sanctuary", "shrine", "sacred chamber"),
    },
    {
        "concept": "battle",
        "file_aliases": ("battle", "battle_clash", "crowd", "crowd_voices", "crowd_ritual", "savas", "kalabalik"),
        "text_terms": ("savas alani", "meydan savasi", "kalabalik", "isyan", "battlefield", "ancient battle", "clash of armies", "angry crowd", "riot", "ritual crowd"),
    },
)

PHYSICAL_VISUAL_REQUIRED_CONCEPTS: frozenset[str] = frozenset({
    "rain", "thunder", "fire", "sea", "wind", "temple", "battle",
})

# v5.0.4: Strict visual raptor guard — `vulture_hawk` (`vulture.mp3`) / `eagle` MUST NEVER
# trigger from generic words (dağ, tepe, kaya, çöl, kurban, sunak, ölüm, vadi, gökyüzü).
# Only matches when the scene's visual prompt / visual description / filename explicitly
# contains a bird of prey in non-negated, non-depiction context.
RAPTOR_VISUAL_REQUIRED_CONCEPTS: frozenset[str] = frozenset({
    "vulture", "eagle",
})

STRICT_RAPTOR_VISUAL_RE = re.compile(
    r"\b(?:"
    r"akbaba\w*|"
    r"kartal\w*|"
    r"sahin\w*|"
    r"atmaca\w*|"
    r"yirtici\s+kus\w*|"
    r"vultures?|"
    r"hawks?|"
    r"eagles?|"
    r"falcons?|"
    r"birds?\s+of\s+prey|"
    r"circling\s+birds?"
    r")\b"
)

_EVENT_GENERIC_TOKENS: frozenset[str] = frozenset({
    "sfx", "sound", "audio", "event", "events", "effect", "clip", "track",
    "loop", "ambient", "ambience", "mono", "stereo", "final", "master", "clean",
})

_CONTRAST_SPLIT_RE = re.compile(
    r"\b(?:ama|fakat|ancak|lakin|oysa|oysaki|but|however|whereas)\b"
)

_NEG_BEFORE_RE = re.compile(
    r"\b(?:ne|hic|hicbir|henuz|olmayan|olmadan|no|not|without|neither|nor|never|absence\s+of|no\s+longer)\b"
)

_NEG_AFTER_RE = re.compile(
    r"\b(?:"
    r"yok|yoktu|yoktur|yokmus|yokken|"
    r"degil|degildi|degildir|degilken|"
    r"olmayan|olmadigi|olmadan|olmamis|olmamisti|olmadi|"
    r"bulunmaz|bulunmuyor|bulunmuyordu|bulunmadi|bulunmamis|bulunmamistir|"
    r"gorulmedi|gorulmez|gorulmemis|duyulmadi|duyulmaz|duyulmamis|"
    r"calinmadi|okunmadi|yasanmadi|kalmadi|kalmamis|"
    r"insa\s+edilmemis|kurulmamis|ortaya\s+cikmamis|dogmamis|"
    r"var\s+degil|mevcut\s+degil|"
    r"does\s+not\s+exist|did\s+not\s+exist|do\s+not\s+exist|never\s+existed|"
    r"was\s+not|were\s+not|is\s+not|are\s+not|not\s+yet|absent"
    r")\b"
)

_PRIVATIVE_SUFFIX_RE = re.compile(r"(?:siz|suz|sizi|suzu)$")

# v4.5.3 + v4.6.3: Universal TR + EN depiction / relief / sculpture / stone / monument / infographic
# negative-context shield. Prevents live-creature / physical-event SFX (e.g. vulture, eagle, lion,
# bull, wolf, thunder, sword) from firing when the narration or title refers to a stone relief,
# stele, monument, inscription, altar, diagram, infographic, statue, painting, or symbol.
DEPICTION_CONTEXT_TERMS_TR: tuple[str, ...] = (
    "kabartma", "rölyef", "rolyef", "motif", "tasvir", "heykel", "heykelcik",
    "figür", "figur", "figürin", "figurin", "oyma", "taş oyma", "gravür", "gravur",
    "fresk", "mozaik", "ikon", "ikonografi", "sembol", "simge", "amblem", "arma",
    "mühür", "muhur", "stel", "stela", "dikilitaş", "dikilitas", "duvar resmi",
    "çizim", "cizim", "minyatür", "minyatur", "süsleme", "susleme", "işleme", "isleme",
    "büst", "bust", "maske", "totem", "röprodüksiyon", "tablo",
    "taş", "tas", "taşı", "tasi", "anıt", "anit", "anıtı", "aniti",
    "yazıt", "yazit", "yazıtı", "yaziti", "tablet", "sunak", "kült", "kult",
    "şema", "sema", "diyagram", "harita", "infografik", "abide", "kitabe",
)

DEPICTION_CONTEXT_TERMS_EN: tuple[str, ...] = (
    "relief", "bas-relief", "carving", "carved", "engraving", "engraved", "etched",
    "sculpture", "sculpted", "statue", "statuette", "figurine", "motif",
    "depiction", "depicted", "representation", "symbol", "symbolic", "emblem",
    "icon", "iconography", "fresco", "mosaic", "mural", "painting", "painted",
    "drawing", "illustration", "seal", "stele", "stela", "totem", "pillar", "monolith",
    "artifact", "bust", "stone", "obelisk", "column", "inscription", "tablet",
    "altar", "diagram", "infographic", "chart", "map", "monument",
)

_DEPICTION_CONTEXT_WINDOW_CHARS: int = 60
_DEPICTION_CONTEXT_WINDOW_WORDS: int = 7
_SENTENCE_BOUNDARY_CHARS: frozenset[str] = frozenset({".", "!", "?", ";", ":", "\n"})

_DEPICTION_CONTEXT_RE = re.compile(
    r"\b(?:"
    # Multi-word phrases first so full expressions are matched cleanly
    r"bas\s+reliefs?|"
    r"tas\s+oyma\w*|"
    r"duvar\s+res(?:mi|im)\w*|"
    r"dikili\s+tas\w*|"
    # Turkish depiction / stonework / monument / infographic roots (ASCII-folded, agglutinative-safe)
    r"kabartma\w*|"
    r"rolyef\w*|"
    r"motif\w*|"
    r"tasvir\w*|"
    r"heykel\w*|"
    r"figur\w*|"
    r"oyma(?:si|sinin|sina|sinda|sindan|lar|lari|larin|larinin|lara|larda|lardan|yi|ya|da|dan|li|ci|ciligi)?|"
    r"gravur\w*|"
    r"fresk\w*|"
    r"mozai[kg]\w*|"
    r"ikon\w*|"
    r"sembol\w*|"
    r"simge\w*|"
    r"amblem\w*|"
    r"arma(?:si|sinin|sina|sinda|sindan|lar|lari|larin|larinin|yi|ya|da|dan)?|"
    r"muhu?r\w*|"
    r"stel(?:a|ae|e|es|i|in|ine|inde|inden|ler|leri|lerin|s)?|"
    r"dikilitas\w*|"
    r"tas(?:i|ini|ina|inda|indan|ta|tan)?|"
    r"anit(?:i|ini|ina|inda|indan|ta|tan|lar\w*)?|"
    r"yazit\w*|"
    r"tablet\w*|"
    r"suna[kg]\w*|"
    r"kult(?:u|un|une|unde|unden|ler\w*)?|"
    r"sema(?:si|sinin|sina|sinda|sindan|lar\w*|yi|ya|da|dan)?|"
    r"diyagram\w*|"
    r"harita\w*|"
    r"infografi[kg]\w*|"
    r"abide\w*|"
    r"kitabe\w*|"
    r"cizim\w*|"
    r"minyatur\w*|"
    r"susleme\w*|"
    r"isleme(?:si|sinin|sine|sinde|sinden|ler|leri|lerin|lerinin|lere|lerde|lerden|li|yi|ye|de|den)?|"
    r"bust(?:u|un|une|unde|unden|ler|leri|lerin|s)?|"
    r"maske\w*|"
    r"totem\w*|"
    r"roproduksiyon\w*|"
    r"tablo(?:su|sunun|suna|sunda|sundan|lar|lari|larin|larinin|lara|larda|lardan|yu|ya|da|dan)?|"
    # English depiction / relief / sculpture / monument / infographic terms
    r"reliefs?|"
    r"carvings?|carved|"
    r"engravings?|engraved|"
    r"etched|etchings?|"
    r"sculptures?|sculpted|"
    r"statues?|statuettes?|"
    r"depictions?|depicted|"
    r"representations?|"
    r"symbols?|symbolic|"
    r"emblems?|"
    r"icons?|iconograph\w*|"
    r"fresco(?:es|s)?|"
    r"mosaics?|"
    r"murals?|"
    r"paintings?|painted|"
    r"drawings?|"
    r"illustrations?|"
    r"seals?|"
    r"stones?|"
    r"obelisks?|"
    r"pillars?|"
    r"columns?|"
    r"monoliths?|"
    r"monuments?|"
    r"inscriptions?|"
    r"altars?|"
    r"diagrams?|"
    r"infographics?|"
    r"charts?|"
    r"maps?|"
    r"art[ie]facts?"
    r")\b"
)

# Explicit live-action cues so genuine living nature/cultural scenes in body narration
# (e.g., "gökyüzünde bir akbaba kanatlarını açtı", "ölülerinin etlerini akbabalara bırakarak")
# are never silenced solely by a decorative title while stone/monument scenes stay blocked.
_LIVE_ACTION_OVERRIDE_RE = re.compile(
    r"\b(?:"
    r"gokyuz\w*|kanat\w*|suzul\w*|ucuyor\w*|uctu\w*|ucan|"
    r"oluler\w*|etlerin\w*|les\w*|ceset\w*|avlan\w*|ciglik\w*|otuyor\w*|ottu\w*|"
    r"dortnala|kisne\w*|kosuyor\w*|saldir\w*|yankilan\w*|"
    r"simsek\w*|yildirim\w*|firtina\w*|gurle\w*|thunder\w*|lightning\w*|storm\w*|"
    r"soaring|flying|wings|flapping|in\s+the\s+sky|carcass|flesh|prey|screech\w*|galloping"
    r")\b"
)


def _extract_event_stem_tokens(stem: str) -> list[str]:
    folded = _fold_ascii_lower(stem)
    if not folded:
        return []
    return [tok for tok in folded.split() if tok and not tok.isdigit()]


def _resolve_event_entry_for_file(fpath: Path) -> dict[str, Any] | None:
    """Maps a real audio file in `sfx-library/events/` to its exact match terms."""
    folded_stem = _fold_ascii_lower(fpath.stem)
    stem_tokens = set(_extract_event_stem_tokens(fpath.stem))
    if not folded_stem or not stem_tokens:
        return None

    for item in EVENT_SFX_CATALOG:
        aliases: tuple[str, ...] = item["file_aliases"]
        for alias in aliases:
            alias_folded = _fold_ascii_lower(alias)
            if not alias_folded:
                continue
            if " " in alias_folded:
                if alias_folded in folded_stem:
                    return {
                        "concept": item["concept"],
                        "path": fpath,
                        "terms": tuple(_fold_ascii_lower(t) for t in item["text_terms"] if _fold_ascii_lower(t)),
                    }
            else:
                if alias_folded in stem_tokens or folded_stem == alias_folded:
                    return {
                        "concept": item["concept"],
                        "path": fpath,
                        "terms": tuple(_fold_ascii_lower(t) for t in item["text_terms"] if _fold_ascii_lower(t)),
                    }

    # Universal fallback for custom user event files (e.g., volcano.wav, camel.mp3)
    custom_terms = tuple(
        tok
        for tok in _extract_event_stem_tokens(fpath.stem)
        if len(tok) >= 4 and tok not in _EVENT_GENERIC_TOKENS
    )
    if not custom_terms:
        return None
    return {
        "concept": custom_terms[0],
        "path": fpath,
        "terms": custom_terms,
    }


_LEGACY_EVENT_SUBFOLDER_CONCEPTS: tuple[tuple[str, str], ...] = (
    ("thunder_lightning", "thunder"),
    ("vulture_hawk", "vulture"),
    ("horses_caravan", "horse"),
    ("battle_clash", "battle"),
    ("thunder_storm", "thunder"),
    ("bells_chimes", "church_bell"),
    ("drums_percussion", "war_drum"),
    ("fire_crackle", "fire"),
    ("water_river", "sea"),
    ("wind_desert", "wind"),
    ("temple_ambience", "temple"),
    ("crowd_ritual", "battle"),
    ("crowd_voices", "battle"),
    ("rain_storm", "rain"),
)

# v5.0.4: When dedicated category subfolders (`fire_crackle/`, `wind_desert/`, `water_river/`,
# `temple_ambience/`, `crowd_ritual/`, `rain_storm/`) contain no audio files (e.g. only `.gitkeep`),
# safely fall back to real local MP3/WAV files in `sfx-library/ambience/` (`fire.mp3`, `rain.mp3`,
# `wind.mp3`, `sea.mp3`, `river.mp3`, `temple.mp3`, `crowd.mp3`). Never includes `vulture`.
_AMBIENCE_FALLBACK_SPECS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("fire", ("fire", "ates", "flame", "torch")),
    ("rain", ("rain", "yagmur", "downpour", "saganak")),
    ("wind", ("wind", "ruzgar", "desert", "steppe")),
    ("sea", ("sea", "ocean", "waves", "river", "water", "stream", "deniz", "nehir")),
    ("temple", ("temple", "sanctuary", "shrine", "tapinak", "mabed")),
    ("battle", ("crowd", "kalabalik", "ritual", "market", "bazaar")),
)


def _build_catalog_entry_for_concept(concept: str, fpath: Path) -> dict[str, Any] | None:
    for item in EVENT_SFX_CATALOG:
        if item["concept"] == concept:
            return {
                "concept": item["concept"],
                "path": fpath,
                "terms": tuple(
                    _fold_ascii_lower(t) for t in item["text_terms"] if _fold_ascii_lower(t)
                ),
            }
    return None


def _match_ambience_file_for_prefixes(ambience_files: list[Path], prefixes: tuple[str, ...]) -> Path | None:
    for pref in prefixes:
        pref_folded = _fold_ascii_lower(pref)
        if not pref_folded:
            continue
        for fpath in ambience_files:
            stem_folded = _fold_ascii_lower(fpath.stem)
            tokens = set(_extract_event_stem_tokens(fpath.stem))
            if stem_folded == pref_folded or pref_folded in tokens or stem_folded.startswith(pref_folded):
                return fpath
    return None


def discover_event_sfx_library(sfx_root: Path | str) -> list[dict[str, Any]]:
    """
    Discovers ONLY real existing non-empty local audio files for cultural & nature
    Event SFX with strict priority:
      1) `sfx-library/events/` (primary canonical folder)
      2) Backward-compatible legacy event subfolders (e.g. `sfx-library/vulture_hawk/`,
         `horses_caravan/`, `battle_clash/`, `fire_crackle/`, `wind_desert/`, `water_river/`,
         `temple_ambience/`, `crowd_ritual/`) ONLY for concepts not already covered by `events/`.
      3) v5.0.4 `sfx-library/ambience/` fallback (`fire.mp3`, `rain.mp3`, `wind.mp3`, `sea.mp3`,
         `river.mp3`, `temple.mp3`, `crowd.mp3`) when the dedicated category folder has no audio.
    Zero synthesis, zero randomness, deterministic alphabetical ordering.
    Returns empty list cleanly if no matching real audio files exist.
    """
    root = Path(sfx_root)
    if not root.exists() or not root.is_dir():
        return []

    discovered: list[dict[str, Any]] = []
    seen_concepts: set[str] = set()

    # Pass 1 (Highest priority): sfx-library/events/
    events_dir = root / "events"
    if events_dir.exists() and events_dir.is_dir():
        for entry in sorted(events_dir.rglob("*"), key=lambda p: p.as_posix().lower()):
            if not entry.is_file():
                continue
            if entry.suffix.lower() not in MICRO_SFX_EXTENSIONS:
                continue
            try:
                if entry.stat().st_size <= 0:
                    continue
            except OSError:
                continue

            resolved = _resolve_event_entry_for_file(entry)
            if resolved is None:
                continue
            concept = str(resolved["concept"])
            if concept in seen_concepts:
                continue
            seen_concepts.add(concept)
            discovered.append(resolved)

    # Pass 2 (Backward-compatible fallback): legacy event subfolders such as vulture_hawk/, fire_crackle/
    for folder_name, fallback_concept in _LEGACY_EVENT_SUBFOLDER_CONCEPTS:
        if fallback_concept in seen_concepts:
            continue
        legacy_dir = root / folder_name
        if not legacy_dir.exists() or not legacy_dir.is_dir():
            continue
        for entry in sorted(legacy_dir.rglob("*"), key=lambda p: p.as_posix().lower()):
            if not entry.is_file():
                continue
            if entry.suffix.lower() not in MICRO_SFX_EXTENSIONS:
                continue
            try:
                if entry.stat().st_size <= 0:
                    continue
            except OSError:
                continue

            resolved = _resolve_event_entry_for_file(entry)
            if resolved is None or str(resolved["concept"]) not in {
                c["concept"] for c in EVENT_SFX_CATALOG
            }:
                resolved = _build_catalog_entry_for_concept(fallback_concept, entry)
            if resolved is None:
                continue
            concept = str(resolved["concept"])
            if concept in seen_concepts:
                continue
            seen_concepts.add(concept)
            discovered.append(resolved)
            break

    # Pass 3 (v5.0.4): Real MP3/WAV fallback from `sfx-library/ambience/` when dedicated folders are empty
    ambience_dir = root / "ambience"
    if ambience_dir.exists() and ambience_dir.is_dir():
        ambience_files: list[Path] = []
        for entry in sorted(ambience_dir.rglob("*"), key=lambda p: p.as_posix().lower()):
            if not entry.is_file():
                continue
            if entry.suffix.lower() not in MICRO_SFX_EXTENSIONS:
                continue
            try:
                if entry.stat().st_size <= 0:
                    continue
            except OSError:
                continue
            ambience_files.append(entry)

        if ambience_files:
            for concept, prefixes in _AMBIENCE_FALLBACK_SPECS:
                if concept in seen_concepts:
                    continue
                matched_file = _match_ambience_file_for_prefixes(ambience_files, prefixes)
                if matched_file is None:
                    continue
                built = _build_catalog_entry_for_concept(concept, matched_file)
                if built is None:
                    continue
                built["sourceFallback"] = "ambience"
                seen_concepts.add(concept)
                discovered.append(built)

    return discovered


def _tail_context_window(clause: str, max_chars: int, max_words: int) -> str:
    """Returns up to `max_words` trailing words within `max_chars` without slicing words."""
    if not clause:
        return ""
    words = clause.split()
    if not words:
        return ""
    picked: list[str] = []
    char_len = 0
    for tok in reversed(words):
        extra = len(tok) + (1 if picked else 0)
        if picked and (len(picked) >= max_words or (char_len + extra) > max_chars):
            break
        picked.append(tok)
        char_len += extra
    picked.reverse()
    return " ".join(picked)


def _head_context_window(clause: str, max_chars: int, max_words: int) -> str:
    """Returns up to `max_words` leading words within `max_chars` without slicing words."""
    if not clause:
        return ""
    words = clause.split()
    if not words:
        return ""
    picked: list[str] = []
    char_len = 0
    for tok in words:
        extra = len(tok) + (1 if picked else 0)
        if picked and (len(picked) >= max_words or (char_len + extra) > max_chars):
            break
        picked.append(tok)
        char_len += extra
    return " ".join(picked)


def find_depiction_or_motif_context(
    text: str,
    match_start: int | None = None,
    match_end: int | None = None,
    *,
    max_chars: int = _DEPICTION_CONTEXT_WINDOW_CHARS,
    max_words: int = _DEPICTION_CONTEXT_WINDOW_WORDS,
) -> str | None:
    """
    v4.5.3 Universal Depiction / Relief / Sculpture / Motif Negative-Context Shield (TR + EN).
    Checks ONLY within the same sentence and a tight local window (±60 chars / ±7 words,
    respecting contrasting conjunctions) around `[match_start, match_end]` so live scenes
    in separate sentences or clauses are never suppressed.
    Returns the nearest matched depiction/motif token if found, else `None`.
    """
    raw = str(text or "")
    if not raw:
        return None

    if match_start is None or match_end is None:
        folded_all = _fold_ascii_lower(raw)
        m_any = _DEPICTION_CONTEXT_RE.search(folded_all)
        return m_any.group(0) if m_any else None

    s_pos = max(0, min(len(raw), int(match_start)))
    e_pos = max(s_pos, min(len(raw), int(match_end)))

    # Restrict strictly to the enclosing sentence so distant sentences never leak context
    sent_start = s_pos
    while sent_start > 0 and raw[sent_start - 1] not in _SENTENCE_BOUNDARY_CHARS:
        sent_start -= 1
    sent_end = e_pos
    while sent_end < len(raw) and raw[sent_end] not in _SENTENCE_BOUNDARY_CHARS:
        sent_end += 1

    sent = raw[sent_start:sent_end]
    rel_start = s_pos - sent_start
    rel_end = e_pos - sent_start

    before_folded = _fold_ascii_lower(sent[:rel_start])
    after_folded = _fold_ascii_lower(sent[rel_end:])

    # Respect contrasting conjunctions ('ama/fakat/ancak/oysa/but/however/whereas')
    before_parts = _CONTRAST_SPLIT_RE.split(before_folded)
    before_clause = (before_parts[-1] if before_parts else before_folded).strip()
    after_parts = _CONTRAST_SPLIT_RE.split(after_folded)
    after_clause = (after_parts[0] if after_parts else after_folded).strip()

    before_win = _tail_context_window(before_clause, max_chars=max_chars, max_words=max_words)
    after_win = _head_context_window(after_clause, max_chars=max_chars, max_words=max_words)

    best_hit: str | None = None
    best_dist: int | None = None

    if before_win:
        last_before: re.Match[str] | None = None
        for m_b in _DEPICTION_CONTEXT_RE.finditer(before_win):
            last_before = m_b
        if last_before is not None:
            best_hit = last_before.group(0)
            best_dist = len(before_win) - last_before.end()

    if after_win:
        first_after = _DEPICTION_CONTEXT_RE.search(after_win)
        if first_after is not None:
            after_dist = first_after.start()
            if best_dist is None or after_dist < best_dist:
                best_hit = first_after.group(0)
                best_dist = after_dist

    return best_hit


def is_depiction_or_motif_context(
    text: str,
    match_start: int | None = None,
    match_end: int | None = None,
) -> bool:
    """Returns True if `[match_start, match_end]` lies in an art/relief/motif/statue depiction context."""
    return find_depiction_or_motif_context(text, match_start, match_end) is not None


def _is_match_negated_in_sentence(sentence_folded: str, match_start: int, match_end: int) -> bool:
    """
    Negative-context shield (TR + EN):
    Blocks event SFX when the concept appears in negated/absent context such as:
    - 'cami yok', 'kilise yok', 'sinagog yok'
    - 'ne bir cami var ne bir kilise'
    - 'kilisesiz', 'camisiz', 'henuz cami olmayan'
    - 'no mosque', 'without a church', 'neither sword nor horse'
    Respects contrasting conjunctions ('ama/fakat/ancak/but') so positive clauses still pass.
    """
    # Check full matched token for Turkish privative suffix (-siz/-sız/-suz/-süz)
    token_end = match_end
    while token_end < len(sentence_folded) and sentence_folded[token_end].isalnum():
        token_end += 1
    full_token = sentence_folded[match_start:token_end]
    if len(full_token) >= 6 and _PRIVATIVE_SUFFIX_RE.search(full_token):
        return True

    before_raw = sentence_folded[max(0, match_start - 48):match_start]
    # Keep only text after the last contrasting conjunction before the match
    before_parts = _CONTRAST_SPLIT_RE.split(before_raw)
    before_seg = before_parts[-1] if before_parts else before_raw

    after_raw = sentence_folded[match_end:min(len(sentence_folded), match_end + 68)]
    # Stop post-match negation scan at the first contrasting conjunction
    after_parts = _CONTRAST_SPLIT_RE.split(after_raw)
    after_seg = after_parts[0] if after_parts else after_raw

    # Check immediate pre-match negation markers (e.g., 'ne bir cami', 'hic akbaba', 'no mosque')
    if _NEG_BEFORE_RE.search(before_seg):
        return True

    # Check post-match negation predicates within the same clause/sentence (e.g., 'cami yok', 'kilise bulunmaz')
    if _NEG_AFTER_RE.search(after_seg):
        return True

    return False


def match_event_in_text(
    text: str,
    terms: tuple[str, ...],
    *,
    event_id: str | None = None,
) -> tuple[bool, int | None, str | None]:
    """
    Checks whether any concrete term in `terms` appears verbatim (word-boundary exact)
    in `text` OUTSIDE of negative or depiction/relief/motif context.
    Returns `(matched, char_pos, matched_term)`.
    """
    raw = str(text or "").strip()
    if not raw or not terms:
        return (False, None, None)

    sentences = re.split(r"[.!?;:\n]+", raw)
    running_offset = 0
    best_pos: int | None = None
    best_term: str | None = None
    logged_depiction_blocks: set[tuple[str, str]] = set()

    for sent in sentences:
        sent_folded = _fold_ascii_lower(sent)
        if sent_folded:
            for term in terms:
                if not term:
                    continue
                pattern = re.compile(rf"\b{re.escape(term)}\b")
                for m in pattern.finditer(sent_folded):
                    if _is_match_negated_in_sentence(sent_folded, m.start(), m.end()):
                        continue
                    depiction_hit = find_depiction_or_motif_context(sent_folded, m.start(), m.end())
                    if depiction_hit is not None:
                        label = str(event_id or term)
                        log_key = (label, depiction_hit)
                        if log_key not in logged_depiction_blocks:
                            logged_depiction_blocks.add(log_key)
                            print(
                                f"[micro_sfx] Event '{label}' engellendi "
                                f"(tasvir/kabartma bağlamı: '{depiction_hit}')",
                                flush=True,
                            )
                        continue
                    abs_pos = running_offset + m.start()
                    if best_pos is None or abs_pos < best_pos:
                        best_pos = abs_pos
                        best_term = term
        running_offset += len(sent_folded) + 1

    if best_pos is not None:
        return (True, best_pos, best_term)
    return (False, None, None)


def _extract_scene_title_and_body_text(scene: dict[str, Any]) -> tuple[str, str]:
    title_parts: list[str] = []
    for key in ("cleanTitle", "title"):
        val = scene.get(key)
        if isinstance(val, str) and val.strip():
            title_parts.append(val.strip())

    body_parts: list[str] = []
    for key in ("text", "narration", "narrationText", "matchedExcerpt", "transcriptSnippet"):
        val = scene.get(key)
        if isinstance(val, str) and val.strip():
            body_parts.append(val.strip())

    title_str = ". ".join(title_parts)
    body_str = ". ".join(body_parts)
    if not title_str and body_str:
        # When no explicit title field is provided, inspect the first sentence as heading/lead-in
        first_sent = re.split(r"[.!?;:\n]+", body_str, maxsplit=1)[0].strip()
        title_str = first_sent
    return (title_str, body_str)


def _extract_scene_visual_and_atmosphere(scene: dict[str, Any]) -> tuple[str, str]:
    vis_parts: list[str] = []
    for key in (
        "imagePrompt",
        "visualPrompt",
        "visualDescription",
        "image_prompt",
        "visual_prompt",
        "filename",
        "sourceFile",
    ):
        val = scene.get(key)
        if isinstance(val, str) and val.strip():
            vis_parts.append(val.strip())
    mm = scene.get("mediaMeta")
    if isinstance(mm, dict):
        for key in ("title", "description", "category", "filename"):
            val = mm.get(key)
            if isinstance(val, str) and val.strip():
                vis_parts.append(val.strip())
        tags = mm.get("tags")
        if isinstance(tags, list):
            tag_str = " ".join(str(t).strip() for t in tags if isinstance(t, str) and t.strip())
            if tag_str:
                vis_parts.append(tag_str)

    raw_atmo_override = str(
        scene.get("atmosphereFxOverride") or scene.get("atmosphere_fx_override") or ""
    ).strip().lower()
    atmo_parts: list[str] = []
    if raw_atmo_override not in ("none", "off"):
        if raw_atmo_override and raw_atmo_override != "auto":
            atmo_parts.append(raw_atmo_override)
        for key in ("atmosphereFx", "atmosphereTag", "atmosphere_fx", "atmosphere_tag"):
            val = scene.get(key)
            if isinstance(val, str) and val.strip():
                atmo_parts.append(val.strip())
        ms = scene.get("motionSpec")
        if isinstance(ms, dict):
            ms_data = ms.get("data")
            if isinstance(ms_data, dict):
                for key in ("atmosphere", "atmosphereFx"):
                    val = ms_data.get(key)
                    if isinstance(val, str) and val.strip():
                        if val.strip().lower() not in ("none", "off"):
                            atmo_parts.append(val.strip())

    atmo_str = " ".join(atmo_parts)
    vis_str = ". ".join(vis_parts + atmo_parts)
    return (vis_str, atmo_str)


def _confirm_physical_concept_in_visual(
    concept: str,
    visual_context_text: str,
    atmosphere_text: str,
) -> tuple[bool, str | None]:
    """
    v4.9.7 Audio-Visual SFX Harmony (Rule 1 + Rule 2):
    Confirms whether a physical/nature concept (thunder, rain, fire, sea, wind, battle)
    is visibly supported by `visualPrompt`/`imagePrompt`/`atmosphereFx`/`mediaMeta`/`filename`.
    """
    atmo_f = _fold_ascii_lower(atmosphere_text)
    vis_f = _fold_ascii_lower(visual_context_text)

    if concept == "thunder":
        # v5.0.5 Rule A: Thunder/lightning MUST NEVER trigger from generic dark clouds,
        # smoke, siege, or stormy sky alone — strictly requires explicit lightning/thunder!
        if re.search(
            r"\b(?:lightning|thunder|thunderbolt|thunderstorm|simsek\w*|yildirim\w*|gok\s*gurultu\w*|gokgurultu\w*)\b",
            atmo_f,
        ):
            return (True, "atmosphere_lightning")
        return confirm_thunder_lightning_in_visual(visual_context_text)
    if concept == "rain":
        if re.search(r"\b(?:rain|rainfall|downpour|yagmur|saganak)\b", atmo_f):
            return (True, "atmosphere_rain")
        m = re.search(
            r"\b(?:rain|raining|rainy|rainfall|rainstorm|downpour|drizzle|yagmur\w*|saganak\w*)\b",
            vis_f,
        )
        return (True, m.group(0)) if m else (False, None)
    if concept == "fire":
        if re.search(r"\b(?:fire|flame|ember|embers|torch|ates|alev)\b", atmo_f):
            return (True, "atmosphere_fire")
        m = re.search(
            r"\b(?:fire|flames?|flaming|torch\w*|campfire|bonfire|wildfire|inferno|blaze|blazing|embers?|brazier|ates\w*|alev\w*|mesale\w*|koz\w*|yangin\w*)\b",
            vis_f,
        )
        return (True, m.group(0)) if m else (False, None)
    if concept == "sea":
        if re.search(r"\b(?:sea|ocean|waves?|water|river|stream|deniz|dalga|nehir)\b", atmo_f):
            return (True, "atmosphere_sea")
        m = re.search(
            r"\b(?:ocean|sea|seashore|seascape|coastline|shoreline|waves?|rough\s+sea|waterfall|river(?:\s+rapids)?|flowing\s+river|stream|brook|deniz\w*|okyanus\w*|dalga\w*|sahil\w*|kiyi\w*|selale\w*|nehir\w*|irmak\w*|akarsu\w*)\b",
            vis_f,
        )
        return (True, m.group(0)) if m else (False, None)
    if concept == "wind":
        if re.search(r"\b(?:wind|sandstorm|dust\s*storm|gale|ruzgar)\b", atmo_f):
            return (True, "atmosphere_wind")
        m = re.search(
            r"\b(?:sandstorm|dust\s+storm|desert\s+wind|howling\s+wind|windstorm|strong\s+wind|gale|blizzard|col\s+firtina\w*|kum\s+firtina\w*|ruzgar\w*|tipi)\b",
            vis_f,
        )
        return (True, m.group(0)) if m else (False, None)
    if concept == "temple":
        if re.search(r"\b(?:temple|sanctuary|shrine|tapinak)\b", atmo_f):
            return (True, "atmosphere_temple")
        m = re.search(
            r"\b(?:temple\s+interior|inside\s+(?:the\s+)?temple|sanctuary\s+hall|sacred\s+chamber|cathedral\s+interior|tapinak\s+ici|kutsal\s+mabed|mabed\s+ici)\b",
            vis_f,
        )
        return (True, m.group(0)) if m else (False, None)
    if concept == "battle":
        m = re.search(
            r"\b(?:battlefield|ancient\s+battle|warriors?\s+clashing|army\s+marching|soldiers?\s+fighting|angry\s+crowd|riot|bustling\s+crowd|ritual\s+crowd|savas\s+alani|meydan\s+savas\w*|kalabalik\s+isyan\w*)\b",
            vis_f,
        )
        return (True, m.group(0)) if m else (False, None)
    return (False, None)


def confirm_raptor_concept_in_visual(visual_context_text: str) -> tuple[bool, str | None]:
    """
    v5.0.4 Strict Visual Raptor Guard for `vulture_hawk` (`vulture.mp3`) & `eagle`:
    NEVER triggers on generic landscape/ritual terms (dağ, tepe, kaya, çöl, kurban,
    sunak, ölüm, vadi, gökyüzü, Mount Carmel, stone altar).
    Returns `(True, matched_term)` ONLY when the scene's visual prompt, visual description,
    media metadata, or filename explicitly mentions a bird of prey (`akbaba`, `kartal`,
    `şahin`, `atmaca`, `yırtıcı kuş`, `vulture`, `hawk`, `eagle`, `falcon`, `bird of prey`,
    `circling birds`) in a non-negated, non-depiction context.
    """
    raw = str(visual_context_text or "").strip()
    if not raw:
        return (False, None)

    for sent in re.split(r"[.!?;:\n]+", raw):
        sent_folded = _fold_ascii_lower(sent)
        if not sent_folded:
            continue
        for m in STRICT_RAPTOR_VISUAL_RE.finditer(sent_folded):
            if _is_match_negated_in_sentence(sent_folded, m.start(), m.end()):
                continue
            prefix_slice = sent_folded[max(0, m.start() - 12):m.start()]
            if re.search(r"\b(?:0|zero|sifir)\s*$", prefix_slice):
                continue
            if find_depiction_or_motif_context(sent_folded, m.start(), m.end()) is not None:
                continue
            return (True, m.group(0))
    return (False, None)


STRICT_THUNDER_LIGHTNING_VISUAL_RE = re.compile(
    r"\b(?:"
    r"lightning(?:\s+bolts?|\s+strikes?|\s+flash(?:es)?)?|"
    r"bolts?\s+of\s+lightning|"
    r"thunderbolt\w*|"
    r"thunderstorm\w*|"
    r"thunder(?:ing|clap\w*)?|"
    r"simsek\w*|"
    r"yildirim\w*|"
    r"gok\s*gurultu\w*|"
    r"gokgurultu\w*|"
    r"atmo[_\s]+[a-z0-9_\s]*lightning[a-z0-9_]*"
    r")\b"
)


def confirm_thunder_lightning_in_visual(visual_context_text: str) -> tuple[bool, str | None]:
    """
    v5.0.5 Strict Lightning-Only Thunder Guard:
    `thunder_lightning` (`thunder_crack_rumble.mp3`) NEVER triggers from dark clouds,
    dark sky, smoke, stormy weather, or siege scenes (`kara bulut`, `karanlık gökyüzü`,
    `duman`, `fırtınalı hava`, `storm clouds`, `kuşatma`).
    Matches ONLY when explicit lightning / thunderbolt / thunderstorm / şimşek / yıldırım /
    gök gürültüsü appears in a non-negated, non-depiction visual context.
    """
    raw = str(visual_context_text or "").strip()
    if not raw:
        return (False, None)

    for sent in re.split(r"[.!?;:\n]+", raw):
        sent_folded = _fold_ascii_lower(sent)
        if not sent_folded:
            continue
        for m in STRICT_THUNDER_LIGHTNING_VISUAL_RE.finditer(sent_folded):
            if _is_match_negated_in_sentence(sent_folded, m.start(), m.end()):
                continue
            prefix_slice = sent_folded[max(0, m.start() - 12):m.start()]
            if re.search(r"\b(?:0|zero|sifir)\s*$", prefix_slice):
                continue
            matched_tok = m.group(0)
            if not matched_tok.startswith("atmo"):
                if find_depiction_or_motif_context(sent_folded, m.start(), m.end()) is not None:
                    continue
            return (True, matched_tok)
    return (False, None)


def timeline_has_explicit_sfx_plan(
    timeline_data: dict[str, Any] | None,
    scenes: list[dict[str, Any]] | None = None,
) -> bool:
    """
    v5.0.5 Rule B ("Görmediğin Ses Çalmaz!" — WYSIWYG Event SFX Guard):
    Returns True when the timeline has already passed v5.0.0+ automatic SFX sync
    (`sfxAutoSynced` / `explicitSfxPlan` / `sfxWysiwygMode`) or carries an explicit
    visible real-SFX track (`realSfxTrack` / `realSfxEvents`), so `micro_sfx.py`
    never silently injects unseen background event SFX (`thunder` / `vulture` / `battle`)
    behind scenes where the user's card shows an empty `+ 🔊 SFX` slot.
    """
    if isinstance(timeline_data, dict):
        if (
            timeline_data.get("sfxAutoSynced") is True
            or timeline_data.get("explicitSfxPlan") is True
            or timeline_data.get("sfxWysiwygMode") is True
        ):
            return True
        studio_flow = timeline_data.get("studioFlow")
        if isinstance(studio_flow, dict) and (
            studio_flow.get("sfxAutoSynced") is True
            or studio_flow.get("explicitSfxPlan") is True
            or studio_flow.get("sfxWysiwygMode") is True
        ):
            return True
        for track_key in ("realSfxTrack", "realSfxEvents"):
            track_val = timeline_data.get(track_key)
            if isinstance(track_val, list) and len(track_val) > 0:
                return True
    if isinstance(scenes, list):
        for sc in scenes:
            if not isinstance(sc, dict):
                continue
            if sc.get("sfxAutoSynced") is True:
                return True
            raw = sc.get("raw")
            if isinstance(raw, dict) and raw.get("sfxAutoSynced") is True:
                return True
    return False


def _extract_scene_prompt_text(scene: dict[str, Any]) -> str:
    parts: list[str] = []
    for key in ("imagePrompt", "visualPrompt", "visualDescription", "image_prompt", "visual_prompt"):
        val = scene.get(key)
        if isinstance(val, str) and val.strip():
            parts.append(val.strip())
    return ". ".join(parts)


def _extract_scene_event_text(scene: dict[str, Any]) -> str:
    parts: list[str] = []
    for key in (
        "cleanTitle",
        "title",
        "text",
        "narration",
        "narrationText",
        "matchedExcerpt",
        "transcriptSnippet",
    ):
        val = scene.get(key)
        if isinstance(val, str) and val.strip():
            parts.append(val.strip())
    return ". ".join(parts)


def plan_event_sfx_events(
    *,
    event_library: list[dict[str, Any]],
    timeline_mapper: Any,
    scenes: list[dict[str, Any]] | None = None,
    total_timeline_sec: float | None = None,
    cooldown_sec: float = EVENT_SFX_COOLDOWN_SEC,
    level_db: float = EVENT_SFX_DEFAULT_DB,
    overridden_scene_indices: set[int] | None = None,
    probe_duration_fn: Callable[[Path], float] | None = None,
    sfx_root: Path | str | None = None,
    user_sfx_defaults: dict[str, float] | None = None,
    explicit_sfx_plan: bool = False,
    timeline_data: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """
    Plans deterministic, 0.0000s-drift cultural & nature Event SFX from `sfx-library/events/`.
    Rules:
      - v5.0.5 Rule A: `thunder_lightning` strictly requires explicit lightning/thunder in
        visual/atmosphere (never dark clouds, smoke, siege, or generic stormy sky).
      - v5.0.5 Rule B ("Görmediğin Ses Çalmaz!" — WYSIWYG): When `explicit_sfx_plan` or
        `timeline_has_explicit_sfx_plan(timeline_data, scenes)` is True, NEVER secretly inject
        unseen event SFX behind scenes with an empty `+ 🔊 SFX` card.
      - v4.9.7 Audio-Visual Harmony Rule 1: Physical/nature SFX (rain, thunder, fire, sea, wind, battle)
        NEVER trigger from narration text alone; visualPrompt/atmosphereFx/mediaMeta confirmation is required.
      - Strict negative-context shield & depiction/relief/stone/monument/infographic shield.
      - Per-scene `muteAutoSfx: true`, `sfxMuted: true`, `sfxLocked: true` (without `customSfx`),
        or valid `customSfx` overrides skip automatic Event-SFX on that scene only.
      - Max 1 event per scene; minimum `45.0s` cooldown between consecutive event SFX.
      - Subtle `-27.0 dB` level with smooth fades & exact `0.0000s` drift via `TimelineOffsetMapper.map_narration`.
    """
    if not event_library or not isinstance(scenes, list) or not scenes:
        return []

    if explicit_sfx_plan or timeline_has_explicit_sfx_plan(timeline_data, scenes):
        print(
            "[EVENT_SFX] WYSIWYG kalkanı aktif (sfxAutoSynced / explicitSfxPlan) -> "
            "kartta görünmeyen gizli olay SFX'i eklenmedi.",
            flush=True,
        )
        return []

    eff_cooldown = max(0.0, float(cooldown_sec))
    eff_db = max(-30.0, min(-18.0, float(level_db)))
    resolved_user_defaults = (
        dict(user_sfx_defaults)
        if user_sfx_defaults is not None
        else (load_user_sfx_defaults(sfx_root) if sfx_root is not None else {})
    )
    overridden_set = set(overridden_scene_indices or ())
    duration_cache: dict[Path, float] = {}
    planned: list[dict[str, Any]] = []
    last_event_t: float | None = None
    cur_orig = 0.0

    for idx, sc in enumerate(scenes):
        if not isinstance(sc, dict):
            continue
        try:
            sc_start = float(sc.get("startTime", sc.get("startSec", cur_orig)))
        except (TypeError, ValueError):
            sc_start = cur_orig
        try:
            sc_dur = max(0.0, float(sc.get("durationSec", 0.0)))
        except (TypeError, ValueError):
            sc_dur = 0.0
        cur_orig = sc_start + sc_dur

        if is_scene_auto_sfx_muted(sc):
            continue
        if idx in overridden_set:
            continue

        scene_text = _extract_scene_event_text(sc)
        visual_context_text, atmosphere_text = _extract_scene_visual_and_atmosphere(sc)
        if not scene_text and not visual_context_text:
            continue

        title_text, body_text = _extract_scene_title_and_body_text(sc)
        media_type = str(sc.get("mediaType") or sc.get("media_type") or "").strip().lower()
        is_mg = media_type == "motion_graphic" or is_infographic_scene(sc)

        # v4.6.3 Rule A: For motion_graphic / infographic scenes, any depiction/monument/infographic
        # term anywhere in the scene text blocks live nature/event SFX completely.
        text_to_scan: str | None = scene_text
        if is_mg and scene_text:
            mg_dep_hit = find_depiction_or_motif_context(scene_text)
            if mg_dep_hit is not None:
                print(
                    f"[micro_sfx] Sahne #{idx + 1} Event-SFX engellendi "
                    f"(motion_graphic tasvir/anıt/infografik bağlamı: '{mg_dep_hit}')",
                    flush=True,
                )
                text_to_scan = None

        # v4.6.3 Rule B: When the scene title / opening sentence contains a stone/monument/depiction/
        # infographic term, block the scene UNLESS the body narration explicitly describes a live
        # nature/action event with zero monument/depiction terms of its own.
        if text_to_scan is not None and title_text:
            title_dep_hit = find_depiction_or_motif_context(title_text)
            if title_dep_hit is not None:
                body_folded = _fold_ascii_lower(body_text)
                body_has_dep = bool(body_folded and _DEPICTION_CONTEXT_RE.search(body_folded))
                body_has_live = bool(body_folded and _LIVE_ACTION_OVERRIDE_RE.search(body_folded))
                if (not body_folded) or body_has_dep or (not body_has_live):
                    print(
                        f"[micro_sfx] Sahne #{idx + 1} Event-SFX engellendi "
                        f"(başlık/anıt tasvir bağlamı: '{title_dep_hit}')",
                        flush=True,
                    )
                    text_to_scan = None
                else:
                    text_to_scan = body_text

        if text_to_scan is None and not atmosphere_text and not visual_context_text:
            continue

        # Find earliest concrete non-negated matching event concept in this scene (max 1 per scene)
        best_match: tuple[int, dict[str, Any], str] | None = None
        thunder_match: tuple[int, dict[str, Any], str] | None = None
        for entry in event_library:
            concept_id = str(entry.get("concept") or "")
            if concept_id in RAPTOR_VISUAL_REQUIRED_CONCEPTS:
                # v5.0.4 Strict Visual Raptor Guard: vulture/eagle ONLY allowed when visual
                # prompt / description / filename explicitly mentions a bird of prey.
                confirmed, raptor_term = confirm_raptor_concept_in_visual(visual_context_text)
                if confirmed and raptor_term:
                    pos = 15
                    if best_match is None or pos < best_match[0]:
                        best_match = (pos, entry, raptor_term)
                continue

            if concept_id in PHYSICAL_VISUAL_REQUIRED_CONCEPTS:
                # v4.9.7 Rule 1 & Rule 2: Physical/nature SFX require visual/atmosphere confirmation!
                confirmed, vis_term = _confirm_physical_concept_in_visual(
                    concept_id, visual_context_text, atmosphere_text
                )
                if confirmed and vis_term:
                    pos = 0 if concept_id == "thunder" else (12 if concept_id == "temple" else 10)
                    if concept_id == "thunder":
                        thunder_match = (pos, entry, vis_term)
                    if best_match is None or pos < best_match[0]:
                        best_match = (pos, entry, vis_term)
                continue

            if not text_to_scan:
                continue
            matched, char_pos, matched_term = match_event_in_text(
                text_to_scan,
                tuple(entry.get("terms") or ()),
                event_id=concept_id,
            )
            if matched and char_pos is not None and matched_term is not None:
                if best_match is None or char_pos < best_match[0]:
                    best_match = (char_pos, entry, matched_term)

        # v4.9.5 + v4.9.7: Visually/atmosphere-confirmed storm/lightning scenes prioritize thunder_lightning
        if thunder_match is not None:
            best_match = thunder_match

        if best_match is None:
            continue

        _, chosen_entry, matched_term = best_match

        if timeline_mapper is not None and hasattr(timeline_mapper, "map_narration"):
            g_t = float(timeline_mapper.map_narration(sc_start))
        else:
            g_t = float(sc_start)

        if not math.isfinite(g_t) or g_t < 0.0:
            continue
        if total_timeline_sec is not None and g_t >= max(0.0, float(total_timeline_sec) - 0.25):
            continue
        if last_event_t is not None and (g_t - last_event_t) < (eff_cooldown - 1e-6):
            continue

        fpath = Path(chosen_entry["path"])
        if fpath not in duration_cache:
            probed = 0.0
            if probe_duration_fn is not None:
                try:
                    probed = max(0.0, float(probe_duration_fn(fpath) or 0.0))
                except Exception:
                    probed = 0.0
            duration_cache[fpath] = probed if probed > 0.1 else 2.5

        probed_dur = duration_cache[fpath]
        max_clip = min(probed_dur, EVENT_SFX_MAX_DURATION_SEC)
        if sc_dur > 0.5:
            max_clip = min(max_clip, sc_dur)
        if total_timeline_sec is not None:
            remaining = max(0.0, float(total_timeline_sec) - g_t)
            if remaining < 0.25:
                continue
            max_clip = min(max_clip, remaining)

        clip_dur = max(0.3, max_clip)
        fade_in, fade_out = compute_jl_cut_sfx_envelope(
            clip_dur,
            concept=str(chosen_entry["concept"]),
            file_name=fpath.name,
            file_path=fpath,
        )
        scene_override_db = extract_scene_sfx_volume_db(sc)
        user_default_db = resolve_user_sfx_default_db(resolved_user_defaults, fpath, sfx_root)
        if scene_override_db is not None:
            scene_eff_db = scene_override_db
        elif user_default_db is not None:
            scene_eff_db = user_default_db
        else:
            scene_eff_db = eff_db

        planned.append({
            "path": fpath,
            "concept": str(chosen_entry["concept"]),
            "matchedTerm": matched_term,
            "sceneIndex": idx,
            "reason": f"event_{chosen_entry['concept']}_scene_{idx + 1}",
            "source": "event_sfx",
            "startSec": round(g_t, 4),
            "globalStartSec": round(g_t, 4),
            "durationSec": round(clip_dur, 4),
            "probedDurationSec": round(probed_dur, 4),
            "fadeInSec": round(fade_in, 4),
            "fadeOutSec": round(fade_out, 4),
            "effectiveDb": round(scene_eff_db, 2),
        })
        last_event_t = g_t

    return planned


def format_event_sfx_log(
    *,
    enabled: bool,
    ready_count: int,
    planned_count: int,
    cooldown_sec: float = EVENT_SFX_COOLDOWN_SEC,
    level_db: float = EVENT_SFX_DEFAULT_DB,
) -> str:
    """Formats the standardized single-line [EVENT_SFX] telemetry log."""
    if not enabled:
        return f"[EVENT_SFX] disabled by flag ({ready_count} local event files ready)"
    if ready_count <= 0:
        return "[EVENT_SFX] 0 local event files -> skipped gracefully"
    return (
        f"[EVENT_SFX] {ready_count} local event files ready -> "
        f"planned {planned_count} events (cooldown>={cooldown_sec:.1f}s, level={level_db:.1f}dB)"
    )


# =============================================================================
# v4.7.7 — Per-Scene `muteAutoSfx` & Safe `customSfx` Controls
# =============================================================================

CUSTOM_SFX_EXTENSIONS: frozenset[str] = frozenset({
    ".mp3", ".wav", ".ogg", ".m4a", ".flac", ".aac",
})
CUSTOM_SFX_DEFAULT_DB: float = -18.0
CUSTOM_SFX_MIN_DB: float = -30.0
CUSTOM_SFX_MAX_DB: float = -4.0
USER_SFX_DEFAULTS_FILENAME: str = "user_sfx_defaults.json"


def _normalize_user_sfx_key(raw_key: str) -> str | None:
    if not isinstance(raw_key, str):
        return None
    s = raw_key.strip().replace("\\", "/").lstrip("/")
    if not s or "\x00" in s or len(s) > 512:
        return None
    if re.match(r"^[a-zA-Z]:", s) or re.match(r"^https?:", s, re.IGNORECASE):
        return None
    parts = [p for p in s.split("/") if p]
    if not parts or any(p in (".", "..") or p.startswith(".") for p in parts):
        return None
    if Path(parts[-1]).suffix.lower() not in CUSTOM_SFX_EXTENSIONS:
        return None
    return "/".join(parts)


def load_user_sfx_defaults(sfx_root: Path | str | None) -> dict[str, float]:
    """
    v5.0.1: Loads persistent user per-SFX default dB levels from `<sfx_root>/user_sfx_defaults.json`.
    Strict path-key validation & [-30.0, -4.0] clamping. Returns `{}` safely if absent/invalid.
    """
    if not sfx_root:
        return {}
    cfg_path = Path(sfx_root) / USER_SFX_DEFAULTS_FILENAME
    if not cfg_path.is_file():
        return {}
    try:
        raw = json.loads(cfg_path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    if not isinstance(raw, dict):
        return {}
    out: dict[str, float] = {}
    for k, v in raw.items():
        norm_k = _normalize_user_sfx_key(str(k))
        if not norm_k or isinstance(v, bool):
            continue
        try:
            db = float(v)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(db):
            continue
        clamped = round(max(CUSTOM_SFX_MIN_DB, min(CUSTOM_SFX_MAX_DB, db)), 2)
        out[norm_k] = clamped
        out[norm_k.lower()] = clamped
    return out


def resolve_user_sfx_default_db(
    user_defaults: dict[str, float] | None,
    fpath: Path | str | None,
    sfx_root: Path | str | None = None,
) -> float | None:
    """
    Looks up a persistent user dB preference for `fpath` by relative path inside `sfx_root`
    (preferred) or basename fallback. Returns clamped float dB or None.
    """
    if not user_defaults or not fpath:
        return None
    p = Path(fpath)
    candidates: list[str] = []
    if sfx_root:
        try:
            rel = p.resolve().relative_to(Path(sfx_root).resolve()).as_posix()
            candidates.append(rel)
            candidates.append(rel.lower())
        except Exception:
            pass
    raw_posix = p.as_posix().lstrip("/")
    if raw_posix:
        candidates.append(raw_posix)
        candidates.append(raw_posix.lower())
    if p.name:
        candidates.append(p.name)
        candidates.append(p.name.lower())

    # Exact relative/path match first
    for cand in candidates:
        if cand in user_defaults:
            val = user_defaults[cand]
            if isinstance(val, (int, float)) and math.isfinite(float(val)):
                return round(max(CUSTOM_SFX_MIN_DB, min(CUSTOM_SFX_MAX_DB, float(val))), 2)

    # Basename match across relative-path keys (e.g. saved 'events/thunder.mp3' matched against 'thunder.mp3')
    target_base = p.name.lower()
    if target_base:
        for k, val in user_defaults.items():
            if Path(k).name.lower() == target_base and isinstance(val, (int, float)) and math.isfinite(float(val)):
                return round(max(CUSTOM_SFX_MIN_DB, min(CUSTOM_SFX_MAX_DB, float(val))), 2)
    return None


def is_scene_auto_sfx_muted(scene: dict[str, Any] | None) -> bool:
    """
    Returns True if automatic SFX MUST be suppressed on this scene:
      - `muteAutoSfx: true` or `sfxMuted: true` (top-level or inside `raw`), OR
      - `sfxLocked: true` with NO explicit `customSfx` (v5.0.5 WYSIWYG locked-empty guard).
    """
    if not isinstance(scene, dict):
        return False
    raw = scene.get("raw")
    raw_dict = raw if isinstance(raw, dict) else {}

    if scene.get("muteAutoSfx") is True or raw_dict.get("muteAutoSfx") is True:
        return True
    if scene.get("sfxMuted") is True or raw_dict.get("sfxMuted") is True:
        return True

    is_locked = scene.get("sfxLocked") is True or raw_dict.get("sfxLocked") is True
    if is_locked and extract_scene_custom_sfx(scene) is None:
        return True

    return False


def extract_scene_sfx_volume_db(scene: dict[str, Any] | None) -> float | None:
    """
    v4.8.1: Extracts optional per-scene `sfxVolumeDb` (`-30.0..-4.0` dB clamped).
    Applies to automatic Event-SFX and acts as fallback for `customSfx.volumeDb`.
    Returns `None` when omitted, null, or invalid.
    """
    if not isinstance(scene, dict):
        return None
    raw_val = scene.get("sfxVolumeDb")
    if raw_val is None:
        raw = scene.get("raw")
        if isinstance(raw, dict):
            raw_val = raw.get("sfxVolumeDb")
    if raw_val is None or isinstance(raw_val, bool):
        return None
    try:
        val = float(raw_val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val):
        return None
    return round(max(CUSTOM_SFX_MIN_DB, min(CUSTOM_SFX_MAX_DB, val)), 2)


def extract_scene_custom_sfx(scene: dict[str, Any] | None) -> dict[str, Any] | None:
    """Extracts the optional per-scene `customSfx` dict (`{ path, label?, volumeDb? }`)."""
    if not isinstance(scene, dict):
        return None
    cand = scene.get("customSfx")
    if not isinstance(cand, dict):
        raw = scene.get("raw")
        cand = raw.get("customSfx") if isinstance(raw, dict) else None
    if not isinstance(cand, dict):
        return None
    raw_path = cand.get("path")
    if not isinstance(raw_path, str) or not raw_path.strip():
        return None
    return cand


def resolve_safe_sfx_library_path(sfx_root: Path | str, raw_rel_path: str) -> Path | None:
    """
    Resolves `raw_rel_path` strictly inside `sfx_root` (`sfx-library/`).
    Blocks `..`, absolute paths, Windows drive letters, null bytes, non-audio extensions,
    symlinks escaping `sfx_root`, and missing/empty files. Never raises.
    """
    if not isinstance(raw_rel_path, str):
        return None
    trimmed = raw_rel_path.strip()
    if not trimmed or "\x00" in trimmed or len(trimmed) > 512:
        return None
    if re.match(r"^[a-zA-Z]:", trimmed) or re.match(r"^https?:", trimmed, re.IGNORECASE):
        return None
    if Path(trimmed).is_absolute() or trimmed.startswith(("/", "\\")):
        return None

    norm = trimmed.replace("\\", "/")
    parts = [p for p in norm.split("/") if p]
    if not parts or any(p in (".", "..") or p.startswith(".") for p in parts):
        return None

    try:
        root_resolved = Path(sfx_root).resolve(strict=True)
    except OSError:
        return None
    if not root_resolved.is_dir():
        return None

    try:
        candidate = root_resolved.joinpath(*parts)
        resolved = candidate.resolve(strict=True)
    except OSError:
        return None

    try:
        resolved.relative_to(root_resolved)
    except ValueError:
        return None
    if resolved == root_resolved:
        return None

    if resolved.suffix.lower() not in CUSTOM_SFX_EXTENSIONS:
        return None
    try:
        if not resolved.is_file() or resolved.stat().st_size <= 0:
            return None
    except OSError:
        return None

    return resolved


def plan_scene_custom_sfx_events(
    *,
    sfx_root: Path | str,
    timeline_mapper: Any,
    scenes: list[dict[str, Any]] | None = None,
    total_timeline_sec: float | None = None,
    default_db: float = CUSTOM_SFX_DEFAULT_DB,
    probe_duration_fn: Callable[[Path], float] | None = None,
    probe_has_audio_fn: Callable[[Path], bool] | None = None,
    user_sfx_defaults: dict[str, float] | None = None,
) -> tuple[list[dict[str, Any]], set[int]]:
    """
    Plans per-scene `customSfx` overrides strictly confined to `sfx-library/`.
    Returns `(planned_events, overridden_scene_indices)`.
    - Exact 0.0000s-drift global start via `timeline_mapper.map_narration`.
    - `volumeDb` clamped to `[-30.0, -4.0]`.
    - Invalid, missing, or out-of-bounds paths are silently ignored without crashing.
    """
    if not isinstance(scenes, list) or not scenes:
        return ([], set())

    planned: list[dict[str, Any]] = []
    overridden: set[int] = set()
    duration_cache: dict[Path, float] = {}
    resolved_user_defaults = (
        dict(user_sfx_defaults)
        if user_sfx_defaults is not None
        else load_user_sfx_defaults(sfx_root)
    )
    cur_orig = 0.0

    for idx, sc in enumerate(scenes):
        if not isinstance(sc, dict):
            continue
        try:
            sc_start = float(sc.get("startTime", sc.get("startSec", cur_orig)))
        except (TypeError, ValueError):
            sc_start = cur_orig
        try:
            sc_dur = max(0.0, float(sc.get("durationSec", 0.0)))
        except (TypeError, ValueError):
            sc_dur = 0.0
        cur_orig = sc_start + sc_dur

        custom_cfg = extract_scene_custom_sfx(sc)
        if custom_cfg is None:
            continue

        resolved_path = resolve_safe_sfx_library_path(sfx_root, str(custom_cfg.get("path") or ""))
        if resolved_path is None:
            continue

        if probe_has_audio_fn is not None:
            try:
                if not probe_has_audio_fn(resolved_path):
                    continue
            except Exception:
                continue

        if timeline_mapper is not None and hasattr(timeline_mapper, "map_narration"):
            g_t = float(timeline_mapper.map_narration(sc_start))
        else:
            g_t = float(sc_start)

        if not math.isfinite(g_t) or g_t < 0.0:
            continue
        if total_timeline_sec is not None and g_t >= max(0.0, float(total_timeline_sec) - 0.15):
            continue

        if resolved_path not in duration_cache:
            probed = 0.0
            if probe_duration_fn is not None:
                try:
                    probed = max(0.0, float(probe_duration_fn(resolved_path) or 0.0))
                except Exception:
                    probed = 0.0
            duration_cache[resolved_path] = probed if probed > 0.1 else 2.5

        probed_dur = duration_cache[resolved_path]
        max_clip = min(probed_dur, EVENT_SFX_MAX_DURATION_SEC)
        if sc_dur > 0.5:
            max_clip = min(max_clip, sc_dur)
        if total_timeline_sec is not None:
            remaining = max(0.0, float(total_timeline_sec) - g_t)
            if remaining < 0.15:
                continue
            max_clip = min(max_clip, remaining)

        clip_dur = max(0.25, max_clip)
        fade_in, fade_out = compute_jl_cut_sfx_envelope(
            clip_dur,
            file_name=resolved_path.name,
            file_path=resolved_path,
        )

        raw_db = custom_cfg.get("volumeDb")
        if raw_db is None:
            raw_db = extract_scene_sfx_volume_db(sc)
        if raw_db is None:
            raw_db = resolve_user_sfx_default_db(resolved_user_defaults, resolved_path, sfx_root)
        try:
            eff_db = float(raw_db) if raw_db is not None else float(default_db)
            if not math.isfinite(eff_db):
                eff_db = float(default_db)
        except (TypeError, ValueError):
            eff_db = float(default_db)
        eff_db = max(CUSTOM_SFX_MIN_DB, min(CUSTOM_SFX_MAX_DB, eff_db))

        planned.append({
            "path": resolved_path,
            "sceneIndex": idx,
            "reason": f"custom_sfx_scene_{idx + 1}",
            "source": "custom_scene_sfx",
            "startSec": round(g_t, 4),
            "globalStartSec": round(g_t, 4),
            "durationSec": round(clip_dur, 4),
            "probedDurationSec": round(probed_dur, 4),
            "fadeInSec": round(fade_in, 4),
            "fadeOutSec": round(fade_out, 4),
            "effectiveDb": round(eff_db, 2),
        })
        overridden.add(idx)

    return (planned, overridden)


