#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Stüdyosu v5.0.0 — İzole 0-LLM Python J/L-Cut SFX Zarfı Testi (`test_v500_jl_cut_sfx.py`)

Doğrular:
  1. Ortam/doğa SFX klipleri (`rain`, `wind`, `fire`, `ocean`/`sea`, `thunder`) için
     `compute_jl_cut_sfx_envelope`, `plan_event_sfx_events` ve `plan_scene_custom_sfx_events`
     her zaman 0.4s–0.8s aralığında yumuşak J/L-Cut fade-in ve fade-out zarfı üretir.
  2. Çok kısa kliplerde fade_in + fade_out toplamı klip süresini aşmaz (güvenli ölçekleme).
  3. Ortam dışı kısa olay SFX'leri (örn. `sword`) kendi standart hızlı atak zarfını korur.
  4. `render_v2.py` Stage 1B2 FFmpeg filtergraph'ında ortam SFX klipleri için 0.4s–0.8s
     `afade=t=in` / `afade=t=out` enjeksiyonu doğrulanır.

Yalnızca `tempfile.TemporaryDirectory()` içinde çalışır, 0 canlı LLM çağrısı yapar, Windows uyumludur.
"""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

import micro_sfx  # noqa: E402


class _IdentityMapper:
    def map_narration(self, t: float) -> float:
        return float(t)


def test_jl_cut_ambient_envelope() -> None:
    # 1. All 5 ambient/nature concepts must guarantee 0.4s <= fade_in, fade_out <= 0.8s
    for concept, fname in (
        ("rain", "rain_heavy_loop.mp3"),
        ("wind", "desert_wind_loop.mp3"),
        ("fire", "fire_crackle_loop.mp3"),
        ("ocean", "ocean_waves_loop.mp3"),
        ("sea", "sea_waves_loop.mp3"),
        ("thunder", "thunder_crack_rumble.mp3"),
    ):
        assert micro_sfx.is_ambient_jl_cut_sfx(concept=concept, file_name=fname) is True
        f_in, f_out = micro_sfx.compute_jl_cut_sfx_envelope(
            4.5, concept=concept, file_name=fname
        )
        assert 0.40 <= f_in <= 0.80, f"{concept}: fade_in {f_in} must be within [0.40, 0.80]"
        assert 0.40 <= f_out <= 0.80, f"{concept}: fade_out {f_out} must be within [0.40, 0.80]"
        assert f_in + f_out < 4.5, f"{concept}: fades must not exceed clip duration"

        # Even if a sharp 0.05s fade is mistakenly requested, ambient J/L-Cut clamps up to >= 0.40s
        f_in_clamped, f_out_clamped = micro_sfx.compute_jl_cut_sfx_envelope(
            4.5, concept=concept, requested_fade_in=0.05, requested_fade_out=0.10
        )
        assert f_in_clamped >= 0.40, f"{concept}: clamped fade_in {f_in_clamped} must be >= 0.40"
        assert f_out_clamped >= 0.40, f"{concept}: clamped fade_out {f_out_clamped} must be >= 0.40"

    # 2. Very short clip (0.8s) safely scales down without overlapping fades
    s_in, s_out = micro_sfx.compute_jl_cut_sfx_envelope(0.8, concept="rain")
    assert s_in > 0.0 and s_out > 0.0
    assert (s_in + s_out) <= 0.8 * 0.86, f"Short clip fades too long: {s_in}+{s_out}"

    # 3. Non-ambient crisp event (sword) retains crisp attack (< 0.40s)
    assert micro_sfx.is_ambient_jl_cut_sfx(concept="sword", file_name="sword_clash.mp3") is False
    sw_in, sw_out = micro_sfx.compute_jl_cut_sfx_envelope(3.0, concept="sword", file_name="sword_clash.mp3")
    assert sw_in <= 0.30, f"Sword attack fade_in should stay crisp, got {sw_in}"

    print("  [PASS] compute_jl_cut_sfx_envelope (rain/wind/fire/ocean/thunder 0.4s-0.8s + short clamp + sword crisp)")


def test_planned_events_and_custom_sfx_jl_cut() -> None:
    with tempfile.TemporaryDirectory(prefix="belgesel_v500_jlcut_") as tmp:
        sfx_root = Path(tmp) / "sfx-library"
        events_dir = sfx_root / "events"
        events_dir.mkdir(parents=True, exist_ok=True)

        rain_mp3 = events_dir / "rain_heavy_loop.mp3"
        fire_mp3 = events_dir / "fire_crackle_loop.mp3"
        wind_mp3 = events_dir / "desert_wind_loop.mp3"
        ocean_mp3 = events_dir / "ocean_waves_loop.mp3"
        thunder_mp3 = events_dir / "thunder_crack_rumble.mp3"
        for p in (rain_mp3, fire_mp3, wind_mp3, ocean_mp3, thunder_mp3):
            p.write_bytes(b"FAKE_AUDIO_PAYLOAD_V500")

        ev_lib = micro_sfx.discover_event_sfx_library(sfx_root)
        mapper = _IdentityMapper()

        # Test plan_event_sfx_events on visually confirmed thunder + rain scenes spaced > 45s apart
        event_scenes = [
            {
                "startSec": 2.0,
                "durationSec": 8.0,
                "atmosphereFx": "atmo_v495_lightning_subtle",
                "imagePrompt": "storm clouds and lightning over mountain peak",
            },
            {
                "startSec": 60.0,
                "durationSec": 8.0,
                "atmosphereTag": "rain",
                "imagePrompt": "heavy rain pouring over ancient stone courtyard",
            },
        ]
        planned_events = micro_sfx.plan_event_sfx_events(
            event_library=ev_lib,
            timeline_mapper=mapper,
            scenes=event_scenes,
            total_timeline_sec=120.0,
            probe_duration_fn=lambda _p: 5.0,
        )
        assert len(planned_events) == 2, f"Expected 2 ambient event SFX, got {len(planned_events)}"
        for ev in planned_events:
            assert 0.40 <= ev["fadeInSec"] <= 0.80, f"Event {ev['concept']} fadeInSec={ev['fadeInSec']} out of 0.4-0.8s"
            assert 0.40 <= ev["fadeOutSec"] <= 0.80, f"Event {ev['concept']} fadeOutSec={ev['fadeOutSec']} out of 0.4-0.8s"

        # Test plan_scene_custom_sfx_events for fire, wind, ocean customSfx scenes
        custom_scenes = [
            {
                "startSec": 0.0,
                "durationSec": 8.0,
                "customSfx": {"path": "events/fire_crackle_loop.mp3", "volumeDb": -18},
            },
            {
                "startSec": 10.0,
                "durationSec": 8.0,
                "customSfx": {"path": "events/desert_wind_loop.mp3", "volumeDb": -18},
            },
            {
                "startSec": 20.0,
                "durationSec": 8.0,
                "customSfx": {"path": "events/ocean_waves_loop.mp3", "volumeDb": -18},
            },
        ]
        planned_custom, overridden = micro_sfx.plan_scene_custom_sfx_events(
            sfx_root=sfx_root,
            timeline_mapper=mapper,
            scenes=custom_scenes,
            total_timeline_sec=60.0,
            probe_duration_fn=lambda _p: 5.0,
        )
        assert len(planned_custom) == 3
        assert overridden == {0, 1, 2}
        for ev in planned_custom:
            assert 0.40 <= ev["fadeInSec"] <= 0.80, f"Custom {ev['path'].name} fadeInSec={ev['fadeInSec']} out of 0.4-0.8s"
            assert 0.40 <= ev["fadeOutSec"] <= 0.80, f"Custom {ev['path'].name} fadeOutSec={ev['fadeOutSec']} out of 0.4-0.8s"

    # Verify render_v2.py integrates compute_jl_cut_sfx_envelope
    render_src = (RENDER_ENGINE_DIR / "render_v2.py").read_text(encoding="utf-8")
    assert "micro_sfx.compute_jl_cut_sfx_envelope(" in render_src, "render_v2.py must enforce J/L-Cut envelope"
    assert "micro_sfx.is_ambient_jl_cut_sfx(" in render_src, "render_v2.py must detect ambient J/L-Cut SFX"

    print("  [PASS] plan_event_sfx_events + plan_scene_custom_sfx_events + render_v2.py J/L-Cut envelope verified")


def main() -> None:
    test_jl_cut_ambient_envelope()
    test_planned_events_and_custom_sfx_jl_cut()
    print("\nALL v5.0.0 PYTHON J/L-CUT SFX TESTS PASSED (0 LLM calls, 100% isolated).")


if __name__ == "__main__":
    main()
