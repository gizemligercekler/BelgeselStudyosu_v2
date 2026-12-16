/**
 * v5.0.5 Isolated 0-LLM Verification Suite:
 *  1. `detectBrokenArchiveName`: flags broken Qwen suffixes, EN-TR mixes, raw camera/temp/hash,
 *     and UTF-8 mojibake while passing clean Turkish names without false positives.
 *  2. Closed-taxonomy deterministic cleaner & slug collision suffix (`_02`).
 *  3. Safe `media-library/` root-jail `renameArchiveItem` inside `os.tmpdir()` fake archive
 *     (verifies atomic disk rename + `local_library.json` sync + `projects/` & traversal rejection).
 *  4. `Step2Timeline.tsx` enlarged 16:9 thumbnail dimensions (`w-36 h-20` / `sm:w-40 sm:h-[90px]`).
 *  5. Guide (`BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`) & Constitution protection checks
 *     (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `allowFlashFallback: false`,
 *      `BRAND_INTRO_CACHE_VERSION = 'v4.8.2'`).
 *
 * Strictly zero live LLM calls; all temp files live in `os.tmpdir()` and are removed in `finally`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  APPROVED_ARCHIVE_CATEGORIES_TR,
  APPROVED_ARCHIVE_ERAS_TR,
  buildCleanTurkishArchiveSlug,
  cleanArchiveItemNamesWithLlm,
  detectBrokenArchiveName,
  suggestCleanTurkishArchiveNameDeterministic,
} from '../server/services/mediaIntakeClassifier.ts';
import {
  listArchiveItems,
  renameArchiveItem,
} from '../server/mediaArchiveManager.ts';
import {
  computeAutoSfxPlanPreview,
} from '../server/sceneSfxLibrary.ts';
import {
  detectSceneSfxVisualMismatch,
  hasExplicitVisualLightning,
} from '../src/utils/sfxMatcher.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

// Minimal valid 16:9 PNG (1920x1080 IHDR header) for 0-dependency image dimension probe
function createMinimal16x9PngBuffer(): Buffer {
  const buf = Buffer.alloc(64);
  // PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR length (13) + 'IHDR'
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(1920, 16);
  buf.writeUInt32BE(1080, 20);
  return buf;
}

async function runTests(): Promise<void> {
  // -------------------------------------------------------------------------
  // 1. 0-LLM Broken Archive Name Detector (`detectBrokenArchiveName`)
  // -------------------------------------------------------------------------
  const brokenCases = [
    { filename: 'IMG_8392.jpg', titleTr: 'IMG_8392.jpg' },
    { filename: 'tmp_a9f31d8c7721.png', titleTr: 'tmp_a9f31d8c7721' },
    {
      filename: 'ancient_temple_firtinasi.jpg',
      titleTr: 'Ancient Temple Firtinasi',
    },
    { filename: 'sunset_dag.png', titleTr: 'sunset_dag' },
    {
      filename: 'tapinagisi_karmelindeki_sunaklari.jpg',
      titleTr: 'Tapinagisi Karmelindeki Sunaklari',
    },
    {
      filename: 'firtinaaa_tapinak.jpg',
      titleTr: 'Firtinaaa Tapinak',
    },
    {
      filename: 'antik_tapÃnak_sunagi.jpg',
      titleTr: 'Antik TapÃnak Sunağı',
    },
    {
      filename:
        'cok_uzun_karisik_anlamsiz_qwen_cikti_dosya_adi_60_karakterden_fazla_oldugu_icin_bozuk.jpg',
      titleTr: 'Çok Uzun Karmaşık Dosya Adı',
    },
  ];

  for (const tc of brokenCases) {
    const res = detectBrokenArchiveName(tc);
    assert.equal(
      res.isBroken,
      true,
      `Expected broken name to be flagged: ${JSON.stringify(tc)} -> ${JSON.stringify(res)}`
    );
    assert.ok(res.reasons.length > 0, `Expected non-empty reasons for ${tc.filename}`);
  }

  const cleanCases = [
    { filename: 'antik_tas_sunak.jpg', titleTr: 'Antik Taş Sunak' },
    { filename: 'civi_yazili_tablet.png', titleTr: 'Çivi Yazılı Tablet' },
    { filename: 'firtinali_deniz_kiyisi.jpg', titleTr: 'Fırtınalı Deniz Kıyısı' },
    { filename: 'gobeklitepe_tas_sutun.webp', titleTr: 'Göbeklitepe Taş Sütun' },
    { filename: 'tunc_cagi_liman_kenti.jpg', titleTr: 'Tunç Çağı Liman Kenti' },
  ];

  for (const tc of cleanCases) {
    const res = detectBrokenArchiveName(tc);
    assert.equal(
      res.isBroken,
      false,
      `Expected clean Turkish name NOT to be flagged: ${JSON.stringify(tc)} -> ${JSON.stringify(res)}`
    );
  }
  console.log('✓ 1. detectBrokenArchiveName: 8/8 broken caught, 5/5 clean Turkish passed');

  // -------------------------------------------------------------------------
  // 2. Closed-Taxonomy Deterministic Cleaner + Slug Collision `_02`
  // -------------------------------------------------------------------------
  const det1 = suggestCleanTurkishArchiveNameDeterministic({
    id: 'test_1',
    filename: 'ancient_temple_firtinasi.jpg',
    titleTr: 'ancient_temple_firtinasi.jpg',
    category: 'genel',
    era: '',
  });
  assert.ok(
    APPROVED_ARCHIVE_CATEGORIES_TR.some((c) => c.id === det1.category),
    `Category must belong to closed taxonomy, got: ${det1.category}`
  );
  assert.ok(
    APPROVED_ARCHIVE_ERAS_TR.some((e) => e.label === det1.era),
    `Era must belong to closed taxonomy, got: ${det1.era}`
  );
  assert.equal(
    detectBrokenArchiveName({ filename: det1.suggestedFilename, titleTr: det1.titleTr }).isBroken,
    false,
    `Deterministic cleaned name must be valid Turkish: ${JSON.stringify(det1)}`
  );

  const slug1 = buildCleanTurkishArchiveSlug('Antik Taş Sunak', '.jpg', []);
  assert.equal(slug1, 'antik_tas_sunak.jpg');
  const slug2 = buildCleanTurkishArchiveSlug('Antik Taş Sunak', '.jpg', ['antik_tas_sunak.jpg']);
  assert.equal(slug2, 'antik_tas_sunak_02.jpg');

  // Post-validation guard: even if a mocked Qwen fallback outputs broken Turkish, cleaner blocks it!
  const guardedLlm = await cleanArchiveItemNamesWithLlm({
    items: [
      {
        id: 'qwen_bad',
        filename: 'tapinagisi_karmelindeki_sunaklari.jpg',
        titleTr: 'tapinagisi_karmelindeki_sunaklari',
      },
    ],
    llmInvoker: async () => ({
      modelUsed: 'qwen4:latest',
      text: JSON.stringify([
        {
          index: 0,
          id: 'qwen_bad',
          titleTr: 'Karmelindeki Tapinagisi Sunaklari',
          category: 'uydurma_kategori_xyz',
          era: 'uydurma_donem',
        },
      ]),
    }),
  });
  assert.equal(guardedLlm.suggestions.length, 1);
  const guardedSug = guardedLlm.suggestions[0];
  assert.equal(
    detectBrokenArchiveName({
      filename: guardedSug.suggestedFilename,
      titleTr: guardedSug.titleTr,
    }).isBroken,
    false,
    `Post-validator must reject Qwen garbled output: ${JSON.stringify(guardedSug)}`
  );
  assert.ok(
    APPROVED_ARCHIVE_CATEGORIES_TR.some((c) => c.id === guardedSug.category),
    `Post-validator must clamp category to closed taxonomy, got: ${guardedSug.category}`
  );
  console.log('✓ 2. Closed-taxonomy cleaner, _02 collision slug, and Qwen post-validation shield passed');

  // -------------------------------------------------------------------------
  // 3. Isolated Fake Archive Root-Jail Rename Test (`os.tmpdir()` ONLY!)
  // -------------------------------------------------------------------------
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgeselci_v505_archive_'));
  try {
    const fakeMediaLib = path.join(tmpRoot, 'media-library');
    const fakeProjects = path.join(tmpRoot, 'projects', 'baal_belgeseli', 'media');
    const fakeCatDir = path.join(fakeMediaLib, 'rituel_sunak');
    fs.mkdirSync(fakeCatDir, { recursive: true });
    fs.mkdirSync(fakeProjects, { recursive: true });

    const pngBuf = createMinimal16x9PngBuffer();
    const brokenFile = path.join(fakeCatDir, 'tapinagisi_karmelindeki_sunaklari.png');
    const collidingCleanFile = path.join(fakeCatDir, 'antik_tas_sunak.png');
    const protectedProjectFile = path.join(fakeProjects, 'scene_01.png');

    fs.writeFileSync(brokenFile, pngBuf);
    fs.writeFileSync(collidingCleanFile, Buffer.concat([pngBuf, Buffer.from('extra1')]));
    fs.writeFileSync(protectedProjectFile, Buffer.concat([pngBuf, Buffer.from('project_safe')]));

    const fakeLocalLibraryJson = path.join(fakeMediaLib, 'local_library.json');
    fs.writeFileSync(
      fakeLocalLibraryJson,
      JSON.stringify(
        {
          version: 1,
          items: [
            {
              id: 'ml_broken_01',
              filePath: brokenFile,
              filename: 'tapinagisi_karmelindeki_sunaklari.png',
              mediaKind: 'image',
              category: 'rituel_sunak',
              era: '',
              titleTr: 'Tapinagisi Karmelindeki Sunaklari',
              tagsTr: ['sunak'],
              tagsEn: [],
              width: 1920,
              height: 1080,
            },
            {
              id: 'ml_outside_attack',
              filePath: protectedProjectFile,
              filename: 'scene_01.png',
              mediaKind: 'image',
              category: 'rituel_sunak',
              titleTr: 'Outside Project File',
            },
          ],
        },
        null,
        2
      )
    );

    // 3a) List with `quality: 'bad_name'` filter
    const listedBad = await listArchiveItems({
      mediaLibraryRoot: fakeMediaLib,
      localLibraryJsonPath: fakeLocalLibraryJson,
      filters: { quality: 'bad_name' },
    });
    assert.equal(listedBad.stats.badNames, 1, 'Exactly 1 broken archive name expected');
    assert.equal(listedBad.items.length, 1);
    assert.equal(listedBad.items[0].id, 'ml_broken_01');
    assert.ok(listedBad.items[0].qualityFlags.includes('bad_name'));
    // Ensure high-res broken-name item is NOT flagged `hasProblem` (safe from bulk delete!)
    assert.equal(listedBad.items[0].hasProblem, false);

    // 3b) Rename inside fake `media-library/` with collision -> `_02`
    const renamed = await renameArchiveItem({
      id: 'ml_broken_01',
      input: {
        titleTr: 'Antik Taş Sunak',
        category: 'rituel_sunak',
        era: 'Tunç Çağı',
        tagsTr: ['antik', 'taş', 'sunak'],
        renameDiskFile: true,
      },
      mediaLibraryRoot: fakeMediaLib,
      localLibraryJsonPath: fakeLocalLibraryJson,
    });
    assert.equal(renamed.ok, true);
    assert.equal(renamed.renamedOnDisk, true);
    assert.equal(renamed.newFilename, 'antik_tas_sunak_02.png');
    assert.equal(renamed.item.titleTr, 'Antik Taş Sunak');
    assert.equal(renamed.item.hasBadName, false);
    assert.equal(fs.existsSync(brokenFile), false);
    assert.equal(fs.existsSync(path.join(fakeCatDir, 'antik_tas_sunak_02.png')), true);

    // Verify local_library.json synced atomically
    const syncedDoc = JSON.parse(fs.readFileSync(fakeLocalLibraryJson, 'utf-8')) as {
      items: Array<{ id: string; filename: string; titleTr: string }>;
    };
    const syncedRec = syncedDoc.items.find((x) => x.id === 'ml_broken_01');
    assert.equal(syncedRec?.filename, 'antik_tas_sunak_02.png');
    assert.equal(syncedRec?.titleTr, 'Antik Taş Sunak');

    // 3c) Root-jail security: renaming a `projects/` record or traversal ID MUST throw!
    await assert.rejects(
      () =>
        renameArchiveItem({
          id: 'ml_outside_attack',
          input: { titleTr: 'Saldiri Denemesi', renameDiskFile: true },
          mediaLibraryRoot: fakeMediaLib,
          localLibraryJsonPath: fakeLocalLibraryJson,
        }),
      /media-library dışında|Güvenlik engeli/i
    );
    await assert.rejects(
      () =>
        renameArchiveItem({
          id: '../projects/baal_belgeseli/media/scene_01.png',
          input: { titleTr: 'Traversal Denemesi', renameDiskFile: true },
          mediaLibraryRoot: fakeMediaLib,
          localLibraryJsonPath: fakeLocalLibraryJson,
        }),
      /Geçersiz arşiv öğesi ID/i
    );
    assert.equal(fs.existsSync(protectedProjectFile), true, 'projects/ file MUST remain untouched!');
    console.log('✓ 3. Isolated fake media-library rename, _02 collision, and projects/ root-jail passed');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 4. TS SFX Guard Verification (Scene #89 no phantom thunder in UI/Server too!)
  // -------------------------------------------------------------------------
  const scene89 = {
    orderNumber: 89,
    startSec: 412,
    durationSec: 9.5,
    cleanTitle: 'Kuşatmalar ve Kıtlık Anlarında Kurban İhtimali',
    matchedExcerpt:
      'Kuşatmalar ve kıtlık anlarında koyu bulutlar ve şehir dumanı altında çaresizlik büyüyordu.',
    imagePrompt:
      'Ancient Canaanite walled city under siege, dark storm clouds and rising city smoke, moody overcast sky',
    mediaType: 'ai_image' as const,
  };
  assert.equal(
    hasExplicitVisualLightning(scene89.imagePrompt.toLowerCase()),
    false,
    'TS hasExplicitVisualLightning must return false for Scene #89 dark storm clouds + city smoke'
  );
  assert.equal(
    hasExplicitVisualLightning('bright lightning bolt over ancient temple'),
    true,
    'TS hasExplicitVisualLightning must return true for explicit lightning bolt'
  );
  assert.equal(
    hasExplicitVisualLightning('ancient stone temple', 'atmo_v495_lightning_subtle'),
    true,
    'TS hasExplicitVisualLightning must return true for active lightning atmosphereFx'
  );
  const mismatch89 = detectSceneSfxVisualMismatch({
    ...scene89,
    customSfx: {
      path: 'thunder_lightning/thunder_crack_rumble.mp3',
      label: 'Thunder Crack Rumble',
    },
  });
  assert.equal(mismatch89.hasMismatch, true);
  assert.equal(
    mismatch89.kind,
    'contradictory_sfx',
    'Thunder assigned to dark clouds without lightning must be flagged as contradictory_sfx'
  );

  const tmpSfxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v505-sfx-'));
  try {
    const thunderDir = path.join(tmpSfxRoot, 'events', 'thunder_lightning');
    fs.mkdirSync(thunderDir, { recursive: true });
    fs.writeFileSync(path.join(thunderDir, 'thunder_crack_rumble.mp3'), Buffer.from('FAKE_MP3'));

    const previewPlan = await computeAutoSfxPlanPreview({
      sfxRootDir: tmpSfxRoot,
      scenes: [
        { ...scene89 },
        {
          orderNumber: 90,
          cleanTitle: 'Şimşekli Ama Kilitli Boş',
          matchedExcerpt: 'Parlak şimşek çaktı.',
          imagePrompt: 'Bright lightning bolt over ancient stone altar',
          sfxLocked: true,
          startSec: 425,
          durationSec: 8,
        },
        {
          orderNumber: 91,
          cleanTitle: 'Gerçek Şimşek Çakması',
          matchedExcerpt: 'Gökyüzünü yaran şimşek ve gök gürültüsü.',
          imagePrompt: 'Dramatic bright lightning bolt tearing through dark sky over mountain peak',
          startSec: 445,
          durationSec: 8,
        },
      ],
    });
    assert.equal(
      previewPlan.some((p) => p.sceneIndex === 0 && p.concept === 'thunder'),
      false,
      'computeAutoSfxPlanPreview must not assign phantom thunder to Scene #89'
    );
    assert.equal(
      previewPlan.some((p) => p.sceneIndex === 1 && p.kind === 'event_sfx'),
      false,
      'computeAutoSfxPlanPreview must respect sfxLocked empty scene'
    );
    assert.equal(
      previewPlan.some((p) => p.sceneIndex === 2 && p.concept === 'thunder'),
      true,
      'computeAutoSfxPlanPreview must still assign thunder for real lightning scene'
    );
  } finally {
    fs.rmSync(tmpSfxRoot, { recursive: true, force: true });
  }
  console.log('✓ 4. TS sfxMatcher & sceneSfxLibrary Scene #89 + sfxLocked + real lightning guards passed');

  // -------------------------------------------------------------------------
  // 5. Enlarged 16:9 Thumbnails (`Step2Timeline.tsx`) + Guide & Constitution Guards
  // -------------------------------------------------------------------------
  const step2Src = fs.readFileSync(
    path.join(REPO_ROOT, 'belgeselci', 'src', 'components', 'Step2Timeline.tsx'),
    'utf-8'
  );
  assert.ok(
    step2Src.includes('h-20 w-36') && step2Src.includes('sm:h-[90px] sm:w-40'),
    'Step2Timeline.tsx must use enlarged 16:9 thumbnail box (h-20 w-36 & sm:h-[90px] sm:w-40)'
  );
  assert.ok(
    step2Src.includes('rounded-lg'),
    'Step2Timeline.tsx enlarged thumbnails must use rounded-lg'
  );

  const guideHtml = fs.readFileSync(
    path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
    'utf-8'
  );
  assert.ok(guideHtml.includes('v5.0.5'), 'Guide must include v5.0.5 release notes');
  assert.ok(guideHtml.includes('v4.8.2'), 'Guide must preserve v4.8.2 history');
  assert.ok(guideHtml.includes('(00:23)'), 'Guide must preserve (00:23) brand intro note');
  const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
  assert.ok(svgCount >= 9, `Guide must preserve >= 9 inline <svg>, found ${svgCount}`);
  assert.equal(
    /https?:\/\/(?:cdn|unpkg|jsdelivr|fonts\.googleapis|cdnjs)/i.test(guideHtml),
    false,
    'Guide must remain 100% offline with 0 CDN links'
  );

  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'belgeselci', 'server.ts'), 'utf-8');
  assert.ok(
    serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
    'server.ts must preserve BRAND_INTRO_CACHE_VERSION = v4.8.2'
  );
  assert.ok(
    serverSrc.includes('allowFlashFallback: false'),
    'server.ts must preserve allowFlashFallback: false'
  );
  console.log(
    `✓ 5. Step2Timeline thumbnails, Guide (v5.0.5, ${svgCount} SVGs, 0 CDN, v4.8.2, (00:23)), and Constitution guards passed`
  );
  console.log('\nALL v5.0.5 ISOLATED 0-LLM TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('❌ v5.0.5 test failed:', err);
  process.exit(1);
});
