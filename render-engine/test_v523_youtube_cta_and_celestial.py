#!/usr/bin/env python3
"""
Belgesel Stüdyosu v5.2.3 — Isolated Zero-API Python Verification Suite

Tests strictly inside tempfile.TemporaryDirectory() without modifying
`projects/`, `media-library/`, or `sfx-library/`:
  1) Module 1: `atmosphere_fx.resolve_scene_atmosphere_fx_profiles` rejects `effectsConfidence: 'low'|'medium'`
  2) Module 4: `render_v2.resolve_youtube_cta_overlay_coords` keeps all 9 anchors & custom X/Y inside >=48px safe margins
  3) Module 4: `render_v2.plan_youtube_cta_overlays` schedules explicit 6-variant `cta_placements` with TimelineOffsetMapper
     and preserves 100% legacy auto-CTA behavior when `cta_placements` is empty/None
  4) Module 3: `sfx-library/generate_celestial_sfx.py` generates a valid stereo MP3 into a temp directory when FFmpeg is installed
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
RENDER_ENGINE_DIR = REPO_ROOT / "render-engine"
MOTION_ENGINE_DIR = REPO_ROOT / "motion-engine"
SFX_LIB_DIR = REPO_ROOT / "sfx-library"

for _p in (str(RENDER_ENGINE_DIR), str(MOTION_ENGINE_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import atmosphere_fx  # noqa: E402
import render_v2  # noqa: E402
import render_cta_overlays  # noqa: E402


class TestV523YoutubeCtaAndCelestial(unittest.TestCase):
    def test_module1_effects_confidence_shield(self) -> None:
        scene_low = {
            "cleanTitle": "Fırtınalı Dönem",
            "plannedVisualFx": ["rain", "lightning"],
            "effectsConfidence": "low",
        }
        scene_med = {
            "cleanTitle": "Bulutlu Tarih",
            "plannedVisualFx": ["smoke"],
            "effectsConfidence": "medium",
        }
        scene_high = {
            "cleanTitle": "Şiddetli Sağanak",
            "plannedVisualFx": ["rain", "lightning"],
            "effectsConfidence": "high",
        }

        self.assertEqual(
            atmosphere_fx.resolve_scene_atmosphere_fx_profiles(scene_low, "subtle"),
            [],
        )
        self.assertEqual(
            atmosphere_fx.resolve_scene_atmosphere_fx_profiles(scene_med, "subtle"),
            [],
        )
        self.assertEqual(
            atmosphere_fx.resolve_scene_atmosphere_fx_profiles(scene_high, "subtle"),
            ["rain", "lightning"],
        )

    def test_module4_resolve_youtube_cta_overlay_coords_safe_margins(self) -> None:
        frame_w, frame_h = 1920, 1080
        box_w, box_h = 540, 120
        margin = 48

        for anchor in (
            "top_left",
            "top_center",
            "top_right",
            "middle_left",
            "center",
            "middle_right",
            "bottom_left",
            "bottom_center",
            "bottom_right",
        ):
            x, y = render_v2.resolve_youtube_cta_overlay_coords(
                anchor=anchor,
                frame_w=frame_w,
                frame_h=frame_h,
                box_w=box_w,
                box_h=box_h,
                margin=margin,
            )
            self.assertGreaterEqual(x, margin, f"{anchor} x={x} breached left safe margin")
            self.assertLessEqual(x + box_w, frame_w - margin, f"{anchor} x+w breached right safe margin")
            self.assertGreaterEqual(y, margin, f"{anchor} y={y} breached top safe margin")
            self.assertLessEqual(y + box_h, frame_h - margin, f"{anchor} y+h breached bottom safe margin")

        # Extreme custom coordinates must clamp safely inside >= 48px margins
        for cx, cy in ((0.0, 0.0), (100.0, 100.0), (50.0, 50.0), (8.0, 92.0)):
            x, y = render_v2.resolve_youtube_cta_overlay_coords(
                anchor="custom",
                custom_x_pct=cx,
                custom_y_pct=cy,
                frame_w=frame_w,
                frame_h=frame_h,
                box_w=box_w,
                box_h=box_h,
                margin=margin,
            )
            self.assertGreaterEqual(x, margin)
            self.assertLessEqual(x + box_w, frame_w - margin)
            self.assertGreaterEqual(y, margin)
            self.assertLessEqual(y + box_h, frame_h - margin)

    def test_module4_plan_youtube_cta_custom_and_legacy_fallback(self) -> None:
        mapper = render_v2.TimelineOffsetMapper(
            intro_sec=10.0,
            intro_placement="start",
            hook_end_orig_sec=0.0,
        )

        all_6_placements = [
            {"id": "p1", "variantId": "subscribe_bell", "startSec": 60, "durationSec": 6, "anchor": "bottom_right"},
            {"id": "p2", "variantId": "like_support", "startSec": 180, "durationSec": 5, "anchor": "bottom_left", "playClickSfx": False},
            {"id": "p3", "variantId": "comment_question", "startSec": 360, "durationSec": 7, "anchor": "bottom_center", "customTitle": "Sizce bu gizem nedir?"},
            {"id": "p4", "variantId": "triple_engage", "startSec": 600, "durationSec": 6, "anchor": "top_center"},
            {"id": "p5", "variantId": "archive_series", "startSec": 900, "durationSec": 6, "anchor": "top_right"},
            {"id": "p6", "variantId": "minimal_badge", "startSec": 1200, "durationSec": 5, "anchor": "custom", "customXPercent": 85, "customYPercent": 15, "scale": 1.1},
        ]

        planned = render_v2.plan_youtube_cta_overlays(
            narration_dur_sec=1500.0,
            intro_sec=10.0,
            enabled=True,
            timeline_mapper=mapper,
            cta_placements=all_6_placements,
        )
        self.assertEqual(len(planned), 6)
        self.assertEqual(
            [p["variant"] for p in planned],
            [
                "subscribe_bell",
                "like_support",
                "comment_question",
                "triple_engage",
                "archive_series",
                "minimal_badge",
            ],
        )
        # Global time must include intro_sec=10.0 offset
        self.assertAlmostEqual(planned[0]["globalStartSec"], 70.0, places=2)
        self.assertAlmostEqual(planned[5]["globalStartSec"], 1210.0, places=2)
        self.assertEqual(planned[1]["playClickSfx"], False)
        self.assertEqual(planned[2]["customTitle"], "Sizce bu gizem nedir?")
        self.assertTrue(all(p["isCustomPlacement"] for p in planned))

        # Cache key helper must produce stable 16-char hex keys
        key_a = render_cta_overlays.compute_custom_cta_cache_key(
            plan=planned[2],
            channel_name="Sümer Kronikleri",
        )
        key_b = render_cta_overlays.compute_custom_cta_cache_key(
            plan=planned[2],
            channel_name="Sümer Kronikleri",
        )
        self.assertEqual(len(key_a), 16)
        self.assertEqual(key_a, key_b)

        # Legacy fallback when cta_placements is None/empty and enabled=True
        legacy = render_v2.plan_youtube_cta_overlays(
            narration_dur_sec=900.0,
            intro_sec=10.0,
            enabled=True,
            timeline_mapper=mapper,
            cta_placements=None,
        )
        self.assertGreaterEqual(len(legacy), 3)
        self.assertTrue(all(not p.get("isCustomPlacement") for p in legacy))

    def test_module3_generate_celestial_sfx_in_temp_dir(self) -> None:
        script_path = SFX_LIB_DIR / "generate_celestial_sfx.py"
        self.assertTrue(script_path.is_file(), "generate_celestial_sfx.py must exist")
        self.assertTrue((SFX_LIB_DIR / "celestial_voice" / ".gitkeep").is_file())

        ffmpeg_bin = shutil.which("ffmpeg")
        ffprobe_bin = shutil.which("ffprobe")
        if not ffmpeg_bin:
            self.skipTest("FFmpeg not installed in environment; skipping audio synthesis check.")

        with tempfile.TemporaryDirectory(prefix="belgesel_v523_celestial_") as tmp_dir:
            out_mp3 = Path(tmp_dir) / "celestial_sky_echo.mp3"
            res = subprocess.run(
                [sys.executable, str(script_path), "--output", str(out_mp3), "--duration", "8.5"],
                capture_output=True,
                text=True,
                timeout=60,
            )
            self.assertEqual(res.returncode, 0, f"Generator failed: {res.stderr}")
            self.assertTrue(out_mp3.is_file(), "Expected generated MP3 in temp directory")
            self.assertGreater(out_mp3.stat().st_size, 20_000, "Generated MP3 is unexpectedly small")

            if ffprobe_bin:
                probe = subprocess.run(
                    [
                        ffprobe_bin,
                        "-v", "error",
                        "-select_streams", "a:0",
                        "-show_entries", "stream=codec_type,channels,sample_rate",
                        "-of", "default=noprint_wrappers=1",
                        str(out_mp3),
                    ],
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                self.assertEqual(probe.returncode, 0, f"ffprobe failed: {probe.stderr}")
                self.assertIn("codec_type=audio", probe.stdout)
                self.assertIn("channels=2", probe.stdout)


if __name__ == "__main__":
    unittest.main()
