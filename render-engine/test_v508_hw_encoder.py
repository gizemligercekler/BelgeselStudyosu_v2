"""
Belgesel Stüdyosu v5.0.8 — Donanım Hızlandırmalı H.264 Kodlayıcı (QSV/NVENC/AMF -> libx264) İzole Testleri
- Yalnızca tempfile.TemporaryDirectory() altında çalışır ve unittest.mock kullanır.
- Gerçek proje/medya klasörlerine dokunmaz.
"""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

import render_v2  # noqa: E402


class TestV508HardwareEncoder(unittest.TestCase):
    def test_detect_prefers_working_qsv_icq_when_nvenc_fails(self):
        probe_calls: list[list[str]] = []

        def fake_run(cmd, **_kwargs):
            probe_calls.append(list(cmd))
            joined = " ".join(cmd)
            if "h264_nvenc" in joined:
                return mock.Mock(returncode=1)
            if "h264_qsv" in joined and "-global_quality" in cmd:
                # Ensure format=nv12 and look_ahead 0 are present for Windows Intel Iris Xe compatibility
                self.assertIn("format=nv12", joined)
                self.assertIn("-look_ahead", cmd)
                return mock.Mock(returncode=0)
            return mock.Mock(returncode=1)

        with mock.patch.object(render_v2.subprocess, "run", side_effect=fake_run):
            enc = render_v2.detect_best_h264_encoder("auto", ffmpeg_bin="ffmpeg")

        self.assertEqual(enc["codec"], "h264_qsv")
        self.assertTrue(enc["is_gpu"])
        self.assertIn("ICQ 20", enc["profile_note"])
        self.assertGreaterEqual(len(probe_calls), 2)

    def test_detect_falls_back_from_qsv_icq_to_qsv_vbr(self):
        def fake_run(cmd, **_kwargs):
            joined = " ".join(cmd)
            if "h264_qsv" in joined and "-b:v" in cmd and "9M" in cmd:
                return mock.Mock(returncode=0)
            return mock.Mock(returncode=1)

        with mock.patch.object(render_v2.subprocess, "run", side_effect=fake_run):
            enc = render_v2.detect_best_h264_encoder("auto", ffmpeg_bin="ffmpeg")

        self.assertEqual(enc["codec"], "h264_qsv")
        self.assertIn("9M/14M", enc["profile_note"])

    def test_detect_cpu_mode_skips_probes_and_returns_libx264(self):
        with mock.patch.object(render_v2.subprocess, "run") as mock_run:
            enc = render_v2.detect_best_h264_encoder("cpu", ffmpeg_bin="ffmpeg")

        mock_run.assert_not_called()
        self.assertEqual(enc["codec"], "libx264")
        self.assertFalse(enc["is_gpu"])

    def test_detect_falls_back_to_cpu_when_all_gpu_probes_fail(self):
        with mock.patch.object(
            render_v2.subprocess, "run", return_value=mock.Mock(returncode=1)
        ):
            enc = render_v2.detect_best_h264_encoder("auto", ffmpeg_bin="ffmpeg")

        self.assertEqual(enc["codec"], "libx264")
        self.assertFalse(enc["is_gpu"])

    def test_swap_ffmpeg_cmd_to_cpu_libx264_preserves_rawvideo_pipe_input(self):
        qsv_cmd = [
            "ffmpeg",
            "-y",
            "-f", "rawvideo",
            "-vcodec", "rawvideo",
            "-s", "1920x1080",
            "-pix_fmt", "bgr24",
            "-r", "30",
            "-i", "pipe:0",
            "-vf", "format=nv12",
            "-c:v", "h264_qsv",
            "-preset", "medium",
            "-global_quality", "20",
            "-look_ahead", "0",
            "-pix_fmt", "nv12",
            "-movflags", "+faststart",
            "out.mp4",
        ]
        swapped, failed_hw = render_v2.swap_ffmpeg_cmd_to_cpu_libx264(qsv_cmd)
        self.assertEqual(failed_hw, "h264_qsv")
        self.assertIn("libx264", swapped)
        self.assertNotIn("h264_qsv", swapped)
        self.assertNotIn("-global_quality", swapped)
        self.assertNotIn("-look_ahead", swapped)
        # Rawvideo pipe input intact before encoder args
        idx_pipe = swapped.index("pipe:0")
        self.assertEqual(swapped[idx_pipe - 5: idx_pipe - 3], ["-pix_fmt", "bgr24"])
        # Filter graph switched to yuv420p
        self.assertIn("format=yuv420p", swapped)

    def test_run_cmd_retries_once_with_cpu_libx264_on_gpu_failure(self):
        executed_cmds: list[list[str]] = []

        def fake_run(cmd, **_kwargs):
            executed_cmds.append(list(cmd))
            if "h264_qsv" in cmd:
                return mock.Mock(returncode=1)
            return mock.Mock(returncode=0)

        with tempfile.TemporaryDirectory() as tmpdir:
            out_mp4 = str(Path(tmpdir) / "test.mp4")
            qsv_cmd = [
                "ffmpeg",
                "-y",
                "-i", "in.mp4",
                "-vf", "format=nv12",
                "-c:v", "h264_qsv",
                "-preset", "medium",
                "-global_quality", "20",
                "-look_ahead", "0",
                "-pix_fmt", "nv12",
                out_mp4,
            ]
            with mock.patch.object(render_v2.subprocess, "run", side_effect=fake_run):
                render_v2.run_cmd(qsv_cmd, "test_gpu_fallback")

        self.assertEqual(len(executed_cmds), 2)
        self.assertIn("h264_qsv", executed_cmds[0])
        self.assertIn("libx264", executed_cmds[1])


if __name__ == "__main__":
    unittest.main()
