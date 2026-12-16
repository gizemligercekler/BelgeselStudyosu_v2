/**
 * Belgesel Stüdyosu v5.0.1 — Isolated 0-LLM TypeScript Verification Suite:
 *   1. Atomic Batch SFX dB / Mute across matching scenes (`applySfxPatchToMatchingScenes`) + `sfxLocked: true`
 *   2. Persistent `sfx-library/user_sfx_defaults.json` (read/write, path-jail shield, `computeAutoSfxPlanPreview`, `generateAutoSfxTrack`)
 *   3. Project-isolated `culturalMotif` in `brand_config.json` (0 global leakage) + idempotent `rethemeAndSharpenCustomHtml` + `brand_intro.html` & `brand_outro.html` immunity
 *   4. User Guide (`v5.0.1`, `v5.0.0`, `v4.8.2`, `(00:23)`, `0 CDN`, `>= 9 inline <svg>`) & Constitution (`allowFlashFallback: false`, `BRAND_INTRO_CACHE_VERSION = 'v4.8.2'`) + UI wiring
 *
 * Strictly isolated inside `os.tmpdir()`, 0 live LLM calls, cleaned up in `finally`.
 */

import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  applySfxPatchToMatchingScenes,
  countScenesSharingSfx,
  generateAutoSfxTrack,
} from '../src/utils/sfxPlanner.ts';
import {
  computeAutoSfxPlanPreview,
  lookupUserSfxDefaultDb,
  readUserSfxDefaults,
  writeUserSfxDefault,
} from '../server/sceneSfxLibrary.ts';
import {
  patchProjectBrandConfig,
  readGlobalBrandConfig,
  readProjectBrandConfig,
  writeGlobalBrandConfig,
  type BrandStoreContext,
} from '../server/projectBrandStore.ts';
import {
  CULTURAL_MOTIF_IDS,
  rethemeAndSharpenCustomHtml,
} from '../server/motionThemes.ts';
import type { AutoSfxPlanPreviewItem, TimelineScene } from '../src/types/editor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function makeScene(overrides: Partial<TimelineScene> & { id: string; orderNumber: number }): TimelineScene {
  return {
    filename: overrides.filename ?? `media/scene_${overrides.orderNumber}.png`,
    cleanTitle: overrides.cleanTitle ?? `Sahne ${overrides.orderNumber}`,
    startSec: overrides.startSec ?? (overrides.orderNumber - 1) * 10,
    endSec: overrides.endSec ?? overrides.orderNumber * 10,
    durationSec: overrides.durationSec ?? 10,
    renderDurationSec: overrides.renderDurationSec ?? 11,
    zoomDirection: 'yakinlas',
    startScale: 1.0,
    endScale: 1.06,
    matchedExcerpt: overrides.matchedExcerpt ?? '',
    ...overrides,
  };
}

function test1_AtomicBatchSfxApply(): void {
  const scenes: TimelineScene[] = [
    makeScene({
      id: 'sc_1',
      orderNumber: 1,
      customSfx: { path: 'events/thunder_crack.mp3', label: 'thunder_crack.mp3', volumeDb: -18 },
    }),
    makeScene({
      id: 'sc_2',
      orderNumber: 2,
      customSfx: { path: 'events/rain_soft.wav', label: 'rain_soft.wav', volumeDb: -22 },
    }),
    makeScene({
      id: 'sc_3',
      orderNumber: 3,
      // Auto-matched to the same thunder file (no customSfx yet)
    }),
    makeScene({
      id: 'sc_4',
      orderNumber: 4,
      customSfx: { path: 'events/thunder_crack.mp3', label: 'thunder_crack.mp3', volumeDb: -20 },
    }),
  ];

  const autoMatchByKey: Record<string, AutoSfxPlanPreviewItem> = {
    sc_3: {
      sceneIndex: 2,
      sceneId: 'sc_3',
      orderNumber: 3,
      kind: 'event_sfx',
      concept: 'thunder',
      labelTr: 'Şimşek & Gök Gürültüsü',
      relPath: 'events/thunder_crack.mp3',
      fileName: 'thunder_crack.mp3',
    },
  };

  assert.equal(countScenesSharingSfx(scenes, autoMatchByKey, 'events/thunder_crack.mp3'), 3);
  assert.equal(countScenesSharingSfx(scenes, autoMatchByKey, 'events/rain_soft.wav'), 1);

  // Batch-apply -15 dB to all 3 thunder scenes atomically + lock them
  const applied = applySfxPatchToMatchingScenes({
    scenes,
    autoMatchByKey,
    targetSfxPath: 'events/thunder_crack.mp3',
    volumeDb: -15,
  });

  assert.equal(applied.matchedCount, 3);
  assert.deepEqual(applied.matchedIndices, [0, 2, 3]);
  assert.equal(applied.scenes[0].sfxVolumeDb, -15);
  assert.equal(applied.scenes[0].customSfx?.volumeDb, -15);
  assert.equal(applied.scenes[0].sfxLocked, true);
  assert.equal(applied.scenes[2].sfxVolumeDb, -15);
  assert.equal(applied.scenes[2].sfxLocked, true);
  assert.equal(applied.scenes[3].sfxVolumeDb, -15);
  assert.equal(applied.scenes[3].customSfx?.volumeDb, -15);
  assert.equal(applied.scenes[3].sfxLocked, true);
  // Unrelated rain scene MUST remain completely untouched
  assert.equal(applied.scenes[1].customSfx?.volumeDb, -22);
  assert.equal(applied.scenes[1].sfxLocked, undefined);

  // Batch-mute all 3 thunder scenes atomically
  const muted = applySfxPatchToMatchingScenes({
    scenes: applied.scenes,
    autoMatchByKey,
    targetSfxPath: 'events/thunder_crack.mp3',
    muteAutoSfx: true,
  });
  assert.equal(muted.matchedCount, 3);
  for (const idx of [0, 2, 3]) {
    assert.equal(muted.scenes[idx].muteAutoSfx, true);
    assert.equal(muted.scenes[idx].customSfx, null);
    assert.equal(muted.scenes[idx].sfxLocked, true);
  }
  assert.equal(muted.scenes[1].muteAutoSfx, undefined);

  console.log('✓ [1] Atomic batch SFX volume/mute apply across matching scenes + sfxLocked shield verified');
}

async function test2_PersistentUserSfxDefaults(tmpRoot: string): Promise<void> {
  const sfxRoot = path.join(tmpRoot, 'sfx-library');
  const eventsDir = path.join(sfxRoot, 'events');
  await fsp.mkdir(eventsDir, { recursive: true });
  await fsp.writeFile(path.join(eventsDir, 'thunder_crack_rumble.mp3'), Buffer.from('ID3_DUMMY_AUDIO_BYTES'));

  // Path traversal & invalid extension shields
  const badTrav = await writeUserSfxDefault(sfxRoot, '../escape.mp3', -16);
  assert.equal(badTrav.ok, false);
  const badAbs = await writeUserSfxDefault(sfxRoot, 'C:\\Windows\\system.wav', -16);
  assert.equal(badAbs.ok, false);
  const badExt = await writeUserSfxDefault(sfxRoot, 'events/notes.txt', -16);
  assert.equal(badExt.ok, false);

  // Valid atomic write -> read back from user_sfx_defaults.json
  const saved = await writeUserSfxDefault(sfxRoot, 'events/thunder_crack_rumble.mp3', -16);
  assert.equal(saved.ok, true);
  if (saved.ok) {
    assert.equal(saved.key, 'events/thunder_crack_rumble.mp3');
    assert.equal(saved.volumeDb, -16);
  }

  const defaults = await readUserSfxDefaults(sfxRoot);
  assert.equal(defaults['events/thunder_crack_rumble.mp3'], -16);
  assert.equal(lookupUserSfxDefaultDb(defaults, 'events/thunder_crack_rumble.mp3'), -16);
  assert.equal(lookupUserSfxDefaultDb(defaults, null, 'thunder_crack_rumble.mp3'), -16);

  // computeAutoSfxPlanPreview propagates defaultVolumeDb
  const preview = await computeAutoSfxPlanPreview({
    sfxRootDir: sfxRoot,
    scenes: [
      {
        id: 's1',
        orderNumber: 1,
        startSec: 0,
        durationSec: 8,
        imagePrompt: 'Dramatic lightning storm over temple',
        atmosphereTag: 'lightning',
      },
    ],
  });
  assert.equal(preview.length, 1);
  assert.equal(preview[0].kind, 'event_sfx');
  assert.equal(preview[0].defaultVolumeDb, -16);

  // generateAutoSfxTrack applies saved user default (-16 dB) over catalog default (-19 dB)
  const autoTrack = generateAutoSfxTrack(
    [
      makeScene({
        id: 's1',
        orderNumber: 1,
        startSec: 4,
        endSec: 12,
        durationSec: 8,
        imagePrompt: 'Dramatic lightning bolt over ancient mountain',
        atmosphereTag: 'lightning',
      }),
    ],
    [],
    { sfxVolumeDb: -20 },
    defaults
  );
  const thunderEv = autoTrack.find((e) => e.file === 'thunder_crack_rumble.mp3');
  assert.ok(thunderEv, 'Expected thunder_crack_rumble.mp3 in auto SFX track');
  assert.equal(thunderEv.volumeDb, -16, 'User default (-16 dB) must override catalog default');

  // Clear saved default with null
  const cleared = await writeUserSfxDefault(sfxRoot, 'events/thunder_crack_rumble.mp3', null);
  assert.equal(cleared.ok, true);
  const afterClear = await readUserSfxDefaults(sfxRoot);
  assert.equal(afterClear['events/thunder_crack_rumble.mp3'], undefined);

  console.log('✓ [2] Persistent user_sfx_defaults.json + path-jail + sceneSfxLibrary + sfxPlanner integration verified');
}

async function test3_CulturalMotifIsolationAndSvgImmunity(tmpRoot: string): Promise<void> {
  const ctx: BrandStoreContext = {
    projectsRootDir: path.join(tmpRoot, 'projects'),
    brandAssetsDir: path.join(tmpRoot, 'brand-assets'),
    brandMusicDir: path.join(tmpRoot, 'brand-assets', 'music'),
    brandCacheDir: path.join(tmpRoot, 'brand-assets', 'cache'),
    globalBrandConfigFile: path.join(tmpRoot, 'brand-assets', 'brand_config.json'),
  };

  // Save 'mesopotamian' on project A; project B and global config MUST NOT leak it!
  await patchProjectBrandConfig(ctx, 'proj_alpha', { culturalMotif: 'mesopotamian' });
  await patchProjectBrandConfig(ctx, 'proj_beta', { culturalMotif: 'levant_hebraic' });

  const cfgA = await readProjectBrandConfig(ctx, 'proj_alpha');
  const cfgB = await readProjectBrandConfig(ctx, 'proj_beta');
  const cfgC = await readProjectBrandConfig(ctx, 'proj_gamma_fresh');
  assert.equal(cfgA.config.culturalMotif, 'mesopotamian');
  assert.equal(cfgB.config.culturalMotif, 'levant_hebraic');
  assert.equal(cfgC.config.culturalMotif, undefined, 'Fresh project must have zero motif leakage');

  await writeGlobalBrandConfig(ctx, { ...cfgA.config, culturalMotif: 'islamic_arabesque' });
  const globalCfg = await readGlobalBrandConfig(ctx);
  assert.equal(globalCfg.config.culturalMotif, undefined, 'Global brand_config must NEVER store culturalMotif');

  // Idempotent SVG injection across all 4 cultural motifs + brand_intro/brand_outro immunity
  const sampleHtml = `<!DOCTYPE html><html><head><title>Scene</title></head><body><div class="cv5-stage"><h1>Test</h1></div></body></html>`;
  for (const motifId of CULTURAL_MOTIF_IDS) {
    const pass1 = rethemeAndSharpenCustomHtml(sampleHtml, 'terracotta_sand', 'custom_scene_2.html', motifId);
    const pass2 = rethemeAndSharpenCustomHtml(pass1, 'terracotta_sand', 'custom_scene_2.html', motifId);
    assert.equal(pass1, pass2, `TS rethemeAndSharpenCustomHtml not idempotent for motif=${motifId}`);
    if (motifId === 'classic') {
      assert.equal(pass1.includes('id="cinema-cultural-motif"'), false);
    } else {
      assert.ok(pass1.includes(`data-cultural-motif="${motifId}"`));
      assert.ok(pass1.includes('<svg '));
    }
  }

  for (const protectedName of ['brand_intro.html', 'brand_outro.html']) {
    const absPath = path.join(REPO_ROOT, 'motion-engine', 'templates', protectedName);
    const raw = await fsp.readFile(absPath, 'utf-8');
    const out = rethemeAndSharpenCustomHtml(raw, 'terracotta_sand', protectedName, 'mesopotamian');
    assert.equal(out, raw, `${protectedName} MUST remain byte-for-byte immutable!`);
  }

  console.log('✓ [3] Project-isolated culturalMotif + idempotent TS SVG injection + brand_intro/brand_outro immunity verified');
}

async function test4_GuideConstitutionAndUiWiring(): Promise<void> {
  // 4a) User Guide HTML checks
  const guideHtml = await fsp.readFile(
    path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
    'utf-8'
  );
  assert.equal(/https?:\/\//i.test(guideHtml), false, 'Guide must have 0 external CDN links');
  const svgMatches = guideHtml.match(/<svg\b/gi) || [];
  assert.ok(svgMatches.length >= 9, `Guide must contain >= 9 inline <svg>, got ${svgMatches.length}`);
  for (const marker of ['v5.0.1', 'v5.0.0', 'v4.9.9', 'v4.8.2', '(00:23)']) {
    assert.ok(guideHtml.includes(marker), `Guide missing marker "${marker}"`);
  }

  // 4b) server.ts constitution & new routes
  const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
  assert.ok(
    serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
    "BRAND_INTRO_CACHE_VERSION = 'v4.8.2' must be preserved"
  );
  assert.ok(serverSrc.includes('allowFlashFallback: false'), 'allowFlashFallback: false must be preserved');
  assert.ok(serverSrc.includes("'/api/projects/:slug/cultural-motif'"), 'Missing /cultural-motif route');
  assert.ok(serverSrc.includes("'/api/sfx/user-defaults'"), 'Missing /api/sfx/user-defaults route');

  // 4c) UI components wiring checks (Apple Simplicity — 0 new toolbars)
  const popoverSrc = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src', 'components', 'SceneSfxPopover.tsx'),
    'utf-8'
  );
  assert.ok(popoverSrc.includes('scene-sfx-apply-all-'), 'SceneSfxPopover missing batch checkbox');
  assert.ok(popoverSrc.includes('scene-sfx-save-default-'), 'SceneSfxPopover missing default checkbox');
  assert.ok(popoverSrc.includes('Gelecek projeler için varsayılan ses yap'));

  const vfxPreviewSrc = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src', 'components', 'CinemaVfxPreviewOverlay.tsx'),
    'utf-8'
  );
  for (const prof of ['lightning', 'rain', 'smoke', 'embers', 'mist_wind', 'god_rays']) {
    assert.ok(vfxPreviewSrc.includes(`'${prof}'`), `CinemaVfxPreviewOverlay missing profile '${prof}'`);
  }
  assert.equal(/Math\.random\s*\(/.test(vfxPreviewSrc), false, 'CinemaVfxPreviewOverlay must have 0 Math.random()');

  const step1Src = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src', 'components', 'Step1Upload.tsx'),
    'utf-8'
  );
  const step2Src = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src', 'components', 'Step2Timeline.tsx'),
    'utf-8'
  );
  assert.ok(step1Src.includes('🏛️') && step1Src.includes('culturalMotif'), 'Step1Upload missing compact 🏛️ Motif selector');
  assert.ok(step2Src.includes('🏛️') && step2Src.includes('culturalMotif'), 'Step2Timeline missing compact 🏛️ Motif selector');

  console.log(`✓ [4] Guide (v5.0.1, 0 CDN, ${svgMatches.length} SVGs), Constitution & Apple-simple UI wiring verified`);
}

async function main(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgesel_v501_ts_'));
  try {
    test1_AtomicBatchSfxApply();
    await test2_PersistentUserSfxDefaults(tmpRoot);
    await test3_CulturalMotifIsolationAndSvgImmunity(tmpRoot);
    await test4_GuideConstitutionAndUiWiring();
    console.log('\n✅ ALL v5.0.1 TypeScript Batch SFX, Persistent Defaults & Cultural Motif Tests PASSED (0 live LLM, temp cleaned).');
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ v5.0.1 TypeScript test suite failed:', err);
  process.exit(1);
});
