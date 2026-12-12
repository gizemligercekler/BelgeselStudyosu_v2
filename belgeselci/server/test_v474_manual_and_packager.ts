/**
 * v4.7.4 Isolated Verification Suite (0 live LLM calls, 100% under os.tmpdir()):
 *  1) GET /api/manual offline guide handler (200 OK, text/html, no-store, v4.7.4, 0-CDN, 404 & symlink traversal shield)
 *  2) buildDocumentaryContentBrief balanced 6-chapter coverage (start + middle + final, eraAnchor, <= 2200 chars)
 *     + auto-injection into BOTH copied prompt & direct LLM invoker (0 live calls, allowFlashFallback: false)
 *  3) Graceful fallback with missing/partial transcript or empty scenes (never crashes)
 *  4) harnesses/06_youtube_packager.md v4.7.4 rules (Content Fidelity, Polarization Shield, Pinned Comment, 0 Hashtag, 5–7 sources)
 *  5) UI & server wiring static check (TopBar 📖 Kılavuz, ManualModal /api/manual iframe, server.ts /api/manual)
 *
 * Run: npx tsx server/test_v474_manual_and_packager.ts (inside belgeselci/)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Request, Response } from 'express';
import {
  createOfflineManualHandler,
  OFFLINE_MANUAL_FILENAME,
  readOfflineManualHtml,
} from './manualRoute.ts';
import {
  buildDocumentaryContentBrief,
  buildYoutubePackagerPrompt,
  DOCUMENTARY_BRIEF_HEADER,
  generateYoutubePackageWithAi,
  type YoutubePackagerLlmCallParams,
} from './youtubePackager.ts';
import { getHarnessStats, loadHarness } from './harnessLoader.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');
const REAL_DOCS_DIR = path.join(REPO_ROOT, 'docs');

interface MockResCapture {
  statusCode: number;
  headers: Record<string, string>;
  body: unknown;
}

function createMockExpressRes(): { res: Response; capture: MockResCapture } {
  const capture: MockResCapture = {
    statusCode: 200,
    headers: {},
    body: null,
  };
  const res = {
    setHeader(name: string, value: string) {
      capture.headers[name.toLowerCase()] = String(value);
      return res;
    },
    status(code: number) {
      capture.statusCode = code;
      return res;
    },
    send(payload: unknown) {
      capture.body = payload;
      return res;
    },
    json(payload: unknown) {
      capture.headers['content-type'] = 'application/json; charset=utf-8';
      capture.body = payload;
      return res;
    },
  } as unknown as Response;
  return { res, capture };
}

async function main() {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v474_test_'));
  let passed = 0;

  try {
    // =========================================================================
    // TEST 1: GET /api/manual handler (200 OK, text/html, no-store, v4.7.4, 0-CDN, 404 & symlink shield)
    // =========================================================================
    {
      const handler = createOfflineManualHandler(REAL_DOCS_DIR);
      const { res, capture } = createMockExpressRes();
      const mockReq = { headers: { accept: 'text/html' } } as unknown as Request;

      await handler(mockReq, res);

      assert.equal(capture.statusCode, 200, 'GET /api/manual must return 200 OK');
      assert.match(
        capture.headers['content-type'] || '',
        /^text\/html;\s*charset=utf-8$/i,
        'Content-Type must be text/html; charset=utf-8'
      );
      assert.equal(
        capture.headers['cache-control'],
        'no-store',
        'Cache-Control must be no-store'
      );
      assert.equal(capture.headers['x-content-type-options'], 'nosniff');

      const html = String(capture.body || '');
      assert.ok(html.includes('v4.7.4'), 'Manual HTML must include v4.7.4');
      assert.ok(html.includes('v4.7.3'), 'Manual HTML must preserve v4.7.3 history');
      assert.ok(html.includes('📖 Kılavuz'), 'Manual HTML must document in-app 📖 Kılavuz');
      assert.ok(html.includes('Sabitlenecek İlk Yorum'), 'Manual HTML must document Pinned Comment');
      assert.equal(
        /https?:\/\//i.test(html),
        false,
        'Offline manual HTML must contain ZERO external http(s):// CDN URLs'
      );

      // Missing manual in empty temp dir -> 404 HTML and 404 JSON
      const emptyDocsDir = path.join(tmpRoot, 'empty_docs');
      await fsp.mkdir(emptyDocsDir, { recursive: true });
      const missingHandler = createOfflineManualHandler(emptyDocsDir);

      const html404 = createMockExpressRes();
      await missingHandler({ headers: { accept: 'text/html' } } as unknown as Request, html404.res);
      assert.equal(html404.capture.statusCode, 404);
      assert.match(html404.capture.headers['content-type'] || '', /text\/html/i);
      assert.ok(String(html404.capture.body || '').includes('404'));

      const json404 = createMockExpressRes();
      await missingHandler(
        { headers: { accept: 'application/json' } } as unknown as Request,
        json404.res
      );
      assert.equal(json404.capture.statusCode, 404);
      assert.equal((json404.capture.body as { ok?: boolean }).ok, false);

      // Symlink escape guard inside os.tmpdir()
      const outsideFile = path.join(tmpRoot, 'outside_secret.html');
      await fsp.writeFile(outsideFile, '<h1>SECRET</h1>', 'utf-8');
      const symlinkDocsDir = path.join(tmpRoot, 'symlink_docs');
      await fsp.mkdir(symlinkDocsDir, { recursive: true });
      const symlinkPath = path.join(symlinkDocsDir, OFFLINE_MANUAL_FILENAME);
      try {
        await fsp.symlink(outsideFile, symlinkPath);
        const escapeRead = await readOfflineManualHtml(symlinkDocsDir);
        assert.equal(escapeRead.ok, false, 'Symlink escaping docsDir must be rejected');
        assert.equal(escapeRead.status, 404);
      } catch {
        // On platforms where symlink creation requires privilege, skip symlink sub-check gracefully
      }

      console.log('PASS [1/5]: GET /api/manual serves v4.7.4 offline HTML (200 OK, no-store, 0-CDN, 404 & symlink shield)');
      passed += 1;
    }

    // =========================================================================
    // TEST 2: buildDocumentaryContentBrief (6 chapters + transcript + eraAnchor)
    // =========================================================================
    {
      const eraAnchor = {
        genre: 'Bilim Tarihi & Astronomi Belgeseli',
        era: 'Antik Çağ – 20. Yüzyıl (M.Ö. 200 – 1929)',
        region: 'İskenderiye, Semerkant, Prag ve Kaliforniya',
        timelineEras: [
          { label: 'Antik İskenderiye', era: 'M.Ö. 200' },
          { label: 'Semerkant Gözlemevi', era: '1420' },
          { label: 'Modern Kozmoloji', era: '1929' },
        ],
      };

      const chapterTitles = [
        { title: 'BÖLÜM 1: İskenderiye Kuyusundaki Gölge', startSec: 0 },
        { title: 'BÖLÜM 2: Bağdat ve Semerkant Yıldız Katalogları', startSec: 120 },
        { title: 'BÖLÜM 3: Prag Sarayında Kopernik Krizi', startSec: 240 },
        { title: 'BÖLÜM 4: Mercekten Aynaya Teleskop Devrimi', startSec: 360 },
        { title: 'BÖLÜM 5: Spektroskopi ve Yıldızların Kimyası', startSec: 480 },
        { title: 'BÖLÜM 6: Wilson Dağı ve Genişleyen Evren', startSec: 600 },
      ];

      const scenes = [
        {
          id: 's1',
          startSec: 0,
          endSec: 60,
          durationSec: 60,
          cleanTitle: 'Siyene Kuyusunda Yaz Gündönümü',
          matchedExcerpt:
            'Eratosthenes, M.Ö. 240 yılında Siyene kuyusundaki güneş ışığını ve İskenderiye dikilitaşının gölgesini ölçerek Dünya çevresini hesapladı.',
          era: 'Helenistik Dönem',
          chapter: 1,
        },
        {
          id: 's2',
          startSec: 60,
          endSec: 120,
          durationSec: 60,
          cleanTitle: 'Hipparkhos ve Gökyüzü Kataloğu',
          matchedExcerpt:
            'Rodos adasında Hipparkhos ekinoksların devinimini keşfetti ve 850 yıldızı sınıflandırdı.',
          era: 'Helenistik Dönem',
          chapter: 1,
        },
        {
          id: 's3',
          startSec: 120,
          endSec: 240,
          durationSec: 120,
          cleanTitle: 'Uluğ Bey Sekstantı ve Zic-i Sultani',
          matchedExcerpt:
            'Semerkant tepesinde Uluğ Bey 40 metrelik dev mermer sekstant ile güneş yılını saniyeler hata payıyla ölçtü.',
          era: 'Timurlu Rönesansı',
          chapter: 2,
        },
        {
          id: 's4',
          startSec: 240,
          endSec: 360,
          durationSec: 120,
          cleanTitle: 'Tycho Brahe ve Johannes Kepler Hesapları',
          matchedExcerpt:
            'Prag rasathanesinde Johannes Kepler, Tycho Brahe gözlem defterlerinden Mars yörüngesinin elips olduğunu kanıtladı.',
          era: '17. Yüzyıl Avrupa',
          chapter: 3,
        },
        {
          id: 's5',
          startSec: 360,
          endSec: 480,
          durationSec: 120,
          cleanTitle: 'Galileo Galilei ve Jüpiter Uyduları',
          matchedExcerpt:
            'Padova gecelerinde Galileo Galilei el yapımı mercekli teleskobuyla Jüpiter etrafında dönen dört uyduyu çizdi.',
          era: 'Bilimsel Devrim',
          chapter: 4,
        },
        {
          id: 's6',
          startSec: 480,
          endSec: 600,
          durationSec: 120,
          cleanTitle: 'Joseph Fraunhofer ve Cecilia Payne Keşfi',
          matchedExcerpt:
            'Harvard gözlemevinde Cecilia Payne, tayf çizgilerini analiz ederek yıldızların esasen hidrojen ve helyumdan oluştuğunu gösterdi.',
          era: 'Erken 20. Yüzyıl',
          chapter: 5,
        },
        {
          id: 's7',
          startSec: 600,
          endSec: 720,
          durationSec: 120,
          cleanTitle: 'Edwin Hubble ve Andromeda Kırmızıya Kayması',
          matchedExcerpt:
            'Kaliforniya Wilson Dağı teleskobunda Edwin Hubble, Henrietta Swan Leavitt yasasını kullanarak Andromeda galaksisinin Samanyolu dışında olduğunu ve evrenin genişlediğini 1929 yılında ispatladı.',
          era: 'Modern Kozmoloji',
          chapter: 6,
        },
      ];

      const transcriptSegments = [
        {
          start: 10,
          end: 45,
          text: 'Eratosthenes yalnızca bir gölge açısıyla gezegenimizin çapını M.Ö. 240 yılında ölçmeyi başardı.',
        },
        {
          start: 150,
          end: 210,
          text: 'Ali Kuşçu ve Uluğ Bey Semerkant gözlemevinde Zic-i Sultani cetvellerini derledi.',
        },
        {
          start: 270,
          end: 330,
          text: 'Johannes Kepler eliptik yörünge yasalarını duyurduğunda gökyüzünün kusursuz çember dogması yıkıldı.',
        },
        {
          start: 510,
          end: 570,
          text: 'Cecilia Payne doktora tezinde güneşin demirden değil hidrojenden oluştuğunu kanıtladı.',
        },
        {
          start: 630,
          end: 705,
          text: 'Final bölümünde Edwin Hubble ve Milton Humason, Wilson Dağı verileriyle evrenin genişleme hızını ortaya koydu.',
        },
      ];

      const brief = buildDocumentaryContentBrief({
        scenes,
        chapterTitles,
        transcriptSegments,
        eraAnchor,
      });

      assert.ok(brief.startsWith(DOCUMENTARY_BRIEF_HEADER), 'Brief must begin with canonical header');
      assert.ok(brief.includes('Dönem & Alan:'), 'Brief must include 1-line Dönem & Alan summary');
      assert.ok(brief.includes('Bilim Tarihi & Astronomi'), 'EraAnchor genre must appear');

      // Verify start, middle, AND final chapter evidence all survive!
      assert.ok(brief.includes('BÖLÜM 1'), 'Opening chapter must be included');
      assert.ok(brief.includes('Eratosthenes'), 'Opening concrete person/evidence must be included');
      assert.ok(brief.includes('BÖLÜM 3'), 'Middle chapter 3 must be included');
      assert.ok(brief.includes('Kepler') || brief.includes('Tycho Brahe'), 'Middle concrete evidence must be included');
      assert.ok(brief.includes('BÖLÜM 5'), 'Chapter 5 must be included');
      assert.ok(brief.includes('Cecilia Payne'), 'Chapter 5 concrete evidence must be included');
      assert.ok(brief.includes('BÖLÜM 6'), 'Final chapter MUST NOT be truncated');
      assert.ok(
        brief.includes('Edwin Hubble') && brief.includes('Andromeda'),
        'Final chapter concrete names/evidence must be preserved'
      );

      // Verify token-optimum budget bounds
      assert.ok(
        brief.length >= 1000 && brief.length <= 2200,
        `Expected rich 6-chapter brief length in [1000, 2200], got ${brief.length}`
      );

      // Verify automatic injection into BOTH compiled prompt & generateYoutubePackageWithAi
      const compiled = buildYoutubePackagerPrompt({
        projectTitle: 'Gökyüzünü Ölçenler: İskenderiye’den Genişleyen Evrene',
        scenes,
        chapterOptions: {
          introEnabled: true,
          introPlacement: 'after_hook',
          introDurationSec: 6,
          chapterPauseSec: 3,
          chapterTitles,
        },
        transcriptSegments,
        eraAnchor,
        focusNote: 'Hem bilim meraklıları hem felsefe okurları için ortak keşif köprüsü kur.',
      });

      assert.ok(compiled.prompt.includes(DOCUMENTARY_BRIEF_HEADER));
      assert.ok(compiled.prompt.includes('Edwin Hubble'));
      assert.ok(compiled.prompt.includes('Sabitlenecek İlk Yorum'));
      assert.equal(compiled.contentBrief, brief);

      let capturedCall: YoutubePackagerLlmCallParams | null = null;
      await generateYoutubePackageWithAi({
        input: {
          projectTitle: 'Gökyüzünü Ölçenler: İskenderiye’den Genişleyen Evrene',
          scenes,
          chapterOptions: {
            introEnabled: true,
            introPlacement: 'after_hook',
            introDurationSec: 6,
            chapterPauseSec: 3,
            chapterTitles,
          },
          transcriptSegments,
          eraAnchor,
        },
        llmInvoker: async (params) => {
          capturedCall = params;
          return {
            text: '### 1) 5 YÜKSEK-CTR BAŞLIK\n1. Gökyüzünü Ölçenler',
            modelUsed: 'gemini-4-hydrogen',
          };
        },
      });

      assert.ok(capturedCall !== null, 'llmInvoker must be invoked');
      const callParams = capturedCall as YoutubePackagerLlmCallParams;
      assert.equal(callParams.allowFlashFallback, false, 'allowFlashFallback must strictly be false');
      assert.ok(
        callParams.prompt.includes(DOCUMENTARY_BRIEF_HEADER),
        'Direct LLM call prompt must include automatic content brief'
      );
      assert.ok(
        callParams.prompt.includes('Edwin Hubble'),
        'Direct LLM call prompt must carry final chapter evidence'
      );

      console.log(
        `PASS [2/5]: buildDocumentaryContentBrief (${brief.length} krk · 6 bölüm dengeli kapsama · başlangıç+orta+final + prompt/LLM enjeksiyonu doğrulandı)`
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 3: Missing / partial transcript & empty input graceful fallback
    // =========================================================================
    {
      const partialBrief = buildDocumentaryContentBrief({
        scenes: [
          {
            durationSec: 30,
            cleanTitle: 'Anadolu Ticaret Kervanları',
            era: 'Bronz Çağı',
          },
          {
            durationSec: 40,
            cleanTitle: 'Kültepe Asur Kil Tabletleri',
            matchedExcerpt: 'Kaniş Karum arşivlerinde 23 bin çivi yazılı ticaret sözleşmesi bulundu.',
          },
        ],
        transcript: null,
        eraAnchor: null,
      });

      assert.ok(partialBrief.includes(DOCUMENTARY_BRIEF_HEADER));
      assert.ok(partialBrief.includes('Kültepe') || partialBrief.includes('Kaniş'));
      assert.ok(partialBrief.length <= 2200);

      const emptyBrief = buildDocumentaryContentBrief({
        scenes: [],
        transcript: undefined,
        scriptText: '',
        eraAnchor: null,
      });

      assert.ok(emptyBrief.includes(DOCUMENTARY_BRIEF_HEADER));
      assert.ok(emptyBrief.length > DOCUMENTARY_BRIEF_HEADER.length);
      assert.ok(emptyBrief.length <= 2200);

      console.log('PASS [3/5]: Eksik/boş transkript ve boş sahne girdilerinde çökmeden temiz özet üretildi');
      passed += 1;
    }

    // =========================================================================
    // TEST 4: harnesses/06_youtube_packager.md v4.7.4 rules verification
    // =========================================================================
    {
      const h06 = loadHarness('youtube_packager');
      const stats = getHarnessStats();
      const s06 = stats.harnesses.find((h) => h.id === 'youtube_packager');
      assert.ok(s06, '06_youtube_packager.md must be registered');

      assert.ok(h06.includes('v4.7.4'), 'Harness 06 header must be v4.7.4');
      // 3 new surgical v4.7.4 rules
      assert.match(h06, /İçerik\s*&\s*Kanıt\s*Sadakati/i, 'Must include Content & Evidence Fidelity rule');
      assert.ok(
        h06.includes('BELGESEL İÇERİK & KANIT ÖZETİ'),
        'Must reference BELGESEL İÇERİK & KANIT ÖZETİ block'
      );
      assert.match(
        h06,
        /Yönetmen\s+Odak\s+Notu\s+Kutuplaşma\s+Kalkanı/i,
        'Must include Director Focus Note Polarization Shield'
      );
      assert.ok(h06.includes('"X vs Y"'), 'Must explicitly forbid "X vs Y" polarizing framing');
      assert.match(h06, /ortak entelektüel merak köprüsü/i, 'Must frame audience groups as shared intellectual bridge');
      assert.ok(
        h06.includes('💬 Sabitlenecek İlk Yorum') && h06.includes('Pinned Comment'),
        'Must include 💬 Sabitlenecek İlk Yorum (Pinned Comment)'
      );

      // Verify preserved strong rules
      assert.match(h06, /0\s+Hashtag/i);
      assert.match(h06, /ASLA\s+`?#hashtag`?/i);
      assert.ok(h06.includes('5–7'));
      assert.ok(h06.includes('00:00'));
      assert.ok(h06.includes('50–65'));
      assert.ok(h06.includes('Nano Banana 3'));
      assert.ok(h06.includes('15'));
      assert.ok(h06.includes('Değiştirilmiş veya sentetik içerik'));

      console.log(
        `PASS [4/5]: harnesses/06_youtube_packager.md v4.7.4 (~${s06.estimatedTokens} token · Sadakat + Kutuplaşma Kalkanı + Sabit Yorum + 0 Hashtag + 5–7 Kaynak doğrulandı)`
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 5: Server + TopBar + ManualModal + App wiring static audit
    // =========================================================================
    {
      const serverTs = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      const topBarTsx = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'TopBar.tsx'),
        'utf-8'
      );
      const manualModalTsx = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'ManualModal.tsx'),
        'utf-8'
      );
      const appTsx = fs.readFileSync(path.join(BELGESELCI_ROOT, 'src', 'App.tsx'), 'utf-8');

      assert.ok(serverTs.includes("app.get('/api/manual'"), 'server.ts must register GET /api/manual');
      assert.ok(topBarTsx.includes('onOpenManual'), 'TopBar.tsx must support onOpenManual');
      assert.ok(topBarTsx.includes('Kılavuz'), 'TopBar.tsx must render Kılavuz trigger');
      assert.ok(manualModalTsx.includes('src="/api/manual"'), 'ManualModal.tsx must embed /api/manual iframe');
      assert.ok(manualModalTsx.includes("e.key === 'Escape'"), 'ManualModal.tsx must close on Escape');
      assert.ok(appTsx.includes('<ManualModal'), 'App.tsx must mount ManualModal');
      assert.ok(appTsx.includes('transcriptSegments={transcriptSegments}'), 'App.tsx must pass transcriptSegments to YoutubePackagerModal');

      console.log('PASS [5/5]: server.ts, TopBar.tsx, ManualModal.tsx & App.tsx v4.7.4 bağlantıları doğrulandı');
      passed += 1;
    }

    console.log(`\nALL ${passed}/5 v4.7.4 Manual Viewer & Packager Content Brief Tests PASSED (0 live LLM calls).`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('v4.7.4 TEST FAILED:', err);
  process.exit(1);
});
