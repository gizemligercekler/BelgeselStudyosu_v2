import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AI_MEDIA_CURATOR_MIN_SCORE,
  autopilotProgressMap,
  buildArchiveCuratorSystemInstruction,
  buildStrictCuratorRejectionRulesPrompt,
  buildVisionStockCuratorSystemInstruction,
  computeProgressEtaSeconds,
  curateLocalArchiveInBatches,
  finishAutopilotProgress,
  formatProjectTopicFromSlug,
  getAutopilotProgressSnapshot,
  resolveRemoteStockWithVisionOrConvert,
  startAutopilotProgress,
  STOCK_QUERY_METAPHOR_TRANSLATION_RULE,
  updateAutopilotProgress,
  type LocalLibraryRecord,
  type StockMediaCandidate,
} from '../server.ts';
import {
  clampMonotonicFraction,
  computeStepPercent,
  computeSubPhaseProgressFraction,
  computeWeightedOverallProgress,
  estimateRemainingSecondsFromEma,
  evaluateAiStudioBotStepOutcome,
  formatBackendProgressCounter,
  formatElapsedClock,
  formatEtaLabel,
  formatPerSceneProgressCounter,
  formatTurkishDuration,
  resolveMonotonicBackendStepProgress,
  updateEmaMs,
} from '../src/utils/autopilotProgress.ts';

async function runTests() {
  // =========================================================================
  // 1. Strict Curator Rules & Prompt Content Checks (Metaphor / Era / Clarity / >= 8)
  // =========================================================================
  assert.equal(AI_MEDIA_CURATOR_MIN_SCORE, 8, 'Sıkı küratör eşiği >= 8/10 olmalı');
  assert.equal(formatProjectTopicFromSlug('gobeklitepe_belgeseli'), 'Gobeklitepe Belgeseli');
  assert.equal(formatProjectTopicFromSlug('antik-roma_imparatorlugu'), 'Antik Roma İmparatorlugu');

  const strictRules = buildStrictCuratorRejectionRulesPrompt();
  assert.match(strictRules, /MECAZ \/ METAFOR TUZAĞI YASAĞI/i);
  assert.match(strictRules, /taş devler/i);
  assert.match(strictRules, /0 PUAN/i);
  assert.match(strictRules, /DÖNEM, MESLEK & KIYAFET TUTARLILIĞI/i);
  assert.match(strictRules, /rahip\/papaz/i);
  assert.match(strictRules, /ANLAŞILIR & AYDINLIK MİMARİ/i);
  assert.match(strictRules, /< 6\/10/i);
  assert.match(strictRules, />= 8\/10/i);

  const archivePrimaryPrompt = buildArchiveCuratorSystemInstruction(AI_MEDIA_CURATOR_MIN_SCORE, 'primary');
  const archiveMultiPrompt = buildArchiveCuratorSystemInstruction(AI_MEDIA_CURATOR_MIN_SCORE, 'multi_clip');
  const visionPrompt = buildVisionStockCuratorSystemInstruction(5, AI_MEDIA_CURATOR_MIN_SCORE);
  assert.ok(archivePrimaryPrompt.includes('MECAZ / METAFOR TUZAĞI YASAĞI'));
  assert.ok(archiveMultiPrompt.includes('multi-clip'));
  assert.ok(archiveMultiPrompt.includes('rahip/papaz'));
  assert.ok(visionPrompt.includes('MECAZ / METAFOR TUZAĞI YASAĞI'));
  assert.ok(visionPrompt.includes('>= 8/10'));

  assert.match(STOCK_QUERY_METAPHOR_TRANSLATION_RULE, /stone giants/i);
  assert.match(STOCK_QUERY_METAPHOR_TRANSLATION_RULE, /T-shaped limestone megalith pillars/i);
  console.log('✓ Test 1 geçti: Sıkı küratör red kuralları (mecaz, meslek/dönem, net mimari, >= 8/10) ve sorgu kuralı doğrulandı');

  // =========================================================================
  // 2. Runtime Curator Enforcement (>= 8 threshold, projectContext injection, batch progress)
  // =========================================================================
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'belgeselci-paket2-test-'));
  try {
    const img1 = path.join(tmpDir, 'gobeklitepe_t_pillar.jpg');
    const img2 = path.join(tmpDir, 'gobeklitepe_excavation.jpg');
    const img3 = path.join(tmpDir, 'stone_golem_fantasy.jpg');
    for (const f of [img1, img2, img3]) fs.writeFileSync(f, 'fake-img');

    const archiveItems: LocalLibraryRecord[] = [
      {
        id: 'ml_gt_pillar',
        filePath: img1,
        filename: 'gobeklitepe_t_pillar.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        cleanName: 'gobeklitepe_t_pillar',
        titleTr: 'Göbeklitepe T-Şekilli Taş Dikilitaşlar',
        category: 'Arkeoloji',
        era: 'MÖ 9600',
        originGuess: 'real',
        tagsEn: ['gobeklitepe', 'megalith', 'limestone', 'pillars'],
        tagsTr: ['gobeklitepe', 'dikilitas', 'tas', 'megalit'],
        descriptionTr: 'Göbeklitepe arkeolojik alanında güneş ışığında T-şekilli kireçtaşı dikilitaşlar.',
        qualityDecision: 'keep',
      },
      {
        id: 'ml_gt_dig',
        filePath: img2,
        filename: 'gobeklitepe_excavation.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        cleanName: 'gobeklitepe_excavation',
        titleTr: 'Arkeoloji Kazı Alanı',
        category: 'Arkeoloji',
        era: 'MÖ 9600',
        originGuess: 'real',
        tagsEn: ['archaeology', 'excavation', 'limestone', 'neolithic'],
        tagsTr: ['arkeoloji', 'kazi', 'neolitik'],
        descriptionTr: 'Neolitik kazı alanında saha çalışması yapan arkeologlar.',
        qualityDecision: 'keep',
      },
      {
        id: 'ml_fantasy_golem',
        filePath: img3,
        filename: 'stone_golem_fantasy.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        cleanName: 'stone_golem_fantasy',
        titleTr: 'Fantastik Taş Dev Golem',
        category: 'Fantastik',
        era: 'Belirsiz',
        originGuess: 'ai',
        tagsEn: ['stone', 'giant', 'golem', 'fantasy'],
        tagsTr: ['tas', 'dev', 'golem'],
        descriptionTr: 'CGI fantastik taş dev karakteri.',
        qualityDecision: 'keep',
      },
    ];

    const capturedPrompts: string[] = [];
    const batchProgressEvents: Array<{ batchIndex: number; totalBatches: number; completedScenes: number; totalScenes: number }> = [];

    const archiveRes = await curateLocalArchiveInBatches({
      scenes: [
        {
          sceneId: 'sc_gt_1',
          orderNumber: 1,
          title: 'Taş Devler Yükseliyor',
          era: 'MÖ 9600',
          matchedExcerpt: 'On iki bin yıl önce yükselen bu taş devler insanlık tarihini değiştirdi.',
          mediaType: 'stock_image',
          mediaKind: 'image',
          queries: ['gobeklitepe limestone megalith pillars'],
        },
        {
          sceneId: 'sc_gt_2_score7',
          orderNumber: 2,
          title: 'Neolitik Arkeologlar',
          era: 'MÖ 9600',
          matchedExcerpt: 'Arkeologlar kazı alanında yeni bulgulara ulaştı.',
          mediaType: 'stock_image',
          mediaKind: 'image',
          queries: ['archaeology excavation neolithic'],
        },
        {
          sceneId: 'sc_gt_3_metaphor_zero',
          orderNumber: 3,
          title: 'Taş Devlerin Sırrı',
          era: 'MÖ 9600',
          matchedExcerpt: 'Karanlıkta yükselen taş devler sessizce nöbet tutuyor.',
          mediaType: 'stock_image',
          mediaKind: 'image',
          queries: ['stone giant megalith'],
        },
      ],
      archiveItems,
      usedArchiveIds: new Set<string>(),
      projectContext: 'Gobeklitepe Belgeseli',
      batchSize: 2,
      onBatchProgress: (info) => {
        batchProgressEvents.push({
          batchIndex: info.batchIndex,
          totalBatches: info.totalBatches,
          completedScenes: info.completedScenes,
          totalScenes: info.totalScenes,
        });
      },
      llmInvoker: async ({ contents, systemInstruction }) => {
        capturedPrompts.push(String(contents));
        assert.ok(systemInstruction.includes('MECAZ / METAFOR TUZAĞI YASAĞI'));
        if (String(contents).includes('sc_gt_1')) {
          return {
            modelUsed: 'mock-curator',
            text: JSON.stringify([
              {
                sceneId: 'sc_gt_1',
                orderNumber: 1,
                selectedId: 'ml_gt_pillar',
                score: 9,
                reason: 'Göbeklitepe T-dikilitaşları anlatımla birebir uyumlu.',
              },
              {
                sceneId: 'sc_gt_2_score7',
                orderNumber: 2,
                selectedId: 'ml_gt_dig',
                score: 7, // Must be REJECTED under new >= 8/10 threshold!
                reason: 'Kısmen uyumlu ama 7/10 sınırında.',
              },
            ]),
          };
        }
        return {
          modelUsed: 'mock-curator',
          text: JSON.stringify([
            {
              sceneId: 'sc_gt_3_metaphor_zero',
              orderNumber: 3,
              selectedId: 'ml_fantasy_golem',
              score: 0,
              reason: 'Fantastik taş golem 0 puanla reddedildi.',
            },
          ]),
        };
      },
    });

    assert.equal(capturedPrompts.length, 2, '3 sahne batchSize=2 ile 2 batch olmalı');
    assert.ok(capturedPrompts[0].includes('Gobeklitepe Belgeseli'), 'Proje bağlamı prompta geçirilmeli');
    assert.equal(archiveRes.decisions.get('sc_gt_1')?.selectedId, 'ml_gt_pillar');
    assert.equal(archiveRes.decisions.get('sc_gt_2_score7')?.selectedId, null, '7/10 puan sıkı >= 8/10 eşiğinde reddedilmeli!');
    assert.equal(archiveRes.decisions.get('sc_gt_3_metaphor_zero')?.selectedId, null, '0/10 mecaz tuzağı reddedilmeli!');
    assert.equal(batchProgressEvents[0]?.batchIndex, 1);
    assert.equal(batchProgressEvents[0]?.totalBatches, 2);
    assert.equal(batchProgressEvents[batchProgressEvents.length - 1]?.completedScenes, 3);

    // Vision curator check: 7/10 rejected (0 downloads + converted to AI), projectContext passed
    const remoteCands: StockMediaCandidate[] = [
      {
        id: 'px_borderline_7',
        source: 'pexels',
        mediaKind: 'video',
        title: 'Dark Ruins Silhouette',
        thumbnailUrl: 'https://images.pexels.com/photos/1/thumb.jpg',
        previewUrl: 'https://images.pexels.com/photos/1/thumb.jpg',
        downloadUrl: 'https://videos.pexels.com/video-files/1/hd.mp4',
        width: 1920,
        height: 1080,
        durationSec: 10,
        author: 'Pexels',
        license: 'Pexels',
      },
    ];
    let visionPromptText = '';
    let visionDownloads = 0;
    const visionRes7 = await resolveRemoteStockWithVisionOrConvert({
      sceneId: 'sc_v_7',
      orderNumber: 4,
      title: 'İbadethane Açılışı',
      era: 'MÖ 9600',
      durationSec: 12,
      matchedExcerpt: 'İnsanlığın ilk ibadethanesi gün yüzüne çıkıyordu.',
      projectContext: 'Gobeklitepe Belgeseli',
      mediaKind: 'video',
      stockQueries: ['ancient stone temple architecture daylight'],
      remoteCandidates: remoteCands,
      thumbnailFetcher: async () => ({
        mimeType: 'image/jpeg',
        data: Buffer.from('thumb-bytes').toString('base64'),
      }),
      llmInvoker: async ({ contents }) => {
        const parts = ((contents as Array<{ parts?: Array<{ text?: string }> }>)[0]?.parts || []);
        visionPromptText = parts.map((p) => p.text || '').join('\n');
        return {
          modelUsed: 'mock-vision',
          text: JSON.stringify({
            selectedId: 'px_borderline_7',
            score: 7, // Below strict 8/10 -> must NOT download!
            reason: 'Siluet fazla karanlık, 7/10.',
          }),
        };
      },
      downloader: async () => {
        visionDownloads += 1;
        return { relativePath: 'media/stock/bad.mp4', previewUrl: '' };
      },
    });
    assert.ok(visionPromptText.includes('Gobeklitepe Belgeseli'), 'Vision prompta proje bağlamı geçirilmeli');
    assert.equal(visionDownloads, 0, 'Vision 7/10 adayı indirmemeli!');
    assert.equal(visionRes7.outcome, 'converted_to_ai');
    console.log('✓ Test 2 geçti: Runtime >= 8/10 eşiği, proje bağlamı aktarımı ve batch progress callback doğrulandı');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // =========================================================================
  // 3. Backend In-Memory autopilotProgressMap Lifecycle & ETA Math
  // =========================================================================
  const testSlug = '__unit_test_progress_slug__';
  try {
    const idle = getAutopilotProgressSnapshot(testSlug);
    assert.equal(idle.active, false);
    assert.equal(idle.completed, 0);
    assert.equal(idle.total, 0);
    assert.equal(idle.etaSeconds, null);

    const token1 = startAutopilotProgress(testSlug, {
      taskId: 'fill_short_video_clips',
      phase: 'AI Arşiv Küratörü',
      total: 17,
      batchIndex: 1,
      totalBatches: 4,
      currentItem: 'Sahne #1–#5',
      stageProgress: 0,
    });
    const afterStart = getAutopilotProgressSnapshot(testSlug);
    assert.equal(afterStart.active, true);
    assert.equal(afterStart.taskId, 'fill_short_video_clips');
    assert.equal(afterStart.total, 17);
    assert.equal(afterStart.etaSeconds, null);

    updateAutopilotProgress(testSlug, token1, {
      completed: 9,
      batchIndex: 2,
      totalBatches: 4,
      currentItem: '#9 Göbeklitepe',
      stageProgress: 0.53,
    });
    const mid = getAutopilotProgressSnapshot(testSlug);
    assert.equal(mid.active, true);
    assert.equal(mid.completed, 9);
    assert.equal(mid.batchIndex, 2);
    assert.equal(mid.totalBatches, 4);

    // Verify ETA formula with deterministic timestamps
    const etaMid = computeProgressEtaSeconds({
      completed: 9,
      total: 17,
      startedAt: 100_000,
      now: 145_000, // 45s elapsed for 9 items -> 5s/item -> 8 remaining -> 40s
    });
    assert.equal(etaMid, 40);
    const etaStage = computeProgressEtaSeconds({
      completed: 5,
      total: 10,
      startedAt: 100_000,
      now: 120_000, // 20s elapsed at 25% -> 60s remaining
      stageProgress: 0.25,
    });
    assert.equal(etaStage, 60);
    assert.equal(
      computeProgressEtaSeconds({ completed: 0, total: 10, startedAt: 100_000, now: 105_000 }),
      null
    );
    assert.equal(
      computeProgressEtaSeconds({ completed: 10, total: 10, startedAt: 100_000, now: 150_000 }),
      0
    );

    // Token isolation: a newer run cannot be overwritten or finished by an older token
    const token2 = startAutopilotProgress(testSlug, {
      taskId: 'fetch_missing_stock',
      phase: 'Stok & Vision',
      total: 5,
    });
    finishAutopilotProgress(testSlug, token1);
    assert.equal(getAutopilotProgressSnapshot(testSlug).active, true, 'Eski token yeni koşuyu kapatmamalı');

    finishAutopilotProgress(testSlug, token2);
    const doneSnap = getAutopilotProgressSnapshot(testSlug);
    assert.equal(doneSnap.active, false);
    assert.equal(doneSnap.etaSeconds, 0);
    console.log('✓ Test 3 geçti: Backend autopilotProgressMap yaşam döngüsü, token izolasyonu ve ETA hesabı doğrulandı');
  } finally {
    autopilotProgressMap.delete(testSlug);
  }

  // =========================================================================
  // 4. Frontend Autopilot Progress, Counter Formatting & EMA ETA Helpers
  // =========================================================================
  assert.equal(formatElapsedClock(0), '00:00');
  assert.equal(formatElapsedClock(222_000), '03:42');
  assert.equal(formatElapsedClock(3_822_000), '1:03:42');

  assert.equal(formatTurkishDuration(45_000), '45 sn');
  assert.equal(formatTurkishDuration(135_000), '2 dk 15 sn');
  assert.equal(formatTurkishDuration(738_000), '12 dk 18 sn');
  assert.equal(formatTurkishDuration(3_900_000), '1 sa 05 dk');

  assert.equal(formatEtaLabel(null), 'Hesaplanıyor...');
  assert.equal(formatEtaLabel(undefined), 'Hesaplanıyor...');
  assert.equal(formatEtaLabel(0), 'Tamamlanıyor...');
  assert.equal(formatEtaLabel(135), '~2 dk 15 sn kaldı');
  assert.equal(formatEtaLabel(38), '~38 sn kaldı');

  // EMA tracking
  assert.equal(estimateRemainingSecondsFromEma(null, 5), null);
  const ema1 = updateEmaMs(null, 20_000);
  assert.equal(ema1, 20_000);
  assert.equal(estimateRemainingSecondsFromEma(ema1, 4), 80);
  const ema2 = updateEmaMs(ema1, 10_000, 0.35);
  assert.equal(Math.round(ema2), 16_500);
  assert.equal(estimateRemainingSecondsFromEma(ema2, 3), 50);
  assert.equal(estimateRemainingSecondsFromEma(ema2, 0), 0);

  // Counters
  assert.equal(
    formatBackendProgressCounter({ batchIndex: 2, totalBatches: 4, completed: 9, total: 17 }),
    'Batch 2/4 · 9/17 sahne işlendi · %53'
  );
  assert.equal(formatPerSceneProgressCounter(3, 5, 'animasyon'), '3 / 5 animasyon · %60');
  assert.equal(formatPerSceneProgressCounter(2, 6, 'görsel'), '2 / 6 görsel · %33');
  assert.equal(computeStepPercent(9, 17), 53);

  // Weighted overall progress
  const overallStart = computeWeightedOverallProgress([
    { taskId: 'fetch_missing_stock', count: 10, status: 'pending' },
    { taskId: 'render_missing_animations', count: 5, status: 'pending' },
  ]);
  assert.equal(overallStart.percent, 0);

  const overallMid = computeWeightedOverallProgress([
    { taskId: 'fetch_missing_stock', count: 10, status: 'done' },
    { taskId: 'render_missing_animations', count: 5, status: 'running', progressFraction: 0.5 },
  ]);
  assert.ok(overallMid.percent > 60 && overallMid.percent < 90, `Ara genel yüzde beklenmedik: ${overallMid.percent}`);
  assert.equal(overallMid.completedSteps, 1);
  assert.equal(overallMid.totalSteps, 2);

  const overallDone = computeWeightedOverallProgress([
    { taskId: 'fetch_missing_stock', count: 10, status: 'done' },
    { taskId: 'render_missing_animations', count: 5, status: 'done' },
  ]);
  assert.equal(overallDone.percent, 100);
  assert.equal(overallDone.completedSteps, 2);
  console.log('✓ Test 4 geçti: Frontend genel ilerleme çubuğu, sayaç etiketleri ve EMA ETA hesapları doğrulandı');

  // =========================================================================
  // 5. Honest AIStudioBot Step 2 Outcome Reporting (v3.9-C)
  // =========================================================================
  const partialOutcome = evaluateAiStudioBotStepOutcome({
    finalStatus: 'done',
    initialMissingCount: 57,
    remainingMissingCount: 7,
    producedCount: 50,
    jobReadyCount: 50,
    jobTotalCount: 57,
    jobMissingCount: 7,
  });
  assert.equal(partialOutcome.stepStatus, 'partial', 'Eksik görsel > 0 iken kesinlikle green done olmamalı');
  assert.equal(partialOutcome.isPartialOrError, true);
  assert.equal(partialOutcome.produced, 50);
  assert.equal(partialOutcome.total, 57);
  assert.equal(partialOutcome.missing, 7);
  assert.equal(
    partialOutcome.detail,
    '50/57 üretildi · 7 görsel eksik (tekrar dene veya Gemini Web kontrol et)'
  );

  const completeWithFallback = evaluateAiStudioBotStepOutcome({
    finalStatus: 'done',
    initialMissingCount: 57,
    remainingMissingCount: 0,
    producedCount: 57,
    fallbackUsed: true,
    jobReadyCount: 57,
    jobTotalCount: 57,
    jobMissingCount: 0,
  });
  assert.equal(completeWithFallback.stepStatus, 'done');
  assert.equal(completeWithFallback.isPartialOrError, false);
  assert.match(completeWithFallback.detail, /57\/57 görsel/);
  assert.match(completeWithFallback.detail, /Gemini Web yedeği kullanıldı/);

  const stoppedOutcome = evaluateAiStudioBotStepOutcome({
    finalStatus: 'stopped',
    initialMissingCount: 10,
    remainingMissingCount: 4,
    producedCount: 6,
  });
  assert.equal(stoppedOutcome.stepStatus, 'partial');
  assert.match(stoppedOutcome.detail, /6\/10 üretildi · 4 görsel eksik/);
  console.log('✓ Test 5 geçti: Dürüst AIStudioBot Otopilot Görev 2 durum raporlaması doğrulandı');

  // =========================================================================
  // 6. Monotonic 2-Phase Autopilot Progress (v4.0-C: 1/2 -> 0..50%, 2/2 -> 50..100%)
  // =========================================================================
  {
    // Sub-phase 1/2: 0..100% maps strictly to 0.00..0.50
    assert.equal(computeSubPhaseProgressFraction(1, 2, 0, 20), 0);
    assert.equal(computeSubPhaseProgressFraction(1, 2, 10, 20), 0.25);
    assert.equal(computeSubPhaseProgressFraction(1, 2, 20, 20), 0.5);

    // Sub-phase 2/2: 0..100% maps strictly to 0.50..1.00
    assert.equal(computeSubPhaseProgressFraction(2, 2, 0, 20), 0.5);
    assert.equal(computeSubPhaseProgressFraction(2, 2, 10, 20), 0.75);
    assert.equal(computeSubPhaseProgressFraction(2, 2, 20, 20), 1);

    // Simulate full Task 1 lifecycle (1/2 Yerel Arşiv Küratörü -> 2/2 Stok & Vision Seçimi)
    // and assert ZERO backwards jumps in step percent, counter label percent, OR overall percent!
    const snapshots = [
      { phase: '1/2 Yerel Arşiv Küratörü', completed: 0, total: 20, stageProgress: 0.0 },
      { phase: '1/2 Yerel Arşiv Küratörü', completed: 5, total: 20, stageProgress: 0.125 },
      { phase: '1/2 Yerel Arşiv Küratörü', completed: 10, total: 20, stageProgress: 0.25 },
      { phase: '1/2 Yerel Arşiv Küratörü', completed: 19, total: 20, stageProgress: 0.475 },
      { phase: '1/2 Yerel Arşiv Küratörü', completed: 20, total: 20, stageProgress: 0.5 },
      // Critical transition: 2/2 starts with completed=0/20! Must stay at 50%, NEVER drop to 0% or 4%!
      { phase: '2/2 Stok & Vision Seçimi', completed: 0, total: 20, stageProgress: 0.5 },
      { phase: '2/2 Stok & Vision Seçimi', completed: 1, total: 20, stageProgress: 0.525 },
      { phase: '2/2 Stok & Vision Seçimi', completed: 10, total: 20, stageProgress: 0.75 },
      { phase: '2/2 Stok & Vision Seçimi', completed: 20, total: 20, stageProgress: 1.0 },
    ];

    let prevStepFrac = 0;
    let prevStepPct = 0;
    let prevOverallPct = 0;

    for (const snap of snapshots) {
      const resolved = resolveMonotonicBackendStepProgress({
        phase: snap.phase,
        completed: snap.completed,
        total: snap.total,
        stageProgress: snap.stageProgress,
        prevFraction: prevStepFrac,
      });
      assert.ok(
        resolved.progressFraction >= prevStepFrac,
        `Step fraction regressed: ${resolved.progressFraction} < ${prevStepFrac}`
      );
      assert.ok(
        resolved.percent >= prevStepPct,
        `Step percent regressed: ${resolved.percent}% < ${prevStepPct}%`
      );
      if (snap.phase.startsWith('1/2')) {
        assert.ok(resolved.percent <= 50, `1/2 sub-phase must stay in 0..50%, got ${resolved.percent}%`);
      } else {
        assert.ok(resolved.percent >= 50, `2/2 sub-phase must stay in 50..100%, got ${resolved.percent}%`);
      }

      const counterLabel = formatBackendProgressCounter({
        completed: snap.completed,
        total: snap.total,
        stageProgress: resolved.progressFraction,
      });
      assert.ok(
        counterLabel.endsWith(`%${resolved.percent}`),
        `Counter label must match monotonic step percent: ${counterLabel}`
      );

      const overall = computeWeightedOverallProgress(
        [
          {
            taskId: 'fetch_missing_stock',
            count: 20,
            status: 'running',
            progressFraction: resolved.progressFraction,
          },
          { taskId: 'generate_missing_ai_images', count: 10, status: 'pending' },
          { taskId: 'render_missing_animations', count: 5, status: 'pending' },
        ],
        prevOverallPct
      );
      assert.ok(
        overall.percent >= prevOverallPct,
        `Overall percent regressed: ${overall.percent}% < ${prevOverallPct}%`
      );

      prevStepFrac = resolved.progressFraction;
      prevStepPct = resolved.percent;
      prevOverallPct = overall.percent;
    }

    assert.equal(prevStepPct, 100);
    assert.equal(clampMonotonicFraction(0.1, 0.5), 0.5);
    console.log('✓ Test 6 geçti: Monoton 2-aşama Otopilot ilerleme barı (1/2: %0→%50, 2/2: %50→%100, sıfır geri sıçrama) doğrulandı');
  }

  console.log('\nTÜM PAKET 2 + v3.9-C + v4.0-C TESTLERİ BAŞARIYLA GEÇTİ (6/6).');
}

runTests().catch((err) => {
  console.error('TEST HATASI:', err);
  process.exit(1);
});
