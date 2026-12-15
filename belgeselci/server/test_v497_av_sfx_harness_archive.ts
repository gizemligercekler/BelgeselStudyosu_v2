/**
 * v4.9.7 Isolated 0-LLM Automated Verification Suite
 *
 * Covers:
 *  1. Audio-Visual SFX Harmony Engine (Anti-Hallucination Rule 1, Anti-Omission Rule 2,
 *     0-LLM local_sfx_visual_mismatch + 1-click auto-fix & revert)
 *  2. Harness 01..08 Strengthening + Prophet "Hazreti" Rule + 0-LLM Stock/Archive Shield
 *  3. Single-Screen Media Archive Management Center (strict os.tmpdir() isolation,
 *     quality analysis flags, metadata patch, copy-only export with SHA-256 dedup,
 *     and root-jail / path-traversal / symlink-escape protection proving projects/ is untouched)
 *  4. Offline Manual HTML & Constitution Guards (0 CDN, >=9 inline SVG, v4.9.7, v4.8.2, (00:23),
 *     BRAND_INTRO_CACHE_VERSION = 'v4.8.2', allowFlashFallback: false)
 *
 * Strictly 0 live LLM calls; all file operations stay inside `os.tmpdir()` and clean up in `finally`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  detectSceneSfxVisualMismatch,
  inferPhysicalConceptFromSfxName,
  matchRealSfxForScenes,
} from '../src/utils/sfxMatcher.ts';
import { generateAutoSfxTrack } from '../src/utils/sfxPlanner.ts';
import { computeAutoSfxPlanPreview } from './sceneSfxLibrary.ts';
import {
  auditSfxVisualMismatchDeterministic,
  auditStockArchiveAppropriatenessDeterministic,
  autoFixSafeQualityAuditIssues,
  revertQualityAuditBatchFix,
} from './qualityAuditor.ts';
import { analyzeScriptHealth, cleanScriptForTts } from './scriptArchitect.ts';
import { checkStockArchiveAppropriateness } from './stockAppropriatenessShield.ts';
import { getHarnessStats, loadHarness } from './harnessLoader.ts';
import {
  deleteArchiveItems,
  exportApprovedProjectMediaToArchive,
  listArchiveItems,
  resolveStrictlyInsideMediaLibrary,
  updateArchiveItemMeta,
} from './mediaArchiveManager.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

/** Creates a minimal valid PNG buffer with exact width & height (for deterministic dimension probing). */
function makeMinimalPngBuffer(width: number, height: number, seedByte = 0x42): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // color type RGB
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrCrc = Buffer.alloc(4, seedByte);
  const pad = Buffer.alloc(2048, seedByte);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, pad]);
}

async function runSuite() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel_v497_test_'));
  let passed = 0;
  const check = (label: string, fn: () => void | Promise<void>) =>
    Promise.resolve()
      .then(fn)
      .then(() => {
        passed += 1;
        console.log(`  [PASS] ${label}`);
      });

  try {
    console.log('\n=== SUITE 1: Görsel-İşitsel (Audio-Visual) SFX Uyum Motoru ===');

    await check('Rule 1 (Anti-Hallucination): Narration "yağmur ve ateş" on dry museum/boatmaker visual NEVER assigns rain/fire SFX', async () => {
      const sfxRoot = path.join(tmpRoot, 'sfx-lib-1');
      fs.mkdirSync(path.join(sfxRoot, 'events', 'thunder_lightning'), { recursive: true });
      fs.mkdirSync(path.join(sfxRoot, 'fire_crackle'), { recursive: true });
      fs.mkdirSync(path.join(sfxRoot, 'rain_storm'), { recursive: true });
      fs.writeFileSync(path.join(sfxRoot, 'events', 'thunder_lightning', 'thunder_crack_rumble.mp3'), 'dummy');
      fs.writeFileSync(path.join(sfxRoot, 'fire_crackle', 'fire_crackle.mp3'), 'dummy');
      fs.writeFileSync(path.join(sfxRoot, 'rain_storm', 'rain_storm.mp3'), 'dummy');

      const dryScenes = [
        {
          id: 's1',
          orderNumber: 1,
          startSec: 0,
          durationSec: 8,
          cleanTitle: 'Baal Heykeli',
          matchedExcerpt: 'Antik metinlerde fırtına, şiddetli yağmur ve gök gürültüsü ile ateşten söz edilirdi.',
          imagePrompt: 'Bronze museum statue of Canaanite deity on stone pedestal under soft studio museum lighting, dry interior',
          filename: 'media/baal_museum_statue.png',
        },
        {
          id: 's2',
          orderNumber: 2,
          startSec: 8,
          durationSec: 8,
          cleanTitle: 'Zanaatkar',
          matchedExcerpt: 'Kurban ateşi ve şiddetli alevler gece gökyüzünü sarardı.',
          imagePrompt: 'Old wooden boatmaker carving a small boat in a calm sunlit workshop',
          filename: 'media/wooden_boatmaker_workshop.jpg',
        },
      ];

      const mkCat = (id: string, filename: string) =>
        ({
          id,
          labelTr: id,
          folderName: id,
          defaultDb: -14,
          ready: true,
          fileCount: 1,
          files: [{ filename, path: `${id}/${filename}`, sizeBytes: 1024 }],
        }) as never;

      // 1a. Client sfxMatcher
      const matched = matchRealSfxForScenes(
        dryScenes,
        [
          mkCat('rain_storm', 'rain_storm.mp3'),
          mkCat('fire_crackle', 'fire_crackle.mp3'),
          mkCat('thunder_lightning', 'thunder_crack_rumble.mp3'),
        ],
        { maxDensityRatio: 1.0 }
      );
      const physicalMatched = matched.filter((ev) =>
        ['rain_storm', 'fire_crackle', 'thunder_lightning'].includes(ev.categoryId)
      );
      assert.equal(physicalMatched.length, 0, `Expected 0 physical SFX on dry/unrelated visuals, got: ${JSON.stringify(physicalMatched)}`);

      // 1b. Server computeAutoSfxPlanPreview
      const preview = await computeAutoSfxPlanPreview({
        scenes: dryScenes,
        sfxRootDir: sfxRoot,
      });
      const assignedPhysical = preview.filter(
        (p) => Boolean(p.concept) && ['rain', 'fire', 'thunder'].includes(String(p.concept))
      );
      assert.equal(
        assignedPhysical.length,
        0,
        `Server auto-SFX must reject physical SFX on dry/boatmaker visuals: ${JSON.stringify(assignedPhysical)}`
      );
    });

    await check('Rule 2 (Anti-Omission): Active lightning atmosphereFx / storm visual auto-discovers thunder_crack_rumble.mp3 even when narration is silent about storm', async () => {
      const sfxRoot = path.join(tmpRoot, 'sfx-lib-2');
      fs.mkdirSync(path.join(sfxRoot, 'events', 'thunder_lightning'), { recursive: true });
      fs.mkdirSync(path.join(sfxRoot, 'fire_crackle'), { recursive: true });
      fs.writeFileSync(path.join(sfxRoot, 'events', 'thunder_lightning', 'thunder_crack_rumble.mp3'), 'dummy');
      fs.writeFileSync(path.join(sfxRoot, 'fire_crackle', 'fire_crackle.mp3'), 'dummy');

      const visualStormScene = {
        id: 's3',
        orderNumber: 3,
        startSec: 16,
        durationSec: 9,
        cleanTitle: 'Zirvedeki Bekleyiş',
        matchedExcerpt: 'Kral sarayından ayrılıp kuzey tepelerine doğru sessizce yürüdü.',
        imagePrompt: 'Dramatic dark mountain summit under raging storm clouds and bright lightning bolt splitting the night sky',
        atmosphereFx: 'atmo_v495_lightning_subtle',
        filename: 'media/scene_03_storm_peak.png',
      };

      const visualFireScene = {
        id: 's4',
        orderNumber: 4,
        startSec: 70,
        durationSec: 8,
        cleanTitle: 'Gece Sunak',
        matchedExcerpt: 'Rahipler eski ritüel kurallarını kuşaktan kuşağa aktardı.',
        imagePrompt: 'Ancient stone altar at night illuminated by glowing torches and rising embers',
        filename: 'media/scene_04_torch_altar.png',
      };

      const mkCat = (id: string, filename: string) =>
        ({
          id,
          labelTr: id,
          folderName: id,
          defaultDb: -14,
          ready: true,
          fileCount: 1,
          files: [{ filename, path: `${id}/${filename}`, sizeBytes: 1024 }],
        }) as never;

      // 2a. Client sfxMatcher
      const matched = matchRealSfxForScenes(
        [visualStormScene, visualFireScene],
        [
          mkCat('thunder_lightning', 'thunder_crack_rumble.mp3'),
          mkCat('fire_crackle', 'fire_crackle.mp3'),
        ],
        { maxDensityRatio: 1.0 }
      );
      assert.ok(
        matched.some((e) => e.orderNumber === 3 && e.categoryId === 'thunder_lightning'),
        `sfxMatcher must auto-discover thunder_lightning from visualPrompt/atmosphereFx, got: ${JSON.stringify(matched)}`
      );
      assert.ok(
        matched.some((e) => e.orderNumber === 4 && e.categoryId === 'fire_crackle'),
        `sfxMatcher must auto-discover fire_crackle from visualPrompt torches/embers, got: ${JSON.stringify(matched)}`
      );

      // 2b. Client sfxPlanner
      const plannerEvents = generateAutoSfxTrack([visualStormScene as never], [], { sfxVolumeDb: -18 });
      assert.ok(
        plannerEvents.some((e) => e.file === 'thunder_crack_rumble.mp3'),
        `sfxPlanner must auto-plan thunder_crack_rumble.mp3 for lightning atmosphereFx, got: ${JSON.stringify(plannerEvents)}`
      );

      // 2c. Server computeAutoSfxPlanPreview
      const preview = await computeAutoSfxPlanPreview({
        scenes: [visualStormScene, visualFireScene],
        sfxRootDir: sfxRoot,
      });
      const s3 = preview.find((p) => p.orderNumber === 3);
      const s4 = preview.find((p) => p.orderNumber === 4);
      assert.equal(s3?.concept, 'thunder', `Server auto-SFX must discover thunder, got: ${JSON.stringify(preview)}`);
      assert.equal(s3?.fileName, 'thunder_crack_rumble.mp3');
      assert.equal(s4?.concept, 'fire', `Server auto-SFX must discover fire, got: ${JSON.stringify(preview)}`);
    });

    await check('Rule 3: 0-LLM local_sfx_visual_mismatch detects contradictory SFX & missing lightning SFX, auto-fixes with 0 LLM, and cleanly reverts', async () => {
      assert.equal(inferPhysicalConceptFromSfxName('fire_crackle.mp3'), 'fire');
      assert.equal(inferPhysicalConceptFromSfxName('thunder_crack_rumble.mp3'), 'thunder');

      const projDir = path.join(tmpRoot, 'projects', 'sfx_audit_demo');
      fs.mkdirSync(projDir, { recursive: true });
      const initialTimeline = {
        title: 'SFX Audit Demo',
        scenes: [
          {
            id: 'sc1',
            orderNumber: 1,
            startSec: 0,
            durationSec: 8,
            cleanTitle: 'Kayıkçı Sahnesi',
            matchedExcerpt: 'Ateş ve yağmur anlatımı.',
            imagePrompt: 'Artisan building a wooden boat in dry sunny workshop',
            filename: 'media/boatmaker.png',
            customSfx: { path: 'fire_crackle/fire_crackle.mp3', volumeDb: -18 },
          },
          {
            id: 'sc2',
            orderNumber: 2,
            startSec: 8,
            durationSec: 8,
            cleanTitle: 'Şimşekli Tepe',
            matchedExcerpt: 'Sessiz bekleyiş.',
            imagePrompt: 'Dark clouds with dramatic lightning over mountain ridge',
            atmosphereFx: 'atmo_v495_lightning_subtle',
            filename: 'media/lightning_peak.png',
          },
        ],
      };
      fs.writeFileSync(path.join(projDir, 'timeline.json'), JSON.stringify(initialTimeline, null, 2));

      const mismatchCheck1 = detectSceneSfxVisualMismatch(initialTimeline.scenes[0] as never);
      assert.equal(mismatchCheck1.hasMismatch, true);
      assert.equal(mismatchCheck1.kind, 'contradictory_sfx');

      const mismatchCheck2 = detectSceneSfxVisualMismatch(initialTimeline.scenes[1] as never);
      assert.equal(mismatchCheck2.hasMismatch, true);
      assert.equal(mismatchCheck2.kind, 'missing_sfx_for_visual');
      assert.equal(mismatchCheck2.recommendedSfxFile, 'thunder_crack_rumble.mp3');

      const issues = auditSfxVisualMismatchDeterministic({
        scenes: initialTimeline.scenes as never,
      });
      assert.equal(issues.length, 2, `Expected 2 local_sfx_visual_mismatch issues, got ${issues.length}`);
      assert.ok(issues.every((i) => i.issueCode === 'local_sfx_visual_mismatch' && i.source === 'local'));

      let llmCalled = false;
      const fixRes = await autoFixSafeQualityAuditIssues({
        projectDir: projDir,
        projectSlug: 'sfx_audit_demo',
        issues,
        llmInvoker: async () => {
          llmCalled = true;
          throw new Error('LLM MUST NOT BE CALLED for 0-quota SFX auto-fix');
        },
      });
      assert.equal(llmCalled, false, '0-LLM auto-fix must never invoke LLM');
      assert.equal(fixRes.fixedCount, 2, `Expected 2 fixed SFX issues, got ${fixRes.fixedCount}`);

      const fixedTimeline = JSON.parse(fs.readFileSync(path.join(projDir, 'timeline.json'), 'utf-8'));
      assert.equal(fixedTimeline.scenes[0].customSfx, undefined, 'Contradictory customSfx must be cleared');
      assert.equal(fixedTimeline.scenes[0].muteAutoSfx, true, 'Contradictory scene must muteAutoSfx');
      assert.equal(
        fixedTimeline.scenes[1].customSfx?.path,
        'thunder_lightning/thunder_crack_rumble.mp3',
        'Missing lightning SFX must be assigned thunder_crack_rumble.mp3'
      );

      // Verify clean revert
      const revertRes = await revertQualityAuditBatchFix({
        projectDir: projDir,
        projectSlug: 'sfx_audit_demo',
        batchId: fixRes.batchId,
      });
      assert.equal(revertRes.revertedCount, 2);
      const revertedTimeline = JSON.parse(fs.readFileSync(path.join(projDir, 'timeline.json'), 'utf-8'));
      assert.equal(revertedTimeline.scenes[0].customSfx?.path, 'fire_crackle/fire_crackle.mp3');
      assert.equal(revertedTimeline.scenes[1].customSfx, undefined);
    });

    console.log('\n=== SUITE 2: Harness 01..08 + Peygamberlere "Hazreti" Kuralı + 0-LLM Stok Kalkanı ===');

    await check('Harnesses 01..08 strengthened & lean token budget maintained', () => {
      const stats = getHarnessStats({ baseDir: path.join(REPO_ROOT, 'harnesses') });
      assert.equal(stats.harnesses.length, 8, 'All 8 harnesses must load');
      assert.ok(
        stats.totalEstimatedTokens < 9500,
        `Harness token budget should stay lean (<9500), got ${stats.totalEstimatedTokens}`
      );
      const h01 = loadHarness('era_anchor', undefined, { baseDir: path.join(REPO_ROOT, 'harnesses') });
      const h02 = loadHarness('scene_planner', undefined, { baseDir: path.join(REPO_ROOT, 'harnesses') });
      const h03 = loadHarness('curator', undefined, { baseDir: path.join(REPO_ROOT, 'harnesses') });
      const h04 = loadHarness('qa_auditor', undefined, { baseDir: path.join(REPO_ROOT, 'harnesses') });
      const h05 = loadHarness('script_architect', undefined, { baseDir: path.join(REPO_ROOT, 'harnesses') });
      const h07 = loadHarness('video_director', undefined, { baseDir: path.join(REPO_ROOT, 'harnesses') });

      assert.match(h01, /Ugaritçe/i);
      assert.match(h01, /Paleo-İbranice/i);
      assert.match(h02, /Bohemian Grove/i);
      assert.match(h02, /atmosphere_fx/i);
      assert.match(h03, /kayık|marangoz|boatmaker/i);
      assert.match(h04, /SFX/i);
      assert.match(h05, /Hazreti/);
      assert.match(h05, /Hz\./);
      assert.match(h07, /Ugaritçe|Paleo-İbranice/i);
    });

    await check('Prophet "Hazreti" 0-LLM health check & TTS expansion (Hz. -> Hazreti)', () => {
      const badAbbrevScript =
        'BÖLÜM 1: Başlangıç\nHz. İbrahim ve Hz. Nuh kıssaları antik dönem tarihine ışık tutar. İlyas peygamber de bu anlatıda yer alır.';
      const healthBad = analyzeScriptHealth(badAbbrevScript);
      assert.ok(
        (healthBad.prophetHazretiIssues?.length ?? 0) >= 2,
        `Expected prophet Hazreti issues for Hz. abbreviation & bare prophet, got ${JSON.stringify(healthBad.prophetHazretiIssues)}`
      );
      assert.ok(
        healthBad.ttsIssues.some((t) => t.kind === 'prophet_abbreviation'),
        'TTS health must flag Hz. abbreviation'
      );

      const cleanedTts = cleanScriptForTts('Hz. İbrahim ve Hz. İlyas ile Hz. Nuh.');
      assert.equal(cleanedTts, 'Hazreti İbrahim ve Hazreti İlyas ile Hazreti Nuh.');

      const goodScript =
        'BÖLÜM 1: Başlangıç\nHazreti İbrahim ve Hazreti Nuh kıssaları, ardından Hazreti İlyas dönemindeki olaylar antik belgelerde saygıyla anılır.';
      const healthGood = analyzeScriptHealth(goodScript);
      assert.equal(
        healthGood.prophetHazretiIssues?.length ?? 0,
        0,
        `Expected 0 prophet issues for compliant script, got ${JSON.stringify(healthGood.prophetHazretiIssues)}`
      );
    });

    await check('0-LLM Stock/Archive Appropriateness Shield rejects boatmaker, Arabic-for-Ugaritic, Greek-for-Hebrew, Persian/Göbeklitepe-for-Baal, Bohemian Grove generic stock -> ai_image', () => {
      const cases = [
        {
          name: 'Irrelevant craft (boatmaker) for ancient Baal scene',
          scene: {
            projectContext: 'Baal Kenan Belgeseli',
            cleanTitle: 'Baal Tapınağı',
            matchedExcerpt: 'Kenan ülkesinde Baal kültü yükseldi.',
            imagePrompt: 'Canaanite bronze deity altar at Ugarit',
          },
          cand: { title: 'Wooden boatmaker crafting kayak', tagsEn: ['boatmaker', 'workshop'] },
          expectedRule: 'irrelevant_profession_craft',
        },
        {
          name: 'Arabic calligraphy for Ugaritic clay tablet',
          scene: {
            projectContext: 'Baal Kenan Belgeseli',
            cleanTitle: 'Ugarit Tabletleri',
            matchedExcerpt: 'Ugaritçe çivi yazılı kil tabletler bulundu.',
            imagePrompt: 'Ugaritic cuneiform clay tablet excavation',
          },
          cand: { title: 'Arabic calligraphy manuscript page', tagsEn: ['arabic', 'calligraphy'] },
          expectedRule: 'epigraphy_alphabet_mismatch',
        },
        {
          name: 'Greek inscription for Hebrew scroll',
          scene: {
            projectContext: 'Baal Kenan Belgeseli',
            cleanTitle: 'Eski Ahit Parşömeni',
            matchedExcerpt: 'İbranice parşömenlerde geçen ifadeler.',
            imagePrompt: 'Dead Sea Hebrew parchment scroll',
          },
          cand: { title: 'Ancient Greek alphabet marble stone', tagsEn: ['greek', 'epigraphy'] },
          expectedRule: 'epigraphy_alphabet_mismatch',
        },
        {
          name: 'Göbeklitepe / Persian relief for Canaanite Baal',
          scene: {
            projectContext: 'Baal Kenan Belgeseli',
            cleanTitle: 'Kenan ve Fenike',
            matchedExcerpt: 'Baal inancı Kenan ve Ugarit şehirlerinde yayıldı.',
            imagePrompt: 'Phoenician Canaanite temple courtyard',
          },
          cand: { title: 'Gobeklitepe T-pillar stone carving', tagsEn: ['gobeklitepe', 'neolithic'] },
          expectedRule: 'civilization_iconography_mismatch',
        },
        {
          name: 'Generic stock for Bohemian Grove owl statue',
          scene: {
            projectContext: 'Baal Kenan Belgeseli',
            cleanTitle: 'Bohemian Grove',
            matchedExcerpt: 'Bohemian Grove sekoya ormanındaki dev baykuş heykeli.',
            imagePrompt: 'Giant stone owl statue in redwood forest at night',
          },
          cand: { title: 'Watchmaker repairing vintage clock', tagsEn: ['watchmaker', 'clock'] },
          expectedRule: 'irrelevant_profession_craft',
        },
      ];

      for (const tc of cases) {
        const res = checkStockArchiveAppropriateness(tc.scene, tc.cand);
        assert.equal(res.allowed, false, `Case "${tc.name}" must be rejected`);
        assert.equal(res.fallbackAction, 'ai_image', `Case "${tc.name}" must fallback to ai_image`);
        assert.equal(res.reasonCode, tc.expectedRule, `Case "${tc.name}" expected rule ${tc.expectedRule}, got ${res.reasonCode}`);
      }

      // Verify qualityAuditor deterministic check emits local_stock_appropriateness_mismatch
      const auditIssues = auditStockArchiveAppropriatenessDeterministic({
        scenes: [
          {
            id: 'st1',
            orderNumber: 7,
            mediaType: 'stock_photo',
            source: 'pexels',
            cleanTitle: 'Ugarit Yazıtı',
            matchedExcerpt: 'Ugaritçe kil tabletler.',
            filename: 'media/arabic_manuscript_stock.jpg',
          },
        ] as never,
        projectContext: 'Baal Belgeseli',
      });
      assert.equal(auditIssues.length, 1);
      assert.equal(auditIssues[0].issueCode, 'local_stock_appropriateness_mismatch');
    });

    console.log('\n=== SUITE 3: Tek-Ekran Medya Arşivi Yönetim Merkezi (İzole os.tmpdir()) ===');

    await check('Archive analysis flags (low_res, non_16_9, duplicate, untagged, ok), metadata patch, copy-only export & strict root-jail delete', async () => {
      const fakeArchiveRoot = path.join(tmpRoot, 'media-library');
      const fakeLocalLibJson = path.join(tmpRoot, 'local_library.json');
      const fakeProjectsRoot = path.join(tmpRoot, 'projects');
      const fakeProjDir = path.join(fakeProjectsRoot, 'demo_belgeseli');
      const fakeProjMediaDir = path.join(fakeProjDir, 'media');

      fs.mkdirSync(path.join(fakeArchiveRoot, 'kenan'), { recursive: true });
      fs.mkdirSync(path.join(fakeArchiveRoot, 'genel'), { recursive: true });
      fs.mkdirSync(fakeProjMediaDir, { recursive: true });

      // Populate fake media-library with 5 controlled PNGs
      const okBuf = makeMinimalPngBuffer(1920, 1080, 0x11);
      const lowResBuf = makeMinimalPngBuffer(640, 360, 0x22);
      const squareBuf = makeMinimalPngBuffer(1080, 1080, 0x33);
      const dupBuf = Buffer.from(okBuf); // exact SHA-256 duplicate of okBuf
      const untaggedBuf = makeMinimalPngBuffer(1920, 1080, 0x44);

      fs.writeFileSync(path.join(fakeArchiveRoot, 'kenan', 'ok_temple.png'), okBuf);
      fs.writeFileSync(path.join(fakeArchiveRoot, 'kenan', 'low_res_sample.png'), lowResBuf);
      fs.writeFileSync(path.join(fakeArchiveRoot, 'kenan', 'square_sample.png'), squareBuf);
      fs.writeFileSync(path.join(fakeArchiveRoot, 'kenan', 'ok_temple_copy.png'), dupBuf);
      fs.writeFileSync(path.join(fakeArchiveRoot, 'genel', 'untagged_scene.png'), untaggedBuf);

      fs.writeFileSync(
        fakeLocalLibJson,
        JSON.stringify(
          {
            version: '1.0',
            items: [
              {
                id: 'arch_ok_1',
                filePath: path.join(fakeArchiveRoot, 'kenan', 'ok_temple.png'),
                filename: 'ok_temple.png',
                mediaKind: 'image',
                category: 'kenan',
                era: 'Tunç Çağı',
                titleTr: 'Kenan Tapınağı',
                tagsTr: ['kenan', 'tapınak'],
                tagsEn: ['canaan', 'temple'],
              },
            ],
          },
          null,
          2
        )
      );

      // 3a. List & quality flags
      const listed = await listArchiveItems({
        mediaLibraryRoot: fakeArchiveRoot,
        localLibraryJsonPath: fakeLocalLibJson,
      });
      assert.equal(listed.stats.total, 5, 'Should scan all 5 files in fake media-library');
      const byName = new Map(listed.items.map((it) => [it.filename, it]));
      assert.ok(byName.get('low_res_sample.png')?.qualityFlags.includes('low_res'), 'low_res flag expected');
      assert.ok(byName.get('square_sample.png')?.qualityFlags.includes('non_16_9'), 'non_16_9 flag expected');
      assert.ok(byName.get('ok_temple.png')?.qualityFlags.includes('duplicate'), 'duplicate flag expected');
      assert.ok(byName.get('ok_temple_copy.png')?.qualityFlags.includes('duplicate'), 'duplicate copy flag expected');
      assert.ok(byName.get('untagged_scene.png')?.qualityFlags.includes('untagged'), 'untagged flag expected');

      // 3b. PATCH metadata (tasnif)
      const untaggedItem = byName.get('untagged_scene.png')!;
      const patched = await updateArchiveItemMeta({
        id: untaggedItem.id,
        patch: {
          category: 'mezopotamya',
          era: 'MÖ 1200',
          tagsTr: ['tablet', 'kil'],
          qualityNote: 'Yüksek kontrastlı temiz sahne',
        },
        mediaLibraryRoot: fakeArchiveRoot,
        localLibraryJsonPath: fakeLocalLibJson,
      });
      assert.equal(patched.category, 'mezopotamya');
      assert.equal(patched.era, 'MÖ 1200');
      assert.ok(patched.qualityFlags.includes('ok'), 'Tagged 1920x1080 unique item must now be ok');

      // 3c. Export approved project AI media (copy-only + SHA-256 dedup + critical QA exclusion)
      const projApprovedImg = path.join(fakeProjMediaDir, 'scene_01_ai_baal.png');
      const projRejectedImg = path.join(fakeProjMediaDir, 'scene_02_ai_bad.png');
      const projStockImg = path.join(fakeProjMediaDir, 'scene_03_stock.png');
      fs.writeFileSync(projApprovedImg, makeMinimalPngBuffer(1920, 1080, 0x77));
      fs.writeFileSync(projRejectedImg, makeMinimalPngBuffer(1920, 1080, 0x88));
      fs.writeFileSync(projStockImg, makeMinimalPngBuffer(1920, 1080, 0x99));

      fs.writeFileSync(
        path.join(fakeProjDir, 'timeline.json'),
        JSON.stringify(
          {
            title: 'Demo Baal Belgeseli',
            eraAnchor: { era: 'Tunç Çağı' },
            scenes: [
              {
                id: 'p1',
                orderNumber: 1,
                mediaType: 'ai_image',
                filename: 'media/scene_01_ai_baal.png',
                cleanTitle: 'Baal Tapınağı',
              },
              {
                id: 'p2',
                orderNumber: 2,
                mediaType: 'ai_image',
                filename: 'media/scene_02_ai_bad.png',
                cleanTitle: 'Kusurlu Sahne',
              },
              {
                id: 'p3',
                orderNumber: 3,
                mediaType: 'stock_photo',
                source: 'pexels',
                filename: 'media/scene_03_stock.png',
                cleanTitle: 'Stok Foto',
              },
            ],
          },
          null,
          2
        )
      );
      fs.writeFileSync(
        path.join(fakeProjDir, 'qa_audit_report.json'),
        JSON.stringify(
          {
            issues: [{ sceneIndex: 1, severity: 'critical', dismissed: false }],
          },
          null,
          2
        )
      );

      const exp1 = await exportApprovedProjectMediaToArchive({
        projectSlug: 'demo_belgeseli',
        projectDir: fakeProjDir,
        mediaLibraryRoot: fakeArchiveRoot,
        localLibraryJsonPath: fakeLocalLibJson,
      });
      assert.equal(exp1.exportedCount, 1, 'Only 1 approved AI image should export');
      assert.equal(exp1.skippedLowQualityOrExcludedCount, 2, 'Critical QA AI scene and stock_photo must be excluded');
      assert.ok(fs.existsSync(projApprovedImg), 'Project source file MUST remain untouched in projects/');

      // Re-exporting must skip as SHA-256 duplicate
      const exp2 = await exportApprovedProjectMediaToArchive({
        projectSlug: 'demo_belgeseli',
        projectDir: fakeProjDir,
        mediaLibraryRoot: fakeArchiveRoot,
        localLibraryJsonPath: fakeLocalLibJson,
      });
      assert.equal(exp2.exportedCount, 0);
      assert.equal(exp2.skippedDuplicateCount, 1, 'Duplicate SHA-256 export must be skipped');

      // 3d. Delete root-jail & project isolation tests
      const traversalCheck = resolveStrictlyInsideMediaLibrary(
        fakeArchiveRoot,
        '../projects/demo_belgeseli/media/scene_01_ai_baal.png'
      );
      assert.equal(traversalCheck.safe, false, 'Path traversal to projects/ MUST be blocked');

      // Symlink escape test (Windows non-admin throws EPERM on file symlinks)
      const escapeLink = path.join(fakeArchiveRoot, 'kenan', 'evil_escape_link.png');
      let hasSymlink = false;
      try {
        fs.symlinkSync(projApprovedImg, escapeLink);
        hasSymlink = true;
      } catch (err: any) {
        if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
      }

      const badDel = await deleteArchiveItems({
        ids: ['../projects/demo_belgeseli/media/scene_01_ai_baal.png'],
        relPaths: [
          '../projects/demo_belgeseli/media/scene_01_ai_baal.png',
          projApprovedImg,
          ...(hasSymlink ? ['kenan/evil_escape_link.png'] : []),
        ],
        mediaLibraryRoot: fakeArchiveRoot,
        localLibraryJsonPath: fakeLocalLibJson,
      });
      assert.equal(badDel.deletedCount, 0, 'Zero files may be deleted on traversal/project/symlink escape attempts');
      assert.ok(badDel.rejected.length >= (hasSymlink ? 3 : 2));
      assert.ok(fs.existsSync(projApprovedImg), 'projects/demo_belgeseli file MUST remain 100% intact');

      // Legitimate delete inside media-library/
      const dupItem = byName.get('ok_temple_copy.png')!;
      const goodDel = await deleteArchiveItems({
        ids: [dupItem.id],
        mediaLibraryRoot: fakeArchiveRoot,
        localLibraryJsonPath: fakeLocalLibJson,
      });
      assert.equal(goodDel.deletedCount, 1);
      assert.equal(fs.existsSync(path.join(fakeArchiveRoot, 'kenan', 'ok_temple_copy.png')), false);
      assert.ok(fs.existsSync(projApprovedImg), 'Project file still 100% intact after archive delete');
    });

    console.log('\n=== SUITE 4: Kılavuz HTML & Anayasa Koruma Kalkanları ===');

    await check('Manual HTML has 0 CDN, >=9 inline <svg>, v4.9.7, v4.8.2 and (00:23)', () => {
      const html = fs.readFileSync(
        path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      const externalCdnMatches = html.match(/https?:\/\//gi) || [];
      assert.equal(
        externalCdnMatches.length,
        0,
        `Manual HTML must have 0 external CDN URLs, found: ${externalCdnMatches.slice(0, 5).join(', ')}`
      );
      const svgCount = (html.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Manual HTML must have >=9 inline <svg>, found ${svgCount}`);
      assert.ok(html.includes('v4.9.7'), 'Manual HTML must include v4.9.7');
      assert.ok(html.includes('v4.8.2'), 'Manual HTML must preserve v4.8.2');
      assert.ok(html.includes('(00:23)'), 'Manual HTML must preserve (00:23)');
    });

    await check('server.ts preserves BRAND_INTRO_CACHE_VERSION = v4.8.2 and allowFlashFallback: false', () => {
      const serverTs = fs.readFileSync(path.join(REPO_ROOT, 'belgeselci', 'server.ts'), 'utf-8');
      assert.ok(
        serverTs.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
        'BRAND_INTRO_CACHE_VERSION must stay v4.8.2'
      );
      const editorApiTs = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci', 'src', 'services', 'editorApi.ts'),
        'utf-8'
      );
      assert.ok(
        editorApiTs.includes('allowFlashFallback: false'),
        'allowFlashFallback: false default must be preserved'
      );
    });

    console.log(`\nALL v4.9.7 TS TESTS PASSED (${passed} checks, 0 LLM calls).`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runSuite().catch((err) => {
  console.error('\n[FAIL] v4.9.7 test suite failed:', err);
  process.exit(1);
});
