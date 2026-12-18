/**
 * Belgesel Stüdyosu v5.2.7 — Isolated 0-LLM Test Suite:
 *   1. Smart SHA-256 Deduplication (keeps 1 master: official/categorized > pending/rootless, cleaner/richer Turkish metadata; root-jail on media-library/ only)
 *   2. Image + Video (.mp4/.mkv) + Depth-0 Root Intake Classification, Iconography Rules (Hazreti Muhammed, Billur Köşk), ffmpeg fallback, allowFlashFallback: false
 *   3. 0-LLM Turkish Mojibake Repair (MÃ¼ze -> Müze, DÃ¶nemi -> Dönemi) + Batch Clean Names & Disk Rename + UI/API wiring guards
 *   4. Offline User Guide v5.2.7 invariants (0 CDN, >= 9 inline <svg>, v5.2.7, v5.2.6, v4.8.2, (00:23)) & Constitution Red-Lines
 *   5. v5.2.7-ui-zoomfix: Corrupt image (0x0 / unreadable header) detection as Bozuk Görsel + UI zoom/grid scroll isolation, broken-image onError fallback, and 60-item incremental pagination guards
 *
 * Strictly uses os.tmpdir(), 0 live LLM calls, cleans up in finally.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  deduplicateArchiveItems,
  deleteArchiveItems,
  hasMojibake,
  listArchiveItems,
  renameArchiveItem,
  repairTurkishMojibake,
  resolveStrictlyInsideMediaLibrary,
} from '../server/mediaArchiveManager.ts';

import {
  classifyAndOrganizeIntake,
  cleanArchiveItemNamesWithLlm,
  detectBrokenArchiveName,
  extractVideoMiddleFrameToBase64,
  scanPendingIntake,
} from '../server/services/mediaIntakeClassifier.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const BELGESELCI_ROOT = path.resolve(import.meta.dirname, '..');

// Minimal valid 1x1 PNG (68 bytes)
const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function makeUniquePng(tag: string): Buffer {
  // Append an inert trailing chunk marker after PNG IEND so SHA-256 differs while header remains PNG
  return Buffer.concat([VALID_1X1_PNG, Buffer.from(`--${tag}--`, 'utf-8')]);
}

function makeFakeVideoBytes(tag: string): Buffer {
  return Buffer.from(`FTYP_MOCK_VIDEO_${tag}_${'0'.repeat(64)}`, 'utf-8');
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function runTests(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v527-test-'));
  let passed = 0;

  try {
    console.log(`[v5.2.7 Test] Temp workspace: ${tmpRoot}`);

    // =========================================================================
    // 1. Smart SHA-256 Deduplication + Priority + Root-Jail
    // =========================================================================
    {
      const mediaLib = path.join(tmpRoot, 'suite1', 'media-library');
      const projectMediaDir = path.join(tmpRoot, 'suite1', 'projects', 'baal_belgeseli', 'media');
      const localLibJson = path.join(mediaLib, 'local_library.json');

      fs.mkdirSync(path.join(mediaLib, 'Antik_Mimari'), { recursive: true });
      fs.mkdirSync(path.join(mediaLib, 'legacy_diger'), { recursive: true });
      fs.mkdirSync(path.join(mediaLib, 'yeni_kategoriler', 'nested_drop'), { recursive: true });
      fs.mkdirSync(projectMediaDir, { recursive: true });

      const groupABytes = makeUniquePng('dup-group-a');
      const groupASha = sha256Hex(groupABytes);
      const keepAPath = path.join(mediaLib, 'Antik_Mimari', 'antik_tapinak_avlusu.png');
      const intakeAPath = path.join(mediaLib, 'yeni_kategoriler', 'nested_drop', 'IMG_9991.png');
      const rootAPath = path.join(mediaLib, 'IMG_root_dup.png');
      const projectProtectedPath = path.join(projectMediaDir, 'scene_01_same_hash.png');

      fs.writeFileSync(keepAPath, groupABytes);
      fs.writeFileSync(intakeAPath, groupABytes);
      fs.writeFileSync(rootAPath, groupABytes);
      fs.writeFileSync(projectProtectedPath, groupABytes);

      // Group B: legacy non-official category vs official category with richer Turkish metadata
      const groupBBytes = makeUniquePng('dup-group-b');
      const groupBSha = sha256Hex(groupBBytes);
      const legacyBPath = path.join(mediaLib, 'legacy_diger', 'IMG_0012.png');
      const officialBPath = path.join(mediaLib, 'Antik_Mimari', 'baal_tapinagi_sunagi.png');
      fs.writeFileSync(legacyBPath, groupBBytes);
      fs.writeFileSync(officialBPath, groupBBytes);

      // Group C: two copies in yeni_kategoriler — clean Turkish rich metadata beats mojibake broken copy
      const groupCBytes = makeUniquePng('dup-group-c');
      const groupCSha = sha256Hex(groupCBytes);
      const brokenCPath = path.join(mediaLib, 'yeni_kategoriler', 'IMG_0001_copy.png');
      const cleanCPath = path.join(mediaLib, 'yeni_kategoriler', 'antik_muze_eseri.png');
      fs.writeFileSync(brokenCPath, groupCBytes);
      fs.writeFileSync(cleanCPath, groupCBytes);

      fs.writeFileSync(
        localLibJson,
        JSON.stringify(
          {
            version: 1,
            items: [
              {
                id: 'id_keep_a',
                filePath: keepAPath,
                filename: 'antik_tapinak_avlusu.png',
                mediaKind: 'image',
                category: 'Antik_Mimari',
                era: 'Antik Çağ',
                titleTr: 'Antik Tapınak Avlusu',
                tagsTr: ['tapınak', 'avlu', 'antik'],
                sha256: groupASha,
              },
              {
                id: 'id_intake_a',
                filePath: intakeAPath,
                filename: 'IMG_9991.png',
                mediaKind: 'image',
                category: 'yeni_kategoriler',
                titleTr: 'IMG_9991',
                sha256: groupASha,
              },
              {
                id: 'id_legacy_b',
                filePath: legacyBPath,
                filename: 'IMG_0012.png',
                mediaKind: 'image',
                category: 'legacy_diger',
                titleTr: 'IMG_0012',
                sha256: groupBSha,
              },
              {
                id: 'id_official_b',
                filePath: officialBPath,
                filename: 'baal_tapinagi_sunagi.png',
                mediaKind: 'image',
                category: 'Antik_Mimari',
                era: 'Tunç Çağı',
                titleTr: 'Baal Tapınağı Sunağı',
                tagsTr: ['baal', 'tapınak', 'sunak'],
                sha256: groupBSha,
              },
              {
                id: 'id_broken_c',
                filePath: brokenCPath,
                filename: 'IMG_0001_copy.png',
                mediaKind: 'image',
                category: 'yeni_kategoriler',
                titleTr: 'MÃ¼ze Eseri',
                sha256: groupCSha,
              },
              {
                id: 'id_clean_c',
                filePath: cleanCPath,
                filename: 'antik_muze_eseri.png',
                mediaKind: 'image',
                category: 'yeni_kategoriler',
                era: 'Antik Çağ',
                titleTr: 'Antik Müze Eseri',
                tagsTr: ['müze', 'eser', 'antik'],
                sha256: groupCSha,
              },
            ],
          },
          null,
          2
        ),
        'utf-8'
      );

      const preList = await listArchiveItems({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(preList.stats.total, 7);
      assert.equal(preList.stats.duplicateGroups, 3);
      assert.equal(preList.stats.extraDuplicates, 4);
      assert.equal(preList.stats.duplicates, 7);

      const dedupRes = await deduplicateArchiveItems({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(dedupRes.ok, true);
      assert.equal(dedupRes.duplicateGroups, 3);
      assert.equal(dedupRes.keptCount, 3);
      assert.equal(dedupRes.deletedCount, 4);

      // Master copies preserved
      assert.equal(fs.existsSync(keepAPath), true, 'Categorized Group A master must be preserved');
      assert.equal(fs.existsSync(officialBPath), true, 'Official categorized Group B master must be preserved');
      assert.equal(fs.existsSync(cleanCPath), true, 'Cleaner Turkish Group C master must be preserved');

      // Excess duplicates removed
      assert.equal(fs.existsSync(intakeAPath), false, 'yeni_kategoriler duplicate must be deleted');
      assert.equal(fs.existsSync(rootAPath), false, 'root duplicate must be deleted');
      assert.equal(fs.existsSync(legacyBPath), false, 'legacy duplicate must be deleted');
      assert.equal(fs.existsSync(brokenCPath), false, 'broken mojibake duplicate must be deleted');

      // Project file with identical SHA-256 NEVER touched
      assert.equal(fs.existsSync(projectProtectedPath), true, 'Project media copy must NEVER be deleted');

      // Security root-jail check against traversal / projects/
      const jailBlocked = resolveStrictlyInsideMediaLibrary(mediaLib, '../projects/baal_belgeseli/media/scene_01_same_hash.png');
      assert.equal(jailBlocked.safe, false, 'Path traversal out of media-library must be blocked');
      const deleteBlocked = await deleteArchiveItems({
        relPaths: ['../projects/baal_belgeseli/media/scene_01_same_hash.png'],
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(deleteBlocked.deletedCount, 0);
      assert.equal(deleteBlocked.rejected.length, 1);
      assert.equal(fs.existsSync(projectProtectedPath), true);

      // Post-list confirms 0 duplicates remain & local_library.json is synced
      const postList = await listArchiveItems({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(postList.stats.total, 3);
      assert.equal(postList.stats.duplicateGroups, 0);
      assert.equal(postList.stats.extraDuplicates, 0);
      assert.equal(postList.stats.duplicates, 0);

      // Idempotent second run
      const secondRun = await deduplicateArchiveItems({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(secondRun.ok, true);
      assert.equal(secondRun.deletedCount, 0);

      passed += 1;
      console.log('PASS [1/5]: Smart SHA-256 deduplication priority, cleanup, local_library sync & root-jail verified');
    }

    // =========================================================================
    // 2. Image + Video + Depth-0 Root Intake & Iconography & Flash Guard
    // =========================================================================
    {
      const mediaLib = path.join(tmpRoot, 'suite2', 'media-library');
      const localLibJson = path.join(mediaLib, 'local_library.json');
      const intakeDir = path.join(mediaLib, 'yeni_kategoriler');
      const catMimariDir = path.join(mediaLib, 'mimari_tapinak');
      const catInsanDir = path.join(mediaLib, 'insan_topluluk');

      fs.mkdirSync(intakeDir, { recursive: true });
      fs.mkdirSync(catMimariDir, { recursive: true });
      fs.mkdirSync(catInsanDir, { recursive: true });

      // Already existing library file -> duplicate in intake must be skipped with 0 LLM
      const existingPng = makeUniquePng('already-in-lib');
      fs.writeFileSync(path.join(catMimariDir, 'mevcut_sutun.png'), existingPng);
      fs.writeFileSync(path.join(intakeDir, 'kopya_sutun.png'), existingPng);

      // 1) Opaque video (.mkv) -> Vision frame extractor hook
      const opaqueVideoMkv = path.join(intakeDir, 'VID_0042.mkv');
      fs.writeFileSync(opaqueVideoMkv, makeFakeVideoBytes('mkv-vision-storm'));

      // 2) Opaque video (.mp4) when ffmpeg frame extraction returns null -> safe text fallback
      const opaqueVideoNoFfmpeg = path.join(intakeDir, 'IMG_9012.mp4');
      fs.writeFileSync(opaqueVideoNoFfmpeg, makeFakeVideoBytes('mp4-no-ffmpeg'));

      // 3) Iconography video (.mp4) — Hazreti Muhammed
      const prophetVideo = path.join(intakeDir, 'arkadan_nur_halesi_peygamber_yuruyusu.mp4');
      fs.writeFileSync(prophetVideo, makeFakeVideoBytes('prophet-halo'));

      // 4) Iconography image (.png) — Sebe Melikesi Belkıs ve Billur Köşk
      const belkisImg = path.join(intakeDir, 'cam_taban_uzerinde_yuruyen_kadin_saray.png');
      fs.writeFileSync(belkisImg, makeUniquePng('belkis-crystal-floor'));

      // 5) Depth-0 root uncategorized file directly inside media-library/
      const rootImg = path.join(mediaLib, 'antik_kale_manzarasi.png');
      fs.writeFileSync(rootImg, makeUniquePng('root-uncategorized'));

      // Real extractVideoMiddleFrameToBase64 failure safety check (no crash, cleans tmpdir)
      const beforeTmpFiles = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('belgesel-intake-frame-'));
      const missingExtract = await extractVideoMiddleFrameToBase64(path.join(tmpRoot, 'does_not_exist.mp4'));
      assert.equal(missingExtract, null);
      const afterTmpFiles = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('belgesel-intake-frame-'));
      assert.equal(afterTmpFiles.length, beforeTmpFiles.length, 'extractVideoMiddleFrameToBase64 must clean temp files');

      const preScan = await scanPendingIntake(mediaLib);
      assert.equal(preScan.pendingCount, 6, 'Should detect intake images, videos, duplicate, and depth-0 root file');
      assert.ok(preScan.files.some((f) => f.filename === 'VID_0042.mkv' && f.mediaKind === 'video'));
      assert.ok(preScan.files.some((f) => f.filename === 'IMG_9012.mp4' && f.mediaKind === 'video'));
      assert.ok(preScan.files.some((f) => f.filename === 'antik_kale_manzarasi.png' && f.relativeIntakePath === 'antik_kale_manzarasi.png'));
      assert.ok(!preScan.files.some((f) => f.filename === 'mevcut_sutun.png'), 'Categorized folder files must NOT be scanned as pending');

      const visionSeenFilenames: string[] = [];
      const textSeenFilenames: string[] = [];

      const classifyRes = await classifyAndOrganizeIntake({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
        extractVideoFrame: async (videoPath) => {
          if (videoPath.endsWith('VID_0042.mkv')) {
            return { mimeType: 'image/jpeg', dataBase64: VALID_1X1_PNG.toString('base64') };
          }
          // Simulate ffmpeg missing / unable to decode for IMG_9012.mp4
          return null;
        },
        visionInvoker: async ({ images }) => {
          for (const im of images) visionSeenFilenames.push(im.filename);
          return {
            modelUsed: 'gemini-4-hydrogen',
            text: JSON.stringify(
              images.map((im) => ({
                index: im.index,
                filename: im.filename,
                category: 'doga_atmosfer',
                titleTr: 'Fırtınalı Dağ Zirvesi',
                slugName: 'firtinali_dag_zirvesi',
                era: 'Doğa / Zamansız',
                descriptionTr: 'Bulutlu fırtınalı dağ zirvesi videosu.',
                tags: ['fırtına', 'dağ', 'bulut', 'atmosfer'],
                tagsEn: ['storm', 'mountain', 'clouds'],
                confidence: 0.92,
                needsManualReview: false,
                reason: 'Video orta karesinde fırtınalı dağ zirvesi görüldü.',
              }))
            ),
          };
        },
        llmInvoker: async ({ prompt }) => {
          const payloadMarker = 'Aşağıdaki medya dosyalarını sınıflandır';
          const markerIdx = prompt.indexOf(payloadMarker);
          const arrayStart = prompt.indexOf('[', markerIdx >= 0 ? markerIdx : 0);
          const parsedInput = JSON.parse(prompt.slice(arrayStart, prompt.lastIndexOf(']') + 1)) as Array<{
            index: number;
            filename: string;
            mediaKind: string;
          }>;
          for (const item of parsedInput) textSeenFilenames.push(item.filename);

          const decisions = parsedInput.map((item) => {
            if (item.filename === 'IMG_9012.mp4') {
              return {
                index: item.index,
                filename: item.filename,
                category: '_manuel_inceleme',
                titleTr: 'Bilinmeyen Video',
                slugName: 'bilinmeyen_video',
                era: 'Antik Çağ',
                confidence: 0.3,
                needsManualReview: true,
                reason: 'ffmpeg karesi yok ve dosya adı anlamsız; manuel incelemeye ayrıldı.',
              };
            }
            if (item.filename.includes('peygamber')) {
              return {
                index: item.index,
                filename: item.filename,
                category: 'doga_atmosfer', // deliberately slightly off to confirm ICONOGRAPHY_RULES override
                titleTr: 'Hazreti Muhammed Temsili',
                slugName: 'peygamber_nur_temsili',
                era: 'Orta Çağ',
                descriptionTr: 'Arkadan resmedilen başı nur halesi kaplı peygamber temsili.',
                tags: ['hazreti muhammed', 'nur halesi'],
                confidence: 0.94,
                needsManualReview: false,
                reason: 'İslami peygamber ikonografisi.',
              };
            }
            if (item.filename.includes('cam_taban')) {
              return {
                index: item.index,
                filename: item.filename,
                category: 'arkeoloji_eser', // confirm ICONOGRAPHY_RULES overrides to mimari_tapinak
                titleTr: 'Cam Taban Saray',
                slugName: 'cam_taban_saray',
                era: 'Demir Çağı',
                descriptionTr: 'Antik sarayda cam taban üzerinde yürüyen kadın.',
                tags: ['cam taban', 'belkıs'],
                confidence: 0.91,
                needsManualReview: false,
                reason: 'Billur Köşk kıssası.',
              };
            }
            return {
              index: item.index,
              filename: item.filename,
              category: 'mimari_tapinak',
              titleTr: 'Antik Kale Manzarası',
              slugName: 'antik_kale_manzarasi',
              era: 'Antik Çağ',
              descriptionTr: 'Tarihi taş kale görünümü.',
              tags: ['kale', 'antik', 'taş'],
              confidence: 0.9,
              needsManualReview: false,
              reason: 'Tarihi kale.',
            };
          });

          return {
            modelUsed: 'gemini-4-hydrogen',
            text: JSON.stringify(decisions),
          };
        },
      });

      assert.equal(classifyRes.status, 'partial_manual_review');
      assert.equal(classifyRes.deduplicated, 1, 'Duplicate copy must be skipped before LLM');
      assert.equal(classifyRes.moved, 4, 'VID_0042.mkv, prophet mp4, belkis png, and root png should move');
      assert.equal(classifyRes.manualReviewNeeded, 1, 'Opaque video without ffmpeg frame should move safely to _manuel_inceleme');
      assert.equal(classifyRes.pendingCount, 0, 'Zero pending items left after classification');
      assert.equal(classifyRes.modelUsed, 'gemini-4-hydrogen');
      assert.deepEqual(visionSeenFilenames, ['VID_0042.mkv']);
      assert.ok(textSeenFilenames.includes('IMG_9012.mp4'));
      assert.equal(fs.existsSync(path.join(intakeDir, 'kopya_sutun.png')), false);
      assert.equal(fs.existsSync(rootImg), false, 'Depth-0 root file must be moved out of root');
      assert.equal(fs.existsSync(path.join(intakeDir, '_manuel_inceleme', 'IMG_9012.mp4')), true);

      // Verify Iconography Rules were enforced in local_library.json
      const libDoc = JSON.parse(fs.readFileSync(localLibJson, 'utf-8')) as {
        items: Array<{ titleTr?: string; category?: string; mediaKind?: string }>;
      };
      const prophetItem = libDoc.items.find((it) => it.titleTr === 'Hazreti Muhammed');
      assert.ok(prophetItem, 'Hazreti Muhammed canonical title must be applied');
      assert.equal(prophetItem?.category, 'Dinler_Tarihi');
      assert.equal(prophetItem?.mediaKind, 'video');

      const belkisItem = libDoc.items.find((it) => it.titleTr === 'Sebe Melikesi Belkıs ve Billur Köşk');
      assert.ok(belkisItem, 'Sebe Melikesi Belkıs ve Billur Köşk canonical title must be applied');
      assert.equal(belkisItem?.category, 'Antik_Mimari');

      // Check allowFlashFallback: false guard -> deferred_llm_offline without throwing
      const flashGuardFile = path.join(intakeDir, 'flash_guard_test.png');
      fs.writeFileSync(flashGuardFile, makeUniquePng('flash-guard'));
      const flashRes = await classifyAndOrganizeIntake({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
        llmInvoker: async () => {
          const err = new Error('FLASH_APPROVAL_REQUIRED') as Error & { code: string };
          err.code = 'FLASH_APPROVAL_REQUIRED';
          throw err;
        },
      });
      assert.equal(flashRes.status, 'deferred_llm_offline');
      assert.equal(flashRes.deferredLlmOffline, true);
      assert.equal(fs.existsSync(flashGuardFile), true, 'File must stay untouched when Flash approval is required');

      passed += 1;
      console.log('PASS [2/5]: Image + Video (.mkv/.mp4) + root intake, Vision mid-frame hook, Iconography & Flash guard verified');
    }

    // =========================================================================
    // 3. 0-LLM Mojibake Repair + Batch Clean Names & UI/API Wiring Guards
    // =========================================================================
    {
      // Mojibake unit checks
      assert.equal(hasMojibake('MÃ¼ze'), true);
      assert.equal(hasMojibake('DÃ¶nemi'), true);
      assert.equal(hasMojibake('Antik Müze Dönemi'), false);

      assert.equal(repairTurkishMojibake('MÃ¼ze'), 'Müze');
      assert.equal(repairTurkishMojibake('DÃ¶nemi'), 'Dönemi');
      assert.equal(repairTurkishMojibake('GÃ¶beklitepe KÃ¼ltÃ¼rÃ¼ Åžehir Ã‡aÄŸÄ±'), 'Göbeklitepe Kültürü Şehir Çağı');
      assert.equal(repairTurkishMojibake('Müze Dönemi — Göbeklitepe'), 'Müze Dönemi — Göbeklitepe');

      const mediaLib = path.join(tmpRoot, 'suite3', 'media-library');
      const localLibJson = path.join(mediaLib, 'local_library.json');
      const catArkeo = path.join(mediaLib, 'Antik_Mimari');
      const catMimari = path.join(mediaLib, 'Dinler_Tarihi');
      fs.mkdirSync(catArkeo, { recursive: true });
      fs.mkdirSync(catMimari, { recursive: true });

      const brokenMojibakePath = path.join(catArkeo, 'MÃ¼ze_DÃ¶nemi_eseri.png');
      const brokenEnglishPath = path.join(catMimari, 'ancient_temple_IMG_4412.png');
      const cleanPath = path.join(catMimari, 'antik_tas_sunak.png');
      fs.writeFileSync(brokenMojibakePath, makeUniquePng('mojibake-1'));
      fs.writeFileSync(brokenEnglishPath, makeUniquePng('english-2'));
      fs.writeFileSync(cleanPath, makeUniquePng('clean-3'));

      const mojibakeBytes = fs.readFileSync(brokenMojibakePath);
      const englishBytes = fs.readFileSync(brokenEnglishPath);
      const cleanBytes = fs.readFileSync(cleanPath);

      fs.writeFileSync(
        localLibJson,
        JSON.stringify(
          {
            version: 1,
            items: [
              {
                id: 'bad_moji_1',
                filePath: brokenMojibakePath,
                filename: 'MÃ¼ze_DÃ¶nemi_eseri.png',
                mediaKind: 'image',
                category: 'Antik_Mimari',
                era: 'Antik Ã‡aÄŸ',
                titleTr: 'MÃ¼ze DÃ¶nemi Eseri',
                tagsTr: ['MÃ¼ze', 'Eser'],
                sha256: sha256Hex(mojibakeBytes),
              },
              {
                id: 'bad_en_2',
                filePath: brokenEnglishPath,
                filename: 'ancient_temple_IMG_4412.png',
                mediaKind: 'image',
                category: 'Dinler_Tarihi',
                era: 'Antik Çağ',
                titleTr: 'ancient_temple_IMG_4412',
                tagsTr: [],
                sha256: sha256Hex(englishBytes),
              },
              {
                id: 'clean_ok_3',
                filePath: cleanPath,
                filename: 'antik_tas_sunak.png',
                mediaKind: 'image',
                category: 'Dinler_Tarihi',
                era: 'Antik Çağ',
                titleTr: 'Antik Taş Sunak',
                tagsTr: ['antik', 'sunak'],
                sha256: sha256Hex(cleanBytes),
              },
            ],
          },
          null,
          2
        ),
        'utf-8'
      );

      assert.equal(
        detectBrokenArchiveName({ filename: 'MÃ¼ze_DÃ¶nemi_eseri.png', titleTr: 'MÃ¼ze DÃ¶nemi Eseri' }).isBroken,
        true
      );

      const preList = await listArchiveItems({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(preList.stats.badNames, 2, 'Should flag both mojibake and broken English/IMG files');
      const listedMoji = preList.items.find((i) => i.id === 'bad_moji_1');
      assert.ok(listedMoji);
      assert.equal(listedMoji?.hasBadName, true);
      assert.equal(listedMoji?.titleTr, 'Müze Dönemi Eseri', 'UI display title should repair mojibake deterministically');
      assert.equal(listedMoji?.era, 'Antik Çağ', 'UI display era should repair mojibake deterministically');

      // Run cleanArchiveItemNamesWithLlm (simulated Gemini 4 Hydrogen response, plus a garbled suffix Qwen guard check)
      const badItems = preList.items.filter((i) => i.hasBadName);
      const { suggestions } = await cleanArchiveItemNamesWithLlm({
        items: badItems.map((i) => ({
          id: i.id,
          filename: i.filename,
          titleTr: i.titleTr,
          category: i.category,
          era: i.era,
          tagsTr: i.tagsTr,
          tagsEn: i.tagsEn,
          relPath: i.relPath,
        })),
        llmInvoker: async () => ({
          modelUsed: 'gemini-4-hydrogen',
          text: JSON.stringify([
            {
              index: 0,
              id: 'bad_moji_1',
              titleTr: 'Antik Müze Eseri',
              category: 'arkeoloji_eser',
              era: 'Antik Çağ',
              tagsTr: ['müze', 'arkeoloji', 'eser'],
              reason: 'Mojibake düzeltildi.',
            },
            {
              index: 1,
              id: 'bad_en_2',
              titleTr: 'Antik Tapınak',
              category: 'mimari_tapinak',
              era: 'Antik Çağ',
              tagsTr: ['antik', 'tapınak'],
              reason: 'İngilizce ad temizlendi.',
            },
          ]),
        }),
      });

      assert.equal(suggestions.length, 2);
      for (const s of suggestions) {
        const res = await renameArchiveItem({
          id: s.id,
          input: {
            titleTr: s.titleTr,
            category: s.category,
            era: s.era,
            tagsTr: s.tagsTr,
            renameDiskFile: true,
          },
          mediaLibraryRoot: mediaLib,
          localLibraryJsonPath: localLibJson,
        });
        assert.equal(res.ok, true);
        assert.equal(hasMojibake(res.item.filename), false);
        assert.equal(hasMojibake(res.item.titleTr), false);
      }

      const postList = await listArchiveItems({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(postList.stats.badNames, 0, 'All badNames should be resolved cleanly after batch rename');
      assert.equal(postList.stats.total, 3);

      // Static UI / API / Route wiring guards
      const serverTs = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      const editorApiTs = fs.readFileSync(path.join(BELGESELCI_ROOT, 'src', 'services', 'editorApi.ts'), 'utf-8');
      const drawerTsx = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'StockMediaPickerDrawer.tsx'),
        'utf-8'
      );

      assert.ok(serverTs.includes("app.post('/api/archive/items/deduplicate'"), 'server.ts must expose deduplicate route');
      assert.ok(serverTs.includes('deduplicateArchiveItems('), 'server.ts must call deduplicateArchiveItems');
      assert.ok(serverTs.includes(".mkv': 'video/x-matroska'") || serverTs.includes(".mkv': 'video/x-matroska"), 'server.ts must stream .mkv previews');

      const mediaArchiveSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'server', 'mediaArchiveManager.ts'),
        'utf-8'
      );
      const cleanNamesFnSlice = editorApiTs.slice(
        editorApiTs.indexOf('export async function cleanArchiveNamesApi('),
        editorApiTs.indexOf('export async function deduplicateArchiveItemsApi(')
      );
      const autoClassifyFnSlice = editorApiTs.slice(
        editorApiTs.indexOf('export async function autoClassifyMediaIntake('),
        editorApiTs.indexOf('export interface ResetProjectPlanMediaResponse')
      );

      assert.ok(editorApiTs.includes('export async function deduplicateArchiveItemsApi('));
      assert.ok(
        cleanNamesFnSlice.includes('resolveAllowFlashFallback(') &&
          cleanNamesFnSlice.includes('buildLlmJsonHeaders(settings, { allowFlashFallback: effectiveAllowFlash })') &&
          cleanNamesFnSlice.includes('allowFlashFallback: effectiveAllowFlash'),
        'cleanArchiveNamesApi must route allowFlashFallback through resolveAllowFlashFallback'
      );
      assert.ok(
        autoClassifyFnSlice.includes('resolveAllowFlashFallback(') &&
          autoClassifyFnSlice.includes('buildLlmJsonHeaders(settings, { allowFlashFallback: effectiveAllowFlash })') &&
          autoClassifyFnSlice.includes('allowFlashFallback: effectiveAllowFlash'),
        'autoClassifyMediaIntake must route allowFlashFallback through resolveAllowFlashFallback'
      );
      for (const [label, slice] of [
        ['cleanArchiveNamesApi', cleanNamesFnSlice],
        ['autoClassifyMediaIntake', autoClassifyFnSlice],
        ['StockMediaPickerDrawer.tsx', drawerTsx],
        ['mediaArchiveManager.ts', mediaArchiveSrc],
      ] as const) {
        assert.ok(
          !slice.includes('gemini-3.1-flash-lite'),
          `${label} must NEVER reference forbidden gemini-3.1-flash-lite`
        );
      }

      assert.ok(drawerTsx.includes('Dubleleri Temizle'), 'Drawer must render Dubleleri Temizle button');
      assert.ok(drawerTsx.includes('Evet, Dubleleri Sil'), 'Drawer must have 2-step deduplication confirm');
      assert.ok(drawerTsx.includes('Tasnif Bekleyenleri Kategorize Et'), 'Drawer must render Pending Intake button');
      assert.ok(drawerTsx.includes('Bozuk İsimleri Toplu Temizle'), 'Drawer must render Bulk Clean Bad Names button');
      assert.ok(drawerTsx.includes('Durdur'), 'Drawer must render cancel (Durdur) button during bulk clean');
      assert.ok(drawerTsx.includes('işlendi...'), 'Drawer must show live progress count');

      passed += 1;
      console.log('PASS [3/5]: 0-LLM mojibake repair, batch clean-names disk rename & UI/API wiring verified');
    }

    // =========================================================================
    // 4. Offline User Guide v5.2.7 Invariants & Constitution Red-Lines
    // =========================================================================
    {
      const guideHtml = fs.readFileSync(
        path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      const externalCdnMatches =
        guideHtml.match(/<(?:script|link)\b[^>]+(?:src|href)\s*=\s*["']https?:\/\//gi) || [];
      assert.equal(externalCdnMatches.length, 0, 'Offline user guide must have 0 external CDN tags');
      const inlineSvgCount = (guideHtml.match(/<svg\b/gi) || []).length;
      assert.ok(inlineSvgCount >= 9, `Offline user guide must keep >= 9 inline <svg>, got ${inlineSvgCount}`);
      assert.ok(guideHtml.includes('v4.8.2'), 'Offline user guide must preserve v4.8.2');
      assert.ok(guideHtml.includes('(00:23)'), 'Offline user guide must preserve (00:23)');
      assert.ok(guideHtml.includes('v5.2.6'), 'Offline user guide must preserve v5.2.6');
      assert.ok(guideHtml.includes('v5.2.7'), 'Offline user guide must document v5.2.7');

      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      assert.ok(
        serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
        'BRAND_INTRO_CACHE_VERSION must stay v4.8.2'
      );

      passed += 1;
      console.log(
        `PASS [4/5]: Offline guide verified (0 CDN, ${inlineSvgCount} inline <svg>, v5.2.7, v5.2.6, v4.8.2, (00:23)) & red-lines intact`
      );
    }

    // =========================================================================
    // 5. v5.2.7-ui-zoomfix: Corrupt Image Detection + Zoom/Grid Wrap + onError + Pagination Guards
    // =========================================================================
    {
      const mediaLib = path.join(tmpRoot, 'suite5', 'media-library');
      const localLibJson = path.join(mediaLib, 'local_library.json');
      const digerDir = path.join(mediaLib, 'Diger');
      const mimariDir = path.join(mediaLib, 'mimari_tapinak');
      fs.mkdirSync(digerDir, { recursive: true });
      fs.mkdirSync(mimariDir, { recursive: true });

      // 1) All-zero corrupt .jpg (mirrors col_vadisinde_kalabalik_ticari_pazar.jpg)
      const corruptZeroJpg = path.join(digerDir, 'bozuk_sifir_gorsel.jpg');
      fs.writeFileSync(corruptZeroJpg, Buffer.alloc(4096, 0));

      // 2) Random garbage bytes .png (unreadable header)
      const corruptGarbagePng = path.join(digerDir, 'bozuk_header_gorsel.png');
      fs.writeFileSync(corruptGarbagePng, Buffer.from('NOT_A_VALID_PNG_FILE_HEADER_1234567890', 'utf-8'));

      // 3) Valid 1920x1080 PNG header (non-corrupt control)
      const validHdPng = Buffer.from(VALID_1X1_PNG);
      validHdPng.writeUInt32BE(1920, 16);
      validHdPng.writeUInt32BE(1080, 20);
      const validControlPath = path.join(mimariDir, 'saglam_antik_tapinak.png');
      fs.writeFileSync(validControlPath, validHdPng);

      const allRes = await listArchiveItems({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(allRes.stats.total, 3);
      assert.equal(allRes.stats.problematic, 2, 'Both corrupt images must count toward stats.problematic');

      const probRes = await listArchiveItems({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
        filters: { quality: 'problematic' },
      });
      assert.equal(probRes.items.length, 2, 'Sorunlu/Düşük Kalite filter must return both corrupt images');

      for (const fname of ['bozuk_sifir_gorsel.jpg', 'bozuk_header_gorsel.png']) {
        const hit = probRes.items.find((i) => i.filename === fname);
        assert.ok(hit, `${fname} must be listed in problematic filter`);
        assert.equal(hit.width, 0);
        assert.equal(hit.height, 0);
        assert.equal(hit.hasProblem, true);
        assert.ok(hit.qualityFlags.includes('corrupt'), `${fname} must have corrupt qualityFlag`);
        assert.ok(hit.qualityNote.includes('Bozuk Görsel'), `${fname} must include Bozuk Görsel qualityNote`);
      }

      const validHit = allRes.items.find((i) => i.filename === 'saglam_antik_tapinak.png');
      assert.ok(validHit);
      assert.equal(validHit.width, 1920);
      assert.equal(validHit.height, 1080);
      assert.equal(validHit.hasProblem, false);
      assert.ok(!validHit.qualityFlags.includes('corrupt'));

      // StockMediaPickerDrawer.tsx UI layout, broken-image fallback, and incremental pagination guards
      const drawerSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'StockMediaPickerDrawer.tsx'),
        'utf-8'
      );

      // Modal uses stable height + flex-col overflow-hidden
      assert.ok(
        drawerSrc.includes('h-[90vh] max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden'),
        'Standalone modal must use h-[90vh] max-h-[90vh] flex-col overflow-hidden'
      );
      // Separate scroll wrapper around grid (NEVER overflow-y-auto directly on grid!)
      assert.ok(
        drawerSrc.includes('flex-1 min-h-0 overflow-y-auto pr-1'),
        'Scroll container must use flex-1 min-h-0 overflow-y-auto pr-1'
      );
      assert.ok(
        drawerSrc.includes('auto-rows-max content-start'),
        'Cards grid must use auto-rows-max content-start'
      );
      // Verify NO className combines `grid` and `overflow-y-auto` on the same element
      const classNameMatches = drawerSrc.match(/className=(?:\{`[^`]*`\}|"[^"]*")/g) || [];
      for (const cls of classNameMatches) {
        if (/\bgrid\b/.test(cls)) {
          assert.ok(
            !cls.includes('overflow-y-auto'),
            `overflow-y-auto must NEVER be placed directly on a display:grid element: ${cls}`
          );
          assert.ok(
            !cls.includes('max-h-['),
            `max-h-[...] must NEVER be placed directly on a display:grid element: ${cls}`
          );
        }
      }
      // Cards have min-w-0 flex flex-col and shrink-0 aspect-video preview
      assert.ok(
        drawerSrc.includes('min-w-0 flex flex-col overflow-hidden'),
        'Cards must use min-w-0 flex flex-col'
      );
      assert.ok(
        drawerSrc.includes('relative shrink-0 aspect-video w-full overflow-hidden bg-black'),
        'Card preview containers must use shrink-0 aspect-video'
      );
      // Broken image fallback onError + clean placeholder
      assert.ok(
        drawerSrc.includes('onError={() => setMediaLoadError(true)}') &&
          drawerSrc.includes('onError={() => setImgError(true)}'),
        'Both archive and stock cards must wire onError fallback'
      );
      assert.ok(
        drawerSrc.includes('⚠️ Görüntülenemeyen / Bozuk Dosya'),
        'Broken image placeholder text must be present'
      );
      assert.ok(
        drawerSrc.includes("corrupt:") && drawerSrc.includes("label: 'Bozuk Görsel'"),
        'QUALITY_FLAG_META must map corrupt to Bozuk Görsel'
      );
      // Incremental pagination (60 initial + +60 / Tümünü Göster)
      assert.ok(
        drawerSrc.includes('ARCHIVE_INITIAL_PAGE_SIZE = 60') &&
          drawerSrc.includes('ARCHIVE_PAGE_STEP = 60') &&
          drawerSrc.includes('Daha Fazla Göster') &&
          drawerSrc.includes('Tümünü Göster'),
        'Incremental pagination (60 + Daha Fazla Göster + Tümünü Göster) must be wired'
      );

      passed += 1;
      console.log(
        'PASS [5/5]: Corrupt image (0x0) Bozuk Görsel detection + zoom/grid scroll isolation + onError fallback + 60-item pagination verified'
      );
    }

    console.log(`\nALL ${passed}/5 v5.2.7 TS TESTS PASSED.`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('\nFAIL:', err);
  process.exit(1);
});
