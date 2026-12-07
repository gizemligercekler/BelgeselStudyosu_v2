import assert from 'node:assert/strict';
import {
  buildLivingPhotoBudgetFallbackResult,
  CLIP_BUDGET_FULL_COVERAGE_RATIO,
  CLIP_BUDGET_MIN_COVERAGE_RATIO,
  computeFlexibleMediaCountBounds,
  filterActiveLocalLibraryRecords,
  rebalanceSceneMediaTypes,
  resolveRemoteStockWithVisionOrConvert,
  selectClipsForDurationBudget,
  type RebalanceableScene,
  type SceneMediaTypeServer,
  type StockMediaCandidate,
} from '../server.ts';

function computePctMap(scenes: RebalanceableScene[]): Record<SceneMediaTypeServer, number> {
  const counts: Record<SceneMediaTypeServer, number> = {
    motion_graphic: 0,
    ai_video: 0,
    stock_video: 0,
    ai_image: 0,
    stock_image: 0,
  };
  for (const sc of scenes) {
    const mt = (sc.mediaType || 'ai_image') as SceneMediaTypeServer;
    counts[mt] += 1;
  }
  const n = Math.max(1, scenes.length);
  return {
    motion_graphic: Number(((counts.motion_graphic / n) * 100).toFixed(2)),
    ai_video: Number(((counts.ai_video / n) * 100).toFixed(2)),
    stock_video: Number(((counts.stock_video / n) * 100).toFixed(2)),
    ai_image: Number(((counts.ai_image / n) * 100).toFixed(2)),
    stock_image: Number(((counts.stock_image / n) * 100).toFixed(2)),
  };
}

async function runTests() {
  // =========================================================================
  // 1A. Mixed-duration scenes (7s, 9s, 10s, 14s, 19s, 21s) with ai_video = 0
  // =========================================================================
  const durations6 = [7, 9, 10, 14, 19, 21];
  const badInitialTypes6: SceneMediaTypeServer[] = [
    'motion_graphic', // 7s (short wrongly given motion_graphic)
    'ai_video', // 9s (leaked ai_video even though ratio=0!)
    'motion_graphic', // 10s (short wrongly given motion_graphic)
    'stock_video', // 14s
    'stock_video', // 19s (long wrongly given stock_video!)
    'ai_image', // 21s (long > 18.5s wrongly given static!)
  ];

  let cursor = 0;
  const scenes6: RebalanceableScene[] = durations6.map((dur, idx) => {
    const startSec = cursor;
    cursor += dur;
    return {
      title: `Sahne ${idx + 1} (${dur}s)`,
      era: 'M.Ö. 9600, Anadolu',
      startSec,
      endSec: cursor,
      durationSec: dur,
      mediaType: badInitialTypes6[idx],
      imagePrompt: 'Ancient limestone sanctuary pillars in Anatolia at dawn, full-frame edge-to-edge photograph',
      transcriptSnippet: `Göbeklitepe sahne ${idx + 1} anlatımı.`,
    };
  });

  const ratios6 = {
    motion_graphic: 35,
    ai_video: 0,
    stock_video: 35,
    ai_image: 15,
    stock_image: 15,
  };

  const rebalanced6 = rebalanceSceneMediaTypes(scenes6, {
    sceneRatios: ratios6,
    enforceHookDynamicWindow: false,
    hookDynamicWindowSec: 0,
    maxStaticImageSec: 18,
    maxConsecutiveStatic: 1,
  });

  // Zero ai_video leak
  assert.equal(
    rebalanced6.filter((s) => s.mediaType === 'ai_video').length,
    0,
    'ai_video = 0 iken hicbir sahneye ai_video atanmamali'
  );

  // Long scenes (19s, 21s) MUST be motion_graphic and NEVER static
  for (const s of rebalanced6.filter((x) => x.durationSec > 16.5)) {
    assert.equal(
      s.mediaType,
      'motion_graphic',
      `Uzun sahne (${s.durationSec}s) motion_graphic olmali, gelen: ${s.mediaType}`
    );
  }

  // Short stock_video placement: every stock_video in this mixed set must be <= 11.5s
  const stockVideos6 = rebalanced6.filter((s) => s.mediaType === 'stock_video');
  assert.ok(stockVideos6.length >= 2, 'En az 2 kisa sahne stock_video olmali');
  for (const sv of stockVideos6) {
    assert.ok(
      sv.durationSec <= 11.5,
      `stock_video kisa sahnelere (<= 11.5s) atanmali, gelen: ${sv.durationSec}s`
    );
  }

  // Zero static > 18.5s and no consecutive statics (> maxConsecutiveStatic)
  for (let i = 0; i < rebalanced6.length; i++) {
    const isStatic = rebalanced6[i].mediaType === 'ai_image' || rebalanced6[i].mediaType === 'stock_image';
    if (isStatic) {
      assert.ok(rebalanced6[i].durationSec <= 18.5, '18.5s ustu statik gorsel yasak');
      if (i > 0) {
        const prevStatic =
          rebalanced6[i - 1].mediaType === 'ai_image' || rebalanced6[i - 1].mediaType === 'stock_image';
        assert.equal(prevStatic, false, 'Ardisik statik kurali korunmali');
      }
    }
  }

  // Target ratios within ±8%
  const pcts6 = computePctMap(rebalanced6);
  for (const mt of ['motion_graphic', 'ai_video', 'stock_video', 'ai_image', 'stock_image'] as const) {
    const diff = Math.abs(pcts6[mt] - ratios6[mt]);
    assert.ok(
      diff <= 8.01,
      `${mt} orani %${pcts6[mt]} hedef %${ratios6[mt]} ±%8 disinda (fark: ${diff.toFixed(2)}%)`
    );
  }
  console.log('✓ Test 1A geçti: 6 sahnelik (7s,9s,10s,14s,19s,21s) sette süre-uyumlu dağılım + ±%8 marj + sıfır ai_video', pcts6);

  // =========================================================================
  // 1B. 20-scene ±8% flexible margin stress test (6 short, 8 medium, 6 long)
  //     Target ratios: motion_graphic 25% (5), stock_video 35% (7), ai_image 20% (4), stock_image 20% (4)
  //     Flex ±8% allows motion_graphic=6 (30%) and stock_video=6 (30%) so ZERO 20s scenes get stock_video!
  // =========================================================================
  const durations20 = [
    7, 14, 20, 9, 15, 21, 10, 13, 19, 8,
    14, 22, 11, 16, 18, 9.5, 12.5, 19.5, 15, 13.5,
  ];
  let cur20 = 0;
  const scenes20: RebalanceableScene[] = durations20.map((dur, idx) => {
    const startSec = cur20;
    cur20 += dur;
    return {
      title: `Belgesel Sahne #${idx + 1}`,
      era: 'M.Ö. 9000',
      startSec,
      endSec: cur20,
      durationSec: dur,
      // Deliberately inverted initial types: long -> stock_video, short -> motion_graphic
      mediaType: dur > 16.5 ? 'stock_video' : dur <= 11.5 ? 'motion_graphic' : 'ai_image',
      imagePrompt: 'Ancient Anatolian hills at golden hour, full-frame edge-to-edge photograph',
    };
  });

  const ratios20 = {
    motion_graphic: 25,
    ai_video: 0,
    stock_video: 35,
    ai_image: 20,
    stock_image: 20,
  };
  const bounds20 = computeFlexibleMediaCountBounds(20, ratios20, true, 8);
  assert.equal(bounds20.minCounts.ai_video, 0);
  assert.equal(bounds20.maxCounts.ai_video, 0);
  assert.ok(bounds20.maxCounts.motion_graphic >= 6);
  assert.ok(bounds20.minCounts.stock_video <= 6);

  const rebalanced20 = rebalanceSceneMediaTypes(scenes20, {
    sceneRatios: ratios20,
    enforceHookDynamicWindow: false,
    hookDynamicWindowSec: 0,
    maxStaticImageSec: 18,
    maxConsecutiveStatic: 1,
  });

  assert.equal(rebalanced20.filter((s) => s.mediaType === 'ai_video').length, 0);
  // All 6 long scenes (> 16.5s) should be motion_graphic thanks to ±8% flex margin!
  for (const ls of rebalanced20.filter((s) => s.durationSec > 16.5)) {
    assert.equal(
      ls.mediaType,
      'motion_graphic',
      `20 sahnelik testte >16.5s sahne (${ls.durationSec}s) motion_graphic olmali, gelen: ${ls.mediaType}`
    );
  }
  // Zero short scenes (<= 11.5s) should be forced into motion_graphic
  for (const ss of rebalanced20.filter((s) => s.durationSec <= 11.5)) {
    assert.notEqual(
      ss.mediaType,
      'motion_graphic',
      `Kisa sahne (${ss.durationSec}s) gereksiz motion_graphic olmamali`
    );
  }
  const pcts20 = computePctMap(rebalanced20);
  for (const mt of ['motion_graphic', 'ai_video', 'stock_video', 'ai_image', 'stock_image'] as const) {
    const diff = Math.abs(pcts20[mt] - ratios20[mt]);
    assert.ok(
      diff <= 8.01,
      `20 sahne testinde ${mt} orani %${pcts20[mt]} hedef %${ratios20[mt]} ±%8 disinda`
    );
  }
  console.log('✓ Test 1B geçti: 20 sahnelik ±%8 esnek marj testi (tüm >16.5s sahneler motion_graphic, tüm oranlar ±%8 içinde)', pcts20);

  // =========================================================================
  // 1C. ai_video > 0 duration guard: ai_video ONLY on <= 11.5s scenes
  // =========================================================================
  const rebalancedAiVid = rebalanceSceneMediaTypes(scenes6, {
    sceneRatios: { motion_graphic: 30, ai_video: 20, stock_video: 20, ai_image: 15, stock_image: 15 },
    enforceHookDynamicWindow: false,
    hookDynamicWindowSec: 0,
    maxStaticImageSec: 18,
    maxConsecutiveStatic: 1,
  });
  for (const av of rebalancedAiVid.filter((s) => s.mediaType === 'ai_video')) {
    assert.ok(av.durationSec <= 11.5, `ai_video yalnizca <=11.5s sahnelere atanabilir (${av.durationSec}s)`);
  }
  for (const ls of rebalancedAiVid.filter((s) => s.durationSec > 16.5)) {
    assert.equal(ls.mediaType, 'motion_graphic');
  }
  console.log('✓ Test 1C geçti: ai_video > 0 iken yalnızca <= 11.5s sahnelere atandı');

  // =========================================================================
  // 2A. local_library.json `duration` and `durationSec` parsing
  // =========================================================================
  const parsedLib = filterActiveLocalLibraryRecords(
    [
      { id: 'v1', path: '/tmp/a.mp4', mediaKind: 'video', duration: 16.4, qualityDecision: 'keep' },
      { id: 'v2', path: '/tmp/b.mp4', mediaKind: 'video', durationSec: 8.0, qualityDecision: 'keep' },
      { id: 'v3', path: '/tmp/c.mp4', mediaKind: 'video', duration_sec: 11.2, qualityDecision: 'keep' },
    ],
    { checkFileExists: false }
  );
  assert.equal(parsedLib.length, 3);
  assert.equal(parsedLib[0].durationSec, 16.4);
  assert.equal(parsedLib[1].durationSec, 8.0);
  assert.equal(parsedLib[2].durationSec, 11.2);
  console.log('✓ Test 2A geçti: local_library.json duration / durationSec / duration_sec alanları okundu');

  // =========================================================================
  // 2B. Clip Duration Budget: Single-Clip Full Coverage Priority (>= D * 0.78)
  // =========================================================================
  const singlePick = selectClipsForDurationBudget({
    sceneDurationSec: 20,
    candidates: [
      { id: 'short_a', durationSec: 8, score: 9 },
      { id: 'long_b', durationSec: 17, score: 8 },
      { id: 'short_c', durationSec: 7, score: 8 },
    ],
  });
  assert.equal(singlePick.singleClipFullCoverage, true);
  assert.equal(singlePick.selected.length, 1);
  assert.equal(singlePick.selected[0].id, 'long_b');
  assert.equal(singlePick.shouldConvertToLivingPhoto, false);
  assert.ok(singlePick.totalDurationSec >= 20 * CLIP_BUDGET_FULL_COVERAGE_RATIO);

  // Also test Vision resolver promoting a >= D*0.78 approved runner-up to primary!
  const mockRemoteCands: StockMediaCandidate[] = [
    {
      id: 'px_short_8s',
      source: 'pexels',
      mediaKind: 'video',
      title: 'Anatolian wind short',
      thumbnailUrl: 'https://images.pexels.com/short.jpg',
      previewUrl: 'https://images.pexels.com/short.jpg',
      downloadUrl: 'https://videos.pexels.com/short.mp4',
      width: 1920,
      height: 1080,
      durationSec: 8,
      author: 'A',
      license: 'Pexels',
    },
    {
      id: 'px_long_17s',
      source: 'pexels',
      mediaKind: 'video',
      title: 'Anatolian wind long',
      thumbnailUrl: 'https://images.pexels.com/long.jpg',
      previewUrl: 'https://images.pexels.com/long.jpg',
      downloadUrl: 'https://videos.pexels.com/long.mp4',
      width: 1920,
      height: 1080,
      durationSec: 17,
      author: 'B',
      license: 'Pexels',
    },
  ];
  let downloadedId = '';
  const visionPromoted = await resolveRemoteStockWithVisionOrConvert({
    sceneId: 'sc_20s',
    orderNumber: 1,
    title: 'Anadolu Bozkırı',
    era: 'M.Ö. 9600',
    durationSec: 20,
    matchedExcerpt: 'Rüzgar bozkırın üzerinden esiyordu.',
    mediaKind: 'video',
    stockQueries: ['anatolian steppe wind'],
    remoteCandidates: mockRemoteCands,
    thumbnailFetcher: async () => ({ mimeType: 'image/jpeg', data: Buffer.from('fake-thumb').toString('base64') }),
    llmInvoker: async () => ({
      text: JSON.stringify({
        selectedId: 'px_short_8s',
        score: 9,
        runnerUpId: 'px_long_17s',
        runnerUpScore: 8,
        reason: 'Her iki klip de uygun',
      }),
      modelUsed: 'mock-vision',
    }),
    downloader: async (cand) => {
      downloadedId = cand.id;
      return { relativePath: `media/videos/${cand.id}.mp4`, previewUrl: `/preview/${cand.id}.mp4` };
    },
  });
  assert.equal(visionPromoted.outcome, 'downloaded');
  assert.equal(downloadedId, 'px_long_17s', 'Onayli >= D*0.78 uzun klip tek klipte tam kapsama icin one gecmeli');
  console.log('✓ Test 2B geçti: Tek klipte tam kapsama (>= D * 0.78) önceliği doğrulandı');

  // =========================================================================
  // 2C. Multi-Clip Budget Loop: 20s scene receives 2 or 3 unique clips reaching >= 15.6s
  // =========================================================================
  const multi2 = selectClipsForDurationBudget({
    sceneDurationSec: 20,
    candidates: [
      { id: 'clip_1', durationSec: 8, score: 9 },
      { id: 'clip_2', durationSec: 9, score: 8 },
      { id: 'clip_3', durationSec: 7, score: 8 },
    ],
  });
  assert.equal(multi2.singleClipFullCoverage, false);
  assert.equal(multi2.selected.length, 2);
  assert.deepEqual(
    multi2.selected.map((c) => c.id),
    ['clip_1', 'clip_2']
  );
  assert.equal(multi2.totalDurationSec, 17);
  assert.equal(multi2.shouldConvertToLivingPhoto, false);

  const multi3 = selectClipsForDurationBudget({
    sceneDurationSec: 20,
    candidates: [
      { id: 'c1', durationSec: 6, score: 8 },
      { id: 'c2', durationSec: 6, score: 8 },
      { id: 'c3', durationSec: 5, score: 8 },
      { id: 'c4', durationSec: 5, score: 7 },
    ],
  });
  assert.equal(multi3.selected.length, 3);
  assert.equal(multi3.totalDurationSec, 17);
  assert.equal(multi3.shouldConvertToLivingPhoto, false);
  console.log('✓ Test 2C geçti: 20s sahneye çoklu klip bütçe döngüsü (2 ve 3 klip, >= 15.6s) doğrulandı');

  // =========================================================================
  // 2D. Under-Coverage Auto-Conversion (> 15s & < 60% -> living_photo)
  // =========================================================================
  const underCovered20 = selectClipsForDurationBudget({
    sceneDurationSec: 20,
    candidates: [{ id: 'only_8s', durationSec: 8, score: 8 }],
  });
  assert.equal(underCovered20.totalDurationSec, 8);
  assert.ok(underCovered20.coverageRatio < CLIP_BUDGET_MIN_COVERAGE_RATIO);
  assert.equal(underCovered20.shouldConvertToLivingPhoto, true);

  // With KEEP archive photo backdrop
  const livingWithArchive = buildLivingPhotoBudgetFallbackResult({
    sceneId: 'sc_20_arch',
    orderNumber: 5,
    title: 'Göbeklitepe Dikilitaşları',
    era: 'M.Ö. 9600',
    durationSec: 20,
    matchedExcerpt: 'T biçimli kireçtaşı dikilitaşlar yükseltildi.',
    totalClipDurationSec: 8,
    archiveImagePath: 'media/images/05_living_archive.jpg',
  });
  assert.equal(livingWithArchive.mediaType, 'motion_graphic');
  assert.equal(livingWithArchive.convertedMotionSpec?.template, 'living_photo');
  assert.equal(livingWithArchive.motionBackdropImagePath, 'media/images/05_living_archive.jpg');
  assert.equal(livingWithArchive.motionNeedsAiBackdrop, false);
  assert.equal(livingWithArchive.selectionSource, 'converted_living_photo_budget');

  // Without archive photo -> needsAiBackdrop: true
  const livingNeedsAi = buildLivingPhotoBudgetFallbackResult({
    sceneId: 'sc_20_ai',
    orderNumber: 6,
    title: 'Neolitik Ritüel',
    era: 'M.Ö. 9600',
    durationSec: 20,
    matchedExcerpt: 'Gece meşale ışığında tören yapılıyordu.',
    totalClipDurationSec: 8,
  });
  assert.equal(livingNeedsAi.mediaType, 'motion_graphic');
  assert.equal(livingNeedsAi.convertedMotionSpec?.template, 'living_photo');
  assert.equal(livingNeedsAi.motionNeedsAiBackdrop, true);
  assert.equal(livingNeedsAi.convertedMotionSpec?.data.needsAiBackdrop, true);

  // Short scene <= 15s (e.g. 12s with 6s clip = 50%) must NOT convert to living_photo
  const shortSceneUnder60 = selectClipsForDurationBudget({
    sceneDurationSec: 12,
    candidates: [{ id: 'clip_6s', durationSec: 6, score: 8 }],
  });
  assert.equal(shortSceneUnder60.shouldConvertToLivingPhoto, false);
  console.log('✓ Test 2D geçti: 20s sahne tek 8s kliple <%60 kalınca otomatik living_photo dönüşümü doğrulandı');

  console.log('\n✅ TÜM SÜRE-UYUMLU TİP ATAMA & KLİP SÜRE BÜTÇESİ TESTLERİ BAŞARIYLA GEÇTİ!');
}

runTests().catch((err) => {
  console.error('❌ Test başarısız:', err);
  process.exit(1);
});
