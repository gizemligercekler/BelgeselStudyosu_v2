#!/usr/bin/env python3
"""
Belgesel Stüdyosu v4.9.8 — İzole Python Doğrulama Paketi (0 Canlı LLM)
Yalnızca tempfile.TemporaryDirectory() altında çalışır ve bitince temizler.
"""
import os
import subprocess
import sys
import tempfile

WORKSPACE_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MOTION_DIR = os.path.join(WORKSPACE_ROOT, "motion-engine")
RENDER_DIR = os.path.join(WORKSPACE_ROOT, "render-engine")

sys.path.insert(0, MOTION_DIR)
sys.path.insert(0, RENDER_DIR)

import motion_themes  # noqa: E402
import render_motion  # noqa: E402
import render_v2  # noqa: E402


def run_ffmpeg(args):
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        check=True,
        timeout=60,
    )


def main():
    passed = 0

    # 1. Python motion_themes.retheme_and_sharpen_custom_html
    warped_html = """<!doctype html><html><head><style>
      .stage { perspective: 1400px; transform-style: preserve-3d; }
      .panel { transform: perspective(1200px) rotateX(5deg) rotateY(-6deg) skewX(3deg); filter: blur(9px); backdrop-filter: blur(10px); }
    </style></head><body><div class="stage"><div class="panel">Tarihi Belge</div></div>
    <script>
      window.setTime = function(t) {
        const p = document.querySelector('.panel');
        p.style.filter = 'blur(' + (6 * (1 - t)).toFixed(1) + 'px)';
      };
    </script></body></html>"""

    cleaned = motion_themes.retheme_and_sharpen_custom_html(
        warped_html, "gold_obsidian", template_name="custom_scene_7.html"
    )
    assert 'id="cinema-v498-flat-hold"' in cleaned, "Missing #cinema-v498-flat-hold script"
    assert "rotateX(5deg)" not in cleaned, "rotateX(5deg) must be flattened"
    assert "rotateY(-6deg)" not in cleaned, "rotateY(-6deg) must be flattened"
    assert "skewX(3deg)" not in cleaned, "skewX(3deg) must be flattened"
    assert "filter: blur(9px)" not in cleaned, "Non-backdrop filter: blur(9px) must be zeroed"
    assert "backdrop-filter: blur(10px)" in cleaned, "backdrop-filter must be preserved"

    untouched = motion_themes.retheme_and_sharpen_custom_html(
        warped_html, "gold_obsidian", template_name="brand_intro.html"
    )
    assert untouched == warped_html, "brand_intro.html must remain 100% untouched"
    passed += 1
    print("[PASS 1/3] motion_themes.retheme_and_sharpen_custom_html (0deg/0px + brand_intro shield)")

    # 2. render_motion.py safe viewport & anti-early-fadeout invariants
    js_shield = render_motion.ENFORCE_SAFE_VIEWPORT_AND_LABEL_SPACING_JS
    for token in [
        "MIN_SAFE_SCALE = 0.90",
        "isFullViewportBackgroundHost",
        "effectiveOpacity <= 0.2",
        "isOffscreenEntranceRect",
        "enforceNoEarlyFadeOut",
    ]:
        assert token in js_shield, f"Missing v4.9.8 render_motion safeguard: {token}"
    passed += 1
    print("[PASS 2/3] render_motion.py enforceSafeViewportAndLabelSpacing (>=0.90 floor, bg immune, no early fadeout)")

    # 3. render_v2.py dead head/tail dark-brown (#140c08) detection on synthetic MP4
    assert render_v2.is_signalstats_frame_dead(28.0, 28.0, 28.0, 28.0, 28.0) is True
    assert render_v2.is_signalstats_frame_dead(110.0, 40.0, 215.0, 16.0, 235.0) is False

    with tempfile.TemporaryDirectory(prefix="belgeselci_v498_py_") as tmpdir:
        synth_mp4 = os.path.join(tmpdir, "dead_head_tail.mp4")
        run_ffmpeg([
            "-f", "lavfi", "-i", "color=c=0x140c08:s=640x360:r=15:d=0.9",
            "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=15:duration=1.4",
            "-f", "lavfi", "-i", "color=c=0x140c08:s=640x360:r=15:d=1.2",
            "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p[v]",
            "-map", "[v]",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28",
            synth_mp4,
        ])
        first_alive_sec, last_alive_sec = render_v2.detect_video_dead_frame_bounds(
            synth_mp4, "ffmpeg", 3.5
        )
        dead_tail_sec = 3.5 - last_alive_sec
        assert 0.6 <= first_alive_sec <= 1.3, f"Unexpected first_alive_sec: {first_alive_sec}"
        assert 1.8 <= last_alive_sec <= 2.6, f"Unexpected last_alive_sec: {last_alive_sec}"
        assert dead_tail_sec >= 0.8, f"Expected dead_tail_sec >= 0.8, got {dead_tail_sec}"
        passed += 1
        print(
            f"[PASS 3/3] render_v2.detect_video_dead_frame_bounds "
            f"(first_alive={first_alive_sec:.2f}s, last_alive={last_alive_sec:.2f}s, "
            f"dead_tail={dead_tail_sec:.2f}s)"
        )

    print(f"\nALL {passed}/3 v4.9.8 Python isolated tests PASSED (0 live LLM calls).")


if __name__ == "__main__":
    main()
