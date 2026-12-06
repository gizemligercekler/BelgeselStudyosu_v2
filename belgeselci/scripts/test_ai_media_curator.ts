import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildAutoConvertedAiSceneResult,
  curateLocalArchiveInBatches,
  filterActiveLocalLibraryRecords,
  readActiveLocalLibrary,
  resetProjectPlanAndMediaOnDisk,
  resolveRemoteStockWithVisionOrConvert,
  searchLocalLibraryCandidates,
  type LocalLibraryRecord,
  type StockMediaCandidate,
} from '../server.ts';

async function runTests() {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'belgeselci-curator-test-'));
  try {
    // =========================================================================
    // 1. Archive KEEP-only filtering (reject, review, _quarantine_duplicates/)
    // =========================================================================
    const keepFile = path.join(tmpBase, 'roma_tapinak.jpg');
    const legacyFile = path.join(tmpBase, 'eski_kayit_anadolu.jpg');
    const rejectFile = path.join(tmpBase, 'modern_araba.jpg');
    const reviewFile = path.join(tmpBase, 'supheli_kalite.jpg');
    const quarantineDir = path.join(tmpBase, '_quarantine_duplicates');
    fs.mkdirSync(quarantineDir, { recursive: true });
    const quarantineFile = path.join(quarantineDir, 'kopya_roma.jpg');

    for (const f of [keepFile, legacyFile, rejectFile, reviewFile, quarantineFile]) {
      fs.writeFileSync(f, 'fake-image-bytes');
    }

    const mockLibraryPath = path.join(tmpBase, 'mock_local_library.json');
    const rawItems = [
      {
        id: 'ml_keep_1',
        path: keepFile,
        filename: 'roma_tapinak.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        titleTr: 'Antik Roma Tapınağı',
        category: 'Antik_Roma',
        era: 'MS 100',
        tagsTr: ['roma', 'tapinak', 'sutun', 'mermer'],
        tagsEn: ['roman', 'temple', 'columns', 'marble'],
        descriptionTr: 'Antik Roma dönemine ait mermer sütunlu tapınak kalıntıları.',
        qualityDecision: 'keep',
      },
      {
        id: 'ml_keep_verdict_2',
        path: keepFile,
        filename: 'roma_tapinak.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        titleTr: 'Roma Forumu',
        category: 'Antik_Roma',
        era: 'MS 120',
        tagsTr: ['roma', 'forum'],
        tagsEn: ['roman', 'forum'],
        qualityVerdict: 'KEEP',
      },
      {
        id: 'ml_legacy_empty',
        path: legacyFile,
        filename: 'eski_kayit_anadolu.jpg',
        mediaKind: 'image',
        width: 1600,
        height: 900,
        orientation: 'landscape',
        titleTr: 'Anadolu Bozkırı',
        category: 'Doga',
        era: 'MÖ 2000',
        tagsTr: ['anadolu', 'bozkir', 'yayla'],
        tagsEn: ['anatolia', 'steppe', 'plateau'],
      },
      {
        id: 'ml_reject_decision',
        path: rejectFile,
        filename: 'modern_araba.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        titleTr: 'Roma Sokak Modern Araba',
        tagsTr: ['roma', 'tapinak'],
        tagsEn: ['roman', 'temple'],
        qualityDecision: 'reject',
      },
      {
        id: 'ml_review_decision',
        path: reviewFile,
        filename: 'supheli_kalite.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        titleTr: 'Roma Tapınağı İnceleme',
        tagsTr: ['roma', 'tapinak'],
        tagsEn: ['roman', 'temple'],
        qualityDecision: 'review',
      },
      {
        id: 'ml_reject_verdict',
        path: rejectFile,
        filename: 'modern_araba.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        titleTr: 'Bozuk Roma',
        qualityVerdict: 'reject',
      },
      {
        id: 'ml_review_verdict',
        path: reviewFile,
        filename: 'supheli_kalite.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        titleTr: 'Şüpheli Roma',
        qualityVerdict: 'review',
      },
      {
        id: 'ml_quarantined_dup',
        path: quarantineFile,
        filename: 'kopya_roma.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        titleTr: 'Karantina Kopya Roma',
        tagsTr: ['roma', 'tapinak'],
        tagsEn: ['roman', 'temple'],
        qualityDecision: 'keep',
      },
      {
        id: 'ml_excluded_flag',
        path: keepFile,
        filename: 'roma_tapinak.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        excluded: true,
        qualityDecision: 'keep',
      },
    ];
    fs.writeFileSync(mockLibraryPath, JSON.stringify({ items: rawItems }), 'utf-8');

    const loaded = readActiveLocalLibrary(mockLibraryPath);
    assert.equal(loaded.exists, true);
    const loadedIds = loaded.items.map((it) => it.id).sort();
    assert.deepEqual(loadedIds, ['ml_keep_1', 'ml_keep_verdict_2', 'ml_legacy_empty']);

    // Also verify searchLocalLibraryCandidates refuses reject/review/quarantine even if passed via itemsOverride
    const rawForced: LocalLibraryRecord[] = [
      ...loaded.items,
      {
        id: 'ml_sneaky_reject',
        filePath: rejectFile,
        filename: 'modern_araba.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        cleanName: 'roma_tapinak',
        titleTr: 'Roma Tapınağı',
        category: 'Antik_Roma',
        era: 'MS 100',
        originGuess: 'real',
        tagsEn: ['roman', 'temple', 'marble'],
        tagsTr: ['roma', 'tapinak', 'mermer'],
        descriptionTr: 'Roma tapınağı',
        qualityDecision: 'reject',
      },
      {
        id: 'ml_sneaky_quarantine',
        filePath: quarantineFile,
        filename: 'kopya_roma.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        cleanName: 'roma_tapinak',
        titleTr: 'Roma Tapınağı',
        category: 'Antik_Roma',
        era: 'MS 100',
        originGuess: 'real',
        tagsEn: ['roman', 'temple', 'marble'],
        tagsTr: ['roma', 'tapinak', 'mermer'],
        descriptionTr: 'Roma tapınağı',
        qualityDecision: 'keep',
      },
    ];
    const searchRes = searchLocalLibraryCandidates({
      mediaKind: 'image',
      query: 'roman temple marble',
      limit: 10,
      strictAutoMatch: true,
      itemsOverride: rawForced,
    });
    assert.deepEqual(
      searchRes.map((c) => c.id),
      ['ml_keep_1']
    );

    // Windows backslash quarantine path filtering check (without disk stat)
    const winQuarantineFiltered = filterActiveLocalLibraryRecords(
      [
        {
          id: 'win_q',
          path: 'C:\\Users\\test\\yeni_kategoriler\\_quarantine_duplicates\\dup.mp4',
          mediaKind: 'video',
          qualityDecision: 'keep',
        },
      ],
      { checkFileExists: false }
    );
    assert.equal(winQuarantineFiltered.length, 0);
    console.log('✓ Test 1 geçti: KEEP-only filtreleme (reject, review, _quarantine_duplicates engellendi)');

    // =========================================================================
    // 2. AI Archive Curator (NONE for unrelated, >= 7 approved, dedup, fallback)
    // =========================================================================
    const usedIds = new Set<string>();
    let archiveBatchCalls = 0;

    const curatorRes = await curateLocalArchiveInBatches({
      scenes: [
        {
          sceneId: 'sc_match',
          orderNumber: 1,
          title: 'Antik Roma Tapınağı',
          era: 'MS 100',
          matchedExcerpt: 'Roma imparatorluğunun mermer sütunlu tapınakları yükseliyordu.',
          mediaType: 'stock_image',
          mediaKind: 'image',
          queries: ['roman temple marble'],
        },
        {
          sceneId: 'sc_unrelated',
          orderNumber: 2,
          title: 'Uzay İstasyonu Yörüngesi',
          era: '2025',
          matchedExcerpt: 'Uluslararası uzay istasyonu dünya yörüngesinde dönüyor.',
          mediaType: 'stock_image',
          mediaKind: 'image',
          queries: ['international space station orbit'],
        },
        {
          sceneId: 'sc_below_threshold',
          orderNumber: 3,
          title: 'Anadolu Bozkırı',
          era: 'MÖ 2000',
          matchedExcerpt: 'Geniş bozkırlarda göçebe topluluklar yaşıyordu.',
          mediaType: 'stock_image',
          mediaKind: 'image',
          queries: ['anatolian steppe'],
        },
        {
          sceneId: 'sc_duplicate_attempt',
          orderNumber: 4,
          title: 'İkinci Roma Sahnesi',
          era: 'MS 100',
          matchedExcerpt: 'Roma tapınağının önündeki meydanda kalabalık toplandı.',
          mediaType: 'stock_image',
          mediaKind: 'image',
          queries: ['roman temple'],
        },
      ],
      archiveItems: loaded.items,
      usedArchiveIds: usedIds,
      batchSize: 5,
      llmInvoker: async () => {
        archiveBatchCalls += 1;
        return {
          modelUsed: 'mock-hydrogen',
          text: JSON.stringify([
            {
              sceneId: 'sc_match',
              orderNumber: 1,
              selectedId: 'ml_keep_1',
              score: 9,
              reason: 'Roma tapınağı anlatımı ve dönemiyle birebir uyumlu.',
            },
            {
              sceneId: 'sc_unrelated',
              orderNumber: 2,
              selectedId: 'NONE',
              score: 2,
              reason: 'Arşivde uzay istasyonu yok, adaylar antik dönem.',
            },
            {
              sceneId: 'sc_below_threshold',
              orderNumber: 3,
              selectedId: 'ml_legacy_empty',
              score: 6, // Below 7/10 threshold -> must be rejected!
              reason: 'Kısmen yakın ama yeterli değil.',
            },
            {
              sceneId: 'sc_duplicate_attempt',
              orderNumber: 4,
              selectedId: 'ml_keep_1', // Duplicate of sc_match -> must be rejected!
              score: 8,
              reason: 'Tekrar seçim denemesi.',
            },
          ]),
        };
      },
    });

    assert.equal(archiveBatchCalls, 1);
    assert.equal(curatorRes.decisions.get('sc_match')?.selectedId, 'ml_keep_1');
    assert.equal(curatorRes.decisions.get('sc_match')?.score, 9);
    assert.equal(curatorRes.decisions.get('sc_unrelated')?.selectedId, null);
    assert.equal(curatorRes.decisions.get('sc_below_threshold')?.selectedId, null);
    assert.equal(curatorRes.decisions.get('sc_duplicate_attempt')?.selectedId, null);
    assert.equal(usedIds.has('ml_keep_1'), true);

    // Fallback test when LLM fails
    const failRes = await curateLocalArchiveInBatches({
      scenes: [
        {
          sceneId: 'sc_fail',
          orderNumber: 1,
          title: 'Antik Roma Tapınağı',
          era: 'MS 100',
          matchedExcerpt: 'Roma tapınağı',
          mediaType: 'stock_image',
          mediaKind: 'image',
          queries: ['roman temple'],
        },
      ],
      archiveItems: loaded.items,
      usedArchiveIds: new Set<string>(),
      llmInvoker: async () => {
        throw new Error('LLM offline');
      },
    });
    assert.equal(failRes.decisions.get('sc_fail')?.fallbackToKeyword, true);
    assert.equal(failRes.warnings.length > 0, true);
    console.log('✓ Test 2 geçti: AI Arşiv Küratörü (>=7 onay, NONE reddi, <7 reddi, tekrar önleme, güvenli yedek)');

    // =========================================================================
    // 3. Pexels Vision Curator + Smart AI Conversion (ai_image vs parallax_stage)
    // =========================================================================
    const mockRemoteCandidates: StockMediaCandidate[] = [
      {
        id: 'pexels_v_101',
        source: 'pexels',
        mediaKind: 'video',
        title: 'Modern Highway Traffic',
        thumbnailUrl: 'https://images.pexels.com/photos/101/thumb.jpg',
        previewUrl: 'https://images.pexels.com/photos/101/thumb.jpg',
        downloadUrl: 'https://videos.pexels.com/video-files/101/hd.mp4',
        width: 1920,
        height: 1080,
        durationSec: 10,
        author: 'Pexels',
        license: 'Pexels',
      },
      {
        id: 'pexels_v_202',
        source: 'pexels',
        mediaKind: 'video',
        title: 'Ancient Desert Sunset',
        thumbnailUrl: 'https://images.pexels.com/photos/202/thumb.jpg',
        previewUrl: 'https://images.pexels.com/photos/202/thumb.jpg',
        downloadUrl: 'https://videos.pexels.com/video-files/202/hd.mp4',
        width: 1920,
        height: 1080,
        durationSec: 12,
        author: 'Pexels',
        license: 'Pexels',
      },
    ];

    const fakeThumbFetcher = async () => ({
      mimeType: 'image/jpeg',
      data: Buffer.from('fake-jpeg-thumb-bytes').toString('base64'),
    });

    // 3a. Vision returns NONE & duration <= 18.5s -> ZERO downloads, converts to `ai_image`
    let downloads3a = 0;
    const visionNoneShort = await resolveRemoteStockWithVisionOrConvert({
      sceneId: 'sc_short',
      orderNumber: 5,
      title: 'Göbeklitepe T-Dikilitaşları',
      era: 'MÖ 9600',
      durationSec: 14.0,
      matchedExcerpt: 'Taş devri avcıları dev kireçtaşı sütunları dikti.',
      mediaKind: 'video',
      stockQueries: ['gobeklitepe ancient megaliths'],
      remoteCandidates: mockRemoteCandidates,
      thumbnailFetcher: fakeThumbFetcher,
      llmInvoker: async () => ({
        modelUsed: 'mock-hydrogen-vision',
        text: JSON.stringify({
          selectedId: 'NONE',
          score: 3,
          reason: 'Adaylarda modern otoyol ve alakasız çöl var, MÖ 9600 Göbeklitepe ile uyumsuz.',
        }),
      }),
      downloader: async () => {
        downloads3a += 1;
        return { relativePath: 'media/stock/should_not_happen.mp4', previewUrl: '' };
      },
    });
    assert.equal(downloads3a, 0, 'Vision NONE döndüğünde kesinlikle stok video indirilmemeli!');
    assert.equal(visionNoneShort.outcome, 'converted_to_ai');
    if (visionNoneShort.outcome === 'converted_to_ai') {
      assert.equal(visionNoneShort.converted.mediaType, 'ai_image');
      assert.equal(visionNoneShort.converted.convertedMediaType, 'ai_image');
      assert.equal(visionNoneShort.converted.convertedToAi, true);
      assert.ok(visionNoneShort.converted.convertedImagePrompt.length > 20);
    }

    // 3b. Vision returns NONE & duration > 18.5s -> ZERO downloads, converts to `motion_graphic` + `parallax_stage` + `needsAiBackdrop: true`
    let downloads3b = 0;
    const visionNoneLong = await resolveRemoteStockWithVisionOrConvert({
      sceneId: 'sc_long',
      orderNumber: 6,
      title: 'Babil Asma Bahçeleri',
      era: 'MÖ 600',
      durationSec: 22.5,
      matchedExcerpt: 'Fırat kıyısındaki teraslı bahçeler antik dünyanın harikasıydı.',
      mediaKind: 'video',
      stockQueries: ['ancient babylon gardens'],
      remoteCandidates: mockRemoteCandidates,
      thumbnailFetcher: fakeThumbFetcher,
      llmInvoker: async () => ({
        modelUsed: 'mock-hydrogen-vision',
        text: JSON.stringify({
          selectedId: 'NONE',
          score: 2,
          reason: 'Uygun stok bulunamadı.',
        }),
      }),
      downloader: async () => {
        downloads3b += 1;
        return { relativePath: 'media/stock/should_not_happen.mp4', previewUrl: '' };
      },
    });
    assert.equal(downloads3b, 0, 'Uzun sahnede Vision NONE iken stok indirilmemeli!');
    assert.equal(visionNoneLong.outcome, 'converted_to_ai');
    if (visionNoneLong.outcome === 'converted_to_ai') {
      assert.equal(visionNoneLong.converted.mediaType, 'motion_graphic');
      assert.equal(visionNoneLong.converted.convertedMediaType, 'motion_graphic');
      assert.equal(visionNoneLong.converted.motionNeedsAiBackdrop, true);
      assert.equal(visionNoneLong.converted.convertedMotionSpec?.template, 'parallax_stage');
      assert.equal(visionNoneLong.converted.convertedMotionSpec?.data.needsAiBackdrop, true);
    }

    // 3c. Vision approves candidate #2 with >= 7/10 -> downloads ONLY candidate #2
    const downloadedIds3c: string[] = [];
    const visionApproved = await resolveRemoteStockWithVisionOrConvert({
      sceneId: 'sc_ok',
      orderNumber: 7,
      title: 'Mezopotamya Çöl Gün Batımı',
      era: 'MÖ 1500',
      durationSec: 11.0,
      matchedExcerpt: 'Güneş antik çöl kumulları üzerinde batıyordu.',
      mediaKind: 'video',
      stockQueries: ['ancient desert sunset'],
      remoteCandidates: mockRemoteCandidates,
      thumbnailFetcher: fakeThumbFetcher,
      llmInvoker: async () => ({
        modelUsed: 'mock-hydrogen-vision',
        text: JSON.stringify({
          selectedId: 'pexels_v_202',
          score: 8,
          reason: 'Modern nesne yok, gün batımı atmosferi döneme uygun.',
        }),
      }),
      downloader: async (cand) => {
        downloadedIds3c.push(cand.id);
        return {
          relativePath: `media/stock/07_${cand.id}.mp4`,
          previewUrl: `/api/projects/demo/media/stock/07_${cand.id}.mp4`,
        };
      },
    });
    assert.equal(visionApproved.outcome, 'downloaded');
    assert.deepEqual(downloadedIds3c, ['pexels_v_202']);

    // Sanity check direct helper boundary (18.5s -> ai_image, 18.6s -> parallax_stage)
    assert.equal(
      buildAutoConvertedAiSceneResult({
        sceneId: 'b1',
        orderNumber: 1,
        title: 'Sınır',
        era: '',
        durationSec: 18.5,
      }).mediaType,
      'ai_image'
    );
    assert.equal(
      buildAutoConvertedAiSceneResult({
        sceneId: 'b2',
        orderNumber: 2,
        title: 'Sınır Üstü',
        era: '',
        durationSec: 18.6,
      }).convertedMotionSpec?.template,
      'parallax_stage'
    );
    console.log('✓ Test 3 geçti: Vision Pexels Küratörü (NONE -> 0 indirme + ai_image / >18.5s parallax_stage + >=7 onaylı indirme)');

    // =========================================================================
    // 4. Safe reset-plan-media + Path Traversal protection
    // =========================================================================
    const tmpProjectsRoot = path.join(tmpBase, 'projects');
    const siblingMediaLib = path.join(tmpBase, 'media-library');
    fs.mkdirSync(siblingMediaLib, { recursive: true });
    const protectedLibFile = path.join(siblingMediaLib, 'local_library.json');
    fs.writeFileSync(protectedLibFile, '{"protected":true}', 'utf-8');

    const projDir = path.join(tmpProjectsRoot, 'test_belgesel_01');
    fs.mkdirSync(path.join(projDir, 'media', 'stock'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'media', 'images'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'media', 'motion'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'timeline.json'), '{"scenes":[1,2]}', 'utf-8');
    fs.writeFileSync(path.join(projDir, 'subtitles.srt'), '1\n00:00:00,000 --> 00:00:02,000\nMerhaba', 'utf-8');
    fs.writeFileSync(path.join(projDir, 'chapters.ass'), '[Script Info]', 'utf-8');
    fs.writeFileSync(path.join(projDir, 'media', 'stock', '01_clip.mp4'), 'vid', 'utf-8');
    fs.writeFileSync(path.join(projDir, 'media', 'images', '02_img.jpg'), 'img', 'utf-8');
    fs.writeFileSync(path.join(projDir, 'media', 'motion', 'custom_1.html'), '<html/>', 'utf-8');

    const resetRes = await resetProjectPlanAndMediaOnDisk('test_belgesel_01', tmpProjectsRoot);
    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.removedTimelineJson, true);
    assert.equal(resetRes.deletedFilesCount, 3);
    assert.equal(fs.existsSync(path.join(projDir, 'timeline.json')), false);
    assert.equal(fs.existsSync(path.join(projDir, 'media', 'stock', '01_clip.mp4')), false);
    assert.equal(fs.existsSync(path.join(projDir, 'media', 'images', '02_img.jpg')), false);
    assert.equal(fs.existsSync(path.join(projDir, 'media', 'motion', 'custom_1.html')), false);
    // Clean media dirs recreated, subtitles/chapters & sibling media-library preserved!
    assert.equal(fs.existsSync(path.join(projDir, 'media', 'stock')), true);
    assert.equal(fs.existsSync(path.join(projDir, 'subtitles.srt')), true);
    assert.equal(fs.existsSync(path.join(projDir, 'chapters.ass')), true);
    assert.equal(fs.existsSync(protectedLibFile), true);

    // Path traversal attempts must be strictly blocked
    for (const badSlug of [
      '../media-library',
      '..\\media-library',
      '../../yeni_kategoriler',
      '..',
      '.',
      'a/b',
      'a\\b',
      'proj..escape',
      '',
    ]) {
      let rejected = false;
      try {
        await resetProjectPlanAndMediaOnDisk(badSlug, tmpProjectsRoot);
      } catch (err) {
        rejected = true;
        const code = (err as { statusCode?: number }).statusCode;
        assert.equal(code, 400, `Path traversal slug '${badSlug}' 400 döndürmeli`);
      }
      assert.equal(rejected, true, `Path traversal slug '${badSlug}' engellenmeliydi`);
    }
    assert.equal(fs.existsSync(protectedLibFile), true);
    console.log('✓ Test 4 geçti: reset-plan-media geçici projeyi temizledi, altyazı/arşivi korudu ve path traversal engellendi');

    console.log('\nTÜM BİRİM VE MOCK TESTLERİ BAŞARIYLA GEÇTİ (4/4).');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('TEST HATASI:', err);
  process.exit(1);
});
