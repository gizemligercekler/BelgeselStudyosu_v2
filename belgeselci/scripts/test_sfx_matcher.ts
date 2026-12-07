import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SfxLibraryCategoryMeta, SfxLibraryCategoryStatus } from '../src/types/editor';
import {
  matchRealSfxForScenes,
  summarizeRealSfxEvents,
  type SfxMatchableScene,
} from '../src/utils/sfxMatcher';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const catalogPath = path.resolve(__dirname, '..', '..', 'sfx-library', 'catalog.json');

const rawCatalog = JSON.parse(fs.readFileSync(catalogPath, 'utf-8')) as {
  categories: SfxLibraryCategoryMeta[];
};

assert.equal(rawCatalog.categories.length, 16, 'catalog.json must define exactly 16 standard categories');

function buildMockCategories(
  filesByCategoryId: Record<string, Array<{ name: string; durationSec?: number }>>
): SfxLibraryCategoryStatus[] {
  return rawCatalog.categories.map((cat) => {
    const entries = filesByCategoryId[cat.id] || [];
    const files = entries.map((f) => ({
      name: f.name,
      path: `/mock/sfx-library/${cat.id}/${f.name}`,
      durationSec: f.durationSec ?? 5.0,
      sizeBytes: 64000,
      url: `/api/sfx-library/file/${cat.id}/${f.name}`,
    }));
    return {
      ...cat,
      files,
      ready: files.length > 0,
    };
  });
}

// ---------------------------------------------------------------------------
// Test 1: Empty library -> MUST return 0 events (NEVER synthesize SFX)
// ---------------------------------------------------------------------------
{
  const emptyCats = buildMockCategories({});
  const scenes: SfxMatchableScene[] = [
    {
      orderNumber: 1,
      startSec: 0,
      durationSec: 12,
      narration: 'Akbabalar gökyüzünde süzülürken ateşler yanıyor ve profesör yürüyor.',
      guideEnabled: true,
      customHtml: 'CinemaActors.drawBirdFlock(ctx, t, { soaring: true }); CinemaActors.drawTorchFireAndEmbers(ctx, t, {});',
    },
  ];
  const events = matchRealSfxForScenes(scenes, emptyCats);
  assert.equal(events.length, 0, 'Empty SFX library must never produce synthetic or fake events');
  console.log('[PASS] Test 1: Empty library produces 0 events (zero synthetic fallback)');
}

// ---------------------------------------------------------------------------
// Test 2: guideEnabled: true -> footsteps_stone
// ---------------------------------------------------------------------------
{
  const cats = buildMockCategories({
    footsteps_stone: [{ name: 'stone_steps_01.wav', durationSec: 4.5 }],
    whoosh_reveal: [{ name: 'soft_whoosh.wav', durationSec: 2.0 }],
  });
  const scenes: SfxMatchableScene[] = [
    {
      orderNumber: 1,
      startSec: 10,
      durationSec: 12,
      template: 'annotated_photo',
      guideEnabled: true,
      narration: 'Arkeolog T biçimli dikilitaşın yanına doğru ilerler.',
    },
  ];
  const events = matchRealSfxForScenes(scenes, cats);
  assert.equal(events.length, 1, 'Should match 1 event for guideEnabled scene');
  assert.equal(events[0].categoryId, 'footsteps_stone', 'guideEnabled=true must select footsteps_stone');
  assert.equal(events[0].filePath, '/mock/sfx-library/footsteps_stone/stone_steps_01.wav');
  console.log('[PASS] Test 2: guideEnabled=true -> footsteps_stone');
}

// ---------------------------------------------------------------------------
// Test 3: Akbaba / bird_flock -> vulture_hawk
// ---------------------------------------------------------------------------
{
  const cats = buildMockCategories({
    vulture_hawk: [{ name: 'vulture_soar.mp3', durationSec: 5.0 }],
    fire_crackle: [{ name: 'torch_fire.mp3', durationSec: 6.0 }],
  });
  const scenes: SfxMatchableScene[] = [
    {
      orderNumber: 1,
      startSec: 5,
      durationSec: 14,
      narration: 'Göbeklitepe kabartmalarında gökyüzünde süzülen akbaba figürü dikkat çeker.',
      customHtml: 'CinemaActors.drawBirdFlock(ctx, t, { count: 5, soaring: true });',
    },
  ];
  const events = matchRealSfxForScenes(scenes, cats);
  assert.equal(events.length, 1);
  assert.equal(events[0].categoryId, 'vulture_hawk', 'Vulture narration + bird actor must select vulture_hawk');
  console.log('[PASS] Test 3: Akbaba/kuş + CinemaActors.drawBirdFlock -> vulture_hawk');
}

// ---------------------------------------------------------------------------
// Test 4: Ateş / meşale -> fire_crackle, while empty category is skipped
// ---------------------------------------------------------------------------
{
  const cats = buildMockCategories({
    fire_crackle: [{ name: 'embers_crackle.wav', durationSec: 6.5 }],
    // vulture_hawk intentionally empty!
  });
  const scenes: SfxMatchableScene[] = [
    {
      orderNumber: 1,
      startSec: 0,
      durationSec: 10,
      narration: 'Sadece akbabalar uçuyor ve yırtıcı kuşlar dönüyor.',
      customHtml: 'CinemaActors.drawBirdFlock(ctx, t, { soaring: true });',
    },
    {
      orderNumber: 2,
      startSec: 10,
      durationSec: 12,
      narration: 'Gece karanlığında meşaleler ve kamp ateşi tapınağı aydınlatır.',
      customHtml: 'CinemaActors.drawTorchFireAndEmbers(ctx, t, { intensity: 1.0 });',
    },
    {
      orderNumber: 3,
      startSec: 22,
      durationSec: 10,
      narration: 'Sıradan genel anlatım metni.',
    },
  ];
  const events = matchRealSfxForScenes(scenes, cats);
  assert.equal(events.length, 1, 'Only scene 2 should match fire_crackle; empty vulture_hawk must be skipped');
  assert.equal(events[0].sceneIndex, 1);
  assert.equal(events[0].categoryId, 'fire_crackle');
  console.log('[PASS] Test 4: Ateş/meşale -> fire_crackle & empty category silently skipped');
}

// ---------------------------------------------------------------------------
// Test 5: Short scene (< 3.5s) skipped
// ---------------------------------------------------------------------------
{
  const cats = buildMockCategories({
    fire_crackle: [{ name: 'fire.wav', durationSec: 4.0 }],
  });
  const scenes: SfxMatchableScene[] = [
    {
      orderNumber: 1,
      startSec: 0,
      durationSec: 2.8,
      narration: 'Alevler ve meşaleler yükselir.',
      customHtml: 'CinemaActors.drawTorchFireAndEmbers(ctx, t, {});',
    },
  ];
  const events = matchRealSfxForScenes(scenes, cats);
  assert.equal(events.length, 0, 'Scenes shorter than 3.5s must not receive SFX');
  console.log('[PASS] Test 5: Short scene (< 3.5s) skipped');
}

// ---------------------------------------------------------------------------
// Test 6: No back-to-back repeats, 25s / 2-scene cooldown, <= 45% density cap,
//         and deterministic round-robin file variety
// ---------------------------------------------------------------------------
{
  const cats = buildMockCategories({
    fire_crackle: [
      { name: 'fire_a.wav', durationSec: 5.0 },
      { name: 'fire_b.wav', durationSec: 5.0 },
    ],
    vulture_hawk: [{ name: 'vulture_a.mp3', durationSec: 4.5 }],
    footsteps_stone: [{ name: 'steps_a.wav', durationSec: 4.0 }],
    stone_chisel: [{ name: 'chisel_a.wav', durationSec: 4.5 }],
    wind_desert: [{ name: 'wind_a.mp3', durationSec: 7.0 }],
  });

  // 20 rich scenes (each 10s -> total 200s), all strongly matching categories
  const scenes: SfxMatchableScene[] = Array.from({ length: 20 }, (_, i) => {
    const startSec = i * 10;
    if (i === 0 || i === 1 || i === 2 || i === 5 || i === 10 || i === 15) {
      return {
        orderNumber: i + 1,
        startSec,
        durationSec: 10,
        narration: 'Meşale ateşleri ve közler gece tapınağını aydınlatır.',
        customHtml: 'CinemaActors.drawTorchFireAndEmbers(ctx, t, {});',
      };
    }
    if (i % 4 === 1) {
      return {
        orderNumber: i + 1,
        startSec,
        durationSec: 10,
        narration: 'Gökyüzünde akbabalar ve şahinler süzülüyor.',
        customHtml: 'CinemaActors.drawBirdFlock(ctx, t, { soaring: true });',
      };
    }
    if (i % 4 === 2) {
      return {
        orderNumber: i + 1,
        startSec,
        durationSec: 10,
        guideEnabled: true,
        narration: 'Profesör taş zeminde yürüyerek dikilitaşı inceler.',
      };
    }
    return {
      orderNumber: i + 1,
      startSec,
      durationSec: 10,
      narration: 'Kireçtaşı dikilitaş yontma ve çöl rüzgarı bozkırda yankılanır.',
    };
  });

  const events = matchRealSfxForScenes(scenes, cats);
  const densityRatio = events.length / scenes.length;
  assert.ok(
    densityRatio <= 0.45 + 1e-9,
    `Density ${densityRatio.toFixed(2)} exceeded 45% cap (${events.length}/${scenes.length})`
  );
  assert.ok(events.length >= 4, `Expected meaningful matches, got ${events.length}`);

  // Verify max 1 event per scene
  const seenScenes = new Set<number>();
  for (const ev of events) {
    assert.ok(!seenScenes.has(ev.sceneIndex), `Duplicate SFX on scene ${ev.sceneIndex}`);
    seenScenes.add(ev.sceneIndex);
  }

  // Verify no back-to-back repeat & cooldown >= 2 scenes and >= 25s for same category
  const lastByCat = new Map<string, { sceneIndex: number; startSec: number }>();
  for (const ev of events) {
    const prev = lastByCat.get(ev.categoryId);
    if (prev) {
      const sceneGap = ev.sceneIndex - prev.sceneIndex;
      const timeGap = ev.startSec - prev.startSec;
      assert.ok(
        sceneGap >= 2,
        `Category ${ev.categoryId} repeated too close in scenes (${prev.sceneIndex} -> ${ev.sceneIndex})`
      );
      assert.ok(
        timeGap >= 25.0 - 1e-6,
        `Category ${ev.categoryId} repeated within 25s cooldown (${timeGap.toFixed(2)}s)`
      );
    }
    lastByCat.set(ev.categoryId, { sceneIndex: ev.sceneIndex, startSec: ev.startSec });
  }

  // Verify deterministic round-robin file diversity on fire_crackle (has 2 files)
  const fireEvents = events.filter((e) => e.categoryId === 'fire_crackle');
  assert.ok(fireEvents.length >= 2, `Expected >=2 fire_crackle events across 200s, got ${fireEvents.length}`);
  assert.equal(fireEvents[0].fileName, 'fire_a.wav');
  assert.equal(fireEvents[1].fileName, 'fire_b.wav');

  // Verify summary helper
  const summary = summarizeRealSfxEvents(events, cats);
  assert.equal(summary.totalCount, events.length);
  assert.ok(summary.summaryTextTr.includes(`${events.length} sahneye gerçek SFX yerleşti:`));

  console.log(
    `[PASS] Test 6: Density ${events.length}/${scenes.length} (${Math.round(densityRatio * 100)}%), cooldown & round-robin verified -> ${summary.summaryTextTr}`
  );
}

console.log('\nALL SFX MATCHER UNIT TESTS PASSED!');
