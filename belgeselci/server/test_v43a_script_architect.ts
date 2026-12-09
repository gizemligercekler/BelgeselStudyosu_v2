/**
 * v4.3-A Isolated Test Suite — Evrensel Senaryo Mimarı (`os.tmpdir()` ONLY, 0 live LLM calls)
 *
 * Run: npx tsx server/test_v43a_script_architect.ts (inside belgeselci/)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getHarnessStats, loadHarness } from './harnessLoader.ts';
import {
  analyzeScriptHealth,
  buildScriptArchitectPrompt,
  cleanScriptForTts,
  generateScriptWithArchitect,
  SCRIPT_ALLOW_FLASH_FALLBACK,
  SCRIPT_COLAB_TIMEOUT_MS,
  SCRIPT_HYDROGEN_TIMEOUT_MS,
  type ScriptArchitectLlmCallParams,
} from './scriptArchitect.ts';
import { parseTtsCleanedChapterHeadings } from '../server.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function main() {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v43a_script_test_'));
  let passed = 0;

  try {
    // =========================================================================
    // TEST 1: harnessLoader ile 05_script_architect.md yükleme & token bütçesi
    // =========================================================================
    {
      const harnessText = loadHarness('script_architect');
      assert.ok(harnessText.length > 0, '05_script_architect.md must load non-empty');

      const stats = getHarnessStats();
      const entry = stats.harnesses.find((h) => h.id === 'script_architect');
      assert.ok(entry, 'getHarnessStats() must register script_architect');
      assert.equal(entry.file, '05_script_architect.md');
      assert.ok(
        entry.estimatedTokens >= 1300 && entry.estimatedTokens <= 1600,
        `Expected 05_script_architect.md estimated tokens in [1300, 1600], got ${entry.estimatedTokens}`
      );

      // Verify key structural rules exist in the harness
      assert.ok(harnessText.includes('Cold Open'), 'Harness must specify Cold Open rules');
      assert.ok(harnessText.includes('BÖLÜM 1:'), 'Harness must specify exact BÖLÜM N: format');
      assert.ok(harnessText.includes('tarihin tozlu sayfaları'), 'Harness must include Turkish AI cliché blacklist');
      assert.ok(harnessText.includes('3 Sessiz Eleştiri Turu') || harnessText.includes('3-TURLU SESSİZ ELEŞTİRMEN'), 'Harness must include 3-round silent critic loop');

      // v4.3-A.1 literary craft, name/date diet, sensory human connection, multi-layered finale & zero-fabrication checks
      assert.ok(
        harnessText.includes('İsim & Tarih Diyeti') &&
          harnessText.includes('3–8 kelimelik') &&
          harnessText.includes('İnsani Bağ & Duyusal Sahneleme') &&
          harnessText.includes('Çok Katmanlı İnsani Final') &&
          harnessText.includes('Sıfır Uydurma Sigortası'),
        'Harness must include all v4.3-A.1 literary storytelling & consistency principles'
      );

      // Also verify isolated loading from os.tmpdir()
      const tmpHarnessDir = path.join(tmpRoot, 'harnesses_copy');
      await fsp.mkdir(tmpHarnessDir, { recursive: true });
      await fsp.writeFile(path.join(tmpHarnessDir, '05_script_architect.md'), harnessText, 'utf-8');
      const fromTmp = loadHarness('script_architect', undefined, { baseDir: tmpHarnessDir });
      assert.equal(fromTmp, harnessText);

      console.log(
        `✅ Test 1 PASSED: 05_script_architect.md yüklendi (${entry.chars} karakter · ~${entry.estimatedTokens} token)`
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 2: buildScriptArchitectPrompt parametre derleme & 0 placeholder
    // =========================================================================
    {
      const compiledBaal = buildScriptArchitectPrompt({
        topic: "Baal kimdir, Baal'e nasıl iman edilirdi?",
        targetWords: 3500,
        tone: 'history_myth',
        notes: 'Ugarit kil tabletleri ve Kenan arkeolojik kazılarına odaklan.',
        nextVideoBridge: 'Kartaca ve Molek ritüelleri tartışması',
      });

      assert.equal(compiledBaal.targetWords, 3500);
      assert.equal(compiledBaal.tone, 'history_myth');
      assert.equal(compiledBaal.estimatedMinutes, Math.round(3500 / 135));
      assert.ok(compiledBaal.estimatedPromptTokens >= 950);
      assert.ok(compiledBaal.prompt.includes("Baal kimdir, Baal'e nasıl iman edilirdi?"));
      assert.ok(compiledBaal.prompt.includes('3500 kelime'));
      assert.ok(compiledBaal.prompt.includes('Ugarit kil tabletleri'));
      assert.ok(compiledBaal.prompt.includes('Kartaca ve Molek ritüelleri tartışması'));
      assert.equal(
        /\{\{[A-Z0-9_]+\}\}/.test(compiledBaal.prompt),
        false,
        'Compiled prompt must have ZERO leftover {{PLACEHOLDER}} tokens'
      );

      // Verify clamping & universality across science genre
      const compiledScience = buildScriptArchitectPrompt({
        topic: 'CRISPR gen düzenleme devrimi nasıl işler?',
        targetWords: 99999,
        tone: 'science',
      });
      assert.equal(compiledScience.targetWords, 6500, 'targetWords above 6500 must clamp to 6500');
      assert.equal(compiledScience.tone, 'science');
      assert.equal(/\{\{[A-Z0-9_]+\}\}/.test(compiledScience.prompt), false);

      const compiledMin = buildScriptArchitectPrompt({
        topic: 'Kısa bilim deneyi',
        targetWords: 200,
        tone: 'unknown_tone_value',
      });
      assert.equal(compiledMin.targetWords, 1500, 'targetWords below 1500 must clamp to 1500');
      assert.equal(compiledMin.tone, 'auto', 'unknown tone must normalize to auto');

      assert.throws(
        () => buildScriptArchitectPrompt({ topic: '   ' }),
        /zorunludur/i,
        'Empty topic must throw a clear validation error'
      );

      console.log(
        '✅ Test 2 PASSED: buildScriptArchitectPrompt tüm parametreleri 0 placeholder ile derledi ve sınırları doğruladı'
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 3: analyzeScriptHealth — temiz senaryo vs klişeli & TTS engelli senaryo
    // =========================================================================
    {
      // Clean documentary script: ~72-word Cold Open + 3 BÖLÜM headings + natural dates (M.Ö. 1400)
      const cleanScript = [
        '1929 baharında Suriye kıyısında saban süren bir çiftçi, tarlasının altında üç bin üç yüz yıllık bir taş mezarın kapağını kaldırdı. İçeriden altın değil, fırtına ve yağmurun efendisini anlatan yüzlerce pişmiş kil tablet çıktı. Yüzyıllarca tek bir yargıyla anılan bir isim, o gün ilk kez kendi dilinde konuşmaya başladı. Peki Akdeniz ticaret ağlarının kalbinde insanlar gökyüzüne baktığında tam olarak kime yakarıyordu ve bu inanç nasıl kuruldu?',
        '',
        'BÖLÜM 1: Ugarit Tabletlerinin Sessizliği',
        'Geç Tunç Çağı boyunca (M.Ö. 1400 civarı) Ugarit limanı, Mısır gemileri ile Anadolu kervanlarının kesiştiği canlı bir merkezdi. Kazılarda çıkarılan çivi yazılı arşivler, tarım takviminin yağmur mevsimiyle nasıl iç içe geçtiğini gösterir. Şehir meydanındaki kireçtaşı stel üzerinde fırtına tanrısı elinde şimşek biçimli bir mızrakla betimlenmişti. Ancak bu kabartmanın hemen yanında keşfedilen kırık bir sunak, daha büyük bir soruyu gündeme getirdi.',
        '',
        'BÖLÜM 2: Tapınak Ekonomisi ve Ritüeller',
        'Arkeologların güçlü bir hipotezine göre yüksek tepelerdeki taş sunaklar yalnızca dua mekânı değil, aynı zamanda hasat paylaşımının kayıt merkezleriydi. Kazı raporlarında belgelenen yüz kırk iki mühür baskısı, tahıl ve zeytinyağı akışının rahipler tarafından tek tek sayıldığını kanıtlar. Bu düzen Demir Çağı başında ticaret yolları çöktüğünde köklü bir kırılmaya uğradı.',
        '',
        'BÖLÜM 3: Akdeniz Boyunca Taşınan Hafıza',
        'Fenike gemileri Batı Akdeniz limanlarına yelken açtığında yanlarında yalnızca sedir kerestesi ve erguvan kumaş değil, tapınak adak geleneklerini de taşıdı. Kıbrıs ve Sardunya kıyılarındaki yazıtlar, yerel toplulukların bu inancı kendi coğrafyalarına nasıl uyarladığını açıkça ortaya koyar. Bu kültürel göçün en tartışmalı durağı ise Kuzey Afrika kıyısında yükselen Kartaca olacaktı.',
      ].join('\n');

      const cleanReport = analyzeScriptHealth(cleanScript);
      assert.equal(cleanReport.status, 'clean', `Expected clean status, got ${cleanReport.status}: ${cleanReport.summary}`);
      assert.equal(cleanReport.chapterCount, 3);
      assert.equal(cleanReport.hookStatus, 'ideal', `Expected ideal hook (50-120 words), got ${cleanReport.hookWords}`);
      assert.equal(cleanReport.totalClicheCount, 0);
      assert.equal(cleanReport.totalTtsIssueCount, 0);
      assert.equal(cleanReport.estimatedMinutes, Number((cleanReport.wordCount / 135).toFixed(1)));

      // Dirty script with clichés (mixed Turkish case), stage directions, markdown, footnotes, URL
      const dirtyScript = [
        '[Müzik yükselir] Bu metin **tarihin tozlu sayfaları** arasında başlar (dramatik duraklama).',
        'Sadece bir şehir değil aynı zamanda büyüleyici bir dünya sunuyordu [1].',
        'GELİN HEP BİRLİKTE bu konuya derinlemesine dalalım ve kaynaklara bakalım: https://example.com/ugarit',
        '',
        '## BÖLÜM 1: **İlk Kazılar ve Buluntular**',
        '- 1929 yılında (M.Ö. 1400 dönemine ait) *önemli* tabletler bulundu [2].',
        'Unutulmamalıdır ki arşiv kayıtları nettir [SFX: rüzgar].',
        '',
        'BÖLÜM 2: Kapanış ve İnceleme',
        'Sonuç olarak özetlemek gerekirse [Duraklama] her şey değişti. Hoşça kalın ve beğenip abone olmayı unutmayın.',
      ].join('\n');

      const dirtyReport = analyzeScriptHealth(dirtyScript);
      assert.equal(dirtyReport.status, 'issue');
      assert.ok(dirtyReport.totalClicheCount >= 7, `Expected >= 7 clichés, got ${dirtyReport.totalClicheCount}`);
      assert.ok(dirtyReport.clichesFound.some((c) => c.phrase === 'tarihin tozlu sayfaları'));
      assert.ok(dirtyReport.clichesFound.some((c) => c.phrase === 'sadece ... değil aynı zamanda ...'));
      assert.ok(dirtyReport.clichesFound.some((c) => c.phrase === 'gelin hep birlikte'));
      assert.ok(dirtyReport.clichesFound.some((c) => c.phrase === 'unutulmamalıdır ki'));
      assert.ok(dirtyReport.clichesFound.some((c) => c.phrase === 'hoşça kalın'));

      const issueKinds = new Set(dirtyReport.ttsIssues.map((i) => i.kind));
      assert.ok(issueKinds.has('stage_direction'), 'Must detect [Müzik yükselir] and (dramatik duraklama)');
      assert.ok(issueKinds.has('markdown'), 'Must detect **bold**, *italic*, ## headings, bullets');
      assert.ok(issueKinds.has('footnote'), 'Must detect [1] and [2] footnotes');
      assert.ok(issueKinds.has('url'), 'Must detect URLs');

      console.log(
        `✅ Test 3 PASSED: analyzeScriptHealth temiz senaryoda clean, kirli senaryoda ${dirtyReport.totalClicheCount} klişe + ${dirtyReport.totalTtsIssueCount} TTS engeli yakaladı`
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 4: cleanScriptForTts — TTS engellerini temizlerken başlık ve metni korur
    // =========================================================================
    {
      const dirtyForClean = [
        '[Müzik yükselir] 1929 yılında **Suriye kıyısında** bir çiftçi (dramatik duraklama) antik mezarı açtı [1].',
        'Kaynak detayı https://archive.example.org/tablet adresinde yer alır.',
        '',
        '## BÖLÜM 1: **Ugarit Tabletlerinin Keşfi**',
        '- Geç Tunç Çağı boyunca (M.Ö. 1400) *kireçtaşı* steller dikildi [2, 3].',
        '[SFX: gök gürültüsü] Şehir limanı Akdeniz ticaretinin merkeziydi.',
        '',
        'BÖLÜM 2: Tapınak Arşivleri',
        'Rahipler yüz kırk iki mühür baskısını kayıt altına aldı.',
      ].join('\n');

      const cleaned = cleanScriptForTts(dirtyForClean);

      // Write cleaned script to os.tmpdir() to verify file round-trip without touching projects/
      const tmpCleanedFile = path.join(tmpRoot, 'cleaned_script.txt');
      await fsp.writeFile(tmpCleanedFile, cleaned, 'utf-8');
      const reloaded = await fsp.readFile(tmpCleanedFile, 'utf-8');

      const postHealth = analyzeScriptHealth(reloaded);
      assert.equal(
        postHealth.totalTtsIssueCount,
        0,
        `Cleaned script must have 0 TTS issues, got: ${JSON.stringify(postHealth.ttsIssues)}`
      );
      assert.equal(postHealth.chapterCount, 2, 'Both chapter headings must survive TTS cleaning');
      assert.ok(reloaded.includes('BÖLÜM 1: Ugarit Tabletlerinin Keşfi'), 'Chapter 1 heading must be cleanly preserved');
      assert.ok(reloaded.includes('BÖLÜM 2: Tapınak Arşivleri'), 'Chapter 2 heading must be cleanly preserved');
      assert.ok(reloaded.includes('(M.Ö. 1400)'), 'Normal historical date parentheses must be preserved');
      assert.ok(reloaded.includes('Suriye kıyısında'), 'Normal prose inside stripped bold must be preserved');
      assert.equal(reloaded.includes('[Müzik yükselir]'), false);
      assert.equal(reloaded.includes('(dramatik duraklama)'), false);
      assert.equal(reloaded.includes('[1]'), false);
      assert.equal(reloaded.includes('https://'), false);

      // Verify backward-compatible chapter parser in server.ts recognizes v4.3-A BÖLÜM headings!
      const parsedFromServer = parseTtsCleanedChapterHeadings(reloaded);
      assert.equal(parsedFromServer.length, 2);
      assert.equal(parsedFromServer[0], 'Ugarit Tabletlerinin Keşfi');
      assert.equal(parsedFromServer[1], 'Tapınak Arşivleri');

      console.log(
        '✅ Test 4 PASSED: cleanScriptForTts tüm TTS engellerini temizledi; BÖLÜM başlıklarını, (M.Ö. 1400) tarihini ve düz metni korudu'
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 5: allowFlashFallback: false kalkanı & yasaklı Flash model yasağı + mock üretim
    // =========================================================================
    {
      const architectSource = await fsp.readFile(path.join(__dirname, 'scriptArchitect.ts'), 'utf-8');
      assert.equal(SCRIPT_ALLOW_FLASH_FALLBACK, false);
      assert.ok(
        /allowFlashFallback\s*:\s*false/.test(architectSource),
        'scriptArchitect.ts must explicitly enforce allowFlashFallback: false'
      );

      // Construct forbidden model names dynamically so test file itself never breaks grep audits
      const forbidden1 = ['gemini', '3.1', 'flash', 'lite'].join('-');
      const forbidden2 = ['gemini', '3.8', 'flash'].join('-');
      assert.equal(
        architectSource.toLowerCase().includes(forbidden1),
        false,
        `scriptArchitect.ts must NEVER reference ${forbidden1}`
      );
      assert.equal(
        architectSource.toLowerCase().includes(forbidden2),
        false,
        `scriptArchitect.ts must NEVER reference ${forbidden2}`
      );

      // Mock success path (0 live LLM calls)
      let capturedCall: ScriptArchitectLlmCallParams | null = null;
      const mockSuccess = await generateScriptWithArchitect({
        input: {
          topic: 'Antik İpek Yolu nasıl kuruldu?',
          targetWords: 2500,
          tone: 'history_myth',
        },
        llmInvoker: async (callParams) => {
          capturedCall = callParams;
          return {
            modelUsed: 'gemini-4-hydrogen',
            text: [
              'M.Ö. 138 yılında Çin imparatoru genç bir elçiyi batının bilinmeyen bozkırlarına gönderdi. On üç yıl boyunca tutsak kalan bu adam geri döndüğünde yanında altın değil, Akdeniz dünyasına açılan ilk ticaret haritası vardı. Bir avuç ipek topunun kıtaları nasıl birbirine bağladığını hiç düşündünüz mü? Cevap, Çangan sarayındaki gizli bir sefer emrinde saklıydı.',
              '',
              'BÖLÜM 1: Çangan Sarayından Bozkıra',
              'Han Hanedanı saray kayıtları, batı geçitlerinin yalnızca ipek değil at, cam ve kâğıt taşıyan kervanlarla canlandığını belgeler.',
            ].join('\n'),
          };
        },
      });

      assert.ok(capturedCall !== null, 'llmInvoker must be called');
      const verifiedCall = capturedCall as ScriptArchitectLlmCallParams;
      assert.equal(verifiedCall.allowFlashFallback, false);
      assert.equal(verifiedCall.hydrogenTimeoutMs, SCRIPT_HYDROGEN_TIMEOUT_MS);
      assert.equal(verifiedCall.colabTimeoutMs, SCRIPT_COLAB_TIMEOUT_MS);
      assert.equal(mockSuccess.modelUsed, 'gemini-4-hydrogen');
      assert.equal(mockSuccess.health.chapterCount, 1);
      assert.equal(mockSuccess.health.totalTtsIssueCount, 0);

      // Mock failure path (FLASH_APPROVAL_REQUIRED -> clear Turkish error with Neon High suggestion)
      await assert.rejects(
        () =>
          generateScriptWithArchitect({
            input: { topic: 'Test konusu', targetWords: 2000 },
            llmInvoker: async (p) => {
              assert.equal(p.allowFlashFallback, false);
              const err = new Error(
                'Hem Gemini Hydrogen hem Colab şu an meşgul.'
              ) as Error & { code?: string };
              err.code = 'FLASH_APPROVAL_REQUIRED';
              throw err;
            },
          }),
        (err: Error & { code?: string }) => {
          assert.equal(err.code, 'FLASH_APPROVAL_REQUIRED');
          assert.ok(
            err.message.includes('Neon High İçin Prompt Kopyala'),
            'Error message must suggest Neon High prompt copy option'
          );
          return true;
        }
      );

      console.log(
        '✅ Test 5 PASSED: allowFlashFallback: false kalkanı, yasaklı Flash modeli sıfır referans ve mock üretim/hata önerisi doğrulandı'
      );
      passed += 1;
    }

    console.log(`\n🎉 TÜM v4.3-A TESTLERİ BAŞARIYLA GEÇTİ (${passed}/5) — 0 canlı LLM çağrısı.`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    assert.equal(
      fs.existsSync(tmpRoot),
      false,
      'Temporary test root must be completely deleted in finally'
    );
  }
}

main().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
