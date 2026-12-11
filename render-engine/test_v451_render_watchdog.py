#!/usr/bin/env python3
"""
v4.5.1 Isolated Unit Tests — FFmpeg Stdin Deadlock Shield, Chunked Concat Watchdog & Resume Checkpoints.

Strict Isolation Rules:
  - Runs 100% inside `tempfile.TemporaryDirectory()` and cleans up automatically.
  - Zero live LLM/API calls.
  - Never reads or writes `projects/` or `media-library/`.
"""

from __future__ import annotations

import ast
import contextlib
import io
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

import render_v2  # noqa: E402


class TestV451RenderWatchdog(unittest.TestCase):
    def test_ensure_ffmpeg_nostdin_injects_once(self) -> None:
        cmd = ["ffmpeg", "-y", "-i", "a.mp4", "b.mp4"]
        out = render_v2.ensure_ffmpeg_nostdin(cmd)
        self.assertEqual(out[:2], ["ffmpeg", "-nostdin"])
        # Idempotent: do not duplicate
        out2 = render_v2.ensure_ffmpeg_nostdin(out)
        self.assertEqual(out2.count("-nostdin"), 1)
        # Windows absolute ffmpeg.exe path
        win_cmd = [r"C:\ffmpeg\bin\ffmpeg.exe", "-y", "-i", "in.mp4", "out.mp4"]
        win_out = render_v2.ensure_ffmpeg_nostdin(win_cmd)
        self.assertEqual(win_out[1], "-nostdin")
        # Non-ffmpeg commands are untouched
        probe_cmd = ["ffprobe", "-v", "error", "a.mp4"]
        self.assertEqual(render_v2.ensure_ffmpeg_nostdin(probe_cmd), probe_cmd)

    def test_run_cmd_passes_devnull_and_nostdin_and_enforces_timeout(self) -> None:
        captured: dict = {}

        def fake_run(cmd, **kwargs):
            captured["cmd"] = list(cmd)
            captured["kwargs"] = dict(kwargs)
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        with mock.patch.object(render_v2.subprocess, "run", side_effect=fake_run):
            render_v2.run_cmd(["ffmpeg", "-y", "-version"], "FFmpeg test", timeout_sec=12.5)

        self.assertEqual(captured["cmd"][1], "-nostdin")
        self.assertIs(captured["kwargs"].get("stdin"), subprocess.DEVNULL)
        self.assertEqual(captured["kwargs"].get("timeout"), 12.5)

        # Real timeout using a tiny python sleeper inside subprocess
        with self.assertRaises(RuntimeError) as ctx:
            render_v2.run_cmd(
                [sys.executable, "-c", "import time; time.sleep(5)"],
                "Blok birlestirme timeout testi",
                timeout_sec=0.25,
            )
        self.assertIn("ZAMAN ASIMI", str(ctx.exception))
        self.assertIn("Blok birlestirme timeout testi", str(ctx.exception))

    def test_all_subprocess_run_calls_in_render_v2_pass_devnull_stdin(self) -> None:
        src = (RENDER_ENGINE_DIR / "render_v2.py").read_text(encoding="utf-8")
        tree = ast.parse(src)
        missing_stdin_lines: list[int] = []
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            func = node.func
            is_subproc_run = (
                isinstance(func, ast.Attribute)
                and func.attr == "run"
                and isinstance(func.value, ast.Name)
                and func.value.id == "subprocess"
            )
            if not is_subproc_run:
                continue
            stdin_kw = next((kw for kw in node.keywords if kw.arg == "stdin"), None)
            if stdin_kw is None:
                missing_stdin_lines.append(node.lineno)
        self.assertEqual(
            missing_stdin_lines,
            [],
            f"All subprocess.run calls in render_v2.py must specify stdin=subprocess.DEVNULL (missing at lines: {missing_stdin_lines})",
        )

    def test_build_chunked_concat_list_emits_progress_and_uses_nostdin_and_timeout(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v451_concat_") as tmp:
            tmp_dir = Path(tmp)
            # Create 10 dummy segment files and chunk by 4 -> 3 chunks (4, 4, 2)
            segs: list[Path] = []
            for i in range(10):
                p = tmp_dir / f"seg_{i:04d}.mp4"
                p.write_bytes(b"0" * 2048)
                segs.append(p)

            recorded_calls: list[tuple[list[str], str, float | None]] = []
            progress_events: list[tuple[int, int, str]] = []

            def fake_run_cmd(cmd, label, cwd=None, timeout_sec=None):
                recorded_calls.append((list(cmd), str(label), timeout_sec))
                # Write output chunk mp4 so chunk_outputs exists
                Path(cmd[-1]).write_bytes(b"1" * 4096)

            stdout_buf = io.StringIO()
            with mock.patch.object(render_v2, "run_cmd", side_effect=fake_run_cmd):
                with contextlib.redirect_stdout(stdout_buf):
                    master = render_v2.build_chunked_concat_list(
                        segs,
                        tmp_dir,
                        "ffmpeg",
                        chunk_size=4,
                        on_chunk_progress=lambda idx, total, lbl: progress_events.append((idx, total, lbl)),
                        chunk_timeout_sec=300.0,
                    )

            self.assertTrue(master.is_file())
            self.assertEqual(len(recorded_calls), 3)
            self.assertEqual(len(progress_events), 3)
            self.assertEqual(progress_events[0][0:2], (1, 3))
            self.assertEqual(progress_events[2][0:2], (3, 3))

            for cmd, _label, timeout_sec in recorded_calls:
                self.assertIn("-nostdin", cmd)
                self.assertEqual(timeout_sec, 300.0)

            out_text = stdout_buf.getvalue()
            self.assertIn("[PROGRESS] phase=2", out_text)
            self.assertIn("(1/3)", out_text)
            self.assertIn("(3/3)", out_text)

    def test_resume_checkpoint_reuses_valid_clips_and_requeues_changed_or_corrupt(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v451_resume_") as tmp:
            base_dir = Path(tmp)
            tmp_dir = base_dir / "_belgesel_render_tmp"
            tmp_dir.mkdir(parents=True, exist_ok=True)

            # Create 3 source images
            src1 = base_dir / "scene_01.jpg"
            src2 = base_dir / "scene_02.jpg"
            src3 = base_dir / "scene_03.jpg"
            src1.write_bytes(b"A" * 4096)
            src2.write_bytes(b"B" * 4096)
            src3.write_bytes(b"C" * 4096)

            out1 = tmp_dir / "seg_0001_body.mp4"
            out2 = tmp_dir / "seg_0002_body.mp4"
            out3 = tmp_dir / "seg_0003_body.mp4"

            jobs = [
                {
                    "kind": "body",
                    "scene_num": 1,
                    "a_is_video": False,
                    "a_img_path": str(src1),
                    "out_path": str(out1),
                    "t0_sec": 0.0,
                    "frames": 150,
                    "a_camera_motion": "zoom_in",
                },
                {
                    "kind": "body",
                    "scene_num": 2,
                    "a_is_video": False,
                    "a_img_path": str(src2),
                    "out_path": str(out2),
                    "t0_sec": 5.0,
                    "frames": 180,
                    "a_camera_motion": "zoom_out",
                },
                {
                    "kind": "body",
                    "scene_num": 3,
                    "a_is_video": False,
                    "a_img_path": str(src3),
                    "out_path": str(out3),
                    "t0_sec": 11.0,
                    "frames": 120,
                    "a_camera_motion": "zoom_in",
                },
            ]
            enc_args = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]

            manifest = render_v2.load_resume_manifest(tmp_dir)
            manifest["total_body_scenes"] = 3
            reused0, pending0, fps_map0 = render_v2.select_resumable_jobs(
                jobs, manifest, fps=30, enc_args=enc_args, base_dir=base_dir
            )
            self.assertEqual(len(reused0), 0)
            self.assertEqual(len(pending0), 3)

            # Simulate scene 1 & scene 2 completed validly (> 1024 bytes), scene 3 corrupt (100 bytes)
            out1.write_bytes(b"M" * 4096)
            out2.write_bytes(b"N" * 4096)
            out3.write_bytes(b"X" * 100)

            self.assertTrue(
                render_v2.record_completed_segment_in_manifest(
                    tmp_dir, manifest, jobs[0], fps_map0[out1.name]
                )
            )
            self.assertTrue(
                render_v2.record_completed_segment_in_manifest(
                    tmp_dir, manifest, jobs[1], fps_map0[out2.name]
                )
            )
            # Tiny/corrupt clip (< 1024 bytes) must NOT be recorded
            self.assertFalse(
                render_v2.record_completed_segment_in_manifest(
                    tmp_dir, manifest, jobs[2], fps_map0[out3.name]
                )
            )

            # Reload manifest from disk (simulating --resume after pause/restart)
            reloaded = render_v2.load_resume_manifest(tmp_dir)
            self.assertEqual(reloaded.get("completed_body_scenes"), 2)
            self.assertEqual(reloaded["segments"][out1.name]["clip"], out1.name)

            reused1, pending1, _ = render_v2.select_resumable_jobs(
                jobs, reloaded, fps=30, enc_args=enc_args, base_dir=base_dir
            )
            self.assertEqual([j["scene_num"] for j in reused1], [1, 2])
            self.assertEqual([j["scene_num"] for j in pending1], [3])

            # Mutate scene 2 source file (size/mtime changes) -> scene 2 must be invalidated & re-queued!
            time.sleep(0.02)
            src2.write_bytes(b"B_UPDATED" * 1024)
            os.utime(src2, None)

            reused2, pending2, _ = render_v2.select_resumable_jobs(
                jobs, reloaded, fps=30, enc_args=enc_args, base_dir=base_dir
            )
            self.assertEqual([j["scene_num"] for j in reused2], [1])
            self.assertEqual([j["scene_num"] for j in pending2], [2, 3])


if __name__ == "__main__":
    unittest.main(verbosity=2)
