/**
 * v4.3-G Isolated Regression Test
 * - 100% isolated under os.tmpdir()
 * - 0 live LLM / network calls
 * - Cleans up all temporary files in finally
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyAndOrganizeIntake,
  isIgnoredIntakeEntryName,
  scanPendingIntake,
} from './services/mediaIntakeClassifier.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');

async function testGhostFileFilteringAndIntakeLifecycle(): Promise<void> {
  // 1. Direct unit checks on ignored ghost/system/temp entry names
  const ignoredNames = [
    'desktop.ini',
    'Desktop.INI',
    'Thumbs.db',
    'thumbs.db',
    'ehthumbs.db',
    '.DS_Store',
    '._ghost_copy.png',
    '~$lockfile.png',
    'render_draft.tmp',
    'upload.part',
    'clip.crdownload',
    'backup.bak',
    'Icon\r',
  ];
  for (const name of ignoredNames) {
    assert.equal(
      isIgnoredIntakeEntryName(name),
      true,
      `Expected ghost/system/temp file "${name}" to be ignored`
    );
  }

  const validNames = [
    'ancient_temple_01.png',
    'desert_caravan.jpg',
    'ocean_waves.mp4',
    'roman_columns.webp',
  ];
  for (const name of validNames) {
    assert.equal(
      isIgnoredIntakeEntryName(name),
      false,
      `Expected valid media file "${name}" NOT to be ignored`
    );
  }

  // 2. Full isolated temp media-library lifecycle test
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'belgesel-v43g-intake-'));
  try {
    const intakeDir = path.join(tmpRoot, 'yeni_kategoriler');
    const aiArchiveDir = path.join(intakeDir, '_yz_arsiv');
    const emptySubDir = path.join(intakeDir, 'bos_klasor');
    const manualReviewDir = path.join(intakeDir, '_manuel_inceleme');
    const existingCategoryDir = path.join(tmpRoot, 'antik_tapinak_kalintilari');

    await fs.mkdir(aiArchiveDir, { recursive: true });
    await fs.mkdir(emptySubDir, { recursive: true });
    await fs.mkdir(manualReviewDir, { recursive: true });
    await fs.mkdir(existingCategoryDir, { recursive: true });

    // Create ghost/system/temp/invalid/0-byte/excluded files that MUST NOT be counted
    await fs.writeFile(path.join(intakeDir, 'desktop.ini'), '[.ShellClassInfo]\r\n');
    await fs.writeFile(path.join(intakeDir, 'Thumbs.db'), 'fake-thumbs-binary');
    await fs.writeFile(path.join(intakeDir, '.DS_Store'), 'mac-ds-store');
    await fs.writeFile(path.join(intakeDir, '._hidden_preview.png'), 'apple-double');
    await fs.writeFile(path.join(intakeDir, 'draft.tmp'), 'temporary-bytes');
    await fs.writeFile(path.join(intakeDir, 'download.part'), 'partial-bytes');
    await fs.writeFile(path.join(intakeDir, '~$temp_image.png'), 'office-temp');
    await fs.writeFile(path.join(intakeDir, 'zero_byte.png'), ''); // 0 bytes
    await fs.writeFile(path.join(intakeDir, 'notes.txt'), 'not media');
    await fs.writeFile(path.join(manualReviewDir, 'already_reviewed.png'), 'manual-review-data');

    // Create 2 real media files (1 manual, 1 _yz_arsiv)
    const realFile1 = path.join(intakeDir, 'stone_pillar_dawn.png');
    const realFile2 = path.join(aiArchiveDir, 'sanctuary_dusk.jpg');
    await fs.writeFile(realFile1, 'PNG-MOCK-DATA-1');
    await fs.writeFile(realFile2, 'JPG-MOCK-DATA-2');

    // Scan #1: must count strictly 2 real files, ignoring all ghost/system/empty entries
    const scan1 = await scanPendingIntake(tmpRoot);
    assert.equal(scan1.pendingCount, 2, `Expected 2 real pending files, got ${scan1.pendingCount}`);
    assert.equal(scan1.manualCount, 1, 'Expected 1 manual pending file');
    assert.equal(scan1.aiArchiveCount, 1, 'Expected 1 AI archive pending file');
    assert.ok(
      scan1.pendingSignature.startsWith('2:'),
      `Expected pendingSignature to start with "2:", got "${scan1.pendingSignature}"`
    );

    const scan1Repeat = await scanPendingIntake(tmpRoot);
    assert.equal(
      scan1Repeat.pendingSignature,
      scan1.pendingSignature,
      'pendingSignature must be deterministic across scans'
    );

    // Classify with 0-LLM deterministic mock invoker
    const result = await classifyAndOrganizeIntake({
      mediaLibraryRoot: tmpRoot,
      llmInvoker: async (params) => {
        const items: Array<{
          index: number;
          category: string;
          slugName: string;
          titleTr: string;
          confidence: number;
          needsManualReview: boolean;
          reason: string;
        }> = [];
        const lines = params.prompt.split('\n');
        for (const line of lines) {
          const match = line.match(/"index"\s*:\s*(\d+)/) || line.match(/^\s*(\d+)\.\s+/);
          if (match) {
            const idx = Number(match[1]);
            if (!items.some((x) => x.index === idx)) {
              items.push({
                index: idx,
                category: 'antik_tapinak_kalintilari',
                slugName: `antik_kalinti_${idx}`,
                titleTr: `Antik Kalıntı ${idx}`,
                confidence: 0.95,
                needsManualReview: false,
                reason: 'Mock test classification',
              });
            }
          }
        }
        return {
          text: JSON.stringify(items),
          modelUsed: 'mock-offline-test',
        };
      },
    });

    assert.equal(result.moved, 2, `Expected 2 moved files, got ${result.moved}`);
    assert.equal(result.failedCount ?? 0, 0, 'Expected 0 failed moves');
    assert.equal(result.pendingCount, 0, 'Expected 0 remaining pending files after classification');

    // Scan #2: must immediately drop to 0 and empty signature
    const scan2 = await scanPendingIntake(tmpRoot);
    assert.equal(scan2.pendingCount, 0, 'Follow-up scan must return 0 pending files');
    assert.equal(scan2.pendingSignature, '', 'Follow-up scan signature must be empty when 0 remain');

    // 3. Verify explicit Turkish reason when LLM is temporarily unavailable (allowFlashFallback: false)
    const remainingFile = path.join(intakeDir, 'unclassified_relic.png');
    await fs.writeFile(remainingFile, 'PNG-MOCK-DATA-3');
    const deferredResult = await classifyAndOrganizeIntake({
      mediaLibraryRoot: tmpRoot,
      llmInvoker: async () => {
        throw new Error('429 RESOURCE_EXHAUSTED');
      },
    });
    assert.equal(deferredResult.deferredLlmOffline, true, 'Expected deferredLlmOffline=true on LLM outage');
    assert.equal(deferredResult.pendingCount, 1, 'File should safely remain in yeni_kategoriler');
    assert.ok(
      typeof deferredResult.warningMessage === 'string' && deferredResult.warningMessage.length > 10,
      'Expected clear 1-line warningMessage explaining why file remained'
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

async function testStaticMinimalismAndRules(): Promise<void> {
  const readSrc = (relPath: string) =>
    fs.readFile(path.join(BELGESELCI_ROOT, relPath), 'utf8');

  const [
    workflowModalSrc,
    step1Src,
    step2Src,
    editorialBarSrc,
    step3Src,
    appSrc,
    editorApiSrc,
    serverSrc,
  ] = await Promise.all([
    readSrc('src/components/WorkflowSetupModal.tsx'),
    readSrc('src/components/Step1Upload.tsx'),
    readSrc('src/components/Step2Timeline.tsx'),
    readSrc('src/components/EditorialSummaryBar.tsx'),
    readSrc('src/components/Step3Export.tsx'),
    readSrc('src/App.tsx'),
    readSrc('src/services/editorApi.ts'),
    readSrc('server.ts'),
  ]);

  // 1. Rehber / Wizard NEVER auto-opens by default + versioned key + single Uyarı Kılavuzu
  assert.ok(
    workflowModalSrc.includes('DEFAULT_WORKFLOW_GUIDE_AUTO_OPEN = false'),
    'WorkflowSetupModal must default auto-open to false'
  );
  assert.ok(
    workflowModalSrc.includes("belgesel_workflow_guide_prefs_v2"),
    'WorkflowSetupModal must use new v2 localStorage key to override old true prefs'
  );
  assert.equal(
    workflowModalSrc.includes('autoOpenGlobal: true'),
    false,
    'WorkflowSetupModal must not hardcode autoOpenGlobal: true as default'
  );
  assert.equal(
    workflowModalSrc.includes('parsed.autoOpenGlobal !== false'),
    false,
    'WorkflowSetupModal must not coerce missing pref to true'
  );
  const guideTitleMatches = workflowModalSrc.match(/Kılavuzu/g) || [];
  assert.equal(
    guideTitleMatches.length,
    1,
    `Expected exactly 1 Uyarı Kılavuzu section in WorkflowSetupModal, found ${guideTitleMatches.length}`
  );
  const guideToggleMatches = workflowModalSrc.match(/setWarningGuideOpen\(/g) || [];
  assert.equal(
    guideToggleMatches.length,
    1,
    `Expected exactly 1 Uyarı Kılavuzu toggle in WorkflowSetupModal, found ${guideToggleMatches.length}`
  );

  // 2. No duplicate Rehber button in Step2Timeline / EditorialSummaryBar
  assert.equal(
    editorialBarSrc.includes('🧭 Rehber'),
    false,
    'EditorialSummaryBar must not render duplicate 🧭 Rehber button'
  );
  assert.equal(
    step2Src.includes('🧭 Rehber'),
    false,
    'Step2Timeline must not render duplicate 🧭 Rehber button'
  );

  // 3. Step1Upload: old -c:a copy false box removed + collapsed manual import drawer
  assert.equal(
    step1Src.includes('-c:a copy'),
    false,
    'Step1Upload must not contain outdated -c:a copy claim'
  );
  assert.equal(
    step1Src.includes('hiçbir aşamada değiştirilmez'),
    false,
    'Step1Upload must not contain outdated untouched-audio claim'
  );
  assert.ok(
    step1Src.includes('useState(false)') &&
      step1Src.includes('Gelişmiş / Manuel Dosya İçe Aktar'),
    'Step1Upload must collapse manual .SRT/.TXT/images into a closed-by-default drawer'
  );

  // 4. pendingIntake banner restricted strictly to Step 1 (hidden on Step 2 & Step 3) + persistent dismiss + uncached fetch
  assert.ok(
    appSrc.includes("activeView === 'editor' && activeStep === 1"),
    'App.tsx must restrict top yeni_kategoriler banner strictly to Step 1 (01 Başlat)'
  );
  assert.ok(
    appSrc.includes('belgesel_dismissed_pending_intake_sig_v2'),
    'App.tsx must persist pendingIntake dismiss signature in localStorage'
  );
  assert.ok(
    appSrc.includes('Tasnif ediliyor...'),
    'App.tsx must display live classifying state on the banner'
  );
  assert.ok(
    editorApiSrc.includes("cache: 'no-store'"),
    'fetchPendingMediaIntake must bypass browser cache with cache: no-store'
  );
  assert.ok(
    serverSrc.includes("'Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate'"),
    'GET /api/media/pending-intake must send no-store Cache-Control header'
  );

  // 5. Step3Export Card 3 clarity for Ambience & Micro-SFX
  assert.ok(
    step3Src.includes('Atmosfer Ortam Sesleri') &&
      step3Src.includes('sfx-library/ambience/') &&
      step3Src.includes('Geçiş Micro-SFX'),
    'Step3Export Card 3 must clearly show Atmosfer Ortam Sesleri and Geçiş Micro-SFX rows'
  );

  // 6. Red line check: allowFlashFallback: false preserved in media intake backend route
  assert.ok(
    serverSrc.includes('allowFlashFallback: false'),
    'server.ts must strictly preserve allowFlashFallback: false'
  );
}

async function main(): Promise<void> {
  await testGhostFileFilteringAndIntakeLifecycle();
  console.log('PASS [1/2] yeni_kategoriler ghost-file filtering, deterministic signature & 0-count lifecycle');

  await testStaticMinimalismAndRules();
  console.log('PASS [2/2] v4.3-G static verification (Rehber autoOpen=false, Step1 drawer, Step1-only intake banner, Step3 SFX clarity)');

  console.log('\n✅ ALL v4.3-G TESTS PASSED (0 live LLM calls, tmpdir cleaned)');
}

main().catch((err) => {
  console.error('❌ v4.3-G test failed:', err);
  process.exit(1);
});
