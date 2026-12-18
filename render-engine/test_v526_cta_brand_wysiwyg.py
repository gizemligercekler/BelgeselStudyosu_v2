#!/usr/bin/env python3
"""
Belgesel Stüdyosu v5.2.6 — Isolated Python Tests for YouTube CTA Brand WYSIWYG:
  1. render_cta_overlays.py:
     - CUSTOM_CTA_TEMPLATE_VERSION == "v5.2.6" & CTA_CACHE_VERSION == "v5.2.6"
     - No hardcoded "Sümer Kronikleri" in DEFAULT_CHANNEL_NAME or render_cta_overlays.py
     - Project-isolated brand_config.json + project logo resolution in tempfile.TemporaryDirectory()
     - Legacy "Belgesel Kanalı" placeholder auto-inherits active project channelName ("Test Kanalı")
     - Embedded base64 data URI logo (data:image/png;base64,...) for logo-present project
     - Clean empty logoDataUri (no broken <img>) for logo-less project
     - Cache key invalidation on channelName change, logo bytes (sha256) change, and logo mtime change
  2. motion-engine/templates/youtube_cta_custom.html:
     - window.initMotion & window.setTime exist, 0 Math.random(), 0 blur(, 0 3D rotateX/Y/Z
     - Static & runtime verification (Playwright when installed, or Node/JS evaluator fallback)
       proving "Test Kanalı" + embedded PNG logo render cleanly and logo-less mode emits 0 <img> tags
  3. render_v2.py:
     - CTA_CUSTOM_CACHE_VERSION == "v5.2.6" and project_dir propagation to resolve_brand_cta_settings / ensure_custom_cta_overlays

Strictly tempfile.TemporaryDirectory(), 0 live LLM calls, Windows-compatible.
"""
import base64
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
MOTION_DIR = REPO_ROOT / "motion-engine"
RENDER_DIR = REPO_ROOT / "render-engine"
sys.path.insert(0, str(MOTION_DIR))

import render_cta_overlays as rco  # noqa: E402

SAMPLE_PNG_A = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
SAMPLE_PNG_B = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


def main() -> None:
    passed = 0

    # -------------------------------------------------------------------------
    # 1) Version bump & zero hardcoded channel name check
    # -------------------------------------------------------------------------
    assert rco.CUSTOM_CTA_TEMPLATE_VERSION == "v5.2.20", (
        f"Expected CUSTOM_CTA_TEMPLATE_VERSION == 'v5.2.20', got {rco.CUSTOM_CTA_TEMPLATE_VERSION}"
    )
    assert rco.CTA_CACHE_VERSION == "v5.2.20", (
        f"Expected CTA_CACHE_VERSION == 'v5.2.20', got {rco.CTA_CACHE_VERSION}"
    )
    assert not re.search(r"s[üu]mer\s+kronikleri", rco.DEFAULT_CHANNEL_NAME, re.IGNORECASE), (
        f"DEFAULT_CHANNEL_NAME must not hardcode a specific channel: {rco.DEFAULT_CHANNEL_NAME}"
    )
    rco_src = (MOTION_DIR / "render_cta_overlays.py").read_text(encoding="utf-8")
    assert not re.search(r"s[üu]mer\s+kronikleri", rco_src, re.IGNORECASE), (
        "render_cta_overlays.py must not hardcode 'Sümer Kronikleri'"
    )
    print("PASS [1/5]: render_cta_overlays.py version bumped to v5.2.20 & zero hardcoded channel name")
    passed += 1

    # -------------------------------------------------------------------------
    # 2) Project-isolated brand settings, placeholder override, base64 logo & cache fingerprint
    # -------------------------------------------------------------------------
    with tempfile.TemporaryDirectory(prefix="v526_cta_brand_") as tmp:
        tmp_path = Path(tmp)
        proj_with_logo = tmp_path / "proj_with_logo"
        (proj_with_logo / "brand").mkdir(parents=True)
        logo_file = proj_with_logo / "brand" / "channel_logo.png"
        logo_file.write_bytes(SAMPLE_PNG_A)
        (proj_with_logo / "brand_config.json").write_text(
            json.dumps({"channelName": "Test Kanalı", "youtubeCtaEnabled": True}, ensure_ascii=False),
            encoding="utf-8",
        )

        proj_without_logo = tmp_path / "proj_without_logo"
        proj_without_logo.mkdir(parents=True)
        (proj_without_logo / "brand_config.json").write_text(
            json.dumps({"channelName": "Logosuz Kanal", "youtubeCtaEnabled": True}, ensure_ascii=False),
            encoding="utf-8",
        )

        # Placeholder detection (empty string is empty; explicit generic names return True)
        for ph in ("Belgesel Kanalı", "Kanal Adı", "YouTube Kanalı", "Channel Name"):
            assert rco.is_generic_cta_channel_placeholder(ph), f"Expected placeholder: {ph!r}"
        assert not rco.is_generic_cta_channel_placeholder("")
        assert not rco.is_generic_cta_channel_placeholder("Test Kanalı")

        # Project brand resolution
        settings_a = rco.resolve_brand_cta_settings(project_dir=proj_with_logo)
        assert settings_a["channelName"] == "Test Kanalı", f"Got: {settings_a}"
        assert settings_a["logoPath"] is not None and Path(settings_a["logoPath"]).resolve() == logo_file.resolve()

        # Legacy placement carrying "Belgesel Kanalı" must clear generic customTitle so active channelName ("Test Kanalı") is used + base64 PNG logo
        legacy_placement = {
            "id": "cta-legacy-1",
            "variant": "subscribe_bell",
            "startSec": 12.0,
            "durationSec": 6.0,
            "overlayX": 1280,
            "overlayY": 900,
            "scale": 1.0,
            "customTitle": "Belgesel Kanalı",
            "customSubtitle": "Yeni belgeselleri kaçırma",
        }
        payload_with_logo = rco.build_custom_cta_payload(
            plan=legacy_placement,
            channel_name=settings_a["channelName"],
            logo_path=settings_a["logoPath"],
        )
        assert payload_with_logo["channelName"] == "Test Kanalı"
        assert payload_with_logo["customTitle"] == "", (
            f"Legacy 'Belgesel Kanalı' must be stripped so template renders active channelName, got: {payload_with_logo}"
        )
        assert payload_with_logo["logoDataUri"].startswith("data:image/png;base64,"), (
            "Logo must be embedded as base64 data URI"
        )

        # Explicit customTitle override must be preserved
        custom_override_placement = dict(legacy_placement, customTitle="Özel Belgesel Serisi")
        payload_custom = rco.build_custom_cta_payload(
            plan=custom_override_placement,
            channel_name="Test Kanalı",
            logo_path=logo_file,
        )
        assert payload_custom["customTitle"] == "Özel Belgesel Serisi"

        # Logo-less project produces empty logoDataUri (0 broken img)
        payload_no_logo = rco.build_custom_cta_payload(
            plan=legacy_placement,
            channel_name="Logosuz Kanal",
            logo_path=None,
        )
        assert payload_no_logo["channelName"] == "Logosuz Kanal"
        assert payload_no_logo["customTitle"] == ""
        assert payload_no_logo["logoDataUri"] == ""

        # Cache key MUST invalidate on channelName, logo bytes (sha256), and logo mtime changes
        key_base = rco.compute_custom_cta_cache_key(
            plan=legacy_placement, channel_name="Test Kanalı", logo_path=logo_file
        )
        key_diff_name = rco.compute_custom_cta_cache_key(
            plan=legacy_placement, channel_name="Başka Kanal", logo_path=logo_file
        )
        key_no_logo = rco.compute_custom_cta_cache_key(
            plan=legacy_placement, channel_name="Test Kanalı", logo_path=None
        )
        assert key_base != key_diff_name, "Cache key must change when channel_name changes"
        assert key_base != key_no_logo, "Cache key must change when logo is added/removed"

        # Change logo bytes (different sha256)
        logo_file.write_bytes(SAMPLE_PNG_B)
        key_diff_bytes = rco.compute_custom_cta_cache_key(
            plan=legacy_placement, channel_name="Test Kanalı", logo_path=logo_file
        )
        assert key_base != key_diff_bytes, "Cache key must change when logo bytes (sha256) change"

        # Change mtime only
        st = logo_file.stat()
        os.utime(logo_file, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
        key_diff_mtime = rco.compute_custom_cta_cache_key(
            plan=legacy_placement, channel_name="Test Kanalı", logo_path=logo_file
        )
        assert key_diff_bytes != key_diff_mtime, "Cache key must change when logo mtime changes"

        # v5.2.6-hotfix real-world regression:
        # Project dir has a valid logo + legacy placeholder "Belgesel Kanalı" (or empty) in brand_config.json,
        # while global brand_dir/brand_config.json has real channelName "Örnek Tarih Kanalı".
        global_brand_dir = tmp_path / "global_brand_assets"
        global_brand_dir.mkdir(parents=True)
        (global_brand_dir / "brand_config.json").write_text(
            json.dumps({"channelName": "Örnek Tarih Kanalı"}, ensure_ascii=False),
            encoding="utf-8",
        )
        empty_defaults = tmp_path / "empty_studio_defaults.json"
        empty_defaults.write_text("{}", encoding="utf-8")

        proj_legacy_ph = tmp_path / "proj_legacy_ph"
        (proj_legacy_ph / "brand").mkdir(parents=True)
        legacy_logo = proj_legacy_ph / "brand" / "channel_logo.png"
        legacy_logo.write_bytes(SAMPLE_PNG_A)
        (proj_legacy_ph / "brand_config.json").write_text(
            json.dumps({"channelName": "Belgesel Kanalı"}, ensure_ascii=False),
            encoding="utf-8",
        )
        settings_legacy = rco.resolve_brand_cta_settings(
            project_dir=proj_legacy_ph,
            brand_dir=global_brand_dir,
            studio_defaults_path=empty_defaults,
        )
        assert settings_legacy["channelName"] == "Örnek Tarih Kanalı", (
            f"Legacy 'Belgesel Kanalı' must inherit global channelName, got: {settings_legacy}"
        )
        assert settings_legacy["logoPath"] is not None and Path(settings_legacy["logoPath"]).resolve() == legacy_logo.resolve()
        payload_legacy = rco.build_custom_cta_payload(
            plan=legacy_placement,
            channel_name=settings_legacy["channelName"],
            logo_path=settings_legacy["logoPath"],
        )
        assert payload_legacy["channelName"] == "Örnek Tarih Kanalı"
        assert payload_legacy["customTitle"] == ""
        assert payload_legacy["logoDataUri"].startswith("data:image/png;base64,")

        # Alias key (`brandName`) in project brand_config.json takes precedence over global
        proj_alias = tmp_path / "proj_alias"
        proj_alias.mkdir(parents=True)
        (proj_alias / "brand_config.json").write_text(
            json.dumps({"brandName": "Arşiv Belgesel"}, ensure_ascii=False),
            encoding="utf-8",
        )
        settings_alias = rco.resolve_brand_cta_settings(
            project_dir=proj_alias,
            brand_dir=global_brand_dir,
            studio_defaults_path=empty_defaults,
        )
        assert settings_alias["channelName"] == "Arşiv Belgesel", f"Got: {settings_alias}"

        # timeline.json brandPackaging fallback when project & global configs have no real channelName
        empty_global_dir = tmp_path / "empty_global_brand"
        empty_global_dir.mkdir(parents=True)
        proj_timeline_fb = tmp_path / "proj_timeline_fb"
        proj_timeline_fb.mkdir(parents=True)
        (proj_timeline_fb / "timeline.json").write_text(
            json.dumps(
                {
                    "title": "Bölüm Başlığı Asla Kanal Adı Olmamalı",
                    "brandPackaging": {"brand_name": "Timeline Marka Kanalı"},
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        settings_tl = rco.resolve_brand_cta_settings(
            project_dir=proj_timeline_fb,
            brand_dir=empty_global_dir,
            studio_defaults_path=empty_defaults,
        )
        assert settings_tl["channelName"] == "Timeline Marka Kanalı", f"Got: {settings_tl}"

        # Cache key MUST also invalidate on anchor, customX/Y, and scale changes (v5.2.6-posfix)
        key_br = rco.compute_custom_cta_cache_key(
            plan={**legacy_placement, "anchor": "bottom_right"},
            channel_name="Test Kanalı",
            logo_path=logo_file,
        )
        key_tl = rco.compute_custom_cta_cache_key(
            plan={**legacy_placement, "anchor": "top_left"},
            channel_name="Test Kanalı",
            logo_path=logo_file,
        )
        key_custom_a = rco.compute_custom_cta_cache_key(
            plan={**legacy_placement, "anchor": "custom", "customX": 22, "customY": 78},
            channel_name="Test Kanalı",
            logo_path=logo_file,
        )
        key_custom_b = rco.compute_custom_cta_cache_key(
            plan={**legacy_placement, "anchor": "custom", "customX": 78, "customY": 22},
            channel_name="Test Kanalı",
            logo_path=logo_file,
        )
        key_scaled = rco.compute_custom_cta_cache_key(
            plan={**legacy_placement, "anchor": "bottom_right", "scale": 1.2},
            channel_name="Test Kanalı",
            logo_path=logo_file,
        )
        assert len({key_br, key_tl, key_custom_a, key_custom_b, key_scaled}) == 5, (
            "Cache keys MUST differ across anchor, customX/Y, and scale"
        )
        # Alias equivalence: 'bottom-right' == 'bottom_right' == 'Sağ Alt'
        key_br_hyphen = rco.compute_custom_cta_cache_key(
            plan={**legacy_placement, "position": "bottom-right"},
            channel_name="Test Kanalı",
            logo_path=logo_file,
        )
        key_br_tr = rco.compute_custom_cta_cache_key(
            plan={**legacy_placement, "placement": "Sağ Alt"},
            channel_name="Test Kanalı",
            logo_path=logo_file,
        )
        assert key_br == key_br_hyphen == key_br_tr, (
            "Equivalent anchor aliases ('bottom_right', 'bottom-right', 'Sağ Alt') must share cache key"
        )

        # v5.2.20 regression: Global brand-assets/brand_config.json has single-char "S",
        # project brand_config.json has "Örnek Tarih Kanalı", AND channel_name_override="S" is passed!
        # render_cta_overlays.py MUST resolve "Örnek Tarih Kanalı" and NEVER output "S".
        broken_global_dir = tmp_path / "broken_global_s"
        broken_global_dir.mkdir(parents=True)
        (broken_global_dir / "brand_config.json").write_text(
            json.dumps({"channelName": "S"}, ensure_ascii=False),
            encoding="utf-8",
        )
        broken_defaults = tmp_path / "broken_defaults_s.json"
        broken_defaults.write_text(
            json.dumps({"channelName": "S"}, ensure_ascii=False),
            encoding="utf-8",
        )
        proj_real_name = tmp_path / "proj_real_name"
        proj_real_name.mkdir(parents=True)
        (proj_real_name / "brand_config.json").write_text(
            json.dumps({"channelName": "Örnek Tarih Kanalı"}, ensure_ascii=False),
            encoding="utf-8",
        )

        settings_s_override = rco.resolve_brand_cta_settings(
            project_dir=proj_real_name,
            brand_dir=broken_global_dir,
            studio_defaults_path=broken_defaults,
            channel_name_override="S",
        )
        assert settings_s_override["channelName"] == "Örnek Tarih Kanalı", (
            f"Project brand_config.json must beat global 'S' & override 'S', got: {settings_s_override}"
        )

        # Even if a valid override is passed, active project brand_config.json MUST take priority
        settings_proj_priority = rco.resolve_brand_cta_settings(
            project_dir=proj_real_name,
            brand_dir=broken_global_dir,
            studio_defaults_path=broken_defaults,
            channel_name_override="Eski Override Kanalı",
        )
        assert settings_proj_priority["channelName"] == "Örnek Tarih Kanalı", (
            f"Active project brand_config.json must take priority over channel_name_override, got: {settings_proj_priority}"
        )

        # Single-char customTitle ("S") on CTA card must be stripped, keeping resolved "Örnek Tarih Kanalı"
        payload_s_guard = rco.build_custom_cta_payload(
            plan={**legacy_placement, "customTitle": "S"},
            channel_name=settings_s_override["channelName"],
            logo_path=None,
        )
        assert payload_s_guard["channelName"] == "Örnek Tarih Kanalı", f"Got: {payload_s_guard}"
        assert payload_s_guard["customTitle"] == "", (
            f"Single-char customTitle 'S' must be cleared, got: {payload_s_guard}"
        )

        # When project has no brand_config and global only has "S", single-char "S" must NEVER be returned
        proj_empty = tmp_path / "proj_empty_s_guard"
        proj_empty.mkdir(parents=True)
        settings_no_s_leak = rco.resolve_brand_cta_settings(
            project_dir=proj_empty,
            brand_dir=broken_global_dir,
            studio_defaults_path=broken_defaults,
            channel_name_override="S",
        )
        assert settings_no_s_leak["channelName"] == rco.DEFAULT_CHANNEL_NAME, (
            f"Single-char 'S' must never leak as channelName, got: {settings_no_s_leak}"
        )

    print("PASS [2/5]: Project-isolated brand settings, v5.2.20 'S' shield, placeholder inheritance, alias keys, position cache fingerprint & base64 logo verified")
    passed += 1

    # -------------------------------------------------------------------------
    # 3) youtube_cta_custom.html template contract & flat-2D determinism
    # -------------------------------------------------------------------------
    tpl_html = (MOTION_DIR / "templates" / "youtube_cta_custom.html").read_text(encoding="utf-8")
    assert "window.initMotion" in tpl_html, "youtube_cta_custom.html MUST define window.initMotion"
    assert "window.setTime" in tpl_html, "youtube_cta_custom.html MUST define window.setTime"
    assert "Math.random" not in tpl_html, "Template must have 0 Math.random()"
    assert "blur(" not in tpl_html, "Template must have 0px blur"
    assert not re.search(r"rotate[XYZ]\(", tpl_html), "Template must have 0deg 3D rotations"
    assert "ctaBrandLogoImg" in tpl_html, "Template must render real channel logo img element when logoDataUri present"
    assert "brand-yt-mini" in tpl_html, "Template must render subtle mini YouTube red badge on channel logo"
    assert "__CTA_LOGO_READY__" in tpl_html, "Template must signal __CTA_LOGO_READY__ for Playwright"
    assert not re.search(r"s[üu]mer\s+kronikleri", tpl_html, re.IGNORECASE), (
        "youtube_cta_custom.html must not hardcode 'Sümer Kronikleri'"
    )

    # -------------------------------------------------------------------------
    # 3) Live Playwright 1920x1080 RGBA Pixel Proof: Brand + Positioning (WYSIWYG)
    # -------------------------------------------------------------------------
    import shutil
    import subprocess

    sys.path.insert(0, str(RENDER_DIR))
    import render_v2 as rv2  # noqa: E402

    def _measure_rgba_opaque_bbox_ffmpeg(png_path: Path, alpha_threshold: int = 10) -> dict:
        ffmpeg_bin = shutil.which("ffmpeg")
        if not ffmpeg_bin:
            raise RuntimeError("ffmpeg not found for RGBA PNG pixel measurement")
        raw = subprocess.check_output(
            [
                ffmpeg_bin,
                "-v",
                "error",
                "-i",
                str(png_path),
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgba",
                "-",
            ]
        )
        w_img, h_img = 1920, 1080
        assert len(raw) == w_img * h_img * 4, f"Expected 1920x1080 RGBA frame, got {len(raw)} bytes"
        alpha = raw[3::4]
        min_x = w_img
        max_x = -1
        min_y = h_img
        max_y = -1
        sum_x = 0
        sum_y = 0
        count = 0
        for y in range(h_img):
            row = alpha[y * w_img : (y + 1) * w_img]
            if max(row) <= alpha_threshold:
                continue
            row_count = 0
            for x, a in enumerate(row):
                if a > alpha_threshold:
                    if x < min_x:
                        min_x = x
                    if x > max_x:
                        max_x = x
                    sum_x += x
                    row_count += 1
            if row_count:
                if y < min_y:
                    min_y = y
                if y > max_y:
                    max_y = y
                sum_y += y * row_count
                count += row_count
        assert count > 500, f"Expected visible CTA pixels (alpha>{alpha_threshold}), found {count}"
        center_x = sum_x / float(count)
        center_y = sum_y / float(count)
        bbox_cx = (min_x + max_x) / 2.0
        bbox_cy = (min_y + max_y) / 2.0
        return {
            "min_x": min_x,
            "max_x": max_x,
            "min_y": min_y,
            "max_y": max_y,
            "width": max_x - min_x + 1,
            "height": max_y - min_y + 1,
            "center_x": round(center_x, 1),
            "center_y": round(center_y, 1),
            "bbox_cx": round(bbox_cx, 1),
            "bbox_cy": round(bbox_cy, 1),
            "opaque_pixels": int(count),
        }

    try:
        from playwright.sync_api import sync_playwright  # type: ignore
        from PIL import Image  # type: ignore
        import numpy as np  # type: ignore

        _has_python_pw = True
    except ModuleNotFoundError:
        _has_python_pw = False

    def measure_rgba_opaque_bbox(png_path: Path, alpha_threshold: int = 10) -> dict:
        if _has_python_pw:
            img = Image.open(png_path).convert("RGBA")
            w_img, h_img = img.size
            assert (w_img, h_img) == (1920, 1080), f"Expected 1920x1080 frame, got {(w_img, h_img)}"
            arr = np.asarray(img)
            alpha = arr[:, :, 3]
            ys, xs = np.nonzero(alpha > alpha_threshold)
            assert len(xs) > 500, f"Expected visible CTA pixels (alpha>{alpha_threshold}), found {len(xs)}"
            min_x = int(xs.min())
            max_x = int(xs.max())
            min_y = int(ys.min())
            max_y = int(ys.max())
            center_x = float(xs.mean())
            center_y = float(ys.mean())
            bbox_cx = (min_x + max_x) / 2.0
            bbox_cy = (min_y + max_y) / 2.0
            return {
                "min_x": min_x,
                "max_x": max_x,
                "min_y": min_y,
                "max_y": max_y,
                "width": max_x - min_x + 1,
                "height": max_y - min_y + 1,
                "center_x": round(center_x, 1),
                "center_y": round(center_y, 1),
                "bbox_cx": round(bbox_cx, 1),
                "bbox_cy": round(bbox_cy, 1),
                "opaque_pixels": int(len(xs)),
            }
        return _measure_rgba_opaque_bbox_ffmpeg(png_path, alpha_threshold=alpha_threshold)

    data_uri = "data:image/png;base64," + base64.b64encode(SAMPLE_PNG_A).decode("ascii")
    logo_present_payload = {
        "variant": "subscribe_bell",
        "channelName": "Test Kanalı",
        "customTitle": "Belgesel Kanalı",
        "customSubtitle": "Yeni belgeselleri kaçırma",
        "logoDataUri": data_uri,
        "durationSec": 6.0,
        "anchor": "bottom_right",
        "scale": 1.0,
    }
    logo_less_payload = {
        "variant": "subscribe_like_pair",
        "channelName": "Logosuz Kanal",
        "customTitle": "",
        "logoDataUri": "",
        "durationSec": 6.0,
        "anchor": "top_left",
        "scale": 1.0,
    }
    pos_cases = [
        (
            "bottom-right",
            {
                "id": "pos_br",
                "variantId": "minimal_badge",
                "startSec": 50,
                "durationSec": 6.0,
                "anchor": "bottom-right",
                "scale": 1.0,
            },
        ),
        (
            "top-left",
            {
                "id": "pos_tl",
                "variantId": "like_comment_pair",
                "startSec": 300,
                "durationSec": 6.0,
                "anchor": "top-left",
                "scale": 1.0,
            },
        ),
        (
            "custom_22_78",
            {
                "id": "pos_custom",
                "variantId": "minimal_badge",
                "startSec": 600,
                "durationSec": 6.0,
                "anchor": "custom",
                "customX": 22,
                "customY": 78,
                "scale": 1.0,
            },
        ),
    ]
    planned_cases = rv2.plan_youtube_cta_overlays(
        narration_dur_sec=1200.0,
        enabled=True,
        cta_placements=[cfg for _, cfg in pos_cases],
    )
    assert len(planned_cases) == 3, f"Expected 3 planned CTAs, got {len(planned_cases)}"

    pos_payloads = [
        (
            case_name,
            rco.build_custom_cta_payload(
                plan=plan,
                channel_name="Test Kanalı",
                logo_path=None,
            ),
        )
        for (case_name, _), plan in zip(pos_cases, planned_cases)
    ]
    scale_payloads = [
        (
            sc,
            rco.build_custom_cta_payload(
                plan={"variant": "minimal_badge", "durationSec": 6.0, "anchor": "bottom_right", "scale": sc},
                channel_name="Test Kanalı",
                logo_path=None,
            ),
        )
        for sc in (0.80, 1.25)
    ]

    pw_measurements: dict[str, dict] = {}
    scale_widths: dict[float, int] = {}
    with tempfile.TemporaryDirectory(prefix="v526_cta_pw_pos_") as pw_tmp:
        pw_tmp_path = Path(pw_tmp)
        tpl_uri = (MOTION_DIR / "templates" / "youtube_cta_custom.html").as_uri()

        if _has_python_pw:
            with sync_playwright() as p:
                browser = rco.render_motion.launch_browser(p)
                context = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
                page = context.new_page()
                page.goto(tpl_uri, wait_until="load")

                meta_with_logo = page.evaluate(
                    """(payload) => {
                        window.initMotion(payload);
                        window.setTime(2.6, 6.0);
                        const img = document.getElementById('ctaBrandLogoImg');
                        const text = document.getElementById('stage').innerText;
                        return {
                            meta: window.__YT_CTA_META__,
                            hasImg: Boolean(img),
                            imgSrc: img ? img.getAttribute('src') : '',
                            text,
                        };
                    }""",
                    logo_present_payload,
                )
                assert "Test Kanalı" in meta_with_logo["text"], f"Expected 'Test Kanalı' in rendered DOM: {meta_with_logo}"
                assert "Belgesel Kanalı" not in meta_with_logo["text"], "Legacy placeholder leaked into rendered DOM"
                assert meta_with_logo["hasImg"] is True and meta_with_logo["imgSrc"].startswith("data:image/png;base64,")

                meta_no_logo = page.evaluate(
                    """(payload) => {
                        window.initMotion(payload);
                        window.setTime(2.6, 6.0);
                        return {
                            imgCount: document.querySelectorAll('#stage img').length,
                            text: document.getElementById('stage').innerText,
                        };
                    }""",
                    logo_less_payload,
                )
                assert meta_no_logo["imgCount"] == 0, f"Logo-less CTA must render 0 <img> tags: {meta_no_logo}"
                assert "Logosuz Kanal" in meta_no_logo["text"]

                for case_name, payload in pos_payloads:
                    page.evaluate(
                        "(d) => { window.initMotion(d); window.setTime(2.6, d.durationSec || 6.0); }",
                        payload,
                    )
                    png_out = pw_tmp_path / f"cta_{case_name}.png"
                    page.screenshot(path=str(png_out), type="png", omit_background=True, animations="disabled")
                    stats = measure_rgba_opaque_bbox(png_out, alpha_threshold=10)
                    pw_measurements[case_name] = stats
                    assert 0 <= stats["min_x"] and stats["max_x"] <= 1920, f"{case_name} X out of bounds: {stats}"
                    assert 0 <= stats["min_y"] and stats["max_y"] <= 1080, f"{case_name} Y out of bounds: {stats}"

                for sc, pl in scale_payloads:
                    page.evaluate("(d) => { window.initMotion(d); window.setTime(2.6, 6.0); }", pl)
                    png_sc = pw_tmp_path / f"cta_scale_{int(sc*100)}.png"
                    page.screenshot(path=str(png_sc), type="png", omit_background=True, animations="disabled")
                    scale_widths[sc] = measure_rgba_opaque_bbox(png_sc, alpha_threshold=10)["width"]

                context.close()
                browser.close()
        else:
            # Fallback for containers where Node Playwright is installed instead of Python Playwright
            node_bin = shutil.which("node")
            assert node_bin, "Neither Python playwright nor Node.js is available for Chromium verification"
            runner_js = pw_tmp_path / "run_pw.cjs"
            spec_json = pw_tmp_path / "spec.json"
            spec_json.write_text(
                json.dumps(
                    {
                        "tplUri": tpl_uri,
                        "outDir": str(pw_tmp_path),
                        "logoPresentPayload": logo_present_payload,
                        "logoLessPayload": logo_less_payload,
                        "posPayloads": [[name, pl] for name, pl in pos_payloads],
                        "scalePayloads": [[sc, pl] for sc, pl in scale_payloads],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            runner_js.write_text(
                r"""
const fs = require('fs');
const path = require('path');
let pw;
for (const cand of ['playwright', '/usr/local/share/bun-global/node_modules/playwright']) {
  try { pw = require(cand); break; } catch (_) {}
}
if (!pw) { throw new Error('Node playwright module not found'); }
(async () => {
  const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf-8'));
  const browser = await pw.chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(spec.tplUri, { waitUntil: 'load' });

  const metaWithLogo = await page.evaluate((payload) => {
    window.initMotion(payload);
    window.setTime(2.6, 6.0);
    const img = document.getElementById('ctaBrandLogoImg');
    const text = document.getElementById('stage').innerText;
    return { meta: window.__YT_CTA_META__, hasImg: Boolean(img), imgSrc: img ? img.getAttribute('src') : '', text };
  }, spec.logoPresentPayload);

  const metaNoLogo = await page.evaluate((payload) => {
    window.initMotion(payload);
    window.setTime(2.6, 6.0);
    return { imgCount: document.querySelectorAll('#stage img').length, text: document.getElementById('stage').innerText };
  }, spec.logoLessPayload);

  for (const [caseName, payload] of spec.posPayloads) {
    await page.evaluate((d) => { window.initMotion(d); window.setTime(2.6, d.durationSec || 6.0); }, payload);
    await page.screenshot({ path: path.join(spec.outDir, `cta_${caseName}.png`), type: 'png', omitBackground: true, animations: 'disabled' });
  }
  for (const [sc, pl] of spec.scalePayloads) {
    await page.evaluate((d) => { window.initMotion(d); window.setTime(2.6, 6.0); }, pl);
    await page.screenshot({ path: path.join(spec.outDir, `cta_scale_${Math.round(sc * 100)}.png`), type: 'png', omitBackground: true, animations: 'disabled' });
  }
  await context.close();
  await browser.close();
  process.stdout.write(JSON.stringify({ metaWithLogo, metaNoLogo }));
})().catch((e) => { console.error(e); process.exit(1); });
""",
                encoding="utf-8",
            )
            raw_out = subprocess.check_output([node_bin, str(runner_js), str(spec_json)], text=True)
            dom_res = json.loads(raw_out)
            meta_with_logo = dom_res["metaWithLogo"]
            meta_no_logo = dom_res["metaNoLogo"]
            assert "Test Kanalı" in meta_with_logo["text"], f"Expected 'Test Kanalı' in rendered DOM: {meta_with_logo}"
            assert "Belgesel Kanalı" not in meta_with_logo["text"], "Legacy placeholder leaked into rendered DOM"
            assert meta_with_logo["hasImg"] is True and meta_with_logo["imgSrc"].startswith("data:image/png;base64,")
            assert meta_no_logo["imgCount"] == 0, f"Logo-less CTA must render 0 <img> tags: {meta_no_logo}"
            assert "Logosuz Kanal" in meta_no_logo["text"]

            for case_name, _ in pos_payloads:
                png_out = pw_tmp_path / f"cta_{case_name}.png"
                stats = measure_rgba_opaque_bbox(png_out, alpha_threshold=10)
                pw_measurements[case_name] = stats
                assert 0 <= stats["min_x"] and stats["max_x"] <= 1920, f"{case_name} X out of bounds: {stats}"
                assert 0 <= stats["min_y"] and stats["max_y"] <= 1080, f"{case_name} Y out of bounds: {stats}"

            for sc, _ in scale_payloads:
                png_sc = pw_tmp_path / f"cta_scale_{int(sc*100)}.png"
                scale_widths[sc] = measure_rgba_opaque_bbox(png_sc, alpha_threshold=10)["width"]

        assert scale_widths[1.25] > scale_widths[0.80] * 1.35, (
            f"Expected scale=1.25 to render visibly larger than scale=0.80, got {scale_widths}"
        )

    # Assert exact quadrant & coordinate expectations on real rendered 1920x1080 RGBA PNGs
    br = pw_measurements["bottom-right"]
    assert br["center_x"] > 1150 and br["center_y"] > 700, f"bottom-right must be in lower-right quadrant, got {br}"

    tl = pw_measurements["top-left"]
    assert tl["center_x"] < 770 and tl["center_y"] < 380, f"top-left must be in upper-left quadrant, got {tl}"

    cu = pw_measurements["custom_22_78"]
    assert abs(cu["center_x"] - 422.4) <= 95.0, f"custom(22,78) center_x should be near 422, got {cu}"
    assert abs(cu["center_y"] - 842.4) <= 75.0, f"custom(22,78) center_y should be near 842, got {cu}"
    assert abs(cu["center_x"] - 960.0) > 250.0 and abs(cu["center_y"] - 540.0) > 150.0, (
        f"custom(22,78) must NOT fall back to screen center (960,540), got {cu}"
    )

    print("PASS [3/5]: youtube_cta_custom.html flat-2D determinism & brand DOM verified")
    print(
        "PASS [4/5]: Live Playwright 1920x1080 RGBA pixel positions verified:\n"
        f"   - bottom-right : bbox=({br['min_x']},{br['min_y']})-({br['max_x']},{br['max_y']}) center=({br['center_x']}, {br['center_y']})\n"
        f"   - top-left     : bbox=({tl['min_x']},{tl['min_y']})-({tl['max_x']},{tl['max_y']}) center=({tl['center_x']}, {tl['center_y']})\n"
        f"   - custom(22,78): bbox=({cu['min_x']},{cu['min_y']})-({cu['max_x']},{cu['max_y']}) center=({cu['center_x']}, {cu['center_y']})\n"
        f"   - scale check  : width@0.80={scale_widths[0.80]}px < width@1.25={scale_widths[1.25]}px"
    )
    passed += 2

    # -------------------------------------------------------------------------
    # 5) render_v2.py integration check
    # -------------------------------------------------------------------------
    render_v2_src = (RENDER_DIR / "render_v2.py").read_text(encoding="utf-8")
    assert "render_cta_overlays" in render_v2_src, (
        "render_v2.py must delegate CTA overlay rendering to render_cta_overlays (v5.2.6-posfix)"
    )
    assert "project_dir=base_dir" in render_v2_src, (
        "render_v2.py must pass project_dir=base_dir for project-isolated CTA brand resolution"
    )
    assert "logo_path_override" in render_v2_src, (
        "render_v2.py must thread project logo path into CTA overlay renderer"
    )
    print("PASS [5/5]: render_v2.py CTA v5.2.20 project_dir & logo_path_override wiring verified")
    passed += 1

    print(f"\nALL {passed}/5 v5.2.20 PYTHON CTA BRAND & POSITION WYSIWYG TESTS PASSED.")


if __name__ == "__main__":
    main()
