#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Stüdyosu v5.0.1 — Isolated 0-LLM Volumetric Cinema VFX & Persistent User SFX Defaults Test Suite
Runs strictly inside `tempfile.TemporaryDirectory()`, 0 live LLM calls, Windows-safe, cleans up automatically.
"""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile

RENDER_DIR = Path(__file__).resolve().parent
if str(RENDER_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_DIR))

import atmosphere_fx  # noqa: E402
import micro_sfx  # noqa: E402


def test_1_vfx_cache_version_and_classifier() -> None:
    assert atmosphere_fx.FX_CACHE_VERSION == "v501", (
        f"Expected FX_CACHE_VERSION == 'v501', got '{atmosphere_fx.FX_CACHE_VERSION}'"
    )

    # All 6 cinema profiles must be registered in VISUAL_FX_PROFILES & PROFILE_OPACITY
    for prof in ("lightning", "rain", "smoke", "embers", "mist_wind", "god_rays"):
        assert prof in atmosphere_fx.VISUAL_FX_PROFILES, f"Missing visual FX profile: {prof}"
        op_sub = atmosphere_fx.get_profile_opacity(prof, "subtle")
        op_viv = atmosphere_fx.get_profile_opacity(prof, "vivid")
        assert 0.20 <= op_sub <= 0.55, f"Unreasonable subtle opacity for {prof}: {op_sub}"
        assert op_viv > op_sub and op_viv <= 0.72, f"Unreasonable vivid opacity for {prof}: {op_viv}"

    # Deterministic 0-LLM classification of all 6 cinema profiles
    assert atmosphere_fx.classify_scene_atmosphere({
        "imagePrompt": "Dramatic storm sky with lightning bolt over mountains",
    }) == "lightning"
    assert atmosphere_fx.classify_scene_atmosphere({
        "imagePrompt": "Gentle rainfall over ancient cobblestone alley at dusk",
    }) == "rain"
    assert atmosphere_fx.classify_scene_atmosphere({
        "imagePrompt": "Curling incense smoke rising from ritual bronze censer in altar room",
    }) == "smoke"
    assert atmosphere_fx.classify_scene_atmosphere({
        "imagePrompt": "Glowing embers and floating sparks rising above night ruins",
    }) == "embers"
    assert atmosphere_fx.classify_scene_atmosphere({
        "imagePrompt": "Drifting mist and dust wind sweeping across misty mountain ruins",
    }) == "mist_wind"
    assert atmosphere_fx.classify_scene_atmosphere({
        "imagePrompt": "Volumetric god rays and golden light shafts streaming into ancient hall",
    }) == "god_rays"

    # Negative context shields & custom_html / brand_intro / brand_outro exclusions
    assert atmosphere_fx.classify_scene_atmosphere({
        "imagePrompt": "Sönmüş ocak izleri ve küller, ateş yok, duman yok",
        "narration": "Eski ocak izleri soğuk taşlar üzerinde kaldı.",
    }) == "none"
    for excluded_tpl in ("custom_html", "brand_intro", "brand_outro"):
        assert atmosphere_fx.classify_scene_atmosphere({
            "motionTemplate": excluded_tpl,
            "atmosphereTag": "lightning",
            "imagePrompt": "Lightning bolt and glowing embers",
        }) == "none"

    print("✓ [1] FX_CACHE_VERSION='v501' + 6-profile classifier + opacities + negative/exclusion shields verified")


def test_2_lightning_envelope_and_organic_vfx_synthesis(tmp_dir: Path) -> None:
    # Verify realistic double-flash timing: 40ms flash -> 30ms dark -> 80ms peak -> 280ms smooth decay
    t0 = 1.00
    env_flash = atmosphere_fx._eval_lightning_envelope(t0 + 0.020, t0)
    env_dip = atmosphere_fx._eval_lightning_envelope(t0 + 0.055, t0)
    env_peak = atmosphere_fx._eval_lightning_envelope(t0 + 0.110, t0)
    env_decay_mid = atmosphere_fx._eval_lightning_envelope(t0 + 0.250, t0)
    env_after = atmosphere_fx._eval_lightning_envelope(t0 + 0.500, t0)

    assert env_flash > 0.55, f"Initial 40ms leader flash too weak: {env_flash}"
    assert env_dip < 0.12, f"30ms dark inter-stroke dip not dark enough: {env_dip}"
    assert env_peak > 0.90, f"80ms return-stroke peak too weak: {env_peak}"
    assert 0.05 < env_decay_mid < env_peak * 0.55, f"280ms decay curve invalid: {env_decay_mid}"
    assert env_after == 0.0, f"Envelope should return to 0 after decay: {env_after}"

    # Verify organic procedural pixel generation across all 6 profiles (0 random, non-strobe)
    for prof in ("lightning", "rain", "smoke", "embers", "mist_wind", "god_rays"):
        gen = atmosphere_fx._generate_particle_frames(prof, "subtle")
        sample_frame = None
        for idx, buf in enumerate(gen):
            if idx == 33:  # t = 1.10s (lightning strike peak & active mid-motion for all profiles)
                sample_frame = buf
                break
        assert sample_frame is not None
        max_px = max(sample_frame)
        mean_px = sum(sample_frame) / float(len(sample_frame))
        assert max_px >= 45, f"Profile '{prof}' produced too faint output (max={max_px})"
        assert mean_px < 22.0, f"Profile '{prof}' overexposed / strobe-like (mean={mean_px:.2f})"
        if prof == "lightning":
            assert max_px >= 180, f"Lightning peak frame should contain crisp white core (max={max_px})"
            assert mean_px < 15.0, f"Lightning peak must NOT be full-white strobe (mean={mean_px:.2f})"

    # Generate real cached MP4 overlays in os.tmpdir() for all 6 profiles & verify v501 filename + non-empty MP4
    fx_cache = tmp_dir / "fx_cache_v501"
    for prof in ("lightning", "rain", "smoke", "embers", "mist_wind", "god_rays"):
        clip = atmosphere_fx.ensure_atmosphere_fx_clip(prof, "subtle", fx_cache, ffmpeg_bin="ffmpeg")
        assert clip is not None and clip.is_file(), f"Missing synthesized clip for {prof}"
        expected = f"atmo_v501_{prof}_subtle_960x540_30fps.mp4"
        assert clip.name == expected, f"Expected cache filename {expected}, got {clip.name}"
        assert clip.stat().st_size > 4096, f"Clip too small for {prof}: {clip.stat().st_size}"

    print("✓ [2] Volumetric lightning double-flash + 3-layer fine rain + smoke/embers/mist_wind/god_rays synthesis verified")


def test_3_micro_sfx_user_defaults_json(tmp_dir: Path) -> None:
    sfx_root = tmp_dir / "sfx-library"
    events_dir = sfx_root / "events"
    events_dir.mkdir(parents=True, exist_ok=True)

    thunder_file = events_dir / "thunder_crack_rumble.mp3"
    thunder_file.write_bytes(b"ID3" + b"\x00" * 128)
    rain_file = events_dir / "rain_gentle.wav"
    rain_file.write_bytes(b"RIFF" + b"\x00" * 128)

    # Write isolated user_sfx_defaults.json with valid entries + malicious path traversal entry
    defaults_path = sfx_root / micro_sfx.USER_SFX_DEFAULTS_FILENAME
    defaults_path.write_text(
        json.dumps({
            "events/thunder_crack_rumble.mp3": -16,
            "rain_gentle.wav": -21.5,
            "../outside.mp3": -8,
            "C:/Windows/evil.wav": -6,
            "events/not_audio.txt": -10,
            "events/clamped_high.mp3": 12,
        }),
        encoding="utf-8",
    )

    loaded = micro_sfx.load_user_sfx_defaults(sfx_root)
    assert loaded.get("events/thunder_crack_rumble.mp3") == -16.0
    assert loaded.get("rain_gentle.wav") == -21.5
    assert "../outside.mp3" not in loaded, "Path traversal key must be rejected"
    assert "C:/Windows/evil.wav" not in loaded, "Absolute drive key must be rejected"
    assert "events/not_audio.txt" not in loaded, "Non-audio extension must be rejected"
    assert loaded.get("events/clamped_high.mp3") == -4.0, "dB must clamp to max -4.0"

    # 3a) Event SFX uses user_sfx_defaults.json (-16 dB) over catalog default (-27 dB),
    #     while explicit per-scene sfxVolumeDb (-12 dB) still takes highest precedence.
    event_lib = micro_sfx.discover_event_sfx_library(sfx_root)
    scenes = [
        {
            "orderNumber": 1,
            "startTime": 2.0,
            "durationSec": 6.0,
            "imagePrompt": "Dramatic storm clouds and lightning bolt over temple",
            "atmosphereTag": "lightning",
        },
        {
            "orderNumber": 2,
            "startTime": 60.0,
            "durationSec": 6.0,
            "imagePrompt": "Dramatic storm clouds and lightning bolt over valley",
            "atmosphereTag": "lightning",
            "sfxVolumeDb": -12,
        },
    ]
    planned_ev = micro_sfx.plan_event_sfx_events(
        event_library=event_lib,
        timeline_mapper=None,
        scenes=scenes,
        total_timeline_sec=90.0,
        sfx_root=sfx_root,
        probe_duration_fn=lambda _p: 3.0,
    )
    assert len(planned_ev) == 2, f"Expected 2 thunder events, got {len(planned_ev)}"
    assert planned_ev[0]["effectiveDb"] == -16.0, (
        f"Expected user default -16.0 dB on scene 1, got {planned_ev[0]['effectiveDb']}"
    )
    assert planned_ev[1]["effectiveDb"] == -12.0, (
        f"Expected explicit per-scene -12.0 dB on scene 2, got {planned_ev[1]['effectiveDb']}"
    )

    # 3b) Custom SFX without explicit volumeDb inherits user_sfx_defaults.json (-21.5 dB) over -18.0 dB fallback
    custom_scenes = [
        {
            "orderNumber": 1,
            "startTime": 5.0,
            "durationSec": 6.0,
            "customSfx": {"path": "events/rain_gentle.wav"},
        },
    ]
    planned_custom, overridden = micro_sfx.plan_scene_custom_sfx_events(
        sfx_root=sfx_root,
        timeline_mapper=None,
        scenes=custom_scenes,
        total_timeline_sec=30.0,
        probe_duration_fn=lambda _p: 4.0,
    )
    assert len(planned_custom) == 1 and 0 in overridden
    assert planned_custom[0]["effectiveDb"] == -21.5, (
        f"Expected user default -21.5 dB for custom SFX without volumeDb, got {planned_custom[0]['effectiveDb']}"
    )

    print("✓ [3] micro_sfx.py user_sfx_defaults.json persistence, path-jail & dB precedence verified")


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="belgesel_v501_vfx_") as td:
        tmp_dir = Path(td)
        test_1_vfx_cache_version_and_classifier()
        test_2_lightning_envelope_and_organic_vfx_synthesis(tmp_dir)
        test_3_micro_sfx_user_defaults_json(tmp_dir)
    print("\n✅ ALL v5.0.1 Python Cinema VFX & Persistent User SFX Defaults Tests PASSED (0 live LLM, temp cleaned).")


if __name__ == "__main__":
    main()
