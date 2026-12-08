import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  backupProjectAiImagesToLibrary,
  classifyAndOrganizeIntake,
  ContextLengthExceededError,
  FlashApprovalRequiredError,
  generateContentWithKeyAndModelFailover,
  parseJsonArrayFromLlmResponse,
  readActiveLocalLibrary,
  resetGeminiKeyPoolStateForTests,
  scanPendingIntake,
} from '../server.ts';

function sha256Of(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function runTests() {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgesel-v39a-intake-test-'));
  try {
    // =========================================================================
    // SCENARIO 1: Metadata'lı YZ Görseli -> doğru kategori + temiz ad_<sha6>.png
    //             + _pending_meta.json temizliği + local_library.json senkronu
    // =========================================================================
    {
      const libRoot = path.join(tempRoot, 's1_media_library');
      const antikDir = path.join(libRoot, 'antik_anadolu');
      const dinlerDir = path.join(libRoot, 'dinler_tarihi');
      const yzArsivDir = path.join(libRoot, 'yeni_kategoriler', '_yz_arsiv');
      const manuelIgnoreDir = path.join(libRoot, 'yeni_kategoriler', '_manuel_inceleme');
      await fsp.mkdir(antikDir, { recursive: true });
      await fsp.mkdir(dinlerDir, { recursive: true });
      await fsp.mkdir(yzArsivDir, { recursive: true });
      await fsp.mkdir(manuelIgnoreDir, { recursive: true });

      const rawBytes = Buffer.from('FAKE_PNG_GOBEKLI_T_PILLAR_FOX_RELIEF_001');
      const rawSha = sha256Of(rawBytes);
      const rawFilePath = path.join(yzArsivDir, 'scene_04_raw.png');
      await fsp.writeFile(rawFilePath, rawBytes);

      // Should be ignored by scanner: _manuel_inceleme/ and hidden dotfiles
      await fsp.writeFile(path.join(manuelIgnoreDir, 'ignored_manual.jpg'), Buffer.from('IGNORED'));
      await fsp.writeFile(path.join(yzArsivDir, '.hidden_temp.png'), Buffer.from('HIDDEN'));

      const pendingMetaPath = path.join(yzArsivDir, '_pending_meta.json');
      await fsp.writeFile(
        pendingMetaPath,
        JSON.stringify(
          {
            schemaVersion: '1.0',
            updatedAt: new Date().toISOString(),
            items: [
              {
                sha256: rawSha,
                originalName: 'scene_04_raw.png',
                archivedFilename: 'scene_04_raw.png',
                projectSlug: 'gobeklitepe_mock',
                imagePrompt: 'Close-up documentary photo of Neolithic limestone T-pillar with fox relief carving in Gobeklitepe',
                narration: 'On iki bin yıl önce taş ustaları T biçimli sütunlara tilki ve akbaba kabartmaları işledi.',
                chapterTitle: 'Bölüm 2: Taşa Kazınan Semboller',
                visualStyle: 'Cinematic historical documentary photography',
                archivedAt: new Date().toISOString(),
              },
            ],
          },
          null,
          2
        ),
        'utf-8'
      );

      const localLibJson = path.join(libRoot, 'local_library.json');
      await fsp.writeFile(
        localLibJson,
        JSON.stringify({ schemaVersion: '1.0', updatedAt: new Date().toISOString(), items: [] }, null, 2),
        'utf-8'
      );

      const preScan = await scanPendingIntake(libRoot);
      assert.equal(preScan.pendingCount, 1, 'Should find exactly 1 pending file (ignoring _manuel_inceleme & dotfiles)');
      assert.equal(preScan.aiArchiveCount, 1);
      assert.equal(preScan.manualCount, 0);
      assert.deepEqual(preScan.existingCategories, ['antik_anadolu', 'dinler_tarihi']);
      assert.equal(preScan.files[0].meta?.chapterTitle, 'Bölüm 2: Taşa Kazınan Semboller');

      let capturedPrompt = '';
      const result = await classifyAndOrganizeIntake({
        mediaLibraryRoot: libRoot,
        localLibraryJsonPath: localLibJson,
        parseJsonArray: parseJsonArrayFromLlmResponse,
        llmInvoker: async ({ prompt }) => {
          capturedPrompt = prompt;
          // Intentionally wrap in <think> + trailing comma to verify 4-stage JSON repair integration
          return {
            modelUsed: 'custom/qwen4:latest',
            text: `<think>Gobeklitepe T-pillar belongs in antik_anadolu.</think>
\`\`\`json
[
  {
    "index": 0,
    "category": "antik_anadolu",
    "slugName": "Neolitik Göbeklitepe T-Sütun",
    "titleTr": "Göbeklitepe T Sütun Tilki Kabartması",
    "era": "Neolitik Çağ",
    "tags": ["göbeklitepe", "neolitik", "t sütun", "tilki kabartma", "anadolu"],
    "confidence": 0.96,
    "needsManualReview": false,
    "reason": "Metadata Göbeklitepe Neolitik T sütununu net tanımlıyor",
  },
]
\`\`\``,
          };
        },
      });

      assert.ok(capturedPrompt.includes('Neolithic limestone T-pillar'), 'LLM prompt must include _pending_meta.json imagePrompt');
      assert.equal(result.status, 'completed');
      assert.equal(result.moved, 1);
      assert.equal(result.deduplicated, 0);
      assert.equal(result.manualReviewNeeded, 0);
      assert.equal(result.pendingCount, 0);
      assert.equal(result.deferredLlmOffline, false);

      const expectedFilename = `neolitik_gobeklitepe_t_sutun_${rawSha.slice(0, 6)}.png`;
      const expectedTargetPath = path.join(antikDir, expectedFilename);
      assert.equal(fs.existsSync(expectedTargetPath), true, `Moved file must exist at ${expectedTargetPath}`);
      assert.equal(fs.existsSync(rawFilePath), false, 'Source intake file must be removed after move');
      assert.equal(sha256Of(await fsp.readFile(expectedTargetPath)), rawSha, 'Moved file bytes must be identical');

      // Verify _pending_meta.json entry was cleaned up
      const updatedMeta = JSON.parse(await fsp.readFile(pendingMetaPath, 'utf-8')) as { items: unknown[] };
      assert.equal(updatedMeta.items.length, 0, '_pending_meta.json must no longer contain moved item');

      // Verify local_library.json was synced immediately so AI Media Curator sees the new item
      const activeLib = readActiveLocalLibrary(localLibJson, { checkFileExists: true });
      assert.equal(activeLib.items.length, 1, 'AI Media Curator must immediately see newly classified file');
      assert.equal(activeLib.items[0].category, 'antik_anadolu');
      assert.equal(activeLib.items[0].filename, expectedFilename);
      assert.equal(activeLib.items[0].originGuess, 'ai');
      console.log('[PASS] Scenario 1: Metadata AI image moved, smartly renamed, meta cleaned & catalog synced');
    }

    // =========================================================================
    // SCENARIO 2: Anlamsız İsimli / Düşük Güvenli Dosya -> kütüphaneyi kirletmez,
    //             yeni_kategoriler/_manuel_inceleme/ içine taşınır & sonsuz döngü biter!
    // =========================================================================
    {
      const libRoot = path.join(tempRoot, 's2_media_library');
      const antikDir = path.join(libRoot, 'antik_anadolu');
      const dinlerDir = path.join(libRoot, 'dinler_tarihi');
      const intakeDir = path.join(libRoot, 'yeni_kategoriler');
      await fsp.mkdir(antikDir, { recursive: true });
      await fsp.mkdir(dinlerDir, { recursive: true });
      await fsp.mkdir(intakeDir, { recursive: true });

      const opaqueFile = path.join(intakeDir, 'IMG_9999.jpg');
      const lowConfFile = path.join(intakeDir, 'belirsiz_kare.png');
      await fsp.writeFile(opaqueFile, Buffer.from('OPAQUE_CAMERA_JPG_BYTES'));
      await fsp.writeFile(lowConfFile, Buffer.from('LOW_CONFIDENCE_PNG_BYTES'));

      const result = await classifyAndOrganizeIntake({
        mediaLibraryRoot: libRoot,
        parseJsonArray: parseJsonArrayFromLlmResponse,
        llmInvoker: async () => ({
          modelUsed: 'gemini-4-hydrogen',
          text: JSON.stringify([
            {
              index: 0,
              category: 'antik_anadolu',
              slugName: 'belirsiz_gorsel',
              tags: ['belirsiz'],
              confidence: 0.35,
              needsManualReview: true,
              reason: 'Dosya adı anlamsız ve metadata yok.',
            },
            {
              index: 1,
              category: 'dinler_tarihi',
              slugName: 'belirsiz_kare',
              tags: ['belirsiz'],
              confidence: 0.4,
              needsManualReview: false,
              reason: 'Yeterli bağlam yok.',
            },
          ]),
        }),
      });

      const manualReviewDir = path.join(intakeDir, '_manuel_inceleme');
      assert.equal(result.status, 'partial_manual_review');
      assert.equal(result.moved, 0, 'Low confidence / opaque files must NEVER enter category folders');
      assert.equal(result.manualReviewNeeded, 2);
      assert.equal(result.skippedManualReview, 2);
      assert.equal(result.pendingCount, 0, 'After moving to _manuel_inceleme/, pendingCount must drop to 0');
      assert.equal(fs.existsSync(opaqueFile), false, 'IMG_9999.jpg must be moved out of pending root');
      assert.equal(fs.existsSync(lowConfFile), false, 'belirsiz_kare.png must be moved out of pending root');
      assert.equal(fs.existsSync(path.join(manualReviewDir, 'IMG_9999.jpg')), true);
      assert.equal(fs.existsSync(path.join(manualReviewDir, 'belirsiz_kare.png')), true);
      assert.equal((await fsp.readdir(antikDir)).length, 0);
      assert.equal((await fsp.readdir(dinlerDir)).length, 0);
      assert.ok(
        result.warningMessage && result.warningMessage.includes('_manuel_inceleme/'),
        'Warning message should state files were moved to _manuel_inceleme/'
      );

      // Infinite-loop guard verification: next scanPendingIntake MUST return 0!
      const followUpScan = await scanPendingIntake(libRoot);
      assert.equal(followUpScan.pendingCount, 0, 'Subsequent scanPendingIntake must return 0 (no infinite loop!)');
      console.log('[PASS] Scenario 2: Opaque / low-confidence files moved to _manuel_inceleme/ (zero pollution & zero infinite loop)');
    }

    // =========================================================================
    // SCENARIO 3: SHA-256 Duplikat -> mükerrer kopya açılmaz, 0 LLM çağrısı
    // =========================================================================
    {
      const libRoot = path.join(tempRoot, 's3_media_library');
      const dinlerDir = path.join(libRoot, 'dinler_tarihi');
      const intakeDir = path.join(libRoot, 'yeni_kategoriler');
      await fsp.mkdir(dinlerDir, { recursive: true });
      await fsp.mkdir(intakeDir, { recursive: true });

      const sharedBytes = Buffer.from('EXACT_DUPLICATE_TEMPLE_PHOTO_BYTES_XYZ');
      const existingFile = path.join(dinlerDir, 'mevcut_tapinak_112233.jpg');
      const dupIntakeFile = path.join(intakeDir, 'kopya_tapinak.jpg');
      await fsp.writeFile(existingFile, sharedBytes);
      await fsp.writeFile(dupIntakeFile, sharedBytes);

      let llmCalled = false;
      const result = await classifyAndOrganizeIntake({
        mediaLibraryRoot: libRoot,
        parseJsonArray: parseJsonArrayFromLlmResponse,
        llmInvoker: async () => {
          llmCalled = true;
          return { modelUsed: 'gemini-4-hydrogen', text: '[]' };
        },
      });

      assert.equal(llmCalled, false, 'Deduplicated files must consume ZERO LLM calls');
      assert.equal(result.status, 'completed');
      assert.equal(result.moved, 0);
      assert.equal(result.deduplicated, 1);
      assert.equal(result.pendingCount, 0);
      assert.equal(fs.existsSync(dupIntakeFile), false, 'Redundant intake duplicate must be cleaned up');
      assert.deepEqual(await fsp.readdir(dinlerDir), ['mevcut_tapinak_112233.jpg']);
      console.log('[PASS] Scenario 3: Exact SHA-256 duplicate cleaned up with 0 LLM calls and zero duplicate copies');
    }

    // =========================================================================
    // SCENARIO 4: LLM Kapalı / FLASH_APPROVAL_REQUIRED -> sıfır çökme, izinsiz Flash YASAK
    // =========================================================================
    {
      const libRoot = path.join(tempRoot, 's4_media_library');
      const antikDir = path.join(libRoot, 'antik_anadolu');
      const yzDir = path.join(libRoot, 'yeni_kategoriler', '_yz_arsiv');
      await fsp.mkdir(antikDir, { recursive: true });
      await fsp.mkdir(yzDir, { recursive: true });

      const safeFile = path.join(yzDir, 'gobeklitepe_sunrise.png');
      const originalBytes = Buffer.from('SAFE_UNTOUCHED_AI_IMAGE_BYTES');
      await fsp.writeFile(safeFile, originalBytes);

      // 4A: Verify central router with allowFlashFallback: false NEVER touches any Flash model
      resetGeminiKeyPoolStateForTests();
      const calledModels: string[] = [];
      let colabTried = false;

      const routerInvoker = async ({ prompt, systemInstruction, label }: {
        prompt: string;
        systemInstruction: string;
        label: string;
      }) => {
        const { response, modelUsed } = await generateContentWithKeyAndModelFailover({
          keyPool: ['TEST_KEY_1'],
          requestedModel: 'gemini-4-hydrogen',
          contents: prompt as never,
          label,
          allowFlashFallback: false,
          retryWaitRangeMs: [5, 10],
          llmConfig: {
            provider: 'gemini_with_custom_fallback',
            customBaseUrl: 'http://127.0.0.1:59999',
            customModel: 'qwen4:latest',
            customApiKey: '',
            allowFlashFallback: false,
          },
          config: { systemInstruction, responseMimeType: 'application/json' },
          _testHooks: {
            generateGeminiContent: async ({ model }) => {
              calledModels.push(model);
              const err = new Error('503 UNAVAILABLE high demand') as Error & { status?: number };
              err.status = 503;
              throw err;
            },
            callCustomChat: async () => {
              colabTried = true;
              throw new Error('ECONNREFUSED Colab server offline');
            },
          },
        });
        return { text: response.text ?? '', modelUsed };
      };

      const offlineRes = await classifyAndOrganizeIntake({
        mediaLibraryRoot: libRoot,
        parseJsonArray: parseJsonArrayFromLlmResponse,
        llmInvoker: routerInvoker,
      });

      assert.equal(colabTried, true, 'Router must try Colab fallback after Hydrogen fails');
      assert.equal(
        calledModels.some((m) => /flash/i.test(m)),
        false,
        `Unauthorized Flash model must NEVER be invoked! Called: ${calledModels.join(', ')}`
      );
      assert.equal(offlineRes.status, 'deferred_llm_offline');
      assert.equal(offlineRes.deferredLlmOffline, true);
      assert.equal(offlineRes.moved, 0);
      assert.equal(offlineRes.pendingCount, 1);
      assert.ok(offlineRes.warningMessage && offlineRes.warningMessage.length > 10);
      assert.equal(fs.existsSync(safeFile), true, 'File must remain completely intact when LLM is offline');
      assert.equal(sha256Of(await fsp.readFile(safeFile)), sha256Of(originalBytes));

      // 4B: Direct FlashApprovalRequiredError propagation check
      const directFlashBlock = await classifyAndOrganizeIntake({
        mediaLibraryRoot: libRoot,
        llmInvoker: async () => {
          throw new FlashApprovalRequiredError();
        },
      });
      assert.equal(directFlashBlock.status, 'deferred_llm_offline');
      assert.equal(directFlashBlock.deferredLlmOffline, true);
      assert.equal(directFlashBlock.moved, 0);
      assert.equal(fs.existsSync(safeFile), true);
      console.log('[PASS] Scenario 4: LLM offline / FLASH_APPROVAL_REQUIRED defers cleanly with ZERO Flash calls & ZERO data loss');
    }

    // =========================================================================
    // BONUS SCENARIO 5: Reset backup writes _pending_meta.json + Batch auto-halve
    // =========================================================================
    {
      const libRoot = path.join(tempRoot, 's5_media_library');
      const antikDir = path.join(libRoot, 'antik_anadolu');
      await fsp.mkdir(antikDir, { recursive: true });

      const projectDir = path.join(tempRoot, 's5_project');
      await fsp.mkdir(path.join(projectDir, 'media', 'images'), { recursive: true });

      const img1 = Buffer.from('BONUS_AI_IMAGE_01_SUMER_TABLET');
      const img2 = Buffer.from('BONUS_AI_IMAGE_02_HATTI_BRONZE');
      await fsp.writeFile(path.join(projectDir, 'media', 'images', 'scene_01.png'), img1);
      await fsp.writeFile(path.join(projectDir, 'media', 'images', 'scene_02.png'), img2);

      const longNarration = 'A'.repeat(350);
      await fsp.writeFile(
        path.join(projectDir, 'timeline.json'),
        JSON.stringify(
          {
            studioFlow: { visualStyle: 'Historical Cinematic Oil & Photo' },
            chapterTitles: [{ startSec: 0, durationSec: 4, title: 'Bölüm 1: İlk Yazıtlar' }],
            scenes: [
              {
                orderNumber: 1,
                startSec: 2,
                mediaType: 'ai_image',
                filename: 'media/images/scene_01.png',
                imagePrompt: 'Ancient Sumerian clay cuneiform tablet in museum spotlight',
                matchedExcerpt: longNarration,
              },
              {
                orderNumber: 2,
                startSec: 12,
                mediaType: 'ai_image',
                filename: 'media/images/scene_02.png',
                imagePrompt: 'Hattian bronze sun disc artifact from Alacahoyuk Anatolia',
                matchedExcerpt: 'Alacahöyük kral mezarlarından çıkan bronz güneş kursu.',
              },
            ],
          },
          null,
          2
        ),
        'utf-8'
      );

      const backupRes = await backupProjectAiImagesToLibrary({
        projectDir,
        projectSlug: 'bonus_test_proj',
        libraryRootOverride: libRoot,
      });
      assert.equal(backupRes.backedUpAiImages, 2);
      assert.ok(backupRes.pendingMetaPath && fs.existsSync(backupRes.pendingMetaPath), '_pending_meta.json must be written');

      const metaJson = JSON.parse(await fsp.readFile(backupRes.pendingMetaPath!, 'utf-8')) as {
        items: Array<{ narration: string; chapterTitle: string; visualStyle: string; imagePrompt: string }>;
      };
      assert.equal(metaJson.items.length, 2);
      assert.equal(metaJson.items[0].narration.length, 280, 'Narration must be trimmed to first 280 chars');
      assert.equal(metaJson.items[0].chapterTitle, 'Bölüm 1: İlk Yazıtlar');
      assert.equal(metaJson.items[0].visualStyle, 'Historical Cinematic Oil & Photo');

      // Test auto-halve on CONTEXT_LENGTH_EXCEEDED for batch of 2 -> halves to 1 + 1
      let callCount = 0;
      const autoHalveRes = await classifyAndOrganizeIntake({
        mediaLibraryRoot: libRoot,
        batchSize: 8,
        parseJsonArray: parseJsonArrayFromLlmResponse,
        llmInvoker: async ({ prompt }) => {
          callCount += 1;
          if (callCount === 1) {
            throw new ContextLengthExceededError('prompt exceeds context length');
          }
          const isSumer = prompt.includes('Sumerian');
          return {
            modelUsed: 'custom/qwen4:latest',
            text: JSON.stringify([
              {
                index: 0,
                category: 'antik_anadolu',
                slugName: isSumer ? 'sumer_civi_yazisi_kil_tablet' : 'alacahoyuk_bronz_gunes_kursu',
                tags: ['antik', 'anadolu', 'arkeoloji', 'tarih'],
                confidence: 0.92,
                needsManualReview: false,
              },
            ]),
          };
        },
      });

      assert.equal(callCount, 3, 'Should fail batch of 2, then auto-halve into 2 single-file calls');
      assert.equal(autoHalveRes.moved, 2);
      assert.equal(autoHalveRes.pendingCount, 0);
      console.log('[PASS] Bonus Scenario 5: Reset _pending_meta.json recording + CONTEXT_LENGTH_EXCEEDED auto-halve verified');
    }

    // =========================================================================
    // SCENARIO 6 (v4.0-C): Metadata'sız Görsel için Mock Vision Tasnif +
    //                      Belirsiz Dosya -> _manuel_inceleme/ & pendingCount === 0
    // =========================================================================
    {
      const libRoot = path.join(tempRoot, 's6_media_library');
      const antikDir = path.join(libRoot, 'antik_anadolu');
      const yzDir = path.join(libRoot, 'yeni_kategoriler', '_yz_arsiv');
      await fsp.mkdir(antikDir, { recursive: true });
      await fsp.mkdir(yzDir, { recursive: true });

      const localLibJson = path.join(libRoot, 'local_library.json');
      await fsp.writeFile(
        localLibJson,
        JSON.stringify({ schemaVersion: '1.0', updatedAt: new Date().toISOString(), items: [] }, null, 2),
        'utf-8'
      );

      // 1) Opaque metadata-less image -> classified by mock Vision
      const imgBytes = Buffer.from('\x89PNG\r\n\x1a\nFAKE_VISION_GOBEKLI_VULTURE_STONE');
      const imgSha = sha256Of(imgBytes);
      const opaqueImgPath = path.join(yzDir, 'IMG_4821.png');
      await fsp.writeFile(opaqueImgPath, imgBytes);

      // 2) Opaque metadata-less blurry image -> Vision returns low confidence -> _manuel_inceleme/
      const blurryBytes = Buffer.from('\x89PNG\r\n\x1a\nFAKE_BLURRY_BLACK_FRAME');
      const blurryImgPath = path.join(yzDir, 'a8f2c1.png');
      await fsp.writeFile(blurryImgPath, blurryBytes);

      // 3) Unexplained raw video -> goes to text LLM, low confidence -> _manuel_inceleme/
      const rawVidPath = path.join(yzDir, 'VID_9012.mp4');
      await fsp.writeFile(rawVidPath, Buffer.from('FAKE_RAW_MP4_BYTES'));

      let visionCalledWithCount = 0;
      const visionResult = await classifyAndOrganizeIntake({
        mediaLibraryRoot: libRoot,
        localLibraryJsonPath: localLibJson,
        parseJsonArray: parseJsonArrayFromLlmResponse,
        visionInvoker: async ({ images }) => {
          visionCalledWithCount += images.length;
          assert.equal(images.length, 2, 'Both opaque metadata-less images should be sent to Vision');
          assert.ok(images.every((img) => img.dataBase64.length > 0 && img.mimeType === 'image/png'));
          return {
            modelUsed: 'gemini-4-hydrogen',
            text: JSON.stringify(
              images.map((img) =>
                img.filename === 'IMG_4821.png'
                  ? {
                      index: img.index,
                      category: 'antik_anadolu',
                      slugName: 'neolitik_gobeklitepe_akbaba_tas',
                      titleTr: 'Göbeklitepe Akbaba Taş Kabartması',
                      era: 'Neolitik Çağ',
                      tags: ['göbeklitepe', 'neolitik', 'akbaba', 'kabartma'],
                      confidence: 0.91,
                      needsManualReview: false,
                      reason: 'Vision görselde Göbeklitepe T-sütunu üzerinde akbaba kabartması tespit etti.',
                    }
                  : {
                      index: img.index,
                      category: 'diger',
                      slugName: 'bulanik_kare',
                      tags: ['belirsiz'],
                      confidence: 0.3,
                      needsManualReview: true,
                      reason: 'Görsel çok karanlık ve konusu belirsiz.',
                    }
              )
            ),
          };
        },
        llmInvoker: async () => ({
          modelUsed: 'gemini-4-hydrogen',
          text: JSON.stringify([
            {
              index: 0,
              category: 'diger',
              slugName: 'ham_video',
              tags: ['video'],
              confidence: 0.25,
              needsManualReview: true,
              reason: 'Açıklamasız ham video dosyası.',
            },
          ]),
        }),
      });

      assert.equal(visionCalledWithCount, 2, 'Vision invoker must be called for the 2 opaque images');
      assert.equal(visionResult.moved, 1, '1 image should be auto-classified by Vision');
      assert.equal(visionResult.manualReviewNeeded, 2, '2 low-confidence items should go to _manuel_inceleme/');
      assert.equal(visionResult.pendingCount, 0, 'Pending count must be 0 after Vision + _manuel_inceleme/ move');
      assert.equal(
        visionResult.warningMessage,
        '1 dosya otomatik tasnif edildi · 2 dosya _manuel_inceleme/ klasörüne ayrıldı'
      );

      const expectedVisionTarget = path.join(
        antikDir,
        `neolitik_gobeklitepe_akbaba_tas_${imgSha.slice(0, 6)}.png`
      );
      assert.equal(fs.existsSync(expectedVisionTarget), true, 'Vision-classified image must exist in antik_anadolu/');
      assert.equal(fs.existsSync(opaqueImgPath), false);

      const manualDir = path.join(libRoot, 'yeni_kategoriler', '_manuel_inceleme');
      assert.equal(fs.existsSync(path.join(manualDir, 'a8f2c1.png')), true);
      assert.equal(fs.existsSync(path.join(manualDir, 'VID_9012.mp4')), true);

      // Verify local_library.json includes the Vision-classified image
      const activeLib = readActiveLocalLibrary(localLibJson, { checkFileExists: true });
      assert.equal(activeLib.items.length, 1);
      assert.equal(activeLib.items[0].category, 'antik_anadolu');

      // Verify infinite loop is permanently gone
      const afterScan = await scanPendingIntake(libRoot);
      assert.equal(afterScan.pendingCount, 0, 'scanPendingIntake must return 0 after _manuel_inceleme/ isolation');
      console.log('[PASS] Scenario 6 (v4.0-C): Mock Vision classified opaque image + unclassifiable files isolated to _manuel_inceleme/ (pendingCount === 0)');
    }

    console.log('\n✅ ALL v3.9-A + v4.0-C AUTONOMOUS MEDIA INTAKE CLASSIFIER TESTS PASSED!');
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
