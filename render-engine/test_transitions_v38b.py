#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Isolated unit tests for v3.8-B:
  - select_scene_transition (chapter fadeblack, editorial smoothleft, standard fade, short-scene safety guard)
  - resolve_scene_chapter_flags (backward-compatible chapter mapping & no double-blackout at scene 0)
  - compute_zero_drift_transition_plan (80-scene & 120-scene cumulative drift == 0.000s, intro/outro fades)
  - plan_transition_audio_bridges (sfx-library discovery, -18/-21 dB levels, +/-1.5s collision guard, empty fallback)
"""

from __future__ import annotations

from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import render_v2  # noqa: E402


class TestTransitionDirectorV38B(unittest.TestCase):
    def test_chapter_start_returns_fade_075(self) -> None:
        prev_sc = {"durationSec": 5.0, "mediaType": "ai_image", "chapter": "BÖLÜM 1"}
        next_sc = {"durationSec": 5.0, "mediaType": "ai_image", "is_chapter_start": True}
        res = render_v2.select_scene_transition(prev_sc, next_sc)
        self.assertEqual(res["transition"], "fade")
        self.assertEqual(res["reason"], "chapter_start")
        self.assertAlmostEqual(res["duration"], 0.75, places=2)

    def test_chapter_change_without_explicit_flag_returns_fade_chapter_start(self) -> None:
        prev_sc = {"durationSec": 6.0, "chapterTitle": "Giriş"}
        next_sc = {"durationSec": 6.0, "chapterTitle": "Keşif"}
        res = render_v2.select_scene_transition(prev_sc, next_sc)
        self.assertEqual(res["transition"], "fade")
        self.assertEqual(res["reason"], "chapter_start")
        self.assertAlmostEqual(res["duration"], 0.75, places=2)

    def test_editorial_panel_templates_return_smoothleft_040(self) -> None:
        prev_sc = {"durationSec": 4.5, "mediaType": "stock_video"}
        for tmpl in ("route_map", "timeline_bar", "data_chart", "highlighter_doc", "split_compare"):
            next_sc = {"durationSec": 4.5, "mediaType": "motion_graphic", "motionSpec": {"template": tmpl}}
            res = render_v2.select_scene_transition(prev_sc, next_sc)
            self.assertEqual(res["transition"], "smoothleft", msg=f"Failed for {tmpl}")
            self.assertAlmostEqual(res["duration"], 0.40, places=2, msg=f"Failed for {tmpl}")

    def test_chapter_start_overrides_editorial_panel(self) -> None:
        prev_sc = {"durationSec": 5.0, "mediaType": "ai_image"}
        next_sc = {
            "durationSec": 5.0,
            "mediaType": "motion_graphic",
            "motionTemplate": "route_map",
            "is_chapter_start": True,
        }
        res = render_v2.select_scene_transition(prev_sc, next_sc)
        self.assertEqual(res["transition"], "fade")
        self.assertEqual(res["reason"], "chapter_start")
        self.assertAlmostEqual(res["duration"], 0.75, places=2)

    def test_standard_scenes_return_fade_055(self) -> None:
        prev_sc = {"durationSec": 5.0, "mediaType": "ai_image"}
        for tmpl in ("", "cinematic_scene", "living_photo", "parallax_stage", "annotated_photo", "custom_html"):
            next_sc = {"durationSec": 5.0, "mediaType": "motion_graphic", "motionSpec": {"template": tmpl}}
            res = render_v2.select_scene_transition(prev_sc, next_sc)
            self.assertEqual(res["transition"], "fade", msg=f"Failed for {tmpl}")
            self.assertAlmostEqual(res["duration"], 0.55, places=2, msg=f"Failed for {tmpl}")

    def test_short_scene_safety_guard(self) -> None:
        prev_sc = {"durationSec": 4.5, "mediaType": "ai_image"}
        short_sc = {"durationSec": 1.8, "mediaType": "ai_image"}
        res = render_v2.select_scene_transition(prev_sc, short_sc)
        self.assertEqual(res["transition"], "fade")
        self.assertLessEqual(res["duration"], 0.40)
        self.assertAlmostEqual(res["duration"], 0.40, places=2)

        ultra_short = {"durationSec": 0.5, "mediaType": "ai_image"}
        res_cut = render_v2.select_scene_transition(prev_sc, ultra_short)
        self.assertEqual(res_cut["transition"], "cut")
        self.assertEqual(res_cut["duration"], 0.0)

    def test_scene_zero_never_double_blackouts(self) -> None:
        scenes = [
            {"durationSec": 5.0, "startSec": 0.0, "endSec": 5.0},
            {"durationSec": 5.0, "startSec": 5.0, "endSec": 10.0},
            {"durationSec": 5.0, "startSec": 10.0, "endSec": 15.0},
        ]
        chapters = [
            {"startSec": 0.8, "eyebrow": "BÖLÜM 1", "title": "Açılış"},
            {"startSec": 10.0, "eyebrow": "BÖLÜM 2", "title": "Derinlik"},
        ]
        resolved = render_v2.resolve_scene_chapter_flags(scenes, chapters)
        self.assertFalse(resolved[0]["is_chapter_start"])
        self.assertFalse(resolved[1]["is_chapter_start"])
        self.assertTrue(resolved[2]["is_chapter_start"])

    def test_zero_drift_80_and_120_scenes(self) -> None:
        templates = ["", "route_map", "cinematic_scene", "data_chart", "highlighter_doc", "living_photo"]
        for count in (80, 120):
            scenes = []
            t = 0.0
            for i in range(count):
                dur = 1.8 if (i % 17 == 5) else (4.5 + (i % 5) * 0.5)
                sc = {
                    "durationSec": dur,
                    "startSec": round(t, 3),
                    "endSec": round(t + dur, 3),
                    "motionTemplate": templates[i % len(templates)],
                    "is_chapter_start": (i > 0 and i % 15 == 0),
                }
                scenes.append(sc)
                t += dur

            plan = render_v2.compute_zero_drift_transition_plan(
                scenes=scenes,
                fps=30,
                intro_frames=150,  # 5.0s
                outro_frames=300,  # 10.0s
            )
            self.assertEqual(plan["drift_frames"], 0)
            self.assertEqual(plan["drift_sec"], 0.0)
            self.assertAlmostEqual(
                plan["actual_planned_sec"],
                5.0 + sum(s["durationSec"] for s in scenes) + 10.0,
                delta=0.05,
            )
            self.assertEqual(plan["counts"]["fadeblack"], 0)
            self.assertGreater(
                sum(1 for tr in plan["transitions"] if tr.get("reason") == "chapter_start"),
                0,
            )
            self.assertGreater(plan["counts"]["smoothleft"], 0)
            self.assertGreater(plan["counts"]["fade"], 0)
            for tr in plan["transitions"]:
                self.assertIn(tr["transition"], render_v2.ALLOWED_XFADE_TRANSITIONS)
                self.assertNotEqual(tr["transition"], "fadeblack")

    def test_tactile_audio_bridges_and_collision_guard(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            sfx_root = Path(td)
            # Empty library -> silently skips
            transitions = [
                {"index": 0, "transition": "smoothleft", "reason": "editorial_panel", "frames": 12, "start_sec": 4.5, "mid_sec": 4.7},
                {"index": 2, "transition": "fade", "reason": "chapter_start", "frames": 23, "start_sec": 11.0, "mid_sec": 11.38},
                {"index": 3, "transition": "smoothleft", "reason": "editorial_panel", "frames": 12, "start_sec": 16.0, "mid_sec": 16.2},
                {"index": 4, "transition": "fade", "reason": "standard_dissolve", "frames": 16, "start_sec": 20.0, "mid_sec": 20.27},
            ]
            empty_bridges = render_v2.plan_transition_audio_bridges(
                transitions=transitions,
                sfx_library_dir=sfx_root,
                existing_sfx_times=[],
                ffprobe_bin=None,
            )
            self.assertEqual(empty_bridges, [])

            # Populate only real files in isolated temp sfx-library
            whoosh_dir = sfx_root / "whoosh_reveal"
            page_dir = sfx_root / "page_turn"
            whoosh_dir.mkdir(parents=True)
            page_dir.mkdir(parents=True)
            (whoosh_dir / "whoosh_01.wav").write_bytes(b"RIFF....WAVEfmt ")
            (page_dir / "paper_01.wav").write_bytes(b"RIFF....WAVEfmt ")

            # Existing scene SFX at 12.38s is 1.0s away from chapter_start midpoint (11.38s) -> MUST be skipped!
            bridges = render_v2.plan_transition_audio_bridges(
                transitions=transitions,
                sfx_library_dir=sfx_root,
                existing_sfx_times=[12.38],
                ffprobe_bin=None,
            )
            # Should keep the two smoothleft bridges (4.7s and 16.2s) and skip chapter_start (11.38s) + standard fade
            self.assertEqual(len(bridges), 2)
            self.assertTrue(all(b["transitionType"] == "smoothleft" for b in bridges))
            self.assertTrue(all(b["categoryId"] == "page_turn" for b in bridges))
            self.assertTrue(all(b["effectiveDb"] == -21.0 for b in bridges))

            # Without collision, chapter_start (fade) gets whoosh_reveal at -18 dB
            bridges_no_coll = render_v2.plan_transition_audio_bridges(
                transitions=transitions,
                sfx_library_dir=sfx_root,
                existing_sfx_times=[30.0],
                ffprobe_bin=None,
            )
            self.assertEqual(len(bridges_no_coll), 3)
            ch_bridge = [b for b in bridges_no_coll if b.get("transitionReason") == "chapter_start"][0]
            self.assertEqual(ch_bridge["transitionType"], "fade")
            self.assertEqual(ch_bridge["categoryId"], "whoosh_reveal")
            self.assertEqual(ch_bridge["effectiveDb"], -18.0)
            self.assertAlmostEqual(ch_bridge["startSec"], 11.38, places=3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
