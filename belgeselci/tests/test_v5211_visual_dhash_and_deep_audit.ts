/**
 * Isolated 0-API synthetic FFmpeg verification test for Belgesel Stüdyosu v5.2.11:
 *   1. Synthetic Image Perceptual Twins (`fullDHash` + `centerDHash`):
 *      - Base 4:3 PNG vs resized/re-encoded JPEG copy -> `"Görsel İkiz (Format/Boyut)"`
 *      - Base 4:3 PNG vs horizontally expanded 4:3 -> 16:9 copy (Nano Banana outpaint simulation)
 *        -> `"16:9 Genişletilmiş / Kırpılmış İkiz"`
 *      - Completely different synthetic 4:3 PNG -> zero false positives!
 *   2. Synthetic Trimmed Video Twins (multi-frame `frameDHashes` via real FFmpeg):
 *      - 4.0s moving synthetic MP4 vs 2.4s trimmed copy (0.8s cut from start + 0.8s from end,
 *        re-encoded so SHA-256 differs) -> `"Kesilmiş Video İkizi"`
 *      - Completely different 4.0s moving synthetic MP4 -> zero false positives!
 *   3. Persistent atomic cache (`visual_fingerprints.cache.json`), 100% cache-hit on re-scan,
 *      `_nano_banana_16_9_paket/` exclusion, `.gitignore` guard, & `listArchiveItems` integration.
 *   4. Resumable Deep Archive Audit (`runDeepArchiveAudit`, mock Vision invoker, 0 live API):
 *      - 4 items: Call 1 audits first 2 (`verifiedCount=1`, `fixedCount=1`, wrong category moved &
 *        renamed cleanly inside root-jail, `remainingCount=2`); Call 2 resumes remaining 2
 *        (`onlyUnaudited: true`, `remainingCount=0`); Call 3 resets with `resetAuditMarks: true`.
 *   5. UI/API wiring & offline user guide invariants (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.11`).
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
  listArchiveItems,
  NANO_BANANA_PACK_DIR_NAME,
  runDeepArchiveAudit,
  scanArchiveVisualDuplicates,
} from '../server/mediaArchiveManager.ts';
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../server/qualityAuditor.ts';
import {
  compareImageVisualFingerprints,
  compareVideoFrameDHashes,
  computeImageVisualFingerprint,
  computeVideoVisualFingerprint,
  getVisualFingerprintCachePath,
} from '../server/services/mediaVisualSimilarity.ts';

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

async function main(): Promise<void> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci-v5211-'));
  const ffmpegBin = resolveFfmpegBinary();
  const ffprobeBin = resolveFfprobeBinary();
  let passed = 0;

  try {
    // =========================================================================
    // 1. Synthetic Images (PNG->JPEG resize + 4:3->16:9 expand + Unrelated)
    // =========================================================================
    const mediaLibRoot = path.join(tempRoot, 'media-library');
    const localLibJson = path.join(mediaLibRoot, 'local_library.json');
    await fsp.mkdir(path.join(mediaLibRoot, 'Antik_Mimari'), { recursive: true });
    await fsp.mkdir(path.join(mediaLibRoot, 'Col_ve_Doga'), { recursive: true });

    const baseImgPath = path.join(mediaLibRoot, 'Antik_Mimari', 'tapinak_4x3.png');
    const resizedJpgPath = path.join(mediaLibRoot, 'Antik_Mimari', 'tapinak_kucultulmus.jpg');
    const expanded16x9Path = path.join(mediaLibRoot, 'Antik_Mimari', 'tapinak_16x9_genis.png');
    const unrelatedImgPath = path.join(mediaLibRoot, 'Col_ve_Doga', 'farkli_manzara_4x3.png');

    // Generate rich asymmetric 960x720 4:3 synthetic base image
    await runFfmpeg(ffmpegBin, [
      '-f',
      'lavfi',
      '-i',
      "color=c=#182438:s=960x720:d=1,geq=r='clip(110+85*sin(X/62+Y/135)*cos(Y/78)+65*gt(X,340)*lt(X,610)*gt(Y,170)*lt(Y,530)-45*gt(X,120)*lt(X,310)*gt(Y,390)*lt(Y,640),0,255)':g='clip(105+75*cos(X/74-Y/92)+55*gt(X,440)*lt(X,730)*gt(Y,260)*lt(Y,560),0,255)':b='clip(95+70*sin((X+Y)/68)+50*gt(X,220)*lt(X,470)*gt(Y,120)*lt(Y,360),0,255)'",
      '-frames:v',
      '1',
      baseImgPath,
    ]);

    // Copy A: Convert PNG -> compressed resized JPEG (640x480)
    await runFfmpeg(ffmpegBin, [
      '-i',
      baseImgPath,
      '-vf',
      'scale=640:480',
      '-q:v',
      '6',
      resizedJpgPath,
    ]);

    // Copy B: Horizontally expand 4:3 (960x720) -> 16:9 (1280x720) with textured sidebars (Nano Banana simulation)
    await runFfmpeg(ffmpegBin, [
      '-i',
      baseImgPath,
      '-filter_complex',
      "color=c=#3a2618:s=1280x720:d=1,geq=r='clip(120+60*sin(X/28),0,255)':g='clip(90+45*cos(Y/32),0,255)':b='clip(70+35*sin((X-Y)/24),0,255)'[bg];[bg][0:v]overlay=(W-w)/2:0",
      '-frames:v',
      '1',
      expanded16x9Path,
    ]);

    // Unrelated 4:3 image with completely different high-contrast spatial layout
    await runFfmpeg(ffmpegBin, [
      '-f',
      'lavfi',
      '-i',
      "color=c=#d8ccb8:s=960x720:d=1,geq=r='clip(180-120*gt(X,80)*lt(X,420)*gt(Y,60)*lt(Y,340)+70*gt(X,560)*lt(X,880)*gt(Y,420)*lt(Y,680)-60*sin(Y/35),0,255)':g='clip(150-100*gt(X,520)*lt(X,880)*gt(Y,80)*lt(Y,320)+60*cos(X/30),0,255)':b='clip(140-90*gt(X,140)*lt(X,500)*gt(Y,440)*lt(Y,690),0,255)'",
      '-frames:v',
      '1',
      unrelatedImgPath,
    ]);

    const shaBase = await sha256File(baseImgPath);
    const shaJpg = await sha256File(resizedJpgPath);
    const sha16x9 = await sha256File(expanded16x9Path);
    const shaUnrelated = await sha256File(unrelatedImgPath);
    assert.notEqual(shaBase, shaJpg, 'PNG and resized JPEG must have different SHA-256');
    assert.notEqual(shaBase, sha16x9, '4:3 PNG and 16:9 expanded PNG must have different SHA-256');
    assert.notEqual(shaBase, shaUnrelated, 'Unrelated image must have different SHA-256');

    const fpBase = await computeImageVisualFingerprint(baseImgPath, { ffmpegBin });
    const fpJpg = await computeImageVisualFingerprint(resizedJpgPath, { ffmpegBin });
    const fp16x9 = await computeImageVisualFingerprint(expanded16x9Path, { ffmpegBin });
    const fpUnrelated = await computeImageVisualFingerprint(unrelatedImgPath, { ffmpegBin });
    assert.ok(fpBase?.fullDHash && fpBase?.centerDHash, 'Base image dual dHash must succeed');
    assert.ok(fpJpg?.fullDHash && fpJpg?.centerDHash, 'JPEG image dual dHash must succeed');
    assert.ok(fp16x9?.fullDHash && fp16x9?.centerDHash, '16:9 expanded dual dHash must succeed');
    assert.ok(fpUnrelated?.fullDHash && fpUnrelated?.centerDHash, 'Unrelated image dual dHash must succeed');

    const cmpBaseVsJpg = compareImageVisualFingerprints(
      fpBase,
      fpJpg,
      { width: 960, height: 720 },
      { width: 640, height: 480 }
    );
    const cmpBaseVs16x9 = compareImageVisualFingerprints(
      fpBase,
      fp16x9,
      { width: 960, height: 720 },
      { width: 1280, height: 720 }
    );
    const cmpBaseVsUnrelated = compareImageVisualFingerprints(
      fpBase,
      fpUnrelated,
      { width: 960, height: 720 },
      { width: 960, height: 720 }
    );

    assert.equal(cmpBaseVsJpg.isMatch, true, 'PNG vs resized JPEG must match');
    assert.equal(cmpBaseVsJpg.matchReason, 'Görsel İkiz (Format/Boyut)');
    assert.equal(cmpBaseVs16x9.isMatch, true, '4:3 PNG vs 16:9 expanded PNG must match via centerDHash');
    assert.equal(cmpBaseVs16x9.matchReason, '16:9 Genişletilmiş / Kırpılmış İkiz');
    assert.equal(cmpBaseVsUnrelated.isMatch, false, 'Unrelated synthetic image must NOT false-positive');

    passed += 1;
    console.log(
      `PASS [1/5]: Synthetic Image dHash verified | PNG↔JPG: %${cmpBaseVsJpg.similarityPct} (dist=${cmpBaseVsJpg.distance}, "${cmpBaseVsJpg.matchReason}") | 4:3→16:9: %${cmpBaseVs16x9.similarityPct} (dist=${cmpBaseVs16x9.distance}, "${cmpBaseVs16x9.matchReason}") | Unrelated: dist=${cmpBaseVsUnrelated.distance} (no match)`
    );

    // =========================================================================
    // 2. Synthetic Trimmed Video Twins (4.0s vs 0.8s-head/0.8s-tail trimmed 2.4s)
    // =========================================================================
    const videoFullPath = path.join(mediaLibRoot, 'Col_ve_Doga', 'klip_tam_4s.mp4');
    const videoTrimmedPath = path.join(mediaLibRoot, 'Col_ve_Doga', 'klip_kesilmis_2_4s.mp4');
    const videoUnrelatedPath = path.join(mediaLibRoot, 'Col_ve_Doga', 'klip_farkli_4s.mp4');

    // Generate 4.0s moving synthetic MP4 with full-frame temporal motion (shifting asymmetric blocks + waves)
    // so start & end frames have distinct dHashes (non-static cinematic pan simulation)
    await runFfmpeg(ffmpegBin, [
      '-f',
      'lavfi',
      '-i',
      "color=c=#141c2b:s=640x360:d=4:r=25,geq=r='clip(90+85*sin((X+T*110)/58)*cos((Y-T*45)/64)+120*gt(X,mod(T*150,520))*lt(X,mod(T*150,520)+110)*gt(Y,50)*lt(Y,260),0,255)':g='clip(85+75*cos((X-T*95)/66+Y/80)+110*gt(X,500-mod(T*130,440))*lt(X,610-mod(T*130,440))*gt(Y,120)*lt(Y,320),0,255)':b='clip(80+70*sin((X+Y+T*80)/52),0,255)'",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      videoFullPath,
    ]);

    // Trim 0.8s from head and 0.8s from tail -> 2.4s clip (re-encoded so SHA-256 differs)
    await runFfmpeg(ffmpegBin, [
      '-ss',
      '0.8',
      '-i',
      videoFullPath,
      '-t',
      '2.4',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '25',
      '-pix_fmt',
      'yuv420p',
      videoTrimmedPath,
    ]);

    // Completely unrelated 4.0s moving synthetic MP4 (diagonal traveling waves + opposite bars)
    await runFfmpeg(ffmpegBin, [
      '-f',
      'lavfi',
      '-i',
      "color=c=#101820:s=640x360:d=4:r=25,geq=r='clip(128+110*sin((X-Y)/32+T*4.5),0,255)':g='clip(128+100*cos((X+2*Y)/48-T*3.2),0,255)':b='clip(128+95*sin(Y/26+T*5.1),0,255)'",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      videoUnrelatedPath,
    ]);

    assert.notEqual(
      await sha256File(videoFullPath),
      await sha256File(videoTrimmedPath),
      'Full 4s video and trimmed 2.4s video must have different SHA-256'
    );

    const fpVidFull = await computeVideoVisualFingerprint(videoFullPath, { ffmpegBin, ffprobeBin });
    const fpVidTrim = await computeVideoVisualFingerprint(videoTrimmedPath, {
      ffmpegBin,
      ffprobeBin,
    });
    const fpVidOther = await computeVideoVisualFingerprint(videoUnrelatedPath, {
      ffmpegBin,
      ffprobeBin,
    });

    assert.ok(fpVidFull && fpVidFull.frameDHashes.length >= 6, 'Full video must extract >= 6 frame dHashes');
    assert.ok(fpVidTrim && fpVidTrim.frameDHashes.length >= 6, 'Trimmed video must extract >= 6 frame dHashes');
    assert.ok(fpVidOther && fpVidOther.frameDHashes.length >= 6, 'Unrelated video must extract >= 6 frame dHashes');

    const cmpVidMatch = compareVideoFrameDHashes(fpVidFull.frameDHashes, fpVidTrim.frameDHashes);
    const cmpVidUnrelated = compareVideoFrameDHashes(
      fpVidFull.frameDHashes,
      fpVidOther.frameDHashes
    );

    assert.equal(cmpVidMatch.isMatch, true, 'Trimmed 2.4s video must match 4.0s parent video');
    assert.ok(cmpVidMatch.matchedFrames >= 2, 'Trimmed video must match on >= 2 distinct frames');
    assert.equal(
      cmpVidUnrelated.isMatch,
      false,
      'Unrelated synthetic moving video must NOT false-positive'
    );

    passed += 1;
    console.log(
      `PASS [2/5]: Synthetic Trimmed Video Multi-Frame dHash verified | 4.0s↔2.4s: %${cmpVidMatch.similarityPct} (matched=${cmpVidMatch.matchedFrames}/${Math.min(fpVidFull.frameDHashes.length, fpVidTrim.frameDHashes.length)}, avgDist=${cmpVidMatch.avgDistance}) | Unrelated: matched=${cmpVidUnrelated.matchedFrames} (no match)`
    );

    // =========================================================================
    // 3. Full Archive Visual Scan + Persistent Cache + `_nano_banana_16_9_paket` Exclusion
    // =========================================================================
    // Place a copy inside _nano_banana_16_9_paket/ to prove strict exclusion
    const nanoPackDir = path.join(mediaLibRoot, NANO_BANANA_PACK_DIR_NAME);
    await fsp.mkdir(nanoPackDir, { recursive: true });
    await fsp.copyFile(baseImgPath, path.join(nanoPackDir, 'tapinak_pack_copy.png'));

    const scan1 = await scanArchiveVisualDuplicates({
      mediaLibraryRoot: mediaLibRoot,
      localLibraryJsonPath: localLibJson,
      ffmpegBin,
      ffprobeBin,
    });

    assert.equal(scan1.ok, true);
    assert.equal(scan1.done, true);
    assert.equal(scan1.totalMediaCount, 7, 'Must scan 4 images + 3 videos (excluding _nano_banana_16_9_paket)');
    assert.equal(scan1.computedNow, 7, 'First scan must compute all 7 fingerprints');
    assert.equal(scan1.groups.length, 2, 'Expected exactly 2 twin groups (1 image group + 1 video group)');

    const imgGroup = scan1.groups.find((g) => g.mediaKind === 'image');
    const vidGroup = scan1.groups.find((g) => g.mediaKind === 'video');
    assert.ok(imgGroup && imgGroup.memberRelPaths.length === 3, 'Image twin group must have 3 members (base + jpg + 16:9)');
    assert.ok(
      !imgGroup.memberRelPaths.some((p) => p.includes('farkli_manzara')),
      'Unrelated image must not be in image twin group'
    );
    assert.ok(
      !imgGroup.memberRelPaths.some((p) => p.includes(NANO_BANANA_PACK_DIR_NAME)),
      '_nano_banana_16_9_paket copy must be strictly excluded'
    );
    assert.ok(vidGroup && vidGroup.memberRelPaths.length === 2, 'Video twin group must have 2 members (4s + trimmed 2.4s)');
    assert.equal(vidGroup.matchReason, 'Kesilmiş Video İkizi');
    assert.ok(
      !vidGroup.memberRelPaths.some((p) => p.includes('klip_farkli')),
      'Unrelated video must not be in video twin group'
    );

    const cachePath = getVisualFingerprintCachePath(mediaLibRoot);
    assert.ok(fs.existsSync(cachePath), 'visual_fingerprints.cache.json must be written atomically');

    // Second scan must hit 100% cache (0 recomputations)
    const scan2 = await scanArchiveVisualDuplicates({
      mediaLibraryRoot: mediaLibRoot,
      localLibraryJsonPath: localLibJson,
      ffmpegBin,
      ffprobeBin,
    });
    assert.equal(scan2.computedNow, 0, 'Unchanged files must be read 100% from visual_fingerprints.cache.json');
    assert.equal(scan2.cachedCount, 7);
    assert.equal(scan2.groups.length, 2);

    // listArchiveItems must surface visual_similar items & stats cleanly without spawning FFmpeg
    const listedVisual = await listArchiveItems({
      mediaLibraryRoot: mediaLibRoot,
      localLibraryJsonPath: localLibJson,
      filters: { quality: 'visual_similar' },
    });
    assert.equal(listedVisual.stats.visualSimilarGroups, 2);
    assert.equal(listedVisual.stats.visualSimilarCount, 5);
    assert.equal(listedVisual.items.length, 5);
    assert.ok(
      listedVisual.items.every((it) => Boolean(it.visualSimilarGroupId && it.visualMatchReason)),
      'Every visual_similar item must carry group ID & match reason'
    );

    // Verify media-library/.gitignore excludes *.cache.json
    const gitignoreSrc = await fsp.readFile(
      path.join(WORKSPACE_ROOT, 'media-library', '.gitignore'),
      'utf-8'
    );
    assert.ok(
      gitignoreSrc.includes('*.cache.json'),
      'media-library/.gitignore must keep *.cache.json ignored'
    );

    passed += 1;
    console.log(
      `PASS [3/5]: Persistent visual_fingerprints.cache.json (0 recompute on 2nd scan), _nano_banana_16_9_paket exclusion & listArchiveItems visual_similar verified`
    );

    // =========================================================================
    // 4. Resumable Deep Archive Audit (`runDeepArchiveAudit`, mock Vision, 0 API)
    // =========================================================================
    {
      const auditRoot = path.join(tempRoot, 'audit-library');
      const auditJson = path.join(auditRoot, 'local_library.json');
      await fsp.mkdir(path.join(auditRoot, 'Antik_Mimari'), { recursive: true });
      await fsp.mkdir(path.join(auditRoot, 'Soyut_ve_Atmosfer'), { recursive: true });
      await fsp.mkdir(path.join(auditRoot, 'Col_ve_Doga'), { recursive: true });
      await fsp.mkdir(path.join(auditRoot, 'Deniz_ve_Sehir'), { recursive: true });

      const f1 = path.join(auditRoot, 'Antik_Mimari', 'antik_tas_sunak.png');
      const f2 = path.join(auditRoot, 'Soyut_ve_Atmosfer', 'eski_qwen_hatasi.png');
      const f3 = path.join(auditRoot, 'Col_ve_Doga', 'col_kumullari.png');
      const f4 = path.join(auditRoot, 'Deniz_ve_Sehir', 'yanlis_etiketli_gorsel.png');

      await fsp.copyFile(baseImgPath, f1);
      await fsp.copyFile(expanded16x9Path, f2);
      await fsp.copyFile(unrelatedImgPath, f3);
      await fsp.copyFile(resizedJpgPath, f4);

      // Give distinct mtimes so deterministic sort order is predictable: f1, f2, f3, f4
      const nowSec = Date.now() / 1000;
      await fsp.utimes(f1, nowSec - 10, nowSec - 10);
      await fsp.utimes(f2, nowSec - 20, nowSec - 20);
      await fsp.utimes(f3, nowSec - 30, nowSec - 30);
      await fsp.utimes(f4, nowSec - 40, nowSec - 40);

      await fsp.writeFile(
        auditJson,
        JSON.stringify(
          {
            version: 1,
            items: [
              {
                id: 'aud_1',
                filePath: f1,
                filename: 'antik_tas_sunak.png',
                mediaKind: 'image',
                category: 'Antik_Mimari',
                era: 'Tunç Çağı',
                titleTr: 'Antik Taş Sunak',
                tagsTr: ['sunak', 'antik'],
              },
              {
                id: 'aud_2',
                filePath: f2,
                filename: 'eski_qwen_hatasi.png',
                mediaKind: 'image',
                category: 'Soyut_ve_Atmosfer',
                era: 'Doğa / Zamansız',
                titleTr: 'Soyut Işık Dalgası',
                tagsTr: ['soyut'],
              },
              {
                id: 'aud_3',
                filePath: f3,
                filename: 'col_kumullari.png',
                mediaKind: 'image',
                category: 'Col_ve_Doga',
                era: 'Doğa / Zamansız',
                titleTr: 'Çöl Kumulları',
                tagsTr: ['çöl', 'doğa'],
              },
              {
                id: 'aud_4',
                filePath: f4,
                filename: 'yanlis_etiketli_gorsel.png',
                mediaKind: 'image',
                category: 'Deniz_ve_Sehir',
                era: 'Antik Çağ',
                titleTr: 'Bilinmeyen Sahne',
                tagsTr: ['deniz'],
              },
            ],
          },
          null,
          2
        ),
        'utf-8'
      );

      const seenVisionIdsByCall: string[][] = [];
      const mockVisionInvoker = async ({ prompt }: { prompt: string }) => {
        const ids = Array.from(prompt.matchAll(/"id":\s*"([^"]+)"/g)).map((m) => m[1]);
        seenVisionIdsByCall.push(ids);
        const decisions = ids.map((id, idx) => {
          if (id === 'aud_1') {
            return {
              index: idx,
              id,
              isConsistent: true,
              titleTr: 'Antik Taş Sunak',
              category: 'Antik_Mimari',
              era: 'Tunç Çağı',
              tagsTr: ['antik', 'sunak', 'mimari'],
              reason: 'Başlık ve kategori görselle uyumlu.',
            };
          }
          if (id === 'aud_2') {
            return {
              index: idx,
              id,
              isConsistent: false,
              titleTr: 'Hazreti İbrahim ve Kurban İmtihanı',
              category: 'Dinler_Tarihi',
              era: 'Tunç Çağı',
              tagsTr: ['hazreti ibrahim', 'kurban', 'dinler tarihi'],
              reason: 'Eski Qwen hatası düzeltildi; Dinler_Tarihi kategorisine taşındı.',
            };
          }
          if (id === 'aud_3') {
            return {
              index: idx,
              id,
              isConsistent: true,
              titleTr: 'Çöl Kumulları',
              category: 'Col_ve_Doga',
              era: 'Doğa / Zamansız',
              tagsTr: ['çöl', 'kumul', 'doğa'],
              reason: 'Görselle uyumlu.',
            };
          }
          return {
            index: idx,
            id,
            isConsistent: false,
            titleTr: 'Antik Liman Kenti',
            category: 'Deniz_ve_Sehir',
            era: 'Antik Çağ',
            tagsTr: ['liman', 'antik kent', 'deniz'],
            reason: 'Belirsiz başlık temiz Türkçeye dönüştürüldü.',
          };
        });
        return { text: JSON.stringify(decisions), modelUsed: 'mock-gemini-4-hydrogen' };
      };

      // Pass 1: Audit first 2 items (simulating user stopping after batch 1)
      const run1 = await runDeepArchiveAudit({
        mediaLibraryRoot: auditRoot,
        localLibraryJsonPath: auditJson,
        onlyUnaudited: true,
        maxItems: 2,
        visionInvoker: mockVisionInvoker,
      });

      assert.equal(run1.processed, 2);
      assert.equal(run1.verifiedCount, 1);
      assert.equal(run1.fixedCount, 1);
      assert.equal(run1.remainingCount, 2);
      assert.equal(run1.totalScopeCount, 4);
      assert.equal(run1.auditedScopeCount, 2);
      assert.deepEqual(seenVisionIdsByCall[0], ['aud_1', 'aud_2']);
      // Consistent file untouched on disk
      assert.equal(fs.existsSync(f1), true, 'Verified consistent file must stay untouched on disk');
      // Fixed file moved into Dinler_Tarihi/ inside root-jail
      assert.equal(fs.existsSync(f2), false, 'Old misclassified file should be moved');
      const fixedDetail1 = run1.details.find((d) => d.id === 'aud_2');
      assert.equal(fixedDetail1?.action, 'fixed');
      assert.equal(fixedDetail1?.newCategory, 'Dinler_Tarihi');
      assert.ok(fixedDetail1?.newRelPath.startsWith('Dinler_Tarihi/'));
      assert.equal(
        fs.existsSync(path.join(auditRoot, fixedDetail1!.newRelPath)),
        true,
        'Renamed/moved file must exist inside Dinler_Tarihi/'
      );

      // Pass 2: Resume with onlyUnaudited: true -> must inspect ONLY remaining 2 items!
      const run2 = await runDeepArchiveAudit({
        mediaLibraryRoot: auditRoot,
        localLibraryJsonPath: auditJson,
        onlyUnaudited: true,
        maxItems: 2,
        visionInvoker: mockVisionInvoker,
      });

      assert.equal(run2.processed, 2);
      assert.equal(run2.verifiedCount, 1);
      assert.equal(run2.fixedCount, 1);
      assert.equal(run2.remainingCount, 0);
      assert.equal(run2.auditedScopeCount, 4);
      assert.deepEqual(seenVisionIdsByCall[1], ['aud_3', 'aud_4']);

      // Pass 3: Reset audit marks -> restarts from scratch
      const run3 = await runDeepArchiveAudit({
        mediaLibraryRoot: auditRoot,
        localLibraryJsonPath: auditJson,
        onlyUnaudited: true,
        resetAuditMarks: true,
        maxItems: 2,
        visionInvoker: mockVisionInvoker,
      });
      assert.equal(run3.resetApplied, true);
      assert.equal(run3.processed, 2);
      assert.equal(run3.remainingCount, 2);
      assert.equal(run3.auditedScopeCount, 2);

      passed += 1;
      console.log(
        `PASS [4/5]: Resumable Deep Archive Audit verified | Pass1: verified=1 fixed=1 rem=2 | Pass2 resume: verified=1 fixed=1 rem=0 | Pass3 reset: restarted cleanly`
      );
    }

    // =========================================================================
    // 5. Wiring & Offline User Guide Guards
    // =========================================================================
    {
      const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      assert.ok(serverSrc.includes('/api/archive/items/scan-visual-duplicates'));
      assert.ok(serverSrc.includes('/api/archive/items/deep-audit'));

      const drawerSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'StockMediaPickerDrawer.tsx'),
        'utf-8'
      );
      assert.ok(drawerSrc.includes('🪞 Görsel/Video İkiz Tara'));
      assert.ok(drawerSrc.includes('🪞 Benzer / İkiz'));
      assert.ok(drawerSrc.includes('Eskiyi/Bunu Sil'));
      assert.ok(drawerSrc.includes('🔍 Derin İsim Denetimi'));
      assert.ok(drawerSrc.includes('Doğrulandı'));
      assert.ok(drawerSrc.includes('Düzeltildi'));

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
      assert.ok(guideHtml.includes('v5.2.11'), 'v5.2.11 documentation must be present');

      passed += 1;
      console.log('PASS [5/5]: API/UI wiring & offline user guide invariants (0 CDN, >=9 SVG, v4.8.2, (00:23), v5.2.11) verified');
    }

    console.log(`\nALL v5.2.11 CHECKS PASSED (${passed}/5)`);
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
