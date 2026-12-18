/**
 * Belgesel Stüdyosu v5.2.15 — Isolated 0-LLM Verification Suite:
 *  1. Archive Event-Loop Freeze Fix: Cached grouped visual similarity (`visual_fingerprints.cache.json`),
 *     redundant disk-read skip, `setImmediate` Event-Loop yielding, <300ms warm listing & AbortSignal.
 *  2. Dangling Turkish Conjunction Broken Name Detection (`Antik Çağ Çarşısı Ve`) & Transparent
 *     `cleanArchiveNames` `errorDetail` + collision-safe disk rename recovery.
 *  3. Vision-Verified Local Archive Curator (`curateLocalArchiveInBatches` + `verifySelectedArchiveMediaWithVision`):
 *     - Rich `descriptionTr` included in Stage 1 candidate prompts
 *     - Real pixel-level Vision gate for BOTH local images (`inlineData`) and real synthetic `.mp4` videos
 *       (`extractVideoMiddleFrameToBase64` in `os.tmpdir()`, zero temp leaks)
 *     - Rejects anachronistic candidates (`approved: false` / `score < 7`), falls back to next clean candidate
 *       or cleanly returns `selectedId: null` (`NONE` / AI Studio queue)
 *  4. Harness (`03_curator.md`), Abort/Error UI wiring & Offline Guide (`0 CDN`, `>= 9 <svg>`, `v4.8.2`, `(00:23)`, `v5.2.15`).
 *
 * Strictly isolated inside `os.tmpdir()`, 0 live LLM calls, Windows-compatible, cleaned up in `finally`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanArchiveNames,
  exportArchiveItemsCopyPack,
  listArchiveItems,
  replaceArchiveItemFile,
} from '../server/mediaArchiveManager.ts';
import { resolveFfmpegBinary } from '../server/qualityAuditor.ts';
import {
  detectBrokenArchiveName,
  sanitizeCleanTurkishTitle,
} from '../server/services/mediaIntakeClassifier.ts';
import {
  getVisualSimilarityComputeStats,
  resetVisualSimilarityGroupCache,
  VISUAL_FINGERPRINT_CACHE_VERSION,
  type VisualFingerprintEntry,
} from '../server/services/mediaVisualSimilarity.ts';
import {
  curateLocalArchiveInBatches,
  type LocalLibraryRecord,
} from '../server.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

/**
 * Generates a minimal valid 16:9 PNG buffer (320x180 or custom dimensions in IHDR)
 * so both `probeImageDimensionsSync` and `inlineData` Vision payloads see a real PNG header.
 */
function buildMinimalPngBuffer(width: number, height: number, seedByte: number): Buffer {
  // Valid 1x1 PNG base, patched with exact width/height in IHDR and deterministic trailing tEXt chunk
  // Or generate a real PNG with zlib — even simpler, use ffmpeg if needed, or craft valid PNG with zlib.
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const makeChunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    // Simple deterministic checksum (sufficient for header probe & mock Vision tests)
    const hash = crypto.createHash('sha256').update(typeBuf).update(data).digest();
    crcBuf.writeUInt32BE(hash.readUInt32BE(0), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };

  const payload = Buffer.from(`v5215_seed_${seedByte}_${width}x${height}`, 'utf8');
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('tEXt', payload),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeHexRgbConstant(r: number, g: number, b: number): string {
  const buf = Buffer.alloc(64 * 3);
  for (let i = 0; i < 64; i++) {
    buf[i * 3] = r;
    buf[i * 3 + 1] = g;
    buf[i * 3 + 2] = b;
  }
  return buf.toString('hex');
}

function makeDistinctHash64(index: number): string {
  // Spread bits widely across 64-bit space so distinct synthetic items never collide as visual twins
  const hash = crypto.createHash('sha256').update(`v5215_distinct_hash_${index}`).digest();
  return hash.subarray(0, 8).toString('hex');
}

function createSyntheticMp4(ffmpegBin: string, outPath: string, colorHex: string): void {
  execFileSync(
    ffmpegBin,
    [
      '-y',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      `color=c=${colorHex}:s=320x180:r=15:d=1.2`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outPath,
    ],
    { stdio: 'ignore', timeout: 25_000 }
  );
}

async function runTests(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v5215_'));
  let passed = 0;

  const ok = (name: string) => {
    passed += 1;
    console.log(`  ✓ [${passed}] ${name}`);
  };

  try {
    console.log('=== Belgesel Stüdyosu v5.2.15 — İzole 0-LLM Doğrulama Paketi ===');

    // -------------------------------------------------------------------------
    // TEST 1: Archive Event-Loop Yielding, Disk-Read Skip & Cached O(N^2) Skip
    // -------------------------------------------------------------------------
    {
      const perfRoot = path.join(tmpRoot, 'perf_archive');
      const catDir = path.join(perfRoot, 'Antik_Mimari');
      await fsp.mkdir(catDir, { recursive: true });

      const libraryRecords: Array<Record<string, unknown>> = [];
      const fpEntries: Record<string, VisualFingerprintEntry> = {};

      const ITEM_COUNT = 65;
      for (let i = 0; i < ITEM_COUNT; i++) {
        const filename = `antik_sutun_sahne_${String(i + 1).padStart(3, '0')}.png`;
        const absPath = path.join(catDir, filename);
        const relPath = `Antik_Mimari/${filename}`;
        const buf = buildMinimalPngBuffer(1920, 1080, i + 1);
        await fsp.writeFile(absPath, buf);
        const st = await fsp.stat(absPath);
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

        libraryRecords.push({
          id: `perf_item_${i + 1}`,
          filePath: relPath,
          filename,
          mediaKind: 'image',
          width: 1920,
          height: 1080,
          sizeBytes: st.size,
          sha256,
          category: 'Antik_Mimari',
          era: 'Antik Çağ',
          titleTr: `Antik Taş Sütun Avlusu ${i + 1}`,
          descriptionTr: `Gün batımında antik taş sütunlar ve mermer avlu görünümü (${i + 1}).`,
          tagsTr: ['antik', 'sütun', 'mimari'],
          tagsEn: ['ancient', 'columns'],
        });

        // Make items 0 and 1 identical visual twins; rest completely distinct
        const isTwin = i === 0 || i === 1;
        const hHash = isTwin ? 'a5a5a5a5a5a5a5a5' : makeDistinctHash64(i * 2 + 10);
        const vHash = isTwin ? '5a5a5a5a5a5a5a5a' : makeDistinctHash64(i * 2 + 11);
        const rgb = isTwin
          ? makeHexRgbConstant(180, 140, 100)
          : makeHexRgbConstant((i * 37) % 255, (i * 73) % 255, (i * 113) % 255);

        fpEntries[relPath.toLowerCase()] = {
          relPath,
          mediaKind: 'image',
          sizeBytes: st.size,
          mtimeMs: Math.round(st.mtimeMs),
          fullDHash: hHash,
          fullVDHash: vHash,
          fullRgbHex: rgb,
          centerDHash: hHash,
          centerVDHash: vHash,
          centerRgbHex: rgb,
          centerRectDHash: hHash,
          centerRectVDHash: vHash,
          centerRectRgbHex: rgb,
          computedAt: new Date().toISOString(),
        };
      }

      const localLibPath = path.join(perfRoot, 'local_library.json');
      await fsp.writeFile(localLibPath, JSON.stringify({ items: libraryRecords }, null, 2), 'utf8');

      const fpCachePath = path.join(perfRoot, 'visual_fingerprints.cache.json');
      await fsp.writeFile(
        fpCachePath,
        JSON.stringify(
          {
            schemaVersion: VISUAL_FINGERPRINT_CACHE_VERSION,
            updatedAt: new Date().toISOString(),
            entries: fpEntries,
            dismissedPairs: [],
          },
          null,
          2
        ),
        'utf8'
      );

      resetVisualSimilarityGroupCache();
      let yieldCount = 0;
      const firstRes = await listArchiveItems({
        mediaLibraryRoot: perfRoot,
        localLibraryJsonPath: localLibPath,
        onEventLoopYield: () => {
          yieldCount += 1;
        },
      });

      assert.equal(firstRes.items.length, ITEM_COUNT, 'All 65 synthetic archive items must be listed');
      assert.ok(
        yieldCount >= 2,
        `Event Loop must yield periodically on 65 items (actual yields=${yieldCount})`
      );
      assert.equal(
        firstRes.stats.visualSimilarGroups,
        1,
        'Synthetic twin pair (item 0 & item 1) should form exactly 1 visual twin group'
      );
      assert.ok(
        firstRes.items[0].descriptionTr && firstRes.items[0].descriptionTr.includes('mermer avlu'),
        'listArchiveItems must preserve rich descriptionTr'
      );

      const statsAfterFirst = getVisualSimilarityComputeStats();
      assert.equal(
        statsAfterFirst.recomputations,
        1,
        'First scan without cachedGroups should compute O(N^2) once and persist cache'
      );

      // Verify cachedGroups/cachedAnnotations/cachedFingerprint were persisted to disk
      const persistedCache = JSON.parse(await fsp.readFile(fpCachePath, 'utf8')) as {
        cachedFingerprint?: string;
        cachedGroups?: unknown[];
        cachedAnnotations?: Record<string, unknown>;
      };
      assert.ok(persistedCache.cachedFingerprint, 'cachedFingerprint must be written to disk cache');
      assert.equal(
        persistedCache.cachedGroups?.length,
        1,
        'cachedGroups must be written to visual_fingerprints.cache.json'
      );

      // Warm second call: MUST hit cache (0 O(N^2) recomputations) and finish < 300ms
      const t0 = Date.now();
      const secondRes = await listArchiveItems({
        mediaLibraryRoot: perfRoot,
        localLibraryJsonPath: localLibPath,
      });
      const elapsedMs = Date.now() - t0;
      const statsAfterSecond = getVisualSimilarityComputeStats();

      assert.equal(secondRes.items.length, ITEM_COUNT);
      assert.equal(
        statsAfterSecond.recomputations,
        statsAfterFirst.recomputations,
        'Warm listArchiveItems MUST NOT re-run O(N^2) visual clustering when cache is unchanged'
      );
      assert.ok(
        statsAfterSecond.cacheHits > statsAfterFirst.cacheHits,
        'Warm listArchiveItems must record a visual similarity cache hit'
      );
      assert.ok(
        elapsedMs < 300,
        `Warm cached listArchiveItems must complete under 300ms (actual=${elapsedMs}ms)`
      );

      // Even after clearing in-memory cache, disk cachedGroups must still prevent O(N^2) recomputation!
      resetVisualSimilarityGroupCache();
      const thirdRes = await listArchiveItems({
        mediaLibraryRoot: perfRoot,
        localLibraryJsonPath: localLibPath,
      });
      const statsAfterThird = getVisualSimilarityComputeStats();
      assert.equal(thirdRes.stats.visualSimilarGroups, 1);
      assert.equal(
        statsAfterThird.recomputations,
        0,
        'Disk-persisted cachedGroups must prevent O(N^2) recomputation even after memory cache reset'
      );
      assert.ok(statsAfterThird.cacheHits >= 1, 'Disk cache hit must be counted');

      // AbortSignal cancellation check
      const preAborted = new AbortController();
      preAborted.abort();
      await assert.rejects(
        () =>
          listArchiveItems({
            mediaLibraryRoot: perfRoot,
            localLibraryJsonPath: localLibPath,
            signal: preAborted.signal,
          }),
        (err: unknown) => (err as { name?: string })?.name === 'AbortError',
        'Pre-aborted signal must immediately abort listArchiveItems with AbortError'
      );

      ok(
        `Archive perf & Event Loop: ${ITEM_COUNT} öğede yield=${yieldCount}, warm list=${elapsedMs}ms (<300ms), 0 O(N^2) yeniden hesaplama, AbortError doğrulandı`
      );
    }

    // -------------------------------------------------------------------------
    // TEST 2: Dangling Turkish Conjunction Broken Name & Transparent Error Detail
    // -------------------------------------------------------------------------
    {
      const danglingCases = [
        { titleTr: 'Antik Çağ Çarşısı Ve', filename: 'antik_cag_carsisi_ve.png' },
        { titleTr: 'Taş Tapınak İle', filename: 'tas_tapinak_ile.png' },
        { titleTr: 'Kraliyet Sarayı Veya', filename: 'kraliyet_sarayi_veya.png' },
        { titleTr: 'Savaşçı Zırhı İçin', filename: 'savasci_zirhi_icin.png' },
        { titleTr: 'Güneş Batımı Gibi', filename: 'gunes_batimi_gibi.png' },
        { titleTr: 'Kaya Dağ Üzerinde', filename: 'kaya_dag_uzerinde.png' },
        { titleTr: 'Tarihi Avlu İçinde', filename: 'tarihi_avlu_icinde.png' },
        { titleTr: 'Büyük Kapı Önünde', filename: 'buyuk_kapi_onunde.png' },
        { titleTr: 'Antik Kemer Altında', filename: 'antik_kemer_altinda.png' },
      ];

      for (const tc of danglingCases) {
        const res = detectBrokenArchiveName(tc);
        assert.equal(
          res.isBroken,
          true,
          `"${tc.titleTr}" must be detected as bad_name`
        );
        assert.ok(
          res.reasons.some((r) => r.toLowerCase().includes('yarım') || r.toLowerCase().includes('bağlaç')),
          `"${tc.titleTr}" bad_name reason should mention dangling conjunction/preposition (got: ${res.reasons.join(', ')})`
        );
      }

      assert.equal(
        detectBrokenArchiveName({
          titleTr: 'Antik Çağ Çarşısı',
          filename: 'antik_cag_carsisi.png',
        }).isBroken,
        false,
        'Clean Turkish title must NOT be marked bad_name'
      );

      assert.equal(
        sanitizeCleanTurkishTitle('Antik Çağ Çarşısı Ve'),
        'Antik Çağ Çarşısı',
        'sanitizeCleanTurkishTitle must strip dangling trailing "Ve"'
      );
      assert.equal(
        sanitizeCleanTurkishTitle('Taş Tapınak Üzerinde'),
        'Taş Tapınak',
        'sanitizeCleanTurkishTitle must strip dangling trailing "Üzerinde"'
      );

      // Test cleanArchiveNames with (a) broken trailing conjunction + colliding target filename, and (b) missing ID
      const nameRoot = path.join(tmpRoot, 'names_archive');
      const catDir = path.join(nameRoot, 'Antik_Mimari');
      await fsp.mkdir(catDir, { recursive: true });

      const brokenFile = path.join(catDir, 'antik_cag_carsisi_ve.png');
      const collidingFile = path.join(catDir, 'antik_cag_carsisi.png');
      const brokenBuf = buildMinimalPngBuffer(1920, 1080, 91);
      const collideBuf = buildMinimalPngBuffer(1920, 1080, 92);
      await fsp.writeFile(brokenFile, brokenBuf);
      await fsp.writeFile(collidingFile, collideBuf);

      const localLibPath = path.join(nameRoot, 'local_library.json');
      await fsp.writeFile(
        localLibPath,
        JSON.stringify(
          {
            items: [
              {
                id: 'item_dangling_ve',
                filePath: 'Antik_Mimari/antik_cag_carsisi_ve.png',
                filename: 'antik_cag_carsisi_ve.png',
                mediaKind: 'image',
                width: 1920,
                height: 1080,
                category: 'Antik_Mimari',
                era: 'Antik Çağ',
                titleTr: 'Antik Çağ Çarşısı Ve',
                tagsTr: ['antik', 'çarşı'],
                tagsEn: ['ancient', 'market'],
              },
              {
                id: 'item_existing_clean',
                filePath: 'Antik_Mimari/antik_cag_carsisi.png',
                filename: 'antik_cag_carsisi.png',
                mediaKind: 'image',
                width: 1920,
                height: 1080,
                category: 'Antik_Mimari',
                era: 'Antik Çağ',
                titleTr: 'Antik Çağ Çarşısı',
                tagsTr: ['antik', 'çarşı'],
                tagsEn: ['ancient', 'market'],
              },
            ],
          },
          null,
          2
        ),
        'utf8'
      );

      const cleanRes = await cleanArchiveNames({
        mediaLibraryRoot: nameRoot,
        localLibraryJsonPath: localLibPath,
        ids: ['item_dangling_ve', 'nonexistent_id_v5215'],
        apply: true,
        renameDiskFile: true,
      });

      assert.equal(cleanRes.appliedCount, 1, 'Broken trailing-conjunction item must be cleaned');
      assert.equal(cleanRes.applied.length, 1);
      assert.equal(
        cleanRes.applied[0].titleTr,
        'Antik Çağ Çarşısı',
        'Cleaned titleTr must strip dangling "Ve"'
      );
      assert.notEqual(
        cleanRes.applied[0].newFilename,
        'antik_cag_carsisi.png',
        'Collision with existing antik_cag_carsisi.png must produce a unique suffix (_2/_02) instead of failing'
      );
      assert.ok(
        fs.existsSync(path.join(catDir, cleanRes.applied[0].newFilename)),
        'Renamed collision-safe file must exist on disk'
      );
      assert.ok(
        fs.existsSync(collidingFile),
        'Original colliding file must remain untouched'
      );

      assert.equal(cleanRes.errors.length, 1, 'Missing ID must be reported in errors');
      assert.equal(cleanRes.errors[0].id, 'nonexistent_id_v5215');
      assert.ok(
        cleanRes.errors[0].errorDetail && cleanRes.errors[0].errorDetail.includes('nonexistent_id_v5215'),
        'errors[0].errorDetail must contain transparent diagnostic detail'
      );
      const missingResultRow = cleanRes.results.find((r) => r.id === 'nonexistent_id_v5215');
      assert.ok(
        missingResultRow && !missingResultRow.ok && missingResultRow.errorDetail,
        'results[] must transparently include per-item errorDetail for failures'
      );

      ok(
        `Yarım bağlaç ("Antik Çağ Çarşısı Ve" + 8 varyant) bad_name yakalandı, çakışma-güvenli rename (${cleanRes.applied[0].newFilename}) ve şeffaf errorDetail doğrulandı`
      );
    }

    // -------------------------------------------------------------------------
    // TEST 3: Vision-Verified Local Archive Curator (Image + Real Synthetic MP4)
    // -------------------------------------------------------------------------
    {
      const visionDir = path.join(tmpRoot, 'vision_curator_media');
      await fsp.mkdir(visionDir, { recursive: true });

      const imgBadPath = path.join(visionDir, 'kenan_sunak_modern_saat.png');
      const imgGoodPath = path.join(visionDir, 'kenan_tas_tapinak_temiz.png');
      const vidBad1Path = path.join(visionDir, 'dogu_akdeniz_firtina_bulutlari.mp4');
      const vidBad2Path = path.join(visionDir, 'levant_kiyisi_kara_bulut_denizi.mp4');

      await fsp.writeFile(imgBadPath, buildMinimalPngBuffer(1920, 1080, 201));
      await fsp.writeFile(imgGoodPath, buildMinimalPngBuffer(1920, 1080, 202));

      const ffmpegBin = resolveFfmpegBinary();
      createSyntheticMp4(ffmpegBin, vidBad1Path, '0x224466');
      createSyntheticMp4(ffmpegBin, vidBad2Path, '0x664422');

      const archiveRecords: LocalLibraryRecord[] = [
        {
          id: 'img_bad_watch',
          filePath: imgBadPath,
          filename: 'kenan_sunak_modern_saat.png',
          mediaKind: 'image',
          width: 1920,
          height: 1080,
          orientation: 'landscape',
          cleanName: 'kenan_sunak_modern_saat',
          titleTr: 'Antik Kenan Taş Sunak ve Buhur',
          category: 'Antik_Mimari',
          era: 'Antik Çağ',
          originGuess: 'local',
          tagsEn: ['canaan', 'altar', 'stone', 'temple'],
          tagsTr: ['kenan', 'sunak', 'tapınak', 'buhur', 'antik'],
          descriptionTr:
            'Kireçtaşı antik sunak, yanan buhur dumanı ve gölgeli taş sütunlar arasında ritüel avlusu.',
          qualityDecision: 'keep',
        },
        {
          id: 'img_good_temple',
          filePath: imgGoodPath,
          filename: 'kenan_tas_tapinak_temiz.png',
          mediaKind: 'image',
          width: 1920,
          height: 1080,
          orientation: 'landscape',
          cleanName: 'kenan_tas_tapinak_temiz',
          titleTr: 'Ugarit Antik Taş Tapınak Avlusu',
          category: 'Antik_Mimari',
          era: 'Antik Çağ',
          originGuess: 'local',
          tagsEn: ['ugarit', 'temple', 'canaan', 'altar'],
          tagsTr: ['ugarit', 'tapınak', 'kenan', 'sunak', 'antik'],
          descriptionTr:
            'Gün batımında antik Kenan kireçtaşı tapınağı, geniş taş avlu ve meşale ışığı altında yükselen duvarlar.',
          qualityDecision: 'keep',
        },
        {
          id: 'vid_bad_1',
          filePath: vidBad1Path,
          filename: 'dogu_akdeniz_firtina_bulutlari.mp4',
          mediaKind: 'video',
          width: 320,
          height: 180,
          orientation: 'landscape',
          durationSec: 1.2,
          cleanName: 'dogu_akdeniz_firtina_bulutlari',
          titleTr: 'Doğu Akdeniz Fırtına Bulutları',
          category: 'Doga_ve_Manzara',
          era: 'Antik Çağ',
          originGuess: 'local',
          tagsEn: ['storm', 'clouds', 'levant', 'video'],
          tagsTr: ['fırtına', 'bulutlar', 'akdeniz', 'baal'],
          descriptionTr:
            'Doğu Akdeniz kıyısı üzerinde toplanan karanlık fırtına bulutları ve dalgalı deniz.',
          qualityDecision: 'keep',
        },
        {
          id: 'vid_bad_2',
          filePath: vidBad2Path,
          filename: 'levant_kiyisi_kara_bulut_denizi.mp4',
          mediaKind: 'video',
          width: 320,
          height: 180,
          orientation: 'landscape',
          durationSec: 1.2,
          cleanName: 'levant_kiyisi_kara_bulut_denizi',
          titleTr: 'Levant Kıyısı Kara Bulutlu Deniz',
          category: 'Doga_ve_Manzara',
          era: 'Antik Çağ',
          originGuess: 'local',
          tagsEn: ['storm', 'clouds', 'sea', 'video'],
          tagsTr: ['fırtına', 'bulutlar', 'deniz', 'baal'],
          descriptionTr:
            'Uzak dağ siluetleri üzerinde hareket eden yoğun gri fırtına bulutları.',
          qualityDecision: 'keep',
        },
      ];

      const stage1Prompts: string[] = [];
      const visionCalls: Array<{
        candidateHint: string;
        mimeType: string;
        base64Len: number;
      }> = [];

      const tmpBeforeVideoFrames = new Set(
        fs.readdirSync(os.tmpdir()).filter((f) => f.includes('belgesel_intake_vframe'))
      );

      const mockTextInvoker = async (req: {
        contents: unknown;
        systemInstruction: string;
        responseSchema?: unknown;
        label: string;
        expectJsonArray?: boolean;
      }) => {
        const promptText = String(req.contents || '');
        stage1Prompts.push(promptText);
        // Pick both candidates in order so Stage 2 Vision gate can reject #1 and test fallback
        return {
          text: JSON.stringify([
            {
              sceneId: 'scene_img_1',
              selectedId: 'img_bad_watch',
              approvedIds: ['img_bad_watch', 'img_good_temple'],
              score: 9,
              reason: 'Metin olarak Kenan sunağına çok uygun',
            },
            {
              sceneId: 'scene_vid_1',
              selectedId: 'vid_bad_1',
              approvedIds: ['vid_bad_1', 'vid_bad_2'],
              score: 8,
              reason: 'Fırtına sahnesine metin olarak uygun',
            },
          ]),
          modelUsed: 'mock-text-curator',
        };
      };

      const mockVisionInvoker = async (req: {
        contents: unknown;
        systemInstruction: string;
        responseSchema?: unknown;
        label: string;
        expectJsonArray?: boolean;
      }) => {
        const contentsArr = Array.isArray(req.contents) ? req.contents : [];
        const parts = Array.isArray((contentsArr[0] as { parts?: unknown[] })?.parts)
          ? ((contentsArr[0] as { parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> }).parts)
          : [];
        const textPart = parts.find((p) => typeof p.text === 'string')?.text || '';
        const inlinePart = parts.find((p) => p.inlineData)?.inlineData;

        assert.ok(inlinePart, 'visionInvoker MUST receive inlineData image/frame pixels');
        assert.ok(
          inlinePart.data && inlinePart.data.length > 20,
          'visionInvoker inlineData base64 must be non-empty'
        );
        assert.ok(
          req.systemInstruction.includes('İKONOGRAFİ') || req.systemInstruction.includes('İkonografi'),
          'Vision verification systemInstruction must include Iconography rules'
        );

        visionCalls.push({
          candidateHint: textPart,
          mimeType: inlinePart.mimeType,
          base64Len: inlinePart.data.length,
        });

        if (textPart.includes('img_bad_watch')) {
          return {
            text: JSON.stringify({
              approved: false,
              score: 2,
              anachronismFound: true,
              reason: 'Modern kol saati / anakronizm var, RED',
            }),
            modelUsed: 'mock-vision-curator',
          };
        }
        if (textPart.includes('img_good_temple')) {
          return {
            text: JSON.stringify({
              approved: true,
              score: 9,
              anachronismFound: false,
              reason: 'Antik Kenan taş tapınağı tarihsel olarak temiz ve sahneye tam uyumlu.',
            }),
            modelUsed: 'mock-vision-curator',
          };
        }
        // Reject BOTH video candidates to verify clean fallback to NONE (AI Studio queue)
        return {
          text: JSON.stringify({
            approved: false,
            score: 3,
            anachronismFound: true,
            reason: 'Video orta karesinde modern anakronizm tespit edildi, RED',
          }),
          modelUsed: 'mock-vision-curator',
        };
      };

      const usedArchiveIds = new Set<string>();
      const curated = await curateLocalArchiveInBatches({
        scenes: [
          {
            sceneId: 'scene_img_1',
            orderNumber: 1,
            title: 'Ugarit Tapınağı ve Kenan Sunağı',
            era: 'Antik Çağ',
            matchedExcerpt: 'Ugarit tapınağının kireçtaşı sunağında buhur tüterdi.',
            mediaType: 'stock_image',
            mediaKind: 'image',
            queries: ['kenan sunak tapınak'],
            imagePrompt: 'Ancient Canaanite limestone temple altar at dusk, realistic documentary',
          },
          {
            sceneId: 'scene_vid_1',
            orderNumber: 2,
            title: 'Doğu Akdeniz Fırtına Bulutları',
            era: 'Antik Çağ',
            matchedExcerpt: 'Baal fırtına ve yağmurun efendisi olarak anılırdı.',
            mediaType: 'stock_video',
            mediaKind: 'video',
            queries: ['doğu akdeniz fırtına bulutları'],
            imagePrompt: 'Dark storm clouds gathering over ancient Levantine coast',
          },
        ],
        archiveItems: archiveRecords,
        usedArchiveIds,
        llmInvoker: mockTextInvoker,
        visionInvoker: mockVisionInvoker,
        verifyWithVision: true,
        eraAnchor: 'Geç Tunç Çağı Kenan / Ugarit (MÖ 1400-1200)',
        batchSize: 4,
      });

      // 1) descriptionTr MUST appear in Stage 1 candidate prompt
      const combinedStage1 = stage1Prompts.join('\n');
      assert.ok(
        combinedStage1.includes('tasvir="Kireçtaşı antik sunak') &&
          combinedStage1.includes('tasvir="Doğu Akdeniz kıyısı'),
        'Stage 1 curator prompt must include rich descriptionTr (tasvir="...") for both image and video candidates'
      );

      // 2) Vision gate called for BOTH images AND real synthetic videos (middle frame extracted!)
      assert.ok(
        visionCalls.some((c) => c.candidateHint.includes('img_bad_watch') && c.mimeType === 'image/png'),
        'visionInvoker must inspect img_bad_watch via PNG inlineData'
      );
      assert.ok(
        visionCalls.some((c) => c.candidateHint.includes('img_good_temple') && c.mimeType === 'image/png'),
        'visionInvoker must inspect fallback img_good_temple via PNG inlineData'
      );
      assert.ok(
        visionCalls.some(
          (c) =>
            c.candidateHint.includes('vid_bad_1') &&
            (c.mimeType === 'image/jpeg' || c.mimeType === 'image/png')
        ),
        'visionInvoker must inspect real synthetic MP4 vid_bad_1 via extracted middle frame inlineData'
      );
      assert.ok(
        visionCalls.some(
          (c) =>
            c.candidateHint.includes('vid_bad_2') &&
            (c.mimeType === 'image/jpeg' || c.mimeType === 'image/png')
        ),
        'visionInvoker must inspect fallback synthetic MP4 vid_bad_2 via extracted middle frame inlineData'
      );

      // 3) Image scene: img_bad_watch rejected -> fallback to img_good_temple!
      const imgDecision = curated.decisions.get('scene_img_1');
      assert.ok(imgDecision, 'Image scene decision must exist');
      assert.equal(
        imgDecision.selectedId,
        'img_good_temple',
        'Image scene must reject img_bad_watch and fall back to Vision-approved img_good_temple'
      );
      assert.equal(imgDecision.visionVerified, true);
      assert.equal(imgDecision.visionScore, 9);
      assert.ok(
        imgDecision.visionRejectedIds?.includes('img_bad_watch'),
        'visionRejectedIds must record rejected img_bad_watch'
      );
      assert.equal(usedArchiveIds.has('img_good_temple'), true);
      assert.equal(usedArchiveIds.has('img_bad_watch'), false);

      // 4) Video scene: all video candidates rejected -> cleanly fall back to NONE (null)
      const vidDecision = curated.decisions.get('scene_vid_1');
      assert.ok(vidDecision, 'Video scene decision must exist');
      assert.equal(
        vidDecision.selectedId,
        null,
        'Video scene where all candidates fail Vision must cleanly fall back to NONE (selectedId: null)'
      );
      assert.equal(vidDecision.visionVerified, true);
      assert.ok(
        vidDecision.visionRejectedIds?.includes('vid_bad_1') &&
          vidDecision.visionRejectedIds?.includes('vid_bad_2'),
        'Video scene visionRejectedIds must contain both rejected videos'
      );

      // 5) Verify zero leaked temp video frame files in os.tmpdir()
      const tmpAfterVideoFrames = fs
        .readdirSync(os.tmpdir())
        .filter((f) => f.includes('belgesel_intake_vframe'));
      const leaked = tmpAfterVideoFrames.filter((f) => !tmpBeforeVideoFrames.has(f));
      assert.equal(
        leaked.length,
        0,
        `extractVideoMiddleFrameToBase64 must clean up all temp frame files (leaked: ${leaked.join(', ')})`
      );

      ok(
        `Vision Küratör (0 canlı API): descriptionTr promptta, PNG + gerçek sentetik MP4 orta kare Vision'a gitti, anakronizm reddi -> yedek aday / NONE fallback & 0 temp sızıntısı doğrulandı`
      );
    }

    // -------------------------------------------------------------------------
    // TEST 4: Harness, Abort/UI Wiring & Offline Guide Invariants
    // -------------------------------------------------------------------------
    {
      const curatorHarness = await fsp.readFile(
        path.join(WORKSPACE_ROOT, 'harnesses', '03_curator.md'),
        'utf8'
      );
      assert.ok(curatorHarness.includes('v5.2.15'), '03_curator.md must reflect v5.2.15');
      assert.ok(
        curatorHarness.includes('descriptionTr') &&
          curatorHarness.includes('verifySelectedArchiveMediaWithVision') &&
          curatorHarness.includes('extractVideoMiddleFrameToBase64'),
        '03_curator.md must enforce descriptionTr and real pixel Vision check for images & video middle frames'
      );

      const drawerSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'StockMediaPickerDrawer.tsx'),
        'utf8'
      );
      assert.ok(
        drawerSrc.includes('archiveLoadAbortRef') &&
          drawerSrc.includes('errorDetail') &&
          drawerSrc.includes('anında durduruldu') &&
          drawerSrc.includes('object-contain') &&
          drawerSrc.includes('16:9 Değiştir'),
        'StockMediaPickerDrawer.tsx must include archiveLoadAbortRef, instant Durdur idle reset, errorDetail surfacing, object-contain, and 16:9 Değiştir'
      );

      const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');
      assert.ok(
        serverSrc.includes('attachRequestDisconnectAbort') &&
          serverSrc.includes('inFlightArchiveListPromises') &&
          serverSrc.includes('verifySelectedArchiveMediaWithVision') &&
          serverSrc.includes('/api/archive/items/:id/replace-file'),
        'server.ts must wire disconnect abort propagation, in-flight archive list deduplication, Vision curator verification, and replace-file route'
      );

      const guideHtml = await fsp.readFile(
        path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf8'
      );
      const externalCdnMatches = guideHtml.match(/https?:\/\/(?:cdn\.|unpkg\.com|cdnjs\.|fonts\.googleapis\.com|fonts\.gstatic\.com)/gi) || [];
      assert.equal(externalCdnMatches.length, 0, 'Offline guide must contain 0 external CDN links');
      const inlineSvgCount = (guideHtml.match(/<svg[\s>]/gi) || []).length;
      assert.ok(inlineSvgCount >= 9, `Offline guide must preserve >= 9 inline <svg> maps (found=${inlineSvgCount})`);
      assert.ok(guideHtml.includes('v4.8.2'), 'Offline guide must preserve v4.8.2 reference');
      assert.ok(guideHtml.includes('(00:23)'), 'Offline guide must preserve (00:23) reference');
      assert.ok(guideHtml.includes('v5.2.15'), 'Offline guide must include v5.2.15 highlights & changelog');
      assert.ok(guideHtml.includes('16:9 Değiştir'), 'Offline guide must document 16:9 Değiştir hotfix');

      ok(
        `Harness (03_curator.md), Durdur/errorDetail/16:9 Değiştir UI & Kılavuz (0 CDN, ${inlineSvgCount} inline <svg>, v4.8.2, (00:23), v5.2.15) doğrulandı`
      );
    }

    // -------------------------------------------------------------------------
    // TEST 5 (v5.2.15-hotfix): Stale sizeBytes/width/height Auto-Refresh,
    // Strict non_16_9 Filter (1217x684 low_res excluded) & Root-Jailed replaceArchiveItemFile
    // -------------------------------------------------------------------------
    {
      const hotfixRoot = path.join(tmpRoot, 'hotfix_16_9_archive');
      const catDir = path.join(hotfixRoot, 'Antik_Mimari');
      await fsp.mkdir(catDir, { recursive: true });

      // File A: Disk overwritten with REAL 16:9 (2688x1512) PNG, while local_library.json still has STALE 4:3 (1184x864) + old sizeBytes!
      const overwrittenPath = path.join(catDir, 'antik_tapinak_overwritten.png');
      const fresh169Buf = Buffer.concat([
        buildMinimalPngBuffer(2688, 1512, 501),
        Buffer.alloc(2048, 0x42), // make sizeBytes clearly different from stale record
      ]);
      await fsp.writeFile(overwrittenPath, fresh169Buf);
      const fresh169Stat = await fsp.stat(overwrittenPath);

      // File B: Real 16:9 (1217x684, aspect 1.779) that is ONLY low_res — MUST NOT enter non_16_9!
      const lowRes169Path = path.join(catDir, 'antik_duvar_1217x684.png');
      const lowRes169Buf = buildMinimalPngBuffer(1217, 684, 502);
      await fsp.writeFile(lowRes169Path, lowRes169Buf);
      const lowRes169Stat = await fsp.stat(lowRes169Path);

      // File C: Genuine 4:3 (1184x864) image — MUST be the ONLY non_16_9 item!
      const real43Path = path.join(catDir, 'antik_avlu_4x3.png');
      const real43Buf = buildMinimalPngBuffer(1184, 864, 503);
      await fsp.writeFile(real43Path, real43Buf);
      const real43Stat = await fsp.stat(real43Path);

      const localLibPath = path.join(hotfixRoot, 'local_library.json');
      await fsp.writeFile(
        localLibPath,
        JSON.stringify(
          {
            version: 1,
            items: [
              {
                id: 'item_overwritten_nano',
                filePath: 'Antik_Mimari/antik_tapinak_overwritten.png',
                filename: 'antik_tapinak_overwritten.png',
                mediaKind: 'image',
                // Deliberately stale 4:3 dimensions & old sizeBytes & old sha256
                width: 1184,
                height: 864,
                sizeBytes: 999,
                sha256: '0000000000000000000000000000000000000000000000000000000000000000',
                category: 'Antik_Mimari',
                era: 'Antik Çağ',
                titleTr: 'Antik Tapınak Girişi',
                descriptionTr: 'Taş merdivenli antik tapınak girişi.',
                tagsTr: ['tapınak', 'antik'],
                tagsEn: ['temple'],
              },
              {
                id: 'item_lowres_16_9',
                filePath: 'Antik_Mimari/antik_duvar_1217x684.png',
                filename: 'antik_duvar_1217x684.png',
                mediaKind: 'image',
                width: 1217,
                height: 684,
                sizeBytes: lowRes169Stat.size,
                sha256: crypto.createHash('sha256').update(lowRes169Buf).digest('hex'),
                category: 'Antik_Mimari',
                era: 'Antik Çağ',
                titleTr: 'Antik Taş Duvar',
                tagsTr: ['duvar'],
                tagsEn: ['wall'],
              },
              {
                id: 'item_real_4_3',
                filePath: 'Antik_Mimari/antik_avlu_4x3.png',
                filename: 'antik_avlu_4x3.png',
                mediaKind: 'image',
                width: 1184,
                height: 864,
                sizeBytes: real43Stat.size,
                sha256: crypto.createHash('sha256').update(real43Buf).digest('hex'),
                category: 'Antik_Mimari',
                era: 'Antik Çağ',
                titleTr: 'Antik Mermer Avlu',
                descriptionTr: 'Sütunlu antik mermer avlu görünümü.',
                tagsTr: ['avlu', 'mermer'],
                tagsEn: ['courtyard'],
              },
            ],
          },
          null,
          2
        ),
        'utf8'
      );

      // 1) Stale 4:3 record MUST auto-refresh to 2688x1512 (16:9), drop non_16_9, and heal local_library.json!
      const allListed = await listArchiveItems({
        mediaLibraryRoot: hotfixRoot,
        localLibraryJsonPath: localLibPath,
      });

      const healedItem = allListed.items.find((it) => it.id === 'item_overwritten_nano');
      assert.ok(healedItem, 'Overwritten archive item must exist');
      assert.equal(healedItem.width, 2688, 'Stale width 1184 must be replaced by fresh disk width 2688');
      assert.equal(healedItem.height, 1512, 'Stale height 864 must be replaced by fresh disk height 1512');
      assert.equal(healedItem.sizeBytes, fresh169Stat.size, 'sizeBytes must match fresh disk file');
      assert.equal(
        healedItem.qualityFlags.includes('non_16_9'),
        false,
        'Overwritten 2688x1512 item must NO LONGER carry non_16_9 flag'
      );
      assert.ok(
        healedItem.previewUrl.includes('?v='),
        `previewUrl must carry cache-busting ?v= query param (got: ${healedItem.previewUrl})`
      );

      // Verify local_library.json was atomically healed while preserving titleTr/category/era/tagsTr/descriptionTr
      const syncedDoc = JSON.parse(await fsp.readFile(localLibPath, 'utf8')) as {
        items: Array<Record<string, unknown>>;
      };
      const syncedRec = syncedDoc.items.find((r) => r.id === 'item_overwritten_nano');
      assert.ok(syncedRec, 'Healed record must remain in local_library.json');
      assert.equal(syncedRec.width, 2688, 'local_library.json width must be atomically synced to 2688');
      assert.equal(syncedRec.height, 1512, 'local_library.json height must be atomically synced to 1512');
      assert.equal(syncedRec.sizeBytes, fresh169Stat.size, 'local_library.json sizeBytes must be synced');
      assert.equal(syncedRec.titleTr, 'Antik Tapınak Girişi', 'titleTr must be preserved on stale sync');
      assert.equal(syncedRec.category, 'Antik_Mimari', 'category must be preserved on stale sync');

      // 2) 1217x684 (low_res but 16:9) MUST NOT leak into non_16_9 filter or Nano Banana copy pack!
      const non169Only = await listArchiveItems({
        mediaLibraryRoot: hotfixRoot,
        localLibraryJsonPath: localLibPath,
        filters: { quality: 'non_16_9' },
      });
      assert.equal(
        allListed.stats.non16By9Count,
        1,
        `Only genuine 4:3 image should be counted in non16By9Count (got=${allListed.stats.non16By9Count})`
      );
      assert.equal(
        non169Only.items.length,
        1,
        `non_16_9 filter must exclude 1217x684 low_res 16:9 and return only 1 real 4:3 item (got=${non169Only.items.length})`
      );
      assert.equal(non169Only.items[0].id, 'item_real_4_3');

      const packRes = await exportArchiveItemsCopyPack({
        mediaLibraryRoot: hotfixRoot,
        localLibraryJsonPath: localLibPath,
        onlyNon16By9: true,
      });
      assert.equal(
        packRes.copiedCount,
        1,
        `Nano Banana 16:9 copy pack must copy ONLY the 1 genuine non_16_9 image (got=${packRes.copiedCount})`
      );
      assert.equal(packRes.copiedItems[0].id, 'item_real_4_3');

      // 3) Root-jailed replaceArchiveItemFile: block traversal & non-image payloads, then replace 4:3 -> 16:9!
      await assert.rejects(
        () =>
          replaceArchiveItemFile({
            id: '../escape',
            fileBuffer: buildMinimalPngBuffer(1920, 1080, 504),
            mediaLibraryRoot: hotfixRoot,
            localLibraryJsonPath: localLibPath,
          }),
        /Geçersiz arşiv öğesi ID/,
        'Path traversal ID must be rejected'
      );
      await assert.rejects(
        () =>
          replaceArchiveItemFile({
            id: 'item_real_4_3',
            fileBuffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
            mediaLibraryRoot: hotfixRoot,
            localLibraryJsonPath: localLibPath,
          }),
        /Desteklenmeyen dosya biçimi/,
        'Non-raster SVG/script payload must be rejected by magic-byte check'
      );

      const new169Payload = Buffer.concat([
        buildMinimalPngBuffer(2688, 1512, 505),
        Buffer.alloc(1024, 0x77),
      ]);
      const replaced = await replaceArchiveItemFile({
        id: 'item_real_4_3',
        fileBuffer: new169Payload,
        originalFilename: 'nano_banana_2688x1512.png',
        mediaLibraryRoot: hotfixRoot,
        localLibraryJsonPath: localLibPath,
      });

      assert.equal(replaced.ok, true);
      assert.equal(replaced.width, 2688);
      assert.equal(replaced.height, 1512);
      assert.equal(replaced.is16By9, true);
      assert.equal(replaced.item.qualityFlags.includes('non_16_9'), false);
      assert.equal(replaced.item.titleTr, 'Antik Mermer Avlu', 'Metadata titleTr must be preserved');
      assert.equal(replaced.item.category, 'Antik_Mimari', 'Metadata category must be preserved');
      assert.equal(
        replaced.item.descriptionTr,
        'Sütunlu antik mermer avlu görünümü.',
        'Metadata descriptionTr must be preserved'
      );
      assert.ok(replaced.item.previewUrl.includes('?v='), 'Replaced item previewUrl must be cache-busted');

      // After replacement, non_16_9 list must now be 0!
      const afterReplaceNon169 = await listArchiveItems({
        mediaLibraryRoot: hotfixRoot,
        localLibraryJsonPath: localLibPath,
        filters: { quality: 'non_16_9' },
      });
      assert.equal(
        afterReplaceNon169.items.length,
        0,
        'After replacing the last 4:3 image with 2688x1512, non_16_9 list must be empty'
      );

      ok(
        `v5.2.15-hotfix: bayat 1184x864 -> taze 2688x1512 otomatik senkron + ?v= cache-bust, 1217x684 (16:9 low_res) non_16_9 dışı, Nano Banana pack=1, root-jail replaceArchiveItemFile (4:3 -> 16:9, meta korundu) doğrulandı`
      );
    }

    console.log(`\n✅ TÜM v5.2.15 + HOTFIX TESTLERİ BAŞARIYLA GEÇTİ (${passed}/${passed}, 0 canlı LLM çağrısı).`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

runTests().catch((err) => {
  console.error('❌ v5.2.15 testi başarısız:', err);
  process.exit(1);
});
