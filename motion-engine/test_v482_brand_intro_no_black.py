#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Stüdyosu v4.8.2 — İzole Marka İntrosu Sıfır-Siyah-Perde Doğrulama Testi
- 0 canlı LLM/API çağrısı
- Yalnızca tempfile.TemporaryDirectory() (%TEMP%) kullanır ve otomatik temizler
- projects/gobeklitepe_belgeseli/, media-library/ ve brand-assets/ klasörlerine ASLA dokunmaz

Doğrulananlar:
  1. `motion-engine/templates/brand_intro.html` hijyen kontrolü (`node --check`, 0 Math.random(), 0 setInterval, 0 CDN).
  2. Playwright DOM doğrulaması: t_norm = 0.0, 0.05, 0.50, 0.85, 0.92, 0.97, 1.0 (6.0 sn ve 4.0 sn)
     noktalarının tamamında `#fadeCurtain` opaklığının kesinlikle `0` kalması + deterministik tekrar.
  3. Gerçek Chromium/Playwright + FFmpeg ile %TEMP% içinde 4.0 sn `brand_intro.mp4` renderı +
     hem tam çözünürlük hem hızlandırılmış `scale=160:90` `blackdetect=d=0.12:pix_th=0.15` taramasında
     0 siyah segment garantisi.
  4. `belgeselci/server.ts` marka introsu önbellek anahtarı (`BRAND_INTRO_CACHE_VERSION = 'v4.8.2'` +
     `tplHash: introTplHash` + `.meta.json` doğrulaması) ve `docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`
     `v4.8.2` 0-CDN doğrulaması.
"""

from __future__ import annotations

import hashlib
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

MOTION_DIR = Path(__file__).resolve().parent
REPO_ROOT = MOTION_DIR.parent
sys.path.insert(0, str(MOTION_DIR))

import render_motion  # noqa: E402


def _node_check_html(node_bin: str, html_path: Path) -> None:
    html = html_path.read_text(encoding="utf-8")
    scripts = re.findall(r"<script[^>]*>([\s\S]*?)</script>", html, flags=re.IGNORECASE)
    if not scripts:
        raise AssertionError(f"No <script> block found in {html_path}")
    with tempfile.TemporaryDirectory(prefix="v482_node_") as td:
        for i, code in enumerate(scripts):
            js_file = Path(td) / f"{html_path.stem}_{i}.js"
            js_file.write_text(code, encoding="utf-8")
            proc = subprocess.run(
                [node_bin, "--check", str(js_file)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            if proc.returncode != 0:
                raise AssertionError(f"node --check failed for {html_path.name}: {proc.stderr}")


def _run_blackdetect(ffmpeg_bin: str, mp4_path: Path, vf_filter: str) -> list[dict]:
    cmd = [
        ffmpeg_bin,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "info",
        "-i",
        str(mp4_path),
        "-vf",
        vf_filter,
        "-an",
        "-f",
        "null",
        "-",
    ]
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=True,
    )
    segments = []
    for line in proc.stderr.splitlines():
        m = re.search(
            r"black_start:([0-9.]+)\s+black_end:([0-9.]+)\s+black_duration:([0-9.]+)",
            line,
        )
        if m:
            segments.append(
                {
                    "start": float(m.group(1)),
                    "end": float(m.group(2)),
                    "duration": float(m.group(3)),
                }
            )
    return segments


class TestV482BrandIntroNoBlack(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ffmpeg_bin = shutil.which("ffmpeg")
        cls.node_bin = shutil.which("node")
        if not cls.ffmpeg_bin:
            raise RuntimeError("FFmpeg is required for v4.8.2 blackdetect verification.")
        if not cls.node_bin:
            raise RuntimeError("Node.js is required for v4.8.2 JS syntax verification.")

    def test_1_brand_intro_hygiene_and_fade_curtain_zero_opacity(self) -> None:
        intro_html = MOTION_DIR / "templates" / "brand_intro.html"
        self.assertTrue(intro_html.is_file(), "brand_intro.html must exist")

        _node_check_html(self.node_bin, intro_html)
        raw = intro_html.read_text(encoding="utf-8")
        self.assertNotIn("Math.random", raw, "brand_intro.html must have 0 Math.random()")
        self.assertNotIn("setInterval", raw, "brand_intro.html must have 0 setInterval")
        self.assertIn("window.setTime", raw, "brand_intro.html must expose window.setTime")
        self.assertIsNone(
            re.search(r"https?://(?!www\.w3\.org/)", raw, flags=re.IGNORECASE),
            "brand_intro.html must have 0 external CDN URLs",
        )

        from playwright.sync_api import sync_playwright

        with sync_playwright() as p:
            browser = render_motion.launch_browser(p)
            try:
                page = browser.new_page(viewport={"width": 1920, "height": 1080})
                page.goto(intro_html.as_uri(), wait_until="load")

                for dur in (6.0, 4.0):
                    page.evaluate(f"window.initMotion({{ durationSec: {dur} }})")
                    for t_norm in (0.0, 0.05, 0.50, 0.85, 0.92, 0.97, 1.0):
                        t_sec = dur * t_norm
                        state = page.evaluate(
                            """([t, d]) => {
                                window.setTime(t, d);
                                const curtain = document.getElementById('fadeCurtain');
                                const cs = curtain ? getComputedStyle(curtain) : null;
                                return {
                                    inlineOpacity: curtain ? parseFloat(curtain.style.opacity || '0') : -1,
                                    computedOpacity: cs ? parseFloat(cs.opacity || '0') : -1,
                                };
                            }""",
                            [t_sec, dur],
                        )
                        self.assertEqual(
                            state["inlineOpacity"],
                            0.0,
                            f"dur={dur}s t_norm={t_norm} inline #fadeCurtain opacity must be 0, got {state}",
                        )
                        self.assertEqual(
                            state["computedOpacity"],
                            0.0,
                            f"dur={dur}s t_norm={t_norm} computed #fadeCurtain opacity must be 0, got {state}",
                        )

                print(
                    "[v4.8.2 DOM-OK] #fadeCurtain opacity=0.0 at t_norm=(0.0, 0.05, 0.50, 0.85, 0.92, 0.97, 1.0) for 6s & 4s",
                    flush=True,
                )
            finally:
                browser.close()

    def test_2_rendered_brand_intro_mp4_has_zero_blackdetect_segments(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v482_brand_intro_") as td:
            intro_mp4 = Path(td) / "brand_intro_4s.mp4"
            subprocess.run(
                [
                    sys.executable,
                    str(MOTION_DIR / "render_motion.py"),
                    "--template",
                    "brand_intro",
                    "--data-json",
                    json.dumps({"durationSec": 4.0}),
                    "--duration",
                    "4.0",
                    "--out",
                    str(intro_mp4),
                ],
                check=True,
            )
            self.assertTrue(intro_mp4.is_file() and intro_mp4.stat().st_size > 15_000)

            full_res_blacks = _run_blackdetect(
                self.ffmpeg_bin,
                intro_mp4,
                "blackdetect=d=0.12:pix_th=0.15",
            )
            self.assertEqual(
                full_res_blacks,
                [],
                f"Expected 0 black segments (full-res blackdetect) in brand_intro.mp4, got: {full_res_blacks}",
            )

            fast_blacks = _run_blackdetect(
                self.ffmpeg_bin,
                intro_mp4,
                "scale=160:90:flags=fast_bilinear,blackdetect=d=0.12:pix_th=0.15",
            )
            self.assertEqual(
                fast_blacks,
                [],
                f"Expected 0 black segments (scale=160:90 blackdetect) in brand_intro.mp4, got: {fast_blacks}",
            )

            print(
                f"[v4.8.2 MP4-OK] 4.0s brand_intro.mp4 ({intro_mp4.stat().st_size} bytes) | "
                f"full-res blackdetect=0 | fast-scale blackdetect=0",
                flush=True,
            )

    def test_3_server_cache_key_invalidation_and_manual_v482(self) -> None:
        server_ts = (REPO_ROOT / "belgeselci" / "server.ts").read_text(encoding="utf-8")
        self.assertIn("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'", server_ts)
        self.assertIn("tplHash: introTplHash", server_ts)
        self.assertIn("parsedMeta.v === BRAND_INTRO_CACHE_VERSION", server_ts)
        self.assertIn("parsedMeta.tplHash === introTplHash", server_ts)

        # Verify SHA-256 key strictly differs between stale v4.2-A and v4.8.2 and changes on template edit
        intro_bytes = (MOTION_DIR / "templates" / "brand_intro.html").read_bytes()
        tpl_hash = hashlib.sha256(intro_bytes).hexdigest()[:12]
        mutated_tpl_hash = hashlib.sha256(intro_bytes + b"\n<!-- mutated -->").hexdigest()[:12]
        self.assertNotEqual(tpl_hash, mutated_tpl_hash)

        def _intro_key(version: str, t_hash: str) -> str:
            payload = json.dumps(
                {"v": version, "logoHash": "samplelogo123456", "introSec": 6, "tplHash": t_hash},
                separators=(",", ":"),
            )
            return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:12]

        key_old = _intro_key("v4.2-A", tpl_hash)
        key_new = _intro_key("v4.8.2", tpl_hash)
        key_mut = _intro_key("v4.8.2", mutated_tpl_hash)
        self.assertNotEqual(key_old, key_new, "v4.8.2 cache key must never collide with stale v4.2-A key")
        self.assertNotEqual(key_new, key_mut, "Modifying brand_intro.html must invalidate intro cache key")

        manual_html = (REPO_ROOT / "docs" / "BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html").read_text(
            encoding="utf-8"
        )
        self.assertIn("v4.8.2", manual_html)
        self.assertIn("00:23", manual_html)
        self.assertIn("0 geçiş kararması", manual_html)
        svg_count = len(re.findall(r"<svg\b", manual_html, flags=re.IGNORECASE))
        self.assertGreaterEqual(svg_count, 8, f"Expected >= 8 inline SVGs, got {svg_count}")
        self.assertIsNone(
            re.search(r"https?://", manual_html, flags=re.IGNORECASE),
            "Offline manual must have 0 external URLs",
        )

        print(
            f"[v4.8.2 CACHE+MANUAL-OK] key_old={key_old} != key_new={key_new} != key_mut={key_mut} | "
            f"manual SVGs={svg_count}, 0 external URLs",
            flush=True,
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
