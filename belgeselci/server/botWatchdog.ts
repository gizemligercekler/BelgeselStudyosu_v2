/**
 * Belgesel Stüdyosu v4.8.4 — Faz 2
 * AIStudioBot Donma / Sessizlik Watchdog Karar & Zamanlayıcı Modülü
 *
 * Saf, deterministik karar mantığı sayesinde hem canlı üretimde (varsayılan 5 dakika)
 * hem izole birim testlerinde (milisaniye eşiğiyle) kesin olarak doğrulanabilir.
 */

export const AISTUDIOBOT_STALL_TIMEOUT_MS = 5 * 60_000; // 5 dakika
export const AISTUDIOBOT_WATCHDOG_CHECK_INTERVAL_MS = 10_000; // 10 saniye
export const AISTUDIOBOT_STALL_ERROR_MESSAGE =
  'AIStudioBot 5 dakikadır yanıt vermedi (donma koruması devrede) — kaldığınız yerden güvenle devam edebilirsiniz.';

export interface BotStallEvaluationInput {
  status: string;
  lastActivityAt: number;
  now?: number;
  stallTimeoutMs?: number;
}

export interface BotStallEvaluationResult {
  stalled: boolean;
  silentMs: number;
  timeoutMs: number;
}

/**
 * Pure stall decision check:
 * - Only triggers when `status === 'running'`.
 * - Triggers when `now - lastActivityAt >= stallTimeoutMs`.
 */
export function evaluateBotStallState(
  input: BotStallEvaluationInput
): BotStallEvaluationResult {
  const timeoutMs =
    typeof input.stallTimeoutMs === 'number' &&
    Number.isFinite(input.stallTimeoutMs) &&
    input.stallTimeoutMs > 0
      ? Math.round(input.stallTimeoutMs)
      : AISTUDIOBOT_STALL_TIMEOUT_MS;

  const now =
    typeof input.now === 'number' && Number.isFinite(input.now)
      ? input.now
      : Date.now();

  const lastAt =
    typeof input.lastActivityAt === 'number' && Number.isFinite(input.lastActivityAt)
      ? input.lastActivityAt
      : now;

  const silentMs = Math.max(0, now - lastAt);
  const stalled = input.status === 'running' && silentMs >= timeoutMs;

  return { stalled, silentMs, timeoutMs };
}

export interface BotStallWatchdogParams {
  getStatus: () => string;
  getLastActivityAt: () => number;
  stallTimeoutMs?: number;
  checkIntervalMs?: number;
  nowFn?: () => number;
  onStall: (info: {
    silentMs: number;
    timeoutMs: number;
    message: string;
  }) => void | Promise<void>;
}

export interface BotStallWatchdogHandle {
  stop: () => void;
  checkNow: () => boolean;
}

/**
 * Starts a periodic stall watchdog that fires `onStall` at most once when the bot
 * stays in `running` state with zero stdout/stderr activity for `stallTimeoutMs`.
 */
export function createBotStallWatchdog(
  params: BotStallWatchdogParams
): BotStallWatchdogHandle {
  const stallTimeoutMs =
    typeof params.stallTimeoutMs === 'number' &&
    Number.isFinite(params.stallTimeoutMs) &&
    params.stallTimeoutMs > 0
      ? Math.round(params.stallTimeoutMs)
      : AISTUDIOBOT_STALL_TIMEOUT_MS;

  const defaultInterval = Math.min(
    AISTUDIOBOT_WATCHDOG_CHECK_INTERVAL_MS,
    Math.max(10, Math.floor(stallTimeoutMs / 4))
  );
  const checkIntervalMs =
    typeof params.checkIntervalMs === 'number' &&
    Number.isFinite(params.checkIntervalMs) &&
    params.checkIntervalMs > 0
      ? Math.round(params.checkIntervalMs)
      : defaultInterval;

  const nowFn = params.nowFn ?? (() => Date.now());
  let stopped = false;
  let triggered = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const stop = () => {
    stopped = true;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const checkNow = (): boolean => {
    if (stopped || triggered) return false;
    const status = params.getStatus();
    if (status === 'done' || status === 'error' || status === 'stopped' || status === 'idle') {
      stop();
      return false;
    }
    const evaluation = evaluateBotStallState({
      status,
      lastActivityAt: params.getLastActivityAt(),
      now: nowFn(),
      stallTimeoutMs,
    });
    if (!evaluation.stalled) {
      return false;
    }
    triggered = true;
    stop();
    void params.onStall({
      silentMs: evaluation.silentMs,
      timeoutMs: evaluation.timeoutMs,
      message: AISTUDIOBOT_STALL_ERROR_MESSAGE,
    });
    return true;
  };

  timer = setInterval(() => {
    checkNow();
  }, checkIntervalMs);
  // Prevent watchdog interval from keeping Node process alive unnecessarily
  if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref();
  }

  return { stop, checkNow };
}
