import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  autopilotCancelSet,
  buildGeminiModelFailoverChain,
  callOpenAiCompatibleChat,
  cancelAutopilotForSlug,
  clearAutopilotCancel,
  ContextLengthExceededError,
  curateLocalArchiveInBatches,
  FlashApprovalRequiredError,
  generateContentWithKeyAndModelFailover,
  isAutopilotCancelled,
  isContextLengthExceededError,
  isFlashApprovalRequiredError,
  registerAutopilotAbortController,
  resetGeminiKeyPoolStateForTests,
  unregisterAutopilotAbortController,
  type ArchiveCuratorSceneInput,
  type LocalLibraryRecord,
} from '../server.ts';

async function runTests() {
  resetGeminiKeyPoolStateForTests();

  // =========================================================================
  // 1. Strict Ban on Silent Flash Fallback (allowFlashFallback defaults to false)
  // =========================================================================
  {
    const defaultChain = buildGeminiModelFailoverChain('gemini-4-hydrogen');
    assert.deepEqual(defaultChain, ['gemini-4-hydrogen']);
    assert.equal(
      defaultChain.some((m) => /flash/i.test(m)),
      false,
      'Varsayılan failover zincirinde Flash modeli olmamalı'
    );

    const approvedChain = buildGeminiModelFailoverChain('gemini-4-hydrogen', {
      allowFlashFallback: true,
    });
    assert.ok(approvedChain.includes('gemini-3.1-flash-lite'));
    assert.ok(approvedChain.includes('gemini-3.8-flash'));

    // 1a. gemini_with_custom_fallback: Hydrogen fails (503) + Colab fails -> MUST throw FLASH_APPROVAL_REQUIRED without touching Flash!
    const triedModelsA: string[] = [];
    let colabCallsA = 0;
    await assert.rejects(
      async () => {
        await generateContentWithKeyAndModelFailover({
          keyPool: ['key-1', 'key-2'],
          requestedModel: 'gemini-4-hydrogen',
          contents: 'test prompt',
          label: 'test-no-flash-a',
          retryWaitRangeMs: [10, 20],
          llmConfig: {
            provider: 'gemini_with_custom_fallback',
            customBaseUrl: 'https://mock-colab.example',
            customModel: 'qwen4:latest',
            customApiKey: '',
          },
          _testHooks: {
            generateGeminiContent: async ({ model }) => {
              triedModelsA.push(model);
              const err = new Error('503 UNAVAILABLE') as Error & { status?: number };
              err.status = 503;
              throw err;
            },
            callCustomChat: async () => {
              colabCallsA += 1;
              throw new Error('Colab tüneli kapalı');
            },
          },
        });
      },
      (err: unknown) => {
        assert.equal(isFlashApprovalRequiredError(err), true);
        assert.equal((err as FlashApprovalRequiredError).code, 'FLASH_APPROVAL_REQUIRED');
        assert.equal((err as FlashApprovalRequiredError).status, 503);
        return true;
      }
    );
    assert.equal(colabCallsA, 1, 'Hydrogen başarısız olunca Colab denenmeli');
    assert.equal(
      triedModelsA.some((m) => /flash/i.test(m)),
      false,
      `allowFlashFallback: false iken ASLA Flash denenmemeli (denenenler: ${triedModelsA.join(', ')})`
    );

    // 1b. custom_with_gemini_fallback: Colab fails + Hydrogen fails (429) -> MUST throw FLASH_APPROVAL_REQUIRED without touching Flash!
    resetGeminiKeyPoolStateForTests();
    const triedModelsB: string[] = [];
    await assert.rejects(
      async () => {
        await generateContentWithKeyAndModelFailover({
          keyPool: ['key-1'],
          requestedModel: 'gemini-4-hydrogen',
          contents: 'test prompt',
          label: 'test-no-flash-b',
          retryWaitRangeMs: [10, 20],
          llmConfig: {
            provider: 'custom_with_gemini_fallback',
            customBaseUrl: 'https://mock-colab.example',
            customModel: 'qwen4:latest',
            customApiKey: '',
          },
          _testHooks: {
            generateGeminiContent: async ({ model }) => {
              triedModelsB.push(model);
              const err = new Error('429 RESOURCE_EXHAUSTED') as Error & { status?: number };
              err.status = 429;
              throw err;
            },
            callCustomChat: async () => {
              throw new Error('Colab erişilemedi');
            },
          },
        });
      },
      (err: unknown) => {
        assert.equal(isFlashApprovalRequiredError(err), true);
        assert.equal((err as FlashApprovalRequiredError).code, 'FLASH_APPROVAL_REQUIRED');
        assert.equal((err as FlashApprovalRequiredError).status, 503);
        return true;
      }
    );
    assert.equal(
      triedModelsB.some((m) => /flash/i.test(m)),
      false,
      'custom_with_gemini_fallback modunda da onaysız Flash denenmemeli'
    );

    // 1c. Explicit one-step approval (allowFlashFallback: true) -> allows falling back to flash-lite
    resetGeminiKeyPoolStateForTests();
    const triedModelsC: string[] = [];
    const approvedRes = await generateContentWithKeyAndModelFailover({
      keyPool: ['key-1'],
      requestedModel: 'gemini-4-hydrogen',
      contents: 'test prompt',
      label: 'test-approved-flash',
      retryWaitRangeMs: [10, 20],
      allowFlashFallback: true,
      llmConfig: {
        provider: 'gemini_with_custom_fallback',
        customBaseUrl: 'https://mock-colab.example',
        customModel: 'qwen4:latest',
        customApiKey: '',
      },
      _testHooks: {
        generateGeminiContent: async ({ model }) => {
          triedModelsC.push(model);
          if (model === 'gemini-4-hydrogen') {
            const err = new Error('503 UNAVAILABLE') as Error & { status?: number };
            err.status = 503;
            throw err;
          }
          return { text: '{"ok":true}' } as never;
        },
        callCustomChat: async () => {
          throw new Error('Colab kapalı');
        },
      },
    });
    assert.equal(approvedRes.modelUsed, 'gemini-3.1-flash-lite');
    assert.ok(triedModelsC.includes('gemini-3.1-flash-lite'));
    console.log('✓ Test 1 geçti: Onaysız Flash yasağı ve FLASH_APPROVAL_REQUIRED (HTTP 503) doğrulandı');
  }

  // =========================================================================
  // 2. Colab / Ollama HTTP 400 Context Length Detection (No false think=false retry)
  // =========================================================================
  {
    const originalFetch = globalThis.fetch;
    try {
      let fetchCalls = 0;
      globalThis.fetch = (async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({ error: 'the prompt is longer than the context length' }),
          {
            status: 400,
            headers: { 'content-type': 'application/json' },
          }
        );
      }) as typeof globalThis.fetch;

      await assert.rejects(
        async () => {
          await callOpenAiCompatibleChat({
            baseUrl: 'https://mock-ollama.example',
            model: 'qwen4:latest',
            userPrompt: 'very long prompt',
            label: 'test-context-400',
          });
        },
        (err: unknown) => {
          assert.equal(isContextLengthExceededError(err), true);
          assert.equal((err as ContextLengthExceededError).code, 'CONTEXT_LENGTH_EXCEEDED');
          assert.equal((err as ContextLengthExceededError).status, 400);
          return true;
        }
      );
      assert.equal(
        fetchCalls,
        1,
        'Context length HTTP 400 hatası think=false hatası sanılıp ikinci kez gönderilmemeli'
      );

      // Non-context-length 400 (think field unsupported) SHOULD still retry once without `think`
      let thinkRetryCalls = 0;
      const seenThinkFlags: Array<boolean | undefined> = [];
      globalThis.fetch = (async (_url, init) => {
        thinkRetryCalls += 1;
        const parsed = JSON.parse(String(init?.body || '{}')) as { think?: boolean };
        seenThinkFlags.push(parsed.think);
        if (thinkRetryCalls === 1) {
          return new Response(JSON.stringify({ error: 'invalid field: think' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          `${JSON.stringify({ message: { content: '[{"ok":true}]' }, done: true })}\n`,
          {
            status: 200,
            headers: { 'content-type': 'application/x-ndjson' },
          }
        );
      }) as typeof globalThis.fetch;

      const okRes = await callOpenAiCompatibleChat({
        baseUrl: 'https://mock-ollama.example',
        model: 'qwen4:latest',
        userPrompt: 'short prompt',
        expectJson: true,
        expectJsonArray: true,
        label: 'test-think-retry',
      });
      assert.equal(thinkRetryCalls, 2);
      assert.deepEqual(seenThinkFlags, [false, undefined]);
      assert.equal(okRes.text, '[{"ok":true}]');
    } finally {
      globalThis.fetch = originalFetch;
    }
    console.log('✓ Test 2 geçti: Ollama HTTP 400 context length tespiti ve think=false ayrımı doğrulandı');
  }

  // =========================================================================
  // 3. Curator Compact Payload (3 scenes × max 10 candidates) & Auto-Halve
  // =========================================================================
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'belgeselci-guardrail-test-'));
  try {
    const archiveItems: LocalLibraryRecord[] = [];
    for (let i = 1; i <= 14; i++) {
      const fpath = path.join(tmpDir, `item_${i}.jpg`);
      fs.writeFileSync(fpath, `fake-${i}`);
      archiveItems.push({
        id: `ml_item_${i}`,
        filePath: fpath,
        filename: `item_${i}.jpg`,
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        cleanName: `gobeklitepe_stone_${i}`,
        titleTr: `Göbeklitepe Taş Dikilitaş ${i}`,
        category: 'Arkeoloji',
        era: 'MÖ 9600',
        originGuess: 'real',
        tagsEn: ['gobeklitepe', 'limestone', 'pillars', 'neolithic', 'archaeology', 'extra1', 'extra2'],
        tagsTr: ['gobeklitepe', 'dikilitas', 'kireçtaşı', 'arkeoloji', 'neolitik', 'ekstra1'],
        descriptionTr: `Göbeklitepe arkeolojik alanında güneş altında duran devasa T-şekilli taş sütunlar ${'uzun açıklama metni '.repeat(18)}`,
        qualityDecision: 'keep',
      });
    }

    const longExcerpt = `Anadolu topraklarında on iki bin yıl önce yükselen bu taş anıtlar insanlık tarihini kökten değiştirdi. ${'Ayrıntılı belgesel anlatımı devam ediyor. '.repeat(15)}`;
    const makeScenes = (count: number): ArchiveCuratorSceneInput[] =>
      Array.from({ length: count }, (_, idx) => ({
        sceneId: `sc_${idx + 1}`,
        orderNumber: idx + 1,
        title: `Göbeklitepe Sahne ${idx + 1}`,
        era: 'MÖ 9600',
        matchedExcerpt: longExcerpt,
        mediaType: 'stock_image',
        mediaKind: 'image',
        queries: ['gobeklitepe limestone pillars'],
      }));

    // 3a. Verify default compact batching (3 scenes, <= 10 candidates, narration <= 280 chars, summary <= 140 chars)
    const promptBatchSizes: number[] = [];
    const seenPrompts: string[] = [];
    const compactRes = await curateLocalArchiveInBatches({
      scenes: makeScenes(4),
      archiveItems,
      usedArchiveIds: new Set<string>(),
      projectContext: 'Göbeklitepe Belgeseli',
      llmInvoker: async ({ contents }) => {
        const text = String(contents);
        seenPrompts.push(text);
        const sceneMatches = text.match(/=== SAHNE #(\d+)/g) || [];
        promptBatchSizes.push(sceneMatches.length);
        const rows = sceneMatches.map((m, idx) => {
          const ord = Number(m.replace(/\D+/g, ''));
          return {
            sceneId: `sc_${ord}`,
            orderNumber: ord,
            selectedId: `ml_item_${ord}`,
            score: 9,
            reason: `Uygun aday #${idx + 1}`,
          };
        });
        return { text: JSON.stringify(rows), modelUsed: 'Colab · qwen4:latest' };
      },
    });
    assert.deepEqual(promptBatchSizes, [3, 1], 'Varsayılan batch boyutu 3 olmalı (4 sahne → 3+1)');
    assert.equal(compactRes.cancelled, false);
    assert.equal(compactRes.decisions.size, 4);

    // Check candidate count <= 10 and text compaction limits
    const firstPrompt = seenPrompts[0];
    assert.ok(firstPrompt.includes('Adaylar (10):'), 'Aday sayısı en fazla 10 ile sınırlandırılmalı');
    const narrationLines = firstPrompt
      .split('\n')
      .filter((line) => line.startsWith('Anlatım: '));
    assert.equal(narrationLines.length, 3);
    for (const nl of narrationLines) {
      const content = nl.slice('Anlatım: '.length);
      assert.ok(content.length <= 280, `Anlatım metni 280 karakteri geçmemeli (bulunan: ${content.length})`);
    }
    const summaryMatches = Array.from(firstPrompt.matchAll(/özet="([^"]*)"/g));
    assert.ok(summaryMatches.length > 0);
    for (const sm of summaryMatches) {
      assert.ok(sm[1].length <= 140, `Aday özeti 140 karakteri geçmemeli (bulunan: ${sm[1].length})`);
    }

    // 3b. Auto-Halve on ContextLengthExceededError (3 scenes -> 2 + 1 -> succeeds with primary LLM, NO keyword fallback!)
    const halveCallCounts: number[] = [];
    const halveRes = await curateLocalArchiveInBatches({
      scenes: makeScenes(3),
      archiveItems,
      usedArchiveIds: new Set<string>(),
      projectContext: 'Göbeklitepe Belgeseli',
      llmInvoker: async ({ contents }) => {
        const text = String(contents);
        const sceneMatches = text.match(/=== SAHNE #(\d+)/g) || [];
        halveCallCounts.push(sceneMatches.length);
        if (sceneMatches.length > 2) {
          throw new ContextLengthExceededError('the prompt is longer than the context length');
        }
        const rows = sceneMatches.map((m) => {
          const ord = Number(m.replace(/\D+/g, ''));
          return {
            sceneId: `sc_${ord}`,
            orderNumber: ord,
            selectedId: `ml_item_${ord}`,
            score: 9,
            reason: 'Auto-halve sonrası eşleşti',
          };
        });
        return { text: JSON.stringify(rows), modelUsed: 'Colab · qwen4:latest' };
      },
    });
    assert.deepEqual(halveCallCounts, [3, 2, 1], 'Bağlam aşımında 3 sahnelik batch 2+1 olarak ikiye bölünmeli');
    assert.equal(halveRes.decisions.get('sc_1')?.selectedId, 'ml_item_1');
    assert.equal(halveRes.decisions.get('sc_2')?.selectedId, 'ml_item_2');
    assert.equal(halveRes.decisions.get('sc_3')?.selectedId, 'ml_item_3');
    assert.equal(halveRes.decisions.get('sc_1')?.fallbackToKeyword, undefined);

    // 3c. FlashApprovalRequiredError MUST propagate out of curator (never swallowed as keyword fallback!)
    await assert.rejects(
      async () => {
        await curateLocalArchiveInBatches({
          scenes: makeScenes(2),
          archiveItems,
          usedArchiveIds: new Set<string>(),
          llmInvoker: async () => {
            throw new FlashApprovalRequiredError();
          },
        });
      },
      (err: unknown) => isFlashApprovalRequiredError(err)
    );

    console.log('✓ Test 3 geçti: Kompakt küratör payload (3×10, 280/140 karakter) ve Auto-Halve doğrulandı');

    // =========================================================================
    // 4. Instant Backend Autopilot Cancel (autopilotCancelSet + AbortController)
    // =========================================================================
    const testSlug = 'test_cancel_project_slug';
    clearAutopilotCancel(testSlug);
    assert.equal(isAutopilotCancelled(testSlug), false);

    const ctrl = registerAutopilotAbortController(testSlug);
    assert.equal(ctrl.signal.aborted, false);

    let batchesInvoked = 0;
    const cancelRes = await curateLocalArchiveInBatches({
      scenes: makeScenes(6), // 2 batches of 3
      archiveItems,
      usedArchiveIds: new Set<string>(),
      isCancelled: () => isAutopilotCancelled(testSlug),
      signal: ctrl.signal,
      llmInvoker: async ({ contents }) => {
        batchesInvoked += 1;
        const text = String(contents);
        const sceneMatches = text.match(/=== SAHNE #(\d+)/g) || [];
        const rows = sceneMatches.map((m) => {
          const ord = Number(m.replace(/\D+/g, ''));
          return {
            sceneId: `sc_${ord}`,
            orderNumber: ord,
            selectedId: `ml_item_${ord}`,
            score: 9,
            reason: 'İptal öncesi tamamlandı',
          };
        });
        // Trigger cancel right during batch 1
        const { abortedCount } = cancelAutopilotForSlug(testSlug);
        assert.equal(abortedCount, 1);
        assert.equal(autopilotCancelSet.has(testSlug), true);
        assert.equal(ctrl.signal.aborted, true);
        return { text: JSON.stringify(rows), modelUsed: 'Colab · qwen4:latest' };
      },
    });
    unregisterAutopilotAbortController(testSlug, ctrl);

    assert.equal(batchesInvoked, 1, 'İptal sonrası 2. batch kesinlikle çalışmamalı');
    assert.equal(cancelRes.cancelled, true);
    assert.equal(cancelRes.decisions.size, 3, 'İptal öncesinde biten 1. batch kararları korunmalı');
    assert.equal(cancelRes.decisions.get('sc_1')?.selectedId, 'ml_item_1');

    // Fresh run clears cancel flag cleanly
    clearAutopilotCancel(testSlug);
    assert.equal(isAutopilotCancelled(testSlug), false);

    console.log('✓ Test 4 geçti: autopilotCancelSet + AbortController anında iptal ve kazanım koruma doğrulandı');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('\n🎉 TÜM LLM GUARDRAIL, AUTO-HALVE VE ANINDA İPTAL TESTLERİ BAŞARIYLA GEÇTİ!');
}

runTests().catch((err) => {
  console.error('❌ Test başarısız:', err);
  process.exit(1);
});
