/**
 * v4.7.2 Isolated Verification Suite (0 live LLM calls, 100% under os.tmpdir()):
 *  1) `extractSceneMediaRefs`: extracts & within-scene deduplicates top-level, motionSpec.data,
 *     images[], and videoClips[].path references.
 *  2) Live Bug #1: Scene #30 (`stock_image`, `media/images/30_local.jpg`) vs Scene #72
 *     (`motion_graphic`, `living_photo`, `filename: media/motion/72_living_photo.mp4`,
 *     `motionSpec.data.imagePath: media/images/72_motion_archive.jpg` — identical bytes)
 *     caught by `runLocalPreChecks` as 1 deduplicated `duplicate_media` issue (0 self-collision).
 *  3) `server.ts` sync: search dedup, HTTP 409 duplicate lock, and archive shortlist filter
 *     all block candidates matching `motionSpec.data.imagePath` / `backdropPath` / `images[]`,
 *     while allowing self-update on the owning scene.
 *  4) `dHash` unit tests: identical / minor perturbation (<= 4), distinct images (> 4),
 *     low-contrast / solid black / monotonic ramp rejection (`null`).
 *  5) Real `ffmpeg` cross-format `JPG <-> MP4` & `PNG <-> JPG` detection via `runLocalPreChecks`
 *     with 0 false positives on distinct scenes and 0 false positives between solid-black videos,
 *     plus `dHash` cache hit verification.
 *  6) Live Bug #2: Project-root `belgesel_1080p.mp4` detected by `auditRenderedOutputMp4`
 *     (no longer skipped as "Final MP4 henüz oluşturulmamış").
 *  7) Offline usage guide (`docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`) v4.7.2 & 0-CDN check.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clearDHashCache,
  clearMediaFingerprintCache,
  computeDHashFromGray9x8,
  computeMediaFileDHash,
  DHASH_MAX_HAMMING_DISTANCE,
  dHashHammingDistance,
  extractSceneMediaRefs,
  getDHashCacheStats,
} from './mediaFingerprint.ts';
import {
  auditRenderedOutputMp4,
  runLocalPreChecks,
  type AuditTimelineScene,
} from './qualityAuditor.ts';
import {
  checkProjectDuplicateMediaForDownload,
  collectLocalArchiveShortlistForCurator,
  collectProjectUsedMediaMap,
  searchStockCandidatesWithDedupAndPagination,
  seedUsedMediaKeysFromScenes,
  type LocalLibraryRecord,
} from '../server.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function runFfmpegSync(args: string[]): void {
  execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
  });
}

/**
 * Writes a deterministic synthetic textured 320x180 binary PPM (P6) image.
 * Distinct pattern modes guarantee genuinely different spatial structures for dHash tests.
 */
function writeSyntheticPpm(filePath: string, mode: 'patternA' | 'patternB' | 'patternC' | 'black'): void {
  const width = 320;
  const height = 180;
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`, 'ascii');
  const rgb = Buffer.alloc(width * height * 3);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      let r = 0;
      let g = 0;
      let b = 0;

      if (mode === 'patternA') {
        // Asymmetric diagonal blocks + architectural pillar bands
        const band = ((Math.floor(x / 36) + Math.floor(y / 28) * 2) % 3 === 0) ? 210 : 35;
        const pillar = x > 105 && x < 145 && y > 20 && y < 160 ? 245 : band;
        const arch = Math.hypot(x - 245, y - 95) < 42 ? 20 : pillar;
        r = arch;
        g = Math.max(0, Math.min(255, arch - 15));
        b = Math.max(0, Math.min(255, 255 - Math.floor(arch * 0.4)));
      } else if (mode === 'patternB') {
        // Opposite spatial frequency: high-contrast horizontal waves + left dark sun + right bright slope
        const wave = Math.sin(x * 0.095 + Math.cos(y * 0.08) * 2.4) > 0 ? 235 : 25;
        const leftDisc = Math.hypot(x - 60, y - 55) < 48 ? 15 : wave;
        const rightBox = x > 200 && y > 90 ? 240 : leftDisc;
        r = Math.max(0, Math.min(255, 255 - rightBox));
        g = rightBox;
        b = Math.floor((rightBox + ((x * 3 + y) % 90)) % 255);
      } else if (mode === 'patternC') {
        // Distinct 4-quadrant high-contrast geometric relief
        const quadX = x < width / 2 ? 0 : 1;
        const quadY = y < height / 2 ? 0 : 1;
        const check = ((Math.floor(x / 20) + Math.floor(y / 20)) % 2) === 0;
        const v = (quadX ^ quadY) ? (check ? 240 : 60) : (check ? 20 : 185);
        r = v;
        g = v;
        b = Math.min(255, v + 25);
      } else {
        // Pure black frame
        r = 0;
        g = 0;
        b = 0;
      }

      rgb[idx] = r;
      rgb[idx + 1] = g;
      rgb[idx + 2] = b;
    }
  }

  fs.writeFileSync(filePath, Buffer.concat([header, rgb]));
}

async function runTests(): Promise<void> {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgeselci_v472_test_'));
  let passed = 0;

  try {
    clearMediaFingerprintCache();
    clearDHashCache();

    // =========================================================================
    // TEST 1: extractSceneMediaRefs covers all top-level, motionSpec.data,
    //         images[], and videoClips[].path references with within-scene dedup
    // =========================================================================
    {
      const sampleScene = {
        id: 'scene_72',
        orderNumber: 72,
        mediaType: 'motion_graphic',
        filename: 'media/motion/72_living_photo.mp4',
        imagePath: 'media/motion/72_living_photo.mp4?t=123', // duplicate of filename -> deduped
        videoPath: 'media/videos/72_extra.mp4',
        previewUrl: '/api/projects/demo/media/motion/72_living_photo.mp4',
        motionSpec: {
          template: 'living_photo',
          renderedPath: 'media/motion/72_living_photo.mp4', // duplicate -> deduped
          data: {
            imagePath: 'media/images/72_motion_archive.jpg',
            backdropPath: 'media/images/72_backdrop.jpg',
            backgroundImage: 'media/images/72_motion_archive.jpg', // duplicate -> deduped
            photoPath: 'media/images/72_photo.png',
            sourceImage: 'data:image/png;base64,AAAA', // inline data URI -> skipped
            imageUrl: 'media/images/72_url_img.webp',
            images: [
              'media/images/72_gallery_1.jpg',
              { path: 'media/images/72_gallery_2.jpg' },
              { src: 'media/images/72_gallery_1.jpg' }, // duplicate -> deduped
            ],
          },
        },
        videoClips: [
          { path: 'media/videos/72_clip_a.mp4' },
          { path: 'media/videos/72_clip_b.mp4' },
        ],
      };

      const refs = extractSceneMediaRefs(sampleScene);
      const rawPaths = refs.map((r) => r.raw);

      assert.ok(rawPaths.includes('media/motion/72_living_photo.mp4'), 'Should include filename');
      assert.ok(rawPaths.includes('media/videos/72_extra.mp4'), 'Should include videoPath');
      assert.ok(rawPaths.includes('media/images/72_motion_archive.jpg'), 'Should include motionSpec.data.imagePath');
      assert.ok(rawPaths.includes('media/images/72_backdrop.jpg'), 'Should include motionSpec.data.backdropPath');
      assert.ok(rawPaths.includes('media/images/72_photo.png'), 'Should include motionSpec.data.photoPath');
      assert.ok(rawPaths.includes('media/images/72_url_img.webp'), 'Should include motionSpec.data.imageUrl');
      assert.ok(rawPaths.includes('media/images/72_gallery_1.jpg'), 'Should include motionSpec.data.images[] string');
      assert.ok(rawPaths.includes('media/images/72_gallery_2.jpg'), 'Should include motionSpec.data.images[] obj.path');
      assert.ok(rawPaths.includes('media/videos/72_clip_a.mp4'), 'Should include videoClips[].path');
      assert.ok(rawPaths.includes('media/videos/72_clip_b.mp4'), 'Should include second videoClips[].path');
      assert.ok(!rawPaths.some((p) => p.startsWith('data:')), 'Should skip inline data URIs');
      assert.equal(
        rawPaths.filter((p) => p.includes('72_motion_archive.jpg')).length,
        1,
        'Within-scene duplicate motionSpec.data fields must be deduplicated'
      );
      passed += 1;
      console.log('PASS [1/7]: extractSceneMediaRefs covers all top-level, motionSpec.data, images[], and videoClips[].path refs');
    }

    // Prepare real synthetic visual assets using ffmpeg in os.tmpdir()
    const projectsRoot = path.join(tempRoot, 'projects');
    const mediaLibDir = path.join(tempRoot, 'media-library');
    const projectSlug = 'test_v472_doc';
    const projectDir = path.join(projectsRoot, projectSlug);
    const imagesDir = path.join(projectDir, 'media', 'images');
    const motionDir = path.join(projectDir, 'media', 'motion');
    const aiVideosDir = path.join(projectDir, 'media', 'ai_videos');
    const scratchDir = path.join(tempRoot, 'scratch');

    for (const d of [imagesDir, motionDir, aiVideosDir, mediaLibDir, scratchDir]) {
      fs.mkdirSync(d, { recursive: true });
    }

    const ppmA = path.join(scratchDir, 'a.ppm');
    const ppmB = path.join(scratchDir, 'b.ppm');
    const ppmC = path.join(scratchDir, 'c.ppm');
    const ppmBlack = path.join(scratchDir, 'black.ppm');
    writeSyntheticPpm(ppmA, 'patternA');
    writeSyntheticPpm(ppmB, 'patternB');
    writeSyntheticPpm(ppmC, 'patternC');
    writeSyntheticPpm(ppmBlack, 'black');

    const imgA = path.join(scratchDir, 'imgA.jpg');
    const imgB = path.join(scratchDir, 'imgB.jpg');
    const imgC = path.join(scratchDir, 'imgC.jpg');
    const imgAPng = path.join(scratchDir, 'imgA.png');
    runFfmpegSync(['-i', ppmA, '-q:v', '2', imgA]);
    runFfmpegSync(['-i', ppmB, '-q:v', '2', imgB]);
    runFfmpegSync(['-i', ppmC, '-q:v', '2', imgC]);
    runFfmpegSync(['-i', ppmA, imgAPng]);

    // Encode MP4 videos from imgA (same visual), imgB (distinct), and black (flat frame)
    const vidFromA = path.join(scratchDir, 'vidA.mp4');
    const vidFromB = path.join(scratchDir, 'vidB.mp4');
    const vidFromC = path.join(scratchDir, 'vidC.mp4');
    const vidBlack1 = path.join(scratchDir, 'black1.mp4');
    const vidBlack2 = path.join(scratchDir, 'black2.mp4');

    runFfmpegSync([
      '-loop', '1', '-t', '1.0', '-i', imgA,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', vidFromA,
    ]);
    runFfmpegSync([
      '-loop', '1', '-t', '1.0', '-i', imgB,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', vidFromB,
    ]);
    runFfmpegSync([
      '-loop', '1', '-t', '1.0', '-i', imgC,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', vidFromC,
    ]);
    runFfmpegSync([
      '-loop', '1', '-t', '1.0', '-i', ppmBlack,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', vidBlack1,
    ]);
    runFfmpegSync([
      '-loop', '1', '-t', '1.2', '-i', ppmBlack,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', vidBlack2,
    ]);

    // =========================================================================
    // TEST 2: Live Bug #1 — Scene #30 (`30_local.jpg`) vs Scene #72
    //         (`motion_graphic` `living_photo` with `72_living_photo.mp4` +
    //          `motionSpec.data.imagePath: 72_motion_archive.jpg` identical bytes)
    // =========================================================================
    {
      const scene30Img = path.join(imagesDir, '30_local.jpg');
      const scene72MotionArchive = path.join(imagesDir, '72_motion_archive.jpg');
      const scene72MotionMp4 = path.join(motionDir, '72_living_photo.mp4');
      const scene40DistinctImg = path.join(imagesDir, '40_distinct.jpg');

      fs.copyFileSync(imgA, scene30Img);
      fs.copyFileSync(imgA, scene72MotionArchive); // identical bytes to 30_local.jpg!
      fs.copyFileSync(vidFromA, scene72MotionMp4); // rendered living_photo mp4 of same image
      fs.copyFileSync(imgB, scene40DistinctImg);

      const scenes: AuditTimelineScene[] = [
        {
          id: 'scene_30',
          orderNumber: 30,
          cleanTitle: 'Tapınak Dikilitaşı',
          mediaType: 'stock_image',
          filename: 'media/images/30_local.jpg',
        },
        {
          id: 'scene_40',
          orderNumber: 40,
          cleanTitle: 'Gökyüzü Haritası',
          mediaType: 'stock_image',
          filename: 'media/images/40_distinct.jpg',
        },
        {
          id: 'scene_72',
          orderNumber: 72,
          cleanTitle: 'Canlı Fotoğraf Arşivi',
          mediaType: 'motion_graphic',
          filename: 'media/motion/72_living_photo.mp4',
          motionSpec: {
            template: 'living_photo',
            renderedPath: 'media/motion/72_living_photo.mp4',
            data: {
              imagePath: 'media/images/72_motion_archive.jpg',
            },
          },
        },
      ];

      const issues = await runLocalPreChecks({ projectDir, scenes });
      const dupIssues = issues.filter((i) => i.category === 'duplicate_media');

      assert.equal(
        dupIssues.length,
        1,
        `Expected exactly 1 deduplicated duplicate_media issue for #30 vs #72 (and 0 self-collisions), got ${dupIssues.length}: ${JSON.stringify(dupIssues)}`
      );
      assert.equal(dupIssues[0].orderNumber, 72);
      assert.match(String(dupIssues[0].message), /#30/);
      assert.match(String(dupIssues[0].message), /#72/);
      assert.match(String(dupIssues[0].message), /30_local\.jpg/);
      assert.match(String(dupIssues[0].message), /72_motion_archive\.jpg/);
      assert.match(String(dupIssues[0].message), /SHA-256/);

      passed += 1;
      console.log('PASS [2/7]: runLocalPreChecks catches Scene #30 (30_local.jpg) vs Scene #72 (living_photo motionSpec.data.imagePath 72_motion_archive.jpg) with 0 self-collisions');
    }

    // =========================================================================
    // TEST 3: server.ts sync — search filter, HTTP 409 lock, and living_photo
    //         archive shortlist skip motionSpec.data.imagePath / backdropPath / images[]
    // =========================================================================
    {
      const libDupOfLiving = path.join(mediaLibDir, 'archive_baal_pillar.jpg');
      const libDupOfBackdrop = path.join(mediaLibDir, 'archive_backdrop_copy.jpg');
      const libCleanUnused = path.join(mediaLibDir, 'archive_fresh_temple.jpg');
      const backdropFile = path.join(imagesDir, '75_backdrop.jpg');

      fs.copyFileSync(imgA, libDupOfLiving); // identical to Scene #72's motionSpec.data.imagePath
      fs.copyFileSync(imgB, backdropFile);
      fs.copyFileSync(imgB, libDupOfBackdrop); // identical to Scene #75's motionSpec.data.backdropPath
      fs.copyFileSync(imgC, libCleanUnused); // brand new unused image

      const serverScenes: Array<Record<string, unknown>> = [
        {
          id: 'scene_72',
          orderNumber: 72,
          cleanTitle: 'Canlı Fotoğraf Arşivi',
          mediaType: 'motion_graphic',
          filename: 'media/motion/72_living_photo.mp4',
          motionSpec: {
            template: 'living_photo',
            renderedPath: 'media/motion/72_living_photo.mp4',
            data: {
              imagePath: 'media/images/72_motion_archive.jpg',
            },
          },
        },
        {
          id: 'scene_75',
          orderNumber: 75,
          cleanTitle: 'Parallax Sahne',
          mediaType: 'motion_graphic',
          filename: 'media/motion/75_parallax.mp4',
          motionSpec: {
            template: 'parallax_stage',
            data: {
              backdropPath: 'media/images/75_backdrop.jpg',
              images: ['media/images/75_backdrop.jpg'],
            },
          },
        },
      ];

      const timelinePath = path.join(projectDir, 'timeline.json');
      fs.writeFileSync(timelinePath, JSON.stringify({ scenes: serverScenes }, null, 2));

      // 3a) collectProjectUsedMediaMap tracks motionSpec.data.imagePath & backdropPath fingerprints
      const usedMap = collectProjectUsedMediaMap({
        projectSlug,
        projectsRootOverride: projectsRoot,
        mediaLibraryDirOverride: mediaLibDir,
      });
      assert.ok(usedMap.fingerprints.size >= 2, 'collectProjectUsedMediaMap should hash motionSpec.data image refs');

      // 3b) Search filter removes archive candidates matching Scene #72 motionSpec.data.imagePath & Scene #75 backdropPath
      const mockLibItems: LocalLibraryRecord[] = [
        {
          id: 'lib_dup_living',
          filePath: libDupOfLiving,
          filename: 'archive_baal_pillar.jpg',
          mediaKind: 'image',
          width: 1920,
          height: 1080,
          orientation: 'landscape',
          cleanName: 'archive_baal_pillar',
          titleTr: 'Baal Tapınağı Sütunu',
          category: 'Tapınak',
          era: 'Bronz Çağı',
          originGuess: 'real',
          tagsTr: ['tapinak', 'baal', 'sutun', 'antik'],
          tagsEn: ['temple', 'baal', 'pillar', 'ancient'],
          descriptionTr: 'Baal tapınağı taş sütunu.',
          qualityDecision: 'keep',
        },
        {
          id: 'lib_dup_backdrop',
          filePath: libDupOfBackdrop,
          filename: 'archive_backdrop_copy.jpg',
          mediaKind: 'image',
          width: 1920,
          height: 1080,
          orientation: 'landscape',
          cleanName: 'archive_backdrop_copy',
          titleTr: 'Tapınak Arka Planı',
          category: 'Tapınak',
          era: 'Bronz Çağı',
          originGuess: 'real',
          tagsTr: ['tapinak', 'baal', 'arka', 'plan'],
          tagsEn: ['temple', 'baal', 'backdrop', 'ancient'],
          descriptionTr: 'Parallax arka plan kopyası.',
          qualityDecision: 'keep',
        },
        {
          id: 'lib_clean_fresh',
          filePath: libCleanUnused,
          filename: 'archive_fresh_temple.jpg',
          mediaKind: 'image',
          width: 1920,
          height: 1080,
          orientation: 'landscape',
          cleanName: 'archive_fresh_temple',
          titleTr: 'Yeni Tapınak Kabartması',
          category: 'Tapınak',
          era: 'Bronz Çağı',
          originGuess: 'real',
          tagsTr: ['tapinak', 'baal', 'kabartma', 'yeni'],
          tagsEn: ['temple', 'baal', 'relief', 'fresh'],
          descriptionTr: 'Kullanılmamış yeni tapınak kabartması.',
          qualityDecision: 'keep',
        },
      ];

      const filtered = await searchStockCandidatesWithDedupAndPagination({
        mediaKind: 'image',
        query: 'temple',
        page: 1,
        limit: 10,
        includeLocalLibrary: true,
        projectSlug,
        projectsRootOverride: projectsRoot,
        sceneId: 'scene_90',
        localItemsOverride: mockLibItems,
        remoteFetcherOverride: async () => ({
          candidates: [],
          sourcesQueried: [],
          warnings: [],
          hasMore: false,
        }),
      });

      assert.equal(filtered.results.length, 1, 'Search filter should remove both motionSpec duplicates');
      assert.equal(filtered.results[0].id, 'lib_clean_fresh');
      assert.equal(filtered.filteredUsedCount, 2);

      // 3c) HTTP 409 lock blocks assigning Scene #72's living_photo image to Scene #90
      const dupLockBlocked = checkProjectDuplicateMediaForDownload({
        projectSlug,
        projectsRootOverride: projectsRoot,
        localLibraryItemsOverride: mockLibItems,
        excludeSceneId: 'scene_90',
        sceneOrderNumber: 90,
        downloadUrl: 'local://lib_dup_living',
        candidateId: 'lib_dup_living',
        filePath: libDupOfLiving,
        filename: 'archive_baal_pillar.jpg',
        source: 'local',
      });
      assert.equal(dupLockBlocked.duplicate, true, 'HTTP 409 lock must block living_photo backdrop duplicate on another scene');
      assert.equal(dupLockBlocked.error, 'DUPLICATE_MEDIA_IN_PROJECT');
      assert.equal(dupLockBlocked.usedInSceneNumber, 72);
      assert.match(String(dupLockBlocked.message), /Sahne #72/);

      // 3d) Self-update on Scene #72 is ALLOWED
      const selfUpdate = checkProjectDuplicateMediaForDownload({
        projectSlug,
        projectsRootOverride: projectsRoot,
        localLibraryItemsOverride: mockLibItems,
        excludeSceneId: 'scene_72',
        sceneOrderNumber: 72,
        downloadUrl: 'local://lib_dup_living',
        candidateId: 'lib_dup_living',
        filePath: libDupOfLiving,
        filename: 'archive_baal_pillar.jpg',
        source: 'local',
      });
      assert.equal(selfUpdate.duplicate, false, 'Self-update on Scene #72 must be allowed');

      // 3e) Living-photo archive shortlist skips already-used fingerprints when seeded with usedMediaKeys
      const seededKeys = new Set<string>();
      seedUsedMediaKeysFromScenes(seededKeys, serverScenes, {
        projectDir,
        projectSlug,
        projectsRoot,
        mediaLibraryDir: mediaLibDir,
      });
      const shortlist = collectLocalArchiveShortlistForCurator({
        items: mockLibItems,
        mediaKind: 'image',
        queries: ['baal temple'],
        title: 'Baal Tapınağı',
        usedMediaKeys: seededKeys,
        limit: 4,
      });
      assert.equal(shortlist.length, 1, 'Archive shortlist must skip candidates already used in motionSpec.data');
      assert.equal(shortlist[0].id, 'lib_clean_fresh');

      passed += 1;
      console.log('PASS [3/7]: server.ts search filter, HTTP 409 lock, self-update exemption, and archive shortlist all honor motionSpec.data fingerprints');
    }

    // =========================================================================
    // TEST 4: dHash unit tests (identical, <= 4 perturbation, distinct, black/flat)
    // =========================================================================
    {
      const flatBlack = new Uint8Array(72).fill(0);
      assert.equal(computeDHashFromGray9x8(flatBlack), null, 'Solid black 9x8 frame must return null');

      const lowContrast = new Uint8Array(72).map((_, i) => 120 + (i % 4));
      assert.equal(computeDHashFromGray9x8(lowContrast), null, 'Low-contrast frame (stdDev < 10) must return null');

      const monotonicRamp = new Uint8Array(72).map((_, i) => (i % 9) * 28);
      assert.equal(computeDHashFromGray9x8(monotonicRamp), null, 'All-0 monotonic gradient must return null');

      // Textured 9x8 pattern A
      const texA = new Uint8Array(72);
      for (let r = 0; r < 8; r += 1) {
        for (let c = 0; c < 9; c += 1) {
          texA[r * 9 + c] = ((r * 3 + c * 5) % 7) * 35 + ((r % 2 === 0 && c % 2 === 1) ? 40 : 10);
        }
      }
      const texAPerturbed = new Uint8Array(texA);
      // Flip just 1 horizontal gradient pair
      texAPerturbed[0] = 250;
      texAPerturbed[1] = 5;

      // Distinct inverted/shifted texture B
      const texB = new Uint8Array(72).map((_, i) => 255 - texA[i]);

      const hA = computeDHashFromGray9x8(texA);
      const hAP = computeDHashFromGray9x8(texAPerturbed);
      const hB = computeDHashFromGray9x8(texB);

      assert.ok(hA && /^[0-9a-f]{16}$/.test(hA), 'Textured frame A should yield valid 16-char hex dHash');
      assert.ok(hAP && /^[0-9a-f]{16}$/.test(hAP), 'Perturbed frame A should yield valid 16-char hex dHash');
      assert.ok(hB && /^[0-9a-f]{16}$/.test(hB), 'Distinct frame B should yield valid 16-char hex dHash');

      assert.equal(dHashHammingDistance(hA, hA), 0);
      assert.ok(
        dHashHammingDistance(hA, hAP) <= DHASH_MAX_HAMMING_DISTANCE,
        `Minor perturbation distance should be <= ${DHASH_MAX_HAMMING_DISTANCE}`
      );
      assert.ok(
        dHashHammingDistance(hA, hB) > DHASH_MAX_HAMMING_DISTANCE,
        `Inverted/distinct frame distance should be > ${DHASH_MAX_HAMMING_DISTANCE}`
      );

      passed += 1;
      console.log('PASS [4/7]: dHash unit tests pass (identical=0, minor perturbation<=4, distinct>4, flat/low-contrast/monotonic=null)');
    }

    // =========================================================================
    // TEST 5: Real ffmpeg cross-format JPG <-> MP4 & PNG <-> JPG dHash detection
    //         in runLocalPreChecks (0 false positives on distinct or black MP4s)
    // =========================================================================
    {
      const crossProjectDir = path.join(tempRoot, 'cross_format_proj');
      const crossImgDir = path.join(crossProjectDir, 'media', 'images');
      const crossVidDir = path.join(crossProjectDir, 'media', 'ai_videos');
      fs.mkdirSync(crossImgDir, { recursive: true });
      fs.mkdirSync(crossVidDir, { recursive: true });

      const jpg10 = path.join(crossImgDir, '10_temple.jpg');
      const png11 = path.join(crossImgDir, '11_temple_reencoded.png');
      const mp4_55 = path.join(crossVidDir, '55_omni_temple.mp4'); // encoded from imgA, NO motionSpec!
      const mp4_60 = path.join(crossVidDir, '60_distinct_scene.mp4'); // encoded from imgB
      const mp4_61 = path.join(crossVidDir, '61_black_slate_a.mp4'); // solid black 1.0s
      const mp4_62 = path.join(crossVidDir, '62_black_slate_b.mp4'); // solid black 1.2s

      fs.copyFileSync(imgA, jpg10);
      fs.copyFileSync(imgAPng, png11);
      fs.copyFileSync(vidFromA, mp4_55);
      fs.copyFileSync(vidFromB, mp4_60);
      fs.copyFileSync(vidBlack1, mp4_61);
      fs.copyFileSync(vidBlack2, mp4_62);

      // Direct dHash check + cache hit check
      clearDHashCache();
      const hJpg = await computeMediaFileDHash(jpg10);
      const hMp4 = await computeMediaFileDHash(mp4_55);
      const hDistinctMp4 = await computeMediaFileDHash(mp4_60);
      const hBlack1 = await computeMediaFileDHash(mp4_61);

      assert.ok(hJpg && hMp4, 'ffmpeg dHash should compute hashes for real JPG and MP4');
      const distSame = dHashHammingDistance(hJpg, hMp4);
      assert.ok(
        distSame <= DHASH_MAX_HAMMING_DISTANCE,
        `JPG <-> MP4 of same frame must match (got Hamming distance ${distSame})`
      );
      assert.ok(hDistinctMp4, 'Distinct MP4 should produce non-null dHash');
      const distDiff = dHashHammingDistance(hJpg, hDistinctMp4);
      assert.ok(
        distDiff > DHASH_MAX_HAMMING_DISTANCE,
        `Distinct MP4 must not match (got Hamming distance ${distDiff})`
      );
      assert.equal(hBlack1, null, 'Solid black MP4 must return null dHash (false-positive shield)');

      const statsBefore = getDHashCacheStats();
      const hJpgCached = await computeMediaFileDHash(jpg10);
      const statsAfter = getDHashCacheStats();
      assert.equal(hJpgCached, hJpg);
      assert.equal(statsAfter.hits, statsBefore.hits + 1, 'dHash cache must serve repeat call without re-running ffmpeg');

      // Full runLocalPreChecks across JPG, PNG, Omni MP4 (same visual), distinct MP4, and 2 black MP4s
      const crossScenes: AuditTimelineScene[] = [
        { id: 's10', orderNumber: 10, cleanTitle: 'Tapınak Fotoğrafı', mediaType: 'stock_image', filename: 'media/images/10_temple.jpg' },
        { id: 's11', orderNumber: 11, cleanTitle: 'PNG Kopyası', mediaType: 'stock_image', filename: 'media/images/11_temple_reencoded.png' },
        { id: 's55', orderNumber: 55, cleanTitle: 'Omni Image-to-Video', mediaType: 'ai_video', filename: 'media/ai_videos/55_omni_temple.mp4' },
        { id: 's60', orderNumber: 60, cleanTitle: 'Farklı Video Sahnesi', mediaType: 'ai_video', filename: 'media/ai_videos/60_distinct_scene.mp4' },
        { id: 's61', orderNumber: 61, cleanTitle: 'Siyah Geçiş 1', mediaType: 'ai_video', filename: 'media/ai_videos/61_black_slate_a.mp4' },
        { id: 's62', orderNumber: 62, cleanTitle: 'Siyah Geçiş 2', mediaType: 'ai_video', filename: 'media/ai_videos/62_black_slate_b.mp4' },
      ];

      const crossIssues = await runLocalPreChecks({ projectDir: crossProjectDir, scenes: crossScenes });
      const crossDups = crossIssues.filter((i) => i.category === 'duplicate_media');

      const dup55 = crossDups.find((i) => i.orderNumber === 55);
      const dup11 = crossDups.find((i) => i.orderNumber === 11);
      const dup60 = crossDups.find((i) => i.orderNumber === 60);
      const dup62 = crossDups.find((i) => i.orderNumber === 62);

      assert.ok(dup55, `Expected JPG <-> MP4 dHash match on Scene #55, got: ${JSON.stringify(crossDups)}`);
      assert.match(
        String(dup55.message),
        /görsel benzerlik parmak izi \(dHash — çapraz format \/ video eşleşmesi\)/
      );
      assert.ok(dup11, 'Expected PNG <-> JPG dHash match on Scene #11');
      assert.equal(dup60, undefined, 'Distinct MP4 scene #60 must produce 0 false positives');
      assert.equal(dup62, undefined, 'Two solid-black MP4 scenes (#61 vs #62) must produce 0 false positives');

      passed += 1;
      console.log(`PASS [5/7]: Real ffmpeg cross-format JPG<->MP4 (Hamming ${distSame}/64) & PNG<->JPG detected; distinct (${distDiff}/64) & black frames produced 0 false positives`);
    }

    // =========================================================================
    // TEST 6: Live Bug #2 — Project-root `belgesel_1080p.mp4` detected by
    //         `auditRenderedOutputMp4` (without `output/` directory)
    // =========================================================================
    {
      const mp4ProjectDir = path.join(tempRoot, 'root_mp4_proj');
      fs.mkdirSync(mp4ProjectDir, { recursive: true });
      const rootFinalMp4 = path.join(mp4ProjectDir, 'belgesel_1080p.mp4');

      // Generate a real tiny MP4 with both video (1s textured) and audio (1s 440Hz sine)
      runFfmpegSync([
        '-loop', '1', '-t', '1.0', '-i', imgA,
        '-f', 'lavfi', '-t', '1.0', '-i', 'sine=frequency=440:sample_rate=48000',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '24',
        '-c:a', 'aac', '-b:a', '128k',
        '-shortest',
        rootFinalMp4,
      ]);

      const mp4Audit = await auditRenderedOutputMp4({ projectDir: mp4ProjectDir });
      assert.notEqual(
        mp4Audit.status,
        'skipped',
        `Root belgesel_1080p.mp4 must not be skipped! Got: ${JSON.stringify(mp4Audit)}`
      );
      assert.equal(mp4Audit.fileName, 'belgesel_1080p.mp4');
      assert.ok(!mp4Audit.summaryTr.includes('Final MP4 henüz oluşturulmamış'));
      assert.ok(mp4Audit.checks.length > 0, 'Final MP4 audit should produce broadcast/sync checks');

      passed += 1;
      console.log(`PASS [6/7]: auditRenderedOutputMp4 detected project-root belgesel_1080p.mp4 (status=${mp4Audit.status}, checks=${mp4Audit.checks.length})`);
    }

    // =========================================================================
    // TEST 7: Offline Usage Guide v4.7.2 + 0-CDN verification
    // =========================================================================
    {
      const guidePath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
      const guideHtml = fs.readFileSync(guidePath, 'utf-8');
      assert.ok(guideHtml.includes('v4.7.2'), 'Guide must include v4.7.2');
      assert.ok(guideHtml.includes('v4.7.1'), 'Guide should preserve v4.7.1 history reference');
      assert.ok(guideHtml.includes('dHash'), 'Guide must document cross-format dHash shield');
      assert.ok(guideHtml.includes('motionSpec.data.imagePath'), 'Guide must mention motionSpec.data.imagePath');
      assert.ok(guideHtml.includes('living_photo'), 'Guide must mention living_photo');
      assert.ok(guideHtml.includes('belgesel_1080p.mp4'), 'Guide must mention root belgesel_1080p.mp4');
      assert.equal(
        /https?:\/\//i.test(guideHtml),
        false,
        'Offline usage guide must remain 100% 0-CDN (no external http/https URLs)'
      );
      passed += 1;
      console.log('PASS [7/7]: Offline usage guide updated to v4.7.2 with 0 external CDN URLs');
    }

    console.log(`\nALL ${passed}/7 v4.7.2 Motion/Living-Photo, Cross-Format dHash & Final MP4 Tests PASSED (0 live LLM calls).`);
  } finally {
    clearMediaFingerprintCache();
    clearDHashCache();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
