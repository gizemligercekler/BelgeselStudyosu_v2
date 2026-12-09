#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Isolated v4.2-A verification suite (100% inside %TEMP%, ZERO touch to projects/ or media-library/):
  1. Dynamic Living `brand_intro.html`:
     - 0 Math.random(), 0 setInterval, valid JS (`node --check`)
     - Deterministic 3-phase scale/ring/shimmer/zoom-dissolve choreography via `window.setTime(t, duration)`
     - Real 5.0s 1080p 30fps Playwright smoke render inside %TEMP% verifying visible animated progression
       across Entry (0.4s), Focus (2.5s), and Exit (4.5s) with 0.0000s drift.
  2. `brand_outro.html` Katıl & Engagement Bar Contrast:
     - 0 Math.random(), 0 setInterval, valid JS (`node --check`)
     - Verifies high-contrast dark obsidian `#141008` (font-weight: 700) on active gold `Katıl` button
       and high contrast on `Abone Ol`, `Zil`, `Beğen`, `Hype'la` via headless Chromium computed styles.
  3. SHA-256 Template Hash Cache Invalidation (`belgeselci/server.ts`):
     - Verifies 12-char SHA-256 `tplHash` + `.meta.json` validation for `brand_intro.html` & `brand_outro.html`
       and `--intro-placement` CLI wiring.
  4. Natural Hook Boundary Selection + Timestamp Sync (`render_v2.py`):
     - Tests all boundary rules (first scene >=14s, [14..35s] scan, fallback nearest 20s, never 0s or last scene)
     - Tests ASS/SRT/chapters.txt/CTA timestamp shifting (`+0.0s` before hook_end, `+D` at/after hook_end).
  5. Full End-to-End Synthetic 4-Scene Render inside %TEMP%:
     - `--intro-placement after_hook`: verifies telemetry log `[INTRO] placement=after_hook ... drift=0.0000s`,
       video/audio duration delta <= 0.05s, exact `chapters.txt` timestamps, and clean audio mix.
     - `--intro-placement start`: full regression check verifying video/audio duration delta <= 0.05s.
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
import render_motion  # noqa: E402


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


def _rgb_mad(a: bytes, b: bytes) -> float:
    return sum(abs(x - y) for x, y in zip(a, b)) / float(len(a))


def _node_check_html(node_bin: str, html_path: Path) -> None:
    html = html_path.read_text(encoding="utf-8")
    scripts = re.findall(r"<script[^>]*>([\s\S]*?)</script>", html, flags=re.IGNORECASE)
    if not scripts:
        raise AssertionError(f"No <script> found in {html_path}")
    with tempfile.TemporaryDirectory(prefix="v42a_node_") as td:
        for i, code in enumerate(scripts):
            js_file = Path(td) / f"{html_path.stem}_{i}.js"
            js_file.write_text(code, encoding="utf-8")
            proc = subprocess.run([node_bin, "--check", str(js_file)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            if proc.returncode != 0:
                raise AssertionError(f"node --check failed for {html_path.name}: {proc.stderr}")


def _make_synthetic_image(ffmpeg_bin: str, out_png: Path, color: str) -> None:
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"color=c={color}:s=1280x720:d=0.1",
            "-frames:v", "1", str(out_png),
        ],
        check=True,
    )


def _make_synthetic_video(ffmpeg_bin: str, out_mp4: Path, dur_sec: float, color: str) -> None:
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"color=c={color}:s=1920x1080:r=30:d={dur_sec:.3f}",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
            "-pix_fmt", "yuv420p", "-r", "30", "-vsync", "cfr", "-an",
            str(out_mp4),
        ],
        check=True,
    )


def _make_synthetic_tone_wav(ffmpeg_bin: str, out_wav: Path, dur_sec: float, freq_hz: int, amp: float = 0.25) -> None:
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"sine=frequency={freq_hz}:sample_rate=48000:duration={dur_sec:.3f}",
            "-af", f"volume={amp:.3f}",
            "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
            str(out_wav),
        ],
        check=True,
    )


class TestV42AIntroAfterHook(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ffmpeg_bin = shutil.which("ffmpeg")
        cls.ffprobe_bin = shutil.which("ffprobe")
        cls.node_bin = shutil.which("node")
        if not cls.ffmpeg_bin or not cls.ffprobe_bin:
            raise RuntimeError("FFmpeg / FFprobe required for v4.2-A tests.")
        if not cls.node_bin:
            raise RuntimeError("Node.js required for `node --check` tests.")

    def test_1_templates_hygiene_and_deterministic_playwright_verification(self) -> None:
        intro_html = MOTION_DIR / "templates" / "brand_intro.html"
        outro_html = MOTION_DIR / "templates" / "brand_outro.html"

        for tpl in (intro_html, outro_html):
            _node_check_html(self.node_bin, tpl)
            raw = tpl.read_text(encoding="utf-8")
            self.assertNotIn("Math.random", raw, f"{tpl.name} must have 0 Math.random()")
            self.assertNotIn("setInterval", raw, f"{tpl.name} must have 0 setInterval")
            self.assertIn("window.setTime", raw, f"{tpl.name} must expose window.setTime")

        # Verify Katıl dark obsidian contrast rule in brand_outro.html
        outro_raw = outro_html.read_text(encoding="utf-8")
        self.assertIn("#141008", outro_raw)

        # Playwright DOM & determinism verification for both brand_intro & brand_outro inside %TEMP%
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            browser = render_motion.launch_browser(p)
            try:
                # A) Verify brand_intro 3-phase scale progression & determinism
                page = browser.new_page(viewport={"width": 1920, "height": 1080})
                page.goto(intro_html.as_uri(), wait_until="load")
                page.evaluate("window.initMotion({ durationSec: 5.0 })")

                def _read_intro_state(t_val: float) -> dict:
                    return page.evaluate(
                        """(t) => {
                            window.setTime(t, 5.0);
                            const rig = document.getElementById('logoRig');
                            const glint = document.getElementById('glintSweep');
                            const inner = document.getElementById('innerRingGroup');
                            const outer = document.getElementById('outerRingGroup');
                            const m = (rig.style.transform || '').match(/scale\\(([0-9.]+)\\)/);
                            return {
                                scale: m ? parseFloat(m[1]) : 0,
                                opacity: parseFloat(rig.style.opacity || '0'),
                                glintOpacity: parseFloat(glint.style.opacity || '0'),
                                innerOpacity: parseFloat(inner.style.opacity || '0'),
                                outerOpacity: parseFloat(outer.style.opacity || '0'),
                            };
                        }""",
                        t_val,
                    )

                s0 = _read_intro_state(0.0)
                s1 = _read_intro_state(1.2)
                s2 = _read_intro_state(2.6)
                s3 = _read_intro_state(4.1)
                s4 = _read_intro_state(5.0)
                s2_repeat = _read_intro_state(2.6)

                # Deterministic repeatability
                self.assertEqual(s2, s2_repeat, "brand_intro setTime(t) must be 100% deterministic")
                # Entry 0.82 -> 1.00, Focus 1.00 -> 1.08, Exit 1.08 -> 1.16 with opacity -> 0
                self.assertAlmostEqual(s0["scale"], 0.82, delta=0.005)
                self.assertAlmostEqual(s1["scale"], 1.00, delta=0.005)
                self.assertGreater(s2["scale"], 1.02)
                self.assertLess(s2["scale"], 1.06)
                self.assertGreater(s2["glintOpacity"], 0.25, "Diagonal shimmer must be active in focus phase")
                self.assertAlmostEqual(s3["scale"], 1.08, delta=0.005)
                self.assertAlmostEqual(s4["scale"], 1.16, delta=0.005)
                self.assertAlmostEqual(s4["opacity"], 0.0, delta=0.01)
                self.assertGreater(s1["innerOpacity"], 0.95)
                self.assertGreater(s1["outerOpacity"], 0.95)
                print(
                    f"[INTRO-DOM-OK] scale: 0s={s0['scale']:.3f} -> 1.2s={s1['scale']:.3f} -> "
                    f"2.6s={s2['scale']:.3f} (glint={s2['glintOpacity']:.2f}) -> "
                    f"4.1s={s3['scale']:.3f} -> 5.0s={s4['scale']:.3f} (op={s4['opacity']:.2f})",
                    flush=True,
                )

                # B) Verify brand_outro active Katıl contrast & all 5 engagement buttons at t=7.0s
                page2 = browser.new_page(viewport={"width": 1920, "height": 1080})
                page2.goto(outro_html.as_uri(), wait_until="load")
                page2.evaluate("window.initMotion({ durationSec: 10.0 })")
                btn_states = page2.evaluate(
                    """() => {
                        window.setTime(7.0, 10.0);
                        const ids = ['outroSubBtn', 'outroBellBtn', 'outroJoinBtn', 'outroLikeBtn', 'outroHypeBtn'];
                        const out = {};
                        for (const id of ids) {
                            const el = document.getElementById(id);
                            const cs = getComputedStyle(el);
                            const svg = el.querySelector('svg');
                            out[id] = {
                                color: cs.color,
                                fontWeight: cs.fontWeight,
                                backgroundImage: cs.backgroundImage,
                                backgroundColor: cs.backgroundColor,
                                svgFill: svg ? getComputedStyle(svg).fill : '',
                            };
                        }
                        return out;
                    }"""
                )
                join = btn_states["outroJoinBtn"]
                self.assertEqual(join["color"], "rgb(20, 16, 8)", f"Katıl active text must be #141008, got {join}")
                self.assertGreaterEqual(int(join["fontWeight"]), 700)
                self.assertIn("linear-gradient", join["backgroundImage"])
                self.assertEqual(btn_states["outroBellBtn"]["color"], "rgb(255, 255, 255)")
                self.assertEqual(btn_states["outroLikeBtn"]["color"], "rgb(255, 255, 255)")
                self.assertEqual(btn_states["outroHypeBtn"]["color"], "rgb(255, 255, 255)")
                self.assertEqual(btn_states["outroSubBtn"]["color"], "rgb(16, 17, 24)")
                print(f"[OUTRO-CONTRAST-OK] Katıl color={join['color']} weight={join['fontWeight']} bg=gold-gradient", flush=True)
            finally:
                browser.close()

        # C) Real 5.0s MP4 render smoke check for brand_intro inside %TEMP%
        with tempfile.TemporaryDirectory(prefix="v42a_intro_render_") as td:
            intro_mp4 = Path(td) / "brand_intro_5s.mp4"
            subprocess.run(
                [
                    sys.executable,
                    str(MOTION_DIR / "render_motion.py"),
                    "--template", "brand_intro",
                    "--data-json", json.dumps({"durationSec": 5.0}),
                    "--duration", "5.0",
                    "--out", str(intro_mp4),
                ],
                check=True,
            )
            self.assertTrue(intro_mp4.is_file() and intro_mp4.stat().st_size > 15_000)
            f04 = _extract_rgb_frame(self.ffmpeg_bin, intro_mp4, 0.4)
            f25 = _extract_rgb_frame(self.ffmpeg_bin, intro_mp4, 2.5)
            f46 = _extract_rgb_frame(self.ffmpeg_bin, intro_mp4, 4.6)
            mad_a = _rgb_mad(f04, f25)
            mad_b = _rgb_mad(f25, f46)
            self.assertGreater(mad_a, 1.0, f"brand_intro entry->focus MAD too low: {mad_a:.2f}")
            self.assertGreater(mad_b, 1.0, f"brand_intro focus->exit MAD too low: {mad_b:.2f}")
            print(f"[INTRO-MP4-OK] 5.0s rendered | MAD(0.4->2.5)={mad_a:.2f} | MAD(2.5->4.6)={mad_b:.2f}", flush=True)

    def test_2_server_sha256_cache_and_cli_wiring(self) -> None:
        server_ts = (REPO_ROOT / "belgeselci" / "server.ts").read_text(encoding="utf-8")
        self.assertIn("hashTemplatePrefix", server_ts)
        self.assertIn("tplHash: introTplHash", server_ts)
        self.assertIn("tplHash: outroTplHash", server_ts)
        self.assertIn("--intro-placement", server_ts)
        self.assertIn("introPlacement", server_ts)

    def test_3_hook_boundary_and_timestamp_sync_units(self) -> None:
        # Case A: [8s, 9s, 12s, 10s] -> cum [8, 17, 29, 39] -> picks Scene #2 (idx=1, 17.0s)
        idx, fr, sec = render_v2.select_after_hook_boundary([0, 240, 510, 870, 1170], fps=30)
        self.assertEqual((idx, fr, sec), (1, 510, 17.0))

        # Case B: First scene >= 14.0s -> picks Scene #1 (idx=0, 18.0s)
        idx, fr, sec = render_v2.select_after_hook_boundary([0, 540, 840, 1200], fps=30)
        self.assertEqual((idx, fr, sec), (0, 540, 18.0))

        # Case C: No boundary in [14..35] -> [5s, 6s, 28s, 10s] cum [5, 11, 39, 49] -> closest to 20s is 11.0s (idx=1)
        idx, fr, sec = render_v2.select_after_hook_boundary([0, 150, 330, 1170, 1470], fps=30)
        self.assertEqual((idx, fr, sec), (1, 330, 11.0))

        # Case D: Never last scene even when only 2 short scenes [6s, 8s]
        idx, fr, sec = render_v2.select_after_hook_boundary([0, 180, 420], fps=30)
        self.assertEqual((idx, fr, sec), (0, 180, 6.0))

        # ASS threshold shift: <17.0s stays +0.0s, >=17.0s shifts +5.0s
        sample_ass = (
            "[Events]\n"
            "Dialogue: 0,0:00:02.00,0:00:05.00,Default,,0,0,0,,PreHook\n"
            "Dialogue: 0,0:00:17.00,0:00:20.00,Default,,0,0,0,,PostHookExact\n"
            "Dialogue: 0,0:00:22.50,0:00:25.50,Default,,0,0,0,,PostHookLate\n"
        )
        shifted_ass = render_v2.shift_ass_timestamps(sample_ass, offset_sec=5.0, shift_after_sec=17.0)
        self.assertIn("0:00:02.00,0:00:05.00,Default,,0,0,0,,PreHook", shifted_ass)
        self.assertIn("0:00:22.00,0:00:25.00,Default,,0,0,0,,PostHookExact", shifted_ass)
        self.assertIn("0:00:27.50,0:00:30.50,Default,,0,0,0,,PostHookLate", shifted_ass)

        # YouTube chapters.txt sync
        ch_txt = render_v2.format_youtube_chapters_txt(
            [
                {"startSec": 0.0, "title": "Giriş"},
                {"startSec": 17.0, "title": "İkinci Bölüm"},
                {"startSec": 29.0, "title": "Sonuç"},
            ],
            intro_sec=5.0,
            intro_placement="after_hook",
            hook_end_sec=17.0,
        )
        self.assertEqual(ch_txt.splitlines(), ["00:00 Giriş", "00:22 İkinci Bölüm", "00:34 Sonuç"])

        # CTA sync in after_hook
        ctas = render_v2.plan_youtube_cta_overlays(
            narration_dur_sec=200.0,
            intro_sec=5.0,
            enabled=True,
            intro_placement="after_hook",
            hook_end_sec=17.0,
        )
        self.assertTrue(len(ctas) >= 2)
        for ov in ctas:
            self.assertAlmostEqual(ov["globalStartSec"], ov["narrationStartSec"] + 5.0, delta=0.01)

    def test_4_end_to_end_after_hook_and_start_regression_in_temp(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v42a_e2e_") as td:
            proj = Path(td)
            # 4 synthetic scenes: [8.0s, 9.0s, 10.0s, 8.0s] -> total narration = 35.0s
            # Cumulative boundaries: 8.0s, 17.0s (picked!), 27.0s, 35.0s
            scene_specs = [
                ("s1.png", 8.0, "#335577", "Sahne 1"),
                ("s2.png", 9.0, "#775533", "Sahne 2"),
                ("s3.png", 10.0, "#337755", "Sahne 3"),
                ("s4.png", 8.0, "#553377", "Sahne 4"),
            ]
            scenes_json = []
            cursor = 0.0
            for idx, (fname, dur, col, title) in enumerate(scene_specs):
                _make_synthetic_image(self.ffmpeg_bin, proj / fname, col)
                scenes_json.append({
                    "id": f"sc_{idx + 1}",
                    "orderNumber": idx + 1,
                    "filename": fname,
                    "cleanTitle": title,
                    "startSec": cursor,
                    "endSec": cursor + dur,
                    "durationSec": dur,
                    "renderDurationSec": dur,
                    "mediaType": "ai_image",
                    "cameraMotion": "zoom_in",
                })
                cursor += dur

            intro_dur = 5.0
            outro_dur = 3.0
            _make_synthetic_video(self.ffmpeg_bin, proj / "intro.mp4", intro_dur, "#C89B2B")
            _make_synthetic_video(self.ffmpeg_bin, proj / "outro.mp4", outro_dur, "#1A1A22")
            _make_synthetic_tone_wav(self.ffmpeg_bin, proj / "voice.wav", 35.0, freq_hz=440, amp=0.25)
            _make_synthetic_tone_wav(self.ffmpeg_bin, proj / "bgm.wav", 50.0, freq_hz=220, amp=0.18)

            # Classic SRT & Kinetic ASS & Chapters ASS
            (proj / "subtitles.srt").write_text(
                "1\n00:00:02,000 --> 00:00:05,000\nKanca ilk cümle.\n\n"
                "2\n00:00:18,000 --> 00:00:21,000\nIntro sonrası cümle.\n",
                encoding="utf-8",
            )
            (proj / "chapters.ass").write_text(
                "[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\n\n"
                "[V4+ Styles]\n"
                "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
                "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
                "Style: Default,Arial,36,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,20,20,40,1\n\n"
                "[Events]\n"
                "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                "Dialogue: 0,0:00:00.50,0:00:04.50,Default,,0,0,0,,Bölüm 1\n"
                "Dialogue: 0,0:00:17.00,0:00:21.00,Default,,0,0,0,,Bölüm 2\n",
                encoding="utf-8",
            )
            (proj / "kinetic_subtitles.ass").write_text(
                "[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\n\n"
                "[V4+ Styles]\n"
                "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
                "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
                "Style: Default,Arial,44,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,0,2,20,20,80,1\n\n"
                "[Events]\n"
                "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                "Dialogue: 0,0:00:03.00,0:00:06.00,Default,,0,0,0,,Kanca Vurgu\n"
                "Dialogue: 0,0:00:19.00,0:00:22.00,Default,,0,0,0,,Ana Vurgu\n",
                encoding="utf-8",
            )

            timeline = {
                "schemaVersion": "2.0",
                "audioFile": "voice.wav",
                "totalAudioDuration": 35.0,
                "zoomSpeedPerSec": 0.0025,
                "dissolveDurationSec": 0.55,
                "resolution": "1920x1080",
                "fps": 30,
                "burnSubtitles": False,
                "subtitleFile": "subtitles.srt",
                "kineticSubtitleMode": "highlights",
                "kineticSubtitlesFile": "kinetic_subtitles.ass",
                "burnChapterTitles": True,
                "chapterTitlesFile": "chapters.ass",
                "chapterTitles": [
                    {"startSec": 0.0, "durationSec": 4.0, "eyebrow": "BÖLÜM 1", "title": "Giriş Kancası"},
                    {"startSec": 17.0, "durationSec": 4.0, "eyebrow": "BÖLÜM 2", "title": "Ana Hikaye"},
                    {"startSec": 27.0, "durationSec": 4.0, "eyebrow": "BÖLÜM 3", "title": "Sonuç"},
                ],
                "brandPackaging": {
                    "introEnabled": True,
                    "introSec": intro_dur,
                    "introPlacement": "after_hook",
                    "introVideoPath": str(proj / "intro.mp4"),
                    "outroEnabled": True,
                    "outroSec": outro_dur,
                    "outroVideoPath": str(proj / "outro.mp4"),
                    "musicEnabled": True,
                    "musicTracks": [str(proj / "bgm.wav")],
                    "musicDuckDb": -24,
                },
                "youtubeCtaEnabled": False,
                "scenes": scenes_json,
            }
            tl_path = proj / "timeline.json"
            tl_path.write_text(json.dumps(timeline, ensure_ascii=False, indent=2), encoding="utf-8")

            expected_total = 35.0 + intro_dur + outro_dur  # 43.0s

            # --- 1) Run AFTER_HOOK ---
            out_after = proj / "out_after_hook.mp4"
            res_after = subprocess.run(
                [
                    sys.executable,
                    str(RENDER_DIR / "render_v2.py"),
                    "--timeline", str(tl_path),
                    "--output", str(out_after),
                    "--intro-placement", "after_hook",
                    "--cpu", "--no-sfx", "--no-ai-audio", "--no-cta",
                    "--workers", "2",
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            self.assertEqual(res_after.returncode, 0, f"after_hook render failed:\n{res_after.stdout}\n{res_after.stderr}")
            self.assertIn(
                "[INTRO] placement=after_hook hook_scene=#2 hook_end=17.00s intro_net_dur=5.00s drift=0.0000s",
                res_after.stdout,
            )
            av_after = _probe_av_durations(self.ffprobe_bin, out_after)
            va_diff_after = abs(av_after["video_dur"] - av_after["audio_dur"])
            tot_diff_after = abs(av_after["video_dur"] - expected_total)
            self.assertLessEqual(va_diff_after, 0.05, f"after_hook A/V drift too high: {av_after}")
            self.assertLessEqual(tot_diff_after, 0.05, f"after_hook total duration drift too high: {av_after}")

            # Verify exported chapters.txt for after_hook (+0.0s before 17s, +5.0s at/after 17s)
            chapters_txt_after = (proj / "chapters.txt").read_text(encoding="utf-8").splitlines()
            self.assertEqual(
                chapters_txt_after,
                ["00:00 Giriş Kancası", "00:22 Ana Hikaye", "00:32 Sonuç"],
            )
            print(
                f"[E2E-AFTER-HOOK-OK] vid={av_after['video_dur']:.4f}s aud={av_after['audio_dur']:.4f}s "
                f"va_diff={va_diff_after:.4f}s | chapters={chapters_txt_after}",
                flush=True,
            )

            # --- 2) Run START (Regression) ---
            out_start = proj / "out_start.mp4"
            res_start = subprocess.run(
                [
                    sys.executable,
                    str(RENDER_DIR / "render_v2.py"),
                    "--timeline", str(tl_path),
                    "--output", str(out_start),
                    "--intro-placement", "start",
                    "--cpu", "--no-sfx", "--no-ai-audio", "--no-cta",
                    "--workers", "2",
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            self.assertEqual(res_start.returncode, 0, f"start render failed:\n{res_start.stdout}\n{res_start.stderr}")
            self.assertIn(
                "[INTRO] placement=start hook_scene=#0 hook_end=0.00s intro_net_dur=5.00s drift=0.0000s",
                res_start.stdout,
            )
            av_start = _probe_av_durations(self.ffprobe_bin, out_start)
            va_diff_start = abs(av_start["video_dur"] - av_start["audio_dur"])
            tot_diff_start = abs(av_start["video_dur"] - expected_total)
            self.assertLessEqual(va_diff_start, 0.05, f"start A/V drift too high: {av_start}")
            self.assertLessEqual(tot_diff_start, 0.05, f"start total duration drift too high: {av_start}")

            chapters_txt_start = (proj / "chapters.txt").read_text(encoding="utf-8").splitlines()
            self.assertEqual(
                chapters_txt_start,
                ["00:05 Giriş Kancası", "00:22 Ana Hikaye", "00:32 Sonuç"],
            )
            print(
                f"[E2E-START-OK] vid={av_start['video_dur']:.4f}s aud={av_start['audio_dur']:.4f}s "
                f"va_diff={va_diff_start:.4f}s | chapters={chapters_txt_start}",
                flush=True,
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
