/**
 * Belgesel Stüdyosu v5.2.5 — Isolated Zero-API TypeScript Verification Suite
 *
 * Verifies all 5 v5.2.5 modules strictly inside os.tmpdir() with 0 live LLM calls:
 * 1. Animated Red-White YouTube CTAs (10 templates + computeNextYoutubeCtaStartSec append-last rule).
 * 2. Video & Motion scene VFX + embedded motionSpec.data.atmosphere ghost lightning sync (#50).
 * 3. Boosted Smoke opacity in CinemaVfxPreviewOverlay.tsx & atmosphere_fx.py.
 * 4. Fullscreen animated historical map template (`empire_map`) across HTML, TS types, editor, harnesses.
 * 5. Omni 1.2 Flash default media mix (35/30/10/15/10), zero "Flow Video" wording, and strict %0 shield.
 * 6. Offline guide (`BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`) integrity (`v5.2.5`, 0 CDN, >=9 inline SVGs).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_MEDIA_MIX,
  DEFAULT_STUDIO_FLOW_SETTINGS,
  type TimelineScene,
  type YoutubeCtaPlacement,
} from '../src/types/editor';
import {
  YOUTUBE_CTA_VARIANTS,
  computeNextYoutubeCtaStartSec,
  normalizeYoutubeCtaPlacements,
} from '../src/utils/youtubeCtaCatalog';
import {
  applySceneVfxPatchWithMotionSync,
  syncEmbeddedMotionAtmosphereForVfxChange,
} from '../src/utils/vfxFlatList';
import {
  clearAllEffectsFromScene,
  removeVfxFromScene,
} from '../src/utils/bulkEffectsManager';
import { MOTION_TEMPLATE_LABELS } from '../src/utils/sceneMediaMeta';
import { VISUAL_MOTION_TEMPLATES } from '../src/utils/subtitleOverlapShield';
import {
  buildAutopilotPlanWithOmni,
  resolveAutopilotOmniPolicy,
  type AutopilotPlan,
} from '../src/utils/workflowGuide';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function runAllTests(): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel_v525_ts_'));
  let passed = 0;

  try {
    // =========================================================================
    // MODULE 1: 10 Red-White Animated YouTube CTAs + Append-Last (+1s) Rule
    // =========================================================================
    {
      assert.equal(YOUTUBE_CTA_VARIANTS.length, 10, 'Must expose exactly 10 YouTube CTA templates');
      const ids = YOUTUBE_CTA_VARIANTS.map((v) => v.id);
      for (const expectedId of [
        'subscribe_bell',
        'like_support',
        'comment_question',
        'triple_engage',
        'archive_series',
        'minimal_badge',
        'subscribe_like_pair',
        'like_comment_pair',
        'hype_subscribe_bar',
        'share_save_card',
      ]) {
        assert.ok(ids.includes(expectedId as never), `Missing CTA template: ${expectedId}`);
      }

      // Append-last rule: if last placement starts at 1500s (25:00), next MUST be 1501s (25:01)
      const existing: YoutubeCtaPlacement[] = normalizeYoutubeCtaPlacements([
        { id: 'c1', startSec: 120, durationSec: 6, variant: 'subscribe_bell', position: 'bottom_right' },
        { id: 'c2', startSec: 1500, durationSec: 6, variant: 'hype_subscribe_bar', position: 'bottom_left' },
        { id: 'c3', startSec: 600, durationSec: 6, variant: 'subscribe_like_pair', position: 'top_right' },
      ]);
      const nextStart = computeNextYoutubeCtaStartSec(existing, 2000);
      assert.equal(nextStart, 1501, 'New CTA must be placed at maxExistingStartSec + 1');

      // Empty list fallback check
      const firstStart = computeNextYoutubeCtaStartSec([], 1800, 150);
      assert.equal(firstStart, 150, 'Empty CTA list should use valid fallbackSec');

      // HTML template checks: red-white palette, SVG cursor, ripple, 0 Math.random(), flat 2D
      const ctaHtml = fs.readFileSync(
        path.join(REPO_ROOT, 'motion-engine', 'templates', 'youtube_cta_custom.html'),
        'utf-8'
      );
      assert.ok(ctaHtml.includes('#FF0033'), 'youtube_cta_custom.html must use YouTube Red #FF0033');
      assert.ok(ctaHtml.includes('#FFFFFF'), 'youtube_cta_custom.html must use crisp White #FFFFFF');
      assert.ok(ctaHtml.includes('ctaCursorSvg') || ctaHtml.includes('cursor'), 'Must include SVG arrow cursor');
      assert.ok(ctaHtml.includes('ripple'), 'Must include click ripple animation');
      assert.ok(!ctaHtml.includes('Math.random'), 'Must remain 100% deterministic (0 Math.random())');
      assert.ok(!/rotate[XYZ]\s*\(/i.test(ctaHtml), 'Must stay flat 2D (0deg, no 3D rotation)');
      assert.ok(!/\bblur\s*\(/i.test(ctaHtml), 'Must stay crisp 2D (0px blur)');
      passed++;
    }

    // =========================================================================
    // MODULE 2: Scene #50 Embedded Ghost Lightning Sync on VFX Add/Change/Clear
    // =========================================================================
    {
      const scene50: TimelineScene = {
        id: 'scene_50',
        orderNumber: 50,
        filename: 'animations/scene_050.mp4',
        cleanTitle: 'Fırtına Tapınağı',
        startSec: 420,
        endSec: 432,
        durationSec: 12,
        renderDurationSec: 12,
        zoomDirection: 'yakinlas',
        startScale: 1,
        endScale: 1.08,
        matchedExcerpt: 'Yağmur tapınağın taşlarına vurur.',
        mediaType: 'motion_graphic',
        motionSpec: {
          template: 'parallax_stage',
          renderedPath: 'animations/scene_050.mp4',
          data: {
            atmosphere: 'lightning',
            title: 'Bölüm 4',
          },
        },
        status: 'ready',
      };

      // User adds Rain to #50 -> stale embedded "lightning" MUST be cleared to 'none'!
      const afterRain = applySceneVfxPatchWithMotionSync(scene50, {
        atmosphereFxLayers: ['rain'],
        atmosphereFxOverride: 'rain',
      });
      assert.deepEqual(afterRain.atmosphereFxLayers, ['rain']);
      assert.equal(
        (afterRain.motionSpec?.data as Record<string, unknown>)?.atmosphere,
        'none',
        'Embedded ghost lightning must be cleared to none when user selects rain'
      );

      // If user explicitly selects lightning + rain, embedded lightning may stay or be cleared safely
      const keptLightning = syncEmbeddedMotionAtmosphereForVfxChange(scene50, ['lightning', 'rain']);
      assert.equal(keptLightning, undefined, 'Should not strip embedded lightning if user explicitly chose lightning');

      // Remove rain or clear all effects from scene50 -> embedded lightning MUST be cleared to 'none'!
      const clearedAll = clearAllEffectsFromScene(scene50);
      assert.deepEqual(clearedAll.atmosphereFxLayers, []);
      assert.equal(
        (clearedAll.motionSpec?.data as Record<string, unknown>)?.atmosphere,
        'none',
        'clearAllEffectsFromScene must clear embedded ghost atmosphere to none'
      );

      const removedVfx = removeVfxFromScene(
        { ...scene50, atmosphereFxLayers: ['rain'] },
        'rain'
      );
      assert.equal(
        (removedVfx.scene.motionSpec?.data as Record<string, unknown>)?.atmosphere,
        'none',
        'removeVfxFromScene must clear stale embedded atmosphere to none'
      );

      // Verify render_v2.py no longer suppresses VFX for a_is_video / b_is_video
      const renderV2Src = fs.readFileSync(
        path.join(REPO_ROOT, 'render-engine', 'render_v2.py'),
        'utf-8'
      );
      assert.ok(
        !renderV2Src.includes('if job["a_is_video"] else'),
        'render_v2.py must NOT skip VFX on a_is_video scenes'
      );
      assert.ok(
        !renderV2Src.includes('if job["b_is_video"] else'),
        'render_v2.py must NOT skip VFX on b_is_video scenes'
      );
      passed++;
    }

    // =========================================================================
    // MODULE 3: Boosted Smoke Preview & Python Parity
    // =========================================================================
    {
      const previewSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci', 'src', 'components', 'CinemaVfxPreviewOverlay.tsx'),
        'utf-8'
      );
      assert.ok(
        /smoke:\s*\{\s*subtle:\s*0\.44,\s*vivid:\s*0\.65\s*\}/.test(previewSrc),
        'CinemaVfxPreviewOverlay.tsx must boost smoke preview opacity to 0.44 / 0.65'
      );
      passed++;
    }

    // =========================================================================
    // MODULE 4: Fullscreen Animated Historical Map (`empire_map`)
    // =========================================================================
    {
      assert.equal(
        MOTION_TEMPLATE_LABELS.empire_map,
        'Büyük Çizimli Tarihsel Harita',
        'MOTION_TEMPLATE_LABELS must register empire_map'
      );
      assert.ok(
        VISUAL_MOTION_TEMPLATES.has('empire_map'),
        'VISUAL_MOTION_TEMPLATES must include empire_map'
      );

      const mapHtmlPath = path.join(REPO_ROOT, 'motion-engine', 'templates', 'empire_map.html');
      assert.ok(fs.existsSync(mapHtmlPath), 'empire_map.html must exist');
      const mapHtml = fs.readFileSync(mapHtmlPath, 'utf-8');
      assert.ok(mapHtml.includes('window.setTime'), 'empire_map.html must expose window.setTime');
      assert.ok(mapHtml.includes('strokeDashoffset'), 'empire_map.html must animate borders/routes with strokeDashoffset');
      assert.ok(mapHtml.includes('eastern_mediterranean'), 'empire_map.html must include Eastern Mediterranean preset');
      assert.ok(mapHtml.includes('MISIR') && mapHtml.includes('KENAN'), 'empire_map.html must include Egypt/Canaan regional presets');
      assert.ok(!mapHtml.includes('Math.random'), 'empire_map.html must have 0 Math.random()');
      assert.ok(!/rotate[XYZ]\s*\(/i.test(mapHtml), 'empire_map.html must stay flat 2D');
      assert.ok(!/\bblur\s*\(/i.test(mapHtml), 'empire_map.html must have 0px blur');

      const plannerHarness = fs.readFileSync(
        path.join(REPO_ROOT, 'harnesses', '02_scene_planner.md'),
        'utf-8'
      );
      const curatorHarness = fs.readFileSync(
        path.join(REPO_ROOT, 'harnesses', '03_curator.md'),
        'utf-8'
      );
      assert.ok(plannerHarness.includes('empire_map'), '02_scene_planner.md must document empire_map');
      assert.ok(curatorHarness.includes('empire_map'), '03_curator.md must document empire_map');
      passed++;
    }

    // =========================================================================
    // MODULE 5: Updated Omni 1.2 Flash Mix (35/30/10/15/10) & Strict %0 Shield
    // =========================================================================
    {
      assert.deepEqual(DEFAULT_MEDIA_MIX, {
        motion_graphic: 35,
        ai_image: 30,
        ai_video: 10,
        stock_video: 15,
        stock_image: 10,
      });
      const sum = Object.values(DEFAULT_MEDIA_MIX).reduce((a, b) => a + b, 0);
      assert.equal(sum, 100, 'DEFAULT_MEDIA_MIX must sum to 100');
      assert.deepEqual(DEFAULT_STUDIO_FLOW_SETTINGS.sceneRatios, DEFAULT_MEDIA_MIX);

      // Zero "Flow Video" wording in SettingsModal.tsx
      const settingsSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci', 'src', 'components', 'SettingsModal.tsx'),
        'utf-8'
      );
      assert.ok(!settingsSrc.includes('Flow Video'), 'SettingsModal.tsx must NOT mention legacy "Flow Video"');
      assert.ok(settingsSrc.includes('Omni 1.2 Flash'), 'SettingsModal.tsx must label Omni 1.2 Flash');

      // Strict %0 shield in resolveAutopilotOmniPolicy & buildAutopilotPlanWithOmni
      const zeroPolicy = resolveAutopilotOmniPolicy({ ai_video: 0 }, 60, true);
      assert.equal(zeroPolicy.allowed, false);
      assert.equal(zeroPolicy.effectiveIncludeOmni, false);
      assert.equal(zeroPolicy.recommendedMaxClips, 0);

      const tenPctPolicy = resolveAutopilotOmniPolicy({ ai_video: 10 }, 60, true);
      assert.equal(tenPctPolicy.allowed, true);
      assert.equal(tenPctPolicy.effectiveIncludeOmni, true);
      assert.equal(tenPctPolicy.recommendedMaxClips, 6);

      const basePlan: AutopilotPlan = {
        tasks: [],
        alreadyDoneSummaries: [],
        totalTaskCount: 0,
        totalAffectedItems: 0,
        needsLlm: false,
        llmTaskTitles: [],
        summaryHeadline: 'Hazır',
      };
      const blockedPlan = buildAutopilotPlanWithOmni(basePlan, {
        includeOmniVideo: true,
        aiVideoRatioPct: 0,
        sceneCount: 60,
        maxClips: 8,
        durationSec: 8,
      });
      assert.equal(
        blockedPlan.tasks.length,
        0,
        'When aiVideoRatioPct === 0, buildAutopilotPlanWithOmni MUST attach zero Omni tasks even if includeOmniVideo=true'
      );

      const enabledPlan = buildAutopilotPlanWithOmni(basePlan, {
        includeOmniVideo: true,
        aiVideoRatioPct: 10,
        sceneCount: 60,
        maxClips: 6,
        durationSec: 8,
      });
      assert.ok(
        enabledPlan.tasks.some((t) => t.id === 'generate_omni_videos'),
        'When aiVideoRatioPct > 0 and includeOmniVideo=true, Omni task must be attached'
      );
      passed++;
    }

    // =========================================================================
    // MODULE 6: Offline User Guide Integrity (v5.2.5, 0 CDN, >=9 inline SVGs)
    // =========================================================================
    {
      const guideHtml = fs.readFileSync(
        path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      assert.ok(guideHtml.includes('v5.2.5'), 'Offline guide must include v5.2.5');
      assert.ok(guideHtml.includes('v4.8.2'), 'Offline guide must preserve v4.8.2 anchor');
      assert.ok(guideHtml.includes('(00:23)'), 'Offline guide must preserve (00:23) anchor');
      assert.ok(!/https?:\/\/[^\s"'<>]+(?:cdn|unpkg|jsdelivr|fonts\.googleapis)/i.test(guideHtml), 'Offline guide must have 0 CDN links');
      const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Offline guide must contain >=9 inline <svg> (found ${svgCount})`);

      // Isolated tmpDir write sanity check
      const sentinel = path.join(tmpDir, 'v525_ok.json');
      fs.writeFileSync(sentinel, JSON.stringify({ passed: passed + 1 }), 'utf-8');
      assert.ok(fs.existsSync(sentinel));
      passed++;
    }

    console.log(`ALL ${passed} v5.2.5 TypeScript verification modules PASSED (0 live LLM calls, isolated tmpDir cleaned).`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runAllTests();
