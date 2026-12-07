import {
  computeStepPercent,
  estimateRemainingSecondsFromEma,
  updateEmaMs,
} from './autopilotProgress';

export const DEFAULT_MOTION_RENDER_CONCURRENCY = 3;

export interface ParallelPoolItemOutcome<T, R> {
  index: number;
  item: T;
  status: 'fulfilled' | 'rejected' | 'cancelled';
  value?: R;
  error?: unknown;
}

export interface ParallelPoolProgress {
  completed: number;
  succeeded: number;
  failed: number;
  inFlight: number;
  total: number;
  percent: number;
  concurrency: number;
  wallClockEmaMsPerItem: number | null;
  etaSeconds: number | null;
  lastCompletedLabel?: string;
  activeLabels: string[];
}

export interface RunParallelWorkerPoolOptions<T, R> {
  items: T[];
  concurrency?: number;
  getLabel?: (item: T, index: number) => string;
  worker: (item: T, index: number, signal: AbortSignal) => Promise<R>;
  /** Optional predicate checked before starting a new queued item */
  shouldStop?: () => boolean;
  /** External abort signal: immediately cancels queued items and aborts all active worker signals */
  abortSignal?: AbortSignal;
  /** Calls onCheckpoint every N completed items (default 5) */
  checkpointInterval?: number;
  /** Optional predicate to treat specific errors as fatal (stops remaining workers and rethrows) */
  isFatalError?: (err: unknown) => boolean;
  onItemComplete?: (
    outcome: ParallelPoolItemOutcome<T, R>,
    progress: ParallelPoolProgress
  ) => void;
  onProgress?: (progress: ParallelPoolProgress) => void;
  onCheckpoint?: (completedCount: number) => Promise<void> | void;
}

export interface ParallelWorkerPoolResult<T, R> {
  results: ParallelPoolItemOutcome<T, R>[];
  succeeded: number;
  failed: number;
  cancelled: boolean;
  fatalError?: unknown;
}

export function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = String((err as { name?: unknown }).name || '');
  return name === 'AbortError';
}

/**
 * Formats a parallel render progress counter label:
 * e.g. "12 / 44 · %27 · 3 paralel"
 */
export function formatParallelRenderCounter(
  completed: number,
  total: number,
  concurrency = DEFAULT_MOTION_RENDER_CONCURRENCY
): string {
  const safeTotal = Math.max(0, Math.round(total));
  const safeCompleted = Math.max(
    0,
    Math.min(safeTotal || Math.round(completed), Math.round(completed))
  );
  const pct = computeStepPercent(safeCompleted, safeTotal);
  const safeConc = Math.max(1, Math.round(concurrency));
  return `${safeCompleted} / ${safeTotal} · %${pct} · ${safeConc} paralel`;
}

/**
 * Runs async work across up to `concurrency` parallel workers (default 3) with:
 * - Immediate cancellation: aborting `abortSignal` drains the pending queue instantly
 *   and aborts every in-flight worker's dedicated AbortController.
 * - Wall-clock EMA ETA estimation reflecting real parallel throughput (not 3x inflated).
 * - Serialized periodic checkpoint callback every `checkpointInterval` completed items.
 */
export async function runParallelWorkerPool<T, R>(
  options: RunParallelWorkerPoolOptions<T, R>
): Promise<ParallelWorkerPoolResult<T, R>> {
  const {
    items,
    worker,
    getLabel,
    shouldStop,
    abortSignal,
    isFatalError,
    onItemComplete,
    onProgress,
    onCheckpoint,
  } = options;

  const total = items.length;
  if (total === 0) {
    return { results: [], succeeded: 0, failed: 0, cancelled: false };
  }

  const concurrency = Math.max(
    1,
    Math.min(total, Math.round(options.concurrency ?? DEFAULT_MOTION_RENDER_CONCURRENCY))
  );
  const checkpointInterval = Math.max(1, Math.round(options.checkpointInterval ?? 5));

  const results: Array<ParallelPoolItemOutcome<T, R> | undefined> = new Array(total);
  const activeControllers = new Set<AbortController>();
  const activeLabelMap = new Map<number, string>();

  let nextIndex = 0;
  let completed = 0;
  let succeeded = 0;
  let failed = 0;
  let cancelled = Boolean(abortSignal?.aborted || shouldStop?.());
  let fatalError: unknown = undefined;
  let hasFatalError = false;

  const poolStartWallMs = Date.now();
  let lastCompletionWallMs = poolStartWallMs;
  let wallClockEmaMsPerItem: number | null = null;
  let checkpointChain: Promise<void> = Promise.resolve();
  let lastCheckpointCompleted = 0;

  const abortAllInFlight = () => {
    nextIndex = total; // Immediately drain pending queue
    for (const ctrl of activeControllers) {
      if (!ctrl.signal.aborted) {
        try {
          ctrl.abort();
        } catch {
          // ignore
        }
      }
    }
  };

  const onParentAbort = () => {
    cancelled = true;
    abortAllInFlight();
  };

  if (abortSignal) {
    if (abortSignal.aborted) {
      onParentAbort();
    } else {
      abortSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const buildProgressSnapshot = (lastCompletedLabel?: string): ParallelPoolProgress => {
    const remaining = Math.max(0, total - completed);
    const pct = computeStepPercent(completed, total);
    const etaSeconds = estimateRemainingSecondsFromEma(wallClockEmaMsPerItem, remaining);
    return {
      completed,
      succeeded,
      failed,
      inFlight: activeLabelMap.size,
      total,
      percent: pct,
      concurrency,
      wallClockEmaMsPerItem,
      etaSeconds,
      ...(lastCompletedLabel ? { lastCompletedLabel } : {}),
      activeLabels: Array.from(activeLabelMap.values()),
    };
  };

  const scheduleCheckpoint = (completedSnapshot: number) => {
    if (!onCheckpoint) return;
    if (completedSnapshot - lastCheckpointCompleted < checkpointInterval) return;
    lastCheckpointCompleted = completedSnapshot;
    checkpointChain = checkpointChain
      .then(async () => {
        await onCheckpoint(completedSnapshot);
      })
      .catch(() => {
        // Non-fatal checkpoint error; final save still runs after pool settles
      });
  };

  const runWorkerLoop = async () => {
    while (true) {
      if (cancelled || hasFatalError || abortSignal?.aborted || shouldStop?.()) {
        if (shouldStop?.() && !hasFatalError) {
          cancelled = true;
          abortAllInFlight();
        }
        return;
      }

      const index = nextIndex;
      if (index >= total) return;
      nextIndex += 1;

      const item = items[index];
      const label = getLabel ? getLabel(item, index) : `#${index + 1}`;
      const itemCtrl = new AbortController();
      activeControllers.add(itemCtrl);
      activeLabelMap.set(index, label);

      onProgress?.(buildProgressSnapshot());

      let outcome: ParallelPoolItemOutcome<T, R>;
      try {
        const value = await worker(item, index, itemCtrl.signal);
        if (cancelled || abortSignal?.aborted) {
          // Work finished right as cancel landed: preserve fulfilled value so caller doesn't lose completed disk output!
          outcome = { index, item, status: 'fulfilled', value };
          succeeded += 1;
          completed += 1;
        } else {
          outcome = { index, item, status: 'fulfilled', value };
          succeeded += 1;
          completed += 1;
        }
      } catch (err) {
        if (isAbortLikeError(err) || cancelled || abortSignal?.aborted) {
          cancelled = true;
          abortAllInFlight();
          outcome = { index, item, status: 'cancelled', error: err };
        } else if (isFatalError?.(err)) {
          hasFatalError = true;
          fatalError = err;
          abortAllInFlight();
          outcome = { index, item, status: 'rejected', error: err };
        } else {
          failed += 1;
          completed += 1;
          outcome = { index, item, status: 'rejected', error: err };
        }
      } finally {
        activeControllers.delete(itemCtrl);
        activeLabelMap.delete(index);
      }

      results[index] = outcome;

      if (outcome.status === 'fulfilled' || outcome.status === 'rejected') {
        const nowWall = Date.now();
        if (completed <= concurrency) {
          // During initial wave ramp-up, average wall elapsed / completed gives stable parallel throughput
          wallClockEmaMsPerItem = Math.max(100, (nowWall - poolStartWallMs) / completed);
        } else {
          const wallDeltaMs = Math.max(100, nowWall - lastCompletionWallMs);
          wallClockEmaMsPerItem = updateEmaMs(wallClockEmaMsPerItem, wallDeltaMs, 0.32);
        }
        lastCompletionWallMs = nowWall;

        const snap = buildProgressSnapshot(label);
        onItemComplete?.(outcome, snap);
        onProgress?.(snap);

        if (!cancelled && !hasFatalError) {
          scheduleCheckpoint(completed);
        }
      }
    }
  };

  try {
    const workers: Array<Promise<void>> = [];
    for (let w = 0; w < concurrency; w++) {
      workers.push(runWorkerLoop());
    }
    await Promise.all(workers);
    await checkpointChain;
  } finally {
    if (abortSignal) {
      abortSignal.removeEventListener('abort', onParentAbort);
    }
  }

  const finalizedResults: ParallelPoolItemOutcome<T, R>[] = items.map((item, idx) => {
    const existing = results[idx];
    if (existing) return existing;
    return { index: idx, item, status: 'cancelled' };
  });

  return {
    results: finalizedResults,
    succeeded,
    failed,
    cancelled,
    ...(hasFatalError ? { fatalError } : {}),
  };
}
