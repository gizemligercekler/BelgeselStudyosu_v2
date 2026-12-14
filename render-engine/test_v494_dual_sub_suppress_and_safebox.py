#!/usr/bin/env python3
"""
Belgesel Stüdyosu v4.9.4 — Isolated Python Verification Suite (0 live LLM, tempfile.TemporaryDirectory only)

Verifies:
  1) render-engine/render_v2.py: `suppress_subtitles_on_text_motion_scenes(srt_path, ass_path, timeline_scenes, project_dir)`
     - Suppresses BOTH Selective (.SRT) and Kinetic (.ASS) events inside text-focused motion_graphic scenes
       (`custom_html` #59 Kuntillet Acrud, `highlighter_doc`, `quote_card`, etc.)
     - Suppresses overlapping text cues in visual motion_graphic (`living_photo`), while allowing unrelated cues
     - Preserves 100% of Selective (.SRT) and Kinetic (.ASS) cues during normal `ai_image` and `ai_video` scenes
     - Works seamlessly alongside `filter_kinetic_ass_file_against_selective`
  2) motion-engine/motion_themes.py: `build_motion_theme_override_style` & `retheme_and_sharpen_custom_html`
     - Injects strengthened safe-area & right-edge overflow/word-wrap CSS shield across ALL 5 themes
       (`gold_obsidian`, `terracotta_sand`, `slate_silver`, `emerald_papyrus`, `royal_copper`)
     - Leaves real `motion-engine/templates/brand_intro.html` 100% byte-for-byte untouched
"""

from __future__ import annotations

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


def test_suppress_subtitles_on_text_motion_scenes() -> None:
    with tempfile.TemporaryDirectory(prefix="v494_dual_sub_suppress_") as tmp_dir:
        tmp = Path(tmp_dir)
        motion_dir = tmp / "media" / "motion"
        motion_dir.mkdir(parents=True, exist_ok=True)

        custom_59 = motion_dir / "custom_scene_59.html"
        custom_59.write_text(
            "<!DOCTYPE html><html lang='tr'><body><div class='stage'>"
            "<h1>PITHOS A • KUTSAL KUTSANMA</h1>"
            "<p>Samiriye'nin Yahve'si ve onun Aşera'sı sizi kutsasın.</p>"
            "</div></body></html>",
            encoding="utf-8",
        )

        timeline_scenes = [
            {
                "id": "sc_10",
                "orderNumber": 10,
                "mediaType": "ai_image",
                "startSec": 0.0,
                "endSec": 12.0,
            },
            {
                "id": "sc_14",
                "orderNumber": 14,
                "mediaType": "motion_graphic",
                "startSec": 12.0,
                "endSec": 22.0,
                "motionSpec": {
                    "template": "highlighter_doc",
                    "data": {
                        "excerpt": "Bulutlara binen yüce Baal fırtınayı çağırır.",
                        "sourceLabel": "KTU 1.4",
                    },
                },
            },
            {
                "id": "sc_31",
                "orderNumber": 31,
                "mediaType": "motion_graphic",
                "startSec": 22.0,
                "endSec": 34.0,
                "motionSpec": {
                    "template": "living_photo",
                    "data": {
                        "imagePath": "media/images/31_kuntillet.jpg",
                        "title": "Ugarit Tapınağı Taş Kabartması",
                        "subtitle": "Fırtına Tanrısı Baal elinde şimşek tutar",
                    },
                },
            },
            {
                "id": "sc_59",
                "orderNumber": 59,
                "mediaType": "motion_graphic",
                "startSec": 40.0,
                "endSec": 52.0,
                "motionSpec": {
                    "template": "custom_html",
                    "customHtmlPath": "media/motion/custom_scene_59.html",
                },
            },
            {
                "id": "sc_60",
                "orderNumber": 60,
                "mediaType": "ai_video",
                "startSec": 52.0,
                "endSec": 62.0,
            },
        ]

        srt_path = tmp / "subtitles.srt"
        srt_path.write_text(
            "1\n"
            "00:00:02,000 --> 00:00:08,000\n"
            '1. Krallar 18:21 — "Ne zamana kadar iki tarafa aksayacaksınız?"\n\n'
            "2\n"
            "00:00:14,000 --> 00:00:19,500\n"
            'KTU 1.4 — "Bulutlara binen yüce Baal fırtınayı çağırır."\n\n'
            "3\n"
            "00:00:23,000 --> 00:00:27,000\n"
            "Ugarit Tapınağı kabartmasında Fırtına Tanrısı Baal şimşek tutar.\n\n"
            "4\n"
            "00:00:28,000 --> 00:00:32,000\n"
            "Kazılar 1929 baharında kuzey kıyısında başladı.\n\n"
            "5\n"
            "00:00:42,000 --> 00:00:49,000\n"
            "Samiriye'nin Yahve'si ve onun Aşera'sı sizi kutsasın.\n\n"
            "6\n"
            "00:00:54,000 --> 00:00:59,000\n"
            'Saffat 125 — "Baal\'e mi yalvarıyorsunuz?"\n',
            encoding="utf-8",
        )

        ass_path = tmp / "kinetic_subtitles.ass"
        ass_path.write_text(
            "[Script Info]\n"
            "ScriptType: v4.00+\n"
            "PlayResX: 1920\n"
            "PlayResY: 1080\n\n"
            "[V4+ Styles]\n"
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
            "Style: Kinetic,Arial,44,&H00F2F4F7,&H002EB8F5,&H00000000,&H99000000,-1,0,0,0,100,100,0,0,1,2,0,2,80,80,58,1\n\n"
            "[Events]\n"
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
            "Dialogue: 0,0:00:08.50,0:00:11.00,Kinetic,,0,0,0,,Kenan dağlarında yağmur bekleniyordu\n"
            "Dialogue: 0,0:00:15.00,0:00:18.00,Kinetic,,0,0,0,,Highlighter sahnesinde bastırılacak kinetik\n"
            "Dialogue: 0,0:00:23.50,0:00:26.50,Kinetic,,0,0,0,,Ugarit Tapınağı Fırtına Tanrısı Baal şimşek\n"
            "Dialogue: 0,0:00:44.00,0:00:48.00,Kinetic,,0,0,0,,Samiriye'nin Yahve'si ve Aşera'sı sizi kutsasın\n"
            "Dialogue: 0,0:00:59.50,0:01:01.50,Kinetic,,0,0,0,,Tapınak kalıntıları sessizliğe gömüldü\n",
            encoding="utf-8",
        )

        stats = render_v2.suppress_subtitles_on_text_motion_scenes(
            srt_path,
            ass_path,
            timeline_scenes,
            tmp,
        )

        assert_eq(stats["windows"], 3, "Expected 3 motion windows (highlighter_doc, living_photo, custom_html)")
        assert_eq(stats["srt_suppressed"], 3, "Expected 3 SRT cues suppressed (highlighter_doc, overlapping living_photo, custom_html)")
        assert_eq(stats["srt_kept"], 3, "Expected 3 SRT cues preserved (ai_image, unrelated living_photo, ai_video)")
        assert_eq(stats["ass_suppressed"], 3, "Expected 3 Kinetic ASS lines suppressed (highlighter_doc, overlapping living_photo, custom_html)")
        assert_eq(stats["ass_kept"], 2, "Expected 2 Kinetic ASS lines preserved (ai_image, ai_video)")

        srt_after = srt_path.read_text(encoding="utf-8")
        ass_after = ass_path.read_text(encoding="utf-8")

        # Suppressed cues MUST be gone
        assert_true("Bulutlara binen yüce Baal" not in srt_after, "highlighter_doc SRT cue must be removed")
        assert_true("Samiriye'nin Yahve'si" not in srt_after, "#59 custom_html SRT cue must be removed")
        assert_true("Fırtına Tanrısı Baal şimşek tutar" not in srt_after, "Overlapping living_photo SRT cue must be removed")
        assert_true("Highlighter sahnesinde bastırılacak kinetik" not in ass_after, "highlighter_doc ASS line must be removed")
        assert_true("Samiriye'nin Yahve'si" not in ass_after, "#59 custom_html ASS line must be removed")
        assert_true("Ugarit Tapınağı Fırtına Tanrısı Baal" not in ass_after, "Overlapping living_photo ASS line must be removed")

        # Preserved cues MUST remain intact
        assert_true("1. Krallar 18:21" in srt_after, "ai_image SRT cue must be preserved")
        assert_true("Kazılar 1929 baharında" in srt_after, "Unrelated living_photo SRT cue must be preserved")
        assert_true("Saffat 125" in srt_after, "ai_video SRT cue must be preserved")
        assert_true("Kenan dağlarında yağmur bekleniyordu" in ass_after, "ai_image ASS cue must be preserved")
        assert_true("Tapınak kalıntıları sessizliğe gömüldü" in ass_after, "ai_video ASS cue must be preserved")

        # Verify full compatibility with convert_srt_to_1080p_ass + filter_kinetic_ass_file_against_selective
        sub_ass = tmp / "subtitles_1080p.ass"
        sub_intervals = render_v2.convert_srt_to_1080p_ass(srt_path, sub_ass, None)
        assert_eq(len(sub_intervals), 3, "Converted 1080p selective ASS must have 3 clean intervals")
        kept_k, suppressed_k = render_v2.filter_kinetic_ass_file_against_selective(ass_path, sub_intervals, pad_sec=0.15)
        assert_eq(suppressed_k, 0, "Remaining non-colliding kinetic lines must not collide with surviving selective cues")
        assert_eq(kept_k, 2, "Both surviving kinetic lines must remain after selective priority filter")

    print("  [OK] suppress_subtitles_on_text_motion_scenes (custom_html, highlighter_doc, living_photo overlap, ai_image/ai_video preservation)")


def test_custom_html_safebox_overflow_all_themes() -> None:
    sample_html = """<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <title>Kuntillet Acrud Yazıtlı Küpü</title>
  <style>
    body { margin: 0; background: #080b11; color: #F4EEE1; }
    .stage { width: 1920px; height: 1080px; display: grid; grid-template-columns: 1fr 1fr; }
    .right-panel { padding: 24px; }
  </style>
</head>
<body>
  <div class="stage">
    <div class="panel">PITHOS A • KUTSAL KUTSANMA YAZITI</div>
    <div class="right-panel"><div class="card">Farklı olarak Aşera adı da geçer.</div></div>
  </div>
</body>
</html>
"""
    all_themes = ("gold_obsidian", "terracotta_sand", "slate_silver", "emerald_papyrus", "royal_copper")
    for tid in all_themes:
        override_block = motion_themes.build_motion_theme_override_style(tid)
        assert_true(
            'id="cinema-theme-override"' in override_block and f'data-theme-id="{tid}"' in override_block,
            f"build_motion_theme_override_style missing theme markers for {tid}",
        )
        for css_token in (
            "*, *::before, *::after { box-sizing: border-box; }",
            "max-width: 1920px;",
            "max-height: 1080px;",
            "overflow: hidden !important;",
            "box-sizing: border-box !important;",
            "min-width: 0;",
            "max-width: 100%;",
            "overflow-wrap: break-word;",
            "max-width: 100vw;",
            "padding-right: 28px;",
        ):
            assert_true(css_token in override_block, f"Missing safe-area CSS rule {css_token!r} for theme {tid}")

        transformed = motion_themes.retheme_and_sharpen_custom_html(
            sample_html,
            theme_id=tid,
            template_name="custom_scene_59.html",
        )
        assert_true(
            'id="cinema-theme-override"' in transformed
            and f'data-theme-id="{tid}"' in transformed
            and "overflow-wrap: break-word;" in transformed
            and "min-width: 0;" in transformed,
            f"retheme_and_sharpen_custom_html must inject v4.9.4 safebox CSS for theme {tid}",
        )

    # Real brand_intro.html MUST remain 100% untouched
    brand_intro_path = MOTION_ENGINE_DIR / "templates" / "brand_intro.html"
    assert_true(brand_intro_path.is_file(), "motion-engine/templates/brand_intro.html must exist")
    brand_html = brand_intro_path.read_text(encoding="utf-8")
    brand_after = motion_themes.retheme_and_sharpen_custom_html(
        brand_html,
        theme_id="gold_obsidian",
        template_name="brand_intro.html",
    )
    assert_eq(brand_after, brand_html, "brand_intro.html MUST remain byte-for-byte untouched")

    print("  [OK] retheme_and_sharpen_custom_html safe-area/overflow CSS injected across all 5 themes (incl. gold_obsidian) + brand_intro guard")


def main() -> int:
    print("=== Belgesel Stüdyosu v4.9.4 — Python Isolated Verification ===")
    test_suppress_subtitles_on_text_motion_scenes()
    test_custom_html_safebox_overflow_all_themes()
    print("=== ALL PYTHON v4.9.4 TESTS PASSED ===")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
