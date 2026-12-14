/**
 * Belgesel Stüdyosu v4.9.2 — Faz 1 Isolated TypeScript Verification Suite
 *
 * Rules strictly enforced:
 *  - 0 live LLM / API calls
 *  - All filesystem fixtures strictly inside `os.tmpdir()` and cleaned up in `finally`
 *  - Never touches projects/gobeklitepe_belgeseli/, projects/baal_belgeseli/, media-library/,
 *    root package.json, root metadata.json, or motion-engine/templates/brand_intro.html.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_MOTION_THEME_ID,
  MOTION_THEMES,
  MOTION_THEME_IDS,
  formatMotionThemePromptBlock,
  resolveMotionTheme,
  suggestMotionThemeForProject,
} from '../server/motionThemes.ts';
import {
  auditChapterCutMidSpeechDeterministic,
  auditCrossEraMediaLeakDeterministic,
  auditCustomHtmlHygieneDeterministic,
  runDeterministicPreAudit,
  type AuditTimelineDocument,
  type AuditTimelineScene,
} from '../server/qualityAuditor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_DIR, '..');

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function testMotionThemesAndSuggestions(): void {
  assert.equal(MOTION_THEME_IDS.length, 5, 'Must define exactly 5 broadcast themes');
  assert.deepEqual(
    [...MOTION_THEME_IDS],
    ['gold_obsidian', 'terracotta_sand', 'slate_silver', 'emerald_papyrus', 'royal_copper'],
    'Theme IDs must match exact 5 broadcast theme order'
  );
  assert.equal(DEFAULT_MOTION_THEME_ID, 'gold_obsidian');

  for (const id of MOTION_THEME_IDS) {
    const theme = resolveMotionTheme(id);
    assert.equal(theme.id, id);
    assert.match(theme.bg, HEX_COLOR_RE, `${id}.bg valid hex`);
    assert.match(theme.surface, HEX_COLOR_RE, `${id}.surface valid hex`);
    assert.match(theme.accent, HEX_COLOR_RE, `${id}.accent valid hex`);
    assert.match(theme.accent2, HEX_COLOR_RE, `${id}.accent2 valid hex`);
    assert.match(theme.paper, HEX_COLOR_RE, `${id}.paper valid hex`);
    assert.match(theme.ink, HEX_COLOR_RE, `${id}.ink valid hex`);
    assert.match(theme.muted, HEX_COLOR_RE, `${id}.muted valid hex`);
    assert.ok(theme.glow.length > 0, `${id}.glow non-empty`);
    const promptBlock = formatMotionThemePromptBlock(id);
    assert.ok(promptBlock.includes(theme.accent), `${id} prompt block includes accent hex`);
    assert.ok(promptBlock.includes(theme.bg), `${id} prompt block includes bg hex`);
  }

  // Deterministic 0-LLM theme suggestion across all 5 genres + fallback
  assert.equal(
    suggestMotionThemeForProject("Baal Kimdir, Baal'e Nasıl İman Edilirdi?", 'Kenan ve Fenike Mitolojisi', 'Tunç Çağı'),
    'terracotta_sand',
    'Baal/Kenan -> terracotta_sand'
  );
  assert.equal(
    suggestMotionThemeForProject('Sümer Tabletleri ve Gılgamış', 'Mezopotamya Arkeoloji', 'M.Ö. 2500'),
    'gold_obsidian',
    'Sümer/Mezopotamya -> gold_obsidian'
  );
  assert.equal(
    suggestMotionThemeForProject('Modern Siyaset ve Haber Dosyası', 'Komplo ve Biyografi Arşivi', '20. yy'),
    'slate_silver',
    'Siyaset/Haber -> slate_silver'
  );
  assert.equal(
    suggestMotionThemeForProject('Bilim ve Tıp Tarihi', 'Doğa Tarihi ve Coğrafya Keşfi', '19. yy'),
    'emerald_papyrus',
    'Bilim/Doğa -> emerald_papyrus'
  );
  assert.equal(
    suggestMotionThemeForProject('Dinler Tarihi ve Antik Yazmalar', 'Filoloji ve Klasik Romanlar', 'Antik Çağ'),
    'royal_copper',
    'Dinler Tarihi/Yazma -> royal_copper'
  );
  assert.equal(
    suggestMotionThemeForProject('', '', ''),
    'gold_obsidian',
    'Unknown/empty topic falls back to gold_obsidian'
  );

  assert.equal(Object.keys(MOTION_THEMES).length, 5);
  console.log('  [OK] 5 Broadcast themes + deterministic suggestMotionThemeForProject verified');
}

async function testQualityAuditorV492Shields(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v492_qa_shield_'));
  try {
    // 1) Cross-era archive filename leak (gobeklitepe_t_pillar.mp4 inside baal_belgeseli)
    const crossEraScenes: AuditTimelineScene[] = [
      {
        orderNumber: 1,
        title: 'Ugarit Fırtına Tapınağı',
        filename: 'media/gobeklitepe_t_pillar_aerial.mp4',
        matchedExcerpt: 'Baal kültü Ugarit kıyılarında yağmur ve bereketin sembolüydü.',
        durationSec: 8,
      },
      {
        orderNumber: 2,
        title: 'Göbeklitepe ile Karşılaştırma',
        filename: 'media/gobeklitepe_d_enclosure.jpg',
        matchedExcerpt: 'Bu dikilitaş geleneği binlerce yıl önceki Göbeklitepe tapınaklarıyla kıyaslanır.',
        durationSec: 8,
      },
      {
        orderNumber: 3,
        title: 'Fenike Ticaret Limanı',
        filename: 'media/baal_phoenicia_harbor.jpg',
        matchedExcerpt: 'Fenikeli denizciler Akdeniz boyunca Baal tapınakları kurdu.',
        durationSec: 8,
      },
    ];
    const crossEraTimeline: AuditTimelineDocument = {
      projectSlug: 'baal_belgeseli',
      projectTitle: "Baal Kimdir, Baal'e Nasıl İman Edilirdi?",
      scenes: crossEraScenes,
    };

    const crossEraIssues = auditCrossEraMediaLeakDeterministic({
      projectSlug: 'baal_belgeseli',
      projectTitle: crossEraTimeline.projectTitle,
      timeline: crossEraTimeline,
      scenes: crossEraScenes,
    });
    assert.equal(crossEraIssues.length, 1, 'Must flag leaked gobeklitepe file on scene #1 only');
    assert.equal(crossEraIssues[0].sceneIndex, 0);
    assert.equal(crossEraIssues[0].severity, 'critical');
    assert.equal(crossEraIssues[0].category, 'anachronism');
    assert.ok(
      crossEraIssues[0].evidence.includes('gobeklitepe_t_pillar_aerial.mp4'),
      'Evidence must name the leaked file'
    );
    console.log('  [OK] Cross-era archive filename leak caught (gobeklitepe -> baal) with 0 false positives');

    // 2) Custom HTML float/blur hygiene scanner
    const badHtml = `<!doctype html>
<html>
<head><style>
  .hero-title { filter: blur(12px); opacity: 0; }
</style></head>
<body>
  <div id="yr">M.Ö. 1399.788843551976</div>
  <script>
    window.setTime = function(t) {
      const p = Math.min(1, t / 4);
      document.getElementById('yr').textContent = 'M.Ö. ' + (1200 + (1400 - 1200) * p);
    };
  </script>
</body>
</html>`;
    const badHtmlIssues = auditCustomHtmlHygieneDeterministic({
      htmlContent: badHtml,
      sceneIndex: 4,
      orderNumber: 5,
      sceneTitle: 'Bozuk Animasyon Testi',
    });
    assert.equal(badHtmlIssues.length, 2, 'Must catch both heavy entrance blur (>4px) and unrounded float date');
    assert.ok(badHtmlIssues.some((i) => i.evidence.includes('blur(12px)')));
    assert.ok(badHtmlIssues.some((i) => i.evidence.includes('1399.788843551976')));

    const cleanHtml = `<!doctype html>
<html>
<head><style>
  .card { backdrop-filter: blur(12px); box-sizing: border-box; max-width: 100%; }
  .bg-photo-layer { filter: blur(8px); }
  .hero-title { opacity: 1; transform: translateY(0); }
</style></head>
<body>
  <div id="yr">M.Ö. 1400</div>
  <script>
    window.setTime = function(t) {
      const p = Math.min(1, t / 4);
      document.getElementById('yr').textContent = 'M.Ö. ' + Math.round(1200 + (1400 - 1200) * p);
    };
  </script>
</body>
</html>`;
    const cleanHtmlIssues = auditCustomHtmlHygieneDeterministic({
      htmlContent: cleanHtml,
      sceneIndex: 5,
      orderNumber: 6,
      sceneTitle: 'Temiz v6.1 Animasyon',
    });
    assert.equal(cleanHtmlIssues.length, 0, 'Clean v6.1 HTML with Math.round & backdrop-filter must pass with 0 issues');
    console.log('  [OK] Custom HTML float/blur hygiene scanner catches blur(>4px) + raw float and passes clean v6.1 HTML');

    // 3) Chapter-cut mid-word detector (Deepgram word timestamps + synthetic FFmpeg audio)
    const wavPath = path.join(tmpDir, 'input.wav');
    execFileSync(
      'ffmpeg',
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000:duration=4.0,volume=0.35',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=48000:cl=mono:d=1.2',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=520:sample_rate=48000:duration=3.8,volume=0.35',
        '-filter_complex',
        '[0:a][1:a][2:a]concat=n=3:v=0:a=1[aout]',
        '-map',
        '[aout]',
        '-c:a',
        'pcm_s16le',
        wavPath,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 25_000 }
    );

    const deepgramWords = [
      { word: 'Hazreti', start: 3.1, end: 3.9 },
      // 1.3s silence valley between 3.90s and 5.20s (midpoint 4.55s)
      { word: "İbrahim'in", start: 5.2, end: 6.1 },
      { word: 'Bıçağı', start: 6.15, end: 6.9 },
    ];
    fs.writeFileSync(
      path.join(tmpDir, 'transcript.json'),
      JSON.stringify({
        results: { channels: [{ alternatives: [{ words: deepgramWords }] }] },
      }),
      'utf8'
    );

    const midWordTimeline: AuditTimelineDocument = {
      projectSlug: 'baal_belgeseli',
      projectTitle: 'Baal Belgeseli',
      audioFile: 'input.wav',
      chapterTitles: [
        { title: 'BÖLÜM 1: GİRİŞ', startSec: 0 },
        { title: "BÖLÜM 2: HAZRETİ İBRAHİM'İN BIÇAĞI", startSec: 5.65 }, // Slices right inside "İbrahim'in" (5.20–6.10s)!
      ],
      scenes: [
        { orderNumber: 1, title: 'Giriş', startSec: 0, durationSec: 5.65 },
        { orderNumber: 2, title: 'İbrahim Sahnesi', startSec: 5.65, durationSec: 3.35, is_chapter_start: true },
      ],
    };

    const midWordIssues = await auditChapterCutMidSpeechDeterministic({
      projectDir: tmpDir,
      timeline: midWordTimeline,
      scenes: midWordTimeline.scenes!,
      narrationFileAbs: wavPath,
    });
    assert.equal(midWordIssues.length, 1, 'Must flag mid-word chapter cut at 5.65s');
    assert.equal(midWordIssues[0].severity, 'critical');
    assert.ok(midWordIssues[0].evidence.includes("İbrahim'in"), 'Evidence must name sliced word');
    assert.ok(
      midWordIssues[0].evidence.includes('Önerilen en yakın sessizlik saniyesi: 4.55s'),
      `Evidence must report nearest silence timestamp, got: ${midWordIssues[0].evidence}`
    );

    // Clean cut inside silence valley (4.60s) -> 0 issues
    const cleanCutTimeline: AuditTimelineDocument = {
      ...midWordTimeline,
      chapterTitles: [
        { title: 'BÖLÜM 1: GİRİŞ', startSec: 0 },
        { title: "BÖLÜM 2: HAZRETİ İBRAHİM'İN BIÇAĞI", startSec: 4.6 },
      ],
      scenes: [
        { orderNumber: 1, title: 'Giriş', startSec: 0, durationSec: 4.6 },
        { orderNumber: 2, title: 'İbrahim Sahnesi', startSec: 4.6, durationSec: 4.4, is_chapter_start: true },
      ],
    };
    const cleanCutIssues = await auditChapterCutMidSpeechDeterministic({
      projectDir: tmpDir,
      timeline: cleanCutTimeline,
      scenes: cleanCutTimeline.scenes!,
      narrationFileAbs: wavPath,
    });
    assert.equal(cleanCutIssues.length, 0, 'Chapter cut cleanly inside silence valley must produce 0 issues');

    // Full runDeterministicPreAudit integration check
    const htmlFileRel = 'media/bad_scene.html';
    fs.mkdirSync(path.join(tmpDir, 'media'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, htmlFileRel), badHtml, 'utf8');
    const preAudit = await runDeterministicPreAudit({
      projectDir: tmpDir,
      timeline: {
        ...midWordTimeline,
        scenes: [
          {
            orderNumber: 1,
            title: 'Ugarit',
            startSec: 0,
            durationSec: 5.65,
            filename: 'media/gobeklitepe_t_pillar.mp4',
            matchedExcerpt: 'Baal tapınağı.',
          },
          {
            orderNumber: 2,
            title: 'İbrahim Sahnesi',
            startSec: 5.65,
            durationSec: 3.35,
            is_chapter_start: true,
            mediaType: 'motion_graphic',
            motionSpec: { template: 'custom_html', customHtmlPath: htmlFileRel },
          },
        ],
      },
      checkRenderedOutputMp4: false,
    });
    assert.ok(
      preAudit.issues.some((i) => i.category === 'anachronism' && i.evidence.includes('gobeklitepe_t_pillar.mp4')),
      'runDeterministicPreAudit must include cross-era archive leak issue'
    );
    assert.ok(
      preAudit.issues.some((i) => i.evidence.includes("İbrahim'in")),
      'runDeterministicPreAudit must include mid-word chapter cut issue'
    );
    assert.ok(
      preAudit.issues.some((i) => i.source === 'local_html' && i.evidence.includes('blur(12px)')),
      'runDeterministicPreAudit must include custom_html blur hygiene issue'
    );
    console.log('  [OK] Chapter-cut mid-word detector + runDeterministicPreAudit integration verified');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testHarnessesAndServerGuardrails(): void {
  const h02 = fs.readFileSync(path.join(REPO_ROOT, 'harnesses/02_scene_planner.md'), 'utf8');
  const h03 = fs.readFileSync(path.join(REPO_ROOT, 'harnesses/03_curator.md'), 'utf8');
  const h04 = fs.readFileSync(path.join(REPO_ROOT, 'harnesses/04_qa_auditor.md'), 'utf8');
  const h07 = fs.readFileSync(path.join(REPO_ROOT, 'harnesses/07_video_director.md'), 'utf8');

  // 02_scene_planner.md: Cold Open 00:00–00:35 + garbled text + v6.1 custom_html rules
  assert.ok(h02.includes('00:00–00:35') && /bebek|çocuk kurbanı/i.test(h02), '02 harness Cold Open shield');
  assert.ok(/close-up readable/i.test(h02), '02 harness garbled text shield');
  assert.ok(/(?:yuvarlanmamış float|Math\.round\(\))/i.test(h02) && /blur/i.test(h02), '02 harness v6.1 countUp & blur rule');

  // 03_curator.md: garbled text + cross-era archive + irrelevant modern professions + Cold Open
  assert.ok(/GARBLED TEXT|bozuk\/anlamsız/i.test(h03) && /bitlim/i.test(h03), '03 harness garbled text shield');
  assert.ok(/Göbeklitepe/i.test(h03) && /tekne marangozu/i.test(h03), '03 harness cross-era & modern profession shield');
  assert.ok(/İlk 35 sn Cold Open/i.test(h03), '03 harness Cold Open shield');

  // 04_qa_auditor.md: cross-era, irrelevant modern profession, garbled text, Cold Open
  assert.ok(/Göbeklitepe/i.test(h04) && /tekne marangozu/i.test(h04), '04 harness cross-era & modern profession shield');
  assert.ok(/bitlim/i.test(h04), '04 harness garbled text critical rule');
  assert.ok(h04.includes('00:00–00:35'), '04 harness Cold Open critical rule');

  // 07_video_director.md: Omni zero-tolerance child/baby/family/violence + Cold Open
  assert.ok(h07.includes('00:00–00:35') && /çocuk,\s*bebek,\s*aile/i.test(h07), '07 harness Omni child/family/violence ban');

  // server.ts mandatory guardrails
  const serverSrc = fs.readFileSync(path.join(BELGESELCI_DIR, 'server.ts'), 'utf8');
  assert.ok(
    serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"),
    "server.ts MUST preserve BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"
  );
  assert.ok(
    /allowFlashFallback\s*:\s*false/.test(serverSrc) && !/allowFlashFallback\s*:\s*true/.test(serverSrc),
    'server.ts MUST strictly enforce allowFlashFallback: false'
  );
  assert.ok(
    /Sahne girişinde sahneyi kaplayan ağır CSS.*filter: blur\(\).*kullanma/i.test(serverSrc),
    'server.ts custom_html directive must include sharp 0px blur rule'
  );
  assert.ok(
    /Tarih ve sayaç animasyonlarında ASLA ham float/i.test(serverSrc),
    'server.ts custom_html directive must include no raw float rule'
  );
  assert.ok(
    /1920x1080 güvenli alan içinde kal/i.test(serverSrc),
    'server.ts custom_html directive must include 1920x1080 safe-area overflow rule'
  );
  assert.ok(
    serverSrc.includes("'--theme'"),
    'server.ts must pass --theme to motion-engine/render_motion.py'
  );
  console.log('  [OK] Harnesses (02, 03, 04, 07) & server.ts guardrails (v4.8.2 + allowFlashFallback: false) verified');
}

async function main(): Promise<void> {
  console.log('=== Belgesel Stüdyosu v4.9.2 Faz 1 — TypeScript Core Verification ===');
  testMotionThemesAndSuggestions();
  await testQualityAuditorV492Shields();
  testHarnessesAndServerGuardrails();
  console.log('=== ALL TYPESCRIPT v4.9.2 PHASE 1 TESTS PASSED ===');
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
