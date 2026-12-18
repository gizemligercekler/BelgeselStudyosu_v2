/**
 * Isolated 0-API regression test for Belgesel Stüdyosu v5.2.18:
 *   1. Official 4-tier smart LLM failover chain:
 *      `gemini-4-hydrogen` -> `gemini-4-helium` -> `gemini-3.8-flash` -> `Colab (qwen4:latest)`
 *      across server (`buildGeminiModelFailoverChain`) and client (`buildAlignmentModelChain`),
 *      with `allowFlashFallback: false` strictly yielding `['gemini-4-hydrogen', 'gemini-4-helium']`,
 *      primary `gemini-4-helium` yielding deduplicated `['gemini-4-helium', 'gemini-4-hydrogen', ...]`,
 *      and `gemini-3.1-flash-lite` strictly banned from automatic failover.
 *   2. Real 4-tier runtime failover cascade (Hydrogen -> Helium -> Flash 3.8 -> Colab qwen4:latest).
 *   3. `allowFlashFallback: false` runtime test:
 *      - Hydrogen fast timeout (55s/110s -> 60ms in test) jumps directly to `gemini-4-helium`!
 *      - Hydrogen fast timeout + all Helium keys timeout (65s/150s -> 70ms in test) -> Colab (qwen4:latest), 0 Flash!
 *   4. 90s Hydrogen Circuit Breaker (`skipPrimaryGemini: true`):
 *      - Tries `gemini-4-helium` FIRST (both when `allowFlashFallback: true` and `false`),
 *        then `gemini-3.8-flash` (only if `allowFlashFallback !== false`), then `Colab (qwen4:latest)`.
 *   5. UI route badges (`formatActiveLlmRouteBadge` & `formatActiveLlmLabel`), `SettingsModal.tsx`,
 *      and `os.tmpdir()` `StudioDefaults` persistence.
 *   6. Protected red-lines (`BRAND_INTRO_CACHE_VERSION = 'v4.8.2'`), `AGENTS.md`, and offline guide
 *      (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.18`).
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
  resetGeminiKeyPoolStateForTests,
  SELECTABLE_GEMINI_MODELS,
} from '../server.ts';
import { readStudioDefaults, updateStudioDefaults } from '../server/studioDefaults.ts';
import { buildAlignmentModelChain } from '../src/services/editorApi.ts';
import { DEFAULT_EDITOR_SETTINGS, formatActiveLlmLabel } from '../src/types/editor.ts';
import { formatActiveLlmRouteBadge } from '../src/utils/themeLivePreview.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function main(): Promise<void> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci-v5218-helium-second-'));
  let passed = 0;

  try {
    // =========================================================================
    // 1. 4-Tier Failover Chain & Zero `flash-lite` Invariants
    // =========================================================================
    {
      assert.deepEqual(
        [...GEMINI_MODEL_FAILOVER_CHAIN],
        ['gemini-4-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
        'GEMINI_MODEL_FAILOVER_CHAIN must be [gemini-4-helium, gemini-4-hydrogen, gemini-3.8-flash]'
      );
      assert.deepEqual(
        [...SELECTABLE_GEMINI_MODELS],
        ['gemini-4-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash']
      );
      assert.equal(
        (GEMINI_MODEL_FAILOVER_CHAIN as readonly string[]).includes('gemini-3.1-flash-lite'),
        false,
        'gemini-3.1-flash-lite is strictly forbidden from automatic failover'
      );

      // Hydrogen primary + allowFlashFallback default/true
      assert.deepEqual(buildGeminiModelFailoverChain('gemini-4-hydrogen'), [
        'gemini-4-hydrogen',
        'gemini-4-helium',
        'gemini-3.8-flash',
      ]);
      assert.deepEqual(
        buildGeminiModelFailoverChain('gemini-4-hydrogen', { allowFlashFallback: true }),
        ['gemini-4-hydrogen', 'gemini-4-helium', 'gemini-3.8-flash']
      );

      // Hydrogen primary + allowFlashFallback: false -> Helium stays 2nd, 0 Flash!
      const noFlashChain = buildGeminiModelFailoverChain('gemini-4-hydrogen', {
        allowFlashFallback: false,
      });
      assert.deepEqual(noFlashChain, ['gemini-4-hydrogen', 'gemini-4-helium']);
      assert.equal(
        noFlashChain.some((m) => /flash/i.test(m)),
        false,
        'allowFlashFallback: false must contain ZERO Flash models'
      );

      // Helium primary + allowFlashFallback: true & false -> no duplicates
      assert.deepEqual(
        buildGeminiModelFailoverChain('gemini-4-helium', { allowFlashFallback: true }),
        ['gemini-4-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash']
      );
      assert.deepEqual(
        buildGeminiModelFailoverChain('gemini-4-helium', { allowFlashFallback: false }),
        ['gemini-4-helium', 'gemini-4-hydrogen']
      );

      // Client alignment chain parity
      assert.deepEqual(buildAlignmentModelChain('gemini-4-hydrogen', true), [
        'gemini-4-hydrogen',
        'gemini-4-helium',
        'gemini-3.8-flash',
      ]);
      assert.deepEqual(buildAlignmentModelChain('gemini-4-hydrogen', false), [
        'gemini-4-hydrogen',
        'gemini-4-helium',
      ]);
      assert.deepEqual(buildAlignmentModelChain('gemini-4-helium', true), [
        'gemini-4-helium',
        'gemini-4-hydrogen',
        'gemini-3.8-flash',
      ]);
      assert.deepEqual(buildAlignmentModelChain('gemini-4-helium', false), [
        'gemini-4-helium',
        'gemini-4-hydrogen',
      ]);

      passed += 1;
      console.log(
        'PASS [1/6]: Server & client 4-tier failover chain (Hydrogen -> Helium -> Flash 3.8, Helium primary, 0 flash-lite) verified'
      );
    }

    // =========================================================================
    // 2. Runtime 4-Tier Cascade: Hydrogen -> Helium -> Flash 3.8 -> Colab qwen4
    // =========================================================================
    {
      // 2A: Hydrogen 503 -> Helium rescues immediately (Flash & Colab untouched)
      resetGeminiKeyPoolStateForTests();
      const traceHeliumRescue: string[] = [];
      const resHelium = await generateContentWithKeyAndModelFailover({
        keyPool: ['V5218_K1'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Test Hydrogen -> Helium' as never,
        label: 'v5218_hydrogen_to_helium',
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
            traceHeliumRescue.push(`gemini:${model}`);
            if (model === 'gemini-4-hydrogen') {
              const e = new Error('503 UNAVAILABLE') as Error & { status?: number };
              e.status = 503;
              throw e;
            }
            return { text: '{"ok":"helium_2nd_tier"}' } as never;
          },
          callCustomChat: async ({ model }) => {
            traceHeliumRescue.push(`colab:${model}`);
            return { text: '{"ok":"colab"}', rawText: '{"ok":"colab"}', modelUsed: `custom/${model}` };
          },
        },
      });
      assert.equal(resHelium.modelUsed, 'gemini-4-helium');
      assert.deepEqual(traceHeliumRescue, [
        'gemini:gemini-4-hydrogen',
        'gemini:gemini-4-helium',
      ]);

      // 2B: Hydrogen 503 + Helium 503 -> Flash 3.8 rescues (Colab untouched)
      resetGeminiKeyPoolStateForTests();
      const traceFlashRescue: string[] = [];
      const resFlash = await generateContentWithKeyAndModelFailover({
        keyPool: ['V5218_K1'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Test Hydrogen -> Helium -> Flash 3.8' as never,
        label: 'v5218_hydrogen_helium_to_flash',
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
            traceFlashRescue.push(`gemini:${model}`);
            if (model === 'gemini-4-hydrogen' || model === 'gemini-4-helium') {
              const e = new Error('503 UNAVAILABLE') as Error & { status?: number };
              e.status = 503;
              throw e;
            }
            return { text: '{"ok":"flash_3rd_tier"}' } as never;
          },
          callCustomChat: async ({ model }) => {
            traceFlashRescue.push(`colab:${model}`);
            return { text: '{"ok":"colab"}', rawText: '{"ok":"colab"}', modelUsed: `custom/${model}` };
          },
        },
      });
      assert.equal(resFlash.modelUsed, 'gemini-3.8-flash');
      assert.deepEqual(traceFlashRescue, [
        'gemini:gemini-4-hydrogen',
        'gemini:gemini-4-helium',
        'gemini:gemini-3.8-flash',
      ]);

      // 2C: Full 4-tier cascade -> Colab qwen4:latest last resort
      resetGeminiKeyPoolStateForTests();
      const traceFull4: string[] = [];
      const resColab = await generateContentWithKeyAndModelFailover({
        keyPool: ['V5218_K1'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Test full 4-tier cascade' as never,
        label: 'v5218_full_4tier_cascade',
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
            traceFull4.push(`gemini:${model}`);
            const e = new Error('503 UNAVAILABLE') as Error & { status?: number };
            e.status = 503;
            throw e;
          },
          callCustomChat: async ({ model }) => {
            traceFull4.push(`colab:${model}`);
            return {
              text: '{"ok":"colab_4th_tier"}',
              rawText: '{"ok":"colab_4th_tier"}',
              modelUsed: `Colab · ${model}`,
            };
          },
        },
      });
      assert.equal(resColab.modelUsed, 'Colab · qwen4:latest');
      assert.deepEqual(traceFull4, [
        'gemini:gemini-4-hydrogen',
        'gemini:gemini-4-helium',
        'gemini:gemini-3.8-flash',
        'colab:qwen4:latest',
      ]);
      assert.equal(
        traceFull4.some((t) => t.includes('flash-lite')),
        false,
        'flash-lite must NEVER be called'
      );

      passed += 1;
      console.log(
        'PASS [2/6]: Runtime 4-tier failover cascade (Hydrogen -> Helium -> Flash 3.8 -> Colab qwen4:latest) verified'
      );
    }

    // =========================================================================
    // 3. `allowFlashFallback: false` + Hydrogen Fast Timeout -> Helium -> Colab
    // =========================================================================
    {
      // 3A: Even when allowFlashFallback === false, hanging Hydrogen fast-times-out straight to Helium!
      resetGeminiKeyPoolStateForTests();
      const traceFastToHelium: string[] = [];
      let hydrogenAborted = false;
      const resFastHelium = await generateContentWithKeyAndModelFailover({
        keyPool: ['FAST_K1', 'FAST_K2'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Test Hydrogen fast timeout to Helium with Flash disabled' as never,
        label: 'v5218_fast_timeout_to_helium_no_flash',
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
              traceFastToHelium.push(`gemini:${model}:${apiKey}`);
              if (model === 'gemini-4-hydrogen') {
                signal?.addEventListener(
                  'abort',
                  () => {
                    hydrogenAborted = true;
                    const err = new Error('hydrogen fast timeout');
                    err.name = 'AbortError';
                    reject(err);
                  },
                  { once: true }
                );
                return;
              }
              resolve({ text: '{"ok":"helium_after_fast_timeout"}' } as never);
            }),
          callCustomChat: async ({ model }) => {
            traceFastToHelium.push(`colab:${model}`);
            return { text: '{"ok":"colab"}', rawText: '{"ok":"colab"}', modelUsed: `Colab · ${model}` };
          },
        },
      });
      assert.equal(resFastHelium.modelUsed, 'gemini-4-helium');
      assert.equal(hydrogenAborted, true, 'Hydrogen must be aborted via fast timeout even with Flash disabled');
      assert.deepEqual(traceFastToHelium, [
        'gemini:gemini-4-hydrogen:FAST_K1',
        'gemini:gemini-4-helium:FAST_K1',
      ]);

      // 3B: allowFlashFallback === false + Hydrogen fast timeout + both Helium keys hang -> Colab (0 Flash!)
      resetGeminiKeyPoolStateForTests();
      const traceNoFlashTimeout: string[] = [];
      const resNoFlashColab = await generateContentWithKeyAndModelFailover({
        keyPool: ['NF_K1', 'NF_K2'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Test Hydrogen fast timeout -> Helium K1/K2 timeout -> Colab (0 Flash)' as never,
        label: 'v5218_no_flash_full_timeout_to_colab',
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
          generateGeminiContent: ({ apiKey, model }) =>
            new Promise(() => {
              traceNoFlashTimeout.push(`gemini:${model}:${apiKey}`);
              // Hang on every Gemini model & key
            }),
          callCustomChat: async ({ model }) => {
            traceNoFlashTimeout.push(`colab:${model}`);
            return {
              text: '{"ok":"colab_no_flash_fortress"}',
              rawText: '{"ok":"colab_no_flash_fortress"}',
              modelUsed: `Colab · ${model}`,
            };
          },
        },
      });
      assert.equal(resNoFlashColab.modelUsed, 'Colab · qwen4:latest');
      assert.deepEqual(traceNoFlashTimeout, [
        'gemini:gemini-4-hydrogen:NF_K1',
        'gemini:gemini-4-helium:NF_K1',
        'gemini:gemini-4-helium:NF_K2',
        'colab:qwen4:latest',
      ]);
      assert.equal(
        traceNoFlashTimeout.some((t) => /flash/i.test(t)),
        false,
        'allowFlashFallback: false must NEVER invoke any Flash model'
      );

      passed += 1;
      console.log(
        'PASS [3/6]: Hydrogen fast timeout -> Helium (even with Flash disabled) & Helium per-key timeout -> Colab (0 Flash) verified'
      );
    }

    // =========================================================================
    // 4. 90s Hydrogen Circuit Breaker (`skipPrimaryGemini: true`) -> Helium FIRST
    // =========================================================================
    {
      // 4A: allowFlashFallback: true -> Helium is attempted FIRST (skips Hydrogen)
      resetGeminiKeyPoolStateForTests();
      const traceCbA: string[] = [];
      const resCbA = await generateContentWithKeyAndModelFailover({
        keyPool: ['CB_K1'],
        requestedModel: 'gemini-4-hydrogen',
        skipPrimaryGemini: true,
        contents: 'CB Helium first' as never,
        label: 'v5218_cb_helium_first_flash_on',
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
            traceCbA.push(`gemini:${model}`);
            return { text: '{"ok":"cb_helium"}' } as never;
          },
          callCustomChat: async ({ model }) => {
            traceCbA.push(`colab:${model}`);
            return { text: '{"ok":"colab"}', rawText: '{"ok":"colab"}', modelUsed: `Colab · ${model}` };
          },
        },
      });
      assert.equal(resCbA.modelUsed, 'gemini-4-helium');
      assert.deepEqual(traceCbA, ['gemini:gemini-4-helium']);

      // 4B: allowFlashFallback: true -> Helium 429 -> Flash 3.8 429 -> Colab
      resetGeminiKeyPoolStateForTests();
      const traceCbB: string[] = [];
      const resCbB = await generateContentWithKeyAndModelFailover({
        keyPool: ['CB_K1'],
        requestedModel: 'gemini-4-hydrogen',
        skipPrimaryGemini: true,
        contents: 'CB Helium -> Flash -> Colab' as never,
        label: 'v5218_cb_helium_flash_colab',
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
            traceCbB.push(`gemini:${model}`);
            const e = new Error('429 RESOURCE_EXHAUSTED') as Error & { status?: number };
            e.status = 429;
            throw e;
          },
          callCustomChat: async ({ model }) => {
            traceCbB.push(`colab:${model}`);
            return { text: '{"ok":"cb_colab"}', rawText: '{"ok":"cb_colab"}', modelUsed: `Colab · ${model}` };
          },
        },
      });
      assert.equal(resCbB.modelUsed, 'Colab · qwen4:latest');
      assert.deepEqual(traceCbB, [
        'gemini:gemini-4-helium',
        'gemini:gemini-3.8-flash',
        'colab:qwen4:latest',
      ]);

      // 4C: allowFlashFallback: false -> Helium FIRST (not straight to Colab!), 0 Flash
      resetGeminiKeyPoolStateForTests();
      const traceCbC: string[] = [];
      const resCbC = await generateContentWithKeyAndModelFailover({
        keyPool: ['CB_K1'],
        requestedModel: 'gemini-4-hydrogen',
        skipPrimaryGemini: true,
        contents: 'CB Helium first with Flash off' as never,
        label: 'v5218_cb_helium_first_flash_off',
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
            traceCbC.push(`gemini:${model}`);
            return { text: '{"ok":"cb_helium_no_flash"}' } as never;
          },
          callCustomChat: async ({ model }) => {
            traceCbC.push(`colab:${model}`);
            return { text: '{"ok":"colab"}', rawText: '{"ok":"colab"}', modelUsed: `Colab · ${model}` };
          },
        },
      });
      assert.equal(resCbC.modelUsed, 'gemini-4-helium');
      assert.deepEqual(traceCbC, ['gemini:gemini-4-helium']);

      // 4D: allowFlashFallback: false -> Helium 503 -> Colab (0 Flash!)
      resetGeminiKeyPoolStateForTests();
      const traceCbD: string[] = [];
      const resCbD = await generateContentWithKeyAndModelFailover({
        keyPool: ['CB_K1'],
        requestedModel: 'gemini-4-hydrogen',
        skipPrimaryGemini: true,
        contents: 'CB Helium fails with Flash off -> Colab' as never,
        label: 'v5218_cb_helium_503_to_colab_no_flash',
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
            traceCbD.push(`gemini:${model}`);
            const e = new Error('503 UNAVAILABLE') as Error & { status?: number };
            e.status = 503;
            throw e;
          },
          callCustomChat: async ({ model }) => {
            traceCbD.push(`colab:${model}`);
            return {
              text: '{"ok":"cb_colab_after_helium"}',
              rawText: '{"ok":"cb_colab_after_helium"}',
              modelUsed: `Colab · ${model}`,
            };
          },
        },
      });
      assert.equal(resCbD.modelUsed, 'Colab · qwen4:latest');
      assert.deepEqual(traceCbD, ['gemini:gemini-4-helium', 'colab:qwen4:latest']);
      assert.equal(traceCbD.some((t) => /flash/i.test(t)), false);

      passed += 1;
      console.log(
        'PASS [4/6]: 90s Hydrogen circuit breaker tries gemini-4-helium FIRST in both Flash ON and OFF modes'
      );
    }

    // =========================================================================
    // 5. UI Route Badges, SettingsModal Copy & Isolated StudioDefaults Check
    // =========================================================================
    {
      const badgeCases: Array<{
        name: string;
        settings: Partial<typeof DEFAULT_EDITOR_SETTINGS>;
        expected: string;
      }> = [
        {
          name: 'Default 4-tier route with Colab',
          settings: {
            ...DEFAULT_EDITOR_SETTINGS,
            llmProvider: 'gemini_with_custom_fallback',
            alignmentModel: 'gemini-4-hydrogen',
            customLlmModel: 'qwen4:latest',
            allowFlashFallback: true,
          },
          expected: 'gemini-4-hydrogen → gemini-4-helium → gemini-3.8-flash → Colab (qwen4:latest)',
        },
        {
          name: 'Flash disabled -> Hydrogen -> Helium -> Colab',
          settings: {
            ...DEFAULT_EDITOR_SETTINGS,
            llmProvider: 'gemini_with_custom_fallback',
            alignmentModel: 'gemini-4-hydrogen',
            customLlmModel: 'qwen4:latest',
            allowFlashFallback: false,
          },
          expected: 'gemini-4-hydrogen → gemini-4-helium → Colab (qwen4:latest)',
        },
        {
          name: 'Primary Helium + Flash ON + Colab',
          settings: {
            llmProvider: 'gemini_with_custom_fallback',
            alignmentModel: 'gemini-4-helium',
            customLlmModel: 'qwen4:latest',
            allowFlashFallback: true,
          },
          expected: 'gemini-4-helium → gemini-4-hydrogen → gemini-3.8-flash → Colab (qwen4:latest)',
        },
        {
          name: 'Primary Helium + Flash OFF + Colab',
          settings: {
            llmProvider: 'gemini_with_custom_fallback',
            alignmentModel: 'gemini-4-helium',
            customLlmModel: 'qwen4:latest',
            allowFlashFallback: false,
          },
          expected: 'gemini-4-helium → gemini-4-hydrogen → Colab (qwen4:latest)',
        },
        {
          name: 'Stale flash-lite sanitized to 4-tier Helium-first route',
          settings: {
            llmProvider: 'gemini_with_custom_fallback',
            alignmentModel: 'gemini-3.1-flash-lite',
            customLlmModel: 'qwen4:latest',
            allowFlashFallback: true,
          },
          expected: 'gemini-4-helium → gemini-4-hydrogen → gemini-3.8-flash → Colab (qwen4:latest)',
        },
      ];

      for (const c of badgeCases) {
        const badge = formatActiveLlmRouteBadge(c.settings);
        const label = formatActiveLlmLabel(c.settings);
        assert.equal(badge, c.expected, `formatActiveLlmRouteBadge mismatch: ${c.name}`);
        assert.equal(label, c.expected, `formatActiveLlmLabel mismatch: ${c.name}`);
        assert.equal(/flash-lite/i.test(badge), false);
      }

      const defaultsFile = path.join(tempRoot, 'studio-defaults-v5218.json');
      await updateStudioDefaults(defaultsFile, {
        alignmentModel: 'gemini-4-helium',
        allowFlashFallback: true,
      });
      const loaded = await readStudioDefaults(defaultsFile);
      assert.equal(loaded.defaults.alignmentModel, 'gemini-4-helium');
      assert.equal(loaded.defaults.allowFlashFallback, true);

      const settingsModalSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'SettingsModal.tsx'),
        'utf-8'
      );
      assert.ok(
        settingsModalSrc.includes('gemini-4-helium (1. Öncelik · Varsayılan)'),
        'SettingsModal must mark gemini-4-helium as 1st-tier default'
      );
      assert.ok(
        settingsModalSrc.includes('gemini-4-helium → gemini-4-hydrogen → gemini-3.8-flash → Colab (qwen4:latest)'),
        'SettingsModal must display the official 4-tier route'
      );
      assert.ok(
        settingsModalSrc.includes('4 kademeli'),
        'SettingsModal must reference the 4-tier route'
      );

      passed += 1;
      console.log('PASS [5/6]: UI 4-tier route badges, SettingsModal labels & isolated StudioDefaults verified');
    }

    // =========================================================================
    // 6. Red-Lines, AGENTS.md & Offline User Guide Verification
    // =========================================================================
    {
      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      assert.ok(
        serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"),
        'BRAND_INTRO_CACHE_VERSION must stay v4.8.2'
      );

      const agentsMd = fs.readFileSync(path.join(WORKSPACE_ROOT, 'AGENTS.md'), 'utf-8');
      assert.ok(agentsMd.includes('v5.2.18'), 'AGENTS.md must document v5.2.18');
      assert.ok(
        agentsMd.includes('gemini-4-hydrogen') &&
          agentsMd.includes('gemini-4-helium') &&
          agentsMd.includes('gemini-3.8-flash') &&
          agentsMd.includes('gemini-3.1-flash-lite'),
        'AGENTS.md must document 4-tier route and flash-lite ban'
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
      assert.ok(guideHtml.includes('v5.2.18'), 'Offline user guide must include v5.2.18');

      passed += 1;
      console.log(
        `PASS [6/6]: Red-lines (BRAND_INTRO_CACHE_VERSION=v4.8.2), AGENTS.md & offline guide (0 CDN, ${svgCount} SVGs, v4.8.2, (00:23), v5.2.18) verified`
      );
    }

    console.log(
      `\nALL ${passed}/6 v5.2.18 4-TIER HELIUM-SECOND FAILOVER REGRESSION TESTS PASSED (0 LIVE API CALLS).`
    );
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
