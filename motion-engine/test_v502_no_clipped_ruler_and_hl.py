#!/usr/bin/env python3
"""
Belgesel Stüdyosu v5.0.2 — İzole Doğrulama Paketi (0 Canlı LLM)

1. `.cv5-ruler` / `cinema_v5_kit.css` üstten harf/sayı kesilme kök çözümü:
   - Kit CSS artık sahnenin kendi <style> etiketinden ÖNCE enjekte edilir (Python + Node injector).
   - `.cv5-ruler` sabit `height: 44px` yok; `min-height: 44px; height: auto; overflow: visible`.
   - `.cv5-safe-area` artık `overflow: visible`.
   - Playwright: `rescueClippedTextContainers` kesik metin kutularını kurtarır.
2. `highlighter_doc.html` vurgulu kelime küçülmesi & nokta boşluğu kök çözümü:
   - `.hl-phrase` / `.kw-in-hl` fontu paragrafla birebir aynı kalır.
   - "çığlıktı ." yerine tertemiz "çığlıktı.".

Yalnızca tempfile.TemporaryDirectory() altında çalışır ve bitince temizlenir.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

WORKSPACE_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MOTION_DIR = os.path.join(WORKSPACE_ROOT, "motion-engine")
sys.path.insert(0, MOTION_DIR)

import render_motion  # noqa: E402

KIT_CSS_PATH = os.path.join(MOTION_DIR, "cinema_v5", "cinema_v5_kit.css")
INJECTOR_MJS = os.path.join(MOTION_DIR, "cinema_v5", "cinema_v5_injector.mjs")
HIGHLIGHTER_TPL = os.path.join(MOTION_DIR, "templates", "highlighter_doc.html")

SCENE32_HTML = """<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><title>Safon Dağı</title>
<style id="scene-own-style">
  html, body { margin: 0; width: 1920px; height: 1080px; background: #0b0d12; color: #f2e8d5; font-family: sans-serif; }
  .cv5-ruler { flex-direction: column; align-items: flex-start; gap: 10px; letter-spacing: 0.031em; padding: 12px 0 18px; }
  .metric-line { font-size: 40px; line-height: 1.2; }
  .tight-box { height: 40px; overflow: hidden; }
  .tight-box .tb-line { font-size: 30px; line-height: 1.3; display: block; }
</style>
</head>
<body>
  <div class="cv5-stage">
    <div class="cv5-safe-area">
      <div class="cv5-ruler" id="ruler">
        <span class="metric-line" id="ml1">NİRENGİ VERİSİ</span>
        <span class="metric-line" id="ml2">1.729 m</span>
        <span class="metric-line" id="ml3">120 km</span>
      </div>
      <div class="tight-box" id="tightBox">
        <span class="tb-line" id="tb1">ZİRVE KOTU</span>
        <span class="tb-line" id="tb2">1.729 m</span>
      </div>
    </div>
  </div>
  <script>window.setTime = function (t) { document.body.setAttribute('data-t', String(t)); };</script>
</body></html>
"""

LABEL_COLLISION_HTML = """<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: 1920px; height: 1080px; background: #111; color: #fff; font-family: sans-serif; }
  .label-row { position: absolute; left: 300px; top: 400px; width: 900px; height: 80px; }
  .label-row span { position: absolute; top: 0; font-size: 32px; white-space: nowrap; }
  #lblA { left: 0; } #lblB { left: 60px; }
</style></head><body>
  <div class="label-row"><span id="lblA">MÖ 9600 YILI</span><span id="lblB">ANADOLU</span></div>
</body></html>
"""

HL_EXCERPT = "Bu tapınak, karanlığa karşı verilen bir çığlıktı. Ardından derin bir sessizlik geldi."
HL_PHRASE = "verilen bir çığlıktı"


def _kit_css_ruler_block(css: str) -> str:
    m = re.search(r"\n\.cv5-ruler\s*\{([^}]*)\}", css)
    assert m, ".cv5-ruler block missing in cinema_v5_kit.css"
    return m.group(1)


def _safe_area_block(css: str) -> str:
    m = re.search(r"\n\.cv5-safe-area\s*\{([^}]*)\}", css)
    assert m, ".cv5-safe-area block missing in cinema_v5_kit.css"
    return m.group(1)


def test_static_kit_css_and_injection(tmpdir: str) -> None:
    with open(KIT_CSS_PATH, "r", encoding="utf-8-sig") as f:
        css = f.read()
    ruler = _kit_css_ruler_block(css)
    assert not re.search(r"(?<![-\w])height:\s*44px", ruler), "`.cv5-ruler { height: 44px }` crushing rule must be gone"
    assert re.search(r"min-height:\s*44px", ruler), "`.cv5-ruler` must use min-height: 44px"
    assert re.search(r"(?<![-\w])height:\s*auto", ruler), "`.cv5-ruler` must use height: auto"
    assert re.search(r"overflow:\s*visible", ruler), "`.cv5-ruler` must be overflow: visible"
    safe = _safe_area_block(css)
    assert "overflow: hidden" not in safe, "`.cv5-safe-area` must not clip with overflow: hidden"
    assert re.search(r"overflow:\s*visible", safe), "`.cv5-safe-area` must be overflow: visible"

    # Python injector: kit <style> BEFORE the scene's own <style>
    injected = render_motion.inject_cinema_v5_inline(SCENE32_HTML, template_name="custom_scene_32.html", is_custom_html=True)
    kit_idx = injected.find('data-cinema-v5-kit="1"')
    own_idx = injected.find('id="scene-own-style"')
    assert kit_idx != -1 and own_idx != -1, "Kit or scene style missing after Python injection"
    assert kit_idx < own_idx, "Python: cinema_v5_kit.css must be injected BEFORE the scene's own <style>"
    assert injected.count('data-cinema-v5-kit="1"') == 1, "Python: kit must be injected exactly once"
    again = render_motion.inject_cinema_v5_inline(injected, template_name="custom_scene_32.html", is_custom_html=True)
    assert again.count('data-cinema-v5-kit="1"') == 1, "Python: idempotency broken"

    # External <link href=cinema_v5_kit.css> placed AFTER scene style is hoisted to first position
    linked = SCENE32_HTML.replace("</head>", '<link rel="stylesheet" href="./cinema_v5_kit.css">\n</head>')
    linked_out = render_motion.inject_cinema_v5_inline(linked, template_name="custom_scene_32.html", is_custom_html=True)
    assert not re.search(r"<link\b[^>]*cinema_v5_kit\.css", linked_out), "External kit <link> must be replaced"
    assert linked_out.find('data-cinema-v5-kit="1"') < linked_out.find('id="scene-own-style"'), "Hoisted kit must precede scene style"

    # Node injector parity (0 network) — writes probe script into tmpdir only
    node = shutil.which("node")
    if node:
        scene_path = os.path.join(tmpdir, "scene32.html")
        with open(scene_path, "w", encoding="utf-8") as f:
            f.write(SCENE32_HTML)
        probe = os.path.join(tmpdir, "probe.mjs")
        inj_url = "file:///" + INJECTOR_MJS.replace("\\", "/").lstrip("/")
        with open(probe, "w", encoding="utf-8") as f:
            f.write(
                "import fs from 'node:fs';\n"
                f"import {{ injectCinemaV5 }} from {json.dumps(inj_url)};\n"
                f"const src = fs.readFileSync({json.dumps(scene_path)}, 'utf-8');\n"
                "const r = injectCinemaV5(src, { templateName: 'custom_scene_32.html', isCustomHtml: true });\n"
                "const k = r.html.indexOf('data-cinema-v5-kit=\"1\"');\n"
                "const o = r.html.indexOf('id=\"scene-own-style\"');\n"
                "const again = injectCinemaV5(r.html, { isCustomHtml: true }).html;\n"
                "const cnt = (again.match(/data-cinema-v5-kit=\"1\"/g) || []).length;\n"
                "console.log(JSON.stringify({ k, o, cnt }));\n"
            )
        out = subprocess.run([node, probe], capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)
        assert out.returncode == 0, f"Node injector probe failed: {out.stderr}"
        res = json.loads(out.stdout.strip().splitlines()[-1])
        assert 0 <= res["k"] < res["o"], f"Node: kit must precede scene <style> ({res})"
        assert res["cnt"] == 1, f"Node: kit double-injected ({res})"

    shield = render_motion.ENFORCE_SAFE_VIEWPORT_AND_LABEL_SPACING_JS
    for token in [
        "rescueClippedTextContainers",
        "isFlowTextParent",
        "isHighlighterDocDocument",
        ".kw-in-hl",
        ".hl-phrase",
        "'height', 'auto', 'important'",
        "'overflow', 'visible', 'important'",
        "MIN_SAFE_SCALE = 0.90",
    ]:
        assert token in shield, f"Missing v5.0.2 shield token: {token}"

    with open(HIGHLIGHTER_TPL, "r", encoding="utf-8-sig") as f:
        tpl = f.read()
    assert "font-size: inherit !important" in tpl, "highlighter_doc: .hl-phrase/.kw-in-hl must inherit paragraph font-size"
    assert 'data-template="highlighter_doc"' in tpl, "highlighter_doc: body data-template marker missing"
    assert 'data-cv6-flow-text="1"' in tpl, "highlighter_doc: excerpt flow-text marker missing"
    print("[PASS 1/4] Static: kit CSS min-height/overflow visible + kit-before-scene-style (Python & Node) + shield tokens")


def _launch_browser(pw):
    try:
        return pw.chromium.launch(headless=True)
    except Exception:
        return pw.chromium.launch(headless=True, channel="chrome")


def test_live_ruler_rescue(browser, tmpdir: str) -> None:
    html = render_motion.inject_cinema_v5_inline(SCENE32_HTML, template_name="custom_scene_32.html", is_custom_html=True)
    path = os.path.join(tmpdir, "scene32_injected.html")
    with open(path, "w", encoding="utf-8") as f:
        f.write(html)
    ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    try:
        page = ctx.new_page()
        page.set_content(html, wait_until="load")
        page.evaluate(render_motion.ENFORCE_SAFE_VIEWPORT_AND_LABEL_SPACING_JS)
        res = page.evaluate(
            """() => {
                const out = window.enforceSafeViewportAndLabelSpacing(0, 6);
                const ruler = document.getElementById('ruler');
                const rs = getComputedStyle(ruler);
                const rr = ruler.getBoundingClientRect();
                const lines = ['ml1','ml2','ml3'].map(id => document.getElementById(id).getBoundingClientRect());
                const tb = document.getElementById('tightBox');
                const tbr = tb.getBoundingClientRect();
                const tbLines = ['tb1','tb2'].map(id => document.getElementById(id).getBoundingClientRect());
                const sa = getComputedStyle(document.querySelector('.cv5-safe-area'));
                return {
                    rescued: out.rescuedClipped,
                    rulerHeight: rr.height,
                    rulerTop: rr.top, rulerBottom: rr.bottom,
                    rulerFlexDir: rs.flexDirection,
                    rulerLetterSpacing: rs.letterSpacing,
                    rulerOverflow: rs.overflow,
                    linesTop: Math.min(...lines.map(r => r.top)),
                    linesBottom: Math.max(...lines.map(r => r.bottom)),
                    safeOverflow: sa.overflow,
                    tbRescued: tb.getAttribute('data-cv502-rescued'),
                    tbOverflow: getComputedStyle(tb).overflow,
                    tbTop: tbr.top, tbBottom: tbr.bottom,
                    tbLinesBottom: Math.max(...tbLines.map(r => r.bottom)),
                    tbLinesTop: Math.min(...tbLines.map(r => r.top)),
                };
            }"""
        )
    finally:
        ctx.close()
    assert res["rulerFlexDir"] == "column", f"Scene CSS (flex-direction: column) must win over kit: {res}"
    assert res["rulerHeight"] > 44.5, f"Multi-line .cv5-ruler must NOT be crushed to 44px: {res}"
    assert res["rulerOverflow"] == "visible", f".cv5-ruler must be overflow visible: {res}"
    assert res["safeOverflow"] == "visible", f".cv5-safe-area must be overflow visible: {res}"
    assert res["linesTop"] >= res["rulerTop"] - 1 and res["linesBottom"] <= res["rulerBottom"] + 1, f"Ruler text clipped: {res}"
    assert res["tbRescued"] == "1" and res["tbOverflow"] == "visible", f"rescueClippedTextContainers did not un-clip tight box: {res}"
    assert res["tbLinesBottom"] <= res["tbBottom"] + 1, f"Tight box text still cut at bottom: {res}"
    assert res["rescued"] >= 1, f"Expected >= 1 rescued container: {res}"
    print(
        f"[PASS 2/4] Live Sahne #32: .cv5-ruler height={res['rulerHeight']:.0f}px (>44), scene CSS preserved, "
        f"rescueClippedTextContainers rescued={res['rescued']}"
    )


def test_live_highlighter_font_and_punct(browser, tmpdir: str) -> None:
    with open(HIGHLIGHTER_TPL, "r", encoding="utf-8-sig") as f:
        raw = f.read()
    html = render_motion.inject_cinema_actors_inline(raw)
    html = render_motion.inject_cinema_v5_inline(html, template_name="highlighter_doc.html", is_custom_html=False)
    path = os.path.join(tmpdir, "highlighter_injected.html")
    with open(path, "w", encoding="utf-8") as f:
        f.write(html)
    payload = {
        "excerpt": HL_EXCERPT,
        "highlights": [HL_PHRASE],
        "sourceLabel": "Arşiv Belgesi",
        "paperStyle": "parchment_dark",
        "durationSec": 8,
    }
    ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    try:
        page = ctx.new_page()
        page.add_init_script(f"window.__MOTION_DATA__ = {json.dumps(payload, ensure_ascii=False)};")
        page.set_content(html, wait_until="load")
        page.evaluate("(d) => { if (typeof window.initMotion === 'function') window.initMotion(d); }", payload)
        page.evaluate(render_motion.ENFORCE_SAFE_VIEWPORT_AND_LABEL_SPACING_JS)
        res = page.evaluate(
            """() => {
                const results = [];
                for (const t of [0, 2.5, 5.0, 7.8]) {
                    if (typeof window.setTime === 'function') window.setTime(t);
                    window.enforceSafeViewportAndLabelSpacing(t, 8);
                }
                const ex = document.getElementById('excerptText');
                const exFs = parseFloat(getComputedStyle(ex).fontSize);
                const hlWords = Array.from(document.querySelectorAll('.kw-in-hl'));
                const allKw = Array.from(document.querySelectorAll('.kw'));
                const hl = document.querySelector('.hl-phrase');
                const punct = document.querySelector('.kw-punct');
                const lastHl = hlWords[hlWords.length - 1];
                const gap = (punct && lastHl) ? (punct.getBoundingClientRect().left - lastHl.getBoundingClientRect().right) : null;
                return {
                    exFs,
                    hlFs: hl ? parseFloat(getComputedStyle(hl).fontSize) : null,
                    hlWordFs: hlWords.map(w => parseFloat(getComputedStyle(w).fontSize)),
                    kwFs: allKw.map(w => parseFloat(getComputedStyle(w).fontSize)),
                    inlineFs: allKw.filter(w => w.style.fontSize).length + (hl && hl.style.fontSize ? 1 : 0),
                    inlineMl: allKw.filter(w => w.style.marginLeft).length + (punct && punct.style.marginLeft ? 1 : 0),
                    shrinkMarks: document.querySelectorAll('[data-cv6-base-fs]').length,
                    hlText: hl ? hl.textContent : '',
                    punctText: punct ? punct.textContent : '',
                    text: (ex.textContent || '').replace(/\\u2060/g, ''),
                    gap,
                };
            }"""
        )
    finally:
        ctx.close()
    assert res["hlFs"] is not None, f"No .hl-phrase built: {res}"
    assert abs(res["hlFs"] - res["exFs"]) < 0.01, f".hl-phrase font shrank: {res['hlFs']} vs paragraph {res['exFs']}"
    assert res["hlWordFs"] and all(abs(x - res["exFs"]) < 0.01 for x in res["hlWordFs"]), f".kw-in-hl font shrank: {res}"
    assert all(abs(x - res["exFs"]) < 0.01 for x in res["kwFs"]), f".kw font changed: {res}"
    assert res["inlineFs"] == 0 and res["shrinkMarks"] == 0, f"Shield must never shrink highlighter words: {res}"
    assert res["inlineMl"] == 0, f"Shield must never push marginLeft into word flow: {res}"
    assert HL_PHRASE in res["hlText"], f"Highlight phrase missing: {res['hlText']!r}"
    assert "çığlıktı." in res["text"], f"Expected clean 'çığlıktı.': {res['text']!r}"
    assert "çığlıktı ." not in res["text"], f"Stray space before punctuation: {res['text']!r}"
    assert not re.search(r"\s+[.,;!?]", res["text"]), f"Stray space before any punctuation: {res['text']!r}"
    assert res["punctText"].replace("\u2060", "") == ".", f"Punctuation capsule wrong: {res['punctText']!r}"
    assert res["gap"] is not None and res["gap"] < 2.0, f"Visual gap before '.' too large: {res['gap']}px"
    print(
        f"[PASS 3/4] Live highlighter_doc: .hl-phrase/.kw-in-hl {res['exFs']:.0f}px == paragraph, "
        f"0 shrink/marginLeft, 'çığlıktı.' gap={res['gap']:.2f}px"
    )


def test_live_label_collision_still_works(browser) -> None:
    ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    try:
        page = ctx.new_page()
        page.set_content(LABEL_COLLISION_HTML, wait_until="load")
        page.evaluate(render_motion.ENFORCE_SAFE_VIEWPORT_AND_LABEL_SPACING_JS)
        res = page.evaluate(
            """() => {
                const out = window.enforceSafeViewportAndLabelSpacing(0, 6);
                const a = document.getElementById('lblA').getBoundingClientRect();
                const b = document.getElementById('lblB').getBoundingClientRect();
                return { sep: out.separatedGroups, gap: b.left - a.right };
            }"""
        )
    finally:
        ctx.close()
    assert res["sep"] >= 1 and res["gap"] >= 0, f"Real absolute label collisions must still be separated: {res}"
    print(f"[PASS 4/4] Regression: real absolute label collision still separated (gap={res['gap']:.1f}px)")


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="belgeselci_v502_") as tmpdir:
        test_static_kit_css_and_injection(tmpdir)
        from playwright.sync_api import sync_playwright

        with sync_playwright() as pw:
            browser = _launch_browser(pw)
            try:
                test_live_ruler_rescue(browser, tmpdir)
                test_live_highlighter_font_and_punct(browser, tmpdir)
                test_live_label_collision_still_works(browser)
            finally:
                browser.close()
    assert not os.path.exists(tmpdir), "Temporary directory must be cleaned up"
    print("\nALL 4/4 v5.0.2 isolated tests PASSED (0 live LLM calls, tempdir cleaned).")


if __name__ == "__main__":
    main()
