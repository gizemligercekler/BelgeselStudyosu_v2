#!/usr/bin/env python3
"""
BelgeselStudyosu v4.1-B — Transparent RGBA Viral Red-White YouTube CTA Overlay Renderer & Smart Cache.

Renders `motion-engine/templates/youtube_cta_overlay.html` via Playwright Chromium with
`omit_background=True` (32-bit PNG pipe) into lossless alpha-channel 1920x1080 30fps CFR
`.mov` files (`qtrle` argb by default, or `prores_ks` 4444 yuva444p10le).

Smart Cache (`brand-assets/cta-cache/`):
  - Keys every rendered variant by SHA-256 of:
      template version (`v4.1-B`) + template HTML hash + logo bytes hash + channelName + farewellText + codec
  - When all requested variants already exist in cache, returns them in ~0.0s without
    ever launching Chromium!

CLI usage:
  python motion-engine/render_cta_overlays.py
  python motion-engine/render_cta_overlays.py --variants early_like,closing_farewell --cache-dir %TEMP%\\cta_test --json
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

# Ensure UTF-8 safe console output on Windows
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

ENGINE_DIR = Path(__file__).resolve().parent
REPO_ROOT = ENGINE_DIR.parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

import render_motion  # noqa: E402

CTA_TEMPLATE_VERSION = "v4.1-B"
CTA_TEMPLATE_PATH = ENGINE_DIR / "templates" / "youtube_cta_overlay.html"
CUSTOM_CTA_TEMPLATE_VERSION = "v5.2.20"
CTA_CUSTOM_CACHE_VERSION = CUSTOM_CTA_TEMPLATE_VERSION
CTA_CACHE_VERSION = CUSTOM_CTA_TEMPLATE_VERSION
CUSTOM_CTA_TEMPLATE_PATH = ENGINE_DIR / "templates" / "youtube_cta_custom.html"
CUSTOM_CTA_VARIANTS: tuple[str, ...] = (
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
CUSTOM_CHANNEL_BRANDED_VARIANTS: frozenset[str] = frozenset({
    "subscribe_bell",
    "triple_engage",
    "minimal_badge",
    "subscribe_like_pair",
    "hype_subscribe_bar",
})
GENERIC_CTA_CHANNEL_PLACEHOLDERS: frozenset[str] = frozenset({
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
})
BRAND_CHANNEL_NAME_KEYS: tuple[str, ...] = (
    "channelName",
    "channel_name",
    "brandName",
    "brand_name",
    "channelTitle",
    "introTitle",
    "name",
    "title",
)
BRAND_CHANNEL_NAME_STRICT_KEYS: tuple[str, ...] = (
    "channelName",
    "channel_name",
    "brandName",
    "brand_name",
    "channelTitle",
    "introTitle",
)
DEFAULT_BRAND_DIR = REPO_ROOT / "brand-assets"
DEFAULT_CTA_CACHE_DIR = DEFAULT_BRAND_DIR / "cta-cache"
DEFAULT_STUDIO_DEFAULTS_PATH = REPO_ROOT / "belgeselci" / "studio-defaults.json"

DEFAULT_CHANNEL_NAME = "Belgesel Kanalı"
DEFAULT_FAREWELL_TEXT = "Bir sonraki bölümde görüşmek üzere"
DEFAULT_CTA_CODEC = "qtrle"
MIN_VALID_ALPHA_MOV_BYTES = 25_000

CTA_VARIANT_DURATIONS: dict[str, float] = {
    "early_like": 7.0,
    "mid_subscribe": 8.5,
    "closing_farewell": 9.0,
}

CTA_VARIANT_ORDER: tuple[str, ...] = (
    "early_like",
    "mid_subscribe",
    "closing_farewell",
)


def _read_json_safe(path: Path) -> dict[str, Any]:
    if not path or not path.is_file():
        return {}
    try:
        raw = path.read_text(encoding="utf-8-sig")
        if not raw.strip():
            return {}
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _sha256_file(path: Path | None) -> str:
    if path is None or not path.is_file():
        return "none"
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _normalize_placeholder_key(value: str | None) -> str:
    s = str(value or "").strip().lower()
    for src, dst in (("ı", "i"), ("İ", "i"), ("ğ", "g"), ("ü", "u"), ("ş", "s"), ("ö", "o"), ("ç", "c")):
        s = s.replace(src, dst)
    return " ".join(s.replace("_", " ").replace("-", " ").split())


def is_generic_cta_channel_placeholder(value: str | None) -> bool:
    raw = str(value or "").strip()
    if not raw:
        return False
    return _normalize_placeholder_key(raw) in GENERIC_CTA_CHANNEL_PLACEHOLDERS


def is_valid_real_cta_channel_name(value: str | None) -> bool:
    """
    v5.2.20: Single-character broken drafts (e.g. 'S') and generic placeholders
    are NEVER treated as a real channel name.
    """
    clean = str(value or "").strip()
    if len(clean) < 2:
        return False
    return not is_generic_cta_channel_placeholder(clean)


def resolve_custom_cta_channel_name(
    channel_name: str | None,
    fallback: str = DEFAULT_CHANNEL_NAME,
) -> str:
    clean = str(channel_name or "").strip()
    if is_valid_real_cta_channel_name(clean):
        return clean
    return fallback


def _file_fingerprint(path: Path | None) -> dict[str, Any]:
    if path is None or not path.is_file():
        return {"sha256": "none", "size": 0, "mtimeNs": 0}
    try:
        st = path.stat()
        return {
            "sha256": _sha256_file(path),
            "size": int(st.st_size),
            "mtimeNs": int(getattr(st, "st_mtime_ns", int(st.st_mtime * 1_000_000_000))),
        }
    except OSError:
        return {"sha256": "none", "size": 0, "mtimeNs": 0}


def _extract_channel_name_from_dict(
    data: dict[str, Any] | None,
    *,
    include_title_name: bool = True,
) -> str:
    if not isinstance(data, dict):
        return ""
    keys = BRAND_CHANNEL_NAME_KEYS if include_title_name else BRAND_CHANNEL_NAME_STRICT_KEYS
    for key in keys:
        val = data.get(key)
        if isinstance(val, str):
            clean = val.strip()[:80]
            if is_valid_real_cta_channel_name(clean):
                return clean
    for nested_key in ("brandPackaging", "brand", "settings"):
        nested = data.get(nested_key)
        if isinstance(nested, dict):
            found = _extract_channel_name_from_dict(nested, include_title_name=False)
            if found:
                return found
    return ""


def _read_dir_brand_channel_name(target_dir: Path | None) -> str:
    if target_dir is None:
        return ""
    for fname in ("brand_config.json", "brand.json", "brand_settings.json"):
        cfg = _read_json_safe(target_dir / fname)
        found = _extract_channel_name_from_dict(cfg, include_title_name=True)
        if found:
            return found
    return ""


def resolve_brand_cta_settings(
    *,
    project_dir: Path | str | None = None,
    brand_dir: Path | None = None,
    studio_defaults_path: Path | None = None,
    channel_name_override: str | None = None,
    logo_path_override: Path | str | None = None,
    farewell_text_override: str | None = None,
) -> dict[str, Any]:
    """
    v5.2.20: Dynamically resolves project-isolated channelName, channel logo path,
    and farewellText with strict project-first priority and >=2-char real-name guard:
      1. Active project brand files (`projects/<slug>/brand_config.json`, `brand.json`, `brand_settings.json`)
         (len >= 2, non-generic — ALWAYS wins over stale/single-char global or override values!)
      2. Explicit valid `channel_name_override` (len >= 2, non-generic; never overrides valid project brand_config)
      3. Global brand files (`brand-assets/brand_config.json`, `brand.json`, `brand_settings.json`) (len >= 2, non-generic)
      4. `belgeselci/studio-defaults.json` (len >= 2, non-generic)
      5. Project `timeline.json` (`brandPackaging` / root channel keys, len >= 2, non-generic)
      6. Last-resort fallback `DEFAULT_CHANNEL_NAME` ("Belgesel Kanalı")
    """
    eff_project_dir = Path(project_dir).resolve() if project_dir else None
    eff_brand_dir = Path(brand_dir).resolve() if brand_dir else DEFAULT_BRAND_DIR
    eff_defaults_path = (
        Path(studio_defaults_path).resolve()
        if studio_defaults_path
        else DEFAULT_STUDIO_DEFAULTS_PATH
    )

    proj_brand_cfg = (
        _read_json_safe(eff_project_dir / "brand_config.json")
        if eff_project_dir is not None
        else {}
    )
    proj_timeline_cfg = (
        _read_json_safe(eff_project_dir / "timeline.json")
        if eff_project_dir is not None
        else {}
    )
    brand_cfg = _read_json_safe(eff_brand_dir / "brand_config.json")
    studio_defaults = _read_json_safe(eff_defaults_path)

    project_brand_channel = _read_dir_brand_channel_name(eff_project_dir)
    channel_candidates = (
        project_brand_channel,
        channel_name_override,
        _read_dir_brand_channel_name(eff_brand_dir),
        _extract_channel_name_from_dict(studio_defaults, include_title_name=False),
        _extract_channel_name_from_dict(proj_timeline_cfg, include_title_name=False),
    )
    channel_name = DEFAULT_CHANNEL_NAME
    for cand in channel_candidates:
        clean = str(cand or "").strip()
        if is_valid_real_cta_channel_name(clean):
            channel_name = clean
            break

    farewell_text = (
        str(farewell_text_override or "").strip()
        or str(proj_brand_cfg.get("ctaFarewellText") or "").strip()
        or str(brand_cfg.get("ctaFarewellText") or "").strip()
        or str(studio_defaults.get("ctaFarewellText") or "").strip()
        or DEFAULT_FAREWELL_TEXT
    )

    logo_path: Path | None = None
    logo_candidates: list[Path] = []
    if logo_path_override:
        p = Path(str(logo_path_override).strip())
        if p.is_absolute():
            logo_candidates.append(p)
        else:
            if eff_project_dir is not None:
                logo_candidates.append(eff_project_dir / p)
            logo_candidates.append(eff_brand_dir / p)

    if eff_project_dir is not None:
        raw_proj_logo = str(proj_brand_cfg.get("logoFilename") or "").strip()
        if raw_proj_logo:
            p = Path(raw_proj_logo)
            logo_candidates.append(p if p.is_absolute() else eff_project_dir / p)
            logo_candidates.append(eff_brand_dir / p.name)
        for sub_dir in (eff_project_dir, eff_project_dir / "brand", eff_project_dir / "media"):
            for fallback_name in ("channel_logo.png", "channel_logo.webp", "channel_logo.jpg", "channel_logo.jpeg", "logo.png"):
                logo_candidates.append(sub_dir / fallback_name)

    raw_cfg_logo = str(brand_cfg.get("logoFilename") or "").strip()
    if raw_cfg_logo:
        p = Path(raw_cfg_logo)
        logo_candidates.append(p if p.is_absolute() else eff_brand_dir / p)
    for fallback_name in ("channel_logo.png", "channel_logo.webp", "channel_logo.jpg", "channel_logo.jpeg", "logo.png"):
        logo_candidates.append(eff_brand_dir / fallback_name)

    for cand in logo_candidates:
        try:
            if cand.is_file() and cand.stat().st_size > 0:
                logo_path = cand.resolve()
                break
        except OSError:
            continue

    return {
        "channelName": channel_name,
        "farewellText": farewell_text,
        "logoPath": logo_path,
        "brandDir": eff_brand_dir,
        "projectDir": eff_project_dir,
    }


def compute_cta_cache_key(
    *,
    channel_name: str,
    farewell_text: str,
    logo_path: Path | None,
    template_path: Path = CTA_TEMPLATE_PATH,
    template_version: str = CTA_TEMPLATE_VERSION,
    codec: str = DEFAULT_CTA_CODEC,
) -> str:
    """Computes a deterministic 16-char SHA-256 cache key for the brand CTA overlay set."""
    logo_hash = _sha256_file(logo_path)
    tpl_hash = _sha256_file(template_path)
    raw_spec = json.dumps(
        {
            "version": template_version,
            "templateSha256": tpl_hash,
            "logoSha256": logo_hash,
            "channelName": channel_name.strip(),
            "farewellText": farewell_text.strip(),
            "codec": codec.strip().lower(),
        },
        ensure_ascii=False,
        sort_keys=True,
    )
    return hashlib.sha256(raw_spec.encode("utf-8")).hexdigest()[:16]


def get_cta_cache_path(
    cache_dir: Path,
    variant: str,
    cache_key: str,
) -> Path:
    safe_var = render_motion.sanitize_filename_token(variant)
    return Path(cache_dir).resolve() / f"cta_{safe_var}_{cache_key}.mov"


def _build_alpha_ffmpeg_cmd(
    ffmpeg_bin: str,
    fps: int,
    out_path: Path,
    codec: str = DEFAULT_CTA_CODEC,
) -> list[str]:
    norm_codec = str(codec or DEFAULT_CTA_CODEC).strip().lower()
    base = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "-r",
        str(fps),
        "-i",
        "-",
    ]
    if norm_codec in ("prores", "prores_ks", "prores4444"):
        enc = [
            "-c:v",
            "prores_ks",
            "-profile:v",
            "4444",
            "-pix_fmt",
            "yuva444p10le",
            "-alpha_bits",
            "16",
            "-vendor",
            "apl0",
        ]
    else:
        # qtrle (QuickTime Animation RLE) — 100% lossless 32-bit ARGB, ultra-fast encode/decode & tiny sparse UI files
        enc = [
            "-c:v",
            "qtrle",
            "-pix_fmt",
            "argb",
        ]
    return [
        *base,
        *enc,
        "-r",
        str(fps),
        "-vsync",
        "cfr",
        str(out_path),
    ]


def render_cta_variant_rgba(
    browser: Any,
    *,
    variant: str,
    out_path: Path,
    channel_name: str = DEFAULT_CHANNEL_NAME,
    farewell_text: str = DEFAULT_FAREWELL_TEXT,
    logo_path: Path | None = None,
    duration_sec: float | None = None,
    fps: int = render_motion.FPS,
    codec: str = DEFAULT_CTA_CODEC,
    template_path: Path = CTA_TEMPLATE_PATH,
    ffmpeg_bin: str | None = None,
) -> dict[str, Any]:
    """
    Renders a single `youtube_cta_overlay.html` variant into a 1920x1080 30fps CFR
    transparent RGBA `.mov` using Playwright `omit_background=True` PNG pipe.
    """
    norm_variant = str(variant or "early_like").strip().lower()
    if norm_variant not in CTA_VARIANT_DURATIONS:
        raise ValueError(f"Unsupported CTA variant: {variant!r}")

    eff_dur = float(duration_sec) if (duration_sec and duration_sec > 0) else CTA_VARIANT_DURATIONS[norm_variant]
    eff_fps = max(1, int(fps))
    total_frames = max(1, int(round(eff_dur * eff_fps)))
    eff_ffmpeg = ffmpeg_bin or shutil.which("ffmpeg")
    if not eff_ffmpeg:
        raise RuntimeError("FFmpeg not found in PATH; cannot encode RGBA CTA overlay.")
    if not template_path.is_file():
        raise FileNotFoundError(f"CTA template not found: {template_path}")

    search_dirs = [template_path.parent, DEFAULT_BRAND_DIR, REPO_ROOT]
    if logo_path is not None:
        search_dirs.insert(0, Path(logo_path).resolve().parent)

    logo_data_uri = (
        render_motion.encode_image_to_data_uri(str(logo_path), search_dirs, "logoPath")
        if logo_path is not None
        else ""
    )

    payload: dict[str, Any] = {
        "variant": norm_variant,
        "durationSec": eff_dur,
        "channelName": str(channel_name or DEFAULT_CHANNEL_NAME).strip() or DEFAULT_CHANNEL_NAME,
        "farewellText": str(farewell_text or DEFAULT_FAREWELL_TEXT).strip() or DEFAULT_FAREWELL_TEXT,
        "logoPath": logo_data_uri,
        "imageDataUri": logo_data_uri,
    }

    out_path = Path(out_path).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix=f"cta_rgba_{norm_variant}_"))
    tmp_out = tmp_dir / f"{out_path.stem}.mov"

    ffmpeg_cmd = _build_alpha_ffmpeg_cmd(eff_ffmpeg, eff_fps, tmp_out, codec=codec)

    t0 = time.perf_counter()
    context = browser.new_context(
        viewport={"width": render_motion.WIDTH, "height": render_motion.HEIGHT},
        device_scale_factor=1,
    )
    page = context.new_page()
    page_errors: list[str] = []
    page.on("pageerror", lambda err: page_errors.append(str(err)))
    page.add_init_script(f"window.__MOTION_DATA__ = {json.dumps(payload, ensure_ascii=False)};")

    proc: subprocess.Popen[bytes] | None = None
    try:
        raw_html = template_path.read_text(encoding="utf-8-sig")
        raw_html = raw_html.replace("{{SCENE_IMAGE}}", logo_data_uri)
        page.set_content(raw_html, wait_until="load", timeout=30_000)

        page.evaluate(
            """(d) => {
                if (typeof window.initMotion === 'function') {
                    window.initMotion(d);
                }
            }""",
            payload,
        )

        render_motion.wait_for_fonts_and_images(page)

        if logo_data_uri and norm_variant == "mid_subscribe":
            page.wait_for_function(
                """() => {
                    const img = document.getElementById('channelLogoImg');
                    return Boolean(img && img.complete && img.naturalWidth > 0 && window.__CTA_LOGO_READY__ !== false);
                }""",
                timeout=12_000,
            )

        if page_errors:
            raise RuntimeError(f"CTA overlay JS error on init: {page_errors[0]}")

        proc = subprocess.Popen(
            ffmpeg_cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        assert proc.stdin is not None

        for frame_idx in range(total_frames):
            t_sec = frame_idx / float(eff_fps)
            page.evaluate("([t, d]) => window.setTime(t, d)", [t_sec, eff_dur])
            if page_errors:
                raise RuntimeError(f"CTA overlay JS error at frame {frame_idx}: {page_errors[0]}")
            png_bytes = page.screenshot(
                type="png",
                omit_background=True,
                animations="disabled",
            )
            proc.stdin.write(png_bytes)

        proc.stdin.close()
        stderr_bytes = proc.stderr.read() if proc.stderr else b""
        if proc.stderr:
            proc.stderr.close()
        ret_code = proc.wait()
        if ret_code != 0:
            err_msg = stderr_bytes.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"FFmpeg RGBA CTA encode failed ({ret_code}): {err_msg}")

        if not tmp_out.is_file() or tmp_out.stat().st_size == 0:
            raise RuntimeError(f"FFmpeg produced empty RGBA MOV: {tmp_out}")

        final_out = render_motion.safe_atomic_replace(
            tmp_out,
            out_path,
            max_retries=6,
            base_delay_sec=0.25,
            max_delay_sec=0.50,
            allow_versioned_fallback=False,
        )
        elapsed = time.perf_counter() - t0
        render_motion.safe_log(
            "CTA-RGBA",
            f"Rendered {norm_variant} -> {final_out.name} ({total_frames} frames, {eff_dur:.2f}s, {codec}) in {elapsed:.2f}s",
        )
        return {
            "variant": norm_variant,
            "path": str(final_out),
            "frames": total_frames,
            "durationSec": round(eff_dur, 3),
            "elapsedSec": round(elapsed, 2),
            "cached": False,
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
        raise
    finally:
        try:
            context.close()
        except Exception:
            pass
        shutil.rmtree(tmp_dir, ignore_errors=True)


def ensure_cta_overlays(
    *,
    variants: list[str] | tuple[str, ...] = CTA_VARIANT_ORDER,
    cache_dir: Path | None = None,
    project_dir: Path | str | None = None,
    brand_dir: Path | None = None,
    studio_defaults_path: Path | None = None,
    channel_name: str | None = None,
    logo_path: Path | str | None = None,
    farewell_text: str | None = None,
    fps: int = render_motion.FPS,
    codec: str = DEFAULT_CTA_CODEC,
    force: bool = False,
    ffmpeg_bin: str | None = None,
) -> dict[str, dict[str, Any]]:
    """
    Ensures requested RGBA CTA overlay `.mov` files exist in `cache_dir` (default:
    `brand-assets/cta-cache/`). Reuses valid cached files in 0s without launching Playwright.
    Returns mapping `{variant: {variant, path, durationSec, cached, cacheKey, ...}}`.
    """
    norm_variants: list[str] = []
    for v in variants:
        vv = str(v or "").strip().lower()
        if vv in CTA_VARIANT_DURATIONS and vv not in norm_variants:
            norm_variants.append(vv)
    if not norm_variants:
        return {}

    settings = resolve_brand_cta_settings(
        project_dir=project_dir,
        brand_dir=brand_dir,
        studio_defaults_path=studio_defaults_path,
        channel_name_override=channel_name,
        logo_path_override=logo_path,
        farewell_text_override=farewell_text,
    )
    eff_cache_dir = Path(cache_dir).resolve() if cache_dir else DEFAULT_CTA_CACHE_DIR
    eff_cache_dir.mkdir(parents=True, exist_ok=True)

    cache_key = compute_cta_cache_key(
        channel_name=settings["channelName"],
        farewell_text=settings["farewellText"],
        logo_path=settings["logoPath"],
        template_path=CTA_TEMPLATE_PATH,
        template_version=CTA_TEMPLATE_VERSION,
        codec=codec,
    )

    results: dict[str, dict[str, Any]] = {}
    missing_variants: list[str] = []
    for v in norm_variants:
        target = get_cta_cache_path(eff_cache_dir, v, cache_key)
        if (not force) and target.is_file() and target.stat().st_size >= MIN_VALID_ALPHA_MOV_BYTES:
            results[v] = {
                "variant": v,
                "path": str(target),
                "durationSec": CTA_VARIANT_DURATIONS[v],
                "frames": int(round(CTA_VARIANT_DURATIONS[v] * max(1, int(fps)))),
                "elapsedSec": 0.0,
                "cached": True,
                "cacheKey": cache_key,
            }
        else:
            missing_variants.append(v)

    if not missing_variants:
        render_motion.safe_log(
            "CTA-CACHE",
            f"Reused {len(results)} cached RGBA overlay(s) (key={cache_key}) in 0.00s.",
        )
        return results

    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = render_motion.launch_browser(p)
        try:
            for v in missing_variants:
                target = get_cta_cache_path(eff_cache_dir, v, cache_key)
                info = render_cta_variant_rgba(
                    browser,
                    variant=v,
                    out_path=target,
                    channel_name=settings["channelName"],
                    farewell_text=settings["farewellText"],
                    logo_path=settings["logoPath"],
                    duration_sec=CTA_VARIANT_DURATIONS[v],
                    fps=fps,
                    codec=codec,
                    template_path=CTA_TEMPLATE_PATH,
                    ffmpeg_bin=ffmpeg_bin,
                )
                info["cacheKey"] = cache_key
                results[v] = info
        finally:
            browser.close()

    return results


CTA_ANCHOR_ALIASES: dict[str, str] = {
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


def normalize_cta_anchor(raw: Any) -> str:
    """Normalizes English/Turkish/hyphenated/underscore CTA anchor names to canonical snake_case."""
    if not isinstance(raw, str):
        return ""
    s = raw.strip().lower()
    for src, dst in (("ı", "i"), ("İ", "i"), ("ğ", "g"), ("ü", "u"), ("ş", "s"), ("ö", "o"), ("ç", "c")):
        s = s.replace(src, dst)
    s = "_".join(s.replace("-", " ").split())
    s = "".join(ch for ch in s if ch.isalnum() or ch == "_")
    return CTA_ANCHOR_ALIASES.get(s, "")


def _pick_first_float(plan: dict[str, Any], keys: tuple[str, ...]) -> float | None:
    for key in keys:
        val = plan.get(key)
        if val is None or val == "":
            continue
        try:
            f = float(val)
            if f == f and f not in (float("inf"), float("-inf")):
                return f
        except (TypeError, ValueError):
            continue
    return None


def normalize_custom_cta_position(plan: dict[str, Any]) -> dict[str, Any]:
    """
    v5.2.6-posfix: Single-source-of-truth position & scale normalizer for custom CTA plans.
    Accepts `anchor`, `position`, `placement`, `pos`, `region`, `align` (including hyphenated
    forms like `bottom-right` and Turkish labels) + `customXPercent`/`customX`/`xPct`,
    `customYPercent`/`customY`/`yPct`, `scale`, and legacy `overlayX`/`overlayY`.
    """
    raw_anchor = ""
    for key in ("anchor", "position", "placement", "pos", "region", "align"):
        cand = normalize_cta_anchor(plan.get(key))
        if cand:
            raw_anchor = cand
            break

    custom_x = _pick_first_float(
        plan,
        ("customXPercent", "customX", "xPct", "xPercent", "custom_x_percent", "custom_x", "x_pct"),
    )
    custom_y = _pick_first_float(
        plan,
        ("customYPercent", "customY", "yPct", "yPercent", "custom_y_percent", "custom_y", "y_pct"),
    )
    ov_x = _pick_first_float(plan, ("overlayX", "overlay_x"))
    ov_y = _pick_first_float(plan, ("overlayY", "overlay_y"))
    raw_scale = _pick_first_float(plan, ("scale", "ctaScale"))
    scale = round(max(0.6, min(1.5, raw_scale if raw_scale is not None else 1.0)), 2)

    has_explicit_anchor = bool(raw_anchor)
    eff_anchor = raw_anchor
    if not eff_anchor:
        if custom_x is not None or custom_y is not None:
            eff_anchor = "custom"
            has_explicit_anchor = True
        elif ov_x is None or ov_y is None:
            eff_anchor = "bottom_right"

    clamped_cx = round(max(0.0, min(100.0, custom_x)), 2) if custom_x is not None else None
    clamped_cy = round(max(0.0, min(100.0, custom_y)), 2) if custom_y is not None else None
    if eff_anchor == "custom":
        if clamped_cx is None:
            clamped_cx = 80.0
        if clamped_cy is None:
            clamped_cy = 84.0

    return {
        "anchor": eff_anchor,
        "hasExplicitAnchor": has_explicit_anchor,
        "customXPercent": clamped_cx,
        "customYPercent": clamped_cy,
        "overlayX": int(round(ov_x)) if ov_x is not None else None,
        "overlayY": int(round(ov_y)) if ov_y is not None else None,
        "scale": scale,
    }


def build_custom_cta_payload(
    *,
    plan: dict[str, Any],
    channel_name: str = DEFAULT_CHANNEL_NAME,
    logo_path: Path | None = None,
    template_path: Path = CUSTOM_CTA_TEMPLATE_PATH,
) -> dict[str, Any]:
    """
    v5.2.6-posfix: Builds the deterministic Playwright initMotion payload for `youtube_cta_custom.html`,
    preserving exact 1:1 WYSIWYG position (`anchor`/`position`, `customXPercent`, `customYPercent`,
    `overlayX`, `overlayY`, `scale`), automatically replacing empty or legacy generic placeholder
    titles with the active project's real channel name, and embedding the local logo as a zero-network
    base64 data URI when available.
    """
    norm_variant = str(plan.get("variant") or plan.get("variantId") or "subscribe_bell").strip().lower()
    if norm_variant not in CUSTOM_CTA_VARIANTS:
        norm_variant = "subscribe_bell"
    eff_dur = max(3.0, min(15.0, float(plan.get("durationSec", 6.0))))
    raw_plan_channel = str(plan.get("channelName") or "").strip()
    resolved_channel = (
        raw_plan_channel
        if is_valid_real_cta_channel_name(raw_plan_channel)
        else resolve_custom_cta_channel_name(channel_name, DEFAULT_CHANNEL_NAME)
    )
    pos = normalize_custom_cta_position(plan)

    raw_custom_title = str(plan.get("customTitle") or "").strip()
    if is_valid_real_cta_channel_name(raw_custom_title):
        effective_custom_title = raw_custom_title
    else:
        effective_custom_title = ""

    logo_data_uri = ""
    if logo_path is not None:
        lp = Path(logo_path)
        if lp.is_file() and lp.stat().st_size > 0:
            search_dirs = [lp.resolve().parent, template_path.parent, DEFAULT_BRAND_DIR, REPO_ROOT]
            logo_data_uri = render_motion.encode_image_to_data_uri(
                str(lp.resolve()),
                search_dirs,
                "logoPath",
            )

    payload: dict[str, Any] = {
        "variant": norm_variant,
        "durationSec": eff_dur,
        "scale": pos["scale"],
        "customTitle": effective_custom_title,
        "customSubtitle": str(plan.get("customSubtitle") or "").strip(),
        "channelName": resolved_channel,
        "logoDataUri": logo_data_uri,
        "logoPath": logo_data_uri,
        "imageDataUri": logo_data_uri,
    }
    if pos["anchor"]:
        payload["anchor"] = pos["anchor"]
        payload["position"] = pos["anchor"]
    if pos["customXPercent"] is not None:
        payload["customXPercent"] = pos["customXPercent"]
        payload["customX"] = pos["customXPercent"]
    if pos["customYPercent"] is not None:
        payload["customYPercent"] = pos["customYPercent"]
        payload["customY"] = pos["customYPercent"]
    if pos["overlayX"] is not None:
        payload["overlayX"] = pos["overlayX"]
    if pos["overlayY"] is not None:
        payload["overlayY"] = pos["overlayY"]
    return payload


def compute_custom_cta_cache_key(
    *,
    plan: dict[str, Any],
    channel_name: str,
    logo_path: Path | None = None,
    codec: str = DEFAULT_CTA_CODEC,
    template_path: Path = CUSTOM_CTA_TEMPLATE_PATH,
) -> str:
    """
    v5.2.20: Computes a deterministic 16-char SHA-256 cache key for a custom CTA placement,
    incorporating template version bump (`v5.2.20`), full normalized position (`anchor`,
    `customXPercent`, `customYPercent`, `overlayX`, `overlayY`, `scale`), variant, channelName,
    customTitle/customSubtitle, and logo file fingerprint (`sha256`, `size`, `mtimeNs`) so stale
    single-char ('S'), centered, or old-brand overlays can never leak into final MP4 renders.
    """
    tpl_hash = _sha256_file(template_path)
    logo_fp = _file_fingerprint(Path(logo_path) if logo_path is not None else None)
    raw_plan_channel = str(plan.get("channelName") or "").strip()
    resolved_channel = (
        raw_plan_channel
        if is_valid_real_cta_channel_name(raw_plan_channel)
        else resolve_custom_cta_channel_name(channel_name, DEFAULT_CHANNEL_NAME)
    )
    raw_custom_title = str(plan.get("customTitle") or "").strip()
    norm_custom_title = raw_custom_title if is_valid_real_cta_channel_name(raw_custom_title) else ""
    pos = normalize_custom_cta_position(plan)

    raw_spec = json.dumps(
        {
            "version": CUSTOM_CTA_TEMPLATE_VERSION,
            "templateSha256": tpl_hash,
            "variant": str(plan.get("variant") or plan.get("variantId") or "subscribe_bell").strip().lower(),
            "durationSec": round(float(plan.get("durationSec", 6.0)), 2),
            "anchor": pos["anchor"],
            "position": pos["anchor"],
            "customXPercent": pos["customXPercent"],
            "customYPercent": pos["customYPercent"],
            "overlayX": pos["overlayX"],
            "overlayY": pos["overlayY"],
            "scale": pos["scale"],
            "customTitle": norm_custom_title,
            "customSubtitle": str(plan.get("customSubtitle") or "").strip(),
            "channelName": resolved_channel,
            "logoSha256": logo_fp["sha256"],
            "logoSize": logo_fp["size"],
            "logoMtimeNs": logo_fp["mtimeNs"],
            "codec": str(codec or DEFAULT_CTA_CODEC).strip().lower(),
        },
        ensure_ascii=False,
        sort_keys=True,
    )
    return hashlib.sha256(raw_spec.encode("utf-8")).hexdigest()[:16]


def render_custom_cta_overlay_rgba(
    browser: Any,
    *,
    plan: dict[str, Any],
    out_path: Path,
    channel_name: str = DEFAULT_CHANNEL_NAME,
    logo_path: Path | None = None,
    fps: int = render_motion.FPS,
    codec: str = DEFAULT_CTA_CODEC,
    template_path: Path = CUSTOM_CTA_TEMPLATE_PATH,
    ffmpeg_bin: str | None = None,
) -> dict[str, Any]:
    """Renders a single v5.2.6 custom positioned flat-2D CTA card with real brand logo into a 1920x1080 RGBA `.mov`."""
    eff_ffmpeg = ffmpeg_bin or shutil.which("ffmpeg")
    if not eff_ffmpeg:
        raise RuntimeError("FFmpeg not found in PATH; cannot encode custom RGBA CTA overlay.")
    if not template_path.is_file():
        raise FileNotFoundError(f"Custom CTA template not found: {template_path}")

    payload = build_custom_cta_payload(
        plan=plan,
        channel_name=channel_name,
        logo_path=logo_path,
        template_path=template_path,
    )
    norm_variant = str(payload["variant"])
    eff_dur = float(payload["durationSec"])
    eff_fps = max(1, int(fps))
    total_frames = max(1, int(round(eff_dur * eff_fps)))
    logo_data_uri = str(payload.get("logoDataUri") or "")

    out_path = Path(out_path).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix=f"cta_custom_{norm_variant}_"))
    tmp_out = tmp_dir / f"{out_path.stem}.mov"
    ffmpeg_cmd = _build_alpha_ffmpeg_cmd(eff_ffmpeg, eff_fps, tmp_out, codec=codec)

    t0 = time.perf_counter()
    context = browser.new_context(
        viewport={"width": render_motion.WIDTH, "height": render_motion.HEIGHT},
        device_scale_factor=1,
    )
    page = context.new_page()
    page_errors: list[str] = []
    page.on("pageerror", lambda err: page_errors.append(str(err)))
    page.add_init_script(f"window.__MOTION_DATA__ = {json.dumps(payload, ensure_ascii=False)};")

    proc: subprocess.Popen[bytes] | None = None
    try:
        raw_html = template_path.read_text(encoding="utf-8-sig")
        page.set_content(raw_html, wait_until="load", timeout=30_000)
        page.evaluate("(d) => { if (typeof window.initMotion === 'function') window.initMotion(d); }", payload)
        render_motion.wait_for_fonts_and_images(page)
        if logo_data_uri:
            page.wait_for_function(
                """() => {
                    if (window.__CTA_LOGO_READY__ === true) return true;
                    const img = document.getElementById('ctaBrandLogoImg');
                    return Boolean(img && img.complete && img.naturalWidth > 0);
                }""",
                timeout=12_000,
            )
        if page_errors:
            raise RuntimeError(f"Custom CTA overlay JS error on init: {page_errors[0]}")

        proc = subprocess.Popen(
            ffmpeg_cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        assert proc.stdin is not None
        for frame_idx in range(total_frames):
            t_sec = frame_idx / float(eff_fps)
            page.evaluate("([t, d]) => window.setTime(t, d)", [t_sec, eff_dur])
            if page_errors:
                raise RuntimeError(f"Custom CTA overlay JS error at frame {frame_idx}: {page_errors[0]}")
            png_bytes = page.screenshot(type="png", omit_background=True, animations="disabled")
            proc.stdin.write(png_bytes)

        proc.stdin.close()
        stderr_bytes = proc.stderr.read() if proc.stderr else b""
        if proc.stderr:
            proc.stderr.close()
        ret_code = proc.wait()
        if ret_code != 0:
            err_msg = stderr_bytes.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"FFmpeg custom RGBA CTA encode failed ({ret_code}): {err_msg}")
        if not tmp_out.is_file() or tmp_out.stat().st_size == 0:
            raise RuntimeError(f"FFmpeg produced empty custom RGBA MOV: {tmp_out}")

        final_out = render_motion.safe_atomic_replace(
            tmp_out,
            out_path,
            max_retries=6,
            base_delay_sec=0.25,
            max_delay_sec=0.50,
            allow_versioned_fallback=False,
        )
        elapsed = time.perf_counter() - t0
        return {
            "variant": norm_variant,
            "path": str(final_out),
            "frames": total_frames,
            "durationSec": round(eff_dur, 3),
            "elapsedSec": round(elapsed, 2),
            "cached": False,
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
        raise
    finally:
        try:
            context.close()
        except Exception:
            pass
        shutil.rmtree(tmp_dir, ignore_errors=True)


def ensure_custom_cta_overlays(
    *,
    custom_plans: list[dict[str, Any]],
    cache_dir: Path | None = None,
    project_dir: Path | str | None = None,
    brand_dir: Path | None = None,
    studio_defaults_path: Path | None = None,
    channel_name: str | None = None,
    logo_path: Path | str | None = None,
    fps: int = render_motion.FPS,
    codec: str = DEFAULT_CTA_CODEC,
    force: bool = False,
    ffmpeg_bin: str | None = None,
) -> dict[str, dict[str, Any]]:
    """
    Ensures cached RGBA `.mov` files exist for all v5.2.6 custom positioned CTA plans
    with 100% WYSIWYG project channel name & embedded local channel logo.
    Returns mapping `{instanceId: {variant, path, durationSec, cached, cacheKey}}`.
    """
    if not custom_plans:
        return {}

    settings = resolve_brand_cta_settings(
        project_dir=project_dir,
        brand_dir=brand_dir,
        studio_defaults_path=studio_defaults_path,
        channel_name_override=channel_name,
        logo_path_override=logo_path,
    )
    eff_cache_dir = Path(cache_dir).resolve() if cache_dir else DEFAULT_CTA_CACHE_DIR
    eff_cache_dir.mkdir(parents=True, exist_ok=True)

    results: dict[str, dict[str, Any]] = {}
    missing: list[tuple[str, dict[str, Any], Path, str]] = []

    for idx, plan in enumerate(custom_plans):
        inst_id = str(plan.get("instanceId") or f"custom_cta_{idx}")
        norm_var = str(plan.get("variant") or plan.get("variantId") or "subscribe_bell").strip().lower()
        cache_key = compute_custom_cta_cache_key(
            plan=plan,
            channel_name=settings["channelName"],
            logo_path=settings["logoPath"],
            codec=codec,
        )
        safe_var = render_motion.sanitize_filename_token(norm_var)
        target = eff_cache_dir / f"cta_custom_{safe_var}_{cache_key}.mov"
        if (not force) and target.is_file() and target.stat().st_size >= MIN_VALID_ALPHA_MOV_BYTES:
            dur = max(3.0, min(15.0, float(plan.get("durationSec", 6.0))))
            results[inst_id] = {
                "variant": norm_var,
                "path": str(target),
                "durationSec": round(dur, 3),
                "frames": int(round(dur * max(1, int(fps)))),
                "elapsedSec": 0.0,
                "cached": True,
                "cacheKey": cache_key,
            }
        else:
            missing.append((inst_id, plan, target, cache_key))

    if not missing:
        return results

    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = render_motion.launch_browser(p)
        try:
            for inst_id, plan, target, cache_key in missing:
                info = render_custom_cta_overlay_rgba(
                    browser,
                    plan=plan,
                    out_path=target,
                    channel_name=settings["channelName"],
                    logo_path=settings["logoPath"],
                    fps=fps,
                    codec=codec,
                    ffmpeg_bin=ffmpeg_bin,
                )
                info["cacheKey"] = cache_key
                results[inst_id] = info
        finally:
            browser.close()

    return results


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="BelgeselStudyosu v4.1-B — Transparent RGBA Viral Red-White YouTube CTA Overlay Renderer & Smart Cache"
    )
    parser.add_argument(
        "--variants",
        type=str,
        default=",".join(CTA_VARIANT_ORDER),
        help="Comma-separated CTA variants (early_like,mid_subscribe,closing_farewell)",
    )
    parser.add_argument("--cache-dir", type=str, default="", help="Override cache directory (default: brand-assets/cta-cache/)")
    parser.add_argument("--brand-dir", type=str, default="", help="Override brand-assets directory")
    parser.add_argument("--channel-name", type=str, default="", help="Override channel name")
    parser.add_argument("--logo", type=str, default="", help="Override logo image path")
    parser.add_argument("--farewell-text", type=str, default="", help="Override closing farewell text")
    parser.add_argument("--codec", type=str, default=DEFAULT_CTA_CODEC, choices=("qtrle", "prores_ks"), help="Alpha MOV codec")
    parser.add_argument("--fps", type=int, default=render_motion.FPS, help="Frame rate (default: 30)")
    parser.add_argument("--force", action="store_true", help="Force re-render even if cached MOV exists")
    parser.add_argument("--json", action="store_true", help="Print machine-readable JSON result to stdout")
    return parser


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()
    variants = [v.strip() for v in str(args.variants or "").split(",") if v.strip()]
    try:
        res = ensure_cta_overlays(
            variants=variants,
            cache_dir=Path(args.cache_dir) if args.cache_dir else None,
            brand_dir=Path(args.brand_dir) if args.brand_dir else None,
            channel_name=args.channel_name or None,
            logo_path=args.logo or None,
            farewell_text=args.farewell_text or None,
            fps=args.fps,
            codec=args.codec,
            force=args.force,
        )
        if args.json:
            print(json.dumps({"ok": True, "overlays": res}, ensure_ascii=False, indent=2), flush=True)
        return 0
    except Exception as exc:
        render_motion.safe_log("ERR", f"{exc.__class__.__name__}: {exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
