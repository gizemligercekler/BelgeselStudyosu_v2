#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Isolated v4.2-C verification suite (100% inside os.tmpdir() / tempfile.TemporaryDirectory,
ZERO touch to projects/ or media-library/, ZERO live LLM/API calls):

  1. Unit Tests:
     - `TimelineOffsetMapper` (after_hook + chapter pause coincidence, start placement, 20-chapter universal test)
     - `compute_zero_drift_transition_plan` (Chapter 1 / t<=1.0s excluded, 0.0000s drift, photo vs MP4 pause frames)
     - `shift_srt_timestamps`, `shift_ass_timestamps` (`narration` vs `chapter_card`), `format_youtube_chapters_txt`
     - `build_chapter_swell_volume_expr` (+5.0 dB raised-cosine bell-curve over breathing windows)
     - `belgeselci/` UI & backend config wiring (`Step3Export.tsx`, `studioDefaults.ts`, `editor.ts`, `editorApi.ts`, `server.ts`)
  2. Test 1 (Combined E2E Stress Test):
     - 3 chapters, 5 scenes (mixed PNG photos + synthetic MP4 clip at Chapter 3 start)
     - `intro_placement='after_hook'` (5s) + `--chapter-pause-sec 3.0` (+6.0s) + `outro` (3s)
     - Verifies:
       * `[CHAPTER_PAUSE] sec=3.00 count=2 total_added=6.00s drift=0.0000s`
       * Video/audio duration delta <= 0.05s & total == 55.00s (orig 41 + intro 5 + pauses 6 + outro 3)
       * `chapters.txt` at breathing window starts (00:00, 00:22, 00:41)
       * `.srt` / kinetic `.ass` shifted after breathing pauses (+3.0s / +6.0s beyond intro)
       * Chapter 3 MP4 lead-in is non-black and animated (1.00 -> 1.04 Ken Burns lead-in)
       * BGM RMS inside breathing window is clearly higher than BGM RMS under speech (Chapter Swell proof)
       * Final Broadcast TruePeak <= -1.0 dBTP (zero clipping)
  3. Test 2 (Regression `chapter_pause_sec=0`):
     - Same 5-scene project with `--chapter-pause-sec 0` preserves exact v4.2-A behavior (49.00s, 0.0000s drift).
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import unittest

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

RENDER_DIR = Path(__file__).resolve().parent
REPO_ROOT = RENDER_DIR.parent
sys.path.insert(0, str(RENDER_DIR))

import render_v2  # noqa: E402


def _probe_av_durations(ffprobe_bin: str, mp4_path: Path) -> dict:
    cmd = [
        ffprobe_bin,
        "-v", "error",
        "-show_entries", "stream=codec_type,duration,width,height,r_frame_rate:format=duration",
        "-of", "json",
        str(mp4_path),
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True)
    data = json.loads(proc.stdout)
    fmt_dur = float((data.get("format") or {}).get("duration") or 0.0)
    v_dur = 0.0
    a_dur = 0.0
    for st in data.get("streams") or []:
        ctype = st.get("codec_type")
        sdur = float(st.get("duration") or fmt_dur or 0.0)
        if ctype == "video":
            v_dur = sdur
        elif ctype == "audio":
            a_dur = sdur
    return {"format_dur": fmt_dur, "video_dur": v_dur, "audio_dur": a_dur}


def _extract_rgb_frame(ffmpeg_bin: str, video_path: Path, timestamp_sec: float, w: int = 320, h: int = 180) -> bytes:
    cmd = [
        ffmpeg_bin,
        "-hide_banner", "-loglevel", "error",
        "-ss", f"{timestamp_sec:.4f}",
        "-i", str(video_path),
        "-frames:v", "1",
        "-vf", f"scale={w}:{h},format=rgb24",
        "-f", "rawvideo",
        "-",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    return proc.stdout


def _mean_luma(buf: bytes) -> float:
    if not buf:
        return 0.0
    total = 0.0
    count = len(buf) // 3
    for i in range(0, count * 3, 3):
        total += 0.299 * buf[i] + 0.587 * buf[i + 1] + 0.114 * buf[i + 2]
    return total / max(1, count)


def _mean_abs_diff(a: bytes, b: bytes) -> float:
    n = min(len(a), len(b))
    if n == 0:
        return 0.0
    return sum(abs(a[i] - b[i]) for i in range(n)) / float(n)


def _measure_segment_rms_db(ffmpeg_bin: str, audio_path: Path, start_sec: float, duration_sec: float) -> float:
    """Measures RMS level (dBFS) of `[start_sec, start_sec + duration_sec]` from any audio/video file."""
    cmd = [
        ffmpeg_bin,
        "-hide_banner", "-loglevel", "error",
        "-ss", f"{start_sec:.4f}",
        "-t", f"{duration_sec:.4f}",
        "-i", str(audio_path),
        "-vn",
        "-ac", "1",
        "-ar", "48000",
        "-f", "f32le",
        "-",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    raw = proc.stdout
    count = len(raw) // 4
    if count <= 0:
        return -120.0
    samples = struct.unpack(f"<{count}f", raw[: count * 4])
    mean_sq = sum(s * s for s in samples) / float(count)
    if mean_sq <= 1e-12:
        return -120.0
    return 10.0 * math.log10(mean_sq)


def _build_synthetic_project(
    proj_dir: Path,
    ffmpeg_bin: str,
    fps: int = 30,
) -> dict:
    """
    Creates a 3-chapter, 5-scene synthetic documentary inside `proj_dir` (os.tmpdir()):
      - Scene 1 (0..9s,  photo, Chapter 1 @ 00:00)
      - Scene 2 (9..17s, photo, Chapter 1 — hook ends cleanly at 17.0s)
      - Scene 3 (17..25s, photo, Chapter 2 @ 00:17 — tests photo Ken Burns extension)
      - Scene 4 (25..33s, photo, Chapter 2)
      - Scene 5 (33..41s, MP4 clip, Chapter 3 @ 00:33 — tests 1.00->1.04 MP4 lead-in + synced clip)
    Plus: 5.0s brand intro, 3.0s brand outro, 41.0s narrator WAV, 60.0s BGM WAV,
          subtitles.srt, chapters.ass, kinetic_subtitles.ass.
    """
    proj_dir.mkdir(parents=True, exist_ok=True)

    # 4 distinct textured photo PNGs (using testsrc2 so Ken Burns motion has rich detail)
    photo_files: list[str] = []
    for idx in range(4):
        fname = f"scene_{idx + 1:02d}.png"
        fpath = proj_dir / fname
        cmd = [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi",
            "-i", f"testsrc2=size=1280x720:rate=1:duration=1,hue=h={idx * 75}",
            "-frames:v", "1",
            str(fpath),
        ]
        subprocess.run(cmd, check=True)
        photo_files.append(fname)

    # Scene 5: synthetic 8.0s MP4 clip (non-black animated testsrc2)
    clip5_name = "scene_05_clip.mp4"
    clip5_path = proj_dir / clip5_name
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"testsrc2=size=1280x720:rate={fps}:duration=8.0",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "24", "-pix_fmt", "yuv420p",
            "-an", str(clip5_path),
        ],
        check=True,
    )

    # Brand intro (5.0s) & outro (3.0s)
    intro_path = proj_dir / "brand_intro.mp4"
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"color=c=#1b2838:s=1280x720:r={fps}:d=5.0",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "24", "-pix_fmt", "yuv420p",
            "-an", str(intro_path),
        ],
        check=True,
    )
    outro_path = proj_dir / "brand_outro.mp4"
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"color=c=#281b2c:s=1280x720:r={fps}:d=3.0",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "24", "-pix_fmt", "yuv420p",
            "-an", str(outro_path),
        ],
        check=True,
    )

    # Narrator audio (41.0s steady speech-band tone @ -18 dBFS so sidechaincompress engages consistently)
    voice_path = proj_dir / "narration.wav"
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi",
            "-i", "sine=frequency=440:sample_rate=48000:duration=41.0",
            "-af", "volume=-16dB,aformat=channel_layouts=stereo",
            "-c:a", "pcm_s16le",
            str(voice_path),
        ],
        check=True,
    )

    # Background music (60.0s warm chord pad @ -16 dBFS)
    bgm_path = proj_dir / "bgm.wav"
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi",
            "-i", "sine=frequency=220:sample_rate=48000:duration=60.0",
            "-f", "lavfi",
            "-i", "sine=frequency=330:sample_rate=48000:duration=60.0",
            "-filter_complex", "[0:a][1:a]amix=inputs=2:normalize=0,volume=-18dB,aformat=channel_layouts=stereo[m]",
            "-map", "[m]",
            "-c:a", "pcm_s16le",
            str(bgm_path),
        ],
        check=True,
    )

    # SRT subtitles spanning all 3 chapters (in original narration time)
    srt_path = proj_dir / "subtitles.srt"
    srt_path.write_text(
        "1\n00:00:01,000 --> 00:00:05,000\nBolum bir kanca cumlesi.\n\n"
        "2\n00:00:17,000 --> 00:00:22,000\nBolum iki anlatim basliyor.\n\n"
        "3\n00:00:33,000 --> 00:00:39,000\nBolum uc final anlatimi.\n",
        encoding="utf-8",
    )

    # Chapter title cards ASS (in original narration time)
    chapters_ass_path = proj_dir / "chapters.ass"
    chapters_ass_path.write_text(
        "[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        "Style: Chapter,DejaVu Sans,54,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,2,0,2,40,40,80,1\n\n"
        "[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
        "Dialogue: 0,0:00:00.00,0:00:04.50,Chapter,,0,0,0,,{\\fad(400,500)}BOLUM 1 — GIRIS\n"
        "Dialogue: 0,0:00:17.00,0:00:21.50,Chapter,,0,0,0,,{\\fad(400,500)}BOLUM 2 — KESIF\n"
        "Dialogue: 0,0:00:33.00,0:00:37.50,Chapter,,0,0,0,,{\\fad(400,500)}BOLUM 3 — SONUC\n",
        encoding="utf-8",
    )

    # Kinetic subtitles ASS (in original narration time)
    kinetic_ass_path = proj_dir / "kinetic_subtitles.ass"
    kinetic_ass_path.write_text(
        "[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        "Style: Kinetic,DejaVu Sans,48,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,2,0,2,40,40,120,1\n\n"
        "[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
        "Dialogue: 0,0:00:02.00,0:00:04.00,Kinetic,,0,0,0,,KANCA\n"
        "Dialogue: 0,0:00:17.00,0:00:20.00,Kinetic,,0,0,0,,IKINCI BOLUM\n"
        "Dialogue: 0,0:00:33.00,0:00:36.00,Kinetic,,0,0,0,,UCUNCU BOLUM\n",
        encoding="utf-8",
    )

    chapter_titles = [
        {"index": 0, "title": "BÖLÜM 1 — GİRİŞ", "startSec": 0.0},
        {"index": 1, "title": "BÖLÜM 2 — KEŞİF", "startSec": 17.0},
        {"index": 2, "title": "BÖLÜM 3 — SONUÇ", "startSec": 33.0},
    ]
    scenes = [
        {"index": 0, "filename": photo_files[0], "mediaType": "ai_image", "durationSec": 9.0, "isChapterStart": True, "chapterTitle": "BÖLÜM 1 — GİRİŞ"},
        {"index": 1, "filename": photo_files[1], "mediaType": "ai_image", "durationSec": 8.0},
        {"index": 2, "filename": photo_files[2], "mediaType": "ai_image", "durationSec": 8.0, "isChapterStart": True, "chapterTitle": "BÖLÜM 2 — KEŞİF"},
        {"index": 3, "filename": photo_files[3], "mediaType": "ai_image", "durationSec": 8.0},
        {"index": 4, "filename": clip5_name, "mediaType": "stock_video", "durationSec": 8.0, "isChapterStart": True, "chapterTitle": "BÖLÜM 3 — SONUÇ"},
    ]

    timeline = {
        "fps": fps,
        "audioFile": voice_path.name,
        "totalAudioDuration": 41.0,
        "burnSubtitles": True,
        "subtitleFile": srt_path.name,
        "burnChapterTitles": True,
        "chapterTitlesFile": chapters_ass_path.name,
        "kineticSubtitleMode": "highlights",
        "kineticSubtitlesFile": kinetic_ass_path.name,
        "chapterTitles": chapter_titles,
        "scenes": scenes,
        "studioFlow": {
            "enableSfx": False,
            "enableTransitionSfx": False,
            "enableAiVideoAudio": False,
        },
        "brandPackaging": {
            "introEnabled": True,
            "introVideoPath": str(intro_path),
            "introSec": 5.0,
            "introPlacement": "after_hook",
            "outroEnabled": True,
            "outroVideoPath": str(outro_path),
            "outroSec": 3.0,
            "musicEnabled": True,
            "musicTracks": [str(bgm_path)],
            "musicDuckDb": -22.0,
            "musicIntroFullDb": -1.5,
            "musicFadeDownSec": 1.3,
            "musicFadeUpSec": 1.2,
            "musicOutroFadeOutSec": 2.0,
            "youtubeCtaEnabled": False,
        },
    }
    timeline_path = proj_dir / "timeline.json"
    timeline_path.write_text(json.dumps(timeline, ensure_ascii=False, indent=2), encoding="utf-8")

    return {
        "timeline_path": timeline_path,
        "voice_path": voice_path,
        "bgm_path": bgm_path,
        "srt_path": srt_path,
        "chapters_ass_path": chapters_ass_path,
        "kinetic_ass_path": kinetic_ass_path,
        "scenes": scenes,
        "chapter_titles": chapter_titles,
    }


class TestV42CChapterPause(unittest.TestCase):
    def test_01_timeline_offset_mapper_and_universal_multichapter(self) -> None:
        # Coincident after_hook (5s @ 17s) + Chapter 2 pause (3s @ 17s) + Chapter 3 pause (3s @ 33s)
        mapper = render_v2.TimelineOffsetMapper(
            intro_sec=5.0,
            intro_placement="after_hook",
            hook_end_orig_sec=17.0,
            chapter_pause_events=[
                {"orig_start_sec": 17.0, "pause_sec": 3.0, "scene_index": 2, "chapter_title": "BÖLÜM 2"},
                {"orig_start_sec": 33.0, "pause_sec": 3.0, "scene_index": 4, "chapter_title": "BÖLÜM 3"},
            ],
        )
        # Narration timestamps
        self.assertAlmostEqual(mapper.map_narration(0.0), 0.0, places=4)
        self.assertAlmostEqual(mapper.map_narration(10.0), 10.0, places=4)
        self.assertAlmostEqual(mapper.map_narration(17.0), 25.0, places=4)  # +5 intro + 3 pause
        self.assertAlmostEqual(mapper.map_narration(33.0), 44.0, places=4)  # +5 intro + 6 pauses
        self.assertAlmostEqual(mapper.map_narration(41.0), 52.0, places=4)

        # Chapter card timestamps (start at breathing window start, excluding own +P)
        c1_t, c1_p = mapper.map_chapter_card(0.0)
        c2_t, c2_p = mapper.map_chapter_card(17.0)
        c3_t, c3_p = mapper.map_chapter_card(33.0)
        self.assertAlmostEqual(c1_t, 0.0, places=4)
        self.assertAlmostEqual(c1_p, 0.0, places=4)
        self.assertAlmostEqual(c2_t, 22.0, places=4)
        self.assertAlmostEqual(c2_p, 3.0, places=4)
        self.assertAlmostEqual(c3_t, 41.0, places=4)
        self.assertAlmostEqual(c3_p, 3.0, places=4)

        # Breathing windows
        wins = mapper.chapter_pause_windows()
        self.assertEqual(len(wins), 2)
        self.assertAlmostEqual(wins[0][0], 22.0, places=4)
        self.assertAlmostEqual(wins[0][1], 25.0, places=4)
        self.assertAlmostEqual(wins[1][0], 41.0, places=4)
        self.assertAlmostEqual(wins[1][1], 44.0, places=4)

        # Coalesced voice splits: 17.0s gets 5+3=8.0s gap, 33.0s gets 3.0s gap
        lead, splits = mapper.voice_split_insertions()
        self.assertAlmostEqual(lead, 0.0, places=4)
        self.assertEqual(len(splits), 2)
        self.assertAlmostEqual(splits[0][0], 17.0, places=4)
        self.assertAlmostEqual(splits[0][1], 8.0, places=4)
        self.assertAlmostEqual(splits[1][0], 33.0, places=4)
        self.assertAlmostEqual(splits[1][1], 3.0, places=4)

        # Universal 20-chapter stress plan (zero drift, Chapter 1 excluded -> 19 pauses)
        scenes_20 = [
            {"index": i, "durationSec": 10.0, "isChapterStart": True, "chapterTitle": f"BÖLÜM {i + 1}"}
            for i in range(20)
        ]
        plan_20 = render_v2.compute_zero_drift_transition_plan(
            scenes=scenes_20,
            fps=30,
            intro_frames=150,
            outro_frames=90,
            intro_placement="after_hook",
            chapter_pause_sec=4.0,
        )
        self.assertEqual(plan_20["chapter_pause_count"], 19)
        self.assertAlmostEqual(plan_20["chapter_pause_total_sec"], 76.0, places=4)
        self.assertEqual(plan_20["drift_frames"], 0)
        self.assertEqual(plan_20["scene_plans"][0]["chapter_pause_frames"], 0)
        self.assertEqual(plan_20["scene_plans"][1]["chapter_pause_frames"], 120)

    def test_02_srt_ass_chapters_and_swell_expr(self) -> None:
        mapper = render_v2.TimelineOffsetMapper(
            intro_sec=5.0,
            intro_placement="after_hook",
            hook_end_orig_sec=17.0,
            chapter_pause_events=[
                {"orig_start_sec": 17.0, "pause_sec": 3.0, "scene_index": 2},
                {"orig_start_sec": 33.0, "pause_sec": 3.0, "scene_index": 4},
            ],
        )
        raw_srt = (
            "1\n00:00:01,000 --> 00:00:05,000\nHook\n\n"
            "2\n00:00:17,000 --> 00:00:22,000\nCh2\n\n"
            "3\n00:00:33,000 --> 00:00:39,000\nCh3\n"
        )
        shifted_srt = render_v2.shift_srt_timestamps(raw_srt, timeline_mapper=mapper)
        self.assertIn("00:00:01,000 --> 00:00:05,000", shifted_srt)
        self.assertIn("00:00:25,000 --> 00:00:30,000", shifted_srt)
        self.assertIn("00:00:44,000 --> 00:00:50,000", shifted_srt)

        raw_ass = (
            "Dialogue: 0,0:00:00.00,0:00:04.50,Chapter,,0,0,0,,CH1\n"
            "Dialogue: 0,0:00:17.00,0:00:21.50,Chapter,,0,0,0,,CH2\n"
            "Dialogue: 0,0:00:33.00,0:00:37.50,Chapter,,0,0,0,,CH3\n"
        )
        shifted_cards = render_v2.shift_ass_timestamps(raw_ass, timeline_mapper=mapper, mode="chapter_card")
        # Chapter 1 stays 00:00, Chapter 2 starts at breathing window 0:00:22.00 (covers 3s pause + 2s), Chapter 3 at 0:00:41.00
        self.assertIn("0:00:00.00,0:00:04.50", shifted_cards)
        self.assertIn("0:00:22.00,0:00:27.00", shifted_cards)
        self.assertIn("0:00:41.00,0:00:46.00", shifted_cards)

        shifted_narr = render_v2.shift_ass_timestamps(raw_ass, timeline_mapper=mapper, mode="narration")
        self.assertIn("0:00:25.00,0:00:29.50", shifted_narr)
        self.assertIn("0:00:44.00,0:00:48.50", shifted_narr)

        yt_txt = render_v2.format_youtube_chapters_txt(
            [
                {"title": "BÖLÜM 1 — GİRİŞ", "startSec": 0.0},
                {"title": "BÖLÜM 2 — KEŞİF", "startSec": 17.0},
                {"title": "BÖLÜM 3 — SONUÇ", "startSec": 33.0},
            ],
            timeline_mapper=mapper,
        )
        self.assertEqual(
            yt_txt.strip().splitlines(),
            [
                "00:00 BÖLÜM 1 — GİRİŞ",
                "00:22 BÖLÜM 2 — KEŞİF",
                "00:41 BÖLÜM 3 — SONUÇ",
            ],
        )

        swell_expr = render_v2.build_chapter_swell_volume_expr(
            chapter_swell_times=[],
            chapter_pause_windows=mapper.chapter_pause_windows(),
            pause_swell_db=5.0,
        )
        self.assertIsNotNone(swell_expr)
        self.assertIn("5.000", swell_expr or "")
        self.assertIn("between(t,22.0000,25.0000)", swell_expr or "")
        self.assertIn("between(t,41.0000,44.0000)", swell_expr or "")

    def test_03_belgeselci_ui_and_backend_wiring(self) -> None:
        step3_src = (REPO_ROOT / "belgeselci" / "src" / "components" / "Step3Export.tsx").read_text(encoding="utf-8")
        self.assertIn("Bölüm Öncesi Nefes (Müzik Yükselişi)", step3_src)
        self.assertIn("Kapalı (0s)", step3_src)
        self.assertIn("chapterPauseSec", step3_src)

        defaults_src = (REPO_ROOT / "belgeselci" / "server" / "studioDefaults.ts").read_text(encoding="utf-8")
        self.assertIn("chapterPauseSec", defaults_src)

        server_src = (REPO_ROOT / "belgeselci" / "server.ts").read_text(encoding="utf-8")
        self.assertIn("--chapter-pause-sec", server_src)
        self.assertIn("chapterPauseSec", server_src)

        api_src = (REPO_ROOT / "belgeselci" / "src" / "services" / "editorApi.ts").read_text(encoding="utf-8")
        self.assertIn("chapterPauseSec", api_src)

        types_src = (REPO_ROOT / "belgeselci" / "src" / "types" / "editor.ts").read_text(encoding="utf-8")
        self.assertIn("ChapterPauseSec", types_src)
        self.assertIn("chapterPauseSec", types_src)

    def test_04_e2e_combined_stress_and_regression(self) -> None:
        ffmpeg_bin, ffprobe_bin = render_v2.check_ffmpeg()

        with tempfile.TemporaryDirectory(prefix="belgesel_v42c_test_") as tmp_str:
            tmp_root = Path(tmp_str)
            proj_dir = tmp_root / "synth_project"
            proj = _build_synthetic_project(proj_dir, ffmpeg_bin, fps=30)

            # ------------------------------------------------------------------
            # TEST 1: Combined Stress Test (after_hook 5s + chapter_pause 3.0s x2 + outro 3s = 55.00s)
            # ------------------------------------------------------------------
            out_stress = tmp_root / "out_stress" / "belgesel_1080p.mp4"
            out_stress.parent.mkdir(parents=True, exist_ok=True)
            cmd_stress = [
                sys.executable,
                str(RENDER_DIR / "render_v2.py"),
                "--timeline", str(proj["timeline_path"]),
                "--output", str(out_stress),
                "--intro-placement", "after_hook",
                "--chapter-pause-sec", "3.0",
                "--no-cta",
                "--cpu",
                "--workers", "2",
            ]
            proc1 = subprocess.run(cmd_stress, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            if proc1.returncode != 0:
                self.fail(f"Stress render failed:\nSTDOUT:\n{proc1.stdout}\nSTDERR:\n{proc1.stderr}")

            self.assertTrue(out_stress.is_file(), "Stress MP4 was not created")
            self.assertIn(
                "[CHAPTER_PAUSE] sec=3.00 count=2 total_added=6.00s drift=0.0000s",
                proc1.stdout,
            )

            # 1a. Video & Audio duration sync (<= 0.05s drift, expected 55.00s)
            av1 = _probe_av_durations(ffprobe_bin, out_stress)
            self.assertAlmostEqual(av1["video_dur"], 55.0, delta=0.05)
            self.assertAlmostEqual(av1["audio_dur"], 55.0, delta=0.05)
            self.assertLessEqual(abs(av1["video_dur"] - av1["audio_dur"]), 0.05)

            # 1b. YouTube chapters.txt aligns to exact breathing window starts
            ch_txt_1 = (out_stress.parent / "chapters.txt").read_text(encoding="utf-8").strip().splitlines()
            self.assertEqual(
                ch_txt_1,
                [
                    "00:00 BÖLÜM 1 — GİRİŞ",
                    "00:22 BÖLÜM 2 — KEŞİF",
                    "00:41 BÖLÜM 3 — SONUÇ",
                ],
            )

            # 1c. Verify SRT & kinetic ASS conversion alignment with exact transition_plan mapper
            plan_stress = render_v2.compute_zero_drift_transition_plan(
                scenes=proj["scenes"],
                fps=30,
                chapter_titles=proj["chapter_titles"],
                intro_frames=150,
                outro_frames=90,
                intro_placement="after_hook",
                chapter_pause_sec=3.0,
            )
            mapper_stress = plan_stress["timeline_mapper"]
            sub_out = tmp_root / "verify_sub.ass"
            sub_intervals = render_v2.convert_srt_to_1080p_ass(
                proj["srt_path"], sub_out, None, timeline_mapper=mapper_stress
            )
            self.assertAlmostEqual(sub_intervals[0][0], 1.0, places=2)
            self.assertAlmostEqual(sub_intervals[1][0], 25.0, places=2)  # +5 intro + 3 pause
            self.assertAlmostEqual(sub_intervals[2][0], 44.0, places=2)  # +5 intro + 6 pauses

            kin_out = tmp_root / "verify_kin.ass"
            render_v2.shift_ass_file(proj["kinetic_ass_path"], kin_out, timeline_mapper=mapper_stress, mode="narration")
            kin_intervals = render_v2.extract_ass_intervals(kin_out)
            self.assertAlmostEqual(kin_intervals[1][0], 25.0, places=2)
            self.assertAlmostEqual(kin_intervals[2][0], 44.0, places=2)

            # 1d. Chapter 3 MP4 lead-in visual check (41.0s..44.0s): non-black & visibly animated (1.00->1.04)
            f_lead_a = _extract_rgb_frame(ffmpeg_bin, out_stress, 41.3)
            f_lead_b = _extract_rgb_frame(ffmpeg_bin, out_stress, 43.6)
            self.assertGreater(_mean_luma(f_lead_a), 20.0, "Chapter 3 MP4 lead-in must NOT be black!")
            self.assertGreater(_mean_luma(f_lead_b), 20.0, "Chapter 3 MP4 lead-in end must NOT be black!")
            self.assertGreater(
                _mean_abs_diff(f_lead_a, f_lead_b),
                0.25,
                "Chapter 3 MP4 lead-in should animate smoothly (1.00 -> 1.04 Ken Burns zoom-in)",
            )

            # 1e. Chapter Swell BGM RMS proof (isolated music_bus tap) + Final Broadcast TruePeak <= -1.0 dBTP
            audio_qa_dir = tmp_root / "audio_qa"
            music_bus_wav = audio_qa_dir / "music_bus_tap.wav"
            qa_res = render_v2.run_broadcast_audio_pipeline(
                ffmpeg_bin=ffmpeg_bin,
                tmp_dir=audio_qa_dir,
                audio_path=proj["voice_path"],
                sfx_events=[],
                total_video_sec=55.0,
                intro_offset_sec=5.0,
                doc_end_sec=52.0,
                outro_sec=3.0,
                music_tracks=[{"path": proj["bgm_path"], "durationSec": 60.0}],
                music_duck_db=-22.0,
                emit_logs=False,
                music_bus_out_path=music_bus_wav,
                intro_placement="after_hook",
                hook_end_sec=17.0,
                timeline_mapper=mapper_stress,
                chapter_pause_windows=mapper_stress.chapter_pause_windows(),
            )
            bgm_rms_under_speech = _measure_segment_rms_db(ffmpeg_bin, music_bus_wav, 28.0, 4.0)
            bgm_rms_in_pause = _measure_segment_rms_db(ffmpeg_bin, music_bus_wav, 41.6, 1.8)
            swell_lift_db = bgm_rms_in_pause - bgm_rms_under_speech
            self.assertGreater(
                swell_lift_db,
                4.0,
                f"Expected strong Chapter Swell lift in BGM during breathing pause, got {swell_lift_db:.2f} dB "
                f"(pause={bgm_rms_in_pause:.2f} dBFS vs speech={bgm_rms_under_speech:.2f} dBFS)",
            )

            # Also verify final MP4 loudness & TruePeak compliance (zero clipping <= -1.0 dBTP)
            final_loud = render_v2.measure_audio_loudness(ffmpeg_bin, out_stress)
            self.assertTrue(final_loud.get("valid"), "Final MP4 loudness measurement failed")
            final_tp = float(final_loud["input_tp"])
            self.assertLessEqual(final_tp, -1.0, f"Broadcast TruePeak exceeded -1.0 dBTP: {final_tp:.2f}")
            print(
                f"[PASS Test 1 Stress] v={av1['video_dur']:.3f}s a={av1['audio_dur']:.3f}s "
                f"bgm_swell_lift=+{swell_lift_db:.2f}dB final_TP={final_tp:.2f}dBTP "
                f"final_LUFS={final_loud.get('input_i'):.2f}",
                flush=True,
            )

            # ------------------------------------------------------------------
            # TEST 2: Regression (chapter_pause_sec = 0 -> exact v4.2-A behavior: 49.00s)
            # ------------------------------------------------------------------
            out_reg = tmp_root / "out_reg" / "belgesel_1080p.mp4"
            out_reg.parent.mkdir(parents=True, exist_ok=True)
            cmd_reg = [
                sys.executable,
                str(RENDER_DIR / "render_v2.py"),
                "--timeline", str(proj["timeline_path"]),
                "--output", str(out_reg),
                "--intro-placement", "after_hook",
                "--chapter-pause-sec", "0",
                "--no-cta",
                "--cpu",
                "--workers", "2",
            ]
            proc2 = subprocess.run(cmd_reg, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            if proc2.returncode != 0:
                self.fail(f"Regression render failed:\nSTDOUT:\n{proc2.stdout}\nSTDERR:\n{proc2.stderr}")

            self.assertIn(
                "[CHAPTER_PAUSE] sec=0.00 count=0 total_added=0.00s drift=0.0000s",
                proc2.stdout,
            )
            av2 = _probe_av_durations(ffprobe_bin, out_reg)
            self.assertAlmostEqual(av2["video_dur"], 49.0, delta=0.05)
            self.assertAlmostEqual(av2["audio_dur"], 49.0, delta=0.05)
            self.assertLessEqual(abs(av2["video_dur"] - av2["audio_dur"]), 0.05)

            ch_txt_2 = (out_reg.parent / "chapters.txt").read_text(encoding="utf-8").strip().splitlines()
            self.assertEqual(
                ch_txt_2,
                [
                    "00:00 BÖLÜM 1 — GİRİŞ",
                    "00:22 BÖLÜM 2 — KEŞİF",
                    "00:38 BÖLÜM 3 — SONUÇ",
                ],
            )
            print(
                f"[PASS Test 2 Regression] v={av2['video_dur']:.3f}s a={av2['audio_dur']:.3f}s "
                f"chapters={ch_txt_2}",
                flush=True,
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
