/**
 * Belgesel Stüdyosu v5.0.0 — İzole 0-LLM TypeScript Doğrulama Paketi
 *
 * Kapsam:
 *  1. Zero-Click Safe Auto-Heal & Noise-Free Audit:
 *     - custom_html 3D yamulma / blur / erken opacity:0 / safe-box otomatik onarılır (`brand_intro.html` DOKUNULMAZ)
 *     - Görselle çelişen SFX temizlenir & eksik fiziksel SFX otomatik atanır
 *     - `sfxLocked: true` sahne ASLA ezilmez
 *     - Konuşma-ortası bölüm kesimi otomatik sessizlik vadisine hizalanır
 *     - Kör medya takası (`archive auto-swap`) ASLA tetiklenmez (görsel değişim `needsHumanReview`'a gider)
 *     - 1-Click `revertQualityAuditBatchFix` tüm otomatik iyileştirmeleri (HTML + SFX + bölüm kesimi) birebir geri alır
 *     - `filterNoiseIssuesForDirectorReport` kozmetik/otomatik çözülmüş uyarıları süzüp yalnızca gerçek yönetmen kararlarını bırakır
 *  2. 0-LLM Olasılıksal Ön-Plan Risk Motoru (`preFlightPlanScorer.ts`):
 *     - `< 2.5s` flaş sahne komşu sahneyle birleştirilir (0 flaş kesim)
 *     - AI promptundan yazı-üreten riskli ifadeler (`parchment with readable words`, `text saying`, `label`, `inscription text`) temizlenir + `strictly no text, no letters, no watermark` kilidi eklenir
 *     - Düşük stok eşleşme olasılıklı (`< 0.78`) özgün mekan/dönem sahnesi doğrudan `ai_image` olarak yönlendirilir
 *     - Arka arkaya `4+` statik/aynı kamera hareketi serisi otomatik çeşitlendirilir
 *     - `atmosphereTag`/`atmosphereFx` + `sfx` atomik olarak hizalanır (`sfxLocked: true` korunur)
 *  3. Otomatik SFX Yaşam Döngüsü & Taktil Apple Buton Netliği + Riskli Buton Temizliği Doğrulaması
 *  4. Kılavuz & Anayasa Koruma Kalkanı (`0 CDN`, `>=9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.0.0`,
 *     `allowFlashFallback: false`, `BRAND_INTRO_CACHE_VERSION = 'v4.8.2'`, harness 02/03 bütçesi).
 *
 * Yalnızca `os.tmpdir()` içinde çalışır, 0 canlı LLM çağrısı yapar ve `finally` bloğunda temizlenir.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  autoFixSafeQualityAuditIssues,
  filterNoiseIssuesForDirectorReport,
  revertQualityAuditBatchFix,
  runQualityAudit,
  runZeroClickSafeAutoHeal,
  type AuditTimelineDocument,
  type QaLibraryItemLike,
  type QualityAuditIssue,
} from '../server/qualityAuditor.ts';
import {
  PREFLIGHT_MIN_SCENE_DURATION_SEC,
  PREFLIGHT_NO_TEXT_LOCK_SUFFIX,
  scoreAndNormalizeScenePlan,
  type PreFlightSceneInput,
} from '../server/preFlightPlanScorer.ts';
import {
  autoSyncSceneAudioVisualSfx,
  autoSyncSingleSceneSfx,
  type SfxMatchableScene,
} from '../src/utils/sfxMatcher.ts';
import {
  clearHarnessCache,
  getHarnessStats,
  loadHarness,
} from '../server/harnessLoader.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const GUIDE_HTML = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
const SERVER_TS = path.join(REPO_ROOT, 'belgeselci', 'server.ts');

async function test1_ZeroClickSafeAutoHealNoBlindSwapAndNoiseFree(tmpRoot: string): Promise<void> {
  const projDir = path.join(tmpRoot, 'proj_v500_autoheal');
  const libDir = path.join(tmpRoot, 'mock_lib');
  await fs.mkdir(path.join(projDir, 'motion'), { recursive: true });
  await fs.mkdir(path.join(projDir, 'media', 'images'), { recursive: true });
  await fs.mkdir(libDir, { recursive: true });

  // Scene 0: custom_html with 3D warp, blur, early opacity:0 exit
  const warpedHtml = `<!doctype html>
<html>
<head>
  <style>
    .stage { transform: perspective(900px) rotateY(14deg) skewX(6deg); filter: blur(8px); }
    .card { opacity: 1; }
  </style>
</head>
<body>
  <div class="stage"><div class="card"><h1>UGARİT TABLETLERİ</h1></div></div>
  <script>
    window.setTime = function(t, d) {
      if (t > d - 1.5) document.querySelector('.card').style.opacity = 0;
    };
  </script>
</body>
</html>`;
  const htmlRel = 'motion/scene_01.html';
  await fs.writeFile(path.join(projDir, htmlRel), warpedHtml, 'utf-8');

  // Protected brand_intro.html MUST NEVER be modified
  const brandIntroHtml = `<!doctype html><html><head><style>.logo{transform:perspective(800px) rotateY(5deg);}</style></head><body><div class="brand-intro">BRAND INTRO</div><script>window.setTime=function(){};</script></body></html>`;
  const brandRel = 'motion/brand_intro.html';
  await fs.writeFile(path.join(projDir, brandRel), brandIntroHtml, 'utf-8');

  // Dummy image files
  const dryImgRel = 'media/images/dry_boatmaker.jpg';
  const stormImgRel = 'media/images/storm_baal.jpg';
  const lockedImgRel = 'media/images/locked_statue.jpg';
  const validJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
  await fs.writeFile(path.join(projDir, dryImgRel), validJpg);
  await fs.writeFile(path.join(projDir, stormImgRel), validJpg);
  await fs.writeFile(path.join(projDir, lockedImgRel), validJpg);

  // High-confidence library candidate that MUST NEVER trigger blind archive auto-swap in v5.0.0
  const libFile = path.join(libDir, 'neolitik_insanlar_tapinak_isbirligi.jpg');
  await fs.writeFile(libFile, validJpg);
  const libraryItems: QaLibraryItemLike[] = [
    {
      id: 'lib_high_v5',
      filename: 'neolitik_insanlar_tapinak_isbirligi.jpg',
      filePath: libFile,
      mediaKind: 'image',
      orientation: 'landscape',
      qualityDecision: 'keep',
      titleTr: 'Neolitik insanlar tapınak sütunlarını iş birliği ile taşıyor',
      era: 'Neolitik Çağ Anadolu',
      tagsTr: ['neolitik', 'insan', 'topluluk', 'tapınak', 'iş birliği', 'sütun'],
    },
  ];

  // Timeline with:
  // - Scene 0: custom_html (warped/blurred)
  // - Scene 1: brand_intro (protected!)
  // - Scene 2: dry boatmaker with contradictory rain SFX (NOT locked -> auto-cleared!)
  // - Scene 3: storm/lightning scene with NO SFX (NOT locked -> auto-assigned!)
  // - Scene 4: dry museum statue with custom fire SFX AND sfxLocked: true (MUST NOT BE TOUCHED!)
  // - Scene 5: Chapter 2 start at 42.30s right in the middle of a spoken word [42.0..42.8],
  //            with a real silence valley between 40.5 and 42.0 (mid ~41.25s) -> auto-snapped!
  const timelineDoc: AuditTimelineDocument = {
    projectTitle: 'Baal ve Antik Kenan Belgeseli',
    chapterTitles: [
      { title: 'Giriş', startSec: 0 },
      { title: 'Bölüm 2: Fırtına Tanrısı Baal', startSec: 42.3 },
    ],
    transcriptSegments: [
      {
        startSec: 36.0,
        endSec: 40.2,
        text: 'Antik kentte ticaret sürüyordu.',
        words: [
          { word: 'Antik', start: 36.0, end: 37.0 },
          { word: 'kentte', start: 37.1, end: 38.2 },
          { word: 'ticaret', start: 38.3, end: 39.2 },
          { word: 'sürüyordu.', start: 39.3, end: 40.2 },
        ],
      },
      {
        startSec: 42.0,
        endSec: 46.0,
        text: 'Fırtına bulutları dağın zirvesini sardı.',
        words: [
          { word: 'Fırtına', start: 42.0, end: 42.85 },
          { word: 'bulutları', start: 42.9, end: 43.8 },
          { word: 'dağın', start: 43.9, end: 44.5 },
          { word: 'zirvesini', start: 44.6, end: 45.3 },
          { word: 'sardı.', start: 45.4, end: 46.0 },
        ],
      },
    ],
    scenes: [
      {
        orderNumber: 1,
        cleanTitle: 'Ugarit Tabletleri',
        mediaType: 'motion_graphic',
        startSec: 0,
        endSec: 10,
        durationSec: 10,
        motionSpec: { template: 'custom_html', customHtmlPath: htmlRel },
      },
      {
        orderNumber: 2,
        cleanTitle: 'Brand Intro',
        mediaType: 'motion_graphic',
        startSec: 10,
        endSec: 15,
        durationSec: 5,
        motionSpec: { template: 'brand_intro', customHtmlPath: brandRel },
      },
      {
        orderNumber: 3,
        cleanTitle: 'Kayık Ustası Atölyesi',
        mediaType: 'ai_image',
        filename: dryImgRel,
        startSec: 15,
        endSec: 25,
        durationSec: 10,
        imagePrompt: 'dry indoor wooden boatmaker workshop sunlit craft tools',
        customSfx: { path: 'events/rain_heavy_loop.mp3', label: 'rain_heavy_loop.mp3', volumeDb: -18 },
      },
      {
        orderNumber: 4,
        cleanTitle: 'Zirvede Şimşek Fırtınası',
        mediaType: 'ai_image',
        filename: stormImgRel,
        startSec: 25,
        endSec: 35,
        durationSec: 10,
        atmosphereFx: 'atmo_v495_lightning_subtle',
        imagePrompt: 'dramatic thunderstorm with bright lightning bolts over mountain peak',
      },
      {
        orderNumber: 5,
        cleanTitle: 'Kilitli Müze Heykeli',
        mediaType: 'ai_image',
        filename: lockedImgRel,
        startSec: 35,
        endSec: 42.3,
        durationSec: 7.3,
        imagePrompt: 'ancient bronze museum statue on stone pedestal',
        sfxLocked: true,
        customSfx: { path: 'events/fire_crackle_loop.mp3', label: 'fire_crackle_loop.mp3', volumeDb: -16 },
      },
      {
        orderNumber: 6,
        cleanTitle: 'Bölüm 2: Fırtına Tanrısı Baal',
        mediaType: 'ai_image',
        filename: stormImgRel,
        startSec: 42.3,
        endSec: 52.0,
        durationSec: 9.7,
        isChapterStart: true,
        chapterTitle: 'Bölüm 2: Fırtına Tanrısı Baal',
        imagePrompt: 'ancient limestone temple terrace under clear dusk sky',
      },
    ],
  };

  const timelinePath = path.join(projDir, 'timeline.json');
  await fs.writeFile(timelinePath, JSON.stringify(timelineDoc, null, 2), 'utf-8');

  // 1A) Run local audit -> Zero-Click Safe Auto-Heal MUST run silently automatically!
  const report = await runQualityAudit({
    projectDir: projDir,
    projectSlug: 'proj_v500_autoheal',
    localOnly: true,
    checkRenderedOutputMp4: false,
  });

  assert.ok(report.autoHeal, 'Report must carry Zero-Click Safe Auto-Heal summary');
  assert.equal(report.autoHeal!.htmlCount, 1, 'Scene 0 warped HTML must be auto-healed');
  assert.equal(report.autoHeal!.sfxCount, 2, 'Scene 2 contradictory SFX + Scene 3 missing SFX must be auto-healed');
  assert.equal(report.autoHeal!.chapterCutCount, 1, 'Scene 5 mid-word chapter cut must be auto-snapped to silence');
  assert.equal(report.autoHeal!.skippedLockedSfxCount, 1, 'Scene 4 sfxLocked:true must be skipped');
  assert.equal(report.autoHeal!.healedCount, 4);
  assert.ok(report.autoHeal!.summaryTr.includes('✅ 4 teknik detay otomatik iyileştirildi'));

  // Verify Scene 0 HTML was sharpened, brand_intro.html untouched
  const healedHtml0 = await fs.readFile(path.join(projDir, htmlRel), 'utf-8');
  assert.notEqual(healedHtml0, warpedHtml, 'Scene 0 HTML must be transformed by rethemeAndSharpenCustomHtml');
  assert.ok(healedHtml0.includes('v498') || healedHtml0.includes('blur(0px)'), 'Scene 0 HTML must be flattened/sharpened');
  const brandHtmlAfter = await fs.readFile(path.join(projDir, brandRel), 'utf-8');
  assert.equal(brandHtmlAfter, brandIntroHtml, 'brand_intro.html MUST remain 100% untouched');

  // Verify healed timeline.json mutations
  const tlAfter = JSON.parse(await fs.readFile(timelinePath, 'utf-8')) as AuditTimelineDocument;
  assert.equal(tlAfter.scenes![2].customSfx, undefined, 'Scene 2 contradictory rain SFX must be cleared');
  assert.equal(tlAfter.scenes![2].muteAutoSfx, true, 'Scene 2 must be auto-muted after clearing contradictory SFX');
  assert.ok(
    tlAfter.scenes![3].customSfx?.path?.includes('thunder_crack_rumble.mp3'),
    'Scene 3 lightning scene must auto-receive thunder_crack_rumble.mp3'
  );
  assert.equal(
    tlAfter.scenes![4].customSfx?.path,
    'events/fire_crackle_loop.mp3',
    'Scene 4 sfxLocked:true MUST NEVER be overwritten!'
  );
  assert.equal(tlAfter.scenes![4].sfxLocked, true, 'Scene 4 sfxLocked flag must remain true');
  assert.ok(
    (tlAfter.scenes![5].startSec ?? 99) < 42.1,
    `Scene 5 chapter cut must snap into silence valley (<42.1s), got ${tlAfter.scenes![5].startSec}`
  );
  assert.equal(
    tlAfter.chapterTitles![1].startSec,
    tlAfter.scenes![5].startSec,
    'chapterTitles[1].startSec must stay synced with snapped scene 5 startSec'
  );

  // 1B) Verify ZERO blind archive media auto-swap in autoFixSafeQualityAuditIssues
  const noBlindSwapRes = await autoFixSafeQualityAuditIssues({
    projectDir: projDir,
    projectSlug: 'proj_v500_autoheal',
    issues: [
      {
        id: 'iss_visual_swap_test',
        sceneIndex: 2,
        orderNumber: 3,
        severity: 'warning',
        category: 'low_relevance',
        visualObservation: 'Görsel anlatımla zayıf eşleşiyor.',
        evidence: 'Düşük alaka',
        fixHint: 'Görseli yönetmen değiştirsin.',
        source: 'vision',
      },
    ],
    localLibraryItems: libraryItems,
  });
  assert.equal(noBlindSwapRes.fixedCount, 0, 'Blind archive auto-swap MUST NOT trigger (fixedCount=0)');
  assert.equal(noBlindSwapRes.needsHumanReview.length, 1, 'Visual issue must go strictly to needsHumanReview');
  const tlAfterNoSwap = JSON.parse(await fs.readFile(timelinePath, 'utf-8')) as AuditTimelineDocument;
  assert.equal(tlAfterNoSwap.scenes![2].filename, dryImgRel, 'User scene image filename MUST NEVER be swapped blindly');

  // 1C) 1-Click Atomic Revert MUST restore HTML + SFX + chapter cut verbatim!
  const revertRes = await revertQualityAuditBatchFix({
    projectDir: projDir,
    projectSlug: 'proj_v500_autoheal',
    batchId: report.autoHeal!.batchId,
    previousSnapshots: report.autoHeal!.previousSnapshots,
  });
  assert.equal(revertRes.revertedCount, 4, 'All 4 auto-healed actions must revert cleanly');

  const htmlAfterRevert = await fs.readFile(path.join(projDir, htmlRel), 'utf-8');
  assert.equal(htmlAfterRevert, warpedHtml, 'Reverted Scene 0 HTML must match original byte-for-byte');
  const tlAfterRevert = JSON.parse(await fs.readFile(timelinePath, 'utf-8')) as AuditTimelineDocument;
  assert.equal(
    tlAfterRevert.scenes![2].customSfx?.path,
    'events/rain_heavy_loop.mp3',
    'Reverted Scene 2 SFX must match original'
  );
  assert.equal(tlAfterRevert.scenes![3].customSfx, undefined, 'Reverted Scene 3 SFX must match original (empty)');
  assert.equal(tlAfterRevert.scenes![5].startSec, 42.3, 'Reverted Scene 5 chapter cut must restore 42.3s');
  assert.equal(tlAfterRevert.chapterTitles![1].startSec, 42.3, 'Reverted chapterTitles[1] must restore 42.3s');

  // 1D) Noise-Free Director Report Filter suppresses cosmetic & auto-healed warnings, keeps real director issues
  const mixedIssues: QualityAuditIssue[] = [
    {
      id: 'cosmetic_1',
      sceneIndex: 2,
      severity: 'warning',
      category: 'visual_defect',
      visualObservation: 'Görselin renk tonu biraz sıcak, kontrast biraz artırılabilir.',
      evidence: 'Estetik öneri: daha canlı olabilir.',
      fixHint: 'Küçük görsel tercih olarak renk ayarı yapılabilir.',
      source: 'vision',
    },
    {
      id: 'stale_1',
      sceneIndex: 0,
      severity: 'warning',
      category: 'stale_animation',
      visualObservation: 'Animasyon bayat.',
      evidence: 'needsRerender=true',
      fixHint: 'Yeniden render et.',
      source: 'local',
    },
    {
      id: 'healed_ch_1',
      sceneIndex: 5,
      severity: 'warning',
      category: 'visual_defect',
      issueCode: 'chapter_cut_mid_word',
      visualObservation: 'Bölüm kesimi konuşma ortasında.',
      evidence: 'Kelime ortası kesim',
      fixHint: 'Sessizliğe hizala',
      source: 'deterministic',
    },
    {
      id: 'real_dead_frame',
      sceneIndex: 1,
      severity: 'critical',
      category: 'visual_defect',
      visualObservation: 'Sahne sonunda 2.1 saniye boş/ölü ekran ve siyah çerçeveli küçülme var.',
      evidence: 'Ölü kare tespiti',
      fixHint: 'Animasyonu kontrol et.',
      source: 'vision',
    },
    {
      id: 'real_garbled_text',
      sceneIndex: 3,
      severity: 'critical',
      category: 'turkish_text',
      visualObservation: 'Görselde bozuk AI yazısı ("bitlim") görünüyor.',
      evidence: 'Garbled text',
      fixHint: 'Yazısız yeni görsel üretin.',
      source: 'vision',
    },
    {
      id: 'real_anachronism',
      sceneIndex: 4,
      severity: 'high',
      category: 'anachronism',
      visualObservation: 'Antik Kenan sahnesinde modern asfalt yol ve otomobil görünüyor.',
      evidence: 'Dönem anakronizmi',
      fixHint: 'Dönem uyumlu görselle değiştirin.',
      source: 'vision',
    },
  ];
  const filtered = filterNoiseIssuesForDirectorReport({
    issues: mixedIssues,
    autoHealedKeys: new Set(['5:chapter_cut']),
  });
  assert.equal(filtered.suppressedCount, 3, 'Cosmetic, stale_animation, and auto-healed chapter cut must be suppressed');
  assert.deepEqual(
    filtered.kept.map((i) => i.id),
    ['real_dead_frame', 'real_garbled_text', 'real_anachronism'],
    'Only genuine director-decision issues must survive noise filtering'
  );

  // Verify standalone runZeroClickSafeAutoHeal returns clean summary on already-clean project
  const cleanDir = path.join(tmpRoot, 'proj_clean_noop');
  await fs.mkdir(cleanDir, { recursive: true });
  await fs.writeFile(
    path.join(cleanDir, 'timeline.json'),
    JSON.stringify({ scenes: [{ orderNumber: 1, cleanTitle: 'Temiz', mediaType: 'ai_image', durationSec: 8 }] }),
    'utf-8'
  );
  const noopHeal = await runZeroClickSafeAutoHeal({ projectDir: cleanDir, projectSlug: 'proj_clean_noop' });
  assert.equal(noopHeal.healedCount, 0);

  console.log('✓ Test 1 geçti: Zero-Click Safe Auto-Heal (HTML + SFX + Bölüm Hiza), brand_intro & sfxLocked koruması, 0 kör medya takası, 1-click revert ve Sıfır-Gürültü QA filtresi');
}

async function test2_PreFlightProbabilisticPlanScorer(): Promise<void> {
  const riskyPlan: PreFlightSceneInput[] = [
    // Scene 1: Normal 6s scene
    {
      orderNumber: 1,
      title: 'Ugarit Antik Kenti',
      era: 'M.Ö. 1400',
      startSec: 0,
      endSec: 6.0,
      durationSec: 6.0,
      mediaType: 'ai_image',
      cameraMotion: 'zoom_in',
      imagePrompt: 'ancient parchment with readable words and label saying Ugarit inscription text',
      transcriptSnippet: 'Ugarit antik kentinde kazılar başladı.',
    },
    // Scene 2: < 2.5s FLASH CUT -> MUST be merged into Scene 1!
    {
      orderNumber: 2,
      title: 'Kısa Flaş Sahne',
      era: 'M.Ö. 1400',
      startSec: 6.0,
      endSec: 7.2,
      durationSec: 1.2,
      mediaType: 'ai_image',
      cameraMotion: 'zoom_in',
      imagePrompt: 'stone corridor',
      transcriptSnippet: 'Hemen ardından tabletler bulundu.',
    },
    // Scene 3: Low-probability bespoke stock (Bohemian Grove 12m owl) -> MUST reroute to ai_image!
    {
      orderNumber: 3,
      title: 'Bohemian Grove 12m Baykuş Heykeli',
      era: 'Modern',
      startSec: 7.2,
      endSec: 15.2,
      durationSec: 8.0,
      mediaType: 'stock_video',
      stockQueries: ['bohemian grove giant concrete owl statue'],
      cameraMotion: 'zoom_in',
      transcriptSnippet: 'Bohemian Grove ormanındaki dev baykuş anıtı.',
    },
    // Scene 4: Static monotony #3 (same zoom_in) + contradictory rain SFX on dry boatmaker
    {
      orderNumber: 4,
      title: 'Marangoz Atölyesi',
      era: 'Antik',
      startSec: 15.2,
      endSec: 23.2,
      durationSec: 8.0,
      mediaType: 'ai_image',
      cameraMotion: 'zoom_in',
      imagePrompt: 'dry sunlit wooden boatmaker workshop',
      atmosphereTag: 'rain',
      sfx: 'rain_heavy_loop.mp3',
    },
    // Scene 5: Static monotony #4 (4th consecutive static zoom_in!) -> MUST diversify cameraMotion!
    {
      orderNumber: 5,
      title: 'Zirvede Şimşek Fırtınası',
      era: 'M.Ö. 1400',
      startSec: 23.2,
      endSec: 31.2,
      durationSec: 8.0,
      mediaType: 'ai_image',
      cameraMotion: 'zoom_in',
      atmosphereFx: 'atmo_v495_lightning_subtle',
      imagePrompt: 'dramatic thunderstorm lightning over Mount Saphon peak',
    },
    // Scene 6: Generic nature stock B-Roll (high match probability >= 0.78) -> stays stock_video!
    {
      orderNumber: 6,
      title: 'Akdeniz Dalgaları',
      era: 'Genel',
      startSec: 31.2,
      endSec: 39.2,
      durationSec: 8.0,
      mediaType: 'stock_video',
      stockQueries: ['ocean waves mediterranean coast aerial'],
      imagePrompt: 'ocean waves crashing on mediterranean coast at sunset',
    },
  ];

  const res = scoreAndNormalizeScenePlan(riskyPlan, {
    projectContext: 'Baal ve Antik Kenan Belgeseli',
  });

  // 1) Flash cut merged -> 6 scenes became 5 scenes, ALL >= 2.5s
  assert.equal(res.summary.mergedFlashCuts, 1, 'Expected 1 <2.5s flash cut to be merged');
  assert.equal(res.scenes.length, 5, 'Merged plan must have 5 scenes');
  for (const sc of res.scenes) {
    assert.ok(
      (sc.durationSec ?? 0) >= PREFLIGHT_MIN_SCENE_DURATION_SEC,
      `Every output scene must have duration >= ${PREFLIGHT_MIN_SCENE_DURATION_SEC}s, got ${sc.durationSec}`
    );
  }
  assert.equal(res.scenes[0].durationSec, 7.2, 'Scene 1 must absorb 1.2s flash cut -> 7.2s');
  assert.ok(
    res.scenes[0].transcriptSnippet?.includes('tabletler bulundu'),
    'Merged scene must preserve flash-cut transcript snippet'
  );

  // 2) AI text-gibberish scrubbed + no-text lock appended
  assert.ok(res.summary.scrubbedAiTextPrompts >= 1, 'Risky AI text prompts must be scrubbed');
  const cleanedPrompt0 = String(res.scenes[0].imagePrompt || '');
  assert.ok(!/parchment with readable words/i.test(cleanedPrompt0), 'Risky readable words phrase must be removed');
  assert.ok(!/inscription text/i.test(cleanedPrompt0), 'Risky inscription text phrase must be removed');
  assert.ok(
    cleanedPrompt0.includes(PREFLIGHT_NO_TEXT_LOCK_SUFFIX),
    'Cleaned AI prompt must include strictly no text, no letters, no watermark lock'
  );

  // 3) Low-probability bespoke stock rerouted directly to ai_image, while generic ocean waves stays stock_video
  assert.equal(res.summary.reroutedStockToAiImage, 1);
  assert.equal(res.scenes[1].mediaType, 'ai_image', 'Bohemian Grove bespoke scene must reroute from stock_video to ai_image');
  assert.equal(res.scenes[4].mediaType, 'stock_video', 'Generic ocean waves B-Roll (>=0.78) must remain stock_video');

  // 4) 4+ consecutive static monotony broken with diverse retention camera motion
  assert.ok(res.summary.diversifiedCameraMotions >= 1, '4+ static zoom_in monotony must trigger camera diversification');
  assert.notEqual(
    res.scenes[3].cameraMotion,
    'zoom_in',
    `4th static scene must switch away from monotonous zoom_in, got ${res.scenes[3].cameraMotion}`
  );

  // 5) Atomic Audio-Visual SFX alignment
  assert.ok(res.summary.alignedAudioVisualSfx >= 2, 'Both contradictory dry SFX and missing lightning SFX must align');
  assert.equal(res.scenes[2].sfx, undefined, 'Contradictory rain SFX on dry boatmaker must be cleared');
  assert.equal(res.scenes[2].atmosphereTag, 'none');
  assert.ok(
    res.scenes[3].customSfx?.path?.includes('thunder_crack_rumble.mp3'),
    'Lightning scene must atomically receive thunder_crack_rumble.mp3'
  );

  console.log(
    `✓ Test 2 geçti: 0-LLM Ön-Plan Risk Motoru (flaş=${res.summary.mergedFlashCuts}, yazıKilit=${res.summary.scrubbedAiTextPrompts}, stok→AI=${res.summary.reroutedStockToAiImage}, ritim=${res.summary.diversifiedCameraMotions}, SFX=${res.summary.alignedAudioVisualSfx})`
  );
}

async function test3_AutoSfxLifecycleAndTactileUiClarity(): Promise<void> {
  // 3a) Auto-SFX lifecycle respects sfxLocked:true and updates automatically on visual/atmosphere changes
  const scenes: SfxMatchableScene[] = [
    {
      id: 's1',
      orderNumber: 1,
      startSec: 0,
      durationSec: 8,
      imagePrompt: 'dry sunlit stone statue in museum',
      customSfx: { path: 'events/rain_heavy_loop.mp3', label: 'rain_heavy_loop.mp3', volumeDb: -18 },
    },
    {
      id: 's2',
      orderNumber: 2,
      startSec: 8,
      durationSec: 8,
      imagePrompt: 'dry sunlit stone statue in museum',
      sfxLocked: true,
      customSfx: { path: 'events/rain_heavy_loop.mp3', label: 'rain_heavy_loop.mp3', volumeDb: -18 },
    },
    {
      id: 's3',
      orderNumber: 3,
      startSec: 16,
      durationSec: 8,
      atmosphereTag: 'fire',
      imagePrompt: 'blazing temple torches and fire embers at night',
    },
  ];
  const syncRes = autoSyncSceneAudioVisualSfx(scenes);
  assert.equal(syncRes.changedCount, 2);
  assert.deepEqual(syncRes.skippedLockedIndices, [1]);
  assert.equal(syncRes.scenes[0].customSfx, undefined);
  assert.equal(syncRes.scenes[0].muteAutoSfx, true);
  assert.equal(syncRes.scenes[1].customSfx?.path, 'events/rain_heavy_loop.mp3', 'sfxLocked scene must stay untouched');
  assert.ok(syncRes.scenes[2].customSfx?.path?.includes('fire_crackle_loop.mp3'));

  // Unlocked scene changing from dry (auto-muted) -> storm automatically unmutes & assigns thunder SFX
  const changedVisual = autoSyncSingleSceneSfx({
    ...syncRes.scenes[0],
    atmosphereFx: 'atmo_v495_lightning_subtle',
    imagePrompt: 'stormy sky with lightning bolt',
  });
  assert.equal(changedVisual.changed, true);
  assert.equal(changedVisual.scene.muteAutoSfx, false);
  assert.ok(changedVisual.scene.customSfx?.path?.includes('thunder_crack_rumble.mp3'));

  // 3b) QualityAuditModal.tsx must NOT contain risky blind swap or confusing per-card fix buttons
  const qaModalSrc = await fs.readFile(
    path.join(REPO_ROOT, 'belgeselci', 'src', 'components', 'QualityAuditModal.tsx'),
    'utf-8'
  );
  assert.ok(!qaModalSrc.includes('Temiz Aday Öner'), 'Risky Temiz Aday Öner button must be removed');
  assert.ok(!qaModalSrc.includes('%75+ güvenli temiz arşiv adayı'), 'Blind archive swap UI copy must be removed');
  assert.ok(qaModalSrc.includes('teknik detay otomatik iyileştirildi'), 'Quiet green auto-heal strip must exist');
  assert.ok(qaModalSrc.includes('↩️ Geri Al'), '1-click Geri Al safety button must exist');
  assert.ok(qaModalSrc.includes('Sahneye Git') && qaModalSrc.includes('Çözüldü / Yoksay'));

  // 3c) Tactile Apple chip buttons present across all 7 UI target components, zero naked underline buttons
  const uiFiles = [
    'TopBar.tsx',
    'Step1Upload.tsx',
    'Step2Timeline.tsx',
    'Step3Export.tsx',
    'QualityAuditModal.tsx',
    'MotionEditorDrawer.tsx',
    'StockMediaPickerDrawer.tsx',
  ];
  for (const fname of uiFiles) {
    const src = await fs.readFile(
      path.join(REPO_ROOT, 'belgeselci', 'src', 'components', fname),
      'utf-8'
    );
    assert.ok(
      src.includes('border-white/[0.14]') && src.includes('active:scale-[0.98]'),
      `${fname} must include tactile Apple chip button styling`
    );
  }

  console.log('✓ Test 3 geçti: Oto-SFX yaşam döngüsü + sfxLocked koruması + QualityAuditModal temizliği + 7 bileşende Taktil Apple Buton netliği');
}

async function test4_GuideHarnessesAndConstitutionShield(): Promise<void> {
  // 4a) Guide HTML checks (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v5.0.0)
  const guideHtml = await fs.readFile(GUIDE_HTML, 'utf-8');
  assert.ok(!/https?:\/\/(?:cdn\.|unpkg\.com|cdnjs\.|fonts\.googleapis\.com)/i.test(guideHtml), 'Guide must have 0 CDN references');
  const svgMatches = guideHtml.match(/<svg\b/gi) || [];
  assert.ok(svgMatches.length >= 9, `Guide must contain >= 9 inline <svg>, got ${svgMatches.length}`);
  assert.ok(guideHtml.includes('v4.8.2'), 'Guide must preserve v4.8.2');
  assert.ok(guideHtml.includes('(00:23)'), 'Guide must preserve (00:23)');
  assert.ok(guideHtml.includes('v4.9.9'), 'Guide must preserve v4.9.9 history');
  assert.ok(guideHtml.includes('v5.0.0'), 'Guide must include v5.0.0 release notes');

  // 4b) Constitution invariants in server.ts
  const serverSrc = await fs.readFile(SERVER_TS, 'utf-8');
  assert.ok(
    serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
    "BRAND_INTRO_CACHE_VERSION = 'v4.8.2' must be preserved"
  );
  assert.ok(
    serverSrc.includes('allowFlashFallback: false'),
    'allowFlashFallback: false must be preserved'
  );
  assert.ok(
    serverSrc.includes('scoreAndNormalizeScenePlan('),
    'server.ts must integrate 0-LLM preFlightPlanScorer in scene planning'
  );
  assert.ok(
    serverSrc.includes('runZeroClickSafeAutoHeal('),
    'server.ts must integrate Zero-Click Safe Auto-Heal before final export'
  );

  // 4c) Harnesses 02 & 03 v5.0.0 probabilistic pre-flight discipline & token budget
  clearHarnessCache();
  const h02 = loadHarness('scene_planner');
  const h03 = loadHarness('curator', { MIN_SCORE: '8' });
  const stats = getHarnessStats();
  assert.ok(h02.includes('v5.0.0') && h02.includes('2.5 sn') && h02.includes('0.78'));
  assert.ok(h03.includes('v5.0.0') && h03.includes('0.78'));
  assert.ok(stats.totalEstimatedTokens <= 7800, `Total harness token budget exceeded: ${stats.totalEstimatedTokens}`);

  console.log(
    `✓ Test 4 geçti: Kılavuz & Anayasa koruma (0 CDN, ${svgMatches.length} inline <svg>, v4.8.2, (00:23), v5.0.0, allowFlashFallback:false, harness=${stats.totalEstimatedTokens}t)`
  );
}

async function main(): Promise<void> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'belgesel_v500_test_'));
  try {
    await test1_ZeroClickSafeAutoHealNoBlindSwapAndNoiseFree(tmpRoot);
    await test2_PreFlightProbabilisticPlanScorer();
    await test3_AutoSfxLifecycleAndTactileUiClarity();
    await test4_GuideHarnessesAndConstitutionShield();
    console.log('\n✅ TÜM v5.0.0 TYPESCRIPT TESTLERİ BAŞARIYLA GEÇTİ (0 canlı LLM, %100 izole).');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ v5.0.0 test hatası:', err);
  process.exit(1);
});
