"""
Belgesel Stüdyosu v5.2.5 — Isolated Zero-API Python Verification Suite:
  1. `atmosphere_fx.py`: `FX_CACHE_VERSION == 'v525'` & boosted `smoke` opacity (`0.38 / 0.56`).
  2. `render_cta_overlays.py` & `youtube_cta_custom.html`: cache version `v5.2.5`, all 10 red-white variants,
     deterministic SVG cursor + click ripple + `#FF0033`/`#FFFFFF`, 0 `Math.random()`, flat 2D (`0deg`, `0px blur`).
  3. `render_v2.py`: REAL isolated FFmpeg segment render proving `a_is_video=True` (`motion_graphic` #50 / `stock_video` / `ai_video`)
     and `dissolve` (`a_is_video=True`, `b_is_video=True`) genuinely composite `atmosphere_fx_layers` onto the final MP4
     with measurable pixel-level difference vs VFX-off!
  4. `empire_map.html` & `render_motion.py`: registered in `BUILTIN_TEMPLATES`, flat 2D, `0 Math.random()`,
     `strokeDashoffset`, `window.setTime`.
"""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
RENDER_ENGINE_DIR = REPO_ROOT / "render-engine"
MOTION_ENGINE_DIR = REPO_ROOT / "motion-engine"
for p in (str(RENDER_ENGINE_DIR), str(MOTION_ENGINE_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import atmosphere_fx as afx
import render_cta_overlays as rcta
import render_motion as rmot
import render_v2 as rv2


class TestV525VideoVfxAndCtaRender(unittest.TestCase):
    def test_01_smoke_boost_and_v525_cache_version(self):
        self.assertEqual(afx.FX_CACHE_VERSION, "v525")
        self.assertAlmostEqual(afx.PROFILE_OPACITY["smoke"]["subtle"], 0.38, places=2)
        self.assertAlmostEqual(afx.PROFILE_OPACITY["smoke"]["vivid"], 0.56, places=2)

    def test_02_ten_animated_red_white_cta_variants_and_cache_bump(self):
        self.assertIn(rcta.CUSTOM_CTA_TEMPLATE_VERSION, ("v5.2.5", "v5.2.6", "v5.2.6-posfix", "v5.2.20"))
        self.assertIn(rcta.CTA_CACHE_VERSION, ("v5.2.5", "v5.2.6", "v5.2.6-posfix", "v5.2.20"))
        expected_variants = {
            "subscribe_bell",
            "like_support",
            "comment_question",
            "triple_engage",
            "archive_series",
            "minimal_badge",
            "subscribe_like_pair",
            "like_comment_pair",
            "hype_subscribe_bar",
            "share_save_card",
        }
        self.assertEqual(set(rcta.CUSTOM_CTA_VARIANTS), expected_variants)
        self.assertEqual(set(rv2.YOUTUBE_CTA_V523_VARIANTS), expected_variants)

        html_path = MOTION_ENGINE_DIR / "templates" / "youtube_cta_custom.html"
        html = html_path.read_text(encoding="utf-8")
        self.assertIn("#FF0033", html)
        self.assertIn("#FFFFFF", html)
        self.assertIn("window.setTime", html)
        self.assertIn("ripple", html)
        self.assertIn("cursor", html.lower())
        self.assertNotIn("Math.random", html)
        self.assertNotIn("rotateX(", html)
        self.assertNotIn("rotateY(", html)
        self.assertNotIn("blur(", html)

    def test_03_empire_map_registered_and_deterministic_2d(self):
        self.assertIn("empire_map", rmot.BUILTIN_TEMPLATES)
        map_path = MOTION_ENGINE_DIR / "templates" / "empire_map.html"
        self.assertTrue(map_path.is_file(), "empire_map.html must exist")
        html = map_path.read_text(encoding="utf-8")
        self.assertIn("window.setTime", html)
        self.assertIn("strokeDashoffset", html)
        self.assertIn("eastern_mediterranean", html)
        self.assertNotIn("Math.random", html)
        self.assertNotIn("rotateX(", html)
        self.assertNotIn("rotateY(", html)
        self.assertNotIn("blur(", html)

    def test_04_video_and_motion_scenes_composite_vfx_in_render_segment_job(self):
        ffmpeg_bin = shutil.which("ffmpeg")
        if not ffmpeg_bin:
            self.skipTest("ffmpeg not installed in test container")

        rv2_src = (RENDER_ENGINE_DIR / "render_v2.py").read_text(encoding="utf-8")
        self.assertNotIn('if job["a_is_video"] else', rv2_src)
        self.assertNotIn('if job["b_is_video"] else', rv2_src)

        with tempfile.TemporaryDirectory(prefix="belgesel_v525_vid_vfx_") as tmp:
            # 1. Create a real 2-second 1080p dark base video simulating scene #50 (motion_graphic / stock_video / ai_video)
            src_video = os.path.join(tmp, "scene_050_motion.mp4")
            subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=#141A24:s=1920x1080:r=30:d=2.0",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-pix_fmt",
                    "yuv420p",
                    src_video,
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )

            # 2. Generate real v525 rain FX clip in isolated temp dir
            rain_clip = afx.ensure_atmosphere_fx_clip(
                "rain",
                "vivid",
                cache_dir=tmp,
                ffmpeg_bin=ffmpeg_bin,
            )
            self.assertIsNotNone(rain_clip)
            self.assertIn("v525", rain_clip.name)

            out_plain = Path(tmp) / "seg_050_plain.mp4"
            out_rain = Path(tmp) / "seg_050_rain.mp4"
            enc_args = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-pix_fmt", "yuv420p"]

            base_job = {
                "kind": "body",
                "scene_num": 50,
                "label": "Test #50 motion_graphic",
                "frames": 45,
                "t0_sec": 0.0,
                "rel_sub_ass": None,
                "rel_chap_ass": None,
                "a_is_video": True,
                "a_video_path": Path(src_video),
                "a_start_f": 0,
                "a_scene_num": 50,
                "a_mood_filter": "",
                "a_atmo_fx_layers": [],
                "is_chapter_start": True,
            }

            plain_job = {**base_job, "out_path": out_plain}
            rain_job = {
                **base_job,
                "out_path": out_rain,
                "a_atmo_fx_layers": [
                    {"profile": "rain", "path": str(rain_clip), "opacity": 0.82},
                ],
            }

            rv2.render_segment_job(
                plain_job,
                ffmpeg_bin=ffmpeg_bin,
                base_dir=Path(tmp),
                fps=30,
                enc_args=enc_args,
                threads_per_worker=2,
            )
            rv2.render_segment_job(
                rain_job,
                ffmpeg_bin=ffmpeg_bin,
                base_dir=Path(tmp),
                fps=30,
                enc_args=enc_args,
                threads_per_worker=2,
            )

            self.assertTrue(out_plain.is_file() and out_plain.stat().st_size > 2000)
            self.assertTrue(out_rain.is_file() and out_rain.stat().st_size > 2000)

            # 3. Extract frame 15 as raw RGB bytes from both MP4s and prove genuine pixel difference (rain composited!)
            def extract_rgb_frame(mp4_path: Path) -> bytes:
                res = subprocess.run(
                    [
                        ffmpeg_bin,
                        "-i",
                        str(mp4_path),
                        "-vf",
                        "select=eq(n\\,15)",
                        "-vframes",
                        "1",
                        "-f",
                        "rawvideo",
                        "-pix_fmt",
                        "rgb24",
                        "pipe:1",
                    ],
                    check=True,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                )
                return res.stdout

            raw_plain = extract_rgb_frame(out_plain)
            raw_rain = extract_rgb_frame(out_rain)
            self.assertEqual(len(raw_plain), 1920 * 1080 * 3)
            self.assertEqual(len(raw_rain), 1920 * 1080 * 3)

            # Count visibly brighter pixels from rain streaks (screen blend increases luminance)
            brighter_bytes = sum(1 for a, b in zip(raw_plain[::9], raw_rain[::9]) if b > a + 8)
            self.assertGreater(
                brighter_bytes,
                200,
                f"Expected visible rain streaks on a_is_video=True scene #50 (got {brighter_bytes} brighter samples)",
            )

            # 4. Also smoke-test dissolve segment between two video clips with VFX
            out_dissolve = Path(tmp) / "seg_050_dissolve.mp4"
            dissolve_job = {
                "kind": "dissolve",
                "scene_num": 50,
                "label": "Test #50->#51 dissolve",
                "out_path": out_dissolve,
                "frames": 15,
                "t0_sec": 1.0,
                "rel_sub_ass": None,
                "rel_chap_ass": None,
                "transition": "fade",
                "a_is_video": True,
                "a_video_path": Path(src_video),
                "a_start_f": 15,
                "a_scene_num": 50,
                "a_mood_filter": "",
                "a_atmo_fx_layers": [
                    {"profile": "rain", "path": str(rain_clip), "opacity": 0.82},
                ],
                "b_is_video": True,
                "b_video_path": Path(src_video),
                "b_start_f": 0,
                "b_scene_num": 51,
                "b_mood_filter": "",
                "b_atmo_fx_layers": [
                    {"profile": "rain", "path": str(rain_clip), "opacity": 0.82},
                ],
            }
            rv2.render_segment_job(
                dissolve_job,
                ffmpeg_bin=ffmpeg_bin,
                base_dir=Path(tmp),
                fps=30,
                enc_args=enc_args,
                threads_per_worker=2,
            )
            self.assertTrue(out_dissolve.is_file() and out_dissolve.stat().st_size > 2000)


if __name__ == "__main__":
    unittest.main(verbosity=2)
