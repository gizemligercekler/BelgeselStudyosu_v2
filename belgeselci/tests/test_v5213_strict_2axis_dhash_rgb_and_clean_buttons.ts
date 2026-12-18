/**
 * Isolated 0-API synthetic FFmpeg verification test for Belgesel Stüdyosu v5.2.13:
 *   1. Pure 2-Axis (`computeVerticalDHashFromGray8x9`) & `8x8 RGB` (`computeRgbMeanAbsDiff`)
 *      unit checks + false-positive elimination on two synthetic images that share the EXACT
 *      same left-to-right lighting profile (dark sides, bright center -> tiny horizontal dHash)
 *      but differ in color palette and vertical structure -> 0 false positives (`isMatch: false`).
 *   2. True Twins Still Caught at 95%–100%:
 *      - Base 4:3 PNG vs resized/re-encoded JPEG -> `"Görsel İkiz (Format/Boyut)"`, >= 95%
 *      - Base 4:3 PNG vs 16:9 Nano Banana outpaint -> `"16:9 Genişletilmiş / Kırpılmış İkiz"`, >= 95%
 *      - 4.0s moving MP4 vs 2.4s trimmed MP4 -> `"Kesilmiş Video İkizi"` (`matchedFrames >= 3`,
 *        `avgDistance <= 5.0`, vertical vDHash + 8x8 RGB aligned)
 *      - Unrelated similar-lighting dark video -> 0 false positives (`isMatch: false`)
 *   3. Cache Version Bump (`VISUAL_FINGERPRINT_CACHE_VERSION = 2`) + `unscannedVisualCount` &
 *      `unauditedDeepCount` stats in `listArchiveItems`:
 *      - Legacy v1 cache is automatically ignored (`unscannedVisualCount === total`).
 *      - After `scanArchiveVisualDuplicates`, `unscannedVisualCount === 0`.
 *      - `unauditedDeepCount` accurately tracks `deepAuditedAt` before & after audit.
 *   4. Apple-Clean Archive Top Bar (`StockMediaPickerDrawer.tsx`):
 *      - `Kaldığı Yerden` `<select>` dropdown & `deepAuditScopeMode` completely removed.
 *      - Button-inline `(Kalan N)` shown on `🪞 Görsel/Video İkiz Tara` and `🔍 Derin İsim Denetimi`
 *        (plus `(Baştan)` when `unauditedDeepCount === 0` and minimal `↺` reset button).
 *   5. Offline User Guide invariants (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.13`).
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  listArchiveItems,
  runDeepArchiveAudit,
  scanArchiveVisualDuplicates,
} from '../server/mediaArchiveManager.ts';
import {
  computeDHashFromGray9x8,
  computeRgbMeanAbsDiff,
  computeVerticalDHashFromGray8x9,
  dHashHammingDistance,
} from '../server/mediaFingerprint.ts';
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../server/qualityAuditor.ts';
import {
  compareImageVisualFingerprints,
  compareVideoFrameDHashes,
  computeImageVisualFingerprint,
  computeVideoVisualFingerprint,
  getVisualFingerprintCachePath,
  IMAGE_CENTER_DHASH_MAX_DIST,
  IMAGE_CENTER_RGB_MAX_MAD,
  IMAGE_CENTER_VDHASH_MAX_DIST,
  IMAGE_FULL_DHASH_MAX_DIST,
  IMAGE_FULL_RGB_MAX_MAD,
  IMAGE_FULL_VDHASH_MAX_DIST,
  VIDEO_FRAME_AVG_MAX_DIST,
  VIDEO_FRAME_DHASH_MAX_DIST,
  VISUAL_FINGERPRINT_CACHE_VERSION,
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

async function main(): Promise<void> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci-v5213-'));
  const ffmpegBin = resolveFfmpegBinary();
  const ffprobeBin = resolveFfprobeBinary();
  let passed = 0;

  try {
    // =========================================================================
    // 1. Pure Helpers + Same-Horizontal-Lighting False-Positive Elimination
    // =========================================================================
    {
      assert.ok(
        VISUAL_FINGERPRINT_CACHE_VERSION >= 2,
        'VISUAL_FINGERPRINT_CACHE_VERSION must be bumped (>= 2)'
      );
      assert.equal(IMAGE_FULL_DHASH_MAX_DIST, 5);
      assert.equal(IMAGE_FULL_VDHASH_MAX_DIST, 6);
      assert.equal(IMAGE_FULL_RGB_MAX_MAD, 26);
      assert.equal(IMAGE_CENTER_DHASH_MAX_DIST, 4);
      assert.equal(IMAGE_CENTER_VDHASH_MAX_DIST, 5);
      assert.equal(IMAGE_CENTER_RGB_MAX_MAD, 28);
      assert.equal(VIDEO_FRAME_DHASH_MAX_DIST, 6);
      assert.equal(VIDEO_FRAME_AVG_MAX_DIST, 5.0);

      // Pure unit check on computeVerticalDHashFromGray8x9 & computeRgbMeanAbsDiff
      const gridA = new Uint8Array(72);
      const gridB = new Uint8Array(72);
      for (let r = 0; r < 9; r += 1) {
        for (let c = 0; c < 8; c += 1) {
          gridA[r * 8 + c] = (r % 2 === 0 ? 210 : 40) + (c % 2) * 15;
          gridB[r * 8 + c] = (r % 2 === 0 ? 40 : 210) + (c % 2) * 15;
        }
      }
      const vHashA = computeVerticalDHashFromGray8x9(gridA);
      const vHashB = computeVerticalDHashFromGray8x9(gridB);
      assert.ok(vHashA && vHashB, 'computeVerticalDHashFromGray8x9 must hash high-contrast 8x9 grids');
      assert.equal(
        dHashHammingDistance(vHashA, vHashB),
        64,
        'Inverted vertical patterns must have Hamming distance 64'
      );

      const rgbWarm = Buffer.alloc(192);
      const rgbCool = Buffer.alloc(192);
      for (let i = 0; i < 64; i += 1) {
        rgbWarm[i * 3] = 200;
        rgbWarm[i * 3 + 1] = 140;
        rgbWarm[i * 3 + 2] = 60;
        rgbCool[i * 3] = 40;
        rgbCool[i * 3 + 1] = 110;
        rgbCool[i * 3 + 2] = 195;
      }
      assert.equal(computeRgbMeanAbsDiff(rgbWarm, rgbWarm), 0);
      assert.equal(
        computeRgbMeanAbsDiff(rgbWarm.toString('hex'), rgbCool.toString('hex')),
        computeRgbMeanAbsDiff(rgbWarm, rgbCool)
      );
      assert.ok(
        computeRgbMeanAbsDiff(rgbWarm, rgbCool) > 100,
        'Opposite color palettes must produce high RGB MAD'
      );

      // Synthetic adversarial pair: IDENTICAL left-to-right bright-center lighting profile
      // (dark sides, bright middle -> tiny horizontal dHash!), BUT opposite vertical texture & color!
      const advDir = path.join(tempRoot, 'adversarial');
      await fsp.mkdir(advDir, { recursive: true });
      const hallWarmImg = path.join(advDir, 'ahsap_direkli_meclis_sim.png');
      const mapCoolImg = path.join(advDir, 'dunya_haritasi_raptiye_sim.png');

      // Image 1: Dark sides, bright center + TOP BRIGHT / BOTTOM DARK + warm amber/brown tones
      await runFfmpeg(ffmpegBin, [
        '-f',
        'lavfi',
        '-i',
        "color=c=#20140a:s=960x720:d=1,geq=r='clip(70+145*exp(-pow((X-480)/230,2))+35*(1-Y/720)+18*sin(Y/42),0,255)':g='clip(42+98*exp(-pow((X-480)/230,2))+25*(1-Y/720),0,255)':b='clip(18+40*exp(-pow((X-480)/230,2))+10*(1-Y/720),0,255)'",
        '-frames:v',
        '1',
        hallWarmImg,
      ]);

      // Image 2: SAME dark sides + bright center horizontal envelope, BUT BOTTOM BRIGHT / TOP DARK + cool slate/teal tones
      await runFfmpeg(ffmpegBin, [
        '-f',
        'lavfi',
        '-i',
        "color=c=#0a1c28:s=960x720:d=1,geq=r='clip(22+48*exp(-pow((X-480)/230,2))+20*(Y/720),0,255)':g='clip(58+108*exp(-pow((X-480)/230,2))+38*(Y/720)+18*cos(Y/42),0,255)':b='clip(88+140*exp(-pow((X-480)/230,2))+42*(Y/720),0,255)'",
        '-frames:v',
        '1',
        mapCoolImg,
      ]);

      const fpHall = await computeImageVisualFingerprint(hallWarmImg, { ffmpegBin });
      const fpMap = await computeImageVisualFingerprint(mapCoolImg, { ffmpegBin });
      assert.ok(
        fpHall?.fullDHash && fpHall.fullVDHash && fpHall.fullRgbHex,
        'Image 1 must yield fullDHash + fullVDHash + fullRgbHex'
      );
      assert.ok(
        fpMap?.fullDHash && fpMap.fullVDHash && fpMap.fullRgbHex,
        'Image 2 must yield fullDHash + fullVDHash + fullRgbHex'
      );

      // Confirm why legacy v5.2.11 single-axis horizontal dHash would have false-positived!
      const rawHorizontalDist = dHashHammingDistance(fpHall.fullDHash!, fpMap.fullDHash!);
      assert.ok(
        rawHorizontalDist <= 8,
        `Adversarial pair must mimic legacy <=8 horizontal lighting collision (got hDist=${rawHorizontalDist})`
      );

      const cmpAdv = compareImageVisualFingerprints(
        fpHall,
        fpMap,
        { width: 960, height: 720 },
        { width: 960, height: 720 }
      );
      assert.equal(
        cmpAdv.isMatch,
        false,
        `v5.2.13 2-axis + RGB shield MUST reject adversarial same-lighting pair (hDist=${cmpAdv.hDist}, vDist=${cmpAdv.vDist}, rgbMad=${cmpAdv.rgbMad})`
      );
      assert.ok(
        cmpAdv.vDist > IMAGE_FULL_VDHASH_MAX_DIST || cmpAdv.rgbMad > IMAGE_FULL_RGB_MAX_MAD,
        'Rejection must be driven by vertical vDHash and/or 8x8 RGB MAD'
      );

      // Ensure old computeDHashFromGray9x8 stays completely healthy
      assert.ok(computeDHashFromGray9x8(gridA) !== undefined);

      passed += 1;
      console.log(
        `PASS [1/5]: Adversarial same-horizontal-lighting false positive eliminated | legacy hDist=${rawHorizontalDist} (<=8!), v5.2.13 vDist=${cmpAdv.vDist}, rgbMad=${cmpAdv.rgbMad} -> matched=false`
      );
    }

    // =========================================================================
    // 2. True Twins Still Caught (PNG↔JPG, 4:3→16:9 Nano Banana, 4.0s↔2.4s Video)
    // =========================================================================
    const mediaLibRoot = path.join(tempRoot, 'media-library');
    const localLibJson = path.join(mediaLibRoot, 'local_library.json');
    await fsp.mkdir(path.join(mediaLibRoot, 'Antik_Mimari'), { recursive: true });
    await fsp.mkdir(path.join(mediaLibRoot, 'Col_ve_Doga'), { recursive: true });

    const baseImgPath = path.join(mediaLibRoot, 'Antik_Mimari', 'tapinak_4x3.png');
    const resizedJpgPath = path.join(mediaLibRoot, 'Antik_Mimari', 'tapinak_kucultulmus.jpg');
    const expanded16x9Path = path.join(mediaLibRoot, 'Antik_Mimari', 'tapinak_16x9_genis.png');

    await runFfmpeg(ffmpegBin, [
      '-f',
      'lavfi',
      '-i',
      "color=c=#182438:s=960x720:d=1,geq=r='clip(110+85*sin(X/62+Y/135)*cos(Y/78)+65*gt(X,340)*lt(X,610)*gt(Y,170)*lt(Y,530)-45*gt(X,120)*lt(X,310)*gt(Y,390)*lt(Y,640),0,255)':g='clip(105+75*cos(X/74-Y/92)+55*gt(X,440)*lt(X,730)*gt(Y,260)*lt(Y,560),0,255)':b='clip(95+70*sin((X+Y)/68)+50*gt(X,220)*lt(X,470)*gt(Y,120)*lt(Y,360),0,255)'",
      '-frames:v',
      '1',
      baseImgPath,
    ]);
    await runFfmpeg(ffmpegBin, [
      '-i',
      baseImgPath,
      '-vf',
      'scale=640:480',
      '-q:v',
      '6',
      resizedJpgPath,
    ]);
    await runFfmpeg(ffmpegBin, [
      '-i',
      baseImgPath,
      '-filter_complex',
      "color=c=#3a2618:s=1280x720:d=1,geq=r='clip(120+60*sin(X/28),0,255)':g='clip(90+45*cos(Y/32),0,255)':b='clip(70+35*sin((X-Y)/24),0,255)'[bg];[bg][0:v]overlay=(W-w)/2:0",
      '-frames:v',
      '1',
      expanded16x9Path,
    ]);

    const fpBase = await computeImageVisualFingerprint(baseImgPath, { ffmpegBin });
    const fpJpg = await computeImageVisualFingerprint(resizedJpgPath, { ffmpegBin });
    const fp16x9 = await computeImageVisualFingerprint(expanded16x9Path, { ffmpegBin });
    assert.ok(fpBase && fpJpg && fp16x9);

    const cmpJpg = compareImageVisualFingerprints(
      fpBase,
      fpJpg,
      { width: 960, height: 720 },
      { width: 640, height: 480 }
    );
    const cmp16x9 = compareImageVisualFingerprints(
      fpBase,
      fp16x9,
      { width: 960, height: 720 },
      { width: 1280, height: 720 }
    );

    assert.equal(cmpJpg.isMatch, true, 'PNG↔JPG resized copy must still match');
    assert.equal(cmpJpg.matchReason, 'Görsel İkiz (Format/Boyut)');
    assert.ok(cmpJpg.similarityPct >= 95, `PNG↔JPG similarity must be >= 95% (got ${cmpJpg.similarityPct}%)`);

    assert.equal(cmp16x9.isMatch, true, '4:3→16:9 Nano Banana outpaint must still match');
    assert.equal(cmp16x9.matchReason, '16:9 Genişletilmiş / Kırpılmış İkiz');
    assert.ok(
      cmp16x9.similarityPct >= 95,
      `4:3→16:9 similarity must be >= 95% (got ${cmp16x9.similarityPct}%)`
    );

    // Trimmed 4.0s vs 2.4s video + unrelated dark video with similar horizontal envelope
    const videoFullPath = path.join(mediaLibRoot, 'Col_ve_Doga', 'klip_tam_4s.mp4');
    const videoTrimPath = path.join(mediaLibRoot, 'Col_ve_Doga', 'klip_kesilmis_2_4s.mp4');
    const videoDarkUnrelatedPath = path.join(mediaLibRoot, 'Col_ve_Doga', 'klip_karanlik_farkli.mp4');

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
      videoTrimPath,
    ]);
    await runFfmpeg(ffmpegBin, [
      '-f',
      'lavfi',
      '-i',
      "color=c=#241008:s=640x360:d=4:r=25,geq=r='clip(75+95*exp(-pow((X-320)/150,2))+40*sin(Y/28+T*3),0,255)':g='clip(32+40*exp(-pow((X-320)/150,2)),0,255)':b='clip(16+20*exp(-pow((X-320)/150,2)),0,255)'",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      videoDarkUnrelatedPath,
    ]);

    const fpVidFull = await computeVideoVisualFingerprint(videoFullPath, { ffmpegBin, ffprobeBin });
    const fpVidTrim = await computeVideoVisualFingerprint(videoTrimPath, { ffmpegBin, ffprobeBin });
    const fpVidDark = await computeVideoVisualFingerprint(videoDarkUnrelatedPath, {
      ffmpegBin,
      ffprobeBin,
    });
    assert.ok(fpVidFull && fpVidTrim && fpVidDark);
    assert.equal(fpVidFull.frameDHashes.length, fpVidFull.frameVDHashes.length);
    assert.equal(fpVidFull.frameDHashes.length, fpVidFull.frameRgbHexes.length);

    const cmpVidMatch = compareVideoFrameDHashes(fpVidFull.frameDHashes, fpVidTrim.frameDHashes, {
      vHashesA: fpVidFull.frameVDHashes,
      vHashesB: fpVidTrim.frameVDHashes,
      rgbHexesA: fpVidFull.frameRgbHexes,
      rgbHexesB: fpVidTrim.frameRgbHexes,
    });
    const cmpVidUnrelated = compareVideoFrameDHashes(
      fpVidFull.frameDHashes,
      fpVidDark.frameDHashes,
      {
        vHashesA: fpVidFull.frameVDHashes,
        vHashesB: fpVidDark.frameVDHashes,
        rgbHexesA: fpVidFull.frameRgbHexes,
        rgbHexesB: fpVidDark.frameRgbHexes,
      }
    );

    assert.equal(cmpVidMatch.isMatch, true, '4.0s↔2.4s trimmed video must still match');
    assert.ok(cmpVidMatch.matchedFrames >= 3, `Trimmed video must match >= 3 frames (got ${cmpVidMatch.matchedFrames})`);
    assert.ok(cmpVidMatch.avgDistance <= 5.0, `Trimmed video avgDistance must be <= 5.0 (got ${cmpVidMatch.avgDistance})`);
    assert.equal(cmpVidUnrelated.isMatch, false, 'Unrelated dark video must NOT false-positive');

    passed += 1;
    console.log(
      `PASS [2/5]: True twins preserved | PNG↔JPG: %${cmpJpg.similarityPct} (h=${cmpJpg.hDist},v=${cmpJpg.vDist},rgb=${cmpJpg.rgbMad}) | 4:3→16:9: %${cmp16x9.similarityPct} (h=${cmp16x9.hDist},v=${cmp16x9.vDist},rgb=${cmp16x9.rgbMad}) | Video 4.0s↔2.4s: %${cmpVidMatch.similarityPct} (matched=${cmpVidMatch.matchedFrames},avg=${cmpVidMatch.avgDistance})`
    );

    // =========================================================================
    // 3. Cache Version Bump + `unscannedVisualCount` & `unauditedDeepCount`
    // =========================================================================
    {
      // Write a stale v1 cache file to prove v5.2.13 auto-invalidates old single-axis entries
      const cachePath = getVisualFingerprintCachePath(mediaLibRoot);
      await fsp.writeFile(
        cachePath,
        JSON.stringify(
          {
            schemaVersion: 1,
            updatedAt: '2026-01-01T00:00:00.000Z',
            entries: {
              'antik_mimari/tapinak_4x3.png': {
                relPath: 'Antik_Mimari/tapinak_4x3.png',
                mediaKind: 'image',
                sizeBytes: 1234,
                mtimeMs: 1234,
                fullDHash: '0123456789abcdef',
                computedAt: '2026-01-01T00:00:00.000Z',
              },
            },
          },
          null,
          2
        ),
        'utf-8'
      );

      const beforeScan = await listArchiveItems({
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(beforeScan.stats.total, 6);
      assert.equal(
        beforeScan.stats.unscannedVisualCount,
        6,
        'Legacy v1 cache must be treated as stale so unscannedVisualCount === total (6)'
      );
      assert.equal(beforeScan.stats.visualFingerprintsCached, 0);
      assert.equal(beforeScan.stats.unauditedDeepCount, 6);
      assert.equal(beforeScan.stats.deepUnauditedCount, 6);

      // Run visual scan -> v2 cache populated -> unscannedVisualCount drops to 0
      const scanRes = await scanArchiveVisualDuplicates({
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
        ffmpegBin,
        ffprobeBin,
      });
      assert.equal(scanRes.done, true);
      assert.equal(scanRes.computedNow, 6);
      assert.equal(scanRes.groups.length, 2);

      const afterScan = await listArchiveItems({
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(afterScan.stats.unscannedVisualCount, 0, 'After full v2 scan, unscannedVisualCount must be 0');
      assert.equal(afterScan.stats.visualFingerprintsCached, 6);

      // Run partial deep audit on 2 items -> unauditedDeepCount drops from 6 to 4
      const mockAuditRes = await runDeepArchiveAudit({
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
        onlyUnaudited: true,
        maxItems: 2,
        visionInvoker: async ({ prompt }) => {
          const ids = Array.from(prompt.matchAll(/"id":\s*"([^"]+)"/g)).map((m) => m[1]);
          return {
            text: JSON.stringify(
              ids.map((id, idx) => ({
                index: idx,
                id,
                isConsistent: true,
                titleTr: 'Antik Tapınak',
                category: 'Antik_Mimari',
                era: 'Antik Çağ',
                tagsTr: ['antik', 'tapınak'],
                reason: 'Uyumlu',
              }))
            ),
            modelUsed: 'mock-gemini-4-hydrogen',
          };
        },
      });
      assert.equal(mockAuditRes.processed, 2);

      const afterAudit = await listArchiveItems({
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(afterAudit.stats.deepAuditedCount, 2);
      assert.equal(afterAudit.stats.unauditedDeepCount, 4);
      assert.equal(afterAudit.stats.deepUnauditedCount, 4);

      passed += 1;
      console.log(
        `PASS [3/5]: v2 cache invalidation & ArchiveListStats counters verified | beforeScan unscanned=6 -> afterScan unscanned=0 | unauditedDeep: 6 -> 4`
      );
    }

    // =========================================================================
    // 4. Apple-Clean Archive Top Bar (No Dropdown, Inline `(Kalan N)` Badges)
    // =========================================================================
    {
      const drawerSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'StockMediaPickerDrawer.tsx'),
        'utf-8'
      );
      const editorTypesSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'types', 'editor.ts'),
        'utf-8'
      );

      assert.ok(
        !drawerSrc.includes('deepAuditScopeMode') &&
          !drawerSrc.includes('DeepAuditScopeMode') &&
          !drawerSrc.includes('aria-label="Derin İsim Denetimi kapsamı"') &&
          !drawerSrc.includes('<option value="resume">Kaldığı Yerden'),
        'Wide Kaldığı Yerden <select> dropdown must be completely removed from StockMediaPickerDrawer.tsx'
      );
      assert.ok(
        drawerSrc.includes('🪞 Görsel/Video İkiz Tara') &&
          drawerSrc.includes('unscannedVisualCount > 0 ? ` (Kalan ${unscannedVisualCount})`'),
        'Visual twin scan button must display inline (Kalan N) when unscannedVisualCount > 0'
      );
      assert.ok(
        drawerSrc.includes('🔍 Derin İsim Denetimi') &&
          drawerSrc.includes(
            "unauditedDeepCount > 0 ? ` (Kalan ${unauditedDeepCount})` : ' (Baştan)'"
          ),
        'Deep name audit button must display inline (Kalan N) or (Baştan)'
      );
      assert.ok(
        drawerSrc.includes('data-testid="deep-audit-reset-btn"') && drawerSrc.includes('↺'),
        'Minimal ↺ reset button must be available when partially audited'
      );
      assert.ok(
        editorTypesSrc.includes('unscannedVisualCount') &&
          editorTypesSrc.includes('unauditedDeepCount'),
        'editor.ts ArchiveListStats must define unscannedVisualCount & unauditedDeepCount'
      );

      passed += 1;
      console.log(
        'PASS [4/5]: Apple-clean top bar verified (Kaldığı Yerden <select> removed, inline (Kalan N) & (Baştan) + minimal ↺ reset active)'
      );
    }

    // =========================================================================
    // 5. Offline User Guide Guards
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
      assert.ok(guideHtml.includes('v5.2.13'), 'v5.2.13 documentation must be present');

      passed += 1;
      console.log(
        `PASS [5/5]: Offline user guide invariants verified (0 CDN, ${inlineSvgCount} inline <svg>, v4.8.2, (00:23), v5.2.13)`
      );
    }

    console.log(`\nALL v5.2.13 CHECKS PASSED (${passed}/5)`);
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
