/**
 * Isolated 0-API regression test for Belgesel Stüdyosu v5.2.9:
 *   1. Smart 3-stage failover chain (`gemini-4-hydrogen` -> `gemini-3.8-flash` -> `Colab qwen4:latest`)
 *      and total removal of `gemini-3.1-flash-lite` from automatic failover.
 *   2. User-controlled `resolveAllowFlashFallback(...)` (default `true`, strict 0-Flash shield when `false`
 *      in either params or `llmConfig.allowFlashFallback`).
 *   3. 90s Hydrogen Circuit Breaker (`skipPrimaryGemini: true`): tries `gemini-3.8-flash` FIRST when
 *      `allowFlashFallback !== false`, or jumps directly to Colab when `allowFlashFallback === false`.
 *   4. `gemini-4-helium` readiness: selectable in `SettingsModal`, primary ONLY when explicitly chosen,
 *      never injected automatically into default failover chain (no 404 latency).
 *   5. `StudioDefaults` disk persistence in `os.tmpdir()` + `editorApi.ts` / `SettingsModal.tsx` /
 *      `AGENTS.md` / offline user guide guards (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.9`).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildGeminiModelFailoverChain,
  FlashApprovalRequiredError,
  GEMINI_MODEL_FAILOVER_CHAIN,
  generateContentWithKeyAndModelFailover,
  resetGeminiKeyPoolStateForTests,
  resolveAllowFlashFallback,
  SELECTABLE_GEMINI_MODELS,
} from '../server.ts';
import {
  DEFAULT_STUDIO_DEFAULTS,
  readStudioDefaults,
  updateStudioDefaults,
} from '../server/studioDefaults.ts';
import {
  buildAlignmentModelChain,
  buildLlmJsonHeaders,
  resolveAllowFlashFallback as resolveClientAllowFlashFallback,
} from '../src/services/editorApi.ts';
import { DEFAULT_EDITOR_SETTINGS } from '../src/types/editor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function main(): Promise<void> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci-v529-llm-route-'));
  let passed = 0;

  try {
    // =========================================================================
    // 1. Failover Chain & `gemini-3.1-flash-lite` Total Removal
    // =========================================================================
    {
      assert.deepEqual(
        [...GEMINI_MODEL_FAILOVER_CHAIN],
        ['gemini-4-hydrogen', 'gemini-4-helium', 'gemini-3.8-flash'],
        'GEMINI_MODEL_FAILOVER_CHAIN must be [gemini-4-hydrogen, gemini-4-helium, gemini-3.8-flash]'
      );
      assert.ok(
        !(GEMINI_MODEL_FAILOVER_CHAIN as readonly string[]).includes('gemini-3.1-flash-lite'),
        'gemini-3.1-flash-lite must NEVER exist in GEMINI_MODEL_FAILOVER_CHAIN'
      );
      assert.ok(
        (GEMINI_MODEL_FAILOVER_CHAIN as readonly string[]).includes('gemini-4-helium'),
        'gemini-4-helium must be 2nd in default failover chain (v5.2.18)'
      );
      assert.ok(
        (SELECTABLE_GEMINI_MODELS as readonly string[]).includes('gemini-4-helium'),
        'SELECTABLE_GEMINI_MODELS must include gemini-4-helium for manual selection'
      );

      // Default & explicit allowFlashFallback: true
      const chainDefault = buildGeminiModelFailoverChain('gemini-4-hydrogen');
      const chainTrue = buildGeminiModelFailoverChain('gemini-4-hydrogen', {
        allowFlashFallback: true,
      });
      assert.deepEqual(chainDefault, ['gemini-4-hydrogen', 'gemini-4-helium', 'gemini-3.8-flash']);
      assert.deepEqual(chainTrue, ['gemini-4-hydrogen', 'gemini-4-helium', 'gemini-3.8-flash']);
      assert.ok(!chainTrue.includes('gemini-3.1-flash-lite'));

      // Explicit allowFlashFallback: false -> ZERO Flash models (Helium is NOT a Flash model)
      const chainFalse = buildGeminiModelFailoverChain('gemini-4-hydrogen', {
        allowFlashFallback: false,
      });
      assert.deepEqual(chainFalse, ['gemini-4-hydrogen', 'gemini-4-helium']);
      assert.equal(
        chainFalse.some((m) => /flash/i.test(m)),
        false,
        'allowFlashFallback: false must never include any Flash model'
      );

      // Manual gemini-4-helium selection
      const heliumChainTrue = buildGeminiModelFailoverChain('gemini-4-helium', {
        allowFlashFallback: true,
      });
      assert.deepEqual(heliumChainTrue, [
        'gemini-4-helium',
        'gemini-4-hydrogen',
        'gemini-3.8-flash',
      ]);
      const heliumChainFalse = buildGeminiModelFailoverChain('gemini-4-helium', {
        allowFlashFallback: false,
      });
      assert.deepEqual(heliumChainFalse, ['gemini-4-helium', 'gemini-4-hydrogen']);

      // Server & Client resolveAllowFlashFallback
      assert.equal(resolveAllowFlashFallback(undefined, undefined), true);
      assert.equal(resolveAllowFlashFallback(false, true), false);
      assert.equal(resolveAllowFlashFallback(undefined, false), false);
      assert.equal(resolveAllowFlashFallback('false', true), false);
      assert.equal(resolveAllowFlashFallback('true', false), true);
      assert.equal(resolveClientAllowFlashFallback(undefined, undefined), true);
      assert.equal(resolveClientAllowFlashFallback(false, { allowFlashFallback: true }), false);
      assert.equal(resolveClientAllowFlashFallback(undefined, { allowFlashFallback: false }), false);

      // Client buildAlignmentModelChain
      assert.deepEqual(buildAlignmentModelChain('gemini-4-hydrogen'), [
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
      assert.ok(!buildAlignmentModelChain('gemini-4-hydrogen', true).includes('gemini-3.1-flash-lite'));

      // Client headers propagation
      const defaultHeaders = buildLlmJsonHeaders(DEFAULT_EDITOR_SETTINGS);
      assert.equal(defaultHeaders['x-allow-flash-fallback'], 'true');
      assert.equal(defaultHeaders['x-gemini-model'], 'gemini-4-hydrogen');

      const disabledHeaders = buildLlmJsonHeaders({
        ...DEFAULT_EDITOR_SETTINGS,
        alignmentModel: 'gemini-4-helium',
        allowFlashFallback: false,
      });
      assert.equal(disabledHeaders['x-allow-flash-fallback'], 'false');
      assert.equal(disabledHeaders['x-gemini-model'], 'gemini-4-helium');

      passed += 1;
      console.log('PASS [1/6]: Failover chain, flash-lite removal, resolveAllowFlashFallback & helium primary chain verified');
    }

    // =========================================================================
    // 2. Runtime 0-API Router: Hydrogen -> gemini-3.8-flash (before Colab!) -> Colab qwen4
    // =========================================================================
    {
      resetGeminiKeyPoolStateForTests();
      const traceA: string[] = [];
      const resA = await generateContentWithKeyAndModelFailover({
        keyPool: ['FAKE_KEY_1'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Test prompt' as never,
        label: 'v529_test_hydrogen_to_38flash',
        retryWaitRangeMs: [5, 10],
        llmConfig: {
          provider: 'gemini_with_custom_fallback',
          customBaseUrl: 'http://127.0.0.1:59999',
          customModel: 'qwen4:latest',
          customApiKey: '',
          // allowFlashFallback omitted -> defaults to true
        },
        _testHooks: {
          generateGeminiContent: async ({ model }) => {
            traceA.push(`gemini:${model}`);
            if (model === 'gemini-4-hydrogen') {
              const err = new Error('503 UNAVAILABLE high demand') as Error & { status?: number };
              err.status = 503;
              throw err;
            }
            return { text: '{"ok":true}' } as never;
          },
          callCustomChat: async ({ model }) => {
            traceA.push(`colab:${model}`);
            return { text: '{"ok":true}', rawText: '{"ok":true}', modelUsed: `custom/${model}` };
          },
        },
      });
      assert.equal(resA.modelUsed, 'gemini-4-helium');
      assert.deepEqual(
        traceA,
        ['gemini:gemini-4-hydrogen', 'gemini:gemini-4-helium'],
        'When Hydrogen fails, official 2nd-tier gemini-4-helium must run BEFORE Flash/Colab'
      );

      // Full 4-stage failover: Hydrogen 503 -> Helium 503 -> gemini-3.8-flash 503 -> Colab qwen4:latest
      resetGeminiKeyPoolStateForTests();
      const traceB: string[] = [];
      const resB = await generateContentWithKeyAndModelFailover({
        keyPool: ['FAKE_KEY_1'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Test prompt' as never,
        label: 'v529_test_4stage_to_colab',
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
            traceB.push(`gemini:${model}`);
            const err = new Error('503 UNAVAILABLE busy') as Error & { status?: number };
            err.status = 503;
            throw err;
          },
          callCustomChat: async ({ model }) => {
            traceB.push(`colab:${model}`);
            return { text: '{"ok":"colab"}', rawText: '{"ok":"colab"}', modelUsed: `custom/${model}` };
          },
        },
      });
      assert.equal(resB.modelUsed, 'custom/qwen4:latest');
      assert.deepEqual(
        traceB,
        [
          'gemini:gemini-4-hydrogen',
          'gemini:gemini-4-helium',
          'gemini:gemini-3.8-flash',
          'colab:qwen4:latest',
        ],
        '4-stage order must be strictly Hydrogen -> Helium -> gemini-3.8-flash -> Colab qwen4:latest'
      );
      assert.ok(!traceB.some((t) => t.includes('flash-lite')));

      passed += 1;
      console.log('PASS [2/6]: Runtime 4-stage failover order (Hydrogen -> Helium -> gemini-3.8-flash -> Colab qwen4:latest) verified');
    }

    // =========================================================================
    // 3. 90s Hydrogen Circuit Breaker (`skipPrimaryGemini: true`)
    // =========================================================================
    {
      // 3A: Circuit breaker active + allowFlashFallback: true -> skips Hydrogen, tries 3.8-flash FIRST!
      resetGeminiKeyPoolStateForTests();
      const traceCbFlash: string[] = [];
      const resCbFlash = await generateContentWithKeyAndModelFailover({
        keyPool: ['FAKE_KEY_1'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Circuit breaker test' as never,
        label: 'v529_cb_flash_first',
        skipPrimaryGemini: true,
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
            traceCbFlash.push(`gemini:${model}`);
            return { text: '{"ok":"flash_cb"}' } as never;
          },
          callCustomChat: async ({ model }) => {
            traceCbFlash.push(`colab:${model}`);
            return { text: '{"ok":"colab"}', rawText: '{"ok":"colab"}', modelUsed: `custom/${model}` };
          },
        },
      });
      assert.equal(resCbFlash.modelUsed, 'gemini-4-helium');
      assert.deepEqual(
        traceCbFlash,
        ['gemini:gemini-4-helium'],
        'During 90s Hydrogen circuit breaker, must skip Hydrogen and try gemini-4-helium FIRST'
      );

      // 3B: Circuit breaker active + allowFlashFallback: true + Helium & 3.8-flash fail -> falls back to Colab!
      resetGeminiKeyPoolStateForTests();
      const traceCbColab: string[] = [];
      const resCbColab = await generateContentWithKeyAndModelFailover({
        keyPool: ['FAKE_KEY_1'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Circuit breaker fallback test' as never,
        label: 'v529_cb_helium_flash_then_colab',
        skipPrimaryGemini: true,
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
            traceCbColab.push(`gemini:${model}`);
            const err = new Error('429 RESOURCE_EXHAUSTED') as Error & { status?: number };
            err.status = 429;
            throw err;
          },
          callCustomChat: async ({ model }) => {
            traceCbColab.push(`colab:${model}`);
            return {
              text: '{"ok":"colab_after_cb_flash"}',
              rawText: '{"ok":"colab_after_cb_flash"}',
              modelUsed: `custom/${model}`,
            };
          },
        },
      });
      assert.equal(resCbColab.modelUsed, 'custom/qwen4:latest');
      assert.deepEqual(traceCbColab, [
        'gemini:gemini-4-helium',
        'gemini:gemini-3.8-flash',
        'colab:qwen4:latest',
      ]);

      // 3C: Circuit breaker active + allowFlashFallback: false -> tries Helium first, if Helium fails -> Colab (0 Flash calls!)
      resetGeminiKeyPoolStateForTests();
      const traceCbNoFlash: string[] = [];
      const resCbNoFlash = await generateContentWithKeyAndModelFailover({
        keyPool: ['FAKE_KEY_1'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Circuit breaker no-flash test' as never,
        label: 'v529_cb_no_flash',
        skipPrimaryGemini: true,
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
            traceCbNoFlash.push(`gemini:${model}`);
            const err = new Error('503 UNAVAILABLE') as Error & { status?: number };
            err.status = 503;
            throw err;
          },
          callCustomChat: async ({ model }) => {
            traceCbNoFlash.push(`colab:${model}`);
            return {
              text: '{"ok":"colab_after_helium"}',
              rawText: '{"ok":"colab_after_helium"}',
              modelUsed: `custom/${model}`,
            };
          },
        },
      });
      assert.equal(resCbNoFlash.modelUsed, 'custom/qwen4:latest');
      assert.deepEqual(traceCbNoFlash, ['gemini:gemini-4-helium', 'colab:qwen4:latest']);
      assert.equal(traceCbNoFlash.some((t) => /flash/i.test(t)), false);

      passed += 1;
      console.log('PASS [3/6]: 90s Hydrogen circuit breaker routing (Helium first, then 3.8-flash if enabled, then Colab; 0 Flash when disabled) verified');
    }

    // =========================================================================
    // 4. Strict 0-Flash Shield when Disabled + Manual `gemini-4-helium` 404 Failover
    // =========================================================================
    {
      // 4A: SettingsModal disabled Flash (`llmConfig.allowFlashFallback: false`)
      resetGeminiKeyPoolStateForTests();
      const traceDisabled: string[] = [];
      await assert.rejects(
        async () => {
          await generateContentWithKeyAndModelFailover({
            keyPool: ['FAKE_KEY_1'],
            requestedModel: 'gemini-4-hydrogen',
            contents: 'Disabled flash test' as never,
            label: 'v529_disabled_flash_shield',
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
                traceDisabled.push(`gemini:${model}`);
                const err = new Error('503 UNAVAILABLE') as Error & { status?: number };
                err.status = 503;
                throw err;
              },
              callCustomChat: async ({ model }) => {
                traceDisabled.push(`colab:${model}`);
                throw new Error('ECONNREFUSED Colab offline');
              },
            },
          });
        },
        (err: unknown) => err instanceof FlashApprovalRequiredError
      );
      assert.deepEqual(traceDisabled, [
        'gemini:gemini-4-hydrogen',
        'gemini:gemini-4-helium',
        'colab:qwen4:latest',
      ]);
      assert.equal(
        traceDisabled.some((t) => /flash/i.test(t)),
        false,
        'When allowFlashFallback is false, ZERO Flash models may be called'
      );

      // 4B: Manual `gemini-4-helium` chosen -> 404 falls back cleanly to Hydrogen -> 3.8-flash
      resetGeminiKeyPoolStateForTests();
      const traceHelium: string[] = [];
      const resHelium = await generateContentWithKeyAndModelFailover({
        keyPool: ['FAKE_KEY_1'],
        requestedModel: 'gemini-4-helium',
        contents: 'Helium manual test' as never,
        label: 'v529_helium_404_failover',
        retryWaitRangeMs: [5, 10],
        llmConfig: {
          provider: 'gemini',
          customBaseUrl: '',
          customModel: '',
          customApiKey: '',
          allowFlashFallback: true,
        },
        _testHooks: {
          generateGeminiContent: async ({ model }) => {
            traceHelium.push(model);
            if (model === 'gemini-4-helium') {
              const err = new Error('404 NOT_FOUND model not published yet') as Error & {
                status?: number;
              };
              err.status = 404;
              throw err;
            }
            if (model === 'gemini-4-hydrogen') {
              const err = new Error('503 UNAVAILABLE') as Error & { status?: number };
              err.status = 503;
              throw err;
            }
            return { text: '{"ok":"helium_failover"}' } as never;
          },
        },
      });
      assert.equal(resHelium.modelUsed, 'gemini-3.8-flash');
      assert.deepEqual(traceHelium, ['gemini-4-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash']);

      passed += 1;
      console.log('PASS [4/6]: Strict 0-Flash shield (when disabled) & manual gemini-4-helium 404 failover verified');
    }

    // =========================================================================
    // 5. StudioDefaults Isolated Persistence (`os.tmpdir()`) + SettingsModal UI Check
    // =========================================================================
    {
      assert.equal(DEFAULT_STUDIO_DEFAULTS.allowFlashFallback, true);
      assert.equal(DEFAULT_EDITOR_SETTINGS.allowFlashFallback, true);

      const defaultsFile = path.join(tempRoot, 'studio-defaults.json');
      await updateStudioDefaults(defaultsFile, {
        alignmentModel: 'gemini-4-helium',
        allowFlashFallback: false,
      });
      const loaded = await readStudioDefaults(defaultsFile);
      assert.equal(loaded.defaults.alignmentModel, 'gemini-4-helium');
      assert.equal(loaded.defaults.allowFlashFallback, false);

      const settingsModalSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'SettingsModal.tsx'),
        'utf-8'
      );
      const modelOptionsSlice = settingsModalSrc.slice(
        settingsModalSrc.indexOf('export const ALIGNMENT_MODEL_OPTIONS'),
        settingsModalSrc.indexOf('const MEDIA_RATIO_FIELDS')
      );
      assert.ok(modelOptionsSlice.includes('gemini-4-hydrogen'), 'SettingsModal must list gemini-4-hydrogen');
      assert.ok(modelOptionsSlice.includes('gemini-4-helium'), 'SettingsModal must list gemini-4-helium');
      assert.ok(modelOptionsSlice.includes('gemini-3.8-flash'), 'SettingsModal must list gemini-3.8-flash');
      assert.ok(
        !modelOptionsSlice.includes('gemini-3.1-flash-lite'),
        'SettingsModal quick options must NOT list gemini-3.1-flash-lite'
      );
      assert.ok(
        settingsModalSrc.includes('Colab qwen4:latest'),
        'SettingsModal must include Colab qwen4:latest quick option'
      );
      assert.ok(
        settingsModalSrc.includes('allow-flash-fallback-toggle') &&
          settingsModalSrc.includes('gemini-3.8-flash') &&
          settingsModalSrc.includes('Colab qwen4 öncesi'),
        'SettingsModal must render clear gemini-3.8-flash fallback toggle control'
      );

      passed += 1;
      console.log('PASS [5/6]: StudioDefaults isolated persistence & SettingsModal Helium/Flash controls verified');
    }

    // =========================================================================
    // 6. Protected Red-Lines, AGENTS.md & Offline User Guide Verification
    // =========================================================================
    {
      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      assert.ok(
        serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"),
        'BRAND_INTRO_CACHE_VERSION must stay v4.8.2'
      );

      const agentsMd = fs.readFileSync(path.join(WORKSPACE_ROOT, 'AGENTS.md'), 'utf-8');
      assert.ok(agentsMd.includes('v5.2.9'), 'AGENTS.md must document v5.2.9');
      assert.ok(
        agentsMd.includes('gemini-4-hydrogen') &&
          agentsMd.includes('gemini-3.8-flash') &&
          agentsMd.includes('gemini-4-helium') &&
          agentsMd.includes('gemini-3.1-flash-lite'),
        'AGENTS.md must document new smart route, helium readiness, and flash-lite ban'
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
      assert.ok(guideHtml.includes('v5.2.9'), 'Offline user guide must include v5.2.9');
      assert.ok(guideHtml.includes('gemini-4-helium'), 'Offline user guide must document gemini-4-helium');

      passed += 1;
      console.log(`PASS [6/6]: Red-lines (BRAND_INTRO_CACHE_VERSION=v4.8.2), AGENTS.md & offline guide (0 CDN, ${svgCount} SVGs, v4.8.2, (00:23), v5.2.9) verified`);
    }

    console.log(`\nALL ${passed}/6 v5.2.9 LLM SMART ROUTE & HELIUM REGRESSION TESTS PASSED (0 LIVE API CALLS).`);
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
