#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v2 — v4.4-B Isolated Test Suite (`sfx-library/events/` Olay Sesleri)
--------------------------------------------------------------------------------------
Kurallar:
  - YALNIZCA os.tmpdir() (%TEMP% / /tmp) altinda calisir ve `finally` blogunda temizlenir.
  - 0 canli LLM / API cagrisi.
  - `projects/gobeklitepe_belgeseli/` ve `media-library/` dosyalarina ASLA dokunmaz.
  - Test fixture WAV dosyalari YALNIZCA gecici test dizininde uretilir.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import wave

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

import micro_sfx  # noqa: E402
import render_v2  # noqa: E402


def _write_test_fixture_wav(
    out_path: Path,
    duration_sec: float,
    freq_hz: float = 440.0,
    amplitude: float = 0.25,
    sample_rate: int = 48000,
    envelope: str = "flat",
) -> None:
    """Creates a tiny deterministic test-fixture WAV strictly inside os.tmpdir()."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    n_samples = max(1, int(round(duration_sec * sample_rate)))
    frames = bytearray()
    for i in range(n_samples):
        t = i / float(sample_rate)
        env = 1.0
        if envelope == "pulse":
            env = math.exp(-t * 3.5)
        sample = amplitude * env * math.sin(2.0 * math.pi * freq_hz * t)
        val = max(-32767, min(32767, int(round(sample * 32767.0))))
        frames.extend(struct.pack("<hh", val, val))
    with wave.open(str(out_path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(frames))


def _write_test_fixture_png(ffmpeg_bin: str, out_path: Path, color: str) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        [
            ffmpeg_bin,
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            f"color=c={color}:s=1920x1080:d=0.1",
            "-frames:v",
            "1",
            str(out_path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0 or not out_path.exists():
        raise RuntimeError(f"Test PNG fixture creation failed: {proc.stderr}")


def _measure_window_rms_db(ffmpeg_bin: str, media_path: Path, start_sec: float, dur_sec: float) -> float:
    proc = subprocess.run(
        [
            ffmpeg_bin,
            "-hide_banner",
            "-nostats",
            "-ss",
            f"{start_sec:.4f}",
            "-t",
            f"{dur_sec:.4f}",
            "-i",
            str(media_path),
            "-vn",
            "-af",
            "volumedetect",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    m = re.search(r"mean_volume:\s*([+-]?\d+(?:\.\d+)?)\s*dB", proc.stderr)
    if not m:
        raise RuntimeError(f"Could not parse mean_volume from ffmpeg stderr:\n{proc.stderr}")
    return float(m.group(1))


def _measure_true_peak_dbtp(ffmpeg_bin: str, media_path: Path) -> float:
    proc = subprocess.run(
        [
            ffmpeg_bin,
            "-hide_banner",
            "-nostats",
            "-i",
            str(media_path),
            "-vn",
            "-af",
            "ebur128=peak=true",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    matches = re.findall(r"Peak:\s*([+-]?\d+(?:\.\d+)?)\s*dBFS", proc.stderr)
    if not matches:
        raise RuntimeError(f"Could not parse True-Peak from ebur128 stderr:\n{proc.stderr}")
    return float(matches[-1])


def run_tests() -> None:
    tmp_root = Path(tempfile.mkdtemp(prefix="v44b_event_sfx_"))
    try:
        print(f"\n=== v4.4-B Event SFX Isolated Test Suite (tmp={tmp_root}) ===\n", flush=True)
        ffmpeg_bin, _ffprobe_bin = render_v2.check_ffmpeg()

        # -------------------------------------------------------------------
        # TEST 1: Missing & empty `sfx-library/events/` graceful skip
        # -------------------------------------------------------------------
        empty_lib = tmp_root / "empty_sfx_library"
        empty_lib.mkdir(parents=True, exist_ok=True)
        assert micro_sfx.discover_event_sfx_library(empty_lib) == []
        (empty_lib / "events").mkdir(parents=True, exist_ok=True)
        assert micro_sfx.discover_event_sfx_library(empty_lib) == []
        skip_log = micro_sfx.format_event_sfx_log(enabled=True, ready_count=0, planned_count=0)
        assert skip_log == "[EVENT_SFX] 0 local event files -> skipped gracefully", f"Unexpected log: {skip_log}"
        print("PASS [1/5]: Empty/missing sfx-library/events/ graceful skip verified", flush=True)

        # -------------------------------------------------------------------
        # TEST 2: Real local discovery in `events/` & isolation from Micro-SFX 4 categories
        # -------------------------------------------------------------------
        sfx_lib = tmp_root / "sfx_library"
        events_dir = sfx_lib / "events"
        events_dir.mkdir(parents=True, exist_ok=True)
        _write_test_fixture_wav(events_dir / "vulture.wav", 1.2, freq_hz=760.0, amplitude=0.85, envelope="pulse")
        _write_test_fixture_wav(events_dir / "ezan.wav", 1.5, freq_hz=520.0, amplitude=0.85, envelope="pulse")
        _write_test_fixture_wav(events_dir / "church_bell.wav", 1.2, freq_hz=640.0, amplitude=0.85, envelope="pulse")
        _write_test_fixture_wav(events_dir / "synagogue.wav", 1.2, freq_hz=410.0, amplitude=0.85, envelope="pulse")

        discovered_events = micro_sfx.discover_event_sfx_library(sfx_lib)
        concepts = {e["concept"] for e in discovered_events}
        assert concepts == {"vulture", "ezan", "church_bell", "synagogue"}, f"Got concepts: {concepts}"

        # Ensure `events/church_bell.wav` is NEVER misclassified into generic Micro-SFX `chapter` (`bell` keyword)!
        micro_discovered = micro_sfx.discover_micro_sfx_library(sfx_lib)
        assert micro_discovered == {}, f"events/ files must NEVER leak into Micro-SFX categories, got: {micro_discovered}"
        print("PASS [2/5]: Local events/ discovery (4 files) & strict isolation from Micro-SFX verified", flush=True)

        # -------------------------------------------------------------------
        # TEST 3: Negative-Context Shield (TR + EN) vs Concrete Positive Match
        # -------------------------------------------------------------------
        by_concept = {e["concept"]: tuple(e["terms"]) for e in discovered_events}

        # Negative sentences that MUST NOT trigger
        neg_cases = [
            ("ezan", "O donemde ne bir cami var ne bir kilise, ne de bir sinagog."),
            ("church_bell", "O donemde ne bir cami var ne bir kilise, ne de bir sinagog."),
            ("synagogue", "O donemde ne bir cami var ne bir kilise, ne de bir sinagog."),
            ("ezan", "Bu neolitik cografyada cami yok, kilise yok, sinagog yok."),
            ("church_bell", "Bu neolitik cografyada cami yok, kilise yok, sinagog yok."),
            ("synagogue", "Bu neolitik cografyada cami yok, kilise yok, sinagog yok."),
            ("ezan", "Camisiz ve kilisesiz kadim bir cagdan soz ediyoruz."),
            ("church_bell", "Kilise henuz insa edilmemis, canlar calinmadi."),
            ("vulture", "Tepenin uzerinde hic akbaba yoktu ve akbaba gorulmedi."),
            ("ezan", "There was no mosque and without a church in that prehistoric era."),
            ("church_bell", "There was no mosque and without a church in that prehistoric era."),
        ]
        for concept, sentence in neg_cases:
            matched, _, term = micro_sfx.match_event_in_text(sentence, by_concept[concept])
            assert not matched, f"Negative-context shield FAILED for '{concept}' on '{sentence}' (matched='{term}')"

        # Positive concrete sentences that MUST trigger
        pos_cases = [
            ("vulture", "Gokyuzunde dev bir akbaba kanatlarini acti ve taslarin uzerinde suzuldu."),
            ("ezan", "Sabahin ilk isiklarinda uzaklardan ezan sesi yukseldi."),
            ("church_bell", "Uzak tepedeki eski kilise canlari calmaya basladi."),
            ("synagogue", "Tarihi sinagog avlusunda shofar sesi yankilandi."),
            # Contrast clause: negated mosque, positive vulture after 'ama'
            ("vulture", "Burada cami yoktu ama gokyuzunde bir akbaba kanatlarini acti."),
        ]
        for concept, sentence in pos_cases:
            matched, _, term = micro_sfx.match_event_in_text(sentence, by_concept[concept])
            assert matched, f"Expected positive match for '{concept}' on '{sentence}'"

        # In contrast clause, 'cami yoktu' must STILL be blocked!
        contrast_ezan, _, _ = micro_sfx.match_event_in_text(
            "Burada cami yoktu ama gokyuzunde bir akbaba kanatlarini acti.",
            by_concept["ezan"],
        )
        assert not contrast_ezan, "Negated clause before 'ama' must stay blocked!"
        print("PASS [3/5]: Negative-context shield (TR+EN) & positive concrete matching verified", flush=True)

        # -------------------------------------------------------------------
        # TEST 4: Max 1/scene + >=45.0s Cooldown + -27.0 dB + TimelineOffsetMapper 0.0000s drift
        # -------------------------------------------------------------------
        mapper = render_v2.TimelineOffsetMapper(
            intro_sec=2.0,
            intro_placement="after_hook",
            hook_end_orig_sec=15.0,
            chapter_pause_events=[
                {"orig_start_sec": 50.0, "pause_sec": 3.0, "scene_index": 3, "chapter_title": "BOLUM 2"}
            ],
        )
        unit_scenes = [
            # Scene 0 (orig 0.0s): negative context -> MUST NOT trigger!
            {
                "orderNumber": 1,
                "startSec": 0.0,
                "durationSec": 15.0,
                "cleanTitle": "Tapinaklardan Once",
                "text": "On iki bin yil once ne bir cami var ne bir kilise, ne de bir sinagog.",
            },
            # Scene 1 (orig 15.0s -> mapped 15.0 + 2.0 = 17.0000s): mentions BOTH vulture & ezan -> MAX 1/scene (vulture earliest!)
            {
                "orderNumber": 2,
                "startSec": 15.0,
                "durationSec": 25.0,
                "cleanTitle": "Tas Kabartma",
                "text": "Gokyuzunde bir akbaba kanatlarini acti; yuzyillar sonra ayni vadide ezan sesi duyulacakti.",
            },
            # Scene 2 (orig 40.0s -> mapped 40.0 + 2.0 = 42.0000s): delta 25.0s < 45.0s -> BLOCKED by cooldown!
            {
                "orderNumber": 3,
                "startSec": 40.0,
                "durationSec": 10.0,
                "cleanTitle": "Sabah Vakiti",
                "text": "Minareden sabah ezan sesi yukseldi.",
            },
            # Scene 3 (orig 50.0s -> mapped 50.0 + 2.0 + 3.0 = 55.0000s): delta 38.0s < 45.0s -> BLOCKED by cooldown!
            {
                "orderNumber": 4,
                "startSec": 50.0,
                "durationSec": 10.0,
                "cleanTitle": "Eski Katedral",
                "text": "Tarihi kilise canlari caldi.",
            },
            # Scene 4 (orig 60.0s -> mapped 60.0 + 2.0 + 3.0 = 65.0000s): delta 48.0s >= 45.0s -> ALLOWED!
            {
                "orderNumber": 5,
                "startSec": 60.0,
                "durationSec": 15.0,
                "cleanTitle": "Uzak Yanki",
                "text": "Aksamustu vadide ezan sesi yankilandi.",
            },
        ]

        planned = micro_sfx.plan_event_sfx_events(
            event_library=discovered_events,
            timeline_mapper=mapper,
            scenes=unit_scenes,
            total_timeline_sec=80.0,
        )
        assert len(planned) == 2, f"Expected exactly 2 cooldown-filtered events, got {planned}"
        assert planned[0]["concept"] == "vulture"
        assert planned[0]["sceneIndex"] == 1
        assert abs(planned[0]["globalStartSec"] - 17.0) < 1e-4, f"Expected 17.0000s drift=0, got {planned[0]}"
        assert planned[0]["effectiveDb"] == -27.0

        assert planned[1]["concept"] == "ezan"
        assert planned[1]["sceneIndex"] == 4
        assert abs(planned[1]["globalStartSec"] - 65.0) < 1e-4, f"Expected 65.0000s drift=0, got {planned[1]}"
        assert planned[1]["effectiveDb"] == -27.0

        gap = planned[1]["globalStartSec"] - planned[0]["globalStartSec"]
        assert gap >= micro_sfx.EVENT_SFX_COOLDOWN_SEC - 1e-4, f"Cooldown violated: gap={gap}"
        print(
            f"PASS [4/5]: Max 1/scene + >=45.0s cooldown (gap={gap:.1f}s) + -27.0dB + 0.0000s drift verified",
            flush=True,
        )

        # -------------------------------------------------------------------
        # TEST 5: E2E render_v2.py with empty events/ vs vulture.wav + ezan.wav
        # -------------------------------------------------------------------
        proj_dir = tmp_root / "project_event_demo"
        proj_dir.mkdir(parents=True, exist_ok=True)
        # Segmented narrator fixture: active speech in [1.5..4.5s] and [6.5..10.0s],
        # with quiet narrator pauses at Scene 1 onset [0.0..1.4s] and Scene 2 onset [4.8..6.4s]
        # so the subtle -27.0 dB Event SFX is unambiguously measurable under -14.0 LUFS mastering.
        narr_path = proj_dir / "narrator.wav"
        sr = 48000
        n_total = int(round(10.0 * sr))
        narr_frames = bytearray()
        for i in range(n_total):
            t = i / float(sr)
            active = (1.5 <= t <= 4.5) or (6.5 <= t <= 10.0)
            amp = 0.25 if active else 0.0
            sample = amp * math.sin(2.0 * math.pi * 220.0 * t)
            val = max(-32767, min(32767, int(round(sample * 32767.0))))
            narr_frames.extend(struct.pack("<hh", val, val))
        with wave.open(str(narr_path), "wb") as wf:
            wf.setnchannels(2)
            wf.setsampwidth(2)
            wf.setframerate(sr)
            wf.writeframes(bytes(narr_frames))
        _write_test_fixture_png(ffmpeg_bin, proj_dir / "scene_01.png", "0x1A2233")
        _write_test_fixture_png(ffmpeg_bin, proj_dir / "scene_02.png", "0x262018")

        def _make_tl(sfx_dir: Path, name: str) -> Path:
            tl = {
                "audioFile": "narrator.wav",
                "totalAudioDuration": 10.0,
                "fps": 30,
                "sfxLibraryDir": str(sfx_dir),
                "youtubeCtaEnabled": False,
                "atmosphereFxMode": "off",
                "ambienceAudioEnabled": False,
                "enableMicroSfx": False,
                "brandPackaging": {
                    "introEnabled": False,
                    "outroEnabled": False,
                    "musicEnabled": False,
                },
                "scenes": [
                    {
                        "orderNumber": 1,
                        "filename": "scene_01.png",
                        "cleanTitle": "Neolitik Donem",
                        "text": "Ne bir cami var ne bir kilise, ne de bir sinagog.",
                        "startSec": 0.0,
                        "endSec": 5.0,
                        "durationSec": 5.0,
                        "mediaType": "ai_image",
                    },
                    {
                        "orderNumber": 2,
                        "filename": "scene_02.png",
                        "cleanTitle": "Akbaba Kabartmasi",
                        "text": "Gokyuzunde dev bir akbaba kanatlarini acti.",
                        "startSec": 5.0,
                        "endSec": 10.0,
                        "durationSec": 5.0,
                        "mediaType": "ai_image",
                    },
                ],
            }
            p = proj_dir / f"timeline_{name}.json"
            p.write_text(json.dumps(tl, indent=2), encoding="utf-8")
            return p

        # 5A: Empty events/ graceful skip
        tl_empty = _make_tl(empty_lib, "empty")
        out_empty = tmp_root / "out_event_empty.mp4"
        proc_empty = subprocess.run(
            [
                sys.executable,
                str(RENDER_ENGINE_DIR / "render_v2.py"),
                "--timeline",
                str(tl_empty),
                "--output",
                str(out_empty),
                "--cpu",
                "--workers",
                "1",
                "--no-cta",
                "--no-sfx",
                "--disable-micro-sfx",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc_empty.returncode == 0, f"Empty events render failed:\n{proc_empty.stdout}\n{proc_empty.stderr}"
        assert "[EVENT_SFX] 0 local event files -> skipped gracefully" in proc_empty.stdout, (
            f"Expected graceful skip log:\n{proc_empty.stdout}"
        )

        # 5B: With real vulture.wav + ezan.wav (scene 1 negative blocked, scene 2 vulture fires @ 5.0000s)
        two_events_lib = tmp_root / "two_events_lib"
        (two_events_lib / "events").mkdir(parents=True, exist_ok=True)
        shutil.copy2(events_dir / "vulture.wav", two_events_lib / "events" / "vulture.wav")
        shutil.copy2(events_dir / "ezan.wav", two_events_lib / "events" / "ezan.wav")

        tl_events = _make_tl(two_events_lib, "events")
        out_events = tmp_root / "out_event_on.mp4"
        proc_on = subprocess.run(
            [
                sys.executable,
                str(RENDER_ENGINE_DIR / "render_v2.py"),
                "--timeline",
                str(tl_events),
                "--output",
                str(out_events),
                "--cpu",
                "--workers",
                "1",
                "--no-cta",
                "--no-sfx",
                "--disable-micro-sfx",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc_on.returncode == 0, f"Event SFX render failed:\n{proc_on.stdout}\n{proc_on.stderr}"
        assert "[EVENT_SFX] 2 local event files ready -> planned 1 events (cooldown>=45.0s, level=-27.0dB)" in proc_on.stdout, (
            f"Expected planned 1 event log:\n{proc_on.stdout}"
        )
        assert "drift=0.0000s" in proc_on.stdout, f"Expected 0.0000s drift:\n{proc_on.stdout}"

        # Scene 1 (negative context) should have NO bump; Scene 2 (vulture @ 5.0s) MUST show clear bump!
        s1_on = _measure_window_rms_db(ffmpeg_bin, out_events, start_sec=0.30, dur_sec=0.80)
        s1_off = _measure_window_rms_db(ffmpeg_bin, out_empty, start_sec=0.30, dur_sec=0.80)
        s2_on = _measure_window_rms_db(ffmpeg_bin, out_events, start_sec=5.15, dur_sec=0.80)
        s2_off = _measure_window_rms_db(ffmpeg_bin, out_empty, start_sec=5.15, dur_sec=0.80)
        assert abs(s1_on - s1_off) < 1.5, f"Scene 1 negative-context should NOT trigger SFX: on={s1_on:.1f} vs off={s1_off:.1f}"
        assert s2_on > s2_off + 3.0, f"Scene 2 vulture event should boost audio @ 5.0s: on={s2_on:.1f} vs off={s2_off:.1f}"

        tp = _measure_true_peak_dbtp(ffmpeg_bin, out_events)
        assert tp <= -1.0, f"Broadcast True-Peak exceeded -1.0 dBTP: {tp:.2f}"

        print(
            f"PASS [5/5]: E2E render_v2.py Event SFX verified "
            f"(Scene 1 neg {s1_off:.1f}->{s1_on:.1f}dB [blocked], Scene 2 vulture@5.0s {s2_off:.1f}->{s2_on:.1f}dB, True-Peak={tp:.2f}dBTP <= -1.0)",
            flush=True,
        )
        print("\n============================================================")
        print("ALL v4.4-B EVENT SFX ISOLATED TESTS PASSED (5/5 OK)")
        print("============================================================\n", flush=True)
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)


if __name__ == "__main__":
    run_tests()
