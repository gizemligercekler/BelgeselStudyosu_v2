#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v2.0 — Hibrit Tek-Gecisli 16:9 1080p Render Motoru (render_v2.py)
-----------------------------------------------------------------------------------
Ozellikler:
- Tam geriye donuk uyumluluk: Hem v1 hem v2 timeline.json dosyalarini sorunsuz isler.
- Kare-hassas (frame-accurate) [Body i, Dissolve i->i+1] dilimleme + paralel GPU/CPU isci havuzu
  (NVIDIA NVENC / Apple VideoToolbox / Intel QSV / AMD AMF; yoksa yuksek kaliteli CPU libx264).
- Resimler (ai_image, stock_image): Alt-piksel (sub-pixel) perspective filtresi ile 7 kamera
  hareketi (zoom_in, zoom_out, pan_left, pan_right, tilt_up, tilt_down, pan_zoom_diag) ve
  eski yakinlas/uzaklas degerleriyle tam geriye donuk uyumluluk.
- Videolar (stock_video, ai_video, motion_graphic — .mp4/.mov/.webm):
  * Ortak 1920x1080 @ 30fps CFR yuv420p standardizasyonu
  * Coklu alt-klip (videoClips[]) sirali birlestirme (hicbir klip tek basina loop'lanmaz)
  * Kesin 0-Loop akilli sure uyarlama: uzun ise trim, kisa ise en fazla 1.35*PTS (~0.74x)
    sinematik slow-motion ve kalan surede son karede yumusak Ken Burns yaklasmasi (hold_zoom)
  * Resim <-> Video <-> Motion her kombinasyonda sifir kare sapmali dissolve (xfade)
- 1920x1080 piksel-hassas ASS altyazi ve bolum basliklari yalnizca metin iceren dilimlere islenir.
- Canli TOPLAM KALAN SURE ve tahmini bitis saati (ETA) takibi.
- Filmora uyumlu sabit kare hizi (-r 30 -vsync cfr), yuv420p, +faststart cikti:
  * sfxTrack bos veya --no-sfx verilmisse orijinal sese tek bit dokunmaz (-c:a copy)
  * sfxTrack doluysa anlatici sesinin -16 LUFS seviyesini koruyarak adelay + amix=normalize=0
    + alimiter=limit=-1.0dB ile SFX miksi (48kHz Stereo 320k AAC)
"""

from __future__ import annotations

import argparse
import array
from concurrent.futures import ThreadPoolExecutor, as_completed
import ctypes
from datetime import datetime, timedelta
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, Callable

# v4.4-C: Windows CPU Freeze / OpenCV & BLAS Thread-Storm Protection
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["MKL_NUM_THREADS"] = "1"
os.environ["NUMEXPR_NUM_THREADS"] = "1"
os.environ["OPENCV_FOR_THREADS_NUM"] = "1"

WINDOWS_BELOW_NORMAL_PRIORITY_CLASS = 0x00004000
WINDOWS_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
ES_CONTINUOUS = 0x80000000
ES_SYSTEM_REQUIRED = 0x00000001
ES_AWAYMODE_REQUIRED = 0x00000040
POWER_REQUEST_CONTEXT_VERSION = 0
POWER_REQUEST_CONTEXT_SIMPLE_STRING = 0x1
POWER_REQUEST_SYSTEM_REQUIRED = 1
POWER_REQUEST_EXECUTION_REQUIRED = 3
PROCESS_POWER_THROTTLING_INFO_CLASS = 4
PROCESS_POWER_THROTTLING_CURRENT_VERSION = 1
PROCESS_POWER_THROTTLING_EXECUTION_SPEED = 0x1
_INVALID_HANDLE_VALUES = frozenset({None, 0, -1, 0xFFFFFFFF, 0xFFFFFFFFFFFFFFFF})
DEFAULT_RUN_CMD_TIMEOUT_SEC = 600.0
DEFAULT_FFPROBE_TIMEOUT_SEC = 60.0
DEFAULT_LOUDNORM_TIMEOUT_SEC = 600.0


class _ReasonContextDetailed(ctypes.Structure):
    _fields_ = [
        ("LocalizedReasonModule", ctypes.c_void_p),
        ("LocalizedReasonId", ctypes.c_uint32),
        ("ReasonStringCount", ctypes.c_uint32),
        ("ReasonStrings", ctypes.c_void_p),
    ]


class _ReasonContextUnion(ctypes.Union):
    _fields_ = [
        ("Detailed", _ReasonContextDetailed),
        ("SimpleReasonString", ctypes.c_wchar_p),
    ]


class REASON_CONTEXT(ctypes.Structure):
    _anonymous_ = ("Reason",)
    _fields_ = [
        ("Version", ctypes.c_uint32),
        ("Flags", ctypes.c_uint32),
        ("Reason", _ReasonContextUnion),
    ]


class PROCESS_POWER_THROTTLING_STATE(ctypes.Structure):
    _fields_ = [
        ("Version", ctypes.c_uint32),
        ("ControlMask", ctypes.c_uint32),
        ("StateMask", ctypes.c_uint32),
    ]


def get_subprocess_priority_kwargs(platform_name: str | None = None) -> dict[str, int]:
    """Returns BELOW_NORMAL_PRIORITY_CLASS | CREATE_NO_WINDOW creationflags on Windows."""
    plat = platform_name if platform_name is not None else os.name
    if plat == "nt":
        return {"creationflags": WINDOWS_BELOW_NORMAL_PRIORITY_CLASS | WINDOWS_CREATE_NO_WINDOW}
    return {}


class WindowsRenderAwakeGuard:
    """
    v4.6.2 3-Katmanli Windows Uyku & Modern Standby Anti-Suspend Kalkani (Saf stdlib ctypes).

    Katman A: SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_AWAYMODE_REQUIRED)
              + 45 sn heartbeat.
    Katman B: PowerCreateRequest + PowerSetRequest(PowerRequestExecutionRequired=3,
              PowerRequestSystemRequired=1) — Windows 11 DAM/Modern Standby surec dondurmasini engeller.
    Katman C: SetProcessInformation(ProcessPowerThrottling=4, ControlMask=1, StateMask=0)
              — EcoQoS / Efficiency Mode kisitlamasini devre disi birakir.
    """

    ES_CONTINUOUS = ES_CONTINUOUS
    ES_SYSTEM_REQUIRED = ES_SYSTEM_REQUIRED
    ES_AWAYMODE_REQUIRED = ES_AWAYMODE_REQUIRED
    POWER_REQUEST_CONTEXT_VERSION = POWER_REQUEST_CONTEXT_VERSION
    POWER_REQUEST_CONTEXT_SIMPLE_STRING = POWER_REQUEST_CONTEXT_SIMPLE_STRING
    POWER_REQUEST_SYSTEM_REQUIRED = POWER_REQUEST_SYSTEM_REQUIRED
    POWER_REQUEST_EXECUTION_REQUIRED = POWER_REQUEST_EXECUTION_REQUIRED
    PROCESS_POWER_THROTTLING_INFO_CLASS = PROCESS_POWER_THROTTLING_INFO_CLASS
    PROCESS_POWER_THROTTLING_CURRENT_VERSION = PROCESS_POWER_THROTTLING_CURRENT_VERSION
    PROCESS_POWER_THROTTLING_EXECUTION_SPEED = PROCESS_POWER_THROTTLING_EXECUTION_SPEED

    def __init__(
        self,
        platform_name: str | None = None,
        set_state_fn: Callable[[int], int] | None = None,
        heartbeat_interval_sec: float = 45.0,
        power_api: object | None = None,
        throttling_api: object | None = None,
        reason_text: str = "Belgesel Studyosu Active Render",
    ) -> None:
        self._platform = platform_name if platform_name is not None else sys.platform
        self._set_state_fn = set_state_fn
        self._heartbeat_interval_sec = max(0.001, float(heartbeat_interval_sec))
        self._power_api = power_api
        self._throttling_api = throttling_api
        self._reason_text = str(reason_text or "Belgesel Studyosu Active Render")
        self._resolved_fn: Callable[[int], int] | None = None
        self._resolved_power_api: tuple[
            Callable[..., object],
            Callable[..., object],
            Callable[..., object] | None,
            Callable[..., object] | None,
        ] | None = None
        self._power_request_handle: object | None = None
        self._active_power_request_types: list[int] = []
        self._reason_ctx_ref: REASON_CONTEXT | None = None
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._active = False
        self._execution_state_active = False
        self._power_request_active = False
        self._eco_qos_disabled = False
        self._active_layers: tuple[str, ...] = ()
        self._mode_label = ""

    @property
    def active(self) -> bool:
        return self._active

    @property
    def execution_state_active(self) -> bool:
        return self._execution_state_active

    @property
    def power_request_active(self) -> bool:
        return self._power_request_active

    @property
    def eco_qos_disabled(self) -> bool:
        return self._eco_qos_disabled

    @property
    def active_layers(self) -> tuple[str, ...]:
        return self._active_layers

    @property
    def thread(self) -> threading.Thread | None:
        return self._thread

    @staticmethod
    def _lookup_api_member(api_obj: object, *names: str):
        for name in names:
            if isinstance(api_obj, dict):
                val = api_obj.get(name)
            else:
                val = getattr(api_obj, name, None)
            if callable(val):
                return val
        return None

    @staticmethod
    def _is_valid_handle(handle: object) -> bool:
        raw = handle.value if isinstance(handle, ctypes.c_void_p) else handle
        return raw not in _INVALID_HANDLE_VALUES

    def _resolve_set_state_fn(self) -> Callable[[int], int]:
        if self._set_state_fn is not None:
            return self._set_state_fn
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        fn = kernel32.SetThreadExecutionState
        try:
            fn.argtypes = [ctypes.c_uint]
            fn.restype = ctypes.c_uint
        except Exception:
            pass
        return fn

    def _resolve_power_api(
        self,
    ) -> tuple[
        Callable[..., object],
        Callable[..., object],
        Callable[..., object] | None,
        Callable[..., object] | None,
    ] | None:
        if self._power_api is not None:
            create_fn = self._lookup_api_member(
                self._power_api, "PowerCreateRequest", "create_request"
            )
            set_fn = self._lookup_api_member(
                self._power_api, "PowerSetRequest", "set_request"
            )
            clear_fn = self._lookup_api_member(
                self._power_api, "PowerClearRequest", "clear_request"
            )
            close_fn = self._lookup_api_member(
                self._power_api, "CloseHandle", "close_handle"
            )
            if create_fn is None or set_fn is None:
                return None
            return (create_fn, set_fn, clear_fn, close_fn)

        try:
            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            create_fn = getattr(kernel32, "PowerCreateRequest", None)
            set_fn = getattr(kernel32, "PowerSetRequest", None)
            clear_fn = getattr(kernel32, "PowerClearRequest", None)
            close_fn = getattr(kernel32, "CloseHandle", None)
            if create_fn is None or set_fn is None:
                return None
            try:
                create_fn.argtypes = [ctypes.POINTER(REASON_CONTEXT)]
                create_fn.restype = ctypes.c_void_p
                set_fn.argtypes = [ctypes.c_void_p, ctypes.c_int]
                set_fn.restype = ctypes.c_int
                if clear_fn is not None:
                    clear_fn.argtypes = [ctypes.c_void_p, ctypes.c_int]
                    clear_fn.restype = ctypes.c_int
                if close_fn is not None:
                    close_fn.argtypes = [ctypes.c_void_p]
                    close_fn.restype = ctypes.c_int
            except Exception:
                pass
            return (create_fn, set_fn, clear_fn, close_fn)
        except Exception:
            return None

    def _resolve_throttling_api(
        self,
    ) -> tuple[Callable[[], object], Callable[..., object]] | None:
        if self._throttling_api is not None:
            if callable(self._throttling_api):
                return (lambda: -1, self._throttling_api)
            set_info_fn = self._lookup_api_member(
                self._throttling_api, "SetProcessInformation", "set_process_information"
            )
            if set_info_fn is None:
                return None
            get_proc_fn = (
                self._lookup_api_member(
                    self._throttling_api, "GetCurrentProcess", "get_current_process"
                )
                or (lambda: -1)
            )
            return (get_proc_fn, set_info_fn)

        try:
            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            get_proc_fn = getattr(kernel32, "GetCurrentProcess", None)
            set_info_fn = getattr(kernel32, "SetProcessInformation", None)
            if get_proc_fn is None or set_info_fn is None:
                return None
            try:
                get_proc_fn.argtypes = []
                get_proc_fn.restype = ctypes.c_void_p
                set_info_fn.argtypes = [
                    ctypes.c_void_p,
                    ctypes.c_int,
                    ctypes.c_void_p,
                    ctypes.c_uint32,
                ]
                set_info_fn.restype = ctypes.c_int
            except Exception:
                pass
            return (get_proc_fn, set_info_fn)
        except Exception:
            return None

    def _heartbeat_loop(self) -> None:
        while not self._stop_event.wait(self._heartbeat_interval_sec):
            fn = self._resolved_fn
            if fn is None:
                break
            try:
                fn(self.ES_SYSTEM_REQUIRED)
            except Exception:
                pass

    def __enter__(self) -> "WindowsRenderAwakeGuard":
        self._active = False
        self._execution_state_active = False
        self._power_request_active = False
        self._eco_qos_disabled = False
        self._active_layers = ()
        self._mode_label = ""
        self._resolved_fn = None
        self._resolved_power_api = None
        self._power_request_handle = None
        self._active_power_request_types = []
        self._reason_ctx_ref = None
        self._thread = None
        self._stop_event.clear()

        if self._platform != "win32":
            return self

        # Katman A: SetThreadExecutionState + 45 sn heartbeat
        try:
            fn = self._resolve_set_state_fn()
            self._resolved_fn = fn
            primary_flags = (
                self.ES_CONTINUOUS | self.ES_SYSTEM_REQUIRED | self.ES_AWAYMODE_REQUIRED
            )
            res = fn(primary_flags)
            if res:
                self._execution_state_active = True
                self._mode_label = "ES_SYSTEM_REQUIRED | ES_AWAYMODE_REQUIRED"
            else:
                fallback_flags = self.ES_CONTINUOUS | self.ES_SYSTEM_REQUIRED
                fallback_res = fn(fallback_flags)
                if fallback_res:
                    self._execution_state_active = True
                    self._mode_label = "ES_SYSTEM_REQUIRED"
            if self._execution_state_active:
                self._thread = threading.Thread(
                    target=self._heartbeat_loop,
                    name="WindowsRenderAwakeGuard",
                    daemon=True,
                )
                self._thread.start()
        except Exception:
            self._execution_state_active = False
            self._resolved_fn = None

        # Katman B: PowerCreateRequest + PowerSetRequest (ExecutionRequired & SystemRequired)
        try:
            power_fns = self._resolve_power_api()
            if power_fns is not None:
                create_fn, set_fn, _clear_fn, close_fn = power_fns
                self._resolved_power_api = power_fns
                ctx = REASON_CONTEXT()
                ctx.Version = self.POWER_REQUEST_CONTEXT_VERSION
                ctx.Flags = self.POWER_REQUEST_CONTEXT_SIMPLE_STRING
                ctx.SimpleReasonString = ctypes.c_wchar_p(self._reason_text)
                self._reason_ctx_ref = ctx
                handle = create_fn(ctypes.byref(ctx))
                if self._is_valid_handle(handle):
                    applied_types: list[int] = []
                    for req_type in (
                        self.POWER_REQUEST_EXECUTION_REQUIRED,
                        self.POWER_REQUEST_SYSTEM_REQUIRED,
                    ):
                        try:
                            if set_fn(handle, req_type):
                                applied_types.append(req_type)
                        except Exception:
                            pass
                    if applied_types:
                        self._power_request_handle = handle
                        self._active_power_request_types = applied_types
                        self._power_request_active = True
                    elif close_fn is not None:
                        try:
                            close_fn(handle)
                        except Exception:
                            pass
        except Exception:
            self._power_request_active = False

        # Katman C: SetProcessInformation (ProcessPowerThrottling EcoQoS-OFF)
        try:
            throttling_fns = self._resolve_throttling_api()
            if throttling_fns is not None:
                get_proc_fn, set_info_fn = throttling_fns
                proc_handle = get_proc_fn()
                state = PROCESS_POWER_THROTTLING_STATE(
                    Version=self.PROCESS_POWER_THROTTLING_CURRENT_VERSION,
                    ControlMask=self.PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
                    StateMask=0,
                )
                if set_info_fn(
                    proc_handle,
                    self.PROCESS_POWER_THROTTLING_INFO_CLASS,
                    ctypes.byref(state),
                    ctypes.sizeof(state),
                ):
                    self._eco_qos_disabled = True
        except Exception:
            self._eco_qos_disabled = False

        layers: list[str] = []
        if self._execution_state_active:
            layers.append("ExecutionState")
        if self._power_request_active:
            if self.POWER_REQUEST_EXECUTION_REQUIRED in self._active_power_request_types:
                layers.append("PowerRequestExecutionRequired")
            if self.POWER_REQUEST_SYSTEM_REQUIRED in self._active_power_request_types:
                layers.append("PowerRequestSystemRequired")
        if self._eco_qos_disabled:
            layers.append("EcoQoS-OFF")

        self._active_layers = tuple(layers)
        self._active = len(layers) > 0
        if self._active:
            print(
                f"[POWER] Windows anti-suspend kalkanı aktif ({' + '.join(layers)})",
                flush=True,
            )
        else:
            print(
                "[POWER] Uyarı: Windows anti-suspend kalkanı etkinleştirilemedi; "
                "render devam ediyor.",
                flush=True,
            )
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> bool:
        self._stop_event.set()
        if self._thread is not None:
            try:
                self._thread.join(timeout=2.0)
            except Exception:
                pass
            self._thread = None

        cleaned_any = False

        # Katman B temizligi: PowerClearRequest + CloseHandle (istisna/iptal durumunda bile)
        if self._power_request_handle is not None and self._resolved_power_api is not None:
            _create_fn, _set_fn, clear_fn, close_fn = self._resolved_power_api
            handle = self._power_request_handle
            req_types = list(self._active_power_request_types)
            self._power_request_handle = None
            self._active_power_request_types = []
            self._power_request_active = False
            if clear_fn is not None:
                for req_type in reversed(req_types):
                    try:
                        clear_fn(handle, req_type)
                    except Exception:
                        pass
            if close_fn is not None:
                try:
                    close_fn(handle)
                except Exception:
                    pass
            cleaned_any = True

        # Katman A temizligi: SetThreadExecutionState(ES_CONTINUOUS)
        if self._execution_state_active and self._resolved_fn is not None:
            try:
                self._resolved_fn(self.ES_CONTINUOUS)
                cleaned_any = True
            except Exception as exc:
                print(
                    f"[POWER] Uyarı: Windows güç yönetimi normale döndürülemedi ({exc}).",
                    flush=True,
                )
            finally:
                self._execution_state_active = False

        if cleaned_any:
            print("[POWER] Windows güç yönetimi normale döndürüldü.", flush=True)

        self._active = False
        self._eco_qos_disabled = False
        self._reason_ctx_ref = None
        return False


def configure_opencv_single_thread(cv2_mod) -> dict[str, bool | int]:
    """Locks OpenCV to single-threaded CPU execution and disables OpenCL to prevent thread-storms."""
    threads_set = False
    opencl_disabled = False
    try:
        if hasattr(cv2_mod, "setNumThreads"):
            cv2_mod.setNumThreads(1)
            threads_set = True
    except Exception:
        pass
    try:
        ocl = getattr(cv2_mod, "ocl", None)
        if ocl is not None and hasattr(ocl, "setUseOpenCL"):
            ocl.setUseOpenCL(False)
            opencl_disabled = True
    except Exception:
        pass
    return {"threads": 1 if threads_set else 0, "opencl_disabled": opencl_disabled}


def compute_safe_render_workers(
    cpu_cores: int,
    requested_workers: int = 0,
    subpixel_backend: str = "ffmpeg_supersample",
    is_gpu: bool = False,
) -> tuple[int, int]:
    """
    Computes safe (workers, threads_per_worker) preventing CPU lockups when sub-pixel
    cv2/pil rendering is active.
    """
    safe_cores = max(1, int(cpu_cores or 4))
    subpixel_active = subpixel_backend in ("cv2", "pil")
    if subpixel_active:
        auto_cap = min(2, max(1, safe_cores // 4))
        if requested_workers > 0:
            workers = max(1, min(3, int(requested_workers)))
        else:
            workers = auto_cap
        threads_per_worker = 2
        return workers, threads_per_worker

    if requested_workers > 0:
        workers = max(1, min(12, int(requested_workers)))
    elif is_gpu:
        workers = min(3, max(2, safe_cores // 2))
    else:
        workers = 1 if safe_cores <= 2 else max(2, min(4, safe_cores // 2))
    threads_per_worker = max(2, min(4, safe_cores // workers))
    return workers, threads_per_worker


def format_progress_line(
    phase: int,
    pct: float,
    eta_sec: float | int | None,
    label: str,
) -> str:
    """Formats standard v4.4-C telemetry line parsed by server.ts and Step3Export.tsx."""
    safe_phase = 3 if phase >= 3 else (2 if phase == 2 else 1)
    safe_pct = max(0.0, min(100.0, round(float(pct), 1)))
    if eta_sec is None or not math.isfinite(float(eta_sec)) or float(eta_sec) < 0:
        safe_eta = -1
    else:
        safe_eta = max(0, int(round(float(eta_sec))))
    safe_label = str(label or "").replace('"', "'").replace("\n", " ").replace("\r", " ").strip()
    return f'[PROGRESS] phase={safe_phase} pct={safe_pct:.1f} eta_sec={safe_eta} label="{safe_label}"'


class ThreePhaseProgressTracker:
    """
    v4.4-C / v4.5.2 Honest 3-Phase Progress & 8-Scene EMA ETA Tracker:
      - Phase 1 Prep (optional, 0.5% -> prep_end_pct): Video/Animation 1080p/30fps prep
      - Phase 1 Scenes (prep_end_pct -> 75%): Scene rendering
      - Phase 2 (75% -> 88%): Concatenation, transitions & overlays
      - Phase 3 (88% -> 100%): Broadcast Audio Master (-14 LUFS) & Final Mux
      - 100% is ONLY reached after the final output file is verified on disk.
    """

    def __init__(
        self,
        total_scenes: int,
        total_video_sec: float = 0.0,
        ema_window: int = 8,
        prep_end_pct: float = 0.0,
    ) -> None:
        self.total_scenes = max(1, int(total_scenes))
        self.total_video_sec = max(0.0, float(total_video_sec))
        self.ema_window = max(2, int(ema_window))
        self.ema_alpha = 2.0 / float(self.ema_window + 1)
        self.recent_scene_secs: list[float] = []
        self.ema_sec_per_scene: float | None = None
        self.phase2_buffer_sec = max(8.0, min(45.0, self.total_scenes * 0.15))
        self.phase3_buffer_sec = max(12.0, min(90.0, self.total_video_sec * 0.04))
        self.last_done = 0
        self.prep_start_pct = 0.5
        self.prep_end_pct = max(0.0, min(20.0, float(prep_end_pct)))

    def compute_prep_pct(self, done: int, total: int) -> float:
        if self.prep_end_pct <= 0.0:
            return 0.0
        t = max(1, int(total))
        d = max(0, min(t, int(done)))
        span = max(0.0, self.prep_end_pct - self.prep_start_pct)
        return round(self.prep_start_pct + span * float(d) / float(t), 1)

    def format_phase1_prep(
        self,
        done: int,
        total: int,
        label: str = "Faz 1/3 — Video & Animasyon Hazırlık",
        eta_sec: float | int | None = None,
    ) -> str:
        t = max(1, int(total))
        d = max(0, min(t, int(done)))
        pct = self.compute_prep_pct(d, t)
        return format_progress_line(1, pct, eta_sec, f"{label} ({d}/{t})")

    def compute_phase1_pct(self, done: int, total: int | None = None) -> float:
        t = max(1, int(total if total is not None else self.total_scenes))
        d = max(0, min(t, int(done)))
        base = self.prep_end_pct
        span = 75.0 - base
        return round(base + span * float(d) / float(t), 1)

    def record_scene_completion(self, scene_interval_sec: float, done: int) -> tuple[float, int | None]:
        interval = max(0.05, float(scene_interval_sec))
        self.recent_scene_secs.append(interval)
        if len(self.recent_scene_secs) > self.ema_window:
            self.recent_scene_secs = self.recent_scene_secs[-self.ema_window :]
        if self.ema_sec_per_scene is None:
            self.ema_sec_per_scene = interval
        else:
            self.ema_sec_per_scene = (
                self.ema_alpha * interval + (1.0 - self.ema_alpha) * self.ema_sec_per_scene
            )
        self.last_done = max(self.last_done, int(done))
        pct = self.compute_phase1_pct(self.last_done, self.total_scenes)
        remaining_scenes = max(0, self.total_scenes - self.last_done)
        eta_sec = int(
            round(
                remaining_scenes * self.ema_sec_per_scene
                + self.phase2_buffer_sec
                + self.phase3_buffer_sec
            )
        )
        return pct, max(1, eta_sec)

    def format_phase1(self, done: int, label: str = "Faz 1/3 — Sahne Render") -> str:
        pct = self.compute_phase1_pct(done, self.total_scenes)
        if self.ema_sec_per_scene is None:
            eta: int | None = None
        else:
            rem = max(0, self.total_scenes - max(0, int(done)))
            eta = max(
                1,
                int(round(rem * self.ema_sec_per_scene + self.phase2_buffer_sec + self.phase3_buffer_sec)),
            )
        return format_progress_line(1, pct, eta, f"{label} ({done}/{self.total_scenes})")

    def format_phase2(self, progress_in_phase: float = 0.0, label: str = "Faz 2/3 — Birleştirme, Geçişler & Bindirmeler") -> str:
        frac = max(0.0, min(1.0, float(progress_in_phase)))
        pct = round(75.0 + 13.0 * frac, 1)
        eta = max(1, int(round(self.phase2_buffer_sec * (1.0 - frac) + self.phase3_buffer_sec)))
        return format_progress_line(2, pct, eta, label)

    def format_phase3(self, progress_in_phase: float = 0.0, label: str = "Faz 3/3 — Broadcast Ses Master (-14 LUFS) & Final Mux") -> str:
        # Clamp below 99.5% until verified complete
        frac = max(0.0, min(0.95, float(progress_in_phase)))
        pct = round(88.0 + 11.5 * frac, 1)
        eta = max(1, int(round(self.phase3_buffer_sec * (1.0 - frac))))
        return format_progress_line(3, pct, eta, label)

    def format_verified_complete(self, final_output_path: Path, label: str = "Faz 3/3 — Tamamlandı ve Doğrulandı") -> str | None:
        """Only emits 100.0% after the final rendered file exists and is non-empty on disk."""
        if final_output_path.exists() and final_output_path.is_file() and final_output_path.stat().st_size > 0:
            return format_progress_line(3, 100.0, 0, label)
        return None


_RENDER_ENGINE_DIR = str(Path(__file__).resolve().parent)
if _RENDER_ENGINE_DIR not in sys.path:
    sys.path.insert(0, _RENDER_ENGINE_DIR)
import atmosphere_fx  # noqa: E402
import micro_sfx  # noqa: E402

LOSSLESS_AUDIO_EXTS = {".wav", ".aif", ".aiff", ".flac"}
VIDEO_EXTS = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}
IMAGE_MEDIA_TYPES = {"ai_image", "stock_image"}
VIDEO_MEDIA_TYPES = {"stock_video", "ai_video", "motion_graphic"}
SINGLE_AXIS_CAMERA_MOTIONS: tuple[str, ...] = (
    "zoom_in",
    "zoom_out",
    "pan_left",
    "pan_right",
    "tilt_up",
    "tilt_down",
    "pan_zoom_diag",
)
COMPOUND_CAMERA_MOTIONS: tuple[str, ...] = (
    "zoom_then_pan_right",
    "zoom_breathe",
    "pan_left_then_zoom_in",
    "orbit_drift",
    "zoom_out_then_pan_left",
    "tilt_up_then_zoom",
)
COMPOUND_CAMERA_MIN_DURATION_SEC = 5.0
DEFAULT_ZOOM_SPEED_PER_SEC = 0.0065
MIN_EFFECTIVE_ZOOM_SPEED_PER_SEC = 0.0060
MAX_EFFECTIVE_ZOOM_SPEED_PER_SEC = 0.0120
COMPOUND_ZOOMPAN_SUPERSAMPLE_W = 2560
COMPOUND_ZOOMPAN_SUPERSAMPLE_H = 1440
VALID_CAMERA_MOTIONS = set(SINGLE_AXIS_CAMERA_MOTIONS) | set(COMPOUND_CAMERA_MOTIONS)
CAMERA_MOTION_LABELS = {
    "zoom_in": "Zoom In",
    "zoom_out": "Zoom Out",
    "pan_left": "Pan Sol",
    "pan_right": "Pan Sag",
    "tilt_up": "Tilt Yukari",
    "tilt_down": "Tilt Asagi",
    "pan_zoom_diag": "Capraz Pan+Zoom",
    "zoom_then_pan_right": "Yaklas + Saga Kay",
    "pan_left_then_zoom_in": "Sola Tara + Odaklan",
    "zoom_out_then_pan_left": "Geri Cekil + Sola Kay",
    "tilt_up_then_zoom": "Yukari Tilt + Odaklan",
    "zoom_breathe": "Nefes Alan Duble Zoom",
    "orbit_drift": "Hafif Donen + Zoom",
}

# v3.8-B: Cinematic Transition Director, Zero-Drift Chunked Stitching & Tactile Audio Bridges
EDITORIAL_PANEL_TEMPLATES = frozenset({
    "route_map",
    "timeline_bar",
    "data_chart",
    "highlighter_doc",
    "split_compare",
})
ALLOWED_XFADE_TRANSITIONS = frozenset({
    "fade",
    "fadeblack",
    "smoothleft",
    "cut",
})
XFADE_CHUNK_SIZE = 16
CONCAT_CHUNK_SEGMENTS = 32  # 16 scenes x 2 segments (body + xfade)
BRAND_TRANSITION_SEC = 0.45
REAL_SFX_AUDIO_EXTS = frozenset({".mp3", ".wav", ".ogg", ".m4a", ".flac", ".aac"})
CHAPTER_BRIDGE_CATEGORIES = ("chapter", "transition", "whoosh", "impact", "boom")
EDITORIAL_BRIDGE_CATEGORIES = ("page_turn", "paper", "whoosh", "ui", "click")
CHAPTER_BRIDGE_DB = -18.0
EDITORIAL_BRIDGE_DB = -21.0
TRANSITION_SFX_COLLISION_WINDOW_SEC = 1.5

# v3.9-B + v4.0-A: Broadcast Audio Engineer (-14 LUFS YouTube Master, <= -1.0 dBTP Lock, Auto BGM Norm, Breathing Sidechain, Chapter Swell)
BROADCAST_TARGET_LUFS = -14.0
BROADCAST_TARGET_TP = -1.0
BROADCAST_LOUDNORM_TP = -2.0
BROADCAST_FINAL_LIMITER_DB = -1.8
BROADCAST_TARGET_LRA = 11.0
VOICE_TARGET_LUFS = -15.5
VOICE_GAIN_MIN_DB = -12.0
VOICE_GAIN_MAX_DB = 14.0
VOICE_HIGHPASS_HZ = 75
VOICE_LIMITER_DB = -1.2
BGM_TARGET_LUFS = -15.5
BGM_GAIN_MIN_DB = -18.0
BGM_GAIN_MAX_DB = 18.0
BGM_BREATHING_FLOOR_DB = -16.0
BGM_DEFAULT_LEGACY_DUCK_DB = -24.0
BGM_USER_TRIM_MIN_DB = -8.0
BGM_USER_TRIM_MAX_DB = 6.0
BGM_CHAPTER_SWELL_DB = 4.5
BGM_CHAPTER_PAUSE_SWELL_DB = 5.0
BGM_CHAPTER_SWELL_PRE_SEC = 0.5
BGM_CHAPTER_SWELL_POST_SEC = 1.4
CHAPTER_PAUSE_MAX_SEC = 6.0
SILENCE_SNAP_WINDOW_SEC = 0.85
SILENCE_SNAP_DEEP_DBFS = -42.0
SILENCE_SNAP_SPEECH_DBFS = -32.0
SILENCE_SNAP_FRAME_MS = 20
SILENCE_SNAP_HOP_MS = 10
BGM_VOCAL_EQ_FREQ_HZ = 1800
BGM_VOCAL_EQ_Q = 0.9
BGM_VOCAL_EQ_GAIN_DB = -4.0
BGM_SIDECHAIN_THRESHOLD = 0.025
BGM_SIDECHAIN_RATIO = 4.5
BGM_SIDECHAIN_ATTACK_MS = 90.0
BGM_SIDECHAIN_RELEASE_MS = 950.0
BGM_SIDECHAIN_KNEE = 4.0
NARRATION_CLIPPING_WARN_TP = -0.2
NARRATION_TOO_QUIET_WARN_LUFS = -32.0

# v4.0-A: Smooth Video Policy (Zero Judder >= 0.88x or 1.0x Natural + Seamless Last-Frame Ken Burns Tail)
VIDEO_GENTLE_SLOWMO_MIN_SPEED = 0.88
VIDEO_GENTLE_SLOWMO_MAX_GAP_SEC = 1.0
VIDEO_TAIL_TRIM_SAFE_SEC = 0.12
VIDEO_KEN_BURNS_TAIL_ZOOM = 1.08
VIDEO_CHAPTER_LEAD_IN_ZOOM = 1.04

# v4.7.5: Automatic Black Edge Trimmer for External Video Clips (head/tail only, NEVER mid-clip dark scenes)
VIDEO_BLACK_EDGE_SCAN_SEC = 0.75
VIDEO_BLACK_EDGE_MIN_DUR_SEC = 0.04
VIDEO_BLACK_EDGE_PIX_TH = 0.12
VIDEO_BLACK_EDGE_ATTACH_TOL_SEC = 0.05
VIDEO_BLACK_EDGE_MAX_TRIM_SEC = 0.65
VIDEO_BLACK_EDGE_SAFETY_PAD_SEC = 0.04
VIDEO_BLACK_EDGE_MIN_CLEAN_DUR_SEC = 1.50
VIDEO_BLACK_EDGE_TIMEOUT_SEC = 15.0
VIDEO_BLACK_EDGE_EXTS = frozenset({".mp4", ".mov", ".webm", ".mkv", ".m4v", ".avi"})

# v4.1-B: Viral Red-White YouTube RGBA Engagement Overlays & Local SFX Sync
CTA_VARIANT_DURATIONS: dict[str, float] = {
    "early_like": 7.0,
    "mid_subscribe": 8.5,
    "closing_farewell": 9.0,
}
CTA_CLOSING_TAIL_MARGIN_SEC = 0.8
CTA_CHAPTER_AVOID_SEC = 8.0
CTA_SFX_WHOOSH_CATEGORIES = ("whoosh", "transition")
CTA_SFX_CLICK_CATEGORIES = ("click", "ui", "pop")
CTA_SFX_BELL_CATEGORIES = ("bell", "chime")
CTA_SFX_WHOOSH_DB = -21.0
CTA_SFX_CLICK_DB = -17.0
CTA_SFX_BELL_DB = -18.0
CTA_SFX_COLLISION_WINDOW_SEC = TRANSITION_SFX_COLLISION_WINDOW_SEC
CTA_SFX_SILENT_NOTICE = (
    "[CTA-SFX] sfx-library/ içinde lokal UI/click/bell dosyası bulunamadı — sessiz CTA overlay uygulandı"
)

# v4.2-E + v4.4-A: Smart Subtle Atmosphere Visual FX & Dynamic Local Ambience Audio
AMBIENCE_AUDIO_BASE_DB = atmosphere_fx.AMBIENCE_DEFAULT_DB  # -30.0 dB
AMBIENCE_AUDIO_FADE_SEC = 0.65
AMBIENCE_PAUSE_BREATH_DB = 2.0

# v4.4-A: Spoken-Heading Chapter Pause Alignment & Sub-Pixel Camera Constants
CHAPTER_HEADING_SEARCH_BACK_SEC = 12.0
CHAPTER_HEADING_SEARCH_AHEAD_SEC = 35.0
CHAPTER_VALLEY_PRE_WINDOW_SEC = 1.60
CHAPTER_VALLEY_POST_WINDOW_SEC = 0.10
SUBPIXEL_FFMPEG_FALLBACK_W = 3840
SUBPIXEL_FFMPEG_FALLBACK_H = 2160

# v4.3-F: Scene MP4 Native Audio Isolation (Gemini Omni 1.2 Flash native audio MUST NEVER leak into narration/music mix)
SCENE_MP4_STRIP_NATIVE_AUDIO_DEFAULT = True


def should_extract_ai_video_audio(
    scene_meta: dict,
    clip_path: Path | str,
    enable_ai_video_audio: bool,
) -> bool:
    """
    v4.3-F Audio Isolation Guard:
    Guarantees that scene `.mp4` clips produced by Gemini Omni 1.2 Flash (or any AI video
    without explicit opt-in) NEVER leak native audio into the documentary narration/music mix.
    Visual streams in `prepare_video_scene` always map strictly `[i:v]` with `-an`.
    """
    if not enable_ai_video_audio:
        return False
    if str(scene_meta.get("media_type") or "").strip().lower() != "ai_video":
        return False
    raw = scene_meta.get("raw") if isinstance(scene_meta.get("raw"), dict) else {}
    if scene_meta.get("mute_native_audio") is True or raw.get("muteNativeAudio") is True:
        return False
    source_model = str(
        scene_meta.get("source_model")
        or raw.get("videoModel")
        or raw.get("sourceModel")
        or ""
    ).lower()
    if "omni" in source_model:
        return False
    clip_name = Path(str(clip_path)).name.lower()
    if "_omni" in clip_name or "omni_" in clip_name or "gemini-omni" in clip_name:
        return False
    return True


def _extract_scene_template(scene: dict | None) -> str:
    """Extracts normalized motion/visual template name from a scene dict (raw or parsed)."""
    if not isinstance(scene, dict):
        return ""
    for key in ("motionTemplate", "motion_template", "template", "visualType", "visual_type"):
        val = scene.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip().lower()
    ms = scene.get("motionSpec")
    if isinstance(ms, dict):
        tmpl = ms.get("template")
        if isinstance(tmpl, str) and tmpl.strip():
            return tmpl.strip().lower()
    raw = scene.get("raw")
    if isinstance(raw, dict):
        return _extract_scene_template(raw)
    return ""


def _extract_scene_chapter_key(scene: dict | None) -> str:
    """Extracts normalized chapter/section identifier from a scene dict (raw or parsed)."""
    if not isinstance(scene, dict):
        return ""
    for key in (
        "chapterTitle",
        "chapter_title",
        "chapter",
        "sectionTitle",
        "section_title",
        "section",
    ):
        val = scene.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            return str(val)
    raw = scene.get("raw")
    if isinstance(raw, dict):
        return _extract_scene_chapter_key(raw)
    return ""


def _extract_explicit_chapter_start_flag(scene: dict | None) -> bool | None:
    """Returns explicit boolean is_chapter_start / isChapterStart flag if present, else None."""
    if not isinstance(scene, dict):
        return None
    for key in ("is_chapter_start", "isChapterStart"):
        val = scene.get(key)
        if isinstance(val, bool):
            return val
    raw = scene.get("raw")
    if isinstance(raw, dict):
        return _extract_explicit_chapter_start_flag(raw)
    return None


def _extract_scene_duration(scene: dict | None, default_sec: float = 5.0) -> float:
    """Extracts scene duration in seconds from raw or parsed scene dict."""
    if not isinstance(scene, dict):
        return default_sec
    for key in ("durationSec", "duration_sec", "duration"):
        val = scene.get(key)
        if val is not None:
            try:
                f = float(val)
                if math.isfinite(f) and f > 0.0:
                    return f
            except (TypeError, ValueError):
                pass
    if "startSec" in scene and "endSec" in scene:
        try:
            diff = float(scene["endSec"]) - float(scene["startSec"])
            if math.isfinite(diff) and diff > 0.0:
                return diff
        except (TypeError, ValueError):
            pass
    raw = scene.get("raw")
    if isinstance(raw, dict):
        return _extract_scene_duration(raw, default_sec)
    return default_sec


def _is_chapter_start_scene(prev_scene: dict | None, next_scene: dict) -> bool:
    """Determines whether transitioning into `next_scene` opens a new documentary chapter."""
    explicit = _extract_explicit_chapter_start_flag(next_scene)
    if explicit is not None:
        return explicit
    next_ch = _extract_scene_chapter_key(next_scene)
    if not next_ch or prev_scene is None:
        return False
    prev_ch = _extract_scene_chapter_key(prev_scene)
    return next_ch != prev_ch


def select_scene_transition(prev_scene: dict, next_scene: dict) -> dict:
    """
    Pure cinematic transition director between two consecutive scenes (prev_scene -> next_scene).
    Returns {"transition": str, "duration": float, "reason": str}.

    Rules (v4.7.5 Zero-Transition-Black documentary pacing):
      1. Chapter start -> long silky cross-dissolve `fade`, 0.75s (zero black dip; `reason="chapter_start"`)
      2. Editorial panel template (`route_map`, `timeline_bar`, `data_chart`,
         `highlighter_doc`, `split_compare`) -> `smoothleft`, 0.40s
      3. Standard scene (archival photo/video/cinematic/living_photo/etc.) -> `fade`, 0.55s
      4. Short scene safety guard: if min(prev_dur, next_dur) < 3.0s, shrink duration to
         `min(dur, round(min_dur * 0.22, 2))`; if < 0.15s, emit crisp `cut` (0.0s).
    """
    if _is_chapter_start_scene(prev_scene, next_scene):
        trans_type = "fade"
        dur = 0.75
        reason = "chapter_start"
    elif _extract_scene_template(next_scene) in EDITORIAL_PANEL_TEMPLATES:
        trans_type = "smoothleft"
        dur = 0.40
        reason = "editorial_panel"
    else:
        trans_type = "fade"
        dur = 0.55
        reason = "standard_dissolve"

    prev_dur = _extract_scene_duration(prev_scene)
    next_dur = _extract_scene_duration(next_scene)
    min_dur = min(prev_dur, next_dur)
    if min_dur < 3.0:
        dur = min(dur, round(min_dur * 0.22, 2))

    if dur < 0.15:
        return {"transition": "cut", "duration": 0.0, "reason": "short_scene_cut"}

    return {"transition": trans_type, "duration": round(dur, 2), "reason": reason}


def resolve_scene_chapter_flags(
    scenes: list[dict],
    chapter_titles: list[dict] | None = None,
) -> list[dict]:
    """
    Produces shallow copies of `scenes` enriched with backward-compatible `is_chapter_start`
    and `_resolved_chapter_title` metadata derived from explicit scene fields and/or top-level
    `chapterTitles`. Index 0 is never marked `is_chapter_start=True` so `brand_intro -> scene 1`
    never triggers a double blackout.
    """
    n = len(scenes)
    if n == 0:
        return []

    scene_bounds: list[tuple[float, float]] = []
    cursor_sec = 0.0
    for sc in scenes:
        dur = _extract_scene_duration(sc, default_sec=0.1)
        try:
            raw_start = sc.get("startSec")
            start = max(0.0, float(raw_start)) if raw_start is not None else cursor_sec
        except (TypeError, ValueError):
            start = cursor_sec
        try:
            raw_end = sc.get("endSec")
            end = float(raw_end) if (raw_end is not None and float(raw_end) > start) else (start + dur)
        except (TypeError, ValueError):
            end = start + dur
        cursor_sec = end
        scene_bounds.append((start, end))

    chapter_start_map: dict[int, tuple[str, str]] = {}
    if isinstance(chapter_titles, list) and chapter_titles:
        valid_ch: list[tuple[float, str, str]] = []
        for c_idx, ch in enumerate(chapter_titles):
            if not isinstance(ch, dict):
                continue
            title = str(ch.get("title") or "").strip()
            if not title:
                continue
            try:
                ch_start = max(0.0, float(ch.get("startSec", 0.0)))
            except (TypeError, ValueError):
                ch_start = 0.0
            eyebrow = str(ch.get("eyebrow") or f"BOLUM {c_idx + 1}").strip()
            valid_ch.append((ch_start, eyebrow, title))
        valid_ch.sort(key=lambda item: item[0])

        for ch_start, eyebrow, title in valid_ch:
            target_idx = -1
            for k, (s_start, s_end) in enumerate(scene_bounds):
                if (s_start - 0.05) <= ch_start < s_end:
                    if k + 1 < n and (s_end - ch_start) <= 1.0 and (ch_start - s_start) > 2.0:
                        target_idx = k + 1
                    else:
                        target_idx = k
                    break
            if target_idx < 0:
                target_idx = min(range(n), key=lambda k: abs(scene_bounds[k][0] - ch_start))
            if target_idx >= 0 and target_idx not in chapter_start_map:
                chapter_start_map[target_idx] = (eyebrow, title)

    resolved: list[dict] = []
    active_ch: tuple[str, str] | None = None
    prev_explicit_key = ""
    for idx, sc in enumerate(scenes):
        copy_sc = dict(sc) if isinstance(sc, dict) else {}
        explicit_flag = _extract_explicit_chapter_start_flag(copy_sc)
        explicit_key = _extract_scene_chapter_key(copy_sc)
        started = chapter_start_map.get(idx)

        if started is not None:
            active_ch = started
            copy_sc.setdefault("chapter", started[0])
            copy_sc.setdefault("chapterTitle", started[1])
            copy_sc["is_chapter_start"] = (explicit_flag if explicit_flag is not None else True) if idx > 0 else False
            copy_sc["_resolved_chapter_title"] = started[1]
        elif active_ch is not None:
            copy_sc.setdefault("chapter", active_ch[0])
            copy_sc.setdefault("chapterTitle", active_ch[1])
            if explicit_flag is not None:
                copy_sc["is_chapter_start"] = explicit_flag if idx > 0 else False
            else:
                copy_sc["is_chapter_start"] = False
            copy_sc["_resolved_chapter_title"] = active_ch[1]
        elif explicit_flag is not None:
            copy_sc["is_chapter_start"] = explicit_flag if idx > 0 else False
            copy_sc["_resolved_chapter_title"] = explicit_key
        elif explicit_key:
            copy_sc["is_chapter_start"] = idx > 0 and explicit_key != prev_explicit_key
            copy_sc["_resolved_chapter_title"] = explicit_key
        else:
            copy_sc["_resolved_chapter_title"] = ""

        if explicit_key:
            prev_explicit_key = explicit_key
        elif active_ch is not None:
            prev_explicit_key = active_ch[1]
        resolved.append(copy_sc)

    return resolved


def select_after_hook_boundary(
    boundary_frames: list[int],
    fps: int = 30,
) -> tuple[int, int, float]:
    """
    v4.2-A: Selects the natural documentary hook boundary for YouTube algorithm-friendly
    `after_hook` brand intro placement (NEVER splits mid-scene or mid-sentence):
      1. If Scene #1 itself already reaches >= 14.0s -> place immediately after Scene #1 (idx=0).
      2. Else scan cumulative scene ends (excluding the last scene) for the FIRST scene end
         inside [14.0s, 35.0s].
      3. Else pick the scene end (excluding 0.0s and the last scene) closest to 20.0s.
    Returns `(hook_scene_index, hook_end_frame, hook_end_sec)`.
    If fewer than 2 scenes exist, returns `(-1, 0, 0.0)` so caller safely falls back to `start`.
    """
    n = len(boundary_frames) - 1
    if n < 2:
        return (-1, 0, 0.0)
    safe_fps = max(1, int(fps))

    # Candidate split points: after scene k (k in 0 .. n-2), NEVER 0.0s and NEVER after last scene
    candidates: list[tuple[int, int, float]] = [
        (k, boundary_frames[k + 1], boundary_frames[k + 1] / float(safe_fps))
        for k in range(n - 1)
    ]

    if candidates[0][2] >= 14.0:
        return candidates[0]

    for cand in candidates:
        if 14.0 <= cand[2] <= 35.0:
            return cand

    return min(candidates, key=lambda item: (abs(item[2] - 20.0), item[0]))


def map_narration_time_to_global(
    t_sec: float,
    intro_sec: float,
    intro_placement: str = "start",
    hook_end_sec: float = 0.0,
) -> float:
    """
    Maps a narration-relative timestamp (seconds) to the final video's global timeline:
      - `start` placement: every timestamp shifts by `+intro_sec`.
      - `after_hook` placement: timestamps `< hook_end_sec` stay `+0.0s`;
        timestamps `>= hook_end_sec` shift by exact `+intro_sec` (net intro duration).
    """
    t = max(0.0, float(t_sec))
    d = max(0.0, float(intro_sec))
    if d <= 0.0:
        return t
    if intro_placement == "after_hook" and float(hook_end_sec) > 0.0:
        return t if t < (float(hook_end_sec) - 1e-4) else (t + d)
    return t + d


def snap_split_to_silence_valley(
    audio_path: Path | str | None,
    target_t: float,
    window_sec: float = SILENCE_SNAP_WINDOW_SEC,
    min_t: float = 0.5,
    max_t: float | None = None,
    ffmpeg_bin: str | None = None,
    center_in_valley: bool = False,
    prefer_before_target: bool = False,
) -> dict:
    """
    v4.2-G / v4.4-A Zero-Syllable-Cut Silence Valley Catcher:
      - Reads ONLY `[max(0, target_t - window_sec), target_t + window_sec]` (clamped to `[min_t, max_t]`)
        via FFmpeg hybrid fast-seek at 48kHz mono PCM f32le (never decodes the full file).
      - Computes 20ms sliding-window (10ms hop) short-time RMS energy profile (dBFS).
      - Default (`center_in_valley=False`): if `target_t` is already inside deep silence (`< -42 dBFS`),
        avoids unnecessary shifting (exact v4.2-G compatibility).
      - Chapter-heading mode (`center_in_valley=True`, `prefer_before_target=True`): always locates
        the lowest-energy silence valley immediately preceding `target_t` (e.g. `[spoken_start - 1.6s,
        spoken_start + 0.10s]`) and locks onto its exact midpoint (even inside 2-3s natural TTS pauses).
    """
    safe_target = max(0.0, float(target_t))
    unchanged = {
        "target_t": safe_target,
        "snapped_t": safe_target,
        "delta_sec": 0.0,
        "rms_before_db": -120.0,
        "rms_after_db": -120.0,
        "snapped": False,
    }
    if audio_path is None:
        return unchanged
    audio_p = Path(audio_path)
    if not audio_p.is_file() or audio_p.stat().st_size <= 0:
        return unchanged

    safe_window = max(0.05, float(window_sec))
    lo_t = max(0.0, float(min_t) if min_t is not None else 0.0, safe_target - safe_window)
    hi_t = safe_target + safe_window
    if max_t is not None and math.isfinite(float(max_t)):
        hi_t = min(hi_t, float(max_t))
    if hi_t <= lo_t + 0.04:
        return unchanged

    eff_ffmpeg = ffmpeg_bin or shutil.which("ffmpeg")
    if not eff_ffmpeg:
        try:
            eff_ffmpeg, _ = check_ffmpeg()
        except SystemExit:
            return unchanged

    pre_seek = max(0.0, lo_t - 0.5)
    fine_seek = max(0.0, lo_t - pre_seek)
    read_dur = max(0.04, hi_t - lo_t)
    cmd = [
        eff_ffmpeg,
        "-nostdin",
        "-hide_banner",
        "-loglevel", "error",
        "-ss", f"{pre_seek:.6f}",
        "-i", str(audio_p),
        "-ss", f"{fine_seek:.6f}",
        "-t", f"{read_dur:.6f}",
        "-vn",
        "-ac", "1",
        "-ar", "48000",
        "-f", "f32le",
        "-",
    ]
    try:
        proc = subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=False,
            timeout=DEFAULT_FFPROBE_TIMEOUT_SEC,
            **get_subprocess_priority_kwargs(),
        )
    except Exception:
        return unchanged
    if proc.returncode != 0 or not proc.stdout:
        return unchanged

    raw = proc.stdout
    n_samples = len(raw) // 4
    sr = 48000
    hop_samples = int(sr * SILENCE_SNAP_HOP_MS / 1000)    # 480 (10ms)
    win_samples = int(sr * SILENCE_SNAP_FRAME_MS / 1000)  # 960 (20ms)
    if n_samples < win_samples:
        return unchanged

    pcm = array.array("f")
    pcm.frombytes(raw[: n_samples * 4])
    if sys.byteorder != "little":
        pcm.byteswap()

    n_chunks = n_samples // hop_samples
    if n_chunks < 2:
        return unchanged

    chunk_sq: list[float] = []
    for c in range(n_chunks):
        start_s = c * hop_samples
        end_s = start_s + hop_samples
        acc = 0.0
        for val in pcm[start_s:end_s]:
            acc += val * val
        chunk_sq.append(acc)

    rms_db: list[float] = []
    t_centers: list[float] = []
    inv_win = 1.0 / float(win_samples)
    hop_sec = SILENCE_SNAP_HOP_MS / 1000.0
    for k in range(n_chunks - 1):
        mean_sq = (chunk_sq[k] + chunk_sq[k + 1]) * inv_win
        db = 10.0 * math.log10(mean_sq) if mean_sq > 1e-12 else -120.0
        rms_db.append(db)
        t_centers.append(lo_t + (k + 1) * hop_sec)

    m = len(rms_db)
    if m < 2:
        return unchanged

    target_idx = min(range(m), key=lambda idx: abs(t_centers[idx] - safe_target))
    rms_before_db = rms_db[target_idx]

    # Already inside deep silence (< -42 dBFS): keep exact target_t in default mode
    if not center_in_valley and rms_before_db < SILENCE_SNAP_DEEP_DBFS:
        return {
            "target_t": safe_target,
            "snapped_t": safe_target,
            "delta_sec": 0.0,
            "rms_before_db": rms_before_db,
            "rms_after_db": rms_before_db,
            "snapped": False,
        }

    min_rms_db = min(rms_db)

    if not center_in_valley:
        # Between -42 and -32 dBFS: only snap if a clear deep silence valley exists
        if rms_before_db <= SILENCE_SNAP_SPEECH_DBFS:
            if min_rms_db >= SILENCE_SNAP_DEEP_DBFS or (rms_before_db - min_rms_db) < 6.0:
                return {
                    "target_t": safe_target,
                    "snapped_t": safe_target,
                    "delta_sec": 0.0,
                    "rms_before_db": rms_before_db,
                    "rms_after_db": rms_before_db,
                    "snapped": False,
                }
        else:
            # Target sits on loud speech (> -32 dBFS): if entire window is flat continuous tone, no valley exists
            if min_rms_db > -35.0 and (rms_before_db - min_rms_db) < 4.0:
                return {
                    "target_t": safe_target,
                    "snapped_t": safe_target,
                    "delta_sec": 0.0,
                    "rms_before_db": rms_before_db,
                    "rms_after_db": rms_before_db,
                    "snapped": False,
                }
    else:
        # In spoken-heading pre-valley centering mode, bail only if entire window is uniform loud speech
        if min_rms_db > -34.0 and (rms_before_db - min_rms_db) < 3.0:
            return {
                "target_t": safe_target,
                "snapped_t": safe_target,
                "delta_sec": 0.0,
                "rms_before_db": rms_before_db,
                "rms_after_db": rms_before_db,
                "snapped": False,
            }

    # Build contiguous lowest-energy valley blocks
    if min_rms_db < -45.0:
        valley_thresh = max(min_rms_db + 3.0, -45.0)
    elif min_rms_db < SILENCE_SNAP_DEEP_DBFS:
        valley_thresh = max(min_rms_db + 3.0, SILENCE_SNAP_DEEP_DBFS)
    else:
        valley_thresh = min_rms_db + 3.0

    blocks: list[tuple[int, int]] = []
    b_start: int | None = None
    for idx, db in enumerate(rms_db):
        if db <= valley_thresh:
            if b_start is None:
                b_start = idx
        else:
            if b_start is not None:
                blocks.append((b_start, idx - 1))
                b_start = None
    if b_start is not None:
        blocks.append((b_start, m - 1))

    if not blocks:
        return {
            "target_t": safe_target,
            "snapped_t": safe_target,
            "delta_sec": 0.0,
            "rms_before_db": rms_before_db,
            "rms_after_db": rms_before_db,
            "snapped": False,
        }

    # Prefer multi-frame silence blocks (>= 30ms) over single-frame dips when available
    multi_blocks = [blk for blk in blocks if (blk[1] - blk[0]) >= 1]
    cand_blocks = multi_blocks if multi_blocks else blocks

    if prefer_before_target:
        before_blocks = [
            blk for blk in cand_blocks
            if 0.5 * (t_centers[blk[0]] + t_centers[blk[1]]) <= (safe_target + 0.02)
        ]
        if before_blocks:
            cand_blocks = before_blocks

    def _block_rank(blk: tuple[int, int]) -> tuple[int, float, int]:
        s_i, e_i = blk
        mid_t = 0.5 * (t_centers[s_i] + t_centers[e_i])
        floor_db = max(-48.0, min(rms_db[s_i : e_i + 1]))
        energy_tier = int(round(floor_db / 3.0))
        if prefer_before_target:
            # Prefer the silence valley immediately preceding spoken_start (smallest gap to target_t)
            end_gap = max(0.0, safe_target - t_centers[e_i])
            return (energy_tier, end_gap, -(e_i - s_i))
        return (energy_tier, abs(mid_t - safe_target), -(e_i - s_i))

    best_s, best_e = min(cand_blocks, key=_block_rank)
    snapped_t = max(lo_t, min(hi_t, 0.5 * (t_centers[best_s] + t_centers[best_e])))
    snapped_idx = min(range(m), key=lambda idx: abs(t_centers[idx] - snapped_t))
    rms_after_db = rms_db[snapped_idx]

    if not center_in_valley and rms_after_db >= rms_before_db - 1.5:
        return {
            "target_t": safe_target,
            "snapped_t": safe_target,
            "delta_sec": 0.0,
            "rms_before_db": rms_before_db,
            "rms_after_db": rms_before_db,
            "snapped": False,
        }

    return {
        "target_t": safe_target,
        "snapped_t": snapped_t,
        "delta_sec": snapped_t - safe_target,
        "rms_before_db": rms_before_db,
        "rms_after_db": rms_after_db,
        "snapped": abs(snapped_t - safe_target) >= 0.005,
    }


_SILENCE_START_RE = re.compile(r"silence_start:\s*(-?\d+(?:\.\d+)?)")
_SILENCE_END_RE = re.compile(r"silence_end:\s*(-?\d+(?:\.\d+)?)")


def snap_chapter_cut_to_silence_valley(
    audio_path: Path | str | None,
    target_sec: float,
    window_sec: float = 2.5,
    min_silence_dur: float = 0.25,
    noise_db: float = -32.0,
    *,
    min_t: float = 0.0,
    max_t: float | None = None,
    safe_margin_sec: float = 0.12,
    ffmpeg_bin: str | None = None,
) -> dict:
    """
    v4.9.2 0-Kelime-Kesme Bölüm Nefesi Çapası (0-LLM, FFmpeg silencedetect).

    Scans `[max(0, target_sec - window_sec), target_sec + window_sec]` (clamped to
    `[min_t, max_t]`) with FFmpeg `silencedetect`:
      - If `target_sec` is already safely inside a detected silence interval with at
        least `safe_margin_sec` (default 0.12s) clearance on both sides, preserves it.
      - If `target_sec` falls inside active speech / mid-word, snaps to the exact
        midpoint (`silence_mid`) of the best (longest/closest) real silence valley in
        the window and logs `[CHAPTER-SNAP] Kelime ortası kesim önlendi: ...`.
      - If the audio file is inaccessible or no silence exists in the window, safely
        returns `target_sec` unchanged (never crashes).
    """
    try:
        raw_target = float(target_sec)
        safe_target = max(0.0, raw_target) if math.isfinite(raw_target) else 0.0
    except (TypeError, ValueError):
        safe_target = 0.0

    def _unchanged(reason: str, silences: list[tuple[float, float]] | None = None) -> dict:
        return {
            "target_sec": safe_target,
            "snapped_sec": safe_target,
            "target_t": safe_target,
            "snapped_t": safe_target,
            "delta_sec": 0.0,
            "snapped": False,
            "reason": reason,
            "valley": None,
            "silences": list(silences or []),
        }

    if audio_path is None:
        return _unchanged("audio_unavailable")
    try:
        audio_p = Path(audio_path)
        if not audio_p.is_file() or audio_p.stat().st_size <= 0:
            return _unchanged("audio_unavailable")
    except OSError:
        return _unchanged("audio_unavailable")

    safe_window = max(0.10, float(window_sec))
    safe_min_dur = max(0.05, float(min_silence_dur))
    safe_margin = max(0.0, float(safe_margin_sec))
    safe_noise_db = float(noise_db)
    lo_t = max(0.0, float(min_t) if min_t is not None else 0.0, safe_target - safe_window)
    hi_t = safe_target + safe_window
    if max_t is not None and math.isfinite(float(max_t)):
        hi_t = min(hi_t, float(max_t))
    if hi_t <= lo_t + 0.05:
        return _unchanged("window_too_narrow")

    eff_ffmpeg = ffmpeg_bin or shutil.which("ffmpeg")
    if not eff_ffmpeg:
        try:
            eff_ffmpeg, _ = check_ffmpeg()
        except SystemExit:
            return _unchanged("ffmpeg_unavailable")

    pre_seek = max(0.0, lo_t - 0.5)
    fine_seek = max(0.0, lo_t - pre_seek)
    read_dur = max(0.05, hi_t - lo_t)
    filter_chain = (
        f"atrim=start={fine_seek:.6f}:duration={read_dur:.6f},"
        f"asetpts=PTS-STARTPTS,"
        f"silencedetect=noise={safe_noise_db:g}dB:d={safe_min_dur:g}"
    )
    cmd = [
        eff_ffmpeg,
        "-nostdin",
        "-hide_banner",
        "-loglevel", "info",
        "-ss", f"{pre_seek:.6f}",
        "-i", str(audio_p),
        "-vn",
        "-af", filter_chain,
        "-f", "null",
        "-",
    ]

    stderr_text = ""
    try:
        with tempfile.TemporaryFile(mode="w+b") as err_tmp:
            proc = subprocess.run(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=err_tmp,
                check=False,
                timeout=DEFAULT_FFPROBE_TIMEOUT_SEC,
                **get_subprocess_priority_kwargs(),
            )
            err_tmp.seek(0)
            stderr_text = err_tmp.read().decode("utf-8", errors="replace")
            if proc.returncode != 0 and "silence_start" not in stderr_text:
                return _unchanged("ffmpeg_error")
    except Exception:
        return _unchanged("ffmpeg_error")

    intervals: list[tuple[float, float]] = []
    cur_start: float | None = None
    for line in stderr_text.splitlines():
        m_start = _SILENCE_START_RE.search(line)
        if m_start:
            try:
                cur_start = max(0.0, float(m_start.group(1)))
            except ValueError:
                cur_start = None
            continue
        m_end = _SILENCE_END_RE.search(line)
        if m_end:
            try:
                end_local = min(read_dur, max(0.0, float(m_end.group(1))))
            except ValueError:
                continue
            start_local = cur_start if cur_start is not None else 0.0
            if end_local > start_local:
                abs_s = max(lo_t, lo_t + start_local)
                abs_e = min(hi_t, lo_t + end_local)
                if (abs_e - abs_s) >= max(0.05, safe_min_dur - 0.02):
                    intervals.append((abs_s, abs_e))
            cur_start = None

    if cur_start is not None:
        abs_s = max(lo_t, lo_t + cur_start)
        abs_e = hi_t
        if (abs_e - abs_s) >= max(0.05, safe_min_dur - 0.02):
            intervals.append((abs_s, abs_e))

    if not intervals:
        return _unchanged("no_silence_found")

    # If target_sec is already safely inside a silence interval with >= safe_margin_sec clearance, keep it.
    for s_start, s_end in intervals:
        if (s_start + safe_margin) <= safe_target <= (s_end - safe_margin):
            return {
                "target_sec": safe_target,
                "snapped_sec": safe_target,
                "target_t": safe_target,
                "snapped_t": safe_target,
                "delta_sec": 0.0,
                "snapped": False,
                "reason": "already_in_silence",
                "valley": (s_start, s_end),
                "silences": intervals,
            }

    # Pick the best real silence valley: strongly rewards longer true pauses while staying near target_sec.
    def _valley_score(iv: tuple[float, float]) -> tuple[float, float]:
        s_start, s_end = iv
        dur = max(0.0, s_end - s_start)
        mid = 0.5 * (s_start + s_end)
        dist = abs(mid - safe_target)
        # Mild tie-break bonus for valleys immediately preceding target_sec (before new chapter speech)
        before_bonus = 0.06 if mid <= safe_target else 0.0
        score = min(dur, 2.5) * 1.5 - dist * 0.75 + before_bonus
        return (score, -dist)

    best_start, best_end = max(intervals, key=_valley_score)
    best_dur = max(0.0, best_end - best_start)
    snapped_sec = max(lo_t, min(hi_t, 0.5 * (best_start + best_end)))
    did_snap = abs(snapped_sec - safe_target) >= 0.005

    if did_snap:
        print(
            f"[CHAPTER-SNAP] Kelime ortası kesim önlendi: {safe_target:.2f}s -> {snapped_sec:.2f}s "
            f"(vadi={best_start:.2f}s..{best_end:.2f}s, sure={best_dur:.2f}s)",
            flush=True,
        )

    return {
        "target_sec": safe_target,
        "snapped_sec": snapped_sec,
        "target_t": safe_target,
        "snapped_t": snapped_sec,
        "delta_sec": snapped_sec - safe_target,
        "snapped": did_snap,
        "reason": "snapped_to_valley" if did_snap else "already_in_silence",
        "valley": (best_start, best_end),
        "silences": intervals,
    }



# ---------------------------------------------------------------------------
# v4.4-A / v4.4-D: Spoken-Heading Chapter Pause Alignment (Universal, 0 LLM)
# ---------------------------------------------------------------------------

_TR_HEADING_STOPWORDS: frozenset[str] = frozenset({
    "ve", "ile", "bir", "bu", "da", "de", "ki", "icin", "mi", "mu", "ne",
    "su", "o", "ya", "veya", "gibi", "ama", "fakat", "en", "cok",
    "daha", "ise", "her", "tum", "bolum", "chapter", "part", "kisim",
    "the", "of", "and", "in", "to", "a", "an", "for", "on",
})

_TR_CHAPTER_NUM_TOKENS: dict[int, frozenset[str]] = {
    1: frozenset({"1", "i", "bir", "birinci", "ilk"}),
    2: frozenset({"2", "ii", "iki", "ikinci"}),
    3: frozenset({"3", "iii", "uc", "ucuncu"}),
    4: frozenset({"4", "iv", "dort", "dorduncu"}),
    5: frozenset({"5", "v", "bes", "besinci"}),
    6: frozenset({"6", "vi", "alti", "altinci"}),
    7: frozenset({"7", "vii", "yedi", "yedinci"}),
    8: frozenset({"8", "viii", "sekiz", "sekizinci"}),
    9: frozenset({"9", "ix", "dokuz", "dokuzuncu"}),
    10: frozenset({"10", "x", "on", "onuncu"}),
    11: frozenset({"11", "xi", "onbir", "onbirinci"}),
    12: frozenset({"12", "xii", "oniki", "onikinci"}),
    13: frozenset({"13", "xiii", "onuc", "onucuncu"}),
    14: frozenset({"14", "xiv", "ondort", "ondorduncu"}),
    15: frozenset({"15", "xv", "onbes", "onbesinci"}),
}
_ALL_ORDINAL_PREFIX_WORDS: frozenset[str] = frozenset(
    tok for toks in _TR_CHAPTER_NUM_TOKENS.values() for tok in toks
)
_CHAPTER_MARKER_WORDS: frozenset[str] = frozenset({"bolum", "kisim", "chapter", "part"})
_TR_SOFTENING_PAIRS: frozenset[frozenset[str]] = frozenset({
    frozenset({"k", "g"}),
    frozenset({"p", "b"}),
    frozenset({"t", "d"}),
    frozenset({"c", "j"}),
})
_TR_ASCII_VOWELS: frozenset[str] = frozenset({"a", "e", "i", "o", "u"})


def _normalize_tr_lower(text: str) -> str:
    """Turkish-aware lowercase (`İ -> i`, `I -> ı`) without losing distinction before ASCII-folding."""
    if not text:
        return ""
    return text.replace("\u0130", "i").replace("I", "\u0131").lower()


def _fold_tr_ascii(text: str) -> str:
    """Turkish-aware lowercase followed by deterministic ASCII folding and punctuation cleanup."""
    if not text:
        return ""
    s = _normalize_tr_lower(str(text))
    s = (
        s.replace("\u0131", "i")
        .replace("\u011f", "g")
        .replace("\u00fc", "u")
        .replace("\u015f", "s")
        .replace("\u00f6", "o")
        .replace("\u00e7", "c")
        .replace("\u00e2", "a")
        .replace("\u00ee", "i")
        .replace("\u00fb", "u")
    )
    return atmosphere_fx.normalize_tr_ascii(s)


def _extract_heading_keywords(title: str, max_words: int = 6) -> list[str]:
    """
    Extracts meaningful normalized Turkish/English content words from a chapter heading.
    Strips structural prefixes (`Bölüm 3:`, `3. Bölüm`, `III.`, `Üçüncü Bölüm:`, `Kısım 4`, etc.)
    and Turkish/English stopwords (`ve, ile, bir, bu, da, de, ki, için, mi/mı/mu/mü, ne`, ...).
    """
    norm = _fold_tr_ascii(str(title or ""))
    if not norm:
        return []
    cleaned = norm
    # Strip leading "Bölüm 3:", "Kısım 4 -", "Chapter II:"
    cleaned = re.sub(
        r"^\s*(?:bolum|chapter|part|kisim)\s*(?:\d+|[ivxlcdm]+)?\s*[:.\-–—]*\s*",
        "",
        cleaned,
    )
    # Strip leading "3. Bölüm:", "III. Kısım -", "Üçüncü Bölüm:"
    cleaned = re.sub(
        r"^\s*(?:\d+|[ivxlcdm]+|birinci|ikinci|ucuncu|dorduncu|besinci|altinci|yedinci|sekizinci|dokuzuncu|onuncu)\s*\.?\s*(?:bolum|chapter|part|kisim)\s*[:.\-–—]*\s*",
        "",
        cleaned,
    )
    # Strip bare leading index "3.", "3:", "III -"
    cleaned = re.sub(r"^\s*(?:\d+|[ivxlcdm]+)\s*[:.\-–—]+\s*", "", cleaned)

    raw_tokens = re.findall(r"[a-z]+", cleaned)
    if not raw_tokens:
        raw_tokens = re.findall(r"[a-z]+", norm)
    meaningful = [tok for tok in raw_tokens if len(tok) >= 2 and tok not in _TR_HEADING_STOPWORDS]
    if meaningful:
        return meaningful[:max_words]
    fallback = [tok for tok in raw_tokens if len(tok) >= 2]
    return fallback[:max_words]


def _turkish_vowel_drop_forms(tok: str) -> set[str]:
    """Generates stem forms accounting for Turkish vowel drop (e.g. `devir` -> `devr`, `kesif` -> `kesf`)."""
    forms = {tok}
    if len(tok) >= 4:
        # Common 2-syllable vowel drop before last consonant (index len-2)
        if tok[-2] in _TR_ASCII_VOWELS and tok[-1] not in _TR_ASCII_VOWELS:
            forms.add(tok[:-2] + tok[-1])
        # Or vowel at index 3 in longer inflected tokens (e.g. `devir...` -> `devr...`)
        if len(tok) >= 5 and tok[3] in _TR_ASCII_VOWELS:
            forms.add(tok[:3] + tok[4:])
    return forms


def _words_match_turkish(heading_tok: str, transcript_tok: str) -> bool:
    """
    Deterministic Turkish/English token matcher supporting exact matches, agglutinative
    suffixes, consonant softening (`k/ğ`, `p/b`, `t/d`, `ç/c`), and vowel-drop stems
    (e.g. `devri` <-> `devrinin`, `tapinagi` <-> `tapinaklari`, `kesfi` <-> `kesif`).
    """
    if not heading_tok or not transcript_tok:
        return False
    if heading_tok == transcript_tok:
        return True
    short, long_w = (
        (heading_tok, transcript_tok)
        if len(heading_tok) <= len(transcript_tok)
        else (transcript_tok, heading_tok)
    )
    if len(short) >= 4 and long_w.startswith(short):
        return True
    # 5+ char shared Turkish stem (tolerates arbitrary agglutinative suffixes)
    if len(short) >= 5 and len(long_w) >= 5:
        if short[:5] == long_w[:5]:
            return True
        # Consonant softening at 5th char (e.g. kitap/kitabinin, kapak/kapagi, tapinagi/tapinaklari)
        if short[:4] == long_w[:4] and frozenset({short[4], long_w[4]}) in _TR_SOFTENING_PAIRS:
            return True
    # 4-char shared Turkish stem (e.g. kaya/kayalar, kazi/kazilari, ocak/ocagin)
    if len(short) >= 4 and len(long_w) >= 4:
        if short[:4] == long_w[:4] and (len(short) <= 5 or abs(len(short) - len(long_w)) <= 5):
            return True
        if (
            short[:3] == long_w[:3]
            and frozenset({short[3], long_w[3]}) in _TR_SOFTENING_PAIRS
            and abs(len(short) - len(long_w)) <= 5
        ):
            return True
    # Turkish vowel-drop stems (e.g. devir/devrinin, sehir/sehrinin, kesif/kesfi, kayip/kaybi)
    if len(short) >= 4 and len(long_w) >= 4 and short[:2] == long_w[:2]:
        for fa in _turkish_vowel_drop_forms(short):
            if len(fa) < 4:
                continue
            for fb in _turkish_vowel_drop_forms(long_w):
                if len(fb) < 4:
                    continue
                if fb.startswith(fa) or fa.startswith(fb):
                    return True
                if len(fa) >= 4 and len(fb) >= 4 and fa[:3] == fb[:3]:
                    if frozenset({fa[3], fb[3]}) in _TR_SOFTENING_PAIRS:
                        return True
        # Minor 1-2 char STT transposition/typo in >=5-char stem of same length
        if len(short) >= 5 and short[:3] == long_w[:3] and abs(len(short) - len(long_w)) <= 1:
            diffs = sum(1 for a, b in zip(short, long_w) if a != b) + abs(len(short) - len(long_w))
            if diffs <= 2:
                return True
    return False


def _extract_raw_words_and_segments(obj: object) -> tuple[list[dict], list[dict], str]:
    """
    Extracts word-level entries and segment-level entries from ANY supported transcript shape:
      - Deepgram `results.channels[0].alternatives[0].words` (or `channels[0].alternatives[0].words`)
      - Direct `words` list (`{"words": [...]}` or `[{"word": ..., "start": ..., "end": ...}]`)
      - `segments[].words` / `transcriptSegments[].words`
      - Scene-embedded `scenes[].words`
      - Segment text fallback (`segments[]`, `transcriptSegments[]`, Deepgram paragraphs)
    Returns `(raw_words, raw_segments, detected_source_hint)`.
    """
    raw_words: list[dict] = []
    raw_segments: list[dict] = []
    source_hint = ""

    if obj is None:
        return (raw_words, raw_segments, source_hint)

    if isinstance(obj, dict):
        src_val = obj.get("source") or obj.get("_source")
        if isinstance(src_val, str) and src_val.strip():
            source_hint = src_val.strip()

        # 1. Deepgram JSON: results.channels[].alternatives[].words (and paragraphs fallback)
        dg_channels = None
        results_obj = obj.get("results")
        if isinstance(results_obj, dict) and isinstance(results_obj.get("channels"), list):
            dg_channels = results_obj["channels"]
        elif isinstance(obj.get("channels"), list):
            dg_channels = obj["channels"]

        if isinstance(dg_channels, list) and dg_channels:
            for ch in dg_channels:
                if not isinstance(ch, dict):
                    continue
                alts = ch.get("alternatives")
                if not isinstance(alts, list) or not alts:
                    continue
                alt0 = alts[0]
                if not isinstance(alt0, dict):
                    continue
                alt_words = alt0.get("words")
                if isinstance(alt_words, list) and alt_words:
                    raw_words.extend(w for w in alt_words if isinstance(w, dict))
                else:
                    paras = alt0.get("paragraphs")
                    if isinstance(paras, dict) and isinstance(paras.get("paragraphs"), list):
                        for para in paras["paragraphs"]:
                            if not isinstance(para, dict):
                                continue
                            sents = para.get("sentences")
                            if isinstance(sents, list):
                                for sent in sents:
                                    if isinstance(sent, dict) and sent.get("text"):
                                        raw_segments.append(sent)

        # 2. Direct word lists
        if not raw_words:
            for wkey in ("words", "transcriptWords"):
                wval = obj.get(wkey)
                if isinstance(wval, list) and wval:
                    raw_words.extend(w for w in wval if isinstance(w, dict))
                    break

        # 3. Segments (may contain nested words[] or text)
        for skey in ("segments", "transcriptSegments"):
            sval = obj.get(skey)
            if isinstance(sval, list) and sval:
                for seg in sval:
                    if not isinstance(seg, dict):
                        continue
                    nested_w = seg.get("words")
                    if isinstance(nested_w, list) and nested_w:
                        raw_words.extend(w for w in nested_w if isinstance(w, dict))
                    else:
                        raw_segments.append(seg)

        # 4. Scene-embedded words[] (e.g. timeline.json scenes[].words)
        if not raw_words and isinstance(obj.get("scenes"), list):
            for sc in obj["scenes"]:
                if not isinstance(sc, dict):
                    continue
                sc_words = sc.get("words")
                if isinstance(sc_words, list) and sc_words:
                    raw_words.extend(w for w in sc_words if isinstance(w, dict))

        # 5. Nested wrapper keys (`transcript`, `transcriptData`)
        if not raw_words and not raw_segments:
            for nkey in ("transcript", "transcriptData"):
                nval = obj.get(nkey)
                if isinstance(nval, (dict, list)) and nval:
                    nw, ns, nh = _extract_raw_words_and_segments(nval)
                    raw_words.extend(nw)
                    raw_segments.extend(ns)
                    if not source_hint and nh:
                        source_hint = nh
                    if raw_words or raw_segments:
                        break

    elif isinstance(obj, list):
        for item in obj:
            if not isinstance(item, dict):
                continue
            if "word" in item or "punctuated_word" in item or "token" in item:
                raw_words.append(item)
            elif "words" in item and isinstance(item["words"], list) and item["words"]:
                raw_words.extend(w for w in item["words"] if isinstance(w, dict))
            elif "text" in item:
                raw_segments.append(item)

    return (raw_words, raw_segments, source_hint)


def _flatten_transcript_words_with_meta(
    transcript_words_or_segments: object,
) -> tuple[list[dict], bool, str]:
    """
    Normalizes any supported transcript object into chronologically ordered
    `[{"word": folded_ascii_tok, "raw": orig_txt, "start": float, "end": float}]`.
    Returns `(words, is_word_level, source_hint)`.
    """
    raw_words, raw_segments, source_hint = _extract_raw_words_and_segments(transcript_words_or_segments)
    out: list[dict] = []
    is_word_level = False

    if raw_words:
        is_word_level = True
        for w_item in raw_words:
            raw_txt = str(
                w_item.get("punctuated_word")
                or w_item.get("word")
                or w_item.get("text")
                or w_item.get("token")
                or ""
            ).strip()
            if not raw_txt:
                continue
            try:
                w_start = float(w_item.get("start", w_item.get("startSec", w_item.get("t", -1.0))))
            except (TypeError, ValueError):
                continue
            if not math.isfinite(w_start) or w_start < 0.0:
                continue
            try:
                w_end = float(w_item.get("end", w_item.get("endSec", w_start + 0.15)))
            except (TypeError, ValueError):
                w_end = w_start + 0.15
            if not math.isfinite(w_end) or w_end < w_start:
                w_end = w_start + 0.15
            norm = _fold_tr_ascii(raw_txt)
            toks = re.findall(r"[a-z0-9]+", norm)
            if not toks:
                continue
            if len(toks) == 1:
                out.append({"word": toks[0], "raw": raw_txt, "start": w_start, "end": w_end})
            else:
                step = max(0.02, (w_end - w_start) / float(len(toks)))
                for idx_t, tok in enumerate(toks):
                    out.append({
                        "word": tok,
                        "raw": raw_txt,
                        "start": w_start + idx_t * step,
                        "end": w_start + (idx_t + 1) * step,
                    })

    seg_out: list[dict] = []
    if raw_segments:
        for seg in raw_segments:
            if not isinstance(seg, dict):
                continue
            nested_words = seg.get("words")
            if isinstance(nested_words, list) and nested_words:
                sub_w, sub_wl, _ = _flatten_transcript_words_with_meta(nested_words)
                if sub_w:
                    seg_out.extend(sub_w)
                    if sub_wl:
                        is_word_level = True
                    continue
            raw_txt = str(seg.get("text") or "").strip()
            if not raw_txt:
                continue
            try:
                s_start = float(seg.get("start", seg.get("startSec", -1.0)))
                s_end = float(seg.get("end", seg.get("endSec", s_start + 0.5)))
            except (TypeError, ValueError):
                continue
            if not (math.isfinite(s_start) and math.isfinite(s_end)) or s_start < 0.0:
                continue
            s_end = max(s_start + 0.1, s_end)
            seg_out.extend(_emit_folded_tokens_in_span(raw_txt, s_start, s_end))

    if out and seg_out:
        out = _merge_word_lists(out, seg_out)
    elif seg_out:
        out = seg_out

    out.sort(key=lambda item: (item["start"], item["end"]))
    return (out, is_word_level, source_hint)


def _flatten_transcript_words(transcript_words_or_segments: object) -> list[dict]:
    """
    Normalizes word-level `words[]`, Deepgram `results.channels[0].alternatives[0].words`,
    `segments[].words`, scene-embedded `scenes[].words`, or segment-level `segments[]`
    into a chronologically ordered list of `{"word": str, "start": float, "end": float}`.
    """
    words, _, _ = _flatten_transcript_words_with_meta(transcript_words_or_segments)
    return words


_SUBTITLE_WORD_TOKEN_RE = re.compile(r"[0-9A-Za-zÇĞİÖŞÜçğıöşüÂÎÛâîû]+")
_ASS_TIMESTAMP_RE = re.compile(r"^\s*(\d+):(\d{1,2}):(\d{1,2})[.,](\d{1,3})\s*$")
_ASS_OVERRIDE_BLOCK_RE = re.compile(r"(\{[^}]*\})")
_ASS_KARAOKE_TAG_RE = re.compile(r"\\(?:kf|ko|k|K)(\d+(?:\.\d+)?)")
_ASS_DRAWING_TAG_RE = re.compile(r"\\p[1-9]\d*")
_SRT_TIMESTAMP_RE = re.compile(
    r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})"
)
_SKIP_ASS_FALLBACK_STEMS: frozenset[str] = frozenset({
    "chapters",
    "chapter_titles",
    "chapter_cards",
    "chapters_1080p",
})


def _emit_folded_tokens_in_span(raw_text: str, start_sec: float, end_sec: float) -> list[dict]:
    """
    Tokenizes `raw_text` using Turkish-aware ASCII folding (`İ/I/ı/i/Ş/ş/Ğ/ğ/Ü/ü/Ö/ö/Ç/ç`)
    and distributes `[start_sec, end_sec]` proportionally across the resulting words.
    Output shape is 100% compatible with `_flatten_transcript_words_with_meta` and
    `align_chapter_split_to_spoken_heading`.
    """
    cleaned = str(raw_text or "").strip()
    if not cleaned:
        return []
    safe_start = max(0.0, float(start_sec))
    safe_end = max(safe_start + 0.02, float(end_sec))
    matches = list(_SUBTITLE_WORD_TOKEN_RE.finditer(cleaned))
    if not matches:
        return []

    raw_items: list[tuple[str, str, int, int]] = []
    for m in matches:
        raw_tok = m.group(0)
        folded = _fold_tr_ascii(raw_tok)
        tok_clean = re.sub(r"[^a-z0-9]+", "", folded)
        if tok_clean:
            raw_items.append((tok_clean, raw_tok, m.start(), m.end()))
    if not raw_items:
        return []

    if len(raw_items) == 1:
        tok_clean, raw_tok, _, _ = raw_items[0]
        return [{
            "word": tok_clean,
            "raw": raw_tok,
            "punctuated_word": raw_tok,
            "start": round(safe_start, 4),
            "end": round(safe_end, 4),
        }]

    first_char = raw_items[0][2]
    last_char = raw_items[-1][3]
    char_span = max(1, last_char - first_char)
    time_span = safe_end - safe_start
    out: list[dict] = []
    for tok_clean, raw_tok, c_start, c_end in raw_items:
        w_start = safe_start + time_span * ((c_start - first_char) / float(char_span))
        w_end = safe_start + time_span * ((c_end - first_char) / float(char_span))
        w_end = max(w_start + 0.02, min(safe_end, w_end)) if w_start < safe_end else w_start + 0.02
        out.append({
            "word": tok_clean,
            "raw": raw_tok,
            "punctuated_word": raw_tok,
            "start": round(w_start, 4),
            "end": round(w_end, 4),
        })
    return out


def _parse_ass_timestamp(ts: str) -> float | None:
    """Converts ASS `H:MM:SS.cs` (or `.ccc`) timestamp to seconds."""
    m = _ASS_TIMESTAMP_RE.match(str(ts or ""))
    if not m:
        return None
    hours = int(m.group(1))
    minutes = int(m.group(2))
    seconds = int(m.group(3))
    frac_str = m.group(4)
    frac_val = int(frac_str) / float(10 ** len(frac_str))
    return hours * 3600.0 + minutes * 60.0 + seconds + frac_val


def _parse_ass_karaoke_dialogue(raw_text: str, start_sec: float, end_sec: float) -> list[dict]:
    """
    Parses a single ASS `Dialogue:` text containing karaoke tags (`\\k`, `\\kf`, `\\ko`, `\\K`)
    into word-level timestamps, cleanly merging split syllables and splitting multi-word chunks.
    """
    parts = _ASS_OVERRIDE_BLOCK_RE.split(raw_text)
    cur_t = float(start_sec)
    pending_dur = 0.0
    pieces: list[tuple[str, float, float]] = []

    for part in parts:
        if not part:
            continue
        if part.startswith("{") and part.endswith("}"):
            k_matches = list(_ASS_KARAOKE_TAG_RE.finditer(part))
            if k_matches:
                # Flush silent lead-in karaoke tag if previous tag had no following text
                if pending_dur > 0.0:
                    cur_t += pending_dur
                    pending_dur = 0.0
                for km in k_matches:
                    try:
                        pending_dur += max(0.0, float(km.group(1)) / 100.0)
                    except (TypeError, ValueError):
                        continue
            continue

        norm_chunk = part.replace("\\N", " ").replace("\\n", " ").replace("\\h", " ")
        if pending_dur > 0.0:
            p_start = cur_t
            p_end = cur_t + pending_dur
            cur_t = p_end
            pending_dur = 0.0
        else:
            p_start = cur_t
            p_end = min(end_sec, cur_t + 0.12) if end_sec > cur_t else cur_t + 0.12
        pieces.append((norm_chunk, p_start, max(p_start + 0.02, p_end)))

    out: list[dict] = []
    word_buf_chars: list[str] = []
    word_buf_start: float | None = None
    word_buf_end: float | None = None

    def _flush_word_buf() -> None:
        nonlocal word_buf_chars, word_buf_start, word_buf_end
        if word_buf_chars and word_buf_start is not None and word_buf_end is not None:
            joined = "".join(word_buf_chars).strip()
            if joined:
                out.extend(_emit_folded_tokens_in_span(joined, word_buf_start, word_buf_end))
        word_buf_chars = []
        word_buf_start = None
        word_buf_end = None

    for chunk_text, p_start, p_end in pieces:
        if not chunk_text:
            continue
        if chunk_text.isspace():
            _flush_word_buf()
            continue

        starts_ws = chunk_text[0].isspace()
        ends_ws = chunk_text[-1].isspace()
        if starts_ws:
            _flush_word_buf()

        non_ws_runs = list(re.finditer(r"\S+", chunk_text))
        if not non_ws_runs:
            _flush_word_buf()
            continue

        if len(non_ws_runs) == 1:
            run_txt = non_ws_runs[0].group(0)
            if word_buf_start is None:
                word_buf_start = p_start
            word_buf_end = max(word_buf_end or p_end, p_end)
            word_buf_chars.append(run_txt)
        else:
            first_idx = non_ws_runs[0].start()
            last_idx = non_ws_runs[-1].end()
            c_span = max(1, last_idx - first_idx)
            t_span = max(0.02, p_end - p_start)
            for idx_r, rm in enumerate(non_ws_runs):
                if idx_r > 0:
                    _flush_word_buf()
                r_start = p_start + t_span * ((rm.start() - first_idx) / float(c_span))
                r_end = p_start + t_span * ((rm.end() - first_idx) / float(c_span))
                if word_buf_start is None:
                    word_buf_start = r_start
                word_buf_end = max(word_buf_end or r_end, r_end)
                word_buf_chars.append(rm.group(0))

        if ends_ws:
            _flush_word_buf()

    _flush_word_buf()
    return out


def parse_ass_word_timestamps(ass_path: Path | str) -> list[dict]:
    """
    v4.5.3: Pure-stdlib ASS subtitle word-timestamp parser for chapter-heading alignment fallback.
    Supports:
      1. Belgesel Stüdyosu 3-layer `KineticTextActive` word-level ASS (`kinetic_subtitles.ass`),
      2. Karaoke ASS (`{\\k...}`, `{\\kf...}`, `{\\ko...}`, `{\\K...}`),
      3. Plain/styled `Dialogue:` ASS lines (proportional word timestamps across `[start, end]`).
    Skips ASS vector drawings (`\\p1+`) and deduplicates identical layered text events.
    Never raises on malformed or unreadable files (returns `[]`).
    """
    try:
        p = Path(ass_path)
        if not p.is_file() or p.stat().st_size <= 0:
            return []
        content = p.read_text(encoding="utf-8-sig", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    except Exception:
        return []

    start_idx = 1
    end_idx = 2
    style_idx = 3
    text_idx = 9
    in_events = False

    parsed_rows: list[tuple[float, float, str, str]] = []
    has_kinetic_active = False

    for raw_line in content.split("\n"):
        line = raw_line.strip()
        if not line:
            continue
        low = line.lower()
        if line.startswith("[") and line.endswith("]"):
            in_events = low == "[events]"
            continue
        if in_events and low.startswith("format:"):
            cols = [c.strip().lower() for c in line.split(":", 1)[1].split(",")]
            if "start" in cols and "end" in cols and "text" in cols:
                start_idx = cols.index("start")
                end_idx = cols.index("end")
                text_idx = cols.index("text")
                style_idx = cols.index("style") if "style" in cols else -1
            continue
        if not low.startswith("dialogue:"):
            continue

        body = line.split(":", 1)[1].lstrip()
        fields = body.split(",", text_idx)
        if len(fields) <= text_idx:
            continue

        s_sec = _parse_ass_timestamp(fields[start_idx])
        e_sec = _parse_ass_timestamp(fields[end_idx])
        if s_sec is None or e_sec is None:
            continue
        if not (math.isfinite(s_sec) and math.isfinite(e_sec)) or s_sec < 0.0:
            continue
        e_sec = max(s_sec + 0.02, e_sec)

        style_name = fields[style_idx].strip().lower() if 0 <= style_idx < len(fields) else ""
        raw_txt = fields[text_idx]
        # Skip vector shape drawing commands (e.g. \p1 rounded capsules / pills)
        if _ASS_DRAWING_TAG_RE.search(raw_txt):
            continue
        if style_name == "kinetictextactive":
            has_kinetic_active = True
        parsed_rows.append((s_sec, e_sec, style_name, raw_txt))

    if not parsed_rows:
        return []

    # When 3-layer Belgesel Stüdyosu kinetic ASS is present, `KineticTextActive` carries the
    # exact active spoken word per slice while `KineticTextBase` repeats inactive neighbor words.
    if has_kinetic_active:
        parsed_rows = [row for row in parsed_rows if row[2] == "kinetictextactive"]

    words: list[dict] = []
    seen_plain: set[tuple[int, int, str]] = set()
    for s_sec, e_sec, _style_name, raw_txt in parsed_rows:
        if _ASS_KARAOKE_TAG_RE.search(raw_txt):
            words.extend(_parse_ass_karaoke_dialogue(raw_txt, s_sec, e_sec))
            continue

        plain = _ASS_OVERRIDE_BLOCK_RE.sub("", raw_txt)
        plain = plain.replace("\\N", " ").replace("\\n", " ").replace("\\h", " ")
        plain = re.sub(r"\s+", " ", plain).strip()
        if not plain:
            continue
        dedup_key = (int(round(s_sec * 100)), int(round(e_sec * 100)), plain)
        if dedup_key in seen_plain:
            continue
        seen_plain.add(dedup_key)
        words.extend(_emit_folded_tokens_in_span(plain, s_sec, e_sec))

    words.sort(key=lambda item: (item["start"], item["end"]))
    return words


def _parse_srt_to_segments(srt_path: Path) -> list[dict]:
    """Lightweight SRT parser producing segment dicts (`start`, `end`, `text`) for heading alignment fallback."""
    if not srt_path or not srt_path.is_file():
        return []
    try:
        content = srt_path.read_text(encoding="utf-8-sig", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    except OSError:
        return []
    segs: list[dict] = []
    for block in re.split(r"\n\s*\n", content.strip()):
        lines = [ln.strip() for ln in block.split("\n") if ln.strip()]
        if not lines:
            continue
        ts_idx = -1
        m_ts = None
        for idx_l, ln in enumerate(lines[:3]):
            m = _SRT_TIMESTAMP_RE.search(ln)
            if m:
                ts_idx = idx_l
                m_ts = m
                break
        if m_ts is None:
            continue
        s_sec = int(m_ts.group(1)) * 3600.0 + int(m_ts.group(2)) * 60.0 + int(m_ts.group(3)) + int(m_ts.group(4)) / 1000.0
        e_sec = int(m_ts.group(5)) * 3600.0 + int(m_ts.group(6)) * 60.0 + int(m_ts.group(7)) + int(m_ts.group(8)) / 1000.0
        cleaned_lines: list[str] = []
        for ln in lines[ts_idx + 1 :]:
            ln_clean = re.sub(r"<[^>]+>", "", ln)
            ln_clean = _ASS_OVERRIDE_BLOCK_RE.sub("", ln_clean)
            ln_clean = ln_clean.replace("\\N", " ").replace("\\n", " ").strip()
            if ln_clean:
                cleaned_lines.append(ln_clean)
        txt = re.sub(r"\s+", " ", " ".join(cleaned_lines)).strip()
        if txt:
            segs.append({"start": s_sec, "end": max(s_sec + 0.1, e_sec), "text": txt})
    return segs


def parse_srt_word_timestamps(srt_path: Path | str) -> list[dict]:
    """
    v4.5.3: Pure-stdlib SRT subtitle word-timestamp parser for chapter-heading alignment fallback.
    Cleans HTML/style tags (`<i>`, `<b>`, `{...}`), folds Turkish characters, and distributes
    proportional `start`/`end` word timestamps across each subtitle block.
    Never raises on malformed or unreadable files (returns `[]`).
    """
    try:
        p = Path(srt_path)
        segs = _parse_srt_to_segments(p)
    except Exception:
        return []
    if not segs:
        return []

    words: list[dict] = []
    for seg in segs:
        words.extend(_emit_folded_tokens_in_span(seg["text"], seg["start"], seg["end"]))
    words.sort(key=lambda item: (item["start"], item["end"]))
    return words


def _merge_word_lists(primary: list[dict], secondary: list[dict]) -> list[dict]:
    """Merges secondary words into primary only where timestamps don't overlap within 0.08s."""
    if not secondary:
        return primary
    if not primary:
        return secondary
    merged = list(primary)
    primary_starts = [w["start"] for w in primary]
    import bisect

    for w in secondary:
        pos = bisect.bisect_left(primary_starts, w["start"])
        near = False
        for check_i in (pos - 1, pos):
            if 0 <= check_i < len(primary_starts) and abs(primary_starts[check_i] - w["start"]) <= 0.08:
                near = True
                break
        if not near:
            merged.append(w)
    merged.sort(key=lambda item: (item["start"], item["end"]))
    return merged


def _discover_transcript_json_paths(data: dict | None, base_dir: Path | None) -> list[Path]:
    """Returns deduplicated candidate paths for `transcript.json` around the project directory."""
    cand_files: list[Path] = []
    if base_dir is None:
        return cand_files
    if isinstance(data, dict):
        raw_tr_file = str(data.get("transcriptFile") or "").strip()
        if raw_tr_file:
            cand_files.append(resolve_asset_path(raw_tr_file, base_dir))
    cand_files.extend([
        base_dir / "transcript.json",
        base_dir / "transcript" / "transcript.json",
        base_dir / "audio" / "transcript.json",
        base_dir.parent / "transcript.json",
    ])
    seen: set[str] = set()
    unique: list[Path] = []
    for p in cand_files:
        try:
            key = str(p.resolve())
        except OSError:
            key = str(p)
        if key not in seen:
            seen.add(key)
            unique.append(p)
    return unique


def _discover_subtitle_fallback_paths(
    data: dict | None,
    base_dir: Path | None,
    *,
    ext: str,
    preferred_names: tuple[str, ...],
    output_dir: Path | None = None,
    explicit_paths: tuple[Path | None, ...] = (),
    skip_stems: frozenset[str] = frozenset(),
) -> list[Path]:
    """
    Returns deduplicated, priority-ordered subtitle fallback candidates (`*.ass` or `*.srt`)
    across explicit paths, project/`timeline.json` directory, output directory, and common
    subtitle subdirectories.
    """
    ext_low = ext.lower()
    cand_files: list[Path] = []

    for exp in explicit_paths:
        if exp is not None and exp.suffix.lower() == ext_low:
            cand_files.append(exp)

    if isinstance(data, dict) and base_dir is not None:
        keys = ("kineticSubtitlesFile", "subtitleFile") if ext_low == ".ass" else ("subtitleFile",)
        for key in keys:
            raw_name = str(data.get(key) or "").strip()
            if raw_name and Path(raw_name).suffix.lower() == ext_low:
                cand_files.append(resolve_asset_path(raw_name, base_dir))

    search_dirs: list[Path] = []
    if base_dir is not None:
        search_dirs.extend([
            base_dir,
            base_dir / "subtitles",
            base_dir / "output",
        ])
    if output_dir is not None:
        search_dirs.append(output_dir)

    seen_dirs: set[str] = set()
    unique_dirs: list[Path] = []
    for d in search_dirs:
        try:
            d_key = str(d.resolve())
        except OSError:
            d_key = str(d)
        if d_key not in seen_dirs:
            seen_dirs.add(d_key)
            unique_dirs.append(d)

    # First pass: exact preferred filenames (e.g. kinetic_subtitles.ass, subtitles.srt)
    for d in unique_dirs:
        for pref in preferred_names:
            cand_files.append(d / pref)

    # Second pass: any other matching `*.ass` / `*.srt` in those directories (deterministic order)
    for d in unique_dirs:
        if not d.exists() or not d.is_dir():
            continue
        try:
            entries = sorted(d.iterdir(), key=lambda p: p.name.lower())
        except OSError:
            continue
        for entry in entries:
            if not entry.is_file() or entry.suffix.lower() != ext_low:
                continue
            if entry.stem.lower() in skip_stems:
                continue
            cand_files.append(entry)

    seen: set[str] = set()
    unique: list[Path] = []
    for p in cand_files:
        try:
            key = str(p.resolve())
        except OSError:
            key = str(p)
        if key not in seen:
            seen.add(key)
            unique.append(p)
    return unique


def _load_project_transcript_for_alignment(
    data: dict | None,
    base_dir: Path | None,
    subtitle_path: Path | None = None,
    kinetic_path: Path | None = None,
    output_dir: Path | None = None,
    timeline_path: Path | None = None,
) -> dict | None:
    """
    v4.4-D + v4.5.3 + v4.6.3: Automatic word-timestamp discovery chain for spoken chapter alignment:
      1. Priority 1 (Primary): External `transcript.json` on disk (Deepgram
         `results.channels[0].alternatives[0].words`, direct `words[]`, or segment-based
         `segments[]` with nested `words[]` or proportional `[startSec, endSec]` text distribution).
      2. Priority 2 (Embedded Timeline): `timeline.json` embedded `transcript` / `transcriptSegments`
         / `segments` / `words` (either passed in `data` or auto-loaded from `timeline_path` /
         `base_dir/timeline.json` on disk — using `words[]` directly when present or distributing
         segment text proportionally over `[startSec, endSec]`).
      3. Priority 3 (Subtitle Fallback): Evaluates all `*.srt` (`subtitles.srt`, etc.) and `*.ass`
         (`kinetic_subtitles.ass`, etc.) candidates in the project/output dir and picks the
         source with the most spoken words (ties prefer `.srt`), so a sparse `highlights`-mode
         `.ass` never overrides a full-transcript `.srt`, while `.ass`-only projects still work.
    Always preserves Priority 1 (`transcript.json`) whenever available and never crashes on
    missing/corrupted fallback subtitle files.
    """
    inline_words: list[dict] = []
    inline_is_word_level = False
    if isinstance(data, dict):
        inline_words, inline_is_word_level, _ = _flatten_transcript_words_with_meta(data)

    # Also inspect timeline.json on disk for embedded `transcript` / `transcriptSegments`
    # when `data` did not carry them directly (e.g., called via timeline_path / base_dir).
    if not inline_words:
        tl_candidates: list[Path] = []
        if timeline_path is not None:
            tl_candidates.append(Path(timeline_path))
        if base_dir is not None:
            tl_candidates.append(Path(base_dir) / "timeline.json")
        for tl_cand in tl_candidates:
            try:
                if not tl_cand.is_file() or tl_cand.stat().st_size <= 2:
                    continue
                tl_loaded = json.loads(tl_cand.read_text(encoding="utf-8-sig", errors="replace"))
            except Exception:
                continue
            if isinstance(tl_loaded, dict):
                tl_w, tl_wl, _ = _flatten_transcript_words_with_meta(tl_loaded)
                if tl_w:
                    inline_words = tl_w
                    inline_is_word_level = tl_wl
                    break

    disk_words: list[dict] = []
    disk_is_word_level = False
    disk_source_name = ""
    for cf in _discover_transcript_json_paths(data, base_dir):
        if cf.is_file() and cf.stat().st_size > 2:
            try:
                loaded = json.loads(cf.read_text(encoding="utf-8-sig", errors="replace"))
            except Exception:
                continue
            cand_w, cand_wl, _ = _flatten_transcript_words_with_meta(loaded)
            if not cand_w:
                continue
            # Prefer true word-level timing, then more complete word count
            if (
                not disk_words
                or (cand_wl and not disk_is_word_level)
                or (cand_wl == disk_is_word_level and len(cand_w) > len(disk_words))
            ):
                disk_words = cand_w
                disk_is_word_level = cand_wl
                disk_source_name = cf.name

    if disk_words and inline_words:
        if disk_is_word_level and not inline_is_word_level:
            return {"words": disk_words, "source": disk_source_name or "transcript.json"}
        if inline_is_word_level and not disk_is_word_level:
            return {"words": inline_words, "source": "timeline.json"}
        # Both are same granularity: prefer the more complete one and merge non-overlapping gaps
        if len(disk_words) >= len(inline_words):
            merged = _merge_word_lists(disk_words, inline_words)
            src = (
                f"{disk_source_name}+timeline.json"
                if len(merged) > len(disk_words)
                else (disk_source_name or "transcript.json")
            )
            return {"words": merged, "source": src}
        merged = _merge_word_lists(inline_words, disk_words)
        src = (
            f"timeline.json+{disk_source_name}"
            if len(merged) > len(inline_words)
            else "timeline.json"
        )
        return {"words": merged, "source": src}

    if disk_words:
        return {"words": disk_words, "source": disk_source_name or "transcript.json"}
    if inline_words:
        return {"words": inline_words, "source": "timeline.json"}

    # Priority 2 (Fallback): Evaluate all `.srt` and `.ass` subtitle candidates and choose the
    # richest (most spoken words) source — preferring `.srt` on ties so sparse `highlights` ASS
    # never overshadows a full-narration `subtitles.srt`.
    srt_candidates = _discover_subtitle_fallback_paths(
        data=data,
        base_dir=base_dir,
        ext=".srt",
        preferred_names=("subtitles.srt",),
        output_dir=output_dir,
        explicit_paths=(subtitle_path,),
    )
    best_srt: tuple[Path, list[dict]] | None = None
    for srt_cand in srt_candidates:
        try:
            if not srt_cand.is_file() or srt_cand.stat().st_size <= 0:
                continue
            srt_words = parse_srt_word_timestamps(srt_cand)
        except Exception:
            continue
        if srt_words and (best_srt is None or len(srt_words) > len(best_srt[1])):
            best_srt = (srt_cand, srt_words)

    ass_candidates = _discover_subtitle_fallback_paths(
        data=data,
        base_dir=base_dir,
        ext=".ass",
        preferred_names=("kinetic_subtitles.ass",),
        output_dir=output_dir,
        explicit_paths=(kinetic_path, subtitle_path),
        skip_stems=_SKIP_ASS_FALLBACK_STEMS,
    )
    best_ass: tuple[Path, list[dict]] | None = None
    for ass_cand in ass_candidates:
        try:
            if not ass_cand.is_file() or ass_cand.stat().st_size <= 0:
                continue
            ass_words = parse_ass_word_timestamps(ass_cand)
        except Exception:
            continue
        if ass_words and (best_ass is None or len(ass_words) > len(best_ass[1])):
            best_ass = (ass_cand, ass_words)

    chosen: tuple[Path, list[dict]] | None = None
    if best_srt is not None and best_ass is not None:
        chosen = best_srt if len(best_srt[1]) >= len(best_ass[1]) else best_ass
    elif best_srt is not None:
        chosen = best_srt
    elif best_ass is not None:
        chosen = best_ass

    if chosen is not None:
        chosen_path, chosen_words = chosen
        print(
            f"[ChapterAlign] transcript.json yok; yedek altyazıdan kelime zamanları yüklendi: "
            f"{chosen_path.name} ({len(chosen_words)} kelime)",
            flush=True,
        )
        return {"words": chosen_words, "source": chosen_path.name}

    return None


def _is_chapter_num_token(tok: str, ch_num: int) -> bool:
    if ch_num > 0 and ch_num in _TR_CHAPTER_NUM_TOKENS:
        return tok in _TR_CHAPTER_NUM_TOKENS[ch_num]
    return tok in _ALL_ORDINAL_PREFIX_WORDS


def _find_preceding_chapter_announcement_idx(
    flat_words: list[dict],
    match_g_idx: int,
    ch_num: int,
) -> int:
    """
    Checks if 1–3 words immediately before `match_g_idx` (within 2.2s) form a spoken
    chapter announcement such as `Üçüncü bölüm`, `Bölüm 3`, or `3. bölüm`.
    Returns the earliest index of the announcement, or `match_g_idx` if none found.
    """
    if match_g_idx <= 0:
        return match_g_idx
    anchor_t = flat_words[match_g_idx]["start"]
    lo_idx = max(0, match_g_idx - 3)
    for idx in range(lo_idx, match_g_idx):
        w = flat_words[idx]
        if (anchor_t - w["start"]) > 2.2:
            continue
        tok = w["word"]
        # Pattern 1: "<ordinal/num> bölüm" (e.g. "ucuncu bolum", "3 bolum")
        if _is_chapter_num_token(tok, ch_num) and (idx + 1) < match_g_idx:
            if flat_words[idx + 1]["word"] in _CHAPTER_MARKER_WORDS:
                return idx
        # Pattern 2: "bölüm <num/ordinal>" (e.g. "bolum 3", "bolum uc")
        if tok in _CHAPTER_MARKER_WORDS:
            if (idx + 1) < match_g_idx and _is_chapter_num_token(flat_words[idx + 1]["word"], ch_num):
                return idx
            # Single trailing "bölüm" immediately before heading
            if idx == match_g_idx - 1 and (anchor_t - w["end"]) <= 0.8:
                return idx
    return match_g_idx


def _find_spoken_announcement_spans(
    flat_words: list[dict],
    win_indices: list[int],
    ch_num: int,
) -> list[tuple[int, int]]:
    """
    Finds `(start_g_idx, end_g_idx)` spans for spoken chapter announcements (`bölüm 3`, `üçüncü bölüm`, etc.)
    inside `win_indices`.
    """
    spans: list[tuple[int, int]] = []
    win_set = set(win_indices)
    for g_idx in win_indices:
        tok = flat_words[g_idx]["word"]
        nxt = g_idx + 1
        if nxt not in win_set:
            continue
        nxt_tok = flat_words[nxt]["word"]
        if (flat_words[nxt]["start"] - flat_words[g_idx]["start"]) > 1.6:
            continue
        if tok in _CHAPTER_MARKER_WORDS and _is_chapter_num_token(nxt_tok, ch_num):
            spans.append((g_idx, nxt))
        elif _is_chapter_num_token(tok, ch_num) and nxt_tok in _CHAPTER_MARKER_WORDS:
            spans.append((g_idx, nxt))
    return spans


def align_chapter_split_to_spoken_heading(
    chapter: dict,
    transcript_words_or_segments: object,
    audio_path: Path | str | None,
    ffmpeg_bin: str | None = None,
    min_t: float = 1.05,
    max_t: float | None = None,
    chapter_num: int | None = None,
    base_dir: Path | str | None = None,
    timeline_path: Path | str | None = None,
    output_dir: Path | str | None = None,
) -> dict:
    """
    v4.4-D + v4.5.3 Universal Root Fix for Spoken Chapter-Heading Pause Alignment:
      1. Auto-discovers word timestamps (`transcript.json` -> richest `*.srt`/`*.ass` fallback
         by spoken word count, preferring `.srt` on ties) when `base_dir`/`timeline_path`/`output_dir` is available.
      2. Turkish-aware normalization (`İ->i, I->ı`) + ASCII fold + structural prefix & stopword strip.
      3. Asymmetric expanded window `[raw_start - 12.0s, raw_start + 35.0s]`.
      4. Tiered matching:
         - Tier A: Flexible 2+ meaningful heading words in order (Turkish stem/suffix/softening tolerant,
           <= 3 intermediate words & <= 3.0s gap).
         - Tier B: Spoken chapter announcement (`bölüm <n>` / `<ordinal> bölüm`) + >= 1 heading stem,
           or single-word heading with >= 0.30s preceding pause.
         - Tier C: Longest distinctive heading word (>= 5 chars) with >= 0.35s preceding pause.
      5. Locks safely into the natural silence gap strictly AFTER the preceding word's `end`
         and strictly BEFORE the spoken heading's first syllable (never cuts previous sentence!).
    """
    try:
        raw_start = max(0.0, float(chapter.get("start", chapter.get("startSec", chapter.get("timeSec", 0.0)))))
    except (TypeError, ValueError):
        raw_start = 0.0
    raw_title = str(chapter.get("title") or chapter.get("label") or "").strip()
    ch_num = int(chapter_num if chapter_num is not None else chapter.get("chapterNum", chapter.get("index", 0)))

    resolved_base: Path | None = None
    if timeline_path is not None:
        resolved_base = Path(timeline_path).resolve().parent
    elif base_dir is not None:
        resolved_base = Path(base_dir).resolve()
    resolved_out_dir: Path | None = Path(output_dir).resolve() if output_dir is not None else None

    resolved_tl_path: Path | None = Path(timeline_path).resolve() if timeline_path is not None else None
    effective_transcript = transcript_words_or_segments
    if resolved_base is not None or resolved_out_dir is not None or resolved_tl_path is not None:
        inline_dict = effective_transcript if isinstance(effective_transcript, dict) else (
            {"words": effective_transcript} if isinstance(effective_transcript, list) else None
        )
        discovered = _load_project_transcript_for_alignment(
            inline_dict,
            resolved_base,
            output_dir=resolved_out_dir,
            timeline_path=resolved_tl_path,
        )
        if discovered is not None:
            effective_transcript = discovered

    heading_words = _extract_heading_keywords(raw_title, max_words=6)
    flat_words, _, detected_source = _flatten_transcript_words_with_meta(effective_transcript)
    source_label = detected_source or ("inline" if flat_words else "none")

    spoken_start: float | None = None
    matched_words: list[str] = []
    matched_raw_words: list[str] = []
    matched_tier: str = "fallback"
    matched_g_idx: int | None = None
    fallback_reason: str = ""

    if not heading_words:
        fallback_reason = "empty_heading_keywords"
    elif not flat_words:
        fallback_reason = "no_transcript_words"
    else:
        win_lo = max(0.0, raw_start - CHAPTER_HEADING_SEARCH_BACK_SEC)
        win_hi = raw_start + CHAPTER_HEADING_SEARCH_AHEAD_SEC
        win_indices = [
            g_idx for g_idx, w in enumerate(flat_words)
            if win_lo <= w["start"] <= win_hi
        ]

        if not win_indices:
            fallback_reason = f"no_words_in_window[{win_lo:.1f}..{win_hi:.1f}s]"
        else:
            def _pre_pause_at(g_i: int) -> float:
                if g_i <= 0:
                    return 1.0
                return float(flat_words[g_i]["start"]) - float(flat_words[g_i - 1]["end"])

            n_h = len(heading_words)

            # --- TIER A: Flexible 2+ meaningful heading words in chronological order ---
            if n_h >= 2:
                best_a_rank: tuple[int, int, int, int, float] | None = None
                best_a_choice: tuple[int, list[str], list[str]] | None = None

                win_pos_by_g = {g_i: pos for pos, g_i in enumerate(win_indices)}
                for pos0, g0 in enumerate(win_indices):
                    w0 = flat_words[g0]
                    for h_start in range(n_h - 1):
                        if not _words_match_turkish(heading_words[h_start], w0["word"]):
                            continue
                        matched = [w0["word"]]
                        matched_raw = [w0.get("raw") or w0["word"]]
                        exact_cnt = 1 if heading_words[h_start] == w0["word"] else 0
                        last_pos = pos0
                        last_t = w0["start"]
                        last_h = h_start

                        for h_next in range(h_start + 1, n_h):
                            # Up to 3 intermediate words (gap of 4 positions) and <= 3.0s
                            for look_pos in range(last_pos + 1, min(len(win_indices), last_pos + 5)):
                                cand_g = win_indices[look_pos]
                                cand = flat_words[cand_g]
                                if (cand["start"] - last_t) > 3.0:
                                    break
                                if _words_match_turkish(heading_words[h_next], cand["word"]):
                                    matched.append(cand["word"])
                                    matched_raw.append(cand.get("raw") or cand["word"])
                                    if heading_words[h_next] == cand["word"]:
                                        exact_cnt += 1
                                    last_pos = look_pos
                                    last_t = cand["start"]
                                    last_h = h_next
                                    break

                        if len(matched) >= 2:
                            eff_g = _find_preceding_chapter_announcement_idx(flat_words, g0, ch_num)
                            pre_p = _pre_pause_at(eff_g)
                            has_natural_pause = 1 if pre_p >= 0.25 else 0
                            starts_at_first = 1 if h_start == 0 else 0
                            eff_t = float(flat_words[eff_g]["start"])
                            cand_rank = (
                                len(matched),
                                has_natural_pause,
                                starts_at_first,
                                exact_cnt,
                                -abs(eff_t - raw_start),
                            )
                            if best_a_rank is None or cand_rank > best_a_rank:
                                best_a_rank = cand_rank
                                prefix_raw = [
                                    flat_words[k].get("raw") or flat_words[k]["word"]
                                    for k in range(eff_g, g0)
                                ]
                                best_a_choice = (eff_g, matched, prefix_raw + matched_raw)

                if best_a_choice is not None:
                    matched_g_idx, matched_words, matched_raw_words = best_a_choice
                    spoken_start = float(flat_words[matched_g_idx]["start"])
                    matched_tier = "A"

            # --- TIER B: Spoken chapter announcement + >= 1 heading stem, OR single-word heading + pause ---
            if spoken_start is None:
                best_b_rank: tuple[int, int, float] | None = None
                best_b_choice: tuple[int, list[str], list[str]] | None = None

                ann_spans = _find_spoken_announcement_spans(flat_words, win_indices, ch_num)
                for ann_start_g, ann_end_g in ann_spans:
                    ann_end_t = float(flat_words[ann_end_g]["start"])
                    found_h_words: list[str] = []
                    found_h_raw: list[str] = []
                    for look_g in range(ann_end_g + 1, min(len(flat_words), ann_end_g + 6)):
                        cand = flat_words[look_g]
                        if (cand["start"] - ann_end_t) > 3.0:
                            break
                        if any(_words_match_turkish(hw, cand["word"]) for hw in heading_words):
                            found_h_words.append(cand["word"])
                            found_h_raw.append(cand.get("raw") or cand["word"])
                    if found_h_words:
                        pre_p = _pre_pause_at(ann_start_g)
                        eff_t = float(flat_words[ann_start_g]["start"])
                        rank = (len(found_h_words), 1 if pre_p >= 0.25 else 0, -abs(eff_t - raw_start))
                        if best_b_rank is None or rank > best_b_rank:
                            best_b_rank = rank
                            ann_raw = [
                                flat_words[k].get("raw") or flat_words[k]["word"]
                                for k in range(ann_start_g, ann_end_g + 1)
                            ]
                            best_b_choice = (ann_start_g, found_h_words, ann_raw + found_h_raw)

                # Single meaningful heading word with natural pause >= 0.30s
                if best_b_choice is None and n_h == 1:
                    hw0 = heading_words[0]
                    for g_i in win_indices:
                        cand = flat_words[g_i]
                        if not _words_match_turkish(hw0, cand["word"]):
                            continue
                        eff_g = _find_preceding_chapter_announcement_idx(flat_words, g_i, ch_num)
                        pre_p = _pre_pause_at(eff_g)
                        if pre_p < 0.30:
                            continue
                        eff_t = float(flat_words[eff_g]["start"])
                        rank = (1, 1 if pre_p >= 0.40 else 0, -abs(eff_t - raw_start))
                        if best_b_rank is None or rank > best_b_rank:
                            best_b_rank = rank
                            prefix_raw = [
                                flat_words[k].get("raw") or flat_words[k]["word"]
                                for k in range(eff_g, g_i)
                            ]
                            best_b_choice = (
                                eff_g,
                                [cand["word"]],
                                prefix_raw + [cand.get("raw") or cand["word"]],
                            )

                if best_b_choice is not None:
                    matched_g_idx, matched_words, matched_raw_words = best_b_choice
                    spoken_start = float(flat_words[matched_g_idx]["start"])
                    matched_tier = "B"

            # --- TIER C: Single longest distinctive heading stem (>= 5 chars) + >= 0.35s natural pause ---
            if spoken_start is None:
                distinctive = sorted(
                    [hw for hw in heading_words if len(hw) >= 5],
                    key=lambda w: len(w),
                    reverse=True,
                )
                best_c_rank: tuple[int, int, float] | None = None
                best_c_choice: tuple[int, list[str], list[str]] | None = None
                for hw in distinctive:
                    for g_i in win_indices:
                        cand = flat_words[g_i]
                        if not _words_match_turkish(hw, cand["word"]):
                            continue
                        eff_g = _find_preceding_chapter_announcement_idx(flat_words, g_i, ch_num)
                        pre_p = _pre_pause_at(eff_g)
                        if pre_p < 0.35:
                            continue
                        eff_t = float(flat_words[eff_g]["start"])
                        rank = (len(hw), 1 if pre_p >= 0.45 else 0, -abs(eff_t - raw_start))
                        if best_c_rank is None or rank > best_c_rank:
                            best_c_rank = rank
                            prefix_raw = [
                                flat_words[k].get("raw") or flat_words[k]["word"]
                                for k in range(eff_g, g_i)
                            ]
                            best_c_choice = (
                                eff_g,
                                [cand["word"]],
                                prefix_raw + [cand.get("raw") or cand["word"]],
                            )
                if best_c_choice is not None:
                    matched_g_idx, matched_words, matched_raw_words = best_c_choice
                    spoken_start = float(flat_words[matched_g_idx]["start"])
                    matched_tier = "C"

            if spoken_start is None:
                fallback_reason = f"no_tier_match_for[{','.join(heading_words[:4])}]"

    prev_word_end: float | None = None
    if spoken_start is not None and matched_g_idx is not None and matched_g_idx > 0:
        prev_word_end = float(flat_words[matched_g_idx - 1]["end"])

    if spoken_start is not None:
        gap = (spoken_start - prev_word_end) if prev_word_end is not None else None
        # Compute strict zero-cut safety bounds [safe_lo, safe_hi] between prev_word_end and spoken_start
        if prev_word_end is not None and gap is not None:
            if gap > 0.08:
                safe_lo = max(float(min_t), prev_word_end + 0.04)
                safe_hi = spoken_start - 0.03
            elif gap > 0.0:
                safe_lo = max(float(min_t), prev_word_end + gap * 0.4)
                safe_hi = max(safe_lo, spoken_start - 0.01)
            else:
                safe_lo = max(float(min_t), prev_word_end, spoken_start)
                safe_hi = safe_lo
        else:
            safe_lo = max(float(min_t), spoken_start - CHAPTER_VALLEY_PRE_WINDOW_SEC)
            safe_hi = spoken_start + CHAPTER_VALLEY_POST_WINDOW_SEC

        if max_t is not None and math.isfinite(float(max_t)):
            safe_hi = min(safe_hi, float(max_t))
            safe_lo = min(safe_lo, safe_hi)

        # Deterministic transcript-gap lock (never cuts prev_word_end, never eats spoken_start)
        if prev_word_end is not None and gap is not None and gap > 0.0:
            transcript_lock_t = prev_word_end + min(0.15, gap * 0.4)
        else:
            transcript_lock_t = max(float(min_t), spoken_start - 0.12)
        if safe_hi >= safe_lo:
            transcript_lock_t = max(safe_lo, min(safe_hi, transcript_lock_t))

        if audio_path is not None and safe_hi > safe_lo + 0.03:
            valley_lo = max(float(min_t), safe_lo, spoken_start - CHAPTER_VALLEY_PRE_WINDOW_SEC)
            valley_hi = min(safe_hi, spoken_start + CHAPTER_VALLEY_POST_WINDOW_SEC)
            if valley_hi <= valley_lo + 0.02:
                valley_lo = safe_lo
                valley_hi = safe_hi
            snap_res = snap_split_to_silence_valley(
                audio_path=audio_path,
                target_t=spoken_start,
                window_sec=CHAPTER_VALLEY_PRE_WINDOW_SEC + 0.05,
                min_t=valley_lo,
                max_t=valley_hi,
                ffmpeg_bin=ffmpeg_bin,
                center_in_valley=True,
                prefer_before_target=True,
            )
            if snap_res.get("snapped"):
                valley_t = max(safe_lo, min(safe_hi, float(snap_res["snapped_t"])))
            else:
                valley_t = transcript_lock_t
        else:
            snap_res = {
                "snapped": True,
                "rms_before_db": -120.0,
                "rms_after_db": -120.0,
            }
            valley_t = transcript_lock_t
    else:
        snap_res = snap_split_to_silence_valley(
            audio_path=audio_path,
            target_t=raw_start,
            window_sec=SILENCE_SNAP_WINDOW_SEC,
            min_t=float(min_t),
            max_t=max_t,
            ffmpeg_bin=ffmpeg_bin,
        )
        valley_t = float(snap_res["snapped_t"])

    matched_text = " ".join(matched_raw_words).strip()
    return {
        "chapter_num": ch_num,
        "title": raw_title,
        "raw_start": raw_start,
        "spoken_start": spoken_start,
        "valley_t": valley_t,
        "delta_sec": valley_t - raw_start,
        "tier": matched_tier,
        "matched_text": matched_text,
        "source": source_label,
        "fallback_reason": fallback_reason,
        "prev_word_end": prev_word_end,
        "found_spoken": spoken_start is not None,
        "snapped": bool(snap_res.get("snapped", False)),
        "rms_before_db": float(snap_res.get("rms_before_db", -120.0)),
        "rms_after_db": float(snap_res.get("rms_after_db", -120.0)),
        "matched_words": matched_words,
    }


class TimelineOffsetMapper:
    """
    v4.2-C Unified deterministic piecewise-monotonic timeline offset mapper.
    Combines brand intro placement (`start` or `after_hook`) and all chapter breathing
    pauses (`chapter_pause_events`) into a single source of truth for:
      - Narration / Subtitles (.srt, kinetic .ass) / CTA / SFX timestamps (`map_narration`)
      - Chapter title cards (`chapters.ass`) & YouTube `chapters.txt` (`map_chapter_card`)
      - Sample-exact 48kHz voiceover split insertions (`voice_split_insertions`)
      - Global BGM Chapter Swell breathing windows (`chapter_pause_windows`)
    """

    def __init__(
        self,
        intro_sec: float = 0.0,
        intro_placement: str = "start",
        hook_end_orig_sec: float = 0.0,
        chapter_pause_events: list[dict] | None = None,
    ) -> None:
        self.intro_sec = max(0.0, float(intro_sec or 0.0))
        req_place = str(intro_placement or "start").strip().lower()
        self.hook_end_orig_sec = max(0.0, float(hook_end_orig_sec or 0.0))
        self.intro_placement = (
            "after_hook"
            if (req_place == "after_hook" and self.intro_sec > 1e-6 and self.hook_end_orig_sec > 1e-4)
            else "start"
        )

        raw_events: list[dict] = []
        if self.intro_sec > 1e-6:
            intro_orig_t = self.hook_end_orig_sec if self.intro_placement == "after_hook" else 0.0
            raw_events.append({
                "kind": "intro",
                "orig_t": intro_orig_t,
                "dur": self.intro_sec,
                "scene_index": -1,
                "chapter_title": "",
            })

        for ev in (chapter_pause_events or []):
            if not isinstance(ev, dict):
                continue
            try:
                ev_t = float(ev.get("orig_start_sec", ev.get("orig_t", 0.0)))
                ev_d = float(ev.get("pause_sec", ev.get("dur", 0.0)))
            except (TypeError, ValueError):
                continue
            if not (math.isfinite(ev_t) and math.isfinite(ev_d)):
                continue
            if ev_t <= 1.0 or ev_d <= 1e-6:
                continue
            raw_orig_t_val = ev.get("raw_orig_start_sec", ev.get("raw_orig_t", ev_t))
            try:
                raw_orig_t = float(raw_orig_t_val)
                if not math.isfinite(raw_orig_t):
                    raw_orig_t = ev_t
            except (TypeError, ValueError):
                raw_orig_t = ev_t
            raw_ch_start_val = ev.get("raw_chapter_start_sec", ev.get("raw_chapter_start"))
            try:
                raw_ch_start = float(raw_ch_start_val) if raw_ch_start_val is not None else None
                if raw_ch_start is not None and not math.isfinite(raw_ch_start):
                    raw_ch_start = None
            except (TypeError, ValueError):
                raw_ch_start = None
            spoken_val = ev.get("spoken_orig_t", ev.get("spoken_start"))
            try:
                spoken_orig_t = float(spoken_val) if spoken_val is not None else None
                if spoken_orig_t is not None and not math.isfinite(spoken_orig_t):
                    spoken_orig_t = None
            except (TypeError, ValueError):
                spoken_orig_t = None
            raw_events.append({
                "kind": "chapter_pause",
                "orig_t": ev_t,
                "raw_orig_t": raw_orig_t,
                "raw_chapter_start": raw_ch_start,
                "spoken_orig_t": spoken_orig_t,
                "spoken_aligned": bool(ev.get("spoken_aligned", False)),
                "dur": ev_d,
                "scene_index": int(ev.get("scene_index", -1)),
                "chapter_title": str(ev.get("chapter_title") or ""),
            })

        # Deterministic chronological order: at identical orig_t, brand intro plays first,
        # immediately followed by the chapter breathing pause.
        raw_events.sort(key=lambda item: (round(item["orig_t"], 6), 0 if item["kind"] == "intro" else 1))

        self.events: list[dict] = []
        cum_added = 0.0
        for ev in raw_events:
            g_start = ev["orig_t"] + cum_added
            g_end = g_start + ev["dur"]
            enriched = {
                **ev,
                "global_start_sec": g_start,
                "global_end_sec": g_end,
                "cum_before_sec": cum_added,
                "cum_after_sec": cum_added + ev["dur"],
            }
            self.events.append(enriched)
            cum_added += ev["dur"]

        self.total_added_sec = cum_added
        self.chapter_events: list[dict] = [ev for ev in self.events if ev["kind"] == "chapter_pause"]

    def map_narration(self, t_orig: float) -> float:
        """Maps an original narration timestamp to global video time (includes intro + all pauses <= t_orig)."""
        t = max(0.0, float(t_orig))
        shift = 0.0
        for ev in self.events:
            if ev["kind"] == "intro" and ev["orig_t"] <= 1e-6:
                shift += ev["dur"]
            elif t >= ev["orig_t"] - 1e-4:
                shift += ev["dur"]
        return t + shift

    def map_narration_interval(self, s_orig: float, e_orig: float) -> tuple[float, float]:
        """
        Maps a narration/subtitle interval `[s_orig, e_orig]` to global time while clamping `e_orig`
        before any insertion boundary strictly after `s_orig` so text never bleeds into an intro
        or chapter breathing pause.
        """
        s = max(0.0, float(s_orig))
        e = max(s, float(e_orig))
        g_s = self.map_narration(s)
        clamped_e = e
        for ev in self.events:
            ev_t = ev["orig_t"]
            if ev_t > 1e-6 and (s + 1e-4) < ev_t < (clamped_e - 1e-4):
                clamped_e = ev_t
                break
        g_e = g_s + max(0.0, clamped_e - s)
        return (g_s, g_e)

    def _find_matching_chapter_event(self, t_orig: float, match_tol_sec: float = 0.55) -> dict | None:
        t = max(0.0, float(t_orig))
        if t <= 0.8 or not self.chapter_events:
            return None
        best_ev: dict | None = None
        best_dist = float("inf")
        for ev in self.chapter_events:
            anchors = [ev["orig_t"], float(ev.get("raw_orig_t", ev["orig_t"]))]
            if ev.get("raw_chapter_start") is not None:
                anchors.append(float(ev["raw_chapter_start"]))
            if ev.get("spoken_orig_t") is not None:
                anchors.append(float(ev["spoken_orig_t"]))
            dist = min(abs(a - t) for a in anchors)
            if dist <= match_tol_sec and dist < best_dist:
                best_dist = dist
                best_ev = ev
        return best_ev

    def map_chapter_card(self, t_orig: float, match_tol_sec: float = 0.55) -> tuple[float, float]:
        """
        Maps a chapter title start timestamp to `(global_start_sec, own_pause_sec)`:
          - v4.4-A spoken-aligned chapter pause (`spoken_aligned=True`): opens the chapter title
            card at the EXACT end of the breathing pause (`global_end_sec`, right as the narrator
            reads the chapter heading!), returning `(global_end_sec, own_pause_sec)`.
          - Legacy unaligned chapter pause (`spoken_aligned=False`): starts at the beginning of its
            breathing window (`global_start_sec`), returning `(global_start_sec, own_pause_sec)`.
          - Otherwise (e.g. Chapter 1 at `00:00` or when `chapter_pause_sec == 0`), maps identically
            to `map_narration(t_orig)` with `own_pause_sec = 0.0`.
        """
        t = max(0.0, float(t_orig))
        best_ev = self._find_matching_chapter_event(t, match_tol_sec=match_tol_sec)
        if best_ev is not None:
            if best_ev.get("spoken_aligned"):
                return (float(best_ev["global_end_sec"]), float(best_ev["dur"]))
            return (float(best_ev["global_start_sec"]), float(best_ev["dur"]))
        return (self.map_narration(t), 0.0)

    def next_chapter_global_start(self, after_global_sec: float) -> float | None:
        """Returns the earliest chapter pause global_start_sec strictly after `after_global_sec`."""
        for ev in self.chapter_events:
            if ev["global_start_sec"] > after_global_sec + 0.15:
                return float(ev["global_start_sec"])
        return None

    def chapter_pause_windows(self) -> list[tuple[float, float]]:
        """Returns global `(start_sec, end_sec)` tuples for every chapter breathing pause window."""
        return [(float(ev["global_start_sec"]), float(ev["global_end_sec"])) for ev in self.chapter_events]

    def voice_split_insertions(self) -> tuple[float, list[tuple[float, float]]]:
        """
        Coalesces all voiceover silence insertions at identical `orig_t` (e.g. `after_hook` intro
        immediately followed by Chapter 2 breathing pause at the same narration timestamp).
        Returns `(leading_silence_sec, [(orig_t_sec, silence_dur_sec), ...])`.
        """
        leading = 0.0
        merged: list[list[float]] = []
        for ev in self.events:
            if ev["orig_t"] <= 1e-6:
                leading += ev["dur"]
            else:
                if merged and abs(merged[-1][0] - ev["orig_t"]) <= 1e-3:
                    merged[-1][1] += ev["dur"]
                else:
                    merged.append([float(ev["orig_t"]), float(ev["dur"])])
        return (leading, [(item[0], item[1]) for item in merged])


def format_youtube_chapters_txt(
    chapter_titles: list[dict] | None,
    intro_sec: float = 0.0,
    intro_placement: str = "start",
    hook_end_sec: float = 0.0,
    timeline_mapper: TimelineOffsetMapper | None = None,
) -> str:
    """
    Formats YouTube-ready `chapters.txt` lines (`MM:SS Title` or `H:MM:SS Title`) with exact
    intro-placement & v4.2-C chapter-pause synchronization (chapter timestamps land at the exact
    start of each chapter's breathing window).
    """
    if not isinstance(chapter_titles, list) or not chapter_titles:
        return ""
    valid: list[tuple[float, str]] = []
    for ch in chapter_titles:
        if not isinstance(ch, dict):
            continue
        title = str(ch.get("title") or "").strip()
        if not title:
            continue
        try:
            raw_start = max(0.0, float(ch.get("startSec", 0.0)))
        except (TypeError, ValueError):
            raw_start = 0.0
        valid.append((raw_start, title))
    if not valid:
        return ""
    valid.sort(key=lambda item: item[0])

    lines: list[str] = []
    for raw_start, title in valid:
        if timeline_mapper is not None:
            g_sec, _ = timeline_mapper.map_chapter_card(raw_start)
        else:
            g_sec = map_narration_time_to_global(
                raw_start,
                intro_sec=intro_sec,
                intro_placement=intro_placement,
                hook_end_sec=hook_end_sec,
            )
        lines.append(f"{fmt_time(g_sec)} {title}")
    return "\n".join(lines) + "\n"


def compute_zero_drift_transition_plan(
    scenes: list[dict],
    fps: int = 30,
    chapter_titles: list[dict] | None = None,
    intro_frames: int = 0,
    outro_frames: int = 0,
    brand_transition_sec: float = BRAND_TRANSITION_SEC,
    intro_placement: str = "start",
    chapter_pause_sec: float = 0.0,
    audio_path: Path | str | None = None,
    ffmpeg_bin: str | None = None,
    silence_snap_window_sec: float = SILENCE_SNAP_WINDOW_SEC,
    transcript_words_or_segments: object | None = None,
    base_dir: Path | str | None = None,
) -> dict:
    """
    Computes a frame-accurate, zero-drift timeline and transition plan across N scenes
    (including optional brand intro/outro smooth 0.45s fades in either `start` or
    YouTube-friendly `after_hook` placement, plus optional v4.2-C chapter breathing pauses
    and v4.4-A spoken-heading chapter pause alignment).

    Zero-Drift Guarantee:
      For every scene i -> i+1 transition of `tf` frames, scene i is extended by `tail_f = tf`
      frames (via clone/extra frames, never looping) while scene i+1 starts its body at frame
      `head_f = tf`. Each eligible chapter-start scene (chapter_index >= 1, orig_start > 1.0s)
      is extended cleanly by exact `pause_frames` (`int(round(P * fps))`).
      The emitted segment frame sum telescopes identically to:
          intro_frames + orig_doc_frames + total_pause_frames + outro_frames
      producing 0 frames (0.0000s) cumulative drift at any length (60-150+ scenes).
    """
    n = len(scenes)
    safe_fps = max(1, int(fps))
    safe_intro_f = max(0, int(intro_frames))
    safe_outro_f = max(0, int(outro_frames))
    try:
        raw_pause_f = float(chapter_pause_sec or 0.0)
        if not math.isfinite(raw_pause_f):
            raw_pause_f = 0.0
    except (TypeError, ValueError):
        raw_pause_f = 0.0
    clamped_pause_sec = max(0.0, min(CHAPTER_PAUSE_MAX_SEC, raw_pause_f))
    pause_frames = int(round(clamped_pause_sec * safe_fps)) if clamped_pause_sec >= 0.05 else 0
    actual_pause_sec = pause_frames / float(safe_fps)

    enriched_scenes = resolve_scene_chapter_flags(scenes, chapter_titles)

    orig_boundary_frames = [0]
    cum_sec = 0.0
    for sc in enriched_scenes:
        dur_sec = max(0.1, _extract_scene_duration(sc, default_sec=0.1))
        cum_sec += dur_sec
        b = max(orig_boundary_frames[-1] + 2, int(round(cum_sec * safe_fps)))
        orig_boundary_frames.append(b)

    orig_timeline_frames = [orig_boundary_frames[i + 1] - orig_boundary_frames[i] for i in range(n)]
    raw_orig_t_by_boundary: dict[int, float] = {
        k: orig_boundary_frames[k] / float(safe_fps) for k in range(len(orig_boundary_frames))
    }

    # v4.2-C + v4.4-A: Identify eligible chapter pause scene indices (NEVER Chapter 1 / index 0 / t <= 1.0s)
    # and align each BÖLÜM 2+ split to the actual spoken chapter heading + pre-heading silence valley.
    chapter_pause_scene_indices: set[int] = set()
    chapter_align_events: list[dict] = []
    aligned_chapter_meta_by_boundary: dict[int, dict] = {}
    aligned_chapter_boundaries: set[int] = set()

    if pause_frames > 0 and n > 1:
        if isinstance(chapter_titles, list) and chapter_titles:
            valid_ch: list[tuple[float, str, dict]] = []
            for ch in chapter_titles:
                if not isinstance(ch, dict):
                    continue
                title = str(ch.get("title") or "").strip()
                if not title:
                    continue
                try:
                    ch_start = max(0.0, float(ch.get("startSec", ch.get("start", 0.0))))
                except (TypeError, ValueError):
                    ch_start = 0.0
                valid_ch.append((ch_start, title, ch))
            valid_ch.sort(key=lambda item: item[0])

            # v4.7.5: Clear stale resolve_scene_chapter_flags marks on scenes 1..n-1 before
            # spoken-heading alignment so shifting a chapter to a neighbor scene never leaves
            # BOTH the old and new scenes marked is_chapter_start=True.
            if len(valid_ch) > 1:
                for i_clear in range(1, n):
                    enriched_scenes[i_clear]["is_chapter_start"] = False
                    enriched_scenes[i_clear]["_resolved_chapter_title"] = ""

            total_orig_sec = orig_boundary_frames[-1] / float(safe_fps)
            for c_idx, (ch_start, ch_title, ch_dict) in enumerate(valid_ch):
                # BÖLÜM 1 (chapter_index == 0) is strictly excluded
                if c_idx == 0:
                    continue

                align_info: dict | None = None
                effective_ch_t = ch_start
                if transcript_words_or_segments is not None or base_dir is not None:
                    align_info = align_chapter_split_to_spoken_heading(
                        chapter={"start": ch_start, "title": ch_title, **ch_dict},
                        transcript_words_or_segments=transcript_words_or_segments,
                        audio_path=audio_path,
                        ffmpeg_bin=ffmpeg_bin,
                        min_t=1.05,
                        max_t=max(1.1, total_orig_sec - 0.5),
                        chapter_num=c_idx + 1,
                        base_dir=base_dir,
                    )
                    if align_info.get("found_spoken"):
                        effective_ch_t = float(align_info["valley_t"])

                scene_bounds = [
                    (orig_boundary_frames[k] / float(safe_fps), orig_boundary_frames[k + 1] / float(safe_fps))
                    for k in range(n)
                ]
                target_idx = -1
                if align_info is not None and align_info.get("found_spoken"):
                    # Pick the interior scene boundary whose enclosing neighbors cleanly span valley_t
                    valley_f = int(round(effective_ch_t * safe_fps))
                    best_cand = -1
                    best_dist_f = float("inf")
                    for b_cand in range(1, n):
                        if b_cand in chapter_pause_scene_indices:
                            continue
                        prev_b = orig_boundary_frames[b_cand - 1]
                        next_b = orig_boundary_frames[b_cand + 1]
                        min_sc_f = max(2, min(int(round(0.5 * safe_fps)), (next_b - prev_b) // 4))
                        lo_f = max(prev_b + min_sc_f, int(math.ceil(1.05 * safe_fps)))
                        hi_f = next_b - min_sc_f
                        if lo_f <= valley_f <= hi_f:
                            d_f = abs(orig_boundary_frames[b_cand] - valley_f)
                            if d_f < best_dist_f:
                                best_dist_f = d_f
                                best_cand = b_cand
                    if best_cand > 0:
                        target_idx = best_cand
                    else:
                        target_idx = min(
                            (k for k in range(1, n) if k not in chapter_pause_scene_indices),
                            key=lambda k: abs(scene_bounds[k][0] - effective_ch_t),
                            default=-1,
                        )

                    if target_idx > 0:
                        prev_b = orig_boundary_frames[target_idx - 1]
                        next_b = orig_boundary_frames[target_idx + 1]
                        min_sc_f = max(2, min(int(round(0.5 * safe_fps)), (next_b - prev_b) // 4))
                        lo_f = max(prev_b + min_sc_f, int(math.ceil(1.05 * safe_fps)))
                        hi_f = next_b - min_sc_f
                        if hi_f >= lo_f:
                            clamped_f = max(lo_f, min(hi_f, valley_f))
                            orig_boundary_frames[target_idx] = clamped_f
                            orig_timeline_frames[target_idx - 1] = (
                                orig_boundary_frames[target_idx] - orig_boundary_frames[target_idx - 1]
                            )
                            orig_timeline_frames[target_idx] = (
                                orig_boundary_frames[target_idx + 1] - orig_boundary_frames[target_idx]
                            )
                            actual_valley_t = clamped_f / float(safe_fps)
                            aligned_chapter_boundaries.add(target_idx)
                            aligned_chapter_meta_by_boundary[target_idx] = {
                                "chapter_num": c_idx + 1,
                                "title": ch_title,
                                "raw_chapter_start": ch_start,
                                "spoken_start": align_info["spoken_start"],
                                "valley_t": actual_valley_t,
                                "spoken_aligned": True,
                            }
                            chapter_align_events.append({
                                **align_info,
                                "valley_t": actual_valley_t,
                                "delta_sec": actual_valley_t - ch_start,
                                "boundary_index": target_idx,
                                "scene_num": target_idx + 1,
                            })
                else:
                    for k, (s_start, s_end) in enumerate(scene_bounds):
                        if (s_start - 0.05) <= ch_start < s_end:
                            if k + 1 < n and (s_end - ch_start) <= 1.0 and (ch_start - s_start) > 2.0:
                                target_idx = k + 1
                            else:
                                target_idx = k
                            break
                    if target_idx < 0:
                        target_idx = min(range(n), key=lambda k: abs(scene_bounds[k][0] - ch_start))
                    if align_info is not None:
                        chapter_align_events.append({
                            **align_info,
                            "boundary_index": target_idx,
                            "scene_num": target_idx + 1,
                        })

                if target_idx > 0 and (orig_boundary_frames[target_idx] / float(safe_fps)) > 1.0:
                    chapter_pause_scene_indices.add(target_idx)
                    enriched_scenes[target_idx]["is_chapter_start"] = True
                    enriched_scenes[target_idx]["_resolved_chapter_title"] = ch_title
        else:
            for i in range(1, n):
                if bool(enriched_scenes[i].get("is_chapter_start", False)):
                    if (orig_boundary_frames[i] / float(safe_fps)) > 1.0:
                        chapter_pause_scene_indices.add(i)

    desired_brand_f = max(0, int(round(max(0.0, float(brand_transition_sec)) * safe_fps)))
    req_placement = "after_hook" if str(intro_placement or "").strip().lower() == "after_hook" else "start"
    use_after_hook = bool(req_placement == "after_hook" and safe_intro_f > 0 and n >= 2)

    hook_scene_index = -1
    hook_end_orig_frame = 0
    hook_end_orig_sec = 0.0
    hook_end_global_frame = 0
    hook_end_global_sec = 0.0
    intro_in_xf_frames = 0
    intro_out_xf_frames = 0
    intro_xf_frames = 0

    if use_after_hook:
        # Select hook boundary on ORIGINAL unpaused narration boundaries so hook choice is stable
        hook_scene_index, hook_end_orig_frame, hook_end_orig_sec = select_after_hook_boundary(
            orig_boundary_frames, safe_fps
        )

    # v4.2-G: Zero-Syllable-Cut Silence Valley Snapping for both after_hook & chapter_pause splits.
    # Gently adjusts the shared boundary frame between scene (b_idx - 1) and scene b_idx so video cuts,
    # TimelineOffsetMapper thresholds, and 48kHz narrator audio splits stay locked with 0.0000s Zero-Drift!
    silence_snap_events: list[dict] = []
    if audio_path is not None and n >= 2:
        split_roles: dict[int, list[str]] = {}
        if use_after_hook and 0 <= hook_scene_index < (n - 1):
            split_roles.setdefault(hook_scene_index + 1, []).append("after_hook")
        for ch_idx in sorted(chapter_pause_scene_indices):
            if 0 < ch_idx < n:
                split_roles.setdefault(ch_idx, []).append("chapter_pause")

        for b_idx in sorted(split_roles.keys()):
            roles = split_roles[b_idx]
            is_chapter_role = "chapter_pause" in roles
            if (b_idx in aligned_chapter_boundaries) and (not is_chapter_role):
                continue
            old_f = orig_boundary_frames[b_idx]
            target_t = old_f / float(safe_fps)
            prev_len_f = orig_boundary_frames[b_idx] - orig_boundary_frames[b_idx - 1]
            next_len_f = orig_boundary_frames[b_idx + 1] - orig_boundary_frames[b_idx]
            min_scene_f = max(2, min(int(round(0.5 * safe_fps)), prev_len_f // 2, next_len_f // 2))
            min_f_bound = orig_boundary_frames[b_idx - 1] + min_scene_f
            max_f_bound = orig_boundary_frames[b_idx + 1] - min_scene_f
            if is_chapter_role:
                min_f_bound = max(min_f_bound, int(math.ceil(1.05 * safe_fps)))
            if max_f_bound <= min_f_bound + 2:
                continue

            min_bound_sec = max(0.5, min_f_bound / float(safe_fps))
            max_bound_sec = max_f_bound / float(safe_fps)
            rms_before_db = -120.0
            rms_after_db = -120.0

            if is_chapter_role:
                # v4.9.2: FFmpeg silencedetect 0-Kelime-Kesme Bölüm Nefesi Çapası (±2.5s)
                ch_snap = snap_chapter_cut_to_silence_valley(
                    audio_path=audio_path,
                    target_sec=target_t,
                    window_sec=max(2.5, float(silence_snap_window_sec)),
                    min_silence_dur=0.25,
                    noise_db=-32.0,
                    min_t=max(1.05, min_bound_sec),
                    max_t=max_bound_sec,
                    ffmpeg_bin=ffmpeg_bin,
                )
                if ch_snap["snapped"] or ch_snap["reason"] == "already_in_silence" or b_idx in aligned_chapter_boundaries:
                    snapped_raw_t = float(ch_snap["snapped_sec"])
                else:
                    # Fallback for sub-250ms inter-word dips when silencedetect finds no >=0.25s silence
                    snap_res = snap_split_to_silence_valley(
                        audio_path=audio_path,
                        target_t=target_t,
                        window_sec=silence_snap_window_sec,
                        min_t=min_bound_sec,
                        max_t=max_bound_sec,
                        ffmpeg_bin=ffmpeg_bin,
                    )
                    snapped_raw_t = float(snap_res["snapped_t"])
                    rms_before_db = float(snap_res["rms_before_db"])
                    rms_after_db = float(snap_res["rms_after_db"])
            else:
                snap_res = snap_split_to_silence_valley(
                    audio_path=audio_path,
                    target_t=target_t,
                    window_sec=silence_snap_window_sec,
                    min_t=min_bound_sec,
                    max_t=max_bound_sec,
                    ffmpeg_bin=ffmpeg_bin,
                )
                snapped_raw_t = float(snap_res["snapped_t"])
                rms_before_db = float(snap_res["rms_before_db"])
                rms_after_db = float(snap_res["rms_after_db"])

            new_f = max(min_f_bound, min(max_f_bound, int(round(snapped_raw_t * safe_fps))))
            snapped_frame_t = new_f / float(safe_fps)
            if new_f != old_f:
                orig_boundary_frames[b_idx] = new_f
                orig_timeline_frames[b_idx - 1] = orig_boundary_frames[b_idx] - orig_boundary_frames[b_idx - 1]
                orig_timeline_frames[b_idx] = orig_boundary_frames[b_idx + 1] - orig_boundary_frames[b_idx]
                if b_idx in aligned_chapter_meta_by_boundary:
                    aligned_chapter_meta_by_boundary[b_idx]["valley_t"] = snapped_frame_t

            silence_snap_events.append({
                "boundary_index": b_idx,
                "scene_num": b_idx + 1,
                "roles": roles,
                "target_t": target_t,
                "snapped_t": snapped_frame_t,
                "delta_sec": snapped_frame_t - target_t,
                "rms_before_db": rms_before_db,
                "rms_after_db": rms_after_db,
                "snapped": new_f != old_f,
            })

        if use_after_hook and 0 <= hook_scene_index < (n - 1):
            hook_end_orig_frame = orig_boundary_frames[hook_scene_index + 1]
            hook_end_orig_sec = hook_end_orig_frame / float(safe_fps)

    scene_pause_frames = [pause_frames if i in chapter_pause_scene_indices else 0 for i in range(n)]
    timeline_frames = [orig_timeline_frames[i] + scene_pause_frames[i] for i in range(n)]

    boundary_frames = [0]
    for i in range(n):
        boundary_frames.append(boundary_frames[-1] + timeline_frames[i])

    transitions: list[dict] = []
    counts = {"fadeblack": 0, "smoothleft": 0, "fade": 0, "cut": 0}
    for i in range(max(0, n - 1)):
        spec = select_scene_transition(enriched_scenes[i], enriched_scenes[i + 1])
        t_type = spec["transition"]
        if t_type not in ALLOWED_XFADE_TRANSITIONS:
            t_type = "fade"
        t_dur = float(spec["duration"])
        tf = 0 if (t_type == "cut" or t_dur < 0.15) else int(round(t_dur * safe_fps))
        max_tf = min(max(0, timeline_frames[i] - 2), max(0, timeline_frames[i + 1] - 2))
        tf = min(tf, max_tf)
        if tf < 2:
            tf = 0
            t_type = "cut"
            actual_dur = 0.0
            reason = "short_scene_cut"
        else:
            actual_dur = tf / float(safe_fps)
            reason = spec["reason"]

        counts[t_type] = counts.get(t_type, 0) + 1
        start_f = boundary_frames[i + 1]
        transitions.append({
            "index": i,
            "from_scene": i + 1,
            "to_scene": i + 2,
            "transition": t_type,
            "duration": actual_dur,
            "requested_duration": t_dur,
            "frames": tf,
            "start_frame": start_f,
            "start_sec": start_f / float(safe_fps),
            "orig_start_sec": orig_boundary_frames[i + 1] / float(safe_fps),
            "mid_sec": (start_f + (tf / 2.0)) / float(safe_fps),
            "reason": reason,
            "chapter_title": str(enriched_scenes[i + 1].get("_resolved_chapter_title") or ""),
        })

    if use_after_hook:
        hook_end_global_frame = boundary_frames[hook_scene_index + 1]
        hook_end_global_sec = hook_end_global_frame / float(safe_fps)
        # Replace direct transition between hook_scene_index and hook_scene_index + 1 with brand_intro
        orig_tr = transitions[hook_scene_index]
        orig_type = str(orig_tr.get("transition") or "cut")
        if orig_type in counts and counts[orig_type] > 0:
            counts[orig_type] -= 1
        counts["cut"] = counts.get("cut", 0) + 1
        transitions[hook_scene_index] = {
            **orig_tr,
            "transition": "cut",
            "duration": 0.0,
            "frames": 0,
            "reason": "after_hook_intro_split",
        }
        if desired_brand_f >= 2:
            k_head_f = transitions[hook_scene_index - 1]["frames"] if hook_scene_index > 0 else 0
            k_body_avail = timeline_frames[hook_scene_index] - k_head_f
            max_in_xf = min(max(0, safe_intro_f // 3), max(0, k_body_avail - 2))
            cand_in_xf = min(desired_brand_f, max_in_xf)
            if cand_in_xf >= 2:
                intro_in_xf_frames = cand_in_xf

            max_out_xf = min(max(0, safe_intro_f // 3), max(0, timeline_frames[hook_scene_index + 1] - 2))
            cand_out_xf = min(desired_brand_f, max_out_xf)
            if cand_out_xf >= 2:
                intro_out_xf_frames = cand_out_xf
        intro_xf_frames = intro_out_xf_frames
    elif safe_intro_f > 0 and n > 0 and desired_brand_f >= 2:
        max_intro_xf = min(max(0, safe_intro_f // 3), max(0, timeline_frames[0] - 2))
        cand_intro_xf = min(desired_brand_f, max_intro_xf)
        if cand_intro_xf >= 2:
            intro_xf_frames = cand_intro_xf
            intro_out_xf_frames = cand_intro_xf

    outro_xf_frames = 0
    if safe_outro_f > 0 and n > 0 and desired_brand_f >= 2:
        if use_after_hook and (hook_scene_index + 1) == (n - 1):
            last_head_f = intro_out_xf_frames
        elif n > 1:
            last_head_f = transitions[n - 2]["frames"]
        else:
            last_head_f = intro_xf_frames
        last_body_avail = timeline_frames[n - 1] - last_head_f
        max_outro_xf = min(max(0, safe_outro_f // 3), max(0, last_body_avail - 2))
        cand_outro_xf = min(desired_brand_f, max_outro_xf)
        if cand_outro_xf >= 2:
            outro_xf_frames = cand_outro_xf

    scene_plans: list[dict] = []
    emitted_frames = 0
    if safe_intro_f > 0 and not use_after_hook:
        emitted_frames += safe_intro_f  # intro body
        emitted_frames += intro_xf_frames  # intro -> scene 0 xfade

    for i in range(n):
        if use_after_hook:
            if i == 0:
                head_f = 0
            elif i == hook_scene_index + 1:
                head_f = intro_out_xf_frames
            else:
                head_f = transitions[i - 1]["frames"]

            if i == hook_scene_index:
                tail_f = intro_in_xf_frames
            elif i == n - 1:
                tail_f = outro_xf_frames
            else:
                tail_f = transitions[i]["frames"]
        else:
            head_f = intro_xf_frames if i == 0 else transitions[i - 1]["frames"]
            tail_f = transitions[i]["frames"] if i < n - 1 else outro_xf_frames

        body_f = timeline_frames[i] - head_f
        l_frames = timeline_frames[i] + tail_f
        emitted_frames += body_f
        if use_after_hook and i == hook_scene_index:
            # Scene k -> Intro xfade + Intro body + Intro -> Scene k+1 xfade
            emitted_frames += intro_in_xf_frames
            emitted_frames += (safe_intro_f - intro_in_xf_frames)
            emitted_frames += intro_out_xf_frames
        elif i < n - 1:
            emitted_frames += transitions[i]["frames"]

        scene_plans.append({
            "index": i,
            "scene_num": i + 1,
            "start_frame": boundary_frames[i],
            "start_sec": boundary_frames[i] / float(safe_fps),
            "orig_start_frame": orig_boundary_frames[i],
            "orig_start_sec": orig_boundary_frames[i] / float(safe_fps),
            "orig_timeline_f": orig_timeline_frames[i],
            "chapter_pause_frames": scene_pause_frames[i],
            "chapter_pause_sec": scene_pause_frames[i] / float(safe_fps),
            "timeline_f": timeline_frames[i],
            "head_f": head_f,
            "tail_f": tail_f,
            "body_f": body_f,
            "l_frames": l_frames,
            "template": _extract_scene_template(enriched_scenes[i]),
            "is_chapter_start": bool(enriched_scenes[i].get("is_chapter_start", False)),
            "chapter_title": str(enriched_scenes[i].get("_resolved_chapter_title") or ""),
        })

    if safe_outro_f > 0:
        emitted_frames += outro_xf_frames  # last scene -> outro xfade
        emitted_frames += (safe_outro_f - outro_xf_frames)  # outro body

    expected_doc_frames = boundary_frames[-1]
    expected_total_frames = safe_intro_f + expected_doc_frames + safe_outro_f
    drift_frames = emitted_frames - expected_total_frames
    effective_placement = "after_hook" if use_after_hook else "start"

    raw_pause_events: list[dict] = []
    for i in sorted(chapter_pause_scene_indices):
        al_meta = aligned_chapter_meta_by_boundary.get(i) or {}
        raw_pause_events.append({
            "scene_index": i,
            "scene_num": i + 1,
            "orig_start_frame": orig_boundary_frames[i],
            "orig_start_sec": orig_boundary_frames[i] / float(safe_fps),
            "raw_orig_start_sec": raw_orig_t_by_boundary.get(i, orig_boundary_frames[i] / float(safe_fps)),
            "raw_chapter_start_sec": al_meta.get("raw_chapter_start"),
            "spoken_orig_t": al_meta.get("spoken_start"),
            "spoken_aligned": bool(al_meta.get("spoken_aligned", False)),
            "pause_frames": scene_pause_frames[i],
            "pause_sec": scene_pause_frames[i] / float(safe_fps),
            "chapter_title": str(al_meta.get("title") or enriched_scenes[i].get("_resolved_chapter_title") or ""),
        })

    timeline_mapper = TimelineOffsetMapper(
        intro_sec=safe_intro_f / float(safe_fps),
        intro_placement=effective_placement,
        hook_end_orig_sec=hook_end_orig_sec,
        chapter_pause_events=raw_pause_events,
    )
    chapter_pause_events = list(timeline_mapper.chapter_events)
    total_pause_frames = sum(scene_pause_frames)

    return {
        "fps": safe_fps,
        "enriched_scenes": enriched_scenes,
        "orig_boundary_frames": orig_boundary_frames,
        "orig_timeline_frames": orig_timeline_frames,
        "orig_doc_frames": orig_boundary_frames[-1],
        "orig_doc_sec": orig_boundary_frames[-1] / float(safe_fps),
        "boundary_frames": boundary_frames,
        "timeline_frames": timeline_frames,
        "transitions": transitions,
        "scene_plans": scene_plans,
        "intro_placement": effective_placement,
        "hook_scene_index": hook_scene_index,
        "hook_end_frame": hook_end_global_frame,
        "hook_end_sec": hook_end_global_sec,
        "hook_end_orig_frame": hook_end_orig_frame,
        "hook_end_orig_sec": hook_end_orig_sec,
        "intro_xf_frames": intro_xf_frames,
        "intro_in_xf_frames": intro_in_xf_frames,
        "intro_out_xf_frames": intro_out_xf_frames,
        "intro_net_frames": safe_intro_f,
        "intro_net_sec": safe_intro_f / float(safe_fps),
        "outro_xf_frames": outro_xf_frames,
        "chapter_pause_sec": actual_pause_sec,
        "chapter_pause_frames": pause_frames,
        "chapter_pause_count": len(chapter_pause_events),
        "chapter_pause_total_frames": total_pause_frames,
        "chapter_pause_total_sec": total_pause_frames / float(safe_fps),
        "chapter_pause_events": chapter_pause_events,
        "chapter_align_events": chapter_align_events,
        "silence_snap_events": silence_snap_events,
        "timeline_mapper": timeline_mapper,
        "expected_doc_frames": expected_doc_frames,
        "expected_doc_sec": expected_doc_frames / float(safe_fps),
        "expected_total_frames": expected_total_frames,
        "expected_total_sec": expected_total_frames / float(safe_fps),
        "actual_planned_frames": emitted_frames,
        "actual_planned_sec": emitted_frames / float(safe_fps),
        "drift_frames": drift_frames,
        "drift_sec": drift_frames / float(safe_fps),
        "counts": counts,
    }


def discover_sfx_library_category_files(
    sfx_library_dir: Path,
    category_priority: tuple[str, ...],
) -> tuple[str, list[Path]]:
    """
    Searches ONLY real local audio files inside `sfx_library_dir` following `category_priority`.
    Checks exact directory matches first, then deterministic alphabetical prefix/substring matches
    (e.g., `whoosh` matches `whoosh_reveal`, `page_turn` matches `page_turn`).
    Never synthesizes audio; returns ("", []) when no real files exist.
    """
    if not sfx_library_dir or not sfx_library_dir.is_dir():
        return ("", [])

    def _list_audio_files(folder: Path) -> list[Path]:
        if not folder.is_dir():
            return []
        found: list[Path] = []
        try:
            for item in sorted(folder.iterdir(), key=lambda p: p.name.lower()):
                if (
                    item.is_file()
                    and item.suffix.lower() in REAL_SFX_AUDIO_EXTS
                    and item.stat().st_size > 0
                ):
                    found.append(item)
        except OSError:
            return []
        return found

    try:
        all_subdirs = sorted(
            [p for p in sfx_library_dir.iterdir() if p.is_dir()],
            key=lambda p: p.name.lower(),
        )
    except OSError:
        return ("", [])

    for kw in category_priority:
        kw_low = kw.strip().lower()
        if not kw_low:
            continue
        # 1) Exact match first
        exact_dir = sfx_library_dir / kw
        files = _list_audio_files(exact_dir)
        if files:
            return (exact_dir.name, files)
        # 2) Prefix or substring match (e.g. "whoosh" -> "whoosh_reveal")
        for sub in all_subdirs:
            sub_low = sub.name.lower()
            if sub_low == kw_low or sub_low.startswith(kw_low) or kw_low in sub_low:
                files = _list_audio_files(sub)
                if files:
                    return (sub.name, files)

    return ("", [])


def plan_transition_audio_bridges(
    transitions: list[dict],
    sfx_library_dir: Path,
    existing_sfx_times: list[float] | None = None,
    ffprobe_bin: str | None = None,
    collision_window_sec: float = TRANSITION_SFX_COLLISION_WINDOW_SEC,
) -> list[dict]:
    """
    Plans tactile local SFX bridges from `sfx-library/` for chapter-start transitions
    (`reason == "chapter_start"` or legacy `transition == "fadeblack"`, -18 dB) and
    editorial `smoothleft` (-21 dB) transitions centered at `transition_mid` (+introSec added by muxer).

    - Uses ONLY real existing local audio files from `sfx_library_dir` (zero synthesis).
    - Skips silently if no matching local file exists.
    - Collision guard: skips any transition within +/-`collision_window_sec` (default 1.5s)
      of an existing scene SFX (or a previously placed bridge).
    """
    if not transitions or not sfx_library_dir or not sfx_library_dir.is_dir():
        return []

    occupied_times: list[float] = []
    for t in (existing_sfx_times or []):
        try:
            f = float(t)
            if math.isfinite(f):
                occupied_times.append(f)
        except (TypeError, ValueError):
            continue

    # Cache category lookups & probed durations to avoid redundant disk/ffprobe scans
    cat_cache: dict[str, tuple[str, list[Path]]] = {}
    probe_cache: dict[Path, tuple[bool, float]] = {}

    def _get_category_files(bridge_kind: str) -> tuple[str, list[Path]]:
        if bridge_kind not in cat_cache:
            prio = CHAPTER_BRIDGE_CATEGORIES if bridge_kind == "chapter" else EDITORIAL_BRIDGE_CATEGORIES
            cat_cache[bridge_kind] = discover_sfx_library_category_files(sfx_library_dir, prio)
        return cat_cache[bridge_kind]

    def _validate_and_probe(audio_file: Path) -> tuple[bool, float]:
        if audio_file in probe_cache:
            return probe_cache[audio_file]
        if not ffprobe_bin:
            probe_cache[audio_file] = (True, 1.5)
            return probe_cache[audio_file]
        if not probe_has_audio_stream(ffprobe_bin, audio_file):
            probe_cache[audio_file] = (False, 0.0)
            return probe_cache[audio_file]
        try:
            dur = probe_media_duration(ffprobe_bin, audio_file)
            probe_cache[audio_file] = (True, dur)
        except Exception:
            probe_cache[audio_file] = (False, 0.0)
        return probe_cache[audio_file]

    bridges: list[dict] = []
    pick_counters = {"chapter": 0, "editorial": 0}
    win = max(0.0, float(collision_window_sec))

    for tr in transitions:
        t_type = str(tr.get("transition") or "")
        tr_reason = str(tr.get("reason") or "")
        is_chapter_bridge = (tr_reason == "chapter_start") or (t_type == "fadeblack")
        is_editorial_bridge = (not is_chapter_bridge) and (t_type == "smoothleft")
        if not is_chapter_bridge and not is_editorial_bridge:
            continue
        if int(tr.get("frames") or 0) <= 0:
            continue

        mid_sec = max(0.0, float(tr.get("mid_sec", tr.get("start_sec", 0.0))))
        if any(abs(existing_t - mid_sec) <= win for existing_t in occupied_times):
            continue

        bridge_kind = "chapter" if is_chapter_bridge else "editorial"
        cat_name, candidate_files = _get_category_files(bridge_kind)
        if not candidate_files:
            continue

        chosen_path: Path | None = None
        probed_dur = 1.5
        start_offset = pick_counters[bridge_kind] % len(candidate_files)
        for shift in range(len(candidate_files)):
            cand = candidate_files[(start_offset + shift) % len(candidate_files)]
            ok, dur = _validate_and_probe(cand)
            if ok:
                chosen_path = cand
                probed_dur = dur
                break

        if chosen_path is None:
            continue

        pick_counters[bridge_kind] += 1
        occupied_times.append(mid_sec)

        if is_chapter_bridge:
            eff_db = CHAPTER_BRIDGE_DB
            max_dur = 2.2
            fade_in = 0.06
            fade_out = 0.45
        else:
            eff_db = EDITORIAL_BRIDGE_DB
            max_dur = 1.4
            fade_in = 0.04
            fade_out = 0.30

        bridges.append({
            "sceneIndex": int(tr.get("index", 0)),
            "categoryId": cat_name,
            "path": chosen_path,
            "startSec": round(mid_sec, 4),
            "durationSec": max_dur,
            "probedDurationSec": probed_dur,
            "fadeInSec": fade_in,
            "fadeOutSec": fade_out,
            "effectiveDb": eff_db,
            "isTransitionBridge": True,
            "transitionType": t_type,
            "transitionReason": tr_reason or ("chapter_start" if is_chapter_bridge else "editorial_panel"),
            "bridgeRole": bridge_kind,
            "reasonTr": f"Gecis ses koprusu ({'bolum/' + t_type if is_chapter_bridge else t_type} -> {cat_name})",
        })

    return bridges


def _normalize_chapter_times(chapter_times_sec: list[float] | list[dict] | None) -> list[float]:
    """Extracts sorted non-negative chapter start timestamps from float list or chapterTitles dicts."""
    if not chapter_times_sec:
        return []
    out: list[float] = []
    for item in chapter_times_sec:
        raw_val = item.get("startSec", item.get("start_sec")) if isinstance(item, dict) else item
        try:
            f = float(raw_val)
            if math.isfinite(f) and f >= 0.0:
                out.append(f)
        except (TypeError, ValueError):
            continue
    out.sort()
    return out


def _find_clean_cta_slot(
    target_t: float,
    dur: float,
    min_t: float,
    max_t: float,
    chapter_times: list[float],
    avoid_sec: float,
    placed_intervals: list[tuple[float, float]],
    min_gap_sec: float = 2.0,
) -> tuple[float, bool] | None:
    """
    Finds the closest narration timestamp inside `[min_t, max_t]` that stays at least
    `avoid_sec` away from every chapter boundary (`±avoid_sec`) and maintains at least
    `min_gap_sec` clearance from every already-placed CTA interval.
    """
    if max_t < min_t:
        return None

    clamped_target = max(min_t, min(max_t, float(target_t)))
    safe_avoid = max(0.0, float(avoid_sec))
    safe_gap = max(2.0, float(min_gap_sec))

    def _overlaps_placed(cand: float) -> bool:
        c_end = cand + dur
        for p_start, p_end in placed_intervals:
            if cand < (p_end + safe_gap) and c_end > (p_start - safe_gap):
                return True
        return False

    def _is_clear_of_chapters(cand: float) -> bool:
        if safe_avoid <= 0.0 or not chapter_times:
            return True
        return all(abs(cand - ch_t) >= safe_avoid for ch_t in chapter_times)

    if (not _overlaps_placed(clamped_target)) and _is_clear_of_chapters(clamped_target):
        return (round(clamped_target, 3), False)

    max_span = max(max_t - clamped_target, clamped_target - min_t)
    steps = int(math.ceil(max_span * 2.0)) + 1
    for step_idx in range(1, steps + 1):
        delta = step_idx * 0.5
        for cand in (clamped_target + delta, clamped_target - delta):
            if cand < min_t - 1e-6 or cand > max_t + 1e-6:
                continue
            c = max(min_t, min(max_t, cand))
            if (not _overlaps_placed(c)) and _is_clear_of_chapters(c):
                return (round(c, 3), True)

    # Dense-chapters fallback: pick valid timestamp maximizing distance to nearest chapter
    best_cand: float | None = None
    best_dist = -1.0
    sample_count = max(1, int(math.ceil((max_t - min_t) * 2.0)))
    for i in range(sample_count + 1):
        c = min(max_t, min_t + i * 0.5)
        if _overlaps_placed(c):
            continue
        dist = min((abs(c - ch_t) for ch_t in chapter_times), default=9999.0)
        if dist > best_dist:
            best_dist = dist
            best_cand = c
    if best_cand is None:
        return None
    return (round(best_cand, 3), abs(best_cand - clamped_target) > 0.05)


YOUTUBE_CTA_V523_VARIANTS: tuple[str, ...] = (
    "subscribe_bell",
    "like_support",
    "comment_question",
    "triple_engage",
    "archive_series",
    "minimal_badge",
    "subscribe_like_pair",
    "like_comment_pair",
    "hype_subscribe_bar",
    "share_save_card",
)

YOUTUBE_CTA_ANCHORS: tuple[str, ...] = (
    "top_left",
    "top_center",
    "top_right",
    "middle_left",
    "center",
    "middle_right",
    "bottom_left",
    "bottom_center",
    "bottom_right",
    "custom",
)


YOUTUBE_CTA_ANCHOR_ALIASES: dict[str, str] = {
    "top_left": "top_left",
    "topleft": "top_left",
    "sol_ust": "top_left",
    "ust_sol": "top_left",
    "top_center": "top_center",
    "topcenter": "top_center",
    "orta_ust": "top_center",
    "ust_orta": "top_center",
    "top_right": "top_right",
    "topright": "top_right",
    "sag_ust": "top_right",
    "ust_sag": "top_right",
    "middle_left": "middle_left",
    "middleleft": "middle_left",
    "center_left": "middle_left",
    "sol_orta": "middle_left",
    "orta_sol": "middle_left",
    "center": "center",
    "middle": "center",
    "middle_center": "center",
    "middlecenter": "center",
    "tam_orta": "center",
    "merkez": "center",
    "orta": "center",
    "middle_right": "middle_right",
    "middleright": "middle_right",
    "center_right": "middle_right",
    "sag_orta": "middle_right",
    "orta_sag": "middle_right",
    "bottom_left": "bottom_left",
    "bottomleft": "bottom_left",
    "sol_alt": "bottom_left",
    "alt_sol": "bottom_left",
    "bottom_center": "bottom_center",
    "bottomcenter": "bottom_center",
    "orta_alt": "bottom_center",
    "alt_orta": "bottom_center",
    "bottom_right": "bottom_right",
    "bottomright": "bottom_right",
    "sag_alt": "bottom_right",
    "alt_sag": "bottom_right",
    "custom": "custom",
    "ozel": "custom",
    "custom_xy": "custom",
    "xy": "custom",
    "coords": "custom",
}


def normalize_youtube_cta_anchor(raw: object) -> str:
    """Normalizes English/Turkish/hyphenated/underscore CTA anchor names to canonical snake_case."""
    if not isinstance(raw, str):
        return ""
    s = raw.strip().lower()
    for src, dst in (("ı", "i"), ("İ", "i"), ("ğ", "g"), ("ü", "u"), ("ş", "s"), ("ö", "o"), ("ç", "c")):
        s = s.replace(src, dst)
    s = "_".join(s.replace("-", " ").split())
    s = "".join(ch for ch in s if ch.isalnum() or ch == "_")
    return YOUTUBE_CTA_ANCHOR_ALIASES.get(s, "")


def resolve_youtube_cta_overlay_coords(
    anchor: str,
    custom_x_pct: float | None = None,
    custom_y_pct: float | None = None,
    frame_w: int = 1920,
    frame_h: int = 1080,
    box_w: int = 540,
    box_h: int = 120,
    margin: int = 48,
) -> tuple[int, int]:
    """
    v5.2.6-posfix: Resolves exact broadcast-safe (x, y) top-left pixel coordinates on 1920x1080
    matching Live Studio's 4% horizontal / 5% top / 8% bottom margins for the 9 standard regions
    plus `'custom'` (clamped 0..100% into `>= 48px` 4-edge safe-box), guaranteeing every card
    stays strictly inside safe margins and never clips off-screen.
    """
    eff_w = max(320, int(frame_w))
    eff_h = max(180, int(frame_h))
    eff_box_w = max(80, min(eff_w - 96, int(box_w)))
    eff_box_h = max(40, min(eff_h - 96, int(box_h)))
    safe_margin = max(48, int(margin))

    min_x = safe_margin
    max_x = max(min_x, eff_w - eff_box_w - safe_margin)
    min_y = safe_margin
    max_y = max(min_y, eff_h - eff_box_h - safe_margin)

    preset_x_margin = max(safe_margin, int(round(eff_w * 0.04)))
    preset_top_margin = max(safe_margin, int(round(eff_h * 0.05)))
    preset_bottom_margin = max(safe_margin, int(round(eff_h * 0.08)))

    left_x = max(min_x, min(max_x, preset_x_margin))
    right_x = max(min_x, min(max_x, eff_w - eff_box_w - preset_x_margin))
    top_y = max(min_y, min(max_y, preset_top_margin))
    bottom_y = max(min_y, min(max_y, eff_h - eff_box_h - preset_bottom_margin))
    center_x = (eff_w - eff_box_w) // 2
    center_y = (eff_h - eff_box_h) // 2

    norm_anchor = normalize_youtube_cta_anchor(anchor) or "bottom_right"
    if norm_anchor == "custom":
        try:
            x_pct = float(custom_x_pct) if custom_x_pct is not None else 80.0
        except (TypeError, ValueError):
            x_pct = 80.0
        try:
            y_pct = float(custom_y_pct) if custom_y_pct is not None else 84.0
        except (TypeError, ValueError):
            y_pct = 84.0
        x_pct = max(0.0, min(100.0, x_pct))
        y_pct = max(0.0, min(100.0, y_pct))
        raw_x = int(round((eff_w * (x_pct / 100.0)) - (eff_box_w / 2.0)))
        raw_y = int(round((eff_h * (y_pct / 100.0)) - (eff_box_h / 2.0)))
        return (max(min_x, min(max_x, raw_x)), max(min_y, min(max_y, raw_y)))

    grid_map: dict[str, tuple[int, int]] = {
        "top_left": (left_x, top_y),
        "top_center": (center_x, top_y),
        "top_right": (right_x, top_y),
        "middle_left": (left_x, center_y),
        "center": (center_x, center_y),
        "middle_right": (right_x, center_y),
        "bottom_left": (left_x, bottom_y),
        "bottom_center": (center_x, bottom_y),
        "bottom_right": (right_x, bottom_y),
    }
    x_val, y_val = grid_map.get(norm_anchor, (right_x, bottom_y))
    return (max(min_x, min(max_x, x_val)), max(min_y, min(max_y, y_val)))


def plan_youtube_cta_overlays(
    narration_dur_sec: float,
    intro_sec: float = 0.0,
    chapter_times_sec: list[float] | list[dict] | None = None,
    enabled: bool = True,
    chapter_avoid_sec: float = CTA_CHAPTER_AVOID_SEC,
    durations: dict[str, float] | None = None,
    intro_placement: str = "start",
    hook_end_sec: float = 0.0,
    timeline_mapper: TimelineOffsetMapper | None = None,
    cta_placements: list[dict] | None = None,
) -> list[dict]:
    """
    v4.6.3 Duration-scaled YouTube RGBA engagement overlay scheduler (reuses the 3 cached
    RGBA variants `early_like`, `mid_subscribe`, `closing_farewell` -> 0 extra Playwright cost):
      - `nar_dur < 720s` (< 12 min): up to 3 layers (`early_like`, `mid_subscribe`, `closing_farewell`).
      - `720s <= nar_dur < 1680s` (12–28 min): 4 layers:
          1. `early_like` (~8%, clamped [40s, 105s], bottom_right)
          2. `mid_subscribe` (~36%, bottom_right)
          3. `early_like` (~68%, bottom_right)
          4. `closing_farewell` (final window, bottom_center)
      - `nar_dur >= 1680s` (28+ min): 5 layers:
          1. `early_like` (~7%, bottom_right)
          2. `mid_subscribe` (~28%, bottom_right)
          3. `early_like` (~52%, bottom_right)
          4. `mid_subscribe` (~76%, bottom_right)
          5. `closing_farewell` (final window, bottom_center)

    All middle slots stay `±8s` clear of chapter boundaries and at least `25s` apart from one
    another with zero overlap and zero duration overflow (`[0, narration_dur]`).
    """
    if not enabled:
        return []
    try:
        nar_dur = float(narration_dur_sec)
        safe_intro = max(0.0, float(intro_sec))
    except (TypeError, ValueError):
        return []

    def _map_global(t_nar: float) -> float:
        if timeline_mapper is not None:
            return timeline_mapper.map_narration(t_nar)
        return map_narration_time_to_global(t_nar, safe_intro, intro_placement, hook_end_sec)

    # v5.2.3: When explicit user placements exist in timeline.json (`youtubeCtaPlacements`),
    # schedule those exact diversified cards at exact narration timestamps and safe coordinates.
    if isinstance(cta_placements, list) and len(cta_placements) > 0:
        custom_plans: list[dict] = []
        for idx, raw_p in enumerate(cta_placements):
            if not isinstance(raw_p, dict):
                continue
            raw_variant = str(raw_p.get("variantId") or raw_p.get("variant") or "subscribe_bell").strip().lower()
            variant = raw_variant if raw_variant in YOUTUBE_CTA_V523_VARIANTS else "subscribe_bell"
            try:
                start_sec = max(0.0, float(raw_p.get("startSec", 0.0)))
            except (TypeError, ValueError):
                start_sec = 0.0
            try:
                dur_sec = max(3.0, min(15.0, float(raw_p.get("durationSec", 6.0))))
            except (TypeError, ValueError):
                dur_sec = 6.0
            if math.isfinite(nar_dur) and nar_dur > 0.0:
                if start_sec >= nar_dur - 0.2:
                    continue
                dur_sec = min(dur_sec, max(0.5, nar_dur - start_sec))

            raw_anchor_val = (
                raw_p.get("anchor")
                or raw_p.get("position")
                or raw_p.get("placement")
                or raw_p.get("pos")
                or raw_p.get("region")
                or raw_p.get("align")
            )
            norm_anchor = normalize_youtube_cta_anchor(raw_anchor_val)
            custom_x_pct = next(
                (
                    raw_p.get(k)
                    for k in ("customXPercent", "customX", "xPct", "xPercent", "custom_x_percent", "custom_x", "x_pct")
                    if raw_p.get(k) is not None and raw_p.get(k) != ""
                ),
                None,
            )
            custom_y_pct = next(
                (
                    raw_p.get(k)
                    for k in ("customYPercent", "customY", "yPct", "yPercent", "custom_y_percent", "custom_y", "y_pct")
                    if raw_p.get(k) is not None and raw_p.get(k) != ""
                ),
                None,
            )
            if not norm_anchor:
                norm_anchor = "custom" if (custom_x_pct is not None or custom_y_pct is not None) else "bottom_right"
            anchor = norm_anchor if norm_anchor in YOUTUBE_CTA_ANCHORS else "bottom_right"
            try:
                scale = max(0.6, min(1.5, float(raw_p.get("scale", 1.0))))
            except (TypeError, ValueError):
                scale = 1.0
            ov_x, ov_y = resolve_youtube_cta_overlay_coords(
                anchor=anchor,
                custom_x_pct=float(custom_x_pct) if custom_x_pct is not None else None,
                custom_y_pct=float(custom_y_pct) if custom_y_pct is not None else None,
                frame_w=1920,
                frame_h=1080,
                box_w=int(round(540 * scale)),
                box_h=int(round(120 * scale)),
                margin=48,
            )
            g_start = _map_global(start_sec)
            entry_id = str(raw_p.get("id") or f"custom_{variant}_{idx}").strip() or f"custom_{variant}_{idx}"
            custom_plans.append({
                "variant": variant,
                "durationSec": round(dur_sec, 3),
                "narrationStartSec": round(start_sec, 3),
                "narrationEndSec": round(start_sec + dur_sec, 3),
                "globalStartSec": round(g_start, 3),
                "globalEndSec": round(g_start + dur_sec, 3),
                "shiftedFromChapter": False,
                "position": anchor,
                "anchor": anchor,
                "overlayX": ov_x,
                "overlayY": ov_y,
                "scale": round(scale, 2),
                "playClickSfx": raw_p.get("playClickSfx") is not False,
                "customTitle": str(raw_p.get("customTitle") or "").strip(),
                "customSubtitle": str(raw_p.get("customSubtitle") or "").strip(),
                "isCustomPlacement": True,
                "placementId": entry_id,
                **({"customXPercent": max(0.0, min(100.0, float(custom_x_pct)))} if anchor == "custom" and custom_x_pct is not None else {}),
                **({"customYPercent": max(0.0, min(100.0, float(custom_y_pct)))} if anchor == "custom" and custom_y_pct is not None else {}),
            })
        custom_plans.sort(key=lambda item: float(item["narrationStartSec"]))
        for slot_idx, item in enumerate(custom_plans):
            item["slotIndex"] = slot_idx
            item["instanceId"] = f"{item['variant']}_{slot_idx}_{item['placementId']}"
        return custom_plans

    if not math.isfinite(nar_dur) or nar_dur < 45.0:
        return []

    dur_map = dict(CTA_VARIANT_DURATIONS)
    if isinstance(durations, dict):
        for k, v in durations.items():
            try:
                fv = float(v)
                if math.isfinite(fv) and fv > 0.5:
                    dur_map[str(k)] = fv
            except (TypeError, ValueError):
                continue

    chapters = _normalize_chapter_times(chapter_times_sec)
    plans: list[dict] = []
    placed_intervals: list[tuple[float, float]] = []

    # Reserve closing_farewell window first so earlier CTAs never collide with it
    closing_dur = dur_map["closing_farewell"]
    closing_start = max(0.0, nar_dur - (closing_dur + CTA_CLOSING_TAIL_MARGIN_SEC))
    closing_end = closing_start + closing_dur
    if closing_end <= nar_dur - 0.1:
        placed_intervals.append((closing_start, closing_end))
        g_closing_start = _map_global(closing_start)
        plans.append({
            "variant": "closing_farewell",
            "durationSec": round(closing_dur, 3),
            "narrationStartSec": round(closing_start, 3),
            "narrationEndSec": round(closing_end, 3),
            "globalStartSec": round(g_closing_start, 3),
            "globalEndSec": round(g_closing_start + closing_dur, 3),
            "shiftedFromChapter": False,
            "position": "bottom_center",
        })

    def _place_middle_slot(
        variant: str,
        target_t: float,
        min_t: float,
        max_t: float,
        position: str = "bottom_right",
        min_gap_sec: float = 25.0,
    ) -> float:
        dur = dur_map[variant]
        eff_max = min(max_t, nar_dur - dur - 15.0)
        if closing_start > 0.0:
            eff_max = min(eff_max, closing_start - dur - min_gap_sec)
        slot = _find_clean_cta_slot(
            target_t=target_t,
            dur=dur,
            min_t=min_t,
            max_t=eff_max,
            chapter_times=chapters,
            avoid_sec=chapter_avoid_sec,
            placed_intervals=placed_intervals,
            min_gap_sec=min_gap_sec,
        )
        if slot is None:
            return 0.0
        st, shifted = slot
        en = round(st + dur, 3)
        if en > nar_dur:
            return 0.0
        placed_intervals.append((st, en))
        g_start = _map_global(st)
        plans.append({
            "variant": variant,
            "durationSec": round(dur, 3),
            "narrationStartSec": st,
            "narrationEndSec": en,
            "globalStartSec": round(g_start, 3),
            "globalEndSec": round(g_start + dur, 3),
            "shiftedFromChapter": shifted,
            "position": position,
        })
        return en

    if nar_dur >= 1680.0:
        # 28+ min -> 5 layers: ~7% early_like, ~28% mid_subscribe, ~52% early_like, ~76% mid_subscribe, closing_farewell
        end_1 = _place_middle_slot(
            variant="early_like",
            target_t=max(40.0, min(210.0, nar_dur * 0.07)),
            min_t=30.0,
            max_t=nar_dur * 0.16,
            position="bottom_right",
            min_gap_sec=25.0,
        )
        end_2 = _place_middle_slot(
            variant="mid_subscribe",
            target_t=nar_dur * 0.28,
            min_t=max(nar_dur * 0.18, end_1 + 25.0 if end_1 > 0 else 80.0),
            max_t=nar_dur * 0.40,
            position="bottom_right",
            min_gap_sec=25.0,
        )
        end_3 = _place_middle_slot(
            variant="early_like",
            target_t=nar_dur * 0.52,
            min_t=max(nar_dur * 0.42, end_2 + 25.0 if end_2 > 0 else 160.0),
            max_t=nar_dur * 0.64,
            position="bottom_right",
            min_gap_sec=25.0,
        )
        _place_middle_slot(
            variant="mid_subscribe",
            target_t=nar_dur * 0.76,
            min_t=max(nar_dur * 0.66, end_3 + 25.0 if end_3 > 0 else 240.0),
            max_t=nar_dur * 0.88,
            position="bottom_right",
            min_gap_sec=25.0,
        )
    elif nar_dur >= 720.0:
        # 12–28 min -> 4 layers: ~8% [40s,105s] early_like, ~36% mid_subscribe, ~68% early_like, closing_farewell
        end_1 = _place_middle_slot(
            variant="early_like",
            target_t=max(40.0, min(105.0, nar_dur * 0.08)),
            min_t=30.0,
            max_t=min(135.0, nar_dur * 0.22),
            position="bottom_right",
            min_gap_sec=25.0,
        )
        end_2 = _place_middle_slot(
            variant="mid_subscribe",
            target_t=nar_dur * 0.36,
            min_t=max(nar_dur * 0.24, end_1 + 25.0 if end_1 > 0 else 75.0),
            max_t=nar_dur * 0.50,
            position="bottom_right",
            min_gap_sec=25.0,
        )
        _place_middle_slot(
            variant="early_like",
            target_t=nar_dur * 0.68,
            min_t=max(nar_dur * 0.54, end_2 + 25.0 if end_2 > 0 else 150.0),
            max_t=nar_dur * 0.84,
            position="bottom_right",
            min_gap_sec=25.0,
        )
    else:
        # < 12 min -> existing 1–3 layer schedule
        early_end_ref = 0.0
        if nar_dur >= 180.0:
            early_end_ref = _place_middle_slot(
                variant="early_like",
                target_t=max(45.0, min(110.0, nar_dur * 0.09)),
                min_t=30.0,
                max_t=145.0,
                position="bottom_right",
                min_gap_sec=25.0 if nar_dur >= 300.0 else 2.0,
            )
        if nar_dur >= 300.0:
            _place_middle_slot(
                variant="mid_subscribe",
                target_t=nar_dur * 0.50,
                min_t=max(nar_dur * 0.32, early_end_ref + 25.0 if early_end_ref > 0 else 60.0),
                max_t=nar_dur * 0.72,
                position="bottom_right",
                min_gap_sec=25.0,
            )

    plans.sort(key=lambda item: float(item["narrationStartSec"]))
    for slot_idx, item in enumerate(plans):
        item["slotIndex"] = slot_idx
        item["instanceId"] = f"{item['variant']}_{slot_idx}"
    return plans


def plan_youtube_cta_sfx_events(
    cta_plans: list[dict],
    sfx_library_dir: Path,
    existing_sfx_times: list[float] | None = None,
    ffprobe_bin: str | None = None,
    collision_window_sec: float = CTA_SFX_COLLISION_WINDOW_SEC,
) -> tuple[list[dict], bool]:
    """
    Synchronizes ONLY real existing local audio files from `sfx-library/` to planned CTA
    animation keyframes (zero synthesis; skips silently when library has no matching files):
      - `whoosh` / `transition` at CTA entry (-21 dB)
      - `click` / `ui` / `pop` at button press (-17 dB)
      - `bell` / `chime` at bell ring (-18 dB)

    Respects the ±1.5s collision window against all external/existing SFX events.
    Returns `(cta_sfx_events, found_any_local_files)`.
    """
    if not cta_plans or not sfx_library_dir or not sfx_library_dir.is_dir():
        return ([], False)

    role_lookup = {
        "whoosh": discover_sfx_library_category_files(sfx_library_dir, CTA_SFX_WHOOSH_CATEGORIES),
        "click": discover_sfx_library_category_files(sfx_library_dir, CTA_SFX_CLICK_CATEGORIES),
        "bell": discover_sfx_library_category_files(sfx_library_dir, CTA_SFX_BELL_CATEGORIES),
    }

    has_any_candidate = any(bool(files) for _, files in role_lookup.values())
    if not has_any_candidate:
        return ([], False)

    probe_cache: dict[Path, tuple[bool, float]] = {}

    def _validate_and_probe(audio_file: Path) -> tuple[bool, float]:
        if audio_file in probe_cache:
            return probe_cache[audio_file]
        if not ffprobe_bin:
            probe_cache[audio_file] = (True, 1.0)
            return probe_cache[audio_file]
        if not probe_has_audio_stream(ffprobe_bin, audio_file):
            probe_cache[audio_file] = (False, 0.0)
            return probe_cache[audio_file]
        try:
            dur = probe_media_duration(ffprobe_bin, audio_file)
            probe_cache[audio_file] = (True, dur)
        except Exception:
            probe_cache[audio_file] = (False, 0.0)
        return probe_cache[audio_file]

    valid_role_files: dict[str, tuple[str, list[tuple[Path, float]]]] = {}
    for role, (cat_name, files) in role_lookup.items():
        ok_list: list[tuple[Path, float]] = []
        for f in files:
            ok, dur = _validate_and_probe(f)
            if ok:
                ok_list.append((f, dur))
        if ok_list:
            valid_role_files[role] = (cat_name, ok_list)

    if not valid_role_files:
        return ([], False)

    external_occupied: list[float] = []
    for t in (existing_sfx_times or []):
        try:
            ft = float(t)
            if math.isfinite(ft):
                external_occupied.append(ft)
        except (TypeError, ValueError):
            continue

    variant_keyframes: dict[str, list[tuple[str, float, float, float, float, float]]] = {
        # (role, offset_sec, db, max_dur, fade_in, fade_out) — synced to v4.1-B live cursor clicks
        "early_like": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.9, 0.03, 0.25),
            ("click",  1.35, CTA_SFX_CLICK_DB,  0.6, 0.02, 0.15),
        ],
        "mid_subscribe": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.9, 0.03, 0.25),
            ("click",  1.55, CTA_SFX_CLICK_DB,  0.6, 0.02, 0.15),
            ("bell",   3.20, CTA_SFX_BELL_DB,   1.2, 0.02, 0.35),
        ],
        "closing_farewell": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.9, 0.03, 0.25),
            ("bell",   5.20, CTA_SFX_BELL_DB,   1.2, 0.02, 0.35),
        ],
        # v5.2.3 diversified 6-variant custom CTA cards
        "subscribe_bell": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.8, 0.03, 0.22),
            ("click",  1.15, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
            ("bell",   2.20, CTA_SFX_BELL_DB,   1.0, 0.02, 0.30),
        ],
        "like_support": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.8, 0.03, 0.22),
            ("click",  1.10, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
        ],
        "comment_question": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.8, 0.03, 0.22),
            ("click",  1.05, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
        ],
        "triple_engage": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.8, 0.03, 0.22),
            ("click",  1.15, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
            ("bell",   2.40, CTA_SFX_BELL_DB,   1.0, 0.02, 0.30),
        ],
        "archive_series": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.8, 0.03, 0.22),
            ("click",  1.20, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
        ],
        "minimal_badge": [
            ("click",  0.80, CTA_SFX_CLICK_DB,  0.45, 0.02, 0.12),
        ],
        # v5.2.5 4 new red-white animated CTA templates
        "subscribe_like_pair": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.8, 0.03, 0.22),
            ("click",  1.25, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
            ("click",  2.55, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
        ],
        "like_comment_pair": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.8, 0.03, 0.22),
            ("click",  1.20, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
            ("click",  2.50, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
        ],
        "hype_subscribe_bar": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.8, 0.03, 0.22),
            ("click",  1.15, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
            ("click",  2.35, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
            ("click",  3.55, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
        ],
        "share_save_card": [
            ("whoosh", 0.05, CTA_SFX_WHOOSH_DB, 0.8, 0.03, 0.22),
            ("click",  1.25, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
            ("click",  2.55, CTA_SFX_CLICK_DB,  0.5, 0.02, 0.14),
        ],
    }

    win = max(0.0, float(collision_window_sec))
    pick_counters = {"whoosh": 0, "click": 0, "bell": 0}
    cta_sfx_events: list[dict] = []

    for plan_idx, plan in enumerate(cta_plans):
        if plan.get("playClickSfx") is False:
            continue
        variant = str(plan.get("variant") or "")
        base_t = max(0.0, float(plan.get("narrationStartSec", 0.0)))
        cues = variant_keyframes.get(variant, [])
        card_placed_times: list[float] = []

        for role, offset_sec, eff_db, max_dur, fade_in, fade_out in cues:
            if role not in valid_role_files:
                continue
            cue_t = round(base_t + offset_sec, 4)
            if any(abs(ext_t - cue_t) <= win for ext_t in external_occupied):
                continue
            if any(abs(local_t - cue_t) < 0.35 for local_t in card_placed_times):
                continue

            cat_name, file_entries = valid_role_files[role]
            chosen_path, probed_dur = file_entries[pick_counters[role] % len(file_entries)]
            pick_counters[role] += 1
            card_placed_times.append(cue_t)

            cta_sfx_events.append({
                "sceneIndex": -(plan_idx + 1),
                "categoryId": cat_name,
                "path": chosen_path,
                "startSec": cue_t,
                "durationSec": max_dur,
                "probedDurationSec": probed_dur,
                "fadeInSec": fade_in,
                "fadeOutSec": fade_out,
                "effectiveDb": eff_db,
                "isCtaSfx": True,
                "ctaVariant": variant,
                "ctaRole": role,
                "reasonTr": f"CTA {variant} {role} ({cat_name})",
            })

        external_occupied.extend(card_placed_times)

    return (cta_sfx_events, True)


def fmt_time(seconds: float) -> str:
    s = max(0, int(round(seconds)))
    m, sec = divmod(s, 60)
    h, m = divmod(m, 60)
    if h > 0:
        return f"{h:02d}:{m:02d}:{sec:02d}"
    return f"{m:02d}:{sec:02d}"


def check_ffmpeg() -> tuple[str, str]:
    ffmpeg_bin = shutil.which("ffmpeg")
    ffprobe_bin = shutil.which("ffprobe")
    if not ffmpeg_bin:
        print("HATA: Sisteminizde FFmpeg bulunamadi.", flush=True)
        print("Kurulum: Windows icin 'winget install Gyan.FFmpeg', macOS icin 'brew install ffmpeg'.", flush=True)
        sys.exit(1)
    if not ffprobe_bin:
        print("HATA: Sisteminizde FFprobe bulunamadi (FFmpeg ile birlikte gelir).", flush=True)
        sys.exit(1)
    return ffmpeg_bin, ffprobe_bin


def ensure_ffmpeg_nostdin(cmd: list[str]) -> list[str]:
    """Ensures every ffmpeg CLI command carries `-nostdin` to prevent TTY/pipe stalls."""
    out = list(cmd)
    if not out:
        return out
    exe_stem = Path(str(out[0]).replace("\\", "/")).stem.lower()
    if exe_stem == "ffmpeg" or exe_stem.startswith("ffmpeg"):
        if "-nostdin" not in out:
            out[1:1] = ["-nostdin"]
    return out


HW_H264_CODECS = ("h264_qsv", "h264_nvenc", "h264_amf", "h264_videotoolbox")

CPU_LIBX264_ARGS: list[str] = [
    "-c:v", "libx264",
    "-crf", "18",
    "-preset", "veryfast",
    "-profile:v", "high",
    "-level", "4.1",
    "-pix_fmt", "yuv420p",
]

_HW_ENCODER_VALUE_FLAGS = {
    "-c:v",
    "-vcodec",
    "-preset",
    "-global_quality",
    "-look_ahead",
    "-rc",
    "-cq",
    "-b:v",
    "-maxrate",
    "-bufsize",
    "-quality",
    "-qp_i",
    "-qp_p",
    "-q:v",
    "-profile:v",
    "-level",
    "-pix_fmt",
}


def swap_ffmpeg_cmd_to_cpu_libx264(cmd: list[str]) -> tuple[list[str], str | None]:
    """
    Replaces any hardware H.264 encoder section (`-c:v h264_qsv|h264_nvenc|h264_amf|h264_videotoolbox`)
    in an FFmpeg command with broadcast CPU `libx264` (`yuv420p`) while preserving input options
    (such as `-f rawvideo -pix_fmt bgr24 -i pipe:0`). Returns `(new_cmd, failed_hw_codec)`.
    """
    hw_idx = -1
    hw_codec: str | None = None
    for idx in range(len(cmd) - 1):
        if cmd[idx] in ("-c:v", "-vcodec") and str(cmd[idx + 1]).strip().lower() in HW_H264_CODECS:
            hw_idx = idx
            hw_codec = str(cmd[idx + 1]).strip().lower()
            break
    if hw_idx < 0 or hw_codec is None:
        return (list(cmd), None)

    out: list[str] = list(cmd[:hw_idx])
    out.extend(CPU_LIBX264_ARGS)
    i = hw_idx + 2
    while i < len(cmd):
        tok = cmd[i]
        if tok in _HW_ENCODER_VALUE_FLAGS and i + 1 < len(cmd):
            i += 2
            continue
        out.append(tok)
        i += 1

    # Ensure filter graphs don't force nv12 when falling back to CPU libx264
    for j in range(len(out) - 1):
        if out[j] in ("-vf", "-filter_complex") and isinstance(out[j + 1], str):
            out[j + 1] = out[j + 1].replace("format=nv12", "format=yuv420p")

    return (out, hw_codec)


def run_cmd(
    cmd: list[str],
    label: str,
    cwd: Path | None = None,
    timeout_sec: float | None = None,
    allow_gpu_fallback: bool = True,
) -> None:
    safe_cmd = ensure_ffmpeg_nostdin(cmd)
    effective_timeout = DEFAULT_RUN_CMD_TIMEOUT_SEC if timeout_sec is None else timeout_sec
    with tempfile.TemporaryFile(mode="w+b") as err_file:
        try:
            proc = subprocess.run(
                safe_cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=err_file,
                cwd=str(cwd) if cwd else None,
                timeout=effective_timeout,
                **get_subprocess_priority_kwargs(),
            )
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError(
                f"ZAMAN ASIMI ({label}): Komut {effective_timeout} sn icinde tamamlanamadi."
            ) from exc
        if proc.returncode != 0:
            err_file.seek(0)
            err_text = err_file.read().decode("utf-8", errors="replace")
            tail = "\n".join(err_text.strip().splitlines()[-25:])
            if allow_gpu_fallback:
                fallback_cmd, failed_hw = swap_ffmpeg_cmd_to_cpu_libx264(safe_cmd)
                if failed_hw is not None:
                    print(
                        f"[UYARI] Donanim kodlayici ({failed_hw}) calisma aninda basarisiz ({label}); "
                        f"guvenli CPU (libx264) ile otomatik yeniden deneniyor...",
                        flush=True,
                    )
                    run_cmd(
                        fallback_cmd,
                        f"{label} [CPU libx264 fallback]",
                        cwd=cwd,
                        timeout_sec=timeout_sec,
                        allow_gpu_fallback=False,
                    )
                    return
            raise RuntimeError(f"HATA ({label}): FFmpeg cikis kodu {proc.returncode}\n{tail}")


def probe_media_duration(ffprobe_bin: str, media_path: Path) -> float:
    """Reads exact media duration in seconds using ffprobe."""
    cmd = [
        ffprobe_bin,
        "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(media_path),
    ]
    try:
        proc = subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=DEFAULT_FFPROBE_TIMEOUT_SEC,
            **get_subprocess_priority_kwargs(),
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"ZAMAN ASIMI: Video suresi okunamadi: {media_path}") from exc
    if proc.returncode == 0:
        raw = proc.stdout.strip()
        try:
            val = float(raw)
            if math.isfinite(val) and val > 0.0:
                return val
        except ValueError:
            pass

    # Fallback: read video stream duration directly
    cmd_stream = [
        ffprobe_bin,
        "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(media_path),
    ]
    try:
        proc2 = subprocess.run(
            cmd_stream,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=DEFAULT_FFPROBE_TIMEOUT_SEC,
            **get_subprocess_priority_kwargs(),
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"ZAMAN ASIMI: Video suresi okunamadi: {media_path}") from exc
    if proc2.returncode == 0:
        raw2 = proc2.stdout.strip()
        try:
            val2 = float(raw2)
            if math.isfinite(val2) and val2 > 0.0:
                return val2
        except ValueError:
            pass

    raise RuntimeError(f"HATA: Video suresi okunamadi: {media_path}")


def detect_best_h264_encoder(
    preferred_mode: str = "auto",
    ffmpeg_bin: str = "ffmpeg",
) -> dict:
    """
    v5.0.8 Hardware H.264 Encoder Auto-Detection with Real 0.1s Live Probe Shield.
    `preferred_mode`: `"auto"` | `"cpu"` | `"qsv"` | `"nvenc"` | `"amf"`.
    Tests each candidate hardware encoder (`h264_nvenc`, `h264_qsv` ICQ/VBR with `format=nv12`,
    `h264_amf`) via an actual 0.1s FFmpeg lavfi encode (`color=c=black:s=1280x720:d=0.1` -> `-f null -`).
    Only selects a hardware encoder if the live probe exits with `returncode == 0`; otherwise
    falls back cleanly to CPU `libx264`.
    """
    mode = str(preferred_mode or "auto").strip().lower()
    if mode not in ("auto", "cpu", "qsv", "nvenc", "amf"):
        mode = "auto"

    cpu_result = {
        "codec": "libx264",
        "mode": "cpu",
        "label": "CPU (libx264)",
        "profile_note": "CRF 18 veryfast",
        "enc_args": list(CPU_LIBX264_ARGS),
        "is_gpu": False,
        "pix_fmt": "yuv420p",
    }
    if mode == "cpu":
        return cpu_result

    all_candidates: list[dict] = [
        {
            "codec": "h264_nvenc",
            "mode": "nvenc",
            "label": "NVIDIA NVENC (h264_nvenc)",
            "profile_note": "p4 VBR CQ 19",
            "enc_args": [
                "-c:v", "h264_nvenc",
                "-preset", "p4",
                "-rc", "vbr",
                "-cq", "19",
                "-b:v", "0",
                "-pix_fmt", "yuv420p",
            ],
            "probe_vf": "format=yuv420p",
            "pix_fmt": "yuv420p",
        },
        {
            "codec": "h264_qsv",
            "mode": "qsv",
            "label": "Intel Quick Sync (h264_qsv)",
            "profile_note": "medium ICQ 20",
            "enc_args": [
                "-c:v", "h264_qsv",
                "-preset", "medium",
                "-global_quality", "20",
                "-look_ahead", "0",
                "-pix_fmt", "nv12",
            ],
            "probe_vf": "format=nv12",
            "pix_fmt": "nv12",
        },
        {
            "codec": "h264_qsv",
            "mode": "qsv",
            "label": "Intel Quick Sync (h264_qsv)",
            "profile_note": "medium VBR 9M/14M",
            "enc_args": [
                "-c:v", "h264_qsv",
                "-preset", "medium",
                "-b:v", "9M",
                "-maxrate", "14M",
                "-bufsize", "18M",
                "-look_ahead", "0",
                "-pix_fmt", "nv12",
            ],
            "probe_vf": "format=nv12",
            "pix_fmt": "nv12",
        },
        {
            "codec": "h264_amf",
            "mode": "amf",
            "label": "AMD AMF (h264_amf)",
            "profile_note": "balanced CQP 19/21",
            "enc_args": [
                "-c:v", "h264_amf",
                "-quality", "balanced",
                "-rc", "cqp",
                "-qp_i", "19",
                "-qp_p", "21",
                "-pix_fmt", "yuv420p",
            ],
            "probe_vf": "format=yuv420p",
            "pix_fmt": "yuv420p",
        },
    ]

    if mode == "auto":
        candidates = all_candidates
    else:
        candidates = [c for c in all_candidates if c["mode"] == mode]

    for cand in candidates:
        probe_cmd = [
            ffmpeg_bin,
            "-nostdin",
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-f", "lavfi",
            "-i", "color=c=black:s=1280x720:d=0.1",
            "-vf", cand["probe_vf"],
            "-frames:v", "3",
            *cand["enc_args"],
            "-f", "null",
            "-",
        ]
        try:
            res = subprocess.run(
                probe_cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=12,
                **get_subprocess_priority_kwargs(),
            )
            if res.returncode == 0:
                return {
                    "codec": cand["codec"],
                    "mode": cand["mode"],
                    "label": cand["label"],
                    "profile_note": cand["profile_note"],
                    "enc_args": list(cand["enc_args"]),
                    "is_gpu": True,
                    "pix_fmt": cand["pix_fmt"],
                }
        except Exception:
            continue

    return cpu_result


def detect_video_encoder(
    ffmpeg_bin: str,
    force_cpu: bool = False,
    preferred_mode: str = "auto",
) -> tuple[str, list[str], bool]:
    """
    Backward-compatible wrapper around `detect_best_h264_encoder`.
    Returns `(display_name, ffmpeg_encoder_args, is_gpu)`.
    """
    eff_mode = "cpu" if force_cpu else str(preferred_mode or "auto")
    info = detect_best_h264_encoder(preferred_mode=eff_mode, ffmpeg_bin=ffmpeg_bin)
    display_name = f"{info['label']} [{info['profile_note']}]"
    return (display_name, list(info["enc_args"]), bool(info["is_gpu"]))


def hex_to_ass_color(hex_color: str, opacity_pct: float = 100.0) -> str:
    """Converts #RRGGBB + opacity (0..100%) into ASS &HAABBGGRR format."""
    cleaned = str(hex_color or "#FFFFFF").strip().lstrip("#")
    if len(cleaned) == 3:
        cleaned = "".join(c * 2 for c in cleaned)
    if len(cleaned) != 6:
        cleaned = "FFFFFF"
    try:
        r = int(cleaned[0:2], 16)
        g = int(cleaned[2:4], 16)
        b = int(cleaned[4:6], 16)
    except ValueError:
        r, g, b = 255, 255, 255
    op = max(0.0, min(100.0, float(opacity_pct)))
    alpha = int(round((1.0 - op / 100.0) * 255))
    return f"&H{alpha:02X}{b:02X}{g:02X}{r:02X}"


def _srt_ts_to_ass(h: str, m: str, s: str, ms: str, offset_sec: float = 0.0) -> str:
    offset_cs = int(round(max(0.0, float(offset_sec)) * 100.0))
    total_cs = (int(h) * 3600 + int(m) * 60 + int(s)) * 100 + int(round(int(ms) / 10.0)) + offset_cs
    ah = total_cs // 360000
    rem = total_cs % 360000
    am = rem // 6000
    rem = rem % 6000
    asec = rem // 100
    acs = rem % 100
    return f"{ah}:{am:02d}:{asec:02d}.{acs:02d}"


def _srt_ts_to_sec(h: str, m: str, s: str, ms: str) -> float:
    return int(h) * 3600.0 + int(m) * 60.0 + int(s) + int(ms) / 1000.0


def _format_ass_cs(total_cs: int, hour_digits: int = 1) -> str:
    clamped = max(0, int(total_cs))
    ah = clamped // 360000
    rem = clamped % 360000
    am = rem // 6000
    rem = rem % 6000
    asec = rem // 100
    acs = rem % 100
    h_str = str(ah).zfill(max(1, hour_digits))
    return f"{h_str}:{am:02d}:{asec:02d}.{acs:02d}"


def _format_srt_ms(total_ms: int, sep: str = ",") -> str:
    clamped = max(0, int(total_ms))
    sh = clamped // 3_600_000
    rem = clamped % 3_600_000
    sm = rem // 60_000
    rem = rem % 60_000
    ssec = rem // 1_000
    sms = rem % 1_000
    return f"{sh:02d}:{sm:02d}:{ssec:02d}{sep}{sms:03d}"


ASS_SHIFTED_MARKER = "; Belgesel-Timeline-Shifted: 1"
ASS_SYNC_OFFSET_MARKER = "; Belgesel-Subtitle-Sync-Offset:"
DEFAULT_SUBTITLE_SYNC_OFFSET_SEC = 0.22
MIN_SUBTITLE_SYNC_OFFSET_SEC = -0.60
MAX_SUBTITLE_SYNC_OFFSET_SEC = 0.60


def clamp_subtitle_sync_offset_sec(raw_val: object) -> float:
    """
    v5.0.3: Safely parses and clamps `subtitleSyncOffsetSec` to [-0.60, +0.60] seconds.
    Defaults to +0.22s (balances Deepgram early trigger + ~23ms MP3 delay + ear perception).
    """
    if raw_val is None or isinstance(raw_val, bool):
        return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC
    if isinstance(raw_val, str) and not raw_val.strip():
        return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC
    try:
        val = float(raw_val)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC
    if not math.isfinite(val):
        return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC
    clamped = round(max(MIN_SUBTITLE_SYNC_OFFSET_SEC, min(MAX_SUBTITLE_SYNC_OFFSET_SEC, val)), 2)
    return 0.0 if clamped == 0.0 else clamped


def resolve_subtitle_sync_offset_sec(data: dict | None) -> float:
    """Reads `subtitleSyncOffsetSec` from timeline.json with +0.22s default and [-0.60, +0.60] clamp."""
    if not isinstance(data, dict):
        return DEFAULT_SUBTITLE_SYNC_OFFSET_SEC
    return clamp_subtitle_sync_offset_sec(
        data.get("subtitleSyncOffsetSec", DEFAULT_SUBTITLE_SYNC_OFFSET_SEC)
    )


def shift_ass_timestamps(
    ass_content: str,
    offset_sec: float = 0.0,
    shift_after_sec: float | None = None,
    timeline_mapper: TimelineOffsetMapper | None = None,
    mode: str = "narration",
) -> str:
    """
    Shifts Dialogue Start/End timestamps in an ASS document with integer centisecond
    precision (0.00s drift). Preserves hour zero-padding and enforces single-source-of-truth
    idempotency (never double-shifts an already-shifted ASS file).
    When `timeline_mapper` is supplied (v4.2-C / v4.9.6):
      - `mode="narration"` (kinetic subtitles): shifts by intro + every chapter pause <= start.
        If a narration cue (e.g. Layer-0 `KineticCapsule`) straddles a snapped insertion boundary
        `ev_t`, cleanly splits it around the pause (or shifts tiny <0.12s leading slivers past `ev_t`)
        so capsules and word pills stay locked within ±0.01s of the voiceover!
      - `mode="chapter_card"` (`chapters.ass`): starts each chapter card at the EXACT beginning
        of its breathing window (or end when spoken-aligned).
    When `timeline_mapper` is None, falls back to legacy `(offset_sec, shift_after_sec)`.
    """
    if not ass_content:
        return ass_content
    # v4.9.6 Single-Source-of-Truth guard: prevent accidental double-offsetting
    if ASS_SHIFTED_MARKER in ass_content:
        return ass_content

    if timeline_mapper is None:
        offset_cs = int(round(float(offset_sec) * 100.0))
        if offset_cs == 0:
            return ass_content
        thresh_cs = int(round(float(shift_after_sec) * 100.0)) if shift_after_sec is not None else None
    else:
        if timeline_mapper.total_added_sec <= 1e-6:
            return ass_content
        offset_cs = 0
        thresh_cs = None

    dlg_line_re = re.compile(
        r"^(Dialogue:\s*[^,]+,\s*)(\d+):(\d{2}):(\d{2})\.(\d{2})(\s*,\s*)(\d+):(\d{2}):(\d{2})\.(\d{2})(,.*)$"
    )

    out_lines: list[str] = []
    for raw_line in ass_content.splitlines(keepends=True):
        eol = ""
        if raw_line.endswith("\r\n"):
            eol = "\r\n"
            line = raw_line[:-2]
        elif raw_line.endswith("\n"):
            eol = "\n"
            line = raw_line[:-1]
        else:
            line = raw_line

        m = dlg_line_re.match(line)
        if not m:
            out_lines.append(raw_line)
            continue

        s_h_raw = m.group(2)
        e_h_raw = m.group(7)
        raw_s_cs = (int(s_h_raw) * 3600 + int(m.group(3)) * 60 + int(m.group(4))) * 100 + int(m.group(5))
        raw_e_cs = (int(e_h_raw) * 3600 + int(m.group(8)) * 60 + int(m.group(9))) * 100 + int(m.group(10))
        prefix = m.group(1)
        sep = m.group(6)
        tail = m.group(11)

        if timeline_mapper is not None:
            raw_s_sec = raw_s_cs / 100.0
            raw_e_sec = raw_e_cs / 100.0
            if mode == "chapter_card":
                matched_ch_ev = timeline_mapper._find_matching_chapter_event(raw_s_sec)
                g_s, own_pause = timeline_mapper.map_chapter_card(raw_s_sec)
                orig_dur = max(0.1, raw_e_sec - raw_s_sec)
                if matched_ch_ev is not None and matched_ch_ev.get("spoken_aligned"):
                    g_e = g_s + orig_dur
                    next_ch = timeline_mapper.next_chapter_global_start(g_s)
                    if next_ch is not None and g_e > next_ch - 0.1:
                        g_e = max(g_s + 0.5, next_ch - 0.1)
                elif own_pause > 0.0:
                    target_dur = max(orig_dur, own_pause + min(orig_dur, 2.0))
                    g_e = g_s + target_dur
                    next_ch = timeline_mapper.next_chapter_global_start(g_s)
                    if next_ch is not None and g_e > next_ch - 0.1:
                        g_e = max(g_s + 0.5, next_ch - 0.1)
                else:
                    _, g_e_clamped = timeline_mapper.map_narration_interval(raw_s_sec, raw_e_sec)
                    g_e = max(g_s + 0.1, g_e_clamped)
                s_cs = int(round(g_s * 100.0))
                e_cs = int(round(g_e * 100.0))
                out_lines.append(
                    f"{prefix}{_format_ass_cs(s_cs, hour_digits=len(s_h_raw))}"
                    f"{sep}{_format_ass_cs(e_cs, hour_digits=len(e_h_raw))}{tail}{eol}"
                )
            else:
                # v4.9.6: Handle narration cues cleanly even if a cue (e.g. KineticCapsule)
                # straddles a snapped insertion event `ev["orig_t"]`.
                crossing_ev = None
                for ev in timeline_mapper.events:
                    ev_t = float(ev["orig_t"])
                    if ev_t > 1e-6 and (raw_s_sec + 1e-4) < ev_t < (raw_e_sec - 1e-4):
                        crossing_ev = ev
                        break

                if crossing_ev is not None:
                    ev_t = float(crossing_ev["orig_t"])
                    pre_dur = ev_t - raw_s_sec
                    post_dur = raw_e_sec - ev_t
                    if pre_dur < 0.12:
                        # Tiny leading sliver before pause -> place full event cleanly right after pause
                        g_s_post = timeline_mapper.map_narration(ev_t)
                        g_e_post = g_s_post + max(0.05, raw_e_sec - raw_s_sec)
                        out_lines.append(
                            f"{prefix}{_format_ass_cs(int(round(g_s_post * 100.0)), hour_digits=len(s_h_raw))}"
                            f"{sep}{_format_ass_cs(int(round(g_e_post * 100.0)), hour_digits=len(e_h_raw))}{tail}{eol}"
                        )
                    elif post_dur >= 0.12:
                        # Split across insertion boundary so both halves stay locked to narrator audio
                        g_s1, g_e1 = timeline_mapper.map_narration_interval(raw_s_sec, ev_t)
                        g_s2, g_e2 = timeline_mapper.map_narration_interval(ev_t, raw_e_sec)
                        out_lines.append(
                            f"{prefix}{_format_ass_cs(int(round(g_s1 * 100.0)), hour_digits=len(s_h_raw))}"
                            f"{sep}{_format_ass_cs(int(round(g_e1 * 100.0)), hour_digits=len(e_h_raw))}{tail}{eol}"
                        )
                        out_lines.append(
                            f"{prefix}{_format_ass_cs(int(round(g_s2 * 100.0)), hour_digits=len(s_h_raw))}"
                            f"{sep}{_format_ass_cs(int(round(g_e2 * 100.0)), hour_digits=len(e_h_raw))}{tail}{eol}"
                        )
                    else:
                        g_s, g_e = timeline_mapper.map_narration_interval(raw_s_sec, raw_e_sec)
                        out_lines.append(
                            f"{prefix}{_format_ass_cs(int(round(g_s * 100.0)), hour_digits=len(s_h_raw))}"
                            f"{sep}{_format_ass_cs(int(round(g_e * 100.0)), hour_digits=len(e_h_raw))}{tail}{eol}"
                        )
                else:
                    g_s, g_e = timeline_mapper.map_narration_interval(raw_s_sec, raw_e_sec)
                    out_lines.append(
                        f"{prefix}{_format_ass_cs(int(round(g_s * 100.0)), hour_digits=len(s_h_raw))}"
                        f"{sep}{_format_ass_cs(int(round(g_e * 100.0)), hour_digits=len(e_h_raw))}{tail}{eol}"
                    )
        else:
            if thresh_cs is not None and raw_s_cs < thresh_cs:
                s_cs = raw_s_cs
                e_cs = min(raw_e_cs, thresh_cs) if raw_e_cs > thresh_cs else raw_e_cs
            else:
                s_cs = raw_s_cs + offset_cs
                e_cs = raw_e_cs + offset_cs
            out_lines.append(
                f"{prefix}{_format_ass_cs(s_cs, hour_digits=len(s_h_raw))}"
                f"{sep}{_format_ass_cs(e_cs, hour_digits=len(e_h_raw))}{tail}{eol}"
            )

    shifted_text = "".join(out_lines)
    # Stamp single-source-of-truth idempotency marker inside [Script Info] (or top)
    if "[Script Info]" in shifted_text:
        shifted_text = shifted_text.replace("[Script Info]\n", f"[Script Info]\n{ASS_SHIFTED_MARKER}\n", 1)
    else:
        shifted_text = f"{ASS_SHIFTED_MARKER}\n{shifted_text}"
    return shifted_text


def shift_srt_timestamps(
    srt_content: str,
    offset_sec: float = 0.0,
    shift_after_sec: float | None = None,
    timeline_mapper: TimelineOffsetMapper | None = None,
) -> str:
    """
    Shifts SRT cue timestamps (`HH:MM:SS,mmm --> HH:MM:SS,mmm`) with integer millisecond
    precision (0.000s drift). Supports unified v4.2-C `timeline_mapper` as well as legacy
    `(offset_sec, shift_after_sec)` for v4.2-A `after_hook` placement.
    """
    if timeline_mapper is None:
        offset_ms = int(round(float(offset_sec) * 1000.0))
        if offset_ms == 0:
            return srt_content
        thresh_ms = int(round(float(shift_after_sec) * 1000.0)) if shift_after_sec is not None else None
    else:
        if timeline_mapper.total_added_sec <= 1e-6:
            return srt_content
        offset_ms = 0
        thresh_ms = None

    ts_re = re.compile(
        r"(\d{1,2}):(\d{2}):(\d{2})([,.])(\d{3})(\s*-->\s*)(\d{1,2}):(\d{2}):(\d{2})([,.])(\d{3})"
    )

    def _repl(m: re.Match[str]) -> str:
        raw_s_ms = (int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3))) * 1000 + int(m.group(5))
        raw_e_ms = (int(m.group(7)) * 3600 + int(m.group(8)) * 60 + int(m.group(9))) * 1000 + int(m.group(11))
        if timeline_mapper is not None:
            g_s, g_e = timeline_mapper.map_narration_interval(raw_s_ms / 1000.0, raw_e_ms / 1000.0)
            s_ms = int(round(g_s * 1000.0))
            e_ms = int(round(g_e * 1000.0))
        else:
            if thresh_ms is not None and raw_s_ms < thresh_ms:
                s_ms = raw_s_ms
                e_ms = min(raw_e_ms, thresh_ms) if raw_e_ms > thresh_ms else raw_e_ms
            else:
                s_ms = raw_s_ms + offset_ms
                e_ms = raw_e_ms + offset_ms
        return f"{_format_srt_ms(s_ms, m.group(4))}{m.group(6)}{_format_srt_ms(e_ms, m.group(10))}"

    return ts_re.sub(_repl, srt_content)


def shift_ass_file(
    src_path: Path,
    dst_path: Path,
    offset_sec: float = 0.0,
    shift_after_sec: float | None = None,
    timeline_mapper: TimelineOffsetMapper | None = None,
    mode: str = "narration",
) -> None:
    content = src_path.read_text(encoding="utf-8-sig", errors="replace")
    shifted = shift_ass_timestamps(
        content,
        offset_sec,
        shift_after_sec=shift_after_sec,
        timeline_mapper=timeline_mapper,
        mode=mode,
    )
    dst_path.write_text(shifted, encoding="utf-8")


def apply_subtitle_sync_offset_to_ass(
    ass_content: str,
    sync_offset_sec: float = DEFAULT_SUBTITLE_SYNC_OFFSET_SEC,
    timeline_mapper: TimelineOffsetMapper | None = None,
    speech_cut_boundaries: list[float] | None = None,
    max_global_sec: float | None = None,
    mode: str = "narration",
) -> str:
    """
    v5.0.3: Applies ear-sync fine-tuning offset (`-0.60 .. +0.60` sec, default `+0.22s`)
    to an already-TimelineOffsetMapper-shifted narration ASS document (`kinetic_burn.ass`
    or `subtitles_burn.ass`), strictly clamped within each active speech window so subtitles
    never bleed across intro, chapter breathing pause, chapter cut, or outro boundaries.

    Guarantees:
      - `chapters.ass` (`mode="chapter_card"` or ChapterBox/ChapterClean styles) is NEVER modified.
      - Idempotent via `ASS_SYNC_OFFSET_MARKER` (zero double-offsetting).
      - Exact centisecond precision.
    """
    if not ass_content:
        return ass_content
    if mode == "chapter_card" or "Style: ChapterBox," in ass_content or "Style: ChapterClean," in ass_content:
        return ass_content
    if ASS_SYNC_OFFSET_MARKER in ass_content:
        return ass_content

    safe_offset = clamp_subtitle_sync_offset_sec(sync_offset_sec)
    offset_cs = int(round(safe_offset * 100.0))
    if offset_cs == 0:
        return ass_content

    # Build sorted forbidden non-speech spans (intro + chapter pauses) & zero-width chapter cuts
    barrier_spans: list[tuple[float, float]] = []
    if timeline_mapper is not None:
        for ev in timeline_mapper.events:
            try:
                gs = float(ev["global_start_sec"])
                ge = float(ev["global_end_sec"])
            except (KeyError, TypeError, ValueError):
                continue
            if math.isfinite(gs) and math.isfinite(ge) and ge >= gs:
                barrier_spans.append((gs, ge))
    if speech_cut_boundaries:
        for raw_cut in speech_cut_boundaries:
            try:
                cut = float(raw_cut)
            except (TypeError, ValueError):
                continue
            if math.isfinite(cut) and cut > 0.05:
                barrier_spans.append((cut, cut))
    barrier_spans.sort(key=lambda item: (round(item[0], 6), round(item[1], 6)))

    safe_max_global: float | None = None
    if max_global_sec is not None:
        try:
            mg = float(max_global_sec)
            if math.isfinite(mg) and mg > 0.0:
                safe_max_global = mg
        except (TypeError, ValueError):
            safe_max_global = None

    dlg_line_re = re.compile(
        r"^(Dialogue:\s*[^,]+,\s*)(\d+):(\d{2}):(\d{2})\.(\d{2})(\s*,\s*)(\d+):(\d{2}):(\d{2})\.(\d{2})(,.*)$"
    )

    out_lines: list[str] = []
    for raw_line in ass_content.splitlines(keepends=True):
        eol = ""
        if raw_line.endswith("\r\n"):
            eol = "\r\n"
            line = raw_line[:-2]
        elif raw_line.endswith("\n"):
            eol = "\n"
            line = raw_line[:-1]
        else:
            line = raw_line

        m = dlg_line_re.match(line)
        if not m:
            out_lines.append(raw_line)
            continue

        s_h_raw = m.group(2)
        e_h_raw = m.group(7)
        raw_s_cs = (int(s_h_raw) * 3600 + int(m.group(3)) * 60 + int(m.group(4))) * 100 + int(m.group(5))
        raw_e_cs = (int(e_h_raw) * 3600 + int(m.group(8)) * 60 + int(m.group(9))) * 100 + int(m.group(10))
        prefix = m.group(1)
        sep = m.group(6)
        tail = m.group(11)

        raw_s_sec = raw_s_cs / 100.0
        raw_e_sec = max(raw_s_sec + 0.01, raw_e_cs / 100.0)

        # Determine enclosing active speech window [win_start, win_end]
        win_start = 0.0
        win_end = safe_max_global
        for sp_s, sp_e in barrier_spans:
            if sp_e <= raw_s_sec + 1e-3:
                if sp_e > win_start:
                    win_start = sp_e
            elif sp_s > raw_s_sec + 1e-3:
                win_end = sp_s if win_end is None else min(win_end, sp_s)
                break
            else:
                # Cue begins directly on or inside a pause/cut edge: clamp start to pause end
                if sp_e > win_start:
                    win_start = sp_e

        orig_dur = max(0.01, raw_e_sec - raw_s_sec)
        min_dur = min(0.05, orig_dur)

        new_s = max(win_start, raw_s_sec + safe_offset)
        new_e = max(win_start, raw_e_sec + safe_offset)

        if win_end is not None:
            if win_end <= win_start + 1e-4:
                new_s = win_start
                new_e = max(win_start + 0.01, win_end)
            else:
                new_e = min(win_end, new_e)
                if new_e < win_start + min_dur:
                    new_e = min(win_end, win_start + min_dur)
                new_s = min(new_s, max(win_start, new_e - min_dur))
        else:
            if new_e < new_s + min_dur:
                new_e = new_s + min_dur

        win_start_cs = int(round(win_start * 100.0))
        s_cs = max(win_start_cs, int(round(new_s * 100.0)))
        e_cs = max(s_cs + 1, int(round(new_e * 100.0)))
        if win_end is not None:
            win_end_cs = int(round(win_end * 100.0))
            if win_end_cs > win_start_cs:
                e_cs = min(win_end_cs, e_cs)
                if s_cs >= e_cs:
                    s_cs = max(win_start_cs, e_cs - 1)

        out_lines.append(
            f"{prefix}{_format_ass_cs(s_cs, hour_digits=len(s_h_raw))}"
            f"{sep}{_format_ass_cs(e_cs, hour_digits=len(e_h_raw))}{tail}{eol}"
        )

    result_text = "".join(out_lines)
    marker_line = f"{ASS_SYNC_OFFSET_MARKER} {safe_offset:+.2f}"
    if "[Script Info]\n" in result_text:
        result_text = result_text.replace("[Script Info]\n", f"[Script Info]\n{marker_line}\n", 1)
    elif "[Script Info]\r\n" in result_text:
        result_text = result_text.replace("[Script Info]\r\n", f"[Script Info]\r\n{marker_line}\r\n", 1)
    else:
        result_text = f"{marker_line}\n{result_text}"
    return result_text


def apply_subtitle_sync_offset_to_ass_file(
    ass_path: Path,
    sync_offset_sec: float = DEFAULT_SUBTITLE_SYNC_OFFSET_SEC,
    timeline_mapper: TimelineOffsetMapper | None = None,
    speech_cut_boundaries: list[float] | None = None,
    max_global_sec: float | None = None,
    mode: str = "narration",
) -> list[tuple[float, float]]:
    """
    Applies `subtitleSyncOffsetSec` in-place to an on-disk burn ASS file (`kinetic_burn.ass`
    or `subtitles_burn.ass`) and returns refreshed active `(start_sec, end_sec)` intervals.
    """
    content = ass_path.read_text(encoding="utf-8-sig", errors="replace")
    updated = apply_subtitle_sync_offset_to_ass(
        content,
        sync_offset_sec=sync_offset_sec,
        timeline_mapper=timeline_mapper,
        speech_cut_boundaries=speech_cut_boundaries,
        max_global_sec=max_global_sec,
        mode=mode,
    )
    if updated != content:
        ass_path.write_text(updated, encoding="utf-8")
    return extract_ass_intervals(ass_path)


def _escape_srt_line_to_ass(raw_line: str) -> str:
    s = raw_line.replace("{", "(").replace("}", ")")
    s = re.sub(r"<\s*i\s*>", lambda _: "{\\i1}", s, flags=re.IGNORECASE)
    s = re.sub(r"<\s*/\s*i\s*>", lambda _: "{\\i0}", s, flags=re.IGNORECASE)
    s = re.sub(r"<\s*b\s*>", lambda _: "{\\b1}", s, flags=re.IGNORECASE)
    s = re.sub(r"<\s*/\s*b\s*>", lambda _: "{\\b0}", s, flags=re.IGNORECASE)
    s = re.sub(r"<[^>]+>", "", s)
    return s.strip()


def convert_srt_to_1080p_ass(
    srt_path: Path,
    ass_out_path: Path,
    style_cfg: dict | None,
    offset_sec: float = 0.0,
    shift_after_sec: float | None = None,
    timeline_mapper: TimelineOffsetMapper | None = None,
) -> list[tuple[float, float]]:
    """
    Converts a UTF-8 .SRT file into a true 1920x1080 ASS file (PlayResX=1920, PlayResY=1080)
    so libass renders exact documentary font sizes.
    Returns active (start_sec, end_sec) intervals for per-segment overlay skipping.
    """
    cfg = style_cfg if isinstance(style_cfg, dict) else {}
    font_name = str(cfg.get("fontName") or "Georgia").replace("'", "").replace(",", "")
    raw_pt = max(12.0, min(48.0, float(cfg.get("fontSize", 22))))
    font_px = max(24, min(80, int(round(raw_pt * 2.0))))
    bold = -1 if cfg.get("bold", False) else 0
    italic = -1 if cfg.get("italic", False) else 0
    primary = hex_to_ass_color(str(cfg.get("textColor") or "#FEF3C7"), 100.0)
    bg_mode = str(cfg.get("backgroundMode") or "box")
    bg_hex = str(cfg.get("backgroundColor") or "#000000")
    bg_opacity = float(cfg.get("backgroundOpacity", 72))
    outline_w = max(0, min(6, int(round(float(cfg.get("outlineWidth", 2))))))
    position = str(cfg.get("position") or "bottom")

    if position == "center":
        alignment = 5
        margin_v = 20
    elif position == "lower_mid":
        alignment = 2
        margin_v = 180
    else:
        alignment = 2
        margin_v = 56

    if bg_mode == "box":
        box_color = hex_to_ass_color(bg_hex, bg_opacity)
        border_style = 3
        outline_col = box_color
        back_col = box_color
        outline_val = 8
        shadow_val = 0
    elif bg_mode == "outline":
        border_style = 1
        outline_col = "&H00000000"
        back_col = "&H80000000"
        outline_val = max(2, int(round(outline_w * 1.5)))
        shadow_val = 2
    else:
        border_style = 1
        outline_col = "&H00000000"
        back_col = "&H90000000"
        outline_val = 0
        shadow_val = 2

    header = (
        "[Script Info]\n"
        "Title: Belgesel Studyosu v2 - Altyazilar (1080p)\n"
        "ScriptType: v4.00+\n"
        "PlayResX: 1920\n"
        "PlayResY: 1080\n"
        "WrapStyle: 0\n"
        "ScaledBorderAndShadow: yes\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, "
        "Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Default,{font_name},{font_px},{primary},{primary},{outline_col},{back_col},"
        f"{bold},{italic},0,0,100,100,0,0,{border_style},{outline_val},{shadow_val},"
        f"{alignment},140,140,{margin_v},1\n\n"
        "[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )

    content = srt_path.read_text(encoding="utf-8-sig", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    ts_re = re.compile(
        r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})"
    )

    events: list[str] = []
    intervals: list[tuple[float, float]] = []
    for block in re.split(r"\n\s*\n", content.strip()):
        lines = [ln for ln in block.split("\n") if ln.strip()]
        if not lines:
            continue
        ts_idx = -1
        match = None
        for idx_ln, ln in enumerate(lines[:3]):
            m = ts_re.search(ln)
            if m:
                ts_idx = idx_ln
                match = m
                break
        if match is None:
            continue
        raw_s_sec = _srt_ts_to_sec(match.group(1), match.group(2), match.group(3), match.group(4))
        raw_e_sec = _srt_ts_to_sec(match.group(5), match.group(6), match.group(7), match.group(8))
        if timeline_mapper is not None:
            s_sec, e_sec = timeline_mapper.map_narration_interval(raw_s_sec, raw_e_sec)
        else:
            safe_off = max(0.0, float(offset_sec))
            if shift_after_sec is not None and raw_s_sec < (float(shift_after_sec) - 1e-4):
                s_sec = raw_s_sec
                e_sec = min(raw_e_sec, float(shift_after_sec)) if raw_e_sec > float(shift_after_sec) else raw_e_sec
            else:
                s_sec = raw_s_sec + safe_off
                e_sec = raw_e_sec + safe_off
        start_ass = _format_ass_cs(int(round(s_sec * 100.0)), hour_digits=1)
        end_ass = _format_ass_cs(int(round(e_sec * 100.0)), hour_digits=1)
        text_lines = [_escape_srt_line_to_ass(ln) for ln in lines[ts_idx + 1 :]]
        text_lines = [ln for ln in text_lines if ln]
        if not text_lines:
            continue
        ass_text = "\\N".join(text_lines)
        events.append(f"Dialogue: 0,{start_ass},{end_ass},Default,,0,0,0,,{ass_text}")
        intervals.append((s_sec, e_sec))

    ass_out_path.write_text(header + "\n".join(events) + "\n", encoding="utf-8")
    return intervals


def extract_ass_intervals(ass_path: Path) -> list[tuple[float, float]]:
    """Extracts active (start_sec, end_sec) intervals from an ASS file's Dialogue lines."""
    content = ass_path.read_text(encoding="utf-8-sig", errors="replace")
    dlg_re = re.compile(
        r"^Dialogue:\s*[^,]+,\s*(\d+):(\d{2}):(\d{2})\.(\d{2}),\s*(\d+):(\d{2}):(\d{2})\.(\d{2}),",
        flags=re.MULTILINE,
    )
    intervals: list[tuple[float, float]] = []
    for m in dlg_re.finditer(content):
        s_sec = int(m.group(1)) * 3600.0 + int(m.group(2)) * 60.0 + int(m.group(3)) + int(m.group(4)) / 100.0
        e_sec = int(m.group(5)) * 3600.0 + int(m.group(6)) * 60.0 + int(m.group(7)) + int(m.group(8)) / 100.0
        intervals.append((s_sec, e_sec))
    if not intervals and "Dialogue:" in content:
        return [(0.0, 1e9)]
    return intervals


def has_overlap(intervals: list[tuple[float, float]], t0: float, t1: float, pad: float = 0.15) -> bool:
    for s, e in intervals:
        if e >= (t0 - pad) and s <= (t1 + pad):
            return True
    return False


def suppress_overlapping_kinetic_ass_events(
    ass_content: str,
    selective_intervals: list[tuple[float, float]],
    pad_sec: float = 0.15,
) -> tuple[str, int, int]:
    """
    Belgesel Stüdyosu v4.9.3 — Conflict-free Dual Subtitles (Selective .SRT + Kinetic .ASS).
    Drops any Kinetic ASS `Dialogue:` event whose [start, end] overlaps a Selective Subtitle
    window (with `pad_sec` guard margin) so scripture/inscription selective subtitles ALWAYS
    take priority with zero visual collision, while non-overlapping kinetic cues remain intact.
    Returns `(filtered_ass_text, kept_count, suppressed_count)`.
    """
    if not ass_content or not selective_intervals:
        dlg_count = len(re.findall(r"^Dialogue:", ass_content or "", flags=re.MULTILINE))
        return ass_content, dlg_count, 0

    dlg_ts_re = re.compile(
        r"^Dialogue:\s*[^,]+,\s*(\d+):(\d{2}):(\d{2})\.(\d{2}),\s*(\d+):(\d{2}):(\d{2})\.(\d{2}),"
    )
    out_lines: list[str] = []
    kept = 0
    suppressed = 0
    safe_pad = max(0.0, float(pad_sec))

    for line in ass_content.splitlines(keepends=True):
        m = dlg_ts_re.match(line)
        if not m:
            out_lines.append(line)
            continue
        k_start = (
            int(m.group(1)) * 3600.0
            + int(m.group(2)) * 60.0
            + int(m.group(3))
            + int(m.group(4)) / 100.0
        )
        k_end = (
            int(m.group(5)) * 3600.0
            + int(m.group(6)) * 60.0
            + int(m.group(7))
            + int(m.group(8)) / 100.0
        )
        collides = any(
            k_end > (sel_s - safe_pad) and k_start < (sel_e + safe_pad)
            for sel_s, sel_e in selective_intervals
        )
        if collides:
            suppressed += 1
        else:
            out_lines.append(line)
            kept += 1

    return "".join(out_lines), kept, suppressed


def filter_kinetic_ass_file_against_selective(
    kinetic_ass_path: Path,
    selective_intervals: list[tuple[float, float]],
    pad_sec: float = 0.15,
) -> tuple[int, int]:
    """Filters an on-disk shifted kinetic ASS file in-place against selective subtitle intervals."""
    content = kinetic_ass_path.read_text(encoding="utf-8-sig", errors="replace")
    filtered, kept, suppressed = suppress_overlapping_kinetic_ass_events(
        content, selective_intervals, pad_sec=pad_sec
    )
    if suppressed > 0:
        kinetic_ass_path.write_text(filtered, encoding="utf-8")
    return kept, suppressed


# Belgesel Stüdyosu v4.9.4 — 0-LLM Çift-Metin / Aynı-Alıntı Bastırma Kalkanı
TEXT_FOCUSED_MOTION_TEMPLATES: frozenset[str] = frozenset({
    "custom_html",
    "highlighter_doc",
    "quote_card",
    "split_compare",
    "versus_split",
    "versus_split_v5",
    "data_chart",
    "timeline_bar",
    "timeline_ribbon",
    "editorial_timeline_v5",
    "editorial_map_v5",
    "photo_callout_v5",
})

_SUBTITLE_OVERLAP_IGNORED_DATA_KEYS: frozenset[str] = frozenset({
    "imagepath", "backdrop", "backdropimage", "backgroundimage", "bgimage",
    "photo", "photopath", "src", "url", "href", "renderedpath", "customhtmlpath",
    "template", "theme", "themeid", "motionthemeid", "color", "bgcolor",
    "accentcolor", "textcolor", "lightingtone", "badgeposition", "atmosphere",
    "variant", "mode", "style", "type", "direction", "species", "id", "sceneid",
    "cameramotion", "zoomdirection", "position", "align", "alignment",
})

_SUBTITLE_OVERLAP_STOPWORDS: frozenset[str] = frozenset({
    "ve", "ile", "bir", "bu", "su", "da", "de", "ki", "mi", "mu",
    "icin", "gibi", "ama", "fakat", "ancak", "daha", "cok", "hem",
    "ise", "ya", "veya", "olan", "olarak", "kadar", "sonra", "once",
    "uzere", "gore", "the", "and", "for", "with", "from", "that",
    "this", "are", "was", "were",
})

_SUBTITLE_PATH_OR_COLOR_RE = re.compile(
    r"^(?:#[0-9a-f]{3,8}|rgba?\([^)]*\)|https?://\S+|(?:media|projects|assets)/\S+|\S+\.(?:png|jpe?g|webp|mp4|mov|webm|html|svg|mp3|wav|srt|ass))$",
    flags=re.IGNORECASE,
)


def _strip_html_to_visible_text(html_text: str) -> str:
    if not html_text or not isinstance(html_text, str):
        return ""
    s = re.sub(r"<!--[\s\S]*?-->", " ", html_text)
    s = re.sub(r"<style\b[^>]*>[\s\S]*?</style>", " ", s, flags=re.IGNORECASE)
    s = re.sub(r"<script\b[^>]*>[\s\S]*?</script>", " ", s, flags=re.IGNORECASE)
    s = re.sub(r"<[^>]+>", " ", s)
    s = (
        s.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&quot;", '"')
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
    )
    return re.sub(r"\s+", " ", s).strip()


def _strip_ass_tags_for_compare(text: str) -> str:
    if not text or not isinstance(text, str):
        return ""
    s = re.sub(r"\{[^}]*\}", " ", text)
    s = re.sub(r"\\[Nnh]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _normalize_tr_overlay_text(text: str) -> str:
    if not text or not isinstance(text, str):
        return ""
    s = _strip_ass_tags_for_compare(text)
    s = s.replace("\u0130", "i").replace("I", "i").lower()
    s = (
        s.replace("ı", "i")
        .replace("ğ", "g")
        .replace("ü", "u")
        .replace("ş", "s")
        .replace("ö", "o")
        .replace("ç", "c")
        .replace("â", "a")
        .replace("î", "i")
        .replace("û", "u")
    )
    s = re.sub(r"['’`´\"“”«»]", "", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _tokenize_meaningful_overlay_words(text: str) -> list[str]:
    norm = _normalize_tr_overlay_text(text)
    if not norm:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for tok in norm.split(" "):
        if len(tok) < 3:
            continue
        if tok in _SUBTITLE_OVERLAP_STOPWORDS:
            continue
        if tok.isdigit() and len(tok) < 3:
            continue
        if tok not in seen:
            seen.add(tok)
            out.append(tok)
    return out


def _tokens_share_turkish_root(a: str, b: str) -> bool:
    if a == b:
        return True
    min_len = min(len(a), len(b))
    if min_len < 5:
        return False
    if a.startswith(b) or b.startswith(a):
        return True
    prefix = 0
    for ca, cb in zip(a, b):
        if ca != cb:
            break
        prefix += 1
    return prefix >= 5 and prefix >= int((min_len * 0.72) + 0.9999)


def _has_meaningful_overlay_text_overlap(scene_text: str, subtitle_text: str) -> bool:
    scene_tokens = _tokenize_meaningful_overlay_words(scene_text)
    sub_tokens = _tokenize_meaningful_overlay_words(subtitle_text)
    if not scene_tokens or not sub_tokens:
        return False
    shared = 0
    shared_long = 0
    for sub_tok in sub_tokens:
        if any(_tokens_share_turkish_root(sub_tok, sc_tok) for sc_tok in scene_tokens):
            shared += 1
            if len(sub_tok) >= 4:
                shared_long += 1
    ratio = shared / float(len(sub_tokens))
    return ratio >= 0.35 or shared_long >= 3


def _extract_motion_spec_text(data: object) -> str:
    chunks: list[str] = []

    def _visit(val: object, key_hint: str = "", depth: int = 0) -> None:
        if depth > 6 or val is None:
            return
        if isinstance(val, str):
            trimmed = val.strip()
            if len(trimmed) < 2:
                return
            if key_hint and key_hint.lower() in _SUBTITLE_OVERLAP_IGNORED_DATA_KEYS:
                return
            if _SUBTITLE_PATH_OR_COLOR_RE.match(trimmed):
                return
            chunks.append(trimmed)
            return
        if isinstance(val, list):
            for item in val:
                _visit(item, key_hint, depth + 1)
            return
        if isinstance(val, dict):
            for k, v in val.items():
                ks = str(k)
                if ks.lower() in _SUBTITLE_OVERLAP_IGNORED_DATA_KEYS:
                    continue
                _visit(v, ks, depth + 1)

    _visit(data, "", 0)
    return " ".join(chunks).strip()


def _format_srt_sec(sec: float) -> str:
    total_ms = max(0, int(round(sec * 1000.0)))
    h = total_ms // 3_600_000
    m = (total_ms % 3_600_000) // 60_000
    s = (total_ms % 60_000) // 1000
    ms = total_ms % 1000
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def _build_motion_suppression_windows(
    timeline_scenes: list[dict] | None,
    project_dir: Path | str | None,
) -> list[dict]:
    if not timeline_scenes:
        return []
    proj_path = Path(project_dir) if project_dir else None
    windows: list[dict] = []

    for sc in timeline_scenes:
        if not isinstance(sc, dict):
            continue
        media_type = str(sc.get("mediaType") or "").strip().lower()
        if media_type != "motion_graphic":
            continue
        try:
            start_sec = float(sc.get("startSec", 0.0))
            if sc.get("endSec") is not None:
                end_sec = float(sc["endSec"])
            else:
                dur = float(sc.get("renderDurationSec") or sc.get("durationSec") or 0.0)
                end_sec = start_sec + dur
        except (TypeError, ValueError):
            continue
        if end_sec <= start_sec:
            continue

        motion_spec = sc.get("motionSpec") if isinstance(sc.get("motionSpec"), dict) else {}
        template = str(motion_spec.get("template") or "").strip().lower()

        text_parts: list[str] = []
        spec_text = _extract_motion_spec_text(motion_spec.get("data"))
        if spec_text:
            text_parts.append(spec_text)

        inline_html = motion_spec.get("inlineHtml")
        if isinstance(inline_html, str) and inline_html.strip():
            vis = _strip_html_to_visible_text(inline_html)
            if vis:
                text_parts.append(vis)

        custom_html_rel = str(motion_spec.get("customHtmlPath") or "").strip()
        if custom_html_rel and proj_path is not None:
            candidate_html = resolve_asset_path(custom_html_rel, proj_path)
            if candidate_html.exists() and candidate_html.is_file():
                try:
                    raw_html = candidate_html.read_text(encoding="utf-8", errors="replace")
                    vis = _strip_html_to_visible_text(raw_html)
                    if vis:
                        text_parts.append(vis)
                except OSError:
                    pass

        scene_text = " ".join(text_parts).strip()
        if template in TEXT_FOCUSED_MOTION_TEMPLATES:
            windows.append({
                "start": start_sec,
                "end": end_sec,
                "mode": "always",
                "template": template,
                "text": scene_text,
            })
        elif scene_text:
            windows.append({
                "start": start_sec,
                "end": end_sec,
                "mode": "text_overlap",
                "template": template or "motion_graphic",
                "text": scene_text,
            })

    return windows


def _cue_suppressed_by_motion_windows(
    windows: list[dict],
    cue_start: float,
    cue_end: float,
    plain_text: str,
    pad_sec: float = 0.05,
) -> bool:
    if not windows or cue_end <= cue_start:
        return False
    pad = max(0.0, float(pad_sec))
    cue_dur = max(0.01, cue_end - cue_start)
    midpoint = (cue_start + cue_end) * 0.5

    for win in windows:
        w_s = float(win["start"])
        w_e = float(win["end"])
        ov_s = max(cue_start, w_s - pad)
        ov_e = min(cue_end, w_e + pad)
        if ov_e <= ov_s:
            continue
        ov_dur = ov_e - ov_s
        mid_inside = (w_s - pad) <= midpoint <= (w_e + pad)
        if win["mode"] == "always":
            if (
                mid_inside
                or (ov_dur / cue_dur) >= 0.35
                or (plain_text and win["text"] and _has_meaningful_overlay_text_overlap(win["text"], plain_text))
            ):
                return True
        else:
            if plain_text and _has_meaningful_overlay_text_overlap(win["text"], plain_text):
                if mid_inside or ov_dur >= 0.25 or (ov_dur / cue_dur) >= 0.25:
                    return True
    return False


def suppress_subtitles_on_text_motion_scenes(
    srt_path: Path | str | None,
    ass_path: Path | str | None,
    timeline_scenes: list[dict] | None,
    project_dir: Path | str | None = None,
    *,
    pad_sec: float = 0.05,
) -> dict[str, int]:
    """
    Belgesel Stüdyosu v4.9.4 — 0-LLM Çift-Metin / Aynı-Alıntı Bastırma Kalkanı.

    Suppresses both Selective (.SRT) and Kinetic (.ASS) subtitle events during:
      1. High-text/reading-focused motion_graphic scenes (`custom_html`, `highlighter_doc`,
         `quote_card`, `split_compare`, `versus_split`, `versus_split_v5`, `data_chart`,
         `timeline_bar`, `timeline_ribbon`, `editorial_timeline_v5`, `editorial_map_v5`,
         `photo_callout_v5`) across [scene.startSec, scene.endSec].
      2. Lighter/visual motion_graphic scenes (`living_photo`, `parallax_stage`, `cinematic_scene`,
         `horizon_silhouette_v5`, `route_map`, `annotated_photo`, etc.) ONLY when embedded
         `motionSpec.data` / `customHtml` text meaningfully overlaps the subtitle text
         (>= 35% shared Turkish roots/words OR >= 3 shared long words).

    Non-motion scenes (`ai_image`, `stock_image`, `ai_video`, `stock_video`) are untouched.
    Chapter titles (`chapters.ass`) are NEVER passed here and remain unaffected.
    Modifies the provided `srt_path` and/or `ass_path` in-place (render pipeline passes temp copies)
    and returns stats dict:
      `{ "windows": int, "srt_kept": int, "srt_suppressed": int, "srt_trimmed": int, "ass_kept": int, "ass_suppressed": int }`.
    """
    windows = _build_motion_suppression_windows(timeline_scenes, project_dir)
    stats: dict[str, int] = {
        "windows": len(windows),
        "srt_kept": 0,
        "srt_suppressed": 0,
        "srt_trimmed": 0,
        "ass_kept": 0,
        "ass_suppressed": 0,
    }

    pad = max(0.0, float(pad_sec))

    # 1) Filter Selective .SRT
    if srt_path is not None:
        srt_p = Path(srt_path)
        if srt_p.exists() and srt_p.is_file():
            raw_srt = srt_p.read_text(encoding="utf-8-sig", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
            ts_re = re.compile(
                r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})"
            )
            kept_blocks: list[str] = []
            for block in re.split(r"\n\s*\n", raw_srt.strip()):
                lines = [ln for ln in block.split("\n") if ln.strip()]
                if not lines:
                    continue
                ts_idx = -1
                m = None
                for i_ln, ln in enumerate(lines[:3]):
                    found = ts_re.search(ln)
                    if found:
                        ts_idx = i_ln
                        m = found
                        break
                if m is None or ts_idx < 0:
                    continue
                c_start = _srt_ts_to_sec(m.group(1), m.group(2), m.group(3), m.group(4))
                c_end = _srt_ts_to_sec(m.group(5), m.group(6), m.group(7), m.group(8))
                text_lines = lines[ts_idx + 1 :]
                plain_text = " ".join(text_lines)

                if windows and _cue_suppressed_by_motion_windows(windows, c_start, c_end, plain_text, pad_sec=pad):
                    stats["srt_suppressed"] += 1
                    continue

                was_trimmed = False
                for win in windows:
                    if win["mode"] != "always":
                        continue
                    w_s = float(win["start"])
                    w_e = float(win["end"])
                    if c_end > (w_s - pad) and c_start < w_s:
                        c_end = max(c_start, w_s - pad)
                        was_trimmed = True
                    elif c_start < (w_e + pad) and c_end > w_e:
                        c_start = min(c_end, w_e + pad)
                        was_trimmed = True

                if (c_end - c_start) < 0.6:
                    stats["srt_suppressed"] += 1
                    continue
                if was_trimmed:
                    stats["srt_trimmed"] += 1

                cue_num = len(kept_blocks) + 1
                kept_blocks.append(
                    f"{cue_num}\n{_format_srt_sec(c_start)} --> {_format_srt_sec(c_end)}\n" + "\n".join(text_lines)
                )

            stats["srt_kept"] = len(kept_blocks)
            if stats["srt_suppressed"] > 0 or stats["srt_trimmed"] > 0:
                srt_out = ("\n\n".join(kept_blocks) + "\n") if kept_blocks else ""
                srt_p.write_text(srt_out, encoding="utf-8")

    # 2) Filter Kinetic .ASS
    if ass_path is not None:
        ass_p = Path(ass_path)
        if ass_p.exists() and ass_p.is_file():
            raw_ass = ass_p.read_text(encoding="utf-8-sig", errors="replace")
            dlg_re = re.compile(
                r"^Dialogue:\s*[^,]+,\s*(\d+):(\d{2}):(\d{2})\.(\d{2}),\s*(\d+):(\d{2}):(\d{2})\.(\d{2}),(?:[^,]*,){6}(.*)$"
            )
            out_lines: list[str] = []
            for line in raw_ass.splitlines(keepends=True):
                stripped_nl = line.rstrip("\r\n")
                m = dlg_re.match(stripped_nl)
                if not m:
                    out_lines.append(line)
                    continue
                a_start = (
                    int(m.group(1)) * 3600.0
                    + int(m.group(2)) * 60.0
                    + int(m.group(3))
                    + int(m.group(4)) / 100.0
                )
                a_end = (
                    int(m.group(5)) * 3600.0
                    + int(m.group(6)) * 60.0
                    + int(m.group(7))
                    + int(m.group(8)) / 100.0
                )
                plain_text = _strip_ass_tags_for_compare(m.group(9) or "")
                if windows and _cue_suppressed_by_motion_windows(windows, a_start, a_end, plain_text, pad_sec=pad):
                    stats["ass_suppressed"] += 1
                    continue
                stats["ass_kept"] += 1
                out_lines.append(line)

            if stats["ass_suppressed"] > 0:
                ass_p.write_text("".join(out_lines), encoding="utf-8")

    return stats


def resolve_asset_path(raw_path: str, base_dir: Path, extra_search_dirs: list[Path] | None = None) -> Path:
    p = Path(raw_path)
    if p.is_absolute():
        return p
    candidate = base_dir / p
    if candidate.exists():
        return candidate
    for d in (extra_search_dirs or []):
        alt = d / p
        if alt.exists():
            return alt
    return candidate


def is_motion_or_custom_html_scene(sc: dict | None) -> bool:
    """
    Belgesel Stüdyosu v4.9.6: True when a scene is a rendered motion_graphic or custom_html
    animation whose internal 1080p camera & safe-box framing MUST NEVER receive extra zoom,
    zoom_breathe, orbit_drift, or Ken Burns.
    """
    if not isinstance(sc, dict):
        return False
    mt = str(sc.get("mediaType") or sc.get("media_type") or "").strip().lower()
    if mt in ("motion_graphic", "custom_html"):
        return True
    ms = sc.get("motionSpec")
    if isinstance(ms, dict):
        tpl = str(ms.get("template") or "").strip().lower()
        if tpl == "custom_html" or bool(str(ms.get("customHtmlPath") or "").strip()):
            return True
    raw = sc.get("raw")
    if isinstance(raw, dict):
        raw_mt = str(raw.get("mediaType") or "").strip().lower()
        if raw_mt in ("motion_graphic", "custom_html"):
            return True
    return False


def resolve_camera_motion(sc: dict) -> str:
    if is_motion_or_custom_html_scene(sc):
        return "static_hold"
    raw = str(sc.get("cameraMotion") or "").strip().lower()
    if raw in VALID_CAMERA_MOTIONS:
        return raw
    direction = str(sc.get("zoomDirection") or "uzaklas").strip().lower()
    return "zoom_in" if direction == "yakinlas" else "zoom_out"


def resolve_effective_zoom_speed(raw_speed: float | int | str | None) -> float:
    """
    v4.9.5: Strengthens static-photo camera speed so 10s scenes always exhibit
    lively, silky 6.0%-12.0% depth (even when legacy projects saved 0.0025).
    """
    try:
        val = float(raw_speed) if raw_speed is not None else DEFAULT_ZOOM_SPEED_PER_SEC
    except (TypeError, ValueError):
        val = DEFAULT_ZOOM_SPEED_PER_SEC
    if not math.isfinite(val) or val <= 0.0:
        return DEFAULT_ZOOM_SPEED_PER_SEC
    return max(MIN_EFFECTIVE_ZOOM_SPEED_PER_SEC, min(MAX_EFFECTIVE_ZOOM_SPEED_PER_SEC, val))


def compute_camera_endpoints(
    motion: str,
    l_sec: float,
    zoom_speed: float,
) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """
    Returns ((z_start, cx_start, cy_start), (z_end, cx_end, cy_end)) for a full scene clip
    of duration l_sec. All camera motions stay strictly inside [0, W] x [0, H] at every frame.
    """
    if motion == "static_hold":
        return ((1.0, 0.5, 0.5), (1.0, 0.5, 0.5))
    eff_speed = resolve_effective_zoom_speed(zoom_speed)
    max_scale = min(1.0 + l_sec * eff_speed, 2.0)
    pan_scale = max(min(1.35, max_scale), min(1.22, 1.10 + l_sec * eff_speed * 0.55))
    pan_margin = (0.5 - 0.5 / pan_scale) * 0.85

    if motion == "zoom_in":
        return ((1.0, 0.5, 0.5), (max_scale, 0.5, 0.5))
    if motion == "zoom_out":
        return ((max_scale, 0.5, 0.5), (1.0, 0.5, 0.5))
    if motion == "pan_left":
        return ((pan_scale, 0.5 + pan_margin, 0.5), (pan_scale, 0.5 - pan_margin, 0.5))
    if motion == "pan_right":
        return ((pan_scale, 0.5 - pan_margin, 0.5), (pan_scale, 0.5 + pan_margin, 0.5))
    if motion == "tilt_up":
        return ((pan_scale, 0.5, 0.5 + pan_margin), (pan_scale, 0.5, 0.5 - pan_margin))
    if motion == "tilt_down":
        return ((pan_scale, 0.5, 0.5 - pan_margin), (pan_scale, 0.5, 0.5 + pan_margin))
    if motion == "pan_zoom_diag":
        z0 = 1.07
        z1 = max(1.18, min(max_scale + 0.09, 2.0))
        m0 = (0.5 - 0.5 / z0) * 0.75
        m1 = (0.5 - 0.5 / z1) * 0.75
        return ((z0, 0.5 - m0, 0.5 + m0), (z1, 0.5 + m1, 0.5 - m1))

    return ((max_scale, 0.5, 0.5), (1.0, 0.5, 0.5))


def lerp_camera_pose(
    pose_start: tuple[float, float, float],
    pose_end: tuple[float, float, float],
    total_frames: int,
    frame_idx: int,
) -> tuple[float, float, float]:
    if total_frames <= 1:
        return pose_start
    t = max(0.0, min(1.0, frame_idx / float(total_frames - 1)))
    z = pose_start[0] + (pose_end[0] - pose_start[0]) * t
    cx = pose_start[1] + (pose_end[1] - pose_start[1]) * t
    cy = pose_start[2] + (pose_end[2] - pose_start[2]) * t
    return (z, cx, cy)


def build_single_axis_zoompan_chain(
    seg_frames: int,
    pose0: tuple[float, float, float],
    pose1: tuple[float, float, float],
    fps: int,
    supersample_w: int = COMPOUND_ZOOMPAN_SUPERSAMPLE_W,
    supersample_h: int = COMPOUND_ZOOMPAN_SUPERSAMPLE_H,
) -> str:
    """
    v4.2-G Zero Micro-Jitter 1-phase still-image camera chain for all 7 single-axis motions
    (Zoom In, Zoom Out, Pan Sol, Pan Sag, Tilt Yukari, Tilt Asagi, Capraz Pan+Zoom).
    Runs `zoompan` at 2560x1440 supersampled resolution and downscales to 1920x1080 via Lanczos
    to completely eliminate 1080p integer pixel-rounding micro-jitter while preserving mathematically
    continuous velocity across body & dissolve segments.
    """
    safe_seg = max(1, int(seg_frames))
    ss_w = max(2560, int(supersample_w))
    ss_h = max(1440, int(supersample_h))
    z0 = max(1.0005, float(pose0[0]))
    cx0 = float(pose0[1])
    cy0 = float(pose0[2])
    z1 = max(1.0005, float(pose1[0]))
    cx1 = float(pose1[1])
    cy1 = float(pose1[2])

    if safe_seg <= 1:
        z_expr = f"{z0:.6f}"
        cx_expr = f"{cx0:.6f}"
        cy_expr = f"{cy0:.6f}"
    else:
        denom = safe_seg - 1
        t_expr = f"clip(on/{denom},0,1)"
        z_expr = f"({z0:.6f}+({z1 - z0:.6f})*{t_expr})" if abs(z1 - z0) > 1e-7 else f"{z0:.6f}"
        cx_expr = f"({cx0:.6f}+({cx1 - cx0:.6f})*{t_expr})" if abs(cx1 - cx0) > 1e-7 else f"{cx0:.6f}"
        cy_expr = f"({cy0:.6f}+({cy1 - cy0:.6f})*{t_expr})" if abs(cy1 - cy0) > 1e-7 else f"{cy0:.6f}"

    x_expr = f"clip(iw*({cx_expr}-0.5/zoom),0,iw-iw/zoom)"
    y_expr = f"clip(ih*({cy_expr}-0.5/zoom),0,ih-ih/zoom)"
    return (
        f"scale={ss_w}:{ss_h}:force_original_aspect_ratio=increase:flags=lanczos,"
        f"crop={ss_w}:{ss_h},setsar=1,trim=end_frame=1,"
        f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={safe_seg}:s={ss_w}x{ss_h}:fps={fps},"
        "scale=1920:1080:flags=lanczos,setsar=1,format=yuv420p"
    )


def build_perspective_chain(
    seg_frames: int,
    pose0: tuple[float, float, float],
    pose1: tuple[float, float, float],
    fps: int,
) -> str:
    """
    Backward-compatible alias upgraded in v4.2-G to route all single-axis camera moves through
    the 2560x1440 Lanczos supersampled `zoompan` -> 1920x1080 Lanczos pipeline (zero micro-jitter).
    """
    return build_single_axis_zoompan_chain(
        seg_frames=seg_frames,
        pose0=pose0,
        pose1=pose1,
        fps=fps,
    )


def assign_photo_camera_motions(
    parsed_scenes: list[dict],
    scene_durations_sec: list[float],
) -> dict[str, int]:
    """
    Deterministic v4.1-B cinematic camera choreographer across photo scenes:
      - Never assigns the same motion to two consecutive photo scenes.
      - Naturally promotes ~50% (45-55%) of eligible photo scenes (`duration >= 7.0s`)
        to 2-phase compound moves cycling evenly through `COMPOUND_CAMERA_MOTIONS`.
      - Preserves explicitly specified compound motions while still avoiding consecutive repeats.
    Returns summary counts `{"photo_total": int, "compound_count": int, "single_count": int}`.
    """
    prev_photo_motion: str | None = None
    eligible_idx = 0
    compound_cursor = 0
    single_cursor = 0
    photo_total = 0
    compound_count = 0

    for idx, ps in enumerate(parsed_scenes):
        if is_motion_or_custom_html_scene(ps):
            ps["camera_motion"] = "static_hold"
            continue
        if ps.get("is_video"):
            continue
        photo_total += 1
        dur = float(scene_durations_sec[idx]) if idx < len(scene_durations_sec) else 0.0
        raw_sc = ps.get("raw") if isinstance(ps.get("raw"), dict) else {}
        explicit_raw = str(raw_sc.get("cameraMotion") or "").strip().lower()
        requested = str(ps.get("camera_motion") or "zoom_in").strip().lower()
        if requested not in VALID_CAMERA_MOTIONS:
            requested = "zoom_in"

        chosen: str
        if explicit_raw in COMPOUND_CAMERA_MOTIONS:
            chosen = explicit_raw
            if chosen == prev_photo_motion:
                alt_idx = (COMPOUND_CAMERA_MOTIONS.index(chosen) + 1) % len(COMPOUND_CAMERA_MOTIONS)
                chosen = COMPOUND_CAMERA_MOTIONS[alt_idx]
        elif dur >= COMPOUND_CAMERA_MIN_DURATION_SEC and not bool(raw_sc.get("lockCameraMotion")):
            use_compound = (eligible_idx % 2) == 0
            eligible_idx += 1
            if use_compound:
                cand = COMPOUND_CAMERA_MOTIONS[compound_cursor % len(COMPOUND_CAMERA_MOTIONS)]
                compound_cursor += 1
                if cand == prev_photo_motion:
                    cand = COMPOUND_CAMERA_MOTIONS[compound_cursor % len(COMPOUND_CAMERA_MOTIONS)]
                    compound_cursor += 1
                chosen = cand
            else:
                cand = requested if requested in SINGLE_AXIS_CAMERA_MOTIONS else SINGLE_AXIS_CAMERA_MOTIONS[single_cursor % len(SINGLE_AXIS_CAMERA_MOTIONS)]
                if cand == prev_photo_motion:
                    start_pos = (SINGLE_AXIS_CAMERA_MOTIONS.index(cand) + 1) if cand in SINGLE_AXIS_CAMERA_MOTIONS else single_cursor
                    cand = SINGLE_AXIS_CAMERA_MOTIONS[start_pos % len(SINGLE_AXIS_CAMERA_MOTIONS)]
                single_cursor += 1
                chosen = cand
        else:
            cand = requested if requested in SINGLE_AXIS_CAMERA_MOTIONS else SINGLE_AXIS_CAMERA_MOTIONS[single_cursor % len(SINGLE_AXIS_CAMERA_MOTIONS)]
            if cand == prev_photo_motion:
                start_pos = (SINGLE_AXIS_CAMERA_MOTIONS.index(cand) + 1) if cand in SINGLE_AXIS_CAMERA_MOTIONS else single_cursor
                cand = SINGLE_AXIS_CAMERA_MOTIONS[start_pos % len(SINGLE_AXIS_CAMERA_MOTIONS)]
            single_cursor += 1
            chosen = cand

        ps["camera_motion"] = chosen
        prev_photo_motion = chosen
        if chosen in COMPOUND_CAMERA_MOTIONS:
            compound_count += 1

    return {
        "photo_total": photo_total,
        "compound_count": compound_count,
        "single_count": max(0, photo_total - compound_count),
    }


def build_compound_zoompan_chain(
    motion: str,
    start_frame: int,
    seg_frames: int,
    total_frames: int,
    fps: int,
    supersample_w: int = COMPOUND_ZOOMPAN_SUPERSAMPLE_W,
    supersample_h: int = COMPOUND_ZOOMPAN_SUPERSAMPLE_H,
) -> str:
    """
    v4.1-B 2-phase C1-continuous cinematic camera choreography via supersampled `zoompan`.
    - Pre-scales source image to >= 2560x1440 (`lanczos`) to eliminate integer pixel-step jitter.
    - Uses cosine S-curves (`0.5 - 0.5*cos(PI*clip(...))`) so Phase 1 -> Phase 2 transitions have
      zero velocity discontinuity (C1 smooth).
    - Strictly clamps `x` and `y` with `clip(..., 0, iw - iw/zoom)` and `clip(..., 0, ih - ih/zoom)`
      and keeps zoom >= 1.0005 so black borders / overflow / NaN bounds are mathematically impossible.
    - Evaluates global normalized progress `u = clip((on + start_frame) / (total_frames - 1), 0, 1)`
      so body and dissolve slices remain 100% continuous with 0.0000s frame drift.
    """
    safe_seg = max(1, int(seg_frames))
    safe_total = max(2, int(total_frames))
    denom = safe_total - 1
    sf = max(0, int(start_frame))
    ss_w = max(2560, int(supersample_w))
    ss_h = max(1440, int(supersample_h))

    u = f"clip((on+{sf})/{denom},0,1)"

    def _cos_phase(start_u: float, span_u: float) -> str:
        if start_u <= 0.0:
            return f"(0.5-0.5*cos(PI*clip({u}/{span_u:.4f},0,1)))"
        return f"(0.5-0.5*cos(PI*clip(({u}-{start_u:.4f})/{span_u:.4f},0,1)))"

    extra_rotate_filter = ""
    if motion == "zoom_then_pan_right":
        # Phase 1 (0% -> 50%): center silky zoom 1.0005 -> 1.1500
        # Phase 2 (50% -> 100%): subtle zoom 1.1500 -> 1.1700 + smooth slider pan center -> right
        p1 = _cos_phase(0.0, 0.50)
        p2 = _cos_phase(0.50, 0.50)
        z_expr = f"1.0005+0.1495*{p1}+0.0200*{p2}"
        x_expr = f"clip((iw-iw/zoom)*(0.5000+0.4400*{p2}),0,iw-iw/zoom)"
        y_expr = "clip((ih-ih/zoom)*0.5000,0,ih-ih/zoom)"
    elif motion == "pan_left_then_zoom_in":
        # Phase 1 (0% -> 50%): 1.12 scale smooth scan from right -> center
        # Phase 2 (50% -> 100%): dramatic center zoom-in 1.12 -> 1.21
        p1 = _cos_phase(0.0, 0.50)
        p2 = _cos_phase(0.50, 0.50)
        z_expr = f"1.1200+0.0900*{p2}"
        x_expr = f"clip((iw-iw/zoom)*(0.9400-0.4400*{p1}),0,iw-iw/zoom)"
        y_expr = "clip((ih-ih/zoom)*0.5000,0,ih-ih/zoom)"
    elif motion == "zoom_out_then_pan_left":
        # Phase 1 (0% -> 52%): smooth reveal pull-back 1.20 -> 1.09
        # Phase 2 (52% -> 100%): calm landscape pan left at 1.09 scale
        p1 = _cos_phase(0.0, 0.52)
        p2 = _cos_phase(0.52, 0.48)
        z_expr = f"1.2000-0.1100*{p1}"
        x_expr = f"clip((iw-iw/zoom)*(0.5000-0.4400*{p2}),0,iw-iw/zoom)"
        y_expr = "clip((ih-ih/zoom)*0.5000,0,ih-ih/zoom)"
    elif motion == "tilt_up_then_zoom":
        # Phase 1 (0% -> 55%): monumental rise bottom -> top at 1.14 scale
        # Phase 2 (55% -> 100%): smooth top-focused zoom-in 1.14 -> 1.20
        p1 = _cos_phase(0.0, 0.55)
        p2 = _cos_phase(0.55, 0.45)
        z_expr = f"1.1400+0.0600*{p2}"
        x_expr = "clip((iw-iw/zoom)*0.5000,0,iw-iw/zoom)"
        y_expr = f"clip((ih-ih/zoom)*(0.9400-0.8400*{p1}),0,ih-ih/zoom)"
    elif motion == "zoom_breathe":
        # v4.9.5 Breathing Double Zoom:
        # Phase 1 (0% -> 45%): gentle push-in 1.0005 -> 1.1150 with slight right/up drift
        # Phase 2 (45% -> 78%): soft breathe-out 1.1150 -> 1.0450 while gliding left/down
        # Phase 3 (78% -> 100%): subtle cinematic refocus 1.0450 -> 1.1050 back toward center
        p1 = _cos_phase(0.0, 0.45)
        p2 = _cos_phase(0.45, 0.33)
        p3 = _cos_phase(0.78, 0.22)
        z_expr = f"1.0005+0.1145*{p1}-0.0700*{p2}+0.0600*{p3}"
        x_expr = f"clip((iw-iw/zoom)*(0.5000+0.1600*{p1}-0.2400*{p2}+0.1000*{p3}),0,iw-iw/zoom)"
        y_expr = f"clip((ih-ih/zoom)*(0.5000-0.1200*{p1}+0.1600*{p2}-0.0600*{p3}),0,ih-ih/zoom)"
    elif motion == "orbit_drift":
        # v4.9.5 Subtle Rotating Drift + Zoom:
        # Pre-zoomed 1.07 -> 1.16 diagonal drift + ultra-graceful +/-0.75 deg roll,
        # followed by strict inscribed crop (1/1.032 => effective zoom 1.104 -> 1.197 >= 1.09,
        # mathematically ZERO black corners!).
        p1 = _cos_phase(0.0, 1.00)
        z_expr = f"1.0700+0.0900*{p1}"
        x_expr = f"clip((iw-iw/zoom)*(0.3600+0.2800*{p1}),0,iw-iw/zoom)"
        y_expr = f"clip((ih-ih/zoom)*(0.6000-0.2000*{p1}),0,ih-ih/zoom)"
        u_rot = f"clip((n+{sf})/{denom},0,1)"
        rot_angle = f"(-0.75+1.50*(0.5-0.5*cos(PI*{u_rot})))*PI/180"
        extra_rotate_filter = f"rotate=a='{rot_angle}':ow=iw:oh=ih:c=black,crop=iw/1.032:ih/1.032,"
    else:
        # Fallback to zoom_then_pan_right if ever called with unknown compound key
        p1 = _cos_phase(0.0, 0.50)
        p2 = _cos_phase(0.50, 0.50)
        z_expr = f"1.0005+0.1495*{p1}+0.0200*{p2}"
        x_expr = f"clip((iw-iw/zoom)*(0.5000+0.4400*{p2}),0,iw-iw/zoom)"
        y_expr = "clip((ih-ih/zoom)*0.5000,0,ih-ih/zoom)"

    return (
        f"scale={ss_w}:{ss_h}:force_original_aspect_ratio=increase:flags=lanczos,"
        f"crop={ss_w}:{ss_h},setsar=1,trim=end_frame=1,"
        f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={safe_seg}:s={ss_w}x{ss_h}:fps={fps},"
        f"{extra_rotate_filter}"
        "scale=1920:1080:flags=lanczos,setsar=1,format=yuv420p"
    )


def build_photo_camera_chain(
    motion: str,
    seg_frames: int,
    pose0: tuple[float, float, float],
    pose1: tuple[float, float, float],
    fps: int,
    start_frame: int = 0,
    total_frames: int | None = None,
    supersample_w: int = COMPOUND_ZOOMPAN_SUPERSAMPLE_W,
    supersample_h: int = COMPOUND_ZOOMPAN_SUPERSAMPLE_H,
) -> str:
    """
    Dispatches both 2-phase compound motions and all 7 single-axis moves through the unified
    Lanczos supersampled `zoompan` -> 1920x1080 Lanczos zero-micro-jitter pipeline.
    Default supersample canvas is 2560x1440 (preserving v4.2-G contract); callers such as the
    v4.4-A `ffmpeg_supersample` fallback can elevate to 3840x2160 (4K).
    """
    if motion in COMPOUND_CAMERA_MOTIONS:
        return build_compound_zoompan_chain(
            motion=motion,
            start_frame=start_frame,
            seg_frames=seg_frames,
            total_frames=total_frames if (total_frames and total_frames > 1) else max(2, start_frame + seg_frames),
            fps=fps,
            supersample_w=supersample_w,
            supersample_h=supersample_h,
        )
    return build_single_axis_zoompan_chain(
        seg_frames=seg_frames,
        pose0=pose0,
        pose1=pose1,
        fps=fps,
        supersample_w=supersample_w,
        supersample_h=supersample_h,
    )


# ---------------------------------------------------------------------------
# v4.4-A: True Floating-Point Sub-Pixel Camera Engine (cv2 -> PIL -> 4K FFmpeg)
# ---------------------------------------------------------------------------

_CACHED_SUBPIXEL_BACKEND: str | None = None


def detect_subpixel_camera_backend(force_refresh: bool = False) -> str:
    """
    Auto-selects the highest-precision floating-point sub-pixel camera backend available:
      1. `'cv2'` (OpenCV `cv2.warpAffine(..., INTER_CUBIC | WARP_INVERSE_MAP, BORDER_REPLICATE)`)
      2. `'pil'` (Pillow `Image.transform(..., Image.AFFINE, ..., resample=Image.BICUBIC)`)
      3. `'ffmpeg_supersample'` (Safe 3840x2160 4K Lanczos -> 1920x1080 Lanczos FFmpeg fallback)
    """
    global _CACHED_SUBPIXEL_BACKEND
    if not force_refresh and _CACHED_SUBPIXEL_BACKEND is not None:
        return _CACHED_SUBPIXEL_BACKEND
    try:
        import cv2  # type: ignore[import-not-found]
        import numpy as np  # type: ignore[import-not-found]
        configure_opencv_single_thread(cv2)
        _ = (cv2.INTER_CUBIC, np.float32)
        _CACHED_SUBPIXEL_BACKEND = "cv2"
        return _CACHED_SUBPIXEL_BACKEND
    except Exception:
        pass
    try:
        from PIL import Image  # type: ignore[import-not-found]
        _ = Image.BICUBIC
        _CACHED_SUBPIXEL_BACKEND = "pil"
        return _CACHED_SUBPIXEL_BACKEND
    except Exception:
        pass
    _CACHED_SUBPIXEL_BACKEND = "ffmpeg_supersample"
    return _CACHED_SUBPIXEL_BACKEND


def evaluate_camera_pose_at_frame(
    motion: str,
    frame_idx: int,
    seg_frames: int,
    pose0: tuple[float, float, float],
    pose1: tuple[float, float, float],
    start_frame: int = 0,
    total_frames: int | None = None,
    pose_fn=None,
) -> tuple[float, float, float]:
    """
    Evaluates exact 64-bit floating-point `(zoom, cx, cy)` for frame `frame_idx` across all
    7 single-axis motions, all 4 compound 2-phase C1 cosine motions, or custom `pose_fn`.
    """
    if pose_fn is not None:
        z_v, cx_v, cy_v = pose_fn(frame_idx)
        return (max(1.0, float(z_v)), float(cx_v), float(cy_v))

    if motion in COMPOUND_CAMERA_MOTIONS:
        safe_total = max(
            2,
            int(total_frames) if (total_frames and int(total_frames) > 1) else max(2, int(start_frame) + max(1, int(seg_frames))),
        )
        u = max(0.0, min(1.0, (int(frame_idx) + max(0, int(start_frame))) / float(safe_total - 1)))

        def _cos_p(s_u: float, span_u: float) -> float:
            prog = max(0.0, min(1.0, (u - s_u) / span_u))
            return 0.5 - 0.5 * math.cos(math.pi * prog)

        if motion == "zoom_then_pan_right":
            p1 = _cos_p(0.0, 0.50)
            p2 = _cos_p(0.50, 0.50)
            z = 1.0005 + 0.1495 * p1 + 0.0200 * p2
            fx = 0.5000 + 0.4400 * p2
            fy = 0.5000
        elif motion == "pan_left_then_zoom_in":
            p1 = _cos_p(0.0, 0.50)
            p2 = _cos_p(0.50, 0.50)
            z = 1.1200 + 0.0900 * p2
            fx = 0.9400 - 0.4400 * p1
            fy = 0.5000
        elif motion == "zoom_out_then_pan_left":
            p1 = _cos_p(0.0, 0.52)
            p2 = _cos_p(0.52, 0.48)
            z = 1.2000 - 0.1100 * p1
            fx = 0.5000 - 0.4400 * p2
            fy = 0.5000
        elif motion == "tilt_up_then_zoom":
            p1 = _cos_p(0.0, 0.55)
            p2 = _cos_p(0.55, 0.45)
            z = 1.1400 + 0.0600 * p2
            fx = 0.5000
            fy = 0.9400 - 0.8400 * p1
        elif motion == "zoom_breathe":
            p1 = _cos_p(0.0, 0.45)
            p2 = _cos_p(0.45, 0.33)
            p3 = _cos_p(0.78, 0.22)
            z = 1.0005 + 0.1145 * p1 - 0.0700 * p2 + 0.0600 * p3
            fx = 0.5000 + 0.1600 * p1 - 0.2400 * p2 + 0.1000 * p3
            fy = 0.5000 - 0.1200 * p1 + 0.1600 * p2 - 0.0600 * p3
        elif motion == "orbit_drift":
            p1 = _cos_p(0.0, 1.00)
            # Safe >= 1.10 pre-zoom with conservative center drift so +/-0.75 deg rotation
            # keeps all 4 corners strictly inside [0, sw] x [0, sh] (zero black edges).
            z = 1.1050 + 0.0920 * p1
            fx = 0.3800 + 0.2400 * p1
            fy = 0.5800 - 0.1600 * p1
        else:
            p1 = _cos_p(0.0, 0.50)
            p2 = _cos_p(0.50, 0.50)
            z = 1.0005 + 0.1495 * p1 + 0.0200 * p2
            fx = 0.5000 + 0.4400 * p2
            fy = 0.5000

        z = max(1.0005, z)
        cx = (1.0 - 1.0 / z) * fx + 0.5 / z
        cy = (1.0 - 1.0 / z) * fy + 0.5 / z
        return (z, cx, cy)

    safe_seg = max(1, int(seg_frames))
    t = 0.0 if safe_seg <= 1 else max(0.0, min(1.0, int(frame_idx) / float(safe_seg - 1)))
    z = max(1.0, float(pose0[0]) + (float(pose1[0]) - float(pose0[0])) * t)
    cx = float(pose0[1]) + (float(pose1[1]) - float(pose0[1])) * t
    cy = float(pose0[2]) + (float(pose1[2]) - float(pose0[2])) * t
    return (z, cx, cy)


def evaluate_camera_angle_deg_at_frame(
    motion: str,
    frame_idx: int,
    seg_frames: int,
    start_frame: int = 0,
    total_frames: int | None = None,
) -> float:
    """
    v4.9.5: Evaluates optional subtle camera roll angle (degrees) for rotating modes.
    Returns 0.0 for all standard motions and smooth C1 [-0.75, +0.75] deg for `orbit_drift`.
    """
    if motion != "orbit_drift":
        return 0.0
    safe_total = max(
        2,
        int(total_frames)
        if (total_frames and int(total_frames) > 1)
        else max(2, int(start_frame) + max(1, int(seg_frames))),
    )
    u = max(0.0, min(1.0, (int(frame_idx) + max(0, int(start_frame))) / float(safe_total - 1)))
    p1 = 0.5 - 0.5 * math.cos(math.pi * u)
    return -0.75 + 1.50 * p1


def _compute_subpixel_affine_coeffs(
    src_w: float,
    src_h: float,
    out_w: float,
    out_h: float,
    zoom: float,
    cx: float,
    cy: float,
    angle_deg: float = 0.0,
) -> tuple[float, float, float, float, float, float]:
    """
    Returns exact 64-bit inverse affine coefficients `(a, b, c, d, e, f)` mapping
    `(x_dst, y_dst)` -> `(x_src, y_src)` for both OpenCV (`WARP_INVERSE_MAP`) and PIL (`AFFINE`),
    clamping `(cx, cy)` so all 4 rotated corners remain strictly inside `[0, src_w] x [0, src_h]`.
    """
    safe_z = max(1.0, float(zoom))
    if abs(angle_deg) < 1e-6:
        crop_w = src_w / safe_z
        crop_h = src_h / safe_z
        x0 = max(0.0, min(src_w - crop_w, src_w * float(cx) - crop_w * 0.5))
        y0 = max(0.0, min(src_h - crop_h, src_h * float(cy) - crop_h * 0.5))
        return (crop_w / out_w, 0.0, x0, 0.0, crop_h / out_h, y0)

    theta = -math.radians(float(angle_deg))
    cos_t = math.cos(theta)
    sin_t = math.sin(theta)
    sx = (src_w / out_w) / safe_z
    sy = (src_h / out_h) / safe_z

    a = sx * cos_t
    b = -sy * sin_t
    d = sx * sin_t
    e = sy * cos_t

    half_x = abs(a) * (out_w * 0.5) + abs(b) * (out_h * 0.5)
    half_y = abs(d) * (out_w * 0.5) + abs(e) * (out_h * 0.5)

    # Defensive minimum zoom guard if caller ever requests rotation with tiny zoom
    if half_x > src_w * 0.5 or half_y > src_h * 0.5:
        need = max(half_x / max(1.0, src_w * 0.5), half_y / max(1.0, src_h * 0.5)) * 1.002
        a /= need
        b /= need
        d /= need
        e /= need
        half_x /= need
        half_y /= need

    center_x = max(half_x, min(src_w - half_x, src_w * float(cx)))
    center_y = max(half_y, min(src_h - half_y, src_h * float(cy)))
    c = center_x - (out_w * 0.5) * a - (out_h * 0.5) * b
    f = center_y - (out_w * 0.5) * d - (out_h * 0.5) * e
    return (a, b, c, d, e, f)


def _compute_subpixel_crop_rect(
    src_w: float,
    src_h: float,
    zoom: float,
    cx: float,
    cy: float,
) -> tuple[float, float, float, float]:
    """Returns exact 64-bit float `(x0, y0, crop_w, crop_h)` clamped strictly inside source bounds."""
    safe_z = max(1.0, float(zoom))
    crop_w = src_w / safe_z
    crop_h = src_h / safe_z
    x0 = max(0.0, min(src_w - crop_w, src_w * float(cx) - crop_w * 0.5))
    y0 = max(0.0, min(src_h - crop_h, src_h * float(cy) - crop_h * 0.5))
    return (x0, y0, crop_w, crop_h)


VALID_VISUAL_MOOD_PRESETS: tuple[str, ...] = (
    "neutral",
    "warm_amber",
    "cinema_teal_amber",
    "editorial_matte",
    "nordic_slate",
    "cinematic_dim",
)
LEGACY_VISUAL_MOOD_ALIASES: dict[str, str] = {
    "dark_ominous": "cinematic_dim",
    "bright_archive": "warm_amber",
}
VALID_SCENE_LIGHTING_MOODS: tuple[str, ...] = (
    "auto",
    "none",
    "tragic_dim",
    "dark_ominous",
    "divine_glow",
    "sepia_memory",
)

_MOOD_DIVINE_GLOW_RE = re.compile(
    r"(?:\bvahiy\b|\bmelek(?:ler|i|in)?\b|\bgökten\s+emir\b|\bgokten\s+emir\b|\bgök(?:ler)?\s+yarıldı\b|"
    r"\bilahi\s+(?:ışık|isik|nur|emir|ses)\b|\bmucize(?:vi)?\b|\bkutsal\s+(?:ışık|isik)\b|"
    r"\bpeygamber(?:e|in)?\s+(?:gelen|inen)\b|\bdivine\s+(?:light|command|voice|glow)\b|"
    r"\bheavenly\s+light\b|\barchangel\b|\bangelic\b|\brevelation\b|\bcelestial\s+ray)",
    re.IGNORECASE,
)
_MOOD_TRAGIC_DIM_RE = re.compile(
    r"(?:\bkurban\s+(?:ed|edil|sunu|tören|toren|ayin|bıçağ|bicag|ateş|ates|çocuk|cocuk|insan)\w*|"
    r"\b(?:çocuk|cocuk)\s+kurban|\byas\s+(?:tut|içinde|icinde|günü|gunu)\w*|\bkatliam\b|\bsoykırım\b|\bsoykirim\b|"
    r"\bidam\b|\bağır\s+bedel\b|\bagir\s+bedel\b|\bacı\s+karar\b|\baci\s+karar\b|\bölüm\s+sessizliği\b|"
    r"\bchild\s+sacrifice\b|\bhuman\s+sacrifice\b|\bsacrificial\s+altar\b|\btragedy\b|\bmourning\b|\bslaughter\b|\bexecution\b)",
    re.IGNORECASE,
)
_MOOD_DARK_OMINOUS_RE = re.compile(
    r"(?:\blanet(?:li|lenmiş|lenmis)?\b|\bkaranlık\s+(?:ayin|ritüel|rituel|güç|guc|tarikat|dönem|donem|gölge|golge)\w*|"
    r"\buğursuz\b|\bugursuz\b|\bdehşet(?:e|in)?\b|\bdehset(?:e|in)?\b|\byeraltı\s+(?:dünyası|dunyasi|tanrısı|tanrisi|tapınağı|tapinagi)\b|"
    r"\bşeytani\b|\bseytani\b|\bkanlı\s+ayin\b|\bkanli\s+ayin\b|\bgölge\s+komplo\b|"
    r"\bominous\b|\bdark\s+ritual\b|\bcursed\b|\bunderworld\b|\bblood\s+ritual\b|\babysmal\b|\bdread\b)",
    re.IGNORECASE,
)
_MOOD_SEPIA_MEMORY_RE = re.compile(
    r"(?:\bgeçmişe\s+dönüş\b|\bgecmise\s+donus\b|\beski\s+(?:anı|ani|hatıra|hatira|arşiv\s+kaydı|arsiv\s+kaydi|fotoğraf\s+arşivi|fotograf\s+arsivi)\w*|"
    r"\bçocukluk\s+anısı\b|\bcocukluk\s+anisi\b|\bnostaljik\s+(?:anı|ani|hatıra|hatira)\b|"
    r"\bflashback\b|\bsepia\s+memory\b|\bnostalgic\s+memory\b|\barchival\s+memory\b)",
    re.IGNORECASE,
)


def resolve_visual_mood_preset(raw: object) -> str:
    val = str(raw or "").strip().lower()
    if val in VALID_VISUAL_MOOD_PRESETS:
        return val
    if val in LEGACY_VISUAL_MOOD_ALIASES:
        return LEGACY_VISUAL_MOOD_ALIASES[val]
    return "neutral"


def resolve_scene_lighting_mood_input(raw: object) -> str:
    val = str(raw or "").strip().lower()
    if val in VALID_SCENE_LIGHTING_MOODS:
        return val
    return "auto"


def is_scene_exempt_from_mood_grade(scene: dict | None) -> bool:
    if not isinstance(scene, dict):
        return True
    if scene.get("is_brand"):
        return True
    raw_sc = scene.get("raw") if isinstance(scene.get("raw"), dict) else scene
    fit_strat = str(scene.get("fit_strategy") or raw_sc.get("fit_strategy") or "").strip().lower()
    if fit_strat in ("brand_intro", "brand_outro"):
        return True
    if is_motion_or_custom_html_scene(raw_sc):
        return True
    mt = str(scene.get("media_type") or raw_sc.get("mediaType") or "").strip().lower()
    if mt in ("motion_graphic", "custom_html"):
        return True
    ms = raw_sc.get("motionSpec") if isinstance(raw_sc.get("motionSpec"), dict) else {}
    tpl = str(ms.get("template") or "").strip().lower()
    if tpl in ("custom_html", "brand_intro", "brand_outro"):
        return True
    return False


def classify_auto_scene_lighting_mood(scene: dict | None) -> str:
    if not isinstance(scene, dict) or is_scene_exempt_from_mood_grade(scene):
        return "none"
    raw_sc = scene.get("raw") if isinstance(scene.get("raw"), dict) else scene
    parts = [
        str(raw_sc.get("cleanTitle") or raw_sc.get("title") or ""),
        str(raw_sc.get("matchedExcerpt") or raw_sc.get("narration") or ""),
        str(raw_sc.get("imagePrompt") or ""),
    ]
    haystack = " ".join(p.strip() for p in parts if p and p.strip())[:1400]
    if not haystack:
        return "none"
    if _MOOD_DIVINE_GLOW_RE.search(haystack):
        return "divine_glow"
    if _MOOD_TRAGIC_DIM_RE.search(haystack):
        return "tragic_dim"
    if _MOOD_DARK_OMINOUS_RE.search(haystack):
        return "dark_ominous"
    if _MOOD_SEPIA_MEMORY_RE.search(haystack):
        return "sepia_memory"
    return "none"


def resolve_scene_mood_grade(
    visual_mood_preset: object,
    scene: dict | None,
) -> dict:
    """
    v4.9.9: 1:1 Python mirror of `resolveEffectiveSceneMoodGrade` in `belgeselci/src/utils/visualMood.ts`.
    6 broadcast-calibrated project presets (`neutral`, `warm_amber`, `cinema_teal_amber`,
    `editorial_matte`, `nordic_slate`, `cinematic_dim`) + legacy `dark_ominous` -> `cinematic_dim`
    normalization + per-scene `tragic_dim`, `dark_ominous`, `divine_glow`, `sepia_memory`.
    Strictly exempts `motion_graphic`, `custom_html`, and brand intro/outro clips.
    """
    preset = resolve_visual_mood_preset(visual_mood_preset)
    raw_sc = scene.get("raw") if isinstance(scene, dict) and isinstance(scene.get("raw"), dict) else (scene or {})
    requested = resolve_scene_lighting_mood_input(
        raw_sc.get("lightingMood") if isinstance(raw_sc, dict) else None
    )
    if is_scene_exempt_from_mood_grade(scene):
        return {
            "exempt": True,
            "visual_mood_preset": preset,
            "requested_lighting_mood": requested,
            "effective_lighting_mood": "none",
            "eq_brightness": 0.0,
            "eq_contrast": 1.0,
            "eq_saturation": 1.0,
            "eq_gamma": 1.0,
            "vignette_angle": None,
            "vignette_center": None,
            "colorbalance": None,
            "curves": None,
            "unsharp": None,
            "colorchannelmixer": None,
            "ffmpeg_filter": "",
        }

    effective = classify_auto_scene_lighting_mood(scene) if requested == "auto" else requested

    eq_brightness = 0.0
    eq_contrast = 1.0
    eq_saturation = 1.0
    eq_gamma = 1.0
    vignette_strength = 0.0
    divine_glow = 0.0
    sepia_memory = 0.0

    colorbalance: str | None = None
    curves: str | None = None
    unsharp: str | None = None
    colorchannelmixer: str | None = None

    # 1) Project-level 6 broadcast-calibrated Color Grading presets (midtones & faces NEVER crushed)
    if preset == "warm_amber":
        eq_brightness += 0.012
        eq_contrast += 0.035
        eq_saturation += 0.050
        colorbalance = "colorbalance=rs=0.032:gs=0.010:bs=-0.028:rm=0.022:gm=0.008:bm=-0.022:rh=0.042:gh=0.020:bh=-0.032"
        vignette_strength = max(vignette_strength, 0.18)
    elif preset == "cinema_teal_amber":
        eq_brightness += 0.018
        eq_contrast += 0.045
        eq_saturation += 0.040
        eq_gamma = 1.020
        colorbalance = "colorbalance=rs=-0.042:gs=0.012:bs=0.046:rm=0.012:gm=0.006:bm=-0.006:rh=0.045:gh=0.018:bh=-0.032"
        vignette_strength = max(vignette_strength, 0.14)
    elif preset == "editorial_matte":
        eq_brightness += 0.010
        eq_contrast -= 0.035
        eq_saturation -= 0.115
        curves = "curves=master='0/0.045 0.25/0.265 0.75/0.755 1/0.965'"
        colorbalance = "colorbalance=rs=0.012:gs=0.008:bs=-0.006:rm=0.006:gm=0.004:bm=-0.004"
        vignette_strength = max(vignette_strength, 0.14)
    elif preset == "nordic_slate":
        eq_brightness += 0.020
        eq_contrast += 0.040
        eq_saturation -= 0.090
        eq_gamma = 1.020
        colorbalance = "colorbalance=rs=-0.028:gs=0.004:bs=0.036:rm=-0.014:gm=0.004:bm=0.022:rh=-0.008:gh=0.006:bh=0.018"
        unsharp = "unsharp=5:5:0.35:3:3:0.0"
        vignette_strength = max(vignette_strength, 0.12)
    elif preset == "cinematic_dim":
        eq_brightness += 0.004
        eq_contrast += 0.035
        eq_saturation -= 0.055
        eq_gamma = 1.040
        vignette_strength = max(vignette_strength, 0.15)

    # 2) Scene-level emotional lighting refinement (optional per-scene layer)
    if effective == "tragic_dim":
        eq_brightness -= 0.055
        eq_contrast += 0.045
        eq_saturation -= 0.140
        vignette_strength = max(vignette_strength, 0.50)
    elif effective == "dark_ominous":
        eq_brightness -= 0.080
        eq_contrast += 0.070
        eq_saturation -= 0.180
        vignette_strength = max(vignette_strength, 0.62)
    elif effective == "divine_glow":
        eq_brightness += 0.038
        eq_contrast += 0.035
        eq_saturation += 0.050
        eq_brightness = max(eq_brightness, -0.015)
        vignette_strength = min(vignette_strength, 0.22)
        divine_glow = 1.0
    elif effective == "sepia_memory":
        eq_brightness += 0.008
        eq_contrast -= 0.030
        eq_saturation = min(eq_saturation, 0.620)
        vignette_strength = max(vignette_strength, 0.34)
        sepia_memory = 1.0

    eq_brightness = round(max(-0.16, min(0.12, eq_brightness)), 3)
    eq_contrast = round(max(0.86, min(1.22, eq_contrast)), 3)
    eq_saturation = round(max(0.54, min(1.22, eq_saturation)), 3)
    eq_gamma = round(max(0.92, min(1.12, eq_gamma)), 3)

    filters: list[str] = []
    if (
        abs(eq_brightness) > 0.004
        or abs(eq_contrast - 1.0) > 0.004
        or abs(eq_saturation - 1.0) > 0.004
        or abs(eq_gamma - 1.0) > 0.004
    ):
        eq_expr = f"eq=brightness={eq_brightness:.3f}:contrast={eq_contrast:.3f}:saturation={eq_saturation:.3f}"
        if abs(eq_gamma - 1.0) > 0.004:
            eq_expr += f":gamma={eq_gamma:.3f}"
        filters.append(eq_expr)

    if curves:
        filters.append(curves)

    vignette_angle: str | None = None
    vignette_center: str | None = None

    if sepia_memory > 0.0:
        colorchannelmixer = (
            "colorchannelmixer=rr=0.630:rg=0.320:rb=0.090:"
            "gr=0.180:gg=0.720:gb=0.085:"
            "br=0.110:bg=0.220:bb=0.530"
        )
        filters.append(colorchannelmixer)
    elif divine_glow > 0.0:
        colorbalance = "colorbalance=rs=0.025:gs=0.012:bs=-0.020:rh=0.075:gh=0.045:bh=-0.030"
        filters.append(colorbalance)
    elif colorbalance:
        filters.append(colorbalance)

    if unsharp:
        filters.append(unsharp)

    if divine_glow > 0.0:
        vignette_angle = "PI/4.2"
        vignette_center = "x0=w/2:y0=h*0.14"
        filters.append(f"vignette=angle={vignette_angle}:{vignette_center}:eval=init")
    elif vignette_strength >= 0.60:
        vignette_angle = "PI/3.4"
        filters.append(f"vignette=angle={vignette_angle}:eval=init")
    elif vignette_strength >= 0.46:
        vignette_angle = "PI/3.9"
        filters.append(f"vignette=angle={vignette_angle}:eval=init")
    elif vignette_strength >= 0.30:
        vignette_angle = "PI/4.6"
        filters.append(f"vignette=angle={vignette_angle}:eval=init")
    elif vignette_strength >= 0.25:
        vignette_angle = "PI/5.2"
        filters.append(f"vignette=angle={vignette_angle}:eval=init")
    elif vignette_strength >= 0.16:
        vignette_angle = "PI/5.6"
        filters.append(f"vignette=angle={vignette_angle}:eval=init")
    elif vignette_strength >= 0.10:
        vignette_angle = "PI/6.0"
        filters.append(f"vignette=angle={vignette_angle}:eval=init")

    return {
        "exempt": False,
        "visual_mood_preset": preset,
        "requested_lighting_mood": requested,
        "effective_lighting_mood": effective,
        "eq_brightness": eq_brightness,
        "eq_contrast": eq_contrast,
        "eq_saturation": eq_saturation,
        "eq_gamma": eq_gamma,
        "vignette_angle": vignette_angle,
        "vignette_center": vignette_center,
        "colorbalance": colorbalance,
        "curves": curves,
        "unsharp": unsharp,
        "colorchannelmixer": colorchannelmixer,
        "ffmpeg_filter": ",".join(filters),
    }


def build_mood_grade_ffmpeg_filter(
    visual_mood_preset: object,
    scene: dict | None,
) -> str:
    return str(resolve_scene_mood_grade(visual_mood_preset, scene).get("ffmpeg_filter") or "")


MAX_ATMOSPHERE_FX_LAYERS: int = int(getattr(atmosphere_fx, "MAX_SCENE_VISUAL_FX_LAYERS", 3))


def normalize_atmosphere_fx_layers(
    layers: list[dict] | tuple[dict, ...] | None = None,
    single_path: Path | str | None = None,
    single_opacity: float = 0.0,
) -> list[dict]:
    """
    v5.1.4: Normalizes multi-VFX layer specs (`[{"path": Path, "opacity": float}, ...]`) or legacy
    single `(atmo_fx_path, atmo_fx_opacity)` into a clean deduplicated list of at most 3 valid layers.
    """
    out: list[dict] = []
    seen_paths: set[str] = set()
    if isinstance(layers, (list, tuple)):
        for item in layers:
            if not isinstance(item, dict):
                continue
            raw_p = item.get("path")
            try:
                op = float(item.get("opacity") or 0.0)
            except (TypeError, ValueError):
                op = 0.0
            if raw_p is None or op <= 0.001:
                continue
            p_str = str(raw_p).strip()
            if not p_str:
                continue
            key = p_str.replace("\\", "/").lower()
            if key in seen_paths:
                continue
            seen_paths.add(key)
            out.append({
                "profile": str(item.get("profile") or "").strip(),
                "path": Path(p_str),
                "opacity": op,
            })
            if len(out) >= MAX_ATMOSPHERE_FX_LAYERS:
                break
    if not out and single_path is not None:
        try:
            op = float(single_opacity or 0.0)
        except (TypeError, ValueError):
            op = 0.0
        p_str = str(single_path).strip()
        if p_str and op > 0.001:
            out.append({
                "profile": "",
                "path": Path(p_str),
                "opacity": op,
            })
    return out


def append_atmosphere_fx_filter_chain(
    base_label: str,
    fx_layers: list[dict],
    start_input_idx: int,
    phase_frame: int,
    num_frames: int,
    fps: int,
    width: int = 1920,
    height: int = 1080,
    label_prefix: str = "fxa",
) -> tuple[str, list[str], list[str], int]:
    """
    v5.1.4: Builds sequential FFmpeg `screen` / `grainmerge` blend filter stages for 1..3
    simultaneous atmosphere VFX overlay clips synchronized to `phase_frame`.
    Returns `(out_label, input_args, filter_parts, next_input_idx)`.
    """
    cur_label = str(base_label)
    input_args: list[str] = []
    filter_parts: list[str] = []
    next_in = int(start_input_idx)
    safe_phase = max(0, int(phase_frame))
    fx_end = safe_phase + max(1, int(num_frames))

    for idx, layer in enumerate(fx_layers[:MAX_ATMOSPHERE_FX_LAYERS]):
        fx_path = layer.get("path")
        fx_op = float(layer.get("opacity") or 0.0)
        if fx_path is None or fx_op <= 0.001:
            continue
        input_args.extend(["-stream_loop", "-1", "-i", str(fx_path)])
        fx_lbl = f"{label_prefix}_yuv_{idx}"
        mix_lbl = f"{label_prefix}_mix_{idx}"
        filter_parts.append(
            f"[{next_in}:v]trim=start_frame={safe_phase}:end_frame={fx_end},"
            f"settb=1/30000,setpts=N/({fps}*TB),scale={width}:{height}:flags=bilinear,format=yuv420p[{fx_lbl}]"
        )
        filter_parts.append(
            f"[{cur_label}][{fx_lbl}]blend=c0_mode=screen:c0_opacity={fx_op:.3f}:"
            f"c1_mode=grainmerge:c1_opacity={fx_op:.3f}:"
            f"c2_mode=grainmerge:c2_opacity={fx_op:.3f}:shortest=1[{mix_lbl}]"
        )
        cur_label = mix_lbl
        next_in += 1

    return (cur_label, input_args, filter_parts, next_in)


def render_subpixel_camera_clip(
    img_path: Path | str,
    out_path: Path | str,
    motion: str,
    seg_frames: int,
    pose0: tuple[float, float, float],
    pose1: tuple[float, float, float],
    fps: int = 30,
    start_frame: int = 0,
    total_frames: int | None = None,
    ffmpeg_bin: str = "ffmpeg",
    enc_args: list[str] | None = None,
    threads: int = 2,
    out_w: int = 1920,
    out_h: int = 1080,
    overlay_suffix: str = "",
    atmo_fx_path: Path | None = None,
    atmo_fx_opacity: float = 0.0,
    atmo_fx_layers: list[dict] | None = None,
    mood_filter: str = "",
    cwd: Path | None = None,
    backend: str | None = None,
    pose_fn=None,
) -> dict:
    """
    v4.4-A Floating-Point Sub-Pixel Camera Renderer (Zero Integer-Step Micro-Jitter):
      - Auto-selects `'cv2'` (`cv2.warpAffine(..., INTER_CUBIC, BORDER_REPLICATE)`)
        -> `'pil'` (`PIL.Image.transform((1920, 1080), Image.AFFINE, ..., Image.BICUBIC)`)
        -> `'ffmpeg_supersample'` (safe 3840x2160 4K Lanczos -> 1920x1080 Lanczos fallback).
      - Streams exact 0.001px floating-point affine frames directly to FFmpeg `rawvideo` pipe
        when `cv2` or `pil` is active, applying optional atmosphere FX and ASS overlays in a
        single pass with zero cumulative drift.
    """
    src_p = Path(img_path)
    out_p = Path(out_path)
    safe_frames = max(1, int(seg_frames))
    safe_fps = max(1, int(fps))
    safe_w = max(64, int(out_w))
    safe_h = max(64, int(out_h))
    eff_enc = list(enc_args) if enc_args else [
        "-c:v", "libx264",
        "-crf", "18",
        "-preset", "veryfast",
        "-profile:v", "high",
        "-level", "4.1",
        "-pix_fmt", "yuv420p",
    ]
    chosen_backend = str(backend or detect_subpixel_camera_backend()).strip().lower()

    mood_suffix = f",{mood_filter.strip()}" if str(mood_filter or "").strip() else ""
    eff_fx_layers = normalize_atmosphere_fx_layers(
        layers=atmo_fx_layers,
        single_path=atmo_fx_path,
        single_opacity=atmo_fx_opacity,
    )

    def _build_rawpipe_ffmpeg_cmd(pix_fmt: str, enc_override: list[str] | None = None) -> list[str]:
        active_enc = list(enc_override) if enc_override is not None else eff_enc
        out_pix = "nv12" if "h264_qsv" in active_enc else "yuv420p"
        if eff_fx_layers:
            phase_a = max(0, int(start_frame)) % atmosphere_fx.FX_TOTAL_FRAMES
            fx_out_lbl, fx_inputs, fx_filters, _ = append_atmosphere_fx_filter_chain(
                base_label="va_yuv",
                fx_layers=eff_fx_layers,
                start_input_idx=1,
                phase_frame=phase_a,
                num_frames=safe_frames + 1,
                fps=safe_fps,
                width=safe_w,
                height=safe_h,
                label_prefix="fxa",
            )
            fc = ";".join([
                f"[0:v]settb=1/30000,setpts=N/({safe_fps}*TB),format=yuv420p[va_yuv]",
                *fx_filters,
                f"[{fx_out_lbl}]null{mood_suffix}{overlay_suffix},setsar=1,fps={safe_fps},format={out_pix}[vout]",
            ])
            return [
                ffmpeg_bin,
                "-y",
                "-hide_banner",
                "-loglevel", "error",
                "-threads", str(max(1, int(threads))),
                "-f", "rawvideo",
                "-pix_fmt", pix_fmt,
                "-s", f"{safe_w}x{safe_h}",
                "-r", str(safe_fps),
                "-i", "pipe:0",
                *fx_inputs,
                "-filter_complex", fc,
                "-map", "[vout]",
                "-frames:v", str(safe_frames),
                "-r", str(safe_fps),
                "-vsync", "cfr",
                *active_enc,
                "-video_track_timescale", "30000",
                "-an",
                str(out_p),
            ]
        vf = f"settb=1/30000,setpts=N/({safe_fps}*TB){mood_suffix}{overlay_suffix},setsar=1,fps={safe_fps},format={out_pix}"
        return [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-threads", str(max(1, int(threads))),
            "-f", "rawvideo",
            "-pix_fmt", pix_fmt,
            "-s", f"{safe_w}x{safe_h}",
            "-r", str(safe_fps),
            "-i", "pipe:0",
            "-vf", vf,
            "-frames:v", str(safe_frames),
            "-r", str(safe_fps),
            "-vsync", "cfr",
            *active_enc,
            "-video_track_timescale", "30000",
            "-an",
            str(out_p),
        ]

    if chosen_backend == "cv2":
        try:
            import cv2  # type: ignore[import-not-found]
            import numpy as np  # type: ignore[import-not-found]
            configure_opencv_single_thread(cv2)

            raw_bytes = np.fromfile(str(src_p), dtype=np.uint8)
            img = cv2.imdecode(raw_bytes, cv2.IMREAD_COLOR)
            if img is None or img.size == 0:
                raise RuntimeError(f"cv2.imdecode failed for {src_p}")

            ih, iw = img.shape[:2]
            target_ar = safe_w / float(safe_h)
            src_ar = iw / float(max(1, ih))
            if src_ar > target_ar + 1e-4:
                new_w = max(1, int(round(ih * target_ar)))
                off_x = max(0, (iw - new_w) // 2)
                img = img[:, off_x : off_x + new_w]
            elif src_ar < target_ar - 1e-4:
                new_h = max(1, int(round(iw / target_ar)))
                off_y = max(0, (ih - new_h) // 2)
                img = img[off_y : off_y + new_h, :]

            sh, sw = img.shape[:2]
            if sw < safe_w or sh < safe_h:
                img = cv2.resize(img, (safe_w, safe_h), interpolation=cv2.INTER_LANCZOS4)
                sh, sw = img.shape[:2]

            def _run_cv2_rawpipe(enc_choice: list[str]) -> None:
                cmd = _build_rawpipe_ffmpeg_cmd("bgr24", enc_override=enc_choice)
                with tempfile.TemporaryFile(mode="w+b") as err_file:
                    proc = subprocess.Popen(
                        cmd,
                        stdin=subprocess.PIPE,
                        stdout=subprocess.DEVNULL,
                        stderr=err_file,
                        cwd=str(cwd) if cwd else None,
                        **get_subprocess_priority_kwargs(),
                    )
                    try:
                        assert proc.stdin is not None
                        for f_idx in range(safe_frames):
                            z, cx, cy = evaluate_camera_pose_at_frame(
                                motion=motion,
                                frame_idx=f_idx,
                                seg_frames=safe_frames,
                                pose0=pose0,
                                pose1=pose1,
                                start_frame=start_frame,
                                total_frames=total_frames,
                                pose_fn=pose_fn,
                            )
                            ang_deg = evaluate_camera_angle_deg_at_frame(
                                motion=motion,
                                frame_idx=f_idx,
                                seg_frames=safe_frames,
                                start_frame=start_frame,
                                total_frames=total_frames,
                            )
                            a_m, b_m, c_m, d_m, e_m, f_m = _compute_subpixel_affine_coeffs(
                                float(sw), float(sh), float(safe_w), float(safe_h), z, cx, cy, ang_deg
                            )
                            mat = np.array(
                                [
                                    [a_m, b_m, c_m],
                                    [d_m, e_m, f_m],
                                ],
                                dtype=np.float32,
                            )
                            warped = cv2.warpAffine(
                                img,
                                mat,
                                (safe_w, safe_h),
                                flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP,
                                borderMode=cv2.BORDER_REPLICATE,
                            )
                            proc.stdin.write(warped.tobytes())
                        proc.stdin.close()
                        proc.stdin = None
                        proc.wait(timeout=DEFAULT_RUN_CMD_TIMEOUT_SEC)
                    except Exception:
                        try:
                            if proc.stdin is not None:
                                proc.stdin.close()
                                proc.stdin = None
                        except Exception:
                            pass
                        try:
                            proc.kill()
                            proc.wait(timeout=5)
                        except Exception:
                            pass
                        raise
                    if proc.returncode != 0:
                        err_file.seek(0)
                        err_txt = err_file.read().decode("utf-8", errors="replace").strip()
                        raise RuntimeError(f"cv2 rawvideo pipe encode failed: {err_txt}")

            try:
                _run_cv2_rawpipe(eff_enc)
            except Exception:
                _, failed_hw = swap_ffmpeg_cmd_to_cpu_libx264(eff_enc)
                if failed_hw is not None:
                    print(
                        f"[UYARI] Subpixel donanim kodlayici ({failed_hw}) basarisiz; CPU (libx264) ile yeniden deneniyor...",
                        flush=True,
                    )
                    _run_cv2_rawpipe(list(CPU_LIBX264_ARGS))
                else:
                    raise
            return {"backend": "cv2", "frames": safe_frames, "out_path": out_p}
        except Exception:
            chosen_backend = "pil"

    if chosen_backend == "pil":
        try:
            from PIL import Image  # type: ignore[import-not-found]

            affine_mode = Image.Transform.AFFINE if hasattr(Image, "Transform") else Image.AFFINE
            bicubic_mode = Image.Resampling.BICUBIC if hasattr(Image, "Resampling") else Image.BICUBIC
            lanczos_mode = Image.Resampling.LANCZOS if hasattr(Image, "Resampling") else Image.LANCZOS

            with Image.open(src_p) as raw_im:
                im = raw_im.convert("RGB")
            iw, ih = im.size
            target_ar = safe_w / float(safe_h)
            src_ar = iw / float(max(1, ih))
            if src_ar > target_ar + 1e-4:
                new_w = max(1, int(round(ih * target_ar)))
                off_x = max(0, (iw - new_w) // 2)
                im = im.crop((off_x, 0, off_x + new_w, ih))
            elif src_ar < target_ar - 1e-4:
                new_h = max(1, int(round(iw / target_ar)))
                off_y = max(0, (ih - new_h) // 2)
                im = im.crop((0, off_y, iw, off_y + new_h))

            sw, sh = im.size
            if sw < safe_w or sh < safe_h:
                im = im.resize((safe_w, safe_h), resample=lanczos_mode)
                sw, sh = im.size

            cmd = _build_rawpipe_ffmpeg_cmd("rgb24")
            with tempfile.TemporaryFile(mode="w+b") as err_file:
                proc = subprocess.Popen(
                    cmd,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.DEVNULL,
                    stderr=err_file,
                    cwd=str(cwd) if cwd else None,
                    **get_subprocess_priority_kwargs(),
                )
                try:
                    assert proc.stdin is not None
                    for f_idx in range(safe_frames):
                        z, cx, cy = evaluate_camera_pose_at_frame(
                            motion=motion,
                            frame_idx=f_idx,
                            seg_frames=safe_frames,
                            pose0=pose0,
                            pose1=pose1,
                            start_frame=start_frame,
                            total_frames=total_frames,
                            pose_fn=pose_fn,
                        )
                        ang_deg = evaluate_camera_angle_deg_at_frame(
                            motion=motion,
                            frame_idx=f_idx,
                            seg_frames=safe_frames,
                            start_frame=start_frame,
                            total_frames=total_frames,
                        )
                        coeffs = _compute_subpixel_affine_coeffs(
                            float(sw), float(sh), float(safe_w), float(safe_h), z, cx, cy, ang_deg
                        )
                        warped = im.transform(
                            (safe_w, safe_h),
                            affine_mode,
                            coeffs,
                            resample=bicubic_mode,
                        )
                        proc.stdin.write(warped.tobytes())
                    proc.stdin.close()
                    proc.stdin = None
                    proc.wait(timeout=DEFAULT_RUN_CMD_TIMEOUT_SEC)
                except Exception:
                    try:
                        if proc.stdin is not None:
                            proc.stdin.close()
                            proc.stdin = None
                    except Exception:
                        pass
                    try:
                        proc.kill()
                        proc.wait(timeout=5)
                    except Exception:
                        pass
                    raise
                if proc.returncode != 0:
                    err_file.seek(0)
                    err_txt = err_file.read().decode("utf-8", errors="replace").strip()
                    raise RuntimeError(f"PIL rawvideo pipe encode failed: {err_txt}")
            return {"backend": "pil", "frames": safe_frames, "out_path": out_p}
        except Exception:
            chosen_backend = "ffmpeg_supersample"

    # Safe high-supersample FFmpeg fallback (3840x2160 4K Lanczos -> 1920x1080 Lanczos)
    chain = build_photo_camera_chain(
        motion=motion,
        seg_frames=safe_frames,
        pose0=pose0,
        pose1=pose1,
        fps=safe_fps,
        start_frame=start_frame,
        total_frames=total_frames,
        supersample_w=SUBPIXEL_FFMPEG_FALLBACK_W,
        supersample_h=SUBPIXEL_FFMPEG_FALLBACK_H,
    )
    if safe_w != 1920 or safe_h != 1080:
        chain = chain.replace("scale=1920:1080:flags=lanczos", f"scale={safe_w}:{safe_h}:flags=lanczos")

    fallback_out_pix = "nv12" if "h264_qsv" in eff_enc else "yuv420p"
    if eff_fx_layers:
        phase_a = max(0, int(start_frame)) % atmosphere_fx.FX_TOTAL_FRAMES
        fx_out_lbl, fx_inputs, fx_filters, _ = append_atmosphere_fx_filter_chain(
            base_label="va_yuv",
            fx_layers=eff_fx_layers,
            start_input_idx=1,
            phase_frame=phase_a,
            num_frames=safe_frames + 1,
            fps=safe_fps,
            width=safe_w,
            height=safe_h,
            label_prefix="fxa",
        )
        fc = ";".join([
            f"[0:v]{chain},tpad=stop_mode=clone:stop=1,settb=1/30000,setpts=N/({safe_fps}*TB),format=yuv420p[va_yuv]",
            *fx_filters,
            f"[{fx_out_lbl}]null{mood_suffix}{overlay_suffix},setsar=1,fps={safe_fps},format={fallback_out_pix}[vout]",
        ])
        cmd = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-threads", str(max(1, int(threads))),
            "-i", str(src_p),
            *fx_inputs,
            "-filter_complex", fc,
            "-map", "[vout]",
            "-frames:v", str(safe_frames),
            "-r", str(safe_fps),
            "-vsync", "cfr",
            *eff_enc,
            "-video_track_timescale", "30000",
            "-an",
            str(out_p),
        ]
    else:
        vf = f"{chain},tpad=stop_mode=clone:stop=1,setpts=N/({safe_fps}*TB){mood_suffix}{overlay_suffix},setsar=1,fps={safe_fps},format={fallback_out_pix}"
        cmd = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-threads", str(max(1, int(threads))),
            "-i", str(src_p),
            "-vf", vf,
            "-frames:v", str(safe_frames),
            "-r", str(safe_fps),
            "-vsync", "cfr",
            *eff_enc,
            "-video_track_timescale", "30000",
            "-an",
            str(out_p),
        ]
    run_cmd(cmd, f"Sub-pixel kamera fallback ({motion})", cwd=cwd)
    return {"backend": "ffmpeg_supersample", "frames": safe_frames, "out_path": out_p}


def build_mp4_lead_in_zoom_expr(
    lead_in_frames: int,
    start_zoom: float = VIDEO_CHAPTER_LEAD_IN_ZOOM,
) -> str:
    """
    v4.2-G Seamless MP4 chapter breathing lead-in zoom expression (`1.04 -> 1.00` ease-out):
    Starts at `start_zoom` (1.04x) at `t = 0` and eases smoothly via `(1 - u)^2` to exact
    `1.000000x` (zero velocity, zero 1-frame jump) at `t = P` right as live MP4 motion begins.
    """
    lead_zoom_delta = max(0.01, float(start_zoom) - 1.0)
    if int(lead_in_frames) <= 1:
        return "1.000000"
    lead_denom = max(1, int(lead_in_frames) - 1)
    lead_u = f"clip(on/{lead_denom},0,1)"
    return f"(1.000000+({lead_zoom_delta:.6f})*pow(1-{lead_u},2))"


def build_video_slice_chain(start_frame: int, seg_frames: int, fps: int) -> str:
    """Extracts an exact [start_frame, start_frame + seg_frames) slice from a prepared CFR 1080p clip."""
    end_frame = start_frame + seg_frames
    return (
        f"trim=start_frame={start_frame}:end_frame={end_frame},"
        f"setpts=PTS-STARTPTS,settb=1/30000,fps={fps},setsar=1,format=yuv420p"
    )


def escape_ffmpeg_filter_path(raw_path: str) -> str:
    """Escapes Windows drive colons and quotes cleanly for FFmpeg ass='...' filter."""
    s = raw_path.replace("\\", "/")
    s = s.replace(":", "\\:")
    s = s.replace("'", "\\'")
    return s


def build_overlay_suffix(
    t0_sec: float,
    rel_sub_ass: str | None,
    rel_chap_ass: str | None,
    rel_kinetic_ass: str | None = None,
) -> str:
    if not rel_sub_ass and not rel_chap_ass and not rel_kinetic_ass:
        return ""
    parts = [f"setpts=PTS+{t0_sec:.6f}/TB"]
    if rel_sub_ass:
        parts.append(f"ass='{escape_ffmpeg_filter_path(rel_sub_ass)}'")
    if rel_kinetic_ass:
        parts.append(f"ass='{escape_ffmpeg_filter_path(rel_kinetic_ass)}'")
    if rel_chap_ass:
        parts.append(f"ass='{escape_ffmpeg_filter_path(rel_chap_ass)}'")
    parts.append("setpts=PTS-STARTPTS")
    return "," + ",".join(parts)


_BLACKDETECT_EDGE_RE = re.compile(
    r"black_start:(?P<start>\d+(?:\.\d+)?)\s+black_end:(?P<end>\d+(?:\.\d+)?)\s+black_duration:(?P<dur>\d+(?:\.\d+)?)"
)


def _run_blackdetect_edge_probe(
    cmd: list[str],
    timeout_sec: float = VIDEO_BLACK_EDGE_TIMEOUT_SEC,
) -> str:
    """
    Runs a fast, timeout-protected FFmpeg blackdetect command using TemporaryFile stderr
    and stdin=DEVNULL / stdout=DEVNULL (v4.5.2 zero-pipe-deadlock pattern).
    Returns decoded stderr text on success, else empty string.
    """
    safe_cmd = ensure_ffmpeg_nostdin(cmd)
    with tempfile.TemporaryFile(mode="w+b") as err_file:
        try:
            proc = subprocess.run(
                safe_cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=err_file,
                timeout=max(1.0, float(timeout_sec)),
                **get_subprocess_priority_kwargs(),
            )
        except (subprocess.TimeoutExpired, OSError):
            return ""
        if proc.returncode != 0:
            return ""
        err_file.seek(0)
        return err_file.read().decode("utf-8", errors="replace")


def detect_video_black_edges(
    video_path: Path | str,
    ffmpeg_bin: str,
    ffprobe_bin: str | None = None,
    clip_duration_sec: float | None = None,
    scan_window_sec: float = VIDEO_BLACK_EDGE_SCAN_SEC,
    min_clean_dur_sec: float = VIDEO_BLACK_EDGE_MIN_CLEAN_DUR_SEC,
    max_trim_sec: float = VIDEO_BLACK_EDGE_MAX_TRIM_SEC,
    safety_pad_sec: float = VIDEO_BLACK_EDGE_SAFETY_PAD_SEC,
    timeout_sec: float = VIDEO_BLACK_EDGE_TIMEOUT_SEC,
) -> tuple[float, float]:
    """
    v4.7.5: Automatic Black Head/Tail Edge Detector for External Video Clips.
    Scans ONLY the first `0.75s` and last `0.75s` using `blackdetect=d=0.04:pix_th=0.12`.
    - Trims ONLY black intervals attached to the very beginning (`black_start <= 0.05s`,
      `dur <= 0.65s`) or very end (`black_end >= tail_dur - 0.05s`, `dur <= 0.65s`),
      with `+0.04s` safety pad (capped at `0.65s`).
    - NEVER touches dark scenes in the middle of a clip.
    - Requires clean remaining clip duration `>= 1.5s`; otherwise returns `(0.0, 0.0)`.
    - On probe error or clean edges, silently returns `(0.0, 0.0)`.
    """
    try:
        p = Path(video_path)
        if not p.is_file() or p.suffix.lower() not in VIDEO_BLACK_EDGE_EXTS:
            return (0.0, 0.0)
    except (TypeError, OSError):
        return (0.0, 0.0)

    dur = clip_duration_sec
    if dur is None:
        if not ffprobe_bin:
            return (0.0, 0.0)
        try:
            dur = probe_media_duration(ffprobe_bin, p)
        except Exception:
            return (0.0, 0.0)

    try:
        dur_f = float(dur)
    except (TypeError, ValueError):
        return (0.0, 0.0)

    if not math.isfinite(dur_f) or dur_f <= float(min_clean_dur_sec) + 0.08:
        return (0.0, 0.0)

    win = max(0.10, min(float(scan_window_sec), dur_f * 0.45))
    vf_detect = (
        f"setpts=PTS-STARTPTS,"
        f"blackdetect=d={VIDEO_BLACK_EDGE_MIN_DUR_SEC:.2f}:pix_th={VIDEO_BLACK_EDGE_PIX_TH:.2f}"
    )

    head_trim = 0.0
    head_cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-nostats",
        "-i", str(p),
        "-t", f"{win:.3f}",
        "-vf", vf_detect,
        "-an",
        "-f", "null",
        "-",
    ]
    head_err = _run_blackdetect_edge_probe(head_cmd, timeout_sec=timeout_sec)
    if head_err:
        for m in _BLACKDETECT_EDGE_RE.finditer(head_err):
            b_start = float(m.group("start"))
            b_end = float(m.group("end"))
            b_dur = float(m.group("dur"))
            if b_start <= VIDEO_BLACK_EDGE_ATTACH_TOL_SEC and b_dur <= float(max_trim_sec):
                head_trim = min(float(max_trim_sec), max(head_trim, b_end + float(safety_pad_sec)))

    tail_trim = 0.0
    tail_seek = max(0.0, dur_f - win)
    tail_dur = max(0.05, dur_f - tail_seek)
    tail_cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-nostats",
        "-ss", f"{tail_seek:.3f}",
        "-i", str(p),
        "-vf", vf_detect,
        "-an",
        "-f", "null",
        "-",
    ]
    tail_err = _run_blackdetect_edge_probe(tail_cmd, timeout_sec=timeout_sec)
    if tail_err:
        for m in _BLACKDETECT_EDGE_RE.finditer(tail_err):
            b_start = float(m.group("start"))
            b_end = float(m.group("end"))
            b_dur = float(m.group("dur"))
            if b_end >= (tail_dur - VIDEO_BLACK_EDGE_ATTACH_TOL_SEC) and b_dur <= float(max_trim_sec):
                tail_span = max(b_dur, tail_dur - b_start)
                tail_trim = min(float(max_trim_sec), max(tail_trim, tail_span + float(safety_pad_sec)))

    if head_trim <= 0.0 and tail_trim <= 0.0:
        return (0.0, 0.0)

    if (dur_f - head_trim - tail_trim) < float(min_clean_dur_sec):
        return (0.0, 0.0)

    return (round(head_trim, 4), round(tail_trim, 4))


_SIGNALSTATS_PTS_RE = re.compile(r"pts_time:(-?\d+(?:\.\d+)?)")
_SIGNALSTATS_KV_RE = re.compile(r"lavfi\.signalstats\.(YAVG|YMIN|YMAX|YLOW|YHIGH)=([0-9.]+)")


def is_signalstats_frame_dead(
    yavg: float,
    ylow: float,
    yhigh: float,
    ymin: float,
    ymax: float,
) -> bool:
    """
    v4.9.8 Universal Dead/Blank Frame Detector (catches BOTH pure black AND uniform dark-brown/solid screens):
    - Pure uniform/solid screen of any luminance: (yhigh - ylow) <= 3.0 and (ymax - ymin) <= 6.0
    - Dark blank screen (black #000, dark obsidian #080b11, dark brown #140c08 / #211511 even with subtle vignette/grain):
      yavg <= 56.0 and (yhigh - ylow) <= 10.0 and (ymax - ymin) <= 24.0
    """
    spread_10_90 = max(0.0, float(yhigh) - float(ylow))
    spread_full = max(0.0, float(ymax) - float(ymin))
    if spread_10_90 <= 3.0 and spread_full <= 6.0:
        return True
    if float(yavg) <= 56.0 and spread_10_90 <= 10.0 and spread_full <= 24.0:
        return True
    return False


def _parse_signalstats_frames(stderr_text: str) -> list[dict[str, float | bool]]:
    frames: list[dict[str, float | bool]] = []
    cur: dict[str, float] | None = None

    def _flush() -> None:
        nonlocal cur
        if cur is not None and "t" in cur and "YAVG" in cur:
            yavg = cur.get("YAVG", 0.0)
            ylow = cur.get("YLOW", yavg)
            yhigh = cur.get("YHIGH", yavg)
            ymin = cur.get("YMIN", ylow)
            ymax = cur.get("YMAX", yhigh)
            frames.append({
                "t": cur["t"],
                "yavg": yavg,
                "spread": max(0.0, yhigh - ylow),
                "dead": is_signalstats_frame_dead(yavg, ylow, yhigh, ymin, ymax),
            })
        cur = None

    for line in (stderr_text or "").splitlines():
        m_pts = _SIGNALSTATS_PTS_RE.search(line)
        if m_pts:
            _flush()
            cur = {"t": float(m_pts.group(1))}
            continue
        if cur is not None:
            m_kv = _SIGNALSTATS_KV_RE.search(line)
            if m_kv:
                cur[m_kv.group(1)] = float(m_kv.group(2))
    _flush()
    return frames


def detect_video_dead_frame_bounds(
    video_path: Path | str,
    ffmpeg_bin: str,
    clip_duration_sec: float,
    *,
    head_scan_sec: float = 4.0,
    tail_scan_sec: float = 4.5,
    timeout_sec: float = 12.0,
) -> tuple[float, float]:
    """
    v4.9.8: Finds (first_alive_sec, last_alive_sec) via fast downscaled signalstats scan.
    - Guarantees chapter_pause lead-ins NEVER freeze on an empty pre-reveal frame 0.
    - Guarantees tpad=stop_mode=clone ALWAYS holds the last populated/full frame (never a
      dark-brown or black faded-out tail).
    - Uses TemporaryFile stderr + DEVNULL stdout/stdin (0 pipe-deadlock risk).
    """
    dur_f = float(clip_duration_sec or 0.0)
    if not math.isfinite(dur_f) or dur_f < 0.8:
        return (0.0, max(0.0, dur_f))

    p = Path(video_path)
    if not p.is_file():
        return (0.0, dur_f)

    first_alive_sec = 0.0
    last_alive_sec = dur_f

    # 1) Head scan (first ~4s at 4 fps) -> detect pre-reveal blank/dark-brown opening frames
    # v5.0.6: Scan up to min(head_scan_sec, dur_f - 0.4, dur_f * 0.72) so 2.0s-3.5s dead heads
    # even on compact 4s-5s clips reliably reach `first_alive_sec`.
    h_win = max(0.5, min(float(head_scan_sec), max(0.5, dur_f - 0.4), dur_f * 0.72))
    head_cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-nostats",
        "-i", str(p),
        "-t", f"{h_win:.3f}",
        "-vf", "fps=4,scale=160:90,signalstats,metadata=mode=print",
        "-an",
        "-f", "null",
        "-",
    ]
    head_frames = _parse_signalstats_frames(_run_blackdetect_edge_probe(head_cmd, timeout_sec=timeout_sec))
    if head_frames and bool(head_frames[0]["dead"]):
        max_head_cap = max(0.0, dur_f - 0.6)
        for fr in head_frames:
            if not bool(fr["dead"]):
                first_alive_sec = min(max_head_cap, max(0.0, float(fr["t"])))
                break

    # 2) Tail scan (last ~4.5s at 4 fps) -> detect early fade-out / dead dark-brown tail frames
    t_win = max(0.6, min(float(tail_scan_sec), dur_f * 0.48))
    tail_seek = max(0.0, dur_f - t_win)
    tail_cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-nostats",
        "-ss", f"{tail_seek:.3f}",
        "-i", str(p),
        "-vf", "fps=4,scale=160:90,signalstats,metadata=mode=print",
        "-an",
        "-f", "null",
        "-",
    ]
    tail_frames = _parse_signalstats_frames(_run_blackdetect_edge_probe(tail_cmd, timeout_sec=timeout_sec))
    if tail_frames and bool(tail_frames[-1]["dead"]):
        for fr in reversed(tail_frames):
            if not bool(fr["dead"]):
                cand_end = tail_seek + float(fr["t"])
                # Keep a small safety guard (0.08s earlier if still alive) and require >= 0.8s usable clip
                if cand_end >= max(0.8, first_alive_sec + 0.5):
                    last_alive_sec = min(dur_f, max(0.8, cand_end - 0.05))
                break

    return (round(first_alive_sec, 4), round(last_alive_sec, 4))


CHAPTER_PAUSE_DEAD_HEAD_THRESHOLD_SEC = 0.20


def resolve_chapter_pause_alive_head(
    video_path: Path | str,
    ffmpeg_bin: str,
    raw_dur: float,
    *,
    trim_start: float = 0.0,
    eff_in_dur: float | None = None,
    is_chapter_start: bool = False,
    chapter_pause_frames: int = 0,
    alive_head_sec: float | None = None,
    dead_head_threshold_sec: float = CHAPTER_PAUSE_DEAD_HEAD_THRESHOLD_SEC,
    min_usable_dur_sec: float = 0.8,
) -> dict[str, float | bool]:
    """
    v5.0.6 Chapter-Pause First-Alive-Frame Lock:
    When a chapter-start scene (`is_chapter_start=True` and `chapter_pause_frames > 0`)
    has a blank/dark-brown dead opening tail (`first_alive_sec > 0.20s`), NEVER freeze
    `t = 0.0` during the chapter pause:
      1. Lock the chapter-pause lead-in hold strictly to `first_alive_sec`.
      2. Advance `trim_start` past the dead opening tail (when >= `min_usable_dur_sec` remains)
         so the transition from chapter pause into active playback starts immediately on
         live visuals with zero jump back to blank brown!
    """
    dur_f = max(0.0, float(raw_dur or 0.0))
    cur_trim = max(0.0, float(trim_start or 0.0))
    cur_eff = max(0.05, float(eff_in_dur)) if eff_in_dur is not None else max(0.05, dur_f - cur_trim)

    detected_head = (
        float(alive_head_sec)
        if alive_head_sec is not None
        else float(detect_video_dead_frame_bounds(video_path, ffmpeg_bin, dur_f)[0])
    )
    first_alive = max(cur_trim, detected_head)
    has_chapter_pause = bool(is_chapter_start) and int(chapter_pause_frames or 0) > 0
    dead_offset = max(0.0, first_alive - cur_trim)

    if has_chapter_pause and first_alive > float(dead_head_threshold_sec) and dead_offset > 0.05:
        if cur_eff - dead_offset >= float(min_usable_dur_sec):
            new_trim = round(first_alive, 4)
            new_eff = round(max(float(min_usable_dur_sec), cur_eff - dead_offset), 4)
            return {
                "first_alive_sec": round(first_alive, 4),
                "trim_start": new_trim,
                "eff_in_dur": new_eff,
                "lead_seek_sec": new_trim,
                "lead_pick_offset_sec": 0.0,
                "skipped_dead_head_sec": round(dead_offset, 4),
                "locked_alive_head": True,
            }
        safe_lead = round(min(max(cur_trim, dur_f - 0.1), first_alive), 4)
        return {
            "first_alive_sec": round(first_alive, 4),
            "trim_start": round(cur_trim, 4),
            "eff_in_dur": round(cur_eff, 4),
            "lead_seek_sec": safe_lead,
            "lead_pick_offset_sec": round(max(0.0, safe_lead - cur_trim), 4),
            "skipped_dead_head_sec": 0.0,
            "locked_alive_head": True,
        }

    return {
        "first_alive_sec": round(first_alive, 4),
        "trim_start": round(cur_trim, 4),
        "eff_in_dur": round(cur_eff, 4),
        "lead_seek_sec": round(first_alive, 4),
        "lead_pick_offset_sec": round(max(0.0, first_alive - cur_trim), 4),
        "skipped_dead_head_sec": 0.0,
        "locked_alive_head": False,
    }


def prepare_video_scene(
    scene_meta: dict,
    ffmpeg_bin: str,
    ffprobe_bin: str,
    fps: int,
    zoom_speed: float,
    threads_per_worker: int,
) -> dict:
    """
    Standardizes and fits a video/motion scene (1 or more clips) into an exact frame-count
    1920x1080 @ 30fps CFR yuv420p mezzanine clip so downstream Body & Dissolve segments
    combine video <-> image <-> motion with zero frame drift.
    v4.2-G: If `chapter_pause_frames > 0`, prepends a seamless `1.04 -> 1.00` ease-out
    2560x1440 Lanczos-supersampled Ken Burns lead-in from the clip's first populated frame for exact
    `chapter_pause_frames` (landing at exact `1.000x` at `t = P` with zero 1-frame jump),
    then launches the original MP4 clip frame-synced at `t = P` right as narration enters!
    v4.7.5 + v4.9.8: Automatically detects & trims brief black/dark-brown dead head/tail edges on
    external video AND motion_graphic clips so `chapter_pause` never freezes an empty screen and
    `tpad=stop_mode=clone` always clones the last populated frame while preserving exact
    `target_frames` (`0.0000s` Zero-Drift).
    """
    clips: list[dict] = scene_meta["video_clips"]
    target_frames: int = scene_meta["l_frames"]
    lead_in_frames: int = max(0, min(target_frames - 1, int(scene_meta.get("chapter_pause_frames") or 0)))
    content_target_frames: int = max(1, target_frames - lead_in_frames)
    content_target_sec: float = content_target_frames / float(fps)
    fit_mode: str = scene_meta["video_fit_mode"]
    prep_out: Path = scene_meta["prepared_video_path"]
    media_type = str(scene_meta.get("media_type") or "").strip().lower()
    should_trim_black_edges = media_type != "motion_graphic"

    is_chapter_start_flag: bool = (
        bool(scene_meta.get("is_chapter_start"))
        if scene_meta.get("is_chapter_start") is not None
        else (lead_in_frames > 0)
    )

    # Measure effective duration of each sub-clip
    clip_infos: list[dict] = []
    source_dur = 0.0
    for clip_idx, cl in enumerate(clips):
        cl_path: Path = cl["path"]
        raw_dur = probe_media_duration(ffprobe_bin, cl_path)
        trim_start = max(0.0, float(cl.get("trimStartSec") or 0.0))
        if trim_start >= raw_dur - 0.05:
            trim_start = 0.0
        avail = max(0.05, raw_dur - trim_start)
        req_dur = cl.get("durationSec")
        eff_in_dur = min(avail, float(req_dur)) if (req_dur is not None and float(req_dur) > 0.05) else avail

        edge_head_trim = 0.0
        edge_tail_trim = 0.0
        first_alive_sec = trim_start
        lead_seek_sec = trim_start
        lead_pick_offset_sec = 0.0
        if should_trim_black_edges and cl_path.suffix.lower() in VIDEO_BLACK_EDGE_EXTS:
            h_trim, t_trim = detect_video_black_edges(
                video_path=cl_path,
                ffmpeg_bin=ffmpeg_bin,
                ffprobe_bin=ffprobe_bin,
                clip_duration_sec=raw_dur,
            )
            if h_trim > 0.0 and trim_start < h_trim:
                extra_head = h_trim - trim_start
                if eff_in_dur - extra_head >= VIDEO_BLACK_EDGE_MIN_CLEAN_DUR_SEC:
                    trim_start = h_trim
                    eff_in_dur = max(0.05, eff_in_dur - extra_head)
                    edge_head_trim = h_trim
            if t_trim > 0.0:
                clip_end_pos = trim_start + eff_in_dur
                clean_end_cap = max(0.0, raw_dur - t_trim)
                if clip_end_pos > clean_end_cap:
                    extra_tail = clip_end_pos - clean_end_cap
                    if eff_in_dur - extra_tail >= VIDEO_BLACK_EDGE_MIN_CLEAN_DUR_SEC:
                        eff_in_dur = max(0.05, eff_in_dur - extra_tail)
                        edge_tail_trim = t_trim

        # v4.9.8 + v5.0.6: Universal dead/solid dark-brown head & tail guard (covers BOTH video & motion_graphic)
        if cl_path.suffix.lower() in VIDEO_BLACK_EDGE_EXTS and raw_dur >= 1.2:
            alive_head, alive_tail = detect_video_dead_frame_bounds(
                video_path=cl_path,
                ffmpeg_bin=ffmpeg_bin,
                clip_duration_sec=raw_dur,
            )
            if alive_tail < raw_dur - 0.15:
                clip_end_pos = trim_start + eff_in_dur
                if clip_end_pos > alive_tail:
                    extra_dead_tail = clip_end_pos - alive_tail
                    if eff_in_dur - extra_dead_tail >= 0.8:
                        eff_in_dur = max(0.8, eff_in_dur - extra_dead_tail)
                        edge_tail_trim = max(edge_tail_trim, round(raw_dur - alive_tail, 4))

            # v5.0.6: Chapter-pause first-alive-frame lock — skip dead dark-brown opening head (> 0.20s)
            # and hold first alive frame across chapter_pause so blank frame 0 is NEVER frozen!
            head_lock = resolve_chapter_pause_alive_head(
                video_path=cl_path,
                ffmpeg_bin=ffmpeg_bin,
                raw_dur=raw_dur,
                trim_start=trim_start,
                eff_in_dur=eff_in_dur,
                is_chapter_start=(clip_idx == 0 and is_chapter_start_flag),
                chapter_pause_frames=(lead_in_frames if clip_idx == 0 else 0),
                alive_head_sec=alive_head,
            )
            first_alive_sec = float(head_lock["first_alive_sec"])
            trim_start = float(head_lock["trim_start"])
            eff_in_dur = float(head_lock["eff_in_dur"])
            lead_seek_sec = float(head_lock["lead_seek_sec"])
            lead_pick_offset_sec = float(head_lock["lead_pick_offset_sec"])
            if bool(head_lock["locked_alive_head"]):
                skipped_sec = float(head_lock["skipped_dead_head_sec"])
                if skipped_sec > 0.0:
                    edge_head_trim = max(edge_head_trim, skipped_sec)
                print(
                    f"  [CHAPTER_PAUSE_ALIVE_LOCK] Sahne {scene_meta.get('scene_num')}: "
                    f"olu acilis ({first_alive_sec:.2f}s) tespit edildi; "
                    f"bolum nefesi ilk canli kareye (t={lead_seek_sec:.2f}s, atlanan={skipped_sec:.2f}s) kilitlendi.",
                    flush=True,
                )

        speed = float(cl.get("speed") or 1.0)
        speed = max(0.25, min(4.0, speed))
        eff_out_dur = eff_in_dur / speed
        clip_infos.append({
            "path": cl_path,
            "trim_start": trim_start,
            "first_alive_sec": first_alive_sec,
            "lead_seek_sec": lead_seek_sec,
            "lead_pick_offset_sec": lead_pick_offset_sec,
            "eff_in_dur": eff_in_dur,
            "speed": speed,
            "eff_out_dur": eff_out_dur,
            "black_edge_head_trim": edge_head_trim,
            "black_edge_tail_trim": edge_tail_trim,
        })
        source_dur += eff_out_dur

    source_dur = max(0.05, source_dur)
    ratio = content_target_sec / source_dur
    gap_sec = max(0.0, content_target_sec - source_dur)
    natural_speed_ratio = source_dur / max(0.05, content_target_sec)

    # v4.0-A Smooth Video Policy (0-Loop & 0-Judder):
    # - motion_graphic MP4 clips NEVER get slow_mo (clean last-frame tpad if slightly short).
    # - Stock/archive/AI video clips NEVER get juddery heavy slow-mo (speed < 0.88x):
    #   * Case A (gap <= 1.0s AND clip_dur/target_dur >= 0.88): silky gentle slow-mo (>= 0.88x).
    #   * Case B (short clip: gap > 1.0s OR ratio < 0.88): play at 1.0x full natural speed
    #     (play_dur = max(0.5, clip_dur - 0.12) avoiding corrupt/black final frame), then
    #     seamlessly continue the last clean frame with a gentle 1.00 -> 1.08 Ken Burns zoom
    #     for exact remaining frames (0.000s cumulative drift!).
    if source_dur >= content_target_sec - 0.02:
        strategy = "trim"
    elif media_type == "motion_graphic":
        strategy = "motion_tpad"
    elif (
        fit_mode != "hold_zoom"
        and gap_sec <= VIDEO_GENTLE_SLOWMO_MAX_GAP_SEC + 1e-6
        and natural_speed_ratio >= VIDEO_GENTLE_SLOWMO_MIN_SPEED - 1e-6
    ):
        strategy = "gentle_slow_mo"
    else:
        strategy = "natural_ken_burns_tail"

    # Common 1080p CFR standardization filter mandated by v2 spec
    std_norm = (
        f"scale=1920:1080:force_original_aspect_ratio=increase,"
        f"crop=1920:1080,fps={fps},setpts=N/({fps}*TB),setsar=1,format=yuv420p"
    )

    input_args: list[str] = []
    filter_parts: list[str] = []
    stream_labels: list[str] = []
    in_idx = 0
    for ci in clip_infos:
        if ci["trim_start"] > 0.001:
            input_args.extend(["-ss", f"{ci['trim_start']:.4f}"])
        input_args.extend(["-t", f"{ci['eff_in_dur']:.4f}", "-i", str(ci["path"])])
        lbl = f"vc{in_idx}"
        speed_f = f"setpts=(PTS-STARTPTS)/{ci['speed']:.6f}," if abs(ci["speed"] - 1.0) > 1e-4 else ""
        filter_parts.append(f"[{in_idx}:v]{speed_f}{std_norm}[{lbl}]")
        stream_labels.append(f"[{lbl}]")
        in_idx += 1

    if len(stream_labels) == 1:
        filter_parts.append(f"{stream_labels[0]}null[vcat]")
    else:
        filter_parts.append(f"{''.join(stream_labels)}concat=n={len(stream_labels)}:v=1:a=0[vcat]")

    # v4.4-A: When cv2 or PIL is available, render MP4 lead-in & Ken Burns tail with true
    # 0.001px floating-point sub-pixel warpAffine/Image.AFFINE (zero integer-step jitter).
    subpixel_backend = detect_subpixel_camera_backend()
    use_raw_subpixel_mp4 = subpixel_backend in ("cv2", "pil")
    temp_subpx_files: list[Path] = []
    intermediate_enc = [
        "-c:v", "libx264",
        "-crf", "12",
        "-preset", "ultrafast",
        "-tune", "fastdecode",
        "-pix_fmt", "yuv420p",
    ]

    try:
        # v4.2-G / v4.4-A / v4.9.6 / v4.9.8:
        # - For motion_graphic / custom_html scenes: NEVER freeze an empty pre-reveal frame 0
        #   during chapter_pause (19:53-19:56 fix!) — select the first populated/alive frame
        #   (`lead_pick_frame`) at pure 1.000x scale so the viewer always sees rich visual content.
        # - For natural stock/AI videos: seamless 1.04 -> 1.00 ease-out Ken Burns lead-in from
        #   first populated/alive frame.
        content_in_lbl = "vcat"
        content_out_lbl = "vfinal"
        if lead_in_frames > 0:
            content_in_lbl = "vcontent_in"
            content_out_lbl = "vcontent_raw"
            first_ci = clip_infos[0] if clip_infos else None
            lead_offset_sec = 0.0
            if first_ci is not None:
                lead_offset_sec = max(
                    0.0,
                    float(
                        first_ci.get(
                            "lead_pick_offset_sec",
                            float(first_ci.get("first_alive_sec", first_ci["trim_start"]))
                            - float(first_ci["trim_start"]),
                        )
                    ),
                )
            max_pick_frame = max(0, int(round(max(0.0, source_dur - 0.1) * fps)))
            lead_pick_frame = max(0, min(max_pick_frame, int(round(lead_offset_sec * fps))))

            if media_type == "motion_graphic" or is_motion_or_custom_html_scene(scene_meta):
                filter_parts.append("[vcat]split=2[vlead_src][vcontent_in]")
                pad_lead = max(0, lead_in_frames - 1)
                filter_parts.append(
                    f"[vlead_src]trim=start_frame={lead_pick_frame}:end_frame={lead_pick_frame + 1},setpts=PTS-STARTPTS,"
                    f"tpad=stop_mode=clone:stop={pad_lead},"
                    f"trim=start_frame=0:end_frame={lead_in_frames},"
                    f"setpts=N/({fps}*TB),setsar=1,format=yuv420p[vlead]"
                )
            elif use_raw_subpixel_mp4 and first_ci is not None:
                lead_png = prep_out.with_suffix(".lead0.png")
                lead_mp4 = prep_out.with_suffix(".lead_subpx.mp4")
                temp_subpx_files.extend([lead_png, lead_mp4])
                ext_cmd = [
                    ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                ]
                lead_seek_sec = max(
                    float(first_ci["trim_start"]),
                    float(first_ci.get("lead_seek_sec", first_ci.get("first_alive_sec", 0.0))),
                )
                if lead_seek_sec > 0.001:
                    ext_cmd.extend(["-ss", f"{lead_seek_sec:.4f}"])
                ext_cmd.extend([
                    "-i", str(first_ci["path"]),
                    "-vf", f"scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1",
                    "-frames:v", "1",
                    str(lead_png),
                ])
                run_cmd(ext_cmd, f"Sub-pixel lead-in kare cikarma (Sahne {scene_meta['scene_num']})")
                lead_delta = max(0.005, float(VIDEO_CHAPTER_LEAD_IN_ZOOM) - 1.0)
                lead_denom = max(1, int(lead_in_frames) - 1)

                def _lead_pose_fn(f_idx: int, _d=lead_delta, _den=lead_denom) -> tuple[float, float, float]:
                    rem = max(0.0, min(1.0, 1.0 - (f_idx / float(_den))))
                    return (1.0 + _d * rem * rem, 0.5, 0.5)

                render_subpixel_camera_clip(
                    img_path=lead_png,
                    out_path=lead_mp4,
                    motion="zoom_out",
                    seg_frames=lead_in_frames,
                    pose0=(float(VIDEO_CHAPTER_LEAD_IN_ZOOM), 0.5, 0.5),
                    pose1=(1.0, 0.5, 0.5),
                    fps=fps,
                    ffmpeg_bin=ffmpeg_bin,
                    enc_args=intermediate_enc,
                    threads=threads_per_worker,
                    backend=subpixel_backend,
                    pose_fn=_lead_pose_fn,
                )
                lead_in_idx = in_idx
                input_args.extend(["-i", str(lead_mp4)])
                in_idx += 1
                filter_parts.append("[vcat]null[vcontent_in]")
                filter_parts.append(f"[{lead_in_idx}:v]setpts=N/({fps}*TB),setsar=1,format=yuv420p[vlead]")
            else:
                filter_parts.append("[vcat]split=2[vlead_src][vcontent_in]")
                lead_z_expr = build_mp4_lead_in_zoom_expr(lead_in_frames, VIDEO_CHAPTER_LEAD_IN_ZOOM)
                ss_w = COMPOUND_ZOOMPAN_SUPERSAMPLE_W
                ss_h = COMPOUND_ZOOMPAN_SUPERSAMPLE_H
                filter_parts.append(
                    f"[vlead_src]trim=start_frame={lead_pick_frame}:end_frame={lead_pick_frame + 1},setpts=PTS-STARTPTS,"
                    f"scale={ss_w}:{ss_h}:flags=lanczos,setsar=1,"
                    f"zoompan=z='{lead_z_expr}':"
                    f"x='clip((iw-iw/zoom)*0.5000,0,iw-iw/zoom)':"
                    f"y='clip((ih-ih/zoom)*0.5000,0,ih-ih/zoom)':"
                    f"d={lead_in_frames}:s={ss_w}x{ss_h}:fps={fps},"
                    f"scale=1920:1080:flags=lanczos,setpts=N/({fps}*TB),setsar=1,format=yuv420p[vlead]"
                )

        # Apply duration fit to `[content_in_lbl]` -> `[content_out_lbl]`
        effective_slow_factor = 1.0
        effective_active_dur = min(content_target_sec, source_dur)
        tail_frames_used = 0

        if strategy == "gentle_slow_mo":
            max_gentle_pts = 1.0 / VIDEO_GENTLE_SLOWMO_MIN_SPEED
            slow_factor = min(max_gentle_pts, max(1.0, ratio))
            effective_slow_factor = slow_factor
            effective_active_dur = min(content_target_sec, source_dur * slow_factor)
            filter_parts.append(
                f"[{content_in_lbl}]setpts=({slow_factor:.6f})*PTS,fps={fps},setpts=N/({fps}*TB),"
                f"tpad=stop_mode=clone:stop={fps},setpts=N/({fps}*TB),setsar=1,format=yuv420p[{content_out_lbl}]"
            )
        elif strategy == "motion_tpad":
            # v4.9.8: Zero-judder clean last POPULATED frame hold for HTML motion_graphic clips (dead tail already trimmed!)
            src_frames = max(1, min(content_target_frames, int(round(source_dur * fps))))
            tail_frames_used = max(0, content_target_frames - src_frames)
            pad_frames = max(fps, tail_frames_used + fps)
            effective_active_dur = min(content_target_sec, source_dur)
            filter_parts.append(
                f"[{content_in_lbl}]tpad=stop_mode=clone:stop={pad_frames},setpts=N/({fps}*TB),setsar=1,format=yuv420p[{content_out_lbl}]"
            )
        elif strategy == "natural_ken_burns_tail":
            # Play video at 1.0x natural fluid speed (trimming final 0.12s guard against corrupt/black frame),
            # then seamlessly continue the last clean frame with a gentle 1.00 -> 1.08 sub-pixel Ken Burns zoom!
            play_dur = min(source_dur, max(0.5, source_dur - VIDEO_TAIL_TRIM_SAFE_SEC))
            play_frames = max(1, min(content_target_frames - 1, int(round(play_dur * fps))))
            tail_frames = max(1, content_target_frames - play_frames)
            tail_frames_used = tail_frames
            effective_slow_factor = 1.0
            effective_active_dur = play_frames / float(fps)

            if use_raw_subpixel_mp4 and clip_infos:
                tail_png = prep_out.with_suffix(".tail0.png")
                tail_mp4 = prep_out.with_suffix(".tail_subpx.mp4")
                temp_subpx_files.extend([tail_png, tail_mp4])
                # Extract the exact last clean frame of the concatenated clip sequence
                tail_in_args: list[str] = []
                tail_fc_parts: list[str] = []
                tail_lbls: list[str] = []
                for t_idx, ci in enumerate(clip_infos):
                    if ci["trim_start"] > 0.001:
                        tail_in_args.extend(["-ss", f"{ci['trim_start']:.4f}"])
                    tail_in_args.extend(["-t", f"{ci['eff_in_dur']:.4f}", "-i", str(ci["path"])])
                    t_spd = f"setpts=(PTS-STARTPTS)/{ci['speed']:.6f}," if abs(ci["speed"] - 1.0) > 1e-4 else ""
                    tail_fc_parts.append(f"[{t_idx}:v]{t_spd}{std_norm}[tc{t_idx}]")
                    tail_lbls.append(f"[tc{t_idx}]")
                if len(tail_lbls) == 1:
                    tail_fc_parts.append(f"{tail_lbls[0]}null[tcat]")
                else:
                    tail_fc_parts.append(f"{''.join(tail_lbls)}concat=n={len(tail_lbls)}:v=1:a=0[tcat]")
                tail_fc_parts.append(
                    f"[tcat]tpad=stop_mode=clone:stop={fps},"
                    f"trim=start_frame={play_frames - 1}:end_frame={play_frames},setpts=PTS-STARTPTS[tframe]"
                )
                ext_tail_cmd = [
                    ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    *tail_in_args,
                    "-filter_complex", ";".join(tail_fc_parts),
                    "-map", "[tframe]",
                    "-frames:v", "1",
                    str(tail_png),
                ]
                run_cmd(ext_tail_cmd, f"Sub-pixel kuyruk kare cikarma (Sahne {scene_meta['scene_num']})")
                render_subpixel_camera_clip(
                    img_path=tail_png,
                    out_path=tail_mp4,
                    motion="zoom_in",
                    seg_frames=tail_frames,
                    pose0=(1.0, 0.5, 0.5),
                    pose1=(float(VIDEO_KEN_BURNS_TAIL_ZOOM), 0.5, 0.5),
                    fps=fps,
                    ffmpeg_bin=ffmpeg_bin,
                    enc_args=intermediate_enc,
                    threads=threads_per_worker,
                    backend=subpixel_backend,
                )
                tail_in_idx = in_idx
                input_args.extend(["-i", str(tail_mp4)])
                in_idx += 1
                filter_parts.append(
                    f"[{content_in_lbl}]tpad=stop_mode=clone:stop={fps},trim=end_frame={play_frames},"
                    f"setpts=N/({fps}*TB)[vplay]"
                )
                filter_parts.append(f"[{tail_in_idx}:v]setpts=N/({fps}*TB),setsar=1,format=yuv420p[vtail]")
                filter_parts.append(
                    f"[vplay][vtail]concat=n=2:v=1:a=0,setpts=N/({fps}*TB),setsar=1,format=yuv420p[{content_out_lbl}]"
                )
            else:
                zoom_delta = max(0.02, VIDEO_KEN_BURNS_TAIL_ZOOM - 1.0)
                denom = max(1, tail_frames - 1)
                z_expr = f"(1.000000+({zoom_delta:.6f})*clip(on/{denom},0,1))"
                ss_w = COMPOUND_ZOOMPAN_SUPERSAMPLE_W
                ss_h = COMPOUND_ZOOMPAN_SUPERSAMPLE_H

                # Safety tpad before trimming ensures play_frames is always available even with slight VFR/header rounding
                filter_parts.append(
                    f"[{content_in_lbl}]tpad=stop_mode=clone:stop={fps},trim=end_frame={play_frames},"
                    f"setpts=N/({fps}*TB),split=2[vplay][vtail_src]"
                )
                filter_parts.append(
                    f"[vtail_src]trim=start_frame={play_frames - 1}:end_frame={play_frames},"
                    f"setpts=PTS-STARTPTS,"
                    f"scale={ss_w}:{ss_h}:flags=lanczos,setsar=1,"
                    f"zoompan=z='{z_expr}':"
                    f"x='clip((iw-iw/zoom)*0.5000,0,iw-iw/zoom)':"
                    f"y='clip((ih-ih/zoom)*0.5000,0,ih-ih/zoom)':"
                    f"d={tail_frames}:s={ss_w}x{ss_h}:fps={fps},"
                    f"scale=1920:1080:flags=lanczos,setpts=N/({fps}*TB),setsar=1,format=yuv420p[vtail]"
                )
                filter_parts.append(
                    f"[vplay][vtail]concat=n=2:v=1:a=0,setpts=N/({fps}*TB),setsar=1,format=yuv420p[{content_out_lbl}]"
                )
        else:
            # trim: add 1s clone safety pad in case source rounding is 1 frame shy
            effective_active_dur = content_target_sec
            filter_parts.append(
                f"[{content_in_lbl}]tpad=stop_mode=clone:stop={fps},setpts=N/({fps}*TB),setsar=1,format=yuv420p[{content_out_lbl}]"
            )

        if lead_in_frames > 0:
            filter_parts.append(
                f"[{content_out_lbl}]trim=end_frame={content_target_frames},"
                f"setpts=N/({fps}*TB),setsar=1,format=yuv420p[vcontent_fit]"
            )
            filter_parts.append(
                f"[vlead][vcontent_fit]concat=n=2:v=1:a=0,setpts=N/({fps}*TB),setsar=1,format=yuv420p[vfinal]"
            )

        # v5.2.5: Keep prepared 1080p CFR video clips clean here — atmosphere VFX layers
        # are applied uniformly in `render_segment_job` for ALL scene types (photo, motion_graphic,
        # stock_video, ai_video, and chapter-start slices) so VFX is never skipped or double-baked.
        vout_map_label = "[vfinal]"
        fc = ";".join(filter_parts)
        cmd = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-threads", str(threads_per_worker),
            *input_args,
            "-filter_complex", fc,
            "-map", vout_map_label,
            "-frames:v", str(target_frames),
            "-r", str(fps),
            "-vsync", "cfr",
            "-c:v", "libx264",
            "-crf", "12",
            "-preset", "ultrafast",
            "-tune", "fastdecode",
            "-pix_fmt", "yuv420p",
            "-video_track_timescale", "30000",
            "-an",
            str(prep_out),
        ]
        strategy_tag = f"lead_in+{strategy}" if lead_in_frames > 0 else strategy
        run_cmd(cmd, f"Video hazirlama (Sahne {scene_meta['scene_num']}: {strategy_tag})")
    finally:
        for tmp_f in temp_subpx_files:
            try:
                if tmp_f.exists():
                    tmp_f.unlink()
            except OSError:
                pass

    scene_meta["fit_strategy_used"] = strategy_tag
    scene_meta["chapter_lead_in_frames"] = lead_in_frames
    scene_meta["effective_video_speed"] = 1.0 / max(0.5, effective_slow_factor)
    scene_meta["effective_active_video_dur"] = effective_active_dur
    scene_meta["ken_burns_tail_frames"] = tail_frames_used
    scene_meta["ken_burns_tail_sec"] = tail_frames_used / float(fps)
    scene_meta["effective_clip_infos"] = clip_infos
    return scene_meta


def render_segment_job(
    job: dict,
    ffmpeg_bin: str,
    base_dir: Path,
    fps: int,
    enc_args: list[str],
    threads_per_worker: int,
) -> dict:
    kind = job["kind"]
    seg_frames = job["frames"]
    out_path: Path = job["out_path"]
    t0_sec: float = job["t0_sec"]
    overlay_suffix = build_overlay_suffix(
        t0_sec,
        job["rel_sub_ass"],
        job["rel_chap_ass"],
        job.get("rel_kinetic_ass"),
    )
    subpixel_backend = detect_subpixel_camera_backend()
    use_raw_subpixel = subpixel_backend in ("cv2", "pil")

    a_mood_filter = str(job.get("a_mood_filter") or "").strip()
    b_mood_filter = str(job.get("b_mood_filter") or "").strip()
    a_mood_suffix = f",{a_mood_filter}" if a_mood_filter else ""
    b_mood_suffix = f",{b_mood_filter}" if b_mood_filter else ""

    if kind == "body":
        if not job["a_is_video"] and use_raw_subpixel:
            render_subpixel_camera_clip(
                img_path=job["a_img_path"],
                out_path=out_path,
                motion=str(job.get("a_camera_motion") or job.get("camera_motion") or "zoom_in"),
                seg_frames=seg_frames,
                pose0=job["a_pose0"],
                pose1=job["a_pose1"],
                fps=fps,
                start_frame=int(job.get("a_start_f", 0)),
                total_frames=int(job.get("a_total_frames") or seg_frames),
                ffmpeg_bin=ffmpeg_bin,
                enc_args=enc_args,
                threads=threads_per_worker,
                overlay_suffix=overlay_suffix,
                atmo_fx_path=job.get("a_atmo_fx_path"),
                atmo_fx_opacity=float(job.get("a_atmo_fx_opacity") or 0.0),
                atmo_fx_layers=job.get("a_atmo_fx_layers"),
                mood_filter=a_mood_filter,
                cwd=base_dir,
                backend=subpixel_backend,
            )
            return job

        if job["a_is_video"]:
            chain_a = build_video_slice_chain(job["a_start_f"], seg_frames, fps)
            src_a = job["a_video_path"]
        else:
            chain_a = build_photo_camera_chain(
                motion=str(job.get("a_camera_motion") or job.get("camera_motion") or "zoom_in"),
                seg_frames=seg_frames,
                pose0=job["a_pose0"],
                pose1=job["a_pose1"],
                fps=fps,
                start_frame=int(job.get("a_start_f", 0)),
                total_frames=int(job.get("a_total_frames") or seg_frames),
            )
            src_a = job["a_img_path"]

        # v5.2.5: Apply atmosphere VFX layers uniformly across ALL scene types
        # (including motion_graphic, stock_video, ai_video, and chapter-start scenes).
        a_fx_layers = normalize_atmosphere_fx_layers(
            layers=job.get("a_atmo_fx_layers"),
            single_path=job.get("a_atmo_fx_path"),
            single_opacity=float(job.get("a_atmo_fx_opacity") or 0.0),
        )
        body_out_pix = "nv12" if "h264_qsv" in enc_args else "yuv420p"
        if a_fx_layers:
            phase_a = int(job.get("a_start_f", 0)) % atmosphere_fx.FX_TOTAL_FRAMES
            fx_out_lbl, fx_inputs, fx_filters, _ = append_atmosphere_fx_filter_chain(
                base_label="va_yuv",
                fx_layers=a_fx_layers,
                start_input_idx=1,
                phase_frame=phase_a,
                num_frames=seg_frames + 1,
                fps=fps,
                width=1920,
                height=1080,
                label_prefix="fxa",
            )
            fc = ";".join([
                f"[0:v]{chain_a},tpad=stop_mode=clone:stop=1,settb=1/30000,setpts=N/({fps}*TB),format=yuv420p[va_yuv]",
                *fx_filters,
                f"[{fx_out_lbl}]null{a_mood_suffix}{overlay_suffix},setsar=1,fps={fps},format={body_out_pix}[vout]",
            ])
            cmd = [
                ffmpeg_bin,
                "-y",
                "-hide_banner",
                "-loglevel", "error",
                "-threads", str(threads_per_worker),
                "-i", str(src_a),
                *fx_inputs,
                "-filter_complex", fc,
                "-map", "[vout]",
                "-frames:v", str(seg_frames),
                "-r", str(fps),
                "-vsync", "cfr",
                *enc_args,
                "-video_track_timescale", "30000",
                "-an",
                str(out_path),
            ]
        else:
            vf = (
                f"{chain_a},tpad=stop_mode=clone:stop=1,setpts=N/({fps}*TB)"
                f"{a_mood_suffix}{overlay_suffix},setsar=1,fps={fps},format={body_out_pix}"
            )
            cmd = [
                ffmpeg_bin,
                "-y",
                "-hide_banner",
                "-loglevel", "error",
                "-threads", str(threads_per_worker),
                "-i", str(src_a),
                "-vf", vf,
                "-frames:v", str(seg_frames),
                "-r", str(fps),
                "-vsync", "cfr",
                *enc_args,
                "-video_track_timescale", "30000",
                "-an",
                str(out_path),
            ]
        run_cmd(cmd, f"Sahne {job['scene_num']}: {job['label']}", cwd=base_dir)
    else:
        tmp_subpixel_slices: list[Path] = []
        mezz_enc = ["-c:v", "libx264", "-crf", "12", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]
        try:
            a_is_pre_rendered_subpixel = False
            if job["a_is_video"]:
                chain_a = build_video_slice_chain(job["a_start_f"], seg_frames, fps)
                src_a = job["a_video_path"]
            elif use_raw_subpixel:
                slice_a_p = out_path.parent / f".{out_path.stem}_subpx_a.mp4"
                tmp_subpixel_slices.append(slice_a_p)
                render_subpixel_camera_clip(
                    img_path=job["a_img_path"],
                    out_path=slice_a_p,
                    motion=str(job.get("a_camera_motion") or "zoom_in"),
                    seg_frames=seg_frames,
                    pose0=job["a_pose0"],
                    pose1=job["a_pose1"],
                    fps=fps,
                    start_frame=int(job.get("a_start_f", 0)),
                    total_frames=int(job.get("a_total_frames") or seg_frames),
                    ffmpeg_bin=ffmpeg_bin,
                    enc_args=mezz_enc,
                    threads=threads_per_worker,
                    atmo_fx_path=job.get("a_atmo_fx_path"),
                    atmo_fx_opacity=float(job.get("a_atmo_fx_opacity") or 0.0),
                    atmo_fx_layers=job.get("a_atmo_fx_layers"),
                    mood_filter=a_mood_filter,
                    cwd=base_dir,
                    backend=subpixel_backend,
                )
                chain_a = build_video_slice_chain(0, seg_frames, fps)
                src_a = slice_a_p
                a_is_pre_rendered_subpixel = True
            else:
                chain_a = build_photo_camera_chain(
                    motion=str(job.get("a_camera_motion") or "zoom_in"),
                    seg_frames=seg_frames,
                    pose0=job["a_pose0"],
                    pose1=job["a_pose1"],
                    fps=fps,
                    start_frame=int(job.get("a_start_f", 0)),
                    total_frames=int(job.get("a_total_frames") or seg_frames),
                )
                src_a = job["a_img_path"]

            b_is_pre_rendered_subpixel = False
            if job["b_is_video"]:
                chain_b = build_video_slice_chain(job["b_start_f"], seg_frames, fps)
                src_b = job["b_video_path"]
            elif use_raw_subpixel:
                slice_b_p = out_path.parent / f".{out_path.stem}_subpx_b.mp4"
                tmp_subpixel_slices.append(slice_b_p)
                render_subpixel_camera_clip(
                    img_path=job["b_img_path"],
                    out_path=slice_b_p,
                    motion=str(job.get("b_camera_motion") or "zoom_in"),
                    seg_frames=seg_frames,
                    pose0=job["b_pose0"],
                    pose1=job["b_pose1"],
                    fps=fps,
                    start_frame=int(job.get("b_start_f", 0)),
                    total_frames=int(job.get("b_total_frames") or seg_frames),
                    ffmpeg_bin=ffmpeg_bin,
                    enc_args=mezz_enc,
                    threads=threads_per_worker,
                    atmo_fx_path=job.get("b_atmo_fx_path"),
                    atmo_fx_opacity=float(job.get("b_atmo_fx_opacity") or 0.0),
                    atmo_fx_layers=job.get("b_atmo_fx_layers"),
                    mood_filter=b_mood_filter,
                    cwd=base_dir,
                    backend=subpixel_backend,
                )
                chain_b = build_video_slice_chain(0, seg_frames, fps)
                src_b = slice_b_p
                b_is_pre_rendered_subpixel = True
            else:
                chain_b = build_photo_camera_chain(
                    motion=str(job.get("b_camera_motion") or "zoom_in"),
                    seg_frames=seg_frames,
                    pose0=job["b_pose0"],
                    pose1=job["b_pose1"],
                    fps=fps,
                    start_frame=int(job.get("b_start_f", 0)),
                    total_frames=int(job.get("b_total_frames") or seg_frames),
                )
                src_b = job["b_img_path"]

            trans_type = str(job.get("transition") or "fade").strip().lower()
            if trans_type not in ALLOWED_XFADE_TRANSITIONS or trans_type == "cut":
                trans_type = "fade"
            trans_dur = seg_frames / float(fps)

            extra_fx_inputs: list[str] = []
            next_in = 2
            fc_parts: list[str] = []

            a_dissolve_mood = "" if a_is_pre_rendered_subpixel else a_mood_suffix
            b_dissolve_mood = "" if b_is_pre_rendered_subpixel else b_mood_suffix

            # v5.2.5: Only skip when VFX was already baked into a pre-rendered subpixel photo clip;
            # video/motion_graphic slices always composite `a_fx_layers`.
            a_fx_layers = (
                []
                if a_is_pre_rendered_subpixel
                else normalize_atmosphere_fx_layers(
                    layers=job.get("a_atmo_fx_layers"),
                    single_path=job.get("a_atmo_fx_path"),
                    single_opacity=float(job.get("a_atmo_fx_opacity") or 0.0),
                )
            )
            if a_fx_layers:
                phase_a = int(job.get("a_start_f", 0)) % atmosphere_fx.FX_TOTAL_FRAMES
                fc_parts.append(
                    f"[0:v]{chain_a},tpad=stop_mode=clone:stop=1,settb=1/30000,setpts=N/({fps}*TB),format=yuv420p[va_yuv]"
                )
                fxa_out_lbl, fxa_inputs, fxa_filters, next_in = append_atmosphere_fx_filter_chain(
                    base_label="va_yuv",
                    fx_layers=a_fx_layers,
                    start_input_idx=next_in,
                    phase_frame=phase_a,
                    num_frames=seg_frames + 1,
                    fps=fps,
                    width=1920,
                    height=1080,
                    label_prefix="fxa",
                )
                extra_fx_inputs.extend(fxa_inputs)
                fc_parts.extend(fxa_filters)
                fc_parts.append(
                    f"[{fxa_out_lbl}]null{a_dissolve_mood},settb=1/30000,fps={fps},format=yuv420p[va]"
                )
            else:
                fc_parts.append(
                    f"[0:v]{chain_a},tpad=stop_mode=clone:stop=1,setpts=N/({fps}*TB)"
                    f"{a_dissolve_mood},settb=1/30000,fps={fps},format=yuv420p[va]"
                )

            # v5.2.5: Only skip when VFX was already baked into a pre-rendered subpixel photo clip;
            # video/motion_graphic slices always composite `b_fx_layers`.
            b_fx_layers = (
                []
                if b_is_pre_rendered_subpixel
                else normalize_atmosphere_fx_layers(
                    layers=job.get("b_atmo_fx_layers"),
                    single_path=job.get("b_atmo_fx_path"),
                    single_opacity=float(job.get("b_atmo_fx_opacity") or 0.0),
                )
            )
            if b_fx_layers:
                phase_b = int(job.get("b_start_f", 0)) % atmosphere_fx.FX_TOTAL_FRAMES
                fc_parts.append(
                    f"[1:v]{chain_b},tpad=stop_mode=clone:stop=1,settb=1/30000,setpts=N/({fps}*TB),format=yuv420p[vb_yuv]"
                )
                fxb_out_lbl, fxb_inputs, fxb_filters, next_in = append_atmosphere_fx_filter_chain(
                    base_label="vb_yuv",
                    fx_layers=b_fx_layers,
                    start_input_idx=next_in,
                    phase_frame=phase_b,
                    num_frames=seg_frames + 1,
                    fps=fps,
                    width=1920,
                    height=1080,
                    label_prefix="fxb",
                )
                extra_fx_inputs.extend(fxb_inputs)
                fc_parts.extend(fxb_filters)
                fc_parts.append(
                    f"[{fxb_out_lbl}]null{b_dissolve_mood},settb=1/30000,fps={fps},format=yuv420p[vb]"
                )
            else:
                fc_parts.append(
                    f"[1:v]{chain_b},tpad=stop_mode=clone:stop=1,setpts=N/({fps}*TB)"
                    f"{b_dissolve_mood},settb=1/30000,fps={fps},format=yuv420p[vb]"
                )

            xfade_out_pix = "nv12" if "h264_qsv" in enc_args else "yuv420p"
            fc_parts.append(
                f"[va][vb]xfade=transition={trans_type}:duration={trans_dur:.6f}:offset=0"
                f"{overlay_suffix},setsar=1,fps={fps},format={xfade_out_pix}[vout]"
            )
            fc = ";".join(fc_parts)
            cmd = [
                ffmpeg_bin,
                "-y",
                "-hide_banner",
                "-loglevel", "error",
                "-threads", str(threads_per_worker),
                "-i", str(src_a),
                "-i", str(src_b),
                *extra_fx_inputs,
                "-filter_complex", fc,
                "-map", "[vout]",
                "-frames:v", str(seg_frames),
                "-r", str(fps),
                "-vsync", "cfr",
                *enc_args,
                "-video_track_timescale", "30000",
                "-an",
                str(out_path),
            ]
            run_cmd(cmd, f"Gecis {job['label']}", cwd=base_dir)
        finally:
            for sp_tmp in tmp_subpixel_slices:
                try:
                    if sp_tmp.exists():
                        sp_tmp.unlink()
                except OSError:
                    pass

    return job


AUDIO_FALLBACK_CANDIDATES = (
    "input.mp3",
    "input.wav",
    "input.m4a",
    "input.flac",
    "input.aac",
    "input.ogg",
)
SFX_GROUP_SIZE = 16


def resolve_project_narrator_audio(audio_name: str, base_dir: Path) -> Path | None:
    """
    Resolves narrator audio path from timeline.json audioFile, falling back to
    canonical input.* audio files in the project directory if present on disk.
    """
    if audio_name:
        direct = resolve_asset_path(audio_name, base_dir)
        if direct.is_file() and direct.stat().st_size > 0:
            return direct

    for cand_name in AUDIO_FALLBACK_CANDIDATES:
        cand = (base_dir / cand_name).resolve()
        try:
            if cand.is_file() and cand.stat().st_size > 0:
                return cand
        except OSError:
            continue
    return None


def _parse_loudnorm_float(value: object) -> float | None:
    """Safely parses an FFmpeg loudnorm JSON numeric string into a finite float (or None)."""
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = float(str(value).strip())
        if math.isfinite(parsed):
            return parsed
    except (TypeError, ValueError):
        pass
    return None


def parse_loudnorm_json(ffmpeg_output: str) -> dict:
    """
    Extracts and parses the JSON metrics block emitted by FFmpeg's
    `loudnorm=...:print_format=json` filter. Never raises; returns `valid=False`
    for silent (`-inf`) or unparseable output.
    """
    fallback = {
        "valid": False,
        "input_i": None,
        "input_tp": None,
        "input_lra": None,
        "input_thresh": None,
        "output_i": None,
        "output_tp": None,
        "output_lra": None,
        "output_thresh": None,
        "target_offset": None,
        "normalization_type": "",
        "raw": {},
    }
    if not ffmpeg_output:
        return fallback

    # Locate the last JSON object containing "input_i"
    matches = list(re.finditer(r"\{[^{}]*\"input_i\"[^{}]*\}", ffmpeg_output, flags=re.DOTALL))
    if not matches:
        return fallback

    raw_json_str = matches[-1].group(0)
    try:
        raw_obj = json.loads(raw_json_str)
    except Exception:
        return fallback

    if not isinstance(raw_obj, dict):
        return fallback

    input_i = _parse_loudnorm_float(raw_obj.get("input_i"))
    input_tp = _parse_loudnorm_float(raw_obj.get("input_tp"))
    input_lra = _parse_loudnorm_float(raw_obj.get("input_lra"))
    input_thresh = _parse_loudnorm_float(raw_obj.get("input_thresh"))
    output_i = _parse_loudnorm_float(raw_obj.get("output_i"))
    output_tp = _parse_loudnorm_float(raw_obj.get("output_tp"))
    output_lra = _parse_loudnorm_float(raw_obj.get("output_lra"))
    output_thresh = _parse_loudnorm_float(raw_obj.get("output_thresh"))
    target_offset = _parse_loudnorm_float(raw_obj.get("target_offset"))
    norm_type = str(raw_obj.get("normalization_type") or "").strip().lower()

    return {
        "valid": input_i is not None,
        "input_i": input_i,
        "input_tp": input_tp,
        "input_lra": input_lra,
        "input_thresh": input_thresh,
        "output_i": output_i,
        "output_tp": output_tp,
        "output_lra": output_lra,
        "output_thresh": output_thresh,
        "target_offset": target_offset,
        "normalization_type": norm_type,
        "raw": raw_obj,
    }


def measure_audio_loudness(
    ffmpeg_bin: str,
    audio_path: Path,
    target_i: float = BROADCAST_TARGET_LUFS,
    target_tp: float = BROADCAST_TARGET_TP,
    target_lra: float = BROADCAST_TARGET_LRA,
) -> dict:
    """
    Measures ITU-R BS.1770 / EBU R128 loudness (Integrated LUFS, True Peak dBTP,
    LRA, threshold, offset) using FFmpeg `loudnorm=print_format=json -f null -`.
    Safely handles silent (`-inf`) or unreadable files without raising.
    """
    fallback = parse_loudnorm_json("")
    if not audio_path:
        return fallback
    try:
        p = Path(audio_path)
        if not p.is_file() or p.stat().st_size <= 0:
            return fallback
    except OSError:
        return fallback

    af = f"loudnorm=I={target_i:.1f}:TP={target_tp:.1f}:LRA={target_lra:.1f}:print_format=json"
    cmd = [
        ffmpeg_bin,
        "-nostdin",
        "-hide_banner",
        "-nostats",
        "-i", str(p),
        "-vn",
        "-af", af,
        "-f", "null",
        "-",
    ]
    try:
        with tempfile.TemporaryFile(mode="w+b") as err_file:
            subprocess.run(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=err_file,
                timeout=DEFAULT_LOUDNORM_TIMEOUT_SEC,
                **get_subprocess_priority_kwargs(),
            )
            err_file.seek(0)
            combined = err_file.read().decode("utf-8", errors="replace")
    except Exception:
        return fallback

    parsed = parse_loudnorm_json(combined)
    return parsed


def analyze_narration_health(loudness_info: dict | None, emit_print: bool = True) -> list[str]:
    """
    Proactively checks source narration loudness & true peak for recording issues
    (digital clipping or excessively quiet input) and logs clear `[AUDIO-WARN]` messages.
    """
    warnings: list[str] = []
    info = loudness_info if isinstance(loudness_info, dict) else {}
    input_i = info.get("input_i")
    input_tp = info.get("input_tp")
    valid = bool(info.get("valid", False))

    if not valid or input_i is None:
        warnings.append(
            "[AUDIO-WARN] Kaynak anlatım sesi ölçülemedi veya tamamen sessiz (I=-inf LUFS) — güvenli fallback uygulanıyor"
        )
    else:
        if input_tp is not None and float(input_tp) > NARRATION_CLIPPING_WARN_TP:
            warnings.append(
                f"[AUDIO-WARN] Kaynak anlatım sesinde kırpılma (clipping) tespit edildi (TP={float(input_tp):.2f} dBTP)"
            )
        if float(input_i) < NARRATION_TOO_QUIET_WARN_LUFS:
            warnings.append(
                f"[AUDIO-WARN] Kaynak anlatım sesi aşırı düşük (I={float(input_i):.2f} LUFS) — otomatik broadcast eşitleme uygulanıyor"
            )

    if emit_print:
        for w in warnings:
            print(w, flush=True)
    return warnings


def compute_safe_gain_db(
    measured_i: float | None,
    target_i: float,
    min_db: float,
    max_db: float,
) -> float:
    """Computes clamped linear gain (dB) to reach `target_i` LUFS; returns 0.0 for invalid input."""
    if measured_i is None:
        return 0.0
    try:
        m = float(measured_i)
        if not math.isfinite(m):
            return 0.0
    except (TypeError, ValueError):
        return 0.0
    delta = float(target_i) - m
    return max(float(min_db), min(float(max_db), delta))


def compute_bgm_breathing_floor_db(
    music_duck_db: float = BGM_DEFAULT_LEGACY_DUCK_DB,
    user_offset_db: float | None = None,
) -> float:
    """
    Computes the BGM narration breathing floor (v4.0-A default -16.0 dB when `music_duck_db == -24.0`,
    landing smoothly at -25..-26 dB during speech via sidechaincompress).
    Preserves backward compatibility with UI `musicDuckDb` offsets as a safe trim.
    """
    if user_offset_db is not None:
        try:
            raw_trim = float(user_offset_db)
            if not math.isfinite(raw_trim):
                raw_trim = 0.0
        except (TypeError, ValueError):
            raw_trim = 0.0
    else:
        try:
            raw_trim = float(music_duck_db) - BGM_DEFAULT_LEGACY_DUCK_DB
            if not math.isfinite(raw_trim):
                raw_trim = 0.0
        except (TypeError, ValueError):
            raw_trim = 0.0
    safe_trim = max(BGM_USER_TRIM_MIN_DB, min(BGM_USER_TRIM_MAX_DB, raw_trim))
    return max(-26.0, min(-6.0, BGM_BREATHING_FLOOR_DB + safe_trim))


def format_broadcast_master_report(
    voice_orig_lufs: float | None,
    bgm_orig_lufs: float | None,
    final_lufs: float | None,
    final_tp: float | None,
    target_lufs: float = BROADCAST_TARGET_LUFS,
    target_tp: float = BROADCAST_TARGET_TP,
) -> str:
    """Formats the single-line `[AUDIO-MASTER]` broadcast summary report."""
    v_str = f"{voice_orig_lufs:.2f}" if voice_orig_lufs is not None else "N/A"
    b_str = f"{bgm_orig_lufs:.2f}" if bgm_orig_lufs is not None else "N/A"
    f_str = f"{final_lufs:.2f}" if final_lufs is not None else "N/A"
    tp_str = f"{final_tp:.2f}" if final_tp is not None else "N/A"
    is_ok = (
        final_lufs is not None
        and abs(final_lufs - target_lufs) <= 1.5
        and final_tp is not None
        and final_tp <= target_tp + 0.02
    )
    status = "YouTube Broadcast OK" if is_ok else "Check Audio Levels"
    return (
        f"[AUDIO-MASTER] VoiceOrig={v_str} LUFS | BGMOrig={b_str} LUFS | "
        f"FinalMaster={f_str} LUFS | TruePeak={tp_str} dBTP | Status={status}"
    )


def verify_output_audio_level(
    ffmpeg_bin: str,
    media_path: Path,
    min_mean_db: float = -45.0,
) -> tuple[float, float]:
    """
    Runs `ffmpeg -af volumedetect` on the final rendered file to verify narrator
    audio is genuinely present (mean_volume > min_mean_db).
    Returns (mean_volume_db, max_volume_db) or raises RuntimeError if too quiet/silent.
    """
    cmd = [
        ffmpeg_bin,
        "-nostdin",
        "-hide_banner",
        "-i", str(media_path),
        "-vn",
        "-af", "volumedetect",
        "-f", "null",
        "-",
    ]
    with tempfile.TemporaryFile(mode="w+b") as err_file:
        subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=err_file,
            timeout=DEFAULT_LOUDNORM_TIMEOUT_SEC,
            **get_subprocess_priority_kwargs(),
        )
        err_file.seek(0)
        combined = err_file.read().decode("utf-8", errors="replace")
    mean_m = re.search(r"mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", combined)
    max_m = re.search(r"max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", combined)
    if not mean_m:
        raise RuntimeError(
            f"Ses dogrulamasi basarisiz ({media_path.name}): volumedetect mean_volume okunamadi!"
        )
    mean_db = float(mean_m.group(1))
    max_db = float(max_m.group(1)) if max_m else mean_db
    if mean_db < min_mean_db:
        raise RuntimeError(
            f"KRITIK SES HATASI: Cikti videosunda anlatici sesi cok dusuk veya kayip! "
            f"(mean_volume={mean_db:.1f} dB < {min_mean_db:.1f} dB, max_volume={max_db:.1f} dB)"
        )
    return mean_db, max_db


def detect_aac_encoder(ffmpeg_bin: str) -> str:
    """
    On Windows, probes Media Foundation hardware/SIMD AAC encoder (`aac_mf`) which is
    3–5x faster than software `aac` for 20+ minute SFX mixes; falls back to `aac`.
    """
    if os.name == "nt":
        probe = [
            ffmpeg_bin,
            "-nostdin",
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-f", "lavfi",
            "-i", "anullsrc=r=48000:cl=stereo:d=0.05",
            "-c:a", "aac_mf",
            "-ar", "48000",
            "-ac", "2",
            "-b:a", "320k",
            "-f", "null",
            "-",
        ]
        try:
            res = subprocess.run(
                probe,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=5,
                **get_subprocess_priority_kwargs(),
            )
            if res.returncode == 0:
                return "aac_mf"
        except Exception:
            pass
    return "aac"


def probe_has_audio_stream(ffprobe_bin: str, media_path: Path) -> bool:
    """Returns True if `media_path` contains at least one audio stream."""
    try:
        res = subprocess.run(
            [
                ffprobe_bin,
                "-v", "error",
                "-select_streams", "a:0",
                "-show_entries", "stream=codec_type",
                "-of", "default=noprint_wrappers=1:nokey=1",
                str(media_path),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=DEFAULT_FFPROBE_TIMEOUT_SEC,
            **get_subprocess_priority_kwargs(),
        )
        return res.returncode == 0 and "audio" in (res.stdout or "").lower()
    except Exception:
        return False


def _build_atempo_chain(tempo: float) -> str:
    """Builds a valid FFmpeg atempo filter chain (each stage within [0.5, 2.0])."""
    t = max(0.25, min(4.0, float(tempo)))
    if abs(t - 1.0) < 1e-4:
        return ""
    stages: list[str] = []
    while t < 0.5:
        stages.append("atempo=0.5")
        t /= 0.5
    while t > 2.0:
        stages.append("atempo=2.0")
        t /= 2.0
    if abs(t - 1.0) >= 1e-4:
        stages.append(f"atempo={t:.6f}")
    return ",".join(stages)


def _fold_audio_bus(
    input_labels: list[str],
    out_bus_name: str,
    prefix: str,
    filter_parts: list[str],
) -> None:
    """Folds N formatted audio streams into a single `[out_bus_name]` in <=16-input groups."""
    current_level = list(input_labels)
    stage_idx = 0
    while len(current_level) > SFX_GROUP_SIZE:
        next_level: list[str] = []
        for g_idx in range(0, len(current_level), SFX_GROUP_SIZE):
            chunk = current_level[g_idx : g_idx + SFX_GROUP_SIZE]
            grp_lbl = f"{prefix}_g{stage_idx}_{g_idx // SFX_GROUP_SIZE}"
            if len(chunk) == 1:
                filter_parts.append(f"{chunk[0]}anull[{grp_lbl}]")
            else:
                filter_parts.append(
                    f"{''.join(chunk)}amix=inputs={len(chunk)}:duration=longest:"
                    f"dropout_transition=0:normalize=0[{grp_lbl}]"
                )
            next_level.append(f"[{grp_lbl}]")
        current_level = next_level
        stage_idx += 1

    if len(current_level) == 1:
        filter_parts.append(f"{current_level[0]}anull[{out_bus_name}]")
    else:
        filter_parts.append(
            f"{''.join(current_level)}amix=inputs={len(current_level)}:duration=longest:"
            f"dropout_transition=0:normalize=0[{out_bus_name}]"
        )


def build_music_ducking_volume_expr(
    intro_sec: float,
    doc_end_sec: float,
    full_db: float = -1.5,
    duck_db: float = -24.0,
    fade_down_sec: float = 1.3,
    fade_up_sec: float = 1.5,
    outro_sec: float = 0.0,
    intro_placement: str = "start",
    hook_end_sec: float = 0.0,
) -> str:
    """
    Builds a smooth FFmpeg `volume` filter expression (`eval=frame`) for documentary
    background music ducking with perceptual cosine-eased dB ramps:
      - `start` placement:
          * Intro (0 -> intro_sec - 0.8s): full volume (`full_db`, default -1.5 dB)
          * Intro->Narration duck ramp: smooth cosine ramp down to `duck_db`
          * Documentary narration body: steady `duck_db`
          * Narration->Outro swell: smooth cosine ramp up to `full_db`
      - `after_hook` placement (v4.2-A):
          * Hook narration (0 -> hook_end_sec): steady `duck_db` (under hook voiceover)
          * Hook->Intro swell: smooth cosine ramp UP to `full_db` so BGM breathes richly
          * Brand Intro window ([hook_end_sec .. hook_end_sec + intro_sec]): `full_db`
          * Intro->Post-Hook duck ramp: smooth cosine ramp DOWN to `duck_db`
          * Post-Hook narration body -> Outro swell (if outro enabled)
    Handles Intro-only, Outro-only, Both, and Narration-only modes cleanly.
    """
    intro = max(0.0, float(intro_sec))
    outro = max(0.0, float(outro_sec))
    doc_end = max(intro, float(doc_end_sec))
    f_db = max(-24.0, min(0.0, float(full_db)))
    d_db = max(-42.0, min(f_db, float(duck_db)))
    full_gain = 10.0 ** (f_db / 20.0)
    duck_gain = 10.0 ** (d_db / 20.0)

    has_intro = intro > 0.05
    has_outro = outro > 0.05
    hook_end = max(0.0, float(hook_end_sec))
    is_after_hook = bool(intro_placement == "after_hook" and has_intro and hook_end > 0.05)

    if not has_intro and not has_outro:
        return f"{duck_gain:.6f}"

    fd_sec = max(0.2, float(fade_down_sec))
    fu_sec = max(0.2, float(fade_up_sec))

    if is_after_hook:
        up_dur = min(0.75, max(0.2, intro * 0.28))
        t_iu_start = max(0.0, hook_end - min(0.15, hook_end * 0.15))
        t_iu_end = t_iu_start + up_dur
        iu_span = max(0.1, t_iu_end - t_iu_start)
        intro_up_ramp = (
            f"pow(10,({d_db:.3f}+({f_db - d_db:.3f})*"
            f"0.5*(1-cos(PI*(t-{t_iu_start:.4f})/{iu_span:.4f})))/20)"
        )

        down_pre = min(0.75, intro * 0.35)
        t_id_start = max(t_iu_end + 0.05, hook_end + intro - down_pre)
        t_id_end = t_id_start + fd_sec
        id_span = max(0.1, t_id_end - t_id_start)
        intro_down_ramp = (
            f"pow(10,({f_db:.3f}+({d_db - f_db:.3f})*"
            f"0.5*(1-cos(PI*(t-{t_id_start:.4f})/{id_span:.4f})))/20)"
        )

        if has_outro:
            t_ou_start = max(t_id_end, doc_end)
            t_ou_end = t_ou_start + fu_sec
            ou_span = max(0.1, t_ou_end - t_ou_start)
            outro_up_ramp = (
                f"pow(10,({d_db:.3f}+({f_db - d_db:.3f})*"
                f"0.5*(1-cos(PI*(t-{t_ou_start:.4f})/{ou_span:.4f})))/20)"
            )
            return (
                f"if(lt(t,{t_iu_start:.4f}),{duck_gain:.6f},"
                f"if(lte(t,{t_iu_end:.4f}),{intro_up_ramp},"
                f"if(lt(t,{t_id_start:.4f}),{full_gain:.6f},"
                f"if(lte(t,{t_id_end:.4f}),{intro_down_ramp},"
                f"if(lt(t,{t_ou_start:.4f}),{duck_gain:.6f},"
                f"if(lte(t,{t_ou_end:.4f}),{outro_up_ramp},{full_gain:.6f}))))))"
            )
        return (
            f"if(lt(t,{t_iu_start:.4f}),{duck_gain:.6f},"
            f"if(lte(t,{t_iu_end:.4f}),{intro_up_ramp},"
            f"if(lt(t,{t_id_start:.4f}),{full_gain:.6f},"
            f"if(lte(t,{t_id_end:.4f}),{intro_down_ramp},{duck_gain:.6f}))))"
        )

    if has_intro:
        down_pre = min(0.8, intro * 0.45)
        t_down_start = max(0.0, intro - down_pre)
        t_down_end = t_down_start + fd_sec
        down_span = max(0.1, t_down_end - t_down_start)
        down_ramp = (
            f"pow(10,({f_db:.3f}+({d_db - f_db:.3f})*"
            f"0.5*(1-cos(PI*(t-{t_down_start:.4f})/{down_span:.4f})))/20)"
        )
    else:
        t_down_start = 0.0
        t_down_end = 0.0
        down_ramp = f"{duck_gain:.6f}"

    if has_outro:
        t_up_start = max(t_down_end, doc_end)
        t_up_end = t_up_start + fu_sec
        up_span = max(0.1, t_up_end - t_up_start)
        up_ramp = (
            f"pow(10,({d_db:.3f}+({f_db - d_db:.3f})*"
            f"0.5*(1-cos(PI*(t-{t_up_start:.4f})/{up_span:.4f})))/20)"
        )
    else:
        t_up_start = doc_end
        t_up_end = doc_end
        up_ramp = f"{duck_gain:.6f}"

    if has_intro and has_outro:
        return (
            f"if(lt(t,{t_down_start:.4f}),{full_gain:.6f},"
            f"if(lte(t,{t_down_end:.4f}),{down_ramp},"
            f"if(lt(t,{t_up_start:.4f}),{duck_gain:.6f},"
            f"if(lte(t,{t_up_end:.4f}),{up_ramp},{full_gain:.6f}))))"
        )
    if has_intro:
        return (
            f"if(lt(t,{t_down_start:.4f}),{full_gain:.6f},"
            f"if(lte(t,{t_down_end:.4f}),{down_ramp},{duck_gain:.6f}))"
        )
    # Outro only (no intro)
    return (
        f"if(lt(t,{t_up_start:.4f}),{duck_gain:.6f},"
        f"if(lte(t,{t_up_end:.4f}),{up_ramp},{full_gain:.6f}))"
    )


def build_chapter_swell_volume_expr(
    chapter_swell_times: list[float] | None,
    swell_db: float = BGM_CHAPTER_SWELL_DB,
    pre_sec: float = BGM_CHAPTER_SWELL_PRE_SEC,
    post_sec: float = BGM_CHAPTER_SWELL_POST_SEC,
    min_active_sec: float = 0.0,
    max_active_sec: float | None = None,
    chapter_pause_windows: list[tuple[float, float]] | None = None,
    pause_swell_db: float = BGM_CHAPTER_PAUSE_SWELL_DB,
) -> str | None:
    """
    v4.0-A + v4.2-C: Builds a smooth raised-cosine bell-curve FFmpeg `volume` expression (`eval=frame`):
      - For v4.2-C `chapter_pause_windows` `[(w_start, w_end), ...]`: smooth ramp-up -> `+5.0 dB` peak
        -> smooth ramp-down across the full `P`-second breathing pause window right before speech enters.
      - For standard chapter boundaries without pause (`chapter_swell_times`): `+4.5 dB` bell-curve
        over `[t_ch - 0.5s, t_ch + 1.4s]`.
    Zero duration change / 0ms sync drift; never modifies narration audio!
    """
    has_pause_wins = bool(chapter_pause_windows)
    has_point_swells = bool(chapter_swell_times)
    if (not has_pause_wins and not has_point_swells) or (swell_db <= 0.05 and pause_swell_db <= 0.05):
        return None
    safe_pre = max(0.05, float(pre_sec))
    safe_post = max(0.10, float(post_sec))
    safe_db = min(8.0, max(0.1, float(swell_db)))
    safe_pause_db = min(8.0, max(0.1, float(pause_swell_db)))
    lo_guard = max(0.0, float(min_active_sec))
    hi_guard = float(max_active_sec) if (max_active_sec is not None and math.isfinite(max_active_sec)) else None

    terms: list[str] = []
    covered_pause_windows: list[tuple[float, float]] = []

    for win in (chapter_pause_windows or []):
        try:
            ws = max(0.0, float(win[0]))
            we = float(win[1])
        except (TypeError, ValueError, IndexError):
            continue
        if not (math.isfinite(ws) and math.isfinite(we)):
            continue
        if hi_guard is not None:
            we = min(hi_guard, we)
        if we - ws < 0.25:
            continue
        actual_span = max(0.25, we - ws)
        covered_pause_windows.append((ws, we))
        terms.append(
            f"between(t,{ws:.4f},{we:.4f})*{safe_pause_db:.3f}*0.5*"
            f"(1-cos(2*PI*(t-{ws:.4f})/{actual_span:.4f}))"
        )

    seen_sorted = sorted(
        {round(float(t), 3) for t in (chapter_swell_times or []) if isinstance(t, (int, float)) and math.isfinite(float(t))}
    )
    for t_ch in seen_sorted:
        if any((ws - 0.6) <= t_ch <= (we + 0.6) for ws, we in covered_pause_windows):
            continue
        win_start = max(lo_guard, t_ch - safe_pre)
        win_end = t_ch + safe_post
        if hi_guard is not None:
            win_end = min(hi_guard, win_end)
        if win_end - win_start < 0.25:
            continue
        actual_span = max(0.25, win_end - win_start)
        terms.append(
            f"between(t,{win_start:.4f},{win_end:.4f})*{safe_db:.3f}*0.5*"
            f"(1-cos(2*PI*(t-{win_start:.4f})/{actual_span:.4f}))"
        )
    if not terms:
        return None
    cap_db = max(safe_db, safe_pause_db) if covered_pause_windows else safe_db
    db_sum = terms[0] if len(terms) == 1 else f"min({cap_db:.3f},{'+'.join(terms)})"
    return f"pow(10,({db_sum})/20)"


def prepare_brand_mezzanine(
    src_video: Path,
    out_path: Path,
    target_frames: int,
    ffmpeg_bin: str,
    fps: int,
    threads_per_worker: int,
    label: str,
) -> Path:
    """
    Standardizes a brand intro/outro clip into a high-bitrate CFR 1080p mezzanine with
    `tpad=stop_mode=clone` (0-Loop) so intro->scene1 and last_scene->outro smooth fades
    share exact timestamps and zero drift.
    """
    pad_frames = max(fps, int(target_frames // 2) + fps)
    vf = (
        f"scale=1920:1080:force_original_aspect_ratio=increase:flags=lanczos,"
        f"crop=1920:1080,fps={fps},setpts=N/({fps}*TB),"
        f"tpad=stop_mode=clone:stop={pad_frames},setpts=N/({fps}*TB),setsar=1,format=yuv420p"
    )
    cmd = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel", "error",
        "-threads", str(threads_per_worker),
        "-i", str(src_video),
        "-vf", vf,
        "-frames:v", str(max(1, target_frames)),
        "-r", str(fps),
        "-vsync", "cfr",
        "-c:v", "libx264",
        "-crf", "12",
        "-preset", "ultrafast",
        "-tune", "fastdecode",
        "-pix_fmt", "yuv420p",
        "-video_track_timescale", "30000",
        "-an",
        str(out_path),
    ]
    run_cmd(cmd, f"Marka klibi mezzanine ({label})")
    return out_path


RESUME_MANIFEST_FILENAME = "resume_manifest.json"
RESUME_CLIP_MIN_BYTES = 1024


def _file_stat_sig(path_val: Path | str | None) -> dict | None:
    """Returns deterministic file metadata signature (resolved path, size, mtime_ns)."""
    if not path_val:
        return None
    try:
        p = Path(path_val)
        if not p.is_file():
            return None
        st = p.stat()
        return {
            "path": str(p.resolve()),
            "size": int(st.st_size),
            "mtime_ns": int(st.st_mtime_ns),
        }
    except OSError:
        return None


def _file_content_sha256(path_val: Path | str | None) -> str | None:
    """Computes content SHA-256 for small generated overlay files (ASS subtitles/chapters)."""
    if not path_val:
        return None
    try:
        p = Path(path_val)
        if not p.is_file():
            return None
        return hashlib.sha256(p.read_bytes()).hexdigest()
    except OSError:
        return None


def is_valid_cached_clip(clip_path: Path | str, min_bytes: int = RESUME_CLIP_MIN_BYTES) -> bool:
    """Verifies an intermediate MP4 clip exists and is strictly larger than `min_bytes`."""
    try:
        p = Path(clip_path)
        return p.is_file() and p.stat().st_size > int(min_bytes)
    except OSError:
        return False


def compute_prep_video_fingerprint(sm: dict, fps: int, zoom_speed: float) -> str:
    """Computes deterministic SHA-256 fingerprint for a prepared 1080p video/motion scene."""
    clips_sig = []
    for cl in sm.get("video_clips") or []:
        if isinstance(cl, dict):
            clips_sig.append(
                {
                    "file": _file_stat_sig(cl.get("path")),
                    "trim_start": round(float(cl.get("trim_start") or 0.0), 4),
                    "trim_end": round(float(cl.get("trim_end") or 0.0), 4)
                    if cl.get("trim_end") is not None
                    else None,
                    "speed": round(float(cl.get("speed") or 1.0), 4),
                }
            )
    prep_fx_sig = [
        {
            "profile": str(ly.get("profile") or ""),
            "file": _file_stat_sig(ly.get("path")),
            "opacity": round(float(ly.get("opacity") or 0.0), 4),
        }
        for ly in (sm.get("atmosphere_fx_layers") or [])
        if isinstance(ly, dict)
    ]
    payload = {
        "scene_num": int(sm.get("scene_num") or 0),
        "media_type": str(sm.get("media_type") or ""),
        "video_fit_mode": str(sm.get("video_fit_mode") or ""),
        "l_frames": int(sm.get("l_frames") or 0),
        "is_chapter_start": bool(sm.get("is_chapter_start")),
        "chapter_pause_frames": int(sm.get("chapter_pause_frames") or 0),
        "fps": int(fps),
        "zoom_speed": round(float(zoom_speed), 6),
        "black_edge_trimmer": "v5.0.6",
        "fx_cache_version": atmosphere_fx.FX_CACHE_VERSION,
        "atmosphere_fx_layers": prep_fx_sig,
        "clips": clips_sig,
    }
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def compute_segment_job_fingerprint(
    job: dict,
    fps: int,
    enc_args: list[str],
    base_dir: Path | None = None,
) -> str:
    """
    Computes a deterministic SHA-256 fingerprint for a single render_segment_job entry
    covering source files (path + size + mtime_ns), duration/frame bounds, camera poses,
    transition type, atmosphere overlays, subtitle/chapter overlays, and encoder args.
    """
    def _overlay_digest(rel_path: str | None) -> str | None:
        if not rel_path:
            return None
        cand = (base_dir / rel_path) if base_dir is not None else Path(rel_path)
        return _file_content_sha256(cand) or str(rel_path)

    def _round_pose(pose) -> list[float] | None:
        if pose is None:
            return None
        if isinstance(pose, (list, tuple)):
            return [round(float(x), 6) for x in pose]
        if isinstance(pose, dict):
            return [round(float(pose[k]), 6) for k in sorted(pose.keys())]
        return None

    payload = {
        "kind": str(job.get("kind") or ""),
        "out_name": Path(job["out_path"]).name if job.get("out_path") else "",
        "is_brand": bool(job.get("is_brand", False)),
        "scene_num": int(job.get("scene_num") or 0),
        "transition": str(job.get("transition") or ""),
        "frames": int(job.get("frames") or 0),
        "t0_sec": round(float(job.get("t0_sec") or 0.0), 4),
        "fps": int(fps),
        "enc_args": [str(a) for a in (enc_args or [])],
        "camera_motion": str(job.get("camera_motion") or ""),
        "a_is_video": bool(job.get("a_is_video", False)),
        "a_start_f": int(job.get("a_start_f") or 0),
        "a_total_frames": int(job.get("a_total_frames") or 0),
        "a_camera_motion": str(job.get("a_camera_motion") or ""),
        "a_pose0": _round_pose(job.get("a_pose0")),
        "a_pose1": _round_pose(job.get("a_pose1")),
        "a_src": (
            _file_stat_sig(job.get("a_video_path"))
            if job.get("a_is_video")
            else _file_stat_sig(job.get("a_img_path"))
        ),
        "a_atmo": _file_stat_sig(job.get("a_atmo_fx_path")),
        "a_atmo_op": round(float(job.get("a_atmo_fx_opacity") or 0.0), 4),
        "a_atmo_layers": [
            {
                "profile": str(ly.get("profile") or ""),
                "file": _file_stat_sig(ly.get("path")),
                "opacity": round(float(ly.get("opacity") or 0.0), 4),
            }
            for ly in (job.get("a_atmo_fx_layers") or [])
            if isinstance(ly, dict)
        ],
        "b_atmo_layers": [
            {
                "profile": str(ly.get("profile") or ""),
                "file": _file_stat_sig(ly.get("path")),
                "opacity": round(float(ly.get("opacity") or 0.0), 4),
            }
            for ly in (job.get("b_atmo_fx_layers") or [])
            if isinstance(ly, dict)
        ],
        "fx_cache_version": atmosphere_fx.FX_CACHE_VERSION,
        "b_is_video": bool(job.get("b_is_video", False)),
        "b_start_f": int(job.get("b_start_f") or 0),
        "b_total_frames": int(job.get("b_total_frames") or 0),
        "b_camera_motion": str(job.get("b_camera_motion") or ""),
        "b_pose0": _round_pose(job.get("b_pose0")),
        "b_pose1": _round_pose(job.get("b_pose1")),
        "b_src": (
            _file_stat_sig(job.get("b_video_path"))
            if job.get("b_is_video")
            else _file_stat_sig(job.get("b_img_path"))
        ),
        "b_atmo": _file_stat_sig(job.get("b_atmo_fx_path")),
        "b_atmo_op": round(float(job.get("b_atmo_fx_opacity") or 0.0), 4),
        "sub_ass": _overlay_digest(job.get("rel_sub_ass")),
        "kinetic_ass": _overlay_digest(job.get("rel_kinetic_ass")),
        "chap_ass": _overlay_digest(job.get("rel_chap_ass")),
    }
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def load_resume_manifest(tmp_dir: Path) -> dict:
    """Loads `_belgesel_render_tmp/resume_manifest.json` safely, returning a clean default on miss/error."""
    default_manifest = {
        "version": 1,
        "segments": {},
        "prep_scenes": {},
        "total_body_scenes": 0,
        "completed_body_scenes": 0,
    }
    manifest_path = tmp_dir / RESUME_MANIFEST_FILENAME
    if not manifest_path.is_file():
        return default_manifest
    try:
        loaded = json.loads(manifest_path.read_text(encoding="utf-8"))
        if not isinstance(loaded, dict):
            return default_manifest
        if not isinstance(loaded.get("segments"), dict):
            loaded["segments"] = {}
        if not isinstance(loaded.get("prep_scenes"), dict):
            loaded["prep_scenes"] = {}
        return loaded
    except Exception:
        return default_manifest


def save_resume_manifest_atomic(tmp_dir: Path, manifest: dict) -> Path:
    """Atomically writes `resume_manifest.json` inside `tmp_dir` via temp file + os.replace."""
    tmp_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = tmp_dir / RESUME_MANIFEST_FILENAME
    tmp_file = tmp_dir / f".{RESUME_MANIFEST_FILENAME}.{os.getpid()}.{threading.get_ident()}.tmp"
    manifest["updated_at"] = datetime.now().isoformat()
    tmp_file.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.replace(tmp_file, manifest_path)
    return manifest_path


def select_resumable_jobs(
    jobs: list[dict],
    manifest: dict,
    fps: int,
    enc_args: list[str],
    base_dir: Path | None = None,
    min_bytes: int = RESUME_CLIP_MIN_BYTES,
) -> tuple[list[dict], list[dict], dict[str, str]]:
    """
    Splits `jobs` into `(reused_jobs, pending_jobs, fingerprints_by_name)` by comparing each job's
    deterministic fingerprint against `resume_manifest.json` AND validating the cached clip on disk.
    """
    reused: list[dict] = []
    pending: list[dict] = []
    fingerprints: dict[str, str] = {}
    seg_map = manifest.get("segments") if isinstance(manifest.get("segments"), dict) else {}

    for job in jobs:
        out_path = Path(job["out_path"])
        key = out_path.name
        fp = compute_segment_job_fingerprint(job, fps=fps, enc_args=enc_args, base_dir=base_dir)
        fingerprints[key] = fp
        entry = seg_map.get(key)
        if (
            isinstance(entry, dict)
            and entry.get("fingerprint") == fp
            and is_valid_cached_clip(out_path, min_bytes=min_bytes)
        ):
            reused.append(job)
        else:
            pending.append(job)

    return reused, pending, fingerprints


def record_completed_segment_in_manifest(
    tmp_dir: Path,
    manifest: dict,
    job: dict,
    fingerprint: str,
    lock: threading.Lock | None = None,
    min_bytes: int = RESUME_CLIP_MIN_BYTES,
) -> bool:
    """Records a verified rendered segment into `resume_manifest.json` atomically."""
    out_path = Path(job["out_path"])
    if not is_valid_cached_clip(out_path, min_bytes=min_bytes):
        return False
    size_bytes = int(out_path.stat().st_size)

    def _update() -> None:
        segs = manifest.setdefault("segments", {})
        segs[out_path.name] = {
            "clip": out_path.name,
            "fingerprint": fingerprint,
            "scene_num": int(job.get("scene_num") or 0),
            "kind": str(job.get("kind") or ""),
            "is_brand": bool(job.get("is_brand", False)),
            "size": size_bytes,
            "completed_at": datetime.now().isoformat(),
        }
        completed_bodies = sum(
            1
            for item in segs.values()
            if isinstance(item, dict)
            and item.get("kind") == "body"
            and not item.get("is_brand")
        )
        manifest["completed_body_scenes"] = completed_bodies
        save_resume_manifest_atomic(tmp_dir, manifest)

    if lock is not None:
        with lock:
            _update()
    else:
        _update()
    return True


def build_chunked_concat_list(
    segments: list[Path],
    tmp_dir: Path,
    ffmpeg_bin: str,
    chunk_size: int = CONCAT_CHUNK_SEGMENTS,
    progress_tracker: ThreePhaseProgressTracker | None = None,
    on_chunk_progress: Callable[[int, int, str], None] | None = None,
    chunk_timeout_sec: float = 300.0,
) -> Path:
    """
    Scalable lossless (-c:v copy) chunked concatenation for 100-300+ scene documentaries.
    When segment count exceeds `chunk_size` (default 32 = 16 scenes), stitches lossless
    intermediate chunks first so final muxing stays O(1) memory & immune to OS handle limits.
    Emits live Phase 2 `[PROGRESS]` lines (0.45 -> 0.95) and protects every FFmpeg concat call
    with `-nostdin` and a finite `timeout_sec`.
    """
    safe_chunk = max(4, int(chunk_size))
    master_list = tmp_dir / "concat_list.txt"
    if len(segments) <= safe_chunk:
        master_list.write_text(
            "\n".join(f"file '{p.name}'" for p in segments) + "\n",
            encoding="utf-8",
        )
        return master_list

    total_chunks = (len(segments) + safe_chunk - 1) // safe_chunk
    chunk_outputs: list[Path] = []
    for c_idx in range(0, len(segments), safe_chunk):
        block = segments[c_idx : c_idx + safe_chunk]
        chunk_num = c_idx // safe_chunk
        chunk_idx = chunk_num + 1
        start_frac = 0.45 + 0.50 * (float(chunk_num) / float(max(1, total_chunks)))
        stage_label = f"Faz 2/3 — Video Dilimleri Birleştiriliyor ({chunk_idx}/{total_chunks})"

        if progress_tracker is not None:
            print(progress_tracker.format_phase2(start_frac, stage_label), flush=True)
        else:
            pct = round(75.0 + 13.0 * start_frac, 1)
            print(format_progress_line(2, pct, None, stage_label), flush=True)
        print(
            f"  [Concat Blok {chunk_idx}/{total_chunks}] {len(block)} dilim kayipsiz birlestiriliyor...",
            flush=True,
        )
        if on_chunk_progress is not None:
            on_chunk_progress(chunk_idx, total_chunks, stage_label)

        if len(block) == 1:
            chunk_outputs.append(block[0])
            continue

        chunk_list_path = tmp_dir / f"concat_chunk_{chunk_num:03d}.txt"
        chunk_mp4 = tmp_dir / f"concat_chunk_{chunk_num:03d}.mp4"
        chunk_list_path.write_text(
            "\n".join(f"file '{p.name}'" for p in block) + "\n",
            encoding="utf-8",
        )
        cmd = [
            ffmpeg_bin,
            "-nostdin",
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-f", "concat",
            "-safe", "0",
            "-i", str(chunk_list_path),
            "-c:v", "copy",
            "-an",
            str(chunk_mp4),
        ]
        run_cmd(
            cmd,
            f"Blok birlestirme ({chunk_idx}/{total_chunks}, {len(block)} dilim)",
            timeout_sec=chunk_timeout_sec,
        )
        chunk_outputs.append(chunk_mp4)

        done_frac = 0.45 + 0.50 * (float(chunk_idx) / float(max(1, total_chunks)))
        if progress_tracker is not None:
            print(progress_tracker.format_phase2(done_frac, stage_label), flush=True)
        else:
            pct_done = round(75.0 + 13.0 * done_frac, 1)
            print(format_progress_line(2, pct_done, None, stage_label), flush=True)

    master_list.write_text(
        "\n".join(f"file '{p.name}'" for p in chunk_outputs) + "\n",
        encoding="utf-8",
    )
    return master_list


def prepare_brand_clip_segment(
    src_video: Path,
    out_path: Path,
    target_frames: int,
    ffmpeg_bin: str,
    fps: int,
    enc_args: list[str],
    threads_per_worker: int,
    label: str,
) -> Path:
    """
    Standardizes a brand intro/outro MP4 clip into exact 1920x1080 @ {fps}fps CFR yuv420p
    with timescale 30000 and the active pipeline encoder (`enc_args`) so `-f concat -c:v copy`
    stitches [intro, ...doc_segments, outro] with zero codec or timestamp discontinuity.
    """
    vf = (
        f"scale=1920:1080:force_original_aspect_ratio=increase:flags=lanczos,"
        f"crop=1920:1080,fps={fps},setpts=N/({fps}*TB),"
        f"tpad=stop_mode=clone:stop={fps},setpts=N/({fps}*TB),setsar=1,format=yuv420p"
    )
    cmd = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel", "error",
        "-threads", str(threads_per_worker),
        "-i", str(src_video),
        "-vf", vf,
        "-frames:v", str(max(1, target_frames)),
        "-r", str(fps),
        "-vsync", "cfr",
        *enc_args,
        "-video_track_timescale", "30000",
        "-an",
        str(out_path),
    ]
    run_cmd(cmd, f"Marka klibi standardizasyonu ({label})")
    return out_path


def _subtract_time_windows(
    base_spans: list[tuple[float, float]],
    cutouts: list[tuple[float, float]],
    min_span_sec: float = 0.05,
) -> list[tuple[float, float]]:
    """Subtracts sorted/unsorted cutout intervals from base spans (used for Vocal EQ Pocket gating)."""
    spans = [(max(0.0, float(s)), max(0.0, float(e))) for s, e in base_spans if float(e) - float(s) > min_span_sec]
    if not cutouts or not spans:
        return spans
    valid_cuts = sorted(
        [(max(0.0, float(cs)), max(0.0, float(ce))) for cs, ce in cutouts if float(ce) - float(cs) > 1e-4],
        key=lambda x: x[0],
    )
    for cs, ce in valid_cuts:
        next_spans: list[tuple[float, float]] = []
        for s, e in spans:
            if ce <= s or cs >= e:
                next_spans.append((s, e))
            else:
                if cs - s > min_span_sec:
                    next_spans.append((s, cs))
                if e - ce > min_span_sec:
                    next_spans.append((ce, e))
        spans = next_spans
    return spans


def _build_broadcast_audio_filtergraph(
    ffmpeg_bin: str,
    audio_path: Path | None,
    sfx_events: list[dict],
    total_video_sec: float,
    start_input_idx: int,
    ai_audio_events: list[dict] | None = None,
    real_sfx_events: list[dict] | None = None,
    intro_offset_sec: float = 0.0,
    doc_end_sec: float | None = None,
    outro_sec: float = 0.0,
    music_tracks: list[dict] | None = None,
    music_duck_db: float = BGM_DEFAULT_LEGACY_DUCK_DB,
    music_volume_offset_db: float | None = None,
    music_intro_full_db: float = -1.5,
    music_fade_down_sec: float = 1.3,
    music_fade_up_sec: float = 1.2,
    music_outro_fade_out_sec: float = 2.5,
    chapter_swell_times: list[float] | None = None,
    voice_loudness: dict | None = None,
    bgm_loudness_map: dict[str, dict] | None = None,
    apply_final_limiter: bool = False,
    tap_music_bus: bool = False,
    intro_placement: str = "start",
    hook_end_sec: float = 0.0,
    intro_stinger_path: Path | None = None,
    timeline_mapper: TimelineOffsetMapper | None = None,
    chapter_pause_windows: list[tuple[float, float]] | None = None,
    ambience_blocks: list[dict] | None = None,
) -> tuple[list[str], list[str], dict]:
    """
    Constructs input arguments and filter_complex stages for the v3.9-B + v4.2-C 4-stage
    broadcast audio mixing pipeline:
      1) Narration prep (ZERO duration change — no silenceremove):
         highpass=75Hz + linear gain to -15.5 LUFS (clamped [-12, +14] dB) +
         transparent safety alimiter (-1.2 dB, level=false) + sample-exact 48kHz multi-split
         for after_hook intro & chapter breathing pauses (15ms anti-click fade-out/in + anullsrc).
      2) BGM auto-normalization to -15.5 LUFS per track (keeping 00:00.0 leading
         silenceremove & multi-track acrossfade) + Intro/Outro/Breathing-Floor (-16.0 dB)
         cosine envelope + Chapter Breathing Swell (+5.0 dB bell curve) + Narration Vocal EQ
         Pocket (1800 Hz, Q=0.9, -4.0 dB, excluded during intro/outro/pauses) +
         anti-pumping breathing sidechaincompress + 2.5s tail fade-out.
      3) AI ambient audio, synthetic SFX, and real/transition SFX bridges synced via
         TimelineOffsetMapper, folded cleanly with amix=normalize=0.
      4) Bus sum into `[aout]` (float32 headroom for 2-pass linear -14.0 LUFS master).
    """
    ambient_list = list(ai_audio_events or [])
    real_sfx_list = list(real_sfx_events or [])
    ambience_block_list = list(ambience_blocks or [])
    music_list = list(music_tracks or [])
    safe_intro_sec = max(0.0, float(intro_offset_sec or 0.0))
    safe_outro_sec = max(0.0, float(outro_sec or 0.0))
    safe_total_sec = max(0.5, float(total_video_sec))
    safe_hook_end_sec = max(0.0, float(hook_end_sec or 0.0))
    eff_placement = (
        "after_hook"
        if (str(intro_placement or "").strip().lower() == "after_hook" and safe_intro_sec > 0.001 and safe_hook_end_sec > 0.05)
        else "start"
    )
    after_hook_active = eff_placement == "after_hook"
    effective_doc_end = (
        float(doc_end_sec)
        if doc_end_sec is not None
        else max(safe_intro_sec, safe_total_sec - safe_outro_sec)
    )
    eff_pause_windows: list[tuple[float, float]] = (
        list(chapter_pause_windows)
        if chapter_pause_windows is not None
        else (timeline_mapper.chapter_pause_windows() if timeline_mapper is not None else [])
    )

    def _map_narr_to_global(t_orig: float) -> float:
        if timeline_mapper is not None:
            return timeline_mapper.map_narration(t_orig)
        return map_narration_time_to_global(t_orig, safe_intro_sec, eff_placement, safe_hook_end_sec)

    input_args: list[str] = []
    filter_parts: list[str] = []
    next_in_idx = int(start_input_idx)

    # Measure narration loudness if not pre-supplied
    eff_voice_loudness: dict | None = None
    voice_gain_db = 0.0
    if audio_path is not None:
        eff_voice_loudness = (
            voice_loudness
            if isinstance(voice_loudness, dict)
            else measure_audio_loudness(ffmpeg_bin, audio_path)
        )
        voice_gain_db = compute_safe_gain_db(
            eff_voice_loudness.get("input_i"),
            VOICE_TARGET_LUFS,
            VOICE_GAIN_MIN_DB,
            VOICE_GAIN_MAX_DB,
        )

    # Measure unique BGM tracks (cached per resolved path)
    measured_bgm: dict[str, dict] = dict(bgm_loudness_map or {})
    bgm_orig_values: list[float] = []
    bgm_norm_gains: dict[str, float] = {}
    for tr in music_list:
        tr_path = Path(tr["path"])
        key = str(tr_path.resolve())
        if key not in measured_bgm:
            pre_lufs = tr.get("measuredLufs")
            if pre_lufs is not None:
                try:
                    pf = float(pre_lufs)
                    if math.isfinite(pf):
                        measured_bgm[key] = {"valid": True, "input_i": pf, "input_tp": None}
                except (TypeError, ValueError):
                    pass
        if key not in measured_bgm:
            measured_bgm[key] = measure_audio_loudness(ffmpeg_bin, tr_path)
        b_i = measured_bgm[key].get("input_i")
        if b_i is not None and math.isfinite(float(b_i)):
            bgm_orig_values.append(float(b_i))
        bgm_norm_gains[key] = compute_safe_gain_db(
            b_i,
            BGM_TARGET_LUFS,
            BGM_GAIN_MIN_DB,
            BGM_GAIN_MAX_DB,
        )

    use_sidechain = bool(music_list and audio_path is not None)

    # Determine unified voiceover split points (after_hook intro + all chapter breathing pauses)
    if timeline_mapper is not None:
        leading_silence_sec, internal_splits = timeline_mapper.voice_split_insertions()
    elif after_hook_active:
        leading_silence_sec, internal_splits = (0.0, [(safe_hook_end_sec, safe_intro_sec)])
    else:
        leading_silence_sec, internal_splits = (safe_intro_sec, [])

    # Stage 1: Narrator voice prep (ZERO duration change: never silenceremove!)
    narr_chains: list[str] = []
    narr_sc_chains: list[str] = []
    if audio_path is not None:
        base_voice_prep = ",".join([
            "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo",
            f"highpass=f={VOICE_HIGHPASS_HZ}",
            f"volume={voice_gain_db:.3f}dB",
            f"alimiter=limit={VOICE_LIMITER_DB:.1f}dB:attack=5:release=50:level=false",
            "asetpts=PTS-STARTPTS",
        ])
        if internal_splits:
            # v4.2-A + v4.2-C sample-accurate 48kHz multi-split voiceover:
            #   [optional leading silence]
            # + [chunk_0 (15ms fade-out)] + [gap_0] + [chunk_1 (15ms fade-in/out)] + [gap_1] + ... + [tail (15ms fade-in)]
            # Independent `-i audio_path` inputs avoid any `asplit` libavfilter diamond deadlock.
            total_samples = max(1, int(round(safe_total_sec * 48000.0)))
            lead_samples = int(round(leading_silence_sec * 48000.0)) if leading_silence_sec > 1e-4 else 0

            def _append_multisplit_voice(out_label: str, tag_prefix: str) -> list[str]:
                nonlocal next_in_idx
                chains: list[str] = []
                concat_labels: list[str] = []

                if lead_samples > 0:
                    lead_lbl = f"{tag_prefix}_lead"
                    chains.append(
                        f"anullsrc=r=48000:cl=stereo,"
                        f"aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
                        f"atrim=start_sample=0:end_sample={lead_samples},asetpts=PTS-STARTPTS[{lead_lbl}]"
                    )
                    concat_labels.append(f"[{lead_lbl}]")

                prev_sample = 0
                for sp_idx, (split_orig_t, gap_dur_sec) in enumerate(internal_splits):
                    split_sample = max(prev_sample + 1, int(round(float(split_orig_t) * 48000.0)))
                    chunk_samples = split_sample - prev_sample
                    chunk_dur = chunk_samples / 48000.0
                    gap_samples = max(1, int(round(float(gap_dur_sec) * 48000.0)))
                    fade_out_s = min(0.015, max(0.002, chunk_dur * 0.25))
                    fade_out_st = max(0.0, chunk_dur - fade_out_s)

                    input_args.extend(["-i", str(audio_path)])
                    ch_in_idx = next_in_idx
                    next_in_idx += 1

                    chunk_steps = [
                        base_voice_prep,
                        f"apad=whole_len={split_sample}",
                        f"atrim=start_sample={prev_sample}:end_sample={split_sample}",
                        "asetpts=PTS-STARTPTS",
                    ]
                    if prev_sample > 0:
                        fade_in_s = min(0.015, max(0.002, chunk_dur * 0.25))
                        chunk_steps.append(f"afade=t=in:st=0:d={fade_in_s:.6f}")
                    chunk_steps.append(f"afade=t=out:st={fade_out_st:.6f}:d={fade_out_s:.6f}")

                    ch_lbl = f"{tag_prefix}_c{sp_idx}"
                    chains.append(f"[{ch_in_idx}:a]{','.join(chunk_steps)}[{ch_lbl}]")
                    concat_labels.append(f"[{ch_lbl}]")

                    gap_lbl = f"{tag_prefix}_g{sp_idx}"
                    chains.append(
                        f"anullsrc=r=48000:cl=stereo,"
                        f"aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
                        f"atrim=start_sample=0:end_sample={gap_samples},asetpts=PTS-STARTPTS[{gap_lbl}]"
                    )
                    concat_labels.append(f"[{gap_lbl}]")
                    prev_sample = split_sample

                # Final tail chunk after last insertion point
                input_args.extend(["-i", str(audio_path)])
                tail_in_idx = next_in_idx
                next_in_idx += 1
                tail_lbl = f"{tag_prefix}_tail"
                chains.append(
                    f"[{tail_in_idx}:a]{base_voice_prep},"
                    f"apad=whole_len={prev_sample + 2400},atrim=start_sample={prev_sample},"
                    f"asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.015000[{tail_lbl}]"
                )
                concat_labels.append(f"[{tail_lbl}]")

                chains.append(
                    f"{''.join(concat_labels)}concat=n={len(concat_labels)}:v=0:a=1,"
                    f"apad=whole_len={total_samples},atrim=start_sample=0:end_sample={total_samples},"
                    f"asetpts=PTS-STARTPTS,"
                    f"aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[{out_label}]"
                )
                return chains

            narr_chains = _append_multisplit_voice("narr_mix", "nmix")
            if use_sidechain:
                narr_sc_chains = _append_multisplit_voice("narr_sc", "nsc")
        else:
            input_args.extend(["-i", str(audio_path)])
            narr_in_idx = next_in_idx
            next_in_idx += 1
            narr_steps = [base_voice_prep]
            if leading_silence_sec > 0.001:
                intro_ms = int(round(leading_silence_sec * 1000.0))
                narr_steps.append(f"adelay={intro_ms}|{intro_ms}")
                narr_steps.append("asetpts=PTS-STARTPTS")
            narr_steps.append(f"apad=whole_dur={safe_total_sec:.4f}")
            narr_steps.append(f"atrim=0:{safe_total_sec:.4f}")
            narr_steps.append("asetpts=PTS-STARTPTS")
            narr_step_str = ",".join(narr_steps)
            narr_chains = [f"[{narr_in_idx}:a]{narr_step_str}[narr_mix]"]
            # Use a dedicated independent input for sidechain key `[narr_sc]` instead of `asplit`
            # to eliminate libavfilter diamond-graph backpressure deadlocks between `sidechaincompress` and `amix`.
            if use_sidechain:
                input_args.extend(["-i", str(audio_path)])
                narr_sc_idx = next_in_idx
                next_in_idx += 1
                narr_sc_chains = [f"[{narr_sc_idx}:a]{narr_step_str}[narr_sc]"]
    else:
        narr_chains = [
            f"anullsrc=r=48000:cl=stereo:d={safe_total_sec:.4f},"
            f"aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[narr_mix]"
        ]

    # Stage 1-IntroStinger: Optional intro stinger audio synced to intro window (0.0s or hook_end_sec)
    has_intro_stinger = False
    if intro_stinger_path is not None and safe_intro_sec > 0.05:
        stinger_start_sec = safe_hook_end_sec if after_hook_active else 0.0
        stinger_delay_ms = max(0, int(round(stinger_start_sec * 1000.0)))
        stinger_fade_out = min(0.25, safe_intro_sec * 0.2)
        stinger_fade_out_st = max(0.0, safe_intro_sec - stinger_fade_out)
        input_args.extend(["-i", str(intro_stinger_path)])
        filter_parts.append(
            f"[{next_in_idx}:a]"
            f"aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
            f"atrim=0:{safe_intro_sec:.4f},asetpts=PTS-STARTPTS,"
            f"afade=t=in:st=0:d=0.015,"
            f"afade=t=out:st={stinger_fade_out_st:.4f}:d={stinger_fade_out:.4f},"
            f"adelay={stinger_delay_ms}|{stinger_delay_ms},asetpts=PTS-STARTPTS[intro_stinger_bus]"
        )
        next_in_idx += 1
        has_intro_stinger = True

    # Stage 1A: AI Video natural ambient audio -> [ambient_bus]
    amb_labels: list[str] = []
    for idx, ev in enumerate(ambient_list):
        input_args.extend(["-i", str(ev["path"])])
        trim_start = max(0.0, float(ev.get("trimStartSec") or 0.0))
        tempo = max(0.25, min(4.0, float(ev.get("tempo") or 1.0)))
        active_out_dur = max(0.2, float(ev.get("activeOutDur") or 1.0))
        hold_pad_sec = max(0.0, float(ev.get("holdPadSec") or 0.0))
        raw_trim_dur = max(0.1, float(ev.get("rawTrimDur") or (active_out_dur * tempo)))
        if ev.get("globalStartSec") is not None:
            mapped_amb_sec = max(0.0, float(ev["globalStartSec"]))
        else:
            raw_amb_sec = max(0.0, float(ev.get("atSec") or 0.0))
            mapped_amb_sec = _map_narr_to_global(raw_amb_sec)
        delay_ms = max(0, int(round(mapped_amb_sec * 1000.0)))
        vol_db = float(ev.get("volumeDb", -22.0))

        fade_in = min(0.45, active_out_dur * 0.35)
        fade_out = min(0.55, active_out_dur * 0.45)
        fade_out_st = max(0.0, active_out_dur - fade_out)

        atempo_str = _build_atempo_chain(tempo)
        chain_steps = [
            f"atrim=start={trim_start:.4f}:duration={raw_trim_dur:.4f}",
            "asetpts=PTS-STARTPTS",
            "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo",
        ]
        if atempo_str:
            chain_steps.append(atempo_str)
        chain_steps.extend([
            f"atrim=duration={active_out_dur:.4f}",
            "asetpts=PTS-STARTPTS",
            f"afade=t=in:st=0:d={fade_in:.3f}",
            f"afade=t=out:st={fade_out_st:.3f}:d={fade_out:.3f}",
            f"volume={vol_db:.2f}dB",
        ])
        if hold_pad_sec > 0.01:
            chain_steps.append(f"apad=pad_dur={hold_pad_sec:.4f}")
        chain_steps.extend([
            f"adelay={delay_ms}|{delay_ms}",
            "asetpts=PTS-STARTPTS",
        ])
        lbl = f"amb{idx}"
        filter_parts.append(f"[{next_in_idx}:a]{','.join(chain_steps)}[{lbl}]")
        amb_labels.append(f"[{lbl}]")
        next_in_idx += 1

    # Stage 1B: Synthetic SFX -> [sfx_bus]
    sfx_labels: list[str] = []
    for idx, ev in enumerate(sfx_events):
        input_args.extend(["-i", str(ev["path"])])
        if ev.get("globalStartSec") is not None:
            mapped_sfx_sec = max(0.0, float(ev["globalStartSec"]))
        else:
            raw_sfx_sec = max(0.0, float(ev["atSec"]))
            mapped_sfx_sec = _map_narr_to_global(raw_sfx_sec)
        delay_ms = max(0, int(round(mapped_sfx_sec * 1000.0)))
        vol_db = float(ev["volumeDb"])
        lbl = f"sfx{idx}"
        filter_parts.append(
            f"[{next_in_idx}:a]"
            f"aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
            f"volume={vol_db:.2f}dB,adelay={delay_ms}|{delay_ms},asetpts=PTS-STARTPTS[{lbl}]"
        )
        sfx_labels.append(f"[{lbl}]")
        next_in_idx += 1

    # Stage 1B2: Real Cinematic SFX & v3.8-B Transition Audio Bridges (sfx-library/) -> [real_sfx_bus]
    real_sfx_labels: list[str] = []
    for idx, ev in enumerate(real_sfx_list):
        input_args.extend(["-i", str(ev["path"])])
        if ev.get("globalStartSec") is not None:
            mapped_start = max(0.0, float(ev["globalStartSec"]))
        else:
            raw_start = max(0.0, float(ev.get("startSec") or 0.0))
            mapped_start = _map_narr_to_global(raw_start)
        delay_ms = max(0, int(round(mapped_start * 1000.0)))
        max_dur = max(0.3, float(ev.get("durationSec") or 5.0))
        probed_dur = float(ev.get("probedDurationSec") or 0.0)
        eff_dur = min(max_dur, probed_dur) if probed_dur > 0.2 else max_dur
        ev_concept = str(ev.get("concept") or ev.get("categoryId") or ev.get("category") or "")
        ev_fname = Path(str(ev["path"])).name
        if micro_sfx.is_ambient_jl_cut_sfx(
            concept=ev_concept, file_name=ev_fname, file_path=str(ev["path"])
        ):
            fade_in, fade_out = micro_sfx.compute_jl_cut_sfx_envelope(
                eff_dur,
                concept=ev_concept,
                file_name=ev_fname,
                file_path=str(ev["path"]),
                requested_fade_in=ev.get("fadeInSec"),
                requested_fade_out=ev.get("fadeOutSec"),
            )
        else:
            fade_in = max(0.02, min(float(ev.get("fadeInSec") or 0.4), eff_dur * 0.4))
            fade_out = max(0.05, min(float(ev.get("fadeOutSec") or 0.8), eff_dur * 0.45))
        fade_out_st = max(0.0, eff_dur - fade_out)
        raw_eff_db = float(ev.get("effectiveDb", -14.0))
        if ev.get("source") == "extra_scene_sfx":
            eff_db = max(-40.0, min(0.0, raw_eff_db))
        else:
            eff_db = max(-30.0, min(-4.0, raw_eff_db))
        lbl = f"rsfx{idx}"
        filter_parts.append(
            f"[{next_in_idx}:a]"
            f"aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
            f"atrim=0:{max_dur:.4f},asetpts=PTS-STARTPTS,"
            f"afade=t=in:st=0:d={fade_in:.3f},"
            f"afade=t=out:st={fade_out_st:.4f}:d={fade_out:.3f},"
            f"volume={eff_db:.2f}dB,"
            f"adelay={delay_ms}|{delay_ms},asetpts=PTS-STARTPTS[{lbl}]"
        )
        real_sfx_labels.append(f"[{lbl}]")
        next_in_idx += 1

    # Stage 1C: v4.2-E Dynamic Local Ambience Audio Blocks (sfx-library/ambience/ -> [atmo_ambience_bus])
    atmo_amb_labels: list[str] = []
    for idx, blk in enumerate(ambience_block_list):
        blk_path = Path(blk["path"])
        g_start = max(0.0, float(blk.get("globalStartSec") or 0.0))
        blk_dur = max(0.25, float(blk.get("durationSec") or 0.0))
        if g_start >= safe_total_sec - 0.05:
            continue
        blk_dur = min(blk_dur, max(0.25, safe_total_sec - g_start))
        delay_ms = max(0, int(round(g_start * 1000.0)))
        fade_in = min(AMBIENCE_AUDIO_FADE_SEC, blk_dur * 0.40)
        fade_out = min(AMBIENCE_AUDIO_FADE_SEC, blk_dur * 0.40)
        fade_out_st = max(0.0, blk_dur - fade_out)
        base_db = float(blk.get("volumeDb", AMBIENCE_AUDIO_BASE_DB))
        input_args.extend(["-stream_loop", "-1", "-i", str(blk_path)])
        lbl = f"atmoa{idx}"
        filter_parts.append(
            f"[{next_in_idx}:a]"
            f"aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
            f"highpass=f=45,"
            f"atrim=0:{blk_dur:.4f},asetpts=PTS-STARTPTS,"
            f"afade=t=in:st=0:d={fade_in:.3f},"
            f"afade=t=out:st={fade_out_st:.4f}:d={fade_out:.3f},"
            f"volume={base_db:.2f}dB,"
            f"adelay={delay_ms}|{delay_ms},asetpts=PTS-STARTPTS[{lbl}]"
        )
        atmo_amb_labels.append(f"[{lbl}]")
        next_in_idx += 1

    # Stage 2: Background Music Auto-LUFS (-15.5 LUFS) + Vocal EQ Pocket + Breathing Sidechain Ducking
    has_music_bus = False
    breathing_floor_db = compute_bgm_breathing_floor_db(
        music_duck_db=music_duck_db,
        user_offset_db=music_volume_offset_db,
    )
    if music_list:
        min_track_dur = min(max(0.5, float(tr.get("durationSec") or 30.0)) for tr in music_list)
        crossfade_sec = min(3.0, max(0.2, min_track_dur * 0.35))
        playlist: list[dict] = []
        covered_dur = 0.0
        max_playlist_entries = 64
        while len(playlist) < max_playlist_entries:
            tr = music_list[len(playlist) % len(music_list)]
            tr_dur = max(0.5, float(tr.get("durationSec") or 30.0))
            if not playlist:
                covered_dur = tr_dur
            else:
                covered_dur += max(0.25, tr_dur - crossfade_sec)
            playlist.append(tr)
            if covered_dur >= safe_total_sec + 4.5:
                break

        mus_labels: list[str] = []
        leading_silence_trim = "silenceremove=start_periods=1:start_duration=0.05:start_threshold=-45dB"
        for m_idx, tr in enumerate(playlist):
            tr_path = Path(tr["path"])
            key = str(tr_path.resolve())
            norm_db = bgm_norm_gains.get(key, 0.0)
            input_args.extend(["-i", str(tr_path)])
            lbl = f"mus{m_idx}"
            filter_parts.append(
                f"[{next_in_idx}:a]"
                f"aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
                f"{leading_silence_trim},"
                f"volume={norm_db:.3f}dB,"
                f"asetpts=PTS-STARTPTS[{lbl}]"
            )
            mus_labels.append(f"[{lbl}]")
            next_in_idx += 1

        if len(mus_labels) == 1:
            stitched_lbl = mus_labels[0]
        else:
            prev_lbl = mus_labels[0]
            for cf_idx in range(1, len(mus_labels)):
                out_cf = f"mcf{cf_idx}"
                filter_parts.append(
                    f"{prev_lbl}{mus_labels[cf_idx]}"
                    f"acrossfade=d={crossfade_sec:.3f}:c1=tri:c2=tri[{out_cf}]"
                )
                prev_lbl = f"[{out_cf}]"
            stitched_lbl = prev_lbl

        duck_expr = build_music_ducking_volume_expr(
            intro_sec=safe_intro_sec,
            doc_end_sec=effective_doc_end,
            full_db=music_intro_full_db,
            duck_db=breathing_floor_db,
            fade_down_sec=music_fade_down_sec,
            fade_up_sec=music_fade_up_sec,
            outro_sec=safe_outro_sec,
            intro_placement=eff_placement,
            hook_end_sec=safe_hook_end_sec,
        )
        head_fade_in = 0.30 if (safe_intro_sec > 0.05 and not after_hook_active) else min(0.8, safe_total_sec * 0.25)
        tail_fade_out = min(
            max(0.4, float(music_outro_fade_out_sec)),
            max(0.4, safe_total_sec * 0.45),
        )
        tail_fade_st = max(0.0, safe_total_sec - tail_fade_out)

        music_pre_steps = [
            f"apad=whole_dur={safe_total_sec:.4f}",
            f"atrim=0:{safe_total_sec:.4f}",
            "asetpts=PTS-STARTPTS",
            f"afade=t=in:st=0:d={head_fade_in:.3f}",
            f"volume='{duck_expr}':eval=frame",
        ]
        # v4.0-A + v4.2-C: Cinematic Chapter Music Swell (+5.0 dB full breathing window bell-curve
        # when chapter pauses are active; +4.5 dB point swell otherwise; 0ms drift)
        swell_min_sec = (
            0.0
            if after_hook_active
            else ((safe_intro_sec + max(0.2, float(music_fade_down_sec))) if safe_intro_sec > 0.05 else 0.0)
        )
        swell_max_sec = max(swell_min_sec, min(safe_total_sec, effective_doc_end - 0.10))
        filtered_swell_times = (
            [
                t_sw for t_sw in (chapter_swell_times or [])
                if not (safe_hook_end_sec - 0.6 <= float(t_sw) <= safe_hook_end_sec + safe_intro_sec + 0.6)
            ]
            if after_hook_active
            else chapter_swell_times
        )
        chapter_swell_expr = build_chapter_swell_volume_expr(
            chapter_swell_times=filtered_swell_times,
            swell_db=BGM_CHAPTER_SWELL_DB,
            pre_sec=BGM_CHAPTER_SWELL_PRE_SEC,
            post_sec=BGM_CHAPTER_SWELL_POST_SEC,
            min_active_sec=swell_min_sec,
            max_active_sec=swell_max_sec,
            chapter_pause_windows=eff_pause_windows,
            pause_swell_db=BGM_CHAPTER_PAUSE_SWELL_DB,
        )
        if chapter_swell_expr:
            music_pre_steps.append(f"volume='{chapter_swell_expr}':eval=frame")

        # Vocal Clarity EQ Pocket (800 Hz - 3.2 kHz) ONLY over active narration spans
        # (excluded during intro, outro, and chapter breathing pauses so music breathes warm & full)
        if use_sidechain:
            if after_hook_active:
                post_eq_start = min(safe_total_sec, safe_hook_end_sec + safe_intro_sec)
                post_eq_end = max(post_eq_start, min(safe_total_sec, effective_doc_end))
                base_eq_spans = [
                    (0.0, safe_hook_end_sec),
                    (post_eq_start, post_eq_end),
                ]
            else:
                eq_start = max(0.0, safe_intro_sec)
                eq_end = max(eq_start, min(safe_total_sec, effective_doc_end))
                base_eq_spans = [(eq_start, eq_end)]

            active_eq_spans = _subtract_time_windows(base_eq_spans, eff_pause_windows)
            if active_eq_spans:
                eq_enable = "+".join(f"between(t,{s:.4f},{e:.4f})" for s, e in active_eq_spans)
                music_pre_steps.append(
                    f"equalizer=f={BGM_VOCAL_EQ_FREQ_HZ}:width_type=q:width={BGM_VOCAL_EQ_Q:.2f}:"
                    f"g={BGM_VOCAL_EQ_GAIN_DB:.1f}:enable='{eq_enable}'"
                )

        if use_sidechain:
            music_pre_steps.append("aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo")
            filter_parts.append(f"{stitched_lbl}{','.join(music_pre_steps)}[music_pre]")
            # Emit independent narrator mix & sidechain key chains before sidechaincompress consumes [narr_sc]
            filter_parts.extend(narr_chains)
            filter_parts.extend(narr_sc_chains)
            filter_parts.append(
                f"[music_pre][narr_sc]sidechaincompress="
                f"threshold={BGM_SIDECHAIN_THRESHOLD}:ratio={BGM_SIDECHAIN_RATIO}:"
                f"attack={BGM_SIDECHAIN_ATTACK_MS:.1f}:release={BGM_SIDECHAIN_RELEASE_MS:.1f}:"
                f"knee={BGM_SIDECHAIN_KNEE:.1f}[music_ducked]"
            )
            tail_chain = f"[music_ducked]afade=t=out:st={tail_fade_st:.4f}:d={tail_fade_out:.3f}"
        else:
            filter_parts.extend(narr_chains)
            music_pre_steps.append(f"afade=t=out:st={tail_fade_st:.4f}:d={tail_fade_out:.3f}")
            tail_chain = f"{stitched_lbl}{','.join(music_pre_steps)}"

        if tap_music_bus:
            filter_parts.append(f"{tail_chain},asplit=2[music_bus][music_bus_tap]")
        else:
            filter_parts.append(f"{tail_chain}[music_bus]")
        has_music_bus = True
    else:
        filter_parts.extend(narr_chains)

    stage2_inputs: list[str] = ["[narr_mix]"]
    if has_intro_stinger:
        stage2_inputs.append("[intro_stinger_bus]")
    if amb_labels:
        _fold_audio_bus(amb_labels, "ambient_bus", "amb", filter_parts)
        stage2_inputs.append("[ambient_bus]")
    if sfx_labels:
        _fold_audio_bus(sfx_labels, "sfx_bus", "sfx", filter_parts)
        stage2_inputs.append("[sfx_bus]")
    if real_sfx_labels:
        _fold_audio_bus(real_sfx_labels, "real_sfx_bus", "rsfx", filter_parts)
        stage2_inputs.append("[real_sfx_bus]")
    if atmo_amb_labels:
        _fold_audio_bus(atmo_amb_labels, "atmo_amb_raw", "atmoa", filter_parts)
        atmo_post_steps = [
            f"apad=whole_dur={safe_total_sec:.4f}",
            f"atrim=0:{safe_total_sec:.4f}",
            "asetpts=PTS-STARTPTS",
        ]
        # Subtle vocal clarity notch under speech & natural +2.0 dB breathing swell during chapter pauses
        if eff_pause_windows:
            atmo_breath_expr = build_chapter_swell_volume_expr(
                chapter_swell_times=[],
                chapter_pause_windows=eff_pause_windows,
                pause_swell_db=AMBIENCE_PAUSE_BREATH_DB,
            )
            if atmo_breath_expr:
                atmo_post_steps.append(f"volume='{atmo_breath_expr}':eval=frame")
        if audio_path is not None:
            atmo_post_steps.append("equalizer=f=1800:width_type=q:width=1.0:g=-2.5")
        filter_parts.append(f"[atmo_amb_raw]{','.join(atmo_post_steps)}[atmo_ambience_bus]")
        stage2_inputs.append("[atmo_ambience_bus]")
    if has_music_bus:
        stage2_inputs.append("[music_bus]")

    limiter_suffix = ",alimiter=limit=-1.0dB:attack=5:release=50:level=false" if apply_final_limiter else ""
    if len(stage2_inputs) == 1:
        filter_parts.append(
            f"[narr_mix]atrim=0:{safe_total_sec:.4f},asetpts=PTS-STARTPTS{limiter_suffix}[aout]"
        )
    else:
        filter_parts.append(
            f"{''.join(stage2_inputs)}amix=inputs={len(stage2_inputs)}:duration=first:"
            f"dropout_transition=0:normalize=0,atrim=0:{safe_total_sec:.4f},"
            f"asetpts=PTS-STARTPTS{limiter_suffix}[aout]"
        )

    bgm_orig_avg = (sum(bgm_orig_values) / len(bgm_orig_values)) if bgm_orig_values else None
    meta = {
        "voice_loudness": eff_voice_loudness,
        "voice_orig_lufs": eff_voice_loudness.get("input_i") if eff_voice_loudness else None,
        "voice_gain_db": voice_gain_db,
        "bgm_loudness_map": measured_bgm,
        "bgm_norm_gains": bgm_norm_gains,
        "bgm_orig_lufs": bgm_orig_avg,
        "bgm_breathing_floor_db": breathing_floor_db,
        "use_sidechain": use_sidechain,
        "has_music_bus": has_music_bus,
        "total_sec": safe_total_sec,
        "chapter_pause_windows": eff_pause_windows,
        "voice_split_count": len(internal_splits),
    }
    return input_args, filter_parts, meta


def build_broadcast_audio_mix_command(
    ffmpeg_bin: str,
    audio_path: Path | None,
    sfx_events: list[dict],
    total_video_sec: float,
    out_wav_path: Path,
    filter_script_path: Path | None = None,
    ai_audio_events: list[dict] | None = None,
    real_sfx_events: list[dict] | None = None,
    intro_offset_sec: float = 0.0,
    doc_end_sec: float | None = None,
    outro_sec: float = 0.0,
    music_tracks: list[dict] | None = None,
    music_duck_db: float = BGM_DEFAULT_LEGACY_DUCK_DB,
    music_volume_offset_db: float | None = None,
    music_intro_full_db: float = -1.5,
    music_fade_down_sec: float = 1.3,
    music_fade_up_sec: float = 1.2,
    music_outro_fade_out_sec: float = 2.5,
    chapter_swell_times: list[float] | None = None,
    voice_loudness: dict | None = None,
    bgm_loudness_map: dict[str, dict] | None = None,
    music_bus_out_path: Path | None = None,
    intro_placement: str = "start",
    hook_end_sec: float = 0.0,
    intro_stinger_path: Path | None = None,
    timeline_mapper: TimelineOffsetMapper | None = None,
    chapter_pause_windows: list[tuple[float, float]] | None = None,
    ambience_blocks: list[dict] | None = None,
) -> tuple[list[str], dict]:
    """
    Builds an audio-only FFmpeg command rendering the 4-stage broadcast mix into a
    32-bit float 48kHz stereo WAV (`out_wav_path`) ready for 2-pass linear `-14.0 LUFS` mastering.
    Optionally taps the isolated `[music_bus]` to `music_bus_out_path` for verification/QA.
    """
    tap_music = bool(music_bus_out_path is not None and music_tracks)
    input_args, filter_parts, meta = _build_broadcast_audio_filtergraph(
        ffmpeg_bin=ffmpeg_bin,
        audio_path=audio_path,
        sfx_events=sfx_events,
        total_video_sec=total_video_sec,
        start_input_idx=0,
        ai_audio_events=ai_audio_events,
        real_sfx_events=real_sfx_events,
        intro_offset_sec=intro_offset_sec,
        doc_end_sec=doc_end_sec,
        outro_sec=outro_sec,
        music_tracks=music_tracks,
        music_duck_db=music_duck_db,
        music_volume_offset_db=music_volume_offset_db,
        music_intro_full_db=music_intro_full_db,
        music_fade_down_sec=music_fade_down_sec,
        music_fade_up_sec=music_fade_up_sec,
        music_outro_fade_out_sec=music_outro_fade_out_sec,
        chapter_swell_times=chapter_swell_times,
        voice_loudness=voice_loudness,
        bgm_loudness_map=bgm_loudness_map,
        apply_final_limiter=False,
        tap_music_bus=tap_music,
        intro_placement=intro_placement,
        hook_end_sec=hook_end_sec,
        intro_stinger_path=intro_stinger_path,
        timeline_mapper=timeline_mapper,
        chapter_pause_windows=chapter_pause_windows,
        ambience_blocks=ambience_blocks,
    )

    cmd: list[str] = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel", "error",
        *input_args,
    ]
    script_content = ";\n".join(filter_parts) + "\n"
    if filter_script_path is not None:
        filter_script_path.parent.mkdir(parents=True, exist_ok=True)
        filter_script_path.write_text(script_content, encoding="utf-8")
        cmd.extend(["-filter_complex_script", str(filter_script_path)])
    else:
        cmd.extend(["-filter_complex", ";".join(filter_parts)])

    out_wav_path.parent.mkdir(parents=True, exist_ok=True)
    cmd.extend([
        "-map", "[aout]",
        "-c:a", "pcm_f32le",
        "-ar", "48000",
        "-ac", "2",
        str(out_wav_path),
    ])
    if tap_music and music_bus_out_path is not None:
        music_bus_out_path.parent.mkdir(parents=True, exist_ok=True)
        cmd.extend([
            "-map", "[music_bus_tap]",
            "-c:a", "pcm_f32le",
            "-ar", "48000",
            "-ac", "2",
            str(music_bus_out_path),
        ])
    return cmd, meta


def _tp_safe_limiter(limit_db: float) -> str:
    """v4.0-D: True-Peak-safe final limiter.

    A plain sample-peak `alimiter` leaves inter-sample overs (hard percussion + speech transients can sit
    1-3 dB above the sample peak), which 320k AAC then pushes above -1.0 dBTP. Limiting on a 4x oversampled
    (192 kHz) grid makes the limiter act on the *true* peak; result is brought back to 48 kHz.
    """
    return (
        f"aresample=192000,alimiter=limit={limit_db:.2f}dB:attack=5:release=50:level=false,"
        f"aresample=48000"
    )

def master_audio_broadcast_2pass(
    ffmpeg_bin: str,
    input_wav: Path,
    output_wav: Path,
    target_i: float = BROADCAST_TARGET_LUFS,
    target_tp: float = BROADCAST_LOUDNORM_TP,
    target_lra: float = BROADCAST_TARGET_LRA,
    exact_duration_sec: float | None = None,
) -> dict:
    """
    True 2-pass linear YouTube Broadcast Master (`-14.0 LUFS` / True Peak `<= -1.0 dBTP` even after AAC encode):
      Pass 1: Measures integrated LUFS, LRA, True Peak, threshold, and offset via `loudnorm` (`TP=-2.0`).
      Pass 2: Runs `loudnorm=linear=true` (`TP=-2.0`) + transparent safety `alimiter=limit=-1.8dB:attack=5:release=50:level=false`
              so there is zero dynamic pumping AND post-AAC TruePeak stays strictly `<= -1.0 dBTP`.
    """
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    safe_limiter_db = min(BROADCAST_FINAL_LIMITER_DB, float(target_tp))
    pass1 = measure_audio_loudness(
        ffmpeg_bin,
        input_wav,
        target_i=target_i,
        target_tp=target_tp,
        target_lra=target_lra,
    )
    dur_trim = (
        f",atrim=0:{float(exact_duration_sec):.4f},asetpts=PTS-STARTPTS"
        if (exact_duration_sec is not None and float(exact_duration_sec) > 0.1)
        else ""
    )

    if not pass1.get("valid") or pass1.get("input_i") is None:
        # Silent input fallback — preserve exact duration without crashing
        cmd_silent = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-i", str(input_wav),
            "-af", f"{_tp_safe_limiter(BROADCAST_FINAL_LIMITER_DB)}{dur_trim}",
            "-c:a", "pcm_s24le",
            "-ar", "48000",
            "-ac", "2",
            str(output_wav),
        ]
        run_cmd(cmd_silent, "Broadcast Master (sessiz fallback)")
        final_metrics = measure_audio_loudness(
            ffmpeg_bin, output_wav, target_i=target_i, target_tp=target_tp, target_lra=target_lra
        )
        return {"pass1": pass1, "final": final_metrics, "mode": "silent_fallback"}

    m_i = float(pass1["input_i"])
    m_tp = float(pass1["input_tp"]) if pass1.get("input_tp") is not None else -1.5
    m_lra = max(0.1, float(pass1["input_lra"])) if pass1.get("input_lra") is not None else 5.0
    m_thresh = float(pass1["input_thresh"]) if pass1.get("input_thresh") is not None else -26.0
    m_offset = float(pass1["target_offset"]) if pass1.get("target_offset") is not None else 0.0

    predicted_linear_tp = m_tp + (target_i - m_i)
    can_try_linear_loudnorm = (
        m_lra <= target_lra
        and predicted_linear_tp <= target_tp
        and -70.0 <= m_i <= 0.0
    )

    mode = "linear_trim_limiter_fallback"
    used_linear_loudnorm = False

    if can_try_linear_loudnorm:
        ln_filter = (
            f"loudnorm=I={target_i:.1f}:TP={target_tp:.1f}:LRA={target_lra:.1f}:linear=true:"
            f"measured_I={m_i:.2f}:measured_LRA={m_lra:.2f}:measured_TP={m_tp:.2f}:"
            f"measured_thresh={m_thresh:.2f}:offset={m_offset:.2f}:print_format=json,"
            f"{_tp_safe_limiter(BROADCAST_FINAL_LIMITER_DB)}{dur_trim}"
        )
        cmd_p2 = [
            ffmpeg_bin,
            "-nostdin",
            "-y",
            "-hide_banner",
            "-nostats",
            "-i", str(input_wav),
            "-af", ln_filter,
            "-c:a", "pcm_s24le",
            "-ar", "48000",
            "-ac", "2",
            str(output_wav),
        ]
        try:
            with tempfile.TemporaryFile(mode="w+b") as err_file:
                proc_p2 = subprocess.run(
                    cmd_p2,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=err_file,
                    timeout=DEFAULT_LOUDNORM_TIMEOUT_SEC,
                    **get_subprocess_priority_kwargs(),
                )
                err_file.seek(0)
                p2_err_txt = err_file.read().decode("utf-8", errors="replace")
            if proc_p2.returncode == 0 and output_wav.is_file() and output_wav.stat().st_size > 0:
                p2_info = parse_loudnorm_json(p2_err_txt)
                if p2_info.get("normalization_type") == "linear":
                    used_linear_loudnorm = True
                    mode = "linear_2pass"
        except subprocess.TimeoutExpired:
            used_linear_loudnorm = False

    if not used_linear_loudnorm:
        # Constant measured linear gain + transparent lookahead true-peak safety limiter (zero pumping!)
        trim_db = compute_safe_gain_db(m_i, target_i, -18.0, 18.0)
        af_fb = (
            f"volume={trim_db:.3f}dB,"
            f"{_tp_safe_limiter(safe_limiter_db)}{dur_trim}"
        )
        cmd_fb = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-i", str(input_wav),
            "-af", af_fb,
            "-c:a", "pcm_s24le",
            "-ar", "48000",
            "-ac", "2",
            str(output_wav),
        ]
        run_cmd(cmd_fb, "Broadcast Master (dogrusal trim + alimiter fallback)")

        # Single bounded makeup refinement if heavy transient limiting pulled LUFS >0.6 dB off target
        check_fb = measure_audio_loudness(
            ffmpeg_bin, output_wav, target_i=target_i, target_tp=target_tp, target_lra=target_lra
        )
        cur_i = check_fb.get("input_i")
        if cur_i is not None and abs(float(cur_i) - target_i) > 0.6:
            refine_db = max(-3.5, min(3.5, target_i - float(cur_i)))
            af_ref = (
                f"volume={trim_db + refine_db:.3f}dB,"
                f"{_tp_safe_limiter(safe_limiter_db)}{dur_trim}"
            )
            cmd_ref = [
                ffmpeg_bin,
                "-y",
                "-hide_banner",
                "-loglevel", "error",
                "-i", str(input_wav),
                "-af", af_ref,
                "-c:a", "pcm_s24le",
                "-ar", "48000",
                "-ac", "2",
                str(output_wav),
            ]
            run_cmd(cmd_ref, "Broadcast Master (dogrusal trim + alimiter ince ayar)")

    final_metrics = measure_audio_loudness(
        ffmpeg_bin,
        output_wav,
        target_i=target_i,
        target_tp=target_tp,
        target_lra=target_lra,
    )
    return {
        "pass1": pass1,
        "final": final_metrics,
        "mode": mode,
    }


def run_broadcast_audio_pipeline(
    ffmpeg_bin: str,
    tmp_dir: Path,
    audio_path: Path | None,
    sfx_events: list[dict],
    total_video_sec: float,
    ai_audio_events: list[dict] | None = None,
    real_sfx_events: list[dict] | None = None,
    intro_offset_sec: float = 0.0,
    doc_end_sec: float | None = None,
    outro_sec: float = 0.0,
    music_tracks: list[dict] | None = None,
    music_duck_db: float = BGM_DEFAULT_LEGACY_DUCK_DB,
    music_volume_offset_db: float | None = None,
    music_intro_full_db: float = -1.5,
    music_fade_down_sec: float = 1.3,
    music_fade_up_sec: float = 1.2,
    music_outro_fade_out_sec: float = 2.5,
    chapter_swell_times: list[float] | None = None,
    emit_logs: bool = True,
    music_bus_out_path: Path | None = None,
    intro_placement: str = "start",
    hook_end_sec: float = 0.0,
    intro_stinger_path: Path | None = None,
    timeline_mapper: TimelineOffsetMapper | None = None,
    chapter_pause_windows: list[tuple[float, float]] | None = None,
    ambience_blocks: list[dict] | None = None,
) -> dict:
    """
    Executes the full v3.9-B + v4.0-A + v4.2-C 4-stage broadcast audio mastering pipeline:
      1) Source narration LUFS measurement + proactive health check (`[AUDIO-WARN]`)
      2) Multi-bus broadcast mix (Voice -15.5 LUFS + sample-exact 48kHz splits + Auto-Norm BGM
         -15.5 LUFS + -16.0 dB breathing floor + +5.0 dB Chapter Pause Swell + Vocal EQ 1800Hz/-4dB
         + Breathing Sidechain + SFX/Bridges) -> `mixed_audio.wav`
      3) True 2-pass linear YouTube Broadcast Master (-14.0 LUFS / TP=-2.0 + -1.8dB safety alimiter
         for guaranteed post-AAC True Peak <= -1.0 dBTP) -> `mastered_audio.wav`
      4) Returns mastered path, loudness stats, warnings, and `[AUDIO-MASTER]` summary line.
    """
    tmp_dir.mkdir(parents=True, exist_ok=True)
    voice_loudness = (
        measure_audio_loudness(ffmpeg_bin, audio_path)
        if audio_path is not None
        else None
    )
    health_warnings = (
        analyze_narration_health(voice_loudness, emit_print=emit_logs)
        if audio_path is not None
        else []
    )

    # Pre-decode compressed narration once to 48kHz PCM WAV when multi-split reads it multiple times
    mix_audio_path = audio_path
    if audio_path is not None and timeline_mapper is not None:
        _, split_list = timeline_mapper.voice_split_insertions()
        if len(split_list) >= 2 and audio_path.suffix.lower() != ".wav":
            pcm_voice_wav = tmp_dir / "voice_48k_src.wav"
            decode_cmd = [
                ffmpeg_bin,
                "-y",
                "-hide_banner",
                "-loglevel", "error",
                "-i", str(audio_path),
                "-c:a", "pcm_f32le",
                "-ar", "48000",
                "-ac", "2",
                str(pcm_voice_wav),
            ]
            run_cmd(decode_cmd, "Anlatici sesi 48kHz PCM on-cozumleme")
            mix_audio_path = pcm_voice_wav

    mixed_wav = tmp_dir / "mixed_audio.wav"
    mastered_wav = tmp_dir / "mastered_audio.wav"
    filter_script_path = tmp_dir / "broadcast_audio_filtergraph.txt"

    mix_cmd, mix_meta = build_broadcast_audio_mix_command(
        ffmpeg_bin=ffmpeg_bin,
        audio_path=mix_audio_path,
        sfx_events=sfx_events,
        total_video_sec=total_video_sec,
        out_wav_path=mixed_wav,
        filter_script_path=filter_script_path,
        ai_audio_events=ai_audio_events,
        real_sfx_events=real_sfx_events,
        intro_offset_sec=intro_offset_sec,
        doc_end_sec=doc_end_sec,
        outro_sec=outro_sec,
        music_tracks=music_tracks,
        music_duck_db=music_duck_db,
        music_volume_offset_db=music_volume_offset_db,
        music_intro_full_db=music_intro_full_db,
        music_fade_down_sec=music_fade_down_sec,
        music_fade_up_sec=music_fade_up_sec,
        music_outro_fade_out_sec=music_outro_fade_out_sec,
        chapter_swell_times=chapter_swell_times,
        voice_loudness=voice_loudness,
        music_bus_out_path=music_bus_out_path,
        intro_placement=intro_placement,
        hook_end_sec=hook_end_sec,
        intro_stinger_path=intro_stinger_path,
        timeline_mapper=timeline_mapper,
        chapter_pause_windows=chapter_pause_windows,
        ambience_blocks=ambience_blocks,
    )
    run_cmd(mix_cmd, "Broadcast 4-asamali ses miksaji")

    master_info = master_audio_broadcast_2pass(
        ffmpeg_bin=ffmpeg_bin,
        input_wav=mixed_wav,
        output_wav=mastered_wav,
        target_i=BROADCAST_TARGET_LUFS,
        target_tp=BROADCAST_LOUDNORM_TP,
        target_lra=BROADCAST_TARGET_LRA,
        exact_duration_sec=total_video_sec,
    )
    final_metrics = master_info["final"]
    report_line = format_broadcast_master_report(
        voice_orig_lufs=mix_meta.get("voice_orig_lufs"),
        bgm_orig_lufs=mix_meta.get("bgm_orig_lufs"),
        final_lufs=final_metrics.get("input_i"),
        final_tp=final_metrics.get("input_tp"),
    )
    return {
        "mixed_wav": mixed_wav,
        "mastered_wav": mastered_wav,
        "music_bus_wav": music_bus_out_path,
        "voice_loudness": voice_loudness,
        "health_warnings": health_warnings,
        "mix_meta": mix_meta,
        "master_info": master_info,
        "final_metrics": final_metrics,
        "report_line": report_line,
    }


def build_final_video_audio_mux_command(
    ffmpeg_bin: str,
    concat_list_path: Path,
    mastered_audio_path: Path,
    final_output: Path,
    is_concat_list: bool = True,
    aac_encoder: str | None = None,
) -> list[str]:
    """Losslessly muxes video (`-c:v copy`) with mastered stereo broadcast WAV -> 48kHz 320k AAC."""
    cmd: list[str] = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel", "error",
    ]
    if is_concat_list:
        cmd.extend(["-f", "concat", "-safe", "0", "-i", str(concat_list_path)])
    else:
        cmd.extend(["-i", str(concat_list_path)])
    cmd.extend(["-i", str(mastered_audio_path)])

    chosen_aac = aac_encoder or detect_aac_encoder(ffmpeg_bin)
    cmd.extend([
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "copy",
        "-c:a", chosen_aac,
        "-ar", "48000",
        "-ac", "2",
        "-b:a", "320k",
        "-movflags", "+faststart",
        str(final_output),
    ])
    return cmd


def build_cta_overlay_composite_command(
    ffmpeg_bin: str,
    base_video_path: Path,
    cta_overlays: list[dict],
    final_output: Path,
    enc_args: list[str],
    fps: int = 30,
    is_concat_list: bool = False,
    audio_path: Path | None = None,
    audio_copy: bool = False,
    aac_encoder: str | None = None,
    expected_frames: int | None = None,
    threads: int = 0,
) -> list[str]:
    """
    Builds a zero-drift (`0.0000s` drift) FFmpeg command compositing transparent RGBA `.mov`
    YouTube CTA overlays onto `base_video_path` using `-itsoffset` + `overlay=eof_action=pass:shortest=0`
    with exact `between(t, start, end)` gating and `format=yuv420p` (Intel QSV / NVENC / libx264 safe).
    """
    valid_overlays: list[dict] = []
    for ov in (cta_overlays or []):
        if not isinstance(ov, dict):
            continue
        raw_p = ov.get("path")
        if not raw_p:
            continue
        ov_p = Path(raw_p)
        if not ov_p.is_file():
            continue
        start_sec = max(0.0, float(ov.get("globalStartSec", ov.get("startSec", 0.0))))
        dur_sec = max(0.2, float(ov.get("durationSec", 4.5)))
        end_sec = max(start_sec + 0.1, float(ov.get("globalEndSec", start_sec + dur_sec)))
        valid_overlays.append({
            "path": ov_p,
            "startSec": start_sec,
            "endSec": end_sec,
            "variant": str(ov.get("variant") or "cta"),
        })

    if not valid_overlays:
        raise ValueError("build_cta_overlay_composite_command requires at least one valid overlay file.")

    cmd: list[str] = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel", "error",
    ]
    if is_concat_list:
        cmd.extend(["-f", "concat", "-safe", "0", "-i", str(base_video_path)])
    else:
        cmd.extend(["-i", str(base_video_path)])

    has_audio = audio_path is not None and Path(audio_path).is_file()
    if has_audio:
        cmd.extend(["-i", str(audio_path)])

    ov_start_idx = 2 if has_audio else 1
    filter_parts: list[str] = []
    prev_lbl = "[0:v]"
    for i, ov in enumerate(valid_overlays):
        cmd.extend(["-itsoffset", f"{ov['startSec']:.4f}", "-i", str(ov["path"])])
        in_idx = ov_start_idx + i
        is_last = i == len(valid_overlays) - 1
        out_lbl = "[vout]" if is_last else f"[cta_v{i}]"
        fmt_suffix = ",format=yuv420p" if is_last else ""
        filter_parts.append(
            f"{prev_lbl}[{in_idx}:v]"
            f"overlay=x=0:y=0:eof_action=pass:shortest=0:format=yuv420:"
            f"enable='between(t,{ov['startSec']:.4f},{ov['endSec']:.4f})'"
            f"{fmt_suffix}{out_lbl}"
        )
        prev_lbl = out_lbl

    cmd.extend([
        "-filter_complex", ";".join(filter_parts),
        "-map", "[vout]",
        *enc_args,
        "-r", str(max(1, int(fps))),
        "-vsync", "cfr",
    ])
    if threads and threads > 0:
        cmd.extend(["-threads", str(int(threads))])
    if expected_frames is not None and int(expected_frames) > 0:
        cmd.extend(["-frames:v", str(int(expected_frames))])

    if has_audio:
        cmd.extend(["-map", "1:a:0"])
        if audio_copy:
            cmd.extend(["-c:a", "copy"])
        else:
            chosen_aac = aac_encoder or detect_aac_encoder(ffmpeg_bin)
            cmd.extend(["-c:a", chosen_aac, "-ar", "48000", "-ac", "2", "-b:a", "320k"])
    else:
        cmd.extend(["-an"])

    if final_output.suffix.lower() != ".mov":
        cmd.extend(["-movflags", "+faststart"])
    cmd.append(str(final_output))
    return cmd


def _resolve_youtube_cta_enabled(
    timeline_data: dict,
    brand_cfg: dict,
    studio_defaults_path: Path,
    cli_no_cta: bool = False,
) -> bool:
    """Resolves `youtubeCtaEnabled` (default True) with backward-compatible fallback chain."""
    if cli_no_cta:
        return False
    if "youtubeCtaEnabled" in timeline_data and isinstance(timeline_data["youtubeCtaEnabled"], bool):
        return bool(timeline_data["youtubeCtaEnabled"])
    if "youtubeCtaEnabled" in brand_cfg and isinstance(brand_cfg["youtubeCtaEnabled"], bool):
        return bool(brand_cfg["youtubeCtaEnabled"])
    if studio_defaults_path.is_file():
        try:
            raw_sd = json.loads(studio_defaults_path.read_text(encoding="utf-8-sig"))
            if isinstance(raw_sd, dict) and isinstance(raw_sd.get("youtubeCtaEnabled"), bool):
                return bool(raw_sd["youtubeCtaEnabled"])
        except Exception:
            pass
    return True


def _prepare_cached_cta_overlay_files(
    cta_plans: list[dict],
    repo_root_dir: Path,
    ffmpeg_bin: str,
    fps: int = 30,
    channel_name_override: str | None = None,
    farewell_text_override: str | None = None,
    project_dir: Path | None = None,
    logo_path_override: Path | str | None = None,
) -> list[dict]:
    """
    Ensures cached RGBA `.mov` files exist in `brand-assets/cta-cache/` for each planned CTA
    and returns enriched overlay dicts containing `path`. Falls back gracefully if Playwright is missing.
    """
    if not cta_plans:
        return []
    motion_dir = repo_root_dir / "motion-engine"
    if str(motion_dir) not in sys.path:
        sys.path.insert(0, str(motion_dir))
    try:
        import render_cta_overlays  # noqa: E402
    except Exception as exc:
        print(f"[CTA-UYARI] render_cta_overlays modulu yuklenemedi ({exc}) — CTA overlay atlandi.", flush=True)
        return []

    legacy_plans = [p for p in cta_plans if not p.get("isCustomPlacement")]
    custom_plans = [p for p in cta_plans if p.get("isCustomPlacement")]

    rendered_legacy_map: dict[str, dict] = {}
    rendered_custom_map: dict[str, dict] = {}

    if legacy_plans:
        needed_variants = list(dict.fromkeys(str(p["variant"]) for p in legacy_plans if p.get("variant")))
        try:
            rendered_legacy_map = render_cta_overlays.ensure_cta_overlays(
                variants=needed_variants,
                cache_dir=repo_root_dir / "brand-assets" / "cta-cache",
                project_dir=project_dir,
                brand_dir=repo_root_dir / "brand-assets",
                studio_defaults_path=repo_root_dir / "belgeselci" / "studio-defaults.json",
                channel_name=channel_name_override,
                logo_path=logo_path_override,
                farewell_text=farewell_text_override,
                fps=fps,
                ffmpeg_bin=ffmpeg_bin,
            )
        except Exception as exc:
            print(f"[CTA-UYARI] YouTube CTA RGBA overlay hazirlanamadi ({exc}) — temiz video ile devam ediliyor.", flush=True)

    if custom_plans and hasattr(render_cta_overlays, "ensure_custom_cta_overlays"):
        try:
            rendered_custom_map = render_cta_overlays.ensure_custom_cta_overlays(
                custom_plans=custom_plans,
                cache_dir=repo_root_dir / "brand-assets" / "cta-cache",
                project_dir=project_dir,
                brand_dir=repo_root_dir / "brand-assets",
                studio_defaults_path=repo_root_dir / "belgeselci" / "studio-defaults.json",
                channel_name=channel_name_override,
                logo_path=logo_path_override,
                fps=fps,
                ffmpeg_bin=ffmpeg_bin,
            )
        except Exception as exc:
            print(f"[CTA-UYARI] Ozel YouTube CTA RGBA overlay hazirlanamadi ({exc}) — temiz video ile devam ediliyor.", flush=True)

    enriched: list[dict] = []
    for p in cta_plans:
        if p.get("isCustomPlacement"):
            inst_id = str(p.get("instanceId") or "")
            info = rendered_custom_map.get(inst_id)
        else:
            v = str(p.get("variant") or "")
            info = rendered_legacy_map.get(v)
        if not info or not info.get("path"):
            continue
        ov_path = Path(str(info["path"]))
        if not ov_path.is_file() or ov_path.stat().st_size <= 0:
            continue
        item = dict(p)
        item["path"] = ov_path
        item["cached"] = bool(info.get("cached", False))
        enriched.append(item)
    return enriched


def build_sfx_mux_command(
    ffmpeg_bin: str,
    concat_list_path: Path,
    audio_path: Path | None,
    sfx_events: list[dict],
    total_video_sec: float,
    final_output: Path,
    filter_script_path: Path | None = None,
    is_concat_list: bool = True,
    aac_encoder: str | None = None,
    ai_audio_events: list[dict] | None = None,
    real_sfx_events: list[dict] | None = None,
    intro_offset_sec: float = 0.0,
    doc_end_sec: float | None = None,
    outro_sec: float = 0.0,
    music_tracks: list[dict] | None = None,
    music_duck_db: float = BGM_DEFAULT_LEGACY_DUCK_DB,
    music_volume_offset_db: float | None = None,
    music_intro_full_db: float = -1.5,
    music_fade_down_sec: float = 1.3,
    music_fade_up_sec: float = 1.2,
    music_outro_fade_out_sec: float = 2.5,
) -> list[str]:
    """
    Backward-compatible single-command muxer using the v3.9-B broadcast filtergraph
    (auto-normalized voice & BGM, vocal EQ pocket, breathing sidechain ducking,
    SFX/bridge buses, and transparent `-1.0 dB` safety limiter).
    For full 2-pass linear `-14.0 LUFS` mastering, use `run_broadcast_audio_pipeline`
    + `build_final_video_audio_mux_command`.
    """
    cmd: list[str] = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel", "error",
    ]
    if is_concat_list:
        cmd.extend(["-f", "concat", "-safe", "0", "-i", str(concat_list_path)])
    else:
        cmd.extend(["-i", str(concat_list_path)])

    input_args, filter_parts, _meta = _build_broadcast_audio_filtergraph(
        ffmpeg_bin=ffmpeg_bin,
        audio_path=audio_path,
        sfx_events=sfx_events,
        total_video_sec=total_video_sec,
        start_input_idx=1,
        ai_audio_events=ai_audio_events,
        real_sfx_events=real_sfx_events,
        intro_offset_sec=intro_offset_sec,
        doc_end_sec=doc_end_sec,
        outro_sec=outro_sec,
        music_tracks=music_tracks,
        music_duck_db=music_duck_db,
        music_volume_offset_db=music_volume_offset_db,
        music_intro_full_db=music_intro_full_db,
        music_fade_down_sec=music_fade_down_sec,
        music_fade_up_sec=music_fade_up_sec,
        music_outro_fade_out_sec=music_outro_fade_out_sec,
        apply_final_limiter=True,
    )
    cmd.extend(input_args)

    script_content = ";\n".join(filter_parts) + "\n"
    if filter_script_path is not None:
        filter_script_path.parent.mkdir(parents=True, exist_ok=True)
        filter_script_path.write_text(script_content, encoding="utf-8")
        cmd.extend(["-filter_complex_script", str(filter_script_path)])
    else:
        cmd.extend(["-filter_complex", ";".join(filter_parts)])

    chosen_aac = aac_encoder or detect_aac_encoder(ffmpeg_bin)
    cmd.extend([
        "-map", "0:v:0",
        "-map", "[aout]",
        "-c:v", "copy",
        "-c:a", chosen_aac,
        "-ar", "48000",
        "-ac", "2",
        "-b:a", "320k",
        "-movflags", "+faststart",
        str(final_output),
    ])
    return cmd


def should_skip_real_sfx_event_for_scene(ev: dict, scenes: list) -> tuple[bool, str]:
    """v5.0.7 Çift Emniyetli Susturma Kalkanı:
    realSfxConfig.events içindeki bir olayın hedef sahnesi (`sceneIndex` veya `orderNumber`)
    `muteAutoSfx: true`, `sfxMuted: true`, özel `customSfx.path` veya `sfxLocked: true`
    taşıyorsa bu olay render sırasında ASLA mikslenmez (eski timeline.json'lar dahil).
    """
    if not isinstance(ev, dict) or not isinstance(scenes, list) or not scenes:
        return False, ""

    target_scene = None
    raw_idx = ev.get("sceneIndex")
    if isinstance(raw_idx, int) and not isinstance(raw_idx, bool) and 0 <= raw_idx < len(scenes):
        cand = scenes[raw_idx]
        if isinstance(cand, dict):
            target_scene = cand

    if target_scene is None:
        raw_order = ev.get("orderNumber")
        if isinstance(raw_order, int) and not isinstance(raw_order, bool):
            for idx_s, sc in enumerate(scenes):
                if not isinstance(sc, dict):
                    continue
                sc_order = sc.get("orderNumber")
                if sc_order == raw_order or (sc_order is None and (idx_s + 1) == raw_order):
                    target_scene = sc
                    break

    if target_scene is None:
        return False, ""

    if target_scene.get("muteAutoSfx") is True or target_scene.get("sfxMuted") is True:
        return True, "muteAutoSfx=true"

    custom_sfx = target_scene.get("customSfx")
    if isinstance(custom_sfx, dict) and str(custom_sfx.get("path") or "").strip():
        return True, "customSfx.path tanimli"

    if target_scene.get("sfxLocked") is True:
        return True, "sfxLocked=true"

    return False, ""


def should_skip_ambience_audio_for_scene(
    scene: dict | None,
    scene_index: int,
    active_real_sfx_scene_indices: set[int] | list[int] | tuple[int, ...] | frozenset[int] | None = None,
    active_real_sfx_order_numbers: set[int] | list[int] | tuple[int, ...] | frozenset[int] | None = None,
) -> tuple[bool, str]:
    """v5.1.1 Son Gizli Ses Kapağı (`ambience_audio_blocks` kalkanı):
    Bir sahne için arka plan `-30 dB` ortam sesi (`ambience_audio_blocks`) üretilmeden önce
    aşağıdaki 4 koşuldan herhangi biri sağlanıyorsa `True` döndürerek ses sızıntısını kesin engeller:
      1. `muteAutoSfx: true` veya `sfxMuted: true`,
      2. `customSfx.path` dolu (kullanıcı kendi özel SFX'ini seçmiş),
      3. `sfxLocked: true` (sessizliğe kilitli),
      4. `scene_index` (0-bazlı) veya `orderNumber` için `valid_real_sfx_events` içinde zaten
         aktif bir `realSfxConfig` olayı varsa (çift katman ses bindirmemek için).
    Hem ham `scene` sözlüğünü hem `parsed_scenes[i]` (`{"raw": sc, ...}`) yapısını destekler.
    """
    scene_dicts: list[dict] = []
    if isinstance(scene, dict):
        scene_dicts.append(scene)
        raw_inner = scene.get("raw")
        if isinstance(raw_inner, dict):
            scene_dicts.append(raw_inner)

    for d in scene_dicts:
        if d.get("muteAutoSfx") is True or d.get("sfxMuted") is True:
            return True, "muteAutoSfx=true"

    for d in scene_dicts:
        custom_sfx = d.get("customSfx")
        if isinstance(custom_sfx, dict) and str(custom_sfx.get("path") or "").strip():
            return True, "customSfx.path tanimli"

    for d in scene_dicts:
        extra_sfx = d.get("extraSfx")
        if isinstance(extra_sfx, list) and any(
            isinstance(item, dict) and str(item.get("path") or "").strip()
            for item in extra_sfx
        ):
            return True, "extraSfx tanimli"

    for d in scene_dicts:
        if d.get("sfxLocked") is True:
            return True, "sfxLocked=true"

    if active_real_sfx_scene_indices and scene_index in active_real_sfx_scene_indices:
        return True, "active_real_sfx_event"

    if active_real_sfx_order_numbers:
        resolved_order = None
        for d in scene_dicts:
            raw_ord = d.get("orderNumber")
            if isinstance(raw_ord, int) and not isinstance(raw_ord, bool):
                resolved_order = raw_ord
                break
        if resolved_order is None and isinstance(scene_index, int) and not isinstance(scene_index, bool):
            resolved_order = scene_index + 1
        if resolved_order is not None and resolved_order in active_real_sfx_order_numbers:
            return True, "active_real_sfx_event"

    return False, ""


def build_ambience_audio_blocks_for_render(
    *,
    parsed_scenes: list,
    scene_atmosphere_profiles: list[str],
    valid_real_sfx_events: list[dict],
    plan_bframes: list[int],
    fps: float,
    ambience_library: dict[str, Path],
    is_after_hook_intro: bool,
    hook_scene_index: int,
    actual_intro_sec: float,
    actual_outro_sec: float,
    ambience_audio_enabled: bool = True,
    no_audio: bool = False,
    strict_planned_only: bool = True,
) -> tuple[list[dict], list[str]]:
    """
    v5.2.0: When `strict_planned_only=True` (default), NEVER synthesizes hidden -30 dB
    `ambience_audio_blocks` from theme/keyword classification; only explicit scene SFX
    (`customSfx` / `extraSfx` / `realSfxConfig`) play.
    """
    if strict_planned_only or (not ambience_audio_enabled) or no_audio or (not ambience_library):
        return [], []

    active_real_sfx_scene_indices: set[int] = set()
    active_real_sfx_order_numbers: set[int] = set()
    for ev_rs in valid_real_sfx_events:
        if not isinstance(ev_rs, dict):
            continue
        rs_idx = ev_rs.get("sceneIndex")
        if isinstance(rs_idx, int) and not isinstance(rs_idx, bool) and rs_idx >= 0:
            active_real_sfx_scene_indices.add(rs_idx)
        rs_ord = ev_rs.get("orderNumber")
        if isinstance(rs_ord, int) and not isinstance(rs_ord, bool) and rs_ord >= 1:
            active_real_sfx_order_numbers.add(rs_ord)
            for ps_idx, ps_item in enumerate(parsed_scenes):
                raw_item = ps_item.get("raw") if isinstance(ps_item, dict) else None
                sc_ord = raw_item.get("orderNumber") if isinstance(raw_item, dict) else None
                if sc_ord == rs_ord or (sc_ord is None and (ps_idx + 1) == rs_ord):
                    active_real_sfx_scene_indices.add(ps_idx)
                    break

    scene_global_profiles: list[dict] = []
    ambience_skipped_reasons: list[str] = []
    for i_sc, prof in enumerate(scene_atmosphere_profiles):
        if prof == "none":
            continue
        ps_sc = parsed_scenes[i_sc] if 0 <= i_sc < len(parsed_scenes) else None
        skip_amb, skip_amb_reason = should_skip_ambience_audio_for_scene(
            ps_sc,
            i_sc,
            active_real_sfx_scene_indices,
            active_real_sfx_order_numbers,
        )
        if skip_amb:
            ambience_skipped_reasons.append(f"#{i_sc + 1}({skip_amb_reason})")
            continue
        is_pre_hook_sc = is_after_hook_intro and (i_sc <= hook_scene_index)
        sc_intro_off = 0.0 if is_pre_hook_sc else actual_intro_sec
        g_start = sc_intro_off + (plan_bframes[i_sc] / float(fps))
        g_end = sc_intro_off + (plan_bframes[i_sc + 1] / float(fps))
        scene_global_profiles.append({
            "scene_num": i_sc + 1,
            "profile": prof,
            "global_start_sec": g_start,
            "global_end_sec": g_end,
        })

    ambience_total_timeline_sec = (
        actual_intro_sec
        + (plan_bframes[-1] / float(fps))
        + actual_outro_sec
    )
    blocks = atmosphere_fx.plan_merged_ambience_blocks(
        scene_profiles=scene_global_profiles,
        ambience_library=ambience_library,
        total_timeline_sec=ambience_total_timeline_sec,
    )
    return blocks, ambience_skipped_reasons


def collect_extra_sfx_events_for_scenes(
    parsed_scenes: list,
    sfx_library_dir: Path | str | None,
    timeline_mapper: Any,
    is_after_hook_intro: bool,
    hook_scene_index: int,
    actual_intro_sec: float,
    scene_global_starts: list[float] | None,
    scene_durations: list[float] | None,
    *,
    probe_duration_fn: Callable[[Path], float] | None = None,
    probe_has_audio_fn: Callable[[Path], bool] | None = None,
    user_sfx_defaults: dict[str, float] | None = None,
    total_timeline_sec: float | None = None,
    max_per_scene: int = 3,
) -> list[dict]:
    """v5.1.2 Çoklu Ses Efekti Katmanı (Multi-SFX):
    Her sahnenin `extraSfx` dizisindeki (maks. 3) geçerli ses katmanlarını güvenli
    `sfx_library_dir` root-jail içinde çözer ve final FFmpeg ses miksine dahil edilecek
    olay listesini döndürür. Katman 1 (`valid_real_sfx_events` / `customSfx`) asla bastırılmaz.
    """
    if not isinstance(parsed_scenes, list) or not parsed_scenes or sfx_library_dir is None:
        return []

    try:
        sfx_root_resolved = Path(sfx_library_dir).resolve(strict=True)
    except OSError:
        return []
    if not sfx_root_resolved.is_dir():
        return []

    resolved_user_defaults = (
        dict(user_sfx_defaults)
        if user_sfx_defaults is not None
        else micro_sfx.load_user_sfx_defaults(sfx_root_resolved)
    )
    duration_cache: dict[Path, float] = {}
    planned_events: list[dict] = []
    cap_per_scene = max(1, int(max_per_scene))
    running_orig = 0.0

    for sc_idx, ps_entry in enumerate(parsed_scenes):
        if not isinstance(ps_entry, dict):
            continue
        raw_inner = ps_entry.get("raw")
        sc_dict = raw_inner if isinstance(raw_inner, dict) else ps_entry

        try:
            fallback_start = float(sc_dict.get("startSec", sc_dict.get("startTime", running_orig)))
        except (TypeError, ValueError):
            fallback_start = running_orig
        try:
            fallback_dur = max(0.0, float(sc_dict.get("durationSec", ps_entry.get("duration", 0.0)) or 0.0))
        except (TypeError, ValueError):
            fallback_dur = 0.0
        running_orig = fallback_start + fallback_dur

        raw_extra = sc_dict.get("extraSfx")
        if raw_extra is None and ps_entry is not sc_dict:
            raw_extra = ps_entry.get("extraSfx")
        if not isinstance(raw_extra, list) or not raw_extra:
            continue

        # Global start time for this scene (prefers exact precomputed boundary start)
        g_start: float | None = None
        if isinstance(scene_global_starts, (list, tuple)) and sc_idx < len(scene_global_starts):
            try:
                cand_start = float(scene_global_starts[sc_idx])
                if math.isfinite(cand_start) and cand_start >= 0.0:
                    g_start = cand_start
            except (TypeError, ValueError):
                g_start = None
        if g_start is None:
            if timeline_mapper is not None and hasattr(timeline_mapper, "map_narration"):
                try:
                    mapped = float(timeline_mapper.map_narration(fallback_start))
                    g_start = mapped if math.isfinite(mapped) and mapped >= 0.0 else 0.0
                except Exception:
                    g_start = max(0.0, fallback_start)
            else:
                intro_off = 0.0 if (is_after_hook_intro and sc_idx <= hook_scene_index) else float(actual_intro_sec or 0.0)
                g_start = max(0.0, fallback_start + intro_off)

        # Scene duration
        sc_dur = fallback_dur
        if isinstance(scene_durations, (list, tuple)) and sc_idx < len(scene_durations):
            try:
                cand_dur = float(scene_durations[sc_idx])
                if math.isfinite(cand_dur) and cand_dur > 0.0:
                    sc_dur = cand_dur
            except (TypeError, ValueError):
                pass

        if total_timeline_sec is not None and g_start >= max(0.0, float(total_timeline_sec) - 0.15):
            continue

        seen_paths: set[str] = set()
        for extra_idx, item in enumerate(raw_extra):
            if len(seen_paths) >= cap_per_scene:
                break
            if not isinstance(item, dict):
                continue
            rel_path = str(item.get("path") or "").strip()
            if not rel_path:
                continue

            # Strict root-jail check inside sfx_library_dir (rejects .., absolute paths, escapes)
            resolved_path = micro_sfx.resolve_safe_sfx_library_path(sfx_root_resolved, rel_path)
            if resolved_path is None:
                continue
            try:
                resolved_path.resolve().relative_to(sfx_root_resolved)
            except (OSError, ValueError):
                continue

            dedup_key = str(resolved_path).lower()
            if dedup_key in seen_paths:
                continue
            seen_paths.add(dedup_key)

            if probe_has_audio_fn is not None:
                try:
                    if not probe_has_audio_fn(resolved_path):
                        continue
                except Exception:
                    continue

            if resolved_path not in duration_cache:
                probed = 0.0
                if probe_duration_fn is not None:
                    try:
                        probed = max(0.0, float(probe_duration_fn(resolved_path) or 0.0))
                    except Exception:
                        probed = 0.0
                duration_cache[resolved_path] = probed

            probed_dur = duration_cache[resolved_path]
            if probed_dur > 0.1 and sc_dur > 0.25:
                clip_dur = min(probed_dur, sc_dur)
            elif sc_dur > 0.25:
                clip_dur = sc_dur
            elif probed_dur > 0.1:
                clip_dur = probed_dur
            else:
                clip_dur = 5.0

            if total_timeline_sec is not None:
                remaining = max(0.0, float(total_timeline_sec) - g_start)
                if remaining < 0.15:
                    continue
                clip_dur = min(clip_dur, remaining)
            clip_dur = max(0.25, clip_dur)

            raw_db = item.get("volumeDb")
            if raw_db is None:
                raw_db = micro_sfx.resolve_user_sfx_default_db(
                    resolved_user_defaults, resolved_path, sfx_root_resolved
                )
            try:
                eff_db = float(raw_db) if raw_db is not None else -18.0
                if not math.isfinite(eff_db):
                    eff_db = -18.0
            except (TypeError, ValueError):
                eff_db = -18.0
            eff_db = max(-40.0, min(0.0, eff_db))

            req_fi = item.get("fadeInSec")
            req_fo = item.get("fadeOutSec")
            ev_concept = str(item.get("categoryId") or item.get("category") or "")
            if micro_sfx.is_ambient_jl_cut_sfx(
                concept=ev_concept,
                file_name=resolved_path.name,
                file_path=resolved_path,
            ):
                fade_in, fade_out = micro_sfx.compute_jl_cut_sfx_envelope(
                    clip_dur,
                    concept=ev_concept,
                    file_name=resolved_path.name,
                    file_path=resolved_path,
                    requested_fade_in=req_fi,
                    requested_fade_out=req_fo,
                )
            else:
                try:
                    fi_val = float(req_fi) if req_fi is not None else 0.25
                    if not math.isfinite(fi_val):
                        fi_val = 0.25
                except (TypeError, ValueError):
                    fi_val = 0.25
                try:
                    fo_val = float(req_fo) if req_fo is not None else 0.55
                    if not math.isfinite(fo_val):
                        fo_val = 0.55
                except (TypeError, ValueError):
                    fo_val = 0.55
                fade_in = max(0.02, min(fi_val, clip_dur * 0.4))
                fade_out = max(0.05, min(fo_val, clip_dur * 0.45))

            planned_events.append({
                "path": resolved_path,
                "relPath": rel_path.replace("\\", "/"),
                "label": str(item.get("label") or resolved_path.name),
                "sceneIndex": sc_idx,
                "extraIndex": extra_idx,
                "reason": f"extra_sfx_scene_{sc_idx + 1}_layer_{extra_idx + 1}",
                "source": "extra_scene_sfx",
                "startSec": round(g_start, 4),
                "globalStartSec": round(g_start, 4),
                "durationSec": round(clip_dur, 4),
                "probedDurationSec": round(probed_dur, 4),
                "fadeInSec": round(fade_in, 4),
                "fadeOutSec": round(fade_out, 4),
                "volumeDb": round(eff_db, 2),
                "effectiveDb": round(eff_db, 2),
            })

    return planned_events


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
            except Exception:
                pass

    parser = argparse.ArgumentParser(
        description="Belgesel Studyosu v2.0 - Hibrit Tek-Gecisli 1080p Render Motoru"
    )
    parser.add_argument(
        "--timeline",
        type=str,
        default="",
        help="timeline.json dosya yolu (varsayilan: mevcut klasorde timeline.json).",
    )
    parser.add_argument(
        "--output",
        type=str,
        default="",
        help="Cikti video yolu (varsayilan: timeline klasorunde belgesel_1080p.mp4 / .mov).",
    )
    parser.add_argument("--no-audio", action="store_true", help="Ses dosyasi olmadan yalnizca goruntu uret.")
    parser.add_argument("--no-sfx", action="store_true", help="SFX katmanini devre disi birak.")
    parser.add_argument("--no-ai-audio", action="store_true", help="AI video dogal ortam seslerini devre disi birak.")
    parser.add_argument("--no-cta", action="store_true", help="YouTube RGBA etkilesim animasyonlarini (CTA) devre disi birak.")
    parser.add_argument(
        "--raw-audio-copy",
        action="store_true",
        help="Broadcast ses masterini atla ve (miksaj yoksa) orijinal sesi -c:a copy ile koru.",
    )
    parser.add_argument("--cpu", action="store_true", help="GPU yerine her zaman CPU (libx264) kullan.")
    parser.add_argument(
        "--encoder-mode",
        type=str,
        choices=["auto", "cpu", "qsv", "nvenc", "amf"],
        default="",
        help="Video kodlayici modu: auto (NVENC/QSV/AMF -> CPU fallback), cpu, qsv, nvenc, amf.",
    )
    parser.add_argument("--workers", type=int, default=0, help="Ayni anda calisacak paralel FFmpeg isci sayisi.")
    parser.add_argument(
        "--eta-interval",
        type=float,
        default=5.0,
        help="Toplam kalan sure ozetinin kac dakikada bir tekrar hatirlatilacagi (varsayilan: 5 dk, 0=kapali).",
    )
    parser.add_argument(
        "--intro-placement",
        type=str,
        choices=["start", "after_hook"],
        default="",
        help="Marka intro yerlesimi: after_hook (kanca sonrasi, varsayilan) veya start (00:00).",
    )
    parser.add_argument(
        "--chapter-pause-sec",
        type=float,
        default=None,
        help="Bolum basliklari oncesi nefes duraklamasi (saniye, 0=kapali, aralik 0..6, varsayilan 0).",
    )
    parser.add_argument(
        "--atmosphere-fx",
        type=str,
        choices=["off", "subtle", "vivid"],
        default=None,
        help="Akilli sade atmosfer gorsel katmanlari: off (CLI varsayilan), subtle, vivid.",
    )
    parser.add_argument(
        "--ambience-audio",
        type=str,
        choices=["on", "off"],
        default=None,
        help="Dinamik lokal ortam sesleri (sfx-library/ambience/): on (varsayilan) veya off.",
    )
    parser.add_argument(
        "--ambience-sfx",
        action="store_true",
        help="Dinamik lokal ortam seslerini etkinlestir (--ambience-audio on esdegeri).",
    )
    parser.add_argument(
        "--no-ambience-sfx",
        action="store_true",
        help="Dinamik lokal ortam seslerini devre disi birak (--ambience-audio off esdegeri).",
    )
    parser.add_argument(
        "--allow-auto-guess",
        action="store_true",
        help="v5.2.0: Varsayilan plan-odakli katiligi kapatip kelimeden otomatik efekt tahminini acar (yalnizca eski test opt-in).",
    )
    parser.add_argument(
        "--fx-cache-dir",
        type=str,
        default="",
        help="Atmosfer FX onbellek klasoru (varsayilan: brand-assets/fx-cache).",
    )
    parser.add_argument(
        "--enable-micro-sfx",
        action="store_true",
        help="Lokal Micro-SFX gecis seslerini etkinlestir (varsayilan acik).",
    )
    parser.add_argument(
        "--disable-micro-sfx",
        action="store_true",
        help="Lokal Micro-SFX gecis seslerini devre disi birak.",
    )
    parser.add_argument(
        "--resume",
        action="store_true",
        help="Onceki _belgesel_render_tmp/resume_manifest.json checkpoint'inden kaldigi yerden devam et.",
    )
    args = parser.parse_args()
    with WindowsRenderAwakeGuard():
        _run_render_main(args)


def _run_render_main(args: argparse.Namespace) -> None:
    script_dir = Path(__file__).resolve().parent
    repo_root_dir = script_dir.parent
    repo_sfx_dir = repo_root_dir / "assets" / "sfx"
    repo_sfx_library_dir = repo_root_dir / "sfx-library"
    repo_brand_dir = repo_root_dir / "brand-assets"
    repo_brand_music_dir = repo_brand_dir / "music"
    repo_brand_cache_dir = repo_brand_dir / "cache"

    if args.timeline:
        timeline_path = Path(args.timeline).resolve()
    else:
        cwd_candidate = Path.cwd() / "timeline.json"
        script_candidate = script_dir / "timeline.json"
        timeline_path = cwd_candidate if cwd_candidate.exists() else script_candidate

    if not timeline_path.exists():
        print(f"HATA: timeline.json bulunamadi: {timeline_path}", flush=True)
        sys.exit(1)

    base_dir = timeline_path.parent
    ffmpeg_bin, ffprobe_bin = check_ffmpeg()

    with timeline_path.open("r", encoding="utf-8") as f:
        data = json.load(f)

    studio_flow = data.get("studioFlow") if isinstance(data.get("studioFlow"), dict) else {}
    raw_audio_name = str(data.get("audioFile") or data.get("audioFilename") or "").strip()
    audio_name = "" if args.no_audio else raw_audio_name
    audio_path = resolve_project_narrator_audio(audio_name, base_dir) if not args.no_audio else None
    scenes = data.get("scenes") or []
    fps = int(data.get("fps", 30))
    dissolve_sec = float(
        data.get("dissolveDurationSec", studio_flow.get("transitionDurationSec", 1.0))
    )
    zoom_speed = resolve_effective_zoom_speed(data.get("zoomSpeedPerSec", DEFAULT_ZOOM_SPEED_PER_SEC))
    subtitle_name = str(data.get("subtitleFile") or "subtitles.srt")
    subtitle_path = resolve_asset_path(subtitle_name, base_dir)
    # v4.9.6: Dual Subtitles (Selective .SRT + Kinetic .ASS) never exclude each other.
    # If burnSubtitles is explicitly set, honor it; if omitted and subtitles.srt exists on disk, enable it.
    if "burnSubtitles" in data:
        burn_subtitles = bool(data.get("burnSubtitles", False))
    else:
        burn_subtitles = bool(subtitle_path.exists() and subtitle_path.is_file() and subtitle_path.stat().st_size > 0)
    burn_chapters = bool(data.get("burnChapterTitles", False))
    chapters_name = str(data.get("chapterTitlesFile") or "chapters.ass")
    chapters_path = resolve_asset_path(chapters_name, base_dir)
    kinetic_mode = str(data.get("kineticSubtitleMode") or "").strip().lower()
    raw_kinetic_name = str(data.get("kineticSubtitlesFile") or "").strip()
    if kinetic_mode == "off":
        kinetic_path = None
        burn_kinetic = False
    else:
        if not raw_kinetic_name and kinetic_mode in ("highlights", "all"):
            raw_kinetic_name = "kinetic_subtitles.ass"
        kinetic_path = resolve_asset_path(raw_kinetic_name, base_dir) if raw_kinetic_name else None
        burn_kinetic = bool(
            kinetic_path is not None
            and kinetic_path.exists()
            and kinetic_path.is_file()
            and kinetic_path.stat().st_size > 0
        )
    subtitle_sync_offset_sec = resolve_subtitle_sync_offset_sec(data)

    if not scenes:
        print("HATA: timeline.json icinde hic sahne yok.", flush=True)
        sys.exit(1)

    audio_missing_notice = None
    if not args.no_audio:
        if audio_path is not None:
            if audio_name and audio_path.name != Path(audio_name).name:
                print(
                    f"[BILGI] timeline.json '{audio_name}' yerine proje klasorundeki gercek ses "
                    f"dosyasi kullaniliyor: {audio_path.name}",
                    flush=True,
                )
            audio_name = audio_path.name
        elif audio_name:
            print(
                f"HATA: Anlatici ses dosyasi bulunamadi! timeline.json -> '{audio_name}' "
                f"(ve proje klasorunde input.mp3/wav yok: {base_dir}).\n"
                "Sessiz video uretmemek icin render durduruldu. "
                "Eger bilerek sessiz render istiyorsaniz --no-audio bayragini kullanin.",
                flush=True,
            )
            sys.exit(1)

    # Resolve SFX events (synthetic SFX is disabled by default unless explicitly enabled in studioFlow)
    enable_sfx_cfg = studio_flow.get("enableSfx", False)
    default_sfx_db = float(studio_flow.get("sfxVolumeDb", studio_flow.get("sfx_volume", -20.0)))
    # v4.3-F: Default False so Omni 1.2 Flash / AI scene MP4 native audio NEVER leaks into narration/BGM mix
    enable_ai_video_audio = (not args.no_ai_audio) and bool(
        studio_flow.get("enableAiVideoAudio", not SCENE_MP4_STRIP_NATIVE_AUDIO_DEFAULT)
    )
    ai_video_audio_db = max(-40.0, min(0.0, float(studio_flow.get("aiVideoAudioVolumeDb", -22.0))))
    raw_sfx_track = [] if (args.no_sfx or enable_sfx_cfg is False) else (data.get("sfxTrack") or [])
    valid_sfx_events: list[dict] = []
    missing: list[str] = []

    for idx_sfx, ev in enumerate(raw_sfx_track):
        if not isinstance(ev, dict):
            continue
        sfx_file = str(ev.get("file") or "").strip()
        if not sfx_file:
            continue
        sfx_path = resolve_asset_path(sfx_file, base_dir, [repo_sfx_dir])
        if not sfx_path.exists():
            missing.append(f"SFX dosyasi (#{idx_sfx + 1}): {sfx_file}")
            continue
        valid_sfx_events.append({
            "id": str(ev.get("id") or f"sfx_{idx_sfx + 1}"),
            "atSec": max(0.0, float(ev.get("atSec", 0.0))),
            "volumeDb": float(ev.get("volumeDb", default_sfx_db)),
            "path": sfx_path,
            "label": str(ev.get("label") or sfx_path.name),
        })

    # Paket 3D: Resolve Real Cinematic SFX events (sfx-library/ — real disk files only, never synthesized)
    real_sfx_cfg = data.get("realSfxConfig") if isinstance(data.get("realSfxConfig"), dict) else {}
    real_sfx_enabled = bool(real_sfx_cfg.get("enabled", False))
    try:
        real_sfx_master_db = float(real_sfx_cfg.get("masterDb", -14.0))
    except (TypeError, ValueError):
        real_sfx_master_db = -14.0
    real_sfx_master_db = max(-24.0, min(-6.0, real_sfx_master_db))
    real_sfx_master_offset = real_sfx_master_db - (-14.0)
    valid_real_sfx_events: list[dict] = []

    if real_sfx_enabled:
        raw_real_events = real_sfx_cfg.get("events") if isinstance(real_sfx_cfg.get("events"), list) else []
        for idx_r, ev in enumerate(raw_real_events):
            if not isinstance(ev, dict):
                continue
            skip_rsfx, skip_reason = should_skip_real_sfx_event_for_scene(ev, scenes)
            if skip_rsfx:
                print(
                    f"[INFO] Gercek SFX #{idx_r + 1} (sahne={ev.get('orderNumber', ev.get('sceneIndex'))}) "
                    f"susturma/kilit kalkani ile atlandi ({skip_reason}).",
                    flush=True,
                )
                continue
            raw_fp = str(ev.get("filePath") or "").strip()
            if not raw_fp:
                print(
                    f"[UYARI] Gercek SFX #{idx_r + 1} dosya yolu bos -> atlandi.",
                    flush=True,
                )
                continue
            cat_id = str(ev.get("categoryId") or "").strip()
            search_dirs = [repo_sfx_library_dir, repo_root_dir]
            if cat_id:
                search_dirs.insert(0, repo_sfx_library_dir / cat_id)
            rsfx_path = resolve_asset_path(raw_fp, base_dir, search_dirs)
            if not rsfx_path.is_file() or rsfx_path.stat().st_size <= 0:
                print(
                    f"[UYARI] Gercek SFX dosyasi bulunamadi (#{idx_r + 1}, {cat_id or 'genel'}): "
                    f"{raw_fp} -> sessizce atlandi.",
                    flush=True,
                )
                continue
            if not probe_has_audio_stream(ffprobe_bin, rsfx_path):
                print(
                    f"[UYARI] Gercek SFX dosyasi gecerli ses akisi icermiyor (#{idx_r + 1}): "
                    f"{rsfx_path.name} -> atlandi.",
                    flush=True,
                )
                continue

            probed_dur = probe_media_duration(ffprobe_bin, rsfx_path)
            try:
                ev_start = max(0.0, float(ev.get("startSec", 0.0)))
            except (TypeError, ValueError):
                ev_start = 0.0
            try:
                ev_dur = max(0.3, float(ev.get("durationSec", 5.0)))
            except (TypeError, ValueError):
                ev_dur = 5.0
            try:
                ev_fade_in = max(0.02, float(ev.get("fadeInSec", 0.4)))
            except (TypeError, ValueError):
                ev_fade_in = 0.4
            try:
                ev_fade_out = max(0.05, float(ev.get("fadeOutSec", 0.8)))
            except (TypeError, ValueError):
                ev_fade_out = 0.8

            ev_scene_idx = ev.get("sceneIndex", idx_r)
            scene_sfx_db_override = None
            if isinstance(ev_scene_idx, int) and 0 <= ev_scene_idx < len(scenes):
                scene_sfx_db_override = micro_sfx.extract_scene_sfx_volume_db(scenes[ev_scene_idx])

            raw_ev_db = ev.get("volumeDb")
            if scene_sfx_db_override is not None:
                effective_db = scene_sfx_db_override
            elif raw_ev_db is not None:
                try:
                    ev_base_db = float(raw_ev_db)
                    effective_db = ev_base_db + real_sfx_master_offset
                except (TypeError, ValueError):
                    effective_db = real_sfx_master_db
            else:
                effective_db = real_sfx_master_db
            effective_db = max(-30.0, min(-4.0, effective_db))

            valid_real_sfx_events.append({
                "sceneIndex": ev_scene_idx,
                "orderNumber": ev.get("orderNumber"),
                "categoryId": cat_id,
                "path": rsfx_path,
                "startSec": ev_start,
                "durationSec": ev_dur,
                "probedDurationSec": probed_dur,
                "fadeInSec": ev_fade_in,
                "fadeOutSec": ev_fade_out,
                "effectiveDb": effective_db,
                "reasonTr": str(ev.get("reasonTr") or cat_id),
            })

    # Resolve optional brand packaging (Intro / Outro clips + Background Music auto-ducking)
    brand_cfg = data.get("brandPackaging") if isinstance(data.get("brandPackaging"), dict) else {}
    brand_search_dirs = [repo_brand_dir, repo_brand_cache_dir, repo_brand_music_dir, repo_root_dir]
    intro_enabled = bool(brand_cfg.get("introEnabled", False))
    outro_enabled = bool(brand_cfg.get("outroEnabled", False))
    music_enabled = bool(brand_cfg.get("musicEnabled", False))

    intro_video_path: Path | None = None
    intro_frames = 0
    if intro_enabled:
        raw_intro_path = str(brand_cfg.get("introVideoPath") or "").strip()
        if raw_intro_path:
            cand_intro = resolve_asset_path(raw_intro_path, base_dir, brand_search_dirs)
            if cand_intro.is_file() and cand_intro.stat().st_size > 0:
                intro_video_path = cand_intro
                req_intro_sec = float(brand_cfg.get("introSec") or 0.0)
                if req_intro_sec <= 0.1:
                    req_intro_sec = probe_media_duration(ffprobe_bin, intro_video_path)
                intro_frames = max(1, int(round(max(0.5, req_intro_sec) * fps)))
            else:
                missing.append(f"Marka Intro videosu: {raw_intro_path}")
        else:
            missing.append("Marka Intro acik ancak introVideoPath belirtilmemis")

    outro_video_path: Path | None = None
    outro_frames = 0
    if outro_enabled:
        raw_outro_path = str(brand_cfg.get("outroVideoPath") or "").strip()
        if raw_outro_path:
            cand_outro = resolve_asset_path(raw_outro_path, base_dir, brand_search_dirs)
            if cand_outro.is_file() and cand_outro.stat().st_size > 0:
                outro_video_path = cand_outro
                req_outro_sec = float(brand_cfg.get("outroSec") or 0.0)
                if req_outro_sec <= 0.1:
                    req_outro_sec = probe_media_duration(ffprobe_bin, outro_video_path)
                outro_frames = max(1, int(round(max(0.5, req_outro_sec) * fps)))
            else:
                missing.append(f"Marka Outro videosu: {raw_outro_path}")
        else:
            missing.append("Marka Outro acik ancak outroVideoPath belirtilmemis")

    actual_intro_sec = intro_frames / float(fps)
    actual_outro_sec = outro_frames / float(fps)
    raw_cfg_placement = str(brand_cfg.get("introPlacement") or "").strip().lower()
    if args.intro_placement in ("start", "after_hook"):
        requested_intro_placement = args.intro_placement
    elif raw_cfg_placement in ("start", "after_hook"):
        requested_intro_placement = raw_cfg_placement
    else:
        requested_intro_placement = "after_hook"

    raw_chapter_pause: float = 0.0
    if args.chapter_pause_sec is not None:
        raw_chapter_pause = float(args.chapter_pause_sec)
    elif brand_cfg.get("chapterPauseSec") is not None:
        try:
            raw_chapter_pause = float(brand_cfg.get("chapterPauseSec"))
        except (TypeError, ValueError):
            raw_chapter_pause = 0.0
    elif data.get("chapterPauseSec") is not None:
        try:
            raw_chapter_pause = float(data.get("chapterPauseSec"))
        except (TypeError, ValueError):
            raw_chapter_pause = 0.0
    if not math.isfinite(raw_chapter_pause):
        raw_chapter_pause = 0.0
    requested_chapter_pause_sec = max(0.0, min(CHAPTER_PAUSE_MAX_SEC, raw_chapter_pause))

    intro_stinger_path: Path | None = None
    if intro_video_path is not None and intro_frames > 0:
        if probe_has_audio_stream(ffprobe_bin, intro_video_path):
            intro_stinger_path = intro_video_path
        else:
            raw_stinger = str(brand_cfg.get("introStingerPath") or "").strip()
            if raw_stinger:
                cand_stinger = resolve_asset_path(raw_stinger, base_dir, brand_search_dirs)
                if cand_stinger.is_file() and cand_stinger.stat().st_size > 0 and probe_has_audio_stream(ffprobe_bin, cand_stinger):
                    intro_stinger_path = cand_stinger

    raw_music_duck = brand_cfg.get(
        "musicDuckDb",
        brand_cfg.get("bgm_volume", brand_cfg.get("music_volume", BGM_DEFAULT_LEGACY_DUCK_DB)),
    )
    music_duck_db = max(-36.0, min(-6.0, float(raw_music_duck)))
    raw_music_offset = brand_cfg.get("musicVolumeOffsetDb")
    music_volume_offset_db: float | None = None
    if raw_music_offset is not None:
        try:
            music_volume_offset_db = float(raw_music_offset)
        except (TypeError, ValueError):
            music_volume_offset_db = None
    music_intro_full_db = max(-12.0, min(0.0, float(brand_cfg.get("musicIntroFullDb", -1.5))))
    music_fade_down_sec = max(0.3, min(4.0, float(brand_cfg.get("musicFadeDownSec", 1.3))))
    music_fade_up_sec = max(0.3, min(4.0, float(brand_cfg.get("musicFadeUpSec", 1.2))))
    music_outro_fade_out_sec = max(0.5, min(6.0, float(brand_cfg.get("musicOutroFadeOutSec", 2.5))))

    proj_media_music_dir = base_dir / "media" / "music"
    proj_legacy_music_dir = base_dir / "music"
    allow_legacy_brand_music = "gobeklitepe" in base_dir.name.lower()
    music_search_dirs = [proj_media_music_dir, proj_legacy_music_dir]
    if allow_legacy_brand_music:
        music_search_dirs.extend([repo_brand_music_dir, repo_brand_dir])
    valid_music_tracks: list[dict] = []
    if music_enabled:
        raw_music_tracks = brand_cfg.get("musicTracks") if isinstance(brand_cfg.get("musicTracks"), list) else []
        for idx_m, raw_m in enumerate(raw_music_tracks):
            m_str = str(raw_m or "").strip()
            if not m_str:
                continue
            m_path = resolve_asset_path(m_str, base_dir, music_search_dirs)
            if not m_path.is_file() or m_path.stat().st_size <= 0:
                missing.append(f"Fon muzigi (#{idx_m + 1}): {m_str}")
                continue
            m_dur = probe_media_duration(ffprobe_bin, m_path)
            valid_music_tracks.append({
                "path": m_path,
                "durationSec": m_dur,
                "name": m_path.name,
            })

    if burn_subtitles and not subtitle_path.exists():
        missing.append(f"Altyazi dosyasi: {subtitle_name}")
    if burn_chapters and not chapters_path.exists():
        missing.append(f"Bolum basliklari dosyasi: {chapters_name}")
    if kinetic_mode in ("highlights", "all") and raw_kinetic_name and not burn_kinetic:
        print(
            f"[UYARI] Kinetik altyazi dosyasi bulunamadi veya bos ({raw_kinetic_name}) -> "
            f"kinetik altyazi olmadan devam edilecek.",
            flush=True,
        )

    # Inspect and validate every scene's media sources (v1 + v2)
    parsed_scenes: list[dict] = []
    video_scene_count = 0
    image_scene_count = 0

    for idx_sc, sc in enumerate(scenes):
        raw_media_type = str(sc.get("mediaType") or "").strip().lower()
        # v4.4-D: Canonical `filename` always takes top priority over legacy/secondary image path aliases
        filename = str(
            sc.get("filename")
            or sc.get("imagePath")
            or sc.get("mediaPath")
            or sc.get("localPath")
            or sc.get("assetPath")
            or ""
        ).strip()
        motion_spec = sc.get("motionSpec") if isinstance(sc.get("motionSpec"), dict) else None
        raw_clips = sc.get("videoClips") if isinstance(sc.get("videoClips"), list) else []

        resolved_clips: list[dict] = []
        if raw_clips:
            for cl in raw_clips:
                if not isinstance(cl, dict):
                    continue
                cl_raw = str(cl.get("path") or "").strip()
                if not cl_raw:
                    continue
                cl_p = resolve_asset_path(cl_raw, base_dir)
                if not cl_p.exists():
                    missing.append(f"Video klibi (Sahne {idx_sc + 1}): {cl_raw}")
                resolved_clips.append({
                    "path": cl_p,
                    "trimStartSec": cl.get("trimStartSec"),
                    "durationSec": cl.get("durationSec"),
                    "speed": cl.get("speed"),
                })

        # Motion graphic renderedPath priority
        motion_rendered_path: Path | None = None
        if raw_media_type == "motion_graphic" and motion_spec and motion_spec.get("renderedPath"):
            mr_raw = str(motion_spec["renderedPath"]).strip()
            motion_rendered_path = resolve_asset_path(mr_raw, base_dir)
            if not motion_rendered_path.exists():
                missing.append(f"Motion render (Sahne {idx_sc + 1}): {mr_raw}")
            elif not resolved_clips and motion_rendered_path.suffix.lower() in VIDEO_EXTS:
                resolved_clips.append({"path": motion_rendered_path})

        primary_path: Path | None = None
        if motion_rendered_path is not None and not resolved_clips:
            primary_path = motion_rendered_path
        elif filename:
            primary_path = resolve_asset_path(filename, base_dir)
            if not resolved_clips and not primary_path.exists():
                missing.append(f"Medya (Sahne {idx_sc + 1}): {filename}")
            elif not resolved_clips and primary_path.suffix.lower() in VIDEO_EXTS:
                resolved_clips.append({"path": primary_path})
        elif not resolved_clips:
            missing.append(f"Sahne {idx_sc + 1}: filename veya videoClips belirtilmemis")

        is_video = len(resolved_clips) > 0
        if raw_media_type in (IMAGE_MEDIA_TYPES | VIDEO_MEDIA_TYPES):
            media_type = raw_media_type
        else:
            media_type = "stock_video" if is_video else "ai_image"

        if is_video:
            video_scene_count += 1
        else:
            image_scene_count += 1

        parsed_scenes.append({
            "raw": sc,
            "media_type": media_type,
            "is_video": is_video,
            "img_path": primary_path,
            "video_clips": resolved_clips,
            "video_fit_mode": str(sc.get("videoFitMode") or "").strip().lower(),
            "camera_motion": resolve_camera_motion(sc),
            "label": filename or (resolved_clips[0]["path"].name if resolved_clips else f"sahne_{idx_sc + 1}"),
            "atmosphereFxLayers": list(sc.get("atmosphereFxLayers")) if isinstance(sc.get("atmosphereFxLayers"), list) else None,
            "atmosphereFxOverride": sc.get("atmosphereFxOverride"),
            "atmosphereFx": sc.get("atmosphereFx"),
            "plannedVisualFx": list(sc.get("plannedVisualFx")) if isinstance(sc.get("plannedVisualFx"), list) else None,
            "effectsConfidence": sc.get("effectsConfidence"),
        })

    if missing:
        print("HATA: Asagidaki dosyalar bulunamadi:", flush=True)
        for item in missing[:15]:
            print(f"  - {item}", flush=True)
        if len(missing) > 15:
            print(f"  ... ve {len(missing) - 15} dosya daha.", flush=True)
        sys.exit(1)

    raw_enc_mode = (
        "cpu"
        if args.cpu
        else (
            str(args.encoder_mode or "").strip().lower()
            or str(data.get("videoEncoderMode") or "").strip().lower()
            or "auto"
        )
    )
    if raw_enc_mode not in ("auto", "cpu", "qsv", "nvenc", "amf"):
        raw_enc_mode = "auto"
    enc_info = detect_best_h264_encoder(preferred_mode=raw_enc_mode, ffmpeg_bin=ffmpeg_bin)
    enc_label = f"{enc_info['label']} [{enc_info['profile_note']}]"
    enc_args = list(enc_info["enc_args"])
    is_gpu = bool(enc_info["is_gpu"])
    cpu_cores = os.cpu_count() or 4
    active_subpixel_backend = detect_subpixel_camera_backend()
    workers, threads_per_worker = compute_safe_render_workers(
        cpu_cores=cpu_cores,
        requested_workers=args.workers,
        subpixel_backend=active_subpixel_backend,
        is_gpu=is_gpu,
    )

    total_scenes = len(parsed_scenes)
    total_dur = float(data.get("totalAudioDuration", sum(float(s["durationSec"]) for s in scenes)))
    eta_interval_min = max(0.0, float(args.eta_interval))

    # v3.8-B + v4.2-A + v4.2-C + v4.2-G + v4.4-A: Compute zero-drift smart transition plan
    # (start/after_hook intro + spoken-heading chapter pause alignment + silence-valley audio split snapping)
    raw_chapter_titles = data.get("chapterTitles") if isinstance(data.get("chapterTitles"), list) else None
    align_output_dir = Path(args.output).resolve().parent if args.output else None
    project_transcript_for_align = _load_project_transcript_for_alignment(
        data=data,
        base_dir=base_dir,
        subtitle_path=subtitle_path if subtitle_path.exists() else None,
        kinetic_path=kinetic_path if (kinetic_path is not None and kinetic_path.exists()) else None,
        output_dir=align_output_dir,
    )
    transition_plan = compute_zero_drift_transition_plan(
        scenes=scenes,
        fps=fps,
        chapter_titles=raw_chapter_titles,
        intro_frames=intro_frames if intro_video_path is not None else 0,
        outro_frames=outro_frames if outro_video_path is not None else 0,
        brand_transition_sec=BRAND_TRANSITION_SEC,
        intro_placement=requested_intro_placement,
        chapter_pause_sec=requested_chapter_pause_sec,
        audio_path=audio_path if (not args.no_audio) else None,
        ffmpeg_bin=ffmpeg_bin,
        transcript_words_or_segments=project_transcript_for_align,
    )
    chapter_align_events: list[dict] = transition_plan.get("chapter_align_events") or []
    silence_snap_events: list[dict] = transition_plan.get("silence_snap_events") or []
    effective_intro_placement: str = transition_plan["intro_placement"]
    hook_scene_index: int = int(transition_plan["hook_scene_index"])
    hook_end_frame: int = int(transition_plan["hook_end_frame"])
    hook_end_sec: float = float(transition_plan["hook_end_sec"])
    hook_end_orig_sec: float = float(transition_plan["hook_end_orig_sec"])
    intro_in_xf_frames: int = int(transition_plan["intro_in_xf_frames"])
    intro_out_xf_frames: int = int(transition_plan["intro_out_xf_frames"])
    timeline_mapper: TimelineOffsetMapper = transition_plan["timeline_mapper"]
    chapter_pause_events: list[dict] = transition_plan["chapter_pause_events"]
    chapter_pause_windows: list[tuple[float, float]] = timeline_mapper.chapter_pause_windows()
    actual_chapter_pause_sec: float = float(transition_plan["chapter_pause_sec"])
    chapter_pause_count: int = int(transition_plan["chapter_pause_count"])
    chapter_pause_total_sec: float = float(transition_plan["chapter_pause_total_sec"])
    is_after_hook_intro = bool(
        intro_video_path is not None
        and intro_frames > 0
        and effective_intro_placement == "after_hook"
        and hook_scene_index >= 0
    )
    shift_threshold_sec: float | None = hook_end_orig_sec if is_after_hook_intro else None
    trans_counts = transition_plan["counts"]
    # v4.1-B: Deterministic 2-phase camera choreography across photo scenes (no consecutive repeats, ~50% compound on >=7s photos)
    camera_choreo_stats = assign_photo_camera_motions(
        parsed_scenes=parsed_scenes,
        scene_durations_sec=[sp["timeline_f"] / float(fps) for sp in transition_plan["scene_plans"]],
    )
    raw_sfx_lib_override = str(data.get("sfxLibraryDir") or "").strip()
    effective_sfx_library_dir = (
        resolve_asset_path(raw_sfx_lib_override, base_dir)
        if raw_sfx_lib_override
        else repo_sfx_library_dir
    )

    # v4.2-E: Smart Subtle Atmosphere Visual FX & Dynamic Local Ambience Audio
    raw_atmo_fx_mode = (
        args.atmosphere_fx
        or data.get("atmosphereFxMode")
        or studio_flow.get("atmosphereFxMode")
        or "off"
    )
    atmosphere_fx_mode = atmosphere_fx.normalize_fx_intensity(str(raw_atmo_fx_mode))

    if args.no_ambience_sfx:
        ambience_audio_enabled = False
    elif args.ambience_sfx:
        ambience_audio_enabled = True
    elif args.ambience_audio in ("on", "off"):
        ambience_audio_enabled = args.ambience_audio == "on"
    elif isinstance(data.get("ambienceAudioEnabled"), bool):
        ambience_audio_enabled = bool(data.get("ambienceAudioEnabled"))
    elif isinstance(studio_flow.get("ambienceAudioEnabled"), bool):
        ambience_audio_enabled = bool(studio_flow.get("ambienceAudioEnabled"))
    else:
        ambience_audio_enabled = True

    raw_fx_cache_override = str(args.fx_cache_dir or data.get("fxCacheDir") or "").strip()
    effective_fx_cache_dir = (
        resolve_asset_path(raw_fx_cache_override, base_dir)
        if raw_fx_cache_override
        else (repo_brand_dir / "fx-cache")
    )

    # v4.9.6: Project-level visualMoodPreset + per-scene lightingMood FFmpeg grade
    # (100% deterministic; strictly excludes motion_graphic, custom_html, and brand intro/outro)
    visual_mood_preset = resolve_visual_mood_preset(
        data.get("visualMoodPreset")
        or (brand_cfg.get("visualMoodPreset") if isinstance(brand_cfg, dict) else None)
        or "neutral"
    )
    mood_graded_scenes = 0

    # Classify every scene once (v5.2.0: strict_planned_effects=True by default prevents auto-guessing VFX/ambience)
    strict_planned_effects = not (
        bool(getattr(args, "allow_auto_guess", False))
        or data.get("strictPlannedEffects") is False
    )
    scene_atmosphere_profiles: list[str] = []
    atmo_fx_clip_cache: dict[str, Path] = {}
    atmo_fx_applied_scenes = 0
    for ps in parsed_scenes:
        mood_info = resolve_scene_mood_grade(visual_mood_preset, ps)
        ps["mood_grade_filter"] = mood_info["ffmpeg_filter"]
        ps["effective_lighting_mood"] = mood_info["effective_lighting_mood"]
        if mood_info["ffmpeg_filter"]:
            mood_graded_scenes += 1

        prof = (
            "none"
            if strict_planned_effects
            else atmosphere_fx.classify_scene_atmosphere(ps)
        )
        ps["atmosphere_profile"] = prof
        scene_atmosphere_profiles.append(prof)
        fx_profiles = atmosphere_fx.resolve_scene_atmosphere_fx_profiles(
            ps,
            intensity=atmosphere_fx_mode,
            strict_planned_only=strict_planned_effects,
            allow_explicit_on_motion=True,
        )
        scene_fx_layers: list[dict] = []
        for fx_prof in fx_profiles:
            if fx_prof not in atmosphere_fx.VISUAL_FX_PROFILES:
                continue
            if fx_prof not in atmo_fx_clip_cache:
                fx_p = atmosphere_fx.ensure_atmosphere_fx_clip(
                    profile=fx_prof,
                    intensity=atmosphere_fx_mode,
                    cache_dir=effective_fx_cache_dir,
                    ffmpeg_bin=ffmpeg_bin,
                )
                if fx_p is not None:
                    atmo_fx_clip_cache[fx_prof] = fx_p
            if fx_prof in atmo_fx_clip_cache:
                fx_op = atmosphere_fx.get_profile_opacity(fx_prof, atmosphere_fx_mode)
                if fx_op > 0.001:
                    scene_fx_layers.append({
                        "profile": fx_prof,
                        "path": atmo_fx_clip_cache[fx_prof],
                        "opacity": fx_op,
                    })
        ps["atmosphere_fx_layers"] = scene_fx_layers
        if scene_fx_layers:
            ps["atmosphere_fx_path"] = scene_fx_layers[0]["path"]
            ps["atmosphere_fx_opacity"] = scene_fx_layers[0]["opacity"]
            atmo_fx_applied_scenes += 1
        else:
            ps["atmosphere_fx_path"] = None
            ps["atmosphere_fx_opacity"] = 0.0

    if visual_mood_preset != "neutral" or mood_graded_scenes > 0:
        print(
            f"[MOOD] preset={visual_mood_preset} graded_scenes={mood_graded_scenes}/{len(parsed_scenes)} "
            f"(custom_html/motion_graphic/brand_intro korumali)",
            flush=True,
        )

    # Discover ONLY real local ambience files (0 synthesis) and validate audio streams
    raw_ambience_lib = atmosphere_fx.discover_ambience_library(effective_sfx_library_dir)
    ambience_library: dict[str, Path] = {
        prof: fpath
        for prof, fpath in raw_ambience_lib.items()
        if probe_has_audio_stream(ffprobe_bin, fpath)
    }

    ambience_audio_blocks, ambience_skipped_reasons = build_ambience_audio_blocks_for_render(
        parsed_scenes=parsed_scenes,
        scene_atmosphere_profiles=scene_atmosphere_profiles,
        valid_real_sfx_events=valid_real_sfx_events,
        plan_bframes=transition_plan["boundary_frames"],
        fps=float(fps),
        ambience_library=ambience_library,
        is_after_hook_intro=is_after_hook_intro,
        hook_scene_index=hook_scene_index,
        actual_intro_sec=actual_intro_sec,
        actual_outro_sec=actual_outro_sec,
        ambience_audio_enabled=ambience_audio_enabled,
        no_audio=bool(args.no_audio),
        strict_planned_only=strict_planned_effects,
    )
    if ambience_skipped_reasons:
        preview_skipped = ", ".join(ambience_skipped_reasons[:12])
        extra_cnt = max(0, len(ambience_skipped_reasons) - 12)
        extra_suffix = f" (+{extra_cnt})" if extra_cnt else ""
        print(
            f"[AMBIENCE] {len(ambience_skipped_reasons)} sahne susturma/kilit/aktif-SFX kalkani ile atlandi: "
            f"{preview_skipped}{extra_suffix}",
            flush=True,
        )

    enable_transition_sfx = (not args.no_sfx) and bool(studio_flow.get("enableTransitionSfx", True))
    existing_sfx_times = [float(ev["atSec"]) for ev in valid_sfx_events] + [
        float(ev["startSec"]) for ev in valid_real_sfx_events
    ]
    existing_sfx_times_for_bridges = [
        max(
            0.0,
            timeline_mapper.map_narration(t_orig)
            - (0.0 if (is_after_hook_intro and t_orig < hook_end_orig_sec - 1e-4) else actual_intro_sec),
        )
        for t_orig in existing_sfx_times
    ]
    transition_audio_bridges: list[dict] = (
        plan_transition_audio_bridges(
            transitions=transition_plan["transitions"],
            sfx_library_dir=effective_sfx_library_dir,
            existing_sfx_times=existing_sfx_times_for_bridges,
            ffprobe_bin=ffprobe_bin,
        )
        if enable_transition_sfx
        else []
    )
    for br in transition_audio_bridges:
        br_idx = int(br.get("sceneIndex", 0))
        br_intro_off = 0.0 if (is_after_hook_intro and br_idx <= hook_scene_index) else actual_intro_sec
        br["globalStartSec"] = round(max(0.0, float(br.get("startSec", 0.0)) + br_intro_off), 4)
    all_real_sfx_events = [*valid_real_sfx_events, *transition_audio_bridges]

    # v4.0-B: Universal Prestige YouTube RGBA Engagement Overlays & Local SFX Sync
    studio_defaults_path = repo_root_dir / "belgeselci" / "studio-defaults.json"
    youtube_cta_enabled = _resolve_youtube_cta_enabled(
        timeline_data=data,
        brand_cfg=brand_cfg,
        studio_defaults_path=studio_defaults_path,
        cli_no_cta=bool(args.no_cta),
    )
    cta_chapter_times: list[float] = _normalize_chapter_times(raw_chapter_titles)
    for tr in transition_plan["transitions"]:
        if tr.get("reason") == "chapter_start":
            ch_t = float(tr.get("orig_start_sec", tr.get("start_sec", 0.0)))
            if all(abs(ch_t - existing) > 0.5 for existing in cta_chapter_times):
                cta_chapter_times.append(ch_t)
    cta_chapter_times.sort()

    planned_cta_overlays = plan_youtube_cta_overlays(
        narration_dur_sec=float(transition_plan["orig_doc_sec"]),
        intro_sec=actual_intro_sec,
        chapter_times_sec=cta_chapter_times,
        enabled=youtube_cta_enabled,
        intro_placement=effective_intro_placement,
        hook_end_sec=hook_end_orig_sec,
        timeline_mapper=timeline_mapper,
        cta_placements=data.get("youtubeCtaPlacements") if isinstance(data.get("youtubeCtaPlacements"), list) else None,
    )
    resolved_cta_overlays: list[dict] = []
    cta_sfx_events: list[dict] = []
    cta_sfx_silent_notice_needed = False
    if planned_cta_overlays:
        _cta_generic_placeholders = {
            "belgesel kanali",
            "belgesel studyosu",
            "belgesel studyosu v2",
            "kanal adi",
            "youtube kanali",
            "kanal",
            "kanalim",
            "belgesel",
            "channel name",
            "documentary channel",
            "youtube channel",
            "your channel",
        }

        def _norm_cta_ph(val: str) -> str:
            s = str(val or "").strip().lower()
            for a, b in (("ı", "i"), ("İ", "i"), ("ğ", "g"), ("ü", "u"), ("ş", "s"), ("ö", "o"), ("ç", "c")):
                s = s.replace(a, b)
            return " ".join(s.replace("_", " ").replace("-", " ").split())

        def _pick_real_cta_channel(*vals: object) -> str | None:
            for v in vals:
                if not isinstance(v, str):
                    continue
                clean = v.strip()
                if len(clean) >= 2 and _norm_cta_ph(clean) not in _cta_generic_placeholders:
                    return clean
            return None

        proj_brand_file_cfg: dict = {}
        try:
            proj_brand_file_path = base_dir / "brand_config.json"
            if proj_brand_file_path.is_file():
                parsed_pb = json.loads(proj_brand_file_path.read_text(encoding="utf-8-sig"))
                if isinstance(parsed_pb, dict):
                    proj_brand_file_cfg = parsed_pb
        except Exception:
            proj_brand_file_cfg = {}

        cta_channel_override = _pick_real_cta_channel(
            proj_brand_file_cfg.get("channelName"),
            proj_brand_file_cfg.get("channel_name"),
            proj_brand_file_cfg.get("brandName"),
            proj_brand_file_cfg.get("brand_name"),
            proj_brand_file_cfg.get("channelTitle"),
            data.get("channelName"),
            data.get("channel_name"),
            data.get("brandName"),
            data.get("brand_name"),
            brand_cfg.get("channelName"),
            brand_cfg.get("channel_name"),
            brand_cfg.get("brandName"),
            brand_cfg.get("brand_name"),
            brand_cfg.get("channelTitle"),
        )
        cta_farewell_override = str(
            data.get("ctaFarewellText") or brand_cfg.get("ctaFarewellText") or ""
        ).strip() or None
        cta_logo_override = str(
            data.get("logoPath") or brand_cfg.get("logoPath") or brand_cfg.get("logoFilename") or ""
        ).strip() or None
        resolved_cta_overlays = _prepare_cached_cta_overlay_files(
            cta_plans=planned_cta_overlays,
            repo_root_dir=repo_root_dir,
            ffmpeg_bin=ffmpeg_bin,
            fps=fps,
            channel_name_override=cta_channel_override,
            farewell_text_override=cta_farewell_override,
            project_dir=base_dir,
            logo_path_override=cta_logo_override,
        )
        if resolved_cta_overlays and (not args.no_sfx):
            sfx_occupied_for_cta = [
                *existing_sfx_times,
                *(float(ev["startSec"]) for ev in transition_audio_bridges),
            ]
            cta_sfx_events, found_local_cta_sfx = plan_youtube_cta_sfx_events(
                cta_plans=resolved_cta_overlays,
                sfx_library_dir=effective_sfx_library_dir,
                existing_sfx_times=sfx_occupied_for_cta,
                ffprobe_bin=ffprobe_bin,
            )
            if cta_sfx_events:
                all_real_sfx_events.extend(cta_sfx_events)
            elif not found_local_cta_sfx:
                cta_sfx_silent_notice_needed = True

    # v4.3-D: Local Micro-SFX Transition Sounds (0 synthesis, 0 LLM, 0.0000s drift, >=3.5s cooldown)
    if args.disable_micro_sfx:
        micro_sfx_enabled = False
    elif args.enable_micro_sfx:
        micro_sfx_enabled = True
    elif isinstance(data.get("enableMicroSfx"), bool):
        micro_sfx_enabled = bool(data.get("enableMicroSfx"))
    elif isinstance(studio_flow.get("enableMicroSfx"), bool):
        micro_sfx_enabled = bool(studio_flow.get("enableMicroSfx"))
    else:
        micro_sfx_enabled = True

    # v4.7.7: Per-scene explicit `customSfx` overrides (strictly confined to `sfx-library/`, 0.0000s drift)
    est_total_timeline_sec_sfx = (
        actual_intro_sec
        + (transition_plan["boundary_frames"][-1] / float(fps))
        + actual_outro_sec
    )
    custom_scene_sfx_events: list[dict] = []
    custom_sfx_scene_indices: set[int] = set()
    if not args.no_audio:
        custom_scene_sfx_events, custom_sfx_scene_indices = micro_sfx.plan_scene_custom_sfx_events(
            sfx_root=effective_sfx_library_dir,
            timeline_mapper=timeline_mapper,
            scenes=scenes,
            total_timeline_sec=est_total_timeline_sec_sfx,
            probe_duration_fn=lambda p: probe_media_duration(ffprobe_bin, p),
            probe_has_audio_fn=lambda p: probe_has_audio_stream(ffprobe_bin, p),
        )
        if custom_scene_sfx_events:
            all_real_sfx_events.extend(custom_scene_sfx_events)

        # v5.1.2: Per-scene multi-SFX extra layers (`extraSfx` · maks. 3/sahne) — Katman 1'i bastırmadan eşzamanlı mikslenir
        plan_bframes_extra: list[int] = transition_plan["boundary_frames"]
        scene_global_starts_extra: list[float] = []
        scene_durations_extra: list[float] = []
        for i_sc in range(len(parsed_scenes)):
            is_pre_hook_sc = is_after_hook_intro and (i_sc <= hook_scene_index)
            sc_intro_off = 0.0 if is_pre_hook_sc else actual_intro_sec
            g_s = sc_intro_off + (plan_bframes_extra[i_sc] / float(fps))
            g_e = sc_intro_off + (plan_bframes_extra[i_sc + 1] / float(fps))
            scene_global_starts_extra.append(round(max(0.0, g_s), 4))
            scene_durations_extra.append(round(max(0.0, g_e - g_s), 4))

        extra_scene_sfx_events = collect_extra_sfx_events_for_scenes(
            parsed_scenes,
            effective_sfx_library_dir,
            timeline_mapper,
            is_after_hook_intro,
            hook_scene_index,
            actual_intro_sec,
            scene_global_starts_extra,
            scene_durations_extra,
            probe_duration_fn=lambda p: probe_media_duration(ffprobe_bin, p),
            probe_has_audio_fn=lambda p: probe_has_audio_stream(ffprobe_bin, p),
            total_timeline_sec=est_total_timeline_sec_sfx,
        )
        if extra_scene_sfx_events:
            all_real_sfx_events.extend(extra_scene_sfx_events)
            print(
                f"[MULTI-SFX] {len(extra_scene_sfx_events)} ek ses katmani (extraSfx) final mikse eklendi.",
                flush=True,
            )

    raw_micro_sfx_lib = micro_sfx.discover_micro_sfx_library(effective_sfx_library_dir)
    micro_sfx_library: dict[str, Path] = {
        cat: fpath
        for cat, fpath in raw_micro_sfx_lib.items()
        if probe_has_audio_stream(ffprobe_bin, fpath)
    }
    micro_sfx_events: list[dict] = []
    if micro_sfx_enabled and (not args.no_audio) and micro_sfx_library:
        occupied_for_micro: list[float] = []
        for ev in all_real_sfx_events:
            g_ev = ev.get("globalStartSec")
            if g_ev is None:
                try:
                    g_ev = timeline_mapper.map_narration(float(ev.get("startSec", 0.0)))
                except (TypeError, ValueError):
                    continue
            try:
                occupied_for_micro.append(float(g_ev))
            except (TypeError, ValueError):
                continue
        for ev in valid_sfx_events:
            try:
                occupied_for_micro.append(timeline_mapper.map_narration(float(ev.get("atSec", 0.0))))
            except (TypeError, ValueError):
                continue
        micro_sfx_events = micro_sfx.plan_micro_sfx_events(
            sfx_library=micro_sfx_library,
            timeline_mapper=timeline_mapper,
            scenes=scenes,
            raw_chapter_titles=raw_chapter_titles,
            transitions=transition_plan["transitions"],
            cta_overlays=resolved_cta_overlays or planned_cta_overlays,
            is_after_hook_intro=is_after_hook_intro,
            hook_end_orig_sec=hook_end_orig_sec,
            hook_end_sec=hook_end_sec,
            total_timeline_sec=est_total_timeline_sec_sfx,
            occupied_global_times=occupied_for_micro,
            probe_duration_fn=lambda p: probe_media_duration(ffprobe_bin, p),
            sfx_root=effective_sfx_library_dir,
        )
        if micro_sfx_events:
            all_real_sfx_events.extend(micro_sfx_events)

    # v4.4-B + v4.7.7: Local Cultural & Nature Event SFX (`sfx-library/events/`)
    # 0 synthesis, 0 LLM, negative-context guard, per-scene mute/custom override, max 1/scene, >=45.0s cooldown, -27.0 dB, 0.0000s drift
    if isinstance(data.get("enableEventSfx"), bool):
        event_sfx_enabled = bool(data.get("enableEventSfx"))
    elif isinstance(studio_flow.get("enableEventSfx"), bool):
        event_sfx_enabled = bool(studio_flow.get("enableEventSfx"))
    else:
        event_sfx_enabled = True

    raw_event_sfx_lib = micro_sfx.discover_event_sfx_library(effective_sfx_library_dir)
    event_sfx_library: list[dict] = [
        entry
        for entry in raw_event_sfx_lib
        if probe_has_audio_stream(ffprobe_bin, Path(entry["path"]))
    ]
    event_sfx_events: list[dict] = []
    has_explicit_sfx_plan = (
        micro_sfx.timeline_has_explicit_sfx_plan(data, scenes)
        or strict_planned_effects
    )
    if event_sfx_enabled and (not args.no_audio) and event_sfx_library:
        event_sfx_events = micro_sfx.plan_event_sfx_events(
            event_library=event_sfx_library,
            timeline_mapper=timeline_mapper,
            scenes=scenes,
            total_timeline_sec=est_total_timeline_sec_sfx,
            overridden_scene_indices=custom_sfx_scene_indices,
            probe_duration_fn=lambda p: probe_media_duration(ffprobe_bin, p),
            sfx_root=effective_sfx_library_dir,
            explicit_sfx_plan=has_explicit_sfx_plan,
            timeline_data=data,
        )
        if event_sfx_events:
            all_real_sfx_events.extend(event_sfx_events)

    print("=" * 72, flush=True)
    print("Belgesel Studyosu v2.0 - Hibrit Tek-Gecisli 16:9 1080p Render Motoru", flush=True)
    if audio_missing_notice:
        print(
            f"Bilgi        : '{audio_missing_notice}' bulunamadi -> Sessiz 1080p video uretilecek.",
            flush=True,
        )
    if audio_name:
        total_sfx_display = len(valid_sfx_events) + len(all_real_sfx_events)
        if args.raw_audio_copy and total_sfx_display == 0 and not valid_music_tracks and actual_intro_sec <= 0.0 and actual_outro_sec <= 0.0 and chapter_pause_total_sec <= 0.0:
            audio_mode = "Dokunulmadan -c:a copy (--raw-audio-copy)"
        else:
            sfx_note = f"{total_sfx_display} efekt + " if total_sfx_display > 0 else ""
            audio_mode = f"Broadcast Master v3.9-B ({sfx_note}-14.0 LUFS / <= -1.0 dBTP, 48kHz 320k AAC)"
        print(f"Ses Dosyasi  : {audio_name} ({fmt_time(total_dur)}) [{audio_mode}]", flush=True)
    elif valid_sfx_events or all_real_sfx_events:
        print(
            f"Ses Dosyasi  : Yok (Yalnizca {len(valid_sfx_events) + len(all_real_sfx_events)} SFX efekti mikslenecek)",
            flush=True,
        )
    else:
        print(f"Ses Dosyasi  : Yok (Sessiz 16:9 1080p goruntu | {fmt_time(total_dur)})", flush=True)
    print(
        f"Sahneler     : {total_scenes} adet ({image_scene_count} resim, {video_scene_count} video/motion) | 1920x1080 @ {fps}fps CFR",
        flush=True,
    )
    print(
        f"🚀 Video Kodlayıcı: {enc_info['label']} [{enc_info['profile_note']}] | "
        f"Paralel Isci: {workers} ({threads_per_worker} thread/isci)",
        flush=True,
    )
    ch_fade_cnt = sum(
        1 for tr in transition_plan["transitions"] if tr.get("reason") == "chapter_start" and tr.get("frames", 0) > 0
    )
    print(
        f"Hareket/Gecis: %{zoom_speed * 100:.2f}/sn (11 Kamera Hareketi | 2-Fazli={camera_choreo_stats['compound_count']}/{camera_choreo_stats['photo_total']} foto) | "
        f"Akilli Gecis: fade={trans_counts['fade']} (bolum={ch_fade_cnt}), smoothleft={trans_counts['smoothleft']}, "
        f"fadeblack={trans_counts['fadeblack']}, cut={trans_counts['cut']} (sapma={transition_plan['drift_sec']:.3f}s)",
        flush=True,
    )
    if transition_audio_bridges:
        ch_br = sum(
            1
            for b in transition_audio_bridges
            if b.get("bridgeRole") == "chapter"
            or b.get("transitionReason") == "chapter_start"
            or b.get("transitionType") == "fadeblack"
        )
        sl_br = sum(1 for b in transition_audio_bridges if b.get("transitionType") == "smoothleft")
        print(
            f"Ses Koprusu  : {len(transition_audio_bridges)} gecis SFX "
            f"(bolum={ch_br} @ {CHAPTER_BRIDGE_DB:.0f} dB, smoothleft={sl_br} @ {EDITORIAL_BRIDGE_DB:.0f} dB)",
            flush=True,
        )
    else:
        print("Ses Koprusu  : 0 (uygun lokal sfx-library dosyasi yok veya cakisma korumasiyla atlandi)", flush=True)
    print(f"Altyazi      : {'ACIK (' + subtitle_name + ')' if burn_subtitles else 'KAPALI'}", flush=True)
    if burn_kinetic and raw_kinetic_name:
        kin_mode_lbl = kinetic_mode or "ass"
        print(f"Kinetik Sub  : ACIK ({raw_kinetic_name} | mod={kin_mode_lbl})", flush=True)
    if burn_subtitles or burn_kinetic:
        print(
            f"Altyazi Senk : {subtitle_sync_offset_sec:+.2f} sn (Kinetik & Secme · Bolum basliklari haric)",
            flush=True,
        )
    print(f"Bolum Title  : {'ACIK (' + chapters_name + ')' if burn_chapters else 'KAPALI'}", flush=True)
    if intro_video_path is not None or outro_video_path is not None:
        brand_parts = []
        if intro_video_path is not None:
            intro_xf_note = f" +{transition_plan['intro_xf_frames'] / float(fps):.2f}s fade" if transition_plan["intro_xf_frames"] > 0 else ""
            place_note = f" [kanca sonrasi #{hook_scene_index + 1} @ {hook_end_sec:.2f}s]" if is_after_hook_intro else " [baslangic 00:00]"
            brand_parts.append(f"Intro {actual_intro_sec:.1f}s{intro_xf_note}{place_note}")
        if outro_video_path is not None:
            outro_xf_note = f" +{transition_plan['outro_xf_frames'] / float(fps):.2f}s fade" if transition_plan["outro_xf_frames"] > 0 else ""
            brand_parts.append(f"Outro {actual_outro_sec:.1f}s{outro_xf_note}")
        print(f"Marka Paketi : {' + '.join(brand_parts)} (0.000s senkron korumali)", flush=True)
        if intro_video_path is not None and intro_frames > 0:
            telemetry_scene_num = (hook_scene_index + 1) if is_after_hook_intro else 0
            print(
                f"[INTRO] placement={effective_intro_placement} hook_scene=#{telemetry_scene_num} "
                f"hook_end={hook_end_sec:.2f}s intro_net_dur={actual_intro_sec:.2f}s "
                f"drift={transition_plan['drift_sec']:.4f}s",
                flush=True,
            )
    print(
        f"[CHAPTER_PAUSE] sec={actual_chapter_pause_sec:.2f} count={chapter_pause_count} "
        f"total_added={chapter_pause_total_sec:.2f}s drift={transition_plan['drift_sec']:.4f}s",
        flush=True,
    )
    for align_ev in chapter_align_events:
        tier_lbl = str(align_ev.get("tier") or ("A" if align_ev.get("found_spoken") else "fallback"))
        src_lbl = str(align_ev.get("source") or "inline")
        matched_lbl = str(align_ev.get("matched_text") or " ".join(align_ev.get("matched_words") or []))
        delta_val = float(align_ev.get("delta_sec", float(align_ev["valley_t"]) - float(align_ev["raw_start"])))
        reason_suffix = (
            f", reason={align_ev['fallback_reason']}"
            if not align_ev.get("found_spoken") and align_ev.get("fallback_reason")
            else ""
        )
        print(
            f'[CHAPTER_ALIGN] Bölüm {align_ev["chapter_num"]} ("{align_ev.get("title", "")}") '
            f'raw={align_ev["raw_start"]:.2f}s -> aligned={align_ev["valley_t"]:.2f}s '
            f'(delta={delta_val:+.2f}s, tier={tier_lbl}, matched="{matched_lbl}", source={src_lbl}{reason_suffix})',
            flush=True,
        )
    for snap_ev in silence_snap_events:
        print(
            f"[SILENCE_SNAP] target={snap_ev['target_t']:.2f}s -> snapped={snap_ev['snapped_t']:.2f}s "
            f"delta={snap_ev['delta_sec']:+.2f}s rms_before={snap_ev['rms_before_db']:.1f}dB "
            f"rms_after={snap_ev['rms_after_db']:.1f}dB",
            flush=True,
        )
    print(f"[SUBPIXEL_CAM] backend={detect_subpixel_camera_backend()}", flush=True)
    print(
        f"[ATMOSPHERE] fx={atmosphere_fx_mode} applied_scenes={atmo_fx_applied_scenes} "
        f"ambience_blocks={len(ambience_audio_blocks)} library_ready={len(ambience_library)}/7",
        flush=True,
    )
    print(
        micro_sfx.format_micro_sfx_log(
            enabled=bool(micro_sfx_enabled),
            ready_count=len(micro_sfx_library),
            planned_count=len(micro_sfx_events),
        ),
        flush=True,
    )
    print(
        micro_sfx.format_event_sfx_log(
            enabled=bool(event_sfx_enabled),
            ready_count=len(event_sfx_library),
            planned_count=len(event_sfx_events),
        ),
        flush=True,
    )
    if valid_music_tracks:
        eff_breathing_floor = compute_bgm_breathing_floor_db(music_duck_db, music_volume_offset_db)
        swell_lbl = (
            f"Chapter Pause Swell +{BGM_CHAPTER_PAUSE_SWELL_DB:.1f} dB"
            if chapter_pause_windows
            else f"Chapter Swell +{BGM_CHAPTER_SWELL_DB:.1f} dB"
        )
        print(
            f"Fon Muzigi   : {len(valid_music_tracks)} parca (Oto -15.5 LUFS) | "
            f"Intro/Outro {music_intro_full_db:.1f} dB -> Nefes {eff_breathing_floor:.1f} dB / "
            f"Sidechain -25..-26 dB (Vocal EQ 1.8kHz -4dB + {swell_lbl}) -> Fade-Out {music_outro_fade_out_sec:.1f}s",
            flush=True,
        )
    if valid_real_sfx_events:
        intro_sync_note = f" | Intro +{actual_intro_sec:.1f}s senkron" if actual_intro_sec > 0.0 else ""
        print(
            f"Gercek SFX   : {len(valid_real_sfx_events)} efekt | Seviye {real_sfx_master_db:.1f} dB{intro_sync_note}",
            flush=True,
        )
    if resolved_cta_overlays:
        cta_summary = ", ".join(
            f"{ov['variant']}@{ov['globalStartSec']:.1f}s" for ov in resolved_cta_overlays
        )
        cache_hits = sum(1 for ov in resolved_cta_overlays if ov.get("cached"))
        print(
            f"YouTube CTA  : ACIK ({len(resolved_cta_overlays)} RGBA katman: {cta_summary} | "
            f"onbellek={cache_hits}/{len(resolved_cta_overlays)}, CTA-SFX={len(cta_sfx_events)})",
            flush=True,
        )
        if cta_sfx_silent_notice_needed:
            print(CTA_SFX_SILENT_NOTICE, flush=True)
    elif youtube_cta_enabled:
        print("YouTube CTA  : ACIK (kisa video/uygun aralik yok -> 0 katman)", flush=True)
    else:
        print("YouTube CTA  : KAPALI", flush=True)
    print("=" * 72, flush=True)

    resume_mode = bool(args.resume)
    tmp_dir = base_dir / "_belgesel_render_tmp"
    if tmp_dir.exists() and not resume_mode:
        shutil.rmtree(tmp_dir, ignore_errors=True)
    tmp_dir.mkdir(parents=True, exist_ok=True)
    resume_manifest = (
        load_resume_manifest(tmp_dir)
        if resume_mode
        else {
            "version": 1,
            "segments": {},
            "prep_scenes": {},
            "total_body_scenes": 0,
            "completed_body_scenes": 0,
        }
    )
    manifest_lock = threading.Lock()
    render_succeeded = False

    started_at = time.time()

    try:
        # 1) Altyazi ve bolum basliklarini 1080p ASS olarak bir kez hazirla
        #    (Birlesik TimelineOffsetMapper: intro placement + tum bolum nefes duraklamalari)
        #    v4.9.4: Metin-odakli motion_graphic / custom_html sahnelerinde ve metin ortusen
        #    motion sahnelerinde hem Secme (.SRT) hem Kinetik (.ASS) gecici kopyalar uzerinde
        #    bastirilir (orijinal proje dosyalari ve Bolum Basliklari dokunulmaz).
        effective_srt_src = subtitle_path
        effective_kinetic_src = kinetic_path
        if burn_subtitles or (burn_kinetic and kinetic_path is not None):
            tmp_srt_copy: Path | None = None
            tmp_kinetic_copy: Path | None = None
            if burn_subtitles and subtitle_path.exists() and subtitle_path.is_file():
                tmp_srt_copy = tmp_dir / "subtitles_motion_filtered.srt"
                shutil.copy2(subtitle_path, tmp_srt_copy)
                effective_srt_src = tmp_srt_copy
            if burn_kinetic and kinetic_path is not None and kinetic_path.exists() and kinetic_path.is_file():
                tmp_kinetic_copy = tmp_dir / "kinetic_motion_filtered.ass"
                shutil.copy2(kinetic_path, tmp_kinetic_copy)
                effective_kinetic_src = tmp_kinetic_copy

            # v4.9.6: Use post-snap narration scene boundaries (`orig_boundary_frames`) so motion-text
            # suppression windows stay 100% locked with `snap_chapter_cut_to_silence_valley`!
            orig_bf = transition_plan.get("orig_boundary_frames") or []
            snapped_scenes_for_shield: list[dict] = []
            for s_idx, raw_sc in enumerate(scenes):
                if isinstance(raw_sc, dict) and (s_idx + 1) < len(orig_bf):
                    sc_copy = dict(raw_sc)
                    sc_copy["startSec"] = orig_bf[s_idx] / float(fps)
                    sc_copy["endSec"] = orig_bf[s_idx + 1] / float(fps)
                    snapped_scenes_for_shield.append(sc_copy)
                else:
                    snapped_scenes_for_shield.append(raw_sc)

            motion_sub_stats = suppress_subtitles_on_text_motion_scenes(
                tmp_srt_copy,
                tmp_kinetic_copy,
                snapped_scenes_for_shield,
                base_dir,
            )
            if (
                motion_sub_stats["srt_suppressed"] > 0
                or motion_sub_stats["srt_trimmed"] > 0
                or motion_sub_stats["ass_suppressed"] > 0
            ):
                print(
                    f"[CIFT-METIN-KALKANI] {motion_sub_stats['windows']} metin/motion penceresi: "
                    f"Secme SRT {motion_sub_stats['srt_suppressed']} bastirildi / "
                    f"{motion_sub_stats['srt_trimmed']} kirpildi / {motion_sub_stats['srt_kept']} korundu | "
                    f"Kinetik ASS {motion_sub_stats['ass_suppressed']} bastirildi / "
                    f"{motion_sub_stats['ass_kept']} korundu.",
                    flush=True,
                )

        # v5.0.3: Active speech window bounds for ear-sync fine-tuning (`subtitleSyncOffsetSec`)
        narrator_end_global_sec: float | None = (
            float(transition_plan["boundary_frames"][-1]) / float(fps)
            if transition_plan.get("boundary_frames")
            else None
        )
        chapter_cut_globals: list[float] = [
            float(sp["start_sec"])
            for idx_sp, sp in enumerate(transition_plan.get("scene_plans") or [])
            if idx_sp > 0
            and idx_sp < len(parsed_scenes)
            and bool(parsed_scenes[idx_sp].get("is_chapter_start"))
            and float(sp.get("start_sec", 0.0)) > 0.1
        ]

        sub_intervals: list[tuple[float, float]] = []
        rel_sub_ass: str | None = None
        if burn_subtitles:
            sub_ass_path = tmp_dir / "subtitles_burn.ass"
            sub_intervals = convert_srt_to_1080p_ass(
                effective_srt_src,
                sub_ass_path,
                data.get("subtitleStyle"),
                offset_sec=actual_intro_sec,
                shift_after_sec=shift_threshold_sec,
                timeline_mapper=timeline_mapper,
            )
            if sub_intervals and abs(subtitle_sync_offset_sec) > 1e-6:
                sub_intervals = apply_subtitle_sync_offset_to_ass_file(
                    sub_ass_path,
                    sync_offset_sec=subtitle_sync_offset_sec,
                    timeline_mapper=timeline_mapper,
                    speech_cut_boundaries=chapter_cut_globals,
                    max_global_sec=narrator_end_global_sec,
                    mode="narration",
                )
            if sub_intervals:
                rel_sub_ass = sub_ass_path.relative_to(base_dir).as_posix()

        chap_intervals: list[tuple[float, float]] = []
        rel_chap_ass: str | None = None
        if burn_chapters:
            chap_copy_path = tmp_dir / "chapters_burn.ass"
            # NOTE: chapters.ass is NEVER shifted by subtitleSyncOffsetSec (v5.0.3 contract)
            shift_ass_file(
                chapters_path,
                chap_copy_path,
                actual_intro_sec,
                shift_after_sec=shift_threshold_sec,
                timeline_mapper=timeline_mapper,
                mode="chapter_card",
            )
            chap_intervals = extract_ass_intervals(chap_copy_path)
            if chap_intervals:
                rel_chap_ass = chap_copy_path.relative_to(base_dir).as_posix()

        kinetic_intervals: list[tuple[float, float]] = []
        rel_kinetic_ass: str | None = None
        if burn_kinetic and effective_kinetic_src is not None:
            kinetic_copy_path = tmp_dir / "kinetic_burn.ass"
            shift_ass_file(
                effective_kinetic_src,
                kinetic_copy_path,
                actual_intro_sec,
                shift_after_sec=shift_threshold_sec,
                timeline_mapper=timeline_mapper,
                mode="narration",
            )
            if abs(subtitle_sync_offset_sec) > 1e-6:
                apply_subtitle_sync_offset_to_ass_file(
                    kinetic_copy_path,
                    sync_offset_sec=subtitle_sync_offset_sec,
                    timeline_mapper=timeline_mapper,
                    speech_cut_boundaries=chapter_cut_globals,
                    max_global_sec=narrator_end_global_sec,
                    mode="narration",
                )
            if sub_intervals:
                kept_k, suppressed_k = filter_kinetic_ass_file_against_selective(
                    kinetic_copy_path,
                    sub_intervals,
                    pad_sec=0.15,
                )
                print(
                    f"[ALTYAZI-CIFT] Secme altyazi onceligi: {suppressed_k} cakisan kinetik satir "
                    f"bastirildi, {kept_k} kinetik + {len(sub_intervals)} secme altyazi birlikte yakiliyor.",
                    flush=True,
                )
            kinetic_intervals = extract_ass_intervals(kinetic_copy_path)
            if kinetic_intervals:
                rel_kinetic_ass = kinetic_copy_path.relative_to(base_dir).as_posix()

        # 2) Kare-hassas (frame-accurate) Zero-Drift dilim ve Akilli Gecis Yonetmeni plani:
        #    [Intro, Intro->S1, Body 0, Trans 0->1, Body 1, ..., Body N-1, SN->Outro, Outro]
        boundary_frames: list[int] = transition_plan["boundary_frames"]
        timeline_frames: list[int] = transition_plan["timeline_frames"]
        planned_transitions: list[dict] = transition_plan["transitions"]
        scene_plans: list[dict] = transition_plan["scene_plans"]
        intro_xf_frames: int = transition_plan["intro_xf_frames"]
        outro_xf_frames: int = transition_plan["outro_xf_frames"]

        scene_meta: list[dict] = []
        video_prep_list: list[dict] = []

        for i, ps in enumerate(parsed_scenes):
            sp = scene_plans[i]
            head_f = sp["head_f"]
            tail_f = sp["tail_f"]
            l_frames = sp["l_frames"]
            l_sec = l_frames / float(fps)
            pose_start, pose_end = compute_camera_endpoints(ps["camera_motion"], l_sec, zoom_speed)

            prep_path = tmp_dir / f"prep_scene_{i:04d}.mp4" if ps["is_video"] else None
            meta = {
                "scene_num": i + 1,
                "media_type": ps["media_type"],
                "is_video": ps["is_video"],
                "img_path": ps["img_path"],
                "video_clips": ps["video_clips"],
                "video_fit_mode": ps["video_fit_mode"],
                "prepared_video_path": prep_path,
                "fit_strategy_used": "",
                "label": ps["label"],
                "camera_motion": ps["camera_motion"],
                "head_f": head_f,
                "tail_f": tail_f,
                "start_sec": sp["start_sec"],
                "orig_start_sec": sp["orig_start_sec"],
                "timeline_f": sp["timeline_f"],
                "orig_timeline_f": sp["orig_timeline_f"],
                "is_chapter_start": bool(sp.get("is_chapter_start") or ps.get("is_chapter_start")),
                "chapter_pause_frames": sp["chapter_pause_frames"],
                "chapter_pause_sec": sp["chapter_pause_sec"],
                "l_frames": l_frames,
                "pose_start": pose_start,
                "pose_end": pose_end,
                "atmosphere_profile": ps.get("atmosphere_profile", "none"),
                "atmosphere_fx_path": ps.get("atmosphere_fx_path"),
                "atmosphere_fx_opacity": float(ps.get("atmosphere_fx_opacity") or 0.0),
                "atmosphere_fx_layers": list(ps.get("atmosphere_fx_layers") or []),
                "mood_grade_filter": str(ps.get("mood_grade_filter") or ""),
            }
            scene_meta.append(meta)
            if ps["is_video"]:
                video_prep_list.append(meta)

        # 2.5) Video / Motion sahnelerini paralel olarak 1080p 30fps CFR standardina hazirla
        # Faz 1 hazirlik ilerleme takipcisi icin total_video_sec on hesaplamasi (sifir/None korumali);
        # dilim plani tamamlandiginda boundary_frames[-1] ile kesin degerle guncellenir.
        _pre_boundary_frames = boundary_frames[-1] if boundary_frames else 0
        if _pre_boundary_frames and _pre_boundary_frames > 0:
            total_video_sec = float(_pre_boundary_frames) / float(max(1, fps))
        else:
            _scene_meta_sec = sum(
                float(sm.get("timeline_f") or 0) / float(max(1, fps))
                for sm in scene_meta
            )
            total_video_sec = float(_scene_meta_sec if _scene_meta_sec > 0.0 else (total_dur or 0.0))
        if not math.isfinite(total_video_sec) or total_video_sec < 0.0:
            total_video_sec = 0.0

        prep_pct_end = 0.0
        if video_prep_list:
            prep_to_run: list[dict] = []
            prep_reused_count = 0
            prep_fps_map: dict[str, str] = {}
            prep_manifest_entries = resume_manifest.setdefault("prep_scenes", {})
            for sm in video_prep_list:
                prep_p = sm.get("prepared_video_path")
                prep_key = prep_p.name if prep_p is not None else f"prep_scene_{sm['scene_num']:04d}.mp4"
                prep_fp = compute_prep_video_fingerprint(sm, fps=fps, zoom_speed=zoom_speed)
                prep_fps_map[prep_key] = prep_fp
                can_reuse_prep = (
                    resume_mode
                    and prep_p is not None
                    and not (enable_ai_video_audio and sm.get("media_type") == "ai_video")
                    and isinstance(prep_manifest_entries.get(prep_key), dict)
                    and prep_manifest_entries[prep_key].get("fingerprint") == prep_fp
                    and is_valid_cached_clip(prep_p)
                )
                if can_reuse_prep:
                    sm["fit_strategy_used"] = str(
                        prep_manifest_entries[prep_key].get("fit_strategy_used") or "resume_cache"
                    )
                    prep_reused_count += 1
                else:
                    prep_to_run.append(sm)

            if prep_reused_count > 0:
                print(
                    f"\n[RESUME] {prep_reused_count}/{len(video_prep_list)} video/animasyon sahnesi hazirlik onbelleginden geri yuklendi.",
                    flush=True,
                )

            if prep_to_run:
                prep_pct_end = 12.0
                prep_progress_tracker = ThreePhaseProgressTracker(
                    total_scenes=max(1, len(scene_meta)),
                    total_video_sec=total_video_sec,
                    ema_window=8,
                    prep_end_pct=prep_pct_end,
                )
                prep_total_count = len(video_prep_list)
                prep_done_count = prep_reused_count
                print(
                    f"\nVideo & animasyon sahneleri 1080p/30fps standardina hazirlaniyor ({len(prep_to_run)} sahne)...",
                    flush=True,
                )
                print(
                    prep_progress_tracker.format_phase1_prep(
                        prep_done_count,
                        prep_total_count,
                        "Faz 1/3 — Video & Animasyon Hazırlık",
                    ),
                    flush=True,
                )
                with ThreadPoolExecutor(max_workers=workers) as prep_pool:
                    prep_futs = [
                        prep_pool.submit(
                            prepare_video_scene,
                            sm,
                            ffmpeg_bin,
                            ffprobe_bin,
                            fps,
                            zoom_speed,
                            threads_per_worker,
                        )
                        for sm in prep_to_run
                    ]
                    for fut in as_completed(prep_futs):
                        done_sm = fut.result()
                        done_prep_p = done_sm.get("prepared_video_path")
                        if done_prep_p is not None and is_valid_cached_clip(done_prep_p):
                            with manifest_lock:
                                resume_manifest.setdefault("prep_scenes", {})[done_prep_p.name] = {
                                    "fingerprint": prep_fps_map.get(done_prep_p.name, ""),
                                    "fit_strategy_used": done_sm.get("fit_strategy_used", ""),
                                    "size": int(done_prep_p.stat().st_size),
                                }
                                save_resume_manifest_atomic(tmp_dir, resume_manifest)
                        prep_done_count += 1
                        print(
                            prep_progress_tracker.format_phase1_prep(
                                prep_done_count,
                                prep_total_count,
                                "Faz 1/3 — Video & Animasyon Hazırlık",
                            ),
                            flush=True,
                        )
                        print(
                            f"  [Hazir] Sahne {done_sm['scene_num']:03d}: {done_sm['label']} "
                            f"({done_sm['media_type']} | {done_sm['fit_strategy_used']} | {done_sm['l_frames']} kare)",
                            flush=True,
                        )

        # 2.55) Yumusak Intro ve SonSahne->Outro gecisleri icin marka mezzanine kliplerini hazirla
        prep_intro_path: Path | None = None
        needs_intro_mezzanine = bool(
            intro_video_path is not None
            and intro_frames > 0
            and (
                (is_after_hook_intro and (intro_in_xf_frames > 0 or intro_out_xf_frames > 0))
                or ((not is_after_hook_intro) and intro_xf_frames > 0)
            )
        )
        if needs_intro_mezzanine and intro_video_path is not None:
            prep_intro_path = tmp_dir / "prep_brand_intro.mp4"
            intro_mezz_frames = intro_frames + (intro_out_xf_frames if is_after_hook_intro else intro_xf_frames)
            print(
                f"\n[MARKA INTRO] {intro_video_path.name} ({actual_intro_sec:.2f}s | "
                f"placement={effective_intro_placement} | "
                f"in_xf={intro_in_xf_frames / float(fps):.2f}s, out_xf={intro_out_xf_frames / float(fps):.2f}s) "
                f"mezzanine hazirlaniyor...",
                flush=True,
            )
            prepare_brand_mezzanine(
                src_video=intro_video_path,
                out_path=prep_intro_path,
                target_frames=intro_mezz_frames,
                ffmpeg_bin=ffmpeg_bin,
                fps=fps,
                threads_per_worker=threads_per_worker,
                label="Kanal Intro",
            )

        prep_outro_path: Path | None = None
        if outro_video_path is not None and outro_frames > 0 and outro_xf_frames > 0:
            prep_outro_path = tmp_dir / "prep_brand_outro.mp4"
            print(
                f"[MARKA OUTRO] {outro_video_path.name} ({actual_outro_sec:.2f}s | "
                f"{outro_xf_frames / float(fps):.2f}s yumusak gecis) mezzanine hazirlaniyor...",
                flush=True,
            )
            prepare_brand_mezzanine(
                src_video=outro_video_path,
                out_path=prep_outro_path,
                target_frames=outro_frames,
                ffmpeg_bin=ffmpeg_bin,
                fps=fps,
                threads_per_worker=threads_per_worker,
                label="Kanal Outro",
            )

        # 2.6) AI Video dogal ortam seslerini (Flow ates/ruzgar/doga) topla (yalnizca ses akisi olan ai_video klipleri)
        valid_ai_audio_events: list[dict] = []
        if enable_ai_video_audio:
            for sm in scene_meta:
                if sm.get("media_type") != "ai_video":
                    continue
                clip_infos = sm.get("effective_clip_infos") or []
                if not clip_infos:
                    continue
                active_dur_remaining = float(sm.get("effective_active_video_dur") or 0.0)
                if active_dur_remaining < 0.25:
                    continue
                global_speed = float(sm.get("effective_video_speed") or 1.0)
                cursor_sec = float(sm.get("orig_start_sec", sm.get("start_sec") or 0.0))
                scene_slot_dur = float(sm.get("orig_timeline_f", sm.get("timeline_f") or 0)) / float(fps)
                scene_events_start_idx = len(valid_ai_audio_events)
                total_played_in_scene = 0.0
                for ci in clip_infos:
                    if active_dur_remaining < 0.25:
                        break
                    cl_path: Path = ci["path"]
                    clip_out_dur = min(active_dur_remaining, float(ci["eff_out_dur"]) / max(0.25, global_speed))
                    if (
                        clip_out_dur >= 0.25
                        and should_extract_ai_video_audio(sm, cl_path, enable_ai_video_audio)
                        and probe_has_audio_stream(ffprobe_bin, cl_path)
                    ):
                        eff_tempo = max(0.25, min(4.0, float(ci["speed"]) * global_speed))
                        raw_trim_dur = min(float(ci["eff_in_dur"]), clip_out_dur * eff_tempo)
                        valid_ai_audio_events.append({
                            "scene_num": sm["scene_num"],
                            "atSec": cursor_sec,
                            "path": cl_path,
                            "trimStartSec": float(ci["trim_start"]),
                            "rawTrimDur": raw_trim_dur,
                            "tempo": eff_tempo,
                            "activeOutDur": clip_out_dur,
                            "holdPadSec": 0.0,
                            "volumeDb": ai_video_audio_db,
                            "label": sm["label"],
                        })
                    cursor_sec += clip_out_dur
                    total_played_in_scene += clip_out_dur
                    active_dur_remaining = max(0.0, active_dur_remaining - clip_out_dur)
                if len(valid_ai_audio_events) > scene_events_start_idx:
                    hold_pad = max(0.0, scene_slot_dur - total_played_in_scene)
                    if hold_pad > 0.05:
                        valid_ai_audio_events[-1]["holdPadSec"] = hold_pad
            if valid_ai_audio_events:
                print(
                    f"[ORTAM SESI] {len(valid_ai_audio_events)} adet AI video klibinde dogal ortam sesi bulundu "
                    f"({ai_video_audio_db:.0f} dB, 0.45s fade-in / 0.55s fade-out).",
                    flush=True,
                )

        # 3) Body & Akilli Gecis (fadeblack / smoothleft / fade / brand fade) dilim islerini olustur
        jobs: list[dict] = []
        hook_segment_files: list[Path] = []
        intro_segment_files: list[Path] = []
        ordered_segment_files: list[Path] = []
        outro_segment_files: list[Path] = []
        seg_counter = 0

        if (not is_after_hook_intro) and prep_intro_path is not None and intro_frames > 0 and intro_xf_frames > 0:
            intro_body_p = tmp_dir / "seg_00000_brand_intro.mp4"
            intro_xf_p = tmp_dir / "seg_00000_brand_intro_xfade.mp4"
            intro_segment_files.extend([intro_body_p, intro_xf_p])
            jobs.append({
                "kind": "body",
                "is_brand": True,
                "scene_num": 0,
                "label": "Kanal Intro",
                "media_type": "stock_video",
                "camera_motion": "zoom_in",
                "fit_strategy": "brand_intro",
                "a_is_video": True,
                "a_img_path": None,
                "a_video_path": prep_intro_path,
                "a_start_f": 0,
                "frames": intro_frames,
                "work_weight": float(intro_frames),
                "t0_sec": 0.0,
                "rel_sub_ass": None,
                "rel_kinetic_ass": None,
                "rel_chap_ass": None,
                "out_path": intro_body_p,
            })
            sm0 = scene_meta[0]
            xf0_t0 = actual_intro_sec
            xf0_t1 = actual_intro_sec + (intro_xf_frames / float(fps))
            jobs.append({
                "kind": "dissolve",
                "is_brand": True,
                "transition": "fade",
                "scene_num": 0,
                "label": "Intro->1 (fade)",
                "a_is_video": True,
                "a_img_path": None,
                "a_video_path": prep_intro_path,
                "a_start_f": intro_frames,
                "b_is_video": sm0["is_video"],
                "b_img_path": sm0["img_path"],
                "b_video_path": sm0["prepared_video_path"],
                "b_start_f": 0,
                "b_total_frames": sm0["l_frames"],
                "b_camera_motion": sm0["camera_motion"],
                "b_pose0": lerp_camera_pose(sm0["pose_start"], sm0["pose_end"], sm0["l_frames"], 0),
                "b_pose1": lerp_camera_pose(sm0["pose_start"], sm0["pose_end"], sm0["l_frames"], intro_xf_frames - 1),
                "b_atmo_fx_path": sm0.get("atmosphere_fx_path"),
                "b_atmo_fx_opacity": sm0.get("atmosphere_fx_opacity", 0.0),
                "b_atmo_fx_layers": list(sm0.get("atmosphere_fx_layers") or []),
                "b_mood_filter": sm0.get("mood_grade_filter", ""),
                "frames": intro_xf_frames,
                "work_weight": float(intro_xf_frames) * 1.85,
                "t0_sec": xf0_t0,
                "rel_sub_ass": rel_sub_ass if (rel_sub_ass and has_overlap(sub_intervals, xf0_t0, xf0_t1)) else None,
                "rel_kinetic_ass": rel_kinetic_ass if (rel_kinetic_ass and has_overlap(kinetic_intervals, xf0_t0, xf0_t1)) else None,
                "rel_chap_ass": rel_chap_ass if (rel_chap_ass and has_overlap(chap_intervals, xf0_t0, xf0_t1)) else None,
                "out_path": intro_xf_p,
            })

        for i in range(total_scenes):
            sm = scene_meta[i]
            is_pre_hook_scene = is_after_hook_intro and (i <= hook_scene_index)
            scene_intro_offset = 0.0 if is_pre_hook_scene else actual_intro_sec
            target_seg_list = hook_segment_files if is_pre_hook_scene else ordered_segment_files

            body_f = sm["timeline_f"] - sm["head_f"]
            if body_f > 0:
                t0_f = boundary_frames[i] + sm["head_f"]
                t0_sec = scene_intro_offset + (t0_f / float(fps))
                t1_sec = scene_intro_offset + ((t0_f + body_f) / float(fps))
                out_p = tmp_dir / f"seg_{seg_counter:05d}_body.mp4"
                seg_counter += 1
                target_seg_list.append(out_p)
                jobs.append({
                    "kind": "body",
                    "scene_num": i + 1,
                    "label": sm["label"],
                    "media_type": sm["media_type"],
                    "camera_motion": sm["camera_motion"],
                    "fit_strategy": sm["fit_strategy_used"],
                    "a_is_video": sm["is_video"],
                    "a_img_path": sm["img_path"],
                    "a_video_path": sm["prepared_video_path"],
                    "a_start_f": sm["head_f"],
                    "a_total_frames": sm["l_frames"],
                    "a_camera_motion": sm["camera_motion"],
                    "a_pose0": lerp_camera_pose(sm["pose_start"], sm["pose_end"], sm["l_frames"], sm["head_f"]),
                    "a_pose1": lerp_camera_pose(sm["pose_start"], sm["pose_end"], sm["l_frames"], sm["timeline_f"] - 1),
                    "a_atmo_fx_path": sm.get("atmosphere_fx_path"),
                    "a_atmo_fx_opacity": sm.get("atmosphere_fx_opacity", 0.0),
                    "a_atmo_fx_layers": list(sm.get("atmosphere_fx_layers") or []),
                    "a_mood_filter": sm.get("mood_grade_filter", ""),
                    "frames": body_f,
                    "work_weight": float(body_f),
                    "t0_sec": t0_sec,
                    "rel_sub_ass": rel_sub_ass if (rel_sub_ass and has_overlap(sub_intervals, t0_sec, t1_sec)) else None,
                    "rel_kinetic_ass": rel_kinetic_ass if (rel_kinetic_ass and has_overlap(kinetic_intervals, t0_sec, t1_sec)) else None,
                    "rel_chap_ass": rel_chap_ass if (rel_chap_ass and has_overlap(chap_intervals, t0_sec, t1_sec)) else None,
                    "out_path": out_p,
                })

            if is_after_hook_intro and i == hook_scene_index:
                # Insert brand_intro smoothly between hook_scene_index and hook_scene_index + 1 (0.0000s drift)
                if prep_intro_path is not None:
                    if intro_in_xf_frames > 0:
                        intro_in_xf_p = tmp_dir / "seg_brand_intro_in_xfade.mp4"
                        intro_segment_files.append(intro_in_xf_p)
                        jobs.append({
                            "kind": "dissolve",
                            "is_brand": True,
                            "transition": "fade",
                            "scene_num": i + 1,
                            "label": f"{i + 1}->Intro (fade)",
                            "a_is_video": sm["is_video"],
                            "a_img_path": sm["img_path"],
                            "a_video_path": sm["prepared_video_path"],
                            "a_start_f": sm["timeline_f"],
                            "a_total_frames": sm["l_frames"],
                            "a_camera_motion": sm["camera_motion"],
                            "a_pose0": lerp_camera_pose(sm["pose_start"], sm["pose_end"], sm["l_frames"], sm["timeline_f"]),
                            "a_pose1": lerp_camera_pose(sm["pose_start"], sm["pose_end"], sm["l_frames"], sm["l_frames"] - 1),
                            "a_atmo_fx_path": sm.get("atmosphere_fx_path"),
                            "a_atmo_fx_opacity": sm.get("atmosphere_fx_opacity", 0.0),
                            "a_atmo_fx_layers": list(sm.get("atmosphere_fx_layers") or []),
                            "a_mood_filter": sm.get("mood_grade_filter", ""),
                            "b_is_video": True,
                            "b_img_path": None,
                            "b_video_path": prep_intro_path,
                            "b_start_f": 0,
                            "frames": intro_in_xf_frames,
                            "work_weight": float(intro_in_xf_frames) * 1.85,
                            "t0_sec": hook_end_sec,
                            "rel_sub_ass": None,
                            "rel_kinetic_ass": None,
                            "rel_chap_ass": None,
                            "out_path": intro_in_xf_p,
                        })

                    intro_body_f = intro_frames - intro_in_xf_frames
                    if intro_body_f > 0:
                        intro_body_p = tmp_dir / "seg_brand_intro_body.mp4"
                        intro_segment_files.append(intro_body_p)
                        jobs.append({
                            "kind": "body",
                            "is_brand": True,
                            "scene_num": 0,
                            "label": "Kanal Intro (Kanca Sonrasi)",
                            "media_type": "stock_video",
                            "camera_motion": "zoom_in",
                            "fit_strategy": "brand_intro",
                            "a_is_video": True,
                            "a_img_path": None,
                            "a_video_path": prep_intro_path,
                            "a_start_f": intro_in_xf_frames,
                            "frames": intro_body_f,
                            "work_weight": float(intro_body_f),
                            "t0_sec": hook_end_sec + (intro_in_xf_frames / float(fps)),
                            "rel_sub_ass": None,
                            "rel_kinetic_ass": None,
                            "rel_chap_ass": None,
                            "out_path": intro_body_p,
                        })

                    if intro_out_xf_frames > 0 and (i + 1) < total_scenes:
                        sm_post = scene_meta[i + 1]
                        intro_out_xf_p = tmp_dir / "seg_brand_intro_out_xfade.mp4"
                        intro_segment_files.append(intro_out_xf_p)
                        xf_post_t0 = hook_end_sec + actual_intro_sec
                        xf_post_t1 = xf_post_t0 + (intro_out_xf_frames / float(fps))
                        jobs.append({
                            "kind": "dissolve",
                            "is_brand": True,
                            "transition": "fade",
                            "scene_num": i + 2,
                            "label": f"Intro->{i + 2} (fade)",
                            "a_is_video": True,
                            "a_img_path": None,
                            "a_video_path": prep_intro_path,
                            "a_start_f": intro_frames,
                            "b_is_video": sm_post["is_video"],
                            "b_img_path": sm_post["img_path"],
                            "b_video_path": sm_post["prepared_video_path"],
                            "b_start_f": 0,
                            "b_total_frames": sm_post["l_frames"],
                            "b_camera_motion": sm_post["camera_motion"],
                            "b_pose0": lerp_camera_pose(sm_post["pose_start"], sm_post["pose_end"], sm_post["l_frames"], 0),
                            "b_pose1": lerp_camera_pose(sm_post["pose_start"], sm_post["pose_end"], sm_post["l_frames"], intro_out_xf_frames - 1),
                            "b_atmo_fx_path": sm_post.get("atmosphere_fx_path"),
                            "b_atmo_fx_opacity": sm_post.get("atmosphere_fx_opacity", 0.0),
                            "b_atmo_fx_layers": list(sm_post.get("atmosphere_fx_layers") or []),
                            "b_mood_filter": sm_post.get("mood_grade_filter", ""),
                            "frames": intro_out_xf_frames,
                            "work_weight": float(intro_out_xf_frames) * 1.85,
                            "t0_sec": xf_post_t0,
                            "rel_sub_ass": rel_sub_ass if (rel_sub_ass and has_overlap(sub_intervals, xf_post_t0, xf_post_t1)) else None,
                            "rel_kinetic_ass": rel_kinetic_ass if (rel_kinetic_ass and has_overlap(kinetic_intervals, xf_post_t0, xf_post_t1)) else None,
                            "rel_chap_ass": rel_chap_ass if (rel_chap_ass and has_overlap(chap_intervals, xf_post_t0, xf_post_t1)) else None,
                            "out_path": intro_out_xf_p,
                        })
                continue

            if i < total_scenes - 1 and planned_transitions[i]["frames"] > 0:
                tr_info = planned_transitions[i]
                tf = tr_info["frames"]
                t_type = tr_info["transition"]
                sm_next = scene_meta[i + 1]
                t0_f = boundary_frames[i + 1]
                t0_sec = scene_intro_offset + (t0_f / float(fps))
                t1_sec = scene_intro_offset + ((t0_f + tf) / float(fps))
                out_p = tmp_dir / f"seg_{seg_counter:05d}_xfade.mp4"
                seg_counter += 1
                target_seg_list.append(out_p)
                jobs.append({
                    "kind": "dissolve",
                    "transition": t_type,
                    "scene_num": i + 1,
                    "label": f"{i + 1}->{i + 2} ({t_type})",
                    "a_is_video": sm["is_video"],
                    "a_img_path": sm["img_path"],
                    "a_video_path": sm["prepared_video_path"],
                    "a_start_f": sm["timeline_f"],
                    "a_total_frames": sm["l_frames"],
                    "a_camera_motion": sm["camera_motion"],
                    "a_pose0": lerp_camera_pose(sm["pose_start"], sm["pose_end"], sm["l_frames"], sm["timeline_f"]),
                    "a_pose1": lerp_camera_pose(sm["pose_start"], sm["pose_end"], sm["l_frames"], sm["l_frames"] - 1),
                    "a_atmo_fx_path": sm.get("atmosphere_fx_path"),
                    "a_atmo_fx_opacity": sm.get("atmosphere_fx_opacity", 0.0),
                    "a_atmo_fx_layers": list(sm.get("atmosphere_fx_layers") or []),
                    "a_mood_filter": sm.get("mood_grade_filter", ""),
                    "b_is_video": sm_next["is_video"],
                    "b_img_path": sm_next["img_path"],
                    "b_video_path": sm_next["prepared_video_path"],
                    "b_start_f": 0,
                    "b_total_frames": sm_next["l_frames"],
                    "b_camera_motion": sm_next["camera_motion"],
                    "b_pose0": lerp_camera_pose(sm_next["pose_start"], sm_next["pose_end"], sm_next["l_frames"], 0),
                    "b_pose1": lerp_camera_pose(sm_next["pose_start"], sm_next["pose_end"], sm_next["l_frames"], tf - 1),
                    "b_atmo_fx_path": sm_next.get("atmosphere_fx_path"),
                    "b_atmo_fx_opacity": sm_next.get("atmosphere_fx_opacity", 0.0),
                    "b_atmo_fx_layers": list(sm_next.get("atmosphere_fx_layers") or []),
                    "b_mood_filter": sm_next.get("mood_grade_filter", ""),
                    "frames": tf,
                    "work_weight": float(tf) * 1.85,
                    "t0_sec": t0_sec,
                    "rel_sub_ass": rel_sub_ass if (rel_sub_ass and has_overlap(sub_intervals, t0_sec, t1_sec)) else None,
                    "rel_kinetic_ass": rel_kinetic_ass if (rel_kinetic_ass and has_overlap(kinetic_intervals, t0_sec, t1_sec)) else None,
                    "rel_chap_ass": rel_chap_ass if (rel_chap_ass and has_overlap(chap_intervals, t0_sec, t1_sec)) else None,
                    "out_path": out_p,
                })

        total_video_frames = boundary_frames[-1]
        total_video_sec = total_video_frames / float(fps)
        doc_end_global_sec = actual_intro_sec + total_video_sec

        if prep_outro_path is not None and outro_frames > 0 and outro_xf_frames > 0:
            last_sm = scene_meta[-1]
            outro_xf_p = tmp_dir / "seg_99998_brand_outro_xfade.mp4"
            outro_body_p = tmp_dir / "seg_99999_brand_outro.mp4"
            outro_body_f = outro_frames - outro_xf_frames
            outro_segment_files.append(outro_xf_p)
            jobs.append({
                "kind": "dissolve",
                "is_brand": True,
                "transition": "fade",
                "scene_num": total_scenes,
                "label": f"{total_scenes}->Outro (fade)",
                "a_is_video": last_sm["is_video"],
                "a_img_path": last_sm["img_path"],
                "a_video_path": last_sm["prepared_video_path"],
                "a_start_f": last_sm["timeline_f"],
                "a_total_frames": last_sm["l_frames"],
                "a_camera_motion": last_sm["camera_motion"],
                "a_pose0": lerp_camera_pose(last_sm["pose_start"], last_sm["pose_end"], last_sm["l_frames"], last_sm["timeline_f"]),
                "a_pose1": lerp_camera_pose(last_sm["pose_start"], last_sm["pose_end"], last_sm["l_frames"], last_sm["l_frames"] - 1),
                "a_atmo_fx_path": last_sm.get("atmosphere_fx_path"),
                "a_atmo_fx_opacity": last_sm.get("atmosphere_fx_opacity", 0.0),
                "a_atmo_fx_layers": list(last_sm.get("atmosphere_fx_layers") or []),
                "a_mood_filter": last_sm.get("mood_grade_filter", ""),
                "b_is_video": True,
                "b_img_path": None,
                "b_video_path": prep_outro_path,
                "b_start_f": 0,
                "frames": outro_xf_frames,
                "work_weight": float(outro_xf_frames) * 1.85,
                "t0_sec": doc_end_global_sec,
                "rel_sub_ass": None,
                "rel_kinetic_ass": None,
                "rel_chap_ass": None,
                "out_path": outro_xf_p,
            })
            if outro_body_f > 0:
                outro_segment_files.append(outro_body_p)
                jobs.append({
                    "kind": "body",
                    "is_brand": True,
                    "scene_num": total_scenes + 1,
                    "label": "Kanal Outro",
                    "media_type": "stock_video",
                    "camera_motion": "zoom_out",
                    "fit_strategy": "brand_outro",
                    "a_is_video": True,
                    "a_img_path": None,
                    "a_video_path": prep_outro_path,
                    "a_start_f": outro_xf_frames,
                    "frames": outro_body_f,
                    "work_weight": float(outro_body_f),
                    "t0_sec": doc_end_global_sec + (outro_xf_frames / float(fps)),
                    "rel_sub_ass": None,
                    "rel_kinetic_ass": None,
                    "rel_chap_ass": None,
                    "out_path": outro_body_p,
                })

        total_work_weight = sum(j["work_weight"] for j in jobs)
        total_bodies = sum(1 for j in jobs if j["kind"] == "body" and not j.get("is_brand"))

        progress_tracker = ThreePhaseProgressTracker(
            total_scenes=max(1, total_bodies),
            total_video_sec=total_video_sec,
            ema_window=8,
            prep_end_pct=prep_pct_end,
        )
        progress_lock = threading.Lock()
        done_weight = 0.0
        done_frames = 0
        done_bodies = 0
        last_body_ts = time.time()
        last_done_elapsed = 0.0
        stop_heartbeat = threading.Event()

        print(progress_tracker.format_phase1(0, "Faz 1/3 — Sahne Render Başlıyor"), flush=True)

        def format_eta_snapshot() -> tuple[float, float, float | None, str]:
            elapsed = max(0.001, time.time() - started_at)
            pct = progress_tracker.compute_phase1_pct(done_bodies, max(1, total_bodies))
            if progress_tracker.ema_sec_per_scene is None or done_bodies <= 0:
                return (pct, elapsed, None, "--:--")
            remaining_scenes = max(0, total_bodies - done_bodies)
            eta_sec = max(
                1.0,
                remaining_scenes * progress_tracker.ema_sec_per_scene
                + progress_tracker.phase2_buffer_sec
                + progress_tracker.phase3_buffer_sec,
            )
            finish_clock = (datetime.now() + timedelta(seconds=eta_sec)).strftime("%H:%M")
            return (pct, elapsed, eta_sec, finish_clock)

        def heartbeat_loop() -> None:
            interval_sec = eta_interval_min * 60.0
            first_wait = min(60.0, interval_sec)
            if stop_heartbeat.wait(first_wait):
                return
            while not stop_heartbeat.is_set():
                with progress_lock:
                    pct, elapsed, eta_sec, finish_clock = format_eta_snapshot()
                    cur_bodies = done_bodies
                    cur_vid_sec = done_frames / float(fps)
                    now_clock = datetime.now().strftime("%H:%M")
                    eta_line = (
                        f"~{fmt_time(eta_sec)} (Tahmini bitis: {finish_clock})"
                        if eta_sec is not None
                        else "Hesaplaniyor (ilk sahneler isleniyor)..."
                    )
                    print(
                        progress_tracker.format_phase1(cur_bodies, "Faz 1/3 — Sahne Render"),
                        flush=True,
                    )
                    print(
                        f"\n{'=' * 72}\n"
                        f"[DURUM OZETI - {now_clock}]\n"
                        f"  Ilerleme          : %{pct:5.1f} ({cur_bodies}/{total_bodies} sahne | "
                        f"{fmt_time(cur_vid_sec)} / {fmt_time(total_video_sec)} video)\n"
                        f"  Gecen Sure        : {fmt_time(elapsed)}\n"
                        f"  TOPLAM KALAN SURE : {eta_line}\n"
                        f"{'=' * 72}",
                        flush=True,
                    )
                if stop_heartbeat.wait(interval_sec):
                    break

        resume_manifest["total_body_scenes"] = total_bodies
        resume_manifest["total_segments"] = len(jobs)
        if resume_mode:
            reused_jobs, pending_jobs, job_fingerprints = select_resumable_jobs(
                jobs,
                resume_manifest,
                fps=fps,
                enc_args=enc_args,
                base_dir=base_dir,
            )
        else:
            reused_jobs = []
            pending_jobs = list(jobs)
            job_fingerprints = {
                Path(j["out_path"]).name: compute_segment_job_fingerprint(
                    j, fps=fps, enc_args=enc_args, base_dir=base_dir
                )
                for j in jobs
            }
            save_resume_manifest_atomic(tmp_dir, resume_manifest)

        if reused_jobs:
            reused_bodies = sum(1 for j in reused_jobs if j["kind"] == "body" and not j.get("is_brand"))
            remaining_bodies = max(0, total_bodies - reused_bodies)
            done_bodies = reused_bodies
            done_weight = sum(j["work_weight"] for j in reused_jobs)
            done_frames = sum(j["frames"] for j in reused_jobs if not j.get("is_brand"))
            progress_tracker.last_done = done_bodies
            print(
                f"[RESUME] {reused_bodies}/{total_bodies} sahne checkpoint'ten geri yüklendi, "
                f"kalan {remaining_bodies} sahne işleniyor... "
                f"({len(reused_jobs)}/{len(jobs)} dilim önbellekten)",
                flush=True,
            )
            print(
                progress_tracker.format_phase1(done_bodies, "Faz 1/3 — Checkpoint'ten Devam Ediliyor"),
                flush=True,
            )

        heartbeat_thread: threading.Thread | None = None
        if eta_interval_min > 0 and pending_jobs:
            heartbeat_thread = threading.Thread(target=heartbeat_loop, daemon=True)
            heartbeat_thread.start()

        print(
            f"\nTek gecisli paralel render basliyor ({len(pending_jobs)}/{len(jobs)} dilim islenecek, {workers} isci)...",
            flush=True,
        )

        try:
            if pending_jobs:
                with ThreadPoolExecutor(max_workers=workers) as pool:
                    future_to_job = {
                        pool.submit(
                            render_segment_job,
                            job,
                            ffmpeg_bin,
                            base_dir,
                            fps,
                            enc_args,
                            threads_per_worker,
                        ): job
                        for job in pending_jobs
                    }
                    for fut in as_completed(future_to_job):
                        finished = fut.result()
                        out_name = Path(finished["out_path"]).name
                        record_completed_segment_in_manifest(
                            tmp_dir,
                            resume_manifest,
                            finished,
                            job_fingerprints.get(out_name, ""),
                            lock=manifest_lock,
                        )
                        with progress_lock:
                            now_ts = time.time()
                            done_weight += finished["work_weight"]
                            if not finished.get("is_brand"):
                                done_frames += finished["frames"]
                            last_done_elapsed = max(0.001, now_ts - started_at)
                            if finished["kind"] == "body" and not finished.get("is_brand"):
                                done_bodies += 1
                                scene_dt = max(0.05, now_ts - last_body_ts)
                                last_body_ts = now_ts
                                pct, eta_int = progress_tracker.record_scene_completion(scene_dt, done_bodies)
                                elapsed = last_done_elapsed
                                finish_clock = (
                                    (datetime.now() + timedelta(seconds=eta_int)).strftime("%H:%M")
                                    if eta_int is not None
                                    else "--:--"
                                )
                                eta_txt = (
                                    f"TOPLAM KALAN: ~{fmt_time(eta_int)} (Bitis ~{finish_clock})"
                                    if eta_int is not None
                                    else "TOPLAM KALAN: Hesaplaniyor..."
                                )
                                if finished["a_is_video"]:
                                    tag_txt = f"{finished['media_type']}/{finished['fit_strategy'] or 'video'}"
                                else:
                                    tag_txt = CAMERA_MOTION_LABELS.get(
                                        finished["camera_motion"], finished["camera_motion"]
                                    )
                                ov_tags = []
                                if finished["rel_sub_ass"]:
                                    ov_tags.append("Altyazi")
                                if finished.get("rel_kinetic_ass"):
                                    ov_tags.append("Kinetik")
                                if finished["rel_chap_ass"]:
                                    ov_tags.append("Baslik")
                                ov_str = f" [{'+'.join(ov_tags)}]" if ov_tags else ""
                                print(
                                    format_progress_line(
                                        1,
                                        pct,
                                        eta_int,
                                        f"Faz 1/3 — Sahne Render ({done_bodies}/{total_bodies})",
                                    ),
                                    flush=True,
                                )
                                print(
                                    f"[Sahne {done_bodies:03d}/{total_bodies:03d} | %{pct:5.1f}] "
                                    f"{finished['label']} ({tag_txt}{ov_str}) | "
                                    f"Gecen: {fmt_time(elapsed)} | {eta_txt}",
                                    flush=True,
                                )
        finally:
            stop_heartbeat.set()
            if heartbeat_thread is not None:
                heartbeat_thread.join(timeout=2.0)

        print(
            progress_tracker.format_phase2(0.0, "Faz 2/3 — Birleştirme, Geçişler & Bindirmeler"),
            flush=True,
        )

        # 3.5) Marka Intro & Outro kliplerini siralama listesine ekle (mezzanine+fade yoksa dogrudan hazirla)
        final_ordered_segments: list[Path] = []
        if is_after_hook_intro:
            final_ordered_segments.extend(hook_segment_files)
        if intro_segment_files:
            final_ordered_segments.extend(intro_segment_files)
        elif intro_video_path is not None and intro_frames > 0:
            intro_seg_path = tmp_dir / "seg_00000_brand_intro.mp4"
            print(
                f"\n[MARKA INTRO] {intro_video_path.name} ({actual_intro_sec:.2f}s / {intro_frames} kare) hazirlaniyor...",
                flush=True,
            )
            prepare_brand_clip_segment(
                src_video=intro_video_path,
                out_path=intro_seg_path,
                target_frames=intro_frames,
                ffmpeg_bin=ffmpeg_bin,
                fps=fps,
                enc_args=enc_args,
                threads_per_worker=threads_per_worker,
                label="Kanal Intro",
            )
            final_ordered_segments.append(intro_seg_path)

        final_ordered_segments.extend(ordered_segment_files)

        if outro_segment_files:
            final_ordered_segments.extend(outro_segment_files)
        elif outro_video_path is not None and outro_frames > 0:
            outro_seg_path = tmp_dir / "seg_99999_brand_outro.mp4"
            print(
                f"[MARKA OUTRO] {outro_video_path.name} ({actual_outro_sec:.2f}s / {outro_frames} kare) hazirlaniyor...",
                flush=True,
            )
            prepare_brand_clip_segment(
                src_video=outro_video_path,
                out_path=outro_seg_path,
                target_frames=outro_frames,
                ffmpeg_bin=ffmpeg_bin,
                fps=fps,
                enc_args=enc_args,
                threads_per_worker=threads_per_worker,
                label="Kanal Outro",
            )
            final_ordered_segments.append(outro_seg_path)

        final_total_frames = intro_frames + total_video_frames + outro_frames
        final_total_sec = final_total_frames / float(fps)

        # 4) Final birlestirme (100+ sahnede bloklu/chunked -c:v copy) + ses miksaji
        print(
            progress_tracker.format_phase2(0.45, "Faz 2/3 — Video Dilimleri Birleştiriliyor"),
            flush=True,
        )
        concat_list_path = build_chunked_concat_list(
            segments=final_ordered_segments,
            tmp_dir=tmp_dir,
            ffmpeg_bin=ffmpeg_bin,
            chunk_size=CONCAT_CHUNK_SEGMENTS,
            progress_tracker=progress_tracker,
            chunk_timeout_sec=300.0,
        )
        print(
            progress_tracker.format_phase2(1.0, "Faz 2/3 — Birleştirme Tamamlandı"),
            flush=True,
        )

        needs_audio_mix = bool(
            valid_sfx_events
            or all_real_sfx_events
            or ambience_audio_blocks
            or valid_ai_audio_events
            or valid_music_tracks
            or actual_intro_sec > 0.0
            or actual_outro_sec > 0.0
            or chapter_pause_total_sec > 0.0
        )
        use_broadcast_master = bool(
            (audio_path is not None or needs_audio_mix)
            and not (args.raw_audio_copy and not needs_audio_mix)
        )

        if args.output:
            final_output = Path(args.output).resolve()
            final_output.parent.mkdir(parents=True, exist_ok=True)
        elif use_broadcast_master or needs_audio_mix:
            final_output = base_dir / "belgesel_1080p.mp4"
        elif audio_path is not None and audio_path.suffix.lower() in LOSSLESS_AUDIO_EXTS:
            final_output = base_dir / "belgesel_1080p.mov"
        else:
            final_output = base_dir / "belgesel_1080p.mp4"

        broadcast_audio_result: dict | None = None
        if use_broadcast_master:
            mix_desc_parts = ["2-pass -14.0 LUFS Broadcast Master"]
            if actual_intro_sec > 0.0:
                mix_desc_parts.append(f"+{actual_intro_sec:.1f}s Intro gecikmesi")
            if chapter_pause_total_sec > 0.0:
                mix_desc_parts.append(
                    f"+{chapter_pause_total_sec:.1f}s Bolum Nefesi ({chapter_pause_count}x{actual_chapter_pause_sec:.1f}s)"
                )
            if actual_outro_sec > 0.0:
                mix_desc_parts.append(f"+{actual_outro_sec:.1f}s Outro")
            if valid_music_tracks:
                mix_desc_parts.append(
                    f"{len(valid_music_tracks)} fon muzigi (oto-LUFS + nefes alan sidechain + vokal EQ)"
                )
            if valid_ai_audio_events:
                mix_desc_parts.append(f"{len(valid_ai_audio_events)} AI ortam sesi")
            if valid_real_sfx_events:
                mix_desc_parts.append(f"{len(valid_real_sfx_events)} gercek SFX ({real_sfx_master_db:.0f} dB)")
            if transition_audio_bridges:
                mix_desc_parts.append(f"{len(transition_audio_bridges)} gecis ses koprusu")
            if cta_sfx_events:
                mix_desc_parts.append(f"{len(cta_sfx_events)} CTA lokal SFX")
            if micro_sfx_events:
                mix_desc_parts.append(f"{len(micro_sfx_events)} Micro-SFX gecis ({micro_sfx.MICRO_SFX_DEFAULT_DB:.0f} dB)")
            if event_sfx_events:
                mix_desc_parts.append(f"{len(event_sfx_events)} Olay SFX ({micro_sfx.EVENT_SFX_DEFAULT_DB:.0f} dB)")
            if ambience_audio_blocks:
                mix_desc_parts.append(f"{len(ambience_audio_blocks)} lokal ortam sesi blogu")
            if valid_sfx_events:
                mix_desc_parts.append(f"{len(valid_sfx_events)} sentetik SFX")
            chapter_swell_times = [
                round(
                    timeline_mapper.map_chapter_card(
                        float(tr.get("orig_start_sec", tr["start_sec"]))
                    )[0],
                    4,
                )
                for tr in planned_transitions
                if tr.get("reason") == "chapter_start"
            ]
            if chapter_pause_windows and valid_music_tracks:
                mix_desc_parts.append(
                    f"{len(chapter_pause_windows)} bolum nefes muzik yukselisi (+{BGM_CHAPTER_PAUSE_SWELL_DB:.1f} dB)"
                )
            elif chapter_swell_times and valid_music_tracks:
                mix_desc_parts.append(f"{len(chapter_swell_times)} bolum basi muzik dalgasi (+{BGM_CHAPTER_SWELL_DB:.1f} dB)")
            video_mode_label = (
                f"{len(resolved_cta_overlays)} YouTube RGBA CTA katmani ile 0.000s senkron kompozitleniyor"
                if resolved_cta_overlays
                else "kayipsiz (-c:v copy) birlestiriliyor"
            )
            print(
                progress_tracker.format_phase3(
                    0.05,
                    "Faz 3/3 — Broadcast Ses Master (-14 LUFS 2-Pass + Ambience + SFX)",
                ),
                flush=True,
            )
            print(
                f"\nTum dilimler {video_mode_label} ve {' + '.join(mix_desc_parts)} "
                f"uygulaniyor (48kHz Stereo 320k AAC)...",
                flush=True,
            )
            broadcast_audio_result = run_broadcast_audio_pipeline(
                ffmpeg_bin=ffmpeg_bin,
                tmp_dir=tmp_dir,
                audio_path=audio_path,
                sfx_events=valid_sfx_events,
                ai_audio_events=valid_ai_audio_events,
                real_sfx_events=all_real_sfx_events,
                total_video_sec=final_total_sec,
                intro_offset_sec=actual_intro_sec,
                doc_end_sec=doc_end_global_sec,
                outro_sec=actual_outro_sec,
                music_tracks=valid_music_tracks,
                music_duck_db=music_duck_db,
                music_volume_offset_db=music_volume_offset_db,
                music_intro_full_db=music_intro_full_db,
                music_fade_down_sec=music_fade_down_sec,
                music_fade_up_sec=music_fade_up_sec,
                music_outro_fade_out_sec=music_outro_fade_out_sec,
                chapter_swell_times=chapter_swell_times,
                emit_logs=True,
                intro_placement=effective_intro_placement,
                hook_end_sec=hook_end_sec,
                intro_stinger_path=intro_stinger_path,
                timeline_mapper=timeline_mapper,
                chapter_pause_windows=chapter_pause_windows,
                ambience_blocks=ambience_audio_blocks,
            )
            if resolved_cta_overlays:
                mux_cmd = build_cta_overlay_composite_command(
                    ffmpeg_bin=ffmpeg_bin,
                    base_video_path=concat_list_path,
                    cta_overlays=resolved_cta_overlays,
                    final_output=final_output,
                    enc_args=enc_args,
                    fps=fps,
                    is_concat_list=True,
                    audio_path=broadcast_audio_result["mastered_wav"],
                    audio_copy=False,
                    expected_frames=final_total_frames,
                    threads=max(2, cpu_cores),
                )
            else:
                mux_cmd = build_final_video_audio_mux_command(
                    ffmpeg_bin=ffmpeg_bin,
                    concat_list_path=concat_list_path,
                    mastered_audio_path=broadcast_audio_result["mastered_wav"],
                    final_output=final_output,
                    is_concat_list=True,
                )
        elif audio_path is None:
            if resolved_cta_overlays:
                print(
                    f"\nTum dilimler {len(resolved_cta_overlays)} YouTube RGBA CTA katmani ile kompozitleniyor...",
                    flush=True,
                )
                mux_cmd = build_cta_overlay_composite_command(
                    ffmpeg_bin=ffmpeg_bin,
                    base_video_path=concat_list_path,
                    cta_overlays=resolved_cta_overlays,
                    final_output=final_output,
                    enc_args=enc_args,
                    fps=fps,
                    is_concat_list=True,
                    audio_path=None,
                    expected_frames=final_total_frames,
                    threads=max(2, cpu_cores),
                )
            else:
                print("\nTum dilimler kayipsiz (-c:v copy) birlestiriliyor...", flush=True)
                mux_cmd = [
                    ffmpeg_bin,
                    "-y",
                    "-hide_banner",
                    "-loglevel", "error",
                    "-f", "concat",
                    "-safe", "0",
                    "-i", str(concat_list_path),
                    "-c:v", "copy",
                    "-an",
                    "-movflags", "+faststart",
                    str(final_output),
                ]
        elif final_output.suffix.lower() == ".mov" and audio_path.suffix.lower() in LOSSLESS_AUDIO_EXTS:
            if resolved_cta_overlays:
                print(
                    f"\nTum dilimler {len(resolved_cta_overlays)} YouTube RGBA CTA katmani ile kompozitlenip "
                    "orijinal PCM ses (-c:a copy) ile Filmora uyumlu MOV olarak kaydediliyor...",
                    flush=True,
                )
                mux_cmd = build_cta_overlay_composite_command(
                    ffmpeg_bin=ffmpeg_bin,
                    base_video_path=concat_list_path,
                    cta_overlays=resolved_cta_overlays,
                    final_output=final_output,
                    enc_args=enc_args,
                    fps=fps,
                    is_concat_list=True,
                    audio_path=audio_path,
                    audio_copy=True,
                    expected_frames=final_total_frames,
                    threads=max(2, cpu_cores),
                )
            else:
                print(
                    "\nTum dilimler kayipsiz (-c:v copy) ve orijinal PCM ses dokunulmadan (-c:a copy) "
                    "Filmora uyumlu MOV olarak kaydediliyor...",
                    flush=True,
                )
                mux_cmd = [
                    ffmpeg_bin,
                    "-y",
                    "-hide_banner",
                    "-loglevel", "error",
                    "-f", "concat",
                    "-safe", "0",
                    "-i", str(concat_list_path),
                    "-i", str(audio_path),
                    "-map", "0:v:0",
                    "-map", "1:a:0",
                    "-c:v", "copy",
                    "-c:a", "copy",
                    str(final_output),
                ]
        else:
            if resolved_cta_overlays:
                print(
                    f"\nTum dilimler {len(resolved_cta_overlays)} YouTube RGBA CTA katmani ile kompozitlenip "
                    "orijinal ses (-c:a copy) ile MP4 videoya kaydediliyor...",
                    flush=True,
                )
                mux_cmd = build_cta_overlay_composite_command(
                    ffmpeg_bin=ffmpeg_bin,
                    base_video_path=concat_list_path,
                    cta_overlays=resolved_cta_overlays,
                    final_output=final_output,
                    enc_args=enc_args,
                    fps=fps,
                    is_concat_list=True,
                    audio_path=audio_path,
                    audio_copy=True,
                    expected_frames=final_total_frames,
                    threads=max(2, cpu_cores),
                )
            else:
                print(
                    "\nTum dilimler kayipsiz (-c:v copy) ve orijinal ses dokunulmadan (-c:a copy) "
                    "MP4 videoya birlestiriliyor...",
                    flush=True,
                )
                mux_cmd = [
                    ffmpeg_bin,
                    "-y",
                    "-hide_banner",
                    "-loglevel", "error",
                    "-f", "concat",
                    "-safe", "0",
                    "-i", str(concat_list_path),
                    "-i", str(audio_path),
                    "-map", "0:v:0",
                    "-map", "1:a:0",
                    "-c:v", "copy",
                    "-c:a", "copy",
                    "-movflags", "+faststart",
                    str(final_output),
                ]

        print(
            progress_tracker.format_phase3(0.55, "Faz 3/3 — Final Video & Ses Mux Yazılıyor"),
            flush=True,
        )
        try:
            run_cmd(mux_cmd, "Final video ve ses birlestirme")
        except RuntimeError as gpu_comp_err:
            if resolved_cta_overlays and is_gpu:
                print(
                    f"[UYARI] GPU CTA kompoziti basarisiz ({gpu_comp_err}); CPU libx264 ile yeniden deneniyor...",
                    flush=True,
                )
                _, cpu_fallback_args, _ = detect_video_encoder(ffmpeg_bin, force_cpu=True)
                fallback_cmd = build_cta_overlay_composite_command(
                    ffmpeg_bin=ffmpeg_bin,
                    base_video_path=concat_list_path,
                    cta_overlays=resolved_cta_overlays,
                    final_output=final_output,
                    enc_args=cpu_fallback_args,
                    fps=fps,
                    is_concat_list=True,
                    audio_path=(
                        broadcast_audio_result["mastered_wav"]
                        if broadcast_audio_result is not None
                        else audio_path
                    ),
                    audio_copy=(broadcast_audio_result is None and audio_path is not None),
                    expected_frames=final_total_frames,
                    threads=max(2, cpu_cores),
                )
                run_cmd(fallback_cmd, "Final video ve ses birlestirme (CPU libx264 CTA fallback)")
            else:
                raise

        print(
            progress_tracker.format_phase3(0.85, "Faz 3/3 — Çıktı Ses & Yayın Doğrulaması"),
            flush=True,
        )
        # Anlatici sesi beklenen renderlarda volumedetect & final LUFS broadcast raporu ile otomatik dogrula
        if audio_path is not None or valid_music_tracks:
            mean_db, max_db = verify_output_audio_level(ffmpeg_bin, final_output, min_mean_db=-45.0)
            print(
                f"[SES DOGRULAMA] Cikti sesi dogrulandi: mean_volume={mean_db:.1f} dB | "
                f"max_volume={max_db:.1f} dB (> -45.0 dB OK)",
                flush=True,
            )
            if broadcast_audio_result is not None:
                final_mp4_loudness = measure_audio_loudness(ffmpeg_bin, final_output)
                mix_meta = broadcast_audio_result.get("mix_meta") or {}
                final_report_line = format_broadcast_master_report(
                    voice_orig_lufs=mix_meta.get("voice_orig_lufs"),
                    bgm_orig_lufs=mix_meta.get("bgm_orig_lufs"),
                    final_lufs=(
                        final_mp4_loudness.get("input_i")
                        if final_mp4_loudness.get("valid")
                        else (broadcast_audio_result.get("final_metrics") or {}).get("input_i")
                    ),
                    final_tp=(
                        final_mp4_loudness.get("input_tp")
                        if final_mp4_loudness.get("valid")
                        else (broadcast_audio_result.get("final_metrics") or {}).get("input_tp")
                    ),
                )
                print(final_report_line, flush=True)

        # v4.2-A + v4.2-C: Export YouTube-ready chapters.txt synced with intro placement & chapter pause starts
        if raw_chapter_titles:
            yt_chapters_txt = format_youtube_chapters_txt(
                raw_chapter_titles,
                intro_sec=actual_intro_sec,
                intro_placement=effective_intro_placement,
                hook_end_sec=hook_end_orig_sec,
                timeline_mapper=timeline_mapper,
            )
            if yt_chapters_txt.strip():
                yt_chapters_out = final_output.parent / "chapters.txt"
                yt_chapters_out.write_text(yt_chapters_txt, encoding="utf-8")

        verified_done_line = progress_tracker.format_verified_complete(
            final_output,
            "Faz 3/3 — Tamamlandı ve Doğrulandı",
        )
        if verified_done_line:
            render_succeeded = True
            print(verified_done_line, flush=True)

        total_elapsed = time.time() - started_at
        speed_x = final_total_sec / max(0.1, total_elapsed)
        print("\n" + "=" * 72, flush=True)
        print(f"TAMAMLANDI! Cikti dosyasi : {final_output.name}", flush=True)
        print(f"Toplam video suresi       : {fmt_time(final_total_sec)} ({final_total_frames} kare @ {fps}fps CFR)", flush=True)
        print(f"Toplam render suresi      : {fmt_time(total_elapsed)} ({speed_x:.2f}x gercek zamanli)", flush=True)
        print(f"Kullanilan kodlayici      : {enc_label}", flush=True)
        print("=" * 72, flush=True)

    except Exception as exc:
        print(f"\n{exc}", flush=True)
        sys.exit(1)
    finally:
        if render_succeeded and tmp_dir.exists():
            shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
