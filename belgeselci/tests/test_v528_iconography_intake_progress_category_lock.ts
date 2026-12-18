/**
 * Belgesel Stüdyosu v5.2.8 — Isolated 0-LLM Test Suite:
 *   1. Batched `classifyAndOrganizeIntake({ maxItems })` + `processed` / `remainingPendingCount` + UI `% + N/M + Durdur` wiring & allowFlashFallback: false
 *   2. 20+ Universal Iconography & Historical Narrative Catalog (`ICONOGRAPHY_RULES`) + Semantic Hallucination Shield (`"Hacer Yıldızında Kurban Anı"` / `"Meryem oğlu"` -> `bad_name` -> canonical `"Hazreti İbrahim ve Kurban İmtihanı"`)
 *   3. Closed Official 10-Category Lock (`canonicalizeArchiveCategory`: `insan_topluluk` -> `Insan_ve_Portre`, zero unauthorized folder creation, non-official category flagged in `listArchiveItems`)
 *   4. `media-library/yeni_kategoriler/` (indexed OR unindexed, including `_manuel_inceleme/`) pending detection + self-deduplication guard + `renameArchiveItem` moving files out of `yeni_kategoriler/` / non-official dirs into `media-library/<ResmiKategori>/`
 *   5. Offline User Guide v5.2.8 invariants (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.8`) & Constitution Red-Lines
 *
 * Strictly uses os.tmpdir(), 0 live LLM calls, cleans up in finally.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  canonicalizeArchiveCategory,
  isOfficialArchiveCategory,
  listArchiveItems,
  OFFICIAL_ARCHIVE_CATEGORIES,
  renameArchiveItem,
  updateArchiveItemMeta,
} from '../server/mediaArchiveManager.ts';

import {
  buildArchiveCleanNamesSystemInstruction,
  buildIntakeClassifierSystemInstruction,
  buildIntakeVisionSystemInstruction,
  classifyAndOrganizeIntake,
  cleanArchiveItemNamesWithLlm,
  detectBrokenArchiveName,
  detectSemanticArchiveHallucination,
  ICONOGRAPHY_RULES,
  matchIconographyRuleFromText,
  scanPendingIntake,
  suggestCleanTurkishArchiveNameDeterministic,
} from '../server/services/mediaIntakeClassifier.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const BELGESELCI_ROOT = path.resolve(import.meta.dirname, '..');

const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function makeHdPng(tag: string): Buffer {
  const buf = Buffer.concat([VALID_1X1_PNG, Buffer.from(`--${tag}--`, 'utf-8')]);
  buf.writeUInt32BE(1920, 16);
  buf.writeUInt32BE(1080, 20);
  return buf;
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function runTests(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v528-test-'));
  let passed = 0;

  try {
    console.log(`[v5.2.8 Test] Temp workspace: ${tmpRoot}`);

    // =========================================================================
    // 1. Batched classifyAndOrganizeIntake({ maxItems }) + UI % + N/M + Durdur Wiring
    // =========================================================================
    {
      const mediaLib = path.join(tmpRoot, 'suite1', 'media-library');
      const localLibJson = path.join(mediaLib, 'local_library.json');
      const intakeDir = path.join(mediaLib, 'yeni_kategoriler');
      fs.mkdirSync(intakeDir, { recursive: true });

      for (let i = 1; i <= 7; i++) {
        fs.writeFileSync(
          path.join(intakeDir, `antik_tapinak_sutun_${i}.png`),
          makeHdPng(`batch-item-${i}`)
        );
      }

      const preScan = await scanPendingIntake(mediaLib);
      assert.equal(preScan.pendingCount, 7);
      assert.equal(preScan.totalPendingCount, 7);

      const mockBatchLlm = async ({ prompt }: { prompt: string }) => {
        const marker = 'Aşağıdaki medya dosyalarını sınıflandır';
        const idx = prompt.indexOf(marker);
        const start = prompt.indexOf('[', idx >= 0 ? idx : 0);
        const items = JSON.parse(prompt.slice(start, prompt.lastIndexOf(']') + 1)) as Array<{
          index: number;
          filename: string;
        }>;
        return {
          modelUsed: 'gemini-4-hydrogen',
          text: JSON.stringify(
            items.map((it) => ({
              index: it.index,
              filename: it.filename,
              category: 'Antik_Mimari',
              titleTr: 'Antik Taş Sütun',
              slugName: `antik_tas_sutun_${it.index + 1}`,
              era: 'Antik Çağ',
              descriptionTr: 'Antik taş tapınak sütunları.',
              tags: ['antik', 'tapınak', 'sütun'],
              tagsEn: ['ancient', 'temple', 'column'],
              confidence: 0.93,
              needsManualReview: false,
              reason: 'Antik mimari görünüm.',
            }))
          ),
        };
      };

      // Batch 1: maxItems = 3 -> processes 3, leaves 4
      const batch1 = await classifyAndOrganizeIntake({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
        maxItems: 3,
        llmInvoker: mockBatchLlm,
      });
      assert.equal(batch1.ok, true);
      assert.equal(batch1.processed, 3);
      assert.equal(batch1.moved, 3);
      assert.equal(batch1.remainingPendingCount, 4);
      assert.equal(batch1.pendingCount, 4);

      // Batch 2: maxItems = 3 -> processes 3, leaves 1
      const batch2 = await classifyAndOrganizeIntake({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
        maxItems: 3,
        llmInvoker: mockBatchLlm,
      });
      assert.equal(batch2.processed, 3);
      assert.equal(batch2.moved, 3);
      assert.equal(batch2.remainingPendingCount, 1);

      // Batch 3: maxItems = 3 -> processes final 1, leaves 0
      const batch3 = await classifyAndOrganizeIntake({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
        maxItems: 3,
        llmInvoker: mockBatchLlm,
      });
      assert.equal(batch3.processed, 1);
      assert.equal(batch3.moved, 1);
      assert.equal(batch3.remainingPendingCount, 0);
      assert.equal(batch3.pendingCount, 0);

      // Static wiring check: server.ts, editorApi.ts, StockMediaPickerDrawer.tsx
      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      const editorApiSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'src', 'services', 'editorApi.ts'), 'utf-8');
      const drawerSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'StockMediaPickerDrawer.tsx'),
        'utf-8'
      );

      assert.ok(serverSrc.includes('maxItems'), 'server.ts must pass maxItems to classifyAndOrganizeIntake');
      assert.ok(serverSrc.includes('manualReviewCount'), 'server.ts pending-intake must expose manualReviewCount');
      assert.ok(editorApiSrc.includes('maxItems?: number'), 'editorApi.ts must accept maxItems');
      assert.ok(editorApiSrc.includes('remainingPendingCount?: number'), 'editorApi.ts must type remainingPendingCount');
      assert.ok(drawerSrc.includes('intakeProgress'), 'StockMediaPickerDrawer must track live intakeProgress');
      assert.ok(drawerSrc.includes('handleStopClassifyIntake'), 'StockMediaPickerDrawer must support stopping intake');
      assert.ok(drawerSrc.includes('%{intakeProgress.percent}'), 'StockMediaPickerDrawer must display live % progress');
      assert.ok(drawerSrc.includes('(kalan'), 'StockMediaPickerDrawer must show remaining count');
      assert.ok(drawerSrc.includes('batchProcessed === 0'), 'StockMediaPickerDrawer must guard against infinite loop');

      // Flash fallback red-line check
      const autoClassifySlice = editorApiSrc.slice(
        editorApiSrc.indexOf('export async function autoClassifyMediaIntake('),
        editorApiSrc.indexOf('export interface ResetProjectPlanMediaResponse')
      );
      assert.ok(autoClassifySlice.includes('allowFlashFallback: false'));
      assert.ok(!autoClassifySlice.includes('gemini-3.1-flash-lite') && !autoClassifySlice.includes('gemini-3.8-flash'));

      passed += 1;
      console.log('PASS [1/5]: Batched classifyAndOrganizeIntake({ maxItems }) + live %/N/M/Durdur wiring verified');
    }

    // =========================================================================
    // 2. 20+ Universal Iconography Catalog + Semantic Hallucination Shield
    // =========================================================================
    {
      assert.ok(
        ICONOGRAPHY_RULES.length >= 20,
        `ICONOGRAPHY_RULES must contain at least 20 universal entries, got ${ICONOGRAPHY_RULES.length}`
      );

      // Every single rule's category must be in the closed official 10-category set
      for (const rule of ICONOGRAPHY_RULES) {
        assert.equal(
          isOfficialArchiveCategory(rule.category),
          true,
          `Iconography rule ${rule.id} has non-official category: ${rule.category}`
        );
      }

      // Spot-check key entries across all 3 clusters
      assert.equal(
        matchIconographyRuleFromText('Arkadan resmedilen yüzü nur halesiyle kaplı peygamber')?.id,
        'islamic_prophet_halo_back'
      );
      assert.equal(
        matchIconographyRuleFromText('Hazreti İbrahim dağda taş sunak ve koç kurban imtihanı')?.id,
        'prophet_ibrahim_sacrifice'
      );
      assert.equal(
        matchIconographyRuleFromText("Hazreti İbrahim Nemrud'un ateşi Urfa mancınık")?.id,
        'prophet_ibrahim_nimrod_fire'
      );
      assert.equal(
        matchIconographyRuleFromText("Hazreti Nuh'un Gemisi ve Büyük Tufan")?.id,
        'prophet_nuh_great_flood'
      );
      assert.equal(
        matchIconographyRuleFromText('Hazreti Musa Kızıldeniz yarılması Sina Dağı On Emir')?.id,
        'prophet_musa_exodus'
      );
      const shebaRule = matchIconographyRuleFromText('Sebe Melikesi Belkıs cam taban Billur Köşk');
      assert.equal(shebaRule?.id, 'queen_of_sheba_crystal_palace');
      assert.equal(shebaRule?.qaAnachronismExemption, true);
      assert.equal(
        matchIconographyRuleFromText('Hazreti Yusuf Mısır zindanı ve buğday başakları')?.id,
        'prophet_yusuf_egypt'
      );
      assert.equal(
        matchIconographyRuleFromText('Hazreti Adem ve Havva Cennet bahçesi')?.id,
        'prophet_adem_havva_eden'
      );
      assert.equal(
        matchIconographyRuleFromText('Hazreti Yunus ve büyük balık Ninova')?.id,
        'prophet_yunus_whale'
      );
      assert.equal(
        matchIconographyRuleFromText('Hazreti İsa ve ilk Hristiyanlık havariler')?.id,
        'prophet_isa_early_christianity'
      );
      assert.equal(
        matchIconographyRuleFromText('Göbeklitepe Neolitik T biçimli dikilitaşlar')?.id,
        'gobeklitepe_neolithic_tas_tepeler'
      );
      assert.equal(
        matchIconographyRuleFromText('Sümer zigguratı ve Asur kanatlı boğa lamassu İştar Kapısı')?.id,
        'sumer_babylon_assyria'
      );
      assert.equal(
        matchIconographyRuleFromText('Kenan Ugarit fırtına tanrısı Baal ve Molok sunağı')?.id,
        'canaan_ugarit_baal_moloch'
      );
      assert.equal(
        matchIconographyRuleFromText('Antik Mısır piramitleri ve hiyeroglif firavun')?.id,
        'ancient_egypt_civilization'
      );
      assert.equal(
        matchIconographyRuleFromText('Antik Roma lejyonları ve Persepolis mermer sütun')?.id,
        'ancient_greece_rome_persia'
      );
      assert.equal(
        matchIconographyRuleFromText('Selçuklu kervansaray ve Osmanlı cami medrese mimarisi')?.id,
        'turkic_seljuk_ottoman_islamic_arch'
      );
      assert.equal(
        matchIconographyRuleFromText('Kumran Ölü Deniz Parşömenleri ve çivi yazılı kil tablet')?.id,
        'ancient_manuscripts_sacred_texts'
      );
      assert.equal(
        matchIconographyRuleFromText('Arkeopteriks fosil ve jeolojik katman doğa tarihi')?.id,
        'evolution_fossils_natural_history'
      );
      assert.equal(
        matchIconographyRuleFromText('Antik astronomi yıldız haritası güneş tutulması kozmoloji')?.id,
        'astronomy_cosmology'
      );
      assert.equal(
        matchIconographyRuleFromText('Tarihsel harita ve antik imparatorluk sınırları')?.id,
        'historical_maps_archives'
      );
      const bohemianRule = matchIconographyRuleFromText('Bohemian Grove Kulübü modern toplantı');
      assert.equal(bohemianRule?.id, 'modern_societies_bohemian_grove');
      assert.equal(bohemianRule?.era, 'Modern Çağ');
      assert.equal(bohemianRule?.category, 'Insan_ve_Portre');

      // Semantic hallucination detector catches "Hacer Yıldızında Kurban Anı" + "Meryem oğlu"
      const hallHits = detectSemanticArchiveHallucination({
        filename: 'hacer_yildizda_kurban_sahnesi.jpg',
        titleTr: 'Hacer Yıldızında Kurban Anı',
        tagsTr: ['Hacer kurban sahnesi', 'İbrahim kurbanı', 'Meryem oğlu İsa değil Hz. İbrahim'],
      });
      assert.ok(hallHits.length >= 2, `Expected >=2 semantic hallucination hits, got ${hallHits.length}`);

      const brokenCheck = detectBrokenArchiveName({
        filename: 'hacer_yildizda_kurban_sahnesi.jpg',
        titleTr: 'Hacer Yıldızında Kurban Anı',
        tagsTr: ['Hacer kurban sahnesi', 'İbrahim kurbanı', 'Meryem oğlu İsa değil Hz. İbrahim'],
      });
      assert.equal(brokenCheck.isBroken, true, '"Hacer Yıldızında Kurban Anı" MUST be flagged as bad_name');

      // Deterministic cleaner fixes it to canonical "Hazreti İbrahim ve Kurban İmtihanı" in Dinler_Tarihi
      const fixedIbrahim = suggestCleanTurkishArchiveNameDeterministic({
        id: 'hall-1',
        filename: 'hacer_yildizda_kurban_sahnesi.jpg',
        titleTr: 'Hacer Yıldızında Kurban Anı',
        category: 'Dinler_Tarihi',
        tagsTr: ['Hacer kurban sahnesi', 'İbrahim kurbanı', 'Meryem oğlu İsa değil Hz. İbrahim'],
      });
      assert.equal(fixedIbrahim.titleTr, 'Hazreti İbrahim ve Kurban İmtihanı');
      assert.equal(fixedIbrahim.category, 'Dinler_Tarihi');
      assert.equal(fixedIbrahim.suggestedFilename, 'hazreti_ibrahim_kurban_imtihani.jpg');
      assert.ok(!fixedIbrahim.tagsTr.some((t) => /meryem|hacer\s+y[ıi]ld[ıi]z/i.test(t)));

      // Verify prompts & harnesses include the expanded 20-topic catalog
      for (const inst of [
        buildIntakeClassifierSystemInstruction([]),
        buildIntakeVisionSystemInstruction([]),
        buildArchiveCleanNamesSystemInstruction(),
      ]) {
        assert.ok(inst.includes('prophet_ibrahim_sacrifice'));
        assert.ok(inst.includes('islamic_prophet_halo_back'));
        assert.ok(inst.includes('queen_of_sheba_crystal_palace'));
        assert.ok(inst.includes('modern_societies_bohemian_grove'));
      }
      const curatorMd = fs.readFileSync(path.join(REPO_ROOT, 'harnesses', '03_curator.md'), 'utf-8');
      const qaMd = fs.readFileSync(path.join(REPO_ROOT, 'harnesses', '04_qa_auditor.md'), 'utf-8');
      assert.ok(curatorMd.includes('Hacer Yıldızı') && curatorMd.includes('Bohemian Grove'));
      assert.ok(qaMd.includes('Hacer Yıldızı') && qaMd.includes('Billur Köşk'));

      passed += 1;
      console.log(`PASS [2/5]: ${ICONOGRAPHY_RULES.length}-item universal iconography catalog & semantic hallucination shield verified`);
    }

    // =========================================================================
    // 3. Closed Official 10-Category Lock (`insan_topluluk` -> `Insan_ve_Portre`)
    // =========================================================================
    {
      assert.equal(OFFICIAL_ARCHIVE_CATEGORIES.length, 10, 'Must lock exactly 10 official archive categories');

      assert.equal(canonicalizeArchiveCategory('insan_topluluk'), 'Insan_ve_Portre');
      assert.equal(canonicalizeArchiveCategory('insan_portre'), 'Insan_ve_Portre');
      assert.equal(canonicalizeArchiveCategory('topluluk'), 'Insan_ve_Portre');
      assert.equal(canonicalizeArchiveCategory('din'), 'Dinler_Tarihi');
      assert.equal(canonicalizeArchiveCategory('mitoloji'), 'Dinler_Tarihi');
      assert.equal(canonicalizeArchiveCategory('mimari'), 'Antik_Mimari');
      assert.equal(canonicalizeArchiveCategory('mimari_tapinak'), 'Antik_Mimari');
      assert.equal(canonicalizeArchiveCategory('savas'), 'Savas_ve_Tarih');
      assert.equal(canonicalizeArchiveCategory('tarih'), 'Savas_ve_Tarih');
      assert.equal(canonicalizeArchiveCategory('bilim'), 'Bilim_ve_Astronomi');
      assert.equal(canonicalizeArchiveCategory('doga'), 'Col_ve_Doga');
      assert.equal(canonicalizeArchiveCategory('harita'), 'Harita_ve_Arsiv');
      assert.equal(canonicalizeArchiveCategory('el_yazmasi'), 'El_Yazmalari_ve_Metinler');
      assert.equal(canonicalizeArchiveCategory('soyut'), 'Soyut_ve_Atmosfer');

      // Unknown / invented category NEVER leaks out of the 10 official folders
      const unknownMapped = canonicalizeArchiveCategory('uydurma_garip_klasor_xyz', 'Bohemian Grove Kulübü');
      assert.equal(unknownMapped, 'Insan_ve_Portre');
      assert.equal(isOfficialArchiveCategory(unknownMapped), true);

      // End-to-end: Intake LLM returning `insan_topluluk` MUST place Bohemian Grove into `Insan_ve_Portre`
      const mediaLib = path.join(tmpRoot, 'suite3', 'media-library');
      const localLibJson = path.join(mediaLib, 'local_library.json');
      const intakeDir = path.join(mediaLib, 'yeni_kategoriler');
      fs.mkdirSync(intakeDir, { recursive: true });
      fs.writeFileSync(path.join(intakeDir, 'bohemian_grove_meeting.jpg'), makeHdPng('bohemian-grove'));

      const intakeRes = await classifyAndOrganizeIntake({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
        llmInvoker: async () => ({
          modelUsed: 'gemini-4-hydrogen',
          text: JSON.stringify([
            {
              index: 0,
              filename: 'bohemian_grove_meeting.jpg',
              category: 'insan_topluluk', // deliberately out-of-list!
              titleTr: 'Bohemian Grove Kulübü',
              slugName: 'bohemian_grove_kulubu',
              era: 'Modern Çağ',
              descriptionTr: 'Modern takım elbiseli kapalı topluluk toplantısı.',
              tags: ['bohemian grove', 'modern topluluk'],
              tagsEn: ['bohemian grove', 'modern society'],
              confidence: 0.94,
              needsManualReview: false,
              reason: 'Modern topluluk toplantısı.',
            },
          ]),
        }),
      });
      assert.equal(intakeRes.moved, 1);
      assert.equal(fs.existsSync(path.join(mediaLib, 'insan_topluluk')), false, 'insan_topluluk folder MUST NEVER be created');
      assert.equal(fs.existsSync(path.join(mediaLib, 'Insan_ve_Portre')), true, 'File MUST land inside Insan_ve_Portre');
      assert.equal(intakeRes.details[0]?.category, 'Insan_ve_Portre');

      // Existing leaked `insan_topluluk` item on disk gets flagged in listArchiveItems with suggestedCategory='Insan_ve_Portre'
      // and updateArchiveItemMeta / cleanArchiveNames locks it to Insan_ve_Portre
      const leakedDir = path.join(mediaLib, 'insan_topluluk');
      fs.mkdirSync(leakedDir, { recursive: true });
      const leakedPath = path.join(leakedDir, 'eski_bohemian_kulubu.jpg');
      fs.writeFileSync(leakedPath, makeHdPng('leaked-bohemian'));

      const listedLeaked = await listArchiveItems({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
      });
      const leakedItem = listedLeaked.items.find((it) => it.filename === 'eski_bohemian_kulubu.jpg');
      assert.ok(leakedItem, 'Leaked insan_topluluk item must be visible');
      assert.equal(leakedItem.hasNonOfficialCategory, true);
      assert.equal(leakedItem.suggestedCategory, 'Insan_ve_Portre');
      assert.equal(leakedItem.hasBadName, true, 'Non-official category item must be cleanable via bad_name');

      const patched = await updateArchiveItemMeta({
        id: leakedItem.id,
        patch: { category: 'insan_topluluk' }, // even if someone patches legacy name, canonicalizer locks it!
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(patched.category, 'Insan_ve_Portre');

      // cleanArchiveItemNamesWithLlm also locks out-of-list LLM categories
      const cleanRes = await cleanArchiveItemNamesWithLlm({
        items: [
          {
            id: leakedItem.id,
            filename: leakedItem.filename,
            titleTr: 'Bohemian Grove Kulübü',
            category: 'insan_topluluk',
            era: 'Modern Çağ',
          },
        ],
        llmInvoker: async () => ({
          modelUsed: 'gemini-4-hydrogen',
          text: JSON.stringify([
            {
              index: 0,
              id: leakedItem.id,
              titleTr: 'Bohemian Grove Kulübü',
              category: 'insan_topluluk',
              era: 'Modern Çağ',
              tagsTr: ['bohemian grove', 'topluluk'],
              reason: 'Test out-of-list lock.',
            },
          ]),
        }),
      });
      assert.equal(cleanRes.suggestions[0]?.category, 'Insan_ve_Portre');

      passed += 1;
      console.log('PASS [3/5]: Closed official 10-category lock (insan_topluluk -> Insan_ve_Portre, zero leakage) verified');
    }

    // =========================================================================
    // 4. yeni_kategoriler/ (Indexed + _manuel_inceleme/) Count & Move Sync
    // =========================================================================
    {
      const mediaLib = path.join(tmpRoot, 'suite4', 'media-library');
      const localLibJson = path.join(mediaLib, 'local_library.json');
      const intakeDir = path.join(mediaLib, 'yeni_kategoriler');
      const manualDir = path.join(intakeDir, '_manuel_inceleme');
      fs.mkdirSync(manualDir, { recursive: true });

      const directIndexedPath = path.join(intakeDir, 'baal_images_21_motion_archive.jpg');
      const manualIndexedPath = path.join(manualDir, 'baal_images_96_motion_archive.jpg');
      const manualUnindexedPath = path.join(manualDir, 'baal_stock_17_pixabay_a.mp4');

      const buf1 = makeHdPng('baal-21-indexed');
      const buf2 = makeHdPng('baal-96-manual');
      const buf3 = Buffer.from('FTYP_MOCK_MP4_BAAL_17_' + '0'.repeat(128), 'utf-8');
      fs.writeFileSync(directIndexedPath, buf1);
      fs.writeFileSync(manualIndexedPath, buf2);
      fs.writeFileSync(manualUnindexedPath, buf3);

      // Even when files in yeni_kategoriler/ ALREADY exist in local_library.json, they MUST be detected as pending
      // AND MUST NOT be self-deleted as duplicates!
      fs.writeFileSync(
        localLibJson,
        JSON.stringify(
          {
            version: 1,
            items: [
              {
                id: 'arch_baal_21',
                filePath: directIndexedPath,
                path: directIndexedPath,
                filename: 'baal_images_21_motion_archive.jpg',
                mediaKind: 'image',
                category: 'yeni_kategoriler',
                titleTr: 'Baal Arşiv Görseli',
                sha256: sha256Hex(buf1),
              },
              {
                id: 'arch_baal_96',
                filePath: manualIndexedPath,
                path: manualIndexedPath,
                filename: 'baal_images_96_motion_archive.jpg',
                mediaKind: 'image',
                category: 'Dinler_Tarihi',
                titleTr: 'Baal Kültü Sunağı',
                sha256: sha256Hex(buf2),
              },
            ],
          },
          null,
          2
        ),
        'utf-8'
      );

      // Default scanPendingIntake detects direct file in pendingCount AND manual files in manualReviewCount + totalPendingCount
      const defaultScan = await scanPendingIntake(mediaLib);
      assert.equal(defaultScan.pendingCount, 1, 'Direct yeni_kategoriler file must be in pendingCount');
      assert.equal(defaultScan.manualReviewCount, 2, 'Files in _manuel_inceleme must be counted in manualReviewCount');
      assert.equal(defaultScan.totalPendingCount, 3, 'totalPendingCount must reflect ALL 3 untriaged files in yeni_kategoriler');

      // Classify direct indexed file: MUST MOVE (NOT self-deduplicate!) to Dinler_Tarihi
      const directClassify = await classifyAndOrganizeIntake({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
        llmInvoker: async () => ({
          modelUsed: 'gemini-4-hydrogen',
          text: JSON.stringify([
            {
              index: 0,
              filename: 'baal_images_21_motion_archive.jpg',
              category: 'Dinler_Tarihi',
              titleTr: 'Baal Tapınak Sunağı',
              slugName: 'baal_tapinak_sunagi',
              era: 'Tunç Çağı',
              confidence: 0.92,
              needsManualReview: false,
              reason: 'Kenan Baal kültü.',
            },
          ]),
        }),
      });
      assert.equal(directClassify.deduplicated, 0, 'Indexed pending file MUST NOT self-deduplicate!');
      assert.equal(directClassify.moved, 1, 'Indexed pending file MUST move to official category folder');
      assert.equal(fs.existsSync(directIndexedPath), false, 'Source file in yeni_kategoriler must be moved');
      assert.equal(directClassify.manualReviewCount, 2);

      // renameArchiveItem on a file stuck inside yeni_kategoriler/_manuel_inceleme/ with renameDiskFile: true
      // MUST physically move it into media-library/<ResmiKategori>/<temiz_ad>.<ext> and update local_library.json!
      const renameRes = await renameArchiveItem({
        id: 'arch_baal_96',
        input: {
          titleTr: 'Baal Kültü Taş Sunağı',
          category: 'Dinler_Tarihi',
          era: 'Tunç Çağı',
          tagsTr: ['baal', 'sunak', 'kenan'],
          renameDiskFile: true,
        },
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
      });
      assert.equal(renameRes.ok, true);
      assert.equal(renameRes.renamedOnDisk, true);
      assert.equal(renameRes.item.category, 'Dinler_Tarihi');
      assert.ok(
        renameRes.newRelPath.startsWith('Dinler_Tarihi/'),
        `File must move out of yeni_kategoriler/_manuel_inceleme into Dinler_Tarihi/, got: ${renameRes.newRelPath}`
      );
      assert.equal(fs.existsSync(manualIndexedPath), false, 'Old path inside _manuel_inceleme must be gone');
      assert.equal(fs.existsSync(path.join(mediaLib, renameRes.newRelPath)), true, 'New file must exist in Dinler_Tarihi/');

      // Remaining _manuel_inceleme video can be classified via includeManualReview: true
      const manualClassify = await classifyAndOrganizeIntake({
        mediaLibraryRoot: mediaLib,
        localLibraryJsonPath: localLibJson,
        includeManualReview: true,
        maxItems: 6,
        llmInvoker: async () => ({
          modelUsed: 'gemini-4-hydrogen',
          text: JSON.stringify([
            {
              index: 0,
              filename: 'baal_stock_17_pixabay_a.mp4',
              category: 'Col_ve_Doga',
              titleTr: 'Fırtınalı Kenan Gökyüzü',
              slugName: 'firtinali_kenan_gokyuzu',
              era: 'Doğa / Zamansız',
              confidence: 0.89,
              needsManualReview: false,
              reason: 'Atmosferik fırtına videosu.',
            },
          ]),
        }),
      });
      assert.equal(manualClassify.moved, 1);
      assert.equal(manualClassify.remainingPendingCount, 0);
      assert.equal(manualClassify.manualReviewCount, 0);
      assert.equal(fs.existsSync(manualUnindexedPath), false);

      const finalScan = await scanPendingIntake(mediaLib);
      assert.equal(finalScan.pendingCount, 0);
      assert.equal(finalScan.manualReviewCount, 0);
      assert.equal(finalScan.totalPendingCount, 0);

      passed += 1;
      console.log('PASS [4/5]: yeni_kategoriler/ indexed + _manuel_inceleme pending sync & renameArchiveItem move verified');
    }

    // =========================================================================
    // 5. Offline User Guide v5.2.8 Invariants & Constitution Red-Lines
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
      assert.ok(guideHtml.includes('v5.2.8'), 'Offline user guide must document v5.2.8');

      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      assert.ok(
        serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
        'BRAND_INTRO_CACHE_VERSION must stay v4.8.2'
      );

      // Verify zero hardcoded channel name anywhere in modified files
      const intakeClassifierSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'server', 'services', 'mediaIntakeClassifier.ts'),
        'utf-8'
      );
      assert.equal(/s[üu]mer\s+kronikleri/i.test(intakeClassifierSrc), false);

      passed += 1;
      console.log(
        `PASS [5/5]: Offline guide verified (0 CDN, ${inlineSvgCount} inline <svg>, v4.8.2, (00:23), v5.2.8) & red-lines intact`
      );
    }

    console.log(`\nALL ${passed}/5 v5.2.8 TS TESTS PASSED.`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('v5.2.8 TEST FAILED:', err);
  process.exit(1);
});
