/**
 * Belgesel Stüdyosu v4.8.1 — İzole Doğrulama Test Paketi
 * - 0 canlı LLM/API çağrısı
 * - Yalnızca os.tmpdir() geçici çalışma alanı kullanır ve finally bloğunda temizler
 * - projects/gobeklitepe_belgeseli/ ve media-library/ klasörlerine ASLA dokunmaz
 *
 * Doğrulananlar:
 *  (a) SceneSfxPopover.tsx ses seviyesi kaydırıcısı (-30..-4 dB), canlı önizleme ses ayarı,
 *      exportBundle.ts buildTimelineJson sfxVolumeDb clamp/serializasyonu,
 *      Step2Timeline.tsx klavye kısayolları (Space, Alt+ArrowLeft/Right) ve 🔊 SFX'li filtresi.
 *  (b) docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html: v4.8.1, >= 8 inline <svg> görsel harita,
 *      çevrimdışı anlık arama kutusu, "Ne işe yarar?" / "Basınca ne açılır?" kartları ve 0 harici CDN/URL.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTimelineJson } from '../src/utils/exportBundle.ts';
import type { TimelineScene } from '../src/types/editor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function testSfxVolumeSliderAndErgonomics(tmpRoot: string): Promise<void> {
  // 1) buildTimelineJson sfxVolumeDb & customSfx.volumeDb clamping + serialization
  const sampleScenes: TimelineScene[] = [
    {
      id: 'sc-1',
      orderNumber: 1,
      filename: 'media/scene_01.jpg',
      cleanTitle: 'Fırtına',
      startSec: 0,
      endSec: 10,
      durationSec: 10,
      renderDurationSec: 11,
      zoomDirection: 'yakinlas',
      startScale: 1,
      endScale: 1.03,
      matchedExcerpt: 'Gökyüzünde gök gürültüsü koptu.',
      sfxVolumeDb: -12,
    },
    {
      id: 'sc-2',
      orderNumber: 2,
      filename: 'media/scene_02.jpg',
      cleanTitle: 'Aşırı Yüksek Clamp',
      startSec: 10,
      endSec: 20,
      durationSec: 10,
      renderDurationSec: 11,
      zoomDirection: 'uzaklas',
      startScale: 1.03,
      endScale: 1,
      matchedExcerpt: 'Akbabalar süzüldü.',
      sfxVolumeDb: 4,
      customSfx: { path: 'events/thunder.wav', label: 'thunder.wav', volumeDb: 8 },
    },
    {
      id: 'sc-3',
      orderNumber: 3,
      filename: 'media/scene_03.jpg',
      cleanTitle: 'Aşırı Kısık Clamp',
      startSec: 20,
      endSec: 30,
      durationSec: 10,
      renderDurationSec: 10,
      zoomDirection: 'yakinlas',
      startScale: 1,
      endScale: 1.03,
      matchedExcerpt: 'Rüzgar esti.',
      sfxVolumeDb: -60,
      customSfx: { path: 'events/wind.mp3' },
    },
  ];

  const payload = buildTimelineJson('narration.mp3', 30, 0.0025, sampleScenes);
  const outPath = path.join(tmpRoot, 'timeline_v481.json');
  await fsp.writeFile(outPath, JSON.stringify(payload, null, 2), 'utf8');
  const parsed = JSON.parse(await fsp.readFile(outPath, 'utf8'));

  assert.equal(parsed.scenes[0].sfxVolumeDb, -12, 'Exact sfxVolumeDb -12 must be serialized');
  assert.equal(parsed.scenes[1].sfxVolumeDb, -4, 'sfxVolumeDb above -4 must clamp to -4');
  assert.equal(parsed.scenes[1].customSfx.volumeDb, -4, 'customSfx.volumeDb above -4 must clamp to -4');
  assert.equal(parsed.scenes[2].sfxVolumeDb, -30, 'sfxVolumeDb below -30 must clamp to -30');
  assert.equal(
    parsed.scenes[2].customSfx.volumeDb,
    -30,
    'customSfx without explicit volumeDb should inherit clamped sfxVolumeDb (-30)'
  );

  // 2) SceneSfxPopover.tsx static + logic verification
  const popoverSrc = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/SceneSfxPopover.tsx'),
    'utf8'
  );
  assert.ok(popoverSrc.includes('Ses Seviyesi'), 'SceneSfxPopover must render Ses Seviyesi slider label');
  assert.ok(popoverSrc.includes('SCENE_SFX_MIN_DB = -30'), 'Min dB must be -30');
  assert.ok(popoverSrc.includes('SCENE_SFX_MAX_DB = -4'), 'Max dB must be -4');
  assert.ok(popoverSrc.includes('-30 dB (Çok Kısık)'), 'Slider must show Çok Kısık scale anchor');
  assert.ok(popoverSrc.includes('-4 dB (Güçlü)'), 'Slider must show Güçlü scale anchor');
  assert.ok(popoverSrc.includes('↺ Varsayılan'), 'Slider must provide ↺ Varsayılan reset button');
  assert.ok(popoverSrc.includes('Math.pow(10,'), 'Preview player must scale live volume via dB gain formula');
  assert.ok(popoverSrc.includes('disabled={isMuted}'), 'Slider must be disabled when scene SFX is muted');
  assert.ok(
    popoverSrc.includes('audioRef.current.volume = dbToPreviewGain(nextDb)'),
    'Dragging slider must update live preview audio volume immediately'
  );
  assert.ok(popoverSrc.includes('sfxVolumeDb'), 'SceneSfxPopover must emit sfxVolumeDb updates');

  // 3) Step2Timeline.tsx keyboard shortcuts + 🔊 SFX'li filter verification
  const step2Src = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/Step2Timeline.tsx'),
    'utf8'
  );
  assert.ok(step2Src.includes('isContentEditable'), 'Keyboard shortcuts must ignore contentEditable focus');
  assert.ok(
    step2Src.includes("tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'"),
    'Keyboard shortcuts must ignore input/textarea/select focus'
  );
  assert.ok(
    step2Src.includes("e.code === 'Space'") && step2Src.includes('e.preventDefault()') && step2Src.includes('togglePlayPause()'),
    'Space shortcut must prevent page scroll and toggle preview play/pause'
  );
  assert.ok(
    step2Src.includes("e.altKey") && step2Src.includes("e.key === 'ArrowLeft'") && step2Src.includes("e.key === 'ArrowRight'"),
    'Alt + ArrowLeft / ArrowRight shortcuts must step between scenes'
  );
  assert.ok(
    step2Src.includes('data-testid="scene-sfx-filter-btn"') && step2Src.includes("SFX&apos;li"),
    "Step2Timeline must render the 1-click 🔊 SFX'li filter button"
  );
  assert.ok(
    step2Src.includes('onlySfxScenes') && step2Src.includes('displayedSceneEntries'),
    'Step2Timeline must filter timeline entries when 🔊 SFX filter is active'
  );

  // 4) App.tsx & editor.ts wiring
  const editorTs = await fsp.readFile(path.join(BELGESELCI_ROOT, 'src/types/editor.ts'), 'utf8');
  assert.ok(editorTs.includes('sfxVolumeDb?: number | null;'), 'TimelineScene must declare sfxVolumeDb');
  const appTsx = await fsp.readFile(path.join(BELGESELCI_ROOT, 'src/App.tsx'), 'utf8');
  assert.ok(appTsx.includes('raw.sfxVolumeDb'), 'App.tsx must hydrate sfxVolumeDb from timeline.json');

  console.log('✓ [a] SceneSfxPopover (-30..-4 dB + live gain), buildTimelineJson clamp, Step2Timeline shortcuts & 🔊 SFX filter OK');
}

async function testOfflineIllustratedManualV481(): Promise<void> {
  const manualPath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
  assert.ok(fs.existsSync(manualPath), 'Offline manual must exist');
  const html = await fsp.readFile(manualPath, 'utf8');

  assert.ok(html.includes('v4.8.1'), 'Manual must reflect v4.8.1');

  const svgMatches = html.match(/<svg\b/gi) || [];
  assert.ok(
    svgMatches.length >= 8,
    `Manual must contain at least 8 inline <svg> illustrations (found ${svgMatches.length})`
  );

  assert.ok(html.includes('id="guideSearch"'), 'Manual must include live offline search box');
  assert.ok(html.includes('Düğme veya özellik ara'), 'Manual search placeholder must guide directors');
  assert.ok(html.includes('Ne işe yarar?'), 'Manual must include "Ne işe yarar?" action cards');
  assert.ok(html.includes('Basınca ne açılır?'), 'Manual must include "Basınca ne açılır?" action cards');
  assert.ok(html.includes('Ses Seviyesi'), 'Manual must document the per-scene Ses Seviyesi slider');
  assert.ok(html.includes("🔊 SFX'li"), "Manual must document the 🔊 SFX'li 1-click filter");
  assert.ok(html.includes('Klavye Kısayolları'), 'Manual must include Keyboard Shortcuts visual reference');

  // Strict 0-CDN / 0 external URL check
  assert.equal(
    /https?:\/\//i.test(html),
    false,
    'Offline manual must contain ZERO external http(s):// URLs'
  );

  console.log(`✓ [b] Offline v4.8.1 illustrated director manual OK (${svgMatches.length} inline SVGs, 0 external URLs)`);
}

async function main(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v481_test_'));
  try {
    await testSfxVolumeSliderAndErgonomics(tmpRoot);
    await testOfflineIllustratedManualV481();
    console.log('\n✅ ALL v4.8.1 SFX Volume, Ergonomics & Illustrated Manual Tests PASSED (0 live LLM calls, temp cleaned).');
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ v4.8.1 test suite failed:', err);
  process.exit(1);
});
