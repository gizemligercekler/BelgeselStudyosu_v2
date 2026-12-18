/**
 * Belgesel Stüdyosu v5.2.17 — Isolated 0-LLM Verification Suite:
 *   1. Cinematic Color Grading CSS live filter map (`COLOR_GRADING_LIVE_FILTERS` &
 *      `resolveLiveColorGradingCss`): all 6 presets mapped cleanly, 0 `blur()`, distinct
 *      non-neutral visuals, strict exemption for `motion_graphic`/`custom_html`/`brand_intro`,
 *      and instant response even when `includeSceneLightingMood: false`.
 *   2. 0.1s Live Theme + Cultural Motif HTML Preview (`buildLiveThemeMotifPreviewHtml`):
 *      all 5 themes × 4 motifs render flat 2D sharp (`0deg/0px`, 0 `blur()`,
 *      0 `perspective/rotateX/rotateY`, 0 external CDN), with theme hex colors,
 *      SVG motif overlay, XSS escaping, and zero hardcoded channel names.
 *   3. `pickThemeLookSampleScenes` & `buildFallbackGradingSceneSvgDataUri` offline 16:9 SVG frame.
 *   4. Top bar Model Route Badge Sync (`formatActiveLlmRouteBadge` & `formatActiveLlmLabel`):
 *      accurate routes for `allowFlashFallback: true/false`, `gemini-4-helium`, Colab fallback,
 *      and strict `flash-lite` ban.
 *   5. `ThemeAndLookPreviewModal.tsx`, `Step2Timeline.tsx`, `App.tsx` wiring + `os.tmpdir()`
 *      isolated preview artifact verification.
 *   6. Offline User Guide invariants (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.17`).
 *
 * Strictly isolated inside `os.tmpdir()`, 0 live LLM calls, Windows-compatible, cleaned up in `finally`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CULTURAL_MOTIF_IDS,
  MOTION_THEME_IDS,
  MOTION_THEMES,
} from '../server/motionThemes.ts';
import {
  DEFAULT_EDITOR_SETTINGS,
  formatActiveLlmLabel,
  type TimelineScene,
} from '../src/types/editor.ts';
import {
  type MoodSceneLike,
  VISUAL_MOOD_PRESET_IDS,
} from '../src/utils/visualMood.ts';
import {
  buildFallbackGradingSceneSvgDataUri,
  buildLiveThemeMotifPreviewHtml,
  COLOR_GRADING_LIVE_FILTERS,
  formatActiveLlmRouteBadge,
  pickThemeLookSampleScenes,
  resolveLiveColorGradingCss,
} from '../src/utils/themeLivePreview.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function makeMockScene(overrides: Partial<TimelineScene>): TimelineScene {
  return {
    id: 'scene_1',
    orderNumber: 1,
    filename: 'media/images/01_test.jpg',
    cleanTitle: 'Örnek Sahne',
    startSec: 0,
    endSec: 6,
    durationSec: 6,
    renderDurationSec: 6,
    zoomDirection: 'yakinlas',
    startScale: 1.0,
    endScale: 1.06,
    matchedExcerpt: 'Örnek anlatım metni.',
    mediaType: 'ai_image',
    status: 'ready',
    ...overrides,
  };
}

async function main(): Promise<void> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci-v5217-'));
  let passed = 0;

  try {
    // =========================================================================
    // 1. All 6 Color Grading Themes Mapped to Sharp Zero-Blur Live CSS Filters
    // =========================================================================
    {
      const regularScene = makeMockScene({
        id: 'img_1',
        mediaType: 'ai_image',
        filename: 'media/images/01_temple.jpg',
      });
      const activeFilters = new Set<string>();

      for (const preset of VISUAL_MOOD_PRESET_IDS) {
        const spec = COLOR_GRADING_LIVE_FILTERS[preset];
        assert.ok(spec, `Missing COLOR_GRADING_LIVE_FILTERS entry for ${preset}`);
        assert.equal(
          /blur\s*\(/i.test(spec.mediaFilterCss),
          false,
          `Preset ${preset} must NEVER use blur()`
        );

        const graded = resolveLiveColorGradingCss(preset, regularScene, {
          includeSceneLightingMood: false,
        });
        assert.equal(graded.exempt, false);
        assert.equal(graded.visualMoodPreset, preset);
        assert.equal(
          /blur\s*\(/i.test(graded.mediaFilterCss),
          false,
          `Resolved filter for ${preset} must NEVER contain blur()`
        );
        assert.equal(
          /blur\s*\(/i.test(
            `${graded.tintOverlayCss || ''} ${graded.vignetteOverlayCss || ''} ${graded.glowOverlayCss || ''}`
          ),
          false,
          `Overlays for ${preset} must NEVER contain blur()`
        );

        if (preset === 'neutral') {
          assert.equal(graded.mediaFilterCss, 'none');
          assert.equal(graded.isActive, false);
        } else {
          assert.notEqual(graded.mediaFilterCss, 'none', `${preset} must produce a visible filter`);
          assert.equal(graded.isActive, true, `${preset} must mark isActive=true`);
          activeFilters.add(graded.mediaFilterCss);
        }
      }

      assert.equal(
        activeFilters.size,
        VISUAL_MOOD_PRESET_IDS.length - 1,
        'All 5 non-neutral Color Grading presets must have distinct CSS filter signatures'
      );

      // Exempt check: motion_graphic / custom_html / brand_intro / is_brand never receive Color Grading CSS
      const exemptCases: Array<[string, MoodSceneLike]> = [
        [
          'motion_graphic',
          makeMockScene({
            id: 'mg_1',
            mediaType: 'motion_graphic',
            motionSpec: { template: 'custom_html', data: {} },
          }),
        ],
        [
          'custom_html',
          makeMockScene({
            id: 'ch_1',
            mediaType: 'custom_html' as TimelineScene['mediaType'],
          }),
        ],
        [
          'brand_intro',
          {
            ...makeMockScene({
              id: 'bi_1',
              mediaType: 'stock_video',
            }),
            fit_strategy: 'brand_intro',
          },
        ],
        [
          'is_brand',
          {
            ...makeMockScene({
              id: 'ib_1',
              mediaType: 'ai_image',
            }),
            is_brand: true,
          },
        ],
      ];
      for (const [label, sc] of exemptCases) {
        const res = resolveLiveColorGradingCss('warm_amber', sc, {
          includeSceneLightingMood: true,
        });
        assert.equal(res.exempt, true, `${label} must be exempt from Color Grading`);
        assert.equal(res.mediaFilterCss, 'none', `${label} must have mediaFilterCss=none`);
        assert.equal(res.tintOverlayCss, null);
        assert.equal(res.vignetteOverlayCss, null);
        assert.equal(res.glowOverlayCss, null);
        assert.equal(res.isActive, false);
      }

      // Scene lighting mood still composes cleanly when includeSceneLightingMood is true
      const divineScene = makeMockScene({
        id: 'div_1',
        mediaType: 'ai_image',
        lightingMood: 'divine_glow',
      });
      const combined = resolveLiveColorGradingCss('cinema_teal_amber', divineScene, {
        includeSceneLightingMood: true,
      });
      assert.equal(combined.isActive, true);
      assert.equal(/blur\s*\(/i.test(combined.mediaFilterCss), false);
      assert.ok(combined.glowOverlayCss && combined.glowOverlayCss.includes('radial-gradient'));

      passed += 1;
      console.log(
        'PASS [1/6]: All 6 Color Grading CSS presets mapped with 0 blur(), distinct looks & WYSIWYG scene exemptions'
      );
    }

    // =========================================================================
    // 2. 0.1s Theme + Cultural Motif Live HTML Preview (5 Themes × 4 Motifs)
    // =========================================================================
    {
      for (const themeId of MOTION_THEME_IDS) {
        const pal = MOTION_THEMES[themeId];
        for (const motifId of CULTURAL_MOTIF_IDS) {
          const html = buildLiveThemeMotifPreviewHtml({
            themeId,
            motifId,
            sceneTitle: 'Kraliyet Yazıtları & Kronoloji <script>alert(1)</script>',
            sceneEra: 'M.Ö. 1200',
            sceneExcerpt: 'Tarihsel olayların görsel palet ve mimari çerçeve ile sunumu.',
            sceneTemplateLabel: 'Tarihsel Zaman Çizelgesi',
            sceneOrderNumber: 7,
          });

          // Zero external CDN / network URLs
          assert.equal(
            /https?:\/\//i.test(html),
            false,
            `Preview HTML (${themeId}/${motifId}) must contain zero external http(s) URLs`
          );
          // Flat 2D crisp rules: 0 blur(), 0 3D perspective/rotateX/rotateY
          assert.equal(
            /blur\s*\(/i.test(html),
            false,
            `Preview HTML (${themeId}/${motifId}) must contain zero blur()`
          );
          assert.equal(
            /perspective\s*\(|preserve-3d|rotate(?:X|Y)\s*\(/i.test(html),
            false,
            `Preview HTML (${themeId}/${motifId}) must remain strictly flat 2D (no perspective/rotateX/rotateY)`
          );

          // Exact theme palette hex colors present
          assert.ok(html.includes(pal.bg), `Missing bg hex for ${themeId}`);
          assert.ok(html.includes(pal.surface), `Missing surface hex for ${themeId}`);
          assert.ok(html.includes(pal.accent), `Missing accent hex for ${themeId}`);
          assert.ok(html.includes(pal.accent2), `Missing accent2 hex for ${themeId}`);
          assert.ok(html.includes(pal.ink), `Missing ink hex for ${themeId}`);

          // XSS escaping check
          assert.equal(html.includes('<script>alert(1)'), false, 'Title must be HTML-escaped');
          assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
          assert.ok(html.includes('SAHNE #7'));

          if (motifId === 'classic') {
            assert.ok(html.includes('classic-frame'));
            assert.equal(html.includes('id="cinema-cultural-motif"'), false);
          } else {
            assert.ok(
              html.includes(`data-cultural-motif="${motifId}"`),
              `Missing SVG cultural motif overlay for ${motifId}`
            );
            assert.ok(html.includes('<svg'), `Missing inline <svg> for ${motifId}`);
          }
        }
      }

      // Verify temp file round-trip strictly inside os.tmpdir()
      const samplePreviewPath = path.join(tempRoot, 'sample_theme_preview.html');
      const sampleHtml = buildLiveThemeMotifPreviewHtml({
        themeId: 'terracotta_sand',
        motifId: 'mesopotamian',
      });
      await fsp.writeFile(samplePreviewPath, sampleHtml, 'utf-8');
      const readBack = await fsp.readFile(samplePreviewPath, 'utf-8');
      assert.equal(readBack, sampleHtml);

      passed += 1;
      console.log(
        `PASS [2/6]: 0.1s Theme+Motif HTML generator verified across all ${
          MOTION_THEME_IDS.length * CULTURAL_MOTIF_IDS.length
        } combinations (flat 2D, 0 blur, 0 CDN, SVG motifs & XSS safety)`
      );
    }

    // =========================================================================
    // 3. Real Project Sample Scene Picker & Offline 16:9 SVG Grading Frame
    // =========================================================================
    {
      const sampleScenes: TimelineScene[] = [
        makeMockScene({
          id: 'mg_sample',
          orderNumber: 2,
          mediaType: 'motion_graphic',
          cleanTitle: 'Kronik Başlangıç',
          filename: 'media/motion/02_intro.mp4',
          era: 'Bronz Çağı',
          matchedExcerpt: 'Kuzey Levant kıyılarında taş tabletler keşfedildi.',
          motionSpec: { template: 'timeline_bar', data: {} },
        }),
        makeMockScene({
          id: 'vid_skip',
          orderNumber: 3,
          mediaType: 'stock_video',
          filename: 'media/stock/03_sea.mp4',
        }),
        makeMockScene({
          id: 'img_pick',
          orderNumber: 4,
          mediaType: 'ai_image',
          cleanTitle: 'Taş Tapınak Avlusu',
          filename: 'media/images/04_temple courtyard.jpg',
        }),
      ];

      const picked = pickThemeLookSampleScenes(sampleScenes, 'ornek_proje', 12345);
      assert.ok(picked.motionSample, 'Should pick real motion_graphic sample scene');
      assert.equal(picked.motionSample?.orderNumber, 2);
      assert.equal(picked.motionSample?.title, 'Kronik Başlangıç');
      assert.equal(picked.motionSample?.era, 'Bronz Çağı');

      assert.ok(picked.gradingSample, 'Should pick real non-exempt image scene for Color Grading');
      assert.equal(picked.gradingSample?.orderNumber, 4);
      assert.equal(
        picked.gradingSample?.imageUrl,
        '/api/projects/ornek_proje/media/images/04_temple%20courtyard.jpg?v=12345'
      );

      const fallbackUri = buildFallbackGradingSceneSvgDataUri();
      assert.ok(fallbackUri.startsWith('data:image/svg+xml;utf8,'));
      const decodedSvg = decodeURIComponent(fallbackUri.slice('data:image/svg+xml;utf8,'.length));
      assert.ok(decodedSvg.includes('<svg') && decodedSvg.includes('viewBox="0 0 1280 720"'));
      const svgWithoutXmlns = decodedSvg.replace(/xmlns=["']http:\/\/www\.w3\.org\/2000\/svg["']/gi, '');
      assert.equal(/https?:\/\//i.test(svgWithoutXmlns), false);

      passed += 1;
      console.log('PASS [3/6]: Sample scene picker & offline 16:9 SVG grading test frame verified');
    }

    // =========================================================================
    // 4. Synced Model Route Badge (`formatActiveLlmRouteBadge` & `formatActiveLlmLabel`)
    // =========================================================================
    {
      const cases: Array<{
        desc: string;
        settings: Partial<typeof DEFAULT_EDITOR_SETTINGS>;
        expected: string;
      }> = [
        {
          desc: 'Default (Helium + Hydrogen + Flash 3.8 + Colab qwen4:latest)',
          settings: {
            ...DEFAULT_EDITOR_SETTINGS,
            llmProvider: 'gemini_with_custom_fallback',
            customLlmModel: 'qwen4:latest',
            customLlmBaseUrl: 'http://127.0.0.1:11434',
            allowFlashFallback: true,
          },
          expected: 'gemini-4-helium → gemini-4-hydrogen → gemini-3.8-flash → Colab (qwen4:latest)',
        },
        {
          desc: 'Default allowFlashFallback undefined behaves as true',
          settings: {
            llmProvider: 'gemini_with_custom_fallback',
            alignmentModel: 'gemini-4-hydrogen',
            customLlmModel: 'qwen4:latest',
          },
          expected: 'gemini-4-hydrogen → gemini-4-helium → gemini-3.8-flash → Colab (qwen4:latest)',
        },
        {
          desc: 'Flash 3.8 disabled -> Helium -> Hydrogen -> Colab (0 Flash)',
          settings: {
            ...DEFAULT_EDITOR_SETTINGS,
            llmProvider: 'gemini_with_custom_fallback',
            customLlmModel: 'qwen4:latest',
            allowFlashFallback: false,
          },
          expected: 'gemini-4-helium → gemini-4-hydrogen → Colab (qwen4:latest)',
        },
        {
          desc: 'Helium primary with Flash enabled + Colab',
          settings: {
            llmProvider: 'gemini_with_custom_fallback',
            alignmentModel: 'gemini-4-helium',
            customLlmModel: 'qwen4:latest',
            allowFlashFallback: true,
          },
          expected: 'gemini-4-helium → gemini-4-hydrogen → gemini-3.8-flash → Colab (qwen4:latest)',
        },
        {
          desc: 'Helium primary with Flash disabled (gemini provider)',
          settings: {
            llmProvider: 'gemini',
            alignmentModel: 'gemini-4-helium',
            allowFlashFallback: false,
          },
          expected: 'gemini-4-helium → gemini-4-hydrogen',
        },
        {
          desc: 'Gemini-only with Flash enabled',
          settings: {
            llmProvider: 'gemini',
            alignmentModel: 'gemini-4-hydrogen',
            allowFlashFallback: true,
          },
          expected: 'gemini-4-hydrogen → gemini-4-helium → gemini-3.8-flash',
        },
        {
          desc: 'Stale flash-lite value is sanitized and NEVER shown',
          settings: {
            llmProvider: 'gemini_with_custom_fallback',
            alignmentModel: 'gemini-3.1-flash-lite',
            customLlmModel: 'qwen4:latest',
            allowFlashFallback: true,
          },
          expected: 'gemini-4-helium → gemini-4-hydrogen → gemini-3.8-flash → Colab (qwen4:latest)',
        },
      ];

      for (const c of cases) {
        const badge = formatActiveLlmRouteBadge(c.settings);
        const label = formatActiveLlmLabel(c.settings);
        assert.equal(badge, c.expected, `Route badge mismatch (${c.desc})`);
        assert.equal(label, c.expected, `formatActiveLlmLabel mismatch (${c.desc})`);
        assert.equal(/flash-lite/i.test(badge), false, `flash-lite must NEVER appear (${c.desc})`);
      }

      passed += 1;
      console.log('PASS [4/6]: Model route badge sync & zero flash-lite invariants verified');
    }

    // =========================================================================
    // 5. Component Wiring & Zero Hardcoded Channel Check
    // =========================================================================
    {
      const helperSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'utils', 'themeLivePreview.ts'),
        'utf-8'
      );
      const modalSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'ThemeAndLookPreviewModal.tsx'),
        'utf-8'
      );
      const timelineSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'Step2Timeline.tsx'),
        'utf-8'
      );
      const appSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'App.tsx'),
        'utf-8'
      );

      // Modal checks: sandboxed iframe srcDoc, Orijinal / Önizleme switch, strictly 3 footer buttons
      assert.ok(modalSrc.includes('sandbox=""'));
      assert.ok(modalSrc.includes('srcDoc={themeMotifSrcDoc}'));
      assert.ok(modalSrc.includes('Orijinal') && modalSrc.includes('Önizleme'));
      assert.ok(modalSrc.includes('Vazgeç'));
      assert.ok(modalSrc.includes('✓ Ayarları Uygula'));
      assert.ok(modalSrc.includes('🎨 Uygula ve Animasyonları Tazele'));

      // Step2Timeline checks: live grading, Önizle button next to selectors, ThemeAndLookPreviewModal, model badge
      assert.ok(timelineSrc.includes('resolveLiveColorGradingCss(effectiveVisualMoodPreset'));
      assert.ok(timelineSrc.includes('formatActiveLlmRouteBadge(editorSettings)'));
      assert.ok(timelineSrc.includes('setThemeLookPreviewOpen(true)'));
      assert.ok(timelineSrc.includes('<span>Önizle</span>'));
      assert.ok(timelineSrc.includes('<ThemeAndLookPreviewModal'));

      // App.tsx passes synced badge
      assert.ok(appSrc.includes('activeLlmLabel={formatActiveLlmRouteBadge(settings)}'));

      // No blur() inside modal or helper
      assert.equal(/blur\s*\(/i.test(modalSrc), false, 'Modal must not contain blur() filters');
      assert.equal(/backdrop-blur/i.test(modalSrc), false, 'Modal must keep flat 2D sharpness');
      // Guard against hardcoded channel names in our new modules
      assert.equal(
        /tarihin\s+izinde|kadim\s+hikayeler|belgesel\s+tv/i.test(`${helperSrc}\n${modalSrc}`),
        false,
        'No specific channel name may be hardcoded'
      );

      passed += 1;
      console.log(
        'PASS [5/6]: ThemeAndLookPreviewModal, Step2Timeline & App wiring verified (0 blur, 0 channel hardcode)'
      );
    }

    // =========================================================================
    // 6. Offline Usage Guide Invariants (`0 CDN`, `>= 9 <svg>`, `v4.8.2`, `(00:23)`, `v5.2.17`)
    // =========================================================================
    {
      const guidePath = path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
      assert.ok(fs.existsSync(guidePath), 'Offline usage guide HTML must exist');
      const html = await fsp.readFile(guidePath, 'utf-8');

      assert.equal(
        /(?:src|href)\s*=\s*["']https?:\/\//i.test(html),
        false,
        'Offline usage guide must have 0 external CDN/http(s) links'
      );
      const svgCount = (html.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Offline usage guide must keep >= 9 inline <svg>; found ${svgCount}`);
      assert.ok(html.includes('v4.8.2'), 'Offline usage guide must preserve v4.8.2');
      assert.ok(html.includes('(00:23)'), 'Offline usage guide must preserve (00:23)');
      assert.ok(html.includes('v5.2.17'), 'Offline usage guide must document v5.2.17');
      assert.ok(html.includes('ThemeAndLookPreviewModal'));
      assert.ok(html.includes('formatActiveLlmRouteBadge'));

      passed += 1;
      console.log(
        `PASS [6/6]: Offline usage guide invariants verified (0 CDN, ${svgCount} inline <svg>, v4.8.2, (00:23), v5.2.17)`
      );
    }

    console.log(`\nALL ${passed}/6 v5.2.17 CHECKS PASSED (0 live LLM calls, isolated in os.tmpdir())`);
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
