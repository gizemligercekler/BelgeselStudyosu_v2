#!/usr/bin/env python3
"""
BelgeselStudyosu v2 — Deterministic 1080p 30fps Motion Graphic Render Engine.

Renders offline HTML/SVG motion graphic templates (or custom single-file HTML)
at exact 1920x1080 30fps CFR using a virtual clock (`window.setTime(t, duration)`)
driven by headless Chromium (Playwright) piped directly in memory to FFmpeg
via `image2pipe` (mjpeg -> libx264 yuv420p +faststart). Zero screen recording,
zero temp PNG/JPG frames on disk, 100% frame-accurate.

CLI Modes:
  1) Single mode:
     python render_motion.py --template highlighter_doc --data data.json --duration 5.0 --out out.mp4
     python render_motion.py --custom-html custom.html --duration 5.0 --out out.mp4

  2) Batch project mode:
     python render_motion.py --timeline ../projects/<slug>/timeline.json [--scene-id <id>] [--force]
"""

from __future__ import annotations

import argparse
import json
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

ENGINE_DIR = Path(__file__).resolve().parent
TEMPLATES_DIR = ENGINE_DIR / "templates"
BUILTIN_TEMPLATES = {
    "highlighter_doc",
    "data_chart",
    "timeline_bar",
    "route_map",
    "cinematic_scene",
}


def safe_log(prefix: str, msg: str) -> None:
    text = f"[{prefix}] {msg}"
    try:
        print(text, flush=True)
    except UnicodeEncodeError:
        print(text.encode("ascii", errors="replace").decode("ascii"), flush=True)


def sanitize_filename_token(raw: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(raw or "motion")).strip("_").lower()
    return cleaned[:48] or "motion"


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


def resolve_template_html(template_name: str | None, custom_html: str | None, base_dir: Path | None = None) -> Path:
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


def render_html_to_mp4(
    browser: Any,
    html_path: Path,
    data: dict[str, Any] | None,
    duration_sec: float,
    out_path: Path,
) -> dict[str, Any]:
    """Render a deterministic 1920x1080 30fps CFR MP4 from an HTML template using virtual time."""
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

    payload = data if isinstance(data, dict) else {}
    init_js = f"window.__MOTION_DATA__ = {json.dumps(payload, ensure_ascii=False)};"
    page.add_init_script(init_js)

    proc: subprocess.Popen[bytes] | None = None
    try:
        file_url = html_path.resolve().as_uri()
        page.goto(file_url, wait_until="load", timeout=30_000)

        # Call optional initMotion(data) hook and wait for fonts/layout
        page.evaluate(
            """(d) => {
                if (typeof window.initMotion === 'function') {
                    window.initMotion(d);
                }
                return document.fonts ? document.fonts.ready : Promise.resolve();
            }""",
            payload,
        )

        has_set_time = bool(page.evaluate("() => typeof window.setTime === 'function'"))
        if not has_set_time:
            safe_log(
                "WARN",
                f"window.setTime(t, duration) not defined in {html_path.name}; rendering static frames.",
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


def run_single_mode(args: argparse.Namespace) -> int:
    from playwright.sync_api import sync_playwright

    data: dict[str, Any] = {}
    if args.data:
        data_path = Path(args.data).resolve()
        if not data_path.is_file():
            safe_log("ERR", f"Data JSON file not found: {data_path}")
            return 2
        with data_path.open("r", encoding="utf-8-sig") as f:
            loaded = json.load(f)
            if isinstance(loaded, dict):
                data = loaded
    elif args.data_json:
        loaded = json.loads(args.data_json)
        if isinstance(loaded, dict):
            data = loaded

    html_path = resolve_template_html(args.template, args.custom_html)
    out_path = Path(args.out).resolve()
    duration_sec = float(args.duration)

    with sync_playwright() as p:
        browser = launch_browser(p)
        try:
            render_html_to_mp4(browser, html_path, data, duration_sec, out_path)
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
                    render_html_to_mp4(browser, html_path, data, render_dur, out_path)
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
        description="Deterministic 1920x1080 30fps CFR Motion Graphic Engine (Playwright + FFmpeg pipe)"
    )
    # Single mode
    parser.add_argument("--template", type=str, default=None, help="Built-in template name (highlighter_doc, data_chart, timeline_bar, route_map)")
    parser.add_argument("--custom-html", type=str, default=None, help="Path to a custom single-file HTML motion graphic")
    parser.add_argument("--data", type=str, default=None, help="Path to JSON data file for the template")
    parser.add_argument("--data-json", type=str, default=None, help="Inline JSON string for the template")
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
