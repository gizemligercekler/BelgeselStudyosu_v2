/**
 * Belgesel Stüdyosu v5.0.9 — İzole & 0-LLM Doğrulama Test Paketi
 *
 * Kapsam:
 *  1. `motion-engine/cinema_v5/cinema_v5_runtime.js` sinema-kalitesi fraktal şimşek doğrulaması:
 *     - Eski `segCount = 7` amatör zigzag YOK
 *     - Midpoint-displacement fraktal şimşek (`midpointDisplaceBolt`, depth >= 4 -> 16+ kırılım, core <= 1.5px) + üst-bulut `safeRadialGlow` VAR
 *     - Düz 2D (`0deg`/`0px`, `blur()` yok), `Math.random()` yok, JS sözdizimi (`new Function`) hatasız
 *     - Deterministik çalışma doğrulaması (`renderAtmosphere(..., "lightning")` ve `"none"`)
 *  2. `resolvePreviewAtmosphereProfile`:
 *     - `atmosphereFxOverride: 'none'` -> `null` (kelimeler "şimşek fırtına" içerse bile!)
 *     - `atmosphereFxOverride: 'lightning'` -> `'lightning'` (kelime içermese bile!)
 *     - `atmosphereFxOverride: 'auto'` -> otomatik algılama çalışır
 *  3. `matchRealSfxForScenes`:
 *     - `atmosphereFxOverride: 'none'` sahnesinde görsel efekt kaynaklı hayalet şimşek SFX'i üretilmez
 *     - `atmosphereFxOverride: 'lightning'` sahnesinde şimşek görsel kanıtı tanınır (susturulmadıysa)
 *  4. `animationFingerprint.ts`:
 *     - `cinema_v5_runtime.js` engine hash'inde yer alır (runtime değişince `needsRefresh: true`)
 *     - `atmosphereFxOverride` veya `motionSpec.data.atmosphere` değişince `needsRefresh: true` döner
 *  5. `docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html` kalkanları (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.0.9`).
 *
 * Kurallar:
 *  - YALNIZCA `os.tmpdir()` altında çalışır ve `finally` bloğunda silinir.
 *  - 0 canlı LLM / API çağrısı yapar.
 *  - `projects/` ve `media-library/` dosyalarına ASLA dokunmaz.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import type { SfxLibraryCategoryStatus, TimelineScene } from '../src/types/editor.ts';
import { resolvePreviewAtmosphereProfile } from '../src/components/CinemaVfxPreviewOverlay.tsx';
import { matchRealSfxForScenes, type SfxMatchableScene } from '../src/utils/sfxMatcher.ts';
import {
  computeSceneAnimationFingerprint,
  writeSceneAnimationFingerprintSidecar,
} from '../server/animationFingerprint.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function makeBaseScene(overrides: Partial<TimelineScene> = {}): TimelineScene {
  return {
    id: 'scene_1',
    orderNumber: 1,
    filename: 'media/01_scene.png',
    cleanTitle: 'Sakin Antik Tepe',
    startSec: 0,
    endSec: 8,
    durationSec: 8,
    renderDurationSec: 9,
    zoomDirection: 'yakinlas',
    startScale: 1,
    endScale: 1.06,
    matchedExcerpt: 'Sessiz taş duvarlar güneş altında duruyordu.',
    mediaType: 'ai_image',
    imagePrompt: 'Calm sunlit ancient limestone hillside in clear daylight',
    ...overrides,
  };
}

function makeThunderCategories(): SfxLibraryCategoryStatus[] {
  return [
    {
      id: 'thunder_lightning',
      labelTr: 'Gök Gürültüsü / Şimşek',
      descriptionTr: 'Şimşek ve gök gürültüsü',
      keywordsTr: ['şimşek', 'yıldırım', 'gök gürültüsü'],
      keywordsEn: ['lightning', 'thunderbolt', 'thunderstorm'],
      actorTriggers: ['lightning'],
      defaultDb: -16,
      maxDurationSec: 6,
      fadeInSec: 0.2,
      fadeOutSec: 0.5,
      ready: true,
      files: [
        {
          name: 'thunder_crack_rumble.mp3',
          path: 'thunder_lightning/thunder_crack_rumble.mp3',
          durationSec: 5,
          url: '/api/sfx-preview?path=thunder_lightning%2Fthunder_crack_rumble.mp3',
        },
      ],
    },
    {
      id: 'rain_storm',
      labelTr: 'Yağmur',
      descriptionTr: 'Yağmur sesi',
      keywordsTr: ['yağmur', 'sağanak'],
      keywordsEn: ['rain', 'rainfall', 'downpour'],
      actorTriggers: ['rain'],
      defaultDb: -18,
      maxDurationSec: 6,
      fadeInSec: 0.4,
      fadeOutSec: 0.6,
      ready: true,
      files: [
        {
          name: 'rain.mp3',
          path: 'ambience/rain.mp3',
          durationSec: 12,
          url: '/api/sfx-preview?path=ambience%2Frain.mp3',
        },
      ],
    },
  ];
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel_v509_test_'));
  let passed = 0;
  const pass = (label: string) => {
    passed += 1;
    console.log(`  ✓ ${label}`);
  };

  try {
    console.log('=== Belgesel Stüdyosu v5.0.9 İzole Test Paketi ===');

    // -----------------------------------------------------------------------
    // 1. `cinema_v5_runtime.js` Fraktal Şimşek & Düz 2D Doğrulaması
    // -----------------------------------------------------------------------
    const runtimePath = path.join(REPO_ROOT, 'motion-engine', 'cinema_v5', 'cinema_v5_runtime.js');
    assert.ok(fs.existsSync(runtimePath), 'cinema_v5_runtime.js must exist');
    const runtimeCode = fs.readFileSync(runtimePath, 'utf8');

    // Syntax check via Function constructor
    new Function(runtimeCode);

    // Old amateur zigzag completely removed
    assert.ok(!/segCount\s*=\s*7/.test(runtimeCode), 'Old amateur segCount = 7 zigzag must be removed');
    // Midpoint-displacement fractal generator & upper-cloud glow present
    assert.ok(runtimeCode.includes('midpointDisplaceBolt'), 'midpointDisplaceBolt fractal helper must exist');
    assert.ok(runtimeCode.includes('safeRadialGlow'), 'Upper-cloud safeRadialGlow must exist');
    // Flat 2D broadcast discipline: 0 Math.random, 0 CSS blur() filter calls
    assert.ok(!/Math\.random\s*\(/.test(runtimeCode), 'Zero Math.random() allowed in runtime');
    assert.ok(!/ctx\.filter\s*=.*blur\(/i.test(runtimeCode), 'Zero canvas blur() allowed in runtime');
    assert.ok(runtimeCode.includes('translate3d(') && runtimeCode.includes(', 0px)'), 'Flat 2D 0px Z maintained');

    // Execute inside an isolated VM sandbox with a mock canvas to verify fractal bolt point count & thin core
    const lineWidths: number[] = [];
    let maxPathPoints = 0;
    let currentPathPoints = 0;
    let radialGlowCount = 0;

    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      clearRect: () => {},
      save: () => {},
      restore: () => {},
      createRadialGradient: () => {
        radialGlowCount += 1;
        return { addColorStop: () => {} };
      },
      createLinearGradient: () => ({ addColorStop: () => {} }),
      beginPath: () => {
        currentPathPoints = 0;
      },
      moveTo: () => {
        currentPathPoints = 1;
      },
      lineTo: () => {
        currentPathPoints += 1;
        if (currentPathPoints > maxPathPoints) maxPathPoints = currentPathPoints;
      },
      arc: () => {},
      closePath: () => {},
      fill: () => {},
      stroke: () => {
        lineWidths.push(mockCtx.lineWidth);
      },
    };
    const mockCanvas = {
      width: 1920,
      height: 1080,
      getContext: () => mockCtx,
    };
    const sandboxWindow: Record<string, unknown> = {
      document: {
        addEventListener: () => {},
        querySelectorAll: () => [],
      },
    };
    const ctxObj = vm.createContext({
      window: sandboxWindow,
      document: sandboxWindow.document,
      Math,
      Number,
      String,
      Array,
      Object,
      RegExp,
      Boolean,
      isFinite,
    });
    vm.runInContext(runtimeCode, ctxObj);
    const v6 = sandboxWindow.CinemaV6 as {
      renderAtmosphere: (c: unknown, t: number, mood: string, opts?: Record<string, unknown>) => { mood: string; particleCount: number };
      resolveMood: (h: string) => string;
    };
    assert.ok(v6 && typeof v6.renderAtmosphere === 'function', 'CinemaV6.renderAtmosphere must be exposed');

    // Probe at peak restrike instant (t = 0.50 within 3.2s cycle)
    const resLightning = v6.renderAtmosphere(mockCanvas, 0.5, 'lightning', { intensity: 1.0, seed: 0 });
    assert.equal(resLightning.mood, 'lightning');
    assert.ok(maxPathPoints >= 17, `Expected >= 17 fractal lightning points (depth>=4), got ${maxPathPoints}`);
    assert.ok(radialGlowCount >= 3, `Expected multi-layer upper-cloud radial glows, got ${radialGlowCount}`);
    // Verify razor-thin core strokes exist (<= 1.5px)
    const hasThinCore = lineWidths.some((lw) => lw > 0 && lw <= 1.5);
    assert.ok(hasThinCore, 'Fractal lightning must stroke razor-thin core (lineWidth <= 1.5)');

    // Verify 'none' mood cleanly disables atmosphere
    assert.equal(v6.resolveMood('none'), 'none');
    const resNone = v6.renderAtmosphere(mockCanvas, 0.5, 'none');
    assert.equal(resNone.mood, 'none');
    assert.equal(resNone.particleCount, 0);

    pass(`1. cinema_v5_runtime.js fraktal şimşek (${maxPathPoints} kırılım, ${radialGlowCount} bulut parıltısı, ince çekirdek <= 1.5px, none=0)`);

    // -----------------------------------------------------------------------
    // 2. `resolvePreviewAtmosphereProfile` Kesin Override Önceliği
    // -----------------------------------------------------------------------
    const stormyScene = makeBaseScene({
      cleanTitle: 'Fırtına ve Şimşek Gecesi',
      imagePrompt: 'Dramatic storm clouds with lightning bolt and thunder over ancient city',
      matchedExcerpt: 'Gökyüzünde şimşek çaktı ve fırtına koptu.',
    });
    assert.equal(
      resolvePreviewAtmosphereProfile(stormyScene, 'subtle'),
      'lightning',
      'Auto mode should detect lightning on stormy scene'
    );
    assert.equal(
      resolvePreviewAtmosphereProfile({ ...stormyScene, atmosphereFxOverride: 'none' }, 'subtle'),
      null,
      'atmosphereFxOverride=none must return null even when text contains şimşek/fırtına'
    );
    assert.equal(
      resolvePreviewAtmosphereProfile({ ...stormyScene, atmosphereFxOverride: 'auto' }, 'subtle'),
      'lightning',
      'atmosphereFxOverride=auto must keep auto detection'
    );

    const calmScene = makeBaseScene({
      cleanTitle: 'Güneşli Sakin Vadi',
      imagePrompt: 'Peaceful ancient stone village under calm blue sky',
      matchedExcerpt: 'İnsanlar sessizce günlük işlerini yapıyordu.',
    });
    assert.equal(
      resolvePreviewAtmosphereProfile(calmScene, 'subtle'),
      null,
      'Calm scene with no override should return null'
    );
    assert.equal(
      resolvePreviewAtmosphereProfile({ ...calmScene, atmosphereFxOverride: 'lightning' }, 'subtle'),
      'lightning',
      'Manual atmosphereFxOverride=lightning must force lightning even on calm scene'
    );
    assert.equal(
      resolvePreviewAtmosphereProfile({ ...calmScene, atmosphereFxOverride: 'rain' }, 'vivid'),
      'rain',
      'Manual atmosphereFxOverride=rain must force rain even on calm scene'
    );
    pass('2. resolvePreviewAtmosphereProfile (none -> null, manuel -> doğrudan profil, auto -> otomatik)');

    // -----------------------------------------------------------------------
    // 3. `matchRealSfxForScenes` & `atmosphereFxOverride` Senkronu
    // -----------------------------------------------------------------------
    const cats = makeThunderCategories();

    // 3a: atmosphereFxOverride='none' suppresses ghost lightning SFX even if prompt mentions lightning!
    const suppressedScene: SfxMatchableScene = {
      id: 'sc_suppressed',
      orderNumber: 1,
      startSec: 0,
      durationSec: 10,
      mediaType: 'ai_image',
      cleanTitle: 'Şimşekli Gece',
      imagePrompt: 'Dramatic storm sky with lightning bolt and thunderbolt',
      atmosphereTag: 'lightning',
      atmosphereFxOverride: 'none',
    };
    const evSuppressed = matchRealSfxForScenes([suppressedScene], cats);
    assert.equal(
      evSuppressed.some((e) => e.categoryId === 'thunder_lightning'),
      false,
      'atmosphereFxOverride=none must block auto thunder_lightning SFX'
    );

    // 3b: atmosphereFxOverride='lightning' acts as valid visual proof on a calm scene (unless muted/locked)
    const forcedLightningScene: SfxMatchableScene = {
      id: 'sc_forced_lightning',
      orderNumber: 2,
      startSec: 10,
      durationSec: 10,
      mediaType: 'ai_image',
      cleanTitle: 'Antik Tapınak Avlusu',
      imagePrompt: 'Ancient stone courtyard at dusk',
      atmosphereFxOverride: 'lightning',
    };
    const evForced = matchRealSfxForScenes([forcedLightningScene], cats);
    assert.equal(
      evForced.length,
      1,
      'atmosphereFxOverride=lightning must recognize lightning visual proof when not muted'
    );
    assert.equal(evForced[0].categoryId, 'thunder_lightning');

    // 3c: Respects muteAutoSfx / sfxLocked even when atmosphereFxOverride='lightning'
    const forcedButMuted = matchRealSfxForScenes(
      [{ ...forcedLightningScene, muteAutoSfx: true, sfxLocked: true }],
      cats
    );
    assert.equal(forcedButMuted.length, 0, 'muteAutoSfx/sfxLocked must still silence manual VFX scene');
    pass('3. matchRealSfxForScenes (none -> 0 hayalet şimşek SFX, manuel lightning -> geçerli görsel kanıt)');

    // -----------------------------------------------------------------------
    // 4. `animationFingerprint.ts` — `cinema_v5_runtime.js`, `atmosphereFxOverride` & `motionSpec.data.atmosphere`
    // -----------------------------------------------------------------------
    const projDir = path.join(tmpRoot, 'proj_v509');
    const motionOutDir = path.join(projDir, 'media', 'motion');
    const engineDir = path.join(tmpRoot, 'motion-engine');
    fs.mkdirSync(motionOutDir, { recursive: true });
    fs.mkdirSync(path.join(engineDir, 'cinema_v5'), { recursive: true });
    fs.mkdirSync(path.join(engineDir, 'templates'), { recursive: true });

    const fakeRuntime = path.join(engineDir, 'cinema_v5', 'cinema_v5_runtime.js');
    fs.writeFileSync(fakeRuntime, '/* runtime v1 */', 'utf8');
    fs.writeFileSync(path.join(engineDir, 'cinema_v5', 'cinema_v5_kit.css'), '/* kit */', 'utf8');
    fs.writeFileSync(path.join(engineDir, 'templates', 'cinema_actors.js'), '/* actors */', 'utf8');
    fs.writeFileSync(path.join(engineDir, 'templates', 'parallax_stage.html'), '<html></html>', 'utf8');

    const mp4Abs = path.join(motionOutDir, 'scene_11.mp4');
    fs.writeFileSync(mp4Abs, Buffer.alloc(16 * 1024, 0x22));

    const motionScene: Record<string, unknown> = {
      id: 'scene_11',
      orderNumber: 11,
      cleanTitle: 'Fırtına Sahnesi',
      mediaType: 'motion_graphic',
      durationSec: 7.0,
      renderDurationSec: 8.0,
      motionSpec: {
        template: 'parallax_stage',
        renderedPath: 'media/motion/scene_11.mp4',
        data: { atmosphere: 'lightning', title: 'Fırtına' },
      },
    };

    await writeSceneAnimationFingerprintSidecar({
      projectDir: projDir,
      motionEngineDir: engineDir,
      scene: motionScene,
      sceneIndex: 0,
      projectVisualContext: { motionThemeId: 'gold_obsidian', atmosphereFxMode: 'subtle' },
      renderedPath: 'media/motion/scene_11.mp4',
    });

    const fpUpToDate = await computeSceneAnimationFingerprint({
      projectDir: projDir,
      motionEngineDir: engineDir,
      scene: motionScene,
      sceneIndex: 0,
      projectVisualContext: { motionThemeId: 'gold_obsidian', atmosphereFxMode: 'subtle' },
    });
    assert.equal(fpUpToDate.needsRefresh, false, 'Sidecar-backed animation should be up to date');

    // 4a: Changing motionSpec.data.atmosphere invalidates fingerprint
    const fpChangedAtmo = await computeSceneAnimationFingerprint({
      projectDir: projDir,
      motionEngineDir: engineDir,
      scene: {
        ...motionScene,
        motionSpec: {
          template: 'parallax_stage',
          renderedPath: 'media/motion/scene_11.mp4',
          data: { atmosphere: 'none', title: 'Fırtına' },
        },
      },
      sceneIndex: 0,
      projectVisualContext: { motionThemeId: 'gold_obsidian', atmosphereFxMode: 'subtle' },
    });
    assert.equal(fpChangedAtmo.needsRefresh, true, 'Changing motionSpec.data.atmosphere must trigger needsRefresh');

    // 4b: Changing atmosphereFxOverride invalidates fingerprint
    const fpChangedOverride = await computeSceneAnimationFingerprint({
      projectDir: projDir,
      motionEngineDir: engineDir,
      scene: { ...motionScene, atmosphereFxOverride: 'none' },
      sceneIndex: 0,
      projectVisualContext: { motionThemeId: 'gold_obsidian', atmosphereFxMode: 'subtle' },
    });
    assert.equal(fpChangedOverride.needsRefresh, true, 'Changing atmosphereFxOverride must trigger needsRefresh');

    // 4c: Updating cinema_v5_runtime.js invalidates engine hash -> needsRefresh: true
    fs.writeFileSync(fakeRuntime, '/* runtime v5.0.9 fractal lightning */', 'utf8');
    const fpChangedRuntime = await computeSceneAnimationFingerprint({
      projectDir: projDir,
      motionEngineDir: engineDir,
      scene: motionScene,
      sceneIndex: 0,
      projectVisualContext: { motionThemeId: 'gold_obsidian', atmosphereFxMode: 'subtle' },
    });
    assert.equal(fpChangedRuntime.needsRefresh, true, 'Updating cinema_v5_runtime.js must trigger needsRefresh');
    assert.notEqual(fpChangedRuntime.parts.engine, fpUpToDate.parts.engine);
    pass('4. animationFingerprint.ts (cinema_v5_runtime.js + atmosphereFxOverride + motionSpec.data.atmosphere)');

    // -----------------------------------------------------------------------
    // 5. Çevrimdışı Kılavuz & Anayasa Kalkanları
    // -----------------------------------------------------------------------
    const guidePath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
    const guideHtml = fs.readFileSync(guidePath, 'utf8');
    assert.ok(!/https?:\/\/[^\s"'<>]*(?:cdn|fonts\.googleapis|unpkg|jsdelivr|cdnjs)/i.test(guideHtml), '0 CDN violation in user guide');
    const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
    assert.ok(svgCount >= 9, `Expected >= 9 inline SVGs in user guide, found ${svgCount}`);
    assert.ok(guideHtml.includes('v4.8.2'), 'v4.8.2 guard must remain in guide');
    assert.ok(guideHtml.includes('(00:23)'), '(00:23) guard must remain in guide');
    assert.ok(guideHtml.includes('v5.0.9'), 'v5.0.9 must be documented in guide');
    pass(`5. Çevrimdışı kılavuz kalkanları (0 CDN, ${svgCount} inline <svg>, v4.8.2, (00:23), v5.0.9)`);

    console.log(`\nTÜM v5.0.9 TESTLERİ GEÇTİ (${passed}/5).`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('v5.0.9 TEST HATASI:', err);
  process.exit(1);
});
