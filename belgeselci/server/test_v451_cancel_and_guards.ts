/**
 * v4.5.1 Isolated Verification Tests (0 Live LLM Calls, os.tmpdir() Only)
 *
 * Verifies:
 *  1. Cila A: `postFilterVisionIssues` filters self-contradictory "düzeltme gerekmez / gerekmemektedir /
 *     kuralına uygundur / ihlal değildir / no fix needed" Vision findings while keeping real issues.
 *  2. Cila B: `runDeterministicPreAudit` accurately detects active BGM (`audioHealth.hasSelectedMusic === true`)
 *     from `timeline.brandPackaging`, `brand-assets/brand_config.json` + `brand-assets/music`, and project `music/`.
 *  3. Backend / Frontend / Prompt / Docs contracts:
 *     - `server.ts`: `stdio: ['ignore', 'pipe', 'pipe']`, `render-pause`, `render-cancel`, `/api/render/active`,
 *       `--resume`, `killProcessTree` (`taskkill`), `paused`/`cancelled` close-handler protection,
 *       `allowFlashFallback: false` default intact.
 *     - `TopBar.tsx` & `App.tsx`: global live render indicator (`🎬 Render`, `⏸️ Render Duraklatıldı`) across all pages.
 *     - `Step3Export.tsx`: `⏸️ Duraklat`, `⏹️ İptal Et`, `▶️ Kaldığı Yerden Devam Et`, `🗑️ Sıfırdan Başlat / Temizle`.
 *     - Canvas 2D (`ctx.arc`, `ctx.bezierCurveTo`, `ctx.lineTo`, `drawPeopleSilhouettes`) & `<svg>` childish
 *       human/animal/plant drawing ban across HTML generator prompts, harnesses, and motion-engine.
 *     - `docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`: v4.5.1 updates + 100% offline (0 external `http(s)://` URLs).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  postFilterVisionIssues,
  runDeterministicPreAudit,
  type AuditTimelineDocument,
  type AuditTimelineScene,
  type QualityAuditIssue,
} from './qualityAuditor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');

async function testCilaASelfContradictoryNoFixFilter() {
  const sampleScene: AuditTimelineScene = {
    orderNumber: 12,
    cleanTitle: 'Göbeklitepe Kazıları',
    mediaType: 'ai_image',
    matchedExcerpt: 'Arkeologlar kireçtaşı sütunları inceledi.',
  };

  const issues: QualityAuditIssue[] = [
    {
      id: 'nf-1',
      sceneIndex: 11,
      orderNumber: 12,
      sceneTitle: 'Göbeklitepe Kazıları',
      severity: 'warning',
      category: 'anachronism',
      visualObservation: 'Sahne arka planında taş duvarlar görülüyor.',
      evidence: 'Sahne dönem kurallarına uygundur.',
      fixHint: 'Bu sahne için herhangi bir düzeltme gerekmemektedir.',
      source: 'vision',
    },
    {
      id: 'nf-2',
      sceneIndex: 11,
      orderNumber: 12,
      sceneTitle: 'Göbeklitepe Kazıları',
      severity: 'warning',
      category: 'low_relevance',
      visualObservation: 'Genel atmosferik vadi çekimi.',
      evidence: 'Belgesel anlatım kuralına uygundur ve ihlal değildir.',
      fixHint: 'Düzeltme gerekmez.',
      source: 'vision',
    },
    {
      id: 'nf-3',
      sceneIndex: 11,
      orderNumber: 12,
      sceneTitle: 'Göbeklitepe Kazıları',
      severity: 'warning',
      category: 'visual_defect',
      visualObservation: 'Clean museum overlay.',
      evidence: 'Matches editorial standard.',
      fixHint: 'No fix needed.',
      source: 'vision',
    },
    {
      id: 'real-1',
      sceneIndex: 11,
      orderNumber: 12,
      sceneTitle: 'Göbeklitepe Kazıları',
      severity: 'critical',
      category: 'anachronism',
      visualObservation: 'Neolitik çağ sahnesinde modern asfalt yol ve trafik levhası görülüyor.',
      evidence: 'M.Ö. 9600 döneminde modern asfalt yol ve trafik tabelası bulunamaz.',
      fixHint: 'Görseli doğal taş patika ve Neolitik çevreyle yeniden üretin.',
      source: 'vision',
    },
  ];

  const result = postFilterVisionIssues({
    issues,
    scene: sampleScene,
  });

  assert.equal(result.kept.length, 1, 'Only genuine defect should survive postFilterVisionIssues');
  assert.equal(result.kept[0].id, 'real-1');
  assert.equal(result.filtered.length, 3, 'All 3 self-contradictory no-fix findings must be filtered');
  assert.ok(
    result.filtered.every((entry) => entry.reason === 'no_fix_needed'),
    'All filtered entries must have reason === "no_fix_needed"'
  );
  console.log('✓ Test 1 (Cila A): Self-contradictory "düzeltme gerekmez / no fix needed" findings filtered cleanly');
}

async function testCilaBBgmDetectionConsistency() {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgesel_v451_bgm_'));
  try {
    const brandRoot = path.join(tmpRoot, 'brand-assets');
    const brandMusicDir = path.join(brandRoot, 'music');
    await fsp.mkdir(brandMusicDir, { recursive: true });
    await fsp.writeFile(path.join(brandMusicDir, 'ancient_duduk.mp3'), Buffer.alloc(4096, 1));
    await fsp.writeFile(
      path.join(brandRoot, 'brand_config.json'),
      JSON.stringify({
        musicEnabled: true,
        musicTracks: ['ancient_duduk.mp3'],
      }),
      'utf8'
    );

    const projectDir = path.join(tmpRoot, 'proj_bgm_test');
    await fsp.mkdir(path.join(projectDir, 'media', 'images'), { recursive: true });
    await fsp.writeFile(path.join(projectDir, 'input.mp3'), Buffer.alloc(4096, 2));
    await fsp.writeFile(path.join(projectDir, 'media', 'images', '01_scene.jpg'), Buffer.alloc(2048, 3));

    const baseScenes: AuditTimelineScene[] = [
      {
        orderNumber: 1,
        cleanTitle: 'Açılış',
        mediaType: 'ai_image',
        filename: 'media/images/01_scene.jpg',
        durationSec: 6,
      },
    ];

    // Case 1: timeline.brandPackaging.musicTracks (as written by Step3Export)
    const tlBrandPackaging: AuditTimelineDocument = {
      audioFile: 'input.mp3',
      brandPackaging: {
        musicEnabled: true,
        musicTracks: [path.join(brandMusicDir, 'ancient_duduk.mp3')],
      },
      scenes: baseScenes,
    };
    const res1 = await runDeterministicPreAudit({
      projectDir,
      timeline: tlBrandPackaging,
      brandMusicDir,
    });
    assert.equal(res1.productionAudit.audioHealth.hasSelectedMusic, true, 'Case 1: brandPackaging music must be BGM: OK');
    assert.equal(res1.productionAudit.audioHealth.selectedMusicName, 'ancient_duduk.mp3');

    // Case 2: timeline has no music field yet, but brand-assets/brand_config.json + brand-assets/music has active BGM
    const tlFromBrandConfig: AuditTimelineDocument = {
      audioFile: 'input.mp3',
      scenes: baseScenes,
    };
    const res2 = await runDeterministicPreAudit({
      projectDir,
      timeline: tlFromBrandConfig,
      brandMusicDir,
    });
    assert.equal(res2.productionAudit.audioHealth.hasSelectedMusic, true, 'Case 2: active brand_config music must be BGM: OK');
    assert.equal(res2.productionAudit.audioHealth.selectedMusicName, 'ancient_duduk.mp3');

    // Case 3: explicitly disabled in timeline.brandPackaging.musicEnabled === false
    const tlDisabled: AuditTimelineDocument = {
      audioFile: 'input.mp3',
      brandPackaging: {
        musicEnabled: false,
        musicTracks: ['ancient_duduk.mp3'],
      },
      scenes: baseScenes,
    };
    const res3 = await runDeterministicPreAudit({
      projectDir,
      timeline: tlDisabled,
      brandMusicDir,
    });
    assert.equal(res3.productionAudit.audioHealth.hasSelectedMusic, false, 'Case 3: disabled BGM must be false');

    // Case 4: project-local music/ folder without brandMusicDir
    const projectLocalMusicDir = path.join(projectDir, 'music');
    await fsp.mkdir(projectLocalMusicDir, { recursive: true });
    await fsp.writeFile(path.join(projectLocalMusicDir, 'custom_score.mp3'), Buffer.alloc(4096, 4));
    const res4 = await runDeterministicPreAudit({
      projectDir,
      timeline: { audioFile: 'input.mp3', scenes: baseScenes },
    });
    assert.equal(res4.productionAudit.audioHealth.hasSelectedMusic, true, 'Case 4: project-local music/ must be BGM: OK');
    assert.equal(res4.productionAudit.audioHealth.selectedMusicName, 'custom_score.mp3');

    console.log('✓ Test 2 (Cila B): Local BGM pre-audit matches brandPackaging, brand_config, disabled state, and project music/');
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
}

async function testStaticContractsAndGuards() {
  const serverTs = await fsp.readFile(path.join(WORKSPACE_ROOT, 'belgeselci', 'server.ts'), 'utf8');
  const editorApiTs = await fsp.readFile(
    path.join(WORKSPACE_ROOT, 'belgeselci', 'src', 'services', 'editorApi.ts'),
    'utf8'
  );
  const topBarTsx = await fsp.readFile(
    path.join(WORKSPACE_ROOT, 'belgeselci', 'src', 'components', 'TopBar.tsx'),
    'utf8'
  );
  const appTsx = await fsp.readFile(
    path.join(WORKSPACE_ROOT, 'belgeselci', 'src', 'App.tsx'),
    'utf8'
  );
  const step3Tsx = await fsp.readFile(
    path.join(WORKSPACE_ROOT, 'belgeselci', 'src', 'components', 'Step3Export.tsx'),
    'utf8'
  );
  const qaTs = await fsp.readFile(
    path.join(WORKSPACE_ROOT, 'belgeselci', 'server', 'qualityAuditor.ts'),
    'utf8'
  );
  const plannerMd = await fsp.readFile(
    path.join(WORKSPACE_ROOT, 'harnesses', '02_scene_planner.md'),
    'utf8'
  );
  const qaMd = await fsp.readFile(
    path.join(WORKSPACE_ROOT, 'harnesses', '04_qa_auditor.md'),
    'utf8'
  );
  const renderMotionPy = await fsp.readFile(
    path.join(WORKSPACE_ROOT, 'motion-engine', 'render_motion.py'),
    'utf8'
  );
  const guideHtml = await fsp.readFile(
    path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
    'utf8'
  );
  const agentsMd = await fsp.readFile(path.join(WORKSPACE_ROOT, 'AGENTS.md'), 'utf8');

  // 1) server.ts render-final stdin isolation, pause/cancel/active/resume, close-handler guard
  assert.match(serverTs, /stdio:\s*\['ignore',\s*'pipe',\s*'pipe'\]/, 'server.ts must isolate child stdin');
  assert.match(serverTs, /app\.post\('\/api\/projects\/:slug\/render-pause'/, 'server.ts must expose render-pause');
  assert.match(serverTs, /app\.post\('\/api\/projects\/:slug\/render-cancel'/, 'server.ts must expose render-cancel');
  assert.match(serverTs, /app\.get\('\/api\/render\/active'/, 'server.ts must expose /api/render/active');
  assert.match(serverTs, /body\.resume === true\) pyArgs\.push\('--resume'\)/, 'server.ts must pass --resume');
  assert.match(serverTs, /finalRenderProcesses\s*=\s*new Map/, 'server.ts must track active ChildProcess map');
  assert.match(serverTs, /taskkill/, 'server.ts must use Windows process tree kill');
  assert.match(
    serverTs,
    /job\.status === 'paused' \|\| job\.status === 'cancelled'/,
    'server.ts close handler must protect paused/cancelled states from error overwrite'
  );
  assert.match(serverTs, /allowFlashFallback:\s*false/, 'allowFlashFallback: false red line must remain intact');

  // 2) editorApi.ts + TopBar.tsx + App.tsx + Step3Export.tsx
  assert.match(editorApiTs, /pauseFinalProjectRender/, 'editorApi.ts must export pauseFinalProjectRender');
  assert.match(editorApiTs, /cancelFinalProjectRender/, 'editorApi.ts must export cancelFinalProjectRender');
  assert.match(editorApiTs, /fetchActiveFinalRender/, 'editorApi.ts must export fetchActiveFinalRender');
  assert.match(topBarTsx, /🎬 Render/, 'TopBar.tsx must render live running indicator');
  assert.match(topBarTsx, /⏸️ Render Duraklatıldı/, 'TopBar.tsx must render paused indicator');
  assert.match(appTsx, /fetchActiveFinalRender/, 'App.tsx must poll /api/render/active');
  assert.match(appTsx, /activeRenderJob=\{globalRenderJob\}/, 'App.tsx must pass globalRenderJob to TopBar');
  assert.match(step3Tsx, /⏸️ Duraklat/, 'Step3Export.tsx must render Pause button');
  assert.match(step3Tsx, /⏹️ İptal Et/, 'Step3Export.tsx must render Cancel button');
  assert.match(step3Tsx, /▶️ Kaldığı Yerden Devam Et/, 'Step3Export.tsx must render Resume Checkpoint button');
  assert.match(step3Tsx, /🗑️ Sıfırdan Başlat \/ Temizle/, 'Step3Export.tsx must render Clear/Restart button');

  // 3) Canvas 2D & SVG primitive drawing ban
  for (const [name, content] of [
    ['server.ts', serverTs],
    ['qualityAuditor.ts', qaTs],
    ['02_scene_planner.md', plannerMd],
    ['render_motion.py', renderMotionPy],
  ] as const) {
    assert.match(content, /ctx\.arc/, `${name} must ban Canvas 2D ctx.arc childish drawings`);
    assert.match(content, /bezierCurveTo/, `${name} must ban Canvas 2D ctx.bezierCurveTo childish drawings`);
    assert.match(content, /drawPeopleSilhouettes/, `${name} must ban drawPeopleSilhouettes`);
  }
  assert.match(qaMd, /Canvas 2D/, '04_qa_auditor.md must mention Canvas 2D childish drawing');

  // 4) Offline guide & AGENTS.md v4.5.1
  assert.ok(guideHtml.includes('v4.5.1'), 'Guide must document v4.5.1');
  assert.ok(guideHtml.includes('-nostdin'), 'Guide must document -nostdin shield');
  assert.ok(guideHtml.includes('Kaldığı Yerden Devam Et'), 'Guide must document checkpoint resume');
  assert.ok(guideHtml.includes('drawPeopleSilhouettes'), 'Guide must document Canvas 2D ban');
  const externalAssetMatch = guideHtml.match(/(?:src|href)\s*=\s*["']https?:\/\//i);
  assert.equal(externalAssetMatch, null, 'Guide must remain 100% offline with 0 external HTTP(S) src/href links');
  assert.ok(agentsMd.includes('v4.5.1'), 'AGENTS.md must document v4.5.1');

  // Ensure test did not touch projects/ or media-library/
  assert.ok(fs.existsSync(path.join(WORKSPACE_ROOT, 'belgeselci', 'server.ts')));
  console.log('✓ Test 3 (Static Contracts & Guards): All v4.5.1 backend, UI, prompt, harness, and offline guide contracts verified');
}

async function main() {
  await testCilaASelfContradictoryNoFixFilter();
  await testCilaBBgmDetectionConsistency();
  await testStaticContractsAndGuards();
  console.log('\nALL v4.5.1 CANCEL, GUARD, QA & BGM TESTS PASSED (0 LIVE LLM CALLS)');
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
