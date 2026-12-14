#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Stüdyosu v4.9.5 — İzole Python Doğrulama Test Paketi
-------------------------------------------------------------
1. Güçlendirilmiş Sinematik Kamera Motoru:
   - COMPOUND_CAMERA_MIN_DURATION_SEC == 5.0
   - zoom_breathe + orbit_drift atama dağılımı (assign_photo_camera_motions)
   - Eski 0.0025 zoom hızının >= 0.0060 etkin sinematik tabana yükseltilmesi (>= %6 / 10 sn)
   - orbit_drift (±0.75°) ve zoom_breathe için 0 siyah köşe (matematiksel + gerçek frame render testi)
2. Tam Arka Plan custom_html Algoritmik Tema Dönüşümü (#15 Lacivert Zemin Bug Fix):
   - #162230, #0b121c, #0b131e, #142130, #050910, rgba(11, 18, 28, 0.78), #f6cb6e -> terracotta_sand
   - Açık okunaklı metin (#ece3d2) korunur, brand_intro.html dokunulmaz
3. Hem Ses Hem Görüntü Şimşek Efekti (thunder_lightning + lightning FX):
   - sfx-library/thunder_lightning/thunder_crack_rumble.mp3 > 20 KB + catalog.json kaydı
   - micro_sfx.py otomatik thunder_lightning eşleşmesi (TR/EN + imagePrompt)
   - atmosphere_fx.py otomatik 'lightning' sınıflandırması + atmo_v495_lightning_subtle_960x540_30fps.mp4 üretimi

0 canlı LLM çağrısı · Yalnızca tempfile.TemporaryDirectory() içinde çalışır ve temizlenir.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import re
import subprocess
import sys
import tempfile

REPO_ROOT = Path(__file__).resolve().parent.parent
RENDER_ENGINE_DIR = REPO_ROOT / "render-engine"
MOTION_ENGINE_DIR = REPO_ROOT / "motion-engine"
sys.path.insert(0, str(RENDER_ENGINE_DIR))
sys.path.insert(0, str(MOTION_ENGINE_DIR))

import atmosphere_fx  # noqa: E402
import micro_sfx  # noqa: E402
import motion_themes  # noqa: E402
import render_v2  # noqa: E402


def _assert_zero_black_corners_for_pose(
    scale: float, cx_norm: float, cy_norm: float, angle_deg: float, width: int = 1920, height: int = 1080
) -> None:
    """Mathematically verifies all 4 output corners map strictly inside [0, width-1] x [0, height-1]."""
    src_cx = cx_norm * width
    src_cy = cy_norm * height
    inv_z = 1.0 / max(1.0, scale)
    rad = math.radians(angle_deg)
    ca = math.cos(rad)
    sa = math.sin(rad)
    half_w = width * 0.5
    half_h = height * 0.5
    for ox, oy in ((0.0, 0.0), (width - 1.0, 0.0), (0.0, height - 1.0), (width - 1.0, height - 1.0)):
        dx = ox - half_w
        dy = oy - half_h
        sx = src_cx + inv_z * (ca * dx - sa * dy)
        sy = src_cy + inv_z * (sa * dx + ca * dy)
        assert 0.0 <= sx <= width - 1.0, f"X corner out of bounds ({sx:.2f}) for z={scale}, angle={angle_deg}"
        assert 0.0 <= sy <= height - 1.0, f"Y corner out of bounds ({sy:.2f}) for z={scale}, angle={angle_deg}"


def test_camera_engine_v495(tmp_dir: Path) -> None:
    assert render_v2.COMPOUND_CAMERA_MIN_DURATION_SEC == 5.0, (
        f"Expected COMPOUND_CAMERA_MIN_DURATION_SEC=5.0, got {render_v2.COMPOUND_CAMERA_MIN_DURATION_SEC}"
    )
    assert "zoom_breathe" in render_v2.COMPOUND_CAMERA_MOTIONS
    assert "orbit_drift" in render_v2.COMPOUND_CAMERA_MOTIONS
    assert render_v2.DEFAULT_ZOOM_SPEED_PER_SEC == 0.0065
    assert "zoom_breathe" in render_v2.CAMERA_MOTION_LABELS
    assert "orbit_drift" in render_v2.CAMERA_MOTION_LABELS

    # Legacy 0.0025 must be upgraded to >= 0.0060 effective cinematic floor
    eff_legacy = render_v2.resolve_effective_zoom_speed(0.0025)
    assert eff_legacy >= 0.0060, f"Legacy zoom_speed 0.0025 should upgrade to >=0.0060, got {eff_legacy}"
    (z0, _, _), (z1, _, _) = render_v2.compute_camera_endpoints("zoom_in", 10.0, 0.0025)
    assert (z1 - z0) >= 0.060 - 1e-6, f"10s zoom_in delta must be >= 6.0%, got {(z1 - z0)*100:.2f}%"

    # assign_photo_camera_motions distributes compound modes (incl. zoom_breathe & orbit_drift) for >=5.0s scenes
    durations = [5.5, 6.0, 5.2, 7.5, 6.8, 8.0, 5.0, 6.4, 5.8, 7.2, 6.1, 9.0]
    scenes = [
        {"is_video": False, "camera_motion": "", "raw": {}}
        for _ in durations
    ]
    summary = render_v2.assign_photo_camera_motions(scenes, durations)
    assigned = [s["camera_motion"] for s in scenes]
    assert summary["photo_total"] == len(scenes) and summary["compound_count"] >= 6, f"Unexpected summary: {summary}"
    assert "zoom_breathe" in assigned, f"zoom_breathe not assigned: {assigned}"
    assert "orbit_drift" in assigned, f"orbit_drift not assigned: {assigned}"
    for i in range(1, len(assigned)):
        assert assigned[i] != assigned[i - 1], f"Consecutive duplicate camera motion at {i}: {assigned}"

    # Verify 3-phase breathing curve for zoom_breathe + 0 black corners
    breathe_scales = []
    for f in range(0, 151, 5):
        z, cx, cy = render_v2.evaluate_camera_pose_at_frame(
            "zoom_breathe", f, 151, (1.0, 0.5, 0.5), (1.1, 0.5, 0.5), start_frame=0, total_frames=151
        )
        ang = render_v2.evaluate_camera_angle_deg_at_frame("zoom_breathe", f, 151, start_frame=0, total_frames=151)
        assert abs(ang) < 1e-6
        _assert_zero_black_corners_for_pose(z, cx, cy, ang)
        breathe_scales.append((f / 150.0, z))
    mid_peak = max(z for p, z in breathe_scales if 0.35 <= p <= 0.55)
    trough = min(z for p, z in breathe_scales if 0.65 <= p <= 0.85)
    end_z = breathe_scales[-1][1]
    assert mid_peak >= 1.09, f"zoom_breathe should peak >=1.09 near 45%, got {mid_peak:.4f}"
    assert trough < mid_peak - 0.03, f"zoom_breathe should breathe out after 45% (peak={mid_peak:.4f}, trough={trough:.4f})"
    assert end_z > trough + 0.02, f"zoom_breathe should refocus inward by end (trough={trough:.4f}, end={end_z:.4f})"

    # Verify orbit_drift rotation (±0.75°), safe pre-zoom >= 1.09, and 0 black corners at every frame
    orbit_angles = []
    for f in range(0, 151, 5):
        z, cx, cy = render_v2.evaluate_camera_pose_at_frame(
            "orbit_drift", f, 151, (1.0, 0.5, 0.5), (1.1, 0.5, 0.5), start_frame=0, total_frames=151
        )
        ang = render_v2.evaluate_camera_angle_deg_at_frame("orbit_drift", f, 151, start_frame=0, total_frames=151)
        assert z >= 1.09, f"orbit_drift zoom must stay >=1.09 for safe rotation, got {z:.4f}"
        assert abs(ang) <= 0.76, f"orbit_drift angle must stay within ±0.75°, got {ang:.3f}"
        _assert_zero_black_corners_for_pose(z, cx, cy, ang)
        orbit_angles.append(ang)
    assert min(orbit_angles) < -0.60 and max(orbit_angles) > 0.60, f"orbit_drift should tilt smoothly across ±0.75°: {orbit_angles[:4]}..{orbit_angles[-4:]}"

    # Verify FFmpeg zoompan chain generation for both new modes
    chain_breathe = render_v2.build_compound_zoompan_chain("zoom_breathe", 0, 240, 240, 30)
    chain_orbit = render_v2.build_compound_zoompan_chain("orbit_drift", 0, 240, 240, 30)
    assert "zoompan=" in chain_breathe and "cos(PI*clip(" in chain_breathe
    assert "zoompan=" in chain_orbit and "rotate=" in chain_orbit and "crop=iw/1.032:ih/1.032" in chain_orbit

    # Render an actual short 1.0s synthetic bright photo with orbit_drift & zoom_breathe and inspect corners
    src_img = tmp_dir / "bright_photo.png"
    subprocess.run(
        [
            "ffmpeg", "-y", "-nostdin", "-loglevel", "error",
            "-f", "lavfi", "-i", "color=c=0xC89050:s=1920x1080:d=0.1",
            "-frames:v", "1", str(src_img),
        ],
        check=True,
        stdin=subprocess.DEVNULL,
    )
    for mode in ("zoom_breathe", "orbit_drift"):
        out_mp4 = tmp_dir / f"test_{mode}.mp4"
        rendered = render_v2.render_subpixel_camera_clip(
            img_path=src_img,
            out_path=out_mp4,
            motion=mode,
            seg_frames=15,
            pose0=(1.0, 0.5, 0.5),
            pose1=(1.1, 0.5, 0.5),
            fps=15,
            start_frame=0,
            total_frames=15,
            ffmpeg_bin="ffmpeg",
            enc_args=["-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", "-pix_fmt", "yuv420p"],
            out_w=640,
            out_h=360,
        )
        assert rendered and out_mp4.is_file() and out_mp4.stat().st_size > 2000, f"Subpixel render failed for {mode}"
        # Extract raw RGB frame from end of clip (max rotation for orbit_drift) and verify 4 corners are non-black!
        raw_out = subprocess.run(
            [
                "ffmpeg", "-nostdin", "-loglevel", "error",
                "-sseof", "-0.1", "-i", str(out_mp4),
                "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
            ],
            check=True,
            stdout=subprocess.PIPE,
            stdin=subprocess.DEVNULL,
        ).stdout
        assert len(raw_out) == 640 * 360 * 3
        for cx_px, cy_px in ((2, 2), (637, 2), (2, 357), (637, 357)):
            off = (cy_px * 640 + cx_px) * 3
            r_v, g_v, b_v = raw_out[off], raw_out[off + 1], raw_out[off + 2]
            assert r_v > 120 and g_v > 80, f"Black corner detected in {mode} at ({cx_px},{cy_px}): rgb=({r_v},{g_v},{b_v})"

    print("✓ [1] Camera engine v4.9.5 (COMPOUND_MIN=5.0s, zoom_breathe, orbit_drift, >=6% zoom, 0 black corners) verified")


def test_retheme_full_background_scene15() -> None:
    fake_scene_15 = """<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <title>Baal ve Fırtınalı Deniz (#15)</title>
  <style>
    :root { --sea-dark: #162230; --abyss: #0b121c; --gold-hi: #f6cb6e; }
    body {
      margin: 0;
      background: radial-gradient(circle at 50% 25%, #162230 0%, #142130 38%, #0b131e 72%, #050910 100%);
      color: #ece3d2;
    }
    .panel {
      background: rgba(11, 18, 28, 0.78);
      border: 1px solid #f6cb6e;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
    }
    .highlight { color: #ffd57a; }
    .body-copy { color: #ece3d2; }
  </style>
</head>
<body>
  <div class="stage"><div class="panel"><h1 class="highlight">Fırtına Denizi</h1><p class="body-copy">Baal ve Yam mücadelesi</p></div></div>
</body>
</html>"""

    out = motion_themes.retheme_and_sharpen_custom_html(
        fake_scene_15, "terracotta_sand", template_name="custom_hybrid_scene_15_15.html"
    )
    # Strip injected override style to inspect only the converted original scene CSS/HTML
    scene_only = re.sub(
        r"<style\b[^>]*id=[\"']cinema-theme-override[\"'][^>]*>[\s\S]*?</style>",
        "",
        out,
        flags=re.IGNORECASE,
    )
    for forbidden in ("#162230", "#0b121c", "#0b131e", "#142130", "#050910", "rgba(11, 18, 28", "#f6cb6e", "#ffd57a"):
        assert forbidden.lower() not in scene_only.lower(), (
            f"Cold navy/legacy gold '{forbidden}' leaked into terracotta_sand scene #15!"
        )

    # All converted background hex colors in scene_only (excluding light text #ece3d2) must be warm terracotta (r > b)
    converted_hexes = re.findall(r"#([0-9a-fA-F]{6})", scene_only)
    assert len(converted_hexes) >= 6
    for h6 in converted_hexes:
        r_v, g_v, b_v = int(h6[0:2], 16), int(h6[2:4], 16), int(h6[4:6], 16)
        assert r_v > b_v, f"Expected warm terracotta color (r>b), got #{h6} ({r_v},{g_v},{b_v})"

    # Verify converted rgba(11, 18, 28, 0.78) preserves alpha 0.78 with warm terracotta RGB (r > b)
    rgba_matches = re.findall(r"rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*0\.78\s*\)", scene_only)
    assert len(rgba_matches) == 1, f"Expected converted 0.78 rgba panel background, got {rgba_matches}"
    rr, rg, rb = (int(x) for x in rgba_matches[0])
    assert rr > rb and rr > 0, f"Converted rgba panel must be warm terracotta (r>b), got ({rr},{rg},{rb})"

    # Light text #ece3d2 & pure black shadow rgba(0, 0, 0, 0.55) must be preserved
    assert "#ece3d2" in scene_only.lower(), "Readable light text #ece3d2 must be preserved"
    assert "rgba(0, 0, 0, 0.55)" in scene_only, "Pure black drop-shadow must be preserved"
    assert "#E9A678" in scene_only, "#f6cb6e/#ffd57a must remap to terracotta_sand accent2 (#E9A678)"
    assert 'data-theme-id="terracotta_sand"' in out

    # brand_intro.html MUST remain byte-for-byte untouched
    brand_html = (MOTION_ENGINE_DIR / "templates" / "brand_intro.html").read_text(encoding="utf-8")
    assert motion_themes.retheme_and_sharpen_custom_html(
        brand_html, "terracotta_sand", template_name="brand_intro.html"
    ) == brand_html

    print("✓ [2] Full-background custom_html theme conversion (#15 navy -> terracotta_sand, #ece3d2 preserved) verified")


def test_lightning_sfx_and_visual_fx(tmp_dir: Path) -> None:
    # 1) Permanent thunder MP3 asset + catalog.json
    thunder_mp3 = REPO_ROOT / "sfx-library" / "thunder_lightning" / "thunder_crack_rumble.mp3"
    assert thunder_mp3.is_file(), f"Missing permanent thunder SFX: {thunder_mp3}"
    mp3_size = thunder_mp3.stat().st_size
    assert mp3_size >= 20_000, f"Thunder MP3 too small ({mp3_size} bytes < 20 KB)"

    catalog = json.loads((REPO_ROOT / "sfx-library" / "catalog.json").read_text(encoding="utf-8"))
    cats = {c["id"]: c for c in catalog.get("categories", [])}
    assert "thunder_lightning" in cats, "catalog.json must register thunder_lightning category"
    assert "thunder_crack_rumble.mp3" in cats["thunder_lightning"].get("files", [])

    # 2) micro_sfx.py discovery + automatic matching (TR narration & EN imagePrompt)
    discovered = micro_sfx.discover_event_sfx_library(REPO_ROOT / "sfx-library")
    thunder_entries = [e for e in discovered if e["concept"] == "thunder"]
    assert thunder_entries, f"discover_event_sfx_library did not find thunder concept: {discovered}"
    assert thunder_entries[0]["path"].name == "thunder_crack_rumble.mp3"

    test_scenes = [
        {
            "orderNumber": 1,
            "startSec": 0.0,
            "durationSec": 8.0,
            "cleanTitle": "Fırtına Tanrısı Baal",
            "matchedExcerpt": "Kara bulutların arasından şimşek çakıyor ve gök gürlüyor.",
        },
        {
            "orderNumber": 2,
            "startSec": 60.0,
            "durationSec": 7.0,
            "cleanTitle": "Sakin Liman",
            "matchedExcerpt": "Gemi limandan ayrıldı.",
            "imagePrompt": "Ancient Phoenician harbor under dark clouds with distant lightning strike",
        },
    ]
    planned = micro_sfx.plan_event_sfx_events(
        event_library=discovered,
        timeline_mapper=None,
        scenes=test_scenes,
        total_timeline_sec=120.0,
    )
    assert len(planned) == 2, f"Expected 2 thunder events matched, got {planned}"
    assert all(ev["concept"] == "thunder" and ev["path"].name == "thunder_crack_rumble.mp3" for ev in planned)

    # 3) atmosphere_fx.py automatic classification + procedural lightning clip in TemporaryDirectory
    assert atmosphere_fx.classify_scene_atmosphere({"atmosphereTag": "lightning", "title": "Sahne"}) == "lightning"
    assert atmosphere_fx.classify_scene_atmosphere({
        "title": "Fırtına Bulutları",
        "narration": "Gökyüzünde şimşekler çakarken gök gürültüsü vadiyi sarsıyordu.",
    }) == "lightning"
    assert atmosphere_fx.classify_scene_atmosphere({
        "imagePrompt": "Dramatic sky with lightning bolt over ancient mountain",
    }) == "lightning"
    # Infographics / custom_html remain excluded ('none')
    assert atmosphere_fx.classify_scene_atmosphere({
        "motionTemplate": "custom_html",
        "atmosphereTag": "lightning",
        "narration": "Şimşek fırtınası",
    }) == "none"

    fx_cache = tmp_dir / "fx_cache"
    clip_path = atmosphere_fx.ensure_atmosphere_fx_clip("lightning", "subtle", fx_cache, ffmpeg_bin="ffmpeg")
    assert clip_path is not None and clip_path.is_file()
    assert clip_path.name == "atmo_v495_lightning_subtle_960x540_30fps.mp4", f"Unexpected cache name: {clip_path.name}"
    assert clip_path.stat().st_size > 10_000, f"Generated lightning clip too small: {clip_path.stat().st_size}"

    # Verify non-strobe frame luminance: strike frame has bright localized sky pixels, NOT full-screen white
    strike_frame = None
    for idx, buf in enumerate(atmosphere_fx._generate_particle_frames("lightning", "subtle")):
        if idx == 33:  # t = 1.10s strike peak
            strike_frame = buf
            break
    assert strike_frame is not None
    max_px = max(strike_frame)
    mean_px = sum(strike_frame) / float(len(strike_frame))
    assert max_px >= 180, f"Lightning strike frame should contain bright bolt pixels, max={max_px}"
    assert mean_px < 15.0, f"Lightning overlay must NOT be a full-white strobe (mean={mean_px:.2f})"

    print(
        f"✓ [3] Lightning SFX ({mp3_size} B) + catalog + micro_sfx + procedural {clip_path.name} "
        f"({clip_path.stat().st_size} B, max={max_px}, mean={mean_px:.2f}) verified"
    )


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="belgesel_v495_py_") as td:
        tmp_dir = Path(td)
        test_camera_engine_v495(tmp_dir)
        test_retheme_full_background_scene15()
        test_lightning_sfx_and_visual_fx(tmp_dir)
    print("\n✅ ALL v4.9.5 Python Camera + Lightning + Full-Background Retheme Tests PASSED (0 live LLM, temp cleaned).")


if __name__ == "__main__":
    main()
