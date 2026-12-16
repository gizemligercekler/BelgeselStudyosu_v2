"""
Belgesel Stüdyosu v5.0.3 — İzole 0-LLM Render Motoru Testi:
Kinetik & Seçme Altyazı Kulak-Senkron İnce Ayarı (`subtitleSyncOffsetSec`).

Doğrular:
  1. `clamp_subtitle_sync_offset_sec` & `resolve_subtitle_sync_offset_sec`:
     - Varsayılan `+0.22` sn (eksik / None / geçersiz giriş)
     - Aralık clamp sınırları (`-0.60 .. +0.60`)
     - Özel değer (`+0.35`, `-0.30`, `0.0`, `-0.0`)
  2. `TimelineOffsetMapper` sonrası `+0.22s` varsayılan ve `+0.35s` özel ofsetin:
     - `kinetic_burn.ass` üzerine doğru uygulanması
     - `subtitles_burn.ass` (`.srt` → 1080p `.ass`) üzerine doğru uygulanması
     - Bölüm kesim / nefes boşluğu / intro / outro sınırlarını ASLA aşmaması (aktif konuşma penceresi clamp)
     - İdempotentlik (`ASS_SYNC_OFFSET_MARKER` ile çift kaydırma yok)
  3. `chapters.ass` (`chapters_burn.ass`) dokunulmazlığı:
     - Hem `mode="chapter_card"` hem `Style: ChapterBox,` / `Style: ChapterClean,` algılamasıyla kesinlikle değişmez.
  4. `render_v2.py` kaynak kablolaması:
     - `resolve_subtitle_sync_offset_sec(data)`, `subtitles_burn.ass`, `kinetic_burn.ass`, `chapters_burn.ass` ayrımı.

Tüm geçici dosyalar yalnızca `tempfile.TemporaryDirectory()` altında üretilir ve test sonunda otomatik temizlenir.
0 canlı LLM / API çağrısı yapılır.
"""

from __future__ import annotations

import math
import sys
import tempfile
from pathlib import Path

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

import render_v2  # noqa: E402


SAMPLE_KINETIC_ASS = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: KineticWord,Georgia,56,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,0,2,80,80,96,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:04.00,0:00:05.50,KineticWord,,0,0,0,,Tapınak tepede yükseliyordu
Dialogue: 0,0:00:09.80,0:00:10.00,KineticWord,,0,0,0,,Kanca son kelimesi
Dialogue: 0,0:00:29.85,0:00:30.00,KineticWord,,0,0,0,,Bölüm öncesi cümle
Dialogue: 0,0:00:30.10,0:00:32.00,KineticWord,,0,0,0,,Yeni bölüm başladı
Dialogue: 0,0:00:59.80,0:01:00.00,KineticWord,,0,0,0,,Kapanış son cümle
"""

SAMPLE_SELECTIVE_SRT = """1
00:00:03,000 --> 00:00:05,000
Kanca içi seçme alıntı

2
00:00:29,800 --> 00:00:30,000
Bölüm sınırına dayalı alıntı

3
00:00:31,000 --> 00:00:34,000
İkinci bölüm içi seçme alıntı
"""

SAMPLE_CHAPTERS_ASS = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: ChapterBox,Georgia,64,&H00F8FAFC,&H00F8FAFC,&H00000000,&HC0000000,-1,0,0,0,100,100,0,0,3,12,0,5,80,80,80,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:30.00,0:00:34.00,ChapterBox,,0,0,0,,BÖLÜM 2: TAŞIN HAFIZASI
"""


def assert_close(actual: float, expected: float, tol: float = 0.015, label: str = "") -> None:
    if not math.isclose(actual, expected, abs_tol=tol):
        raise AssertionError(f"{label}: expected {expected:.3f}, got {actual:.3f} (tol={tol})")


def test_clamp_and_resolve_defaults() -> None:
    assert_close(render_v2.DEFAULT_SUBTITLE_SYNC_OFFSET_SEC, 0.22, 1e-6, "default constant")
    assert_close(render_v2.clamp_subtitle_sync_offset_sec(None), 0.22, 1e-6, "None -> default")
    assert_close(render_v2.clamp_subtitle_sync_offset_sec(""), 0.22, 1e-6, "empty -> default")
    assert_close(render_v2.clamp_subtitle_sync_offset_sec("nan"), 0.22, 1e-6, "NaN -> default")
    assert_close(render_v2.clamp_subtitle_sync_offset_sec(True), 0.22, 1e-6, "bool -> default")
    assert_close(render_v2.clamp_subtitle_sync_offset_sec(0.35), 0.35, 1e-6, "custom +0.35")
    assert_close(render_v2.clamp_subtitle_sync_offset_sec(-0.30), -0.30, 1e-6, "custom -0.30")
    assert_close(render_v2.clamp_subtitle_sync_offset_sec(0.0), 0.0, 1e-6, "zero")
    assert_close(render_v2.clamp_subtitle_sync_offset_sec(-0.0), 0.0, 1e-6, "negative zero")
    assert_close(render_v2.clamp_subtitle_sync_offset_sec(2.5), 0.60, 1e-6, "upper clamp")
    assert_close(render_v2.clamp_subtitle_sync_offset_sec(-1.8), -0.60, 1e-6, "lower clamp")

    # resolve_subtitle_sync_offset_sec on timeline.json dicts
    assert_close(render_v2.resolve_subtitle_sync_offset_sec({}), 0.22, 1e-6, "missing key -> +0.22")
    assert_close(render_v2.resolve_subtitle_sync_offset_sec(None), 0.22, 1e-6, "None dict -> +0.22")
    assert_close(
        render_v2.resolve_subtitle_sync_offset_sec({"subtitleSyncOffsetSec": 0.35}),
        0.35,
        1e-6,
        "explicit +0.35",
    )
    assert_close(
        render_v2.resolve_subtitle_sync_offset_sec({"subtitleSyncOffsetSec": 9.9}),
        0.60,
        1e-6,
        "dict upper clamp",
    )
    assert_close(
        render_v2.resolve_subtitle_sync_offset_sec({"subtitleSyncOffsetSec": -9.9}),
        -0.60,
        1e-6,
        "dict lower clamp",
    )


def build_test_mapper() -> render_v2.TimelineOffsetMapper:
    """
    Timeline layout:
      - Speech window 1 (Hook): orig [0.0, 10.0) -> global [0.0, 10.0)
      - Brand intro (after_hook): global [10.0, 15.0) (dur 5.0s)
      - Speech window 2 (Ch1): orig [10.0, 30.0) -> global [15.0, 35.0)
      - Chapter breathing pause: global [35.0, 39.0) (dur 4.0s)
      - Speech window 3 (Ch2): orig [30.0, 60.0) -> global [39.0, 69.0)
    """
    return render_v2.TimelineOffsetMapper(
        intro_sec=5.0,
        intro_placement="after_hook",
        hook_end_orig_sec=10.0,
        chapter_pause_events=[
            {
                "orig_start_sec": 30.0,
                "pause_sec": 4.0,
                "scene_index": 3,
                "chapter_title": "Bölüm 2",
            }
        ],
    )


def test_kinetic_and_selective_burn_ass_with_default_and_custom_offsets() -> None:
    mapper = build_test_mapper()
    max_global = 69.0  # End of narration before outro

    with tempfile.TemporaryDirectory(prefix="v503_sub_sync_") as tmp:
        tmp_dir = Path(tmp)
        raw_kinetic = tmp_dir / "kinetic_raw.ass"
        raw_srt = tmp_dir / "subtitles.srt"
        raw_chapters = tmp_dir / "chapters_raw.ass"

        raw_kinetic.write_text(SAMPLE_KINETIC_ASS, encoding="utf-8")
        raw_srt.write_text(SAMPLE_SELECTIVE_SRT, encoding="utf-8")
        raw_chapters.write_text(SAMPLE_CHAPTERS_ASS, encoding="utf-8")

        # --- Case A: Default +0.22s offset ---
        kinetic_burn_default = tmp_dir / "kinetic_burn_default.ass"
        render_v2.shift_ass_file(
            raw_kinetic,
            kinetic_burn_default,
            timeline_mapper=mapper,
            mode="narration",
        )
        intervals_def = render_v2.apply_subtitle_sync_offset_to_ass_file(
            kinetic_burn_default,
            sync_offset_sec=render_v2.DEFAULT_SUBTITLE_SYNC_OFFSET_SEC,
            timeline_mapper=mapper,
            max_global_sec=max_global,
            mode="narration",
        )
        assert len(intervals_def) == 5, f"Expected 5 kinetic cues, got {len(intervals_def)}"
        # Cue 1 (hook mid): 4.00..5.50 + 0.22 -> 4.22..5.72
        assert_close(intervals_def[0][0], 4.22, 0.015, "def kinetic cue 1 start")
        assert_close(intervals_def[0][1], 5.72, 0.015, "def kinetic cue 1 end")
        # Cue 2 (hook edge): 9.80..10.00 + 0.22 -> end clamped at intro start 10.00!
        assert_close(intervals_def[1][1], 10.00, 0.015, "def kinetic cue 2 end clamped at intro")
        assert intervals_def[1][0] < intervals_def[1][1] <= 10.00 + 1e-6
        # Cue 3 (Ch1 edge): mapped 34.85..35.00 + 0.22 -> end clamped at chapter pause 35.00!
        assert_close(intervals_def[2][1], 35.00, 0.015, "def kinetic cue 3 end clamped at chapter pause")
        assert intervals_def[2][0] < intervals_def[2][1] <= 35.00 + 1e-6
        # Cue 4 (Ch2 mid): mapped 39.10..41.00 + 0.22 -> 39.32..41.22
        assert_close(intervals_def[3][0], 39.32, 0.015, "def kinetic cue 4 start")
        assert_close(intervals_def[3][1], 41.22, 0.015, "def kinetic cue 4 end")
        # Cue 5 (outro edge): mapped 68.80..69.00 + 0.22 -> end clamped at max_global 69.00!
        assert_close(intervals_def[4][1], 69.00, 0.015, "def kinetic cue 5 end clamped at outro")

        # Verify idempotency: second call must NOT double-shift
        before_text = kinetic_burn_default.read_text(encoding="utf-8")
        assert render_v2.ASS_SYNC_OFFSET_MARKER in before_text
        intervals_again = render_v2.apply_subtitle_sync_offset_to_ass_file(
            kinetic_burn_default,
            sync_offset_sec=0.35,
            timeline_mapper=mapper,
            max_global_sec=max_global,
            mode="narration",
        )
        assert intervals_again == intervals_def, "Idempotent second sync call altered timestamps!"
        assert kinetic_burn_default.read_text(encoding="utf-8") == before_text

        # --- Case B: Custom +0.35s offset on kinetic_burn.ass & subtitles_burn.ass ---
        kinetic_burn_custom = tmp_dir / "kinetic_burn.ass"
        render_v2.shift_ass_file(
            raw_kinetic,
            kinetic_burn_custom,
            timeline_mapper=mapper,
            mode="narration",
        )
        k_custom = render_v2.apply_subtitle_sync_offset_to_ass_file(
            kinetic_burn_custom,
            sync_offset_sec=0.35,
            timeline_mapper=mapper,
            max_global_sec=max_global,
            mode="narration",
        )
        assert_close(k_custom[0][0], 4.35, 0.015, "custom +0.35 kinetic cue 1 start")
        assert_close(k_custom[0][1], 5.85, 0.015, "custom +0.35 kinetic cue 1 end")
        assert_close(k_custom[1][1], 10.00, 0.015, "custom +0.35 kinetic cue 2 clamped at 10.00")
        assert_close(k_custom[2][1], 35.00, 0.015, "custom +0.35 kinetic cue 3 clamped at 35.00")
        assert_close(k_custom[3][0], 39.45, 0.015, "custom +0.35 kinetic cue 4 start")
        assert_close(k_custom[3][1], 41.35, 0.015, "custom +0.35 kinetic cue 4 end")
        assert_close(k_custom[4][1], 69.00, 0.015, "custom +0.35 kinetic cue 5 clamped at 69.00")

        subtitles_burn = tmp_dir / "subtitles_burn.ass"
        render_v2.convert_srt_to_1080p_ass(
            raw_srt,
            subtitles_burn,
            style_cfg={"fontName": "Georgia", "fontSize": 22},
            timeline_mapper=mapper,
        )
        s_custom = render_v2.apply_subtitle_sync_offset_to_ass_file(
            subtitles_burn,
            sync_offset_sec=0.35,
            timeline_mapper=mapper,
            max_global_sec=max_global,
            mode="narration",
        )
        assert len(s_custom) == 3, f"Expected 3 selective subtitle cues, got {len(s_custom)}"
        # Cue 1: 3.00..5.00 + 0.35 -> 3.35..5.35
        assert_close(s_custom[0][0], 3.35, 0.015, "custom +0.35 subtitles_burn cue 1 start")
        assert_close(s_custom[0][1], 5.35, 0.015, "custom +0.35 subtitles_burn cue 1 end")
        # Cue 2: mapped 34.80..35.00 + 0.35 -> clamped at chapter pause 35.00
        assert_close(s_custom[1][1], 35.00, 0.015, "custom +0.35 subtitles_burn cue 2 end clamped")
        assert s_custom[1][0] < s_custom[1][1] <= 35.00 + 1e-6
        # Cue 3: mapped 40.00..43.00 + 0.35 -> 40.35..43.35
        assert_close(s_custom[2][0], 40.35, 0.015, "custom +0.35 subtitles_burn cue 3 start")
        assert_close(s_custom[2][1], 43.35, 0.015, "custom +0.35 subtitles_burn cue 3 end")

        # --- Case C: Negative -0.30s offset clamped at speech window start (Ch2 starts at 39.00) ---
        kinetic_burn_neg = tmp_dir / "kinetic_burn_neg.ass"
        render_v2.shift_ass_file(
            raw_kinetic,
            kinetic_burn_neg,
            timeline_mapper=mapper,
            mode="narration",
        )
        k_neg = render_v2.apply_subtitle_sync_offset_to_ass_file(
            kinetic_burn_neg,
            sync_offset_sec=-0.30,
            timeline_mapper=mapper,
            max_global_sec=max_global,
            mode="narration",
        )
        # Cue 4 was at 39.10..41.00; -0.30 must NOT bleed backward into chapter pause (< 39.00)
        assert_close(k_neg[3][0], 39.00, 0.015, "negative -0.30 cue 4 clamped at speech window start 39.00")
        assert_close(k_neg[3][1], 40.70, 0.015, "negative -0.30 cue 4 end shifted by -0.30")

        # --- Case D: Zero-width speech_cut_boundaries clamp ---
        kinetic_cut = tmp_dir / "kinetic_cut.ass"
        render_v2.shift_ass_file(raw_kinetic, kinetic_cut, timeline_mapper=mapper, mode="narration")
        k_cut = render_v2.apply_subtitle_sync_offset_to_ass_file(
            kinetic_cut,
            sync_offset_sec=0.35,
            timeline_mapper=mapper,
            speech_cut_boundaries=[5.60],
            max_global_sec=max_global,
            mode="narration",
        )
        assert_close(k_cut[0][1], 5.60, 0.015, "speech_cut_boundary 5.60 clamps cue 1 end")

        # --- Case E: chapters.ass MUST NEVER be modified ---
        chapters_burn = tmp_dir / "chapters_burn.ass"
        render_v2.shift_ass_file(
            raw_chapters,
            chapters_burn,
            timeline_mapper=mapper,
            mode="chapter_card",
        )
        chapters_before = chapters_burn.read_text(encoding="utf-8")
        chapters_intervals_before = render_v2.extract_ass_intervals(chapters_burn)
        # Map chapter card at orig 30.0 -> global 35.0 (own_pause 4.0s + 2.0s breathing tail -> 41.0)
        assert_close(chapters_intervals_before[0][0], 35.00, 0.015, "chapter card start unchanged")
        assert_close(chapters_intervals_before[0][1], 41.00, 0.015, "chapter card end unchanged")

        # Even if someone accidentally calls apply_subtitle_sync_offset_to_ass on chapters_burn.ass
        # (both with mode="chapter_card" AND with mode="narration"), Style: ChapterBox protects it.
        after_chap_mode = render_v2.apply_subtitle_sync_offset_to_ass(
            chapters_before,
            sync_offset_sec=0.35,
            timeline_mapper=mapper,
            mode="chapter_card",
        )
        after_narration_mode = render_v2.apply_subtitle_sync_offset_to_ass(
            chapters_before,
            sync_offset_sec=0.35,
            timeline_mapper=mapper,
            mode="narration",
        )
        assert after_chap_mode == chapters_before, "chapters.ass modified under chapter_card mode!"
        assert after_narration_mode == chapters_before, "chapters.ass modified despite ChapterBox style!"
        assert render_v2.ASS_SYNC_OFFSET_MARKER not in after_narration_mode


def test_render_v2_source_wiring() -> None:
    src = (RENDER_ENGINE_DIR / "render_v2.py").read_text(encoding="utf-8")
    assert "subtitle_sync_offset_sec = resolve_subtitle_sync_offset_sec(data)" in src
    assert 'tmp_dir / "subtitles_burn.ass"' in src
    assert 'tmp_dir / "kinetic_burn.ass"' in src
    assert 'tmp_dir / "chapters_burn.ass"' in src
    # Ensure chapters_burn.ass is NOT passed into apply_subtitle_sync_offset_to_ass_file
    chap_block_idx = src.index('chap_copy_path = tmp_dir / "chapters_burn.ass"')
    chap_block = src[chap_block_idx : chap_block_idx + 600]
    assert "apply_subtitle_sync_offset_to_ass" not in chap_block, "chapters_burn.ass must not receive sync offset!"


def main() -> None:
    test_clamp_and_resolve_defaults()
    test_kinetic_and_selective_burn_ass_with_default_and_custom_offsets()
    test_render_v2_source_wiring()
    print("OK: test_v503_subtitle_sync_offset.py — all assertions passed (0 LLM calls, temp cleaned).")


if __name__ == "__main__":
    main()
