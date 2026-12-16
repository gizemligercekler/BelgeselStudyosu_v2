/**
 * Belgesel Stüdyosu v5.0.8 — İzole & 0-LLM Doğrulama Test Paketi
 *
 * Kapsam:
 *  1. `user_sfx_defaults.json` Tek Gerçek Kaynak öncelik sırası (sahne sfxVolumeDb -> userDefaults tam yol/dosya adı -> category.defaultDb).
 *  2. `✨ Yönetmen Komut Asistanı (Ctrl+K)` deterministik 0-kota SFX komutları (`set_sfx_default_db`, `batch_scene_sfx_db`, `batch_scene_sfx_mute`),
 *     `-40..0 dB` güvenlik sınırı, bilinmeyen SFX önerisi ve `DIRECTOR_ASSISTANT_ALLOW_FLASH_FALLBACK === false`.
 *  3. Kriptografik Fail-Safe Animasyon Parmak İzi (`animationFingerprint.ts`):
 *     - Sidecar/MP4 eksik -> `needsRefresh: true`
 *     - Sidecar yazıldıktan sonra -> `changedCount === 0`
 *     - Aynı dosya adına farklı görsel / `custom_html` değişikliği / spec / süre / tema değişikliği -> %100 yakalama + Türkçe sebep
 *     - SFX, altyazı, BGM, `brandPackaging` değişiklikleri -> parmak izi DEĞİŞMEZ!
 *  4. Canlı Tam-Belgesel Önizleme saf matematik yardımcıları (`livePlayerMath.ts`).
 *  5. Çevrimdışı Kılavuz & Anayasa Kalkanları (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.0.8`).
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
import { fileURLToPath } from 'node:url';

import type { RealSfxEvent, SfxLibraryCategoryStatus, TimelineScene } from '../src/types/editor.ts';
import {
  matchRealSfxForScenes,
  lookupUserSfxDefaultDbForRealSfx,
  type SfxMatchableScene,
} from '../src/utils/sfxMatcher.ts';
import {
  readUserSfxDefaults,
  writeUserSfxDefault,
  USER_SFX_MIN_DB,
  USER_SFX_MAX_DB,
} from '../server/sceneSfxLibrary.ts';
import {
  DIRECTOR_ASSISTANT_ALLOW_FLASH_FALLBACK,
  parseDirectorCommandLocal,
  sanitizeDirectorActions,
} from '../server/directorAssistant.ts';
import {
  computeSceneAnimationFingerprint,
  writeSceneAnimationFingerprintSidecar,
  evaluateProjectAnimationsFingerprintStatus,
} from '../server/animationFingerprint.ts';
import {
  computeKenBurnsCssTransform,
  dbToLinearGain,
  findActiveChapterAtTime,
  findActiveSceneAtTime,
  findActiveSubtitleCue,
  formatLiveTimecode,
  parseSrtText,
  resolveSceneEffectiveLiveSfx,
} from '../src/utils/livePlayerMath.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function makeTestCategories(): SfxLibraryCategoryStatus[] {
  return [
    {
      id: 'thunder_lightning',
      labelTr: 'Gök Gürültüsü / Şimşek',
      descriptionTr: 'Şiddetli şimşek ve gök gürültüsü',
      keywordsTr: ['şimşek', 'yıldırım', 'gök gürültüsü'],
      keywordsEn: ['lightning', 'thunderbolt', 'thunderstorm'],
      actorTriggers: [],
      defaultDb: -14,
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
      id: 'water_river',
      labelTr: 'Su / Deniz / Nehir',
      descriptionTr: 'Deniz dalgası ve nehir akışı',
      keywordsTr: ['deniz', 'dalga', 'dalgalar', 'okyanus'],
      keywordsEn: ['sea', 'ocean', 'waves'],
      actorTriggers: ['water_shimmer', 'sailing_ship'],
      defaultDb: -15,
      maxDurationSec: 8,
      fadeInSec: 0.5,
      fadeOutSec: 0.6,
      ready: true,
      files: [
        {
          name: 'sea.mp3',
          path: 'ambience/sea.mp3',
          durationSec: 12,
          url: '/api/sfx-preview?path=ambience%2Fsea.mp3',
        },
        {
          name: 'river.mp3',
          path: 'ambience/river.mp3',
          durationSec: 12,
          url: '/api/sfx-preview?path=ambience%2Friver.mp3',
        },
      ],
    },
    {
      id: 'fire_crackle',
      labelTr: 'Ateş Çıtırtısı',
      descriptionTr: 'Ateş ve meşale',
      keywordsTr: ['ateş', 'alev', 'meşale'],
      keywordsEn: ['fire', 'flame', 'torch'],
      actorTriggers: ['torch_fire', 'fire', 'embers'],
      defaultDb: -16,
      maxDurationSec: 8,
      fadeInSec: 0.5,
      fadeOutSec: 0.6,
      ready: true,
      files: [
        {
          name: 'fire.mp3',
          path: 'ambience/fire.mp3',
          durationSec: 12,
          url: '/api/sfx-preview?path=ambience%2Ffire.mp3',
        },
      ],
    },
  ];
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel_v508_test_'));
  let passed = 0;
  const pass = (label: string) => {
    passed += 1;
    console.log(`  ✓ ${label}`);
  };

  try {
    console.log('=== Belgesel Stüdyosu v5.0.8 İzole Test Paketi ===');

    // -----------------------------------------------------------------------
    // 1. Modül 1: `user_sfx_defaults.json` Tek Gerçek Kaynak Öncelik Sırası
    // -----------------------------------------------------------------------
    const cats = makeTestCategories();
    const sfxDir = path.join(tmpRoot, 'sfx-library');
    fs.mkdirSync(sfxDir, { recursive: true });
    assert.equal(USER_SFX_MIN_DB, -40);
    assert.equal(USER_SFX_MAX_DB, 0);

    await writeUserSfxDefault(sfxDir, 'thunder_lightning/thunder_crack_rumble.mp3', -25);
    await writeUserSfxDefault(sfxDir, 'ambience/sea.mp3', -18);
    const loadedDefaults = await readUserSfxDefaults(sfxDir);
    assert.equal(loadedDefaults['thunder_lightning/thunder_crack_rumble.mp3'], -25);
    assert.equal(loadedDefaults['ambience/sea.mp3'], -18);

    // Lookup normalization check (backslash & uppercase tolerance)
    assert.equal(
      lookupUserSfxDefaultDbForRealSfx(
        loadedDefaults,
        'THUNDER_LIGHTNING\\thunder_crack_rumble.mp3',
        'thunder_crack_rumble.mp3'
      ),
      -25
    );

    const sfxTestScenes: SfxMatchableScene[] = [
      {
        id: 'sc_thunder',
        orderNumber: 1,
        startSec: 0,
        endSec: 6,
        durationSec: 6,
        mediaType: 'ai_image',
        cleanTitle: 'Fırtına ve Şimşek',
        imagePrompt: 'dramatic lightning strike splitting storm sky',
        transcriptSnippet: 'Gökyüzünde şimşek çaktı.',
      },
      {
        id: 'sc_sea',
        orderNumber: 2,
        startSec: 6,
        endSec: 12,
        durationSec: 6,
        mediaType: 'ai_image',
        cleanTitle: 'Açık Deniz Dalgaları',
        imagePrompt: 'ancient wooden ship sailing over deep ocean waves',
        transcriptSnippet: 'Dalgalar gemiyi sallıyordu.',
      },
      {
        id: 'sc_fire_fallback',
        orderNumber: 3,
        startSec: 12,
        endSec: 18,
        durationSec: 6,
        mediaType: 'ai_image',
        cleanTitle: 'Gece Meşale',
        imagePrompt: 'dark cave illuminated by blazing torch fire flames',
        transcriptSnippet: 'Mağarada meşale yanıyordu.',
      },
      {
        id: 'sc_sea_override',
        orderNumber: 4,
        startSec: 40,
        endSec: 46,
        durationSec: 6,
        mediaType: 'ai_image',
        cleanTitle: 'Özel Sahne Ses Seviyesi',
        imagePrompt: 'turbulent sea waves crashing against rocky cliff',
        transcriptSnippet: 'Dalgalar kayalara çarptı.',
        sfxVolumeDb: -22,
      },
    ];

    const matchedWithDefaults = matchRealSfxForScenes(sfxTestScenes, cats, {
      userDefaults: loadedDefaults,
      maxDensityRatio: 1.0,
    });
    assert.equal(matchedWithDefaults.length, 4);
    assert.equal(matchedWithDefaults[0].fileName, 'thunder_crack_rumble.mp3');
    assert.equal(
      matchedWithDefaults[0].volumeDb,
      -25,
      'thunder_crack_rumble.mp3 must use userDefaults (-25), not category.defaultDb (-14)'
    );
    assert.equal(matchedWithDefaults[1].fileName, 'sea.mp3');
    assert.equal(
      matchedWithDefaults[1].volumeDb,
      -18,
      'sea.mp3 must use userDefaults (-18), not category.defaultDb (-15)'
    );
    assert.equal(
      matchedWithDefaults[2].volumeDb,
      -16,
      'when absent from userDefaults, category.defaultDb (-16) is fallback'
    );
    assert.equal(
      matchedWithDefaults[3].volumeDb,
      -22,
      'per-scene sfxVolumeDb (-22) must beat userDefaults (-18)'
    );
    pass('1. user_sfx_defaults.json tek-kaynak öncelik sırası (sahne -> userDefaults -> category.defaultDb)');

    // -----------------------------------------------------------------------
    // 2. Modül 2: Yönetmen Komut Asistanı (Ctrl+K) 0-Kota SFX Komutları
    // -----------------------------------------------------------------------
    assert.equal(DIRECTOR_ASSISTANT_ALLOW_FLASH_FALLBACK, false);

    const availableSfxFiles = [
      'ambience/sea.mp3',
      'ambience/fire.mp3',
      'ambience/river.mp3',
      'thunder_lightning/thunder_crack_rumble.mp3',
    ];

    const cmdSea = parseDirectorCommandLocal(
      "ambiance sea sfx'inin varsayilan ses seviyesini -18'e getir",
      { availableSfxFiles }
    );
    assert.equal(cmdSea.source, 'local');
    assert.equal(cmdSea.actions.length, 1);
    assert.equal(cmdSea.actions[0].type, 'set_sfx_default_db');
    if (cmdSea.actions[0].type === 'set_sfx_default_db') {
      assert.equal(cmdSea.actions[0].path, 'ambience/sea.mp3');
      assert.equal(cmdSea.actions[0].volumeDb, -18);
    }

    const cmdThunder = parseDirectorCommandLocal(
      'gök gürültüsü varsayılan sesini -25 dB yap',
      { availableSfxFiles }
    );
    assert.equal(cmdThunder.actions.length, 1);
    assert.equal(cmdThunder.actions[0].type, 'set_sfx_default_db');
    if (cmdThunder.actions[0].type === 'set_sfx_default_db') {
      assert.equal(cmdThunder.actions[0].path, 'thunder_lightning/thunder_crack_rumble.mp3');
      assert.equal(cmdThunder.actions[0].volumeDb, -25);
    }

    const cmdBatchDb = parseDirectorCommandLocal('tüm ateş seslerini -20 dB yap', {
      availableSfxFiles,
    });
    assert.equal(cmdBatchDb.actions.length, 1);
    assert.equal(cmdBatchDb.actions[0].type, 'batch_scene_sfx_db');
    if (cmdBatchDb.actions[0].type === 'batch_scene_sfx_db') {
      assert.equal(cmdBatchDb.actions[0].target, 'ambience/fire.mp3');
      assert.equal(cmdBatchDb.actions[0].volumeDb, -20);
    }

    const cmdBatchMute = parseDirectorCommandLocal('tüm nehir seslerini sustur', {
      availableSfxFiles,
    });
    assert.equal(cmdBatchMute.actions.length, 1);
    assert.equal(cmdBatchMute.actions[0].type, 'batch_scene_sfx_mute');
    if (cmdBatchMute.actions[0].type === 'batch_scene_sfx_mute') {
      assert.equal(cmdBatchMute.actions[0].target, 'ambience/river.mp3');
      assert.equal(cmdBatchMute.actions[0].mute, true);
    }

    const cmdOutOfRange = parseDirectorCommandLocal('ambiance sea varsayılan sesini -90 dB yap', {
      availableSfxFiles,
    });
    assert.equal(cmdOutOfRange.source, 'blocked');
    assert.equal(cmdOutOfRange.actions.length, 0);

    const cmdUnknown = parseDirectorCommandLocal('uzaylı lazeri varsayılan sesini -18 dB yap', {
      availableSfxFiles,
    });
    assert.equal(cmdUnknown.actions.length, 0);
    assert.ok(
      typeof cmdUnknown.warningTr === 'string' && cmdUnknown.warningTr.includes('ambience/sea.mp3'),
      'Unknown SFX command must suggest available sfx-library files'
    );

    const sanitized = sanitizeDirectorActions([
      { type: 'set_sfx_default_db', path: 'ambience/fire.mp3', volumeDb: -20 },
      { type: 'set_sfx_default_db', path: '../etc/passwd', volumeDb: -10 },
      { type: 'set_sfx_default_db', path: 'ambience/sea.mp3', volumeDb: 12 },
    ]);
    assert.equal(sanitized.valid.length, 1);
    assert.equal(sanitized.rejectedCount, 2);
    pass('2. Ctrl+K deterministik SFX komutları + -40..0 dB koruma + allowFlashFallback=false');

    // -----------------------------------------------------------------------
    // 3. Modül 3: Kriptografik Fail-Safe Animasyon Parmak İzi
    // -----------------------------------------------------------------------
    const projDir = path.join(tmpRoot, 'proj_fp');
    const motionEngineDir = path.join(tmpRoot, 'motion-engine');
    fs.mkdirSync(path.join(projDir, 'media', 'motion'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'media', 'images'), { recursive: true });
    fs.mkdirSync(path.join(motionEngineDir, 'cinema_v5'), { recursive: true });
    fs.mkdirSync(path.join(motionEngineDir, 'templates'), { recursive: true });

    fs.writeFileSync(
      path.join(motionEngineDir, 'cinema_v5', 'cinema_v5_runtime.js'),
      '/* runtime v5 */',
      'utf8'
    );
    fs.writeFileSync(
      path.join(motionEngineDir, 'cinema_v5', 'cinema_v5_kit.css'),
      '.cv5-ruler { min-height: 44px; }',
      'utf8'
    );
    fs.writeFileSync(
      path.join(motionEngineDir, 'templates', 'cinema_actors.js'),
      'function drawActors(){}',
      'utf8'
    );
    fs.writeFileSync(
      path.join(motionEngineDir, 'templates', 'highlighter_doc.html'),
      '<html><body>highlighter</body></html>',
      'utf8'
    );

    const backdropRel = 'media/images/scene_1.png';
    const backdropAbs = path.join(projDir, backdropRel);
    fs.writeFileSync(backdropAbs, Buffer.from('ORIGINAL_BACKDROP_PNG_BYTES_V1'));

    const customHtmlRel = 'media/motion/custom_hybrid_scene_1.html';
    const customHtmlAbs = path.join(projDir, customHtmlRel);
    fs.writeFileSync(customHtmlAbs, '<html><body><div>Original HTML v1</div></body></html>', 'utf8');

    const mp4Rel = 'media/motion/scene_1.mp4';
    const mp4Abs = path.join(projDir, mp4Rel);
    fs.writeFileSync(mp4Abs, Buffer.alloc(16 * 1024, 0xab));

    const projectVisualContext = {
      motionThemeId: 'gold_obsidian',
      visualMoodPreset: 'warm_amber',
      culturalMotif: 'mesopotamian',
      atmosphereFxMode: 'subtle',
    };

    const makeSceneObj = (): Record<string, unknown> => ({
      id: 'scene_m1',
      orderNumber: 1,
      mediaType: 'motion_graphic',
      cleanTitle: 'Yazının İcadı',
      era: 'M.Ö. 3200',
      durationSec: 6.0,
      renderDurationSec: 6.0,
      filename: mp4Rel,
      motionSpec: {
        template: 'custom_html',
        customHtmlPath: customHtmlRel,
        renderedPath: mp4Rel,
        data: {
          title: 'Kil Tablet',
          imagePath: backdropRel,
          actors: ['torch_fire'],
        },
      },
    });

    const buildTimeline = (sc: Record<string, unknown>, extraTop: Record<string, unknown> = {}) => ({
      ...projectVisualContext,
      scenes: [sc],
      ...extraTop,
    });

    // 3a. Missing sidecar -> MUST trigger needsRefresh (fail-safe)
    const fpNoSidecar = await computeSceneAnimationFingerprint({
      projectDir: projDir,
      motionEngineDir,
      scene: makeSceneObj(),
      sceneIndex: 0,
      projectVisualContext,
    });
    assert.equal(fpNoSidecar.needsRefresh, true);
    assert.ok(fpNoSidecar.reasonsTr.some((r) => r.includes('İlk parmak izi kaydı yok')));

    // 3b. Write sidecar -> evaluateProjectAnimationsFingerprintStatus should say 0 changed
    await writeSceneAnimationFingerprintSidecar({
      projectDir: projDir,
      motionEngineDir,
      scene: makeSceneObj(),
      sceneIndex: 0,
      projectVisualContext,
      renderedPath: mp4Rel,
    });
    const evalClean = await evaluateProjectAnimationsFingerprintStatus({
      projectSlug: 'proj_fp',
      projectDir: projDir,
      motionEngineDir,
      timeline: buildTimeline(makeSceneObj()),
    });
    assert.equal(evalClean.total, 1);
    assert.equal(evalClean.changedCount, 0);
    assert.equal(evalClean.upToDateCount, 1);

    // 3c. Change SFX, subtitles, BGM, brandPackaging -> MUST NOT trigger animation refresh!
    const evalNonVisualChanges = await evaluateProjectAnimationsFingerprintStatus({
      projectSlug: 'proj_fp',
      projectDir: projDir,
      motionEngineDir,
      timeline: buildTimeline(
        {
          ...makeSceneObj(),
          muteAutoSfx: true,
          sfxVolumeDb: -24,
          sfxLocked: true,
          customSfx: { path: 'ambience/fire.mp3', volumeDb: -20 },
        },
        {
          burnSubtitles: true,
          subtitleSyncOffsetSec: 0.35,
          brandPackaging: { musicEnabled: true, musicTracks: ['track_a.mp3'] },
          realSfxConfig: { enabled: true, masterDb: -14, events: [] },
        }
      ),
    });
    assert.equal(
      evalNonVisualChanges.changedCount,
      0,
      'SFX, subtitles, BGM, and brandPackaging changes must NOT invalidate animation fingerprint'
    );

    // 3d. Overwrite backdrop PNG bytes (same filename!) -> MUST trigger refresh
    fs.writeFileSync(backdropAbs, Buffer.from('REPLACED_BACKDROP_PNG_BYTES_V2'));
    const evalBackdropChanged = await evaluateProjectAnimationsFingerprintStatus({
      projectSlug: 'proj_fp',
      projectDir: projDir,
      motionEngineDir,
      timeline: buildTimeline(makeSceneObj()),
    });
    assert.equal(evalBackdropChanged.changedCount, 1);
    assert.ok(
      evalBackdropChanged.scenes[0].reasonsTr.includes('Arka plan görseli değişti'),
      'Overwriting image file bytes with same filename must be detected via SHA-256'
    );
    fs.writeFileSync(backdropAbs, Buffer.from('ORIGINAL_BACKDROP_PNG_BYTES_V1'));

    // 3e. Modify custom_html bytes -> MUST trigger refresh
    fs.writeFileSync(customHtmlAbs, '<html><body><div>Modified HTML v2</div></body></html>', 'utf8');
    const evalHtmlChanged = await evaluateProjectAnimationsFingerprintStatus({
      projectSlug: 'proj_fp',
      projectDir: projDir,
      motionEngineDir,
      timeline: buildTimeline(makeSceneObj()),
    });
    assert.equal(evalHtmlChanged.changedCount, 1);
    assert.ok(evalHtmlChanged.scenes[0].reasonsTr.includes('HTML kodu değişti'));
    fs.writeFileSync(customHtmlAbs, '<html><body><div>Original HTML v1</div></body></html>', 'utf8');

    // 3f. Modify spec & duration
    const evalSpecDurChanged = await evaluateProjectAnimationsFingerprintStatus({
      projectSlug: 'proj_fp',
      projectDir: projDir,
      motionEngineDir,
      timeline: buildTimeline({
        ...makeSceneObj(),
        renderDurationSec: 7.2,
        motionSpec: {
          template: 'custom_html',
          customHtmlPath: customHtmlRel,
          renderedPath: mp4Rel,
          data: {
            title: 'Yeni Kil Tablet',
            imagePath: backdropRel,
            actors: ['torch_fire'],
          },
        },
      }),
    });
    assert.equal(evalSpecDurChanged.changedCount, 1);
    assert.ok(evalSpecDurChanged.scenes[0].reasonsTr.includes('Animasyon verisi/aktör değişti'));
    assert.ok(evalSpecDurChanged.scenes[0].reasonsTr.includes('Sahne süresi değişti'));

    // 3g. Corrupt MP4 (< 10 KB) -> fail-safe refresh
    fs.writeFileSync(mp4Abs, Buffer.alloc(1200, 0x00));
    const evalSmallMp4 = await evaluateProjectAnimationsFingerprintStatus({
      projectSlug: 'proj_fp',
      projectDir: projDir,
      motionEngineDir,
      timeline: buildTimeline(makeSceneObj()),
    });
    assert.equal(evalSmallMp4.changedCount, 1);
    assert.ok(evalSmallMp4.scenes[0].reasonsTr.includes('Animasyon videosu eksik/bozuk'));
    pass('3. Kriptografik SHA-256 animasyon parmak izi fail-safe tazeleme + SFX/altyazı muafiyeti');

    // -----------------------------------------------------------------------
    // 4. Modül 5: Canlı Tam-Belgesel Önizleme Saf Matematik (livePlayerMath)
    // -----------------------------------------------------------------------
    assert.ok(Math.abs(dbToLinearGain(-20) - 0.1) < 1e-6);
    assert.equal(dbToLinearGain(-100), 0);
    assert.equal(formatLiveTimecode(125.4), '02:05');

    const cues = parseSrtText(
      `1\n00:00:01,000 --> 00:00:03,000\nİlk satır\n\n2\n00:00:04,500 --> 00:00:07,000\nİkinci satır\n`
    );
    assert.equal(cues.length, 2);
    assert.equal(findActiveSubtitleCue(cues, 1.2, 0.5), null);
    assert.equal(findActiveSubtitleCue(cues, 3.2, 0.5)?.text, 'İlk satır');

    const liveScenes: TimelineScene[] = [
      {
        id: 'ls1',
        orderNumber: 1,
        startSec: 0,
        endSec: 5,
        durationSec: 5,
        renderDurationSec: 5,
        cleanTitle: 'Giriş',
        filename: 'media/images/s1.png',
        mediaType: 'ai_image',
        cameraMotion: 'zoom_in',
        status: 'ready',
        muteAutoSfx: false,
      } as TimelineScene,
      {
        id: 'ls2',
        orderNumber: 2,
        startSec: 5,
        endSec: 12,
        durationSec: 7,
        renderDurationSec: 7,
        cleanTitle: 'Deniz',
        filename: 'media/images/s2.png',
        mediaType: 'ai_image',
        cameraMotion: 'zoom_out',
        status: 'ready',
        muteAutoSfx: true,
      } as TimelineScene,
    ];
    const snap = findActiveSceneAtTime(liveScenes, 4.6, 0.8);
    assert.equal(snap?.index, 0);
    assert.equal(snap?.nextScene?.id, 'ls2');
    assert.ok(snap!.dissolveAlpha > 0 && snap!.dissolveAlpha < 1);
    assert.ok(computeKenBurnsCssTransform(liveScenes[0], 0.5, 0.01).includes('scale('));

    const activeCh = findActiveChapterAtTime(
      [{ id: 'ch1', startSec: 5, durationSec: 3, eyebrow: 'BÖLÜM 1', title: 'Başlangıç' }],
      6.0
    );
    assert.equal(activeCh?.title, 'Başlangıç');

    const emptySfxMap = new Map<number, RealSfxEvent>();
    const sfxMutedRes = resolveSceneEffectiveLiveSfx(liveScenes[1], 1, emptySfxMap, loadedDefaults);
    assert.equal(sfxMutedRes.active, false);

    const sfxUnmutedRes = resolveSceneEffectiveLiveSfx(
      { ...liveScenes[0], customSfx: { path: 'ambience/sea.mp3', label: 'Deniz' } },
      0,
      emptySfxMap,
      loadedDefaults
    );
    assert.equal(sfxUnmutedRes.active, true);
    assert.equal(sfxUnmutedRes.volumeDb, -18);
    pass('4. Canlı önizleme saf matematiği (dB gain, SRT offset, Ken Burns, chapter, SFX susturma/defaults)');

    // -----------------------------------------------------------------------
    // 5. Çevrimdışı Kılavuz & Anayasa Kalkanları
    // -----------------------------------------------------------------------
    const guideHtml = fs.readFileSync(
      path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
      'utf8'
    );
    const externalUrlMatches = guideHtml.match(/https?:\/\//gi) || [];
    assert.equal(externalUrlMatches.length, 0, 'Offline user guide must contain 0 external URLs');
    const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
    assert.ok(svgCount >= 9, `Expected >= 9 inline SVGs in user guide, found ${svgCount}`);
    assert.ok(guideHtml.includes('v4.8.2') && guideHtml.includes('(00:23)'));
    assert.ok(guideHtml.includes('v5.0.8'));
    pass(`5. Çevrimdışı kılavuz (0 CDN, ${svgCount} inline <svg>, v4.8.2 + (00:23) + v5.0.8)`);

    console.log(`\nTÜM v5.0.8 TESTLERİ GEÇTİ (${passed}/5).`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ Test başarısız:', err);
  process.exit(1);
});
