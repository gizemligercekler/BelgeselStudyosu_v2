/**
 * Belgesel Stüdyosu v5.1.0 — İzole & 0-LLM Doğrulama Test Paketi
 * (Tek Birleşik Canlı Stüdyo Oynatıcısı & Seçmeli Katman Kontrol Çubuğu)
 *
 * Kurallar: yalnızca os.tmpdir() altında çalışır (finally'de silinir), 0 canlı LLM/API çağrısı,
 * projects/ ve media-library/ dosyalarına dokunmaz.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { AutoSfxPlanPreviewItem, BrandMusicTrackInfo, RealSfxEvent, TimelineScene } from '../src/types/editor.ts';
import {
  LIVE_LAYER_KEYS,
  LIVE_LAYERS_STORAGE_KEY,
  getDefaultLiveLayers,
  loadLiveLayers,
  normalizeLiveLayers,
  resolveLiveBgmTrack,
  resolveLiveBgmVolume,
  resolveSceneEffectiveLiveSfx,
  saveLiveLayers,
  toggleLiveLayer,
} from '../src/utils/livePlayerMath.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function readSrc(rel: string): string {
  return fs.readFileSync(path.join(BELGESELCI_ROOT, rel), 'utf8');
}

function makeScene(overrides: Partial<TimelineScene> = {}): TimelineScene {
  return {
    id: 'scene_5',
    orderNumber: 5,
    filename: 'media/05.png',
    cleanTitle: 'Yağmurlu Tepe',
    startSec: 10,
    endSec: 18,
    durationSec: 8,
    renderDurationSec: 9,
    zoomDirection: 'yakinlas',
    startScale: 1,
    endScale: 1.06,
    ...overrides,
  } as TimelineScene;
}

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v510-'));

try {
  console.log('v5.1.0 Unified Live Player — testler');

  // ---- 1. Layer state ----
  check('varsayılan 6 katman hepsi true', () => {
    const d = getDefaultLiveLayers();
    assert.deepEqual(Object.keys(d).sort(), ['animations', 'chapters', 'music', 'sfx', 'subtitles', 'vfx']);
    assert.equal(LIVE_LAYER_KEYS.length, 6);
    for (const k of LIVE_LAYER_KEYS) assert.equal(d[k], true);
  });

  check('her katman bağımsız açılıp kapanır', () => {
    for (const k of LIVE_LAYER_KEYS) {
      const off = toggleLiveLayer(getDefaultLiveLayers(), k);
      assert.equal(off[k], false);
      for (const other of LIVE_LAYER_KEYS) if (other !== k) assert.equal(off[other], true);
      assert.equal(toggleLiveLayer(off, k)[k], true);
    }
  });

  check('localStorage kalıcılığı (tmpdir destekli depolama)', () => {
    const file = path.join(tmpRoot, 'ls.json');
    const storage = {
      getItem: (k: string) => (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8'))[k] ?? null) : null),
      setItem: (k: string, v: string) => {
        const cur = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
        cur[k] = v;
        fs.writeFileSync(file, JSON.stringify(cur));
      },
    };
    assert.deepEqual(loadLiveLayers(storage), getDefaultLiveLayers());
    saveLiveLayers(toggleLiveLayer(getDefaultLiveLayers(), 'music'), storage);
    const reloaded = loadLiveLayers(storage);
    assert.equal(reloaded.music, false);
    assert.equal(reloaded.sfx, true);
    storage.setItem(LIVE_LAYERS_STORAGE_KEY, '{bozuk');
    assert.deepEqual(loadLiveLayers(storage), getDefaultLiveLayers());
    assert.deepEqual(normalizeLiveLayers({ music: 'x', sfx: false }), { ...getDefaultLiveLayers(), sfx: false });
  });

  // ---- 2. resolveSceneEffectiveLiveSfx (4 öncelik) ----
  const realEv: RealSfxEvent = {
    sceneIndex: 4,
    categoryId: 'ambience',
    filePath: 'C:/x/sfx-library/ambience/wind.mp3',
    fileName: 'wind.mp3',
    relPath: 'ambience/wind.mp3',
    startSec: 10,
    durationSec: 8,
    volumeDb: -20,
    fadeInSec: 0.4,
    fadeOutSec: 0.8,
    reasonTr: 'rüzgar',
  };
  const realMap = new Map<number, RealSfxEvent>([[4, realEv]]);
  const rainAuto: AutoSfxPlanPreviewItem = {
    sceneIndex: 4,
    sceneId: 'scene_5',
    orderNumber: 5,
    kind: 'micro_sfx',
    concept: 'rain',
    labelTr: 'Yağmur / Sağanak',
    relPath: 'ambience/rain_heavy.mp3',
    fileName: 'rain_heavy.mp3',
    defaultVolumeDb: -17,
  };

  check('1) muteAutoSfx:true -> sessiz (diğer tüm kaynaklara rağmen)', () => {
    const plan = resolveSceneEffectiveLiveSfx(
      makeScene({ muteAutoSfx: true, customSfx: { path: 'events/a.mp3' } as TimelineScene['customSfx'] }),
      4,
      realMap,
      {},
      rainAuto
    );
    assert.equal(plan.active, false);
    assert.equal(plan.source, 'muted');
    assert.equal(plan.filePath, undefined);
  });

  check('2) customSfx -> özel yol + dB', () => {
    const plan = resolveSceneEffectiveLiveSfx(
      makeScene({ customSfx: { path: 'events/thunder.mp3', volumeDb: -12 } as TimelineScene['customSfx'] }),
      4,
      realMap,
      {},
      rainAuto
    );
    assert.equal(plan.active, true);
    assert.equal(plan.source, 'custom');
    assert.equal(plan.filePath, 'events/thunder.mp3');
    assert.equal(plan.volumeDb, -12);
    assert.ok(plan.linearGain > 0.2 && plan.linearGain < 0.3);
  });

  check('3) matchedRealSfx -> user_sfx_defaults dB ile yol', () => {
    const plan = resolveSceneEffectiveLiveSfx(makeScene(), 4, realMap, { 'ambience/wind.mp3': -9 }, rainAuto);
    assert.equal(plan.active, true);
    assert.equal(plan.filePath, 'ambience/wind.mp3');
    assert.equal(plan.volumeDb, -9);
    const noDefault = resolveSceneEffectiveLiveSfx(makeScene(), 4, realMap, {}, null);
    assert.equal(noDefault.volumeDb, -20);
    const sceneOverride = resolveSceneEffectiveLiveSfx(makeScene({ sfxVolumeDb: -6 }), 4, realMap, { 'ambience/wind.mp3': -9 });
    assert.equal(sceneOverride.volumeDb, -6);
  });

  check('4) matchedRealSfx yokken sahne kartı Oto: Yağmur / Sağanak çalınabilir URL+dB döner', () => {
    const plan = resolveSceneEffectiveLiveSfx(makeScene(), 4, new Map(), {}, rainAuto);
    assert.equal(plan.active, true);
    assert.equal(plan.source, 'auto');
    assert.equal(plan.filePath, 'ambience/rain_heavy.mp3');
    assert.equal(plan.label, 'Yağmur / Sağanak');
    assert.equal(plan.volumeDb, -17);
    assert.ok(plan.linearGain > 0);
    const withUserDb = resolveSceneEffectiveLiveSfx(makeScene(), 4, new Map(), { 'ambience/rain_heavy.mp3': -11 }, rainAuto);
    assert.equal(withUserDb.volumeDb, -11);
    const none = resolveSceneEffectiveLiveSfx(makeScene(), 4, new Map(), {}, { ...rainAuto, kind: 'none' });
    assert.equal(none.active, false);
    assert.equal(none.source, 'none');
  });

  check('BGM çözümleme (proje-izole parça seçimi) + ses seviyesi', () => {
    const tracks: BrandMusicTrackInfo[] = [
      { filename: 'other.mp3', path: 'media/music/other.mp3', durationSec: 60, sizeBytes: 1, url: '/api/brand/music/other.mp3?projectSlug=p' },
      {
        filename: 'Ancient_Canaanite_Horror_Ambient_Score.mp3',
        path: 'media/music/Ancient_Canaanite_Horror_Ambient_Score.mp3',
        durationSec: 180,
        sizeBytes: 4351200,
        url: '/api/brand/music/Ancient_Canaanite_Horror_Ambient_Score.mp3?projectSlug=baal_belgeseli',
      },
    ];
    const cfg = { musicEnabled: true, musicTracks: ['Ancient_Canaanite_Horror_Ambient_Score.mp3'], musicDuckDb: -24 };
    assert.equal(resolveLiveBgmTrack(cfg, tracks)?.filename, 'Ancient_Canaanite_Horror_Ambient_Score.mp3');
    assert.equal(resolveLiveBgmTrack({ ...cfg, musicEnabled: false }, tracks), null);
    assert.equal(resolveLiveBgmTrack(cfg, []), null);
    const vol = resolveLiveBgmVolume(cfg);
    assert.ok(vol >= 0.04 && vol <= 0.5);
  });

  // ---- 3. Kaynak kod bağlantı doğrulamaları ----
  const step2 = readSrc('src/components/Step2Timeline.tsx');
  const step3 = readSrc('src/components/Step3Export.tsx');

  check('Ayrı "Belgeseli Canlı İzle" düğmesi / modal artık yok', () => {
    for (const [name, src] of [['Step2Timeline', step2], ['Step3Export', step3]] as const) {
      assert.ok(!src.includes('Belgeseli Canlı İzle'), `${name}: düğme kaldırılmalı`);
      assert.ok(!src.includes('LiveDocumentaryPlayerModal'), `${name}: modal çağrısı kaldırılmalı`);
    }
    assert.ok(!fs.existsSync(path.join(BELGESELCI_ROOT, 'src/components/LiveDocumentaryPlayerModal.tsx')));
    assert.ok(fs.existsSync(path.join(BELGESELCI_ROOT, 'src/utils/livePlayerMath.ts')));
  });

  check('Yerleşik oynatıcıda 6 katman kontrolü + BGM/SFX bağlantısı', () => {
    for (const label of ['Müzik', 'Ses Efektleri', 'Görsel Efektler', 'Animasyonlar', 'Bölüm Başlığı', 'Altyazılar']) {
      assert.ok(step2.includes(`label: '${label}'`), `katman: ${label}`);
    }
    for (const key of LIVE_LAYER_KEYS) assert.ok(step2.includes(`key: '${key}'`), `anahtar: ${key}`);
    assert.ok(step2.includes('role="checkbox"'));
    assert.ok(step2.includes('useLiveStudioAudio('));
    assert.ok(step2.includes('🔇 Bu Sahneyi Sustur'));
    assert.ok(step2.includes('muteAutoSfx: true, sfxLocked: true'));
    assert.ok(step2.includes('LIVE_PLAYBACK_RATES = [1, 1.25, 1.5]'));
    assert.ok(step2.includes('whitespace-nowrap') && step2.includes('Değişenleri Tazele'));
    const hook = readSrc('src/components/useLiveStudioAudio.ts');
    assert.ok(hook.includes('fetchBrandStatus(projectSlug)'));
    assert.ok(hook.includes('resolveSceneEffectiveLiveSfx('));
    assert.ok(hook.includes('createGain') && hook.includes('getSfxPreviewUrl'));
    assert.ok(hook.includes('loop = true'));
  });

  check('v5.0.9 bileşenleri korundu', () => {
    assert.ok(fs.existsSync(path.join(BELGESELCI_ROOT, 'src/components/VisualAndAnimationPreviewModal.tsx')));
    assert.ok(fs.existsSync(path.join(BELGESELCI_ROOT, 'src/components/SceneVisualFxPopover.tsx')));
    assert.ok(step2.includes('<SceneVisualFxPopover'));
    assert.ok(step2.includes('VisualAndAnimationPreviewModal'));
  });

  check('Kılavuz kalkanları (0 CDN, >=9 svg, v4.8.2, (00:23), v5.1.0)', () => {
    const guide = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'), 'utf8');
    assert.ok(!/(?:src|href)\s*=\s*["']https?:\/\/(?:cdn|unpkg|cdnjs|fonts\.googleapis|code\.jquery|stackpath|maxcdn)/i.test(guide), '0 CDN');
    assert.ok((guide.match(/<svg\b/g) || []).length >= 9, '>=9 inline svg');
    assert.ok(guide.includes('v4.8.2'));
    assert.ok(guide.includes('(00:23)'));
    assert.ok(guide.includes('v5.1.0'));
    assert.ok(guide.includes('Seçmeli') || guide.includes('onay çipleri'));
  });

  console.log(`\nv5.1.0: ${passed} test geçti ✔`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
