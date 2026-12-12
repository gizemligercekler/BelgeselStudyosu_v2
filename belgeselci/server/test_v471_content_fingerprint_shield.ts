/**
 * v4.7.1 Isolated Verification Tests — 0-Quota SHA-256 Content-Fingerprint Duplicate Media Shield
 *
 * Rules:
 *  - 100% isolated under `os.tmpdir()` with guaranteed `finally` cleanup.
 *  - 0 live LLM / API calls.
 *  - ZERO touches to `projects/gobeklitepe_belgeseli/` or `media-library/`.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  clearMediaFingerprintCache,
  computeBufferFingerprint,
  computeMediaFileFingerprint,
  FULL_HASH_MAX_BYTES,
  getMediaFingerprintCacheStats,
  resolveLocalMediaPath,
} from './mediaFingerprint.ts';
import { runLocalPreChecks, type AuditTimelineScene } from './qualityAuditor.ts';
import {
  checkProjectDuplicateMediaForDownload,
  collectProjectUsedMediaMap,
  searchStockCandidatesWithDedupAndPagination,
  type LocalLibraryRecord,
} from '../server.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '../..');

function makeDistinctImageBytes(seed: string, size = 4096): Buffer {
  const hash = crypto.createHash('sha256').update(seed).digest();
  const buf = Buffer.alloc(size);
  // JPEG SOI/EOI markers + deterministic seed pattern
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  for (let i = 4; i < size - 2; i++) {
    buf[i] = hash[i % hash.length] ^ ((i * 31) & 0xff);
  }
  buf[size - 2] = 0xff;
  buf[size - 1] = 0xd9;
  return buf;
}

async function main(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bs_v471_fp_test_'));
  clearMediaFingerprintCache();

  try {
    const fakeProjectsRoot = path.join(tmpRoot, 'projects');
    const fakeSlug = 'test_v471_doc';
    const fakeProjectDir = path.join(fakeProjectsRoot, fakeSlug);
    const projectImagesDir = path.join(fakeProjectDir, 'media', 'images');
    const fakeLibraryDir = path.join(tmpRoot, 'fake-media-library');

    fs.mkdirSync(projectImagesDir, { recursive: true });
    fs.mkdirSync(fakeLibraryDir, { recursive: true });

    const photoABytes = makeDistinctImageBytes('gobeklitepe_t_pillar_sunset', 8192);
    const photoBBytes = makeDistinctImageBytes('mesopotamian_clay_tablet_closeup', 8192);
    const photoCBytes = makeDistinctImageBytes('anatolian_steppe_dawn_wide', 8192);
    const photoSameNameBytes = makeDistinctImageBytes('shared_temple_relief_stone', 8192);

    const file30 = path.join(projectImagesDir, '30_local.jpg');
    const file73 = path.join(projectImagesDir, '73_local.jpg');
    const fileUnique = path.join(projectImagesDir, '12_local.jpg');
    const fileShared = path.join(projectImagesDir, 'shared_relief.jpg');
    const archiveCopyOf30 = path.join(fakeLibraryDir, 'archive_gobeklitepe_pillar_original.jpg');
    const archiveUnique = path.join(fakeLibraryDir, 'archive_steppe_dawn_unique.jpg');

    fs.writeFileSync(file30, photoABytes);
    fs.writeFileSync(file73, photoABytes); // Identical bytes, different scene-prefixed filename
    fs.writeFileSync(fileUnique, photoBBytes);
    fs.writeFileSync(fileShared, photoSameNameBytes);
    fs.writeFileSync(archiveCopyOf30, photoABytes); // Identical bytes inside local archive
    fs.writeFileSync(archiveUnique, photoCBytes);

    // -------------------------------------------------------------------------
    // TEST 1: Fingerprint module (caching, buffer parity, >32MB sampled hash, safe resolver)
    // -------------------------------------------------------------------------
    const fp30First = computeMediaFileFingerprint(file30);
    const fp73First = computeMediaFileFingerprint(file73);
    const fpBufA = computeBufferFingerprint(photoABytes);
    const fpUnique = computeMediaFileFingerprint(fileUnique);

    assert.ok(fp30First && fp30First.startsWith(`${photoABytes.length}:`), 'Fingerprint must include size:sha256');
    assert.equal(fp30First, fp73First, 'Identical bytes with different names must produce identical fingerprint');
    assert.equal(fp30First, fpBufA, 'Buffer fingerprint must match file fingerprint byte-for-byte');
    assert.notEqual(fp30First, fpUnique, 'Different bytes must produce different fingerprints');

    const statsBeforeHit = getMediaFingerprintCacheStats();
    const fp30Cached = computeMediaFileFingerprint(file30);
    const statsAfterHit = getMediaFingerprintCacheStats();
    assert.equal(fp30Cached, fp30First);
    assert.equal(
      statsAfterHit.hits,
      statsBeforeHit.hits + 1,
      'Unchanged file must hit mtimeMs+size cache without re-reading disk'
    );

    // >32 MB sampled hashing (first 2MB + middle 2MB + last 2MB) parity between file & buffer
    const largeSize = FULL_HASH_MAX_BYTES + 2 * 1024 * 1024; // 34 MB
    const largeBuf = Buffer.alloc(largeSize);
    largeBuf.fill(0x2a, 0, 16);
    largeBuf.fill(0x7c, Math.floor(largeSize / 2), Math.floor(largeSize / 2) + 16);
    largeBuf.fill(0xe1, largeSize - 16, largeSize);
    const largeFileA = path.join(tmpRoot, 'large_clip_a.mp4');
    const largeFileB = path.join(tmpRoot, 'large_clip_b.mp4');
    fs.writeFileSync(largeFileA, largeBuf);
    fs.writeFileSync(largeFileB, largeBuf);
    const fpLargeA = computeMediaFileFingerprint(largeFileA);
    const fpLargeB = computeMediaFileFingerprint(largeFileB);
    const fpLargeBuf = computeBufferFingerprint(largeBuf);
    assert.ok(fpLargeA && fpLargeA.startsWith(`${largeSize}:`));
    assert.equal(fpLargeA, fpLargeB, 'Identical >32MB files must share sampled SHA-256 fingerprint');
    assert.equal(fpLargeA, fpLargeBuf, '>32MB buffer and file fingerprints must match');

    // URL / path resolver safety tests
    const resolvedFromApi = resolveLocalMediaPath(
      `/api/projects/${fakeSlug}/media/images/30_local.jpg?t=12345`,
      { projectDir: fakeProjectDir, projectSlug: fakeSlug, projectsRoot: fakeProjectsRoot }
    );
    assert.equal(resolvedFromApi, path.resolve(file30), '/api/projects/:slug/media/... must resolve to disk');
    assert.equal(
      resolveLocalMediaPath('https://images.pexels.com/photos/12345/photo.jpg', { projectDir: fakeProjectDir }),
      null,
      'External HTTPS URL must safely return null'
    );
    assert.equal(
      resolveLocalMediaPath('http://example.com/a.jpg', { projectDir: fakeProjectDir }),
      null,
      'External HTTP URL must safely return null'
    );
    assert.equal(
      resolveLocalMediaPath(`/api/projects/${fakeSlug}/media/../../etc/passwd`, {
        projectDir: fakeProjectDir,
        projectSlug: fakeSlug,
        projectsRoot: fakeProjectsRoot,
      }),
      null,
      'Path traversal in /api/projects/:slug/media must be blocked (return null)'
    );
    assert.equal(
      resolveLocalMediaPath('media/images/does_not_exist.jpg', { projectDir: fakeProjectDir }),
      null,
      'Missing file must safely return null'
    );
    console.log('✓ Test 1 geçti: mediaFingerprint önbellek, >32MB örneklemeli SHA-256 ve güvenli yol çözücü doğrulandı.');

    // -------------------------------------------------------------------------
    // TEST 2 (a): qualityAuditor.ts runLocalPreChecks catches 30_local.jpg vs 73_local.jpg (0 LLM)
    //             AND deduplicates when colliding by BOTH name and fingerprint
    // -------------------------------------------------------------------------
    const scenesWithDup: AuditTimelineScene[] = [
      {
        id: 'scene_12',
        orderNumber: 12,
        cleanTitle: 'Benzersiz Tablet Sahnesi',
        mediaType: 'stock_photo',
        filename: 'media/images/12_local.jpg',
      },
      {
        id: 'scene_30',
        orderNumber: 30,
        cleanTitle: 'T Biçimli Dikilitaş',
        mediaType: 'stock_photo',
        filename: 'media/images/30_local.jpg',
      },
      {
        id: 'scene_40',
        orderNumber: 40,
        cleanTitle: 'Aynı İsimli İlk Kabartma',
        mediaType: 'stock_photo',
        filename: 'media/images/shared_relief.jpg',
      },
      {
        id: 'scene_41',
        orderNumber: 41,
        cleanTitle: 'Aynı İsimli İkinci Kabartma',
        mediaType: 'stock_photo',
        filename: 'media/images/shared_relief.jpg',
      },
      {
        id: 'scene_73',
        orderNumber: 73,
        cleanTitle: 'Kopya Dikilitaş Sahnesi',
        mediaType: 'stock_photo',
        filename: 'media/images/73_local.jpg',
      },
    ];

    const preIssues = await runLocalPreChecks({
      projectDir: fakeProjectDir,
      scenes: scenesWithDup,
    });
    const dupIssues = preIssues.filter((i) => i.category === 'duplicate_media');
    assert.equal(
      dupIssues.length,
      2,
      `Expected exactly 2 duplicate_media issues (1 name+fp deduped for #41, 1 SHA-256 for #73), got ${dupIssues.length}: ${JSON.stringify(dupIssues.map((d) => d.message))}`
    );

    const scene73Dup = dupIssues.find((i) => i.orderNumber === 73);
    assert.ok(scene73Dup, 'Scene #73 (73_local.jpg) MUST be flagged as duplicate_media via SHA-256');
    const msg73 = scene73Dup.message || scene73Dup.evidence || '';
    assert.match(msg73, /Sahne #73/, 'Message must include duplicate scene number #73');
    assert.match(msg73, /Sahne #30/, 'Message must include original scene number #30');
    assert.match(msg73, /73_local\.jpg/, 'Message must include 73_local.jpg');
    assert.match(msg73, /30_local\.jpg/, 'Message must include 30_local.jpg');
    assert.match(msg73, /SHA-256/i, 'Message must explicitly state SHA-256 content-fingerprint match');

    const scene41Dups = dupIssues.filter((i) => i.orderNumber === 41);
    assert.equal(
      scene41Dups.length,
      1,
      'Same scene pair colliding by both filename AND SHA-256 MUST produce only 1 deduplicated issue'
    );
    console.log('✓ Test 2 (a) geçti: 30_local.jpg vs 73_local.jpg SHA-256 ile yakalandı ve isim+parmak izi tekilleştirildi.');

    // -------------------------------------------------------------------------
    // TEST 3 (b): Distinct content images -> 0 false positives
    // -------------------------------------------------------------------------
    const cleanFileA = path.join(projectImagesDir, '01_local.jpg');
    const cleanFileB = path.join(projectImagesDir, '02_local.jpg');
    fs.writeFileSync(cleanFileA, photoABytes);
    fs.writeFileSync(cleanFileB, photoBBytes);

    const distinctScenes: AuditTimelineScene[] = [
      {
        id: 's1',
        orderNumber: 1,
        cleanTitle: 'Farklı Görsel 1',
        mediaType: 'stock_photo',
        filename: 'media/images/01_local.jpg',
      },
      {
        id: 's2',
        orderNumber: 2,
        cleanTitle: 'Farklı Görsel 2',
        mediaType: 'stock_photo',
        filename: 'media/images/02_local.jpg',
      },
    ];
    const distinctIssues = await runLocalPreChecks({
      projectDir: fakeProjectDir,
      scenes: distinctScenes,
    });
    const distinctDupIssues = distinctIssues.filter((i) => i.category === 'duplicate_media');
    assert.equal(distinctDupIssues.length, 0, 'Distinct image contents must produce 0 duplicate_media false positives');
    console.log('✓ Test 3 (b) geçti: Farklı içerikli görsellerde 0 yanlış pozitif doğrulandı.');

    // -------------------------------------------------------------------------
    // TEST 4 (d): Missing files, animation scenes, external URLs -> 0 crashes, safe skip
    // -------------------------------------------------------------------------
    const customHtmlDir = path.join(fakeProjectDir, 'custom_html');
    fs.mkdirSync(customHtmlDir, { recursive: true });
    const identicalHtml = '<!DOCTYPE html><html><body><h1>Göbeklitepe Zaman Çizelgesi</h1></body></html>';
    fs.writeFileSync(path.join(customHtmlDir, 'scene_80.html'), identicalHtml, 'utf-8');
    fs.writeFileSync(path.join(customHtmlDir, 'scene_81.html'), identicalHtml, 'utf-8');

    const edgeCaseScenes: AuditTimelineScene[] = [
      {
        id: 'scene_missing_1',
        orderNumber: 80,
        cleanTitle: 'Animasyon 1',
        mediaType: 'motion_graphic',
        visualType: 'custom_html',
        customHtmlPath: 'custom_html/scene_80.html',
        motionSpec: { template: 'custom_html', customHtmlPath: 'custom_html/scene_80.html' },
      },
      {
        id: 'scene_missing_2',
        orderNumber: 81,
        cleanTitle: 'Animasyon 2',
        mediaType: 'motion_graphic',
        visualType: 'custom_html',
        customHtmlPath: 'custom_html/scene_81.html',
        motionSpec: { template: 'custom_html', customHtmlPath: 'custom_html/scene_81.html' },
      },
      {
        id: 'scene_missing_3',
        orderNumber: 82,
        cleanTitle: 'Eksik Dosya',
        mediaType: 'stock_photo',
        filename: 'media/images/missing_82.jpg',
      },
      {
        id: 'scene_remote_1',
        orderNumber: 83,
        cleanTitle: 'Harici URL 1',
        mediaType: 'stock_photo',
        filename: 'https://images.pexels.com/photos/10001/a.jpg',
      },
      {
        id: 'scene_remote_2',
        orderNumber: 84,
        cleanTitle: 'Harici URL 2',
        mediaType: 'stock_photo',
        filename: 'https://images.pexels.com/photos/10002/b.jpg',
      },
    ];
    const edgeIssues = await runLocalPreChecks({
      projectDir: fakeProjectDir,
      scenes: edgeCaseScenes,
    });
    const edgeDupIssues = edgeIssues.filter((i) => i.category === 'duplicate_media');
    assert.equal(
      edgeDupIssues.length,
      0,
      'Animation scenes, missing files, and distinct external URLs must not crash or trigger false duplicate_media'
    );
    console.log('✓ Test 4 (d) geçti: Eksik dosya, animasyon sahnesi ve harici URL durumları sıfır hatayla atlandı.');

    // -------------------------------------------------------------------------
    // TEST 5 (c): server.ts search duplicate filter + HTTP 409 lock + self-update allowed
    // -------------------------------------------------------------------------
    const timelinePath = path.join(fakeProjectDir, 'timeline.json');
    const serverTimeline = {
      projectSlug: fakeSlug,
      scenes: [
        {
          id: 'scene_30',
          orderNumber: 30,
          cleanTitle: 'Göbeklitepe Dikilitaş',
          // Notice: NO sourceId / NO sourceFile metadata — ONLY scene-prefixed `30_local.jpg`!
          filename: 'media/images/30_local.jpg',
        },
        {
          id: 'scene_73',
          orderNumber: 73,
          cleanTitle: 'Boş Sahne 73',
          filename: '',
        },
      ],
    };
    fs.writeFileSync(timelinePath, JSON.stringify(serverTimeline, null, 2), 'utf-8');

    const localArchive: LocalLibraryRecord[] = [
      {
        id: 'ml_archive_copy_of_30',
        filePath: archiveCopyOf30,
        filename: 'archive_gobeklitepe_pillar_original.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        cleanName: 'archive_gobeklitepe_pillar_original',
        titleTr: 'Göbeklitepe Taş Dikilitaş Gün Batımı',
        category: 'Antik_Mimari',
        era: 'Neolitik',
        originGuess: 'real',
        tagsTr: ['gobeklitepe', 'dikilitas', 'antik', 'tapinak'],
        tagsEn: ['gobeklitepe', 'pillar', 'ancient', 'temple'],
        descriptionTr: 'Göbeklitepe taş dikilitaş.',
        qualityDecision: 'keep',
      },
      {
        id: 'ml_archive_unique',
        filePath: archiveUnique,
        filename: 'archive_steppe_dawn_unique.jpg',
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        cleanName: 'archive_steppe_dawn_unique',
        titleTr: 'Göbeklitepe Bozkır Şafağı Benzersiz',
        category: 'Antik_Mimari',
        era: 'Neolitik',
        originGuess: 'real',
        tagsTr: ['gobeklitepe', 'bozkir', 'antik', 'tapinak'],
        tagsEn: ['gobeklitepe', 'steppe', 'ancient', 'temple'],
        descriptionTr: 'Anadolu bozkırında şafak vakti.',
        qualityDecision: 'keep',
      },
    ];

    // 5a. Search from Scene #73 must filter out archiveCopyOf30 via SHA-256 content fingerprint
    const searchFor73 = await searchStockCandidatesWithDedupAndPagination({
      mediaKind: 'image',
      query: 'gobeklitepe',
      page: 1,
      limit: 20,
      includeLocalLibrary: true,
      projectSlug: fakeSlug,
      sceneId: 'scene_73',
      projectsRootOverride: fakeProjectsRoot,
      localItemsOverride: localArchive,
      remoteFetcherOverride: async () => ({
        candidates: [],
        sourcesQueried: [],
        warnings: [],
        hasMore: false,
      }),
    });
    assert.equal(
      searchFor73.results.some((c) => c.id === 'ml_archive_copy_of_30'),
      false,
      'Search for Scene #73 MUST hide archive item whose SHA-256 matches Scene #30 (30_local.jpg)'
    );
    assert.equal(
      searchFor73.results.some((c) => c.id === 'ml_archive_unique'),
      true,
      'Search for Scene #73 MUST keep unique archive item'
    );
    assert.equal(searchFor73.filteredUsedCount, 1, 'Expected filteredUsedCount === 1');

    // 5b. Search from Scene #30 (self-edit) MUST allow Scene #30's own image
    const searchFor30 = await searchStockCandidatesWithDedupAndPagination({
      mediaKind: 'image',
      query: 'gobeklitepe',
      page: 1,
      limit: 20,
      includeLocalLibrary: true,
      projectSlug: fakeSlug,
      excludeSceneId: 'scene_30',
      projectsRootOverride: fakeProjectsRoot,
      localItemsOverride: localArchive,
      remoteFetcherOverride: async () => ({
        candidates: [],
        sourcesQueried: [],
        warnings: [],
        hasMore: false,
      }),
    });
    assert.equal(
      searchFor30.results.some((c) => c.id === 'ml_archive_copy_of_30'),
      true,
      'Self-edit on Scene #30 must NOT hide Scene #30 own media'
    );

    // 5c. HTTP 409 lock blocks assigning identical-content differently-named file to Scene #73
    const block73 = checkProjectDuplicateMediaForDownload({
      projectSlug: fakeSlug,
      downloadUrl: 'local://ml_archive_copy_of_30',
      source: 'local',
      candidateId: 'ml_archive_copy_of_30',
      filename: 'archive_gobeklitepe_pillar_original.jpg',
      excludeSceneId: 'scene_73',
      sceneOrderNumber: 73,
      projectsRootOverride: fakeProjectsRoot,
      localLibraryItemsOverride: localArchive,
    });
    assert.equal(block73.duplicate, true, 'Assigning identical-bytes archive photo to Scene #73 MUST be blocked');
    assert.equal(block73.error, 'DUPLICATE_MEDIA_IN_PROJECT');
    assert.equal(block73.usedInSceneNumber, 30, 'Must identify Scene #30 as existing owner');
    assert.equal(block73.matchedByFingerprint, true, 'Must report content-fingerprint match');
    assert.match(block73.message || '', /Sahne #30/);
    assert.match(block73.message || '', /SHA-256/i);

    // 5d. Direct filePath / contentFingerprint check for Scene #73 also blocked, self-update on Scene #30 ALLOWED
    const block73ByFp = checkProjectDuplicateMediaForDownload({
      projectSlug: fakeSlug,
      filename: '73_local.jpg',
      contentFingerprint: fpBufA || undefined,
      excludeSceneId: 'scene_73',
      sceneOrderNumber: 73,
      projectsRootOverride: fakeProjectsRoot,
      localLibraryItemsOverride: localArchive,
    });
    assert.equal(block73ByFp.duplicate, true, 'Upload/assign with identical SHA-256 bytes to Scene #73 MUST be blocked');
    assert.equal(block73ByFp.usedInSceneNumber, 30);

    const allowSelf30ById = checkProjectDuplicateMediaForDownload({
      projectSlug: fakeSlug,
      downloadUrl: 'local://ml_archive_copy_of_30',
      source: 'local',
      candidateId: 'ml_archive_copy_of_30',
      filename: '30_local.jpg',
      excludeSceneId: 'scene_30',
      sceneOrderNumber: 30,
      projectsRootOverride: fakeProjectsRoot,
      localLibraryItemsOverride: localArchive,
    });
    assert.equal(
      allowSelf30ById.duplicate,
      false,
      'Self-update on Scene #30 (by excludeSceneId) MUST be allowed'
    );

    const allowSelf30ByOrder = checkProjectDuplicateMediaForDownload({
      projectSlug: fakeSlug,
      filename: '30_local.jpg',
      contentFingerprint: fpBufA || undefined,
      sceneOrderNumber: 30,
      projectsRootOverride: fakeProjectsRoot,
      localLibraryItemsOverride: localArchive,
    });
    assert.equal(
      allowSelf30ByOrder.duplicate,
      false,
      'Self-update on Scene #30 (by sceneOrderNumber) MUST be allowed'
    );

    // 5e. End-to-end HTTP 409 / HTTP 200 verification on isolated Express app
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
        filePath: typeof b.filePath === 'string' ? b.filePath : undefined,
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

    const srv = await new Promise<ReturnType<typeof testApp.listen>>((resolve) => {
      const s = testApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = srv.address();
      assert.ok(addr && typeof addr === 'object');
      const base = `http://127.0.0.1:${addr.port}`;

      // Assigning duplicate content to Scene #73 -> HTTP 409
      const r409 = await fetch(`${base}/api/stock/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectSlug: fakeSlug,
          downloadUrl: 'local://ml_archive_copy_of_30',
          source: 'local',
          candidateId: 'ml_archive_copy_of_30',
          filename: '73_local.jpg',
          sceneId: 'scene_73',
          sceneOrderNumber: 73,
        }),
      });
      assert.equal(r409.status, 409, `Expected HTTP 409 for Scene #73 duplicate content, got ${r409.status}`);
      const p409 = (await r409.json()) as { usedInSceneNumber?: number; message?: string };
      assert.equal(p409.usedInSceneNumber, 30);
      assert.match(p409.message || '', /Sahne #30/);

      // Self-update on Scene #30 -> HTTP 200
      const r200 = await fetch(`${base}/api/stock/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectSlug: fakeSlug,
          downloadUrl: 'local://ml_archive_copy_of_30',
          source: 'local',
          candidateId: 'ml_archive_copy_of_30',
          filename: '30_local.jpg',
          sceneId: 'scene_30',
          sceneOrderNumber: 30,
        }),
      });
      assert.equal(r200.status, 200, `Expected HTTP 200 for Scene #30 self-update, got ${r200.status}`);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }

    // Verify collectProjectUsedMediaMap recorded fingerprint cleanly
    const usedMap = collectProjectUsedMediaMap({
      projectSlug: fakeSlug,
      projectsRootOverride: fakeProjectsRoot,
    });
    assert.ok(fp30First && usedMap.fingerprints.has(fp30First), 'Used media map must contain SHA-256 fingerprint');
    console.log('✓ Test 5 (c) geçti: server.ts arama filtresi, HTTP 409 içerik-parmak izi kilidi ve self-update izni doğrulandı.');

    // -------------------------------------------------------------------------
    // TEST 6: Offline User Guide v4.7.1 & 0-CDN Check
    // -------------------------------------------------------------------------
    const guidePath = path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
    const guideHtml = fs.readFileSync(guidePath, 'utf-8');
    assert.ok(guideHtml.includes('v4.7.1'), 'Guide must reflect v4.7.1');
    assert.ok(guideHtml.includes('SHA-256'), 'Guide must document SHA-256 content-fingerprint shield');
    assert.equal(
      /https?:\/\//i.test(guideHtml),
      false,
      'Offline guide must contain ZERO external http(s):// URLs'
    );
    console.log('✓ Test 6 geçti: Çevrimdışı kılavuz v4.7.1 + SHA-256 + 0-CDN doğrulandı.');

    console.log('\nALL v4.7.1 CONTENT-FINGERPRINT SHIELD TESTS PASSED (6/6 OK)');
  } finally {
    clearMediaFingerprintCache();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('v4.7.1 TEST FAILED:', err);
  process.exit(1);
});
