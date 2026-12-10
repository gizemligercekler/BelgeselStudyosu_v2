/**
 * v4.4-B Isolated Test Suite — YouTube Packager (Saygılı Merak · 0 Hashtag · 5–7 Kaynak)
 * + Evrensel Belgesel Müziği Harness'ı (08_music_director.md) + 8-Harness Uyumu
 * (`os.tmpdir()` ONLY, 0 live LLM calls, full cleanup in `finally`)
 *
 * Run: npx tsx server/test_v44b_packager_music.ts (inside belgeselci/)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getHarnessStats, loadHarness } from './harnessLoader.ts';
import { buildYoutubePackagerPrompt } from './youtubePackager.ts';
import {
  buildMusicDirectorPrompt,
  generateMusicPromptWithAi,
  MUSIC_DIRECTOR_ALLOW_FLASH_FALLBACK,
  type MusicDirectorLlmCallParams,
} from './musicDirector.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function main() {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v44b_test_'));
  let passed = 0;

  try {
    // =========================================================================
    // TEST 1: 06_youtube_packager.md v4.4-B kuralları & token bütçesi (~800-1000)
    // =========================================================================
    {
      const h06 = loadHarness('youtube_packager');
      const stats = getHarnessStats();
      const s06 = stats.harnesses.find((h) => h.id === 'youtube_packager');
      assert.ok(s06, '06_youtube_packager.md must be registered in getHarnessStats()');
      assert.ok(
        s06.estimatedTokens >= 800 && s06.estimatedTokens <= 1000,
        `Expected 06_youtube_packager.md tokens in [800, 1000], got ${s06.estimatedTokens}`
      );

      // 0 Hashtag rule
      assert.match(h06, /0\s+Hashtag/i, 'Must enforce 0 Hashtag rule');
      assert.match(h06, /ASLA\s+`?#hashtag`?/i, 'Must explicitly forbid #hashtag in description');

      // Compact description structure: 2-3 intro sentences, 00:00 chapters, 5-7 sources, 2-line legal/AI note
      assert.ok(h06.includes('2–3 Cümle') || h06.includes('2–3 cümle'), 'Must cap intro to 2-3 sentences');
      assert.ok(h06.includes('00:00'), 'Must preserve 00:00 chapter timestamps');
      assert.ok(h06.includes('5–7'), 'Must cap academic/historical sources to 5-7 in one block');
      assert.match(h06, /Yasal\s*&\s*YZ\s*Şeffaflık\s*Notu/i, 'Must include compact 2-line legal & AI note');

      // Respect & Curiosity Golden Line (Demonetization & Policy Shield)
      assert.ok(h06.includes('Saygı & Merak Altın Çizgisi'), 'Must define Respect & Curiosity golden line');
      assert.ok(h06.includes('Demonetizasyon'), 'Must mention demonetization/policy shield');
      assert.match(h06, /aşağılayan|karikatürize|hakaret/i, 'Must explicitly forbid insulting/caricaturing sacred beliefs');
      assert.match(h06, /tarihsel çelişki/i, 'Must ground CTR in historical contradiction');
      assert.match(h06, /arkeolojik keşif/i, 'Must ground CTR in archaeological discovery / evidence');

      // Clean Nano Banana 3 16:9 thumbnail prompt + font style & exact placement
      assert.ok(h06.includes('Nano Banana 3'), 'Must target Nano Banana 3');
      assert.match(h06, /Kalabalık nesne yığını/i, 'Must forbid cluttered object piles');
      assert.match(h06, /Font Stili/i, 'Must require font style specification');
      assert.match(h06, /yerleştirme konumu/i, 'Must require exact on-screen placement description');

      // Verify compiled packager prompt also carries v4.4-B rules with 0 leftover placeholders
      const compiledYt = buildYoutubePackagerPrompt({
        projectTitle: 'Göbeklitepe: İbadethanelerden Önceki Taş Çemberler',
        scenes: [
          { durationSec: 20, text: 'Henüz çanak çömlek yokken bu devasa T sütunları kim dikti?' },
          { durationSec: 40, text: 'Şanlıurfa tepesindeki arkeolojik kazılar bildiğimiz kronolojiyi değiştirdi.' },
        ],
      });
      assert.equal(/\{\{[A-Z0-9_]+\}\}/.test(compiledYt.prompt), false);
      assert.ok(compiledYt.prompt.includes('0 HASHTAG'));
      assert.ok(compiledYt.prompt.includes('5–7'));

      console.log(
        `✅ Test 1 PASSED: 06_youtube_packager.md v4.4-B (~${s06.estimatedTokens} token · 0 Hashtag · 5–7 Kaynak · Saygı & Merak Kalkanı · Sade NB3 Thumbnail)`
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 2: 08_music_director.md yükleme, token bütçesi (~500-650) & 8'li harness envanteri
    // =========================================================================
    {
      const h08 = loadHarness('music_director');
      assert.ok(h08.length > 0, '08_music_director.md must load non-empty');

      const stats = getHarnessStats();
      assert.equal(stats.harnesses.length, 8, 'Expected all 8 registered harnesses (01..08)');
      const s08 = stats.harnesses.find((h) => h.id === 'music_director');
      assert.ok(s08, 'music_director must be registered in getHarnessStats()');
      assert.equal(s08.file, '08_music_director.md');
      assert.ok(
        s08.estimatedTokens >= 500 && s08.estimatedTokens <= 650,
        `Expected 08_music_director.md tokens in [500, 650], got ${s08.estimatedTokens}`
      );

      // Verify core requirements in 08_music_director.md
      assert.ok(h08.includes('Lyria') && h08.includes('Suno') && h08.includes('Udio'));
      assert.ok(h08.includes('200Hz–4kHz'));
      assert.ok(h08.includes('-24 dB'));
      assert.ok(h08.includes('Chapter Swell (+5 dB)'));
      assert.ok(h08.includes('strictly instrumental, no lyrics, no lead vocals'));
      assert.ok(h08.includes('TEMA 1: ANA ATMOSFERİK TEMA'));
      assert.ok(h08.includes('TEMA 2: GERİLİM / KEŞİF TEMASI'));
      assert.match(h08, /Mezopotamya/i);
      assert.match(h08, /Mezoamerika/i);
      assert.match(h08, /analog synth/i);

      // Verify isolated os.tmpdir() loading
      const tmpHarnessDir = path.join(tmpRoot, 'harnesses_copy');
      await fsp.mkdir(tmpHarnessDir, { recursive: true });
      await fsp.writeFile(path.join(tmpHarnessDir, '08_music_director.md'), h08, 'utf-8');
      const fromTmp = loadHarness('music_director', undefined, { baseDir: tmpHarnessDir });
      assert.equal(fromTmp, h08);

      console.log(
        `✅ Test 2 PASSED: 08_music_director.md (${s08.chars} krk · ~${s08.estimatedTokens} token) & 8/8 harness envanteri doğrulandı (toplam ~${stats.totalEstimatedTokens} token)`
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 3: buildMusicDirectorPrompt 0-placeholder (çok-türlü) + mocked LLM allowFlashFallback: false
    // =========================================================================
    {
      const tmpHarnessDir = path.join(tmpRoot, 'harnesses_music');
      await fsp.mkdir(tmpHarnessDir, { recursive: true });
      await fsp.writeFile(
        path.join(tmpHarnessDir, '08_music_director.md'),
        loadHarness('music_director'),
        'utf-8'
      );

      // Genre A: Ancient History / Mythology
      const compiledAncient = buildMusicDirectorPrompt(
        {
          projectTitle: 'Ugarit Tabletleri ve Kayıp Kenan Panteonu',
          eraEthnicityNote: 'Antik Kenan & Doğu Akdeniz · M.Ö. 1400 · lir, ney, bendir, derin çello',
          chapterTitles: ['BÖLÜM 1: Yanmış Kütüphane', 'BÖLÜM 2: Fırtına Tanrısı Ba\'al'],
          eraAnchor: {
            era: 'Geç Bronz Çağı',
            timeRange: 'M.Ö. 1450–1180',
            geography: 'Levant / Ugarit',
          },
        },
        { harnessesDir: tmpHarnessDir }
      );
      assert.equal(
        /\{\{[A-Z0-9_]+\}\}/.test(compiledAncient.prompt),
        false,
        'Compiled music prompt must have ZERO leftover {{PLACEHOLDER}} tokens'
      );
      assert.ok(compiledAncient.prompt.includes('Ugarit Tabletleri'));
      assert.ok(compiledAncient.prompt.includes('Antik Kenan'));
      assert.ok(compiledAncient.prompt.includes('Geç Bronz Çağı'));
      assert.ok(compiledAncient.prompt.includes('BÖLÜM 1: Yanmış Kütüphane'));

      // Genre B: Modern Science / Space (universal, zero hardcoded era!)
      const compiledSci = buildMusicDirectorPrompt(
        {
          projectTitle: 'James Webb Uzay Teleskobu: İlk Galaksilerin Işığı',
          eraEthnicityNote: 'Modern Astrofizik · Uzay · analog synth pad, minimal piyano',
        },
        { harnessesDir: tmpHarnessDir }
      );
      assert.equal(/\{\{[A-Z0-9_]+\}\}/.test(compiledSci.prompt), false);
      assert.ok(compiledSci.prompt.includes('James Webb Uzay Teleskobu'));
      assert.ok(compiledSci.prompt.includes('analog synth pad'));

      // Mocked in-studio generation (0 live LLM calls) verifying strict allowFlashFallback: false
      let capturedCall: MusicDirectorLlmCallParams | null = null;
      const genResult = await generateMusicPromptWithAi({
        input: {
          projectTitle: 'James Webb Uzay Teleskobu',
          eraEthnicityNote: 'Uzay / Bilim',
        },
        harnessesDir: tmpHarnessDir,
        llmInvoker: async (params) => {
          capturedCall = params;
          return {
            text: '```markdown\n### TEMA 1: ANA ATMOSFERİK TEMA\nWarm analog synth pads, minimal felt piano, 66 BPM, strictly instrumental, no lyrics, no lead vocals.\n```',
            modelUsed: 'gemini-4-hydrogen',
          };
        },
      });

      assert.ok(capturedCall !== null);
      assert.equal((capturedCall as MusicDirectorLlmCallParams).allowFlashFallback, false);
      assert.equal(genResult.modelUsed, 'gemini-4-hydrogen');
      assert.ok(genResult.musicPromptText.startsWith('### TEMA 1: ANA ATMOSFERİK TEMA'));

      console.log(
        '✅ Test 3 PASSED: buildMusicDirectorPrompt 0-placeholder (çok-türlü) & mocked LLM allowFlashFallback: false doğrulandı'
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 4: Statik güvenlik & Flash yasağı denetimi (musicDirector.ts, server.ts, Step3Export.tsx)
    // =========================================================================
    {
      assert.equal(MUSIC_DIRECTOR_ALLOW_FLASH_FALLBACK, false);

      const musicSrc = fs.readFileSync(path.join(__dirname, 'musicDirector.ts'), 'utf-8');
      assert.ok(musicSrc.includes('MUSIC_DIRECTOR_ALLOW_FLASH_FALLBACK = false as const'));
      assert.equal(
        /gemini-3\.1-flash-lite|gemini-3\.8-flash/i.test(musicSrc),
        false,
        'musicDirector.ts must contain ZERO references to forbidden Flash models'
      );

      const serverSrc = fs.readFileSync(path.resolve(__dirname, '..', 'server.ts'), 'utf-8');
      assert.ok(serverSrc.includes("app.post('/api/music/prompt'"), 'server.ts must register POST /api/music/prompt');
      assert.ok(serverSrc.includes("app.post('/api/music/generate'"), 'server.ts must register POST /api/music/generate');
      assert.ok(
        serverSrc.includes('allowFlashFallback: MUSIC_DIRECTOR_ALLOW_FLASH_FALLBACK'),
        'POST /api/music/generate must enforce MUSIC_DIRECTOR_ALLOW_FLASH_FALLBACK (false) on server'
      );

      const step3Src = fs.readFileSync(
        path.resolve(__dirname, '..', 'src', 'components', 'Step3Export.tsx'),
        'utf-8'
      );
      assert.ok(step3Src.includes('Müzik Promptu'), 'Step3Export.tsx Card 2 must include compact Müzik Promptu button');
      assert.ok(
        step3Src.includes('Neon High İçin Müzik Promptu Kopyala (0 Kota)'),
        'Music modal must include 0-quota Neon High copy button'
      );
      assert.ok(
        step3Src.includes('Stüdyo İçi Üret'),
        'Music modal must include optional in-studio generate button'
      );

      console.log(
        '✅ Test 4 PASSED: Statik güvenlik denetimi (allowFlashFallback: false, 0 Flash referansı, API & minimalist Kart 2 UI) doğrulandı'
      );
      passed += 1;
    }

    console.log(`\n🎉 TÜM v4.4-B PAKETLEME & MÜZİK İZOLE TESTLERİ BAŞARILI (${passed}/4)`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ v4.4-B test failed:', err);
  process.exit(1);
});
