#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v5.0.9 — Isolated Unit Tests for Per-Scene `atmosphereFxOverride`
- Runs strictly inside `tempfile.TemporaryDirectory()` (0 live LLM/API calls, 0 writes to projects/media-library).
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


class TestV509AtmosphereOverride(unittest.TestCase):
    def test_override_none_blocks_all_auto_detection(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v509_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))
            storm_scene = {
                "cleanTitle": "Fırtına ve Şimşek",
                "imagePrompt": "Dramatic lightning storm thunder sky over ancient temple",
                "narration": "Lightning struck with thunder and heavy rain.",
                "atmosphereTag": "lightning",
                "atmosphereFxOverride": "none",
            }
            self.assertEqual(atmosphere_fx.get_scene_atmosphere_fx_override(storm_scene), "none")
            self.assertEqual(atmosphere_fx.classify_scene_atmosphere(storm_scene), "none")
            self.assertIsNone(atmosphere_fx.resolve_scene_atmosphere_fx_profile(storm_scene, "subtle"))
            self.assertIsNone(atmosphere_fx.resolve_scene_atmosphere_fx_profile(storm_scene, "vivid"))

            # Also verify 'off' alias behaves identically
            off_scene = dict(storm_scene, atmosphereFxOverride="off")
            self.assertEqual(atmosphere_fx.classify_scene_atmosphere(off_scene), "none")
            self.assertIsNone(atmosphere_fx.resolve_scene_atmosphere_fx_profile(off_scene, "subtle"))

    def test_override_manual_lightning_forces_profile_on_calm_scene(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v509_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))
            calm_scene = {
                "cleanTitle": "Sakin Antik Köy",
                "imagePrompt": "Peaceful sunlit ancient stone courtyard with no weather cues",
                "narration": "Günlük hayat sakin bir şekilde akıyordu.",
                "atmosphereFxOverride": "lightning",
            }
            self.assertEqual(atmosphere_fx.get_scene_atmosphere_fx_override(calm_scene), "lightning")
            self.assertEqual(atmosphere_fx.classify_scene_atmosphere(calm_scene), "lightning")
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profile(calm_scene, "subtle"),
                "lightning",
            )
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profile(calm_scene, "vivid"),
                "lightning",
            )
            # Still respects global atmosphereFxMode == 'off'
            self.assertIsNone(atmosphere_fx.resolve_scene_atmosphere_fx_profile(calm_scene, "off"))

    def test_override_manual_rain_and_nested_raw_dict(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v509_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))
            parsed_scene = {
                "media_type": "ai_image",
                "raw": {
                    "cleanTitle": "Sakin Çöl Yolu",
                    "imagePrompt": "Dry sunny stone road",
                    "atmosphereFxOverride": "rain",
                },
            }
            self.assertEqual(atmosphere_fx.classify_scene_atmosphere(parsed_scene), "rain")
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profile(parsed_scene, "subtle"),
                "rain",
            )

    def test_override_auto_or_missing_preserves_normal_detection(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v509_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))
            auto_storm = {
                "cleanTitle": "Şimşekli Gece",
                "imagePrompt": "Lightning storm thunder over mountain peak",
                "atmosphereFxOverride": "auto",
            }
            self.assertEqual(atmosphere_fx.classify_scene_atmosphere(auto_storm), "lightning")
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profile(
                    auto_storm, "subtle", strict_planned_only=False
                ),
                "lightning",
            )

            missing_override_calm = {
                "cleanTitle": "Sakin Müze Salonu",
                "imagePrompt": "Quiet museum stone artifact on neutral background",
            }
            self.assertEqual(atmosphere_fx.classify_scene_atmosphere(missing_override_calm), "none")
            self.assertIsNone(
                atmosphere_fx.resolve_scene_atmosphere_fx_profile(missing_override_calm, "subtle")
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
