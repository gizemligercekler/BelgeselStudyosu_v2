#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v2 — v4.3-D Isolated Test Suite (Micro-SFX Transition Engine)
-------------------------------------------------------------------------------
Kurallar:
  - YALNIZCA os.tmpdir() (%TEMP% / /tmp) altinda calisir ve `finally` blogunda temizlenir.
  - 0 canli LLM / API cagrisi.
  - `projects/gobeklitepe_belgeseli/` ve `media-library/` dosyalarina ASLA dokunmaz.
  - Test fixture WAV dosyalari YALNIZCA gecici test dizininde uretilir (`micro_sfx.py` 0 sentetik ses kuralini korur).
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
            # Crisp front-loaded percussive impulse for clear acoustic measurement
            env = math.exp(-t * 6.0)
        sample = amplitude * env * math.sin(2.0 * math.pi * freq_hz * t)
        val = max(-32767, min(32767, int(round(sample * 32767.0))))
        frames.extend(struct.pack("<hh", val, val))
    with wave.open(str(out_path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(frames))


def _write_test_fixture_ppm_png(ffmpeg_bin: str, out_path: Path, color: str) -> None:
    """Creates a minimal 1920x1080 solid-color PNG test fixture inside os.tmpdir()."""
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


def _write_test_fixture_video(ffmpeg_bin: str, out_path: Path, duration_sec: float, color: str) -> None:
    """Creates a minimal silent 1920x1080 30fps MP4 test fixture inside os.tmpdir()."""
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
            f"color=c={color}:s=1920x1080:r=30:d={duration_sec:.3f}",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-an",
            str(out_path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0 or not out_path.exists():
        raise RuntimeError(f"Test MP4 fixture creation failed: {proc.stderr}")


def _measure_window_rms_db(ffmpeg_bin: str, media_path: Path, start_sec: float, dur_sec: float) -> float:
    """Measures mean volume (dB) of an audio window via FFmpeg volumedetect."""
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
    """Measures Broadcast True-Peak (dBTP) using FFmpeg ebur128=peak=true."""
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


def _probe_stream_durations(ffprobe_bin: str, media_path: Path) -> tuple[float, float]:
    proc = subprocess.run(
        [
            ffprobe_bin,
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,duration",
            "-of",
            "json",
            str(media_path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    info = json.loads(proc.stdout)
    v_dur = 0.0
    a_dur = 0.0
    for s in info.get("streams", []):
        if s.get("codec_type") == "video":
            v_dur = float(s.get("duration") or 0.0)
        elif s.get("codec_type") == "audio":
            a_dur = float(s.get("duration") or 0.0)
    return (v_dur, a_dur)


def run_tests() -> None:
    tmp_root = Path(tempfile.mkdtemp(prefix="v43d_micro_sfx_"))
    try:
        print(f"\n=== v4.3-D Micro-SFX Isolated Test Suite (tmp={tmp_root}) ===\n", flush=True)
        ffmpeg_bin, ffprobe_bin = render_v2.check_ffmpeg()

        # -------------------------------------------------------------------
        # TEST 1: Empty library graceful skip (0 synthesis, 0 errors)
        # -------------------------------------------------------------------
        empty_lib = tmp_root / "empty_sfx_library"
        empty_lib.mkdir(parents=True, exist_ok=True)
        assert micro_sfx.discover_micro_sfx_library(empty_lib) == {}, "Empty dir must discover 0 files"
        empty_status = micro_sfx.inspect_micro_sfx_library(empty_lib)
        assert empty_status["readyCount"] == 0
        assert empty_status["totalCategories"] == 4
        assert all(not c["ready"] for c in empty_status["categories"].values())
        skip_log = micro_sfx.format_micro_sfx_log(enabled=True, ready_count=0, planned_count=0)
        assert skip_log == "[MICRO_SFX] 0/4 local files ready -> skipped gracefully", f"Unexpected log: {skip_log}"
        print("PASS [1/4]: Empty sfx-library graceful skip (0/4 ready, 0 synthetic files, exact log)", flush=True)

        # -------------------------------------------------------------------
        # TEST 2: Real local discovery (4/4) + TimelineOffsetMapper 0.0000s drift + 3.5s anti-spam cooldown
        # -------------------------------------------------------------------
        sfx_lib = tmp_root / "sfx_library"
        sfx_sub = sfx_lib / "sfx"
        sfx_sub.mkdir(parents=True, exist_ok=True)
        # Ambience file must NEVER be confused with micro-sfx
        _write_test_fixture_wav(sfx_lib / "ambience" / "wind_hit_ambience.wav", 0.5, freq_hz=200.0)
        # 4 real local test fixtures inside sfx-library/sfx/
        _write_test_fixture_wav(sfx_sub / "chapter_impact.wav", 0.45, freq_hz=120.0, amplitude=0.85, envelope="pulse")
        _write_test_fixture_wav(sfx_sub / "info_whoosh.wav", 0.40, freq_hz=680.0, amplitude=0.80, envelope="pulse")
        _write_test_fixture_wav(sfx_sub / "cta_click.wav", 0.25, freq_hz=1400.0, amplitude=0.80, envelope="pulse")
        _write_test_fixture_wav(sfx_sub / "intro_reveal.wav", 0.50, freq_hz=320.0, amplitude=0.85, envelope="pulse")

        discovered = micro_sfx.discover_micro_sfx_library(sfx_lib)
        assert set(discovered.keys()) == {"chapter", "infographic", "cta", "reveal"}, f"Got: {discovered}"
        inspected = micro_sfx.inspect_micro_sfx_library(sfx_lib)
        assert inspected["readyCount"] == 4 and inspected["totalCategories"] == 4

        # TimelineOffsetMapper with after_hook intro (2.0s at hook_end=4.0s) + chapter_pause (2.0s at t=8.0s)
        mapper = render_v2.TimelineOffsetMapper(
            intro_sec=2.0,
            intro_placement="after_hook",
            hook_end_orig_sec=4.0,
            chapter_pause_events=[{"orig_start_sec": 8.0, "pause_sec": 2.0, "scene_index": 2, "chapter_title": "BOLUM 2"}],
        )
        unit_scenes = [
            {"orderNumber": 1, "startTime": 0.0, "durationSec": 4.0, "mediaType": "ai_image"},
            {"orderNumber": 2, "startTime": 4.0, "durationSec": 4.0, "mediaType": "ai_image"},
            # Infographic right at chapter 2 (orig 8.0s -> mapped narration 12.0s, chapter card 10.0s -> delta 2.0s < 3.5s -> anti-spam must filter infographic!)
            {"orderNumber": 3, "startTime": 8.0, "durationSec": 5.0, "mediaType": "motion_graphic", "motionSpec": {"template": "custom_html"}},
            # Second infographic far enough away (orig 13.0s -> mapped narration 17.0s -> delta 7.0s >= 3.5s -> allowed!)
            {"orderNumber": 4, "startTime": 13.0, "durationSec": 5.0, "mediaType": "motion_graphic", "motionSpec": {"template": "custom_html"}},
        ]
        unit_chapters = [
            {"startSec": 0.0, "title": "BOLUM 1"},
            {"startSec": 8.0, "title": "BOLUM 2"},
        ]
        # CTA placed only 1.5s after infographic #4 (18.5s -> must be blocked by 3.5s anti-spam!) and another at 22.0s (allowed!)
        unit_ctas = [
            {"kind": "mid_engage", "start_sec": 18.5},
            {"kind": "end_outro", "start_sec": 22.0},
        ]

        planned_unit = micro_sfx.plan_micro_sfx_events(
            sfx_library=discovered,
            timeline_mapper=mapper,
            scenes=unit_scenes,
            raw_chapter_titles=unit_chapters,
            cta_overlays=unit_ctas,
            is_after_hook_intro=True,
            hook_end_orig_sec=4.0,
            hook_end_sec=4.0,
            total_timeline_sec=26.0,
        )
        # Expected surviving events:
        #   1) reveal @ 4.0000s (exact after_hook intro start)
        #   2) chapter @ 10.0000s (orig 8.0 + intro 2.0 = 10.0000s; delta=6.0s >= 3.5s)
        #   [infographic @ 12.0000s dropped by 3.5s anti-spam cooldown!]
        #   3) infographic @ 17.0000s (orig 13.0 + intro 2.0 + pause 2.0 = 17.0000s; delta=7.0s >= 3.5s)
        #   [cta @ 18.5000s dropped by 3.5s anti-spam cooldown!]
        #   4) cta @ 22.0000s (delta=5.0s >= 3.5s)
        assert len(planned_unit) == 4, f"Expected 4 anti-spam filtered events, got {planned_unit}"
        assert planned_unit[0]["category"] == "reveal" and abs(planned_unit[0]["globalStartSec"] - 4.0) < 1e-4
        assert planned_unit[1]["category"] == "chapter" and abs(planned_unit[1]["globalStartSec"] - 10.0) < 1e-4
        assert planned_unit[2]["category"] == "infographic" and abs(planned_unit[2]["globalStartSec"] - 17.0) < 1e-4
        assert planned_unit[3]["category"] == "cta" and abs(planned_unit[3]["globalStartSec"] - 22.0) < 1e-4
        for i in range(1, len(planned_unit)):
            gap = planned_unit[i]["globalStartSec"] - planned_unit[i - 1]["globalStartSec"]
            assert gap >= micro_sfx.MICRO_SFX_COOLDOWN_SEC - 1e-4, f"Anti-spam cooldown violated: gap={gap}"
            assert planned_unit[i]["effectiveDb"] == micro_sfx.MICRO_SFX_DEFAULT_DB

        print("PASS [2/4]: 4/4 local discovery + TimelineOffsetMapper 0.0000s timestamps + >=3.5s anti-spam shield verified", flush=True)

        # -------------------------------------------------------------------
        # TEST 3: E2E render_v2.py with empty sfx-library -> graceful skip, exit 0
        # -------------------------------------------------------------------
        proj_dir = tmp_root / "project_demo"
        proj_dir.mkdir(parents=True, exist_ok=True)
        # Create minimal 24.0s narrator audio (quiet gentle bed so micro-SFX pulses are measurable)
        _write_test_fixture_wav(proj_dir / "narrator.wav", 24.0, freq_hz=220.0, amplitude=0.03)
        _write_test_fixture_video(ffmpeg_bin, proj_dir / "scene_01_hook.mp4", 16.0, "0x1A2233")
        _write_test_fixture_ppm_png(ffmpeg_bin, proj_dir / "scene_02.png", "0x262018")
        _write_test_fixture_video(ffmpeg_bin, proj_dir / "scene_03_motion.mp4", 4.0, "0x152520")
        _write_test_fixture_video(ffmpeg_bin, proj_dir / "brand_intro.mp4", 2.0, "0x10131C")

        def _make_timeline(sfx_dir: Path) -> Path:
            tl = {
                "audioFile": "narrator.wav",
                "totalAudioDuration": 24.0,
                "fps": 30,
                "sfxLibraryDir": str(sfx_dir),
                "youtubeCtaEnabled": False,
                "atmosphereFxMode": "off",
                "ambienceAudioEnabled": False,
                "brandPackaging": {
                    "introEnabled": True,
                    "introVideoPath": str(proj_dir / "brand_intro.mp4"),
                    "introSec": 2.0,
                    "introPlacement": "after_hook",
                    "outroEnabled": False,
                    "musicEnabled": False,
                },
                "chapterTitles": [
                    {"startSec": 0.0, "durationSec": 2.0, "title": "BOLUM 1: GIRIS"},
                    {"startSec": 20.0, "durationSec": 2.0, "title": "BOLUM 2: ANALIZ"},
                ],
                "scenes": [
                    {
                        "orderNumber": 1,
                        "filename": "scene_01_hook.mp4",
                        "cleanTitle": "Kanca",
                        "startSec": 0.0,
                        "endSec": 16.0,
                        "durationSec": 16.0,
                        "mediaType": "stock_video",
                    },
                    {
                        "orderNumber": 2,
                        "filename": "scene_02.png",
                        "cleanTitle": "Gelisme",
                        "startSec": 16.0,
                        "endSec": 20.0,
                        "durationSec": 4.0,
                        "mediaType": "ai_image",
                        "zoomDirection": "uzaklas",
                    },
                    {
                        "orderNumber": 3,
                        "filename": "scene_03_motion.mp4",
                        "cleanTitle": "Infografik",
                        "startSec": 20.0,
                        "endSec": 24.0,
                        "durationSec": 4.0,
                        "mediaType": "motion_graphic",
                        "motionSpec": {"template": "custom_html"},
                    },
                ],
            }
            p = proj_dir / f"timeline_{sfx_dir.name}.json"
            p.write_text(json.dumps(tl, indent=2), encoding="utf-8")
            return p

        tl_empty = _make_timeline(empty_lib)
        out_empty = tmp_root / "out_empty.mp4"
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
                "--chapter-pause-sec",
                "2.0",
                "--intro-placement",
                "after_hook",
                "--enable-micro-sfx",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc_empty.returncode == 0, f"Empty library render failed:\n{proc_empty.stdout}\n{proc_empty.stderr}"
        assert "[MICRO_SFX] 0/4 local files ready -> skipped gracefully" in proc_empty.stdout, (
            f"Expected graceful skip log in stdout:\n{proc_empty.stdout}"
        )
        print("PASS [3/4]: E2E render_v2.py with empty sfx-library exited 0 with graceful skip log", flush=True)

        # -------------------------------------------------------------------
        # TEST 4: E2E render_v2.py WITH fixture Micro-SFX vs --disable-micro-sfx
        #         Verify 0.0000s drift, acoustic energy bump at mapped timestamps, safe True-Peak <= -1.0 dBTP
        # -------------------------------------------------------------------
        tl_sfx = _make_timeline(sfx_lib)
        out_on = tmp_root / "out_micro_on.mp4"
        out_off = tmp_root / "out_micro_off.mp4"

        common_args = [
            sys.executable,
            str(RENDER_ENGINE_DIR / "render_v2.py"),
            "--timeline",
            str(tl_sfx),
            "--cpu",
            "--workers",
            "1",
            "--no-cta",
            "--no-sfx",
            "--chapter-pause-sec",
            "2.0",
            "--intro-placement",
            "after_hook",
        ]

        proc_on = subprocess.run(
            [*common_args, "--output", str(out_on), "--enable-micro-sfx"],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc_on.returncode == 0, f"Micro-SFX enabled render failed:\n{proc_on.stdout}\n{proc_on.stderr}"
        assert "[MICRO_SFX] 4/4 local files ready -> planned 2 events" in proc_on.stdout, (
            f"Expected 2 planned Micro-SFX events (reveal@16.0s, chapter@22.0s; infographic@24.0s blocked by 3.5s cooldown):\n{proc_on.stdout}"
        )
        assert "drift=0.0000s" in proc_on.stdout, f"Expected 0.0000s drift log:\n{proc_on.stdout}"

        proc_off = subprocess.run(
            [*common_args, "--output", str(out_off), "--disable-micro-sfx"],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc_off.returncode == 0, f"Micro-SFX disabled render failed:\n{proc_off.stdout}\n{proc_off.stderr}"
        assert "[MICRO_SFX] disabled by flag" in proc_off.stdout

        v_on, a_on = _probe_stream_durations(ffprobe_bin, out_on)
        v_off, a_off = _probe_stream_durations(ffprobe_bin, out_off)
        assert abs(v_on - v_off) < 0.05, f"Video duration mismatch: {v_on} vs {v_off}"
        assert abs(v_on - a_on) < 0.12, f"A/V sync drift too high: v={v_on}, a={a_on}"

        # Parse exact 0.0000s-drift net intro duration & hook_end from [INTRO] telemetry
        intro_m = re.search(
            r"\[INTRO\]\s+placement=after_hook\s+hook_scene=#\d+\s+hook_end=([0-9.]+)s\s+intro_net_dur=([0-9.]+)s\s+drift=0\.0000s",
            proc_on.stdout,
        )
        assert intro_m, f"Expected [INTRO] after_hook drift=0.0000s telemetry in stdout:\n{proc_on.stdout}"
        exact_reveal_t = float(intro_m.group(1))
        exact_intro_net_dur = float(intro_m.group(2))
        exact_chapter_t = 20.0 + exact_intro_net_dur

        # Measure energy right at chapter_pause entrance (global exact_chapter_t=22.0s, silent 2.0s breathing pause!)
        ch_rms_on = _measure_window_rms_db(ffmpeg_bin, out_on, start_sec=exact_chapter_t + 0.02, dur_sec=0.35)
        ch_rms_off = _measure_window_rms_db(ffmpeg_bin, out_off, start_sec=exact_chapter_t + 0.02, dur_sec=0.35)
        assert ch_rms_on > ch_rms_off + 8.0, (
            f"Expected clear Micro-SFX acoustic energy bump at chapter entrance t={exact_chapter_t:.2f}s: on={ch_rms_on:.1f}dB vs off={ch_rms_off:.1f}dB"
        )

        # Measure energy right at after_hook intro reveal (global exact_reveal_t=16.0s, silent 2.0s intro!)
        rev_rms_on = _measure_window_rms_db(ffmpeg_bin, out_on, start_sec=exact_reveal_t + 0.02, dur_sec=0.35)
        rev_rms_off = _measure_window_rms_db(ffmpeg_bin, out_off, start_sec=exact_reveal_t + 0.02, dur_sec=0.35)
        assert rev_rms_on > rev_rms_off + 8.0, (
            f"Expected clear Micro-SFX acoustic energy bump at reveal entrance t={exact_reveal_t:.2f}s: on={rev_rms_on:.1f}dB vs off={rev_rms_off:.1f}dB"
        )

        # Verify Broadcast True-Peak stays safely <= -1.0 dBTP
        true_peak = _measure_true_peak_dbtp(ffmpeg_bin, out_on)
        assert true_peak <= -1.0, f"Broadcast True-Peak exceeded -1.0 dBTP: {true_peak:.2f} dBTP"

        print(
            f"PASS [4/4]: E2E render_v2.py Micro-SFX mix verified "
            f"(drift=0.0000s, reveal@{exact_reveal_t:.2f}s {rev_rms_off:.1f}->{rev_rms_on:.1f}dB, "
            f"chapter@{exact_chapter_t:.2f}s {ch_rms_off:.1f}->{ch_rms_on:.1f}dB, True-Peak={true_peak:.2f}dBTP <= -1.0)",
            flush=True,
        )
        print("\n============================================================")
        print("ALL v4.3-D MICRO-SFX ISOLATED TESTS PASSED (4/4 OK)")
        print("============================================================\n", flush=True)
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)


if __name__ == "__main__":
    run_tests()
