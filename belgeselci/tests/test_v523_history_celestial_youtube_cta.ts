/**
 * Belgesel Stüdyosu v5.2.3 — Isolated Zero-API Verification Suite
 *
 * Covers all 4 modules without touching `projects/` or `media-library/`:
 *   1) Plan-First Effect Audit & "%100 Eminsen Ata" (`effectsConfidence`) shield + closed side channels
 *   2) Global 50-step Undo (`Ctrl+Z`) / Redo (`Ctrl+Y`) immutable history manager & input-focus guard
 *   3) `celestial_voice` (Gökyüzü / Uhrevi Yankı, -22 dB, strict plan-only shield, zero auto-guess)
 *   4) Diversified 6-variant & 9-anchor/custom-coordinate YouTube CTA catalog, serialization & UI wiring
 *   5) Offline guide (`docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`) v5.2.3 & shields
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  applyPlannedEffectsToScene,
  CELESTIAL_VOICE_REL_PATH,
  DEFAULT_CELESTIAL_SFX_DB,
  getDefaultDbForPlannedSfxPath,
  hasMetaphoricalOrNeutralEffectGuard,
  normalizeEffectsConfidence,
  normalizePlannedVisualFxList,
  reconcilePlannedEffectsWithStockMeta,
  resolvePlannedSfxAgainstLibrary,
} from '../src/utils/plannedEffects.ts';
import { matchRealSfxForScenes } from '../src/utils/sfxMatcher.ts';
import { buildActiveFlatSfxList, FLAT_SFX_DEFAULT_CELESTIAL_DB } from '../src/utils/sfxFlatList.ts';
import {
  canRedo,
  canUndo,
  createTimelineHistoryState,
  MAX_HISTORY_STEPS,
  pushHistorySnapshot,
  redoHistory,
  shouldIgnoreUndoRedoShortcut,
  undoHistory,
  type TimelineHistorySnapshot,
} from '../src/utils/timelineHistory.ts';
import {
  clampCtaCustomPercent,
  clampCtaDurationSec,
  clampCtaScale,
  createDefaultYoutubeCtaPlacement,
  formatCtaTimecode,
  getActiveYoutubeCtaPlacementsAtTime,
  normalizeYoutubeCtaPlacements,
  parseCtaTimecodeToSeconds,
  resolveYoutubeCtaPreviewPosition,
  YOUTUBE_CTA_GRID_ANCHORS,
  YOUTUBE_CTA_VARIANTS,
} from '../src/utils/youtubeCtaCatalog.ts';
import { buildTimelineJson } from '../src/utils/exportBundle.ts';
import type { SfxLibraryCategoryStatus, TimelineScene, YoutubeCtaPlacement } from '../src/types/editor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

function makeScene(overrides: Partial<TimelineScene> = {}): TimelineScene {
  return {
    id: overrides.id || 'sc-1',
    orderNumber: overrides.orderNumber ?? 1,
    filename: overrides.filename || '001.jpg',
    cleanTitle: overrides.cleanTitle || 'Antik Sahne',
    startSec: overrides.startSec ?? 0,
    endSec: overrides.endSec ?? 10,
    durationSec: overrides.durationSec ?? 10,
    renderDurationSec: overrides.renderDurationSec ?? 11,
    zoomDirection: overrides.zoomDirection || 'yakinlas',
    startScale: overrides.startScale ?? 1.0,
    endScale: overrides.endScale ?? 1.06,
    matchedExcerpt: overrides.matchedExcerpt || 'Tarihsel anlatım metni.',
    mediaType: overrides.mediaType || 'ai_image',
    ...overrides,
  };
}

function makeFakeSfxCategories(): SfxLibraryCategoryStatus[] {
  return [
    {
      id: 'rain',
      labelTr: 'Yağmur',
      descriptionTr: 'Yağmur sesi',
      keywordsTr: ['yağmur'],
      keywordsEn: ['rain'],
      actorTriggers: ['rain'],
      defaultDb: -18,
      maxDurationSec: 12,
      fadeInSec: 0.5,
      fadeOutSec: 0.8,
      ready: true,
      files: [{ name: 'rain.mp3', path: 'ambience/rain.mp3', durationSec: 12, sizeBytes: 50000 }],
    },
    {
      id: 'fire',
      labelTr: 'Ateş',
      descriptionTr: 'Ateş çıtırtısı',
      keywordsTr: ['ateş'],
      keywordsEn: ['fire'],
      actorTriggers: ['fire'],
      defaultDb: -18,
      maxDurationSec: 12,
      fadeInSec: 0.5,
      fadeOutSec: 0.8,
      ready: true,
      files: [{ name: 'fire.mp3', path: 'ambience/fire.mp3', durationSec: 12, sizeBytes: 50000 }],
    },
    {
      id: 'wind',
      labelTr: 'Rüzgar',
      descriptionTr: 'Rüzgar sesi',
      keywordsTr: ['rüzgar'],
      keywordsEn: ['wind'],
      actorTriggers: ['wind'],
      defaultDb: -20,
      maxDurationSec: 12,
      fadeInSec: 0.5,
      fadeOutSec: 0.8,
      ready: true,
      files: [{ name: 'wind.mp3', path: 'ambience/wind.mp3', durationSec: 12, sizeBytes: 50000 }],
    },
    {
      id: 'celestial_voice',
      labelTr: 'Gökyüzü / Uhrevi Yankı (Hayalet / İlahi Ses)',
      descriptionTr: 'Uhrevi göksel yankı',
      keywordsTr: ['ilahi ses'],
      keywordsEn: ['celestial voice'],
      actorTriggers: [],
      defaultDb: -22,
      maxDurationSec: 10,
      fadeInSec: 0.8,
      fadeOutSec: 1.2,
      ready: true,
      files: [
        {
          name: 'celestial_sky_echo.mp3',
          path: 'celestial_voice/celestial_sky_echo.mp3',
          durationSec: 9,
          sizeBytes: 90000,
        },
      ],
    },
  ];
}

async function runTests(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel_v523_test_'));
  let passed = 0;

  try {
    // =========================================================================
    // MODULE 1: "%100 Eminsen Ata" Confidence Shield & Closed Side Channels
    // =========================================================================
    {
      assert.equal(normalizeEffectsConfidence('high'), 'high');
      assert.equal(normalizeEffectsConfidence('medium'), 'medium');
      assert.equal(normalizeEffectsConfidence('low'), 'low');
      assert.equal(normalizeEffectsConfidence('unknown'), undefined);

      // Medium / low confidence MUST strip all planned VFX & SFX
      assert.deepEqual(normalizePlannedVisualFxList(['rain', 'lightning'], 'medium'), []);
      assert.deepEqual(normalizePlannedVisualFxList(['smoke', 'god_rays'], 'low'), []);
      assert.deepEqual(
        normalizePlannedVisualFxList(['rain', 'lightning'], 'high'),
        ['rain', 'lightning']
      );

      // Metaphorical phrases must be caught & stripped
      assert.equal(
        hasMetaphoricalOrNeutralEffectGuard({
          cleanTitle: 'Fırtınalı dönem',
          matchedExcerpt: 'Ateşli sözler söylendi.',
        }),
        true
      );
      assert.equal(
        hasMetaphoricalOrNeutralEffectGuard({
          cleanTitle: 'Karanlık çağ',
          matchedExcerpt: 'Bulutlu tarih anlatılıyor.',
        }),
        true
      );

      const availableRelPaths = [
        'ambience/rain.mp3',
        'ambience/fire.mp3',
        'ambience/wind.mp3',
        'celestial_voice/celestial_sky_echo.mp3',
      ];
      const metaphorApplied = applyPlannedEffectsToScene(
        {
          mediaType: 'ai_image',
          cleanTitle: 'Fırtınalı Dönem',
          matchedExcerpt: 'Bu fırtınalı dönem boyunca ateşli sözler söylendi.',
          imagePrompt: 'ancient stone hall in museum lighting',
          plannedVisualFx: ['lightning', 'embers'],
          plannedSfx: ['ambience/fire.mp3'],
          effectsConfidence: 'high',
        } as Record<string, unknown>,
        {
          availableSfxRelPaths: availableRelPaths,
          userDefaults: {},
        }
      );
      assert.deepEqual(metaphorApplied.plannedVisualFx, []);
      assert.deepEqual(metaphorApplied.plannedSfx, []);
      assert.deepEqual(metaphorApplied.atmosphereFxLayers, []);
      assert.equal(metaphorApplied.atmosphereFxOverride, 'none');
      assert.equal(metaphorApplied.customSfx, null);

      // High confidence WITH concrete physical visual proof MUST keep effects
      const physicalApplied = applyPlannedEffectsToScene(
        {
          mediaType: 'ai_image',
          cleanTitle: 'Fırtınalı Gece',
          matchedExcerpt: 'Şimşekler çaktı ve sağanak yağmur başladı.',
          imagePrompt: 'dramatic dark sky with pouring rain and lightning bolt over temple',
          plannedVisualFx: ['rain', 'lightning'],
          plannedSfx: ['ambience/rain.mp3'],
          effectsConfidence: 'high',
        } as Record<string, unknown>,
        {
          availableSfxRelPaths: availableRelPaths,
          userDefaults: {},
        }
      );
      assert.deepEqual(physicalApplied.atmosphereFxLayers, ['rain', 'lightning']);
      assert.equal((physicalApplied.customSfx as { path?: string } | null)?.path, 'ambience/rain.mp3');

      // Low/medium confidence strips plannedSfx & plannedVisualFx too
      const lowApplied = applyPlannedEffectsToScene(
        {
          mediaType: 'ai_image',
          plannedVisualFx: ['rain'],
          plannedSfx: ['ambience/rain.mp3'],
          effectsConfidence: 'low',
        } as Record<string, unknown>,
        {
          availableSfxRelPaths: availableRelPaths,
          userDefaults: {},
        }
      );
      assert.deepEqual(lowApplied.atmosphereFxLayers, []);
      assert.equal(lowApplied.atmosphereFxOverride, 'none');
      assert.equal(lowApplied.customSfx, null);

      // Verify living_photo.html & server.ts closed auto-injection side channels
      const livingPhotoSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'motion-engine/templates/living_photo.html'),
        'utf-8'
      );
      assert.ok(
        livingPhotoSrc.includes('data.allowAutoDefaultActors === true'),
        'living_photo.html must gate auto default actors behind allowAutoDefaultActors === true'
      );
      const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'belgeselci/server.ts'), 'utf-8');
      assert.ok(
        serverSrc.includes('v5.2.3: ZERO auto-injected god_rays/actors'),
        'server.ts living_photo fallback must not auto-inject god_rays/actors'
      );
      assert.ok(
        serverSrc.includes("atmosphere: 'none'"),
        'server.ts parallax_stage fallback/upgrade must not auto-inject dust_rays'
      );
      assert.equal(
        serverSrc.includes(": 'dust_rays',"),
        false,
        'server.ts must not contain keyword-guessed dust_rays fallback'
      );
      passed++;
    }

    // =========================================================================
    // MODULE 2: Global 50-Step Undo (Ctrl+Z) / Redo (Ctrl+Y) History Manager
    // =========================================================================
    {
      assert.equal(MAX_HISTORY_STEPS, 50);

      const snap0: TimelineHistorySnapshot = {
        scenes: [makeScene({ id: 'sc-1', durationSec: 10 })],
        chapterTitles: [{ id: 'ch-1', startSec: 0, durationSec: 6, title: 'Giriş' }],
        selectiveSubtitles: [],
        youtubeCtaPlacements: [],
      };

      let hist = createTimelineHistoryState(snap0);
      assert.equal(canUndo(hist), false);
      assert.equal(canRedo(hist), false);

      // Pushing identical consecutive snapshot MUST be a no-op
      const histSame = pushHistorySnapshot(hist, snap0);
      assert.equal(histSame.past.length, 0);

      // Push an edit across scenes + youtubeCtaPlacements
      const cta1 = createDefaultYoutubeCtaPlacement(1200, 'comment_question');
      const snap1: TimelineHistorySnapshot = {
        ...snap0,
        scenes: [makeScene({ id: 'sc-1', durationSec: 14, customSfx: { path: CELESTIAL_VOICE_REL_PATH, volumeDb: -22 } })],
        youtubeCtaPlacements: [cta1],
      };
      hist = pushHistorySnapshot(hist, snap1);
      assert.equal(canUndo(hist), true);
      assert.equal(canRedo(hist), false);

      // Immutability check: mutating snap1 externally must not corrupt history
      snap1.scenes[0].durationSec = 999;
      assert.equal(hist.present?.scenes[0].durationSec, 14);

      // Undo -> restores snap0
      const u1 = undoHistory(hist);
      assert.equal(u1.changed, true);
      assert.equal(u1.snapshot?.scenes[0].durationSec, 10);
      assert.equal(u1.snapshot?.youtubeCtaPlacements.length, 0);
      hist = u1.state;
      assert.equal(canUndo(hist), false);
      assert.equal(canRedo(hist), true);

      // Redo -> restores snap1
      const r1 = redoHistory(hist);
      assert.equal(r1.changed, true);
      assert.equal(r1.snapshot?.scenes[0].durationSec, 14);
      assert.equal(r1.snapshot?.youtubeCtaPlacements.length, 1);
      hist = r1.state;

      // Standard editor rule: undo then new edit clears future stack
      hist = undoHistory(hist).state;
      assert.equal(canRedo(hist), true);
      hist = pushHistorySnapshot(hist, {
        ...snap0,
        chapterTitles: [{ id: 'ch-1', startSec: 0, durationSec: 6, title: 'Yeni Bölüm' }],
      });
      assert.equal(canRedo(hist), false);
      assert.equal(hist.future.length, 0);

      // 50-step cap check: push 65 distinct snapshots -> past capped at 50
      let capped = createTimelineHistoryState(snap0);
      for (let i = 1; i <= 65; i++) {
        capped = pushHistorySnapshot(capped, {
          ...snap0,
          scenes: [makeScene({ id: 'sc-1', durationSec: 10 + i })],
        });
      }
      assert.equal(capped.past.length, MAX_HISTORY_STEPS);

      // Critical input-focus guard checks
      assert.equal(shouldIgnoreUndoRedoShortcut({ tagName: 'INPUT' }), true);
      assert.equal(shouldIgnoreUndoRedoShortcut({ tagName: 'TEXTAREA' }), true);
      assert.equal(shouldIgnoreUndoRedoShortcut({ tagName: 'SELECT' }), true);
      assert.equal(shouldIgnoreUndoRedoShortcut({ tagName: 'DIV', isContentEditable: true }), true);
      assert.equal(shouldIgnoreUndoRedoShortcut({ tagName: 'BUTTON', isContentEditable: false }), false);
      assert.equal(shouldIgnoreUndoRedoShortcut({ tagName: 'BODY', isContentEditable: false }), false);
      assert.equal(shouldIgnoreUndoRedoShortcut(null), false);
      passed++;
    }

    // =========================================================================
    // MODULE 3: `celestial_voice` (Gökyüzü / Uhrevi Yankı · -22 dB · Strict Plan)
    // =========================================================================
    {
      // Verify catalog.json & .gitkeep & generator script exist
      assert.ok(
        fs.existsSync(path.join(REPO_ROOT, 'sfx-library/celestial_voice/.gitkeep')),
        'sfx-library/celestial_voice/.gitkeep must exist'
      );
      assert.ok(
        fs.existsSync(path.join(REPO_ROOT, 'sfx-library/generate_celestial_sfx.py')),
        'sfx-library/generate_celestial_sfx.py must exist'
      );
      const catalog = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'sfx-library/catalog.json'), 'utf-8')
      ) as { categories: Array<Record<string, unknown>> };
      const celestialCat = catalog.categories.find((c) => c.id === 'celestial_voice');
      assert.ok(celestialCat, 'celestial_voice must exist in sfx-library/catalog.json');
      assert.equal(celestialCat.defaultDb, -22);
      assert.equal(celestialCat.recommendedFile, 'celestial_voice/celestial_sky_echo.mp3');
      assert.equal(celestialCat.strictPlanOnly, true);

      // Default dB must be -22
      assert.equal(DEFAULT_CELESTIAL_SFX_DB, -22);
      assert.equal(FLAT_SFX_DEFAULT_CELESTIAL_DB, -22);
      assert.equal(getDefaultDbForPlannedSfxPath(CELESTIAL_VOICE_REL_PATH), -22);

      // Must NEVER auto-guess celestial_voice on ordinary sky/cloud scenes
      const cats = makeFakeSfxCategories();
      const availablePaths = cats.flatMap((c) => c.files.map((f) => f.path));
      const ordinarySkyScene = makeScene({
        id: 'sc-sky',
        cleanTitle: 'Bulutlu Gökyüzü ve Ufuk',
        matchedExcerpt: 'Gökyüzünde beyaz bulutlar ve sessiz bir gün doğumu vardı.',
        imagePrompt: 'wide landscape of cloudy blue sky over ancient ruins',
      });
      const autoEvents = matchRealSfxForScenes([ordinarySkyScene], cats, {
        strictPlannedOnly: false,
      });
      assert.equal(
        autoEvents.some((ev) => ev.categoryId === 'celestial_voice'),
        false,
        'Ordinary sky/cloud scenes must NEVER receive automatic celestial_voice'
      );

      // When explicitly planned with high confidence, resolves to -22 dB
      const planned = resolvePlannedSfxAgainstLibrary(
        ['celestial_voice/celestial_sky_echo.mp3'],
        availablePaths,
        {},
        'high'
      );
      assert.equal(planned.length, 1);
      assert.equal(planned[0].path, 'celestial_voice/celestial_sky_echo.mp3');
      assert.equal(planned[0].volumeDb, -22);

      // Flat SFX list uses -22 dB default when scene has celestial_voice without override
      const flat = buildActiveFlatSfxList({
        scene: makeScene({
          customSfx: { path: 'celestial_voice/celestial_sky_echo.mp3' },
        }),
      });
      assert.equal(flat.length, 1);
      assert.equal(flat[0].volumeDb, -22);

      // Stock meta reconciliation strips celestial_voice on plain sky/cloud stock clip
      const rec = reconcilePlannedEffectsWithStockMeta(
        {
          plannedVisualFx: [],
          plannedSfx: ['celestial_voice/celestial_sky_echo.mp3'],
          customSfx: { path: 'celestial_voice/celestial_sky_echo.mp3', volumeDb: -22 },
        },
        'blue sky fluffy white clouds daytime landscape'
      );
      assert.deepEqual(rec.plannedSfx, []);
      assert.equal(rec.customSfx, null);
      passed++;
    }

    // =========================================================================
    // MODULE 4: Diversified 6-Variant & Positionable YouTube CTA System
    // =========================================================================
    {
      assert.ok(YOUTUBE_CTA_VARIANTS.length >= 6);
      assert.deepEqual(
        YOUTUBE_CTA_VARIANTS.slice(0, 6).map((v) => v.id),
        [
          'subscribe_bell',
          'like_support',
          'comment_question',
          'triple_engage',
          'archive_series',
          'minimal_badge',
        ]
      );
      assert.equal(YOUTUBE_CTA_GRID_ANCHORS.length, 9);

      // Clamping checks
      assert.equal(clampCtaDurationSec(1), 3);
      assert.equal(clampCtaDurationSec(40), 15);
      assert.equal(clampCtaCustomPercent(0), 8);
      assert.equal(clampCtaCustomPercent(99), 92);
      assert.equal(clampCtaScale(0.2), 0.75);
      assert.equal(clampCtaScale(2.5), 1.25);

      // Timecode round-trip
      assert.equal(parseCtaTimecodeToSeconds('20:00'), 1200);
      assert.equal(parseCtaTimecodeToSeconds('01:02:05'), 3725);
      assert.equal(formatCtaTimecode(1200), '20:00');

      const placements: YoutubeCtaPlacement[] = normalizeYoutubeCtaPlacements([
        {
          id: 'cta_20m',
          variantId: 'comment_question',
          startSec: 1200,
          durationSec: 7,
          anchor: 'custom',
          customXPercent: 50,
          customYPercent: 88,
          customTitle: 'Sizce bu gizemin ardında ne var?',
          scale: 1.05,
          playClickSfx: true,
        },
        {
          id: 'cta_2m',
          variantId: 'like_support',
          startSec: 120,
          durationSec: 6,
          anchor: 'bottom_left',
          playClickSfx: false,
        },
      ]);
      assert.equal(placements.length, 2);
      assert.equal(placements[0].id, 'cta_2m', 'Normalized placements should be sorted by startSec');
      assert.equal(placements[1].id, 'cta_20m');

      // Active lookup at exact playback time
      assert.equal(getActiveYoutubeCtaPlacementsAtTime(placements, 122).length, 1);
      assert.equal(getActiveYoutubeCtaPlacementsAtTime(placements, 1203)[0].variantId, 'comment_question');
      assert.equal(getActiveYoutubeCtaPlacementsAtTime(placements, 500).length, 0);

      // Safe preview position
      const customPos = resolveYoutubeCtaPreviewPosition(placements[1]);
      assert.equal(customPos.left, '50%');
      assert.equal(customPos.top, '88%');

      // buildTimelineJson serialization + backward compatibility
      const sceneList = [makeScene({ id: 'sc-1', durationSec: 1300, endSec: 1300 })];
      const payloadWithCustom = buildTimelineJson(
        'anlatim.mp3',
        1300,
        0.008,
        sceneList,
        false,
        undefined,
        false,
        [],
        undefined,
        [],
        undefined,
        'off',
        false,
        undefined,
        undefined,
        true,
        'subtle',
        true,
        true,
        undefined,
        undefined,
        undefined,
        0,
        'auto',
        placements
      );
      assert.equal(payloadWithCustom.youtubeCtaEnabled, true);
      assert.equal(payloadWithCustom.youtubeCtaPlacements?.length, 2);

      const payloadLegacy = buildTimelineJson('anlatim.mp3', 1300, 0.008, sceneList);
      assert.equal(payloadLegacy.youtubeCtaEnabled, true);
      assert.equal(payloadLegacy.youtubeCtaPlacements, undefined);

      // Write timeline JSON into tmpDir to prove clean serialization
      const tmpTimeline = path.join(tmpDir, 'timeline.json');
      fs.writeFileSync(tmpTimeline, JSON.stringify(payloadWithCustom, null, 2), 'utf-8');
      const reloaded = JSON.parse(fs.readFileSync(tmpTimeline, 'utf-8')) as {
        youtubeCtaPlacements?: YoutubeCtaPlacement[];
      };
      assert.equal(reloaded.youtubeCtaPlacements?.length, 2);
      passed++;
    }

    // =========================================================================
    // MODULE 5: Offline Guide & Component Integration Verification
    // =========================================================================
    {
      const guidePath = path.join(REPO_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
      const guideHtml = fs.readFileSync(guidePath, 'utf-8');
      assert.ok(guideHtml.includes('v5.2.3'), 'Offline guide must mention v5.2.3');
      assert.ok(guideHtml.includes('v4.8.2'), 'Offline guide must preserve v4.8.2 shield');
      assert.ok(guideHtml.includes('(00:23)'), 'Offline guide must preserve (00:23) shield');
      const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Offline guide must contain >= 9 inline <svg>, found ${svgCount}`);
      assert.equal(
        /https?:\/\/(cdn\.|unpkg\.com|fonts\.googleapis\.com|cdnjs\.)/i.test(guideHtml),
        false,
        'Offline guide must contain 0 external CDN links'
      );

      const topBarSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/TopBar.tsx'),
        'utf-8'
      );
      assert.ok(topBarSrc.includes('topbar-undo-btn') && topBarSrc.includes('topbar-redo-btn'));
      const step2Src = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/Step2Timeline.tsx'),
        'utf-8'
      );
      assert.ok(step2Src.includes('step2-youtube-cta-btn') && step2Src.includes('YoutubeCtaOverlayCard'));
      const step3Src = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/Step3Export.tsx'),
        'utf-8'
      );
      assert.ok(step3Src.includes('step3-youtube-cta-btn'));
      passed++;
    }

    console.log(`[PASS] test_v523_history_celestial_youtube_cta: ${passed}/5 test groups passed (0 live API calls).`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('[FAIL] test_v523_history_celestial_youtube_cta:', err);
  process.exit(1);
});
