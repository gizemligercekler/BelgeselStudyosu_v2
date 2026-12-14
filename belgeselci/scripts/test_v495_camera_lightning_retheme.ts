/**
 * Belgesel Stüdyosu v4.9.5 — Canlı Sinematik Kamera, Sesli/Görsel Şimşek & Tam Arka Plan Tema Dönüşümü
 * İzole TS Doğrulama Test Paketi
 * - 0 canlı LLM/API çağrısı
 * - Yalnızca os.tmpdir() altında geçici klasör kullanır ve finally bloğunda temizler
 * - projects/gobeklitepe_belgeseli/, projects/baal_belgeseli/, media-library/ ve brand_intro.html ASLA dokunulmaz
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_STUDIO_DEFAULTS,
  DEFAULT_ZOOM_SPEED_PER_SEC,
  MIN_EFFECTIVE_ZOOM_SPEED_PER_SEC,
  MAX_EFFECTIVE_ZOOM_SPEED_PER_SEC,
} from '../src/types/editor.ts';
import {
  resolveEffectiveZoomSpeed,
  VALID_CAMERA_MOTIONS,
} from '../src/utils/timelineMath.ts';
import {
  CAMERA_MOTION_LABELS,
  evalCameraMotionCssTransform,
} from '../src/utils/sceneMediaMeta.ts';
import { computeAutoSfxPlanPreview } from '../server/sceneSfxLibrary.ts';
import { rethemeAndSharpenCustomHtml } from '../server/motionThemes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function testCameraMotionTs(): void {
  assert.equal(DEFAULT_ZOOM_SPEED_PER_SEC, 0.0065, 'Default zoomSpeedPerSec must be 0.0065');
  assert.equal(DEFAULT_STUDIO_DEFAULTS.zoomRate, 0.65, 'Default studio zoomRate must be 0.65');
  assert.equal(MIN_EFFECTIVE_ZOOM_SPEED_PER_SEC, 0.006);
  assert.equal(MAX_EFFECTIVE_ZOOM_SPEED_PER_SEC, 0.012);

  // Legacy 0.0025 is elevated to >= 0.0060 effective cinematic floor
  const effLegacy = resolveEffectiveZoomSpeed(0.0025);
  assert.ok(effLegacy >= 0.006, `Legacy 0.0025 must resolve to >=0.006, got ${effLegacy}`);

  assert.ok(VALID_CAMERA_MOTIONS.has('zoom_breathe'), 'VALID_CAMERA_MOTIONS must include zoom_breathe');
  assert.ok(VALID_CAMERA_MOTIONS.has('orbit_drift'), 'VALID_CAMERA_MOTIONS must include orbit_drift');
  assert.equal(CAMERA_MOTION_LABELS.zoom_breathe, 'Nefes Alan Duble Zoom');
  assert.equal(CAMERA_MOTION_LABELS.orbit_drift, 'Hafif Dönen + Zoom');

  // 10s zoom_in even with legacy 0.0025 must span >= 6.0%
  const zInStart = evalCameraMotionCssTransform('zoom_in', 0, 10, 0.0025);
  const zInEnd = evalCameraMotionCssTransform('zoom_in', 1, 10, 0.0025);
  assert.ok(
    zInEnd.scale - zInStart.scale >= 0.06 - 1e-6,
    `10s zoom_in delta must be >= 6.0%, got ${((zInEnd.scale - zInStart.scale) * 100).toFixed(2)}%`
  );

  // zoom_breathe: pushes in (~45%), breathes back out (~76%), refocuses inward (100%)
  const b0 = evalCameraMotionCssTransform('zoom_breathe', 0.0, 10, 0.0065);
  const bPeak = evalCameraMotionCssTransform('zoom_breathe', 0.45, 10, 0.0065);
  const bTrough = evalCameraMotionCssTransform('zoom_breathe', 0.76, 10, 0.0065);
  const bEnd = evalCameraMotionCssTransform('zoom_breathe', 1.0, 10, 0.0065);
  assert.ok(bPeak.scale >= 1.09, `zoom_breathe peak scale must be >= 1.09, got ${bPeak.scale}`);
  assert.ok(bTrough.scale < bPeak.scale - 0.03, 'zoom_breathe must breathe outward after 45%');
  assert.ok(bEnd.scale > bTrough.scale + 0.02, 'zoom_breathe must refocus inward at end');
  assert.ok(b0.scale >= 1.0);

  // orbit_drift: pre-zoom >= 1.09 everywhere + smooth ±0.75° rotation in CSS transform
  const oStart = evalCameraMotionCssTransform('orbit_drift', 0.0, 10, 0.0065);
  const oQuarter = evalCameraMotionCssTransform('orbit_drift', 0.25, 10, 0.0065);
  const oMid = evalCameraMotionCssTransform('orbit_drift', 0.5, 10, 0.0065);
  const oEnd = evalCameraMotionCssTransform('orbit_drift', 1.0, 10, 0.0065);
  for (const sample of [oStart, oQuarter, oMid, oEnd]) {
    assert.ok(sample.scale >= 1.09, `orbit_drift scale must stay >= 1.09 to prevent black edges, got ${sample.scale}`);
    assert.ok(
      typeof sample.rotateDeg === 'number' && Math.abs(sample.rotateDeg) <= 0.76,
      `orbit_drift rotateDeg must stay within ±0.75°, got ${sample.rotateDeg}`
    );
  }
  for (const tilted of [oStart, oQuarter, oEnd]) {
    assert.ok(tilted.transform.includes('rotate('), `orbit_drift tilted transform must include rotate(): ${tilted.transform}`);
  }
  assert.ok(Math.abs(oMid.rotateDeg ?? 99) < 0.01, `orbit_drift midpoint should cross 0° smoothly, got ${oMid.rotateDeg}`);
  assert.ok((oStart.rotateDeg ?? 0) < -0.6 && (oEnd.rotateDeg ?? 0) > 0.6, 'orbit_drift must tilt from -0.75° to +0.75°');

  console.log('✓ [1] evalCameraMotionCssTransform (zoom_breathe, orbit_drift, strengthened 0.0065 zoom speed) verified');
}

async function testThunderSfxMatchingTs(tmpRoot: string): Promise<void> {
  const realSfxRoot = path.join(REPO_ROOT, 'sfx-library');
  const thunderFile = path.join(realSfxRoot, 'thunder_lightning', 'thunder_crack_rumble.mp3');
  assert.ok(fs.existsSync(thunderFile), 'Permanent thunder_crack_rumble.mp3 must exist');
  const stat = await fsp.stat(thunderFile);
  assert.ok(stat.size >= 20_000, `thunder_crack_rumble.mp3 must be >= 20 KB, got ${stat.size}`);

  const plan = await computeAutoSfxPlanPreview({
    sfxRootDir: realSfxRoot,
    scenes: [
      {
        id: 'sc_1',
        orderNumber: 1,
        startSec: 0,
        durationSec: 8,
        cleanTitle: 'Fırtına ve Şimşek',
        matchedExcerpt: 'Karanlık gökyüzünde şimşekler çakıyor, gök gürültüsü yankılanıyordu.',
      },
      {
        id: 'sc_2',
        orderNumber: 2,
        startSec: 60,
        durationSec: 7,
        cleanTitle: 'Liman Kıyısı',
        matchedExcerpt: 'Gemiler fırtına yaklaşırken kıyıya sığındı.',
        imagePrompt: 'Dramatic storm clouds with bright lightning strike over Mediterranean sea',
      },
    ],
  });
  assert.equal(plan.length, 2);
  assert.equal(plan[0].kind, 'event_sfx');
  assert.equal(plan[0].concept, 'thunder');
  assert.equal(plan[0].relPath, 'thunder_lightning/thunder_crack_rumble.mp3');
  assert.equal(plan[1].kind, 'event_sfx');
  assert.equal(plan[1].concept, 'thunder');
  assert.equal(plan[1].relPath, 'thunder_lightning/thunder_crack_rumble.mp3');

  // Also test isolated os.tmpdir() sfx root copy so zero repo mutations occur
  const tmpSfx = path.join(tmpRoot, 'sfx_isolated');
  await fsp.mkdir(path.join(tmpSfx, 'thunder_lightning'), { recursive: true });
  await fsp.copyFile(thunderFile, path.join(tmpSfx, 'thunder_lightning', 'thunder_crack_rumble.mp3'));
  const isoPlan = await computeAutoSfxPlanPreview({
    sfxRootDir: tmpSfx,
    scenes: [
      {
        id: 'iso_1',
        orderNumber: 1,
        startSec: 0,
        durationSec: 6,
        cleanTitle: 'Yıldırım Gecesi',
        matchedExcerpt: 'Yıldırım dağın zirvesine düştü.',
      },
    ],
  });
  assert.equal(isoPlan[0].concept, 'thunder');
  assert.equal(isoPlan[0].fileName, 'thunder_crack_rumble.mp3');

  console.log(`✓ [2] sceneSfxLibrary.ts thunder_lightning auto-matching (${stat.size} B MP3) verified`);
}

async function testFullBackgroundRethemeTs(): Promise<void> {
  const fakeScene15 = `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <title>Scene 15 — Fırtına Denizi</title>
  <style>
    body {
      background: linear-gradient(180deg, #162230 0%, #142130 35%, #0b131e 70%, #050910 100%);
      color: #ece3d2;
    }
    .glass {
      background: rgba(11, 18, 28, 0.78);
      border-color: #f6cb6e;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.5);
    }
    .subtitle { color: #0b121c; }
    .accent { color: #ffd57a; }
  </style>
</head>
<body><div class="glass"><h1 class="accent">Baal</h1><p>Deniz fırtınası</p></div></body>
</html>`;

  const out = rethemeAndSharpenCustomHtml(fakeScene15, 'terracotta_sand', 'custom_hybrid_scene_15_15.html');
  const sceneOnly = out.replace(
    /<style\b[^>]*id=["']cinema-theme-override["'][^>]*>[\s\S]*?<\/style>/gi,
    ''
  );

  for (const forbidden of ['#162230', '#0b121c', '#0b131e', '#142130', '#050910', 'rgba(11, 18, 28', '#f6cb6e', '#ffd57a']) {
    assert.equal(
      sceneOnly.toLowerCase().includes(forbidden.toLowerCase()),
      false,
      `Forbidden cold navy/gold token '${forbidden}' remained after terracotta_sand conversion!`
    );
  }

  const hexMatches = sceneOnly.match(/#[0-9a-fA-F]{6}/g) || [];
  assert.ok(hexMatches.length >= 6, 'Expected converted terracotta hex colors');
  for (const hx of hexMatches) {
    const r = Number.parseInt(hx.slice(1, 3), 16);
    const b = Number.parseInt(hx.slice(5, 7), 16);
    assert.ok(r > b, `Expected warm terracotta color (r>b), got ${hx}`);
  }

  const rgbaMatch = /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*0\.78\s*\)/.exec(sceneOnly);
  assert.ok(rgbaMatch, 'Converted 0.78 rgba background must exist');
  assert.ok(Number(rgbaMatch[1]) > Number(rgbaMatch[3]), 'Converted rgba panel must be warm terracotta (r>b)');
  assert.ok(sceneOnly.toLowerCase().includes('#ece3d2'), 'Light text #ece3d2 must be preserved');
  assert.ok(sceneOnly.includes('rgba(0, 0, 0, 0.5)'), 'Pure black shadow must be preserved');
  assert.ok(sceneOnly.includes('#E9A678'), '#f6cb6e/#ffd57a must map to terracotta_sand accent2 (#E9A678)');

  // brand_intro.html MUST remain byte-for-byte untouched
  const brandHtml = await fsp.readFile(
    path.join(REPO_ROOT, 'motion-engine', 'templates', 'brand_intro.html'),
    'utf8'
  );
  assert.equal(
    rethemeAndSharpenCustomHtml(brandHtml, 'terracotta_sand', 'brand_intro.html'),
    brandHtml,
    'brand_intro.html MUST remain untouched'
  );

  console.log('✓ [3] motionThemes.ts algorithmic full-background theme conversion (#15 -> terracotta_sand) verified');
}

async function testRuntimeManualAndConstitution(): Promise<void> {
  // cinema_v5_runtime.js determinism + lightning mood
  const runtimeJs = await fsp.readFile(
    path.join(REPO_ROOT, 'motion-engine', 'cinema_v5', 'cinema_v5_runtime.js'),
    'utf8'
  );
  assert.ok(runtimeJs.includes('resolvedMood === "lightning"'), 'cinema_v5_runtime.js must implement lightning mood');
  assert.equal(/Math\.random\s*\(/.test(runtimeJs), false, 'cinema_v5_runtime.js must have 0 Math.random()');
  assert.equal(/\bsetInterval\s*\(/.test(runtimeJs), false, 'cinema_v5_runtime.js must have 0 setInterval()');

  // Step2Timeline live lightning preview wiring
  const step2Src = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src', 'components', 'Step2Timeline.tsx'),
    'utf8'
  );
  assert.ok(step2Src.includes('preview-lightning-overlay'), 'Step2Timeline must render preview-lightning-overlay');

  // Offline Manual
  const manualHtml = await fsp.readFile(
    path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
    'utf8'
  );
  assert.equal(/https?:\/\//i.test(manualHtml), false, 'Manual must have 0 external CDN links');
  const svgMatches = manualHtml.match(/<svg\b/gi) || [];
  assert.ok(svgMatches.length >= 9, `Manual must have >= 9 inline <svg> (found ${svgMatches.length})`);
  for (const marker of ['v4.9.5', 'v4.9.4', 'v4.9.2', 'v4.8.2', '(00:23)']) {
    assert.ok(manualHtml.includes(marker), `Manual must contain "${marker}"`);
  }

  // server.ts constitution guards
  const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');
  assert.ok(
    serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"),
    "server.ts must preserve BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"
  );
  assert.ok(serverSrc.includes('allowFlashFallback: false'), 'server.ts must preserve allowFlashFallback: false');
  assert.ok(serverSrc.includes("'zoom_breathe'") && serverSrc.includes("'orbit_drift'"), 'server.ts must include new camera modes');

  console.log(`✓ [4] cinema_v5_runtime.js, Step2Timeline preview, Manual (v4.9.5, 0 CDN, ${svgMatches.length} SVGs) & server.ts constitution verified`);
}

async function main(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v495_'));
  try {
    testCameraMotionTs();
    await testThunderSfxMatchingTs(tmpRoot);
    await testFullBackgroundRethemeTs();
    await testRuntimeManualAndConstitution();
    console.log('\n✅ ALL v4.9.5 TypeScript Camera + Lightning + Full-Background Retheme Tests PASSED (0 live LLM calls, temp cleaned).');
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ v4.9.5 TS test suite failed:', err);
  process.exit(1);
});
