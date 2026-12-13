import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GenerateContentResponse } from '@google/genai';
import {
  CUSTOM_HTML_MAX_CONCURRENCY,
  GEMINI_KEY_COOLDOWN_MS,
  resolveCustomHtmlConcurrency,
  runWithBoundedConcurrency,
} from '../server/customHtmlPool.ts';
import {
  AISTUDIOBOT_STALL_ERROR_MESSAGE,
  AISTUDIOBOT_STALL_TIMEOUT_MS,
  createBotStallWatchdog,
  evaluateBotStallState,
} from '../server/botWatchdog.ts';
import {
  generateContentWithKeyAndModelFailover,
  resetGeminiKeyPoolStateForTests,
} from '../server.ts';
import {
  clampPercent,
  cleanStatusLogLine,
  computeProgressPercent,
  dedupeStatusLines,
  estimateEtaSecondsFromEma,
  formatEtaTurkish,
  formatStepCounterLabel,
  updateEmaDurationMs,
} from '../src/utils/progressEta.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_DIR, '..');

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v484-phase2-'));
  let passed = 0;

  try {
    // =========================================================================
    // TEST 1: Pass 5 custom_html Concurrency Policy & Bounded Parallel Pool
    // =========================================================================
    {
      assert.equal(CUSTOM_HTML_MAX_CONCURRENCY, 3);
      assert.equal(GEMINI_KEY_COOLDOWN_MS, 60_000);

      // Gemini primary with 2+ keys -> Math.min(3, keyCount)
      assert.equal(
        resolveCustomHtmlConcurrency({ provider: 'gemini', availableGeminiKeyCount: 5 }),
        3
      );
      assert.equal(
        resolveCustomHtmlConcurrency({ provider: 'gemini', availableGeminiKeyCount: 3 }),
        3
      );
      assert.equal(
        resolveCustomHtmlConcurrency({ provider: 'gemini', availableGeminiKeyCount: 2 }),
        2
      );
      assert.equal(
        resolveCustomHtmlConcurrency({
          provider: 'gemini_with_custom_fallback',
          availableGeminiKeyCount: 3,
        }),
        3
      );

      // Single key or Colab/Ollama/local provider -> strictly 1 (VRAM protection)
      assert.equal(
        resolveCustomHtmlConcurrency({ provider: 'gemini', availableGeminiKeyCount: 1 }),
        1
      );
      assert.equal(
        resolveCustomHtmlConcurrency({ provider: 'gemini', availableGeminiKeyCount: 0 }),
        1
      );
      assert.equal(
        resolveCustomHtmlConcurrency({ provider: 'custom_openai', availableGeminiKeyCount: 4 }),
        1
      );
      assert.equal(
        resolveCustomHtmlConcurrency({
          provider: 'custom_with_gemini_fallback',
          availableGeminiKeyCount: 4,
        }),
        1
      );

      // Bounded parallel execution with out-of-order completion delays -> deterministic order
      const delays = [60, 10, 45, 15, 35, 5];
      let activeCount = 0;
      let peakActive = 0;
      const progressEvents: Array<{ completed: number; total: number; index: number }> = [];

      const outcomes = await runWithBoundedConcurrency(
        delays,
        3,
        async (delayMs, idx) => {
          activeCount += 1;
          peakActive = Math.max(peakActive, activeCount);
          await sleep(delayMs);
          activeCount -= 1;
          if (idx === 2) {
            throw new Error('Simule sahne hatasi');
          }
          return `scene-${idx}`;
        },
        {
          onItemComplete: (info) => {
            progressEvents.push({
              completed: info.completed,
              total: info.total,
              index: info.index,
            });
          },
        }
      );

      assert.ok(peakActive >= 2 && peakActive <= 3, `Beklenen peakActive 2..3, gelen: ${peakActive}`);
      assert.equal(outcomes.length, delays.length);
      assert.equal(progressEvents.length, delays.length);
      assert.deepEqual(
        progressEvents.map((e) => e.completed),
        [1, 2, 3, 4, 5, 6],
        'Canlı tamamlanan sayaç monoton artmalı'
      );

      // Verify exact deterministic ordering matching original scene indices
      for (let i = 0; i < delays.length; i++) {
        const outcome = outcomes[i];
        assert.equal(outcome.index, i);
        if (i === 2) {
          assert.equal(outcome.ok, false);
        } else {
          assert.equal(outcome.ok, true);
          if (outcome.ok) {
            assert.equal(outcome.value, `scene-${i}`);
          }
        }
      }
      passed += 1;
      console.log('✅ [1/6] custom_html havuz concurrency politikası & deterministik 3x paralel sıralama PASS');
    }

    // =========================================================================
    // TEST 2: 3x Parallel Pool + 60s 429 Cooldown + Colab Fallback (0 Flash)
    // =========================================================================
    {
      resetGeminiKeyPoolStateForTests();
      const mockKeys = ['mock-key-1', 'mock-key-2', 'mock-key-3'];
      const keyHitCounts = new Map<string, number>();
      const triedModels: string[] = [];
      let inFlightGemini = 0;
      let peakInFlightGemini = 0;

      const sceneJobs = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
      const t0 = Date.now();
      const poolRes = await runWithBoundedConcurrency(
        sceneJobs,
        resolveCustomHtmlConcurrency({
          provider: 'gemini_with_custom_fallback',
          availableGeminiKeyCount: mockKeys.length,
        }),
        async (sceneCode, idx, workerSlot) => {
          const r = await generateContentWithKeyAndModelFailover({
            keyPool: mockKeys,
            requestedModel: 'gemini-4-hydrogen',
            contents: `Build HTML for ${sceneCode}`,
            label: `pass5-test-${sceneCode}`,
            allowFlashFallback: false,
            prioritizeFirstKey: false,
            keyStartOffset: workerSlot,
            retryWaitRangeMs: [5, 10],
            llmConfig: {
              provider: 'gemini_with_custom_fallback',
              customBaseUrl: 'https://mock-colab.local',
              customModel: 'qwen4:latest',
              customApiKey: '',
            },
            _testHooks: {
              generateGeminiContent: async ({ apiKey, model }) => {
                triedModels.push(model);
                keyHitCounts.set(apiKey, (keyHitCounts.get(apiKey) || 0) + 1);
                inFlightGemini += 1;
                peakInFlightGemini = Math.max(peakInFlightGemini, inFlightGemini);
                await sleep(25);
                inFlightGemini -= 1;

                // Simulate Key-1 hitting 429 RESOURCE_EXHAUSTED -> 60s cooldown!
                if (apiKey === 'mock-key-1') {
                  const err = new Error('429 RESOURCE_EXHAUSTED quota exceeded') as Error & {
                    status?: number;
                  };
                  err.status = 429;
                  throw err;
                }
                return { text: `<html>${sceneCode}:${apiKey}</html>` } as unknown as GenerateContentResponse;
              },
              callCustomChat: async () => ({
                text: `<html>${sceneCode}:colab</html>`,
                rawText: `<html>${sceneCode}:colab</html>`,
                modelUsed: 'qwen4:latest',
              }),
            },
          });
          return { sceneCode, idx, text: String(r.response.text || ''), modelUsed: r.modelUsed };
        }
      );
      const elapsedMs = Date.now() - t0;

      // Key-1 hit 429 once and entered 60s cooldown; keys 2 & 3 continued in parallel without waiting 60s!
      assert.equal(keyHitCounts.get('mock-key-1'), 1, '429 alan anahtar 60sn soğumaya girip tekrar vurulmamalı');
      assert.ok((keyHitCounts.get('mock-key-2') || 0) >= 2, 'Diğer anahtar 2 çalışmaya devam etmeli');
      assert.ok((keyHitCounts.get('mock-key-3') || 0) >= 2, 'Diğer anahtar 3 çalışmaya devam etmeli');
      assert.ok(peakInFlightGemini >= 2, `Paralel akış bekleniyordu (peak=${peakInFlightGemini})`);
      assert.ok(elapsedMs < 3000, `60 sn bloklanmadan akmalıydı (geçen: ${elapsedMs}ms)`);
      assert.equal(
        triedModels.some((m) => /flash/i.test(m)),
        false,
        'allowFlashFallback: false iken Flash modeli asla denenmemeli'
      );

      // Verify exact deterministic output matching sceneJobs order
      for (let i = 0; i < sceneJobs.length; i++) {
        const out = poolRes[i];
        assert.equal(out.ok, true);
        if (out.ok) {
          assert.equal(out.value.sceneCode, sceneJobs[i]);
          assert.ok(out.value.text.includes(`<html>${sceneJobs[i]}:mock-key-`));
        }
      }

      // Now simulate ALL 3 keys hitting 429 -> must fall back ONLY to Colab (qwen4:latest), 0 Flash!
      resetGeminiKeyPoolStateForTests();
      const all429Models: string[] = [];
      let colabFallbackHits = 0;
      const fallbackRes = await generateContentWithKeyAndModelFailover({
        keyPool: mockKeys,
        requestedModel: 'gemini-4-hydrogen',
        contents: 'All keys exhausted scene',
        label: 'pass5-all-429',
        allowFlashFallback: false,
        retryWaitRangeMs: [5, 10],
        llmConfig: {
          provider: 'gemini_with_custom_fallback',
          customBaseUrl: 'https://mock-colab.local',
          customModel: 'qwen4:latest',
          customApiKey: '',
        },
        _testHooks: {
          generateGeminiContent: async ({ model }) => {
            all429Models.push(model);
            const err = new Error('429 RESOURCE_EXHAUSTED') as Error & { status?: number };
            err.status = 429;
            throw err;
          },
          callCustomChat: async () => {
            colabFallbackHits += 1;
            return {
              text: '<html>colab-qwen4-ok</html>',
              rawText: '<html>colab-qwen4-ok</html>',
              modelUsed: 'qwen4:latest',
            };
          },
        },
      });

      assert.equal(colabFallbackHits, 1, 'Tüm anahtarlar 429 olunca Colab yedeğine geçilmeli');
      assert.equal(String(fallbackRes.response.text || ''), '<html>colab-qwen4-ok</html>');
      assert.ok(fallbackRes.modelUsed.includes('qwen4:latest'));
      assert.equal(
        all429Models.some((m) => /flash/i.test(m)),
        false,
        'Tüm anahtarlar 429 iken bile Flash yedeğine geçilmemeli'
      );

      // Clean up shared cooldown state for subsequent tests
      resetGeminiKeyPoolStateForTests();
      passed += 1;
      console.log('✅ [2/6] 60sn 429 cooldown + diğer 2 anahtar paralel akış + Colab qwen4:latest (0 Flash) PASS');
    }

    // =========================================================================
    // TEST 3: progressEta.ts (Clamp, EMA ETA, TR Format, Counter, Log Cleaning)
    // =========================================================================
    {
      assert.equal(clampPercent(-15), 0);
      assert.equal(clampPercent(0), 0);
      assert.equal(clampPercent(42.6), 43);
      assert.equal(clampPercent(135), 100);
      assert.equal(clampPercent(Number.NaN), 0);

      assert.equal(computeProgressPercent(2, 5), 40);
      assert.equal(computeProgressPercent(12, 12), 100);
      assert.equal(computeProgressPercent(0, 0, 7), 7);

      // EMA progression & ETA formatting
      assert.equal(estimateEtaSecondsFromEma(null, 5), null);
      assert.equal(formatEtaTurkish(null), 'Hesaplanıyor...');
      assert.equal(formatEtaTurkish(0), 'Tamamlanıyor...');
      assert.equal(formatEtaTurkish(42), '~42 sn kaldı');
      assert.equal(formatEtaTurkish(95), '~1 dk 35 sn kaldı');
      assert.equal(formatEtaTurkish(120), '~2 dk kaldı');
      assert.equal(formatEtaTurkish(3900), '~1 sa 05 dk kaldı');

      const ema1 = updateEmaDurationMs(null, 10_000, 0.4);
      assert.equal(ema1, 10_000);
      const ema2 = updateEmaDurationMs(ema1, 20_000, 0.4);
      assert.equal(Math.round(ema2), 14_000);
      assert.equal(estimateEtaSecondsFromEma(ema2, 3), 42);
      assert.equal(estimateEtaSecondsFromEma(ema2, 0), 0);

      // Step counter labels
      assert.equal(
        formatStepCounterLabel('Pass 5', 4, 12, 'özel animasyon'),
        'Pass 5 · 4/12 özel animasyon'
      );
      assert.equal(formatStepCounterLabel('Onarım', 2, 5, 'aralık'), 'Onarım · 2/5 aralık');

      // Noisy log sanitization & deduplication
      const cleaned = cleanStatusLogLine(
        '\u001B[33m[/generate-scene-plan] ━━ [API] HTTP 200 OK - SAHNE #4 hazırlanıyor · · \u001B[0m'
      );
      assert.equal(cleaned, 'Sahne #4 hazırlanıyor');

      const deduped = dedupeStatusLines([
        '[AIStudioBot] Sahne #1 hazır',
        'Sahne #1 hazır',
        '',
        '   ',
        '[PLAN] Sahne #2 hazırlanıyor',
      ]);
      assert.deepEqual(deduped, ['Sahne #1 hazır', 'Sahne #2 hazırlanıyor']);

      passed += 1;
      console.log('✅ [3/6] progressEta.ts (clamp, EMA ETA, TR format, sayaç, log temizliği) PASS');
    }

    // =========================================================================
    // TEST 4: botWatchdog.ts (Pure Evaluation + Real Timer Stall & Healthy Runs)
    // =========================================================================
    {
      assert.equal(AISTUDIOBOT_STALL_TIMEOUT_MS, 5 * 60_000);
      assert.equal(
        AISTUDIOBOT_STALL_ERROR_MESSAGE,
        'AIStudioBot 5 dakikadır yanıt vermedi (donma koruması devrede) — kaldığınız yerden güvenle devam edebilirsiniz.'
      );

      // Pure evaluation tests
      const activeOk = evaluateBotStallState({
        status: 'running',
        lastActivityAt: 10_000,
        now: 10_000 + 4 * 60_000,
        stallTimeoutMs: AISTUDIOBOT_STALL_TIMEOUT_MS,
      });
      assert.equal(activeOk.stalled, false);

      const activeStalled = evaluateBotStallState({
        status: 'running',
        lastActivityAt: 10_000,
        now: 10_000 + 5 * 60_000,
        stallTimeoutMs: AISTUDIOBOT_STALL_TIMEOUT_MS,
      });
      assert.equal(activeStalled.stalled, true);

      const finishedNotStalled = evaluateBotStallState({
        status: 'done',
        lastActivityAt: 10_000,
        now: 10_000 + 10 * 60_000,
        stallTimeoutMs: AISTUDIOBOT_STALL_TIMEOUT_MS,
      });
      assert.equal(finishedNotStalled.stalled, false);

      // Live timer test A: Normal heartbeat activity -> 0 false triggers
      let falseTriggerCount = 0;
      let lastActivityHealthy = Date.now();
      const healthyWatchdog = createBotStallWatchdog({
        getStatus: () => 'running',
        getLastActivityAt: () => lastActivityHealthy,
        stallTimeoutMs: 70,
        checkIntervalMs: 15,
        onStall: () => {
          falseTriggerCount += 1;
        },
      });
      for (let i = 0; i < 5; i++) {
        await sleep(25);
        lastActivityHealthy = Date.now();
      }
      healthyWatchdog.stop();
      assert.equal(falseTriggerCount, 0, 'Normal nabız akarken watchdog asla yanlış tetiklenmemeli');

      // Live timer test B: Silence beyond short stallTimeoutMs -> fires exactly once
      let stallTriggerCount = 0;
      let stallMsg = '';
      const silentSince = Date.now();
      const stallWatchdog = createBotStallWatchdog({
        getStatus: () => 'running',
        getLastActivityAt: () => silentSince,
        stallTimeoutMs: 60,
        checkIntervalMs: 15,
        onStall: (info) => {
          stallTriggerCount += 1;
          stallMsg = info.message;
        },
      });
      await sleep(140);
      stallWatchdog.stop();
      assert.equal(stallTriggerCount, 1, 'Donma durumunda watchdog tam 1 kez tetiklenmeli');
      assert.equal(stallMsg, AISTUDIOBOT_STALL_ERROR_MESSAGE);

      passed += 1;
      console.log('✅ [4/6] botWatchdog.ts (5 dk varsayılan, kısa eşik donma yakalama, 0 yanlış tetikleme) PASS');
    }

    // =========================================================================
    // TEST 5: AutopilotModal Gemini Web Selector, StandaloneTranscriber & bot.py Heartbeat
    // =========================================================================
    {
      const autopilotSrc = fs.readFileSync(
        path.join(BELGESELCI_DIR, 'src', 'components', 'AutopilotModal.tsx'),
        'utf-8'
      );
      assert.ok(
        autopilotSrc.includes("setSelectedImagePlatform('gemini')"),
        'AutopilotModal.tsx içinde Gemini Web (Doğrudan) seçimi bulunmalı'
      );
      assert.ok(
        autopilotSrc.includes('AI Studio (Oto Yedekli)') &&
          autopilotSrc.includes('Gemini Web (Doğrudan)'),
        'AutopilotModal.tsx sade Türkçe motor etiketlerini içermeli'
      );
      assert.equal(
        /imagePlatform:\s*['"]aistudio['"]/.test(autopilotSrc),
        false,
        "runProjectAiStudioBot çağrısında imagePlatform artık sabit 'aistudio' olmamalı"
      );
      assert.ok(
        autopilotSrc.includes('imagePlatform: chosenImagePlatform'),
        'Seçilen platform runProjectAiStudioBot çağrısına aktarılmalı'
      );

      const transcriberSrc = fs.readFileSync(
        path.join(BELGESELCI_DIR, 'src', 'components', 'StandaloneTranscriber.tsx'),
        'utf-8'
      );
      assert.ok(
        transcriberSrc.includes("from '../utils/progressEta'"),
        'StandaloneTranscriber.tsx progressEta.ts yardımcısını kullanmalı'
      );
      assert.ok(
        transcriberSrc.includes('getScenePlanProgress'),
        'StandaloneTranscriber.tsx canlı Pass 5 ilerleme bilgisini almalı'
      );

      const botPySrc = fs.readFileSync(
        path.join(REPO_ROOT, 'AIStudioBot', 'bot.py'),
        'utf-8'
      );
      assert.ok(
        botPySrc.includes('[AIStudioBot] ♥ Nabız'),
        'AIStudioBot/bot.py düzenli nabız satırı yazmalı'
      );

      passed += 1;
      console.log('✅ [5/6] AutopilotModal Gemini Web seçici + StandaloneTranscriber progressEta + bot.py nabız PASS');
    }

    // =========================================================================
    // TEST 6: Guide Guards (0 CDN, >=9 SVG, v4.8.4, v4.8.2, (00:23)) & Server Guards
    // =========================================================================
    {
      const guideHtml = fs.readFileSync(
        path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      const externalUrls = guideHtml.match(/https?:\/\//gi) || [];
      assert.equal(
        externalUrls.length,
        0,
        `Kılavuzda 0 harici/CDN URL olmalı, bulunan: ${externalUrls.length}`
      );
      const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Kılavuzda en az 9 inline <svg> olmalı, bulunan: ${svgCount}`);
      assert.ok(guideHtml.includes('v4.8.4'), 'Kılavuz v4.8.4 ibaresini korumalı');
      assert.ok(guideHtml.includes('v4.8.2'), 'Kılavuz v4.8.2 ibaresini korumalı');
      assert.ok(guideHtml.includes('(00:23)'), 'Kılavuz (00:23) ibaresini korumalı');
      assert.ok(
        guideHtml.includes('3x Paralel Özel Animasyon') &&
          guideHtml.includes('5 Dakika Donma Koruması') &&
          guideHtml.includes('Gemini Web (Doğrudan)'),
        'Kılavuz v4.8.4 Faz 2 yeniliklerini içermeli'
      );

      const serverSrc = fs.readFileSync(path.join(BELGESELCI_DIR, 'server.ts'), 'utf-8');
      assert.ok(
        serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
        "server.ts BRAND_INTRO_CACHE_VERSION = 'v4.8.2' sabitini korumalı"
      );
      assert.ok(
        serverSrc.includes('createBotStallWatchdog') &&
          serverSrc.includes('resolveCustomHtmlConcurrency') &&
          serverSrc.includes('runWithBoundedConcurrency'),
        'server.ts customHtmlPool ve botWatchdog modüllerini entegre etmeli'
      );

      // Verify temp workspace isolation works cleanly under os.tmpdir()
      const markerPath = path.join(tmpDir, 'phase2_check.json');
      fs.writeFileSync(markerPath, JSON.stringify({ ok: true, passed: 6 }), 'utf-8');
      assert.equal(fs.existsSync(markerPath), true);

      passed += 1;
      console.log(`✅ [6/6] Kılavuz (0 CDN, ${svgCount} inline SVG, v4.8.4/v4.8.2/(00:23)) & server.ts kalkanları PASS`);
    }

    console.log(`\n🎉 TÜM v4.8.4 FAZ 2 DOĞRULAMA TESTLERİ BAŞARILI (${passed}/6 PASS · 0 CANLI LLM ÇAĞRISI)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ v4.8.4 Faz 2 testi başarısız:', err);
  process.exit(1);
});
