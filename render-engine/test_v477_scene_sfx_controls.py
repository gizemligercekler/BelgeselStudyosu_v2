#!/usr/bin/env python3
"""
v4.7.7 Isolated Render-Engine Verification Test (0 Live LLM Calls, tempfile.TemporaryDirectory only)

Verifies:
  (a) `muteAutoSfx: true` suppresses automatic Event-SFX (`plan_event_sfx_events`) and
      scene-based Micro-SFX (`plan_micro_sfx_events` infographic & chapter cues aligned to
      the muted scene) while keeping other scenes intact.
  (b) `customSfx` with a valid `sfx-library/` relative path schedules at exact 0.0000s-drift
      `TimelineOffsetMapper` global time, clamps `volumeDb` to `[-30.0, -4.0]`, replaces
      automatic Event-SFX on that scene only, and silently rejects `../`, absolute paths,
      Windows drive paths, non-audio extensions, missing files, and escaping symlinks
      without crashing.
"""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

import micro_sfx  # noqa: E402
from render_v2 import TimelineOffsetMapper  # noqa: E402


def _make_mapper() -> TimelineOffsetMapper:
    # Intro = 3.0s, Chapter 2 pause of 4.0s inserted at narration t=60.0s
    return TimelineOffsetMapper(
        intro_sec=3.0,
        chapter_pause_events=[{"orig_start_sec": 60.0, "pause_sec": 4.0}],
    )


def test_mute_auto_sfx_suppresses_event_and_micro_sfx() -> None:
    with tempfile.TemporaryDirectory(prefix="v477_mute_sfx_") as tmp:
        sfx_root = Path(tmp) / "sfx-library"
        (sfx_root / "events").mkdir(parents=True, exist_ok=True)
        (sfx_root / "vulture_hawk").mkdir(parents=True, exist_ok=True)
        (sfx_root / "micro_sfx").mkdir(parents=True, exist_ok=True)

        vulture_mp3 = sfx_root / "vulture_hawk" / "vulture.mp3"
        thunder_wav = sfx_root / "events" / "thunder.wav"
        chapter_wav = sfx_root / "micro_sfx" / "chapter_boom.wav"
        infog_wav = sfx_root / "micro_sfx" / "infographic_click.wav"

        vulture_mp3.write_bytes(b"ID3-vulture-bytes")
        thunder_wav.write_bytes(b"RIFF-thunder-bytes")
        chapter_wav.write_bytes(b"RIFF-chapter-bytes")
        infog_wav.write_bytes(b"RIFF-infog-bytes")

        mapper = _make_mapper()
        scenes = [
            {
                "id": "sc-1",
                "startTime": 5.0,
                "durationSec": 12.0,
                "title": "Bozkırın Üstünde",
                "narration": "Gökyüzünde akbabalar süzülüyor ve çığlık atıyor.",
                "mediaType": "motion_graphic",
                "muteAutoSfx": True,
            },
            {
                "id": "sc-2",
                "startTime": 60.0,
                "durationSec": 12.0,
                "title": "Fırtına",
                "narration": "Gece gök gürültüsü ve şimşekler vadiyi sarstı.",
                "mediaType": "motion_graphic",
                "muteAutoSfx": False,
            },
        ]

        # 1) Event-SFX: Scene 0 is muted (vulture must NOT fire); Scene 1 is unmuted (thunder MUST fire)
        ev_lib = micro_sfx.discover_event_sfx_library(sfx_root)
        planned_events = micro_sfx.plan_event_sfx_events(
            event_library=ev_lib,
            timeline_mapper=mapper,
            scenes=scenes,
            total_timeline_sec=120.0,
            probe_duration_fn=lambda _p: 2.0,
        )
        assert len(planned_events) == 1, f"Expected exactly 1 event (scene 2 only), got {planned_events}"
        assert planned_events[0]["sceneIndex"] == 1, f"Muted scene 0 leaked into events: {planned_events}"
        assert planned_events[0]["concept"] == "thunder"
        # Exact 0-drift mapped start: 3.0s intro + 60.0s + 4.0s chapter pause = 67.0s
        assert abs(planned_events[0]["globalStartSec"] - 67.0) < 1e-4

        # 2) Micro-SFX: Scene 0 infographic & chapter cue at 5.0s must be skipped; Scene 1 cues preserved
        micro_lib = micro_sfx.discover_micro_sfx_library(sfx_root)
        planned_micro = micro_sfx.plan_micro_sfx_events(
            sfx_library=micro_lib,
            timeline_mapper=mapper,
            scenes=scenes,
            raw_chapter_titles=[
                {"title": "Bölüm 1", "startSec": 5.0},
                {"title": "Bölüm 2", "startSec": 60.0},
            ],
            total_timeline_sec=120.0,
            probe_duration_fn=lambda _p: 1.0,
        )
        # Neither chapter at 5.0s nor infographic for scene 1 (index 0) should be planned
        muted_micro = [
            ev for ev in planned_micro
            if ev.get("reason") == "infographic_scene_1"
            or (ev.get("category") == "chapter" and abs(ev.get("globalStartSec", -1.0) - mapper.map_narration(5.0)) < 0.5)
        ]
        assert not muted_micro, f"Muted scene 0 leaked into Micro-SFX: {muted_micro}"
        kept_scene2_micro = [
            ev for ev in planned_micro
            if ev.get("reason") == "infographic_scene_2" or ev.get("category") == "chapter"
        ]
        assert len(kept_scene2_micro) >= 1, f"Unmuted scene 2 Micro-SFX should remain: {planned_micro}"

    print("✓ [a] muteAutoSfx suppresses Event-SFX & scene-aligned Micro-SFX on muted scene only OK")


def test_custom_sfx_timing_clamping_and_security() -> None:
    with tempfile.TemporaryDirectory(prefix="v477_custom_sfx_") as tmp:
        tmp_path = Path(tmp)
        sfx_root = tmp_path / "sfx-library"
        outside_dir = tmp_path / "outside"
        (sfx_root / "vulture_hawk").mkdir(parents=True, exist_ok=True)
        (sfx_root / "events").mkdir(parents=True, exist_ok=True)
        outside_dir.mkdir(parents=True, exist_ok=True)

        vulture_mp3 = sfx_root / "vulture_hawk" / "vulture.mp3"
        thunder_wav = sfx_root / "events" / "thunder.wav"
        text_file = sfx_root / "events" / "notes.txt"
        outside_mp3 = outside_dir / "secret.mp3"

        vulture_mp3.write_bytes(b"ID3-vulture-bytes")
        thunder_wav.write_bytes(b"RIFF-thunder-bytes")
        text_file.write_text("not audio", encoding="utf-8")
        outside_mp3.write_bytes(b"ID3-outside-secret")

        escape_link = sfx_root / "events" / "escape.mp3"
        try:
            os.symlink(outside_mp3, escape_link)
        except OSError:
            pass

        mapper = _make_mapper()
        scenes = [
            {
                # Scene 0: Valid customSfx + volumeDb above max (-1.0 -> clamped to -4.0),
                # also has thunder narration that MUST be overridden by customSfx.
                "id": "sc-custom-ok",
                "startTime": 10.0,
                "durationSec": 10.0,
                "title": "Özel Sesli Sahne",
                "narration": "Gökyüzünde gök gürültüsü koptu.",
                "customSfx": {"path": "vulture_hawk/vulture.mp3", "label": "vulture.mp3", "volumeDb": -1.0},
            },
            {
                # Scene 1: Valid customSfx after chapter pause (t=65.0s -> 3.0 + 65.0 + 4.0 = 72.0s),
                # volumeDb below min (-55.0 -> clamped to -30.0).
                "id": "sc-custom-post-chapter",
                "startTime": 65.0,
                "durationSec": 10.0,
                "title": "Bölüm 2 Özel Ses",
                "narration": "Sakin anlatım.",
                "customSfx": {"path": "events/thunder.wav", "volumeDb": -55.0},
            },
            {
                # Scene 2: Traversal attack -> silently ignored
                "id": "sc-attack-traversal",
                "startTime": 80.0,
                "durationSec": 8.0,
                "narration": "Sakin.",
                "customSfx": {"path": "../outside/secret.mp3"},
            },
            {
                # Scene 3: Absolute path -> silently ignored
                "id": "sc-attack-abs",
                "startTime": 90.0,
                "durationSec": 8.0,
                "narration": "Sakin.",
                "customSfx": {"path": str(outside_mp3)},
            },
            {
                # Scene 4: Non-audio extension + Windows drive + escaping symlink -> silently ignored
                "id": "sc-attack-ext",
                "startTime": 100.0,
                "durationSec": 8.0,
                "narration": "Sakin.",
                "customSfx": {"path": "events/notes.txt"},
            },
            {
                "id": "sc-attack-symlink",
                "startTime": 110.0,
                "durationSec": 8.0,
                "narration": "Sakin.",
                "customSfx": {"path": "events/escape.mp3"},
            },
        ]

        # Direct security helper assertions
        assert micro_sfx.resolve_safe_sfx_library_path(sfx_root, "../outside/secret.mp3") is None
        assert micro_sfx.resolve_safe_sfx_library_path(sfx_root, str(outside_mp3)) is None
        assert micro_sfx.resolve_safe_sfx_library_path(sfx_root, "C:\\Windows\\win.ini") is None
        assert micro_sfx.resolve_safe_sfx_library_path(sfx_root, "events/notes.txt") is None
        assert micro_sfx.resolve_safe_sfx_library_path(sfx_root, "events/escape.mp3") is None
        assert micro_sfx.resolve_safe_sfx_library_path(sfx_root, "events/nonexistent.mp3") is None
        assert micro_sfx.resolve_safe_sfx_library_path(sfx_root, "vulture_hawk/vulture.mp3") == vulture_mp3.resolve()

        planned_custom, overridden_indices = micro_sfx.plan_scene_custom_sfx_events(
            sfx_root=sfx_root,
            timeline_mapper=mapper,
            scenes=scenes,
            total_timeline_sec=140.0,
            probe_duration_fn=lambda _p: 3.0,
            probe_has_audio_fn=lambda _p: True,
        )

        assert len(planned_custom) == 2, f"Only 2 safe customSfx scenes should plan, got {planned_custom}"
        assert overridden_indices == {0, 1}, f"Expected overridden indices {{0, 1}}, got {overridden_indices}"

        ev0, ev1 = planned_custom[0], planned_custom[1]
        # Scene 0 global time = 3.0 intro + 10.0 = 13.0s; volumeDb clamped to -4.0
        assert abs(ev0["globalStartSec"] - 13.0) < 1e-4, f"Unexpected global start: {ev0}"
        assert ev0["effectiveDb"] == -4.0, f"volumeDb should clamp to -4.0, got {ev0['effectiveDb']}"
        assert ev0["path"] == vulture_mp3.resolve()

        # Scene 1 global time = 3.0 intro + 65.0 + 4.0 chapter pause = 72.0s; volumeDb clamped to -30.0
        assert abs(ev1["globalStartSec"] - 72.0) < 1e-4, f"Unexpected global start after chapter pause: {ev1}"
        assert ev1["effectiveDb"] == -30.0, f"volumeDb should clamp to -30.0, got {ev1['effectiveDb']}"
        assert ev1["path"] == thunder_wav.resolve()

        # Verify automatic Event-SFX skips overridden scene 0 (no duplicate thunder on top of custom vulture)
        ev_lib = micro_sfx.discover_event_sfx_library(sfx_root)
        auto_events = micro_sfx.plan_event_sfx_events(
            event_library=ev_lib,
            timeline_mapper=mapper,
            scenes=scenes,
            total_timeline_sec=140.0,
            overridden_scene_indices=overridden_indices,
            probe_duration_fn=lambda _p: 2.0,
        )
        assert not any(ev["sceneIndex"] == 0 for ev in auto_events), (
            f"Overridden scene 0 must not also trigger automatic Event-SFX: {auto_events}"
        )

    print("✓ [b] customSfx 0-drift timing + volumeDb clamp [-30..-4] + auto override + traversal confinement OK")


def test_scene_sfx_volume_db_override_and_clamp() -> None:
    with tempfile.TemporaryDirectory(prefix="v481_sfx_volume_db_") as tmp:
        sfx_root = Path(tmp) / "sfx-library"
        (sfx_root / "events").mkdir(parents=True, exist_ok=True)
        (sfx_root / "vulture_hawk").mkdir(parents=True, exist_ok=True)

        thunder_wav = sfx_root / "events" / "thunder.wav"
        wolf_mp3 = sfx_root / "events" / "wolf.mp3"
        vulture_mp3 = sfx_root / "vulture_hawk" / "vulture.mp3"
        thunder_wav.write_bytes(b"RIFF-thunder-bytes")
        wolf_mp3.write_bytes(b"ID3-wolf-bytes")
        vulture_mp3.write_bytes(b"ID3-vulture-bytes")

        mapper = _make_mapper()
        scenes = [
            {
                # Scene 0: Automatic Event-SFX with explicit sfxVolumeDb = -10.0 (exact applied)
                "id": "sc-auto-vol-exact",
                "startTime": 5.0,
                "durationSec": 10.0,
                "title": "Fırtına Başlıyor",
                "narration": "Gece gök gürültüsü vadiyi inletti.",
                "sfxVolumeDb": -10.0,
            },
            {
                # Scene 1: Automatic Event-SFX with out-of-range sfxVolumeDb = +3.0 -> clamped to -4.0
                # (spaced >45s after scene 0 so cooldown passes)
                "id": "sc-auto-vol-high",
                "startTime": 65.0,
                "durationSec": 10.0,
                "title": "Bozkır Gecesi",
                "narration": "Uzakta kurtlar uludu.",
                "sfxVolumeDb": 3.0,
            },
            {
                # Scene 2: Automatic Event-SFX with out-of-range sfxVolumeDb = -48.0 -> clamped to -30.0
                "id": "sc-auto-vol-low",
                "startTime": 125.0,
                "durationSec": 10.0,
                "title": "Yüksek Tepeler",
                "narration": "Gökyüzünde akbabalar süzülüyor.",
                "sfxVolumeDb": -48.0,
            },
            {
                # Scene 3: customSfx without volumeDb falls back to scene sfxVolumeDb (-12.0)
                "id": "sc-custom-fallback-vol",
                "startTime": 140.0,
                "durationSec": 8.0,
                "title": "Özel Ses Fallback",
                "narration": "Sakin anlatım.",
                "sfxVolumeDb": -12.0,
                "customSfx": {"path": "events/thunder.wav", "label": "thunder.wav"},
            },
        ]

        # Direct helper checks
        assert micro_sfx.extract_scene_sfx_volume_db({"sfxVolumeDb": -14}) == -14.0
        assert micro_sfx.extract_scene_sfx_volume_db({"sfxVolumeDb": 5}) == -4.0
        assert micro_sfx.extract_scene_sfx_volume_db({"sfxVolumeDb": -99}) == -30.0
        assert micro_sfx.extract_scene_sfx_volume_db({"sfxVolumeDb": None}) is None
        assert micro_sfx.extract_scene_sfx_volume_db({}) is None

        planned_custom, overridden = micro_sfx.plan_scene_custom_sfx_events(
            sfx_root=sfx_root,
            timeline_mapper=mapper,
            scenes=scenes,
            total_timeline_sec=180.0,
            probe_duration_fn=lambda _p: 2.0,
            probe_has_audio_fn=lambda _p: True,
        )
        assert len(planned_custom) == 1
        assert planned_custom[0]["sceneIndex"] == 3
        assert planned_custom[0]["effectiveDb"] == -12.0, (
            f"customSfx without volumeDb should fall back to sfxVolumeDb=-12.0, got {planned_custom[0]}"
        )

        ev_lib = micro_sfx.discover_event_sfx_library(sfx_root)
        planned_events = micro_sfx.plan_event_sfx_events(
            event_library=ev_lib,
            timeline_mapper=mapper,
            scenes=scenes,
            total_timeline_sec=180.0,
            overridden_scene_indices=overridden,
            probe_duration_fn=lambda _p: 2.0,
        )
        by_scene = {ev["sceneIndex"]: ev for ev in planned_events}
        assert set(by_scene.keys()) == {0, 1, 2}, f"Expected scenes 0,1,2 planned, got {planned_events}"
        assert by_scene[0]["effectiveDb"] == -10.0, f"Expected exact -10.0 dB, got {by_scene[0]}"
        assert by_scene[1]["effectiveDb"] == -4.0, f"Expected clamped -4.0 dB, got {by_scene[1]}"
        assert by_scene[2]["effectiveDb"] == -30.0, f"Expected clamped -30.0 dB, got {by_scene[2]}"
        # Exact 0.0000s drift check after chapter pause (t=65 -> 3 + 65 + 4 = 72.0s)
        assert abs(by_scene[1]["globalStartSec"] - 72.0) < 1e-4

    print("✓ [c] v4.8.1 sfxVolumeDb exact override + [-30..-4] dB clamp on auto Event-SFX & customSfx fallback OK")


def main() -> None:
    test_mute_auto_sfx_suppresses_event_and_micro_sfx()
    test_custom_sfx_timing_clamping_and_security()
    test_scene_sfx_volume_db_override_and_clamp()
    print("\n✅ ALL v4.7.7 + v4.8.1 Python render-engine SFX control tests PASSED (temp cleaned).")


if __name__ == "__main__":
    main()
