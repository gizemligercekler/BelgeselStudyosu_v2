/**
 * Belgesel Stüdyosu v4.8.4 — Faz 2
 * Saf Canlı Yüzde, EMA Kalan Süre (ETA) ve İnsan Dostu Türkçe Durum Satırı Yardımcıları
 */

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

/**
 * Clamps any percentage value cleanly into integer [0, 100].
 */
export function clampPercent(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Computes a clamped [0, 100] integer percentage from completed / total counts.
 */
export function computeProgressPercent(
  completed: number,
  total: number,
  fallbackPercent = 0
): number {
  if (!Number.isFinite(total) || total <= 0) {
    return clampPercent(fallbackPercent);
  }
  const safeCompleted = Number.isFinite(completed) ? Math.max(0, completed) : 0;
  return clampPercent((safeCompleted / total) * 100);
}

/**
 * Updates an exponential moving average (EMA) of per-item duration in milliseconds.
 */
export function updateEmaDurationMs(
  prevEmaMs: number | null,
  sampleMs: number,
  alpha = 0.35
): number {
  const cleanSample = Math.max(200, Number.isFinite(sampleMs) ? sampleMs : 1000);
  if (prevEmaMs === null || !Number.isFinite(prevEmaMs) || prevEmaMs <= 0) {
    return cleanSample;
  }
  const safeAlpha = Math.max(0.05, Math.min(0.95, Number.isFinite(alpha) ? alpha : 0.35));
  return prevEmaMs * (1 - safeAlpha) + cleanSample * safeAlpha;
}

/**
 * Estimates remaining seconds from EMA duration per item and remaining item count.
 * Returns `null` before the first sample arrives (so UI shows "Hesaplanıyor...").
 */
export function estimateEtaSecondsFromEma(
  emaMs: number | null,
  remainingItems: number
): number | null {
  if (!Number.isFinite(remainingItems) || remainingItems <= 0) return 0;
  if (emaMs === null || !Number.isFinite(emaMs) || emaMs <= 0) return null;
  return Math.max(1, Math.round((emaMs * remainingItems) / 1000));
}

/**
 * Formats remaining seconds into a crisp, zero-jargon Turkish ETA label:
 * - null / invalid -> "Hesaplanıyor..."
 * - 0 -> "Tamamlanıyor..."
 * - 42 -> "~42 sn kaldı"
 * - 95 -> "~1 dk 35 sn kaldı"
 * - 3900 -> "~1 sa 05 dk kaldı"
 */
export function formatEtaTurkish(etaSeconds: number | null | undefined): string {
  if (typeof etaSeconds !== 'number' || !Number.isFinite(etaSeconds) || etaSeconds < 0) {
    return 'Hesaplanıyor...';
  }
  const totalSec = Math.round(etaSeconds);
  if (totalSec <= 0) {
    return 'Tamamlanıyor...';
  }
  if (totalSec < 60) {
    return `~${totalSec} sn kaldı`;
  }
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return mins > 0 ? `~${hours} sa ${pad2(mins)} dk kaldı` : `~${hours} sa kaldı`;
  }
  return secs > 0 ? `~${mins} dk ${secs} sn kaldı` : `~${mins} dk kaldı`;
}

/**
 * Formats a concise counter label such as:
 * - "Pass 5 · 4/12 özel animasyon"
 * - "Onarım · 2/5 aralık"
 */
export function formatStepCounterLabel(
  phaseLabel: string,
  completed: number,
  total: number,
  unitLabel: string
): string {
  const safeTotal = Math.max(0, Math.round(Number.isFinite(total) ? total : 0));
  const safeCompleted = Math.max(
    0,
    Math.min(safeTotal > 0 ? safeTotal : Math.round(completed), Math.round(Number.isFinite(completed) ? completed : 0))
  );
  const cleanPhase = String(phaseLabel || '').trim();
  const cleanUnit = String(unitLabel || '').trim();
  const ratio = `${safeCompleted}/${safeTotal}${cleanUnit ? ` ${cleanUnit}` : ''}`;
  return cleanPhase ? `${cleanPhase} · ${ratio}` : ratio;
}

/**
 * Cleans noisy technical/console log strings into a crisp, human-friendly single-line Turkish status.
 * Strips ANSI color codes, box-drawing borders, route prefixes (`[/generate-scene-plan]`, `[PLAN]`),
 * duplicate separators, and excessive whitespace.
 */
export function cleanStatusLogLine(raw: string | null | undefined): string {
  const input = String(raw || '').trim();
  if (!input) return '';

  const cleaned = input
    // Remove ANSI escape sequences
    .replace(/\u001B\[[0-9;?]*[ -/]*[@-~]/g, ' ')
    // Remove Unicode box-drawing / block border art
    .replace(/[┌┐└┘─━│┃┬┴├┤┼═║╔╗╚╝╠╣╦╩╬▀▄█▌▐░▒▓]+/g, ' ')
    // Remove technical bracketed route/module tags like [/generate-scene-plan], [PLAN], [API], [AIStudioBot], [Watchdog]
    .replace(/\[(?:\/?[a-z0-9_.:-]+|PLAN|API|LLM|DEBUG|INFO|WARN|ERROR|AIStudioBot|Otopilot|Watchdog)\]/gi, ' ')
    // Remove noisy bot automation suffixes
    .replace(/🤖\s*(?:OTOMAT[İI]K|AUTO(?:MATIC)?)?/giu, ' ')
    // Remove noisy HTTP/status boilerplate like "HTTP 200 OK -"
    .replace(/\bHTTP\s+\d{3}(?:\s+[A-Z]+)?\s*[-:·]?\s*/gi, ' ')
    // Normalize shouting SAHNE keyword
    .replace(/\bSAHNE\b/g, 'Sahne')
    // Collapse repeated punctuation separators (e.g. "· ·" or "---")
    .replace(/(?:\s*[·•|]\s*){2,}/g, ' · ')
    .replace(/[-_=]{3,}/g, ' ')
    // Trim leading/trailing decorative punctuation
    .replace(/^[\s\-–—=_|*~•·:]+/, '')
    .replace(/[\s\-–—=_|*~•·]+$/, '')
    // Collapse all whitespace/newlines
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned || input.replace(/\s+/g, ' ').trim();
}

/**
 * Cleans and deduplicates a list of status log lines, removing empty lines and consecutive duplicates.
 */
export function dedupeStatusLines(
  lines: readonly (string | null | undefined)[],
  maxLines = 6
): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const clean = cleanStatusLogLine(raw);
    if (!clean) continue;
    if (out.length > 0 && out[out.length - 1] === clean) continue;
    out.push(clean);
  }
  if (maxLines > 0 && out.length > maxLines) {
    return out.slice(-maxLines);
  }
  return out;
}
