#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
v4.4-C Isolated Render Stability & 3-Phase Progress / EMA ETA Test Suite
------------------------------------------------------------------------
Verifies:
  1. Windows CPU Freeze / OpenCV & BLAS thread-storm env pinning (OMP/OPENBLAS=1).
  2. `configure_opencv_single_thread(mock_cv2)` calls `setNumThreads(1)` and `ocl.setUseOpenCL(False)`.
  3. `get_subprocess_priority_kwargs("nt")` returns `BELOW_NORMAL_PRIORITY_CLASS` (`0x00004000`).
  4. `compute_safe_render_workers` caps sub-pixel cv2/pil workers safely (`<= 2` auto, `<= 3` explicit, `threads=2`).
  5. `ThreePhaseProgressTracker`:
     - Phase 1: `93/102` -> `68.4%` (`<= 75.0%`, never `99%`).
     - Phase 2: `[75.0, 88.0]`.
     - Phase 3: `< 100.0%` before verified output file; `100.0%` ONLY when output file exists and size > 0.
     - 8-scene EMA ETA smoothing + Phase 2 & 3 buffers.

Strictly isolated in `tempfile.TemporaryDirectory()`, 0 live LLM/API calls, auto-cleaned.
"""

from __future__ import annotations

import os
from pathlib import Path
import re
import sys
import tempfile

RENDER_ENGINE_DIR = Path(__file__).resolve().parent
if str(RENDER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(RENDER_ENGINE_DIR))

import render_v2  # noqa: E402


class _MockOcl:
    def __init__(self) -> None:
        self.opencl_value: bool | None = None

    def setUseOpenCL(self, enabled: bool) -> None:  # noqa: N802
        self.opencl_value = bool(enabled)


class _MockCv2:
    def __init__(self) -> None:
        self.threads_value: int | None = None
        self.ocl = _MockOcl()

    def setNumThreads(self, n: int) -> None:  # noqa: N802
        self.threads_value = int(n)


PROGRESS_RE = re.compile(
    r'^\[PROGRESS\]\s+phase=([123])\s+pct=(\d+(?:\.\d+)?)\s+eta_sec=(-?\d+)\s+label="([^"]*)"$'
)


def main() -> None:
    # 1. Environment thread pinning
    assert os.environ.get("OMP_NUM_THREADS") == "1", f"Expected OMP_NUM_THREADS=1, got {os.environ.get('OMP_NUM_THREADS')}"
    assert os.environ.get("OPENBLAS_NUM_THREADS") == "1", f"Expected OPENBLAS_NUM_THREADS=1, got {os.environ.get('OPENBLAS_NUM_THREADS')}"
    print("✅ Test 1 PASS — OMP_NUM_THREADS=1 & OPENBLAS_NUM_THREADS=1 pinned.")

    # 2. OpenCV single-thread + OpenCL off
    mock_cv2 = _MockCv2()
    res = render_v2.configure_opencv_single_thread(mock_cv2)
    assert mock_cv2.threads_value == 1, f"Expected setNumThreads(1), got {mock_cv2.threads_value}"
    assert mock_cv2.ocl.opencl_value is False, f"Expected setUseOpenCL(False), got {mock_cv2.ocl.opencl_value}"
    assert res["threads"] == 1 and res["opencl_disabled"] is True
    print("✅ Test 2 PASS — configure_opencv_single_thread enforces setNumThreads(1) + OpenCL=False.")

    # 3. Windows BELOW_NORMAL_PRIORITY_CLASS | CREATE_NO_WINDOW (v4.5.2)
    win_kwargs = render_v2.get_subprocess_priority_kwargs("nt")
    posix_kwargs = render_v2.get_subprocess_priority_kwargs("posix")
    win_flags = win_kwargs.get("creationflags", 0)
    assert (win_flags & 0x00004000) == 0x00004000, f"Missing BELOW_NORMAL_PRIORITY_CLASS: {win_kwargs}"
    assert (win_flags & 0x08000000) == 0x08000000, f"Missing CREATE_NO_WINDOW: {win_kwargs}"
    assert posix_kwargs == {}, f"Unexpected POSIX kwargs: {posix_kwargs}"
    print("✅ Test 3 PASS — Windows BELOW_NORMAL_PRIORITY_CLASS | CREATE_NO_WINDOW (0x08004000) verified.")

    # 4. Safe worker caps for cv2/pil sub-pixel backends
    w_cv2_auto, t_cv2_auto = render_v2.compute_safe_render_workers(16, 0, "cv2", is_gpu=False)
    assert w_cv2_auto <= 2 and w_cv2_auto >= 1, f"Auto cv2 workers must be <= 2 (got {w_cv2_auto})"
    assert t_cv2_auto == 2, f"cv2 FFmpeg threads must be 2 (got {t_cv2_auto})"

    w_pil_auto, t_pil_auto = render_v2.compute_safe_render_workers(8, 0, "pil", is_gpu=True)
    assert w_pil_auto <= 2 and t_pil_auto == 2

    w_cv2_clamped, t_cv2_clamped = render_v2.compute_safe_render_workers(16, 8, "cv2", is_gpu=False)
    assert w_cv2_clamped <= 3 and t_cv2_clamped == 2, f"Explicit cv2 workers must clamp to <=3 (got {w_cv2_clamped})"
    print(f"✅ Test 4 PASS — Sub-pixel safe worker caps verified (auto={w_cv2_auto}, explicit-clamped={w_cv2_clamped}, threads={t_cv2_auto}).")

    # 5. Honest 3-Phase Progress & 8-Scene EMA ETA
    tracker = render_v2.ThreePhaseProgressTracker(total_scenes=102, total_video_sec=600.0, ema_window=8)

    # 93/102 MUST report 68.4% (NEVER 99%!)
    pct_93 = tracker.compute_phase1_pct(93, 102)
    assert pct_93 == 68.4, f"Expected 93/102 -> 68.4%, got {pct_93}%"

    # Simulate 10 scene completions to exercise 8-scene EMA window
    last_eta = None
    for idx in range(1, 11):
        interval = 3.0 if idx <= 5 else 2.0
        pct, eta = tracker.record_scene_completion(interval, idx)
        assert 0.0 < pct <= 75.0
        assert eta is not None and eta > 0
        last_eta = eta
    assert len(tracker.recent_scene_secs) == 8, "EMA history window must retain last 8 scenes"
    assert tracker.ema_sec_per_scene is not None and 2.0 <= tracker.ema_sec_per_scene <= 3.0

    line_p1 = tracker.format_phase1(93)
    m1 = PROGRESS_RE.match(line_p1)
    assert m1 is not None, f"Invalid Phase 1 telemetry: {line_p1}"
    assert int(m1.group(1)) == 1 and float(m1.group(2)) == 68.4 and int(m1.group(3)) > 0

    line_p2_start = tracker.format_phase2(0.0)
    line_p2_end = tracker.format_phase2(1.0)
    m2a = PROGRESS_RE.match(line_p2_start)
    m2b = PROGRESS_RE.match(line_p2_end)
    assert m2a is not None and float(m2a.group(2)) == 75.0
    assert m2b is not None and float(m2b.group(2)) == 88.0

    line_p3_mid = tracker.format_phase3(0.5)
    line_p3_max = tracker.format_phase3(1.0)
    m3a = PROGRESS_RE.match(line_p3_mid)
    m3b = PROGRESS_RE.match(line_p3_max)
    assert m3a is not None and 88.0 <= float(m3a.group(2)) < 100.0
    assert m3b is not None and float(m3b.group(2)) < 100.0, "Phase 3 must stay < 100% until file is verified"

    # 100.0% ONLY when output file exists and size > 0
    with tempfile.TemporaryDirectory(prefix="belgeselci_v44c_py_") as tmpdir:
        missing_mp4 = Path(tmpdir) / "missing.mp4"
        empty_mp4 = Path(tmpdir) / "empty.mp4"
        empty_mp4.write_bytes(b"")
        valid_mp4 = Path(tmpdir) / "final.mp4"
        valid_mp4.write_bytes(b"FAKE_VALID_MP4_BYTES")

        assert tracker.format_verified_complete(missing_mp4) is None, "Missing file must NOT emit 100%"
        assert tracker.format_verified_complete(empty_mp4) is None, "0-byte file must NOT emit 100%"
        line_done = tracker.format_verified_complete(valid_mp4)
        assert line_done is not None
        md = PROGRESS_RE.match(line_done)
        assert md is not None and int(md.group(1)) == 3 and float(md.group(2)) == 100.0 and int(md.group(3)) == 0

    print(f"✅ Test 5 PASS — Honest 3-Phase Progress (93/102={pct_93}%, EMA ETA={last_eta}s, verified 100% lock).")
    print("\n🎉 ALL 5 v4.4-C PYTHON ISOLATED TESTS PASSED.")


if __name__ == "__main__":
    main()
