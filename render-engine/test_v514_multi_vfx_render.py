#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v5.1.4 — Isolated Unit Tests for Multi-VFX Layers (atmosphere_fx.py & render_v2.py)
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
import render_v2  # noqa: E402


class TestV514MultiVfxRender(unittest.TestCase):
    def test_resolve_scene_atmosphere_fx_profiles_multi_and_compat(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v514_py_") as tmpdir:
            self.assertTrue(os.path.isdir(tmpdir))

            # 1) Multi-layer rain + lightning (with dedup and max-3 cap)
            multi_scene = {
                "cleanTitle": "Sakin Antik Alan",
                "imagePrompt": "Calm sunlit stone temple courtyard",
                "atmosphereFxLayers": ["rain", "lightning"],
                "atmosphereFxOverride": "rain",
            }
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profiles(multi_scene, intensity="subtle"),
                ["rain", "lightning"],
            )
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profile(multi_scene, "subtle"),
                "rain",
            )
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profiles(multi_scene, intensity="off"),
                [],
            )

            # Cap at 3 & deduplicate invalid/duplicate entries
            capped_scene = {
                "cleanTitle": "Test",
                "atmosphereFxLayers": ["rain", "RAIN", "lightning", "smoke", "embers", "bogus_fx"],
            }
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profiles(capped_scene, intensity="vivid"),
                ["rain", "lightning", "smoke"],
            )

            # 2) Empty layers + override='none' -> [] (blocks auto detection even with storm keywords)
            disabled_scene = {
                "cleanTitle": "Fırtına ve Şimşek",
                "imagePrompt": "Lightning bolt thunder heavy rain",
                "atmosphereFxLayers": [],
                "atmosphereFxOverride": "none",
            }
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profiles(disabled_scene, intensity="subtle"),
                [],
            )
            self.assertIsNone(
                atmosphere_fx.resolve_scene_atmosphere_fx_profile(disabled_scene, "subtle")
            )

            # 3) Legacy single atmosphereFxOverride='embers' without atmosphereFxLayers -> ['embers']
            legacy_scene = {
                "cleanTitle": "Sakin Oda",
                "imagePrompt": "Quiet museum stone floor",
                "atmosphereFxOverride": "embers",
            }
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profiles(legacy_scene, intensity="subtle"),
                ["embers"],
            )
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profile(legacy_scene, "subtle"),
                "embers",
            )

            # 4) Excluded custom_html / infographic stays [] even if layers provided
            excluded_scene = {
                "mediaType": "motion_graphic",
                "motionSpec": {"template": "data_chart"},
                "atmosphereFxLayers": ["rain", "lightning"],
            }
            self.assertEqual(
                atmosphere_fx.resolve_scene_atmosphere_fx_profiles(excluded_scene, intensity="vivid"),
                [],
            )

    def test_render_v2_multi_vfx_filter_chain_stacks_both_layers(self) -> None:
        with tempfile.TemporaryDirectory(prefix="belgesel_v514_chain_") as tmpdir:
            rain_clip = Path(tmpdir) / "fx_rain_subtle.mp4"
            lightning_clip = Path(tmpdir) / "fx_lightning_subtle.mp4"
            rain_clip.write_bytes(b"fake-rain")
            lightning_clip.write_bytes(b"fake-lightning")

            raw_layers = [
                {"profile": "rain", "path": rain_clip, "opacity": 0.34},
                {"profile": "lightning", "path": lightning_clip, "opacity": 0.42},
            ]
            norm_layers = render_v2.normalize_atmosphere_fx_layers(layers=raw_layers)
            self.assertEqual(len(norm_layers), 2)
            self.assertEqual(norm_layers[0]["path"], rain_clip)
            self.assertEqual(norm_layers[1]["path"], lightning_clip)

            out_lbl, input_args, filter_parts, next_in = render_v2.append_atmosphere_fx_filter_chain(
                base_label="va_yuv",
                fx_layers=norm_layers,
                start_input_idx=1,
                phase_frame=45,
                num_frames=121,
                fps=30,
                width=1920,
                height=1080,
                label_prefix="fxa",
            )

            self.assertEqual(next_in, 3)
            self.assertEqual(out_lbl, "fxa_mix_1")
            self.assertIn(str(rain_clip), input_args)
            self.assertIn(str(lightning_clip), input_args)
            self.assertEqual(input_args.count("-stream_loop"), 2)

            fc_joined = ";".join(filter_parts)
            # Layer 0 (input 1): rain blended onto va_yuv -> fxa_mix_0
            self.assertIn("[1:v]trim=start_frame=45:end_frame=166", fc_joined)
            self.assertIn("[va_yuv][fxa_yuv_0]blend=c0_mode=screen:c0_opacity=0.340", fc_joined)
            self.assertIn("[fxa_mix_0]", fc_joined)
            # Layer 1 (input 2): lightning blended onto fxa_mix_0 -> fxa_mix_1
            self.assertIn("[2:v]trim=start_frame=45:end_frame=166", fc_joined)
            self.assertIn("[fxa_mix_0][fxa_yuv_1]blend=c0_mode=screen:c0_opacity=0.420", fc_joined)
            self.assertIn("[fxa_mix_1]", fc_joined)

            # Backward-compatible legacy single (path, opacity) fallback
            legacy_norm = render_v2.normalize_atmosphere_fx_layers(
                layers=None,
                single_path=rain_clip,
                single_opacity=0.34,
            )
            self.assertEqual(len(legacy_norm), 1)
            self.assertEqual(legacy_norm[0]["path"], rain_clip)


if __name__ == "__main__":
    unittest.main(verbosity=2)
