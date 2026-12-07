/**
 * Cerrahi Paket B unit tests (100% isolated, zero touch to projects/ or media-library/):
 *  1. Parallel Worker Pool: concurrency=3 enforcement, wall-clock EMA ETA, periodic checkpoints
 *  2. Parallel Worker Pool: instant cancel drains pending queue & aborts all active worker signals
 *  3. Autopilot Status Line Cleaner: strips ASCII/Unicode box borders & bot tags cleanly
 *  4. Post-Plan Critical Auto-Repair Filter: includes real drift/overlap/giant scenes, excludes clone-only blocks
 */
import assert from 'node:assert/strict';
import {
  formatParallelRenderCounter,
  runParallelWorkerPool,
} from '../src/utils/parallelPool';
import { cleanAutopilotStatusLine } from '../src/utils/autopilotProgress';
import {
  findCriticalAutoRepairRanges,
  SyncAuditResponse,
} from '../src/services/editorApi';
import { GeneratedScenePlanItem, TranscriptSegment } from '../src/types/editor';

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function test1_ParallelPoolConcurrencyEmaAndCheckpoints(): Promise<void> {
  const items = Array.from({ length: 10 }, (_, i) => `scene_${i + 1}`);
  let currentInFlight = 0;
  let maxInFlight = 0;
  const checkpoints: number[] = [];
  const etaSamples: Array<number | null> = [];

  const res = await runParallelWorkerPool({
    items,
    concurrency: 3,
    checkpointInterval: 5,
    getLabel: (item) => item,
    worker: async (item, _idx, signal) => {
      currentInFlight += 1;
      if (currentInFlight > maxInFlight) maxInFlight = currentInFlight;
      await delay(55, signal);
      currentInFlight -= 1;
      return `rendered:${item}`;
    },
    onProgress: (p) => {
      if (p.completed > 0) {
        etaSamples.push(p.etaSeconds);
      }
    },
    onCheckpoint: (doneCount) => {
      checkpoints.push(doneCount);
    },
  });

  assert.equal(res.cancelled, false, 'Normal akış iptal olmamalı');
  assert.equal(res.succeeded, 10, 'Tüm 10 iş tamamlanmalı');
  assert.equal(res.failed, 0, 'Hata olmamalı');
  assert.equal(maxInFlight, 3, `Maksimum eşzamanlı worker tam 3 olmalı, gelen: ${maxInFlight}`);
  assert.ok(
    checkpoints.length >= 2 && checkpoints[0] === 5 && checkpoints[1] === 10,
    `Her 5 sahnede ara kayıt tetiklenmeli (5, 10), gelen: ${JSON.stringify(checkpoints)}`
  );
  assert.ok(
    etaSamples.some((e) => typeof e === 'number' && e > 0),
    'Çalışırken pozitif EMA ETA hesaplanmalı'
  );
  assert.equal(
    etaSamples[etaSamples.length - 1],
    0,
    'Son sahne bittiğinde ETA 0 olmalı'
  );

  const counter = formatParallelRenderCounter(12, 44, 3);
  assert.equal(counter, '12 / 44 · %27 · 3 paralel', 'Paralel sayaç formatı birebir uyumlu olmalı');

  console.log('✓ Test 1 geçti: 3 paralel worker havuzu + EMA ETA + 5 sahnede bir ara kayıt');
}

async function test2_ParallelPoolInstantCancel(): Promise<void> {
  const items = Array.from({ length: 12 }, (_, i) => `scene_${i + 1}`);
  const abortCtrl = new AbortController();
  let startedCount = 0;
  let abortedWorkerSignals = 0;

  const t0 = Date.now();
  const poolPromise = runParallelWorkerPool({
    items,
    concurrency: 3,
    abortSignal: abortCtrl.signal,
    worker: async (item, _idx, signal) => {
      startedCount += 1;
      signal.addEventListener('abort', () => {
        abortedWorkerSignals += 1;
      });
      await delay(1500, signal);
      return item;
    },
  });

  // Trigger cancel after 70ms while first 3 workers are in-flight
  await delay(70);
  abortCtrl.abort();

  const res = await poolPromise;
  const elapsedMs = Date.now() - t0;

  assert.equal(res.cancelled, true, 'Havuz iptal edildi olarak işaretlenmeli');
  assert.equal(startedCount, 3, `Kuyruk anında boşalmalı, sadece ilk 3 worker başlamış olmalı (gelen: ${startedCount})`);
  assert.equal(abortedWorkerSignals, 3, `Çalışan 3 worker AbortController sinyali almalı (gelen: ${abortedWorkerSignals})`);
  assert.ok(elapsedMs < 600, `İptal anında gerçekleşmeli (<600ms), geçen: ${elapsedMs}ms`);

  console.log(`✓ Test 2 geçti: Anında iptal (${elapsedMs}ms, 3 aktif worker sinyali, 9 bekleyen iş boşaltıldı)`);
}

function test3_CleanAutopilotStatusLine(): void {
  const raw = '┌─────────── SAHNE #17 (3/36): İlk Kez Kalabalıklaşma 🤖 OTOMATİK ───┐';
  const cleaned = cleanAutopilotStatusLine(raw);
  assert.equal(
    cleaned,
    'Sahne #17 (3/36): İlk Kez Kalabalıklaşma',
    `Beklenen temiz satır uyuşmadı: "${cleaned}"`
  );

  const raw2 = '║  ═══ SAHNE #04 (1/12): Göbeklitepe Taş Sütunları  🤖 OTOMATİK ═══  ║';
  assert.equal(
    cleanAutopilotStatusLine(raw2),
    'Sahne #04 (1/12): Göbeklitepe Taş Sütunları'
  );

  console.log('✓ Test 3 geçti: Otopilot ASCII kutu satırı temizliği');
}

function test4_CriticalAutoRepairExcludesCloneOnlyBlocks(): void {
  const segments: TranscriptSegment[] = [
    { startSec: 0, endSec: 12, text: 'Bozkırda ceylanlar koşuyordu.' },
    { startSec: 12, endSec: 24, text: 'Tapınak taşları dikildi.' },
    { startSec: 24, endSec: 36, text: 'Sütunlar kabartmalarla süslendi.' },
    { startSec: 36, endSec: 90, text: 'Çok uzun dev sahne metni burada devam ediyor.' },
  ];

  const scenes: GeneratedScenePlanItem[] = [
    {
      orderNumber: 1,
      startSec: 0,
      endSec: 12,
      durationSec: 12,
      title: 'Bozkırda Ceylanlar',
      era: 'M.Ö. 9600',
      imagePrompt: 'Anatolian steppe gazelles',
    },
    {
      orderNumber: 2,
      startSec: 12,
      endSec: 24,
      durationSec: 12,
      title: 'Tapınak Taşları — Geniş',
      era: 'M.Ö. 9600',
      imagePrompt: 'Limestone pillars at temple',
    },
    {
      orderNumber: 3,
      startSec: 24,
      endSec: 36,
      durationSec: 12,
      title: 'Tapınak Taşları — Detay',
      era: 'M.Ö. 9600',
      imagePrompt: 'Limestone pillars at temple',
    },
    {
      orderNumber: 4,
      startSec: 36,
      endSec: 90,
      durationSec: 54,
      title: 'Dev Sahne',
      era: 'M.Ö. 9600',
      imagePrompt: 'Huge long scene',
    },
  ];

  const auditCloneOnly: SyncAuditResponse = {
    ok: true,
    modelUsed: null,
    aiAuditPerformed: false,
    summary: {
      totalScenes: 4,
      okScenes: 2,
      warningScenes: 0,
      driftedScenes: 2,
      cloneBlockScenes: 2,
      mathIssueCount: 0,
      totalDurationSec: 90,
      coveredStartSec: 0,
      coveredEndSec: 90,
      totalChapters: 0,
      lockedChapters: 0,
      driftedChapters: 0,
      detectedSilenceAnchors: 0,
    },
    mathIssues: [],
    sceneAudits: [
      { orderNumber: 1, title: 'Bozkırda Ceylanlar', startSec: 0, endSec: 12, status: 'ok', severity: 'ok', reason: '' },
      {
        orderNumber: 2,
        title: 'Tapınak Taşları — Geniş',
        startSec: 12,
        endSec: 24,
        status: 'drifted',
        severity: 'error',
        issueCodes: ['clone_block'],
        reason: 'Metin benzerliği (klon)',
      },
      {
        orderNumber: 3,
        title: 'Tapınak Taşları — Detay',
        startSec: 24,
        endSec: 36,
        status: 'drifted',
        severity: 'error',
        issueCodes: ['clone_block'],
        reason: 'Metin benzerliği (klon)',
      },
      { orderNumber: 4, title: 'Dev Sahne', startSec: 36, endSec: 90, status: 'ok', severity: 'ok', reason: '' },
    ],
    chapterAudits: [],
  };

  // Scene #2 and #3 are clone-only -> MUST be excluded! Scene #4 is 54s (>43.75s giant) -> MUST be included!
  const ranges = findCriticalAutoRepairRanges(scenes, auditCloneOnly, segments, 25);
  assert.equal(ranges.length, 1, `Yalnızca gerçek kritik dev sahne (#4) seçilmeli, gelen: ${JSON.stringify(ranges)}`);
  assert.equal(ranges[0].firstOrderNumber, 4);
  assert.equal(ranges[0].lastOrderNumber, 4);

  // Also test genuine semantic_drift + math overlap
  const auditWithDriftAndOverlap: SyncAuditResponse = {
    ...auditCloneOnly,
    mathIssues: [
      {
        type: 'overlap',
        sceneOrderNumber: 1,
        atSec: 12,
        deltaSec: 2.5,
        message: 'Sahne #1 ve #2 zaman çakışması',
      },
    ],
  };
  const ranges2 = findCriticalAutoRepairRanges(scenes, auditWithDriftAndOverlap, segments, 25);
  assert.equal(ranges2.length, 2, 'Zaman çakışması (#1) ve dev sahne (#4) seçilmeli, klon (#2-#3) hariç tutulmalı');
  assert.equal(ranges2[0].firstOrderNumber, 1);
  assert.equal(ranges2[1].firstOrderNumber, 4);

  console.log('✓ Test 4 geçti: Plan sonrası otomatik kritik onarım filtresi (klon hariç, gerçek kayma/çakışma/dev dahil)');
}

async function main(): Promise<void> {
  await test1_ParallelPoolConcurrencyEmaAndCheckpoints();
  await test2_ParallelPoolInstantCancel();
  test3_CleanAutopilotStatusLine();
  test4_CriticalAutoRepairExcludesCloneOnlyBlocks();
  console.log('\nTÜM CERRAHİ PAKET B UNIT TESTLERİ BAŞARIYLA GEÇTİ!');
}

void main();
