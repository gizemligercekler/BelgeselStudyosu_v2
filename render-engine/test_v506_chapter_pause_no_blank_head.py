#!/usr/bin/env python3
"""
v5.0.6 Isolated 0-LLM Verification Suite:
  1. Synthetic chapter-start MP4 with 2.0s flat dark-brown (#120B09) dead opening head
     followed by 3.0s vivid content (`testsrc2`):
       - `render_v2.detect_video_dead_frame_bounds` catches `first_alive_sec >= 1.8s`.
       - `render_v2.resolve_chapter_pause_alive_head` (is_chapter_start=True, chapter_pause_frames=120)
         locks chapter_pause to `first_alive_sec >= 1.8s` and advances `trim_start` past the dead head
         so neither the pause hold nor the playback transition ever shows blank brown.
       - End-to-end `render_v2.prepare_video_scene` on that clip produces a prepared 1080p MP4
         whose opening frames (0.0s .. chapter_pause) have ZERO dead dark-brown frames!
  2. `motion_themes.retheme_and_sharpen_custom_html` frame-0 background photo visibility shield:
       - Rewrites `#sceneBgImg`, `.bg-photo`, `.bg-img` `opacity: 0` -> `0.88` (CSS & inline style)
         and injects `enforceOpeningBgPhotoVisible`.
       - Leaves `motion-engine/templates/brand_intro.html` (read-only) & `brand_outro.html`
         100% untouched byte-for-byte!
  3. `render_motion.py` frame-0 Playwright capture shield verification:
       - `ENFORCE_SAFE_VIEWPORT_AND_LABEL_SPACING_JS` defines `enforceOpeningBgPhotoVisible`
         with loaded-image (`complete && naturalWidth > 0`) check and `0.88` opacity floor.
       - `is_protected_brand_template` strictly exempts `brand_intro.html` & `brand_outro.html`.

Runs strictly inside `tempfile.TemporaryDirectory()` with ZERO live LLM/API calls
and never touches `projects/`, `media-library/`, or `brand_intro.html`.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
MOTION_DIR = REPO_ROOT / "motion-engine"

for p in (str(SCRIPT_DIR), str(MOTION_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import render_v2  # noqa: E402
import motion_themes  # noqa: E402
import render_motion  # noqa: E402


def _make_synthetic_dead_head_mp4(
    out_path: Path,
    ffmpeg_bin: str,
    dead_sec: float = 2.0,
    alive_sec: float = 3.0,
    color_hex: str = "0x120B09",
) -> Path:
    cmd = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        f"color=c={color_hex}:s=640x360:r=30:d={dead_sec:.2f}",
        "-f",
        "lavfi",
        "-i",
        f"testsrc2=s=640x360:r=30:d={alive_sec:.2f}",
        "-filter_complex",
        "[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]",
        "-map",
        "[v]",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "20",
        str(out_path),
    ]
    res = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"FFmpeg synthetic clip failed: {res.stderr.decode('utf-8', errors='replace')}")
    return out_path


class TestV506ChapterPauseNoBlankHead(unittest.TestCase):
    def setUp(self) -> None:
        self.ffmpeg_bin = shutil.which("ffmpeg") or "ffmpeg"
        self.ffprobe_bin = shutil.which("ffprobe") or "ffprobe"

    def test_01_chapter_pause_alive_head_lock_and_prepare_video_scene(self) -> None:
        """2.0s #120B09 dark-brown dead head -> first_alive_sec >= 1.8s locked & skipped cleanly."""
        with tempfile.TemporaryDirectory(prefix="v506_chpause_") as tmpdir:
            tmp = Path(tmpdir)
            src_mp4 = _make_synthetic_dead_head_mp4(
                tmp / "scene_96_dead_head.mp4",
                self.ffmpeg_bin,
                dead_sec=2.0,
                alive_sec=3.0,
                color_hex="0x120B09",
            )

            # 1) Direct dead-frame bounds detection
            first_alive, last_alive = render_v2.detect_video_dead_frame_bounds(
                src_mp4,
                self.ffmpeg_bin,
                clip_duration_sec=5.0,
            )
            self.assertGreaterEqual(
                first_alive,
                1.8,
                f"Expected first_alive_sec >= 1.8s for 2.0s #120B09 head, got {first_alive}",
            )
            self.assertLessEqual(
                first_alive,
                2.5,
                f"Expected first_alive_sec <= 2.5s for 2.0s head, got {first_alive}",
            )
            self.assertGreaterEqual(last_alive, 4.5)

            # 2) Chapter-start lock helper (`is_chapter_start=True`, `chapter_pause_frames=120`)
            locked = render_v2.resolve_chapter_pause_alive_head(
                src_mp4,
                self.ffmpeg_bin,
                raw_dur=5.0,
                trim_start=0.0,
                eff_in_dur=5.0,
                is_chapter_start=True,
                chapter_pause_frames=120,
            )
            self.assertTrue(locked["locked_alive_head"], f"Expected locked_alive_head=True: {locked}")
            self.assertGreaterEqual(float(locked["first_alive_sec"]), 1.8)
            self.assertGreaterEqual(float(locked["lead_seek_sec"]), 1.8)
            self.assertGreaterEqual(float(locked["trim_start"]), 1.8)
            self.assertGreaterEqual(float(locked["skipped_dead_head_sec"]), 1.8)
            self.assertEqual(float(locked["lead_pick_offset_sec"]), 0.0)
            self.assertGreaterEqual(float(locked["eff_in_dur"]), 2.5)

            # 3) Non-chapter-start clip must NOT trigger chapter-pause head skip
            non_chapter = render_v2.resolve_chapter_pause_alive_head(
                src_mp4,
                self.ffmpeg_bin,
                raw_dur=5.0,
                trim_start=0.0,
                eff_in_dur=5.0,
                is_chapter_start=False,
                chapter_pause_frames=0,
            )
            self.assertFalse(non_chapter["locked_alive_head"])
            self.assertEqual(float(non_chapter["trim_start"]), 0.0)
            self.assertEqual(float(non_chapter["skipped_dead_head_sec"]), 0.0)

            # 4) End-to-end `prepare_video_scene` on chapter-start motion_graphic clip
            prep_out = tmp / "prep_scene_0096.mp4"
            scene_meta = {
                "scene_num": 96,
                "media_type": "motion_graphic",
                "is_video": True,
                "is_chapter_start": True,
                "chapter_pause_frames": 60,  # 2.0s chapter pause hold at 30fps
                "chapter_pause_sec": 2.0,
                "l_frames": 150,  # 5.0s exact target (2.0s pause + 3.0s live playback)
                "video_fit_mode": "trim",
                "prepared_video_path": prep_out,
                "video_clips": [{"path": src_mp4, "trimStartSec": 0.0, "speed": 1.0}],
                "label": "custom_hybrid_scene_96_96.html",
            }
            render_v2.prepare_video_scene(
                scene_meta=scene_meta,
                ffmpeg_bin=self.ffmpeg_bin,
                ffprobe_bin=self.ffprobe_bin,
                fps=30,
                zoom_speed=0.0,
                threads_per_worker=2,
            )
            self.assertTrue(prep_out.is_file() and prep_out.stat().st_size > 10_000)

            # Prepared output MUST have 0.0s dead opening head (live frame immediately at t=0.0!)
            prep_first_alive, _ = render_v2.detect_video_dead_frame_bounds(
                prep_out,
                self.ffmpeg_bin,
                clip_duration_sec=5.0,
            )
            self.assertEqual(
                prep_first_alive,
                0.0,
                f"Prepared chapter-pause clip must open on live frame (expected 0.0, got {prep_first_alive})",
            )

    def test_02_motion_themes_frame0_bg_photo_shield_and_brand_intro_exemption(self) -> None:
        """retheme_and_sharpen_custom_html lifts #sceneBgImg/.bg-photo/.bg-img opacity:0 -> 0.88 without touching brand_intro."""
        sample_scene_96 = """<!DOCTYPE html>
<html>
<head>
  <style>
    body { background: #120B09; }
    #sceneBgImg { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; }
    .bg-photo { opacity: 0.15; }
    .foreground-title { opacity: 0; }
  </style>
</head>
<body>
  <img id="sceneBgImg" class="bg-img" style="opacity: 0;" src="data:image/png;base64,iVBORw0KGgo=" />
  <div class="foreground-title">Bölüm 5</div>
  <script>
    window.setTime = function(t, d) {
      document.getElementById('sceneBgImg').style.opacity = String(Math.min(1, t / 1.5));
    };
  </script>
</body>
</html>"""

        out = motion_themes.retheme_and_sharpen_custom_html(
            sample_scene_96,
            theme_id="terracotta_sand",
            template_name="custom_hybrid_scene_96_96.html",
        )
        # #sceneBgImg & .bg-photo CSS opacity lifted to 0.88
        self.assertRegex(out, r"#sceneBgImg\s*\{[^}]*opacity:\s*0\.88")
        self.assertRegex(out, r"\.bg-photo\s*\{[^}]*opacity:\s*0\.88")
        # Inline style on #sceneBgImg lifted to 0.88
        self.assertIn('style="opacity: 0.88;"', out)
        # Foreground text reveal opacity: 0 NOT erroneously mutated by bg CSS rule
        self.assertRegex(out, r"\.foreground-title\s*\{[^}]*opacity:\s*0\s*;")
        # Runtime setTime guard installed
        self.assertIn("enforceOpeningBgPhotoVisible", out)
        self.assertIn("data-v506-bg-floor", out)

        # Read-only check: actual brand_intro.html MUST be 100% exempt byte-for-byte!
        brand_intro_path = MOTION_DIR / "templates" / "brand_intro.html"
        self.assertTrue(brand_intro_path.is_file(), "brand_intro.html must exist")
        brand_intro_raw = brand_intro_path.read_text(encoding="utf-8")
        brand_intro_after = motion_themes.retheme_and_sharpen_custom_html(
            brand_intro_raw,
            theme_id="terracotta_sand",
            template_name="brand_intro.html",
        )
        self.assertEqual(
            brand_intro_after,
            brand_intro_raw,
            "brand_intro.html MUST remain 100% untouched byte-for-byte!",
        )

        # brand_outro.html must also remain 100% exempt
        fake_outro = "<html><head><title>Brand Outro</title><style>#sceneBgImg{opacity:0;}</style></head><body><img id='brandLogo'/></body></html>"
        self.assertEqual(
            motion_themes.retheme_and_sharpen_custom_html(
                fake_outro,
                theme_id="terracotta_sand",
                template_name="brand_outro.html",
            ),
            fake_outro,
            "brand_outro.html MUST remain 100% untouched!",
        )

    def test_03_render_motion_frame0_playwright_shield_and_brand_exemption(self) -> None:
        """render_motion.py Playwright shield covers loaded #sceneBgImg/bgImg/.bg-photo/full-bleed at t=0 and exempts brand templates."""
        js = render_motion.ENFORCE_SAFE_VIEWPORT_AND_LABEL_SPACING_JS
        self.assertIn("enforceOpeningBgPhotoVisible", js)
        self.assertIn("naturalWidth > 0", js)
        self.assertIn("sceneBgImg", js)
        self.assertIn("bg-photo", js)
        self.assertIn("0.88", js)
        self.assertIn("0.75", js)
        self.assertIn("forcedOpeningBg", js)

        # Protected brand templates strictly exempted
        self.assertTrue(render_motion.is_protected_brand_template(template_name="brand_intro.html"))
        self.assertTrue(render_motion.is_protected_brand_template(template_name="brand_outro.html"))
        self.assertFalse(render_motion.is_protected_brand_template(template_name="custom_hybrid_scene_96_96.html"))
        self.assertFalse(render_motion.is_protected_brand_template(template_name="parallax_stage.html"))


if __name__ == "__main__":
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(TestV506ChapterPauseNoBlankHead)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
