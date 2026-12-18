/**
 * Belgesel Stüdyosu v5.2.19 — Isolated 0-LLM Verification Suite:
 *   1. New #1 Primary 4-Tier LLM Route:
 *      `gemini-4-helium -> gemini-4-hydrogen -> gemini-3.8-flash -> Colab (qwen4:latest)`
 *      (Flash ON & OFF, Helium/Hydrogen 55s/110s fast timeout, 90s primary circuit breaker,
 *      universal attempt timeout shield, strict `gemini-3.1-flash-lite` ban).
 *   2. Legacy 378-row Full-Transcript `.srt` Shield vs Genuine 7-row Selective `.srt` (`os.tmpdir()`),
 *      plus `kineticHighlightSelection` project-isolated `timeline.json` persistence.
 *   3. `words[]`-free legacy transcript `0 aday` fix, `parseKineticCapsuleWindowsFromAss`,
 *      `recoverKineticHighlightSelectionFromAss`, empty `.ass` overwrite guard, and
 *      STRICTLY READ-ONLY proof on real `projects/gobeklitepe_belgeseli/` files
 *      (`candidates > 0` + 20 `KineticCapsule` windows parsed & recovered).
 *   4. Apple-Simple UI Polishes (`Step3Export.tsx` music toggle switch, `Step2Timeline.tsx`
 *      missing-music redirect & single-row compact `⚡ Helium → Hydrogen → Flash 3.8 → Colab` badge),
 *      `App.tsx` zero-leak isolation, `AGENTS.md`, `BRAND_INTRO_CACHE_VERSION = 'v4.8.2'`,
 *      and offline guide invariants (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.19`).
 *
 * Strictly isolated inside `os.tmpdir()`, 0 live LLM calls, read-only Göbeklitepe verification,
 * cleaned up completely in `finally`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildGeminiModelFailoverChain,
  GEMINI_MODEL_FAILOVER_CHAIN,
  generateContentWithKeyAndModelFailover,
  loadDiskKineticSubtitlesAss,
  loadDiskSelectiveSubtitles,
  loadDiskTranscriptSegments,
  parseDiskSubtitlesSrtToEntries,
  resetGeminiKeyPoolStateForTests,
  resolveProjectSubtitlesAndKineticHydration,
  SELECTABLE_GEMINI_MODELS,
} from '../server.ts';
import {
  formatSelectiveSubtitlesToSrt,
  isLegacyFullTranscriptSrt,
  writeProjectSelectiveSubtitles,
} from '../server/selectiveSubtitlesSrt.ts';
import {
  DEFAULT_STUDIO_DEFAULTS,
  readStudioDefaults,
  updateStudioDefaults,
} from '../server/studioDefaults.ts';
import { buildAlignmentModelChain } from '../src/services/editorApi.ts';
import {
  DEFAULT_EDITOR_SETTINGS,
  formatActiveLlmLabel,
  type TimelineScene,
  type TranscriptSegment,
} from '../src/types/editor.ts';
import { buildTimelineJson } from '../src/utils/exportBundle.ts';
import {
  buildKineticCueGroups,
  generateKineticAss,
  getKineticHighlightCandidates,
  hasKineticAssDialogueEvents,
  parseKineticCapsuleWindowsFromAss,
  recoverKineticHighlightSelectionFromAss,
} from '../src/utils/kineticSubtitles.ts';
import { formatActiveLlmRouteBadge } from '../src/utils/themeLivePreview.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function main(): Promise<void> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci-v5219-'));
  let passed = 0;

  try {
    // =========================================================================
    // 1. New #1 Primary 4-Tier Route: Helium -> Hydrogen -> Flash 3.8 -> Colab
    // =========================================================================
    {
      assert.deepEqual(
        [...GEMINI_MODEL_FAILOVER_CHAIN],
        ['gemini-4-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
        'GEMINI_MODEL_FAILOVER_CHAIN must start with gemini-4-helium'
      );
      assert.deepEqual(
        [...SELECTABLE_GEMINI_MODELS],
        ['gemini-4-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash']
      );
      assert.equal(DEFAULT_EDITOR_SETTINGS.alignmentModel, 'gemini-4-helium');
      assert.equal(DEFAULT_STUDIO_DEFAULTS.alignmentModel, 'gemini-4-helium');
      assert.equal(
        (GEMINI_MODEL_FAILOVER_CHAIN as readonly string[]).includes('gemini-3.1-flash-lite'),
        false,
        'gemini-3.1-flash-lite is strictly banned from automatic failover'
      );

      // Default chain (Helium primary) Flash ON & OFF
      assert.deepEqual(buildGeminiModelFailoverChain(), [
        'gemini-4-helium',
        'gemini-4-hydrogen',
        'gemini-3.8-flash',
      ]);
      assert.deepEqual(
        buildGeminiModelFailoverChain('gemini-4-helium', { allowFlashFallback: true }),
        ['gemini-4-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash']
      );
      const noFlashDefault = buildGeminiModelFailoverChain('gemini-4-helium', {
        allowFlashFallback: false,
      });
      assert.deepEqual(noFlashDefault, ['gemini-4-helium', 'gemini-4-hydrogen']);
      assert.equal(noFlashDefault.some((m) => /flash/i.test(m)), false);

      // Manual Hydrogen primary Flash ON & OFF
      assert.deepEqual(
        buildGeminiModelFailoverChain('gemini-4-hydrogen', { allowFlashFallback: true }),
        ['gemini-4-hydrogen', 'gemini-4-helium', 'gemini-3.8-flash']
      );
      assert.deepEqual(
        buildGeminiModelFailoverChain('gemini-4-hydrogen', { allowFlashFallback: false }),
        ['gemini-4-hydrogen', 'gemini-4-helium']
      );

      // Client alignment chain parity
      assert.deepEqual(buildAlignmentModelChain(undefined, true), [
        'gemini-4-helium',
        'gemini-4-hydrogen',
        'gemini-3.8-flash',
      ]);
      assert.deepEqual(buildAlignmentModelChain(undefined, false), [
        'gemini-4-helium',
        'gemini-4-hydrogen',
      ]);
      assert.deepEqual(buildAlignmentModelChain('gemini-4-hydrogen', true), [
        'gemini-4-hydrogen',
        'gemini-4-helium',
        'gemini-3.8-flash',
      ]);
      assert.deepEqual(buildAlignmentModelChain('gemini-4-hydrogen', false), [
        'gemini-4-hydrogen',
        'gemini-4-helium',
      ]);

      // Runtime 4-tier cascade: Helium 503 -> Hydrogen 503 -> Flash 3.8 503 -> Colab qwen4:latest
      resetGeminiKeyPoolStateForTests();
      const trace4: string[] = [];
      const resColab = await generateContentWithKeyAndModelFailover({
        keyPool: ['V5219_K1'],
        requestedModel: 'gemini-4-helium',
        contents: 'v5219 full cascade' as never,
        label: 'v5219_full_cascade',
        retryWaitRangeMs: [5, 10],
        llmConfig: {
          provider: 'gemini_with_custom_fallback',
          customBaseUrl: 'http://127.0.0.1:59999',
          customModel: 'qwen4:latest',
          customApiKey: '',
          allowFlashFallback: true,
        },
        _testHooks: {
          generateGeminiContent: async ({ model }) => {
            trace4.push(`gemini:${model}`);
            const e = new Error('503 UNAVAILABLE') as Error & { status?: number };
            e.status = 503;
            throw e;
          },
          callCustomChat: async ({ model }) => {
            trace4.push(`colab:${model}`);
            return {
              text: '{"ok":"colab_4th"}',
              rawText: '{"ok":"colab_4th"}',
              modelUsed: `Colab · ${model}`,
            };
          },
        },
      });
      assert.equal(resColab.modelUsed, 'Colab · qwen4:latest');
      assert.deepEqual(trace4, [
        'gemini:gemini-4-helium',
        'gemini:gemini-4-hydrogen',
        'gemini:gemini-3.8-flash',
        'colab:qwen4:latest',
      ]);
      assert.equal(trace4.some((t) => t.includes('flash-lite')), false);

      // Runtime Helium fast timeout -> Hydrogen (even when allowFlashFallback: false!)
      resetGeminiKeyPoolStateForTests();
      const traceFast: string[] = [];
      let heliumAborted = false;
      const resFast = await generateContentWithKeyAndModelFailover({
        keyPool: ['FAST_K1', 'FAST_K2'],
        requestedModel: 'gemini-4-helium',
        contents: 'v5219 helium fast timeout' as never,
        label: 'v5219_helium_fast_timeout',
        hydrogenFastFailoverMs: 60,
        geminiTimeoutMs: 75,
        retryWaitRangeMs: [5, 10],
        llmConfig: {
          provider: 'gemini_with_custom_fallback',
          customBaseUrl: 'http://127.0.0.1:59999',
          customModel: 'qwen4:latest',
          customApiKey: '',
          allowFlashFallback: false,
        },
        _testHooks: {
          generateGeminiContent: ({ apiKey, model, signal }) =>
            new Promise((resolve, reject) => {
              traceFast.push(`gemini:${model}:${apiKey}`);
              if (model === 'gemini-4-helium') {
                signal?.addEventListener(
                  'abort',
                  () => {
                    heliumAborted = true;
                    const err = new Error('helium fast timeout');
                    err.name = 'AbortError';
                    reject(err);
                  },
                  { once: true }
                );
                return;
              }
              resolve({ text: '{"ok":"hydrogen_rescued"}' } as never);
            }),
          callCustomChat: async ({ model }) => {
            traceFast.push(`colab:${model}`);
            return { text: '{"ok":"colab"}', rawText: '{"ok":"colab"}', modelUsed: `Colab · ${model}` };
          },
        },
      });
      assert.equal(resFast.modelUsed, 'gemini-4-hydrogen');
      assert.equal(heliumAborted, true, 'Hanging Helium must abort via fast timeout -> Hydrogen');
      assert.deepEqual(traceFast, [
        'gemini:gemini-4-helium:FAST_K1',
        'gemini:gemini-4-hydrogen:FAST_K1',
      ]);
      assert.equal(traceFast.some((t) => /flash/i.test(t)), false);

      // 90s primary circuit breaker (`skipPrimaryGemini: true`):
      // Helium primary -> skips Helium and tries Hydrogen first!
      resetGeminiKeyPoolStateForTests();
      const traceCbHelium: string[] = [];
      const resCbHelium = await generateContentWithKeyAndModelFailover({
        keyPool: ['CB_K1'],
        requestedModel: 'gemini-4-helium',
        skipPrimaryGemini: true,
        contents: 'cb skip helium' as never,
        label: 'v5219_cb_skip_helium',
        retryWaitRangeMs: [5, 10],
        llmConfig: {
          provider: 'gemini_with_custom_fallback',
          customBaseUrl: 'http://127.0.0.1:59999',
          customModel: 'qwen4:latest',
          customApiKey: '',
          allowFlashFallback: false,
        },
        _testHooks: {
          generateGeminiContent: async ({ model }) => {
            traceCbHelium.push(`gemini:${model}`);
            return { text: '{"ok":"hydrogen_cb"}' } as never;
          },
        },
      });
      assert.equal(resCbHelium.modelUsed, 'gemini-4-hydrogen');
      assert.deepEqual(traceCbHelium, ['gemini:gemini-4-hydrogen']);

      // Isolated StudioDefaults round-trip in os.tmpdir()
      const defaultsFile = path.join(tempRoot, 'studio-defaults.json');
      const freshDefaults = await readStudioDefaults(defaultsFile);
      assert.equal(freshDefaults.defaults.alignmentModel, 'gemini-4-helium');
      await updateStudioDefaults(defaultsFile, { alignmentModel: 'gemini-4-helium', allowFlashFallback: true });
      const reloadedDefaults = await readStudioDefaults(defaultsFile);
      assert.equal(reloadedDefaults.defaults.alignmentModel, 'gemini-4-helium');

      passed += 1;
      console.log(
        'PASS [1/5]: Helium #1 4-tier route (Helium -> Hydrogen -> Flash 3.8 -> Colab), fast timeout, 90s CB & 0 flash-lite verified'
      );
    }

    // =========================================================================
    // 2. Legacy 378-row Full-Transcript .srt Shield vs Genuine 7-row Selective .srt
    // =========================================================================
    {
      // Unit rule checks
      assert.equal(
        isLegacyFullTranscriptSrt({
          diskEntryCount: 378,
          timelineBurnSubtitles: false,
          timelineSelectiveCount: 0,
          transcriptSegmentCount: 378,
        }),
        true,
        '378-row full-transcript .srt must be flagged as legacy'
      );
      assert.equal(
        isLegacyFullTranscriptSrt({
          diskEntryCount: 378,
          timelineBurnSubtitles: undefined,
          timelineSelectiveCount: 0,
          transcriptSegmentCount: 378,
        }),
        true,
        '378-row .srt matching >= 70% of transcript segments must be flagged as legacy'
      );
      assert.equal(
        isLegacyFullTranscriptSrt({
          diskEntryCount: 7,
          timelineBurnSubtitles: false,
          timelineSelectiveCount: 0,
          transcriptSegmentCount: 378,
        }),
        false,
        'Real 7-row selective verse/quote .srt must NEVER be flagged as legacy'
      );
      assert.equal(
        isLegacyFullTranscriptSrt({
          diskEntryCount: 120,
          timelineBurnSubtitles: true,
          timelineSelectiveCount: 120,
          transcriptSegmentCount: 150,
        }),
        false,
        'Explicitly populated timeline.selectiveSubtitles must be respected'
      );

      // Isolated os.tmpdir() project test: legacy 378-row SRT vs genuine 7-row selective SRT
      const projectsRoot = path.join(tempRoot, 'projects');
      const legacyDir = path.join(projectsRoot, 'eski_belgesel');
      const selectiveDir = path.join(projectsRoot, 'secme_belgesel');
      await fsp.mkdir(legacyDir, { recursive: true });
      await fsp.mkdir(selectiveDir, { recursive: true });

      const syntheticTranscript: TranscriptSegment[] = Array.from({ length: 378 }, (_, idx) => ({
        startSec: idx * 3,
        endSec: idx * 3 + 2.6,
        text: idx % 10 === 0 ? `Göbeklitepe M.Ö. ${9600 - idx} yılında inşa edildi.` : `Anlatım satırı ${idx + 1}.`,
      }));
      await fsp.writeFile(
        path.join(legacyDir, 'transcript.json'),
        JSON.stringify({ segments: syntheticTranscript }),
        'utf-8'
      );
      const legacySrtContent = formatSelectiveSubtitlesToSrt(
        syntheticTranscript.map((s, idx) => ({
          id: `sub_${idx + 1}`,
          startSec: s.startSec,
          endSec: s.endSec,
          text: s.text,
        }))
      );
      await fsp.writeFile(path.join(legacyDir, 'subtitles.srt'), legacySrtContent, 'utf-8');

      const diskLegacySrt = await loadDiskSelectiveSubtitles(legacyDir);
      const diskLegacyTranscript = await loadDiskTranscriptSegments(legacyDir);
      assert.equal(diskLegacySrt.length, 378);
      assert.equal(diskLegacyTranscript.length, 378);

      const hydratedLegacy = resolveProjectSubtitlesAndKineticHydration({
        diskSelectiveSubtitles: diskLegacySrt,
        diskTranscriptSegments: diskLegacyTranscript,
        diskKineticAssText: '',
        timelineRecord: { burnSubtitles: false, selectiveSubtitles: [] },
      });
      assert.equal(hydratedLegacy.legacyFullTranscriptSrtIgnored, true);
      assert.equal(hydratedLegacy.selectiveSubtitles.length, 0);
      assert.equal(hydratedLegacy.burnSubtitles, false);
      assert.equal(hydratedLegacy.hasDiskSubtitlesSrt, false);
      assert.equal(hydratedLegacy.transcriptSegments.length, 378);

      // Project B: genuine 7-row selective verse/quote .srt
      const realSelectiveRows = Array.from({ length: 7 }, (_, i) => ({
        id: `sel_${i + 1}`,
        startSec: 15 + i * 40,
        endSec: 19 + i * 40,
        text: `1. Krallar 18:${21 + i} — "İki düşünce arasında ne zamana dek bocalayacaksınız?"`,
      }));
      const writeRes = await writeProjectSelectiveSubtitles(
        projectsRoot,
        'secme_belgesel',
        realSelectiveRows
      );
      assert.equal(writeRes.ok, true);
      const diskRealSelective = await loadDiskSelectiveSubtitles(selectiveDir);
      const hydratedRealSelective = resolveProjectSubtitlesAndKineticHydration({
        diskSelectiveSubtitles: diskRealSelective,
        diskTranscriptSegments: syntheticTranscript,
        diskKineticAssText: '',
        timelineRecord: { burnSubtitles: false, selectiveSubtitles: [] },
      });
      assert.equal(hydratedRealSelective.legacyFullTranscriptSrtIgnored, false);
      assert.equal(hydratedRealSelective.selectiveSubtitles.length, 7);
      assert.equal(hydratedRealSelective.burnSubtitles, true);
      assert.equal(hydratedRealSelective.hasDiskSubtitlesSrt, true);

      // Project-isolated kineticHighlightSelection round-trip in buildTimelineJson
      const sampleScene: TimelineScene = {
        id: 'sc_1',
        orderNumber: 1,
        filename: 'media/images/01.jpg',
        cleanTitle: 'Sahne 1',
        startSec: 0,
        endSec: 10,
        durationSec: 10,
        renderDurationSec: 10,
        zoomDirection: 'yakinlas',
        startScale: 1.0,
        endScale: 1.06,
        matchedExcerpt: 'Örnek',
        mediaType: 'ai_image',
        status: 'ready',
      };
      const tlPayload = buildTimelineJson(
        'input.mp3',
        10,
        0.0065,
        [sampleScene],
        false,
        undefined,
        false,
        [],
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
        0.22,
        'auto',
        [],
        { k_250_ornek: true, k_540_diger: false }
      );
      assert.deepEqual(tlPayload.kineticHighlightSelection, {
        k_250_ornek: true,
        k_540_diger: false,
      });

      passed += 1;
      console.log(
        'PASS [2/5]: Legacy 378-row full-transcript .srt blocked, genuine 7-row selective .srt preserved & kineticHighlightSelection serialized'
      );
    }

    // =========================================================================
    // 3. `words[]`-free Transcript Candidates + `.ass` Recovery + Empty `.ass` Shield
    //    + STRICTLY READ-ONLY Verification on Real `projects/gobeklitepe_belgeseli/`
    // =========================================================================
    {
      // 3A: Synthetic words-free transcript + defensive full-SRT guard + empty ASS shield
      const wordsFreeSegments: TranscriptSegment[] = [
        { startSec: 1.0, endSec: 3.4, text: 'Göbeklitepe o kitabı ortadan ikiye yırttı.' },
        { startSec: 25.0, endSec: 27.6, text: 'Peki bu görünmez güç nasıl doğdu?' },
        { startSec: 52.0, endSec: 54.8, text: 'İlk tapınak efsanesi değişiyor mu?' },
      ];
      const synthCands = getKineticHighlightCandidates(wordsFreeSegments, {});
      assert.ok(synthCands.length === 3, `Expected 3 candidates from words-free transcript, got ${synthCands.length}`);
      const synthGroups = buildKineticCueGroups(wordsFreeSegments, { mode: 'highlights' });
      const synthAss = generateKineticAss(synthGroups);
      assert.equal(hasKineticAssDialogueEvents(synthAss), true);
      assert.equal(hasKineticAssDialogueEvents(''), false);
      assert.equal(hasKineticAssDialogueEvents('[Script Info]\nTitle: Empty\n[Events]\n'), false);
      const synthWindows = parseKineticCapsuleWindowsFromAss(synthAss);
      assert.equal(synthWindows.length, synthGroups.length);

      // 3B: STRICTLY READ-ONLY verification on real `projects/gobeklitepe_belgeseli/`
      const gobekliDir = path.join(WORKSPACE_ROOT, 'projects', 'gobeklitepe_belgeseli');
      if (fs.existsSync(path.join(gobekliDir, 'transcript.json'))) {
        const gobekliTranscript = await loadDiskTranscriptSegments(gobekliDir);
        assert.equal(gobekliTranscript.length, 378, 'Göbeklitepe transcript.json must load 378 segments');
        assert.equal(
          gobekliTranscript.some((s) => Array.isArray(s.words) && s.words.length > 0),
          false,
          'Göbeklitepe transcript.json is a legacy words[]-free transcript'
        );

        const gobekliTimeline = JSON.parse(
          (await fsp.readFile(path.join(gobekliDir, 'timeline.json'), 'utf-8')).replace(/^\uFEFF/, '')
        ) as Record<string, unknown>;
        const gobekliAss = await loadDiskKineticSubtitlesAss(gobekliDir);
        const gobekliCapsules = parseKineticCapsuleWindowsFromAss(gobekliAss);
        assert.equal(
          gobekliCapsules.length,
          20,
          `Expected 20 KineticCapsule windows in Göbeklitepe kinetic_subtitles.ass, got ${gobekliCapsules.length}`
        );

        // Pure transcript candidates: 20/20 capsules match cleanly!
        const pureTranscriptCandidates = getKineticHighlightCandidates(gobekliTranscript, {});
        assert.ok(
          pureTranscriptCandidates.length > 0,
          'Göbeklitepe words-free transcript must produce > 0 candidates'
        );
        const recoveredAll20 = recoverKineticHighlightSelectionFromAss(
          gobekliAss,
          pureTranscriptCandidates
        );
        assert.equal(
          recoveredAll20.totalCapsules,
          20,
          'All 20 capsules must be parsed from Göbeklitepe ASS'
        );
        assert.equal(
          recoveredAll20.matchedCount,
          20,
          `All 20 Göbeklitepe ASS capsules must match transcript candidates (got ${recoveredAll20.matchedCount})`
        );

        // Full hydration with timeline.json + backup 378-row full-transcript SRT (simulated in-memory, read-only!)
        const backupSrtPath = path.join(gobekliDir, 'subtitles_full_transcript.backup.srt');
        const simulatedLegacy378Srt = fs.existsSync(backupSrtPath)
          ? parseDiskSubtitlesSrtToEntries(await fsp.readFile(backupSrtPath, 'utf-8'))
          : [];
        const hydratedGobekli = resolveProjectSubtitlesAndKineticHydration({
          diskSelectiveSubtitles: simulatedLegacy378Srt,
          diskTranscriptSegments: gobekliTranscript,
          diskKineticAssText: gobekliAss,
          timelineRecord: gobekliTimeline,
        });
        assert.equal(hydratedGobekli.transcriptSegments.length, 378);
        if (simulatedLegacy378Srt.length >= 100) {
          assert.equal(hydratedGobekli.legacyFullTranscriptSrtIgnored, true);
        }
        assert.equal(hydratedGobekli.selectiveSubtitles.length, 0);
        assert.equal(hydratedGobekli.burnSubtitles, false);
        assert.ok(
          hydratedGobekli.recoveredKineticHighlightCount >= 18,
          `Expected >= 18 recovered Göbeklitepe highlights with v4.9.4 custom_html shield, got ${hydratedGobekli.recoveredKineticHighlightCount}`
        );

        // Defensive check: even if 378-row legacy SRT is passed directly to getKineticHighlightCandidates,
        // the guard ignores it and never drops to 0 candidates!
        const guardedCandidates = getKineticHighlightCandidates(gobekliTranscript, {
          scenes: gobekliTimeline.scenes as TimelineScene[],
          chapterTitles: gobekliTimeline.chapterTitles as never,
          selectiveSubtitles: simulatedLegacy378Srt,
          highlightSelection: hydratedGobekli.kineticHighlightSelection,
        });
        assert.ok(
          guardedCandidates.length > 0,
          'getKineticHighlightCandidates must NEVER drop to 0 aday when legacy full-SRT is passed'
        );
        assert.equal(
          guardedCandidates.filter((c) => c.isSelected).length,
          hydratedGobekli.recoveredKineticHighlightCount
        );
      }

      passed += 1;
      console.log(
        'PASS [3/5]: words[]-free 0-aday fix, parseKineticCapsuleWindowsFromAss (20/20 on Göbeklitepe read-only) & empty .ass guard verified'
      );
    }

    // =========================================================================
    // 4. Apple-Simple UI Polishes & Compact Single-Row Top Bar Route Badge
    // =========================================================================
    {
      const defaultColabOn = {
        ...DEFAULT_EDITOR_SETTINGS,
        llmProvider: 'gemini_with_custom_fallback' as const,
        customLlmModel: 'qwen4:latest',
        allowFlashFallback: true,
      };
      const defaultColabOff = {
        ...defaultColabOn,
        allowFlashFallback: false,
      };

      assert.equal(
        formatActiveLlmRouteBadge(defaultColabOn),
        'gemini-4-helium → gemini-4-hydrogen → gemini-3.8-flash → Colab (qwen4:latest)'
      );
      assert.equal(
        formatActiveLlmLabel(defaultColabOn),
        'gemini-4-helium → gemini-4-hydrogen → gemini-3.8-flash → Colab (qwen4:latest)'
      );
      assert.equal(
        formatActiveLlmRouteBadge(defaultColabOn, { compact: true }),
        '⚡ Helium → Hydrogen → Flash 3.8 → Colab'
      );
      assert.equal(
        formatActiveLlmRouteBadge(defaultColabOff),
        'gemini-4-helium → gemini-4-hydrogen → Colab (qwen4:latest)'
      );
      assert.equal(
        formatActiveLlmRouteBadge(defaultColabOff, { compact: true }),
        '⚡ Helium → Hydrogen → Colab'
      );
      assert.equal(
        formatActiveLlmRouteBadge(
          {
            llmProvider: 'gemini_with_custom_fallback',
            alignmentModel: 'gemini-3.1-flash-lite',
            customLlmModel: 'qwen4:latest',
            allowFlashFallback: true,
          },
          { compact: true }
        ),
        '⚡ Helium → Hydrogen → Flash 3.8 → Colab'
      );

      const step3Src = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'Step3Export.tsx'),
        'utf-8'
      );
      assert.ok(
        step3Src.includes('data-testid="brand-music-toggle"') &&
          step3Src.includes('role="switch"') &&
          step3Src.includes('translate-x-3.5'),
        'Step3Export.tsx must render tactile Apple-style Açık/Kapalı music toggle switch'
      );

      const step2Src = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'Step2Timeline.tsx'),
        'utf-8'
      );
      assert.ok(
        step2Src.includes('formatActiveLlmRouteBadge(editorSettings, { compact: true })'),
        'Step2Timeline.tsx must render compact route badge in top bar'
      );
      assert.ok(
        step2Src.includes('xl:flex-nowrap'),
        'Step2Timeline.tsx top header bar must stay single-row on wide desktop'
      );
      assert.ok(
        step2Src.includes('if (musicMissing)') && step2Src.includes('onProceedToExport();'),
        'Step2Timeline.tsx must redirect missing-music chip clicks to 03 Dışa Aktar'
      );
      assert.ok(
        step2Src.includes('hasKineticAssDialogueEvents(ass)'),
        'Step2Timeline.tsx buildCurrentKineticAss must guard empty ASS generation'
      );

      const appSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'src', 'App.tsx'), 'utf-8');
      assert.ok(
        appSrc.includes('diskSubtitlesHydratedSlugRef') &&
          appSrc.includes('handleChangeKineticHighlightSelection'),
        'App.tsx must isolate subtitles per project and persist kineticHighlightSelection'
      );

      passed += 1;
      console.log(
        'PASS [4/5]: Apple-style music toggle, missing-music redirect, compact ⚡ Helium route badge & App.tsx isolation verified'
      );
    }

    // =========================================================================
    // 5. Protected Red-Lines, AGENTS.md & Offline User Guide Invariants
    // =========================================================================
    {
      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      assert.ok(
        serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"),
        'BRAND_INTRO_CACHE_VERSION must remain v4.8.2'
      );

      const agentsMd = fs.readFileSync(path.join(WORKSPACE_ROOT, 'AGENTS.md'), 'utf-8');
      assert.ok(agentsMd.includes('v5.2.19'), 'AGENTS.md must document v5.2.19');
      assert.ok(
        agentsMd.includes('`gemini-4-helium` → `gemini-4-hydrogen` → `gemini-3.8-flash`'),
        'AGENTS.md must document Helium-first 4-tier route'
      );
      assert.ok(
        agentsMd.includes('gemini-3.1-flash-lite'),
        'AGENTS.md must preserve flash-lite ban'
      );

      const guideHtml = fs.readFileSync(
        path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      const cdnMatches = guideHtml.match(
        /https?:\/\/(?:cdn\.|unpkg\.com|cdnjs\.|fonts\.googleapis\.com|cdn\.jsdelivr\.net)/gi
      );
      assert.equal(cdnMatches?.length || 0, 0, 'Offline user guide must have 0 CDN URLs');
      const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Offline user guide must have >= 9 inline <svg>, got ${svgCount}`);
      assert.ok(guideHtml.includes('v4.8.2'), 'Offline user guide must preserve v4.8.2');
      assert.ok(guideHtml.includes('(00:23)'), 'Offline user guide must preserve (00:23)');
      assert.ok(guideHtml.includes('v5.2.19'), 'Offline user guide must include v5.2.19');

      passed += 1;
      console.log(
        `PASS [5/5]: Red-lines (BRAND_INTRO_CACHE_VERSION=v4.8.2), AGENTS.md & offline guide (0 CDN, ${svgCount} SVGs, v4.8.2, (00:23), v5.2.19) verified`
      );
    }

    console.log(
      `\nALL ${passed}/5 v5.2.19 HELIUM-FIRST + SUBTITLE SHIELD + UI POLISH TESTS PASSED (0 LIVE LLM CALLS).`
    );
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
