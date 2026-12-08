/**
 * v4.0-A Comprehensive Isolated Unit Tests (100% isolated in %TEMP%, zero touch to projects/ or media-library/):
 *  1. Clean photo frames (living_photo.html & parallax_stage.html default title hidden, top-right era badge only, 0 Math.random)
 *  2. Sky-bird / vulture ban on close-up / relief / stone / architecture / interior / outro scenes
 *  3. Kinetic subtitle Deepgram abbreviation cleanup (MO -> M.Ö., MS -> M.S., strict word boundaries)
 *  4. Spelled-out Turkish numbers -> digits (Kirk Uc -> 43, On Iki -> 12, Yuz Altmis -> 160, Uc Yuz Bin -> 300.000, Beş Metrelik -> 5 Metrelik, Dört Dinde -> 4 Dinde)
 *     + Closing meta title ban ("Belgesel Kapanisi ve Tesekkur", "Belgesel Kapanışı")
 *  5. Date regex fix (extractEnglishEraTag): "300.000 Yıl Öncesinden" != "300 BCE", "M.Ö. 1000 – M.S. 7. Yüzyıl" -> CE (never 7th-century BCE)
 *  6. Global duplicate media ban (local archive + remote stock Vision curator + timeline.json seeding) & strict curator hard-reject rules
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildStrictCuratorRejectionRulesPrompt,
  curateLocalArchiveInBatches,
  extractEnglishEraTag,
  filterSceneActorsForContext,
  isCandidateHardRejectedByCuratorRules,
  isGenericSceneTitle,
  isSkyBirdsForbiddenForContext,
  normalizeTurkishSpelledNumbersToDigits,
  resolveRemoteStockWithVisionOrConvert,
  sanitizeCleanEraBadge,
  sanitizeMotionTitle,
  seedUsedMediaKeysFromScenes,
  type LocalLibraryRecord,
  type StockMediaCandidate,
} from '../server.ts';
import {
  cleanDeepgramTurkishAbbreviations,
  extractTimedWordsFromSegments,
} from '../src/utils/kineticSubtitles.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');

function test1_CleanPhotoFramesAndZeroMathRandom() {
  const templatesDir = path.join(WORKSPACE_ROOT, 'motion-engine', 'templates');
  const lpHtml = fs.readFileSync(path.join(templatesDir, 'living_photo.html'), 'utf-8');
  const psHtml = fs.readFileSync(path.join(templatesDir, 'parallax_stage.html'), 'utf-8');

  // Verify title overlay card is OFF by default (only enabled if showTitleCard === true)
  assert.ok(
    lpHtml.includes('data.showTitleCard === true'),
    'living_photo.html must keep title overlay box OFF by default unless showTitleCard === true'
  );
  assert.ok(
    psHtml.includes('data.showTitleCard === true'),
    'parallax_stage.html must keep title overlay box OFF by default unless showTitleCard === true'
  );

  // Verify minimal top-right era/location badge exists in both templates
  assert.ok(lpHtml.includes('id="eraLocationBadge"'), 'living_photo.html must render top-right #eraLocationBadge');
  assert.ok(psHtml.includes('id="eraLocationBadge"'), 'parallax_stage.html must render top-right #eraLocationBadge');
  assert.match(lpHtml, /\.era-location-badge\s*\{[^}]*top:\s*44px;[^}]*right:\s*56px;/s);
  assert.match(psHtml, /\.era-location-badge\s*\{[^}]*top:\s*44px;[^}]*right:\s*56px;/s);

  // Verify generic era labels are rejected by sanitizeCleanEraBadge
  for (const gen of ['Günümüz', 'Tarih Boyunca', 'Zamansız', 'İnsanlık Tarihi', 'Belgesel Kapanışı']) {
    assert.equal(sanitizeCleanEraBadge(gen), '', `Generic era label must be filtered: "${gen}"`);
  }
  assert.equal(sanitizeCleanEraBadge('M.Ö. 9600 · GÖBEKLİTEPE'), 'M.Ö. 9600 · GÖBEKLİTEPE');

  // Verify ZERO Math.random() across all motion-engine HTML templates & cinema_actors.js
  const files = fs
    .readdirSync(templatesDir)
    .filter((f) => f.endsWith('.html') || f.endsWith('.js'));
  for (const f of files) {
    const content = fs.readFileSync(path.join(templatesDir, f), 'utf-8');
    // Strip comments before checking for Math.random() calls
    const codeOnly = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.equal(
      /\bMath\.random\s*\(/.test(codeOnly),
      false,
      `Forbidden Math.random() found in motion-engine/templates/${f}`
    );
  }
  console.log('✓ Test 1 geçti: Temiz fotoğraf çerçevesi (varsayılan başlık kapalı, sağ-üst künye) & 0 Math.random()');
}

function test2_SkyBirdsGuard() {
  for (const forbiddenCtx of [
    'Close-up of carved stone relief on T-shaped pillar',
    'D Yapısı 43 Numaralı Dikilitaş Kabartması',
    'Ottoman mosque interior dome and chandelier',
    'Historic cathedral nave architecture',
    'Belgesel Kapanışı ve Teşekkür',
    'Kapanış ve Veda Sahnesi',
  ]) {
    assert.equal(
      isSkyBirdsForbiddenForContext(forbiddenCtx),
      true,
      `Vultures/birds must be forbidden for: "${forbiddenCtx}"`
    );
    const filtered = filterSceneActorsForContext(
      [
        { type: 'atmosphere', mode: 'god_rays', intensity: 0.7 },
        { type: 'vultures', count: 5, scale: 1.2 },
        { type: 'bird_flock', count: 6, scale: 1.0 },
      ],
      forbiddenCtx
    );
    assert.equal(filtered.length, 1, `Only atmosphere should remain for: "${forbiddenCtx}"`);
    assert.equal(filtered[0].type, 'atmosphere');
  }

  // Allowed on wide open-sky nature landscape, scaled down subtly <= 0.75
  const openSkyFiltered = filterSceneActorsForContext(
    [{ type: 'vultures', count: 6, scale: 1.2, opacity: 0.95 }],
    'Wide-angle aerial landscape over Anatolian steppe valley and open sky at golden dawn'
  );
  assert.equal(openSkyFiltered.length, 1);
  assert.ok(Number(openSkyFiltered[0].scale) <= 0.75, 'Vultures scale must be subtle <= 0.75');
  assert.ok(Number(openSkyFiltered[0].count) <= 4, 'Vultures count must be capped <= 4');
  console.log('✓ Test 2 geçti: Yakın plan / mimari / kapanış sahnelerinde karton akbaba & kuş yasağı');
}

function test3_KineticSubtitlesAbbreviations() {
  assert.equal(cleanDeepgramTurkishAbbreviations('Ama MO sekiz bin yılında'), 'Ama M.Ö. sekiz bin yılında');
  assert.equal(cleanDeepgramTurkishAbbreviations('MS 610 yılında Mekke'), 'M.S. 610 yılında Mekke');
  assert.equal(cleanDeepgramTurkishAbbreviations('MODERN OSMANLI M.Ö. 9600'), 'MODERN OSMANLI M.Ö. 9600');

  const extracted = extractTimedWordsFromSegments([
    {
      startSec: 0,
      endSec: 3.0,
      text: 'Ama MO sekiz bin ve MS 700.',
      words: [
        { word: 'ama', punctuated_word: 'Ama', start: 0.0, end: 0.3 },
        { word: 'mo', punctuated_word: 'MO', start: 0.35, end: 0.7 },
        { word: 'sekiz', punctuated_word: 'sekiz', start: 0.75, end: 1.1 },
        { word: 'bin', punctuated_word: 'bin', start: 1.15, end: 1.5 },
        { word: 've', punctuated_word: 've', start: 1.55, end: 1.8 },
        { word: 'ms', punctuated_word: 'MS', start: 1.85, end: 2.2 },
        { word: '700', punctuated_word: '700.', start: 2.25, end: 2.8 },
      ],
    },
  ]);
  const joined = extracted.words.map((w) => w.text).join(' ');
  assert.equal(joined, 'Ama M.Ö. sekiz bin ve M.S. 700.');
  console.log('✓ Test 3 geçti: Kinetik altyazı MO -> M.Ö. & MS -> M.S. temizliği');
}

function test4_TurkishNumbersAndMetaClosingFilter() {
  assert.equal(normalizeTurkishSpelledNumbersToDigits('Kirk Uc'), '43');
  assert.equal(normalizeTurkishSpelledNumbersToDigits('Kırk Üç Numaralı Dikilitaş'), '43 Numaralı Dikilitaş');
  assert.equal(normalizeTurkishSpelledNumbersToDigits('On Iki'), '12');
  assert.equal(normalizeTurkishSpelledNumbersToDigits('On İki Sütun'), '12 Sütun');
  assert.equal(normalizeTurkishSpelledNumbersToDigits('Yuz Altmis'), '160');
  assert.equal(normalizeTurkishSpelledNumbersToDigits('Yüz Altmış Ton'), '160 Ton');
  assert.equal(normalizeTurkishSpelledNumbersToDigits('Uc Yuz Bin'), '300.000');
  assert.equal(normalizeTurkishSpelledNumbersToDigits('Üç Yüz Bin Yıl'), '300.000 Yıl');
  assert.equal(normalizeTurkishSpelledNumbersToDigits('Beş Metrelik Dikilitaş'), '5 Metrelik Dikilitaş');
  assert.equal(normalizeTurkishSpelledNumbersToDigits('Dört Dinde Kutsal Mekân'), '4 Dinde Kutsal Mekân');
  // Must preserve indefinite article "Bir" and noun "Yüz"
  assert.equal(normalizeTurkishSpelledNumbersToDigits('Bir Tapınak İnşası'), 'Bir Tapınak İnşası');
  assert.equal(normalizeTurkishSpelledNumbersToDigits('İnsan Yüzü Olmayan Taşlar'), 'İnsan Yüzü Olmayan Taşlar');

  // Closing/farewell meta titles must be completely rejected
  for (const metaClosing of [
    'Belgesel Kapanışı',
    'Belgesel Kapanisi ve Tesekkur',
    'Kapanış ve Teşekkür',
    'Kapanis ve Tesekkur',
    'Teşekkürler',
  ]) {
    assert.equal(isGenericSceneTitle(metaClosing), true, `Expected meta closing rejected: "${metaClosing}"`);
    assert.equal(sanitizeMotionTitle(metaClosing), '', `Expected empty sanitized title for: "${metaClosing}"`);
  }
  assert.equal(sanitizeMotionTitle('D Yapısı Kırk Üç Numaralı Dikilitaş'), 'D Yapısı 43 Numaralı Dikilitaş');
  console.log('✓ Test 4 geçti: Yazıyla-sayı -> rakam normalleştirici & kapanış meta başlık yasağı');
}

function test5_DateRegexFix() {
  const prehistoric = extractEnglishEraTag('300.000 Yıl Öncesinden Günümüze');
  assert.ok(
    !prehistoric.includes('300 BCE'),
    `300.000 Yıl Öncesinden must NEVER become 300 BCE, got: "${prehistoric}"`
  );
  assert.ok(
    prehistoric.includes('300,000 years ago'),
    `Expected "300,000 years ago", got: "${prehistoric}"`
  );

  const rangeTag = extractEnglishEraTag('M.Ö. 1000 – M.S. 7. Yüzyıl');
  assert.ok(
    !rangeTag.includes('7th-century BCE'),
    `M.Ö. 1000 – M.S. 7. Yüzyıl must NEVER become 7th-century BCE, got: "${rangeTag}"`
  );
  assert.ok(
    rangeTag.includes('7th-century CE'),
    `Expected 7th-century CE in range tag, got: "${rangeTag}"`
  );

  const ceOnly = extractEnglishEraTag('M.S. 7. Yüzyıl');
  assert.equal(ceOnly, '7th-century CE');

  const bceCentury = extractEnglishEraTag('M.Ö. 6. Yüzyıl');
  assert.equal(bceCentury, '6th-century BCE');

  const gobekli = extractEnglishEraTag('M.Ö. 9600, Göbeklitepe');
  assert.equal(gobekli, '9600 BCE');
  console.log('✓ Test 5 geçti: Tarih regex onarımı (300.000 != 300 BCE, M.S. 7. Yüzyıl -> CE)');
}

async function test6_GlobalDuplicateMediaBanAndCuratorRules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs_v40a_dedup_'));
  try {
    // 6A. Strict curator hard-reject rules (prompt + deterministic guard)
    const promptRules = buildStrictCuratorRejectionRulesPrompt(8);
    assert.match(promptRules, /ARCHIVAL RECORD/i);
    assert.match(promptRules, /museum plaque/i);
    assert.match(promptRules, /Minotaur/i);
    assert.match(promptRules, /togalı ritüel/i);
    assert.match(promptRules, /kot pantolon/i);
    assert.match(promptRules, /takım elbise/i);

    assert.equal(
      isCandidateHardRejectedByCuratorRules({
        candidateText: 'Old ARCHIVAL RECORD Fig. 1 museum plaque labeled diagram',
        sceneEra: 'M.Ö. 9600',
        sceneTitle: 'Göbeklitepe',
      }).rejected,
      true
    );
    assert.equal(
      isCandidateHardRejectedByCuratorRules({
        candidateText: 'Babylonian bull-headed Minotaur statue in Roman toga ritual',
        sceneEra: 'M.Ö. 9600 · Neolitik',
        sceneTitle: 'Göbeklitepe Ritüelleri',
      }).rejected,
      true
    );
    assert.equal(
      isCandidateHardRejectedByCuratorRules({
        candidateText: 'Modern street with laundry hanging and man in jeans and business suit',
        sceneEra: 'M.Ö. 9600',
        sceneTitle: 'Antik Mezopotamya',
      }).rejected,
      true
    );
    assert.equal(
      isCandidateHardRejectedByCuratorRules({
        candidateText: 'Anatolian golden steppe sunset over ancient limestone hills',
        sceneEra: 'M.Ö. 9600',
        sceneTitle: 'Göbeklitepe Şafağı',
      }).rejected,
      false
    );

    // 6B. Local Archive Global Uniqueness Lock: 2 scenes request same top-scoring video -> 2nd gets different video!
    const vid1Path = path.join(tmpDir, 'anatolian_steppe_sunset.mp4');
    const vid2Path = path.join(tmpDir, 'mesopotamian_river_dawn.mp4');
    fs.writeFileSync(vid1Path, 'vid1');
    fs.writeFileSync(vid2Path, 'vid2');

    const archiveItems: LocalLibraryRecord[] = [
      {
        id: 'ml_vid_1',
        filePath: vid1Path,
        filename: 'anatolian_steppe_sunset.mp4',
        mediaKind: 'video',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        durationSec: 12,
        cleanName: 'anatolian_steppe_sunset',
        titleTr: 'Anadolu Bozkırı Gün Batımı',
        category: 'Doga',
        era: 'Antik',
        originGuess: 'real',
        tagsTr: ['anadolu', 'bozkir', 'gunbatimi'],
        tagsEn: ['anatolian', 'steppe', 'sunset'],
        descriptionTr: 'Geniş Anadolu bozkırı gün batımı havadan çekim.',
        qualityDecision: 'keep',
      },
      {
        id: 'ml_vid_2',
        filePath: vid2Path,
        filename: 'mesopotamian_river_dawn.mp4',
        mediaKind: 'video',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        durationSec: 12,
        cleanName: 'mesopotamian_river_dawn',
        titleTr: 'Mezopotamya Vadisi Şafak',
        category: 'Doga',
        era: 'Antik',
        originGuess: 'real',
        tagsTr: ['mezopotamya', 'vadi', 'safak'],
        tagsEn: ['mesopotamian', 'valley', 'dawn'],
        descriptionTr: 'Yukarı Mezopotamya nehri ve sabah ışığı.',
        qualityDecision: 'keep',
      },
    ];

    const usedIds = new Set<string>();
    const usedMediaKeys = new Set<string>();
    const archRes = await curateLocalArchiveInBatches({
      scenes: [
        {
          sceneId: 's1',
          orderNumber: 1,
          title: 'Bozkırda Şafak',
          era: 'M.Ö. 9600',
          matchedExcerpt: 'Anadolu bozkırında gün batımı ve vadi.',
          mediaType: 'stock_video',
          mediaKind: 'video',
          durationSec: 10,
          queries: ['anatolian steppe sunset', 'mesopotamian valley'],
        },
        {
          sceneId: 's2',
          orderNumber: 2,
          title: 'Vadide Akşam',
          era: 'M.Ö. 9600',
          matchedExcerpt: 'Anadolu bozkırında gün batımı ve vadi devamı.',
          mediaType: 'stock_video',
          mediaKind: 'video',
          durationSec: 10,
          queries: ['anatolian steppe sunset', 'mesopotamian valley'],
        },
      ],
      archiveItems,
      usedArchiveIds: usedIds,
      usedMediaKeys,
      batchSize: 2,
      // Even if LLM tries to pick ml_vid_1 for BOTH scenes, 2nd scene MUST pick ml_vid_2 (from approvedIds) or null, NEVER ml_vid_1!
      llmInvoker: async () => ({
        modelUsed: 'mock',
        text: JSON.stringify([
          { sceneId: 's1', orderNumber: 1, selectedId: 'ml_vid_1', approvedIds: ['ml_vid_1', 'ml_vid_2'], score: 9, reason: 'ok' },
          { sceneId: 's2', orderNumber: 2, selectedId: 'ml_vid_1', approvedIds: ['ml_vid_1', 'ml_vid_2'], score: 9, reason: 'ok' },
        ]),
      }),
    });

    const pick1 = archRes.decisions.get('s1')?.selectedId;
    const pick2 = archRes.decisions.get('s2')?.selectedId;
    assert.equal(pick1, 'ml_vid_1');
    assert.notEqual(pick2, 'ml_vid_1', '2nd scene MUST NOT duplicate ml_vid_1');
    assert.equal(pick2, 'ml_vid_2', '2nd scene should smoothly pick the unused 2nd video ml_vid_2');

    // 6C. Remote Pexels Vision Curator Global Uniqueness Lock:
    //     2 scenes given same Pexels video ID (even with different CDN URLs!) + 1 fallback video
    const remoteUsedKeys = new Set<string>();
    // Also test seeding from existing timeline scene
    seedUsedMediaKeysFromScenes(remoteUsedKeys, [
      {
        filename: 'media/videos/00_existing.mp4',
        candidatesUsed: [{ id: 'pexels_v_111111', source: 'pexels' }],
      },
    ]);

    const pexelsCandAlreadyOnTimeline: StockMediaCandidate = {
      id: 'pexels_v_111111',
      source: 'pexels',
      mediaKind: 'video',
      title: 'Already on timeline desert wind',
      thumbnailUrl: 'https://thumb.test/111111.jpg',
      previewUrl: 'https://thumb.test/111111.jpg',
      downloadUrl: 'https://videos.pexels.com/video-files/111111/111111-hd_1920_1080.mp4',
      width: 1920,
      height: 1080,
      durationSec: 10,
      author: 'Test',
      license: 'Pexels',
    };
    const pexelsCandA: StockMediaCandidate = {
      id: 'pexels_v_998877',
      source: 'pexels',
      mediaKind: 'video',
      title: 'Golden desert sunrise aerial',
      thumbnailUrl: 'https://thumb.test/998877.jpg',
      previewUrl: 'https://thumb.test/998877.jpg',
      downloadUrl: 'https://videos.pexels.com/video-files/998877/998877-hd_1920_1080.mp4',
      width: 1920,
      height: 1080,
      durationSec: 10,
      author: 'Test',
      license: 'Pexels',
    };
    // Same Pexels video ID 998877 via a different resolution CDN URL & ID wrapper
    const pexelsCandADupUrl: StockMediaCandidate = {
      ...pexelsCandA,
      id: 'pexels-998877',
      downloadUrl: 'https://videos.pexels.com/video-files/998877/998877-uhd_3840_2160.mp4?token=abc',
    };
    const pexelsCandB: StockMediaCandidate = {
      id: 'pexels_v_554433',
      source: 'pexels',
      mediaKind: 'video',
      title: 'Ancient limestone canyon wind',
      thumbnailUrl: 'https://thumb.test/554433.jpg',
      previewUrl: 'https://thumb.test/554433.jpg',
      downloadUrl: 'https://videos.pexels.com/video-files/554433/554433-hd_1920_1080.mp4',
      width: 1920,
      height: 1080,
      durationSec: 11,
      author: 'Test',
      license: 'Pexels',
    };

    const dummyThumb = async () => ({ mimeType: 'image/jpeg', data: Buffer.from('fake').toString('base64') });
    const dummyDownloader = async (cand: StockMediaCandidate) => ({
      relativePath: `media/videos/${cand.id}.mp4`,
      previewUrl: `/preview/${cand.id}.mp4`,
    });

    // Scene 1: sees pexelsCandAlreadyOnTimeline (filtered out!), pexelsCandA, pexelsCandB -> picks pexelsCandA
    const r1 = await resolveRemoteStockWithVisionOrConvert({
      sceneId: 'rem_s1',
      orderNumber: 1,
      title: 'Çöl Şafağı',
      era: 'M.Ö. 9600',
      durationSec: 10,
      matchedExcerpt: 'Güneş doğarken bozkır rüzgarı.',
      mediaKind: 'video',
      stockQueries: ['desert sunrise'],
      remoteCandidates: [pexelsCandAlreadyOnTimeline, pexelsCandA, pexelsCandB],
      usedMediaKeys: remoteUsedKeys,
      thumbnailFetcher: dummyThumb,
      downloader: dummyDownloader,
      llmInvoker: async () => ({
        modelUsed: 'mock-vision',
        text: JSON.stringify({ selectedId: 'pexels_v_998877', score: 9, reason: 'Uyumlu' }),
      }),
    });
    assert.equal(r1.outcome, 'downloaded');
    assert.equal(r1.primaryCandidate.id, 'pexels_v_998877');

    // Scene 2: given duplicate URL variant of 998877 + pexelsCandB -> 998877 MUST be blocked, picks pexelsCandB!
    const r2 = await resolveRemoteStockWithVisionOrConvert({
      sceneId: 'rem_s2',
      orderNumber: 2,
      title: 'Kireçtaşı Kanyonu',
      era: 'M.Ö. 9600',
      durationSec: 10,
      matchedExcerpt: 'Kireçtaşı tepeleri.',
      mediaKind: 'video',
      stockQueries: ['limestone canyon'],
      remoteCandidates: [pexelsCandADupUrl, pexelsCandB],
      usedMediaKeys: remoteUsedKeys,
      thumbnailFetcher: dummyThumb,
      downloader: dummyDownloader,
      llmInvoker: async () => ({
        modelUsed: 'mock-vision',
        text: JSON.stringify({ selectedId: 'pexels_v_554433', score: 9, reason: 'Uyumlu' }),
      }),
    });
    assert.equal(r2.outcome, 'downloaded');
    assert.equal(r2.primaryCandidate.id, 'pexels_v_554433');

    // Scene 3: pool exhausted (only already-used candidates remain) -> MUST convert to AI instead of reusing!
    const r3 = await resolveRemoteStockWithVisionOrConvert({
      sceneId: 'rem_s3',
      orderNumber: 3,
      title: 'Tükenmiş Havuz',
      era: 'M.Ö. 9600',
      durationSec: 10,
      matchedExcerpt: 'Aynı adaylar gelirse YZ üret.',
      mediaKind: 'video',
      stockQueries: ['desert'],
      remoteCandidates: [pexelsCandA, pexelsCandB],
      usedMediaKeys: remoteUsedKeys,
      thumbnailFetcher: dummyThumb,
      downloader: dummyDownloader,
      llmInvoker: async () => {
        throw new Error('LLM should not even be called when all candidates are already used!');
      },
    });
    assert.equal(r3.outcome, 'converted_to_ai', 'Exhausted pool must cleanly convert to unique AI image instead of duplicating');

    console.log('✓ Test 6 geçti: Global duble medya yasağı (arşiv + Pexels + timeline.json) & sıkı küratör zırhı');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runAll() {
  test1_CleanPhotoFramesAndZeroMathRandom();
  test2_SkyBirdsGuard();
  test3_KineticSubtitlesAbbreviations();
  test4_TurkishNumbersAndMetaClosingFilter();
  test5_DateRegexFix();
  await test6_GlobalDuplicateMediaBanAndCuratorRules();
  console.log('\nALL v4.0-A POLISH & DEDUP TESTS PASSED (OK)');
}

runAll().catch((err) => {
  console.error('v4.0-A TEST FAILED:', err);
  process.exit(1);
});
