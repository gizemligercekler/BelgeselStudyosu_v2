#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Isolated v4.1-B verification suite (100% inside %TEMP%, zero touch to projects/ or media-library/):
  1. 2-Phase Cinematic Camera Choreography (`render_v2.py`):
     - Deterministic variety check (no consecutive repeats, ~45-55% compound moves on >=7.0s photos)
     - Real 1080p 30fps CFR 8.0s renders for all 4 new compound moves:
         * zoom_then_pan_right ("Yaklas + Saga Kay")
         * pan_left_then_zoom_in ("Sola Tara + Odaklan")
         * zoom_out_then_pan_left ("Geri Cekil + Sola Kay")
         * tilt_up_then_zoom ("Yukari Tilt + Odaklan")
     - Verifies exact 8.0000s duration (240 CFR frames, drift = 0.0000s),
       distinct Phase 1 (t=0.5s -> t=3.8s) and Phase 2 (t=4.2s -> t=7.5s) motion (MAD > 2.0),
       and ZERO black borders/overflow across all 4 frame edges!
  2. Viral Red-White YouTube CTA Overlays (`v4.1-B`):
     - Template hygiene: 0 Math.random(), `node --check` valid JS, all Turkish labels, no topic hardcoding
     - Real 1080p `argb` alpha renders for 7.0s / 8.5s / 9.0s variants
     - Verifies transparent background (`alpha == 0`), vibrant YouTube Red (`R > 180 & G < 70`),
       and `0.0000s` FFmpeg `format=yuv420` composite drift!
  3. Interactive Luxury `brand_outro.html` (`v4.1-B`):
     - Template hygiene: 0 Math.random(), `node --check` valid JS, all Turkish labels,
       and `belgeselci/server.ts` cache-bust version `v4.1-B`
     - Real 10.0s 1080p 30fps CFR Playwright smoke render inside %TEMP%
     - Verifies live animated deltas between t=1.5s vs t=5.5s vs t=8.5s (`MAD > 1.5`)!
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import shutil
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


def _extract_rgb_frame(ffmpeg_bin: str, video_path: Path, timestamp_sec: float, w: int = 480, h: int = 270) -> bytes:
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel", "error",
        "-ss", f"{timestamp_sec:.4f}",
        "-i", str(video_path),
        "-frames:v", "1",
        "-vf", f"scale={w}:{h},format=rgb24",
        "-f", "rawvideo",
        "-",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    expected = w * h * 3
    if len(proc.stdout) != expected:
        raise AssertionError(f"Expected {expected} RGB bytes at t={timestamp_sec}s, got {len(proc.stdout)}")
    return proc.stdout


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


def _rgb_mad(buf_a: bytes, buf_b: bytes) -> float:
    if len(buf_a) != len(buf_b) or not buf_a:
        raise AssertionError("RGB buffers must be non-empty and equal size")
    return sum(abs(a - b) for a, b in zip(buf_a, buf_b)) / float(len(buf_a))


def _check_no_black_borders(rgb_buf: bytes, w: int, h: int) -> tuple[float, float, float, float]:
    """Computes mean luma on top, bottom, left, right 2-pixel border strips."""
    def _px_luma(x: int, y: int) -> float:
        idx = (y * w + x) * 3
        return 0.299 * rgb_buf[idx] + 0.587 * rgb_buf[idx + 1] + 0.114 * rgb_buf[idx + 2]

    top = sum(_px_luma(x, y) for y in (0, 1) for x in range(0, w, 4)) / (2 * len(range(0, w, 4)))
    bottom = sum(_px_luma(x, y) for y in (h - 2, h - 1) for x in range(0, w, 4)) / (2 * len(range(0, w, 4)))
    left = sum(_px_luma(x, y) for x in (0, 1) for y in range(0, h, 4)) / (2 * len(range(0, h, 4)))
    right = sum(_px_luma(x, y) for x in (w - 2, w - 1) for y in range(0, h, 4)) / (2 * len(range(0, h, 4)))
    return (top, bottom, left, right)


def _node_syntax_check_html_scripts(node_bin: str, html_path: Path) -> None:
    html = html_path.read_text(encoding="utf-8")
    scripts = re.findall(r"<script[^>]*>([\s\S]*?)</script>", html, flags=re.IGNORECASE)
    if not scripts:
        raise AssertionError(f"No <script> tag found in {html_path}")
    with tempfile.TemporaryDirectory(prefix="v41b_nodecheck_") as td:
        for i, code in enumerate(scripts):
            js_file = Path(td) / f"{html_path.stem}_{i}.js"
            js_file.write_text(code, encoding="utf-8")
            proc = subprocess.run(
                [node_bin, "--check", str(js_file)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            if proc.returncode != 0:
                raise AssertionError(f"node --check failed for {html_path.name}: {proc.stderr}")


def _generate_high_detail_test_photo(ffmpeg_bin: str, out_png: Path) -> None:
    """Generates a bright, non-black, high-detail 2560x1440 synthetic photograph inside %TEMP%."""
    # Rich multi-frequency geometric gradient + fine color grid (min luma well above 45 everywhere!)
    vf = (
        "geq="
        "r='128+65*sin(X/24)+45*cos(Y/18)+15*sin((X+Y)/12)':"
        "g='128+55*cos(X/19)+55*sin(Y/23)+15*cos((X-Y)/11)':"
        "b='132+50*sin((X-Y)/28)+50*cos((X+Y)/21)'"
    )
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "color=c=#808080:s=2560x1440:d=0.1",
            "-vf", vf,
            "-frames:v", "1",
            str(out_png),
        ],
        check=True,
    )


class TestV41BCameraCtaOutro(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ffmpeg_bin = shutil.which("ffmpeg")
        cls.ffprobe_bin = shutil.which("ffprobe")
        cls.node_bin = shutil.which("node")
        if not cls.ffmpeg_bin or not cls.ffprobe_bin:
            raise RuntimeError("FFmpeg / FFprobe required for v4.1-B tests.")
        if not cls.node_bin:
            raise RuntimeError("Node.js required for `node --check` template syntax verification.")

    def test_1_camera_choreographer_rules_and_labels(self) -> None:
        # 12 photo scenes >= 7.0s -> ~50% compound, 0 consecutive duplicates
        scenes = [
            {"is_video": False, "camera_motion": "zoom_in", "raw": {"cameraMotion": "zoom_in"}}
            for _ in range(12)
        ]
        durs = [8.5] * 12
        stats = render_v2.assign_photo_camera_motions(scenes, durs)
        self.assertEqual(stats["photo_total"], 12)
        ratio = stats["compound_count"] / float(stats["photo_total"])
        self.assertGreaterEqual(ratio, 0.45, f"Compound ratio too low: {ratio:.2f}")
        self.assertLessEqual(ratio, 0.55, f"Compound ratio too high: {ratio:.2f}")

        motions = [s["camera_motion"] for s in scenes]
        for i in range(1, len(motions)):
            self.assertNotEqual(motions[i], motions[i - 1], f"Consecutive duplicate motion at {i}: {motions}")

        # Short photos (< 7.0s) stay single-axis and still never repeat
        short_scenes = [
            {"is_video": False, "camera_motion": "zoom_in", "raw": {"cameraMotion": "zoom_in"}}
            for _ in range(6)
        ]
        short_stats = render_v2.assign_photo_camera_motions(short_scenes, [5.0] * 6)
        self.assertEqual(short_stats["compound_count"], 0)
        for i in range(1, len(short_scenes)):
            self.assertNotEqual(short_scenes[i]["camera_motion"], short_scenes[i - 1]["camera_motion"])

        # Expected labels
        self.assertEqual(render_v2.CAMERA_MOTION_LABELS["zoom_then_pan_right"], "Yaklas + Saga Kay")
        self.assertEqual(render_v2.CAMERA_MOTION_LABELS["pan_left_then_zoom_in"], "Sola Tara + Odaklan")
        self.assertEqual(render_v2.CAMERA_MOTION_LABELS["zoom_out_then_pan_left"], "Geri Cekil + Sola Kay")
        self.assertEqual(render_v2.CAMERA_MOTION_LABELS["tilt_up_then_zoom"], "Yukari Tilt + Odaklan")

    def test_2_four_compound_2phase_camera_moves_1080p_render(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v41b_cam_") as td:
            tmp = Path(td)
            photo = tmp / "detail_2560x1440.png"
            _generate_high_detail_test_photo(self.ffmpeg_bin, photo)
            self.assertTrue(photo.is_file() and photo.stat().st_size > 10_000)

            fps = 30
            dur_sec = 8.0
            total_frames = int(round(dur_sec * fps))  # 240 frames

            for motion in render_v2.COMPOUND_CAMERA_MOTIONS:
                out_mp4 = tmp / f"cam_{motion}.mp4"
                chain = render_v2.build_compound_zoompan_chain(
                    motion=motion,
                    start_frame=0,
                    seg_frames=total_frames,
                    total_frames=total_frames,
                    fps=fps,
                )
                self.assertIn("clip(", chain, f"{motion} must enforce clip() border safety")
                self.assertIn("iw-iw/zoom", chain, f"{motion} must clamp x to iw-iw/zoom")
                self.assertIn("ih-ih/zoom", chain, f"{motion} must clamp y to ih-ih/zoom")
                self.assertIn("flags=lanczos", chain, f"{motion} must supersample with lanczos")

                cmd = [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-i", str(photo),
                    "-vf", f"{chain},tpad=stop_mode=clone:stop=1,setpts=N/({fps}*TB),setsar=1,fps={fps},format=yuv420p",
                    "-frames:v", str(total_frames),
                    "-r", str(fps),
                    "-vsync", "cfr",
                    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16",
                    "-pix_fmt", "yuv420p",
                    "-an", str(out_mp4),
                ]
                subprocess.run(cmd, check=True)

                info = _probe_video_info(self.ffprobe_bin, out_mp4)
                drift = abs(info["duration"] - dur_sec)
                self.assertEqual(info["width"], 1920)
                self.assertEqual(info["height"], 1080)
                self.assertEqual(info["nb_frames"], total_frames, f"{motion} expected {total_frames} frames")
                self.assertLessEqual(drift, 0.001, f"{motion} drift={drift:.4f}s")

                # Phase 1 motion (t=0.5s -> t=3.8s) and Phase 2 motion (t=4.2s -> t=7.5s)
                f_05 = _extract_rgb_frame(self.ffmpeg_bin, out_mp4, 0.5, 480, 270)
                f_38 = _extract_rgb_frame(self.ffmpeg_bin, out_mp4, 3.8, 480, 270)
                f_42 = _extract_rgb_frame(self.ffmpeg_bin, out_mp4, 4.2, 480, 270)
                f_75 = _extract_rgb_frame(self.ffmpeg_bin, out_mp4, 7.5, 480, 270)

                mad_p1 = _rgb_mad(f_05, f_38)
                mad_p2 = _rgb_mad(f_42, f_75)

                # Border luma safety across all 4 frames (top, bottom, left, right must never be black == 0)
                min_border = min(
                    min(_check_no_black_borders(buf, 480, 270))
                    for buf in (f_05, f_38, f_42, f_75)
                )

                label = render_v2.CAMERA_MOTION_LABELS[motion]
                print(
                    f"[CAM-2PHASE-OK] {motion:24s} ({label:21s}) | "
                    f"dur={info['duration']:.4f}s ({info['nb_frames']}f, drift={drift:.4f}s) | "
                    f"Phase1 MAD={mad_p1:5.2f} | Phase2 MAD={mad_p2:5.2f} | min_border_luma={min_border:5.1f}",
                    flush=True,
                )
                self.assertGreater(mad_p1, 2.0, f"{motion} Phase 1 motion too small: MAD={mad_p1:.2f}")
                self.assertGreater(mad_p2, 2.0, f"{motion} Phase 2 motion too small: MAD={mad_p2:.2f}")
                self.assertGreater(min_border, 20.0, f"{motion} detected black border/overflow: luma={min_border:.2f}")

    def test_3_cta_v41b_hygiene_red_white_alpha_and_node_check(self) -> None:
        cta_html = MOTION_DIR / "templates" / "youtube_cta_overlay.html"
        _node_syntax_check_html_scripts(self.node_bin, cta_html)
        raw = cta_html.read_text(encoding="utf-8")
        self.assertNotIn("Math.random", raw)
        self.assertNotIn("Belgesel Kapanışı", raw)
        self.assertNotIn("Göbeklitepe", raw)
        self.assertEqual(render_cta_overlays.CTA_TEMPLATE_VERSION, "v4.1-B")
        self.assertEqual(render_cta_overlays.CTA_VARIANT_DURATIONS, {
            "early_like": 7.0,
            "mid_subscribe": 8.5,
            "closing_farewell": 9.0,
        })
        self.assertEqual(render_v2.CTA_VARIANT_DURATIONS, render_cta_overlays.CTA_VARIANT_DURATIONS)
        for tr_label in ("Beğen", "Hype'la", "Katıl", "Paylaş", "Abone Ol", "Abone Olundu", "Bir sonraki bölümde görüşmek üzere"):
            self.assertIn(tr_label, raw, f"Missing Turkish label in CTA template: {tr_label}")

        with tempfile.TemporaryDirectory(prefix="v41b_cta_") as td:
            tmp = Path(td)
            cache_dir = tmp / "cta_cache"
            rendered = render_cta_overlays.ensure_cta_overlays(
                variants=("early_like", "mid_subscribe", "closing_farewell"),
                cache_dir=cache_dir,
                channel_name="Sümer Kronikleri",
                farewell_text="Bir sonraki bölümde görüşmek üzere",
                fps=30,
                ffmpeg_bin=self.ffmpeg_bin,
            )

            for variant, expected_dur in (
                ("early_like", 7.0),
                ("mid_subscribe", 8.5),
                ("closing_farewell", 9.0),
            ):
                ov_path = Path(rendered[variant]["path"])
                info = _probe_video_info(self.ffprobe_bin, ov_path)
                self.assertIn("a", info["pix_fmt"].lower())
                self.assertEqual(info["nb_frames"], int(round(expected_dur * 30)))
                self.assertAlmostEqual(info["duration"], expected_dur, delta=0.005)

                rgba = _extract_rgba_frame(self.ffmpeg_bin, ov_path, expected_dur * 0.5, 1920, 1080)
                alphas = rgba[3::4]
                trans_pct = (alphas.count(0) / float(len(alphas))) * 100.0
                red_px = sum(
                    1
                    for r, g, a in zip(rgba[0::4], rgba[1::4], alphas)
                    if a > 200 and r > 180 and g < 70
                )
                print(
                    f"[CTA-v41B-OK] {variant:16s} | dur={info['duration']:.4f}s ({info['nb_frames']}f) | "
                    f"pix_fmt={info['pix_fmt']} | alpha==0={trans_pct:5.2f}% | red_px(R>180,G<70)={red_px}",
                    flush=True,
                )
                self.assertGreater(trans_pct, 60.0)
                self.assertGreater(red_px, 250, f"{variant} lacks vibrant YouTube red pixels")

            # Zero-drift composite check with format=yuv420
            bg_mp4 = tmp / "bg_12s.mp4"
            comp_mp4 = tmp / "comp_12s.mp4"
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "color=c=#2E6DA4:s=1920x1080:r=30:d=12.0",
                    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16",
                    "-pix_fmt", "yuv420p", "-r", "30", "-vsync", "cfr",
                    "-an", str(bg_mp4),
                ],
                check=True,
            )
            _, cpu_enc_args, _ = render_v2.detect_video_encoder(self.ffmpeg_bin, force_cpu=True)
            comp_cmd = render_v2.build_cta_overlay_composite_command(
                ffmpeg_bin=self.ffmpeg_bin,
                base_video_path=bg_mp4,
                cta_overlays=[
                    {
                        "variant": "mid_subscribe",
                        "path": Path(rendered["mid_subscribe"]["path"]),
                        "globalStartSec": 1.5,
                        "globalEndSec": 10.0,
                        "durationSec": 8.5,
                    }
                ],
                final_output=comp_mp4,
                enc_args=cpu_enc_args,
                fps=30,
                is_concat_list=False,
                audio_path=None,
                expected_frames=360,
            )
            self.assertTrue(any("format=yuv420" in arg for arg in comp_cmd))
            render_v2.run_cmd(comp_cmd, "v4.1-B mid_subscribe composite test")
            comp_info = _probe_video_info(self.ffprobe_bin, comp_mp4)
            drift = abs(comp_info["duration"] - 12.0)
            print(
                f"[CTA-COMP-OK] mid_subscribe 8.5s composite | dur={comp_info['duration']:.4f}s "
                f"({comp_info['nb_frames']}f) | drift={drift:.4f}s",
                flush=True,
            )
            self.assertEqual(comp_info["nb_frames"], 360)
            self.assertLessEqual(drift, 0.001)

    def test_4_interactive_luxury_brand_outro_1080p_smoke_render(self) -> None:
        outro_html = MOTION_DIR / "templates" / "brand_outro.html"
        _node_syntax_check_html_scripts(self.node_bin, outro_html)
        raw = outro_html.read_text(encoding="utf-8")
        self.assertNotIn("Math.random", raw)
        self.assertNotIn("Göbeklitepe", raw)
        for tr_label in (
            "İzlediğiniz için teşekkürler",
            "Sıradaki Belgesel",
            "Oynatma Listesi",
            "Abone Ol",
            "Abone Olundu",
            "Katıl",
            "Beğen",
            "Hype'la",
        ):
            self.assertIn(tr_label, raw, f"Missing Turkish label in brand_outro.html: {tr_label}")

        # Verify cache-bust version in belgeselci/server.ts
        server_ts = (REPO_ROOT / "belgeselci" / "server.ts").read_text(encoding="utf-8")
        self.assertIn("v: 'v4.1-B'", server_ts, "belgeselci/server.ts outro cache version must be bumped to v4.1-B")

        with tempfile.TemporaryDirectory(prefix="v41b_outro_") as td:
            tmp = Path(td)
            outro_mp4 = tmp / "brand_outro_10s.mp4"
            brand_logo = REPO_ROOT / "brand-assets" / "channel_logo.png"
            payload = {
                "durationSec": 10.0,
                "outroTitle": "İzlediğiniz için teşekkürler",
                "outroSubtitle": "Yeni bölümler için abone olmayı unutmayın",
            }
            if brand_logo.is_file():
                payload["imagePath"] = str(brand_logo)
                payload["logoPath"] = str(brand_logo)

            cmd = [
                sys.executable,
                str(MOTION_DIR / "render_motion.py"),
                "--template", "brand_outro",
                "--data-json", json.dumps(payload, ensure_ascii=False),
                "--base-dir", str(REPO_ROOT / "brand-assets"),
                "--duration", "10.0",
                "--out", str(outro_mp4),
            ]
            subprocess.run(cmd, check=True)
            self.assertTrue(outro_mp4.is_file() and outro_mp4.stat().st_size > 20_000)

            info = _probe_video_info(self.ffprobe_bin, outro_mp4)
            drift = abs(info["duration"] - 10.0)
            self.assertEqual(info["width"], 1920)
            self.assertEqual(info["height"], 1080)
            self.assertEqual(info["nb_frames"], 300)
            self.assertLessEqual(drift, 0.005)

            f15 = _extract_rgb_frame(self.ffmpeg_bin, outro_mp4, 1.5, 480, 270)
            f55 = _extract_rgb_frame(self.ffmpeg_bin, outro_mp4, 5.5, 480, 270)
            f85 = _extract_rgb_frame(self.ffmpeg_bin, outro_mp4, 8.5, 480, 270)
            mad_15_55 = _rgb_mad(f15, f55)
            mad_55_85 = _rgb_mad(f55, f85)
            print(
                f"[OUTRO-v41B-OK] dur={info['duration']:.4f}s ({info['nb_frames']}f, drift={drift:.4f}s) | "
                f"MAD(1.5s->5.5s)={mad_15_55:.2f} | MAD(5.5s->8.5s)={mad_55_85:.2f}",
                flush=True,
            )
            self.assertGreater(mad_15_55, 1.5, f"Outro t=1.5s->5.5s animation delta too low: {mad_15_55:.2f}")
            self.assertGreater(mad_55_85, 1.5, f"Outro t=5.5s->8.5s animation delta too low: {mad_55_85:.2f}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
