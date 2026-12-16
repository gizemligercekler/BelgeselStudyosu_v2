/**
 * Belgesel Stüdyosu v5.1.2 — İzole & 0-LLM Doğrulama Test Paketi
 * (Aynı Sahnede Çoklu Ses Efekti · Multi-SFX Katmanları: Yağmur + Şimşek Aynı Anda)
 *
 * Kurallar: yalnızca os.tmpdir() altında çalışır (finally'de silinir), 0 canlı LLM/API çağrısı,
 * projects/, media-library/ ve sfx-library/user_sfx_defaults.json dosyalarına dokunmaz.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type {
  AutoSfxPlanPreviewItem,
  RealSfxEvent,
  TimelineScene,
} from '../src/types/editor.ts';
import { buildTimelineJson } from '../src/utils/exportBundle.ts';
import {
  dbToLinearGain,
  resolveSceneEffectiveLiveSfx,
  resolveSceneEffectiveLiveSfxList,
} from '../src/utils/livePlayerMath.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function readRel(base: string, rel: string): string {
  return fs.readFileSync(path.join(base, rel), 'utf8');
}

function makeScene(overrides: Partial<TimelineScene> = {}): TimelineScene {
  return {
    id: 'scene_5',
    orderNumber: 5,
    filename: 'media/05_storm.png',
    cleanTitle: 'Fırtınalı Tepe',
    startSec: 20,
    endSec: 30,
    durationSec: 10,
    renderDurationSec: 11,
    zoomDirection: 'yakinlas',
    startScale: 1,
    endScale: 1.07,
    matchedExcerpt: 'Fırtına şiddetlenirken gökyüzü yarıldı.',
    ...overrides,
  };
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v512-'));
let passed = 0;

function check(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

try {
  console.log('=== Belgesel Stüdyosu v5.1.2 İzole Multi-SFX Katman Testleri ===');

  // Verify temp dir works cleanly (cleaned in finally)
  const probePath = path.join(tmpRoot, 'v512_probe.json');
  fs.writeFileSync(probePath, JSON.stringify({ version: 'v5.1.2', multiSfx: true }), 'utf8');
  assert.equal(JSON.parse(fs.readFileSync(probePath, 'utf8')).version, 'v5.1.2');

  const rainAutoMatch: AutoSfxPlanPreviewItem = {
    sceneIndex: 4,
    sceneId: 'scene_5',
    orderNumber: 5,
    kind: 'micro_sfx',
    concept: 'rain',
    labelTr: 'Yağmur / Sağanak',
    relPath: 'ambience/rain.mp3',
    fileName: 'rain.mp3',
    defaultVolumeDb: -16,
  };

  // 1. resolveSceneEffectiveLiveSfxList: Layer 1 (Oto Yağmur) + Layer 2 (thunder_crack_rumble.mp3 at -25 dB)
  check('resolveSceneEffectiveLiveSfxList: Sahne #5 Oto Yağmur + extraSfx şimşek (-25 dB) -> 2 eşzamanlı ses', () => {
    const scene5 = makeScene({
      extraSfx: [
        {
          path: 'thunder_lightning/thunder_crack_rumble.mp3',
          label: 'thunder_crack_rumble.mp3',
          volumeDb: -25,
          fadeInSec: 0.15,
          fadeOutSec: 0.9,
        },
      ],
    });

    const tracks = resolveSceneEffectiveLiveSfxList({
      scene: scene5,
      sceneIndex: 4,
      matchedRealSfxByIndex: new Map<number, RealSfxEvent>(),
      userDefaults: { 'thunder_lightning/thunder_crack_rumble.mp3': -25 },
      autoSfxMatch: rainAutoMatch,
    });

    assert.equal(tracks.length, 2, 'Katman 1 yağmur + Katman 2 şimşek birlikte dönmeli');
    assert.equal(tracks[0].layer, 'primary');
    assert.equal(tracks[0].source, 'auto');
    assert.equal(tracks[0].filePath, 'ambience/rain.mp3');
    assert.equal(tracks[0].label, 'Yağmur / Sağanak');
    assert.equal(tracks[0].volumeDb, -16);
    assert.ok(tracks[0].previewUrl.includes('/api/sfx-preview?path='));

    assert.equal(tracks[1].layer, 'extra');
    assert.equal(tracks[1].source, 'extra');
    assert.equal(tracks[1].filePath, 'thunder_lightning/thunder_crack_rumble.mp3');
    assert.equal(tracks[1].volumeDb, -25);
    assert.ok(Math.abs(tracks[1].linearGain - dbToLinearGain(-25)) < 1e-6);
    assert.equal(tracks[1].fadeInSec, 0.15);
    assert.equal(tracks[1].fadeOutSec, 0.9);
    assert.ok(tracks[1].previewUrl.includes(encodeURIComponent('thunder_lightning/thunder_crack_rumble.mp3')));

    // Backward-compatible resolveSceneEffectiveLiveSfx still returns Layer 1 intact
    const legacy = resolveSceneEffectiveLiveSfx(scene5, 4, new Map(), {}, rainAutoMatch);
    assert.equal(legacy.active, true);
    assert.equal(legacy.filePath, 'ambience/rain.mp3');
  });

  // 2. muteAutoSfx: true + extraSfx -> Layer 1 skipped, extraSfx still plays; empty extraSfx -> 0 tracks
  check('muteAutoSfx: true + extraSfx -> Katman 1 susturulur, ek katman çalar; extraSfx boşsa 0 ses', () => {
    const mutedWithExtra = makeScene({
      muteAutoSfx: true,
      extraSfx: [
        {
          path: 'thunder_lightning/thunder_crack_rumble.mp3',
          volumeDb: -22,
        },
      ],
    });
    const tracksWithExtra = resolveSceneEffectiveLiveSfxList({
      scene: mutedWithExtra,
      sceneIndex: 4,
      matchedRealSfxByIndex: new Map(),
      userDefaults: {},
      autoSfxMatch: rainAutoMatch,
    });
    assert.equal(tracksWithExtra.length, 1);
    assert.equal(tracksWithExtra[0].layer, 'extra');
    assert.equal(tracksWithExtra[0].filePath, 'thunder_lightning/thunder_crack_rumble.mp3');
    assert.equal(tracksWithExtra[0].volumeDb, -22);

    const mutedEmptyExtra = makeScene({
      muteAutoSfx: true,
      extraSfx: [],
    });
    const tracksEmpty = resolveSceneEffectiveLiveSfxList({
      scene: mutedEmptyExtra,
      sceneIndex: 4,
      matchedRealSfxByIndex: new Map(),
      userDefaults: {},
      autoSfxMatch: rainAutoMatch,
    });
    assert.equal(tracksEmpty.length, 0);
  });

  // 3. Max 3 extra layers + duplicate path deduplication + userDefaults fallback
  check('extraSfx maks 3 katman, çift yol tekilleştirme ve user_sfx_defaults varsayılan dB', () => {
    const sceneCapped = makeScene({
      extraSfx: [
        { path: 'thunder_lightning/thunder_crack_rumble.mp3' }, // inherits userDefaults -25
        { path: 'thunder_lightning/thunder_crack_rumble.mp3', volumeDb: -10 }, // duplicate -> skipped
        { path: 'ambience/wind.mp3', volumeDb: -32 },
        { path: 'ambience/fire.mp3', volumeDb: -19 },
        { path: 'ambience/sea.mp3', volumeDb: -15 }, // 4th -> capped at 3
      ],
    });
    const tracks = resolveSceneEffectiveLiveSfxList({
      scene: sceneCapped,
      sceneIndex: 4,
      matchedRealSfxByIndex: new Map(),
      userDefaults: { 'thunder_lightning/thunder_crack_rumble.mp3': -25 },
      autoSfxMatch: rainAutoMatch,
    });
    // 1 primary + 3 extra = 4 total
    assert.equal(tracks.length, 4);
    assert.equal(tracks[1].volumeDb, -25);
    assert.equal(tracks[2].filePath, 'ambience/wind.mp3');
    assert.equal(tracks[2].volumeDb, -32);
    assert.equal(tracks[3].filePath, 'ambience/fire.mp3');
  });

  // 4. buildTimelineJson serializes extraSfx cleanly and omits when empty
  check('buildTimelineJson: extraSfx serileştirilir, boş ise timeline.json içine eklenmez', () => {
    const s1 = makeScene({
      id: 'scene_1',
      orderNumber: 1,
      startSec: 0,
      endSec: 10,
      extraSfx: [
        {
          path: 'thunder_lightning/thunder_crack_rumble.mp3',
          label: 'Şimşek',
          volumeDb: -25,
          fadeInSec: 0.2,
          fadeOutSec: 0.8,
        },
        {
          path: 'ambience/wind.mp3',
          volumeDb: -55, // clamps to -40
        },
      ],
    });
    const s2 = makeScene({
      id: 'scene_2',
      orderNumber: 2,
      startSec: 10,
      endSec: 20,
      extraSfx: [],
    });
    const s3 = makeScene({
      id: 'scene_3',
      orderNumber: 3,
      startSec: 20,
      endSec: 30,
    });

    const payload = buildTimelineJson('narration.mp3', 30, 0.0065, [s1, s2, s3]);
    const serialized = JSON.stringify(payload, null, 2);
    const outPath = path.join(tmpRoot, 'timeline.json');
    fs.writeFileSync(outPath, serialized, 'utf8');
    const parsed = JSON.parse(fs.readFileSync(outPath, 'utf8'));

    assert.equal(parsed.scenes[0].extraSfx.length, 2);
    assert.equal(parsed.scenes[0].extraSfx[0].path, 'thunder_lightning/thunder_crack_rumble.mp3');
    assert.equal(parsed.scenes[0].extraSfx[0].label, 'Şimşek');
    assert.equal(parsed.scenes[0].extraSfx[0].volumeDb, -25);
    assert.equal(parsed.scenes[0].extraSfx[0].fadeInSec, 0.2);
    assert.equal(parsed.scenes[0].extraSfx[0].fadeOutSec, 0.8);
    assert.equal(parsed.scenes[0].extraSfx[1].volumeDb, -40, 'extraSfx volumeDb -40 altına inmemeli');

    assert.equal('extraSfx' in parsed.scenes[1], false, 'Boş extraSfx dizisi serileştirilmemeli');
    assert.equal('extraSfx' in parsed.scenes[2], false, 'Tanımsız extraSfx serileştirilmemeli');
  });

  // 5. UI & Live Audio source wiring verification
  check('SceneSfxPopover, useLiveStudioAudio, Step2Timeline & Step3Export Multi-SFX kontrolleri mevcut', () => {
    const popover = readRel(BELGESELCI_ROOT, 'src/components/SceneSfxPopover.tsx');
    const audioHook = readRel(BELGESELCI_ROOT, 'src/components/useLiveStudioAudio.ts');
    const step2 = readRel(BELGESELCI_ROOT, 'src/components/Step2Timeline.tsx');
    const step3 = readRel(BELGESELCI_ROOT, 'src/components/Step3Export.tsx');

    assert.ok(popover.includes('➕ Üstüne Ekle'), 'Kütüphanede "➕ Üstüne Ekle" butonu bulunmalı');
    assert.ok(popover.includes('Ana Ses (Katman 1)'), 'Ana Ses (Katman 1) başlığı bulunmalı');
    assert.ok(popover.includes('Ek Ses Katmanları'), 'Ek Ses Katmanları bölümü bulunmalı');
    assert.ok(popover.includes('× Çıkar'), 'Ek katman çıkarma butonu bulunmalı');
    assert.ok(popover.includes('SCENE_EXTRA_SFX_MIN_DB = -40'), 'Ek katman dB aralığı -40..0 olmalı');
    assert.ok(popover.includes('🔊 Ses (${totalActiveSfxLayers}):'), 'Çoklu katman rozeti "🔊 Ses (N):" göstermeli');

    assert.ok(audioHook.includes('resolveSceneEffectiveLiveSfxList('), 'useLiveStudioAudio çoklu liste çözümleyici kullanmalı');
    assert.ok(audioHook.includes('activeSfxMapRef'), 'useLiveStudioAudio eşzamanlı çoklu AudioBufferSourceNode yönetmeli');
    assert.ok(step2.includes('liveAudio.sfxTracks'), 'Step2Timeline çoklu SFX izlerini oynatıcı altında özetlemeli');
    assert.ok(step3.includes('step3-active-extra-sfx-list'), 'Step3Export Aktif SFX çekmecesi extraSfx listelemeli');
  });

  // 6. Usage guide shields (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v5.1.2)
  check('Kullanım kılavuzu kalkanları (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v5.1.2)', () => {
    const guideHtml = readRel(REPO_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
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
    assert.ok(guideHtml.includes('v5.1.2'), 'v5.1.2 belgelenmiş olmalı');
    assert.ok(guideHtml.includes('Üstüne Ekle'), 'Kılavuzda Üstüne Ekle belgelenmiş olmalı');
  });

  console.log(`\nTÜM v5.1.2 TESTLERİ GEÇTİ (${passed}/6) ✔`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
