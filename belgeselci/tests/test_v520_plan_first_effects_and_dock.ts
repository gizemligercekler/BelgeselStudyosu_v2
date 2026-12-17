/**
 * Belgesel Stüdyosu v5.2.0 — İzole Sıfır-API Doğrulama Testi
 *
 * Kapsam:
 *  1. `strictPlannedOnly` (varsayılan): Tema/kelime tahmininden 0 otomatik SFX & 0 otomatik VFX.
 *  2. Plan-odaklı birleşik VFX + SFX (`plannedVisualFx` / `plannedSfx` / `preFlightPlanScorer` / `user_sfx_defaults`).
 *  3. Stok klip meta veri uyum kalkanı (`reconcilePlannedEffectsWithStockMeta`).
 *  4. `bulkEffectsManager`: `summarizeProjectEffects`, `removeSfxFromAllScenes`, `removeVfxFromAllScenes`, `clearAllEffectsFromScene`, `clearAllSfxAcrossProject`, `clearAllVfxAcrossProject`.
 *  5. `Ctrl+K` Yönetmen Komut Asistanı: `"tüm temple seslerini kaldır"` / `"tüm şimşek görsel efektlerini sil"` / `"tüm ses efektlerini temizle"` / `"tüm görsel efektleri kaldır"` + güvenlik kalkanı.
 *  6. Kaynak doğrulaması (`ActiveSceneEffectsDock.tsx`, `Step2Timeline.tsx`, `02_scene_planner.md`, `03_curator.md`, Kılavuz kalkanları).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SfxLibraryCategoryStatus, TimelineScene } from '../src/types/editor';
import {
  matchRealSfxForScenes,
  detectSceneSfxVisualMismatch,
  autoSyncSingleSceneSfx,
} from '../src/utils/sfxMatcher';
import {
  applyPlannedEffectsToScene,
  reconcilePlannedEffectsWithStockMeta,
} from '../src/utils/plannedEffects';
import { scoreAndNormalizeScenePlan } from '../server/preFlightPlanScorer';
import {
  summarizeProjectEffects,
  removeSfxFromScene,
  removeSfxFromAllScenes,
  removeVfxFromScene,
  removeVfxFromAllScenes,
  clearAllEffectsFromScene,
  clearAllSfxAcrossProject,
  clearAllVfxAcrossProject,
} from '../src/utils/bulkEffectsManager';
import {
  resolvePreviewAtmosphereProfiles,
} from '../src/components/CinemaVfxPreviewOverlay';
import { buildActiveFlatVfxList } from '../src/utils/vfxFlatList';
import {
  parseDirectorCommandLocal,
  detectBlockedDirectorCommand,
} from '../server/directorAssistant';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');

function makeTempFile(tmpRoot: string, relPath: string): string {
  const abs = path.join(tmpRoot, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, Buffer.from('ID3dummy-audio-header'));
  return abs;
}

function makeScene(idx: number, overrides: Partial<TimelineScene> = {}): TimelineScene {
  return {
    id: `scene_${idx + 1}`,
    orderNumber: idx + 1,
    filename: `scene_${idx + 1}.jpg`,
    cleanTitle: `Sahne ${idx + 1}`,
    startSec: idx * 8,
    endSec: (idx + 1) * 8,
    durationSec: 8,
    renderDurationSec: 8,
    zoomDirection: 'yakinlas',
    startScale: 1,
    endScale: 1.05,
    matchedExcerpt: '',
    mediaType: 'ai_image',
    status: 'ready',
    ...overrides,
  };
}

async function run(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v520-'));
  let passed = 0;
  const check = (label: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS [${passed}] ${label}`);
  };

  try {
    const categories: SfxLibraryCategoryStatus[] = [
      {
        id: 'ambience',
        labelTr: 'Ambiyans',
        descriptionTr: 'Ambiyans sesleri',
        keywordsTr: [],
        keywordsEn: [],
        actorTriggers: [],
        ready: true,
        defaultDb: -18,
        maxDurationSec: 8,
        fadeInSec: 0.4,
        fadeOutSec: 0.8,
        files: [
          {
            name: 'rain.mp3',
            path: makeTempFile(tmpRoot, 'sfx-library/ambience/rain.mp3'),
            url: '/api/sfx-preview?path=ambience%2Frain.mp3',
            durationSec: 12,
          },
          {
            name: 'wind.mp3',
            path: makeTempFile(tmpRoot, 'sfx-library/ambience/wind.mp3'),
            url: '/api/sfx-preview?path=ambience%2Fwind.mp3',
            durationSec: 12,
          },
          {
            name: 'temple.mp3',
            path: makeTempFile(tmpRoot, 'sfx-library/ambience/temple.mp3'),
            url: '/api/sfx-preview?path=ambience%2Ftemple.mp3',
            durationSec: 12,
          },
          {
            name: 'fire.mp3',
            path: makeTempFile(tmpRoot, 'sfx-library/ambience/fire.mp3'),
            url: '/api/sfx-preview?path=ambience%2Ffire.mp3',
            durationSec: 12,
          },
        ],
      },
      {
        id: 'thunder_lightning',
        labelTr: 'Şimşek',
        descriptionTr: 'Şimşek sesleri',
        keywordsTr: [],
        keywordsEn: [],
        actorTriggers: [],
        ready: true,
        defaultDb: -14,
        maxDurationSec: 6,
        fadeInSec: 0.1,
        fadeOutSec: 0.6,
        files: [
          {
            name: 'thunder_crack_rumble.mp3',
            path: makeTempFile(tmpRoot, 'sfx-library/thunder_lightning/thunder_crack_rumble.mp3'),
            url: '/api/sfx-preview?path=thunder_lightning%2Fthunder_crack_rumble.mp3',
            durationSec: 5,
          },
        ],
      },
      {
        id: 'temple_ambience',
        labelTr: 'Tapınak',
        descriptionTr: 'Tapınak ambiyans',
        keywordsTr: ['tapınak', 'inanç'],
        keywordsEn: ['temple', 'sanctuary', 'altar'],
        actorTriggers: [],
        ready: true,
        defaultDb: -18,
        maxDurationSec: 8,
        fadeInSec: 0.5,
        fadeOutSec: 0.8,
        files: [
          {
            name: 'temple.mp3',
            path: makeTempFile(tmpRoot, 'sfx-library/temple_ambience/temple.mp3'),
            url: '/api/sfx-preview?path=temple_ambience%2Ftemple.mp3',
            durationSec: 10,
          },
        ],
      },
    ];

    // 1. Strict Plan-Only Zero-Surprise SFX & VFX (Default strictPlannedOnly = true)
    check('1. strictPlannedOnly varsayılan: tema & kelimeden 0 SFX ve 0 VFX', () => {
      const templeKeywordScene = makeScene(0, {
        cleanTitle: 'Antik Tapınak Sunağı',
        matchedExcerpt:
          'Ancient temple sanctuary rainstorm and fire inside ancient_desert altar chamber',
        imagePrompt:
          '7th-century BCE stone temple altar in pouring rain and fire flames, full-frame edge-to-edge photograph',
        mediaType: 'ai_image',
        atmosphereTag: 'temple',
        motionSpec: {
          template: 'cinematic_scene',
          data: { theme: 'ancient_desert', headline: 'Tapınak' },
        },
      });
      // Test as both ai_image with motion metadata and standard scene
      const eventsDefault = matchRealSfxForScenes([templeKeywordScene], categories);
      assert.equal(eventsDefault.length, 0, 'strictPlannedOnly must return 0 guessed SFX events');

      const vfxPreviewDefault = resolvePreviewAtmosphereProfiles(templeKeywordScene, 'subtle');
      assert.deepEqual(vfxPreviewDefault, [], 'strictPlannedOnly preview VFX must return []');

      const flatVfxDefault = buildActiveFlatVfxList(templeKeywordScene);
      assert.deepEqual(flatVfxDefault, [], 'strictPlannedOnly flat VFX list must return []');

      const mismatchCheck = detectSceneSfxVisualMismatch(templeKeywordScene);
      assert.equal(mismatchCheck.hasMismatch, false, 'strictPlannedOnly should not demand missing auto SFX');

      const syncRes = autoSyncSingleSceneSfx(templeKeywordScene, {
        availableSfxRelPaths: ['ambience/rain.mp3', 'ambience/temple.mp3'],
      });
      assert.equal(syncRes.changed, false, 'autoSyncSingleSceneSfx should never invent SFX by default');

      // Even with opt-in allowAutoGuess: true, temple_ambience & ancient_desert theme are permanently dead
      const eventsGuess = matchRealSfxForScenes(
        [
          makeScene(0, {
            mediaType: 'motion_graphic',
            matchedExcerpt: 'Kutsal inanç yeraltı tapınağı',
            motionSpec: {
              template: 'cinematic_scene',
              data: { theme: 'sacred_temple', headline: 'Tapınak' },
            },
          }),
        ],
        categories,
        { allowAutoGuess: true }
      );
      assert.equal(
        eventsGuess.some((e) => e.categoryId === 'temple_ambience'),
        false,
        'temple_ambience must never trigger even when allowAutoGuess=true'
      );
    });

    // 2. Plan-First hydration (`plannedVisualFx` & `plannedSfx` + `scoreAndNormalizeScenePlan`)
    check('2. Birleşik Görsel + VFX + SFX planı doğru hidrasyon ve userDefaults uygular', () => {
      const availSfx = [
        'ambience/rain.mp3',
        'thunder_lightning/thunder_crack_rumble.mp3',
        'ambience/fire.mp3',
      ];
      const userDefaults = {
        'thunder_lightning/thunder_crack_rumble.mp3': -25,
        'ambience/rain.mp3': -21,
      };

      const plannedResult = applyPlannedEffectsToScene<Record<string, unknown>>(
        {
          orderNumber: 1,
          title: 'Fırtına Tapınağı',
          mediaType: 'ai_image',
          plannedVisualFx: ['rain', 'lightning'],
          plannedSfx: ['ambience/rain.mp3', 'thunder_lightning/thunder_crack_rumble.mp3'],
        },
        {
          availableSfxRelPaths: availSfx,
          userDefaults,
        }
      );

      assert.deepEqual(plannedResult.atmosphereFxLayers, ['rain', 'lightning']);
      assert.equal(plannedResult.atmosphereFxOverride, 'rain');
      const plannedCustom = plannedResult.customSfx as { path?: string; volumeDb?: number } | null;
      const plannedExtra = plannedResult.extraSfx as Array<{ path?: string; volumeDb?: number }> | undefined;
      assert.equal(plannedCustom?.path, 'ambience/rain.mp3');
      assert.equal(plannedCustom?.volumeDb, -21);
      assert.equal(plannedExtra?.length, 1);
      assert.equal(plannedExtra?.[0].path, 'thunder_lightning/thunder_crack_rumble.mp3');
      assert.equal(plannedExtra?.[0].volumeDb, -25);
      assert.equal(plannedResult.sfxLocked, true);

      // scoreAndNormalizeScenePlan seals calm scenes & preserves planned scenes
      const preFlight = scoreAndNormalizeScenePlan(
        [
          {
            orderNumber: 1,
            title: 'Fırtına Anı',
            startSec: 0,
            endSec: 8,
            durationSec: 8,
            mediaType: 'ai_image',
            imagePrompt: '7th-century BCE stone sanctuary in heavy storm rain and lightning flashes, full-frame edge-to-edge photograph',
            plannedVisualFx: ['rain', 'lightning'],
            plannedSfx: ['ambience/rain.mp3', 'thunder_lightning/thunder_crack_rumble.mp3'],
          },
          {
            orderNumber: 2,
            title: 'Sakin Tapınak Anlatısı',
            startSec: 8,
            endSec: 16,
            durationSec: 8,
            mediaType: 'ai_image',
            imagePrompt: '7th-century BCE dry limestone courtyard in calm sunlight with temple columns, full-frame edge-to-edge photograph',
            plannedVisualFx: [],
            plannedSfx: [],
          },
        ],
        {
          availableSfxRelPaths: availSfx,
          userDefaults,
          strictPlannedOnly: true,
        }
      );

      const s1 = preFlight.scenes[0] as Record<string, unknown>;
      const s2 = preFlight.scenes[1] as Record<string, unknown>;
      assert.deepEqual(s1.atmosphereFxLayers, ['rain', 'lightning']);
      assert.equal((s1.customSfx as { path?: string } | null)?.path, 'ambience/rain.mp3');
      assert.equal(s1.sfxLocked, true);

      assert.deepEqual(s2.atmosphereFxLayers, []);
      assert.equal(s2.atmosphereFxOverride, 'none');
      assert.equal(s2.customSfx, null);
      assert.deepEqual(s2.extraSfx, []);
      assert.equal(s2.muteAutoSfx, true);
      assert.equal(s2.sfxLocked, true);
    });

    // 3. Stock Metadata Reconciliation
    check('3. Stok klip meta verisiyle uyumsuz efektler otomatik temizlenir', () => {
      const dryReconciled = reconcilePlannedEffectsWithStockMeta<Record<string, unknown>>(
        {
          mediaType: 'stock_video',
          atmosphereFxLayers: ['rain', 'lightning'],
          atmosphereFxOverride: 'rain',
          plannedVisualFx: ['rain', 'lightning'],
          customSfx: { path: 'ambience/rain.mp3', label: 'rain.mp3', volumeDb: -18 },
          extraSfx: [{ path: 'thunder_lightning/thunder_crack_rumble.mp3', label: 'thunder_crack_rumble.mp3', volumeDb: -25 }],
          plannedSfx: ['ambience/rain.mp3', 'thunder_lightning/thunder_crack_rumble.mp3'],
        },
        'Dry sunny limestone desert ruins aerial view'
      );

      assert.deepEqual(dryReconciled.atmosphereFxLayers, []);
      assert.equal(dryReconciled.atmosphereFxOverride, 'none');
      assert.equal(dryReconciled.customSfx, null);
      assert.deepEqual(dryReconciled.extraSfx, []);
      assert.equal(dryReconciled.muteAutoSfx, true);
      assert.equal(dryReconciled.sfxLocked, true);

      const stormReconciled = reconcilePlannedEffectsWithStockMeta<Record<string, unknown>>(
        {
          mediaType: 'stock_video',
          atmosphereFxLayers: ['rain', 'lightning'],
          atmosphereFxOverride: 'rain',
          customSfx: { path: 'ambience/rain.mp3', label: 'rain.mp3', volumeDb: -18 },
        },
        'Heavy rainstorm and lightning strike clouds'
      );
      assert.deepEqual(stormReconciled.atmosphereFxLayers, ['rain', 'lightning']);
      assert.equal((stormReconciled.customSfx as { path?: string } | null)?.path, 'ambience/rain.mp3');
    });

    // 4. Bulk Effects Manager (summarize + targeted single/all remove + clear all)
    check('4. bulkEffectsManager: 10 sahneli temple.mp3 ve 5 sahneli Şimşek toplu yönetimi', () => {
      const scenes: TimelineScene[] = Array.from({ length: 12 }, (_, idx) => {
        const hasTemple = idx < 10;
        const hasRain = idx === 2 || idx === 3;
        const hasLightning = idx < 5;
        const hasEmbers = idx === 0;
        return makeScene(idx, {
          customSfx: hasTemple
            ? { path: 'ambience/temple.mp3', label: 'temple.mp3', volumeDb: -18 }
            : null,
          extraSfx: hasRain
            ? [{ path: 'ambience/rain.mp3', label: 'rain.mp3', volumeDb: -20 }]
            : [],
          atmosphereFxLayers:
            hasLightning && hasEmbers
              ? ['lightning', 'embers']
              : hasLightning
                ? ['lightning']
                : [],
          atmosphereFxOverride: hasLightning ? 'lightning' : 'none',
        });
      });

      const summary = summarizeProjectEffects(scenes);
      const templeSummary = summary.sfx.find((s) => s.path === 'ambience/temple.mp3');
      assert.ok(templeSummary, 'temple.mp3 must be summarized');
      assert.equal(templeSummary.count, 10);
      assert.equal(templeSummary.sceneNumbers.length, 10);

      const lightningSummary = summary.vfx.find((v) => v.profile === 'lightning');
      assert.ok(lightningSummary, 'lightning must be summarized');
      assert.equal(lightningSummary.count, 5);

      // Single scene SFX removal leaves rain.mp3 intact on scene #3 (idx 2)
      const singleRm = removeSfxFromScene(scenes[2], 'temple.mp3');
      assert.equal(singleRm.removed, true);
      assert.equal(singleRm.scene.customSfx?.path, 'ambience/rain.mp3');
      assert.deepEqual(singleRm.scene.extraSfx, []);

      // Bulk remove temple.mp3 across all 12 scenes -> 10 scenes modified, rain.mp3 preserved!
      const bulkTemple = removeSfxFromAllScenes(scenes, 'temple.mp3');
      assert.equal(bulkTemple.removedFromCount, 10);
      assert.equal(bulkTemple.scenes[2].customSfx?.path, 'ambience/rain.mp3');
      assert.equal(bulkTemple.scenes[0].customSfx, null);
      assert.equal(bulkTemple.scenes[0].muteAutoSfx, true);
      assert.equal(bulkTemple.scenes[0].sfxLocked, true);

      // Single VFX removal preserves 'embers' on scene #1 (idx 0)
      const singleVfxRm = removeVfxFromScene(scenes[0], 'lightning');
      assert.equal(singleVfxRm.removed, true);
      assert.deepEqual(singleVfxRm.scene.atmosphereFxLayers, ['embers']);
      assert.equal(singleVfxRm.scene.atmosphereFxOverride, 'embers');

      // Bulk remove 'lightning' across all scenes -> 5 scenes modified, scene #1 keeps 'embers'
      const bulkLightning = removeVfxFromAllScenes(scenes, 'lightning');
      assert.equal(bulkLightning.removedFromCount, 5);
      assert.deepEqual(bulkLightning.scenes[0].atmosphereFxLayers, ['embers']);
      assert.deepEqual(bulkLightning.scenes[1].atmosphereFxLayers, []);
      assert.equal(bulkLightning.scenes[1].atmosphereFxOverride, 'none');

      // clearAllEffectsFromScene resets scene #1 completely
      const clearedOne = clearAllEffectsFromScene(scenes[0]);
      assert.equal(clearedOne.customSfx, null);
      assert.deepEqual(clearedOne.extraSfx, []);
      assert.equal(clearedOne.muteAutoSfx, true);
      assert.equal(clearedOne.sfxLocked, true);
      assert.deepEqual(clearedOne.atmosphereFxLayers, []);
      assert.equal(clearedOne.atmosphereFxOverride, 'none');

      // clearAllSfxAcrossProject & clearAllVfxAcrossProject
      const clearedSfx = clearAllSfxAcrossProject(scenes);
      assert.equal(summarizeProjectEffects(clearedSfx.scenes).totalSfxCount, 0);
      const clearedVfx = clearAllVfxAcrossProject(scenes);
      assert.equal(summarizeProjectEffects(clearedVfx.scenes).totalVfxCount, 0);
    });

    // 5. Ctrl+K Director Assistant Deterministic Commands (0-LLM) + Security Guard
    check('5. Ctrl+K Yönetmen Asistanı 0-kota toplu efekt silme + güvenlik kalkanı', () => {
      const cmdTemple = parseDirectorCommandLocal('tüm temple seslerini kaldır');
      assert.equal(cmdTemple.source, 'local');
      assert.equal(cmdTemple.actions.length, 1);
      assert.equal(cmdTemple.actions[0].type, 'batch_scene_sfx_remove');

      const cmdLightning = parseDirectorCommandLocal('tüm şimşek görsel efektlerini sil');
      assert.equal(cmdLightning.source, 'local');
      assert.equal(cmdLightning.actions.length, 1);
      assert.deepEqual(cmdLightning.actions[0], {
        type: 'batch_scene_vfx_remove',
        profile: 'lightning',
        labelTr: 'Şimşek',
      });

      const cmdClearSfx = parseDirectorCommandLocal('tüm ses efektlerini temizle');
      assert.equal(cmdClearSfx.source, 'local');
      assert.deepEqual(cmdClearSfx.actions[0], { type: 'clear_all_project_sfx' });

      const cmdClearVfx = parseDirectorCommandLocal('tüm görsel efektleri kaldır');
      assert.equal(cmdClearVfx.source, 'local');
      assert.deepEqual(cmdClearVfx.actions[0], { type: 'clear_all_project_vfx' });

      // Dangerous wipe stays blocked
      const dangerous = detectBlockedDirectorCommand('projeyi sıfırla ve tüm medyaları sil');
      assert.equal(dangerous.blocked, true);

      const dirSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/server/directorAssistant.ts'),
        'utf-8'
      );
      assert.ok(
        dirSrc.includes('allowFlashFallback: false'),
        'directorAssistant.ts must preserve allowFlashFallback: false'
      );
    });

    // 6. UI Dock, Harness & Manual Verification
    check('6. ActiveSceneEffectsDock, Harness 02/03 ve Kılavuz kalkanları doğrulandı', () => {
      const dockSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/ActiveSceneEffectsDock.tsx'),
        'utf-8'
      );
      assert.ok(dockSrc.includes('+ Ses Ekle'));
      assert.ok(dockSrc.includes('+ Görsel Ekle'));
      assert.ok(dockSrc.includes('🧹 Sahneyi Temizle'));
      assert.ok(dockSrc.includes('🗂️ Tüm Proje Efektleri'));
      assert.ok(dockSrc.includes('🗑️ Tüm ('));
      assert.ok(dockSrc.includes('Tümünden Sil'));
      assert.ok(dockSrc.includes('🔇 Tüm Ses Efektlerini Temizle'));
      assert.ok(dockSrc.includes('🚫 Tüm Görsel Efektleri Temizle'));

      const step2Src = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/Step2Timeline.tsx'),
        'utf-8'
      );
      assert.ok(step2Src.includes('<ActiveSceneEffectsDock'));

      const plannerHarness = fs.readFileSync(
        path.join(REPO_ROOT, 'harnesses/02_scene_planner.md'),
        'utf-8'
      );
      const curatorHarness = fs.readFileSync(
        path.join(REPO_ROOT, 'harnesses/03_curator.md'),
        'utf-8'
      );
      assert.ok(plannerHarness.includes('plannedVisualFx') && plannerHarness.includes('plannedSfx'));
      assert.ok(curatorHarness.includes('plannedVisualFx') && curatorHarness.includes('plannedSfx'));

      const manualHtml = fs.readFileSync(
        path.join(REPO_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      assert.equal(/https?:\/\/cdn\./i.test(manualHtml), false, '0 CDN links allowed in manual');
      const svgCount = (manualHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Expected >= 9 inline <svg>, got ${svgCount}`);
      assert.ok(manualHtml.includes('v4.8.2'), 'v4.8.2 shield must be preserved');
      assert.ok(manualHtml.includes('(00:23)'), '(00:23) shield must be preserved');
      assert.ok(manualHtml.includes('v5.2.0'), 'v5.2.0 section must exist in manual');
    });

    console.log(`\nALL ${passed} v5.2.0 TESTS PASSED!`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

void run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
