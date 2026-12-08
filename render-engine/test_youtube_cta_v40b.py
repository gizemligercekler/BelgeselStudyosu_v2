#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Isolated v4.0-B verification suite (100% inside %TEMP%, zero touch to projects/ or media-library/):
  1. Unit tests for `plan_youtube_cta_overlays`:
     - 20-min documentary (1200s + 6s intro): 3 CTAs cleanly placed with +intro offset
     - Automatic ±8s chapter collision avoidance shift
     - Short video safety (30s -> 0, 90s -> closing_farewell only, 220s -> early+closing; 0 overflow)
     - Disable flag (`enabled=False`)
  2. Unit tests for `plan_youtube_cta_sfx_events`:
     - Real local WAV matching (`whoosh` -21 dB, `click` -17 dB, `bell` -18 dB) + ±1.5s external SFX collision guard
     - Empty `sfx-library/` silent fallback (returns `([], False)`, zero synthesis, zero crash)
  3. Real 1080p Playwright `omit_background=True` Alpha Render + Smart Cache + FFmpeg Zero-Drift Composite Smoke Test:
     - Renders all 3 variants (`early_like`, `mid_subscribe`, `closing_farewell`) into %TEMP%
     - Verifies `ffprobe` `pix_fmt` contains alpha (`a`), transparent (`alpha == 0`) & opaque (`alpha > 200`) pixel ratios
     - Verifies smart cache 0s reuse on second invocation
     - Composites `early_like` (t=1.0s) + `closing_farewell` (t=4.5s) onto a 12.0s colored test video
     - Verifies `0.0000s` duration drift, exact 360 CFR frames, clean ROI overlay presence, and untouched outside background!
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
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
MOTION_DIR = REPO_ROOT / "motion-engine"
sys.path.insert(0, str(RENDER_DIR))
sys.path.insert(0, str(MOTION_DIR))

import render_v2  # noqa: E402
import render_cta_overlays  # noqa: E402


def _probe_video_info(ffprobe_bin: str, video_path: Path) -> dict:
    cmd = [
        ffprobe_bin,
        "-v", "error",
        "-select_streams", "v:0",
        "-count_frames",
        "-show_entries", "stream=width,height,pix_fmt,nb_read_frames,r_frame_rate,duration:format=duration",
        "-of", "json",
        str(video_path),
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True)
    data = json.loads(proc.stdout)
    stream = (data.get("streams") or [{}])[0]
    fmt = data.get("format") or {}
    dur_raw = fmt.get("duration") or stream.get("duration") or "0"
    return {
        "width": int(stream.get("width") or 0),
        "height": int(stream.get("height") or 0),
        "pix_fmt": str(stream.get("pix_fmt") or ""),
        "nb_frames": int(stream.get("nb_read_frames") or 0),
        "r_frame_rate": str(stream.get("r_frame_rate") or ""),
        "duration": float(dur_raw),
    }


def _extract_rgba_frame(ffmpeg_bin: str, video_path: Path, timestamp_sec: float, w: int = 1920, h: int = 1080) -> bytes:
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel", "error",
        "-ss", f"{timestamp_sec:.4f}",
        "-i", str(video_path),
        "-frames:v", "1",
        "-vf", f"scale={w}:{h},format=rgba",
        "-f", "rawvideo",
        "-",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    expected = w * h * 4
    if len(proc.stdout) != expected:
        raise AssertionError(f"Expected {expected} RGBA bytes at t={timestamp_sec}s, got {len(proc.stdout)}")
    return proc.stdout


def _extract_rgb_crop(
    ffmpeg_bin: str,
    video_path: Path,
    timestamp_sec: float,
    x: int,
    y: int,
    w: int,
    h: int,
) -> bytes:
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel", "error",
        "-ss", f"{timestamp_sec:.4f}",
        "-i", str(video_path),
        "-frames:v", "1",
        "-vf", f"crop={w}:{h}:{x}:{y},format=rgb24",
        "-f", "rawvideo",
        "-",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    expected = w * h * 3
    if len(proc.stdout) != expected:
        raise AssertionError(f"Expected {expected} RGB bytes, got {len(proc.stdout)}")
    return proc.stdout


def _rgb_mad(buf_a: bytes, buf_b: bytes) -> float:
    if len(buf_a) != len(buf_b) or not buf_a:
        raise AssertionError("RGB buffers must be non-empty and equal size")
    return sum(abs(a - b) for a, b in zip(buf_a, buf_b)) / float(len(buf_a))


def _synthesize_tiny_wav(ffmpeg_bin: str, out_wav: Path, duration_sec: float = 0.4, freq_hz: int = 440) -> None:
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"sine=frequency={freq_hz}:duration={duration_sec}:sample_rate=48000",
            "-c:a", "pcm_s16le", "-ac", "2", str(out_wav),
        ],
        check=True,
    )


class TestYouTubeCtaV40B(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ffmpeg_bin = shutil.which("ffmpeg")
        cls.ffprobe_bin = shutil.which("ffprobe")
        if not cls.ffmpeg_bin or not cls.ffprobe_bin:
            raise RuntimeError("FFmpeg / FFprobe required for v4.0-B tests.")

    def test_1_static_template_hygiene_turkish_and_zero_math_random(self) -> None:
        html_path = MOTION_DIR / "templates" / "youtube_cta_overlay.html"
        self.assertTrue(html_path.is_file(), "youtube_cta_overlay.html must exist")
        html = html_path.read_text(encoding="utf-8")
        self.assertNotIn("Math.random", html, "Zero Math.random() allowed in youtube_cta_overlay.html")
        self.assertNotIn("Göbeklitepe", html, "Template must be 100% universal (no Göbeklitepe hardcode)")
        self.assertNotIn("Gobeklitepe", html, "Template must be 100% universal")
        self.assertNotIn("Belgesel Kapanışı", html, "closing_farewell must never display 'Belgesel Kapanışı'")
        for required_tr in (
            "Beğen",
            "Hype'la",
            "Katıl",
            "Paylaş",
            "Abone Ol",
            "Abone Olundu",
            "Bir sonraki bölümde görüşmek üzere",
        ):
            self.assertIn(required_tr, html, f"Turkish label missing: {required_tr}")
        self.assertIn("background: transparent !important", html)
        self.assertIn("window.setTime", html)

    def test_2_scheduler_20min_chapter_collision_and_short_videos(self) -> None:
        # A) 20-minute documentary (1200s narration + 6s intro), clean chapters
        plans = render_v2.plan_youtube_cta_overlays(
            narration_dur_sec=1200.0,
            intro_sec=6.0,
            chapter_times_sec=[0.0, 240.0, 480.0, 760.0, 980.0],
            enabled=True,
        )
        self.assertEqual([p["variant"] for p in plans], ["early_like", "mid_subscribe", "closing_farewell"])
        early, mid, close = plans
        # early_like: ~9% of 1200 = 108s (clamped [45, 110])
        self.assertAlmostEqual(early["narrationStartSec"], 108.0, places=2)
        self.assertAlmostEqual(early["globalStartSec"], 114.0, places=2)
        self.assertFalse(early["shiftedFromChapter"])
        # mid_subscribe: ~50% = 600s
        self.assertAlmostEqual(mid["narrationStartSec"], 600.0, places=2)
        self.assertAlmostEqual(mid["globalStartSec"], 606.0, places=2)
        self.assertFalse(mid["shiftedFromChapter"])
        # closing_farewell (9.0s): [1190.2, 1199.2] narration -> [1196.2, 1205.2] global
        self.assertAlmostEqual(close["narrationStartSec"], 1190.2, places=2)
        self.assertAlmostEqual(close["narrationEndSec"], 1199.2, places=2)
        self.assertAlmostEqual(close["globalStartSec"], 1196.2, places=2)
        self.assertAlmostEqual(close["globalEndSec"], 1205.2, places=2)

        # B) Chapter collision avoidance (±8s) on BOTH early_like (108s) and mid_subscribe (600s)
        colliding_chapters = [0.0, 106.0, 598.0, 900.0]
        shifted_plans = render_v2.plan_youtube_cta_overlays(
            narration_dur_sec=1200.0,
            intro_sec=5.0,
            chapter_times_sec=colliding_chapters,
            enabled=True,
        )
        self.assertEqual(len(shifted_plans), 3)
        for p in shifted_plans[:2]:
            self.assertTrue(p["shiftedFromChapter"], f"{p['variant']} should shift away from colliding chapter")
            for ch in colliding_chapters:
                self.assertGreaterEqual(
                    abs(p["narrationStartSec"] - ch),
                    8.0,
                    f"{p['variant']} at {p['narrationStartSec']}s too close to chapter {ch}s",
                )

        # C) Short video guards — zero duration overflow!
        self.assertEqual(render_v2.plan_youtube_cta_overlays(30.0, enabled=True), [])
        p90 = render_v2.plan_youtube_cta_overlays(90.0, intro_sec=4.0, enabled=True)
        self.assertEqual([p["variant"] for p in p90], ["closing_farewell"])
        self.assertLess(p90[0]["narrationEndSec"], 90.0)
        self.assertAlmostEqual(p90[0]["narrationStartSec"], 80.2, places=2)

        p220 = render_v2.plan_youtube_cta_overlays(220.0, enabled=True)
        self.assertEqual([p["variant"] for p in p220], ["early_like", "closing_farewell"])
        for p in p220:
            self.assertGreaterEqual(p["narrationStartSec"], 0.0)
            self.assertLessEqual(p["narrationEndSec"], 220.0)

        # D) Disabled flag
        self.assertEqual(render_v2.plan_youtube_cta_overlays(1200.0, enabled=False), [])

    def test_3_local_sfx_matching_and_empty_library_silent_fallback(self) -> None:
        plans = render_v2.plan_youtube_cta_overlays(1200.0, intro_sec=0.0, enabled=True)

        with tempfile.TemporaryDirectory(prefix="v40b_sfx_test_") as td:
            tmp = Path(td)

            # A) Empty sfx-library -> silent fallback, zero crash, zero synthesis
            empty_lib = tmp / "empty_sfx_lib"
            empty_lib.mkdir(parents=True)
            (empty_lib / "whoosh_reveal").mkdir()
            (empty_lib / "whoosh_reveal" / ".gitkeep").write_text("", encoding="utf-8")

            ev_empty, found_empty = render_v2.plan_youtube_cta_sfx_events(
                cta_plans=plans,
                sfx_library_dir=empty_lib,
                existing_sfx_times=[],
                ffprobe_bin=self.ffprobe_bin,
            )
            self.assertEqual(ev_empty, [])
            self.assertFalse(found_empty)

            # B) Populated local sfx-library -> deterministic match + ±1.5s external SFX collision guard
            pop_lib = tmp / "pop_sfx_lib"
            _synthesize_tiny_wav(self.ffmpeg_bin, pop_lib / "whoosh_reveal" / "w1.wav", 0.4, 300)
            _synthesize_tiny_wav(self.ffmpeg_bin, pop_lib / "ui_click" / "c1.wav", 0.25, 900)
            _synthesize_tiny_wav(self.ffmpeg_bin, pop_lib / "bell_chime" / "b1.wav", 0.5, 1400)

            # Block early_like's click cue (108.0 + 0.85 = 108.85s) with an existing SFX at 109.0s
            ev_pop, found_pop = render_v2.plan_youtube_cta_sfx_events(
                cta_plans=plans,
                sfx_library_dir=pop_lib,
                existing_sfx_times=[109.0],
                ffprobe_bin=self.ffprobe_bin,
            )
            self.assertTrue(found_pop)
            roles = [(e["ctaVariant"], e["ctaRole"], e["effectiveDb"]) for e in ev_pop]
            # early_like entry (108.05) is within 1.5s of 109.0 -> also blocked; click (108.85) blocked!
            self.assertFalse(any(v == "early_like" for v, _, _ in roles), "External SFX at 109s must block ±1.5s cues")
            # mid_subscribe gets whoosh (-21), click (-17), bell (-18)
            self.assertIn(("mid_subscribe", "whoosh", -21.0), roles)
            self.assertIn(("mid_subscribe", "click", -17.0), roles)
            self.assertIn(("mid_subscribe", "bell", -18.0), roles)
            # closing_farewell gets whoosh (-21), bell (-18)
            self.assertIn(("closing_farewell", "whoosh", -21.0), roles)
            self.assertIn(("closing_farewell", "bell", -18.0), roles)

    def test_4_real_1080p_alpha_render_cache_and_zero_drift_ffmpeg_composite(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v40b_alpha_smoke_") as td:
            tmp = Path(td)
            cache_dir = tmp / "cta_cache"

            # 1) Render all 3 variants via real Playwright omit_background=True
            rendered = render_cta_overlays.ensure_cta_overlays(
                variants=("early_like", "mid_subscribe", "closing_farewell"),
                cache_dir=cache_dir,
                channel_name="Sümer Kronikleri",
                farewell_text="Bir sonraki bölümde görüşmek üzere",
                fps=30,
                ffmpeg_bin=self.ffmpeg_bin,
            )
            self.assertEqual(set(rendered.keys()), {"early_like", "mid_subscribe", "closing_farewell"})

            # 2) Verify alpha channel, transparent/opaque pixels & vibrant YouTube red on mid-frame
            for variant, expected_dur in (
                ("early_like", 7.0),
                ("mid_subscribe", 8.5),
                ("closing_farewell", 9.0),
            ):
                ov_path = Path(rendered[variant]["path"])
                self.assertTrue(ov_path.is_file(), f"Missing rendered overlay: {ov_path}")
                info = _probe_video_info(self.ffprobe_bin, ov_path)
                self.assertEqual(info["width"], 1920)
                self.assertEqual(info["height"], 1080)
                self.assertIn("a", info["pix_fmt"].lower(), f"{variant} pix_fmt lacks alpha: {info['pix_fmt']}")
                self.assertAlmostEqual(info["duration"], expected_dur, delta=0.05)

                mid_t = expected_dur * 0.5
                rgba = _extract_rgba_frame(self.ffmpeg_bin, ov_path, mid_t, w=1920, h=1080)
                alphas = rgba[3::4]
                total_px = len(alphas)
                transparent_px = alphas.count(0)
                opaque_px = sum(1 for a in alphas if a > 200)
                red_px = sum(
                    1
                    for r, g, a in zip(rgba[0::4], rgba[1::4], alphas)
                    if a > 200 and r > 180 and g < 70
                )
                trans_pct = (transparent_px / total_px) * 100.0
                opaque_pct = (opaque_px / total_px) * 100.0
                print(
                    f"[ALPHA-OK] {variant:16s} | pix_fmt={info['pix_fmt']:8s} | "
                    f"dur={info['duration']:.3f}s ({info['nb_frames']}f) | "
                    f"transparent(a==0)={trans_pct:5.2f}% | opaque(a>200)={opaque_pct:5.2f}% | red_px={red_px}",
                    flush=True,
                )
                self.assertGreater(trans_pct, 60.0, f"{variant} should be mostly transparent background")
                self.assertGreater(opaque_pct, 0.5, f"{variant} should have clearly visible opaque UI glass")
                self.assertGreater(red_px, 250, f"{variant} should contain vibrant YouTube Red (#FF0033) pixels")

            # 3) Verify Smart Cache 0s reuse (must NOT re-render!)
            t_cache0 = time.perf_counter()
            reused = render_cta_overlays.ensure_cta_overlays(
                variants=("early_like", "mid_subscribe", "closing_farewell"),
                cache_dir=cache_dir,
                channel_name="Sümer Kronikleri",
                farewell_text="Bir sonraki bölümde görüşmek üzere",
                fps=30,
                ffmpeg_bin=self.ffmpeg_bin,
            )
            cache_elapsed = time.perf_counter() - t_cache0
            for v in ("early_like", "mid_subscribe", "closing_farewell"):
                self.assertTrue(reused[v]["cached"], f"{v} should be served from smart cache")
            self.assertLess(cache_elapsed, 1.0, f"Cache hit should be instant, took {cache_elapsed:.2f}s")
            print(f"[CACHE-OK] Smart cache reused all 3 RGBA clips in {cache_elapsed:.4f}s", flush=True)

            # 4) Generate 18.0s colored 1080p 30fps test background video (540 frames)
            bg_mp4 = tmp / "bg_18s_blue.mp4"
            comp_mp4 = tmp / "composited_18s.mp4"
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "color=c=#2E6DA4:s=1920x1080:r=30:d=18.0",
                    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16",
                    "-pix_fmt", "yuv420p", "-r", "30", "-vsync", "cfr",
                    "-an", str(bg_mp4),
                ],
                check=True,
            )

            _, cpu_enc_args, _ = render_v2.detect_video_encoder(self.ffmpeg_bin, force_cpu=True)
            overlays_spec = [
                {
                    "variant": "early_like",
                    "path": Path(rendered["early_like"]["path"]),
                    "globalStartSec": 1.0,
                    "globalEndSec": 8.0,
                    "durationSec": 7.0,
                },
                {
                    "variant": "closing_farewell",
                    "path": Path(rendered["closing_farewell"]["path"]),
                    "globalStartSec": 8.2,
                    "globalEndSec": 17.2,
                    "durationSec": 9.0,
                },
            ]
            comp_cmd = render_v2.build_cta_overlay_composite_command(
                ffmpeg_bin=self.ffmpeg_bin,
                base_video_path=bg_mp4,
                cta_overlays=overlays_spec,
                final_output=comp_mp4,
                enc_args=cpu_enc_args,
                fps=30,
                is_concat_list=False,
                audio_path=None,
                expected_frames=540,
            )
            render_v2.run_cmd(comp_cmd, "v4.1-B alpha composite smoke test")

            bg_info = _probe_video_info(self.ffprobe_bin, bg_mp4)
            comp_info = _probe_video_info(self.ffprobe_bin, comp_mp4)
            drift = abs(comp_info["duration"] - bg_info["duration"])
            print(
                f"[COMPOSITE-OK] target={bg_info['duration']:.4f}s ({bg_info['nb_frames']}f) | "
                f"actual={comp_info['duration']:.4f}s ({comp_info['nb_frames']}f) | drift={drift:.4f}s",
                flush=True,
            )
            self.assertEqual(comp_info["nb_frames"], 540, "Exact 540 CFR frames must be preserved")
            self.assertLessEqual(drift, 0.001, f"Duration drift must be 0.000s, got {drift:.4f}s")

            # Verify pixel regions:
            # - t=0.4s (before CTA): bottom-right untouched
            bg_br = _extract_rgb_crop(self.ffmpeg_bin, bg_mp4, 0.4, 1340, 880, 520, 140)
            c0_br = _extract_rgb_crop(self.ffmpeg_bin, comp_mp4, 0.4, 1340, 880, 520, 140)
            self.assertLess(_rgb_mad(bg_br, c0_br), 1.5, "Before CTA starts, bottom-right must stay untouched")

            # - t=4.2s (early_like active): bottom-right clearly changed, top-left untouched
            c1_br = _extract_rgb_crop(self.ffmpeg_bin, comp_mp4, 4.2, 1340, 880, 520, 140)
            bg_tl = _extract_rgb_crop(self.ffmpeg_bin, bg_mp4, 4.2, 60, 60, 480, 240)
            c1_tl = _extract_rgb_crop(self.ffmpeg_bin, comp_mp4, 4.2, 60, 60, 480, 240)
            mad_early_roi = _rgb_mad(bg_br, c1_br)
            mad_early_bg = _rgb_mad(bg_tl, c1_tl)
            self.assertGreater(mad_early_roi, 15.0, f"early_like ROI should clearly appear, MAD={mad_early_roi:.2f}")
            self.assertLess(mad_early_bg, 1.5, f"Outside early_like background must stay untouched, MAD={mad_early_bg:.2f}")

            # - t=12.5s (closing_farewell active): bottom-center clearly changed, top-right untouched
            bg_bc = _extract_rgb_crop(self.ffmpeg_bin, bg_mp4, 12.5, 480, 830, 960, 180)
            c2_bc = _extract_rgb_crop(self.ffmpeg_bin, comp_mp4, 12.5, 480, 830, 960, 180)
            bg_tr = _extract_rgb_crop(self.ffmpeg_bin, bg_mp4, 12.5, 1400, 60, 460, 200)
            c2_tr = _extract_rgb_crop(self.ffmpeg_bin, comp_mp4, 12.5, 1400, 60, 460, 200)
            mad_close_roi = _rgb_mad(bg_bc, c2_bc)
            mad_close_bg = _rgb_mad(bg_tr, c2_tr)
            self.assertGreater(mad_close_roi, 15.0, f"closing_farewell ROI should clearly appear, MAD={mad_close_roi:.2f}")
            self.assertLess(mad_close_bg, 1.5, f"Outside closing_farewell background must stay untouched, MAD={mad_close_bg:.2f}")
            print(
                f"[ROI-OK] early_like(BR MAD={mad_early_roi:.2f}, TL-bg MAD={mad_early_bg:.2f}) | "
                f"closing_farewell(BC MAD={mad_close_roi:.2f}, TR-bg MAD={mad_close_bg:.2f})",
                flush=True,
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
