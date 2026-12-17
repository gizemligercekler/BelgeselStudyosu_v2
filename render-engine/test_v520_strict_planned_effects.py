"""
Belgesel Stüdyosu v5.2.0 — Sıfır-Sürpriz Plan-Odaklı Efekt & Temiz Ambiyans Testi (Python)
Tamamı tempfile.TemporaryDirectory() altında 0 dış çağrı ile çalışır ve temizlenir.
"""

from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import atmosphere_fx
import render_v2


class TestV520StrictPlannedEffects(unittest.TestCase):
    def test_strict_planned_only_blocks_keyword_and_theme_auto_vfx(self) -> None:
        noisy_scene = {
            "id": "sc_1",
            "orderNumber": 1,
            "mediaType": "ai_image",
            "title": "Antik Tapınak Fırtınası",
            "cleanTitle": "Antik Tapınak Fırtınası",
            "imagePrompt": (
                "7th-century BCE stone temple altar in pouring rainstorm, lightning bolt, "
                "fire flames and incense smoke, full-frame edge-to-edge photograph"
            ),
            "matchedExcerpt": "Fırtına, şimşek, ateş ve tapınak içi anlatısı.",
            "atmosphereTag": "temple",
        }
        # Default strict_planned_only=True -> must return [] (zero surprise!)
        self.assertEqual(
            atmosphere_fx.resolve_scene_atmosphere_fx_profiles(noisy_scene, "subtle"),
            [],
        )
        self.assertIsNone(
            atmosphere_fx.resolve_scene_atmosphere_fx_profile(noisy_scene, "subtle")
        )

    def test_explicit_layers_override_and_planned_visual_fx(self) -> None:
        multi_scene = {
            "mediaType": "ai_image",
            "atmosphereFxLayers": ["rain", "lightning"],
            "atmosphereFxOverride": "rain",
        }
        self.assertEqual(
            atmosphere_fx.resolve_scene_atmosphere_fx_profiles(multi_scene, "subtle"),
            ["rain", "lightning"],
        )

        planned_scene = {
            "mediaType": "ai_image",
            "plannedVisualFx": ["embers", "smoke"],
        }
        self.assertEqual(
            atmosphere_fx.resolve_scene_atmosphere_fx_profiles(planned_scene, "subtle"),
            ["embers", "smoke"],
        )

        suppressed_scene = {
            "mediaType": "ai_image",
            "atmosphereFxOverride": "none",
            "plannedVisualFx": ["lightning"],
        }
        self.assertEqual(
            atmosphere_fx.resolve_scene_atmosphere_fx_profiles(suppressed_scene, "subtle"),
            [],
        )

        # Opt-in strict_planned_only=False still allows legacy classification
        self.assertEqual(
            atmosphere_fx.resolve_scene_atmosphere_fx_profiles(
                {"mediaType": "ai_image", "imagePrompt": "Heavy pouring rainstorm and lightning"},
                "subtle",
                strict_planned_only=False,
            ),
            ["lightning"],
        )

    def test_strict_planned_only_disables_hidden_ambience_audio_blocks(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            rain_path = root / "rain.mp3"
            wind_path = root / "wind.mp3"
            rain_path.write_bytes(b"ID3rain")
            wind_path.write_bytes(b"ID3wind")
            amb_lib = {"rain": rain_path, "mist_wind": wind_path}

            blocks_strict, reasons_strict = render_v2.build_ambience_audio_blocks_for_render(
                parsed_scenes=[{"raw": {"orderNumber": 1}}, {"raw": {"orderNumber": 2}}],
                scene_atmosphere_profiles=["rain", "mist_wind"],
                valid_real_sfx_events=[],
                plan_bframes=[0, 240, 480],
                fps=30.0,
                ambience_library=amb_lib,
                is_after_hook_intro=False,
                hook_scene_index=-1,
                actual_intro_sec=0.0,
                actual_outro_sec=0.0,
                ambience_audio_enabled=True,
                no_audio=False,
                strict_planned_only=True,
            )
            self.assertEqual(blocks_strict, [])
            self.assertEqual(reasons_strict, [])


if __name__ == "__main__":
    unittest.main()
