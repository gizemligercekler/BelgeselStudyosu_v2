"""
Belgesel Stüdyosu v5.2.4 — Isolated Python Verification Suite:
  1. FX_CACHE_VERSION == 'v524' & H.264 5 Mbps–resilient rain/lightning/god_rays opacities.
  2. 3-layer wind-angled rain generator + natural lightning strike rhythm + 3-layer cinematic god_rays (sun bloom + feathered volumetric rays + bokeh dust motes).
  3. All-scene-types VFX freedom (`allow_explicit_on_motion=True` works on `ai_image`, `stock_video`, `motion_graphic`, `custom_html`) while strictly blocking `brand_intro`/`brand_outro` and preserving default `data_chart` protection.
  4. `render_v2.py` `parsed_scenes` copies `atmosphereFxLayers`, `atmosphereFxOverride`, `atmosphereFx` and fingerprints multi-layer VFX + `FX_CACHE_VERSION`.
  5. Optional isolated `tempfile.TemporaryDirectory()` FFmpeg smoke render for `v524` `rain` & `god_rays` clips (0 live API, 0 touch to `projects/` or `media-library/`).
"""

import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

import atmosphere_fx as afx
import render_v2 as rv2


class TestV524VfxVisibilityAndGodRays(unittest.TestCase):
    def test_01_cache_version_and_h264_resilient_opacities(self):
        self.assertIn(afx.FX_CACHE_VERSION, ("v524", "v525"))
        self.assertAlmostEqual(afx.PROFILE_OPACITY["rain"]["subtle"], 0.56, places=2)
        self.assertAlmostEqual(afx.PROFILE_OPACITY["rain"]["vivid"], 0.82, places=2)
        self.assertGreaterEqual(afx.PROFILE_OPACITY["lightning"]["subtle"], 0.45)
        self.assertGreaterEqual(afx.PROFILE_OPACITY["god_rays"]["subtle"], 0.30)

    def test_02_three_layer_rain_and_cinematic_godrays_generators(self):
        drops = afx._build_3layer_rain_drops(vivid=False, salt_base=0.0)
        layers = {d[5] for d in drops}
        self.assertEqual(layers, {0, 1, 2}, "Rain must contain 3 distinct depth layers (0=far, 1=mid, 2=near)")
        fg_drops = [d for d in drops if d[5] == 2]
        mid_drops = [d for d in drops if d[5] == 1]
        far_drops = [d for d in drops if d[5] == 0]
        self.assertGreaterEqual(len(fg_drops), 20, "Foreground rain layer must have prominent streaks")
        self.assertGreaterEqual(len(mid_drops), 70, "Midground rain layer must have crisp streaks")
        self.assertGreaterEqual(len(far_drops), 90, "Background rain mist layer must have fine streaks")

        # Smooth field filters must be non-empty valid FFmpeg filter graphs for rain, lightning, god_rays
        for prof in ("rain", "lightning", "god_rays"):
            flt = afx._build_smooth_field_filter(prof, "subtle")
            self.assertIsInstance(flt, str)
            self.assertGreater(len(flt), 40, f"{prof} smooth filter must be richly defined")

        # God rays filter must use soft bloom/radial smooth geometry + gblur (no hard binary cone)
        gr_flt = afx._build_smooth_field_filter("god_rays", "subtle")
        self.assertIn("gblur", gr_flt, "god_rays must apply gaussian feathering for soft cinematic beams")

        # Lightning filter must produce >=2 flash beats within a 6s seamless loop (0.85s & 4.15s = 3.3s spacing)
        lt_flt = afx._build_smooth_field_filter("lightning", "subtle")
        self.assertIn("0.85", lt_flt)
        self.assertIn("4.15", lt_flt)

    def test_03_all_scene_types_vfx_freedom_and_brand_shield(self):
        # Scene #5, #16, #24 style multi-VFX on ai_image, stock_video, motion_graphic, custom_html
        scene_5_ai = {
            "orderNumber": 5,
            "mediaType": "ai_image",
            "filename": "scene_005.png",
            "atmosphereFxLayers": ["rain", "lightning"],
        }
        scene_16_ai = {
            "orderNumber": 16,
            "mediaType": "ai_image",
            "filename": "scene_016.png",
            "atmosphereFxLayers": ["rain", "mist_wind", "lightning"],
        }
        scene_motion = {
            "orderNumber": 47,
            "mediaType": "motion_graphic",
            "filename": "animations/scene_047.mp4",
            "motionSpec": {"template": "custom_html", "customHtmlPath": "animations/scene_047.html"},
            "atmosphereFxLayers": ["god_rays", "smoke"],
        }
        scene_brand_intro = {
            "orderNumber": 0,
            "mediaType": "motion_graphic",
            "filename": "animations/brand_intro.mp4",
            "motionSpec": {"template": "brand_intro"},
            "atmosphereFxLayers": ["rain", "lightning"],
        }
        scene_data_chart = {
            "orderNumber": 12,
            "mediaType": "motion_graphic",
            "motionSpec": {"template": "data_chart"},
            "atmosphereFxLayers": ["rain"],
        }

        self.assertEqual(
            afx.resolve_scene_atmosphere_fx_profiles(scene_5_ai, "subtle", allow_explicit_on_motion=True),
            ["rain", "lightning"],
        )
        self.assertEqual(
            afx.resolve_scene_atmosphere_fx_profiles(scene_16_ai, "subtle", allow_explicit_on_motion=True),
            ["rain", "mist_wind", "lightning"],
        )
        self.assertEqual(
            afx.resolve_scene_atmosphere_fx_profiles(scene_motion, "subtle", allow_explicit_on_motion=True),
            ["god_rays", "smoke"],
        )
        # Brand intro / outro MUST ALWAYS stay clean even with allow_explicit_on_motion=True
        self.assertEqual(
            afx.resolve_scene_atmosphere_fx_profiles(scene_brand_intro, "subtle", allow_explicit_on_motion=True),
            [],
        )
        # Default (allow_explicit_on_motion=False) keeps v514 data_chart shield intact
        self.assertEqual(
            afx.resolve_scene_atmosphere_fx_profiles(scene_data_chart, "subtle"),
            [],
        )
        # With allow_explicit_on_motion=True (render_v2.py), explicit user choice works on every non-brand scene
        self.assertEqual(
            afx.resolve_scene_atmosphere_fx_profiles(scene_data_chart, "subtle", allow_explicit_on_motion=True),
            ["rain"],
        )

    def test_04_render_v2_parsed_scenes_and_fingerprints(self):
        rv2_source = (RENDER_ENGINE_DIR / "render_v2.py").read_text(encoding="utf-8")
        self.assertIn('"atmosphereFxLayers": list(sc.get("atmosphereFxLayers"))', rv2_source)
        self.assertIn('"atmosphereFxOverride": sc.get("atmosphereFxOverride")', rv2_source)
        self.assertIn('"atmosphereFx": sc.get("atmosphereFx")', rv2_source)
        self.assertIn("allow_explicit_on_motion=True", rv2_source)

        # Verify segment fingerprint changes when a_atmo_fx_layers changes (prevents stale resume clips)
        with tempfile.TemporaryDirectory(prefix="belgesel_v524_fp_") as tmp:
            dummy_img = os.path.join(tmp, "scene_005.png")
            dummy_rain = os.path.join(tmp, "fx_rain_subtle_v524.mp4")
            dummy_light = os.path.join(tmp, "fx_lightning_subtle_v524.mp4")
            Path(dummy_img).write_bytes(b"fake-png-bytes")
            Path(dummy_rain).write_bytes(b"fake-rain-v524")
            Path(dummy_light).write_bytes(b"fake-light-v524")

            base_job = {
                "kind": "body",
                "out_path": os.path.join(tmp, "seg_005.mp4"),
                "scene_num": 5,
                "frames": 240,
                "t0_sec": 30.0,
                "camera_motion": "zoom_in",
                "a_is_video": False,
                "a_img_path": dummy_img,
                "a_atmo_fx_layers": [],
            }
            vfx_job = {
                **base_job,
                "a_atmo_fx_layers": [
                    {"profile": "rain", "path": dummy_rain, "opacity": 0.56},
                    {"profile": "lightning", "path": dummy_light, "opacity": 0.50},
                ],
            }
            fp_none = rv2.compute_segment_job_fingerprint(base_job, 30, ["-c:v", "libx264"])
            fp_vfx = rv2.compute_segment_job_fingerprint(vfx_job, 30, ["-c:v", "libx264"])
            self.assertNotEqual(fp_none, fp_vfx, "Segment fingerprint must distinguish multi-layer VFX")

            # Verify prep fingerprint also distinguishes multi-VFX on motion/video scenes
            dummy_mp4 = os.path.join(tmp, "scene_047.mp4")
            Path(dummy_mp4).write_bytes(b"fake-mp4-bytes")
            motion_base = {
                "scene_num": 47,
                "media_type": "motion_graphic",
                "l_frames": 240,
                "video_clips": [{"path": dummy_mp4}],
                "atmosphere_fx_layers": [],
            }
            motion_vfx = {
                **motion_base,
                "atmosphere_fx_layers": [
                    {"profile": "god_rays", "path": dummy_rain, "opacity": 0.34},
                ],
            }
            pfp_none = rv2.compute_prep_video_fingerprint(motion_base, 30, 0.0065)
            pfp_vfx = rv2.compute_prep_video_fingerprint(motion_vfx, 30, 0.0065)
            self.assertNotEqual(pfp_none, pfp_vfx, "Prep video fingerprint must distinguish VFX on motion/video")

    def test_05_isolated_v524_ffmpeg_rain_and_godrays_smoke(self):
        ffmpeg_bin = shutil.which("ffmpeg")
        if not ffmpeg_bin:
            self.skipTest("ffmpeg not installed in test container")

        with tempfile.TemporaryDirectory(prefix="belgesel_v524_fx_") as tmp:
            rain_clip = afx.ensure_atmosphere_fx_clip(
                "rain",
                "subtle",
                cache_dir=tmp,
                ffmpeg_bin=ffmpeg_bin,
            )
            self.assertIsNotNone(rain_clip)
            self.assertIn(afx.FX_CACHE_VERSION, rain_clip.name)
            self.assertTrue(rain_clip.is_file() and rain_clip.stat().st_size > 1000)

            godrays_clip = afx.ensure_atmosphere_fx_clip(
                "god_rays",
                "subtle",
                cache_dir=tmp,
                ffmpeg_bin=ffmpeg_bin,
            )
            self.assertIsNotNone(godrays_clip)
            self.assertIn(afx.FX_CACHE_VERSION, godrays_clip.name)
            self.assertTrue(godrays_clip.is_file() and godrays_clip.stat().st_size > 1000)


if __name__ == "__main__":
    unittest.main(verbosity=2)
