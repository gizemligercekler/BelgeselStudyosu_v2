#!/usr/bin/env python3
"""
Isolated Regression & Verification Test Suite for v4.4-A — Live Video Forensic Fixes:
  1. Spoken-heading chapter pause alignment (`align_chapter_split_to_spoken_heading`) +
     `0.0000s` Zero-Drift `TimelineOffsetMapper` + chapter card timing at pause end.
  2. Zero micro-jitter sub-pixel camera engine (`render_subpixel_camera_clip`,
     `evaluate_camera_pose_at_frame`, `detect_subpixel_camera_backend`) at `%0.25/sn`
     slow cinematic zoom + valid `1920x1080` MP4 output + high-cinema QSV/libx264 flags.
  3. Strict visual-first ambience classifier (`atmosphere_fx.py`) + negative context shield +
     `20.0s` ear-rest cooldown + `<= 40%` coverage + refined subtle dB levels
     (`-30.0 dB` general, `-31.0 dB` fire, `-34.0 dB` crowd, `-26.0 dB` micro_sfx).
  4. `Step2Timeline.tsx` static verification for `ai_image` (`YZ Resim`) media picker &
     atomic `timeline.json` replace action.

Strictly isolated in `os.tmpdir()` (`tempfile.TemporaryDirectory`), 0 live LLM/API calls,
full cleanup in `finally`. Never touches `projects/` or `media-library/`.
"""

from __future__ import annotations

import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
REPO_ROOT = RENDER_ENGINE_DIR.parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

import atmosphere_fx
import micro_sfx
import render_v2


def _make_synthetic_chapter_wav(
    wav_path: Path,
    total_sec: float = 306.0,
    sr: int = 16000,
    speech_bands: list[tuple[float, float]] | None = None,
) -> None:
    """
    Writes a fast deterministic 16kHz mono PCM WAV directly in pure Python (no FFmpeg overhead)
    with loud 440Hz speech-like tone in `speech_bands` and true digital silence outside.
    """
    bands = speech_bands or [
        (0.0, 294.10),     # Continuous narration including sentence before chapter 3 heading
        (295.10, 305.50),  # Chapter 3 heading spoken starting at 295.10s
    ]
    n_total = int(round(total_sec * sr))
    # Build a 0.1s loud tone block & 0.1s silent block and stamp into bytearray
    chunk_n = sr // 10  # 0.1s = 1600 samples
    tone_samples = [
        int(14000.0 * math.sin(2.0 * math.pi * 440.0 * (i / float(sr))))
        for i in range(chunk_n)
    ]
    tone_bytes = struct.pack(f"<{chunk_n}h", *tone_samples)
    silent_bytes = b"\x00\x00" * chunk_n

    n_chunks = int(math.ceil(n_total / float(chunk_n)))
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        for ci in range(n_chunks):
            t_mid = (ci + 0.5) * 0.1
            is_speech = any(lo <= t_mid < hi for (lo, hi) in bands)
            wf.writeframesraw(tone_bytes if is_speech else silent_bytes)


def _ffprobe_video_info(ffprobe_bin: str, video_path: Path) -> dict:
    cmd = [
        ffprobe_bin,
        "-v", "error",
        "-select_streams", "v:0",
        "-count_frames",
        "-show_entries", "stream=width,height,pix_fmt,nb_read_frames,avg_frame_rate",
        "-show_entries", "format=duration",
        "-of", "json",
        str(video_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    return json.loads(res.stdout)


def test_1_spoken_heading_chapter_alignment(tmp_dir: Path, ffmpeg_bin: str) -> None:
    print("[TEST 1] align_chapter_split_to_spoken_heading + 0.0000s drift + chapter card timing...")
    wav_path = tmp_dir / "narrator_ch3.wav"
    # Previous sentence ends at 294.10s; 1.00s silence valley [294.10, 295.10] (midpoint ~294.60s);
    # narrator actually speaks chapter 3 heading at 295.10s!
    _make_synthetic_chapter_wav(
        wav_path,
        total_sec=306.0,
        speech_bands=[(0.5, 294.10), (295.10, 305.50)],
    )

    chapter_3 = {
        "start": 287.0,
        "title": "BÖLÜM 3: Taş Çemberlerin Gizemi",
    }
    transcript_words = {
        "words": [
            {"word": "Bir", "start": 286.6, "end": 286.9},
            {"word": "önceki", "start": 287.0, "end": 287.6},
            {"word": "cümle", "start": 287.7, "end": 288.4},
            {"word": "burada", "start": 288.5, "end": 289.2},
            {"word": "devam", "start": 289.3, "end": 290.1},
            {"word": "ediyor", "start": 290.2, "end": 291.2},
            {"word": "ve", "start": 291.3, "end": 291.8},
            {"word": "sona", "start": 292.0, "end": 293.0},
            {"word": "eriyor.", "start": 293.1, "end": 294.05},
            # Real spoken chapter 3 heading at 295.10s!
            {"word": "Taş", "start": 295.10, "end": 295.42},
            {"word": "çemberlerin", "start": 295.45, "end": 296.10},
            {"word": "gizemi", "start": 296.15, "end": 296.80},
            {"word": "hâlâ", "start": 297.00, "end": 297.50},
            {"word": "çözülemedi.", "start": 297.55, "end": 298.40},
        ]
    }

    aligned = render_v2.align_chapter_split_to_spoken_heading(
        chapter=chapter_3,
        transcript_words_or_segments=transcript_words,
        audio_path=wav_path,
        ffmpeg_bin=ffmpeg_bin,
        min_t=1.05,
        max_t=304.0,
        chapter_num=3,
    )
    assert aligned["found_spoken"] is True, f"Expected found_spoken=True, got {aligned}"
    assert abs(float(aligned["spoken_start"]) - 295.10) < 0.05, f"Expected spoken_start~295.10, got {aligned['spoken_start']}"
    valley_t = float(aligned["valley_t"])
    assert 294.25 <= valley_t <= 294.95, (
        f"Expected valley_t near ~294.6s (immediately before spoken heading 295.1s, NOT 287.0s!), got {valley_t:.3f}s"
    )

    telemetry_line = (
        f"[CHAPTER_ALIGN] ch#{aligned['chapter_num']} raw={aligned['raw_start']:.2f}s -> "
        f"spoken={aligned['spoken_start']:.2f}s -> valley={aligned['valley_t']:.2f}s"
    )
    assert "[CHAPTER_ALIGN] ch#3 raw=287.00s -> spoken=295.10s -> valley=" in telemetry_line

    # Verify full Zero-Drift plan + TimelineOffsetMapper + ASS chapter card opening at pause end
    scenes = [
        {"sceneNum": 1, "startSec": 0.0, "endSec": 287.0, "durationSec": 287.0, "mediaType": "ai_image"},
        {"sceneNum": 2, "startSec": 287.0, "endSec": 306.0, "durationSec": 19.0, "mediaType": "ai_image"},
    ]
    chapters = [
        {"start": 0.0, "title": "BÖLÜM 1: Giriş"},
        chapter_3,
    ]
    plan = render_v2.compute_zero_drift_transition_plan(
        scenes=scenes,
        fps=30,
        chapter_titles=chapters,
        chapter_pause_sec=4.0,
        audio_path=wav_path,
        ffmpeg_bin=ffmpeg_bin,
        transcript_words_or_segments=transcript_words,
    )

    assert abs(float(plan["drift_sec"])) <= 1e-6, f"Expected 0.0000s drift, got {plan['drift_sec']}"
    assert len(plan["chapter_pause_events"]) == 1, f"Expected 1 chapter pause event, got {plan['chapter_pause_events']}"
    ev = plan["chapter_pause_events"][0]
    assert ev["spoken_aligned"] is True
    assert 294.25 <= float(ev["orig_t"]) <= 294.95, f"Pause split should be at ~294.6s, got {ev['orig_t']}"
    assert abs(float(ev["dur"]) - 4.0) < 0.05

    mapper: render_v2.TimelineOffsetMapper = plan["timeline_mapper"]
    card_t, own_pause = mapper.map_chapter_card(287.0)
    assert abs(own_pause - 4.0) < 0.05, f"Expected own_pause=4.0s, got {own_pause}"
    assert abs(card_t - float(ev["global_end_sec"])) < 1e-4, (
        f"Spoken-aligned chapter card must open right as pause ends ({ev['global_end_sec']:.3f}s), got {card_t:.3f}s"
    )

    # Verify ASS chapter card shift aligns cleanly to global_end_sec
    ass_raw = (
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
        "Dialogue: 0,0:04:47.00,0:04:51.50,ChapTitle,,0,0,0,,BÖLÜM 3: Taş Çemberlerin Gizemi\n"
    )
    shifted_txt = render_v2.shift_ass_timestamps(ass_raw, timeline_mapper=mapper, mode="chapter_card")
    cs_total = int(round(float(ev["global_end_sec"]) * 100.0))
    exp_h = cs_total // 360000
    exp_m = (cs_total % 360000) // 6000
    exp_s = (cs_total % 6000) // 100
    exp_c = cs_total % 100
    expected_ts = f"{exp_h}:{exp_m:02d}:{exp_s:02d}.{exp_c:02d}"
    assert expected_ts in shifted_txt, f"Expected shifted chapter ASS to start at {expected_ts}, got:\n{shifted_txt}"

    print(f"   PASS: {telemetry_line} | drift={plan['drift_sec']:.4f}s | card_open={card_t:.2f}s")


def test_2_subpixel_camera_smoothness_and_quality(tmp_dir: Path, ffmpeg_bin: str, ffprobe_bin: str) -> None:
    print("[TEST 2] Sub-pixel camera smoothness (%0.25/sn) + 1920x1080 MP4 + high-cinema QSV/libx264...")
    backend = render_v2.detect_subpixel_camera_backend(force_refresh=True)
    assert backend in ("cv2", "pil", "ffmpeg_supersample"), f"Unexpected backend: {backend}"

    # 2A: Mathematical 0.001px sub-pixel smoothness at %0.25/sn slow cinematic zoom (3s @ 30fps = 90 frames)
    fps = 30
    seg_frames = 90
    z_start = 1.0000
    z_end = 1.0000 + 3.0 * 0.0025  # +0.25%/sec over 3s = 1.0075
    rects = []
    for f_idx in range(seg_frames):
        z, cx, cy = render_v2.evaluate_camera_pose_at_frame(
            motion="zoom_in",
            frame_idx=f_idx,
            seg_frames=seg_frames,
            pose0=(z_start, 0.5, 0.5),
            pose1=(z_end, 0.5, 0.5),
        )
        rects.append(render_v2._compute_subpixel_crop_rect(1920.0, 1080.0, z, cx, cy))

    x0_steps = [rects[i + 1][0] - rects[i][0] for i in range(len(rects) - 1)]
    cw_steps = [rects[i][2] - rects[i + 1][2] for i in range(len(rects) - 1)]
    assert all(s > 0.0 for s in x0_steps), "x0 crop origin must advance monotonically every single frame"
    assert all(s > 0.0 for s in cw_steps), "crop_w must shrink monotonically every single frame"
    max_x0_step = max(x0_steps)
    min_x0_step = min(x0_steps)
    assert max_x0_step < 0.20, f"Expected true sub-pixel (<0.2px/frame) step at 0.25%/s, got {max_x0_step:.5f}px"
    assert (max_x0_step / max(1e-9, min_x0_step)) < 1.05, (
        f"Detected uneven/integer-step jump in sub-pixel crop steps: min={min_x0_step:.6f}, max={max_x0_step:.6f}"
    )

    # 2B: Compound 2-phase C1 motions produce smooth continuous trajectories
    for cm in render_v2.COMPOUND_CAMERA_MOTIONS:
        c_rects = []
        for f_idx in range(120):
            z, cx, cy = render_v2.evaluate_camera_pose_at_frame(
                motion=cm,
                frame_idx=f_idx,
                seg_frames=120,
                pose0=(1.0, 0.5, 0.5),
                pose1=(1.1, 0.5, 0.5),
                start_frame=0,
                total_frames=120,
            )
            c_rects.append(render_v2._compute_subpixel_crop_rect(1920.0, 1080.0, z, cx, cy))
        max_jump = max(
            abs(c_rects[i + 1][0] - c_rects[i][0]) + abs(c_rects[i + 1][1] - c_rects[i][1])
            for i in range(len(c_rects) - 1)
        )
        assert max_jump < 12.0, f"Compound motion {cm} had abnormal jump {max_jump:.3f}px"

    # 2C: Render real 1920x1080 MP4 via render_subpixel_camera_clip with high-frequency test image
    test_png = tmp_dir / "stone_texture_1080p.png"
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30:duration=0.1",
            "-frames:v", "1",
            str(test_png),
        ],
        check=True,
    )
    out_mp4 = tmp_dir / "subpixel_zoom_025pct.mp4"
    res = render_v2.render_subpixel_camera_clip(
        img_path=test_png,
        out_path=out_mp4,
        motion="zoom_in",
        seg_frames=seg_frames,
        pose0=(z_start, 0.5, 0.5),
        pose1=(z_end, 0.5, 0.5),
        fps=fps,
        ffmpeg_bin=ffmpeg_bin,
        threads=2,
    )
    assert out_mp4.is_file() and out_mp4.stat().st_size > 10_000, "Output MP4 missing or too small"
    probe = _ffprobe_video_info(ffprobe_bin, out_mp4)
    vstream = probe["streams"][0]
    assert int(vstream["width"]) == 1920 and int(vstream["height"]) == 1080, f"Invalid resolution: {vstream}"
    assert vstream["pix_fmt"] == "yuv420p", f"Expected yuv420p, got {vstream['pix_fmt']}"
    assert int(vstream["nb_read_frames"]) == seg_frames, f"Expected {seg_frames} frames, got {vstream['nb_read_frames']}"

    # Measure consecutive frame L1 luminance differences (at 160x90 gray) to confirm zero spike/jump
    raw_proc = subprocess.run(
        [
            ffmpeg_bin, "-v", "error", "-i", str(out_mp4),
            "-vf", "scale=160:90,format=gray",
            "-f", "rawvideo", "pipe:1",
        ],
        capture_output=True,
        check=True,
    )
    frame_bytes = 160 * 90
    raw_buf = raw_proc.stdout
    assert len(raw_buf) >= frame_bytes * seg_frames, "Unexpected raw frame count from rendered MP4"
    diffs: list[float] = []
    for i in range(seg_frames - 1):
        f_a = raw_buf[i * frame_bytes : (i + 1) * frame_bytes]
        f_b = raw_buf[(i + 1) * frame_bytes : (i + 2) * frame_bytes]
        mad = sum(abs(a - b) for a, b in zip(f_a, f_b)) / float(frame_bytes)
        diffs.append(mad)
    first_to_last_mad = sum(
        abs(a - b) for a, b in zip(raw_buf[:frame_bytes], raw_buf[(seg_frames - 1) * frame_bytes : seg_frames * frame_bytes])
    ) / float(frame_bytes)
    max_step_mad = max(diffs)
    assert first_to_last_mad > 0.25, f"Expected real camera motion over 90 frames, got first-to-last MAD={first_to_last_mad:.4f}"
    assert max_step_mad < 4.5, f"Detected harsh per-frame jump spike: max MAD={max_step_mad:.4f}"

    # 2D: Verify high-cinema quality encoder params (libx264 crf 18 yuv420p & h264_qsv global_quality 19 / 14M / 28M)
    enc_name, enc_args, is_gpu = render_v2.detect_video_encoder(ffmpeg_bin, force_cpu=True)
    assert is_gpu is False and "libx264" in enc_name.lower()
    assert "-crf" in enc_args and enc_args[enc_args.index("-crf") + 1] == "18"
    assert "-pix_fmt" in enc_args and enc_args[enc_args.index("-pix_fmt") + 1] == "yuv420p"

    render_src = (RENDER_ENGINE_DIR / "render_v2.py").read_text(encoding="utf-8")
    assert '"-global_quality", "19"' in render_src, "h264_qsv must use high-cinema global_quality 19"
    assert '"-maxrate", "14M"' in render_src and '"-bufsize", "28M"' in render_src, "h264_qsv must set 14M/28M VBV"

    print(
        f"   PASS: backend={res['backend']} | 1920x1080 {seg_frames}f | "
        f"subpx_step={min_x0_step:.4f}..{max_x0_step:.4f}px/f | first->last MAD={first_to_last_mad:.3f}, max_step MAD={max_step_mad:.3f}"
    )


def test_3_strict_ambience_cooldown_and_subtle_db() -> None:
    print("[TEST 3] Strict ambience classifier + negative shield + 20s cooldown + subtle dB levels...")

    # 3A: Fire forbidden on daytime stone scene with weak/historical "ocak izleri"
    p_stone = atmosphere_fx.classify_scene_atmosphere({
        "mediaType": "ai_image",
        "imagePrompt": "gündüz taş çemberi, eski ocak izleri",
        "narration": "Arkeologlar gündüz ışığında eski ocak izleri ve sönmüş küller tespit etti.",
    })
    assert p_stone == "none", f"Expected 'none' (NO fire sound on daytime stone/hearth traces), got '{p_stone}'"

    # Negative context shields
    assert atmosphere_fx.classify_scene_atmosphere({
        "mediaType": "ai_image",
        "imagePrompt": "kuru bozkır, yağmur yok, güneşli antik tepe",
        "narration": "Bu kurak ovada yağmur yok, sadece rüzgarın taşıdığı taşlar var.",
    }) != "storm"
    assert atmosphere_fx.classify_scene_atmosphere({
        "mediaType": "ai_image",
        "imagePrompt": "daylight archaeological excavation site",
        "narration": "Bu keşif bilim dünyasında büyük bir ateş metaforu gibi yankılandı.",
    }) == "none"

    # Active visual fire scene MUST trigger fire
    p_fire = atmosphere_fx.classify_scene_atmosphere({
        "mediaType": "ai_image",
        "imagePrompt": "gece meşale ve yanan ateş başı",
        "narration": "Gece çöktüğünde meşaleler yakılırdı.",
    })
    assert p_fire == "fire", f"Expected 'fire' for active night torch/fire scene, got '{p_fire}'"

    # custom_html / infographic exemption 100% preserved
    p_html = atmosphere_fx.classify_scene_atmosphere({
        "mediaType": "custom_html",
        "imagePrompt": "gece meşale ve yanan ateş başı, fırtına ve şimşek",
    })
    assert p_html == "none", f"Expected 'none' for custom_html exemption, got '{p_html}'"

    # 3B: Refined subtle dB defaults
    assert atmosphere_fx.AMBIENCE_DEFAULT_DB == -30.0
    assert render_v2.AMBIENCE_AUDIO_BASE_DB == -30.0
    assert atmosphere_fx.get_ambience_profile_db("fire") == -31.0
    assert atmosphere_fx.get_ambience_profile_db("crowd") == -34.0
    assert micro_sfx.MICRO_SFX_DEFAULT_DB == -26.0

    # 3C: >= 20.0s ear-rest cooldown between different-profile blocks + <= 40% coverage cap
    dummy_lib = {
        "fire": Path("/tmp/dummy_fire.wav"),
        "crowd": Path("/tmp/dummy_crowd.wav"),
        "storm": Path("/tmp/dummy_storm.wav"),
        "wind": Path("/tmp/dummy_wind.wav"),
        "water": Path("/tmp/dummy_water.wav"),
    }
    scenes = [
        # Block 1: fire [0..12s]
        {"scene_num": 1, "global_start_sec": 0.0, "global_end_sec": 12.0, "profile": "fire"},
        # Too soon (gap = 2s < 20s): crowd [14..26s] -> MUST BE SUPPRESSED
        {"scene_num": 2, "global_start_sec": 14.0, "global_end_sec": 26.0, "profile": "crowd"},
        # Still inside cooldown (gap from 12s = 16s < 20s): storm [28..38s] -> MUST BE SUPPRESSED
        {"scene_num": 3, "global_start_sec": 28.0, "global_end_sec": 38.0, "profile": "storm"},
        # After 20s cooldown (gap = 34 - 12 = 22s >= 20s): crowd [34..46s] -> ALLOWED!
        {"scene_num": 4, "global_start_sec": 34.0, "global_end_sec": 46.0, "profile": "crowd"},
        # Unbroken same-profile continuation [46..54s] -> MERGES into Block 2!
        {"scene_num": 5, "global_start_sec": 46.0, "global_end_sec": 54.0, "profile": "crowd"},
        # Another scene after 22s cooldown [76..90s] -> allowed if within 40% coverage of 120s (12+20+14=46s <= 48s)
        {"scene_num": 6, "global_start_sec": 76.0, "global_end_sec": 90.0, "profile": "wind"},
        # Another scene after 20s [110..120s] -> would exceed 40% of 120s (remaining 2.0s < 2.5s) -> CAPPED!
        {"scene_num": 7, "global_start_sec": 110.0, "global_end_sec": 120.0, "profile": "water"},
    ]
    blocks = atmosphere_fx.plan_merged_ambience_blocks(
        scenes,
        dummy_lib,
        cooldown_sec=20.0,
        max_coverage_ratio=0.40,
        total_timeline_sec=120.0,
    )
    assert len(blocks) == 3, f"Expected 3 blocks honoring 20s cooldown & 40% cap, got {blocks}"
    assert blocks[0]["profile"] == "fire" and blocks[0]["volumeDb"] == -31.0
    assert blocks[1]["profile"] == "crowd" and blocks[1]["volumeDb"] == -34.0
    assert blocks[1]["globalEndSec"] == 54.0, "Unbroken same-profile crowd scenes should merge cleanly"
    assert blocks[2]["profile"] == "wind" and blocks[2]["volumeDb"] == -30.0

    for i in range(len(blocks) - 1):
        gap = blocks[i + 1]["globalStartSec"] - blocks[i]["globalEndSec"]
        assert gap >= 20.0 - 1e-6, f"Cooldown violated between block {i} and {i+1}: gap={gap:.2f}s < 20.0s"

    total_amb = sum(b["globalEndSec"] - b["globalStartSec"] for b in blocks)
    assert total_amb <= 120.0 * 0.40 + 1e-6, f"Ambience coverage exceeded 40%: {total_amb:.1f}s / 120s"

    print(
        f"   PASS: stone/ocak->none | night_torch->fire(-31dB) | crowd(-34dB) | micro_sfx(-26dB) | "
        f"blocks={len(blocks)} cooldown>=20s coverage={total_amb:.0f}/120s ({100.0 * total_amb / 120.0:.1f}%)"
    )


def test_4_step2_timeline_ai_image_replace_button() -> None:
    print("[TEST 4] Step2Timeline.tsx static verification for YZ Resim (ai_image) replace button...")
    tsx_path = REPO_ROOT / "belgeselci" / "src" / "components" / "Step2Timeline.tsx"
    assert tsx_path.is_file(), f"Missing {tsx_path}"
    src = tsx_path.read_text(encoding="utf-8")

    assert "const canOpenMediaPicker = isStockScene || mediaType === 'ai_image';" in src, (
        "Expected ai_image scenes to enable canOpenMediaPicker"
    )
    assert "{canOpenMediaPicker && (" in src, (
        "Expected replace button branch gated by canOpenMediaPicker (covering ai_image)"
    )
    assert "Adayları Gör / Değiştir" in src, "Expected 'Adayları Gör / Değiştir' button label"
    assert "canOpenMediaPicker && isPickerOpen" in src, (
        "Expected StockMediaPickerDrawer to mount for ai_image rows when opened"
    )
    assert "const timelinePayload = buildCurrentTimelinePayload(nextScenes);" in src and (
        "saveProjectTimeline(projectSlug, { timeline: timelinePayload })" in src
    ), "Expected atomic timeline.json persistence on candidate selection"
    print("   PASS: Step2Timeline.tsx ai_image replace picker + atomic timeline.json persistence verified.")


def main() -> int:
    ffmpeg_bin = shutil.which("ffmpeg")
    ffprobe_bin = shutil.which("ffprobe")
    if not ffmpeg_bin or not ffprobe_bin:
        print("FAIL: ffmpeg/ffprobe not found in PATH")
        return 1

    tmp_dir = Path(tempfile.mkdtemp(prefix="v44a_cinema_test_"))
    try:
        test_1_spoken_heading_chapter_alignment(tmp_dir, ffmpeg_bin)
        test_2_subpixel_camera_smoothness_and_quality(tmp_dir, ffmpeg_bin, ffprobe_bin)
        test_3_strict_ambience_cooldown_and_subtle_db()
        test_4_step2_timeline_ai_image_replace_button()
        print("\nALL v4.4-A CINEMA FORENSIC TESTS PASSED!")
        return 0
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
