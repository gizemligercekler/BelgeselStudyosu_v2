/**
 * Belgesel Stüdyosu v5.2.16 — Isolated 0-LLM Verification Suite:
 *   1. Universal Gemini per-key attempt timeout constants & resolver:
 *      - `DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SHORT_MS === 65_000`
 *      - `DEFAULT_GEMINI_ATTEMPT_TIMEOUT_LONG_MS === 150_000`
 *      - `gemini-4-hydrogen` preserves 55s / 110s fast failover when `allowFlashFallback !== false`
 *      - `gemini-3.8-flash`, `gemini-4-helium`, and `allowFlashFallback: false` calls NEVER stay `undefined`
 *        (always resolve to 65s short / 150s long unless overridden by explicit `geminiTimeoutMs`).
 *   2. Runtime 0-API timeout failover:
 *      - Hanging `gemini-3.8-flash` key `#1/2` (`geminiTimeoutMs: 80`) aborts via internal `AbortController`,
 *        logs `[UYARI]` with key timeout message, and immediately advances to key `#2/2` and succeeds.
 *      - Hanging ALL `gemini-3.8-flash` keys falls back cleanly to last-resort `Colab (qwen4:latest)`.
 *      - Hanging `gemini-4-helium` key `#1/2` advances immediately to key `#2/2`.
 *      - `allowFlashFallback: false` with hanging `gemini-4-hydrogen` keys falls back straight to Colab
 *        with ZERO Flash calls and ZERO `gemini-3.1-flash-lite` calls.
 *   3. External `AbortController.abort()` (`■ Durdur`):
 *      - Immediately exits with `AbortError` without mistaking cancellation for timeout,
 *        never trying key `#2` or Colab (even if the hung underlying request ignores `signal`).
 *   4. Transparent Archive Start & Cancel Logs (`studioLogger.info` / `studioLogger.warn` in `os.tmpdir()`)
 *      and endpoint wiring for `clean-names`, `deep-audit`, and `auto-classify-intake`.
 *   5. Offline user guide invariants (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.16`).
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
  DEFAULT_GEMINI_ATTEMPT_TIMEOUT_LONG_MS,
  DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SHORT_MS,
  generateContentWithKeyAndModelFailover,
  HYDROGEN_FAST_FAILOVER_LONG_MS,
  HYDROGEN_FAST_FAILOVER_SHORT_MS,
  resetGeminiKeyPoolStateForTests,
  resolveEffectiveGeminiAttemptTimeoutMs,
} from '../server.ts';
import { StudioLogger, studioLogger } from '../server/logger.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function main(): Promise<void> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci-v5216-'));
  let passed = 0;

  try {
    // =========================================================================
    // 1. Constants & Effective Attempt Timeout Resolver
    // =========================================================================
    {
      assert.equal(HYDROGEN_FAST_FAILOVER_SHORT_MS, 55_000);
      assert.equal(HYDROGEN_FAST_FAILOVER_LONG_MS, 110_000);
      assert.equal(DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SHORT_MS, 65_000);
      assert.equal(DEFAULT_GEMINI_ATTEMPT_TIMEOUT_LONG_MS, 150_000);

      // Hydrogen fast failover (allowFlashFallback !== false) stays 55s / 110s
      const hShort = resolveEffectiveGeminiAttemptTimeoutMs({
        canUseHydrogenFastFailover: true,
      });
      assert.equal(hShort.effectiveAttemptTimeoutMs, 55_000);
      assert.equal(hShort.isFastHydrogenTimeoutActive, true);

      const hLong = resolveEffectiveGeminiAttemptTimeoutMs({
        canUseHydrogenFastFailover: true,
        hydrogenFastFailoverMs: HYDROGEN_FAST_FAILOVER_LONG_MS,
      });
      assert.equal(hLong.effectiveAttemptTimeoutMs, 110_000);
      assert.equal(hLong.isFastHydrogenTimeoutActive, true);

      // gemini-3.8-flash / gemini-4-helium / allowFlashFallback=false -> NEVER undefined!
      const flashShort = resolveEffectiveGeminiAttemptTimeoutMs({
        canUseHydrogenFastFailover: false,
      });
      assert.equal(flashShort.effectiveAttemptTimeoutMs, 65_000);
      assert.equal(flashShort.isFastHydrogenTimeoutActive, false);

      const flashShortWithShortHint = resolveEffectiveGeminiAttemptTimeoutMs({
        canUseHydrogenFastFailover: false,
        hydrogenFastFailoverMs: HYDROGEN_FAST_FAILOVER_SHORT_MS,
      });
      assert.equal(flashShortWithShortHint.effectiveAttemptTimeoutMs, 65_000);
      assert.equal(flashShortWithShortHint.isFastHydrogenTimeoutActive, false);

      const flashLong = resolveEffectiveGeminiAttemptTimeoutMs({
        canUseHydrogenFastFailover: false,
        hydrogenFastFailoverMs: HYDROGEN_FAST_FAILOVER_LONG_MS,
      });
      assert.equal(flashLong.effectiveAttemptTimeoutMs, 150_000);
      assert.equal(flashLong.isFastHydrogenTimeoutActive, false);

      // Explicit geminiTimeoutMs override works for test/caller injection
      const explicitOverride = resolveEffectiveGeminiAttemptTimeoutMs({
        canUseHydrogenFastFailover: false,
        geminiTimeoutMs: 80,
      });
      assert.equal(explicitOverride.effectiveAttemptTimeoutMs, 80);
      assert.equal(explicitOverride.isFastHydrogenTimeoutActive, false);

      passed += 1;
      console.log(
        'PASS [1/6]: DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SHORT_MS (65s), LONG_MS (150s) & resolver invariants verified'
      );
    }

    // =========================================================================
    // 2. Hanging `gemini-3.8-flash` Key #1/2 -> Immediate Key #2/2 Success
    // =========================================================================
    {
      resetGeminiKeyPoolStateForTests();
      const trace: string[] = [];
      let key1AbortedByTimeout = false;
      const beforeLogCount = studioLogger.getRecentEntries(200).length;
      const t0 = Date.now();

      const res = await generateContentWithKeyAndModelFailover({
        keyPool: ['FLASH_KEY_1', 'FLASH_KEY_2'],
        requestedModel: 'gemini-3.8-flash',
        contents: 'Test hanging flash key 1' as never,
        label: 'v5216_flash_key_rotation',
        geminiTimeoutMs: 80,
        retryWaitRangeMs: [5000, 8000], // Intentionally large to prove timeout does NOT sleep!
        _testHooks: {
          generateGeminiContent: ({ apiKey, model, signal }) =>
            new Promise((resolve, reject) => {
              trace.push(`${model}:${apiKey}`);
              if (apiKey === 'FLASH_KEY_1') {
                signal?.addEventListener(
                  'abort',
                  () => {
                    key1AbortedByTimeout = true;
                    const e = new Error('aborted by per-key timeout');
                    e.name = 'AbortError';
                    reject(e);
                  },
                  { once: true }
                );
                // Hang forever simulating stalled Google endpoint on key #1/2
                return;
              }
              resolve({ text: '{"ok":"flash_key_2"}' } as never);
            }),
        },
      });
      const elapsedMs = Date.now() - t0;

      assert.equal(res.modelUsed, 'gemini-3.8-flash');
      assert.equal(res.keyIndexUsed, 1);
      assert.equal(res.attempts, 2);
      assert.equal(res.response.text, '{"ok":"flash_key_2"}');
      assert.equal(key1AbortedByTimeout, true, 'Key #1/2 must be aborted via attempt AbortController');
      assert.deepEqual(trace, ['gemini-3.8-flash:FLASH_KEY_1', 'gemini-3.8-flash:FLASH_KEY_2']);
      assert.ok(
        elapsedMs < 2000,
        `Key #1 timeout must jump straight to Key #2 without sleeping; took ${elapsedMs}ms`
      );
      assert.ok(!trace.some((t) => t.includes('flash-lite')), 'flash-lite is strictly forbidden');

      const recentLogs = studioLogger.getRecentEntries(200);
      const timeoutWarnEntry = recentLogs
        .slice(Math.max(0, beforeLogCount - 1))
        .find(
          (entry) =>
            entry.tag === 'UYARI' &&
            entry.category === 'v5216_flash_key_rotation' &&
            entry.message.includes('gemini-3.8-flash') &&
            entry.message.includes('Anahtar #1/2') &&
            entry.message.includes('yanıt vermedi (timeout)') &&
            entry.message.includes('sonraki anahtar deneniyor')
        );
      assert.ok(
        timeoutWarnEntry,
        'Expected [UYARI] log line when gemini-3.8-flash Key #1/2 times out and advances to next key'
      );

      // Also verify gemini-4-helium key #1/2 hang -> key #2/2 success
      resetGeminiKeyPoolStateForTests();
      const heliumTrace: string[] = [];
      const heliumRes = await generateContentWithKeyAndModelFailover({
        keyPool: ['HELIUM_KEY_1', 'HELIUM_KEY_2'],
        requestedModel: 'gemini-4-helium',
        contents: 'Test hanging helium key 1' as never,
        label: 'v5216_helium_key_rotation',
        geminiTimeoutMs: 80,
        retryWaitRangeMs: [5000, 8000],
        _testHooks: {
          generateGeminiContent: ({ apiKey, model }) =>
            new Promise((resolve) => {
              heliumTrace.push(`${model}:${apiKey}`);
              if (apiKey === 'HELIUM_KEY_1') {
                // Intentionally ignore signal too -> Promise.race timeout must STILL advance!
                return;
              }
              resolve({ text: '{"ok":"helium_key_2"}' } as never);
            }),
        },
      });
      assert.equal(heliumRes.modelUsed, 'gemini-4-helium');
      assert.equal(heliumRes.keyIndexUsed, 1);
      assert.deepEqual(heliumTrace, ['gemini-4-helium:HELIUM_KEY_1', 'gemini-4-helium:HELIUM_KEY_2']);

      passed += 1;
      console.log(
        'PASS [2/6]: Hanging gemini-3.8-flash & gemini-4-helium Key #1/2 aborts, logs [UYARI], and immediately succeeds on Key #2/2'
      );
    }

    // =========================================================================
    // 3. All `gemini-3.8-flash` Keys Hang -> Last-Resort `Colab (qwen4:latest)`
    //    + Full Hydrogen Fast Timeout -> All Flash Keys Hang -> Colab
    //    + `allowFlashFallback: false` Shield on Hanging Hydrogen Keys
    // =========================================================================
    {
      // 3A: Circuit breaker active (`skipPrimaryGemini: true`) -> modelChain is strictly ['gemini-3.8-flash'].
      // Both Flash keys hang -> falls straight to last-resort Colab (qwen4:latest)!
      resetGeminiKeyPoolStateForTests();
      const traceAllFlashHang: string[] = [];
      const resColab = await generateContentWithKeyAndModelFailover({
        keyPool: ['FLASH_HANG_1', 'FLASH_HANG_2'],
        requestedModel: 'gemini-4-hydrogen',
        skipPrimaryGemini: true,
        contents: 'Test all flash keys hang -> colab' as never,
        label: 'v5216_all_flash_hang_colab',
        geminiTimeoutMs: 70,
        retryWaitRangeMs: [5, 10],
        llmConfig: {
          provider: 'gemini_with_custom_fallback',
          customBaseUrl: 'http://127.0.0.1:59999',
          customModel: 'qwen4:latest',
          customApiKey: '',
          allowFlashFallback: true,
        },
        _testHooks: {
          generateGeminiContent: ({ apiKey, model, signal }) =>
            new Promise((_resolve, reject) => {
              traceAllFlashHang.push(`gemini:${model}:${apiKey}`);
              signal?.addEventListener(
                'abort',
                () => {
                  const e = new Error('attempt timed out');
                  e.name = 'AbortError';
                  reject(e);
                },
                { once: true }
              );
            }),
          callCustomChat: async ({ model }) => {
            traceAllFlashHang.push(`colab:${model}`);
            return {
              text: '{"ok":"colab_qwen4_fortress"}',
              rawText: '{"ok":"colab_qwen4_fortress"}',
              modelUsed: `Colab · ${model}`,
            };
          },
        },
      });

      assert.equal(resColab.modelUsed, 'Colab · qwen4:latest');
      assert.equal(resColab.response.text, '{"ok":"colab_qwen4_fortress"}');
      assert.deepEqual(traceAllFlashHang, [
        'gemini:gemini-4-helium:FLASH_HANG_1',
        'gemini:gemini-4-helium:FLASH_HANG_2',
        'gemini:gemini-3.8-flash:FLASH_HANG_1',
        'gemini:gemini-3.8-flash:FLASH_HANG_2',
        'colab:qwen4:latest',
      ]);
      assert.ok(
        !traceAllFlashHang.some((t) => t.includes('flash-lite')),
        'flash-lite is strictly forbidden'
      );

      // 3B: Full 4-stage timeout cascade: Hydrogen hangs (fast timeout) -> Helium K1/K2 hang ->
      // Flash Key #1/#2 hang -> Colab (qwen4:latest) rescues!
      resetGeminiKeyPoolStateForTests();
      const traceCascade: string[] = [];
      const resCascade = await generateContentWithKeyAndModelFailover({
        keyPool: ['CASCADE_K1', 'CASCADE_K2'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Test full 4-stage timeout cascade' as never,
        label: 'v5216_full_cascade_timeout',
        hydrogenFastFailoverMs: 60,
        geminiTimeoutMs: 70,
        retryWaitRangeMs: [5, 10],
        llmConfig: {
          provider: 'gemini_with_custom_fallback',
          customBaseUrl: 'http://127.0.0.1:59999',
          customModel: 'qwen4:latest',
          customApiKey: '',
          allowFlashFallback: true,
        },
        _testHooks: {
          generateGeminiContent: ({ apiKey, model }) =>
            new Promise(() => {
              traceCascade.push(`gemini:${model}:${apiKey}`);
              // Hang on every Gemini model & key
            }),
          callCustomChat: async ({ model }) => {
            traceCascade.push(`colab:${model}`);
            return {
              text: '{"ok":"cascade_colab"}',
              rawText: '{"ok":"cascade_colab"}',
              modelUsed: `Colab · ${model}`,
            };
          },
        },
      });

      assert.equal(resCascade.modelUsed, 'Colab · qwen4:latest');
      // v5.2.19: Both Hydrogen and Helium use fast timeout (55s/110s) when another Gemini model follows next!
      assert.deepEqual(traceCascade, [
        'gemini:gemini-4-hydrogen:CASCADE_K1',
        'gemini:gemini-4-helium:CASCADE_K1',
        'gemini:gemini-3.8-flash:CASCADE_K1',
        'gemini:gemini-3.8-flash:CASCADE_K2',
        'colab:qwen4:latest',
      ]);
      assert.ok(!traceCascade.some((t) => t.includes('flash-lite')), 'flash-lite is strictly forbidden');

      // 3C: allowFlashFallback: false -> Hydrogen & Helium keys hang -> Colab, 0 Flash calls!
      resetGeminiKeyPoolStateForTests();
      const traceNoFlash: string[] = [];
      const resNoFlash = await generateContentWithKeyAndModelFailover({
        keyPool: ['HYD_HANG_1', 'HYD_HANG_2'],
        requestedModel: 'gemini-4-hydrogen',
        contents: 'Test allowFlashFallback false timeout -> colab' as never,
        label: 'v5216_no_flash_timeout_colab',
        geminiTimeoutMs: 70,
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
              traceNoFlash.push(`gemini:${model}:${apiKey}`);
              // Hang forever
            }),
          callCustomChat: async ({ model }) => {
            traceNoFlash.push(`colab:${model}`);
            return {
              text: '{"ok":"colab_no_flash"}',
              rawText: '{"ok":"colab_no_flash"}',
              modelUsed: `Colab · ${model}`,
            };
          },
        },
      });

      assert.equal(resNoFlash.modelUsed, 'Colab · qwen4:latest');
      assert.deepEqual(traceNoFlash, [
        'gemini:gemini-4-hydrogen:HYD_HANG_1',
        'gemini:gemini-4-hydrogen:HYD_HANG_2',
        'gemini:gemini-4-helium:HYD_HANG_1',
        'gemini:gemini-4-helium:HYD_HANG_2',
        'colab:qwen4:latest',
      ]);
      assert.equal(
        traceNoFlash.some((t) => /flash/i.test(t)),
        false,
        'allowFlashFallback: false must NEVER invoke any Flash model on timeout'
      );

      passed += 1;
      console.log(
        'PASS [3/6]: All hanging Helium & gemini-3.8-flash keys fall back to Colab qwen4:latest & allowFlashFallback=false shield holds'
      );
    }

    // =========================================================================
    // 4. External `AbortController.abort()` Exits Immediately with `AbortError`
    // =========================================================================
    {
      resetGeminiKeyPoolStateForTests();
      const externalAbort = new AbortController();
      const traceAbort: string[] = [];
      let attemptSignalAborted = false;
      const t0 = Date.now();

      setTimeout(() => {
        externalAbort.abort();
      }, 40);

      await assert.rejects(
        () =>
          generateContentWithKeyAndModelFailover({
            keyPool: ['ABORT_KEY_1', 'ABORT_KEY_2'],
            requestedModel: 'gemini-3.8-flash',
            contents: 'Test external abort signal' as never,
            label: 'v5216_external_abort_test',
            geminiTimeoutMs: 5000, // Long timeout so only external abort can fire quickly
            signal: externalAbort.signal,
            llmConfig: {
              provider: 'gemini_with_custom_fallback',
              customBaseUrl: 'http://127.0.0.1:59999',
              customModel: 'qwen4:latest',
              customApiKey: '',
              allowFlashFallback: true,
            },
            _testHooks: {
              generateGeminiContent: ({ apiKey, model, signal }) =>
                new Promise(() => {
                  traceAbort.push(`gemini:${model}:${apiKey}`);
                  signal?.addEventListener(
                    'abort',
                    () => {
                      attemptSignalAborted = true;
                    },
                    { once: true }
                  );
                  // Intentionally does NOT reject on its own to prove Promise.race still exits immediately!
                }),
              callCustomChat: async ({ model }) => {
                traceAbort.push(`colab:${model}`);
                return { text: '', rawText: '', modelUsed: `Colab · ${model}` };
              },
            },
          }),
        (err: unknown) => {
          assert.ok(err instanceof Error, 'Rejected value must be an Error');
          assert.equal(err.name, 'AbortError', `Expected AbortError, got ${err.name}`);
          return true;
        }
      );

      const elapsedMs = Date.now() - t0;
      assert.equal(attemptSignalAborted, true, 'External abort must propagate to inner attempt AbortController');
      assert.deepEqual(
        traceAbort,
        ['gemini:gemini-3.8-flash:ABORT_KEY_1'],
        'External abort must NOT advance to Key #2 or Colab'
      );
      assert.ok(elapsedMs < 1500, `External abort took too long: ${elapsedMs}ms`);

      passed += 1;
      console.log(
        'PASS [4/6]: External AbortController.abort() exits immediately with AbortError without trying Key #2 or Colab'
      );
    }

    // =========================================================================
    // 5. Transparent Archive Start (`studioLogger.info`) & Cancel (`studioLogger.warn`) Wiring
    // =========================================================================
    {
      const isolatedLogsDir = path.join(tempRoot, 'logs');
      const testLogger = new StudioLogger({ logsDir: isolatedLogsDir, useColor: false });
      const infoEntry = testLogger.info(
        'POST /api/archive/items/clean-names',
        'Başladı (5 öğe · useLlm=true)'
      );
      const warnEntry = testLogger.warn(
        'POST /api/archive/items/clean-names',
        'Kullanıcı tarafından durduruldu'
      );
      assert.equal(infoEntry.level, 'info');
      assert.equal(infoEntry.category, 'POST /api/archive/items/clean-names');
      assert.match(infoEntry.message, /Başladı \(5 öğe · useLlm=true\)/);
      assert.equal(warnEntry.level, 'warn');
      assert.equal(warnEntry.tag, 'UYARI');
      assert.equal(warnEntry.message, 'Kullanıcı tarafından durduruldu');

      const logFileText = await fsp.readFile(testLogger.getTodayLogFilePath(), 'utf-8');
      assert.ok(logFileText.includes('[POST /api/archive/items/clean-names] Başladı (5 öğe · useLlm=true)'));
      assert.ok(logFileText.includes('[POST /api/archive/items/clean-names] Kullanıcı tarafından durduruldu'));

      // Verify server.ts endpoint wiring for all 3 archive endpoints
      const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      for (const route of [
        'POST /api/archive/items/clean-names',
        'POST /api/archive/items/deep-audit',
        'POST /api/media/auto-classify-intake',
      ]) {
        assert.ok(
          serverSrc.includes(`studioLogger.info(\n        '${route}'`) ||
            serverSrc.includes(`studioLogger.info(\r\n        '${route}'`),
          `Missing studioLogger.info start log for ${route}`
        );
        assert.ok(
          serverSrc.includes(`studioLogger.warn('${route}', 'Kullanıcı tarafından durduruldu')`),
          `Missing studioLogger.warn cancel log for ${route}`
        );
      }

      passed += 1;
      console.log(
        'PASS [5/6]: StudioLogger.info/warn & transparent start/cancel log wiring for all 3 archive endpoints verified'
      );
    }

    // =========================================================================
    // 6. Offline Usage Guide Invariants (`0 CDN`, `>= 9 <svg>`, `v4.8.2`, `(00:23)`, `v5.2.16`)
    // =========================================================================
    {
      const guidePath = path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
      assert.ok(fs.existsSync(guidePath), 'Offline usage guide HTML must exist');
      const html = await fsp.readFile(guidePath, 'utf-8');

      // 0 CDN / external script/stylesheet links
      assert.equal(
        /(?:src|href)\s*=\s*["']https?:\/\//i.test(html),
        false,
        'Offline usage guide must have 0 external CDN/http(s) script or stylesheet links'
      );
      const svgCount = (html.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Offline usage guide must keep >= 9 inline <svg> maps; found ${svgCount}`);
      assert.ok(html.includes('v4.8.2'), 'Offline usage guide must preserve v4.8.2');
      assert.ok(html.includes('(00:23)'), 'Offline usage guide must preserve (00:23)');
      assert.ok(html.includes('v5.2.16'), 'Offline usage guide must document v5.2.16');
      assert.ok(
        html.includes('DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SHORT_MS'),
        'Offline usage guide must document DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SHORT_MS'
      );
      assert.ok(
        html.includes('DEFAULT_GEMINI_ATTEMPT_TIMEOUT_LONG_MS'),
        'Offline usage guide must document DEFAULT_GEMINI_ATTEMPT_TIMEOUT_LONG_MS'
      );

      passed += 1;
      console.log(
        `PASS [6/6]: Offline usage guide invariants verified (0 CDN, ${svgCount} inline <svg>, v4.8.2, (00:23), v5.2.16)`
      );
    }

    console.log(`\nALL ${passed}/6 v5.2.16 CHECKS PASSED (0 live LLM calls, isolated in os.tmpdir())`);
  } finally {
    resetGeminiKeyPoolStateForTests();
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
