#!/usr/bin/env python3
"""
Belgesel Stüdyosu v4.9.9 — İzole 0-LLM Python & Canlı FFmpeg Color Grading Test Paketi.

Kapsam:
  1. 6 broadcast-kalibresi proje teması (`neutral`, `warm_amber`, `cinema_teal_amber`,
     `editorial_matte`, `nordic_slate`, `cinematic_dim`) — proje düzeyinde `dark_ominous` kaldırıldı.
  2. Geriye dönük uyumluluk: eski `dark_ominous` -> `cinematic_dim`, `bright_archive` -> `warm_amber`.
  3. Sahne bazlı `lightingMood` (`sepia_memory`, `tragic_dim`, `divine_glow`, `dark_ominous`, `auto`).
  4. `custom_html`, `motion_graphic`, `brand_intro`, `brand_outro` kesin muafiyeti.
  5. Canlı FFmpeg `lavfi` filtergraph doğrulaması (tüm 6 tema + 4 sahne duygu ışığı) ve
     orta tonların boğulmadığının (YAVG) ölçülmesi — yalnızca `tempfile.TemporaryDirectory()` içinde!
"""

from __future__ import annotations

import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

import render_v2  # noqa: E402


class TestV499CinematicColorGrading(unittest.TestCase):
    def test_six_project_presets_and_legacy_normalization(self) -> None:
        self.assertEqual(
            render_v2.VALID_VISUAL_MOOD_PRESETS,
            (
                "neutral",
                "warm_amber",
                "cinema_teal_amber",
                "editorial_matte",
                "nordic_slate",
                "cinematic_dim",
            ),
        )
        self.assertNotIn("dark_ominous", render_v2.VALID_VISUAL_MOOD_PRESETS)
        self.assertEqual(render_v2.resolve_visual_mood_preset("dark_ominous"), "cinematic_dim")
        self.assertEqual(render_v2.resolve_visual_mood_preset("bright_archive"), "warm_amber")
        self.assertEqual(render_v2.resolve_visual_mood_preset("unknown_xyz"), "neutral")
        self.assertIn("sepia_memory", render_v2.VALID_SCENE_LIGHTING_MOODS)
        self.assertIn("dark_ominous", render_v2.VALID_SCENE_LIGHTING_MOODS)

    def test_each_preset_filter_components_and_exemptions(self) -> None:
        photo = {"mediaType": "ai_image", "lightingMood": "none"}

        self.assertEqual(render_v2.build_mood_grade_ffmpeg_filter("neutral", photo), "")

        f_amber = render_v2.build_mood_grade_ffmpeg_filter("warm_amber", photo)
        self.assertIn("eq=", f_amber)
        self.assertIn("colorbalance=", f_amber)
        self.assertIn("vignette=", f_amber)

        f_teal = render_v2.build_mood_grade_ffmpeg_filter("cinema_teal_amber", photo)
        self.assertIn("colorbalance=", f_teal)
        self.assertIn("rs=-0.042", f_teal)

        f_matte = render_v2.build_mood_grade_ffmpeg_filter("editorial_matte", photo)
        self.assertIn("curves=", f_matte)
        self.assertIn("0/0.045", f_matte)

        f_nordic = render_v2.build_mood_grade_ffmpeg_filter("nordic_slate", photo)
        self.assertIn("unsharp=", f_nordic)
        self.assertIn("colorbalance=", f_nordic)

        f_dim = render_v2.build_mood_grade_ffmpeg_filter("cinematic_dim", photo)
        self.assertIn("gamma=1.040", f_dim)
        self.assertIn("vignette=", f_dim)
        # Legacy dark_ominous produces identical filter to cinematic_dim
        self.assertEqual(
            render_v2.build_mood_grade_ffmpeg_filter("dark_ominous", photo),
            f_dim,
        )

        # Scene sepia_memory uses colorchannelmixer + vignette
        f_sepia = render_v2.build_mood_grade_ffmpeg_filter(
            "neutral", {"mediaType": "ai_image", "lightingMood": "sepia_memory"}
        )
        self.assertIn("colorchannelmixer=", f_sepia)
        self.assertIn("vignette=", f_sepia)

        # Auto classifier detects sepia_memory
        self.assertEqual(
            render_v2.classify_auto_scene_lighting_mood(
                {
                    "mediaType": "ai_image",
                    "title": "Geçmişe Dönüş",
                    "narration": "Yıllar önceki eski anı zihninde canlandı.",
                    "lightingMood": "auto",
                }
            ),
            "sepia_memory",
        )

        # Strict exemptions
        for exempt_scene in [
            {"mediaType": "custom_html", "lightingMood": "sepia_memory"},
            {"mediaType": "motion_graphic", "lightingMood": "divine_glow", "motionSpec": {"template": "data_chart"}},
            {"mediaType": "stock_video", "fit_strategy": "brand_intro", "lightingMood": "dark_ominous"},
            {"mediaType": "stock_video", "fit_strategy": "brand_outro", "lightingMood": "tragic_dim"},
            {"mediaType": "stock_video", "is_brand": True, "lightingMood": "sepia_memory"},
        ]:
            self.assertEqual(
                render_v2.build_mood_grade_ffmpeg_filter("cinema_teal_amber", exempt_scene),
                "",
                f"Exempt scene must get empty filter: {exempt_scene}",
            )

    def test_live_ffmpeg_lavfi_all_presets_and_midtone_preservation(self) -> None:
        ffmpeg_bin = shutil.which("ffmpeg")
        if not ffmpeg_bin:
            self.skipTest("ffmpeg binary not available")

        cases = [
            ("warm_amber", "none"),
            ("cinema_teal_amber", "none"),
            ("editorial_matte", "none"),
            ("nordic_slate", "none"),
            ("cinematic_dim", "none"),
            ("dark_ominous", "none"),  # legacy fallback -> cinematic_dim
            ("neutral", "sepia_memory"),
            ("neutral", "tragic_dim"),
            ("neutral", "divine_glow"),
            ("neutral", "dark_ominous"),
            ("warm_amber", "sepia_memory"),
        ]
        with tempfile.TemporaryDirectory(prefix="v499_ffmpeg_color_") as tmp:
            out_img = Path(tmp) / "graded.png"
            for preset, lm in cases:
                vf = render_v2.build_mood_grade_ffmpeg_filter(
                    preset, {"mediaType": "ai_image", "lightingMood": lm}
                )
                self.assertTrue(bool(vf), f"Expected non-empty filter for {preset}/{lm}")
                # Run FFmpeg with signalstats appended to verify valid syntax & non-crushed midtones
                cmd = [
                    ffmpeg_bin,
                    "-nostdin",
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=#807870:s=320x180:d=0.04",
                    "-vf",
                    f"{vf},signalstats,metadata=mode=print",
                    "-frames:v",
                    "1",
                    str(out_img),
                ]
                res = subprocess.run(
                    cmd,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    text=True,
                    timeout=20,
                )
                self.assertEqual(
                    res.returncode,
                    0,
                    f"FFmpeg rejected filter ({preset}/{lm}): {vf}\n{res.stderr}",
                )
                # Verify project-level presets (when scene lightingMood='none') never crush midtones (#807870 -> Y~122)
                if lm == "none":
                    m = re.search(r"lavfi\.signalstats\.YAVG=([0-9.]+)", res.stderr)
                    self.assertIsNotNone(m, f"Missing YAVG for {preset}")
                    yavg = float(m.group(1))
                    self.assertGreaterEqual(
                        yavg,
                        102.0,
                        f"Project preset {preset} crushed midtones too dark (YAVG={yavg})",
                    )


if __name__ == "__main__":
    unittest.main(verbosity=2)
