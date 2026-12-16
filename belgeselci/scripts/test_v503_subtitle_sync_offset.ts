/**
 * Belgesel Stüdyosu v5.0.3 — İzole 0-LLM TypeScript Testi:
 * Kinetik & Seçme Altyazı Kulak-Senkron İnce Ayarı (`subtitleSyncOffsetSec`).
 *
 * Doğrular:
 *   1. `clampSubtitleSyncOffsetSec` aralık sınırları (`-0.60 .. +0.60`), varsayılan (`+0.22`),
 *      `0.0` / `-0.0` ve geçersiz giriş korumaları.
 *   2. `buildTimelineJson` serileştirmesi (`+0.22` varsayılan, `+0.35` özel, `±clamp`) ve
 *      `os.tmpdir()` içinde atomik `timeline.json` yaz/oku tutarlılığı.
 *   3. `studioDefaults.ts` (`updateStudioDefaults` + `readStudioDefaults`) kalıcılık döngüsü.
 *   4. `kineticSubtitles.ts` (`applySubtitleSyncOffsetSec` + `findActiveKineticState`) canlı önizleme ofset uyumu.
 *   5. `Step3Export.tsx`, `server.ts` (`BRAND_INTRO_CACHE_VERSION = 'v4.8.2'`, `allowFlashFallback: false`) ve
 *      `docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html` (`v5.0.3`, `0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`) kalkan kontrolleri.
 *
 * Tüm dosya I/O yalnızca `os.tmpdir()` altında çalışır ve `finally` bloğunda temizlenir. 0 canlı LLM çağrısı.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_SUBTITLE_SYNC_OFFSET_SEC,
  MAX_SUBTITLE_SYNC_OFFSET_SEC,
  MIN_SUBTITLE_SYNC_OFFSET_SEC,
  SUBTITLE_SYNC_OFFSET_STEP_SEC,
  clampSubtitleSyncOffsetSec,
  type TimelineScene,
} from '../src/types/editor.ts';
import { buildTimelineJson } from '../src/utils/exportBundle.ts';
import {
  applySubtitleSyncOffsetSec,
  findActiveKineticState,
  type KineticCueGroup,
} from '../src/utils/kineticSubtitles.ts';
import {
  DEFAULT_STUDIO_DEFAULTS,
  readStudioDefaults,
  updateStudioDefaults,
} from '../server/studioDefaults.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_DIR, '..');

function approx(actual: number, expected: number, label: string, tol = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected}, got ${actual}`
  );
}

function testClampAndConstants(): void {
  approx(DEFAULT_SUBTITLE_SYNC_OFFSET_SEC, 0.22, 'DEFAULT_SUBTITLE_SYNC_OFFSET_SEC');
  approx(MIN_SUBTITLE_SYNC_OFFSET_SEC, -0.6, 'MIN_SUBTITLE_SYNC_OFFSET_SEC');
  approx(MAX_SUBTITLE_SYNC_OFFSET_SEC, 0.6, 'MAX_SUBTITLE_SYNC_OFFSET_SEC');
  approx(SUBTITLE_SYNC_OFFSET_STEP_SEC, 0.05, 'SUBTITLE_SYNC_OFFSET_STEP_SEC');
  approx(DEFAULT_STUDIO_DEFAULTS.subtitleSyncOffsetSec ?? -99, 0.22, 'DEFAULT_STUDIO_DEFAULTS');

  approx(clampSubtitleSyncOffsetSec(undefined), 0.22, 'undefined -> 0.22');
  approx(clampSubtitleSyncOffsetSec(null), 0.22, 'null -> 0.22');
  approx(clampSubtitleSyncOffsetSec(''), 0.22, 'empty string -> 0.22');
  approx(clampSubtitleSyncOffsetSec(Number.NaN), 0.22, 'NaN -> 0.22');
  approx(clampSubtitleSyncOffsetSec(true), 0.22, 'bool -> 0.22');

  approx(clampSubtitleSyncOffsetSec(0.35), 0.35, '+0.35');
  approx(clampSubtitleSyncOffsetSec(-0.35), -0.35, '-0.35');
  approx(clampSubtitleSyncOffsetSec(0), 0, '0');
  assert.equal(Object.is(clampSubtitleSyncOffsetSec(-0), -0), false, '-0 normalized to +0');
  approx(clampSubtitleSyncOffsetSec(1.75), 0.6, 'upper clamp +0.60');
  approx(clampSubtitleSyncOffsetSec(-2.25), -0.6, 'lower clamp -0.60');
}

function testKineticPreviewTiming(): void {
  approx(applySubtitleSyncOffsetSec(10.0, 0.22), 10.22, 'apply +0.22');
  approx(applySubtitleSyncOffsetSec(10.0, 0.35), 10.35, 'apply +0.35');
  approx(applySubtitleSyncOffsetSec(0.1, -0.4), 0.0, 'lower clamp at 0');
  approx(applySubtitleSyncOffsetSec(59.9, 0.35, 60.0), 60.0, 'upper clamp at maxSec');

  const sampleGroups: KineticCueGroup[] = [
    {
      id: 'cue-0',
      startSec: 10.0,
      endSec: 11.4,
      text: 'TAŞIN HAFIZASI',
      segmentIndex: 0,
      sceneIndex: 0,
      highlightScore: 90,
      highlightReasons: ['test'],
      isHighlight: true,
      words: [
        { text: 'TAŞIN', startSec: 10.0, endSec: 10.6, segmentIndex: 0 },
        { text: 'HAFIZASI', startSec: 10.6, endSec: 11.4, segmentIndex: 0 },
      ],
    },
  ];

  // With 0 offset: active at 10.05s on word 0
  const rawState = findActiveKineticState(sampleGroups, 10.05, 0);
  assert.ok(rawState, 'raw 0s offset active at 10.05s');
  assert.equal(rawState?.activeWordIndex, 0);

  // With +0.22s offset: 10.05s is BEFORE shifted start (10.22s), so null
  assert.equal(findActiveKineticState(sampleGroups, 10.05, 0.22), null, 'not yet active at 10.05s with +0.22s');
  const shiftedDef = findActiveKineticState(sampleGroups, 10.25, 0.22);
  assert.ok(shiftedDef, 'active at 10.25s with +0.22s');
  assert.equal(shiftedDef?.activeWordIndex, 0);

  // With +0.35s offset: word 1 ('HAFIZASI', raw 10.6..11.4 -> synced 10.95..11.75) active at 11.60s
  assert.equal(findActiveKineticState(sampleGroups, 10.25, 0.35), null, 'not active at 10.25s with +0.35s');
  const shiftedCustom = findActiveKineticState(sampleGroups, 11.6, 0.35);
  assert.ok(shiftedCustom, 'active at 11.60s with +0.35s');
  assert.equal(shiftedCustom?.activeWordIndex, 1);
}

async function testTimelineJsonAndStudioDefaultsPersistence(tmpDir: string): Promise<void> {
  const sampleScenes: TimelineScene[] = [
    {
      id: 'scene-1',
      orderNumber: 1,
      filename: '01_test.jpg',
      cleanTitle: 'Test Sahne',
      startSec: 0,
      endSec: 12,
      durationSec: 12,
      renderDurationSec: 12,
      zoomDirection: 'yakinlas',
      startScale: 1.0,
      endScale: 1.08,
      matchedExcerpt: 'Test açılış cümlesi',
      mediaType: 'ai_image',
      status: 'ready',
    },
  ];

  // Default (+0.22)
  const tlDefault = buildTimelineJson('narration.mp3', 12, 0.03, sampleScenes);
  approx(tlDefault.subtitleSyncOffsetSec ?? -99, 0.22, 'timeline.json default +0.22');

  // Custom (+0.35)
  const tlCustom = buildTimelineJson(
    'narration.mp3',
    12,
    0.03,
    sampleScenes,
    true,
    undefined,
    true,
    [{ id: 'ch-1', startSec: 6, durationSec: 5.0, title: 'Bölüm 1' }],
    undefined,
    [],
    undefined,
    'highlights',
    true,
    undefined,
    undefined,
    true,
    'subtle',
    true,
    true,
    undefined,
    undefined,
    undefined,
    0.35
  );
  approx(tlCustom.subtitleSyncOffsetSec ?? -99, 0.35, 'timeline.json custom +0.35');

  // Clamped (+2.5 -> +0.60, -2.5 -> -0.60)
  const tlClampedHigh = buildTimelineJson(
    'narration.mp3', 12, 0.03, sampleScenes,
    false, undefined, false, [], undefined, [], undefined, 'off', false,
    undefined, undefined, true, 'subtle', true, true, undefined, undefined, undefined,
    2.5
  );
  approx(tlClampedHigh.subtitleSyncOffsetSec ?? -99, 0.6, 'timeline.json upper clamp +0.60');

  const tlClampedLow = buildTimelineJson(
    'narration.mp3', 12, 0.03, sampleScenes,
    false, undefined, false, [], undefined, [], undefined, 'off', false,
    undefined, undefined, true, 'subtle', true, true, undefined, undefined, undefined,
    -2.5
  );
  approx(tlClampedLow.subtitleSyncOffsetSec ?? -99, -0.6, 'timeline.json lower clamp -0.60');

  // Disk write / reload round-trip in tmpDir
  const tlPath = path.join(tmpDir, 'timeline.json');
  await fs.writeFile(tlPath, JSON.stringify(tlCustom, null, 2), 'utf-8');
  const parsed = JSON.parse(await fs.readFile(tlPath, 'utf-8')) as { subtitleSyncOffsetSec?: number };
  approx(clampSubtitleSyncOffsetSec(parsed.subtitleSyncOffsetSec), 0.35, 'timeline.json disk round-trip');

  // studio-defaults.json round-trip in tmpDir
  const defaultsPath = path.join(tmpDir, 'studio-defaults.json');
  const initialRead = await readStudioDefaults(defaultsPath);
  approx(initialRead.defaults.subtitleSyncOffsetSec ?? -99, 0.22, 'initial studio defaults +0.22');

  const updated = await updateStudioDefaults(defaultsPath, { subtitleSyncOffsetSec: 0.35 });
  approx(updated.subtitleSyncOffsetSec ?? -99, 0.35, 'updated studio defaults +0.35');

  const reread = await readStudioDefaults(defaultsPath);
  approx(reread.defaults.subtitleSyncOffsetSec ?? -99, 0.35, 'reread studio defaults +0.35');

  const clampedUpdate = await updateStudioDefaults(defaultsPath, { subtitleSyncOffsetSec: 9.9 });
  approx(clampedUpdate.subtitleSyncOffsetSec ?? -99, 0.6, 'studio defaults upper clamp +0.60');
}

async function testUiServerAndGuideGuards(): Promise<void> {
  const step3Src = await fs.readFile(
    path.join(BELGESELCI_DIR, 'src', 'components', 'Step3Export.tsx'),
    'utf-8'
  );
  assert.ok(step3Src.includes('⏱️ Altyazı Senkron Ayarı'), 'Step3Export has compact sync label');
  assert.ok(step3Src.includes('↺ +0.22 sn'), 'Step3Export has one-click +0.22 sn reset button');
  assert.ok(step3Src.includes('MIN_SUBTITLE_SYNC_OFFSET_SEC'), 'Step3Export uses MIN constant');
  assert.ok(step3Src.includes('MAX_SUBTITLE_SYNC_OFFSET_SEC'), 'Step3Export uses MAX constant');
  assert.ok(step3Src.includes('SUBTITLE_SYNC_OFFSET_STEP_SEC'), 'Step3Export uses STEP constant');

  const serverSrc = await fs.readFile(path.join(BELGESELCI_DIR, 'server.ts'), 'utf-8');
  assert.ok(
    serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
    'server.ts preserves BRAND_INTRO_CACHE_VERSION = v4.8.2'
  );
  assert.ok(
    serverSrc.includes('allowFlashFallback: false'),
    'server.ts preserves allowFlashFallback: false'
  );
  assert.ok(
    serverSrc.includes('subtitleSyncOffsetSec'),
    'server.ts exposes subtitleSyncOffsetSec on load-timeline'
  );

  const guideHtml = await fs.readFile(
    path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
    'utf-8'
  );
  assert.ok(guideHtml.includes('v5.0.3'), 'Guide includes v5.0.3');
  assert.ok(guideHtml.includes('subtitleSyncOffsetSec'), 'Guide documents subtitleSyncOffsetSec');
  assert.ok(guideHtml.includes('v4.8.2'), 'Guide preserves v4.8.2');
  assert.ok(guideHtml.includes('(00:23)'), 'Guide preserves (00:23)');
  const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
  assert.ok(svgCount >= 9, `Guide must retain >= 9 inline <svg> diagrams, found ${svgCount}`);
  assert.equal(
    /<(?:script|link)\b[^>]*(?:src|href)=["']https?:\/\//i.test(guideHtml),
    false,
    'Guide must remain 0 CDN (no external script/link)'
  );
}

async function main(): Promise<void> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'belgesel-v503-sub-sync-'));
  try {
    testClampAndConstants();
    testKineticPreviewTiming();
    await testTimelineJsonAndStudioDefaultsPersistence(tmpDir);
    await testUiServerAndGuideGuards();
    console.log('OK: test_v503_subtitle_sync_offset.ts — all assertions passed (0 LLM calls, tmp cleaned).');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FAIL: test_v503_subtitle_sync_offset.ts', err);
  process.exit(1);
});
