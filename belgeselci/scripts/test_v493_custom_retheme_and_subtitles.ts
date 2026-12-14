/**
 * Belgesel Stüdyosu v4.9.3 — custom_html 0-LLM Tema/0px Blur + Çakışmasız Çift Altyazı İzole Test Paketi
 * - 0 canlı LLM/API çağrısı
 * - Yalnızca os.tmpdir() altında geçici klasör kullanır ve finally bloğunda temizler
 * - projects/gobeklitepe_belgeseli/, projects/baal_belgeseli/, media-library/ ve brand_intro.html ASLA dokunulmaz
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MOTION_THEMES,
  rethemeAndSharpenCustomHtml,
} from '../server/motionThemes.ts';
import {
  loadDiskSelectiveSubtitles,
  parseDiskSubtitlesSrtToEntries,
  rethemeProjectCustomHtmlFilesOnDisk,
} from '../server.ts';
import { buildTimelineJson } from '../src/utils/exportBundle.ts';
import { DEFAULT_CHAPTER_TITLE_STYLE, DEFAULT_SUBTITLE_STYLE } from '../src/types/editor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function testCustomHtmlRethemeAndBlurSharpen(tmpRoot: string): Promise<void> {
  const sampleHtml = `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <title>Baal Tapınak İnfografiği</title>
  <style>
    body { background: #05080e; color: #F4EEE1; }
    .card {
      background: #121824;
      border: 1px solid #d4af37;
      box-shadow: 0 0 20px rgba(217, 160, 67, 0.4);
      backdrop-filter: blur(10px);
    }
    .headline { color: #F8FAFC; border-left: 4px solid #d9a043; filter: blur(28px); }
    .chip { color: #f5c451; background: rgba(245, 158, 11, 0.22); }
  </style>
</head>
<body>
  <div class="card">
    <h1 class="headline">Kenan Mitolojisi</h1>
    <span class="chip">M.Ö. 1400</span>
  </div>
  <script>
    window.setTime = (t, d) => {
      const p = Math.min(1, t / d);
      document.querySelector('.headline').style.filter = \`blur(\${(1 - p) * 22}px)\`;
    };
  </script>
</body>
</html>`;

  const terracotta = MOTION_THEMES.terracotta_sand;
  const converted = rethemeAndSharpenCustomHtml(
    sampleHtml,
    'terracotta_sand',
    'custom_scene_05.html'
  );

  assert.ok(
    converted.includes('id="cinema-theme-override"') &&
      converted.includes('data-theme-id="terracotta_sand"'),
    'rethemeAndSharpenCustomHtml must inject #cinema-theme-override for terracotta_sand'
  );
  assert.equal(converted.toLowerCase().includes('#d4af37'), false, '#d4af37 must be remapped');
  assert.equal(converted.toLowerCase().includes('#d9a043'), false, '#d9a043 must be remapped');
  assert.equal(converted.toLowerCase().includes('#f5c451'), false, '#f5c451 must be remapped');
  assert.ok(converted.includes(terracotta.accent), 'Terracotta accent must be applied');
  assert.ok(converted.includes(terracotta.bg), 'Terracotta bg must replace #05080e');
  assert.ok(converted.includes('rgba(201, 93, 58, 0.4)'), 'Gold rgba must remap to terracotta RGB');
  assert.ok(converted.includes('#F4EEE1') && converted.includes('#F8FAFC'), 'Readable ink colors must remain intact');
  assert.equal(converted.includes('blur(28px)'), false, 'filter: blur(28px) must be reduced to 0px');
  assert.equal(converted.includes('* 22}px'), false, 'Dynamic JS blur(>4px) must be reduced to 0px');
  assert.ok(converted.includes('filter: blur(0px);'), 'Sharpened blur must be 0px');
  assert.ok(converted.includes('backdrop-filter: blur(10px);'), 'backdrop-filter must remain intact');

  // Verify brand_intro.html is strictly untouched
  const brandIntroPath = path.join(REPO_ROOT, 'motion-engine', 'templates', 'brand_intro.html');
  const brandHtml = await fsp.readFile(brandIntroPath, 'utf8');
  const brandOut = rethemeAndSharpenCustomHtml(brandHtml, 'terracotta_sand', 'brand_intro.html');
  assert.equal(brandOut, brandHtml, 'brand_intro.html MUST remain byte-for-byte untouched');

  // Verify rethemeProjectCustomHtmlFilesOnDisk writes updated custom_html safely inside tmpRoot
  const fakeProjDir = path.join(tmpRoot, 'proj_custom_retheme');
  const motionDir = path.join(fakeProjDir, 'media', 'motion');
  await fsp.mkdir(motionDir, { recursive: true });
  const customFile = path.join(motionDir, 'custom_scene_1.html');
  await fsp.writeFile(customFile, sampleHtml, 'utf8');

  const updatedCount = await rethemeProjectCustomHtmlFilesOnDisk(
    fakeProjDir,
    [
      {
        id: 'scene_1',
        orderNumber: 1,
        mediaType: 'motion_graphic',
        motionSpec: {
          template: 'custom_html',
          customHtmlPath: 'media/motion/custom_scene_1.html',
        },
      },
    ],
    'emerald_papyrus'
  );
  assert.equal(updatedCount, 1, 'rethemeProjectCustomHtmlFilesOnDisk must update 1 custom_html file');
  const diskHtml = await fsp.readFile(customFile, 'utf8');
  assert.ok(diskHtml.includes(MOTION_THEMES.emerald_papyrus.accent), 'Disk custom_html must have emerald_papyrus accent');
  assert.equal(diskHtml.includes('blur(28px)'), false, 'Disk custom_html must have 0 heavy blur warnings');

  console.log('✓ [1] TS rethemeAndSharpenCustomHtml + disk retheme + brand_intro guard verified');
}

async function testAllMotionRefreshScope(): Promise<void> {
  const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');
  const step2Src = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/Step2Timeline.tsx'),
    'utf8'
  );

  // Extract motion-theme route block from server.ts
  const routeStart = serverSrc.indexOf("app.post('/api/projects/:slug/motion-theme'");
  assert.ok(routeStart > 0, 'server.ts must expose POST /api/projects/:slug/motion-theme');
  const routeSnippet = serverSrc.slice(routeStart, routeStart + 3200);
  assert.equal(
    routeSnippet.includes("if (tpl === 'custom_html') continue;"),
    false,
    'POST /api/projects/:slug/motion-theme MUST include custom_html scenes (not skip them)'
  );
  assert.ok(
    routeSnippet.includes('rethemeProjectCustomHtmlFilesOnDisk(') &&
      routeSnippet.includes('allMotionSceneIds'),
    'POST /api/projects/:slug/motion-theme must retheme disk custom_html files and return allMotionSceneIds'
  );

  // Check Step2Timeline handleSelectMotionTheme includes custom_html scenes
  const handlerStart = step2Src.indexOf('const handleSelectMotionTheme = async');
  assert.ok(handlerStart > 0, 'Step2Timeline must define handleSelectMotionTheme');
  const handlerSnippet = step2Src.slice(handlerStart, handlerStart + 1800);
  assert.equal(
    handlerSnippet.includes("sc.motionSpec?.template !== 'custom_html'"),
    false,
    'Step2Timeline handleSelectMotionTheme MUST include custom_html scenes in refresh counter'
  );
  assert.ok(
    step2Src.includes('animasyon yeni temayla') &&
      step2Src.includes('🎨 Animasyonları Yeni Temayla Tazele (3x Paralel)'),
    'Step2Timeline theme refresh banner must display all-animations count and 3x parallel refresh button'
  );

  console.log('✓ [2] Theme refresh scope covers ALL motion_graphic scenes including custom_html');
}

async function testDualSubtitlesAndDiskAutoload(tmpRoot: string): Promise<void> {
  const step2Src = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/Step2Timeline.tsx'),
    'utf8'
  );
  const step3Src = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/Step3Export.tsx'),
    'utf8'
  );
  const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');
  const appSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'src/App.tsx'), 'utf8');

  // 1) Isolated os.tmpdir() test: parseDiskSubtitlesSrtToEntries + loadDiskSelectiveSubtitles
  const projDir = path.join(tmpRoot, 'proj_disk_srt');
  await fsp.mkdir(projDir, { recursive: true });
  const sampleSrt = [
    '1\n00:00:12,000 --> 00:00:16,500\n1. Krallar 18:21 — "Ne zamana kadar iki tarafa aksayacaksınız?"',
    '2\n00:00:40,000 --> 00:00:45,000\nSaffat: 125 — "Baal\'e mi yalvarıyorsunuz?"',
    '3\n00:01:05,200 --> 00:01:10,000\nUgarit Tableti: "Bulutlara binen yüce Baal"',
  ].join('\n\n');
  await fsp.writeFile(path.join(projDir, 'subtitles.srt'), sampleSrt, 'utf8');

  const directParsed = parseDiskSubtitlesSrtToEntries(sampleSrt);
  assert.equal(directParsed.length, 3, 'parseDiskSubtitlesSrtToEntries must parse all 3 cues');
  assert.equal(directParsed[0].source, '1. Krallar 18:21');
  assert.equal(directParsed[0].kind, 'ayet');
  assert.equal(directParsed[2].source, 'Ugarit Tableti');

  const diskLoaded = await loadDiskSelectiveSubtitles(projDir);
  assert.equal(diskLoaded.length, 3, 'loadDiskSelectiveSubtitles must auto-read projects/<slug>/subtitles.srt');
  assert.equal(diskLoaded[1].startSec, 40);

  // 2) Verify Step2Timeline live preview & menu allow coexistence with Selective priority
  assert.equal(
    step2Src.includes('if (isKineticActive || !burnSubtitles'),
    false,
    'Step2Timeline activeSubtitleText must NOT be suppressed when isKineticActive is true'
  );
  assert.equal(
    step2Src.includes('{!isKineticActive && burnSubtitles && activeSubtitleText'),
    false,
    'Step2Timeline preview must NOT hide Selective .SRT when isKineticActive is true'
  );
  assert.ok(
    step2Src.includes('const hasActiveSelectiveSubtitleNow = Boolean(burnSubtitles && activeSubtitleText);') &&
      step2Src.includes('{isKineticActive && activeKineticState && !hasActiveSelectiveSubtitleNow && (') &&
      step2Src.includes('{hasActiveSelectiveSubtitleNow && ('),
    'Step2Timeline preview must prioritize Selective subtitle on collision seconds and hide Kinetic during that exact second'
  );
  assert.ok(
    step2Src.includes('Seçme Altyazılar (.SRT)'),
    'Step2Timeline subtitle menu must expose independent Seçme Altyazılar (.SRT) toggle'
  );

  // 3) Verify Step3Export & buildTimelineJson allow both burnSubtitles=true and kineticSubtitleMode='highlights'
  assert.equal(
    step3Src.includes('const effectiveBurnSubtitles = !effectiveKineticSubtitles &&'),
    false,
    'Step3Export must NOT cancel effectiveBurnSubtitles when kinetic mode is active'
  );
  const dualTimeline = buildTimelineJson(
    'input.mp3',
    120,
    0.0025,
    [],
    true,
    DEFAULT_SUBTITLE_STYLE,
    false,
    [],
    DEFAULT_CHAPTER_TITLE_STYLE,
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
    'terracotta_sand'
  );
  assert.equal(
    dualTimeline.burnSubtitles,
    true,
    'buildTimelineJson must preserve burnSubtitles=true even when kineticSubtitleMode=highlights'
  );
  assert.equal(
    dualTimeline.kineticSubtitleMode,
    'highlights',
    'buildTimelineJson must preserve kineticSubtitleMode=highlights alongside burnSubtitles=true'
  );

  // 4) Verify server.ts load-timeline and App.tsx hydrate disk subtitles.srt automatically
  assert.ok(
    serverSrc.includes('const diskSelectiveSubtitles = await loadDiskSelectiveSubtitles(projectDir);') &&
      serverSrc.includes('hasDiskSubtitlesSrt:'),
    'server.ts GET /api/projects/:slug/load-timeline must auto-load disk subtitles.srt'
  );
  assert.ok(
    appSrc.includes('res.selectiveSubtitles') && appSrc.includes('diskRes.selectiveSubtitles'),
    'App.tsx must hydrate selectiveSubtitles returned from disk subtitles.srt'
  );

  console.log('✓ [3] Dual selective + kinetic subtitles coexistence, collision priority, and disk subtitles.srt auto-load verified');
}

async function testOfflineManualAndGuardrails(): Promise<void> {
  const manualPath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
  assert.ok(fs.existsSync(manualPath), 'Offline manual must exist');
  const html = await fsp.readFile(manualPath, 'utf8');

  assert.equal(/https?:\/\//i.test(html), false, 'Offline manual must have 0 external CDN URLs');
  const svgMatches = html.match(/<svg\b/gi) || [];
  assert.ok(svgMatches.length >= 9, `Offline manual must have >= 9 inline <svg> (found ${svgMatches.length})`);
  for (const marker of ['v4.9.3', 'v4.9.2', 'v4.8.2', '(00:23)']) {
    assert.ok(html.includes(marker), `Offline manual must contain "${marker}"`);
  }

  const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');
  assert.ok(
    serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"),
    "server.ts must preserve BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"
  );
  assert.ok(
    serverSrc.includes('allowFlashFallback: false'),
    'server.ts must preserve allowFlashFallback: false'
  );

  console.log(`✓ [4] Offline manual (v4.9.3, 0 CDN, ${svgMatches.length} inline <svg>) & server.ts guardrails verified`);
}

async function main(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v493_'));
  try {
    await testCustomHtmlRethemeAndBlurSharpen(tmpRoot);
    await testAllMotionRefreshScope();
    await testDualSubtitlesAndDiskAutoload(tmpRoot);
    await testOfflineManualAndGuardrails();
    console.log('\n✅ ALL v4.9.3 Custom Retheme & Dual Subtitle Tests PASSED (0 live LLM calls, temp cleaned).');
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ v4.9.3 test suite failed:', err);
  process.exit(1);
});
