/**
 * Isolated 0-LLM verification suite for v4.5:
 *  - Test 1: No-op self-repeating Vision post-filter ('X' -> 'X')
 *  - Test 2: Single-letter Turkish İ/I/Ö hallucination filter (verified against HTML source)
 *            + 0-quota deterministic HTML text auditor (Lorem ipsum, mojibake Ã§, Ierleşik/Ibadethane -> source: 'local_html')
 *  - Test 3: Cross-era false anachronism shield (M.Ö. 9600–8200 anchor vs M.Ö. 3500 Sümer scene)
 *            + end-to-end runQualityAudit with mock Vision invoker (0 live LLM, allowFlashFallback: false)
 *  - Test 4: clearQualityAuditReport disk cleanup + idempotency + sfx-library/events & vulture_hawk fallback counter
 *  - Test 5: Static verification of 04_qa_auditor.md, QualityAuditModal.tsx, Step3Export.tsx, server.ts & v4.5 offline guide
 *
 * Strictly isolated inside os.tmpdir(), 0 live LLM calls, full cleanup in finally.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getHarnessStats, loadHarness } from './harnessLoader.ts';
import {
  auditHtmlVisibleTextDeterministic,
  clearQualityAuditReport,
  postFilterVisionIssues,
  readQualityAuditState,
  runDeterministicPreAudit,
  runLocalPreChecks,
  runQualityAudit,
  type AuditTimelineDocument,
  type AuditTimelineScene,
  type EraAnchorSheet,
  type QualityAuditIssue,
} from './qualityAuditor.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');
const HARNESSES_DIR = path.resolve(WORKSPACE_ROOT, 'harnesses');

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function makeVisionIssue(overrides: Partial<QualityAuditIssue>): QualityAuditIssue {
  return {
    id: `qa_test_${Math.random().toString(36).slice(2, 8)}`,
    sceneIndex: 0,
    orderNumber: 1,
    sceneTitle: 'Test Sahnesi',
    severity: 'critical',
    category: 'turkish_text',
    visualObservation: '',
    evidence: '',
    fixHint: '',
    source: 'vision',
    ...overrides,
  };
}

async function runTests() {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci-v45-qa-'));
  try {
    const baseAnchor: EraAnchorSheet = {
      genre: 'Tarih & Arkeoloji Belgeseli',
      era: 'M.Ö. 9600–8200 (Çanak Çömleksiz Neolitik)',
      region: 'Yukarı Mezopotamya / Güneydoğu Anadolu',
      allowedGarments: ['Hayvan postları', 'Dokuma olmayan ham deri'],
      allowedArchitecture: ['T-biçimli kireçtaşı dikilitaşlar', 'Yuvarlak taş duvarlı yapılar'],
      allowedProps: ['Çakmaktaşı aletler', 'Kireçtaşı kabartmalar'],
      forbiddenAnachronisms: ['Demir kılıç', 'Modern kıyafet', 'Çömlek', 'Ziggurat'],
      iconographyRules: ['Yüzsüz stilize T-sütunlar'],
      ambientPalette: ['Kireçtaşı kremi', 'Bozkır sarısı'],
      timelineEras: [
        {
          label: 'Göbeklitepe',
          era: 'M.Ö. 9600–8200',
          region: 'Şanlıurfa',
          allowedArchitecture: ['T-biçimli kireçtaşı dikilitaşlar'],
          allowedGarments: ['Hayvan postları'],
        },
        {
          label: 'Çatalhöyük',
          era: 'M.Ö. 7400–6200',
          region: 'Konya',
          allowedArchitecture: ['Bitişik kerpiç evler'],
          allowedGarments: ['Basit dokuma giysiler'],
        },
        {
          label: 'Sümer Şehir Devletleri',
          era: 'M.Ö. 3500–2000',
          region: 'Güney Mezopotamya',
          allowedArchitecture: ['Kerpiç ziggurat tapınakları'],
          allowedGarments: ['Yün kaunakes etekler'],
        },
      ],
    };

    const sampleScene: AuditTimelineScene = {
      id: 'scene_01',
      orderNumber: 1,
      cleanTitle: 'Göbeklitepe Başlık',
      mediaType: 'motion_graphic',
      durationSec: 8,
    };

    // =========================================================================
    // TEST 1: No-op / Self-repeating Vision Post-Filter
    // =========================================================================
    {
      const noopArrow = makeVisionIssue({
        visualObservation: "Başlıkta 'GÖBEKLİTEPE' yazısı görünüyor.",
        evidence: "'GÖBEKLİTEPE' -> 'GÖBEKLİTEPE' düzeltmesi gerekiyor.",
        fixHint: "'GÖBEKLİTEPE' ifadesini 'GÖBEKLİTEPE' olarak düzeltin.",
      });
      const noopSuffix = makeVisionIssue({
        visualObservation: 'Ekranda GÖBEKLİTEPE yazıyor.',
        evidence: "GÖBEKLİTEPE'yi GÖBEKLİTEPE olarak düzeltin.",
        fixHint: "GÖBEKLİTEPE'yi GÖBEKLİTEPE olarak düzeltin.",
      });
      const realDefect = makeVisionIssue({
        category: 'turkish_text',
        visualObservation: "Köşede İngilizce 'ARCHIVAL RECORD' plaketi görünüyor.",
        evidence: 'Türkçe belgeselde İngilizce metin sızıntısı var.',
        fixHint: 'İngilizce plaketi tamamen kaldırın.',
      });

      const res = postFilterVisionIssues({
        issues: [noopArrow, noopSuffix, realDefect],
        scene: sampleScene,
        eraAnchor: baseAnchor,
      });

      assert.equal(res.kept.length, 1, 'Test 1 failed: only genuine defect should be kept');
      assert.equal(res.kept[0].id, realDefect.id, 'Test 1 failed: real defect must survive');
      assert.equal(res.filtered.length, 2, 'Test 1 failed: both no-op findings must be filtered');
      assert.ok(
        res.filtered.every((f) => f.reason === 'no_op'),
        'Test 1 failed: filter reason must be no_op'
      );
      console.log('✅ Test 1 PASS — No-op kendini tekrar eden Vision bulguları temizlendi.');
    }

    // =========================================================================
    // TEST 2: Single-Letter İ/I/Ö Hallucination Filter + 0-Quota HTML Text Auditor
    // =========================================================================
    {
      const cleanHtml = `
        <!doctype html>
        <html lang="tr">
        <head><style>.box { content: "Placeholder"; color: #fff; }</style></head>
        <body>
          <h1>GÖBEKLİTEPE VE İBADETHANELERİN DOĞUŞU</h1>
          <p>Irak ve Irmak kıyılarında Işık altında ilk taş sütunlar.</p>
          <script>const debug = "Lorem ipsum";</script>
        </body>
        </html>
      `;

      // 2a. Clean HTML must produce 0 deterministic HTML text errors (style/script stripped & valid Irak/Irmak/Işık preserved!)
      const cleanIssues = auditHtmlVisibleTextDeterministic({
        htmlContent: cleanHtml,
        sceneIndex: 0,
        orderNumber: 1,
        sceneTitle: 'Temiz HTML',
      });
      assert.equal(
        cleanIssues.length,
        0,
        `Test 2a failed: clean HTML should have 0 issues (got ${JSON.stringify(cleanIssues)})`
      );

      // 2b. Vision hallucination claiming 'GÖBEKLITEPE' -> 'GÖBEKLİTEPE' when HTML actually has 'GÖBEKLİTEPE'
      const fakeDotIssue = makeVisionIssue({
        category: 'turkish_text',
        visualObservation: "Başlıkta 'GÖBEKLITEPE' yazıyor, küçük/noktasız I kullanılmış.",
        evidence: "'GÖBEKLITEPE' -> 'GÖBEKLİTEPE' olmalı.",
        fixHint: "'GÖBEKLITEPE' yazısını 'GÖBEKLİTEPE' olarak düzeltin.",
      });
      const fakeFiltered = postFilterVisionIssues({
        issues: [fakeDotIssue],
        scene: sampleScene,
        eraAnchor: baseAnchor,
        htmlVisibleText: 'GÖBEKLİTEPE VE İBADETHANELERİN DOĞUŞU',
      });
      assert.equal(
        fakeFiltered.kept.length,
        0,
        'Test 2b failed: hallucinated Vision İ/I finding must be dropped when typo does not exist in HTML'
      );
      assert.equal(fakeFiltered.filtered[0]?.reason, 'vision_tr_diacritic');

      // 2c. If HTML REALLY contains 'GÖBEKLITEPE', Vision finding MUST be kept!
      const realDotKept = postFilterVisionIssues({
        issues: [fakeDotIssue],
        scene: sampleScene,
        eraAnchor: baseAnchor,
        htmlVisibleText: 'GÖBEKLITEPE VE İBADETHANELERİN DOĞUŞU',
      });
      assert.equal(
        realDotKept.kept.length,
        1,
        'Test 2c failed: Vision İ/I finding MUST be kept when the broken spelling truly exists in HTML'
      );

      // 2d. 0-Quota Deterministic HTML Text Auditor catches Lorem ipsum, mojibake Ã§, and broken Ierleşik/Ibadethane
      const dirtyProjectDir = path.join(tempRoot, 'proj_html_audit');
      await fsp.mkdir(path.join(dirtyProjectDir, 'custom_html'), { recursive: true });
      const dirtyHtmlRel = 'custom_html/scene_01.html';
      const dirtyHtml = `
        <!doctype html>
        <html lang="tr">
        <body>
          <h1>Lorem ipsum — Chapter Title</h1>
          <p>GÃ¶beklitepe ve Ã§evre bÃ¶lgede Ierleşik hayata geçiş ve Ibadethane inşası.</p>
        </body>
        </html>
      `;
      await fsp.writeFile(path.join(dirtyProjectDir, dirtyHtmlRel), dirtyHtml, 'utf-8');
      await fsp.writeFile(
        path.join(dirtyProjectDir, 'scene_01.png'),
        Buffer.from(TINY_PNG_BASE64, 'base64')
      );

      const localIssues = await runLocalPreChecks({
        projectDir: dirtyProjectDir,
        scenes: [
          {
            id: 's1',
            orderNumber: 1,
            cleanTitle: 'Bozuk HTML Sahnesi',
            mediaType: 'motion_graphic',
            filename: 'scene_01.png',
            customHtmlPath: dirtyHtmlRel,
          },
        ],
      });

      const localHtmlIssues = localIssues.filter((it) => it.source === 'local_html');
      assert.ok(
        localHtmlIssues.some((it) => /Lorem ipsum/i.test(it.evidence)),
        'Test 2d failed: deterministic HTML auditor must catch Lorem ipsum with source=local_html'
      );
      assert.ok(
        localHtmlIssues.some((it) => /mojibake/i.test(it.evidence)),
        'Test 2d failed: deterministic HTML auditor must catch Turkish mojibake (Ã§/Ã¶) with source=local_html'
      );
      assert.ok(
        localHtmlIssues.some((it) => /Ierleşik|Ibadethane/.test(it.evidence)),
        'Test 2d failed: deterministic HTML auditor must catch broken Turkish I/i (Ierleşik/Ibadethane) with source=local_html'
      );
      console.log(
        `✅ Test 2 PASS — Vision İ/I halüsinasyon süzgeci & 0-Kota HTML Denetçisi (${localHtmlIssues.length} local_html bulgusu) doğrulandı.`
      );
    }

    // =========================================================================
    // TEST 3: Cross-Era False Anachronism Shield + End-to-End Mock Vision Run
    // =========================================================================
    {
      const sumerScene: AuditTimelineScene = {
        id: 'scene_sumer',
        orderNumber: 42,
        cleanTitle: 'Sümer Zigguratları ve İlk Şehirler',
        era: 'M.Ö. 3500 Sümer',
        matchedExcerpt:
          'M.Ö. 3500 civarında Güney Mezopotamya’da Sümer şehir devletleri ve devasa ziggurat tapınakları yükseldi.',
        mediaType: 'ai_image',
        filename: 'sumer.png',
      };

      const falseAnchorAnachronism = makeVisionIssue({
        sceneIndex: 0,
        orderNumber: 42,
        sceneEffectiveEra: 'M.Ö. 3500 Sümer',
        category: 'anachronism',
        severity: 'critical',
        visualObservation: 'Karede kerpiçten basamaklı bir Sümer zigguratı görünüyor.',
        evidence:
          'Ana dönem M.Ö. 9600–8200 Çanak Çömleksiz Neolitik aralığının dışında; ziggurat bu dönemde henüz yoktu.',
        fixHint: 'Görseli Göbeklitepe T-dikilitaşlarıyla değiştirin.',
      });

      const realModernLeak = makeVisionIssue({
        sceneIndex: 0,
        orderNumber: 42,
        sceneEffectiveEra: 'M.Ö. 3500 Sümer',
        category: 'anachronism',
        severity: 'critical',
        visualObservation: 'Arka planda kot pantolon giyen ve elinde akıllı telefon tutan bir figür var.',
        evidence: 'M.Ö. 3500 Sümer sahnesinde modern akıllı telefon ve kot pantolon kabul edilemez.',
        fixHint: 'Modern figür içermeyen temiz bir Sümer görseli atayın.',
      });

      const crossRes = postFilterVisionIssues({
        issues: [falseAnchorAnachronism, realModernLeak],
        scene: sumerScene,
        eraAnchor: baseAnchor,
      });

      assert.equal(crossRes.filtered.length, 1, 'Test 3a failed: main-anchor-enforcing cross-era finding must be dropped');
      assert.equal(crossRes.filtered[0].reason, 'cross_era_anchor');
      assert.equal(crossRes.kept.length, 1, 'Test 3a failed: genuine modern leak in Sumer scene MUST be kept');
      assert.equal(crossRes.kept[0].id, realModernLeak.id);

      // End-to-end runQualityAudit with mock Vision invoker (0 live LLM calls)
      const e2eDir = path.join(tempRoot, 'proj_e2e');
      await fsp.mkdir(e2eDir, { recursive: true });
      await fsp.writeFile(
        path.join(e2eDir, 'sumer.png'),
        Buffer.from(TINY_PNG_BASE64, 'base64')
      );
      await fsp.writeFile(
        path.join(e2eDir, 'era_anchor.json'),
        JSON.stringify(baseAnchor, null, 2),
        'utf-8'
      );
      const timeline: AuditTimelineDocument = {
        title: 'Göbeklitepe ve İnanç Tarihi',
        scenes: [sumerScene],
      };
      await fsp.writeFile(
        path.join(e2eDir, 'timeline.json'),
        JSON.stringify(timeline, null, 2),
        'utf-8'
      );

      let receivedAllowFlash: boolean | undefined;
      const e2eReport = await runQualityAudit({
        projectDir: e2eDir,
        projectSlug: 'test-e2e-v45',
        timeline,
        harnessesDir: HARNESSES_DIR,
        tempDir: path.join(tempRoot, 'frames'),
        visionInvoker: async (req) => {
          receivedAllowFlash = req.allowFlashFallback;
          return {
            modelUsed: 'mock-qwen4:latest',
            text: JSON.stringify([
              {
                sceneIndex: 0,
                sceneEffectiveEra: 'M.Ö. 3500 Sümer',
                severity: 'critical',
                category: 'anachronism',
                visualObservation: 'Karede Sümer zigguratı var.',
                evidence: 'Ana dönem M.Ö. 9600–8200 aralığının dışında.',
                fixHint: 'Neolitik kare kullanın.',
              },
              {
                sceneIndex: 0,
                severity: 'critical',
                category: 'turkish_text',
                visualObservation: 'GÖBEKLİTEPE yazıyor.',
                evidence: "'GÖBEKLİTEPE' -> 'GÖBEKLİTEPE'",
                fixHint: "GÖBEKLİTEPE'yi GÖBEKLİTEPE olarak düzeltin.",
              },
            ]),
          };
        },
      });

      assert.equal(receivedAllowFlash, false, 'Test 3b failed: allowFlashFallback MUST stay false');
      assert.equal(
        e2eReport.issues.filter((i) => i.source === 'vision').length,
        0,
        'Test 3b failed: both noisy Vision findings must be filtered end-to-end inside runQualityAudit'
      );
      console.log('✅ Test 3 PASS — Çok-dönemli anakronizm kalkanı & uçtan uca 0-LLM Vision post-filter doğrulandı.');
    }

    // =========================================================================
    // TEST 4: clearQualityAuditReport + SFX events/ & vulture_hawk/ fallback
    // =========================================================================
    {
      const clearDir = path.join(tempRoot, 'proj_clear');
      await fsp.mkdir(clearDir, { recursive: true });
      const reportPath = path.join(clearDir, 'qa_audit_report.json');
      await fsp.writeFile(
        reportPath,
        JSON.stringify({
          projectSlug: 'proj-clear',
          auditedAt: new Date().toISOString(),
          scope: 'all',
          localOnly: true,
          eraAnchor: null,
          issues: [],
          skippedScenes: [],
          stats: {
            totalScenes: 1,
            auditedScenes: 1,
            skippedScenes: 0,
            criticalCount: 0,
            warningCount: 0,
            dismissedCount: 0,
          },
        }),
        'utf-8'
      );

      const beforeClear = await readQualityAuditState(clearDir);
      assert.ok(beforeClear.report !== null, 'Test 4a failed: report should exist before clear');

      const firstClear = await clearQualityAuditReport({
        projectDir: clearDir,
        projectSlug: 'proj-clear',
      });
      assert.equal(firstClear.cleared, true);
      assert.equal(firstClear.existed, true);
      assert.equal(fs.existsSync(reportPath), false, 'Test 4a failed: qa_audit_report.json must be removed');

      const afterClear = await readQualityAuditState(clearDir);
      assert.equal(afterClear.report, null, 'Test 4a failed: readQualityAuditState must return report=null after clear');

      // Idempotent second call when file is already absent
      const secondClear = await clearQualityAuditReport({
        projectDir: clearDir,
        projectSlug: 'proj-clear',
      });
      assert.equal(secondClear.cleared, true);
      assert.equal(secondClear.existed, false);

      // SFX events/ priority + vulture_hawk/ fallback counter
      const sfxDir = path.join(tempRoot, 'sfx_test_v45');
      await fsp.mkdir(path.join(sfxDir, 'ambience'), { recursive: true });
      await fsp.mkdir(path.join(sfxDir, 'vulture_hawk'), { recursive: true });
      await fsp.writeFile(path.join(sfxDir, 'ambience', 'wind_01.mp3'), Buffer.from('FAKEWIND'));
      await fsp.writeFile(path.join(sfxDir, 'vulture_hawk', 'hawk_screech.mp3'), Buffer.from('FAKEHAWK'));

      const preLegacyOnly = await runDeterministicPreAudit({
        projectDir: clearDir,
        timeline: { title: 'Test', scenes: [sampleScene] },
        sfxLibraryDir: sfxDir,
        checkRenderedOutputMp4: false,
      });
      assert.equal(
        preLegacyOnly.productionAudit.sfxForecast.eventsCount,
        1,
        'Test 4b failed: vulture_hawk/ fallback must be counted when events/ is absent'
      );

      // Now add events/vulture_cry.mp3 (same concept -> should NOT double-count vulture_hawk) + events/ezan.mp3
      await fsp.mkdir(path.join(sfxDir, 'events'), { recursive: true });
      await fsp.writeFile(path.join(sfxDir, 'events', 'vulture_cry.mp3'), Buffer.from('FAKEVULTURE'));
      await fsp.writeFile(path.join(sfxDir, 'events', 'ezan.mp3'), Buffer.from('FAKEEZAN'));

      const preWithEvents = await runDeterministicPreAudit({
        projectDir: clearDir,
        timeline: { title: 'Test', scenes: [sampleScene] },
        sfxLibraryDir: sfxDir,
        checkRenderedOutputMp4: false,
      });
      assert.equal(
        preWithEvents.productionAudit.sfxForecast.eventsCount,
        2,
        'Test 4c failed: events/ priority must avoid double-counting vulture_hawk when vulture exists in events/'
      );
      console.log('✅ Test 4 PASS — clearQualityAuditReport (idempotent) & sfx-library/events + vulture_hawk uyumu doğrulandı.');
    }

    // =========================================================================
    // TEST 5: Static Contract Checks (Harness, UI Components, Server, Offline Guide)
    // =========================================================================
    {
      const qaHarness = loadHarness('qa_auditor', undefined, { baseDir: HARNESSES_DIR });
      const stats = getHarnessStats({ baseDir: HARNESSES_DIR });
      const qaStat = stats.harnesses.find((h) => h.id === 'qa_auditor');
      assert.ok(qaStat && qaStat.estimatedTokens <= 1400, `04_qa_auditor.md token budget exceeded: ${qaStat?.estimatedTokens}`);
      assert.ok(qaHarness.includes('sceneEffectiveEra'), '04_qa_auditor.md must define sceneEffectiveEra');
      assert.ok(qaHarness.includes('Soyut Metafor Kalkanı'), '04_qa_auditor.md must include B-Roll/metaphor shield');
      assert.ok(qaHarness.includes('No-Op Yasağı'), '04_qa_auditor.md must include No-Op ban');

      const modalSrc = await fsp.readFile(
        path.join(WORKSPACE_ROOT, 'belgeselci/src/components/QualityAuditModal.tsx'),
        'utf-8'
      );
      assert.ok(modalSrc.includes('Raporu Temizle'), 'QualityAuditModal.tsx must render Raporu Temizle button');
      assert.ok(modalSrc.includes('clearQualityAuditReport'), 'QualityAuditModal.tsx must call clearQualityAuditReport');
      assert.ok(modalSrc.includes('onReportChange?.(null)'), 'QualityAuditModal.tsx must notify parent onReportChange(null)');

      const exportSrc = await fsp.readFile(
        path.join(WORKSPACE_ROOT, 'belgeselci/src/components/Step3Export.tsx'),
        'utf-8'
      );
      assert.ok(exportSrc.includes('🕵️ YZ Son Kontrolü Aç'), 'Step3Export.tsx must include neutral open label');
      assert.ok(exportSrc.includes('✅ YZ Son Kontrol Temiz · İncele →'), 'Step3Export.tsx must include clean label');
      assert.ok(exportSrc.includes('min-h-[40px]'), 'Step3Export.tsx QA button must have comfortable hit target');

      const serverSrc = await fsp.readFile(
        path.join(WORKSPACE_ROOT, 'belgeselci/server.ts'),
        'utf-8'
      );
      assert.ok(
        serverSrc.includes("app.delete('/api/projects/:slug/qa-audit'"),
        'server.ts must expose DELETE /api/projects/:slug/qa-audit'
      );

      const guideHtml = await fsp.readFile(
        path.join(WORKSPACE_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      assert.ok(guideHtml.includes('v4.5'), 'User guide must reference v4.5');
      assert.ok(guideHtml.includes('L4 (24 GB VRAM)'), 'User guide must explain Colab L4 24GB VRAM requirement');
      assert.ok(guideHtml.includes('Raporu Temizle'), 'User guide must explain Raporu Temizle button');
      assert.ok(guideHtml.includes('Çıpayı yenile'), 'User guide must explain Çıpayı yenile checkbox');
      assert.ok(guideHtml.includes('sfx-library/events/'), 'User guide must document sfx-library/events/');
      assert.ok(guideHtml.includes('Baal'), 'User guide roadmap must mention Baal next documentary');
      assert.equal(
        /(?:src|href)\s*=\s*["']https?:\/\//i.test(guideHtml),
        false,
        'User guide must stay 100% offline with 0 external http(s) URLs'
      );

      console.log(`✅ Test 5 PASS — Statik sözleşmeler, 04_qa_auditor (~${qaStat?.estimatedTokens} token), UI ve çevrimdışı v4.5 kılavuz doğrulandı.`);
    }

    console.log('\n🎉 ALL v4.5 QA CALIBRATION & UI/SFX/GUIDE TESTS PASSED (0 live LLM calls).');
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('❌ v4.5 test suite failed:', err);
  process.exit(1);
});
