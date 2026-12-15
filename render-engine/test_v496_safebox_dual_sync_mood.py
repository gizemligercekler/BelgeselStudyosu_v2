#!/usr/bin/env python3
"""
Belgesel Studyosu v4.9.6 — Isolated 0-LLM Python Verification Suite

Covers:
  1. 4-Edge Broadcast Safe-Box + 3D Tilt/Scale Cap in motion_themes.py
     + DOM Viewport & Label Collision Shield (enforceSafeViewportAndLabelSpacing) in render_motion.py
     + custom_html / motion_graphic Extra-Zoom Lock in render_v2.py
     + brand_intro.html protection check
  2. Dual Subtitles (Selective SRT + Kinetic ASS simultaneously active, overlap-only suppression)
     + Kinetic Sync Precision (<= 0.08s) across brand_intro (start & after_hook),
       chapter_pause, and snap_chapter_cut_to_silence_valley
     + Idempotency Guard (no double-shift) & Boundary-Straddling Capsule Split
  3. Project Visual Mood Preset & Scene Lighting Mood (neutral, cinematic_dim, dark_ominous,
     bright_archive, tragic_dim, divine_glow, auto) FFmpeg filter-graph generation
     + strict exemption of custom_html / motion_graphic / brand_intro
     + real ffmpeg lavfi filtergraph validation (if ffmpeg binary is available)
  4. Offline Director Guide HTML Integrity (0 CDN, >= 9 inline <svg>, v4.8.2, (00:23), v4.9.6)

Strictly runs inside tempfile.TemporaryDirectory() with guaranteed cleanup and 0 live LLM calls.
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

ROOT_DIR = Path(__file__).resolve().parent.parent
RENDER_DIR = ROOT_DIR / "render-engine"
MOTION_DIR = ROOT_DIR / "motion-engine"
GUIDE_HTML = ROOT_DIR / "docs" / "BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html"

if str(RENDER_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_DIR))
if str(MOTION_DIR) not in sys.path:
    sys.path.insert(0, str(MOTION_DIR))

import motion_themes  # noqa: E402
import render_motion  # noqa: E402
import render_v2  # noqa: E402


def _parse_ass_time_sec(ts: str) -> float:
    parts = ts.strip().split(":")
    h = int(parts[0])
    m = int(parts[1])
    s = float(parts[2])
    return h * 3600.0 + m * 60.0 + s


def _extract_ass_dialogues(ass_text: str) -> list[tuple[float, float, str]]:
    out: list[tuple[float, float, str]] = []
    for line in ass_text.splitlines():
        if not line.startswith("Dialogue:"):
            continue
        fields = line.split(",", 9)
        if len(fields) < 10:
            continue
        out.append((_parse_ass_time_sec(fields[1]), _parse_ass_time_sec(fields[2]), fields[9]))
    return out


class TestV496SafeBoxAndZoomLock(unittest.TestCase):
    def test_4_edge_safebox_and_3d_tilt_scale_cap_in_retheme(self) -> None:
        sample_html = """<!DOCTYPE html>
<html>
<head>
<style>
  body { background: #0b121c; margin: 0; }
  .hero-header { position: absolute; top: 8px; transform: rotateX(22deg) rotateY(-18deg) scale(1.24); }
  .timeline-scale { display: flex; }
</style>
</head>
<body>
  <div class="hero-header"><h1>TARIHSEL BAGLAM</h1></div>
  <div class="timeline-scale"><span>M.O. 1600</span><span>M.O. 1400 · YAM</span><span>M.O. 1200</span></div>
</body>
</html>"""
        out = motion_themes.retheme_and_sharpen_custom_html(sample_html, "terracotta_sand")
        self.assertIn('id="cinema-theme-override"', out)
        # 4-edge safe-box rules must be present (top/bottom >= 52px, left/right >= 64px)
        self.assertIn("52px", out)
        self.assertIn("64px", out)
        # Excessive 3D tilt/scale in foreground style must be clamped
        self.assertNotIn("rotateX(22deg)", out)
        self.assertNotIn("rotateY(-18deg)", out)
        self.assertNotIn("scale(1.24)", out)
        # Clamped values should be within safe bounds
        rx_m = re.search(r"rotateX\(([+-]?\d+(?:\.\d+)?)deg\)", out)
        ry_m = re.search(r"rotateY\(([+-]?\d+(?:\.\d+)?)deg\)", out)
        sc_m = re.search(r"\.hero-header[^}]*scale\(([+-]?\d+(?:\.\d+)?)\)", out)
        self.assertIsNotNone(rx_m)
        self.assertIsNotNone(ry_m)
        self.assertIsNotNone(sc_m)
        self.assertLessEqual(abs(float(rx_m.group(1))), 8.0)
        self.assertLessEqual(abs(float(ry_m.group(1))), 8.0)
        self.assertLessEqual(float(sc_m.group(1)), 1.045)

    def test_brand_intro_html_is_protected_from_retheme(self) -> None:
        brand_path = MOTION_DIR / "templates" / "brand_intro.html"
        self.assertTrue(brand_path.exists())
        raw = brand_path.read_text(encoding="utf-8")
        # Retheme must skip brand templates if called with brand_intro marker
        out = motion_themes.retheme_and_sharpen_custom_html(raw, "royal_copper")
        self.assertEqual(out, raw)

    def test_runtime_dom_safe_viewport_and_label_collision_shield_present(self) -> None:
        js_code = getattr(render_motion, "ENFORCE_SAFE_VIEWPORT_AND_LABEL_SPACING_JS", "")
        self.assertIsInstance(js_code, str)
        self.assertIn("enforceSafeViewportAndLabelSpacing", js_code)
        self.assertIn("getBoundingClientRect", js_code)
        # Must check 4-edge safe viewport bounds (36..1884, 32..1048)
        self.assertIn("36", js_code)
        self.assertIn("1884", js_code)
        self.assertIn("32", js_code)
        self.assertIn("1048", js_code)
        # Must check horizontal label collision with >= 6px gap
        self.assertIn("MIN_SIBLING_GAP = 6", js_code)
        # Must skip brand intro/outro templates
        src = (MOTION_DIR / "render_motion.py").read_text(encoding="utf-8")
        self.assertIn("enforceSafeViewportAndLabelSpacing", src)

    def test_custom_html_and_motion_graphic_extra_zoom_lock(self) -> None:
        custom_scene = {
            "orderNumber": 12,
            "mediaType": "custom_html",
            "cameraMotion": "zoom_breathe",
            "filename": "media/motion_12.mp4",
            "motionSpec": {"template": "custom_html", "renderedPath": "media/motion_12.mp4"},
        }
        motion_scene = {
            "orderNumber": 13,
            "mediaType": "motion_graphic",
            "cameraMotion": "orbit_drift",
            "filename": "media/motion_13.mp4",
            "motionSpec": {"template": "timeline_bar", "renderedPath": "media/motion_13.mp4"},
        }
        photo_scene = {
            "orderNumber": 14,
            "mediaType": "ai_image",
            "cameraMotion": "zoom_breathe",
            "filename": "media/scene_14.jpg",
        }

        self.assertTrue(render_v2.is_motion_or_custom_html_scene(custom_scene))
        self.assertTrue(render_v2.is_motion_or_custom_html_scene(motion_scene))
        self.assertFalse(render_v2.is_motion_or_custom_html_scene(photo_scene))

        # resolve_camera_motion must lock motion/custom_html to static_hold
        self.assertEqual(render_v2.resolve_camera_motion(custom_scene), "static_hold")
        self.assertEqual(render_v2.resolve_camera_motion(motion_scene), "static_hold")
        self.assertEqual(render_v2.resolve_camera_motion(photo_scene), "zoom_breathe")

        # assign_photo_camera_motions must preserve static_hold for custom_html/motion_graphic
        summary = render_v2.assign_photo_camera_motions(
            [custom_scene, motion_scene, photo_scene], [10.0, 10.0, 10.0]
        )
        self.assertEqual(custom_scene.get("camera_motion"), "static_hold")
        self.assertEqual(motion_scene.get("camera_motion"), "static_hold")
        self.assertEqual(summary.get("photo_total"), 1)

        # compute_camera_endpoints for static_hold must stay locked at ((1.0, 0.5, 0.5), (1.0, 0.5, 0.5))
        p0, p1 = render_v2.compute_camera_endpoints("static_hold", 10.0, zoom_speed=0.015)
        self.assertEqual(p0, (1.0, 0.5, 0.5))
        self.assertEqual(p1, (1.0, 0.5, 0.5))


class TestV496DualSubtitlesAndKineticSync(unittest.TestCase):
    def test_dual_subtitles_overlap_suppression_preserves_non_overlapping_kinetic(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v496_dual_sub_") as tmp:
            tmp_p = Path(tmp)
            kin_path = tmp_p / "kinetic_subtitles.ass"
            ass_content = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: KineticWord,Montserrat,54,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,2,1,2,40,40,80,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 1,0:00:05.00,0:00:08.00,KineticWord,,0,0,0,,BAAL FIRTINA TANRISI
Dialogue: 1,0:00:18.00,0:00:21.50,KineticWord,,0,0,0,,UGARIT TABLETLERI
Dialogue: 1,0:00:40.00,0:00:43.00,KineticWord,,0,0,0,,GEC TUNC CAGI
"""
            kin_path.write_text(ass_content, encoding="utf-8")

            # Selective subtitle only overlaps the middle kinetic cue (17.5..22.0s)
            selective_intervals = [(17.5, 22.0)]
            filtered_text, kept_count, suppressed_count = render_v2.suppress_overlapping_kinetic_ass_events(
                ass_content, selective_intervals, pad_sec=0.18
            )
            self.assertEqual(suppressed_count, 1)
            self.assertEqual(kept_count, 2)
            kin_path.write_text(filtered_text, encoding="utf-8")

            remaining = _extract_ass_dialogues(kin_path.read_text(encoding="utf-8"))
            self.assertEqual(len(remaining), 2)
            texts = [t for _, _, t in remaining]
            self.assertIn("BAAL FIRTINA TANRISI", texts)
            self.assertIn("GEC TUNC CAGI", texts)
            self.assertNotIn("UGARIT TABLETLERI", texts)

    def test_kinetic_sync_within_80ms_after_intro_chapter_pause_and_silence_snap(self) -> None:
        """
        Verifies Single Source of Truth TimelineOffsetMapper + shift_ass_timestamps:
        - brand_intro inserted at after_hook (hook_end = 15.00s, intro_dur = 5.40s)
        - chapter_pause inserted at snapped silence boundary (42.35s, pause_dur = 2.40s)
        - Deepgram word-timed kinetic capsules before intro, after intro, straddling chapter cut,
          and after chapter pause all map within <= 0.08s of ground-truth final video timeline.
        - Re-running shift_ass_timestamps is idempotent (0 double-shift).
        """
        with tempfile.TemporaryDirectory(prefix="v496_kin_sync_") as tmp:
            tmp_p = Path(tmp)
            kin_path = tmp_p / "kinetic_subtitles.ass"

            # Simulated Deepgram word-accurate cues in raw narration time:
            # Cue 1 (Cold Open hook): 6.12 -> 8.44s  (expected shift = 0.00s)
            # Cue 2 (After Hook Intro): 20.50 -> 23.10s (expected shift = +5.40s -> 25.90 -> 28.50s)
            # Cue 3 (Straddling chapter cut @ 42.35s): 41.20 -> 43.80s
            #        -> should split into [41.20+5.40 .. 42.35+5.40] and [42.35+7.80 .. 43.80+7.80]
            # Cue 4 (Chapter 2): 58.60 -> 61.25s (expected shift = +5.40 + 2.40 = +7.80s -> 66.40 -> 69.05s)
            ass_content = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: KineticWord,Montserrat,54,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,2,1,2,40,40,80,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 1,0:00:06.12,0:00:08.44,KineticWord,,0,0,0,,COLD OPEN HOOK
Dialogue: 1,0:00:20.50,0:00:23.10,KineticWord,,0,0,0,,BOLUM BIR VURGU
Dialogue: 1,0:00:41.20,0:00:43.80,KineticWord,,0,0,0,,SINIR ASAN KAPSUL
Dialogue: 1,0:00:58.60,0:01:01.25,KineticWord,,0,0,0,,BOLUM IKI VURGU
"""
            kin_path.write_text(ass_content, encoding="utf-8")

            # Build mapper matching render_v2 post-snap insertions:
            # 1) After-hook brand intro @ 15.00s (+5.40s)
            # 2) Snapped chapter pause @ 42.35s (+2.40s)
            mapper = render_v2.TimelineOffsetMapper(
                intro_sec=5.40,
                intro_placement="after_hook",
                hook_end_orig_sec=15.00,
                chapter_pause_events=[
                    {"orig_start_sec": 42.35, "pause_sec": 2.40, "scene_index": 5, "chapter_title": "Bölüm 2"},
                ],
            )

            shifted_once_text = render_v2.shift_ass_timestamps(
                ass_content, offset_sec=0.0, timeline_mapper=mapper
            )
            kin_path.write_text(shifted_once_text, encoding="utf-8")
            self.assertIn(render_v2.ASS_SHIFTED_MARKER, shifted_once_text)

            dialogues = _extract_ass_dialogues(shifted_once_text)
            # 4 cues -> Cue 3 splits around 42.35s => 5 dialogue lines total
            self.assertEqual(len(dialogues), 5)

            # Check tolerance <= 0.08s against exact ground truth
            expected = [
                (6.12, 8.44, "COLD OPEN HOOK"),
                (25.90, 28.50, "BOLUM BIR VURGU"),
                (46.60, 47.75, "SINIR ASAN KAPSUL"),
                (50.15, 51.60, "SINIR ASAN KAPSUL"),
                (66.40, 69.05, "BOLUM IKI VURGU"),
            ]
            for (got_s, got_e, got_t), (exp_s, exp_e, exp_t) in zip(dialogues, expected):
                self.assertEqual(got_t, exp_t)
                self.assertLessEqual(abs(got_s - exp_s), 0.08, f"Start drift too large for {got_t}")
                self.assertLessEqual(abs(got_e - exp_e), 0.08, f"End drift too large for {got_t}")

            # Idempotency: calling shift_ass_timestamps a second time MUST be a no-op (no double shift!)
            shifted_twice_text = render_v2.shift_ass_timestamps(
                shifted_once_text, offset_sec=5.40, timeline_mapper=mapper
            )
            shifted_twice = _extract_ass_dialogues(shifted_twice_text)
            self.assertEqual(shifted_twice, dialogues)

    def test_start_brand_intro_mapper_sync(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v496_start_intro_") as tmp:
            kin_path = Path(tmp) / "kinetic_start.ass"
            raw_ass = (
                "[Script Info]\nScriptType: v4.00+\n[Events]\n"
                "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                "Dialogue: 1,0:00:10.00,0:00:12.50,KineticWord,,0,0,0,,BASLANGIC\n"
            )
            mapper = render_v2.TimelineOffsetMapper(
                intro_sec=6.20,
                intro_placement="start",
                chapter_pause_events=[
                    {"orig_start_sec": 30.0, "pause_sec": 2.5, "scene_index": 3, "chapter_title": "Bölüm 2"},
                ],
            )
            shifted = render_v2.shift_ass_timestamps(
                raw_ass, offset_sec=6.20, timeline_mapper=mapper
            )
            kin_path.write_text(shifted, encoding="utf-8")
            d = _extract_ass_dialogues(kin_path.read_text(encoding="utf-8"))
            self.assertEqual(len(d), 1)
            self.assertLessEqual(abs(d[0][0] - 16.20), 0.08)
            self.assertLessEqual(abs(d[0][1] - 18.70), 0.08)


class TestV496VisualMoodAndLightingFFmpeg(unittest.TestCase):
    def test_project_mood_and_scene_lighting_filters(self) -> None:
        photo_scene = {
            "mediaType": "ai_image",
            "title": "Antik Tapinak Avlusu",
            "narration": "Sehir halki meydanda toplanmisti.",
            "lightingMood": "none",
        }
        # Neutral + none -> no filter
        self.assertEqual(render_v2.build_mood_grade_ffmpeg_filter("neutral", photo_scene), "")

        # Project dark_ominous -> dark exposure + vignette
        f_dark = render_v2.build_mood_grade_ffmpeg_filter("dark_ominous", photo_scene)
        self.assertIn("eq=", f_dark)
        self.assertIn("vignette=", f_dark)

        # Project cinematic_dim -> subtle dark exposure + vignette
        f_dim = render_v2.build_mood_grade_ffmpeg_filter("cinematic_dim", photo_scene)
        self.assertIn("eq=", f_dim)
        self.assertIn("vignette=", f_dim)

        # Project bright_archive (legacy alias -> warm_amber) -> warm bronze/amber tone
        f_bright = render_v2.build_mood_grade_ffmpeg_filter("bright_archive", photo_scene)
        self.assertIn("eq=", f_bright)
        self.assertIn("colorbalance=", f_bright)

        # Scene lightingMood = tragic_dim
        tragic_scene = {**photo_scene, "lightingMood": "tragic_dim"}
        f_tragic = render_v2.build_mood_grade_ffmpeg_filter("neutral", tragic_scene)
        self.assertIn("eq=", f_tragic)
        self.assertIn("vignette=", f_tragic)

        # Scene lightingMood = divine_glow
        divine_scene = {**photo_scene, "lightingMood": "divine_glow"}
        f_divine = render_v2.build_mood_grade_ffmpeg_filter("neutral", divine_scene)
        self.assertIn("colorbalance=", f_divine)
        self.assertIn("y0=h*0.14", f_divine)

        # Auto 0-LLM classifier: divine vs tragic vs neutral
        auto_divine = {
            "mediaType": "ai_image",
            "title": "Gokten Inen Vahiy",
            "narration": "Gokten gelen ilahi emir ve melek isigi sehri aydinlatti.",
            "lightingMood": "auto",
        }
        self.assertEqual(render_v2.classify_auto_scene_lighting_mood(auto_divine), "divine_glow")

        auto_tragic = {
            "mediaType": "ai_image",
            "title": "Kurban ve Yas",
            "narration": "Buyuk katliam ve kurban ritueli ardindan derin bir yas coktu.",
            "lightingMood": "auto",
        }
        self.assertEqual(render_v2.classify_auto_scene_lighting_mood(auto_tragic), "tragic_dim")

    def test_custom_html_motion_graphic_and_brand_intro_are_exempt(self) -> None:
        for exempt_scene in [
            {"mediaType": "custom_html", "lightingMood": "dark_ominous", "motionSpec": {"template": "custom_html"}},
            {"mediaType": "motion_graphic", "lightingMood": "divine_glow", "motionSpec": {"template": "quote_card"}},
            {"mediaType": "stock_video", "fit_strategy": "brand_intro", "lightingMood": "dark_ominous"},
            {"mediaType": "stock_video", "is_brand": True, "lightingMood": "tragic_dim"},
        ]:
            self.assertEqual(
                render_v2.build_mood_grade_ffmpeg_filter("dark_ominous", exempt_scene),
                "",
                f"Exempt scene should never receive mood filter: {exempt_scene}",
            )

    def test_ffmpeg_filtergraph_executes_cleanly_if_installed(self) -> None:
        ffmpeg_bin = shutil.which("ffmpeg")
        if not ffmpeg_bin:
            self.skipTest("ffmpeg binary not available in container")

        sample_photo = {"mediaType": "ai_image", "lightingMood": "none"}
        cases = [
            ("dark_ominous", {**sample_photo, "lightingMood": "none"}),
            ("neutral", {**sample_photo, "lightingMood": "tragic_dim"}),
            ("neutral", {**sample_photo, "lightingMood": "divine_glow"}),
            ("bright_archive", {**sample_photo, "lightingMood": "none"}),
        ]
        with tempfile.TemporaryDirectory(prefix="v496_ffmpeg_mood_") as tmp:
            out_null = Path(tmp) / "frame.png"
            for preset, sc in cases:
                vf = render_v2.build_mood_grade_ffmpeg_filter(preset, sc)
                self.assertTrue(bool(vf))
                cmd = [
                    ffmpeg_bin,
                    "-nostdin",
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=#334455:s=320x180:d=0.04",
                    "-vf",
                    vf,
                    "-frames:v",
                    "1",
                    str(out_null),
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
                    f"FFmpeg rejected filter ({preset}/{sc['lightingMood']}): {vf}\n{res.stderr}",
                )


class TestV496DirectorGuideIntegrity(unittest.TestCase):
    def test_offline_guide_zero_cdn_svgs_and_version_markers(self) -> None:
        self.assertTrue(GUIDE_HTML.exists(), "Guide HTML must exist")
        html = GUIDE_HTML.read_text(encoding="utf-8")

        # 0 external CDN links (http:// or https:// in src/href/url)
        cdn_hits = re.findall(r"""(?:src|href)\s*=\s*["']https?://[^"']+["']""", html, flags=re.I)
        self.assertEqual(cdn_hits, [], f"Found forbidden external CDN links: {cdn_hits}")

        # >= 9 inline <svg>
        svg_count = len(re.findall(r"<svg\b", html, flags=re.I))
        self.assertGreaterEqual(svg_count, 9, f"Expected >= 9 inline <svg>, got {svg_count}")

        # Required preserved markers + v4.9.6 release notes
        self.assertIn("v4.8.2", html)
        self.assertIn("(00:23)", html)
        self.assertIn("v4.9.6", html)
        self.assertIn("Broadcast Safe-Box", html)
        self.assertIn("visualMoodPreset", html)


if __name__ == "__main__":
    unittest.main(verbosity=2)
