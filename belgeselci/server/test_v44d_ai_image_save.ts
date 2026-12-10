/**
 * Isolated Regression & Unit Test Suite for v4.4-D — AI Image Replacement Instant Atomic Save:
 *   - Runs strictly inside `os.tmpdir()` with 0 live LLM/API calls and full cleanup in `finally`.
 *   - Verifies canonical path consistency (`filename` + `imagePath`) and zero ghost aliases
 *     (`aiImagePath`, `localPath`, `mediaPath`, `assetPath`, `videoClips`) when replacing an `ai_image` scene.
 *   - Verifies `buildTimelineJson` writes clean canonical fields to disk via `writeJsonFileAtomic` +
 *     `withProjectTimelineLock` + `readJsonWithRetry`.
 *   - Verifies `createSerializedTimelineSaver` eliminates race conditions on rapid consecutive edits.
 *   - Verifies `Step2Timeline.tsx` & `StockMediaPickerDrawer.tsx` UI feedback (`✓ Kaydedildi`,
 *     explicit error surfacing, HTTP 409 duplicate shield preservation).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  applySceneMediaReplacement,
  createSerializedTimelineSaver,
} from '../src/utils/sceneMediaReplace.ts';
import { buildTimelineJson } from '../src/utils/exportBundle.ts';
import {
  readJsonWithRetry,
  withProjectTimelineLock,
  writeJsonFileAtomic,
} from './timelineIo.ts';
import type { TimelineScene } from '../src/types/editor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');

async function testAiImageReplacementAndAtomicSave() {
  console.log('[TEST 1] ai_image (#96) canonical replacement + zero ghost fields + atomic disk save...');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v44d_ai_image_save_'));

  try {
    const initialScenes: TimelineScene[] = [
      {
        id: 'scene_095',
        orderNumber: 95,
        filename: 'media/images/95_stone_pillar.jpg',
        imagePath: 'media/images/95_stone_pillar.jpg',
        cleanTitle: 'T Biçimli Dikilitaş',
        startSec: 940,
        endSec: 952,
        durationSec: 12,
        renderDurationSec: 13,
        zoomDirection: 'yakinlas',
        startScale: 1.0,
        endScale: 1.04,
        matchedExcerpt: 'Dikilitaşlar yükseliyor.',
        mediaType: 'ai_image',
        cameraMotion: 'zoom_in',
        status: 'ready',
      },
      {
        id: 'scene_096',
        orderNumber: 96,
        filename: 'media/images/96_old_ai_ghost.png',
        imagePath: 'media/images/96_old_ai_ghost.png',
        aiImagePath: 'media/images/96_old_ai_ghost.png',
        localPath: 'media/images/96_old_ai_ghost.png',
        mediaPath: 'media/images/96_old_ai_ghost.png',
        assetPath: 'media/images/96_old_ai_ghost.png',
        videoClips: [{ path: 'media/stock/96_stale.mp4' }],
        cleanTitle: 'Antik Gökyüzü Gözlemi',
        startSec: 952,
        endSec: 964,
        durationSec: 12,
        renderDurationSec: 12,
        zoomDirection: 'uzaklas',
        startScale: 1.04,
        endScale: 1.0,
        matchedExcerpt: 'Yıldızların döngüsü taşlara kazındı.',
        mediaType: 'ai_image',
        cameraMotion: 'zoom_out',
        status: 'ready',
      },
    ];

    const downloaded = {
      relativePath: 'media/images/96_local.jpg',
      sourceId: 'local_archive_img_96',
      sourceFile: 'gobeklitepe_night_sky.jpg',
    };
    const candidate = {
      id: 'local_archive_img_96',
      source: 'local' as const,
      mediaKind: 'image' as const,
      title: 'Night Sky Over Ancient Ruins',
      author: 'Arşiv',
      license: 'Kişisel Arşiv',
      filename: 'gobeklitepe_night_sky.jpg',
      downloadUrl: 'local://local_archive_img_96',
    };

    const { patch, nextScenes, resolvedIndex } = applySceneMediaReplacement(
      initialScenes,
      1,
      initialScenes[1],
      downloaded,
      candidate,
      'replace'
    );

    assert.equal(resolvedIndex, 1);
    assert.equal(patch.filename, 'media/images/96_local.jpg');
    assert.equal(patch.imagePath, 'media/images/96_local.jpg');
    assert.equal(patch.aiImagePath, undefined);
    assert.equal(patch.localPath, undefined);
    assert.equal(patch.mediaPath, undefined);
    assert.equal(patch.assetPath, undefined);
    assert.deepEqual(patch.videoClips, []);
    assert.equal(patch.status, 'ready');
    assert.equal(patch.candidatesUsed?.length, 1);
    assert.equal(patch.candidatesUsed?.[0].id, 'local_archive_img_96');

    const replacedScene = nextScenes[1];
    assert.equal(replacedScene.filename, 'media/images/96_local.jpg');
    assert.equal(replacedScene.imagePath, 'media/images/96_local.jpg');
    assert.equal(replacedScene.aiImagePath, undefined);

    // Build canonical timeline.json payload & write atomically into os.tmpdir()
    const payload = buildTimelineJson('anlatim.mp3', 964, 0.0025, nextScenes);
    const outScene96 = payload.scenes[1] as Record<string, unknown>;
    assert.equal(outScene96.filename, 'media/images/96_local.jpg');
    assert.equal(outScene96.imagePath, 'media/images/96_local.jpg');
    assert.equal('aiImagePath' in outScene96, false);
    assert.equal('localPath' in outScene96, false);
    assert.equal('mediaPath' in outScene96, false);
    assert.equal('assetPath' in outScene96, false);
    assert.equal('videoClips' in outScene96, false);

    const timelinePath = path.join(tmpDir, 'timeline.json');
    await withProjectTimelineLock('tmp_test_slug', async () => {
      await writeJsonFileAtomic(timelinePath, payload);
    });

    const reloaded = await readJsonWithRetry<{ scenes: Array<Record<string, unknown>> }>(
      timelinePath
    );
    assert.equal(reloaded.scenes[1].filename, 'media/images/96_local.jpg');
    assert.equal(reloaded.scenes[1].imagePath, 'media/images/96_local.jpg');
    assert.equal(reloaded.scenes[1].aiImagePath, undefined);
    console.log('   PASS: Canonical fields synced, ghost aliases purged, atomic timeline.json verified.');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testSerializedSaveQueuePreventsRaceCondition() {
  console.log('[TEST 2] createSerializedTimelineSaver FIFO race-condition shield...');
  const saver = createSerializedTimelineSaver();
  const trace: string[] = [];
  let diskValue = '';

  const p1 = saver.enqueue(async () => {
    trace.push('save1_start');
    assert.equal(saver.isPending(), true);
    await new Promise((r) => setTimeout(r, 40));
    diskValue = 'media/images/96_first.jpg';
    trace.push('save1_end');
    return diskValue;
  });

  const p2 = saver.enqueue(async () => {
    trace.push('save2_start');
    await new Promise((r) => setTimeout(r, 5));
    diskValue = 'media/images/96_second_final.jpg';
    trace.push('save2_end');
    return diskValue;
  });

  await Promise.all([p1, p2]);
  assert.deepEqual(trace, ['save1_start', 'save1_end', 'save2_start', 'save2_end']);
  assert.equal(diskValue, 'media/images/96_second_final.jpg');
  assert.equal(saver.isPending(), false);
  console.log('   PASS: FIFO save serialization guaranteed final state on disk.');
}

async function testStep2AndPickerContracts() {
  console.log('[TEST 3] Step2Timeline.tsx & StockMediaPickerDrawer.tsx UI/error/409 contract check...');
  const step2Src = await fs.readFile(
    path.join(BELGESELCI_ROOT, 'src', 'components', 'Step2Timeline.tsx'),
    'utf-8'
  );
  const pickerSrc = await fs.readFile(
    path.join(BELGESELCI_ROOT, 'src', 'components', 'StockMediaPickerDrawer.tsx'),
    'utf-8'
  );

  assert.ok(step2Src.includes('applySceneMediaReplacement('), 'Step2Timeline must use applySceneMediaReplacement');
  assert.ok(step2Src.includes('mediaSaveQueueRef.current.enqueue('), 'Step2Timeline must serialize media saves');
  assert.ok(step2Src.includes('✓ Kaydedildi'), 'Step2Timeline must display green ✓ Kaydedildi badge');
  assert.ok(step2Src.includes('Kaydediliyor...'), 'Step2Timeline must display saving state');
  assert.ok(step2Src.includes("notifyError('Medya diske kaydedilemedi'"), 'Step2Timeline must surface save errors explicitly');
  assert.ok(pickerSrc.includes('await onSelectDownloaded('), 'StockMediaPickerDrawer must await atomic save');
  assert.ok(pickerSrc.includes('StockDuplicateMediaError'), 'HTTP 409 duplicate media shield must stay intact');
  console.log('   PASS: Step2Timeline + StockMediaPickerDrawer badges, error alerts & 409 shield verified.');
}

async function main() {
  await testAiImageReplacementAndAtomicSave();
  await testSerializedSaveQueuePreventsRaceCondition();
  await testStep2AndPickerContracts();
  console.log('\nALL v4.4-D AI IMAGE ATOMIC SAVE TESTS PASSED!');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
