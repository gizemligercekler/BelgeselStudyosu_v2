/**
 * v4.4-C Isolated Test Suite:
 *  - 8-Dimensional Forensic QA Harness (`04_qa_auditor.md`) & Token Budget (~950-1150)
 *  - Expanded 0-Quota Deterministic Pre-Audit (`runDeterministicPreAudit`: stale_animation, audio/BGM/Chapter 2+, Ambience/Micro-SFX/Events, 35+ sn pacing)
 *  - Multi-Frame Video Sampling (`20%` + `75%`) & `allowFlashFallback: false` Enforcement
 *  - 0-Quota Final MP4 Broadcast & Sync Inspector (`auditRenderedOutputMp4`: missing -> skipped, valid temp MP4 -> metrics)
 *  - Safe Auto-Fix Autopilot (`autoFixSafeQualityAuditIssues`) + Integrity Shield + Confidence >= 0.75 + 1-Click Atomic Batch Revert (`revertQualityAuditBatchFix`)
 *  - Honest 3-Phase Progress Telemetry Parser & Dynamic Never-Past ETA (`renderProgress.ts`)
 *  - 100% Offline Illustrated & Interactive Turkish User Guide (`docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`)
 *
 * Strictly isolated in `os.tmpdir()`, 0 live LLM/API calls, guaranteed cleanup in `finally`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
import { getHarnessStats, loadHarness } from './harnessLoader.ts';
import {
  SAFE_AUTOFIX_CONFIDENCE_THRESHOLD,
  QA_VIDEO_SAMPLE_FRACTIONS,
  auditRenderedOutputMp4,
  autoFixSafeQualityAuditIssues,
  extractSceneAuditFrames,
  revertQualityAuditBatchFix,
  runDeterministicPreAudit,
  runQualityAudit,
  type AuditTimelineDocument,
  type QaLibraryItemLike,
  type QualityAuditLlmInvoker,
  type QualityAuditVisionInvoker,
} from './qualityAuditor.ts';
import {
  computeDynamicEtaDisplay,
  formatMmSs,
  parseRenderProgressLine,
} from './renderProgress.ts';

function hasFfmpeg(): boolean {
  const res = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  return res.status === 0;
}

function generateTempMp4(outputPath: string, durationSec = 4): boolean {
  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=320x180:rate=15:duration=${durationSec}`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:sample_rate=48000:duration=${durationSec}`,
      '-af',
      'volume=-14dB',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-shortest',
      outputPath,
    ],
    { stdio: 'pipe' }
  );
  return res.status === 0 && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0;
}

function generateTempJpeg(outputPath: string): boolean {
  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=1:duration=1',
      '-frames:v',
      '1',
      outputPath,
    ],
    { stdio: 'pipe' }
  );
  return res.status === 0 && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0;
}

async function runTests() {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v44c_qa_'));
  let passed = 0;

  try {
    // -----------------------------------------------------------------------
    // TEST 1: `04_qa_auditor.md` rules, backward compatibility & token budget
    // -----------------------------------------------------------------------
    {
      const harnessesDir = path.join(REPO_ROOT, 'harnesses');
      const rawHarness = loadHarness('qa_auditor', undefined, { baseDir: harnessesDir });
      const stats = getHarnessStats({ baseDir: harnessesDir });
      const qaStat = stats.harnesses.find((s) => s.id === 'qa_auditor');

      assert.ok(qaStat, 'qa_auditor harness stats must exist');
      assert.ok(
        qaStat.estimatedTokens >= 900 && qaStat.estimatedTokens <= 1250,
        `qa_auditor token count should be ~950-1150 (got ${qaStat.estimatedTokens})`
      );

      // Existing rules preserved
      assert.ok(rawHarness.includes('Çok-Dönemli Doğrulama'), 'Must preserve Çok-Dönemli Doğrulama');
      assert.ok(
        rawHarness.includes('İnfografik & Belgesel HUD Muafiyeti'),
        'Must preserve İnfografik & Belgesel HUD Muafiyeti'
      );
      assert.ok(rawHarness.includes('İBADETHANELERİN'), 'Must preserve Turkish İ/I example');
      assert.ok(rawHarness.includes('Kesik Anlatım Muafiyeti'), 'Must preserve Kesik Anlatım Muafiyeti');
      assert.ok(rawHarness.includes('3 en kritik benzersiz bulgu'), 'Must preserve max 3 findings rule');

      // 3 new v4.4-C rules
      assert.ok(rawHarness.includes('low_relevance'), 'Must include low_relevance rule');
      assert.ok(/eriyen|ekstra uzuv/i.test(rawHarness), 'Must include AI/stock video artifact rule');
      assert.ok(/Metin taşması|kontrast/i.test(rawHarness), 'Must include animation & typography quality rule');

      console.log(`✅ Test 1 PASS — 04_qa_auditor.md (~${qaStat.estimatedTokens} token) & all rules verified.`);
      passed++;
    }

    // -----------------------------------------------------------------------
    // TEST 2: `runDeterministicPreAudit` (stale_animation, audio/BGM/Chapter 2+, SFX forecast, 35+ sn pacing)
    // -----------------------------------------------------------------------
    {
      const projDir = path.join(tmpRoot, 'proj_preaudit');
      const sfxDir = path.join(tmpRoot, 'sfx_mock');
      const brandMusicDir = path.join(tmpRoot, 'music_mock');
      await fsp.mkdir(path.join(projDir, 'media', 'images'), { recursive: true });
      await fsp.mkdir(path.join(projDir, 'motion'), { recursive: true });
      await fsp.mkdir(path.join(sfxDir, 'ambience'), { recursive: true });
      await fsp.mkdir(path.join(sfxDir, 'events'), { recursive: true });
      await fsp.mkdir(brandMusicDir, { recursive: true });

      // Populate mock audio/music/sfx
      await fsp.writeFile(path.join(projDir, 'input.mp3'), Buffer.from('FAKE_MP3_CONTENT'));
      await fsp.writeFile(path.join(brandMusicDir, 'epic_oud.mp3'), Buffer.from('FAKE_BGM'));
      for (const amb of ['wind_desert.mp3', 'stone_hall.mp3', 'rain_soft.mp3', 'crowd_bazaar.mp3', 'water_river.mp3']) {
        await fsp.writeFile(path.join(sfxDir, 'ambience', amb), Buffer.from('A'));
      }
      for (const msfx of ['page_turn.mp3', 'whoosh_soft.mp3', 'boom_low.mp3']) {
        await fsp.writeFile(path.join(sfxDir, msfx), Buffer.from('M'));
      }
      for (const ev of ['sword_clash.mp3', 'thunder_far.mp3']) {
        await fsp.writeFile(path.join(sfxDir, 'events', ev), Buffer.from('E'));
      }

      // Create stale custom_html scene (needsRerender = true + valid HTML file)
      const htmlRel = 'motion/scene_01.html';
      await fsp.writeFile(
        path.join(projDir, htmlRel),
        '<!doctype html><html><body><h1>Göbeklitepe Planı</h1><svg width="200" height="100"></svg></body></html>',
        'utf-8'
      );

      // Create static scenes summing to 40s (>= 35s static run warning)
      const imgRel = 'media/images/stone_wall.jpg';
      if (hasFfmpeg()) {
        generateTempJpeg(path.join(projDir, imgRel));
      } else {
        await fsp.writeFile(path.join(projDir, imgRel), Buffer.alloc(2048, 128));
      }

      const timeline: AuditTimelineDocument = {
        projectTitle: 'Anadolu Taş Çağı Belgeseli',
        audioFile: 'input.mp3',
        selectedMusic: 'epic_oud.mp3',
        chapterTitles: [
          { title: 'Giriş: İlk Kazı', startSec: 0 },
          { title: 'Bölüm 2: Büyük Tapınak İnşası', startSec: 120 },
          { title: 'Bölüm 3: Kayıp Yıldız Haritası', startSec: 260 },
        ],
        transcriptSegments: [
          { text: 'İlk kazı başladığında büyük tapınak inşası ortaya çıktı.', startSec: 10, endSec: 25 },
          // Note: Chapter 3 ("Kayıp Yıldız Haritası") intentionally absent from transcript -> alignment warning
        ],
        scenes: [
          {
            orderNumber: 1,
            cleanTitle: 'Plan Şeması',
            mediaType: 'motion_graphic',
            durationSec: 10,
            motionSpec: {
              template: 'custom_html',
              customHtmlPath: htmlRel,
              needsRerender: true,
            },
          },
          { orderNumber: 2, cleanTitle: 'Taş Duvar 1', mediaType: 'ai_image', filename: imgRel, durationSec: 20 },
          { orderNumber: 3, cleanTitle: 'Taş Duvar 2', mediaType: 'ai_image', filename: imgRel, durationSec: 20 },
        ],
      };

      const { issues, productionAudit } = await runDeterministicPreAudit({
        projectDir: projDir,
        timeline,
        sfxLibraryDir: sfxDir,
        brandMusicDir,
        checkRenderedOutputMp4: true,
      });

      assert.ok(
        issues.some((i) => i.category === 'stale_animation' && i.sceneIndex === 0),
        'Must flag stale_animation for needsRerender custom_html scene'
      );
      assert.equal(productionAudit.staleAnimations.count, 1);
      assert.equal(productionAudit.audioHealth.hasNarrationAudio, true);
      assert.equal(productionAudit.audioHealth.hasSelectedMusic, true);
      assert.equal(productionAudit.audioHealth.chapterTwoPlusCount, 2);
      assert.equal(productionAudit.audioHealth.alignedChapterTwoPlusCount, 1);
      assert.equal(productionAudit.audioHealth.chapterAlignmentStatus, 'warn');

      assert.equal(productionAudit.sfxForecast.ambienceCount, 5);
      assert.equal(productionAudit.sfxForecast.ambienceTotal, 7);
      assert.equal(productionAudit.sfxForecast.microSfxCount, 3);
      assert.equal(productionAudit.sfxForecast.microSfxTotal, 4);
      assert.equal(productionAudit.sfxForecast.eventsCount, 2);
      assert.equal(productionAudit.sfxForecast.status, 'ok');

      assert.equal(productionAudit.pacingHealth.status, 'warn');
      assert.ok(productionAudit.pacingHealth.maxStaticRunSec >= 35, 'Must detect >= 35s static run');
      assert.equal(productionAudit.renderedMp4?.status, 'skipped', 'Missing MP4 must gracefully return skipped');

      console.log('✅ Test 2 PASS — runDeterministicPreAudit (stale_animation, audio/chapter2+, SFX, 35s pacing, skipped MP4).');
      passed++;
    }

    // -----------------------------------------------------------------------
    // TEST 3 & 4: Multi-Frame Video Sampling (20% + 75%) & 0-Quota Final MP4 Inspector
    // -----------------------------------------------------------------------
    if (hasFfmpeg()) {
      const projDir = path.join(tmpRoot, 'proj_video_mp4');
      await fsp.mkdir(path.join(projDir, 'media', 'stock'), { recursive: true });
      await fsp.mkdir(path.join(projDir, 'output'), { recursive: true });

      const sampleVid = path.join(projDir, 'media', 'stock', 'omni_clip.mp4');
      const finalMp4 = path.join(projDir, 'output', 'final_doc.mp4');
      assert.ok(generateTempMp4(sampleVid, 4), 'Temp stock video must generate');
      assert.ok(generateTempMp4(finalMp4, 4), 'Temp final MP4 must generate');

      // 3a. Multi-frame extraction
      assert.deepEqual([...QA_VIDEO_SAMPLE_FRACTIONS], [0.2, 0.75]);
      const frames = await extractSceneAuditFrames({
        filePath: sampleVid,
        mediaKind: 'video',
        tempDir: tmpRoot,
      });
      assert.equal(frames.length, 2, 'Video scene must yield 2 representative frames');
      assert.equal(frames[0].sampleFraction, 0.2);
      assert.equal(frames[1].sampleFraction, 0.75);
      assert.ok(
        (frames[1].sampledAtSec ?? 0) > (frames[0].sampledAtSec ?? 0),
        'Second sampled timestamp must be strictly later than first'
      );

      // 3b. runQualityAudit forwards additionalImages & strictly enforces allowFlashFallback: false
      const timelineDoc: AuditTimelineDocument = {
        projectTitle: 'Video Süreklilik Testi',
        scenes: [
          {
            orderNumber: 1,
            cleanTitle: 'Antik Liman Sahnesi',
            mediaType: 'ai_video',
            filename: 'media/stock/omni_clip.mp4',
            durationSec: 4,
            matchedExcerpt: 'Antik limanda gemiler yük boşaltıyor.',
          },
        ],
      };
      await fsp.writeFile(path.join(projDir, 'timeline.json'), JSON.stringify(timelineDoc, null, 2));

      let observedAdditionalCount = -1;
      let observedLlmFlashFlag: unknown = null;
      let observedVisionFlashFlag: unknown = null;

      const mockLlm: QualityAuditLlmInvoker = async (p) => {
        observedLlmFlashFlag = p.allowFlashFallback;
        return {
          text: JSON.stringify({
            genre: 'tarih',
            era: 'Antik Akdeniz',
            region: 'Akdeniz',
            allowedGarments: ['keten tunik'],
            allowedArchitecture: ['taş liman'],
            allowedProps: ['amfora'],
            forbiddenAnachronisms: ['modern konteyner gemisi'],
            iconographyRules: [],
            ambientPalette: ['sıcak taş'],
          }),
          modelUsed: 'mock-hydrogen',
        };
      };

      const mockVision: QualityAuditVisionInvoker = async (p) => {
        observedVisionFlashFlag = p.allowFlashFallback;
        observedAdditionalCount = p.additionalImages ? p.additionalImages.length : 0;
        return {
          text: JSON.stringify({
            issues: [
              {
                severity: 'warning',
                category: 'low_relevance',
                visualObservation: 'Karede test deseni var, antik liman sahnesi görünmüyor.',
                evidence: 'Anlatım antik limanı betimlerken görsel alakasız.',
                fixHint: 'Antik liman sahnesi ile değiştirin.',
              },
            ],
          }),
          modelUsed: 'mock-hydrogen-vision',
        };
      };

      const report = await runQualityAudit({
        projectDir: projDir,
        projectSlug: 'proj_video_mp4',
        timeline: timelineDoc,
        scope: 'all',
        llmInvoker: mockLlm,
        visionInvoker: mockVision,
        harnessesDir: path.join(REPO_ROOT, 'harnesses'),
      });

      assert.equal(observedLlmFlashFlag, false, 'LLM invoker must strictly enforce allowFlashFallback: false');
      assert.equal(observedVisionFlashFlag, false, 'Vision invoker must strictly enforce allowFlashFallback: false');
      assert.equal(observedAdditionalCount, 1, '2nd video frame (75%) must be forwarded via additionalImages');
      assert.ok(
        report.issues.some((i) => i.category === 'low_relevance'),
        'Vision low_relevance finding must be retained in report'
      );

      // 4. 0-Quota Final MP4 Broadcast & Sync Inspector
      const mp4Audit = await auditRenderedOutputMp4({ projectDir: projDir });
      assert.notEqual(mp4Audit.status, 'skipped', 'Valid temp MP4 should be analyzed (not skipped)');
      assert.equal(typeof mp4Audit.avDriftSec, 'number');
      assert.ok((mp4Audit.avDriftSec ?? 99) <= 0.1, `A/V drift should be near zero (got ${mp4Audit.avDriftSec})`);
      assert.equal(typeof mp4Audit.integratedLufs, 'number');
      assert.equal(typeof mp4Audit.truePeakDbtp, 'number');
      assert.ok(mp4Audit.checks.some((c) => c.id === 'av_sync'));
      assert.ok(mp4Audit.checks.some((c) => c.id === 'loudness_lufs'));
      assert.ok(mp4Audit.checks.some((c) => c.id === 'true_peak'));
      assert.ok(mp4Audit.checks.some((c) => c.id === 'black_frames'));

      console.log(
        `✅ Test 3 & 4 PASS — Multi-frame video (20%+75%) + allowFlashFallback:false + Final MP4 (${mp4Audit.summaryTr}).`
      );
      passed += 2;
    } else {
      console.log('⚠️ Test 3 & 4 skipped FFmpeg generation (ffmpeg not installed).');
    }

    // -----------------------------------------------------------------------
    // TEST 5: Safe Auto-Fix Autopilot + Integrity Shield + Confidence >= 0.75 + 1-Click Atomic Batch Revert
    // -----------------------------------------------------------------------
    {
      assert.equal(SAFE_AUTOFIX_CONFIDENCE_THRESHOLD, 0.75);
      const projDir = path.join(tmpRoot, 'proj_autofix');
      const libDir = path.join(tmpRoot, 'mock_lib');
      await fsp.mkdir(path.join(projDir, 'motion'), { recursive: true });
      await fsp.mkdir(path.join(projDir, 'media', 'images'), { recursive: true });
      await fsp.mkdir(libDir, { recursive: true });

      const originalHtml1 = `<!doctype html><html><head><style>body{background:#111;color:#fff}</style></head><body><h1>ARCHIVAL RECORD</h1><script>window.setTime=function(t){};</script></body></html>`;
      const originalHtml2 = `<!doctype html><html><head><style>body{background:#111;color:#fff}</style></head><body><h1>Fig. 2 Broken Test</h1><script>window.setTime=function(t){};</script></body></html>`;
      await fsp.writeFile(path.join(projDir, 'motion', 's1.html'), originalHtml1, 'utf-8');
      await fsp.writeFile(path.join(projDir, 'motion', 's2.html'), originalHtml2, 'utf-8');
      await fsp.writeFile(path.join(projDir, 'media', 'images', 'old_rock.jpg'), Buffer.from('OLD_ROCK'));
      await fsp.writeFile(path.join(projDir, 'media', 'images', 'old_car.jpg'), Buffer.from('OLD_CAR'));

      // Library candidates
      const highConfPath = path.join(libDir, 'neolitik_insanlar_tapinak_isbirligi.jpg');
      const lowConfPath = path.join(libDir, 'random_sunset_beach.jpg');
      await fsp.writeFile(highConfPath, Buffer.from('HIGH_CONF_IMG'));
      await fsp.writeFile(lowConfPath, Buffer.from('LOW_CONF_IMG'));

      const libraryItems: QaLibraryItemLike[] = [
        {
          id: 'lib_high_1',
          filename: 'neolitik_insanlar_tapinak_isbirligi.jpg',
          filePath: highConfPath,
          mediaKind: 'image',
          orientation: 'landscape',
          qualityDecision: 'keep',
          titleTr: 'Neolitik insanlar tapınak sütunlarını iş birliği ile taşıyor',
          era: 'Neolitik Çağ Anadolu',
          tagsTr: ['neolitik', 'insan', 'topluluk', 'tapınak', 'iş birliği', 'sütun'],
        },
        {
          id: 'lib_low_1',
          filename: 'random_sunset_beach.jpg',
          filePath: lowConfPath,
          mediaKind: 'image',
          orientation: 'square',
          qualityDecision: 'keep',
          titleTr: 'Sahil gün batımı',
          era: 'Genel',
          tagsTr: ['sahil', 'deniz'],
        },
      ];

      const timelineDoc: AuditTimelineDocument = {
        projectTitle: 'Neolitik Anadolu Tapınakları',
        scenes: [
          {
            // Scene 0: Safe custom_html fix (valid patched HTML returned by mock LLM)
            orderNumber: 1,
            cleanTitle: 'Arşiv Haritası',
            mediaType: 'motion_graphic',
            motionSpec: { template: 'custom_html', customHtmlPath: 'motion/s1.html' },
          },
          {
            // Scene 1: custom_html where mock LLM returns BROKEN HTML -> MUST BE SKIPPED, file untouched!
            orderNumber: 2,
            cleanTitle: 'Bozuk LLM Koruması',
            mediaType: 'motion_graphic',
            motionSpec: { template: 'custom_html', customHtmlPath: 'motion/s2.html' },
          },
          {
            // Scene 2: Visual low_relevance with high-confidence (>= 0.75) unused candidate -> AUTO-FIXED
            orderNumber: 3,
            cleanTitle: 'İnsan Topluluğu İş Birliği',
            era: 'Neolitik Çağ Anadolu',
            mediaType: 'ai_image',
            filename: 'media/images/old_rock.jpg',
            matchedExcerpt: 'Neolitik insanlar tapınak sütunlarını büyük bir iş birliği içinde taşıdı.',
          },
          {
            // Scene 3: Visual anachronism with NO high-confidence candidate -> MUST NOT auto-assign, goes to needsHumanReview[]
            orderNumber: 4,
            cleanTitle: 'Antik Mağara Resimleri',
            era: 'Paleolitik',
            mediaType: 'ai_image',
            filename: 'media/images/old_car.jpg',
            matchedExcerpt: 'Karanlık mağara duvarlarında bizon çizimleri görülüyor.',
          },
          {
            // Scene 4: stale_animation -> added to staleScenesToRender[] with 0 LLM calls
            orderNumber: 5,
            cleanTitle: 'Bayat Grafik',
            mediaType: 'motion_graphic',
            motionSpec: { template: 'custom_html', customHtmlPath: 'motion/s1.html', needsRerender: true },
          },
        ],
      };
      await fsp.writeFile(path.join(projDir, 'timeline.json'), JSON.stringify(timelineDoc, null, 2));

      let llmCallCount = 0;
      const mockFixLlm: QualityAuditLlmInvoker = async (p) => {
        llmCallCount++;
        assert.equal(p.allowFlashFallback, false, 'Auto-fix LLM must enforce allowFlashFallback: false');
        if (p.prompt.includes('Fig. 2 Broken Test')) {
          // Intentionally return malformed non-HTML garbage to test integrity shield
          return { text: 'SORRY I CANNOT OUTPUT HTML', modelUsed: 'mock-hydrogen' };
        }
        return {
          text: `<!doctype html><html><head><style>body{background:#111;color:#fff}</style></head><body><h1>ARŞİV KAYDI</h1><script>window.setTime=function(t){};</script></body></html>`,
          modelUsed: 'mock-hydrogen',
        };
      };

      const res = await autoFixSafeQualityAuditIssues({
        projectDir: projDir,
        projectSlug: 'proj_autofix',
        issues: [
          {
            id: 'iss_s0',
            sceneIndex: 0,
            orderNumber: 1,
            severity: 'critical',
            category: 'turkish_text',
            visualObservation: 'İngilizce ARCHIVAL RECORD etiketi var.',
            evidence: 'ARCHIVAL RECORD',
            fixHint: 'Türkçeye çevir',
            source: 'local',
          },
          {
            id: 'iss_s1',
            sceneIndex: 1,
            orderNumber: 2,
            severity: 'critical',
            category: 'turkish_text',
            visualObservation: 'İngilizce Fig. 2 etiketi var.',
            evidence: 'Fig. 2',
            fixHint: 'Türkçeye çevir',
            source: 'local',
          },
          {
            id: 'iss_s2',
            sceneIndex: 2,
            orderNumber: 3,
            severity: 'warning',
            category: 'low_relevance',
            visualObservation: 'İnsan topluluğu anlatılırken boş kaya görünüyor.',
            evidence: 'Semantik alaka düşük',
            fixHint: 'İnsan iş birliği görseli ata',
            source: 'vision',
          },
          {
            id: 'iss_s3',
            sceneIndex: 3,
            orderNumber: 4,
            severity: 'critical',
            category: 'anachronism',
            visualObservation: 'Modern araç görünüyor.',
            evidence: 'Modern otomobil',
            fixHint: 'Dönem uyumlu mağara görseli seç',
            source: 'vision',
          },
          {
            id: 'iss_s4',
            sceneIndex: 4,
            orderNumber: 5,
            severity: 'warning',
            category: 'stale_animation',
            visualObservation: 'Bayat animasyon.',
            evidence: 'needsRerender=true',
            fixHint: 'Yeniden render et',
            source: 'local',
          },
        ],
        localLibraryItems: libraryItems,
        llmInvoker: mockFixLlm,
      });

      assert.equal(llmCallCount, 2, 'LLM should only be called for the 2 custom_html scenes (not stale_animation)');
      assert.equal(res.fixedCount, 2, 'Exactly 2 scenes (scene 0 HTML + scene 2 high-conf visual) must be auto-fixed');
      assert.ok(res.fixedScenes.some((f) => f.sceneIndex === 0 && f.fixKind === 'html'));
      assert.ok(
        res.fixedScenes.some((f) => f.sceneIndex === 2 && f.fixKind === 'media' && (f.confidence ?? 0) >= 0.75)
      );

      // Broken LLM output on scene 1 MUST NOT corrupt s2.html and MUST go to needsHumanReview
      const s2HtmlAfter = await fsp.readFile(path.join(projDir, 'motion', 's2.html'), 'utf-8');
      assert.equal(s2HtmlAfter, originalHtml2, 'Integrity shield must preserve original HTML if LLM output is broken');
      assert.ok(res.needsHumanReview.some((r) => r.sceneIndex === 1), 'Scene 1 must go to needsHumanReview');

      // Low-confidence scene 3 MUST NOT be randomly reassigned
      const timelineAfterFix = JSON.parse(await fsp.readFile(path.join(projDir, 'timeline.json'), 'utf-8'));
      assert.equal(
        timelineAfterFix.scenes[3].filename,
        'media/images/old_car.jpg',
        'Low-confidence scene must NOT be overwritten'
      );
      assert.ok(res.needsHumanReview.some((r) => r.sceneIndex === 3), 'Scene 3 must go to needsHumanReview');
      assert.ok(
        res.staleScenesToRender.some((st) => st.sceneIndex === 4),
        'stale_animation scene 4 must be listed in staleScenesToRender'
      );

      // Verify scene 0 HTML was patched and scene 2 media was updated
      const s1HtmlAfter = await fsp.readFile(path.join(projDir, 'motion', 's1.html'), 'utf-8');
      assert.ok(s1HtmlAfter.includes('ARŞİV KAYDI'), 'Scene 0 HTML must contain repaired Turkish heading');
      assert.notEqual(timelineAfterFix.scenes[2].filename, 'media/images/old_rock.jpg');

      // 1-Click Atomic Batch Revert!
      const revertRes = await revertQualityAuditBatchFix({
        projectDir: projDir,
        projectSlug: 'proj_autofix',
        batchId: res.batchId,
      });
      assert.equal(revertRes.ok, true);
      assert.equal(revertRes.revertedCount, 2);

      const s1HtmlReverted = await fsp.readFile(path.join(projDir, 'motion', 's1.html'), 'utf-8');
      assert.equal(s1HtmlReverted, originalHtml1, 'Batch revert must restore s1.html verbatim');
      const timelineReverted = JSON.parse(await fsp.readFile(path.join(projDir, 'timeline.json'), 'utf-8'));
      assert.equal(
        timelineReverted.scenes[2].filename,
        'media/images/old_rock.jpg',
        'Batch revert must restore scene 2 original media verbatim'
      );

      console.log('✅ Test 5 PASS — Safe Auto-Fix Autopilot (2-tier shield, integrity check, >=0.75 threshold) + Atomic Batch Revert.');
      passed++;
    }

    // -----------------------------------------------------------------------
    // TEST 6: Honest 3-Phase Progress Parser & Dynamic Never-Past ETA
    // -----------------------------------------------------------------------
    {
      const p1 = parseRenderProgressLine(
        '[PROGRESS] phase=1 pct=68.4 eta_sec=145 label="Faz 1/3 — Sahne Render (93/102)"'
      );
      assert.ok(p1, 'Valid [PROGRESS] line must parse');
      assert.equal(p1.phase, 1);
      assert.equal(p1.pct, 68.4);
      assert.equal(p1.etaSec, 145);
      assert.equal(p1.label, 'Faz 1/3 — Sahne Render (93/102)');

      const pNeg = parseRenderProgressLine('[PROGRESS] phase=3 pct=92.0 eta_sec=-1 label="Faz 3/3 — Ses"');
      assert.ok(pNeg);
      assert.equal(pNeg.etaSec, null);
      assert.equal(parseRenderProgressLine('ordinary log line'), null);

      const baseNow = new Date(2026, 4, 15, 14, 30, 0).getTime();
      const dynamic = computeDynamicEtaDisplay({
        etaSec: 90,
        nowMs: baseNow,
        lastLogAtMs: baseNow - 5_000,
        startedAtMs: baseNow - 120_000,
        phase: 1,
      });
      assert.equal(dynamic.isStaleHeartbeat, false);
      assert.ok(
        typeof dynamic.finishTimestampMs === 'number' && dynamic.finishTimestampMs >= baseNow,
        'Dynamic finish timestamp must NEVER be in the past!'
      );
      assert.ok(dynamic.finishClock && /^\d{2}:\d{2}$/.test(dynamic.finishClock));

      // Stale > 20s heartbeat test
      const stale = computeDynamicEtaDisplay({
        etaSec: 60,
        nowMs: baseNow + 25_000,
        lastLogAtMs: baseNow,
        startedAtMs: baseNow - 65_000,
        phase: 2,
      });
      assert.equal(stale.isStaleHeartbeat, true);
      assert.equal(stale.text, `Aktif aşama işleniyor · Geçen ${formatMmSs(90)}`);
      assert.equal(stale.finishClock, null);

      console.log('✅ Test 6 PASS — [PROGRESS] parser, never-past dynamic ETA & >20s stale heartbeat.');
      passed++;
    }

    // -----------------------------------------------------------------------
    // TEST 7: 100% Offline Illustrated & Interactive Turkish User Guide
    // -----------------------------------------------------------------------
    {
      const guidePath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
      assert.ok(fs.existsSync(guidePath), 'User guide HTML file must exist');
      const html = await fsp.readFile(guidePath, 'utf-8');

      // 7 inline SVGs
      const svgMatches = html.match(/<svg\b/gi) || [];
      assert.ok(svgMatches.length >= 7, `User guide must have at least 7 inline SVG diagrams (found ${svgMatches.length})`);

      // 0 external CDNs / external URLs in src/href/@import
      assert.ok(
        !/(?:src|href)\s*=\s*["']https?:\/\//i.test(html),
        'User guide must contain ZERO external http/https src or href URLs (100% offline)'
      );
      assert.ok(
        !/@import\s+url\s*\(\s*["']?https?:\/\//i.test(html),
        'User guide must contain ZERO external CSS @import URLs (100% offline)'
      );

      // Required interactive features & sections
      assert.ok(html.includes('localStorage'), 'User guide must include localStorage checklist persistence');
      assert.ok(html.includes('id="guideSearch"'), 'User guide must include live Turkish search input');
      assert.ok(html.includes('Runtime → Disconnect and delete runtime'), 'User guide must include Colab L4 disconnect reminder');
      assert.ok(html.includes('Ne Zaman ASLA Basılmaz'), 'User guide must include red warning box');
      assert.ok(html.includes('Nano Banana 3'), 'User guide must document Nano Banana 3');
      assert.ok(html.includes('Gemini Omni 1.2 Flash'), 'User guide must document Gemini Omni 1.2 Flash');

      console.log(
        `✅ Test 7 PASS — Offline Illustrated User Guide verified (${svgMatches.length} inline SVGs, 0 external URLs).`
      );
      passed++;
    }

    console.log(`\n🎉 ALL ${passed} v4.4-C TS ISOLATED TESTS PASSED (0 live LLM calls, 0 real data touched).`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

runTests().catch((err) => {
  console.error('❌ v4.4-C TS test suite failed:', err);
  process.exit(1);
});
