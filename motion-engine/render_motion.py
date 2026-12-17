#!/usr/bin/env python3
"""
BelgeselStudyosu v3 — Deterministic 1080p 30fps Motion Graphic Render Engine.

Renders offline HTML/SVG/Canvas motion graphic templates (or custom single-file HTML)
at exact 1920x1080 30fps CFR using a virtual clock (`window.setTime(t, duration)`)
driven by headless Chromium (Playwright) piped directly in memory to FFmpeg
via `image2pipe` (mjpeg -> libx264 yuv420p +faststart). Zero screen recording,
zero temp PNG/JPG frames on disk, 100% frame-accurate.

v3 Additions:
  - Offline base64 data URI embedding for `imagePath`, `backgroundImage`,
    `leftImagePath`, `rightImagePath` with safe fallback when missing.
  - Strict pre-frame wait for `document.fonts.ready` + `<img>` load/decode
    (`complete && naturalWidth > 0`).
  - 3 new high-visual interactive templates: `annotated_photo`, `parallax_stage`,
    `split_compare` (in addition to all 5 classic templates).
  - `custom_html` `{{SCENE_IMAGE}}` injection + automatic fallback to
    `parallax_stage` on JS errors or uniform blank/solid-color frames.
  - v4.5.1 Visual Standard (YASAK): Neither `<svg>` nor HTML5 `<canvas>`
    (`ctx.arc`, `ctx.bezierCurveTo`, `ctx.lineTo`, `drawPeopleSilhouettes`) may
    draw primitive/childish 2D human silhouettes, stick figures, cartoon deer/animals,
    trees, or plants; use real/AI `backdrop`/`imagePath`, 2.5D parallax, cinematic
    typography, volumetric light shafts, 35mm film grain, vignette, and editorial data cards.

CLI Modes:
  1) Single mode:
     python render_motion.py --template annotated_photo --data data.json --duration 5.0 --out out.mp4
     python render_motion.py --custom-html custom.html --data data.json --duration 5.0 --out out.mp4

  2) Batch project mode:
     python render_motion.py --timeline ../projects/<slug>/timeline.json [--scene-id <id>] [--force]
"""

from __future__ import annotations

import argparse
import base64
import copy
import ctypes
import errno
import hashlib
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable

# Ensure ASCII/UTF-8 safe console output on Windows (cp1254/cp1252 safe)
if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
if hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass


WIDTH = 1920
HEIGHT = 1080
FPS = 30
JPEG_QUALITY = 88
MIN_VALID_MP4_BYTES = 10_000
MAX_EMBED_IMAGE_BYTES = 35 * 1024 * 1024  # 35 MB guard for huge raw files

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
                "animasyon render devam ediyor.",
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

ENGINE_DIR = Path(__file__).resolve().parent
REPO_ROOT = ENGINE_DIR.parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))
from motion_themes import (  # noqa: E402
    DEFAULT_CULTURAL_MOTIF_ID,
    DEFAULT_MOTION_THEME_ID,
    MOTION_THEMES,
    build_motion_theme_css,
    resolve_cultural_motif,
    resolve_motion_theme,
    retheme_and_sharpen_custom_html,
    suggest_motion_theme_for_project,
)

TEMPLATES_DIR = ENGINE_DIR / "templates"
BUILTIN_TEMPLATES = {
    "highlighter_doc",
    "data_chart",
    "timeline_bar",
    "route_map",
    "empire_map",
    "cinematic_scene",
    "annotated_photo",
    "parallax_stage",
    "split_compare",
    "living_photo",
    "brand_intro",
    "brand_outro",
    "youtube_cta_overlay",
}
CINEMA_ACTORS_JS_PATH = TEMPLATES_DIR / "cinema_actors.js"
CINEMA_V5_DIR = ENGINE_DIR / "cinema_v5"
CINEMA_V5_KIT_CSS_PATH = CINEMA_V5_DIR / "cinema_v5_kit.css"
CINEMA_V5_RUNTIME_JS_PATH = CINEMA_V5_DIR / "cinema_v5_runtime.js"
CINEMA_V5_TEMPLATES_DIR = CINEMA_V5_DIR / "templates"
CINEMA_V5_VERSION = "5.0.0"
CINEMA_V6_VERSION = "6.0.0"
MOTION_ENGINE_RELEASE = "6.1.0"

PROTECTED_BRAND_TEMPLATES = frozenset({
    "brand_intro",
    "brand_intro.html",
    "brand_outro",
    "brand_outro.html",
    "youtube_cta_overlay",
    "youtube_cta_overlay.html",
})

PROTECTED_BRAND_HTML_RES = (
    re.compile(r'data-cinema-v5-skip=["\']1["\']', flags=re.IGNORECASE),
    re.compile(r"<title>[^<]*Brand\s+(?:Intro|Outro)\b", flags=re.IGNORECASE),
    re.compile(r"youtube_cta_overlay", flags=re.IGNORECASE),
    re.compile(r'id=["\']brandLogo["\']', flags=re.IGNORECASE),
    re.compile(r'id=["\']channelLogoImg["\']', flags=re.IGNORECASE),
)

CINEMA_V5_HTML_RES = (
    re.compile(r'class=["\'][^"\']*\bcv5-stage\b', flags=re.IGNORECASE),
    re.compile(r'\bdata-cinema-v5=["\']1["\']', flags=re.IGNORECASE),
    re.compile(r'\bdata-cinema-v6=["\']1["\']', flags=re.IGNORECASE),
    re.compile(r'\bdata-depth=["\'][0-9.]+["\']', flags=re.IGNORECASE),
    re.compile(r"\bdata-rack-focus=", flags=re.IGNORECASE),
    re.compile(r'class=["\'][^"\']*\bcv5-safe-area\b', flags=re.IGNORECASE),
    re.compile(r"cinema_v5_kit\.css", flags=re.IGNORECASE),
    re.compile(r"cinema_v5_runtime\.js", flags=re.IGNORECASE),
    re.compile(r"__CINEMA_V5_TICK"),
    re.compile(r"\bCinemaV6\b"),
)

IMAGE_FIELD_KEYS = (
    "imagePath",
    "logoPath",
    "backgroundImage",
    "leftImagePath",
    "rightImagePath",
)

GENERIC_SCENE_TITLE_RE = re.compile(
    r"^(?:sahne|scene|clip|klip|b[öo]l[üu]m\s*yok|b[öo]l[üu]m|k[ıi]s[ıi]m|kare|g[öo]rsel|slide|shot|part|untitled|ba[şs]l[ıi]ks[ıi]z|tarihsel\s+sahne|belgesel\s+sahnesi|belgesel\s+kapan[ıi][sş][ıi]?(?:\s+ve\s+te[sş]ekk[üu]r)?|kapan[ıi][sş](?:\s+ve\s+te[sş]ekk[üu]r)?|te[sş]ekk[üu]r(?:ler)?|veda(?:\s+sahnesi)?|outro|intro)\s*(?:#|no\.?)?\s*\d*$",
    flags=re.IGNORECASE,
)

GENERIC_ERA_BADGE_RE = re.compile(
    r"^(?:g[üu]n[üu]m[üu]z(?:de)?|bug[üu]n|tarih\s+boyunca|zamans[ıi]z|insanl[ıi]k\s+tarihi|tarihsel\s+belgesel|tarihsel\s+sahne|belgesel\s+kapan[ıi][sş][ıi]?(?:\s+ve\s+te[sş]ekk[üu]r)?|kapan[ıi][sş](?:\s+ve\s+te[sş]ekk[üu]r)?|te[sş]ekk[üu]r(?:ler)?|veda|outro|intro|giri[sş]|sonu[cç]|belirsiz|bilinmiyor|genel|yok|none|unknown|modern\s+day|present\s+day|timeless|sahne\s*\d*|b[öo]l[üu]m\s*\d*)$",
    flags=re.IGNORECASE,
)

FORBID_SKY_BIRDS_RE = re.compile(
    r"(?:^|[^a-zçğıöşü])(?:close[\s-]?up|closeup|yak[ıi]n\s?plan|relief|kabartma|oyma|carving|ta[sş](?:lar|ta|ı|tan)?|stone|pillar|dikilita[sş]|s[üu]tun|statue|heyk(?:el|eli|eller)?|b[üu]st|bust|mosque|cathedral|church|synagogue|cami(?:i|si|de)?|kilise(?:si|de)?|sinagog|havra|mabet|tap[ıi]nak\s+i[cç]i|temple\s+interior|interior|i[cç]\s?mek[aâ]n|ev\s+i[cç]i|indoor|room|oda(?:s[ıi]|da)?|hall|nave|altar|dome|kubbe|kapan[ıi][sş]|te[sş]ekk[üu]r|veda|outro|farewell|abone\s+ol|izledi[gğ]iniz|kafatas[ıi]|skull|portre|portrait|y[üu]z[üu]?|face|artifact|bulgu|tablet|yaz[ıi]t|seramik|m[üu]ze|museum)(?=$|[^a-zçğıöşü])",
    flags=re.IGNORECASE,
)

SKY_BIRD_ACTOR_TYPES = frozenset({
    "vultures",
    "soaring_vultures",
    "raptors",
    "akbaba",
    "akbabalar",
    "bird_flock",
    "birds",
})

IMAGE_EXPECTING_TEMPLATES = frozenset({
    "living_photo",
    "parallax_stage",
    "annotated_photo",
})

RICHNESS_PROBED_TEMPLATES = frozenset({
    "living_photo",
    "parallax_stage",
    "cinematic_scene",
})

IMAGE_FILE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".webp", ".gif"})

SENTENCE_ABBREV_RE = re.compile(
    r"(?:M\.?\s*[ÖO]|M\.?\s*S|Dr|Prof|Hz|yy|vb|vd|vs|bkz|sf|st|No)\.$",
    flags=re.IGNORECASE,
)

TR_DANGLING_END_WORDS = {
    "ve", "veya", "ama", "fakat", "ancak", "lakin", "ile", "için", "icin",
    "gibi", "kadar", "göre", "gore", "karşı", "karsi", "üzere", "uzere",
    "ki", "da", "de", "hem", "ya", "ne", "çünkü", "cunku", "eğer", "eger",
    "oysa", "halbuki", "olan", "olarak", "bu", "şu", "su", "o", "bir",
    "her", "tüm", "tum", "bütün", "butun", "sonra", "önce", "once",
    "daha", "çok", "cok", "en", "bile", "artık", "artik", "hatta",
    "sadece", "yalnızca", "yalnizca", "ise", "diye", "rağmen", "ragmen",
}

TR_CONVERB_END_RE = re.compile(r"[a-zçğıöşü]{3,}(?:[ıiuü]p|[ae]r[ae]k)$", flags=re.IGNORECASE)

FORBIDDEN_CUSTOM_HTML_TEXT_RE = re.compile(
    r"(?:SAHNE\s+ZAMANI|SAHNE\s+AKI[ŞS]I|BELGESEL\s+ANLATIMI|\b\d+(?:[.,]\d+)?\s*(?:s|sn)\s*/\s*\d+(?:[.,]\d+)?\s*(?:s|sn)\b|\b\d{1,2}:\d{2}(?:\.\d+)?\s*/\s*\d{1,2}:\d{2}(?:\.\d+)?\b)",
    flags=re.IGNORECASE,
)

CUSTOM_HTML_RUNTIME_SANITIZER = """<style data-motion-sanitizer="1">
[data-sanitized-forbidden="1"] { display: none !important; visibility: hidden !important; opacity: 0 !important; pointer-events: none !important; }
</style>
<script data-motion-sanitizer="1">
(function () {
  if (window.__MOTION_SANITIZER_INSTALLED__) return;
  window.__MOTION_SANITIZER_INSTALLED__ = true;
  var LABEL_RE = /(?:SAHNE\\s+ZAMANI|SAHNE\\s+AKI[ŞS]I|BELGESEL\\s+ANLATIMI)/i;
  var TIMER_RE = /(?:\\b\\d+(?:[.,]\\d+)?\\s*(?:s|sn)\\s*\\/\\s*\\d+(?:[.,]\\d+)?\\s*(?:s|sn)\\b|\\b\\d{1,2}:\\d{2}(?:\\.\\d+)?\\s*\\/\\s*\\d{1,2}:\\d{2}(?:\\.\\d+)?\\b)/i;
  var SKIP_TAGS = { HTML: 1, BODY: 1, HEAD: 1, MAIN: 1, ARTICLE: 1, SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, TITLE: 1, SVG: 1, CANVAS: 1, IMG: 1 };
  var PROTECTED_ID_CLASS_RE = /(?:^|\\b)(?:stage|app|root|scene|main|viewport|canvas-wrap|scene-container|content-wrap|wrapper)(?:\\b|$)/i;

  function isProtectedContainer(el) {
    if (!el || SKIP_TAGS[el.tagName] || el === document.body || el === document.documentElement) return true;
    var id = String(el.id || '');
    var cls = typeof el.className === 'string' ? el.className : '';
    if (PROTECTED_ID_CLASS_RE.test(id) || PROTECTED_ID_CLASS_RE.test(cls)) return true;
    if (el.querySelector && el.querySelector('canvas, img, main, article, h1')) return true;
    var svgs = el.querySelectorAll ? el.querySelectorAll('svg') : [];
    for (var i = 0; i < svgs.length; i++) {
      var r = svgs[i].getBoundingClientRect ? svgs[i].getBoundingClientRect() : null;
      if (!r || r.width >= 240 || r.height >= 180) return true;
    }
    return false;
  }

  function isSmallHudWidget(el) {
    if (!el || isProtectedContainer(el)) return false;
    var txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    if (!txt || txt.length > 260) return false;
    var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.height > 0) {
      // Strictly protect any large layout container: only small leaf/HUD widgets (height < 220px)
      if (rect.height >= 220 || rect.width >= 1100 || (rect.width * rect.height) >= 1920 * 1080 * 0.16) {
        return false;
      }
    }
    return true;
  }

  function hideNode(el) {
    if (!isSmallHudWidget(el)) return;
    el.setAttribute('data-sanitized-forbidden', '1');
    el.style.setProperty('display', 'none', 'important');
    el.style.setProperty('visibility', 'hidden', 'important');
  }

  function sweepForbiddenDom() {
    if (!document || !document.body) return;
    var nodeList = document.body.querySelectorAll('div, aside, section, footer, header, p, span, small, h2, h3, h4, label');
    // Traverse BOTTOM-UP (deepest leaf widgets first) so an ancestor wrapper is NEVER hidden!
    for (var i = nodeList.length - 1; i >= 0; i--) {
      var el = nodeList[i];
      if (!el || SKIP_TAGS[el.tagName] || el.getAttribute('data-sanitized-forbidden') === '1') continue;
      if (el.querySelector && el.querySelector('[data-sanitized-forbidden="1"]')) continue;
      if (!isSmallHudWidget(el)) continue;
      var txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!LABEL_RE.test(txt) && !TIMER_RE.test(txt)) continue;
      var target = el;
      var parent = el.parentElement;
      if (
        parent &&
        parent !== document.body &&
        parent.children.length <= 3 &&
        isSmallHudWidget(parent)
      ) {
        target = parent;
      }
      hideNode(target);
    }
  }

  function wrapSetTime() {
    if (typeof window.setTime === 'function' && !window.setTime.__motionSanitizedWrapped) {
      var origSetTime = window.setTime;
      var wrapped = function (t, d) {
        var res = origSetTime.apply(this, arguments);
        try { sweepForbiddenDom(); } catch (_) {}
        return res;
      };
      wrapped.__motionSanitizedWrapped = true;
      window.setTime = wrapped;
    }
  }

  wrapSetTime();
  try { sweepForbiddenDom(); } catch (_) {}
  window.addEventListener('DOMContentLoaded', function () { wrapSetTime(); sweepForbiddenDom(); });
  window.addEventListener('load', function () { wrapSetTime(); sweepForbiddenDom(); });
  window.__sweepForbiddenMotionDom = sweepForbiddenDom;
})();
</script>"""


def is_generic_scene_title(text: Any) -> bool:
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if not clean:
        return True
    return bool(GENERIC_SCENE_TITLE_RE.match(clean))


def sanitize_motion_title(text: Any, max_chars: int = 72) -> str:
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if not clean or is_generic_scene_title(clean):
        return ""
    if max_chars > 0 and len(clean) > max_chars:
        cut = clean[:max_chars]
        if len(clean) > max_chars and not re.match(r"[\s.,!?;:\)\]]", clean[max_chars]):
            sp = cut.rfind(" ")
            if sp > 0:
                cut = cut[:sp]
        clean = re.sub(r"[,;:\-–—(\[\s]+$", "", cut).strip()
    return "" if is_generic_scene_title(clean) else clean


def is_broken_sentence_fragment(text: Any) -> bool:
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if not clean:
        return True
    if clean.startswith(("...", "…", ",", ";", ":", "-", "–", "—")):
        return True
    first_alpha = re.search(r"[A-Za-zÇĞİÖŞÜçğıöşü]", clean)
    if first_alpha and first_alpha.group(0).islower():
        return True
    if re.search(r"(?:\.\.\.|…|[,;:\-–—(\[])$", clean):
        return True
    has_terminal_punct = bool(re.search(r"[.!?][\"”'’)\]]*$", clean))
    words = [w for w in re.split(r"\s+", clean) if w]
    if len(words) <= 3 and not has_terminal_punct:
        return True
    last_word = re.sub(r"^[\"“”'’(\[]+|[\"“”'’)\].!?,;:]+$", "", words[-1]).lower()
    if not has_terminal_punct:
        if last_word in TR_DANGLING_END_WORDS:
            return True
        if TR_CONVERB_END_RE.match(last_word):
            return True
    return False


def sanitize_motion_subtitle(text: Any, max_chars: int = 160) -> str:
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if not clean:
        return ""
    limit = max(24, int(max_chars or 160))
    candidate = clean
    if len(clean) > limit:
        window_slice = clean[:limit]
        found_sentence = ""
        for i in range(len(window_slice) - 1, 15, -1):
            ch = window_slice[i]
            if ch not in ".!?":
                continue
            next_orig = clean[i + 1] if i + 1 < len(clean) else ""
            if next_orig and not re.match(r"[\s\"”'’)\]]", next_orig):
                continue
            sub = window_slice[: i + 1].strip()
            if ch == "." and SENTENCE_ABBREV_RE.search(sub):
                continue
            found_sentence = sub
            break
        if not found_sentence:
            return ""
        candidate = found_sentence
    if is_broken_sentence_fragment(candidate):
        return ""
    return candidate


def sanitize_custom_html_document(raw_html: str) -> str:
    """
    Deterministic post-sanitize safety net for custom_html scenes:
    1) Hides static leaf/card containers explicitly labeled SAHNE ZAMANI / SAHNE AKIŞI /
       BELGESEL ANLATIMI or containing debug duration ratios like '10.4s / 15.9s'.
    2) Injects an idempotent runtime DOM guard so dynamic setTime() debug timers/cards
       are also hidden on every frame.
    """
    if not raw_html or not isinstance(raw_html, str):
        return raw_html

    def _hide_forbidden_tag(match: re.Match[str]) -> str:
        open_tag = match.group(1)
        inner = match.group(2)
        close_tag = match.group(3)
        # Never hide major layout/media wrappers
        if re.search(r"<(?:canvas|img|svg|main|article|body|h1)\b", inner, flags=re.IGNORECASE):
            return match.group(0)
        if re.search(
            r"\b(?:id|class)\s*=\s*[\"'][^\"']*\b(?:stage|app|root|scene|main|viewport|wrapper|container|content)\b",
            open_tag,
            flags=re.IGNORECASE,
        ):
            return match.group(0)
        plain_text = re.sub(r"<[^>]+>", " ", inner)
        plain_text = re.sub(r"\s+", " ", plain_text).strip()
        if not plain_text or len(plain_text) > 260:
            return match.group(0)
        if not FORBIDDEN_CUSTOM_HTML_TEXT_RE.search(plain_text):
            return match.group(0)
        if 'data-sanitized-forbidden="1"' in open_tag:
            return match.group(0)
        injected_open = open_tag[:-1] + ' data-sanitized-forbidden="1" style="display:none !important;visibility:hidden !important;">'
        return injected_open + inner + close_tag

    # Hide simple non-nested / shallow containers carrying forbidden labels or timers
    tag_re = re.compile(
        r"(<(?:div|aside|section|footer|header|p|span|small)\b[^>]*>)((?:(?!<(?:div|aside|section|footer|header)\b)[\s\S])*?)(</(?:div|aside|section|footer|header|p|span|small)>)",
        flags=re.IGNORECASE,
    )
    sanitized = tag_re.sub(_hide_forbidden_tag, raw_html)

    if 'data-motion-sanitizer="1"' not in sanitized:
        body_close = re.search(r"</body\s*>", sanitized, flags=re.IGNORECASE)
        if body_close:
            sanitized = (
                sanitized[: body_close.start()]
                + "\n"
                + CUSTOM_HTML_RUNTIME_SANITIZER
                + "\n"
                + sanitized[body_close.start() :]
            )
        else:
            sanitized = sanitized + "\n" + CUSTOM_HTML_RUNTIME_SANITIZER
    return sanitized


def sanitize_motion_payload_text(
    payload: dict[str, Any],
    template_name: str | None = None,
) -> dict[str, Any]:
    """Cleans generic titles and broken subtitle fragments before injecting into templates."""
    tpl = str(template_name or "").strip().lower()
    if tpl.endswith(".html"):
        tpl = tpl[:-5]

    if tpl in ("brand_intro", "brand_outro", "youtube_cta_overlay"):
        # Preserve user-authored channel intro/outro/CTA text verbatim (trim only)
        for text_key in ("title", "subtitle", "outroTitle", "outroSubtitle", "channelName", "farewellText"):
            if text_key in payload and payload[text_key] is not None:
                payload[text_key] = re.sub(r"\s+", " ", str(payload[text_key])).strip()
        return payload

    if "title" in payload:
        payload["title"] = sanitize_motion_title(payload.get("title"), 50 if tpl == "living_photo" else 72)
    if "headline" in payload:
        payload["headline"] = sanitize_motion_title(payload.get("headline"), 72)
    if "sourceLabel" in payload:
        payload["sourceLabel"] = sanitize_motion_title(payload.get("sourceLabel"), 64)

    for sub_key in ("subtitle", "caption", "subtext", "verdict"):
        if sub_key in payload:
            payload[sub_key] = sanitize_motion_subtitle(payload.get(sub_key), 180)

    if tpl == "cinematic_scene":
        # No PowerPoint narration paragraphs or random cut keyword chips on cinematic_scene
        payload["subtext"] = ""
        payload["subtitle"] = ""
        payload["caption"] = ""
        payload["keywords"] = []
        if "headline" in payload:
            payload["headline"] = sanitize_motion_title(payload.get("headline") or payload.get("title"), 54)
        if "title" in payload:
            payload["title"] = sanitize_motion_title(payload.get("title") or payload.get("headline"), 54)

    if tpl in ("living_photo", "parallax_stage"):
        # Preserve scene context before clearing display title so smart actors & bird guards stay accurate
        ctx_blob = " ".join(
            str(payload.get(k) or "").strip()
            for k in (
                "title",
                "headline",
                "era",
                "eraLabel",
                "location",
                "region",
                "visualPrompt",
                "imagePrompt",
                "matchedExcerpt",
                "transcriptSnippet",
                "_sceneContextText",
            )
            if payload.get(k)
        ).strip()
        if ctx_blob and not payload.get("_sceneContextText"):
            payload["_sceneContextText"] = ctx_blob[:420]

        # v4.0-A: Filter generic/outro era labels so top-right badge only shows authentic date/location
        for era_key in ("era", "eraLabel", "year", "location", "region"):
            if era_key in payload and payload[era_key]:
                clean_era = re.sub(r"\s+", " ", str(payload[era_key])).strip()
                tr_low = clean_era.replace("İ", "i").replace("I", "ı").lower()
                if (
                    not clean_era
                    or GENERIC_ERA_BADGE_RE.match(tr_low)
                    or GENERIC_SCENE_TITLE_RE.match(tr_low)
                    or re.search(r"(?:belgesel\s+kapan|kapan[ıi][sş]\s+ve\s+te[sş]ekk[üu]r)", tr_low, flags=re.IGNORECASE)
                ):
                    payload[era_key] = ""
                else:
                    payload[era_key] = clean_era

        # v4.0-A: Remove large title/subtitle overlays by default unless explicitly opted in via showTitleCard=True
        if payload.get("showTitleCard") is not True:
            payload["title"] = ""
            payload["headline"] = ""
            payload["subtitle"] = ""
            payload["caption"] = ""
            payload["subtext"] = ""
        elif tpl == "living_photo":
            raw_title = sanitize_motion_title(payload.get("title") or payload.get("headline"), 50)
            if len(raw_title) > 50 or not raw_title:
                payload["title"] = ""
                payload["headline"] = ""
                payload["badgePosition"] = "hidden"
            else:
                payload["title"] = raw_title
            if not payload.get("showSubtitle"):
                payload["subtitle"] = ""
                payload["caption"] = ""
                payload["subtext"] = ""

        # v4.0-A: Strip cardboard vultures/birds on close-up / relief / stone / architecture / interior / outro scenes
        if isinstance(payload.get("actors"), list):
            forbid_birds = bool(FORBID_SKY_BIRDS_RE.search(ctx_blob))
            filtered_actors = []
            for act in payload["actors"]:
                if not isinstance(act, dict):
                    continue
                act_type = str(act.get("type") or "").strip().lower()
                if act_type in SKY_BIRD_ACTOR_TYPES:
                    if forbid_birds:
                        continue
                    act_copy = dict(act)
                    try:
                        sc = float(act_copy.get("scale", 0.68))
                        act_copy["scale"] = round(min(0.75, max(0.35, sc * 0.72)), 3)
                    except (TypeError, ValueError):
                        act_copy["scale"] = 0.65
                    try:
                        op = float(act_copy.get("opacity", 0.62))
                        act_copy["opacity"] = round(min(0.68, max(0.25, op)), 3)
                    except (TypeError, ValueError):
                        act_copy["opacity"] = 0.62
                    filtered_actors.append(act_copy)
                else:
                    filtered_actors.append(act)
            payload["actors"] = filtered_actors

    if isinstance(payload.get("callouts"), list):
        clean_callouts = []
        for item in payload["callouts"]:
            if not isinstance(item, dict):
                continue
            c = dict(item)
            lbl = sanitize_motion_title(c.get("label") or c.get("title"), 54)
            if not lbl:
                continue
            c["label"] = lbl
            if "detail" in c:
                c["detail"] = sanitize_motion_subtitle(c.get("detail"), 120)
            clean_callouts.append(c)
        payload["callouts"] = clean_callouts

    return payload


def safe_log(prefix: str, msg: str) -> None:
    text = f"[{prefix}] {msg}"
    try:
        print(text, flush=True)
    except UnicodeEncodeError:
        print(text.encode("ascii", errors="replace").decode("ascii"), flush=True)


def sanitize_filename_token(raw: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(raw or "motion")).strip("_").lower()
    return cleaned[:48] or "motion"


def detect_image_mime(file_path: Path, raw_bytes: bytes) -> str:
    if raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw_bytes.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(raw_bytes) >= 12 and raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
        return "image/webp"
    if raw_bytes.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    head = raw_bytes[:256].lstrip()
    if head.startswith((b"<svg", b"<?xml")):
        return "image/svg+xml"
    guessed, _ = mimetypes.guess_type(str(file_path))
    if guessed and guessed.startswith("image/"):
        return guessed
    return "image/jpeg"


def resolve_local_image_path(raw_value: str, search_dirs: list[Path]) -> Path | None:
    val = str(raw_value or "").strip()
    if not val:
        return None

    # Handle file:// URIs gracefully if ever supplied
    if val.lower().startswith("file://"):
        from urllib.parse import unquote, urlparse

        parsed = urlparse(val)
        p_str = unquote(parsed.path)
        if os.name == "nt" and re.match(r"^/[A-Za-z]:", p_str):
            p_str = p_str[1:]
        cand = Path(p_str)
        if cand.is_file():
            return cand.resolve()
        return None

    cand = Path(val)
    if cand.is_absolute():
        return cand.resolve() if cand.is_file() else None

    for base in search_dirs:
        if not base:
            continue
        for attempt in (base / cand, base / "media" / cand):
            try:
                if attempt.is_file():
                    return attempt.resolve()
            except OSError:
                continue
    return None


def encode_image_to_data_uri(raw_value: Any, search_dirs: list[Path], field_name: str) -> str:
    if not isinstance(raw_value, str):
        return ""
    val = raw_value.strip()
    if not val:
        return ""

    # Already embedded as data URI
    if val.startswith("data:image/") and ";base64," in val:
        return val

    # Never fetch remote URLs (100% offline engine)
    if val.lower().startswith(("http://", "https://")):
        safe_log("WARN", f"Skipping non-local remote URL in '{field_name}'; offline engine requires local files.")
        return ""

    resolved = resolve_local_image_path(val, search_dirs)
    if resolved is None:
        safe_log("WARN", f"Optional image '{field_name}' not found ('{val}'); falling back to procedural backdrop.")
        return ""

    try:
        file_size = resolved.stat().st_size
        if file_size <= 0:
            safe_log("WARN", f"Image file '{resolved}' is empty; falling back to procedural backdrop.")
            return ""
        if file_size > MAX_EMBED_IMAGE_BYTES:
            safe_log(
                "WARN",
                f"Image file '{resolved}' exceeds {MAX_EMBED_IMAGE_BYTES // (1024 * 1024)} MB limit; skipping embed.",
            )
            return ""
        raw_bytes = resolved.read_bytes()
        mime = detect_image_mime(resolved, raw_bytes)
        b64 = base64.b64encode(raw_bytes).decode("ascii")
        return f"data:{mime};base64,{b64}"
    except Exception as exc:
        safe_log("WARN", f"Failed to embed image '{resolved}' ({exc}); falling back to procedural backdrop.")
        return ""


def prepare_motion_payload(
    raw_data: dict[str, Any] | None,
    search_dirs: list[Path],
    extra_spec: dict[str, Any] | None = None,
    template_name: str | None = None,
) -> dict[str, Any]:
    """Deep-copies payload, embeds local image paths as base64 data URIs, and sanitizes text fields."""
    payload: dict[str, Any] = copy.deepcopy(raw_data) if isinstance(raw_data, dict) else {}

    # Also inherit optional image fields if placed directly on motionSpec
    if isinstance(extra_spec, dict):
        for k in IMAGE_FIELD_KEYS:
            if not payload.get(k) and extra_spec.get(k):
                payload[k] = extra_spec[k]

    embedded: dict[str, str] = {}
    for key in IMAGE_FIELD_KEYS:
        if key in payload and payload[key]:
            uri = encode_image_to_data_uri(payload[key], search_dirs, key)
            payload[key] = uri
            if uri:
                embedded[key] = uri
        elif key in payload:
            payload[key] = ""

    primary_uri = (
        embedded.get("imagePath")
        or embedded.get("logoPath")
        or embedded.get("backgroundImage")
        or ""
    )
    if primary_uri:
        payload["imageDataUri"] = primary_uri
        if not payload.get("imagePath"):
            payload["imagePath"] = primary_uri
        if not payload.get("backgroundImage"):
            payload["backgroundImage"] = primary_uri
        payload["backgroundImageDataUri"] = embedded.get("backgroundImage") or primary_uri
    else:
        payload.setdefault("imageDataUri", "")
        payload.setdefault("backgroundImageDataUri", "")

    payload["leftImageDataUri"] = embedded.get("leftImagePath", "")
    payload["rightImageDataUri"] = embedded.get("rightImagePath", "")
    return sanitize_motion_payload_text(payload, template_name=template_name)


def launch_browser(playwright_instance: Any) -> Any:
    """Try system Google Chrome first, then fall back to Playwright bundled Chromium."""
    launch_args = [
        "--disable-gpu-sandbox",
        "--autoplay-policy=no-user-gesture-required",
        "--font-render-hinting=none",
        "--force-color-profile=srgb",
    ]
    try:
        browser = playwright_instance.chromium.launch(
            channel="chrome",
            headless=True,
            args=launch_args,
        )
        safe_log("INFO", "Browser launched via system Chrome channel.")
        return browser
    except Exception as chrome_err:
        safe_log(
            "WARN",
            f"System Chrome channel unavailable ({chrome_err.__class__.__name__}), falling back to bundled Chromium.",
        )
        browser = playwright_instance.chromium.launch(
            headless=True,
            args=launch_args,
        )
        safe_log("INFO", "Browser launched via bundled Chromium.")
        return browser


def resolve_template_html(
    template_name: str | None,
    custom_html: str | None,
    base_dir: Path | None = None,
) -> Path:
    if custom_html:
        cand = Path(custom_html)
        if not cand.is_absolute() and base_dir is not None:
            cand = (base_dir / cand).resolve()
        else:
            cand = cand.resolve()
        if not cand.is_file():
            raise FileNotFoundError(f"Custom HTML file not found: {cand}")
        return cand

    if not template_name:
        raise ValueError("Either --template or --custom-html must be specified.")

    clean_name = template_name.strip()
    if clean_name.endswith(".html"):
        clean_name = clean_name[:-5]
    html_path = (TEMPLATES_DIR / f"{clean_name}.html").resolve()
    if not html_path.is_file():
        v5_cand = (CINEMA_V5_TEMPLATES_DIR / f"{clean_name}.html").resolve()
        if v5_cand.is_file():
            return v5_cand
        available = ", ".join(sorted(BUILTIN_TEMPLATES))
        raise FileNotFoundError(
            f"Template '{template_name}' not found at {html_path}. Available: {available}"
        )
    return html_path


def locate_custom_html_source(
    motion_spec: dict[str, Any], base_dirs: list[Path]
) -> tuple[Path | None, str | None]:
    """Find custom_html source: inline HTML first, then htmlPath. Returns (file_path, inline_html)."""
    data = motion_spec.get("data") if isinstance(motion_spec.get("data"), dict) else {}
    for src in (motion_spec, data):
        for key in ("customHtml", "html"):
            val = src.get(key)
            if isinstance(val, str) and val.strip():
                return None, val
    for src in (motion_spec, data):
        for key in ("htmlPath", "customHtmlPath"):
            val = src.get(key)
            if not isinstance(val, str) or not val.strip():
                continue
            cand = Path(val.strip())
            options = [cand] if cand.is_absolute() else [(b / cand) for b in base_dirs] + [cand]
            for opt in options:
                try:
                    if opt.is_file():
                        return opt.resolve(), None
                except OSError:
                    continue
    return None, None


def discover_custom_html_on_disk(
    project_dir: Path, scene: dict[str, Any], order_num: int
) -> Path | None:
    """v4.0-D: Find a scene's real custom_html file on disk by scene id / order number.

    Searches media/motion, motion and custom_html under the project dir so `--force`
    re-renders never silently lose a real infographic to a fallback template.
    """
    import re as _re

    tokens: list[str] = []
    sid = str(scene.get("id") or "").strip()
    if sid:
        tokens.append(_re.sub(r"[^a-zA-Z0-9_-]+", "_", sid).strip("_")[:48])
    tokens.extend([str(order_num), f"scene_{order_num}", f"{order_num:02d}"])
    tokens = [t for t in tokens if t]
    for sub in ("media/motion", "motion", "custom_html"):
        d = project_dir / sub
        try:
            if not d.is_dir():
                continue
            files = sorted(d.glob("*.html"))
        except OSError:
            continue
        for tok in tokens:
            for exact in (f"custom_{tok}.html", f"{tok}.html"):
                cand = d / exact
                if cand.is_file():
                    return cand.resolve()
        for tok in tokens:
            pat = _re.compile(rf"(?<![0-9a-zA-Z]){_re.escape(tok)}(?![0-9a-zA-Z])")
            for f in files:
                if pat.search(f.stem) and "custom" in f.stem.lower():
                    return f.resolve()
    return None


def scene_has_image(motion_spec: dict[str, Any], data: dict[str, Any]) -> bool:
    keys = ("imagePath", "imageUrl", "image", "photo", "photoPath", "src", "backgroundImage",
            "imageDataUri", "backgroundImageDataUri", "sceneImage")
    for src in (data, motion_spec):
        for k in keys:
            v = src.get(k)
            if isinstance(v, str) and v.strip():
                return True
    return False


def wait_for_fonts_and_images(page: Any) -> dict[str, int]:
    """Wait for web/system fonts and all active <img> elements to complete decoding before frame 0."""
    stats = page.evaluate(
        """async () => {
            if (document.fonts && document.fonts.ready) {
                try { await document.fonts.ready; } catch (_) {}
            }
            const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
                const src = img.getAttribute('src');
                return Boolean(src && src.trim() !== '');
            });
            let loaded = 0;
            let failed = 0;
            await Promise.all(imgs.map((img) => new Promise((resolve) => {
                const finalize = () => {
                    if (img.complete && img.naturalWidth > 0) {
                        if (typeof img.decode === 'function') {
                            img.decode().catch(() => {}).finally(() => {
                                loaded += 1;
                                resolve();
                            });
                        } else {
                            loaded += 1;
                            resolve();
                        }
                    } else {
                        failed += 1;
                        resolve();
                    }
                };
                if (img.complete) {
                    finalize();
                    return;
                }
                const timer = setTimeout(() => {
                    failed += 1;
                    resolve();
                }, 8000);
                img.addEventListener('load', () => { clearTimeout(timer); finalize(); }, { once: true });
                img.addEventListener('error', () => { clearTimeout(timer); failed += 1; resolve(); }, { once: true });
            })));
            return { total: imgs.length, loaded, failed };
        }"""
    )
    return stats if isinstance(stats, dict) else {"total": 0, "loaded": 0, "failed": 0}


def analyze_frame_visual_richness(page: Any, jpg_bytes: bytes) -> dict[str, Any]:
    """
    Measures visual richness of a rendered JPEG frame via downsampled 160x90 analysis:
      - maxRange, stdDev: catches solid/uniform blank frames
      - brightRatio: fraction of visible non-black pixels (luma > 48)
      - edgeDensity: fraction of adjacent pixel transitions with |dluma| > 18
      - entropy: 16-bin luma Shannon entropy (0..4 bits)
    Catches both uniform solid screens AND degenerate empty dark canvases (e.g., 5 faint lines, zero content).
    """
    if not jpg_bytes:
        return {
            "isBlank": True,
            "reason": "empty_jpeg",
            "maxRange": 0.0,
            "stdDev": 0.0,
            "brightRatio": 0.0,
            "edgeDensity": 0.0,
            "entropy": 0.0,
        }
    b64 = base64.b64encode(jpg_bytes).decode("ascii")
    result = page.evaluate(
        """async (b64Str) => {
            return await new Promise((resolve) => {
                const img = new Image();
                img.onload = () => {
                    try {
                        const w = 160;
                        const h = 90;
                        const c = document.createElement('canvas');
                        c.width = w;
                        c.height = h;
                        const ctx = c.getContext('2d');
                        ctx.drawImage(img, 0, 0, w, h);
                        const data = ctx.getImageData(0, 0, w, h).data;
                        const count = w * h;
                        const lumas = new Float32Array(count);
                        const hist = new Int32Array(16);
                        let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
                        let sumLuma = 0;
                        let sumLumaSq = 0;
                        let brightCount = 0;
                        for (let p = 0; p < count; p++) {
                            const i = p * 4;
                            const r = data[i], g = data[i + 1], b = data[i + 2];
                            if (r < minR) minR = r;
                            if (r > maxR) maxR = r;
                            if (g < minG) minG = g;
                            if (g > maxG) maxG = g;
                            if (b < minB) minB = b;
                            if (b > maxB) maxB = b;
                            const y = 0.299 * r + 0.587 * g + 0.114 * b;
                            lumas[p] = y;
                            sumLuma += y;
                            sumLumaSq += y * y;
                            if (y > 48) brightCount += 1;
                            const bin = Math.min(15, Math.max(0, Math.floor(y / 16)));
                            hist[bin] += 1;
                        }
                        let edgeHits = 0;
                        let midEdgeHits = 0;
                        let edgePairs = 0;
                        let sumAbsDiff = 0;
                        for (let row = 0; row < h; row++) {
                            const rowOff = row * w;
                            for (let col = 0; col < w; col++) {
                                const y0 = lumas[rowOff + col];
                                if (col + 1 < w) {
                                    edgePairs += 1;
                                    const d = Math.abs(y0 - lumas[rowOff + col + 1]);
                                    sumAbsDiff += d;
                                    if (d > 18) edgeHits += 1;
                                    if (d > 10) midEdgeHits += 1;
                                }
                                if (row + 1 < h) {
                                    edgePairs += 1;
                                    const d = Math.abs(y0 - lumas[rowOff + w + col]);
                                    sumAbsDiff += d;
                                    if (d > 18) edgeHits += 1;
                                    if (d > 10) midEdgeHits += 1;
                                }
                            }
                        }
                        let entropy = 0;
                        for (let b = 0; b < 16; b++) {
                            if (hist[b] > 0) {
                                const p = hist[b] / count;
                                entropy -= p * Math.log2(p);
                            }
                        }
                        const mean = sumLuma / count;
                        const variance = Math.max(0, (sumLumaSq / count) - mean * mean);
                        const stdDev = Math.sqrt(variance);
                        const maxRange = Math.max(maxR - minR, maxG - minG, maxB - minB);
                        const brightRatio = brightCount / count;
                        const edgeDensity = edgePairs > 0 ? (edgeHits / edgePairs) : 0;
                        const midEdgeDensity = edgePairs > 0 ? (midEdgeHits / edgePairs) : 0;
                        const localContrast = edgePairs > 0 ? (sumAbsDiff / edgePairs) : 0;
                        resolve({ maxRange, stdDev, brightRatio, edgeDensity, midEdgeDensity, localContrast, entropy });
                    } catch (_) {
                        resolve({ maxRange: 99, stdDev: 99, brightRatio: 0.5, edgeDensity: 0.1, midEdgeDensity: 0.15, localContrast: 8.0, entropy: 3.0 });
                    }
                };
                img.onerror = () => resolve({ maxRange: 0, stdDev: 0, brightRatio: 0, edgeDensity: 0, midEdgeDensity: 0, localContrast: 0, entropy: 0 });
                img.src = 'data:image/jpeg;base64,' + b64Str;
            });
        }""",
        b64,
    )
    if not isinstance(result, dict):
        return {
            "isBlank": False,
            "reason": "ok",
            "maxRange": 99.0,
            "stdDev": 99.0,
            "brightRatio": 0.5,
            "edgeDensity": 0.1,
            "midEdgeDensity": 0.15,
            "localContrast": 8.0,
            "entropy": 3.0,
        }
    max_range = float(result.get("maxRange", 99))
    std_dev = float(result.get("stdDev", 99))
    bright_ratio = float(result.get("brightRatio", 0.5))
    edge_density = float(result.get("edgeDensity", 0.1))
    mid_edge_density = float(result.get("midEdgeDensity", 0.15))
    local_contrast = float(result.get("localContrast", 8.0))
    entropy = float(result.get("entropy", 3.0))

    reason = "ok"
    is_blank = False
    if max_range <= 10.0 and std_dev <= 3.0:
        is_blank = True
        reason = "uniform_solid"
    elif bright_ratio < 0.012 and edge_density < 0.015:
        is_blank = True
        reason = "dark_empty_canvas"
    elif entropy < 0.85 and edge_density < 0.012:
        is_blank = True
        reason = "low_entropy_gradient"
    elif edge_density < 0.006 and mid_edge_density < 0.018 and local_contrast < 2.2:
        is_blank = True
        reason = "flat_pastel_gradient"
    elif std_dev < 14.0 and edge_density < 0.012 and local_contrast < 2.8:
        is_blank = True
        reason = "low_detail_pastel"

    return {
        "isBlank": is_blank,
        "reason": reason,
        "maxRange": round(max_range, 2),
        "stdDev": round(std_dev, 2),
        "brightRatio": round(bright_ratio, 4),
        "edgeDensity": round(edge_density, 4),
        "midEdgeDensity": round(mid_edge_density, 4),
        "localContrast": round(local_contrast, 3),
        "entropy": round(entropy, 3),
    }


def is_jpeg_uniform_solid(page: Any, jpg_bytes: bytes) -> bool:
    """Backwards-compatible wrapper around analyze_frame_visual_richness."""
    return bool(analyze_frame_visual_richness(page, jpg_bytes).get("isBlank"))


def load_cinema_actors_js() -> str:
    """Loads motion-engine/templates/cinema_actors.js for 100% offline inline injection."""
    if not CINEMA_ACTORS_JS_PATH.is_file():
        safe_log("WARN", f"cinema_actors.js not found at {CINEMA_ACTORS_JS_PATH}; window.CinemaActors unavailable.")
        return ""
    return CINEMA_ACTORS_JS_PATH.read_text(encoding="utf-8-sig")


def inject_cinema_actors_inline(raw_html: str) -> str:
    """
    Injects cinema_actors.js as an inline <script> so both `living_photo.html` and ALL
    `custom_html` scenes have `window.CinemaActors` ready 100% offline.
    """
    actors_js = load_cinema_actors_js()
    if not actors_js:
        return raw_html

    # Escape any accidental closing script sequence inside comments/strings
    safe_js = actors_js.replace("</script>", "<\\/script>")
    inline_tag = f'<script data-cinema-actors="inline">\n{safe_js}\n</script>'

    # Replace explicit external <script src="...cinema_actors.js"></script> if present
    external_re = re.compile(
        r"""<script\b[^>]*\bsrc=["'][^"']*cinema_actors\.js["'][^>]*>\s*</script>""",
        flags=re.IGNORECASE,
    )
    if external_re.search(raw_html):
        return external_re.sub(lambda _m: inline_tag, raw_html, count=1)

    # Otherwise inject right before </head> (or before first <script>, or before </body>)
    head_close = re.search(r"</head\s*>", raw_html, flags=re.IGNORECASE)
    if head_close:
        return raw_html[: head_close.start()] + inline_tag + "\n" + raw_html[head_close.start() :]

    first_script = re.search(r"<script\b", raw_html, flags=re.IGNORECASE)
    if first_script:
        return raw_html[: first_script.start()] + inline_tag + "\n" + raw_html[first_script.start() :]

    body_close = re.search(r"</body\s*>", raw_html, flags=re.IGNORECASE)
    if body_close:
        return raw_html[: body_close.start()] + inline_tag + "\n" + raw_html[body_close.start() :]

    return inline_tag + "\n" + raw_html


def is_protected_brand_template(raw_html: str = "", template_name: str = "") -> bool:
    norm_name = Path(str(template_name or "")).name.strip().lower()
    if norm_name and norm_name in PROTECTED_BRAND_TEMPLATES:
        return True
    src = str(raw_html or "")
    return any(pat.search(src) for pat in PROTECTED_BRAND_HTML_RES)


def is_cinema_v5_html(raw_html: str = "") -> bool:
    src = str(raw_html or "")
    return any(pat.search(src) for pat in CINEMA_V5_HTML_RES)


def load_cinema_v5_assets() -> tuple[str, str]:
    css = CINEMA_V5_KIT_CSS_PATH.read_text(encoding="utf-8-sig") if CINEMA_V5_KIT_CSS_PATH.is_file() else ""
    js = CINEMA_V5_RUNTIME_JS_PATH.read_text(encoding="utf-8-sig") if CINEMA_V5_RUNTIME_JS_PATH.is_file() else ""
    return css, js


def compute_cinema_v5_cache_hash(
    raw_html: str,
    *,
    is_custom_html: bool = True,
    template_name: str = "",
    duration_sec: float = 6.0,
    theme_id: str | None = None,
) -> tuple[str, bool]:
    src = str(raw_html or "")
    dur = f"{float(duration_sec or 0.0):.3f}"
    resolved_theme_id = resolve_motion_theme(theme_id)["id"]
    is_v5 = (not is_protected_brand_template(src, template_name)) and is_custom_html and is_cinema_v5_html(src)
    if is_v5:
        css, js = load_cinema_v5_assets()
        css_hash = hashlib.sha256(css.encode("utf-8")).hexdigest()[:16]
        js_hash = hashlib.sha256(js.encode("utf-8")).hexdigest()[:16]
        payload_obj: dict[str, Any] = {
            "engine": "cinema_v5",
            "version": CINEMA_V5_VERSION,
            "engineRelease": MOTION_ENGINE_RELEASE,
            "themeId": resolved_theme_id,
            "cssSha256": css_hash,
            "jsSha256": js_hash,
            "durationSec": dur,
            "html": src,
        }
    else:
        payload_obj = {
            "engine": "legacy",
            "engineRelease": MOTION_ENGINE_RELEASE,
            "themeId": resolved_theme_id,
            "durationSec": dur,
            "html": src,
        }
    digest = hashlib.sha256(
        json.dumps(payload_obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    return digest, is_v5


def inject_motion_theme_inline(
    raw_html: str,
    theme_id: str | None = None,
    *,
    template_name: str = "",
) -> str:
    """
    Injects Motion Engine v6.1 broadcast theme CSS variables & safe-area overflow shield.
    - Strictly skips brand_intro, brand_outro, and youtube_cta_overlay.
    - Idempotent: never double-injects when data-motion-theme="1" exists.
    """
    if not raw_html or not isinstance(raw_html, str):
        return raw_html
    if is_protected_brand_template(raw_html, template_name):
        return raw_html
    if re.search(r'data-motion-theme=["\']1["\']', raw_html, flags=re.IGNORECASE):
        return raw_html
    style_block = build_motion_theme_css(theme_id)
    head_close = re.search(r"</head\s*>", raw_html, flags=re.IGNORECASE)
    if head_close:
        return raw_html[: head_close.start()] + "\n" + style_block + "\n" + raw_html[head_close.start() :]
    body_open = re.search(r"<body\b[^>]*>", raw_html, flags=re.IGNORECASE)
    if body_open:
        return raw_html[: body_open.start()] + "\n" + style_block + "\n" + raw_html[body_open.start() :]
    return style_block + "\n" + raw_html


def find_kit_css_insert_index(raw_html: str) -> int:
    """
    v5.0.2: Index where the Cinema v5 kit <style> must be inserted so it becomes the FIRST
    stylesheet (before any scene <style> / <link rel=stylesheet>), letting scene CSS override kit defaults.
    """
    src = str(raw_html or "")
    first_style_re = re.compile(r"<style\b|<link\b[^>]*\brel=[\"']?stylesheet", flags=re.IGNORECASE)
    head_open = re.search(r"<head\b[^>]*>", src, flags=re.IGNORECASE)
    if head_open:
        head_start = head_open.end()
        head_close = re.search(r"</head\s*>", src[head_start:], flags=re.IGNORECASE)
        head_end = head_start + head_close.start() if head_close else len(src)
        m = first_style_re.search(src, head_start, head_end)
        return m.start() if m else head_start
    first_style = first_style_re.search(src)
    body_open = re.search(r"<body\b[^>]*>", src, flags=re.IGNORECASE)
    if first_style and (not body_open or first_style.start() < body_open.start()):
        return first_style.start()
    if body_open:
        return body_open.start()
    html_open = re.search(r"<html\b[^>]*>", src, flags=re.IGNORECASE)
    if html_open:
        return html_open.end()
    return 0


def inject_cinema_v5_inline(
    raw_html: str,
    *,
    template_name: str = "",
    is_custom_html: bool = True,
    enhance_legacy: bool = True,
) -> str:
    """
    Safely injects Cinema v5 offline CSS kit and deterministic JS runtime once.
    - Strictly leaves brand_intro, brand_outro, and youtube_cta_overlay untouched.
    - Idempotent: never double-injects when data-cinema-v5-kit/runtime markers exist.
    """
    if not raw_html or not isinstance(raw_html, str):
        return raw_html
    if is_protected_brand_template(raw_html, template_name):
        return raw_html

    is_v5 = is_cinema_v5_html(raw_html)
    if not is_custom_html and not is_v5:
        return raw_html

    css, js = load_cinema_v5_assets()
    if not css and not js:
        return raw_html

    safe_css = css.replace("</style>", "<\\/style>")
    safe_js = js.replace("</script>", "<\\/script>")
    style_tag = f'<style data-cinema-v5-kit="1" data-cinema-v5-version="{CINEMA_V5_VERSION}" data-cinema-v6-version="{CINEMA_V6_VERSION}">\n{safe_css}\n</style>'
    script_tag = f'<script data-cinema-v5-runtime="1" data-cinema-v5-version="{CINEMA_V5_VERSION}" data-cinema-v6-version="{CINEMA_V6_VERSION}">\n{safe_js}\n</script>'

    out = raw_html

    if css and not re.search(r'data-cinema-v5-kit=["\']1["\']', out, flags=re.IGNORECASE):
        # v5.0.2: Kit CSS is ALWAYS the FIRST stylesheet in <head> so a scene's own <style> rules win
        ext_css_re = re.compile(r'<link\b[^>]*\bhref=["\'][^"\']*cinema_v5_kit\.css["\'][^>]*>\s*', flags=re.IGNORECASE)
        out = ext_css_re.sub("", out, count=1)
        insert_at = find_kit_css_insert_index(out)
        out = out[:insert_at] + style_tag + "\n" + out[insert_at:]

    if (
        (not is_v5)
        and is_custom_html
        and enhance_legacy
        and not re.search(r'class=["\'][^"\']*\b(?:vignette|cv5-vignette|cv5-legacy-atmosphere)\b', out, flags=re.IGNORECASE)
    ):
        legacy_overlay = '<div class="cv5-legacy-atmosphere" data-cinema-v5-legacy="1" aria-hidden="true"></div>'
        body_close = re.search(r"</body\s*>", out, flags=re.IGNORECASE)
        if body_close:
            out = out[: body_close.start()] + legacy_overlay + "\n" + out[body_close.start() :]
        else:
            out = out + "\n" + legacy_overlay

    if js and not re.search(r'data-cinema-v5-runtime=["\']1["\']', out, flags=re.IGNORECASE):
        ext_js_re = re.compile(
            r'<script\b[^>]*\bsrc=["\'][^"\']*cinema_v5_runtime\.js["\'][^>]*>\s*</script>',
            flags=re.IGNORECASE,
        )
        if ext_js_re.search(out):
            out = ext_js_re.sub(lambda _m: script_tag, out, count=1)
        else:
            first_script = re.search(r"<script\b", out, flags=re.IGNORECASE)
            if first_script:
                out = out[: first_script.start()] + script_tag + "\n" + out[first_script.start() :]
            else:
                body_close = re.search(r"</body\s*>", out, flags=re.IGNORECASE)
                if body_close:
                    out = out[: body_close.start()] + script_tag + "\n" + out[body_close.start() :]
                else:
                    out = out + "\n" + script_tag

    if is_v5 and re.search(r"<html\b(?![^>]*data-cinema-v5=)", out, flags=re.IGNORECASE):
        out = re.sub(r"<html\b", '<html data-cinema-v5="1"', out, count=1, flags=re.IGNORECASE)

    return out


def _is_windows_file_lock_error(exc: BaseException) -> bool:
    if isinstance(exc, PermissionError):
        return True
    if isinstance(exc, OSError):
        winerr = getattr(exc, "winerror", None)
        if winerr in (5, 32, 33):  # ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION
            return True
        if exc.errno in (errno.EACCES, errno.EPERM):
            return True
    return False


def safe_atomic_replace(
    src_path: Path,
    dst_path: Path,
    *,
    max_retries: int = 6,
    base_delay_sec: float = 0.25,
    max_delay_sec: float = 0.50,
    allow_versioned_fallback: bool = True,
) -> Path:
    """
    Windows-safe atomic file replacement with lock-retry and versioned fallback.
    - Handles cross-device moves via a unique sibling staging file in dst_path.parent.
    - Retries up to `max_retries` times (default 6) with increasing 250ms..500ms delays on
      Windows PermissionError / WinError 5 / WinError 32 / WinError 33 file locks.
    - If `dst_path` remains locked after all retries and `allow_versioned_fallback=True`,
      saves to a unique sibling `<stem>_r<rand><suffix>` and returns the new path so a
      rendered MP4 is never lost to a transient preview/antivirus file lock.
    """
    src = Path(src_path).resolve()
    dst = Path(dst_path).resolve()
    dst.parent.mkdir(parents=True, exist_ok=True)

    staging: Path | None = None
    active_src = src

    def _ensure_same_dir_stage() -> Path:
        nonlocal staging, active_src
        if staging is None:
            staging = dst.parent / f".{dst.stem}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp{dst.suffix}"
            shutil.copyfile(src, staging)
            active_src = staging
        return active_src

    retries = max(1, int(max_retries))
    last_err: BaseException | None = None

    try:
        for attempt in range(retries):
            try:
                os.replace(active_src, dst)
                staging = None
                return dst
            except OSError as exc:
                last_err = exc
                if _is_windows_file_lock_error(exc):
                    if attempt + 1 < retries:
                        delay = min(max_delay_sec, base_delay_sec + 0.05 * attempt)
                        safe_log(
                            "WARN",
                            f"File lock on '{dst.name}' ({exc}); retry {attempt + 1}/{retries} in {int(delay * 1000)}ms...",
                        )
                        time.sleep(delay)
                        continue
                    break

                # Non-lock OSError (e.g. EXDEV cross-device link C:\ -> D:\): stage into dst.parent once and retry
                if staging is None:
                    _ensure_same_dir_stage()
                    try:
                        os.replace(active_src, dst)
                        staging = None
                        return dst
                    except OSError as stage_exc:
                        last_err = stage_exc
                        if _is_windows_file_lock_error(stage_exc) and attempt + 1 < retries:
                            delay = min(max_delay_sec, base_delay_sec + 0.05 * attempt)
                            safe_log(
                                "WARN",
                                f"File lock on '{dst.name}' after cross-device stage ({stage_exc}); retry {attempt + 1}/{retries} in {int(delay * 1000)}ms...",
                            )
                            time.sleep(delay)
                            continue
                        if not _is_windows_file_lock_error(stage_exc):
                            raise
                        break
                else:
                    raise

        if allow_versioned_fallback and last_err is not None and _is_windows_file_lock_error(last_err):
            fallback_dst = dst.parent / f"{dst.stem}_r{uuid.uuid4().hex[:6]}{dst.suffix}"
            stage_src = _ensure_same_dir_stage()
            os.replace(stage_src, fallback_dst)
            staging = None
            safe_log(
                "WARN",
                f"Target '{dst.name}' stayed locked after {retries} retries; saved rendered output to '{fallback_dst.name}'.",
            )
            return fallback_dst

        if last_err is not None:
            raise last_err
        raise RuntimeError(f"Failed to replace {dst}")
    finally:
        if staging is not None and staging.exists():
            try:
                staging.unlink()
            except OSError:
                pass


ENFORCE_SAFE_VIEWPORT_AND_LABEL_SPACING_JS = r"""
(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const SAFE_LEFT = 36;
  const SAFE_RIGHT = 1884;
  const SAFE_TOP = 32;
  const SAFE_BOTTOM = 1048;
  const SAFE_W = SAFE_RIGHT - SAFE_LEFT;
  const SAFE_H = SAFE_BOTTOM - SAFE_TOP;
  const MIN_SIBLING_GAP = 6;
  const MIN_SAFE_SCALE = 0.90;
  const BG_RE = /(?:^|[\s_-])(?:bg|backdrop|photo-bg|bg-layer|bg-img|bg-media|bg-wrap|background|vignette|grain|noise|fog|smoke|mist|overlay-fx|particle|ambient|glow-bg|light-leak|ken-burns|cv5-vignette|cv5-grain|cv5-light-shaft|cv5-photo-backdrop)(?:$|[\s_-])/i;

  function isIgnoredBgElement(el) {
    if (!el || el.nodeType !== 1) return true;
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'LINK' || tag === 'META' || tag === 'HEAD' || tag === 'BR') {
      return true;
    }
    const cls = typeof el.className === 'string' ? el.className : '';
    const id = el.id || '';
    if (BG_RE.test(cls) || BG_RE.test(id)) return true;
    if (tag === 'IMG' || tag === 'CANVAS' || tag === 'VIDEO') {
      const r = el.getBoundingClientRect();
      if (r.width >= 1728 && r.height >= 972) return true;
    }
    return false;
  }

  function isFullViewportBackgroundHost(el) {
    if (!el || el.nodeType !== 1) return true;
    if (el === document.body || el === document.documentElement) return true;
    if (isIgnoredBgElement(el)) return true;
    const r = el.getBoundingClientRect();
    const isFull = r.width >= 1728 && r.height >= 972;
    if (!isFull) return false;
    // Never shrink a full-viewport container that paints a background or directly wraps fullscreen bg media/layers
    const st = window.getComputedStyle(el);
    if (st) {
      if (st.backgroundImage && st.backgroundImage !== 'none') return true;
      const bg = String(st.backgroundColor || '').trim().toLowerCase();
      if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') return true;
    }
    const children = el.children || [];
    for (let i = 0; i < children.length; i++) {
      const ch = children[i];
      if (!ch) continue;
      const chTag = (ch.tagName || '').toUpperCase();
      const chCls = typeof ch.className === 'string' ? ch.className : '';
      const chId = ch.id || '';
      if (BG_RE.test(chCls) || BG_RE.test(chId)) return true;
      if (chTag === 'IMG' || chTag === 'CANVAS' || chTag === 'VIDEO') {
        const cr = ch.getBoundingClientRect();
        if (cr.width >= 1728 && cr.height >= 972) return true;
      }
    }
    return false;
  }

  function isElementVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    let cur = el;
    let effectiveOpacity = 1.0;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      const st = window.getComputedStyle(cur);
      if (!st || st.display === 'none' || st.visibility === 'hidden') return false;
      const op = parseFloat(st.opacity || '1');
      if (!Number.isFinite(op)) return false;
      effectiveOpacity *= op;
      if (effectiveOpacity <= 0.2) return false;
      cur = cur.parentElement;
    }
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  }

  function hasDirectText(el) {
    if (!el || !el.childNodes) return false;
    for (let i = 0; i < el.childNodes.length; i++) {
      const n = el.childNodes[i];
      if (n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0) {
        return true;
      }
    }
    return false;
  }

  // v5.0.2: Flow-text guard — inline word capsules inside paragraphs must NEVER be measured as
  // colliding labels (no font shrink, no padding, no marginLeft => no "çığlıktı ." stray gap).
  const FLOW_TEXT_SEL = '.kw, .kw-in-hl, .kw-punct, .kw-space, .kw-hl-tail, .hl-phrase, .doc-excerpt, .excerpt-text, .quote-text, [data-cv6-flow-text]';
  const FLOW_TEXT_TAGS = new Set(['P', 'BLOCKQUOTE', 'Q', 'FIGCAPTION']);

  function isHighlighterDocDocument() {
    const b = document.body;
    if (b && b.getAttribute('data-template') === 'highlighter_doc') return true;
    return /Highlighter\s+Document/i.test(String(document.title || ''));
  }

  function isFlowTextParent(parent, children) {
    if (!parent || parent.nodeType !== 1) return false;
    try {
      if (parent.closest(FLOW_TEXT_SEL)) return true;
    } catch (_) {}
    if (FLOW_TEXT_TAGS.has((parent.tagName || '').toUpperCase())) return true;
    const list = children || Array.from(parent.children);
    for (const ch of list) {
      try {
        if (ch.matches(FLOW_TEXT_SEL)) return true;
      } catch (_) {}
    }
    const pSt = window.getComputedStyle(parent);
    const pDisp = String((pSt && pSt.display) || '');
    if (/flex|grid/.test(pDisp)) return false;
    // Plain block/inline parent whose children are all in-flow inline words => natural text flow
    if (list.length === 0) return false;
    for (const ch of list) {
      const cs = window.getComputedStyle(ch);
      const d = String((cs && cs.display) || '');
      const pos = String((cs && cs.position) || 'static');
      if (!(d === 'inline' || d === 'inline-block' || d === 'contents')) return false;
      if (pos === 'absolute' || pos === 'fixed') return false;
    }
    return true;
  }

  function isRescueExcludedAncestor(anc) {
    if (!anc || anc.nodeType !== 1) return true;
    if (anc === document.body || anc === document.documentElement) return true;
    const cls = typeof anc.className === 'string' ? anc.className : '';
    if (/(?:^|\s)cv5-stage(?:\s|$)/.test(cls)) return true;
    if (isIgnoredBgElement(anc)) return true;
    const r = anc.getBoundingClientRect();
    // Fullscreen stage roots keep their clipping (offscreen entrance animations must stay hidden)
    if (r.width >= 1728 && r.height >= 972) return true;
    return false;
  }

  function hasVerticalMaskTransform(el, stopAt) {
    // Intentional slide-up text mask reveals (translateY inside overflow:hidden) are NOT layout clipping
    let cur = el;
    while (cur && cur !== stopAt && cur.nodeType === 1) {
      const st = window.getComputedStyle(cur);
      const tf = st ? String(st.transform || 'none') : 'none';
      if (tf && tf !== 'none') {
        const m = tf.match(/matrix(3d)?\(([^)]+)\)/);
        if (m) {
          const v = m[2].split(',').map((x) => parseFloat(x));
          const ty = m[1] ? v[13] : v[5];
          if (Number.isFinite(ty) && Math.abs(ty) > 2) return true;
        }
      }
      if (st && st.clipPath && st.clipPath !== 'none') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  // v5.0.2: Kesik-Metin Kurtarıcı — un-clips any ancestor box (except body / .cv5-stage / fullscreen roots)
  // whose overflow:hidden|clip cuts the top/bottom of visible text (e.g. 44px-crushed .cv5-ruler cards).
  function rescueClippedTextContainers() {
    let rescued = 0;
    const textEls = document.querySelectorAll('span, div, p, li, label, small, strong, b, em, a, h1, h2, h3, h4, h5, h6, time, figcaption, blockquote, td, th, dt, dd');
    for (let i = 0; i < textEls.length; i++) {
      const el = textEls[i];
      if (isIgnoredBgElement(el) || !hasDirectText(el)) continue;
      if (!isElementVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (isOffscreenEntranceRect(r)) continue;
      let anc = el.parentElement;
      while (anc && anc !== document.body && anc !== document.documentElement) {
        const st = window.getComputedStyle(anc);
        const ov = [st.overflow, st.overflowY, st.overflowX].map((x) => String(x || ''));
        const clips = ov.some((x) => /hidden|clip/.test(x));
        if (clips && !isRescueExcludedAncestor(anc) && anc.getAttribute('data-cv502-rescued') !== '1') {
          const a = anc.getBoundingClientRect();
          const cutTop = a.top - r.top;
          const cutBottom = r.bottom - a.bottom;
          if ((cutTop > 1 || cutBottom > 1) && !hasVerticalMaskTransform(el, anc)) {
            anc.style.setProperty('height', 'auto', 'important');
            anc.style.setProperty('max-height', 'none', 'important');
            anc.style.setProperty('overflow', 'visible', 'important');
            anc.setAttribute('data-cv502-rescued', '1');
            rescued += 1;
          }
        }
        anc = anc.parentElement;
      }
    }
    return rescued;
  }
  window.rescueClippedTextContainers = rescueClippedTextContainers;

  function separateCollidingSiblingLabels() {
    let separatedCount = 0;
    const visitedParents = new Set();
    // v5.0.2: Whole highlighter_doc template is natural inline book flow — never a label row!
    if (isHighlighterDocDocument()) return 0;
    const textEls = document.querySelectorAll('span, div, p, li, label, small, strong, b, em, a, h1, h2, h3, h4, h5, h6, time');

    for (let i = 0; i < textEls.length; i++) {
      const el = textEls[i];
      if (isIgnoredBgElement(el) || !hasDirectText(el)) continue;
      const parent = el.parentElement;
      if (!parent || parent === document.body || parent === document.documentElement) continue;
      if (visitedParents.has(parent) || isIgnoredBgElement(parent)) continue;
      visitedParents.add(parent);

      const children = Array.from(parent.children).filter((ch) => {
        if (isIgnoredBgElement(ch) || !isElementVisible(ch)) return false;
        const txt = (ch.innerText || ch.textContent || '').trim();
        return txt.length > 0;
      });
      if (children.length < 2) continue;
      // v5.0.2: Paragraph / inline word-flow containers (.kw, .kw-in-hl, .hl-phrase, <p> words) are NEVER colliding labels
      if (isFlowTextParent(parent, children)) continue;

      function measureRowCollisions() {
        const items = children.map((ch) => ({ el: ch, rect: ch.getBoundingClientRect() }));
        items.sort((a, b) => a.rect.left - b.rect.left || a.rect.top - b.rect.top);
        const pairs = [];
        for (let a = 0; a < items.length; a++) {
          for (let b = a + 1; b < items.length; b++) {
            const rA = items[a].rect;
            const rB = items[b].rect;
            const vOverlap = Math.min(rA.bottom, rB.bottom) - Math.max(rA.top, rB.top);
            const minH = Math.max(1, Math.min(rA.height, rB.height));
            if (vOverlap / minH < 0.3) continue;
            if (rA.right > rB.left - MIN_SIBLING_GAP) {
              pairs.push([items[a], items[b]]);
            }
          }
        }
        return pairs;
      }

      let collisions = measureRowCollisions();
      if (collisions.length === 0) continue;

      const pStyle = window.getComputedStyle(parent);
      // Pass 1: Ensure horizontal gap & gentle padding between sibling labels
      if (pStyle.display === 'flex' || pStyle.display === 'inline-flex' || pStyle.display === 'grid') {
        const curGap = parseFloat(pStyle.columnGap || pStyle.gap || '0') || 0;
        if (curGap < 14) {
          parent.style.columnGap = '14px';
        }
      }
      for (const ch of children) {
        const cs = window.getComputedStyle(ch);
        const pl = parseFloat(cs.paddingLeft || '0') || 0;
        const pr = parseFloat(cs.paddingRight || '0') || 0;
        if (pl < 4) ch.style.paddingLeft = '4px';
        if (pr < 4) ch.style.paddingRight = '4px';
      }

      collisions = measureRowCollisions();
      // Pass 2: Slight font shrink + clean wrapping if still colliding
      const shrinkFactors = [0.9, 0.82, 0.75];
      for (const factor of shrinkFactors) {
        if (collisions.length === 0) break;
        for (const ch of children) {
          const baseAttr = ch.getAttribute('data-cv6-base-fs');
          const baseFs = baseAttr
            ? parseFloat(baseAttr)
            : (parseFloat(window.getComputedStyle(ch).fontSize || '16') || 16);
          if (!baseAttr) ch.setAttribute('data-cv6-base-fs', String(baseFs));
          const nextFs = Math.max(11, Math.round(baseFs * factor * 10) / 10);
          ch.style.fontSize = nextFs + 'px';
          ch.style.whiteSpace = 'normal';
          ch.style.lineHeight = '1.15';
        }
        collisions = measureRowCollisions();
      }

      // Pass 3: If absolute/inline siblings still collide, push right-hand sibling or stack cleanly
      if (collisions.length > 0) {
        for (const [leftItem, rightItem] of collisions) {
          const rA = leftItem.el.getBoundingClientRect();
          const rB = rightItem.el.getBoundingClientRect();
          const overlapPx = Math.ceil((rA.right + MIN_SIBLING_GAP) - rB.left);
          if (overlapPx <= 0) continue;
          const bStyle = window.getComputedStyle(rightItem.el);
          if (bStyle.position === 'absolute') {
            const curLeft = parseFloat(bStyle.left || 'NaN');
            if (Number.isFinite(curLeft)) {
              rightItem.el.style.left = (curLeft + overlapPx) + 'px';
            } else {
              rightItem.el.style.marginLeft = (overlapPx + 2) + 'px';
            }
          } else {
            const curMl = parseFloat(bStyle.marginLeft || '0') || 0;
            rightItem.el.style.marginLeft = (curMl + overlapPx) + 'px';
          }
        }
        if (pStyle.display === 'flex' || pStyle.display === 'inline-flex') {
          parent.style.flexWrap = 'wrap';
          parent.style.rowGap = '6px';
        }
      }
      separatedCount += 1;
    }
    return separatedCount;
  }

  function findPrimaryForegroundContainer() {
    // v4.9.8: ONLY pick a dedicated foreground layout wrapper — NEVER body or a fullscreen background stage!
    const dedicatedSelectors = [
      '.cv5-safe-area',
      '.cv5-safe-box',
      '.safe-frame',
      '.layout-grid',
      '.content-grid',
      '.main-layout',
      '.editorial-shell',
      '.foreground',
      '.fg-layer',
      'main',
    ];
    for (const sel of dedicatedSelectors) {
      const c = document.querySelector(sel);
      if (c && !isFullViewportBackgroundHost(c) && (c.innerText || '').trim().length > 0) {
        return c;
      }
    }
    const stageRoots = [
      document.querySelector('.cv5-stage'),
      document.querySelector('.stage'),
      document.querySelector('#stage'),
      document.querySelector('.scene'),
      document.body,
    ].filter(Boolean);
    for (const root of stageRoots) {
      const fgChildren = Array.from(root.children).filter((ch) => {
        if (isFullViewportBackgroundHost(ch) || !isElementVisible(ch)) return false;
        return (ch.innerText || '').trim().length > 0;
      });
      if (fgChildren.length === 1) {
        return fgChildren[0];
      }
    }
    return null;
  }

  function isOffscreenEntranceRect(r) {
    // Elements sliding in from outside the 1920x1080 canvas during entrance animation are NOT layout overflow
    if (r.right <= 24 || r.left >= 1896 || r.bottom <= 24 || r.top >= 1056) return true;
    const offL = Math.max(0, -r.left);
    const offR = Math.max(0, r.right - 1920);
    const offT = Math.max(0, -r.top);
    const offB = Math.max(0, r.bottom - 1080);
    const maxOff = Math.max(offL, offR, offT, offB);
    if (maxOff > 260) return true;
    return false;
  }

  function measureForegroundUnionRect() {
    const selectors = [
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'blockquote', 'figcaption', 'time',
      'header', 'footer', 'aside', 'article', 'table',
      '[class*="card"]', '[class*="panel"]', '[class*="header"]', '[class*="title"]',
      '[class*="badge"]', '[class*="timeline"]', '[class*="scale"]', '[class*="callout"]',
      '[class*="label"]', '[class*="metric"]', '[class*="stat"]'
    ].join(',');
    const els = document.querySelectorAll(selectors);
    let minL = Infinity;
    let minT = Infinity;
    let maxR = -Infinity;
    let maxB = -Infinity;
    let count = 0;

    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      if (isIgnoredBgElement(el) || !isElementVisible(el)) continue;
      const txt = (el.innerText || el.textContent || '').trim();
      if (!txt) continue;
      const r = el.getBoundingClientRect();
      // Skip full-screen wrapper containers that just span 1920x1080
      if (r.width >= 1880 && r.height >= 1040 && !hasDirectText(el)) continue;
      // v4.9.8: Skip offscreen entrance-animated elements so they never trigger false viewport shrink
      if (isOffscreenEntranceRect(r)) continue;
      if (r.left < minL) minL = r.left;
      if (r.top < minT) minT = r.top;
      if (r.right > maxR) maxR = r.right;
      if (r.bottom > maxB) maxB = r.bottom;
      count += 1;
    }

    if (count === 0) return null;
    return { left: minL, top: minT, right: maxR, bottom: maxB, width: maxR - minL, height: maxB - minT, count };
  }

  function enforceNoEarlyFadeOut(tSec, durationSec) {
    if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) return 0;
    if (typeof tSec !== 'number' || !Number.isFinite(tSec) || tSec < Math.max(0.5, durationSec * 0.72)) return 0;
    let heldCount = 0;
    const primarySel = [
      '.cv5-stage', '.stage', '#stage', '.scene', 'main', 'section', 'article',
      '.doc-card', '.card', '.cv5-editorial-card', '.cv6-depth-card',
      '.callout-card', '.info-card', '.layout-grid', '.content-grid', '.main-layout', '.editorial-shell'
    ].join(',');
    const nodes = document.querySelectorAll(primarySel);
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (!el || isIgnoredBgElement(el)) continue;
      const txt = (el.innerText || '').trim();
      const hasVisual = txt.length > 0 || el.querySelector('svg, canvas, img');
      if (!hasVisual) continue;
      const inlineOp = parseFloat(el.style && el.style.opacity);
      const compOp = parseFloat(window.getComputedStyle(el).opacity || '1');
      if ((Number.isFinite(inlineOp) && inlineOp < 0.92) || (Number.isFinite(compOp) && compOp < 0.92)) {
        el.style.opacity = '1';
        heldCount += 1;
      }
    }
    return heldCount;
  }

  // v5.0.6: Frame-0 Opening Background Photo Visibility Shield —
  // Never let a loaded full-screen background photo (#sceneBgImg / [id*="bgImg"] / .bg-photo /
  // .bg-img / full-bleed <img>) stay hidden (opacity < 0.75) at t = 0.0 (prevents 4s blank brown chapter lead-ins).
  function isLoadedOpeningBgPhoto(el) {
    if (!el || (el.tagName || '').toUpperCase() !== 'IMG') return false;
    const id = String(el.id || '');
    if (/^(?:brandLogo|channelLogoImg)$/i.test(id)) return false;
    if (!el.complete || !(el.naturalWidth > 0)) return false;
    const cs = window.getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (/(?:sceneBgImg|bgImg|bg[-_]?img|bg[-_]?photo|scene[-_]?bg|photo[-_]?backdrop)/i.test(id)) return true;
    if (/(?:^|\s)(?:bg-photo|bg-img|bg-image|scene-bg-img|photo-bg|cv5-photo-backdrop|backdrop-img|backdrop-photo)(?:\s|$)/i.test(cls)) return true;
    const r = el.getBoundingClientRect();
    if (r && r.width >= 1440 && r.height >= 810) return true;
    return false;
  }

  function enforceOpeningBgPhotoVisible(tSec) {
    let forcedCount = 0;
    const atStart = (typeof tSec !== 'number' || !Number.isFinite(tSec) || tSec <= 0.05);
    const imgs = document.querySelectorAll('img');
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      if (!isLoadedOpeningBgPhoto(img)) continue;
      const cs = window.getComputedStyle(img);
      const curOp = parseFloat(cs.opacity || '1');
      const safeOp = Number.isFinite(curOp) ? curOp : 1;
      let effOp = safeOp;
      const hiddenAncs = [];
      let anc = img.parentElement;
      while (anc && anc !== document.body && anc !== document.documentElement) {
        const acs = window.getComputedStyle(anc);
        const aop = parseFloat(acs.opacity || '1');
        if (Number.isFinite(aop)) {
          effOp *= aop;
          if (aop < 0.75) hiddenAncs.push(anc);
        }
        anc = anc.parentElement;
      }
      const hasFloor = img.getAttribute('data-v506-bg-floor') === '0.88';
      if ((atStart && (safeOp < 0.75 || effOp < 0.75)) || (hasFloor && safeOp < 0.88)) {
        img.setAttribute('data-v506-bg-floor', '0.88');
        img.style.opacity = '0.88';
        const afterOp = parseFloat(window.getComputedStyle(img).opacity || '0');
        if (!Number.isFinite(afterOp) || afterOp < 0.85) {
          img.style.setProperty('opacity', '0.88', 'important');
        }
        for (let j = 0; j < hiddenAncs.length; j++) {
          hiddenAncs[j].setAttribute('data-v506-bg-wrap-floor', '1');
          hiddenAncs[j].style.opacity = '1';
        }
        forcedCount += 1;
      } else if (hasFloor && hiddenAncs.length > 0) {
        for (let k = 0; k < hiddenAncs.length; k++) {
          if (hiddenAncs[k].getAttribute('data-v506-bg-wrap-floor') === '1') {
            hiddenAncs[k].style.opacity = '1';
          }
        }
      }
    }
    return forcedCount;
  }
  window.enforceOpeningBgPhotoVisible = enforceOpeningBgPhotoVisible;

  window.enforceSafeViewportAndLabelSpacing = function enforceSafeViewportAndLabelSpacing(tSec, durationSec) {
    const forcedOpeningBg = enforceOpeningBgPhotoVisible(tSec === undefined ? 0 : Number(tSec));
    const heldFadeOut = enforceNoEarlyFadeOut(Number(tSec), Number(durationSec));
    let rescuedClipped = 0;
    try { rescuedClipped = rescueClippedTextContainers(); } catch (_) { rescuedClipped = 0; }
    const separatedGroups = separateCollidingSiblingLabels();
    const container = findPrimaryForegroundContainer();
    if (!container || isFullViewportBackgroundHost(container)) {
      return { scaled: false, scale: 1, dx: 0, dy: 0, separatedGroups, heldFadeOut, rescuedClipped, forcedOpeningBg };
    }

    // Reset only our own previous safe-fit adjustment before re-measuring (idempotent across setTime ticks)
    const prevApplied = container.getAttribute('data-cv6-safe-fit') === '1';
    if (prevApplied) {
      const baseT = container.getAttribute('data-cv6-base-transform') || '';
      container.style.transform = baseT;
      container.removeAttribute('data-cv6-safe-fit');
    }

    const union = measureForegroundUnionRect();
    if (!union) {
      return { scaled: false, scale: 1, dx: 0, dy: 0, separatedGroups, heldFadeOut, rescuedClipped, forcedOpeningBg };
    }

    const overflows =
      union.left < SAFE_LEFT ||
      union.right > SAFE_RIGHT ||
      union.top < SAFE_TOP ||
      union.bottom > SAFE_BOTTOM;

    if (!overflows) {
      return { scaled: false, scale: 1, dx: 0, dy: 0, separatedGroups, heldFadeOut, rescuedClipped, forcedOpeningBg, union };
    }

    // v4.9.8: Proportional scale clamped STRICTLY to >= 0.90 (never shrink frame into a small boxed inset!)
    const scaleX = union.width > SAFE_W ? SAFE_W / union.width : 1.0;
    const scaleY = union.height > SAFE_H ? SAFE_H / union.height : 1.0;
    let scale = Math.min(1.0, scaleX, scaleY);
    if (scale < 1.0) {
      scale = Math.max(MIN_SAFE_SCALE, Math.floor(scale * 1000) / 1000);
    }

    const cx = 960;
    const cy = 540;
    const sLeft = cx + (union.left - cx) * scale;
    const sRight = cx + (union.right - cx) * scale;
    const sTop = cy + (union.top - cy) * scale;
    const sBottom = cy + (union.bottom - cy) * scale;

    let dx = 0;
    let dy = 0;
    if (sLeft < SAFE_LEFT) dx += (SAFE_LEFT - sLeft);
    if (sRight + dx > SAFE_RIGHT) dx -= ((sRight + dx) - SAFE_RIGHT);
    if (sTop < SAFE_TOP) dy += (SAFE_TOP - sTop);
    if (sBottom + dy > SAFE_BOTTOM) dy -= ((sBottom + dy) - SAFE_BOTTOM);
    // Clamp translation so content never gets shoved far off-center
    dx = Math.max(-72, Math.min(72, dx));
    dy = Math.max(-56, Math.min(56, dy));

    const baseTransform = container.style.transform || '';
    container.setAttribute('data-cv6-base-transform', baseTransform);
    container.style.transformOrigin = 'center center';
    const fitTransform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${scale.toFixed(4)})`;
    container.style.transform = baseTransform ? `${fitTransform} ${baseTransform}` : fitTransform;
    container.setAttribute('data-cv6-safe-fit', '1');

    return {
      scaled: true,
      scale,
      dx: Number(dx.toFixed(1)),
      dy: Number(dy.toFixed(1)),
      separatedGroups,
      heldFadeOut,
      rescuedClipped,
      forcedOpeningBg,
      afterUnion: measureForegroundUnionRect(),
    };
  };
})();
"""


def _render_html_to_mp4_core(
    browser: Any,
    html_path: Path,
    payload: dict[str, Any],
    duration_sec: float,
    out_path: Path,
    *,
    is_custom_html: bool = False,
    scene_id_hint: str | None = None,
    check_visual_richness: bool = False,
    theme_id: str | None = None,
) -> dict[str, Any]:
    """Core Playwright -> FFmpeg renderer. Raises on JS error or blank frame when `is_custom_html=True`."""
    if duration_sec <= 0:
        raise ValueError(f"Duration must be > 0, got {duration_sec}")

    total_frames = max(1, int(round(duration_sec * FPS)))
    out_path = out_path.resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    safe_scene_token = sanitize_filename_token(scene_id_hint or out_path.stem)
    tmp_dir = Path(tempfile.mkdtemp(prefix=f"motion_{safe_scene_token}_"))
    tmp_out = tmp_dir / f"{out_path.stem}.mp4"
    staging_out: Path | None = None

    ffmpeg_cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "-r",
        str(FPS),
        "-i",
        "-",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-r",
        str(FPS),
        "-vsync",
        "cfr",
        "-movflags",
        "+faststart",
        str(tmp_out),
    ]

    t0 = time.perf_counter()
    context = browser.new_context(
        viewport={"width": WIDTH, "height": HEIGHT},
        device_scale_factor=1,
    )
    page = context.new_page()

    page_errors: list[str] = []
    page.on("pageerror", lambda err: page_errors.append(str(err)))

    init_js = f"window.__MOTION_DATA__ = {json.dumps(payload, ensure_ascii=False)};"
    page.add_init_script(init_js)

    proc: subprocess.Popen[bytes] | None = None
    try:
        loaded_via_content = False
        inline_actor_templates = {
            "living_photo.html",
            "parallax_stage.html",
            "highlighter_doc.html",
            "data_chart.html",
            "route_map.html",
            "empire_map.html",
            "timeline_bar.html",
            "split_compare.html",
            "annotated_photo.html",
            "cinematic_scene.html",
            "brand_intro.html",
            "brand_outro.html",
        }
        is_v5_template_file = html_path.parent.resolve() == CINEMA_V5_TEMPLATES_DIR.resolve()
        needs_inline_actors = is_custom_html or is_v5_template_file or html_path.name.lower() in inline_actor_templates
        effective_theme_id = theme_id or str(payload.get("motionThemeId") or payload.get("themeId") or "").strip() or DEFAULT_MOTION_THEME_ID
        effective_cultural_motif = resolve_cultural_motif(
            payload.get("culturalMotif") or payload.get("cultural_motif") or DEFAULT_CULTURAL_MOTIF_ID
        )["id"]
        if needs_inline_actors:
            raw_html = html_path.read_text(encoding="utf-8-sig")
            if "{{SCENE_IMAGE}}" in raw_html:
                scene_img_uri = str(
                    payload.get("imageDataUri")
                    or payload.get("logoPath")
                    or payload.get("backgroundImageDataUri")
                    or ""
                )
                raw_html = raw_html.replace("{{SCENE_IMAGE}}", scene_img_uri)
            if is_custom_html:
                raw_html = sanitize_custom_html_document(raw_html)
                raw_html = retheme_and_sharpen_custom_html(
                    raw_html,
                    theme_id=effective_theme_id,
                    template_name=html_path.name,
                    cultural_motif=effective_cultural_motif,
                )
            injected_html = inject_cinema_actors_inline(raw_html)
            injected_html = inject_cinema_v5_inline(
                injected_html,
                template_name=html_path.name,
                is_custom_html=is_custom_html or is_v5_template_file,
            )
            injected_html = inject_motion_theme_inline(
                injected_html,
                theme_id=effective_theme_id,
                template_name=html_path.name,
            )
            page.set_content(injected_html, wait_until="load", timeout=30_000)
            loaded_via_content = True

        if not loaded_via_content:
            file_url = html_path.resolve().as_uri()
            page.goto(file_url, wait_until="load", timeout=30_000)

        # Call optional initMotion(data) hook + apply CinemaV6 runtime theme (skipping protected brand templates)
        raw_html_for_guard = ""
        try:
            raw_html_for_guard = html_path.read_text(encoding="utf-8-sig")
        except Exception:
            raw_html_for_guard = ""
        is_protected = is_protected_brand_template(raw_html=raw_html_for_guard, template_name=html_path.name)
        page.evaluate(
            """([d, skipTheme]) => {
                const rawAtmo = d && typeof d.atmosphere === 'string' ? d.atmosphere.trim().toLowerCase() : '';
                window.__CINEMA_V6_ATMOSPHERE_OVERRIDE__ = rawAtmo && rawAtmo !== 'auto' ? rawAtmo : null;
                if (!skipTheme && window.CinemaV6 && typeof window.CinemaV6.applyTheme === 'function') {
                    try { window.CinemaV6.applyTheme(d && (d.motionThemeId || d.themeId)); } catch (_) {}
                }
                if (typeof window.initMotion === 'function') {
                    window.initMotion(d);
                }
            }""",
            [payload, is_protected],
        )

        # Wait strictly for document.fonts.ready + every active <img> decode before frame 0
        img_stats = wait_for_fonts_and_images(page)
        if img_stats.get("failed", 0) > 0:
            safe_log(
                "WARN",
                f"{html_path.name}: {img_stats['failed']}/{img_stats['total']} <img> failed to decode; procedural fallback active.",
            )

        # v4.9.6 + v5.0.6: Inject 0-LLM DOM Safe-Viewport, Label Collision & Frame-0 Bg-Photo Shield
        # (brand_intro.html / brand_outro.html / youtube_cta_overlay.html strictly excluded!)
        apply_dom_shield = (not is_protected) and (is_custom_html or html_path.name.lower() not in ("brand_intro.html", "brand_outro.html", "youtube_cta_overlay.html"))
        if apply_dom_shield:
            try:
                page.evaluate(ENFORCE_SAFE_VIEWPORT_AND_LABEL_SPACING_JS)
                page.evaluate("() => window.enforceSafeViewportAndLabelSpacing && window.enforceSafeViewportAndLabelSpacing(0, 0)")
            except Exception as shield_err:
                safe_log("WARN", f"{html_path.name}: DOM safe-box shield init warning: {shield_err}")

        # Strict brand logo readiness guard: never allow brand_intro / brand_outro to render fallback star when a logo was supplied
        if html_path.name.lower() in ("brand_intro.html", "brand_outro.html"):
            has_supplied_logo = bool(
                str(
                    payload.get("imageDataUri")
                    or payload.get("logoPath")
                    or payload.get("imagePath")
                    or ""
                ).strip()
            )
            if has_supplied_logo:
                page.wait_for_function(
                    """() => {
                        const img = document.getElementById('brandLogo');
                        if (!img) return false;
                        return Boolean(
                            img.complete &&
                            img.naturalWidth > 0 &&
                            window.__BRAND_LOGO_READY__ !== false
                        );
                    }""",
                    timeout=15_000,
                )
                brand_logo_ok = bool(
                    page.evaluate(
                        """async () => {
                            const img = document.getElementById('brandLogo');
                            const fb = document.getElementById('fallbackEmblem');
                            if (!img || !img.complete || img.naturalWidth <= 0) return false;
                            if (typeof img.decode === 'function') {
                                try { await img.decode(); } catch (_) {}
                            }
                            img.classList.add('is-ready');
                            if (fb) {
                                fb.classList.add('is-hidden');
                                fb.style.display = 'none';
                            }
                            return img.naturalWidth > 0;
                        }"""
                    )
                )
                if not brand_logo_ok:
                    raise RuntimeError(
                        f"{html_path.name}: Brand logo was supplied but #brandLogo failed to decode (naturalWidth == 0)."
                    )

        if is_custom_html and page_errors:
            raise RuntimeError(f"Custom HTML JS error on load: {page_errors[0]}")

        has_set_time = bool(page.evaluate("() => typeof window.setTime === 'function'"))
        if not has_set_time:
            safe_log(
                "WARN",
                f"window.setTime(t, duration) not defined in {html_path.name}; rendering static frames.",
            )

        # v4.0-A: Probe custom_html AND photo/atmospheric templates at 25%, 50%, 75% of duration
        # to catch JS errors, missing/broken images, uniform blank frames, and flat pastel gradients!
        tpl_stem = html_path.stem.lower()
        should_probe_richness = is_custom_html or check_visual_richness
        if should_probe_richness:
            # Immediate guard if an image-expecting template received no valid image at all
            has_embedded_photo = bool(
                str(payload.get("imageDataUri") or payload.get("backgroundImageDataUri") or "").strip()
            )
            if (not is_custom_html) and tpl_stem in IMAGE_EXPECTING_TEMPLATES:
                if (not has_embedded_photo) or (img_stats.get("total", 0) > 0 and img_stats.get("loaded", 0) == 0):
                    raise RuntimeError(
                        f"Template '{html_path.name}' expected a background photo but none loaded "
                        f"(embedded={has_embedded_photo}, img_loaded={img_stats.get('loaded', 0)}/{img_stats.get('total', 0)})."
                    )

            probe_times = [
                round(duration_sec * 0.25, 3),
                round(duration_sec * 0.50, 3),
                round(duration_sec * 0.75, 3),
            ]
            blank_hits: list[str] = []
            for probe_t in probe_times:
                if has_set_time:
                    page.evaluate("([t, d]) => window.setTime(t, d)", [probe_t, float(duration_sec)])
                if apply_dom_shield:
                    page.evaluate(
                        "([t, d]) => window.enforceSafeViewportAndLabelSpacing && window.enforceSafeViewportAndLabelSpacing(t, d)",
                        [probe_t, float(duration_sec)],
                    )
                if is_custom_html and page_errors:
                    raise RuntimeError(f"Custom HTML JS error during setTime({probe_t}): {page_errors[0]}")
                probe_jpg = page.screenshot(type="jpeg", quality=75, animations="disabled")
                metrics = analyze_frame_visual_richness(page, probe_jpg)
                if metrics.get("isBlank"):
                    blank_hits.append(
                        f"t={probe_t}s({metrics['reason']}, std={metrics['stdDev']}, ent={metrics['entropy']}, "
                        f"edge={metrics['edgeDensity']}, lc={metrics.get('localContrast', 0)}, bright={metrics['brightRatio']})"
                    )
            if len(blank_hits) >= 2 and is_custom_html:
                # v4.0-D: never drop a custom_html that has real visible text / SVG / cards
                try:
                    dom = page.evaluate(
                        """() => ({
                            text: (document.body && document.body.innerText || '').replace(/\\s+/g, ' ').trim().length,
                            svg: document.querySelectorAll('svg, canvas, img').length,
                            blocks: document.querySelectorAll('div, section, article, li, p, h1, h2, h3').length
                        })"""
                    )
                except Exception:
                    dom = {}
                rich = (
                    int(dom.get("text", 0)) >= 12
                    or int(dom.get("svg", 0)) >= 1
                    or int(dom.get("blocks", 0)) >= 8
                )
                if rich:
                    safe_log(
                        "INFO",
                        f"custom_html '{html_path.name}' zengin DOM içeriyor (text={dom.get('text')}, "
                        f"svg/canvas/img={dom.get('svg')}, blocks={dom.get('blocks')}); düşük detay uyarısı yok sayıldı, fallback YOK.",
                    )
                    blank_hits = []
            if len(blank_hits) >= 2:
                raise RuntimeError(
                    f"Template '{html_path.name}' produced empty/flat-pastel frames at {len(blank_hits)}/3 probes: {', '.join(blank_hits)}"
                )

        proc = subprocess.Popen(
            ffmpeg_cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        assert proc.stdin is not None

        for frame_idx in range(total_frames):
            t_sec = frame_idx / float(FPS)
            if has_set_time:
                page.evaluate("([t, d]) => window.setTime(t, d)", [t_sec, float(duration_sec)])
            if apply_dom_shield:
                page.evaluate(
                    "([t, d]) => window.enforceSafeViewportAndLabelSpacing && window.enforceSafeViewportAndLabelSpacing(t, d)",
                    [t_sec, float(duration_sec)],
                )
            if is_custom_html and page_errors:
                raise RuntimeError(f"Custom HTML JS error at frame {frame_idx}: {page_errors[0]}")
            jpg_bytes = page.screenshot(
                type="jpeg",
                quality=JPEG_QUALITY,
                animations="disabled",
            )
            proc.stdin.write(jpg_bytes)

        proc.stdin.close()
        stderr_bytes = proc.stderr.read() if proc.stderr else b""
        ret_code = proc.wait()
        if ret_code != 0:
            err_msg = stderr_bytes.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"FFmpeg exited with code {ret_code}: {err_msg}")

        if not tmp_out.is_file() or tmp_out.stat().st_size == 0:
            raise RuntimeError(f"FFmpeg produced empty output file: {tmp_out}")

        final_out_path = safe_atomic_replace(
            tmp_out,
            out_path,
            max_retries=6,
            base_delay_sec=0.25,
            max_delay_sec=0.50,
            allow_versioned_fallback=True,
        )
        elapsed = time.perf_counter() - t0
        fps_speed = total_frames / max(0.001, elapsed)
        safe_log(
            "OK",
            f"Rendered {final_out_path.name} ({total_frames} frames, {duration_sec:.2f}s) in {elapsed:.2f}s ({fps_speed:.1f} fps)",
        )
        return {
            "outPath": str(final_out_path),
            "frames": total_frames,
            "durationSec": round(duration_sec, 3),
            "elapsedSec": round(elapsed, 2),
        }
    except Exception:
        if proc is not None and proc.poll() is None:
            try:
                if proc.stdin and not proc.stdin.closed:
                    proc.stdin.close()
            except Exception:
                pass
            try:
                proc.kill()
                proc.wait(timeout=5)
            except Exception:
                pass
        if staging_out is not None and staging_out.exists():
            try:
                staging_out.unlink()
            except OSError:
                pass
        raise
    finally:
        try:
            context.close()
        except Exception:
            pass
        shutil.rmtree(tmp_dir, ignore_errors=True)


def render_html_to_mp4(
    browser: Any,
    html_path: Path,
    data: dict[str, Any] | None,
    duration_sec: float,
    out_path: Path,
    *,
    is_custom_html: bool = False,
    search_dirs: list[Path] | None = None,
    extra_spec: dict[str, Any] | None = None,
    scene_id_hint: str | None = None,
    theme_id: str | None = None,
) -> dict[str, Any]:
    """
    Render a deterministic 1920x1080 30fps CFR MP4 from an HTML template using virtual time.
    Embeds local image paths safely and falls back to `parallax_stage` if `custom_html` fails.
    """
    dirs = list(search_dirs or [])
    for fallback_dir in (html_path.parent, out_path.parent, Path.cwd(), REPO_ROOT):
        if fallback_dir not in dirs:
            dirs.append(fallback_dir)

    payload = prepare_motion_payload(
        data,
        dirs,
        extra_spec=extra_spec,
        template_name=None if is_custom_html else html_path.stem,
    )

    resolved_theme = resolve_motion_theme(
        theme_id
        or (extra_spec.get("themeId") if isinstance(extra_spec, dict) else None)
        or payload.get("motionThemeId")
        or payload.get("themeId")
    )
    resolved_theme_id = resolved_theme["id"]
    if not is_protected_brand_template(template_name=html_path.name):
        payload["motionThemeId"] = resolved_theme_id
        payload["motionTheme"] = resolved_theme

    tpl_stem = html_path.stem.lower()
    should_probe_builtin = (not is_custom_html) and (tpl_stem in RICHNESS_PROBED_TEMPLATES)

    if not is_custom_html and not should_probe_builtin:
        return _render_html_to_mp4_core(
            browser,
            html_path,
            payload,
            duration_sec,
            out_path,
            is_custom_html=False,
            scene_id_hint=scene_id_hint,
            theme_id=resolved_theme_id,
        )

    if not is_custom_html and should_probe_builtin:
        try:
            return _render_html_to_mp4_core(
                browser,
                html_path,
                payload,
                duration_sec,
                out_path,
                is_custom_html=False,
                scene_id_hint=scene_id_hint,
                check_visual_richness=True,
                theme_id=resolved_theme_id,
            )
        except Exception as flat_err:
            # v4.0-A Recovery: never emit a blank/flat pastel gradient screen!
            has_scene_img = bool(
                str(payload.get("imageDataUri") or payload.get("backgroundImageDataUri") or "").strip()
            )
            fallback_tpl = "living_photo" if (has_scene_img and tpl_stem != "living_photo") else "cinematic_scene"
            safe_log(
                "UYARI",
                f"'{html_path.name}' boş/düz pastel veya görselsiz kare üretti ({flat_err}). "
                f"Güvenli yedek şablona ('{fallback_tpl}') geçilerek kurtarılıyor!",
            )
            fallback_html = (TEMPLATES_DIR / f"{fallback_tpl}.html").resolve()
            fallback_payload = copy.deepcopy(payload)
            if fallback_tpl == "cinematic_scene":
                # Ensure cinematic_scene has a rich high-contrast visual theme & clean title/era fallback
                fallback_payload.setdefault("theme", "sacred_temple")
                if not fallback_payload.get("headline") and not fallback_payload.get("title"):
                    fallback_payload["headline"] = sanitize_motion_title(
                        (data or {}).get("title") or (data or {}).get("headline") or "", 54
                    )
                if not fallback_payload.get("eraLabel") and not fallback_payload.get("era"):
                    fallback_payload["eraLabel"] = sanitize_motion_title(
                        (data or {}).get("era") or (data or {}).get("eraLabel") or "", 48
                    )
            fallback_payload = sanitize_motion_payload_text(fallback_payload, template_name=fallback_tpl)
            result = _render_html_to_mp4_core(
                browser,
                fallback_html,
                fallback_payload,
                duration_sec,
                out_path,
                is_custom_html=False,
                scene_id_hint=scene_id_hint,
                check_visual_richness=False,
                theme_id=resolved_theme_id,
            )
            result["fallbackTemplate"] = fallback_tpl
            result["fallbackReason"] = str(flat_err)
            return result

    try:
        return _render_html_to_mp4_core(
            browser,
            html_path,
            payload,
            duration_sec,
            out_path,
            is_custom_html=True,
            scene_id_hint=scene_id_hint,
            theme_id=resolved_theme_id,
        )
    except Exception as custom_err:
        has_scene_img = bool(
            str(payload.get("imageDataUri") or payload.get("backgroundImageDataUri") or "").strip()
        )
        fallback_tpl = "living_photo" if has_scene_img else "cinematic_scene"
        safe_log(
            "UYARI",
            f"custom_html '{html_path.name}' bozuk veya boş/düşük entropili kare üretti ({custom_err}). "
            f"Otomatik olarak güçlü yedek şablona ('{fallback_tpl}') düşülüp yeniden render ediliyor!",
        )
        fallback_html = (TEMPLATES_DIR / f"{fallback_tpl}.html").resolve()
        fallback_payload = copy.deepcopy(payload)
        if fallback_tpl == "cinematic_scene":
            fallback_payload.setdefault("theme", "sacred_temple")
        fallback_payload = sanitize_motion_payload_text(fallback_payload, template_name=fallback_tpl)
        result = _render_html_to_mp4_core(
            browser,
            fallback_html,
            fallback_payload,
            duration_sec,
            out_path,
            is_custom_html=False,
            scene_id_hint=scene_id_hint,
            theme_id=resolved_theme_id,
        )
        result["fallbackTemplate"] = fallback_tpl
        result["fallbackReason"] = str(custom_err)
        return result


def run_single_mode(args: argparse.Namespace) -> int:
    from playwright.sync_api import sync_playwright

    data: dict[str, Any] = {}
    search_dirs: list[Path] = []
    if args.base_dir:
        search_dirs.append(Path(args.base_dir).resolve())

    if args.data:
        data_path = Path(args.data).resolve()
        if not data_path.is_file():
            safe_log("ERR", f"Data JSON file not found: {data_path}")
            return 2
        search_dirs.append(data_path.parent)
        with data_path.open("r", encoding="utf-8-sig") as f:
            loaded = json.load(f)
            if isinstance(loaded, dict):
                data = loaded
    elif args.data_json:
        loaded = json.loads(args.data_json)
        if isinstance(loaded, dict):
            data = loaded

    is_custom = bool(args.custom_html)
    html_path = resolve_template_html(args.template, args.custom_html)
    out_path = Path(args.out).resolve()
    duration_sec = float(args.duration)
    cli_theme = getattr(args, "theme", None) or data.get("motionThemeId") or data.get("themeId")

    with sync_playwright() as p:
        browser = launch_browser(p)
        try:
            render_html_to_mp4(
                browser,
                html_path,
                data,
                duration_sec,
                out_path,
                is_custom_html=is_custom,
                search_dirs=search_dirs,
                theme_id=cli_theme,
            )
        finally:
            browser.close()
    return 0


def matches_scene_filter(scene: dict[str, Any], index_1based: int, scene_id_filter: str | None) -> bool:
    if not scene_id_filter:
        return True
    target = str(scene_id_filter).strip()
    candidates = {
        str(scene.get("id", "")).strip(),
        str(scene.get("orderNumber", "")).strip(),
        str(index_1based),
        f"scene_{scene.get('orderNumber', index_1based)}",
    }
    return target in candidates


def save_timeline_atomic(timeline_path: Path, timeline: dict[str, Any]) -> None:
    """Atomically persists timeline.json via a unique per-process sibling .tmp file and os.replace."""
    tmp_tl = timeline_path.parent / f".{timeline_path.stem}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp.json"
    try:
        with tmp_tl.open("w", encoding="utf-8") as f:
            json.dump(timeline, f, indent=2, ensure_ascii=False)
            f.write("\n")
        safe_atomic_replace(
            tmp_tl,
            timeline_path,
            max_retries=6,
            base_delay_sec=0.25,
            max_delay_sec=0.50,
            allow_versioned_fallback=False,
        )
    finally:
        if tmp_tl.exists():
            try:
                tmp_tl.unlink()
            except OSError:
                pass


def run_batch_mode(args: argparse.Namespace) -> int:
    from playwright.sync_api import sync_playwright

    timeline_path = Path(args.timeline).resolve()
    if not timeline_path.is_file():
        safe_log("ERR", f"Timeline JSON not found: {timeline_path}")
        return 2

    project_dir = Path(args.project_dir).resolve() if getattr(args, "project_dir", None) else timeline_path.parent
    motion_dir = project_dir / "media" / "motion"
    motion_dir.mkdir(parents=True, exist_ok=True)

    with timeline_path.open("r", encoding="utf-8-sig") as f:
        timeline = json.load(f)

    scenes = timeline.get("scenes")
    if not isinstance(scenes, list):
        safe_log("ERR", "timeline.json does not contain a valid 'scenes' array.")
        return 2

    studio_flow = timeline.get("studioFlow") if isinstance(timeline.get("studioFlow"), dict) else {}
    raw_transition = timeline.get("dissolveDurationSec")
    if raw_transition is None:
        raw_transition = studio_flow.get("transitionDurationSec", 1.0)
    try:
        transition_sec = max(0.0, float(raw_transition))
    except (TypeError, ValueError):
        transition_sec = 1.0

    # Collect target motion_graphic scenes
    targets: list[tuple[int, dict[str, Any]]] = []
    for idx, sc in enumerate(scenes):
        if not isinstance(sc, dict):
            continue
        if sc.get("mediaType") != "motion_graphic":
            continue
        if not matches_scene_filter(sc, idx + 1, args.scene_id):
            continue
        targets.append((idx, sc))

    if not targets:
        safe_log("INFO", "No matching motion_graphic scenes found in timeline.json.")
        return 0

    brand_pkg = timeline.get("brandPackaging") if isinstance(timeline.get("brandPackaging"), dict) else {}
    era_anchor = timeline.get("eraAnchor") if isinstance(timeline.get("eraAnchor"), dict) else {}
    explicit_project_theme = (
        getattr(args, "theme", None)
        or timeline.get("motionThemeId")
        or brand_pkg.get("motionThemeId")
        or studio_flow.get("motionThemeId")
    )
    if explicit_project_theme and str(explicit_project_theme).strip().lower() in MOTION_THEMES:
        project_theme_id = resolve_motion_theme(explicit_project_theme)["id"]
    else:
        project_theme_id = suggest_motion_theme_for_project(
            str(timeline.get("projectTitle") or timeline.get("title") or project_dir.name or ""),
            str(timeline.get("topic") or timeline.get("subtitle") or ""),
            str(era_anchor.get("eraName") or era_anchor.get("period") or timeline.get("era") or ""),
        )

    project_cultural_motif = resolve_cultural_motif(
        timeline.get("culturalMotif")
        or brand_pkg.get("culturalMotif")
        or studio_flow.get("culturalMotif")
        or DEFAULT_CULTURAL_MOTIF_ID
    )["id"]

    safe_log(
        "INFO",
        f"Found {len(targets)} motion_graphic scene(s) to process in {project_dir.name} (theme={project_theme_id}, motif={project_cultural_motif}).",
    )

    rendered_count = 0
    skipped_count = 0
    processed_results: list[dict[str, Any]] = []
    no_timeline_write = bool(getattr(args, "no_timeline_write", False))

    with sync_playwright() as p:
        browser: Any = None
        try:
            for idx, sc in targets:
                order_num = int(sc.get("orderNumber") or (idx + 1))
                motion_spec = sc.get("motionSpec")
                if not isinstance(motion_spec, dict):
                    motion_spec = {"template": "highlighter_doc", "data": {}}
                    sc["motionSpec"] = motion_spec

                custom_html_rel = motion_spec.get("customHtmlPath")
                template_name = str(motion_spec.get("template") or "highlighter_doc").strip()
                raw_data = motion_spec.get("data") if isinstance(motion_spec.get("data"), dict) else {}
                data = dict(raw_data)
                scene_theme_id = resolve_motion_theme(
                    motion_spec.get("themeId")
                    or data.get("motionThemeId")
                    or data.get("themeId")
                    or project_theme_id
                )["id"]
                if not data.get("culturalMotif"):
                    data["culturalMotif"] = project_cultural_motif
                # v4.0-A: Auto-recover scene's own real image if template expects an image and data.imagePath is empty
                if not data.get("imagePath") and not data.get("backgroundImage"):
                    for img_cand_key in ("motionBackdropImagePath", "backdropImagePath", "imagePath", "filename"):
                        raw_cand = str(sc.get(img_cand_key) or "").strip()
                        if raw_cand and Path(raw_cand).suffix.lower() in IMAGE_FILE_EXTS:
                            resolved_cand = resolve_local_image_path(raw_cand, [project_dir, project_dir / "media"])
                            if resolved_cand is not None:
                                data["imagePath"] = str(resolved_cand)
                                break

                # Provide non-visual scene narration context so living_photo / cinematic_scene can auto-match actors
                if not data.get("_sceneContextText"):
                    ctx_parts = [
                        str(sc.get("cleanTitle") or sc.get("title") or "").strip(),
                        str(sc.get("matchedExcerpt") or sc.get("transcriptSnippet") or "").strip(),
                    ]
                    ctx_text = " ".join(part for part in ctx_parts if part).strip()
                    if ctx_text:
                        data["_sceneContextText"] = ctx_text[:360]

                base_dur = float(sc.get("durationSec") or 5.0)
                is_last = idx == len(scenes) - 1
                if sc.get("renderDurationSec") is not None:
                    render_dur = max(0.5, float(sc["renderDurationSec"]))
                else:
                    render_dur = max(0.5, base_dur + (0.0 if is_last else transition_sec))

                token = sanitize_filename_token(
                    Path(custom_html_rel).stem if custom_html_rel else template_name
                )
                filename = f"{order_num:02d}_{token}.mp4"
                out_path = motion_dir / filename
                rel_path = f"media/motion/{filename}"

                existing_size = out_path.stat().st_size if out_path.is_file() else 0
                v5_sidecar = out_path.parent / f".{out_path.stem}.cv5.sha256"
                v5_cache_stale = False
                if existing_size > MIN_VALID_MP4_BYTES and not args.force and v5_sidecar.is_file() and custom_html_rel:
                    try:
                        cand_html_path = resolve_template_html(None, str(custom_html_rel), base_dir=project_dir)
                        cand_html_src = cand_html_path.read_text(encoding="utf-8-sig")
                        expected_hash, cand_is_v5 = compute_cinema_v5_cache_hash(
                            cand_html_src,
                            is_custom_html=True,
                            template_name=cand_html_path.name,
                            duration_sec=render_dur,
                            theme_id=scene_theme_id,
                        )
                        if cand_is_v5 and v5_sidecar.read_text(encoding="utf-8").strip() != expected_hash:
                            v5_cache_stale = True
                    except Exception:
                        v5_cache_stale = False

                if existing_size > MIN_VALID_MP4_BYTES and not args.force and not v5_cache_stale:
                    safe_log(
                        "INFO",
                        f"Scene #{order_num:02d}: valid MP4 exists ({rel_path}, {existing_size} B), skipping & linking (use --force to overwrite).",
                    )
                    skipped_count += 1
                else:
                    temp_inline_html: Path | None = None
                    is_custom_scene = bool(custom_html_rel)
                    if not custom_html_rel and template_name.lower().replace(".html", "") == "custom_html":
                        found_path, inline_html = locate_custom_html_source(
                            motion_spec, [project_dir, timeline_path.parent]
                        )
                        if found_path is not None:
                            custom_html_rel = str(found_path)
                            is_custom_scene = True
                        elif inline_html:
                            fd, tmp_name = tempfile.mkstemp(prefix="custom_html_inline_", suffix=".html")
                            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                                fh.write(inline_html)
                            temp_inline_html = Path(tmp_name)
                            custom_html_rel = str(temp_inline_html)
                            is_custom_scene = True
                        elif (disc := discover_custom_html_on_disk(project_dir, sc, order_num)) is not None:
                            custom_html_rel = str(disc)
                            is_custom_scene = True
                            safe_log("INFO", f"Scene #{order_num:02d}: custom_html diskte bulundu ({disc.name}).")
                        else:
                            has_img = scene_has_image(motion_spec, data)
                            template_name = "living_photo" if has_img else "parallax_stage"
                            safe_log(
                                "UYARI",
                                f"Scene #{order_num:02d}: custom_html için inline HTML ve htmlPath bulunamadı; "
                                f"güvenli yedek şablona ('{template_name}') düşülüyor.",
                            )
                    try:
                        html_path = resolve_template_html(
                            None if custom_html_rel else template_name,
                            str(custom_html_rel) if custom_html_rel else None,
                            base_dir=project_dir,
                        )
                    except FileNotFoundError as nf_err:
                        if not custom_html_rel:
                            raise
                        disc2 = discover_custom_html_on_disk(project_dir, sc, order_num)
                        if disc2 is not None:
                            custom_html_rel = str(disc2)
                            is_custom_scene = True
                            safe_log("INFO", f"Scene #{order_num:02d}: customHtmlPath bozuk; diskte bulunan '{disc2.name}' kullanılıyor.")
                            html_path = resolve_template_html(None, custom_html_rel, base_dir=project_dir)
                        else:
                            template_name = "living_photo" if scene_has_image(motion_spec, data) else "parallax_stage"
                            safe_log("UYARI", f"Scene #{order_num:02d}: {nf_err}; yedek '{template_name}' kullanılıyor.")
                            custom_html_rel = None
                            is_custom_scene = False
                            html_path = resolve_template_html(template_name, None)
                    if browser is None:
                        browser = launch_browser(p)
                    safe_log(
                        "INFO",
                        f"Scene #{order_num:02d}: rendering {html_path.name} ({render_dur:.2f}s -> {rel_path}, theme={scene_theme_id})...",
                    )
                    try:
                        render_res = render_html_to_mp4(
                            browser,
                            html_path,
                            data,
                            render_dur,
                            out_path,
                            is_custom_html=is_custom_scene,
                            search_dirs=[project_dir, project_dir / "media"],
                            extra_spec=motion_spec,
                            scene_id_hint=str(sc.get("id") or f"scene_{order_num}"),
                            theme_id=scene_theme_id,
                        )
                        actual_out = Path(str(render_res.get("outPath") or out_path)).resolve()
                        if actual_out.name != filename:
                            filename = actual_out.name
                            rel_path = f"media/motion/{filename}"
                        if is_custom_scene and html_path.is_file():
                            try:
                                rendered_src = html_path.read_text(encoding="utf-8-sig")
                                v5_hash, rendered_is_v5 = compute_cinema_v5_cache_hash(
                                    rendered_src,
                                    is_custom_html=True,
                                    template_name=html_path.name,
                                    duration_sec=render_dur,
                                    theme_id=scene_theme_id,
                                )
                                if rendered_is_v5:
                                    sidecar_out = actual_out.parent / f".{actual_out.stem}.cv5.sha256"
                                    sidecar_out.write_text(v5_hash + "\n", encoding="utf-8")
                            except Exception:
                                pass
                    finally:
                        if temp_inline_html is not None:
                            try:
                                temp_inline_html.unlink()
                            except OSError:
                                pass
                    rendered_count += 1

                # Sync scene metadata
                video_clips = [{"path": rel_path, "durationSec": round(render_dur, 2)}]
                motion_spec["renderedPath"] = rel_path
                sc["filename"] = rel_path
                sc["videoClips"] = video_clips
                sc["status"] = "ready"
                processed_results.append(
                    {
                        "id": sc.get("id"),
                        "orderNumber": order_num,
                        "template": template_name,
                        "renderedPath": rel_path,
                        "videoClips": video_clips,
                        "status": "ready",
                    }
                )
                if not no_timeline_write:
                    save_timeline_atomic(timeline_path, timeline)
        finally:
            if browser is not None:
                browser.close()

    if getattr(args, "result_json", None):
        result_path = Path(args.result_json).resolve()
        result_path.parent.mkdir(parents=True, exist_ok=True)
        save_timeline_atomic(
            result_path,
            {
                "ok": True,
                "renderedCount": rendered_count,
                "skippedCount": skipped_count,
                "renderedScenes": processed_results,
            },
        )

    safe_log(
        "OK",
        f"Processed {timeline_path.name} (rendered={rendered_count}, skipped={skipped_count}, timelineWrite={not no_timeline_write}).",
    )

    return 0


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Deterministic 1920x1080 30fps CFR Motion Graphic Engine v3 (Playwright + FFmpeg pipe)"
    )
    # Single mode
    parser.add_argument(
        "--template",
        type=str,
        default=None,
        help="Built-in template name (highlighter_doc, data_chart, timeline_bar, route_map, empire_map, cinematic_scene, annotated_photo, parallax_stage, split_compare, living_photo, brand_intro, brand_outro)",
    )
    parser.add_argument("--custom-html", type=str, default=None, help="Path to a custom single-file HTML motion graphic")
    parser.add_argument("--data", type=str, default=None, help="Path to JSON data file for the template")
    parser.add_argument("--data-json", type=str, default=None, help="Inline JSON string for the template")
    parser.add_argument("--base-dir", type=str, default=None, help="Optional base directory for resolving relative image paths")
    parser.add_argument("--duration", type=float, default=None, help="Output duration in seconds (single mode)")
    parser.add_argument("--out", type=str, default=None, help="Output MP4 file path (single mode)")

    # Batch project mode
    parser.add_argument("--timeline", type=str, default=None, help="Path to project timeline.json (batch mode)")
    parser.add_argument("--project-dir", type=str, default=None, help="Optional project root dir when --timeline points to an isolated temp snapshot")
    parser.add_argument("--scene-id", type=str, default=None, help="Optional scene id or orderNumber filter (batch mode)")
    parser.add_argument("--no-timeline-write", action="store_true", help="Do not mutate --timeline on disk (parallel worker safe mode)")
    parser.add_argument("--result-json", type=str, default=None, help="Optional isolated JSON path to write rendered scene metadata")
    parser.add_argument(
        "--theme",
        type=str,
        default=None,
        help="Motion Engine v6.1 broadcast theme ID (gold_obsidian, terracotta_sand, slate_silver, emerald_papyrus, royal_copper)",
    )
    parser.add_argument("--force", action="store_true", help="Re-render existing motion MP4 files in batch mode")
    return parser


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    try:
        if args.timeline:
            with WindowsRenderAwakeGuard():
                return run_batch_mode(args)

        if not args.out or args.duration is None or (not args.template and not args.custom_html):
            parser.error(
                "Provide either --timeline <timeline.json> OR (--template/--custom-html + --duration + --out)."
            )
        with WindowsRenderAwakeGuard():
            return run_single_mode(args)
    except Exception as exc:
        safe_log("ERR", f"{exc.__class__.__name__}: {exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
