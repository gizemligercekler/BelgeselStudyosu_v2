import {
  AmbienceStatusResponse,
  ArchiveCleanNamesResponse,
  ArchiveCopyPackResult,
  ArchiveDeduplicateResult,
  ArchiveDeleteResult,
  ArchiveDismissVisualPairResult,
  ArchiveExportAllProjectsResult,
  ArchiveExportApprovedResult,
  ArchiveListResponse,
  ArchiveManagedItem,
  ArchivePatchInput,
  ArchiveRenameInput,
  ArchiveRenameResponse,
  ArchiveReplaceFileResponse,
  ArchiveVisualDuplicateScanResponse,
  AtmosphereFxMode,
  BrandMusicTrackInfo,
  BrandPackagingConfig,
  CameraMotionType,
  ChapterTitleEntry,
  clampChapterSilenceThresholdSec,
  CulturalMotifId,
  CulturalMotifMeta,
  DeepArchiveAuditResponse,
  DialogueSubtitleEntry,
  DialogueSubtitleKind,
  EditorSettings,
  EraAnchorSheet,
  GeneratedScenePlanItem,
  KineticHighlightSelectionMap,
  KineticSubtitleMode,
  MotionThemeId,
  MotionThemePalette,
  PacingRadarReport,
  ProjectAnimationsFingerprintResponse,
  QualityAuditIssue,
  QualityAuditProgress,
  QualityAuditReport,
  QualityAuditScope,
  QualityAuditStateResponse,
  SceneMediaType,
  SceneMotionSpec,
  SceneVideoClip,
  AutoSfxPlanPreviewItem,
  SfxLibraryEntryItem,
  SfxLibraryFileItem,
  SfxLibraryStatusResponse,
  StockMediaCandidate,
  StockMediaKind,
  StockMediaSource,
  StudioDefaults,
  StudioFlowSettings,
  TimelineScene,
  TimingPlanEntry,
  TrailerPlan,
  TrailerRenderJobStatus,
  TranscriptSegment,
  UploadedImage,
  VideoEncoderMode,
  VisualMoodPreset,
} from '../types/editor';
import { sliceAudioIntoWavChunks } from '../utils/mediaUtils';
import { buildValidatedTimeline, isStaticSceneMediaType, round2 } from '../utils/timelineMath';
import { extractSelectiveSubtitlesOffline } from '../utils/selectiveSubtitleExtractor';
import type { ExportTimelinePayload } from '../utils/exportBundle';
import {
  logNetworkError,
  reportServerReachability,
  syncServerErrorCount,
} from '../utils/clientLogger';
import {
  clampPercent,
  cleanStatusLogLine,
  estimateEtaSecondsFromEma,
  updateEmaDurationMs,
} from '../utils/progressEta';

export interface ServerHealth {
  ok: boolean;
  hasServerGeminiKey: boolean;
  geminiConfigured?: boolean;
  geminiKeyCount?: number;
  hasDeepgramKey: boolean;
}

export interface TranscribeProgress {
  phase: 'decoding' | 'transcribing' | 'aligning';
  currentChunk: number;
  totalChunks: number;
  message: string;
}

export interface RetryNotice {
  secondsLeft: number;
  reason: string;
}

export interface ApiCallOptions {
  signal?: AbortSignal;
  onRetryWait?: (notice: RetryNotice | null) => void;
}

const DEEPGRAM_INTER_CHUNK_DELAY_MS = 600;
const DEEPGRAM_FALLBACK_RETRY_DELAYS_SEC = [5, 10, 15, 25, 35];
const GEMINI_ALIGN_RETRY_DELAYS_SEC = [8, 18, 30];

// In-memory resume cache keyed by file signature + deepgramModel
// so completed chunks are NEVER wasted if a later chunk pauses or is retried.
const completedChunksCache = new Map<string, Map<number, TranscriptSegment[]>>();

export function clearTranscriptionCache(): void {
  completedChunksCache.clear();
}

export interface CustomLlmTestResponse {
  ok: boolean;
  baseUrl?: string;
  models: string[];
  modelsEndpointUsed?: string;
  testedModel?: string;
  reply?: string;
  latencyMs?: number;
  error?: string;
}

export class LlmApiError extends Error {
  code?: string;
  status?: number;
  details?: string;
  partialResults?: unknown[];

  constructor(
    message: string,
    opts?: { code?: string; status?: number; details?: string; partialResults?: unknown[] }
  ) {
    super(message);
    this.name = 'LlmApiError';
    this.code = opts?.code;
    this.status = opts?.status;
    this.details = opts?.details;
    this.partialResults = opts?.partialResults;
  }
}

export function isFlashApprovalRequiredClientError(err: unknown): err is LlmApiError {
  if (!err) return false;
  return (err as { code?: string })?.code === 'FLASH_APPROVAL_REQUIRED';
}

export function formatActiveLlmEngineLabel(settings?: EditorSettings): string {
  const provider = String(settings?.llmProvider || 'gemini');
  const customModel = (settings?.customLlmModel || '').trim();
  const customUrl = (settings?.customLlmBaseUrl || '').trim();
  const geminiModel = (settings?.alignmentModel || 'gemini-4-helium').trim() || 'gemini-4-helium';
  const geminiDisplay = geminiModel.toLowerCase().includes('helium')
    ? 'Gemini 4 Helium'
    : geminiModel.toLowerCase().includes('hydrogen')
      ? 'Gemini 4 Hydrogen'
      : geminiModel;

  if (provider === 'custom_openai') {
    return customModel ? `Colab (${customModel})` : customUrl ? 'Colab · Özel Sunucu' : 'Colab';
  }
  if (provider === 'custom_with_gemini_fallback') {
    if (customModel) return `Colab (${customModel})`;
    if (customUrl) return 'Colab · Özel Sunucu';
    return geminiDisplay;
  }
  if (provider === 'gemini_with_custom_fallback') {
    return customModel ? `${geminiDisplay} / Colab (${customModel})` : `${geminiDisplay} / Colab`;
  }
  return geminiDisplay;
}

/**
 * v5.2.9 — Resolves whether `gemini-3.8-flash` fallback after Hydrogen is permitted.
 * Defaults to `true`; explicit `false` or SettingsModal `settings.allowFlashFallback === false`
 * strictly disables all Flash models.
 */
export function resolveAllowFlashFallback(
  explicit?: boolean,
  settings?: Pick<EditorSettings, 'allowFlashFallback'>,
  defaultValue = true
): boolean {
  if (typeof explicit === 'boolean') return explicit;
  if (typeof settings?.allowFlashFallback === 'boolean') return settings.allowFlashFallback;
  return defaultValue;
}

/**
 * Builds standard JSON request headers carrying Gemini API key override, selected Gemini model,
 * allowFlashFallback user preference, and Colab / OpenAI-compatible custom LLM routing settings.
 */
export function buildLlmJsonHeaders(
  settings: EditorSettings,
  options?: { allowFlashFallback?: boolean }
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (settings.customApiKey?.trim()) {
    headers['x-gemini-api-key'] = settings.customApiKey.trim();
  }
  if (settings.alignmentModel?.trim()) {
    headers['x-gemini-model'] = settings.alignmentModel.trim();
  }
  const provider = settings.llmProvider || 'gemini';
  headers['x-llm-provider'] = provider;
  if (settings.customLlmBaseUrl?.trim()) {
    headers['x-custom-llm-base-url'] = settings.customLlmBaseUrl.trim();
  }
  if (settings.customLlmModel?.trim()) {
    headers['x-custom-llm-model'] = settings.customLlmModel.trim();
  }
  if (settings.customLlmApiKey?.trim()) {
    headers['x-custom-llm-api-key'] = settings.customLlmApiKey.trim();
  }
  const effectiveAllowFlash = resolveAllowFlashFallback(
    options?.allowFlashFallback,
    settings,
    true
  );
  headers['x-allow-flash-fallback'] = effectiveAllowFlash ? 'true' : 'false';
  return headers;
}

export async function testCustomLlmConnection(params: {
  baseUrl: string;
  model?: string;
  apiKey?: string;
}): Promise<CustomLlmTestResponse> {
  const res = await fetch('/api/llm/test-custom', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      baseUrl: params.baseUrl.trim(),
      model: (params.model || '').trim(),
      apiKey: (params.apiKey || '').trim(),
    }),
  });
  const text = await res.text();
  try {
    const parsed = JSON.parse(text) as CustomLlmTestResponse;
    return {
      ok: Boolean(parsed.ok),
      baseUrl: parsed.baseUrl,
      models: Array.isArray(parsed.models) ? parsed.models : [],
      modelsEndpointUsed: parsed.modelsEndpointUsed,
      testedModel: parsed.testedModel,
      reply: parsed.reply,
      latencyMs: parsed.latencyMs,
      error: parsed.error,
    };
  } catch {
    return {
      ok: false,
      models: [],
      error: `Sunucu beklenmeyen yanıt döndürdü (HTTP ${res.status}).`,
    };
  }
}

export interface CheckColabResponse {
  ok: boolean;
  url: string;
  model?: string;
  models?: string[];
  latencyMs?: number;
  error?: string;
}

export async function checkColabHealth(params: {
  url: string;
  model?: string;
  apiKey?: string;
}): Promise<CheckColabResponse> {
  try {
    const res = await fetch('/api/llm/check-colab', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: (params.url || '').trim(),
        model: (params.model || '').trim(),
        apiKey: (params.apiKey || '').trim(),
      }),
    });
    const text = await res.text();
    const parsed = JSON.parse(text) as Partial<CheckColabResponse>;
    return {
      ok: Boolean(parsed.ok),
      url: String(parsed.url || params.url || '').trim(),
      ...(parsed.model ? { model: String(parsed.model) } : {}),
      models: Array.isArray(parsed.models) ? parsed.models : [],
      ...(typeof parsed.latencyMs === 'number' ? { latencyMs: parsed.latencyMs } : {}),
      ...(parsed.error ? { error: String(parsed.error) } : {}),
    };
  } catch {
    return {
      ok: false,
      url: (params.url || '').trim(),
      models: [],
      error: 'Stüdyo sunucusuyla Colab sağlık kontrolü yapılamadı.',
    };
  }
}

export async function fetchServerHealth(): Promise<ServerHealth> {
  try {
    const res = await fetch('/api/health', { credentials: 'same-origin' });
    reportServerReachability(true);
    if (!res.ok) {
      return {
        ok: false,
        hasServerGeminiKey: false,
        geminiConfigured: false,
        geminiKeyCount: 0,
        hasDeepgramKey: false,
      };
    }
    const text = await res.text();
    const parsed = JSON.parse(text) as Partial<ServerHealth>;
    const geminiConfigured = Boolean(parsed.geminiConfigured ?? parsed.hasServerGeminiKey);
    const geminiKeyCount =
      typeof parsed.geminiKeyCount === 'number' && Number.isFinite(parsed.geminiKeyCount)
        ? parsed.geminiKeyCount
        : geminiConfigured
          ? 1
          : 0;
    return {
      ok: Boolean(parsed.ok),
      hasServerGeminiKey: geminiConfigured,
      geminiConfigured,
      geminiKeyCount,
      hasDeepgramKey: Boolean(parsed.hasDeepgramKey),
    };
  } catch {
    reportServerReachability(false);
    return {
      ok: false,
      hasServerGeminiKey: false,
      geminiConfigured: false,
      geminiKeyCount: 0,
      hasDeepgramKey: false,
    };
  }
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('İşlem iptal edildi.', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('İşlem iptal edildi.', 'AbortError'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function countdownRetryWait(
  totalSeconds: number,
  reason: string,
  options?: ApiCallOptions
): Promise<void> {
  const secs = Math.max(1, Math.ceil(totalSeconds));
  for (let remaining = secs; remaining > 0; remaining--) {
    options?.onRetryWait?.({ secondsLeft: remaining, reason });
    await sleepWithAbort(1000, options?.signal);
  }
  options?.onRetryWait?.(null);
}

interface SingleAttemptResult<T> {
  ok: true;
  data: T;
}

interface SingleAttemptFail {
  ok: false;
  retryable: boolean;
  isQuotaOrBusy: boolean;
  retryAfterSec?: number;
  reason: string;
  errorMessage: string;
  code?: string;
  status?: number;
  details?: string;
  partialResults?: unknown[];
  usedInSceneNumber?: number;
}

const BACKGROUND_POLL_ENDPOINT_PATTERNS = [
  /\/render-status(?:$|\?)/,
  /\/motion-batch-status(?:$|\?)/,
  /\/api\/render\/active(?:$|\?)/,
  /\/aistudiobot-status(?:$|\?)/,
  /\/autopilot-progress(?:$|\?)/,
  /\/api\/sfx\/list(?:$|\?)/,
  /\/api\/sfx\/ambience-status(?:$|\?)/,
  /\/api\/sfx-library\/status(?:$|\?)/,
  /\/api\/local-library\/status(?:$|\?)/,
  /\/load-timeline(?:$|\?)/,
  /\/qa-audit(?:$|\?)/,
];

function isBackgroundPollUrl(url: string): boolean {
  return BACKGROUND_POLL_ENDPOINT_PATTERNS.some((re) => re.test(url));
}

async function runSingleFetch<T>(
  url: string,
  init: RequestInit,
  label: string,
  signal?: AbortSignal,
  options?: { isBackgroundPoll?: boolean }
): Promise<SingleAttemptResult<T> | SingleAttemptFail> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      credentials: 'same-origin',
      signal,
    });
    reportServerReachability(true);
  } catch (netErr) {
    if ((netErr as { name?: string })?.name === 'AbortError' || signal?.aborted) {
      throw new DOMException('İşlem kullanıcı tarafından iptal edildi.', 'AbortError');
    }
    const isBgPoll = options?.isBackgroundPoll ?? isBackgroundPollUrl(url);
    logNetworkError(label, url, netErr, { isBackgroundPoll: isBgPoll });
    return {
      ok: false,
      retryable: true,
      isQuotaOrBusy: false,
      reason: `Ağ bağlantısı kesildi (${label})`,
      errorMessage: `Stüdyo sunucusuna ulaşılamadı (${label}). studyoyu_baslat.bat penceresinin açık olduğundan emin olun.`,
    };
  }

  const rawText = await res.text();
  const looksLikeHtml = /^\s*<!doctype\s+html|^\s*<html/i.test(rawText);

  if (looksLikeHtml) {
    return {
      ok: false,
      retryable: true,
      isQuotaOrBusy: true,
      reason: 'Sunucu geçici olarak meşgul (HTML yanıtı)',
      errorMessage:
        'Sunucudan geçici olarak JSON yerine HTML yanıtı döndü. Birkaç saniye sonra tekrar deneyin.',
    };
  }

  let parsedBody: Record<string, unknown> | null = null;
  try {
    parsedBody = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
  } catch {
    parsedBody = null;
  }

  if (res.ok && parsedBody !== null) {
    return { ok: true, data: parsedBody as T };
  }

  const errCode =
    typeof parsedBody?.code === 'string'
      ? parsedBody.code
      : typeof parsedBody?.error === 'string' && /^[A-Z0-9_]{3,}$/.test(parsedBody.error)
        ? parsedBody.error
        : undefined;
  const errDetails = typeof parsedBody?.details === 'string' ? parsedBody.details : undefined;
  const partialResults = Array.isArray(parsedBody?.results) ? parsedBody.results : undefined;
  const rawUsedInScene = Number(parsedBody?.usedInSceneNumber);
  const usedInSceneNumber =
    Number.isFinite(rawUsedInScene) && rawUsedInScene > 0 ? Math.floor(rawUsedInScene) : undefined;
  const isFlashApprovalRequired = errCode === 'FLASH_APPROVAL_REQUIRED';

  const errMsg =
    (typeof parsedBody?.message === 'string' && parsedBody.message.trim()) ||
    (typeof parsedBody?.error === 'string' && parsedBody.error.trim()) ||
    `Sunucu hatası (${res.status})`;
  if (res.status >= 500 && !isFlashApprovalRequired) {
    void syncServerErrorCount();
  }
  const isQuotaOrBusy =
    !isFlashApprovalRequired &&
    (res.status === 408 ||
      res.status === 429 ||
      res.status === 502 ||
      res.status === 503 ||
      res.status === 504 ||
      parsedBody?.retryable === true);

  const rawRetryAfter = Number(parsedBody?.retryAfterSec);
  const retryAfterSec =
    Number.isFinite(rawRetryAfter) && rawRetryAfter > 0
      ? Math.ceil(rawRetryAfter)
      : undefined;

  const upstream = Number(parsedBody?.upstreamStatus || res.status);
  const reason = isFlashApprovalRequired
    ? 'Kullanıcı Flash onayı gerekiyor'
    : upstream === 408 || upstream === 499
      ? `Yükleme zaman aşımı (${upstream})`
      : upstream === 500 || upstream === 502 || upstream === 503 || upstream === 504
        ? `Sunucu geçici olarak yoğun (${upstream})`
        : 'Hız sınırına ulaşıldı (429)';

  return {
    ok: false,
    retryable: isQuotaOrBusy,
    isQuotaOrBusy,
    retryAfterSec,
    reason,
    errorMessage: errMsg,
    code: errCode,
    status: res.status,
    details: errDetails,
    partialResults,
    usedInSceneNumber,
  };
}

/**
 * Sends a Gemini alignment request with automatic Free Tier model failover
 * (gemini-4-hydrogen -> gemini-3.8-flash -> Colab qwen4:latest) and countdown retries.
 */
async function sendWithModelFailover<T>(
  url: string,
  modelChain: string[],
  startModelIndex: number,
  initForModel: (model: string) => RequestInit,
  label: string,
  options?: ApiCallOptions & { onModelSwitch?: (newModel: string) => void }
): Promise<{ data: T; usedModelIndex: number }> {
  let round = 0;
  let currentIdx = startModelIndex;
  let lastError = 'İstek başarısız oldu.';

  while (true) {
    for (let offset = 0; offset < modelChain.length; offset++) {
      const idx = (currentIdx + offset) % modelChain.length;
      const model = modelChain[idx];

      if (options?.signal?.aborted) {
        throw new DOMException('İşlem kullanıcı tarafından iptal edildi.', 'AbortError');
      }

      if (offset > 0) {
        options?.onModelSwitch?.(model);
      }

      const result = await runSingleFetch<T>(url, initForModel(model), `${label} · ${model}`, options?.signal);

      if (result.ok) {
        options?.onRetryWait?.(null);
        return { data: result.data, usedModelIndex: idx };
      }

      lastError = result.errorMessage;

      if (!result.retryable) {
        options?.onRetryWait?.(null);
        throw new Error(result.errorMessage);
      }

      if (result.isQuotaOrBusy && offset < modelChain.length - 1) {
        await sleepWithAbort(1500, options?.signal);
        continue;
      }

      if (!result.isQuotaOrBusy) {
        break;
      }
    }

    if (round < GEMINI_ALIGN_RETRY_DELAYS_SEC.length) {
      const waitSec = GEMINI_ALIGN_RETRY_DELAYS_SEC[round];
      round += 1;
      await countdownRetryWait(
        waitSec,
        `Gemini eşleştirme kotası/yoğunluğu (429/503) — yeniden deneme ${round}/${GEMINI_ALIGN_RETRY_DELAYS_SEC.length}`,
        options
      );
      continue;
    }

    options?.onRetryWait?.(null);
    throw new Error(
      `${lastError} (Tüm yedek Gemini modeller de denendi. Kısa süre bekleyip tekrar deneyebilir veya Ayarlar'dan kendi Gemini API anahtarınızı girebilirsiniz.)`
    );
  }
}

/**
 * Executes a single POST against an endpoint where the server already performs
 * round-robin multi-key rotation, 60s cooldown, and 3-model failover.
 * Eliminates the duplicate client-side model failover loop that caused cascading 429 storms.
 */
async function sendSingleServerManagedPost<T>(
  url: string,
  init: RequestInit,
  label: string,
  options?: ApiCallOptions
): Promise<T> {
  if (options?.signal?.aborted) {
    throw new DOMException('İşlem kullanıcı tarafından iptal edildi.', 'AbortError');
  }
  const result = await runSingleFetch<T>(url, init, label, options?.signal);
  options?.onRetryWait?.(null);
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
      partialResults: result.partialResults,
    });
  }
  return result.data;
}

/**
 * Slices the user's audio in browser into 5-minute (300s) 16kHz mono binary WAV chunks (~9.6 MB),
 * sends each chunk sequentially to Deepgram Pre-Recorded Audio API with 1s polite pacing,
 * automatic 429 retry-after countdown, and per-chunk resume cache.
 */
export async function transcribeAudioInChunks(
  audioFile: File,
  settings: EditorSettings,
  callbacks: {
    signal?: AbortSignal;
    onProgress?: (progress: TranscribeProgress) => void;
    onRetryWait?: (notice: RetryNotice | null) => void;
  }
): Promise<TranscriptSegment[]> {
  const chunks = await sliceAudioIntoWavChunks(audioFile, 180, (msg) => {
    callbacks.onProgress?.({
      phase: 'decoding',
      currentChunk: 0,
      totalChunks: 0,
      message: msg,
    });
  });

  const deepgramModel = settings.deepgramModel === 'nova-2' ? 'nova-2' : 'nova-3';

  const fileKey = `${audioFile.name}:${audioFile.size}:${audioFile.lastModified}:${deepgramModel}:180`;
  let fileCache = completedChunksCache.get(fileKey);
  if (!fileCache) {
    fileCache = new Map<number, TranscriptSegment[]>();
    completedChunksCache.set(fileKey, fileCache);
  }

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (callbacks.signal?.aborted) {
      throw new DOMException('Transkript işlemi iptal edildi.', 'AbortError');
    }

    // Reuse already-completed chunks so user never wastes credit or time on retry
    if (fileCache.has(chunk.chunkIndex)) {
      callbacks.onProgress?.({
        phase: 'transcribing',
        currentChunk: chunk.chunkIndex,
        totalChunks: chunk.totalChunks,
        message: `Deepgram (${deepgramModel}) ile transkript çıkarılıyor: Parça ${chunk.chunkIndex}/${chunk.totalChunks} (önbellekten)...`,
      });
      continue;
    }

    callbacks.onProgress?.({
      phase: 'transcribing',
      currentChunk: chunk.chunkIndex,
      totalChunks: chunk.totalChunks,
      message: `Deepgram (${deepgramModel}) ile transkript çıkarılıyor: Parça ${chunk.chunkIndex}/${chunk.totalChunks}...`,
    });

    const headers: Record<string, string> = {
      'Content-Type': 'audio/wav',
      'x-chunk-offset': String(chunk.offsetSec),
      'x-chunk-duration': String(chunk.durationSec),
      'x-deepgram-model': deepgramModel,
    };
    if (settings.deepgramApiKey.trim()) {
      headers['x-deepgram-api-key'] = settings.deepgramApiKey.trim();
    }

    let attempt = 0;
    let chunkData: { segments: TranscriptSegment[] } | null = null;

    while (true) {
      if (callbacks.signal?.aborted) {
        throw new DOMException('Transkript işlemi iptal edildi.', 'AbortError');
      }

      const wavCopy = new Uint8Array(chunk.wavBytes.byteLength);
      wavCopy.set(chunk.wavBytes);

      const result = await runSingleFetch<{ segments: TranscriptSegment[] }>(
        '/api/transcribe-chunk',
        {
          method: 'POST',
          headers,
          body: new Blob([wavCopy.buffer], { type: 'audio/wav' }),
        },
        `Parça ${chunk.chunkIndex}/${chunk.totalChunks}`,
        callbacks.signal
      );

      if (result.ok) {
        callbacks.onRetryWait?.(null);
        chunkData = result.data;
        break;
      }

      if (!result.retryable) {
        callbacks.onRetryWait?.(null);
        throw new Error(result.errorMessage);
      }

      if (attempt < DEEPGRAM_FALLBACK_RETRY_DELAYS_SEC.length) {
        const waitSec = result.retryAfterSec ?? DEEPGRAM_FALLBACK_RETRY_DELAYS_SEC[attempt];
        attempt += 1;
        await countdownRetryWait(
          waitSec,
          `Deepgram (${deepgramModel}) ${result.reason} — Parça ${chunk.chunkIndex}/${chunk.totalChunks} yeniden denenecek (${attempt}/${DEEPGRAM_FALLBACK_RETRY_DELAYS_SEC.length})`,
          {
            signal: callbacks.signal,
            onRetryWait: callbacks.onRetryWait,
          }
        );
        continue;
      }

      callbacks.onRetryWait?.(null);
      throw new Error(
        `${result.errorMessage} (Tamamlanan önceki parçalar önbellekte korundu; kısa bir süre sonra tekrar başlatırsanız Parça ${chunk.chunkIndex}/${chunk.totalChunks}'ten devam edecektir.)`
      );
    }

    // Backend already applies chunkOffsetSec to startSec & endSec; do not double-offset.
    const normalizedChunkSegments: TranscriptSegment[] = [];
    const chunkSegments = Array.isArray(chunkData?.segments) ? chunkData.segments : [];
    for (const seg of chunkSegments) {
      const startSec = round2(Math.max(0, Number(seg.startSec) || 0));
      const endSec = round2(Math.max(startSec + 0.05, Number(seg.endSec) || 0));
      const text = String(seg.text || '').trim();
      if (text && endSec > startSec) {
        const rawWords = Array.isArray(seg.words) ? seg.words : [];
        const normalizedWords = rawWords
          .map((w) => {
            const wordText = String(w?.word || w?.punctuated_word || '').trim();
            const punctuated = typeof w?.punctuated_word === 'string' ? w.punctuated_word.trim() : '';
            const wStart = Number(w?.start);
            const wEnd = Number(w?.end);
            if (!wordText || !Number.isFinite(wStart) || !Number.isFinite(wEnd)) return null;
            const safeStart = Number(Math.max(0, wStart).toFixed(3));
            const safeEnd = Number(Math.max(safeStart + 0.04, wEnd).toFixed(3));
            return {
              word: wordText,
              ...(punctuated ? { punctuated_word: punctuated } : {}),
              start: safeStart,
              end: safeEnd,
            };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);

        normalizedChunkSegments.push({
          startSec,
          endSec,
          text,
          ...(normalizedWords.length > 0 ? { words: normalizedWords } : {}),
        });
      }
    }

    fileCache.set(chunk.chunkIndex, normalizedChunkSegments);

    // Polite 1s delay between consecutive chunks
    if (i < chunks.length - 1) {
      await sleepWithAbort(DEEPGRAM_INTER_CHUNK_DELAY_MS, callbacks.signal);
    }
  }

  const allSegments: TranscriptSegment[] = [];
  for (let idx = 1; idx <= chunks.length; idx++) {
    const segs = fileCache.get(idx);
    if (segs) allSegments.push(...segs);
  }

  return allSegments.sort((a, b) => a.startSec - b.startSec);
}

export function buildAlignmentModelChain(
  preferredModel?: string,
  allowFlashFallback = true
): string[] {
  const primary = preferredModel?.trim() || 'gemini-4-helium';
  const order = allowFlashFallback
    ? [primary, 'gemini-4-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash']
    : [
        /flash/i.test(primary) ? 'gemini-4-helium' : primary,
        'gemini-4-helium',
        'gemini-4-hydrogen',
      ];
  return Array.from(new Set(order));
}

/**
 * Aligns sequentially numbered images against the full timestamped Turkish transcript.
 * Prioritizes gemini-4-hydrogen (Free Tier) for higher semantic accuracy and returns which model ran.
 */
export async function alignImagesWithTranscript(
  transcriptSegments: TranscriptSegment[],
  images: Array<Pick<UploadedImage, 'id' | 'orderNumber' | 'filename' | 'cleanTitle' | 'objectUrl'>>,
  totalAudioDuration: number,
  zoomSpeedPerSec: number,
  settings: EditorSettings,
  callbacks?: ApiCallOptions & { timingPlan?: TimingPlanEntry[] }
): Promise<{ scenes: TimelineScene[]; modelUsed: string }> {
  const effectiveAllowFlash = resolveAllowFlashFallback(undefined, settings, true);
  const modelChain = buildAlignmentModelChain(settings.alignmentModel, effectiveAllowFlash);

  const { data, usedModelIndex } = await sendWithModelFailover<{
    alignments: Array<{
      index?: number;
      startSec?: number;
      startSegIdx?: number;
      endSegIdx?: number;
      matchedExcerpt?: string;
      transcriptSnippet?: string;
    }>;
    modelUsed?: string;
  }>(
    '/api/align-images',
    modelChain,
    0,
    (modelName) => {
      const headers = buildLlmJsonHeaders(settings);
      return {
        method: 'POST',
        headers,
        body: JSON.stringify({
          transcriptSegments,
          images: images.map((img) => ({
            orderNumber: img.orderNumber,
            filename: img.filename,
            cleanTitle: img.cleanTitle,
          })),
          totalAudioDuration,
          model: modelName,
          timingPlan: callbacks?.timingPlan ?? [],
        }),
      };
    },
    'Görsel eşleştirme',
    callbacks
  );

  const scenes = buildValidatedTimeline(
    images,
    Array.isArray(data.alignments) ? data.alignments : [],
    totalAudioDuration,
    zoomSpeedPerSec,
    transcriptSegments
  );

  return {
    scenes,
    modelUsed: data.modelUsed || modelChain[usedModelIndex] || 'gemini-4-helium',
  };
}

export interface ScenePlanProgress {
  currentBlock: number;
  totalBlocks: number;
  completedBlocks?: number;
  percent?: number;
  etaSeconds?: number | null;
  startedAt?: number;
  modelUsed?: string;
  generatedCount: number;
  message: string;
  phaseLabel?: string;
  subCompleted?: number;
  subTotal?: number;
  subUnitLabel?: string;
  subItemLabel?: string;
}

export interface ScenePlanLiveProgressSnapshot {
  ok: boolean;
  active: boolean;
  jobId?: string;
  blockIndex?: number;
  totalBlocks?: number;
  phaseLabel?: string;
  completed?: number;
  total?: number;
  unitLabel?: string;
  currentItem?: string;
  concurrency?: number;
  message?: string;
  updatedAt?: number;
}

export async function getScenePlanProgress(
  planJobId: string
): Promise<ScenePlanLiveProgressSnapshot | null> {
  const cleanId = String(planJobId || '').trim();
  if (!cleanId) return null;
  try {
    const res = await fetch(
      `/api/scene-plan-progress?jobId=${encodeURIComponent(cleanId)}`,
      { method: 'GET' }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as ScenePlanLiveProgressSnapshot;
    return data && data.ok ? data : null;
  } catch {
    return null;
  }
}

const SCENE_PLAN_SINGLE_CALL_MAX_SEC = 720; // <= 12 minutes -> 1 single Hydrogen call
const SCENE_PLAN_BLOCK_SEC = 600; // 10-minute narrative blocks for longer documentaries
const SCENE_PLAN_INTER_BLOCK_DELAY_MS = 1500;

/**
 * Generates a full documentary scene timing plan + historically accurate 16:9 2K image prompts
 * using Gemini 4 Hydrogen (Free Tier), automatically splitting long transcripts into 10-minute
 * narrative blocks so ~100+ scene documentaries never truncate or lose timeline sync.
 */
export async function generateScenePlanWithHydrogen(
  transcriptSegments: TranscriptSegment[],
  totalDurationSec: number,
  settings: EditorSettings,
  options?: ApiCallOptions & {
    planJobId?: string;
    styleDirection?: string;
    targetTotalScenes?: number; // 0 = auto (Hydrogen decides based on transcript)
    maxSceneDurationSec?: number; // default 60s hard ceiling per image
    studioFlow?: StudioFlowSettings; // Optional v2 hybrid ratios & editorial rules
    onProgress?: (progress: ScenePlanProgress) => void;
    onPartialScenes?: (scenes: GeneratedScenePlanItem[]) => void;
  }
): Promise<{ scenes: GeneratedScenePlanItem[]; modelUsed: string }> {
  if (transcriptSegments.length === 0) {
    throw new Error('Sahne planı oluşturmak için önce transkript çıkarılmalı veya .SRT yüklenmelidir.');
  }

  const maxSec = Math.max(15, Math.min(180, Math.round(options?.maxSceneDurationSec ?? 60)));
  const maxSegEnd = transcriptSegments.reduce((m, s) => Math.max(m, s.endSec), 0);
  const effectiveTotal = round2(Math.max(2, totalDurationSec || maxSegEnd));

  // Adapt block window size for faster visual pacing (20s/30s caps generate more scenes per minute)
  const blockSec = maxSec <= 25 ? 300 : maxSec <= 35 ? 420 : SCENE_PLAN_BLOCK_SEC;
  const singleCallMaxSec = maxSec <= 25 ? 360 : maxSec <= 35 ? 480 : SCENE_PLAN_SINGLE_CALL_MAX_SEC;
  const mergeTailSec = Math.round(blockSec * 0.3);

  // Build strict zero-overlap, zero-gap segment-index blocks covering 0..M-1 and [0..effectiveTotal]
  const indexedAll = transcriptSegments.map((s, idx) => ({
    segIdx: idx,
    startSec: round2(Math.max(0, Number(s.startSec) || 0)),
    endSec: round2(Math.max(0.05, Number(s.endSec) || 0)),
    text: String(s.text || '').trim(),
  }));

  const windows: Array<{
    blockStartSegIdx: number;
    blockEndSegIdx: number;
    startSec: number;
    endSec: number;
    segments: Array<{ segIdx: number; startSec: number; endSec: number; text: string }>;
  }> = [];

  if (effectiveTotal <= singleCallMaxSec || indexedAll.length <= 2) {
    windows.push({
      blockStartSegIdx: 0,
      blockEndSegIdx: indexedAll.length - 1,
      startSec: 0,
      endSec: effectiveTotal,
      segments: indexedAll,
    });
  } else {
    let segCursor = 0;
    let timeCursor = 0;
    while (segCursor < indexedAll.length) {
      const remaining = effectiveTotal - timeCursor;
      if (remaining <= blockSec + mergeTailSec || segCursor >= indexedAll.length - 1) {
        windows.push({
          blockStartSegIdx: segCursor,
          blockEndSegIdx: indexedAll.length - 1,
          startSec: round2(timeCursor),
          endSec: effectiveTotal,
          segments: indexedAll.slice(segCursor),
        });
        break;
      }

      const targetEndSec = timeCursor + blockSec;
      let endIdx = segCursor;
      while (endIdx + 1 < indexedAll.length && indexedAll[endIdx + 1].startSec < targetEndSec) {
        endIdx += 1;
      }

      if (endIdx >= indexedAll.length - 1) {
        windows.push({
          blockStartSegIdx: segCursor,
          blockEndSegIdx: indexedAll.length - 1,
          startSec: round2(timeCursor),
          endSec: effectiveTotal,
          segments: indexedAll.slice(segCursor),
        });
        break;
      }

      const nextSegStart = indexedAll[endIdx + 1].startSec;
      const boundarySec = round2(
        Number.isFinite(nextSegStart) && nextSegStart > timeCursor + 1
          ? Math.min(effectiveTotal - 1, nextSegStart)
          : Math.min(effectiveTotal - 1, Math.max(timeCursor + 1, indexedAll[endIdx].endSec))
      );

      windows.push({
        blockStartSegIdx: segCursor,
        blockEndSegIdx: endIdx,
        startSec: round2(timeCursor),
        endSec: boundarySec,
        segments: indexedAll.slice(segCursor, endIdx + 1),
      });

      segCursor = endIdx + 1;
      timeCursor = boundarySec;
    }
  }

  // Extract overall documentary context (opening ~20 lines + mid + late sample) for era consistency
  const openingSnippet = transcriptSegments
    .slice(0, 18)
    .map((s) => s.text)
    .join(' ')
    .slice(0, 900);
  const midIdx = Math.floor(transcriptSegments.length / 2);
  const midSnippet =
    transcriptSegments.length > 25
      ? transcriptSegments
          .slice(midIdx, midIdx + 8)
          .map((s) => s.text)
          .join(' ')
          .slice(0, 450)
      : '';
  const documentaryContext = midSnippet
    ? `Açılış özeti: ${openingSnippet}\nOrta bölüm örneği: ${midSnippet}`
    : openingSnippet;

  // Server manages multi-key round-robin + 60s cooldown + 3-model failover in a single call
  const preferredModel = 'gemini-4-helium';
  const allScenes: GeneratedScenePlanItem[] = [];
  let lastModelUsed = preferredModel;
  const planStartedAt = Date.now();
  let avgBlockMs: number | null = null;

  for (let bIdx = 0; bIdx < windows.length; bIdx++) {
    if (options?.signal?.aborted) {
      throw new DOMException('Sahne planı oluşturma iptal edildi.', 'AbortError');
    }

    const win = windows[bIdx];
    const effectiveWindowSegs = win.segments;
    const windowDur = win.endSec - win.startSec;
    const targetForBlock =
      options?.targetTotalScenes && options.targetTotalScenes > 0
        ? Math.max(1, Math.round((options.targetTotalScenes * windowDur) / effectiveTotal))
        : 0;

    const prevScene = allScenes[allScenes.length - 1];
    const previousSceneSummary = prevScene
      ? `#${prevScene.orderNumber} "${prevScene.title}" (Dönem: ${prevScene.era}${prevScene.mediaType ? `, Tip: ${prevScene.mediaType}` : ''}) — ${prevScene.endSec.toFixed(1)}s'de bitti.`
      : '';
    const previousSceneWasStatic = prevScene ? isStaticSceneMediaType(prevScene.mediaType) : false;
    let previousConsecutiveStaticCount = 0;
    for (let k = allScenes.length - 1; k >= 0; k--) {
      if (isStaticSceneMediaType(allScenes[k].mediaType)) {
        previousConsecutiveStaticCount += 1;
      } else {
        break;
      }
    }

    const studioFlowPayload = options?.studioFlow
      ? {
          sceneRatios: options.studioFlow.sceneRatios,
          customHtmlRatioPct:
            typeof options.studioFlow.customHtmlRatioPct === 'number'
              ? options.studioFlow.customHtmlRatioPct
              : 20,
          enforceHookDynamicWindow: options.studioFlow.enforceHookDynamicWindow,
          hookDynamicWindowSec: options.studioFlow.hookDynamicWindowSec,
          maxStaticImageSec: options.studioFlow.maxStaticImageSec,
          maxConsecutiveStatic: options.studioFlow.maxConsecutiveStatic,
        }
      : undefined;

    const activeEngineLabel = formatActiveLlmEngineLabel(settings);
    const blockStartAt = Date.now();
    const startPct = clampPercent((bIdx / Math.max(1, windows.length)) * 100);
    const startEtaSec = estimateEtaSecondsFromEma(avgBlockMs, windows.length - bIdx);
    options?.onProgress?.({
      currentBlock: bIdx + 1,
      totalBlocks: windows.length,
      completedBlocks: bIdx,
      percent: startPct,
      etaSeconds: startEtaSec,
      startedAt: planStartedAt,
      modelUsed: lastModelUsed,
      generatedCount: allScenes.length,
      message: cleanStatusLogLine(
        windows.length === 1
          ? `${activeEngineLabel} ile ${studioFlowPayload ? 'hibrit v2 ' : ''}sahne planı (maks. ${maxSec} sn) hazırlanıyor...`
          : `${activeEngineLabel} ile ${studioFlowPayload ? 'hibrit v2 ' : ''}sahne planı (maks. ${maxSec} sn): Bölüm ${bIdx + 1}/${windows.length}...`
      ),
    });

    const startOrderNumber = allScenes.length + 1;
    const headers = buildLlmJsonHeaders(settings);

    const data = await sendSingleServerManagedPost<{
      scenes: GeneratedScenePlanItem[];
      modelUsed?: string;
    }>(
      '/api/generate-scene-plan',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...(options?.planJobId ? { planJobId: options.planJobId } : {}),
          windowSegments: effectiveWindowSegs,
          blockStartSegIdx: win.blockStartSegIdx,
          blockEndSegIdx: win.blockEndSegIdx,
          windowStartSec: win.startSec,
          windowEndSec: win.endSec,
          totalDurationSec: effectiveTotal,
          startOrderNumber,
          blockIndex: bIdx + 1,
          totalBlocks: windows.length,
          planStartedAt,
          documentaryContext,
          previousSceneSummary,
          previousSceneWasStatic,
          previousConsecutiveStaticCount,
          styleDirection: options?.styleDirection || '',
          targetSceneCount: targetForBlock,
          maxSceneDurationSec: maxSec,
          model: preferredModel,
          ...(studioFlowPayload ? { studioFlow: studioFlowPayload } : {}),
        }),
      },
      `Sahne planı Bölüm ${bIdx + 1}/${windows.length}`,
      options
    );

    lastModelUsed = data.modelUsed || preferredModel;
    const blockDurationMs = Math.max(500, Date.now() - blockStartAt);
    avgBlockMs = updateEmaDurationMs(avgBlockMs, blockDurationMs, 0.45);

    const blockScenes = Array.isArray(data.scenes) ? data.scenes : [];
    for (const sc of blockScenes) {
      allScenes.push({
        orderNumber: allScenes.length + 1,
        title: String(sc.title || `Sahne ${allScenes.length + 1}`).trim(),
        era: String(sc.era || '').trim(),
        startSec: round2(Number(sc.startSec) || win.startSec),
        endSec: round2(Number(sc.endSec) || win.endSec),
        durationSec: round2(Math.max(0.5, (Number(sc.endSec) || win.endSec) - (Number(sc.startSec) || win.startSec))),
        imagePrompt: String(sc.imagePrompt || '').trim(),
        ...(sc.mediaType ? { mediaType: sc.mediaType as SceneMediaType } : {}),
        ...(sc.cameraMotion ? { cameraMotion: sc.cameraMotion as CameraMotionType } : {}),
        ...(Array.isArray(sc.stockQueries) && sc.stockQueries.length > 0
          ? { stockQueries: sc.stockQueries.map((q) => String(q)) }
          : {}),
        ...(sc.motionSpec ? { motionSpec: sc.motionSpec as SceneMotionSpec } : {}),
        ...(typeof sc.startSegIdx === 'number' ? { startSegIdx: sc.startSegIdx } : {}),
        ...(typeof sc.endSegIdx === 'number' ? { endSegIdx: sc.endSegIdx } : {}),
        ...(typeof sc.transcriptSnippet === 'string' && sc.transcriptSnippet.trim()
          ? { transcriptSnippet: sc.transcriptSnippet.trim() }
          : {}),
        ...(sc.isFallbackSplit ? { isFallbackSplit: true } : {}),
        ...(typeof sc.warningNote === 'string' && sc.warningNote.trim()
          ? { warningNote: sc.warningNote.trim() }
          : {}),
      });
    }

    options?.onPartialScenes?.([...allScenes]);

    const completedAfter = bIdx + 1;
    const donePct = clampPercent((completedAfter / Math.max(1, windows.length)) * 100);
    const remainingBlocks = windows.length - completedAfter;
    const doneEtaSec =
      remainingBlocks <= 0
        ? 0
        : estimateEtaSecondsFromEma(avgBlockMs, remainingBlocks);
    options?.onProgress?.({
      currentBlock: Math.min(windows.length, completedAfter + (remainingBlocks > 0 ? 1 : 0)),
      totalBlocks: windows.length,
      completedBlocks: completedAfter,
      percent: donePct,
      etaSeconds: doneEtaSec,
      startedAt: planStartedAt,
      modelUsed: lastModelUsed,
      generatedCount: allScenes.length,
      message: cleanStatusLogLine(
        remainingBlocks > 0
          ? `Bölüm ${completedAfter}/${windows.length} tamamlandı (${allScenes.length} sahne) · Sıradaki bölüm hazırlanıyor...`
          : `Tüm ${windows.length} bölüm tamamlandı (${allScenes.length} sahne)!`
      ),
    });

    if (bIdx < windows.length - 1) {
      await sleepWithAbort(SCENE_PLAN_INTER_BLOCK_DELAY_MS, options?.signal);
    }
  }

  // Final zero-gap contiguous normalization across entire documentary [0 .. effectiveTotal]
  const normalized: GeneratedScenePlanItem[] = allScenes.map((sc, idx) => {
    const startSec = idx === 0 ? 0 : round2(allScenes[idx - 1].endSec);
    const endSec =
      idx === allScenes.length - 1
        ? effectiveTotal
        : round2(Math.max(startSec + 1, sc.endSec));
    sc.startSec = startSec;
    sc.endSec = endSec;
    return {
      ...sc,
      orderNumber: idx + 1,
      startSec,
      endSec,
      durationSec: round2(Math.max(0.5, endSec - startSec)),
    };
  });

  return {
    scenes: normalized,
    modelUsed: lastModelUsed,
  };
}

export interface DialogueSubtitleProgress {
  currentBlock: number;
  totalBlocks: number;
  extractedCount: number;
  message: string;
}

const DIALOGUE_SINGLE_CALL_MAX_SEC = 420; // <= 7 minutes -> 1 focused Hydrogen call
const DIALOGUE_BLOCK_SEC = 360; // 6-minute focused blocks (~70-100 lines each) so Hydrogen never skims or misses verses/dialogues
const DIALOGUE_OVERLAP_SEC = 20; // 20s boundary overlap so quotes crossing a block edge are never cut in half
const DIALOGUE_INTER_BLOCK_DELAY_MS = 850;

function normalizeDialogueCompare(s: string): string {
  return s
    .toLocaleLowerCase('tr-TR')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function areOverlappingDuplicateQuotes(
  a: Pick<DialogueSubtitleEntry, 'startSec' | 'endSec' | 'text'>,
  b: Pick<DialogueSubtitleEntry, 'startSec' | 'endSec' | 'text'>
): boolean {
  const overlapStart = Math.max(a.startSec, b.startSec);
  const overlapEnd = Math.min(a.endSec, b.endSec);
  const overlapDur = Math.max(0, overlapEnd - overlapStart);
  const minDur = Math.max(0.5, Math.min(a.endSec - a.startSec, b.endSec - b.startSec));
  const timeClose = Math.abs(a.startSec - b.startSec) < 3.5 || overlapDur / minDur >= 0.45;
  if (!timeClose) return false;

  const na = normalizeDialogueCompare(a.text);
  const nb = normalizeDialogueCompare(b.text);
  if (!na || !nb) return false;
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;

  const setA = new Set(na.split(' ').filter((w) => w.length >= 2));
  const setB = new Set(nb.split(' ').filter((w) => w.length >= 2));
  if (setA.size === 0 || setB.size === 0) return false;
  let inter = 0;
  for (const w of setA) {
    if (setB.has(w)) inter++;
  }
  const similarity = inter / Math.min(setA.size, setB.size);
  return similarity >= 0.55;
}

/**
 * Extracts direct dialogues, sacred scripture verses, and historical quotes from a timestamped transcript.
 * Defaults to instant 0-AI regex engine (`mode: 'offline'`); optionally supports deep AI scan (`mode: 'ai'`)
 * with server-managed key rotation and automatic offline fallback.
 */
export async function extractDialogueSubtitlesWithHydrogen(
  transcriptSegments: TranscriptSegment[],
  totalDurationSec: number,
  settings: EditorSettings,
  options?: ApiCallOptions & {
    mode?: 'offline' | 'ai';
    onProgress?: (progress: DialogueSubtitleProgress) => void;
    onPartialEntries?: (entries: DialogueSubtitleEntry[]) => void;
  }
): Promise<{ entries: DialogueSubtitleEntry[]; modelUsed: string; modeUsed?: 'offline' | 'ai' }> {
  if (transcriptSegments.length === 0) {
    throw new Error('Seçme altyazı çıkarmak için önce transkript çıkarılmalı veya .SRT yüklenmelidir.');
  }

  const mode: 'offline' | 'ai' = options?.mode === 'ai' ? 'ai' : 'offline';
  const maxSegEnd = transcriptSegments.reduce((m, s) => Math.max(m, s.endSec), 0);
  const effectiveTotal = round2(Math.max(2, totalDurationSec || maxSegEnd));

  // Fast 0-AI mode: instant pure local regex engine (0 quota, millisecond precision, <10ms)
  if (mode === 'offline') {
    options?.onProgress?.({
      currentBlock: 1,
      totalBlocks: 1,
      extractedCount: 0,
      message: '0-AI Regex Motoru ile diyalog, ayet ve alıntılar anında ayıklanıyor...',
    });

    const extracted = extractSelectiveSubtitlesOffline(transcriptSegments);
    const entries: DialogueSubtitleEntry[] = extracted
      .map((item, idx) => {
        const startSec = Math.round(Math.max(0, Number(item.startSec) || 0) * 1000) / 1000;
        const rawEnd = Math.round(Math.max(0, Number(item.endSec) || 0) * 1000) / 1000;
        const endSec = rawEnd > startSec + 0.35 ? rawEnd : Math.round((startSec + 1.5) * 1000) / 1000;
        const text = String(item.text || '').trim();
        const kind: DialogueSubtitleKind =
          item.kind === 'ayet' || item.kind === 'alinti' ? item.kind : 'diyalog';
        const cleanedSource = String(item.source || '').trim();
        return {
          id: `dsub-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          startSec,
          endSec,
          source: cleanedSource || (kind === 'diyalog' ? 'Konuşmacı' : ''),
          text,
          kind,
        };
      })
      .filter((e) => e.text.length > 0)
      .sort((a, b) => a.startSec - b.startSec);

    options?.onPartialEntries?.(entries);
    return {
      entries,
      modelUsed: '0-AI Regex Motoru',
      modeUsed: 'offline',
    };
  }

  const windows: Array<{ startSec: number; endSec: number }> = [];
  if (effectiveTotal <= DIALOGUE_SINGLE_CALL_MAX_SEC) {
    windows.push({ startSec: 0, endSec: effectiveTotal });
  } else {
    let cursor = 0;
    while (cursor < effectiveTotal - 1) {
      const remaining = effectiveTotal - cursor;
      const winStart = cursor === 0 ? 0 : round2(Math.max(0, cursor - DIALOGUE_OVERLAP_SEC));
      const nextEnd =
        remaining <= DIALOGUE_BLOCK_SEC + 120
          ? effectiveTotal
          : round2(cursor + DIALOGUE_BLOCK_SEC);
      windows.push({ startSec: winStart, endSec: nextEnd });
      cursor = nextEnd;
    }
  }

  const documentaryContext = transcriptSegments
    .slice(0, 16)
    .map((s) => s.text)
    .join(' ')
    .slice(0, 800);

  const allEntries: DialogueSubtitleEntry[] = [];
  let lastModelUsed = 'gemini-4-helium';
  let lastModeUsed: 'offline' | 'ai' = 'ai';

  for (let bIdx = 0; bIdx < windows.length; bIdx++) {
    if (options?.signal?.aborted) {
      throw new DOMException('Seçme altyazı çıkarma işlemi iptal edildi.', 'AbortError');
    }

    const win = windows[bIdx];
    const indexedSegments = transcriptSegments
      .map((seg, idx) => ({ idx, ...seg }))
      .filter((seg) => seg.endSec > win.startSec + 0.05 && seg.startSec < win.endSec);

    if (indexedSegments.length === 0) continue;

    options?.onProgress?.({
      currentBlock: bIdx + 1,
      totalBlocks: windows.length,
      extractedCount: allEntries.length,
      message:
        windows.length === 1
          ? 'AI ile tüm diyaloglar ve ayet alıntıları derinlemesine taranıyor...'
          : `AI ile detaylı diyalog ve ayet taraması: Bölüm ${bIdx + 1}/${windows.length}...`,
    });

    const headers = buildLlmJsonHeaders(settings);

    const data = await sendSingleServerManagedPost<{
      entries: Array<{
        startSec: number;
        endSec: number;
        source: string;
        text: string;
        kind: DialogueSubtitleKind;
      }>;
      modelUsed?: string;
      modeUsed?: 'offline' | 'ai';
    }>(
      '/api/extract-dialogue-subtitles',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          indexedSegments,
          documentaryContext,
          model: 'gemini-4-helium',
          mode: 'ai',
        }),
      },
      `Seçme altyazı Bölüm ${bIdx + 1}/${windows.length}`,
      options
    );

    lastModelUsed = data.modelUsed || 'gemini-4-helium';
    if (data.modeUsed) lastModeUsed = data.modeUsed;

    const rawEntries = Array.isArray(data.entries) ? data.entries : [];
    for (const item of rawEntries) {
      const startSec = round2(Math.max(0, Number(item.startSec) || 0));
      const endSec = round2(Math.max(startSec + 0.8, Number(item.endSec) || startSec + 3));
      const text = String(item.text || '').trim();
      if (!text) continue;

      const kind: DialogueSubtitleKind =
        item.kind === 'ayet' || item.kind === 'alinti' ? item.kind : 'diyalog';
      const cleanedSource = String(item.source || '').trim();
      const candidate: DialogueSubtitleEntry = {
        id: `dsub-${Date.now()}-${allEntries.length}-${Math.random().toString(36).slice(2, 6)}`,
        startSec,
        endSec,
        source: cleanedSource || (kind === 'diyalog' ? 'Konuşmacı' : ''),
        text,
        kind,
      };

      // Deduplicate quotes caught across 20s block overlaps, preferring the richer/more complete version
      const dupIdx = allEntries.findIndex((existing) =>
        areOverlappingDuplicateQuotes(existing, candidate)
      );
      if (dupIdx >= 0) {
        const existing = allEntries[dupIdx];
        const candidateHasBetterSource =
          Boolean(candidate.source) &&
          (!existing.source || existing.source === 'Konuşmacı') &&
          candidate.source !== 'Konuşmacı';
        const candidateIsFuller = candidate.text.length > existing.text.length + 8;
        if (candidateHasBetterSource || candidateIsFuller) {
          allEntries[dupIdx] = {
            ...candidate,
            id: existing.id,
            source: candidate.source || existing.source,
          };
        }
        continue;
      }

      allEntries.push(candidate);
    }

    allEntries.sort((a, b) => a.startSec - b.startSec);
    options?.onPartialEntries?.([...allEntries]);

    if (bIdx < windows.length - 1) {
      await sleepWithAbort(DIALOGUE_INTER_BLOCK_DELAY_MS, options?.signal);
    }
  }

  return {
    entries: allEntries,
    modelUsed: lastModelUsed,
    modeUsed: lastModeUsed,
  };
}

export interface ChapterTitleProgress {
  message: string;
}

/**
 * Detects major documentary chapter transitions:
 * - Defaults to instant 0-AI configurable silence anchor engine (default 2.20s) with YouTube outro protection (`mode: 'offline'`).
 * - Optionally supports AI chapter titling (`mode: 'ai'`) with server-managed rotation and automatic offline fallback.
 */
export async function extractChapterTitlesWithHydrogen(
  transcriptSegments: TranscriptSegment[],
  totalDurationSec: number,
  settings: EditorSettings,
  options?: ApiCallOptions & {
    mode?: 'offline' | 'ai';
    defaultDurationSec?: number;
    chapterSilenceThresholdSec?: number;
    ttsCleanedScript?: string;
    onProgress?: (progress: ChapterTitleProgress) => void;
  }
): Promise<{ chapters: ChapterTitleEntry[]; modelUsed: string; modeUsed?: 'offline' | 'ai' }> {
  if (transcriptSegments.length === 0) {
    throw new Error('Bölüm başlıkları çıkarmak için önce transkript çıkarılmalı veya .SRT yüklenmelidir.');
  }

  const hasTtsScript = Boolean(options?.ttsCleanedScript && options.ttsCleanedScript.trim().length > 0);
  const mode: 'offline' | 'ai' = hasTtsScript ? 'offline' : options?.mode === 'ai' ? 'ai' : 'offline';
  const maxSegEnd = transcriptSegments.reduce((m, s) => Math.max(m, s.endSec), 0);
  const effectiveTotal = round2(Math.max(2, totalDurationSec || maxSegEnd));
  const defaultDurationSec = Math.max(3, Math.min(15, options?.defaultDurationSec ?? 7));
  const thresholdSec = clampChapterSilenceThresholdSec(options?.chapterSilenceThresholdSec);

  options?.onProgress?.({
    message: hasTtsScript
      ? 'script_tts_cleaned.txt [BÖLÜM BAŞI] başlıkları transkriptle birebir eşleştiriliyor...'
      : mode === 'ai'
        ? 'AI ile belgeseldeki ana bölüm geçişleri ve başlıklar üretiliyor...'
        : `${thresholdSec.toFixed(2)} sn sessizlik çapalarından bölüm başlıkları anında çıkarılıyor (0-AI)...`,
  });

  const indexedSegments = transcriptSegments.map((seg, idx) => ({
    segIdx: idx,
    idx,
    startSec: seg.startSec,
    endSec: seg.endSec,
    text: seg.text,
  }));

  const headers = mode === 'ai' ? buildLlmJsonHeaders(settings) : { 'Content-Type': 'application/json' };

  const data = await sendSingleServerManagedPost<{
    chapters: Array<{
      startSec: number;
      durationSec: number;
      eyebrow?: string;
      title: string;
    }>;
    modelUsed?: string;
    modeUsed?: 'offline' | 'ai';
  }>(
    '/api/extract-chapter-titles',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        indexedSegments,
        totalDurationSec: effectiveTotal,
        defaultDurationSec,
        chapterSilenceThresholdSec: thresholdSec,
        mode,
        model: 'gemini-4-helium',
        ...(hasTtsScript ? { ttsCleanedScript: options?.ttsCleanedScript } : {}),
      }),
    },
    hasTtsScript
      ? 'script_tts_cleaned.txt kesin bölüm eşleme'
      : mode === 'ai'
        ? 'Bölüm geçişi tespiti (AI)'
        : 'Bölüm geçişi tespiti (0-AI)',
    options
  );

  const rawChapters = Array.isArray(data.chapters) ? data.chapters : [];
  const chapters: ChapterTitleEntry[] = rawChapters
    .map((ch, idx) => ({
      id: `ch-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      startSec: round2(Math.max(0, Number(ch.startSec) || 0)),
      durationSec: round2(Math.max(2, Math.min(15, Number(ch.durationSec) || defaultDurationSec))),
      eyebrow: String(ch.eyebrow || '').trim(),
      title: String(ch.title || '').trim(),
    }))
    .filter((ch) => ch.title.length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  return {
    chapters,
    modelUsed: data.modelUsed || (mode === 'offline' ? '0-AI Sessizlik Motoru' : 'gemini-4-helium'),
    modeUsed: data.modeUsed || mode,
  };
}

export interface SyncMathIssue {
  type: 'gap' | 'overlap' | 'coverage_start' | 'coverage_end' | 'invalid_duration';
  sceneOrderNumber?: number;
  atSec: number;
  deltaSec: number;
  message: string;
}

export type SyncAuditIssueCode =
  | 'giant_scene'
  | 'clone_block'
  | 'fallback_split'
  | 'semantic_drift'
  | 'boundary_lag'
  | 'no_speech';

export interface SyncSceneAuditItem {
  orderNumber: number;
  title: string;
  startSec: number;
  endSec: number;
  durationSec?: number;
  status: 'ok' | 'warning' | 'drifted';
  severity?: 'ok' | 'warning' | 'error';
  issueCodes?: SyncAuditIssueCode[];
  reason: string;
}

export interface SyncChapterAuditItem {
  id?: string;
  index: number;
  title: string;
  startSec: number;
  status: 'locked' | 'drifted' | 'no_anchor';
  lockedToSilence: boolean;
  silenceGapSec?: number;
  suggestedStartSec?: number;
  suggestedSegIdx?: number;
  deltaSec?: number;
  reason: string;
}

export interface SyncAuditSummary {
  totalScenes: number;
  okScenes: number;
  warningScenes: number;
  driftedScenes: number;
  giantScenes?: number;
  cloneBlockScenes?: number;
  criticalScenes?: number;
  mathIssueCount: number;
  totalDurationSec: number;
  coveredStartSec: number;
  coveredEndSec: number;
  totalChapters: number;
  lockedChapters: number;
  driftedChapters: number;
  detectedSilenceAnchors: number;
}

export interface SyncAuditResponse {
  ok: boolean;
  modeUsed?: 'offline' | 'ai';
  modelUsed: string | null;
  aiAuditPerformed: boolean;
  aiAuditNote?: string;
  giantThresholdSec?: number;
  chapterSilenceThresholdSec?: number;
  summary: SyncAuditSummary;
  mathIssues: SyncMathIssue[];
  sceneAudits: SyncSceneAuditItem[];
  chapterAudits: SyncChapterAuditItem[];
}

/**
 * Runs Sync & Drift Audit on the server:
 * - Defaults to instant 0-AI mathematical + structural (Giant Scene / Clone Block) + Turkish stem/year semantic audit (<100ms).
 * - Optionally supports AI semantic referee (`mode: 'ai'`) with automatic offline fallback.
 */
export async function auditSyncWithServer(
  params: {
    segments: TranscriptSegment[];
    scenes: GeneratedScenePlanItem[];
    chapterTitles?: ChapterTitleEntry[];
    totalDurationSec?: number;
    chapterSilenceThresholdSec?: number;
    maxSceneSec?: number;
    mode?: 'offline' | 'ai';
    skipAi?: boolean;
  },
  settings: EditorSettings,
  options?: { signal?: AbortSignal }
): Promise<SyncAuditResponse> {
  if (!params.segments || params.segments.length === 0) {
    throw new Error('Senkron kontrolü için önce transkript çıkarılmalı veya .SRT yüklenmelidir.');
  }

  const mode: 'offline' | 'ai' = params.skipAi ? 'offline' : params.mode === 'ai' ? 'ai' : 'offline';
  const thresholdSec = clampChapterSilenceThresholdSec(params.chapterSilenceThresholdSec);

  const headers = mode === 'ai' ? buildLlmJsonHeaders(settings) : { 'Content-Type': 'application/json' };

  const result = await runSingleFetch<SyncAuditResponse>(
    '/api/audit-sync',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        segments: params.segments,
        scenes: params.scenes.map((sc) => ({
          orderNumber: sc.orderNumber,
          title: sc.title,
          era: sc.era,
          startSec: sc.startSec,
          endSec: sc.endSec,
          durationSec: sc.durationSec,
          imagePrompt: sc.imagePrompt,
          mediaType: sc.mediaType,
          startSegIdx: sc.startSegIdx,
          endSegIdx: sc.endSegIdx,
          ...(sc.isFallbackSplit ? { isFallbackSplit: true } : {}),
        })),
        chapterTitles: (params.chapterTitles || []).map((ch) => ({
          id: ch.id,
          startSec: ch.startSec,
          durationSec: ch.durationSec,
          eyebrow: ch.eyebrow,
          title: ch.title,
        })),
        totalDurationSec: params.totalDurationSec ?? 0,
        chapterSilenceThresholdSec: thresholdSec,
        ...(typeof params.maxSceneSec === 'number' && Number.isFinite(params.maxSceneSec)
          ? { maxSceneSec: params.maxSceneSec }
          : {}),
        mode,
        model: settings.alignmentModel || 'gemini-4-helium',
        skipAi: mode === 'offline',
      }),
    },
    'Kayma & Senkron Kontrolü',
    options?.signal
  );

  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface ProblematicSceneRange {
  startSceneIdx: number;
  endSceneIdx: number;
  firstOrderNumber: number;
  lastOrderNumber: number;
  startSegIdx: number;
  endSegIdx: number;
  rangeStartSec: number;
  rangeEndSec: number;
  reasons: string[];
}

const CLONE_TITLE_SUFFIX_RE =
  /\s*\((?:Geniş Plan|Orta Plan|Yakın Detay|Alternatif Açı)\)\s*$/iu;
const CLIENT_PROMPT_CLONE_PREFIX_RE =
  /^(?:(?:wide[\s-]*angle|medium\s+shot|close[\s-]*up|low[\s-]*angle|high[\s-]*angle|establishing\s+shot|aerial\s+view)\b[^:.,]{0,120}[,:]\s*)+/i;
const CLIENT_PROMPT_DISTINCT_MOMENT_RE =
  /\bfocusing\s+on\s+a\s+distinct\s+documentary\s+moment\s*\([^)]*\)\s*:?\s*/gi;
const CLIENT_PROMPT_STOPWORDS = new Set([
  'the', 'and', 'with', 'from', 'that', 'this', 'for', 'are', 'into', 'over', 'under',
  'near', 'onto', 'upon', 'around', 'through', 'during', 'while', 'where', 'their', 'there',
  'photograph', 'documentary', 'historical', 'authentic', 'editorial', 'full', 'frame',
  'edge', 'scene', 'shot', 'view', 'angle', 'wide', 'medium', 'close', 'low', 'high',
  'light', 'lighting', 'natural', 'period', 'atmosphere', 'subjects', 'capturing',
  'focusing', 'textures', 'objects', 'weathered', 'realistic', 'photorealistic', 'camera',
  '16x9', 'widescreen', 'cinematic',
]);

function extractClientSceneRootTitle(title: string): {
  baseNormalized: string;
  rootBeforeDash: string;
  hasDashSplit: boolean;
} {
  const clean = String(title || '')
    .replace(CLONE_TITLE_SUFFIX_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  const baseNormalized = clean.toLocaleLowerCase('tr-TR');
  const dashMatch = clean.match(/^(.+?)\s+[—–-]\s+(.+)$/u);
  if (dashMatch && dashMatch[1].trim().length >= 4) {
    return {
      baseNormalized,
      rootBeforeDash: dashMatch[1].trim().toLocaleLowerCase('tr-TR'),
      hasDashSplit: true,
    };
  }
  return { baseNormalized, rootBeforeDash: baseNormalized, hasDashSplit: false };
}

function areAdjacentTitlesClonedClient(titleA: string, titleB: string): boolean {
  const a = extractClientSceneRootTitle(titleA);
  const b = extractClientSceneRootTitle(titleB);
  if (!a.baseNormalized || !b.baseNormalized) return false;
  if (a.baseNormalized === b.baseNormalized) return true;
  if (a.rootBeforeDash.length >= 6 && a.rootBeforeDash === b.rootBeforeDash) return true;
  if (a.hasDashSplit || b.hasDashSplit) {
    const aWords = a.rootBeforeDash.split(/\s+/).filter((w) => w.length >= 2);
    const bWords = b.rootBeforeDash.split(/\s+/).filter((w) => w.length >= 2);
    const minW = Math.min(aWords.length, bWords.length);
    if (minW >= 2) {
      let samePrefix = 0;
      for (let i = 0; i < minW; i++) {
        if (aWords[i] === bWords[i]) samePrefix += 1;
        else break;
      }
      if (samePrefix >= 2 && samePrefix === minW) return true;
    }
  }
  return false;
}

function areAdjacentPromptsClonedClient(promptA: string, promptB: string): {
  isVerbatimClone: boolean;
  isTopicSimilar: boolean;
} {
  const cleanPrompt = (raw: string) => {
    const stripped = String(raw || '')
      .replace(CLIENT_PROMPT_DISTINCT_MOMENT_RE, ' ')
      .replace(CLIENT_PROMPT_CLONE_PREFIX_RE, '')
      .replace(CLIENT_PROMPT_DISTINCT_MOMENT_RE, ' ')
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const tokens = new Set<string>();
    for (const w of stripped.split(' ')) {
      if (w.length >= 3 && !CLIENT_PROMPT_STOPWORDS.has(w)) tokens.add(w);
    }
    return { stripped, tokens };
  };
  const a = cleanPrompt(promptA);
  const b = cleanPrompt(promptB);
  if (a.stripped.length < 25 || b.stripped.length < 25) {
    return { isVerbatimClone: false, isTopicSimilar: false };
  }
  const shorter = a.stripped.length <= b.stripped.length ? a.stripped : b.stripped;
  const longer = a.stripped.length <= b.stripped.length ? b.stripped : a.stripped;
  const verbatimSliceLen = Math.max(40, Math.floor(shorter.length * 0.9));
  if (
    shorter.length >= 40 &&
    shorter.length / longer.length >= 0.85 &&
    longer.includes(shorter.slice(0, verbatimSliceLen))
  ) {
    return { isVerbatimClone: true, isTopicSimilar: true };
  }
  if (a.tokens.size < 4 || b.tokens.size < 4) {
    return { isVerbatimClone: false, isTopicSimilar: false };
  }
  let inter = 0;
  for (const t of a.tokens) {
    if (b.tokens.has(t)) inter += 1;
  }
  const union = a.tokens.size + b.tokens.size - inter;
  const jaccard = union > 0 ? inter / union : 0;
  const overlap = inter / Math.min(a.tokens.size, b.tokens.size);
  const isVerbatimClone = jaccard >= 0.9 || (overlap >= 0.95 && jaccard >= 0.85);
  const isTopicSimilar = isVerbatimClone || jaccard >= 0.62 || (overlap >= 0.8 && inter >= 5);
  return { isVerbatimClone, isTopicSimilar };
}

export function resolveSegmentRangeForWindow(
  scenes: GeneratedScenePlanItem[],
  startSceneIdx: number,
  endSceneIdx: number,
  segments: TranscriptSegment[]
): { startSegIdx: number; endSegIdx: number } {
  const maxSegIdx = Math.max(0, segments.length - 1);
  if (segments.length === 0) return { startSegIdx: 0, endSegIdx: 0 };

  const firstScene = scenes[startSceneIdx];
  const lastScene = scenes[endSceneIdx];

  let startSegIdx =
    typeof firstScene.startSegIdx === 'number' &&
    Number.isFinite(firstScene.startSegIdx) &&
    firstScene.startSegIdx >= 0 &&
    firstScene.startSegIdx <= maxSegIdx
      ? Math.floor(firstScene.startSegIdx)
      : -1;

  if (startSegIdx < 0) {
    const overlapIdx = segments.findIndex((seg) => seg.endSec > firstScene.startSec + 0.05);
    if (overlapIdx >= 0) {
      startSegIdx = overlapIdx;
    } else {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < segments.length; i++) {
        const d = Math.abs(segments[i].startSec - firstScene.startSec);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      startSegIdx = bestIdx;
    }
  }

  let endSegIdx =
    typeof lastScene.endSegIdx === 'number' &&
    Number.isFinite(lastScene.endSegIdx) &&
    lastScene.endSegIdx >= startSegIdx &&
    lastScene.endSegIdx <= maxSegIdx
      ? Math.floor(lastScene.endSegIdx)
      : -1;

  if (endSegIdx < 0) {
    let lastOverlapIdx = -1;
    for (let i = startSegIdx; i < segments.length; i++) {
      if (segments[i].startSec < lastScene.endSec - 0.05) {
        lastOverlapIdx = i;
      }
    }
    endSegIdx = lastOverlapIdx >= startSegIdx ? lastOverlapIdx : startSegIdx;
  }

  return {
    startSegIdx: Math.max(0, Math.min(maxSegIdx, startSegIdx)),
    endSegIdx: Math.max(startSegIdx, Math.min(maxSegIdx, endSegIdx)),
  };
}

/**
 * Finds contiguous ranges of scenes that are either:
 * 1) Flagged as critical (`severity === 'error'` or `status === 'drifted'`) by the Sync Auditor,
 * 2) Giant scenes exceeding `Math.max(maxSceneSec * 1.75, 35)` seconds (any media type), OR
 * 3) Consecutive 2+ clone blocks (same root title before " — " / framing suffix, or high prompt similarity).
 */
export function findProblematicSceneRanges(
  scenes: GeneratedScenePlanItem[],
  sceneAudits: SyncSceneAuditItem[] = [],
  segments: TranscriptSegment[] = [],
  maxSceneSec = 25
): ProblematicSceneRange[] {
  if (!Array.isArray(scenes) || scenes.length === 0) return [];

  const auditByOrder = new Map<number, SyncSceneAuditItem>();
  for (const a of sceneAudits) {
    auditByOrder.set(a.orderNumber, a);
  }
  const giantThresholdSec = Math.max(35, (Number(maxSceneSec) || 25) * 1.75);
  const flaggedReasonByIdx = new Map<number, Set<string>>();

  const addFlag = (idx: number, reason: string) => {
    let set = flaggedReasonByIdx.get(idx);
    if (!set) {
      set = new Set<string>();
      flaggedReasonByIdx.set(idx, set);
    }
    set.add(reason);
  };

  // 1) Scenes flagged as critical error / drifted by Sync Audit, or giant scenes directly
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const audit = auditByOrder.get(sc.orderNumber);
    if (audit && (audit.severity === 'error' || audit.status === 'drifted')) {
      if (audit.issueCodes?.includes('giant_scene')) addFlag(i, 'Dev Sahne');
      if (audit.issueCodes?.includes('clone_block')) addFlag(i, 'Klon Blok');
      if (
        !audit.issueCodes ||
        audit.issueCodes.length === 0 ||
        audit.issueCodes.includes('semantic_drift')
      ) {
        addFlag(i, 'Senkron kayması');
      }
    }
    const dur = Math.max(0, Number(sc.durationSec) || sc.endSec - sc.startSec);
    if (dur > giantThresholdSec + 1e-6 && !audit?.issueCodes?.includes('giant_scene')) {
      addFlag(i, `Dev Sahne (>${Math.round(giantThresholdSec)} sn)`);
    }
  }

  // 2) Strict Clone Block detection:
  //    - Hard 2-scene clones: derived/identical root title (" — " / framing) OR >=90% verbatim prompt copy
  //    - 3+ consecutive similar scenes in a row
  //    Never flag 2 short (<20s) scenes merely sharing a topic.
  const pairSignals: Array<{ isHardClone: boolean; isSimilarLink: boolean }> = [];
  for (let i = 0; i < scenes.length - 1; i++) {
    const a = scenes[i];
    const b = scenes[i + 1];
    const titleCloned = areAdjacentTitlesClonedClient(a.title, b.title);
    const promptRes = areAdjacentPromptsClonedClient(a.imagePrompt, b.imagePrompt);
    const isHardClone = titleCloned || promptRes.isVerbatimClone;
    const isSimilarLink = isHardClone || promptRes.isTopicSimilar;
    pairSignals.push({ isHardClone, isSimilarLink });
    if (isHardClone) {
      addFlag(i, 'Klon Blok');
      addFlag(i + 1, 'Klon Blok');
    }
  }
  let runStart = 0;
  while (runStart < pairSignals.length) {
    if (!pairSignals[runStart].isSimilarLink) {
      runStart += 1;
      continue;
    }
    let runEnd = runStart;
    while (runEnd + 1 < pairSignals.length && pairSignals[runEnd + 1].isSimilarLink) {
      runEnd += 1;
    }
    if (runEnd - runStart + 2 >= 3) {
      for (let idx = runStart; idx <= runEnd + 1; idx++) {
        addFlag(idx, 'Klon Blok');
      }
    }
    runStart = runEnd + 1;
  }

  // Group contiguous flagged indices into clean ranges
  const sortedFlagged = Array.from(flaggedReasonByIdx.keys()).sort((a, b) => a - b);
  if (sortedFlagged.length === 0) return [];

  const ranges: ProblematicSceneRange[] = [];
  let rStart = sortedFlagged[0];
  let rEnd = sortedFlagged[0];
  let reasonAcc = new Set<string>(flaggedReasonByIdx.get(rStart) || []);

  const pushRange = (sIdx: number, eIdx: number, reasons: Set<string>) => {
    const { startSegIdx, endSegIdx } = resolveSegmentRangeForWindow(scenes, sIdx, eIdx, segments);
    const rangeStartSec = sIdx === 0 ? 0 : round2(scenes[sIdx - 1].endSec);
    const rangeEndSec = round2(scenes[eIdx].endSec);
    ranges.push({
      startSceneIdx: sIdx,
      endSceneIdx: eIdx,
      firstOrderNumber: scenes[sIdx].orderNumber,
      lastOrderNumber: scenes[eIdx].orderNumber,
      startSegIdx,
      endSegIdx,
      rangeStartSec,
      rangeEndSec,
      reasons: Array.from(reasons),
    });
  };

  for (let i = 1; i < sortedFlagged.length; i++) {
    const idx = sortedFlagged[i];
    if (idx === rEnd + 1) {
      rEnd = idx;
      for (const r of flaggedReasonByIdx.get(idx) || []) reasonAcc.add(r);
    } else {
      pushRange(rStart, rEnd, reasonAcc);
      rStart = idx;
      rEnd = idx;
      reasonAcc = new Set<string>(flaggedReasonByIdx.get(idx) || []);
    }
  }
  pushRange(rStart, rEnd, reasonAcc);

  return ranges;
}

/**
 * Selects ONLY genuine critical sync-drift, timing overlap/gap/invalid-duration, or giant-scene ranges
 * for automatic 1-round post-plan repair — explicitly EXCLUDING clone-only blocks (text similarity only).
 */
export function findCriticalAutoRepairRanges(
  scenes: GeneratedScenePlanItem[],
  auditReport: SyncAuditResponse | null | undefined,
  segments: TranscriptSegment[] = [],
  maxSceneSec = 25
): ProblematicSceneRange[] {
  if (!Array.isArray(scenes) || scenes.length === 0 || !auditReport) return [];

  const auditByOrder = new Map<number, SyncSceneAuditItem>();
  for (const a of auditReport.sceneAudits || []) {
    auditByOrder.set(a.orderNumber, a);
  }
  const giantThresholdSec = Math.max(35, (Number(maxSceneSec) || 25) * 1.75);
  const flaggedReasonByIdx = new Map<number, Set<string>>();

  const addFlag = (idx: number, reason: string) => {
    if (idx < 0 || idx >= scenes.length) return;
    let set = flaggedReasonByIdx.get(idx);
    if (!set) {
      set = new Set<string>();
      flaggedReasonByIdx.set(idx, set);
    }
    set.add(reason);
  };

  // 1) Genuine critical scene audits (sync drift / giant scene) — skip clone-only blocks!
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const audit = auditByOrder.get(sc.orderNumber);
    if (audit && (audit.severity === 'error' || audit.status === 'drifted')) {
      const codes = Array.isArray(audit.issueCodes) ? audit.issueCodes : [];
      const nonCloneCodes = codes.filter((c) => c !== 'clone_block');
      const isCloneOnly = codes.length > 0 && nonCloneCodes.length === 0;
      if (!isCloneOnly) {
        if (codes.includes('giant_scene')) addFlag(i, 'Dev Sahne');
        if (codes.includes('semantic_drift') || nonCloneCodes.length === 0) {
          addFlag(i, 'Kritik Senkron Kayması');
        }
      }
    }
    const dur = Math.max(0, Number(sc.durationSec) || sc.endSec - sc.startSec);
    if (dur > giantThresholdSec + 1e-6) {
      addFlag(i, `Dev Sahne (>${Math.round(giantThresholdSec)} sn)`);
    }
  }

  // 2) Mathematical timing issues (time overlaps, gaps, invalid durations)
  const orderToIdx = new Map<number, number>();
  for (let i = 0; i < scenes.length; i++) {
    orderToIdx.set(scenes[i].orderNumber, i);
  }
  for (const mi of auditReport.mathIssues || []) {
    if (!mi) continue;
    const reason =
      mi.type === 'overlap'
        ? 'Zaman Çakışması'
        : mi.type === 'gap'
          ? 'Zaman Boşluğu'
          : mi.type === 'invalid_duration'
            ? 'Geçersiz Sahne Süresi'
            : 'Zaman Sınır Kayması';

    if (typeof mi.sceneOrderNumber === 'number' && orderToIdx.has(mi.sceneOrderNumber)) {
      addFlag(orderToIdx.get(mi.sceneOrderNumber)!, reason);
      continue;
    }
    if (typeof mi.atSec === 'number' && Number.isFinite(mi.atSec)) {
      const matchedIdx = scenes.findIndex(
        (s) => mi.atSec >= s.startSec - 0.25 && mi.atSec <= s.endSec + 0.25
      );
      if (matchedIdx >= 0) {
        addFlag(matchedIdx, reason);
      }
    }
  }

  const sortedFlagged = Array.from(flaggedReasonByIdx.keys()).sort((a, b) => a - b);
  if (sortedFlagged.length === 0) return [];

  const ranges: ProblematicSceneRange[] = [];
  let rStart = sortedFlagged[0];
  let rEnd = sortedFlagged[0];
  let reasonAcc = new Set<string>(flaggedReasonByIdx.get(rStart) || []);

  const pushRange = (sIdx: number, eIdx: number, reasons: Set<string>) => {
    const { startSegIdx, endSegIdx } = resolveSegmentRangeForWindow(scenes, sIdx, eIdx, segments);
    const rangeStartSec = sIdx === 0 ? 0 : round2(scenes[sIdx - 1].endSec);
    const rangeEndSec = round2(scenes[eIdx].endSec);
    ranges.push({
      startSceneIdx: sIdx,
      endSceneIdx: eIdx,
      firstOrderNumber: scenes[sIdx].orderNumber,
      lastOrderNumber: scenes[eIdx].orderNumber,
      startSegIdx,
      endSegIdx,
      rangeStartSec,
      rangeEndSec,
      reasons: Array.from(reasons),
    });
  };

  for (let i = 1; i < sortedFlagged.length; i++) {
    const idx = sortedFlagged[i];
    if (idx === rEnd + 1) {
      rEnd = idx;
      for (const r of flaggedReasonByIdx.get(idx) || []) reasonAcc.add(r);
    } else {
      pushRange(rStart, rEnd, reasonAcc);
      rStart = idx;
      rEnd = idx;
      reasonAcc = new Set<string>(flaggedReasonByIdx.get(idx) || []);
    }
  }
  pushRange(rStart, rEnd, reasonAcc);

  return ranges;
}

/**
 * Splices regenerated scenes strictly into `[startSceneIdx..endSceneIdx]` of `existingScenes`
 * without touching any healthy surrounding scenes, guaranteeing seamless 0-gap, 0-overlap timing
 * from 0.00s to total duration and sequential `orderNumber` (1..N).
 */
export function spliceRegeneratedSceneRange(
  existingScenes: GeneratedScenePlanItem[],
  startSceneIdx: number,
  endSceneIdx: number,
  replacementScenes: GeneratedScenePlanItem[]
): GeneratedScenePlanItem[] {
  if (
    existingScenes.length === 0 ||
    replacementScenes.length === 0 ||
    startSceneIdx < 0 ||
    endSceneIdx < startSceneIdx ||
    endSceneIdx >= existingScenes.length
  ) {
    return existingScenes;
  }

  const prefix = existingScenes.slice(0, startSceneIdx);
  const suffix = existingScenes.slice(endSceneIdx + 1);

  const rangeStartSec =
    prefix.length > 0 ? round2(prefix[prefix.length - 1].endSec) : round2(existingScenes[0].startSec);
  const rangeEndSec =
    suffix.length > 0
      ? round2(suffix[0].startSec)
      : round2(existingScenes[endSceneIdx].endSec);
  const totalRangeDur = Math.max(0.5, round2(rangeEndSec - rangeStartSec));

  const n = replacementScenes.length;
  const minStep = totalRangeDur >= n * 0.5 ? 0.5 : round2(totalRangeDur / n);

  const rawDurs = replacementScenes.map((sc) =>
    Math.max(0.5, Number(sc.durationSec) || Math.max(0.5, (Number(sc.endSec) || 0) - (Number(sc.startSec) || 0)))
  );
  const rawTotalDur = rawDurs.reduce((acc, d) => acc + d, 0) || totalRangeDur;

  const stitchedReplacement: GeneratedScenePlanItem[] = [];
  let cursorSec = rangeStartSec;

  for (let i = 0; i < n; i++) {
    const sc = replacementScenes[i];
    const startSec = i === 0 ? rangeStartSec : cursorSec;
    let endSec: number;
    if (i === n - 1) {
      endSec = rangeEndSec;
    } else {
      const scaledDur = (rawDurs[i] / rawTotalDur) * totalRangeDur;
      const maxAllowedEnd = round2(rangeEndSec - (n - 1 - i) * minStep);
      const minAllowedEnd = round2(startSec + minStep);
      endSec = round2(Math.max(minAllowedEnd, Math.min(maxAllowedEnd, startSec + scaledDur)));
    }
    const durationSec = round2(Math.max(0.1, endSec - startSec));
    stitchedReplacement.push({
      ...sc,
      startSec,
      endSec,
      durationSec,
    });
    cursorSec = endSec;
  }

  return [...prefix, ...stitchedReplacement, ...suffix].map((sc, idx) => ({
    ...sc,
    orderNumber: idx + 1,
  }));
}

/**
 * Calls `POST /api/regenerate-scene-range` to re-plan ONLY a drifted/cloned `[startSegIdx..endSegIdx]`
 * transcript range in a single API call with zero-drift anchoring and 5-type ratio balancing.
 */
export async function regenerateSceneRangeWithServer(
  params: {
    segments: TranscriptSegment[];
    startSegIdx: number;
    endSegIdx: number;
    rangeStartSec?: number;
    rangeEndSec?: number;
    startOrderNumber?: number;
    maxSceneSec?: number;
    visualStyle?: string;
    studioFlow?: StudioFlowSettings;
    previousConsecutiveStaticCount?: number;
    previousSceneSummary?: string;
    documentaryContext?: string;
  },
  settings: EditorSettings,
  options?: ApiCallOptions
): Promise<{ scenes: GeneratedScenePlanItem[]; modelUsed: string }> {
  if (!params.segments || params.segments.length === 0) {
    throw new Error('Yeniden planlama için transkript segmentleri bulunamadı.');
  }

  const headers = buildLlmJsonHeaders(settings);

  const data = await sendSingleServerManagedPost<{
    scenes: GeneratedScenePlanItem[];
    modelUsed?: string;
  }>(
    '/api/regenerate-scene-range',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        segments: params.segments.map((seg, idx) => ({
          segIdx: idx,
          startSec: seg.startSec,
          endSec: seg.endSec,
          text: seg.text,
        })),
        startSegIdx: params.startSegIdx,
        endSegIdx: params.endSegIdx,
        rangeStartSec: params.rangeStartSec,
        rangeEndSec: params.rangeEndSec,
        startOrderNumber: params.startOrderNumber ?? 1,
        maxSceneSec: params.maxSceneSec ?? 25,
        visualStyle: params.visualStyle ?? '',
        studioFlow: params.studioFlow,
        previousConsecutiveStaticCount: params.previousConsecutiveStaticCount ?? 0,
        previousSceneSummary: params.previousSceneSummary ?? '',
        documentaryContext: params.documentaryContext ?? '',
        model: settings.alignmentModel || 'gemini-4-helium',
      }),
    },
    'Kaymış sahne aralığını yeniden planlama',
    options
  );

  const rawScenes = Array.isArray(data.scenes) ? data.scenes : [];
  if (rawScenes.length === 0) {
    throw new Error('Sunucu bu aralık için yeni sahne üretmedi.');
  }

  return {
    scenes: rawScenes.map((sc, idx) => ({
      orderNumber: (params.startOrderNumber ?? 1) + idx,
      title: String(sc.title || `Sahne ${(params.startOrderNumber ?? 1) + idx}`).trim(),
      era: String(sc.era || '').trim(),
      startSegIdx: sc.startSegIdx,
      endSegIdx: sc.endSegIdx,
      startSec: round2(Number(sc.startSec) || 0),
      endSec: round2(Number(sc.endSec) || 0),
      durationSec: round2(Math.max(0.5, Number(sc.durationSec) || 0)),
      transcriptSnippet: String(sc.transcriptSnippet || '').trim(),
      imagePrompt: String(sc.imagePrompt || '').trim(),
      ...(sc.mediaType ? { mediaType: sc.mediaType } : {}),
      ...(sc.cameraMotion ? { cameraMotion: sc.cameraMotion } : {}),
      ...(Array.isArray(sc.stockQueries) && sc.stockQueries.length > 0
        ? { stockQueries: sc.stockQueries }
        : {}),
      ...(sc.motionSpec ? { motionSpec: sc.motionSpec } : {}),
      ...(sc.isFallbackSplit ? { isFallbackSplit: true } : {}),
      ...(typeof sc.warningNote === 'string' && sc.warningNote.trim()
        ? { warningNote: sc.warningNote.trim() }
        : {}),
    })),
    modelUsed: data.modelUsed || settings.alignmentModel || 'gemini-4-helium',
  };
}

// ---------------------------------------------------------------------------
// Faz 2: Project Folder Management & Natural Stock Video/Image APIs
// ---------------------------------------------------------------------------

export interface ProjectSummaryItem {
  projectSlug: string;
  displayName: string;
  sceneCount: number;
  totalDurationSec: number;
  detectedAudioFile: string | null;
  hasTimeline: boolean;
  hasFinalVideo: boolean;
  updatedAt: string;
}

export async function listProjects(): Promise<ProjectSummaryItem[]> {
  const result = await runSingleFetch<{ ok?: boolean; projects?: ProjectSummaryItem[] }>(
    '/api/projects',
    {
      method: 'GET',
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
    },
    'Projeleri listeleme',
    undefined,
    { isBackgroundPoll: true }
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return Array.isArray(result.data?.projects) ? result.data.projects : [];
}

export interface ProjectInitResponse {
  ok: boolean;
  projectSlug: string;
  created: boolean;
  projectPath: string;
  mediaDirs: string[];
}

export async function initProjectFolder(nameOrSlug: string): Promise<ProjectInitResponse> {
  const result = await runSingleFetch<ProjectInitResponse>(
    '/api/projects/init',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: nameOrSlug }),
    },
    'Proje klasörü hazırlama'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface SaveTimelineResponse {
  ok: boolean;
  projectSlug: string;
  projectPath: string;
  savedFiles: string[];
}

export async function saveProjectTimeline(
  projectSlug: string,
  payload: {
    timeline: ExportTimelinePayload;
    subtitlesSrt?: string | null;
    chaptersAss?: string | null;
    kineticSubtitlesAss?: string | null;
    transcriptJson?: { segments: TranscriptSegment[] } | Record<string, unknown> | null;
    transcriptSegments?: TranscriptSegment[] | null;
  }
): Promise<SaveTimelineResponse> {
  const result = await runSingleFetch<SaveTimelineResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/save-timeline`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'timeline.json kaydetme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface LocalLibraryStatusResponse {
  ok: boolean;
  exists: boolean;
  totalCount: number;
  videoCount: number;
  imageCount: number;
  landscapeCount: number;
  libraryPath: string;
}

export async function fetchLocalLibraryStatus(): Promise<LocalLibraryStatusResponse> {
  const result = await runSingleFetch<LocalLibraryStatusResponse>(
    '/api/local-library/status',
    { method: 'GET' },
    'Kişisel medya kütüphanesi durumu'
  );
  if (!result.ok) {
    return {
      ok: false,
      exists: false,
      totalCount: 0,
      videoCount: 0,
      imageCount: 0,
      landscapeCount: 0,
      libraryPath: 'media-library/local_library.json',
    };
  }
  return result.data;
}

export interface StockSearchResponse {
  ok: boolean;
  mediaKind: StockMediaKind;
  query: string;
  sourcesQueried: StockMediaSource[];
  warnings: string[];
  candidates: StockMediaCandidate[];
  results?: StockMediaCandidate[];
  totalAvailable?: number;
  filteredUsedCount?: number;
  page?: number;
  limit?: number;
  hasMore?: boolean;
}

export async function searchStockMedia(
  params: {
    mediaKind: StockMediaKind;
    query: string;
    count?: number;
    limit?: number;
    page?: number;
    includeLocalLibrary?: boolean;
    projectSlug?: string;
    sceneId?: string | number;
    excludeSceneId?: string | number;
    sceneOrderNumber?: number;
    usedMediaKeys?: string[];
    excludeCandidateIds?: string[];
  },
  studioFlow?: Pick<StudioFlowSettings, 'pexelsApiKey' | 'pixabayApiKey'>
): Promise<StockSearchResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (studioFlow?.pexelsApiKey?.trim()) {
    headers['x-pexels-key'] = studioFlow.pexelsApiKey.trim();
  }
  if (studioFlow?.pixabayApiKey?.trim()) {
    headers['x-pixabay-key'] = studioFlow.pixabayApiKey.trim();
  }
  const result = await runSingleFetch<StockSearchResponse>(
    '/api/stock/search',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
    },
    'Stok medya araması'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface StockDownloadResponse {
  ok: boolean;
  projectSlug: string;
  relativePath: string;
  filename: string;
  previewUrl: string;
  sizeBytes: number;
  contentType: string;
  sourceId?: string;
  sourceFile?: string;
}

export class StockDuplicateMediaError extends Error {
  code = 'DUPLICATE_MEDIA_IN_PROJECT';
  status = 409;
  usedInSceneNumber?: number;

  constructor(message: string, usedInSceneNumber?: number) {
    super(message);
    this.name = 'StockDuplicateMediaError';
    this.usedInSceneNumber = usedInSceneNumber;
  }
}

export async function downloadStockMedia(params: {
  projectSlug: string;
  downloadUrl: string;
  mediaKind: StockMediaKind;
  sceneOrderNumber: number;
  sceneId?: string | number;
  excludeSceneId?: string | number;
  candidateId?: string;
  filename?: string;
  source?: StockMediaSource;
  suffix?: string;
  usedMediaKeys?: string[];
}): Promise<StockDownloadResponse> {
  const result = await runSingleFetch<StockDownloadResponse>(
    '/api/stock/download',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    'Stok medya indirme'
  );
  if (!result.ok) {
    if (result.status === 409 || result.code === 'DUPLICATE_MEDIA_IN_PROJECT') {
      throw new StockDuplicateMediaError(result.errorMessage, result.usedInSceneNumber);
    }
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface UploadedSceneMediaResponse extends StockDownloadResponse {
  durationSec?: number;
}

export async function uploadSceneMediaFile(params: {
  projectSlug: string;
  file: File;
  mediaKind: StockMediaKind;
  sceneOrderNumber: number;
  suffix?: string;
}): Promise<UploadedSceneMediaResponse> {
  const headers: Record<string, string> = {
    'Content-Type': params.file.type || 'application/octet-stream',
    'x-media-filename': encodeURIComponent(params.file.name),
    'x-media-kind': params.mediaKind,
    'x-scene-order': String(params.sceneOrderNumber),
  };
  if (params.suffix) {
    headers['x-clip-suffix'] = params.suffix;
  }
  const result = await runSingleFetch<UploadedSceneMediaResponse>(
    `/api/projects/${encodeURIComponent(params.projectSlug)}/upload-scene-media`,
    {
      method: 'POST',
      headers,
      body: params.file,
    },
    'Yerel sahne medyası yükleme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface AutoFillStockResultItem {
  sceneId: string;
  orderNumber: number;
  mediaType: 'stock_video' | 'stock_image' | 'motion_graphic' | 'ai_image';
  ok: boolean;
  filename?: string;
  previewUrl?: string;
  videoClips?: SceneVideoClip[];
  clipPreviewUrls?: string[];
  candidatesUsed?: Array<{
    id: string;
    source: StockMediaSource;
    title: string;
    author: string;
    license: string;
  }>;
  motionBackdropImagePath?: string;
  motionNeedsAiBackdrop?: boolean;
  convertedToAi?: boolean;
  convertedMediaType?: 'ai_image' | 'motion_graphic';
  convertedImagePrompt?: string;
  convertedMotionSpec?:
    | {
        template: 'parallax_stage';
        data: {
          title: string;
          subtitle: string;
          visualPrompt: string;
          needsAiBackdrop: true;
        };
      }
    | {
        template: 'living_photo';
        data: {
          era: string;
          title: string;
          subtitle: string;
          badgePosition: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right' | 'hidden';
          lightingTone: 'golden' | 'warm' | 'cool' | 'neutral';
          visualPrompt: string;
          imagePath?: string;
          needsAiBackdrop: boolean;
          actors: Array<Record<string, unknown>>;
        };
      };
  selectionSource?:
    | 'archive_ai_curator'
    | 'archive_keyword'
    | 'stock_vision_curator'
    | 'stock_legacy'
    | 'converted_ai_image'
    | 'converted_parallax_motion'
    | 'converted_living_photo_budget';
  curatorScore?: number;
  curatorReason?: string;
  atmosphereFxLayers?: string[];
  atmosphereFxOverride?: string;
  customSfx?: { path: string; label: string; volumeDb?: number } | null;
  extraSfx?: Array<{ path: string; label: string; volumeDb?: number }>;
  sfxVolumeDb?: number | null;
  muteAutoSfx?: boolean;
  sfxLocked?: boolean;
  plannedVisualFx?: string[];
  plannedSfx?: string[];
  error?: string;
}

export interface AutoFillProjectStockResponse {
  ok: boolean;
  projectSlug: string;
  filledCount: number;
  skippedCount: number;
  failedCount: number;
  motionBackdropArchiveCount?: number;
  motionBackdropQueuedAiCount?: number;
  archiveCuratedCount?: number;
  stockVisionSelectedCount?: number;
  convertedToAiImageCount?: number;
  convertedToMotionBackdropCount?: number;
  convertedToLivingPhotoCount?: number;
  aiCuratorUsed?: boolean;
  cancelled?: boolean;
  modelUsed?: string;
  summaryText?: string;
  warnings: string[];
  results: AutoFillStockResultItem[];
}

export async function autoFillProjectStock(
  projectSlug: string,
  scenes: TimelineScene[],
  studioFlow?: Pick<
    StudioFlowSettings,
    'pexelsApiKey' | 'pixabayApiKey' | 'preferLocalLibrary' | 'aiMediaCuratorEnabled'
  >,
  settings?: EditorSettings,
  options?: { signal?: AbortSignal; allowFlashFallback?: boolean }
): Promise<AutoFillProjectStockResponse> {
  const effectiveAllowFlash = resolveAllowFlashFallback(
    options?.allowFlashFallback,
    settings,
    true
  );
  const headers: Record<string, string> = settings
    ? buildLlmJsonHeaders(settings, { allowFlashFallback: effectiveAllowFlash })
    : {
        'Content-Type': 'application/json',
        'x-allow-flash-fallback': effectiveAllowFlash ? 'true' : 'false',
      };
  if (studioFlow?.pexelsApiKey?.trim()) {
    headers['x-pexels-key'] = studioFlow.pexelsApiKey.trim();
  }
  if (studioFlow?.pixabayApiKey?.trim()) {
    headers['x-pixabay-key'] = studioFlow.pixabayApiKey.trim();
  }
  const result = await runSingleFetch<AutoFillProjectStockResponse>(
    '/api/stock/auto-fill-project',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        projectSlug,
        preferLocalLibrary: studioFlow?.preferLocalLibrary !== false,
        aiMediaCuratorEnabled: studioFlow?.aiMediaCuratorEnabled !== false,
        allowFlashFallback: effectiveAllowFlash,
        ...(settings?.alignmentModel ? { model: settings.alignmentModel } : {}),
        scenes: scenes.map((sc) => ({
          id: sc.id,
          orderNumber: sc.orderNumber,
          cleanTitle: sc.cleanTitle,
          era: sc.era,
          matchedExcerpt: sc.matchedExcerpt,
          durationSec: sc.durationSec,
          mediaType: sc.mediaType,
          filename: sc.filename,
          videoClips: sc.videoClips,
          stockQueries: sc.stockQueries,
          imagePrompt: sc.imagePrompt,
          motionSpec: sc.motionSpec,
          status: sc.status,
        })),
      }),
    },
    'Otomatik stok medya doldurma',
    options?.signal
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
      partialResults: result.partialResults,
    });
  }
  return result.data;
}

export interface FillMultiClipsResultItem {
  sceneId: string;
  orderNumber: number;
  sceneDurationSec: number;
  previousDurationSec: number;
  newTotalDurationSec: number;
  addedCount: number;
  videoClips: SceneVideoClip[];
  clipPreviewUrls: string[];
  convertedToLivingPhoto?: boolean;
  convertedMediaType?: 'motion_graphic';
  convertedImagePrompt?: string;
  convertedMotionSpec?: AutoFillStockResultItem['convertedMotionSpec'];
  motionBackdropImagePath?: string;
  motionNeedsAiBackdrop?: boolean;
  selectionSource?: 'archive_ai_curator' | 'archive_keyword' | 'converted_living_photo_budget';
  curatorScore?: number;
  curatorReason?: string;
  note?: string;
}

export interface FillMultiClipsResponse {
  ok: boolean;
  projectSlug: string;
  checkedCount: number;
  shortScenesCount: number;
  updatedCount: number;
  addedClipsCount: number;
  convertedToLivingPhotoCount?: number;
  timelineSaved: boolean;
  aiCuratorUsed: boolean;
  cancelled?: boolean;
  modelUsed?: string;
  summaryText?: string;
  warnings: string[];
  results: FillMultiClipsResultItem[];
}

export async function fillShortVideoMultiClips(
  projectSlug: string,
  scenes: TimelineScene[],
  studioFlow?: Pick<StudioFlowSettings, 'aiMediaCuratorEnabled'>,
  settings?: EditorSettings,
  options?: { skipBudgetChecked?: boolean; signal?: AbortSignal; allowFlashFallback?: boolean }
): Promise<FillMultiClipsResponse> {
  const effectiveAllowFlash = resolveAllowFlashFallback(
    options?.allowFlashFallback,
    settings,
    true
  );
  const headers: Record<string, string> = settings
    ? buildLlmJsonHeaders(settings, { allowFlashFallback: effectiveAllowFlash })
    : {
        'Content-Type': 'application/json',
        'x-allow-flash-fallback': effectiveAllowFlash ? 'true' : 'false',
      };
  const result = await runSingleFetch<FillMultiClipsResponse>(
    '/api/stock/fill-multi-clips',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        projectSlug,
        aiMediaCuratorEnabled: studioFlow?.aiMediaCuratorEnabled !== false,
        ...(options?.skipBudgetChecked === true ? { skipBudgetChecked: true } : {}),
        allowFlashFallback: effectiveAllowFlash,
        ...(settings?.alignmentModel ? { model: settings.alignmentModel } : {}),
        scenes: scenes.map((sc) => ({
          id: sc.id,
          orderNumber: sc.orderNumber,
          cleanTitle: sc.cleanTitle,
          era: sc.era,
          matchedExcerpt: sc.matchedExcerpt,
          durationSec: sc.durationSec,
          mediaType: sc.mediaType,
          filename: sc.filename,
          videoClips: sc.videoClips,
          stockQueries: sc.stockQueries,
          imagePrompt: sc.imagePrompt,
          ...(sc.clipBudgetChecked === true ? { clipBudgetChecked: true } : {}),
        })),
      }),
    },
    'Kısa videolara 2. klip ekleme',
    options?.signal
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
      partialResults: result.partialResults,
    });
  }
  return result.data;
}

export interface PendingMediaIntakeSample {
  filename: string;
  relativePath: string;
  source: 'ai_archive' | 'manual';
  mediaKind: 'image' | 'video';
  hasMeta: boolean;
  projectSlug?: string;
}

export interface PendingMediaIntakeResponse {
  ok: boolean;
  pendingCount: number;
  manualReviewCount?: number;
  totalPendingCount?: number;
  aiArchiveCount: number;
  manualCount: number;
  pendingSignature?: string;
  existingCategories?: string[];
  samples: PendingMediaIntakeSample[];
}

export interface AutoClassifyMediaIntakeDetail {
  originalPath: string;
  filename: string;
  sha256: string;
  source: 'ai_archive' | 'manual';
  action: 'moved' | 'deduplicated' | 'manual_review' | 'deferred_llm_offline' | 'error';
  category?: string;
  targetPath?: string;
  targetFilename?: string;
  tags?: string[];
  confidence?: number;
  reason?: string;
}

export interface AutoClassifyMediaIntakeResponse {
  ok: boolean;
  status: 'completed' | 'nothing_pending' | 'partial_manual_review' | 'deferred_llm_offline';
  processed?: number;
  moved: number;
  deduplicated: number;
  manualReviewNeeded: number;
  skippedManualReview?: number;
  failedCount?: number;
  pendingCount: number;
  remainingPendingCount?: number;
  manualReviewCount?: number;
  attemptedRelPaths?: string[];
  deferredLlmOffline: boolean;
  modelUsed: string;
  warningMessage?: string;
  details: AutoClassifyMediaIntakeDetail[];
}

export async function fetchPendingMediaIntake(
  signal?: AbortSignal
): Promise<PendingMediaIntakeResponse> {
  const result = await runSingleFetch<PendingMediaIntakeResponse>(
    '/api/media/pending-intake',
    {
      method: 'GET',
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
    },
    'Bekleyen medya intake taraması',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function autoClassifyMediaIntake(
  settings?: EditorSettings,
  signal?: AbortSignal,
  options?: {
    maxItems?: number;
    includeManualReview?: boolean;
    excludeRelPaths?: string[];
    allowFlashFallback?: boolean;
  }
): Promise<AutoClassifyMediaIntakeResponse> {
  const effectiveAllowFlash = resolveAllowFlashFallback(
    options?.allowFlashFallback,
    settings,
    true
  );
  const headers: Record<string, string> = settings
    ? buildLlmJsonHeaders(settings, { allowFlashFallback: effectiveAllowFlash })
    : {
        'Content-Type': 'application/json',
        'x-allow-flash-fallback': effectiveAllowFlash ? 'true' : 'false',
      };
  // Smart v5.2.9 router: Hydrogen -> gemini-3.8-flash (when enabled) -> Colab qwen4:latest
  if (
    settings?.llmProvider !== 'custom_openai' &&
    settings?.llmProvider !== 'custom_with_gemini_fallback'
  ) {
    headers['x-llm-provider'] = 'gemini_with_custom_fallback';
  }

  const bodyPayload: Record<string, unknown> = { allowFlashFallback: effectiveAllowFlash };
  if (typeof options?.maxItems === 'number' && Number.isFinite(options.maxItems) && options.maxItems > 0) {
    bodyPayload.maxItems = Math.max(1, Math.min(50, Math.floor(options.maxItems)));
  }
  if (options?.includeManualReview === true) {
    bodyPayload.includeManualReview = true;
  }
  if (Array.isArray(options?.excludeRelPaths) && options.excludeRelPaths.length > 0) {
    bodyPayload.excludeRelPaths = options.excludeRelPaths;
  }

  const result = await runSingleFetch<AutoClassifyMediaIntakeResponse>(
    '/api/media/auto-classify-intake',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyPayload),
    },
    'Otonom medya tasnifi',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface ResetProjectPlanMediaResponse {
  ok: boolean;
  projectSlug: string;
  existed: boolean;
  deletedFilesCount: number;
  removedTimelineJson: boolean;
  projectPath: string;
  backedUpAiImages?: number;
  skippedDuplicateAiImages?: number;
  backupDir?: string;
  intakeAutoClassify?: AutoClassifyMediaIntakeResponse;
}

export async function resetProjectPlanMedia(
  projectSlug: string,
  options?: {
    backupAiImagesToLibrary?: boolean;
    autoClassify?: boolean;
    settings?: EditorSettings;
    allowFlashFallback?: boolean;
  }
): Promise<ResetProjectPlanMediaResponse> {
  const backupAiImagesToLibrary = options?.backupAiImagesToLibrary !== false;
  const autoClassify = options?.autoClassify !== false;
  const effectiveAllowFlash = resolveAllowFlashFallback(
    options?.allowFlashFallback,
    options?.settings,
    true
  );
  const headers: Record<string, string> = options?.settings
    ? buildLlmJsonHeaders(options.settings, { allowFlashFallback: effectiveAllowFlash })
    : {
        'Content-Type': 'application/json',
        'x-allow-flash-fallback': effectiveAllowFlash ? 'true' : 'false',
      };
  if (
    options?.settings?.llmProvider !== 'custom_openai' &&
    options?.settings?.llmProvider !== 'custom_with_gemini_fallback'
  ) {
    headers['x-llm-provider'] = 'gemini_with_custom_fallback';
  }

  const result = await runSingleFetch<ResetProjectPlanMediaResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/reset-plan-media`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        backupAiImagesToLibrary,
        autoClassify,
        allowFlashFallback: effectiveAllowFlash,
      }),
    },
    'Plan ve medya sıfırlama'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface StudioDefaultsResponse {
  ok: boolean;
  hasPersistedFile: boolean;
  defaults: StudioDefaults;
}

export async function fetchStudioDefaults(): Promise<StudioDefaultsResponse> {
  const result = await runSingleFetch<StudioDefaultsResponse>(
    '/api/studio-defaults',
    { method: 'GET' },
    'Stüdyo varsayılanlarını okuma'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function saveStudioDefaults(
  patch: Partial<StudioDefaults>
): Promise<{ ok: boolean; defaults: StudioDefaults }> {
  const result = await runSingleFetch<{ ok: boolean; defaults: StudioDefaults }>(
    '/api/studio-defaults',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
    'Stüdyo varsayılanlarını kaydetme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// Faz 3B: Motion Graphic Render, Custom Motion HTML, Local SFX & Render Script
// ---------------------------------------------------------------------------

export interface RenderedMotionSceneInfo {
  id?: string;
  orderNumber: number;
  template: string;
  renderedPath: string;
  previewUrl: string;
  videoClips: SceneVideoClip[];
  status: 'ready' | 'pending' | 'error';
}

export interface RenderMotionResponse {
  ok: boolean;
  projectSlug: string;
  renderedCount: number;
  renderedScenes: RenderedMotionSceneInfo[];
  logs?: string;
}

export async function renderProjectMotionGraphics(
  projectSlug: string,
  payload: {
    timeline?: ExportTimelinePayload;
    sceneId?: string | number;
    force?: boolean;
  },
  settings?: EditorSettings,
  options?: { signal?: AbortSignal; allowFlashFallback?: boolean }
): Promise<RenderMotionResponse> {
  const effectiveAllowFlash = resolveAllowFlashFallback(
    options?.allowFlashFallback,
    settings,
    true
  );
  const headers = settings
    ? buildLlmJsonHeaders(settings, { allowFlashFallback: effectiveAllowFlash })
    : {
        'Content-Type': 'application/json',
        'x-allow-flash-fallback': effectiveAllowFlash ? 'true' : 'false',
      };
  const result = await runSingleFetch<RenderMotionResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/render-motion`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    'Animasyon render',
    options?.signal
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
      partialResults: result.partialResults,
    });
  }
  return result.data;
}

export interface MotionBatchFailedItem {
  sceneId?: string;
  orderNumber: number;
  label: string;
  error: string;
}

export interface MotionBatchJobStatus {
  projectSlug: string;
  status: 'idle' | 'running' | 'completed' | 'cancelled' | 'error';
  total: number;
  alreadyReadyCount: number;
  pendingTotal: number;
  completed: number;
  succeeded: number;
  failed: number;
  concurrency: number;
  percent: number;
  etaSeconds: number | null;
  activeLabels: string[];
  lastCompletedLabel: string | null;
  counterLabel: string;
  renderedScenes: RenderedMotionSceneInfo[];
  failedItems: MotionBatchFailedItem[];
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface MotionBatchResponse {
  ok: boolean;
  alreadyRunning?: boolean;
  cancelled?: boolean;
  job: MotionBatchJobStatus;
}

export async function startMotionBatchRender(
  projectSlug: string,
  payload: {
    timeline?: ExportTimelinePayload;
    force?: boolean;
    sceneIds?: string[];
  },
  settings?: EditorSettings,
  options?: { allowFlashFallback?: boolean }
): Promise<MotionBatchResponse> {
  const effectiveAllowFlash = resolveAllowFlashFallback(
    options?.allowFlashFallback,
    settings,
    true
  );
  const headers = settings
    ? buildLlmJsonHeaders(settings, { allowFlashFallback: effectiveAllowFlash })
    : {
        'Content-Type': 'application/json',
        'x-allow-flash-fallback': effectiveAllowFlash ? 'true' : 'false',
      };
  const result = await runSingleFetch<MotionBatchResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/render-motion-batch`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    'Toplu animasyon render başlatma'
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
      partialResults: result.partialResults,
    });
  }
  return result.data;
}

export async function getMotionBatchStatus(
  projectSlug: string
): Promise<MotionBatchResponse> {
  const result = await runSingleFetch<MotionBatchResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/motion-batch-status`,
    { method: 'GET' },
    'Toplu animasyon durum sorgulama',
    undefined,
    { isBackgroundPoll: true }
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function fetchProjectAnimationsFingerprintStatus(
  projectSlug: string
): Promise<ProjectAnimationsFingerprintResponse> {
  const result = await runSingleFetch<ProjectAnimationsFingerprintResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/animations/fingerprint-status`,
    { method: 'GET' },
    'Animasyon parmak izi kontrolü',
    undefined,
    { isBackgroundPoll: true }
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function cancelMotionBatchRender(
  projectSlug: string
): Promise<MotionBatchResponse> {
  const result = await runSingleFetch<MotionBatchResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/motion-batch-cancel`,
    { method: 'POST' },
    'Toplu animasyon render iptali'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface GroundAnnotatedPhotoCallout {
  x: number;
  y: number;
  label: string;
  detail?: string;
}

export interface GroundAnnotatedPhotoResponse {
  ok: boolean;
  callouts: GroundAnnotatedPhotoCallout[];
  guideEnabled: boolean;
  visionGrounded: boolean;
  modelUsed: string;
  reason?: string;
}

export async function groundAnnotatedPhotoCalloutsApi(
  settings: EditorSettings,
  payload: {
    projectSlug?: string;
    sceneId?: string | number;
    imagePath?: string;
    imageDataUri?: string;
    narration?: string;
    matchedExcerpt?: string;
    title?: string;
    era?: string;
    existingCallouts?: Array<{ label?: string; detail?: string }>;
  }
): Promise<GroundAnnotatedPhotoResponse> {
  const headers = buildLlmJsonHeaders(settings);
  const result = await runSingleFetch<GroundAnnotatedPhotoResponse>(
    '/api/motion/ground-callouts',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...payload,
        model: settings.alignmentModel || 'gemini-4-helium',
      }),
    },
    'Vision hedef noktası tespiti'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface GenerateCustomMotionHtmlResponse {
  ok: boolean;
  html: string;
  modelUsed: string;
  relativePath?: string;
  usesSceneImage?: boolean;
}

export async function generateCustomMotionHtmlWithAi(
  settings: EditorSettings,
  payload: {
    projectSlug?: string;
    sceneId?: string | number;
    orderNumber?: number;
    title: string;
    era?: string;
    transcriptExcerpt?: string;
    durationSec?: number;
    imagePath?: string;
    visualPrompt?: string;
  }
): Promise<GenerateCustomMotionHtmlResponse> {
  const headers = buildLlmJsonHeaders(settings);
  const result = await runSingleFetch<GenerateCustomMotionHtmlResponse>(
    '/api/generate-custom-motion-html',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...payload,
        model: settings.alignmentModel || 'gemini-4-helium',
      }),
    },
    'AI özel animasyon HTML üretimi'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface SaveCustomMotionHtmlResponse {
  ok: boolean;
  projectSlug: string;
  filename: string;
  relativePath: string;
}

export async function saveCustomMotionHtml(
  projectSlug: string,
  payload: {
    sceneId?: string | number;
    orderNumber?: number;
    html: string;
  }
): Promise<SaveCustomMotionHtmlResponse> {
  const result = await runSingleFetch<SaveCustomMotionHtmlResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/save-custom-motion-html`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Özel animasyon HTML kaydetme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface FetchCustomMotionHtmlResponse {
  ok: boolean;
  projectSlug: string;
  sceneId: string;
  filename: string;
  relativePath: string;
  html: string;
  source: 'file' | 'inline' | 'none';
  found?: boolean;
}

export async function fetchCustomMotionHtml(  projectSlug: string,
  sceneId: string | number,
  customHtmlPath?: string
): Promise<FetchCustomMotionHtmlResponse> {
  const qs = customHtmlPath?.trim()
    ? `?customHtmlPath=${encodeURIComponent(customHtmlPath.trim())}`
    : '';
  const result = await runSingleFetch<FetchCustomMotionHtmlResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/custom-motion-html/${encodeURIComponent(String(sceneId))}${qs}`,
    { method: 'GET' },
    'Özel animasyon HTML okuma'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface UpdateCustomMotionHtmlResponse {
  ok: boolean;
  projectSlug: string;
  sceneId: string;
  filename: string;
  relativePath: string;
  timelineUpdated: boolean;
}

export async function updateCustomMotionHtml(
  projectSlug: string,
  sceneId: string | number,
  payload: {
    html: string;
    orderNumber?: number;
    customHtmlPath?: string;
  }
): Promise<UpdateCustomMotionHtmlResponse> {
  const result = await runSingleFetch<UpdateCustomMotionHtmlResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/custom-motion-html/${encodeURIComponent(String(sceneId))}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Özel animasyon HTML güncelleme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface SfxAssetInfo {
  name: string;
  sizeBytes: number;
  url: string;
}

export interface SfxListResponse {
  ok: boolean;
  files: SfxAssetInfo[];
}

export async function fetchAvailableSfxList(): Promise<SfxAssetInfo[]> {
  const result = await runSingleFetch<SfxListResponse>(
    '/api/sfx/list',
    { method: 'GET' },
    'SFX listesi'
  );
  if (!result.ok) {
    return [];
  }
  return Array.isArray(result.data.files) ? result.data.files : [];
}

export async function fetchLatestRenderScript(): Promise<string | null> {
  try {
    const res = await fetch('/api/render-script', { credentials: 'same-origin' });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.trim() || /^\s*<!doctype\s+html|^\s*<html/i.test(text)) {
      return null;
    }
    return text;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Faz 4B: AIStudioBot Sync, Audio Upload, 1-Click Final Render & Folder Open
// ---------------------------------------------------------------------------

export interface SyncedTimelineSceneInfo {
  id?: string;
  orderNumber: number;
  mediaType: string;
  filename: string;
  imagePath?: string;
  motionBackdropImagePath?: string;
  videoClips?: SceneVideoClip[];
  previewUrl: string | null;
  clipPreviewUrls: string[];
  existsOnDisk: boolean;
  staleMotionBackdrop?: boolean;
  status: 'ready' | 'pending' | 'error';
}

export interface LoadProjectTimelineResponse {
  ok: boolean;
  projectSlug: string;
  exists: boolean;
  timeline: Record<string, unknown> | null;
  syncedScenes: SyncedTimelineSceneInfo[];
  readyAiImageCount: number;
  readyAiVideoCount: number;
  detectedAudioFile: string | null;
  hasServerAudio?: boolean;
  motionThemeId?: MotionThemeId;
  visualMoodPreset?: VisualMoodPreset;
  culturalMotif?: CulturalMotifId;
  selectiveSubtitles?: DialogueSubtitleEntry[];
  dialogueSubtitles?: DialogueSubtitleEntry[];
  hasDiskSubtitlesSrt?: boolean;
  legacyFullTranscriptSrtIgnored?: boolean;
  burnSubtitles?: boolean;
  subtitleSyncOffsetSec?: number;
  transcriptSegments?: TranscriptSegment[];
  kineticSubtitleMode?: KineticSubtitleMode;
  kineticHighlightSelection?: KineticHighlightSelectionMap;
  hasDiskKineticSubtitlesAss?: boolean;
  recoveredKineticHighlightCount?: number;
  audioStreamUrl?: string | null;
}

export function buildProjectAudioUrl(projectSlug: string, cacheBust?: number | string): string {
  const base = `/api/projects/${encodeURIComponent(projectSlug)}/audio`;
  return cacheBust !== undefined ? `${base}?v=${encodeURIComponent(String(cacheBust))}` : base;
}

export async function fetchProjectAudioAsFile(
  projectSlug: string,
  preferredFileName?: string
): Promise<File> {
  const safeSlug = projectSlug.trim();
  if (!safeSlug) {
    throw new Error('Proje kimliği olmadan sunucu sesi alınamadı.');
  }
  const url = buildProjectAudioUrl(safeSlug, Date.now());
  const resp = await fetch(url, { method: 'GET' });
  if (!resp.ok) {
    throw new Error(`Sunucudaki proje sesi indirilemedi (HTTP ${resp.status}).`);
  }
  const blob = await resp.blob();
  const fallbackName = preferredFileName?.trim() || 'input.mp3';
  const mime =
    blob.type ||
    (fallbackName.toLowerCase().endsWith('.wav')
      ? 'audio/wav'
      : fallbackName.toLowerCase().endsWith('.m4a')
        ? 'audio/mp4'
        : 'audio/mpeg');
  return new File([blob], fallbackName, { type: mime });
}

export async function loadProjectTimeline(
  projectSlug: string
): Promise<LoadProjectTimelineResponse> {
  const result = await runSingleFetch<LoadProjectTimelineResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/load-timeline`,
    { method: 'GET' },
    'Proje medyalarını senkronize etme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface SaveProjectMotionThemeResponse {
  ok: boolean;
  projectSlug: string;
  motionThemeId: MotionThemeId;
  theme: MotionThemePalette;
  updatedTimeline: boolean;
  templateMotionSceneIds: string[];
  allMotionSceneIds?: string[];
  customHtmlRethemedCount?: number;
}

export async function saveProjectMotionThemeApi(
  projectSlug: string,
  motionThemeId: MotionThemeId
): Promise<SaveProjectMotionThemeResponse> {
  const result = await runSingleFetch<SaveProjectMotionThemeResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/motion-theme`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ motionThemeId }),
    },
    'Proje broadcast temasını kaydetme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface SaveProjectVisualMoodResponse {
  ok: boolean;
  projectSlug: string;
  visualMoodPreset: VisualMoodPreset;
  updatedTimeline: boolean;
}

export async function saveProjectVisualMoodApi(
  projectSlug: string,
  visualMoodPreset: VisualMoodPreset
): Promise<SaveProjectVisualMoodResponse> {
  const result = await runSingleFetch<SaveProjectVisualMoodResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/visual-mood`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visualMoodPreset }),
    },
    'Proje görsel ruh halini kaydetme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface SaveProjectCulturalMotifResponse {
  ok: boolean;
  projectSlug: string;
  culturalMotif: CulturalMotifId;
  motif: CulturalMotifMeta;
  updatedTimeline: boolean;
  templateMotionSceneIds: string[];
  allMotionSceneIds?: string[];
  customHtmlRethemedCount?: number;
}

export async function saveProjectCulturalMotifApi(
  projectSlug: string,
  culturalMotif: CulturalMotifId
): Promise<SaveProjectCulturalMotifResponse> {
  const result = await runSingleFetch<SaveProjectCulturalMotifResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/cultural-motif`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ culturalMotif }),
    },
    'Proje kültürel motifini kaydetme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface SaveMotionBackdropAtomicResponse {
  ok: boolean;
  projectSlug: string;
  updated: boolean;
  sceneId?: string;
  orderNumber?: number;
  staleMotionBackdrop: boolean;
  previousBackdropPath: string | null;
  nextBackdropPath: string | null;
  backdropChanged: boolean;
}

export async function saveMotionBackdropAtomicApi(params: {
  projectSlug: string;
  sceneId: string;
  orderNumber?: number;
  motionSpec: SceneMotionSpec;
}): Promise<SaveMotionBackdropAtomicResponse> {
  const result = await runSingleFetch<SaveMotionBackdropAtomicResponse>(
    `/api/projects/${encodeURIComponent(params.projectSlug)}/scenes/${encodeURIComponent(params.sceneId)}/motion-backdrop`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderNumber: params.orderNumber,
        motionSpec: params.motionSpec,
      }),
    },
    'Animasyon arka planını atomik kaydetme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface AlignQaChapterCutResponse {
  ok: boolean;
  projectSlug: string;
  sceneIndex: number;
  orderNumber: number;
  previousSec: number;
  appliedSec: number;
  chapterTitles: ChapterTitleEntry[];
  updatedScenes: Array<Record<string, unknown>>;
}

export async function alignQaChapterCutApi(payload: {
  projectSlug: string;
  sceneIndex: number;
  suggestedSec: number;
  currentCutSec?: number;
  chapterTitle?: string;
  issueId?: string;
}): Promise<AlignQaChapterCutResponse> {
  const result = await runSingleFetch<AlignQaChapterCutResponse>(
    '/api/qa/align-chapter-cut',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Bölüm kesimini sessizliğe hizalama'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface SaveProjectAudioResponse {
  ok: boolean;
  projectSlug: string;
  audioFilename: string;
  sizeBytes: number;
}

export async function saveProjectAudio(
  projectSlug: string,
  audioFile: File
): Promise<SaveProjectAudioResponse> {
  const result = await runSingleFetch<SaveProjectAudioResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/save-audio`,
    {
      method: 'POST',
      headers: {
        'Content-Type': audioFile.type || 'application/octet-stream',
        'x-audio-filename': encodeURIComponent(audioFile.name),
      },
      body: audioFile,
    },
    'Orijinal ses dosyasını kaydetme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface FinalRenderJobStatus {
  projectSlug: string;
  status: 'idle' | 'running' | 'paused' | 'cancelled' | 'done' | 'error';
  startedAt: string | null;
  finishedAt: string | null;
  progressPct: number;
  phase?: 1 | 2 | 3 | null;
  phaseLabel?: string | null;
  etaSec?: number | null;
  lastLogAt?: number | null;
  etaText: string;
  currentStage: string;
  logs: string[];
  outputFile: string | null;
  outputPath: string | null;
  outputSizeBytes: number | null;
  error: string | null;
  exitCode: number | null;
  canResume?: boolean;
  resumableScenesCount?: number;
  resumableTotalScenes?: number;
}

export interface FinalRenderStatusResponse {
  ok: boolean;
  started?: boolean;
  paused?: boolean;
  cancelled?: boolean;
  job: FinalRenderJobStatus;
}

export interface ActiveFinalRenderResponse {
  ok: boolean;
  activeJob: FinalRenderJobStatus | null;
}

export async function startFinalProjectRender(
  projectSlug: string,
  payload: {
    timeline?: ExportTimelinePayload;
    subtitlesSrt?: string | null;
    chaptersAss?: string | null;
    kineticSubtitlesAss?: string | null;
    introPlacement?: 'start' | 'after_hook';
    chapterPauseSec?: number;
    atmosphereFxMode?: AtmosphereFxMode;
    ambienceAudioEnabled?: boolean;
    enableMicroSfx?: boolean;
    cpu?: boolean;
    videoEncoderMode?: VideoEncoderMode;
    noSfx?: boolean;
    noAiAudio?: boolean;
    workers?: number;
    resume?: boolean;
  }
): Promise<FinalRenderStatusResponse> {
  const result = await runSingleFetch<FinalRenderStatusResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/render-final`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    payload.resume ? 'Final 1080p render devam ettirme' : 'Final 1080p render başlatma'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function pauseFinalProjectRender(
  projectSlug: string
): Promise<FinalRenderStatusResponse> {
  const result = await runSingleFetch<FinalRenderStatusResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/render-pause`,
    { method: 'POST' },
    'Render duraklatma'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function cancelFinalProjectRender(
  projectSlug: string
): Promise<FinalRenderStatusResponse> {
  const result = await runSingleFetch<FinalRenderStatusResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/render-cancel`,
    { method: 'POST' },
    'Render iptal etme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function fetchFinalRenderStatus(
  projectSlug: string
): Promise<FinalRenderStatusResponse> {
  const result = await runSingleFetch<FinalRenderStatusResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/render-status`,
    { method: 'GET' },
    'Render durum sorgulama'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function fetchActiveFinalRender(
  projectSlug?: string
): Promise<ActiveFinalRenderResponse> {
  const qs =
    projectSlug && projectSlug.trim()
      ? `?projectSlug=${encodeURIComponent(projectSlug.trim())}`
      : '';
  const result = await runSingleFetch<ActiveFinalRenderResponse>(
    `/api/render/active${qs}`,
    { method: 'GET' },
    'Aktif render durumu'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface OpenOutputFolderResponse {
  ok: boolean;
  projectSlug: string;
  openedPath: string;
}

export async function openProjectOutputFolder(
  projectSlug: string
): Promise<OpenOutputFolderResponse> {
  const result = await runSingleFetch<OpenOutputFolderResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/open-output-folder`,
    { method: 'POST' },
    'Çıktı klasörünü açma'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// Cila 3A: One-Click AIStudioBot Autopilot (Auto Chrome CDP Launch/Close)
// ---------------------------------------------------------------------------

export type AiStudioBotTask = 'images' | 'videos' | 'all';
export type AiStudioBotImagePlatform = 'aistudio' | 'gemini';
export type AiStudioBotVideoModel = 'omni' | 'veo';
export type AiStudioBotJobStatus =
  | 'idle'
  | 'launching_chrome'
  | 'running'
  | 'done'
  | 'error'
  | 'stopped';

export interface AiStudioBotJobState {
  projectSlug: string;
  status: AiStudioBotJobStatus;
  task: AiStudioBotTask;
  imagePlatform: AiStudioBotImagePlatform;
  videoModel: AiStudioBotVideoModel;
  autoCloseChrome: boolean;
  weLaunchedChrome: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  lastActivityAt?: number | null;
  currentStage: string;
  activeSceneLine: string;
  generatedImagesCount: number;
  generatedVideosCount: number;
  readyCount?: number | null;
  totalCount?: number | null;
  missingCount?: number | null;
  fallbackUsed?: boolean;
  quotaHit?: boolean;
  logs: string[];
  error: string | null;
  exitCode: number | null;
}

export interface AiStudioBotStatusResponse {
  ok: boolean;
  started?: boolean;
  stopped?: boolean;
  message?: string;
  job: AiStudioBotJobState;
}

export async function runProjectAiStudioBot(
  projectSlug: string,
  payload: {
    task: AiStudioBotTask;
    mode?: 'image' | 'video';
    imagePlatform?: AiStudioBotImagePlatform;
    videoModel?: AiStudioBotVideoModel;
    autoCloseChrome?: boolean;
    videoJobs?: OmniVideoJobSpec[];
    videoJobsPath?: string;
    timeline?: ExportTimelinePayload;
    subtitlesSrt?: string | null;
    chaptersAss?: string | null;
    kineticSubtitlesAss?: string | null;
  }
): Promise<AiStudioBotStatusResponse> {
  const result = await runSingleFetch<AiStudioBotStatusResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/run-aistudiobot`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'AIStudioBot otopilot başlatma'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface AutopilotProgressSnapshot {
  active: boolean;
  taskId?: string;
  phase?: string;
  completed: number;
  total: number;
  batchIndex?: number;
  totalBatches?: number;
  stageProgress?: number;
  currentItem?: string;
  startedAt?: number;
  updatedAt?: number;
  etaSeconds?: number | null;
}

/**
 * Silently polls backend in-memory live autopilot progress for a project slug.
 * Never throws or spams console/server logs on transient polling errors.
 */
export async function getAutopilotProgress(
  projectSlug: string
): Promise<AutopilotProgressSnapshot | null> {
  const cleanSlug = String(projectSlug || '').trim();
  if (!cleanSlug) return null;
  try {
    const result = await runSingleFetch<AutopilotProgressSnapshot & { ok?: boolean }>(
      `/api/projects/${encodeURIComponent(cleanSlug)}/autopilot-progress`,
      { method: 'GET' },
      'Otopilot canlı ilerleme sorgusu',
      undefined,
      { isBackgroundPoll: true }
    );
    if (!result.ok) return null;
    const d = result.data;
    return {
      active: Boolean(d.active),
      ...(d.taskId ? { taskId: String(d.taskId) } : {}),
      ...(d.phase ? { phase: String(d.phase) } : {}),
      completed: Number.isFinite(Number(d.completed)) ? Math.max(0, Number(d.completed)) : 0,
      total: Number.isFinite(Number(d.total)) ? Math.max(0, Number(d.total)) : 0,
      ...(typeof d.batchIndex === 'number' ? { batchIndex: d.batchIndex } : {}),
      ...(typeof d.totalBatches === 'number' ? { totalBatches: d.totalBatches } : {}),
      ...(typeof d.stageProgress === 'number' ? { stageProgress: d.stageProgress } : {}),
      ...(d.currentItem ? { currentItem: String(d.currentItem) } : {}),
      ...(typeof d.startedAt === 'number' ? { startedAt: d.startedAt } : {}),
      ...(typeof d.updatedAt === 'number' ? { updatedAt: d.updatedAt } : {}),
      etaSeconds:
        typeof d.etaSeconds === 'number' && Number.isFinite(d.etaSeconds) ? d.etaSeconds : null,
    };
  } catch {
    return null;
  }
}

export async function cancelProjectAutopilot(
  projectSlug: string
): Promise<{ ok: boolean; cancelled: boolean; abortedCount?: number }> {
  const cleanSlug = String(projectSlug || '').trim();
  if (!cleanSlug) return { ok: false, cancelled: false };
  try {
    const result = await runSingleFetch<{ ok: boolean; cancelled: boolean; abortedCount?: number }>(
      `/api/projects/${encodeURIComponent(cleanSlug)}/autopilot-cancel`,
      { method: 'POST' },
      'Otopilot backend iptal isteği'
    );
    if (!result.ok) return { ok: false, cancelled: false };
    return result.data;
  } catch {
    return { ok: false, cancelled: false };
  }
}

export async function fetchAiStudioBotStatus(
  projectSlug: string
): Promise<AiStudioBotStatusResponse> {
  const result = await runSingleFetch<AiStudioBotStatusResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/aistudiobot-status`,
    { method: 'GET' },
    'AIStudioBot durum sorgulama'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function stopProjectAiStudioBot(
  projectSlug: string
): Promise<AiStudioBotStatusResponse> {
  const result = await runSingleFetch<AiStudioBotStatusResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/stop-aistudiobot`,
    { method: 'POST' },
    'AIStudioBot durdurma'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// Modül 2A: ⭐ Kendi Arşivim Ön-Taraması (Eksik YZ Video / YZ Resim Sahneleri)
// ---------------------------------------------------------------------------
export interface FillMissingAiFromArchiveItem {
  sceneId: string;
  orderNumber: number;
  mediaType: 'ai_video' | 'ai_image' | 'motion_graphic';
  ok: boolean;
  filename?: string;
  previewUrl?: string;
  videoClips?: Array<{ path: string; durationSec?: number }>;
  motionBackdropImagePath?: string;
  motionNeedsAiBackdrop?: boolean;
  matchedTitle?: string;
  matchedCategory?: string;
  curatorScore?: number;
  curatorReason?: string;
}

export interface FillMissingAiFromArchiveResponse {
  ok: boolean;
  projectSlug: string;
  filledCount: number;
  skippedCount: number;
  unmatchedCount: number;
  motionBackdropQueuedAiCount?: number;
  libraryItemCount: number;
  aiCuratorUsed?: boolean;
  cancelled?: boolean;
  modelUsed?: string;
  warning?: string;
  warnings?: string[];
  results: FillMissingAiFromArchiveItem[];
}

export async function fillMissingAiScenesFromArchive(
  projectSlug: string,
  scenes: TimelineScene[],
  options?: {
    settings?: EditorSettings;
    aiMediaCuratorEnabled?: boolean;
    signal?: AbortSignal;
    allowFlashFallback?: boolean;
  }
): Promise<FillMissingAiFromArchiveResponse> {
  const effectiveAllowFlash = resolveAllowFlashFallback(
    options?.allowFlashFallback,
    options?.settings,
    true
  );
  const headers: Record<string, string> = options?.settings
    ? buildLlmJsonHeaders(options.settings, { allowFlashFallback: effectiveAllowFlash })
    : {
        'Content-Type': 'application/json',
        'x-allow-flash-fallback': effectiveAllowFlash ? 'true' : 'false',
      };
  const result = await runSingleFetch<FillMissingAiFromArchiveResponse>(
    '/api/local-library/fill-missing-ai-scenes',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        projectSlug,
        aiMediaCuratorEnabled: options?.aiMediaCuratorEnabled !== false,
        allowFlashFallback: effectiveAllowFlash,
        ...(options?.settings?.alignmentModel ? { model: options.settings.alignmentModel } : {}),
        scenes: scenes.map((sc) => ({
          id: sc.id,
          orderNumber: sc.orderNumber,
          cleanTitle: sc.cleanTitle,
          title: sc.cleanTitle,
          era: sc.era,
          matchedExcerpt: sc.matchedExcerpt,
          durationSec: sc.durationSec,
          mediaType: sc.mediaType,
          filename: sc.filename,
          videoClips: sc.videoClips,
          stockQueries: sc.stockQueries,
          imagePrompt: sc.imagePrompt,
          motionSpec: sc.motionSpec,
          status: sc.status,
        })),
      }),
    },
    'Kendi Arşivim eksik YZ sahneleri ön-taraması',
    options?.signal
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
      partialResults: result.partialResults,
    });
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// Modül 2B: 👁️ YZ Görsel Editörü — Doğal Medya Kalite & Uyum Denetçisi
// ---------------------------------------------------------------------------
export interface VisionAuditItem {
  sceneId: string;
  orderNumber: number;
  title: string;
  era: string;
  mediaType: 'stock_image' | 'stock_video';
  filename: string;
  previewUrl: string;
  score: number;
  reason: string;
  suggestedAction: 'keep' | 'replace_stock' | 'convert_to_ai';
  betterQuery: string;
}

export interface VisionAuditResponse {
  ok: boolean;
  projectSlug: string;
  auditedCount: number;
  flaggedCount: number;
  modelUsed: string;
  items: VisionAuditItem[];
}

export async function runVisionAuditNatural(
  projectSlug: string,
  scenes: TimelineScene[],
  settings: EditorSettings
): Promise<VisionAuditResponse> {
  const result = await runSingleFetch<VisionAuditResponse>(
    '/api/vision-audit-natural',
    {
      method: 'POST',
      headers: buildLlmJsonHeaders(settings),
      body: JSON.stringify({
        projectSlug,
        model: settings.alignmentModel || 'gemini-4-helium',
        scenes: scenes.map((sc) => ({
          id: sc.id,
          orderNumber: sc.orderNumber,
          cleanTitle: sc.cleanTitle,
          title: sc.cleanTitle,
          era: sc.era,
          mediaType: sc.mediaType,
          filename: sc.filename,
          videoClips: sc.videoClips,
          matchedExcerpt: sc.matchedExcerpt,
          stockQueries: sc.stockQueries,
          status: sc.status,
        })),
      }),
    },
    'YZ Görsel Editörü (Doğal Medya Denetimi)'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// Paket 3B: Persistent Channel Brand Logo, Intro/Outro Cache & Background Music
// ---------------------------------------------------------------------------
export interface BrandStatusResponse {
  ok: boolean;
  projectSlug?: string;
  hasProjectBrandConfig?: boolean;
  hasLogo: boolean;
  logoUrl: string | null;
  logoFilename: string | null;
  channelName?: string | null;
  musicTracks: BrandMusicTrackInfo[];
  defaults: BrandPackagingConfig;
}

export interface BrandUploadLogoResponse {
  ok: boolean;
  hasLogo: boolean;
  logoFilename: string;
  logoUrl: string;
  sizeBytes: number;
  defaults?: Partial<BrandPackagingConfig>;
}

export interface BrandUploadMusicResponse {
  ok: boolean;
  projectSlug?: string;
  track: BrandMusicTrackInfo;
  defaults?: Partial<BrandPackagingConfig>;
}

export interface BrandRenderClipsResponse {
  ok: boolean;
  introVideoPath: string | null;
  outroVideoPath: string | null;
  introCached: boolean;
  outroCached: boolean;
  introTemplateHash?: string;
  outroTemplateHash?: string;
  introSec: number;
  outroSec: number;
}

export async function fetchBrandStatus(projectSlug?: string): Promise<BrandStatusResponse> {
  const cleanSlug = String(projectSlug || '').trim();
  const qs = cleanSlug ? `?projectSlug=${encodeURIComponent(cleanSlug)}` : '';
  const result = await runSingleFetch<BrandStatusResponse>(
    `/api/brand/status${qs}`,
    {
      method: 'GET',
      ...(cleanSlug ? { headers: { 'x-project-slug': encodeURIComponent(cleanSlug) } } : {}),
    },
    'Marka varlıkları durumu'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function uploadBrandLogo(
  file: File,
  projectSlug?: string
): Promise<BrandUploadLogoResponse> {
  const cleanSlug = String(projectSlug || '').trim();
  const qs = cleanSlug ? `?projectSlug=${encodeURIComponent(cleanSlug)}` : '';
  const result = await runSingleFetch<BrandUploadLogoResponse>(
    `/api/brand/upload-logo${qs}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'x-logo-filename': encodeURIComponent(file.name || 'channel_logo.png'),
        ...(cleanSlug ? { 'x-project-slug': encodeURIComponent(cleanSlug) } : {}),
      },
      body: file,
    },
    'Kanal logosu yükleme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function uploadBrandMusic(
  file: File,
  projectSlug: string
): Promise<BrandUploadMusicResponse> {
  const cleanSlug = String(projectSlug || '').trim();
  if (!cleanSlug) {
    throw new Error('Fon müziği yüklemek için aktif bir proje gereklidir.');
  }
  const result = await runSingleFetch<BrandUploadMusicResponse>(
    `/api/brand/upload-music?projectSlug=${encodeURIComponent(cleanSlug)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'x-music-filename': encodeURIComponent(file.name || 'music.mp3'),
        'x-project-slug': encodeURIComponent(cleanSlug),
      },
      body: file,
    },
    'Fon müziği yükleme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function deleteBrandMusic(
  filename: string,
  projectSlug: string
): Promise<{ ok: boolean; deleted: string; defaults?: Partial<BrandPackagingConfig> }> {
  const cleanSlug = String(projectSlug || '').trim();
  if (!cleanSlug) {
    throw new Error('Fon müziği silmek için aktif bir proje gereklidir.');
  }
  const result = await runSingleFetch<{
    ok: boolean;
    deleted: string;
    defaults?: Partial<BrandPackagingConfig>;
  }>(
    `/api/brand/music/${encodeURIComponent(filename)}?projectSlug=${encodeURIComponent(cleanSlug)}`,
    {
      method: 'DELETE',
      headers: { 'x-project-slug': encodeURIComponent(cleanSlug) },
    },
    'Fon müziği silme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function saveBrandConfig(
  config: Partial<BrandPackagingConfig>,
  projectSlug?: string
): Promise<{ ok: boolean; projectSlug?: string; defaults: BrandPackagingConfig }> {
  const cleanSlug = String(projectSlug || '').trim();
  const qs = cleanSlug ? `?projectSlug=${encodeURIComponent(cleanSlug)}` : '';
  const result = await runSingleFetch<{
    ok: boolean;
    projectSlug?: string;
    defaults: BrandPackagingConfig;
  }>(
    `/api/brand/config${qs}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cleanSlug ? { 'x-project-slug': encodeURIComponent(cleanSlug) } : {}),
      },
      body: JSON.stringify({
        ...config,
        ...(cleanSlug ? { projectSlug: cleanSlug } : {}),
      }),
    },
    'Marka ayarlarını kaydetme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function renderBrandClips(payload: {
  projectSlug?: string;
  introEnabled: boolean;
  introSec: number;
  outroEnabled: boolean;
  outroSec: number;
  outroTitle?: string;
  outroSubtitle?: string;
  force?: boolean;
}): Promise<BrandRenderClipsResponse> {
  const result = await runSingleFetch<BrandRenderClipsResponse>(
    '/api/brand/render-clips',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Marka Intro/Outro klip hazırlama'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// Paket 3D: Real Local Cinematic SFX Library (sfx-library/ — 16 categories)
// ---------------------------------------------------------------------------
export interface SfxLibraryUploadResponse {
  ok: boolean;
  categoryId: string;
  file: SfxLibraryFileItem;
}

export async function fetchSfxLibraryStatus(): Promise<SfxLibraryStatusResponse> {
  const result = await runSingleFetch<SfxLibraryStatusResponse>(
    '/api/sfx-library/status',
    { method: 'GET' },
    'Gerçek SFX kütüphanesi durumu',
    undefined,
    { isBackgroundPoll: true }
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface SfxLibraryListResponse {
  ok: boolean;
  totalFiles: number;
  categories: string[];
  items: SfxLibraryEntryItem[];
}

export async function fetchSfxLibraryItems(): Promise<SfxLibraryListResponse> {
  const result = await runSingleFetch<SfxLibraryListResponse>(
    '/api/sfx-library',
    { method: 'GET' },
    'SFX kütüphanesi listesi',
    undefined,
    { isBackgroundPoll: true }
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export function getSfxPreviewUrl(relPath: string): string {
  return `/api/sfx-preview?path=${encodeURIComponent(relPath)}`;
}

export async function fetchUserSfxDefaults(): Promise<Record<string, number>> {
  const result = await runSingleFetch<{ ok: boolean; defaults?: Record<string, number> }>(
    '/api/sfx/user-defaults',
    { method: 'GET' },
    'Kullanıcı SFX varsayılanları',
    undefined,
    { isBackgroundPoll: true }
  );
  if (!result.ok) {
    return {};
  }
  return result.data?.defaults && typeof result.data.defaults === 'object'
    ? result.data.defaults
    : {};
}

export async function saveUserSfxDefault(
  relPath: string,
  volumeDb: number | null
): Promise<{ ok: boolean; key: string; volumeDb: number | null; defaults: Record<string, number> }> {
  const result = await runSingleFetch<{
    ok: boolean;
    key: string;
    volumeDb: number | null;
    defaults: Record<string, number>;
  }>(
    '/api/sfx/user-defaults',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: relPath, volumeDb }),
    },
    'Kullanıcı SFX varsayılanı kaydetme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function fetchAutoSfxPlanPreview(
  scenes: TimelineScene[]
): Promise<AutoSfxPlanPreviewItem[]> {
  const compactScenes = scenes.map((sc) => ({
    id: sc.id,
    orderNumber: sc.orderNumber,
    startSec: sc.startSec,
    durationSec: sc.durationSec,
    cleanTitle: sc.cleanTitle,
    matchedExcerpt: sc.matchedExcerpt,
    transcriptSnippet: sc.transcriptSnippet,
    mediaType: sc.mediaType,
    filename: sc.filename,
    muteAutoSfx: sc.muteAutoSfx === true,
    customSfx: sc.customSfx ?? null,
    motionSpec: sc.motionSpec
      ? {
          template: sc.motionSpec.template,
          customHtmlPath: sc.motionSpec.customHtmlPath,
          inlineHtml: sc.motionSpec.inlineHtml ? '1' : undefined,
        }
      : undefined,
  }));
  const result = await runSingleFetch<{ ok: boolean; scenes: AutoSfxPlanPreviewItem[] }>(
    '/api/sfx-plan-preview',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenes: compactScenes }),
    },
    'Otomatik SFX eşleşme önizlemesi',
    undefined,
    { isBackgroundPoll: true }
  );
  if (!result.ok) {
    return [];
  }
  return Array.isArray(result.data?.scenes) ? result.data.scenes : [];
}

export async function fetchAmbienceStatus(): Promise<AmbienceStatusResponse> {
  const result = await runSingleFetch<AmbienceStatusResponse>(
    '/api/sfx/ambience-status',
    { method: 'GET' },
    'Lokal ortam sesleri durumu',
    undefined,
    { isBackgroundPoll: true }
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function analyzePacingRadarApi(
  scenes: TimelineScene[]
): Promise<PacingRadarReport> {
  const compactScenes = scenes.map((sc) => ({
    id: sc.id,
    orderNumber: sc.orderNumber,
    startSec: sc.startSec,
    endSec: sc.endSec,
    durationSec: sc.durationSec,
    mediaType: sc.mediaType,
    filename: sc.filename,
    motionSpec: sc.motionSpec
      ? {
          template: sc.motionSpec.template,
          customHtmlPath: sc.motionSpec.customHtmlPath,
          inlineHtml: sc.motionSpec.inlineHtml ? '1' : undefined,
        }
      : undefined,
    videoClips: Array.isArray(sc.videoClips) && sc.videoClips.length > 0 ? [1] : undefined,
  }));
  const result = await runSingleFetch<PacingRadarReport>(
    '/api/pacing/analyze',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenes: compactScenes }),
    },
    'Görsel ritim analizi',
    undefined,
    { isBackgroundPoll: true }
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function uploadRealSfxFile(
  categoryId: string,
  file: File
): Promise<SfxLibraryUploadResponse> {
  const result = await runSingleFetch<SfxLibraryUploadResponse>(
    '/api/sfx-library/upload',
    {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'x-sfx-category': categoryId,
        'x-sfx-filename': encodeURIComponent(file.name || `${categoryId}.mp3`),
      },
      body: file,
    },
    'Gerçek SFX yükleme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function deleteRealSfxFile(
  categoryId: string,
  filename: string
): Promise<{ ok: boolean; categoryId: string; deleted: string }> {
  const result = await runSingleFetch<{ ok: boolean; categoryId: string; deleted: string }>(
    `/api/sfx-library/${encodeURIComponent(categoryId)}/${encodeURIComponent(filename)}`,
    { method: 'DELETE' },
    'Gerçek SFX silme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// v4.2-D: AI Forensic Quality Auditor API
// ---------------------------------------------------------------------------
export async function fetchQualityAuditState(
  projectSlug: string
): Promise<QualityAuditStateResponse> {
  const result = await runSingleFetch<QualityAuditStateResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/qa-audit`,
    { method: 'GET' },
    'YZ Son Kontrol durumu',
    undefined,
    { isBackgroundPoll: true }
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface StartQualityAuditResponse {
  ok: boolean;
  projectSlug: string;
  started?: boolean;
  alreadyRunning?: boolean;
  completed?: boolean;
  report?: QualityAuditReport | null;
  eraAnchor?: EraAnchorSheet | null;
  progress: QualityAuditProgress;
}

export async function startQualityAudit(
  projectSlug: string,
  settings: EditorSettings,
  options?: {
    scope?: QualityAuditScope;
    sceneIndices?: number[];
    forceRefreshAnchor?: boolean;
    localOnly?: boolean;
  }
): Promise<StartQualityAuditResponse> {
  // Never passes allowFlashFallback: true — strict Hydrogen -> Colab guardrail
  const headers = buildLlmJsonHeaders(settings);
  const result = await runSingleFetch<StartQualityAuditResponse>(
    `/api/projects/${encodeURIComponent(projectSlug)}/qa-audit/start`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        scope: options?.scope || 'all',
        ...(Array.isArray(options?.sceneIndices) ? { sceneIndices: options.sceneIndices } : {}),
        forceRefreshAnchor: options?.forceRefreshAnchor === true,
        localOnly: options?.localOnly === true,
      }),
    },
    'YZ Son Kontrol başlatma'
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
    });
  }
  return result.data;
}

export async function cancelQualityAudit(projectSlug: string): Promise<{
  ok: boolean;
  projectSlug: string;
  cancelled: boolean;
  progress: QualityAuditProgress;
}> {
  const result = await runSingleFetch<{
    ok: boolean;
    projectSlug: string;
    cancelled: boolean;
    progress: QualityAuditProgress;
  }>(
    `/api/projects/${encodeURIComponent(projectSlug)}/qa-audit/cancel`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    'YZ Son Kontrol iptal'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function clearQualityAuditReport(projectSlug: string): Promise<{
  ok: boolean;
  projectSlug: string;
  cleared: boolean;
  existed: boolean;
  report: null;
  eraAnchor: EraAnchorSheet | null;
  progress: QualityAuditProgress;
}> {
  const result = await runSingleFetch<{
    ok: boolean;
    projectSlug: string;
    cleared: boolean;
    existed: boolean;
    report: null;
    eraAnchor: EraAnchorSheet | null;
    progress: QualityAuditProgress;
  }>(
    `/api/projects/${encodeURIComponent(projectSlug)}/qa-audit`,
    { method: 'DELETE' },
    'YZ Son Kontrol raporunu temizleme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function toggleQualityAuditIssueDismissed(
  projectSlug: string,
  issueId: string,
  dismissed: boolean
): Promise<{
  ok: boolean;
  projectSlug: string;
  issue: QualityAuditIssue;
  report: QualityAuditReport;
}> {
  const result = await runSingleFetch<{
    ok: boolean;
    projectSlug: string;
    issue: QualityAuditIssue;
    report: QualityAuditReport;
  }>(
    `/api/projects/${encodeURIComponent(projectSlug)}/qa-audit/issues/${encodeURIComponent(issueId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dismissed }),
    },
    'QA bulgu güncelleme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

// =========================================================================
// v4.3-A — Evrensel Senaryo Mimarı Client API
// =========================================================================

export type ScriptArchitectTone =
  | 'auto'
  | 'history_myth'
  | 'science'
  | 'politics_news'
  | 'biography_story';

export interface ScriptClicheMatch {
  phrase: string;
  count: number;
}

export interface ScriptTtsIssue {
  kind: 'stage_direction' | 'markdown' | 'footnote' | 'url';
  label: string;
  count: number;
  samples: string[];
}

export interface ScriptHealthReport {
  wordCount: number;
  estimatedMinutes: number;
  chapterCount: number;
  chapterHeadings: string[];
  hookWords: number;
  hookStatus: 'ideal' | 'short' | 'long' | 'missing';
  clichesFound: ScriptClicheMatch[];
  totalClicheCount: number;
  ttsIssues: ScriptTtsIssue[];
  totalTtsIssueCount: number;
  targetWords?: number;
  targetDeviationPct?: number;
  status: 'clean' | 'warn' | 'issue';
  summary: string;
}

export interface ScriptPromptRequest {
  topic: string;
  targetWords: number;
  tone: ScriptArchitectTone;
  notes?: string;
  nextVideoBridge?: string;
}

export interface ScriptPromptResponse {
  ok: boolean;
  prompt: string;
  estimatedPromptTokens: number;
  targetWords: number;
  estimatedMinutes: number;
  tone: ScriptArchitectTone;
}

export async function compileScriptArchitectPrompt(
  payload: ScriptPromptRequest
): Promise<ScriptPromptResponse> {
  const result = await runSingleFetch<ScriptPromptResponse>(
    '/api/script/prompt',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Senaryo Mimarı prompt derleme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function analyzeScriptHealthApi(
  script: string,
  targetWords?: number,
  signal?: AbortSignal
): Promise<ScriptHealthReport> {
  const result = await runSingleFetch<{ ok: boolean } & ScriptHealthReport>(
    '/api/script/analyze',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        script,
        ...(typeof targetWords === 'number' && targetWords > 0 ? { targetWords } : {}),
      }),
    },
    'Senaryo sağlık analizi',
    signal,
    { isBackgroundPoll: true }
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function cleanScriptForTtsApi(
  script: string,
  targetWords?: number
): Promise<{ cleanedScript: string; health: ScriptHealthReport }> {
  const result = await runSingleFetch<{
    ok: boolean;
    cleanedScript: string;
    health: ScriptHealthReport;
  }>(
    '/api/script/clean-tts',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        script,
        ...(typeof targetWords === 'number' && targetWords > 0 ? { targetWords } : {}),
      }),
    },
    'TTS metin temizleme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return {
    cleanedScript: result.data.cleanedScript,
    health: result.data.health,
  };
}

export async function generateScriptWithStudioApi(
  payload: ScriptPromptRequest,
  settings: EditorSettings,
  signal?: AbortSignal
): Promise<{
  script: string;
  modelUsed: string;
  targetWords: number;
  estimatedMinutes: number;
  health: ScriptHealthReport;
}> {
  const headers = buildLlmJsonHeaders(settings);
  const result = await runSingleFetch<{
    ok: boolean;
    script: string;
    modelUsed: string;
    targetWords: number;
    estimatedMinutes: number;
    health: ScriptHealthReport;
  }>(
    '/api/script/generate',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    'Stüdyo içi senaryo üretimi',
    signal
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
    });
  }
  return result.data;
}

// =========================================================================
// v4.3-B — Yönetmen Komut Asistanı & QA Tek Tık Düzelt API İstemcisi
// =========================================================================

export async function interpretDirectorCommandApi(
  command: string,
  settings: EditorSettings,
  signal?: AbortSignal
): Promise<import('../types/editor').DirectorInterpretResponse> {
  const headers = buildLlmJsonHeaders(settings);
  const result = await runSingleFetch<import('../types/editor').DirectorInterpretResponse>(
    '/api/assistant/interpret',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ command }),
    },
    'Yönetmen Komut Asistanı',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function fixQaSceneHtmlApi(
  payload: {
    projectSlug: string;
    sceneIndex: number;
    issue?: Pick<
      import('../types/editor').QualityAuditIssue,
      'id' | 'category' | 'severity' | 'visualObservation' | 'evidence' | 'fixHint'
    >;
  },
  settings: EditorSettings,
  signal?: AbortSignal
): Promise<import('../types/editor').QaFixHtmlResponse> {
  const headers = buildLlmJsonHeaders(settings);
  const result = await runSingleFetch<import('../types/editor').QaFixHtmlResponse>(
    '/api/qa/fix-html',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    'QA HTML Otomatik Düzeltme',
    signal
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
    });
  }
  return result.data;
}

export async function revertQaSceneFixApi(payload: {
  projectSlug: string;
  sceneIndex: number;
  revertType: 'html' | 'media';
  previousHtml?: string;
  previousCustomHtmlPath?: string | null;
  previousInlineHtml?: string | null;
  previousRenderedPath?: string | null;
  previousMedia?: import('../types/editor').QaSceneMediaSnapshot;
}): Promise<import('../types/editor').QaRevertSceneResponse> {
  const result = await runSingleFetch<import('../types/editor').QaRevertSceneResponse>(
    '/api/qa/revert-scene',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'QA Sahne Geri Alma'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function suggestQaCleanMediaApi(payload: {
  projectSlug: string;
  sceneIndex: number;
  issue?: Pick<
    import('../types/editor').QualityAuditIssue,
    'id' | 'category' | 'severity' | 'visualObservation' | 'evidence' | 'fixHint'
  >;
}): Promise<import('../types/editor').QaSuggestMediaResponse> {
  const result = await runSingleFetch<import('../types/editor').QaSuggestMediaResponse>(
    '/api/qa/suggest-media',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'QA Temiz Medya Adayı Önerme'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function applyQaCleanMediaApi(payload: {
  projectSlug: string;
  sceneIndex: number;
  candidateId: string;
}): Promise<import('../types/editor').QaApplyMediaResponse> {
  const result = await runSingleFetch<import('../types/editor').QaApplyMediaResponse>(
    '/api/qa/apply-media',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'QA Temiz Medya Atama'
  );
  if (!result.ok) {
    if (result.status === 409 || result.code === 'DUPLICATE_MEDIA_IN_PROJECT') {
      throw new StockDuplicateMediaError(result.errorMessage, result.usedInSceneNumber);
    }
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function auditRenderedOutputMp4Api(payload: {
  projectSlug: string;
  mp4RelPath?: string;
}): Promise<{ ok: boolean; projectSlug: string; renderedMp4: import('../types/editor').RenderedOutputMp4Audit }> {
  const result = await runSingleFetch<{
    ok: boolean;
    projectSlug: string;
    renderedMp4: import('../types/editor').RenderedOutputMp4Audit;
  }>(
    '/api/qa/audit-output',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Final MP4 Yayın & Senkron Denetimi'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function autoFixSafeQaApi(
  payload: {
    projectSlug: string;
    confidenceThreshold?: number;
  },
  settings: EditorSettings,
  signal?: AbortSignal
): Promise<import('../types/editor').QaAutoFixSafeResponse> {
  const headers = buildLlmJsonHeaders(settings);
  const result = await runSingleFetch<import('../types/editor').QaAutoFixSafeResponse>(
    '/api/qa/auto-fix-safe',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    'Güvenli Otomatik Düzeltme Otopilotu',
    signal
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
    });
  }
  return result.data;
}

export async function revertQaBatchFixApi(payload: {
  projectSlug: string;
  batchId: string;
  previousSnapshots?: import('../types/editor').SafeAutoFixBatchSnapshot[];
}): Promise<import('../types/editor').QaRevertBatchResponse> {
  const result = await runSingleFetch<import('../types/editor').QaRevertBatchResponse>(
    '/api/qa/revert-batch',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Toplu QA Düzeltmelerini Geri Alma'
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export interface YoutubePackagerClientPayload {
  projectSlug?: string;
  projectTitle?: string;
  scenes: Array<{
    id?: string | number;
    startSec?: number;
    endSec?: number;
    durationSec?: number;
    text?: string;
    title?: string;
    cleanTitle?: string;
    matchedExcerpt?: string;
    transcriptSnippet?: string;
    era?: string;
    chapter?: string | number;
    isChapterStart?: boolean;
    chapterTitle?: string;
  }>;
  introEnabled?: boolean;
  introPlacement?: 'start' | 'after_hook';
  introDurationSec?: number;
  chapterPauseSec?: number;
  chapterTitles?: Array<{
    id?: string;
    title: string;
    startSec: number;
    endSec?: number;
  }>;
  coldOpenSummary?: string;
  focusNote?: string;
  transcriptSegments?: Array<{
    start?: number;
    end?: number;
    text?: string;
  }>;
  scriptText?: string;
  eraAnchor?: {
    genre?: string;
    era?: string;
    region?: string;
    timelineEras?: Array<{ label?: string; era?: string; region?: string }>;
  } | null;
}

export async function computeYoutubeChaptersApi(
  payload: YoutubePackagerClientPayload,
  signal?: AbortSignal
): Promise<import('../types/editor').YoutubeChaptersResponse> {
  const result = await runSingleFetch<import('../types/editor').YoutubeChaptersResponse>(
    '/api/publish/chapters',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'YouTube Bölüm Zaman Damgaları',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function compileYoutubePackagerPromptApi(
  payload: YoutubePackagerClientPayload & { projectTitle: string },
  signal?: AbortSignal
): Promise<import('../types/editor').YoutubePackagerPromptResponse> {
  const result = await runSingleFetch<import('../types/editor').YoutubePackagerPromptResponse>(
    '/api/publish/prompt',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'YouTube Yayın Paketi Promptu',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function generateYoutubePackageApi(
  payload: YoutubePackagerClientPayload & { projectTitle: string },
  settings: EditorSettings,
  signal?: AbortSignal
): Promise<import('../types/editor').YoutubePackagerGenerateResponse> {
  const headers = buildLlmJsonHeaders(settings);
  const result = await runSingleFetch<import('../types/editor').YoutubePackagerGenerateResponse>(
    '/api/publish/generate',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    'YouTube Yayın Paketi Üretimi',
    signal
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
    });
  }
  return result.data;
}

// =========================================================================
// v4.3-F — Omni 1.2 Flash Altın Sahne Video Yönetmeni API Client
// =========================================================================

export interface GoldenVideoSceneDto {
  sceneIndex: number;
  sceneId: string;
  title: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  score: number;
  reasons: string[];
  reasonSummary: string;
  generationType: 'image_to_video' | 'text_to_video';
  imagePath?: string | null;
  minorSafetyEnforced?: boolean;
  suggestedDurationSec: number;
  outputFilename: string;
  text: string;
  imagePrompt: string;
  era: string;
}

export interface OmniVideoJobSpec {
  sceneIndex: number;
  sceneId?: string;
  title: string;
  prompt: string;
  imagePath?: string | null;
  durationSec: number;
  outputFilename: string;
}

export interface VideoDirectorClientPayload {
  projectSlug?: string;
  projectTitle?: string;
  scenes: Array<Record<string, unknown>>;
  maxClips?: number;
  defaultDurationSec?: number;
  focusNote?: string;
}

export interface VideoDirectorSelectResponse {
  ok: boolean;
  selectedScenes: GoldenVideoSceneDto[];
  totalScenes: number;
  maxClips: number;
}

export interface VideoDirectorPromptResponse {
  ok: boolean;
  prompt: string;
  estimatedPromptTokens: number;
  projectTitle: string;
  selectedScenes: GoldenVideoSceneDto[];
  eligibleCount: number;
  skippedCount: number;
}

export interface VideoDirectorGenerateJobsResponse {
  ok: boolean;
  jobs: OmniVideoJobSpec[];
  modelUsed: string;
  projectTitle: string;
  selectedScenes: GoldenVideoSceneDto[];
  savedPath?: string;
}

export async function selectGoldenVideoScenesApi(
  payload: VideoDirectorClientPayload,
  signal?: AbortSignal
): Promise<VideoDirectorSelectResponse> {
  const result = await runSingleFetch<VideoDirectorSelectResponse>(
    '/api/video-director/select',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Altın Sahne Seçimi (0 Kota)',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export const selectVideoDirectorScenesApi = selectGoldenVideoScenesApi;

export interface ProjectVideoJobsStatusResponse {
  ok: boolean;
  exists: boolean;
  jobs: OmniVideoJobSpec[];
  totalCount: number;
  readyCount: number;
  pendingCount: number;
  savedPath: string;
}

export async function fetchProjectVideoJobs(
  projectSlug: string,
  signal?: AbortSignal
): Promise<ProjectVideoJobsStatusResponse | null> {
  const cleanSlug = String(projectSlug || '').trim();
  if (!cleanSlug) return null;
  try {
    const result = await runSingleFetch<ProjectVideoJobsStatusResponse>(
      `/api/projects/${encodeURIComponent(cleanSlug)}/video-jobs`,
      { method: 'GET' },
      'Mevcut Omni video_jobs.json sorgusu',
      signal,
      { isBackgroundPoll: true }
    );
    if (!result.ok) return null;
    return result.data;
  } catch {
    return null;
  }
}

export async function compileVideoDirectorPromptApi(
  payload: VideoDirectorClientPayload & { projectTitle: string },
  signal?: AbortSignal
): Promise<VideoDirectorPromptResponse> {
  const result = await runSingleFetch<VideoDirectorPromptResponse>(
    '/api/video-director/prompt',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Omni Video Yönetmeni Promptu',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function generateVideoJobsApi(
  payload: VideoDirectorClientPayload & { projectTitle: string },
  settings: EditorSettings,
  signal?: AbortSignal
): Promise<VideoDirectorGenerateJobsResponse> {
  const headers = buildLlmJsonHeaders(settings);
  const result = await runSingleFetch<VideoDirectorGenerateJobsResponse>(
    '/api/video-director/generate-jobs',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    'Omni video_jobs.json Üretimi',
    signal
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
    });
  }
  return result.data;
}

// =========================================================================
// v4.4-B — Evrensel Belgesel Müziği Yönetmeni (Lyria / Suno / Udio) API Client
// =========================================================================

export interface MusicDirectorClientPayload {
  projectSlug?: string;
  projectTitle: string;
  eraEthnicityNote?: string;
  coldOpenSummary?: string;
  chapterTitles?: string[];
  focusNote?: string;
}

export interface MusicDirectorPromptResponse {
  ok: boolean;
  prompt: string;
  estimatedPromptTokens: number;
  projectTitle: string;
  eraEthnicityNote: string;
}

export interface MusicDirectorGenerateResponse {
  ok: boolean;
  musicPromptText: string;
  modelUsed: string;
  projectTitle: string;
  eraEthnicityNote: string;
}

export async function compileMusicDirectorPromptApi(
  payload: MusicDirectorClientPayload,
  signal?: AbortSignal
): Promise<MusicDirectorPromptResponse> {
  const result = await runSingleFetch<MusicDirectorPromptResponse>(
    '/api/music/prompt',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Belgesel Müziği Promptu (0 Kota)',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function generateMusicPromptApi(
  payload: MusicDirectorClientPayload,
  settings: EditorSettings,
  signal?: AbortSignal
): Promise<MusicDirectorGenerateResponse> {
  const headers = buildLlmJsonHeaders(settings);
  const result = await runSingleFetch<MusicDirectorGenerateResponse>(
    '/api/music/generate',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    'Belgesel Müziği Promptu Üretimi',
    signal
  );
  if (!result.ok) {
    throw new LlmApiError(result.errorMessage, {
      code: result.code,
      status: result.status,
      details: result.details,
    });
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// v4.9.7: Single-Screen Media Archive Management Center API
// ---------------------------------------------------------------------------
export async function fetchArchiveItemsApi(
  filters?: {
    kind?: 'all' | 'image' | 'video';
    quality?:
      | 'all'
      | 'problematic'
      | 'non_16_9'
      | 'duplicate'
      | 'visual_similar'
      | 'similar_or_duplicate'
      | 'bad_name'
      | 'ok'
      | 'untagged';
    category?: string;
    era?: string;
    search?: string;
  },
  signal?: AbortSignal
): Promise<ArchiveListResponse> {
  const params = new URLSearchParams();
  if (filters?.kind && filters.kind !== 'all') params.set('kind', filters.kind);
  if (filters?.quality && filters.quality !== 'all') params.set('quality', filters.quality);
  if (filters?.category) params.set('category', filters.category);
  if (filters?.era) params.set('era', filters.era);
  if (filters?.search?.trim()) params.set('search', filters.search.trim());
  const qs = params.toString();
  const url = qs ? `/api/archive/items?${qs}` : '/api/archive/items';

  const result = await runSingleFetch<ArchiveListResponse>(
    url,
    { method: 'GET' },
    'Medya Arşivi Listesi',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function updateArchiveItemMetaApi(
  itemId: string,
  patch: ArchivePatchInput,
  signal?: AbortSignal
): Promise<{ ok: boolean; item: ArchiveManagedItem }> {
  const result = await runSingleFetch<{ ok: boolean; item: ArchiveManagedItem }>(
    `/api/archive/items/${encodeURIComponent(itemId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
    'Arşiv Öğesi Güncelleme',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function renameArchiveItemApi(
  itemId: string,
  payload: ArchiveRenameInput,
  signal?: AbortSignal
): Promise<ArchiveRenameResponse> {
  const result = await runSingleFetch<ArchiveRenameResponse>(
    `/api/archive/items/${encodeURIComponent(itemId)}/rename`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Arşiv Öğesi Yeniden Adlandırma',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function replaceArchiveItemFileApi(
  itemId: string,
  file: File,
  signal?: AbortSignal
): Promise<ArchiveReplaceFileResponse> {
  const mime =
    file.type && /^image\/(png|jpeg|jpg|webp)$/i.test(file.type)
      ? file.type
      : 'application/octet-stream';
  const result = await runSingleFetch<ArchiveReplaceFileResponse>(
    `/api/archive/items/${encodeURIComponent(itemId)}/replace-file`,
    {
      method: 'POST',
      headers: {
        'Content-Type': mime,
        'x-original-filename': encodeURIComponent(file.name || 'replaced_image.png'),
      },
      body: file,
    },
    'Arşiv 16:9 Görsel Değiştirme',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function cleanArchiveNamesApi(
  payload: {
    ids?: string[];
    onlySuggest?: boolean;
    renameDiskFile?: boolean;
    useLlm?: boolean;
    allowFlashFallback?: boolean;
  },
  settingsOrSignal?: EditorSettings | AbortSignal,
  maybeSignal?: AbortSignal
): Promise<ArchiveCleanNamesResponse> {
  const isSignalArg =
    settingsOrSignal &&
    typeof settingsOrSignal === 'object' &&
    'aborted' in settingsOrSignal;
  const settings = isSignalArg ? undefined : (settingsOrSignal as EditorSettings | undefined);
  const signal = isSignalArg ? (settingsOrSignal as AbortSignal) : maybeSignal;

  const effectiveAllowFlash = resolveAllowFlashFallback(
    payload.allowFlashFallback,
    settings,
    true
  );
  const headers: Record<string, string> = settings
    ? buildLlmJsonHeaders(settings, { allowFlashFallback: effectiveAllowFlash })
    : {
        'Content-Type': 'application/json',
        'x-allow-flash-fallback': effectiveAllowFlash ? 'true' : 'false',
      };
  if (
    settings?.llmProvider !== 'custom_openai' &&
    settings?.llmProvider !== 'custom_with_gemini_fallback'
  ) {
    headers['x-llm-provider'] = 'gemini_with_custom_fallback';
  }

  const result = await runSingleFetch<ArchiveCleanNamesResponse>(
    '/api/archive/items/clean-names',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...payload, allowFlashFallback: effectiveAllowFlash }),
    },
    'Arşiv Temiz Türkçe İsimlendirme',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function deduplicateArchiveItemsApi(
  options?: { dryRun?: boolean },
  signal?: AbortSignal
): Promise<ArchiveDeduplicateResult> {
  const result = await runSingleFetch<ArchiveDeduplicateResult>(
    '/api/archive/items/deduplicate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dryRun: options?.dryRun === true }),
    },
    'Arşiv Akıllı Duble Temizliği',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function deleteArchiveItemsApi(
  ids: string[],
  signal?: AbortSignal
): Promise<ArchiveDeleteResult> {
  const result = await runSingleFetch<ArchiveDeleteResult>(
    '/api/archive/items',
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    },
    'Arşivden Güvenli Silme',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function exportApprovedProjectMediaToArchiveApi(
  projectSlug: string,
  signal?: AbortSignal
): Promise<ArchiveExportApprovedResult> {
  const result = await runSingleFetch<ArchiveExportApprovedResult>(
    `/api/projects/${encodeURIComponent(projectSlug)}/archive/export-approved`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    },
    'Proje Medyalarını Arşive Aktarma',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function exportAllProjectsMediaToArchiveApi(
  signal?: AbortSignal
): Promise<ArchiveExportAllProjectsResult> {
  const result = await runSingleFetch<ArchiveExportAllProjectsResult>(
    '/api/archive/export-all-projects',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    },
    'Tüm Projelerdeki Medyaları Kütüphaneye Aktarma',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function exportNon169ArchivePackApi(
  options?: { ids?: string[]; onlyImages?: boolean },
  signal?: AbortSignal
): Promise<ArchiveCopyPackResult> {
  const result = await runSingleFetch<ArchiveCopyPackResult>(
    '/api/archive/items/export-non-16-9-pack',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(Array.isArray(options?.ids) && options.ids.length > 0 ? { ids: options.ids } : {}),
        ...(typeof options?.onlyImages === 'boolean' ? { onlyImages: options.onlyImages } : {}),
      }),
    },
    'Nano Banana 16:9 Edit Paketi (Kopya)',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function scanVisualDuplicatesApi(
  options?: { maxItems?: number; forceRescan?: boolean },
  signal?: AbortSignal
): Promise<ArchiveVisualDuplicateScanResponse> {
  const result = await runSingleFetch<ArchiveVisualDuplicateScanResponse>(
    '/api/archive/items/scan-visual-duplicates',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(typeof options?.maxItems === 'number' && options.maxItems > 0
          ? { maxItems: options.maxItems }
          : {}),
        forceRescan: options?.forceRescan === true,
      }),
    },
    'Algısal Görsel/Video İkiz Taraması',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function dismissVisualPairApi(
  payload: { itemIds?: string[]; relPaths?: string[] },
  signal?: AbortSignal
): Promise<ArchiveDismissVisualPairResult> {
  const result = await runSingleFetch<ArchiveDismissVisualPairResult>(
    '/api/archive/items/dismiss-visual-pair',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(Array.isArray(payload.itemIds) && payload.itemIds.length > 0
          ? { itemIds: payload.itemIds }
          : {}),
        ...(Array.isArray(payload.relPaths) && payload.relPaths.length > 0
          ? { relPaths: payload.relPaths }
          : {}),
      }),
    },
    'İkiz Çiftini Ayrı Tutma',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function deepAuditArchiveItemsApi(
  payload: {
    category?: string;
    onlyUnaudited?: boolean;
    maxItems?: number;
    resetAuditMarks?: boolean;
    allowFlashFallback?: boolean;
  },
  settingsOrSignal?: EditorSettings | AbortSignal,
  maybeSignal?: AbortSignal
): Promise<DeepArchiveAuditResponse> {
  const isSignalArg =
    settingsOrSignal &&
    typeof settingsOrSignal === 'object' &&
    'aborted' in settingsOrSignal;
  const settings = isSignalArg ? undefined : (settingsOrSignal as EditorSettings | undefined);
  const signal = isSignalArg ? (settingsOrSignal as AbortSignal) : maybeSignal;

  const effectiveAllowFlash = resolveAllowFlashFallback(
    payload.allowFlashFallback,
    settings,
    true
  );
  const headers: Record<string, string> = settings
    ? buildLlmJsonHeaders(settings, { allowFlashFallback: effectiveAllowFlash })
    : {
        'Content-Type': 'application/json',
        'x-allow-flash-fallback': effectiveAllowFlash ? 'true' : 'false',
      };
  if (
    settings?.llmProvider !== 'custom_openai' &&
    settings?.llmProvider !== 'custom_with_gemini_fallback'
  ) {
    headers['x-llm-provider'] = 'gemini_with_custom_fallback';
  }

  const result = await runSingleFetch<DeepArchiveAuditResponse>(
    '/api/archive/items/deep-audit',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...(payload.category ? { category: payload.category } : {}),
        onlyUnaudited: payload.onlyUnaudited !== false,
        ...(typeof payload.maxItems === 'number' ? { maxItems: payload.maxItems } : {}),
        resetAuditMarks: payload.resetAuditMarks === true,
        allowFlashFallback: effectiveAllowFlash,
      }),
    },
    'Derin İsim ve Görsel Denetimi',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// v4.9.8: Seçme Altyazılar (subtitles.srt) Dahili Düzenleyici API
// ---------------------------------------------------------------------------
export interface SelectiveSubtitleItem {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

export interface SelectiveSubtitlesResponse {
  ok: boolean;
  projectSlug: string;
  exists: boolean;
  fileName: string;
  entries: SelectiveSubtitleItem[];
}

export interface SaveSelectiveSubtitlesResponse {
  ok: boolean;
  projectSlug: string;
  fileName: string;
  count: number;
  entries: SelectiveSubtitleItem[];
}

export async function fetchSelectiveSubtitles(
  projectSlug: string,
  signal?: AbortSignal
): Promise<SelectiveSubtitlesResponse> {
  const cleanSlug = String(projectSlug || '').trim();
  const result = await runSingleFetch<SelectiveSubtitlesResponse>(
    `/api/projects/${encodeURIComponent(cleanSlug)}/selective-subtitles`,
    { method: 'GET' },
    'Seçme altyazıları (subtitles.srt) okuma',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function saveSelectiveSubtitles(
  projectSlug: string,
  entries: SelectiveSubtitleItem[],
  signal?: AbortSignal
): Promise<SaveSelectiveSubtitlesResponse> {
  const cleanSlug = String(projectSlug || '').trim();
  const result = await runSingleFetch<SaveSelectiveSubtitlesResponse>(
    `/api/projects/${encodeURIComponent(cleanSlug)}/selective-subtitles`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries }),
    },
    'Seçme altyazıları (subtitles.srt) kaydetme',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// v5.2.10: Post-Project 60-Second Cinematic Trailer API Helpers
// ---------------------------------------------------------------------------
export interface TrailerPlanResponse {
  ok: boolean;
  exists: boolean;
  plan: TrailerPlan | null;
}

export interface TrailerRenderStatusResponse {
  ok: boolean;
  job: TrailerRenderJobStatus;
}

export function buildTrailerVideoUrl(projectSlug: string, download = false): string {
  const cleanSlug = String(projectSlug || '').trim();
  if (!cleanSlug) return '';
  return `/api/projects/${encodeURIComponent(cleanSlug)}/trailer/video${download ? '?download=1' : ''}`;
}

export async function fetchTrailerPlanApi(
  projectSlug: string,
  signal?: AbortSignal
): Promise<TrailerPlanResponse> {
  const cleanSlug = String(projectSlug || '').trim();
  const result = await runSingleFetch<TrailerPlanResponse>(
    `/api/projects/${encodeURIComponent(cleanSlug)}/trailer/plan`,
    { method: 'GET', cache: 'no-store' },
    'Fragman planı okuma',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function generateTrailerPlanApi(
  projectSlug: string,
  settings?: EditorSettings,
  opts?: { useLlm?: boolean; targetDurationSec?: number },
  signal?: AbortSignal
): Promise<{ ok: boolean; exists: boolean; plan: TrailerPlan }> {
  const cleanSlug = String(projectSlug || '').trim();
  const headers = settings
    ? buildLlmJsonHeaders(settings)
    : { 'Content-Type': 'application/json' };
  const result = await runSingleFetch<{ ok: boolean; exists: boolean; plan: TrailerPlan }>(
    `/api/projects/${encodeURIComponent(cleanSlug)}/trailer/plan`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        useLlm: opts?.useLlm !== false,
        ...(typeof opts?.targetDurationSec === 'number'
          ? { targetDurationSec: opts.targetDurationSec }
          : {}),
      }),
    },
    '60sn sinematik fragman planı oluşturma',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function saveTrailerPlanApi(
  projectSlug: string,
  plan: TrailerPlan,
  signal?: AbortSignal
): Promise<{ ok: boolean; exists: boolean; plan: TrailerPlan }> {
  const cleanSlug = String(projectSlug || '').trim();
  const result = await runSingleFetch<{ ok: boolean; exists: boolean; plan: TrailerPlan }>(
    `/api/projects/${encodeURIComponent(cleanSlug)}/trailer/plan`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan }),
    },
    'Fragman planı kaydetme',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function startTrailerRenderApi(
  projectSlug: string,
  opts?: {
    plan?: TrailerPlan;
    videoEncoderMode?: VideoEncoderMode;
    cpu?: boolean;
  },
  signal?: AbortSignal
): Promise<TrailerRenderStatusResponse> {
  const cleanSlug = String(projectSlug || '').trim();
  const result = await runSingleFetch<TrailerRenderStatusResponse>(
    `/api/projects/${encodeURIComponent(cleanSlug)}/trailer/render`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(opts?.plan ? { plan: opts.plan } : {}),
        ...(opts?.videoEncoderMode ? { videoEncoderMode: opts.videoEncoderMode } : {}),
        ...(typeof opts?.cpu === 'boolean' ? { cpu: opts.cpu } : {}),
      }),
    },
    '60sn sinematik fragman render başlatma',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}

export async function fetchTrailerRenderStatusApi(
  projectSlug: string,
  signal?: AbortSignal
): Promise<TrailerRenderStatusResponse> {
  const cleanSlug = String(projectSlug || '').trim();
  const result = await runSingleFetch<TrailerRenderStatusResponse>(
    `/api/projects/${encodeURIComponent(cleanSlug)}/trailer/render-status`,
    { method: 'GET', cache: 'no-store' },
    'Fragman render durumu okuma',
    signal
  );
  if (!result.ok) {
    throw new Error(result.errorMessage);
  }
  return result.data;
}



