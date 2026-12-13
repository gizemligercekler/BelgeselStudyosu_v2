/**
 * Belgesel Stüdyosu v4.8.4 — Faz 2
 * Pass 5 (`custom_html`) 3x Paralel Gemini Key Havuzu & Deterministik Sınırlı Eşzamanlılık Yardımcısı
 *
 * Kurallar:
 *  - Sağlayıcı Gemini aktifken (`gemini` veya `gemini_with_custom_fallback`) ve 2+ Gemini anahtarı
 *    mevcutken concurrency = Math.min(3, availableGeminiKeyCount).
 *  - Tek anahtar varsa veya Colab / Ollama / yerel sağlayıcı (`custom_openai`, `custom_with_gemini_fallback`)
 *    aktifse VRAM koruması için concurrency = 1.
 *  - Çıktı dizisi her zaman giriş sırasıyla %100 deterministik eşleşir (yarış durumu / mutasyon çakışması yok).
 *  - Ortak 429 soğuma süresi: GEMINI_KEY_COOLDOWN_MS = 60_000 (60 sn).
 */

export const CUSTOM_HTML_MAX_CONCURRENCY = 3;
export const GEMINI_KEY_COOLDOWN_MS = 60_000;

export type CustomHtmlPoolProvider =
  | 'gemini'
  | 'gemini_with_custom_fallback'
  | 'custom_openai'
  | 'custom_with_gemini_fallback'
  | string;

export interface ResolveCustomHtmlConcurrencyParams {
  provider?: CustomHtmlPoolProvider;
  availableGeminiKeyCount: number;
  maxConcurrency?: number;
}

/**
 * Determines safe Pass 5 `custom_html` worker pool concurrency.
 * - Colab / local OpenAI-compatible primary -> strictly 1 (VRAM protection)
 * - 0 or 1 Gemini API key -> strictly 1
 * - Gemini primary with 2+ keys -> Math.min(3, availableGeminiKeyCount)
 */
export function resolveCustomHtmlConcurrency(
  params: ResolveCustomHtmlConcurrencyParams
): number {
  const provider = String(params.provider || 'gemini').trim().toLowerCase();
  const isGeminiPrimary =
    provider === 'gemini' || provider === 'gemini_with_custom_fallback';
  if (!isGeminiPrimary) {
    return 1;
  }

  const keyCount = Number.isFinite(params.availableGeminiKeyCount)
    ? Math.max(0, Math.floor(params.availableGeminiKeyCount))
    : 0;
  if (keyCount < 2) {
    return 1;
  }

  const cap = Number.isFinite(params.maxConcurrency)
    ? Math.max(1, Math.floor(params.maxConcurrency!))
    : CUSTOM_HTML_MAX_CONCURRENCY;
  return Math.max(1, Math.min(cap, keyCount));
}

export type BoundedConcurrencyOutcome<R> =
  | { ok: true; index: number; value: R }
  | { ok: false; index: number; error: unknown };

export interface BoundedConcurrencyProgress<T, R> {
  index: number;
  completed: number;
  total: number;
  workerSlot: number;
  item: T;
  ok: boolean;
  value?: R;
  error?: unknown;
}

export interface BoundedConcurrencyOptions<T, R> {
  signal?: AbortSignal;
  onItemComplete?: (info: BoundedConcurrencyProgress<T, R>) => void;
}

/**
 * Runs an async worker over `items` with bounded parallelism while guaranteeing:
 *  - At most `concurrency` in-flight workers at any instant.
 *  - Deterministic result ordering matching `items[0..n-1]`.
 *  - Live per-item completion callback (`completed / total`).
 *  - Individual item errors are isolated (captured in outcome) so sibling workers finish cleanly.
 */
export async function runWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number, workerSlot: number) => Promise<R>,
  options?: BoundedConcurrencyOptions<T, R>
): Promise<Array<BoundedConcurrencyOutcome<R>>> {
  const total = items.length;
  if (total === 0) return [];

  const safeConcurrency = Math.max(
    1,
    Math.min(
      Number.isFinite(concurrency) ? Math.floor(concurrency) : 1,
      total
    )
  );

  const outcomes: Array<BoundedConcurrencyOutcome<R>> = new Array(total);
  let nextIndex = 0;
  let completed = 0;

  const runWorkerSlot = async (workerSlot: number): Promise<void> => {
    while (true) {
      if (options?.signal?.aborted) {
        return;
      }
      const currentIdx = nextIndex;
      if (currentIdx >= total) {
        return;
      }
      nextIndex += 1;
      const item = items[currentIdx];

      try {
        const value = await worker(item, currentIdx, workerSlot);
        outcomes[currentIdx] = { ok: true, index: currentIdx, value };
        completed += 1;
        options?.onItemComplete?.({
          index: currentIdx,
          completed,
          total,
          workerSlot,
          item,
          ok: true,
          value,
        });
      } catch (error) {
        outcomes[currentIdx] = { ok: false, index: currentIdx, error };
        completed += 1;
        options?.onItemComplete?.({
          index: currentIdx,
          completed,
          total,
          workerSlot,
          item,
          ok: false,
          error,
        });
      }
    }
  };

  const workers: Array<Promise<void>> = [];
  for (let slot = 0; slot < safeConcurrency; slot += 1) {
    workers.push(runWorkerSlot(slot));
  }
  await Promise.all(workers);

  return outcomes;
}
