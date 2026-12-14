import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAutopilotPlanWithOmni,
  computeAutopilotPlan,
} from '../src/utils/workflowGuide.ts';
import { evaluateOmniVideoStepOutcome } from '../src/utils/autopilotProgress.ts';
import { getHarnessStats, loadHarness } from '../server/harnessLoader.ts';
import { resolveCustomHtmlConcurrency } from '../server/customHtmlPool.ts';
import {
  clearDHashCache,
  clearMediaFingerprintCache,
} from '../server/mediaFingerprint.ts';
import {
  detectCrossProjectMusicLeak,
  runDeterministicPreAudit,
  runLocalPreChecks,
  sanitizeCrossProjectMusicFromTimeline,
  type AuditTimelineDocument,
  type AuditTimelineScene,
} from '../server/qualityAuditor.ts';
import {
  containsMinorSubjectForOmniVideo,
  sanitizeOmniVideoPromptForSafety,
  selectGoldenVideoScenes,
  type VideoDirectorSceneInput,
} from '../server/videoDirector.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function runFfmpegSync(args: string[]): void {
  execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
  });
}

function writeSyntheticPpm(filePath: string, mode: 'parchment' | 'temple' | 'storm'): void {
  const width = 320;
  const height = 180;
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`, 'ascii');
  const rgb = Buffer.alloc(width * height * 3);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      if (mode === 'parchment') {
        // High-contrast card border + inner document block that yields identical dHash across templates
        const inCard = x >= 40 && x <= 280 && y >= 24 && y <= 156;
        const headerBand = inCard && y >= 34 && y <= 50;
        const v = headerBand ? 185 : inCard ? 235 : 22;
        rgb[idx] = v;
        rgb[idx + 1] = Math.max(0, v - 12);
        rgb[idx + 2] = Math.max(0, v - 28);
      } else if (mode === 'temple') {
        const band = (Math.floor(x / 32) + Math.floor(y / 28) * 2) % 3 === 0 ? 220 : 35;
        const pillar = x > 110 && x < 150 && y > 20 && y < 160 ? 245 : band;
        rgb[idx] = pillar;
        rgb[idx + 1] = Math.max(0, pillar - 18);
        rgb[idx + 2] = 100;
      } else {
        const wave = Math.sin(x * 0.1 + Math.cos(y * 0.08) * 2.3) > 0 ? 230 : 25;
        rgb[idx] = 255 - wave;
        rgb[idx + 1] = wave;
        rgb[idx + 2] = (wave + x) % 255;
      }
    }
  }
  fs.writeFileSync(filePath, Buffer.concat([header, rgb]));
}

async function runTests() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v490-excellence-'));
  let passed = 0;

  const test = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  try {
    clearMediaFingerprintCache();
    clearDHashCache();
    console.log('=== Belgesel Stüdyosu v4.9.0 — Zero-Waste Colab & Pipeline Excellence Testleri ===');

    // =========================================================================
    // SÜTUN 1: Otopilot LLM-İlk Sırası, Final YZ Paketi, Harness & Concurrency
    // =========================================================================
    await test('Sütun 1A: Otopilot LLM-İlk prepare_omni_video_jobs (Adım 1) + 0-LLM video adımı', () => {
      const basePlan = computeAutopilotPlan({
        projectSlug: 'baal_tmp',
        transcriptSegments: [],
        chapterTitles: [],
        scenes: [
          {
            id: 'sc_1',
            orderNumber: 1,
            cleanTitle: 'Ugarit Tapınağı',
            startSec: 0,
            endSec: 10,
            durationSec: 10,
            mediaType: 'ai_image',
            filename: '',
            status: 'pending',
          } as never,
        ],
      });

      // Without existing video_jobs.json -> prepare_omni_video_jobs MUST be index 0 (before generate_missing_ai_images!)
      const planFresh = buildAutopilotPlanWithOmni(basePlan, {
        includeOmniVideo: true,
        sceneCount: 1,
        maxClips: 8,
        durationSec: 8,
        hasReadyJobsFile: false,
      });
      assert.equal(planFresh.tasks[0].id, 'prepare_omni_video_jobs');
      assert.equal(planFresh.tasks[0].needsLlm, true);
      const imgIdx = planFresh.tasks.findIndex((t) => t.id === 'generate_missing_ai_images');
      const vidIdx = planFresh.tasks.findIndex((t) => t.id === 'generate_omni_videos');
      assert.ok(imgIdx > 0, 'generate_missing_ai_images must run AFTER prepare_omni_video_jobs');
      assert.ok(vidIdx > imgIdx, 'generate_omni_videos must run AFTER images');
      assert.equal(planFresh.tasks[vidIdx].needsLlm, false, 'generate_omni_videos must be 0-LLM once prepare runs first');

      // With existing ready video_jobs.json -> skip prepare_omni_video_jobs, 0 LLM needed!
      const planExisting = buildAutopilotPlanWithOmni(basePlan, {
        includeOmniVideo: true,
        sceneCount: 1,
        maxClips: 8,
        durationSec: 8,
        hasReadyJobsFile: true,
        pendingExistingCount: 4,
      });
      assert.ok(!planExisting.tasks.some((t) => t.id === 'prepare_omni_video_jobs'));
      assert.equal(planExisting.needsLlm, false);

      // Verify green Colab shutdown banner in AutopilotModal.tsx
      const autopilotSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'AutopilotModal.tsx'),
        'utf-8'
      );
      assert.ok(
        autopilotSrc.includes("task.id === 'prepare_omni_video_jobs'"),
        'AutopilotModal must execute prepare_omni_video_jobs'
      );
      assert.ok(
        autopilotSrc.includes('Tüm LLM/Colab prompt işleri tamamlandı — Colab kullanıyorsanız şu an güvenle') &&
          autopilotSrc.includes('kapatabilirsiniz! Görseller ve videolar 0-LLM ile arkadan tamamlanacak.'),
        'AutopilotModal must display the exact green Colab shutdown banner after LLM steps finish'
      );
    });

    await test('Sütun 1A (Python): AIStudioBot/timeline_adapter.py altın I2V görsellerini kuyruğun en başına alır', () => {
      const pyProjDir = path.join(tmpRoot, 'py_priority_proj');
      fs.mkdirSync(pyProjDir, { recursive: true });
      fs.writeFileSync(
        path.join(pyProjDir, 'timeline.json'),
        JSON.stringify({
          scenes: [
            { id: 'sc_1', orderNumber: 1, cleanTitle: 'Normal 1', mediaType: 'ai_image', status: 'pending', imagePrompt: 'stone road' },
            { id: 'sc_2', orderNumber: 2, cleanTitle: 'Normal 2', mediaType: 'ai_image', status: 'pending', imagePrompt: 'desert dunes' },
            { id: 'sc_3', orderNumber: 3, cleanTitle: 'Altın Tapınak', mediaType: 'ai_image', status: 'pending', imagePrompt: 'temple storm' },
            { id: 'sc_4', orderNumber: 4, cleanTitle: 'Çocuklu T2V Sahne', mediaType: 'ai_image', status: 'pending', imagePrompt: 'family scene' },
            { id: 'sc_5', orderNumber: 5, cleanTitle: 'Altın Dağ', mediaType: 'ai_image', status: 'pending', imagePrompt: 'mountain lightning' },
          ],
        }),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(pyProjDir, 'video_jobs.json'),
        JSON.stringify([
          { sceneIndex: 3, sceneId: 'sc_3', title: 'Altın Tapınak', prompt: 'storm', durationSec: 8, outputFilename: '003.mp4' },
          { sceneIndex: 4, sceneId: 'sc_4', title: 'Çocuklu T2V Sahne', prompt: 'ruins', imagePath: null, durationSec: 8, outputFilename: '004.mp4' },
          { sceneIndex: 5, sceneId: 'sc_5', title: 'Altın Dağ', prompt: 'lightning', durationSec: 8, outputFilename: '005.mp4' },
        ]),
        'utf-8'
      );

      const pyScript = [
        'import json, sys',
        'from pathlib import Path',
        `sys.path.insert(0, r'${path.join(WORKSPACE_ROOT, 'AIStudioBot')}')`,
        'from timeline_adapter import timeline_yukle, timeline_sahnelerini_getir',
        `p = Path(r'${pyProjDir}')`,
        'data = timeline_yukle(p / "timeline.json")',
        'scenes = timeline_sahnelerini_getir(data, gorev="images", project_dir=p)',
        'print(json.dumps([s["orderNumber"] for s in scenes]))',
      ].join('\n');

      const pyBin = process.platform === 'win32' ? 'python' : 'python3';
      const out = execFileSync(pyBin, ['-c', pyScript], { encoding: 'utf-8', timeout: 15_000 }).trim();
      const orderNums = JSON.parse(out) as number[];
      assert.deepEqual(
        orderNums,
        [3, 5, 1, 2, 4],
        `Expected golden I2V scenes [3, 5] first (and minor imagePath:null scene 4 NOT promoted), got ${JSON.stringify(orderNums)}`
      );
    });

    await test('Sütun 1B: Tek-Tık Final YZ Paketi (Son Kontrol + Yayın Paketi) + Colab kapatma uyarısı', () => {
      const packagerSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'YoutubePackagerModal.tsx'),
        'utf-8'
      );
      const appSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'App.tsx'),
        'utf-8'
      );
      const bundleSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'FinalAiBundleModal.tsx'),
        'utf-8'
      );
      assert.ok(
        packagerSrc.includes('⚡ Önce YZ Son Kontrol + Yayın Paketi (Colab Tek Oturum)'),
        'YoutubePackagerModal must expose unified 1-click Final YZ Paketi trigger'
      );
      assert.ok(appSrc.includes('FinalAiBundleModal'), 'App must mount FinalAiBundleModal');
      assert.ok(
        bundleSrc.includes('startQualityAudit') &&
          bundleSrc.includes('generateYoutubePackageApi') &&
          bundleSrc.includes('auditYoutubePackage'),
        'FinalAiBundleModal must run QA Audit -> YouTube Packager + 0-LLM 5-check self-auditor sequentially'
      );
      assert.ok(
        bundleSrc.includes("🎉 Tüm YZ Final işleri bitti — compute unit harcamamak için Colab'ı şimdi kapatın (Runtime → Disconnect and delete runtime)!"),
        'FinalAiBundleModal must render the exact Colab shutdown banner on completion'
      );
    });

    await test('Sütun 1C: Harness (01..08) %20-30 token sıkıştırma, keskin kurallar & Gemini/Colab concurrency', () => {
      const stats = getHarnessStats();
      assert.equal(stats.harnesses.length, 8);
      // Previously 6394 tokens -> >=20% reduction means <= 5115 tokens
      assert.ok(
        stats.totalEstimatedTokens <= 5115 && stats.totalEstimatedTokens >= 3800,
        `Expected total harness tokens in [3800, 5115] (>=20% reduction from 6394), got ${stats.totalEstimatedTokens}`
      );

      const h04 = loadHarness('qa_auditor');
      assert.ok(h04.includes('highlighter_doc') && h04.includes('split_compare'));

      const h06 = loadHarness('youtube_packager');
      assert.ok(
        h06.includes('0 HASHTAG') &&
          h06.includes('5–7') &&
          h06.includes('00:00') &&
          h06.includes('BELGESEL İÇERİK & KANIT ÖZETİ') &&
          h06.includes('Saygılı Merak') &&
          h06.includes('Sabitlenecek İlk Yorum')
      );

      const h07 = loadHarness('video_director');
      assert.ok(h07.includes('photorealistic children / family / minors'));

      const h08 = loadHarness('music_director');
      assert.ok(h08.includes('Lyria 3.5') && h08.includes('0 vokal') && h08.includes('sızıntı'));

      // Concurrency discipline: Gemini multi-key up to 3x, Colab strictly 1!
      assert.equal(resolveCustomHtmlConcurrency({ provider: 'gemini', availableGeminiKeyCount: 3 }), 3);
      assert.equal(resolveCustomHtmlConcurrency({ provider: 'gemini_with_custom_fallback', availableGeminiKeyCount: 2 }), 2);
      assert.equal(resolveCustomHtmlConcurrency({ provider: 'custom_openai', availableGeminiKeyCount: 5 }), 1);
      assert.equal(resolveCustomHtmlConcurrency({ provider: 'custom_with_gemini_fallback', availableGeminiKeyCount: 5 }), 1);
    });

    // =========================================================================
    // SÜTUN 2: Sıfır Sahte-Pozitif Duble Medya & Motion Şablon Çeşitliliği
    // =========================================================================
    await test('Sütun 2A & 2B: Farklı metinli highlighter_doc/split_compare 0 sahte duble + gerçek çapraz-format HÂLÂ yakalanır', async () => {
      const projDir = path.join(tmpRoot, 'dhash_shield_proj');
      const motionDir = path.join(projDir, 'media', 'motion');
      const imgDir = path.join(projDir, 'media', 'images');
      const vidDir = path.join(projDir, 'media', 'ai_videos');
      fs.mkdirSync(motionDir, { recursive: true });
      fs.mkdirSync(imgDir, { recursive: true });
      fs.mkdirSync(vidDir, { recursive: true });

      const ppmParch = path.join(tmpRoot, 'parch.ppm');
      const ppmTemple = path.join(tmpRoot, 'temple.ppm');
      writeSyntheticPpm(ppmParch, 'parchment');
      writeSyntheticPpm(ppmTemple, 'temple');

      const imgParch = path.join(tmpRoot, 'parch.jpg');
      const imgTemple = path.join(imgDir, '30_temple.jpg');
      const imgLivingCopy = path.join(imgDir, '72_living_archive.png');
      runFfmpegSync(['-i', ppmParch, '-q:v', '2', imgParch]);
      runFfmpegSync(['-i', ppmTemple, '-q:v', '2', imgTemple]);
      runFfmpegSync(['-i', ppmTemple, imgLivingCopy]);

      // Create identical-dHash MP4 outputs for highlighter_doc (#4, #41) and split_compare (#11, #133)
      const hl4 = path.join(motionDir, '04_highlighter_doc.mp4');
      const hl41 = path.join(motionDir, '41_highlighter_doc.mp4');
      const sc11 = path.join(motionDir, '11_split_compare.mp4');
      const sc133 = path.join(motionDir, '133_split_compare.mp4');
      const living72 = path.join(motionDir, '72_living_photo.mp4');
      const omni55 = path.join(vidDir, '55_omni_temple.mp4');

      runFfmpegSync(['-loop', '1', '-t', '1.0', '-i', imgParch, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', hl4]);
      fs.copyFileSync(hl4, hl41);
      // Make bytes slightly different via metadata so Pass 2 SHA-256 doesn't collide, forcing Pass 3 dHash!
      runFfmpegSync(['-loop', '1', '-t', '1.2', '-i', imgParch, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', hl41]);
      runFfmpegSync(['-loop', '1', '-t', '1.4', '-i', imgParch, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', sc11]);
      runFfmpegSync(['-loop', '1', '-t', '1.6', '-i', imgParch, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', sc133]);
      runFfmpegSync(['-loop', '1', '-t', '1.0', '-i', imgTemple, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', living72]);
      runFfmpegSync(['-loop', '1', '-t', '1.2', '-i', imgTemple, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', omni55]);

      const scenes: AuditTimelineScene[] = [
        {
          id: 's4',
          orderNumber: 4,
          cleanTitle: 'Ugarit Tablet Alıntısı 1',
          mediaType: 'motion_graphic',
          filename: 'media/motion/04_highlighter_doc.mp4',
          motionSpec: {
            template: 'highlighter_doc',
            renderedPath: 'media/motion/04_highlighter_doc.mp4',
            data: { excerpt: 'Bulutların binicisi Baal fırtınayı getirir.', sourceLabel: 'KTU 1.4' },
          },
        },
        {
          id: 's41',
          orderNumber: 41,
          cleanTitle: 'Ugarit Tablet Alıntısı 2',
          mediaType: 'motion_graphic',
          filename: 'media/motion/41_highlighter_doc.mp4',
          motionSpec: {
            template: 'highlighter_doc',
            renderedPath: 'media/motion/41_highlighter_doc.mp4',
            data: { excerpt: 'Kraliyette kuraklık yedi yıl sürdü ve tarlalar çatladı.', sourceLabel: 'KTU 1.6' },
          },
        },
        {
          id: 's11',
          orderNumber: 11,
          cleanTitle: 'Kenan vs Mezopotamya Karşılaştırma',
          mediaType: 'motion_graphic',
          filename: 'media/motion/11_split_compare.mp4',
          motionSpec: {
            template: 'split_compare',
            renderedPath: 'media/motion/11_split_compare.mp4',
            data: { leftTitle: 'Kenan', rightTitle: 'Mezopotamya' },
          },
        },
        {
          id: 's133',
          orderNumber: 133,
          cleanTitle: 'Baal vs Mot Karşılaştırma',
          mediaType: 'motion_graphic',
          filename: 'media/motion/133_split_compare.mp4',
          motionSpec: {
            template: 'split_compare',
            renderedPath: 'media/motion/133_split_compare.mp4',
            data: { leftTitle: 'Baal (Yaşam)', rightTitle: 'Mot (Kuraklık)' },
          },
        },
        // REAL cross-format duplicates that MUST still be caught!
        {
          id: 's30',
          orderNumber: 30,
          cleanTitle: 'Tapınak Fotoğrafı',
          mediaType: 'stock_image',
          filename: 'media/images/30_temple.jpg',
        },
        {
          id: 's72',
          orderNumber: 72,
          cleanTitle: 'Canlı Fotoğraf Tapınak',
          mediaType: 'motion_graphic',
          filename: 'media/motion/72_living_photo.mp4',
          motionSpec: {
            template: 'living_photo',
            renderedPath: 'media/motion/72_living_photo.mp4',
            data: { imagePath: 'media/images/72_living_archive.png' },
          },
        },
        {
          id: 's55',
          orderNumber: 55,
          cleanTitle: 'Omni Video Tapınak',
          mediaType: 'ai_video',
          filename: 'media/ai_videos/55_omni_temple.mp4',
        },
      ];

      const issues = await runLocalPreChecks({ projectDir: projDir, scenes });
      const dups = issues.filter((i) => i.category === 'duplicate_media');

      assert.equal(dups.find((i) => i.orderNumber === 41), undefined, 'Distinct highlighter_doc #41 must NOT be flagged as duplicate');
      assert.equal(dups.find((i) => i.orderNumber === 133), undefined, 'Distinct split_compare #133 must NOT be flagged as duplicate');
      assert.ok(dups.find((i) => i.orderNumber === 72), 'living_photo #72 sharing photo with stock #30 MUST still be caught!');
      assert.ok(dups.find((i) => i.orderNumber === 55), 'Cross-format JPG #30 <-> MP4 #55 MUST still be caught!');

      // 2B: Verify deterministic variety & 0 Math.random() in highlighter_doc.html & split_compare.html
      const hlHtml = fs.readFileSync(path.join(WORKSPACE_ROOT, 'motion-engine', 'templates', 'highlighter_doc.html'), 'utf-8');
      const scHtml = fs.readFileSync(path.join(WORKSPACE_ROOT, 'motion-engine', 'templates', 'split_compare.html'), 'utf-8');
      assert.ok(hlHtml.includes('hl-var-1') && hlHtml.includes('deterministicVariantIndex'));
      assert.ok(scHtml.includes('sc-var-1') && scHtml.includes('deterministicVariantIndex'));
      assert.equal(/Math\.random\s*\(|setInterval\s*\(/.test(hlHtml), false, 'highlighter_doc.html must have 0 Math.random / setInterval');
      assert.equal(/Math\.random\s*\(|setInterval\s*\(/.test(scHtml), false, 'split_compare.html must have 0 Math.random / setInterval');
    });

    // =========================================================================
    // SÜTUN 3: Dürüst Omni Kota Zırhı & Aile/Çocuk Kalkanı
    // =========================================================================
    await test('Sütun 3A: quotaHit durumunda asla yeşil done değil dürüst amber kota uyarısı', () => {
      const quotaRes = evaluateOmniVideoStepOutcome({
        finalStatus: 'error',
        quotaHit: true,
        readyCount: 2,
        totalCount: 8,
        pendingCount: 6,
      });
      assert.equal(quotaRes.stepStatus, 'partial');
      assert.equal(quotaRes.isPartialOrError, true);
      assert.equal(quotaRes.isQuotaHit, true);
      assert.ok(
        quotaRes.quotaBannerText?.includes('⏳ Günlük Omni kotası doldu (2/8 hazır, 6 video bekliyor'),
        `Unexpected quota banner: ${quotaRes.quotaBannerText}`
      );

      // Even if status returned 'done' with 0/8 produced, must NOT return green 'done'!
      const incompleteRes = evaluateOmniVideoStepOutcome({
        finalStatus: 'done',
        quotaHit: false,
        readyCount: 0,
        totalCount: 8,
        pendingCount: 8,
      });
      assert.equal(incompleteRes.stepStatus, 'partial');
      assert.equal(incompleteRes.isPartialOrError, true);

      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      const botSrc = fs.readFileSync(path.join(WORKSPACE_ROOT, 'AIStudioBot', 'bot.py'), 'utf-8');
      assert.ok(botSrc.includes('[AIStudioBot] [KOTA_DOLDU] Omni Video günlük kotası doldu'));
      assert.ok(serverSrc.includes('job.quotaHit = true'));
    });

    await test('Sütun 3B: family / aile / mother / father / parents / orphan / yetim kalkanı + 0 false positive', () => {
      assert.equal(containsMinorSubjectForOmniVideo({ imagePrompt: 'An ancient farming family working in the field' }), true);
      assert.equal(containsMinorSubjectForOmniVideo({ title: 'Antik Kenan ailesi ve hasat' }), true);
      assert.equal(containsMinorSubjectForOmniVideo({ imagePrompt: 'A mother and father watching the harvest' }), true);
      assert.equal(containsMinorSubjectForOmniVideo({ imagePrompt: 'Parents standing by stone doorway' }), true);
      assert.equal(containsMinorSubjectForOmniVideo({ matchedExcerpt: 'Savaş sonrası yetim kalanlar' }), true);
      assert.equal(containsMinorSubjectForOmniVideo({ imagePrompt: 'An orphan in the courtyard' }), true);

      // Zero false positives on similar documentary words
      assert.equal(
        containsMinorSubjectForOmniVideo({
          title: 'Babil ve Kızıl Gün Batımı',
          matchedExcerpt: 'Son bölümde devasa taş boyutları incelenir.',
          imagePrompt: 'Wide aerial shot of Babylonian ziggurat ruins under crimson clouds',
        }),
        false
      );

      const cleaned = sanitizeOmniVideoPromptForSafety(
        'Slow dolly toward a farming family and parents standing near stone walls'
      );
      assert.equal(containsMinorSubjectForOmniVideo({ imagePrompt: cleaned }), false);

      // Golden selector penalizes farming family and forces T2V + imagePath: null if selected
      const scenes: VideoDirectorSceneInput[] = [
        {
          id: 'sc_family',
          orderNumber: 1,
          title: 'Cold Open: Çiftçi Ailesi',
          imagePrompt: 'A farming family praying for rain in Canaan',
          startSec: 0,
          endSec: 10,
          durationSec: 10,
          mediaType: 'ai_image',
          imagePath: 'media/images/001_family.jpg',
        },
        {
          id: 'sc_temple',
          orderNumber: 2,
          title: 'Ugarit Fırtına Tapınağı',
          imagePrompt: 'Wide atmospheric shot of ancient basalt temple ruins under storm clouds',
          startSec: 10,
          endSec: 20,
          durationSec: 10,
          mediaType: 'ai_image',
          imagePath: 'media/images/002_temple.jpg',
        },
      ];
      const top1 = selectGoldenVideoScenes(scenes, 1, 8);
      assert.equal(top1[0].sceneId, 'sc_temple');
      const all2 = selectGoldenVideoScenes(scenes, 2, 8);
      const fam = all2.find((s) => s.sceneId === 'sc_family');
      assert.ok(fam);
      assert.equal(fam.generationType, 'text_to_video');
      assert.strictEqual(fam.imagePath, null);
    });

    // =========================================================================
    // SÜTUN 4: Proje İzolasyonu & Cross-Project BGM Sızıntı Önleme
    // =========================================================================
    await test('Sütun 4: Cross-project BGM izolasyonu (Göbeklitepe BGM başka projeye ASLA sızmaz)', async () => {
      const fakeProjectsRoot = path.join(tmpRoot, 'projects');
      const fakeBrandDir = path.join(tmpRoot, 'brand-assets');
      const fakeBrandMusicDir = path.join(fakeBrandDir, 'music');
      const gobekliDir = path.join(fakeProjectsRoot, 'gobeklitepe_belgeseli');
      const baalDir = path.join(fakeProjectsRoot, 'baal_belgeseli');

      fs.mkdirSync(fakeBrandMusicDir, { recursive: true });
      fs.mkdirSync(path.join(gobekliDir, 'music'), { recursive: true });
      fs.mkdirSync(baalDir, { recursive: true });

      // Simulate global brand-assets/music containing Göbeklitepe soundtrack + brand_config.json pointing to it!
      fs.writeFileSync(path.join(fakeBrandMusicDir, 'Gobekli_Tepe_Ritual_Soundtrack.mp3'), Buffer.alloc(1024, 1));
      fs.writeFileSync(
        path.join(fakeBrandDir, 'brand_config.json'),
        JSON.stringify({ musicEnabled: true, musicTracks: ['Gobekli_Tepe_Ritual_Soundtrack.mp3'] }),
        'utf-8'
      );
      fs.writeFileSync(path.join(baalDir, 'input.mp3'), Buffer.alloc(1024, 2));

      // 1) Clean Baal project with NO BGM in its own timeline.json must NOT inherit Göbeklitepe soundtrack!
      const baalCleanTimeline: AuditTimelineDocument = {
        projectSlug: 'baal_belgeseli',
        audioFile: 'input.mp3',
        scenes: [],
      };
      const cleanAudit = await runDeterministicPreAudit({
        projectDir: baalDir,
        timeline: baalCleanTimeline,
        brandMusicDir: fakeBrandMusicDir,
        checkRenderedOutputMp4: false,
      });
      assert.equal(cleanAudit.productionAudit.audioHealth.hasSelectedMusic, false);
      assert.equal(cleanAudit.productionAudit.audioHealth.selectedMusicName, undefined);

      // 2) Polluted Baal timeline referencing projects/gobeklitepe_belgeseli/... MUST trigger leak warning & auto-clean!
      const foreignPath = 'projects/gobeklitepe_belgeseli/music/Gobekli_Tepe_Ritual_Soundtrack.mp3';
      const leakCheck = detectCrossProjectMusicLeak(foreignPath, baalDir, 'baal_belgeseli');
      assert.equal(leakCheck.isCrossProject, true);
      assert.equal(leakCheck.foreignProjectSlug, 'gobeklitepe_belgeseli');

      const pollutedTimeline: AuditTimelineDocument = {
        projectSlug: 'baal_belgeseli',
        audioFile: 'input.mp3',
        selectedMusic: foreignPath,
        brandPackaging: {
          musicEnabled: true,
          musicTracks: [foreignPath],
        },
        scenes: [],
      };
      const pollutedAudit = await runDeterministicPreAudit({
        projectDir: baalDir,
        timeline: pollutedTimeline,
        brandMusicDir: fakeBrandMusicDir,
        checkRenderedOutputMp4: false,
      });
      assert.equal(pollutedAudit.productionAudit.audioHealth.hasSelectedMusic, false);
      assert.equal(
        pollutedAudit.productionAudit.audioHealth.crossProjectMusicLeak?.foreignProjectSlug,
        'gobeklitepe_belgeseli'
      );
      assert.ok(
        pollutedAudit.productionAudit.audioHealth.warnings.some((w) =>
          /Başka projeye ait fon müziği/i.test(w)
        )
      );

      const { cleanedTimeline, removedPaths } = sanitizeCrossProjectMusicFromTimeline(
        pollutedTimeline,
        baalDir,
        'baal_belgeseli'
      );
      assert.equal(removedPaths.length, 2);
      assert.equal(cleanedTimeline.selectedMusic, undefined);
      assert.deepEqual(cleanedTimeline.brandPackaging?.musicTracks, []);
    });

    // =========================================================================
    // SÜTUN 5: Kılavuz & Anayasa Kontrolleri
    // =========================================================================
    await test('Sütun 5: Kılavuz (0 CDN, >=9 SVG, v4.9.0/v4.8.2/(00:23)) & Anayasa Korumaları', () => {
      const guideHtml = fs.readFileSync(
        path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      const externalUrls = guideHtml.match(/https?:\/\/[^\s"'<>]+/gi) || [];
      assert.equal(externalUrls.length, 0, `Guide must have 0 CDN/external URLs, found: ${externalUrls.join(', ')}`);

      const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Guide must have >=9 inline SVGs, found ${svgCount}`);

      for (const token of ['v4.9.0', 'v4.8.6', 'v4.8.2', '(00:23)', 'Zero-Waste', 'Final YZ Paketi']) {
        assert.ok(guideHtml.includes(token), `Guide missing required token: ${token}`);
      }

      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      assert.ok(serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"));
      assert.ok(serverSrc.includes('allowFlashFallback: false'));
    });

    console.log(`\n✅ TÜM v4.9.0 PIPELINE EXCELLENCE TESTLERİ GEÇTİ (${passed}/${passed} PASS)`);
  } finally {
    clearMediaFingerprintCache();
    clearDHashCache();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('❌ TEST FAILED:', err);
  process.exit(1);
});
