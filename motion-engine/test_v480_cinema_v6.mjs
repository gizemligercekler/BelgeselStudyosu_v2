#!/usr/bin/env node
/**
 * Belgesel Stüdyosu v4.8.0 — Motion Engine v6 İzole Doğrulama Test Paketi
 * - 0 canlı LLM çağrısı, yalnızca os.tmpdir() altında geçici dosya/test çalışma alanı
 * - projects/gobeklitepe_belgeseli/ ve media-library/ klasörlerine ASLA dokunmaz
 * - finally bloğunda tüm geçici klasörleri temizler
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function resolvePythonBin() {
  const candidates =
    process.platform === 'win32'
      ? ['python', 'python3', 'py']
      : ['python3', 'python'];
  for (const bin of candidates) {
    const probe = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    if (!probe.error && probe.status === 0) {
      return bin;
    }
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

import {
  CINEMA_V5_VERSION,
  CINEMA_V6_VERSION,
  injectCinemaV5,
  isProtectedBrandTemplate,
} from './cinema_v5/cinema_v5_injector.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function createMockCanvasAndCtx() {
  const ops = [];
  const makeGrad = (kind, args) => {
    const stops = [];
    return {
      kind,
      args,
      stops,
      addColorStop(offset, color) {
        stops.push([offset, color]);
      },
    };
  };
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    clearRect(...a) { ops.push(['clearRect', a]); },
    fillRect(...a) { ops.push(['fillRect', a]); },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    moveTo(...a) { ops.push(['moveTo', a]); },
    lineTo(...a) { ops.push(['lineTo', a]); },
    arc(...a) { ops.push(['arc', a.map((n) => Number(n.toFixed(3)))]); },
    ellipse(...a) { ops.push(['ellipse', a.map((n) => Number(n.toFixed(3)))]); },
    fill() { ops.push(['fill', typeof ctx.fillStyle === 'string' ? ctx.fillStyle : ctx.fillStyle?.kind]); },
    stroke() { ops.push(['stroke']); },
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    translate(...a) { ops.push(['translate', a]); },
    rotate(a) { ops.push(['rotate', Number(a.toFixed(4))]); },
    createLinearGradient(...a) { return makeGrad('linear', a); },
    createRadialGradient(...a) { return makeGrad('radial', a); },
  };
  const canvas = {
    width: 1920,
    height: 1080,
    getAttribute: () => null,
    getContext(type) {
      return type === '2d' ? ctx : null;
    },
    _ops: ops,
  };
  return { canvas, ctx, ops };
}

function createSandboxForRuntime(runtimeCode) {
  const attrs = new Map();
  const mockDocument = {
    documentElement: {
      setAttribute: (k, v) => attrs.set(k, v),
      getAttribute: (k) => attrs.get(k) || null,
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener: () => {},
    readyState: 'complete',
  };
  let mathRandomCalls = 0;
  const strictMath = Object.create(Math);
  strictMath.random = () => {
    mathRandomCalls += 1;
    throw new Error('Math.random() is strictly forbidden in Motion Engine v6!');
  };
  const sandbox = {
    window: null,
    document: mockDocument,
    Math: strictMath,
    Number,
    String,
    Array,
    Object,
    Boolean,
    RegExp,
    isFinite,
    isNaN,
    parseFloat,
    parseInt,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(runtimeCode, sandbox, { filename: 'cinema_v5_runtime.js' });
  return { sandbox, getMathRandomCalls: () => mathRandomCalls };
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v480-cv6-'));
let passed = 0;

try {
  // TEST 1: CinemaV6 Runtime Determinism & All Primitives
  {
    const runtimePath = path.join(__dirname, 'cinema_v5', 'cinema_v5_runtime.js');
    const runtimeCode = fs.readFileSync(runtimePath, 'utf8');
    assert.equal(CINEMA_V5_VERSION, '5.0.0');
    assert.equal(CINEMA_V6_VERSION, '6.0.0');
    assert.ok(!/Math\.random\s*\(/.test(runtimeCode), 'cinema_v5_runtime.js must contain 0 Math.random()');
    assert.ok(!/setInterval\s*\(/.test(runtimeCode), 'cinema_v5_runtime.js must contain 0 setInterval()');

    const { sandbox, getMathRandomCalls } = createSandboxForRuntime(runtimeCode);
    const v6 = sandbox.window.CinemaV6;
    assert.ok(v6, 'window.CinemaV6 must be exposed');
    assert.equal(v6.version, '6.0.0');
    assert.equal(sandbox.window.__CINEMA_V6_VERSION, '6.0.0');
    assert.equal(sandbox.window.__CINEMA_V5_VERSION, '5.0.0');

    // Easing & Beat & CountUp determinism
    assert.equal(v6.easeOutExpo(0), 0);
    assert.equal(v6.easeOutExpo(1), 1);
    assert.ok(v6.easeOutExpo(0.5) > 0.9 && v6.easeOutExpo(0.5) < 1);
    assert.equal(v6.easeInOutCubic(0), 0);
    assert.equal(v6.easeInOutCubic(0.5), 0.5);
    assert.equal(v6.easeInOutCubic(1), 1);
    assert.equal(v6.springOut(0), 0);
    assert.equal(v6.springOut(1), 1);
    assert.ok(v6.springOut(0.42) > 0.85, 'springOut should smoothly rise with subtle bounce');

    assert.equal(v6.beat(0.1, 0.2, 0.6), 0);
    assert.equal(v6.beat(0.8, 0.2, 0.6), 1);
    const b1 = v6.beat(0.4, 0.2, 0.6, v6.easeInOutCubic);
    const b2 = v6.beat(0.4, 0.2, 0.6, v6.easeInOutCubic);
    assert.equal(b1, b2);
    assert.ok(Math.abs(b1 - 0.5) < 1e-12, `Expected beat midpoint ~0.5, got ${b1}`);

    const cStart = v6.countUp(0.1, 0.2, 0.8, 100, 1200, (n) => `${Math.round(n)} km`);
    const cMid1 = v6.countUp(0.5, 0.2, 0.8, 100, 1200, (n) => `${Math.round(n)} km`);
    const cMid2 = v6.countUp(0.5, 0.2, 0.8, 100, 1200, (n) => `${Math.round(n)} km`);
    const cEnd = v6.countUp(0.9, 0.2, 0.8, 100, 1200, (n) => `${Math.round(n)} km`);
    assert.equal(cStart, '100 km');
    assert.equal(cMid1, cMid2);
    assert.equal(cEnd, '1200 km');

    // camera3D all 5 presets
    const presets = ['dolly_push', 'orbital_drift', 'aerial_tilt', 'doc_sweep', 'dramatic_reveal'];
    for (const preset of presets) {
      const elA = { style: {} };
      const elB = { style: {} };
      const resA = v6.camera3D(elA, 2.5, preset, 1.0, 6.0);
      const resB = v6.camera3D(elB, 2.5, preset, 1.0, 6.0);
      assert.deepEqual(resA, resB, `camera3D(${preset}) must be deterministic`);
      const tfA = resA.transform;
      assert.equal(elA.style.transform, tfA);
      assert.ok(tfA.includes('perspective(1400px)'), `camera3D(${preset}) must include perspective(1400px)`);
      assert.ok(tfA.includes('rotateX(') && tfA.includes('rotateY(') && tfA.includes('scale('));
      // Different timestamps should move (no frozen frame)
      const resLater = v6.camera3D(elA, 5.2, preset, 1.0, 6.0);
      assert.notEqual(tfA, resLater.transform, `camera3D(${preset}) must animate smoothly across time`);
    }

    // renderAtmosphere all 5 moods — 100% deterministic
    const moods = ['golden', 'ember', 'storm', 'archival', 'cosmos'];
    for (const mood of moods) {
      const a = createMockCanvasAndCtx();
      const b = createMockCanvasAndCtx();
      v6.renderAtmosphere(a.canvas, 3.1, mood, { duration: 6.0 });
      v6.renderAtmosphere(b.canvas, 3.1, mood, { duration: 6.0 });
      assert.ok(a.ops.length > 10, `renderAtmosphere(${mood}) must draw atmospheric elements`);
      assert.deepEqual(a.ops, b.ops, `renderAtmosphere(${mood}) must be 100% deterministic`);
    }

    // drawSvgPath + glowing tip tracking
    const attrsTip = {};
    const attrsHalo = {};
    const mockPath = {
      style: {},
      getTotalLength: () => 500,
      getPointAtLength: (len) => ({ x: 100 + len * 0.5, y: 200 + len * 0.25 }),
    };
    const mockTip = {
      tagName: 'circle',
      style: {},
      setAttribute: (k, v) => { attrsTip[k] = v; },
    };
    const mockHalo = {
      tagName: 'circle',
      style: {},
      setAttribute: (k, v) => { attrsHalo[k] = v; },
    };
    const pathRes = v6.drawSvgPath(mockPath, 0.5, { tipEl: mockTip, haloEl: mockHalo });
    assert.equal(mockPath.style.strokeDasharray, '500.00 500.00');
    assert.equal(mockPath.style.strokeDashoffset, '250.00');
    assert.equal(attrsTip.cx, '225.00');
    assert.equal(attrsTip.cy, '262.50');
    assert.equal(attrsHalo.cx, '225.00');
    assert.equal(pathRes.length, 500);

    // window.__renderAt alias syncs with window.setTime
    let lastRenderedT = -1;
    sandbox.window.setTime = (t) => { lastRenderedT = t; };
    sandbox.window.__renderAt(2.75, 6.0);
    assert.equal(lastRenderedT, 2.75);
    assert.equal(getMathRandomCalls(), 0);
    passed += 1;
    console.log('PASS [1/5] CinemaV6 runtime primitives are 100% deterministic (0 Math.random)');
  }

  // TEST 2: All 11 upgraded templates + CinemaV6 CSS/JS offline, deterministic & compliant
  {
    const templatePaths = [
      'motion-engine/templates/living_photo.html',
      'motion-engine/templates/parallax_stage.html',
      'motion-engine/templates/highlighter_doc.html',
      'motion-engine/templates/route_map.html',
      'motion-engine/templates/timeline_bar.html',
      'motion-engine/templates/split_compare.html',
      'motion-engine/cinema_v5/templates/editorial_map_v5.html',
      'motion-engine/cinema_v5/templates/editorial_timeline_v5.html',
      'motion-engine/cinema_v5/templates/versus_split_v5.html',
      'motion-engine/cinema_v5/templates/photo_callout_v5.html',
      'motion-engine/cinema_v5/templates/horizon_silhouette_v5.html',
    ];
    const assetPaths = [
      'motion-engine/cinema_v5/cinema_v5_runtime.js',
      'motion-engine/cinema_v5/cinema_v5_kit.css',
    ];

    for (const rel of [...templatePaths, ...assetPaths]) {
      const full = path.join(REPO_ROOT, rel);
      assert.ok(fs.existsSync(full), `Missing file: ${rel}`);
      const content = fs.readFileSync(full, 'utf8');
      const strippedNs = content.replace(/http:\/\/www\.w3\.org\/2000\/svg/gi, '');
      assert.ok(!/https?:\/\//i.test(strippedNs), `${rel} must have 0 external http/https URLs`);
      assert.ok(!/Math\.random\s*\(/.test(content), `${rel} must have 0 Math.random()`);
      assert.ok(!/setInterval\s*\(/.test(content), `${rel} must have 0 setInterval()`);
      if (rel.endsWith('.html')) {
        assert.ok(content.includes('CinemaV6'), `${rel} must integrate CinemaV6`);
        assert.ok(content.includes('cinema_v5_runtime.js'), `${rel} must load cinema_v5_runtime.js`);
        assert.ok(content.includes('data-cinema-v6="1"'), `${rel} must declare data-cinema-v6="1"`);
      }
    }

    // Specific feature assertions across upgraded templates
    const livingHtml = fs.readFileSync(path.join(REPO_ROOT, 'motion-engine/templates/living_photo.html'), 'utf8');
    assert.ok(livingHtml.includes('camera3D') && livingHtml.includes('renderAtmosphere'), 'living_photo must use camera3D & renderAtmosphere');

    const parallaxHtml = fs.readFileSync(path.join(REPO_ROOT, 'motion-engine/templates/parallax_stage.html'), 'utf8');
    assert.ok(parallaxHtml.includes('camera3D') && parallaxHtml.includes('renderAtmosphere'), 'parallax_stage must use camera3D & renderAtmosphere');

    const docHtml = fs.readFileSync(path.join(REPO_ROOT, 'motion-engine/templates/highlighter_doc.html'), 'utf8');
    assert.ok(docHtml.includes('doc_sweep') && docHtml.includes('doc-spotlight'), 'highlighter_doc must have 3D doc_sweep and dynamic spotlight');

    const routeHtml = fs.readFileSync(path.join(REPO_ROOT, 'motion-engine/templates/route_map.html'), 'utf8');
    assert.ok(routeHtml.includes('drawSvgPath') && routeHtml.includes('tipEl') && routeHtml.includes('haloEl'), 'route_map must use drawSvgPath with glowing tip/halo');

    const edMapHtml = fs.readFileSync(path.join(REPO_ROOT, 'motion-engine/cinema_v5/templates/editorial_map_v5.html'), 'utf8');
    assert.ok(edMapHtml.includes('drawSvgPath') && edMapHtml.includes('routeTip') && edMapHtml.includes('countUp'), 'editorial_map_v5 must use drawSvgPath, routeTip, and countUp');

    const horizonHtml = fs.readFileSync(path.join(REPO_ROOT, 'motion-engine/cinema_v5/templates/horizon_silhouette_v5.html'), 'utf8');
    assert.ok(!/gözlemci silueti|pelerin/i.test(horizonHtml), 'horizon_silhouette_v5 must not contain 2D human figure silhouette');
    assert.ok(horizonHtml.includes('dramatic_reveal') && horizonHtml.includes('renderAtmosphere'), 'horizon_silhouette_v5 must use dramatic_reveal & renderAtmosphere');

    passed += 1;
    console.log('PASS [2/5] All 11 templates & CinemaV6 assets: 0 CDN, 0 Math.random, 0 setInterval, CinemaV6 wired');
  }

  // TEST 3: Injector (Node + Python render_motion.py) injects CinemaV6 once into raw custom_html without duplication
  {
    const rawCustomHtml = `<!DOCTYPE html>
<html lang="tr">
<head><meta charset="UTF-8" /><title>Test</title></head>
<body>
  <div id="box"></div>
  <script>
    window.setTime = function(t, dur) {
      var el = document.getElementById('box');
      if (el && window.CinemaV6) {
        window.CinemaV6.camera3D(el, t, 'dolly_push', 0.8, dur);
      }
    };
    window.setTime(0, 6);
  </script>
</body>
</html>`;

    // Node injector
    const once = injectCinemaV5(rawCustomHtml, { isCustomHtml: true });
    assert.equal(once.injected, true);
    assert.ok(once.html.includes('__CINEMA_V6_VERSION'), 'Node injector must embed CinemaV6 runtime');
    assert.ok(once.html.includes('cv6-3d-stage'), 'Node injector must embed CinemaV6 CSS layers');
    const rtIndex = once.html.indexOf('__CINEMA_V6_VERSION');
    const userScriptIndex = once.html.indexOf('window.setTime = function');
    assert.ok(rtIndex > 0 && rtIndex < userScriptIndex, 'CinemaV6 runtime must be injected BEFORE inline scene script');

    // Idempotent second call must NOT double-inject
    const twice = injectCinemaV5(once.html, { isCustomHtml: true });
    assert.equal(twice.injected, false, 'Second injection must be skipped (idempotent)');
    assert.equal(
      (twice.html.match(/data-cinema-v5-runtime="1"/g) || []).length,
      1,
      'Runtime must appear exactly once'
    );
    assert.equal(
      (twice.html.match(/data-cinema-v5-kit="1"/g) || []).length,
      1,
      'CSS kit must appear exactly once'
    );

    // Brand templates stay untouched
    const brandSkip = injectCinemaV5(rawCustomHtml, { templateName: 'brand_intro.html', isCustomHtml: false });
    assert.equal(brandSkip.injected, false);
    assert.equal(isProtectedBrandTemplate(rawCustomHtml, 'brand_intro.html'), true);

    // Temp file written strictly under os.tmpdir()
    const rawFile = path.join(tmpDir, 'custom_scene.html');
    fs.writeFileSync(rawFile, rawCustomHtml, 'utf8');
    const injectedFile = path.join(tmpDir, 'custom_scene_injected.html');
    fs.writeFileSync(injectedFile, once.html, 'utf8');
    assert.ok(fs.existsSync(injectedFile));

    // Python render_motion.py inject_cinema_v5_inline parity check (isolated under tmpDir)
    const pyScript = `
import json, pathlib, sys
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'motion-engine'))})
import render_motion as rm
raw = pathlib.Path(${JSON.stringify(rawFile)}).read_text(encoding='utf-8')
html1 = rm.inject_cinema_v5_inline(raw, template_name='custom_html')
html2 = rm.inject_cinema_v5_inline(html1, template_name='custom_html')
brand_html = rm.inject_cinema_v5_inline(raw, template_name='brand_intro.html')
print(json.dumps({
  "v6": rm.CINEMA_V6_VERSION,
  "inj1": html1 != raw,
  "inj2": html2 != html1,
  "brand_inj": brand_html != raw,
  "has_v6": "__CINEMA_V6_VERSION" in html1,
  "runtime_before_scene": html1.find("__CINEMA_V6_VERSION") < html1.find("window.setTime = function"),
  "runtime_count": html2.count('data-cinema-v5-runtime="1"'),
  "kit_count": html2.count('data-cinema-v5-kit="1"')
}))
`;
    const pythonBin = resolvePythonBin();
    const pyOut = execFileSync(pythonBin, ['-c', pyScript], { encoding: 'utf8' }).trim();
    const pyRes = JSON.parse(pyOut);
    assert.equal(pyRes.v6, '6.0.0');
    assert.equal(pyRes.inj1, true);
    assert.equal(pyRes.inj2, false);
    assert.equal(pyRes.brand_inj, false);
    assert.equal(pyRes.has_v6, true);
    assert.equal(pyRes.runtime_before_scene, true);
    assert.equal(pyRes.runtime_count, 1);
    assert.equal(pyRes.kit_count, 1);

    passed += 1;
    console.log('PASS [3/5] Node & Python injectors inject CinemaV6 once (before scene script, idempotent, brand-safe)');
  }

  // TEST 4: custom_html Director Prompt in belgeselci/server.ts
  {
    const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'belgeselci', 'server.ts'), 'utf8');
    const fnStart = serverSrc.indexOf('export function buildCustomMotionHtmlSystemInstruction');
    const fnEnd = serverSrc.indexOf('export function buildStrictCuratorRejectionRulesPrompt', fnStart);
    assert.ok(fnStart > 0 && fnEnd > fnStart, 'buildCustomMotionHtmlSystemInstruction must exist');
    const promptSlice = serverSrc.slice(fnStart, fnEnd);

    for (const token of [
      'window.CinemaV6',
      'camera3D',
      'beat',
      'easeOutExpo',
      'springOut',
      'countUp',
      'drawSvgPath',
      'renderAtmosphere',
      '3-PERDELİ KOREOGRAFİ',
      '0–25%',
      '25–72%',
      '72–100%',
      'CANVAS 2D & SVG ÇOCUKSU ÇİZİM YASAĞI',
      'Math.random()',
    ]) {
      assert.ok(promptSlice.includes(token), `custom_html director prompt missing required token: ${token}`);
    }
    passed += 1;
    console.log('PASS [4/5] custom_html director prompt teaches CinemaV6 API, 3-Act Choreography, and 2D human/animal ban');
  }

  // TEST 5: Offline Manual updated to v4.8.0 with 0 external CDNs
  {
    const manualHtml = fs.readFileSync(
      path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
      'utf8'
    );
    assert.ok(manualHtml.includes('v4.8.0'), 'Manual must reflect v4.8.0');
    assert.ok(manualHtml.includes('Motion Engine v6'), 'Manual must document Motion Engine v6');
    assert.ok(manualHtml.includes('CinemaV6'), 'Manual must mention CinemaV6');
    assert.ok(manualHtml.includes('3D Kamera Rigi'), 'Manual must document 3D Kamera Rigi');
    const manualStripped = manualHtml.replace(/http:\/\/www\.w3\.org\/2000\/svg/gi, '');
    assert.ok(!/https?:\/\//i.test(manualStripped), 'Manual must remain 100% offline (0 http/https URLs)');
    passed += 1;
    console.log('PASS [5/5] Offline manual updated to v4.8.0 (Motion Engine v6) with 0 external URLs');
  }

  console.log(`\nALL ${passed}/5 Motion Engine v6 (v4.8.0) verification tests PASSED!`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
