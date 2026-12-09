/**
 * v4.2-D Isolated Test Suite — AI Forensic Quality Auditor (`os.tmpdir()` ONLY, 0 live LLM calls)
 *
 * Run: npx tsx server/test_v42d_quality_auditor.ts (inside belgeselci/)
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadHarness } from './harnessLoader.ts';
import {
  dedupeAndCapSceneVisionIssues,
  ensureEraAnchorSheet,
  extractSceneAuditFrame,
  patchQualityAuditIssueDismissed,
  QA_COLAB_TIMEOUT_MS,
  QA_HYDROGEN_TIMEOUT_MS,
  QA_VISION_MAX_TOKENS,
  runLocalPreChecks,
  runQualityAudit,
  type AuditTimelineDocument,
  type QualityAuditLlmCallParams,
  type QualityAuditReport,
  type QualityAuditVisionCallParams,
} from './qualityAuditor.ts';
import {
  formatQualityAuditReportForClipboard,
  getQualityAuditStatusSummary,
} from '../src/utils/qualityAuditFormat.ts';

function runFfmpegSync(args: string[], label: string): void {
  const res = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdio: 'pipe',
    shell: false,
    windowsHide: true,
  });
  if (res.status !== 0) {
    throw new Error(`FFmpeg (${label}) failed: ${res.stderr?.toString('utf-8') || res.status}`);
  }
}

async function main() {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v42d_qa_test_'));
  let passed = 0;

  try {
    // =========================================================================
    // TEST 1: Sıfır-Kota Lokal Ön-Tarama
    // =========================================================================
    {
      const projDir = path.join(tmpRoot, 'proj_local_precheck');
      await fsp.mkdir(path.join(projDir, 'media', 'motion'), { recursive: true });
      await fsp.mkdir(path.join(projDir, 'media', 'ai_images'), { recursive: true });

      // Scene 0: Missing media file
      // Scene 1: 0-byte media file
      const zeroBytePath = path.join(projDir, 'media', 'ai_images', 'zero_byte.jpg');
      await fsp.writeFile(zeroBytePath, Buffer.alloc(0));

      // Scene 2: custom_html with English ARCHIVAL RECORD + Fig. 1
      const engHtmlPath = path.join(projDir, 'media', 'motion', 'custom_eng.html');
      await fsp.writeFile(
        engHtmlPath,
        `<!DOCTYPE html><html><body><div class="badge">ARCHIVAL RECORD</div><h2>Fig. 1 — Ancient Temple</h2><svg width="200" height="100"><rect width="200" height="100" fill="#111"/></svg></body></html>`,
        'utf-8'
      );

      // Scene 3: Islamic narration custom_html with ONLY plain <circle> (no crescent/star)
      const islamHtmlPath = path.join(projDir, 'media', 'motion', 'custom_islam.html');
      await fsp.writeFile(
        islamHtmlPath,
        `<!DOCTYPE html><html><body><h2>İslam Medeniyetinin Yükselişi</h2><svg width="200" height="200"><circle cx="100" cy="100" r="60" fill="#D99B26"/></svg></body></html>`,
        'utf-8'
      );

      // Scene 4: Pitch-black synthetic PNG frame
      const blackPngPath = path.join(projDir, 'media', 'ai_images', 'black_frame.png');
      runFfmpegSync(
        ['-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=0.1', '-frames:v', '1', blackPngPath],
        'black_frame.png'
      );

      // Scene 5: Healthy colorful synthetic JPEG frame (should trigger 0 local issues)
      const goodJpgPath = path.join(projDir, 'media', 'ai_images', 'good_frame.jpg');
      runFfmpegSync(
        ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:duration=0.1', '-frames:v', '1', goodJpgPath],
        'good_frame.jpg'
      );

      const timeline: AuditTimelineDocument = {
        projectTitle: 'Lokal Test Projesi',
        scenes: [
          {
            orderNumber: 1,
            cleanTitle: 'Eksik Görsel Sahnesi',
            mediaType: 'ai_image',
            filename: 'media/ai_images/nonexistent.png',
          },
          {
            orderNumber: 2,
            cleanTitle: 'Sıfır Bayt Görsel',
            mediaType: 'ai_image',
            filename: 'media/ai_images/zero_byte.jpg',
          },
          {
            orderNumber: 3,
            cleanTitle: 'İngilizce Etiketli Animasyon',
            mediaType: 'motion_graphic',
            motionSpec: {
              template: 'custom_html',
              customHtmlPath: 'media/motion/custom_eng.html',
            },
          },
          {
            orderNumber: 4,
            cleanTitle: 'İslam ve Cami Mimarisi',
            matchedExcerpt: 'Müslüman topluluklar Kur’an ve cami kültürü etrafında birleşti.',
            mediaType: 'motion_graphic',
            motionSpec: {
              template: 'custom_html',
              customHtmlPath: 'media/motion/custom_islam.html',
            },
          },
          {
            orderNumber: 5,
            cleanTitle: 'Simsiyah Kare',
            mediaType: 'ai_image',
            filename: 'media/ai_images/black_frame.png',
          },
          {
            orderNumber: 6,
            cleanTitle: 'Sağlıklı Renkli Kare',
            mediaType: 'ai_image',
            filename: 'media/ai_images/good_frame.jpg',
          },
        ],
      };

      const issues = await runLocalPreChecks({
        projectDir: projDir,
        scenes: timeline.scenes || [],
      });

      assert.ok(
        issues.some(
          (i) => i.sceneIndex === 0 && i.category === 'missing_media' && i.severity === 'critical'
        ),
        'Test 1a failed: missing media must trigger critical missing_media'
      );
      assert.ok(
        issues.some(
          (i) => i.sceneIndex === 1 && i.category === 'missing_media' && i.severity === 'critical'
        ),
        'Test 1b failed: 0-byte media must trigger critical missing_media'
      );
      assert.ok(
        issues.some(
          (i) => i.sceneIndex === 2 && i.category === 'turkish_text' && i.severity === 'critical'
        ),
        'Test 1c failed: ARCHIVAL RECORD / Fig. 1 in custom_html must trigger critical turkish_text'
      );
      assert.ok(
        issues.some(
          (i) => i.sceneIndex === 3 && i.category === 'iconography' && i.severity === 'critical'
        ),
        'Test 1d failed: Islamic narration with plain <circle> must trigger critical iconography'
      );
      assert.ok(
        issues.some(
          (i) => i.sceneIndex === 4 && i.category === 'visual_defect' && i.severity === 'warning'
        ),
        'Test 1e failed: pitch-black frame must trigger warning visual_defect'
      );
      assert.equal(
        issues.filter((i) => i.sceneIndex === 5).length,
        0,
        'Test 1f failed: healthy colorful frame must not trigger false local warnings'
      );

      // Verify localOnly runQualityAudit makes 0 LLM calls and writes report atomically
      let llmCalls = 0;
      const localReport = await runQualityAudit({
        projectDir: projDir,
        projectSlug: 'proj_local_precheck',
        timeline,
        localOnly: true,
        llmInvoker: async () => {
          llmCalls += 1;
          return { text: '{}' };
        },
        visionInvoker: async () => {
          llmCalls += 1;
          return { text: '[]' };
        },
      });
      assert.equal(llmCalls, 0, 'Test 1g failed: localOnly mode must make 0 LLM calls');
      assert.equal(localReport.stats.criticalCount, 4);
      assert.equal(localReport.stats.warningCount, 1);
      assert.ok(fs.existsSync(path.join(projDir, 'qa_audit_report.json')));

      console.log('✅ Test 1 PASSED: Lokal Ön-Tarama (eksik medya, 0-bayt, İngilizce etiket, İslam <circle>, siyah kare, 0 LLM)');
      passed += 1;
    }

    // =========================================================================
    // TEST 2: Adli Vision + Evrensel Çıpa Kartı (Göbeklitepe & Baal + Dismiss + Partial Skip)
    // =========================================================================
    {
      // --- 2A: Göbeklitepe (Neolitik) ---
      const gobekliDir = path.join(tmpRoot, 'proj_gobekli_synth');
      await fsp.mkdir(path.join(gobekliDir, 'media', 'ai_images'), { recursive: true });
      const s0Img = path.join(gobekliDir, 'media', 'ai_images', 'scene_01.jpg');
      const s1Img = path.join(gobekliDir, 'media', 'ai_images', 'scene_02.jpg');
      runFfmpegSync(
        ['-f', 'lavfi', '-i', 'testsrc2=size=960x540:duration=0.1', '-frames:v', '1', s0Img],
        'gobekli_s0'
      );
      runFfmpegSync(
        ['-f', 'lavfi', '-i', 'testsrc2=size=960x540:duration=0.1', '-frames:v', '1', s1Img],
        'gobekli_s1'
      );

      const gobekliTimeline: AuditTimelineDocument = {
        projectTitle: 'Göbeklitepe: Tarihin Sıfır Noktası',
        chapterTitles: [{ title: 'T Biçimli Dikilitaşlar' }],
        scenes: [
          {
            orderNumber: 1,
            cleanTitle: 'Neolitik Avcı-Toplayıcılar',
            era: 'M.Ö. 9600 Neolitik',
            mediaType: 'ai_image',
            filename: 'media/ai_images/scene_01.jpg',
            matchedExcerpt: 'On iki bin yıl önce avcı toplayıcı topluluklar kireçtaşı sütunları yonttu.',
          },
          {
            orderNumber: 2,
            cleanTitle: 'Bağlam Aşımı Test Sahnesi',
            era: 'M.Ö. 9600 Neolitik',
            mediaType: 'ai_image',
            filename: 'media/ai_images/scene_02.jpg',
            matchedExcerpt: 'Kireçtaşı kabartmalarda yaban domuzu ve tilki figürleri yer alıyordu.',
          },
        ],
      };

      let anchorCalls = 0;
      const mockGobekliLlm = async (p: QualityAuditLlmCallParams) => {
        anchorCalls += 1;
        assert.equal(p.allowFlashFallback, false);
        assert.ok(p.systemInstruction.includes('EraAnchorSheet'));
        return {
          modelUsed: 'gemini-4-hydrogen',
          text: JSON.stringify({
            genre: 'tarih',
            era: 'M.Ö. 9600-8200 Çanak Çömleksiz Neolitik',
            region: 'Şanlıurfa, Yukarı Mezopotamya',
            allowedGarments: ['ham hayvan postu', 'ilkel deri giysi'],
            allowedArchitecture: ['T biçimli kireçtaşı dikilitaş', 'dairesel taş duvar'],
            allowedProps: ['çakmaktaşı keski', 'taş havan'],
            forbiddenAnachronisms: ['dokuma Arap cübbesi', 'başörtüsü/sarık', 'metal zırh'],
            iconographyRules: ['hayvan kabartmaları (tilki, yılan, akbaba)'],
            ambientPalette: ['kireçtaşı sarısı', 'kızıl gün batımı'],
          }),
        };
      };

      let visionIdx = 0;
      const mockGobekliVision = async (p: QualityAuditVisionCallParams) => {
        assert.equal(p.allowFlashFallback, false);
        assert.ok(p.imageBase64.length > 100);
        const cur = visionIdx++;
        if (cur === 0) {
          return {
            modelUsed: 'gemini-4-hydrogen',
            text: JSON.stringify([
              {
                sceneIndex: 0,
                severity: 'critical',
                category: 'anachronism',
                visualObservation:
                  'Ön plandaki figürler dokuma beyaz Arap cübbesi ve başörtüsü/kefiye giymiş.',
                evidence:
                  'M.Ö. 9600 Neolitik dönem sahnesinde dokuma Arap cübbesi ve başörtüsü anakronizmi var.',
                fixHint:
                  'Figürleri ham hayvan postu ve ilkel deri giysili Neolitik avcı-toplayıcı olarak yeniden üretin.',
              },
            ]),
          };
        }
        // Second scene triggers CONTEXT_LENGTH_EXCEEDED — must NOT crash the audit!
        const ctxErr = new Error('CONTEXT_LENGTH_EXCEEDED: max tokens exceeded') as Error & {
          code?: string;
        };
        ctxErr.code = 'CONTEXT_LENGTH_EXCEEDED';
        throw ctxErr;
      };

      const gobekliReport = await runQualityAudit({
        projectDir: gobekliDir,
        projectSlug: 'proj_gobekli_synth',
        timeline: gobekliTimeline,
        llmInvoker: mockGobekliLlm,
        visionInvoker: mockGobekliVision,
      });

      assert.equal(anchorCalls, 1, 'EraAnchorSheet must be generated once');
      assert.ok(fs.existsSync(path.join(gobekliDir, 'era_anchor.json')));
      assert.ok(fs.existsSync(path.join(gobekliDir, 'qa_audit_report.json')));

      // Second ensureEraAnchorSheet call without forceRefresh must use cache (0 LLM calls)
      const cachedAnchor = await ensureEraAnchorSheet({
        projectDir: gobekliDir,
        projectSlug: 'proj_gobekli_synth',
        timeline: gobekliTimeline,
        llmInvoker: mockGobekliLlm,
      });
      assert.equal(cachedAnchor.cached, true);
      assert.equal(anchorCalls, 1, 'Cached era_anchor.json must be reused with 0 LLM calls');

      assert.equal(gobekliReport.stats.criticalCount, 1);
      assert.equal(gobekliReport.stats.skippedScenes, 1);
      assert.equal(gobekliReport.partial, true);
      const anaIssue = gobekliReport.issues.find((i) => i.category === 'anachronism');
      assert.ok(anaIssue, 'Göbeklitepe anachronism issue must be captured');
      assert.equal(anaIssue.severity, 'critical');
      assert.ok(anaIssue.visualObservation.includes('Arap cübbesi'));

      // Toggle dismissed -> true and verify counters drop cleanly
      const patched = await patchQualityAuditIssueDismissed({
        projectDir: gobekliDir,
        projectSlug: 'proj_gobekli_synth',
        issueId: anaIssue.id,
        dismissed: true,
      });
      assert.ok(patched);
      assert.equal(patched.issue.dismissed, true);
      assert.equal(patched.report.stats.criticalCount, 0);
      assert.equal(patched.report.stats.dismissedCount, 1);

      // Verify persisted JSON on disk matches patched counters
      const persisted = JSON.parse(
        await fsp.readFile(path.join(gobekliDir, 'qa_audit_report.json'), 'utf-8')
      ) as QualityAuditReport;
      assert.equal(persisted.stats.criticalCount, 0);
      assert.equal(persisted.stats.dismissedCount, 1);

      // --- 2B: "Baal kimdir?" (Kenan / Fenike Mitolojisi — Evrensellik Doğrulaması) ---
      const baalDir = path.join(tmpRoot, 'proj_baal_synth');
      await fsp.mkdir(path.join(baalDir, 'media', 'ai_images'), { recursive: true });
      const baalImg = path.join(baalDir, 'media', 'ai_images', 'baal_01.jpg');
      runFfmpegSync(
        ['-f', 'lavfi', '-i', 'testsrc2=size=960x540:duration=0.1', '-frames:v', '1', baalImg],
        'baal_s0'
      );

      const baalTimeline: AuditTimelineDocument = {
        projectTitle: 'Baal Kimdir? Kenan ve Fenike Mitolojisi',
        chapterTitles: [{ title: 'Ugarit Tabletleri ve Fırtına Tanrısı' }],
        scenes: [
          {
            orderNumber: 1,
            cleanTitle: 'Ugarit Tapınağında Baal',
            era: 'M.Ö. 1400 Tunç Çağı Kenan/Fenike',
            mediaType: 'ai_image',
            filename: 'media/ai_images/baal_01.jpg',
            matchedExcerpt:
              'Kenan ve Fenike panteonunda fırtına ve bereket tanrısı Baal, bronz kabartmalarda mızrakla betimlenirdi.',
          },
        ],
      };

      const baalReport = await runQualityAudit({
        projectDir: baalDir,
        projectSlug: 'proj_baal_synth',
        timeline: baalTimeline,
        llmInvoker: async (p) => {
          assert.equal(p.allowFlashFallback, false);
          return {
            modelUsed: 'Colab qwen4:latest',
            text: JSON.stringify({
              genre: 'mitoloji',
              era: 'M.Ö. 1500-900 Geç Tunç ve Demir Çağı (Kenan/Fenike)',
              region: 'Levant, Ugarit, Sur ve Sayda',
              allowedGarments: ['Kenan keten tuniği', 'Fenike moru şal'],
              allowedArchitecture: ['taş tapınak sunağı', 'basamaklı taş avlu'],
              allowedProps: ['bronz mızrak', 'kil çivi yazılı tablet'],
              forbiddenAnachronisms: ['Orta Çağ şövalyesi', 'çelik plaka zırh', 'Roma togası'],
              iconographyRules: ['Ugarit Baal steli boynuzlu miğfer ve şimşek asası'],
              ambientPalette: ['fırtına laciverti', 'bronz altın'],
            }),
          };
        },
        visionInvoker: async (p) => {
          assert.equal(p.allowFlashFallback, false);
          return {
            modelUsed: 'Colab qwen4:latest',
            text: JSON.stringify([
              {
                sceneIndex: 0,
                severity: 'critical',
                category: 'anachronism',
                visualObservation:
                  'Tapınak merdivenlerinde 14. yüzyıl Avrupa Orta Çağ şövalyesi çelik zırhla duruyor.',
                evidence:
                  'Kenan/Fenike Tunç Çağı Baal sahnesinde yasaklı Orta Çağ şövalyesi anakronizmi tespit edildi.',
                fixHint:
                  'Orta Çağ şövalyesini kaldırıp Tunç Çağı Kenan rahibi ve bronz kabartma ile değiştirin.',
              },
            ]),
          };
        },
      });

      assert.equal(baalReport.eraAnchor?.genre, 'mitoloji');
      assert.equal(baalReport.stats.criticalCount, 1);
      assert.equal(baalReport.issues[0]?.category, 'anachronism');
      assert.ok(baalReport.issues[0]?.evidence.includes('Orta Çağ şövalyesi'));

      console.log(
        '✅ Test 2 PASSED: Adli Vision + Evrensel Çıpa Kartı (Göbeklitepe Neolitik + Baal Mitoloji + Cache + Dismiss + CONTEXT_LENGTH_EXCEEDED kısmi rapor)'
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 3: allowFlashFallback: false Kalkanı & FLASH_APPROVAL_REQUIRED
    // =========================================================================
    {
      const shieldDir = path.join(tmpRoot, 'proj_flash_shield');
      await fsp.mkdir(path.join(shieldDir, 'media', 'ai_images'), { recursive: true });
      const img1 = path.join(shieldDir, 'media', 'ai_images', 'f1.jpg');
      const img2 = path.join(shieldDir, 'media', 'ai_images', 'f2.jpg');
      runFfmpegSync(
        ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:duration=0.1', '-frames:v', '1', img1],
        'flash_s1'
      );
      runFfmpegSync(
        ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:duration=0.1', '-frames:v', '1', img2],
        'flash_s2'
      );

      const shieldTimeline: AuditTimelineDocument = {
        projectTitle: 'Flash Kalkan Testi',
        scenes: [
          { orderNumber: 1, cleanTitle: 'Sahne 1', mediaType: 'ai_image', filename: 'media/ai_images/f1.jpg' },
          { orderNumber: 2, cleanTitle: 'Sahne 2', mediaType: 'ai_image', filename: 'media/ai_images/f2.jpg' },
        ],
      };

      const observedFlags: boolean[] = [];
      let visionAttempts = 0;

      const shieldReport = await runQualityAudit({
        projectDir: shieldDir,
        projectSlug: 'proj_flash_shield',
        timeline: shieldTimeline,
        llmInvoker: async (p) => {
          observedFlags.push(p.allowFlashFallback);
          return {
            text: JSON.stringify({
              genre: 'bilim',
              era: '21. Yüzyıl',
              region: 'Küresel',
              allowedGarments: ['laboratuvar önlüğü'],
              allowedArchitecture: ['modern laboratuvar'],
              allowedProps: ['mikroskop'],
              forbiddenAnachronisms: ['antik zırh'],
              iconographyRules: [],
              ambientPalette: ['soğuk mavi'],
            }),
          };
        },
        visionInvoker: async (p) => {
          observedFlags.push(p.allowFlashFallback);
          visionAttempts += 1;
          const flashErr = new Error(
            'Hem Gemini Hydrogen hem Colab meşgul; kullanıcı onayı olmadan Flash kullanılmadı.'
          ) as Error & { code?: string };
          flashErr.code = 'FLASH_APPROVAL_REQUIRED';
          throw flashErr;
        },
      });

      assert.ok(observedFlags.length >= 2, 'Router invokers must be called');
      assert.ok(
        observedFlags.every((flag) => flag === false),
        'Test 3a failed: allowFlashFallback must ALWAYS be false'
      );
      assert.equal(
        visionAttempts,
        1,
        'Test 3b failed: audit must halt IMMEDIATELY on FLASH_APPROVAL_REQUIRED without retrying or continuing'
      );
      assert.equal(shieldReport.errorCode, 'FLASH_APPROVAL_REQUIRED');
      assert.equal(shieldReport.partial, true);
      assert.equal(shieldReport.stats.skippedScenes, 2);

      console.log(
        '✅ Test 3 PASSED: allowFlashFallback: false kalkanı + FLASH_APPROVAL_REQUIRED anında güvenli duruş'
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 4: Kare Çıkarıcı (768px + MP4 %55 Orta Nokta) & os.tmpdir() Sıfır Artık
    // =========================================================================
    {
      const frameDir = path.join(tmpRoot, 'proj_frame_extract');
      const dedicatedTempDir = path.join(tmpRoot, 'frame_scratch_tmp');
      await fsp.mkdir(frameDir, { recursive: true });
      await fsp.mkdir(dedicatedTempDir, { recursive: true });

      const bigJpg = path.join(frameDir, 'wide_1280.jpg');
      runFfmpegSync(
        ['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:duration=0.1', '-frames:v', '1', bigJpg],
        'wide_1280.jpg'
      );

      const videoMp4 = path.join(frameDir, 'clip_2sec.mp4');
      runFfmpegSync(
        [
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=1280x720:rate=15:duration=2',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          videoMp4,
        ],
        'clip_2sec.mp4'
      );

      const imgFrame = await extractSceneAuditFrame({
        filePath: bigJpg,
        mediaKind: 'image',
        tempDir: dedicatedTempDir,
      });
      assert.ok(imgFrame, 'Image frame must be extracted');
      assert.equal(imgFrame.width, 768, `Expected 768px image width, got ${imgFrame.width}`);
      const imgBytes = Buffer.from(imgFrame.base64, 'base64');
      assert.equal(imgBytes[0], 0xff);
      assert.equal(imgBytes[1], 0xd8, 'Extracted image must be valid JPEG');

      const vidFrame = await extractSceneAuditFrame({
        filePath: videoMp4,
        mediaKind: 'video',
        tempDir: dedicatedTempDir,
      });
      assert.ok(vidFrame, 'MP4 frame must be extracted');
      assert.equal(vidFrame.width, 768, `Expected 768px video frame width, got ${vidFrame.width}`);
      assert.ok(
        typeof vidFrame.sampledAtSec === 'number' &&
          vidFrame.sampledAtSec >= 0.9 &&
          vidFrame.sampledAtSec <= 1.3,
        `Expected ~55% midpoint of 2s clip (~1.1s), got ${vidFrame.sampledAtSec}`
      );
      const vidBytes = Buffer.from(vidFrame.base64, 'base64');
      assert.equal(vidBytes[0], 0xff);
      assert.equal(vidBytes[1], 0xd8, 'Extracted MP4 frame must be valid JPEG');

      // Verify ZERO leftover files in tempDir!
      const leftovers = await fsp.readdir(dedicatedTempDir);
      assert.equal(
        leftovers.length,
        0,
        `Test 4 failed: leftover temp files found: ${leftovers.join(', ')}`
      );

      console.log(
        '✅ Test 4 PASSED: 768px JPEG + 2sn MP4 %55 orta kare çıkarımı ve os.tmpdir() 0 artık dosya doğrulaması'
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 5 (v4.2-F): Çok-Dönemli Harness (timelineEras[]) & 04_qa_auditor Kalibrasyon Kuralları
    // =========================================================================
    {
      const eraHarness = loadHarness('era_anchor');
      const qaHarness = loadHarness('qa_auditor');

      assert.ok(
        eraHarness.includes('timelineEras'),
        'Test 5a failed: 01_era_anchor.md must define optional timelineEras[]'
      );
      assert.ok(
        qaHarness.includes('Çok-Dönemli Doğrulama') &&
          qaHarness.includes('İnfografik & Belgesel HUD Muafiyeti') &&
          qaHarness.includes('İBADETHANELERİN') &&
          qaHarness.includes('Kesik Anlatım Muafiyeti') &&
          qaHarness.includes('3 en kritik benzersiz bulgu'),
        'Test 5b failed: 04_qa_auditor.md must include all 5 v4.2-F calibration rules'
      );

      const multiEraDir = path.join(tmpRoot, 'proj_multi_era');
      await fsp.mkdir(multiEraDir, { recursive: true });
      const multiTimeline: AuditTimelineDocument = {
        projectTitle: 'Tapınakların Tarihi: Göbeklitepe’den Günümüze',
        scenes: [
          { orderNumber: 1, cleanTitle: 'Göbeklitepe', era: 'M.Ö. 9600' },
          { orderNumber: 2, cleanTitle: 'Çatalhöyük Evleri', era: 'M.Ö. 7000' },
          { orderNumber: 3, cleanTitle: 'Sümer Uruk Zigguratı', era: 'M.Ö. 3000' },
        ],
      };

      const { eraAnchor } = await ensureEraAnchorSheet({
        projectDir: multiEraDir,
        projectSlug: 'proj_multi_era',
        timeline: multiTimeline,
        llmInvoker: async (p) => {
          assert.equal(p.allowFlashFallback, false);
          return {
            modelUsed: 'gemini-4-hydrogen',
            text: JSON.stringify({
              genre: 'tarih',
              era: 'M.Ö. 9600-8200 Neolitik',
              region: 'Anadolu ve Mezopotamya',
              allowedGarments: ['ham post'],
              allowedArchitecture: ['T biçimli dikilitaş'],
              allowedProps: ['çakmaktaşı'],
              forbiddenAnachronisms: ['modern kıyafet'],
              iconographyRules: ['İslam = Hilal ve Yıldız'],
              ambientPalette: ['kireçtaşı', 'kehribar'],
              timelineEras: [
                {
                  label: 'Çatalhöyük',
                  era: 'M.Ö. 7400-6200',
                  region: 'Konya Ovası',
                  allowedArchitecture: ['kerpiç bitişik evler', 'damdan giriş'],
                  allowedGarments: ['dokuma keten', 'deri'],
                },
                {
                  label: 'Sümer / Uruk',
                  era: 'M.Ö. 3500-2000',
                  region: 'Güney Mezopotamya',
                  allowedArchitecture: ['kerpiç ziggurat', 'çivi yazılı tablet arşivi'],
                  allowedGarments: ['kaunakes etek'],
                },
              ],
            }),
          };
        },
      });

      assert.equal(eraAnchor.timelineEras?.length, 2, 'Test 5c failed: timelineEras[] must be preserved');
      assert.equal(eraAnchor.timelineEras?.[0]?.label, 'Çatalhöyük');
      assert.equal(eraAnchor.timelineEras?.[1]?.label, 'Sümer / Uruk');

      console.log(
        '✅ Test 5 PASSED: Çok-dönemli timelineEras[] ve 01_era_anchor / 04_qa_auditor v4.2-F kuralları doğrulandı'
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 6 (v4.2-F): 90 sn Hydrogen Devre-Kesici + maxTokens <= 1200 + visualType + 3-Bulgu Sınırı
    // =========================================================================
    {
      const cbDir = path.join(tmpRoot, 'proj_circuit_breaker');
      await fsp.mkdir(path.join(cbDir, 'media', 'ai_images'), { recursive: true });
      await fsp.mkdir(path.join(cbDir, 'custom_html'), { recursive: true });

      const imgs: string[] = [];
      for (let i = 0; i < 4; i++) {
        const p = path.join(cbDir, 'media', 'ai_images', `cb_${i}.jpg`);
        runFfmpegSync(
          ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:duration=0.1', '-frames:v', '1', p],
          `cb_${i}`
        );
        imgs.push(`media/ai_images/cb_${i}.jpg`);
      }
      await fsp.writeFile(
        path.join(cbDir, 'custom_html', 'cb_2.html'),
        `<!DOCTYPE html><html><body><h2>Zaman Çizelgesi</h2><svg width="200" height="80"><rect width="200" height="80" fill="#222"/></svg></body></html>`,
        'utf-8'
      );

      const cbTimeline: AuditTimelineDocument = {
        projectTitle: 'Devre-Kesici Test Belgeseli',
        scenes: [
          { orderNumber: 1, cleanTitle: 'Sahne 1', mediaType: 'ai_image', filename: imgs[0] },
          { orderNumber: 2, cleanTitle: 'Sahne 2', mediaType: 'ai_image', filename: imgs[1] },
          {
            orderNumber: 3,
            cleanTitle: 'İnfografik Sahne 3',
            mediaType: 'motion_graphic',
            visualType: 'custom_html',
            filename: imgs[2],
            customHtmlPath: 'custom_html/cb_2.html',
          },
          { orderNumber: 4, cleanTitle: 'Sahne 4 (Cooldown Sonrası)', mediaType: 'ai_image', filename: imgs[3] },
        ],
      };

      let fakeNow = 1_700_000_000_000;
      const recordedCalls: Array<{
        idx: number;
        preferColabDirect?: boolean;
        maxTokens?: number;
        hydrogenTimeoutMs?: number;
        colabTimeoutMs?: number;
        allowFlashFallback: boolean;
        prompt: string;
      }> = [];

      const cbReport = await runQualityAudit({
        projectDir: cbDir,
        projectSlug: 'proj_circuit_breaker',
        timeline: cbTimeline,
        hydrogenCircuitCooldownMs: 90_000,
        nowFn: () => fakeNow,
        llmInvoker: async (p) => {
          assert.equal(p.allowFlashFallback, false);
          return {
            modelUsed: 'gemini-4-hydrogen',
            text: JSON.stringify({
              genre: 'tarih',
              era: 'M.Ö. 9600',
              region: 'Anadolu',
              allowedGarments: ['post'],
              allowedArchitecture: ['taş'],
              allowedProps: ['çakmaktaşı'],
              forbiddenAnachronisms: ['plastik'],
              iconographyRules: [],
              ambientPalette: ['altın'],
            }),
          };
        },
        visionInvoker: async (p: QualityAuditVisionCallParams) => {
          const callIdx = recordedCalls.length;
          recordedCalls.push({
            idx: callIdx,
            preferColabDirect: p.preferColabDirect,
            maxTokens: p.maxTokens,
            hydrogenTimeoutMs: p.hydrogenTimeoutMs,
            colabTimeoutMs: p.colabTimeoutMs,
            allowFlashFallback: p.allowFlashFallback,
            prompt: p.prompt,
          });

          assert.equal(p.allowFlashFallback, false, 'allowFlashFallback must stay false');
          assert.ok(
            typeof p.maxTokens === 'number' && p.maxTokens <= 1200,
            `Expected maxTokens <= 1200, got ${p.maxTokens}`
          );
          assert.equal(p.maxTokens, QA_VISION_MAX_TOKENS);
          assert.equal(p.hydrogenTimeoutMs, QA_HYDROGEN_TIMEOUT_MS);
          assert.equal(p.colabTimeoutMs, QA_COLAB_TIMEOUT_MS);

          if (callIdx === 0) {
            // 1st consecutive Hydrogen 503 -> Colab qwen4 fallback
            fakeNow += 5_000;
            return {
              text: JSON.stringify([
                // 5 noisy/duplicate issues for scene 0 — must be deduped & capped at <= 3!
                { sceneIndex: 0, severity: 'critical', category: 'anachronism', visualObservation: 'Kabartmada metal kılıç var', evidence: 'Neolitik çağda metal kılıç anakronizmi var', fixHint: 'Taş alet kullanın' },
                { sceneIndex: 0, severity: 'warning', category: 'anachronism', visualObservation: 'Kabartmada metal kılıç görünüyor', evidence: 'Neolitik çağda metal kılıç anakronizmi tespit edildi', fixHint: 'Taş alet kullanın' },
                { sceneIndex: 0, severity: 'critical', category: 'turkish_text', visualObservation: 'İngilizce başlık', evidence: 'Ekranda ENGLISH TITLE yazıyor', fixHint: 'Türkçeleştirin' },
                { sceneIndex: 0, severity: 'warning', category: 'visual_defect', visualObservation: 'Köşe bulanık', evidence: 'Sol üst köşe aşırı bulanık görünüyor', fixHint: 'Netleştirin' },
                { sceneIndex: 0, severity: 'warning', category: 'weak_match', visualObservation: 'Farklı mekan', evidence: 'Anlatımdaki tepe görünmüyor', fixHint: 'Tepe ekleyin' },
              ]),
              modelUsed: 'Colab · qwen4:latest',
              fallbackFrom: 'gemini-4-hydrogen',
              fallbackReason: '503 UNAVAILABLE',
              hydrogenFailedStatus: 503,
            };
          }
          if (callIdx === 1) {
            // 2nd consecutive Hydrogen 429 -> Colab qwen4 fallback => triggers 90s circuit breaker!
            fakeNow += 5_000;
            return {
              text: '[]',
              modelUsed: 'Colab · qwen4:latest',
              fallbackFrom: 'gemini-4-hydrogen',
              fallbackReason: '429 RESOURCE_EXHAUSTED',
              hydrogenFailedStatus: 429,
            };
          }
          if (callIdx === 2) {
            // Scene 2 runs within 90s cooldown -> MUST bypass Hydrogen directly to Colab!
            // Advance clock past 90s so Scene 3 probes Hydrogen again.
            fakeNow += 91_000;
            return {
              text: '[]',
              modelUsed: 'Colab · qwen4:latest',
            };
          }
          // Scene 3 runs after 90s cooldown expired -> Hydrogen is probed again!
          return {
            text: '[]',
            modelUsed: 'gemini-4-hydrogen',
          };
        },
      });

      assert.equal(recordedCalls.length, 4);
      assert.equal(recordedCalls[0].preferColabDirect, false, 'Call 0 tries Hydrogen first');
      assert.equal(recordedCalls[1].preferColabDirect, false, 'Call 1 tries Hydrogen first (2nd consecutive busy)');
      assert.equal(
        recordedCalls[2].preferColabDirect,
        true,
        'Test 6a failed: Call 2 MUST go directly to Colab after 2 consecutive 503/429 Hydrogen fallbacks'
      );
      assert.equal(
        recordedCalls[3].preferColabDirect,
        false,
        'Test 6b failed: Call 3 MUST probe Hydrogen again after 90s cooldown expires'
      );
      assert.ok(
        recordedCalls[2].prompt.includes('visualType="custom_html"') &&
          recordedCalls[2].prompt.includes('INFOGRAFIK_MUAFIYETI'),
        'Test 6c failed: Vision prompt must pass visualType="custom_html" and infographic exemption'
      );

      const scene0Issues = cbReport.issues.filter((i) => i.sceneIndex === 0);
      assert.ok(
        scene0Issues.length <= 3 && scene0Issues.length === 3,
        `Test 6d failed: Scene 0 must be deduped & capped at max 3 issues, got ${scene0Issues.length}`
      );
      assert.equal(
        scene0Issues.filter((i) => i.category === 'anachronism').length,
        1,
        'Test 6e failed: Near-duplicate anachronism issues on same scene must be deduplicated'
      );

      // Direct unit check on dedupeAndCapSceneVisionIssues
      const directCapped = dedupeAndCapSceneVisionIssues(scene0Issues, 2);
      assert.equal(directCapped.length, 2);

      console.log(
        '✅ Test 6 PASSED: 90sn Hydrogen devre-kesici + maxTokens=1200 + 35sn/90sn timeout + visualType + max 3 bulgu tekilleştirme'
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 7 (v4.2-F): CSS border-radius: 50% İslam Çemberi & custom_html / custom_scenes Disk Çözümleme
    // =========================================================================
    {
      const cssDir = path.join(tmpRoot, 'proj_css_islam_circle');
      await fsp.mkdir(path.join(cssDir, 'custom_html'), { recursive: true });
      await fsp.mkdir(path.join(cssDir, 'custom_scenes'), { recursive: true });

      // Case A: Comparative multi-religion card in custom_html/ where Judaism has <polygon>
      // and Islam has ONLY a CSS border-radius: 50% empty ring (no crescent/star)
      const cssRingHtmlPath = path.join(cssDir, 'custom_html', 'scene_01_religions.html');
      await fsp.writeFile(
        cssRingHtmlPath,
        `<!DOCTYPE html><html><head><style>.islam-ring { width: 64px; height: 64px; border-radius: 50%; border: 3px solid #D99B26; }</style></head>
        <body>
          <div class="card"><svg viewBox="0 0 40 40"><polygon points="20,2 38,34 2,34"/></svg><span>Yahudilik</span></div>
          <div class="card"><div class="islam-ring"></div><span>İslam</span></div>
        </body></html>`,
        'utf-8'
      );

      // Case B: Inline border-radius: 50% discovered via custom_scenes/ without explicit customHtmlPath
      const customScenesHtmlPath = path.join(cssDir, 'custom_scenes', 'scene_02.html');
      await fsp.writeFile(
        customScenesHtmlPath,
        `<!DOCTYPE html><html><body><div style="width:56px;height:56px;border-radius:50%;border:2px solid gold;"></div><h3>İslam ve İbadethaneler</h3></body></html>`,
        'utf-8'
      );

      // Case C: Valid Islam card with crescent SVG arc path (must NOT trigger false positive!)
      const validIslamHtmlPath = path.join(cssDir, 'custom_html', 'scene_03_valid.html');
      await fsp.writeFile(
        validIslamHtmlPath,
        `<!DOCTYPE html><html><body><div style="border-radius:50%;padding:8px;"><svg viewBox="0 0 40 40"><path d="M22 6 A14 14 0 1 0 22 34 A10 10 0 1 1 22 6 Z" fill="#D99B26"/></svg></div><h3>İslam</h3></body></html>`,
        'utf-8'
      );

      const cssIssues = await runLocalPreChecks({
        projectDir: cssDir,
        scenes: [
          {
            orderNumber: 1,
            cleanTitle: 'Üç Büyük İnanç Karşılaştırması',
            mediaType: 'motion_graphic',
            customHtmlPath: 'custom_html/scene_01_religions.html',
          },
          {
            orderNumber: 2,
            cleanTitle: 'İslam İbadethaneleri',
            mediaType: 'motion_graphic',
            motionSpec: { template: 'custom_html' },
          },
          {
            orderNumber: 3,
            cleanTitle: 'Hilal ve Yıldız Doğru Kullanımı',
            mediaType: 'motion_graphic',
            customHtmlPath: 'custom_html/scene_03_valid.html',
          },
        ],
      });

      assert.ok(
        cssIssues.some(
          (i) =>
            i.sceneIndex === 0 &&
            i.category === 'iconography' &&
            i.severity === 'critical' &&
            i.evidence.includes('border-radius: 50%')
        ),
        'Test 7a failed: CSS class border-radius: 50% next to İslam in multi-religion card must be flagged'
      );
      assert.ok(
        cssIssues.some(
          (i) =>
            i.sceneIndex === 1 &&
            i.category === 'iconography' &&
            i.severity === 'critical' &&
            i.evidence.includes('border-radius: 50%')
        ),
        'Test 7b failed: custom_scenes/scene_02.html inline border-radius: 50% must be auto-discovered and flagged'
      );
      assert.equal(
        cssIssues.filter((i) => i.sceneIndex === 2 && i.category === 'iconography').length,
        0,
        'Test 7c failed: Valid crescent SVG arc path must NOT trigger Islamic empty-circle false positive'
      );

      console.log(
        '✅ Test 7 PASSED: CSS border-radius: 50% İslam boş çemberi + custom_html/custom_scenes disk çözümleme (0 false positive)'
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 8 (v4.2-F): Dürüst Durum Rozeti & Rapor Kopyalama Formatlayıcı
    // =========================================================================
    {
      const failed102Report: QualityAuditReport = {
        auditedAt: '2026-12-09T04:00:00.000Z',
        scope: 'all',
        eraAnchor: {
          genre: 'tarih',
          era: 'M.Ö. 9600 Neolitik',
          region: 'Şanlıurfa',
          allowedGarments: ['ham post'],
          allowedArchitecture: ['T biçimli dikilitaş'],
          allowedProps: ['taş keski'],
          forbiddenAnachronisms: ['Arap cübbesi'],
          iconographyRules: ['İslam = Hilal & Yıldız'],
          ambientPalette: ['altın'],
          timelineEras: [
            {
              label: 'Sümer',
              era: 'M.Ö. 3000',
              region: 'Mezopotamya',
              allowedArchitecture: ['ziggurat'],
              allowedGarments: ['tunik'],
            },
          ],
        },
        stats: {
          totalScenes: 102,
          auditedScenes: 0,
          skippedScenes: 102,
          criticalCount: 0,
          warningCount: 0,
          dismissedCount: 0,
        },
        skippedScenes: Array.from({ length: 102 }, (_, idx) => ({
          sceneIndex: idx,
          orderNumber: idx + 1,
          reason: 'FLASH_APPROVAL_REQUIRED nedeniyle durduruldu',
        })),
        issues: [],
        partial: true,
        stoppedReason: 'Hydrogen ve Colab meşgul; kullanıcı onayı olmadan Flash kullanılmadı.',
        errorCode: 'FLASH_APPROVAL_REQUIRED',
      };

      const incompleteStatus = getQualityAuditStatusSummary(failed102Report);
      assert.equal(incompleteStatus.kind, 'incomplete');
      assert.ok(
        incompleteStatus.label.includes('Denetim Tamamlanamadı') &&
          incompleteStatus.label.includes('102 sahne atlandı'),
        `Test 8a failed: Expected incomplete label, got "${incompleteStatus.label}"`
      );
      assert.equal(
        /temiz/i.test(incompleteStatus.label),
        false,
        'Test 8b failed: auditedScenes=0 & skippedScenes=102 MUST NEVER show "Temiz"'
      );

      const partialReport: QualityAuditReport = {
        ...failed102Report,
        stats: {
          totalScenes: 102,
          auditedScenes: 80,
          skippedScenes: 22,
          criticalCount: 0,
          warningCount: 1,
          dismissedCount: 1,
        },
        skippedScenes: failed102Report.skippedScenes.slice(0, 22),
        issues: [
          {
            id: 'qa_active_1',
            sceneIndex: 4,
            orderNumber: 5,
            sceneTitle: 'Tapınak Kabartması',
            severity: 'warning',
            category: 'weak_match',
            visualObservation: 'Geniş plan boş vadi görünüyor.',
            evidence: 'Anlatımdaki kabartma detayı kadrajda yok.',
            fixHint: 'Yakın plan kireçtaşı kabartma görseli seçin.',
            source: 'vision',
          },
          {
            id: 'qa_dismissed_1',
            sceneIndex: 1,
            orderNumber: 2,
            sceneTitle: 'Çözülen Sahne',
            severity: 'critical',
            category: 'anachronism',
            visualObservation: 'Eski bulgu',
            evidence: 'Çözüldü olarak işaretlendi',
            fixHint: 'Gerek yok',
            source: 'vision',
            dismissed: true,
          },
        ],
      };

      const partialStatus = getQualityAuditStatusSummary(partialReport);
      assert.equal(partialStatus.kind, 'partial');
      assert.ok(
        partialStatus.label.includes('Kısmi Denetim') &&
          partialStatus.label.includes('80 tarandı') &&
          partialStatus.label.includes('22 atlandı'),
        `Test 8c failed: Expected partial label, got "${partialStatus.label}"`
      );
      assert.equal(/temiz/i.test(partialStatus.label), false);

      const clipboardText = formatQualityAuditReportForClipboard({
        projectName: 'gobeklitepe_belgeseli',
        report: partialReport,
      });
      assert.ok(clipboardText.includes('gobeklitepe_belgeseli'), 'Clipboard report must include project name');
      assert.ok(clipboardText.includes('Kritik: 0 | Uyarı: 1 | Taranan: 80 | Atlanan: 22'), 'Clipboard report must include summary counters');
      assert.ok(clipboardText.includes('Dönem & Alan Çıpa Kartı') && clipboardText.includes('Sümer'), 'Clipboard report must include Era Anchor & timelineEras');
      assert.ok(clipboardText.includes('Sahne #5 — Tapınak Kabartması'), 'Clipboard report must include active findings');
      assert.equal(clipboardText.includes('Çözülen Sahne'), false, 'Clipboard report must exclude dismissed findings');

      console.log(
        '✅ Test 8 PASSED: Dürüst durum rozeti (102 atlandı -> Tamamlanamadı, kısmi -> Kısmi Denetim) & Raporu Kopyala formatlayıcı'
      );
      passed += 1;
    }

    console.log(`\n🎉 TÜM v4.2-F TESTLERİ BAŞARIYLA GEÇTİ (${passed}/8) — 0 canlı LLM çağrısı.`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    assert.equal(
      fs.existsSync(tmpRoot),
      false,
      'Temporary test root must be completely deleted in finally'
    );
  }
}

main().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
