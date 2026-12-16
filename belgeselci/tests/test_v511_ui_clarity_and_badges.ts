/**
 * Belgesel Stüdyosu v5.1.1 — İzole & 0-LLM Doğrulama Test Paketi
 * (Üst Bar Sıfır-Çakışma + Oynatıcı Apple Sadeliği + Ses/Görsel Rozet Ayrımı + Kılavuz Kalkanları)
 *
 * Kurallar: yalnızca os.tmpdir() altında çalışır (finally'de silinir), 0 canlı LLM/API çağrısı,
 * projects/ ve media-library/ dosyalarına dokunmaz.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { TimelineScene } from '../src/types/editor.ts';
import { resolveAutoPreviewAtmosphereProfile } from '../src/components/CinemaVfxPreviewOverlay.tsx';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function readRel(base: string, rel: string): string {
  return fs.readFileSync(path.join(base, rel), 'utf8');
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v511-'));
let passed = 0;

function check(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

try {
  console.log('=== Belgesel Stüdyosu v5.1.1 İzole UI & Kalkan Testleri ===');

  const sfxPopover = readRel(BELGESELCI_ROOT, 'src/components/SceneSfxPopover.tsx');
  const vfxPopover = readRel(BELGESELCI_ROOT, 'src/components/SceneVisualFxPopover.tsx');
  const step2 = readRel(BELGESELCI_ROOT, 'src/components/Step2Timeline.tsx');
  const guideHtml = readRel(REPO_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');

  // Verify temp dir works cleanly (and is cleaned in finally)
  const markerPath = path.join(tmpRoot, 'v511_probe.json');
  fs.writeFileSync(markerPath, JSON.stringify({ version: 'v5.1.1', ok: true }), 'utf8');
  assert.equal(JSON.parse(fs.readFileSync(markerPath, 'utf8')).version, 'v5.1.1');

  // 1. SceneSfxPopover: explicit "Ses" prefix + sky/cyan audio palette
  check('SceneSfxPopover açık "Ses" öneki ve sky/cyan renk paleti kullanır', () => {
    assert.ok(sfxPopover.includes('🔊 Ses (Oto):'), 'Otomatik SFX rozeti "🔊 Ses (Oto):" taşımalı');
    assert.ok(sfxPopover.includes('🔊 Ses: ${customDisplayName}'), 'Özel SFX rozeti "🔊 Ses:" taşımalı');
    assert.ok(sfxPopover.includes('🔇 Ses: Susturuldu'), 'Susturulmuş rozet "🔇 Ses: Susturuldu" olmalı');
    assert.ok(sfxPopover.includes("'🔊 Ses: Yok'"), 'Boş rozet kompakt "🔊 Ses: Yok" olmalı');
    assert.ok(sfxPopover.includes('border-sky-400') && sfxPopover.includes('bg-sky-500'), 'Otomatik SFX sky tonunda olmalı');
    assert.ok(sfxPopover.includes('border-cyan-400') && sfxPopover.includes('bg-cyan-500'), 'Özel SFX cyan tonunda olmalı');
  });

  // 2. SceneVisualFxPopover: explicit "Görsel" prefix + distinct violet/amber palette (NO sky overlap)
  check('SceneVisualFxPopover açık "Görsel" öneki ve violet/amber paletiyle sesten ayrılır', () => {
    assert.ok(vfxPopover.includes('Görsel (Oto):'), 'Otomatik VFX rozeti "Görsel (Oto):" taşımalı');
    assert.ok(vfxPopover.includes('Görsel: ${meta.shortLabelTr}'), 'Manuel VFX rozeti "Görsel:" taşımalı');
    assert.ok(vfxPopover.includes('🚫 Görsel: Yok'), 'Kapalı/yok VFX rozeti "🚫 Görsel: Yok" olmalı');
    assert.ok(
      vfxPopover.includes('border-violet-400') && vfxPopover.includes('bg-violet-500'),
      'Otomatik VFX mor/menekşe (violet) tonunda olmalı'
    );
    assert.ok(
      vfxPopover.includes('border-amber-400') && vfxPopover.includes('bg-amber-500'),
      'Manuel VFX amber tonunda olmalı'
    );
    assert.ok(
      !vfxPopover.includes('bg-sky-500') && !vfxPopover.includes('border-sky-400'),
      'Görsel VFX rozeti ses rozetiyle aynı mavi (sky) tonunu kullanmamalı'
    );
  });

  // 3. Step2Timeline: zero-overlap hero bar + single clean player controls (no duplicates)
  check('Step2Timeline üst aksiyon barında çakışma önleyici flex-wrap düzeni var', () => {
    assert.ok(step2.includes('data-testid="studio-hero-actions"'), 'Hero aksiyon barı data-testid taşımalı');
    const heroStart = step2.indexOf('data-testid="studio-hero-actions"');
    const heroSlice = step2.slice(heroStart, heroStart + 450);
    assert.ok(heroSlice.includes('flex flex-wrap'), 'Hero aksiyon barı flex-wrap kullanmalı');
    assert.ok(!heroSlice.includes('lg:grid-cols-4'), 'Eski taşan lg:grid-cols-4 kaldırılmış olmalı');
    assert.ok(step2.includes('Tümünü Tazele') && step2.includes('🕵️ YZ Son Kontrol'));
  });

  check('Step2Timeline oynatıcı altında çift Tam Ekran / Bölüm Başlığı / Altyazı tekrarları yok', () => {
    // Only ONE toggleFullscreen button (top-right inside video frame), NO bottom duplicate "Tam Ekrandan Çık"
    const fullscreenButtonMatches = step2.match(/onClick=\{toggleFullscreen\}/g) || [];
    assert.equal(
      fullscreenButtonMatches.length,
      1,
      `Oynatıcıda yalnızca 1 adet Tam Ekran düğmesi olmalı (bulunan: ${fullscreenButtonMatches.length})`
    );
    assert.ok(!step2.includes('Tam Ekrandan Çık'), 'Alt bardaki ikinci Tam Ekran düğmesi kaldırılmış olmalı');

    // Old duplicate "Bölüm Başlığı: Açık (...)" separate button removed; merged into live-layer-chapters
    assert.ok(
      !step2.includes('Bölüm Başlığı: {burnChapterTitles'),
      'Eski ayrı Bölüm Başlığı: Açık butonu kaldırılmış olmalı'
    );
    assert.ok(
      step2.includes('data-testid="live-layer-chapters"') || step2.includes('data-testid={`live-layer-${chip.key}`}'),
      'Tek Bölüm Başlığı katman çipi bulunmalı'
    );

    // Speed selector moved up onto the transport bar (NOT below the layer bar)
    const transportIdx = step2.indexOf('data-testid="live-transport-bar"');
    const speedIdx = step2.indexOf('data-testid="live-playback-rate"');
    const layerBarIdx = step2.indexOf('data-testid="live-layer-bar"');
    assert.ok(transportIdx > 0 && speedIdx > transportIdx && speedIdx < layerBarIdx, '1×/1.25×/1.5× hız seçicisi oynatma satırında (katman çubuğundan önce) olmalı');

    // Compact subtitle mode trigger lives inside live-layer-bar right next to live-layer-subtitles
    const subCheckboxIdx = step2.indexOf('data-testid="live-layer-subtitles"');
    const subModeIdx = step2.indexOf('data-testid="live-subtitle-mode-trigger"');
    assert.ok(subCheckboxIdx > layerBarIdx && subModeIdx > subCheckboxIdx, 'Altyazı mod seçicisi ☑ Altyazılar çipinin hemen bitişiğinde olmalı');

    // Active SFX info uses explicit "Ses (Oto):" / "Ses:" prefix
    assert.ok(step2.includes("Ses{liveAudio.sfxPlan.source === 'custom' ? ': ' : ' (Oto): '}"));
  });

  // 4. CinemaVfxPreviewOverlay Stock Media Shield matches Python
  check('CinemaVfxPreviewOverlay stok sahnede kullanılmayan imagePrompt hayaletini engeller', () => {
    const stockScene = {
      id: 'scene_2',
      orderNumber: 2,
      filename: 'media/pixabay_ruin.mp4',
      cleanTitle: 'Antik Taş Harabe',
      startSec: 8,
      endSec: 16,
      durationSec: 8,
      renderDurationSec: 9,
      zoomDirection: 'yakinlas',
      startScale: 1,
      endScale: 1.06,
      mediaType: 'stock_video',
      imagePrompt: 'smoldering embers and blazing fire altar',
      candidatesUsed: [
        {
          id: 'px_1',
          source: 'pixabay',
          title: 'ancient-ruin, stone, marble, arch',
        },
      ],
    } as TimelineScene;
    assert.equal(resolveAutoPreviewAtmosphereProfile(stockScene), null);
  });

  // 5. Usage guide shields (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v5.1.1)
  check('Kullanım kılavuzu kalkanları (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v5.1.1)', () => {
    assert.ok(
      !/(?:src|href)\s*=\s*["']https?:\/\/(?:cdn|unpkg|cdnjs|jsdelivr|fonts\.googleapis|code\.jquery|stackpath|maxcdn)/i.test(
        guideHtml
      ),
      '0 CDN kuralı ihlal edilmemeli'
    );
    const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
    assert.ok(svgCount >= 9, `En az 9 inline <svg> olmalı (bulunan: ${svgCount})`);
    assert.ok(guideHtml.includes('v4.8.2'), 'v4.8.2 korunmalı');
    assert.ok(guideHtml.includes('(00:23)'), '(00:23) korunmalı');
    assert.ok(guideHtml.includes('v5.1.1'), 'v5.1.1 belgelenmiş olmalı');
  });

  console.log(`\nTÜM v5.1.1 TESTLERİ GEÇTİ (${passed}/6) ✔`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
