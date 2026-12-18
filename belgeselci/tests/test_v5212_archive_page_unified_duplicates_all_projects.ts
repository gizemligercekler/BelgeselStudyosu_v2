/**
 * Isolated 0-API verification test for Belgesel Stüdyosu v5.2.12:
 *   1. `exportAllProjectsMediaToArchive` (Copy-Only, All Projects):
 *      - Scans 2 synthetic projects (`proje_alfa`, `proje_beta`) under `os.tmpdir()`.
 *      - Includes valid media from `media/images`, `media/ai_video`, `media/stock` (>= 1024 B).
 *      - Strictly excludes `media/motion/`, `media/music/`, `output/`, non-media extensions,
 *        and `< 1024 B` corrupt files.
 *      - Deduplicates by SHA-256 against existing files in `media-library/`, `local_library.json`,
 *        and cross-project duplicates.
 *      - Copies ONLY missing new files into `media-library/yeni_kategoriler/<slug>_<subFolder>_<file>`.
 *      - Verifies 100% Copy-Only safety (all source files inside `projects/` remain untouched byte-for-byte).
 *      - Verifies idempotent 2nd run copies 0 new files.
 *   2. Unified `Benzer / İkiz` backend & UI logic (no `Tekrar` chip, zero double-counting):
 *      - Creates exact SHA-256 duplicates + perceptual `dHash` resized twin (real FFmpeg) + unrelated image.
 *      - Verifies `listArchiveItems({ filters: { quality: 'visual_similar' } })` returns BOTH exact
 *        SHA-256 duplicates and perceptual `dHash` twins together, and `stats.unifiedSimilarCount`
 *        counts unique items without double-counting even when an item belongs to both sets.
 *      - Verifies `Tekrar` chip is removed from `StockMediaPickerDrawer.tsx`, unified `🪞 Benzer / İkiz`
 *        chip is present, and SHA-256 dedupe button is labeled `🧹 Birebir Kopyaları Temizle`.
 *   3. Persistent Full-Page Archive View (`activeView: 'archive'`, `pageMode`, `hidden` CSS, TopBar live badge):
 *      - Verifies `TopBar.tsx` defines `AppView = 'editor' | 'transcribe' | 'archive'` with active
 *        golden styling and `topbar-archive-busy-badge`.
 *      - Verifies `App.tsx` renders persistent `StockMediaPickerDrawer` with `pageMode` inside
 *        `className={activeView === 'archive' ? 'block' : 'hidden'}` (never unmounts on tab switch)
 *        and removes the old popup `archiveManagerOpen` modal.
 *      - Verifies `StockMediaPickerDrawer.tsx` omits backdrop / outside-click / X close button in `pageMode`,
 *        locks accidental backdrop close when a background task is active in modal mode, and wires
 *        `📦 Tüm Projelerdeki Medyaları Kütüphaneye Aktar` -> `/api/archive/export-all-projects`
 *        while keeping legacy `/api/projects/:slug/archive/export-approved` intact.
 *   4. Offline User Guide invariants (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.12`).
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  exportAllProjectsMediaToArchive,
  listArchiveItems,
  scanArchiveVisualDuplicates,
} from '../server/mediaArchiveManager.ts';
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../server/qualityAuditor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function runFfmpeg(ffmpegBin: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      ffmpegBin,
      ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args],
      { timeout: 30_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, _stdout, stderr) => {
        if (err) {
          reject(new Error(`ffmpeg failed: ${stderr || err.message}`));
          return;
        }
        resolve();
      }
    );
  });
}

async function sha256File(filePath: string): Promise<string> {
  const bytes = await fsp.readFile(filePath);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function writeSyntheticBytes(filePath: string, seed: string, sizeBytes: number): Promise<void> {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const buf = Buffer.alloc(sizeBytes);
  let offset = 0;
  let block = 0;
  while (offset < sizeBytes) {
    const hash = crypto.createHash('sha256').update(`${seed}:${block}`).digest();
    hash.copy(buf, offset, 0, Math.min(hash.length, sizeBytes - offset));
    offset += hash.length;
    block += 1;
  }
  await fsp.writeFile(filePath, buf);
}

async function main(): Promise<void> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci-v5212-'));
  const ffmpegBin = resolveFfmpegBinary();
  const ffprobeBin = resolveFfprobeBinary();
  let passed = 0;

  try {
    // =========================================================================
    // 1. Copy-Only `exportAllProjectsMediaToArchive` across 2 synthetic projects
    // =========================================================================
    {
      const projectsRoot = path.join(tempRoot, 'projects');
      const mediaLibRoot = path.join(tempRoot, 'media-library');
      const localLibJson = path.join(mediaLibRoot, 'local_library.json');

      await fsp.mkdir(path.join(mediaLibRoot, 'Antik_Mimari'), { recursive: true });

      // Existing file already in media-library/ (must be skipped as SHA-256 duplicate)
      const existingArchiveImg = path.join(mediaLibRoot, 'Antik_Mimari', 'zaten_arsivde.jpg');
      await writeSyntheticBytes(existingArchiveImg, 'already-in-archive-img', 4096);
      const existingArchiveSha = await sha256File(existingArchiveImg);

      // Project A: valid images, ai_video, stock + existing dup + corrupt <1KB + excluded motion/music/output
      const projA = path.join(projectsRoot, 'proje_alfa');
      const aImg1 = path.join(projA, 'media', 'images', 'tapinak_sahnesi.png');
      const aImgExistingDup = path.join(projA, 'media', 'images', 'kopya_zaten_var.jpg');
      const aImgCorrupt = path.join(projA, 'media', 'images', 'bozuk_kucuk.png');
      const aImgTxtIgnored = path.join(projA, 'media', 'images', 'notlar.txt');
      const aAiVid = path.join(projA, 'media', 'ai_video', 'bulut_hareketi.mp4');
      const aStockVid = path.join(projA, 'media', 'stock', 'col_ruzgari.webm');
      const aMotionExcluded = path.join(projA, 'media', 'motion', 'harita_animasyon.mp4');
      const aMusicExcluded = path.join(projA, 'media', 'music', 'arka_plan_muzik.mp4');
      const aOutputExcluded = path.join(projA, 'output', 'belgesel_1080p.mp4');

      await writeSyntheticBytes(aImg1, 'proj-a-img-1', 4096);
      await fsp.copyFile(existingArchiveImg, aImgExistingDup);
      await writeSyntheticBytes(aImgCorrupt, 'corrupt-small', 512); // < 1024 B -> MUST be excluded
      await writeSyntheticBytes(aImgTxtIgnored, 'plain-text', 2048); // non-media -> MUST be excluded
      await writeSyntheticBytes(aAiVid, 'proj-a-aivid-1', 8192);
      await writeSyntheticBytes(aStockVid, 'proj-a-stock-1', 6144);
      await writeSyntheticBytes(aMotionExcluded, 'proj-a-motion-excl', 8192);
      await writeSyntheticBytes(aMusicExcluded, 'proj-a-music-excl', 8192);
      await writeSyntheticBytes(aOutputExcluded, 'proj-a-output-excl', 12288);

      // Project B: 1 new stock image + 1 cross-project duplicate of aImg1 + 1 new ai_video (.mkv)
      const projB = path.join(projectsRoot, 'proje_beta');
      const bStockImg = path.join(projB, 'media', 'stock', 'antik_liman.webp');
      const bCrossProjDup = path.join(projB, 'media', 'images', 'alfa_ile_ayni.png');
      const bAiVidMkv = path.join(projB, 'media', 'ai_video', 'gece_yildizlari.mkv');
      const bOutputExcluded = path.join(projB, 'output', 'trailer_60s_1080p.mp4');

      await writeSyntheticBytes(bStockImg, 'proj-b-stock-img', 5120);
      await fsp.mkdir(path.dirname(bCrossProjDup), { recursive: true });
      await fsp.copyFile(aImg1, bCrossProjDup);
      await writeSyntheticBytes(bAiVidMkv, 'proj-b-aivid-mkv', 7168);
      await writeSyntheticBytes(bOutputExcluded, 'proj-b-output-excl', 10240);

      // Snapshot original project files & SHA-256 to prove 100% Copy-Only safety
      const trackedProjectFiles = [
        aImg1,
        aImgExistingDup,
        aImgCorrupt,
        aImgTxtIgnored,
        aAiVid,
        aStockVid,
        aMotionExcluded,
        aMusicExcluded,
        aOutputExcluded,
        bStockImg,
        bCrossProjDup,
        bAiVidMkv,
        bOutputExcluded,
      ];
      const beforeShas = new Map<string, string>();
      for (const f of trackedProjectFiles) {
        beforeShas.set(f, await sha256File(f));
      }

      const res1 = await exportAllProjectsMediaToArchive({
        projectsRoot,
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
      });

      assert.equal(res1.ok, true);
      assert.equal(res1.copyOnly, true);
      assert.equal(res1.scannedProjects, 2);
      assert.deepEqual(res1.scannedProjectSlugs, ['proje_alfa', 'proje_beta']);
      assert.equal(
        res1.copiedCount,
        5,
        'Expected exactly 5 new valid media files (3 from proje_alfa + 2 from proje_beta)'
      );
      assert.equal(
        res1.skippedDuplicateCount,
        2,
        'Expected 2 skipped duplicates (1 existing in media-library + 1 cross-project duplicate)'
      );
      assert.equal(
        res1.skippedCorruptOrExcludedCount,
        2,
        'Expected 2 skipped corrupt/non-media files (<1KB png + .txt)'
      );
      assert.equal(res1.targetDirRelPath, 'yeni_kategoriler');

      // Verify all copied files landed inside media-library/yeni_kategoriler/ with <slug>_<subFolder>_<name>
      for (const item of res1.copiedItems) {
        assert.ok(
          item.copiedRelPath.startsWith('yeni_kategoriler/'),
          `Copied item must land in yeni_kategoriler/: ${item.copiedRelPath}`
        );
        const destAbs = path.join(mediaLibRoot, item.copiedRelPath);
        assert.equal(fs.existsSync(destAbs), true, `Copied file must exist on disk: ${destAbs}`);
        assert.notEqual(item.sha256, existingArchiveSha, 'Existing archive hash must not be re-copied');
      }

      // Ensure NO motion / music / output files were copied
      const copiedNames = res1.copiedItems.map((it) => it.copiedRelPath).join(' | ');
      assert.ok(!copiedNames.includes('harita_animasyon'), 'media/motion must NEVER be copied');
      assert.ok(!copiedNames.includes('arka_plan_muzik'), 'media/music must NEVER be copied');
      assert.ok(!copiedNames.includes('belgesel_1080p'), 'output/ must NEVER be copied');
      assert.ok(!copiedNames.includes('trailer_60s'), 'output/ trailer must NEVER be copied');
      assert.ok(!copiedNames.includes('bozuk_kucuk'), '<1024B corrupt file must NEVER be copied');

      // Verify ALL source project files remain 100% intact (Copy-Only guarantee)
      for (const f of trackedProjectFiles) {
        assert.equal(fs.existsSync(f), true, `Source project file must NEVER be moved/deleted: ${f}`);
        assert.equal(
          await sha256File(f),
          beforeShas.get(f),
          `Source project file must remain byte-identical: ${f}`
        );
      }

      // 2nd run must be 100% idempotent (0 copied, all 7 valid project media skipped as already in library)
      const res2 = await exportAllProjectsMediaToArchive({
        projectsRoot,
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(res2.copiedCount, 0, 'Second run must copy 0 files (already in yeni_kategoriler/)');
      assert.equal(res2.skippedDuplicateCount, 7, 'All 7 valid project media must be recognized as duplicates');

      passed += 1;
      console.log(
        `PASS [1/4]: Copy-Only exportAllProjectsMediaToArchive verified | Run1: copied=${res1.copiedCount}, dupSkipped=${res1.skippedDuplicateCount}, corruptSkipped=${res1.skippedCorruptOrExcludedCount} | Run2: copied=0, dupSkipped=${res2.skippedDuplicateCount}`
      );
    }

    // =========================================================================
    // 2. Unified `Benzer / İkiz` (SHA-256 + Perceptual dHash, zero double-count)
    // =========================================================================
    {
      const mediaLibRoot = path.join(tempRoot, 'unified-library');
      const localLibJson = path.join(mediaLibRoot, 'local_library.json');
      await fsp.mkdir(path.join(mediaLibRoot, 'Antik_Mimari'), { recursive: true });
      await fsp.mkdir(path.join(mediaLibRoot, 'Col_ve_Doga'), { recursive: true });

      const basePng = path.join(mediaLibRoot, 'Antik_Mimari', 'sutun_orijinal.png');
      const exactCopyPng = path.join(mediaLibRoot, 'Antik_Mimari', 'sutun_birebir_kopya.png');
      const resizedTwinJpg = path.join(mediaLibRoot, 'Antik_Mimari', 'sutun_kucultulmus.jpg');
      const pureExactA = path.join(mediaLibRoot, 'Col_ve_Doga', 'vadi_kopya_a.png');
      const pureExactB = path.join(mediaLibRoot, 'Col_ve_Doga', 'vadi_kopya_b.png');
      const uniqueImg = path.join(mediaLibRoot, 'Col_ve_Doga', 'tamamen_farkli.png');

      // Rich synthetic image 1 (base + exact SHA-256 copy + resized JPEG perceptual twin -> tests overlap dedupe!)
      await runFfmpeg(ffmpegBin, [
        '-f',
        'lavfi',
        '-i',
        "color=c=#182438:s=960x720:d=1,geq=r='clip(110+85*sin(X/62+Y/135)*cos(Y/78)+65*gt(X,340)*lt(X,610)*gt(Y,170)*lt(Y,530)-45*gt(X,120)*lt(X,310)*gt(Y,390)*lt(Y,640),0,255)':g='clip(105+75*cos(X/74-Y/92)+55*gt(X,440)*lt(X,730)*gt(Y,260)*lt(Y,560),0,255)':b='clip(95+70*sin((X+Y)/68)+50*gt(X,220)*lt(X,470)*gt(Y,120)*lt(Y,360),0,255)'",
        '-frames:v',
        '1',
        basePng,
      ]);
      await fsp.copyFile(basePng, exactCopyPng);
      await runFfmpeg(ffmpegBin, ['-i', basePng, '-vf', 'scale=640:480', '-q:v', '6', resizedTwinJpg]);

      // Rich synthetic image 2 (pure SHA-256 duplicate pair only)
      await runFfmpeg(ffmpegBin, [
        '-f',
        'lavfi',
        '-i',
        "color=c=#d8ccb8:s=960x720:d=1,geq=r='clip(180-120*gt(X,80)*lt(X,420)*gt(Y,60)*lt(Y,340)+70*gt(X,560)*lt(X,880)*gt(Y,420)*lt(Y,680)-60*sin(Y/35),0,255)':g='clip(150-100*gt(X,520)*lt(X,880)*gt(Y,80)*lt(Y,320)+60*cos(X/30),0,255)':b='clip(140-90*gt(X,140)*lt(X,500)*gt(Y,440)*lt(Y,690),0,255)'",
        '-frames:v',
        '1',
        pureExactA,
      ]);
      await fsp.copyFile(pureExactA, pureExactB);

      // Unrelated unique image 3 (diagonal high-contrast stripes)
      await runFfmpeg(ffmpegBin, [
        '-f',
        'lavfi',
        '-i',
        "color=c=#203020:s=960x720:d=1,geq=r='clip(40+190*gt(mod(X+Y,240),120),0,255)':g='clip(60+160*gt(mod(X*2-Y,280),140),0,255)':b='clip(50+170*gt(mod(Y,180),90),0,255)'",
        '-frames:v',
        '1',
        uniqueImg,
      ]);

      await scanArchiveVisualDuplicates({
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
        ffmpegBin,
        ffprobeBin,
      });

      const unified = await listArchiveItems({
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
        filters: { quality: 'visual_similar' },
      });

      assert.equal(unified.stats.total, 6);
      assert.equal(unified.stats.duplicates, 4, '4 items are exact SHA-256 duplicates (2+2)');
      assert.equal(unified.stats.extraDuplicates, 2, '2 extra exact copies can be auto-cleaned');
      assert.equal(unified.stats.visualSimilarCount, 3, '3 items belong to the perceptual dHash group');
      // Unique union of {basePng, exactCopyPng, resizedTwinJpg, pureExactA, pureExactB} = 5 (NOT 4+3=7!)
      assert.equal(
        unified.stats.unifiedSimilarCount,
        5,
        'unifiedSimilarCount must deduplicate overlapping SHA-256 + dHash items (5 unique, never 7)'
      );
      assert.equal(unified.items.length, 5, 'visual_similar filter must return all 5 unique twin/duplicate items');
      assert.ok(
        !unified.items.some((it) => it.filename === 'tamamen_farkli.png'),
        'Unrelated unique image must NOT appear in Benzer / İkiz'
      );

      passed += 1;
      console.log(
        `PASS [2/4]: Unified Benzer / İkiz verified | exactDups=${unified.stats.duplicates}, visualTwins=${unified.stats.visualSimilarCount}, unifiedUnique=${unified.stats.unifiedSimilarCount} (0 double-count)`
      );
    }

    // =========================================================================
    // 3. Full-Page Archive, Persistent `hidden` Mount, Unified UI & API Wiring
    // =========================================================================
    {
      const topBarSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'TopBar.tsx'),
        'utf-8'
      );
      const appSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'src', 'App.tsx'), 'utf-8');
      const drawerSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'StockMediaPickerDrawer.tsx'),
        'utf-8'
      );
      const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');

      // TopBar checks
      assert.ok(
        topBarSrc.includes("export type AppView = 'editor' | 'transcribe' | 'archive'"),
        'TopBar must define archive in AppView'
      );
      assert.ok(
        topBarSrc.includes('topbar-archive-btn') && topBarSrc.includes('topbar-archive-busy-badge'),
        'TopBar must expose active archive button & live background busy badge'
      );

      // App.tsx persistent full-page mount (never unmounts when switching views)
      assert.ok(
        appSrc.includes("if (raw === 'archive') return 'archive';"),
        'App.tsx loadSavedView must support archive view'
      );
      assert.ok(
        appSrc.includes("className={activeView === 'archive' ? 'block' : 'hidden'}"),
        'App.tsx must keep archive view mounted via hidden CSS so background tasks continue uninterrupted'
      );
      assert.ok(
        appSrc.includes('pageMode') && appSrc.includes('onBackgroundBusyChange={setArchiveBackgroundStatus}'),
        'App.tsx must mount StockMediaPickerDrawer in pageMode and wire live background status to TopBar'
      );
      assert.ok(
        !appSrc.includes('archiveManagerOpen'),
        'Old popup archiveManagerOpen modal state must be completely removed from App.tsx'
      );

      // StockMediaPickerDrawer unified tab + pageMode + copy-only all-projects button
      assert.ok(
        !drawerSrc.includes("id: 'duplicate'"),
        'Old Tekrar (duplicate) filter chip must be completely removed from StockMediaPickerDrawer.tsx'
      );
      assert.ok(
        !drawerSrc.includes('Tekrar ('),
        'Old Tekrar chip label must not exist in StockMediaPickerDrawer.tsx'
      );
      assert.ok(
        drawerSrc.includes('🪞 Benzer / İkiz ('),
        'Unified Benzer / İkiz chip must exist'
      );
      assert.ok(
        drawerSrc.includes('🧹 Birebir Kopyaları Temizle ('),
        'Exact SHA-256 dedupe button must be labeled Birebir Kopyaları Temizle'
      );
      assert.ok(
        drawerSrc.includes('%100 Birebir Kopya'),
        'Unified Benzer / İkiz must badge exact SHA-256 duplicates as %100 Birebir Kopya'
      );
      assert.ok(
        drawerSrc.includes('📦 Tüm Projelerdeki Medyaları Kütüphaneye Aktar'),
        'Drawer must show All-Projects Copy-Only button'
      );
      assert.ok(
        drawerSrc.includes('!pageMode && onClose') &&
          drawerSrc.includes('if (!hasActiveArchiveTask) onClose?.()'),
        'pageMode must not render close button and modal backdrop close must lock while busy'
      );

      // Server routes (new + legacy backwards compatibility)
      assert.ok(
        serverSrc.includes("app.post('/api/archive/export-all-projects'"),
        'server.ts must expose POST /api/archive/export-all-projects'
      );
      assert.ok(
        serverSrc.includes("app.post('/api/projects/:slug/archive/export-approved'"),
        'server.ts must preserve legacy /api/projects/:slug/archive/export-approved route'
      );

      passed += 1;
      console.log(
        'PASS [3/4]: Full-page activeView=archive, persistent hidden mount, TopBar busy badge, unified Benzer/İkiz & export-all-projects wiring verified'
      );
    }

    // =========================================================================
    // 4. Offline User Guide Invariants
    // =========================================================================
    {
      const guideHtml = await fsp.readFile(
        path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      const externalCdnMatches = guideHtml.match(/<(?:script|link)\b[^>]+https?:\/\//gi) ?? [];
      assert.equal(externalCdnMatches.length, 0, 'User guide must remain 100% offline (0 CDN links)');
      const inlineSvgCount = (guideHtml.match(/<svg\b/gi) ?? []).length;
      assert.ok(inlineSvgCount >= 9, `User guide must keep >= 9 inline SVGs (found ${inlineSvgCount})`);
      assert.ok(guideHtml.includes('v4.8.2'), 'v4.8.2 entry must remain preserved');
      assert.ok(guideHtml.includes('(00:23)'), '(00:23) anchor must remain preserved');
      assert.ok(guideHtml.includes('v5.2.12'), 'v5.2.12 documentation must be present');

      passed += 1;
      console.log(
        `PASS [4/4]: Offline user guide invariants verified (0 CDN, ${inlineSvgCount} inline <svg>, v4.8.2, (00:23), v5.2.12)`
      );
    }

    console.log(`\nALL v5.2.12 CHECKS PASSED (${passed}/4)`);
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
