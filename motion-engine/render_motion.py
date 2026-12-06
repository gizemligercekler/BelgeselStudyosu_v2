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
import json
import mimetypes
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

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

ENGINE_DIR = Path(__file__).resolve().parent
REPO_ROOT = ENGINE_DIR.parent
TEMPLATES_DIR = ENGINE_DIR / "templates"
BUILTIN_TEMPLATES = {
    "highlighter_doc",
    "data_chart",
    "timeline_bar",
    "route_map",
    "cinematic_scene",
    "annotated_photo",
    "parallax_stage",
    "split_compare",
    "living_photo",
}
CINEMA_ACTORS_JS_PATH = TEMPLATES_DIR / "cinema_actors.js"

IMAGE_FIELD_KEYS = (
    "imagePath",
    "backgroundImage",
    "leftImagePath",
    "rightImagePath",
)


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
) -> dict[str, Any]:
    """Deep-copies payload and embeds all supported local image paths as offline base64 data URIs."""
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

    primary_uri = embedded.get("imagePath") or embedded.get("backgroundImage") or ""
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
    return payload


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
        available = ", ".join(sorted(BUILTIN_TEMPLATES))
        raise FileNotFoundError(
            f"Template '{template_name}' not found at {html_path}. Available: {available}"
        )
    return html_path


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


def is_jpeg_uniform_solid(page: Any, jpg_bytes: bytes) -> bool:
    """Checks whether a rendered JPEG frame is completely uniform / single solid color (blank)."""
    if not jpg_bytes:
        return True
    b64 = base64.b64encode(jpg_bytes).decode("ascii")
    result = page.evaluate(
        """async (b64Str) => {
            return await new Promise((resolve) => {
                const img = new Image();
                img.onload = () => {
                    try {
                        const c = document.createElement('canvas');
                        c.width = 64;
                        c.height = 36;
                        const ctx = c.getContext('2d');
                        ctx.drawImage(img, 0, 0, 64, 36);
                        const data = ctx.getImageData(0, 0, 64, 36).data;
                        let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
                        let sumLuma = 0;
                        let sumLumaSq = 0;
                        const count = data.length / 4;
                        for (let i = 0; i < data.length; i += 4) {
                            const r = data[i], g = data[i + 1], b = data[i + 2];
                            if (r < minR) minR = r;
                            if (r > maxR) maxR = r;
                            if (g < minG) minG = g;
                            if (g > maxG) maxG = g;
                            if (b < minB) minB = b;
                            if (b > maxB) maxB = b;
                            const y = 0.299 * r + 0.587 * g + 0.114 * b;
                            sumLuma += y;
                            sumLumaSq += y * y;
                        }
                        const mean = sumLuma / count;
                        const variance = Math.max(0, (sumLumaSq / count) - mean * mean);
                        const stdDev = Math.sqrt(variance);
                        const maxRange = Math.max(maxR - minR, maxG - minG, maxB - minB);
                        resolve({ maxRange, stdDev });
                    } catch (_) {
                        resolve({ maxRange: 99, stdDev: 99 });
                    }
                };
                img.onerror = () => resolve({ maxRange: 0, stdDev: 0 });
                img.src = 'data:image/jpeg;base64,' + b64Str;
            });
        }""",
        b64,
    )
    if not isinstance(result, dict):
        return False
    max_range = float(result.get("maxRange", 99))
    std_dev = float(result.get("stdDev", 99))
    return max_range <= 6.0 and std_dev <= 1.8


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


def _render_html_to_mp4_core(
    browser: Any,
    html_path: Path,
    payload: dict[str, Any],
    duration_sec: float,
    out_path: Path,
    *,
    is_custom_html: bool = False,
) -> dict[str, Any]:
    """Core Playwright -> FFmpeg renderer. Raises on JS error or blank frame when `is_custom_html=True`."""
    if duration_sec <= 0:
        raise ValueError(f"Duration must be > 0, got {duration_sec}")

    total_frames = max(1, int(round(duration_sec * FPS)))
    out_path = out_path.resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = out_path.with_suffix(".tmp.mp4")
    if tmp_out.exists():
        try:
            tmp_out.unlink()
        except OSError:
            pass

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
        needs_inline_actors = is_custom_html or html_path.name.lower() == "living_photo.html"
        if needs_inline_actors:
            raw_html = html_path.read_text(encoding="utf-8-sig")
            if is_custom_html and "{{SCENE_IMAGE}}" in raw_html:
                scene_img_uri = str(payload.get("imageDataUri") or payload.get("backgroundImageDataUri") or "")
                raw_html = raw_html.replace("{{SCENE_IMAGE}}", scene_img_uri)
            injected_html = inject_cinema_actors_inline(raw_html)
            page.set_content(injected_html, wait_until="load", timeout=30_000)
            loaded_via_content = True

        if not loaded_via_content:
            file_url = html_path.resolve().as_uri()
            page.goto(file_url, wait_until="load", timeout=30_000)

        # Call optional initMotion(data) hook
        page.evaluate(
            """(d) => {
                if (typeof window.initMotion === 'function') {
                    window.initMotion(d);
                }
            }""",
            payload,
        )

        # Wait strictly for document.fonts.ready + every active <img> decode before frame 0
        img_stats = wait_for_fonts_and_images(page)
        if img_stats.get("failed", 0) > 0:
            safe_log(
                "WARN",
                f"{html_path.name}: {img_stats['failed']}/{img_stats['total']} <img> failed to decode; procedural fallback active.",
            )

        if is_custom_html and page_errors:
            raise RuntimeError(f"Custom HTML JS error on load: {page_errors[0]}")

        has_set_time = bool(page.evaluate("() => typeof window.setTime === 'function'"))
        if not has_set_time:
            safe_log(
                "WARN",
                f"window.setTime(t, duration) not defined in {html_path.name}; rendering static frames.",
            )

        # Probe custom_html at mid-duration for JS errors and uniform blank/solid-color frames
        if is_custom_html:
            probe_t = round(duration_sec * 0.45, 3)
            if has_set_time:
                page.evaluate("([t, d]) => window.setTime(t, d)", [probe_t, float(duration_sec)])
            if page_errors:
                raise RuntimeError(f"Custom HTML JS error during setTime({probe_t}): {page_errors[0]}")
            probe_jpg = page.screenshot(type="jpeg", quality=75, animations="disabled")
            if is_jpeg_uniform_solid(page, probe_jpg):
                # Double-check at 0.05s in case animation fades out early
                if has_set_time:
                    page.evaluate("([t, d]) => window.setTime(t, d)", [0.05, float(duration_sec)])
                probe_jpg_2 = page.screenshot(type="jpeg", quality=75, animations="disabled")
                if is_jpeg_uniform_solid(page, probe_jpg_2):
                    raise RuntimeError(
                        f"Custom HTML '{html_path.name}' produced uniform solid/blank frames."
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

        os.replace(tmp_out, out_path)
        elapsed = time.perf_counter() - t0
        fps_speed = total_frames / max(0.001, elapsed)
        safe_log(
            "OK",
            f"Rendered {out_path.name} ({total_frames} frames, {duration_sec:.2f}s) in {elapsed:.2f}s ({fps_speed:.1f} fps)",
        )
        return {
            "outPath": str(out_path),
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
        if tmp_out.exists():
            try:
                tmp_out.unlink()
            except OSError:
                pass
        raise
    finally:
        try:
            context.close()
        except Exception:
            pass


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
) -> dict[str, Any]:
    """
    Render a deterministic 1920x1080 30fps CFR MP4 from an HTML template using virtual time.
    Embeds local image paths safely and falls back to `parallax_stage` if `custom_html` fails.
    """
    dirs = list(search_dirs or [])
    for fallback_dir in (html_path.parent, out_path.parent, Path.cwd(), REPO_ROOT):
        if fallback_dir not in dirs:
            dirs.append(fallback_dir)

    payload = prepare_motion_payload(data, dirs, extra_spec=extra_spec)

    if not is_custom_html:
        return _render_html_to_mp4_core(
            browser,
            html_path,
            payload,
            duration_sec,
            out_path,
            is_custom_html=False,
        )

    try:
        return _render_html_to_mp4_core(
            browser,
            html_path,
            payload,
            duration_sec,
            out_path,
            is_custom_html=True,
        )
    except Exception as custom_err:
        safe_log(
            "WARN",
            f"custom_html '{html_path.name}' failed or produced blank frame ({custom_err}). "
            "Falling back automatically to built-in 'parallax_stage' template!",
        )
        fallback_html = (TEMPLATES_DIR / "parallax_stage.html").resolve()
        result = _render_html_to_mp4_core(
            browser,
            fallback_html,
            payload,
            duration_sec,
            out_path,
            is_custom_html=False,
        )
        result["fallbackTemplate"] = "parallax_stage"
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
    """Atomically persists timeline.json via a sibling .tmp file and os.replace."""
    tmp_tl = timeline_path.with_suffix(".tmp.json")
    with tmp_tl.open("w", encoding="utf-8") as f:
        json.dump(timeline, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp_tl, timeline_path)


def run_batch_mode(args: argparse.Namespace) -> int:
    from playwright.sync_api import sync_playwright

    timeline_path = Path(args.timeline).resolve()
    if not timeline_path.is_file():
        safe_log("ERR", f"Timeline JSON not found: {timeline_path}")
        return 2

    project_dir = timeline_path.parent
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

    safe_log("INFO", f"Found {len(targets)} motion_graphic scene(s) to process in {project_dir.name}.")

    rendered_count = 0
    skipped_count = 0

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
                data = motion_spec.get("data") if isinstance(motion_spec.get("data"), dict) else {}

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
                if existing_size > MIN_VALID_MP4_BYTES and not args.force:
                    safe_log(
                        "INFO",
                        f"Scene #{order_num:02d}: valid MP4 exists ({rel_path}, {existing_size} B), skipping & linking (use --force to overwrite).",
                    )
                    skipped_count += 1
                else:
                    html_path = resolve_template_html(
                        None if custom_html_rel else template_name,
                        str(custom_html_rel) if custom_html_rel else None,
                        base_dir=project_dir,
                    )
                    if browser is None:
                        browser = launch_browser(p)
                    safe_log(
                        "INFO",
                        f"Scene #{order_num:02d}: rendering {html_path.name} ({render_dur:.2f}s -> {rel_path})...",
                    )
                    render_html_to_mp4(
                        browser,
                        html_path,
                        data,
                        render_dur,
                        out_path,
                        is_custom_html=bool(custom_html_rel),
                        search_dirs=[project_dir, project_dir / "media"],
                        extra_spec=motion_spec,
                    )
                    rendered_count += 1

                # Sync scene metadata and IMMEDIATELY persist timeline.json atomically so progress survives interruptions
                motion_spec["renderedPath"] = rel_path
                sc["filename"] = rel_path
                sc["videoClips"] = [{"path": rel_path, "durationSec": round(render_dur, 2)}]
                sc["status"] = "ready"
                save_timeline_atomic(timeline_path, timeline)
        finally:
            if browser is not None:
                browser.close()

    safe_log(
        "OK",
        f"Updated {timeline_path.name} (rendered={rendered_count}, skipped={skipped_count}).",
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
        help="Built-in template name (highlighter_doc, data_chart, timeline_bar, route_map, cinematic_scene, annotated_photo, parallax_stage, split_compare, living_photo)",
    )
    parser.add_argument("--custom-html", type=str, default=None, help="Path to a custom single-file HTML motion graphic")
    parser.add_argument("--data", type=str, default=None, help="Path to JSON data file for the template")
    parser.add_argument("--data-json", type=str, default=None, help="Inline JSON string for the template")
    parser.add_argument("--base-dir", type=str, default=None, help="Optional base directory for resolving relative image paths")
    parser.add_argument("--duration", type=float, default=None, help="Output duration in seconds (single mode)")
    parser.add_argument("--out", type=str, default=None, help="Output MP4 file path (single mode)")

    # Batch project mode
    parser.add_argument("--timeline", type=str, default=None, help="Path to project timeline.json (batch mode)")
    parser.add_argument("--scene-id", type=str, default=None, help="Optional scene id or orderNumber filter (batch mode)")
    parser.add_argument("--force", action="store_true", help="Re-render existing motion MP4 files in batch mode")
    return parser


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    try:
        if args.timeline:
            return run_batch_mode(args)

        if not args.out or args.duration is None or (not args.template and not args.custom_html):
            parser.error(
                "Provide either --timeline <timeline.json> OR (--template/--custom-html + --duration + --out)."
            )
        return run_single_mode(args)
    except Exception as exc:
        safe_log("ERR", f"{exc.__class__.__name__}: {exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
