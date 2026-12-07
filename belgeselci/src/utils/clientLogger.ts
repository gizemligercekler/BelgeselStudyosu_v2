export type ClientLogLevel = 'info' | 'warn' | 'error' | 'action';

export interface ClientLogPayload {
  level: ClientLogLevel;
  category: string;
  message: string;
  context?: Record<string, unknown>;
  stack?: string;
}

interface LocalLogRecord {
  time: string;
  level: ClientLogLevel;
  category: string;
  message: string;
  stack?: string;
}

const MAX_LOCAL_FALLBACK_LOGS = 30;
const DEDUP_WINDOW_MS = 2000;
const NETWORK_DEDUP_WINDOW_MS = 30_000;

let currentErrorCount = 0;
let isSendingClientLog = false;
let globalHandlersInitialized = false;
let serverReachable = true;
let lastNetworkErrorTs = 0;
const errorCountListeners = new Set<(count: number) => void>();
const serverReachableListeners = new Set<(reachable: boolean) => void>();
const localFallbackLogs: LocalLogRecord[] = [];
const recentErrorTimestamps = new Map<string, number>();

export function isServerReachable(): boolean {
  return serverReachable;
}

export function subscribeServerReachable(listener: (reachable: boolean) => void): () => void {
  serverReachableListeners.add(listener);
  return () => {
    serverReachableListeners.delete(listener);
  };
}

export function reportServerReachability(reachable: boolean): void {
  if (serverReachable === reachable) return;
  serverReachable = reachable;
  if (reachable) {
    lastNetworkErrorTs = 0;
  }
  for (const listener of serverReachableListeners) {
    try {
      listener(serverReachable);
    } catch {
      // ignore listener error
    }
  }
}

function formatTimeNow(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function notifyErrorCount(nextCount: number): void {
  const safe = Math.max(0, Math.round(Number(nextCount) || 0));
  if (safe === currentErrorCount) return;
  currentErrorCount = safe;
  for (const listener of errorCountListeners) {
    try {
      listener(currentErrorCount);
    } catch {
      // ignore listener error
    }
  }
}

export function getClientErrorCount(): number {
  return currentErrorCount;
}

export function subscribeErrorCount(listener: (count: number) => void): () => void {
  errorCountListeners.add(listener);
  return () => {
    errorCountListeners.delete(listener);
  };
}

function recordLocalFallback(payload: ClientLogPayload): void {
  localFallbackLogs.push({
    time: formatTimeNow(),
    level: payload.level,
    category: payload.category,
    message: payload.message,
    ...(payload.stack ? { stack: payload.stack } : {}),
  });
  if (localFallbackLogs.length > MAX_LOCAL_FALLBACK_LOGS) {
    localFallbackLogs.splice(0, localFallbackLogs.length - MAX_LOCAL_FALLBACK_LOGS);
  }
}

function sendClientLogSilently(payload: ClientLogPayload): void {
  recordLocalFallback(payload);

  if (payload.level === 'error') {
    notifyErrorCount(currentErrorCount + 1);
  }

  if (isSendingClientLog || !serverReachable) return;
  isSendingClientLog = true;

  try {
    void fetch('/api/client-log', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    })
      .then(async (res) => {
        reportServerReachability(true);
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as { errorCount?: number } | null;
        if (data && typeof data.errorCount === 'number' && Number.isFinite(data.errorCount)) {
          notifyErrorCount(data.errorCount);
        }
      })
      .catch(() => {
        // Silent by design: never cause recursive error loops
      })
      .finally(() => {
        isSendingClientLog = false;
      });
  } catch {
    isSendingClientLog = false;
  }
}

export function logAction(
  category: string,
  message: string,
  context?: Record<string, unknown>
): void {
  if (!message.trim()) return;
  sendClientLogSilently({
    level: 'action',
    category: category || 'UI',
    message,
    ...(context ? { context } : {}),
  });
}

export function logInfo(
  category: string,
  message: string,
  context?: Record<string, unknown>
): void {
  if (!message.trim()) return;
  sendClientLogSilently({
    level: 'info',
    category: category || 'UI',
    message,
    ...(context ? { context } : {}),
  });
}

export function logWarn(
  category: string,
  message: string,
  context?: Record<string, unknown>
): void {
  if (!message.trim()) return;
  sendClientLogSilently({
    level: 'warn',
    category: category || 'UI',
    message,
    ...(context ? { context } : {}),
  });
}

function extractStackFromUnknown(err: unknown): string | undefined {
  if (err instanceof Error) return err.stack || undefined;
  if (err && typeof err === 'object' && 'stack' in err && typeof (err as { stack?: unknown }).stack === 'string') {
    return (err as { stack: string }).stack;
  }
  return undefined;
}

export function logNetworkError(
  label: string,
  url: string,
  err: unknown,
  options?: { isBackgroundPoll?: boolean }
): void {
  reportServerReachability(false);
  const now = Date.now();
  if (now - lastNetworkErrorTs < NETWORK_DEDUP_WINDOW_MS) {
    return;
  }
  lastNetworkErrorTs = now;

  const cleanMessage = `Ağ bağlantısı kesildi (${label} · ${url})`;
  const stack = extractStackFromUnknown(err);
  // Background polling calls (render-status, aistudiobot-status, sfx/list, local-library/status, load-timeline)
  // are logged once per 30s as 'warn' so they never spam or inflate the red error badge when server is offline.
  sendClientLogSilently({
    level: options?.isBackgroundPoll ? 'warn' : 'error',
    category: 'API',
    message: cleanMessage,
    context: {
      endpoint: url,
      ...(options?.isBackgroundPoll ? { backgroundPoll: true } : {}),
    },
    ...(stack ? { stack } : {}),
  });
}

export function logError(
  category: string,
  message: string,
  errorOrContext?: unknown,
  extraContext?: Record<string, unknown>
): void {
  const cleanMessage = String(message || 'Bilinmeyen arayüz hatası').trim();
  const dedupKey = `${category}::${cleanMessage}`;
  const now = Date.now();
  const prevTs = recentErrorTimestamps.get(dedupKey) || 0;
  if (now - prevTs < DEDUP_WINDOW_MS) {
    return;
  }
  recentErrorTimestamps.set(dedupKey, now);
  if (recentErrorTimestamps.size > 40) {
    recentErrorTimestamps.clear();
  }

  let stack: string | undefined;
  let context: Record<string, unknown> | undefined = extraContext ? { ...extraContext } : undefined;

  if (errorOrContext instanceof Error) {
    stack = errorOrContext.stack;
  } else if (typeof errorOrContext === 'string') {
    stack = errorOrContext;
  } else if (errorOrContext && typeof errorOrContext === 'object' && !Array.isArray(errorOrContext)) {
    const obj = errorOrContext as Record<string, unknown>;
    stack = extractStackFromUnknown(obj);
    context = { ...obj, ...(context || {}) };
    if (context && 'stack' in context) {
      delete context.stack;
    }
  }

  sendClientLogSilently({
    level: 'error',
    category: category || 'UI',
    message: cleanMessage,
    ...(context ? { context } : {}),
    ...(stack ? { stack } : {}),
  });
}

export function initGlobalErrorHandlers(): void {
  if (globalHandlersInitialized || typeof window === 'undefined') return;
  globalHandlersInitialized = true;

  window.addEventListener('error', (event: ErrorEvent) => {
    const msg = event.message || event.error?.message || 'Yakalanmamış tarayıcı hatası';
    const locationInfo =
      event.filename && event.lineno
        ? `${event.filename}:${event.lineno}${event.colno ? `:${event.colno}` : ''}`
        : undefined;
    logError('window.error', msg, event.error, locationInfo ? { source: locationInfo } : undefined);
  });

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    if (reason && typeof reason === 'object' && (reason as { name?: string }).name === 'AbortError') {
      return;
    }
    const msg =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
          ? reason
          : 'Yakalanmamış Promise reddi (unhandledrejection)';
    logError('unhandledrejection', msg, reason);
  });
}

export async function syncServerErrorCount(): Promise<number> {
  try {
    const res = await fetch('/api/logs/recent?limit=1', { credentials: 'same-origin' });
    reportServerReachability(true);
    if (!res.ok) return currentErrorCount;
    const data = (await res.json().catch(() => null)) as { errorCount?: number } | null;
    if (data && typeof data.errorCount === 'number' && Number.isFinite(data.errorCount)) {
      notifyErrorCount(data.errorCount);
      return data.errorCount;
    }
  } catch {
    reportServerReachability(false);
  }
  return currentErrorCount;
}

export async function clearServerErrorBadge(): Promise<void> {
  notifyErrorCount(0);
  try {
    await fetch('/api/logs/clear', {
      method: 'POST',
      credentials: 'same-origin',
    });
  } catch {
    // ignore
  }
}

export async function fetchBugReportMarkdown(meta?: {
  projectSlug?: string;
  sceneCount?: number;
  activeView?: string;
  activeStep?: number;
}): Promise<string> {
  const params = new URLSearchParams({ format: 'markdown' });
  if (meta?.projectSlug?.trim()) params.set('projectSlug', meta.projectSlug.trim());
  if (typeof meta?.sceneCount === 'number' && Number.isFinite(meta.sceneCount)) {
    params.set('sceneCount', String(meta.sceneCount));
  }
  if (meta?.activeView) params.set('activeView', meta.activeView);
  if (typeof meta?.activeStep === 'number') params.set('activeStep', String(meta.activeStep));

  try {
    const res = await fetch(`/api/logs/recent?${params.toString()}`, {
      credentials: 'same-origin',
    });
    if (res.ok) {
      const text = await res.text();
      if (text.trim()) return text;
    }
  } catch {
    // fallback below
  }

  const lines = [
    '# 🐞 Belgesel Stüdyosu — Hata & İşlem Özeti (Yerel Yedek)',
    '',
    `- **Aktif Proje:** \`${meta?.projectSlug || '-'}\``,
    `- **Sahne Sayısı:** ${meta?.sceneCount ?? '-'}`,
    `- **Oturum Hata Sayısı:** ${currentErrorCount}`,
    '',
    '## 📋 Son Tarayıcı Olayları',
    '```text',
    ...localFallbackLogs.map(
      (l) => `${l.time} [${l.level.toUpperCase()}] [${l.category}] ${l.message}`
    ),
    '```',
  ];
  return lines.join('\n');
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to textarea fallback
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
