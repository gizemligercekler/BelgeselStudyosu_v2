"""v4.0-D: Post-AAC True Peak guarantee (hot percussion + speech-like transients).

Master (2-pass loudnorm TP=-2.0 + alimiter -1.8 dB) -> mux to 320k AAC -> re-measure the *decoded MP4 audio*:
  FinalMaster = -14.0 +/- 1.0 LUFS and TruePeak <= -1.0 dBTP (Status=YouTube Broadcast OK).
Runs fully inside a temp dir.
"""
from __future__ import annotations

import math
import random
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import render_v2  # noqa: E402

SR = 48000


def _write_hot_transient_wav(path: Path, seconds: float = 20.0, seed: int = 40) -> None:
    rng = random.Random(seed)
    n = int(SR * seconds)
    buf = [0.0] * n
    # speech-like: pitch-wobbling harmonic stack with syllabic AM envelope
    for i in range(n):
        t = i / SR
        f0 = 120 + 25 * math.sin(2 * math.pi * 0.7 * t)
        env = max(0.0, math.sin(2 * math.pi * 3.2 * t)) ** 1.5
        s = sum(math.sin(2 * math.pi * f0 * k * t) / k for k in (1, 2, 3, 4, 5))
        buf[i] += 0.16 * env * s
    # hard percussion: clipped kicks + noise snares/hats with near full-scale transients
    step = int(SR * 0.46)
    for hit, start in enumerate(range(0, n - 4000, step)):
        if hit % 2 == 0:  # kick
            for j in range(3000):
                a = math.exp(-j / 550.0)
                v = math.sin(2 * math.pi * (95 - 55 * (j / 3000)) * (j / SR)) * 1.6 * a
                buf[start + j] += max(-1.0, min(1.0, v))
        else:  # snare burst
            for j in range(2400):
                buf[start + j] += (rng.uniform(-1, 1)) * 1.0 * math.exp(-j / 380.0)
    peak = max(1e-9, max(abs(x) for x in buf))
    scale = 0.995 / peak  # hot: ~ -0.04 dBFS sample peak
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        frames = bytearray()
        for x in buf:
            v = int(max(-32767, min(32767, x * scale * 32767)))
            frames += struct.pack("<hh", v, v)
        w.writeframes(bytes(frames))


class TestPostAacTruePeakV40D(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ffmpeg_bin = shutil.which("ffmpeg")
        cls.ffprobe_bin = shutil.which("ffprobe")
        if not cls.ffmpeg_bin or not cls.ffprobe_bin:
            raise RuntimeError("FFmpeg / FFprobe required.")

    def test_constants(self) -> None:
        self.assertEqual(render_v2.BROADCAST_LOUDNORM_TP, -2.0)
        self.assertEqual(render_v2.BROADCAST_FINAL_LIMITER_DB, -1.8)

    def test_hot_transient_post_aac_true_peak(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v40d_aac_tp_") as td:
            tmp = Path(td)
            src = tmp / "hot_src.wav"
            master = tmp / "master.wav"
            video = tmp / "black.mp4"
            final = tmp / "final.mp4"
            dur = 20.0
            _write_hot_transient_wav(src, dur)
            pre = render_v2.measure_audio_loudness(self.ffmpeg_bin, src)
            res = render_v2.master_audio_broadcast_2pass(
                ffmpeg_bin=self.ffmpeg_bin, input_wav=src, output_wav=master, exact_duration_sec=dur
            )
            subprocess.run(
                [self.ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
                 "-i", f"color=c=black:s=320x180:r=30:d={dur}", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(video)],
                check=True,
            )
            cmd = render_v2.build_final_video_audio_mux_command(
                self.ffmpeg_bin, video, master, final, is_concat_list=False
            )
            subprocess.run(cmd, check=True)
            post = render_v2.measure_audio_loudness(self.ffmpeg_bin, final)
            tp = float(post["input_tp"])
            lufs = float(post["input_i"])
            status = "YouTube Broadcast OK" if (-15.0 <= lufs <= -13.0 and tp <= -1.0) else "Check Audio Levels"
            print(
                f"\n[TEST-POST-AAC] Source: I={pre['input_i']:.2f} LUFS TP={pre['input_tp']:.2f} dBTP | "
                f"Mode={res['mode']} | Master WAV: I={res['final']['input_i']:.2f} TP={res['final']['input_tp']:.2f} | "
                f"Post-AAC(320k): FinalMaster={lufs:.2f} LUFS TruePeak={tp:.2f} dBTP Status={status}",
                flush=True,
            )
            self.assertLessEqual(tp, -1.0, f"Post-AAC TruePeak too hot: {tp:.2f} dBTP")
            self.assertAlmostEqual(lufs, -14.0, delta=1.0)
            self.assertEqual(status, "YouTube Broadcast OK")


if __name__ == "__main__":
    unittest.main(verbosity=2)
