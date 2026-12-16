/**
 * Belgesel Stüdyosu v5.0.4 — İzole 0-LLM TypeScript Test Paketi:
 * 1. `sfxMatcher.ts` & `sfxPlanner.ts`: `vulture_hawk` sıkı görsel yırtıcı kalkanı + `ambience/` MP3 fallback.
 * 2. `sceneSfxLibrary.ts` (`computeAutoSfxPlanPreview` + `confirmRaptorConceptInVisualTs`):
 *    `os.tmpdir()` altında Sahne #65 ("Karmel Dağı'nda İki Taş Sunak") `vulture.mp3` reddi + `ambience/fire.mp3` fallback.
 * 3. `Step2Timeline.tsx`, `types/editor.ts`, `sceneMediaReplace.ts`, `App.tsx`:
 *    - `ai_video` sahne kartında `🔍 Adayları Gör / Değiştir` taktil butonu ve `StockMediaPickerDrawer` (`mediaKind="video"`).
 *    - Stüdyo 16:9 önizlemesinde `ai_video` varsayılan `muted` (final render 1:1).
 *    - Sahne süre `<input>` kutusu genişletilmiş (`tabular-nums`, `min-w-[4.75rem]` / `w-20`) — `7,4 sn` / `10,8 sn` / `15,5 sn` kesilmez.
 * 4. Kılavuz (`BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`) & Anayasa (`allowFlashFallback: false`, `BRAND_INTRO_CACHE_VERSION = 'v4.8.2'`) korumaları.
 *
 * Sıfır canlı LLM çağrısı; tüm geçici dosyalar `os.tmpdir()` altında üretilip `finally` içinde silinir.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  detectSceneSfxVisualMismatch,
  hasExplicitVisualRaptor,
  matchRealSfxForScenes,
  resolveRecommendedSfxRelPath,
  type SfxMatchableScene,
} from '../src/utils/sfxMatcher';
import {
  AMBIENCE_SFX_FALLBACK_FILENAMES,
  isVultureOrRaptorSfxPath,
  resolveAmbienceFallbackRelPath,
  resolveEffectiveSceneSfxPath,
} from '../src/utils/sfxPlanner';
import {
  computeAutoSfxPlanPreview,
  confirmRaptorConceptInVisualTs,
} from '../server/sceneSfxLibrary';
import { applySceneMediaReplacement } from '../src/utils/sceneMediaReplace';
import {
  DEFAULT_STUDIO_FLOW_SETTINGS,
  type SfxLibraryCategoryStatus,
  type TimelineScene,
} from '../src/types/editor';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_DIR, '..');

async function touchDummyMp3(filePath: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x20'), Buffer.alloc(128)]));
}

async function touchGitkeep(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
  await fs.writeFile(path.join(dirPath, '.gitkeep'), '', 'utf8');
}

function testSfxMatcherAndPlannerVultureGuardAndAmbienceFallback(): void {
  // 1) hasExplicitVisualRaptor kontrolleri
  assert.equal(
    hasExplicitVisualRaptor('two ancient stone altars on rocky mount carmel summit with roaring flames, sacrifice, death, desert, valley, sky'),
    false,
    'Genel kelimeler (mount, rocky, altar, sacrifice, death, desert, valley, sky) asla yırtıcı sayılmamalı'
  );
  assert.equal(
    hasExplicitVisualRaptor('karmel dagi tepesinde iki tas sunak, kaya, col, kurban, olum, vadi, gokyuzu, 0 kus'),
    false,
    'Türkçe genel kelimeler asla yırtıcı sayılmamalı'
  );
  assert.equal(
    hasExplicitVisualRaptor('rocky summit with no vultures and without eagles in the sky'),
    false,
    'Olumsuzlanan yırtıcı ifadeleri reddedilmeli'
  );
  assert.equal(
    hasExplicitVisualRaptor('carved limestone t-pillar vulture relief in ancient temple'),
    false,
    'Taş kabartma / heykel akbaba tasvirleri reddedilmeli'
  );

  for (const positive of [
    'circling vultures above dry canyon',
    'gokyuzunde suzulen akbaba',
    'golden eagle soaring over cliffs',
    'hawk gliding over desert ridge',
    'falcon perched on crag',
    'bird of prey flying in golden light',
    'circling birds over arid steppe',
    'kartal kanat acmis yukseklerde',
    'sahin ve atmaca gokyuzunde',
    'yirtici kus silueti',
  ]) {
    assert.equal(hasExplicitVisualRaptor(positive), true, `Açık yırtıcı görseli kabul edilmeliydi: ${positive}`);
  }

  // 2) matchRealSfxForScenes — Sahne #65 "Karmel Dağı'nda İki Taş Sunak"
  // vulture_hawk/vulture.mp3 mevcut, fire_crackle/ ise ambience/fire.mp3 fallback'iyle dolu
  const categories: SfxLibraryCategoryStatus[] = [
    {
      id: 'vulture_hawk',
      labelTr: 'Akbaba & Yırtıcı Kuş',
      descriptionTr: 'Yırtıcı kuş çığlığı',
      keywordsTr: ['akbaba', 'kartal', 'dağ', 'tepe', 'kaya', 'çöl', 'kurban', 'sunak', 'ölüm', 'vadi'],
      keywordsEn: ['vulture', 'hawk', 'mount', 'rocky', 'altar', 'sacrifice', 'death', 'valley'],
      actorTriggers: ['vulture'],
      defaultDb: -22,
      maxDurationSec: 6,
      fadeInSec: 0.4,
      fadeOutSec: 0.6,
      ready: true,
      files: [
        {
          name: 'vulture.mp3',
          path: 'vulture_hawk/vulture.mp3',
          durationSec: 5.2,
          sizeBytes: 1024,
          url: '/api/sfx-library/file/vulture_hawk/vulture.mp3',
        },
      ],
    },
    {
      id: 'fire_crackle',
      labelTr: 'Ateş Çıtırtısı',
      descriptionTr: 'Alev ve köz çıtırtısı',
      keywordsTr: ['ateş', 'alev', 'sunak'],
      keywordsEn: ['fire', 'flames', 'embers'],
      actorTriggers: ['torch_fire', 'embers'],
      defaultDb: -18,
      maxDurationSec: 12,
      fadeInSec: 0.6,
      fadeOutSec: 0.8,
      ready: true,
      files: [
        {
          name: 'fire.mp3',
          path: 'ambience/fire.mp3',
          durationSec: 10.5,
          sizeBytes: 2048,
          url: '/api/sfx-library/file/ambience/fire.mp3',
        },
      ],
    },
  ];

  const scene65: SfxMatchableScene = {
    id: 'scene_065',
    orderNumber: 65,
    startSec: 420,
    durationSec: 9.5,
    mediaType: 'ai_image',
    cleanTitle: "Karmel Dağı'nda İki Taş Sunak",
    matchedExcerpt: "Karmel Dağı'nın kayalık tepesinde iki taş sunak yükselir, kurban ateşi göğe yükselir.",
    imagePrompt:
      'Two ancient stone altars on rocky Mount Carmel summit with roaring flames and glowing embers, strictly no birds',
    filename: 'scene_065_mount_carmel.png',
  };

  const sceneGenericOnlyVulture: SfxMatchableScene = {
    id: 'scene_070',
    orderNumber: 70,
    startSec: 500,
    durationSec: 8,
    mediaType: 'ai_image',
    cleanTitle: 'Çöl Vadisinde Ölüm Sessizliği',
    matchedExcerpt: 'Dağ, tepe, kaya, çöl, kurban, sunak, ölüm, vadi, gökyüzü ve anlatımda geçen akbaba metaforu.',
    imagePrompt: 'Quiet arid desert valley with rocky cliffs and stone altar under vast empty blue sky',
    filename: 'scene_070_valley.png',
  };

  const sceneExplicitVulture: SfxMatchableScene = {
    id: 'scene_080',
    orderNumber: 80,
    startSec: 580,
    durationSec: 8,
    mediaType: 'ai_video',
    cleanTitle: 'Vadi Üzerinde Süzülen Akbabalar',
    matchedExcerpt: 'Yükseklerde süzülen yırtıcı kuşlar.',
    imagePrompt: 'Cinematic aerial shot of circling vultures gliding above rocky canyon',
    filename: 'scene_080_circling_vultures.mp4',
  };

  const events = matchRealSfxForScenes([scene65, sceneGenericOnlyVulture, sceneExplicitVulture], categories, {
    minCategoryGapSec: 0,
    minCategoryGapScenes: 1,
    maxDensityRatio: 1.0,
  });

  const ev65 = events.find((e) => e.sceneIndex === 0);
  assert.ok(ev65, 'Sahne #65 için ateş SFX eşleşmeliydi');
  assert.equal(ev65.categoryId, 'fire_crackle', `Sahne #65 vulture değil fire_crackle almalı: ${JSON.stringify(ev65)}`);
  assert.equal(ev65.filePath, 'ambience/fire.mp3');

  const ev70 = events.find((e) => e.sceneIndex === 1);
  assert.equal(ev70, undefined, `Genel kelimeli / sadece anlatımlı sahnede vulture tetiklenmemeliydi: ${JSON.stringify(ev70)}`);

  const ev80 = events.find((e) => e.sceneIndex === 2);
  assert.ok(ev80, 'Açık circling vultures görselli sahne eşleşmeliydi');
  assert.equal(ev80.categoryId, 'vulture_hawk');

  // 3) detectSceneSfxVisualMismatch yanlış takılmış vulture.mp3'ü yakalamalı
  const mismatch65 = detectSceneSfxVisualMismatch({
    ...scene65,
    customSfx: { path: 'vulture_hawk/vulture.mp3', volumeDb: -22 },
  });
  assert.equal(mismatch65.hasMismatch, true, 'Sahne #65 üzerinde yanlış vulture.mp3 çelişki olarak yakalanmalı');
  assert.equal(mismatch65.assignedConcept, 'vulture');

  // 4) resolveAmbienceFallbackRelPath + resolveRecommendedSfxRelPath + resolveEffectiveSceneSfxPath
  assert.ok(AMBIENCE_SFX_FALLBACK_FILENAMES.fire_crackle.includes('fire.mp3'));
  assert.ok(AMBIENCE_SFX_FALLBACK_FILENAMES.wind_desert.includes('wind.mp3'));
  assert.ok(AMBIENCE_SFX_FALLBACK_FILENAMES.water_river.includes('river.mp3'));
  assert.ok(AMBIENCE_SFX_FALLBACK_FILENAMES.temple_ambience.includes('temple.mp3'));
  assert.ok(AMBIENCE_SFX_FALLBACK_FILENAMES.crowd_ritual.includes('crowd.mp3'));

  const availableOnlyAmbience = [
    'vulture_hawk/vulture.mp3',
    'ambience/fire.mp3',
    'ambience/rain.mp3',
    'ambience/wind.mp3',
    'ambience/sea.mp3',
    'ambience/river.mp3',
    'ambience/temple.mp3',
    'ambience/crowd.mp3',
  ];
  assert.equal(resolveAmbienceFallbackRelPath('fire_crackle', availableOnlyAmbience), 'ambience/fire.mp3');
  assert.equal(resolveAmbienceFallbackRelPath('wind_desert', availableOnlyAmbience), 'ambience/wind.mp3');
  assert.equal(resolveAmbienceFallbackRelPath('water_river', availableOnlyAmbience), 'ambience/river.mp3');
  assert.equal(resolveAmbienceFallbackRelPath('temple_ambience', availableOnlyAmbience), 'ambience/temple.mp3');
  assert.equal(resolveAmbienceFallbackRelPath('crowd_ritual', availableOnlyAmbience), 'ambience/crowd.mp3');
  assert.equal(resolveRecommendedSfxRelPath('fire', undefined, availableOnlyAmbience).relPath, 'ambience/fire.mp3');
  assert.equal(resolveRecommendedSfxRelPath('wind', undefined, availableOnlyAmbience).relPath, 'ambience/wind.mp3');
  assert.equal(resolveRecommendedSfxRelPath('rain', undefined, availableOnlyAmbience).relPath, 'ambience/rain.mp3');
  assert.equal(isVultureOrRaptorSfxPath('vulture_hawk/vulture.mp3'), true);

  // Defense-in-depth: resolveEffectiveSceneSfxPath auto vulture.mp3'ü genel sahnede engeller
  const fakeVultureAutoMatch = {
    sceneIndex: 0,
    orderNumber: 65,
    kind: 'event_sfx' as const,
    concept: 'vulture',
    relPath: 'vulture_hawk/vulture.mp3',
  };
  const makeGuardScene = (overrides: Partial<TimelineScene>): TimelineScene => ({
    id: 'sc_guard',
    orderNumber: 1,
    filename: 'scene_guard.png',
    cleanTitle: 'Sahne',
    startSec: 0,
    endSec: 8,
    durationSec: 8,
    renderDurationSec: 8,
    cameraMotion: 'zoom_in',
    zoomDirection: 'yakinlas',
    startScale: 1.0,
    endScale: 1.05,
    matchedExcerpt: '',
    ...overrides,
  });

  assert.equal(
    resolveEffectiveSceneSfxPath(
      makeGuardScene({
        id: 'sc_65_guard',
        orderNumber: 65,
        startSec: 420,
        endSec: 429.5,
        durationSec: 9.5,
        renderDurationSec: 9.5,
        cleanTitle: "Karmel Dağı'nda İki Taş Sunak",
        imagePrompt: 'Two ancient stone altars on rocky Mount Carmel with fire',
      }),
      fakeVultureAutoMatch
    ),
    null,
    'Auto vulture.mp3 genel sahnede resolveEffectiveSceneSfxPath tarafından bloklanmalı'
  );
  assert.equal(
    resolveEffectiveSceneSfxPath(
      makeGuardScene({
        id: 'sc_80_guard',
        orderNumber: 80,
        startSec: 580,
        endSec: 588,
        durationSec: 8,
        renderDurationSec: 8,
        cleanTitle: 'Vadi',
        imagePrompt: 'Circling vultures soaring in desert sky',
      }),
      fakeVultureAutoMatch
    ),
    'vulture_hawk/vulture.mp3',
    'Açık yırtıcı görselinde resolveEffectiveSceneSfxPath vulture.mp3 geçirmeli'
  );
}

async function testSceneSfxLibraryTmpdirPreview(): Promise<void> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'belgesel-v504-sfx-'));
  try {
    const sfxRoot = path.join(tmpDir, 'sfx-library');
    await touchDummyMp3(path.join(sfxRoot, 'vulture_hawk', 'vulture.mp3'));
    await touchGitkeep(path.join(sfxRoot, 'fire_crackle'));
    await touchGitkeep(path.join(sfxRoot, 'wind_desert'));
    await touchGitkeep(path.join(sfxRoot, 'water_river'));
    await touchGitkeep(path.join(sfxRoot, 'temple_ambience'));
    await touchGitkeep(path.join(sfxRoot, 'crowd_ritual'));
    await touchDummyMp3(path.join(sfxRoot, 'ambience', 'fire.mp3'));
    await touchDummyMp3(path.join(sfxRoot, 'ambience', 'wind.mp3'));
    await touchDummyMp3(path.join(sfxRoot, 'ambience', 'rain.mp3'));
    await touchDummyMp3(path.join(sfxRoot, 'ambience', 'sea.mp3'));
    await touchDummyMp3(path.join(sfxRoot, 'ambience', 'river.mp3'));
    await touchDummyMp3(path.join(sfxRoot, 'ambience', 'temple.mp3'));
    await touchDummyMp3(path.join(sfxRoot, 'ambience', 'crowd.mp3'));

    assert.equal(confirmRaptorConceptInVisualTs('rocky Mount Carmel two stone altars fire').confirmed, false);
    assert.equal(confirmRaptorConceptInVisualTs('circling vultures over arid valley').confirmed, true);

    const preview = await computeAutoSfxPlanPreview({
      sfxRootDir: sfxRoot,
      scenes: [
        {
          id: 'scene_065',
          orderNumber: 65,
          mediaType: 'ai_image',
          startSec: 10,
          durationSec: 9.5,
          cleanTitle: "Karmel Dağı'nda İki Taş Sunak",
          matchedExcerpt: 'Karmel Dağı kayalık tepesinde iki taş sunak ve yükselen kurban ateşi.',
          imagePrompt: 'Two ancient stone altars on rocky Mount Carmel summit with roaring flames, no birds',
          filename: 'scene_065.png',
        },
        {
          id: 'scene_066',
          orderNumber: 66,
          mediaType: 'ai_image',
          startSec: 80,
          durationSec: 8,
          cleanTitle: 'Kayalık Vadi',
          matchedExcerpt: 'Dağ, tepe, kaya, çöl, kurban, sunak, ölüm, vadi ve gökyüzü.',
          imagePrompt: 'Silent rocky mountain ridge and desert valley under clear sky',
          filename: 'scene_066.png',
        },
        {
          id: 'scene_067',
          orderNumber: 67,
          mediaType: 'ai_video',
          startSec: 150,
          durationSec: 8,
          cleanTitle: 'Gökyüzünde Süzülen Akbaba',
          matchedExcerpt: 'Yırtıcı kuşlar daireler çizer.',
          imagePrompt: 'Wide telephoto shot of circling vultures gliding in desert sky',
          filename: 'scene_067_vulture.mp4',
        },
      ],
    });

    const p65 = preview.find((p) => p.sceneId === 'scene_065');
    assert.ok(p65, 'Sahne #65 önizlemede olmalı');
    assert.equal(p65.kind, 'event_sfx', `Sahne #65 event_sfx olmalı: ${JSON.stringify(p65)}`);
    assert.equal(p65.relPath, 'ambience/fire.mp3', `Sahne #65 ambience/fire.mp3 almalı: ${JSON.stringify(p65)}`);
    assert.notEqual(p65.concept, 'vulture');

    const p66 = preview.find((p) => p.sceneId === 'scene_066');
    assert.ok(p66);
    assert.notEqual(p66.concept, 'vulture', `Sahne #66 asla vulture almamalı: ${JSON.stringify(p66)}`);
    assert.ok(!String(p66.relPath || '').includes('vulture'), `Sahne #66 vulture.mp3 almamalı: ${JSON.stringify(p66)}`);

    const p67 = preview.find((p) => p.sceneId === 'scene_067');
    assert.ok(p67);
    assert.equal(p67.kind, 'event_sfx');
    assert.equal(p67.concept, 'vulture');
    assert.equal(p67.relPath, 'vulture_hawk/vulture.mp3');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testStep2TimelineAiVideoReplaceMuteAndDurationBox(): Promise<void> {
  // 1) DEFAULT_STUDIO_FLOW_SETTINGS.enableAiVideoAudio varsayılan false (final render 1:1)
  assert.equal(
    DEFAULT_STUDIO_FLOW_SETTINGS.enableAiVideoAudio,
    false,
    'DEFAULT_STUDIO_FLOW_SETTINGS.enableAiVideoAudio varsayılan false olmalı'
  );

  // 2) applySceneMediaReplacement: ai_video sahnesinde mevcut klibi sorunsuz ve atomik değiştirir
  const initialAiVideoScene: TimelineScene = {
    id: 'sc_ai_vid_12',
    orderNumber: 12,
    startSec: 100,
    endSec: 108,
    durationSec: 8,
    renderDurationSec: 8,
    cameraMotion: 'zoom_in',
    zoomDirection: 'yakinlas',
    startScale: 1.0,
    endScale: 1.05,
    cleanTitle: 'Fırtına Bulutları',
    matchedExcerpt: 'Karanlık bulutlar toplanır.',
    mediaType: 'ai_video',
    filename: 'videos/scene_12_old_omni.mp4',
    imagePath: 'scene_12_stale_ghost.png',
    videoClips: [{ path: 'videos/scene_12_old_omni.mp4', durationSec: 8, source: 'local' }],
    status: 'ready',
  };
  const { patch, nextScenes } = applySceneMediaReplacement(
    [initialAiVideoScene],
    0,
    initialAiVideoScene,
    {
      relativePath: 'videos/scene_12_replacement.mp4',
      sourceId: 'pexels_999',
      sourceFile: 'storm_clouds.mp4',
    },
    {
      id: 'pexels_999',
      source: 'pexels',
      mediaKind: 'video',
      title: 'Storm clouds over mountain',
      durationSec: 10,
      downloadUrl: 'https://example.invalid/storm_clouds.mp4',
      author: 'Pexels Creator',
      license: 'Pexels License',
    },
    'replace'
  );
  assert.equal(patch.filename, 'videos/scene_12_replacement.mp4');
  assert.equal(patch.imagePath, undefined, 'Hayalet imagePath temizlenmeli');
  assert.equal(nextScenes[0].filename, 'videos/scene_12_replacement.mp4');
  assert.equal(nextScenes[0].videoClips?.[0]?.path, 'videos/scene_12_replacement.mp4');
  assert.equal(nextScenes[0].mediaType, 'ai_video');

  // 3) Step2Timeline.tsx statik kaynak doğrulaması
  const step2Src = await fs.readFile(path.join(BELGESELCI_DIR, 'src', 'components', 'Step2Timeline.tsx'), 'utf8');

  assert.match(
    step2Src,
    /const canOpenMediaPicker\s*=\s*isStockScene\s*\|\|\s*mediaType\s*===\s*'ai_image'\s*\|\|\s*mediaType\s*===\s*'ai_video';/,
    'Step2Timeline.tsx içinde ai_video için canOpenMediaPicker aktif olmalı'
  );
  assert.ok(
    step2Src.includes('Adayları Gör / Değiştir'),
    'Step2Timeline.tsx içinde Adayları Gör / Değiştir butonu korunmalı'
  );
  assert.match(
    step2Src,
    /mediaKind=\{\s*mediaType\s*===\s*'stock_video'\s*\|\|\s*mediaType\s*===\s*'ai_video'\s*\?\s*'video'\s*:\s*'image'\s*\}/,
    'StockMediaPickerDrawer ai_video sahneleri için mediaKind="video" almalı'
  );

  // 16:9 önizleme <video> öğesinde ai_video varsayılan muted uyumu (enableAiVideoAudio !== true)
  assert.match(
    step2Src,
    /muted=\{\s*isPlayerMuted\s*\|\|\s*playerVolume\s*<=\s*0\.001\s*\|\|\s*\(resolveSceneMediaType\(activeScene\)\s*===\s*'ai_video'\s*&&\s*studioFlow\.enableAiVideoAudio\s*!==\s*true\)\s*\}/,
    '16:9 önizleme <video> öğesi ai_video için enableAiVideoAudio !== true iken muted olmalı'
  );
  assert.match(
    step2Src,
    /const aiClipMuted\s*=\s*isAiVideoScene\s*&&\s*studioFlow\.enableAiVideoAudio\s*!==\s*true;/,
    'Preview video onLoadedMetadata handler ai_video sessizliğini korumalı'
  );

  // Süre kutusu genişliği (7,4 sn / 10,8 sn / 15,5 sn kesilmesin)
  assert.match(
    step2Src,
    /w-20\s+min-w-\[4\.75rem\][\s\S]{0,180}tabular-nums/,
    'Sahne süre <input> kutusu genişletilmiş (w-20 min-w-[4.75rem]) ve tabular-nums olmalı'
  );

  // App.tsx enableAiVideoAudio üzerine ambientAudioEnabled (true) yazmamalı
  const appSrc = await fs.readFile(path.join(BELGESELCI_DIR, 'src', 'App.tsx'), 'utf8');
  assert.ok(
    !appSrc.includes('enableAiVideoAudio: mergedDefaults.ambientAudioEnabled'),
    'App.tsx enableAiVideoAudio ayarını ambientAudioEnabled=true ile ezmemeli'
  );
}

async function testGuideAndConstitutionGuards(): Promise<void> {
  const guidePath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
  const guideHtml = await fs.readFile(guidePath, 'utf8');

  assert.ok(guideHtml.includes('v5.0.4'), 'Kılavuzda v5.0.4 notu bulunmalı');
  assert.ok(guideHtml.includes('v4.8.2'), 'Kılavuzda v4.8.2 referansı korunmalı');
  assert.ok(guideHtml.includes('(00:23)'), 'Kılavuzda (00:23) referansı korunmalı');

  const inlineSvgCount = (guideHtml.match(/<svg\b/gi) || []).length;
  assert.ok(inlineSvgCount >= 9, `Kılavuzda en az 9 inline <svg> bulunmalı, bulunan: ${inlineSvgCount}`);

  // 0 CDN kontrolü: <script src="http..."> veya <link href="http..."> olmamalı
  const cdnRefs = guideHtml.match(/<(?:script|link)\b[^>]+(?:src|href)=["']https?:\/\//gi) || [];
  assert.equal(cdnRefs.length, 0, `Kılavuzda harici CDN bulunmamalı, bulunan: ${cdnRefs.join(', ')}`);

  // Anayasa sabitleri: allowFlashFallback: false (strict opt-in === true) ve BRAND_INTRO_CACHE_VERSION = 'v4.8.2'
  const serverSrc = await fs.readFile(path.join(BELGESELCI_DIR, 'server.ts'), 'utf8');
  assert.ok(
    serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
    "BRAND_INTRO_CACHE_VERSION = 'v4.8.2' korunmalı"
  );
  assert.ok(
    serverSrc.includes('const allowFlashFallback = options?.allowFlashFallback === true;'),
    'server.ts allowFlashFallback varsayılan false (yalnızca === true ile opt-in) korunmalı'
  );
  assert.ok(
    serverSrc.includes('if (!allowFlashFallback && isFlashModelName(m)) return;'),
    'server.ts Flash model yasağı kalkanı korunmalı'
  );
}

async function main(): Promise<void> {
  testSfxMatcherAndPlannerVultureGuardAndAmbienceFallback();
  console.log('[PASS] testSfxMatcherAndPlannerVultureGuardAndAmbienceFallback');

  await testSceneSfxLibraryTmpdirPreview();
  console.log('[PASS] testSceneSfxLibraryTmpdirPreview');

  await testStep2TimelineAiVideoReplaceMuteAndDurationBox();
  console.log('[PASS] testStep2TimelineAiVideoReplaceMuteAndDurationBox');

  await testGuideAndConstitutionGuards();
  console.log('[PASS] testGuideAndConstitutionGuards');

  console.log('ALL 4 v5.0.4 TYPESCRIPT TESTS PASSED (0 live LLM, isolated os.tmpdir).');
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
