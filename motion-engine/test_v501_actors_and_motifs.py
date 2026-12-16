#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Stüdyosu v5.0.1 — Isolated 0-LLM CinemaActors & Cultural Architectural Motifs Test Suite
Runs strictly inside `tempfile.TemporaryDirectory()`, 0 live LLM calls, Windows-safe, cleans up automatically.
"""
from __future__ import annotations

from pathlib import Path
import re
import subprocess
import sys
import tempfile

MOTION_DIR = Path(__file__).resolve().parent
if str(MOTION_DIR) not in sys.path:
    sys.path.insert(0, str(MOTION_DIR))

import motion_themes  # noqa: E402


def test_1_cinema_actors_syntax_and_runtime(tmp_dir: Path) -> None:
    actors_js = MOTION_DIR / "templates" / "cinema_actors.js"
    assert actors_js.is_file(), f"Missing {actors_js}"
    src = actors_js.read_text(encoding="utf-8")

    # Determinism constitution guards (strip JS comments first): 0 Math.random(), 0 setInterval(), 0 requestAnimationFrame()
    code_only = re.sub(r"/\*[\s\S]*?\*/", "", src)
    code_only = re.sub(r"//[^\n]*", "", code_only)
    assert re.search(r"\bMath\.random\s*\(", code_only) is None, "cinema_actors.js must have 0 Math.random()"
    assert re.search(r"\bsetInterval\s*\(", code_only) is None, "cinema_actors.js must have 0 setInterval()"
    assert re.search(r"\brequestAnimationFrame\s*\(", code_only) is None, "cinema_actors.js must have 0 requestAnimationFrame()"

    # Syntax check via Node
    chk = subprocess.run(["node", "--check", str(actors_js)], capture_output=True, text=True)
    assert chk.returncode == 0, f"node --check failed:\n{chk.stderr}"

    # Runtime execution harness in tempfile.TemporaryDirectory() with deterministic mock Canvas 2D context
    harness = tmp_dir / "verify_actors.cjs"
    harness.write_text(
        f"""
const fs = require('fs');
const vm = require('vm');
const code = fs.readFileSync({str(actors_js)!r}, 'utf8');
const sandbox = {{ window: {{}}, globalThis: {{}}, Math, Number, String, Array, Object, Boolean, Infinity, NaN, isFinite, parseInt, parseFloat }};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(code, sandbox);

const CA = sandbox.CinemaActors;
if (!CA) throw new Error('CinemaActors not exported');
if (CA.__version !== '5.0.1') throw new Error('Expected CinemaActors.__version === 5.0.1, got ' + CA.__version);
if (typeof CA.drawSwayingFoliage !== 'function') throw new Error('drawSwayingFoliage missing');
if (!CA.ACTOR_TYPES.includes('swaying_foliage')) throw new Error('swaying_foliage missing from ACTOR_TYPES');

function makeMockCtx() {{
  const ops = [];
  const grad = () => ({{ addColorStop: () => {{}} }});
  const ctx = {{
    canvas: {{ width: 1920, height: 1080 }},
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    translate: (x, y) => ops.push(['tr', Math.round(x), Math.round(y)]),
    scale: () => {{}},
    rotate: () => {{}},
    beginPath: () => {{}},
    closePath: () => {{}},
    moveTo: (x, y) => ops.push(['m', Math.round(x), Math.round(y)]),
    lineTo: (x, y) => ops.push(['l', Math.round(x), Math.round(y)]),
    quadraticCurveTo: () => ops.push('q'),
    bezierCurveTo: () => ops.push('b'),
    arc: () => ops.push('arc'),
    ellipse: () => ops.push('ell'),
    rect: () => ops.push('rect'),
    roundRect: () => ops.push('rrect'),
    fillRect: () => ops.push('frect'),
    clearRect: () => {{}},
    fill: () => ops.push('fill'),
    stroke: () => ops.push('stroke'),
    createLinearGradient: grad,
    createRadialGradient: grad,
  }};
  return {{ ctx, ops }};
}}

// Test every upgraded actor + new drawSwayingFoliage + all 6 atmosphere modes
const runAll = (t) => {{
  const {{ ctx, ops }} = makeMockCtx();
  CA.drawTorchFireAndEmbers(ctx, t, {{ x: 0.2, y: 0.8, count: 2, emberCount: 24 }});
  CA.drawBirdFlock(ctx, t, {{ count: 6, soaring: true }});
  CA.drawRunningAnimals(ctx, t, {{ species: 'horse', count: 3 }});
  CA.drawWalkingCaravan(ctx, t, {{ count: 4, withTorch: true }});
  CA.drawSailingShip(ctx, t, {{ style: 'tall_ship' }});
  for (const style of ['olive', 'wheat', 'reeds', 'meadow']) {{
    CA.drawSwayingFoliage(ctx, t, {{ style, count: 8, wind: 1.1 }});
  }}
  for (const mode of ['lightning', 'rain', 'smoke', 'embers', 'mist_wind', 'god_rays']) {{
    CA.drawAtmosphereLayer(ctx, t, {{ mode, intensity: 0.9 }});
  }}
  CA.renderActorList(ctx, t, [
    {{ type: 'swaying_foliage', style: 'olive', count: 6 }},
    {{ type: 'atmosphere', mode: 'lightning' }},
  ], 1920, 1080, 6.0);
  return ops.length;
}};

const c1 = runAll(0.49); // lightning active window
const c2 = runAll(0.49); // determinism check
const c3 = runAll(2.35);
if (c1 !== c2) throw new Error('Non-deterministic draw call count: ' + c1 + ' vs ' + c2);
if (c1 < 500 || c3 < 400) throw new Error('Too few draw operations: ' + c1 + ', ' + c3);
console.log('OK_ACTORS', CA.__version, c1, c3);
""",
        encoding="utf-8",
    )

    run = subprocess.run(["node", str(harness)], capture_output=True, text=True)
    assert run.returncode == 0, f"Actor runtime harness failed:\n{run.stdout}\n{run.stderr}"
    assert "OK_ACTORS 5.0.1" in run.stdout, f"Unexpected harness output: {run.stdout}"
    print(f"✓ [1] cinema_actors.js v5.0.1 syntax, determinism (0 Math.random), drawSwayingFoliage & all actors verified ({run.stdout.strip()})")


def test_2_cultural_motifs_idempotent_and_brand_protected() -> None:
    sample_custom_html = """<!DOCTYPE html>
<html lang="tr">
<head><meta charset="UTF-8"><title>Scene 04</title><style>body{background:#080B11;color:#F4EEE1;}</style></head>
<body>
  <div class="cv5-stage"><h1>Mezopotamya Kronolojisi</h1></div>
</body>
</html>"""

    # 1) All 3 ornate motifs inject strictly 1 low-opacity inline <svg> block idempotently
    for motif_id in ("mesopotamian", "islamic_arabesque", "levant_hebraic"):
        once = motion_themes.retheme_and_sharpen_custom_html(
            sample_custom_html,
            theme_id="terracotta_sand",
            template_name="custom_scene_4.html",
            cultural_motif=motif_id,
        )
        twice = motion_themes.retheme_and_sharpen_custom_html(
            once,
            theme_id="terracotta_sand",
            template_name="custom_scene_4.html",
            cultural_motif=motif_id,
        )
        assert once == twice, f"Cultural motif '{motif_id}' injection is NOT idempotent!"
        assert once.count('id="cinema-cultural-motif"') == 1, f"Expected 1 motif overlay for {motif_id}"
        assert f'data-cultural-motif="{motif_id}"' in once
        assert "<svg " in once and "pointer-events:none" in once
        assert "opacity:0.20" in once, f"Motif '{motif_id}' must keep subtle 0.16-0.22 opacity"

    # 2) Switching motif replaces old one cleanly; switching to 'classic' removes it completely
    switched = motion_themes.retheme_and_sharpen_custom_html(
        motion_themes.retheme_and_sharpen_custom_html(
            sample_custom_html,
            theme_id="gold_obsidian",
            template_name="custom_scene_4.html",
            cultural_motif="mesopotamian",
        ),
        theme_id="royal_copper",
        template_name="custom_scene_4.html",
        cultural_motif="islamic_arabesque",
    )
    assert switched.count('id="cinema-cultural-motif"') == 1
    assert 'data-cultural-motif="islamic_arabesque"' in switched
    assert 'data-cultural-motif="mesopotamian"' not in switched

    cleared = motion_themes.retheme_and_sharpen_custom_html(
        switched,
        theme_id="gold_obsidian",
        template_name="custom_scene_4.html",
        cultural_motif="classic",
    )
    assert 'id="cinema-cultural-motif"' not in cleared, "classic motif must remove motif overlay completely"

    # 3) REAL brand_intro.html and brand_outro.html MUST BE 100% UNTOUCHED (byte-for-byte identical!)
    for protected_name in ("brand_intro.html", "brand_outro.html"):
        fpath = MOTION_DIR / "templates" / protected_name
        assert fpath.is_file(), f"Missing protected brand template: {fpath}"
        original = fpath.read_text(encoding="utf-8")
        for motif_id in ("mesopotamian", "islamic_arabesque", "levant_hebraic"):
            out = motion_themes.retheme_and_sharpen_custom_html(
                original,
                theme_id="terracotta_sand",
                template_name=protected_name,
                cultural_motif=motif_id,
            )
            assert out == original, f"{protected_name} was modified by motif '{motif_id}'!"
            assert 'id="cinema-cultural-motif"' not in out

    print("✓ [2] Cultural motifs (classic/mesopotamian/islamic_arabesque/levant_hebraic) idempotency & brand_intro/brand_outro immunity verified")


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="belgesel_v501_motion_") as td:
        tmp_dir = Path(td)
        test_1_cinema_actors_syntax_and_runtime(tmp_dir)
        test_2_cultural_motifs_idempotent_and_brand_protected()
    print("\n✅ ALL v5.0.1 Python Motion Actors & Cultural Architectural Motif Tests PASSED (0 live LLM, temp cleaned).")


if __name__ == "__main__":
    main()
