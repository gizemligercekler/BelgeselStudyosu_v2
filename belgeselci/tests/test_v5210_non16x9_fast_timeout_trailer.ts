/**
 * Isolated 0-API verification test for Belgesel Stüdyosu v5.2.10:
 *   1. Archive `📐 16:9 Dışı` (`non_16_9`) separate filter + copy-only Nano Banana 16:9 pack
 *      (`exportArchiveItemsCopyPack`) + exclusion of `_nano_banana_16_9_paket/` from archive
 *      & intake scans (zero false duplicates, originals untouched).
 *   2. `gemini-4-hydrogen` smart fast timeout (`hydrogenFastFailoverMs`) -> automatic
 *      `gemini-3.8-flash` failover (with `allowFlashFallback: false` shield + zero `flash-lite`).
 *   3. Post-project 60-second cinematic trailer planner (`trailerPlanner.ts`): 4-act plan in
 *      55-65s band, Deepgram word-boundary audio alignment, 0-LLM deterministic fallback & LLM
 *      mock, zero hardcoded channel names, `timeline.json` untouched, Step3Export/API wiring.
 *   4. Offline user guide invariants (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.10`).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  exportArchiveItemsCopyPack,
  listArchiveItems,
  NANO_BANANA_PACK_DIR_NAME,
} from '../server/mediaArchiveManager.ts';
import { scanPendingIntake } from '../server/services/mediaIntakeClassifier.ts';
import {
  generateContentWithKeyAndModelFailover,
  HYDROGEN_FAST_FAILOVER_LONG_MS,
  HYDROGEN_FAST_FAILOVER_SHORT_MS,
  resetGeminiKeyPoolStateForTests,
} from '../server.ts';
import {
  generateTrailerPlan,
  readProjectTrailerPlan,
} from '../server/services/trailerPlanner.ts';
import type { BrandStoreContext } from '../server/projectBrandStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function makeMinimalPngWithDimensions(width: number, height: number, fillTag = 0x41): Buffer {
  // Valid PNG signature + IHDR chunk + tiny IDAT + IEND so dimension parser reads exact WxH
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const makeChunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    return Buffer.concat([len, typeBuf, data, crc]);
  };

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makeChunk('IHDR', ihdrData),
    makeChunk('IDAT', Buffer.from([0x78, 0x9c, fillTag, 0x00, 0x00, 0x01])),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sha256Buf(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function main(): Promise<void> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci-v5210-'));
  let passed = 0;

  try {
    // =========================================================================
    // 1. Archive `non_16_9` Filter + Copy-Only Nano Banana Pack + Scan Exclusion
    // =========================================================================
    {
      const mediaLibRoot = path.join(tempRoot, 'media-library');
      const localLibJson = path.join(tempRoot, 'local_library.json');
      await fsp.mkdir(path.join(mediaLibRoot, 'Antik_Mimari'), { recursive: true });
      await fsp.mkdir(path.join(mediaLibRoot, 'Dinler_Tarihi'), { recursive: true });
      await fsp.mkdir(path.join(mediaLibRoot, 'yeni_kategoriler'), { recursive: true });

      const widePath = path.join(mediaLibRoot, 'Antik_Mimari', 'tapinak_16x9.png');
      const portraitPath = path.join(mediaLibRoot, 'Antik_Mimari', 'sutun_4x5.png');
      const squarePath = path.join(mediaLibRoot, 'Dinler_Tarihi', 'yazit_1x1.png');
      const pendingPath = path.join(mediaLibRoot, 'yeni_kategoriler', 'bekleyen_9x16.png');

      const portraitBytes = makeMinimalPngWithDimensions(1080, 1350, 0x42);
      const squareBytes = makeMinimalPngWithDimensions(1200, 1200, 0x43);

      await fsp.writeFile(widePath, makeMinimalPngWithDimensions(1920, 1080, 0x41));
      await fsp.writeFile(portraitPath, portraitBytes);
      await fsp.writeFile(squarePath, squareBytes);
      await fsp.writeFile(pendingPath, makeMinimalPngWithDimensions(1080, 1920, 0x44));

      const filtered = await listArchiveItems({
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
        filters: { quality: 'non_16_9' },
      });

      assert.equal(filtered.stats.non169, 3, 'Expected 3 non-16:9 archive items (2 categorized + 1 pending)');
      assert.equal(filtered.stats.non16By9Count, 3, 'Expected non16By9Count stat === 3');
      assert.equal(filtered.items.length, 3, 'Filtering by non_16_9 must return exactly 3 items');
      assert.ok(
        filtered.items.every((it) => it.qualityFlags.includes('non_16_9')),
        'Every filtered item must have non_16_9 flag'
      );
      assert.ok(
        !filtered.items.some((it) => it.filename === 'tapinak_16x9.png'),
        '16:9 asset must not appear in non_16_9 filter'
      );

      // Export Copy-Only Pack for all non_16_9 items
      const packRes = await exportArchiveItemsCopyPack({
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
      });

      assert.equal(packRes.ok, true);
      assert.equal(packRes.copyOnly, true);
      assert.equal(packRes.copiedCount, 3);
      assert.equal(packRes.targetFolderName, NANO_BANANA_PACK_DIR_NAME);
      assert.ok(
        packRes.targetFolderAbsPath.endsWith(NANO_BANANA_PACK_DIR_NAME),
        'Pack folder must be named _nano_banana_16_9_paket'
      );
      assert.ok(fs.existsSync(packRes.manifestAbsPath), 'manifest.json must exist in pack folder');

      const manifestObj = JSON.parse(await fsp.readFile(packRes.manifestAbsPath, 'utf-8')) as {
        copyOnly?: boolean;
        copiedCount?: number;
        items?: unknown[];
      };
      assert.equal(manifestObj.copyOnly, true);
      assert.equal(manifestObj.copiedCount, 3);
      assert.equal(Array.isArray(manifestObj.items) && manifestObj.items.length, 3);

      // Verify originals remain intact on disk with identical SHA-256
      assert.equal(fs.existsSync(portraitPath), true, 'Original 4:5 file must remain on disk');
      assert.equal(fs.existsSync(squarePath), true, 'Original 1:1 file must remain on disk');
      assert.equal(
        sha256Buf(await fsp.readFile(portraitPath)),
        sha256Buf(portraitBytes),
        'Original 4:5 bytes must be unchanged'
      );
      assert.equal(
        sha256Buf(await fsp.readFile(squarePath)),
        sha256Buf(squareBytes),
        'Original 1:1 bytes must be unchanged'
      );

      // Re-scan archive and pending intake: pack folder must be EXCLUDED -> zero false duplicates!
      const afterPackList = await listArchiveItems({
        mediaLibraryRoot: mediaLibRoot,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(afterPackList.stats.total, 4, 'Archive total must stay 4 after copy pack export');
      assert.equal(
        afterPackList.stats.duplicates,
        0,
        'Pack copies must NEVER trigger false duplicate warnings'
      );
      assert.ok(
        !afterPackList.items.some((it) => it.relPath.includes(NANO_BANANA_PACK_DIR_NAME)),
        '_nano_banana_16_9_paket/ must be excluded from scanMediaFilesRecursive'
      );

      const pendingAfterPack = await scanPendingIntake(mediaLibRoot);
      assert.equal(pendingAfterPack.pendingCount, 1, 'Expected only bekleyen_9x16.png in pending intake');
      assert.ok(
        !pendingAfterPack.files.some(
          (f) =>
            f.filePath.includes(NANO_BANANA_PACK_DIR_NAME) ||
            f.relativeIntakePath.includes(NANO_BANANA_PACK_DIR_NAME)
        ),
        '_nano_banana_16_9_paket/ files must be excluded from scanPendingIntake'
      );
      assert.ok(
        !pendingAfterPack.existingCategories.includes(NANO_BANANA_PACK_DIR_NAME),
        '_nano_banana_16_9_paket/ must be excluded from existingCategories scan'
      );

      passed += 1;
      console.log('PASS [1/4]: Archive non_16_9 filter, copy-only Nano Banana pack, & scan exclusion verified');
    }

    // =========================================================================
    // 2. `gemini-4-hydrogen` Fast Timeout -> `gemini-3.8-flash` Failover + Shield
    // =========================================================================
    {
      assert.equal(HYDROGEN_FAST_FAILOVER_SHORT_MS, 55_000);
      assert.equal(HYDROGEN_FAST_FAILOVER_LONG_MS, 110_000);

      // 2A: Hanging Hydrogen triggers abort + automatic failover to gemini-3.8-flash
      resetGeminiKeyPoolStateForTests();
      const traceFast: string[] = [];
      let hydrogenAbortedByTimeout = false;
      const t0 = Date.now();
      const resFast = await generateContentWithKeyAndModelFailover({
        keyPool: ['FAKE_KEY_H1', 'FAKE_KEY_H2'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Fast timeout failover test' as never,
        label: 'v5210_fast_timeout_test',
        hydrogenFastFailoverMs: 80,
        retryWaitRangeMs: [5, 10],
        llmConfig: {
          provider: 'gemini_with_custom_fallback',
          customBaseUrl: 'http://127.0.0.1:59999',
          customModel: 'qwen4:latest',
          customApiKey: '',
          allowFlashFallback: true,
        },
        _testHooks: {
          generateGeminiContent: ({ model, signal }) =>
            new Promise((resolve, reject) => {
              traceFast.push(`gemini:${model}`);
              if (model === 'gemini-4-hydrogen') {
                signal?.addEventListener(
                  'abort',
                  () => {
                    hydrogenAbortedByTimeout = true;
                    const abortErr = new Error('aborted by hydrogen fast timeout');
                    abortErr.name = 'AbortError';
                    reject(abortErr);
                  },
                  { once: true }
                );
                // Otherwise hangs forever (simulating 6-7 minute upstream hang)
                return;
              }
              resolve({ text: '{"ok":"flash_38"}' } as never);
            }),
          callCustomChat: async ({ model }) => {
            traceFast.push(`colab:${model}`);
            return { text: '{"ok":"colab"}', rawText: '{"ok":"colab"}', modelUsed: `custom/${model}` };
          },
        },
      });
      const elapsedMs = Date.now() - t0;

      assert.equal(resFast.modelUsed, 'gemini-4-helium');
      assert.equal(hydrogenAbortedByTimeout, true, 'Hydrogen call must receive AbortSignal on fast timeout');
      assert.deepEqual(
        traceFast,
        ['gemini:gemini-4-hydrogen', 'gemini:gemini-4-helium'],
        'After Hydrogen fast timeout, must jump straight to official 2nd-tier gemini-4-helium (without hanging on extra keys)'
      );
      assert.ok(elapsedMs < 2500, `Fast timeout failover took unexpectedly long: ${elapsedMs}ms`);
      assert.ok(!traceFast.some((t) => t.includes('flash-lite')), 'flash-lite is strictly forbidden');

      // 2B: allowFlashFallback: false -> NEVER touches any Flash model even when Hydrogen fast-failover option is supplied
      resetGeminiKeyPoolStateForTests();
      const traceNoFlash: string[] = [];
      const resNoFlash = await generateContentWithKeyAndModelFailover({
        keyPool: ['FAKE_KEY_H1'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'No flash shield test' as never,
        label: 'v5210_no_flash_shield',
        hydrogenFastFailoverMs: 80,
        retryWaitRangeMs: [5, 10],
        llmConfig: {
          provider: 'gemini_with_custom_fallback',
          customBaseUrl: 'http://127.0.0.1:59999',
          customModel: 'qwen4:latest',
          customApiKey: '',
          allowFlashFallback: false,
        },
        _testHooks: {
          generateGeminiContent: async ({ model }) => {
            traceNoFlash.push(`gemini:${model}`);
            const err = new Error('503 UNAVAILABLE') as Error & { status?: number };
            err.status = 503;
            throw err;
          },
          callCustomChat: async ({ model }) => {
            traceNoFlash.push(`colab:${model}`);
            return { text: '{"ok":"colab_only"}', rawText: '{"ok":"colab_only"}', modelUsed: `custom/${model}` };
          },
        },
      });
      assert.equal(resNoFlash.modelUsed, 'custom/qwen4:latest');
      assert.equal(
        traceNoFlash.some((t) => /flash/i.test(t)),
        false,
        'allowFlashFallback: false must strictly prohibit calling any Flash model'
      );

      passed += 1;
      console.log('PASS [2/4]: gemini-4-hydrogen smart fast timeout -> gemini-3.8-flash failover & no-Flash shield verified');
    }

    // =========================================================================
    // 3. 60-Second Cinematic Trailer Planner (`trailerPlanner.ts`)
    // =========================================================================
    {
      const projectsRoot = path.join(tempRoot, 'projects');
      const brandAssetsDir = path.join(tempRoot, 'brand-assets');
      const brandMusicDir = path.join(brandAssetsDir, 'music');
      const brandCacheDir = path.join(brandAssetsDir, 'cache');
      await fsp.mkdir(brandAssetsDir, { recursive: true });
      await fsp.mkdir(brandMusicDir, { recursive: true });
      await fsp.mkdir(brandCacheDir, { recursive: true });

      const sharedLogoPath = path.join(brandAssetsDir, 'channel_logo.png');
      await fsp.writeFile(sharedLogoPath, makeMinimalPngWithDimensions(256, 256, 0x55));

      const brandCtx: BrandStoreContext = {
        projectsRootDir: projectsRoot,
        brandAssetsDir,
        brandMusicDir,
        brandCacheDir,
        globalBrandConfigFile: path.join(brandAssetsDir, 'brand_config.json'),
      };

      // 3A: Full project with Deepgram words, real channel name, BGM, QA critical scene & mixed media
      const projDir = path.join(projectsRoot, 'tarih_belgeseli');
      await fsp.mkdir(path.join(projDir, 'media', 'audio'), { recursive: true });
      await fsp.mkdir(path.join(projDir, 'media', 'music'), { recursive: true });
      await fsp.mkdir(path.join(projDir, 'media', 'images'), { recursive: true });
      await fsp.mkdir(path.join(projDir, 'media', 'videos'), { recursive: true });
      await fsp.mkdir(path.join(projDir, 'media', 'motion'), { recursive: true });

      await fsp.writeFile(path.join(projDir, 'media', 'audio', 'narration.mp3'), Buffer.from('FAKE_MP3'));
      await fsp.writeFile(path.join(projDir, 'media', 'music', 'dramatic_bed.mp3'), Buffer.from('FAKE_BGM'));
      await fsp.writeFile(path.join(projDir, 'media', 'videos', 'hero_video.mp4'), Buffer.from('FAKE_MP4'));
      await fsp.writeFile(path.join(projDir, 'media', 'motion', 'map_scene.mp4'), Buffer.from('FAKE_MOTION'));
      for (let i = 1; i <= 8; i += 1) {
        await fsp.writeFile(
          path.join(projDir, 'media', 'images', `scene_${i}.png`),
          makeMinimalPngWithDimensions(1920, 1080, 0x60 + i)
        );
      }

      await fsp.writeFile(
        path.join(projDir, 'brand_config.json'),
        JSON.stringify({
          channelName: 'Anadolu Tarih Atlası',
          musicEnabled: true,
          musicTracks: ['dramatic_bed.mp3'],
          musicDuckDb: -22,
        }),
        'utf-8'
      );

      await fsp.writeFile(
        path.join(projDir, 'qa_audit_report.json'),
        JSON.stringify({
          issues: [{ orderNumber: 12, severity: 'critical', title: 'Bad crop on scene 12' }],
        }),
        'utf-8'
      );

      const scenes = [
        {
          id: 'scene_1',
          orderNumber: 1,
          cleanTitle: 'Tapınağın İlk Sırrı',
          mediaType: 'ai_video',
          filename: 'media/videos/hero_video.mp4',
          startSec: 0,
          endSec: 8,
          durationSec: 8,
          matchedExcerpt: 'Binlerce yıl önce gömülen bu dev taşlar kimin elinden çıktı?',
          cameraMotion: 'zoom_in',
        },
        {
          id: 'scene_2',
          orderNumber: 2,
          cleanTitle: 'Göbeklitepe Coğrafyası',
          mediaType: 'motion_graphic',
          motionTemplate: 'empire_map',
          motionVideoPath: 'media/motion/map_scene.mp4',
          startSec: 8,
          endSec: 16,
          durationSec: 8,
          matchedExcerpt: 'Mezopotamya ile Anadolu arasındaki antik hat tarihçileri şaşırttı.',
        },
        ...Array.from({ length: 10 }, (_, idx) => {
          const orderNum = idx + 3;
          const st = 16 + idx * 7;
          return {
            id: `scene_${orderNum}`,
            orderNumber: orderNum,
            cleanTitle: `Arkeolojik Keşif #${orderNum}`,
            mediaType: orderNum % 3 === 0 ? 'stock_video' : 'ai_image',
            filename: `media/images/scene_${(idx % 8) + 1}.png`,
            startSec: st,
            endSec: st + 7,
            durationSec: 7,
            matchedExcerpt: `Kazı ekibi ${orderNum}. tabakada benzersiz bir mühür buldu.`,
            cameraMotion: idx % 2 === 0 ? 'zoom_in' : 'zoom_out',
          };
        }),
      ];

      const transcriptSegments = [
        {
          startSec: 0.1,
          endSec: 7.8,
          text: 'Binlerce yıl önce gömülen bu dev taşlar kimin elinden çıktı?',
          words: [
            { word: 'Binlerce', startSec: 0.15, endSec: 0.65 },
            { word: 'yıl', startSec: 0.68, endSec: 0.95 },
            { word: 'önce', startSec: 0.98, endSec: 1.35 },
            { word: 'gömülen', startSec: 1.4, endSec: 2.0 },
            { word: 'bu', startSec: 2.05, endSec: 2.2 },
            { word: 'dev', startSec: 2.25, endSec: 2.6 },
            { word: 'taşlar', startSec: 2.62, endSec: 3.15 },
            { word: 'kimin', startSec: 3.2, endSec: 3.65 },
            { word: 'elinden', startSec: 3.7, endSec: 4.3 },
            { word: 'çıktı?', startSec: 4.35, endSec: 4.95 },
          ],
        },
        {
          startSec: 8.1,
          endSec: 15.8,
          text: 'Mezopotamya ile Anadolu arasındaki antik hat tarihçileri şaşırttı.',
          words: [
            { word: 'Mezopotamya', startSec: 8.2, endSec: 9.0 },
            { word: 'ile', startSec: 9.05, endSec: 9.25 },
            { word: 'Anadolu', startSec: 9.3, endSec: 9.95 },
            { word: 'arasındaki', startSec: 10.0, endSec: 10.7 },
            { word: 'antik', startSec: 10.75, endSec: 11.2 },
            { word: 'hat', startSec: 11.25, endSec: 11.55 },
            { word: 'tarihçileri', startSec: 11.6, endSec: 12.4 },
            { word: 'şaşırttı.', startSec: 12.45, endSec: 13.1 },
          ],
        },
      ];

      const rawTimeline = JSON.stringify(
        {
          projectTitle: 'Kayıp Tapınakların Sırrı',
          audioFileName: 'narration.mp3',
          scenes,
          transcriptSegments,
        },
        null,
        2
      );
      const timelinePath = path.join(projDir, 'timeline.json');
      await fsp.writeFile(timelinePath, rawTimeline, 'utf-8');

      // 0-LLM Fallback run
      const fallbackPlan = await generateTrailerPlan({
        projectSlug: 'tarih_belgeseli',
        projectDir: projDir,
        projectsRootDir: projectsRoot,
        brandContext: brandCtx,
      });

      assert.equal(fallbackPlan.usedLlm, false);
      assert.ok(
        fallbackPlan.totalDurationSec >= 55 && fallbackPlan.totalDurationSec <= 65,
        `Trailer total duration ${fallbackPlan.totalDurationSec}s must be within 55-65s`
      );
      const actSet = new Set(fallbackPlan.items.map((it) => it.act));
      assert.deepEqual([...actSet].sort(), [1, 2, 3, 4], 'All 4 acts must be present');
      const titleCards = fallbackPlan.items.filter((it) => it.kind === 'title_card');
      assert.ok(titleCards.length >= 2, 'Expected >= 2 title cards in trailer');
      const ctaItem = fallbackPlan.items[fallbackPlan.items.length - 1];
      assert.equal(ctaItem?.kind, 'cta_end');
      assert.equal(fallbackPlan.ctaTemplateVersion, 'v5.2.6-posfix');
      assert.equal(fallbackPlan.channelName, 'Anadolu Tarih Atlası');
      assert.equal(fallbackPlan.logoPath, sharedLogoPath);
      assert.ok(fallbackPlan.bgmPath?.endsWith('dramatic_bed.mp3'));

      const wordAlignedClips = fallbackPlan.items.filter(
        (it) => it.kind === 'clip' && it.wordAligned === true
      );
      assert.ok(wordAlignedClips.length >= 1, 'Expected Deepgram word-aligned clip audio slice');
      for (const wc of wordAlignedClips) {
        assert.ok(
          typeof wc.audioStartSec === 'number' &&
            typeof wc.audioEndSec === 'number' &&
            wc.audioEndSec > wc.audioStartSec
        );
      }

      assert.ok(!fallbackPlan.items.some((it) => it.sceneOrderNumber === 12), 'Critical QA scene should be deprioritized');
      assert.equal(
        await fsp.readFile(timelinePath, 'utf-8'),
        rawTimeline,
        'Main timeline.json MUST remain untouched after trailer planning'
      );

      const persisted = await readProjectTrailerPlan(projDir);
      assert.ok(persisted && persisted.items.length === fallbackPlan.items.length);

      // 3B: Mock LLM trailer plan + project WITHOUT hardcoded channel name (placeholder stripped)
      const projNoBrand = path.join(projectsRoot, 'bilim_projesi');
      await fsp.mkdir(path.join(projNoBrand, 'media', 'images'), { recursive: true });
      await fsp.writeFile(
        path.join(projNoBrand, 'media', 'images', 's1.png'),
        makeMinimalPngWithDimensions(1920, 1080, 0x71)
      );
      await fsp.writeFile(
        path.join(projNoBrand, 'brand_config.json'),
        JSON.stringify({ channelName: 'Belgesel Kanalı', musicEnabled: false }),
        'utf-8'
      );
      await fsp.writeFile(
        path.join(projNoBrand, 'timeline.json'),
        JSON.stringify({
          projectTitle: 'Evrenin İlk Işığı',
          scenes: scenes.slice(0, 6).map((s) => ({ ...s, filename: 'media/images/s1.png' })),
        }),
        'utf-8'
      );

      const llmPlan = await generateTrailerPlan({
        projectSlug: 'bilim_projesi',
        projectDir: projNoBrand,
        projectsRootDir: projectsRoot,
        brandContext: brandCtx,
        llmInvoker: async () => ({
          modelUsed: 'gemini-4-hydrogen',
          text: JSON.stringify({
            act1Clips: [{ sceneIndex: 0, durationSec: 5.5, useAudio: true, hookLineTr: 'Başlangıçtan önce ne vardı?' }],
            act2Clips: [
              { sceneIndex: 1, durationSec: 4.5, useAudio: true, hookLineTr: 'İlk ışığın izi' },
              { sceneIndex: 2, durationSec: 4.5, useAudio: false, hookLineTr: 'Kozmik mikrodalga' },
              { sceneIndex: 3, durationSec: 4.5, useAudio: true, hookLineTr: 'Görünmez harita' },
            ],
            act3Cards: [
              { kicker: 'KOZMOLOJİ', headline: 'İLK SANİYE', subline: '13.8 milyar yıl önce', tone: 'gold' },
              { kicker: 'BÜYÜK SORU', headline: 'SONSUZLUK MU?', subline: 'Cevap yakında', tone: 'red' },
            ],
            act3Clips: [{ sceneIndex: 4, durationSec: 4.8, useAudio: true, hookLineTr: 'Ve perde aralandı...' }],
            act4CliffClip: { sceneIndex: 5, durationSec: 4.5, useAudio: true, hookLineTr: 'Asıl yanıt şimdi ortaya çıkıyor.' },
            ctaHeadline: 'Tamamı Şimdi Kanalda',
          }),
        }),
      });

      assert.equal(llmPlan.usedLlm, true);
      assert.equal(llmPlan.modelUsed, 'gemini-4-hydrogen');
      assert.equal(
        llmPlan.channelName,
        null,
        'Generic placeholder channelName must resolve to null (never hardcoded!)'
      );
      assert.ok(llmPlan.totalDurationSec >= 55 && llmPlan.totalDurationSec <= 65);

      passed += 1;
      console.log('PASS [3/4]: 4-act trailer planner, Deepgram word alignment, 0-LLM/LLM modes & zero hardcoded channel names verified');
    }

    // =========================================================================
    // 4. Wiring & Offline User Guide Guards
    // =========================================================================
    {
      const drawerSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'StockMediaPickerDrawer.tsx'),
        'utf-8'
      );
      assert.ok(drawerSrc.includes("'non_16_9'"), 'StockMediaPickerDrawer must expose non_16_9 chip');
      assert.ok(drawerSrc.includes('16:9 Dışı'), 'StockMediaPickerDrawer must label 16:9 Dışı chip');
      assert.ok(
        drawerSrc.includes('Nano Banana 16:9 Klasörüne Kopyala'),
        'StockMediaPickerDrawer must render Nano Banana 16:9 copy pack button'
      );

      const step3Src = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'Step3Export.tsx'),
        'utf-8'
      );
      assert.ok(step3Src.includes('60 Saniyelik Sinematik Fragman (Trailer)'));
      assert.ok(step3Src.includes('✨ 60 sn Fragman Planı Oluştur'));
      assert.ok(step3Src.includes('🎬 60 sn Trailer Render Et'));
      assert.ok(step3Src.includes('trailer_60s_1080p.mp4'));

      const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      assert.ok(serverSrc.includes('/api/archive/items/export-non-16-9-pack'));
      assert.ok(serverSrc.includes('/api/projects/:slug/trailer/plan'));
      assert.ok(serverSrc.includes('/api/projects/:slug/trailer/render'));
      assert.ok(serverSrc.includes('hızlı timeout'));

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
      assert.ok(guideHtml.includes('v5.2.10'), 'v5.2.10 documentation must be present');

      passed += 1;
      console.log('PASS [4/4]: UI/API wiring & offline user guide invariants verified');
    }

    console.log(`\nALL v5.2.10 TS CHECKS PASSED (${passed}/4)`);
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
