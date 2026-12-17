/**
 * Belgesel Stüdyosu v5.1.4 — İzole & 0-LLM Doğrulama Test Paketi
 * ("Hamur Gibi" Çoklu Görsel Efekt [Multi-VFX Katmanları] & Tek-Liste SceneVisualFxPopover)
 *
 * Kurallar: yalnızca os.tmpdir() altında çalışır (finally'de silinir), 0 canlı LLM/API çağrısı,
 * projects/, media-library/ ve sfx-library/user_sfx_defaults.json dosyalarına dokunmaz.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_SCENE_VISUAL_FX,
  type SfxLibraryCategoryStatus,
  type TimelineScene,
} from '../src/types/editor.ts';
import {
  MAX_ACTIVE_FLAT_VFX,
  appendProfileToFlatVfxList,
  buildActiveFlatVfxList,
  buildResetAutoVfxPatch,
  removeProfileFromFlatVfxList,
  serializeFlatVfxListToScenePatch,
} from '../src/utils/vfxFlatList.ts';
import {
  resolvePreviewAtmosphereProfile,
  resolvePreviewAtmosphereProfiles,
} from '../src/components/CinemaVfxPreviewOverlay.tsx';
import { buildTimelineJson } from '../src/utils/exportBundle.ts';
import { matchRealSfxForScenes, type SfxMatchableScene } from '../src/utils/sfxMatcher.ts';
import {
  computeSceneAnimationFingerprint,
  writeSceneAnimationFingerprintSidecar,
} from '../server/animationFingerprint.ts';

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
    filename: 'media/05_rainy_hill.png',
    cleanTitle: 'Yağmurlu Antik Tepe',
    startSec: 20,
    endSec: 30,
    durationSec: 10,
    renderDurationSec: 11,
    zoomDirection: 'yakinlas',
    startScale: 1,
    endScale: 1.07,
    matchedExcerpt: 'Bardaktan boşanırcasına yağmur yağıyordu.',
    mediaType: 'ai_image',
    imagePrompt: 'Heavy rainfall over ancient stone temple courtyard at dusk',
    ...overrides,
  };
}

function makeWeatherSfxCategories(): SfxLibraryCategoryStatus[] {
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

async function main(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v514-'));
  let passed = 0;

  const check = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  };

  try {
    console.log('=== Belgesel Stüdyosu v5.1.4 Multi-VFX & Tek-Liste SceneVisualFxPopover Testleri ===');

    // Verify isolated tmpRoot write/read (cleaned in finally)
    const probeFile = path.join(tmpRoot, 'v514_probe.json');
    fs.writeFileSync(probeFile, JSON.stringify({ version: 'v5.1.4', multiVfx: true }), 'utf8');
    assert.equal(JSON.parse(fs.readFileSync(probeFile, 'utf8')).version, 'v5.1.4');

    // 1. [rain (Oto)] + lightning -> [rain, lightning]; rain çıkar -> [lightning]; tümü çıkar -> none; reset -> auto
    await check(
      'buildActiveFlatVfxList & serializeFlatVfxListToScenePatch ([rain (Oto)] + lightning -> [rain, lightning] -> [lightning] -> [] -> auto)',
      () => {
        assert.equal(MAX_SCENE_VISUAL_FX, 3);
        assert.equal(MAX_ACTIVE_FLAT_VFX, 3);

        const autoRainScene = makeScene();
        const flatInitial = buildActiveFlatVfxList(autoRainScene, { allowAutoGuess: true });
        assert.equal(flatInitial.length, 1);
        assert.equal(flatInitial[0].profile, 'rain');
        assert.equal(flatInitial[0].isAuto, true);

        // + Ekle: lightning -> rain silinmez, [rain, lightning] aktif!
        const withLightning = appendProfileToFlatVfxList(flatInitial, 'lightning');
        assert.deepEqual(
          withLightning.map((x) => x.profile),
          ['rain', 'lightning']
        );
        const patchBoth = serializeFlatVfxListToScenePatch(withLightning);
        assert.deepEqual(patchBoth.atmosphereFxLayers, ['rain', 'lightning']);
        assert.equal(patchBoth.atmosphereFxOverride, 'rain');

        const sceneBoth: TimelineScene = { ...autoRainScene, ...patchBoth };
        const flatBoth = buildActiveFlatVfxList(sceneBoth);
        assert.deepEqual(
          flatBoth.map((x) => x.profile),
          ['rain', 'lightning']
        );

        // × Çıkar: rain -> [lightning] kalır!
        const onlyLightning = removeProfileFromFlatVfxList(flatBoth, 'rain');
        const patchOne = serializeFlatVfxListToScenePatch(onlyLightning);
        assert.deepEqual(patchOne.atmosphereFxLayers, ['lightning']);
        assert.equal(patchOne.atmosphereFxOverride, 'lightning');

        const sceneOne: TimelineScene = { ...sceneBoth, ...patchOne };
        const flatOne = buildActiveFlatVfxList(sceneOne);
        assert.deepEqual(
          flatOne.map((x) => x.profile),
          ['lightning']
        );

        // × Çıkar (tümü): [] -> atmosphereFxOverride='none', atmosphereFxLayers=[], oto efekt geri gelmez!
        const patchEmpty = serializeFlatVfxListToScenePatch([]);
        assert.deepEqual(patchEmpty.atmosphereFxLayers, []);
        assert.equal(patchEmpty.atmosphereFxOverride, 'none');

        const sceneEmpty: TimelineScene = { ...sceneOne, ...patchEmpty };
        const flatEmpty = buildActiveFlatVfxList(sceneEmpty);
        assert.equal(flatEmpty.length, 0, 'Çıkarılan otomatik efekt gizlice geri gelmemeli');

        // ↺ Otomatiğe Sıfırla -> auto rain geri döner
        const resetPatch = buildResetAutoVfxPatch();
        assert.deepEqual(resetPatch, {
          atmosphereFxLayers: undefined,
          atmosphereFxOverride: 'auto',
        });
        const sceneRestored: TimelineScene = { ...sceneEmpty, ...resetPatch };
        const flatRestored = buildActiveFlatVfxList(sceneRestored, { allowAutoGuess: true });
        assert.equal(flatRestored.length, 1);
        assert.equal(flatRestored[0].profile, 'rain');
        assert.equal(flatRestored[0].isAuto, true);

        // Tekilleştirme + maks. 3 sınırı
        const patchCapped = serializeFlatVfxListToScenePatch([
          'rain',
          'rain',
          'lightning',
          'smoke',
          'embers',
        ]);
        assert.deepEqual(patchCapped.atmosphereFxLayers, ['rain', 'lightning', 'smoke']);
        assert.equal(patchCapped.atmosphereFxOverride, 'rain');
      }
    );

    // 2. resolvePreviewAtmosphereProfiles & geriye uyumlu resolvePreviewAtmosphereProfile
    await check(
      'resolvePreviewAtmosphereProfiles (çoklu ["rain", "lightning"] + tekil geriye uyumluluk)',
      () => {
        const multiScene = makeScene({
          atmosphereFxLayers: ['rain', 'lightning'],
          atmosphereFxOverride: 'rain',
        });
        assert.deepEqual(resolvePreviewAtmosphereProfiles(multiScene, 'subtle'), [
          'rain',
          'lightning',
        ]);
        assert.equal(resolvePreviewAtmosphereProfile(multiScene, 'subtle'), 'rain');
        assert.deepEqual(resolvePreviewAtmosphereProfiles(multiScene, 'off'), []);
        assert.equal(resolvePreviewAtmosphereProfile(multiScene, 'off'), null);

        // Eski tekil override formatı (atmosphereFxLayers yok) -> geriye tam uyumlu
        const legacyScene = makeScene({
          atmosphereFxLayers: undefined,
          atmosphereFxOverride: 'embers',
        });
        assert.deepEqual(resolvePreviewAtmosphereProfiles(legacyScene, 'vivid'), ['embers']);
        assert.equal(resolvePreviewAtmosphereProfile(legacyScene, 'vivid'), 'embers');

        // Açıkça kapalı ('none' + boş layers) -> []
        const noneScene = makeScene({
          atmosphereFxLayers: [],
          atmosphereFxOverride: 'none',
        });
        assert.deepEqual(resolvePreviewAtmosphereProfiles(noneScene, 'subtle'), []);
        assert.equal(resolvePreviewAtmosphereProfile(noneScene, 'subtle'), null);
      }
    );

    // 3. buildTimelineJson -> atmosphereFxLayers geçerli, tekilleştirilmiş, maks. 3 olarak serileştirilir (boşsa eklenmez)
    await check('buildTimelineJson atmosphereFxLayers serileştirmesi (tekilleştirilmiş, maks. 3, boşsa eklenmez)', () => {
      const scMulti = makeScene({
        id: 'sc_multi',
        orderNumber: 1,
        atmosphereFxLayers: ['rain', 'lightning', 'rain', 'smoke', 'embers'] as unknown as TimelineScene['atmosphereFxLayers'],
        atmosphereFxOverride: 'rain',
      });
      const scEmpty = makeScene({
        id: 'sc_empty',
        orderNumber: 2,
        atmosphereFxLayers: [],
        atmosphereFxOverride: 'none',
      });
      const payload = buildTimelineJson('input.mp3', 20, 0.0065, [scMulti, scEmpty]);
      assert.deepEqual(payload.scenes[0].atmosphereFxLayers, ['rain', 'lightning', 'smoke']);
      assert.equal(payload.scenes[0].atmosphereFxOverride, 'rain');
      assert.equal(
        Object.prototype.hasOwnProperty.call(payload.scenes[1], 'atmosphereFxLayers'),
        false,
        'Boş atmosphereFxLayers timeline.json içine eklenmemeli'
      );
      assert.equal(payload.scenes[1].atmosphereFxOverride, 'none');
    });

    // 4. sfxMatcher.ts & animationFingerprint.ts multi-VFX entegrasyonu
    await check('sfxMatcher.ts & animationFingerprint.ts atmosphereFxLayers desteği', async () => {
      const cats = makeWeatherSfxCategories();
      const calmSceneWithMultiLayers: SfxMatchableScene = {
        id: 'sc_calm_multi',
        orderNumber: 3,
        startSec: 0,
        durationSec: 10,
        mediaType: 'ai_image',
        cleanTitle: 'Antik Avlu',
        imagePrompt: 'Quiet stone courtyard at dusk',
        atmosphereFxLayers: ['rain', 'lightning'],
      };
      const matched = matchRealSfxForScenes([calmSceneWithMultiLayers], cats, {
        allowAutoGuess: true,
      });
      assert.equal(matched.length, 1);
      assert.ok(
        matched[0].categoryId === 'thunder_lightning' || matched[0].categoryId === 'rain_storm',
        'atmosphereFxLayers içindeki profiller geçerli görsel kanıt sayılmalı'
      );

      // Suppressed (override='none' + empty layers) -> 0 physical weather SFX
      const suppressed: SfxMatchableScene = {
        ...calmSceneWithMultiLayers,
        imagePrompt: 'Heavy rain and lightning bolt over stone temple',
        atmosphereFxOverride: 'none',
        atmosphereFxLayers: [],
      };
      const matchedNone = matchRealSfxForScenes([suppressed], cats, {
        allowAutoGuess: true,
      });
      assert.equal(matchedNone.length, 0, 'none + boş katmanlar 0 görsel efekt kanıtı üretmeli');

      // animationFingerprint includes atmosphereFxLayers
      const projDir = path.join(tmpRoot, 'proj_v514');
      const motionOutDir = path.join(projDir, 'media', 'motion');
      const engineDir = path.join(tmpRoot, 'motion-engine');
      fs.mkdirSync(motionOutDir, { recursive: true });
      fs.mkdirSync(path.join(engineDir, 'cinema_v5'), { recursive: true });
      fs.mkdirSync(path.join(engineDir, 'templates'), { recursive: true });
      fs.writeFileSync(path.join(engineDir, 'cinema_v5', 'cinema_v5_runtime.js'), '/* r */', 'utf8');
      fs.writeFileSync(path.join(engineDir, 'cinema_v5', 'cinema_v5_kit.css'), '/* k */', 'utf8');
      fs.writeFileSync(path.join(engineDir, 'templates', 'cinema_actors.js'), '/* a */', 'utf8');
      fs.writeFileSync(path.join(engineDir, 'templates', 'parallax_stage.html'), '<html></html>', 'utf8');
      fs.writeFileSync(path.join(motionOutDir, 'scene_5.mp4'), Buffer.alloc(16 * 1024, 0x11));

      const baseMotionScene: Record<string, unknown> = {
        id: 'scene_5',
        orderNumber: 5,
        cleanTitle: 'Fırtına',
        mediaType: 'motion_graphic',
        durationSec: 8,
        renderDurationSec: 9,
        atmosphereFxLayers: ['rain'],
        motionSpec: {
          template: 'parallax_stage',
          renderedPath: 'media/motion/scene_5.mp4',
          data: { title: 'Fırtına' },
        },
      };
      await writeSceneAnimationFingerprintSidecar({
        projectDir: projDir,
        motionEngineDir: engineDir,
        scene: baseMotionScene,
        sceneIndex: 0,
        projectVisualContext: { motionThemeId: 'gold_obsidian', atmosphereFxMode: 'subtle' },
        renderedPath: 'media/motion/scene_5.mp4',
      });
      const fpAfterAdd = await computeSceneAnimationFingerprint({
        projectDir: projDir,
        motionEngineDir: engineDir,
        scene: { ...baseMotionScene, atmosphereFxLayers: ['rain', 'lightning'] },
        sceneIndex: 0,
        projectVisualContext: { motionThemeId: 'gold_obsidian', atmosphereFxMode: 'subtle' },
      });
      assert.equal(
        fpAfterAdd.needsRefresh,
        true,
        'atmosphereFxLayers değişince parmak izi yenilenmeli'
      );
    });

    // 5. SceneVisualFxPopover.tsx kaynak denetimi
    await check(
      'SceneVisualFxPopover.tsx Apple tek-liste öğeleri (Aktif Görsel Efektler, + Ekle, × Çıkar, Tümünü Kaldır, Otomatiğe Sıfırla)',
      () => {
        const popoverSrc = readRel(BELGESELCI_ROOT, 'src/components/SceneVisualFxPopover.tsx');
        assert.ok(popoverSrc.includes('Aktif Görsel Efektler'), '"Aktif Görsel Efektler" bulunmalı');
        assert.ok(
          popoverSrc.includes('🚫 Bu sahnede aktif görsel efekt yok'),
          'Boş durum satırı bulunmalı'
        );
        assert.ok(
          popoverSrc.includes('Görsel Efekt Kütüphanesi'),
          '"Görsel Efekt Kütüphanesi" başlığı bulunmalı'
        );
        assert.ok(popoverSrc.includes('+ Ekle'), '"+ Ekle" butonu bulunmalı');
        assert.ok(popoverSrc.includes('× Çıkar'), '"× Çıkar" butonu bulunmalı');
        assert.ok(popoverSrc.includes('Tümünü Kaldır'), '"Tümünü Kaldır" bulunmalı');
        assert.ok(popoverSrc.includes('Otomatiğe Sıfırla'), '"Otomatiğe Sıfırla" bulunmalı');
      }
    );

    // 6. Kullanım kılavuzu & anayasa kalkanları
    await check(
      'Kullanım kılavuzu & anayasa kalkanları (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v5.1.4)',
      () => {
        const guideHtml = readRel(REPO_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
        assert.equal(/https?:\/\//i.test(guideHtml), false, 'Kılavuzda 0 harici HTTP/CDN linki olmalı');
        const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
        assert.ok(svgCount >= 9, `En az 9 inline <svg> olmalı (bulunan: ${svgCount})`);
        assert.ok(guideHtml.includes('v4.8.2'), 'v4.8.2 korunmalı');
        assert.ok(guideHtml.includes('(00:23)'), '(00:23) korunmalı');
        assert.ok(guideHtml.includes('v5.1.4'), 'v5.1.4 belgelenmiş olmalı');

        const serverSrc = readRel(BELGESELCI_ROOT, 'server.ts');
        assert.ok(
          serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
          "BRAND_INTRO_CACHE_VERSION = 'v4.8.2' korunmalı"
        );
        assert.ok(serverSrc.includes('allowFlashFallback: false'), 'allowFlashFallback: false korunmalı');
      }
    );

    console.log(`\nTÜM v5.1.4 TESTLERİ GEÇTİ (${passed}/6) ✔`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('v5.1.4 TEST HATASI:', err);
  process.exit(1);
});
