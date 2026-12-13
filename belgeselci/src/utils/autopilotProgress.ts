import type { AutopilotTaskId } from './workflowGuide';

export type AutopilotStepRunStatus = 'pending' | 'running' | 'done' | 'skipped' | 'partial';

export interface WeightedAutopilotStepInput {
  taskId: AutopilotTaskId;
  count: number;
  status: AutopilotStepRunStatus;
  /** Live 0..1 progress fraction for a currently running step */
  progressFraction?: number;
}

const TASK_BASE_WEIGHT: Record<AutopilotTaskId, number> = {
  prepare_omni_video_jobs: 6,
  fix_timing: 4,
  fetch_missing_stock: 14,
  fill_short_video_clips: 12,
  generate_missing_ai_images: 18,
  render_missing_animations: 16,
  generate_omni_videos: 20,
};

const TASK_PER_ITEM_WEIGHT: Record<AutopilotTaskId, number> = {
  prepare_omni_video_jobs: 1.5,
  fix_timing: 0.4,
  fetch_missing_stock: 5,
  fill_short_video_clips: 4,
  generate_missing_ai_images: 10,
  render_missing_animations: 8,
  generate_omni_videos: 14,
};

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

/**
 * Formats milliseconds as a live digital clock: "03:42" or "1:03:42".
 */
export function formatElapsedClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${pad2(mins)}:${pad2(secs)}`;
  }
  return `${pad2(mins)}:${pad2(secs)}`;
}

/**
 * Formats milliseconds into readable Turkish duration: "12 dk 18 sn", "45 sn", "1 sa 05 dk".
 */
export function formatTurkishDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) / 1000));
  if (totalSec < 60) {
    return `${totalSec} sn`;
  }
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours} sa ${pad2(mins)} dk` : `${hours} sa`;
  }
  return secs > 0 ? `${mins} dk ${secs} sn` : `${mins} dk`;
}

/**
 * Formats an estimated remaining duration in seconds into a concise Turkish ETA label.
 */
export function formatEtaLabel(etaSeconds: number | null | undefined): string {
  if (typeof etaSeconds !== 'number' || !Number.isFinite(etaSeconds) || etaSeconds < 0) {
    return 'Hesaplanıyor...';
  }
  const sec = Math.round(etaSeconds);
  if (sec <= 0) {
    return 'Tamamlanıyor...';
  }
  return `~${formatTurkishDuration(sec * 1000)} kaldı`;
}

/**
 * Updates an exponential moving average (EMA) of per-item processing duration in ms.
 */
export function updateEmaMs(
  prevEmaMs: number | null,
  sampleMs: number,
  alpha = 0.35
): number {
  const cleanSample = Math.max(200, Number.isFinite(sampleMs) ? sampleMs : 1000);
  if (prevEmaMs === null || !Number.isFinite(prevEmaMs) || prevEmaMs <= 0) {
    return cleanSample;
  }
  const safeAlpha = Math.max(0.05, Math.min(0.95, alpha));
  return prevEmaMs * (1 - safeAlpha) + cleanSample * safeAlpha;
}

/**
 * Estimates remaining seconds from an EMA per-item duration and remaining item count.
 */
export function estimateRemainingSecondsFromEma(
  emaMs: number | null,
  remainingItems: number
): number | null {
  if (remainingItems <= 0) return 0;
  if (emaMs === null || !Number.isFinite(emaMs) || emaMs <= 0) return null;
  return Math.max(1, Math.round((emaMs * remainingItems) / 1000));
}

/**
 * Maps a sub-phase's local progress (0..subTotal) into its dedicated slice of [0..1].
 * For example, in a 2-phase task (`1/2 Yerel Arşiv Küratörü`, `2/2 Stok & Vision Seçimi`):
 *   - Phase 1/2 (`subPhaseIndex = 1, totalSubPhases = 2`): 0..100% -> 0.00..0.50
 *   - Phase 2/2 (`subPhaseIndex = 2, totalSubPhases = 2`): 0..100% -> 0.50..1.00
 */
export function computeSubPhaseProgressFraction(
  subPhaseIndex: number,
  totalSubPhases: number,
  subCompleted: number,
  subTotal: number
): number {
  const safeTotalPhases = Math.max(1, Math.round(Number(totalSubPhases) || 1));
  const safePhaseIdx = Math.max(1, Math.min(safeTotalPhases, Math.round(Number(subPhaseIndex) || 1)));
  const sliceSpan = 1 / safeTotalPhases;
  const sliceStart = (safePhaseIdx - 1) * sliceSpan;
  const subRatio = subTotal > 0 ? clamp01(subCompleted / subTotal) : 0;
  return clamp01(sliceStart + subRatio * sliceSpan);
}

/**
 * Parses a phase label like "1/2 Yerel Arşiv Küratörü" or "2/2 Stok & Vision Seçimi"
 * into its 1-based sub-phase index and total sub-phases, or null if single-phase.
 */
export function parseSubPhaseFromLabel(
  phaseLabel: string | null | undefined
): { index: number; total: number } | null {
  const match = /^\s*(\d+)\s*\/\s*(\d+)\b/.exec(String(phaseLabel || ''));
  if (!match) return null;
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isFinite(index) || !Number.isFinite(total) || total <= 1 || index < 1 || index > total) {
    return null;
  }
  return { index, total };
}

/**
 * Clamps a progress fraction so it NEVER regresses below a previous high-water mark.
 */
export function clampMonotonicFraction(
  nextFraction: number,
  prevHighWaterFraction = 0
): number {
  return Math.max(clamp01(prevHighWaterFraction), clamp01(nextFraction));
}

/**
 * Computes a clean integer percentage (0..100) from completed/total counts or a stageProgress fraction.
 * When `stageProgress` (0..1) is provided (e.g. multi-sub-phase backend task), it takes precedence
 * so the percentage reflects the true combined phase slice instead of resetting to 0% on sub-phase 2/2.
 */
export function computeStepPercent(
  completed: number,
  total: number,
  stageProgress?: number
): number {
  if (typeof stageProgress === 'number' && Number.isFinite(stageProgress)) {
    return Math.round(clamp01(stageProgress) * 100);
  }
  if (total > 0) {
    const ratio = clamp01(completed / total);
    return Math.round(ratio * 100);
  }
  return 0;
}

/**
 * Resolves a backend progress snapshot into a monotonic 0..1 fraction and integer 0..100 percent,
 * ensuring 2-phase tasks (`1/2` -> 0..50%, `2/2` -> 50..100%) never jump backwards.
 */
export function resolveMonotonicBackendStepProgress(params: {
  phase?: string;
  completed: number;
  total: number;
  stageProgress?: number;
  prevFraction?: number;
}): { progressFraction: number; percent: number } {
  const parsedSub = parseSubPhaseFromLabel(params.phase);
  let rawFraction: number;
  if (typeof params.stageProgress === 'number' && Number.isFinite(params.stageProgress)) {
    rawFraction = clamp01(params.stageProgress);
  } else if (parsedSub) {
    rawFraction = computeSubPhaseProgressFraction(
      parsedSub.index,
      parsedSub.total,
      params.completed,
      params.total
    );
  } else if (params.total > 0) {
    rawFraction = clamp01(params.completed / params.total);
  } else {
    rawFraction = 0;
  }

  const monotonicFraction = clampMonotonicFraction(rawFraction, params.prevFraction ?? 0);
  return {
    progressFraction: monotonicFraction,
    percent: Math.round(monotonicFraction * 100),
  };
}

/**
 * Formats a live counter string for backend batch/scene tasks:
 * e.g. "Batch 2/4 · 9/17 sahne işlendi · %53" or "9/17 sahne işlendi · %53".
 */
export function formatBackendProgressCounter(params: {
  batchIndex?: number;
  totalBatches?: number;
  completed: number;
  total: number;
  stageProgress?: number;
}): string {
  const parts: string[] = [];
  if (
    typeof params.batchIndex === 'number' &&
    typeof params.totalBatches === 'number' &&
    params.totalBatches > 0
  ) {
    parts.push(`Batch ${params.batchIndex}/${params.totalBatches}`);
  }
  const pct = computeStepPercent(params.completed, params.total, params.stageProgress);
  if (params.total > 0) {
    parts.push(`${Math.min(params.completed, params.total)}/${params.total} sahne işlendi`);
  }
  parts.push(`%${pct}`);
  return parts.join(' · ');
}

/**
 * Formats a live counter string for per-scene frontend tasks:
 * e.g. "3 / 5 animasyon · %60" or "2 / 6 görsel · %33".
 */
export function formatPerSceneProgressCounter(
  completed: number,
  total: number,
  unit: 'animasyon' | 'görsel' | 'video'
): string {
  const safeTotal = Math.max(0, Math.round(total));
  const safeCompleted = Math.max(0, Math.min(safeTotal || Math.round(completed), Math.round(completed)));
  const pct = computeStepPercent(safeCompleted, safeTotal);
  return `${safeCompleted} / ${safeTotal} ${unit} · %${pct}`;
}

/**
 * Computes weighted overall autopilot progress (0..100%) across all queued tasks.
 */
export function computeWeightedOverallProgress(
  steps: WeightedAutopilotStepInput[],
  prevHighWaterPercent = 0
): { percent: number; completedSteps: number; totalSteps: number } {
  if (steps.length === 0) {
    return { percent: 100, completedSteps: 0, totalSteps: 0 };
  }

  let totalWeight = 0;
  let earnedWeight = 0;
  let completedSteps = 0;

  for (const step of steps) {
    const itemCount = Math.max(1, Number.isFinite(step.count) ? step.count : 1);
    const weight =
      (TASK_BASE_WEIGHT[step.taskId] ?? 10) +
      (TASK_PER_ITEM_WEIGHT[step.taskId] ?? 4) * itemCount;
    totalWeight += weight;

    if (step.status === 'done' || step.status === 'skipped' || step.status === 'partial') {
      earnedWeight += weight;
      completedSteps += 1;
    } else if (step.status === 'running') {
      const frac = Math.min(0.99, clamp01(step.progressFraction ?? 0));
      earnedWeight += weight * frac;
    }
  }

  if (totalWeight <= 0) {
    return { percent: 0, completedSteps, totalSteps: steps.length };
  }

  const allFinished = completedSteps === steps.length;
  const rawPct = Math.round((earnedWeight / totalWeight) * 100);
  const safeHighWater = Number.isFinite(prevHighWaterPercent)
    ? Math.max(0, Math.min(99, Math.round(prevHighWaterPercent)))
    : 0;
  const percent = allFinished ? 100 : Math.max(safeHighWater, Math.min(99, rawPct));
  return {
    percent,
    completedSteps,
    totalSteps: steps.length,
  };
}

/**
 * Strips decorative ASCII/Unicode box-drawing frames and noisy bot banners
 * (e.g. `┌─────────── SAHNE #17 (3/36): İlk Kez Kalabalıklaşma 🤖 OTOMATİK ───┐`)
 * into a crisp, single-line human-readable status string:
 * `Sahne #17 (3/36): İlk Kez Kalabalıklaşma`.
 */
export function cleanAutopilotStatusLine(raw: string | null | undefined): string {
  const input = String(raw || '').trim();
  if (!input) return '';
  const cleaned = input
    // Strip box-drawing & decorative horizontal/vertical border characters
    .replace(/[┌┐└┘─━│┃┬┴├┤┼═║╔╗╚╝╠╣╦╩╬▀▄█▌▐░▒▓]+/g, ' ')
    // Strip noisy bot automation suffixes like "🤖 OTOMATİK"
    .replace(/🤖\s*(?:OTOMAT[İI]K|AUTO(?:MATIC)?)?/giu, ' ')
    // Strip leading/trailing decorative ASCII dashes, equals, pipes, or bullets
    .replace(/^[\s\-–—=_|*~•·:]+/, '')
    .replace(/[\s\-–—=_|*~•·]+$/, '')
    // Normalize screaming uppercase "SAHNE" prefix to clean Title Case
    .replace(/\bSAHNE\b/g, 'Sahne')
    // Collapse whitespace & newlines into a single clean line
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || input;
}

export interface AiStudioBotStepOutcomeInput {
  finalStatus: 'done' | 'error' | 'stopped';
  finalError?: string | null;
  initialMissingCount: number;
  remainingMissingCount: number;
  producedCount: number;
  fallbackUsed?: boolean;
  jobReadyCount?: number | null;
  jobTotalCount?: number | null;
  jobMissingCount?: number | null;
}

export interface AiStudioBotStepOutcome {
  stepStatus: 'done' | 'partial';
  isPartialOrError: boolean;
  detail: string;
  produced: number;
  total: number;
  missing: number;
}

/**
 * Computes an honest Autopilot Step 2 (generate_missing_ai_images) outcome after
 * AIStudioBot exits and disk files are synchronized back into timeline state.
 * Never marks the step as green 'done' when missing AI images remain (> 0).
 */
export function evaluateAiStudioBotStepOutcome(
  input: AiStudioBotStepOutcomeInput
): AiStudioBotStepOutcome {
  const safeInitial = Math.max(0, Math.round(Number(input.initialMissingCount) || 0));
  const safeRemaining = Math.max(0, Math.round(Number(input.remainingMissingCount) || 0));
  const safeProduced = Math.max(0, Math.round(Number(input.producedCount) || 0));
  const jobMissing =
    typeof input.jobMissingCount === 'number' && Number.isFinite(input.jobMissingCount)
      ? Math.max(0, Math.round(input.jobMissingCount))
      : null;
  const jobTotal =
    typeof input.jobTotalCount === 'number' && Number.isFinite(input.jobTotalCount)
      ? Math.max(0, Math.round(input.jobTotalCount))
      : null;

  const missing = safeRemaining > 0 ? safeRemaining : jobMissing ?? 0;
  const total =
    jobTotal !== null && jobTotal >= Math.max(safeInitial, missing)
      ? jobTotal
      : Math.max(1, safeInitial, safeProduced + missing);
  const produced = Math.max(0, Math.min(total, total - missing));

  if (input.finalStatus === 'stopped') {
    const missingSuffix = missing > 0 ? ` · ${missing} görsel eksik` : '';
    return {
      stepStatus: 'partial',
      isPartialOrError: true,
      detail: `Kullanıcı durdurdu — ${produced}/${total} üretildi${missingSuffix} (korundu ve kaydedildi).`,
      produced,
      total,
      missing,
    };
  }

  if (missing > 0) {
    const errSuffix =
      input.finalStatus === 'error' && input.finalError ? ` — ${input.finalError}` : '';
    return {
      stepStatus: 'partial',
      isPartialOrError: true,
      detail: `${produced}/${total} üretildi · ${missing} görsel eksik (tekrar dene veya Gemini Web kontrol et)${errSuffix}`,
      produced,
      total,
      missing,
    };
  }

  if (input.finalStatus === 'error') {
    return {
      stepStatus: 'partial',
      isPartialOrError: true,
      detail: input.finalError || `AIStudioBot hata ile durdu (${produced}/${total} görsel korundu).`,
      produced,
      total,
      missing,
    };
  }

  const fallbackSuffix = input.fallbackUsed ? ' · Gemini Web yedeği kullanıldı' : '';
  return {
    stepStatus: 'done',
    isPartialOrError: false,
    detail: `AIStudioBot tamamlandı (${produced}/${total} görsel${fallbackSuffix}) ve zaman çizelgesine bağlandı.`,
    produced,
    total,
    missing: 0,
  };
}

export interface OmniVideoStepOutcomeInput {
  finalStatus: 'done' | 'error' | 'stopped';
  finalError?: string | null;
  quotaHit?: boolean;
  readyCount: number;
  totalCount: number;
  pendingCount: number;
}

export interface OmniVideoStepOutcome {
  stepStatus: 'done' | 'partial';
  isPartialOrError: boolean;
  isQuotaHit: boolean;
  detail: string;
  quotaBannerText: string | null;
}

/**
 * v4.9.0 Honest Quota Shield for Omni 1.2 Flash Video Autopilot Step:
 * NEVER marks the step as green 'done' when `quotaHit` is true or pending videos remain (> 0).
 */
export function evaluateOmniVideoStepOutcome(
  input: OmniVideoStepOutcomeInput
): OmniVideoStepOutcome {
  const total = Math.max(1, Math.round(Number(input.totalCount) || 0));
  const ready = Math.max(0, Math.min(total, Math.round(Number(input.readyCount) || 0)));
  const pending = Math.max(
    0,
    Math.max(Math.round(Number(input.pendingCount) || 0), total - ready)
  );
  const quotaDetected = Boolean(
    input.quotaHit ||
      (input.finalError && /KOTA_DOLDU|günlük.*kota|kota.*doldu|daily.*quota/i.test(input.finalError))
  );

  if (input.finalStatus === 'stopped') {
    return {
      stepStatus: 'partial',
      isPartialOrError: true,
      isQuotaHit: false,
      detail: `Durduruldu — ${ready}/${total} Omni AI videosu kaydedildi${pending > 0 ? ` (${pending} video bekliyor)` : ''}.`,
      quotaBannerText: null,
    };
  }

  if (quotaDetected) {
    const quotaText = `⏳ Günlük Omni kotası doldu (${ready}/${total} hazır, ${pending} video bekliyor — kota sıfırlanınca kaldığınız yerden güvenle devam edebilirsiniz).`;
    return {
      stepStatus: 'partial',
      isPartialOrError: true,
      isQuotaHit: true,
      detail: quotaText,
      quotaBannerText: quotaText,
    };
  }

  if (input.finalStatus === 'error' || pending > 0 || ready < total) {
    const fallbackMsg =
      pending > 0
        ? `⏳ Omni 1.2 Flash kısmi tamamlandı (${ready}/${total} hazır, ${pending} video bekliyor${input.finalError ? ` — ${input.finalError}` : ''}).`
        : input.finalError || `Omni 1.2 Flash hata ile durdu (${ready}/${total} video).`;
    return {
      stepStatus: 'partial',
      isPartialOrError: true,
      isQuotaHit: false,
      detail: fallbackMsg,
      quotaBannerText: null,
    };
  }

  return {
    stepStatus: 'done',
    isPartialOrError: false,
    isQuotaHit: false,
    detail: `${ready}/${total} altın sahne Omni 1.2 Flash (1080p) AI videosuna dönüştürüldü ve zaman çizelgesine bağlandı.`,
    quotaBannerText: null,
  };
}
