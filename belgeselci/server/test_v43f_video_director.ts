/**
 * v4.3-F Isolated Test Suite (os.tmpdir() ONLY · 0 Live LLM Calls · Full Cleanup)
 *
 * Covers:
 *  1. `harnesses/07_video_director.md` loading, universal rules & token budget (500-650 tokens)
 *  2. `selectGoldenVideoScenes()` — 0-quota deterministic selection (excludes custom_html & .mp4,
 *     prioritizes Cold Open + chapter starts + approved stills for Image-to-Video, 5-10 clips)
 *  3. `buildVideoDirectorPrompt()` — 0-quota Neon High prompt with 0 leftover placeholders
 *  4. `generateVideoJobsWithAi()` (mocked invoker) — strict `allowFlashFallback: false`,
 *     mandatory silent suffix, atomic `video_jobs.json` save & path traversal guard
 *  5. Static security audit on `videoDirector.ts` & `server.ts` (zero Flash fallback)
 *  6. `render-engine/render_v2.py` scene MP4 native audio isolation guarantee (`-an` + Omni mute)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { getHarnessStats, loadHarness } from './harnessLoader.ts';
import {
  buildVideoDirectorPrompt,
  generateVideoJobsWithAi,
  OMNI_VIDEO_ASPECT_RATIO,
  OMNI_VIDEO_MODEL_ID,
  OMNI_VIDEO_MODEL_LABEL,
  OMNI_VIDEO_RESOLUTION,
  OMNI_VIDEO_SILENT_SUFFIX,
  saveVideoJobsFile,
  selectGoldenVideoScenes,
  VIDEO_DIRECTOR_ALLOW_FLASH_FALLBACK,
  type VideoDirectorLlmCallParams,
  type VideoDirectorSceneInput,
} from './videoDirector.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`  PASS: ${name}`);
}

function buildMultiGenreDocumentaryScenes(): VideoDirectorSceneInput[] {
  return [
    // Cold Open (0-10s): high-impact wide establishing shot with approved still
    {
      id: 'scene_1',
      orderNumber: 1,
      title: 'Cold Open: Nebula Horizon',
      text: 'Derin uzayın karanlığında dev bir yıldız doğumevi sessizce parlıyor.',
      startSec: 0,
      endSec: 10,
      durationSec: 10,
      mediaType: 'ai_image',
      imagePath: 'media/images/001_cold_open_nebula.jpg',
      imagePrompt: 'Wide establishing shot of a glowing interstellar nebula and observatory dome at twilight',
    },
    // Cold Open infographic (MUST BE EXCLUDED)
    {
      id: 'scene_2',
      orderNumber: 2,
      title: 'Işık Yılı Ölçek Grafiği',
      text: 'Mesafeleri sayısal ölçekle karşılaştıralım.',
      startSec: 10,
      endSec: 18,
      durationSec: 8,
      mediaType: 'motion_graphic',
      motionSpec: { template: 'custom_html', data: { metric: '4.2 ly' } },
    },
    // Already MP4 scene (MUST BE EXCLUDED)
    {
      id: 'scene_3',
      orderNumber: 3,
      title: 'Mevcut Stok Video Klip',
      text: 'Teleskop kubbesi gece gökyüzüne açılıyor.',
      startSec: 18,
      endSec: 26,
      durationSec: 8,
      mediaType: 'stock_video',
      filename: 'media/stock/003_telescope.mp4',
    },
    // Close-up document/manuscript scene (penalized distortion risk)
    {
      id: 'scene_4',
      orderNumber: 4,
      title: 'Tarihi El Yazması Notlar',
      text: 'Arşivdeki eski gazete ve parşömen belgeleri yakından inceleniyor.',
      startSec: 26,
      endSec: 34,
      durationSec: 8,
      mediaType: 'ai_image',
      imagePath: 'media/images/004_manuscript.jpg',
      imagePrompt: 'Extreme close-up macro shot of handwritten manuscript calligraphy on parchment',
    },
    // Chapter 1 start (BÖLÜM 1) with approved still
    {
      id: 'scene_5',
      orderNumber: 5,
      title: 'BÖLÜM 1: İlk Radyo Sinyali',
      text: 'BÖLÜM 1 — Çölün ortasındaki dev radyo teleskop dizisi gün doğumunda ufka bakıyor.',
      startSec: 34,
      endSec: 44,
      durationSec: 10,
      mediaType: 'ai_image',
      isChapterStart: true,
      chapterTitle: 'BÖLÜM 1: İlk Radyo Sinyali',
      imagePath: 'media/images/005_radio_array.jpg',
      imagePrompt: 'Panoramic aerial landscape of desert radio observatory dishes at sunrise mist',
    },
    // Another custom_html via visualType (MUST BE EXCLUDED)
    {
      id: 'scene_6',
      orderNumber: 6,
      title: 'Frekans Diyagramı',
      text: 'Spektrum verisi ekranda beliriyor.',
      startSec: 44,
      endSec: 52,
      durationSec: 8,
      mediaType: 'ai_image',
      visualType: 'custom_html',
    },
    // Scene with videoClips mp4 (MUST BE EXCLUDED)
    {
      id: 'scene_7',
      orderNumber: 7,
      title: 'Mevcut AI Video Sahnesi',
      text: 'Uydu yörüngede süzülüyor.',
      startSec: 52,
      endSec: 60,
      durationSec: 8,
      mediaType: 'ai_image',
      videoClips: [{ path: 'media/ai_video/007_orbit.mp4', durationSec: 8 }],
    },
    // Atmospheric laboratory scene (Text-to-Video candidate, no still yet)
    {
      id: 'scene_8',
      orderNumber: 8,
      title: 'Karanlık Laboratuvar Salonu',
      text: 'Soğuk laboratuvar koridorunda ışık hüzmeleri toz zerrelerini aydınlatıyor.',
      startSec: 60,
      endSec: 70,
      durationSec: 10,
      mediaType: 'ai_image',
      imagePrompt: 'Wide architectural interior hall of a quiet physics laboratory with sunbeams and floating dust',
    },
    // Short transitional still
    {
      id: 'scene_9',
      orderNumber: 9,
      title: 'Kısa Ara Plan',
      text: 'Kısa geçiş.',
      startSec: 70,
      endSec: 73,
      durationSec: 3,
      mediaType: 'ai_image',
      imagePath: 'media/images/009_short.jpg',
    },
    // Chapter 2 start (BÖLÜM 2)
    {
      id: 'scene_10',
      orderNumber: 10,
      title: 'BÖLÜM 2: Fırtına ve Okyanus Ufku',
      text: 'BÖLÜM 2 — Atlantik fırtınasında araştırma gemisi dalgaların arasında ilerliyor.',
      startSec: 73,
      endSec: 84,
      durationSec: 11,
      mediaType: 'ai_image',
      isChapterStart: true,
      imagePath: 'media/images/010_ocean_storm.jpg',
      imagePrompt: 'Wide cinematic ocean storm horizon with lightning over dark sea waves',
    },
    // Atmospheric valley/mountain shot
    {
      id: 'scene_11',
      orderNumber: 11,
      title: 'Sisli Dağ Zirvesi Gözlemevi',
      text: 'Yüksek dağ zirvesinde sis bulutları kubbenin etrafından süzülüyor.',
      startSec: 84,
      endSec: 94,
      durationSec: 10,
      mediaType: 'ai_image',
      imagePath: 'media/images/011_mountain_mist.jpg',
      imagePrompt: 'Slow aerial establishing shot of mountain observatory wrapped in drifting mist',
    },
    // Another scenic peak
    {
      id: 'scene_12',
      orderNumber: 12,
      title: 'Çöl Vadisinde Alacakaranlık',
      text: 'Kızıl gün batımında antik gözlem kulesinin gölgeleri uzuyor.',
      startSec: 94,
      endSec: 104,
      durationSec: 10,
      mediaType: 'ai_image',
      imagePath: 'media/images/012_desert_twilight.jpg',
      imagePrompt: 'Wide landscape of ancient stone citadel ruins in desert valley at sunset twilight',
    },
    // Chapter 3 finale
    {
      id: 'scene_13',
      orderNumber: 13,
      title: 'BÖLÜM 3: Kozmik Ufuk Finali',
      text: 'BÖLÜM 3 — Gezegenlerin sessiz dansı ve yıldızlı gökyüzü.',
      startSec: 104,
      endSec: 116,
      durationSec: 12,
      mediaType: 'ai_image',
      isChapterStart: true,
      imagePath: 'media/images/013_cosmos_finale.jpg',
      imagePrompt: 'Panoramic view of cosmos planet horizon under starfield sky',
    },
    // Extra eligible scene to verify maxClips capping
    {
      id: 'scene_14',
      orderNumber: 14,
      title: 'Orman İçinde Ateş Işığı',
      text: 'Gece ormanında kamp ateşi kıvılcımları ağır ağır yükseliyor.',
      startSec: 116,
      endSec: 125,
      durationSec: 9,
      mediaType: 'ai_image',
      imagePath: 'media/images/014_forest_fire.jpg',
      imagePrompt: 'Wide atmospheric forest night with warm fire embers and rising smoke',
    },
  ];
}

async function run() {
  console.log('=== v4.3-F Video Director & Omni 1.2 Flash Isolated Test Suite ===');
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci-v43f-'));

  try {
    await test('1. harnesses/07_video_director.md loads cleanly within 500-650 token budget', () => {
      const content = loadHarness('video_director');
      assert.ok(content.length > 1000, 'Harness content should be substantial');
      assert.ok(content.includes('5–10') || content.includes('5-10'), 'Must define 5-10 golden scenes');
      assert.ok(content.includes('Image-to-Video'), 'Must prioritize Image-to-Video');
      assert.ok(content.includes('custom_html'), 'Must exclude custom_html infographics');
      assert.ok(content.includes(OMNI_VIDEO_SILENT_SUFFIX), 'Must mandate exact silent suffix');

      const stats = getHarnessStats();
      assert.ok(stats.harnesses.length >= 7, 'Expected at least 7 registered harnesses (01..07+)');
      const vd = stats.harnesses.find((h) => h.id === 'video_director');
      assert.ok(vd, 'video_director must be present in getHarnessStats()');
      assert.equal(vd.file, '07_video_director.md');
      assert.ok(
        vd.estimatedTokens >= 500 && vd.estimatedTokens <= 650,
        `07_video_director.md token budget must be 500-650, got ${vd.estimatedTokens}`
      );
    });

    await test('2. selectGoldenVideoScenes excludes custom_html & .mp4 and prioritizes Cold Open + chapters', () => {
      const scenes = buildMultiGenreDocumentaryScenes();
      const selected = selectGoldenVideoScenes(scenes, 7, 8);

      assert.equal(selected.length, 7, 'Should pick requested 7 golden scenes');
      const ids = selected.map((s) => s.sceneId);

      // Strictly excluded: custom_html (#2, #6) and already-MP4 (#3, #7)
      for (const forbidden of ['scene_2', 'scene_3', 'scene_6', 'scene_7']) {
        assert.ok(!ids.includes(forbidden), `Forbidden scene ${forbidden} must be excluded`);
      }

      // Must include Cold Open (#1) and all 3 BÖLÜM chapter starts (#5, #10, #13)
      assert.ok(ids.includes('scene_1'), 'Cold Open scene_1 must be selected');
      assert.ok(ids.includes('scene_5'), 'Chapter 1 scene_5 must be selected');
      assert.ok(ids.includes('scene_10'), 'Chapter 2 scene_10 must be selected');
      assert.ok(ids.includes('scene_13'), 'Chapter 3 scene_13 must be selected');

      // Distortion-risk manuscript macro (#4) should lose to atmospheric scenes
      assert.ok(!ids.includes('scene_4'), 'High-risk manuscript close-up should be deprioritized');

      // Chronologically sorted
      for (let i = 1; i < selected.length; i++) {
        assert.ok(
          selected[i].startSec >= selected[i - 1].startSec,
          'Selected scenes must be sorted chronologically'
        );
      }

      // Generation type detection (Image-to-Video vs Text-to-Video)
      const sc1 = selected.find((s) => s.sceneId === 'scene_1')!;
      assert.equal(sc1.generationType, 'image_to_video');
      assert.equal(sc1.imagePath, 'media/images/001_cold_open_nebula.jpg');
      assert.ok(sc1.outputFilename.endsWith('_omni.mp4'));

      const sc8 = selected.find((s) => s.sceneId === 'scene_8');
      if (sc8) {
        assert.equal(sc8.generationType, 'text_to_video');
        assert.equal(sc8.imagePath, undefined);
      }
    });

    await test('3. buildVideoDirectorPrompt compiles 0-quota Neon High prompt with 0 placeholders', () => {
      const scenes = buildMultiGenreDocumentaryScenes();
      const compiled = buildVideoDirectorPrompt({
        projectTitle: 'Evrenin Sessiz Sinyalleri',
        scenes,
        maxClips: 6,
        defaultDurationSec: 8,
        eraAnchor: {
          era: '20. Yüzyıl Bilim Tarihi & Modern Gözlemevi',
          timeRange: '1960–2025',
          geography: 'Atacama Çölü ve Uzay',
          forbiddenAnachronisms: ['neon cyberpunk logos', 'flying sci-fi cars'],
        },
        focusNote: 'Tüm kamera hareketleri son derece ağır ve dingin kalsın.',
      });

      assert.equal(compiled.selectedScenes.length, 6);
      assert.equal(compiled.skippedCount, 4, 'Should count 2 custom_html + 2 mp4 as skipped');
      assert.ok(compiled.estimatedPromptTokens > 500);
      assert.ok(!/\{\{[A-Z0-9_]+\}\}/.test(compiled.prompt), 'Prompt must contain 0 leftover {{PLACEHOLDER}} tokens');
      assert.ok(compiled.prompt.includes('Evrenin Sessiz Sinyalleri'));
      assert.ok(compiled.prompt.includes(OMNI_VIDEO_MODEL_LABEL));
      assert.ok(compiled.prompt.includes(OMNI_VIDEO_MODEL_ID));
      assert.ok(compiled.prompt.includes(OMNI_VIDEO_ASPECT_RATIO));
      assert.ok(compiled.prompt.includes(OMNI_VIDEO_RESOLUTION));
      assert.ok(compiled.prompt.includes('Atacama Çölü ve Uzay'));
      assert.ok(compiled.prompt.includes('flying sci-fi cars'));
      assert.ok(compiled.prompt.includes(OMNI_VIDEO_SILENT_SUFFIX));
    });

    await test('4. generateVideoJobsWithAi enforces allowFlashFallback: false & atomic save in tmpdir', async () => {
      const scenes = buildMultiGenreDocumentaryScenes();
      const capturedCalls: VideoDirectorLlmCallParams[] = [];

      const mockInvoker = async (params: VideoDirectorLlmCallParams) => {
        capturedCalls.push(params);
        const mockPayload = [
          {
            sceneIndex: 1,
            title: 'Cold Open: Nebula Horizon',
            prompt: 'Slow orbital push-in toward glowing cosmic nebula dust and twilight observatory silhouette',
            imagePath: 'media/images/001_cold_open_nebula.jpg',
            durationSec: 8,
            outputFilename: '001_Cold_Open_omni.mp4',
          },
          {
            sceneIndex: 5,
            title: 'BÖLÜM 1: İlk Radyo Sinyali',
            prompt: 'Slow aerial crane glide across desert radio dishes emerging from morning mist',
            imagePath: 'media/images/005_radio_array.jpg',
            durationSec: 99, // Should be clamped to 15
            outputFilename: '../../malicious/005_radio.avi', // Should be sanitized to .mp4 basename
          },
        ];
        return {
          text: '```json\n' + JSON.stringify(mockPayload, null, 2) + '\n```',
          modelUsed: 'gemini-4-hydrogen',
        };
      };

      const projectTmpDir = path.join(tmpRoot, 'proj_alpha');
      const result = await generateVideoJobsWithAi({
        input: {
          projectTitle: 'Evrenin Sessiz Sinyalleri',
          scenes,
          maxClips: 5,
          defaultDurationSec: 8,
        },
        llmInvoker: mockInvoker,
        projectDir: projectTmpDir,
      });

      assert.equal(capturedCalls.length, 1);
      assert.strictEqual(capturedCalls[0].allowFlashFallback, false, 'allowFlashFallback MUST be strictly false');
      assert.equal(result.modelUsed, 'gemini-4-hydrogen');
      assert.equal(result.jobs.length, 2);

      // Silent suffix automatically appended when omitted by LLM
      for (const job of result.jobs) {
        assert.ok(
          job.prompt.toLowerCase().includes('no speech') &&
            job.prompt.toLowerCase().includes('no music') &&
            job.prompt.toLowerCase().includes('no modern objects'),
          `Job prompt missing mandatory silent suffix: ${job.prompt}`
        );
      }

      // Clamping & filename sanitization
      assert.equal(result.jobs[1].durationSec, 15, 'Duration > 15s must clamp to 15s');
      assert.equal(result.jobs[1].outputFilename, '005_radio.mp4', 'Traversal & non-mp4 ext must be sanitized');

      // Saved file verification inside tmpRoot
      assert.ok(result.savedPath && fs.existsSync(result.savedPath), 'video_jobs.json must be saved atomically');
      assert.ok(result.savedPath.startsWith(projectTmpDir), 'Saved file must stay inside projectTmpDir');
      const diskJobs = JSON.parse(await fsp.readFile(result.savedPath, 'utf-8'));
      assert.equal(diskJobs.length, 2);

      // Path traversal guard in saveVideoJobsFile
      await assert.rejects(
        () => saveVideoJobsFile(projectTmpDir, result.jobs, '../escape.json'),
        /Geçersiz video_jobs dosya adı/
      );
    });

    await test('5. Static security audit: allowFlashFallback: false & zero Flash model fallback in videoDirector/server', async () => {
      assert.strictEqual(VIDEO_DIRECTOR_ALLOW_FLASH_FALLBACK, false);

      const vdSrc = await fsp.readFile(path.join(__dirname, 'videoDirector.ts'), 'utf-8');
      assert.ok(
        vdSrc.includes('export const VIDEO_DIRECTOR_ALLOW_FLASH_FALLBACK = false as const;'),
        'videoDirector.ts must lock VIDEO_DIRECTOR_ALLOW_FLASH_FALLBACK = false as const'
      );
      assert.ok(!vdSrc.includes('gemini-3.1-flash-lite'), 'videoDirector.ts must never reference flash-lite');
      assert.ok(!vdSrc.includes('gemini-3.8-flash'), 'videoDirector.ts must never reference 3.8-flash');

      const serverSrc = await fsp.readFile(path.resolve(__dirname, '..', 'server.ts'), 'utf-8');
      assert.ok(serverSrc.includes("'/api/video-director/select'"), 'Missing /api/video-director/select route');
      assert.ok(serverSrc.includes("'/api/video-director/prompt'"), 'Missing /api/video-director/prompt route');
      assert.ok(
        serverSrc.includes("'/api/video-director/generate-jobs'"),
        'Missing /api/video-director/generate-jobs route'
      );
      assert.ok(
        serverSrc.includes('allowFlashFallback: false'),
        'server.ts must enforce allowFlashFallback: false'
      );
      assert.ok(
        serverSrc.includes("body.mode === 'video'") && serverSrc.includes("'--video-jobs'"),
        'run-aistudiobot endpoint must support mode: video and --video-jobs'
      );
    });

    await test('6. render-engine/render_v2.py guarantees scene MP4 native audio isolation (0:v + -an + Omni mute)', async () => {
      const renderPyPath = path.join(REPO_ROOT, 'render-engine', 'render_v2.py');
      const renderSrc = await fsp.readFile(renderPyPath, 'utf-8');

      assert.ok(
        renderSrc.includes('SCENE_MP4_STRIP_NATIVE_AUDIO_DEFAULT = True'),
        'render_v2.py must define SCENE_MP4_STRIP_NATIVE_AUDIO_DEFAULT = True'
      );
      assert.ok(
        renderSrc.includes('def should_extract_ai_video_audio('),
        'render_v2.py must expose should_extract_ai_video_audio guard'
      );
      assert.ok(
        renderSrc.includes(
          'studio_flow.get("enableAiVideoAudio", not SCENE_MP4_STRIP_NATIVE_AUDIO_DEFAULT)'
        ),
        'enableAiVideoAudio must default to False (not SCENE_MP4_STRIP_NATIVE_AUDIO_DEFAULT) so Omni native audio never leaks'
      );
      // Verify prepare_video_scene maps only video stream + strips audio with -an
      assert.ok(
        renderSrc.includes('[{in_idx}:v]') && renderSrc.includes('"-an"'),
        'prepare_video_scene must map video-only stream and pass -an'
      );

      // Behavioral verification via python3 (zero side effects, zero API calls)
      const pyCheck = [
        'import sys, pathlib',
        `sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'render-engine'))})`,
        'import render_v2 as rv',
        'assert rv.SCENE_MP4_STRIP_NATIVE_AUDIO_DEFAULT is True',
        // Default disabled -> always False
        'assert rv.should_extract_ai_video_audio({"mediaType": "ai_video"}, "media/ai_video/001_clip.mp4", False) is False',
        // Even if enabled, Omni clips MUST stay muted!
        'assert rv.should_extract_ai_video_audio({"mediaType": "ai_video"}, "media/ai_video/001_Hero_omni.mp4", True) is False',
        'assert rv.should_extract_ai_video_audio({"mediaType": "ai_video", "videoEngine": "gemini-omni-1.2-flash"}, "media/ai_video/002_clip.mp4", True) is False',
        'assert rv.should_extract_ai_video_audio({"mediaType": "ai_video", "muteNativeAudio": True}, "media/ai_video/003_clip.mp4", True) is False',
        // Non-ai_video (e.g. stock_video) stays muted
        'assert rv.should_extract_ai_video_audio({"mediaType": "stock_video"}, "media/stock/004.mp4", True) is False',
        'print("AUDIO_ISOLATION_OK")',
      ].join('\n');

      const pyOut = execFileSync('python3', ['-c', pyCheck], { encoding: 'utf-8' });
      assert.ok(pyOut.includes('AUDIO_ISOLATION_OK'), `Unexpected python check output: ${pyOut}`);
    });

    console.log(`\nALL ${passed} v4.3-F VIDEO DIRECTOR TESTS PASSED!`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
