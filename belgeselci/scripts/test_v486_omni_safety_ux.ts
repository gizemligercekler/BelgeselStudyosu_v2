import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildVideoDirectorPrompt,
  containsMinorSubjectForOmniVideo,
  generateVideoJobsWithAi,
  OMNI_MINOR_SAFETY_REASON,
  sanitizeOmniVideoPromptForSafety,
  selectGoldenVideoScenes,
  type VideoDirectorSceneInput,
} from '../server/videoDirector.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v486-omni-safety-'));
  let passed = 0;

  const test = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  try {
    console.log('=== Belgesel Stüdyosu v4.8.6 Omni Çocuk/Güvenlik Kalkanı & Apple Sade UX Testleri ===');

    // 1) Pure 0-LLM minor-subject detector (TR + EN, field coverage, zero false positives)
    await test('containsMinorSubjectForOmniVideo: TR/EN tüm alanlar taranır ve yanlış pozitif üretmez', () => {
      assert.equal(containsMinorSubjectForOmniVideo({ title: 'A young boy near the altar' }), true);
      assert.equal(
        containsMinorSubjectForOmniVideo({ imagePrompt: 'Photorealistic children gathered at dawn' }),
        true
      );
      assert.equal(
        containsMinorSubjectForOmniVideo({ matchedExcerpt: 'Antik Kartaca tapınağında çocuk kurbanı anlatılır.' }),
        true
      );
      assert.equal(
        containsMinorSubjectForOmniVideo({ era: 'Bronze Age infant burial ritual' }),
        true
      );
      assert.equal(
        containsMinorSubjectForOmniVideo({ visualDescription: 'A little girl holding an oil lamp' }),
        true
      );
      assert.equal(containsMinorSubjectForOmniVideo({ title: 'Bebeğini taşıyan rahibe' }), true);
      assert.equal(containsMinorSubjectForOmniVideo({ title: 'Oğlan ve kız figürü' }), true);
      assert.equal(containsMinorSubjectForOmniVideo({ title: 'Kiz cocuk yavru' }), true);
      assert.equal(containsMinorSubjectForOmniVideo({ imagePrompt: 'A teenager and toddler in ruins' }), true);
      assert.equal(containsMinorSubjectForOmniVideo({ imagePrompt: 'Firstborn son and daughter of the king' }), true);
      assert.equal(containsMinorSubjectForOmniVideo({ imagePrompt: 'Minor youth standing in courtyard' }), true);

      // Must NOT false-positive on Turkish words like "kızıl", "boyut", "son bölüm"
      assert.equal(
        containsMinorSubjectForOmniVideo({
          title: 'Kızıl Gün Batımında Antik Tapınak',
          matchedExcerpt: 'En son bölümde boyutları devasa taş sütunlar yükselir.',
          imagePrompt: 'Wide establishing shot of weathered basalt ruins in crimson sunset mist',
          era: 'Demir Çağı Levant',
          visualDescription: 'Empty stone sanctuary courtyard with drifting incense smoke',
        }),
        false
      );
    });

    // 2) selectGoldenVideoScenes: heavy penalty against minor scenes + forced T2V (imagePath: null) fallback
    await test('selectGoldenVideoScenes: çocuklu sahneleri cezalandırır, seçilirse T2V + imagePath: null zorunlu kılar', () => {
      const scenes: VideoDirectorSceneInput[] = [
        {
          id: 'sc_minor_cold',
          orderNumber: 1,
          title: 'Cold Open: Tapınakta Çocuk Kurbanı',
          matchedExcerpt: 'Baal sunağında küçük bir çocuk bekliyordu.',
          startSec: 0,
          endSec: 12,
          durationSec: 12,
          mediaType: 'ai_image',
          isChapterStart: true,
          imagePath: 'media/images/001_minor_child.jpg',
          imagePrompt: 'Photorealistic young boy standing before burning bronze altar in temple',
        },
        {
          id: 'sc_safe_1',
          orderNumber: 2,
          title: 'BÖLÜM 1: Ugarit Taş Kalıntıları',
          matchedExcerpt: 'Akdeniz kıyısında rüzgarlı taş kalıntılar yükselir.',
          startSec: 12,
          endSec: 22,
          durationSec: 10,
          mediaType: 'ai_image',
          isChapterStart: true,
          imagePath: 'media/images/002_ugarit_ruins.jpg',
          imagePrompt: 'Wide aerial establishing shot of ancient stone temple ruins at twilight',
        },
        {
          id: 'sc_safe_2',
          orderNumber: 3,
          title: 'Fırtına Bulutları ve Dağ Zirvesi',
          matchedExcerpt: 'Safon Dağı üzerinde şimşekler çakıyor.',
          startSec: 22,
          endSec: 32,
          durationSec: 10,
          mediaType: 'ai_image',
          imagePath: 'media/images/003_storm_mountain.jpg',
          imagePrompt: 'Panoramic mountain summit under dark storm clouds and lightning horizon',
        },
        {
          id: 'sc_safe_3',
          orderNumber: 4,
          title: 'Bronz Meşaleli Tapınak Avlusu',
          matchedExcerpt: 'Boş taş avluda meşale ışıkları titreşiyor.',
          startSec: 32,
          endSec: 42,
          durationSec: 10,
          mediaType: 'ai_image',
          imagePath: 'media/images/004_temple_torches.jpg',
          imagePrompt: 'Wide interior hall of ancient stone sanctuary illuminated by flickering torches',
        },
      ];

      // When asking for 3 clips out of 4 (3 safe + 1 minor Cold Open), child-free atmospheric scenes MUST win
      const top3 = selectGoldenVideoScenes(scenes, 3, 8);
      assert.equal(top3.length, 3);
      assert.ok(
        !top3.some((s) => s.sceneId === 'sc_minor_cold'),
        'Minor-subject scene must be heavily penalized and lose to child-free atmospheric scenes'
      );
      for (const s of top3) {
        assert.equal(s.generationType, 'image_to_video');
        assert.ok(typeof s.imagePath === 'string' && s.imagePath.startsWith('media/images/'));
      }

      // When no alternative exists (asking for 4 clips out of 4), minor scene MUST be forced to T2V + imagePath: null
      const all4 = selectGoldenVideoScenes(scenes, 4, 8);
      assert.equal(all4.length, 4);
      const minorPicked = all4.find((s) => s.sceneId === 'sc_minor_cold');
      assert.ok(minorPicked, 'Fallback selection should include minor scene only when no alternative remains');
      assert.equal(minorPicked.generationType, 'text_to_video');
      assert.strictEqual(minorPicked.imagePath, null, 'Minor scene MUST strictly enforce imagePath: null');
      assert.ok(
        minorPicked.reasonSummary.includes(OMNI_MINOR_SAFETY_REASON),
        `reasonSummary must include "${OMNI_MINOR_SAFETY_REASON}", got: ${minorPicked.reasonSummary}`
      );
    });

    // 3) Prompt directive + local sanitizer + generateVideoJobsWithAi safety enforcement (0 live LLM)
    await test('buildVideoDirectorPrompt & generateVideoJobsWithAi: çocuk tasviri yasak + lokal temizleyici + imagePath: null', async () => {
      const minorOnlyScenes: VideoDirectorSceneInput[] = [
        {
          id: 'scene_10',
          orderNumber: 10,
          title: 'Tophet Kutsal Alanı ve Çocuk Anlatısı',
          matchedExcerpt: 'Kartaca Tophet alanında çocuk adakları tartışılır.',
          startSec: 100,
          endSec: 110,
          durationSec: 10,
          mediaType: 'ai_image',
          imagePath: 'media/images/010_tophet_child.jpg',
          imagePrompt: 'A young boy standing next to carved limestone stelae at dusk',
        },
      ];

      const compiled = buildVideoDirectorPrompt({
        projectTitle: 'Baal İnancı Belgeseli',
        scenes: minorOnlyScenes,
        maxClips: 5,
        defaultDurationSec: 8,
      });
      assert.ok(
        compiled.prompt.includes('GÜVENLİK KALKANI') && compiled.prompt.includes('mimari'),
        'Compiled prompt must include minor safety directive steering to architecture/atmosphere'
      );

      const cleaned = sanitizeOmniVideoPromptForSafety(
        'Slow push-in on a photorealistic young boy and little girl beside ancient temple stones'
      );
      assert.equal(containsMinorSubjectForOmniVideo({ imagePrompt: cleaned }), false);

      let seenSystemInstruction = '';
      const mockRes = await generateVideoJobsWithAi({
        input: {
          projectTitle: 'Baal İnancı Belgeseli',
          scenes: minorOnlyScenes,
          maxClips: 5,
          defaultDurationSec: 8,
        },
        projectDir: tmpDir,
        llmInvoker: async (params) => {
          assert.strictEqual(params.allowFlashFallback, false);
          seenSystemInstruction = params.systemInstruction;
          return {
            modelUsed: 'gemini-4-hydrogen',
            text: JSON.stringify([
              {
                sceneIndex: 10,
                title: 'Tophet Kutsal Alanı',
                prompt: 'Slow cinematic dolly toward a young boy standing by weathered stone stelae at twilight',
                imagePath: 'media/images/010_tophet_child.jpg', // Even if LLM tries to attach I2V still, must be stripped!
                durationSec: 8,
                outputFilename: '010_Tophet_omni.mp4',
              },
            ]),
          };
        },
      });

      assert.ok(
        seenSystemInstruction.includes('GÜVENLİK KALKANI'),
        'LLM systemInstruction must include Omni minor safety directive'
      );
      assert.equal(mockRes.jobs.length, 1);
      assert.strictEqual(mockRes.jobs[0].imagePath, null, 'Minor job MUST force imagePath: null');
      assert.equal(
        containsMinorSubjectForOmniVideo({ imagePrompt: mockRes.jobs[0].prompt }),
        false,
        `Sanitized job prompt must not retain minor words: ${mockRes.jobs[0].prompt}`
      );
      assert.ok(mockRes.savedPath && fs.existsSync(mockRes.savedPath));
    });

    // 4) AutopilotModal.tsx & Step2Timeline.tsx Apple-clean zero-clutter UX verification
    await test('AutopilotModal.tsx & Step2Timeline.tsx: Ayarla altında gizli dropdownlar, tek ana buton ve sade akış', () => {
      const autopilotSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'AutopilotModal.tsx'),
        'utf-8'
      );
      const step2Src = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'Step2Timeline.tsx'),
        'utf-8'
      );

      assert.ok(
        autopilotSrc.includes('🎬 Altın Sahneleri AI Videosuna Çevir'),
        'AutopilotModal must show clean single-line Omni toggle title'
      );
      assert.ok(
        autopilotSrc.includes('useState<boolean>(false)') &&
          autopilotSrc.includes('showOmniSettings') &&
          autopilotSrc.includes("{showOmniSettings ? 'Gizle' : 'Ayarla'}") &&
          autopilotSrc.includes('{showOmniSettings && ('),
        'AutopilotModal must hide scene count & duration dropdowns behind collapsed Ayarla toggle by default'
      );
      assert.ok(
        !autopilotSrc.includes('bekleyen iş'),
        'AutopilotModal must remove the noisy green "bekleyen iş" badge'
      );
      assert.ok(
        autopilotSrc.includes('🎬 AI Videolarını Başlat →'),
        'AutopilotModal must morph the finished primary CTA into a single "🎬 AI Videolarını Başlat →" button when Omni toggle is on'
      );
      assert.ok(
        !autopilotSrc.includes('🚀 Omni AI Videolarını Üret'),
        'AutopilotModal must not show a redundant second Omni launch button alongside Final Render'
      );
      assert.ok(
        autopilotSrc.includes('liveSteps.length > 1'),
        'AutopilotModal must hide redundant overall progress bar for single-step runs'
      );
      assert.ok(
        !step2Src.includes('Omni Videoları Üret'),
        'Step2Timeline must remove redundant Omni Videoları Üret button from YZ Görsel Botu tab'
      );
      assert.ok(
        step2Src.includes('Omni Video (Omni 1.2 Flash)'),
        'Step2Timeline must keep clean secondary Omni Video link'
      );
    });

    // 5) Offline user guide + server.ts constitution guards
    await test('Kılavuz (0 CDN, >=9 SVG, v4.8.6/v4.8.5/v4.8.4/v4.8.2/(00:23)) & server.ts anayasa korumaları', () => {
      const guideHtml = fs.readFileSync(
        path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      const externalUrls = guideHtml.match(/https?:\/\/[^\s"'<>]+/gi) || [];
      assert.equal(externalUrls.length, 0, `User guide must have 0 external URLs, found: ${externalUrls.join(', ')}`);

      const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `User guide must have >= 9 inline SVGs, found ${svgCount}`);

      for (const token of ['v4.8.6', 'v4.8.5', 'v4.8.4', 'v4.8.2', '(00:23)']) {
        assert.ok(guideHtml.includes(token), `User guide missing required token: ${token}`);
      }

      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      assert.ok(
        serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"),
        'server.ts must preserve BRAND_INTRO_CACHE_VERSION = v4.8.2'
      );
      assert.ok(
        serverSrc.includes('allowFlashFallback: false'),
        'server.ts must preserve allowFlashFallback: false'
      );
    });

    console.log(`\n✅ TÜM v4.8.6 OMNI GÜVENLİK & UX TESTLERİ GEÇTİ (${passed}/${passed} PASS)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('❌ TEST FAILED:', err);
  process.exit(1);
});
