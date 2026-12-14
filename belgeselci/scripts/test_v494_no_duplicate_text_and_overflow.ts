/**
 * Belgesel Stüdyosu v4.9.4 — 0-LLM Çift-Metin Bastırma Kalkanı & custom_html Sağ-Kenar Taşma CSS Kalkanı
 * İzole TS Doğrulama Test Paketi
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
  buildSuppressedOverlayWindows,
  filterAssContentAgainstMotionScenes,
  filterSrtContentAgainstMotionScenes,
  sceneSuppressesOverlaySubtitles,
  type SubtitleOverlapSceneLike,
} from '../src/utils/subtitleOverlapShield.ts';
import {
  MOTION_THEME_IDS,
  buildMotionThemeOverrideStyle,
  rethemeAndSharpenCustomHtml,
} from '../server/motionThemes.ts';
import { computeRenderSubtitleOverlapShieldSummary } from '../server.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function testSubtitleOverlapShieldCore(tmpRoot: string): Promise<void> {
  const quoteText = "Samiriye'nin Yahve'si ve onun Aşera'sı sizi kutsasın.";

  // 1) #59 custom_html (Kuntillet Acrud) -> ALWAYS suppresses both Selective and Kinetic
  const scene59CustomHtml: SubtitleOverlapSceneLike = {
    id: 'sc_59',
    orderNumber: 59,
    mediaType: 'motion_graphic',
    startSec: 200,
    endSec: 212,
    motionSpec: {
      template: 'custom_html',
      customHtmlPath: 'media/motion/custom_scene_59.html',
    },
  };
  assert.equal(
    sceneSuppressesOverlaySubtitles(scene59CustomHtml, quoteText),
    true,
    '#59 custom_html must suppress Selective subtitle'
  );
  assert.equal(
    sceneSuppressesOverlaySubtitles(scene59CustomHtml, 'Herhangi bir kinetik vurgu cümlesi'),
    true,
    '#59 custom_html must also suppress Kinetic overlay regardless of exact wording'
  );

  // 2) highlighter_doc and quote_card -> ALWAYS suppress both Selective and Kinetic
  const highlighterScene: SubtitleOverlapSceneLike = {
    id: 'sc_14',
    orderNumber: 14,
    mediaType: 'motion_graphic',
    startSec: 40,
    endSec: 50,
    motionSpec: {
      template: 'highlighter_doc',
      data: { excerpt: quoteText, sourceLabel: 'Kuntillet Acrud' },
    },
  };
  const quoteCardScene: SubtitleOverlapSceneLike = {
    id: 'sc_22',
    orderNumber: 22,
    mediaType: 'motion_graphic',
    startSec: 70,
    endSec: 78,
    motionSpec: {
      template: 'quote_card',
      data: { quote: 'Bulutlara binen yüce Baal', author: 'Ugarit Tableti' },
    },
  };
  assert.equal(
    sceneSuppressesOverlaySubtitles(highlighterScene, quoteText),
    true,
    'highlighter_doc must suppress overlay subtitles'
  );
  assert.equal(
    sceneSuppressesOverlaySubtitles(quoteCardScene, 'Bulutlara binen yüce Baal'),
    true,
    'quote_card must suppress overlay subtitles'
  );

  // 3) Normal ai_image and ai_video -> NEVER suppressed (even if same text)
  const aiImageScene: SubtitleOverlapSceneLike = {
    id: 'sc_60',
    orderNumber: 60,
    mediaType: 'ai_image',
    startSec: 212,
    endSec: 222,
  };
  const aiVideoScene: SubtitleOverlapSceneLike = {
    id: 'sc_61',
    orderNumber: 61,
    mediaType: 'ai_video',
    startSec: 222,
    endSec: 230,
  };
  assert.equal(
    sceneSuppressesOverlaySubtitles(aiImageScene, quoteText),
    false,
    'ai_image scene must freely show Selective/Kinetic subtitles'
  );
  assert.equal(
    sceneSuppressesOverlaySubtitles(aiVideoScene, quoteText),
    false,
    'ai_video scene must freely show Selective/Kinetic subtitles'
  );

  // 4) Visual motion template (living_photo): suppresses ONLY when text meaningfully overlaps
  const livingPhotoScene: SubtitleOverlapSceneLike = {
    id: 'sc_31',
    orderNumber: 31,
    mediaType: 'motion_graphic',
    startSec: 110,
    endSec: 120,
    motionSpec: {
      template: 'living_photo',
      data: {
        imagePath: 'media/images/31_kuntillet.jpg',
        title: "Kuntillet Acrud Yazıtı: Samiriye'nin Yahve'si ve Aşera'sı",
        subtitle: 'Sizi kutsasın ve korusun',
      },
    },
  };
  assert.equal(
    sceneSuppressesOverlaySubtitles(livingPhotoScene, quoteText),
    true,
    'living_photo MUST suppress when motionSpec.data text meaningfully overlaps subtitle text'
  );
  assert.equal(
    sceneSuppressesOverlaySubtitles(
      livingPhotoScene,
      'Arkeologlar çölde kırık çömlek parçalarını topladı.'
    ),
    false,
    'living_photo MUST allow unrelated subtitles with no text overlap'
  );

  // 5) buildSuppressedOverlayWindows + SRT/ASS filtering + server summary in os.tmpdir()
  const scenes: SubtitleOverlapSceneLike[] = [
    highlighterScene,
    quoteCardScene,
    livingPhotoScene,
    scene59CustomHtml,
    aiImageScene,
    aiVideoScene,
  ];
  const windows = buildSuppressedOverlayWindows(scenes);
  assert.equal(windows.length, 4, 'Should build 4 motion suppression windows (3 always + 1 text_overlap)');

  const sampleSrt = [
    '1\n00:00:42,000 --> 00:00:47,000\nSamiriye\'nin Yahve\'si ve onun Aşera\'sı sizi kutsasın.',
    '2\n00:01:52,000 --> 00:01:57,000\nSamiriye\'nin Yahve\'si ve Aşera\'sı sizi kutsasın.',
    '3\n00:03:22,000 --> 00:03:29,000\nKuntillet Acrud: "Samiriye\'nin Yahve\'si ve onun Aşera\'sı sizi kutsasın."',
    '4\n00:03:34,000 --> 00:03:39,000\n1. Krallar 18:21 — "Ne zamana kadar iki tarafa aksayacaksınız?"',
    '5\n00:03:43,000 --> 00:03:48,000\nSaffat 125 — "Baal\'e mi yalvarıyorsunuz?"',
  ].join('\n\n');

  const sampleAss = [
    '[Script Info]',
    'ScriptType: v4.00+',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:43.00,0:00:46.00,Kinetic,,0,0,0,,{\\c&H2EB8F5&}Samiriye Yahve Aşera',
    'Dialogue: 0,0:01:12.00,0:01:15.00,Kinetic,,0,0,0,,Bulutlara binen yüce Baal',
    'Dialogue: 0,0:03:24.00,0:03:28.00,Kinetic,,0,0,0,,Kuntillet Acrud yazıtlı küpü',
    'Dialogue: 0,0:03:35.00,0:03:38.00,Kinetic,,0,0,0,,Kenan tapınakları ayakta duruyordu',
    'Dialogue: 0,0:03:44.00,0:03:47.00,Kinetic,,0,0,0,,Fırtına bulutları yükseliyordu',
  ].join('\n');

  const srtRes = filterSrtContentAgainstMotionScenes(sampleSrt, scenes);
  assert.equal(srtRes.suppressed, 3, 'SRT cues during highlighter_doc, overlapping living_photo, and custom_html must be suppressed');
  assert.equal(srtRes.kept, 2, 'SRT cues during ai_image and ai_video must be kept');
  assert.ok(srtRes.content.includes('1. Krallar 18:21'), 'ai_image SRT cue preserved');
  assert.ok(srtRes.content.includes('Saffat 125'), 'ai_video SRT cue preserved');
  assert.equal(srtRes.content.includes('Kuntillet Acrud'), false, '#59 custom_html SRT cue removed');

  const assRes = filterAssContentAgainstMotionScenes(sampleAss, scenes);
  assert.equal(assRes.suppressed, 3, 'ASS kinetic lines during highlighter_doc, quote_card, and custom_html must be suppressed');
  assert.equal(assRes.kept, 2, 'ASS kinetic lines during ai_image and ai_video must be kept');
  assert.ok(assRes.content.includes('Kenan tapınakları ayakta duruyordu'));
  assert.ok(assRes.content.includes('Fırtına bulutları yükseliyordu'));

  // Test server preflight summary inside os.tmpdir() with real custom_scene_59.html on disk
  const fakeProj = path.join(tmpRoot, 'proj_v494_shield');
  await fsp.mkdir(path.join(fakeProj, 'media', 'motion'), { recursive: true });
  await fsp.writeFile(
    path.join(fakeProj, 'media', 'motion', 'custom_scene_59.html'),
    '<html><body><h1>Kuntillet Acrud</h1><p>Samiriye\'nin Yahve\'si ve onun Aşera\'sı sizi kutsasın.</p></body></html>',
    'utf-8'
  );
  const summary = await computeRenderSubtitleOverlapShieldSummary(
    fakeProj,
    scenes,
    sampleSrt,
    sampleAss
  );
  assert.equal(summary.suppressedWindowCount, 4);
  assert.equal(summary.srtSuppressed, 3);
  assert.equal(summary.srtKept, 2);
  assert.equal(summary.assSuppressed, 3);
  assert.equal(summary.assKept, 2);

  console.log('✓ [1] subtitleOverlapShield + Step2Timeline/server preflight verified');
}

async function testCustomHtmlOverflowShieldAllThemes(): Promise<void> {
  const sampleCustomHtml = `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <title>Kuntillet Acrud Yazıtlı Küpü</title>
  <style>
    body { margin: 0; background: #080b11; color: #F4EEE1; }
    .stage { width: 1920px; height: 1080px; display: grid; grid-template-columns: 1fr 1fr; }
    .right-panel { padding: 32px; }
  </style>
</head>
<body>
  <div class="stage">
    <div class="panel">PITHOS A • KUTSAL KUTSANMA YAZITI</div>
    <div class="right-panel"><div class="card">Farklı olarak Aşera adı da anılır.</div></div>
  </div>
</body>
</html>`;

  for (const themeId of MOTION_THEME_IDS) {
    const styleBlock = buildMotionThemeOverrideStyle(themeId);
    assert.ok(
      styleBlock.includes('id="cinema-theme-override"') &&
        styleBlock.includes(`data-theme-id="${themeId}"`),
      `buildMotionThemeOverrideStyle must tag theme ${themeId}`
    );
    assert.ok(
      styleBlock.includes('max-width: 1920px;') &&
        styleBlock.includes('max-height: 1080px;') &&
        styleBlock.includes('overflow: hidden !important;') &&
        styleBlock.includes('box-sizing: border-box !important;'),
      `Overflow root guard missing for ${themeId}`
    );
    assert.ok(
      styleBlock.includes('*, *::before, *::after { box-sizing: border-box; }') &&
        styleBlock.includes('min-width: 0;') &&
        styleBlock.includes('max-width: 100%;') &&
        styleBlock.includes('overflow-wrap: break-word;') &&
        styleBlock.includes('max-width: 100vw;'),
      `Flex/grid min-width/word-wrap/100vw overflow shield missing for ${themeId}`
    );

    const out = rethemeAndSharpenCustomHtml(sampleCustomHtml, themeId, 'custom_scene_59.html');
    assert.ok(
      out.includes('id="cinema-theme-override"') &&
        out.includes(`data-theme-id="${themeId}"`) &&
        out.includes('overflow-wrap: break-word;') &&
        out.includes('min-width: 0;'),
      `rethemeAndSharpenCustomHtml MUST inject overflow shield for theme ${themeId} (including gold_obsidian!)`
    );
  }

  // Ensure brand_intro.html stays 100% untouched
  const brandIntroPath = path.join(REPO_ROOT, 'motion-engine', 'templates', 'brand_intro.html');
  const brandHtml = await fsp.readFile(brandIntroPath, 'utf8');
  assert.equal(
    rethemeAndSharpenCustomHtml(brandHtml, 'gold_obsidian', 'brand_intro.html'),
    brandHtml,
    'brand_intro.html MUST remain byte-for-byte untouched'
  );

  console.log(`✓ [2] motionThemes.ts #cinema-theme-override right-edge overflow shield verified across all ${MOTION_THEME_IDS.length} themes (incl. gold_obsidian)`);
}

async function testPreviewHarnessManualAndGuardrails(): Promise<void> {
  // Step2Timeline live preview wiring
  const step2Src = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/Step2Timeline.tsx'),
    'utf8'
  );
  assert.ok(
    step2Src.includes("from '../utils/subtitleOverlapShield'") &&
      step2Src.includes('sceneSuppressesOverlaySubtitles(activeScene, kineticText)') &&
      step2Src.includes('sceneSuppressesOverlaySubtitles(activeScene, candidate)'),
    'Step2Timeline.tsx must wire sceneSuppressesOverlaySubtitles into both activeKineticState and activeSubtitleText'
  );

  // Harness 02_scene_planner.md
  const h02 = await fsp.readFile(path.join(REPO_ROOT, 'harnesses', '02_scene_planner.md'), 'utf8');
  assert.ok(
    h02.includes('Seçme Altyazı') &&
      h02.includes('highlighter_doc') &&
      h02.includes('quote_card') &&
      h02.includes('çift cümle'),
    'harnesses/02_scene_planner.md must include concise duplicate-quote avoidance rule'
  );

  // Offline Manual
  const manualPath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
  assert.ok(fs.existsSync(manualPath), 'Offline manual must exist');
  const html = await fsp.readFile(manualPath, 'utf8');
  assert.equal(/https?:\/\//i.test(html), false, 'Offline manual must have 0 external CDN URLs');
  const svgMatches = html.match(/<svg\b/gi) || [];
  assert.ok(svgMatches.length >= 9, `Offline manual must have >= 9 inline <svg> (found ${svgMatches.length})`);
  for (const marker of ['v4.9.4', 'v4.9.3', 'v4.9.2', 'v4.8.2', '(00:23)']) {
    assert.ok(html.includes(marker), `Offline manual must contain "${marker}"`);
  }

  // server.ts Constitution Guardrails
  const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');
  assert.ok(
    serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"),
    "server.ts must preserve BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"
  );
  assert.ok(
    serverSrc.includes('allowFlashFallback: false'),
    'server.ts must preserve allowFlashFallback: false'
  );
  assert.ok(
    serverSrc.includes('computeRenderSubtitleOverlapShieldSummary('),
    'server.ts render endpoint must integrate subtitle overlap shield'
  );

  console.log(`✓ [3] Step2Timeline wiring, 02_scene_planner.md, Offline Manual (v4.9.4, 0 CDN, ${svgMatches.length} SVGs) & server.ts constitution verified`);
}

async function main(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v494_'));
  try {
    await testSubtitleOverlapShieldCore(tmpRoot);
    await testCustomHtmlOverflowShieldAllThemes();
    await testPreviewHarnessManualAndGuardrails();
    console.log('\n✅ ALL v4.9.4 No-Duplicate-Text & Right-Edge Overflow Tests PASSED (0 live LLM calls, temp cleaned).');
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ v4.9.4 test suite failed:', err);
  process.exit(1);
});
