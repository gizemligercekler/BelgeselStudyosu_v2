#!/usr/bin/env node
/**
 * Belgesel Stüdyosu — v4.3-C Isolated Test Suite (Cinema v5 Motion Engine)
 *
 * Rules obeyed strictly:
 *  - Runs 100% inside os.tmpdir() and cleans up in finally {}
 *  - ZERO live LLM / API / network calls
 *  - ZERO touches to projects/gobeklitepe_belgeseli/ or media-library/
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  CINEMA_V5_KIT_CSS_PATH,
  CINEMA_V5_RUNTIME_JS_PATH,
  CINEMA_V5_VERSION,
  computeCinemaV5CacheHash,
  injectCinemaV5,
  isCinemaV5Html,
  isProtectedBrandTemplate,
} from './cinema_v5/cinema_v5_injector.mjs';
import {
  V5_DEMO_TEMPLATES,
  buildRenderMotionArgs,
  resolveDemoTemplatePath,
} from './render_v5_demo.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function makeStyleBag() {
  const map = new Map();
  return {
    _map: map,
    transform: '',
    filter: '',
    opacity: '',
    width: '',
    display: '',
    strokeDasharray: '',
    strokeDashoffset: '',
    setProperty(k, v) {
      map.set(String(k), String(v));
    },
    getPropertyValue(k) {
      return map.get(String(k)) || '';
    },
  };
}

function makeMockElement(tagName, attrs = {}, className = '') {
  const attrMap = new Map(Object.entries(attrs));
  const classSet = new Set(String(className || '').split(/\s+/).filter(Boolean));
  const drawCalls = [];
  const el = {
    tagName: String(tagName || 'DIV').toUpperCase(),
    id: attrs.id || '',
    attrs: attrMap,
    style: makeStyleBag(),
    children: [],
    textContent: '',
    innerHTML: '',
    width: Number(attrs.width) || 1920,
    height: Number(attrs.height) || 1080,
    complete: false,
    naturalWidth: 0,
    _drawCalls: drawCalls,
    get className() {
      return Array.from(classSet).join(' ');
    },
    set className(v) {
      classSet.clear();
      String(v || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => classSet.add(c));
    },
    classList: {
      add(c) {
        classSet.add(c);
      },
      remove(c) {
        classSet.delete(c);
      },
      contains(c) {
        return classSet.has(c);
      },
    },
    getAttribute(k) {
      return attrMap.has(k) ? String(attrMap.get(k)) : null;
    },
    setAttribute(k, v) {
      attrMap.set(k, String(v));
    },
    removeAttribute(k) {
      attrMap.delete(k);
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    getTotalLength() {
      return 1000;
    },
    querySelector(sel) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return this.children.find((c) => c.classList.contains(cls)) || makeMockElement('SPAN', {}, cls);
      }
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getContext(kind) {
      if (kind !== '2d') return null;
      return {
        fillStyle: '',
        clearRect() {
          drawCalls.length = 0;
        },
        save() {},
        restore() {},
        beginPath() {},
        arc(x, y, r) {
          drawCalls.push({ x: Number(x.toFixed(3)), y: Number(y.toFixed(3)), r: Number(r.toFixed(3)) });
        },
        fill() {},
      };
    },
  };
  return el;
}

function createCinemaV5Sandbox() {
  const stage = makeMockElement(
    'DIV',
    { id: 'stage', 'data-cam-pan-x': '64', 'data-cam-pan-y': '18', 'data-cam-zoom': '0.045' },
    'cv5-stage'
  );
  const bgLayer = makeMockElement(
    'DIV',
    { 'data-depth': '0.15', 'data-rack-focus': 'bg', 'data-rack-max-blur': '4.6' },
    'cv5-layer cv5-rack-bg'
  );
  const midLayer = makeMockElement('DIV', { 'data-depth': '0.50' }, 'cv5-layer');
  const fgLayer = makeMockElement(
    'DIV',
    { 'data-depth': '0.85', 'data-rack-focus': 'fg', 'data-rack-max-blur': '3.8' },
    'cv5-layer cv5-rack-fg'
  );
  const lightShaft = makeMockElement('DIV', {}, 'cv5-light-shaft');
  const dustCanvas = makeMockElement('CANVAS', { width: '1920', height: '1080', 'data-dust-count': '24' }, 'cv5-dust-canvas');

  const allNodes = [stage, bgLayer, midLayer, fgLayer, lightShaft, dustCanvas];
  const byId = new Map([['stage', stage]]);
  const docEl = { style: makeStyleBag() };

  const document = {
    documentElement: docEl,
    getElementById(id) {
      if (!byId.has(id)) {
        byId.set(id, makeMockElement('DIV', { id }));
      }
      return byId.get(id);
    },
    createElement(tag) {
      return makeMockElement(tag);
    },
    querySelector(sel) {
      if (sel === '.cv5-stage') return stage;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-depth]') return [bgLayer, midLayer, fgLayer];
      if (sel.includes('[data-rack-focus]')) return [bgLayer, fgLayer];
      if (sel === '.cv5-light-shaft') return [lightShaft];
      if (sel === '.cv5-dust-canvas') return [dustCanvas];
      return allNodes;
    },
  };

  const windowObj = {
    __CV5_HEADLESS__: true,
    __MOTION_DATA__: {},
    document,
    navigator: { webdriver: true },
    addEventListener() {},
  };
  windowObj.window = windowObj;

  const runtimeSrc = fs.readFileSync(CINEMA_V5_RUNTIME_JS_PATH, 'utf-8');
  const ctx = vm.createContext({
    window: windowObj,
    document,
    navigator: windowObj.navigator,
    Math,
    Number,
    String,
    Array,
    Object,
    Boolean,
    console,
  });
  vm.runInContext(runtimeSrc, ctx);

  return { window: windowObj, stage, bgLayer, midLayer, fgLayer, lightShaft, dustCanvas, docEl, ctx };
}

function parseTranslateX(transformStr) {
  const m = String(transformStr || '').match(/translate3d\(\s*([+-]?\d+(?:\.\d+)?)px/i);
  assert.ok(m, `Expected translate3d() in transform, got: ${transformStr}`);
  return Number(m[1]);
}

function parseBlurPx(filterStr) {
  const m = String(filterStr || '').match(/blur\(\s*([+-]?\d+(?:\.\d+)?)px\s*\)/i);
  assert.ok(m, `Expected blur() in filter, got: ${filterStr}`);
  return Number(m[1]);
}

function detectPlaywrightChromium() {
  const pyBin = process.platform === 'win32' ? 'python' : 'python3';
  const probe = spawnSync(
    pyBin,
    [
      '-c',
      'from playwright.sync_api import sync_playwright; p = sync_playwright().start(); b = p.chromium.launch(headless=True); b.close(); p.stop(); print("OK")',
    ],
    { encoding: 'utf-8', timeout: 25_000 }
  );
  return {
    available: probe.status === 0 && (probe.stdout || '').includes('OK'),
    pyBin,
    reason: (probe.stderr || probe.stdout || '').trim().split('\n').slice(-1)[0] || 'unavailable',
  };
}

async function runTests() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v43c_cinema_v5_'));
  let chromiumFrameCheckStatus = 'NOT_RUN';

  try {
    console.log(`\n=== v4.3-C Cinema v5 Isolated Test Suite (tmp=${tmpRoot}) ===\n`);

    // -----------------------------------------------------------------------
    // TEST 1: cinema_v5_injector — single injection, idempotency, brand guard, SHA-256 hash
    // -----------------------------------------------------------------------
    {
      const sampleV5 = `<!DOCTYPE html><html lang="tr"><head><meta charset="UTF-8"><title>Test v5</title></head><body><div class="cv5-stage"><div class="cv5-layer" data-depth="0.15"></div><div class="cv5-layer" data-depth="0.50"></div><div class="cv5-layer" data-depth="0.85"><div class="cv5-safe-area"><h1>Test Başlık</h1></div></div></div><script>window.setTime=function(t,d){};</script></body></html>`;

      const first = injectCinemaV5(sampleV5, { isCustomHtml: true });
      assert.equal(first.injected, true, 'First injection must succeed');
      assert.equal(first.isV5, true, 'Must detect v5 HTML');
      assert.equal((first.html.match(/data-cinema-v5-kit="1"/g) || []).length, 1, 'Kit CSS injected once');
      assert.equal((first.html.match(/data-cinema-v5-runtime="1"/g) || []).length, 1, 'Runtime JS injected once');
      assert.ok(first.html.includes('window.__CINEMA_V5_TICK'), 'Runtime API must be embedded');

      // Re-inject must be strictly idempotent (zero double injection)
      const second = injectCinemaV5(first.html, { isCustomHtml: true });
      assert.equal(second.injected, false, 'Second injection must skip');
      assert.equal(second.skippedReason, 'already_injected');
      assert.equal((second.html.match(/data-cinema-v5-kit="1"/g) || []).length, 1, 'No double kit CSS');
      assert.equal((second.html.match(/data-cinema-v5-runtime="1"/g) || []).length, 1, 'No double runtime JS');

      // Protected brand_intro, brand_outro, youtube_cta_overlay MUST be untouched byte-for-byte
      for (const brandFile of ['brand_intro.html', 'brand_outro.html', 'youtube_cta_overlay.html']) {
        const p = path.join(__dirname, 'templates', brandFile);
        if (fs.existsSync(p)) {
          const raw = fs.readFileSync(p, 'utf-8');
          assert.equal(isProtectedBrandTemplate(raw, brandFile), true, `${brandFile} must be protected`);
          const res = injectCinemaV5(raw, { templateName: brandFile, isCustomHtml: true });
          assert.equal(res.injected, false, `${brandFile} must never be injected`);
          assert.equal(res.skippedReason, 'protected_brand_or_cta');
          assert.equal(res.html, raw, `${brandFile} HTML must remain byte-for-byte identical`);
        }
      }

      // SHA-256 cache hash includes Cinema v5 version ONLY for v5 custom_html
      const v5Hash = computeCinemaV5CacheHash({ html: sampleV5, isCustomHtml: true, durationSec: 6 });
      assert.equal(v5Hash.includesCinemaV5Version, true);
      assert.equal(v5Hash.version, CINEMA_V5_VERSION);
      assert.equal(v5Hash.hash.length, 64);

      const legacyHtml = '<!DOCTYPE html><html lang="tr"><body><div class="card">Eski v4</div></body></html>';
      assert.equal(isCinemaV5Html(legacyHtml), false);
      const legacyHash = computeCinemaV5CacheHash({ html: legacyHtml, isCustomHtml: true, durationSec: 6 });
      assert.equal(legacyHash.includesCinemaV5Version, false);
      assert.equal(legacyHash.version, null);

      const brandHash = computeCinemaV5CacheHash({
        html: '<title>Brand Intro</title><img id="brandLogo" />',
        isCustomHtml: true,
        templateName: 'brand_intro.html',
        durationSec: 5,
      });
      assert.equal(brandHash.includesCinemaV5Version, false);

      // Verify Python render_motion.py mirror matches Node injector behavior
      const pyBin = process.platform === 'win32' ? 'python' : 'python3';
      const pyCheck = spawnSync(
        pyBin,
        [
          '-c',
          [
            `import sys; sys.path.insert(0, ${JSON.stringify(__dirname)})`,
            'import render_motion as rm',
            'from pathlib import Path',
            'sample = "<!doctype html><html><head></head><body><div class=\\"cv5-stage\\"><div data-depth=\\"0.15\\"></div></div></body></html>"',
            'out1 = rm.inject_cinema_v5_inline(sample, is_custom_html=True)',
            'out2 = rm.inject_cinema_v5_inline(out1, is_custom_html=True)',
            'assert out1.count("data-cinema-v5-kit=\\"1\\"") == 1',
            'assert out2.count("data-cinema-v5-kit=\\"1\\"") == 1',
            'assert out2.count("data-cinema-v5-runtime=\\"1\\"") == 1',
            'intro = (Path(rm.TEMPLATES_DIR) / "brand_intro.html").read_text(encoding="utf-8-sig")',
            'assert rm.inject_cinema_v5_inline(intro, template_name="brand_intro.html", is_custom_html=True) == intro',
            'h_v5, is_v5 = rm.compute_cinema_v5_cache_hash(sample, is_custom_html=True, duration_sec=6.0)',
            'assert is_v5 and len(h_v5) == 64',
            'print("PY_INJECTOR_OK")',
          ].join('; '),
        ],
        { encoding: 'utf-8' }
      );
      assert.equal(pyCheck.status, 0, `Python render_motion injector check failed: ${pyCheck.stderr}`);
      assert.ok(pyCheck.stdout.includes('PY_INJECTOR_OK'));

      console.log('PASS [1/5]: cinema_v5_injector (single injection, zero duplicates, brand_intro/outro/CTA protected, SHA-256 v5-scoped, Python parity)');
    }

    // -----------------------------------------------------------------------
    // TEST 2: Deterministic clock, 2.5D parallax depth separation, rack-focus blur
    // -----------------------------------------------------------------------
    {
      const runtimeSrc = fs.readFileSync(CINEMA_V5_RUNTIME_JS_PATH, 'utf-8');
      assert.equal(/Math\.random\s*\(/.test(runtimeSrc), false, 'cinema_v5_runtime.js must NOT use Math.random()');
      assert.equal(/setInterval\s*\(/.test(runtimeSrc), false, 'cinema_v5_runtime.js must NOT use setInterval()');

      const sb = createCinemaV5Sandbox();
      assert.equal(typeof sb.window.__CINEMA_V5_TICK, 'function');
      assert.equal(typeof sb.window.setTime, 'function');

      // Determinism: 2 consecutive calls at exact same t produce identical transform, blur, and dust coords
      const snapA = sb.window.__CINEMA_V5_TICK(3.0, 6.0);
      const stateA = {
        bgT: sb.bgLayer.style.transform,
        fgT: sb.fgLayer.style.transform,
        bgF: sb.bgLayer.style.filter,
        fgF: sb.fgLayer.style.filter,
        dust: JSON.stringify(sb.dustCanvas._drawCalls),
      };
      const snapB = sb.window.__CINEMA_V5_TICK(3.0, 6.0);
      const stateB = {
        bgT: sb.bgLayer.style.transform,
        fgT: sb.fgLayer.style.transform,
        bgF: sb.bgLayer.style.filter,
        fgF: sb.fgLayer.style.filter,
        dust: JSON.stringify(sb.dustCanvas._drawCalls),
      };
      assert.deepEqual(snapA, snapB, 'Same timestamp must produce identical snapshot');
      assert.deepEqual(stateA, stateB, 'Same timestamp must produce bit-for-bit identical DOM & canvas output (0 jitter)');
      assert.ok(sb.dustCanvas._drawCalls.length >= 12, 'Deterministic dust particles should draw');

      // Parallax & rack-focus progression across t=0.0s, t=3.0s, t=5.8s
      const samples = [];
      for (const t of [0.0, 3.0, 5.8]) {
        sb.window.__CINEMA_V5_TICK(t, 6.0);
        samples.push({
          t,
          xBg: parseTranslateX(sb.bgLayer.style.transform),
          xMid: parseTranslateX(sb.midLayer.style.transform),
          xFg: parseTranslateX(sb.fgLayer.style.transform),
          blurBg: parseBlurPx(sb.bgLayer.style.filter),
          blurFg: parseBlurPx(sb.fgLayer.style.filter),
        });
      }

      const deltaBg = Math.abs(samples[2].xBg - samples[0].xBg);
      const deltaMid = Math.abs(samples[2].xMid - samples[0].xMid);
      const deltaFg = Math.abs(samples[2].xFg - samples[0].xFg);

      assert.ok(deltaBg > 5, `Background layer (0.15) must move smoothly: delta=${deltaBg}`);
      assert.ok(deltaMid > deltaBg * 2.5, `Mid layer (0.50) must move faster than 0.15: ${deltaMid} vs ${deltaBg}`);
      assert.ok(deltaFg > deltaBg * 4.5, `Foreground layer (0.85) must travel much further than 0.15: ${deltaFg} vs ${deltaBg}`);
      assert.ok(samples[0].xFg < samples[1].xFg && samples[1].xFg < samples[2].xFg, 'Monotonic smooth parallax progression');

      // Rack-focus check: BG softens from t=0 -> t=5.8 while FG sharpens from t=0 -> t=3.0
      assert.ok(
        samples[2].blurBg > samples[0].blurBg + 2.0,
        `BG rack-focus must smoothly soften (${samples[0].blurBg}px -> ${samples[2].blurBg}px)`
      );
      assert.ok(
        samples[0].blurFg > samples[1].blurFg + 2.0,
        `FG rack-focus must smoothly pull into focus (${samples[0].blurFg}px -> ${samples[1].blurFg}px)`
      );

      console.log(
        `PASS [2/5]: Deterministic clock & 2.5D parallax/rack-focus (0 jitter; Δx@0.15=${deltaBg.toFixed(1)}px, Δx@0.85=${deltaFg.toFixed(1)}px; BG blur ${samples[0].blurBg.toFixed(2)}->${samples[2].blurBg.toFixed(2)}px; FG blur ${samples[0].blurFg.toFixed(2)}->${samples[1].blurFg.toFixed(2)}px)`
      );
    }

    // -----------------------------------------------------------------------
    // TEST 3: All 5 Universal Reference v5 Templates Structural & Offline Verification + Demo CLI
    // -----------------------------------------------------------------------
    {
      const kitCss = fs.readFileSync(CINEMA_V5_KIT_CSS_PATH, 'utf-8');
      assert.ok(kitCss.includes('feTurbulence'), 'cinema_v5_kit.css must contain offline SVG feTurbulence film grain');
      assert.equal(/@import\s+url\s*\(\s*["']?https?:/i.test(kitCss), false, 'Kit CSS must not import remote fonts/CSS');

      const expectedTemplates = [
        'editorial_timeline_v5',
        'horizon_silhouette_v5',
        'photo_callout_v5',
        'editorial_map_v5',
        'versus_split_v5',
      ];
      assert.deepEqual(
        [...V5_DEMO_TEMPLATES],
        expectedTemplates,
        `V5_DEMO_TEMPLATES must include all 5 universal templates: ${expectedTemplates.join(', ')}`
      );

      const forbiddenEnglishRe = /\b(?:ARCHIVAL RECORD|TIMELINE|SCENE TIME|SAHNE ZAMANI|BELGESEL ANLATIMI)\b/i;

      for (const tplName of V5_DEMO_TEMPLATES) {
        const { htmlPath } = resolveDemoTemplatePath(tplName);
        const raw = fs.readFileSync(htmlPath, 'utf-8');

        // Zero external http(s) calls in templates
        assert.equal(/https?:\/\//i.test(raw), false, `${tplName} must have 0 http:// or https:// URLs`);
        // Zero Math.random / setInterval
        assert.equal(/Math\.random\s*\(/.test(raw), false, `${tplName} must not use Math.random()`);
        assert.equal(/setInterval\s*\(/.test(raw), false, `${tplName} must not use setInterval()`);
        // Structural Cinema v5 contract
        assert.ok(/class="[^"]*\bcv5-stage\b/.test(raw), `${tplName} must contain .cv5-stage`);
        assert.ok(/class="[^"]*\bcv5-safe-area\b/.test(raw), `${tplName} must contain .cv5-safe-area`);
        const depths = new Set(Array.from(raw.matchAll(/data-depth="([0-9.]+)"/g)).map((m) => m[1]));
        assert.ok(depths.size >= 3, `${tplName} must have >= 3 distinct data-depth layers (found ${depths.size})`);
        assert.ok(/data-rack-focus="/.test(raw), `${tplName} must contain data-rack-focus`);
        assert.ok(/window\.setTime\s*=/.test(raw), `${tplName} must define window.setTime`);
        // 100% Turkish & zero forbidden debug/English labels
        assert.ok(/[ÇĞİÖŞÜçğıöşü]/.test(raw), `${tplName} must contain authentic Turkish characters`);
        assert.equal(forbiddenEnglishRe.test(raw), false, `${tplName} must not contain forbidden English/debug labels`);

        // Specific v4.3-D checks for the 2 new universal templates
        if (tplName === 'editorial_map_v5') {
          assert.ok(/stroke-dashoffset|strokeDashoffset/.test(raw), 'editorial_map_v5 must animate route arc via stroke-dashoffset');
          assert.ok(/__CINEMA_V5_TICK/.test(raw), 'editorial_map_v5 must hook into __CINEMA_V5_TICK');
        }
        if (tplName === 'versus_split_v5') {
          assert.ok(/stroke-dashoffset|strokeDashoffset/.test(raw), 'versus_split_v5 must draw center balance axis deterministically');
          assert.ok(/__CINEMA_V5_TICK/.test(raw), 'versus_split_v5 must hook into __CINEMA_V5_TICK');
        }

        // Verify demo CLI arg builder points safely into tmpRoot
        const demoOut = path.join(tmpRoot, `${tplName}.mp4`);
        const cliArgs = buildRenderMotionArgs({ htmlPath, outPath: demoOut, durationSec: 6 });
        assert.ok(cliArgs.includes('--custom-html'));
        assert.ok(cliArgs.includes(path.resolve(htmlPath)));
        assert.ok(cliArgs.includes(path.resolve(demoOut)));
      }

      // Verify render_v5_demo.mjs --help lists both new templates
      const helpProc = spawnSync(process.execPath, [path.join(__dirname, 'render_v5_demo.mjs'), '--help'], {
        encoding: 'utf-8',
      });
      assert.equal(helpProc.status, 0, 'render_v5_demo.mjs --help must exit 0');
      assert.ok(helpProc.stdout.includes('editorial_map_v5'), '--help must mention editorial_map_v5');
      assert.ok(helpProc.stdout.includes('versus_split_v5'), '--help must mention versus_split_v5');

      console.log('PASS [3/5]: All 5 universal v5 templates verified (100% offline, Turkish, >=3 depth layers, cv5-safe-area, rack-focus, 0 Math.random, demo CLI ready)');
    }

    // -----------------------------------------------------------------------
    // TEST 4: Real Chromium 1920x1080 3-frame test (if installed) OR honest log + full VM template simulation
    // -----------------------------------------------------------------------
    {
      const probe = detectPlaywrightChromium();
      if (probe.available) {
        const pyScript = `
import hashlib, json, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

html_path = Path(sys.argv[1])
out_dir = Path(sys.argv[2])
console_errs = []
page_errs = []
hashes = []
overflows = []

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    ctx = b.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    page = ctx.new_page()
    page.on("console", lambda m: console_errs.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: page_errs.append(str(e)))
    page.add_init_script("window.__MOTION_DATA__ = {};")
    page.set_content(html_path.read_text(encoding="utf-8"), wait_until="load", timeout=30000)
    for t in (0.5, 3.0, 5.5):
        page.evaluate("([t, d]) => window.setTime(t, d)", [t, 6.0])
        ov = page.evaluate("""() => {
            const safe = document.querySelector('.cv5-safe-area');
            if (!safe) return { ok: false, reason: 'missing_safe_area' };
            const r = safe.getBoundingClientRect();
            return {
                ok: safe.scrollWidth <= safe.clientWidth + 2 && safe.scrollHeight <= safe.clientHeight + 2 && r.left >= 150 && r.right <= 1770,
                sw: safe.scrollWidth, cw: safe.clientWidth, sh: safe.scrollHeight, ch: safe.clientHeight
            };
        }""")
        overflows.append(ov)
        png = page.screenshot(type="png", animations="disabled")
        (out_dir / f"frame_{t}.png").write_bytes(png)
        hashes.append(hashlib.sha256(png).hexdigest())
    b.close()

print(json.dumps({"consoleErrs": console_errs, "pageErrs": page_errs, "hashes": hashes, "overflows": overflows}))
`;
        for (const tplName of V5_DEMO_TEMPLATES) {
          const tplInfo = resolveDemoTemplatePath(tplName);
          const injected = injectCinemaV5(fs.readFileSync(tplInfo.htmlPath, 'utf-8'), { isCustomHtml: true }).html;
          const tempHtml = path.join(tmpRoot, `chromium_probe_${tplName}.html`);
          fs.writeFileSync(tempHtml, injected, 'utf-8');
          const run = spawnSync(probe.pyBin, ['-c', pyScript, tempHtml, tmpRoot], {
            encoding: 'utf-8',
            timeout: 60_000,
          });
          assert.equal(run.status, 0, `Chromium frame render failed (${tplName}): ${run.stderr}`);
          const report = JSON.parse(run.stdout.trim());
          assert.equal(report.consoleErrs.length, 0, `Console errors (${tplName}): ${report.consoleErrs.join('; ')}`);
          assert.equal(report.pageErrs.length, 0, `Page errors (${tplName}): ${report.pageErrs.join('; ')}`);
          assert.equal(new Set(report.hashes).size, 3, `${tplName}: all 3 frames (0.5s, 3.0s, 5.5s) must have distinct rendered pixels`);
          for (const ov of report.overflows) {
            assert.equal(ov.ok, true, `Overflow detected in cv5-safe-area (${tplName}): ${JSON.stringify(ov)}`);
          }
        }
        chromiumFrameCheckStatus = `RAN_AND_PASSED (${V5_DEMO_TEMPLATES.length} templates x 3 1920x1080 frames verified: 0 errors, 0 overflow, distinct parallax frames)`;
        console.log(`PASS [4/5]: Chromium 1920x1080 3-frame test ${chromiumFrameCheckStatus}`);
      } else {
        // Honest fallback: execute all 5 injected templates' inline scripts + Cinema v5 runtime in VM across t=0.5, 3.0, 5.5
        for (const tplName of V5_DEMO_TEMPLATES) {
          const { htmlPath } = resolveDemoTemplatePath(tplName);
          const injected = injectCinemaV5(fs.readFileSync(htmlPath, 'utf-8'), { isCustomHtml: true }).html;
          const scripts = Array.from(injected.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)).map((m) => m[1]);
          assert.ok(scripts.length >= 2, `${tplName} injected HTML must contain scene + Cinema v5 runtime scripts`);

          const sb = createCinemaV5Sandbox();
          // Re-run cleanly with template's own script BEFORE cinema_v5_runtime
          const freshSb = (() => {
            const stage = makeMockElement('DIV', { id: 'stage', 'data-cam-pan-x': '64', 'data-cam-pan-y': '18', 'data-cam-zoom': '0.045' }, 'cv5-stage');
            const bg = makeMockElement('DIV', { 'data-depth': '0.15', 'data-rack-focus': 'bg', 'data-rack-max-blur': '4.5' }, 'cv5-layer cv5-rack-bg');
            const fg = makeMockElement('DIV', { 'data-depth': '0.80', 'data-rack-focus': 'fg', 'data-rack-max-blur': '3.5' }, 'cv5-layer cv5-rack-fg');
            const byId = new Map([['stage', stage]]);
            const doc = {
              documentElement: { style: makeStyleBag() },
              getElementById(id) {
                if (!byId.has(id)) byId.set(id, makeMockElement('DIV', { id }));
                return byId.get(id);
              },
              createElement(tag) {
                return makeMockElement(tag);
              },
              createElementNS(_ns, tag) {
                return makeMockElement(tag);
              },
              querySelector(sel) {
                return sel === '.cv5-stage' ? stage : null;
              },
              querySelectorAll(sel) {
                if (sel === '[data-depth]') return [bg, fg];
                if (sel.includes('[data-rack-focus]')) return [bg, fg];
                return [];
              },
            };
            const win = { __CV5_HEADLESS__: true, __MOTION_DATA__: {}, document: doc, navigator: { webdriver: true }, addEventListener() {} };
            win.window = win;
            const ctx = vm.createContext({ window: win, document: doc, navigator: win.navigator, Math, Number, String, Array, Object, Boolean, console });
            for (const code of scripts) {
              vm.runInContext(code, ctx);
            }
            return { win, bg, fg };
          })();

          const frames = [];
          for (const t of [0.5, 3.0, 5.5]) {
            freshSb.win.setTime(t, 6.0);
            frames.push(`${freshSb.bg.style.transform}|${freshSb.fg.style.transform}|${freshSb.bg.style.filter}`);
          }
          assert.equal(new Set(frames).size, 3, `${tplName} must produce 3 distinct deterministic states across t=0.5, 3.0, 5.5`);
          assert.ok(sb.window.__CINEMA_V5_VERSION === CINEMA_V5_VERSION);
        }
        chromiumFrameCheckStatus = `SKIPPED_NO_CHROMIUM_IN_CLOUD (${probe.reason}); full DOM/JS VM simulation across all ${V5_DEMO_TEMPLATES.length} templates PASSED`;
        console.log(`PASS [4/5]: ${chromiumFrameCheckStatus}`);
      }
    }

    // -----------------------------------------------------------------------
    // TEST 5: Prompt & Harness Constitution Check (2D sticker ban + cv5-stage + allowFlashFallback: false)
    // -----------------------------------------------------------------------
    {
      const scenePlannerHarness = fs.readFileSync(path.join(REPO_ROOT, 'harnesses', '02_scene_planner.md'), 'utf-8');
      const qaAuditorHarness = fs.readFileSync(path.join(REPO_ROOT, 'harnesses', '04_qa_auditor.md'), 'utf-8');
      const serverTs = fs.readFileSync(path.join(REPO_ROOT, 'belgeselci', 'server.ts'), 'utf-8');
      const qualityAuditorTs = fs.readFileSync(path.join(REPO_ROOT, 'belgeselci', 'server', 'qualityAuditor.ts'), 'utf-8');

      assert.match(scenePlannerHarness, /Düz 2D Çıkartma Yasağı/i, '02_scene_planner.md must ban flat 2D stickers');
      assert.match(scenePlannerHarness, /cv5-stage/i, '02_scene_planner.md must require cv5-stage');
      assert.match(scenePlannerHarness, /cv5-safe-area/i, '02_scene_planner.md must require cv5-safe-area');

      assert.match(qaAuditorHarness, /Düz 2D Çıkartma/i, '04_qa_auditor.md must cover flat 2D sticker warning');
      assert.match(qaAuditorHarness, /Sinema v5/i, '04_qa_auditor.md must exempt Cinema v5 layered infographics');

      assert.match(serverTs, /ZORUNLU SİNEMA v5 STANDARDI & DÜZ 2D ÇIKARTMA YASAĞI/i, 'server.ts custom_html prompt must enforce Cinema v5 & 2D sticker ban');
      assert.match(serverTs, /cv5-stage/i, 'server.ts custom_html prompt must require cv5-stage');
      assert.match(serverTs, /cv5-safe-area/i, 'server.ts custom_html prompt must require cv5-safe-area');
      assert.match(serverTs, /data-depth="0\.15"/i, 'server.ts custom_html prompt must specify depth layers');
      assert.match(serverTs, /5 Evrensel Sinema v5 Arketipi/i, 'server.ts custom_html prompt must list all 5 Cinema v5 archetypes');
      assert.match(serverTs, /Topografik Harita/i, 'server.ts custom_html prompt must mention Topografik Harita archetype');
      assert.match(serverTs, /İkili Karşılaştırma/i, 'server.ts custom_html prompt must mention İkili Karşılaştırma archetype');

      assert.match(qualityAuditorTs, /QA_HTML_FIX_ALLOW_FLASH_FALLBACK\s*=\s*false/, 'fixSceneCustomHtmlWithAi must enforce allowFlashFallback: false');
      assert.match(qualityAuditorTs, /cv5-stage/i, 'buildQaHtmlFixPrompt must preserve Cinema v5 structure');
      assert.match(qualityAuditorTs, /cv5-safe-area/i, 'buildQaHtmlFixPrompt must preserve 8% safe area');

      console.log('PASS [5/5]: Prompt & harness constitution verified (5 Cinema v5 archetypes, 2D sticker ban, cv5-stage, cv5-safe-area, allowFlashFallback: false)');
    }

    console.log('\n============================================================');
    console.log('ALL v4.3-C CINEMA v5 ISOLATED TESTS PASSED (5/5 OK)');
    console.log(`Chromium 1920x1080 status: ${chromiumFrameCheckStatus}`);
    console.log('============================================================\n');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('\n[v4.3-C TEST FAILED]:', err);
  process.exit(1);
});
