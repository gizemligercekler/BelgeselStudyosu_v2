/**
 * v4.1-A Isolated Unit & Integration Tests (100% isolated under %TEMP%, zero touch to projects/ or media-library/):
 *  1. Automatic project-wide duplicate filtering in stock/local search (`local_vid_1.mp4` + Pexels `998877` -> `filteredUsedCount === 2`)
 *  2. Exclude-own-scene rule (`excludeSceneId` = Scene #5 keeps Scene #5's own media visible while still hiding Scene #12's Pexels `998877`)
 *  3. Rich candidate pool (20..36 unique candidates on page=1, `hasMore === true`, non-overlapping fresh candidates on page=2)
 *  4. Strict duplicate download/assignment shield (`DUPLICATE_MEDIA_IN_PROJECT` + `usedInSceneNumber: 5` & `12`, HTTP 409 contract)
 *  5. Universal religious & historical iconography prompt rule in `custom_html` template (Islam Crescent & Star SVG, zero empty `<circle>`)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  buildCustomMotionHtmlSystemInstruction,
  checkProjectDuplicateMediaForDownload,
  collectProjectUsedMediaMap,
  RELIGIOUS_HISTORICAL_ICONOGRAPHY_PROMPT_RULE,
  searchStockCandidatesWithDedupAndPagination,
  type LocalLibraryRecord,
  type StockMediaCandidate,
} from '../server.ts';

function buildFakeLocalArchive(tmpRoot: string, count: number): LocalLibraryRecord[] {
  const libDir = path.join(tmpRoot, 'fake-media-library');
  fs.mkdirSync(libDir, { recursive: true });
  const records: LocalLibraryRecord[] = [];
  for (let i = 1; i <= count; i++) {
    const filename = `local_vid_${i}.mp4`;
    const filePath = path.join(libDir, filename);
    fs.writeFileSync(filePath, `dummy-video-${i}`);
    records.push({
      id: `ml_vid_${i}`,
      filePath,
      filename,
      mediaKind: 'video',
      width: 1920,
      height: 1080,
      orientation: 'landscape',
      durationSec: 10 + (i % 15),
      cleanName: `anatolian_temple_ruins_${i}`,
      titleTr: `Antik Anadolu Tapınağı ve Bozkır #${i}`,
      category: 'Antik_Mimari',
      era: 'Neolitik',
      originGuess: 'real',
      tagsTr: ['antik', 'tapinak', 'anadolu', 'bozkir', 'tas'],
      tagsEn: ['ancient', 'temple', 'anatolian', 'steppe', 'megalith'],
      descriptionTr: `Anadolu antik tapınak kalıntıları ve gün batımı hava çekimi #${i}.`,
      qualityDecision: 'keep',
    });
  }
  return records;
}

function buildFakeRemotePage(page: number, perPage: number): StockMediaCandidate[] {
  const out: StockMediaCandidate[] = [];
  if (page === 1) {
    // Inject the already-used Pexels ID 998877 in page 1 so search must hide it
    out.push({
      id: 'pexels_v_998877',
      source: 'pexels',
      mediaKind: 'video',
      title: 'Ancient Anatolian Stone Ruins Aerial (Used in Scene #12)',
      thumbnailUrl: 'https://images.pexels.com/videos/998877/thumb.jpg',
      previewUrl: 'https://videos.pexels.com/video-files/998877/998877-sd_960_540.mp4',
      downloadUrl: 'https://videos.pexels.com/video-files/998877/998877-hd_1920_1080_25fps.mp4',
      width: 1920,
      height: 1080,
      durationSec: 14,
      author: 'Pexels Creator',
      license: 'Pexels License',
    });
  }
  const baseId = 500000 + (page - 1) * 100;
  const targetCount = Math.max(18, Math.min(24, perPage));
  for (let i = 1; i <= targetCount; i++) {
    const pid = baseId + i;
    out.push({
      id: `pexels_v_${pid}`,
      source: 'pexels',
      mediaKind: 'video',
      title: `Ancient Temple Steppe Footage P${page}-${i}`,
      thumbnailUrl: `https://images.pexels.com/videos/${pid}/thumb.jpg`,
      previewUrl: `https://videos.pexels.com/video-files/${pid}/${pid}-sd.mp4`,
      downloadUrl: `https://videos.pexels.com/video-files/${pid}/${pid}-hd_1920_1080.mp4`,
      width: 1920,
      height: 1080,
      durationSec: 12,
      author: 'Pexels Creator',
      license: 'Pexels License',
    });
  }
  return out;
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bs_v41a_test_'));
  try {
    const fakeProjectsRoot = path.join(tmpRoot, 'projects');
    const fakeSlug = 'test_doc_v41a';
    const fakeProjectDir = path.join(fakeProjectsRoot, fakeSlug);
    fs.mkdirSync(fakeProjectDir, { recursive: true });

    const timelinePath = path.join(fakeProjectDir, 'timeline.json');
    const timelineData = {
      projectSlug: fakeSlug,
      scenes: [
        {
          id: 'scene_1',
          orderNumber: 1,
          cleanTitle: 'Açılış',
          filename: 'media/stock/01_local_a.mp4',
          videoClips: [{ path: 'media/stock/01_local_a.mp4' }],
        },
        {
          id: 'scene_5',
          orderNumber: 5,
          cleanTitle: 'Göbeklitepe Şafağı',
          filename: 'media/stock/05_local_a.mp4',
          sourceFile: 'local_vid_1.mp4',
          videoClips: [
            {
              path: 'media/stock/05_local_a.mp4',
              source: 'local',
              sourceId: 'ml_vid_1',
              sourceFile: 'local_vid_1.mp4',
            },
          ],
        },
        {
          id: 'scene_12',
          orderNumber: 12,
          cleanTitle: 'Taş Dikilitaşlar',
          filename: 'media/stock/12_pexels_a.mp4',
          candidatesUsed: [
            {
              id: 'pexels_v_998877',
              source: 'pexels',
              downloadUrl: 'https://videos.pexels.com/video-files/998877/998877-hd_1920_1080_25fps.mp4',
            },
          ],
        },
        {
          id: 'scene_18',
          orderNumber: 18,
          cleanTitle: 'Yeni Boş Sahne',
          filename: '',
        },
      ],
    };
    fs.writeFileSync(timelinePath, JSON.stringify(timelineData, null, 2), 'utf-8');

    const localArchive = buildFakeLocalArchive(tmpRoot, 40);

    // -------------------------------------------------------------------------
    // TEST 1: Automatic Duplicate Filtering in Search (filteredUsedCount === 2)
    // -------------------------------------------------------------------------
    const searchScene18 = await searchStockCandidatesWithDedupAndPagination({
      mediaKind: 'video',
      query: 'anatolian temple',
      page: 1,
      limit: 36,
      includeLocalLibrary: true,
      projectSlug: fakeSlug,
      sceneId: 'scene_18',
      projectsRootOverride: fakeProjectsRoot,
      localItemsOverride: localArchive,
      remoteFetcherOverride: async ({ page, perPage }) => ({
        candidates: buildFakeRemotePage(page, perPage),
        sourcesQueried: ['pexels'],
        warnings: [],
      }),
    });

    assert.equal(
      searchScene18.filteredUsedCount,
      2,
      `Expected exactly 2 used items filtered (local_vid_1.mp4 + Pexels 998877), got ${searchScene18.filteredUsedCount}`
    );
    assert.equal(
      searchScene18.results.some((c) => c.id === 'ml_vid_1' || c.filename === 'local_vid_1.mp4'),
      false,
      'local_vid_1.mp4 used in Scene #5 MUST be hidden from search results'
    );
    assert.equal(
      searchScene18.results.some((c) => c.id === 'pexels_v_998877' || c.downloadUrl.includes('998877')),
      false,
      'Pexels 998877 used in Scene #12 MUST be hidden from search results'
    );
    console.log(
      `✓ Test 1 geçti: Aramada otomatik duble gizleme (filteredUsedCount=${searchScene18.filteredUsedCount}, dönen=${searchScene18.results.length})`
    );

    // -------------------------------------------------------------------------
    // TEST 2: Exclude Own Scene Rule (excludeSceneId = scene_5 -> Scene #12 still hidden)
    // -------------------------------------------------------------------------
    const usedMapForScene5 = collectProjectUsedMediaMap({
      projectSlug: fakeSlug,
      excludeSceneId: 'scene_5',
      projectsRootOverride: fakeProjectsRoot,
    });
    assert.equal(
      usedMapForScene5.usedKeys.has('file:local_vid_1.mp4'),
      false,
      'Scene #5 own media must NOT be blocked when editing Scene #5'
    );
    assert.equal(
      usedMapForScene5.usedKeys.has('pexels_id:998877'),
      true,
      'Scene #12 Pexels 998877 MUST remain blocked when editing Scene #5'
    );

    const searchScene5 = await searchStockCandidatesWithDedupAndPagination({
      mediaKind: 'video',
      query: 'anatolian temple',
      page: 1,
      limit: 36,
      includeLocalLibrary: true,
      projectSlug: fakeSlug,
      excludeSceneId: 'scene_5',
      projectsRootOverride: fakeProjectsRoot,
      localItemsOverride: localArchive,
      remoteFetcherOverride: async ({ page, perPage }) => ({
        candidates: buildFakeRemotePage(page, perPage),
        sourcesQueried: ['pexels'],
        warnings: [],
      }),
    });
    assert.equal(
      searchScene5.results.some((c) => c.id === 'pexels_v_998877' || c.downloadUrl.includes('998877')),
      false,
      'Scene #12 video (998877) must stay hidden while editing Scene #5'
    );
    assert.equal(
      searchScene5.results.some((c) => c.id === 'ml_vid_1' || c.filename === 'local_vid_1.mp4'),
      true,
      'Scene #5 own media (local_vid_1.mp4) stays allowed while editing Scene #5'
    );
    assert.equal(
      searchScene5.filteredUsedCount,
      1,
      `Expected filteredUsedCount === 1 (only Scene #12 hidden), got ${searchScene5.filteredUsedCount}`
    );
    console.log(
      `✓ Test 2 geçti: Kendi sahnesi hariç kuralı (excludeSceneId=scene_5 -> Sahne #12 gizli, filteredUsedCount=${searchScene5.filteredUsedCount})`
    );

    // -------------------------------------------------------------------------
    // TEST 3: Rich Candidate Pool (20..36 on page=1) & Non-Overlapping Pagination (page=2)
    // -------------------------------------------------------------------------
    assert.ok(
      searchScene18.results.length >= 20 && searchScene18.results.length <= 36,
      `Expected 20..36 unique candidates on page=1, got ${searchScene18.results.length}`
    );
    const localCountPage1 = searchScene18.results.filter((c) => c.source === 'local').length;
    const remoteCountPage1 = searchScene18.results.filter((c) => c.source !== 'local').length;
    assert.ok(localCountPage1 >= 20, `Expected at least 20 local archive candidates on page=1, got ${localCountPage1}`);
    assert.ok(remoteCountPage1 >= 16, `Expected at least 16 external stock candidates on page=1, got ${remoteCountPage1}`);
    assert.equal(searchScene18.hasMore, true, 'page=1 must report hasMore === true');

    const page1Ids = new Set(searchScene18.results.map((c) => c.id));
    assert.equal(page1Ids.size, searchScene18.results.length, 'page=1 candidates must all be unique');

    const searchScene18Page2 = await searchStockCandidatesWithDedupAndPagination({
      mediaKind: 'video',
      query: 'anatolian temple',
      page: 2,
      limit: 36,
      includeLocalLibrary: true,
      projectSlug: fakeSlug,
      sceneId: 'scene_18',
      excludeCandidateIds: Array.from(page1Ids),
      projectsRootOverride: fakeProjectsRoot,
      localItemsOverride: localArchive,
      remoteFetcherOverride: async ({ page, perPage }) => ({
        candidates: buildFakeRemotePage(page, perPage),
        sourcesQueried: ['pexels'],
        warnings: [],
      }),
    });
    assert.ok(searchScene18Page2.results.length >= 20, `Expected rich page=2 candidates, got ${searchScene18Page2.results.length}`);
    const overlap = searchScene18Page2.results.filter((c) => page1Ids.has(c.id));
    assert.equal(
      overlap.length,
      0,
      `page=2 MUST NOT overlap with page=1 candidates (overlaps: ${overlap.map((c) => c.id).join(', ')})`
    );
    console.log(
      `✓ Test 3 geçti: Zengin havuz & sayfalama (page=1: ${searchScene18.results.length} [${localCountPage1} yerel + ${remoteCountPage1} stok], hasMore=${searchScene18.hasMore}, page=2: ${searchScene18Page2.results.length} yeni, 0 çakışma)`
    );

    // -------------------------------------------------------------------------
    // TEST 4: Strict Duplicate Shield (409 Conflict + DUPLICATE_MEDIA_IN_PROJECT + usedInSceneNumber)
    // -------------------------------------------------------------------------
    const dupLocalAttempt = checkProjectDuplicateMediaForDownload({
      projectSlug: fakeSlug,
      downloadUrl: 'local://ml_vid_1',
      source: 'local',
      candidateId: 'ml_vid_1',
      filename: 'local_vid_1.mp4',
      excludeSceneId: 'scene_18',
      sceneOrderNumber: 18,
      projectsRootOverride: fakeProjectsRoot,
      localLibraryItemsOverride: localArchive,
    });
    assert.equal(dupLocalAttempt.duplicate, true, 'Assigning local_vid_1.mp4 to Scene #18 must be blocked');
    assert.equal(dupLocalAttempt.error, 'DUPLICATE_MEDIA_IN_PROJECT');
    assert.equal(dupLocalAttempt.usedInSceneNumber, 5, 'Must identify Scene #5 as owner');
    assert.match(dupLocalAttempt.message || '', /Sahne #5/);

    const dupPexelsAttempt = checkProjectDuplicateMediaForDownload({
      projectSlug: fakeSlug,
      downloadUrl: 'https://videos.pexels.com/video-files/998877/998877-hd_1920_1080_25fps.mp4',
      source: 'pexels',
      candidateId: 'pexels_v_998877',
      excludeSceneId: 'scene_18',
      sceneOrderNumber: 18,
      projectsRootOverride: fakeProjectsRoot,
      localLibraryItemsOverride: localArchive,
    });
    assert.equal(dupPexelsAttempt.duplicate, true, 'Assigning Pexels 998877 to Scene #18 must be blocked');
    assert.equal(dupPexelsAttempt.error, 'DUPLICATE_MEDIA_IN_PROJECT');
    assert.equal(dupPexelsAttempt.usedInSceneNumber, 12, 'Must identify Scene #12 as owner');

    // Verify HTTP 409 response contract on an isolated in-memory Express app using the exact shield helper
    const testApp = express();
    testApp.use(express.json());
    testApp.post('/api/stock/download', (req, res) => {
      const b = req.body as Record<string, unknown>;
      const check = checkProjectDuplicateMediaForDownload({
        projectSlug: String(b.projectSlug || ''),
        downloadUrl: String(b.downloadUrl || ''),
        source: typeof b.source === 'string' ? b.source : undefined,
        candidateId: typeof b.candidateId === 'string' ? b.candidateId : undefined,
        filename: typeof b.filename === 'string' ? b.filename : undefined,
        excludeSceneId: (b.excludeSceneId ?? b.sceneId) as string | undefined,
        sceneOrderNumber: typeof b.sceneOrderNumber === 'number' ? b.sceneOrderNumber : undefined,
        projectsRootOverride: fakeProjectsRoot,
        localLibraryItemsOverride: localArchive,
      });
      if (check.duplicate) {
        res.status(409).json({
          ok: false,
          error: 'DUPLICATE_MEDIA_IN_PROJECT',
          code: 'DUPLICATE_MEDIA_IN_PROJECT',
          message: check.message,
          usedInSceneNumber: check.usedInSceneNumber ?? 0,
        });
        return;
      }
      res.json({ ok: true });
    });

    const server = await new Promise<ReturnType<typeof testApp.listen>>((resolve) => {
      const s = testApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const resp = await fetch(`${baseUrl}/api/stock/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectSlug: fakeSlug,
          downloadUrl: 'local://ml_vid_1',
          source: 'local',
          candidateId: 'ml_vid_1',
          filename: 'local_vid_1.mp4',
          sceneId: 'scene_18',
          sceneOrderNumber: 18,
        }),
      });
      assert.equal(resp.status, 409, `Expected HTTP 409 Conflict, got ${resp.status}`);
      const payload = (await resp.json()) as {
        error?: string;
        message?: string;
        usedInSceneNumber?: number;
      };
      assert.equal(payload.error, 'DUPLICATE_MEDIA_IN_PROJECT');
      assert.equal(payload.usedInSceneNumber, 5);
      assert.match(payload.message || '', /Sahne #5/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    console.log(
      '✓ Test 4 geçti: Kesin duble engelleme kalkanı (HTTP 409 + DUPLICATE_MEDIA_IN_PROJECT + usedInSceneNumber: 5 & 12)'
    );

    // -------------------------------------------------------------------------
    // TEST 5: Universal Religious & Historical Iconography Prompt Rule
    // -------------------------------------------------------------------------
    const customHtmlPrompt = buildCustomMotionHtmlSystemInstruction(12);
    assert.ok(
      customHtmlPrompt.includes(RELIGIOUS_HISTORICAL_ICONOGRAPHY_PROMPT_RULE),
      'custom_html system instruction must include RELIGIOUS_HISTORICAL_ICONOGRAPHY_PROMPT_RULE'
    );
    assert.match(customHtmlPrompt, /Hilal ve Yıldız/i, 'Must require Hilal ve Yıldız for Islam');
    assert.match(customHtmlPrompt, /Crescent\s*&\s*Star/i, 'Must specify Crescent & Star SVG for Islam');
    assert.match(customHtmlPrompt, /<circle>/i, 'Must explicitly forbid empty <circle> for Islam');
    assert.match(customHtmlPrompt, /Haç/i, 'Must include Cross rule for Christianity');
    assert.match(customHtmlPrompt, /Menora/i, 'Must include Menorah / Star of David rule for Judaism');
    assert.match(customHtmlPrompt, /Mezopotamya/i, 'Must include historical civilization symbols rule');
    console.log(
      '✓ Test 5 geçti: Evrensel dinî & tarihsel ikonografi kuralı (İslam Hilal & Yıldız zorunlu, boş <circle> yasak)'
    );

    console.log('\nALL v4.1-A ISOLATED TESTS PASSED (5/5 OK)');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('v4.1-A TEST FAILED:', err);
  process.exit(1);
});
