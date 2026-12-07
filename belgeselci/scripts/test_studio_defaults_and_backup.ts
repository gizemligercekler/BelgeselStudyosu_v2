import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_STUDIO_DEFAULTS,
  readStudioDefaults,
  updateStudioDefaults,
} from '../server/studioDefaults.ts';
import {
  backupProjectAiImagesToLibrary,
  resolvePersonalMediaLibraryInfo,
} from '../server/aiImageBackup.ts';
import { resetProjectPlanAndMediaOnDisk } from '../server.ts';

function sha256Of(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function runTests() {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgesel-studio-defaults-test-'));
  try {
    // -----------------------------------------------------------------------
    // 1. studio-defaults.json: initial smart defaults + partial merge + clamp
    // -----------------------------------------------------------------------
    const defaultsFile = path.join(tempRoot, 'studio-defaults.json');

    const initial = await readStudioDefaults(defaultsFile);
    assert.equal(initial.hasPersistedFile, false, 'File should not exist initially');
    assert.equal(initial.defaults.kineticSubtitleMode, 'highlights');
    assert.equal(initial.defaults.chaptersEnabled, true);
    assert.equal(initial.defaults.ambientAudioEnabled, true);
    assert.equal(initial.defaults.syntheticSfxEnabled, false);
    assert.equal(initial.defaults.realSfxEnabled, true);
    assert.equal(initial.defaults.realSfxMasterDb, -14);
    assert.equal(initial.defaults.brandIntroEnabled, true);
    assert.equal(initial.defaults.brandIntroSec, 5);
    assert.equal(initial.defaults.brandOutroEnabled, true);
    assert.equal(initial.defaults.brandOutroSec, 10);
    assert.equal(initial.defaults.brandMusicEnabled, true);
    assert.equal(initial.defaults.brandMusicDuckDb, -24);
    assert.equal(initial.defaults.zoomRate, 0.25);
    assert.equal(initial.defaults.playerVolume, 1.0);
    assert.equal(initial.defaults.playerMuted, false);
    console.log('[PASS] Test 1: Initial smart channel defaults verified');

    const afterFirstPatch = await updateStudioDefaults(defaultsFile, {
      kineticSubtitleMode: 'all',
      brandMusicDuckDb: -22,
      playerVolume: 0.72,
      realSfxMasterDb: -12,
    });
    assert.equal(afterFirstPatch.kineticSubtitleMode, 'all');
    assert.equal(afterFirstPatch.brandMusicDuckDb, -22);
    assert.equal(afterFirstPatch.playerVolume, 0.72);
    assert.equal(afterFirstPatch.realSfxMasterDb, -12);
    // Untouched fields keep smart defaults
    assert.equal(afterFirstPatch.chaptersEnabled, DEFAULT_STUDIO_DEFAULTS.chaptersEnabled);
    assert.equal(afterFirstPatch.brandIntroSec, 5);
    assert.equal(afterFirstPatch.zoomRate, 0.25);

    // Second partial patch must preserve first patch AND clamp/normalize edge inputs
    const afterSecondPatch = await updateStudioDefaults(defaultsFile, {
      playerMuted: true,
      zoomRate: 0.0035, // legacy decimal/sec should normalize to 0.35%/sec
      brandMusicDuckDb: -99, // clamps to -30
      realSfxMasterDb: 5, // clamps to -6
    });
    assert.equal(afterSecondPatch.kineticSubtitleMode, 'all', 'Previous override preserved');
    assert.equal(afterSecondPatch.playerVolume, 0.72, 'Previous volume preserved');
    assert.equal(afterSecondPatch.playerMuted, true);
    assert.equal(afterSecondPatch.zoomRate, 0.35);
    assert.equal(afterSecondPatch.brandMusicDuckDb, -30);
    assert.equal(afterSecondPatch.realSfxMasterDb, -6);

    const reloaded = await readStudioDefaults(defaultsFile);
    assert.equal(reloaded.hasPersistedFile, true);
    assert.equal(reloaded.defaults.kineticSubtitleMode, 'all');
    assert.equal(reloaded.defaults.playerMuted, true);
    assert.equal(reloaded.defaults.zoomRate, 0.35);
    console.log('[PASS] Test 2: Partial update, atomic write, clamping & persistence verified');

    // -----------------------------------------------------------------------
    // 2. resolvePersonalMediaLibraryInfo infers real library root from local_library.json
    // -----------------------------------------------------------------------
    const mockLibraryRoot = path.join(tempRoot, 'mock_personal_archive');
    const mockCategoryDir = path.join(mockLibraryRoot, 'Antik_Mimari');
    await fsp.mkdir(mockCategoryDir, { recursive: true });

    const existingArchiveBytes = Buffer.from('ALREADY_IN_ARCHIVE_IMAGE_BYTES_001');
    const existingArchiveSha = sha256Of(existingArchiveBytes);
    const existingArchiveFile = path.join(mockCategoryDir, 'existing_temple.jpg');
    await fsp.writeFile(existingArchiveFile, existingArchiveBytes);

    const mockLibraryJsonPath = path.join(tempRoot, 'local_library.json');
    await fsp.writeFile(
      mockLibraryJsonPath,
      JSON.stringify(
        {
          schemaVersion: '1.0',
          items: [
            {
              id: 'ml_existing_1',
              sha256: existingArchiveSha,
              mediaKind: 'image',
              path: existingArchiveFile,
              category: 'Antik_Mimari',
            },
          ],
        },
        null,
        2
      ),
      'utf-8'
    );

    const resolvedLib = resolvePersonalMediaLibraryInfo({
      localLibraryJsonPath: mockLibraryJsonPath,
    });
    assert.equal(
      path.resolve(resolvedLib.libraryRoot),
      path.resolve(mockLibraryRoot),
      'Should infer personal media library root from local_library.json item paths'
    );
    assert.equal(
      resolvedLib.knownSha256s.has(existingArchiveSha),
      true,
      'Should load known SHA-256 hashes from local_library.json'
    );
    console.log('[PASS] Test 3: Personal media library root & SHA-256 resolution verified');

    // -----------------------------------------------------------------------
    // 3. Isolated reset + AI image backup (strict filtering + SHA-256 dedupe)
    // -----------------------------------------------------------------------
    const mockProjectsRoot = path.join(tempRoot, 'projects');
    const slug = 'test_sumer_proj';
    const projectDir = path.join(mockProjectsRoot, slug);
    await fsp.mkdir(path.join(projectDir, 'media', 'images'), { recursive: true });
    await fsp.mkdir(path.join(projectDir, 'media', 'motion'), { recursive: true });
    await fsp.mkdir(path.join(projectDir, 'media', 'stock'), { recursive: true });
    await fsp.mkdir(path.join(projectDir, 'media', 'ai_video'), { recursive: true });
    await fsp.mkdir(path.join(projectDir, 'ai_images'), { recursive: true });

    // Root audio file that must survive reset
    const rootAudioPath = path.join(projectDir, 'audio.wav');
    await fsp.writeFile(rootAudioPath, Buffer.from('FAKE_WAV_AUDIO'));

    // (A) Valid generated AI images (MUST be backed up)
    const aiBytes1 = Buffer.from('AI_GENERATED_SUMER_ZIGGURAT_PNG_UNIQUE_1');
    const aiBytes2 = Buffer.from('AI_GENERATED_MOTION_BACKDROP_JPG_UNIQUE_2');
    const aiBytes3 = Buffer.from('AI_GENERATED_EXTRA_DIR_WEBP_UNIQUE_3');
    await fsp.writeFile(path.join(projectDir, 'media', 'images', '01_sumer_ziggurat.png'), aiBytes1);
    await fsp.writeFile(path.join(projectDir, 'media', 'images', '02_t_pillar_backdrop.jpg'), aiBytes2);
    await fsp.writeFile(path.join(projectDir, 'ai_images', '03_extra_ai_scene.webp'), aiBytes3);

    // (B) Duplicates that MUST be skipped by SHA-256
    await fsp.writeFile(path.join(projectDir, 'media', 'images', '04_duplicate_of_01.png'), aiBytes1);
    await fsp.writeFile(
      path.join(projectDir, 'media', 'images', '05_already_indexed.jpg'),
      existingArchiveBytes
    );

    // (C) Stock & personal archive copies + motion MP4s that MUST NEVER be backed up
    await fsp.writeFile(
      path.join(projectDir, 'media', 'images', '06_pexels.jpg'),
      Buffer.from('PEXELS_STOCK_IMAGE')
    );
    await fsp.writeFile(
      path.join(projectDir, 'media', 'images', '07_local.jpg'),
      Buffer.from('LOCAL_ARCHIVE_COPY')
    );
    await fsp.writeFile(
      path.join(projectDir, 'media', 'images', '08_motion_archive.jpg'),
      Buffer.from('MOTION_ARCHIVE_COPY')
    );
    await fsp.writeFile(
      path.join(projectDir, 'media', 'images', '09_living_archive.jpg'),
      Buffer.from('LIVING_ARCHIVE_COPY')
    );
    await fsp.writeFile(
      path.join(projectDir, 'media', 'images', '10_plain_stock_ref.jpg'),
      Buffer.from('TIMELINE_STOCK_IMAGE_REF')
    );
    await fsp.writeFile(
      path.join(projectDir, 'media', 'images', '11_non_ai_backdrop.jpg'),
      Buffer.from('ARCHIVE_MOTION_BACKDROP_EXPLICIT_FALSE')
    );
    await fsp.writeFile(
      path.join(projectDir, 'media', 'motion', '02_parallax.mp4'),
      Buffer.from('MOTION_RENDERED_MP4')
    );
    await fsp.writeFile(
      path.join(projectDir, 'media', 'motion', 'custom_scene_2.html'),
      '<html></html>',
      'utf-8'
    );
    await fsp.writeFile(
      path.join(projectDir, 'media', 'stock', '12_pexels_desert.mp4'),
      Buffer.from('STOCK_VIDEO_MP4')
    );
    await fsp.writeFile(
      path.join(projectDir, 'media', 'ai_video', '13_flow_clip.mp4'),
      Buffer.from('AI_VIDEO_MP4')
    );

    // Write realistic timeline.json
    await fsp.writeFile(
      path.join(projectDir, 'timeline.json'),
      JSON.stringify(
        {
          scenes: [
            {
              id: 's1',
              orderNumber: 1,
              mediaType: 'ai_image',
              imagePath: 'media/images/01_sumer_ziggurat.png',
            },
            {
              id: 's2',
              orderNumber: 2,
              mediaType: 'motion_graphic',
              filename: 'media/motion/02_parallax.mp4',
              motionSpec: {
                template: 'parallax_stage',
                renderedPath: 'media/motion/02_parallax.mp4',
                data: {
                  needsAiBackdrop: true,
                  imagePath: 'media/images/02_t_pillar_backdrop.jpg',
                },
              },
            },
            {
              id: 's3',
              orderNumber: 10,
              mediaType: 'stock_image',
              filename: 'media/images/10_plain_stock_ref.jpg',
            },
            {
              id: 's4',
              orderNumber: 11,
              mediaType: 'motion_graphic',
              motionSpec: {
                template: 'annotated_photo',
                data: {
                  needsAiBackdrop: false,
                  imagePath: 'media/images/11_non_ai_backdrop.jpg',
                },
              },
            },
            {
              id: 's5',
              orderNumber: 12,
              mediaType: 'stock_video',
              videoClips: [{ path: 'media/stock/12_pexels_desert.mp4' }],
            },
          ],
        },
        null,
        2
      ),
      'utf-8'
    );

    const resetRes = await resetProjectPlanAndMediaOnDisk(slug, mockProjectsRoot, {
      backupAiImagesToLibrary: true,
      localLibraryJsonPath: mockLibraryJsonPath,
    });

    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.removedTimelineJson, true);
    assert.equal(resetRes.backedUpAiImages, 3, 'Exactly 3 unique AI images must be backed up');
    assert.equal(
      resetRes.skippedDuplicateAiImages,
      2,
      '1 internal duplicate + 1 already-indexed library image must be skipped'
    );

    const expectedBackupDir = path.join(mockLibraryRoot, '_yz_arsiv', slug);
    assert.equal(path.resolve(resetRes.backupDir || ''), path.resolve(expectedBackupDir));

    const backedUpFiles = (await fsp.readdir(expectedBackupDir)).sort();
    assert.deepEqual(backedUpFiles, [
      '01_sumer_ziggurat.png',
      '02_t_pillar_backdrop.jpg',
      '03_extra_ai_scene.webp',
    ]);

    // Verify timeline.json and media/ files were deleted, while audio.wav survived
    assert.equal(fs.existsSync(path.join(projectDir, 'timeline.json')), false);
    assert.equal(fs.existsSync(rootAudioPath), true, 'Project root audio.wav must survive reset');
    assert.equal(
      (await fsp.readdir(path.join(projectDir, 'media', 'images'))).length,
      0,
      'media/images should be empty after reset'
    );
    assert.equal(
      (await fsp.readdir(path.join(projectDir, 'media', 'motion'))).length,
      0,
      'media/motion should be empty after reset'
    );
    console.log('[PASS] Test 4: Reset rescues only unique AI images and excludes motion/stock/archive');

    // -----------------------------------------------------------------------
    // 4. Re-running backup with the same AI image creates ZERO duplicates
    // -----------------------------------------------------------------------
    await fsp.writeFile(
      path.join(projectDir, 'media', 'images', '99_same_content_renamed.png'),
      aiBytes1
    );
    const secondBackup = await backupProjectAiImagesToLibrary({
      projectDir,
      projectSlug: slug,
      localLibraryJsonPath: mockLibraryJsonPath,
    });
    assert.equal(secondBackup.backedUpAiImages, 0, 'SHA-256 must skip already backed-up content');
    // Both 99_same_content_renamed.png and the still-present ai_images/03_extra_ai_scene.webp match existing SHA-256s
    assert.equal(secondBackup.skippedDuplicateAiImages, 2);
    assert.equal((await fsp.readdir(expectedBackupDir)).length, 3);
    console.log('[PASS] Test 5: Re-running backup is 100% duplicate-free via SHA-256');

    // -----------------------------------------------------------------------
    // 5. backupAiImagesToLibrary: false skips backup completely
    // -----------------------------------------------------------------------
    await fsp.writeFile(
      path.join(projectDir, 'media', 'images', '77_fresh_unbacked.png'),
      Buffer.from('BRAND_NEW_AI_IMAGE_NOT_BACKED_UP')
    );
    const optOutRes = await resetProjectPlanAndMediaOnDisk(slug, mockProjectsRoot, {
      backupAiImagesToLibrary: false,
      localLibraryJsonPath: mockLibraryJsonPath,
    });
    assert.equal(optOutRes.backedUpAiImages, 0);
    assert.equal(optOutRes.backupDir, undefined);
    assert.equal((await fsp.readdir(expectedBackupDir)).length, 3);
    console.log('[PASS] Test 6: backupAiImagesToLibrary=false skips backup cleanly');

    console.log('\n✅ ALL studio-defaults & AI image backup tests PASSED!');
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
