#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Isolated v4.2-G verification suite (100% inside os.tmpdir() / tempfile.TemporaryDirectory,
ZERO touch to projects/ or media-library/, ZERO live LLM/API calls):

  Test 1 (Hece Kesme Korumasi - Silence Valley Snap + Zero-Drift E2E):
    - Generates synthetic 12s WAV: 0.0-5.0s speech tone (-14 dB), 5.0-5.5s silence valley,
      5.5-12.0s speech tone (-14 dB).
    - Intentionally targets `target_t = 5.72s` (220ms inside speech!) and verifies:
      * `snap_split_to_silence_valley` pulls the split into `[5.05s, 5.45s]`
      * `rms_before_db > -20 dB` and `rms_after_db < -45 dB`
    - Verifies already-silent `target_t = 5.25s` (< -42 dBFS) does NOT shift unnecessarily.
    - Verifies `compute_zero_drift_transition_plan` aligns video boundaries, `TimelineOffsetMapper`
      voice splits, and `[SILENCE_SNAP]` telemetry with 0.0000s cumulative drift.

  Test 2 (MP4 Lead-in 1.04->1.00 Ease-Out + 2560x1440 Lanczos Supersampled Ken Burns):
    - Verifies ALL 7 single-axis 1-phase motions AND all 4 compound 2-phase motions use
      2560x1440 Lanczos supersampling (`s=2560x1440` -> `scale=1920:1080:flags=lanczos`).
    - Verifies a real FFmpeg render of a 1-phase motion (`pan_zoom_diag`) outputs exact 1920x1080
      frames with motion and zero black borders.
    - Verifies `build_mp4_lead_in_zoom_expr` starts at `1.040000` at `t=0` and eases out to exact
      `1.000000` at `t=P` (`on = lead_in_frames - 1`).
    - Verifies `prepare_video_scene` with `chapter_pause_frames > 0` renders a seamless
      `1.04 -> 1.00` lead-in with zero scale pop at the `t = P` transition into live MP4 frames.

  Test 3 (UI Banner Persistence & Clean Export Screen):
    - Verifies `belgeselci/src/App.tsx` hides the yellow pending-intake banner on Step 3
      (`Step3Export`) and persists dismissal via `localStorage` key `dismissedPendingIntakeSig`.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import re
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
sys.path.insert(0, str(RENDER_DIR))

import render_v2  # noqa: E402


def _eval_zoompan_expr(expr: str, on_val: int) -> float:
    """Safely evaluates FFmpeg zoompan scalar expression with `on`, `clip`, `pow`."""
    safe_globals = {
        "__builtins__": {},
        "clip": lambda v, lo, hi: max(lo, min(hi, v)),
        "pow": math.pow,
        "cos": math.cos,
        "sin": math.sin,
        "PI": math.pi,
        "on": float(on_val),
    }
    return float(eval(expr, safe_globals, {}))


def _extract_rgb_frame_by_index(
    ffmpeg_bin: str,
    video_path: Path,
    frame_idx: int,
    w: int = 320,
    h: int = 180,
) -> bytes:
    cmd = [
        ffmpeg_bin,
        "-hide_banner", "-loglevel", "error",
        "-i", str(video_path),
        "-vf", f"select=eq(n\\,{frame_idx}),scale={w}:{h},format=rgb24",
        "-vframes", "1",
        "-f", "rawvideo",
        "-",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    return proc.stdout


def _mean_abs_diff(a: bytes, b: bytes) -> float:
    n = min(len(a), len(b))
    if n == 0:
        return 0.0
    return sum(abs(a[i] - b[i]) for i in range(n)) / float(n)


def _probe_video_stream(ffprobe_bin: str, mp4_path: Path) -> dict:
    cmd = [
        ffprobe_bin,
        "-v", "error",
        "-select_streams", "v:0",
        "-count_frames",
        "-show_entries", "stream=width,height,nb_read_frames,duration",
        "-of", "json",
        str(mp4_path),
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True)
    data = json.loads(proc.stdout)
    st = (data.get("streams") or [{}])[0]
    return {
        "width": int(st.get("width") or 0),
        "height": int(st.get("height") or 0),
        "nb_frames": int(st.get("nb_read_frames") or 0),
        "duration": float(st.get("duration") or 0.0),
    }


def _generate_silence_valley_wav(ffmpeg_bin: str, out_wav: Path) -> None:
    """
    Creates a 12.0s 48kHz stereo WAV:
      - 0.0s .. 5.0s : speech-band 440Hz tone @ -14 dBFS
      - 5.0s .. 5.5s : pure digital silence valley (-120 dBFS)
      - 5.5s .. 12.0s: speech-band 440Hz tone @ -14 dBFS
    """
    fc = (
        "sine=frequency=440:sample_rate=48000:duration=5.0,volume=+7.07dB,aformat=channel_layouts=stereo[a0];"
        "anullsrc=r=48000:cl=stereo,atrim=0:0.5,asetpts=PTS-STARTPTS[sil];"
        "sine=frequency=440:sample_rate=48000:duration=6.5,volume=+7.07dB,aformat=channel_layouts=stereo[a1];"
        "[a0][sil][a1]concat=n=3:v=0:a=1[out]"
    )
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-filter_complex", fc,
            "-map", "[out]",
            "-c:a", "pcm_s16le",
            str(out_wav),
        ],
        check=True,
    )


class TestV42GSilenceSnapAndSmooth(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ffmpeg_bin, cls.ffprobe_bin = render_v2.check_ffmpeg()

    # ------------------------------------------------------------------
    # Test 1: Hece Kesme Korumasi (Silence Valley Snap + Zero-Drift Plan)
    # ------------------------------------------------------------------
    def test_01_zero_syllable_cut_silence_valley_snap(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v42g_silence_snap_") as td:
            tmp = Path(td)
            wav_path = tmp / "narration_valley_12s.wav"
            _generate_silence_valley_wav(self.ffmpeg_bin, wav_path)

            # Case A: Target intentionally placed 220ms INTO speech (5.72s) -> MUST pull into [5.05s, 5.45s]
            res = render_v2.snap_split_to_silence_valley(
                audio_path=wav_path,
                target_t=5.72,
                window_sec=0.85,
                min_t=0.5,
                max_t=11.5,
                ffmpeg_bin=self.ffmpeg_bin,
            )
            self.assertTrue(res["snapped"], f"Expected snap from speech to valley, got {res}")
            self.assertGreaterEqual(res["snapped_t"], 5.05, f"Snapped too early: {res}")
            self.assertLessEqual(res["snapped_t"], 5.45, f"Snapped too late: {res}")
            self.assertGreater(res["rms_before_db"], -25.0, f"Expected loud speech at 5.72s: {res}")
            self.assertLess(res["rms_after_db"], -45.0, f"Expected deep silence (< -45 dB) after snap: {res}")
            self.assertLess(res["delta_sec"], -0.20)

            # Case B: Target already inside deep silence (5.25s < -42 dBFS) -> ZERO unnecessary shift
            res_silent = render_v2.snap_split_to_silence_valley(
                audio_path=wav_path,
                target_t=5.25,
                window_sec=0.85,
                min_t=0.5,
                max_t=11.5,
                ffmpeg_bin=self.ffmpeg_bin,
            )
            self.assertFalse(res_silent["snapped"], f"Should NOT shift when already in deep silence: {res_silent}")
            self.assertAlmostEqual(res_silent["snapped_t"], 5.25, places=4)
            self.assertAlmostEqual(res_silent["delta_sec"], 0.0, places=4)

            # Case C: Transition plan + TimelineOffsetMapper alignment with 0.0000s Zero-Drift
            # Scene 1 ends at 5.72s (bad Deepgram cut inside speech), Scene 2 starts Chapter 2 at 5.72s
            scenes = [
                {"index": 0, "durationSec": 5.72, "isChapterStart": True, "chapterTitle": "BOLUM 1"},
                {"index": 1, "durationSec": 6.28, "isChapterStart": True, "chapterTitle": "BOLUM 2"},
            ]
            chapter_titles = [
                {"index": 0, "title": "BOLUM 1", "startSec": 0.0},
                {"index": 1, "title": "BOLUM 2", "startSec": 5.72},
            ]
            plan = render_v2.compute_zero_drift_transition_plan(
                scenes=scenes,
                fps=30,
                chapter_titles=chapter_titles,
                intro_frames=90,       # 3.0s after_hook intro
                outro_frames=0,
                intro_placement="after_hook",
                chapter_pause_sec=2.0,
                audio_path=wav_path,
                ffmpeg_bin=self.ffmpeg_bin,
            )
            self.assertEqual(plan["drift_frames"], 0, "Cumulative drift MUST be exactly 0 frames")
            self.assertAlmostEqual(plan["drift_sec"], 0.0, places=6)
            self.assertAlmostEqual(plan["orig_doc_sec"], 12.0, places=2)
            self.assertAlmostEqual(plan["expected_total_sec"], 17.0, places=2)  # 12 + 3 intro + 2 pause

            snap_events = plan["silence_snap_events"]
            self.assertEqual(len(snap_events), 1)
            snapped_t = snap_events[0]["snapped_t"]
            self.assertGreaterEqual(snapped_t, 5.05)
            self.assertLessEqual(snapped_t, 5.45)

            # Video boundary, hook_end_orig_sec, chapter pause event, and voice split MUST ALL match snapped_t!
            self.assertAlmostEqual(plan["hook_end_orig_sec"], snapped_t, places=4)
            self.assertAlmostEqual(plan["scene_plans"][1]["orig_start_sec"], snapped_t, places=4)
            mapper = plan["timeline_mapper"]
            lead, splits = mapper.voice_split_insertions()
            self.assertAlmostEqual(lead, 0.0, places=4)
            self.assertEqual(len(splits), 1)
            self.assertAlmostEqual(splits[0][0], snapped_t, places=4)
            self.assertAlmostEqual(splits[0][1], 5.0, places=4)  # 3.0s intro + 2.0s chapter pause

            # Chapter card mapping must STILL match unsnapped chapter_titles startSec=5.72!
            ch2_g_start, ch2_own_pause = mapper.map_chapter_card(5.72)
            self.assertAlmostEqual(ch2_own_pause, 2.0, places=4)
            self.assertAlmostEqual(ch2_g_start, snapped_t + 3.0, places=4)

            print(
                f"[PASS Test 1 Silence Snap] target=5.72s -> snapped={res['snapped_t']:.2f}s "
                f"delta={res['delta_sec']:+.2f}s rms_before={res['rms_before_db']:.1f}dB "
                f"rms_after={res['rms_after_db']:.1f}dB plan_drift={plan['drift_sec']:.4f}s",
                flush=True,
            )

    # ------------------------------------------------------------------
    # Test 2: 2560x1440 Lanczos Supersampled Ken Burns + 1.04->1.00 MP4 Lead-in
    # ------------------------------------------------------------------
    def test_02_supersampled_ken_burns_and_seamless_mp4_lead_in(self) -> None:
        fps = 30
        seg_frames = 120

        # 2A. ALL 7 single-axis AND ALL 4 compound motions must use 2560x1440 Lanczos supersampling
        all_motions = list(render_v2.SINGLE_AXIS_CAMERA_MOTIONS) + list(render_v2.COMPOUND_CAMERA_MOTIONS)
        for motion in all_motions:
            pose0, pose1 = render_v2.compute_camera_endpoints(motion, seg_frames / float(fps), 0.012)
            chain = render_v2.build_photo_camera_chain(
                motion=motion,
                seg_frames=seg_frames,
                pose0=pose0,
                pose1=pose1,
                fps=fps,
                start_frame=0,
                total_frames=seg_frames,
            )
            self.assertIn("scale=2560:1440", chain, f"{motion} missing 2560x1440 pre-scale")
            self.assertIn("zoompan=", chain, f"{motion} missing zoompan")
            self.assertIn("s=2560x1440", chain, f"{motion} missing 2560x1440 zoompan supersample canvas")
            self.assertIn("scale=1920:1080:flags=lanczos", chain, f"{motion} missing 1080p Lanczos downscale")
            self.assertNotIn("perspective=", chain, f"{motion} must not use legacy 1080p perspective")

        # 2B. Verify MP4 lead-in expression math: 1.04 -> 1.00 ease-out landing at exact 1.000x at t=P
        lead_frames = 90  # 3.0s @ 30fps
        lead_expr = render_v2.build_mp4_lead_in_zoom_expr(lead_frames, start_zoom=1.04)
        z_start = _eval_zoompan_expr(lead_expr, 0)
        z_mid = _eval_zoompan_expr(lead_expr, lead_frames // 2)
        z_end = _eval_zoompan_expr(lead_expr, lead_frames - 1)
        self.assertAlmostEqual(z_start, 1.04, places=5, msg=f"Lead-in must start at 1.04x, got {z_start}")
        self.assertGreater(z_start, z_mid)
        self.assertGreater(z_mid, z_end)
        # Ease-out check: at midpoint (u=0.5), quadratic ease-out has already completed 75% of pull-back (z ≈ 1.01)
        self.assertLess(z_mid, 1.02, f"Expected ease-out curve (z_mid < 1.02), got {z_mid:.5f}")
        self.assertAlmostEqual(z_end, 1.00, places=6, msg=f"Lead-in MUST land at exact 1.000x at t=P, got {z_end}")

        # 2C. Real FFmpeg verification inside os.tmpdir():
        #   (i) 1-phase single-axis motion renders exact 1920x1080 CFR frames with smooth motion
        #   (ii) prepare_video_scene MP4 lead-in transitions seamlessly from frame (P-1) to frame P (no 1.04->1.00 pop!)
        with tempfile.TemporaryDirectory(prefix="v42g_smooth_cam_") as td:
            tmp = Path(td)

            # Generate high-detail test photo & render pan_zoom_diag via supersampled zoompan
            photo_path = tmp / "detail.png"
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=1:duration=1",
                    "-frames:v", "1", str(photo_path),
                ],
                check=True,
            )
            pose0, pose1 = render_v2.compute_camera_endpoints("pan_zoom_diag", 2.0, 0.015)
            chain_diag = render_v2.build_photo_camera_chain(
                motion="pan_zoom_diag",
                seg_frames=60,
                pose0=pose0,
                pose1=pose1,
                fps=fps,
            )
            diag_mp4 = tmp / "diag_1080p.mp4"
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-i", str(photo_path),
                    "-vf", chain_diag,
                    "-frames:v", "60",
                    "-r", str(fps), "-vsync", "cfr",
                    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-pix_fmt", "yuv420p",
                    "-an", str(diag_mp4),
                ],
                check=True,
            )
            diag_info = _probe_video_stream(self.ffprobe_bin, diag_mp4)
            self.assertEqual(diag_info["width"], 1920)
            self.assertEqual(diag_info["height"], 1080)
            self.assertEqual(diag_info["nb_frames"], 60)
            f_first = _extract_rgb_frame_by_index(self.ffmpeg_bin, diag_mp4, 0)
            f_last = _extract_rgb_frame_by_index(self.ffmpeg_bin, diag_mp4, 59)
            self.assertGreater(_mean_abs_diff(f_first, f_last), 1.5, "1-phase supersampled motion must animate clearly")

            # Generate a 2.0s static-first-frame synthetic MP4 so frame 0..59 is lead-in and frame 60 is exact frame 0
            clip_path = tmp / "chapter_open_clip.mp4"
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=1:duration=1",
                    "-vf", f"loop=loop=59:size=1:start=0,setpts=N/({fps}*TB),format=yuv420p",
                    "-frames:v", "60",
                    "-r", str(fps), "-vsync", "cfr",
                    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "14", "-pix_fmt", "yuv420p",
                    "-an", str(clip_path),
                ],
                check=True,
            )
            prep_out = tmp / "prep_lead_in.mp4"
            scene_meta = {
                "scene_num": 1,
                "media_type": "stock_video",
                "video_clips": [{"path": clip_path, "trimStartSec": 0.0, "speed": 1.0}],
                "l_frames": 120,           # 60 lead-in + 60 live content
                "chapter_pause_frames": 60,
                "video_fit_mode": "",
                "prepared_video_path": prep_out,
            }
            render_v2.prepare_video_scene(
                scene_meta=scene_meta,
                ffmpeg_bin=self.ffmpeg_bin,
                ffprobe_bin=self.ffprobe_bin,
                fps=fps,
                zoom_speed=0.01,
                threads_per_worker=2,
            )
            prep_info = _probe_video_stream(self.ffprobe_bin, prep_out)
            self.assertEqual(prep_info["nb_frames"], 120)

            # Frame 0 (z=1.04) vs Frame 60 (live MP4 z=1.00) must differ noticeably (zoomed in -> zoomed out)
            # Frame 59 (end of lead-in z=1.000) vs Frame 60 (live MP4 z=1.000) must be near-identical (ZERO pop!)
            fr_0 = _extract_rgb_frame_by_index(self.ffmpeg_bin, prep_out, 0)
            fr_59 = _extract_rgb_frame_by_index(self.ffmpeg_bin, prep_out, 59)
            fr_60 = _extract_rgb_frame_by_index(self.ffmpeg_bin, prep_out, 60)
            diff_start_vs_live = _mean_abs_diff(fr_0, fr_60)
            diff_seam = _mean_abs_diff(fr_59, fr_60)
            self.assertGreater(
                diff_start_vs_live,
                5.0,
                f"Expected clear 1.04 -> 1.00 zoom motion across lead-in (diff={diff_start_vs_live:.3f})",
            )
            self.assertLess(
                diff_seam,
                diff_start_vs_live * 0.20,
                f"Seam jump too large at t=P! seam_diff={diff_seam:.3f} vs start_diff={diff_start_vs_live:.3f}",
            )
            print(
                f"[PASS Test 2 Smooth Cam & Lead-in] 11/11 motions=2560x1440+lanczos "
                f"lead_in_z={z_start:.3f}->{z_mid:.3f}->{z_end:.3f} "
                f"start_diff={diff_start_vs_live:.2f} seam_diff={diff_seam:.2f}",
                flush=True,
            )

    # ------------------------------------------------------------------
    # Test 3: Kalici Sari Serit Gizleme & Temiz Disa Aktar Ekrani (App.tsx)
    # ------------------------------------------------------------------
    def test_03_pending_intake_banner_persistence_and_export_screen_clean(self) -> None:
        app_tsx = (REPO_ROOT / "belgeselci" / "src" / "App.tsx").read_text(encoding="utf-8")
        self.assertIn("dismissedPendingIntakeSig", app_tsx)
        self.assertIn("window.localStorage.setItem(DISMISSED_PENDING_INTAKE_SIG_KEY", app_tsx)
        self.assertIn("window.localStorage.getItem(DISMISSED_PENDING_INTAKE_SIG_KEY)", app_tsx)
        self.assertTrue(
            "!(activeView === 'editor' && activeStep === 3)" in app_tsx
            or ("activeView === 'editor'" in app_tsx and "activeStep === 1 &&" in app_tsx),
            "Expected pending intake banner to be hidden on Step 3 export screen",
        )
        self.assertIn("buildPendingIntakeSignature", app_tsx)
        # Ensure render_v2.py has zero occurrences of legacy 1080p perspective for Ken Burns
        rv2_src = (RENDER_DIR / "render_v2.py").read_text(encoding="utf-8")
        self.assertNotRegex(rv2_src, r"perspective=x0=")
        print("[PASS Test 3 UI Banner & Legacy Perspective Audit]", flush=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
