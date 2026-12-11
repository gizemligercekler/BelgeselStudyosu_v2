#!/usr/bin/env python3
"""
v4.5.2 Isolated Unit Tests — Zero OS Pipe Deadlock Shield, CREATE_NO_WINDOW,
Default Watchdog Timeouts, Multithreaded Subprocess Stress & Video Prep Progress.

Strict Isolation Rules:
  - Runs 100% inside `tempfile.TemporaryDirectory()` and cleans up automatically.
  - Zero live LLM/API calls.
  - Never reads or writes `projects/` or `media-library/`.
"""

from __future__ import annotations

import ast
from concurrent.futures import ThreadPoolExecutor, as_completed
import re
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

PROGRESS_RE = re.compile(
    r'^\[PROGRESS\]\s+phase=([123])\s+pct=(\d+(?:\.\d+)?)\s+eta_sec=(-?\d+)\s+label="([^"]*)"$'
)


class TestV452NoPipeDeadlock(unittest.TestCase):
    def test_windows_priority_kwargs_include_below_normal_and_create_no_window(self) -> None:
        win_kwargs = render_v2.get_subprocess_priority_kwargs("nt")
        flags = win_kwargs.get("creationflags")
        self.assertIsInstance(flags, int)
        self.assertEqual(
            flags & render_v2.WINDOWS_BELOW_NORMAL_PRIORITY_CLASS,
            render_v2.WINDOWS_BELOW_NORMAL_PRIORITY_CLASS,
        )
        self.assertEqual(
            flags & render_v2.WINDOWS_CREATE_NO_WINDOW,
            render_v2.WINDOWS_CREATE_NO_WINDOW,
        )
        self.assertEqual(
            flags,
            render_v2.WINDOWS_BELOW_NORMAL_PRIORITY_CLASS | render_v2.WINDOWS_CREATE_NO_WINDOW,
        )
        self.assertEqual(render_v2.get_subprocess_priority_kwargs("posix"), {})

    def test_run_cmd_uses_temporary_file_stderr_no_pipes_and_default_timeout(self) -> None:
        captured: dict = {}

        def fake_run(cmd, **kwargs):
            captured["cmd"] = list(cmd)
            captured["kwargs"] = dict(kwargs)
            stderr_target = kwargs.get("stderr")
            captured["stderr_is_real_file"] = (
                stderr_target is not None
                and stderr_target is not subprocess.PIPE
                and hasattr(stderr_target, "fileno")
                and stderr_target.fileno() >= 0
            )
            return subprocess.CompletedProcess(cmd, 0)

        with mock.patch.object(render_v2.subprocess, "run", side_effect=fake_run):
            render_v2.run_cmd(["ffmpeg", "-y", "-version"], "No-pipe default timeout test")

        self.assertEqual(captured["cmd"][1], "-nostdin")
        self.assertIs(captured["kwargs"].get("stdin"), subprocess.DEVNULL)
        self.assertIs(captured["kwargs"].get("stdout"), subprocess.DEVNULL)
        self.assertIsNot(captured["kwargs"].get("stdout"), subprocess.PIPE)
        self.assertIsNot(captured["kwargs"].get("stderr"), subprocess.PIPE)
        self.assertTrue(captured["stderr_is_real_file"], "stderr must be a real TemporaryFile descriptor")
        self.assertEqual(captured["kwargs"].get("timeout"), render_v2.DEFAULT_RUN_CMD_TIMEOUT_SEC)
        self.assertEqual(render_v2.DEFAULT_RUN_CMD_TIMEOUT_SEC, 600.0)

        # Explicit timeout overrides default
        with mock.patch.object(render_v2.subprocess, "run", side_effect=fake_run):
            render_v2.run_cmd(["ffmpeg", "-y", "-version"], "Custom timeout test", timeout_sec=42.0)
        self.assertEqual(captured["kwargs"].get("timeout"), 42.0)

    def test_run_cmd_reports_tail_25_lines_from_temporary_file_on_error(self) -> None:
        script = (
            "import sys; "
            "[sys.stderr.write(f'ERR_LINE_{i:02d}\\n') for i in range(1, 36)]; "
            "sys.exit(2)"
        )
        with self.assertRaises(RuntimeError) as ctx:
            render_v2.run_cmd([sys.executable, "-c", script], "Stderr tail test", timeout_sec=15.0)

        msg = str(ctx.exception)
        self.assertIn("HATA (Stderr tail test): FFmpeg cikis kodu 2", msg)
        self.assertIn("ERR_LINE_35", msg)
        self.assertIn("ERR_LINE_11", msg)
        self.assertNotIn("ERR_LINE_10", msg)

    def test_run_cmd_enforces_timeout_cleanly(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            render_v2.run_cmd(
                [sys.executable, "-c", "import time; time.sleep(5)"],
                "Watchdog timeout testi",
                timeout_sec=0.25,
            )
        self.assertIn("ZAMAN ASIMI (Watchdog timeout testi)", str(ctx.exception))

    def test_multithreaded_run_cmd_12_concurrent_subprocesses_zero_deadlock(self) -> None:
        with tempfile.TemporaryDirectory(prefix="v452_mt_stress_") as tmp:
            tmp_dir = Path(tmp)

            def _worker(idx: int) -> Path:
                out_file = tmp_dir / f"job_{idx:02d}.txt"
                # Write noisy stdout + >8KB stderr (exceeds Windows 4KB pipe buffer) to prove zero deadlock
                script = (
                    "import pathlib, sys; "
                    f"sys.stdout.write('OUT' * 4000); "
                    f"sys.stderr.write('ERR' * 4000); "
                    f"pathlib.Path({str(out_file)!r}).write_text('ok-{idx:02d}', encoding='utf-8')"
                )
                render_v2.run_cmd(
                    [sys.executable, "-c", script],
                    f"Concurrent job {idx:02d}",
                    cwd=tmp_dir,
                    timeout_sec=30.0,
                )
                return out_file

            completed: list[Path] = []
            with ThreadPoolExecutor(max_workers=4) as pool:
                futs = [pool.submit(_worker, i) for i in range(12)]
                for fut in as_completed(futs, timeout=45.0):
                    completed.append(fut.result())

            self.assertEqual(len(completed), 12)
            for idx in range(12):
                p = tmp_dir / f"job_{idx:02d}.txt"
                self.assertTrue(p.is_file(), f"Missing output for job {idx}")
                self.assertEqual(p.read_text(encoding="utf-8"), f"ok-{idx:02d}")

    def test_static_ast_no_unread_pipe_in_popen_and_no_pipe_in_run_cmd(self) -> None:
        src = (RENDER_ENGINE_DIR / "render_v2.py").read_text(encoding="utf-8")
        tree = ast.parse(src)

        def _is_subprocess_pipe(expr: ast.AST | None) -> bool:
            return (
                isinstance(expr, ast.Attribute)
                and expr.attr == "PIPE"
                and isinstance(expr.value, ast.Name)
                and expr.value.id == "subprocess"
            )

        popen_count = 0
        bad_popen_stderr: list[int] = []
        bad_popen_stdout: list[int] = []
        bad_popen_priority: list[int] = []
        missing_run_priority: list[int] = []
        missing_run_timeout: list[int] = []

        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            func = node.func
            if not (
                isinstance(func, ast.Attribute)
                and isinstance(func.value, ast.Name)
                and func.value.id == "subprocess"
            ):
                continue

            has_priority_unpack = any(
                kw.arg is None
                and isinstance(kw.value, ast.Call)
                and isinstance(kw.value.func, ast.Name)
                and kw.value.func.id == "get_subprocess_priority_kwargs"
                for kw in node.keywords
            )

            if func.attr == "Popen":
                popen_count += 1
                stderr_kw = next((kw for kw in node.keywords if kw.arg == "stderr"), None)
                stdout_kw = next((kw for kw in node.keywords if kw.arg == "stdout"), None)
                if stderr_kw is not None and _is_subprocess_pipe(stderr_kw.value):
                    bad_popen_stderr.append(node.lineno)
                if stdout_kw is not None and _is_subprocess_pipe(stdout_kw.value):
                    bad_popen_stdout.append(node.lineno)
                if not has_priority_unpack:
                    bad_popen_priority.append(node.lineno)

            elif func.attr == "run":
                if not has_priority_unpack:
                    missing_run_priority.append(node.lineno)
                timeout_kw = next((kw for kw in node.keywords if kw.arg == "timeout"), None)
                if timeout_kw is None:
                    missing_run_timeout.append(node.lineno)

        self.assertGreaterEqual(popen_count, 2, "Expected rawvideo Popen calls in render_subpixel_camera_clip")
        self.assertEqual(bad_popen_stderr, [], f"Popen calls with stderr=subprocess.PIPE: {bad_popen_stderr}")
        self.assertEqual(bad_popen_stdout, [], f"Popen calls with stdout=subprocess.PIPE: {bad_popen_stdout}")
        self.assertEqual(bad_popen_priority, [], f"Popen calls missing priority kwargs: {bad_popen_priority}")
        self.assertEqual(missing_run_priority, [], f"subprocess.run missing priority kwargs: {missing_run_priority}")
        self.assertEqual(missing_run_timeout, [], f"subprocess.run missing timeout: {missing_run_timeout}")

        # Verify `run_cmd` itself contains zero `subprocess.PIPE` references
        run_cmd_fn = next(
            (n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "run_cmd"),
            None,
        )
        self.assertIsNotNone(run_cmd_fn)
        assert run_cmd_fn is not None
        pipe_nodes = [n.lineno for n in ast.walk(run_cmd_fn) if _is_subprocess_pipe(n)]
        self.assertEqual(pipe_nodes, [], f"run_cmd must NOT use subprocess.PIPE (found at lines: {pipe_nodes})")

    def test_video_prep_progress_is_monotonic_into_phase1_scene_render(self) -> None:
        tracker = render_v2.ThreePhaseProgressTracker(
            total_scenes=100,
            total_video_sec=600.0,
            ema_window=8,
            prep_end_pct=12.0,
        )
        pcts: list[float] = []
        for done_prep in range(0, 58):
            line = tracker.format_phase1_prep(done_prep, 57)
            m = PROGRESS_RE.match(line)
            self.assertIsNotNone(m, f"Invalid prep progress line: {line}")
            assert m is not None
            self.assertEqual(int(m.group(1)), 1)
            pcts.append(float(m.group(2)))

        self.assertEqual(pcts[0], 0.5)
        self.assertEqual(pcts[-1], 12.0)

        # Transition to Phase 1 scene rendering (0..100) must start at 12.0% and end at 75.0%
        for done_scenes in (0, 1, 50, 100):
            line = tracker.format_phase1(done_scenes)
            m = PROGRESS_RE.match(line)
            self.assertIsNotNone(m, f"Invalid phase1 progress line: {line}")
            assert m is not None
            self.assertEqual(int(m.group(1)), 1)
            pcts.append(float(m.group(2)))

        self.assertEqual(pcts[-4], 12.0)
        self.assertEqual(pcts[-1], 75.0)
        # Strictly non-decreasing across prep -> scene render
        for a, b in zip(pcts, pcts[1:]):
            self.assertLessEqual(a, b, f"Progress went backward: {a}% -> {b}%")


if __name__ == "__main__":
    unittest.main(verbosity=2)
