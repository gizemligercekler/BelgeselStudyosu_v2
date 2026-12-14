#!/usr/bin/env python3
"""
Belgesel Stüdyosu v4.9.3 — Isolated Python Verification Suite (0 live LLM, tempfile.TemporaryDirectory only)

Verifies:
  1) motion-engine/motion_themes.py: `retheme_and_sharpen_custom_html`
     - Remaps legacy hardcoded gold/amber hexes (#d4af37, #d9a043, #f59e0b, #f5c451, #e5b85e)
       and gold rgba(...) calls to `terracotta_sand` palette (#C95D3A / #E9A678 / 201, 93, 58 / 224, 122, 82),
       and dark navy backgrounds (#05080e, #121824) to terracotta dark surfaces (#120B09 / #211511),
       while preserving readable light ink (#F4EEE1, #F8FAFC).
     - Injects `<style id="cinema-theme-override" data-motion-theme="1" data-theme-id="terracotta_sand">`.
     - Sharpens heavy entrance `filter: blur(28px)`, `filter: blur(18px)`, and JS dynamic `blur(${(1-p)*24}px)`
       down to `blur(0px)` while keeping `backdrop-filter: blur(12px)` intact.
     - Round-trip switches cleanly from `terracotta_sand` -> `emerald_papyrus` without duplicating override styles.
     - Leaves real `motion-engine/templates/brand_intro.html` 100% byte-for-byte untouched.
  2) render-engine/render_v2.py: Conflict-Free Dual Subtitles (Selective .SRT + Kinetic .ASS)
     - When a Selective Subtitle (Ayet/Yazıt) and a Kinetic Highlight cue overlap in time,
       `filter_kinetic_ass_file_against_selective` suppresses ONLY the colliding kinetic line,
       preserving the Selective Subtitle AND all non-overlapping Kinetic lines so both burn cleanly
       onto 1080p MP4 with zero visual collision.
"""

from __future__ import annotations

import re
import sys
import tempfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
MOTION_ENGINE_DIR = ROOT_DIR / "motion-engine"
RENDER_ENGINE_DIR = ROOT_DIR / "render-engine"

sys.path.insert(0, str(MOTION_ENGINE_DIR))
sys.path.insert(0, str(RENDER_ENGINE_DIR))

import motion_themes  # noqa: E402
import render_v2  # noqa: E402


def assert_true(cond: bool, msg: str) -> None:
    if not cond:
        raise AssertionError(f"Assertion failed: {msg}")


def assert_eq(actual, expected, msg: str) -> None:
    if actual != expected:
        raise AssertionError(f"{msg}: expected {expected!r}, got {actual!r}")


def test_retheme_and_sharpen_custom_html() -> None:
    legacy_custom_html = """<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <title>Kenan Tapınak İnfografiği</title>
  <style>
    body {
      background: #05080e;
      color: #F4EEE1;
    }
    .panel {
      background: #121824;
      border: 2px solid #d4af37;
      box-shadow: 0 0 24px rgba(217, 160, 67, 0.45);
      backdrop-filter: blur(12px);
    }
    .title {
      color: #F8FAFC;
      border-bottom: 3px solid #d9a043;
      filter: blur(28px);
    }
    .badge {
      color: #f5c451;
      background: rgba(245, 158, 11, 0.25);
      outline: 1px solid #f59e0b;
    }
    .sub-card {
      border-color: #e5b85e;
      box-shadow: 0 4px 16px rgba(212, 175, 55, 0.30);
      filter: blur(18px);
    }
    .bg-photo {
      filter: blur(14px);
    }
  </style>
</head>
<body>
  <div class="panel">
    <h1 class="title" data-rack-focus="fg" data-rack-max-blur="16">Ugarit Tabletleri</h1>
    <div class="badge">M.Ö. 1400</div>
    <div class="sub-card">Fırtına Tanrısı Baal</div>
  </div>
  <script>
    window.setTime = function(t, d) {
      const p = Math.min(1, t / Math.max(0.1, d));
      document.querySelector('.title').style.filter = `blur(${(1 - p) * 24}px)`;
    };
  </script>
</body>
</html>
"""

    terracotta = motion_themes.resolve_motion_theme("terracotta_sand")
    transformed = motion_themes.retheme_and_sharpen_custom_html(
        legacy_custom_html,
        theme_id="terracotta_sand",
        template_name="custom_scene_12.html",
    )

    # 1) Override CSS block & --theme-* tokens injected
    assert_true(
        'id="cinema-theme-override"' in transformed and 'data-theme-id="terracotta_sand"' in transformed,
        "Expected <style id='cinema-theme-override' data-theme-id='terracotta_sand'>",
    )
    assert_true(
        f"--theme-accent: {terracotta['accent']};" in transformed,
        f"Expected terracotta accent {terracotta['accent']} in CSS vars",
    )

    # 2) All legacy gold/amber hexes & gold rgba() remapped to terracotta palette
    for legacy_hex in ("#d4af37", "#d9a043", "#f59e0b", "#f5c451", "#e5b85e"):
        assert_true(
            legacy_hex not in transformed.lower(),
            f"Legacy gold hex {legacy_hex} should be replaced in terracotta_sand output",
        )
    assert_true(terracotta["accent"] in transformed, "Terracotta accent hex must appear in body/style")
    assert_true(terracotta["accent2"] in transformed, "Terracotta accent2 hex must appear in body/style")
    assert_true(terracotta["bg"] in transformed, "Terracotta bg hex must replace #05080e")
    assert_true(terracotta["surface"] in transformed, "Terracotta surface hex must replace #121824")
    assert_true(
        "rgba(201, 93, 58, 0.45)" in transformed
        and "rgba(201, 93, 58, 0.25)" in transformed
        and "rgba(201, 93, 58, 0.30)" in transformed,
        "Legacy gold rgba() calls must remap to terracotta accent RGB (201, 93, 58) preserving alpha",
    )

    # 3) Readable ink colors preserved intact
    assert_true("#F4EEE1" in transformed and "#F8FAFC" in transformed, "Readable light ink colors must be preserved")

    # 4) Heavy entrance blur(>4px) sharpened to 0px while backdrop-filter & bg-photo remain intact
    assert_true("blur(28px)" not in transformed, "filter: blur(28px) must be eliminated")
    assert_true("blur(18px)" not in transformed, "filter: blur(18px) must be eliminated")
    assert_true("* 24}px" not in transformed, "Dynamic JS blur(${(1-p)*24}px) must be reduced to blur(0px)")
    assert_true('data-rack-max-blur="0"' in transformed, 'Foreground data-rack-max-blur="16" must become "0"')
    assert_true("filter: blur(0px);" in transformed, "Sharpened declarations must use blur(0px)")
    assert_true("backdrop-filter: blur(12px);" in transformed, "backdrop-filter: blur(12px) must be preserved")
    assert_true("blur(14px)" in transformed, "Ambient .bg-photo blur(14px) must be preserved")

    # 5) Round-trip theme switch terracotta_sand -> emerald_papyrus (no duplicate style blocks)
    emerald = motion_themes.resolve_motion_theme("emerald_papyrus")
    re_switched = motion_themes.retheme_and_sharpen_custom_html(
        transformed,
        theme_id="emerald_papyrus",
        template_name="custom_scene_12.html",
    )
    assert_eq(
        len(re.findall(r'id="cinema-theme-override"', re_switched)),
        1,
        "Exactly one #cinema-theme-override block after round-trip theme switch",
    )
    assert_true(emerald["accent"] in re_switched, "Round-trip switch must apply emerald_papyrus accent")
    assert_true(
        terracotta["accent"].lower() not in re_switched.lower(),
        "Previous terracotta accent must be fully replaced after switching to emerald_papyrus",
    )

    # 6) Real brand_intro.html MUST remain 100% untouched
    brand_intro_path = MOTION_ENGINE_DIR / "templates" / "brand_intro.html"
    assert_true(brand_intro_path.is_file(), "motion-engine/templates/brand_intro.html must exist")
    brand_html = brand_intro_path.read_text(encoding="utf-8")
    brand_after = motion_themes.retheme_and_sharpen_custom_html(
        brand_html,
        theme_id="terracotta_sand",
        template_name="brand_intro.html",
    )
    assert_eq(brand_after, brand_html, "brand_intro.html MUST be returned byte-for-byte untouched")

    print("  [OK] retheme_and_sharpen_custom_html (terracotta_sand + emerald_papyrus round-trip + 0px blur + brand_intro guard)")


def test_dual_subtitles_conflict_priority() -> None:
    with tempfile.TemporaryDirectory(prefix="v493_dual_subs_") as tmp_dir:
        tmp = Path(tmp_dir)
        srt_path = tmp / "subtitles.srt"
        sub_ass_path = tmp / "subtitles_1080p.ass"
        kinetic_src_path = tmp / "kinetic_subtitles.ass"
        kinetic_burn_path = tmp / "kinetic_burn.ass"

        # 2 Selective Subtitles (Ayet/Yazıt): 10..15s and 24..28s
        srt_path.write_text(
            "1\n"
            "00:00:10,000 --> 00:00:15,000\n"
            '1. Krallar 18:21 — "Ne zamana kadar iki tarafa aksayacaksınız?"\n\n'
            "2\n"
            "00:00:24,000 --> 00:00:28,000\n"
            'Saffat: 125 — "En güzel yaratanı bırakıp da Baal\'e mi yalvarıyorsunuz?"\n',
            encoding="utf-8",
        )

        # 3 Kinetic Highlight lines:
        # - 03..06s: NO collision -> MUST stay
        # - 11..13.5s: COLLIDES with Selective #1 (10..15s) -> MUST be suppressed
        # - 18..21s: NO collision -> MUST stay
        kinetic_src_path.write_text(
            "[Script Info]\n"
            "ScriptType: v4.00+\n"
            "PlayResX: 1920\n"
            "PlayResY: 1080\n\n"
            "[V4+ Styles]\n"
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
            "Style: Kinetic,Arial,44,&H00F2F4F7,&H002EB8F5,&H00000000,&H99000000,-1,0,0,0,100,100,0,0,1,2,0,2,80,80,58,1\n\n"
            "[Events]\n"
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
            "Dialogue: 0,0:00:03.00,0:00:06.00,Kinetic,,0,0,0,,Baal fırtına ve yağmur tanrısıydı\n"
            "Dialogue: 0,0:00:11.00,0:00:13.50,Kinetic,,0,0,0,,Çakışan kinetik vurgu cümlesi\n"
            "Dialogue: 0,0:00:18.00,0:00:21.00,Kinetic,,0,0,0,,Ugarit tabletleri gerçeği ortaya çıkardı\n",
            encoding="utf-8",
        )

        sub_intervals = render_v2.convert_srt_to_1080p_ass(srt_path, sub_ass_path, None)
        assert_eq(len(sub_intervals), 2, "Expected 2 selective subtitle intervals in subtitles_1080p.ass")

        render_v2.shift_ass_file(kinetic_src_path, kinetic_burn_path, offset_sec=0.0)
        kept, suppressed = render_v2.filter_kinetic_ass_file_against_selective(
            kinetic_burn_path,
            sub_intervals,
            pad_sec=0.15,
        )
        assert_eq(suppressed, 1, "Exactly 1 overlapping kinetic cue must be suppressed")
        assert_eq(kept, 2, "Both non-overlapping kinetic cues must be preserved")

        selective_text = sub_ass_path.read_text(encoding="utf-8")
        kinetic_text = kinetic_burn_path.read_text(encoding="utf-8")

        assert_true("1. Krallar 18:21" in selective_text, "Selective subtitle #1 must remain in selective ASS")
        assert_true("Saffat: 125" in selective_text, "Selective subtitle #2 must remain in selective ASS")
        assert_true("Çakışan kinetik vurgu cümlesi" not in kinetic_text, "Colliding kinetic line must be removed")
        assert_true("Baal fırtına ve yağmur tanrısıydı" in kinetic_text, "Early non-colliding kinetic cue must stay")
        assert_true("Ugarit tabletleri gerçeği ortaya çıkardı" in kinetic_text, "Later non-colliding kinetic cue must stay")

        # Verify zero temporal overlap between resulting selective and kinetic intervals
        kinetic_intervals = render_v2.extract_ass_intervals(kinetic_burn_path)
        assert_eq(len(kinetic_intervals), 2, "2 kinetic intervals extracted after suppression")
        for ks, ke in kinetic_intervals:
            assert_true(
                not render_v2.has_overlap(sub_intervals, ks, ke, pad=0.05),
                f"Kinetic interval ({ks}, {ke}) must NOT overlap any selective interval {sub_intervals}",
            )

    print("  [OK] Dual subtitles conflict test: Selective wins on overlap, non-colliding Kinetic & Selective both preserved")


def main() -> int:
    print("=== Belgesel Stüdyosu v4.9.3 — Python Isolated Verification ===")
    test_retheme_and_sharpen_custom_html()
    test_dual_subtitles_conflict_priority()
    print("=== ALL PYTHON v4.9.3 TESTS PASSED ===")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
