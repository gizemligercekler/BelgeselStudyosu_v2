#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Isolated verification & scientific FFmpeg loudness tests for v3.9-B Broadcast Audio Engineer:
  1. Unit tests:
     - measure_audio_loudness JSON parsing & silent (-inf) safe fallback
     - analyze_narration_health proactive clipping (> -0.2 dBTP) & quiet (< -32 LUFS) warnings
     - Automatic BGM normalization equality (-8 LUFS loud vs -26 LUFS quiet -> both -15.5 LUFS)
     - Backward-compatible user music volume offset / breathing floor calculation
  2. Real FFmpeg end-to-end Broadcast Audio Smoke Test (100% isolated in %TEMP%):
     - 2s Intro + 12s intermittent speech (0-3s speech, 3-6s pause, 6-9s speech, 9-12s pause) + 3s Outro
     - Rich-spectrum synthetic BGM + test SFX + real MP4 mux
     - Verification 1: Duration / zero-drift (<= 0.10s)
     - Verification 2: YouTube Broadcast Master (-14.0 +/- 1.2 LUFS, True Peak <= -0.8 dBTP)
     - Verification 3: Breathing Sidechain Ducking proof (speech BGM >= 5 dB below pause BGM & clearly below intro)
     - Verification 4: Vocal EQ Pocket proof (1800 Hz attenuated ~3-5 dB during narration, untouched outside)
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


def _measure_segment_mean_db(ffmpeg_bin: str, audio_path: Path, start_sec: float, end_sec: float) -> float:
    """Measures mean volume (dB) of a time slice [start_sec, end_sec] using FFmpeg volumedetect."""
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
        raise AssertionError(f"volumedetect mean_volume not found for {audio_path} [{start_sec}, {end_sec}]:\n{combined[-400:]}")
    return float(m.group(1))


class TestBroadcastAudioV39B(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ffmpeg_bin = shutil.which("ffmpeg")
        cls.ffprobe_bin = shutil.which("ffprobe")
        if not cls.ffmpeg_bin or not cls.ffprobe_bin:
            raise RuntimeError("FFmpeg / FFprobe required to run v3.9-B broadcast audio tests.")

    def test_parse_loudnorm_json_valid_and_silent_fallback(self) -> None:
        sample_stderr = (
            "[Parsed_loudnorm_0 @ 000001]\n"
            "{\n"
            '  "input_i" : "-18.42",\n'
            '  "input_tp" : "-1.85",\n'
            '  "input_lra" : "6.20",\n'
            '  "input_thresh" : "-28.70",\n'
            '  "output_i" : "-14.01",\n'
            '  "output_tp" : "-1.02",\n'
            '  "output_lra" : "6.10",\n'
            '  "output_thresh" : "-24.20",\n'
            '  "normalization_type" : "linear",\n'
            '  "target_offset" : "0.01"\n'
            "}\n"
        )
        parsed = render_v2.parse_loudnorm_json(sample_stderr)
        self.assertTrue(parsed["valid"])
        self.assertAlmostEqual(parsed["input_i"], -18.42, places=2)
        self.assertAlmostEqual(parsed["input_tp"], -1.85, places=2)
        self.assertAlmostEqual(parsed["input_lra"], 6.20, places=2)
        self.assertAlmostEqual(parsed["input_thresh"], -28.70, places=2)
        self.assertEqual(parsed["normalization_type"], "linear")

        # Real FFmpeg measurement on a completely silent WAV in %TEMP% must safely return valid=False
        with tempfile.TemporaryDirectory(prefix="v39b_silent_") as td:
            silent_wav = Path(td) / "silent.wav"
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=2.0",
                    "-c:a", "pcm_s16le", str(silent_wav),
                ],
                check=True,
            )
            res = render_v2.measure_audio_loudness(self.ffmpeg_bin, silent_wav)
            self.assertFalse(res["valid"])
            self.assertIsNone(res["input_i"])
            self.assertEqual(render_v2.compute_safe_gain_db(res["input_i"], -15.5, -12.0, 14.0), 0.0)

    def test_analyze_narration_health_warnings(self) -> None:
        # Clipping input (TP > -0.2 dBTP)
        clip_warnings = render_v2.analyze_narration_health(
            {"valid": True, "input_i": -15.0, "input_tp": 0.15},
            emit_print=False,
        )
        self.assertEqual(len(clip_warnings), 1)
        self.assertIn("[AUDIO-WARN]", clip_warnings[0])
        self.assertIn("clipping", clip_warnings[0].lower())

        # Excessively quiet input (I < -32.0 LUFS)
        quiet_warnings = render_v2.analyze_narration_health(
            {"valid": True, "input_i": -36.5, "input_tp": -18.0},
            emit_print=False,
        )
        self.assertEqual(len(quiet_warnings), 1)
        self.assertIn("[AUDIO-WARN]", quiet_warnings[0])
        self.assertIn("aşırı düşük", quiet_warnings[0].lower())

        # Healthy narration -> no warnings
        ok_warnings = render_v2.analyze_narration_health(
            {"valid": True, "input_i": -18.2, "input_tp": -2.4},
            emit_print=False,
        )
        self.assertEqual(ok_warnings, [])

        # Backward-compatible breathing floor offset mapping (v4.0-A default: -16.0 dB)
        self.assertAlmostEqual(render_v2.compute_bgm_breathing_floor_db(-24.0), -16.0, places=2)
        self.assertAlmostEqual(render_v2.compute_bgm_breathing_floor_db(-20.0), -12.0, places=2)
        self.assertAlmostEqual(render_v2.compute_bgm_breathing_floor_db(-28.0), -20.0, places=2)
        self.assertAlmostEqual(render_v2.compute_bgm_breathing_floor_db(-24.0, user_offset_db=2.5), -13.5, places=2)

    def test_bgm_auto_normalization_loud_vs_quiet_tracks(self) -> None:
        """Two synthetic BGM tracks (-8 LUFS loud & -26 LUFS quiet) normalize to identical -15.5 LUFS."""
        with tempfile.TemporaryDirectory(prefix="v39b_bgm_norm_") as td:
            tmp = Path(td)
            raw_pink = tmp / "raw_pink.wav"
            loud_bgm = tmp / "loud_bgm.wav"
            quiet_bgm = tmp / "quiet_bgm.wav"

            # Generate 5s rich pink noise base
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "anoisesrc=c=pink:r=48000:a=0.5:d=5.0",
                    "-af", "pan=stereo|c0=c0|c1=c0",
                    "-c:a", "pcm_f32le", str(raw_pink),
                ],
                check=True,
            )
            base_i = render_v2.measure_audio_loudness(self.ffmpeg_bin, raw_pink)["input_i"]
            self.assertIsNotNone(base_i)

            # Create -8.0 LUFS loud BGM and -26.0 LUFS quiet BGM
            for target_src, out_p in ((-8.0, loud_bgm), (-26.0, quiet_bgm)):
                delta = target_src - float(base_i)
                subprocess.run(
                    [
                        self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                        "-i", str(raw_pink),
                        "-af", f"volume={delta:.3f}dB",
                        "-c:a", "pcm_f32le", str(out_p),
                    ],
                    check=True,
                )

            m_loud = render_v2.measure_audio_loudness(self.ffmpeg_bin, loud_bgm)
            m_quiet = render_v2.measure_audio_loudness(self.ffmpeg_bin, quiet_bgm)
            self.assertAlmostEqual(m_loud["input_i"], -8.0, delta=0.8)
            self.assertAlmostEqual(m_quiet["input_i"], -26.0, delta=0.8)

            # Apply render_v2 auto-normalization gains to -15.5 LUFS
            norm_results: list[float] = []
            for label, src_p, src_m in (("loud", loud_bgm, m_loud), ("quiet", quiet_bgm, m_quiet)):
                gain_db = render_v2.compute_safe_gain_db(
                    src_m["input_i"],
                    render_v2.BGM_TARGET_LUFS,
                    render_v2.BGM_GAIN_MIN_DB,
                    render_v2.BGM_GAIN_MAX_DB,
                )
                norm_p = tmp / f"norm_{label}.wav"
                subprocess.run(
                    [
                        self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                        "-i", str(src_p),
                        "-af", f"volume={gain_db:.3f}dB",
                        "-c:a", "pcm_f32le", str(norm_p),
                    ],
                    check=True,
                )
                m_norm = render_v2.measure_audio_loudness(self.ffmpeg_bin, norm_p)
                self.assertTrue(m_norm["valid"])
                self.assertAlmostEqual(m_norm["input_i"], render_v2.BGM_TARGET_LUFS, delta=0.5)
                norm_results.append(float(m_norm["input_i"]))

            self.assertLessEqual(abs(norm_results[0] - norm_results[1]), 0.4)
            print(
                f"\n[TEST-BGM-NORM] LoudOrig={m_loud['input_i']:.2f} LUFS -> {norm_results[0]:.2f} LUFS | "
                f"QuietOrig={m_quiet['input_i']:.2f} LUFS -> {norm_results[1]:.2f} LUFS",
                flush=True,
            )

    def test_vocal_eq_pocket_attenuates_1800hz(self) -> None:
        """Verifies the 800Hz-3.2kHz vocal clarity EQ pocket attenuates 1800 Hz by ~3-5 dB during narration."""
        with tempfile.TemporaryDirectory(prefix="v39b_eq_") as td:
            tmp = Path(td)
            eq_wav = tmp / "eq_1800hz.wav"
            # 10s 1800 Hz sine with EQ enabled during [2.0, 8.0]
            eq_filter = (
                f"equalizer=f={render_v2.BGM_VOCAL_EQ_FREQ_HZ}:"
                f"width_type=q:width={render_v2.BGM_VOCAL_EQ_Q:.2f}:"
                f"g={render_v2.BGM_VOCAL_EQ_GAIN_DB:.1f}:enable='between(t,2.0,8.0)'"
            )
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "sine=f=1800:r=48000:d=10.0",
                    "-af", f"pan=stereo|c0=c0|c1=c0,{eq_filter}",
                    "-c:a", "pcm_s24le", str(eq_wav),
                ],
                check=True,
            )
            outside_db = _measure_segment_mean_db(self.ffmpeg_bin, eq_wav, 0.2, 1.8)
            inside_db = _measure_segment_mean_db(self.ffmpeg_bin, eq_wav, 2.5, 7.5)
            drop_db = outside_db - inside_db
            print(
                f"\n[TEST-VOCAL-EQ] 1800Hz Outside={outside_db:.2f} dB | Inside={inside_db:.2f} dB | Drop={drop_db:.2f} dB",
                flush=True,
            )
            self.assertGreaterEqual(drop_db, 3.0)
            self.assertLessEqual(drop_db, 5.0)

    def test_end_to_end_broadcast_audio_smoke(self) -> None:
        """
        Full end-to-end FFmpeg smoke test in %TEMP%:
          - 2.0s Intro + 12.0s intermittent narration (0-3s speech, 3-6s pause, 6-9s speech, 9-12s pause) + 3.0s Outro (17.0s total)
          - Rich-spectrum synthetic BGM + 1 synthetic SFX
          - Verifies duration drift (<=0.10s), Final Master (-14.0 +/- 1.2 LUFS, TP <= -0.8 dBTP),
            and breathing sidechain ducking (speech BGM >= 5 dB quieter than pause BGM & clearly below intro).
        """
        with tempfile.TemporaryDirectory(prefix="v39b_e2e_") as td:
            tmp = Path(td)
            intro_sec = 2.0
            narr_sec = 12.0
            outro_sec = 3.0
            total_sec = intro_sec + narr_sec + outro_sec  # 17.0s

            voice_wav = tmp / "voice_intermittent.wav"
            bgm_wav = tmp / "bgm_rich.wav"
            sfx_wav = tmp / "sfx_bridge.wav"
            video_mp4 = tmp / "silent_17s.mp4"
            final_mp4 = tmp / "final_broadcast_smoke.mp4"
            music_bus_wav = tmp / "isolated_music_bus.wav"

            # 1) Synthetic intermittent voice (12.0s): speech in [0..3s] and [6..9s], silence in [3..6s] and [9..12s]
            # Combine speech-band fundamentals (220Hz + 440Hz + 880Hz) for realistic vocal energy
            voice_fc = (
                "sine=f=220:r=48000:d=12.0[v1];"
                "sine=f=440:r=48000:d=12.0[v2];"
                "sine=f=880:r=48000:d=12.0[v3];"
                "[v1][v2][v3]amix=inputs=3:normalize=0,"
                "pan=stereo|c0=c0|c1=c0,"
                "volume='if(between(t,0,3)+between(t,6,9),0.45,0)':eval=frame[vout]"
            )
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-filter_complex", voice_fc, "-map", "[vout]",
                    "-c:a", "pcm_s24le", str(voice_wav),
                ],
                check=True,
            )

            # 2) Rich-spectrum continuous BGM (20.0s, intentionally loud ~ -10 LUFS to test auto-norm!)
            bgm_fc = (
                "anoisesrc=c=pink:r=48000:a=0.45:d=20.0[n1];"
                "sine=f=130:r=48000:d=20.0,volume=1.2[b1];"
                "sine=f=1800:r=48000:d=20.0,volume=0.5[b2];"
                "[n1][b1][b2]amix=inputs=3:normalize=0,pan=stereo|c0=c0|c1=c0,volume=3dB[bout]"
            )
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-filter_complex", bgm_fc, "-map", "[bout]",
                    "-c:a", "pcm_s24le", str(bgm_wav),
                ],
                check=True,
            )

            # 3) Short test SFX (0.8s whoosh-like pink noise burst)
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "anoisesrc=c=pink:r=48000:a=0.35:d=0.8",
                    "-af", "pan=stereo|c0=c0|c1=c0,afade=t=in:st=0:d=0.1,afade=t=out:st=0.4:d=0.4",
                    "-c:a", "pcm_s24le", str(sfx_wav),
                ],
                check=True,
            )

            # 4) Synthetic 17.0s CFR video (fast low-cost 320x180 for quick isolated audio mux verification)
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", f"color=c=black:s=320x180:r=30:d={total_sec:.1f}",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-an", str(video_mp4),
                ],
                check=True,
            )

            # 5) Run full v3.9-B broadcast audio pipeline
            result = render_v2.run_broadcast_audio_pipeline(
                ffmpeg_bin=self.ffmpeg_bin,
                tmp_dir=tmp / "audio_work",
                audio_path=voice_wav,
                sfx_events=[],
                real_sfx_events=[
                    {
                        "path": sfx_wav,
                        "startSec": 5.8,
                        "durationSec": 0.8,
                        "probedDurationSec": 0.8,
                        "fadeInSec": 0.06,
                        "fadeOutSec": 0.30,
                        "effectiveDb": -18.0,
                    }
                ],
                total_video_sec=total_sec,
                intro_offset_sec=intro_sec,
                doc_end_sec=intro_sec + narr_sec,
                outro_sec=outro_sec,
                music_tracks=[{"path": bgm_wav, "durationSec": 20.0, "name": bgm_wav.name}],
                music_duck_db=-24.0,
                music_intro_full_db=-1.5,
                music_fade_down_sec=0.8,
                music_fade_up_sec=1.2,
                music_outro_fade_out_sec=2.5,
                emit_logs=False,
                music_bus_out_path=music_bus_wav,
            )

            # 6) Mux mastered audio with 17.0s video into final MP4
            mux_cmd = render_v2.build_final_video_audio_mux_command(
                ffmpeg_bin=self.ffmpeg_bin,
                concat_list_path=video_mp4,
                mastered_audio_path=result["mastered_wav"],
                final_output=final_mp4,
                is_concat_list=False,
            )
            render_v2.run_cmd(mux_cmd, "v3.9-B smoke mux")

            # Verification 1: Duration / Zero Drift (<= 0.10s)
            wav_dur = render_v2.probe_media_duration(self.ffprobe_bin, result["mastered_wav"])
            mp4_dur = render_v2.probe_media_duration(self.ffprobe_bin, final_mp4)
            drift_wav = abs(wav_dur - total_sec)
            drift_mp4 = abs(mp4_dur - total_sec)
            self.assertLessEqual(drift_wav, 0.10, f"Mastered WAV drift too high: {drift_wav:.4f}s")
            self.assertLessEqual(drift_mp4, 0.10, f"Final MP4 drift too high: {drift_mp4:.4f}s")

            # Verification 2: YouTube Broadcast Master (-14.0 +/- 1.2 LUFS, True Peak <= -0.8 dBTP)
            mp4_loud = render_v2.measure_audio_loudness(self.ffmpeg_bin, final_mp4)
            self.assertTrue(mp4_loud["valid"])
            final_lufs = float(mp4_loud["input_i"])
            final_tp = float(mp4_loud["input_tp"])
            self.assertGreaterEqual(final_lufs, -15.2, f"Final LUFS too quiet: {final_lufs:.2f}")
            self.assertLessEqual(final_lufs, -12.8, f"Final LUFS too loud: {final_lufs:.2f}")
            self.assertLessEqual(final_tp, -1.0, f"Final True Peak too hot: {final_tp:.2f} dBTP")

            report = render_v2.format_broadcast_master_report(
                voice_orig_lufs=result["mix_meta"]["voice_orig_lufs"],
                bgm_orig_lufs=result["mix_meta"]["bgm_orig_lufs"],
                final_lufs=final_lufs,
                final_tp=final_tp,
            )
            self.assertIn("Status=YouTube Broadcast OK", report)

            # Verification 3: Breathing Sidechain Ducking Proof on isolated BGM bus
            # Global timeline: Intro=[0..2s], Narration=[2..14s] where Speech1=[2..5s], Pause1=[5..8s]
            # Prompt slices relative to narration start: t=1.0..2.8s -> global [3.0..4.8s], t=4.2..5.8s -> global [6.2..7.8s]
            bgm_intro_db = _measure_segment_mean_db(self.ffmpeg_bin, music_bus_wav, 0.35, 1.10)
            bgm_speech_db = _measure_segment_mean_db(self.ffmpeg_bin, music_bus_wav, intro_sec + 1.0, intro_sec + 2.8)
            bgm_pause_db = _measure_segment_mean_db(self.ffmpeg_bin, music_bus_wav, intro_sec + 4.2, intro_sec + 5.8)
            speech_vs_pause_diff = bgm_pause_db - bgm_speech_db
            intro_vs_speech_diff = bgm_intro_db - bgm_speech_db

            print(
                f"\n[TEST-E2E-MASTER] {report}\n"
                f"[TEST-E2E-DRIFT]  Target={total_sec:.3f}s | WAV={wav_dur:.3f}s (drift={drift_wav:.4f}s) | "
                f"MP4={mp4_dur:.3f}s (drift={drift_mp4:.4f}s) | Mode={result['master_info']['mode']}\n"
                f"[TEST-E2E-DUCK]   BGM Intro={bgm_intro_db:.2f} dB | BGM Pause={bgm_pause_db:.2f} dB | "
                f"BGM Speech={bgm_speech_db:.2f} dB | Pause-Speech={speech_vs_pause_diff:.2f} dB | "
                f"Intro-Speech={intro_vs_speech_diff:.2f} dB",
                flush=True,
            )

            self.assertGreaterEqual(
                speech_vs_pause_diff,
                5.0,
                f"Sidechain ducking delta too small: pause({bgm_pause_db:.2f}) - speech({bgm_speech_db:.2f}) = {speech_vs_pause_diff:.2f} dB",
            )
            self.assertGreaterEqual(
                intro_vs_speech_diff,
                14.0,
                f"Speech BGM not clearly ducked below Intro: intro({bgm_intro_db:.2f}) - speech({bgm_speech_db:.2f}) = {intro_vs_speech_diff:.2f} dB",
            )

    def test_master_2pass_linear_loudnorm_mode(self) -> None:
        """Verifies true 2-pass FFmpeg `loudnorm=linear=true` activates cleanly on standard LRA audio."""
        with tempfile.TemporaryDirectory(prefix="v39b_linear2pass_") as td:
            tmp = Path(td)
            src_wav = tmp / "doc_mix_standard_lra.wav"
            out_wav = tmp / "doc_master_linear.wav"

            # 8s continuous pink noise + tone at ~ -19 LUFS (LRA ~ 0-3 LU <= 11 LU, TP << -1 dBTP)
            subprocess.run(
                [
                    self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "anoisesrc=c=pink:r=48000:a=0.18:d=8.0",
                    "-af", "pan=stereo|c0=c0|c1=c0",
                    "-c:a", "pcm_f32le", str(src_wav),
                ],
                check=True,
            )
            res = render_v2.master_audio_broadcast_2pass(
                ffmpeg_bin=self.ffmpeg_bin,
                input_wav=src_wav,
                output_wav=out_wav,
                exact_duration_sec=8.0,
            )
            final_i = float(res["final"]["input_i"])
            final_tp = float(res["final"]["input_tp"])
            out_dur = render_v2.probe_media_duration(self.ffprobe_bin, out_wav)
            print(
                f"\n[TEST-LINEAR-2PASS] Mode={res['mode']} | Orig={res['pass1']['input_i']:.2f} LUFS -> "
                f"Master={final_i:.2f} LUFS | TruePeak={final_tp:.2f} dBTP | Dur={out_dur:.4f}s",
                flush=True,
            )
            self.assertEqual(res["mode"], "linear_2pass")
            self.assertAlmostEqual(final_i, -14.0, delta=0.5)
            self.assertLessEqual(final_tp, -1.0)
            self.assertLessEqual(abs(out_dur - 8.0), 0.05)


if __name__ == "__main__":
    unittest.main(verbosity=2)
