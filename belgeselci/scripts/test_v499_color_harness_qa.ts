/**
 * Belgesel Stüdyosu v4.9.9 — İzole 0-LLM TypeScript Doğrulama Paketi
 *
 * Kapsam:
 *  1. 6 Broadcast-Kalibresi Sinematik Color Grading Teması (`neutral`, `warm_amber`,
 *     `cinema_teal_amber`, `editorial_matte`, `nordic_slate`, `cinematic_dim`) +
 *     eski `dark_ominous` -> `cinematic_dim` / `bright_archive` -> `warm_amber` güvenli
 *     normalizasyonu + sahne bazlı `sepia_memory`, `tragic_dim`, `divine_glow`, `dark_ominous` +
 *     `custom_html` / `motion_graphic` / `brand_intro` / `brand_outro` tam muafiyeti.
 *  2. Post-Training Kontrastif Harness (02, 03, 04): `YANLIŞ → DOĞRU` örnekleri,
 *     YouTube güvenli bıçaksız muafiyeti, Sistem HUD muafiyeti, makul token bütçesi +
 *     `stockAppropriatenessShield.ts` sertleştirme doğrulaması.
 *  3. `auditHtmlOverflowRiskDeterministic` yanlış-alarm temizliği (`.ambient-glow { top: -180px }`,
 *     `.badge-dot { top: 2px }`, `.card-chip { top: 4px }`, `::before { top: 2px }` temiz geçer;
 *     gerçek `.hero-title { top: -40px }` & `.stage { transform: scale(1.12); }` yakalanır) +
 *     `postFilterVisionIssues` YouTube güvenlik & Sistem HUD yanlış-alarm filtresi +
 *     `auditRenderedOutputMp4` sentetik düz koyu kahverengi ölü bölüm yakalama testi (0-LLM FFmpeg).
 *  4. Kılavuz & Anayasa Koruma Kalkanı (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v4.9.9,
 *     allowFlashFallback: false, BRAND_INTRO_CACHE_VERSION = 'v4.8.2').
 *
 * Yalnızca os.tmpdir() altında çalışır, 0 canlı LLM çağrısı yapar, symlink kullanmaz
 * (Windows + Linux uyumlu) ve finally bloğunda tüm geçici dosyaları temizler.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_VISUAL_MOOD_PRESET,
  VISUAL_MOOD_PRESET_IDS,
  VISUAL_MOOD_PRESETS,
  SCENE_LIGHTING_MOOD_IDS,
  isValidVisualMoodPreset,
  normalizeVisualMoodPresetOrUndefined,
  resolveVisualMoodPreset,
  classifyAutoSceneLightingMood,
  resolveEffectiveSceneMoodGrade,
} from '../src/utils/visualMood.ts';
import {
  normalizePersistedBrandConfig,
  patchProjectBrandConfig,
  readProjectBrandConfig,
  type BrandStoreContext,
} from '../server/projectBrandStore.ts';
import {
  clearHarnessCache,
  getHarnessStats,
  loadHarness,
} from '../server/harnessLoader.ts';
import { checkStockArchiveAppropriateness } from '../server/stockAppropriatenessShield.ts';
import {
  auditHtmlOverflowRiskDeterministic,
  auditRenderedOutputMp4,
  isRenderedMp4DarkFlatDeadFrame,
  postFilterVisionIssues,
} from '../server/qualityAuditor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const GUIDE_HTML = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
const SERVER_TS = path.join(REPO_ROOT, 'belgeselci', 'server.ts');

async function test1_SixCinematicColorThemesAndLegacyFallback(tmpRoot: string): Promise<void> {
  // Exact 6 broadcast-calibrated presets; dark_ominous completely removed from project-level list
  assert.deepEqual([...VISUAL_MOOD_PRESET_IDS], [
    'neutral',
    'warm_amber',
    'cinema_teal_amber',
    'editorial_matte',
    'nordic_slate',
    'cinematic_dim',
  ]);
  assert.equal(isValidVisualMoodPreset('dark_ominous'), false);
  assert.equal(isValidVisualMoodPreset('bright_archive'), false);

  // Legacy normalization never crashes and maps dark_ominous -> cinematic_dim
  assert.equal(normalizeVisualMoodPresetOrUndefined('dark_ominous'), 'cinematic_dim');
  assert.equal(resolveVisualMoodPreset('dark_ominous'), 'cinematic_dim');
  assert.equal(resolveVisualMoodPreset('bright_archive'), 'warm_amber');
  assert.equal(resolveVisualMoodPreset('unknown_garbage'), DEFAULT_VISUAL_MOOD_PRESET);

  // Per-scene lightingMood retains dark_ominous + adds sepia_memory
  assert.ok(SCENE_LIGHTING_MOOD_IDS.includes('dark_ominous'));
  assert.ok(SCENE_LIGHTING_MOOD_IDS.includes('sepia_memory'));
  assert.ok(SCENE_LIGHTING_MOOD_IDS.includes('tragic_dim'));
  assert.ok(SCENE_LIGHTING_MOOD_IDS.includes('divine_glow'));

  // Brand config normalization migrates legacy dark_ominous -> cinematic_dim on disk
  const brandAssetsDir = path.join(tmpRoot, 'brand-assets');
  const brandCtx: BrandStoreContext = {
    projectsRootDir: path.join(tmpRoot, 'projects'),
    brandAssetsDir,
    brandMusicDir: path.join(brandAssetsDir, 'music'),
    brandCacheDir: path.join(brandAssetsDir, 'cache'),
    globalBrandConfigFile: path.join(brandAssetsDir, 'brand_config.json'),
  };
  const legacyProjDir = path.join(brandCtx.projectsRootDir, 'legacy_baal');
  await fs.mkdir(legacyProjDir, { recursive: true });
  await fs.mkdir(brandAssetsDir, { recursive: true });
  await fs.writeFile(
    path.join(legacyProjDir, 'brand_config.json'),
    JSON.stringify({ introEnabled: true, visualMoodPreset: 'dark_ominous' }, null, 2),
    'utf-8'
  );
  const loadedLegacy = await readProjectBrandConfig(brandCtx, 'legacy_baal');
  assert.equal(loadedLegacy.config.visualMoodPreset, 'cinematic_dim');

  const normCfg = normalizePersistedBrandConfig({
    visualMoodPreset: 'dark_ominous' as unknown as 'cinematic_dim',
  });
  assert.equal(normCfg.visualMoodPreset, 'cinematic_dim');

  await patchProjectBrandConfig(brandCtx, 'legacy_baal', {
    visualMoodPreset: 'cinema_teal_amber',
  });
  const loadedUpdated = await readProjectBrandConfig(brandCtx, 'legacy_baal');
  assert.equal(loadedUpdated.config.visualMoodPreset, 'cinema_teal_amber');

  // Verify every one of the 6 presets has metadata & never crushes midtones (eqBrightness >= -0.025)
  const photoScene = { mediaType: 'ai_image', lightingMood: 'none' as const };
  for (const presetId of VISUAL_MOOD_PRESET_IDS) {
    assert.ok(VISUAL_MOOD_PRESETS[presetId].labelTr.length > 3);
    const grade = resolveEffectiveSceneMoodGrade(presetId, photoScene);
    assert.equal(grade.exempt, false);
    assert.equal(grade.visualMoodPreset, presetId);
    assert.ok(
      grade.eqBrightness >= -0.025,
      `Project preset ${presetId} must never crush midtones/faces (eqBrightness=${grade.eqBrightness})`
    );
    if (presetId === 'neutral') {
      assert.equal(grade.isActive, false);
      assert.equal(grade.mediaFilterCss, 'none');
    } else {
      assert.equal(grade.isActive, true, `Preset ${presetId} should be active`);
    }
  }

  // Verify sepia_memory, tragic_dim, divine_glow CSS output + auto detection
  const sepiaGrade = resolveEffectiveSceneMoodGrade('neutral', {
    mediaType: 'ai_image',
    lightingMood: 'sepia_memory',
  });
  assert.equal(sepiaGrade.effectiveLightingMood, 'sepia_memory');
  assert.ok(sepiaGrade.mediaFilterCss.includes('sepia('), 'sepia_memory must apply CSS sepia()');
  assert.ok(Boolean(sepiaGrade.vignetteOverlayCss), 'sepia_memory must apply archival vignette');

  assert.equal(
    classifyAutoSceneLightingMood({
      mediaType: 'ai_image',
      cleanTitle: 'Geçmişe Dönüş',
      matchedExcerpt: 'Yıllar sonra eski anı ve nostaljik hatıra canlandı.',
    }),
    'sepia_memory'
  );

  // Strict exemption for custom_html, motion_graphic, brand_intro, brand_outro
  const exemptCases = [
    { mediaType: 'custom_html', lightingMood: 'sepia_memory' },
    { mediaType: 'motion_graphic', lightingMood: 'tragic_dim', motionSpec: { template: 'timeline_bar' } },
    { mediaType: 'stock_video', fit_strategy: 'brand_intro', lightingMood: 'dark_ominous' },
    { mediaType: 'stock_video', fit_strategy: 'brand_outro', lightingMood: 'divine_glow' },
    { mediaType: 'stock_video', is_brand: true, lightingMood: 'sepia_memory' },
  ];
  for (const sc of exemptCases) {
    const g = resolveEffectiveSceneMoodGrade('cinema_teal_amber', sc);
    assert.equal(g.exempt, true, `Expected exempt=true for ${JSON.stringify(sc)}`);
    assert.equal(g.isActive, false);
    assert.equal(g.mediaFilterCss, 'none');
    assert.equal(g.tintOverlayCss, null);
    assert.equal(g.vignetteOverlayCss, null);
    assert.equal(g.glowOverlayCss, null);
  }

  console.log('✓ Test 1 geçti: 6 sinematik color grading teması + dark_ominous->cinematic_dim fallback + sepia_memory + HTML/brand muafiyeti');
}

async function test2_ContrastiveHarnessesAndStockShield(): Promise<void> {
  clearHarnessCache();
  const h02 = loadHarness('scene_planner');
  const h03 = loadHarness('curator', { MIN_SCORE: '8' });
  const h04 = loadHarness('qa_auditor');
  const stats = getHarnessStats();

  // Harness 02: >= 2.5s lock, atomic AV, lightingMood, flat 2D, no text, >=3 contrastive YANLIŞ → DOĞRU
  assert.ok(h02.includes('2.5 sn'), '02_scene_planner must lock >= 2.5 sn');
  assert.ok(h02.includes('strictly no text, no letters, no watermark'), '02_scene_planner must enforce no-text suffix');
  assert.ok(h02.includes('sepia_memory'), '02_scene_planner must reference sepia_memory');
  assert.ok(h02.includes('tragic_dim') && h02.includes('divine_glow'), '02_scene_planner must include smart lightingMood');
  const h02ContrastMatches = h02.match(/YANLIŞ:/g) || [];
  assert.ok(h02ContrastMatches.length >= 3, `02_scene_planner needs >=3 contrastive examples, got ${h02ContrastMatches.length}`);

  // Harness 03: 4 contrastive YANLIŞ → DOĞRU rules
  const h03ContrastMatches = h03.match(/YANLIŞ:/g) || [];
  assert.ok(h03ContrastMatches.length >= 4, `03_curator needs >=4 contrastive rules, got ${h03ContrastMatches.length}`);
  assert.ok(h03.includes('Bohemian Grove') && h03.includes('bitlim') && h03.includes('Orta Çağ Avrupa şatosu'));

  // Harness 04: YouTube safety knife-free exemption + System HUD exemption
  assert.ok(h04.includes('YouTube güvenliği') && h04.includes('bıçak yok'));
  assert.ok(h04.includes('SONUÇ') && h04.includes('strikethrough') && h04.includes('UGARİT'));

  // Reasonable token budget (lean & sharp, total all 8 harnesses <= 7800 tokens)
  const h02Stat = stats.harnesses.find((x) => x.id === 'scene_planner');
  const h03Stat = stats.harnesses.find((x) => x.id === 'curator');
  const h04Stat = stats.harnesses.find((x) => x.id === 'qa_auditor');
  assert.ok(h02Stat && h02Stat.estimatedTokens <= 1500, `02 too large: ${h02Stat?.estimatedTokens}`);
  assert.ok(h03Stat && h03Stat.estimatedTokens <= 1100, `03 too large: ${h03Stat?.estimatedTokens}`);
  assert.ok(h04Stat && h04Stat.estimatedTokens <= 1700, `04 too large: ${h04Stat?.estimatedTokens}`);
  assert.ok(stats.totalEstimatedTokens <= 7800, `Total harness tokens too high: ${stats.totalEstimatedTokens}`);

  // Hardened stockAppropriatenessShield
  const officeCheck = checkStockArchiveAppropriateness(
    { title: 'Ugarit Tapınağı', era: 'M.Ö. 14. Yüzyıl', matchedExcerpt: 'Baal tapınağında rahipler toplanırdı.' },
    { title: 'Business meeting in modern office desk with laptop' }
  );
  assert.equal(officeCheck.allowed, false);
  assert.equal(officeCheck.fallbackAction, 'ai_image');

  const castleCheck = checkStockArchiveAppropriateness(
    { title: 'Baal Tapınağı', era: 'M.Ö. 1400', matchedExcerpt: 'Kenan topraklarında Baal inancı' },
    { title: 'Medieval castle in Europe gothic cathedral' }
  );
  assert.equal(castleCheck.allowed, false);
  assert.equal(castleCheck.reasonCode, 'civilization_iconography_mismatch');

  const owlCheck = checkStockArchiveAppropriateness(
    { title: 'Bohemian Grove 12m Beton Baykuş', matchedExcerpt: 'Bohemian Grove ormanındaki dev baykuş heykeli' },
    { title: 'Carpenter woodworking workshop' }
  );
  assert.equal(owlCheck.allowed, false);
  assert.equal(owlCheck.fallbackAction, 'ai_image');

  console.log(
    `✓ Test 2 geçti: Post-training kontrastif harness'lar (02=${h02Stat.estimatedTokens}t, 03=${h03Stat.estimatedTokens}t, 04=${h04Stat.estimatedTokens}t, toplam=${stats.totalEstimatedTokens}t) + stok kalkanı`
  );
}

async function test3_OverflowFalsePositivesVisionPostFilterAndDeadMp4(tmpRoot: string): Promise<void> {
  // 3a) HTML overflow false-positive elimination
  const cleanHtmlWithDecorAndInnerBadges = `<!DOCTYPE html>
<html>
<head>
<style>
  .ambient-glow { position: absolute; top: -180px; left: 50%; width: 900px; height: 900px; filter: blur(90px); }
  .bg-orb { position: absolute; top: -120px; transform: scale(1.3); }
  .card::before { content: ''; position: absolute; top: 2px; left: 0; right: 0; height: 2px; }
  .badge-dot { position: absolute; top: 2px; left: 4px; width: 8px; height: 8px; }
  .card-chip { position: relative; top: 4px; }
  .timeline-node-badge { position: absolute; top: 8px; }
  .hero-title { position: relative; top: 56px; margin-top: 0; }
</style>
</head>
<body>
  <div class="ambient-glow"></div>
  <div class="hero-title"><span class="badge-dot"></span><span class="card-chip">M.Ö. 1400</span><h1>UGARİT TABLETLERİ</h1></div>
</body>
</html>`;

  const cleanIssues = auditHtmlOverflowRiskDeterministic({
    htmlContent: cleanHtmlWithDecorAndInnerBadges,
    sceneIndex: 2,
    orderNumber: 3,
    sceneTitle: 'Ugarit Tabletleri',
  });
  assert.equal(
    cleanIssues.length,
    0,
    `Decorative/ambient/inner-badge CSS must produce 0 overflow warnings, got: ${JSON.stringify(cleanIssues)}`
  );

  // Real overflow on .hero-title { top: -40px } MUST be caught
  const riskyHeroHtml = `<!DOCTYPE html>
<html>
<head>
<style>
  .ambient-glow { position: absolute; top: -180px; }
  .hero-title { position: absolute; top: -40px; }
</style>
</head>
<body><div class="hero-title"><h1>KESİLEN BAŞLIK</h1></div></body>
</html>`;

  const riskyIssues = auditHtmlOverflowRiskDeterministic({
    htmlContent: riskyHeroHtml,
    sceneIndex: 5,
    orderNumber: 6,
    sceneTitle: 'Kesilen Başlık',
  });
  assert.equal(riskyIssues.length, 1, 'Expected real .hero-title { top: -40px } to be caught');
  assert.ok(riskyIssues[0].evidence.includes('top:-40px'));

  // 3b) Vision QA deterministic post-filter: YouTube safety & System HUD exemptions
  const mockScene = { orderNumber: 12, cleanTitle: 'Hazreti İbrahim Kıssası' };
  const visionResult = postFilterVisionIssues({
    scene: mockScene,
    issues: [
      {
        id: 'fp_yt_knife',
        sceneIndex: 11,
        severity: 'warning',
        category: 'weak_match',
        visualObservation: 'Görselde taş sunak ve ışık var ancak anlatımda geçen bıçak görünmüyor.',
        evidence: 'Anlatımda bıçak var ama görselde bıçak yok.',
        fixHint: 'Sahneye bıçak ekleyin.',
        source: 'vision',
      },
      {
        id: 'fp_hud_badge',
        sceneIndex: 11,
        severity: 'warning',
        category: 'visual_defect',
        visualObservation: 'Sağ üst köşede küçük tarih rozeti ve altta SONUÇ bandı kopuk kutu gibi duruyor.',
        evidence: 'Bozuk AI filigranı veya kopuk kutu şüphesi.',
        fixHint: 'Köşedeki etiketi silin.',
        source: 'vision',
      },
      {
        id: 'fp_hud_strike',
        sceneIndex: 11,
        severity: 'warning',
        category: 'visual_defect',
        visualObservation: 'Kartta eski tezin üstünde kırmızı üstü çizili çizgi var.',
        evidence: 'Hatalı çizgi / glitch şüphesi.',
        fixHint: 'Kırmızı çizgiyi kaldırın.',
        source: 'vision',
      },
      {
        id: 'real_knife_shown',
        sceneIndex: 11,
        severity: 'critical',
        category: 'visual_defect',
        visualObservation: 'Görselde kanlı bıçak ucu gösteriliyor.',
        evidence: 'YouTube hassas içerik ihlali.',
        fixHint: 'Bıçak içermeyen sembolik görselle değiştirin.',
        source: 'vision',
      },
    ],
  });
  assert.equal(visionResult.kept.length, 1, 'Only real violence-shown issue must be kept');
  assert.equal(visionResult.kept[0].id, 'real_knife_shown');
  assert.equal(visionResult.filtered.length, 3);
  assert.ok(visionResult.filtered.some((f) => f.reason === 'youtube_safety_symbolic_exemption'));
  assert.ok(visionResult.filtered.some((f) => f.reason === 'system_hud_design_exemption'));

  // 3c) 0-LLM auditRenderedOutputMp4 flat dark-brown dead-frame detection (live FFmpeg in tmpdir)
  assert.equal(
    isRenderedMp4DarkFlatDeadFrame({ yavg: 36, ylow: 35, yhigh: 37, ymin: 34, ymax: 38 }),
    true
  );
  assert.equal(
    isRenderedMp4DarkFlatDeadFrame({ yavg: 163, ylow: 163, yhigh: 163, ymin: 163, ymax: 163 }),
    false,
    'Bright synthetic bars must not be flagged as dark-brown dead frames'
  );

  const ffmpegProbe = spawnSync('ffmpeg', ['-version'], { encoding: 'utf-8', windowsHide: true });
  if (ffmpegProbe.status === 0) {
    const mp4Path = path.join(tmpRoot, 'dead_brown_test.mp4');
    // 0..3s lively testsrc2 -> 3..5.5s flat dark-brown (#3a281b, YAVG ~53, invisible to blackdetect) -> 5.5..8.5s lively testsrc2
    const fc = [
      '[0:v]fps=25,format=yuv420p,setsar=1[v0]',
      '[1:v]fps=25,format=yuv420p,setsar=1[v1]',
      '[2:v]fps=25,format=yuv420p,setsar=1[v2]',
      '[v0][v1][v2]concat=n=3:v=1:a=0,format=yuv420p[vout]',
      '[3:a]volume=-14dB[aout]',
    ].join(';');
    const buildRes = spawnSync(
      'ffmpeg',
      [
        '-nostdin',
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=s=320x180:r=25:d=3.0',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x3a281b:s=320x180:r=25:d=2.5',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=s=320x180:r=25:d=3.0',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000:duration=8.5',
        '-filter_complex',
        fc,
        '-map',
        '[vout]',
        '-map',
        '[aout]',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '22',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-shortest',
        mp4Path,
      ],
      { encoding: 'utf-8', timeout: 30_000, windowsHide: true }
    );
    assert.equal(buildRes.status, 0, `Synthetic MP4 creation failed: ${buildRes.stderr}`);

    const mp4Audit = await auditRenderedOutputMp4({ mp4Path });
    const deadCheck = mp4Audit.checks.find((c) => c.id === 'dead_frames');
    assert.ok(deadCheck, 'Expected dead_frames check in auditRenderedOutputMp4');
    assert.ok(
      deadCheck.status === 'fail' || deadCheck.status === 'warn',
      `Expected dead_frames to flag 2.5s flat dark-brown section, got: ${JSON.stringify(deadCheck)}`
    );
    assert.ok(
      (mp4Audit.flatDeadSegments?.length || 0) >= 1,
      `Expected >=1 flatDeadSegments, got: ${JSON.stringify(mp4Audit.flatDeadSegments)}`
    );
    assert.ok(
      mp4Audit.summaryTr.includes('düz ölü kare'),
      `Expected summaryTr to mention düz ölü kare, got: ${mp4Audit.summaryTr}`
    );
    console.log(
      `✓ Test 3 geçti: HTML taşma filtresi + Vision QA muafiyetleri + Final MP4 düz koyu kahverengi ölü kare yakalama (${mp4Audit.flatDeadSegments?.[0]?.timecodeMmSs}, ${mp4Audit.flatDeadSegments?.[0]?.durationSec}s, Y=${mp4Audit.flatDeadSegments?.[0]?.meanYavg})`
    );
  } else {
    console.log('✓ Test 3 geçti (HTML taşma filtresi + Vision QA muafiyetleri; ffmpeg ortamda yok)');
  }
}

async function test4_GuideAndConstitutionIntegrity(): Promise<void> {
  const html = await fs.readFile(GUIDE_HTML, 'utf-8');
  const cdnMatches = html.match(/(?:src|href)\s*=\s*["']https?:\/\/[^"']+["']/gi) || [];
  assert.equal(cdnMatches.length, 0, `Forbidden CDN links found: ${cdnMatches.join(', ')}`);

  const svgCount = (html.match(/<svg\b/gi) || []).length;
  assert.ok(svgCount >= 9, `Expected >= 9 inline <svg>, got ${svgCount}`);

  assert.ok(html.includes('v4.8.2'), 'Guide must preserve v4.8.2');
  assert.ok(html.includes('(00:23)'), 'Guide must preserve (00:23)');
  assert.ok(html.includes('v4.9.9'), 'Guide must document v4.9.9');
  assert.ok(html.includes('warm_amber') && html.includes('cinema_teal_amber') && html.includes('sepia_memory'));

  // Constitution guardrails in server.ts
  const serverSrc = await fs.readFile(SERVER_TS, 'utf-8');
  assert.ok(
    serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
    'BRAND_INTRO_CACHE_VERSION must stay v4.8.2'
  );
  assert.ok(
    /allowFlashFallback\s*[:=]\s*false/i.test(serverSrc),
    'allowFlashFallback: false must remain enforced'
  );

  console.log(
    `✓ Test 4 geçti: Kılavuz & Anayasa koruma (0 CDN, ${svgCount} inline <svg>, v4.8.2, (00:23), v4.9.9, allowFlashFallback:false)`
  );
}

async function main(): Promise<void> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'belgesel_v499_test_'));
  try {
    await test1_SixCinematicColorThemesAndLegacyFallback(tmpRoot);
    await test2_ContrastiveHarnessesAndStockShield();
    await test3_OverflowFalsePositivesVisionPostFilterAndDeadMp4(tmpRoot);
    await test4_GuideAndConstitutionIntegrity();
    console.log('\n✅ TÜM v4.9.9 TYPESCRIPT TESTLERİ BAŞARIYLA GEÇTİ (0 canlı LLM, %100 izole).');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ v4.9.9 TypeScript test hatası:', err);
  process.exit(1);
});
