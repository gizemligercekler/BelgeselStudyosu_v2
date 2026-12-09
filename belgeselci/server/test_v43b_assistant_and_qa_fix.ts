/**
 * v4.3-B Isolated Test Suite (0 Live LLM Calls, os.tmpdir() ONLY, Full Cleanup)
 *
 * Covers:
 *  1. Script Architect 4000-char multi-line claims/conspiracy notes & fair evidence-based evaluation rules
 *  2. parseDirectorCommandLocal single & multi-command Turkish parsing + dangerous command blocking
 *  3. LLM whitelist filter (mock LLM returning invalid/dangerous actions gets strictly sanitized)
 *  4. QA custom_html AI fix + atomic save + stale MP4 cache invalidation + atomic revert rollback
 *  5. suggestCleanMediaCandidates 100% Zero-Duplicate Shield & anachronism filtering (max 4 unique)
 *  6. Static security audit: allowFlashFallback: false mandatory & zero forbidden Flash model references
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildScriptArchitectPrompt,
  SCRIPT_NOTES_MAX_CHARS,
} from './scriptArchitect.ts';
import {
  DIRECTOR_ASSISTANT_ALLOW_FLASH_FALLBACK,
  interpretDirectorCommand,
  parseDirectorCommandLocal,
  sanitizeDirectorActions,
  type DirectorAssistantLlmInvoker,
} from './directorAssistant.ts';
import {
  fixSceneCustomHtmlWithAi,
  QA_HTML_FIX_ALLOW_FLASH_FALLBACK,
  revertQualityAuditSceneFix,
  suggestCleanMediaCandidates,
  type AuditTimelineDocument,
  type EraAnchorSheet,
  type QaLibraryItemLike,
  type QualityAuditLlmInvoker,
} from './qualityAuditor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(err instanceof Error ? `        ${err.stack || err.message}` : err);
  }
}

async function main(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v43b_test_'));
  console.log(`\nRunning v4.3-B isolated tests in ${tmpRoot} (0 live LLM calls)...\n`);

  try {
    // -------------------------------------------------------------------------
    // TEST 1: Script Architect 4000-char multi-line claims/conspiracy notes
    // -------------------------------------------------------------------------
    await runTest(
      '1. Senaryo Mimarı 4000 karakterlik çok satırlı iddia/komplo notu derleme ve adil sınama yönergesi',
      () => {
        assert.equal(SCRIPT_NOTES_MAX_CHARS, 4000);
        const headerBlock = [
          '- Kilit tablet: Ugarit KTÜ 1.4 kazı bulguları',
          '- Popüler komplo teorisi: Gökyüzü taşlarının dünya dışı uygarlıklarca yontulduğu iddiası',
          '- Çürütülecek efsane: Kazı alanının gizli bir yeraltı üssü tarafından kapatıldığı söylentisi',
          '- Bilimsel kanıt: Stratigrafik radyokarbon verileri ve taş ocağı çekiç izleri',
        ].join('\n');
        const filler = 'Detaylı arkeolojik saha notu ve kaynak doğrulaması. ';
        const longNotes = (headerBlock + '\n' + filler.repeat(90)).slice(0, 3980);
        assert.ok(longNotes.length > 3500 && longNotes.length <= 4000);

        const compiled = buildScriptArchitectPrompt({
          topic: 'Kadim Taş Tapınaklar ve Modern Efsaneler',
          targetWords: 3200,
          tone: 'investigative',
          notes: longNotes,
          nextVideoBridge: 'Bir sonraki bölümde Neolitik ticaret yollarını inceleyeceğiz.',
        });

        assert.ok(compiled.prompt.includes('Ugarit KTÜ 1.4 kazı bulguları'));
        assert.ok(
          compiled.prompt.includes('Gökyüzü taşlarının dünya dışı uygarlıklarca yontulduğu iddiası')
        );
        // Verify multiline preservation & full >3500 char inclusion
        assert.ok(compiled.prompt.includes(longNotes.slice(0, 3400)));
        // Verify both mandatory Part 1 prompt directives
        assert.match(compiled.prompt, /yama gibi durmadan belgeselin doğal hikâye akışına yedirilir/i);
        assert.match(compiled.prompt, /alay etmeden önce insanlara neden çekici geldiğini anlat/i);
        assert.match(compiled.prompt, /güncel bilimsel\/tarihsel kanıtlarla adil ve dürüst biçimde sına/i);
      }
    );

    // -------------------------------------------------------------------------
    // TEST 2: parseDirectorCommandLocal single, multi-command & dangerous block
    // -------------------------------------------------------------------------
    await runTest(
      '2. parseDirectorCommandLocal tekli & çoklu Türkçe komut + tehlikeli komut reddi (0 kota)',
      () => {
        // Multi-command Turkish sentence (exact prompt scenario)
        const multi = parseDirectorCommandLocal(
          'Bölüm duraklamasını 4 saniye yap, atmosferi belirgin yap ve introyu kanca sonrasına al'
        );
        assert.equal(multi.source, 'local');
        assert.equal(multi.actions.length, 3);
        assert.deepEqual(
          multi.actions.find((a) => a.type === 'set_chapter_pause'),
          { type: 'set_chapter_pause', value: 4 }
        );
        assert.deepEqual(
          multi.actions.find((a) => a.type === 'set_atmosphere_fx'),
          { type: 'set_atmosphere_fx', value: 'vivid' }
        );
        assert.deepEqual(
          multi.actions.find((a) => a.type === 'set_intro_placement'),
          { type: 'set_intro_placement', value: 'after_hook' }
        );

        // Single commands (ambience, navigation, modal)
        const ambOff = parseDirectorCommandLocal('Lokal ortam sesini kapat');
        assert.equal(ambOff.source, 'local');
        assert.deepEqual(ambOff.actions, [{ type: 'set_ambience_audio', value: false }]);

        const openQa = parseDirectorCommandLocal('Kalite denetimini aç');
        assert.equal(openQa.source, 'local');
        assert.deepEqual(openQa.actions, [{ type: 'open_modal', value: 'quality_audit' }]);

        const openScript = parseDirectorCommandLocal('Senaryo Mimarını aç');
        assert.equal(openScript.source, 'local');
        assert.deepEqual(openScript.actions, [{ type: 'open_modal', value: 'script_architect' }]);

        const navExport = parseDirectorCommandLocal('Dışa aktar ekranına geç');
        assert.equal(navExport.source, 'local');
        assert.deepEqual(navExport.actions, [{ type: 'navigate_step', value: 3 }]);

        // Dangerous destructive commands MUST be blocked
        const blockedDelete = parseDirectorCommandLocal('projeyi sıfırla ve tüm medyaları sil');
        assert.equal(blockedDelete.source, 'blocked');
        assert.equal(blockedDelete.actions.length, 0);
        assert.ok(blockedDelete.warningTr && blockedDelete.warningTr.includes('Güvenlik'));

        const blockedRender = parseDirectorCommandLocal('hemen final videoyu render başlat');
        assert.equal(blockedRender.source, 'blocked');
        assert.equal(blockedRender.actions.length, 0);
      }
    );

    // -------------------------------------------------------------------------
    // TEST 3: LLM whitelist filter rejects invalid/dangerous actions from mock LLM
    // -------------------------------------------------------------------------
    await runTest(
      '3. LLM whitelist filtresi mock LLM geçersiz/tehlikeli aksiyonlarını reddeder',
      async () => {
        assert.equal(DIRECTOR_ASSISTANT_ALLOW_FLASH_FALLBACK, false);

        let llmCalls = 0;
        let receivedAllowFlash: boolean | undefined;
        const mockLlm: DirectorAssistantLlmInvoker = async (req) => {
          llmCalls += 1;
          receivedAllowFlash = req.allowFlashFallback;
          assert.equal(req.allowFlashFallback, false);
          assert.ok(req.maxTokens <= 400);
          assert.ok(req.timeoutMs <= 30_000);
          return {
            modelUsed: 'mock-hydrogen',
            text: JSON.stringify({
              actions: [
                { type: 'delete_project', value: true },
                { type: 'start_render', value: 'now' },
                { type: 'set_chapter_pause', value: 99 }, // invalid pause value
                { type: 'set_atmosphere_fx', value: 'extreme_invalid' }, // invalid enum
                { type: 'set_atmosphere_fx', value: 'subtle' }, // VALID
                { type: 'set_ambience_audio', value: true }, // VALID
              ],
            }),
          };
        };

        // Ambiguous phrase that local parser doesn't catch -> routes to mock LLM
        const res = await interpretDirectorCommand({
          command: 'Görüntüyü biraz daha sakin ve doğal hissettir',
          llmInvoker: mockLlm,
        });

        assert.equal(llmCalls, 1);
        assert.equal(receivedAllowFlash, false);
        assert.equal(res.source, 'llm');
        assert.equal(res.rejectedCount, 4);
        assert.deepEqual(res.actions, [
          { type: 'set_atmosphere_fx', value: 'subtle' },
          { type: 'set_ambience_audio', value: true },
        ]);
        assert.ok(res.warningTr && res.warningTr.includes('4'));

        // Direct sanitizeDirectorActions unit check
        const direct = sanitizeDirectorActions([
          { type: 'wipe_media', value: '*' },
          { type: 'navigate_step', value: 5 },
          { type: 'open_modal', value: 'delete_all' },
          { type: 'navigate_step', value: 2 },
        ]);
        assert.equal(direct.rejectedCount, 3);
        assert.deepEqual(direct.valid, [{ type: 'navigate_step', value: 2 }]);
      }
    );

    // -------------------------------------------------------------------------
    // TEST 4: QA HTML fix + atomic save + stale cache invalidation + revert rollback
    // -------------------------------------------------------------------------
    await runTest(
      '4. QA HTML düzeltme + atomik kaydetme + stale MP4 temizleme + revert geri alma (os.tmpdir)',
      async () => {
        const projectSlug = 'v43b_mock_project';
        const projectDir = path.join(tmpRoot, projectSlug);
        const motionDir = path.join(projectDir, 'media', 'motion');
        await fsp.mkdir(motionDir, { recursive: true });

        const htmlRelPath = 'media/motion/custom_s1.html';
        const htmlAbsPath = path.join(projectDir, htmlRelPath);
        const staleMp4Rel = 'media/motion/custom_s1.mp4';
        const staleMp4Abs = path.join(projectDir, staleMp4Rel);

        const originalHtml = [
          '<!DOCTYPE html>',
          '<html lang="tr"><body>',
          '<div class="badge">ARCHIVAL RECORD — Fig. 1</div>',
          '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="30" /></svg>',
          '<script>window.setTime = function(t) { document.body.dataset.t = String(t); };</script>',
          '</body></html>',
        ].join('\n');

        const patchedHtmlExpected = [
          '<!DOCTYPE html>',
          '<html lang="tr"><body>',
          '<div class="badge">ARŞİV KAYDI — Şekil 1</div>',
          '<svg viewBox="0 0 100 100"><path d="M60 20 A30 30 0 1 0 60 80 A22 22 0 1 1 60 20 Z" /></svg>',
          '<script>window.setTime = function(t) { document.body.dataset.t = String(t); };</script>',
          '</body></html>',
        ].join('\n');

        await fsp.writeFile(htmlAbsPath, originalHtml, 'utf-8');
        await fsp.writeFile(staleMp4Abs, Buffer.from('fake_mp4_cache_bytes'));

        const initialTimeline: AuditTimelineDocument = {
          projectSlug,
          projectTitle: 'Test Belgeseli',
          scenes: [
            {
              id: 'scene_1',
              orderNumber: 1,
              cleanTitle: 'Tarihi İnfografik',
              mediaType: 'motion_graphic',
              matchedExcerpt: 'Kültürel mirasın sembolik izleri inceleniyor.',
              motionSpec: {
                template: 'custom_html',
                customHtmlPath: htmlRelPath,
                renderedPath: staleMp4Rel,
              },
            },
            {
              id: 'scene_2',
              orderNumber: 2,
              cleanTitle: 'Dokunulmaz Kardeş Sahne',
              mediaType: 'stock_photo',
              filename: 'media/images/02_sibling.jpg',
            },
          ],
        };

        const timelinePath = path.join(projectDir, 'timeline.json');
        await fsp.writeFile(timelinePath, JSON.stringify(initialTimeline, null, 2), 'utf-8');

        const mockHtmlLlm: QualityAuditLlmInvoker = async (call) => {
          assert.equal(call.allowFlashFallback, false);
          assert.ok(call.prompt.includes('ARCHIVAL RECORD'));
          return {
            text: `\`\`\`html\n${patchedHtmlExpected}\n\`\`\``,
            modelUsed: 'mock-hydrogen-html',
          };
        };

        // Step A: Apply AI HTML fix
        const fixResult = await fixSceneCustomHtmlWithAi({
          projectDir,
          projectSlug,
          sceneIndex: 0,
          issue: {
            category: 'turkish_text',
            visualObservation: 'İngilizce ARCHIVAL RECORD etiketi ve boş çember var.',
            evidence: 'ARCHIVAL RECORD — Fig. 1',
            fixHint: 'Etiketi Türkçeye çevir ve SVG simgesi ekle.',
          },
          llmInvoker: mockHtmlLlm,
        });

        assert.equal(fixResult.previousHtml, originalHtml);
        assert.equal(fixResult.needsRerender, true);
        assert.equal(fixResult.invalidatedCachePath, staleMp4Rel);
        assert.equal(fs.existsSync(staleMp4Abs), false, 'Stale rendered MP4 cache must be removed');

        const diskHtmlAfterFix = await fsp.readFile(htmlAbsPath, 'utf-8');
        assert.ok(diskHtmlAfterFix.includes('ARŞİV KAYDI'));
        assert.ok(!diskHtmlAfterFix.includes('ARCHIVAL RECORD'));

        const timelineAfterFix = JSON.parse(await fsp.readFile(timelinePath, 'utf-8')) as {
          scenes: Array<Record<string, unknown>>;
        };
        const fixedMotionSpec = timelineAfterFix.scenes[0].motionSpec as Record<string, unknown>;
        assert.equal(fixedMotionSpec.needsRerender, true);
        assert.equal(fixedMotionSpec.renderedPath, undefined);
        // Sibling scene MUST be completely untouched
        assert.equal(timelineAfterFix.scenes[1].filename, 'media/images/02_sibling.jpg');

        // Step B: Revert back to original HTML atomically
        const revertRes = await revertQualityAuditSceneFix({
          projectDir,
          projectSlug,
          sceneIndex: 0,
          revertType: 'html',
          previousHtml: fixResult.previousHtml,
          previousCustomHtmlPath: fixResult.previousCustomHtmlPath,
          previousInlineHtml: fixResult.previousInlineHtml,
          previousRenderedPath: fixResult.previousRenderedPath,
        });

        assert.equal(revertRes.ok, true);
        assert.equal(revertRes.revertType, 'html');
        const diskHtmlAfterRevert = await fsp.readFile(htmlAbsPath, 'utf-8');
        assert.equal(diskHtmlAfterRevert, originalHtml);
      }
    );

    // -------------------------------------------------------------------------
    // TEST 5: suggestCleanMediaCandidates 100% Zero-Duplicate Shield & Anachronism Filter
    // -------------------------------------------------------------------------
    await runTest(
      '5. suggestCleanMediaCandidates sıfır duble kalkanı + anakronizm filtresi (en fazla 4 benzersiz aday)',
      async () => {
        const projectDir = path.join(tmpRoot, 'zero_dup_project');
        await fsp.mkdir(projectDir, { recursive: true });

        const timeline: AuditTimelineDocument = {
          projectSlug: 'zero_dup_project',
          scenes: [
            {
              id: 's1',
              orderNumber: 1,
              cleanTitle: 'Antik Taş Sütunlar',
              era: 'Neolitik Çağ',
              mediaType: 'stock_photo',
              filename: 'media/images/01_used_other_scene.jpg',
              matchedExcerpt: 'Kireçtaşı dikilitaşlar ve antik taş kabartmalar.',
            },
            {
              id: 's2',
              orderNumber: 2,
              cleanTitle: 'Tapınak Alanı Kazısı',
              era: 'Neolitik Çağ',
              mediaType: 'stock_photo',
              filename: 'media/images/02_flawed_current.jpg',
              matchedExcerpt: 'Taş duvarlar, antik sunak ve kuru bozkır tepeleri.',
            },
          ],
        };

        const eraAnchor: EraAnchorSheet = {
          genre: 'tarih',
          era: 'Neolitik Çağ',
          region: 'Anadolu',
          allowedGarments: ['keten tunik'],
          allowedArchitecture: ['taş duvar', 'dikilitaş', 'sunak'],
          allowedProps: ['taş alet'],
          forbiddenAnachronisms: ['modern araba', 'asfalt yol', 'gökdelen'],
          iconographyRules: [],
          ambientPalette: ['toprak', 'okre'],
        };

        const mockLibrary: QaLibraryItemLike[] = [
          // Already used in scene 1 -> MUST BE EXCLUDED
          {
            id: 'lib_used_1',
            filePath: '/fake/media-library/01_used_other_scene.jpg',
            filename: '01_used_other_scene.jpg',
            mediaKind: 'image',
            orientation: 'landscape',
            titleTr: 'Kullanılan Antik Dikilitaş',
            era: 'Neolitik Çağ',
            tagsTr: ['taş', 'dikilitaş', 'sunak'],
            qualityDecision: 'keep',
          },
          // Currently on scene 2 -> MUST BE EXCLUDED
          {
            id: 'lib_used_2',
            filePath: '/fake/media-library/02_flawed_current.jpg',
            filename: '02_flawed_current.jpg',
            mediaKind: 'image',
            orientation: 'landscape',
            titleTr: 'Hatalı Mevcut Görsel',
            era: 'Neolitik Çağ',
            tagsTr: ['tapınak', 'taş'],
            qualityDecision: 'keep',
          },
          // Anachronistic modern car/asphalt -> MUST BE EXCLUDED
          {
            id: 'lib_modern_leak',
            filePath: '/fake/media-library/modern_city_road.jpg',
            filename: 'modern_city_road.jpg',
            mediaKind: 'image',
            orientation: 'landscape',
            titleTr: 'Modern araba ve asfalt yol manzarası',
            era: '21. Yüzyıl',
            tagsTr: ['modern', 'araba', 'asfalt', 'taş'],
            qualityDecision: 'keep',
          },
          // Rejected quality -> MUST BE EXCLUDED
          {
            id: 'lib_rejected',
            filePath: '/fake/media-library/blurry_stone.jpg',
            filename: 'blurry_stone.jpg',
            mediaKind: 'image',
            orientation: 'landscape',
            titleTr: 'Bulanık Taş Duvar',
            qualityDecision: 'reject',
          },
          // 5 clean, unused, era-matching candidates -> should return TOP 4 ONLY
          {
            id: 'lib_clean_1',
            filePath: '/fake/media-library/clean_stone_altar.jpg',
            filename: 'clean_stone_altar.jpg',
            mediaKind: 'image',
            orientation: 'landscape',
            titleTr: 'Tapınak alanı kazısı antik taş duvar ve sunak',
            era: 'Neolitik Çağ',
            tagsTr: ['tapınak', 'kazı', 'taş', 'duvar', 'sunak', 'anadolu'],
            qualityDecision: 'keep',
          },
          {
            id: 'lib_clean_2',
            filePath: '/fake/media-library/clean_steppe_hills.jpg',
            filename: 'clean_steppe_hills.jpg',
            mediaKind: 'image',
            orientation: 'landscape',
            titleTr: 'Kuru bozkır tepeleri manzarası',
            era: 'Neolitik Çağ',
            tagsTr: ['bozkır', 'tepe', 'anadolu'],
            qualityDecision: 'keep',
          },
          {
            id: 'lib_clean_3',
            filePath: '/fake/media-library/clean_carved_pillar.jpg',
            filename: 'clean_carved_pillar.jpg',
            mediaKind: 'image',
            orientation: 'landscape',
            titleTr: 'Kireçtaşı dikilitaş detayı',
            era: 'Neolitik Çağ',
            tagsTr: ['dikilitaş', 'taş'],
            qualityDecision: 'keep',
          },
          {
            id: 'lib_clean_4',
            filePath: '/fake/media-library/clean_ancient_ruins.jpg',
            filename: 'clean_ancient_ruins.jpg',
            mediaKind: 'image',
            orientation: 'landscape',
            titleTr: 'Anadolu antik taş harabeleri',
            era: 'Antik',
            tagsTr: ['anadolu', 'taş'],
            qualityDecision: 'keep',
          },
          {
            id: 'lib_clean_5',
            filePath: '/fake/media-library/clean_generic_sky.jpg',
            filename: 'clean_generic_sky.jpg',
            mediaKind: 'image',
            orientation: 'portrait',
            titleTr: 'Genel gökyüzü',
            era: '',
            tagsTr: ['gökyüzü'],
          },
        ];

        const res = await suggestCleanMediaCandidates({
          projectDir,
          projectSlug: 'zero_dup_project',
          sceneIndex: 1,
          issue: {
            category: 'anachronism',
            visualObservation: 'Arka planda modern araba ve asfalt yol görünüyor.',
            evidence: 'Neolitik dönemde modern araba olamaz.',
          },
          timeline,
          eraAnchor,
          localLibraryItems: mockLibrary,
        });

        assert.equal(res.candidates.length, 4, 'Must cap clean suggestions at 4');
        assert.equal(res.excludedUsedCount, 2, 'Both used project files must be counted & excluded');
        const returnedIds = new Set(res.candidates.map((c) => c.id));
        assert.equal(returnedIds.has('lib_used_1'), false, 'Scene 1 media must NEVER be suggested');
        assert.equal(returnedIds.has('lib_used_2'), false, 'Current scene media must NEVER be suggested');
        assert.equal(returnedIds.has('lib_modern_leak'), false, 'Anachronistic media must be excluded');
        assert.equal(returnedIds.has('lib_rejected'), false, 'Rejected media must be excluded');
        assert.equal(res.candidates[0].id, 'lib_clean_1', 'Best semantic & era match must rank first');
        assert.ok(res.candidates[0].previewUrl.startsWith('/api/local-library/file/'));
      }
    );

    // -------------------------------------------------------------------------
    // TEST 6: Static security audit (allowFlashFallback: false & zero forbidden Flash refs)
    // -------------------------------------------------------------------------
    await runTest(
      '6. Statik güvenlik denetimi: allowFlashFallback: false zorunlu ve yasaklı Flash modeli sıfır referans',
      async () => {
        assert.equal(DIRECTOR_ASSISTANT_ALLOW_FLASH_FALLBACK, false);
        assert.equal(QA_HTML_FIX_ALLOW_FLASH_FALLBACK, false);

        const forbiddenModelA = ['gemini', '3.1', 'flash', 'lite'].join('-');
        const forbiddenModelB = ['gemini', '3.8', 'flash'].join('-');
        const filesToAudit = [
          path.join(__dirname, 'directorAssistant.ts'),
          path.join(__dirname, 'qualityAuditor.ts'),
        ];

        for (const filePath of filesToAudit) {
          const src = await fsp.readFile(filePath, 'utf-8');
          assert.equal(
            src.includes(forbiddenModelA),
            false,
            `${path.basename(filePath)} must NOT reference ${forbiddenModelA}`
          );
          assert.equal(
            src.includes(forbiddenModelB),
            false,
            `${path.basename(filePath)} must NOT reference ${forbiddenModelB}`
          );
          assert.equal(
            /allowFlashFallback\s*:\s*true/.test(src),
            false,
            `${path.basename(filePath)} must NEVER enable allowFlashFallback: true`
          );
        }

        const daSrc = await fsp.readFile(path.join(__dirname, 'directorAssistant.ts'), 'utf-8');
        assert.match(daSrc, /DIRECTOR_ASSISTANT_ALLOW_FLASH_FALLBACK\s*=\s*false/);

        const qaSrc = await fsp.readFile(path.join(__dirname, 'qualityAuditor.ts'), 'utf-8');
        assert.match(qaSrc, /QA_HTML_FIX_ALLOW_FLASH_FALLBACK\s*=\s*false/);
        assert.match(qaSrc, /allowFlashFallback:\s*false/);
      }
    );
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
    assert.equal(fs.existsSync(tmpRoot), false, 'Temp directory must be completely cleaned up');
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed (temp dir cleaned).\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

void main();
