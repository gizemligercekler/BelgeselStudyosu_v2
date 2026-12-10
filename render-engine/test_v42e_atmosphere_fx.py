#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Isolated v4.2-E verification suite (100% inside os.tmpdir() / tempfile.TemporaryDirectory,
ZERO touch to projects/ or media-library/ or brand-assets/fx-cache/, ZERO live LLM/API calls):

  Test 1 (Evrensel Siniflandirici):
    - Gobeklitepe (ates/mesale -> fire, Firat nehri -> river, tapinak -> temple)
    - Baal (firtina/simsek -> storm, Fenike denizi -> sea)
    - Modern siyaset/haber (meclis/kalabalik -> crowd)
    - Bozkir/col (bozkir/ruzgar -> wind)
    - Infografik/HTML/Brand (custom_html, data_chart, route_map, timeline_bar,
      highlighter_doc, split_compare, brand_intro, brand_outro -> ALWAYS none)
    - Explicit atmosphereTag priority (including water -> sea vs river split)

  Test 2 (Onbellekli FX Katmani & Lokal Ambience Tarayicisi):
    - Generates deterministic cached fire, temple, storm FX clips in os.tmpdir()
    - Validates non-empty 30fps MP4 via ffprobe
    - Verifies 2nd call hits cache immediately (same inode/mtime)
    - Verifies crowd/none/off return None (zero visual overlay)
    - Verifies discover_ambience_library scans real files & NEVER synthesizes audio

  Test 3 (E2E Birlesik Stres Testi):
    - Synthetic 3-scene project (fire photo + custom_html MP4 + sea photo)
    - Temp sfx-library/ambience/fire.wav & sea.wav + after_hook (4s) + chapter_pause_sec=2.0
    - --atmosphere-fx subtle + --ambience-audio on + --fx-cache-dir <tmp>/fx-cache
    - Asserts:
      * Total duration == 40.00s, video/audio delta <= 0.05s (0.0000s drift)
      * Broadcast True-Peak <= -1.0 dBTP
      * Exact [ATMOSPHERE] fx=subtle applied_scenes=2 ambience_blocks=2 library_ready=2/7
      * custom_html scene receives ZERO visual FX bleed (pixel parity vs fx=off)
      * fire photo scene receives subtle, restrained visual atmosphere warmth
      * Running with empty sfxLibraryDir completes cleanly with ambience_blocks=0
        library_ready=0/7 and ZERO synthetic audio files created

  Test 4 (UI/Backend Wiring):
    - Verifies belgeselci/ types, studioDefaults, exportBundle, editorApi, server.ts, Step3Export.tsx
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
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

import atmosphere_fx  # noqa: E402
import render_v2  # noqa: E402


def _probe_media_info(ffprobe_bin: str, mp4_path: Path) -> dict:
    cmd = [
        ffprobe_bin,
        "-v", "error",
        "-show_entries", "stream=codec_type,duration,width,height,r_frame_rate,nb_frames:format=duration,size",
        "-of", "json",
        str(mp4_path),
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True)
    data = json.loads(proc.stdout)
    fmt = data.get("format") or {}
    fmt_dur = float(fmt.get("duration") or 0.0)
    v_stream = None
    a_stream = None
    for st in data.get("streams") or []:
        if st.get("codec_type") == "video" and v_stream is None:
            v_stream = st
        elif st.get("codec_type") == "audio" and a_stream is None:
            a_stream = st
    v_dur = float((v_stream or {}).get("duration") or fmt_dur or 0.0) if v_stream else 0.0
    a_dur = float((a_stream or {}).get("duration") or fmt_dur or 0.0) if a_stream else 0.0
    return {
        "format_dur": fmt_dur,
        "video_dur": v_dur,
        "audio_dur": a_dur,
        "video": v_stream,
        "audio": a_stream,
        "size": int(fmt.get("size") or 0),
    }


def _measure_true_peak_dbtp(ffmpeg_bin: str, media_path: Path) -> float:
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-i", str(media_path),
        "-vn",
        "-af", "ebur128=peak=true",
        "-f", "null",
        "-",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True)
    matches = re.findall(r"Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS", proc.stderr)
    if matches:
        return float(matches[-1])
    matches_tp = re.findall(r"True peak:\s*Peak:\s*(-?\d+(?:\.\d+)?)", proc.stderr, flags=re.IGNORECASE)
    if matches_tp:
        return float(matches_tp[-1])
    raise AssertionError(f"Could not parse True-Peak from ebur128 output:\n{proc.stderr[-600:]}")


def _extract_rgb_frame(
    ffmpeg_bin: str,
    video_path: Path,
    timestamp_sec: float,
    w: int = 320,
    h: int = 180,
) -> bytes:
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


def _mean_abs_diff(a: bytes, b: bytes) -> float:
    n = min(len(a), len(b))
    if n == 0:
        return 0.0
    return sum(abs(a[i] - b[i]) for i in range(n)) / float(n)


def _mean_channel_values(buf: bytes) -> tuple[float, float, float]:
    n = len(buf) // 3
    if n <= 0:
        return (0.0, 0.0, 0.0)
    r = sum(buf[0 : n * 3 : 3]) / float(n)
    g = sum(buf[1 : n * 3 : 3]) / float(n)
    b = sum(buf[2 : n * 3 : 3]) / float(n)
    return (r, g, b)


def _build_v42e_synthetic_project(
    proj_dir: Path,
    sfx_root: Path,
    ffmpeg_bin: str,
    with_ambience_files: bool = True,
    fps: int = 30,
) -> dict:
    """
    Creates a 3-scene documentary inside `proj_dir` (os.tmpdir()):
      - Scene 1 (0..16s,  ai_image PNG, Chapter 1, fire: 'ateş ve meşale') — hook ends at 16.0s
      - Scene 2 (16..24s, motion_graphic custom_html MP4, Chapter 2, intentionally mentions fire/storm -> MUST stay 'none')
      - Scene 3 (24..32s, ai_image PNG, Chapter 3, sea: 'Fenike denizi ve dalgalar')
    Plus: 4.0s brand intro (`after_hook`), 32.0s narrator WAV, and optional temp ambience WAVs.
    """
    proj_dir.mkdir(parents=True, exist_ok=True)
    sfx_root.mkdir(parents=True, exist_ok=True)

    # Scene 1: dark warm slate photo so subtle fire embers/glow are measurable
    scene1_png = proj_dir / "scene_01_fire.png"
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi",
            "-i", "color=c=#1c1816:s=1280x720:r=1:d=1",
            "-frames:v", "1",
            str(scene1_png),
        ],
        check=True,
    )

    # Scene 2: custom_html infographic MP4 (clean navy/cyan chart card — must NEVER receive FX)
    scene2_mp4 = proj_dir / "scene_02_infographic.mp4"
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi",
            "-i", f"color=c=#0f172a:s=1280x720:r={fps}:d=8.0,drawbox=x=160:y=140:w=960:h=440:color=#1e293b:t=fill,drawbox=x=240:y=260:w=320:h=220:color=#38bdf8:t=fill",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p",
            "-an", str(scene2_mp4),
        ],
        check=True,
    )

    # Scene 3: deep sea slate photo
    scene3_png = proj_dir / "scene_03_sea.png"
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi",
            "-i", "color=c=#12202d:s=1280x720:r=1:d=1",
            "-frames:v", "1",
            str(scene3_png),
        ],
        check=True,
    )

    # Brand intro (4.0s)
    intro_mp4 = proj_dir / "brand_intro.mp4"
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi",
            "-i", f"color=c=#141923:s=1280x720:r={fps}:d=4.0",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "24", "-pix_fmt", "yuv420p",
            "-an", str(intro_mp4),
        ],
        check=True,
    )

    # Narrator audio (32.0s)
    voice_wav = proj_dir / "narration.wav"
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi",
            "-i", "sine=frequency=420:sample_rate=48000:duration=32.0",
            "-af", "volume=-16dB,aformat=channel_layouts=stereo",
            "-c:a", "pcm_s16le",
            str(voice_wav),
        ],
        check=True,
    )

    # Optional real local ambience files inside temp sfx-library/ambience/
    if with_ambience_files:
        amb_dir = sfx_root / "ambience"
        amb_dir.mkdir(parents=True, exist_ok=True)
        for fname, freq in (("fire.wav", 180), ("sea.wav", 120)):
            subprocess.run(
                [
                    ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi",
                    "-i", f"anoisesrc=color=pink:sample_rate=48000:duration=5.0:seed={freq}",
                    "-af", "lowpass=f=900,volume=-18dB,aformat=channel_layouts=stereo",
                    "-c:a", "pcm_s16le",
                    str(amb_dir / fname),
                ],
                check=True,
            )

    timeline = {
        "audioFile": voice_wav.name,
        "totalAudioDuration": 32.0,
        "fps": fps,
        "width": 1280,
        "height": 720,
        "zoomSpeedPerSec": 0.008,
        "burnSubtitles": False,
        "burnChapterTitles": False,
        "atmosphereFxMode": "subtle",
        "ambienceAudioEnabled": True,
        "sfxLibraryDir": str(sfx_root),
        "studioFlow": {
            "enableSfx": False,
            "enableTransitionSfx": False,
            "enableAiVideoAudio": False,
        },
        "brandPackaging": {
            "introEnabled": True,
            "introSec": 4.0,
            "introPlacement": "after_hook",
            "introVideoPath": str(intro_mp4),
            "chapterPauseSec": 2.0,
            "outroEnabled": False,
            "musicEnabled": False,
            "musicTracks": [],
            "youtubeCtaEnabled": False,
        },
        "chapterTitles": [
            {"index": 0, "startSec": 0.0, "title": "BOLUM 1 — ATES"},
            {"index": 1, "startSec": 16.0, "title": "BOLUM 2 — VERI"},
            {"index": 2, "startSec": 24.0, "title": "BOLUM 3 — DENIZ"},
        ],
        "scenes": [
            {
                "index": 0,
                "orderNumber": 1,
                "startSec": 0.0,
                "endSec": 16.0,
                "durationSec": 16.0,
                "mediaType": "ai_image",
                "filename": scene1_png.name,
                "isChapterStart": True,
                "chapterTitle": "BOLUM 1 — ATES",
                "narration": "Gece boyunca sunak atesi ve mesale alevleri taslari aydinlatir.",
                "imagePrompt": "Ancient stone altar fire with glowing torches and embers at night",
                "transitionType": "fade",
                "transitionDurationSec": 0.4,
            },
            {
                "index": 1,
                "orderNumber": 2,
                "startSec": 16.0,
                "endSec": 24.0,
                "durationSec": 8.0,
                "mediaType": "motion_graphic",
                "filename": scene2_mp4.name,
                "isChapterStart": True,
                "chapterTitle": "BOLUM 2 — VERI",
                "motionSpec": {"template": "custom_html"},
                "atmosphereTag": "fire",
                "narration": "Firtina ve ates verilerini gosteren ozel infografik tablosu.",
                "transitionType": "fade",
                "transitionDurationSec": 0.4,
            },
            {
                "index": 2,
                "orderNumber": 3,
                "startSec": 24.0,
                "endSec": 32.0,
                "durationSec": 8.0,
                "mediaType": "ai_image",
                "filename": scene3_png.name,
                "isChapterStart": True,
                "chapterTitle": "BOLUM 3 — DENIZ",
                "narration": "Fenike denizi kiyisinda dalgalar ve liman martilari yukselir.",
                "imagePrompt": "Ancient Phoenician sea coast with waves and harbor horizon",
                "transitionType": "cut",
                "transitionDurationSec": 0.0,
            },
        ],
    }

    tl_path = proj_dir / "timeline.json"
    tl_path.write_text(json.dumps(timeline, indent=2, ensure_ascii=False), encoding="utf-8")
    return {
        "timeline_path": tl_path,
        "sfx_root": sfx_root,
    }


class TestV42EAtmosphereFx(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ffmpeg_bin, cls.ffprobe_bin = render_v2.check_ffmpeg()

    # ------------------------------------------------------------------
    # Test 1: Evrensel Çok-Türlü Sınıflandırıcı
    # ------------------------------------------------------------------
    def test_01_universal_classifier(self) -> None:
        # Göbeklitepe examples
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "ai_image",
                "narration": "Gece çöktüğünde ocaktaki ateş ve yanan meşale taşları aydınlatır.",
                "imagePrompt": "Torchlight and altar fire inside stone enclosure",
            }),
            "fire",
        )
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "ai_image",
                "narration": "Fırat nehri kıyısı boyunca verimli vadi suyu ve akarsu havzası uzanır.",
                "imagePrompt": "Euphrates river valley stream at dawn, no ocean",
            }),
            "river",
        )
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "ai_image",
                "narration": "Göbeklitepe tapınağı ve kutsal alan içindeki mabed dikilitaşları.",
                "imagePrompt": "Ancient Neolithic temple sanctuary and stone pillars",
            }),
            "temple",
        )

        # Baal / Mythology examples
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "ai_image",
                "narration": "Baal fırtına bulutlarını toplar, şimşek ve gök gürültüsü sağanak yağmur getirir.",
                "imagePrompt": "Dramatic tempest storm with rain and distant lightning",
            }),
            "storm",
        )
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "ai_image",
                "narration": "Fenike denizi kıyısında gemiler liman dalgalarıyla süzülür, martılar uçar.",
                "imagePrompt": "Mediterranean sea coast harbor waves and seagulls",
            }),
            "sea",
        )

        # Modern politics / news / city crowd
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "stock_video",
                "narration": "Meclis önündeki meydanda toplanan kalabalık ve şehir parlamento tartışması.",
                "stockQuery": "parliament city crowd square",
            }),
            "crowd",
        )

        # Open steppe / desert / ruins wind
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "ai_image",
                "narration": "Anadolu bozkır platosunda antik kalıntı ve harabe üzerinde rüzgâr eser.",
                "imagePrompt": "Windy steppe desert plateau ancient ruins",
            }),
            "wind",
        )

        # Neutral scene -> 'none'
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "ai_image",
                "narration": "Arkeolog defterine tarihleri ve bulguları düzenli biçimde not eder.",
                "imagePrompt": "Close up of notebook and pencil on desk",
            }),
            "none",
        )

        # Excluded infographic / custom HTML / brand templates -> ALWAYS 'none'
        for tmpl in (
            "custom_html",
            "data_chart",
            "route_map",
            "timeline_bar",
            "highlighter_doc",
            "split_compare",
            "brand_intro",
            "brand_outro",
        ):
            self.assertEqual(
                atmosphere_fx.classify_scene_atmosphere({
                    "mediaType": "motion_graphic",
                    "motionSpec": {"template": tmpl},
                    "atmosphereTag": "fire",
                    "narration": "Büyük ateş fırtına şimşek tapınak deniz nehri",
                }),
                "none",
                f"Template {tmpl} must ALWAYS classify as 'none'",
            )

        # Manual atmosphereTag priority + water -> sea vs river split
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "ai_image",
                "atmosphereTag": "storm",
                "narration": "Sakin bir masa sahnesi.",
            }),
            "storm",
        )
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "ai_image",
                "atmosphereTag": "none",
                "narration": "Büyük alev ve meşale yangını!",
            }),
            "none",
        )
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "ai_image",
                "atmosphereTag": "water",
                "narration": "Dicle ırmağı boyunca akan tatlı su.",
            }),
            "river",
        )
        self.assertEqual(
            atmosphere_fx.classify_scene_atmosphere({
                "mediaType": "ai_image",
                "atmosphereTag": "water",
                "narration": "Açık okyanus kıyısı ve sahil dalgaları.",
            }),
            "sea",
        )

    # ------------------------------------------------------------------
    # Test 2: Önbellekli FX Katmanı & Lokal Ambience Tarayıcısı
    # ------------------------------------------------------------------
    def test_02_cached_fx_clips_and_ambience_scanner(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v42e_cache_test_") as tmp_str:
            tmp_dir = Path(tmp_str)
            cache_dir = tmp_dir / "fx-cache"

            # crowd / none / off must produce ZERO visual FX
            self.assertIsNone(atmosphere_fx.ensure_atmosphere_fx_clip("crowd", "subtle", cache_dir, self.ffmpeg_bin))
            self.assertIsNone(atmosphere_fx.ensure_atmosphere_fx_clip("none", "subtle", cache_dir, self.ffmpeg_bin))
            self.assertIsNone(atmosphere_fx.ensure_atmosphere_fx_clip("fire", "off", cache_dir, self.ffmpeg_bin))

            # Generate fire, temple, storm clips in os.tmpdir() and verify cache hit on 2nd call
            for profile in ("fire", "temple", "storm"):
                p1 = atmosphere_fx.ensure_atmosphere_fx_clip(profile, "subtle", cache_dir, self.ffmpeg_bin)
                self.assertIsNotNone(p1, f"Expected cached FX clip for {profile}")
                assert p1 is not None
                self.assertTrue(p1.is_file() and p1.stat().st_size > 2048, f"FX clip invalid/empty for {profile}")

                info = _probe_media_info(self.ffprobe_bin, p1)
                self.assertIsNotNone(info["video"], f"No video stream in {p1}")
                self.assertAlmostEqual(info["format_dur"], atmosphere_fx.FX_DURATION_SEC, delta=0.15)

                st1 = p1.stat()
                t0 = time.monotonic()
                p2 = atmosphere_fx.ensure_atmosphere_fx_clip(profile, "subtle", cache_dir, self.ffmpeg_bin)
                elapsed = time.monotonic() - t0
                self.assertEqual(p1, p2)
                st2 = p2.stat()  # type: ignore[union-attr]
                self.assertEqual(st1.st_ino, st2.st_ino)
                self.assertEqual(st1.st_mtime_ns, st2.st_mtime_ns)
                self.assertLess(elapsed, 0.25, f"2nd call for {profile} should be instant cache hit")

            # Ambience library scanner: empty folder -> 0 files, ZERO synthetic creation
            empty_sfx = tmp_dir / "empty_sfx"
            empty_sfx.mkdir(parents=True, exist_ok=True)
            empty_lib = atmosphere_fx.discover_ambience_library(empty_sfx)
            self.assertEqual(len(empty_lib), 0)
            self.assertEqual(list(empty_sfx.rglob("*")), [])

            # Ambience library scanner: ambience/ takes priority over fallback sfx-library/
            sfx_root = tmp_dir / "sfx_lib"
            (sfx_root / "ambience").mkdir(parents=True, exist_ok=True)
            (sfx_root / "wind_desert").mkdir(parents=True, exist_ok=True)
            fire_amb = sfx_root / "ambience" / "ates_gece.wav"
            rain_amb = sfx_root / "ambience" / "yagmur_loop.mp3"
            wind_fallback = sfx_root / "wind_desert" / "desert_breeze.wav"
            fire_amb.write_bytes(b"RIFF" + b"\x00" * 64)
            rain_amb.write_bytes(b"ID3" + b"\x00" * 64)
            wind_fallback.write_bytes(b"RIFF" + b"\x00" * 64)

            found = atmosphere_fx.discover_ambience_library(sfx_root)
            self.assertEqual(found["fire"], fire_amb.resolve())
            self.assertEqual(found["storm"], rain_amb.resolve())
            self.assertEqual(found["wind"], wind_fallback.resolve())
            self.assertNotIn("sea", found)

    # ------------------------------------------------------------------
    # Test 3: E2E Birleşik Stres Testi (after_hook + chapter_pause=2.0 + FX + Ambience)
    # ------------------------------------------------------------------
    def test_03_e2e_combined_stress_and_empty_ambience_fallback(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v42e_e2e_test_") as tmp_str:
            tmp_dir = Path(tmp_str)
            fx_cache_dir = tmp_dir / "fx-cache"

            # 3A: Full E2E with FX subtle + temp fire.wav & sea.wav
            proj_a = tmp_dir / "proj_subtle"
            sfx_a = tmp_dir / "sfx_with_ambience"
            info_a = _build_v42e_synthetic_project(proj_a, sfx_a, self.ffmpeg_bin, with_ambience_files=True)
            out_subtle = proj_a / "out_subtle.mp4"

            cmd_subtle = [
                sys.executable,
                str(RENDER_DIR / "render_v2.py"),
                "--timeline", str(info_a["timeline_path"]),
                "--output", str(out_subtle),
                "--intro-placement", "after_hook",
                "--chapter-pause-sec", "2.0",
                "--atmosphere-fx", "subtle",
                "--ambience-audio", "on",
                "--fx-cache-dir", str(fx_cache_dir),
                "--no-cta",
                "--cpu",
                "--workers", "2",
            ]
            res_subtle = subprocess.run(cmd_subtle, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            self.assertEqual(
                res_subtle.returncode,
                0,
                f"render_v2.py (subtle) failed:\n{res_subtle.stdout[-2500:]}",
            )
            self.assertTrue(out_subtle.is_file() and out_subtle.stat().st_size > 20000)

            # Check exact telemetry line (v4.4-A: 14.0s gap between Scene 1 fire & Scene 3 sea < 20.0s cooldown -> 1 ambience block)
            self.assertIn(
                "[ATMOSPHERE] fx=subtle applied_scenes=2 ambience_blocks=1 library_ready=2/7",
                res_subtle.stdout,
                f"Missing/wrong [ATMOSPHERE] telemetry:\n{res_subtle.stdout[-1500:]}",
            )

            # Check 0.0000s Zero-Drift duration: 32.0 + 4.0 (intro) + 4.0 (2x2.0s pauses) = 40.00s
            av = _probe_media_info(self.ffprobe_bin, out_subtle)
            self.assertAlmostEqual(av["format_dur"], 40.0, delta=0.12)
            self.assertLessEqual(
                abs(av["video_dur"] - av["audio_dur"]),
                0.05,
                f"A/V drift exceeded 0.05s: video={av['video_dur']:.4f} audio={av['audio_dur']:.4f}",
            )

            # Check Broadcast True-Peak <= -1.0 dBTP
            true_peak = _measure_true_peak_dbtp(self.ffmpeg_bin, out_subtle)
            self.assertLessEqual(true_peak, -1.0, f"Broadcast True-Peak exceeded -1.0 dBTP: {true_peak:.2f}")

            # 3B: Render same project with --atmosphere-fx off to verify:
            #   (i) custom_html Scene 2 has ZERO FX bleed
            #   (ii) fire photo Scene 1 has subtle, restrained warm glow
            out_off = proj_a / "out_off.mp4"
            cmd_off = [
                sys.executable,
                str(RENDER_DIR / "render_v2.py"),
                "--timeline", str(info_a["timeline_path"]),
                "--output", str(out_off),
                "--intro-placement", "after_hook",
                "--chapter-pause-sec", "2.0",
                "--atmosphere-fx", "off",
                "--ambience-audio", "off",
                "--fx-cache-dir", str(fx_cache_dir),
                "--no-cta",
                "--cpu",
                "--workers", "2",
            ]
            res_off = subprocess.run(cmd_off, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            self.assertEqual(res_off.returncode, 0, f"render_v2.py (off) failed:\n{res_off.stdout[-2000:]}")
            self.assertIn("[ATMOSPHERE] fx=off applied_scenes=0 ambience_blocks=0", res_off.stdout)

            # Scene 2 (custom_html) spans final [20.0..30.0] (16 hook + 4 intro = 20, +2 pause -> body 22..30)
            sc2_subtle = _extract_rgb_frame(self.ffmpeg_bin, out_subtle, 26.0)
            sc2_off = _extract_rgb_frame(self.ffmpeg_bin, out_off, 26.0)
            sc2_diff = _mean_abs_diff(sc2_subtle, sc2_off)
            self.assertLess(
                sc2_diff,
                1.0,
                f"custom_html infographic scene was unexpectedly altered by FX (mean diff={sc2_diff:.3f})",
            )

            # Scene 1 (fire photo) spans final [0..16s]; check t=5.0s subtle warming without overexposure
            sc1_subtle = _extract_rgb_frame(self.ffmpeg_bin, out_subtle, 5.0)
            sc1_off = _extract_rgb_frame(self.ffmpeg_bin, out_off, 5.0)
            sc1_diff = _mean_abs_diff(sc1_subtle, sc1_off)
            r_sub, g_sub, b_sub = _mean_channel_values(sc1_subtle)
            r_off, g_off, b_off = _mean_channel_values(sc1_off)
            self.assertGreater(sc1_diff, 0.25, f"Fire FX had no visible effect on Scene 1 (diff={sc1_diff:.3f})")
            self.assertLess(sc1_diff, 28.0, f"Fire FX too strong/fatiguing on Scene 1 (diff={sc1_diff:.3f})")
            self.assertGreater(r_sub - r_off, b_sub - b_off, "Fire FX should warm red channel more than blue")

            # 3C: Empty sfxLibraryDir with --ambience-audio on -> ZERO errors, ZERO synthetic audio
            proj_empty = tmp_dir / "proj_no_ambience"
            sfx_empty = tmp_dir / "sfx_empty"
            info_empty = _build_v42e_synthetic_project(
                proj_empty, sfx_empty, self.ffmpeg_bin, with_ambience_files=False
            )
            out_empty = proj_empty / "out_no_ambience.mp4"
            cmd_empty = [
                sys.executable,
                str(RENDER_DIR / "render_v2.py"),
                "--timeline", str(info_empty["timeline_path"]),
                "--output", str(out_empty),
                "--intro-placement", "after_hook",
                "--chapter-pause-sec", "2.0",
                "--atmosphere-fx", "subtle",
                "--ambience-audio", "on",
                "--fx-cache-dir", str(fx_cache_dir),
                "--no-cta",
                "--cpu",
                "--workers", "2",
            ]
            res_empty = subprocess.run(cmd_empty, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            self.assertEqual(
                res_empty.returncode,
                0,
                f"render_v2.py (empty ambience) failed:\n{res_empty.stdout[-2000:]}",
            )
            self.assertIn(
                "[ATMOSPHERE] fx=subtle applied_scenes=2 ambience_blocks=0 library_ready=0/7",
                res_empty.stdout,
            )
            self.assertEqual(list(sfx_empty.rglob("*")), [], "No synthetic audio files may ever be created!")

    # ------------------------------------------------------------------
    # Test 4: UI / Backend Wiring Sanity Check
    # ------------------------------------------------------------------
    def test_04_ui_and_backend_wiring(self) -> None:
        belgeselci = REPO_ROOT / "belgeselci"
        editor_ts = (belgeselci / "src" / "types" / "editor.ts").read_text(encoding="utf-8")
        defaults_ts = (belgeselci / "server" / "studioDefaults.ts").read_text(encoding="utf-8")
        api_ts = (belgeselci / "src" / "services" / "editorApi.ts").read_text(encoding="utf-8")
        server_ts = (belgeselci / "server.ts").read_text(encoding="utf-8")
        step3_tsx = (belgeselci / "src" / "components" / "Step3Export.tsx").read_text(encoding="utf-8")

        self.assertIn("AtmosphereFxMode", editor_ts)
        self.assertIn("AmbienceStatusResponse", editor_ts)
        self.assertIn("atmosphereFxMode: 'subtle'", defaults_ts)
        self.assertIn("ambienceAudioEnabled: true", defaults_ts)
        self.assertIn("/api/sfx/ambience-status", api_ts)
        self.assertIn("/api/sfx/ambience-status", server_ts)
        self.assertIn("'--atmosphere-fx'", server_ts)
        self.assertIn("'--ambience-audio'", server_ts)
        self.assertIn("ensureAmbienceDirectoryReady", server_ts)
        self.assertIn("Atmosfer Efektleri", step3_tsx)
        self.assertTrue(
            "Atmosfer Ortam Sesleri" in step3_tsx or "Dinamik Ortam Sesleri (Lokal)" in step3_tsx,
            "Expected Ambience Audio section heading in Step3Export.tsx",
        )
        self.assertIn("Sade (Önerilen)", step3_tsx)


if __name__ == "__main__":
    unittest.main(verbosity=2)
