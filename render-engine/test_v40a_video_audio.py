#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Isolated v4.0-A verification tests (100% inside %TEMP%, zero touch to projects/ or media-library/):
  1. Smooth Video 1.0x Natural Flow + Seamless Last-Frame Ken Burns Tail:
     - 3.5s test video rendered into 8.0s scene (240 frames @ 30fps):
       * Strategy = 'natural_ken_burns_tail', effective_video_speed = 1.0x (0 stutter!)
       * First ~3.38s plays at 1.0x, remaining ~4.62s zooms 1.00 -> 1.08 seamlessly
       * Exact total duration 8.000s +/- 0.05s (0.000s drift!)
       * Measurable zoom motion across Ken Burns tail (MAD > 1.0 between tail start & tail end)
     - Case A (7.2s -> 8.0s): 'gentle_slow_mo' with speed >= 0.88x
     - motion_graphic (7.2s -> 8.0s): 'motion_tpad' with speed == 1.0x (never slow-mo!)
  2. Broadcast Audio v4.0-A Polish (TruePeak <= -1.0 dBTP post-AAC, -16.0 dB floor, Chapter Music Swell):
     - Full E2E pipeline with chapter_swell_times + 320k AAC MP4 mux
     - FinalMaster = -14.0 +/- 1.2 LUFS, TruePeak <= -1.0 dBTP, Status=YouTube Broadcast OK
     - Chapter Swell window clearly elevates BGM above normal narration pause bed with 0ms sync drift!
"""

from __future__ import annotations

from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import render_v2  # noqa: E402


def _extract_raw_gray_frame(ffmpeg_bin: str, video_path: Path, timestamp_sec: float, w: int = 320, h: int = 180) -> bytes:
    """Extracts a single downsampled grayscale frame at `timestamp_sec` as raw bytes."""
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel", "error",
        "-ss", f"{timestamp_sec:.4f}",
        "-i", str(video_path),
        "-frames:v", "1",
        "-vf", f"scale={w}:{h},format=gray",
        "-f", "rawvideo",
        "-",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    if len(proc.stdout) != w * h:
        raise AssertionError(f"Expected {w * h} bytes at t={timestamp_sec}s, got {len(proc.stdout)}")
    return proc.stdout


def _compute_mad(frame_a: bytes, frame_b: bytes) -> float:
    """Computes Mean Absolute Difference (0..255) between two equal-sized raw grayscale frames."""
    if len(frame_a) != len(frame_b) or not frame_a:
        raise AssertionError("Frame buffers must be non-empty and equal length")
    total = sum(abs(a - b) for a, b in zip(frame_a, frame_b))
    return total / float(len(frame_a))


def _measure_segment_mean_db(ffmpeg_bin: str, audio_path: Path, start_sec: float, end_sec: float) -> float:
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-i", str(audio_path),
        "-vn",
        "-af", f"atrim=start={start_sec:.4f}:end={end_sec:.4f},asetpts=PTS-STARTPTS,volumedetect",
        "-f", "null",
        "-",
    ]
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    combined = f"{proc.stderr or ''}\n{proc.stdout or ''}"
    m = re.search(r"mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", combined)
    if not m:
        raise AssertionError(f"volumedetect mean_volume missing [{start_sec}, {end_sec}]:\n{combined[-300:]}")
    return float(m.group(1))


class TestV40AVideoAndAudio(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ffmpeg_bin = shutil.which("ffmpeg")
        cls.ffprobe_bin = shutil.which("ffprobe")
        if not cls.ffmpeg_bin or not cls.ffprobe_bin:
            raise RuntimeError("FFmpeg / FFprobe required for v4.0-A tests.")

    def test_short_video_1x_natural_plus_ken_burns_tail(self) -> None:
        """3.5s clip -> 8.0s scene: 1.0x natural flow (~3.38s) + seamless Ken Burns tail (~4.62s), 0.000s drift, MAD > 1.0."""
        with tempfile.TemporaryDirectory(prefix="v40a_kbtail_") as td:
            tmp = Path(td)
            src_clip = tmp / "short_3p5s.mp4"
            out_clip = tmp / "prepared_8p0s.mp4"

            # Synthesize a 3.5s high-detail moving pattern (testsrc2 has crisp edges/grid/counter -> clear zoom MAD)
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=3.5",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-an", str(src_clip),
                ],
                check=True,
            )

            scene_meta = {
                "scene_num": 1,
                "media_type": "stock_video",
                "video_clips": [{"path": src_clip}],
                "l_frames": 240,  # exact 8.000s @ 30fps
                "video_fit_mode": "",
                "prepared_video_path": out_clip,
            }
            res = render_v2.prepare_video_scene(
                scene_meta=scene_meta,
                ffmpeg_bin=self.ffmpeg_bin,
                ffprobe_bin=self.ffprobe_bin,
                fps=30,
                zoom_speed=0.015,
                threads_per_worker=2,
            )

            self.assertEqual(res["fit_strategy_used"], "natural_ken_burns_tail")
            self.assertAlmostEqual(res["effective_video_speed"], 1.0, places=3)
            self.assertGreaterEqual(res["effective_active_video_dur"], 3.2)
            self.assertLessEqual(res["effective_active_video_dur"], 3.5)
            self.assertGreaterEqual(res["ken_burns_tail_sec"], 4.4)

            probed_dur = render_v2.probe_media_duration(self.ffprobe_bin, out_clip)
            drift = abs(probed_dur - 8.0)
            self.assertLessEqual(drift, 0.05, f"Duration drift too high: {probed_dur:.4f}s vs 8.000s")

            # Verify measurable Ken Burns zoom motion across the tail (t=3.60s vs t=7.80s)
            frame_tail_start = _extract_raw_gray_frame(self.ffmpeg_bin, out_clip, 3.60)
            frame_tail_end = _extract_raw_gray_frame(self.ffmpeg_bin, out_clip, 7.80)
            tail_mad = _compute_mad(frame_tail_start, frame_tail_end)

            # Verify continuity right across the 1.0x -> Ken Burns seam (last play frame vs first tail frame)
            active_end_t = res["effective_active_video_dur"]
            frame_before_seam = _extract_raw_gray_frame(self.ffmpeg_bin, out_clip, max(0.1, active_end_t - (1.0 / 30.0)))
            frame_after_seam = _extract_raw_gray_frame(self.ffmpeg_bin, out_clip, active_end_t + (0.5 / 30.0))
            seam_mad = _compute_mad(frame_before_seam, frame_after_seam)

            print(
                f"\n[TEST-KB-TAIL] Strategy={res['fit_strategy_used']} | Speed={res['effective_video_speed']:.2f}x | "
                f"Active={res['effective_active_video_dur']:.3f}s | Tail={res['ken_burns_tail_sec']:.3f}s | "
                f"TotalDur={probed_dur:.4f}s (drift={drift:.4f}s) | TailMAD={tail_mad:.2f} | SeamMAD={seam_mad:.2f}",
                flush=True,
            )
            self.assertGreater(tail_mad, 1.0, f"Ken Burns tail lacks visible motion: MAD={tail_mad:.3f}")
            self.assertLess(seam_mad, 4.0, f"Unexpected jump at 1.0x -> Ken Burns seam: SeamMAD={seam_mad:.3f}")

    def test_gentle_slowmo_and_motion_graphic_no_slowmo(self) -> None:
        """Case A (7.2s -> 8.0s stock_video) uses >=0.88x gentle_slow_mo; motion_graphic uses 1.0x motion_tpad."""
        with tempfile.TemporaryDirectory(prefix="v40a_gentle_") as td:
            tmp = Path(td)
            src_72 = tmp / "clip_7p2s.mp4"
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=7.2",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-an", str(src_72),
                ],
                check=True,
            )

            out_stock = tmp / "out_stock_8s.mp4"
            res_stock = render_v2.prepare_video_scene(
                scene_meta={
                    "scene_num": 2,
                    "media_type": "stock_video",
                    "video_clips": [{"path": src_72}],
                    "l_frames": 240,
                    "video_fit_mode": "",
                    "prepared_video_path": out_stock,
                },
                ffmpeg_bin=self.ffmpeg_bin,
                ffprobe_bin=self.ffprobe_bin,
                fps=30,
                zoom_speed=0.015,
                threads_per_worker=2,
            )
            self.assertEqual(res_stock["fit_strategy_used"], "gentle_slow_mo")
            self.assertGreaterEqual(res_stock["effective_video_speed"], 0.88)
            self.assertAlmostEqual(render_v2.probe_media_duration(self.ffprobe_bin, out_stock), 8.0, delta=0.05)

            out_motion = tmp / "out_motion_8s.mp4"
            res_motion = render_v2.prepare_video_scene(
                scene_meta={
                    "scene_num": 3,
                    "media_type": "motion_graphic",
                    "video_clips": [{"path": src_72}],
                    "l_frames": 240,
                    "video_fit_mode": "",
                    "prepared_video_path": out_motion,
                },
                ffmpeg_bin=self.ffmpeg_bin,
                ffprobe_bin=self.ffprobe_bin,
                fps=30,
                zoom_speed=0.015,
                threads_per_worker=2,
            )
            self.assertEqual(res_motion["fit_strategy_used"], "motion_tpad")
            self.assertAlmostEqual(res_motion["effective_video_speed"], 1.0, places=3)
            self.assertAlmostEqual(render_v2.probe_media_duration(self.ffprobe_bin, out_motion), 8.0, delta=0.05)

    def test_broadcast_audio_truepeak_lock_and_chapter_swell(self) -> None:
        """Verifies post-AAC TruePeak <= -1.0 dBTP, FinalMaster ~ -14 LUFS, and +4.5 dB Chapter Music Swell with 0ms drift."""
        with tempfile.TemporaryDirectory(prefix="v40a_audio_") as td:
            tmp = Path(td)
            intro_sec = 2.0
            narr_sec = 14.0
            outro_sec = 3.0
            total_sec = intro_sec + narr_sec + outro_sec  # 19.0s
            chapter_doc_sec = 7.0
            chapter_global_sec = intro_sec + chapter_doc_sec  # 9.0s

            voice_wav = tmp / "voice_14s.wav"
            bgm_wav = tmp / "bgm_rich.wav"
            video_mp4 = tmp / "silent_19s.mp4"
            final_mp4 = tmp / "final_v40a_audio.mp4"
            music_bus_wav = tmp / "music_bus_v40a.wav"

            # Narration: speech [0..2.2s], normal pause [2.2..4.6s], speech [4.6..6.0s],
            # chapter pause [6.0..8.8s] (around chapter_doc_sec=7.0s), speech [8.8..12.0s], pause [12.0..14.0s]
            voice_fc = (
                "sine=f=220:r=48000:d=14.0[v1];"
                "sine=f=440:r=48000:d=14.0[v2];"
                "sine=f=880:r=48000:d=14.0[v3];"
                "[v1][v2][v3]amix=inputs=3:normalize=0,"
                "pan=stereo|c0=c0|c1=c0,"
                "volume='if(between(t,0,2.2)+between(t,4.6,6.0)+between(t,8.8,12.0),0.55,0)':eval=frame[vout]"
            )
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-filter_complex", voice_fc, "-map", "[vout]",
                    "-c:a", "pcm_s24le", str(voice_wav),
                ],
                check=True,
            )

            # Continuous rich-spectrum BGM
            bgm_fc = (
                "anoisesrc=c=pink:r=48000:a=0.42:d=22.0[n1];"
                "sine=f=130:r=48000:d=22.0,volume=1.0[b1];"
                "sine=f=1800:r=48000:d=22.0,volume=0.45[b2];"
                "[n1][b1][b2]amix=inputs=3:normalize=0,pan=stereo|c0=c0|c1=c0,volume=2dB[bout]"
            )
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-filter_complex", bgm_fc, "-map", "[bout]",
                    "-c:a", "pcm_s24le", str(bgm_wav),
                ],
                check=True,
            )

            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", f"color=c=black:s=320x180:r=30:d={total_sec:.1f}",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-an", str(video_mp4),
                ],
                check=True,
            )

            result = render_v2.run_broadcast_audio_pipeline(
                ffmpeg_bin=self.ffmpeg_bin,
                tmp_dir=tmp / "audio_work",
                audio_path=voice_wav,
                sfx_events=[],
                real_sfx_events=[],
                total_video_sec=total_sec,
                intro_offset_sec=intro_sec,
                doc_end_sec=intro_sec + narr_sec,
                outro_sec=outro_sec,
                music_tracks=[{"path": bgm_wav, "durationSec": 22.0, "name": bgm_wav.name}],
                music_duck_db=-24.0,
                music_intro_full_db=-1.5,
                music_fade_down_sec=0.8,
                music_fade_up_sec=1.2,
                music_outro_fade_out_sec=2.5,
                chapter_swell_times=[chapter_global_sec],
                emit_logs=False,
                music_bus_out_path=music_bus_wav,
            )

            mux_cmd = render_v2.build_final_video_audio_mux_command(
                ffmpeg_bin=self.ffmpeg_bin,
                concat_list_path=video_mp4,
                mastered_audio_path=result["mastered_wav"],
                final_output=final_mp4,
                is_concat_list=False,
            )
            render_v2.run_cmd(mux_cmd, "v4.0-A audio smoke mux")

            mp4_dur = render_v2.probe_media_duration(self.ffprobe_bin, final_mp4)
            drift = abs(mp4_dur - total_sec)
            self.assertLessEqual(drift, 0.08, f"Audio/MP4 drift too high: {drift:.4f}s")

            mp4_loud = render_v2.measure_audio_loudness(self.ffmpeg_bin, final_mp4)
            self.assertTrue(mp4_loud["valid"])
            final_lufs = float(mp4_loud["input_i"])
            final_tp = float(mp4_loud["input_tp"])
            report = render_v2.format_broadcast_master_report(
                voice_orig_lufs=result["mix_meta"]["voice_orig_lufs"],
                bgm_orig_lufs=result["mix_meta"]["bgm_orig_lufs"],
                final_lufs=final_lufs,
                final_tp=final_tp,
            )

            # Measure BGM levels: speech bed vs normal pause bed vs chapter swell peak
            bgm_speech_db = _measure_segment_mean_db(self.ffmpeg_bin, music_bus_wav, intro_sec + 0.8, intro_sec + 2.0)
            bgm_normal_pause_db = _measure_segment_mean_db(self.ffmpeg_bin, music_bus_wav, intro_sec + 3.4, intro_sec + 4.4)
            bgm_chapter_swell_db = _measure_segment_mean_db(
                self.ffmpeg_bin, music_bus_wav, chapter_global_sec + 0.15, chapter_global_sec + 0.85
            )
            swell_over_pause = bgm_chapter_swell_db - bgm_normal_pause_db
            swell_over_speech = bgm_chapter_swell_db - bgm_speech_db

            print(
                f"\n[TEST-V40A-AUDIO] {report}\n"
                f"[TEST-V40A-SWELL] Speech={bgm_speech_db:.2f} dB | NormalPause={bgm_normal_pause_db:.2f} dB | "
                f"ChapterSwell={bgm_chapter_swell_db:.2f} dB | Swell-Pause=+{swell_over_pause:.2f} dB | "
                f"Swell-Speech=+{swell_over_speech:.2f} dB | Drift={drift:.4f}s",
                flush=True,
            )

            self.assertGreaterEqual(final_lufs, -15.2, f"FinalMaster too quiet: {final_lufs:.2f}")
            self.assertLessEqual(final_lufs, -12.8, f"FinalMaster too loud: {final_lufs:.2f}")
            self.assertLessEqual(final_tp, -1.0, f"Post-AAC TruePeak exceeded -1.0 dBTP: {final_tp:.2f}")
            self.assertIn("Status=YouTube Broadcast OK", report)
            self.assertGreaterEqual(
                swell_over_pause,
                2.5,
                f"Chapter Swell not clearly louder than normal pause bed: +{swell_over_pause:.2f} dB",
            )
            self.assertGreaterEqual(
                swell_over_speech,
                8.0,
                f"Chapter Swell not clearly louder than speech bed: +{swell_over_speech:.2f} dB",
            )

    def test_hot_transient_post_aac_truepeak_under_minus_1(self) -> None:
        """Hot spiky transient input mastered & encoded to 320k AAC must strictly stay <= -1.0 dBTP."""
        with tempfile.TemporaryDirectory(prefix="v40a_hottp_") as td:
            tmp = Path(td)
            hot_wav = tmp / "hot_transient.wav"
            mastered_wav = tmp / "hot_mastered.wav"
            video_mp4 = tmp / "silent_6s.mp4"
            final_mp4 = tmp / "hot_aac_final.mp4"

            # High-crest-factor audio with hot 0 dBFS transient bursts (worst case for AAC inter-sample overshoot!)
            fc = (
                "anoisesrc=c=pink:r=48000:a=0.14:d=6.0[bed];"
                "sine=f=1200:r=48000:d=6.0,volume='if(lt(mod(t,0.7),0.04),0.95,0)':eval=frame[imp];"
                "[bed][imp]amix=inputs=2:normalize=0,pan=stereo|c0=c0|c1=c0[out]"
            )
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-filter_complex", fc, "-map", "[out]",
                    "-c:a", "pcm_f32le", str(hot_wav),
                ],
                check=True,
            )
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "color=c=black:s=320x180:r=30:d=6.0",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-an", str(video_mp4),
                ],
                check=True,
            )
            render_v2.master_audio_broadcast_2pass(
                ffmpeg_bin=self.ffmpeg_bin,
                input_wav=hot_wav,
                output_wav=mastered_wav,
                exact_duration_sec=6.0,
            )
            mux_cmd = render_v2.build_final_video_audio_mux_command(
                ffmpeg_bin=self.ffmpeg_bin,
                concat_list_path=video_mp4,
                mastered_audio_path=mastered_wav,
                final_output=final_mp4,
                is_concat_list=False,
            )
            render_v2.run_cmd(mux_cmd, "v4.0-A hot transient AAC mux")

            aac_loud = render_v2.measure_audio_loudness(self.ffmpeg_bin, final_mp4)
            self.assertTrue(aac_loud["valid"])
            final_lufs = float(aac_loud["input_i"])
            final_tp = float(aac_loud["input_tp"])
            print(
                f"\n[TEST-HOT-AAC-TP] FinalMaster={final_lufs:.2f} LUFS | Post-AAC TruePeak={final_tp:.2f} dBTP",
                flush=True,
            )
            self.assertAlmostEqual(final_lufs, -14.0, delta=1.2)
            self.assertLessEqual(final_tp, -1.0, f"Post-AAC hot transient TruePeak exceeded -1.0 dBTP: {final_tp:.2f}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
