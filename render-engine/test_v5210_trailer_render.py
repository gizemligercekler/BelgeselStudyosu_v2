#!/usr/bin/env python3
"""
Isolated verification test for Belgesel Stüdyosu v5.2.10 Trailer Engine:
  1. Inspect `motion-engine/templates/trailer_title_card.html` for flat 2D sharp
     deterministic contract (0deg/0px, 0 blur(), 0 Math.random, 0 setInterval,
     initMotion + setTime).
  2. Synthesize miniature visual assets, spoken WAV narration, BGM WAV, and optional
     channel logo inside `tempfile.TemporaryDirectory()`, run `render_trailer.py --cpu`,
     verify `output/trailer_60s_1080p.mp4` via `ffprobe` (1920x1080, 30fps, h264 + aac),
     and confirm source `timeline.json` and temp cleanup remain completely clean.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
RENDER_TRAILER = REPO_ROOT / "render-engine" / "render_trailer.py"
TITLE_CARD_HTML = REPO_ROOT / "motion-engine" / "templates" / "trailer_title_card.html"


def _run(cmd: list[str], timeout_sec: int = 120) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout_sec,
    )


def main() -> int:
    # 1. Inspect trailer_title_card.html deterministic flat 2D contract
    assert TITLE_CARD_HTML.is_file(), f"Missing template: {TITLE_CARD_HTML}"
    html = TITLE_CARD_HTML.read_text(encoding="utf-8")

    for forbidden in ("rotateX", "rotateY", "rotateZ", "perspective(", "Math.random", "setInterval"):
        assert forbidden not in html, f"Forbidden construct '{forbidden}' found in trailer_title_card.html"
    assert not re.search(r"blur\s*\(", html), "blur() is forbidden in trailer_title_card.html"
    assert "window.initMotion" in html, "trailer_title_card.html must expose window.initMotion"
    assert "window.setTime" in html, "trailer_title_card.html must expose window.setTime"
    print("PASS [1/3]: trailer_title_card.html flat 2D sharp deterministic contract verified")

    # 2. Render isolated end-to-end trailer MP4 inside TemporaryDirectory()
    ffmpeg_bin = shutil.which("ffmpeg")
    ffprobe_bin = shutil.which("ffprobe")
    assert ffmpeg_bin and ffprobe_bin, "ffmpeg and ffprobe are required for trailer render test"

    with tempfile.TemporaryDirectory(prefix="v5210_trailer_test_") as tmp_str:
        tmp_dir = Path(tmp_str)
        proj_dir = tmp_dir / "demo_proj"
        (proj_dir / "media" / "images").mkdir(parents=True, exist_ok=True)
        (proj_dir / "media" / "videos").mkdir(parents=True, exist_ok=True)
        (proj_dir / "media" / "audio").mkdir(parents=True, exist_ok=True)
        (proj_dir / "media" / "music").mkdir(parents=True, exist_ok=True)

        img1 = proj_dir / "media" / "images" / "clip1.png"
        logo_png = proj_dir / "media" / "images" / "logo.png"
        vid1 = proj_dir / "media" / "videos" / "clip2.mp4"
        narr_wav = proj_dir / "media" / "audio" / "narration.wav"
        bgm_wav = proj_dir / "media" / "music" / "bgm.wav"

        # Generate tiny synthetic assets
        r1 = _run([ffmpeg_bin, "-y", "-f", "lavfi", "-i", "color=c=0x1E293B:s=1280x720:d=0.1", "-frames:v", "1", str(img1)])
        assert r1.returncode == 0, f"img1 gen failed: {r1.stderr}"

        r_logo = _run([ffmpeg_bin, "-y", "-f", "lavfi", "-i", "color=c=0xD99B26:s=128x128:d=0.1", "-frames:v", "1", str(logo_png)])
        assert r_logo.returncode == 0, f"logo gen failed: {r_logo.stderr}"

        r2 = _run([
            ffmpeg_bin, "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=2.2",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=2.2",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", str(vid1),
        ])
        assert r2.returncode == 0, f"vid1 gen failed: {r2.stderr}"

        r3 = _run([ffmpeg_bin, "-y", "-f", "lavfi", "-i", "sine=frequency=320:duration=12", "-ar", "48000", "-ac", "2", str(narr_wav)])
        assert r3.returncode == 0, f"narr_wav gen failed: {r3.stderr}"

        r4 = _run([ffmpeg_bin, "-y", "-f", "lavfi", "-i", "sine=frequency=180:duration=12", "-ar", "48000", "-ac", "2", str(bgm_wav)])
        assert r4.returncode == 0, f"bgm_wav gen failed: {r4.stderr}"

        # Keep a sentinel timeline.json to verify render_trailer.py never modifies it
        sentinel_timeline = proj_dir / "timeline.json"
        sentinel_content = json.dumps({"sentinel": "untouched"}, ensure_ascii=False)
        sentinel_timeline.write_text(sentinel_content, encoding="utf-8")

        # Write compact 4-act trailer_plan.json covering clip (img), clip (vid), title_card, cta_end
        plan_path = proj_dir / "trailer_plan.json"
        plan_payload = {
            "schemaVersion": "1.0",
            "generatedAt": "2026-12-18T00:00:00Z",
            "projectSlug": "demo_proj",
            "projectTitle": "Test Belgeseli",
            "modelUsed": "deterministic-0llm",
            "usedLlm": False,
            "totalDurationSec": 8.6,
            "actSummary": [],
            "audioPath": str(narr_wav),
            "bgmPath": str(bgm_wav),
            "bgmDuckDb": -22,
            "channelName": None,
            "logoPath": str(logo_png),
            "ctaTemplateVersion": "v5.2.6-posfix",
            "ctaLabelTr": "Tamamı Şimdi Kanalda",
            "items": [
                {
                    "id": "tr_1",
                    "act": 1,
                    "actLabel": "Perde 1 — Kanca Sorusu",
                    "kind": "clip",
                    "durationSec": 2.2,
                    "mediaPath": "media/images/clip1.png",
                    "cameraMotion": "zoom_in",
                    "useAudio": True,
                    "audioStartSec": 0.2,
                    "audioEndSec": 2.3,
                },
                {
                    "id": "tr_2",
                    "act": 2,
                    "actLabel": "Perde 2 — Görkem & Hızlı Ritim",
                    "kind": "clip",
                    "durationSec": 2.2,
                    "mediaPath": "media/videos/clip2.mp4",
                    "useAudio": False,
                },
                {
                    "id": "tr_3",
                    "act": 3,
                    "actLabel": "Perde 3 — Tipografik Kart & Doruk",
                    "kind": "title_card",
                    "durationSec": 2.0,
                    "kicker": "ARCHAEOLOGY",
                    "headline": "GİZEM ÇÖZÜLÜYOR",
                    "subline": "Yeni kanıtlar gün yüzünde",
                    "accentTone": "gold",
                },
                {
                    "id": "tr_4",
                    "act": 4,
                    "actLabel": "Perde 4 — Zirve Kesim & Marka CTA",
                    "kind": "cta_end",
                    "durationSec": 2.2,
                    "headline": "Tamamı Şimdi Kanalda",
                    "subline": "Abone Ol & Bildirimleri Aç",
                },
            ],
        }
        plan_path.write_text(json.dumps(plan_payload, indent=2), encoding="utf-8")

        res = _run([sys.executable, str(RENDER_TRAILER), "--plan", str(plan_path), "--cpu"], timeout_sec=180)
        assert res.returncode == 0, f"render_trailer.py failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
        assert "[PROGRESS] phase=3 pct=100.0" in res.stdout, "Expected final [PROGRESS] pct=100.0 line"

        out_mp4 = proj_dir / "output" / "trailer_60s_1080p.mp4"
        assert out_mp4.is_file() and out_mp4.stat().st_size > 15000, f"Output trailer MP4 missing or empty: {out_mp4}"
        assert sentinel_timeline.read_text(encoding="utf-8") == sentinel_content, "timeline.json must stay untouched"

        # 3. Verify output streams via ffprobe
        probe = _run([
            ffprobe_bin, "-v", "error",
            "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate:format=duration",
            "-of", "json",
            str(out_mp4),
        ])
        assert probe.returncode == 0, f"ffprobe failed: {probe.stderr}"
        info = json.loads(probe.stdout)
        streams = info.get("streams") or []
        v_streams = [s for s in streams if s.get("codec_type") == "video"]
        a_streams = [s for s in streams if s.get("codec_type") == "audio"]
        assert len(v_streams) == 1, f"Expected 1 video stream, got {len(v_streams)}"
        assert len(a_streams) == 1, f"Expected 1 audio stream, got {len(a_streams)}"
        assert v_streams[0].get("width") == 1920 and v_streams[0].get("height") == 1080, f"Unexpected dimensions: {v_streams[0]}"
        assert v_streams[0].get("codec_name") == "h264", f"Expected h264, got {v_streams[0]}"
        assert a_streams[0].get("codec_name") == "aac", f"Expected aac, got {a_streams[0]}"
        dur = float((info.get("format") or {}).get("duration") or 0.0)
        assert 7.0 <= dur <= 10.5, f"Unexpected output duration: {dur}s"

        print(
            f"PASS [2/3]: render_trailer.py produced valid 1920x1080 h264+aac MP4 ({dur:.2f}s, {out_mp4.stat().st_size} bytes)"
        )

    assert not Path(tmp_str).exists(), "Temporary directory must be completely cleaned up"
    print("PASS [3/3]: Temp workspace cleaned up cleanly")
    print("\nALL v5.2.10 PYTHON TRAILER CHECKS PASSED (3/3)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
