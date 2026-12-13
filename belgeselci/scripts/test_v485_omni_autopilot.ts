import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createOmniVideoAutopilotTask,
  computeAutopilotPlan,
} from '../src/utils/workflowGuide';
import {
  computeWeightedOverallProgress,
  formatPerSceneProgressCounter,
} from '../src/utils/autopilotProgress';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v485-omni-'));
  let passed = 0;

  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  try {
    console.log('=== Belgesel Stüdyosu v4.8.5 Omni Video & Autopilot Doğrulama Testleri ===');

    // 1) AutopilotModal: generate_omni_videos task + compact toggle + API wiring + no Flow/Veo
    test('AutopilotModal: generate_omni_videos görevi, tek-tık toggle ve Omni akışı', () => {
      const autopilotSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'AutopilotModal.tsx'),
        'utf-8'
      );

      assert.ok(
        autopilotSrc.includes("task.id === 'generate_omni_videos'"),
        'AutopilotModal.tsx must execute generate_omni_videos task'
      );
      assert.ok(
        autopilotSrc.includes('Altın Sahneleri AI Videosuna Çevir (Omni 1.2 Flash · 1080p)'),
        'AutopilotModal.tsx must render the compact Omni 1.2 Flash video toggle'
      );
      assert.ok(
        autopilotSrc.includes('selectVideoDirectorScenesApi'),
        'AutopilotModal.tsx must call selectVideoDirectorScenesApi (0 Kota)'
      );
      assert.ok(
        autopilotSrc.includes('generateVideoJobsApi'),
        'AutopilotModal.tsx must call generateVideoJobsApi'
      );
      assert.ok(
        autopilotSrc.includes("mode: 'video'") && autopilotSrc.includes("videoModel: 'omni'"),
        'AutopilotModal.tsx must invoke runProjectAiStudioBot with mode: video and videoModel: omni'
      );
      assert.ok(
        autopilotSrc.includes('videoJobsPath'),
        'AutopilotModal.tsx must pass videoJobsPath when invoking Omni video bot'
      );
      assert.ok(
        !/Google Flow|labs\.google\/fx\/tools\/flow|Veo 3\.1/i.test(autopilotSrc),
        'AutopilotModal.tsx must not contain retired Google Flow / Veo references'
      );
      assert.ok(
        !/imagePlatform:\s*['"]aistudio['"]/.test(autopilotSrc),
        'AutopilotModal.tsx must keep v4.8.4 Faz 2 imagePlatform compatibility'
      );
    });

    // 2) OmniVideoDirectorModal: streamlined 1-click primary CTA + collapsed advanced details
    test('OmniVideoDirectorModal: sadeleştirilmiş tek-tık ana başlatıcı ve gelişmiş <details>', () => {
      const modalSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'OmniVideoDirectorModal.tsx'),
        'utf-8'
      );

      assert.ok(
        modalSrc.includes('🚀 Altın Sahneleri Üret ve Botu Başlat'),
        'OmniVideoDirectorModal.tsx must expose the single primary 1-click CTA'
      );
      assert.ok(
        modalSrc.includes('<details') && modalSrc.includes('Gelişmiş: Harici 0-Kota Prompt / JSON'),
        'OmniVideoDirectorModal.tsx must tuck external 0-quota prompt/JSON inside collapsed <details>'
      );
      assert.ok(
        modalSrc.includes('fetchProjectVideoJobs'),
        'OmniVideoDirectorModal.tsx must check existing video_jobs.json status on open'
      );
      assert.ok(
        modalSrc.includes('Yeniden Üret'),
        'OmniVideoDirectorModal.tsx must provide inline regenerate link when video_jobs.json is ready'
      );
    });

    // 3) server.ts: Flow URL retired, BRAND_INTRO_CACHE_VERSION = 'v4.8.2' & allowFlashFallback: false preserved
    test('server.ts: Flow URL yok, GET /api/projects/:slug/video-jobs mevcut ve anayasa korumaları sağlam', () => {
      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');

      assert.ok(
        !serverSrc.includes('labs.google/fx/tools/flow'),
        'server.ts must NEVER open labs.google/fx/tools/flow'
      );
      assert.ok(
        serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"),
        'server.ts must preserve BRAND_INTRO_CACHE_VERSION = v4.8.2'
      );
      assert.ok(
        serverSrc.includes('allowFlashFallback: false'),
        'server.ts must preserve allowFlashFallback: false guard'
      );
      assert.ok(
        serverSrc.includes("app.get('/api/projects/:slug/video-jobs'"),
        'server.ts must expose read-only GET /api/projects/:slug/video-jobs route'
      );
      assert.ok(
        serverSrc.includes("const videoModel: AiStudioBotVideoModelServer = 'omni';"),
        'server.ts must force videoModel to omni'
      );
    });

    // 4) Step2Timeline & SettingsModal & bot.py: Flow completely retired
    test('Step2Timeline, SettingsModal ve AIStudioBot/bot.py: Google Flow tamamen emekli', () => {
      const step2Src = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'Step2Timeline.tsx'),
        'utf-8'
      );
      const settingsSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'SettingsModal.tsx'),
        'utf-8'
      );
      const botSrc = fs.readFileSync(path.join(WORKSPACE_ROOT, 'AIStudioBot', 'bot.py'), 'utf-8');

      assert.ok(!step2Src.includes('Flow Videoları Üret'), 'Step2Timeline must not say Flow Videoları Üret');
      assert.ok(!step2Src.includes('Veo 3.1 Lite'), 'Step2Timeline must not show Veo 3.1 Lite option');
      assert.ok(step2Src.includes('Omni 1.2 Flash'), 'Step2Timeline must show Omni 1.2 Flash');
      assert.ok(!/Google Flow/i.test(settingsSrc), 'SettingsModal must not reference Google Flow');
      assert.ok(
        !botSrc.includes('from flow_driver import GoogleFlowDriver'),
        'AIStudioBot/bot.py must not import GoogleFlowDriver'
      );
      assert.ok(
        botSrc.includes('[AIStudioBot] ♥ Nabız'),
        'AIStudioBot/bot.py must preserve heartbeat output'
      );
    });

    // 5) workflowGuide + autopilotProgress pure unit verification (with isolated tmpdir artifact check)
    test('workflowGuide & autopilotProgress: generate_omni_videos görevi ve video sayacı', () => {
      const taskNew = createOmniVideoAutopilotTask(8, 8);
      assert.equal(taskNew.id, 'generate_omni_videos');
      assert.equal(taskNew.order, 6);
      assert.equal(taskNew.count, 8);
      assert.equal(taskNew.needsLlm, true);

      const taskExisting = createOmniVideoAutopilotTask(8, 8, {
        hasReadyJobsFile: true,
        pendingExistingCount: 3,
      });
      assert.equal(taskExisting.count, 3);
      assert.equal(taskExisting.needsLlm, false);

      // Default computeAutopilotPlan must NOT include generate_omni_videos unless user turns toggle on
      const basePlan = computeAutopilotPlan({
        projectSlug: 'tmp_test',
        transcriptSegments: [],
        chapterTitles: [],
        scenes: [],
      });
      assert.ok(
        !basePlan.tasks.some((t) => t.id === 'generate_omni_videos'),
        'computeAutopilotPlan must keep generate_omni_videos opt-in'
      );

      const counter = formatPerSceneProgressCounter(3, 8, 'video');
      assert.equal(counter, '3 / 8 video · %38');

      const weighted = computeWeightedOverallProgress([
        { taskId: 'generate_missing_ai_images', count: 4, status: 'done' },
        { taskId: 'generate_omni_videos', count: 8, status: 'running', progressFraction: 0.5 },
      ]);
      assert.ok(weighted.percent > 30 && weighted.percent < 95, `Unexpected weighted percent: ${weighted.percent}`);

      // Write & verify mock video_jobs.json solely inside os.tmpdir()
      const mockJobsPath = path.join(tmpDir, 'video_jobs.json');
      fs.writeFileSync(
        mockJobsPath,
        JSON.stringify([{ sceneIndex: 1, title: 'Test', prompt: 'Slow push in', durationSec: 8, outputFilename: '001_test_omni.mp4' }]),
        'utf-8'
      );
      const loaded = JSON.parse(fs.readFileSync(mockJobsPath, 'utf-8'));
      assert.equal(loaded.length, 1);
    });

    // 6) Offline user guide guards
    test('docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html: 0 CDN, >=9 SVG, v4.8.5 / v4.8.4 / v4.8.2 / (00:23)', () => {
      const guideHtml = fs.readFileSync(
        path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );

      const externalUrls = guideHtml.match(/https?:\/\/[^\s"'<>]+/gi) || [];
      assert.equal(
        externalUrls.length,
        0,
        `User guide must have 0 external/CDN URLs, found: ${externalUrls.join(', ')}`
      );

      const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `User guide must contain >= 9 inline <svg>, found ${svgCount}`);

      for (const token of [
        'v4.8.5',
        'v4.8.4',
        'v4.8.2',
        '(00:23)',
        'Altın Sahneleri AI Videosuna Çevir',
        'Altın Sahneleri Üret ve Botu Başlat',
        'Omni 1.2 Flash',
      ]) {
        assert.ok(guideHtml.includes(token), `User guide missing required token: ${token}`);
      }
    });

    console.log(`\n✅ TÜM v4.8.5 TESTLERİ GEÇTİ (${passed}/${passed} PASS)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests();
