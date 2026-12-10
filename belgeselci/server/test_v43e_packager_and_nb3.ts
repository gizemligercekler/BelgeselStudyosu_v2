/**
 * v4.3-E Isolated Test Suite — YouTube Yayın & CTR Paketleme Mimarı + Harness Optimizasyonu + AIStudioBot Nano Banana 3
 * (`os.tmpdir()` ONLY, 0 live LLM calls, full cleanup in `finally`)
 *
 * Run: npx tsx server/test_v43e_packager_and_nb3.ts (inside belgeselci/)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getHarnessStats, loadHarness } from './harnessLoader.ts';
import {
  buildYoutubePackagerPrompt,
  computeYoutubeChapters,
  formatYoutubeTimestamp,
  generateYoutubePackageWithAi,
  YOUTUBE_PACKAGER_ALLOW_FLASH_FALLBACK,
  type YoutubePackagerLlmCallParams,
  type YoutubePackagerSceneInput,
} from './youtubePackager.ts';
import {
  interpretDirectorCommand,
  parseDirectorCommandLocal,
  sanitizeDirectorActions,
} from './directorAssistant.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');

async function main() {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v43e_packager_test_'));
  let passed = 0;

  try {
    // =========================================================================
    // TEST 1: computeYoutubeChapters — start & after_hook + chapterPauseSec=3
    //         0.0000s parity + <1h (MM:SS) & >1h (H:MM:SS) + mandatory 00:00
    // =========================================================================
    {
      // 4 scenes: Cold Open (0..20s), Ch1 (20..60s), Ch2 (60..120s), Ch3 (120..200s)
      const shortScenes: YoutubePackagerSceneInput[] = [
        { id: 's1', startSec: 0, endSec: 20, durationSec: 20, text: 'İlk şok kanca cümlesi.' },
        { id: 's2', startSec: 20, endSec: 60, durationSec: 40, text: 'Bölüm 1 anlatımı.' },
        { id: 's3', startSec: 60, endSec: 120, durationSec: 60, text: 'Bölüm 2 anlatımı.' },
        { id: 's4', startSec: 120, endSec: 200, durationSec: 80, text: 'Bölüm 3 anlatımı.' },
      ];
      const shortChapterTitles = [
        { id: 'c1', title: 'BÖLÜM 1: Kayıp Başlangıç', startSec: 20 },
        { id: 'c2', title: 'BÖLÜM 2: Yeraltı Kanıtları', startSec: 60 },
        { id: 'c3', title: 'BÖLÜM 3: Paradigma Kırılması', startSec: 120 },
      ];

      // 1A) introPlacement = 'start', introDurationSec = 8, chapterPauseSec = 3
      const resStart = computeYoutubeChapters(shortScenes, {
        introEnabled: true,
        introPlacement: 'start',
        introDurationSec: 8,
        chapterPauseSec: 3,
        chapterTitles: shortChapterTitles,
      });

      assert.equal(resStart.effectiveIntroPlacement, 'start');
      assert.equal(resStart.chapters[0].timestamp, '00:00');
      assert.equal(resStart.chapters[0].globalStartSec, 0);
      // Ch1 (orig 20s) + 8s intro (no pause on chapter index 0) = 28.0000s (00:28)
      assert.equal(resStart.chapters[1].globalStartSec, 28);
      assert.equal(resStart.chapters[1].timestamp, '00:28');
      // Ch2 (orig 60s): pause event starts at 60 + 8 = 68.0000s (01:08), adds +3s for subsequent scenes
      assert.equal(resStart.chapters[2].globalStartSec, 68);
      assert.equal(resStart.chapters[2].timestamp, '01:08');
      // Ch3 (orig 120s): pause event starts at 120 + 8 + 3 = 131.0000s (02:11), adds +3s
      assert.equal(resStart.chapters[3].globalStartSec, 131);
      assert.equal(resStart.chapters[3].timestamp, '02:11');
      // Total final duration = 200 + 8 (intro) + 3 (ch2) + 3 (ch3) = 214.0000s
      assert.equal(resStart.totalFinalDurationSec, 214);
      assert.equal(resStart.hasHoursFormat, false);

      // 1B) introPlacement = 'after_hook', introDurationSec = 8, chapterPauseSec = 3
      // Scene 0 ends at 20.0s (>= 14.0s rule -> hookEndOrigSec = 20.0)
      const resAfterHook = computeYoutubeChapters(shortScenes, {
        introEnabled: true,
        introPlacement: 'after_hook',
        introDurationSec: 8,
        chapterPauseSec: 3,
        chapterTitles: shortChapterTitles,
      });

      assert.equal(resAfterHook.effectiveIntroPlacement, 'after_hook');
      assert.equal(resAfterHook.hookEndOrigSec, 20);
      assert.equal(resAfterHook.chapters[0].timestamp, '00:00');
      assert.ok(resAfterHook.chapters[0].isColdOpen);
      // Ch1 at orig 20s >= intro.orig_t (20s) -> plays right after intro: 20 + 8 = 28.0000s (00:28)
      assert.equal(resAfterHook.chapters[1].globalStartSec, 28);
      assert.equal(resAfterHook.chapters[1].timestamp, '00:28');
      // Ch2 at orig 60s -> 60 + 8 = 68.0000s (01:08)
      assert.equal(resAfterHook.chapters[2].globalStartSec, 68);
      assert.equal(resAfterHook.chapters[2].timestamp, '01:08');
      // Ch3 at orig 120s -> 120 + 8 + 3 = 131.0000s (02:11)
      assert.equal(resAfterHook.chapters[3].globalStartSec, 131);
      assert.equal(resAfterHook.chapters[3].timestamp, '02:11');
      assert.equal(resAfterHook.totalFinalDurationSec, 214);

      // 1C) Verify after_hook vs start difference when a chapter starts at tOrig = 0 (before hookEnd)
      const earlyChapterScenes: YoutubePackagerSceneInput[] = [
        { id: 'e1', durationSec: 18, text: 'Açılış sahnesi.' },
        { id: 'e2', durationSec: 42, text: 'Devam sahnesi.' },
        { id: 'e3', durationSec: 60, text: 'İkinci bölüm.' },
      ];
      const earlyChapters = [
        { title: 'BÖLÜM 1: İlk Temas', startSec: 0 },
        { title: 'BÖLÜM 2: Derin Kazı', startSec: 60 },
      ];
      const startEarly = computeYoutubeChapters(earlyChapterScenes, {
        introEnabled: true,
        introPlacement: 'start',
        introDurationSec: 7,
        chapterPauseSec: 3,
        chapterTitles: earlyChapters,
      });
      const hookEarly = computeYoutubeChapters(earlyChapterScenes, {
        introEnabled: true,
        introPlacement: 'after_hook',
        introDurationSec: 7,
        chapterPauseSec: 3,
        chapterTitles: earlyChapters,
      });
      // In start mode: 00:00 Giriş, 00:07 BÖLÜM 1, 01:07 BÖLÜM 2
      assert.equal(startEarly.chapters[0].timestamp, '00:00');
      assert.equal(startEarly.chapters[1].timestamp, '00:07');
      assert.equal(startEarly.chapters[2].timestamp, '01:07');
      // In after_hook mode: 00:00 BÖLÜM 1 (plays before intro at 18s), 01:07 BÖLÜM 2 (after 7s intro)
      assert.equal(hookEarly.chapters[0].timestamp, '00:00');
      assert.equal(hookEarly.chapters[0].title, 'BÖLÜM 1: İlk Temas');
      assert.equal(hookEarly.chapters[1].timestamp, '01:07');

      // 1D) > 1 hour documentary (H:MM:SS formatting + mandatory 00:00 first line)
      const longScenes: YoutubePackagerSceneInput[] = [
        { id: 'l1', durationSec: 25, text: 'Cold open kanca.' },
        { id: 'l2', durationSec: 1775, text: 'İlk yarım saat.' },
        { id: 'l3', durationSec: 1800, text: 'İkinci yarım saat.' },
        { id: 'l4', durationSec: 900, text: 'Bir saati aşan final.' },
      ];
      const longChapters = [
        { title: 'BÖLÜM 1: Kökenler', startSec: 25 },
        { title: 'BÖLÜM 2: Kırılma Çağı', startSec: 1800 },
        { title: 'BÖLÜM 3: Modern Miras', startSec: 3600 },
      ];
      const resLong = computeYoutubeChapters(longScenes, {
        introEnabled: true,
        introPlacement: 'after_hook',
        introDurationSec: 8,
        chapterPauseSec: 3,
        chapterTitles: longChapters,
      });
      assert.equal(resLong.hasHoursFormat, true);
      assert.equal(resLong.chapters[0].timestamp, '00:00');
      assert.equal(resLong.chapters[1].timestamp, '00:33'); // 25 + 8 = 33s
      assert.equal(resLong.chapters[2].timestamp, '30:08'); // 1800 + 8 = 1808s = 30:08
      // Ch3 at orig 3600s: +8s intro +3s ch2 pause = 3611s = 1:00:11
      assert.equal(resLong.chapters[3].globalStartSec, 3611);
      assert.equal(resLong.chapters[3].timestamp, '1:00:11');
      assert.equal(formatYoutubeTimestamp(3665), '1:01:05');
      assert.equal(formatYoutubeTimestamp(0), '00:00');

      console.log(
        `✅ Test 1 PASSED: computeYoutubeChapters 0.0000s kaydırma (start/after_hook, +3s nefes, <1s MM:SS & >1s H:MM:SS)`
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 2: 06_youtube_packager.md yükleme, token bütçesi & buildYoutubePackagerPrompt
    // =========================================================================
    {
      const harnessText = loadHarness('youtube_packager');
      assert.ok(harnessText.length > 0, '06_youtube_packager.md must load non-empty');

      const stats = getHarnessStats();
      const entry = stats.harnesses.find((h) => h.id === 'youtube_packager');
      assert.ok(entry, 'getHarnessStats() must register youtube_packager');
      assert.equal(entry.file, '06_youtube_packager.md');
      assert.ok(
        entry.estimatedTokens >= 750 && entry.estimatedTokens <= 1050,
        `Expected 06_youtube_packager.md estimated tokens in [750, 1050], got ${entry.estimatedTokens}`
      );

      // Verify core requirements in 06_youtube_packager.md
      assert.ok(harnessText.includes('Merak Boşluğu'));
      assert.ok(harnessText.includes('Paradigma Kırıcı'));
      assert.ok(harnessText.includes('Sarsıcı Soru'));
      assert.ok(harnessText.includes('50–65'));
      assert.ok(harnessText.includes('Nano Banana 3'));
      assert.ok(harnessText.includes('gemini-nano-banana-3'));
      assert.ok(harnessText.includes('2–3 Kelime') || harnessText.includes('2–3 kelimelik'));
      assert.ok(harnessText.includes('15'));
      assert.ok(harnessText.includes('Değiştirilmiş veya sentetik içerik'));

      // Verify isolated os.tmpdir() loading
      const tmpHarnessDir = path.join(tmpRoot, 'harnesses_copy');
      await fsp.mkdir(tmpHarnessDir, { recursive: true });
      await fsp.writeFile(path.join(tmpHarnessDir, '06_youtube_packager.md'), harnessText, 'utf-8');
      const fromTmp = loadHarness('youtube_packager', undefined, { baseDir: tmpHarnessDir });
      assert.equal(fromTmp, harnessText);

      // Build zero-quota Neon High Master Prompt
      const compiled = buildYoutubePackagerPrompt(
        {
          projectTitle: 'Kayıp Bronz Çağı Çöküşü — M.Ö. 1177',
          scenes: [
            { durationSec: 20, text: 'Bir kuşak içinde Akdeniz imparatorlukları neden aynı anda sustu?' },
            { durationSec: 40, text: 'Ugarit kil tabletlerindeki son imdat mektubu.' },
            { durationSec: 60, text: 'Deniz Kavimleri ve iklim krizinin kesişimi.' },
          ],
          chapterOptions: {
            introEnabled: true,
            introPlacement: 'after_hook',
            introDurationSec: 8,
            chapterPauseSec: 3,
            chapterTitles: [
              { title: 'BÖLÜM 1: Yanmış Tabletler', startSec: 20 },
              { title: 'BÖLÜM 2: Zincirleme Çöküş', startSec: 60 },
            ],
          },
          focusNote: 'Deniz Kavimleri gizemini ve Ugarit fırınındaki son mektubu vurgula.',
        },
        { harnessesDir: tmpHarnessDir }
      );

      assert.equal(
        /\{\{[A-Z0-9_]+\}\}/.test(compiled.prompt),
        false,
        'Compiled YouTube packager prompt must have ZERO leftover {{PLACEHOLDER}} tokens'
      );
      assert.ok(compiled.prompt.includes('Kayıp Bronz Çağı Çöküşü'));
      assert.ok(compiled.prompt.includes('Nano Banana 3'));
      assert.ok(compiled.prompt.includes('00:00 Cold Open / Giriş'));
      assert.ok(compiled.prompt.includes('00:28 BÖLÜM 1: Yanmış Tabletler'));
      assert.ok(compiled.prompt.includes('01:08 BÖLÜM 2: Zincirleme Çöküş'));
      assert.ok(compiled.prompt.includes('Ugarit fırınındaki son mektubu'));

      // Verify generateYoutubePackageWithAi passes strict allowFlashFallback: false (0 live calls!)
      let capturedCall: YoutubePackagerLlmCallParams | null = null;
      const genResult = await generateYoutubePackageWithAi({
        input: {
          projectTitle: 'Kuantum Dolanıklık Deneyi',
          scenes: [{ durationSec: 20, text: 'İki parçacık ışık hızından hızlı haberleşebilir mi?' }],
        },
        harnessesDir: tmpHarnessDir,
        llmInvoker: async (params) => {
          capturedCall = params;
          return {
            text: '```markdown\n### 1) 5 YÜKSEK-CTR BAŞLIK\n1. Einstein Neden Yanıldı?\n```',
            modelUsed: 'gemini-4-hydrogen',
          };
        },
      });
      assert.ok(capturedCall !== null);
      assert.equal((capturedCall as YoutubePackagerLlmCallParams).allowFlashFallback, false);
      assert.equal(genResult.modelUsed, 'gemini-4-hydrogen');
      assert.ok(genResult.packageText.startsWith('### 1) 5 YÜKSEK-CTR BAŞLIK'));

      console.log(
        `✅ Test 2 PASSED: 06_youtube_packager.md (${entry.chars} krk · ~${entry.estimatedTokens} token), 0 placeholder & Nano Banana 3 doğrulandı`
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 3: Tüm 01..06 harness toplam token raporu & temel kuralların korunumu
    // =========================================================================
    {
      const stats = getHarnessStats();
      assert.ok(stats.harnesses.length >= 6, 'All 6 core harnesses (01..06) must be registered');

      const h01 = loadHarness('era_anchor');
      const h02 = loadHarness('scene_planner');
      const h03 = loadHarness('curator', { MIN_SCORE: '7' });
      const h04 = loadHarness('qa_auditor');
      const h05 = loadHarness('script_architect');
      const h06 = loadHarness('youtube_packager');

      // 01
      assert.ok(h01.includes('timelineEras'));
      assert.ok(h01.includes('forbiddenAnachronisms'));
      // 02
      assert.match(h02, /Düz 2D Çıkartma Yasağı/i);
      assert.match(h02, /cv5-stage/i);
      assert.match(h02, /cv5-safe-area/i);
      // 03
      assert.ok(h03.includes('7/10'), '03_curator.md must preserve {{MIN_SCORE}} template variable');
      assert.ok(h03.includes('Nano Banana 3'), '03_curator.md must reference Nano Banana 3');
      // 04
      for (const reqKey of [
        'Çok-Dönemli Doğrulama',
        'İnfografik & Belgesel HUD Muafiyeti',
        'İBADETHANELERİN',
        'Kesik Anlatım Muafiyeti',
        '3 en kritik benzersiz bulgu',
        'Sinema v5',
        'Düz 2D Çıkartma',
      ]) {
        assert.ok(h04.includes(reqKey), `04_qa_auditor.md missing required key: ${reqKey}`);
      }
      // 05
      const h05Stats = stats.harnesses.find((h) => h.id === 'script_architect')!;
      assert.ok(h05Stats.estimatedTokens >= 1300 && h05Stats.estimatedTokens <= 1600);
      for (const reqKey of [
        'Cold Open',
        'BÖLÜM 1:',
        'tarihin tozlu sayfaları',
        '3 Sessiz Eleştiri Turu',
        'İsim & Tarih Diyeti',
        '3–8 kelimelik',
        'İnsani Bağ & Duyusal Sahneleme',
        'Çok Katmanlı İnsani Final',
        'Sıfır Uydurma Sigortası',
      ]) {
        assert.ok(h05.includes(reqKey), `05_script_architect.md missing required key: ${reqKey}`);
      }
      // 06
      assert.ok(h06.includes('Nano Banana 3'));
      assert.ok(h06.includes('Değiştirilmiş veya sentetik içerik'));

      const reportLine = stats.harnesses
        .map((h) => `${h.file}=${h.estimatedTokens}t`)
        .join(', ');
      console.log(
        `✅ Test 3 PASSED: 6/6 harness doğrulandı | Toplam: ${stats.totalChars} krk (~${stats.totalEstimatedTokens} token) [${reportLine}]`
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 4: AIStudioBot/ Nano Banana 3 öncelik & NB 2.1 / gemini.google.com yedek zinciri
    // =========================================================================
    {
      const botDir = path.join(WORKSPACE_ROOT, 'AIStudioBot');
      const configPy = fs.readFileSync(path.join(botDir, 'config.py'), 'utf-8');
      const policyPy = fs.readFileSync(path.join(botDir, 'fallback_policy.py'), 'utf-8');
      const driverPy = fs.readFileSync(path.join(botDir, 'ai_studio_driver.py'), 'utf-8');
      const botPy = fs.readFileSync(path.join(botDir, 'bot.py'), 'utf-8');

      // Priority order in config.py: Nano Banana 3 before Nano Banana 2.1
      assert.ok(configPy.includes('AI_STUDIO_PRIMARY_MODEL = "Nano Banana 3"'));
      assert.ok(configPy.includes('AI_STUDIO_PRIMARY_MODEL_ID = "gemini-nano-banana-3"'));
      assert.ok(configPy.includes('AI_STUDIO_FALLBACK_MODEL = "Nano Banana 2.1"'));
      assert.ok(configPy.includes('GEMINI_WEB_FALLBACK_URL = "https://gemini.google.com/app"'));
      assert.ok(
        configPy.indexOf('Nano Banana 3') < configPy.indexOf('Nano Banana 2.1'),
        'Nano Banana 3 must precede Nano Banana 2.1 in config.py'
      );

      // fallback_policy.py chain & in-AI-Studio fallback transition
      assert.ok(policyPy.includes('AI_STUDIO_PRIMARY_MODEL = "Nano Banana 3"'));
      assert.ok(policyPy.includes('AI_STUDIO_PRIMARY_MODEL_ID = "gemini-nano-banana-3"'));
      assert.ok(policyPy.includes('AI_STUDIO_FALLBACK_MODEL = "Nano Banana 2.1"'));
      assert.ok(policyPy.includes('def aistudio_model_yedegine_gec('));
      assert.ok(policyPy.includes('def gemini_yedegine_gec('));

      // ai_studio_driver.py priority selector & safe NB3 -> NB2.1 fallback
      assert.ok(driverPy.includes('MODEL_ONCELIK_ZINCIRI'));
      assert.ok(driverPy.includes('def hedef_modeli_dogrula_veya_yedekle('));
      assert.ok(driverPy.includes('def yedek_modele_gec('));
      assert.ok(
        driverPy.indexOf('AI_STUDIO_PRIMARY_MODEL') < driverPy.indexOf('AI_STUDIO_FALLBACK_MODEL') ||
          driverPy.indexOf('PRIMARY_MODEL_LABEL') < driverPy.indexOf('FALLBACK_MODEL_LABEL')
      );

      // bot.py starts with AI Studio (Nano Banana 3), tries NB 2.1, then falls back to gemini.google.com
      assert.ok(botPy.includes('"AI Studio (Nano Banana 3)"'));
      assert.ok(botPy.includes('_aistudio_model_yedegine_gec'));
      assert.ok(botPy.includes('_gemini_yedegine_gec'));
      assert.ok(botPy.includes('GeminiDriver.GEMINI_APP_URL'));

      console.log(
        '✅ Test 4 PASSED: AIStudioBot Nano Banana 3 (gemini-nano-banana-3) -> Nano Banana 2.1 -> gemini.google.com/app zinciri doğrulandı'
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 5: Ctrl+K lokal 0-kota çözücü + allowFlashFallback: false güvenlik testi
    // =========================================================================
    {
      let llmCalled = false;
      const fakeInvoker = async () => {
        llmCalled = true;
        return { text: '{"actions":[]}' };
      };

      const r1 = await interpretDirectorCommand({
        command: 'yayın paketini aç',
        llmInvoker: fakeInvoker,
      });
      assert.equal(r1.source, 'local');
      assert.equal(llmCalled, false, '0-quota local resolver must NOT invoke LLM for "yayın paketini aç"');
      assert.deepEqual(r1.actions, [{ type: 'open_modal', value: 'youtube_packager' }]);

      const r2 = await interpretDirectorCommand({
        command: 'thumbnail ve başlık üret',
        llmInvoker: fakeInvoker,
      });
      assert.equal(r2.source, 'local');
      assert.equal(llmCalled, false, '0-quota local resolver must NOT invoke LLM for "thumbnail ve başlık üret"');
      assert.deepEqual(r2.actions, [{ type: 'open_modal', value: 'youtube_packager' }]);

      const r3 = parseDirectorCommandLocal('YouTube paketi aç ve bölüm duraklamasını 3 sn yap');
      assert.equal(r3.source, 'local');
      assert.ok(r3.actions.some((a) => a.type === 'open_modal' && a.value === 'youtube_packager'));
      assert.ok(r3.actions.some((a) => a.type === 'set_chapter_pause' && a.value === 3));

      const sanitized = sanitizeDirectorActions([
        { type: 'open_modal', value: 'youtube_packager' },
        { type: 'open_modal', value: 'unknown_modal' },
      ]);
      assert.deepEqual(sanitized.valid, [{ type: 'open_modal', value: 'youtube_packager' }]);
      assert.equal(sanitized.rejectedCount, 1);

      // Static Flash-ban & allowFlashFallback: false audit on youtubePackager.ts
      assert.equal(YOUTUBE_PACKAGER_ALLOW_FLASH_FALLBACK, false);
      const packagerSrc = fs.readFileSync(path.join(__dirname, 'youtubePackager.ts'), 'utf-8');
      assert.ok(packagerSrc.includes('YOUTUBE_PACKAGER_ALLOW_FLASH_FALLBACK = false as const'));
      assert.equal(
        /gemini-3\.1-flash-lite|gemini-3\.8-flash/i.test(packagerSrc),
        false,
        'youtubePackager.ts must contain ZERO references to forbidden Flash models'
      );

      console.log(
        '✅ Test 5 PASSED: Ctrl+K 0-kota "yayın paketini aç" / "thumbnail ve başlık üret" & allowFlashFallback: false doğrulandı'
      );
      passed += 1;
    }

    console.log(`\n🎉 TÜM v4.3-E İZOLE TESTLERİ BAŞARILI (${passed}/5)`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ v4.3-E test failed:', err);
  process.exit(1);
});
