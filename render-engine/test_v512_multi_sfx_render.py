#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v5.1.2 — Isolated Unit Tests for Multi-SFX Scene Layers (extraSfx)
in Final Render (`render_v2.py`).

Rules:
  - Runs strictly inside `tempfile.TemporaryDirectory()`.
  - 0 live LLM/API calls; NEVER touches `projects/`, `media-library/`, or real `sfx-library/`.
"""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

_THIS_DIR = str(Path(__file__).resolve().parent)
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import render_v2  # noqa: E402


class _DummyMapper:
    def __init__(self, offset: float = 0.0) -> None:
        self._offset = offset

    def map_narration(self, t: float) -> float:
        return float(t) + self._offset


class TestV512MultiSfxRender(unittest.TestCase):
    def _create_dummy_audio(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        # Non-empty valid-looking bytes (probe callbacks are stubbed in unit tests)
        path.write_bytes(b"ID3" + b"\x00" * 128)

    def test_collect_extra_sfx_extracts_valid_layers_and_rejects_traversal(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v512_py_") as tmpdir:
            root = Path(tmpdir)
            sfx_dir = root / "sfx-library"
            thunder_file = sfx_dir / "thunder_lightning" / "thunder_crack_rumble.mp3"
            wind_file = sfx_dir / "ambience" / "wind.mp3"
            outside_file = root / "secret_outside.mp3"

            self._create_dummy_audio(thunder_file)
            self._create_dummy_audio(wind_file)
            self._create_dummy_audio(outside_file)

            parsed_scenes = [
                {
                    "media_type": "ai_image",
                    "raw": {
                        "orderNumber": 1,
                        "startSec": 0.0,
                        "durationSec": 8.0,
                        "cleanTitle": "Giriş",
                    },
                },
                {
                    "media_type": "ai_image",
                    "raw": {
                        "orderNumber": 5,
                        "startSec": 20.0,
                        "durationSec": 10.0,
                        "cleanTitle": "Fırtına ve Şimşek",
                        "extraSfx": [
                            {
                                "path": "thunder_lightning/thunder_crack_rumble.mp3",
                                "label": "Şimşek",
                                "volumeDb": -25,
                                "fadeInSec": 0.15,
                                "fadeOutSec": 0.85,
                            },
                            {
                                # Path traversal attack -> MUST be rejected
                                "path": "../secret_outside.mp3",
                                "volumeDb": -10,
                            },
                            {
                                # Absolute path outside jail -> MUST be rejected
                                "path": str(outside_file),
                                "volumeDb": -10,
                            },
                            {
                                # Second valid extra layer on the same scene (2-layer multi-SFX)
                                "path": "ambience/wind.mp3",
                                "volumeDb": -28,
                            },
                        ],
                    },
                },
            ]

            events = render_v2.collect_extra_sfx_events_for_scenes(
                parsed_scenes,
                sfx_dir,
                _DummyMapper(offset=5.0),
                False,
                0,
                5.0,
                [5.0, 25.0],
                [8.0, 10.0],
                probe_duration_fn=lambda p: 6.5 if "thunder" in p.name else 18.0,
                probe_has_audio_fn=lambda _p: True,
            )

            self.assertEqual(len(events), 2, "Traversal/outside paths must be rejected; 2 valid layers kept")

            ev_thunder = events[0]
            self.assertEqual(ev_thunder["sceneIndex"], 1)
            self.assertEqual(Path(ev_thunder["path"]).resolve(), thunder_file.resolve())
            self.assertAlmostEqual(ev_thunder["globalStartSec"], 25.0, places=3)
            self.assertAlmostEqual(ev_thunder["durationSec"], 6.5, places=3)
            self.assertAlmostEqual(ev_thunder["volumeDb"], -25.0, places=2)
            self.assertAlmostEqual(ev_thunder["effectiveDb"], -25.0, places=2)
            self.assertEqual(ev_thunder["source"], "extra_scene_sfx")
            # thunder_crack_rumble.mp3 triggers J/L-cut nature envelope (0.4s..0.8s)
            self.assertGreaterEqual(ev_thunder["fadeInSec"], 0.4)
            self.assertLessEqual(ev_thunder["fadeInSec"], 0.8)
            self.assertGreaterEqual(ev_thunder["fadeOutSec"], 0.4)
            self.assertLessEqual(ev_thunder["fadeOutSec"], 0.8)

            ev_wind = events[1]
            self.assertEqual(ev_wind["sceneIndex"], 1)
            self.assertEqual(Path(ev_wind["path"]).resolve(), wind_file.resolve())
            self.assertAlmostEqual(ev_wind["globalStartSec"], 25.0, places=3)
            # 18.0s wind clip clamped to 10.0s scene duration
            self.assertAlmostEqual(ev_wind["durationSec"], 10.0, places=3)
            self.assertAlmostEqual(ev_wind["volumeDb"], -28.0, places=2)
            # Ambient J/L-cut envelope applied for wind.mp3 (0.4s..0.8s)
            self.assertGreaterEqual(ev_wind["fadeInSec"], 0.4)
            self.assertGreaterEqual(ev_wind["fadeOutSec"], 0.4)

    def test_collect_extra_sfx_clamps_db_uses_user_defaults_and_caps_at_3(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v512_py_cap_") as tmpdir:
            sfx_dir = Path(tmpdir) / "sfx-library"
            for name in ("a.mp3", "b.mp3", "c.mp3", "d.mp3"):
                self._create_dummy_audio(sfx_dir / "events" / name)
            (sfx_dir / "user_sfx_defaults.json").write_text(
                json.dumps({"events/a.mp3": -23}),
                encoding="utf-8",
            )

            parsed_scenes = [
                {
                    "raw": {
                        "orderNumber": 1,
                        "startSec": 0.0,
                        "durationSec": 12.0,
                        "extraSfx": [
                            {"path": "events/a.mp3"},  # inherits -23 from user_sfx_defaults.json
                            {"path": "events/b.mp3", "volumeDb": -60},  # clamps to -40
                            {"path": "events/c.mp3", "volumeDb": 12},  # clamps to 0
                            {"path": "events/d.mp3", "volumeDb": -15},  # 4th -> capped at 3
                        ],
                    }
                }
            ]

            events = render_v2.collect_extra_sfx_events_for_scenes(
                parsed_scenes,
                sfx_dir,
                _DummyMapper(),
                False,
                0,
                0.0,
                [0.0],
                [12.0],
            )
            self.assertEqual(len(events), 3)
            self.assertAlmostEqual(events[0]["volumeDb"], -23.0, places=2)
            self.assertAlmostEqual(events[1]["volumeDb"], -40.0, places=2)
            self.assertAlmostEqual(events[2]["volumeDb"], 0.0, places=2)

    def test_should_skip_ambience_audio_when_extra_sfx_is_present(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v512_py_amb_") as tmpdir:
            self.assertTrue(Path(tmpdir).is_dir())
            scene_with_extra = {
                "media_type": "ai_image",
                "raw": {
                    "orderNumber": 5,
                    "cleanTitle": "Fırtınalı Tepe",
                    "extraSfx": [
                        {"path": "thunder_lightning/thunder_crack_rumble.mp3", "volumeDb": -25}
                    ],
                },
            }
            skip, reason = render_v2.should_skip_ambience_audio_for_scene(scene_with_extra, 4, set())
            self.assertTrue(skip, "extraSfx dolu sahnede gizli -30 dB ambience eklenmemeli")
            self.assertIn("extraSfx", reason)

            # Empty extraSfx should NOT skip clean unmuted scene
            scene_empty_extra = {
                "raw": {
                    "orderNumber": 6,
                    "cleanTitle": "Açık Vadi",
                    "extraSfx": [],
                }
            }
            skip_empty, reason_empty = render_v2.should_skip_ambience_audio_for_scene(
                scene_empty_extra, 5, set()
            )
            self.assertFalse(skip_empty)
            self.assertEqual(reason_empty, "")


if __name__ == "__main__":
    unittest.main(verbosity=2)
