/**
 * Belgesel Stüdyosu v4.8.4 — Faz 1 İzole Doğrulama Testleri (0 Canlı LLM Çağrısı)
 *
 * Kırmızı çizgiler:
 *  - Yalnızca `os.tmpdir()` altında geçici dosyalar oluşturur ve `finally` bloğunda temizler.
 *  - Gerçek `projects/` veya `media-library/` klasörlerine ASLA dokunmaz.
 *  - 0 canlı LLM / ağ çağrısı yapar.
 *
 * Çalıştırma:
 *   npx tsx scripts/test_v484_phase1.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC,
  clampChapterSilenceThresholdSec,
} from '../server/studioDefaults';
import {
  detectChapterSilenceAnchors,
  detectStaleMotionBackdropOnDisk,
  extractChapterTitlesOffline,
} from '../server';
import { extractSelectiveSubtitlesOffline } from '../src/utils/selectiveSubtitleExtractor';
import { auditYoutubePackage } from '../src/utils/packagerAudit';
import { computeAutopilotPlan } from '../src/utils/workflowGuide';
import type { TimelineScene } from '../src/types/editor';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

let passedTests = 0;

async function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passedTests += 1;
  console.log(`✅ [PASS] ${name}`);
}

async function main(): Promise<void> {
  console.log('=== Belgesel Stüdyosu v4.8.4 Faz 1 — İzole 0-LLM Doğrulama Testleri ===\n');

  // ---------------------------------------------------------------------------
  // 1) 0-AI Seçme Altyazı (Tırnaklı + Tırnaksız Türkçe Aktarım + Gürültü Filtresi)
  // ---------------------------------------------------------------------------
  await runTest('3A · 0-AI Seçme Altyazı: Tırnaklı ("...", «...», “...”) + Milisaniye Koruma', () => {
    const segs = [
      {
        startSec: 12.345,
        endSec: 16.789,
        text: 'Kral halka dönerek "Bu toprakların bereketi adaletle korunur" dedi.',
      },
      {
        startSec: 21.125,
        endSec: 25.675,
        text: 'Orhun Kitabeleri üzerinde «Üstte mavi gök çökmedikçe altta yağız yer delinmedikçe» yazar.',
      },
      {
        startSec: 30.004,
        endSec: 34.996,
        text: 'Bakara Suresi 152. ayette “Beni anın ki ben de sizi anayım” buyurulur.',
      },
    ];

    const out = extractSelectiveSubtitlesOffline(segs);
    assert.equal(out.length, 3, `3 tırnaklı alıntı bekleniyordu, gelen: ${out.length}`);
    assert.equal(out[0].startSec, 12.345);
    assert.equal(out[0].endSec, 16.789);
    assert.match(out[0].text, /Bu toprakların bereketi adaletle korunur/);
    assert.equal(out[1].startSec, 21.125);
    assert.equal(out[1].endSec, 25.675);
    assert.equal(out[1].kind, 'alinti');
    assert.equal(out[2].startSec, 30.004);
    assert.equal(out[2].endSec, 34.996);
    assert.equal(out[2].kind, 'ayet');
  });

  await runTest('3A · 0-AI Seçme Altyazı: Tırnaksız Türkçe Aktarım/Ayet/Yazıt Kalıpları', () => {
    const segs = [
      {
        startSec: 40.25,
        endSec: 45.5,
        text: 'Ugarit tableti bu sahneyi şöyle der: Göklerin binicisi bulutların üzerinde yükseldi ve fırtınayı çağırdı.',
      },
      {
        startSec: 50.1,
        endSec: 54.8,
        text: 'Kral elçiye der ki biz barışı koruduğumuz sürece bu şehir ayakta kalacaktır.',
      },
      {
        startSec: 60.0,
        endSec: 65.4,
        text: 'Kutsal metin şöyle buyurur: Şüphesiz zorlukla beraber bir kolaylık vardır.',
      },
      {
        startSec: 70.2,
        endSec: 74.9,
        text: 'Ey göklerin ve rüzgârların efendisi bu kurak toprağa yağmur gönder diye haykırır.',
      },
      {
        startSec: 80.3,
        endSec: 85.1,
        text: 'Antik tablette şöyle yazar: Yedi yıl boyunca tarlalar susuz kaldı ve nehirler kurudu.',
      },
      {
        startSec: 90.0,
        endSec: 94.6,
        text: 'Yaratılış kitabında gökler ve yer başlangıçta tek bir karanlık su kütlesiydi geçer.',
      },
      {
        startSec: 100.123,
        endSec: 105.456,
        text: 'Tarihçi Herodot şu sözleri kaydeder: Mısır Nil nehrinin insanlığa armağanıdır.',
      },
    ];

    const out = extractSelectiveSubtitlesOffline(segs);
    assert.equal(out.length, 7, `7 tırnaksız aktarım yakalanmalıydı, gelen: ${out.length}`);
    assert.match(out[0].text, /Göklerin binicisi/);
    assert.match(out[1].text, /barışı koruduğumuz sürece/);
    assert.equal(out[2].kind, 'ayet');
    assert.match(out[3].text, /yağmur gönder/);
    assert.equal(out[4].kind, 'alinti');
    assert.match(out[5].text, /gökler ve yer başlangıçta/);
    assert.equal(out[6].startSec, 100.123);
    assert.equal(out[6].endSec, 105.456);
    assert.match(out[6].text, /Mısır Nil nehrinin/);
  });

  await runTest('3A · 0-AI Seçme Altyazı: Gürültü, <4 Kelime, Anlatıcı Bağlacı, CTA & Tekrar Filtresi', () => {
    const segs = [
      // < 4 words -> MUST be filtered out
      { startSec: 1.0, endSec: 3.0, text: 'Kral "Hayır asla" dedi.' },
      { startSec: 4.0, endSec: 6.0, text: 'Rahip şöyle der: Geri dönün.' },
      // Ordinary narrator transition -> MUST be filtered out
      {
        startSec: 8.0,
        endSec: 12.0,
        text: 'Ancak bununla birlikte daha sonra arkeologlar yeni bir katman keşfetti.',
      },
      // YouTube CTA -> MUST be filtered out
      {
        startSec: 15.0,
        endSec: 19.0,
        text: 'Videoyu beğendiyseniz kanalımıza abone olup yorumlarda düşüncelerinizi yazmayı unutmayın.',
      },
      // Exact + overlapping duplicate -> MUST collapse to 1
      {
        startSec: 25.25,
        endSec: 29.75,
        text: 'Yazıtında şöyle: Bu kapıdan yalnızca adaleti arayanlar barış içinde geçebilir.',
      },
      {
        startSec: 25.3,
        endSec: 29.8,
        text: 'Yazıtında şöyle: Bu kapıdan yalnızca adaleti arayanlar barış içinde geçebilir.',
      },
    ];

    const out = extractSelectiveSubtitlesOffline(segs);
    assert.equal(out.length, 1, `Yalnızca 1 temiz benzersiz alıntı kalmalıydı, gelen: ${out.length}`);
    assert.match(out[0].text, /adaleti arayanlar barış içinde geçebilir/);
  });

  // ---------------------------------------------------------------------------
  // 2) Ayarlanabilir Bölüm Sessizlik Eşiği (Varsayılan 2.20, Clamp 1.00–4.00)
  // ---------------------------------------------------------------------------
  await runTest('2 · Bölüm Sessizlik Eşiği: Varsayılan 2.20 + Clamp [1.00, 4.00]', () => {
    assert.equal(DEFAULT_CHAPTER_SILENCE_THRESHOLD_SEC, 2.2);
    assert.equal(clampChapterSilenceThresholdSec(undefined), 2.2);
    assert.equal(clampChapterSilenceThresholdSec(null), 2.2);
    assert.equal(clampChapterSilenceThresholdSec('invalid'), 2.2);
    assert.equal(clampChapterSilenceThresholdSec(0.4), 1.0);
    assert.equal(clampChapterSilenceThresholdSec(5.8), 4.0);
    assert.equal(clampChapterSilenceThresholdSec(1.8), 1.8);
    assert.equal(clampChapterSilenceThresholdSec(2.6), 2.6);
    assert.equal(clampChapterSilenceThresholdSec(2.256), 2.26);
  });

  await runTest('2 · Bölüm Sessizlik Eşiği: Varsayılan 2.20 vs Özel 1.80 / 2.60 Çapa Tespiti', () => {
    // Gaps:
    //  - 1.95s before seg 2 (at 42.0s)
    //  - 2.35s before seg 4 (at 104.0s)
    //  - 2.75s before seg 6 (at 170.0s)
    const segments = [
      { idx: 0, startSec: 0.0, endSec: 5.0, text: 'Kayıp Tapınağın Gizemi' },
      { idx: 1, startSec: 5.4, endSec: 40.05, text: 'Anadolu topraklarında binlerce yıllık taş sütunlar yükselir.' },
      { idx: 2, startSec: 42.0, endSec: 45.2, text: 'Taşların Fısıltısı' },
      { idx: 3, startSec: 45.6, endSec: 101.65, text: 'Kazılar ilerledikçe gökyüzüyle hizalı dev çemberler ortaya çıkar.' },
      { idx: 4, startSec: 104.0, endSec: 107.2, text: 'Gökyüzü ve İnanç' },
      { idx: 5, startSec: 107.6, endSec: 167.25, text: 'Avcı toplayıcı topluluklar ortak törenler için burada buluşur.' },
      { idx: 6, startSec: 170.0, endSec: 173.4, text: 'Unutulan Miras' },
      { idx: 7, startSec: 173.8, endSec: 235.0, text: 'Binlerce yıl sonra bu taşlar insanlık tarihini yeniden yazdırır.' },
    ];
    const totalDurationSec = 240;

    // Default 2.20s -> catches 2.35s (104.0) & 2.75s (170.0), skips 1.95s (42.0)
    const anchorsDefault = detectChapterSilenceAnchors(segments, undefined, totalDurationSec).filter(
      (a) => a.detectionRule !== 'opening' && !a.isOutro
    );
    assert.deepEqual(
      anchorsDefault.map((a) => a.startSec),
      [104, 170],
      `Varsayılan 2.20 sn eşiği [104, 170] bulmalıydı, gelen: ${JSON.stringify(anchorsDefault.map((a) => a.startSec))}`
    );

    // Custom 1.80s -> catches all 3 gaps (1.95s, 2.35s, 2.75s)
    const anchors180 = detectChapterSilenceAnchors(segments, 1.8, totalDurationSec).filter(
      (a) => a.detectionRule !== 'opening' && !a.isOutro
    );
    assert.deepEqual(
      anchors180.map((a) => a.startSec),
      [42, 104, 170],
      `1.80 sn eşiği [42, 104, 170] bulmalıydı, gelen: ${JSON.stringify(anchors180.map((a) => a.startSec))}`
    );

    // Custom 2.60s -> catches only 2.75s (170.0)
    const anchors260 = detectChapterSilenceAnchors(segments, 2.6, totalDurationSec).filter(
      (a) => a.detectionRule !== 'opening' && !a.isOutro
    );
    assert.deepEqual(
      anchors260.map((a) => a.startSec),
      [170],
      `2.60 sn eşiği yalnızca [170] bulmalıydı, gelen: ${JSON.stringify(anchors260.map((a) => a.startSec))}`
    );

    // Offline extractor forwards custom threshold cleanly
    const extracted260 = extractChapterTitlesOffline(segments, {
      totalDurationSec,
      minSilenceGapSec: 2.6,
    });
    assert.equal(extracted260.detectedSilenceAnchors, 1);
  });

  // ---------------------------------------------------------------------------
  // 3) 0-LLM Bayat Animasyon (Backdrop mtime > Motion MP4 mtime + 1000ms)
  // ---------------------------------------------------------------------------
  await runTest('3B · Bayat Animasyon Algılama (os.tmpdir mtime + path-traversal + Otopilot seçicilik)', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgesel-v484-stale-'));
    try {
      const imgDir = path.join(tmpDir, 'media', 'images');
      const motionDir = path.join(tmpDir, 'media', 'motion');
      await fsp.mkdir(imgDir, { recursive: true });
      await fsp.mkdir(motionDir, { recursive: true });

      const jpgPath = path.join(imgDir, 'scene_01_bg.jpg');
      const mp4Path = path.join(motionDir, 'scene_01.mp4');
      await fsp.writeFile(jpgPath, Buffer.from('FAKE_JPEG_DATA_V484'));
      await fsp.writeFile(mp4Path, Buffer.from('FAKE_MP4_DATA_V484'));

      const baseSec = 1_700_000_000;
      // Case A: backdrop is 5000ms newer than mp4 -> stale: true
      await fsp.utimes(mp4Path, baseSec, baseSec);
      await fsp.utimes(jpgPath, baseSec + 5, baseSec + 5);
      const staleRes = await detectStaleMotionBackdropOnDisk(
        tmpDir,
        'media/images/scene_01_bg.jpg',
        'media/motion/scene_01.mp4'
      );
      assert.equal(staleRes.stale, true, 'Arka plan 5 sn daha yeniyken stale=true dönmeli');

      // Case B: backdrop is only 400ms newer (<= 1000ms tolerance) -> stale: false
      await fsp.utimes(jpgPath, baseSec + 0.4, baseSec + 0.4);
      const withinToleranceRes = await detectStaleMotionBackdropOnDisk(
        tmpDir,
        'media/images/scene_01_bg.jpg',
        'media/motion/scene_01.mp4'
      );
      assert.equal(withinToleranceRes.stale, false, '1000ms tolerans içinde stale=false dönmeli');

      // Case C: mp4 is newer than backdrop -> stale: false
      await fsp.utimes(mp4Path, baseSec + 10, baseSec + 10);
      await fsp.utimes(jpgPath, baseSec, baseSec);
      const freshRes = await detectStaleMotionBackdropOnDisk(
        tmpDir,
        'media/images/scene_01_bg.jpg',
        'media/motion/scene_01.mp4'
      );
      assert.equal(freshRes.stale, false, 'MP4 daha yeniyken stale=false dönmeli');

      // Case D: path traversal rejected safely -> stale: false
      const traversalRes = await detectStaleMotionBackdropOnDisk(
        tmpDir,
        '../../etc/passwd',
        'media/motion/scene_01.mp4'
      );
      assert.equal(traversalRes.stale, false, 'Path traversal güvenli biçimde reddedilmeli');

      // Case E: computeAutopilotPlan selects ONLY missing + stale motion scenes (skips fresh!)
      const makeMotionScene = (
        id: string,
        orderNumber: number,
        startSec: number,
        endSec: number,
        renderedPath: string | undefined,
        staleMotionBackdrop: boolean
      ): TimelineScene => ({
        id,
        orderNumber,
        filename: renderedPath || `motion_scene_${orderNumber}.mp4`,
        cleanTitle: `Animasyon ${orderNumber}`,
        startSec,
        endSec,
        durationSec: endSec - startSec,
        renderDurationSec: endSec - startSec + 1,
        zoomDirection: 'yakinlas',
        startScale: 1.0,
        endScale: 1.05,
        matchedExcerpt: 'Belgesel anlatım kesiti',
        mediaType: 'motion_graphic',
        motionSpec: {
          template: 'cinematic_timeline_v2',
          ...(renderedPath ? { renderedPath } : {}),
          data: { imagePath: `media/images/bg_${orderNumber}.jpg` },
        },
        staleMotionBackdrop,
      });

      const scenes: TimelineScene[] = [
        // Fresh rendered motion -> MUST be skipped
        makeMotionScene('sc-fresh', 1, 0, 12, 'media/motion/scene_01.mp4', false),
        // Stale rendered motion -> MUST be included
        makeMotionScene('sc-stale', 2, 12, 24, 'media/motion/scene_02.mp4', true),
        // Missing unrendered motion -> MUST be included
        makeMotionScene('sc-missing', 3, 24, 36, undefined, false),
      ];

      const plan = computeAutopilotPlan({
        projectSlug: 'tmp_test',
        totalAudioDuration: 36,
        transcriptSegments: [{ startSec: 0, endSec: 36, text: 'Test anlatım' }],
        chapterTitles: [],
        scenes,
      });

      const motionTask = plan.tasks.find((t) => t.id === 'render_missing_animations');
      assert.ok(motionTask, 'render_missing_animations görevi oluşturulmalı');
      assert.equal(motionTask.count, 2, 'Yalnızca bayat + eksik 2 sahne seçilmeli');
      assert.deepEqual(motionTask.sceneIds, ['sc-stale', 'sc-missing']);
      assert.ok(!motionTask.sceneIds.includes('sc-fresh'), 'Güncel animasyon sahnesine dokunulmamalı');
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
      assert.equal(fs.existsSync(tmpDir), false, 'Geçici tmp klasörü tamamen silinmiş olmalı');
    }
  });

  // ---------------------------------------------------------------------------
  // 4) 0-LLM Yayın Paketi Öz-Denetçi (packagerAudit.ts)
  // ---------------------------------------------------------------------------
  await runTest('3C · 0-LLM Yayın Paketi Öz-Denetçi: 5/5 Geçen ve 0/5 Uyarı Veren Vakalar', () => {
    const cleanPackage = `
## 1. YouTube Başlık Seçenekleri
1. Taşın Hafızası: Göbeklitepe Neden Tarihin Bilinen Başlangıcını Değiştirdi?
2. 12.000 Yıl Öncesinin Tapınağı: Arkeolojik Bulgular Ne Anlatıyor?

## 2. Video Açıklaması
Bu belgeselde, Şanlıurfa'daki T biçimli dikilitaşların arkeolojik katmanlarını ve dönem insanının sembol dünyasını akademik kaynaklar ışığında inceliyoruz.

## 3. Bölüm Zaman Damgaları
00:00 Giriş ve Arkeolojik Keşif
03:15 T Biçimli Dikilitaşlar ve Kabartmalar
08:40 Sembolik Dünya ve Toplu Törenler
14:20 Unutulan Miras ve Günümüze Yansımaları

## 4. Akademik Kaynaklar
- Schmidt, Klaus (2012). Göbekli Tepe: A Stone Age Sanctuary in South-Eastern Anatolia.
- Dietrich, Oliver et al. (2012). The role of cult and feasting in the emergence of Neolithic communities. Antiquity.
- Clare, Lee (2020). Göbekli Tepe, Turkey: A brief summary of research at a new World Heritage Site.
- Notroff, Jens & Dietrich, Oliver (2017). Tepe Telegrams Research Notes, DAI.
- Peters, Joris & Schmidt, Klaus (2004). Animals in the symbolic world of Pre-Pottery Neolithic Göbekli Tepe.
- UNESCO World Heritage Centre (2018). Göbekli Tepe Nomination Dossier.

## 5. Sabitlenecek İlk Yorum
Sizce avcı-toplayıcı toplulukları böylesine anıtsal bir yapıyı inşa etmeye yönelten en güçlü etken neydi? Düşüncelerinizi aşağıda paylaşabilirsiniz.
`;

    const passReport = auditYoutubePackage(cleanPackage);
    assert.equal(passReport.allPassed, true, `Temiz paket 5/5 geçmeliydi: ${JSON.stringify(passReport.checks)}`);
    assert.equal(passReport.passedCount, 5);
    assert.equal(passReport.metrics.hashtagsFound.length, 0);
    assert.equal(passReport.metrics.sourceCount, 6);
    assert.equal(passReport.metrics.chapterCount, 4);
    assert.equal(passReport.metrics.hasPinnedComment, true);
    assert.equal(passReport.metrics.clickbaitHits.length, 0);

    const flawedPackage = `
## 1. Başlık
ŞOK GERÇEK!!! HERKES YANILIYOR! TARİH YALAN SÖYLEDİ!

## 2. Açıklama
İnanamayacaksınız! #tarih #belgesel #gizem

## 3. Bölümler
00:35 Başlangıç
04:10 Orta Bölüm
02:00 Geriye Giden Bölüm

## 4. Kaynaklar
- Tek Kaynak (2020)
- İkinci Kaynak (2021)
`;

    const failReport = auditYoutubePackage(flawedPackage);
    assert.equal(failReport.allPassed, false);
    assert.equal(failReport.passedCount, 0, `Hatalı pakette 5 kuralın tümü uyarı vermeliydi: ${JSON.stringify(failReport.checks)}`);
    assert.ok(failReport.metrics.hashtagsFound.includes('#tarih'));
    assert.equal(failReport.metrics.sourceCount, 2);
    assert.equal(failReport.metrics.chaptersStartAtZero, false);
    assert.equal(failReport.metrics.chaptersStrictlyIncreasing, false);
    assert.equal(failReport.metrics.hasPinnedComment, false);
    assert.ok(failReport.metrics.clickbaitHits.length >= 2);
  });

  // ---------------------------------------------------------------------------
  // 5) Çevrimdışı Kılavuz, TopBar Sadeleştirme ve v4.8.2 Brand Intro Kalkanı
  // ---------------------------------------------------------------------------
  await runTest('4 & 1 · Kılavuz (0 CDN, >=9 SVG, v4.8.4 + v4.8.2 + (00:23)), TopBar & Brand Intro v4.8.2', async () => {
    const manualPath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
    const html = await fsp.readFile(manualPath, 'utf8');

    // 0 CDN / external http(s) links
    assert.equal(
      /https?:\/\//i.test(html),
      false,
      'Kılavuzda hiçbir harici http:// veya https:// bağlantısı bulunmamalı!'
    );

    const svgMatches = html.match(/<svg\b/gi) || [];
    assert.ok(svgMatches.length >= 9, `En az 9 dahili inline <svg> olmalı, bulunan: ${svgMatches.length}`);

    for (const token of ['v4.8.4', 'v4.8.2', '(00:23)', '2.20', 'Colab L4', 'Seçme Altyazı']) {
      assert.ok(html.includes(token), `Kılavuzda "${token}" ibaresi bulunmalı!`);
    }

    const quickstartIdx = html.indexOf('id="sec-quickstart"');
    const topbarIdx = html.indexOf('id="sec-topbar"');
    assert.ok(
      quickstartIdx > 0 && topbarIdx > quickstartIdx,
      'Pratik Başlangıç bölümü (#sec-quickstart), teknik haritaların (#sec-topbar) üstünde yer almalı!'
    );

    // TopBar check: Rehber button removed, Kullanım Kılavuzu preserved
    const topBarPath = path.join(BELGESELCI_ROOT, 'src', 'components', 'TopBar.tsx');
    const topBarSrc = await fsp.readFile(topBarPath, 'utf8');
    assert.equal(
      topBarSrc.includes('onOpenWorkflowGuide'),
      false,
      'TopBar.tsx içinde onOpenWorkflowGuide kaldırılmış olmalı'
    );
    assert.equal(
      /Rehber/.test(topBarSrc),
      false,
      'TopBar.tsx içinde "Rehber" butonu kaldırılmış olmalı'
    );
    assert.ok(
      topBarSrc.includes('aria-label="Kullanım Kılavuzu"') && topBarSrc.includes('onOpenManual'),
      'TopBar.tsx içinde "📖 Kılavuz" (aria-label="Kullanım Kılavuzu" / onOpenManual) korunmalı'
    );

    // server.ts check: BRAND_INTRO_CACHE_VERSION = 'v4.8.2' preserved
    const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');
    assert.ok(
      serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
      "belgeselci/server.ts içinde BRAND_INTRO_CACHE_VERSION = 'v4.8.2' korunmalı"
    );
  });

  console.log(`\n🎉 TÜM TESTLER BAŞARIYLA GEÇTİ (${passedTests}/${passedTests}) — 0 Canlı LLM, %100 İzole.`);
}

main().catch((err) => {
  console.error('\n❌ TEST HATASI:', err);
  process.exit(1);
});
