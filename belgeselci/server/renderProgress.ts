/**
 * v4.4-C: Honest 3-Phase Render Progress Telemetry Parser & Dynamic ETA Helpers
 *
 * Standard telemetry emitted by `render-engine/render_v2.py`:
 *   [PROGRESS] phase=<1|2|3> pct=<0..100> eta_sec=<int|-1> label="<Faz açıklaması>"
 */

export interface ParsedRenderProgressLine {
  phase: 1 | 2 | 3;
  pct: number;
  etaSec: number | null;
  label: string;
}

const PROGRESS_LINE_RE =
  /\[PROGRESS\]\s+phase=([123])\s+pct=(\d+(?:\.\d+)?)\s+eta_sec=(-?\d+(?:\.\d+)?)\s+label="([^"]*)"/;

/**
 * Parses a standard `[PROGRESS]` telemetry line from `render_v2.py`.
 * Returns null if the line is not a structured progress line.
 */
export function parseRenderProgressLine(rawLine: string): ParsedRenderProgressLine | null {
  const match = String(rawLine || '').match(PROGRESS_LINE_RE);
  if (!match) return null;

  const phaseNum = Number(match[1]);
  const phase: 1 | 2 | 3 = phaseNum === 3 ? 3 : phaseNum === 2 ? 2 : 1;

  const rawPct = Number(match[2]);
  const pct = Number.isFinite(rawPct)
    ? Math.max(0, Math.min(100, Math.round(rawPct * 10) / 10))
    : 0;

  const rawEta = Number(match[3]);
  const etaSec =
    Number.isFinite(rawEta) && rawEta >= 0 ? Math.max(0, Math.round(rawEta)) : null;

  const label = String(match[4] || '').trim();

  return { phase, pct, etaSec, label };
}

export function formatMmSs(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs} sa ${String(mins).padStart(2, '0')} dk`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface DynamicEtaDisplay {
  text: string;
  finishClock: string | null;
  finishTimestampMs: number | null;
  isStaleHeartbeat: boolean;
}

/**
 * Computes an honest dynamic ETA string.
 * - Finish clock is ALWAYS calculated as `new Date(nowMs + remainingSec * 1000)` so it NEVER shows a past time.
 * - If > 20s have passed since `lastLogAtMs`, returns `"Aktif aşama işleniyor · Geçen MM:SS"`.
 */
export function computeDynamicEtaDisplay(params: {
  etaSec: number | null | undefined;
  nowMs?: number;
  lastLogAtMs?: number | null;
  startedAtMs?: number | null;
  phase?: number | null;
}): DynamicEtaDisplay {
  const nowMs = typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) ? params.nowMs : Date.now();
  const startedAtMs =
    typeof params.startedAtMs === 'number' && Number.isFinite(params.startedAtMs)
      ? params.startedAtMs
      : nowMs;
  const elapsedSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const staleSec =
    typeof params.lastLogAtMs === 'number' && Number.isFinite(params.lastLogAtMs)
      ? Math.max(0, (nowMs - params.lastLogAtMs) / 1000)
      : 0;

  if (staleSec > 20) {
    return {
      text: `Aktif aşama işleniyor · Geçen ${formatMmSs(elapsedSec)}`,
      finishClock: null,
      finishTimestampMs: null,
      isStaleHeartbeat: true,
    };
  }

  if (typeof params.etaSec === 'number' && Number.isFinite(params.etaSec) && params.etaSec >= 0) {
    // Adjust slightly for elapsed seconds since last telemetry log, clamped to >= 1s while running
    const adjustedEtaSec = Math.max(
      params.etaSec === 0 ? 0 : 1,
      Math.round(params.etaSec - Math.min(params.etaSec, staleSec))
    );
    const finishTimestampMs = nowMs + adjustedEtaSec * 1000;
    const finishDate = new Date(finishTimestampMs);
    const hh = String(finishDate.getHours()).padStart(2, '0');
    const mm = String(finishDate.getMinutes()).padStart(2, '0');
    const finishClock = `${hh}:${mm}`;
    const remainingLabel = adjustedEtaSec <= 0 ? 'Tamamlanıyor...' : `~${formatMmSs(adjustedEtaSec)}`;
    return {
      text:
        adjustedEtaSec <= 0
          ? 'Son doğrulama yapılıyor...'
          : `Kalan: ${remainingLabel} · Tahmini bitiş ${finishClock}`,
      finishClock,
      finishTimestampMs,
      isStaleHeartbeat: false,
    };
  }

  return {
    text: `Süre hesaplanıyor · Geçen ${formatMmSs(elapsedSec)}`,
    finishClock: null,
    finishTimestampMs: null,
    isStaleHeartbeat: false,
  };
}
