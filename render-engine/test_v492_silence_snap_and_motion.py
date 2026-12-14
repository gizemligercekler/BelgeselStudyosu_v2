#!/usr/bin/env python3
"""
v4.9.2 Faz 1 Isolated Verification Suite (Python — 0 live LLM, tempfile.TemporaryDirectory only)

Verifies:
  1. render-engine/render_v2.py:
     - FFmpeg synthetic narration WAV (speech tone 0..4.0s + 1.2s real silence 4.0..5.2s + speech tone 5.2..9.0s)
     - `snap_chapter_cut_to_silence_valley` snaps mid-speech target (5.65s) directly to silence midpoint (~4.60s)
       and emits `[CHAPTER-SNAP] Kelime ortası kesim önlendi:` log line.
     - Already-in-silence target (4.60s) is preserved unchanged (`snapped=False`, `reason="already_in_silence"`).
     - Missing/nonexistent audio file falls back safely to target_sec without crashing.
     - `compute_zero_drift_transition_plan` propagates the snapped chapter cut consistently with 0.0000s A/V drift.
  2. Motion Engine v6.1:
     - All 5 Broadcast themes in `motion_themes.py` expose valid #RRGGBB hex tokens for all 8 CSS variables.
     - `suggest_motion_theme_for_project` deterministically maps all 5 genres + gold_obsidian fallback.
     - `inject_motion_theme_inline` injects theme tokens into standard templates and strictly skips `brand_intro.html`.
     - `CinemaV6.countUp` (evaluated via Node.js on `cinema_v5_runtime.js`) formats 1399.788843551976 cleanly as
       exact integer `"M.Ö. 1400"` (zero floating-point tails) and `computeRackBlur("fg", ...)` returns `0`.
     - Classic + Cinema v5 templates (brand_intro.html excluded) have heavy foreground entrance blur removed.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
RENDER_ENGINE_DIR = ROOT_DIR / "render-engine"
MOTION_ENGINE_DIR = ROOT_DIR / "motion-engine"

sys.path.insert(0, str(RENDER_ENGINE_DIR))
sys.path.insert(0, str(MOTION_ENGINE_DIR))

import render_v2  # noqa: E402
import motion_themes  # noqa: E402
import render_motion  # noqa: E402


HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


def assert_eq(actual, expected, label: str) -> None:
    if actual != expected:
        raise AssertionError(f"{label}: expected {expected!r}, got {actual!r}")


def assert_true(cond: bool, label: str) -> None:
    if not cond:
        raise AssertionError(f"Assertion failed: {label}")


def build_synthetic_speech_silence_wav(out_wav: Path) -> None:
    """Builds 9.0s synthetic 48kHz mono WAV: 0..4.0s 440Hz tone, 4.0..5.2s silence, 5.2..9.0s 520Hz tone."""
    ffmpeg = shutil.which("ffmpeg")
    assert_true(bool(ffmpeg), "ffmpeg must be installed in PATH")
    cmd = [
        ffmpeg,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000:duration=4.0,volume=0.35",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=48000:cl=mono:d=1.2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=520:sample_rate=48000:duration=3.8,volume=0.35",
        "-filter_complex",
        "[0:a][1:a][2:a]concat=n=3:v=0:a=1[aout]",
        "-map",
        "[aout]",
        "-c:a",
        "pcm_s16le",
        str(out_wav),
    ]
    res = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
    assert_true(res.returncode == 0 and out_wav.is_file() and out_wav.stat().st_size > 1024, f"ffmpeg synthetic wav failed: {res.stderr}")


def test_silence_valley_chapter_snap() -> None:
    with tempfile.TemporaryDirectory(prefix="v492_snap_test_") as tmp_dir:
        tmp_path = Path(tmp_dir)
        wav_path = tmp_path / "synthetic_narration.wav"
        build_synthetic_speech_silence_wav(wav_path)

        # 1) Target intentionally placed inside 2nd speech region (5.65s) -> must snap to ~4.60s midpoint
        log_buf = io.StringIO()
        with contextlib.redirect_stdout(log_buf):
            snapped = render_v2.snap_chapter_cut_to_silence_valley(
                wav_path,
                target_sec=5.65,
                window_sec=2.5,
                min_silence_dur=0.25,
                noise_db=-32.0,
            )
        log_out = log_buf.getvalue()
        assert_true(snapped["snapped"] is True, f"Expected mid-speech cut 5.65s to snap, got {snapped}")
        assert_true(
            abs(snapped["snapped_sec"] - 4.60) <= 0.15,
            f"Expected snapped_sec near 4.60s silence midpoint, got {snapped['snapped_sec']:.3f}s",
        )
        assert_true(
            "[CHAPTER-SNAP] Kelime ortası kesim önlendi:" in log_out,
            f"Expected [CHAPTER-SNAP] log line, got: {log_out!r}",
        )
        print(f"  [OK] Mid-speech 5.65s -> snapped to {snapped['snapped_sec']:.2f}s (silence valley midpoint ~4.60s)")

        # 2) Target already safely inside silence valley (4.60s) -> must preserve unchanged
        already = render_v2.snap_chapter_cut_to_silence_valley(
            wav_path,
            target_sec=4.60,
            window_sec=2.5,
            min_silence_dur=0.25,
            noise_db=-32.0,
        )
        assert_true(already["snapped"] is False, f"Expected 4.60s inside silence not to snap: {already}")
        assert_eq(already["reason"], "already_in_silence", "already_in_silence reason")
        assert_true(abs(already["snapped_sec"] - 4.60) < 1e-6, "preserved exact target_sec inside silence")
        print("  [OK] Already-in-silence 4.60s preserved without unnecessary shift")

        # 3) Missing audio path -> safe fallback, never crashes
        missing = render_v2.snap_chapter_cut_to_silence_valley(
            tmp_path / "does_not_exist.mp3",
            target_sec=1194.20,
        )
        assert_true(missing["snapped"] is False, "missing audio should not snap")
        assert_eq(missing["reason"], "audio_unavailable", "missing audio reason")
        assert_true(abs(missing["snapped_sec"] - 1194.20) < 1e-6, "missing audio preserves target_sec")
        print("  [OK] Missing audio file safely falls back to original target_sec")

        # 4) End-to-end zero-drift transition plan propagation with snapped chapter pause
        scenes = [
            {"id": "s1", "durationSec": 5.65, "title": "Bölüm 1 Sahnesi"},
            {"id": "s2", "durationSec": 3.35, "title": "Bölüm 2: Baal", "is_chapter_start": True},
        ]
        plan = render_v2.compute_zero_drift_transition_plan(
            scenes=scenes,
            fps=30,
            chapter_pause_sec=4.0,
            audio_path=wav_path,
        )
        # Boundary between scene 0 and scene 1 should have snapped from ~5.65s -> ~4.60s
        snapped_boundary_sec = plan["orig_boundary_frames"][1] / 30.0
        assert_true(
            abs(snapped_boundary_sec - 4.60) <= 0.15,
            f"compute_zero_drift_transition_plan chapter boundary expected ~4.60s, got {snapped_boundary_sec:.3f}s",
        )
        # Zero-drift invariants: drift_frames == 0, sum(orig_timeline_frames) == orig_doc_frames,
        # and TimelineOffsetMapper shifts post-snap times by exact +4.0s while keeping pre-snap unshifted
        assert_eq(plan["drift_frames"], 0, "zero-drift plan drift_frames == 0")
        assert_eq(
            sum(plan["orig_timeline_frames"]),
            plan["orig_doc_frames"],
            "zero-drift sum(orig_timeline_frames) == orig_doc_frames",
        )
        assert_eq(
            plan["expected_total_frames"],
            plan["orig_doc_frames"] + int(round(4.0 * 30)),
            "zero-drift expected_total_frames == orig_doc_frames + 4.0s chapter pause frames",
        )
        mapper = plan["timeline_mapper"]
        assert_true(abs(mapper.map_narration(snapped_boundary_sec - 0.5) - (snapped_boundary_sec - 0.5)) < 1e-6, "pre-snap time unshifted")
        assert_true(abs(mapper.map_narration(snapped_boundary_sec + 0.5) - (snapped_boundary_sec + 4.5)) < 1e-6, "post-snap time shifted by exact 4.0s")
        print(
            f"  [OK] Zero-drift transition plan snapped chapter cut 5.65s -> {snapped_boundary_sec:.2f}s with 0.0000s drift"
        )


def test_motion_engine_v61_themes_countup_and_blur() -> None:
    # 1) All 5 Broadcast themes expose valid hex palettes
    expected_ids = [
        "gold_obsidian",
        "terracotta_sand",
        "slate_silver",
        "emerald_papyrus",
        "royal_copper",
    ]
    assert_eq(list(motion_themes.MOTION_THEMES.keys()), expected_ids, "5 broadcast theme IDs")
    token_keys = ("bg", "surface", "accent", "accent2", "paper", "ink", "muted")
    for tid in expected_ids:
        theme = motion_themes.resolve_motion_theme(tid)
        assert_eq(theme["id"], tid, f"theme {tid} id")
        for k in token_keys:
            val = theme[k]
            assert_true(bool(HEX_RE.match(val)), f"theme {tid}.{k} invalid hex: {val!r}")
        assert_true(bool(theme["glow"]), f"theme {tid}.glow must be non-empty")
    print("  [OK] All 5 Broadcast themes have valid hex palettes for all CSS variables")

    # 2) Deterministic 0-LLM theme suggestion
    assert_eq(
        motion_themes.suggest_motion_theme_for_project("Baal Kimdir?", "Kenan ve Fenike Mitolojisi", "Tunç Çağı"),
        "terracotta_sand",
        "Baal/Kenan -> terracotta_sand",
    )
    assert_eq(
        motion_themes.suggest_motion_theme_for_project("Sümer Tabletleri", "Mezopotamya Arkeoloji", "M.Ö. 3000"),
        "gold_obsidian",
        "Sümer/Mezopotamya -> gold_obsidian",
    )
    assert_eq(
        motion_themes.suggest_motion_theme_for_project("Soğuk Savaş Siyaset Dosyası", "Modern Haber Arşivi", "1970"),
        "slate_silver",
        "Siyaset/Haber -> slate_silver",
    )
    assert_eq(
        motion_themes.suggest_motion_theme_for_project("Evrim ve Tıp Tarihi", "Doğa Tarihi ve Bilim Keşfi", "19. yy"),
        "emerald_papyrus",
        "Bilim/Doğa -> emerald_papyrus",
    )
    assert_eq(
        motion_themes.suggest_motion_theme_for_project("Dinler Tarihi ve Kutsal Yazmalar", "Filoloji", "Antik"),
        "royal_copper",
        "Dinler Tarihi/Yazmalar -> royal_copper",
    )
    assert_eq(
        motion_themes.suggest_motion_theme_for_project("", "", ""),
        "gold_obsidian",
        "default fallback -> gold_obsidian",
    )
    print("  [OK] suggest_motion_theme_for_project deterministically maps all 5 genres + fallback")

    # 3) Theme CSS injection skips protected brand_intro.html and injects into regular templates
    sample_html = "<!doctype html><html><head><title>T</title></head><body><div>OK</div></body></html>"
    terracotta_accent = motion_themes.resolve_motion_theme("terracotta_sand")["accent"]
    injected = render_motion.inject_motion_theme_inline(
        sample_html, theme_id="terracotta_sand", template_name="timeline_bar.html"
    )
    assert_true(
        f"--theme-accent: {terracotta_accent};" in injected,
        f"terracotta_sand accent ({terracotta_accent}) injected into regular template",
    )
    assert_true('data-motion-theme="1"' in injected and 'terracotta_sand' in injected, "data-motion-theme marker & theme id injected")

    brand_untouched = render_motion.inject_motion_theme_inline(
        sample_html, theme_id="terracotta_sand", template_name="brand_intro.html"
    )
    assert_eq(brand_untouched, sample_html, "brand_intro.html MUST never be modified by theme injector")
    print("  [OK] Theme injector applies --theme-* variables and strictly skips brand_intro.html")

    # 4) CinemaV6.countUp float-tail fix & computeRackBlur sharp entrance (executed in Node.js)
    node_bin = shutil.which("node")
    assert_true(bool(node_bin), "node must be installed in PATH")
    runtime_js_path = MOTION_ENGINE_DIR / "cinema_v5" / "cinema_v5_runtime.js"
    node_script = r"""
const fs = require('fs');
const vm = require('vm');
const code = fs.readFileSync(process.argv[1], 'utf8');
const mkEl = (rack, maxBlur) => ({
  style: { filter: '', setProperty(k, v) { this[k] = v; } },
  getAttribute(k) {
    if (k === 'data-rack-focus') return rack;
    if (k === 'data-rack-max-blur') return String(maxBlur);
    return null;
  },
  hasAttribute(k) { return this.getAttribute(k) !== null; },
  classList: { contains: () => false },
});
const fgEl = mkEl('fg', 4.0);
const bgEl = mkEl('bg', 3.6);
const sandbox = {
  window: {},
  document: {
    documentElement: { style: { setProperty(){} }, setAttribute(){} },
    querySelector: () => null,
    querySelectorAll(sel) {
      if (sel.includes('data-rack-focus')) return [fgEl, bgEl];
      return [];
    },
  },
  console,
};
sandbox.globalThis = sandbox;
vm.runInNewContext(code, sandbox);
const C = sandbox.window.CinemaV6;
if (!C) throw new Error('CinemaV6 missing');

// Simulate the exact live bug where eased progress produced 1399.788843551976
const formattedNearEnd = C.countUp(0.995, 0.0, 1.0, 1200, 1400, (v) => `M.Ö. ${v}`);
const formattedMid = C.countUp(0.5137, 0.0, 1.0, 1200, 1400, (v) => `M.Ö. ${v}`);
const formattedDecimal = C.countUp(0.1, 0.0, 1.0, 1.0, 2.0, (v) => `${v}%`, 1);

if (typeof sandbox.window.__CINEMA_V5_TICK === 'function') {
  sandbox.window.__CINEMA_V5_TICK(0.2, 8.0);
}

console.log(JSON.stringify({
  engineRelease: C.engineRelease,
  themeCount: Object.keys(C.themes || {}).length,
  formattedNearEnd,
  formattedMid,
  formattedDecimal,
  fgFilterAtStart: fgEl.style.filter || 'none',
  bgFilterAtStart: bgEl.style.filter || 'none',
}));
"""
    node_res = subprocess.run(
        [node_bin, "-e", node_script, str(runtime_js_path)],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=15,
    )
    assert_true(node_res.returncode == 0, f"Node CinemaV6 evaluation failed: {node_res.stderr}")
    rt = json.loads(node_res.stdout.strip())
    assert_eq(rt["engineRelease"], "6.1.0", "CinemaV6.engineRelease")
    assert_eq(rt["themeCount"], 5, "CinemaV6.themes count")
    assert_eq(rt["formattedNearEnd"], "M.Ö. 1400", "countUp near-end exact integer")
    assert_true("." not in rt["formattedMid"].replace("M.Ö.", ""), f"countUp mid must not emit decimal tail: {rt['formattedMid']}")
    assert_eq(rt["formattedDecimal"], "1.5%", "countUp explicit decimals=1")
    assert_true(rt["fgFilterAtStart"] in ("none", "blur(0.000px)", "blur(0px)"), f"fg element must have 0px blur at start, got {rt['fgFilterAtStart']!r}")
    assert_true(rt["bgFilterAtStart"] in ("none", "blur(0.000px)", "blur(0px)"), f"bg element must have 0px blur in opening act, got {rt['bgFilterAtStart']!r}")
    print(f"  [OK] CinemaV6.countUp -> {rt['formattedNearEnd']!r} (no float tails) & opening blur = 0px")

    # 5) Scan non-brand templates confirming heavy foreground entrance blur is removed
    checked_templates = [
        MOTION_ENGINE_DIR / "templates" / "living_photo.html",
        MOTION_ENGINE_DIR / "templates" / "highlighter_doc.html",
        MOTION_ENGINE_DIR / "templates" / "cinematic_scene.html",
        MOTION_ENGINE_DIR / "cinema_v5" / "templates" / "editorial_timeline_v5.html",
        MOTION_ENGINE_DIR / "cinema_v5" / "templates" / "editorial_map_v5.html",
        MOTION_ENGINE_DIR / "cinema_v5" / "templates" / "horizon_silhouette_v5.html",
        MOTION_ENGINE_DIR / "cinema_v5" / "templates" / "photo_callout_v5.html",
        MOTION_ENGINE_DIR / "cinema_v5" / "templates" / "versus_split_v5.html",
    ]
    for tpl in checked_templates:
        text = tpl.read_text(encoding="utf-8")
        assert_true('data-rack-focus="fg"' not in text, f"{tpl.name} must not have data-rack-focus='fg'")
        assert_true("focusBlur = (1 -" not in text, f"{tpl.name} must not have entrance focusBlur")
        assert_true("blurPx = (1 -" not in text, f"{tpl.name} must not have entrance blurPx")
        assert_true("blur = (1 - wp)" not in text, f"{tpl.name} must not have entrance word blur")
    print(f"  [OK] {len(checked_templates)} non-brand templates verified sharp 0px opening (brand_intro.html untouched)")


def main() -> int:
    print("=== Belgesel Stüdyosu v4.9.2 Faz 1 — Python Isolated Verification ===")
    test_silence_valley_chapter_snap()
    test_motion_engine_v61_themes_countup_and_blur()
    print("=== ALL PYTHON v4.9.2 TESTS PASSED ===")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
