#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v5.1.1 — Isolated Unit Tests for Closing the Hidden Ambience Audio Leak
and Stock Media Ghost Atmosphere Shield.

Rules:
  - Runs strictly inside `tempfile.TemporaryDirectory()`.
  - 0 live LLM/API calls; NEVER touches `projects/` or `media-library/`.
"""
from __future__ import annotations

import os
from pathlib import Path
import sys
import tempfile
import unittest

_THIS_DIR = str(Path(__file__).resolve().parent)
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import atmosphere_fx  # noqa: E402
import render_v2  # noqa: E402


class TestV511NoHiddenAmbienceLeak(unittest.TestCase):
    def test_should_skip_ambience_audio_mute_auto_sfx(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v511_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))
            muted_scene = {"muteAutoSfx": True, "cleanTitle": "Fırtına"}
            skip, reason = render_v2.should_skip_ambience_audio_for_scene(muted_scene, 0, set())
            self.assertTrue(skip)
            self.assertIn("muteAutoSfx", reason)

            # Nested parsed_scene {"raw": ...} and sfxMuted alias
            parsed_muted = {"media_type": "ai_image", "raw": {"sfxMuted": True}}
            skip2, reason2 = render_v2.should_skip_ambience_audio_for_scene(parsed_muted, 1, set())
            self.assertTrue(skip2)
            self.assertIn("muteAutoSfx", reason2)

    def test_should_skip_ambience_audio_custom_sfx_path(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v511_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))
            custom_scene = {
                "cleanTitle": "Tapınak Ateşi",
                "customSfx": {"path": "ambience/fire.mp3", "volumeDb": -16},
            }
            skip, reason = render_v2.should_skip_ambience_audio_for_scene(custom_scene, 2, set())
            self.assertTrue(skip)
            self.assertIn("customSfx", reason)

            # Nested parsed_scene form
            parsed_custom = {"raw": custom_scene}
            skip2, _ = render_v2.should_skip_ambience_audio_for_scene(parsed_custom, 2, set())
            self.assertTrue(skip2)

    def test_should_skip_ambience_audio_sfx_locked(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v511_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))
            locked_scene = {"cleanTitle": "Sessiz Kilitli Sahne", "sfxLocked": True}
            skip, reason = render_v2.should_skip_ambience_audio_for_scene(locked_scene, 3, set())
            self.assertTrue(skip)
            self.assertIn("sfxLocked", reason)

    def test_should_skip_ambience_audio_active_real_sfx_scene(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v511_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))
            normal_scene = {"cleanTitle": "Yağmurlu Gece", "orderNumber": 5}
            # Scene index 4 already has an active realSfxConfig event -> MUST NOT layer -30 dB ambience
            skip, reason = render_v2.should_skip_ambience_audio_for_scene(normal_scene, 4, {4, 7})
            self.assertTrue(skip)
            self.assertIn("active_real_sfx", reason)

            # Also respects active_real_sfx_order_numbers match
            skip_ord, reason_ord = render_v2.should_skip_ambience_audio_for_scene(
                normal_scene, 4, set(), {5}
            )
            self.assertTrue(skip_ord)
            self.assertIn("active_real_sfx", reason_ord)

    def test_should_allow_ambience_audio_for_clean_unmuted_scene_without_real_sfx(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v511_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))
            open_scene = {
                "media_type": "ai_image",
                "raw": {
                    "orderNumber": 6,
                    "cleanTitle": "Açık Çöl Rüzgarı",
                    "muteAutoSfx": False,
                    "sfxLocked": False,
                },
            }
            skip, reason = render_v2.should_skip_ambience_audio_for_scene(open_scene, 5, {1, 4})
            self.assertFalse(skip)
            self.assertEqual(reason, "")

    def test_stock_video_ignores_unused_image_prompt_and_stock_queries(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v511_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))
            # Scene #2 ghost case: Pixabay stone ruins clip with leftover planner imagePrompt="smoldering embers"
            stock_scene = {
                "mediaType": "stock_video",
                "cleanTitle": "Antik Taş Harabe",
                "imagePrompt": "Dark temple altar with smoldering embers, glowing sparks and blazing fire",
                "stockQueries": ["burning fire altar smoldering embers", "ocean waves sea storm"],
                "candidatesUsed": [
                    {
                        "source": "pixabay",
                        "id": "pixabay_12345",
                        "title": "ancient-ruin, stone, marble, arch",
                        "filename": "media/pixabay_ancient_ruin.mp4",
                    }
                ],
                "narration": "Eski dönemlerde bu taş kemerler kentin merkezinde yükseliyordu.",
            }
            self.assertTrue(atmosphere_fx.is_stock_media_scene(stock_scene))
            prof = atmosphere_fx.classify_scene_atmosphere(stock_scene)
            self.assertEqual(prof, "none")
            self.assertNotIn(prof, ("embers", "fire", "sea", "river", "storm"))

            # Also verify stock provenance detected from candidatesUsed even without explicit mediaType
            inferred_stock = {
                "cleanTitle": "Taş Kemerler",
                "imagePrompt": "smoldering embers and torch flames",
                "candidatesUsed": [
                    {
                        "source": "pixabay",
                        "title": "ancient-ruin, stone, marble, arch",
                    }
                ],
            }
            self.assertTrue(atmosphere_fx.is_stock_media_scene(inferred_stock))
            self.assertEqual(atmosphere_fx.classify_scene_atmosphere(inferred_stock), "none")

    def test_ai_image_storm_rain_and_manual_lightning_override_still_work(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v511_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))
            ai_rain_scene = {
                "mediaType": "ai_image",
                "cleanTitle": "Sağanak Yağmur Altında Kent",
                "imagePrompt": "Heavy rain downpour falling over dark ancient limestone streets",
                "narration": "Şiddetli yağmur taş sokakları ıslatıyordu.",
            }
            self.assertFalse(atmosphere_fx.is_stock_media_scene(ai_rain_scene))
            self.assertEqual(atmosphere_fx.classify_scene_atmosphere(ai_rain_scene), "rain")

            ai_storm_scene = {
                "mediaType": "ai_image",
                "cleanTitle": "Fırtına ve Şimşek",
                "imagePrompt": "Dramatic lightning thunderstorm sky over mountain temple",
            }
            self.assertEqual(atmosphere_fx.classify_scene_atmosphere(ai_storm_scene), "lightning")

            # Manual override still takes strict precedence even on a stock_video clip
            stock_override = {
                "mediaType": "stock_video",
                "cleanTitle": "Antik Taş Harabe",
                "candidatesUsed": [{"source": "pixabay", "title": "ancient-ruin, stone, marble, arch"}],
                "atmosphereFxOverride": "lightning",
            }
            self.assertEqual(atmosphere_fx.classify_scene_atmosphere(stock_override), "lightning")


if __name__ == "__main__":
    unittest.main(verbosity=2)
