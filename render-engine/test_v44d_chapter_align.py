#!/usr/bin/env python3
"""
Isolated Regression & Unit Test Suite for v4.4-D — Chapter Pause Alignment:
  - Runs strictly inside `tempfile.TemporaryDirectory()` (`os.tmpdir()`), 0 live LLM calls.
  - Verifies automatic Deepgram `transcript.json` discovery & completeness merge.
  - Verifies Turkish-aware normalization (`İ->i`, `I->ı`), prefix stripping (`Bölüm 3:`,
    `4. Bölüm:`, `III.`), stopword filtering, consonant softening (`tapınağı` <-> `tapınakları`),
    and agglutinative suffixes (`taş devri` <-> `taş devrinin`).
  - Verifies asymmetric `[-12.0s, +35.0s]` window covering real live offsets (+9s, +15s, +17s).
  - Verifies Tier A, Tier B, Tier C, and safe unmatched fallback with diagnostic telemetry.
  - Verifies previous sentence word `end` is NEVER cut and `0.0000s` Zero-Drift is preserved.
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

import render_v2


def _build_deepgram_transcript(words: list[dict]) -> dict:
    return {
        "metadata": {"duration": 1300.0, "channels": 1},
        "results": {
            "channels": [
                {
                    "alternatives": [
                        {
                            "transcript": " ".join(w["word"] for w in words),
                            "words": words,
                        }
                    ]
                }
            ]
        },
    }


def test_turkish_stem_and_prefix_normalization() -> None:
    print("[TEST 1] Turkish-aware normalization, prefix stripping & agglutinative stem matching...")
    assert render_v2._normalize_tr_lower("İSTANBUL IŞIK") == "istanbul ışık"
    assert render_v2._extract_heading_keywords("Bölüm 3: Taş Devri Mühendisleri") == [
        "tas", "devri", "muhendisleri"
    ]
    assert render_v2._extract_heading_keywords("4. Bölüm: Gökyüzü ve Tapınağı") == [
        "gokyuzu", "tapinagi"
    ]
    assert render_v2._extract_heading_keywords("III. Gizemli Gömülüş için İzler") == [
        "gizemli", "gomulus", "izler"
    ]
    assert render_v2._words_match_turkish("devri", "devrinin") is True
    assert render_v2._words_match_turkish("gokyuzu", "gokyuzunun") is True
    assert render_v2._words_match_turkish("tapinagi", "tapinaklari") is True
    assert render_v2._words_match_turkish("tapinagi", "tapinaklarinin") is True
    assert render_v2._words_match_turkish("gomulus", "gomulusun") is True
    assert render_v2._words_match_turkish("kesif", "kesfi") is True
    assert render_v2._words_match_turkish("muhendisleri", "muhendislerinin") is True
    assert render_v2._words_match_turkish("tas", "deniz") is False
    print("   PASS: Turkish normalization, prefix stripping, softening & suffix matching verified.")


def test_live_21m23s_chapter_alignment_and_deepgram_autodiscovery() -> None:
    print("[TEST 2] Live 21:23 scenario (+0s, +9s, +15s, +17s) + Deepgram transcript.json auto-discovery...")
    with tempfile.TemporaryDirectory(prefix="v44d_chapter_align_") as tmp_str:
        proj_dir = Path(tmp_str)

        # Build realistic Deepgram word stream with 0.45s natural breath gaps before each real heading
        dg_words: list[dict] = [
            # Around Chapter 2 (raw=122.0s, spoken right on time at 122.10s; prev_end=121.65s -> 0.45s gap)
            {"word": "ilk", "punctuated_word": "İlk", "start": 120.20, "end": 120.55},
            {"word": "cümle", "punctuated_word": "cümle", "start": 120.60, "end": 121.05},
            {"word": "tamamlanır", "punctuated_word": "tamamlanır.", "start": 121.10, "end": 121.65},
            {"word": "Kayıp", "punctuated_word": "Kayıp", "start": 122.10, "end": 122.55},
            {"word": "tepenin", "punctuated_word": "tepenin", "start": 122.60, "end": 123.15},
            {"word": "keşfi", "punctuated_word": "keşfi", "start": 123.20, "end": 123.80},
            {"word": "her", "punctuated_word": "her", "start": 123.90, "end": 124.20},
            {"word": "şeyi", "punctuated_word": "şeyi", "start": 124.25, "end": 124.65},
            {"word": "değiştirdi", "punctuated_word": "değiştirdi.", "start": 124.70, "end": 125.40},

            # Around Chapter 3 (raw=286.0s = 04:46, real spoken heading +9.0s ahead at 295.00s!)
            # Previous sentence still running at 286..294.55s (0.45s gap before 295.00s)
            {"word": "Kazılar", "punctuated_word": "Kazılar", "start": 285.60, "end": 286.20},
            {"word": "derinleştikçe", "punctuated_word": "derinleştikçe", "start": 286.25, "end": 287.40},
            {"word": "beklenmedik", "punctuated_word": "beklenmedik", "start": 287.50, "end": 288.60},
            {"word": "bir", "punctuated_word": "bir", "start": 288.70, "end": 289.00},
            {"word": "gerçek", "punctuated_word": "gerçek", "start": 289.10, "end": 290.10},
            {"word": "ortaya", "punctuated_word": "ortaya", "start": 290.20, "end": 291.30},
            {"word": "çıkmaya", "punctuated_word": "çıkmaya", "start": 291.40, "end": 292.80},
            {"word": "başladı", "punctuated_word": "başladı.", "start": 293.00, "end": 294.55},
            # Spoken heading with Turkish inflection: "Taş devrinin mühendisleri"
            {"word": "Taş", "punctuated_word": "Taş", "start": 295.00, "end": 295.35},
            {"word": "devrinin", "punctuated_word": "devrinin", "start": 295.40, "end": 296.05},
            {"word": "mühendisleri", "punctuated_word": "mühendisleri", "start": 296.10, "end": 297.10},

            # Around Chapter 4 (raw=525.0s = 08:45, real spoken heading +15.0s ahead at 540.00s!)
            # Includes spoken announcement "Dördüncü bölüm" + consonant softening ("tapınağı" -> "tapınakları")
            {"word": "Bu", "punctuated_word": "Bu", "start": 524.80, "end": 525.20},
            {"word": "devasa", "punctuated_word": "devasa", "start": 525.30, "end": 527.00},
            {"word": "dikilitaşlar", "punctuated_word": "dikilitaşlar", "start": 527.20, "end": 530.00},
            {"word": "yüzyıllar", "punctuated_word": "yüzyıllar", "start": 530.50, "end": 534.00},
            {"word": "boyunca", "punctuated_word": "boyunca", "start": 534.20, "end": 537.00},
            {"word": "saklı", "punctuated_word": "saklı", "start": 537.20, "end": 538.40},
            {"word": "kaldı", "punctuated_word": "kaldı.", "start": 538.50, "end": 539.55},
            {"word": "Dördüncü", "punctuated_word": "Dördüncü", "start": 540.00, "end": 540.55},
            {"word": "bölüm", "punctuated_word": "bölüm:", "start": 540.60, "end": 541.05},
            {"word": "gökyüzünün", "punctuated_word": "gökyüzünün", "start": 541.15, "end": 541.90},
            {"word": "tapınakları", "punctuated_word": "tapınakları", "start": 541.95, "end": 542.85},

            # Around Chapter 5 (raw=761.0s = 12:41, real spoken heading +17.0s ahead at 778.00s!)
            {"word": "Ancak", "punctuated_word": "Ancak", "start": 760.80, "end": 761.50},
            {"word": "asıl", "punctuated_word": "asıl", "start": 761.60, "end": 763.50},
            {"word": "soru", "punctuated_word": "soru", "start": 763.80, "end": 767.00},
            {"word": "henüz", "punctuated_word": "henüz", "start": 767.50, "end": 771.00},
            {"word": "cevaplanmamıştı", "punctuated_word": "cevaplanmamıştı.", "start": 771.50, "end": 777.55},
            {"word": "Gizemli", "punctuated_word": "Gizemli", "start": 778.00, "end": 778.60},
            {"word": "gömülüşün", "punctuated_word": "gömülüşün", "start": 778.65, "end": 779.45},
            {"word": "ardındaki", "punctuated_word": "ardındaki", "start": 779.50, "end": 780.20},

            # Around Chapter 6 (Tier B: spoken announcement "Bölüm 6" + 1 heading stem)
            {"word": "Ve", "punctuated_word": "Ve", "start": 1096.00, "end": 1096.40},
            {"word": "nihayet", "punctuated_word": "nihayet", "start": 1096.50, "end": 1097.20},
            {"word": "sona", "punctuated_word": "sona", "start": 1097.30, "end": 1098.00},
            {"word": "geliyoruz", "punctuated_word": "geliyoruz.", "start": 1098.10, "end": 1098.55},
            {"word": "Bölüm", "punctuated_word": "Bölüm", "start": 1099.00, "end": 1099.45},
            {"word": "6", "punctuated_word": "6:", "start": 1099.50, "end": 1099.85},
            {"word": "İnsanlığın", "punctuated_word": "İnsanlığın", "start": 1099.95, "end": 1100.70},
            {"word": "hafızası", "punctuated_word": "hafızası", "start": 1100.75, "end": 1101.50},

            # Around Chapter 7 (Tier C: single distinctive stem >= 5 chars + >= 0.35s natural pause)
            {"word": "Sonuçta", "punctuated_word": "Sonuçta", "start": 1200.00, "end": 1201.00},
            {"word": "bildiklerimiz", "punctuated_word": "bildiklerimiz", "start": 1201.10, "end": 1202.55},
            {"word": "Medeniyetlerin", "punctuated_word": "Medeniyetlerin", "start": 1203.00, "end": 1204.00},
            {"word": "doğuşu", "punctuated_word": "doğuşu", "start": 1204.05, "end": 1204.80},
        ]

        transcript_path = proj_dir / "transcript.json"
        transcript_path.write_text(
            json.dumps(_build_deepgram_transcript(dg_words), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        # Synthetic timeline.json WITHOUT inline `words`, only coarse sparse `segments` (to prove disk merge/priority)
        timeline_data = {
            "schemaVersion": "2.0",
            "audioFile": "anlatim.mp3",
            "totalAudioDuration": 1283.0,
            "segments": [
                {"start": 0.0, "end": 60.0, "text": "Giriş anlatımı"}
            ],
            "chapterTitles": [
                {"startSec": 0.0, "title": "Bölüm 1: Başlangıç"},
                {"startSec": 122.0, "title": "Bölüm 2: Kayıp Tepenin Keşfi"},
                {"startSec": 286.0, "title": "Bölüm 3: Taş Devri Mühendisleri"},
                {"startSec": 525.0, "title": "4. Bölüm: Gökyüzü Tapınağı"},
                {"startSec": 761.0, "title": "Bölüm 5: Gizemli Gömülüş"},
                {"startSec": 1099.0, "title": "Bölüm 6: İnsanlık Mirası"},
                {"startSec": 1195.0, "title": "Bölüm 7: Antik Medeniyet Çağı"},
            ],
            "scenes": [
                {"sceneNum": i + 1, "startSec": i * 20.0, "endSec": (i + 1) * 20.0, "durationSec": 20.0, "mediaType": "ai_image"}
                for i in range(64)
            ],
        }
        timeline_path = proj_dir / "timeline.json"
        timeline_path.write_text(json.dumps(timeline_data, ensure_ascii=False, indent=2), encoding="utf-8")

        loaded_tr = render_v2._load_project_transcript_for_alignment(
            data=timeline_data,
            base_dir=proj_dir,
        )
        assert loaded_tr is not None, "Expected auto-discovered transcript.json"
        assert loaded_tr.get("source") == "transcript.json", f"Expected source='transcript.json', got {loaded_tr.get('source')}"
        assert len(loaded_tr.get("words") or []) == len(dg_words)

        expectations = [
            # (chapter_num, raw_start, title, expected_spoken_start, prev_end, expected_tier)
            (2, 122.0, "Bölüm 2: Kayıp Tepenin Keşfi", 122.10, 121.65, "A"),
            (3, 286.0, "Bölüm 3: Taş Devri Mühendisleri", 295.00, 294.55, "A"),
            (4, 525.0, "4. Bölüm: Gökyüzü Tapınağı", 540.00, 539.55, "A"),
            (5, 761.0, "Bölüm 5: Gizemli Gömülüş", 778.00, 777.55, "A"),
            (6, 1099.0, "Bölüm 6: İnsanlık Mirası", 1099.00, 1098.55, "B"),
            (7, 1195.0, "Bölüm 7: Antik Medeniyet Çağı", 1203.00, 1202.55, "C"),
        ]

        for ch_num, raw_s, title, exp_spoken, prev_end, exp_tier in expectations:
            res = render_v2.align_chapter_split_to_spoken_heading(
                chapter={"start": raw_s, "title": title},
                transcript_words_or_segments=None,  # Must auto-discover via timeline_path!
                audio_path=None,
                min_t=1.05,
                max_t=1280.0,
                chapter_num=ch_num,
                timeline_path=timeline_path,
            )
            assert res["found_spoken"] is True, f"Chapter {ch_num} failed to match: {res}"
            assert res["tier"] == exp_tier, f"Chapter {ch_num} expected tier={exp_tier}, got {res['tier']}"
            assert res["source"] == "transcript.json", f"Chapter {ch_num} expected source=transcript.json, got {res['source']}"
            assert abs(float(res["spoken_start"]) - exp_spoken) < 0.02, (
                f"Chapter {ch_num} expected spoken_start={exp_spoken}, got {res['spoken_start']}"
            )
            aligned_t = float(res["valley_t"])
            # STRICT ZERO-CUT GUARANTEE: strictly AFTER previous word end and strictly BEFORE spoken heading
            assert aligned_t > prev_end + 0.03, (
                f"Chapter {ch_num} cut into previous sentence! aligned={aligned_t:.3f}s <= prev_end={prev_end:.3f}s"
            )
            assert aligned_t < exp_spoken - 0.02, (
                f"Chapter {ch_num} swallowed heading start! aligned={aligned_t:.3f}s >= spoken={exp_spoken:.3f}s"
            )
            print(
                f'   [CHAPTER_ALIGN] Bölüm {ch_num} ("{title}") raw={raw_s:.2f}s -> aligned={aligned_t:.2f}s '
                f'(delta={res["delta_sec"]:+.2f}s, tier={res["tier"]}, matched="{res["matched_text"]}", source={res["source"]})'
            )

        # Unmatched chapter -> safe fallback with diagnostic reason
        fallback_res = render_v2.align_chapter_split_to_spoken_heading(
            chapter={"start": 900.0, "title": "Bölüm 8: Hiç Konuşulmayan Başlık"},
            transcript_words_or_segments=loaded_tr,
            audio_path=None,
            min_t=1.05,
            max_t=1280.0,
            chapter_num=8,
        )
        assert fallback_res["found_spoken"] is False
        assert fallback_res["tier"] == "fallback"
        assert abs(float(fallback_res["valley_t"]) - 900.0) < 1e-6
        assert bool(fallback_res["fallback_reason"]), "Expected non-empty fallback_reason"

        # Full Zero-Drift transition plan across all 7 chapters
        plan = render_v2.compute_zero_drift_transition_plan(
            scenes=timeline_data["scenes"],
            fps=30,
            chapter_titles=timeline_data["chapterTitles"],
            chapter_pause_sec=4.0,
            audio_path=None,
            transcript_words_or_segments=None,
            base_dir=proj_dir,
        )
        assert abs(float(plan["drift_sec"])) <= 1e-6, f"Zero-Drift violated: {plan['drift_sec']}"
        assert plan["chapter_pause_count"] == 6, f"Expected 6 chapter pauses, got {plan['chapter_pause_count']}"
        mapper: render_v2.TimelineOffsetMapper = plan["timeline_mapper"]
        assert len(mapper.chapter_pause_windows()) == 6
        _, voice_splits = mapper.voice_split_insertions()
        assert len(voice_splits) == 6
        for ev, (ch_num, raw_s, _, exp_spoken, prev_end, _) in zip(plan["chapter_pause_events"], expectations):
            assert ev["spoken_aligned"] is True
            assert prev_end + 0.02 < float(ev["orig_t"]) < exp_spoken - 0.01, (
                f"Plan event ch#{ch_num} orig_t={ev['orig_t']:.3f}s outside ({prev_end:.2f}, {exp_spoken:.2f})"
            )
            card_t, own_p = mapper.map_chapter_card(raw_s)
            assert abs(own_p - 4.0) < 1e-3
            assert abs(card_t - float(ev["global_end_sec"])) < 1e-4

        print(f"   PASS: All 6 chapters aligned with 0.0000s drift & safe fallback verified (tmp cleaned).")


def main() -> int:
    test_turkish_stem_and_prefix_normalization()
    test_live_21m23s_chapter_alignment_and_deepgram_autodiscovery()
    print("\nALL v4.4-D CHAPTER ALIGNMENT UNIT TESTS PASSED!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
