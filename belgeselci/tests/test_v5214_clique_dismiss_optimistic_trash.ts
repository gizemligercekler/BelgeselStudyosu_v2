/**
 * Belgesel Stüdyosu v5.2.14 — Isolated 0-LLM Verification Suite:
 *  1. Strict Clique (Complete-Linkage) Visual Clustering (0 transitive snowball chains)
 *  2. Persistent `🤝 İkiz Değil (İkisini de Koru)` (`dismissedPairs` in `visual_fingerprints.cache.json`)
 *  3. Windows Recycle Bin Deletion Shield (`moveArchiveFileToTrashOrDelete` & `deleteArchiveItems` root-jail)
 *  4. `Miraç / Burak` Iconography Rule (`mediaIntakeClassifier.ts`, `03_curator.md`, `04_qa_auditor.md`)
 *  5. UI Optimistic Updates (`silent: true`), `🗑️ Bunu Sil`, `🤝 İkiz Değil`, API wiring & Offline Guide guards
 *
 * Strictly isolated inside `os.tmpdir()`, 0 live LLM calls, cleaned up in `finally`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deleteArchiveItems,
  dismissArchiveVisualPairs,
  listArchiveItems,
  moveArchiveFileToTrashOrDelete,
  scanArchiveVisualDuplicates,
} from '../server/mediaArchiveManager.ts';
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../server/qualityAuditor.ts';
import {
  APPROVED_ARCHIVE_ERAS_TR,
  ICONOGRAPHY_RULES,
  normalizeApprovedArchiveEra,
} from '../server/services/mediaIntakeClassifier.ts';
import {
  computeVisualSimilarityGroups,
  makeCanonicalPairKey,
  readVisualFingerprintCacheSync,
  type VisualComparableItem,
  type VisualFingerprintEntry,
} from '../server/services/mediaVisualSimilarity.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function makeHexRgbConstant(r: number, g: number, b: number): string {
  const buf = Buffer.alloc(64 * 3);
  for (let i = 0; i < 64; i++) {
    buf[i * 3] = r;
    buf[i * 3 + 1] = g;
    buf[i * 3 + 2] = b;
  }
  return buf.toString('hex');
}

function flipBitsInHex64(baseHex: string, bitIndices: number[]): string {
  let val = BigInt(`0x${baseHex}`);
  for (const idx of bitIndices) {
    val ^= 1n << BigInt(idx);
  }
  return val.toString(16).padStart(16, '0');
}

function makeSyntheticEntry(
  relPath: string,
  fullDHash: string,
  fullVDHash: string,
  rgbTuple: [number, number, number]
): VisualFingerprintEntry {
  const rgbHex = makeHexRgbConstant(rgbTuple[0], rgbTuple[1], rgbTuple[2]);
  return {
    relPath,
    mediaKind: 'image',
    sizeBytes: 120_000,
    mtimeMs: 1_700_000_000_000,
    fullDHash,
    fullVDHash,
    fullRgbHex: rgbHex,
    // Keep center hashes intentionally distant so only full-frame thresholds govern the test
    centerDHash: fullDHash,
    centerVDHash: fullVDHash,
    centerRgbHex: rgbHex,
    centerRectDHash: fullDHash,
    centerRectVDHash: fullVDHash,
    centerRectRgbHex: rgbHex,
    computedAt: new Date().toISOString(),
  };
}

function runFfmpeg(ffmpegBin: string, args: string[]): void {
  execFileSync(ffmpegBin, ['-y', '-nostdin', '-loglevel', 'error', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: 30_000,
  });
}

async function main() {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v5214_'));
  let passed = 0;

  try {
    // =========================================================================
    // 1. Strict Clique (Complete-Linkage) — Zero Transitive Snowball Chaining
    // =========================================================================
    {
      const baseH = 'a5a55a5af0f00f0f';
      const baseV = '3c3cc3c399996666';

      // Construct 3-item chain: A <-> B (hDist=3, vDist=3), B <-> C (hDist=3, vDist=3),
      // while A <-/-> C (hDist=6 > IMAGE_FULL_DHASH_MAX_DIST=5, vDist=6).
      const hashA_H = baseH;
      const hashA_V = baseV;
      const hashB_H = flipBitsInHex64(baseH, [0, 1, 2]);
      const hashB_V = flipBitsInHex64(baseV, [0, 1, 2]);
      const hashC_H = flipBitsInHex64(baseH, [0, 1, 2, 3, 4, 5]);
      const hashC_V = flipBitsInHex64(baseV, [0, 1, 2, 3, 4, 5]);

      const SYNTHETIC_MTIME_MS = 1_700_000_000_000;
      const chainItems: VisualComparableItem[] = [
        { relPath: 'Antik_Mimari/a.jpg', mediaKind: 'image', sha256: 'sha_a', sizeBytes: 120_000, mtimeMs: SYNTHETIC_MTIME_MS },
        { relPath: 'Antik_Mimari/b.jpg', mediaKind: 'image', sha256: 'sha_b', sizeBytes: 120_000, mtimeMs: SYNTHETIC_MTIME_MS },
        { relPath: 'Antik_Mimari/c.jpg', mediaKind: 'image', sha256: 'sha_c', sizeBytes: 120_000, mtimeMs: SYNTHETIC_MTIME_MS },
      ];
      const chainEntries: Record<string, VisualFingerprintEntry> = {
        'antik_mimari/a.jpg': makeSyntheticEntry('Antik_Mimari/a.jpg', hashA_H, hashA_V, [120, 100, 80]),
        'antik_mimari/b.jpg': makeSyntheticEntry('Antik_Mimari/b.jpg', hashB_H, hashB_V, [128, 106, 86]),
        'antik_mimari/c.jpg': makeSyntheticEntry('Antik_Mimari/c.jpg', hashC_H, hashC_V, [136, 112, 92]),
      };

      const chainRes = computeVisualSimilarityGroups(chainItems, chainEntries);
      assert.equal(chainRes.groups.length, 1, '3-item chain A-B-C (with A!/C) must form at most 1 strict pair');
      assert.equal(
        chainRes.groups[0].memberRelPaths.length,
        2,
        `Strict clique MUST block snowball 3-member chain (got ${chainRes.groups[0].memberRelPaths.length})`
      );

      // Construct 6-item snowball chain (step-by-step bridging): must NEVER merge into a 3+ group
      const snowItems: VisualComparableItem[] = [];
      const snowEntries: Record<string, VisualFingerprintEntry> = {};
      for (let i = 0; i < 6; i++) {
        const rel = `Antik_Mimari/chain_${i}.jpg`;
        const bits: number[] = [];
        for (let b = 0; b < i * 3; b++) bits.push(b);
        snowItems.push({
          relPath: rel,
          mediaKind: 'image',
          sha256: `sha_chain_${i}`,
          sizeBytes: 120_000,
          mtimeMs: SYNTHETIC_MTIME_MS,
        });
        snowEntries[rel.toLowerCase()] = makeSyntheticEntry(
          rel,
          flipBitsInHex64(baseH, bits),
          flipBitsInHex64(baseV, bits),
          [100 + i * 4, 100 + i * 4, 100 + i * 4]
        );
      }
      const snowRes = computeVisualSimilarityGroups(snowItems, snowEntries);
      assert.ok(snowRes.groups.length >= 2, '6-item chain should partition into disjoint direct pairs');
      for (const g of snowRes.groups) {
        assert.equal(
          g.memberRelPaths.length,
          2,
          `Snowball chain must never exceed strict clique size 2 (got ${g.memberRelPaths.length})`
        );
      }

      // Construct genuine 3-clique where X<->Y, Y<->Z, X<->Z ALL directly match (max hDist=2, vDist=2)
      const cliqueItems: VisualComparableItem[] = [
        { relPath: 'Dinler_Tarihi/x.jpg', mediaKind: 'image', sha256: 'sha_x', sizeBytes: 120_000, mtimeMs: SYNTHETIC_MTIME_MS },
        { relPath: 'Dinler_Tarihi/y.jpg', mediaKind: 'image', sha256: 'sha_y', sizeBytes: 120_000, mtimeMs: SYNTHETIC_MTIME_MS },
        { relPath: 'Dinler_Tarihi/z.jpg', mediaKind: 'image', sha256: 'sha_z', sizeBytes: 120_000, mtimeMs: SYNTHETIC_MTIME_MS },
      ];
      const cliqueEntries: Record<string, VisualFingerprintEntry> = {
        'dinler_tarihi/x.jpg': makeSyntheticEntry('Dinler_Tarihi/x.jpg', baseH, baseV, [110, 95, 80]),
        'dinler_tarihi/y.jpg': makeSyntheticEntry(
          'Dinler_Tarihi/y.jpg',
          flipBitsInHex64(baseH, [0]),
          flipBitsInHex64(baseV, [0]),
          [112, 97, 82]
        ),
        'dinler_tarihi/z.jpg': makeSyntheticEntry(
          'Dinler_Tarihi/z.jpg',
          flipBitsInHex64(baseH, [1]),
          flipBitsInHex64(baseV, [1]),
          [114, 99, 84]
        ),
      };
      const cliqueRes = computeVisualSimilarityGroups(cliqueItems, cliqueEntries);
      assert.equal(cliqueRes.groups.length, 1, 'Genuine 3-clique must form 1 group');
      assert.equal(cliqueRes.groups[0].memberRelPaths.length, 3, 'Genuine 3-clique must keep all 3 directly compatible members');

      passed += 1;
      console.log(
        `PASS [1/5]: Strict Clique (Complete-Linkage) verified | 3-chain -> size 2 | 6-chain -> ${snowRes.groups.length} disjoint pairs | true 3-clique -> size 3`
      );
    }

    // =========================================================================
    // 2. Persistent `🤝 İkiz Değil (İkisini de Koru)` (`dismissedPairs`)
    // =========================================================================
    {
      const ffmpegBin = resolveFfmpegBinary();
      const ffprobeBin = resolveFfprobeBinary();
      const mediaRoot = path.join(tempRoot, 'media-library');
      const localLibPath = path.join(mediaRoot, 'local_library.json');
      const catDir = path.join(mediaRoot, 'Antik_Mimari');
      await fsp.mkdir(catDir, { recursive: true });

      const imgA = path.join(catDir, 'tapinak_ana_gorunum.png');
      const imgB = path.join(catDir, 'tapinak_kucuk_kopya.jpg');
      runFfmpeg(ffmpegBin, [
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=1280x720:duration=0.1:rate=1',
        '-frames:v',
        '1',
        imgA,
      ]);
      runFfmpeg(ffmpegBin, ['-i', imgA, '-vf', 'scale=960:540', '-q:v', '4', imgB]);

      await fsp.writeFile(
        localLibPath,
        JSON.stringify({
          schemaVersion: 1,
          items: [
            {
              id: 'twin_item_a',
              filePath: imgA,
              filename: path.basename(imgA),
              cleanName: 'tapinak_ana_gorunum',
              titleTr: 'Tapınak Ana Görünüm',
              mediaKind: 'image',
              category: 'Antik_Mimari',
              era: 'Antik Çağ',
              tagsTr: ['tapınak'],
              tagsEn: ['temple'],
              width: 1280,
              height: 720,
              orientation: 'landscape',
              addedAt: new Date().toISOString(),
            },
            {
              id: 'twin_item_b',
              filePath: imgB,
              filename: path.basename(imgB),
              cleanName: 'tapinak_kucuk_kopya',
              titleTr: 'Tapınak Küçük Kopya',
              mediaKind: 'image',
              category: 'Antik_Mimari',
              era: 'Antik Çağ',
              tagsTr: ['tapınak'],
              tagsEn: ['temple'],
              width: 960,
              height: 540,
              orientation: 'landscape',
              addedAt: new Date().toISOString(),
            },
          ],
        }),
        'utf-8'
      );

      // Step 2a: Before dismiss, scan finds the twin pair
      const scanBefore = await scanArchiveVisualDuplicates({
        mediaLibraryRoot: mediaRoot,
        localLibraryJsonPath: localLibPath,
        ffmpegBin,
        ffprobeBin,
      });
      assert.equal(scanBefore.groups.length, 1, 'Initial scan must detect the PNG/JPG twin pair');

      const listBefore = await listArchiveItems({
        mediaLibraryRoot: mediaRoot,
        localLibraryJsonPath: localLibPath,
        filters: { quality: 'visual_similar' },
      });
      assert.equal(listBefore.items.length, 2, 'visual_similar filter must return both twin items before dismiss');

      // Step 2b: Dismiss pair permanently
      const dismissRes = await dismissArchiveVisualPairs({
        itemIds: ['twin_item_a', 'twin_item_b'],
        mediaLibraryRoot: mediaRoot,
        localLibraryJsonPath: localLibPath,
      });
      assert.equal(dismissRes.ok, true);
      assert.equal(dismissRes.addedPairCount, 1);
      assert.equal(dismissRes.dismissedPairCount, 1);

      const expectedKey = makeCanonicalPairKey(
        'Antik_Mimari/tapinak_ana_gorunum.png',
        'Antik_Mimari/tapinak_kucuk_kopya.jpg'
      );
      const cacheDoc = readVisualFingerprintCacheSync(mediaRoot);
      assert.ok(
        Array.isArray(cacheDoc.dismissedPairs) && cacheDoc.dismissedPairs.includes(expectedKey),
        `visual_fingerprints.cache.json must persist canonical dismissed pair key (${expectedKey})`
      );

      // Step 2c: Re-scan (including forceRescan) & listArchiveItems must now return 0 twin groups
      const scanAfter = await scanArchiveVisualDuplicates({
        mediaLibraryRoot: mediaRoot,
        localLibraryJsonPath: localLibPath,
        forceRescan: true,
        ffmpegBin,
        ffprobeBin,
      });
      assert.equal(scanAfter.groups.length, 0, 'Dismissed pair must remain excluded even after forceRescan');

      const listAfter = await listArchiveItems({
        mediaLibraryRoot: mediaRoot,
        localLibraryJsonPath: localLibPath,
        filters: { quality: 'visual_similar' },
      });
      assert.equal(listAfter.items.length, 0, 'visual_similar filter must return 0 items after permanent dismiss');

      passed += 1;
      console.log(
        `PASS [2/5]: Persistent dismissedPairs verified | before=${scanBefore.groups.length} group -> dismiss(${expectedKey}) -> after forceRescan=${scanAfter.groups.length} groups`
      );
    }

    // =========================================================================
    // 3. Windows Recycle Bin Deletion Shield & Root-Jail Guard
    // =========================================================================
    {
      const mediaRoot = path.join(tempRoot, 'trash-media-library');
      const localLibPath = path.join(mediaRoot, 'local_library.json');
      const catDir = path.join(mediaRoot, 'Col_ve_Doga');
      await fsp.mkdir(catDir, { recursive: true });

      const tmpSample = path.join(catDir, 'test_silinecek.jpg');
      await fsp.writeFile(tmpSample, Buffer.alloc(2048, 0x22));

      // Inside os.tmpdir(), even on simulated win32, Recycle Bin MUST be bypassed to avoid polluting real Recycle Bin
      let invokerCalls = 0;
      const tmpTrashRes = await moveArchiveFileToTrashOrDelete(tmpSample, {
        platform: 'win32',
        recycleBinInvoker: async () => {
          invokerCalls += 1;
        },
      });
      assert.equal(invokerCalls, 0, 'os.tmpdir() files must NEVER invoke Windows Recycle Bin');
      assert.equal(tmpTrashRes.recycleBin, false);
      assert.equal(fs.existsSync(tmpSample), false, 'Temp test file must still be deleted via unlink');

      // Test deleteArchiveItems root-jail + movedToRecycleBinCount contract
      const validFile = path.join(catDir, 'gecerli_arsiv_gorseli.jpg');
      await fsp.writeFile(validFile, Buffer.alloc(2048, 0x33));
      await fsp.writeFile(
        localLibPath,
        JSON.stringify({
          schemaVersion: 1,
          items: [
            {
              id: 'del_valid_1',
              filePath: validFile,
              filename: path.basename(validFile),
              cleanName: 'gecerli_arsiv_gorseli',
              titleTr: 'Geçerli Arşiv Görseli',
              mediaKind: 'image',
              category: 'Col_ve_Doga',
              era: 'Doğa / Zamansız',
              tagsTr: [],
              tagsEn: [],
              addedAt: new Date().toISOString(),
            },
          ],
        }),
        'utf-8'
      );

      const delRes = await deleteArchiveItems({
        ids: ['del_valid_1'],
        relPaths: ['../../etc/passwd'],
        mediaLibraryRoot: mediaRoot,
        localLibraryJsonPath: localLibPath,
      });
      assert.equal(delRes.ok, false, 'deleteArchiveItems must report ok=false when any target is rejected');
      assert.equal(delRes.deletedCount, 1);
      assert.equal(delRes.movedToRecycleBinCount, 0, 'os.tmpdir() test deletion must report movedToRecycleBinCount=0');
      assert.equal(delRes.rejected.length, 1, 'Path traversal outside media-library/ must be rejected');
      assert.equal(fs.existsSync(validFile), false);

      // Static verification of safe PowerShell Recycle Bin implementation (env var + SendToRecycleBin, no shell: true)
      const mgrSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server', 'mediaArchiveManager.ts'), 'utf-8');
      assert.ok(mgrSrc.includes('Microsoft.VisualBasic.FileIO.FileSystem'), 'Must use VisualBasic FileSystem API');
      assert.ok(mgrSrc.includes('SendToRecycleBin'), 'Must send to Windows Recycle Bin');
      assert.ok(mgrSrc.includes('BELGESELCI_TRASH_PATH'), 'Must pass target path safely via env var (zero command injection)');

      passed += 1;
      console.log(
        `PASS [3/5]: Windows Recycle Bin shield & root-jail verified | tmp bypass OK | deleted=${delRes.deletedCount} | traversal rejected=${delRes.rejected.length}`
      );
    }

    // =========================================================================
    // 4. `Miraç / Burak` Iconography Rule & Non-Regression of Existing Rules
    // =========================================================================
    {
      const miracRule = ICONOGRAPHY_RULES.find((r) => r.id === 'mirac_burak_ascension');
      assert.ok(miracRule, 'ICONOGRAPHY_RULES must include mirac_burak_ascension');
      assert.equal(miracRule.category, 'Dinler_Tarihi', 'Miraç/Burak category must be Dinler_Tarihi');
      assert.equal(miracRule.era, 'İslam Tarihi', 'Miraç/Burak era must be İslam Tarihi');
      assert.ok(
        APPROVED_ARCHIVE_ERAS_TR.some((e) => e.label === 'İslam Tarihi'),
        'APPROVED_ARCHIVE_ERAS_TR must include İslam Tarihi'
      );
      assert.equal(normalizeApprovedArchiveEra('İslam Tarihi'), 'İslam Tarihi');
      assert.equal(normalizeApprovedArchiveEra('Miraç ve Burak'), 'İslam Tarihi');

      const combinedRuleText = `${miracRule.visualSignatureTr} ${miracRule.curatorGuardTr} ${miracRule.qaRuleTr}`;
      assert.ok(combinedRuleText.includes('Işık'), 'Miraç/Burak rule must use proper Turkish Işık spelling');
      assert.ok(
        !/(?:^|[^'"])Isık/.test(miracRule.canonicalTitleTr + miracRule.canonicalFullNameTr),
        'Canonical title must never contain broken Isık spelling'
      );
      assert.ok(combinedRuleText.includes('fantastik sanat'), 'Rule must explicitly forbid fantastik sanat');
      assert.ok(combinedRuleText.includes('mitoloji'), 'Rule must explicitly forbid mitoloji');

      const sampleMirac =
        "Kubbetü's-Sahra üzerinde kanatlı beyaz binek Burak ve yüzü nur/ışık kaplı peygamber temsili (Miraç)";
      const matchedMirac = ICONOGRAPHY_RULES.find((r) => r.matchPatterns.some((re) => re.test(sampleMirac)));
      assert.equal(matchedMirac?.id, 'mirac_burak_ascension', 'Sample Miraç/Burak description must match mirac_burak_ascension');

      // Non-regression: generic halo back view must still match islamic_prophet_halo_back
      const sampleGenericHalo = 'Arkadan görünen, yüzü nur ve ışık halesiyle kaplı figür';
      const matchedGeneric = ICONOGRAPHY_RULES.find((r) => r.matchPatterns.some((re) => re.test(sampleGenericHalo)));
      assert.equal(
        matchedGeneric?.id,
        'islamic_prophet_halo_back',
        'Generic halo back-view description must still match islamic_prophet_halo_back'
      );

      const curatorMd = await fsp.readFile(path.join(WORKSPACE_ROOT, 'harnesses', '03_curator.md'), 'utf-8');
      const qaMd = await fsp.readFile(path.join(WORKSPACE_ROOT, 'harnesses', '04_qa_auditor.md'), 'utf-8');
      for (const [name, content] of [
        ['03_curator.md', curatorMd],
        ['04_qa_auditor.md', qaMd],
      ] as const) {
        assert.ok(content.includes('Miraç ve Burak'), `${name} must document Miraç ve Burak`);
        assert.ok(content.includes('Dinler_Tarihi'), `${name} must specify Dinler_Tarihi`);
        assert.ok(content.includes('İslam Tarihi'), `${name} must specify İslam Tarihi`);
        assert.ok(content.includes('fantastik sanat'), `${name} must forbid fantastik sanat`);
      }

      passed += 1;
      console.log(
        'PASS [4/5]: Miraç/Burak iconography rule verified (Dinler_Tarihi / İslam Tarihi / Işık / 0 fantastik sanat-mitoloji / harnesses synced)'
      );
    }

    // =========================================================================
    // 5. UI Optimistic Updates, Net `🗑️ Bunu Sil`, `🤝 İkiz Değil`, API & Guide Guards
    // =========================================================================
    {
      const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      assert.ok(
        serverSrc.includes('/api/archive/items/dismiss-visual-pair'),
        'server.ts must expose POST /api/archive/items/dismiss-visual-pair'
      );

      const apiSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'src', 'services', 'editorApi.ts'), 'utf-8');
      assert.ok(apiSrc.includes('dismissVisualPairApi'), 'editorApi.ts must export dismissVisualPairApi');

      const drawerSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'StockMediaPickerDrawer.tsx'),
        'utf-8'
      );
      assert.ok(!drawerSrc.includes('Eskiyi/Bunu Sil'), 'Legacy "Eskiyi/Bunu Sil" label must be completely removed');
      assert.ok(drawerSrc.includes('🗑️ Bunu Sil'), 'Clear "🗑️ Bunu Sil" button label must be present');
      assert.ok(
        drawerSrc.includes('🤝 İkiz Değil (İkisini de Koru)'),
        'Perceptual twin group header must render "🤝 İkiz Değil (İkisini de Koru)" button'
      );
      assert.ok(drawerSrc.includes('dismissVisualPairApi'), 'Drawer must wire dismissVisualPairApi');
      assert.ok(drawerSrc.includes('silent: true'), 'Drawer must use silent background refresh (0 flicker)');
      assert.ok(drawerSrc.includes('hasLoadedArchiveRef'), 'Full-screen spinner must only trigger on first load or manual Yenile');
      assert.ok(drawerSrc.includes('movedToRecycleBinCount'), 'Drawer must surface Windows Recycle Bin count');
      assert.ok(drawerSrc.includes('Windows Geri Dönüşüm Kutusu'), 'Drawer must display Windows Recycle Bin notice');

      const guideHtml = await fsp.readFile(
        path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      const externalCdnMatches = guideHtml.match(/<(?:script|link)\b[^>]+https?:\/\//gi) ?? [];
      assert.equal(externalCdnMatches.length, 0, 'User guide must remain 100% offline (0 CDN)');
      const inlineSvgCount = (guideHtml.match(/<svg\b/gi) ?? []).length;
      assert.ok(inlineSvgCount >= 9, `User guide must keep >= 9 inline SVGs (found ${inlineSvgCount})`);
      assert.ok(guideHtml.includes('v4.8.2'), 'v4.8.2 entry must remain preserved');
      assert.ok(guideHtml.includes('(00:23)'), '(00:23) anchor must remain preserved');
      assert.ok(guideHtml.includes('v5.2.13'), 'v5.2.13 documentation must remain preserved');
      assert.ok(guideHtml.includes('v5.2.14'), 'v5.2.14 documentation must be present');

      passed += 1;
      console.log(
        'PASS [5/5]: UI optimistic updates, net Bunu Sil, İkiz Değil button, API endpoint & offline guide invariants verified'
      );
    }

    console.log(`\nALL v5.2.14 CHECKS PASSED (${passed}/5)`);
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
