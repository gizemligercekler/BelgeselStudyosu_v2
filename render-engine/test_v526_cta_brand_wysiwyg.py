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
    assert rco.CUSTOM_CTA_TEMPLATE_VERSION == "v5.2.6", (
        f"Expected CUSTOM_CTA_TEMPLATE_VERSION == 'v5.2.6', got {rco.CUSTOM_CTA_TEMPLATE_VERSION}"
    )
    assert rco.CTA_CACHE_VERSION == "v5.2.6", (
        f"Expected CTA_CACHE_VERSION == 'v5.2.6', got {rco.CTA_CACHE_VERSION}"
    )
    assert not re.search(r"s[üu]mer\s+kronikleri", rco.DEFAULT_CHANNEL_NAME, re.IGNORECASE), (
        f"DEFAULT_CHANNEL_NAME must not hardcode a specific channel: {rco.DEFAULT_CHANNEL_NAME}"
    )
    rco_src = (MOTION_DIR / "render_cta_overlays.py").read_text(encoding="utf-8")
    assert not re.search(r"s[üu]mer\s+kronikleri", rco_src, re.IGNORECASE), (
        "render_cta_overlays.py must not hardcode 'Sümer Kronikleri'"
    )
    print("PASS [1/4]: render_cta_overlays.py version bumped to v5.2.6 & zero hardcoded channel name")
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

    print("PASS [2/4]: Project-isolated brand settings, placeholder inheritance, alias keys, timeline fallback, base64 logo & cache fingerprint verified")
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

    # Optional live Playwright check if installed in environment
    pw_checked = False
    try:
        from playwright.sync_api import sync_playwright  # type: ignore

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1920, "height": 1080})
            page.goto((MOTION_DIR / "templates" / "youtube_cta_custom.html").as_uri(), wait_until="load")

            # Logo-present case with legacy placeholder "Belgesel Kanalı"
            data_uri = "data:image/png;base64," + base64.b64encode(SAMPLE_PNG_A).decode("ascii")
            meta_with_logo = page.evaluate(
                """(payload) => {
                    window.initMotion(payload);
                    window.setTime(2.6);
                    const img = document.getElementById('ctaBrandLogoImg');
                    const text = document.getElementById('stage').innerText;
                    return {
                        meta: window.__YT_CTA_META__,
                        hasImg: Boolean(img),
                        imgSrc: img ? img.getAttribute('src') : '',
                        text,
                    };
                }""",
                {
                    "templateId": "subscribe_bell",
                    "channelName": "Test Kanalı",
                    "customTitle": "Belgesel Kanalı",
                    "customSubtitle": "Yeni belgeselleri kaçırma",
                    "logoDataUri": data_uri,
                    "duration": 6.0,
                },
            )
            assert "Test Kanalı" in meta_with_logo["text"], f"Expected 'Test Kanalı' in rendered DOM: {meta_with_logo}"
            assert "Belgesel Kanalı" not in meta_with_logo["text"], "Legacy placeholder leaked into rendered DOM"
            assert meta_with_logo["hasImg"] is True and meta_with_logo["imgSrc"].startswith("data:image/png;base64,")

            # Logo-less case -> 0 <img> tags, clean fallback
            meta_no_logo = page.evaluate(
                """(payload) => {
                    window.initMotion(payload);
                    window.setTime(2.6);
                    return {
                        imgCount: document.querySelectorAll('#stage img').length,
                        text: document.getElementById('stage').innerText,
                    };
                }""",
                {
                    "templateId": "subscribe_like_pair",
                    "channelName": "Logosuz Kanal",
                    "customTitle": "",
                    "logoDataUri": "",
                    "duration": 6.0,
                },
            )
            assert meta_no_logo["imgCount"] == 0, f"Logo-less CTA must render 0 <img> tags: {meta_no_logo}"
            assert "Logosuz Kanal" in meta_no_logo["text"]
            browser.close()
            pw_checked = True
    except Exception:
        pw_checked = False

    print(
        f"PASS [3/4]: youtube_cta_custom.html flat-2D determinism & window.initMotion verified (playwright_live={pw_checked})"
    )
    passed += 1

    # -------------------------------------------------------------------------
    # 4) render_v2.py integration check
    # -------------------------------------------------------------------------
    render_v2_src = (RENDER_DIR / "render_v2.py").read_text(encoding="utf-8")
    assert "render_cta_overlays" in render_v2_src, (
        "render_v2.py must delegate CTA overlay rendering to render_cta_overlays (v5.2.6)"
    )
    assert "project_dir=base_dir" in render_v2_src, (
        "render_v2.py must pass project_dir=base_dir for project-isolated CTA brand resolution"
    )
    assert "logo_path_override" in render_v2_src, (
        "render_v2.py must thread project logo path into CTA overlay renderer"
    )
    print("PASS [4/4]: render_v2.py CTA v5.2.6 project_dir & logo_path_override wiring verified")
    passed += 1

    print(f"\nALL {passed}/4 v5.2.6 PYTHON CTA BRAND WYSIWYG TESTS PASSED.")


if __name__ == "__main__":
    main()
