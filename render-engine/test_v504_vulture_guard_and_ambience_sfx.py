#!/usr/bin/env python3
"""
Belgesel Stüdyosu v5.0.4 — İzole 0-LLM Test:
1. `vulture_hawk` (`vulture.mp3`) sıkı görsel yırtıcı kuş kalkanı:
   - Sahne #65 ("Karmel Dağı'nda İki Taş Sunak" — alevli taş sunak, rocky Mount Carmel, 0 kuş)
     sahnesinde `vulture.mp3` KESİNLİKLE reddedilir.
   - "dağ, tepe, kaya, çöl, kurban, sunak, ölüm, vadi, gökyüzü" gibi genel kelimeler,
     yalnızca anlatımda geçen "akbaba", olumsuzlanan ("no vultures" / "0 kuş") veya
     taş kabartma ("akbaba kabartması") sahneleri `vulture.mp3` tetikleyemez.
   - Yalnızca sahne görseli açıkça canlı bir yırtıcı kuş (`akbaba`, `kartal`, `şahin`,
     `atmaca`, `yırtıcı kuş`, `vulture`, `hawk`, `eagle`, `falcon`, `bird of prey`,
     `circling birds`) içeriyorsa `vulture.mp3` izin verilir.
2. `sfx-library/ambience/` gerçek MP3 fallback:
   - `fire_crackle/`, `wind_desert/`, `water_river/`, `temple_ambience/`, `crowd_ritual/`,
     `rain_storm/` klasörleri yalnızca `.gitkeep` içerdiğinde (boşken), `discover_event_sfx_library`
     ve `plan_event_sfx_events` otomatik olarak `sfx-library/ambience/` içindeki gerçek seslere
     (`fire.mp3`, `rain.mp3`, `wind.mp3`, `sea.mp3`, `river.mp3`, `temple.mp3`, `crowd.mp3`)
     düşer — böylece Sahne #65 ateşli sunakta akbaba yerine gerçek `ambience/fire.mp3` çalar.
   - Özel alt klasörde gerçek `.mp3` varsa o her zaman `ambience/` fallback'inden önce gelir.

Tüm dosyalar yalnızca `tempfile.TemporaryDirectory()` içinde oluşturulur ve çıkışta silinir.
"""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

from micro_sfx import (  # noqa: E402
    confirm_raptor_concept_in_visual,
    discover_event_sfx_library,
    plan_event_sfx_events,
)


class _IdentityMapper:
    def map_narration(self, t: float) -> float:
        return float(t)


def _touch_dummy_mp3(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Non-empty valid-looking header bytes (file size > 0; duration mocked via probe_duration_fn)
    path.write_bytes(b"ID3\x03\x00\x00\x00\x00\x00\x20" + b"\x00" * 128)


def _touch_gitkeep(dir_path: Path) -> None:
    dir_path.mkdir(parents=True, exist_ok=True)
    (dir_path / ".gitkeep").write_text("", encoding="utf-8")


def test_scene_65_mount_carmel_rejects_vulture_and_uses_ambience_fire() -> None:
    with tempfile.TemporaryDirectory(prefix="v504_carmel_") as tmp:
        sfx_root = Path(tmp) / "sfx-library"
        # Gerçek üretim düzenini birebir taklit et:
        # vulture_hawk/vulture.mp3 dolu, fire_crackle/ sadece .gitkeep, ambience/fire.mp3 gerçek dosya
        _touch_dummy_mp3(sfx_root / "vulture_hawk" / "vulture.mp3")
        _touch_gitkeep(sfx_root / "fire_crackle")
        _touch_gitkeep(sfx_root / "wind_desert")
        _touch_gitkeep(sfx_root / "water_river")
        _touch_gitkeep(sfx_root / "temple_ambience")
        _touch_gitkeep(sfx_root / "crowd_ritual")
        _touch_dummy_mp3(sfx_root / "ambience" / "fire.mp3")
        _touch_dummy_mp3(sfx_root / "ambience" / "wind.mp3")

        library = discover_event_sfx_library(sfx_root)
        concepts = {entry["concept"]: Path(entry["path"]).relative_to(sfx_root).as_posix() for entry in library}

        assert concepts.get("vulture") == "vulture_hawk/vulture.mp3", f"Beklenmeyen vulture yolu: {concepts}"
        assert concepts.get("fire") == "ambience/fire.mp3", f"fire_crackle boşken ambience/fire.mp3 beklenirdi: {concepts}"
        assert concepts.get("wind") == "ambience/wind.mp3", f"wind_desert boşken ambience/wind.mp3 beklenirdi: {concepts}"

        scene_65 = {
            "id": "scene_065",
            "orderNumber": 65,
            "mediaType": "ai_image",
            "startSec": 420.0,
            "durationSec": 9.5,
            "cleanTitle": "Karmel Dağı'nda İki Taş Sunak",
            "matchedExcerpt": (
                "Karmel Dağı'nın kayalık tepesinde iki taş sunak yükselir. "
                "Kurban ateşi ve yükselen alevler vadiye yayılırken gökyüzü sessizdir."
            ),
            "imagePrompt": (
                "Cinematic photorealistic wide shot of two ancient stone altars on rocky Mount Carmel summit "
                "with roaring flames and glowing embers rising from the altar under dramatic sky, strictly no birds"
            ),
            "filename": "scene_065_mount_carmel_stone_altar.png",
        }

        events = plan_event_sfx_events(
            event_library=library,
            timeline_mapper=_IdentityMapper(),
            scenes=[scene_65],
            total_timeline_sec=600.0,
            cooldown_sec=0.0,
            probe_duration_fn=lambda _p: 8.0,
            sfx_root=sfx_root,
        )

        assert len(events) == 1, f"Sahne #65 için tam 1 ateş SFX beklenirdi, gelen: {events}"
        chosen = events[0]
        chosen_rel = Path(chosen["path"]).relative_to(sfx_root).as_posix()
        assert chosen["concept"] != "vulture", f"HATA: Sahne #65'te vulture tetiklendi! {chosen}"
        assert "vulture" not in chosen_rel.lower(), f"HATA: vulture.mp3 seçildi! {chosen_rel}"
        assert chosen["concept"] == "fire", f"Ateş konsepti beklenirdi, gelen: {chosen}"
        assert chosen_rel == "ambience/fire.mp3", f"ambience/fire.mp3 fallback beklenirdi, gelen: {chosen_rel}"


def test_vulture_guard_blocks_generic_words_negation_depiction_and_narration_only() -> None:
    with tempfile.TemporaryDirectory(prefix="v504_vulture_block_") as tmp:
        sfx_root = Path(tmp) / "sfx-library"
        _touch_dummy_mp3(sfx_root / "vulture_hawk" / "vulture.mp3")
        library = discover_event_sfx_library(sfx_root)

        forbidden_scenes = [
            {
                "id": "sc_generic_tr",
                "orderNumber": 1,
                "mediaType": "ai_image",
                "startSec": 10.0,
                "durationSec": 8.0,
                "cleanTitle": "Dağ, Tepe, Kaya, Çöl ve Sunak",
                "matchedExcerpt": "Dağ tepesinde kaya, çöl, kurban, sunak, ölüm, vadi ve gökyüzü.",
                "imagePrompt": "Rocky mountain summit, desert cliff, stone altar, ancient valley and dramatic sky at dusk",
                "filename": "scene_01_mountain_altar.png",
            },
            {
                "id": "sc_narration_only",
                "orderNumber": 2,
                "mediaType": "ai_image",
                "startSec": 80.0,
                "durationSec": 8.0,
                "cleanTitle": "Vadi Sessizliği",
                "matchedExcerpt": "Gökyüzünde akbabalar ve kartallar dolaşıyormuş gibi anlatılır.",
                "imagePrompt": "Empty ancient desert canyon ruins at sunset, warm golden light, quiet sandstone walls",
                "filename": "scene_02_empty_canyon.png",
            },
            {
                "id": "sc_negated_raptor",
                "orderNumber": 3,
                "mediaType": "ai_image",
                "startSec": 160.0,
                "durationSec": 8.0,
                "cleanTitle": "Kuşsuz Zirve",
                "matchedExcerpt": "Karmel Dağı sessizdi.",
                "imagePrompt": "Rocky Mount Carmel summit with two stone altars, no vultures, no eagles, 0 kuş in the sky",
                "filename": "scene_03_summit.png",
            },
            {
                "id": "sc_stone_relief_vulture",
                "orderNumber": 4,
                "mediaType": "ai_image",
                "startSec": 240.0,
                "durationSec": 8.0,
                "cleanTitle": "Göbeklitepe Akbaba Kabartması",
                "matchedExcerpt": "T biçimli taş sütundaki akbaba kabartması ölümü simgeler.",
                "imagePrompt": "Close-up museum lighting of carved limestone T-pillar relief depicting a vulture motif in stone",
                "filename": "scene_04_vulture_relief.png",
            },
        ]

        events = plan_event_sfx_events(
            event_library=library,
            timeline_mapper=_IdentityMapper(),
            scenes=forbidden_scenes,
            total_timeline_sec=400.0,
            cooldown_sec=0.0,
            probe_duration_fn=lambda _p: 6.0,
            sfx_root=sfx_root,
        )
        assert events == [], f"Yasak sahnelerin hiçbirinde vulture tetiklenmemeliydi, gelen: {events}"

        # Yardımcı fonksiyonu da doğrudan kontrol et
        assert confirm_raptor_concept_in_visual("rocky Mount Carmel stone altar sacrifice death sky")[0] is False
        assert confirm_raptor_concept_in_visual("no vultures, without eagles, zero hawks")[0] is False
        assert confirm_raptor_concept_in_visual("carved vulture stone relief on ancient pillar")[0] is False


def test_vulture_allowed_only_when_visual_explicitly_shows_live_raptor() -> None:
    with tempfile.TemporaryDirectory(prefix="v504_vulture_allow_") as tmp:
        sfx_root = Path(tmp) / "sfx-library"
        _touch_dummy_mp3(sfx_root / "vulture_hawk" / "vulture.mp3")
        library = discover_event_sfx_library(sfx_root)

        positive_prompts = [
            "Wide desert sky with circling vultures soaring above ancient cliffs",
            "Gökyüzünde süzülen akbaba ve geniş vadi manzarası",
            "Dramatic telephoto shot of a golden eagle diving over high mountain crags",
            "Cinematography of a hawk gliding silently over sun-baked canyon",
            "Circling birds of prey silhouetted against amber evening clouds",
        ]
        for prompt in positive_prompts:
            ok, matched = confirm_raptor_concept_in_visual(prompt)
            assert ok is True and matched, f"Açık yırtıcı görseli onaylanmalıydı: {prompt}"

        raptor_scenes = [
            {
                "id": "sc_vulture_en",
                "orderNumber": 10,
                "mediaType": "ai_video",
                "startSec": 10.0,
                "durationSec": 7.5,
                "cleanTitle": "Vadi Üzerinde Süzülen Akbabalar",
                "matchedExcerpt": "Sıcak rüzgarlarda yüksekten süzülen yırtıcılar.",
                "imagePrompt": "Aerial documentary shot of circling vultures gliding in thermals above dry valley",
                "filename": "scene_10_circling_vultures.mp4",
            },
            {
                "id": "sc_vulture_tr",
                "orderNumber": 20,
                "mediaType": "ai_image",
                "startSec": 120.0,
                "durationSec": 8.0,
                "cleanTitle": "Gökyüzünde Akbaba",
                "matchedExcerpt": "Sessiz bir bekleyiş.",
                "imagePrompt": "Kızıl ufukta kanatlarını açmış süzülen akbaba silüeti, belgesel fotoğrafçılığı",
                "filename": "scene_20_akbaba.png",
            },
        ]

        events = plan_event_sfx_events(
            event_library=library,
            timeline_mapper=_IdentityMapper(),
            scenes=raptor_scenes,
            total_timeline_sec=300.0,
            cooldown_sec=45.0,
            probe_duration_fn=lambda _p: 6.0,
            sfx_root=sfx_root,
        )
        assert len(events) == 2, f"Açık yırtıcı görselli 2 sahne de vulture.mp3 almalıydı, gelen: {events}"
        for ev in events:
            assert ev["concept"] == "vulture"
            assert Path(ev["path"]).name == "vulture.mp3"


def test_ambience_folder_fallback_and_dedicated_precedence() -> None:
    with tempfile.TemporaryDirectory(prefix="v504_ambience_all_") as tmp:
        sfx_root = Path(tmp) / "sfx-library"
        # Tüm özel klasörler boş (.gitkeep)
        for sub in ("fire_crackle", "wind_desert", "water_river", "temple_ambience", "crowd_ritual", "rain_storm"):
            _touch_gitkeep(sfx_root / sub)

        # ambience/ altında gerçek MP3 dosyaları
        for fname in ("fire.mp3", "rain.mp3", "wind.mp3", "sea.mp3", "river.mp3", "temple.mp3", "crowd.mp3"):
            _touch_dummy_mp3(sfx_root / "ambience" / fname)

        lib_fallback = discover_event_sfx_library(sfx_root)
        by_concept = {e["concept"]: Path(e["path"]).relative_to(sfx_root).as_posix() for e in lib_fallback}

        assert by_concept.get("fire") == "ambience/fire.mp3", by_concept
        assert by_concept.get("rain") == "ambience/rain.mp3", by_concept
        assert by_concept.get("wind") == "ambience/wind.mp3", by_concept
        assert by_concept.get("sea") in ("ambience/sea.mp3", "ambience/river.mp3"), by_concept
        assert by_concept.get("temple") == "ambience/temple.mp3", by_concept
        assert by_concept.get("battle") == "ambience/crowd.mp3", by_concept
        assert "vulture" not in by_concept, f"ambience/ asla vulture üretmemeli: {by_concept}"

        # Şimdi fire_crackle/ içine gerçek dosya eklenince öncelik fire_crackle/ olmalı
        _touch_dummy_mp3(sfx_root / "fire_crackle" / "real_fire_crackle.mp3")
        lib_dedicated = discover_event_sfx_library(sfx_root)
        by_concept_ded = {e["concept"]: Path(e["path"]).relative_to(sfx_root).as_posix() for e in lib_dedicated}
        assert by_concept_ded.get("fire") == "fire_crackle/real_fire_crackle.mp3", by_concept_ded


def main() -> None:
    tests = [
        test_scene_65_mount_carmel_rejects_vulture_and_uses_ambience_fire,
        test_vulture_guard_blocks_generic_words_negation_depiction_and_narration_only,
        test_vulture_allowed_only_when_visual_explicitly_shows_live_raptor,
        test_ambience_folder_fallback_and_dedicated_precedence,
    ]
    for fn in tests:
        fn()
        print(f"[PASS] {fn.__name__}")
    print(f"ALL {len(tests)} v5.0.4 PYTHON TESTS PASSED (0 live LLM, isolated tmpdir).")


if __name__ == "__main__":
    main()
