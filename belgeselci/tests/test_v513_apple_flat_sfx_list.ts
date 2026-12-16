/**
 * Belgesel Stüdyosu v5.1.3 — İzole & 0-LLM Doğrulama Test Paketi
 * ("Hamur Gibi" Saf Apple Tek-Liste SFX Penceresi · sfxFlatList.ts & SceneSfxPopover.tsx)
 *
 * Kurallar: yalnızca os.tmpdir() altında çalışır (finally'de silinir), 0 canlı LLM/API çağrısı,
 * projects/, media-library/ ve sfx-library/user_sfx_defaults.json dosyalarına dokunmaz.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type {
  AutoSfxPlanPreviewItem,
  RealSfxEvent,
  TimelineScene,
} from '../src/types/editor.ts';
import {
  MAX_ACTIVE_FLAT_SFX,
  appendLibraryItemToFlatSfxList,
  buildActiveFlatSfxList,
  buildResetAutoSfxPatch,
  resolveSceneEffectiveLiveSfxList,
  serializeFlatSfxListToScenePatch,
} from '../src/utils/livePlayerMath.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function readRel(base: string, rel: string): string {
  return fs.readFileSync(path.join(base, rel), 'utf8');
}

function makeScene(overrides: Partial<TimelineScene> = {}): TimelineScene {
  return {
    id: 'scene_5',
    orderNumber: 5,
    filename: 'media/05_storm.png',
    cleanTitle: 'Fırtınalı Tepe',
    startSec: 20,
    endSec: 30,
    durationSec: 10,
    renderDurationSec: 11,
    zoomDirection: 'yakinlas',
    startScale: 1,
    endScale: 1.07,
    matchedExcerpt: 'Fırtına şiddetlenirken gökyüzü yarıldı.',
    ...overrides,
  };
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v513-'));
let passed = 0;

function check(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

try {
  console.log('=== Belgesel Stüdyosu v5.1.3 Saf Apple Tek-Liste SFX Testleri ===');

  // Verify isolated tmpRoot write/read (cleaned in finally)
  const probeFile = path.join(tmpRoot, 'v513_probe.json');
  fs.writeFileSync(probeFile, JSON.stringify({ version: 'v5.1.3', flatSfx: true }), 'utf8');
  assert.equal(JSON.parse(fs.readFileSync(probeFile, 'utf8')).version, 'v5.1.3');

  const rainAutoMatch: AutoSfxPlanPreviewItem = {
    sceneIndex: 4,
    sceneId: 'scene_5',
    orderNumber: 5,
    kind: 'micro_sfx',
    concept: 'rain',
    labelTr: 'Yağmur / Sağanak',
    relPath: 'ambience/rain.mp3',
    fileName: 'rain.mp3',
    defaultVolumeDb: -16,
  };

  // 1. [thunder, rain] -> thunder çıkarılınca -> [rain] kalır (customSfx=rain, extraSfx=[])
  check('[thunder, rain] içinden thunder çıkarılınca -> [rain] kalır (customSfx=rain, extraSfx=[])', () => {
    const initialScene = makeScene({
      customSfx: {
        path: 'thunder_lightning/thunder_crack_rumble.mp3',
        label: 'thunder_crack_rumble.mp3',
        volumeDb: -25,
      },
      extraSfx: [
        {
          path: 'ambience/rain.mp3',
          label: 'rain.mp3',
          volumeDb: -16,
        },
      ],
      sfxLocked: true,
      sfxVolumeDb: -25,
    });

    const flatBefore = buildActiveFlatSfxList({
      scene: initialScene,
      autoMatch: rainAutoMatch,
      userDefaults: { 'thunder_lightning/thunder_crack_rumble.mp3': -25 },
    });
    assert.equal(flatBefore.length, 2);
    assert.equal(flatBefore[0].path, 'thunder_lightning/thunder_crack_rumble.mp3');
    assert.equal(flatBefore[1].path, 'ambience/rain.mp3');

    // Remove 1st sound (thunder)
    const nextList = flatBefore.filter((x) => x.path !== 'thunder_lightning/thunder_crack_rumble.mp3');
    const patch = serializeFlatSfxListToScenePatch(nextList);

    assert.equal(patch.customSfx?.path, 'ambience/rain.mp3');
    assert.equal(patch.customSfx?.volumeDb, -16);
    assert.deepEqual(patch.extraSfx, []);
    assert.equal(patch.muteAutoSfx, undefined);
    assert.equal(patch.sfxLocked, true);
    assert.equal(patch.sfxVolumeDb, -16);

    // Apply patch & verify both flat list and live studio audio see only [rain]
    const afterScene: TimelineScene = { ...initialScene, ...patch };
    const flatAfter = buildActiveFlatSfxList({ scene: afterScene, autoMatch: rainAutoMatch });
    assert.equal(flatAfter.length, 1);
    assert.equal(flatAfter[0].path, 'ambience/rain.mp3');

    const liveTracks = resolveSceneEffectiveLiveSfxList({
      scene: afterScene,
      sceneIndex: 4,
      matchedRealSfxByIndex: new Map<number, RealSfxEvent>(),
      autoSfxMatch: rainAutoMatch,
    });
    assert.equal(liveTracks.length, 1);
    assert.equal(liveTracks[0].filePath, 'ambience/rain.mp3');
  });

  // 2. [rain (Oto)] çıkarılınca -> [] (muteAutoSfx=true, sfxLocked=true; geri gelmez!)
  check('[rain (Oto)] çıkarılınca -> [] (muteAutoSfx=true, sfxLocked=true, oto ses geri gelmez)', () => {
    const autoScene = makeScene();
    const flatBefore = buildActiveFlatSfxList({
      scene: autoScene,
      autoMatch: rainAutoMatch,
    });
    assert.equal(flatBefore.length, 1);
    assert.equal(flatBefore[0].path, 'ambience/rain.mp3');
    assert.equal(flatBefore[0].isAuto, true);

    const patch = serializeFlatSfxListToScenePatch([]);
    assert.equal(patch.customSfx, null);
    assert.deepEqual(patch.extraSfx, []);
    assert.equal(patch.muteAutoSfx, true);
    assert.equal(patch.sfxLocked, true);
    assert.equal(patch.sfxVolumeDb, null);

    const afterScene: TimelineScene = { ...autoScene, ...patch };
    const flatAfter = buildActiveFlatSfxList({
      scene: afterScene,
      autoMatch: rainAutoMatch,
    });
    assert.equal(flatAfter.length, 0, 'Otomatik ses çıkarıldıktan sonra gizlice geri gelmemeli');

    const liveTracks = resolveSceneEffectiveLiveSfxList({
      scene: afterScene,
      sceneIndex: 4,
      matchedRealSfxByIndex: new Map<number, RealSfxEvent>(),
      autoSfxMatch: rainAutoMatch,
    });
    assert.equal(liveTracks.length, 0, 'Canlı oynatıcı da tamamen sessiz olmalı');
  });

  // 3. [rain (Oto)] üstüne thunder eklenince -> [rain, thunder] (user_sfx_defaults -25 dB korunur, rain silinmez)
  check('[rain (Oto)] üstüne thunder eklenince -> [rain, thunder] (-25 dB varsayılanı korunur, rain silinmez)', () => {
    const autoScene = makeScene();
    const userDefaults = { 'thunder_lightning/thunder_crack_rumble.mp3': -25 };

    const flatBefore = buildActiveFlatSfxList({
      scene: autoScene,
      autoMatch: rainAutoMatch,
      userDefaults,
    });
    assert.equal(flatBefore.length, 1);
    assert.equal(flatBefore[0].path, 'ambience/rain.mp3');
    assert.equal(flatBefore[0].volumeDb, -16);

    const nextList = appendLibraryItemToFlatSfxList(
      flatBefore,
      {
        relPath: 'thunder_lightning/thunder_crack_rumble.mp3',
        name: 'thunder_crack_rumble.mp3',
      },
      userDefaults
    );
    assert.equal(nextList.length, 2);
    assert.equal(nextList[0].path, 'ambience/rain.mp3');
    assert.equal(nextList[1].path, 'thunder_lightning/thunder_crack_rumble.mp3');
    assert.equal(nextList[1].volumeDb, -25);

    const patch = serializeFlatSfxListToScenePatch(nextList);
    assert.equal(patch.customSfx?.path, 'ambience/rain.mp3');
    assert.equal(patch.customSfx?.volumeDb, -16);
    assert.equal(patch.extraSfx.length, 1);
    assert.equal(patch.extraSfx[0].path, 'thunder_lightning/thunder_crack_rumble.mp3');
    assert.equal(patch.extraSfx[0].volumeDb, -25);
    assert.equal(patch.muteAutoSfx, undefined);
    assert.equal(patch.sfxLocked, true);
    assert.equal(patch.sfxVolumeDb, -16);

    const afterScene: TimelineScene = { ...autoScene, ...patch };
    const liveTracks = resolveSceneEffectiveLiveSfxList({
      scene: afterScene,
      sceneIndex: 4,
      matchedRealSfxByIndex: new Map<number, RealSfxEvent>(),
      userDefaults,
      autoSfxMatch: rainAutoMatch,
    });
    assert.equal(liveTracks.length, 2);
    assert.equal(liveTracks[0].filePath, 'ambience/rain.mp3');
    assert.equal(liveTracks[1].filePath, 'thunder_lightning/thunder_crack_rumble.mp3');
    assert.equal(liveTracks[1].volumeDb, -25);
  });

  // 4. Tekilleştirme + maks. 4 ses sınırı + dB -40..0 sınırı + buildResetAutoSfxPatch()
  check('Tekilleştirme, maks. 4 ses, -40..0 dB kırpma ve buildResetAutoSfxPatch() temiz sıfırlama', () => {
    assert.equal(MAX_ACTIVE_FLAT_SFX, 4);
    const patch = serializeFlatSfxListToScenePatch([
      { path: 'ambience/rain.mp3', label: 'rain.mp3', volumeDb: -60 },
      { path: 'AMBIENCE\\rain.mp3', label: 'dup', volumeDb: -10 }, // duplicate -> skipped
      { path: 'events/thunder.mp3', label: 'thunder.mp3', volumeDb: 12 },
      { path: 'ambience/wind.mp3', label: 'wind.mp3', volumeDb: -22 },
      { path: 'ambience/fire.mp3', label: 'fire.mp3', volumeDb: -18 },
      { path: 'ambience/sea.mp3', label: 'sea.mp3', volumeDb: -14 }, // 5th -> capped at 4
    ]);
    assert.equal(patch.customSfx?.path, 'ambience/rain.mp3');
    assert.equal(patch.customSfx?.volumeDb, -40);
    assert.equal(patch.sfxVolumeDb, -40);
    assert.equal(patch.extraSfx.length, 3);
    assert.equal(patch.extraSfx[0].volumeDb, 0);
    assert.equal(patch.extraSfx[2].path, 'ambience/fire.mp3');

    const resetPatch = buildResetAutoSfxPatch();
    assert.deepEqual(resetPatch, {
      customSfx: null,
      extraSfx: [],
      muteAutoSfx: undefined,
      sfxLocked: false,
      sfxVolumeDb: null,
    });

    // After reset, automatic rain reappears cleanly
    const restoredScene: TimelineScene = { ...makeScene(patch), ...resetPatch };
    const flatRestored = buildActiveFlatSfxList({
      scene: restoredScene,
      autoMatch: rainAutoMatch,
    });
    assert.equal(flatRestored.length, 1);
    assert.equal(flatRestored[0].path, 'ambience/rain.mp3');
    assert.equal(flatRestored[0].isAuto, true);
  });

  // 5. SceneSfxPopover.tsx saf Apple sadeleştirme kaynak denetimi
  check('SceneSfxPopover.tsx eski jargon/karmaşa yok; tek Aktif Sesler, + Ekle / × Çıkar ve tek Otomatiğe Sıfırla var', () => {
    const popoverSrc = readRel(BELGESELCI_ROOT, 'src/components/SceneSfxPopover.tsx');

    // Removed clutter MUST NOT exist anywhere
    for (const forbidden of [
      'ANA SES (KATMAN 1)',
      'Ana Ses (Katman 1)',
      'EK SES KATMANLARI',
      'Ek Ses Katmanları',
      'Kilidi Aç',
      'Manuel kilitli',
      'Otomatiğe Dön',
      'Üstüne Ekle',
    ]) {
      assert.equal(
        popoverSrc.includes(forbidden),
        false,
        `Eski karmaşa "${forbidden}" SceneSfxPopover.tsx içinde bulunmamalı`
      );
    }

    // Required clean Apple elements MUST exist
    assert.ok(popoverSrc.includes('Aktif Sesler'), 'Tek düz "Aktif Sesler" başlığı bulunmalı');
    assert.ok(popoverSrc.includes('🔇 Bu sahnede aktif ses yok'), 'Boş durum satırı bulunmalı');
    assert.ok(popoverSrc.includes('Ses Kütüphanesi'), '"Ses Kütüphanesi" başlığı bulunmalı');
    assert.ok(popoverSrc.includes('+ Ekle'), 'Kütüphanede tek "+ Ekle" butonu bulunmalı');
    assert.ok(popoverSrc.includes('× Çıkar'), 'Tek tık "× Çıkar" butonu bulunmalı');
    assert.ok(popoverSrc.includes('💾 Varsayılan / Toplu'), 'Kompakt gizlenebilir "💾 Varsayılan / Toplu" düğmesi bulunmalı');
    assert.ok(popoverSrc.includes('🔇 Tümünü Kaldır'), 'Alt satırda "🔇 Tümünü Kaldır" bulunmalı');

    // Exactly ONE "Otomatiğe Sıfırla" button text
    const resetMatches = popoverSrc.match(/Otomatiğe Sıfırla/g) || [];
    assert.equal(
      resetMatches.length,
      1,
      `"Otomatiğe Sıfırla" yalnızca 1 kez bulunmalı (bulunan: ${resetMatches.length})`
    );
  });

  // 6. Kullanım kılavuzu ve anayasa kalkanları (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v5.1.3)
  check('Kullanım kılavuzu & anayasa kalkanları (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v5.1.3)', () => {
    const guideHtml = readRel(REPO_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
    assert.equal(/https?:\/\//i.test(guideHtml), false, 'Kılavuzda 0 harici HTTP/CDN linki olmalı');
    const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
    assert.ok(svgCount >= 9, `En az 9 inline <svg> olmalı (bulunan: ${svgCount})`);
    assert.ok(guideHtml.includes('v4.8.2'), 'v4.8.2 korunmalı');
    assert.ok(guideHtml.includes('(00:23)'), '(00:23) korunmalı');
    assert.ok(guideHtml.includes('v5.1.3'), 'v5.1.3 belgelenmiş olmalı');

    const serverSrc = readRel(BELGESELCI_ROOT, 'server.ts');
    assert.ok(
      serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
      "BRAND_INTRO_CACHE_VERSION = 'v4.8.2' korunmalı"
    );
    assert.ok(serverSrc.includes('allowFlashFallback: false'), 'allowFlashFallback: false korunmalı');
  });

  console.log(`\nTÜM v5.1.3 TESTLERİ GEÇTİ (${passed}/6) ✔`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
