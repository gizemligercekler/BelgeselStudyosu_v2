#!/usr/bin/env python3
"""
v5.0.5 Isolated 0-LLM Tests:
  1. Phantom Thunder (#89) Shield:
     Scene #89 ("Kuşatmalar ve Kıtlık Anlarında Kurban İhtimali" — dark clouds + city smoke,
     no lightning, empty UI SFX) MUST NEVER play `thunder_crack_rumble.mp3`.
  2. Strict Lightning-Only Thunder Matching:
     `thunder_lightning` ONLY matches when the scene visual prompt or active atmosphere FX
     explicitly contains lightning/thunder (`şimşek`, `yıldırım`, `gök gürültüsü`, `lightning`,
     `thunderbolt`, `thunderstorm`, `atmo_..._lightning`) outside negation/depiction contexts.
  3. WYSIWYG "Görmediğin Ses Çalmaz!" Shield:
     - `sfxMuted: true`, `muteAutoSfx: true`, or `sfxLocked: true` (with no `customSfx`)
       MUST NEVER receive hidden `thunder`/`vulture`/`battle` event SFX.
     - Timelines that already passed v5.0.0+ SFX sync (`sfxAutoSynced: true` or
       `explicitSfxPlan: true` or `realSfxTrack`) MUST NEVER receive hidden unseen event SFX
       behind empty UI cards.

Runs strictly inside `tempfile.TemporaryDirectory()` with ZERO live LLM/API calls
and never touches `projects/` or `media-library/`.
"""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import micro_sfx  # noqa: E402


class _IdentityMapper:
    def map_narration(self, t: float) -> float:
        return float(t)


def _create_fake_sfx_library(root_dir: str) -> Path:
    sfx_root = Path(root_dir) / "sfx-library"
    for rel in [
        "thunder_lightning/thunder_crack_rumble.mp3",
        "vulture_hawk/vulture.mp3",
        "battle_clang/swords_clash.mp3",
        "ambience/fire.mp3",
        "ambience/wind.mp3",
    ]:
        full = sfx_root / rel
        full.parent.mkdir(parents=True, exist_ok=True)
        full.write_bytes(b"ID3\x03\x00\x00\x00\x00\x00\x20" + b"\x00" * 128)
    return sfx_root


class TestV505NoPhantomThunder(unittest.TestCase):
    def test_scene_89_dark_clouds_city_smoke_never_triggers_thunder(self):
        """Real production regression: Scene #89 dark clouds + siege smoke with empty SFX must NOT play thunder."""
        with tempfile.TemporaryDirectory(prefix="v505_thunder_") as tmpdir:
            sfx_root = _create_fake_sfx_library(tmpdir)
            event_lib = micro_sfx.discover_event_sfx_library(sfx_root)
            scenes = [
                {
                    "id": "scene_089",
                    "orderNumber": 89,
                    "cleanTitle": "Kuşatmalar ve Kıtlık Anlarında Kurban İhtimali",
                    "matchedExcerpt": (
                        "Kuşatmalar ve kıtlık anlarında karanlık gökyüzü altında şehir surlarından "
                        "dumanlar yükselirken fırtınalı hava çaresizliği büyütüyordu."
                    ),
                    "imagePrompt": (
                        "Ancient Bronze Age Canaanite walled city under siege, dark ominous storm clouds "
                        "gathering over the horizon, thick dark city smoke rising from towers, famine and "
                        "despair, moody overcast sky, strictly no text"
                    ),
                    "startSec": 412.0,
                    "durationSec": 9.5,
                    "mediaType": "ai_image",
                }
            ]

            ok_lightning, reason = micro_sfx.confirm_thunder_lightning_in_visual(
                scenes[0]["imagePrompt"]
            )
            self.assertFalse(
                ok_lightning,
                f"Dark clouds / storm clouds / city smoke must NOT confirm lightning! ({reason})",
            )

            events = micro_sfx.plan_event_sfx_events(
                event_library=event_lib,
                timeline_mapper=_IdentityMapper(),
                scenes=scenes,
                total_timeline_sec=600.0,
                probe_duration_fn=lambda _: 4.0,
                sfx_root=sfx_root,
            )
            thunder_events = [
                e
                for e in events
                if "thunder" in str(e.get("concept", "")).lower()
                or "thunder" in str(e.get("category_id", "")).lower()
                or "thunder_crack_rumble" in str(e.get("path", "")).lower()
            ]
            self.assertEqual(
                len(thunder_events),
                0,
                f"Scene #89 MUST NOT trigger phantom thunder, got: {thunder_events}",
            )

    def test_explicit_lightning_visual_or_atmosphere_matches_thunder(self):
        """Only explicit lightning / thunderbolt / atmo_..._lightning triggers thunder_crack_rumble.mp3."""
        with tempfile.TemporaryDirectory(prefix="v505_thunder_yes_") as tmpdir:
            sfx_root = _create_fake_sfx_library(tmpdir)
            event_lib = micro_sfx.discover_event_sfx_library(sfx_root)

            scene_visual_lightning = {
                "id": "scene_012",
                "orderNumber": 12,
                "cleanTitle": "Fırtına ve Şimşek Çakması",
                "matchedExcerpt": "Gökyüzünü yaran parlak bir şimşek ve gök gürültüsü dağın zirvesini aydınlattı.",
                "imagePrompt": (
                    "Dramatic ancient Mount Carmel peak at night, a bright jagged lightning bolt "
                    "striking down from dark thunderstorm clouds, cinematic documentary"
                ),
                "startSec": 55.0,
                "durationSec": 8.0,
                "mediaType": "ai_image",
            }
            scene_atmo_lightning = {
                "id": "scene_024",
                "orderNumber": 24,
                "cleanTitle": "Yıldırım Atmosferi",
                "matchedExcerpt": "Gök gürültüsü yankılanırken rahipler göğe baktı.",
                "imagePrompt": "Ancient stone temple courtyard at dusk",
                "atmosphereFx": "atmo_v495_lightning_subtle",
                "startSec": 140.0,
                "durationSec": 7.5,
                "mediaType": "ai_image",
            }
            scene_negated_lightning = {
                "id": "scene_035",
                "orderNumber": 35,
                "cleanTitle": "Bulutlu Ama Şimşeksiz Akşam",
                "matchedExcerpt": "Gökyüzünde şimşek çakmadan koyu bulutlar geçti.",
                "imagePrompt": "Overcast dark clouds above ancient stone harbor, no lightning, no thunderbolt",
                "startSec": 210.0,
                "durationSec": 7.0,
                "mediaType": "ai_image",
            }

            self.assertTrue(
                micro_sfx.confirm_thunder_lightning_in_visual(
                    scene_visual_lightning["imagePrompt"]
                )[0]
            )
            self.assertTrue(
                micro_sfx.confirm_thunder_lightning_in_visual(
                    f"{scene_atmo_lightning['imagePrompt']} {scene_atmo_lightning['atmosphereFx']}"
                )[0]
            )
            self.assertFalse(
                micro_sfx.confirm_thunder_lightning_in_visual(
                    scene_negated_lightning["imagePrompt"]
                )[0]
            )

            events_yes = micro_sfx.plan_event_sfx_events(
                event_library=event_lib,
                timeline_mapper=_IdentityMapper(),
                scenes=[scene_visual_lightning],
                total_timeline_sec=300.0,
                probe_duration_fn=lambda _: 4.0,
                sfx_root=sfx_root,
            )
            self.assertTrue(
                any("thunder_crack_rumble.mp3" in str(e.get("path", "")) for e in events_yes),
                f"Explicit lightning scene should match thunder_crack_rumble.mp3, got: {events_yes}",
            )

            events_atmo = micro_sfx.plan_event_sfx_events(
                event_library=event_lib,
                timeline_mapper=_IdentityMapper(),
                scenes=[scene_atmo_lightning],
                total_timeline_sec=300.0,
                probe_duration_fn=lambda _: 4.0,
                sfx_root=sfx_root,
            )
            self.assertTrue(
                any("thunder_crack_rumble.mp3" in str(e.get("path", "")) for e in events_atmo),
                f"Active lightning atmosphereFx should match thunder_crack_rumble.mp3, got: {events_atmo}",
            )

            events_neg = micro_sfx.plan_event_sfx_events(
                event_library=event_lib,
                timeline_mapper=_IdentityMapper(),
                scenes=[scene_negated_lightning],
                total_timeline_sec=300.0,
                probe_duration_fn=lambda _: 4.0,
                sfx_root=sfx_root,
            )
            self.assertEqual(
                [e for e in events_neg if e.get("concept") == "thunder"],
                [],
                f"Negated 'no lightning' visual must not trigger thunder, got: {events_neg}",
            )

    def test_wysiwyg_shield_blocks_hidden_sfx_on_muted_locked_or_synced_timelines(self):
        """Rule B: 'Görmediğin Ses Çalmaz!' — locked-empty, sfxMuted, or sfxAutoSynced timelines get 0 hidden SFX."""
        with tempfile.TemporaryDirectory(prefix="v505_wysiwyg_") as tmpdir:
            sfx_root = _create_fake_sfx_library(tmpdir)
            event_lib = micro_sfx.discover_event_sfx_library(sfx_root)

            # 1) Explicit muted / locked-empty scenes (even WITH lightning/vulture/battle keywords!)
            locked_and_muted_scenes = [
                {
                    "id": "scene_001",
                    "orderNumber": 1,
                    "cleanTitle": "Şimşekli Kilitli Boş Sahne",
                    "matchedExcerpt": "Yıldırım ve gök gürültüsü koptu.",
                    "imagePrompt": "Bright lightning bolt over ancient temple",
                    "sfxLocked": True,
                    "startSec": 10.0,
                    "durationSec": 8.0,
                },
                {
                    "id": "scene_002",
                    "orderNumber": 2,
                    "cleanTitle": "Susturulmuş Akbaba Sahnesi",
                    "matchedExcerpt": "Akbaba ve kartal gökyüzünde dönüyor.",
                    "imagePrompt": "Vulture and eagle circling over desert cliff",
                    "sfxMuted": True,
                    "startSec": 60.0,
                    "durationSec": 8.0,
                },
                {
                    "id": "scene_003",
                    "orderNumber": 3,
                    "cleanTitle": "Sessiz Savaş Sahnesi",
                    "matchedExcerpt": "Kılıç ve kalkan çarpışması duyuldu.",
                    "imagePrompt": "Bronze age warriors clashing swords and shields in battle",
                    "muteAutoSfx": True,
                    "startSec": 120.0,
                    "durationSec": 8.0,
                },
            ]

            for sc in locked_and_muted_scenes:
                self.assertTrue(micro_sfx.is_scene_auto_sfx_muted(sc))

            events_muted = micro_sfx.plan_event_sfx_events(
                event_library=event_lib,
                timeline_mapper=_IdentityMapper(),
                scenes=locked_and_muted_scenes,
                total_timeline_sec=300.0,
                probe_duration_fn=lambda _: 4.0,
                sfx_root=sfx_root,
            )
            self.assertEqual(
                events_muted,
                [],
                f"Muted/locked-empty scenes must NEVER receive hidden event SFX, got: {events_muted}",
            )

            # 2) Timeline with sfxAutoSynced=True (v5.0.0+ WYSIWYG plan) — empty UI card must stay silent!
            synced_scene = {
                "id": "scene_089",
                "orderNumber": 89,
                "cleanTitle": "Şimşekli Ama Kullanıcı Boş Bıraktı",
                "matchedExcerpt": "Şimşek çaktı ve kılıçlar çarpıştı.",
                "imagePrompt": "Lightning bolt striking over clashing swords in battle",
                "startSec": 300.0,
                "durationSec": 8.0,
            }
            timeline_doc = {
                "schemaVersion": "2.0",
                "sfxAutoSynced": True,
                "scenes": [synced_scene],
            }
            self.assertTrue(
                micro_sfx.timeline_has_explicit_sfx_plan(timeline_doc, [synced_scene])
            )
            events_synced = micro_sfx.plan_event_sfx_events(
                event_library=event_lib,
                timeline_mapper=_IdentityMapper(),
                scenes=[synced_scene],
                total_timeline_sec=400.0,
                probe_duration_fn=lambda _: 4.0,
                sfx_root=sfx_root,
                explicit_sfx_plan=True,
                timeline_data=timeline_doc,
            )
            self.assertEqual(
                events_synced,
                [],
                f"sfxAutoSynced WYSIWYG timeline must NEVER inject hidden event SFX, got: {events_synced}",
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
