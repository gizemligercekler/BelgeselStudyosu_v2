#!/usr/bin/env python3
"""
v4.9.7 Isolated Python Test — render-engine/micro_sfx.py Audio-Visual SFX Harmony
Strictly uses tempfile.TemporaryDirectory(), 0 live API/LLM calls, automatic cleanup.
"""
import os
import sys
import tempfile
from pathlib import Path

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import micro_sfx  # noqa: E402


class _IdentityMapper:
    def map_narration(self, t: float) -> float:
        return float(t)


def run_tests() -> None:
    with tempfile.TemporaryDirectory(prefix="belgesel_v497_micro_sfx_") as tmp_dir:
        sfx_root = Path(tmp_dir) / "sfx-library"
        (sfx_root / "events" / "thunder_lightning").mkdir(parents=True, exist_ok=True)
        (sfx_root / "fire_crackle").mkdir(parents=True, exist_ok=True)
        (sfx_root / "rain_storm").mkdir(parents=True, exist_ok=True)

        thunder_file = sfx_root / "events" / "thunder_lightning" / "thunder_crack_rumble.mp3"
        fire_file = sfx_root / "fire_crackle" / "fire_crackle.mp3"
        rain_file = sfx_root / "rain_storm" / "rain_storm.mp3"
        for fp in (thunder_file, fire_file, rain_file):
            fp.write_bytes(b"ID3_DUMMY_SFX")

        event_library = micro_sfx.discover_event_sfx_library(sfx_root)
        assert len(event_library) >= 3, f"Expected >=3 discovered SFX rules, got {event_library}"

        # 1. Rule 1 (Anti-Hallucination): Narration mentions yağmur/ateş/şimşek,
        #    but visualPrompt & filename show dry museum statue / wooden boatmaker -> MUST REJECT.
        dry_scenes = [
            {
                "id": "dry1",
                "orderNumber": 1,
                "startSec": 0.0,
                "durationSec": 8.0,
                "cleanTitle": "Müze Heykeli",
                "matchedExcerpt": "Fırtına, yağmur, yıldırım ve ateş tanrısı hakkında eski metinler.",
                "imagePrompt": "Bronze museum statue on pedestal inside quiet dry gallery",
                "filename": "media/museum_statue.png",
            },
            {
                "id": "dry2",
                "orderNumber": 2,
                "startSec": 8.0,
                "durationSec": 8.0,
                "cleanTitle": "Kayıkçı",
                "matchedExcerpt": "Alevler ve kurban ateşi yükseldi.",
                "imagePrompt": "Carpenter carving a wooden boat in a bright dry workshop",
                "filename": "media/boatmaker.jpg",
            },
        ]
        dry_events = micro_sfx.plan_event_sfx_events(
            event_library=event_library,
            timeline_mapper=_IdentityMapper(),
            scenes=dry_scenes,
            total_timeline_sec=20.0,
            cooldown_sec=0.0,
            probe_duration_fn=lambda _p: 4.0,
        )
        physical_dry = [e for e in dry_events if e.get("concept") in ("rain", "fire", "thunder", "sea", "wind", "battle")]
        assert len(physical_dry) == 0, f"Rule 1 failed: physical SFX assigned on dry/boatmaker visuals: {physical_dry}"
        print("  [PASS] Python Rule 1 (Anti-Hallucination): dry/boatmaker visuals rejected rain/fire/thunder SFX")

        # 2. Rule 2 (Anti-Omission): Narration does NOT mention storm/lightning/fire,
        #    but atmosphereFx=atmo_v495_lightning_subtle & torch visualPrompt MUST auto-assign!
        av_scenes = [
            {
                "id": "storm1",
                "orderNumber": 3,
                "startSec": 0.0,
                "durationSec": 9.0,
                "cleanTitle": "Gece Zirvesi",
                "matchedExcerpt": "Elçi kuzey dağına sessizce ulaştı.",
                "imagePrompt": "Dark mountain ridge with bright lightning bolt in stormy night sky",
                "atmosphereFx": "atmo_v495_lightning_subtle",
                "filename": "media/storm_ridge.png",
            },
            {
                "id": "fire1",
                "orderNumber": 4,
                "startSec": 12.0,
                "durationSec": 9.0,
                "cleanTitle": "Antik Sunak",
                "matchedExcerpt": "Kayıtlar yüzyıllar boyunca korundu.",
                "imagePrompt": "Stone altar lit by burning torches and glowing embers at night",
                "filename": "media/torch_altar.png",
            },
        ]
        av_events = micro_sfx.plan_event_sfx_events(
            event_library=event_library,
            timeline_mapper=_IdentityMapper(),
            scenes=av_scenes,
            total_timeline_sec=25.0,
            cooldown_sec=0.0,
            probe_duration_fn=lambda _p: 4.0,
        )
        concepts = {e.get("concept"): os.path.basename(str(e.get("path", ""))) for e in av_events}
        assert concepts.get("thunder") == "thunder_crack_rumble.mp3", f"Expected thunder_crack_rumble.mp3, got {av_events}"
        assert concepts.get("fire") == "fire_crackle.mp3", f"Expected fire_crackle.mp3, got {av_events}"
        print("  [PASS] Python Rule 2 (Anti-Omission): auto-discovered thunder_crack_rumble.mp3 & fire_crackle.mp3 from visual/atmosphereFx")

    print("\nALL v4.9.7 PYTHON MICRO_SFX TESTS PASSED (2 checks, 0 LLM calls).")


if __name__ == "__main__":
    run_tests()
