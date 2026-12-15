/**
 * Belgesel Stüdyosu v4.9.6 — İzole 0-LLM TypeScript Test Paketi
 *
 * Kapsam:
 *  1. 4-Kenar Broadcast Safe-Box + 3D Eğim/Scale Tavanı (rethemeAndSharpenCustomHtml)
 *     + Lokal Ön-Tarama HTML Taşma Riski Denetçisi (auditHtmlOverflowRiskDeterministic)
 *  2. Sıkı Kinetik Vurgu Filtresi (kineticSubtitles.ts):
 *     - Dakika başına yoğunluk tavanı (<= 2.0/dk) ve ardışık >= 14 sn boşluk
 *     - Geniş Türkçe dolgu/bağlaç kara listesi
 *     - Seçme Altyazı ve metin ağırlıklı animasyon ön-elemesi
 *     - Deepgram gerçek kelime zaman damgalarının (words[]) korunması
 *  3. Animasyon Arka Planı (backdrop) Atomik Otomatik Kayıt + Bayat (staleMotionBackdrop) İşaretleme
 *  4. Proje İzole visualMoodPreset (projectBrandStore.ts) + Sahne lightingMood (visualMood.ts)
 *     + custom_html / motion_graphic muafiyeti
 *  5. Çevrimdışı Yönetmen Kılavuzu Bütünlüğü (0 CDN, >= 9 inline <svg>, v4.8.2, (00:23), v4.9.6)
 *
 * Yalnızca os.tmpdir() altında çalışır, 0 canlı LLM çağrısı yapar ve finally bloğunda temizlenir.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { rethemeAndSharpenCustomHtml } from '../server/motionThemes.ts';
import { auditHtmlOverflowRiskDeterministic } from '../server/qualityAuditor.ts';
import { persistMotionBackdropChangeAtomic } from '../server/timelineIo.ts';
import {
  normalizePersistedBrandConfig,
  patchProjectBrandConfig,
  readGlobalBrandConfig,
  readProjectBrandConfig,
  writeGlobalBrandConfig,
  type BrandStoreContext,
} from '../server/projectBrandStore.ts';
import {
  buildKineticCueGroups,
  getKineticHighlightCandidates,
  type KineticSubtitleBuildOptions,
} from '../src/utils/kineticSubtitles.ts';
import {
  classifyAutoSceneLightingMood,
  resolveEffectiveSceneMoodGrade,
  resolveVisualMoodPreset,
} from '../src/utils/visualMood.ts';
import type { TranscriptSegment, TimelineScene } from '../src/types/editor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const GUIDE_HTML = path.join(ROOT_DIR, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');

async function test1_SafeBoxAndOverflowScanner(): Promise<void> {
  const riskyHtml = `<!DOCTYPE html>
<html>
<head>
<style>
  body { background: #0d1624; }
  .top-banner { position: absolute; top: 6px; margin-top: -18px; transform: rotateX(20deg) scale(1.18); }
  .scale-row { display: flex; }
</style>
</head>
<body>
  <div class="top-banner"><h1>TARİHSEL BAĞLAM ÖLÇEĞİ</h1></div>
  <div class="scale-row"><span>M.Ö. 1600</span><span>M.Ö. 1400 · YAM</span></div>
</body>
</html>`;

  // 1a) 0-LLM Local HTML overflow scanner must catch top < 24px, negative margin-top, and scale > 1.05
  const issues = auditHtmlOverflowRiskDeterministic({
    htmlContent: riskyHtml,
    sceneIndex: 4,
    orderNumber: 5,
    sceneTitle: 'Tarihsel Bağlam Ölçeği',
  });
  assert.ok(issues.length >= 1, 'Expected at least 1 local_html overflow risk issue');
  assert.equal(issues[0].source, 'local_html');
  assert.ok(
    /top:|margin-top|scale/i.test(String(issues[0].evidence || issues[0].visualObservation || '')),
    `Unexpected overflow issue evidence: ${issues[0].evidence}`
  );

  // 1b) Retheme must enforce 4-edge safe-box (52px / 64px) and clamp 3D tilt/scale
  const rethemed = rethemeAndSharpenCustomHtml(riskyHtml, 'gold_obsidian');
  assert.ok(rethemed.includes('cinema-theme-override'), 'Must inject cinema-theme-override');
  assert.ok(rethemed.includes('52px'), 'Must enforce 52px top/bottom Broadcast Safe-Box');
  assert.ok(rethemed.includes('64px'), 'Must enforce 64px left/right Broadcast Safe-Box');
  assert.ok(!rethemed.includes('rotateX(20deg)'), 'Must clamp excessive rotateX tilt');
  assert.ok(!rethemed.includes('scale(1.18)'), 'Must clamp excessive foreground scale');

  // 1c) Protected brand_intro HTML must never be flagged
  const brandHtml = `<!DOCTYPE html><html><body data-brand-intro="1"><div id="brandLogo" style="top:0px"></div></body></html>`;
  const brandIssues = auditHtmlOverflowRiskDeterministic({
    htmlContent: brandHtml,
    sceneIndex: 0,
    orderNumber: 0,
    sceneTitle: 'Brand Intro',
  });
  assert.equal(brandIssues.length, 0, 'Protected brand_intro HTML must never be flagged');

  console.log('✓ Test 1 geçti: 4-Kenar Safe-Box + 3D tilt/scale tavanı + local_html taşma denetçisi');
}

async function test2_StrictKineticFilterAndWordTiming(): Promise<void> {
  const segments: TranscriptSegment[] = [
    {
      startSec: 5.0,
      endSec: 9.0,
      text: 'Aslında burada yani gerçekten sadece bir şekilde böyle şeyler oluyor.',
    },
    {
      startSec: 14.0,
      endSec: 17.6,
      text: 'M.Ö. 1400 yılında Ugarit tabletleri ortaya çıktı.',
      words: [
        { word: 'M.Ö.', start: 14.05, end: 14.42 },
        { word: '1400', start: 14.45, end: 15.02 },
        { word: 'yılında', start: 15.05, end: 15.55 },
        { word: 'Ugarit', start: 15.6, end: 16.12 },
        { word: 'tabletleri', start: 16.15, end: 16.78 },
        { word: 'ortaya', start: 16.82, end: 17.2 },
        { word: 'çıktı.', start: 17.24, end: 17.58 },
      ],
    },
    {
      // Too close (< 14s after 14.0s) even though it has a date
      startSec: 22.0,
      endSec: 25.5,
      text: 'M.Ö. 1350 yılında Kenan toprakları fırtınayla sarsıldı.',
    },
    {
      // Overlaps selective subtitle (48..54s) -> must be excluded at candidate/cue level
      startSec: 49.0,
      endSec: 53.0,
      text: 'Baal fırtına ve yağmur tanrısı olarak 70 tapınakta anıldı.',
    },
    {
      // Falls inside custom_html scene (78..92s) -> must be excluded
      startSec: 80.0,
      endSec: 84.0,
      text: 'M.Ö. 1200 yılında Geç Tunç Çağı aniden çöktü.',
    },
    {
      startSec: 112.0,
      endSec: 116.5,
      text: 'Fakat Baal kültü yalnızca mitoloji değil, imparatorluk siyasetiydi.',
    },
    {
      startSec: 142.0,
      endSec: 145.5,
      text: 'Oysa bu kadar basit değil ama yine de herkes böyle sanıyor.',
    },
    {
      startSec: 168.0,
      endSec: 172.5,
      text: 'İlyada ve Eski Ahit aynı 3000 yıllık fırtına sembolünü taşır.',
    },
    {
      startSec: 188.0,
      endSec: 192.0,
      text: 'Kartaca limanında 500 yıl boyunca yakılan sunaklar bulundu.',
    },
    {
      startSec: 215.0,
      endSec: 219.5,
      text: 'M.Ö. 146 yılında Roma ordusu Kartaca surlarını yerle bir etti.',
    },
  ];

  const selectiveSubtitles = [
    { startSec: 48.0, endSec: 54.0, text: '“Baal fırtına ve yağmur tanrısıdır.”' },
  ];

  const scenes = [
    {
      id: 'sc_photo_1',
      orderNumber: 1,
      cleanTitle: 'Ugarit',
      startSec: 0,
      endSec: 78,
      mediaType: 'ai_image',
      status: 'assigned',
    },
    {
      id: 'sc_html_2',
      orderNumber: 2,
      cleanTitle: 'Geç Tunç Çağı Çöküşü',
      startSec: 78,
      endSec: 92,
      mediaType: 'motion_graphic',
      motionSpec: { template: 'custom_html' },
      status: 'assigned',
    },
    {
      id: 'sc_photo_3',
      orderNumber: 3,
      cleanTitle: 'Kartaca',
      startSec: 92,
      endSec: 240,
      mediaType: 'ai_image',
      status: 'assigned',
    },
  ] as unknown as TimelineScene[];

  const buildOpts: KineticSubtitleBuildOptions = {
    mode: 'highlights',
    scenes,
    selectiveSubtitles,
    maxWordsPerGroup: 3,
  };

  const candidates = getKineticHighlightCandidates(segments, buildOpts);

  // 1) Selective overlap (49..53s) and custom_html (80..84s) MUST NOT appear in candidates
  assert.ok(
    !candidates.some((c) => c.startSec >= 48 && c.startSec <= 54),
    'Selective subtitle overlapping candidate must be pre-filtered'
  );
  assert.ok(
    !candidates.some((c) => c.startSec >= 78 && c.startSec <= 92),
    'Text-heavy custom_html overlapping candidate must be pre-filtered'
  );

  // 2) Filler-only sentence (5..9s) must be rejected
  assert.ok(
    !candidates.some((c) => c.startSec >= 4 && c.startSec <= 10),
    'Turkish filler-only sentence must be blacklisted'
  );

  // 3) Build final kinetic highlight cue groups and check spacing (>= 14s) & density cap (<= 2.0/min)
  const groups = buildKineticCueGroups(segments, buildOpts);
  assert.ok(groups.length >= 2, `Expected >= 2 editorial highlight cues, got ${groups.length}`);

  const distinctStarts: number[] = [];
  for (const g of groups) {
    if (distinctStarts.length === 0 || g.startSec - distinctStarts[distinctStarts.length - 1] > 2.5) {
      distinctStarts.push(g.startSec);
    }
  }
  const durationMin = 240 / 60;
  assert.ok(
    distinctStarts.length <= Math.ceil(durationMin * 2.0),
    `Highlight density exceeded cap: ${distinctStarts.length} in ${durationMin} min`
  );
  for (let i = 1; i < distinctStarts.length; i++) {
    const gap = distinctStarts[i] - distinctStarts[i - 1];
    assert.ok(gap >= 13.5, `Consecutive highlights too close: ${gap.toFixed(2)}s (< 14s)`);
  }

  // 4) Deepgram word timestamps must be preserved (<= 0.08s accuracy) for first highlight @ 14.05s
  const ugaritGroup = groups.find((g) => g.startSec >= 13.9 && g.startSec <= 18.5);
  assert.ok(ugaritGroup, 'Expected Ugarit highlight group around 14.05s');
  assert.ok(
    Math.abs(ugaritGroup.words[0].startSec - 14.05) <= 0.08,
    `Deepgram word start drifted: got ${ugaritGroup.words[0].startSec}, expected 14.05`
  );

  console.log(
    `✓ Test 2 geçti: Sıkı Kinetik Filtresi (${distinctStarts.length} vurgu / 4 dk, min boşluk >= 14 sn, Deepgram kelime senkronu <= 0.08 sn)`
  );
}

async function test3_AtomicBackdropAutoSaveAndStaleFlag(tmpRoot: string): Promise<void> {
  const projDir = path.join(tmpRoot, 'proj_backdrop_test');
  await fs.mkdir(projDir, { recursive: true });
  const timelinePath = path.join(projDir, 'timeline.json');

  const initialTimeline = {
    projectName: 'Backdrop Test',
    scenes: [
      {
        id: 'sc_motion_7',
        orderNumber: 7,
        cleanTitle: 'Ugarit Haritası',
        mediaType: 'motion_graphic',
        filename: 'media/motion_07.mp4',
        motionSpec: {
          template: 'editorial_map_v5',
          renderedPath: 'media/motion_07.mp4',
          data: {
            title: 'Ugarit',
            imagePath: 'media/old_backdrop.jpg',
          },
        },
      },
    ],
  };
  await fs.writeFile(timelinePath, JSON.stringify(initialTimeline, null, 2), 'utf-8');

  const res = await persistMotionBackdropChangeAtomic({
    projectSlug: 'proj_backdrop_test',
    timelinePath,
    sceneId: 'sc_motion_7',
    orderNumber: 7,
    motionSpec: {
      template: 'editorial_map_v5',
      data: {
        title: 'Ugarit',
        imagePath: 'media/new_backdrop_hd.jpg',
      },
    },
  });

  assert.equal(res.updated, true);
  assert.equal(res.backdropChanged, true);
  assert.equal(res.staleMotionBackdrop, true);
  assert.equal(res.previousBackdropPath, 'media/old_backdrop.jpg');
  assert.equal(res.nextBackdropPath, 'media/new_backdrop_hd.jpg');

  const persisted = JSON.parse(await fs.readFile(timelinePath, 'utf-8'));
  const sc = persisted.scenes[0];
  assert.equal(sc.motionSpec.data.imagePath, 'media/new_backdrop_hd.jpg');
  assert.equal(sc.motionSpec.renderedPath, 'media/motion_07.mp4');
  assert.equal(sc.staleMotionBackdrop, true);

  console.log('✓ Test 3 geçti: Animasyon backdrop atomik otomatik kayıt + staleMotionBackdrop işaretleme');
}

async function test4_VisualMoodProjectIsolationAndGrading(tmpRoot: string): Promise<void> {
  const brandAssetsDir = path.join(tmpRoot, 'brand-assets');
  const brandCtx: BrandStoreContext = {
    projectsRootDir: path.join(tmpRoot, 'projects'),
    brandAssetsDir,
    brandMusicDir: path.join(brandAssetsDir, 'music'),
    brandCacheDir: path.join(brandAssetsDir, 'cache'),
    globalBrandConfigFile: path.join(brandAssetsDir, 'brand_config.json'),
  };
  await fs.mkdir(path.join(brandCtx.projectsRootDir, 'proje_baal'), { recursive: true });
  await fs.mkdir(path.join(brandCtx.projectsRootDir, 'proje_gobekli'), { recursive: true });
  await fs.mkdir(brandAssetsDir, { recursive: true });

  // Attempt to write global config with visualMoodPreset -> must NEVER leak globally
  await writeGlobalBrandConfig(
    brandCtx,
    normalizePersistedBrandConfig({
      outroTitle: 'Kanal Test',
      visualMoodPreset: 'cinematic_dim',
    })
  );
  const globalCfg = await readGlobalBrandConfig(brandCtx);
  assert.equal(
    (globalCfg as Record<string, unknown>).visualMoodPreset,
    undefined,
    'visualMoodPreset must never be stored in global brand_config.json'
  );

  // Patch Project A to warm_amber; Project B must remain default neutral
  await patchProjectBrandConfig(brandCtx, 'proje_baal', {
    visualMoodPreset: 'warm_amber',
  });
  const cfgA = await readProjectBrandConfig(brandCtx, 'proje_baal');
  const cfgB = await readProjectBrandConfig(brandCtx, 'proje_gobekli');

  assert.equal(cfgA.config.visualMoodPreset, 'warm_amber');
  assert.notEqual(cfgB.config.visualMoodPreset, 'warm_amber');
  assert.equal(resolveVisualMoodPreset(cfgB.config.visualMoodPreset), 'neutral');
  // Legacy dark_ominous normalizes cleanly to cinematic_dim
  assert.equal(resolveVisualMoodPreset('dark_ominous'), 'cinematic_dim');

  // Verify 0-LLM auto classifier & 1:1 preview grading
  assert.equal(
    classifyAutoSceneLightingMood({
      mediaType: 'ai_image',
      cleanTitle: 'Gökten İnen Vahiy',
      matchedExcerpt: 'Melek gökten ilahi emri indirdi.',
    }),
    'divine_glow'
  );
  assert.equal(
    classifyAutoSceneLightingMood({
      mediaType: 'ai_image',
      cleanTitle: 'Kurban Gecesi',
      matchedExcerpt: 'Karanlık kurban sunağında büyük bir yas tutuldu.',
    }),
    'tragic_dim'
  );

  const dimGrade = resolveEffectiveSceneMoodGrade('dark_ominous', {
    mediaType: 'ai_image',
    lightingMood: 'none',
  });
  assert.equal(dimGrade.visualMoodPreset, 'cinematic_dim');
  assert.equal(dimGrade.exempt, false);
  assert.equal(dimGrade.isActive, true);
  assert.ok(dimGrade.mediaFilterCss.includes('brightness('), 'Expected CSS brightness filter');
  assert.ok(Boolean(dimGrade.vignetteOverlayCss), 'Expected cinematic vignette overlay for cinematic_dim');

  const divineGrade = resolveEffectiveSceneMoodGrade('neutral', {
    mediaType: 'ai_image',
    lightingMood: 'divine_glow',
  });
  assert.equal(divineGrade.exempt, false);
  assert.equal(divineGrade.isActive, true);
  assert.ok(Boolean(divineGrade.glowOverlayCss), 'Expected warm top-center divine glow overlay');

  // custom_html and motion_graphic MUST be strictly exempt
  const htmlGrade = resolveEffectiveSceneMoodGrade('cinematic_dim', {
    mediaType: 'motion_graphic',
    lightingMood: 'dark_ominous',
    motionSpec: { template: 'custom_html' },
  });
  assert.equal(htmlGrade.exempt, true);
  assert.equal(htmlGrade.isActive, false);
  assert.equal(htmlGrade.mediaFilterCss, 'none');
  assert.equal(htmlGrade.vignetteOverlayCss, null);

  console.log('✓ Test 4 geçti: Proje izole visualMoodPreset + sahne lightingMood + motion/HTML muafiyeti');
}

async function test5_GuideHtmlIntegrity(): Promise<void> {
  const html = await fs.readFile(GUIDE_HTML, 'utf-8');
  const cdnMatches = html.match(/(?:src|href)\s*=\s*["']https?:\/\/[^"']+["']/gi) || [];
  assert.equal(cdnMatches.length, 0, `Forbidden CDN links found: ${cdnMatches.join(', ')}`);

  const svgCount = (html.match(/<svg\b/gi) || []).length;
  assert.ok(svgCount >= 9, `Expected >= 9 inline <svg>, found ${svgCount}`);

  assert.ok(html.includes('v4.8.2'), 'Guide must preserve v4.8.2');
  assert.ok(html.includes('(00:23)'), 'Guide must preserve (00:23)');
  assert.ok(html.includes('v4.9.6'), 'Guide must document v4.9.6');

  console.log(`✓ Test 5 geçti: Kılavuz HTML bütünlüğü (0 CDN, ${svgCount} inline <svg>, v4.8.2, (00:23), v4.9.6)`);
}

async function main(): Promise<void> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'belgesel_v496_test_'));
  try {
    await test1_SafeBoxAndOverflowScanner();
    await test2_StrictKineticFilterAndWordTiming();
    await test3_AtomicBackdropAutoSaveAndStaleFlag(tmpRoot);
    await test4_VisualMoodProjectIsolationAndGrading(tmpRoot);
    await test5_GuideHtmlIntegrity();
    console.log('\n✅ TÜM v4.9.6 TYPESCRIPT TESTLERİ BAŞARIYLA GEÇTİ (0 canlı LLM, %100 izole).');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ v4.9.6 TypeScript test hatası:', err);
  process.exit(1);
});
