/**
 * v4.2-D: AI Forensic Quality Auditor (Yapay Zeka Adli Son Kontrol Müfettişi)
 *
 * 100% universal across all documentary genres (history, religion, mythology [e.g. Baal],
 * science, politics, news, literature).
 *
 * Uses:
 *  - `harnessLoader.ts`: `loadHarness('era_anchor')` & `loadHarness('qa_auditor')`
 *  - Central LLM router (`gemini-4-hydrogen` -> `Colab qwen4:latest`) with strict `allowFlashFallback: false`
 *  - Atomic JSON I/O (`timelineIo.ts`) for `era_anchor.json` and `qa_audit_report.json`
 *  - Deterministic 0-quota local pre-checks + FFmpeg 768px frame extractor in `os.tmpdir()` with guaranteed cleanup
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { loadHarness } from './harnessLoader.ts';
import { analyzePacingRadar } from './pacingRadar.ts';
import { runWithBoundedConcurrency } from './customHtmlPool.ts';
import {
  readJsonWithRetry,
  renameWithRetry,
  withProjectTimelineLock,
  writeJsonFileAtomic,
} from './timelineIo.ts';
import {
  computeMediaFileFingerprint,
  computeMediaFilesDHashBatch,
  computeMediaRefFingerprint,
  DHASH_MAX_HAMMING_DISTANCE,
  dHashHammingDistance,
  extractSceneMediaRefs,
  fingerprintToMediaKey,
  resolveLocalMediaPath,
  shortFingerprint,
} from './mediaFingerprint.ts';
import {
  autoSyncSingleSceneSfx,
  detectSceneSfxVisualMismatch,
} from '../src/utils/sfxMatcher.ts';
import { checkStockArchiveAppropriateness } from './stockAppropriatenessShield.ts';
import {
  DEFAULT_MOTION_THEME_ID,
  rethemeAndSharpenCustomHtml,
} from './motionThemes.ts';
import {
  detectTurkishProperNounErrors,
  sanitizeHtmlVisibleTurkishProperNouns,
  sanitizeSceneTurkishTextFields,
} from './turkishProperNounSanitizer.ts';

export type QualityAuditSeverity = 'critical' | 'high' | 'warning';

export type QualityAuditCategory =
  | 'anachronism'
  | 'iconography'
  | 'turkish_text'
  | 'visual_defect'
  | 'weak_match'
  | 'low_relevance'
  | 'stale_animation'
  | 'missing_media'
  | 'duplicate_media';

export type QualityAuditScope = 'all' | 'custom_and_ai' | 'selected';

export interface TimelineEraAnchor {
  label: string;
  era: string;
  region: string;
  allowedArchitecture: string[];
  allowedGarments: string[];
}

export interface EraAnchorSheet {
  genre: string;
  era: string;
  region: string;
  allowedGarments: string[];
  allowedArchitecture: string[];
  allowedProps: string[];
  forbiddenAnachronisms: string[];
  iconographyRules: string[];
  ambientPalette: string[];
  timelineEras?: TimelineEraAnchor[];
  generatedAt?: string;
  modelUsed?: string;
}

export interface QualityAuditIssue {
  id: string;
  sceneIndex: number;
  orderNumber?: number;
  sceneTitle?: string;
  severity: QualityAuditSeverity;
  category: QualityAuditCategory;
  message?: string;
  description?: string;
  visualObservation: string;
  evidence: string;
  fixHint: string;
  source: 'local' | 'local_html' | 'deterministic' | 'vision';
  sceneEffectiveEra?: string;
  issueCode?: string;
  suggestedSec?: number;
  currentCutSec?: number;
  chapterTitle?: string;
  dismissed?: boolean;
}

export interface QualityAuditSkippedScene {
  sceneIndex: number;
  orderNumber?: number;
  reason: string;
}

export interface QualityAuditStats {
  totalScenes: number;
  auditedScenes: number;
  skippedScenes: number;
  criticalCount: number;
  warningCount: number;
  dismissedCount: number;
}

export interface RenderedOutputMp4TransitionBoundary {
  timeSec: number;
  label: string;
  fromSceneNum?: number;
  toSceneNum?: number;
  isIntroBoundary?: boolean;
  isChapterBoundary?: boolean;
}

export interface RenderedOutputMp4BlackSegment {
  startSec: number;
  endSec: number;
  durationSec: number;
  kind?: 'transition_black_dip' | 'severe_midclip_blackout' | 'flat_dead_frame';
  timecodeMmSs?: string;
  boundaryLabel?: string;
  nearestBoundarySec?: number;
  meanYavg?: number;
}

export interface RenderedOutputMp4CheckItem {
  id: 'av_sync' | 'loudness_lufs' | 'true_peak' | 'black_frames' | 'dead_frames' | 'pause_budget';
  labelTr: string;
  status: 'ok' | 'warn' | 'fail' | 'skipped';
  detailTr: string;
}

export interface RenderedOutputMp4Audit {
  status: 'ok' | 'warn' | 'fail' | 'skipped';
  reason?: string;
  filePath?: string;
  fileName?: string;
  fileSizeBytes?: number;
  videoDurationSec?: number;
  audioDurationSec?: number;
  avDriftSec?: number;
  integratedLufs?: number | null;
  truePeakDbtp?: number | null;
  blackSegments?: RenderedOutputMp4BlackSegment[];
  transitionBlackDips?: RenderedOutputMp4BlackSegment[];
  severeMidClipBlackouts?: RenderedOutputMp4BlackSegment[];
  flatDeadSegments?: RenderedOutputMp4BlackSegment[];
  transitionBoundariesSec?: RenderedOutputMp4TransitionBoundary[];
  sourceAudioFile?: string;
  sourceAudioDurationSec?: number;
  expectedIntroPauseSec?: number;
  expectedChapterPauseSec?: number;
  expectedOutroPauseSec?: number;
  expectedPauseCount?: number;
  expectedPauseTotalSec?: number;
  actualAddedSec?: number;
  pauseDeltaSec?: number;
  checks: RenderedOutputMp4CheckItem[];
  summaryTr: string;
}

export interface ProductionAuditStaleAnimationEntry {
  sceneIndex: number;
  orderNumber: number;
  sceneTitle: string;
  reason: 'needs_rerender' | 'html_newer_than_mp4' | 'unrendered_mp4';
  detailTr: string;
}

export interface ProductionAuditSummary {
  checkedAt: string;
  audioHealth: {
    status: 'ok' | 'warn' | 'fail';
    hasNarrationAudio: boolean;
    narrationFile?: string;
    hasSelectedMusic: boolean;
    selectedMusicName?: string;
    crossProjectMusicLeak?: {
      path: string;
      foreignProjectSlug?: string;
    };
    chapterCount: number;
    chapterTwoPlusCount: number;
    alignedChapterTwoPlusCount: number;
    chapterAlignmentStatus: 'ok' | 'warn' | 'not_applicable';
    warnings: string[];
  };
  sfxForecast: {
    ambienceCount: number;
    ambienceTotal: number;
    microSfxCount: number;
    microSfxTotal: number;
    eventsCount: number;
    status: 'ok' | 'warn';
    detailTr: string;
  };
  pacingHealth: {
    status: 'ok' | 'warn';
    maxStaticRunSec: number;
    longStaticSceneIndices: number[];
    summaryTr: string;
  };
  staleAnimations: {
    count: number;
    orderNumbers?: number[];
    summaryLabelTr?: string;
    scenes: ProductionAuditStaleAnimationEntry[];
  };
  renderedMp4?: RenderedOutputMp4Audit;
}

export interface ZeroClickAutoHealItem {
  sceneIndex: number;
  orderNumber: number;
  kind: 'html' | 'sfx' | 'chapter_cut' | 'text';
  detailTr: string;
}

export interface ZeroClickAutoHealSummary {
  batchId: string;
  healedCount: number;
  htmlCount: number;
  sfxCount: number;
  chapterCutCount: number;
  textCount?: number;
  skippedLockedSfxCount: number;
  items: ZeroClickAutoHealItem[];
  previousSnapshots: SafeAutoFixBatchSnapshot[];
  summaryTr: string;
  reverted?: boolean;
}

export interface QualityAuditReport {
  auditedAt: string;
  scope: QualityAuditScope;
  localOnly?: boolean;
  eraAnchor: EraAnchorSheet | null;
  stats: QualityAuditStats;
  skippedScenes: QualityAuditSkippedScene[];
  issues: QualityAuditIssue[];
  productionAudit?: ProductionAuditSummary;
  /** v5.0.0: Sıfır-tık güvenli otomatik iyileştirme özeti + tek-tık geri alma anlık görüntüleri */
  autoHeal?: ZeroClickAutoHealSummary;
  /** v5.0.0: Sıfır-gürültü filtresiyle bastırılan kozmetik/otomatik çözülmüş madde sayısı */
  noiseSuppressedCount?: number;
  partial?: boolean;
  stoppedReason?: string;
  errorCode?: string;
  modelUsed?: string;
}

export interface QualityAuditProgress {
  running: boolean;
  mode?: 'local' | 'ai' | null;
  checked: number;
  total: number;
  scannedCount?: number;
  totalScenes?: number;
  percent?: number;
  elapsedSec?: number;
  currentScene: number | null;
  currentSceneTitle?: string;
  stage?: string;
  stageLabelTr?: string;
  startedAt: number | null;
  etaSec: number | null;
  error: string | null;
  errorCode: string | null;
  cancelled: boolean;
}

export interface AuditTimelineScene {
  id?: string;
  orderNumber?: number;
  filename?: string;
  imagePath?: string;
  videoPath?: string;
  cleanTitle?: string;
  title?: string;
  era?: string;
  mediaType?: string;
  visualType?: string;
  durationSec?: number;
  startSec?: number;
  endSec?: number;
  cameraMotion?: string;
  source?: string;
  stockSource?: string;
  stockId?: string;
  sourceFile?: string;
  previewUrl?: string;
  customHtmlPath?: string;
  matchedExcerpt?: string;
  transcriptSnippet?: string;
  imagePrompt?: string;
  visualPrompt?: string;
  visualDescription?: string;
  atmosphereTag?: string;
  atmosphereFx?: string;
  sfx?: string;
  muteAutoSfx?: boolean;
  sfxLocked?: boolean;
  customSfx?: {
    path?: string;
    label?: string;
    volumeDb?: number;
  } | null;
  mediaMeta?: {
    title?: string;
    description?: string;
    category?: string;
    tags?: string[];
    filename?: string;
  };
  candidatesUsed?: Array<{
    source?: string;
    provider?: string;
    id?: string;
    title?: string;
    filename?: string;
    sourceFile?: string;
    tags?: string[];
  }>;
  videoClips?: Array<{ path?: string; sourceFile?: string; source?: string; title?: string; durationSec?: number }>;
  is_chapter_start?: boolean;
  isChapterStart?: boolean;
  chapter?: string;
  chapterTitle?: string;
  motionSpec?: {
    template?: string;
    renderedPath?: string;
    customHtmlPath?: string;
    inlineHtml?: string;
    needsRerender?: boolean;
    data?: Record<string, unknown>;
  };
}

export interface AuditTimelineDocument {
  projectTitle?: string;
  projectSlug?: string;
  title?: string;
  audioFile?: string;
  audioFilename?: string;
  selectedMusic?: string;
  musicTrack?: string;
  musicTracks?: Array<{ path?: string; filename?: string; name?: string } | string>;
  chapterPauseSec?: number;
  introEnabled?: boolean;
  introSec?: number;
  introDurationSec?: number;
  outroEnabled?: boolean;
  outroSec?: number;
  outroDurationSec?: number;
  brandPackaging?: {
    introEnabled?: boolean;
    introSec?: number;
    introDurationSec?: number;
    introPlacement?: 'start' | 'after_hook' | string;
    introVideoPath?: string;
    chapterPauseSec?: number;
    outroEnabled?: boolean;
    outroSec?: number;
    outroDurationSec?: number;
    outroVideoPath?: string;
    musicEnabled?: boolean;
    musicTracks?: Array<{ path?: string; filename?: string; name?: string } | string>;
  };
  renderSettings?: Record<string, unknown>;
  scenes?: AuditTimelineScene[];
  chapterTitles?: Array<{
    title?: string;
    label?: string;
    eyebrow?: string;
    startSec?: number;
    start?: number;
    timeSec?: number;
  }>;
  transcriptSegments?: Array<{
    text?: string;
    startSec?: number;
    endSec?: number;
    words?: Array<{
      word?: string;
      punctuated_word?: string;
      start?: number;
      end?: number;
      startSec?: number;
      endSec?: number;
    }>;
  }>;
  eraAnchor?: EraAnchorSheet | null;
}

export const QA_VISION_MAX_TOKENS = 1200;
export const QA_HYDROGEN_TIMEOUT_MS = 35_000;
export const QA_COLAB_TIMEOUT_MS = 90_000;
export const QA_HYDROGEN_CIRCUIT_COOLDOWN_MS = 90_000;
export const QA_MAX_ISSUES_PER_SCENE = 3;
export const SAFE_AUTOFIX_CONFIDENCE_THRESHOLD = 0.75;
export const QA_VIDEO_SAMPLE_FRACTIONS: readonly number[] = [0.2, 0.75];

export interface QualityAuditLlmCallParams {
  prompt: string;
  systemInstruction: string;
  label: string;
  allowFlashFallback: false;
  maxTokens?: number;
  hydrogenTimeoutMs?: number;
  colabTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface QualityAuditVisionImagePart {
  base64: string;
  mimeType: 'image/jpeg';
  label?: string;
  sampledAtSec?: number;
}

export interface QualityAuditVisionCallParams {
  prompt: string;
  systemInstruction: string;
  imageBase64: string;
  imageMimeType: 'image/jpeg';
  additionalImages?: QualityAuditVisionImagePart[];
  label: string;
  allowFlashFallback: false;
  maxTokens?: number;
  hydrogenTimeoutMs?: number;
  colabTimeoutMs?: number;
  preferColabDirect?: boolean;
  keyStartOffset?: number;
  signal?: AbortSignal;
}

export interface QualityAuditVisionCallResult {
  text: string;
  modelUsed?: string;
  fallbackFrom?: string;
  fallbackReason?: string;
  hydrogenFailedStatus?: number;
}

export type QualityAuditLlmInvoker = (
  params: QualityAuditLlmCallParams
) => Promise<{ text: string; modelUsed?: string }>;

export type QualityAuditVisionInvoker = (
  params: QualityAuditVisionCallParams
) => Promise<QualityAuditVisionCallResult>;

export interface QualityAuditParserHooks {
  parseJsonObject?: <T = Record<string, unknown>>(rawText: string) => T;
  parseJsonArray?: <T = Record<string, unknown>>(rawText: string) => T[];
}

export interface ExtractedAuditFrame {
  base64: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  bytes: number;
  mediaKind: 'image' | 'video';
  sourcePath: string;
  sampledAtSec?: number;
  sampleFraction?: number;
}

export interface RunQualityAuditOptions {
  projectDir: string;
  projectSlug: string;
  timeline?: AuditTimelineDocument;
  scope?: QualityAuditScope;
  sceneIndices?: number[];
  forceRefreshAnchor?: boolean;
  localOnly?: boolean;
  llmInvoker?: QualityAuditLlmInvoker;
  visionInvoker?: QualityAuditVisionInvoker;
  parserHooks?: QualityAuditParserHooks;
  harnessesDir?: string;
  sfxLibraryDir?: string;
  brandMusicDir?: string;
  checkRenderedOutputMp4?: boolean;
  /** v5.0.0: true verilirse denetim başındaki sessiz otomatik iyileştirme atlanır (varsayılan: false) */
  skipAutoHeal?: boolean;
  tempDir?: string;
  hydrogenCircuitCooldownMs?: number;
  visionConcurrency?: number;
  nowFn?: () => number;
  signal?: AbortSignal;
  onProgress?: (progress: QualityAuditProgress) => void;
}

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi']);

const VALID_CATEGORIES: ReadonlySet<QualityAuditCategory> = new Set([
  'anachronism',
  'iconography',
  'turkish_text',
  'visual_defect',
  'weak_match',
  'low_relevance',
  'stale_animation',
  'missing_media',
  'duplicate_media',
]);

const ENGLISH_ARCHIVE_LABEL_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bARCHIVAL\s+RECORD\b/i, label: 'ARCHIVAL RECORD' },
  { re: /\bARCHIVAL\s+DOCUMENT\b/i, label: 'ARCHIVAL DOCUMENT' },
  { re: /\bFig\.\s*\d+/i, label: 'Fig. N' },
  { re: /\bFigure\s+\d+/i, label: 'Figure N' },
  { re: /\bMuseum\s+plaque\b/i, label: 'Museum plaque' },
  { re: /\bExhibit\s+[A-Z0-9-]+/i, label: 'Exhibit label' },
];

const ISLAM_CONTEXT_REGEX =
  /(?:^|[^a-zA-ZçğıöşüÇĞİÖŞÜ])([iİ]slam[a-zçğıöşüİ]*|[iİ]slâm[a-zçğıöşüİ]*|müslüman[a-zçğıöşüİ]*|muslim[a-z]*|kuran[a-zçğıöşüİ]*|kur['’]an[a-zçğıöşüİ]*|cam[iİ][a-zçğıöşüİ]*|mosque[a-z]*|h[iİ]lal[a-zçğıöşüİ]*|hal[iİ]fe[a-zçğıöşüİ]*|mekke|med[iİ]ne)(?:$|[^a-zA-ZçğıöşüÇĞİÖŞÜ])/iu;

const CRESCENT_OR_STAR_SIGNAL_REGEX =
  /(h[iİ]lal|crescent|y[ıI]ld[ıI]z|y[iİ]ld[iİ]z|star|☾|☪|★|☆|<polygon\b|clipPath|<mask\b)/i;

// ---------------------------------------------------------------------------
// Path Confinement Helper
// ---------------------------------------------------------------------------

function resolveInsideDir(baseDir: string, ...segments: string[]): string | null {
  const root = path.resolve(baseDir);
  const candidate = path.resolve(root, ...segments);
  if (candidate === root) return candidate;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (!candidate.startsWith(prefix)) return null;
  return candidate;
}

// ---------------------------------------------------------------------------
// Error Classification Helpers
// ---------------------------------------------------------------------------

export function isFlashApprovalRequiredError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: unknown; message?: unknown };
  if (e.code === 'FLASH_APPROVAL_REQUIRED' || e.name === 'FlashApprovalRequiredError') {
    return true;
  }
  return typeof e.message === 'string' && /FLASH_APPROVAL_REQUIRED/i.test(e.message);
}

export function isContextLengthExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown };
  if (e.code === 'CONTEXT_LENGTH_EXCEEDED') return true;
  return (
    typeof e.message === 'string' &&
    /(CONTEXT_LENGTH_EXCEEDED|context length|maximum context|too many tokens|prompt is too long)/i.test(
      e.message
    )
  );
}

export function isAbortOrCancelError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown; message?: unknown };
  if (
    e.name === 'AbortError' ||
    e.name === 'AutopilotCancelledError' ||
    e.code === 'ABORT_ERR' ||
    e.code === 'QA_AUDIT_CANCELLED'
  ) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Built-in Fallback JSON Repair (used if server's 4-stage parser hooks aren't injected)
// ---------------------------------------------------------------------------

function stripCodeFences(raw: string): string {
  const trimmed = String(raw || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return (fenced ? fenced[1] : trimmed).trim();
}

function repairBasicJson(raw: string): string {
  return stripCodeFences(raw)
    .replace(/^\uFEFF/, '')
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
}

function fallbackParseJsonObject<T = Record<string, unknown>>(rawText: string): T {
  const cleaned = repairBasicJson(rawText);
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as T;
    }
    throw new Error('JSON nesnesi ayrıştırılamadı.');
  }
}

function fallbackParseJsonArray<T = Record<string, unknown>>(rawText: string): T[] {
  const cleaned = repairBasicJson(rawText);
  const extract = (parsed: unknown): T[] | null => {
    if (Array.isArray(parsed)) return parsed as T[];
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      for (const key of ['issues', 'items', 'findings', 'results', 'data']) {
        if (Array.isArray(obj[key])) return obj[key] as T[];
      }
      if ('severity' in obj || 'category' in obj || 'evidence' in obj) {
        return [obj as T];
      }
    }
    return null;
  };
  try {
    const parsed: unknown = JSON.parse(cleaned);
    const arr = extract(parsed);
    if (arr !== null) return arr;
  } catch {
    const aStart = cleaned.indexOf('[');
    const aEnd = cleaned.lastIndexOf(']');
    if (aStart >= 0 && aEnd > aStart) {
      const parsed: unknown = JSON.parse(cleaned.slice(aStart, aEnd + 1));
      const arr = extract(parsed);
      if (arr !== null) return arr;
    }
    const oStart = cleaned.indexOf('{');
    const oEnd = cleaned.lastIndexOf('}');
    if (oStart >= 0 && oEnd > oStart) {
      const parsed: unknown = JSON.parse(cleaned.slice(oStart, oEnd + 1));
      const arr = extract(parsed);
      if (arr !== null) return arr;
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Stable Issue ID & Stats Helpers
// ---------------------------------------------------------------------------

function normalizeForKey(value: string): string {
  return String(value || '')
    .toLocaleLowerCase('tr-TR')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildQualityIssueId(params: {
  sceneIndex: number;
  category: QualityAuditCategory;
  source: 'local' | 'local_html' | 'deterministic' | 'vision';
  evidence: string;
}): string {
  const digest = crypto
    .createHash('sha1')
    .update(
      `${params.sceneIndex}|${params.category}|${normalizeForKey(params.evidence).slice(0, 96)}`
    )
    .digest('hex')
    .slice(0, 10);
  return `qa_s${params.sceneIndex}_${params.category}_${digest}`;
}

export function computeQualityAuditStats(params: {
  totalScenes: number;
  auditedScenes: number;
  skippedScenesCount: number;
  issues: QualityAuditIssue[];
}): QualityAuditStats {
  let criticalCount = 0;
  let warningCount = 0;
  let dismissedCount = 0;

  for (const issue of params.issues) {
    if (issue.dismissed) {
      dismissedCount += 1;
      continue;
    }
    if (issue.severity === 'critical' || issue.severity === 'high') {
      criticalCount += 1;
    } else {
      warningCount += 1;
    }
  }

  return {
    totalScenes: Math.max(0, params.totalScenes),
    auditedScenes: Math.max(0, params.auditedScenes),
    skippedScenes: Math.max(0, params.skippedScenesCount),
    criticalCount,
    warningCount,
    dismissedCount,
  };
}

function dedupeAndSortIssues(
  issues: QualityAuditIssue[],
  previousDismissedById?: Map<string, boolean>
): QualityAuditIssue[] {
  const byKey = new Map<string, QualityAuditIssue>();

  for (const raw of issues) {
    const key = `${raw.sceneIndex}|${raw.category}|${normalizeForKey(raw.evidence).slice(0, 64)}`;
    const existing = byKey.get(key);
    const preservedDismissed =
      typeof raw.dismissed === 'boolean'
        ? raw.dismissed
        : previousDismissedById?.get(raw.id) ?? false;

    const candidate: QualityAuditIssue = {
      ...raw,
      ...(preservedDismissed ? { dismissed: true } : {}),
    };

    if (!existing) {
      byKey.set(key, candidate);
      continue;
    }

    // Prefer critical > high > warning, and deterministic / local_html / vision over generic local
    const severityRank = (s: QualityAuditSeverity) =>
      s === 'critical' ? 3 : s === 'high' ? 2 : 1;
    const sourceRank = (src: QualityAuditIssue['source']) =>
      src === 'deterministic' ? 4 : src === 'local_html' ? 3 : src === 'vision' ? 2 : 1;
    const shouldReplace =
      severityRank(candidate.severity) > severityRank(existing.severity) ||
      (severityRank(candidate.severity) === severityRank(existing.severity) &&
        sourceRank(candidate.source) > sourceRank(existing.source));

    if (shouldReplace) {
      byKey.set(key, {
        ...candidate,
        ...(existing.dismissed || candidate.dismissed ? { dismissed: true } : {}),
      });
    } else if (candidate.dismissed && !existing.dismissed) {
      existing.dismissed = true;
    }
  }

  const severityOrder = (s: QualityAuditSeverity) =>
    s === 'critical' ? 0 : s === 'high' ? 1 : 2;
  return Array.from(byKey.values()).sort((a, b) => {
    const sevDiff = severityOrder(a.severity) - severityOrder(b.severity);
    if (sevDiff !== 0) return sevDiff;
    if (a.sceneIndex !== b.sceneIndex) return a.sceneIndex - b.sceneIndex;
    return a.id.localeCompare(b.id);
  });
}

// ---------------------------------------------------------------------------
// Scene Media & HTML Resolution Helpers
// ---------------------------------------------------------------------------

function resolveExistingFileInsideProject(
  projectDir: string,
  relCandidates: Array<string | undefined | null>
): { absPath: string; relPath: string; sizeBytes: number } | null {
  for (const raw of relCandidates) {
    const cleaned = String(raw || '').trim();
    if (!cleaned) continue;
    const normalized = cleaned.replace(/\\/g, '/').replace(/^\/+/, '');
    const candidatePaths = [
      normalized,
      `custom_html/${normalized}`,
      `custom_scenes/${normalized}`,
      `motion/${normalized}`,
      `media/${normalized}`,
      `media/ai_images/${normalized}`,
      `media/ai_videos/${normalized}`,
      `media/stock/${normalized}`,
      `media/motion/${normalized}`,
      `media/images/${normalized}`,
      `media/videos/${normalized}`,
      `images/${normalized}`,
    ];
    for (const rel of candidatePaths) {
      const abs = resolveInsideDir(projectDir, rel);
      if (!abs) continue;
      try {
        const st = fs.statSync(abs);
        if (st.isFile()) {
          return { absPath: abs, relPath: rel, sizeBytes: st.size };
        }
      } catch {
        // try next candidate
      }
    }
  }
  return null;
}

function discoverCustomHtmlOnDisk(
  projectDir: string,
  scene: AuditTimelineScene,
  sceneIndex?: number
): string | null {
  const explicitCandidates: Array<string | undefined> = [
    scene.customHtmlPath,
    scene.motionSpec?.customHtmlPath,
  ];
  const explicitFound = resolveExistingFileInsideProject(projectDir, explicitCandidates);
  if (explicitFound && explicitFound.absPath.toLowerCase().endsWith('.html')) {
    return explicitFound.absPath;
  }

  // Stem-based lookup from renderedPath or filename (e.g. media/motion/scene_04.mp4 -> custom_html/scene_04.html)
  const stems = new Set<string>();
  for (const ref of [scene.motionSpec?.renderedPath, scene.filename]) {
    const trimmed = String(ref || '').trim();
    if (!trimmed) continue;
    const base = path.basename(trimmed).replace(/\.[^.]+$/, '');
    if (base) stems.add(base);
  }
  const tokens = new Set<string>();
  if (scene.id) {
    const cleanId = String(scene.id).trim().replace(/[^a-zA-Z0-9_-]/g, '');
    if (cleanId) tokens.add(cleanId);
  }
  const orderNum =
    typeof scene.orderNumber === 'number'
      ? scene.orderNumber
      : typeof sceneIndex === 'number'
        ? sceneIndex + 1
        : undefined;
  if (typeof orderNum === 'number' && Number.isFinite(orderNum) && orderNum > 0) {
    tokens.add(String(orderNum));
    tokens.add(String(orderNum).padStart(2, '0'));
    tokens.add(String(orderNum).padStart(3, '0'));
  }

  const htmlDirs = ['custom_html', 'custom_scenes', 'media/motion', 'motion'];
  for (const sub of htmlDirs) {
    for (const stem of stems) {
      const abs = resolveInsideDir(projectDir, sub, `${stem}.html`);
      if (abs) {
        try {
          if (fs.statSync(abs).isFile()) return abs;
        } catch {
          // continue
        }
      }
    }
  }

  // Directory scan for custom_html / custom_scenes / media/motion matching scene id or orderNumber
  const shouldScanDirs =
    scene.mediaType === 'motion_graphic' ||
    scene.visualType === 'custom_html' ||
    scene.motionSpec?.template === 'custom_html' ||
    Boolean(scene.customHtmlPath || scene.motionSpec?.customHtmlPath);
  if (!shouldScanDirs || tokens.size === 0) return null;

  for (const sub of htmlDirs) {
    const dirAbs = resolveInsideDir(projectDir, sub);
    if (!dirAbs) continue;
    let names: string[];
    try {
      names = fs.readdirSync(dirAbs).filter((n) => n.toLowerCase().endsWith('.html'));
    } catch {
      continue;
    }
    for (const fileName of names) {
      const stem = fileName.replace(/\.html$/i, '');
      const isCustomDir = sub === 'custom_html' || sub === 'custom_scenes';
      const matchesToken = Array.from(tokens).some((tok) => {
        const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(^|[^0-9a-zA-Z])(?:scene[_-]?|custom[_-]?|s)?${escaped}($|[^0-9a-zA-Z])`, 'i');
        return re.test(stem) && (isCustomDir || /custom/i.test(stem));
      });
      if (matchesToken) {
        const hitAbs = resolveInsideDir(projectDir, sub, fileName);
        if (hitAbs) return hitAbs;
      }
    }
  }

  return null;
}

export interface ResolvedSceneMediaTarget {
  absPath: string | null;
  relPath: string | null;
  sizeBytes: number;
  mediaKind: 'image' | 'video' | 'none';
  customHtmlPath: string | null;
  inlineHtml: string | null;
  isCustomHtml: boolean;
}

function resolveSceneMediaTarget(
  projectDir: string,
  scene: AuditTimelineScene,
  sceneIndex?: number
): ResolvedSceneMediaTarget {
  const mediaType = String(scene.mediaType || 'ai_image').trim();
  const ms = scene.motionSpec;
  const customHtmlPath = discoverCustomHtmlOnDisk(projectDir, scene, sceneIndex);
  const inlineHtml =
    typeof ms?.inlineHtml === 'string' && ms.inlineHtml.trim().length > 0 ? ms.inlineHtml : null;
  const isCustomHtml = Boolean(
    scene.visualType === 'custom_html' ||
      scene.customHtmlPath ||
      customHtmlPath ||
      inlineHtml ||
      (ms && (ms.template === 'custom_html' || ms.customHtmlPath || ms.inlineHtml))
  );

  const candidates: Array<string | undefined> = [];
  if (mediaType === 'motion_graphic') {
    candidates.push(ms?.renderedPath, scene.filename);
    if (ms?.data && typeof ms.data.imagePath === 'string') {
      candidates.push(ms.data.imagePath);
    }
  } else if (mediaType === 'stock_video' || mediaType === 'ai_video') {
    if (Array.isArray(scene.videoClips)) {
      for (const clip of scene.videoClips) {
        if (clip?.path) candidates.push(clip.path);
      }
    }
    candidates.push(scene.filename);
  } else {
    candidates.push(scene.filename);
    if (Array.isArray(scene.videoClips)) {
      for (const clip of scene.videoClips) {
        if (clip?.path) candidates.push(clip.path);
      }
    }
  }

  const found = resolveExistingFileInsideProject(projectDir, candidates);
  if (!found) {
    return {
      absPath: null,
      relPath: null,
      sizeBytes: 0,
      mediaKind: 'none',
      customHtmlPath,
      inlineHtml,
      isCustomHtml,
    };
  }

  const ext = path.extname(found.absPath).toLowerCase();
  const mediaKind: 'image' | 'video' | 'none' = VIDEO_EXTENSIONS.has(ext)
    ? 'video'
    : IMAGE_EXTENSIONS.has(ext)
      ? 'image'
      : 'none';

  return {
    absPath: found.absPath,
    relPath: found.relPath,
    sizeBytes: found.sizeBytes,
    mediaKind,
    customHtmlPath,
    inlineHtml,
    isCustomHtml,
  };
}

// ---------------------------------------------------------------------------
// FFmpeg / FFprobe Binary Resolution & Subprocess Helpers (Windows-resilient)
// ---------------------------------------------------------------------------

export interface BinaryResolveOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  existsFn?: (p: string) => boolean;
}

function findExecutableInPath(
  names: string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  existsFn: (p: string) => boolean
): string | null {
  const pathVal = String(env.PATH || env.Path || '').trim();
  if (!pathVal) return null;
  const sep = platform === 'win32' ? ';' : ':';
  const joinFn = platform === 'win32' ? path.win32.join : path.join;
  for (const rawDir of pathVal.split(sep)) {
    const dir = rawDir.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    for (const name of names) {
      const candidate = joinFn(dir, name);
      try {
        if (existsFn(candidate)) return candidate;
      } catch {
        // ignore unreadable PATH directory
      }
    }
  }
  return null;
}

/**
 * v5.2.4: Resolves the local `ffmpeg` binary path reliably on Windows & POSIX:
 *   1. `process.env.FFMPEG_PATH`
 *   2. Common Windows installation folders (Chocolatey, C:\ffmpeg\bin, WinGet Links, Program Files)
 *   3. `PATH` lookup (`ffmpeg.exe` / `ffmpeg`)
 *   4. Fallback `'ffmpeg'`
 */
export function resolveFfmpegBinary(opts?: BinaryResolveOptions): string {
  const env = opts?.env ?? process.env;
  const platform = opts?.platform ?? process.platform;
  const existsFn = opts?.existsFn ?? ((p: string) => fs.existsSync(p));
  const isWin = platform === 'win32';

  const envPath = String(env.FFMPEG_PATH || '').trim().replace(/^"|"$/g, '');
  if (envPath) {
    if (existsFn(envPath)) return envPath;
    if (!/[\\/]/.test(envPath)) return envPath;
  }

  if (isWin) {
    const localAppData = String(env.LOCALAPPDATA || '').trim();
    const winCandidates: string[] = [
      'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
      'C:\\ffmpeg\\bin\\ffmpeg.exe',
      ...(localAppData
        ? [path.win32.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe')]
        : []),
      'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
    ];
    for (const cand of winCandidates) {
      try {
        if (existsFn(cand)) return cand;
      } catch {
        // ignore
      }
    }
  }

  const fromPath = findExecutableInPath(
    isWin ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg'],
    env,
    platform,
    existsFn
  );
  if (fromPath) return fromPath;

  return 'ffmpeg';
}

/**
 * v5.2.4: Resolves the local `ffprobe` binary path reliably on Windows & POSIX:
 *   1. `process.env.FFPROBE_PATH`
 *   2. Sibling `ffprobe(.exe)` next to resolved `ffmpeg` binary
 *   3. Common Windows installation folders (Chocolatey, C:\ffmpeg\bin, WinGet Links, Program Files)
 *   4. `PATH` lookup (`ffprobe.exe` / `ffprobe`)
 *   5. Fallback `'ffprobe'`
 */
export function resolveFfprobeBinary(opts?: BinaryResolveOptions): string {
  const env = opts?.env ?? process.env;
  const platform = opts?.platform ?? process.platform;
  const existsFn = opts?.existsFn ?? ((p: string) => fs.existsSync(p));
  const isWin = platform === 'win32';
  const joinFn = isWin ? path.win32.join : path.join;
  const dirnameFn = isWin ? path.win32.dirname : path.dirname;

  const envPath = String(env.FFPROBE_PATH || '').trim().replace(/^"|"$/g, '');
  if (envPath) {
    if (existsFn(envPath)) return envPath;
    if (!/[\\/]/.test(envPath)) return envPath;
  }

  // 2) Sibling ffprobe next to resolved ffmpeg binary
  const resolvedFfmpeg = resolveFfmpegBinary({ env, platform, existsFn });
  if (resolvedFfmpeg && /[\\/]/.test(resolvedFfmpeg)) {
    const siblingDir = dirnameFn(resolvedFfmpeg);
    const siblingNames = isWin ? ['ffprobe.exe', 'ffprobe'] : ['ffprobe'];
    for (const sibName of siblingNames) {
      const siblingPath = joinFn(siblingDir, sibName);
      try {
        if (existsFn(siblingPath)) return siblingPath;
      } catch {
        // ignore
      }
    }
  }

  // 3) Common Windows install locations
  if (isWin) {
    const localAppData = String(env.LOCALAPPDATA || '').trim();
    const winCandidates: string[] = [
      'C:\\ProgramData\\chocolatey\\bin\\ffprobe.exe',
      'C:\\ffmpeg\\bin\\ffprobe.exe',
      ...(localAppData
        ? [path.win32.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'ffprobe.exe')]
        : []),
      'C:\\Program Files\\ffmpeg\\bin\\ffprobe.exe',
    ];
    for (const cand of winCandidates) {
      try {
        if (existsFn(cand)) return cand;
      } catch {
        // ignore
      }
    }
  }

  // 4) PATH lookup
  const fromPath = findExecutableInPath(
    isWin ? ['ffprobe.exe', 'ffprobe'] : ['ffprobe'],
    env,
    platform,
    existsFn
  );
  if (fromPath) return fromPath;

  return 'ffprobe';
}

function spawnCollectBuffer(
  cmd: string,
  args: string[],
  timeoutMs = 15_000
): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
  const effectiveCmd =
    cmd === 'ffprobe'
      ? resolveFfprobeBinary()
      : cmd === 'ffmpeg'
        ? resolveFfmpegBinary()
        : cmd;

  return new Promise((resolve) => {
    let settled = false;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const finish = (result: { code: number | null; stdout: Buffer; stderr: string }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let proc: ChildProcess;
    try {
      proc = spawn(effectiveCmd, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
    } catch (err) {
      finish({
        code: -1,
        stdout: Buffer.alloc(0),
        stderr: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish({
        code: -1,
        stdout: Buffer.concat(stdoutChunks),
        stderr: 'Process timed out',
      });
    }, timeoutMs);

    proc.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    proc.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    proc.on('error', (err) => {
      clearTimeout(timer);
      finish({
        code: -1,
        stdout: Buffer.concat(stdoutChunks),
        stderr: err.message,
      });
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      finish({
        code,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
      });
    });
  });
}

async function probeMediaDurationSec(absPath: string): Promise<number | null> {
  const res = await spawnCollectBuffer(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=nk=1:nw=1',
      absPath,
    ],
    6000
  );
  if (res.code !== 0) return null;
  const parsed = Number.parseFloat(res.stdout.toString('utf-8').trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

async function probeImageDimensions(absPath: string): Promise<{ width: number; height: number }> {
  const res = await spawnCollectBuffer(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=s=x:p=0',
      absPath,
    ],
    5000
  );
  if (res.code === 0) {
    const match = res.stdout.toString('utf-8').trim().match(/^(\d+)x(\d+)/);
    if (match) {
      return { width: Number(match[1]), height: Number(match[2]) };
    }
  }
  return { width: 0, height: 0 };
}

/**
 * Measures luminance mean and standard deviation (0..255) on a compact 160x90 grayscale
 * frame decoded via FFmpeg (no temp files, fast ~20ms).
 */
export async function analyzeFrameLumaStats(
  absPath: string,
  mediaKind: 'image' | 'video'
): Promise<{ mean: number; stdDev: number } | null> {
  if (!fs.existsSync(absPath)) return null;

  let seekArgs: string[] = [];
  if (mediaKind === 'video') {
    const dur = await probeMediaDurationSec(absPath);
    if (dur && dur > 0.4) {
      seekArgs = ['-ss', (dur * 0.55).toFixed(3)];
    }
  }

  const runDecode = (extraSeek: string[]) =>
    spawnCollectBuffer(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        ...extraSeek,
        '-i',
        absPath,
        '-frames:v',
        '1',
        '-vf',
        'scale=160:90,format=gray',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'gray',
        'pipe:1',
      ],
      10_000
    );

  let res = await runDecode(seekArgs);
  if ((res.code !== 0 || res.stdout.length === 0) && seekArgs.length > 0) {
    res = await runDecode([]);
  }
  if (res.code !== 0 || res.stdout.length < 64) return null;

  const pixels = res.stdout;
  const n = pixels.length;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += pixels[i];
  }
  const mean = sum / n;

  let sqDiffSum = 0;
  for (let i = 0; i < n; i++) {
    const d = pixels[i] - mean;
    sqDiffSum += d * d;
  }
  const stdDev = Math.sqrt(sqDiffSum / n);
  return {
    mean: Number(mean.toFixed(2)),
    stdDev: Number(stdDev.toFixed(2)),
  };
}

// ---------------------------------------------------------------------------
// 1. Era & Domain Anchor Sheet (`ensureEraAnchorSheet`)
// ---------------------------------------------------------------------------

function normalizeStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((v) => String(v ?? '').trim())
    .filter((s) => s.length > 0)
    .slice(0, 16);
}

function normalizeTimelineEras(val: unknown): TimelineEraAnchor[] | undefined {
  if (!Array.isArray(val)) return undefined;
  const out: TimelineEraAnchor[] = [];
  for (const item of val) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const label = String(obj.label || '').trim();
    const era = String(obj.era || '').trim();
    const region = String(obj.region || '').trim();
    if (!label && !era) continue;
    out.push({
      label: label || era,
      era: era || label,
      region: region || 'Genel',
      allowedArchitecture: normalizeStringArray(obj.allowedArchitecture),
      allowedGarments: normalizeStringArray(obj.allowedGarments),
    });
    if (out.length >= 12) break;
  }
  return out.length > 0 ? out : undefined;
}

function normalizeEraAnchorSheet(
  raw: Record<string, unknown>,
  modelUsed?: string
): EraAnchorSheet {
  const timelineEras = normalizeTimelineEras(raw.timelineEras);
  return {
    genre: String(raw.genre || 'belgesel').trim() || 'belgesel',
    era: String(raw.era || 'Belirtilmemiş dönem').trim() || 'Belirtilmemiş dönem',
    region: String(raw.region || 'Genel').trim() || 'Genel',
    allowedGarments: normalizeStringArray(raw.allowedGarments),
    allowedArchitecture: normalizeStringArray(raw.allowedArchitecture),
    allowedProps: normalizeStringArray(raw.allowedProps),
    forbiddenAnachronisms: normalizeStringArray(raw.forbiddenAnachronisms),
    iconographyRules: normalizeStringArray(raw.iconographyRules),
    ambientPalette: normalizeStringArray(raw.ambientPalette),
    ...(timelineEras ? { timelineEras } : {}),
    generatedAt:
      typeof raw.generatedAt === 'string' && raw.generatedAt.trim()
        ? raw.generatedAt
        : new Date().toISOString(),
    ...(modelUsed ? { modelUsed } : typeof raw.modelUsed === 'string' ? { modelUsed: raw.modelUsed } : {}),
  };
}

function buildDocumentarySummaryForAnchor(
  projectSlug: string,
  timeline: AuditTimelineDocument
): string {
  const title = String(timeline.projectTitle || timeline.title || projectSlug).trim();
  const chapters = (timeline.chapterTitles || [])
    .map((c) => String(c?.title || '').trim())
    .filter(Boolean)
    .slice(0, 15);

  const scenes = Array.isArray(timeline.scenes) ? timeline.scenes : [];
  const sampleIndices = new Set<number>();
  for (let i = 0; i < Math.min(8, scenes.length); i++) sampleIndices.add(i);
  if (scenes.length > 10) {
    const mid = Math.floor(scenes.length / 2);
    for (let i = mid - 2; i <= mid + 2; i++) {
      if (i >= 0 && i < scenes.length) sampleIndices.add(i);
    }
    for (let i = Math.max(0, scenes.length - 4); i < scenes.length; i++) sampleIndices.add(i);
  }

  const narrationSamples = Array.from(sampleIndices)
    .sort((a, b) => a - b)
    .map((idx) => {
      const sc = scenes[idx];
      const scTitle = String(sc?.cleanTitle || sc?.title || '').trim();
      const excerpt = String(sc?.matchedExcerpt || sc?.transcriptSnippet || '').trim();
      const era = String(sc?.era || '').trim();
      return `#${idx + 1} ${scTitle}${era ? ` [${era}]` : ''}: ${excerpt.slice(0, 160)}`;
    })
    .filter((line) => line.length > 5);

  const transcriptFallback =
    narrationSamples.length === 0
      ? (timeline.transcriptSegments || [])
          .slice(0, 20)
          .map((s) => String(s?.text || '').trim())
          .filter(Boolean)
          .join(' ')
          .slice(0, 1200)
      : '';

  const parts = [
    `PROJE BAŞLIĞI: ${title}`,
    chapters.length > 0 ? `BÖLÜM BAŞLIKLARI:\n- ${chapters.join('\n- ')}` : '',
    narrationSamples.length > 0
      ? `ANLATIM ÖZETİ (ÖRNEK SAHNELER):\n${narrationSamples.join('\n')}`
      : transcriptFallback
        ? `ANLATIM ÖZETİ:\n${transcriptFallback}`
        : '',
  ].filter(Boolean);

  return parts.join('\n\n').slice(0, 4200);
}

export async function ensureEraAnchorSheet(params: {
  projectDir: string;
  projectSlug: string;
  timeline: AuditTimelineDocument;
  forceRefresh?: boolean;
  llmInvoker?: QualityAuditLlmInvoker;
  parserHooks?: QualityAuditParserHooks;
  harnessesDir?: string;
  signal?: AbortSignal;
}): Promise<{ eraAnchor: EraAnchorSheet; cached: boolean }> {
  const anchorPath = resolveInsideDir(params.projectDir, 'era_anchor.json');
  if (!anchorPath) {
    throw new Error('Geçersiz proje yolu (era_anchor.json).');
  }

  if (!params.forceRefresh && fs.existsSync(anchorPath)) {
    try {
      const existing = await readJsonWithRetry<Record<string, unknown>>(anchorPath);
      if (
        existing &&
        typeof existing === 'object' &&
        typeof existing.era === 'string' &&
        existing.era.trim().length > 0
      ) {
        return {
          eraAnchor: normalizeEraAnchorSheet(existing),
          cached: true,
        };
      }
    } catch {
      // Regenerate if cached file is corrupt
    }
  }

  if (!params.llmInvoker) {
    throw new Error(
      'Dönem & Alan Çıpa Kartı (era_anchor.json) üretmek için aktif bir LLM bağlantısı (Hydrogen / Colab) gereklidir.'
    );
  }

  const systemInstruction = loadHarness('era_anchor', undefined, {
    baseDir: params.harnessesDir,
  });
  const docSummary = buildDocumentarySummaryForAnchor(params.projectSlug, params.timeline);
  const prompt = `${docSummary}\n\nYukarıdaki belgesel bilgilerine göre yalnızca geçerli ve kompakt tek bir EraAnchorSheet JSON nesnesi döndür.`;

  const llmRes = await params.llmInvoker({
    prompt,
    systemInstruction,
    label: `qa_era_anchor:${params.projectSlug}`,
    allowFlashFallback: false,
    signal: params.signal,
  });

  const parseObj = params.parserHooks?.parseJsonObject || fallbackParseJsonObject;
  const parsed = parseObj<Record<string, unknown>>(llmRes.text || '{}');
  const eraAnchor = normalizeEraAnchorSheet(parsed || {}, llmRes.modelUsed);

  await withProjectTimelineLock(params.projectSlug, async () => {
    await fsp.mkdir(path.dirname(anchorPath), { recursive: true });
    await writeJsonFileAtomic(anchorPath, eraAnchor);
  });

  return { eraAnchor, cached: false };
}

// ---------------------------------------------------------------------------
// 2. Zero-Quota Local Deterministic Pre-Checks (`runLocalPreChecks`)
// ---------------------------------------------------------------------------

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

export function extractVisibleTextFromHtml(html: string): string {
  return decodeBasicHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

const HTML_ENGLISH_PLACEHOLDER_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'Lorem ipsum', re: /\bLorem\s+ipsum\b/i },
  { label: 'Placeholder', re: /\bPlaceholder\b/i },
  { label: 'Insert text', re: /\bInsert\s+text(?:\s+here)?\b/i },
  { label: 'Subtitle here', re: /\bSubtitle\s+here\b/i },
  { label: 'Your title here', re: /\bYour\s+title(?:\s+here)?\b/i },
  { label: 'Sample text', re: /\bSample\s+text\b/i },
  { label: 'Add caption', re: /\bAdd\s+caption\b/i },
  { label: 'Chapter Title', re: /\bChapter\s+Title\b/i },
  { label: 'Scene Title', re: /\bScene\s+Title\b/i },
  { label: 'Step N', re: /\bStep\s+[1-9]\b/ },
  { label: 'Slide N', re: /\bSlide\s+[1-9]\b/ },
  { label: 'Coming soon', re: /\bComing\s+soon\b/i },
];

const HTML_MOJIBAKE_REGEX =
  /(?:Ã§|Ã‡|ÄŸ|Äž|ÅŸ|Åž|Ã¼|Ãœ|Ã¶|Ã–|Ä±|Ä°|Ã¢|Ã®|Ã»|â€™|â€œ|â€\x9d|â€”|ï¿½|\uFFFD)/g;

// Zero-false-positive patterns for broken JS toUpperCase()/ASCII-I Turkish corruptions.
// Explicitly avoids valid dotless-I words (Irak, Irmak, Işık, Isı, Ilıca, Iğdır, Isparta, Irk).
const HTML_BROKEN_TURKISH_I_REGEX =
  /\b(?:I(?:erleşik\p{L}*|erleşim\p{L}*|badet(?:hane\p{L}*)?|nanç\p{L}*|nsan\p{L}*|lk\p{L}*|çin|kinci\p{L}*|lahi\p{L}*|şaret\p{L}*|sim\p{L}*|slam\p{L}*|mparator\p{L}*|konografi\p{L}*|nşa\p{L}*|letişim\p{L}*|ktidar\p{L}*|htimal\p{L}*|leri\p{L}*|çeri\p{L}*|zmir\p{L}*|stanbul\p{L}*|skender\p{L}*)|i[A-ZÇĞÖŞÜ]{2,})\b/gu;

export function auditHtmlVisibleTextDeterministic(params: {
  htmlContent: string;
  sceneIndex: number;
  orderNumber: number;
  sceneTitle: string;
}): QualityAuditIssue[] {
  const visibleText = extractVisibleTextFromHtml(params.htmlContent);
  if (!visibleText) return [];

  const found: QualityAuditIssue[] = [];

  // 1) English placeholder / template leftovers
  const placeholderMatches: string[] = [];
  for (const pat of HTML_ENGLISH_PLACEHOLDER_PATTERNS) {
    const m = visibleText.match(pat.re);
    if (m) placeholderMatches.push(m[0]);
  }
  if (placeholderMatches.length > 0) {
    const uniq = Array.from(new Set(placeholderMatches)).slice(0, 4);
    const evidence = `HTML görünür metninde İngilizce yer tutucu / şablon artığı tespit edildi: ${uniq.join(', ')}`;
    found.push({
      id: buildQualityIssueId({
        sceneIndex: params.sceneIndex,
        category: 'turkish_text',
        source: 'local_html',
        evidence,
      }),
      sceneIndex: params.sceneIndex,
      orderNumber: params.orderNumber,
      sceneTitle: params.sceneTitle,
      severity: 'critical',
      category: 'turkish_text',
      visualObservation: `HTML animasyonunda çevrilmemiş İngilizce şablon metni var (${uniq.join(', ')}).`,
      evidence,
      fixHint:
        'HTML kaynağındaki İngilizce yer tutucu metinleri sahneye uygun Türkçe başlık/etiketlerle değiştirin.',
      source: 'local_html',
    });
  }

  // 2) Turkish UTF-8 mojibake / encoding corruption
  const mojibakeMatches = visibleText.match(HTML_MOJIBAKE_REGEX);
  if (mojibakeMatches && mojibakeMatches.length > 0) {
    const uniq = Array.from(new Set(mojibakeMatches)).slice(0, 5);
    const evidence = `HTML görünür metninde Türkçe karakter kodlama bozulması (mojibake) tespit edildi: ${uniq.join(', ')}`;
    found.push({
      id: buildQualityIssueId({
        sceneIndex: params.sceneIndex,
        category: 'turkish_text',
        source: 'local_html',
        evidence,
      }),
      sceneIndex: params.sceneIndex,
      orderNumber: params.orderNumber,
      sceneTitle: params.sceneTitle,
      severity: 'critical',
      category: 'turkish_text',
      visualObservation: `Animasyon metninde bozuk Türkçe karakter dizileri görünüyor (${uniq.join(', ')}).`,
      evidence,
      fixHint:
        'HTML dosyasını UTF-8 olarak kaydedip bozuk karakterleri (ç, ğ, ş, ü, ö, ı, İ) düzeltin.',
      source: 'local_html',
    });
  }

  // 3) Obvious broken Turkish I/i casing from ASCII toUpperCase() bugs
  const brokenIMatches = visibleText.match(HTML_BROKEN_TURKISH_I_REGEX);
  if (brokenIMatches && brokenIMatches.length > 0) {
    const uniq = Array.from(new Set(brokenIMatches)).slice(0, 4);
    const evidence = `HTML görünür metninde hatalı Türkçe İ/I harf dönüşümü tespit edildi: ${uniq.join(', ')}`;
    found.push({
      id: buildQualityIssueId({
        sceneIndex: params.sceneIndex,
        category: 'turkish_text',
        source: 'local_html',
        evidence,
      }),
      sceneIndex: params.sceneIndex,
      orderNumber: params.orderNumber,
      sceneTitle: params.sceneTitle,
      severity: 'critical',
      category: 'turkish_text',
      visualObservation: `Animasyon metninde Türkçe İ/I dönüşüm hatası var (${uniq.join(', ')}).`,
      evidence,
      fixHint:
        'Bozuk Türkçe kelimeleri doğru İ/I harfleriyle düzeltin ve JavaScript tarafında toLocaleUpperCase("tr-TR") kullanın.',
      source: 'local_html',
    });
  }

  return found;
}

const HTML_DECORATIVE_EXEMPT_SELECTOR_RE =
  /(?:::?(?:before|after)\b|(?:^|[\s>+~,.#_-])(?:backdrop|photo-bg|bg-layer|bg-img|bg-media|bg-wrap|bg-glow|background(?:-(?:layer|img|wrap|photo|glow))?|canvas|grain|noise|vignette|fog|smoke|mist|glow|ambient|aura|beam|orb|ray|rays|particle|particles|dust|spark|sparks|ember|embers|star|stars|dot|dots|badge-dot|status-dot|line|lines|divider|rule|accent-bar|bar-fill|progress|stripe|corner|corners|tick|ticks|marker|pin|pulse|ring|shimmer|sheen|reflection|shadow|ken-burns|parallax-bg|bullet|icon|caret|arrow|chevron|connector|stem|track|fill)(?:$|[\s>+~,.#:_\-\[]))/i;

const HTML_LAYOUT_TARGET_SELECTOR_RE =
  /(?:^|[\s>+~])(?:header|h1|h2|h3|main|section)\b|[.#](?:[a-z0-9_-]*(?:header|title|hero|headline|stage|cv5-stage|cv5-safe-area|card|panel|hud-top|top-bar|topbar|banner|quote|timeline|chart|map|content|wrapper|container|main|layout|grid|split|box)(?:[a-z0-9_-]*))\b/i;

const HTML_INNER_BADGE_SELECTOR_RE =
  /[.#](?:[a-z0-9_-]*(?:badge|chip|pill|tag|eyebrow|sub-label|card-label|meta|ribbon|stamp|node)(?:[a-z0-9_-]*))\b/i;

const HTML_TOP_LEVEL_HEADER_SELECTOR_RE =
  /(?:^|[\s>+~])(?:header|h1|h2)\b|[.#](?:[a-z0-9_-]*(?:hero|title|headline|hud-top|top-bar|topbar|banner|stage|cv5-stage)(?:[a-z0-9_-]*))\b/i;

function inspectCssDeclarationsForOverflow(
  selector: string,
  declBody: string,
  risks: string[]
): void {
  const cleanSel = selector.replace(/\s+/g, ' ').trim();
  if (!cleanSel || cleanSel.startsWith('@')) return;

  // Split comma-separated selector lists; skip if EVERY selector in the list is decorative/ambient/pseudo
  const selectorParts = cleanSel
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (selectorParts.length === 0) return;

  const targetParts = selectorParts.filter(
    (part) =>
      !HTML_DECORATIVE_EXEMPT_SELECTOR_RE.test(part) &&
      HTML_LAYOUT_TARGET_SELECTOR_RE.test(part)
  );
  if (targetParts.length === 0) return;

  const isTopLevelHeader = targetParts.some((p) => HTML_TOP_LEVEL_HEADER_SELECTOR_RE.test(p));
  const isInnerBadgeOnly =
    !isTopLevelHeader && targetParts.every((p) => HTML_INNER_BADGE_SELECTOR_RE.test(p));

  const body = declBody.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const isFullBleedOverlay =
    /(?:bottom\s*:\s*0(?:\s|px|;|$)|height\s*:\s*100(?:%|vh)|inset\s*:\s*0(?:\s|px|;|$))/i.test(
      body
    );

  // 1) top: ...px check
  const topRe = /(?:^|[;\s{])top\s*:\s*(-?\d+(?:\.\d+)?)\s*px\b/gi;
  let topMatch: RegExpExecArray | null;
  while ((topMatch = topRe.exec(body)) !== null) {
    const topVal = Number.parseFloat(topMatch[1]);
    if (!Number.isFinite(topVal)) continue;
    if (topVal === 0 && isFullBleedOverlay) continue;
    // Inner card badge/chip positive top: 1..16px is normal card-relative positioning (0 false positives)
    if (topVal >= 1 && topVal <= 16 && (isInnerBadgeOnly || !isTopLevelHeader)) continue;
    if (topVal < 0) {
      risks.push(`top:${topVal}px (<0px)`);
    } else if (topVal < 24 && isTopLevelHeader) {
      risks.push(`top:${topVal}px (<24px)`);
    }
  }

  // 2) Negative margin-top or negative translateY pushing titles/cards above safe edge
  const negMarginRe = /(?:^|[;\s{])margin-top\s*:\s*(-\d+(?:\.\d+)?)\s*px\b/gi;
  let negMargin: RegExpExecArray | null;
  while ((negMargin = negMarginRe.exec(body)) !== null) {
    const v = Number.parseFloat(negMargin[1]);
    if (Number.isFinite(v) && v <= -12) {
      risks.push(`margin-top:${v}px`);
    }
  }

  const negTranslateRe = /\btranslateY\s*\(\s*(-\d+(?:\.\d+)?)\s*px\s*\)/gi;
  let negTranslateY: RegExpExecArray | null;
  while ((negTranslateY = negTranslateRe.exec(body)) !== null) {
    const v = Number.parseFloat(negTranslateY[1]);
    if (Number.isFinite(v) && v <= -24) {
      risks.push(`translateY(${v}px)`);
    }
  }

  // 3) Foreground scale > 1.05 on layout containers
  const scaleRe = /\bscale(?:3d|X|Y)?\s*\(\s*(\d+(?:\.\d+)?)/gi;
  let scaleMatch: RegExpExecArray | null;
  while ((scaleMatch = scaleRe.exec(body)) !== null) {
    const sVal = Number.parseFloat(scaleMatch[1]);
    if (Number.isFinite(sVal) && sVal > 1.05) {
      risks.push(`scale(${sVal})`);
    }
  }
}

/**
 * Belgesel Stüdyosu v4.9.9 — Akıllı CSS Seçici-Farkındalıklı 0-LLM Lokal HTML Üst/Kenar Taşma Denetçisi.
 * Yalnızca gerçek üst-düzey başlık/kart/sahne konteynerlerinde (`header`, `h1`, `h2`, `.title`,
 * `.hero`, `.stage`, `.card`, `.hud-top`, `.banner`) tehlikeli taşma/negatif konum veya aşırı
 * `scale(>1.05)` varsa uyarır; dekoratif arka plan glow/blur/orb/ray/dot/line/pseudo-element
 * (`::before`, `::after`, `.ambient-glow`, `.badge-dot`) ve kart-içi küçük rozet `top: 1..16px`
 * kurallarına sahte alarm VERMEZ.
 */
export function auditHtmlOverflowRiskDeterministic(params: {
  htmlContent: string;
  sceneIndex: number;
  orderNumber: number;
  sceneTitle: string;
}): QualityAuditIssue[] {
  const html = String(params.htmlContent || '');
  if (!html.trim()) return [];
  // Protected brand templates are never flagged
  if (/brandLogo|fallbackEmblem|data-brand-intro/i.test(html)) return [];

  const withoutOverride = html.replace(
    /<style\b[^>]*\bid\s*=\s*["']cinema-theme-override["'][^>]*>[\s\S]*?<\/style>/gi,
    ''
  );
  const risks: string[] = [];

  // 1) Parse <style> blocks with real CSS selector awareness (stripping @keyframes blocks first)
  const styleBlocks = withoutOverride.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || [];
  for (const block of styleBlocks) {
    let css = block
      .replace(/^<style\b[^>]*>/i, '')
      .replace(/<\/style>$/i, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    // Strip @keyframes { ... { ... } ... } blocks so keyframe offsets aren't misread as selectors
    css = css.replace(/@(?:-webkit-)?keyframes\b[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/gi, '');
    // Unwrap @media wrappers while keeping their inner rules
    css = css.replace(/@media\b[^{]*\{/gi, '').replace(/@supports\b[^{]*\{/gi, '');

    const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
    let m: RegExpExecArray | null;
    while ((m = ruleRe.exec(css)) !== null) {
      inspectCssDeclarationsForOverflow(m[1] || '', m[2] || '', risks);
    }
  }

  // 2) Inspect inline style="..." on HTML elements using their tag + class + id as synthetic selector
  const htmlNoStyleScript = withoutOverride
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const inlineTagRe = /<([a-z][a-z0-9-]*)\b([^>]*\bstyle\s*=\s*["'][^"']+["'][^>]*)>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = inlineTagRe.exec(htmlNoStyleScript)) !== null) {
    const tag = (tagMatch[1] || '').toLowerCase();
    const attrs = tagMatch[2] || '';
    const styleAttrMatch = /\bstyle\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!styleAttrMatch) continue;
    const classMatch = /\bclass\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const idMatch = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const classes = classMatch
      ? classMatch[1]
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((c) => `.${c}`)
          .join('')
      : '';
    const idSel = idMatch ? `#${idMatch[1].trim()}` : '';
    const syntheticSelector = `${tag}${idSel}${classes}`;
    inspectCssDeclarationsForOverflow(syntheticSelector, styleAttrMatch[1], risks);
  }

  if (risks.length === 0) return [];
  const uniq = Array.from(new Set(risks)).slice(0, 4);
  const evidence = `custom_html içinde üst/kenar taşma riski tespit edildi: ${uniq.join(', ')}`;
  return [
    {
      id: buildQualityIssueId({
        sceneIndex: params.sceneIndex,
        category: 'visual_defect',
        source: 'local_html',
        evidence,
      }),
      sceneIndex: params.sceneIndex,
      orderNumber: params.orderNumber,
      sceneTitle: params.sceneTitle,
      severity: 'warning',
      category: 'visual_defect',
      visualObservation: `HTML animasyonunda başlık/kartların üst veya yan kenardan kesilme riski var (${uniq.join(', ')}).`,
      evidence,
      fixHint:
        '4-kenar Broadcast Safe-Box (üst/alt >=52px, sol/sağ >=64px) kuralını uygulayın ve aşırı scale/negatif translateY değerlerini kaldırın.',
      source: 'local_html',
    },
  ];
}

const CSS_CIRCLE_RADIUS_REGEX = /border-radius\s*:\s*(?:50%|100%|999\d*px)(?![0-9a-zA-Z%])/i;

function extractCssCircleClassNames(html: string): Set<string> {
  const classes = new Set<string>();
  const styleBlocks = html.match(/<style[\s\S]*?<\/style>/gi) || [];
  const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
  for (const block of styleBlocks) {
    const inner = block.replace(/<\/?style[^>]*>/gi, '');
    let match: RegExpExecArray | null;
    while ((match = ruleRe.exec(inner)) !== null) {
      const selector = match[1] || '';
      const body = match[2] || '';
      if (CSS_CIRCLE_RADIUS_REGEX.test(body)) {
        const clsMatches = selector.match(/\.[a-zA-Z_-][a-zA-Z0-9_-]*/g) || [];
        for (const cls of clsMatches) {
          classes.add(cls.slice(1));
        }
      }
    }
  }
  return classes;
}

const LOCAL_CRESCENT_OR_STAR_REGEX =
  /(h[iİ]lal|crescent|y[ıI]ld[ıI]z|y[iİ]ld[iİ]z|star|☾|☪|★|☆|clipPath|<mask\b|<path\b[^>]*\bd\s*=\s*["'][^"']*[aA][^"']*["'])/i;

function detectIslamicEmptyCircleInHtml(
  htmlContent: string,
  narrationContext: string
): { detected: boolean; kind: 'svg_circle' | 'css_circle' | null } {
  if (!ISLAM_CONTEXT_REGEX.test(narrationContext)) {
    return { detected: false, kind: null };
  }

  const cssCircleClasses = extractCssCircleClassNames(htmlContent);
  const hasGlobalSvgCircle = /<circle\b/i.test(htmlContent);
  const hasGlobalCssCircle =
    CSS_CIRCLE_RADIUS_REGEX.test(htmlContent) || cssCircleClasses.size > 0;
  const hasGlobalCrescentOrStar =
    CRESCENT_OR_STAR_SIGNAL_REGEX.test(htmlContent) ||
    /<path\b[^>]*\bd\s*=\s*["'][^"']*[aA][^"']*["']/i.test(htmlContent);

  if (!hasGlobalCrescentOrStar) {
    if (hasGlobalSvgCircle) return { detected: true, kind: 'svg_circle' };
    if (hasGlobalCssCircle) return { detected: true, kind: 'css_circle' };
  }

  // Multi-religion / comparative infographic check: inspect local markup around any Islam label
  const globalIslamRe = new RegExp(ISLAM_CONTEXT_REGEX.source, 'giu');
  const htmlWithoutStyle = htmlContent
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ');

  let m: RegExpExecArray | null;
  while ((m = globalIslamRe.exec(htmlWithoutStyle)) !== null) {
    const start = Math.max(0, m.index - 650);
    const end = Math.min(htmlWithoutStyle.length, m.index + m[0].length + 650);
    const localBlock = htmlWithoutStyle.slice(start, end);
    if (LOCAL_CRESCENT_OR_STAR_REGEX.test(localBlock)) {
      continue;
    }
    if (/<circle\b/i.test(localBlock)) {
      return { detected: true, kind: 'svg_circle' };
    }
    if (CSS_CIRCLE_RADIUS_REGEX.test(localBlock)) {
      return { detected: true, kind: 'css_circle' };
    }
    if (cssCircleClasses.size > 0) {
      const classAttrRe = /class\s*=\s*["']([^"']+)["']/gi;
      let cm: RegExpExecArray | null;
      while ((cm = classAttrRe.exec(localBlock)) !== null) {
        const classTokens = cm[1].split(/\s+/);
        if (classTokens.some((tok) => cssCircleClasses.has(tok))) {
          return { detected: true, kind: 'css_circle' };
        }
      }
    }
  }

  return { detected: false, kind: null };
}

const DUPLICATE_MEDIA_GENERIC_BASENAMES = new Set([
  'index.html',
  'index.htm',
  'main.html',
  'scene.html',
]);

interface NormalizedSceneMediaRef {
  displayPath: string;
  pathKeys: string[];
  baseName: string;
  absPath: string | null;
  fingerprint: string | null;
  isRenderedMotionOutput: boolean;
  isEmbeddedMotionPhoto: boolean;
}

const EMBEDDED_MOTION_PHOTO_FIELD_RE = /^motionSpec\.data\./i;

function isMotionGraphicSceneObj(scene: AuditTimelineScene): boolean {
  const mt = String(scene.mediaType || '').trim().toLowerCase();
  if (mt === 'motion_graphic') return true;
  if (scene.motionSpec && typeof scene.motionSpec === 'object' && scene.motionSpec.template) {
    return true;
  }
  return false;
}

function isRenderedMotionOutputRef(
  scene: AuditTimelineScene,
  sourceField: string,
  normPathKey: string
): boolean {
  if (!isMotionGraphicSceneObj(scene)) return false;
  if (EMBEDDED_MOTION_PHOTO_FIELD_RE.test(sourceField)) return false;
  if (sourceField === 'motionSpec.renderedPath') return true;
  if (normPathKey.includes('media/motion/') || normPathKey.startsWith('motion/')) return true;
  if (
    (sourceField === 'filename' || sourceField.startsWith('videoClips[')) &&
    VIDEO_EXTENSIONS.has(path.posix.extname(normPathKey))
  ) {
    return true;
  }
  return false;
}

function computeMotionSceneContentSignature(scene: AuditTimelineScene): string {
  if (!isMotionGraphicSceneObj(scene)) return '';
  const tpl = String(scene.motionSpec?.template || '').trim().toLowerCase();
  const title = String(scene.cleanTitle || scene.title || '').trim().toLocaleLowerCase('tr-TR');
  const excerpt = String(scene.matchedExcerpt || scene.transcriptSnippet || '')
    .trim()
    .slice(0, 240)
    .toLocaleLowerCase('tr-TR');
  const customHtml = String(scene.customHtmlPath || scene.motionSpec?.customHtmlPath || '').trim();
  const inlineHtmlHash = scene.motionSpec?.inlineHtml
    ? crypto.createHash('sha1').update(String(scene.motionSpec.inlineHtml)).digest('hex').slice(0, 12)
    : '';
  const rawData =
    scene.motionSpec?.data && typeof scene.motionSpec.data === 'object'
      ? (scene.motionSpec.data as Record<string, unknown>)
      : {};
  const excludedDataKeys = new Set([
    'imagePath',
    'backdropPath',
    'backgroundImage',
    'photoPath',
    'sourceImage',
    'imageUrl',
    'leftImagePath',
    'rightImagePath',
    'sourceFile',
    'localPath',
    'images',
    'needsAiBackdrop',
  ]);
  const sortedEntries: Array<[string, unknown]> = [];
  for (const k of Object.keys(rawData).sort()) {
    if (excludedDataKeys.has(k)) continue;
    const v = rawData[k];
    if (v === undefined || v === null || v === '') continue;
    sortedEntries.push([k, v]);
  }
  const payload = JSON.stringify({
    tpl,
    title,
    excerpt,
    customHtml,
    inlineHtmlHash,
    data: sortedEntries,
  });
  return crypto.createHash('sha1').update(payload).digest('hex');
}

function isFingerprintableMediaPath(absPath: string): boolean {
  const ext = path.extname(absPath).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext) || VIDEO_EXTENSIONS.has(ext);
}

function normalizeSceneMediaPathForDuplicateCheck(
  raw: unknown,
  projectDir: string
): { displayPath: string; pathKey: string; baseName: string } | null {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;
  if (/^data:/i.test(cleaned)) return null;

  // Strip query string / URL hash if present
  cleaned = cleaned.split('#')[0].split('?')[0].trim();
  if (!cleaned) return null;

  // If absolute path inside projectDir, relativize it
  if (projectDir && path.isAbsolute(cleaned)) {
    const rel = path.relative(path.resolve(projectDir), path.resolve(cleaned));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      cleaned = rel;
    }
  }

  const normalized = cleaned
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/')
    .trim();
  if (!normalized) return null;

  const baseName = path.posix.basename(normalized).toLowerCase();
  const ext = path.posix.extname(baseName);
  if (!baseName || !ext) return null;

  return {
    displayPath: normalized,
    pathKey: normalized.toLowerCase(),
    baseName,
  };
}

function collectUniqueSceneMediaRefs(
  scene: AuditTimelineScene,
  projectDir: string
): NormalizedSceneMediaRef[] {
  const rawCandidates: Array<{ raw: unknown; sourceField: string }> = extractSceneMediaRefs(
    scene
  ).map((item) => ({ raw: item.raw, sourceField: item.sourceField }));
  if (scene.customHtmlPath) {
    rawCandidates.push({ raw: scene.customHtmlPath, sourceField: 'customHtmlPath' });
  }
  if (scene.motionSpec?.customHtmlPath) {
    rawCandidates.push({
      raw: scene.motionSpec.customHtmlPath,
      sourceField: 'motionSpec.customHtmlPath',
    });
  }

  const uniqueRefs: NormalizedSceneMediaRef[] = [];
  const byPathKey = new Map<string, NormalizedSceneMediaRef>();
  const byBaseName = new Map<string, NormalizedSceneMediaRef>();
  const byAbsPath = new Map<string, NormalizedSceneMediaRef>();
  const byFingerprint = new Map<string, NormalizedSceneMediaRef>();

  for (const cand of rawCandidates) {
    const raw = cand.raw;
    const norm = normalizeSceneMediaPathForDuplicateCheck(raw, projectDir);
    if (!norm) continue;

    const isEmbeddedMotionPhoto = EMBEDDED_MOTION_PHOTO_FIELD_RE.test(cand.sourceField);
    const isRenderedMotionOutput = isRenderedMotionOutputRef(
      scene,
      cand.sourceField,
      norm.pathKey
    );

    let absPath: string | null = null;
    let fingerprint: string | null = null;
    const resolved = resolveLocalMediaPath(raw, { projectDir });
    if (resolved && isFingerprintableMediaPath(resolved)) {
      absPath = resolved;
      fingerprint = computeMediaFileFingerprint(resolved);
    }

    // Deduplicate within the SAME scene so filename + imagePath + motionSpec fields + previewUrl never self-collide
    const existing =
      byPathKey.get(norm.pathKey) ||
      (!DUPLICATE_MEDIA_GENERIC_BASENAMES.has(norm.baseName)
        ? byBaseName.get(norm.baseName)
        : undefined) ||
      (absPath ? byAbsPath.get(absPath) : undefined) ||
      (fingerprint ? byFingerprint.get(fingerprint) : undefined);

    if (existing) {
      if (!existing.pathKeys.includes(norm.pathKey)) {
        existing.pathKeys.push(norm.pathKey);
      }
      if (isEmbeddedMotionPhoto) {
        existing.isEmbeddedMotionPhoto = true;
        existing.isRenderedMotionOutput = false;
      }
      if (!existing.absPath && absPath) {
        existing.absPath = absPath;
        byAbsPath.set(absPath, existing);
      }
      if (!existing.fingerprint && fingerprint) {
        existing.fingerprint = fingerprint;
        byFingerprint.set(fingerprint, existing);
      }
      if (
        !/^api\/projects\//i.test(norm.displayPath) &&
        (/^api\/projects\//i.test(existing.displayPath) ||
          norm.displayPath.length > existing.displayPath.length)
      ) {
        existing.displayPath = norm.displayPath;
      }
      byPathKey.set(norm.pathKey, existing);
      continue;
    }

    const entry: NormalizedSceneMediaRef = {
      displayPath: norm.displayPath,
      pathKeys: [norm.pathKey],
      baseName: norm.baseName,
      absPath,
      fingerprint,
      isRenderedMotionOutput,
      isEmbeddedMotionPhoto,
    };
    uniqueRefs.push(entry);
    byPathKey.set(norm.pathKey, entry);
    if (!DUPLICATE_MEDIA_GENERIC_BASENAMES.has(norm.baseName)) {
      byBaseName.set(norm.baseName, entry);
    }
    if (absPath) {
      byAbsPath.set(absPath, entry);
    }
    if (fingerprint) {
      byFingerprint.set(fingerprint, entry);
    }
  }

  return uniqueRefs;
}

async function detectDuplicateMediaIssues(params: {
  projectDir: string;
  scenes: AuditTimelineScene[];
  targetIndexSet: Set<number>;
}): Promise<QualityAuditIssue[]> {
  const duplicateIssues: QualityAuditIssue[] = [];
  type DuplicateOwnerRecord = { sceneIndex: number; orderNumber: number; displayPath: string };
  const firstSeenByPath = new Map<string, DuplicateOwnerRecord>();
  const firstSeenByBase = new Map<string, DuplicateOwnerRecord>();
  const firstSeenByFingerprint = new Map<string, DuplicateOwnerRecord>();
  const reportedScenePairs = new Set<string>();
  const makePairKey = (a: number, b: number): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

  const perSceneCollected: Array<{
    sceneIndex: number;
    orderNumber: number;
    sceneTitle: string;
    isMotionGraphic: boolean;
    motionContentSignature: string;
    embeddedPhotoKeys: Set<string>;
    refs: NormalizedSceneMediaRef[];
  }> = [];

  for (let sceneIndex = 0; sceneIndex < params.scenes.length; sceneIndex += 1) {
    const scene = params.scenes[sceneIndex];
    if (!scene) continue;

    const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
    const sceneTitle = String(scene.cleanTitle || scene.title || `Sahne #${orderNumber}`).trim();
    const isMotionGraphic = isMotionGraphicSceneObj(scene);
    const motionContentSignature = isMotionGraphic ? computeMotionSceneContentSignature(scene) : '';
    const sceneRefs = collectUniqueSceneMediaRefs(scene, params.projectDir);
    const embeddedPhotoKeys = new Set<string>();
    for (const r of sceneRefs) {
      if (r.isEmbeddedMotionPhoto) {
        for (const pk of r.pathKeys) embeddedPhotoKeys.add(pk);
        if (r.fingerprint) embeddedPhotoKeys.add(`fp:${r.fingerprint}`);
      }
    }
    perSceneCollected.push({
      sceneIndex,
      orderNumber,
      sceneTitle,
      isMotionGraphic,
      motionContentSignature,
      embeddedPhotoKeys,
      refs: sceneRefs,
    });
    const reportedCollisionKeysForScene = new Set<string>();
    const reportedOwnerPairsForScene = new Set<string>();

    for (const ref of sceneRefs) {
      let nameOwner: DuplicateOwnerRecord | undefined;
      for (const pKey of ref.pathKeys) {
        nameOwner = firstSeenByPath.get(pKey);
        if (nameOwner) break;
      }
      if (!nameOwner && !DUPLICATE_MEDIA_GENERIC_BASENAMES.has(ref.baseName)) {
        nameOwner = firstSeenByBase.get(ref.baseName);
      }

      const fpOwner = ref.fingerprint ? firstSeenByFingerprint.get(ref.fingerprint) : undefined;

      // 1) Existing path/filename-based collision (deduplicated against content-fingerprint & dHash)
      if (nameOwner && nameOwner.sceneIndex !== sceneIndex) {
        reportedScenePairs.add(makePairKey(nameOwner.sceneIndex, sceneIndex));
        const collisionKey = `${nameOwner.sceneIndex}|${
          DUPLICATE_MEDIA_GENERIC_BASENAMES.has(ref.baseName) ? ref.pathKeys[0] : ref.baseName
        }`;
        if (ref.fingerprint) {
          reportedOwnerPairsForScene.add(`${nameOwner.sceneIndex}|fp:${ref.fingerprint}`);
          if (!firstSeenByFingerprint.has(ref.fingerprint)) {
            firstSeenByFingerprint.set(ref.fingerprint, nameOwner);
          }
        }
        if (
          params.targetIndexSet.has(sceneIndex) &&
          !reportedCollisionKeysForScene.has(collisionKey)
        ) {
          reportedCollisionKeysForScene.add(collisionKey);
          const message = `Sahne #${nameOwner.orderNumber} ile aynı medya dosyası kullanılıyor: ${ref.displayPath}`;
          duplicateIssues.push({
            id: buildQualityIssueId({
              sceneIndex,
              category: 'duplicate_media',
              source: 'deterministic',
              evidence: message,
            }),
            sceneIndex,
            orderNumber,
            sceneTitle,
            severity: 'high',
            category: 'duplicate_media',
            message,
            description: message,
            visualObservation: message,
            evidence: message,
            fixHint: `Tekrarlanan medya dosyasını (${ref.displayPath}) farklı, benzersiz bir görsel, video veya animasyon ile değiştirin.`,
            source: 'deterministic',
          });
        }
        continue;
      }

      // 2) v4.7.1 + v4.7.2: 0-Quota SHA-256 content-fingerprint collision across differently named files
      // (including motion_graphic / living_photo `motionSpec.data.imagePath` & `videoClips[].path`)
      if (fpOwner && fpOwner.sceneIndex !== sceneIndex && ref.fingerprint) {
        reportedScenePairs.add(makePairKey(fpOwner.sceneIndex, sceneIndex));
        const fpCollisionKey = `${fpOwner.sceneIndex}|fp:${ref.fingerprint}`;
        if (
          params.targetIndexSet.has(sceneIndex) &&
          !reportedCollisionKeysForScene.has(fpCollisionKey) &&
          !reportedOwnerPairsForScene.has(fpCollisionKey)
        ) {
          reportedCollisionKeysForScene.add(fpCollisionKey);
          reportedOwnerPairsForScene.add(fpCollisionKey);
          const shortFp = shortFingerprint(ref.fingerprint);
          const message = `Sahne #${orderNumber} (${ref.displayPath}) ile Sahne #${fpOwner.orderNumber} (${fpOwner.displayPath}) farklı dosya adlarına rağmen birebir aynı medya içeriğine sahip (içerik parmak izi ${shortFp} eşleşmesi).`;
          duplicateIssues.push({
            id: buildQualityIssueId({
              sceneIndex,
              category: 'duplicate_media',
              source: 'deterministic',
              evidence: message,
            }),
            sceneIndex,
            orderNumber,
            sceneTitle,
            severity: 'high',
            category: 'duplicate_media',
            message,
            description: message,
            visualObservation: message,
            evidence: message,
            fixHint: `İçerik parmak izi (${shortFp}) çakışan kopya medyayı (${ref.displayPath}) Sahne #${fpOwner.orderNumber} (${fpOwner.displayPath}) dosyasından farklı, benzersiz bir görsel, video veya animasyon ile değiştirin.`,
            source: 'deterministic',
          });
        }
        continue;
      }

      const ownerRecord: DuplicateOwnerRecord = {
        sceneIndex,
        orderNumber,
        displayPath: ref.displayPath,
      };
      if (!nameOwner) {
        for (const pKey of ref.pathKeys) {
          if (!firstSeenByPath.has(pKey)) {
            firstSeenByPath.set(pKey, ownerRecord);
          }
        }
        if (!DUPLICATE_MEDIA_GENERIC_BASENAMES.has(ref.baseName) && !firstSeenByBase.has(ref.baseName)) {
          firstSeenByBase.set(ref.baseName, ownerRecord);
        }
      }
      if (ref.fingerprint && !firstSeenByFingerprint.has(ref.fingerprint)) {
        firstSeenByFingerprint.set(ref.fingerprint, ownerRecord);
      }
    }
  }

  // 3) v4.7.2: 0-Quota Cross-Format Visual Perceptual Hash (dHash) pass for unmatched scene pairs
  // Catches JPG <-> MP4 (Omni Image-to-Video / living_photo) and re-compressed PNG <-> JPG duplicates.
  const allAbsPathsForDHash: string[] = [];
  for (const item of perSceneCollected) {
    for (const ref of item.refs) {
      if (ref.absPath) {
        allAbsPathsForDHash.push(ref.absPath);
      }
    }
  }

  if (allAbsPathsForDHash.length >= 2) {
    const dHashByPath = await computeMediaFilesDHashBatch(allAbsPathsForDHash);
    const seenDHashRefs: Array<{
      sceneIndex: number;
      orderNumber: number;
      displayPath: string;
      dhash: string;
      isMotionGraphic: boolean;
      isRenderedMotionOutput: boolean;
      motionContentSignature: string;
      embeddedPhotoKeys: Set<string>;
    }> = [];

    const hasSharedEmbeddedPhoto = (a: Set<string>, b: Set<string>): boolean => {
      if (a.size === 0 || b.size === 0) return false;
      for (const k of a) {
        if (b.has(k)) return true;
      }
      return false;
    };

    for (const item of perSceneCollected) {
      const currentSceneHashes: Array<{
        displayPath: string;
        dhash: string;
        isRenderedMotionOutput: boolean;
      }> = [];
      for (const ref of item.refs) {
        if (!ref.absPath) continue;
        const dhash = dHashByPath.get(path.resolve(ref.absPath));
        if (!dhash) continue;
        currentSceneHashes.push({
          displayPath: ref.displayPath,
          dhash,
          isRenderedMotionOutput: ref.isRenderedMotionOutput,
        });

        for (const prev of seenDHashRefs) {
          if (prev.sceneIndex === item.sceneIndex) continue;
          const pairKey = makePairKey(prev.sceneIndex, item.sceneIndex);
          if (reportedScenePairs.has(pairKey)) continue;

          // v4.9.0 Zero False-Positive Shield:
          // Pure typographic/infographic motion_graphic outputs (highlighter_doc, split_compare,
          // quote_card, timeline_ribbon, stat_counter, etc.) share parchment/dark card backgrounds
          // and can collide in 9x8 grayscale dHash (Hamming 0-1/64) despite distinct text/data.
          // Never flag two distinct-content motion_graphic MP4s as duplicate_media unless they
          // share an embedded photo (`motionSpec.data.imagePath` / `backgroundImage` — already checked!).
          if (
            item.isMotionGraphic &&
            prev.isMotionGraphic &&
            ref.isRenderedMotionOutput &&
            prev.isRenderedMotionOutput &&
            !hasSharedEmbeddedPhoto(item.embeddedPhotoKeys, prev.embeddedPhotoKeys) &&
            item.motionContentSignature !== '' &&
            prev.motionContentSignature !== '' &&
            item.motionContentSignature !== prev.motionContentSignature
          ) {
            continue;
          }

          const dist = dHashHammingDistance(dhash, prev.dhash);
          if (dist <= DHASH_MAX_HAMMING_DISTANCE) {
            reportedScenePairs.add(pairKey);
            if (params.targetIndexSet.has(item.sceneIndex)) {
              const message = `Sahne #${item.orderNumber} (${ref.displayPath}) ile Sahne #${prev.orderNumber} (${prev.displayPath}) görsel olarak aynı kareyi/kaynağı kullanıyor (görsel benzerlik parmak izi (dHash — çapraz format / video eşleşmesi), Hamming mesafesi: ${dist}/64).`;
              duplicateIssues.push({
                id: buildQualityIssueId({
                  sceneIndex: item.sceneIndex,
                  category: 'duplicate_media',
                  source: 'deterministic',
                  evidence: message,
                }),
                sceneIndex: item.sceneIndex,
                orderNumber: item.orderNumber,
                sceneTitle: item.sceneTitle,
                severity: 'high',
                category: 'duplicate_media',
                message,
                description: message,
                visualObservation: message,
                evidence: message,
                fixHint: `Görsel benzerlik parmak izi (dHash) Sahne #${prev.orderNumber} (${prev.displayPath}) ile çakışan medyayı (${ref.displayPath}) farklı, benzersiz bir görsel, video veya animasyon ile değiştirin.`,
                source: 'deterministic',
              });
            }
            break;
          }
        }
      }

      for (const h of currentSceneHashes) {
        seenDHashRefs.push({
          sceneIndex: item.sceneIndex,
          orderNumber: item.orderNumber,
          displayPath: h.displayPath,
          dhash: h.dhash,
          isMotionGraphic: item.isMotionGraphic,
          isRenderedMotionOutput: h.isRenderedMotionOutput,
          motionContentSignature: item.motionContentSignature,
          embeddedPhotoKeys: item.embeddedPhotoKeys,
        });
      }
    }
  }

  return duplicateIssues;
}

export function auditSfxVisualMismatchDeterministic(params: {
  scenes: AuditTimelineScene[];
  targetIndices?: number[];
  autoSfxBySceneIndex?: Map<number, { concept?: string; fileName?: string; relPath?: string }>;
}): QualityAuditIssue[] {
  const issues: QualityAuditIssue[] = [];
  const indices =
    params.targetIndices && params.targetIndices.length > 0
      ? params.targetIndices
      : params.scenes.map((_, i) => i);

  for (const sceneIndex of indices) {
    const scene = params.scenes[sceneIndex];
    if (!scene) continue;
    if (scene.sfxLocked === true) continue;
    const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
    const sceneTitle = String(scene.cleanTitle || scene.title || `Sahne #${orderNumber}`).trim();
    const autoPlan = params.autoSfxBySceneIndex?.get(sceneIndex) ?? null;

    const check = detectSceneSfxVisualMismatch(
      {
        id: scene.id,
        orderNumber,
        startSec: typeof scene.startSec === 'number' ? scene.startSec : 0,
        durationSec: typeof scene.durationSec === 'number' ? scene.durationSec : 8,
        cleanTitle: scene.cleanTitle,
        title: scene.title,
        matchedExcerpt: scene.matchedExcerpt,
        transcriptSnippet: scene.transcriptSnippet,
        imagePrompt: scene.imagePrompt,
        visualPrompt: scene.visualPrompt,
        visualDescription: scene.visualDescription,
        mediaType: scene.mediaType,
        filename: scene.filename,
        sourceFile: scene.sourceFile,
        atmosphereTag: scene.atmosphereTag,
        atmosphereFx: scene.atmosphereFx,
        mediaMeta: scene.mediaMeta,
        candidatesUsed: scene.candidatesUsed,
        videoClips: scene.videoClips,
        customSfx: scene.customSfx,
        muteAutoSfx: scene.muteAutoSfx,
        sfxLocked: scene.sfxLocked,
        sfx: scene.sfx,
        motionSpec: scene.motionSpec as never,
      },
      autoPlan
    );

    if (!check.hasMismatch) continue;

    const evidence =
      check.kind === 'contradictory_sfx'
        ? `Ses-görüntü çelişkisi: '${check.assignedSfxName || check.assignedConcept || 'SFX'}' görselle uyuşmuyor.`
        : `Eksik fiziksel SFX: aktif görsel/atmosfer unsuru (${check.recommendedConcept}) için önerilen '${check.recommendedSfxFile || ''}' atanmamış.`;

    issues.push({
      id: buildQualityIssueId({
        sceneIndex,
        category: 'weak_match',
        source: 'local',
        evidence: `local_sfx_visual_mismatch:${check.kind}:${evidence}`,
      }),
      sceneIndex,
      orderNumber,
      sceneTitle,
      severity: check.severity === 'critical' ? 'critical' : 'warning',
      category: 'weak_match',
      issueCode: 'local_sfx_visual_mismatch',
      visualObservation: check.reasonTr || evidence,
      evidence,
      fixHint:
        check.fixHintTr ||
        'Tek-tık 0-kota onarım ile çelişen SFX kaldırılabilir veya eksik doğa/şimşek SFX atanabilir.',
      source: 'local',
    });
  }

  return issues;
}

export function auditStockArchiveAppropriatenessDeterministic(params: {
  scenes: AuditTimelineScene[];
  targetIndices?: number[];
  projectContext?: string;
}): QualityAuditIssue[] {
  const issues: QualityAuditIssue[] = [];
  const indices =
    params.targetIndices && params.targetIndices.length > 0
      ? params.targetIndices
      : params.scenes.map((_, i) => i);

  for (const sceneIndex of indices) {
    const scene = params.scenes[sceneIndex];
    if (!scene) continue;
    const mt = String(scene.mediaType || '').toLowerCase();
    const src = String(scene.source || scene.stockSource || '').toLowerCase();
    // Only audit stock/local archive media (skip freshly generated AI images/videos and custom_html)
    const isStockOrArchive =
      mt === 'stock_photo' ||
      mt === 'stock_video' ||
      src === 'local' ||
      src === 'pexels' ||
      src === 'pixabay' ||
      src === 'wikimedia';
    if (!isStockOrArchive) continue;

    const check = checkStockArchiveAppropriateness(
      {
        title: scene.title,
        cleanTitle: scene.cleanTitle,
        era: scene.era,
        matchedExcerpt: scene.matchedExcerpt,
        transcriptSnippet: scene.transcriptSnippet,
        imagePrompt: scene.imagePrompt,
        visualPrompt: scene.visualPrompt,
        visualDescription: scene.visualDescription,
        projectContext: params.projectContext,
      },
      {
        filename: scene.filename,
        cleanName: scene.sourceFile,
        title: scene.mediaMeta?.title,
        description: scene.mediaMeta?.description,
        category: scene.mediaMeta?.category,
        tags: scene.mediaMeta?.tags,
        source: src,
      }
    );
    if (check.allowed) continue;

    const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
    const sceneTitle = String(scene.cleanTitle || scene.title || `Sahne #${orderNumber}`).trim();
    const evidence = `${check.reasonCode || 'stock_mismatch'}: ${scene.sourceFile || scene.filename || 'stok medya'}`;
    issues.push({
      id: buildQualityIssueId({
        sceneIndex,
        category: 'low_relevance',
        source: 'local',
        evidence,
      }),
      sceneIndex,
      orderNumber,
      sceneTitle,
      severity: 'critical',
      category: 'low_relevance',
      issueCode: 'local_stock_appropriateness_mismatch',
      visualObservation: check.reasonTr || 'Stok/arşiv medyası sahne dönemi, alfabesi veya konusuyla çelişiyor.',
      evidence,
      fixHint: 'Bu stok/arşiv medyası reddedilmeli ve doğrudan ai_image (Nano Banana 3) üretilmelidir.',
      source: 'local',
    });
  }

  return issues;
}

export async function runLocalPreChecks(params: {
  projectDir: string;
  scenes: AuditTimelineScene[];
  targetIndices?: number[];
  projectContext?: string;
  signal?: AbortSignal;
  onSceneProgress?: (info: {
    scannedCount: number;
    totalScenes: number;
    sceneIndex: number;
    orderNumber: number;
    sceneTitle: string;
    phase: 'start' | 'done';
  }) => void;
}): Promise<QualityAuditIssue[]> {
  const issues: QualityAuditIssue[] = [];
  const indices =
    params.targetIndices && params.targetIndices.length > 0
      ? params.targetIndices
      : params.scenes.map((_, idx) => idx);
  const targetIndexSet = new Set<number>(indices);

  // 2.0 Zero-quota deterministic duplicate media detector across ALL scenes
  const duplicateMediaIssues = await detectDuplicateMediaIssues({
    projectDir: params.projectDir,
    scenes: params.scenes,
    targetIndexSet,
  });
  if (duplicateMediaIssues.length > 0) {
    issues.push(...duplicateMediaIssues);
  }

  // 2.0b (v4.9.7) Zero-quota Audio-Visual SFX Contradiction & Omission detector
  const sfxVisualIssues = auditSfxVisualMismatchDeterministic({
    scenes: params.scenes,
    targetIndices: indices,
  });
  if (sfxVisualIssues.length > 0) {
    issues.push(...sfxVisualIssues);
  }

  // 2.0c (v4.9.7) Zero-quota Stock/Archive Appropriateness Shield (craft, epigraphy, civilization)
  const stockAppropriatenessIssues = auditStockArchiveAppropriatenessDeterministic({
    scenes: params.scenes,
    targetIndices: indices,
    projectContext: params.projectContext,
  });
  if (stockAppropriatenessIssues.length > 0) {
    issues.push(...stockAppropriatenessIssues);
  }

  let scannedSoFar = 0;
  for (const sceneIndex of indices) {
    if (params.signal?.aborted) break;
    const scene = params.scenes[sceneIndex];
    if (!scene) {
      scannedSoFar += 1;
      continue;
    }

    const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
    const sceneTitle = String(scene.cleanTitle || scene.title || `Sahne #${orderNumber}`).trim();
    params.onSceneProgress?.({
      scannedCount: scannedSoFar,
      totalScenes: indices.length,
      sceneIndex,
      orderNumber,
      sceneTitle,
      phase: 'start',
    });
    const target = resolveSceneMediaTarget(params.projectDir, scene, sceneIndex);

    // 2.0 v5.0.7: 0-LLM Deterministic Turkish Proper Noun / Spelling Check on scene metadata & motionSpec.data
    const sceneTextAudit = sanitizeSceneTurkishTextFields(scene, { mutate: false });
    if (sceneTextAudit.changed) {
      const pairs = Array.from(
        new Set(
          sceneTextAudit.changes.flatMap((c) => c.matches.map((m) => `${m.from} → ${m.to}`))
        )
      ).slice(0, 4);
      const evidence = `Sahne metin/animasyon başlığında Türkçe özel isim/imla hatası: ${pairs.join(', ')}`;
      issues.push({
        id: buildQualityIssueId({
          sceneIndex,
          category: 'turkish_text',
          source: 'local',
          evidence,
        }),
        sceneIndex,
        orderNumber,
        sceneTitle,
        severity: 'warning',
        category: 'turkish_text',
        issueCode: 'turkish_proper_noun_typo',
        visualObservation: `Sahne başlığı veya animasyon verisinde Türkçe imla hatası bulundu (${pairs.join(', ')}).`,
        evidence,
        fixHint: `0-LLM Türkçe özel isim kalkanı ile otomatik düzeltilebilir (${pairs.join(', ')}).`,
        source: 'local',
      });
    }

    // 2a. Missing or 0-byte media check
    const hasCustomHtmlSource = Boolean(target.customHtmlPath || target.inlineHtml);
    const hasExplicitRenderedPath = Boolean(scene.motionSpec?.renderedPath?.trim());

    if (!target.absPath || target.sizeBytes === 0) {
      // For custom_html that has valid HTML source and no renderedPath assigned yet,
      // don't block HTML inspection, only flag missing_media if renderedPath was expected or not custom_html.
      const shouldFlagMissing =
        !target.isCustomHtml ||
        !hasCustomHtmlSource ||
        hasExplicitRenderedPath ||
        Boolean(scene.filename?.trim());

      if (shouldFlagMissing) {
        const expectedRef =
          scene.motionSpec?.renderedPath ||
          scene.videoClips?.[0]?.path ||
          scene.filename ||
          scene.customHtmlPath ||
          scene.motionSpec?.customHtmlPath ||
          '(dosya yolu boş)';
        const evidence =
          target.absPath && target.sizeBytes === 0
            ? `Medya dosyası 0 bayt (boş): ${target.relPath}`
            : `Medya dosyası diskte bulunamadı: ${expectedRef}`;
        issues.push({
          id: buildQualityIssueId({
            sceneIndex,
            category: 'missing_media',
            source: 'local',
            evidence,
          }),
          sceneIndex,
          orderNumber,
          sceneTitle,
          severity: 'critical',
          category: 'missing_media',
          visualObservation:
            target.absPath && target.sizeBytes === 0
              ? 'Medya dosyası mevcut ancak 0 bayt olduğu için görüntü çözümlenemedi.'
              : 'Sahneye bağlı görsel/video dosyası proje klasöründe bulunamadı.',
          evidence,
          fixHint:
            'Sahneye yeni bir görsel/video atayın veya eksik animasyonu yeniden render edin.',
          source: 'local',
        });
      }
    }

    // 2b. Custom HTML deterministic source checks
    let htmlContent = '';
    if (target.customHtmlPath) {
      try {
        htmlContent = await fsp.readFile(target.customHtmlPath, 'utf-8');
      } catch {
        htmlContent = '';
      }
    } else if (target.inlineHtml) {
      htmlContent = target.inlineHtml;
    }

    if (htmlContent) {
      const visibleText = extractVisibleTextFromHtml(htmlContent);

      // Check 1a: 0-Quota Deterministic HTML Text Auditor (placeholders, mojibake, broken Turkish I/i)
      const deterministicHtmlTextIssues = auditHtmlVisibleTextDeterministic({
        htmlContent,
        sceneIndex,
        orderNumber,
        sceneTitle,
      });
      if (deterministicHtmlTextIssues.length > 0) {
        issues.push(...deterministicHtmlTextIssues);
      }

      // Check 1a-2: v4.9.6 0-Quota HTML Top/Edge Overflow Risk Scanner
      const htmlOverflowIssues = auditHtmlOverflowRiskDeterministic({
        htmlContent,
        sceneIndex,
        orderNumber,
        sceneTitle,
      });
      if (htmlOverflowIssues.length > 0) {
        issues.push(...htmlOverflowIssues);
      }

      // Check 1a-3: v5.0.7 0-LLM Turkish Proper Noun & Spelling Check in HTML visible text
      const htmlProperNounMatches = detectTurkishProperNounErrors(visibleText);
      if (htmlProperNounMatches.length > 0) {
        const pairs = Array.from(
          new Set(htmlProperNounMatches.map((m) => `${m.from} → ${m.to}`))
        ).slice(0, 4);
        const evidence = `custom_html metninde Türkçe özel isim/imla hatası: ${pairs.join(', ')}`;
        issues.push({
          id: buildQualityIssueId({
            sceneIndex,
            category: 'turkish_text',
            source: 'local_html',
            evidence,
          }),
          sceneIndex,
          orderNumber,
          sceneTitle,
          severity: 'warning',
          category: 'turkish_text',
          issueCode: 'turkish_proper_noun_typo',
          visualObservation: `Animasyon ekranında Türkçe özel isim/imla hatası tespit edildi (${pairs.join(', ')}).`,
          evidence,
          fixHint: `0-LLM güvenli imla kalkanı ile düzeltilebilir (${pairs.join(', ')}).`,
          source: 'local_html',
        });
      }

      // Check 1b: English archival labels (ARCHIVAL RECORD, Fig. 1, Figure, Museum plaque)
      const matchedLabels: string[] = [];
      for (const pat of ENGLISH_ARCHIVE_LABEL_PATTERNS) {
        const m = visibleText.match(pat.re) || htmlContent.match(pat.re);
        if (m) {
          matchedLabels.push(m[0]);
        }
      }
      if (matchedLabels.length > 0) {
        const uniq = Array.from(new Set(matchedLabels)).slice(0, 4);
        const evidence = `custom_html kaynağında İngilizce arşiv etiketi tespit edildi: ${uniq.join(', ')}`;
        issues.push({
          id: buildQualityIssueId({
            sceneIndex,
            category: 'turkish_text',
            source: 'local_html',
            evidence,
          }),
          sceneIndex,
          orderNumber,
          sceneTitle,
          severity: 'critical',
          category: 'turkish_text',
          visualObservation: `Animasyon ekranında İngilizce etiket görünüyor (${uniq.join(', ')}).`,
          evidence,
          fixHint:
            'custom_html içindeki İngilizce etiketleri Türkçe karşılıklarıyla değiştirin veya tamamen kaldırın.',
          source: 'local_html',
        });
      }

      // Check 2: Islamic iconography check (SVG <circle> OR CSS border-radius: 50% empty circle without crescent/star)
      const narrationContext = [
        sceneTitle,
        scene.matchedExcerpt || '',
        scene.transcriptSnippet || '',
        scene.imagePrompt || '',
        visibleText.slice(0, 1200),
      ].join(' ');

      const islamCircleCheck = detectIslamicEmptyCircleInHtml(htmlContent, narrationContext);
      if (islamCircleCheck.detected) {
        const isCss = islamCircleCheck.kind === 'css_circle';
        const evidence = isCss
          ? 'İslam/Müslüman/Kuran/Cami bağlamlı sahnenin custom_html kodunda CSS border-radius: 50% ile içi boş çember çizilmiş; Hilal & Yıldız (SVG path/crescent/star) ikonu bulunamadı.'
          : 'İslam/Müslüman/Kuran/Cami bağlamlı sahnenin custom_html kodunda yalnızca düz <circle> var; Hilal & Yıldız (path/crescent/star) ikonu bulunamadı.';
        issues.push({
          id: buildQualityIssueId({
            sceneIndex,
            category: 'iconography',
            source: 'local',
            evidence,
          }),
          sceneIndex,
          orderNumber,
          sceneTitle,
          severity: 'critical',
          category: 'iconography',
          visualObservation: isCss
            ? 'İslam bağlamlı grafikte Hilal & Yıldız yerine CSS border-radius: 50% ile içi boş çember çizilmiş.'
            : 'İslam bağlamlı grafikte Hilal & Yıldız yerine yalnızca düz boş daire (<circle>) çizilmiş.',
          evidence,
          fixHint:
            'İçi boş çemberi gerçek bir Hilal & Yıldız SVG path/polygon ikonuyla değiştirin.',
          source: 'local',
        });
      }

      // Check 3: Dark/empty HTML or unreadable tiny text warning
      const hasTinyFont = /font-size\s*:\s*([1-9](?:\.\d+)?)\s*px/i.test(htmlContent);
      const hasGraphicTags = /<(svg|canvas|img|video|path|rect|circle|polygon)\b/i.test(htmlContent);
      if (!hasGraphicTags && visibleText.length < 12) {
        const evidence =
          'custom_html içeriğinde neredeyse hiç görünür metin veya SVG/Canvas grafik öğesi yok (boş/karanlık ekran riski).';
        issues.push({
          id: buildQualityIssueId({
            sceneIndex,
            category: 'visual_defect',
            source: 'local',
            evidence,
          }),
          sceneIndex,
          orderNumber,
          sceneTitle,
          severity: 'warning',
          category: 'visual_defect',
          visualObservation: 'custom_html sahnesi boş veya neredeyse içeriksiz görünüyor.',
          evidence,
          fixHint: 'Sahne animasyon şablonunu yeniden üretin veya görsel/metin içeriğini ekleyin.',
          source: 'local',
        });
      } else if (hasTinyFont) {
        const evidence =
          'custom_html içinde 10px altında çok küçük ve 1080p ekranda okunması zor yazı boyutu tespit edildi.';
        issues.push({
          id: buildQualityIssueId({
            sceneIndex,
            category: 'visual_defect',
            source: 'local',
            evidence,
          }),
          sceneIndex,
          orderNumber,
          sceneTitle,
          severity: 'warning',
          category: 'visual_defect',
          visualObservation: 'Animasyon metinlerinden biri 10px altında okunaksız boyutta.',
          evidence,
          fixHint: 'custom_html yazı boyutlarını en az 18px-24px aralığına yükseltin.',
          source: 'local',
        });
      }

      // Check 4 (v4.9.2): Heavy entrance blur (>4px) & unrounded float date/counter hygiene
      const htmlHygieneIssues = auditCustomHtmlHygieneDeterministic({
        htmlContent,
        sceneIndex,
        orderNumber,
        sceneTitle,
      });
      if (htmlHygieneIssues.length > 0) {
        issues.push(...htmlHygieneIssues);
      }

      // Check 5 (v4.9.8): 3D warp (perspective/rotateX/Y/Z/skew), text blur(>0px), or early opacity:0 exit
      const htmlWarpBlurIssues = auditHtmlWarpOrBlurDeterministic({
        htmlContent,
        sceneIndex,
        orderNumber,
        sceneTitle,
      });
      if (htmlWarpBlurIssues.length > 0) {
        issues.push(...htmlWarpBlurIssues);
      }
    }

    // Check 6 (v4.9.8): Abnormally short flash-cut scene (< 2.0s)
    const flashCutIssue = auditFlashCutDurationDeterministic({
      scene,
      sceneIndex,
      orderNumber,
      sceneTitle,
    });
    if (flashCutIssue) {
      issues.push(flashCutIssue);
    }

    // 2c. Frame luminance / flat-black blank frame detection (images + MP4 videos)
    if (target.absPath && target.sizeBytes > 0 && target.mediaKind !== 'none') {
      if (target.mediaKind === 'video') {
        // v4.9.8: Multi-segment (start + mid + end/last 3s) FFmpeg signalstats dead-frame scanner
        // Catches >= 0.6s pure black OR uniform dark-brown/solid dead screens as CRITICAL!
        const deadFrameIssues = await auditVideoDeadFramesDeterministic({
          videoPath: target.absPath,
          sceneIndex,
          orderNumber,
          sceneTitle,
        });
        if (deadFrameIssues.length > 0) {
          issues.push(...deadFrameIssues);
        }

        // v4.9.8: Motion MP4 shrunk/boxed black-margin detector (cropdetect)
        const isMotionMp4 =
          scene.mediaType === 'motion_graphic' ||
          target.isCustomHtml ||
          Boolean(scene.motionSpec?.template);
        if (isMotionMp4) {
          const shrunkIssue = await auditMotionShrunkFrameDeterministic({
            videoPath: target.absPath,
            sceneIndex,
            orderNumber,
            sceneTitle,
          });
          if (shrunkIssue) {
            issues.push(shrunkIssue);
          }
        }
      } else {
        const luma = await analyzeFrameLumaStats(target.absPath, target.mediaKind);
        if (luma && (luma.mean < 12 || luma.stdDev < 6)) {
          const isBlack = luma.mean < 12;
          const evidence = isBlack
            ? `Medya karesi neredeyse tamamen siyah/karanlık (ortalama parlaklık: ${luma.mean}/255, std sapma: ${luma.stdDev}).`
            : `Medya karesi tek renkli/boş görünüyor (ortalama parlaklık: ${luma.mean}/255, std sapma: ${luma.stdDev}).`;
          issues.push({
            id: buildQualityIssueId({
              sceneIndex,
              category: 'visual_defect',
              source: 'local',
              evidence,
            }),
            sceneIndex,
            orderNumber,
            sceneTitle,
            severity: 'warning',
            category: 'visual_defect',
            visualObservation: isBlack
              ? 'Sahne karesi tamamen siyah veya aşırı karanlık (görsel içerik seçilemiyor).'
              : 'Sahne karesinde görsel detay yok, tek renk düz dolgu görünüyor.',
            evidence,
            fixHint:
              'Klip/görsel dosyasını kontrol edin; bozuk veya siyah kare ise farklı bir görsel ya da yeniden render kullanın.',
            source: 'local',
          });
        }
      }
    }

    scannedSoFar += 1;
    params.onSceneProgress?.({
      scannedCount: scannedSoFar,
      totalScenes: indices.length,
      sceneIndex,
      orderNumber,
      sceneTitle,
      phase: 'done',
    });
  }

  return issues;
}

// ---------------------------------------------------------------------------
// 2c-v498. Belgesel Stüdyosu v4.9.8 — 0-LLM Real Video Frame & HTML Flat-2D Auditors:
//   1. `local_dead_frame` (FFmpeg signalstats black OR dark-brown/solid >= 0.6s)
//   2. `local_html_warp_or_blur` (3D perspective/rotateX/Y/Z/skew, non-backdrop blur>0, early opacity:0 exit)
//   3. `local_flash_cut` (scene duration < 2.0s)
//   4. `local_motion_shrunk_frame` (FFmpeg cropdetect wide black borders / inset shrink)
// ---------------------------------------------------------------------------

interface SignalStatsFrameSample {
  t: number;
  yavg: number;
  ylow: number;
  yhigh: number;
  ymin: number;
  ymax: number;
  dead: boolean;
}

export function isSignalStatsFrameDead(sample: {
  yavg: number;
  ylow: number;
  yhigh: number;
  ymin: number;
  ymax: number;
}): boolean {
  const spread1090 = Math.max(0, sample.yhigh - sample.ylow);
  const spreadFull = Math.max(0, sample.ymax - sample.ymin);
  if (spread1090 <= 3.0 && spreadFull <= 6.0) return true;
  if (sample.yavg <= 56.0 && spread1090 <= 10.0 && spreadFull <= 24.0) return true;
  return false;
}

function parseSignalStatsStderr(stderrText: string): SignalStatsFrameSample[] {
  const out: SignalStatsFrameSample[] = [];
  let cur: Record<string, number> | null = null;
  const flush = () => {
    if (cur && typeof cur.t === 'number' && typeof cur.YAVG === 'number') {
      const yavg = cur.YAVG;
      const ylow = cur.YLOW ?? yavg;
      const yhigh = cur.YHIGH ?? yavg;
      const ymin = cur.YMIN ?? ylow;
      const ymax = cur.YMAX ?? yhigh;
      out.push({
        t: cur.t,
        yavg,
        ylow,
        yhigh,
        ymin,
        ymax,
        dead: isSignalStatsFrameDead({ yavg, ylow, yhigh, ymin, ymax }),
      });
    }
    cur = null;
  };
  for (const line of String(stderrText || '').split(/\r?\n/)) {
    const ptsMatch = line.match(/pts_time:(-?\d+(?:\.\d+)?)/);
    if (ptsMatch) {
      flush();
      cur = { t: Number.parseFloat(ptsMatch[1]) };
      continue;
    }
    if (cur) {
      const kv = line.match(/lavfi\.signalstats\.(YAVG|YMIN|YMAX|YLOW|YHIGH)=([0-9.]+)/);
      if (kv) {
        cur[kv[1]] = Number.parseFloat(kv[2]);
      }
    }
  }
  flush();
  return out;
}

function findLongestDeadRunSec(
  samples: SignalStatsFrameSample[],
  sampleStepSec = 0.25
): { maxRunSec: number; startOffsetSec: number; meanYavg: number } {
  let maxRunSec = 0;
  let bestStart = 0;
  let bestMeanY = 0;
  let runStartIdx = -1;
  for (let i = 0; i <= samples.length; i++) {
    const isDead = i < samples.length && samples[i].dead;
    if (isDead && runStartIdx === -1) {
      runStartIdx = i;
    } else if (!isDead && runStartIdx !== -1) {
      const runEndIdx = i - 1;
      const count = runEndIdx - runStartIdx + 1;
      const span =
        count > 1
          ? Math.max(0, samples[runEndIdx].t - samples[runStartIdx].t) + sampleStepSec
          : sampleStepSec;
      if (span > maxRunSec) {
        maxRunSec = span;
        bestStart = samples[runStartIdx].t;
        let sumY = 0;
        for (let k = runStartIdx; k <= runEndIdx; k++) sumY += samples[k].yavg;
        bestMeanY = sumY / Math.max(1, count);
      }
      runStartIdx = -1;
    }
  }
  return {
    maxRunSec: Number(maxRunSec.toFixed(2)),
    startOffsetSec: Number(bestStart.toFixed(2)),
    meanYavg: Number(bestMeanY.toFixed(1)),
  };
}

export async function auditVideoDeadFramesDeterministic(params: {
  videoPath: string;
  sceneIndex: number;
  orderNumber: number;
  sceneTitle: string;
  minDeadRunSec?: number;
}): Promise<QualityAuditIssue[]> {
  const { videoPath, sceneIndex, orderNumber, sceneTitle } = params;
  const minDeadRunSec = typeof params.minDeadRunSec === 'number' ? params.minDeadRunSec : 0.6;
  const absPath = path.resolve(videoPath);
  if (!fs.existsSync(absPath)) return [];

  const duration = await probeMediaDurationSec(absPath);
  if (!duration || duration < 0.6) return [];

  const sampleFps = 4;
  const stepSec = 1 / sampleFps;

  const segments: Array<{ labelTr: string; seekSec: number; winSec: number; isOpeningSeg?: boolean }> = [];
  if (duration <= 6.5) {
    segments.push({ labelTr: 'tüm klip', seekSec: 0, winSec: duration });
  } else {
    // v5.0.6: Always scan full opening 3.0s (`ilk 3 sn`) in addition to mid & ending 3.0-3.5s
    const headWin = Math.min(3.0, Math.max(1.0, duration - 1.5));
    const midWin = Math.min(2.0, duration * 0.25);
    const tailWin = Math.min(3.5, Math.max(3.0, duration * 0.35));
    segments.push(
      { labelTr: 'açılış (ilk 3 sn)', seekSec: 0, winSec: headWin, isOpeningSeg: true },
      { labelTr: 'orta bölüm', seekSec: Math.max(0, duration * 0.45), winSec: midWin },
      { labelTr: 'son 3 sn', seekSec: Math.max(0, duration - tailWin), winSec: tailWin }
    );
  }

  let worst: {
    labelTr: string;
    runSec: number;
    absStartSec: number;
    meanYavg: number;
    isOpening: boolean;
  } | null = null;

  for (const seg of segments) {
    const args: string[] = ['-hide_banner', '-nostats'];
    if (seg.seekSec > 0.01) {
      args.push('-ss', seg.seekSec.toFixed(3));
    }
    args.push(
      '-i',
      absPath,
      '-t',
      seg.winSec.toFixed(3),
      '-vf',
      `fps=${sampleFps},scale=160:90,signalstats,metadata=mode=print`,
      '-an',
      '-f',
      'null',
      '-'
    );
    const res = await spawnCollectBuffer('ffmpeg', args, 12_000);
    if (res.code !== 0) continue;
    const samples = parseSignalStatsStderr(res.stderr);
    if (samples.length === 0) continue;
    const run = findLongestDeadRunSec(samples, stepSec);
    if (run.maxRunSec >= minDeadRunSec) {
      const absStartSec = Number((seg.seekSec + run.startOffsetSec).toFixed(2));
      const isOpening =
        Boolean(seg.isOpeningSeg) ||
        (seg.seekSec === 0 && absStartSec < 3.0 && absStartSec <= 0.75);
      const isEnding =
        !isOpening && absStartSec + run.maxRunSec >= Math.max(0, duration - 0.5);
      const resolvedLabelTr =
        seg.labelTr === 'tüm klip'
          ? isOpening
            ? 'açılış (ilk 3 sn)'
            : isEnding
              ? 'son 3 sn'
              : 'orta bölüm'
          : seg.labelTr;

      if (!worst || run.maxRunSec > worst.runSec) {
        worst = {
          labelTr: resolvedLabelTr,
          runSec: run.maxRunSec,
          absStartSec,
          meanYavg: run.meanYavg,
          isOpening,
        };
      }
    }
  }

  if (!worst) return [];

  const colorHint =
    worst.meanYavg <= 19
      ? 'siyah boş ekran'
      : 'tek-renk koyu kahverengi/düz boş ekran';
  const evidence = `Video/animasyon klibinin ${worst.labelTr} kısmında (t≈${worst.absStartSec}s) ${worst.runSec} sn süren ${colorHint} tespit edildi (YAVG=${worst.meanYavg}, düşük varyans).`;
  const fixHint = worst.isOpening
    ? 'Açılışta gizli başlayan arka plan fotoğrafını (#sceneBgImg / .bg-photo opacity: 0) 0. kareden görünür yapıp animasyonu yeniden render edin; final renderda bölüm nefesi ilk-canlı-kare kilidi ölü açılışı otomatik atlar.'
    : 'Erken kapanan custom_html çıkış animasyonunu kaldırıp (0-kota düzeltme + yeniden render) veya klibin boş kuyruğunu keserek sahnenin son kareye kadar dolu kalmasını sağlayın.';

  return [
    {
      id: buildQualityIssueId({
        sceneIndex,
        category: 'visual_defect',
        source: 'local',
        evidence: `local_dead_frame:${worst.labelTr}:${worst.runSec}`,
      }),
      sceneIndex,
      orderNumber,
      sceneTitle,
      severity: 'critical',
      category: 'visual_defect',
      issueCode: 'local_dead_frame',
      visualObservation: `Sahne videosunda ${worst.runSec} saniye boyunca ${colorHint} görünüyor (${worst.labelTr}).`,
      evidence,
      fixHint,
      source: 'local',
    },
  ];
}

export function auditHtmlWarpOrBlurDeterministic(params: {
  htmlContent: string;
  sceneIndex: number;
  orderNumber: number;
  sceneTitle: string;
}): QualityAuditIssue[] {
  const { htmlContent, sceneIndex, orderNumber, sceneTitle } = params;
  if (!htmlContent || !htmlContent.trim()) return [];

  // Strip our own v4.9.8 flat-hold helper script and theme override style before inspecting user/AI HTML
  const cleaned = htmlContent
    .replace(/<script\b[^>]*id=["']cinema-v498-flat-hold["'][^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*id=["']cinema-theme-override["'][^>]*>[\s\S]*?<\/style>/gi, '');

  const reasons: string[] = [];

  // 1) 3D warp check: perspective(...), perspective: <non-none>, rotateX/Y/Z(<non-0>), skew(<non-0>)
  const hasPerspectiveFn = /\bperspective\(\s*[^)]+\)/i.test(cleaned);
  let hasPerspectiveProp = false;
  for (const pm of cleaned.matchAll(/\bperspective\s*:\s*([^;}\n]+)/gi)) {
    const val = String(pm[1] || '')
      .replace(/!important/gi, '')
      .trim()
      .toLowerCase();
    if (val && val !== 'none' && val !== '0' && val !== '0px') {
      hasPerspectiveProp = true;
      break;
    }
  }
  const hasNonZeroRotate3d =
    /\brotate(?:X|Y|Z)\(\s*(?!0(?:deg|rad|turn)?\s*\))[^)]+\)/i.test(cleaned) ||
    /\brotate3d\(\s*(?!0\s*,\s*0\s*,\s*1\s*,\s*0(?:deg)?\s*\))[^)]+\)/i.test(cleaned);
  const hasNonZeroSkew =
    /\bskew(?:X|Y)?\(\s*(?!0(?:deg|rad|turn)?(?:\s*,\s*0(?:deg|rad|turn)?)?\s*\))[^)]+\)/i.test(
      cleaned
    );

  if (hasPerspectiveFn || hasPerspectiveProp || hasNonZeroRotate3d || hasNonZeroSkew) {
    const tags: string[] = [];
    if (hasPerspectiveFn || hasPerspectiveProp) tags.push('perspective');
    if (hasNonZeroRotate3d) tags.push('rotateX/Y/Z');
    if (hasNonZeroSkew) tags.push('skew');
    reasons.push(`3D yamulma (${tags.join(', ')})`);
  }

  // 2) Any non-backdrop filter: blur(>0px) or dynamic blur(${...}px)
  let foundBlur = false;
  for (const rawLine of cleaned.split(/\r?\n/)) {
    if (!/blur\s*\(/i.test(rawLine)) continue;
    // Strip preserved glassmorphism backdrop-filter / backdropFilter declarations before checking filter: blur(...)
    const line = rawLine
      .replace(/(?:-webkit-)?backdrop-filter\s*:\s*[^;}\n]*/gi, '')
      .replace(/\bbackdropFilter\s*=\s*[^;\n]*/gi, '');
    if (!/blur\s*\(/i.test(line)) continue;

    const staticMatches = line.matchAll(/\bblur\(\s*(\d+(?:\.\d+)?)\s*px\s*\)/gi);
    for (const m of staticMatches) {
      const px = Number.parseFloat(m[1]);
      if (Number.isFinite(px) && px > 0) {
        foundBlur = true;
        break;
      }
    }
    if (foundBlur) break;
    if (/blur\(\s*(?:\$\{[^}]+\}|['"]\s*\+[^;\n]*?\+\s*['"])\s*px\s*\)/i.test(line)) {
      foundBlur = true;
      break;
    }
  }
  if (foundBlur) {
    reasons.push('ön-plan/metin filter: blur(>0px)');
  }

  // 3) Early opacity: 0 fade-out near end of scene (when not already protected by cinema-v498-flat-hold)
  const hasV498Hold = /id=["']cinema-v498-flat-hold["']/i.test(htmlContent);
  if (!hasV498Hold) {
    const hasEarlyExitFade =
      /(?:outroFade|exitFade|fadeOut|endFade)\b[^\n;]{0,120}(?:duration|dur|0\.[789])/i.test(
        cleaned
      ) ||
      /(?:t\s*>=?\s*(?:duration|dur)\s*[-*]\s*(?:[1-4](?:\.\d+)?|0\.[789])[\s\S]{0,160}\.opacity\s*=\s*(?:['"]?0['"]?|Math\.max\(\s*0))/i.test(
        cleaned
      );
    if (hasEarlyExitFade) {
      reasons.push('bitiş öncesi erken opacity: 0 kapanış animasyonu');
    }
  }

  if (reasons.length === 0) return [];

  const evidence = `custom_html kaynağında düz 2D keskinlik ihlali tespit edildi: ${reasons.join(' + ')}.`;
  return [
    {
      id: buildQualityIssueId({
        sceneIndex,
        category: 'visual_defect',
        source: 'local_html',
        evidence: `local_html_warp_or_blur:${reasons.join('|')}`,
      }),
      sceneIndex,
      orderNumber,
      sceneTitle,
      severity: hasPerspectiveFn || hasNonZeroRotate3d || hasNonZeroSkew ? 'critical' : 'warning',
      category: 'visual_defect',
      issueCode: 'local_html_warp_or_blur',
      visualObservation: `Animasyon HTML kodunda ${reasons.join(', ')} bulundu; ekranda yamulma, bulanıklık veya erken kararma oluşturur.`,
      evidence,
      fixHint:
        'Tek tık 0-kota düzeltme (rethemeAndSharpenCustomHtml) ile tüm 3D eğimleri 0deg, bulanıklıkları 0px yapın ve sahneyi son kareye kadar canlı tutun.',
      source: 'local_html',
    },
  ];
}

export function auditFlashCutDurationDeterministic(params: {
  scene: AuditTimelineScene;
  sceneIndex: number;
  orderNumber: number;
  sceneTitle: string;
  minDurationSec?: number;
}): QualityAuditIssue | null {
  const { scene, sceneIndex, orderNumber, sceneTitle } = params;
  const minDur = typeof params.minDurationSec === 'number' ? params.minDurationSec : 2.0;

  const tpl = String(scene.motionSpec?.template || '').toLowerCase();
  if (tpl === 'brand_intro' || tpl === 'brand_outro' || tpl === 'youtube_cta_overlay') {
    return null;
  }

  const start = Number((scene as Record<string, unknown>).startTime ?? (scene as Record<string, unknown>).startSec);
  const end = Number((scene as Record<string, unknown>).endTime ?? (scene as Record<string, unknown>).endSec);
  const rawDur = Number(
    (scene as Record<string, unknown>).durationSec ?? (scene as Record<string, unknown>).duration
  );

  let durSec = Number.NaN;
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    durSec = end - start;
  } else if (Number.isFinite(rawDur) && rawDur > 0) {
    durSec = rawDur;
  }

  if (!Number.isFinite(durSec) || durSec <= 0 || durSec >= minDur) {
    return null;
  }

  const rounded = Number(durSec.toFixed(2));
  const evidence = `Sahne süresi ${rounded} sn (< ${minDur.toFixed(1)} sn); izleyici için rahatsız edici ani flaş kesim oluşturur.`;
  return {
    id: buildQualityIssueId({
      sceneIndex,
      category: 'visual_defect',
      source: 'local',
      evidence: `local_flash_cut:${rounded}`,
    }),
    sceneIndex,
    orderNumber,
    sceneTitle,
    severity: 'warning',
    category: 'visual_defect',
    issueCode: 'local_flash_cut',
    visualObservation: `Sahne yalnızca ${rounded} saniye sürüyor (anormal kısa 1-2 saniyelik flaş kesim).`,
    evidence,
    fixHint:
      'Bu sahneyi en az 2.5–3.5 saniyeye uzatın veya komşu sahneyle birleştirerek flaş kesimi giderin.',
    source: 'local',
  };
}

export async function auditMotionShrunkFrameDeterministic(params: {
  videoPath: string;
  sceneIndex: number;
  orderNumber: number;
  sceneTitle: string;
}): Promise<QualityAuditIssue | null> {
  const { videoPath, sceneIndex, orderNumber, sceneTitle } = params;
  const absPath = path.resolve(videoPath);
  if (!fs.existsSync(absPath)) return null;

  const duration = await probeMediaDurationSec(absPath);
  if (!duration || duration < 0.4) return null;

  // Probe nominal video resolution
  const probeRes = await spawnCollectBuffer(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=p=0:s=x',
      absPath,
    ],
    8_000
  );
  const dimMatch = probeRes.stdout.toString('utf-8').trim().match(/^(\d+)x(\d+)/);
  const fullW = dimMatch ? Number.parseInt(dimMatch[1], 10) : 1920;
  const fullH = dimMatch ? Number.parseInt(dimMatch[2], 10) : 1080;
  if (fullW < 320 || fullH < 180) return null;

  const sampleFracs = [0.45, 0.72];
  let detectedCrop: { w: number; h: number; x: number; y: number } | null = null;

  for (const frac of sampleFracs) {
    const seekSec = Math.max(0, duration * frac);
    const args = [
      '-hide_banner',
      '-ss',
      seekSec.toFixed(3),
      '-i',
      absPath,
      '-frames:v',
      '4',
      '-vf',
      'cropdetect=limit=24:round=2:reset=0',
      '-an',
      '-f',
      'null',
      '-',
    ];
    const res = await spawnCollectBuffer('ffmpeg', args, 10_000);
    if (res.code !== 0) continue;
    const matches = Array.from(
      res.stderr.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)
    );
    if (matches.length === 0) continue;
    const last = matches[matches.length - 1];
    const w = Number.parseInt(last[1], 10);
    const h = Number.parseInt(last[2], 10);
    const x = Number.parseInt(last[3], 10);
    const y = Number.parseInt(last[4], 10);
    if (w <= 0 || h <= 0) continue;
    // Skip completely empty/dead frames (handled by local_dead_frame)
    if (w < fullW * 0.25 && h < fullH * 0.25) continue;

    const wRatio = w / fullW;
    const hRatio = h / fullH;
    const bothShrunk = wRatio < 0.90 && hRatio < 0.90 && x >= 40 && y >= 24;
    const severeBorder =
      (wRatio < 0.84 && x >= 60) || (hRatio < 0.84 && y >= 40);
    if (bothShrunk || severeBorder) {
      detectedCrop = { w, h, x, y };
      break;
    }
  }

  if (!detectedCrop) return null;

  const wPct = Math.round((detectedCrop.w / fullW) * 100);
  const hPct = Math.round((detectedCrop.h / fullH) * 100);
  const evidence = `Animasyon karesi siyah kenarlarla küçülmüş (aktif alan: ${detectedCrop.w}x${detectedCrop.h} / ${fullW}x${fullH}, %${wPct}x%${hPct}, boşluk x=${detectedCrop.x}px, y=${detectedCrop.y}px).`;

  return {
    id: buildQualityIssueId({
      sceneIndex,
      category: 'visual_defect',
      source: 'local',
      evidence: `local_motion_shrunk_frame:${detectedCrop.w}x${detectedCrop.h}`,
    }),
    sceneIndex,
    orderNumber,
    sceneTitle,
    severity: 'warning',
    category: 'visual_defect',
    issueCode: 'local_motion_shrunk_frame',
    visualObservation: `Animasyon çerçevesi tam 16:9 dolgu yerine siyah kenarlı küçük bir kutuya daralmış (%${wPct}x%${hPct}).`,
    evidence,
    fixHint:
      'Animasyonu v4.9.8 motoruyla yeniden render edin; arka plan katmanı 1920x1080 tam dolgu korunur ve ölçek alt sınırı >= 0.90 olarak uygulanır.',
    source: 'local',
  };
}

// ---------------------------------------------------------------------------
// 2d. v4.9.2 Deterministic 0-LLM Shields:
//     (1) Custom HTML Float/Blur Hygiene Scanner
//     (2) Cross-Era / Foreign-Project Archive Filename Leak Shield
//     (3) Chapter-Cut Mid-Speech / Mid-Word Detector (Deepgram + FFmpeg silencedetect)
// ---------------------------------------------------------------------------

function foldTurkishToAscii(text: string): string {
  return String(text || '')
    .replace(/[Çç]/g, 'c')
    .replace(/[Ğğ]/g, 'g')
    .replace(/[İIıi]/g, 'i')
    .replace(/[Öö]/g, 'o')
    .replace(/[Şş]/g, 's')
    .replace(/[Üü]/g, 'u')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasTokenBoundaryMatch(haystackAscii: string, tokenAscii: string): boolean {
  if (!haystackAscii || !tokenAscii) return false;
  const escaped = escapeRegExpLiteral(tokenAscii).replace(/[_-]+/g, '[\\s_\\-]+');
  const rx = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
  return rx.test(haystackAscii);
}

/**
 * v4.9.2 Check #3 (0-LLM): Scans custom_html source for:
 *  - Heavy entrance CSS/JS blur (> 4px) on stage/foreground elements (excluding backdrop-filter
 *    and ambient background glows/light shafts).
 *  - Unrounded floating-point date/year/counter text (e.g. "M.Ö. 1399.788843551976") or unrounded
 *    interpolated counter assignments without Math.round / toFixed / Intl.NumberFormat.
 */
export function auditCustomHtmlHygieneDeterministic(params: {
  htmlContent: string;
  sceneIndex: number;
  orderNumber: number;
  sceneTitle: string;
}): QualityAuditIssue[] {
  const { htmlContent, sceneIndex, orderNumber, sceneTitle } = params;
  if (!htmlContent || !htmlContent.trim()) return [];

  const issues: QualityAuditIssue[] = [];

  // (A) Heavy entrance blur (> 4px) scan — ignore backdrop-filter & benign ambient/bg blur layers
  const BENIGN_BLUR_CONTEXT_RE =
    /backdrop-filter|bg-photo|bg-layer|bg-blur|ambient|light-shaft|cv5-light-shaft|glow|halo|vignette|shadow|orb|nebula|mist|fog/i;

  let detectedHeavyBlurDesc: string | null = null;
  const lines = htmlContent.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/blur\s*\(|data-rack-max-blur/i.test(line)) continue;
    const prevContext = `${lines[Math.max(0, i - 2)] || ''} ${lines[Math.max(0, i - 1)] || ''} ${line}`;
    if (BENIGN_BLUR_CONTEXT_RE.test(prevContext)) continue;

    // 1. Static CSS/JS filter: blur(Npx) with N > 4
    const staticBlurMatch = line.match(
      /(?<!backdrop-)filter\s*[:=][^;\n]*?\bblur\(\s*(\d+(?:\.\d+)?)\s*px\s*\)/i
    );
    if (staticBlurMatch) {
      const px = Number.parseFloat(staticBlurMatch[1]);
      if (Number.isFinite(px) && px > 4) {
        detectedHeavyBlurDesc = `filter: blur(${px}px)`;
        break;
      }
    }

    // 2. Dynamic JS entrance blur(${... * N}px) or blur(' + ... * N + 'px') with N > 4
    const jsBlurMulMatch = line.match(
      /blur\(\s*(?:\$\{[^}]*?\*\s*(\d+(?:\.\d+)?)[^}]*\}|['"]\s*\+[^+;\n]*?\*\s*(\d+(?:\.\d+)?)[^;\n]*?)\s*px/i
    );
    if (jsBlurMulMatch) {
      const px = Number.parseFloat(jsBlurMulMatch[1] || jsBlurMulMatch[2] || '0');
      if (Number.isFinite(px) && px > 4) {
        detectedHeavyBlurDesc = `dinamik giriş blur(${px}px)`;
        break;
      }
    }

    // 3. Foreground data-rack-focus="fg" with data-rack-max-blur > 4
    if (/data-rack-focus\s*=\s*["']fg["']/i.test(line)) {
      const rackBlurMatch = line.match(/data-rack-max-blur\s*=\s*["'](\d+(?:\.\d+)?)["']/i);
      const px = rackBlurMatch ? Number.parseFloat(rackBlurMatch[1]) : 0;
      if (Number.isFinite(px) && px > 4) {
        detectedHeavyBlurDesc = `data-rack-focus="fg" (${px}px blur)`;
        break;
      }
    }
  }

  if (detectedHeavyBlurDesc) {
    const evidence = `custom_html sahnesinde 4px üzeri ağır giriş bulanıklığı tespit edildi (${detectedHeavyBlurDesc}).`;
    issues.push({
      id: buildQualityIssueId({
        sceneIndex,
        category: 'visual_defect',
        source: 'local_html',
        evidence,
      }),
      sceneIndex,
      orderNumber,
      sceneTitle,
      severity: 'warning',
      category: 'visual_defect',
      visualObservation: `Animasyon girişinde ağır blur filtresi kullanılıyor (${detectedHeavyBlurDesc}); ilk saniyede keskin açılış bozulabilir.`,
      evidence,
      fixHint:
        'Sahne girişindeki ağır filter: blur(>4px) animasyonunu kaldırın; ilk kareden itibaren 0px keskin opacity/scale/parallax açılış kullanın.',
      source: 'local_html',
    });
  }

  // (B) Unrounded floating-point date/counter scan
  let detectedFloatDesc: string | null = null;

  // B1. Visible HTML text (stripped of <style>/<script>/tags) containing unrounded float year/counter (e.g. 1399.7888435)
  const visibleHtmlText = htmlContent
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
  const visibleFloatMatch = visibleHtmlText.match(/\b(\d{3,4}\.\d{3,})\b/);
  if (visibleFloatMatch) {
    detectedFloatDesc = `görünür metinde ham ondalıklı sayı ("${visibleFloatMatch[1]}")`;
  }

  // B2. Inspect <script> blocks for literal float year strings or unrounded textContent/innerText interpolation
  if (!detectedFloatDesc) {
    const scriptMatches = htmlContent.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi);
    for (const m of scriptMatches) {
      const scriptBody = m[1] || '';
      const literalDateFloat = scriptBody.match(
        /(?:M\.?[ÖO]\.?|M\.?S\.?|BCE|CE|YIL|TAR[İI]H)[^\n"'`]{0,16}(\d{3,4}\.\d{3,})/i
      );
      if (literalDateFloat) {
        detectedFloatDesc = `script içinde yuvarlanmamış tarih değeri ("${literalDateFloat[1]}")`;
        break;
      }

      const scriptLines = scriptBody.split(/\r?\n/);
      for (const sLine of scriptLines) {
        if (!/(?:textContent|innerText)\s*=/.test(sLine)) continue;
        // Skip if safe rounding/formatting is applied on the assignment
        if (
          /\b(?:Math\.(?:round|floor|ceil|trunc)|toFixed|toLocaleString|NumberFormat|parseInt|formatNumber)\b/.test(
            sLine
          )
        ) {
          continue;
        }
        // Flag unrounded linear interpolation / lerp / progress multiplication directly rendered as text
        const hasInterpolationExpr =
          /\blerp\s*\(/.test(sLine) ||
          /\+\s*\([^)]*-\s*[^)]*\)\s*\*/.test(sLine) ||
          /\b(?:startYear|fromYear|startVal|fromVal|minVal|yearStart)\b[^\n;]*\+[^\n;]*\*/.test(
            sLine
          );
        if (hasInterpolationExpr) {
          detectedFloatDesc = `yuvarlanmamış float sayaç/tarih ataması ("${sLine.trim().slice(0, 72)}")`;
          break;
        }
      }
      if (detectedFloatDesc) break;
    }
  }

  if (detectedFloatDesc) {
    const evidence = `custom_html içinde yuvarlanmamış ondalıklı tarih/sayaç riski tespit edildi: ${detectedFloatDesc}.`;
    issues.push({
      id: buildQualityIssueId({
        sceneIndex,
        category: 'visual_defect',
        source: 'local_html',
        evidence,
      }),
      sceneIndex,
      orderNumber,
      sceneTitle,
      severity: 'warning',
      category: 'visual_defect',
      visualObservation: `Animasyon tarih/sayaç değeri ham floating-point kuyruğu basabilir (${detectedFloatDesc}).`,
      evidence,
      fixHint:
        'Tarih ve sayaç enterpolasyonlarında mutlaka Math.round() veya .toFixed(0) kullanın (CinemaV6.countUp varsayılan decimals=0 ile yuvarlar).',
      source: 'local_html',
    });
  }

  return issues;
}

interface CrossEraSiteSignature {
  id: string;
  labelTr: string;
  tokens: string[];
}

const CROSS_ERA_SITE_SIGNATURES: readonly CrossEraSiteSignature[] = [
  {
    id: 'gobeklitepe',
    labelTr: 'Göbeklitepe / Neolitik Taş Tepeler',
    tokens: [
      'gobeklitepe',
      'gobekli_tepe',
      'karahantepe',
      'karahan_tepe',
      'tas_tepeler',
      't_pillar',
      't_sutun',
      't_dikilitas',
    ],
  },
  {
    id: 'baal_canaan',
    labelTr: 'Baal / Kenan-Fenike',
    tokens: ['baal', 'ugarit', 'kartaca', 'carthage', 'fenike', 'phoenicia', 'tophet', 'moloch'],
  },
  {
    id: 'ancient_egypt',
    labelTr: 'Antik Mısır',
    tokens: ['giza', 'piramit', 'pyramid', 'pharaoh', 'firavun', 'sphinx', 'sfenks', 'tutankhamun', 'karnak', 'luxor'],
  },
  {
    id: 'ancient_rome',
    labelTr: 'Antik Roma',
    tokens: ['colosseum', 'kolezyum', 'pompeii', 'pompei', 'gladiator', 'gladyator'],
  },
  {
    id: 'stonehenge',
    labelTr: 'Stonehenge',
    tokens: ['stonehenge'],
  },
  {
    id: 'inca_maya',
    labelTr: 'İnka / Maya',
    tokens: ['machu_picchu', 'machupicchu', 'chichen_itza'],
  },
  {
    id: 'ancient_greece',
    labelTr: 'Antik Yunan / Akropolis',
    tokens: ['parthenon', 'acropolis', 'akropolis'],
  },
  {
    id: 'angkor_wat',
    labelTr: 'Angkor Wat',
    tokens: ['angkor_wat', 'angkorwat'],
  },
  {
    id: 'petra',
    labelTr: 'Petra',
    tokens: ['petra_jordan', 'al_khazneh'],
  },
  {
    id: 'mesopotamia_sumer',
    labelTr: 'Mezopotamya / Sümer-Babil',
    tokens: ['ziggurat', 'babylon', 'babil', 'sumer', 'ninova', 'nineveh'],
  },
  {
    id: 'ottoman_istanbul',
    labelTr: 'Osmanlı / İstanbul',
    tokens: ['ayasofya', 'hagia_sophia', 'topkapi', 'sultanahmet'],
  },
];

/**
 * v4.9.2 Check #2 (0-LLM): Detects foreign-project / cross-era iconic archaeological archive files
 * accidentally linked into an unrelated documentary (e.g. `gobeklitepe_t_pillar.mp4` inside a
 * `baal_belgeseli` project whose scene narration does not discuss Göbeklitepe).
 */
export function auditCrossEraMediaLeakDeterministic(params: {
  projectSlug?: string;
  projectTitle?: string;
  timeline: AuditTimelineDocument;
  scenes: AuditTimelineScene[];
  targetIndices?: number[];
  eraAnchor?: EraAnchorSheet | null;
}): QualityAuditIssue[] {
  const { timeline, scenes } = params;
  const targetIndices = params.targetIndices ?? scenes.map((_, idx) => idx);
  const eraAnchor = params.eraAnchor ?? timeline.eraAnchor ?? null;

  const projectContextAscii = foldTurkishToAscii(
    [
      params.projectSlug || '',
      timeline.projectSlug || '',
      params.projectTitle || '',
      timeline.projectTitle || '',
      timeline.title || '',
      eraAnchor?.genre || '',
      eraAnchor?.era || '',
      eraAnchor?.region || '',
    ].join(' ')
  );

  // Determine which iconic signatures natively belong to THIS project
  const nativeSignatureIds = new Set<string>();
  for (const sig of CROSS_ERA_SITE_SIGNATURES) {
    if (sig.tokens.some((tok) => hasTokenBoundaryMatch(projectContextAscii, tok))) {
      nativeSignatureIds.add(sig.id);
    }
  }

  const issues: QualityAuditIssue[] = [];

  for (const sceneIndex of targetIndices) {
    const scene = scenes[sceneIndex];
    if (!scene) continue;
    const orderNumber =
      typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
    const sceneTitle = String(scene.cleanTitle || scene.title || `Sahne #${orderNumber}`).trim();

    const sceneTextAscii = foldTurkishToAscii(
      [
        scene.title || '',
        scene.cleanTitle || '',
        scene.matchedExcerpt || '',
        scene.transcriptSnippet || '',
        scene.era || '',
        scene.chapterTitle || '',
        scene.chapter || '',
      ].join(' ')
    );

    const mediaRefs: string[] = [];
    const pushRef = (val: unknown) => {
      if (typeof val === 'string' && val.trim()) mediaRefs.push(val.trim());
    };
    pushRef(scene.filename);
    pushRef(scene.imagePath);
    pushRef(scene.videoPath);
    pushRef(scene.sourceFile);
    if (Array.isArray(scene.videoClips)) {
      for (const clip of scene.videoClips) pushRef(clip?.path);
    }
    if (scene.motionSpec?.data) {
      pushRef(scene.motionSpec.data.imagePath);
      pushRef(scene.motionSpec.data.backgroundImage);
    }
    if (mediaRefs.length === 0) continue;

    const flaggedSignatureIds = new Set<string>();
    for (const rawRef of mediaRefs) {
      const refAscii = foldTurkishToAscii(rawRef);
      for (const sig of CROSS_ERA_SITE_SIGNATURES) {
        if (nativeSignatureIds.has(sig.id) || flaggedSignatureIds.has(sig.id)) continue;
        const matchedToken = sig.tokens.find((tok) => hasTokenBoundaryMatch(refAscii, tok));
        if (!matchedToken) continue;

        // If this specific scene's own narration/title legitimately mentions the site, skip
        const mentionedInScene = sig.tokens.some((tok) =>
          hasTokenBoundaryMatch(sceneTextAscii, tok)
        );
        if (mentionedInScene) continue;

        flaggedSignatureIds.add(sig.id);
        const fileBase = path.basename(rawRef);
        const evidence = `Bağlı medya dosyası ("${fileBase}") başka bir döneme/projeye ait ikonik imza taşıyor (${sig.labelTr} / "${matchedToken}"), ancak mevcut proje ve sahne metni bu alanı anlatmıyor.`;
        issues.push({
          id: buildQualityIssueId({
            sceneIndex,
            category: 'anachronism',
            source: 'deterministic',
            evidence,
          }),
          sceneIndex,
          orderNumber,
          sceneTitle,
          severity: 'critical',
          category: 'anachronism',
          visualObservation: `Sahneye başka bir belgesel/döneme ait arşiv dosyası bağlı: ${fileBase} (${sig.labelTr}).`,
          evidence,
          fixHint:
            'Bu sahnedeki yabancı dönem arşiv dosyasını kaldırıp belgeselin kendi dönemine/coğrafyasına uygun görsel veya video bağlayın.',
          source: 'deterministic',
        });
      }
    }
  }

  return issues;
}

interface TranscriptWordSpan {
  word: string;
  start: number;
  end: number;
}

interface SilenceInterval {
  start: number;
  end: number;
  dur: number;
  mid: number;
}

function extractTranscriptWordsFromRaw(raw: unknown): TranscriptWordSpan[] {
  const out: TranscriptWordSpan[] = [];
  const pushWords = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const start =
        typeof obj.start === 'number'
          ? obj.start
          : typeof obj.startSec === 'number'
            ? obj.startSec
            : NaN;
      const end =
        typeof obj.end === 'number'
          ? obj.end
          : typeof obj.endSec === 'number'
            ? obj.endSec
            : NaN;
      const word = String(obj.punctuated_word || obj.word || obj.text || '').trim();
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        out.push({ word, start, end });
      }
    }
  };

  if (!raw || typeof raw !== 'object') return out;
  const root = raw as Record<string, unknown>;

  // 1. Deepgram JSON format: results.channels[0].alternatives[0].words
  const results = root.results as Record<string, unknown> | undefined;
  const channels = Array.isArray(results?.channels) ? results.channels : [];
  for (const ch of channels) {
    const alts = Array.isArray((ch as Record<string, unknown>)?.alternatives)
      ? ((ch as Record<string, unknown>).alternatives as unknown[])
      : [];
    for (const alt of alts) {
      pushWords((alt as Record<string, unknown>)?.words);
    }
  }

  // 2. Flat words array
  pushWords(root.words);

  // 3. Segments with nested words
  const segs = Array.isArray(root.segments)
    ? root.segments
    : Array.isArray(root.transcriptSegments)
      ? root.transcriptSegments
      : [];
  for (const seg of segs) {
    if (seg && typeof seg === 'object') {
      pushWords((seg as Record<string, unknown>).words);
    }
  }

  out.sort((a, b) => a.start - b.start);
  return out;
}

async function detectAudioSilenceValleysViaFfmpeg(params: {
  audioPath: string;
  targetSec: number;
  windowSec: number;
  minSilenceDur: number;
  noiseDb: number;
}): Promise<SilenceInterval[] | null> {
  const { audioPath, targetSec, windowSec, minSilenceDur, noiseDb } = params;
  if (!audioPath || !fs.existsSync(audioPath)) return null;

  const winStart = Math.max(0, targetSec - windowSec);
  const winDur = Math.max(0.5, targetSec + windowSec - winStart);

  const res = await spawnCollectBuffer(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-ss',
      winStart.toFixed(3),
      '-t',
      winDur.toFixed(3),
      '-i',
      audioPath,
      '-af',
      `silencedetect=noise=${noiseDb}dB:d=${minSilenceDur.toFixed(2)}`,
      '-f',
      'null',
      '-',
    ],
    15_000
  );
  if (res.code !== 0 && !res.stderr.includes('silence_')) {
    return null;
  }

  const intervals: SilenceInterval[] = [];
  let pendingStart: number | null = null;
  const startRe = /silence_start:\s*(-?\d+(?:\.\d+)?)/;
  const endRe = /silence_end:\s*(-?\d+(?:\.\d+)?)(?:\s*\|\s*silence_duration:\s*(-?\d+(?:\.\d+)?))?/;

  for (const line of res.stderr.split(/\r?\n/)) {
    const sm = line.match(startRe);
    if (sm) {
      pendingStart = Number.parseFloat(sm[1]);
      continue;
    }
    const em = line.match(endRe);
    if (em) {
      const endRel = Number.parseFloat(em[1]);
      const durVal = em[2] !== undefined ? Number.parseFloat(em[2]) : null;
      const startRel =
        pendingStart !== null
          ? pendingStart
          : durVal !== null
            ? Math.max(0, endRel - durVal)
            : endRel;
      pendingStart = null;
      const sAbs = winStart + Math.max(0, startRel);
      const eAbs = winStart + Math.max(startRel, endRel);
      const dur = Math.max(0, eAbs - sAbs);
      if (dur >= minSilenceDur * 0.85) {
        intervals.push({ start: sAbs, end: eAbs, dur, mid: (sAbs + eAbs) / 2 });
      }
    }
  }
  if (pendingStart !== null) {
    const sAbs = winStart + Math.max(0, pendingStart);
    const eAbs = winStart + winDur;
    const dur = Math.max(0, eAbs - sAbs);
    if (dur >= minSilenceDur * 0.85) {
      intervals.push({ start: sAbs, end: eAbs, dur, mid: (sAbs + eAbs) / 2 });
    }
  }
  return intervals;
}

/**
 * v4.9.2 Check #1 (0-LLM): Detects Chapter 2+ start cuts (`chapterTitles` / `is_chapter_start`)
 * that land directly inside a spoken word (Deepgram word timestamps) or non-silence speech
 * (±0.6s FFmpeg `silencedetect`), reporting the nearest silence timestamp for 0-word-cut safety.
 */
export async function auditChapterCutMidSpeechDeterministic(params: {
  projectDir: string;
  timeline: AuditTimelineDocument;
  scenes: AuditTimelineScene[];
  targetIndices?: number[];
  narrationFileAbs?: string | null;
  windowSec?: number;
  proximitySec?: number;
  silenceMarginSec?: number;
  minSilenceDur?: number;
  noiseDb?: number;
}): Promise<QualityAuditIssue[]> {
  const { projectDir, timeline, scenes } = params;
  const windowSec = params.windowSec ?? 2.5;
  const proximitySec = params.proximitySec ?? 0.6;
  const silenceMarginSec = params.silenceMarginSec ?? 0.12;
  const minSilenceDur = params.minSilenceDur ?? 0.25;
  const noiseDb = params.noiseDb ?? -32;
  const targetSet = params.targetIndices ? new Set(params.targetIndices) : null;

  // 1. Compute cumulative scene start times fallback
  const sceneStartSecs: number[] = [];
  let cursor = 0;
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const s =
      typeof sc?.startSec === 'number' && Number.isFinite(sc.startSec) ? sc.startSec : cursor;
    sceneStartSecs.push(s);
    const dur =
      typeof sc?.durationSec === 'number' && Number.isFinite(sc.durationSec) && sc.durationSec > 0
        ? sc.durationSec
        : 8;
    cursor = s + dur;
  }

  // 2. Collect Chapter 2+ cut points from chapterTitles & scene is_chapter_start flags
  interface ChapterCutCandidate {
    cutSec: number;
    chapterTitle: string;
    sceneIndex: number;
  }
  const cuts: ChapterCutCandidate[] = [];
  const pushCut = (cutSec: number, chapterTitle: string, sceneIndex: number) => {
    if (!Number.isFinite(cutSec) || cutSec <= 1.0) return;
    if (cuts.some((c) => Math.abs(c.cutSec - cutSec) < 0.35)) return;
    cuts.push({ cutSec, chapterTitle, sceneIndex });
  };

  const findNearestSceneIndex = (sec: number): number => {
    if (scenes.length === 0) return 0;
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < sceneStartSecs.length; i++) {
      const diff = Math.abs(sceneStartSecs[i] - sec);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const chapterTitles = Array.isArray(timeline.chapterTitles) ? timeline.chapterTitles : [];
  for (let i = 0; i < chapterTitles.length; i++) {
    const ch = chapterTitles[i];
    const startSec =
      typeof ch?.startSec === 'number'
        ? ch.startSec
        : typeof ch?.start === 'number'
          ? ch.start
          : typeof ch?.timeSec === 'number'
            ? ch.timeSec
            : NaN;
    if (i === 0 && (!Number.isFinite(startSec) || startSec <= 2.0)) continue;
    if (Number.isFinite(startSec) && startSec > 1.0) {
      const label = String(ch?.title || ch?.label || `Bölüm ${i + 1}`).trim();
      pushCut(startSec, label, findNearestSceneIndex(startSec));
    }
  }

  for (let i = 1; i < scenes.length; i++) {
    const sc = scenes[i];
    if (sc?.is_chapter_start === true || sc?.isChapterStart === true) {
      const startSec = sceneStartSecs[i];
      const label = String(
        sc.chapterTitle || sc.chapter || sc.cleanTitle || sc.title || `Sahne #${i + 1}`
      ).trim();
      pushCut(startSec, label, i);
    }
  }

  if (cuts.length === 0) return [];

  // 3. Load Deepgram / transcript word-level timestamps (0-FFmpeg)
  let words: TranscriptWordSpan[] = extractTranscriptWordsFromRaw(timeline);
  if (words.length === 0 && projectDir) {
    const transcriptCandidates = ['transcript.json', 'deepgram_transcript.json'];
    for (const rel of transcriptCandidates) {
      const abs = resolveInsideDir(projectDir, rel);
      if (abs && fs.existsSync(abs)) {
        try {
          const parsed = JSON.parse((await fsp.readFile(abs, 'utf8')).replace(/^\uFEFF/, ''));
          words = extractTranscriptWordsFromRaw(parsed);
          if (words.length > 0) break;
        } catch {
          // ignore malformed transcript json
        }
      }
    }
  }

  // 4. Resolve narration audio file for FFmpeg silencedetect
  let audioAbs: string | null = params.narrationFileAbs || null;
  if (!audioAbs && projectDir) {
    const audioCandidates = [
      typeof timeline.audioFile === 'string' ? timeline.audioFile.trim() : '',
      typeof timeline.audioFilename === 'string' ? timeline.audioFilename.trim() : '',
      'input.mp3',
      'input.wav',
      'input.m4a',
    ].filter(Boolean);
    for (const rel of audioCandidates) {
      const abs = resolveInsideDir(projectDir, rel);
      if (abs && fs.existsSync(abs)) {
        audioAbs = abs;
        break;
      }
    }
    if (!audioAbs) {
      const detected = findProjectSourceNarrationAudio(projectDir, timeline);
      if (detected) audioAbs = detected.absPath;
    }
  }

  const issues: QualityAuditIssue[] = [];

  for (const cut of cuts) {
    if (targetSet && !targetSet.has(cut.sceneIndex)) continue;
    const sc = scenes[cut.sceneIndex];
    const orderNumber =
      typeof sc?.orderNumber === 'number' ? sc.orderNumber : cut.sceneIndex + 1;
    const sceneTitle = String(
      sc?.cleanTitle || sc?.title || cut.chapterTitle || `Sahne #${orderNumber}`
    ).trim();

    let flagged = false;
    let severity: QualityAuditSeverity = 'warning';
    let visualObservation = '';
    let evidence = '';
    let suggestedSec: number | null = null;

    // Signal A: Deepgram / Transcript word-level check
    if (words.length > 0) {
      const slicedWord = words.find(
        (w) => cut.cutSec > w.start + 0.04 && cut.cutSec < w.end - 0.04
      );

      // Compute nearest inter-word silence gap (>= minSilenceDur) in [cut - windowSec, cut + windowSec]
      let bestGapMid: number | null = null;
      let bestGapScore = -Infinity;
      let hasGapWithinProximity = false;
      for (let wi = 0; wi < words.length - 1; wi++) {
        const gStart = words[wi].end;
        const gEnd = words[wi + 1].start;
        const gDur = gEnd - gStart;
        if (gDur < minSilenceDur) continue;
        const gMid = (gStart + gEnd) / 2;
        if (
          Math.abs(gMid - cut.cutSec) <= proximitySec ||
          (cut.cutSec >= gStart && cut.cutSec <= gEnd)
        ) {
          hasGapWithinProximity = true;
        }
        if (Math.abs(gMid - cut.cutSec) <= windowSec) {
          const score = Math.min(gDur, 2.0) * 1.5 - Math.abs(gMid - cut.cutSec) * 0.4;
          if (score > bestGapScore) {
            bestGapScore = score;
            bestGapMid = gMid;
          }
        }
      }

      if (slicedWord) {
        flagged = true;
        severity = 'critical';
        suggestedSec = bestGapMid;
        visualObservation = `Bölüm başı kesimi ("${cut.chapterTitle}") konuşulan "${slicedWord.word}" kelimesinin tam ortasına (${cut.cutSec.toFixed(2)}s) denk geliyor.`;
        evidence = `Bölüm kesimi ${cut.cutSec.toFixed(2)}s noktasında "${slicedWord.word}" (${slicedWord.start.toFixed(2)}s–${slicedWord.end.toFixed(2)}s) kelimesini bölüyor.${
          suggestedSec !== null
            ? ` Önerilen en yakın sessizlik saniyesi: ${suggestedSec.toFixed(2)}s.`
            : ''
        }`;
      } else {
        const hasNearbySpeechBefore = words.some(
          (w) => cut.cutSec - w.end >= 0 && cut.cutSec - w.end < 0.25
        );
        const hasNearbySpeechAfter = words.some(
          (w) => w.start - cut.cutSec >= 0 && w.start - cut.cutSec < 0.25
        );
        if (hasNearbySpeechBefore && hasNearbySpeechAfter && !hasGapWithinProximity) {
          flagged = true;
          severity = 'warning';
          suggestedSec = bestGapMid;
          visualObservation = `Bölüm başı kesimi ("${cut.chapterTitle}") akıcı cümle ortasına (${cut.cutSec.toFixed(2)}s) denk geliyor; ±${proximitySec}s içinde sessizlik aralığı yok.`;
          evidence = `Bölüm kesimi ${cut.cutSec.toFixed(2)}s noktasında ardışık kelimeler arasında yeterli sessizlik nefesi (<${minSilenceDur}s) olmadan kesim yapıyor.${
            suggestedSec !== null
              ? ` Önerilen en yakın sessizlik saniyesi: ${suggestedSec.toFixed(2)}s.`
              : ''
          }`;
        }
      }
    }

    // Signal B: FFmpeg acoustic silencedetect (runs when narration audio exists)
    if (audioAbs && (!flagged || suggestedSec === null)) {
      const valleys = await detectAudioSilenceValleysViaFfmpeg({
        audioPath: audioAbs,
        targetSec: cut.cutSec,
        windowSec,
        minSilenceDur,
        noiseDb,
      });
      if (valleys !== null) {
        const insideSafeSilence = valleys.some(
          (v) =>
            cut.cutSec >= v.start + silenceMarginSec && cut.cutSec <= v.end - silenceMarginSec
        );
        const insideProximitySilence = valleys.some(
          (v) =>
            (cut.cutSec >= v.start && cut.cutSec <= v.end) ||
            Math.abs(v.mid - cut.cutSec) <= proximitySec
        );

        let bestAcousticMid: number | null = null;
        let bestScore = -Infinity;
        for (const v of valleys) {
          const dist = Math.abs(v.mid - cut.cutSec);
          const score = Math.min(v.dur, 2.0) * 1.5 - dist * 0.4;
          if (score > bestScore) {
            bestScore = score;
            bestAcousticMid = v.mid;
          }
        }

        if (flagged && suggestedSec === null && bestAcousticMid !== null) {
          suggestedSec = bestAcousticMid;
          evidence += ` Önerilen en yakın sessizlik saniyesi: ${bestAcousticMid.toFixed(2)}s.`;
        } else if (!flagged && !insideSafeSilence) {
          flagged = true;
          severity = insideProximitySilence ? 'warning' : 'critical';
          suggestedSec = bestAcousticMid;
          visualObservation = insideProximitySilence
            ? `Bölüm başı kesimi ("${cut.chapterTitle}") ses sessizlik kenarına çok yakın (${cut.cutSec.toFixed(2)}s).`
            : `Bölüm başı kesimi ("${cut.chapterTitle}") aktif konuşma ortasına (${cut.cutSec.toFixed(2)}s) denk geliyor (±${proximitySec}s içinde sessizlik yok).`;
          evidence = `FFmpeg silencedetect taramasında ${cut.cutSec.toFixed(2)}s noktasında güvenli sessizlik aralığı (≥${silenceMarginSec}s marj) bulunamadı.${
            suggestedSec !== null
              ? ` Önerilen en yakın sessizlik saniyesi: ${suggestedSec.toFixed(2)}s.`
              : ` ±${windowSec}s penceresinde belirgin sessizlik vadisi tespit edilemedi.`
          }`;
        }
      }
    }

    if (flagged) {
      issues.push({
        id: buildQualityIssueId({
          sceneIndex: cut.sceneIndex,
          category: 'visual_defect',
          source: 'deterministic',
          evidence,
        }),
        sceneIndex: cut.sceneIndex,
        orderNumber,
        sceneTitle,
        severity,
        category: 'visual_defect',
        visualObservation,
        evidence,
        fixHint:
          suggestedSec !== null
            ? `Bölüm başlangıç zamanını ${suggestedSec.toFixed(2)}s sessizlik vadisine kaydırın (render_v2.py v4.9.2 Chapter-Snap bu kesimi render sırasında otomatik olarak da sessizliğe çeker).`
            : 'Bölüm başlangıç zamanını anlatıcı cümle sonundaki sessizlik aralığına kaydırın.',
        source: 'deterministic',
        issueCode: 'chapter_cut_mid_word',
        currentCutSec: Number(cut.cutSec.toFixed(2)),
        chapterTitle: cut.chapterTitle,
        ...(suggestedSec !== null ? { suggestedSec: Number(suggestedSec.toFixed(2)) } : {}),
      });
    }
  }

  return issues;
}

// ---------------------------------------------------------------------------
// 3. Universal Frame Extractor (`extractSceneAuditFrame`)
// ---------------------------------------------------------------------------

/**
 * Extracts a lightweight 768px-wide JPEG frame in `os.tmpdir()` for any photo
 * (.jpg/.png/.webp) or video/rendered animation (.mp4 — at 55% midpoint where
 * graphics & typography have settled) and guarantees temp file cleanup in `finally`.
 */
export async function extractSceneAuditFrame(params: {
  filePath: string;
  mediaKind?: 'image' | 'video';
  tempDir?: string;
  sampleFraction?: number;
}): Promise<ExtractedAuditFrame | null> {
  const absPath = path.resolve(params.filePath);
  if (!fs.existsSync(absPath)) return null;
  const stat = await fsp.stat(absPath).catch(() => null);
  if (!stat || !stat.isFile() || stat.size === 0) return null;

  const ext = path.extname(absPath).toLowerCase();
  const mediaKind: 'image' | 'video' =
    params.mediaKind || (VIDEO_EXTENSIONS.has(ext) ? 'video' : 'image');

  const workTempDir = params.tempDir ? path.resolve(params.tempDir) : os.tmpdir();
  await fsp.mkdir(workTempDir, { recursive: true });
  const tmpJpegPath = path.join(
    workTempDir,
    `belgeselci_qa_frame_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.jpg`
  );

  let sampledAtSec: number | undefined;
  const targetFraction =
    typeof params.sampleFraction === 'number' &&
    Number.isFinite(params.sampleFraction) &&
    params.sampleFraction >= 0.02 &&
    params.sampleFraction <= 0.98
      ? params.sampleFraction
      : 0.55;

  try {
    const runExtract = async (seekSec?: number): Promise<boolean> => {
      const args: string[] = ['-hide_banner', '-loglevel', 'error', '-y'];
      if (typeof seekSec === 'number' && seekSec > 0) {
        args.push('-ss', seekSec.toFixed(3));
      }
      args.push(
        '-i',
        absPath,
        '-frames:v',
        '1',
        '-vf',
        "scale='min(768,iw)':-2",
        '-q:v',
        '4',
        tmpJpegPath
      );
      const res = await spawnCollectBuffer('ffmpeg', args, 15_000);
      if (res.code !== 0) return false;
      const outStat = await fsp.stat(tmpJpegPath).catch(() => null);
      return Boolean(outStat && outStat.isFile() && outStat.size > 100);
    };

    let ok = false;
    if (mediaKind === 'video') {
      const duration = await probeMediaDurationSec(absPath);
      if (duration && duration > 0.2) {
        sampledAtSec = Number((duration * targetFraction).toFixed(3));
        ok = await runExtract(sampledAtSec);
      }
      if (!ok) {
        sampledAtSec = 0;
        ok = await runExtract(undefined);
      }
    } else {
      ok = await runExtract(undefined);
    }

    if (!ok) return null;

    const [jpegBuf, dims] = await Promise.all([
      fsp.readFile(tmpJpegPath),
      probeImageDimensions(tmpJpegPath),
    ]);

    if (jpegBuf.length === 0) return null;

    return {
      base64: jpegBuf.toString('base64'),
      mimeType: 'image/jpeg',
      width: dims.width,
      height: dims.height,
      bytes: jpegBuf.length,
      mediaKind,
      sourcePath: absPath,
      ...(typeof sampledAtSec === 'number' ? { sampledAtSec } : {}),
      ...(mediaKind === 'video' ? { sampleFraction: targetFraction } : {}),
    };
  } finally {
    await fsp.unlink(tmpJpegPath).catch(() => undefined);
  }
}

/**
 * v4.4-C: Extracts multiple representative frames for video scenes (`20%` and `75%` by default)
 * to inspect AI/stock video continuity, melting limbs/hands, and style drift.
 * For static images or rendered motion graphics, returns a single frame.
 */
export async function extractSceneAuditFrames(params: {
  filePath: string;
  mediaKind?: 'image' | 'video';
  tempDir?: string;
  sampleFractions?: readonly number[];
}): Promise<ExtractedAuditFrame[]> {
  const absPath = path.resolve(params.filePath);
  const ext = path.extname(absPath).toLowerCase();
  const mediaKind: 'image' | 'video' =
    params.mediaKind || (VIDEO_EXTENSIONS.has(ext) ? 'video' : 'image');

  if (mediaKind !== 'video') {
    const single = await extractSceneAuditFrame({
      filePath: absPath,
      mediaKind: 'image',
      tempDir: params.tempDir,
    });
    return single ? [single] : [];
  }

  const fractions =
    params.sampleFractions && params.sampleFractions.length > 0
      ? params.sampleFractions
      : QA_VIDEO_SAMPLE_FRACTIONS;

  const frames: ExtractedAuditFrame[] = [];
  for (const frac of fractions) {
    const frame = await extractSceneAuditFrame({
      filePath: absPath,
      mediaKind: 'video',
      tempDir: params.tempDir,
      sampleFraction: frac,
    });
    if (frame) {
      frames.push(frame);
    }
  }
  return frames;
}

/**
 * v4.9.8: Composes a single compact horizontal 3x1 contact strip (Start 15% | Mid 50% | End 92%)
 * for any video or rendered animation MP4 in `os.tmpdir()` (1440x270 JPEG, guaranteed cleanup).
 * Sent identically to BOTH `gemini-4-hydrogen` AND `Colab (qwen4:latest)` Vision QA routes so
 * both models inspect opening, middle, and ending frames simultaneously!
 */
export async function extractSceneAuditContactStrip3x1(params: {
  filePath: string;
  tempDir?: string;
  sampleFractions?: readonly [number, number, number];
}): Promise<ExtractedAuditFrame | null> {
  const absPath = path.resolve(params.filePath);
  if (!fs.existsSync(absPath)) return null;
  const stat = await fsp.stat(absPath).catch(() => null);
  if (!stat || !stat.isFile() || stat.size === 0) return null;

  const duration = await probeMediaDurationSec(absPath);
  if (!duration || duration <= 0.15) {
    return extractSceneAuditFrame({
      filePath: absPath,
      mediaKind: 'video',
      tempDir: params.tempDir,
      sampleFraction: 0.5,
    });
  }

  const fracs = params.sampleFractions || ([0.15, 0.5, 0.92] as const);
  const workTempDir = params.tempDir ? path.resolve(params.tempDir) : os.tmpdir();
  await fsp.mkdir(workTempDir, { recursive: true });
  const token = `${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const framePaths = [
    path.join(workTempDir, `belgeselci_qa_3x1_a_${token}.jpg`),
    path.join(workTempDir, `belgeselci_qa_3x1_b_${token}.jpg`),
    path.join(workTempDir, `belgeselci_qa_3x1_c_${token}.jpg`),
  ];
  const stripPath = path.join(workTempDir, `belgeselci_qa_3x1_strip_${token}.jpg`);

  try {
    const validPaths: string[] = [];
    for (let i = 0; i < 3; i++) {
      const seekSec = Math.max(0, Math.min(Math.max(0, duration - 0.06), duration * fracs[i]));
      const args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-ss',
        seekSec.toFixed(3),
        '-i',
        absPath,
        '-frames:v',
        '1',
        '-vf',
        'scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2:color=black',
        '-q:v',
        '4',
        framePaths[i],
      ];
      const res = await spawnCollectBuffer('ffmpeg', args, 12_000);
      if (res.code === 0) {
        const st = await fsp.stat(framePaths[i]).catch(() => null);
        if (st && st.isFile() && st.size > 100) {
          validPaths.push(framePaths[i]);
        }
      }
    }

    if (validPaths.length === 0) {
      return extractSceneAuditFrame({
        filePath: absPath,
        mediaKind: 'video',
        tempDir: workTempDir,
        sampleFraction: 0.5,
      });
    }

    let finalPath = validPaths[0];
    if (validPaths.length >= 2) {
      const hstackArgs = ['-hide_banner', '-loglevel', 'error', '-y'];
      for (const vp of validPaths) {
        hstackArgs.push('-i', vp);
      }
      hstackArgs.push(
        '-filter_complex',
        `hstack=inputs=${validPaths.length}`,
        '-q:v',
        '4',
        stripPath
      );
      const stackRes = await spawnCollectBuffer('ffmpeg', hstackArgs, 12_000);
      const stripStat = stackRes.code === 0 ? await fsp.stat(stripPath).catch(() => null) : null;
      if (stripStat && stripStat.isFile() && stripStat.size > 100) {
        finalPath = stripPath;
      }
    }

    const [jpegBuf, dims] = await Promise.all([
      fsp.readFile(finalPath),
      probeImageDimensions(finalPath),
    ]);
    if (jpegBuf.length === 0) return null;

    return {
      base64: jpegBuf.toString('base64'),
      mimeType: 'image/jpeg',
      width: dims.width,
      height: dims.height,
      bytes: jpegBuf.length,
      mediaKind: 'video',
      sourcePath: absPath,
      sampledAtSec: Number((duration * 0.5).toFixed(3)),
      sampleFraction: 0.5,
    };
  } finally {
    await Promise.all([
      ...framePaths.map((p) => fsp.unlink(p).catch(() => undefined)),
      fsp.unlink(stripPath).catch(() => undefined),
    ]);
  }
}

// ---------------------------------------------------------------------------
// 3b. v4.4-C: 0-Quota Final MP4 Broadcast & Sync Inspector + Deterministic Pre-Audit
// ---------------------------------------------------------------------------

const AUDIO_FILE_EXTS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac']);
const AMBIENCE_SLOT_KEYS = [
  'wind',
  'desert',
  'stone',
  'rain',
  'crowd',
  'water',
  'fire',
  'night',
  'forest',
] as const;

function findLatestOutputMp4(projectDir: string): string | null {
  const mp4Candidates: Array<{ absPath: string; mtimeMs: number }> = [];
  const seenPaths = new Set<string>();
  const addCandidate = (absPath: string | null, minBytes = 1) => {
    if (!absPath) return;
    const resolved = path.resolve(absPath);
    if (seenPaths.has(resolved)) return;
    try {
      const st = fs.statSync(resolved);
      if (st.isFile() && st.size >= minBytes) {
        seenPaths.add(resolved);
        mp4Candidates.push({ absPath: resolved, mtimeMs: st.mtimeMs });
      }
    } catch {
      // ignore unreadable candidate
    }
  };

  // 1) output/*.mp4 and output/*.mov (same convention as GET /api/projects)
  const outputDir = resolveInsideDir(projectDir, 'output');
  if (outputDir && fs.existsSync(outputDir)) {
    try {
      const entries = fs.readdirSync(outputDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const lower = ent.name.toLowerCase();
        if (lower.startsWith('.') || lower.endsWith('.tmp.mp4')) continue;
        if (!lower.endsWith('.mp4') && !lower.endsWith('.mov')) continue;
        addCandidate(resolveInsideDir(outputDir, ent.name), 1);
      }
    } catch {
      // ignore unreadable output dir
    }
  }

  // 2) Project root canonical render outputs (`belgesel_1080p.mp4` / `belgesel_1080p.mov`)
  for (const name of ['belgesel_1080p.mp4', 'belgesel_1080p.mov']) {
    addCandidate(resolveInsideDir(projectDir, name), 1);
  }

  // 3) Any other substantial rendered `.mp4` directly in project root (> 100 KB, matching GET /api/projects)
  try {
    const rootEntries = fs.readdirSync(projectDir, { withFileTypes: true });
    for (const ent of rootEntries) {
      if (!ent.isFile()) continue;
      const lower = ent.name.toLowerCase();
      if (lower.startsWith('.') || lower.endsWith('.tmp.mp4')) continue;
      if (!lower.endsWith('.mp4')) continue;
      addCandidate(resolveInsideDir(projectDir, ent.name), 100 * 1024 + 1);
    }
  } catch {
    // ignore unreadable project dir
  }

  mp4Candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return mp4Candidates[0]?.absPath || null;
}

const RENDER_V2_CHAPTER_PAUSE_MAX_SEC = 6.0;
const PAUSE_BUDGET_TOLERANCE_SEC = 2.0;

export interface ExpectedPauseBudget {
  expectedIntroPauseSec: number;
  expectedChapterPauseSec: number;
  expectedOutroPauseSec: number;
  perChapterPauseSec: number;
  expectedPauseCount: number;
  expectedPauseTotalSec: number;
}

function firstFiniteNumber(...values: unknown[]): number | null {
  for (const val of values) {
    if (val === undefined || val === null || val === '') continue;
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function firstPositiveNumber(...values: unknown[]): number | null {
  for (const val of values) {
    if (val === undefined || val === null || val === '') continue;
    const n = Number(val);
    if (Number.isFinite(n) && n > 0.1) return n;
  }
  return null;
}

async function probeSingleMediaDurationSec(
  absPath: string,
  preferCodec: 'audio' | 'video' = 'audio'
): Promise<number | null> {
  if (!absPath || !fs.existsSync(absPath)) return null;
  const probeRes = await spawnCollectBuffer(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,duration',
      '-show_entries',
      'format=duration',
      '-of',
      'json',
      absPath,
    ],
    15_000
  );
  if (probeRes.code !== 0) return null;
  try {
    const parsed = JSON.parse(probeRes.stdout.toString('utf8')) as {
      streams?: Array<{ codec_type?: string; duration?: string | number }>;
      format?: { duration?: string | number };
    };
    let preferredDur: number | undefined;
    let fallbackStreamDur: number | undefined;
    for (const s of parsed?.streams || []) {
      const d = Number(s?.duration);
      if (!Number.isFinite(d) || d <= 0) continue;
      if (s?.codec_type === preferCodec && preferredDur === undefined) {
        preferredDur = d;
      } else if (fallbackStreamDur === undefined) {
        fallbackStreamDur = d;
      }
    }
    const fmtDur = Number(parsed?.format?.duration);
    const validFmt = Number.isFinite(fmtDur) && fmtDur > 0 ? fmtDur : undefined;
    return preferredDur ?? validFmt ?? fallbackStreamDur ?? null;
  } catch {
    return null;
  }
}

function readJsonFileQuiet(absPath: string | null): Record<string, unknown> | null {
  if (!absPath || !fs.existsSync(absPath)) return null;
  try {
    const raw = fs.readFileSync(absPath, 'utf-8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function mergeTimelineWithDiskFallback(
  projectDir: string | undefined,
  timeline: AuditTimelineDocument | null | undefined
): AuditTimelineDocument | null {
  let diskTimeline: AuditTimelineDocument | null = null;
  if (projectDir) {
    const tlPath = resolveInsideDir(projectDir, 'timeline.json');
    const raw = readJsonFileQuiet(tlPath);
    if (raw && typeof raw === 'object') {
      diskTimeline = raw as AuditTimelineDocument;
    }
  }
  if (!timeline || typeof timeline !== 'object') {
    return diskTimeline;
  }
  if (!diskTimeline) {
    return timeline;
  }

  const diskBp =
    diskTimeline.brandPackaging && typeof diskTimeline.brandPackaging === 'object'
      ? (diskTimeline.brandPackaging as Record<string, unknown>)
      : null;
  const tlBp =
    timeline.brandPackaging && typeof timeline.brandPackaging === 'object'
      ? (timeline.brandPackaging as Record<string, unknown>)
      : null;
  const mergedBp =
    diskBp && tlBp
      ? ({ ...diskBp, ...tlBp } as AuditTimelineDocument['brandPackaging'])
      : tlBp || diskBp || undefined;

  const diskRs =
    diskTimeline.renderSettings && typeof diskTimeline.renderSettings === 'object'
      ? (diskTimeline.renderSettings as Record<string, unknown>)
      : null;
  const tlRs =
    timeline.renderSettings && typeof timeline.renderSettings === 'object'
      ? (timeline.renderSettings as Record<string, unknown>)
      : null;
  const mergedRs = diskRs && tlRs ? { ...diskRs, ...tlRs } : tlRs || diskRs || undefined;

  return {
    ...diskTimeline,
    ...timeline,
    audioFile:
      typeof timeline.audioFile === 'string' && timeline.audioFile.trim()
        ? timeline.audioFile
        : diskTimeline.audioFile,
    audioFilename:
      typeof timeline.audioFilename === 'string' && timeline.audioFilename.trim()
        ? timeline.audioFilename
        : diskTimeline.audioFilename,
    ...(mergedBp ? { brandPackaging: mergedBp } : {}),
    ...(mergedRs ? { renderSettings: mergedRs } : {}),
    chapterTitles:
      Array.isArray(timeline.chapterTitles) && timeline.chapterTitles.length > 0
        ? timeline.chapterTitles
        : diskTimeline.chapterTitles,
    scenes:
      Array.isArray(timeline.scenes) && timeline.scenes.length > 0
        ? timeline.scenes
        : diskTimeline.scenes,
    chapterPauseSec:
      timeline.chapterPauseSec !== undefined
        ? timeline.chapterPauseSec
        : diskTimeline.chapterPauseSec,
    introEnabled:
      timeline.introEnabled !== undefined ? timeline.introEnabled : diskTimeline.introEnabled,
    introSec: timeline.introSec !== undefined ? timeline.introSec : diskTimeline.introSec,
    introDurationSec:
      timeline.introDurationSec !== undefined
        ? timeline.introDurationSec
        : diskTimeline.introDurationSec,
    outroEnabled:
      timeline.outroEnabled !== undefined ? timeline.outroEnabled : diskTimeline.outroEnabled,
    outroSec: timeline.outroSec !== undefined ? timeline.outroSec : diskTimeline.outroSec,
    outroDurationSec:
      timeline.outroDurationSec !== undefined
        ? timeline.outroDurationSec
        : diskTimeline.outroDurationSec,
  };
}

function findProjectSourceNarrationAudio(
  projectDir: string,
  timeline?: AuditTimelineDocument | null
): { relPath: string; absPath: string } | null {
  const candidates: string[] = [];
  const pushCand = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const clean = raw.trim();
    if (!clean || clean.includes('\0') || /^https?:/i.test(clean)) return;
    if (!candidates.includes(clean)) candidates.push(clean);
  };

  pushCand(timeline?.audioFile);
  pushCand(timeline?.audioFilename);
  pushCand((timeline as Record<string, unknown> | null | undefined)?.sourceAudioFile);
  for (const fallback of [
    'input.mp3',
    'input.wav',
    'input.m4a',
    'input.flac',
    'input.aac',
    'input.ogg',
    'narration.mp3',
    'narration.wav',
    'narration.m4a',
    'audio/input.mp3',
    'audio/input.wav',
    'audio/input.m4a',
  ]) {
    pushCand(fallback);
  }

  for (const rel of candidates) {
    const abs = resolveInsideDir(projectDir, rel);
    if (!abs) continue;
    try {
      const st = fs.statSync(abs);
      if (st.isFile() && st.size > 0) {
        return { relPath: rel, absPath: abs };
      }
    } catch {
      // ignore unreadable file
    }
  }

  // Fallback: single non-music/non-sfx root audio file if narration has a custom filename
  try {
    const rootEntries = fs.readdirSync(projectDir, { withFileTypes: true });
    const audioExts = new Set(['.mp3', '.wav', '.m4a', '.flac', '.aac', '.ogg']);
    const rootAudio = rootEntries
      .filter((e) => {
        if (!e.isFile()) return false;
        const ext = path.extname(e.name).toLowerCase();
        if (!audioExts.has(ext)) return false;
        if (/(?:bgm|music|müzik|muzik|sfx|ambience|preview)/i.test(e.name)) return false;
        return true;
      })
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
    for (const rel of rootAudio) {
      const abs = resolveInsideDir(projectDir, rel);
      if (!abs) continue;
      const st = fs.statSync(abs);
      if (st.isFile() && st.size > 0) {
        return { relPath: rel, absPath: abs };
      }
    }
  } catch {
    // ignore unreadable directory
  }
  return null;
}

/**
 * v4.7.3: Computes the exact expected added pause/packaging duration matching `render-engine/render_v2.py`:
 *   expected_total_frames = intro_frames + orig_doc_frames + total_chapter_pause_frames + outro_frames
 * (Crossfade transitions telescope with 0.0000s net duration delta.)
 */
export async function computeExpectedPauseBudget(params: {
  projectDir?: string;
  timeline?: AuditTimelineDocument | null;
}): Promise<ExpectedPauseBudget> {
  const projectDir = params.projectDir;
  const timeline = mergeTimelineWithDiskFallback(projectDir, params.timeline);

  if (!timeline || typeof timeline !== 'object') {
    return {
      expectedIntroPauseSec: 0,
      expectedChapterPauseSec: 0,
      expectedOutroPauseSec: 0,
      perChapterPauseSec: 0,
      expectedPauseCount: 0,
      expectedPauseTotalSec: 0,
    };
  }

  const rs =
    timeline.renderSettings && typeof timeline.renderSettings === 'object'
      ? (timeline.renderSettings as Record<string, unknown>)
      : {};
  const rawFps = firstPositiveNumber(rs.fps);
  const safeFps = rawFps && rawFps >= 10 && rawFps <= 120 ? Math.round(rawFps) : 30;

  let bp: Record<string, unknown> | null =
    timeline.brandPackaging && typeof timeline.brandPackaging === 'object'
      ? (timeline.brandPackaging as Record<string, unknown>)
      : null;

  // Fallback to project-local brand_config.json / render_config.json only when timeline.brandPackaging is absent
  if (!bp && projectDir) {
    bp =
      readJsonFileQuiet(resolveInsideDir(projectDir, 'brand_config.json')) ||
      readJsonFileQuiet(resolveInsideDir(projectDir, 'render_config.json'));
  }

  const resolveOptionalBrandVideo = (rawVideoPath: unknown): string | null => {
    if (typeof rawVideoPath !== 'string' || !rawVideoPath.trim() || rawVideoPath.includes('\0')) {
      return null;
    }
    const clean = rawVideoPath.trim();
    if (projectDir) {
      const inside = resolveInsideDir(projectDir, clean);
      if (inside && fs.existsSync(inside)) return inside;
    }
    if (path.isAbsolute(clean) && fs.existsSync(clean)) {
      try {
        if (fs.statSync(clean).isFile()) return clean;
      } catch {
        // ignore
      }
    }
    return null;
  };

  // 1) Intro pause duration (mirrors render_v2.py lines 9007–9027 & 9045)
  const introEnabled =
    bp?.introEnabled === true ||
    (bp?.introEnabled === undefined && (timeline.introEnabled === true || rs.introEnabled === true));
  let expectedIntroPauseSec = 0;
  if (introEnabled) {
    let reqIntroSec =
      firstPositiveNumber(
        bp?.introSec,
        bp?.introDurationSec,
        timeline.introSec,
        timeline.introDurationSec,
        rs.introSec,
        rs.introDurationSec
      ) ?? 0;
    if (reqIntroSec <= 0.1) {
      const introAbs = resolveOptionalBrandVideo(bp?.introVideoPath);
      if (introAbs) {
        reqIntroSec = (await probeSingleMediaDurationSec(introAbs, 'video')) ?? 0;
      }
    }
    if (reqIntroSec > 0.1) {
      const introFrames = Math.max(1, Math.round(Math.max(0.5, reqIntroSec) * safeFps));
      expectedIntroPauseSec = Number((introFrames / safeFps).toFixed(3));
    }
  }

  // 2) Outro duration (mirrors render_v2.py lines 9028–9046)
  const outroEnabled =
    bp?.outroEnabled === true ||
    (bp?.outroEnabled === undefined && (timeline.outroEnabled === true || rs.outroEnabled === true));
  let expectedOutroPauseSec = 0;
  if (outroEnabled) {
    let reqOutroSec =
      firstPositiveNumber(
        bp?.outroSec,
        bp?.outroDurationSec,
        timeline.outroSec,
        timeline.outroDurationSec,
        rs.outroSec,
        rs.outroDurationSec
      ) ?? 0;
    if (reqOutroSec <= 0.1) {
      const outroAbs = resolveOptionalBrandVideo(bp?.outroVideoPath);
      if (outroAbs) {
        reqOutroSec = (await probeSingleMediaDurationSec(outroAbs, 'video')) ?? 0;
      }
    }
    if (reqOutroSec > 0.1) {
      const outroFrames = Math.max(1, Math.round(Math.max(0.5, reqOutroSec) * safeFps));
      expectedOutroPauseSec = Number((outroFrames / safeFps).toFixed(3));
    }
  }

  // 3) Chapter 2+ breathing pauses (mirrors render_v2.py lines 3111–3271 & 9055–9070)
  const rawChapterPause =
    firstFiniteNumber(bp?.chapterPauseSec, timeline.chapterPauseSec, rs.chapterPauseSec) ?? 0;
  const clampedChapterPause = Math.max(0, Math.min(RENDER_V2_CHAPTER_PAUSE_MAX_SEC, rawChapterPause));
  const pauseFrames = clampedChapterPause >= 0.05 ? Math.round(clampedChapterPause * safeFps) : 0;
  const perChapterPauseSec = Number((pauseFrames / safeFps).toFixed(3));

  let expectedPauseCount = 0;
  const scenes = Array.isArray(timeline.scenes) ? timeline.scenes : [];
  const rawChapters = Array.isArray(timeline.chapterTitles) ? timeline.chapterTitles : [];

  if (pauseFrames > 0) {
    if (rawChapters.length > 0) {
      const validCh: Array<{ startSec: number; title: string }> = [];
      for (const ch of rawChapters) {
        if (!ch || typeof ch !== 'object') continue;
        const title = String(ch.title || ch.label || '').trim();
        if (!title) continue;
        const rawStart = firstFiniteNumber(ch.startSec, ch.start, ch.timeSec) ?? 0;
        validCh.push({ startSec: Math.max(0, rawStart), title });
      }
      validCh.sort((a, b) => a.startSec - b.startSec);

      // Chapter 1 (index 0) is strictly excluded; count eligible Chapter 2+ entries (startSec > 1.0s)
      const eligibleTwoPlus = validCh.slice(1).filter((ch) => ch.startSec > 1.0);
      expectedPauseCount =
        scenes.length > 1
          ? Math.min(eligibleTwoPlus.length, scenes.length - 1)
          : eligibleTwoPlus.length;
    } else if (scenes.length > 1) {
      let cumSec = 0;
      let prevKey = '';
      for (let i = 0; i < scenes.length; i += 1) {
        const sc = scenes[i];
        const explicitKey = String(sc?.chapterTitle || sc?.chapter || '').trim();
        const explicitFlag =
          typeof sc?.is_chapter_start === 'boolean'
            ? sc.is_chapter_start
            : typeof sc?.isChapterStart === 'boolean'
              ? sc.isChapterStart
              : null;
        const isStart =
          i > 0 &&
          (explicitFlag !== null
            ? explicitFlag
            : Boolean(explicitKey && explicitKey !== prevKey));
        if (isStart && cumSec > 1.0) {
          expectedPauseCount += 1;
        }
        if (explicitKey) prevKey = explicitKey;
        const dur = firstFiniteNumber(sc?.durationSec) ?? 0.1;
        cumSec += Math.max(0.1, dur);
      }
    }
  }

  const expectedChapterPauseSec = Number((expectedPauseCount * perChapterPauseSec).toFixed(3));
  const expectedPauseTotalSec = Number(
    (expectedIntroPauseSec + expectedChapterPauseSec + expectedOutroPauseSec).toFixed(3)
  );

  return {
    expectedIntroPauseSec,
    expectedChapterPauseSec,
    expectedOutroPauseSec,
    perChapterPauseSec,
    expectedPauseCount,
    expectedPauseTotalSec,
  };
}

const TRANSITION_BLACK_BOUNDARY_TOLERANCE_SEC = 2.2;
const CHAPTER_BLACK_BOUNDARY_TOLERANCE_SEC = 3.5;
const SEVERE_MIDCLIP_BLACKOUT_MIN_SEC = 1.0;

/**
 * v4.7.6 + v5.2.4: Scales ffmpeg blackdetect/dead-frame timeout dynamically by video duration (300s..600s)
 * so 30–60 minute 1080p documentaries never abort mid-scan under CPU load.
 */
export function computeBlackdetectTimeoutMs(totalDurSec: number): number {
  const safeDur = Number.isFinite(totalDurSec) && totalDurSec > 0 ? totalDurSec : 0;
  return Math.max(300_000, Math.min(600_000, Math.round(safeDur * 250)));
}

function formatMmSs(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * v4.7.5 + v4.7.6: Computes all scene & intro/outro transition boundary timestamps in Final MP4
 * global coordinates by combining `timeline.json` scene durations with intro placement
 * (`start` vs `after_hook`) and Chapter 2+ breathing pauses.
 */
export function computeRenderedTransitionBoundaries(params: {
  timeline?: AuditTimelineDocument | null;
  pauseBudget?: ExpectedPauseBudget | null;
}): RenderedOutputMp4TransitionBoundary[] {
  const timeline = params.timeline;
  const scenes = Array.isArray(timeline?.scenes) ? timeline.scenes : [];
  const n = scenes.length;
  if (n === 0) return [];

  const origDurs: number[] = [];
  const origBounds: number[] = [0];
  for (let i = 0; i < n; i += 1) {
    const sc = scenes[i];
    let dur = firstPositiveNumber(sc?.durationSec);
    if (dur === null) {
      const s = firstFiniteNumber(sc?.startSec);
      const e = firstFiniteNumber(sc?.endSec);
      if (s !== null && e !== null && e > s) {
        dur = e - s;
      }
    }
    const safeDur = Math.max(0.1, dur ?? 0.1);
    origDurs.push(safeDur);
    origBounds.push(origBounds[i] + safeDur);
  }

  const pauseBudget = params.pauseBudget;
  const introSec = Math.max(0, pauseBudget?.expectedIntroPauseSec ?? 0);
  const outroSec = Math.max(0, pauseBudget?.expectedOutroPauseSec ?? 0);
  const perChapterPauseSec = Math.max(0, pauseBudget?.perChapterPauseSec ?? 0);

  // Identify Chapter 2+ boundary scene indices (mirrors render_v2.py; tagged even when pause=0 for ±3.5s tolerance)
  const chapterBoundaryIndices = new Set<number>();
  if (n > 1) {
    const rawChapters = Array.isArray(timeline?.chapterTitles) ? timeline.chapterTitles : [];
    if (rawChapters.length > 0) {
      const validCh: Array<{ startSec: number; title: string }> = [];
      for (const ch of rawChapters) {
        if (!ch || typeof ch !== 'object') continue;
        const title = String(ch.title || ch.label || '').trim();
        if (!title) continue;
        const rawStart = firstFiniteNumber(ch.startSec, ch.start, ch.timeSec) ?? 0;
        validCh.push({ startSec: Math.max(0, rawStart), title });
      }
      validCh.sort((a, b) => a.startSec - b.startSec);

      for (let cIdx = 1; cIdx < validCh.length; cIdx += 1) {
        const chStart = validCh[cIdx].startSec;
        let targetIdx = -1;
        for (let k = 0; k < n; k += 1) {
          const sStart = origBounds[k];
          const sEnd = origBounds[k + 1];
          if (sStart - 0.05 <= chStart && chStart < sEnd) {
            if (k + 1 < n && sEnd - chStart <= 1.0 && chStart - sStart > 2.0) {
              targetIdx = k + 1;
            } else {
              targetIdx = k;
            }
            break;
          }
        }
        if (targetIdx < 0) {
          let bestK = 0;
          let bestDist = Infinity;
          for (let k = 0; k < n; k += 1) {
            const d = Math.abs(origBounds[k] - chStart);
            if (d < bestDist) {
              bestDist = d;
              bestK = k;
            }
          }
          targetIdx = bestK;
        }
        if (targetIdx > 0 && origBounds[targetIdx] > 1.0) {
          chapterBoundaryIndices.add(targetIdx);
        }
      }
    } else {
      let prevKey = '';
      for (let i = 0; i < n; i += 1) {
        const sc = scenes[i];
        const explicitKey = String(sc?.chapterTitle || sc?.chapter || '').trim();
        const explicitFlag =
          typeof sc?.is_chapter_start === 'boolean'
            ? sc.is_chapter_start
            : typeof sc?.isChapterStart === 'boolean'
              ? sc.isChapterStart
              : null;
        const isStart =
          i > 0 &&
          (explicitFlag !== null
            ? explicitFlag
            : Boolean(explicitKey && explicitKey !== prevKey));
        if (isStart && origBounds[i] > 1.0) {
          chapterBoundaryIndices.add(i);
        }
        if (explicitKey) prevKey = explicitKey;
      }
    }
  }

  const docBounds: number[] = [0];
  for (let i = 0; i < n; i += 1) {
    const pauseAdd = perChapterPauseSec >= 0.05 && chapterBoundaryIndices.has(i) ? perChapterPauseSec : 0;
    docBounds.push(docBounds[i] + origDurs[i] + pauseAdd);
  }

  const bp = timeline?.brandPackaging;
  const rs = (timeline?.renderSettings ?? {}) as Record<string, unknown>;
  const rawPlacement = String(
    bp?.introPlacement ?? (typeof rs.introPlacement === 'string' ? rs.introPlacement : '') ?? ''
  )
    .trim()
    .toLowerCase();
  const effectivePlacement = rawPlacement === 'start' ? 'start' : 'after_hook';
  const useAfterHook = effectivePlacement === 'after_hook' && introSec > 0.05 && n >= 2;

  let hookSceneIndex = -1;
  if (useAfterHook) {
    if (origBounds[1] >= 14.0) {
      hookSceneIndex = 0;
    } else {
      let picked = -1;
      for (let k = 0; k < n - 1; k += 1) {
        if (origBounds[k + 1] >= 14.0 && origBounds[k + 1] <= 35.0) {
          picked = k;
          break;
        }
      }
      if (picked >= 0) {
        hookSceneIndex = picked;
      } else {
        let bestK = 0;
        let bestDiff = Infinity;
        for (let k = 0; k < n - 1; k += 1) {
          const diff = Math.abs(origBounds[k + 1] - 20.0);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestK = k;
          }
        }
        hookSceneIndex = bestK;
      }
    }
  }

  const round2 = (v: number) => Number(v.toFixed(2));
  const boundaries: RenderedOutputMp4TransitionBoundary[] = [];

  if (introSec > 0.05 && !useAfterHook) {
    boundaries.push({
      timeSec: round2(introSec),
      label: 'Intro→#1',
      toSceneNum: 1,
      isIntroBoundary: true,
    });
    for (let i = 0; i < n - 1; i += 1) {
      boundaries.push({
        timeSec: round2(introSec + docBounds[i + 1]),
        label: `#${i + 1}→#${i + 2}`,
        fromSceneNum: i + 1,
        toSceneNum: i + 2,
        ...(chapterBoundaryIndices.has(i + 1) ? { isChapterBoundary: true } : {}),
      });
    }
  } else if (introSec > 0.05 && useAfterHook) {
    for (let i = 0; i < n - 1; i += 1) {
      if (i < hookSceneIndex) {
        boundaries.push({
          timeSec: round2(docBounds[i + 1]),
          label: `#${i + 1}→#${i + 2}`,
          fromSceneNum: i + 1,
          toSceneNum: i + 2,
          ...(chapterBoundaryIndices.has(i + 1) ? { isChapterBoundary: true } : {}),
        });
      } else if (i === hookSceneIndex) {
        boundaries.push({
          timeSec: round2(docBounds[i + 1]),
          label: `#${i + 1}→Intro`,
          fromSceneNum: i + 1,
          isIntroBoundary: true,
        });
        boundaries.push({
          timeSec: round2(docBounds[i + 1] + introSec),
          label: `Intro→#${i + 2}`,
          toSceneNum: i + 2,
          isIntroBoundary: true,
          ...(chapterBoundaryIndices.has(i + 1) ? { isChapterBoundary: true } : {}),
        });
      } else {
        boundaries.push({
          timeSec: round2(introSec + docBounds[i + 1]),
          label: `#${i + 1}→#${i + 2}`,
          fromSceneNum: i + 1,
          toSceneNum: i + 2,
          ...(chapterBoundaryIndices.has(i + 1) ? { isChapterBoundary: true } : {}),
        });
      }
    }
  } else {
    for (let i = 0; i < n - 1; i += 1) {
      boundaries.push({
        timeSec: round2(docBounds[i + 1]),
        label: `#${i + 1}→#${i + 2}`,
        fromSceneNum: i + 1,
        toSceneNum: i + 2,
        ...(chapterBoundaryIndices.has(i + 1) ? { isChapterBoundary: true } : {}),
      });
    }
  }

  if (outroSec > 0.05) {
    boundaries.push({
      timeSec: round2(introSec + docBounds[n]),
      label: `#${n}→Outro`,
      fromSceneNum: n,
      isIntroBoundary: true,
    });
  }

  return boundaries;
}

/**
 * v4.9.9: Identifies dark-brown / ultra-low-variance flat dead frames in a final rendered MP4
 * (e.g. solid #261c14 / #33251a brown dead sections that `blackdetect` misses because YAVG > 16,
 * while safely ignoring bright synthetic color bars and detailed night/torch documentary frames).
 */
export function isRenderedMp4DarkFlatDeadFrame(sample: {
  yavg: number;
  ylow: number;
  yhigh: number;
  ymin: number;
  ymax: number;
}): boolean {
  const spread1090 = Math.max(0, sample.yhigh - sample.ylow);
  const spreadFull = Math.max(0, sample.ymax - sample.ymin);
  return sample.yavg <= 62.0 && spread1090 <= 10.0 && spreadFull <= 24.0;
}

function collectFlatDeadSegmentsFromSignalStats(
  samples: SignalStatsFrameSample[],
  sampleStepSec: number,
  totalDurSec: number,
  existingBlackSegments: RenderedOutputMp4BlackSegment[],
  minDeadRunSec = 1.0
): RenderedOutputMp4BlackSegment[] {
  const found: RenderedOutputMp4BlackSegment[] = [];
  let runStartIdx = -1;

  for (let i = 0; i <= samples.length; i++) {
    const isDarkFlat =
      i < samples.length && isRenderedMp4DarkFlatDeadFrame(samples[i]);
    if (isDarkFlat && runStartIdx === -1) {
      runStartIdx = i;
    } else if (!isDarkFlat && runStartIdx !== -1) {
      const runEndIdx = i - 1;
      const count = runEndIdx - runStartIdx + 1;
      const startSec = Number(samples[runStartIdx].t.toFixed(2));
      const endSec = Number((samples[runEndIdx].t + sampleStepSec).toFixed(2));
      const durationSec = Number(Math.max(0, endSec - startSec).toFixed(2));

      const isIntroEdge = startSec < 1.5;
      const isOutroEdge = totalDurSec > 3.0 && endSec > totalDurSec - 1.5;

      if (!isIntroEdge && !isOutroEdge && durationSec >= minDeadRunSec) {
        let sumY = 0;
        for (let k = runStartIdx; k <= runEndIdx; k++) sumY += samples[k].yavg;
        const meanYavg = Number((sumY / Math.max(1, count)).toFixed(1));
        const overlapsExistingPureBlack =
          meanYavg < 22 &&
          existingBlackSegments.some(
            (b) => startSec <= b.endSec + 0.5 && endSec >= b.startSec - 0.5
          );
        if (!overlapsExistingPureBlack) {
          found.push({
            startSec,
            endSec,
            durationSec,
            kind: 'flat_dead_frame',
            timecodeMmSs: formatMmSs(startSec),
            meanYavg,
          });
        }
      }
      runStartIdx = -1;
    }
  }
  return found;
}

/**
 * v5.2.6: Stage-1 `blackdetect` stderr parser + Stage-2 `signalstats` dark-infographic verifier.
 * Prevents false "geçiş kararması / uzun kopukluk" alarms on live dark-background infographics
 * containing crisp bright text/graphics while keeping 100% detection on genuine dead black frames.
 */
export interface BlackdetectCandidateInterval {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface FrameSignalStatsSummary {
  ymax: number;
  yavg: number;
  ymin: number;
  yhigh: number;
  ylow: number;
  satmax: number;
  frameCount: number;
}

export const BLACKDETECT_STAGE1_VF =
  'scale=160:90:flags=fast_bilinear,blackdetect=d=0.12:pix_th=0.06:pic_th=0.99';

export function parseBlackdetectStderr(stderrText: string): BlackdetectCandidateInterval[] {
  const out: BlackdetectCandidateInterval[] = [];
  const blackRegex =
    /black_start:(\d+(?:\.\d+)?)\s+black_end:(\d+(?:\.\d+)?)\s+black_duration:(\d+(?:\.\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = blackRegex.exec(String(stderrText || ''))) !== null) {
    out.push({
      startSec: Number(parseFloat(m[1]).toFixed(2)),
      endSec: Number(parseFloat(m[2]).toFixed(2)),
      durationSec: Number(parseFloat(m[3]).toFixed(2)),
    });
  }
  return out;
}

export function parseFrameSignalStatsSummary(stderrText: string): FrameSignalStatsSummary | null {
  const frames: Array<Record<string, number>> = [];
  let cur: Record<string, number> | null = null;
  const flush = () => {
    if (
      cur &&
      (typeof cur.YMAX === 'number' || typeof cur.YAVG === 'number' || typeof cur.SATMAX === 'number')
    ) {
      frames.push(cur);
    }
    cur = null;
  };
  for (const line of String(stderrText || '').split(/\r?\n/)) {
    if (/frame:\d+|pts_time:/i.test(line)) {
      flush();
      cur = {};
      continue;
    }
    const kv = line.match(
      /lavfi\.signalstats\.(YAVG|YMIN|YMAX|YLOW|YHIGH|SATMAX)=([0-9]+(?:\.[0-9]+)?)/
    );
    if (kv) {
      if (!cur) cur = {};
      cur[kv[1]] = Number.parseFloat(kv[2]);
    }
  }
  flush();
  if (frames.length === 0) return null;

  let peakYmax = 0;
  let peakYhigh = 0;
  let peakSatmax = 0;
  let minYmin = Number.POSITIVE_INFINITY;
  let minYlow = Number.POSITIVE_INFINITY;
  let sumYavg = 0;
  let yavgCount = 0;

  for (const f of frames) {
    const yavg = typeof f.YAVG === 'number' ? f.YAVG : (f.YMAX ?? 0);
    const ylow = typeof f.YLOW === 'number' ? f.YLOW : yavg;
    const yhigh = typeof f.YHIGH === 'number' ? f.YHIGH : yavg;
    const ymin = typeof f.YMIN === 'number' ? f.YMIN : ylow;
    const ymax = typeof f.YMAX === 'number' ? f.YMAX : yhigh;
    const satmax = typeof f.SATMAX === 'number' ? f.SATMAX : 0;

    if (ymax > peakYmax) peakYmax = ymax;
    if (yhigh > peakYhigh) peakYhigh = yhigh;
    if (satmax > peakSatmax) peakSatmax = satmax;
    if (ymin < minYmin) minYmin = ymin;
    if (ylow < minYlow) minYlow = ylow;
    sumYavg += yavg;
    yavgCount += 1;
  }

  return {
    ymax: Number(peakYmax.toFixed(2)),
    yavg: Number((sumYavg / Math.max(1, yavgCount)).toFixed(2)),
    ymin: Number((Number.isFinite(minYmin) ? minYmin : 0).toFixed(2)),
    yhigh: Number(peakYhigh.toFixed(2)),
    ylow: Number((Number.isFinite(minYlow) ? minYlow : 0).toFixed(2)),
    satmax: Number(peakSatmax.toFixed(2)),
    frameCount: frames.length,
  };
}

/**
 * Decides whether a Stage-2 `signalstats` frame summary represents a live dark-background
 * scene/infographic (crisp bright text/graphics/accent color) rather than genuine dead black.
 * Returns `false` when `stats` is null so verification failures safely preserve real black alarms.
 */
export function isDarkLiveInfographicFrame(stats: FrameSignalStatsSummary | null): boolean {
  if (!stats || stats.frameCount <= 0) return false;
  const fullSpread = Math.max(0, stats.ymax - stats.ymin);
  if (stats.ymax >= 48) return true;
  if (fullSpread >= 32 && stats.ymax >= 36) return true;
  if (stats.satmax >= 40 && stats.ymax >= 32) return true;
  return false;
}

export function computeBlackCandidateProbeTimestamps(
  startSec: number,
  endSec: number,
  totalDurSec: number
): number[] {
  const safeMax = totalDurSec > 0.1 ? Math.max(0, totalDurSec - 0.05) : Math.max(0, endSec);
  const clamp = (t: number) => Number(Math.max(0, Math.min(safeMax, t)).toFixed(3));
  const dur = Math.max(0, endSec - startSec);
  const mid = clamp((startSec + endSec) / 2);
  if (dur < 0.5) {
    return [mid];
  }
  const raw = [mid, clamp(startSec + dur * 0.2), clamp(endSec - dur * 0.2)];
  const dedup: number[] = [];
  for (const ts of raw) {
    if (!dedup.some((existing) => Math.abs(existing - ts) < 0.02)) {
      dedup.push(ts);
    }
  }
  return dedup;
}

export async function verifyBlackCandidateWithSignalStats(params: {
  targetPath: string;
  ffmpegBin?: string;
  startSec: number;
  endSec: number;
  totalDurSec: number;
  timeoutMs?: number;
  runner?: (
    cmd: string,
    args: string[],
    timeoutMs: number
  ) => Promise<{ code: number | null; stdout: Buffer; stderr: string }>;
}): Promise<{
  isLiveDarkInfographic: boolean;
  stats: FrameSignalStatsSummary | null;
  sampledTimestampsSec: number[];
  verificationFailed: boolean;
}> {
  const sampledTimestampsSec = computeBlackCandidateProbeTimestamps(
    params.startSec,
    params.endSec,
    params.totalDurSec
  );
  const run = params.runner ?? spawnCollectBuffer;
  const bin = params.ffmpegBin || resolveFfmpegBinary();
  const timeoutMs = params.timeoutMs ?? 15_000;

  let liveCount = 0;
  let validCount = 0;
  let bestStats: FrameSignalStatsSummary | null = null;
  let midIsLive: boolean | null = null;

  for (let i = 0; i < sampledTimestampsSec.length; i++) {
    const ts = sampledTimestampsSec[i];
    try {
      const res = await run(
        bin,
        [
          '-nostdin',
          '-hide_banner',
          '-nostats',
          '-ss',
          ts.toFixed(3),
          '-i',
          params.targetPath,
          '-frames:v',
          '1',
          '-vf',
          'signalstats,metadata=mode=print',
          '-an',
          '-f',
          'null',
          '-',
        ],
        timeoutMs
      );
      if (res.code !== 0) continue;
      const summary = parseFrameSignalStatsSummary(res.stderr);
      if (!summary) continue;
      validCount += 1;
      if (!bestStats || summary.ymax > bestStats.ymax) {
        bestStats = summary;
      }
      const isLive = isDarkLiveInfographicFrame(summary);
      if (i === 0) midIsLive = isLive;
      if (isLive) liveCount += 1;
    } catch {
      // Safe fallback: treat individual probe error as unverifiable
    }
  }

  if (validCount === 0) {
    return {
      isLiveDarkInfographic: false,
      stats: null,
      sampledTimestampsSec,
      verificationFailed: true,
    };
  }

  // Midpoint is live (or >= 2 of 3 samples are live on longer intervals) => live dark infographic
  const isLiveDarkInfographic =
    midIsLive === true || (validCount >= 2 && liveCount >= Math.ceil(validCount * 0.6));

  return {
    isLiveDarkInfographic,
    stats: bestStats,
    sampledTimestampsSec,
    verificationFailed: false,
  };
}

/**
 * v4.4-C + v4.7.3 + v4.7.5 + v4.7.6 + v4.9.9 + v5.2.6: 0-Quota Broadcast, Sync, Pause-Budget,
 * 2-Stage Transition-Boundary Black Dip (`blackdetect pix_th=0.06:pic_th=0.99` + native-res `signalstats`
 * dark-infographic verification) & Flat Dark-Brown Dead-Frame Inspector for the rendered `.mp4`.
 * Never throws if MP4 or ffmpeg/ffprobe is missing — returns `status: 'skipped'`.
 */
export async function auditRenderedOutputMp4(params: {
  projectDir?: string;
  mp4Path?: string;
  timeline?: AuditTimelineDocument;
  probeRunner?: (
    cmd: string,
    args: string[],
    timeoutMs: number
  ) => Promise<{ code: number | null; stdout: Buffer; stderr: string }>;
  loudnessRunner?: (
    cmd: string,
    args: string[],
    timeoutMs: number
  ) => Promise<{ code: number | null; stdout: Buffer; stderr: string }>;
  blackdetectRunner?: (
    cmd: string,
    args: string[],
    timeoutMs: number
  ) => Promise<{ code: number | null; stdout: Buffer; stderr: string }>;
  blackVerifyRunner?: (
    cmd: string,
    args: string[],
    timeoutMs: number
  ) => Promise<{ code: number | null; stdout: Buffer; stderr: string }>;
  deadFrameRunner?: (
    cmd: string,
    args: string[],
    timeoutMs: number
  ) => Promise<{ code: number | null; stdout: Buffer; stderr: string }>;
}): Promise<RenderedOutputMp4Audit> {
  let targetPath: string | null = null;
  if (params.mp4Path) {
    if (params.projectDir) {
      const resolved = resolveInsideDir(params.projectDir, params.mp4Path);
      targetPath = resolved && fs.existsSync(resolved) ? resolved : null;
    } else {
      const abs = path.resolve(params.mp4Path);
      targetPath = fs.existsSync(abs) ? abs : null;
    }
  } else if (params.projectDir) {
    targetPath = findLatestOutputMp4(params.projectDir);
  }

  if (!targetPath) {
    return {
      status: 'skipped',
      reason: 'Henüz render edilmiş final .mp4 dosyası bulunamadı.',
      checks: [],
      summaryTr: 'Final MP4 henüz oluşturulmamış (0 kota atlandı).',
    };
  }

  const stat = await fsp.stat(targetPath).catch(() => null);
  if (!stat || !stat.isFile() || stat.size === 0) {
    return {
      status: 'skipped',
      reason: 'Final .mp4 dosyası boş veya okunamıyor.',
      filePath: targetPath,
      fileName: path.basename(targetPath),
      checks: [],
      summaryTr: 'Final MP4 okunamadı (atlandı).',
    };
  }

  // 1) ffprobe: video/audio stream durations & A/V sync drift (v5.2.4: Windows binary resolver + 60s timeout + honest diagnostics)
  const ffprobeBin = resolveFfprobeBinary();
  const ffmpegBin = resolveFfmpegBinary();
  const runProbe = params.probeRunner ?? spawnCollectBuffer;
  const probeRes = await runProbe(
    ffprobeBin,
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,duration',
      '-show_entries',
      'format=duration',
      '-of',
      'json',
      targetPath,
    ],
    60_000
  );

  if (probeRes.code !== 0) {
    const stderrSummary = String(probeRes.stderr || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);
    const codeLabel = probeRes.code === null ? 'null' : String(probeRes.code);
    console.warn(
      `[auditRenderedOutputMp4] ffprobe failed (bin=${ffprobeBin}, code=${codeLabel}, file=${targetPath}): ${stderrSummary || '(stderr boş)'}`
    );
    const diagTail = stderrSummary
      ? `code=${codeLabel} · ${stderrSummary}`
      : `code=${codeLabel} · bin=${ffprobeBin}`;
    return {
      status: 'skipped',
      reason: `ffprobe başarısız oldu (${diagTail}).`,
      filePath: targetPath,
      fileName: path.basename(targetPath),
      fileSizeBytes: stat.size,
      checks: [],
      summaryTr: `Final MP4 ffprobe hatası (${diagTail}).`,
    };
  }

  let videoDurationSec: number | undefined;
  let audioDurationSec: number | undefined;
  let formatDurationSec: number | undefined;
  try {
    const parsed = JSON.parse(probeRes.stdout.toString('utf8')) as {
      streams?: Array<{ codec_type?: string; duration?: string | number }>;
      format?: { duration?: string | number };
    };
    const fmtDur = Number(parsed?.format?.duration);
    if (Number.isFinite(fmtDur) && fmtDur > 0) formatDurationSec = fmtDur;
    for (const s of parsed?.streams || []) {
      const d = Number(s?.duration);
      if (s?.codec_type === 'video' && Number.isFinite(d) && d > 0) {
        videoDurationSec = d;
      } else if (s?.codec_type === 'audio' && Number.isFinite(d) && d > 0) {
        audioDurationSec = d;
      }
    }
  } catch {
    return {
      status: 'skipped',
      reason: 'ffprobe JSON çıktısı çözümlenemedi.',
      filePath: targetPath,
      fileName: path.basename(targetPath),
      fileSizeBytes: stat.size,
      checks: [],
      summaryTr: 'MP4 akış bilgisi okunamadı (atlandı).',
    };
  }

  const totalDurSec = videoDurationSec ?? formatDurationSec ?? audioDurationSec ?? 0;
  const avDriftSec =
    typeof videoDurationSec === 'number' && typeof audioDurationSec === 'number'
      ? Number(Math.abs(videoDurationSec - audioDurationSec).toFixed(4))
      : undefined;

  const checks: RenderedOutputMp4CheckItem[] = [];

  if (typeof avDriftSec === 'number') {
    const driftStatus: 'ok' | 'warn' | 'fail' =
      avDriftSec <= 0.05 ? 'ok' : avDriftSec <= 0.15 ? 'warn' : 'fail';
    checks.push({
      id: 'av_sync',
      labelTr: 'Ses-Video Senkron (A/V Drift)',
      status: driftStatus,
      detailTr:
        driftStatus === 'ok'
          ? `0-drift uyumlu (${avDriftSec.toFixed(3)}s <= 0.05s)`
          : `Ses-video farkı: ${avDriftSec.toFixed(3)}s (hedef <= 0.05s)`,
    });
  } else {
    checks.push({
      id: 'av_sync',
      labelTr: 'Ses-Video Senkron (A/V Drift)',
      status: 'skipped',
      detailTr: 'Video veya ses akışı tekil; A/V kayması ölçülemedi.',
    });
  }

  // 2) ffmpeg: ebur128 (LUFS + True Peak) if audio exists
  let integratedLufs: number | null = null;
  let truePeakDbtp: number | null = null;
  if (typeof audioDurationSec === 'number' && audioDurationSec > 0.05) {
    const loudTimeoutMs = Math.max(300_000, Math.min(600_000, Math.round((totalDurSec || 0) * 180)));
    const runLoudness = params.loudnessRunner ?? spawnCollectBuffer;
    const loudRes = await runLoudness(
      ffmpegBin,
      [
        '-nostdin',
        '-hide_banner',
        '-nostats',
        '-i',
        targetPath,
        '-map',
        '0:a:0',
        '-af',
        'ebur128=peak=true',
        '-f',
        'null',
        '-',
      ],
      loudTimeoutMs
    );
    if (loudRes.code === 0) {
      const stderrText = String(loudRes.stderr || '');
      const summaryIdx = stderrText.lastIndexOf('Summary:');
      const searchBlock = summaryIdx >= 0 ? stderrText.slice(summaryIdx) : stderrText;
      const iMatch = searchBlock.match(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/i);
      const peakMatch = searchBlock.match(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/i);
      if (iMatch) integratedLufs = Number(parseFloat(iMatch[1]).toFixed(2));
      if (peakMatch) truePeakDbtp = Number(parseFloat(peakMatch[1]).toFixed(2));
    }
  }

  if (integratedLufs !== null) {
    const lufsDelta = Math.abs(integratedLufs - -14.0);
    const lufsStatus: 'ok' | 'warn' | 'fail' =
      lufsDelta <= 1.5 ? 'ok' : lufsDelta <= 3.0 ? 'warn' : 'fail';
    checks.push({
      id: 'loudness_lufs',
      labelTr: 'Broadcast Ses Yüksekliği (-14 LUFS)',
      status: lufsStatus,
      detailTr: `${integratedLufs.toFixed(1)} LUFS (hedef: -14.0 ± 1.5 LUFS)`,
    });
  } else {
    checks.push({
      id: 'loudness_lufs',
      labelTr: 'Broadcast Ses Yüksekliği (-14 LUFS)',
      status: 'skipped',
      detailTr: 'Ses kanalı ölçülemedi.',
    });
  }

  if (truePeakDbtp !== null) {
    const tpStatus: 'ok' | 'warn' | 'fail' =
      truePeakDbtp <= -1.0 ? 'ok' : truePeakDbtp <= -0.2 ? 'warn' : 'fail';
    checks.push({
      id: 'true_peak',
      labelTr: 'True Peak Sınırı (<= -1.0 dBTP)',
      status: tpStatus,
      detailTr: `${truePeakDbtp.toFixed(1)} dBTP (hedef <= -1.0 dBTP)`,
    });
  } else {
    checks.push({
      id: 'true_peak',
      labelTr: 'True Peak Sınırı (<= -1.0 dBTP)',
      status: 'skipped',
      detailTr: 'True Peak ölçülemedi.',
    });
  }

  // Resolve timeline & pause budget up front (always merging disk timeline.json fallback so
  // partial caller timelines match Final MP4 Ölç / Duraklama OK identically).
  const effectiveTimeline = mergeTimelineWithDiskFallback(params.projectDir, params.timeline);

  let pauseBudget: ExpectedPauseBudget | null = null;
  if (params.projectDir || effectiveTimeline) {
    pauseBudget = await computeExpectedPauseBudget({
      projectDir: params.projectDir || path.dirname(targetPath),
      timeline: effectiveTimeline,
    });
  }

  const transitionBoundariesSec = computeRenderedTransitionBoundaries({
    timeline: effectiveTimeline,
    pauseBudget,
  });

  // 3) v4.7.5 + v4.7.6 + v5.2.6: 2-stage accelerated ffmpeg transition-boundary blackdetect
  //    Stage 1: (-skip_loop_filter all -threads 0 + scale=160:90:flags=fast_bilinear,blackdetect=d=0.12:pix_th=0.06:pic_th=0.99)
  //    Stage 2: Native-resolution `signalstats` check on flagged candidates to dismiss dark-background live infographics
  const blackSegments: RenderedOutputMp4BlackSegment[] = [];
  const transitionBlackDips: RenderedOutputMp4BlackSegment[] = [];
  const severeMidClipBlackouts: RenderedOutputMp4BlackSegment[] = [];
  let dismissedDarkInfographicCount = 0;
  const blackTimeoutMs = computeBlackdetectTimeoutMs(totalDurSec);
  const runBlackdetect = params.blackdetectRunner ?? spawnCollectBuffer;
  const blackRes = await runBlackdetect(
    ffmpegBin,
    [
      '-nostdin',
      '-hide_banner',
      '-nostats',
      '-skip_loop_filter',
      'all',
      '-threads',
      '0',
      '-i',
      targetPath,
      '-vf',
      BLACKDETECT_STAGE1_VF,
      '-an',
      '-f',
      'null',
      '-',
    ],
    blackTimeoutMs
  );
  const blackScanSucceeded = blackRes.code === 0;
  if (blackScanSucceeded) {
    const candidates = parseBlackdetectStderr(String(blackRes.stderr || ''));
    for (const cand of candidates) {
      const { startSec, endSec, durationSec } = cand;
      const isIntroEdge = startSec < 1.5;
      const isOutroEdge = totalDurSec > 3.0 && endSec > totalDurSec - 1.5;
      if (isIntroEdge || isOutroEdge || durationSec < 0.115) {
        continue;
      }

      const midSec = (startSec + endSec) / 2;
      let matchedBoundary: RenderedOutputMp4TransitionBoundary | null = null;
      let matchedDist = Infinity;
      for (const b of transitionBoundariesSec) {
        const dist = Math.abs(midSec - b.timeSec);
        const toleranceSec = b.isChapterBoundary
          ? CHAPTER_BLACK_BOUNDARY_TOLERANCE_SEC
          : TRANSITION_BLACK_BOUNDARY_TOLERANCE_SEC;
        if (dist <= toleranceSec && dist < matchedDist) {
          matchedDist = dist;
          matchedBoundary = b;
        }
      }

      const isFlaggedCandidate =
        Boolean(matchedBoundary) || durationSec >= SEVERE_MIDCLIP_BLACKOUT_MIN_SEC;
      if (!isFlaggedCandidate) {
        // Mid-clip dark scenes (< 1.0s, away from all transition boundaries) are intentionally ignored (0 false positives).
        continue;
      }

      // Stage 2 (v5.2.6): Verify candidate frames via full-resolution ffmpeg `signalstats`
      // so dark-background live infographics (bright text/graphics) never trigger false blackout alarms.
      const verifyRes = await verifyBlackCandidateWithSignalStats({
        targetPath,
        ffmpegBin,
        startSec,
        endSec,
        totalDurSec,
        runner: params.blackVerifyRunner,
      });
      if (verifyRes.isLiveDarkInfographic) {
        dismissedDarkInfographicCount += 1;
        continue;
      }

      if (matchedBoundary) {
        const entry: RenderedOutputMp4BlackSegment = {
          startSec,
          endSec,
          durationSec,
          kind: 'transition_black_dip',
          timecodeMmSs: formatMmSs(startSec),
          boundaryLabel: matchedBoundary.label,
          nearestBoundarySec: matchedBoundary.timeSec,
        };
        transitionBlackDips.push(entry);
        blackSegments.push(entry);
      } else if (durationSec >= SEVERE_MIDCLIP_BLACKOUT_MIN_SEC) {
        const entry: RenderedOutputMp4BlackSegment = {
          startSec,
          endSec,
          durationSec,
          kind: 'severe_midclip_blackout',
          timecodeMmSs: formatMmSs(startSec),
        };
        severeMidClipBlackouts.push(entry);
        blackSegments.push(entry);
      }
    }

    const blackCheckStatus: 'ok' | 'warn' | 'fail' =
      transitionBlackDips.length > 0
        ? 'fail'
        : severeMidClipBlackouts.length > 0
          ? 'warn'
          : 'ok';

    const detailParts: string[] = [];
    if (transitionBlackDips.length > 0) {
      const shownDips = transitionBlackDips
        .slice(0, 6)
        .map((b) => `${b.timecodeMmSs} (${b.boundaryLabel})`)
        .join(', ');
      const extraDips =
        transitionBlackDips.length > 6 ? ` +${transitionBlackDips.length - 6}` : '';
      detailParts.push(
        `${transitionBlackDips.length} geçiş kararması tespit edildi: ${shownDips}${extraDips}.`
      );
    }
    if (severeMidClipBlackouts.length > 0) {
      const shownSev = severeMidClipBlackouts
        .slice(0, 4)
        .map((b) => `${b.timecodeMmSs} (${b.durationSec.toFixed(2)}s)`)
        .join(', ');
      detailParts.push(
        `${severeMidClipBlackouts.length} adet uzun kopukluk (>= 1.0s) uyarısı: ${shownSev}.`
      );
    }

    const okDetailTr =
      dismissedDarkInfographicCount > 0
        ? `Sahne ve intro birleşimlerinde 0 geçiş kararması (${dismissedDarkInfographicCount} koyu zeminli canlı sahne/infografik signalstats ile doğrulandı).`
        : 'Sahne ve intro birleşimlerinde 0 geçiş kararması (kliplerin kendi içindeki karanlık sahneler korundu).';

    checks.push({
      id: 'black_frames',
      labelTr: 'Geçiş Kararması (Sahne/Intro Birleşimi)',
      status: blackCheckStatus,
      detailTr: detailParts.length === 0 ? okDetailTr : detailParts.join(' '),
    });
  } else {
    const rawBlackErr = String(blackRes.stderr || '').trim();
    const isBlackTimeout = /timed out|timeout/i.test(rawBlackErr);
    const blackTimeoutSec = Math.round(blackTimeoutMs / 1000);
    const skipReasonTr = isBlackTimeout
      ? `zaman aşımı (${blackTimeoutSec} sn sınırı aşıldı)`
      : blackRes.code !== null
        ? `çıkış kodu ${blackRes.code}${rawBlackErr ? ` — ${rawBlackErr.slice(0, 140)}` : ''}`
        : `işlem tamamlanamadı${rawBlackErr ? ` — ${rawBlackErr.slice(0, 140)}` : ''}`;
    checks.push({
      id: 'black_frames',
      labelTr: 'Geçiş Kararması (Sahne/Intro Birleşimi)',
      status: 'skipped',
      detailTr: `Geçiş kararması taraması atlandı (${skipReasonTr}).`,
    });
  }

  // 3b) v4.9.9: 0-LLM signalstats low-variance flat dark-brown dead-frame scanner (>= 1.0s)
  //     Catches solid dark-brown / frozen empty frames (e.g. 06:47) that pure-black `blackdetect` misses
  const flatDeadSegments: RenderedOutputMp4BlackSegment[] = [];
  const deadSampleFps = totalDurSec > 0 && totalDurSec <= 90 ? 2 : 1;
  const deadSampleStepSec = 1 / deadSampleFps;
  const runDeadFrameScan = params.deadFrameRunner ?? spawnCollectBuffer;
  const deadFrameRes = await runDeadFrameScan(
    ffmpegBin,
    [
      '-nostdin',
      '-hide_banner',
      '-nostats',
      '-skip_loop_filter',
      'all',
      '-threads',
      '0',
      '-i',
      targetPath,
      '-vf',
      `fps=${deadSampleFps},scale=160:90:flags=fast_bilinear,signalstats,metadata=mode=print`,
      '-an',
      '-f',
      'null',
      '-',
    ],
    blackTimeoutMs
  );
  const deadFrameScanSucceeded = deadFrameRes.code === 0;
  if (deadFrameScanSucceeded) {
    const deadSamples = parseSignalStatsStderr(deadFrameRes.stderr);
    const detectedFlat = collectFlatDeadSegmentsFromSignalStats(
      deadSamples,
      deadSampleStepSec,
      totalDurSec,
      blackSegments,
      1.0
    );
    for (const seg of detectedFlat) {
      flatDeadSegments.push(seg);
    }
    const maxFlatDur = flatDeadSegments.reduce((m, s) => Math.max(m, s.durationSec), 0);
    const deadCheckStatus: 'ok' | 'warn' | 'fail' =
      flatDeadSegments.length === 0 ? 'ok' : maxFlatDur >= 1.5 ? 'fail' : 'warn';
    const shownDead = flatDeadSegments
      .slice(0, 4)
      .map((s) => `${s.timecodeMmSs} (${s.durationSec.toFixed(1)}s, Y=${s.meanYavg ?? '?'})`)
      .join(', ');
    checks.push({
      id: 'dead_frames',
      labelTr: 'Düz Koyu / Ölü Kare Taraması (0-LLM signalstats)',
      status: deadCheckStatus,
      detailTr:
        flatDeadSegments.length === 0
          ? '0 uzun süreli düz koyu kahverengi / düşük-varyanslı ölü kare.'
          : `${flatDeadSegments.length} adet düz koyu/ölü kare bölümü tespit edildi: ${shownDead}.`,
    });
  } else {
    checks.push({
      id: 'dead_frames',
      labelTr: 'Düz Koyu / Ölü Kare Taraması (0-LLM signalstats)',
      status: 'skipped',
      detailTr: 'Düz koyu / ölü kare signalstats taraması atlandı.',
    });
  }

  // 4) v4.7.3: 0-Quota Pause Budget Verification (Intro + Chapter 2+ Swell + Outro vs raw narration audio)
  let sourceAudioFile: string | undefined;
  let sourceAudioDurationSec: number | undefined;
  let actualAddedSec: number | undefined;
  let pauseDeltaSec: number | undefined;
  let pauseSummaryChip: string | null = null;

  if (params.projectDir && totalDurSec > 0 && pauseBudget) {
    const sourceAudio = findProjectSourceNarrationAudio(params.projectDir, effectiveTimeline);
    if (sourceAudio) {
      sourceAudioFile = sourceAudio.relPath;
      const probedAudioDur = await probeSingleMediaDurationSec(sourceAudio.absPath, 'audio');
      if (probedAudioDur !== null && probedAudioDur > 0) {
        sourceAudioDurationSec = Number(probedAudioDur.toFixed(3));
      }
    }

    if (
      pauseBudget.expectedPauseTotalSec > 0.05 &&
      typeof sourceAudioDurationSec === 'number' &&
      sourceAudioDurationSec > 0
    ) {
      actualAddedSec = Number((totalDurSec - sourceAudioDurationSec).toFixed(2));
      pauseDeltaSec = Number((actualAddedSec - pauseBudget.expectedPauseTotalSec).toFixed(2));
      const absDelta = Math.abs(pauseDeltaSec);

      const breakdownParts: string[] = [];
      if (pauseBudget.expectedIntroPauseSec > 0) {
        breakdownParts.push(`intro ${pauseBudget.expectedIntroPauseSec.toFixed(1)}s`);
      }
      if (pauseBudget.expectedChapterPauseSec > 0 && pauseBudget.expectedPauseCount > 0) {
        breakdownParts.push(
          `${pauseBudget.expectedPauseCount} bölüm × ${pauseBudget.perChapterPauseSec.toFixed(1)}s`
        );
      }
      if (pauseBudget.expectedOutroPauseSec > 0) {
        breakdownParts.push(`outro ${pauseBudget.expectedOutroPauseSec.toFixed(1)}s`);
      }
      const breakdownStr = breakdownParts.join(' + ');
      const signedActual = `${actualAddedSec >= 0 ? '+' : ''}${actualAddedSec.toFixed(1)}s`;
      const signedDelta = `${pauseDeltaSec >= 0 ? '+' : ''}${pauseDeltaSec.toFixed(1)}s`;

      if (absDelta <= PAUSE_BUDGET_TOLERANCE_SEC) {
        checks.push({
          id: 'pause_budget',
          labelTr: 'Duraklama Bütçesi (Intro + Bölüm Nefesi)',
          status: 'ok',
          detailTr: `Duraklama OK (${signedActual}; beklenen +${pauseBudget.expectedPauseTotalSec.toFixed(1)}s: ${breakdownStr}, fark ${signedDelta} <= ${PAUSE_BUDGET_TOLERANCE_SEC.toFixed(1)}s).`,
        });
        pauseSummaryChip = `Duraklama OK (${signedActual})`;
      } else {
        const pauseStatus: 'warn' | 'fail' = absDelta >= 4.0 ? 'fail' : 'warn';
        const reasonTail =
          pauseDeltaSec < 0
            ? `${pauseDeltaSec.toFixed(1)}s eksik — duraklamalar uygulanmamış olabilir`
            : `+${pauseDeltaSec.toFixed(1)}s fazla — ek sessizlik veya farklı kaynak ses kullanılmış olabilir`;
        checks.push({
          id: 'pause_budget',
          labelTr: 'Duraklama Bütçesi (Intro + Bölüm Nefesi)',
          status: pauseStatus,
          detailTr: `Beklenen duraklama +${pauseBudget.expectedPauseTotalSec.toFixed(1)}s (${breakdownStr}), ancak Final MP4 ham sesten yalnızca ${signedActual} uzun (${reasonTail}).`,
        });
        pauseSummaryChip = `Duraklama ${signedDelta}`;
      }
    }
  }

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const hasOk = checks.some((c) => c.status === 'ok');
  const status: 'ok' | 'warn' | 'fail' | 'skipped' = hasFail
    ? 'fail'
    : hasWarn
      ? 'warn'
      : hasOk
        ? 'ok'
        : 'skipped';

  const summaryParts: string[] = [];
  if (typeof avDriftSec === 'number') summaryParts.push(`Drift ${avDriftSec.toFixed(3)}s`);
  if (integratedLufs !== null) summaryParts.push(`${integratedLufs.toFixed(1)} LUFS`);
  if (truePeakDbtp !== null) summaryParts.push(`TP ${truePeakDbtp.toFixed(1)} dB`);
  if (!blackScanSucceeded) {
    summaryParts.push('geçiş taraması atlandı');
  } else if (transitionBlackDips.length === 0) {
    summaryParts.push('0 geçiş kararması');
  } else {
    const shownTimes = transitionBlackDips
      .slice(0, 4)
      .map((b) => b.timecodeMmSs || formatMmSs(b.startSec));
    const extraCount = transitionBlackDips.length - shownTimes.length;
    const timeListStr =
      extraCount > 0 ? `${shownTimes.join(', ')} +${extraCount}` : shownTimes.join(', ');
    summaryParts.push(`${transitionBlackDips.length} geçiş kararması (${timeListStr})`);
  }
  if (severeMidClipBlackouts.length > 0) {
    summaryParts.push(`${severeMidClipBlackouts.length} uzun kopukluk`);
  }
  if (flatDeadSegments.length > 0) {
    const deadTimes = flatDeadSegments
      .slice(0, 3)
      .map((b) => b.timecodeMmSs || formatMmSs(b.startSec))
      .join(', ');
    summaryParts.push(`${flatDeadSegments.length} düz ölü kare (${deadTimes})`);
  }
  if (pauseSummaryChip) summaryParts.push(pauseSummaryChip);

  return {
    status,
    filePath: targetPath,
    fileName: path.basename(targetPath),
    fileSizeBytes: stat.size,
    ...(typeof videoDurationSec === 'number' ? { videoDurationSec: Number(videoDurationSec.toFixed(3)) } : {}),
    ...(typeof audioDurationSec === 'number' ? { audioDurationSec: Number(audioDurationSec.toFixed(3)) } : {}),
    ...(typeof avDriftSec === 'number' ? { avDriftSec } : {}),
    integratedLufs,
    truePeakDbtp,
    blackSegments,
    transitionBlackDips,
    severeMidClipBlackouts,
    flatDeadSegments,
    transitionBoundariesSec,
    ...(sourceAudioFile ? { sourceAudioFile } : {}),
    ...(typeof sourceAudioDurationSec === 'number' ? { sourceAudioDurationSec } : {}),
    ...(pauseBudget
      ? {
          expectedIntroPauseSec: pauseBudget.expectedIntroPauseSec,
          expectedChapterPauseSec: pauseBudget.expectedChapterPauseSec,
          expectedOutroPauseSec: pauseBudget.expectedOutroPauseSec,
          expectedPauseCount: pauseBudget.expectedPauseCount,
          expectedPauseTotalSec: pauseBudget.expectedPauseTotalSec,
        }
      : {}),
    ...(typeof actualAddedSec === 'number' ? { actualAddedSec } : {}),
    ...(typeof pauseDeltaSec === 'number' ? { pauseDeltaSec } : {}),
    checks,
    summaryTr: summaryParts.join(' · '),
  };
}

function scanAudioFilesInDir(dirPath: string): string[] {
  if (!dirPath || !fs.existsSync(dirPath)) return [];
  try {
    return fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((ent) => ent.isFile() && AUDIO_FILE_EXTS.has(path.extname(ent.name).toLowerCase()))
      .map((ent) => ent.name);
  } catch {
    return [];
  }
}

/**
 * v4.9.0 Project Isolation & Cross-Project BGM Leak Detector:
 * Detects when a music track path references another project folder (e.g. `projects/gobeklitepe_belgeseli/...`
 * or an absolute path inside a sibling project directory) so a previous documentary's soundtrack
 * can NEVER silently leak into another project's audit or render.
 */
export function detectCrossProjectMusicLeak(
  rawRef: string,
  projectDir: string,
  projectSlug?: string
): { isCrossProject: boolean; foreignProjectSlug?: string } {
  const cleaned = String(rawRef || '').trim();
  if (!cleaned) return { isCrossProject: false };

  const currentSlug = String(projectSlug || path.basename(path.resolve(projectDir)) || '')
    .trim()
    .toLowerCase();
  const normSlash = cleaned.replace(/\\/g, '/');

  // 1) Relative or API path referencing `projects/<otherSlug>/...`
  const projectsSegMatch = normSlash.match(/(?:^|\/)projects\/([^/]+)\//i);
  if (projectsSegMatch) {
    const referencedSlug = projectsSegMatch[1].trim();
    if (referencedSlug && currentSlug && referencedSlug.toLowerCase() !== currentSlug) {
      return { isCrossProject: true, foreignProjectSlug: referencedSlug };
    }
  }

  // 2) Relative traversal `../<otherSlug>/...`
  const traversalMatch = normSlash.match(/^\.\.\/([^/]+)\//);
  if (traversalMatch) {
    const referencedSlug = traversalMatch[1].trim();
    if (referencedSlug && currentSlug && referencedSlug.toLowerCase() !== currentSlug) {
      return { isCrossProject: true, foreignProjectSlug: referencedSlug };
    }
  }

  // 3) Absolute path inside sibling project folder under `path.dirname(projectDir)`
  if (path.isAbsolute(cleaned)) {
    const resolvedAbs = path.resolve(cleaned);
    const resolvedProj = path.resolve(projectDir);
    const projectsParent = path.dirname(resolvedProj);
    const relFromParent = path.relative(projectsParent, resolvedAbs);
    if (
      relFromParent &&
      !relFromParent.startsWith('..') &&
      !path.isAbsolute(relFromParent)
    ) {
      const firstSeg = relFromParent.split(path.sep)[0];
      if (
        firstSeg &&
        firstSeg.toLowerCase() !== path.basename(resolvedProj).toLowerCase() &&
        firstSeg.toLowerCase() !== 'brand-assets'
      ) {
        return { isCrossProject: true, foreignProjectSlug: firstSeg };
      }
    }
  }

  return { isCrossProject: false };
}

/**
 * v4.9.0 Auto-Cleaner: Strips any cross-project BGM path references from a timeline document.
 */
export function sanitizeCrossProjectMusicFromTimeline<T extends AuditTimelineDocument>(
  timeline: T,
  projectDir: string,
  projectSlug?: string
): {
  cleanedTimeline: T;
  removedPaths: Array<{ field: string; path: string; foreignProjectSlug?: string }>;
} {
  const removedPaths: Array<{ field: string; path: string; foreignProjectSlug?: string }> = [];
  const clone: Record<string, unknown> = { ...(timeline as Record<string, unknown>) };

  const checkAndTrack = (field: string, raw: unknown): boolean => {
    if (typeof raw !== 'string' || !raw.trim()) return false;
    const leak = detectCrossProjectMusicLeak(raw, projectDir, projectSlug);
    if (leak.isCrossProject) {
      removedPaths.push({
        field,
        path: raw.trim(),
        ...(leak.foreignProjectSlug ? { foreignProjectSlug: leak.foreignProjectSlug } : {}),
      });
      return true;
    }
    return false;
  };

  if (checkAndTrack('selectedMusic', clone.selectedMusic)) {
    delete clone.selectedMusic;
  }
  if (checkAndTrack('musicTrack', clone.musicTrack)) {
    delete clone.musicTrack;
  }
  if (Array.isArray(clone.musicTracks)) {
    clone.musicTracks = clone.musicTracks.filter((entry) => {
      const ref =
        typeof entry === 'string'
          ? entry
          : entry && typeof entry === 'object'
            ? String((entry as { path?: unknown; filename?: unknown }).path || (entry as { filename?: unknown }).filename || '')
            : '';
      return !checkAndTrack('musicTracks', ref);
    });
  }
  if (clone.renderSettings && typeof clone.renderSettings === 'object' && !Array.isArray(clone.renderSettings)) {
    const rs = { ...(clone.renderSettings as Record<string, unknown>) };
    if (checkAndTrack('renderSettings.selectedMusic', rs.selectedMusic)) {
      delete rs.selectedMusic;
    }
    if (checkAndTrack('renderSettings.musicTrack', rs.musicTrack)) {
      delete rs.musicTrack;
    }
    clone.renderSettings = rs;
  }
  if (clone.brandPackaging && typeof clone.brandPackaging === 'object' && !Array.isArray(clone.brandPackaging)) {
    const bp = { ...(clone.brandPackaging as Record<string, unknown>) };
    if (Array.isArray(bp.musicTracks)) {
      bp.musicTracks = bp.musicTracks.filter((entry) => {
        const ref =
          typeof entry === 'string'
            ? entry
            : entry && typeof entry === 'object'
              ? String((entry as { path?: unknown; filename?: unknown }).path || (entry as { filename?: unknown }).filename || '')
              : '';
        return !checkAndTrack('brandPackaging.musicTracks', ref);
      });
    }
    clone.brandPackaging = bp;
  }

  return { cleanedTimeline: clone as T, removedPaths };
}

/**
 * v4.4-C: Comprehensive 0-Quota Deterministic Pre-Audit (`runDeterministicPreAudit`).
 * Preserves 100% of `runLocalPreChecks` and adds:
 *  - Stale / unrendered `custom_html` animations (`stale_animation`)
 *  - Narration audio (`input.mp3`), selected BGM, and Chapter 2+ transcript alignment
 *  - Ambience (X/7), Micro-SFX (X/4), and Events SFX forecast
 *  - Visual pacing radar (`35+ sn` static scene warning)
 *  - Optional 0-quota final `.mp4` Broadcast & Sync audit
 */
export async function runDeterministicPreAudit(params: {
  projectDir: string;
  timeline: AuditTimelineDocument;
  targetIndices?: number[];
  sfxLibraryDir?: string;
  brandMusicDir?: string;
  checkRenderedOutputMp4?: boolean;
  signal?: AbortSignal;
  onSceneProgress?: (info: {
    scannedCount: number;
    totalScenes: number;
    sceneIndex: number;
    orderNumber: number;
    sceneTitle: string;
    phase: 'start' | 'done';
  }) => void;
}): Promise<{
  issues: QualityAuditIssue[];
  productionAudit: ProductionAuditSummary;
}> {
  const { projectDir, timeline } = params;
  const scenes = Array.isArray(timeline.scenes) ? timeline.scenes : [];
  const targetIndices = params.targetIndices ?? scenes.map((_, i) => i);

  // 1) Existing deterministic local scene checks (100% preserved)
  const localIssues = await runLocalPreChecks({
    projectDir,
    scenes,
    targetIndices,
    signal: params.signal,
    onSceneProgress: params.onSceneProgress,
  });

  const extraIssues: QualityAuditIssue[] = [];

  // 2) Stale / unrendered custom_html animations
  const staleEntries: ProductionAuditStaleAnimationEntry[] = [];
  for (const sceneIndex of targetIndices) {
    const scene = scenes[sceneIndex];
    if (!scene) continue;
    const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
    const sceneTitle = String(scene.cleanTitle || scene.title || `Sahne #${orderNumber}`).trim();
    const relHtml = String(scene.motionSpec?.customHtmlPath || scene.customHtmlPath || '').trim();
    const isCustomHtml = Boolean(
      relHtml ||
        scene.motionSpec?.inlineHtml ||
        scene.motionSpec?.template === 'custom_html'
    );
    if (!isCustomHtml) continue;

    const absHtml = relHtml ? resolveInsideDir(projectDir, relHtml) : null;
    const htmlStat = absHtml && fs.existsSync(absHtml) ? await fsp.stat(absHtml).catch(() => null) : null;

    const relRendered = String(scene.motionSpec?.renderedPath || '').trim();
    let absRendered: string | null = null;
    if (relRendered) {
      const candidate = resolveInsideDir(projectDir, relRendered);
      if (candidate && fs.existsSync(candidate)) absRendered = candidate;
    }
    if (!absRendered && typeof scene.filename === 'string' && scene.filename.toLowerCase().endsWith('.mp4')) {
      const candidate = resolveInsideDir(projectDir, scene.filename);
      if (candidate && fs.existsSync(candidate)) absRendered = candidate;
    }
    const mp4Stat = absRendered ? await fsp.stat(absRendered).catch(() => null) : null;

    let staleReason: ProductionAuditStaleAnimationEntry['reason'] | null = null;
    let detailTr = '';
    if (scene.motionSpec?.needsRerender === true) {
      staleReason = 'needs_rerender';
      detailTr = `Sahne #${orderNumber} custom_html kodu güncellendi ancak MP4 henüz yeniden render edilmedi (needsRerender=true).`;
    } else if (htmlStat && mp4Stat && htmlStat.mtimeMs > mp4Stat.mtimeMs + 500) {
      staleReason = 'html_newer_than_mp4';
      detailTr = `Sahne #${orderNumber} HTML dosyası mevcut MP4 önizlemesinden daha yeni (bayat animasyon).`;
    } else if (htmlStat && !mp4Stat && Boolean(relRendered)) {
      staleReason = 'unrendered_mp4';
      detailTr = `Sahne #${orderNumber} custom_html için tanımlı MP4 çıktısı (${relRendered}) diskte bulunamadı.`;
    }

    if (staleReason) {
      staleEntries.push({
        sceneIndex,
        orderNumber,
        sceneTitle,
        reason: staleReason,
        detailTr,
      });
      extraIssues.push({
        id: buildQualityIssueId({
          sceneIndex,
          category: 'stale_animation',
          source: 'local',
          evidence: detailTr,
        }),
        sceneIndex,
        orderNumber,
        sceneTitle,
        severity: 'warning',
        category: 'stale_animation',
        visualObservation: 'custom_html animasyonu bayat veya henüz MP4 olarak render edilmemiş.',
        evidence: detailTr,
        fixHint: 'Sahne animasyonunu 0 LLM kotasıyla yeniden render edin (Motion Engine).',
        source: 'local',
      });
    }
  }

  // 3) Audio / Music / Chapter 2+ Transcript Alignment Health
  const audioWarnings: string[] = [];
  const narrationCandidates = [
    typeof timeline.audioFile === 'string' ? timeline.audioFile.trim() : '',
    'input.mp3',
    'input.wav',
    'input.m4a',
  ].filter(Boolean);
  let foundNarrationFile: string | undefined;
  for (const rel of narrationCandidates) {
    const abs = resolveInsideDir(projectDir, rel);
    if (abs && fs.existsSync(abs)) {
      const st = await fsp.stat(abs).catch(() => null);
      if (st && st.isFile() && st.size > 0) {
        foundNarrationFile = rel;
        break;
      }
    }
  }
  if (!foundNarrationFile) {
    const detectedNarration = findProjectSourceNarrationAudio(projectDir, timeline);
    if (detectedNarration) {
      foundNarrationFile = detectedNarration.relPath;
    }
  }
  const hasNarrationAudio = Boolean(foundNarrationFile);
  if (!hasNarrationAudio) {
    audioWarnings.push('Anlatım sesi (input.mp3) proje klasöründe bulunamadı.');
  }

  // 3b (v4.9.2): Cross-era / foreign-project archive filename leak shield (0-LLM)
  const crossEraLeakIssues = auditCrossEraMediaLeakDeterministic({
    projectSlug: timeline.projectSlug || path.basename(projectDir),
    projectTitle: timeline.projectTitle || timeline.title,
    timeline,
    scenes,
    targetIndices,
    eraAnchor: timeline.eraAnchor ?? null,
  });
  if (crossEraLeakIssues.length > 0) {
    extraIssues.push(...crossEraLeakIssues);
  }

  // 3c (v4.9.2): Chapter-cut mid-speech / mid-word detector (0-LLM: Deepgram + FFmpeg silencedetect)
  const foundNarrationAbs = foundNarrationFile
    ? resolveInsideDir(projectDir, foundNarrationFile)
    : null;
  const chapterCutIssues = await auditChapterCutMidSpeechDeterministic({
    projectDir,
    timeline,
    scenes,
    targetIndices,
    narrationFileAbs: foundNarrationAbs,
  });
  if (chapterCutIssues.length > 0) {
    extraIssues.push(...chapterCutIssues);
    audioWarnings.push(
      `Bölüm başı konuşma-ortası kesim riski: ${chapterCutIssues.length} bölüm başlangıcı kelime/konuşma içine denk geliyor.`
    );
  }

  const BGM_AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus']);
  const extractTrackRef = (entry: unknown): string => {
    if (typeof entry === 'string') return entry.trim();
    if (entry && typeof entry === 'object') {
      const obj = entry as { path?: unknown; filename?: unknown; name?: unknown };
      const cand = obj.path || obj.filename || obj.name;
      if (typeof cand === 'string') return cand.trim();
    }
    return '';
  };
  const resolveMusicTrackExists = (rawRef: string): boolean => {
    const clean = rawRef.trim();
    if (!clean || clean.toLowerCase() === 'none') return false;
    const inProj = resolveInsideDir(projectDir, clean);
    if (inProj && fs.existsSync(inProj)) return true;
    const inProjMediaMusic = resolveInsideDir(
      projectDir,
      path.join('media', 'music', path.basename(clean))
    );
    if (inProjMediaMusic && fs.existsSync(inProjMediaMusic)) return true;
    const inProjMusic = resolveInsideDir(projectDir, path.join('music', path.basename(clean)));
    if (inProjMusic && fs.existsSync(inProjMusic)) return true;
    const inBrand = params.brandMusicDir
      ? resolveInsideDir(params.brandMusicDir, path.basename(clean))
      : null;
    if (inBrand && fs.existsSync(inBrand)) return true;
    if (path.isAbsolute(clean)) {
      const resolvedAbs = path.resolve(clean);
      const allowedRoots = [path.resolve(projectDir)];
      if (params.brandMusicDir) allowedRoots.push(path.resolve(params.brandMusicDir));
      const withinAllowed = allowedRoots.some(
        (root) => resolvedAbs === root || resolvedAbs.startsWith(root + path.sep)
      );
      if (withinAllowed && fs.existsSync(resolvedAbs)) return true;
    }
    return false;
  };

  const brandPackagingMusicDisabled = timeline.brandPackaging?.musicEnabled === false;
  const brandPackagingFirstTrack =
    !brandPackagingMusicDisabled &&
    Array.isArray(timeline.brandPackaging?.musicTracks) &&
    timeline.brandPackaging.musicTracks.length > 0
      ? extractTrackRef(timeline.brandPackaging.musicTracks[0])
      : '';

  const rawSelectedMusic = String(
    timeline.selectedMusic ||
      timeline.musicTrack ||
      (timeline.renderSettings && typeof timeline.renderSettings.selectedMusic === 'string'
        ? timeline.renderSettings.selectedMusic
        : '') ||
      (timeline.renderSettings && typeof timeline.renderSettings.musicTrack === 'string'
        ? timeline.renderSettings.musicTrack
        : '') ||
      (Array.isArray(timeline.musicTracks) && timeline.musicTracks.length > 0
        ? extractTrackRef(timeline.musicTracks[0])
        : '') ||
      brandPackagingFirstTrack
  ).trim();

  let hasSelectedMusic = false;
  let selectedMusicName: string | undefined;
  let crossProjectMusicLeak: { path: string; foreignProjectSlug?: string } | undefined;

  if (rawSelectedMusic && rawSelectedMusic.toLowerCase() !== 'none') {
    // v4.9.0 Project Isolation: detect & block cross-project BGM path leaks!
    const leak = detectCrossProjectMusicLeak(rawSelectedMusic, projectDir, timeline.projectSlug);
    if (leak.isCrossProject) {
      crossProjectMusicLeak = {
        path: rawSelectedMusic,
        ...(leak.foreignProjectSlug ? { foreignProjectSlug: leak.foreignProjectSlug } : {}),
      };
      audioWarnings.push(
        `⚠️ Başka projeye ait fon müziği yolu tespit edildi (${leak.foreignProjectSlug || 'harici proje'}: ${path.basename(rawSelectedMusic)}) — proje izolasyonu için yoksayıldı ve temizlenebilir.`
      );
    } else {
      selectedMusicName = path.basename(rawSelectedMusic);
      if (
        resolveMusicTrackExists(rawSelectedMusic) ||
        (!params.brandMusicDir && rawSelectedMusic.length > 0)
      ) {
        hasSelectedMusic = true;
      } else {
        audioWarnings.push(`Seçili fon müziği diskte bulunamadı: ${selectedMusicName}`);
      }
    }
  } else if (!brandPackagingMusicDisabled) {
    // v4.9.0 Project Isolation: ONLY scan THIS project's own music/ or media/music/ folder.
    // NEVER auto-inherit another documentary's BGM from global brand-assets/brand_config.json!
    for (const relMusicDir of ['music', path.join('media', 'music')]) {
      const absMusicDir = resolveInsideDir(projectDir, relMusicDir);
      if (!absMusicDir || !fs.existsSync(absMusicDir)) continue;
      const entries = await fsp.readdir(absMusicDir, { withFileTypes: true }).catch(() => []);
      const firstProjAudio = entries
        .filter((e) => e.isFile() && BGM_AUDIO_EXTS.has(path.extname(e.name).toLowerCase()))
        .map((e) => e.name)
        .sort()[0];
      if (firstProjAudio) {
        hasSelectedMusic = true;
        selectedMusicName = firstProjAudio;
        break;
      }
    }

    if (!hasSelectedMusic) {
      audioWarnings.push('Fon müziği seçilmemiş (isteğe bağlı: Müzik Yönetmeni ile eklenebilir).');
    }
  } else {
    audioWarnings.push('Fon müziği kapalı (isteğe bağlı: Müzik Yönetmeni ile açılabilir).');
  }

  const chapters = Array.isArray(timeline.chapterTitles) ? timeline.chapterTitles : [];
  const chapterTwoPlus = chapters.slice(1);
  let alignedChapterTwoPlusCount = 0;
  let transcriptCorpus = '';
  if (Array.isArray(timeline.transcriptSegments) && timeline.transcriptSegments.length > 0) {
    transcriptCorpus = timeline.transcriptSegments.map((s) => s?.text || '').join(' ');
  } else {
    const srtPath = resolveInsideDir(projectDir, 'subtitles.srt');
    if (srtPath && fs.existsSync(srtPath)) {
      transcriptCorpus = await fsp.readFile(srtPath, 'utf8').catch(() => '');
    }
  }
  if (!transcriptCorpus.trim()) {
    transcriptCorpus = scenes
      .map((s) => `${s?.matchedExcerpt || ''} ${s?.transcriptSnippet || ''}`)
      .join(' ');
  }
  const transcriptTokens = new Set(normalizeSearchTokens(transcriptCorpus));

  for (const ch of chapterTwoPlus) {
    const chTokens = normalizeSearchTokens(String(ch?.title || ''));
    const hasStartSec = typeof ch?.startSec === 'number' && Number.isFinite(ch.startSec) && ch.startSec > 0;
    const matchedWord = chTokens.some((tok) => transcriptTokens.has(tok));
    if (hasStartSec && (chTokens.length === 0 || matchedWord)) {
      alignedChapterTwoPlusCount += 1;
    }
  }
  const chapterAlignmentStatus: 'ok' | 'warn' | 'not_applicable' =
    chapterTwoPlus.length === 0
      ? 'not_applicable'
      : alignedChapterTwoPlusCount === chapterTwoPlus.length
        ? 'ok'
        : 'warn';
  if (chapterAlignmentStatus === 'warn') {
    audioWarnings.push(
      `BÖLÜM 2+ başlık hizalama uyarısı: ${alignedChapterTwoPlusCount}/${chapterTwoPlus.length} bölüm transkriptte eşleşti.`
    );
  }

  const audioStatus: 'ok' | 'warn' | 'fail' = !hasNarrationAudio
    ? 'fail'
    : audioWarnings.length > 0
      ? 'warn'
      : 'ok';

  // 4) Ambience (X/7) & Micro-SFX (X/4) & Events Forecast (events/ priority + legacy subfolder fallback)
  const defaultSfxDir = path.resolve(process.cwd(), '..', 'sfx-library');
  const effectiveSfxDir = params.sfxLibraryDir || (fs.existsSync(defaultSfxDir) ? defaultSfxDir : '');
  const ambienceFiles = effectiveSfxDir ? scanAudioFilesInDir(path.join(effectiveSfxDir, 'ambience')) : [];
  const rootMicroSfxFiles = effectiveSfxDir ? scanAudioFilesInDir(effectiveSfxDir) : [];
  const eventFiles = effectiveSfxDir ? scanAudioFilesInDir(path.join(effectiveSfxDir, 'events')) : [];

  const LEGACY_EVENT_SUBFOLDER_CONCEPTS: Array<{ dir: string; concept: string; aliases: string[] }> = [
    { dir: 'vulture_hawk', concept: 'vulture', aliases: ['vulture', 'akbaba', 'hawk'] },
    { dir: 'horses_caravan', concept: 'horse', aliases: ['horse', 'horses', 'gallop', 'at_nal', 'suvari'] },
    { dir: 'battle_clash', concept: 'sword', aliases: ['sword', 'swords', 'kilic', 'blade'] },
    { dir: 'thunder_storm', concept: 'thunder', aliases: ['thunder', 'gokgurultusu', 'simsek', 'lightning'] },
    { dir: 'bells_chimes', concept: 'church_bell', aliases: ['church_bell', 'church', 'kilise', 'bell', 'can'] },
    { dir: 'drums_percussion', concept: 'war_drum', aliases: ['war_drum', 'davul', 'drum', 'drums', 'mehter'] },
  ];

  const coveredEventConcepts = new Set<string>();
  for (const fname of eventFiles) {
    const lower = fname.toLowerCase();
    for (const item of LEGACY_EVENT_SUBFOLDER_CONCEPTS) {
      if (item.aliases.some((alias) => lower.includes(alias))) {
        coveredEventConcepts.add(item.concept);
      }
    }
  }
  let legacyFallbackEventCount = 0;
  if (effectiveSfxDir) {
    for (const item of LEGACY_EVENT_SUBFOLDER_CONCEPTS) {
      if (coveredEventConcepts.has(item.concept)) continue;
      const legacyFiles = scanAudioFilesInDir(path.join(effectiveSfxDir, item.dir));
      if (legacyFiles.length > 0) {
        coveredEventConcepts.add(item.concept);
        legacyFallbackEventCount += 1;
      }
    }
  }

  const matchedAmbienceSlots = new Set<string>();
  for (const fname of ambienceFiles) {
    const lower = fname.toLowerCase();
    const matched = AMBIENCE_SLOT_KEYS.find((k) => lower.includes(k));
    matchedAmbienceSlots.add(matched || lower);
  }
  const ambienceCount = Math.min(7, matchedAmbienceSlots.size || ambienceFiles.length);
  const microSfxCount = Math.min(4, rootMicroSfxFiles.length);
  const eventsCount = eventFiles.length + legacyFallbackEventCount;
  const sfxStatus: 'ok' | 'warn' = ambienceCount >= 4 && microSfxCount >= 2 ? 'ok' : 'warn';

  // 5) Visual Pacing Radar (35+ sn static scene / run warning)
  const pacingInput = scenes.map((sc, idx) => ({
    index: idx,
    orderNumber: typeof sc?.orderNumber === 'number' ? sc.orderNumber : idx + 1,
    durationSec: typeof sc?.durationSec === 'number' && Number.isFinite(sc.durationSec) ? sc.durationSec : 8,
    mediaType: sc?.mediaType,
    filename: sc?.filename,
    cameraMotion: sc?.cameraMotion,
    motionSpec: sc?.motionSpec,
  }));
  const pacingReport = analyzePacingRadar(pacingInput);
  const longStaticSceneIndices: number[] = [];
  let maxStaticRunSec = 0;
  let currentStaticRunSec = 0;
  let currentStaticIndices: number[] = [];

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const dur = typeof sc?.durationSec === 'number' && Number.isFinite(sc.durationSec) ? sc.durationSec : 8;
    const mt = String(sc?.mediaType || 'ai_image');
    const isDynamic =
      mt === 'ai_video' ||
      mt === 'stock_video' ||
      mt === 'motion_graphic' ||
      Boolean(sc?.motionSpec?.customHtmlPath || sc?.motionSpec?.template);
    if (isDynamic) {
      if (currentStaticRunSec >= 35) {
        for (const idx of currentStaticIndices) {
          if (!longStaticSceneIndices.includes(idx)) longStaticSceneIndices.push(idx);
        }
      }
      currentStaticRunSec = 0;
      currentStaticIndices = [];
    } else {
      currentStaticRunSec += dur;
      currentStaticIndices.push(i);
      if (currentStaticRunSec > maxStaticRunSec) maxStaticRunSec = currentStaticRunSec;
      if (dur >= 35 && !longStaticSceneIndices.includes(i)) {
        longStaticSceneIndices.push(i);
      }
    }
  }
  if (currentStaticRunSec >= 35) {
    for (const idx of currentStaticIndices) {
      if (!longStaticSceneIndices.includes(idx)) longStaticSceneIndices.push(idx);
    }
  }
  const roundedMaxStatic = Number(maxStaticRunSec.toFixed(1));
  const pacingStatus: 'ok' | 'warn' =
    roundedMaxStatic >= 35 || pacingReport.status === 'warn' || pacingReport.alerts.length > 0 ? 'warn' : 'ok';
  const pacingSummaryTr =
    roundedMaxStatic >= 35
      ? `35+ sn statik blok uyarısı (en uzun kesintisiz statik süre: ${roundedMaxStatic}s, ${longStaticSceneIndices.length} sahne)`
      : `Görsel ritim dengeli (maks. statik seri: ${roundedMaxStatic}s)`;

  // 6) Optional 0-quota final MP4 audit (gracefully skipped if no MP4 exists)
  // v4.7.7: Pass full merged timeline + detected narration audio so Duraklama OK matches Final MP4 Ölç 100%
  const timelineForMp4Audit: AuditTimelineDocument = {
    ...(mergeTimelineWithDiskFallback(projectDir, timeline) || timeline),
    ...(foundNarrationFile && !timeline.audioFile ? { audioFile: foundNarrationFile } : {}),
  };
  const renderedMp4 =
    params.checkRenderedOutputMp4 !== false
      ? await auditRenderedOutputMp4({ projectDir, timeline: timelineForMp4Audit })
      : undefined;

  const productionAudit: ProductionAuditSummary = {
    checkedAt: new Date().toISOString(),
    audioHealth: {
      status: audioStatus,
      hasNarrationAudio,
      ...(foundNarrationFile ? { narrationFile: foundNarrationFile } : {}),
      hasSelectedMusic,
      ...(selectedMusicName ? { selectedMusicName } : {}),
      ...(crossProjectMusicLeak ? { crossProjectMusicLeak } : {}),
      chapterCount: chapters.length,
      chapterTwoPlusCount: chapterTwoPlus.length,
      alignedChapterTwoPlusCount,
      chapterAlignmentStatus,
      warnings: audioWarnings,
    },
    sfxForecast: {
      ambienceCount,
      ambienceTotal: 7,
      microSfxCount,
      microSfxTotal: 4,
      eventsCount,
      status: sfxStatus,
      detailTr: `Ambience ${ambienceCount}/7 · Micro-SFX ${microSfxCount}/4 · Events ${eventsCount}`,
    },
    pacingHealth: {
      status: pacingStatus,
      maxStaticRunSec: roundedMaxStatic,
      longStaticSceneIndices,
      summaryTr: pacingSummaryTr,
    },
    staleAnimations: (() => {
      const orderNumbers = staleEntries.map((s) => s.orderNumber);
      const shown = orderNumbers.slice(0, 5).map((n) => `#${n}`).join(', ');
      const extra = orderNumbers.length > 5 ? ` +${orderNumbers.length - 5}` : '';
      const summaryLabelTr =
        orderNumbers.length > 0
          ? `${orderNumbers.length} bayat HTML (${shown}${extra})`
          : '0 bayat HTML';
      return {
        count: staleEntries.length,
        orderNumbers,
        summaryLabelTr,
        scenes: staleEntries,
      };
    })(),
    ...(renderedMp4 ? { renderedMp4 } : {}),
  };

  return {
    issues: [...localIssues, ...extraIssues],
    productionAudit,
  };
}

// ---------------------------------------------------------------------------
// 4. Two-Stage Forensic Vision Audit (`runQualityAudit`)
// ---------------------------------------------------------------------------

function selectTargetSceneIndices(
  scenes: AuditTimelineScene[],
  scope: QualityAuditScope,
  sceneIndices?: number[]
): number[] {
  if (scope === 'selected') {
    const valid = new Set<number>();
    for (const idx of sceneIndices || []) {
      const n = Number(idx);
      if (Number.isInteger(n) && n >= 0 && n < scenes.length) {
        valid.add(n);
      }
    }
    return Array.from(valid).sort((a, b) => a - b);
  }

  if (scope === 'custom_and_ai') {
    const out: number[] = [];
    for (let i = 0; i < scenes.length; i++) {
      const sc = scenes[i];
      const mt = String(sc?.mediaType || 'ai_image');
      if (
        mt === 'ai_image' ||
        mt === 'ai_video' ||
        mt === 'motion_graphic' ||
        Boolean(sc?.motionSpec?.customHtmlPath || sc?.motionSpec?.inlineHtml)
      ) {
        out.push(i);
      }
    }
    return out;
  }

  return scenes.map((_, i) => i);
}

function resolveSceneVisualType(
  scene: AuditTimelineScene,
  target: ResolvedSceneMediaTarget
): string {
  const explicit = String(scene.visualType || '').trim();
  if (explicit) return explicit;
  if (target.isCustomHtml || scene.motionSpec?.template === 'custom_html') {
    return 'custom_html';
  }
  if (scene.motionSpec?.template === 'living_photo') {
    return 'living_photo';
  }
  if (scene.mediaType === 'motion_graphic') {
    return scene.motionSpec?.template
      ? `motion_graphic:${scene.motionSpec.template}`
      : 'custom_html';
  }
  if (scene.mediaType === 'stock_video') return 'stock_video';
  if (scene.mediaType === 'ai_video') return 'ai_video';
  return 'photo';
}

function tokenizeForSimilarity(text: string): Set<string> {
  const norm = normalizeForKey(text);
  const tokens = new Set<string>();
  for (const word of norm.split(' ')) {
    if (word.length >= 3) tokens.add(word);
  }
  return tokens;
}

function areSimilarSceneIssues(a: QualityAuditIssue, b: QualityAuditIssue): boolean {
  if (a.sceneIndex !== b.sceneIndex || a.category !== b.category) return false;
  const normA = normalizeForKey(a.evidence);
  const normB = normalizeForKey(b.evidence);
  if (!normA || !normB) return normA === normB;
  if (normA.slice(0, 36) === normB.slice(0, 36)) return true;

  const setA = tokenizeForSimilarity(`${a.evidence} ${a.visualObservation}`);
  const setB = tokenizeForSimilarity(`${b.evidence} ${b.visualObservation}`);
  if (setA.size === 0 || setB.size === 0) return false;
  let inter = 0;
  for (const tok of setA) {
    if (setB.has(tok)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 && inter / union >= 0.45;
}

export function dedupeAndCapSceneVisionIssues(
  issues: QualityAuditIssue[],
  maxPerScene = QA_MAX_ISSUES_PER_SCENE
): QualityAuditIssue[] {
  const unique: QualityAuditIssue[] = [];
  const severityRank = (s: QualityAuditSeverity) =>
    s === 'critical' ? 3 : s === 'high' ? 2 : 1;

  for (const candidate of issues) {
    const existingIdx = unique.findIndex((item) => areSimilarSceneIssues(item, candidate));
    if (existingIdx < 0) {
      unique.push(candidate);
      continue;
    }
    const existing = unique[existingIdx];
    if (
      severityRank(candidate.severity) > severityRank(existing.severity) ||
      (severityRank(candidate.severity) === severityRank(existing.severity) &&
        candidate.evidence.length > existing.evidence.length)
    ) {
      unique[existingIdx] = candidate;
    }
  }

  unique.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
  return unique.slice(0, Math.max(1, maxPerScene));
}

function normalizeVisionIssue(
  raw: Record<string, unknown>,
  fallbackSceneIndex: number,
  scene: AuditTimelineScene
): QualityAuditIssue | null {
  const rawCat = String(raw.category || '').trim().toLowerCase() as QualityAuditCategory;
  const category: QualityAuditCategory = VALID_CATEGORIES.has(rawCat) ? rawCat : 'visual_defect';
  const rawSev = String(raw.severity || '').trim().toLowerCase();
  const severity: QualityAuditSeverity =
    rawSev === 'critical' ? 'critical' : rawSev === 'high' ? 'high' : 'warning';

  const evidence = String(raw.evidence || raw.visualObservation || '').trim();
  const visualObservation = String(raw.visualObservation || raw.observation || evidence).trim();
  const fixHint =
    String(raw.fixHint || '').trim() ||
    'Sahneyi dönem çıpasına ve anlatıma uygun yeni bir görsel/animasyon ile güncelleyin.';

  if (!evidence && !visualObservation) return null;

  const parsedIdx = Number(raw.sceneIndex);
  const sceneIndex =
    Number.isInteger(parsedIdx) && parsedIdx >= 0 ? parsedIdx : fallbackSceneIndex;
  const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
  const sceneTitle = String(scene.cleanTitle || scene.title || `Sahne #${orderNumber}`).trim();

  const sceneEffectiveEra =
    typeof raw.sceneEffectiveEra === 'string' && raw.sceneEffectiveEra.trim().length > 0
      ? raw.sceneEffectiveEra.trim().slice(0, 80)
      : undefined;

  return {
    id: buildQualityIssueId({
      sceneIndex,
      category,
      source: 'vision',
      evidence: evidence || visualObservation,
    }),
    sceneIndex,
    orderNumber,
    sceneTitle,
    severity,
    category,
    visualObservation: visualObservation || evidence,
    evidence: evidence || visualObservation,
    fixHint,
    source: 'vision',
    ...(sceneEffectiveEra ? { sceneEffectiveEra } : {}),
  };
}

// ---------------------------------------------------------------------------
// 4b. v4.5 Zero-Noise Vision Post-Filter (`postFilterVisionIssues`)
// ---------------------------------------------------------------------------

interface ExtractedCorrectionPair {
  left: string;
  right: string;
}

const TURKISH_CASE_SUFFIX_RE =
  /['’](?:yi|yı|yu|yü|ni|nı|nu|nü|i|ı|u|ü|de|da|te|ta|den|dan|ten|tan|ye|ya|e|a|in|ın|un|ün|nin|nın|nun|nün)$/i;

function normalizeCorrectionToken(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/^[\s"'`«»„“”‘’()[\].,;:!?]+|[\s"'`«»„“”‘’()[\].,;:!?]+$/g, '')
    .replace(TURKISH_CASE_SUFFIX_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractCorrectionPairsFromText(text: string): ExtractedCorrectionPair[] {
  const pairs: ExtractedCorrectionPair[] = [];
  const src = String(text || '').normalize('NFC');
  if (!src) return pairs;

  const patterns: RegExp[] = [
    // 'X' -> 'Y', "X" → "Y", «X» -> «Y»
    /["'«„“`']([^"'»“”`'\n]{1,64})["'»“”`'](?:'?[a-zçğıöşü]{1,4})?\s*(?:->|→|=>)\s*["'«„“`']([^"'»“”`'\n]{1,64})["'»“”`']/giu,
    // Unquoted arrow: GÖBEKLİTEPE -> GÖBEKLİTEPE
    /([\p{L}\p{N}][\p{L}\p{N}._-]{0,40})\s*(?:->|→|=>)\s*([\p{L}\p{N}][\p{L}\p{N}._-]{0,40})/gu,
    // 'X' yerine 'Y' / "X" yerine "Y"
    /["'«„“`']([^"'»“”`'\n]{1,64})["'»“”`']\s+yerine\s+["'«„“`']([^"'»“”`'\n]{1,64})["'»“”`']/giu,
    // Unquoted X yerine Y (single token)
    /([\p{L}][\p{L}\p{N}._-]{0,40})\s+yerine\s+([\p{L}][\p{L}\p{N}._-]{0,40})/gu,
    // Quoted or unquoted: GÖBEKLİTEPE'yi GÖBEKLİTEPE olarak düzeltin / değiştirin / yazın
    /["'«„“`']?([\p{L}][\p{L}\p{N}\s._-]{0,48}?)["'»“”`']?(?:['’](?:yi|yı|yu|yü|ni|nı|nu|nü|i|ı|u|ü))?\s+(?:ifadesini|kelimesini|yazısını|metnini)?\s*["'«„“`']?([\p{L}][\p{L}\p{N}\s._-]{0,48}?)["'»“”`']?\s+olarak\s+(?:düzelt|değiştir|yaz|güncelle)/giu,
    // 'X' yazısı 'Y' olmalıdır / 'X' kelimesi 'Y' olmalı
    /["'«„“`']([^"'»“”`'\n]{1,64})["'»“”`']\s+(?:yazısı|kelimesi|metni|ifadesi|harfi)?\s*["'«„“`']([^"'»“”`'\n]{1,64})["'»“”`']\s+olmal[ıi]/giu,
  ];

  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const left = normalizeCorrectionToken(m[1] || '');
      const right = normalizeCorrectionToken(m[2] || '');
      if (left && right) {
        pairs.push({ left, right });
      }
    }
  }
  return pairs;
}

function isNoOpSelfRepeatingIssue(issue: QualityAuditIssue): boolean {
  const combined = `${issue.visualObservation} || ${issue.evidence} || ${issue.fixHint}`;
  const pairs = extractCorrectionPairsFromText(combined);
  if (pairs.length === 0) return false;
  return pairs.some((p) => p.left === p.right);
}

const SELF_CONTRADICTORY_NO_FIX_RE =
  /(?:d[üu]zeltme\s+gerekmemektedir|d[üu]zeltme\s+gerekmez|kural[ıi]na\s+uygundur|ihlal\s+de[ğg]ildir|no\s+fix\s+needed)/i;

function isSelfContradictoryNoFixIssue(issue: QualityAuditIssue): boolean {
  const maybeSuggestion = (issue as QualityAuditIssue & { suggestion?: string }).suggestion || '';
  const combined = `${issue.fixHint || ''} || ${maybeSuggestion} || ${issue.evidence || ''}`.normalize('NFC');
  return SELF_CONTRADICTORY_NO_FIX_RE.test(combined);
}

const TURKISH_CONFUSABLE_GROUPS: ReadonlyArray<ReadonlySet<string>> = [
  new Set(['i', 'İ', 'I', 'ı']),
  new Set(['o', 'O', 'ö', 'Ö']),
  new Set(['u', 'U', 'ü', 'Ü']),
  new Set(['c', 'C', 'ç', 'Ç']),
  new Set(['g', 'G', 'ğ', 'Ğ']),
  new Set(['s', 'S', 'ş', 'Ş']),
];

function areTurkishDotOrCaseConfusableChars(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.toLocaleLowerCase('tr-TR') === b.toLocaleLowerCase('tr-TR')) return true;
  for (const grp of TURKISH_CONFUSABLE_GROUPS) {
    if (grp.has(a) && grp.has(b)) return true;
  }
  return false;
}

function isSingleTurkishDiacriticOrCaseDiff(left: string, right: string): boolean {
  const a = Array.from(left.normalize('NFC'));
  const b = Array.from(right.normalize('NFC'));
  if (a.length === 0 || a.length !== b.length) return false;
  let diffCount = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      if (!areTurkishDotOrCaseConfusableChars(a[i], b[i])) return false;
      diffCount += 1;
    }
  }
  return diffCount >= 1 && diffCount <= 2;
}

const GENUINE_TEXT_DEFECT_SIGNAL_RE =
  /(ingilizce|english|yabancı|foreign|placeholder|lorem\s+ipsum|mojibake|kodlama|taşma|taşmış|ekrandan\s+taş|çakış|üst\s+üste|kontrast|okunmaz|okunamıyor|silik|filigran|watermark|plaket|plaque)/i;

const SINGLE_LETTER_TR_NITPICK_RE =
  /(?:küçük\s+['"]?[iıouüö]['"]?|büyük\s+['"]?[İIOUÜÖ]['"]?|noktas[ıi]z\s+['"]?I['"]?|noktal[ıi]\s+['"]?İ['"]?|['"]?[iıİI]['"]?\s+yerine\s+['"]?[İIiı]['"]?|['"]?[oOöÖ]['"]?\s+yerine\s+['"]?[ÖöOo]['"]?|['"]?[uUüÜ]['"]?\s+yerine\s+['"]?[ÜüUu]['"]?|harf\s+büyük|büyük[/-]küçük\s+harf)/i;

function isHallucinatedTurkishDotVisionIssue(
  issue: QualityAuditIssue,
  htmlVisibleText?: string
): boolean {
  if (issue.source !== 'vision' || issue.category !== 'turkish_text') return false;
  const combined = `${issue.visualObservation} ${issue.evidence} ${issue.fixHint}`;
  if (GENUINE_TEXT_DEFECT_SIGNAL_RE.test(combined)) return false;

  const pairs = extractCorrectionPairsFromText(combined);
  const diacriticPairs = pairs.filter((p) => isSingleTurkishDiacriticOrCaseDiff(p.left, p.right));
  const isNitpick = diacriticPairs.length > 0 || SINGLE_LETTER_TR_NITPICK_RE.test(combined);
  if (!isNitpick) return false;

  // If real HTML visible text exists on disk/inline, check whether the claimed typo REALLY exists there.
  const cleanHtmlText = String(htmlVisibleText || '').normalize('NFC');
  if (cleanHtmlText.length > 0 && diacriticPairs.length > 0) {
    const anyClaimedTypoExistsInSource = diacriticPairs.some(
      (p) => p.left.length >= 2 && cleanHtmlText.includes(p.left)
    );
    if (anyClaimedTypoExistsInSource) {
      // Verified against real HTML source -> keep!
      return false;
    }
    // Claimed typo does NOT exist in HTML source -> definite Vision pixel hallucination -> filter!
    return true;
  }

  // Per Rule C: pure Vision single-letter İ/I/ı/i/Ö/O/Ü/U pixel nitpicks are banned.
  return true;
}

interface YearSpan {
  start: number;
  end: number;
  label: string;
}

const NAMED_EPOCH_SPANS: Array<{ re: RegExp; start: number; end: number; label: string }> = [
  { re: /\b(?:günümüz|modern\s+çağ|çağdaş|bugün|21\.?\s*yüzyıl|21\.?\s*yy)\b/i, start: 1980, end: 2035, label: 'modern' },
  { re: /\b(?:20\.?\s*yüzyıl|20\.?\s*yy|modern\s+arkeoloji|199\d|20[0-2]\d)\b/i, start: 1901, end: 2000, label: '20c' },
  { re: /\b(?:19\.?\s*yüzyıl|19\.?\s*yy)\b/i, start: 1801, end: 1900, label: '19c' },
  { re: /\b(?:osmanlı|rönesans|yeni\s*çağ)\b/i, start: 1300, end: 1922, label: 'ottoman_early_modern' },
  { re: /\b(?:orta\s*çağ|selçuklu|bizans|haçlı|endülüs|abbasi|emevi|islam\s+altın\s+çağ)\b/i, start: 500, end: 1500, label: 'medieval' },
  { re: /\b(?:roma\s+imparator|antik\s+roma|antik\s+yunan|helenistik|demir\s+çağı)\b/i, start: -1200, end: 500, label: 'classical_iron' },
  { re: /\b(?:sümer|babil|asur|akad|ziggurat|çivi\s+yazı|tunç\s+çağı|hitit|kenan|fenike|ugarit|mısır\s+piramit|firavun)\b/i, start: -3800, end: -1200, label: 'bronze_mesopotamia' },
  { re: /\b(?:çatalhöyük|kalkolitik|geç\s+neolitik|çanak\s+çömlekli\s+neolitik)\b/i, start: -7500, end: -4500, label: 'late_neolithic' },
  { re: /\b(?:göbeklitepe|karahantepe|taş\s+tepeler|çanak\s+çömleksiz\s+neolitik|ppn[ab]?)\b/i, start: -10000, end: -8000, label: 'ppn' },
];

function extractEraSpans(text: string): YearSpan[] {
  const src = String(text || '');
  if (!src.trim()) return [];
  const spans: YearSpan[] = [];

  // BCE ranges & single years: M.Ö. 9600–8200 / MÖ 3500 / BC 7400
  const bceRangeRe = /(?:M\.?\s*Ö\.?|BCE?)\s*(\d{3,5})(?:\s*[-–—]\s*(\d{3,5}))?/giu;
  let m: RegExpExecArray | null;
  while ((m = bceRangeRe.exec(src)) !== null) {
    const y1 = -parseInt(m[1], 10);
    const y2 = m[2] ? -parseInt(m[2], 10) : y1;
    spans.push({ start: Math.min(y1, y2), end: Math.max(y1, y2), label: m[0] });
  }

  // CE ranges & single years: M.S. 1453 / MS 600–1200
  const ceRangeRe = /(?:M\.?\s*S\.?|AD|CE)\s*(\d{1,4})(?:\s*[-–—]\s*(\d{1,4}))?/giu;
  while ((m = ceRangeRe.exec(src)) !== null) {
    const y1 = parseInt(m[1], 10);
    const y2 = m[2] ? parseInt(m[2], 10) : y1;
    spans.push({ start: Math.min(y1, y2), end: Math.max(y1, y2), label: m[0] });
  }

  // Named universal epochs
  for (const epoch of NAMED_EPOCH_SPANS) {
    if (epoch.re.test(src)) {
      spans.push({ start: epoch.start, end: epoch.end, label: epoch.label });
    }
  }

  return spans;
}

function areYearSpansClearlyDisjoint(a: YearSpan, b: YearSpan, minGapYears = 400): boolean {
  return a.end + minGapYears < b.start || b.end + minGapYears < a.start;
}

const MODERN_LEAK_IN_ANCIENT_RE =
  /(akıllı\s+telefon|cep\s+telefon|telefon|kot\s+pantolon|otomobil|araba|kamyon|plastik\s+şişe|elektrik\s+dire|neon\s+tabela|güneş\s+gözlüğ|uçak|helikopter|turist\s+grub|gökdelen|asphalt|asfalt\s+yol|smartphone|jeans)/i;

const MAIN_ANCHOR_ENFORCEMENT_RE =
  /(ana\s+dönem|dönem\s+aralığ|dönem\s+çıpa|çıpa\s+kart|era\s*anchor|bu\s+dönemde\s+(?:henüz\s+)?yok|henüz\s+icat\s+edil|neolitik\s+dönem|çanak\s+çömleksiz|avcı[-\s]toplayıcı\s+dönem|9600|8200|10000)/i;

function isCrossEraFalseAnachronism(
  issue: QualityAuditIssue,
  scene: AuditTimelineScene,
  eraAnchor?: EraAnchorSheet | null
): boolean {
  if (issue.source !== 'vision' || issue.category !== 'anachronism') return false;
  if (!eraAnchor?.era) return false;

  const anchorSpans = extractEraSpans(eraAnchor.era);
  if (anchorSpans.length === 0) return false;

  const sceneContextText = [
    issue.sceneEffectiveEra || '',
    scene.era || '',
    scene.cleanTitle || '',
    scene.title || '',
    scene.matchedExcerpt || '',
    scene.transcriptSnippet || '',
  ].join(' ');
  const sceneSpans = extractEraSpans(sceneContextText);
  if (sceneSpans.length === 0) return false;

  // Check if scene clearly shifts to an era disjoint from the main anchor era
  const shiftedSpans = sceneSpans.filter((scSpan) =>
    anchorSpans.every((ancSpan) => areYearSpansClearlyDisjoint(scSpan, ancSpan, 400))
  );
  if (shiftedSpans.length === 0) return false;

  const combinedIssue = `${issue.visualObservation} ${issue.evidence} ${issue.fixHint}`;

  // If the scene's shifted era is still pre-modern (e.g. Sumer 3500 BCE) and the finding reports
  // an unmistakable modern leak (smartphone, car, jeans, plastic), KEEP the finding!
  const sceneIsPreModern = shiftedSpans.every((sp) => sp.end < 1850);
  if (sceneIsPreModern && MODERN_LEAK_IN_ANCIENT_RE.test(combinedIssue)) {
    return false;
  }

  // Extract concrete year numbers mentioned in anchor era (e.g. "9600", "8200")
  const anchorYears = (eraAnchor.era.match(/\b\d{3,5}\b/g) || []).filter((y) => y.length >= 3);
  const citesAnchorYear = anchorYears.some((y) => combinedIssue.includes(y));
  const citesAnchorEnforcement = MAIN_ANCHOR_ENFORCEMENT_RE.test(combinedIssue);

  // Also check if the issue objects to a core keyword explicitly present in the scene's own context
  const sceneTokens = new Set(
    normalizeForKey(sceneContextText)
      .split(' ')
      .filter((t) => t.length >= 5)
  );
  const issueTokens = normalizeForKey(combinedIssue)
    .split(' ')
    .filter((t) => t.length >= 5);
  const objectsToSceneOwnSubject = issueTokens.some(
    (tok) =>
      sceneTokens.has(tok) &&
      /(ziggurat|sümer|çatalhöyük|babil|asur|piramit|çivi|tapınak|ibadethane|cami|kilise|sinagog|arkeolog|kazı|modern|günümüz|roma|osmanlı|selçuklu|bizans|tunç|demir)/i.test(
        tok
      )
  );

  return citesAnchorYear || citesAnchorEnforcement || objectsToSceneOwnSubject;
}

const YT_SAFETY_MISSING_VIOLENCE_COMPLAINT_RE =
  /(?:b[ıi][çc]ak(?:lar)?|kan(?:l[ıi])?|[çc]ocuk\s+kurban[ıi]?|[şs]iddet|infaz|bo[ğg]azlama|kesim|han[çc]er)[\s\S]{0,60}(?:g[öo]r[üu]nm[üu]yor|g[öo]sterilmemi[şs]|yok(?:tur)?|eksik|bulunmuyor|yer\s+alm[ıi]yor|tasvir\s+edilmemi[şs])|(?:g[öo]rselde\s+(?:hi[çc]\s+)?(?:b[ıi][çc]ak|kan|[çc]ocuk|[şs]iddet)\s+(?:yok|g[öo]r[üu]nm[üu]yor|eksik|bulunmuyor))/i;

const YT_SAFETY_ACTUAL_VIOLENCE_SHOWN_RE =
  /(?:kanl[ıi]\s+b[ıi][çc]ak|b[ıi][çc]ak\s+(?:g[öo]steriliyor|g[öo]r[üu]n[üu]yor|tutuyor|u[çc]u)|g[öo]rselde[^.!?\n]{0,36}(?:b[ıi][çc]ak|kan)\s+(?:g[öo]steriliyor|g[öo]r[üu]n[üu]yor|var\b)|kan\s+(?:g[öo]steriliyor|g[öo]r[üu]n[üu]yor|ak[ıi]yor)|[çc]ocuk\s+(?:kurban\s+edilirken|ba[ğg]lanm[ıi][şs]|a[ğg]l[ıi]yor)|[şs]iddet\s+(?:i[çc]eriyor|g[öo]steriliyor))/i;

function isYoutubeSafetySymbolicFalsePositive(issue: QualityAuditIssue): boolean {
  if (issue.source !== 'vision') return false;
  const combined = `${issue.visualObservation} || ${issue.evidence} || ${issue.fixHint}`.normalize('NFC');
  if (YT_SAFETY_ACTUAL_VIOLENCE_SHOWN_RE.test(combined)) return false;
  return YT_SAFETY_MISSING_VIOLENCE_COMPLAINT_RE.test(combined);
}

const SYSTEM_HUD_ELEMENT_MENTION_RE =
  /(?:(?:sa[ğg]|sol)\s+[üu]st\s+k[öo][şs]e(?:de|deki)?\s+(?:(?:tarih|konum|d[öo]nem|k[üu][çc][üu]k|belgesel|k[ıi]sa)\s+){0,4}(?:rozet|etiket|kutu|yaz[ıi])|["'«„“`']?SONU[ÇC]["'»“”`']?\s*(?:band[ıi]|kutusu|etiketi|[şs]eridi)|k[ıi]rm[ıi]z[ıi]\s+(?:[üu]st[üu]\s+[çc]izili|[çc]izgi|strikethrough)|[üu]st[üu]\s+[çc]izili\s+(?:eski|yanl[ıi][şs]|tez|metin)|strikethrough)/i;

const SYSTEM_HUD_FALSE_ALARM_CLAIM_RE =
  /(?:filigran|watermark|glitch|bozuk\s+ai|kopuk\s+kutu|hatal[ıi]\s+[çc]izgi|istenmeyen\s+etiket|yabanc[ıi]\s+kutu|ekran\s+hatas[ıi]|artefakt|artifact)/i;

function isSystemHudDesignFalsePositive(issue: QualityAuditIssue): boolean {
  if (issue.source !== 'vision') return false;
  const combined = `${issue.visualObservation} || ${issue.evidence} || ${issue.fixHint}`.normalize('NFC');
  return (
    SYSTEM_HUD_ELEMENT_MENTION_RE.test(combined) &&
    SYSTEM_HUD_FALSE_ALARM_CLAIM_RE.test(combined)
  );
}

const CRYSTAL_PALACE_SCENE_RE =
  /(?:sebe\s+melikesi|belk[ıi]s|billur\s+k[öo][şs]k|s[üu]leyman[\s'’]*[ıi]n\s+saray[ıi]|queen\s+of\s+sheba|crystal\s+palace)/i;

const CRYSTAL_PALACE_GLASS_FLOOR_ANACHRONISM_RE =
  /(?:modern\s+(?:cam|mimari|zemin|taban)|cam\s*(?:taban|zemin|d[öo][şs]eme)|billur\s*(?:taban|zemin)|[şs]effaf\s*(?:cam|zemin|taban)|glass\s+floor)/i;

function isCrystalPalaceAnachronismExemption(
  issue: QualityAuditIssue,
  scene: AuditTimelineScene
): boolean {
  if (issue.source !== 'vision' || issue.category !== 'anachronism') return false;
  const sceneContext = [
    scene.cleanTitle || '',
    scene.title || '',
    scene.matchedExcerpt || '',
    scene.transcriptSnippet || '',
    scene.visualPrompt || '',
  ].join(' ');
  const combinedIssue = `${issue.visualObservation} || ${issue.evidence} || ${issue.fixHint}`.normalize('NFC');
  const isCrystalPalaceContext =
    CRYSTAL_PALACE_SCENE_RE.test(sceneContext) || CRYSTAL_PALACE_SCENE_RE.test(combinedIssue);
  if (!isCrystalPalaceContext) return false;
  return CRYSTAL_PALACE_GLASS_FLOOR_ANACHRONISM_RE.test(combinedIssue);
}

export function postFilterVisionIssues(params: {
  issues: QualityAuditIssue[];
  scene: AuditTimelineScene;
  eraAnchor?: EraAnchorSheet | null;
  htmlVisibleText?: string;
}): {
  kept: QualityAuditIssue[];
  filtered: Array<{
    issue: QualityAuditIssue;
    reason:
      | 'no_op'
      | 'no_fix_needed'
      | 'vision_tr_diacritic'
      | 'cross_era_anchor'
      | 'youtube_safety_symbolic_exemption'
      | 'system_hud_design_exemption'
      | 'crystal_palace_iconography_exemption';
  }>;
} {
  const kept: QualityAuditIssue[] = [];
  const filtered: Array<{
    issue: QualityAuditIssue;
    reason:
      | 'no_op'
      | 'no_fix_needed'
      | 'vision_tr_diacritic'
      | 'cross_era_anchor'
      | 'youtube_safety_symbolic_exemption'
      | 'system_hud_design_exemption'
      | 'crystal_palace_iconography_exemption';
  }> = [];

  for (const issue of params.issues) {
    if (isSelfContradictoryNoFixIssue(issue)) {
      filtered.push({ issue, reason: 'no_fix_needed' });
      continue;
    }
    if (isNoOpSelfRepeatingIssue(issue)) {
      filtered.push({ issue, reason: 'no_op' });
      continue;
    }
    if (isHallucinatedTurkishDotVisionIssue(issue, params.htmlVisibleText)) {
      filtered.push({ issue, reason: 'vision_tr_diacritic' });
      continue;
    }
    if (isCrossEraFalseAnachronism(issue, params.scene, params.eraAnchor)) {
      filtered.push({ issue, reason: 'cross_era_anchor' });
      continue;
    }
    if (isYoutubeSafetySymbolicFalsePositive(issue)) {
      filtered.push({ issue, reason: 'youtube_safety_symbolic_exemption' });
      continue;
    }
    if (isSystemHudDesignFalsePositive(issue)) {
      filtered.push({ issue, reason: 'system_hud_design_exemption' });
      continue;
    }
    if (isCrystalPalaceAnachronismExemption(issue, params.scene)) {
      filtered.push({ issue, reason: 'crystal_palace_iconography_exemption' });
      continue;
    }
    kept.push(issue);
  }

  return { kept, filtered };
}

async function readExistingReport(projectDir: string): Promise<QualityAuditReport | null> {
  const reportPath = resolveInsideDir(projectDir, 'qa_audit_report.json');
  if (!reportPath || !fs.existsSync(reportPath)) return null;
  try {
    return await readJsonWithRetry<QualityAuditReport>(reportPath);
  } catch {
    return null;
  }
}

async function readExistingEraAnchor(projectDir: string): Promise<EraAnchorSheet | null> {
  const anchorPath = resolveInsideDir(projectDir, 'era_anchor.json');
  if (!anchorPath || !fs.existsSync(anchorPath)) return null;
  try {
    const raw = await readJsonWithRetry<Record<string, unknown>>(anchorPath);
    if (raw && typeof raw === 'object' && typeof raw.era === 'string') {
      return normalizeEraAnchorSheet(raw);
    }
  } catch {
    // ignore
  }
  return null;
}

export async function readQualityAuditState(projectDir: string): Promise<{
  report: QualityAuditReport | null;
  eraAnchor: EraAnchorSheet | null;
}> {
  const [report, eraAnchor] = await Promise.all([
    readExistingReport(projectDir),
    readExistingEraAnchor(projectDir),
  ]);
  return {
    report,
    eraAnchor: eraAnchor || report?.eraAnchor || null,
  };
}

export async function runQualityAudit(options: RunQualityAuditOptions): Promise<QualityAuditReport> {
  const {
    projectDir,
    projectSlug,
    scope = 'all',
    sceneIndices,
    forceRefreshAnchor = false,
    localOnly = false,
    skipAutoHeal = false,
    llmInvoker,
    visionInvoker,
    parserHooks,
    harnessesDir,
    tempDir,
    hydrogenCircuitCooldownMs = QA_HYDROGEN_CIRCUIT_COOLDOWN_MS,
    nowFn = () => Date.now(),
    signal,
    onProgress,
  } = options;

  const timelinePath = resolveInsideDir(projectDir, 'timeline.json');
  let timeline = options.timeline;
  if (!timeline) {
    if (!timelinePath || !fs.existsSync(timelinePath)) {
      throw new Error(`Proje timeline.json dosyası bulunamadı (${projectSlug}).`);
    }
    timeline = await readJsonWithRetry<AuditTimelineDocument>(timelinePath);
  }

  // v5.0.0 Step 0: Zero-Click Safe Auto-Heal (100% deterministic, reversible, 0 LLM, NO blind media swap)
  let autoHealSummary: ZeroClickAutoHealSummary | undefined;
  const autoHealedKeys = new Set<string>();
  if (!skipAutoHeal && timelinePath && fs.existsSync(timelinePath)) {
    try {
      const healRes = await runZeroClickSafeAutoHeal({
        projectDir,
        projectSlug,
        timeline,
        sfxLibraryDir: options.sfxLibraryDir,
      });
      if (healRes.healedCount > 0) {
        autoHealSummary = healRes;
        for (const item of healRes.items) {
          autoHealedKeys.add(`${item.sceneIndex}:${item.kind}`);
        }
        // Reload healed timeline so pre-audit & vision audit inspect the freshly healed state
        timeline = await readJsonWithRetry<AuditTimelineDocument>(timelinePath);
      }
    } catch {
      // Auto-heal never blocks the audit
    }
  }

  const scenes = Array.isArray(timeline.scenes) ? timeline.scenes : [];
  const targetIndices = selectTargetSceneIndices(scenes, scope, sceneIndices);
  const startedAt = nowFn();

  const auditMode: 'local' | 'ai' = localOnly ? 'local' : 'ai';

  const emitProgress = (patch: Partial<QualityAuditProgress>) => {
    if (!onProgress) return;
    const totalScenes =
      typeof patch.totalScenes === 'number'
        ? patch.totalScenes
        : typeof patch.total === 'number'
          ? patch.total
          : targetIndices.length;
    const scannedCount =
      typeof patch.scannedCount === 'number'
        ? patch.scannedCount
        : typeof patch.checked === 'number'
          ? patch.checked
          : 0;
    const percent =
      typeof patch.percent === 'number'
        ? Math.min(100, Math.max(0, Math.round(patch.percent)))
        : totalScenes > 0
          ? Math.min(100, Math.max(0, Math.round((scannedCount / totalScenes) * 100)))
          : patch.running === false
            ? 100
            : 0;
    const elapsedSec =
      typeof patch.elapsedSec === 'number'
        ? Math.max(0, Math.round(patch.elapsedSec))
        : Math.max(0, Math.round((nowFn() - startedAt) / 1000));
    const stageLabelTr = patch.stageLabelTr ?? patch.stage;

    onProgress({
      running: true,
      mode: patch.mode ?? auditMode,
      checked: scannedCount,
      total: totalScenes,
      scannedCount,
      totalScenes,
      percent,
      elapsedSec,
      currentScene: null,
      startedAt,
      etaSec: null,
      error: null,
      errorCode: null,
      cancelled: false,
      ...patch,
      stageLabelTr,
    });
  };

  // Preserve previous dismissed marks if any
  const prevReport = await readExistingReport(projectDir);
  const previousDismissedById = new Map<string, boolean>();
  if (prevReport && Array.isArray(prevReport.issues)) {
    for (const iss of prevReport.issues) {
      if (iss.dismissed) {
        previousDismissedById.set(iss.id, true);
      }
    }
  }

  // Step 1: Zero-quota deterministic pre-audit (local checks + production & audio health)
  emitProgress({
    checked: 0,
    total: targetIndices.length,
    scannedCount: 0,
    totalScenes: targetIndices.length,
    percent: 0,
    stage: localOnly
      ? 'Lokal ön-tarama başlatılıyor (medya, kare ve ses sağlığı)...'
      : 'Lokal ön-kontroller ve üretim sağlığı taranıyor...',
  });

  let localSceneLastStartMs = nowFn();
  let avgLocalSceneMs: number | null = null;
  let lastLocalScannedCount = 0;

  const { issues: localIssues, productionAudit } = await runDeterministicPreAudit({
    projectDir,
    timeline,
    targetIndices,
    sfxLibraryDir: options.sfxLibraryDir,
    brandMusicDir: options.brandMusicDir,
    checkRenderedOutputMp4: options.checkRenderedOutputMp4,
    signal,
    onSceneProgress: (info) => {
      if (info.phase === 'start') {
        localSceneLastStartMs = nowFn();
        const remaining = Math.max(1, info.totalScenes - info.scannedCount);
        const etaSec =
          avgLocalSceneMs !== null
            ? Math.max(1, Math.round((avgLocalSceneMs * remaining) / 1000))
            : null;
        const label = localOnly
          ? `Lokal ön-tarama: Sahne #${info.orderNumber} taranıyor...`
          : `Lokal ön-kontrol: Sahne #${info.orderNumber} inceleniyor...`;
        emitProgress({
          checked: info.scannedCount,
          total: info.totalScenes,
          scannedCount: info.scannedCount,
          totalScenes: info.totalScenes,
          currentScene: info.orderNumber,
          currentSceneTitle: info.sceneTitle,
          etaSec,
          stage: label,
          stageLabelTr: label,
        });
      } else {
        lastLocalScannedCount = info.scannedCount;
        const elapsedSceneMs = Math.max(50, nowFn() - localSceneLastStartMs);
        avgLocalSceneMs =
          avgLocalSceneMs === null
            ? elapsedSceneMs
            : avgLocalSceneMs * 0.65 + elapsedSceneMs * 0.35;
        const remaining = Math.max(0, info.totalScenes - info.scannedCount);
        const etaSec =
          remaining === 0
            ? 0
            : Math.max(1, Math.round((avgLocalSceneMs * remaining) / 1000));
        const label = localOnly
          ? `Lokal ön-tarama: Sahne #${info.orderNumber} tamamlandı (${info.scannedCount}/${info.totalScenes})`
          : `Lokal ön-kontrol: ${info.scannedCount}/${info.totalScenes} sahne tarandı`;
        emitProgress({
          checked: info.scannedCount,
          total: info.totalScenes,
          scannedCount: info.scannedCount,
          totalScenes: info.totalScenes,
          currentScene: info.orderNumber,
          currentSceneTitle: info.sceneTitle,
          etaSec,
          stage: label,
          stageLabelTr: label,
        });
      }
    },
  });

  if (localOnly) {
    const wasCancelled = Boolean(signal?.aborted);
    const existingAnchor = await readExistingEraAnchor(projectDir);
    const dedupedLocal = dedupeAndSortIssues(localIssues, previousDismissedById);
    const { kept: mergedIssues, suppressedCount: noiseSuppressedCount } =
      filterNoiseIssuesForDirectorReport({
        issues: dedupedLocal,
        autoHealedKeys,
      });
    const auditedLocalCount = wasCancelled ? lastLocalScannedCount : targetIndices.length;
    const report: QualityAuditReport = {
      auditedAt: new Date().toISOString(),
      scope,
      localOnly: true,
      eraAnchor: existingAnchor,
      stats: computeQualityAuditStats({
        totalScenes: scenes.length,
        auditedScenes: auditedLocalCount,
        skippedScenesCount: Math.max(0, targetIndices.length - auditedLocalCount),
        issues: mergedIssues,
      }),
      skippedScenes: [],
      issues: mergedIssues,
      productionAudit,
      ...(wasCancelled
        ? {
            partial: true,
            stoppedReason: 'Lokal ön-tarama kullanıcı tarafından iptal edildi.',
            errorCode: 'QA_AUDIT_CANCELLED',
          }
        : {}),
      ...(autoHealSummary ? { autoHeal: autoHealSummary } : {}),
      ...(noiseSuppressedCount > 0 ? { noiseSuppressedCount } : {}),
    };

    const reportPath = resolveInsideDir(projectDir, 'qa_audit_report.json');
    if (reportPath) {
      await withProjectTimelineLock(projectSlug, async () => {
        await writeJsonFileAtomic(reportPath, report);
      });
    }

    emitProgress({
      running: false,
      checked: auditedLocalCount,
      total: targetIndices.length,
      scannedCount: auditedLocalCount,
      totalScenes: targetIndices.length,
      percent: wasCancelled
        ? targetIndices.length > 0
          ? Math.round((auditedLocalCount / targetIndices.length) * 100)
          : 0
        : 100,
      currentScene: null,
      etaSec: 0,
      cancelled: wasCancelled,
      errorCode: wasCancelled ? 'QA_AUDIT_CANCELLED' : null,
      stage: wasCancelled ? 'Lokal ön-tarama iptal edildi.' : 'Lokal ön-tarama tamamlandı.',
      stageLabelTr: wasCancelled ? 'Lokal ön-tarama iptal edildi.' : 'Lokal ön-tarama tamamlandı.',
    });

    return report;
  }

  // Step 2: Ensure universal Era & Domain Anchor Sheet
  let eraAnchor: EraAnchorSheet | null = null;
  let lastModelUsed = '';
  const skippedScenes: QualityAuditSkippedScene[] = [];
  const visionIssues: QualityAuditIssue[] = [];
  let auditedVisionCount = 0;
  let partial = false;
  let stoppedReason: string | undefined;
  let errorCode: string | undefined;

  emitProgress({
    checked: 0,
    total: targetIndices.length,
    stage: 'Dönem & Alan Çıpa Kartı hazırlanıyor...',
  });

  try {
    const anchorRes = await ensureEraAnchorSheet({
      projectDir,
      projectSlug,
      timeline,
      forceRefresh: forceRefreshAnchor,
      llmInvoker,
      parserHooks,
      harnessesDir,
      signal,
    });
    eraAnchor = anchorRes.eraAnchor;
    if (eraAnchor.modelUsed) lastModelUsed = eraAnchor.modelUsed;
  } catch (err) {
    if (isAbortOrCancelError(err) || signal?.aborted) {
      partial = true;
      stoppedReason = 'Denetim kullanıcı tarafından iptal edildi.';
      errorCode = 'QA_AUDIT_CANCELLED';
    } else if (isFlashApprovalRequiredError(err)) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Hydrogen ve Colab meşgul; kullanıcı onayı olmadan Flash kullanılmadı.';
      partial = true;
      stoppedReason = msg;
      errorCode = 'FLASH_APPROVAL_REQUIRED';
      const mergedIssues = dedupeAndSortIssues(localIssues, previousDismissedById);
      const report: QualityAuditReport = {
        auditedAt: new Date().toISOString(),
        scope,
        eraAnchor: await readExistingEraAnchor(projectDir),
        stats: computeQualityAuditStats({
          totalScenes: scenes.length,
          auditedScenes: 0,
          skippedScenesCount: targetIndices.length,
          issues: mergedIssues,
        }),
        skippedScenes: targetIndices.map((idx) => ({
          sceneIndex: idx,
          orderNumber: scenes[idx]?.orderNumber ?? idx + 1,
          reason: 'FLASH_APPROVAL_REQUIRED nedeniyle durduruldu',
        })),
        issues: mergedIssues,
        partial: true,
        stoppedReason,
        errorCode,
      };
      const reportPath = resolveInsideDir(projectDir, 'qa_audit_report.json');
      if (reportPath) {
        await withProjectTimelineLock(projectSlug, async () => {
          await writeJsonFileAtomic(reportPath, report);
        });
      }
      emitProgress({
        running: false,
        checked: 0,
        total: targetIndices.length,
        currentScene: null,
        etaSec: null,
        error: msg,
        errorCode: 'FLASH_APPROVAL_REQUIRED',
      });
      return report;
    } else {
      throw err;
    }
  }

  // Step 3: Two-Stage Forensic Vision Audit per scene (with 90s Hydrogen Circuit Breaker + v4.9.0 Bounded Gemini Concurrency / Strict Colab Concurrency=1)
  if (!stoppedReason && visionInvoker) {
    const qaSystemInstruction = loadHarness('qa_auditor', undefined, {
      baseDir: harnessesDir,
    });
    const parseArr = parserHooks?.parseJsonArray || fallbackParseJsonArray;
    const anchorJsonCompact = JSON.stringify(eraAnchor || {});
    const requestedVisionConcurrency = Math.max(
      1,
      Math.min(3, Math.floor(Number(options.visionConcurrency) || 1))
    );
    let avgSceneMs: number | null = null;
    let consecutiveHydrogenBusyFallback = 0;
    let hydrogenCooldownUntil = 0;
    let completedVisionIdxCount = 0;
    let stopAllWorkers = false;
    let colabSerialTail: Promise<void> = Promise.resolve();

    const withColabSerialLock = async <T>(fn: () => Promise<T>): Promise<T> => {
      const prev = colabSerialTail;
      let release!: () => void;
      colabSerialTail = new Promise<void>((res) => {
        release = res;
      });
      await prev;
      try {
        return await fn();
      } finally {
        release();
      }
    };

    const runSingleSceneVision = async (sceneIndex: number, workerSlot: number): Promise<void> => {
      if (stopAllWorkers) {
        if (errorCode === 'FLASH_APPROVAL_REQUIRED') {
          skippedScenes.push({
            sceneIndex,
            orderNumber: scenes[sceneIndex]?.orderNumber ?? sceneIndex + 1,
            reason: 'FLASH_APPROVAL_REQUIRED nedeniyle durduruldu',
          });
        }
        return;
      }
      if (signal?.aborted) {
        partial = true;
        stoppedReason = 'Denetim kullanıcı tarafından iptal edildi.';
        errorCode = 'QA_AUDIT_CANCELLED';
        stopAllWorkers = true;
        return;
      }

      const scene = scenes[sceneIndex];
      const orderNumber = typeof scene?.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
      const sceneTitle = String(scene?.cleanTitle || scene?.title || `Sahne #${orderNumber}`).trim();
      const remaining = Math.max(1, targetIndices.length - completedVisionIdxCount);
      const etaSec =
        avgSceneMs !== null
          ? Math.max(1, Math.round((avgSceneMs * remaining) / (1000 * requestedVisionConcurrency)))
          : null;

      emitProgress({
        checked: completedVisionIdxCount,
        total: targetIndices.length,
        currentScene: orderNumber,
        currentSceneTitle: sceneTitle,
        etaSec,
        stage: `Sahne #${orderNumber} adli Vision taraması yapılıyor${
          requestedVisionConcurrency > 1 ? ` (${requestedVisionConcurrency}x Gemini havuzu)` : ''
        }...`,
      });

      const sceneStart = Date.now();
      const target = resolveSceneMediaTarget(projectDir, scene, sceneIndex);
      if (!target.absPath || target.sizeBytes === 0 || target.mediaKind === 'none') {
        skippedScenes.push({
          sceneIndex,
          orderNumber,
          reason: 'Görsel/video karesi bulunamadığı için Vision taraması atlandı.',
        });
        completedVisionIdxCount += 1;
        return;
      }

      const isVideoOrMotionMp4 = target.mediaKind === 'video';

      // v4.9.8: For BOTH rendered animation MP4s AND external videos, compose a single compact
      // 3x1 horizontal contact strip (Start 15% | Mid 50% | End 92%) and send identically to
      // BOTH `gemini-4-hydrogen` AND `Colab (qwen4:latest)` Vision QA routes!
      const frame = isVideoOrMotionMp4
        ? await extractSceneAuditContactStrip3x1({
            filePath: target.absPath,
            tempDir,
          })
        : await extractSceneAuditFrame({
            filePath: target.absPath,
            mediaKind: 'image',
            tempDir,
          });
      const additionalImages: QualityAuditVisionImagePart[] = [];

      if (!frame) {
        skippedScenes.push({
          sceneIndex,
          orderNumber,
          reason: 'FFmpeg ile kare çıkarılamadı.',
        });
        completedVisionIdxCount += 1;
        return;
      }

      const narration = String(
        scene.matchedExcerpt || scene.transcriptSnippet || scene.cleanTitle || ''
      )
        .trim()
        .slice(0, 700);
      const visualType = resolveSceneVisualType(scene, target);
      const isInfographicOrHud =
        visualType === 'custom_html' ||
        visualType.startsWith('motion_graphic') ||
        target.isCustomHtml;

      const assignedSfxLabel = scene.muteAutoSfx
        ? 'SESSİZ (muteAutoSfx=true)'
        : String(scene.customSfx?.label || scene.customSfx?.path || scene.sfx || '').trim() ||
          'otomatik/yok';
      const atmoFxLabel = String(scene.atmosphereFx || scene.atmosphereTag || '').trim() || 'yok';

      const promptLines = [
        `ERA_ANCHOR_SHEET: ${anchorJsonCompact}`,
        `SAHNE_BILGISI: sceneIndex=${sceneIndex}, orderNumber=${orderNumber}, title="${sceneTitle}", era="${scene.era || ''}", mediaType="${scene.mediaType || 'ai_image'}", visualType="${visualType}", atananSfx="${assignedSfxLabel}", atmosferFx="${atmoFxLabel}"`,
        `SAHNE_ANLATIMI: "${narration}"`,
        `SFX_GORSEL_UYUMU: Sahneye atanmış SFX (${assignedSfxLabel}) görselde gerçekten var olan fiziksel ortamla çelişiyorsa (örn. kuru/iç mekan/kayıkçı/heykel görselinde ateş veya yağmur sesi) bunu raporla ve kaldırılmasını öner.`,
        ...(isVideoOrMotionMp4
          ? [
              `COKLU_KARE_SERIDI_3x1: Bu görüntü sahnenin yatay 3x1 temas şerididir [SOL: Başlangıç %15 | ORTA: Orta %50 | SAĞ: Bitiş %92]. ÜÇ KAREDE DE (özellikle SAĞ bitiş karesinde): boş/tek-renk siyah veya koyu kahverengi ölü ekran, kenarları siyah kalıp ortada küçülmüş animasyon çerçevesi, 3D eğilmiş/yamulmuş veya bulanık metin/kart, alıntı kartında kopuk/sağa fırlamış kelimeler, kesilen/çakışan etiketler, bozuk AI yazıları ve deformasyonları titizlikle denetle!`,
            ]
          : []),
        ...(isInfographicOrHud
          ? [
              `INFOGRAFIK_MUAFIYETI: Bu sahne bir belgesel HUD/infografik katmanıdır (visualType="${visualType}"). Modern tipografi, başlık/tarih rozeti, harita veya zaman çizelgesini anakronizm sayma; saf tipografik motion_graphic şablonlarını fotoğraf/duble gibi raporlama; ancak boş/ölü ekran, küçülmüş siyah çerçeve, 3D yamulma/bulanıklık, kopuk alıntı kelimesi, kesik/çakışan başlık, İngilizce sızıntı veya yanlış ikonografi varsa mutlaka raporla.`,
            ]
          : []),
        `TALİMAT: Önce görseli Aşama 1 (Kör Adli Tarama) ile incele, sonra Aşama 2'de sahnenin KENDİ dönemi (sceneEffectiveEra) + EraAnchorSheet (ve varsa timelineEras[]) + anlatımıyla çapraz sorgula. Sahne başka bir çağa geçiyorsa ana dönem yasaklarını dayatma! Soyut/felsefi anlatım altındaki atmosferik B-Roll sahnelerine sahte "low_relevance" basma; yalnızca açık çelişki/kopukluk varsa bildir. Vision ile tek harflik Türkçe İ/I/ı/i/Ö/O/Ü/U tahmini veya kendini tekrarlayan no-op ('X' -> 'X') bulgu ASLA üretme; tüm alanlar %100 Türkçe olmalı (kesik anlatımı kusur sayma). Emin değilsen [] döndür; sahne başına en fazla ${QA_MAX_ISSUES_PER_SCENE} benzersiz bulgu döndür. Her nesnede "sceneIndex", "sceneEffectiveEra", "severity", "category", "visualObservation", "evidence", "fixHint" alanlarını doldur. Yalnızca geçerli JSON dizisi döndür.`,
      ];
      const prompt = promptLines.join('\n');

      const preferColabDirect = hydrogenCooldownUntil > nowFn();

      try {
        const invokePayload: QualityAuditVisionCallParams = {
          prompt,
          systemInstruction: qaSystemInstruction,
          imageBase64: frame.base64,
          imageMimeType: 'image/jpeg',
          ...(additionalImages.length > 0 ? { additionalImages } : {}),
          label: `qa_vision:${projectSlug}:s${orderNumber}`,
          allowFlashFallback: false,
          maxTokens: QA_VISION_MAX_TOKENS,
          hydrogenTimeoutMs: QA_HYDROGEN_TIMEOUT_MS,
          colabTimeoutMs: QA_COLAB_TIMEOUT_MS,
          preferColabDirect,
          ...(requestedVisionConcurrency > 1 ? { keyStartOffset: workerSlot } : {}),
          signal,
        };

        // Strictly serialize if Colab failover is active so Colab VRAM never receives >1 concurrent request!
        const visionRes = preferColabDirect
          ? await withColabSerialLock(() => visionInvoker(invokePayload))
          : await visionInvoker(invokePayload);

        if (visionRes.modelUsed) lastModelUsed = visionRes.modelUsed;

        // 90s Hydrogen Circuit Breaker state update
        if (!preferColabDirect) {
          const usedColab = Boolean(
            visionRes.modelUsed && /(colab|qwen|custom)/i.test(visionRes.modelUsed)
          );
          const usedFallbackFromHydrogen = Boolean(
            usedColab ||
              (visionRes.modelUsed &&
                visionRes.fallbackFrom &&
                /hydrogen/i.test(visionRes.fallbackFrom) &&
                !/hydrogen/i.test(visionRes.modelUsed))
          );
          const hydrogenHit503Or429 =
            visionRes.hydrogenFailedStatus === 503 ||
            visionRes.hydrogenFailedStatus === 429 ||
            Boolean(
              visionRes.fallbackFrom &&
                /hydrogen/i.test(visionRes.fallbackFrom) &&
                /(503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|timeout)/i.test(
                  visionRes.fallbackReason || ''
                )
            );
          if (usedFallbackFromHydrogen && hydrogenHit503Or429) {
            consecutiveHydrogenBusyFallback += 1;
            if (consecutiveHydrogenBusyFallback >= 2) {
              hydrogenCooldownUntil = nowFn() + Math.max(0, hydrogenCircuitCooldownMs);
              consecutiveHydrogenBusyFallback = 0;
            }
          } else if (!usedFallbackFromHydrogen) {
            consecutiveHydrogenBusyFallback = 0;
          }
        }

        const parsedRaw = parseArr<Record<string, unknown>>(visionRes.text || '[]');
        const sceneRawIssues: QualityAuditIssue[] = [];
        for (const item of parsedRaw) {
          if (!item || typeof item !== 'object') continue;
          const normalized = normalizeVisionIssue(item, sceneIndex, scene);
          if (normalized) {
            sceneRawIssues.push(normalized);
          }
        }

        // v4.5 Zero-Noise Post-Filter (no-op, Vision single-letter İ/I hallucination, cross-era shield)
        let sceneHtmlVisibleText = '';
        if (target.customHtmlPath) {
          try {
            sceneHtmlVisibleText = extractVisibleTextFromHtml(
              await fsp.readFile(target.customHtmlPath, 'utf-8')
            );
          } catch {
            sceneHtmlVisibleText = '';
          }
        } else if (target.inlineHtml) {
          sceneHtmlVisibleText = extractVisibleTextFromHtml(target.inlineHtml);
        }

        const { kept: postFilteredSceneIssues } = postFilterVisionIssues({
          issues: sceneRawIssues,
          scene,
          eraAnchor,
          htmlVisibleText: sceneHtmlVisibleText || undefined,
        });

        const cappedSceneIssues = dedupeAndCapSceneVisionIssues(
          postFilteredSceneIssues,
          QA_MAX_ISSUES_PER_SCENE
        );
        visionIssues.push(...cappedSceneIssues);
        auditedVisionCount += 1;
      } catch (err) {
        if (isAbortOrCancelError(err) || signal?.aborted) {
          partial = true;
          stoppedReason = 'Denetim kullanıcı tarafından iptal edildi.';
          errorCode = 'QA_AUDIT_CANCELLED';
          stopAllWorkers = true;
          return;
        }
        if (isFlashApprovalRequiredError(err)) {
          partial = true;
          stoppedReason =
            err instanceof Error
              ? err.message
              : 'Hydrogen ve Colab meşgul; kullanıcı onayı olmadan Flash kullanılmadı.';
          errorCode = 'FLASH_APPROVAL_REQUIRED';
          stopAllWorkers = true;
          skippedScenes.push({
            sceneIndex,
            orderNumber,
            reason: 'FLASH_APPROVAL_REQUIRED nedeniyle durduruldu',
          });
          return;
        }

        // Single-scene failure or CONTEXT_LENGTH_EXCEEDED: never crash the whole audit!
        partial = true;
        const reason = isContextLengthExceededError(err)
          ? 'CONTEXT_LENGTH_EXCEEDED: Sahne bağlam sınırını aştı, atlandı.'
          : err instanceof Error
            ? err.message.slice(0, 180)
            : 'Tekil sahne Vision hatası';
        skippedScenes.push({
          sceneIndex,
          orderNumber,
          reason,
        });
      } finally {
        completedVisionIdxCount += 1;
        const elapsed = Math.max(200, Date.now() - sceneStart);
        avgSceneMs = avgSceneMs === null ? elapsed : avgSceneMs * 0.6 + elapsed * 0.4;
      }
    };

    await runWithBoundedConcurrency(
      targetIndices,
      requestedVisionConcurrency,
      async (sceneIndex, _idx, workerSlot) => {
        await runSingleSceneVision(sceneIndex, workerSlot);
      },
      { signal }
    );
    skippedScenes.sort((a, b) => a.sceneIndex - b.sceneIndex);
  } else if (!stoppedReason && !visionInvoker) {
    partial = true;
    stoppedReason = 'Aktif Vision LLM bağlantısı bulunamadığı için yalnızca lokal ön-tarama kaydedildi.';
  }

  const dedupedAll = dedupeAndSortIssues([...localIssues, ...visionIssues], previousDismissedById);
  const { kept: mergedIssues, suppressedCount: noiseSuppressedCount } =
    filterNoiseIssuesForDirectorReport({
      issues: dedupedAll,
      autoHealedKeys,
    });
  const report: QualityAuditReport = {
    auditedAt: new Date().toISOString(),
    scope,
    eraAnchor,
    stats: computeQualityAuditStats({
      totalScenes: scenes.length,
      auditedScenes: auditedVisionCount,
      skippedScenesCount: skippedScenes.length,
      issues: mergedIssues,
    }),
    skippedScenes,
    issues: mergedIssues,
    productionAudit,
    ...(autoHealSummary ? { autoHeal: autoHealSummary } : {}),
    ...(noiseSuppressedCount > 0 ? { noiseSuppressedCount } : {}),
    ...(partial ? { partial: true } : {}),
    ...(stoppedReason ? { stoppedReason } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(lastModelUsed ? { modelUsed: lastModelUsed } : {}),
  };

  const reportPath = resolveInsideDir(projectDir, 'qa_audit_report.json');
  if (reportPath) {
    await withProjectTimelineLock(projectSlug, async () => {
      await writeJsonFileAtomic(reportPath, report);
    });
  }

  emitProgress({
    running: false,
    checked: Math.min(targetIndices.length, auditedVisionCount + skippedScenes.length),
    total: targetIndices.length,
    currentScene: null,
    etaSec: 0,
    error: errorCode && errorCode !== 'QA_AUDIT_CANCELLED' ? stoppedReason || null : null,
    errorCode: errorCode || null,
    cancelled: errorCode === 'QA_AUDIT_CANCELLED',
    stage:
      errorCode === 'QA_AUDIT_CANCELLED'
        ? 'Denetim iptal edildi.'
        : errorCode === 'FLASH_APPROVAL_REQUIRED'
          ? 'Hydrogen & Colab meşgul (Flash onayı gerekiyor).'
          : 'Adli son kontrol tamamlandı.',
  });

  return report;
}

// ---------------------------------------------------------------------------
// 5. Issue Dismiss / Resolve Patcher
// ---------------------------------------------------------------------------

export async function patchQualityAuditIssueDismissed(params: {
  projectDir: string;
  projectSlug: string;
  issueId: string;
  dismissed: boolean;
}): Promise<{ report: QualityAuditReport; issue: QualityAuditIssue } | null> {
  const reportPath = resolveInsideDir(params.projectDir, 'qa_audit_report.json');
  if (!reportPath || !fs.existsSync(reportPath)) return null;

  return withProjectTimelineLock(params.projectSlug, async () => {
    const report = await readJsonWithRetry<QualityAuditReport>(reportPath);
    if (!report || !Array.isArray(report.issues)) return null;

    const target = report.issues.find((item) => item.id === params.issueId);
    if (!target) return null;

    target.dismissed = Boolean(params.dismissed);
    report.stats = computeQualityAuditStats({
      totalScenes: report.stats?.totalScenes ?? 0,
      auditedScenes: report.stats?.auditedScenes ?? 0,
      skippedScenesCount: Array.isArray(report.skippedScenes)
        ? report.skippedScenes.length
        : report.stats?.skippedScenes ?? 0,
      issues: report.issues,
    });

    await writeJsonFileAtomic(reportPath, report);
    return { report, issue: target };
  });
}

/**
 * v4.5: Idempotently clears the persisted QA audit report (`qa_audit_report.json`)
 * and resets any idle in-memory progress entry so F5 reload never resurrects stale reports.
 */
export async function clearQualityAuditReport(params: {
  projectDir: string;
  projectSlug: string;
}): Promise<{ cleared: boolean; existed: boolean }> {
  const reportPath = resolveInsideDir(params.projectDir, 'qa_audit_report.json');
  if (!reportPath) {
    throw new Error('Geçersiz proje yolu (qa_audit_report.json).');
  }

  let existed = false;
  await withProjectTimelineLock(params.projectSlug, async () => {
    try {
      await fsp.unlink(reportPath);
      existed = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        existed = false;
      } else {
        throw err;
      }
    }
  });

  const key = String(params.projectSlug || '').trim().toLowerCase();
  const existingJob = activeAuditJobs.get(key);
  if (existingJob && !existingJob.progress.running) {
    activeAuditJobs.delete(key);
  }

  return { cleared: true, existed };
}

// ---------------------------------------------------------------------------
// 6. Per-Project Background Job Registry (Live Progress & Safe Cancellation)
// ---------------------------------------------------------------------------

interface ActiveQualityAuditJob {
  controller: AbortController;
  progress: QualityAuditProgress;
}

const activeAuditJobs = new Map<string, ActiveQualityAuditJob>();

export function makeIdleQualityAuditProgress(): QualityAuditProgress {
  return {
    running: false,
    mode: null,
    checked: 0,
    total: 0,
    scannedCount: 0,
    totalScenes: 0,
    percent: 0,
    elapsedSec: 0,
    currentScene: null,
    stageLabelTr: undefined,
    startedAt: null,
    etaSec: null,
    error: null,
    errorCode: null,
    cancelled: false,
  };
}

export function getQualityAuditProgress(projectSlug: string): QualityAuditProgress {
  const key = String(projectSlug || '').trim().toLowerCase();
  const job = activeAuditJobs.get(key);
  if (!job) return makeIdleQualityAuditProgress();
  const snapshot = { ...job.progress };
  if (snapshot.running && typeof snapshot.startedAt === 'number') {
    snapshot.elapsedSec = Math.max(0, Math.round((Date.now() - snapshot.startedAt) / 1000));
  }
  return snapshot;
}

export function cancelQualityAuditJob(projectSlug: string): { cancelled: boolean } {
  const key = String(projectSlug || '').trim().toLowerCase();
  const job = activeAuditJobs.get(key);
  if (!job || !job.progress.running) {
    return { cancelled: false };
  }
  job.progress.cancelled = true;
  job.progress.stage = 'İptal ediliyor...';
  job.progress.stageLabelTr = 'İptal ediliyor...';
  job.controller.abort();
  return { cancelled: true };
}

export function startQualityAuditBackgroundJob(
  options: Omit<RunQualityAuditOptions, 'signal' | 'onProgress'>
): { started: boolean; alreadyRunning: boolean; progress: QualityAuditProgress } {
  const key = String(options.projectSlug || '').trim().toLowerCase();
  const existing = activeAuditJobs.get(key);
  if (existing && existing.progress.running) {
    return {
      started: false,
      alreadyRunning: true,
      progress: getQualityAuditProgress(options.projectSlug),
    };
  }

  const controller = new AbortController();
  const mode: 'local' | 'ai' = options.localOnly ? 'local' : 'ai';
  const initialStage = options.localOnly
    ? 'Lokal ön-tarama başlatılıyor...'
    : 'Tam YZ denetimi başlatılıyor...';
  const job: ActiveQualityAuditJob = {
    controller,
    progress: {
      running: true,
      mode,
      checked: 0,
      total: 0,
      scannedCount: 0,
      totalScenes: 0,
      percent: 0,
      elapsedSec: 0,
      currentScene: null,
      stage: initialStage,
      stageLabelTr: initialStage,
      startedAt: Date.now(),
      etaSec: null,
      error: null,
      errorCode: null,
      cancelled: false,
    },
  };
  activeAuditJobs.set(key, job);

  void runQualityAudit({
    ...options,
    signal: controller.signal,
    onProgress: (nextProgress) => {
      job.progress = { ...nextProgress };
    },
  }).catch((err) => {
    const msg = err instanceof Error ? err.message : String(err || 'Adli denetim hatası');
    const code = isFlashApprovalRequiredError(err)
      ? 'FLASH_APPROVAL_REQUIRED'
      : isAbortOrCancelError(err)
        ? 'QA_AUDIT_CANCELLED'
        : 'QA_AUDIT_ERROR';
    job.progress = {
      ...job.progress,
      running: false,
      currentScene: null,
      etaSec: null,
      error: code === 'QA_AUDIT_CANCELLED' ? null : msg,
      errorCode: code,
      cancelled: code === 'QA_AUDIT_CANCELLED',
    };
  });

  return {
    started: true,
    alreadyRunning: false,
    progress: { ...job.progress },
  };
}

// ---------------------------------------------------------------------------
// 7. v4.3-B — One-Click QA Fix (HTML Patch, Atomic Revert, Clean Media Suggest)
// ---------------------------------------------------------------------------

export const QA_HTML_FIX_ALLOW_FLASH_FALLBACK = false as const;
export const QA_HTML_FIX_TIMEOUT_MS = 60_000;
export const QA_HTML_FIX_MAX_TOKENS = 4096;
export const QA_CLEAN_MEDIA_MAX_CANDIDATES = 4;

export interface QaIssueBrief {
  id?: string;
  issueCode?: string;
  category?: QualityAuditCategory | string;
  severity?: QualityAuditSeverity | string;
  visualObservation?: string;
  evidence?: string;
  fixHint?: string;
}

export interface QaSceneMediaSnapshot {
  filename?: string;
  mediaType?: string;
  source?: string;
  stockSource?: string;
  stockId?: string;
  sourceFile?: string;
  previewUrl?: string;
  videoClips?: Array<{ path?: string; durationSec?: number }>;
}

export interface FixSceneCustomHtmlParams {
  projectDir: string;
  projectSlug: string;
  sceneIndex: number;
  issue?: QaIssueBrief;
  llmInvoker: QualityAuditLlmInvoker;
  signal?: AbortSignal;
}

export interface FixSceneCustomHtmlResult {
  sceneIndex: number;
  orderNumber: number;
  customHtmlPath: string | null;
  previousHtml: string;
  previousCustomHtmlPath: string | null;
  previousInlineHtml: string | null;
  previousRenderedPath: string | null;
  patchedHtml: string;
  modelUsed?: string;
  needsRerender: boolean;
  invalidatedCachePath: string | null;
  updatedScene: Record<string, unknown>;
}

export interface RevertQualityAuditSceneFixParams {
  projectDir: string;
  projectSlug: string;
  sceneIndex: number;
  revertType: 'html' | 'media';
  previousHtml?: string;
  previousCustomHtmlPath?: string | null;
  previousInlineHtml?: string | null;
  previousRenderedPath?: string | null;
  previousMedia?: QaSceneMediaSnapshot;
}

export interface RevertQualityAuditSceneFixResult {
  ok: true;
  sceneIndex: number;
  orderNumber: number;
  revertType: 'html' | 'media';
  updatedScene: Record<string, unknown>;
}

export interface QaLibraryItemLike {
  id: string;
  filePath: string;
  filename: string;
  mediaKind: 'image' | 'video';
  width?: number;
  height?: number;
  orientation?: 'landscape' | 'portrait' | 'square';
  durationSec?: number;
  cleanName?: string;
  titleTr?: string;
  category?: string;
  era?: string;
  originGuess?: string;
  tagsEn?: string[];
  tagsTr?: string[];
  descriptionTr?: string;
  qualityDecision?: 'keep' | 'review' | 'reject' | '';
}

export interface CleanMediaSuggestion {
  id: string;
  filePath: string;
  filename: string;
  mediaKind: 'image' | 'video';
  previewUrl: string;
  titleTr: string;
  era: string;
  category: string;
  orientation: 'landscape' | 'portrait' | 'square';
  width: number;
  height: number;
  score: number;
  confidence: number;
  eraCompatible: boolean;
  reasonTr: string;
}

export interface SuggestCleanMediaResult {
  sceneIndex: number;
  orderNumber: number;
  candidates: CleanMediaSuggestion[];
  excludedUsedCount: number;
  totalLibraryCount: number;
  searchSuggestionTr: string;
  emptyReasonTr?: string;
}

async function writeTextFileAtomic(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `${base}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  await fsp.writeFile(tmpPath, content, 'utf-8');
  try {
    await renameWithRetry(tmpPath, filePath);
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

export function validatePatchedCustomHtml(
  rawHtml: string,
  previousHtml?: string
): { ok: true; html: string } | { ok: false; error: string } {
  const cleaned = String(rawHtml || '')
    .trim()
    .replace(/^```(?:html)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (cleaned.length < 40) {
    return { ok: false, error: 'Üretilen yamalı HTML çok kısa veya boş.' };
  }

  const hasStructuralTag = /<(?:!doctype\s+html|html|body|div|svg|section|main|canvas)\b/i.test(
    cleaned
  );
  if (!hasStructuralTag) {
    return { ok: false, error: 'Üretilen yanıt geçerli HTML yapısal etiketleri içermiyor.' };
  }

  if (/<html\b/i.test(cleaned) && !/<\/html\s*>/i.test(cleaned)) {
    return { ok: false, error: 'Üretilen HTML eksik/kesilmiş görünüyor (</html> kapanışı yok).' };
  }
  if (/<body\b/i.test(cleaned) && !/<\/body\s*>/i.test(cleaned)) {
    return { ok: false, error: 'Üretilen HTML eksik/kesilmiş görünüyor (</body> kapanışı yok).' };
  }
  if (/<svg\b/i.test(cleaned) && !/<\/svg\s*>/i.test(cleaned)) {
    return { ok: false, error: 'Üretilen HTML içindeki SVG bloğu kapanmamış.' };
  }

  const prevHadSetTime = Boolean(previousHtml && /\bsetTime\b/.test(previousHtml));
  if (prevHadSetTime && !/\bsetTime\b/.test(cleaned)) {
    return {
      ok: false,
      error: 'Yamalı HTML deterministik window.setTime(t) fonksiyonunu koruyamadı.',
    };
  }

  const prevHadRandom = Boolean(previousHtml && /Math\.random\s*\(/.test(previousHtml));
  if (!prevHadRandom && /Math\.random\s*\(/.test(cleaned)) {
    return {
      ok: false,
      error: 'Yamalı HTML yasaklı Math.random() çağrısı içeriyor (deterministik motor kuralı).',
    };
  }

  const prevHadInterval = Boolean(previousHtml && /setInterval\s*\(/.test(previousHtml));
  if (!prevHadInterval && /setInterval\s*\(/.test(cleaned)) {
    return {
      ok: false,
      error: 'Yamalı HTML yasaklı setInterval() çağrısı içeriyor (deterministik motor kuralı).',
    };
  }

  return { ok: true, html: cleaned };
}

function buildQaHtmlFixPrompt(params: {
  scene: AuditTimelineScene;
  orderNumber: number;
  currentHtml: string;
  issue?: QaIssueBrief;
}): { systemInstruction: string; prompt: string } {
  const { scene, orderNumber, currentHtml, issue } = params;
  const sceneTitle = String(scene.cleanTitle || scene.title || `Sahne #${orderNumber}`).trim();
  const narration = String(scene.matchedExcerpt || scene.transcriptSnippet || '')
    .trim()
    .slice(0, 600);

  const systemInstruction = [
    'Sen 1080p 30fps deterministik belgesel HTML/SVG hareketli grafik onarım uzmanısın.',
    'Görevin: Verilen tek bir sahnenin custom_html kodundaki YALNIZCA raporlanan QA bulgusunu gidermek.',
    'KESİN KURALLAR:',
    '1. Mevcut 1920x1080 yerleşimi, renk armonisini, Sinema v5 yapısını (cv5-stage, data-depth, data-rack-focus, %8 güvenli çerçeve cv5-safe-area) ve deterministik window.setTime(t) yapısını koru; ASLA Math.random() veya setInterval() ekleme.',
    '2. İngilizce etiket/metin bulgusu varsa %100 doğal Türkçeye çevir (Türkçe İ/ı/Ş/ş/Ğ/ğ/Ü/ü/Ö/ö/Ç/ç karakterlerini doğru kullan).',
    '3. İkonografi / boş çember bulgusu varsa içi boş daireyi sahneye uygun temiz, eksiksiz vektörel SVG path/polygon simgesiyle (ör. Hilal & Yıldız) değiştir.',
    '4. Kontrast, küçük yazı, çıplak düz #000 zemin veya düz 2D çıkartma bulgusu varsa okunaklı boyut (>=20px), yüksek kontrast, %8 güvenli çerçeve (sıfır metin taşması) ve çok katmanlı koyu müze/editoryal Sinema v5 derinliği sağla.',
    '5. YASAK: Ne <svg> ne de HTML5 <canvas> (ctx.arc, ctx.bezierCurveTo, ctx.lineTo, drawPeopleSilhouettes vb.) ile çocuksu/ilkel 2D insan silueti, çöp adam, karikatür geyik/hayvan, ağaç veya bitki çizimi ASLA üretme! ZORUNLU: Gerçek/YZ arka plan fotoğrafını (backdrop / imagePath), 2.5D derinlik paralaksı, sinematik tipografi, hacimsel ışık hüzmesi, 35mm film greni, vinyet ve ince editoryal geometrik çizgiler/veri kartları kullan.',
    '6. SADECE geçerli, eksiksiz ham HTML belgesi döndür; açıklama metni veya markdown kod bloğu ekleme.',
  ].join('\n');

  const prompt = [
    `SAHNE: #${orderNumber} — ${sceneTitle}`,
    narration ? `ANLATIM: "${narration}"` : '',
    `QA BULGUSU:`,
    `- Kategori: ${String(issue?.category || 'visual_defect')}`,
    `- Gözlem: ${String(issue?.visualObservation || 'HTML görsel/metin düzeltmesi gerekiyor.')}`,
    `- Kanıt: ${String(issue?.evidence || '')}`,
    `- Düzeltme İpucu: ${String(issue?.fixHint || '')}`,
    '',
    'MEVCUT custom_html KODU:',
    currentHtml,
    '',
    'YALNIZCA yukarıdaki QA bulgusunu gideren eksiksiz, geçerli HTML kodunu döndür.',
  ]
    .filter(Boolean)
    .join('\n');

  return { systemInstruction, prompt };
}

export async function fixSceneCustomHtmlWithAi(
  params: FixSceneCustomHtmlParams
): Promise<FixSceneCustomHtmlResult> {
  const { projectDir, projectSlug, sceneIndex, issue, llmInvoker, signal } = params;
  const timelinePath = resolveInsideDir(projectDir, 'timeline.json');
  if (!timelinePath || !fs.existsSync(timelinePath)) {
    throw new Error(`Proje timeline.json dosyası bulunamadı (${projectSlug}).`);
  }

  const timeline = await readJsonWithRetry<AuditTimelineDocument>(timelinePath);
  const scenes = Array.isArray(timeline.scenes) ? timeline.scenes : [];
  if (!Number.isInteger(sceneIndex) || sceneIndex < 0 || sceneIndex >= scenes.length) {
    throw new Error(`Geçersiz sahne indeksi: ${sceneIndex}`);
  }

  const scene = scenes[sceneIndex];
  const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
  const target = resolveSceneMediaTarget(projectDir, scene, sceneIndex);

  let currentHtml = '';
  let previousCustomHtmlPath: string | null = null;
  let previousInlineHtml: string | null = null;

  if (target.customHtmlPath && fs.existsSync(target.customHtmlPath)) {
    currentHtml = await fsp.readFile(target.customHtmlPath, 'utf-8');
    previousCustomHtmlPath = path.relative(projectDir, target.customHtmlPath).replace(/\\/g, '/');
  }
  if (typeof scene.motionSpec?.inlineHtml === 'string' && scene.motionSpec.inlineHtml.trim()) {
    previousInlineHtml = scene.motionSpec.inlineHtml;
    if (!currentHtml) {
      currentHtml = scene.motionSpec.inlineHtml;
    }
  }

  if (!currentHtml.trim()) {
    throw new Error(
      `Sahne #${orderNumber} için düzenlenebilir custom_html kaynağı bulunamadı.`
    );
  }

  const previousHtml = currentHtml;
  const previousRenderedPath =
    typeof scene.motionSpec?.renderedPath === 'string' && scene.motionSpec.renderedPath.trim()
      ? scene.motionSpec.renderedPath.trim()
      : null;

  const isZeroQuotaWarpOrBlurFix =
    issue?.issueCode === 'local_html_warp_or_blur' ||
    /3D yamulma|rethemeAndSharpenCustomHtml/i.test(
      `${issue?.evidence || ''} ${issue?.fixHint || ''}`
    );

  let patchedHtml = '';
  let modelUsed: string | undefined;

  if (isZeroQuotaWarpOrBlurFix) {
    const projectThemeId =
      String(
        (timeline as unknown as Record<string, unknown>).motionThemeId ||
          (scene.motionSpec as Record<string, unknown> | undefined)?.motionThemeId ||
          DEFAULT_MOTION_THEME_ID
      ).trim() || DEFAULT_MOTION_THEME_ID;
    patchedHtml = rethemeAndSharpenCustomHtml(
      currentHtml,
      projectThemeId,
      previousCustomHtmlPath || ''
    );
    modelUsed = 'deterministic:rethemeAndSharpenCustomHtml (0-kota)';
  } else {
    const { systemInstruction, prompt } = buildQaHtmlFixPrompt({
      scene,
      orderNumber,
      currentHtml,
      issue,
    });

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), QA_HTML_FIX_TIMEOUT_MS);
    const onParentAbort = () => timeoutController.abort();
    if (signal) {
      if (signal.aborted) timeoutController.abort();
      else signal.addEventListener('abort', onParentAbort, { once: true });
    }

    let llmRes: { text: string; modelUsed?: string };
    try {
      llmRes = await llmInvoker({
        prompt,
        systemInstruction,
        label: `qa_fix_html:${projectSlug}:s${orderNumber}`,
        allowFlashFallback: QA_HTML_FIX_ALLOW_FLASH_FALLBACK,
        maxTokens: QA_HTML_FIX_MAX_TOKENS,
        hydrogenTimeoutMs: QA_HTML_FIX_TIMEOUT_MS,
        colabTimeoutMs: QA_HTML_FIX_TIMEOUT_MS,
        signal: timeoutController.signal,
      });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onParentAbort);
    }

    const validation = validatePatchedCustomHtml(llmRes.text, previousHtml);
    if (!validation.ok) {
      throw new Error(`YZ HTML doğrulaması başarısız: ${validation.error}`);
    }
    patchedHtml = validation.html;
    modelUsed = llmRes.modelUsed;
  }

  return withProjectTimelineLock(projectSlug, async () => {
    const freshTimeline = await readJsonWithRetry<Record<string, unknown>>(timelinePath);
    const freshScenes = Array.isArray(freshTimeline.scenes)
      ? (freshTimeline.scenes as Array<Record<string, unknown>>)
      : [];
    const targetScene = freshScenes[sceneIndex];
    if (!targetScene) {
      throw new Error(`Sahne #${orderNumber} timeline.json içinde bulunamadı.`);
    }

    let savedRelHtmlPath: string | null = previousCustomHtmlPath;
    if (previousCustomHtmlPath) {
      const absHtmlPath = resolveInsideDir(projectDir, previousCustomHtmlPath);
      if (!absHtmlPath) {
        throw new Error('Güvenli olmayan custom_html dosya yolu engellendi.');
      }
      await writeTextFileAtomic(absHtmlPath, patchedHtml);
    }

    const motionSpec: Record<string, unknown> =
      targetScene.motionSpec && typeof targetScene.motionSpec === 'object'
        ? { ...(targetScene.motionSpec as Record<string, unknown>) }
        : { template: 'custom_html' };

    if (previousInlineHtml !== null || !previousCustomHtmlPath) {
      motionSpec.inlineHtml = patchedHtml;
    }
    if (savedRelHtmlPath) {
      motionSpec.customHtmlPath = savedRelHtmlPath;
      if (typeof targetScene.customHtmlPath === 'string') {
        targetScene.customHtmlPath = savedRelHtmlPath;
      }
    }

    // Invalidate stale rendered MP4 cache safely inside projectDir so next render uses patched HTML
    let invalidatedCachePath: string | null = null;
    const rawRendered =
      typeof motionSpec.renderedPath === 'string' ? motionSpec.renderedPath.trim() : '';
    if (rawRendered) {
      const absRendered = resolveInsideDir(projectDir, rawRendered);
      if (absRendered && path.extname(absRendered).toLowerCase() === '.mp4' && fs.existsSync(absRendered)) {
        await fsp.unlink(absRendered).catch(() => undefined);
        invalidatedCachePath = path.relative(projectDir, absRendered).replace(/\\/g, '/');
      }
      delete motionSpec.renderedPath;
    }
    motionSpec.needsRerender = true;
    targetScene.motionSpec = motionSpec;

    await writeJsonFileAtomic(timelinePath, freshTimeline);

    return {
      sceneIndex,
      orderNumber,
      customHtmlPath: savedRelHtmlPath,
      previousHtml,
      previousCustomHtmlPath,
      previousInlineHtml,
      previousRenderedPath,
      patchedHtml,
      modelUsed,
      needsRerender: true,
      invalidatedCachePath,
      updatedScene: targetScene,
    };
  });
}

export async function revertQualityAuditSceneFix(
  params: RevertQualityAuditSceneFixParams
): Promise<RevertQualityAuditSceneFixResult> {
  const {
    projectDir,
    projectSlug,
    sceneIndex,
    revertType,
    previousHtml,
    previousCustomHtmlPath,
    previousInlineHtml,
    previousRenderedPath,
    previousMedia,
  } = params;

  const timelinePath = resolveInsideDir(projectDir, 'timeline.json');
  if (!timelinePath || !fs.existsSync(timelinePath)) {
    throw new Error(`Proje timeline.json dosyası bulunamadı (${projectSlug}).`);
  }

  return withProjectTimelineLock(projectSlug, async () => {
    const timeline = await readJsonWithRetry<Record<string, unknown>>(timelinePath);
    const scenes = Array.isArray(timeline.scenes)
      ? (timeline.scenes as Array<Record<string, unknown>>)
      : [];
    if (!Number.isInteger(sceneIndex) || sceneIndex < 0 || sceneIndex >= scenes.length) {
      throw new Error(`Geçersiz sahne indeksi: ${sceneIndex}`);
    }

    const scene = scenes[sceneIndex];
    const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;

    if (revertType === 'html') {
      if (typeof previousHtml !== 'string' || !previousHtml.trim()) {
        throw new Error('Geri yüklenecek önceki HTML içeriği boş.');
      }

      const motionSpec: Record<string, unknown> =
        scene.motionSpec && typeof scene.motionSpec === 'object'
          ? { ...(scene.motionSpec as Record<string, unknown>) }
          : { template: 'custom_html' };

      const relPath =
        (typeof previousCustomHtmlPath === 'string' && previousCustomHtmlPath.trim()) ||
        (typeof motionSpec.customHtmlPath === 'string' && motionSpec.customHtmlPath.trim()) ||
        (typeof scene.customHtmlPath === 'string' && scene.customHtmlPath.trim()) ||
        '';

      if (relPath) {
        const absPath = resolveInsideDir(projectDir, relPath);
        if (!absPath) {
          throw new Error('Güvenli olmayan HTML geri yükleme yolu engellendi.');
        }
        await writeTextFileAtomic(absPath, previousHtml);
        motionSpec.customHtmlPath = relPath;
      }

      if (typeof previousInlineHtml === 'string') {
        motionSpec.inlineHtml = previousInlineHtml;
      } else if (!relPath) {
        motionSpec.inlineHtml = previousHtml;
      }

      if (typeof previousRenderedPath === 'string' && previousRenderedPath.trim()) {
        const absRendered = resolveInsideDir(projectDir, previousRenderedPath.trim());
        if (absRendered && fs.existsSync(absRendered)) {
          motionSpec.renderedPath = previousRenderedPath.trim();
          delete motionSpec.needsRerender;
        } else {
          motionSpec.needsRerender = true;
        }
      } else {
        motionSpec.needsRerender = true;
      }

      scene.motionSpec = motionSpec;
    } else if (revertType === 'media') {
      if (!previousMedia || typeof previousMedia !== 'object') {
        throw new Error('Geri yüklenecek önceki medya bilgisi eksik.');
      }

      const setOrDelete = (key: keyof QaSceneMediaSnapshot) => {
        const val = previousMedia[key];
        if (val === undefined) {
          delete scene[key];
        } else {
          scene[key] = val;
        }
      };

      setOrDelete('filename');
      setOrDelete('mediaType');
      setOrDelete('source');
      setOrDelete('stockSource');
      setOrDelete('stockId');
      setOrDelete('sourceFile');
      setOrDelete('previewUrl');
      setOrDelete('videoClips');
    } else {
      throw new Error('Geçersiz geri alma türü (html veya media olmalıdır).');
    }

    await writeJsonFileAtomic(timelinePath, timeline);

    return {
      ok: true,
      sceneIndex,
      orderNumber,
      revertType,
      updatedScene: scene,
    };
  });
}

// ---------------------------------------------------------------------------
// 8. v4.3-B — 0-Quota Clean Media Candidate Suggester (100% Zero-Duplicate Shield)
// ---------------------------------------------------------------------------

const STOP_WORDS_TR_EN = new Set([
  've', 'ile', 'bir', 'bu', 'su', 'o', 'da', 'de', 'ki', 'mi', 'mu', 'icin', 'gibi', 'daha',
  'cok', 'en', 'ama', 'fakat', 'ancak', 'ise', 'olarak', 'olan', 'kadar', 'sonra', 'once',
  'uzerinde', 'icinde', 'hakkinda', 'sahne', 'gorsel', 'video', 'fotograf', 'resim', 'ekran',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'near', 'scene', 'image',
  'photo', 'still', 'frame', 'shot', 'view', 'wide', 'close',
]);

function normalizeSearchTokens(text: string): string[] {
  const folded = String(text || '')
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  if (!folded) return [];
  const out: string[] = [];
  for (const tok of folded.split(/\s+/)) {
    if (tok.length >= 3 && !STOP_WORDS_TR_EN.has(tok)) {
      out.push(tok);
    }
  }
  return Array.from(new Set(out));
}

function collectUsedMediaKeysFromScenes(
  scenes: AuditTimelineScene[],
  projectDir?: string
): Set<string> {
  const used = new Set<string>();
  const addKey = (raw: unknown) => {
    const str = String(raw || '').trim();
    if (!str) return;
    const norm = str.replace(/\\/g, '/').toLowerCase();
    used.add(norm);
    const base = path.posix.basename(norm);
    if (base) {
      used.add(base);
      const stem = base.replace(/\.[a-z0-9]{2,5}$/i, '');
      if (stem.length >= 3) used.add(stem);
    }
  };
  const addFingerprint = (raw: unknown) => {
    if (!projectDir) return;
    const fp = computeMediaRefFingerprint(raw, { projectDir });
    if (fp && isFingerprintableMediaPath(fp.absPath)) {
      used.add(fingerprintToMediaKey(fp.fingerprint));
    }
  };

  for (const rawScene of scenes) {
    const sc = rawScene as unknown as Record<string, unknown>;
    if (!sc || typeof sc !== 'object') continue;
    addKey(sc.filename);
    addKey(sc.sourceFile);
    addKey(sc.stockId);
    addKey(sc.mediaId);
    addKey(sc.localId);
    addFingerprint(sc.filename);
    addFingerprint(sc.imagePath);
    for (const ref of extractSceneMediaRefs(rawScene)) {
      addKey(ref.raw);
      addFingerprint(ref.raw);
    }
    if (Array.isArray(sc.videoClips)) {
      for (const clip of sc.videoClips) {
        if (clip && typeof clip === 'object') {
          const c = clip as Record<string, unknown>;
          addKey(c.path);
          addKey(c.sourceFile);
          addKey(c.stockId);
          addFingerprint(c.path);
        }
      }
    }
    if (Array.isArray(sc.candidatesUsed)) {
      for (const cand of sc.candidatesUsed) {
        if (typeof cand === 'string') addKey(cand);
        else if (cand && typeof cand === 'object') {
          const obj = cand as Record<string, unknown>;
          addKey(obj.id);
          addKey(obj.filename);
          addKey(obj.filePath);
          addFingerprint(obj.filePath);
        }
      }
    }
  }
  return used;
}

function isLibraryItemUsedInProject(
  item: QaLibraryItemLike,
  usedKeys: Set<string>,
  isDuplicateFn?: (item: QaLibraryItemLike) => boolean
): boolean {
  if (isDuplicateFn && isDuplicateFn(item)) return true;
  const probes = [
    item.id,
    item.filename,
    item.filePath,
    item.cleanName,
    path.posix.basename(String(item.filePath || '').replace(/\\/g, '/')),
  ];
  for (const probe of probes) {
    const norm = String(probe || '').trim().replace(/\\/g, '/').toLowerCase();
    if (!norm) continue;
    if (usedKeys.has(norm)) return true;
    const base = path.posix.basename(norm);
    if (base && usedKeys.has(base)) return true;
    const stem = base.replace(/\.[a-z0-9]{2,5}$/i, '');
    if (stem.length >= 3 && usedKeys.has(stem)) return true;
  }
  if (item.filePath) {
    const fp = computeMediaFileFingerprint(item.filePath);
    if (fp && usedKeys.has(fingerprintToMediaKey(fp))) {
      return true;
    }
  }
  return false;
}

export async function suggestCleanMediaCandidates(params: {
  projectDir: string;
  projectSlug: string;
  sceneIndex: number;
  issue?: QaIssueBrief;
  timeline?: AuditTimelineDocument;
  eraAnchor?: EraAnchorSheet | null;
  localLibraryItems: QaLibraryItemLike[];
  isDuplicateFn?: (item: QaLibraryItemLike) => boolean;
  maxCandidates?: number;
}): Promise<SuggestCleanMediaResult> {
  const {
    projectDir,
    projectSlug,
    sceneIndex,
    issue,
    localLibraryItems,
    isDuplicateFn,
  } = params;
  const maxCandidates = Math.max(1, Math.min(4, params.maxCandidates ?? QA_CLEAN_MEDIA_MAX_CANDIDATES));

  let timeline = params.timeline;
  if (!timeline) {
    const timelinePath = resolveInsideDir(projectDir, 'timeline.json');
    if (!timelinePath || !fs.existsSync(timelinePath)) {
      throw new Error(`Proje timeline.json dosyası bulunamadı (${projectSlug}).`);
    }
    timeline = await readJsonWithRetry<AuditTimelineDocument>(timelinePath);
  }

  const scenes = Array.isArray(timeline.scenes) ? timeline.scenes : [];
  if (!Number.isInteger(sceneIndex) || sceneIndex < 0 || sceneIndex >= scenes.length) {
    throw new Error(`Geçersiz sahne indeksi: ${sceneIndex}`);
  }

  const scene = scenes[sceneIndex];
  const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
  const eraAnchor = params.eraAnchor ?? (await readExistingEraAnchor(projectDir));

  // Build project-wide zero-duplicate exclusion set (ALL scenes including current scene)
  const usedKeys = collectUsedMediaKeysFromScenes(scenes, projectDir);

  // Positive semantic tokens from narration + scene + era anchor
  const narrationTokens = new Set(
    normalizeSearchTokens(
      [
        scene.cleanTitle || '',
        scene.title || '',
        scene.matchedExcerpt || '',
        scene.transcriptSnippet || '',
        scene.imagePrompt || '',
      ].join(' ')
    )
  );

  const eraTokens = new Set(
    normalizeSearchTokens(
      [
        scene.era || '',
        eraAnchor?.era || '',
        eraAnchor?.region || '',
        eraAnchor?.genre || '',
        ...(eraAnchor?.allowedArchitecture || []),
        ...(eraAnchor?.allowedGarments || []),
        ...(eraAnchor?.allowedProps || []),
      ].join(' ')
    )
  );

  // Forbidden anachronism / defect tokens from EraAnchorSheet + QA finding
  const forbiddenTokens = new Set<string>(
    normalizeSearchTokens((eraAnchor?.forbiddenAnachronisms || []).join(' '))
  );
  if (issue?.category === 'anachronism' || issue?.visualObservation || issue?.evidence) {
    const issueCombined = `${issue.visualObservation || ''} ${issue.evidence || ''}`;
    const modernLeakHints = [
      'modern', 'araba', 'otomobil', 'asfalt', 'gokdelen', 'telefon', 'akilli', 'bilgisayar',
      'elektrik', 'lamba', 'neon', 'tabela', 'trafik', 'kamyon', 'ucak', 'beton', 'plastik',
      'takim', 'kravat', 'kot', 'tisort', 'gozluk', 'saat', 'mikrofon', 'kamera', 'drone',
      'car', 'road', 'skyscraper', 'phone', 'modern', 'suit', 'asphalt', 'electricity', 'neon',
    ];
    const issueNormTokens = new Set(normalizeSearchTokens(issueCombined));
    for (const hint of modernLeakHints) {
      if (issueNormTokens.has(hint)) {
        forbiddenTokens.add(hint);
      }
    }
  }

  const preferredKind: 'image' | 'video' =
    scene.mediaType === 'stock_video' || scene.mediaType === 'ai_video' ? 'video' : 'image';

  let excludedUsedCount = 0;
  const seenCandidateIds = new Set<string>();
  const scored: CleanMediaSuggestion[] = [];

  for (const item of localLibraryItems) {
    if (!item || !item.id || !item.filePath) continue;
    if (item.qualityDecision === 'reject') continue;
    if (String(item.filePath).replace(/\\/g, '/').toLowerCase().includes('/_quarantine_duplicates/')) {
      continue;
    }

    if (isLibraryItemUsedInProject(item, usedKeys, isDuplicateFn)) {
      excludedUsedCount += 1;
      continue;
    }

    const dedupeKey = `${item.id.toLowerCase()}|${path.posix.basename(item.filePath.replace(/\\/g, '/')).toLowerCase()}`;
    if (seenCandidateIds.has(dedupeKey)) continue;
    seenCandidateIds.add(dedupeKey);

    const itemText = [
      item.titleTr || '',
      item.cleanName || '',
      item.filename || '',
      item.category || '',
      item.era || '',
      item.originGuess || '',
      item.descriptionTr || '',
      ...(item.tagsTr || []),
      ...(item.tagsEn || []),
    ].join(' ');
    const itemTokens = normalizeSearchTokens(itemText);
    const itemTokenSet = new Set(itemTokens);

    const hasTokenMatch = (needle: string): boolean => {
      if (itemTokenSet.has(needle)) return true;
      if (needle.length >= 4) {
        for (const cand of itemTokens) {
          if (cand.length < 4) continue;
          const minLen = Math.min(needle.length, cand.length);
          const maxLen = Math.max(needle.length, cand.length);
          if (maxLen - minLen <= 4 && (needle.startsWith(cand) || cand.startsWith(needle))) {
            return true;
          }
        }
      }
      return false;
    };

    // Check forbidden anachronisms
    let forbiddenHits = 0;
    for (const fTok of forbiddenTokens) {
      if (hasTokenMatch(fTok)) {
        forbiddenHits += 1;
      }
    }
    if (forbiddenHits > 0) {
      continue;
    }

    const matchedNarration: string[] = [];
    for (const tok of narrationTokens) {
      if (hasTokenMatch(tok)) matchedNarration.push(tok);
    }

    const matchedEra: string[] = [];
    for (const tok of eraTokens) {
      if (hasTokenMatch(tok) && !matchedNarration.includes(tok)) {
        matchedEra.push(tok);
      }
    }

    let score = 0;
    score += Math.min(20, matchedNarration.length * 4);
    score += Math.min(12, matchedEra.length * 3);
    if (item.orientation === 'landscape') score += 2.5;
    if (item.qualityDecision === 'keep') score += 2;
    if (item.mediaKind === preferredKind) score += 1.5;

    // v4.4-C: Calibrated confidence score (0..1) for Safe Auto-Fix threshold (>= 0.75)
    const qualityBonus =
      (item.orientation === 'landscape' ? 0.08 : 0) +
      (item.qualityDecision === 'keep' ? 0.07 : 0) +
      (item.mediaKind === preferredKind ? 0.05 : 0);
    let confidence = 0.2;
    if (matchedNarration.length === 0 && matchedEra.length === 0) {
      confidence = Math.min(0.45, 0.2 + qualityBonus);
    } else if (matchedNarration.length === 0 && matchedEra.length > 0) {
      const eraStrength = Math.min(1, matchedEra.length / 1.5);
      confidence = Math.min(0.68, 0.35 + eraStrength * 0.2 + qualityBonus);
    } else {
      const narrationStrength = Math.min(1, matchedNarration.length / 2.5);
      const eraStrength = Math.min(1, matchedEra.length / 1.5);
      confidence = Math.min(0.99, 0.42 + narrationStrength * 0.3 + eraStrength * 0.16 + qualityBonus);
    }
    confidence = Number(confidence.toFixed(2));
    const eraCompatible = forbiddenHits === 0;

    const reasonParts: string[] = [];
    if (matchedNarration.length > 0) {
      reasonParts.push(`Anlatım uyumu (${matchedNarration.slice(0, 3).join(', ')})`);
    }
    if (matchedEra.length > 0) {
      reasonParts.push(`Dönem uyumu (${matchedEra.slice(0, 2).join(', ')})`);
    } else if (item.era) {
      reasonParts.push(`Dönem: ${item.era}`);
    }
    if (item.orientation === 'landscape') {
      reasonParts.push('Yatay 16:9');
    }
    if (reasonParts.length === 0) {
      reasonParts.push('Projede kullanılmamış temiz arşiv adayı');
    }

    scored.push({
      id: item.id,
      filePath: item.filePath,
      filename: item.filename,
      mediaKind: item.mediaKind === 'video' ? 'video' : 'image',
      previewUrl: `/api/local-library/file/${encodeURIComponent(item.id)}`,
      titleTr: String(item.titleTr || item.cleanName || item.filename).trim(),
      era: String(item.era || '').trim(),
      category: String(item.category || '').trim(),
      orientation:
        item.orientation === 'portrait' || item.orientation === 'square'
          ? item.orientation
          : 'landscape',
      width: Number(item.width) || 0,
      height: Number(item.height) || 0,
      score: Number(score.toFixed(2)),
      confidence,
      eraCompatible,
      reasonTr: reasonParts.join(' • '),
    });
  }

  scored.sort((a, b) => b.score - a.score || b.confidence - a.confidence || a.filename.localeCompare(b.filename));
  const candidates = scored.slice(0, maxCandidates);

  const cleanSearchTerms = [
    ...(eraAnchor?.era ? [eraAnchor.era] : scene.era ? [scene.era] : []),
    ...(eraAnchor?.region && eraAnchor.region !== 'Genel' ? [eraAnchor.region] : []),
    ...Array.from(narrationTokens)
      .filter((t) => !forbiddenTokens.has(t))
      .slice(0, 4),
  ]
    .filter(Boolean)
    .join(' ');

  const searchSuggestionTr =
    cleanSearchTerms.trim() ||
    String(scene.cleanTitle || scene.title || 'dönem uyumlu belgesel görseli').trim();

  const emptyReasonTr =
    candidates.length === 0
      ? localLibraryItems.length === 0
        ? 'Kişisel medya kütüphanesinde henüz kayıtlı görsel/video bulunmuyor.'
        : excludedUsedCount > 0
          ? `Kütüphanedeki uygun dosyalar projede zaten kullanılıyor (${excludedUsedCount} dosya sıfır duble kalkanıyla elendi) veya dönem filtresinden geçemedi.`
          : 'Kütüphanede anakronizm/dönem filtresinden geçen uygun temiz aday bulunamadı.'
      : undefined;

  return {
    sceneIndex,
    orderNumber,
    candidates,
    excludedUsedCount,
    totalLibraryCount: localLibraryItems.length,
    searchSuggestionTr,
    ...(emptyReasonTr ? { emptyReasonTr } : {}),
  };
}

// ---------------------------------------------------------------------------
// 9. v4.4-C — Safe Automatic Fix Autopilot & Atomic 1-Click Batch Revert
// ---------------------------------------------------------------------------

export interface SafeAutoFixBatchSnapshot {
  sceneIndex: number;
  orderNumber: number;
  fixKind: 'html' | 'media' | 'sfx' | 'chapter_cut' | 'text';
  previousHtml?: string;
  previousCustomHtmlPath?: string | null;
  previousInlineHtml?: string | null;
  previousRenderedPath?: string | null;
  previousMedia?: QaSceneMediaSnapshot;
  previousSfx?: {
    customSfx?: AuditTimelineScene['customSfx'];
    muteAutoSfx?: boolean;
    sfx?: string;
    sfxLocked?: boolean;
  };
  previousChapterCut?: {
    prevSceneIndex?: number;
    prevEndSec?: number;
    prevDurationSec?: number;
    prevRenderDurationSec?: number;
    targetStartSec: number;
    targetDurationSec: number;
    targetRenderDurationSec?: number;
    chapterIndex?: number;
    prevChapterStartSec?: number;
  };
  previousTextFields?: {
    cleanTitle?: string;
    title?: string;
    era?: string;
    motionSpecData?: Record<string, string | undefined>;
  };
  appliedDescriptionTr: string;
}

export interface SafeAutoFixAppliedScene {
  sceneIndex: number;
  orderNumber: number;
  fixKind: 'html' | 'media' | 'sfx' | 'chapter_cut' | 'text';
  category: string;
  confidence?: number;
  detailTr: string;
}

export interface SafeAutoFixHumanReviewItem {
  sceneIndex: number;
  orderNumber: number;
  category: string;
  reasonTr: string;
}

export interface SafeAutoFixStaleSceneItem {
  sceneIndex: number;
  orderNumber: number;
  detailTr: string;
}

export interface SafeAutoFixResult {
  batchId: string;
  fixedCount: number;
  fixedScenes: SafeAutoFixAppliedScene[];
  needsHumanReview: SafeAutoFixHumanReviewItem[];
  staleScenesToRender: SafeAutoFixStaleSceneItem[];
  previousSnapshots: SafeAutoFixBatchSnapshot[];
  summaryTr: string;
}

export interface SafeAutoFixApplyCandidateResult {
  relativePath: string;
  previewUrl: string;
  durationSec?: number;
}

export interface AutoFixSafeQualityAuditParams {
  projectDir: string;
  projectSlug: string;
  issues?: QualityAuditIssue[];
  localLibraryItems?: QaLibraryItemLike[];
  isDuplicateFn?: (item: QaLibraryItemLike) => boolean;
  llmInvoker?: QualityAuditLlmInvoker;
  applyCandidateFn?: (
    candidate: CleanMediaSuggestion,
    sceneIndex: number
  ) => Promise<SafeAutoFixApplyCandidateResult>;
  confidenceThreshold?: number;
  signal?: AbortSignal;
}

export interface RevertQualityAuditBatchFixParams {
  projectDir: string;
  projectSlug: string;
  batchId: string;
  previousSnapshots?: SafeAutoFixBatchSnapshot[];
}

export interface RevertQualityAuditBatchFixResult {
  ok: true;
  batchId: string;
  revertedCount: number;
  revertedScenes: number[];
}

const SAFE_HTML_FIXABLE_CATEGORIES = new Set<string>([
  'turkish_text',
  'english_text',
  'iconography',
  'empty_islam_circle',
  'visual_defect',
]);

const SAFE_VISUAL_FIXABLE_CATEGORIES = new Set<string>([
  'low_relevance',
  'anachronism',
  'modern_leak',
  'dark_blank',
  'weak_match',
  'visual_defect',
]);

interface StoredQaBatchRecord {
  batchId: string;
  createdAt: string;
  previousSnapshots: SafeAutoFixBatchSnapshot[];
}

/**
 * v4.4-C: 2-Tier Safe Auto-Fix Autopilot.
 * Only executes 100% safe, reversible fixes:
 *  - Safe HTML issues -> `fixSceneCustomHtmlWithAi` (`allowFlashFallback: false`) + strict integrity check
 *  - Safe Visual issues -> `suggestCleanMediaCandidates` (100% zero-duplicate) ONLY if `confidence >= 0.75`
 *  - `stale_animation` -> collected into `staleScenesToRender[]` (0 LLM quota)
 * Everything else (low-confidence visuals, audio/BGM, missing media requiring bot gen) goes to `needsHumanReview[]`.
 */
export async function autoFixSafeQualityAuditIssues(
  params: AutoFixSafeQualityAuditParams
): Promise<SafeAutoFixResult> {
  const {
    projectDir,
    projectSlug,
    localLibraryItems = [],
    isDuplicateFn,
    llmInvoker,
    applyCandidateFn,
    signal,
  } = params;
  const threshold =
    typeof params.confidenceThreshold === 'number' &&
    params.confidenceThreshold > 0 &&
    params.confidenceThreshold <= 1
      ? params.confidenceThreshold
      : SAFE_AUTOFIX_CONFIDENCE_THRESHOLD;

  const timelinePath = resolveInsideDir(projectDir, 'timeline.json');
  if (!timelinePath || !fs.existsSync(timelinePath)) {
    throw new Error(`Proje timeline.json dosyası bulunamadı (${projectSlug}).`);
  }

  let activeIssues: QualityAuditIssue[] = Array.isArray(params.issues) ? params.issues : [];
  if (activeIssues.length === 0) {
    const existingReport = await readExistingReport(projectDir);
    activeIssues = existingReport?.issues || [];
  }
  activeIssues = activeIssues.filter((iss) => iss && !iss.dismissed);

  const eraAnchor = await readExistingEraAnchor(projectDir);
  const timelineInitial = await readJsonWithRetry<AuditTimelineDocument>(timelinePath);
  const scenesInitial = Array.isArray(timelineInitial.scenes) ? timelineInitial.scenes : [];

  const batchId = `qa_batch_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const fixedScenes: SafeAutoFixAppliedScene[] = [];
  const needsHumanReview: SafeAutoFixHumanReviewItem[] = [];
  const staleScenesToRender: SafeAutoFixStaleSceneItem[] = [];
  const previousSnapshots: SafeAutoFixBatchSnapshot[] = [];

  // Track scenes already handled and candidates already assigned during this batch (Zero-Duplicate Shield)
  const handledSceneIndices = new Set<number>();
  const batchAssignedIds = new Set<string>();
  const batchAssignedFilenames = new Set<string>();

  // Group active issues by sceneIndex
  const issuesByScene = new Map<number, QualityAuditIssue[]>();
  for (const iss of activeIssues) {
    if (!Number.isInteger(iss.sceneIndex) || iss.sceneIndex < 0 || iss.sceneIndex >= scenesInitial.length) {
      continue;
    }
    const list = issuesByScene.get(iss.sceneIndex) || [];
    list.push(iss);
    issuesByScene.set(iss.sceneIndex, list);
  }

  for (const [sceneIndex, sceneIssues] of issuesByScene.entries()) {
    if (signal?.aborted) break;
    const scene = scenesInitial[sceneIndex];
    if (!scene) continue;
    const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;

    // 1) Collect stale_animation findings (0 LLM quota)
    const staleIssues = sceneIssues.filter((i) => i.category === 'stale_animation');
    if (staleIssues.length > 0) {
      staleScenesToRender.push({
        sceneIndex,
        orderNumber,
        detailTr: staleIssues[0].evidence || `Sahne #${orderNumber} animasyonu yeniden render edilmeli.`,
      });
    }

    const nonStaleIssues = sceneIssues.filter((i) => i.category !== 'stale_animation');
    if (nonStaleIssues.length === 0) continue;

    // Pick highest-priority issue for this scene (critical before warning)
    const primaryIssue = [...nonStaleIssues].sort((a, b) =>
      a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1
    )[0];

    // 1b) v4.9.7 + v5.0.0 Safe Tier 0 (0 LLM quota): One-click deterministic Audio-Visual SFX repair (respects sfxLocked!)
    const sfxMismatchIssue = nonStaleIssues.find(
      (i) => i.issueCode === 'local_sfx_visual_mismatch'
    );
    if (sfxMismatchIssue && scene.sfxLocked !== true) {
      const sfxCheck = detectSceneSfxVisualMismatch({
        id: scene.id,
        orderNumber,
        startSec: typeof scene.startSec === 'number' ? scene.startSec : 0,
        durationSec: typeof scene.durationSec === 'number' ? scene.durationSec : 8,
        cleanTitle: scene.cleanTitle,
        title: scene.title,
        matchedExcerpt: scene.matchedExcerpt,
        transcriptSnippet: scene.transcriptSnippet,
        imagePrompt: scene.imagePrompt,
        visualPrompt: scene.visualPrompt,
        visualDescription: scene.visualDescription,
        mediaType: scene.mediaType,
        filename: scene.filename,
        sourceFile: scene.sourceFile,
        atmosphereTag: scene.atmosphereTag,
        atmosphereFx: scene.atmosphereFx,
        mediaMeta: scene.mediaMeta,
        candidatesUsed: scene.candidatesUsed,
        videoClips: scene.videoClips,
        customSfx: scene.customSfx,
        muteAutoSfx: scene.muteAutoSfx,
        sfx: scene.sfx,
        motionSpec: scene.motionSpec as never,
      });

      if (sfxCheck.hasMismatch) {
        try {
          const prevSfx = await withProjectTimelineLock(projectSlug, async () => {
            const doc = await readJsonWithRetry<Record<string, unknown>>(timelinePath);
            const docScenes = Array.isArray(doc.scenes)
              ? (doc.scenes as Array<Record<string, unknown>>)
              : [];
            const targetScene = docScenes[sceneIndex];
            if (!targetScene) throw new Error(`Sahne #${orderNumber} bulunamadı.`);

            const snap = {
              customSfx: (targetScene.customSfx as AuditTimelineScene['customSfx']) ?? null,
              muteAutoSfx: targetScene.muteAutoSfx === true,
              sfx: typeof targetScene.sfx === 'string' ? targetScene.sfx : undefined,
            };

            if (sfxCheck.kind === 'contradictory_sfx') {
              delete targetScene.customSfx;
              delete targetScene.sfx;
              targetScene.muteAutoSfx = true;
            } else if (sfxCheck.kind === 'missing_sfx_for_visual' && sfxCheck.recommendedSfxFile) {
              const recRelPath =
                sfxCheck.recommendedConcept === 'thunder'
                  ? 'thunder_lightning/thunder_crack_rumble.mp3'
                  : `events/${sfxCheck.recommendedSfxFile}`;
              targetScene.muteAutoSfx = false;
              targetScene.customSfx = {
                path: recRelPath,
                label: sfxCheck.recommendedSfxFile,
                volumeDb: -18,
              };
            }

            await writeJsonFileAtomic(timelinePath, doc);
            return snap;
          });

          const appliedDesc =
            sfxCheck.kind === 'contradictory_sfx'
              ? `Görselle çelişen fiziksel SFX temizlendi (${sfxCheck.assignedSfxName || ''})`
              : `Eksik görsel-işitsel SFX atandı (${sfxCheck.recommendedSfxFile || 'thunder_crack_rumble.mp3'})`;

          previousSnapshots.push({
            sceneIndex,
            orderNumber,
            fixKind: 'sfx',
            previousSfx: prevSfx,
            appliedDescriptionTr: appliedDesc,
          });
          fixedScenes.push({
            sceneIndex,
            orderNumber,
            fixKind: 'sfx',
            category: sfxMismatchIssue.category,
            confidence: 1.0,
            detailTr: appliedDesc,
          });
          handledSceneIndices.add(sceneIndex);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'SFX onarım hatası';
          needsHumanReview.push({
            sceneIndex,
            orderNumber,
            category: sfxMismatchIssue.category,
            reasonTr: `0-kota SFX onarımı uygulanamadı: ${msg}`,
          });
        }
        if (nonStaleIssues.length === 1) continue;
      }
    }

    const isCustomHtmlScene = Boolean(
      scene.motionSpec?.customHtmlPath ||
        scene.motionSpec?.inlineHtml ||
        scene.customHtmlPath ||
        scene.motionSpec?.template === 'custom_html'
    );

    // 2) Safe Tier A: custom_html repair via AI with integrity check
    if (isCustomHtmlScene && SAFE_HTML_FIXABLE_CATEGORIES.has(primaryIssue.category)) {
      if (!llmInvoker) {
        needsHumanReview.push({
          sceneIndex,
          orderNumber,
          category: primaryIssue.category,
          reasonTr: 'HTML otomatik düzeltme için aktif Hydrogen/Colab LLM bağlantısı gerekli.',
        });
        continue;
      }

      try {
        const htmlFix = await fixSceneCustomHtmlWithAi({
          projectDir,
          projectSlug,
          sceneIndex,
          issue: {
            category: primaryIssue.category,
            severity: primaryIssue.severity,
            visualObservation: primaryIssue.visualObservation,
            evidence: primaryIssue.evidence,
            fixHint: primaryIssue.fixHint,
          },
          llmInvoker,
          signal,
        });

        previousSnapshots.push({
          sceneIndex,
          orderNumber,
          fixKind: 'html',
          previousHtml: htmlFix.previousHtml,
          previousCustomHtmlPath: htmlFix.previousCustomHtmlPath,
          previousInlineHtml: htmlFix.previousInlineHtml,
          previousRenderedPath: htmlFix.previousRenderedPath,
          appliedDescriptionTr: `custom_html otomatik düzeltildi (${primaryIssue.category})`,
        });
        fixedScenes.push({
          sceneIndex,
          orderNumber,
          fixKind: 'html',
          category: primaryIssue.category,
          detailTr: `custom_html güvenli yama ile onarıldı (${primaryIssue.category}).`,
        });
        staleScenesToRender.push({
          sceneIndex,
          orderNumber,
          detailTr: `Sahne #${orderNumber} HTML yamalandı; MP4 yeniden render edilmeli.`,
        });
        handledSceneIndices.add(sceneIndex);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'HTML doğrulama/yama hatası';
        needsHumanReview.push({
          sceneIndex,
          orderNumber,
          category: primaryIssue.category,
          reasonTr: `HTML güvenli yama atlandı (bozuk kod yazılmadı): ${msg}`,
        });
      }
      continue;
    }

    // 3) v5.0.0: Blind archive media auto-swap PERMANENTLY REMOVED!
    // Never randomly swap the director's visuals from the local archive without explicit decision.
    if (!isCustomHtmlScene && SAFE_VISUAL_FIXABLE_CATEGORIES.has(primaryIssue.category)) {
      needsHumanReview.push({
        sceneIndex,
        orderNumber,
        category: primaryIssue.category,
        reasonTr:
          'Görsel/medya değişikliği yönetmen kararı gerektirir; kör arşiv takası (v5.0.0) devre dışı bırakıldı.',
      });
      continue;
    }

    // 4) Untouchable / Human-Review-Only categories (e.g. missing_media requiring bot gen, audio, unknown)
    if (!handledSceneIndices.has(sceneIndex)) {
      needsHumanReview.push({
        sceneIndex,
        orderNumber,
        category: primaryIssue.category,
        reasonTr:
          primaryIssue.category === 'missing_media'
            ? 'Eksik medya için yeni üretim veya manuel seçim gerekiyor (otomatik dokunulmadı).'
            : `Bu bulgu türü (${primaryIssue.category}) güvenli otopilot kapsamı dışındadır; insan onayı bekleniyor.`,
      });
    }
  }

  // Persist batch snapshot history atomically for reliable 1-click revert
  if (previousSnapshots.length > 0) {
    const historyPath = resolveInsideDir(projectDir, 'qa_batch_history.json');
    if (historyPath) {
      await withProjectTimelineLock(projectSlug, async () => {
        let records: StoredQaBatchRecord[] = [];
        if (fs.existsSync(historyPath)) {
          const parsed = await readJsonWithRetry<StoredQaBatchRecord[]>(historyPath).catch(() => []);
          if (Array.isArray(parsed)) records = parsed;
        }
        records.push({
          batchId,
          createdAt: new Date().toISOString(),
          previousSnapshots,
        });
        // Keep last 10 batches
        if (records.length > 10) records = records.slice(-10);
        await writeJsonFileAtomic(historyPath, records);
      });
    }
  }

  const uniqueStale: SafeAutoFixStaleSceneItem[] = [];
  const seenStaleIdx = new Set<number>();
  for (const st of staleScenesToRender) {
    if (!seenStaleIdx.has(st.sceneIndex)) {
      seenStaleIdx.add(st.sceneIndex);
      uniqueStale.push(st);
    }
  }

  const summaryTr = `${fixedScenes.length} sahne düzeltildi · ${needsHumanReview.length} sahne insan onayı bekliyor${
    uniqueStale.length > 0 ? ` · ${uniqueStale.length} sahne yeniden render bekliyor` : ''
  }`;

  return {
    batchId,
    fixedCount: fixedScenes.length,
    fixedScenes,
    needsHumanReview,
    staleScenesToRender: uniqueStale,
    previousSnapshots,
    summaryTr,
  };
}

/**
 * v4.4-C: 1-Click Atomic Batch Undo (`revertQualityAuditBatchFix`).
 * Restores every HTML file and timeline scene snapshot from a Safe Auto-Fix batch verbatim.
 */
export async function revertQualityAuditBatchFix(
  params: RevertQualityAuditBatchFixParams
): Promise<RevertQualityAuditBatchFixResult> {
  const { projectDir, projectSlug, batchId } = params;
  if (!batchId || !String(batchId).trim()) {
    throw new Error('Geri alınacak batchId belirtilmedi.');
  }

  let snapshots = Array.isArray(params.previousSnapshots) ? params.previousSnapshots : [];
  if (snapshots.length === 0) {
    const historyPath = resolveInsideDir(projectDir, 'qa_batch_history.json');
    if (historyPath && fs.existsSync(historyPath)) {
      const records = await readJsonWithRetry<StoredQaBatchRecord[]>(historyPath).catch(() => []);
      const found = Array.isArray(records) ? records.find((r) => r.batchId === batchId) : undefined;
      if (found && Array.isArray(found.previousSnapshots)) {
        snapshots = found.previousSnapshots;
      }
    }
  }

  if (snapshots.length === 0) {
    throw new Error(`Geri alınacak toplu düzeltme kaydı bulunamadı (${batchId}).`);
  }

  const revertedScenes: number[] = [];
  for (const snap of snapshots) {
    if (snap.fixKind === 'sfx') {
      const timelinePath = resolveInsideDir(projectDir, 'timeline.json');
      if (timelinePath && fs.existsSync(timelinePath)) {
        await withProjectTimelineLock(projectSlug, async () => {
          const doc = await readJsonWithRetry<Record<string, unknown>>(timelinePath);
          const docScenes = Array.isArray(doc.scenes)
            ? (doc.scenes as Array<Record<string, unknown>>)
            : [];
          const targetScene = docScenes[snap.sceneIndex];
          if (targetScene) {
            if (snap.previousSfx?.customSfx) {
              targetScene.customSfx = snap.previousSfx.customSfx;
            } else {
              delete targetScene.customSfx;
            }
            if (snap.previousSfx?.sfx !== undefined) {
              targetScene.sfx = snap.previousSfx.sfx;
            } else {
              delete targetScene.sfx;
            }
            if (snap.previousSfx?.muteAutoSfx === true) {
              targetScene.muteAutoSfx = true;
            } else {
              delete targetScene.muteAutoSfx;
            }
            if (snap.previousSfx?.sfxLocked === true) {
              targetScene.sfxLocked = true;
            } else {
              delete targetScene.sfxLocked;
            }
            await writeJsonFileAtomic(timelinePath, doc);
          }
        });
      }
      revertedScenes.push(snap.sceneIndex);
      continue;
    }

    if (snap.fixKind === 'chapter_cut' && snap.previousChapterCut) {
      const timelinePath = resolveInsideDir(projectDir, 'timeline.json');
      const prevCut = snap.previousChapterCut;
      if (timelinePath && fs.existsSync(timelinePath)) {
        await withProjectTimelineLock(projectSlug, async () => {
          const doc = await readJsonWithRetry<Record<string, unknown>>(timelinePath);
          const docScenes = Array.isArray(doc.scenes)
            ? (doc.scenes as Array<Record<string, unknown>>)
            : [];
          const targetScene = docScenes[snap.sceneIndex];
          if (targetScene) {
            targetScene.startSec = prevCut.targetStartSec;
            targetScene.durationSec = prevCut.targetDurationSec;
            if (typeof prevCut.targetRenderDurationSec === 'number') {
              targetScene.renderDurationSec = prevCut.targetRenderDurationSec;
            }
          }
          if (
            typeof prevCut.prevSceneIndex === 'number' &&
            docScenes[prevCut.prevSceneIndex]
          ) {
            const prevScene = docScenes[prevCut.prevSceneIndex];
            if (typeof prevCut.prevEndSec === 'number') {
              prevScene.endSec = prevCut.prevEndSec;
            }
            if (typeof prevCut.prevDurationSec === 'number') {
              prevScene.durationSec = prevCut.prevDurationSec;
            }
            if (typeof prevCut.prevRenderDurationSec === 'number') {
              prevScene.renderDurationSec = prevCut.prevRenderDurationSec;
            }
          }
          if (
            typeof prevCut.chapterIndex === 'number' &&
            typeof prevCut.prevChapterStartSec === 'number' &&
            Array.isArray(doc.chapterTitles) &&
            doc.chapterTitles[prevCut.chapterIndex] &&
            typeof doc.chapterTitles[prevCut.chapterIndex] === 'object'
          ) {
            (doc.chapterTitles[prevCut.chapterIndex] as Record<string, unknown>).startSec =
              prevCut.prevChapterStartSec;
          }
          await writeJsonFileAtomic(timelinePath, doc);
        });
      }
      revertedScenes.push(snap.sceneIndex);
      continue;
    }

    if (snap.fixKind === 'text' && snap.previousTextFields) {
      const timelinePath = resolveInsideDir(projectDir, 'timeline.json');
      const prevText = snap.previousTextFields;
      if (timelinePath && fs.existsSync(timelinePath)) {
        await withProjectTimelineLock(projectSlug, async () => {
          const doc = await readJsonWithRetry<Record<string, unknown>>(timelinePath);
          const docScenes = Array.isArray(doc.scenes)
            ? (doc.scenes as Array<Record<string, unknown>>)
            : [];
          const targetScene = docScenes[snap.sceneIndex];
          if (targetScene) {
            if (prevText.cleanTitle !== undefined) targetScene.cleanTitle = prevText.cleanTitle;
            if (prevText.title !== undefined) targetScene.title = prevText.title;
            if (prevText.era !== undefined) targetScene.era = prevText.era;
            if (prevText.motionSpecData && targetScene.motionSpec && typeof targetScene.motionSpec === 'object') {
              const ms = targetScene.motionSpec as Record<string, unknown>;
              const msData = (ms.data && typeof ms.data === 'object' ? ms.data : {}) as Record<string, unknown>;
              for (const [k, v] of Object.entries(prevText.motionSpecData)) {
                if (v !== undefined) msData[k] = v;
              }
              ms.data = msData;
              targetScene.motionSpec = ms;
            }
            await writeJsonFileAtomic(timelinePath, doc);
          }
        });
      }
      revertedScenes.push(snap.sceneIndex);
      continue;
    }

    await revertQualityAuditSceneFix({
      projectDir,
      projectSlug,
      sceneIndex: snap.sceneIndex,
      revertType: snap.fixKind === 'media' ? 'media' : 'html',
      previousHtml: snap.previousHtml,
      previousCustomHtmlPath: snap.previousCustomHtmlPath,
      previousInlineHtml: snap.previousInlineHtml,
      previousRenderedPath: snap.previousRenderedPath,
      previousMedia: snap.previousMedia,
    });
    revertedScenes.push(snap.sceneIndex);
  }

  // Mark qa_audit_report.json autoHeal as reverted if matching batchId
  const reportPath = resolveInsideDir(projectDir, 'qa_audit_report.json');
  if (reportPath && fs.existsSync(reportPath)) {
    try {
      await withProjectTimelineLock(projectSlug, async () => {
        const rep = await readJsonWithRetry<QualityAuditReport>(reportPath);
        if (rep?.autoHeal?.batchId === batchId) {
          rep.autoHeal.reverted = true;
          await writeJsonFileAtomic(reportPath, rep);
        }
      });
    } catch {
      // Non-fatal
    }
  }

  return {
    ok: true,
    batchId,
    revertedCount: revertedScenes.length,
    revertedScenes,
  };
}

// ---------------------------------------------------------------------------
// 10. v5.0.0 — Zero-Click Safe Auto-Heal & Noise-Free Director Report Filter
// ---------------------------------------------------------------------------

const PROTECTED_BRAND_HTML_NAME_RE = /(?:^|[/\\])brand_(?:intro|outro)(?:\.html)?$/i;

const AUTO_HEALABLE_HTML_DEFECT_RE =
  /(?:3d\s+(?:yamul|e[ğg]im|tilt|perspective)|perspective\s*\(|rotate[xyz]\s*\(|skew[xy]?\s*\(|blur\s*\(|bulan[ıi]k|erken\s+opacity|opacity\s*:\s*0|safe[-\s]?box|kenar\s+ta[şs]ma|overflow)/i;

const DIRECTOR_CRITICAL_ACTIONABLE_SIGNAL_RE =
  /(?:[öo]l[üu]\s*(?:kare|ekran)|bo[şs]\s*(?:kare|ekran)|siyah\s*(?:ekran|kare|[çc]er[çc]eve|kenar)|k[üu][çc][üu]lm[üu][şs]|letterbox|pillarbox|bozuk\s*(?:ai|yz)?\s*yaz[ıi]|uydurma\s*harf|garbled|filigran|watermark|archival\s+record|fig\.\s*\d|museum\s+plaque|anakronizm|anachronism|eksik\s*medya|bulunamad[ıi]|duble\s*medya|youtube\s*(?:politika|hassas|ihlal)|kanl[ıi]\s*b[ıi][çc]ak|b[ıi][çc]ak\s*(?:g[öo]steriliyor|u[çc]u)|[çc]ocuk\s*kurban|bo[şs]\s*[çc]ember|hilal|test\s*deseni|g[öo]rsel\s*alakas[ıi]z|yabanc[ıi]\s*proje|cross[_-]?era)/i;

const COSMETIC_LOW_IMPACT_NITPICK_RE =
  /(?:renk\s+tonu\s*(?:biraz|hafif)|kontrast\s*(?:biraz|hafif|art[ıi]r[ıi]labilir)|daha\s+(?:parlak|canl[ıi]|dramatik|koyu|s[ıi]cak|so[ğg]uk)\s+olabilir|estetik\s+[öo]neri|kozmetik|k[üu][çc][üu]k\s+(?:g[öo]rsel|stil|tipografi|bo[şs]luk|kenar)\s*(?:tercih|ayar|iyile[şs]tirme)|kompozisyon\s+(?:biraz|hafif)?\s*iyile[şs]tirilebilir|font\s*boyutu\s*(?:biraz|hafif)|padding|margin|sat[ıi]r\s+aral[ıi][ğg][ıi]|g[öo]lge\s*(?:biraz|hafif)|parlakl[ıi]k\s*(?:biraz|hafif)|hafif\s+(?:renk|ton|ayd[ıi]nlatma)\s+fark[ıi])/i;

/**
 * v5.0.0: Zero-Noise Director Report Filter.
 * Suppresses already auto-healed technical items, stale_animation reminders, and cosmetic
 * low-impact nitpicks so ONLY genuine director-decision findings remain in the active list
 * (dead/blank frames, black-bordered shrink, garbled AI text, real era anachronism,
 * missing/duplicate media, YouTube policy risk, wrong iconography, severe visual mismatch).
 */
export function filterNoiseIssuesForDirectorReport(params: {
  issues: QualityAuditIssue[];
  autoHealedKeys?: ReadonlySet<string>;
}): {
  kept: QualityAuditIssue[];
  suppressedCount: number;
  suppressedIssues: QualityAuditIssue[];
} {
  const autoHealedKeys = params.autoHealedKeys ?? new Set<string>();
  const kept: QualityAuditIssue[] = [];
  const suppressedIssues: QualityAuditIssue[] = [];

  for (const issue of params.issues) {
    if (!issue) continue;
    const combined = `${issue.visualObservation || ''} ${issue.evidence || ''} ${issue.fixHint || ''}`;

    // 1. Suppress issues that were already silently healed by Zero-Click Safe Auto-Heal
    if (
      issue.issueCode === 'chapter_cut_mid_word' &&
      autoHealedKeys.has(`${issue.sceneIndex}:chapter_cut`)
    ) {
      suppressedIssues.push(issue);
      continue;
    }
    if (
      issue.issueCode === 'local_sfx_visual_mismatch' &&
      autoHealedKeys.has(`${issue.sceneIndex}:sfx`)
    ) {
      suppressedIssues.push(issue);
      continue;
    }
    if (
      autoHealedKeys.has(`${issue.sceneIndex}:html`) &&
      (issue.issueCode === 'local_html_overflow_risk' ||
        (issue.severity !== 'critical' && AUTO_HEALABLE_HTML_DEFECT_RE.test(combined)))
    ) {
      suppressedIssues.push(issue);
      continue;
    }

    // 2. Suppress stale_animation yellow cards (already tracked silently in productionAudit & auto-rendered)
    if (issue.category === 'stale_animation' && issue.severity !== 'critical') {
      suppressedIssues.push(issue);
      continue;
    }

    // 3. Always keep critical/high issues and genuine director-decision categories/signals
    if (
      issue.severity === 'critical' ||
      issue.severity === 'high' ||
      issue.category === 'missing_media' ||
      issue.category === 'duplicate_media' ||
      issue.category === 'anachronism' ||
      issue.category === 'iconography' ||
      DIRECTOR_CRITICAL_ACTIONABLE_SIGNAL_RE.test(combined)
    ) {
      kept.push(issue);
      continue;
    }

    // 4. Suppress low-impact cosmetic / subjective warnings that do not affect viewers
    if (issue.severity === 'warning' && COSMETIC_LOW_IMPACT_NITPICK_RE.test(combined)) {
      suppressedIssues.push(issue);
      continue;
    }

    kept.push(issue);
  }

  return {
    kept,
    suppressedCount: suppressedIssues.length,
    suppressedIssues,
  };
}

export interface RunZeroClickSafeAutoHealParams {
  projectDir: string;
  projectSlug: string;
  timeline?: AuditTimelineDocument;
  sfxLibraryDir?: string;
  themeId?: string;
}

/**
 * v5.2.4 — Normalizes line endings, trailing horizontal whitespace, and consecutive
 * blank lines so Auto-Heal NEVER rewrites an already-clean custom_html file or
 * falsely flips `needsRerender = true` across repeated renders.
 */
export function normalizeHtmlForIdempotentDiff(html: string): string {
  return String(html || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/**
 * v5.0.0 — Zero-Click Safe Auto-Heal (0 LLM, 100% deterministic, 100% reversible).
 * Runs silently at audit start & before final export WITHOUT asking the user:
 *  1) `custom_html` 3D tilt/warp, foreground blur, early opacity:0 exit & 4-edge safe-box cleanup
 *     via `rethemeAndSharpenCustomHtml` (strictly skips `brand_intro.html` / `brand_outro.html`).
 *  2) Contradictory physical SFX cleanup & missing physical SFX auto-assignment
 *     (strictly skips user-locked `scene.sfxLocked === true` scenes!).
 *  3) Mid-speech chapter cut snapping to real silence valleys (`snapChapterCuts`).
 * NEVER touches/swaps user images or archive media!
 */
export async function runZeroClickSafeAutoHeal(
  params: RunZeroClickSafeAutoHealParams
): Promise<ZeroClickAutoHealSummary> {
  const { projectDir, projectSlug } = params;
  const timelinePath = resolveInsideDir(projectDir, 'timeline.json');
  const batchId = `qa_autoheal_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

  const emptySummary: ZeroClickAutoHealSummary = {
    batchId,
    healedCount: 0,
    htmlCount: 0,
    sfxCount: 0,
    chapterCutCount: 0,
    textCount: 0,
    skippedLockedSfxCount: 0,
    items: [],
    previousSnapshots: [],
    summaryTr: '',
  };

  if (!timelinePath || !fs.existsSync(timelinePath)) {
    return emptySummary;
  }

  const timeline =
    params.timeline || (await readJsonWithRetry<AuditTimelineDocument>(timelinePath));
  const scenes = Array.isArray(timeline.scenes) ? timeline.scenes : [];
  if (scenes.length === 0) {
    return emptySummary;
  }

  const items: ZeroClickAutoHealItem[] = [];
  const previousSnapshots: SafeAutoFixBatchSnapshot[] = [];
  let htmlCount = 0;
  let sfxCount = 0;
  let chapterCutCount = 0;
  let textCount = 0;
  let skippedLockedSfxCount = 0;

  const resolvedThemeId =
    params.themeId ||
    String(
      (timeline as unknown as Record<string, unknown>).motionThemeId ||
        (timeline.brandPackaging as Record<string, unknown> | undefined)?.motionThemeId ||
        DEFAULT_MOTION_THEME_ID
    );
  const resolvedCulturalMotif = String(
    (timeline as unknown as Record<string, unknown>).culturalMotif ||
      (timeline.brandPackaging as Record<string, unknown> | undefined)?.culturalMotif ||
      'classic'
  );

  // -------------------------------------------------------------------------
  // 1) custom_html deterministic 2D sharpness / warp / blur / early-opacity / safe-box heal
  //    (brand_intro.html & brand_outro.html strictly excluded; v5.2.4 idempotent diff shield)
  // -------------------------------------------------------------------------
  const htmlMutations: Array<{
    sceneIndex: number;
    orderNumber: number;
    absPath: string | null;
    relPath: string | null;
    isInline: boolean;
    previousHtml: string;
    nextHtml: string;
    previousRenderedPath: string | null;
  }> = [];

  for (let sceneIndex = 0; sceneIndex < scenes.length; sceneIndex++) {
    const scene = scenes[sceneIndex];
    if (!scene) continue;
    const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
    const tplName = String(scene.motionSpec?.template || '').trim();
    const rawCustomPath = String(scene.motionSpec?.customHtmlPath || scene.customHtmlPath || '').trim();
    const isBrandFile =
      tplName === 'brand_intro' ||
      tplName === 'brand_outro' ||
      PROTECTED_BRAND_HTML_NAME_RE.test(rawCustomPath) ||
      PROTECTED_BRAND_HTML_NAME_RE.test(String(scene.filename || ''));
    if (isBrandFile) continue;

    const isCustomHtml = Boolean(
      rawCustomPath || scene.motionSpec?.inlineHtml || tplName === 'custom_html'
    );
    if (!isCustomHtml) continue;

    let origHtml = '';
    let absHtmlPath: string | null = null;
    let isInline = false;

    if (rawCustomPath) {
      const candidate = resolveInsideDir(projectDir, rawCustomPath);
      if (candidate && fs.existsSync(candidate) && !PROTECTED_BRAND_HTML_NAME_RE.test(candidate)) {
        origHtml = await fsp.readFile(candidate, 'utf-8').catch(() => '');
        absHtmlPath = candidate;
      }
    }
    if (!origHtml && typeof scene.motionSpec?.inlineHtml === 'string' && scene.motionSpec.inlineHtml.trim()) {
      origHtml = scene.motionSpec.inlineHtml;
      isInline = true;
    }
    if (!origHtml) continue;

    const sharpenedBase = rethemeAndSharpenCustomHtml(
      origHtml,
      resolvedThemeId,
      tplName,
      resolvedCulturalMotif
    );
    const properNounHtmlRes = sanitizeHtmlVisibleTurkishProperNouns(sharpenedBase || origHtml);
    const sharpened = properNounHtmlRes.text;
    // v5.2.4: Idempotent normalized diff check — NEVER rewrite disk or bump needsRerender/healedCount
    // when the HTML is already clean/normalized (fixes #47/#109 infinite Auto-Heal loop).
    if (
      sharpened &&
      normalizeHtmlForIdempotentDiff(origHtml) !== normalizeHtmlForIdempotentDiff(sharpened)
    ) {
      htmlMutations.push({
        sceneIndex,
        orderNumber,
        absPath: absHtmlPath,
        relPath: rawCustomPath || null,
        isInline,
        previousHtml: origHtml,
        nextHtml: sharpened,
        previousRenderedPath: scene.motionSpec?.renderedPath ?? null,
      });
    }
  }

  for (const mut of htmlMutations) {
    if (mut.absPath) {
      await fsp.writeFile(mut.absPath, mut.nextHtml, 'utf-8');
    }
    previousSnapshots.push({
      sceneIndex: mut.sceneIndex,
      orderNumber: mut.orderNumber,
      fixKind: 'html',
      previousHtml: mut.previousHtml,
      previousCustomHtmlPath: mut.relPath,
      previousInlineHtml: mut.isInline ? mut.previousHtml : null,
      previousRenderedPath: mut.previousRenderedPath,
      appliedDescriptionTr: `Sahne #${mut.orderNumber} custom_html keskinlik, 0deg düz 2D ve 4-kenar güvenli alan iyileştirmesi`,
    });
    items.push({
      sceneIndex: mut.sceneIndex,
      orderNumber: mut.orderNumber,
      kind: 'html',
      detailTr: `Sahne #${mut.orderNumber} HTML 3D yamulma/bulanıklık/erken kapanış temizlendi`,
    });
    htmlCount += 1;
  }

  // -------------------------------------------------------------------------
  // 2) Audio-Visual SFX mismatch cleanup & missing physical SFX assignment
  //    (strictly skips user-locked `sfxLocked: true` scenes!)
  // -------------------------------------------------------------------------
  const sfxUpdates: Array<{
    sceneIndex: number;
    orderNumber: number;
    prevSfx: NonNullable<SafeAutoFixBatchSnapshot['previousSfx']>;
    nextCustomSfx?: AuditTimelineScene['customSfx'];
    nextMuteAutoSfx?: boolean;
    clearSfxField?: boolean;
    detailTr: string;
  }> = [];

  for (let sceneIndex = 0; sceneIndex < scenes.length; sceneIndex++) {
    const scene = scenes[sceneIndex];
    if (!scene) continue;
    const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
    if (scene.sfxLocked === true) {
      skippedLockedSfxCount += 1;
      continue;
    }

    const syncRes = autoSyncSingleSceneSfx({
      id: scene.id,
      orderNumber,
      startSec: typeof scene.startSec === 'number' ? scene.startSec : 0,
      durationSec: typeof scene.durationSec === 'number' ? scene.durationSec : 8,
      cleanTitle: scene.cleanTitle,
      title: scene.title,
      matchedExcerpt: scene.matchedExcerpt,
      transcriptSnippet: scene.transcriptSnippet,
      imagePrompt: scene.imagePrompt,
      visualPrompt: scene.visualPrompt,
      visualDescription: scene.visualDescription,
      mediaType: scene.mediaType,
      filename: scene.filename,
      sourceFile: scene.sourceFile,
      atmosphereTag: scene.atmosphereTag,
      atmosphereFx: scene.atmosphereFx,
      mediaMeta: scene.mediaMeta,
      candidatesUsed: scene.candidatesUsed,
      videoClips: scene.videoClips,
      customSfx: scene.customSfx,
      muteAutoSfx: scene.muteAutoSfx,
      sfxLocked: scene.sfxLocked,
      sfx: scene.sfx,
      motionSpec: scene.motionSpec as never,
    });

    if (syncRes.changed) {
      sfxUpdates.push({
        sceneIndex,
        orderNumber,
        prevSfx: {
          customSfx: scene.customSfx ?? null,
          muteAutoSfx: scene.muteAutoSfx === true,
          sfx: typeof scene.sfx === 'string' ? scene.sfx : undefined,
          sfxLocked: false,
        },
        nextCustomSfx: syncRes.scene.customSfx,
        nextMuteAutoSfx: syncRes.scene.muteAutoSfx,
        clearSfxField: syncRes.action === 'cleared_contradictory',
        detailTr: syncRes.detailTr || `Sahne #${orderNumber} SFX otomatik hizalandı`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 3) Mid-speech chapter cut snapping to real silence valleys (`snapChapterCuts`)
  // -------------------------------------------------------------------------
  const detectedNarration = findProjectSourceNarrationAudio(projectDir, timeline);
  const narrationAbs = detectedNarration
    ? resolveInsideDir(projectDir, detectedNarration.relPath)
    : null;
  const chapterCutIssues = await auditChapterCutMidSpeechDeterministic({
    projectDir,
    timeline,
    scenes,
    targetIndices: scenes.map((_, i) => i),
    narrationFileAbs: narrationAbs,
  });

  const chapterSnaps = chapterCutIssues.filter(
    (iss) =>
      iss.issueCode === 'chapter_cut_mid_word' &&
      typeof iss.suggestedSec === 'number' &&
      Number.isFinite(iss.suggestedSec) &&
      iss.suggestedSec >= 0 &&
      Number.isInteger(iss.sceneIndex) &&
      iss.sceneIndex >= 0 &&
      iss.sceneIndex < scenes.length
  );

  // -------------------------------------------------------------------------
  // 4) v5.0.7: 0-LLM Safe Turkish Proper Noun & Spelling Auto-Heal (`FÜRAT -> FIRAT`, `Mezepotamya -> Mezopotamya`)
  // -------------------------------------------------------------------------
  const textSanitizePlan: Array<{
    sceneIndex: number;
    orderNumber: number;
    pairsLabel: string;
  }> = [];
  for (let sceneIndex = 0; sceneIndex < scenes.length; sceneIndex++) {
    const scene = scenes[sceneIndex];
    if (!scene) continue;
    const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
    const dryRun = sanitizeSceneTurkishTextFields(scene, { mutate: false });
    if (dryRun.changed) {
      const pairs = Array.from(
        new Set(dryRun.changes.flatMap((c) => c.matches.map((m) => `${m.from} → ${m.to}`)))
      ).slice(0, 4);
      textSanitizePlan.push({
        sceneIndex,
        orderNumber,
        pairsLabel: pairs.join(', '),
      });
    }
  }

  // Apply all timeline.json mutations (inlineHtml, needsRerender, SFX, chapter cuts, Turkish proper nouns) in ONE atomic lock!
  // v5.0.5: Also persist `sfxAutoSynced = true` so `render_v2.py` / `micro_sfx.py` never injects
  // unseen event SFX behind empty UI cards ("Görmediğin Ses Çalmaz!").
  const needsSfxSyncMarker =
    scenes.length > 0 && (timeline as Record<string, unknown>).sfxAutoSynced !== true;
  if (
    htmlMutations.length > 0 ||
    sfxUpdates.length > 0 ||
    chapterSnaps.length > 0 ||
    textSanitizePlan.length > 0 ||
    needsSfxSyncMarker
  ) {
    await withProjectTimelineLock(projectSlug, async () => {
      const doc = await readJsonWithRetry<Record<string, unknown>>(timelinePath);
      const docScenes = Array.isArray(doc.scenes)
        ? (doc.scenes as Array<Record<string, unknown>>)
        : [];

      // Apply HTML inline updates & stale marker
      for (const mut of htmlMutations) {
        const targetScene = docScenes[mut.sceneIndex];
        if (!targetScene) continue;
        const ms =
          targetScene.motionSpec && typeof targetScene.motionSpec === 'object'
            ? (targetScene.motionSpec as Record<string, unknown>)
            : {};
        if (mut.isInline) {
          ms.inlineHtml = mut.nextHtml;
        }
        if (ms.renderedPath) {
          ms.needsRerender = true;
        }
        targetScene.motionSpec = ms;
      }

      // Apply SFX updates (double-check sfxLocked on fresh doc!)
      for (const upd of sfxUpdates) {
        const targetScene = docScenes[upd.sceneIndex];
        if (!targetScene || targetScene.sfxLocked === true) continue;
        if (upd.clearSfxField) {
          delete targetScene.customSfx;
          delete targetScene.sfx;
          targetScene.muteAutoSfx = true;
        } else if (upd.nextCustomSfx) {
          targetScene.muteAutoSfx = false;
          targetScene.customSfx = upd.nextCustomSfx;
        }
        previousSnapshots.push({
          sceneIndex: upd.sceneIndex,
          orderNumber: upd.orderNumber,
          fixKind: 'sfx',
          previousSfx: upd.prevSfx,
          appliedDescriptionTr: upd.detailTr,
        });
        items.push({
          sceneIndex: upd.sceneIndex,
          orderNumber: upd.orderNumber,
          kind: 'sfx',
          detailTr: upd.detailTr,
        });
        sfxCount += 1;
      }

      // Apply chapter cut silence snaps
      const chaptersArr = Array.isArray(doc.chapterTitles)
        ? (doc.chapterTitles as Array<Record<string, unknown>>)
        : [];

      for (const chIssue of chapterSnaps) {
        const scIdx = chIssue.sceneIndex;
        const targetScene = docScenes[scIdx];
        if (!targetScene) continue;
        const orderNumber =
          typeof targetScene.orderNumber === 'number' ? targetScene.orderNumber : scIdx + 1;

        const oldStartSec = Number(targetScene.startSec) || 0;
        const oldDurSec = Number(targetScene.durationSec) || 4;
        const oldRenderDurSec =
          typeof targetScene.renderDurationSec === 'number'
            ? targetScene.renderDurationSec
            : undefined;
        const targetEndSec = Number(targetScene.endSec) || oldStartSec + oldDurSec;
        const prevScene = scIdx > 0 ? docScenes[scIdx - 1] : null;
        const prevStartSec = prevScene ? Number(prevScene.startSec) || 0 : 0;
        const prevEndSec = prevScene ? Number(prevScene.endSec) : undefined;
        const prevDurSec = prevScene ? Number(prevScene.durationSec) : undefined;
        const prevRenderDurSec =
          prevScene && typeof prevScene.renderDurationSec === 'number'
            ? prevScene.renderDurationSec
            : undefined;

        const minAllowed = prevScene ? prevStartSec + 0.5 : 0;
        const maxAllowed = Math.max(minAllowed, targetEndSec - 0.5);
        const appliedSec =
          Math.round(Math.max(minAllowed, Math.min(maxAllowed, chIssue.suggestedSec!)) * 100) /
          100;

        if (Math.abs(appliedSec - oldStartSec) < 0.05) continue;

        if (prevScene) {
          prevScene.endSec = appliedSec;
          const nextPrevDur = Math.max(0.5, Math.round((appliedSec - prevStartSec) * 100) / 100);
          prevScene.durationSec = nextPrevDur;
          if (typeof prevScene.renderDurationSec === 'number') {
            prevScene.renderDurationSec = nextPrevDur;
          }
        }

        targetScene.startSec = appliedSec;
        const nextDur = Math.max(0.5, Math.round((targetEndSec - appliedSec) * 100) / 100);
        targetScene.durationSec = nextDur;
        if (typeof targetScene.renderDurationSec === 'number') {
          targetScene.renderDurationSec = nextDur;
        }

        let matchedChapterIdx = -1;
        let prevChapterStartSec: number | undefined;
        if (chaptersArr.length > 0) {
          const refSec = chIssue.currentCutSec ?? oldStartSec;
          if (chIssue.chapterTitle) {
            const normHint = chIssue.chapterTitle.trim().toLocaleLowerCase('tr-TR');
            matchedChapterIdx = chaptersArr.findIndex(
              (ch) => String(ch?.title || '').trim().toLocaleLowerCase('tr-TR') === normHint
            );
          }
          if (matchedChapterIdx < 0) {
            let bestDelta = Infinity;
            for (let ci = 0; ci < chaptersArr.length; ci++) {
              const chSec = Number(chaptersArr[ci]?.startSec);
              if (!Number.isFinite(chSec)) continue;
              const delta = Math.abs(chSec - refSec);
              if (delta < bestDelta && delta <= 8.0) {
                bestDelta = delta;
                matchedChapterIdx = ci;
              }
            }
          }
          if (matchedChapterIdx >= 0 && chaptersArr[matchedChapterIdx]) {
            const rawPrevCh = Number(chaptersArr[matchedChapterIdx].startSec);
            prevChapterStartSec = Number.isFinite(rawPrevCh) ? rawPrevCh : undefined;
            chaptersArr[matchedChapterIdx].startSec = appliedSec;
          }
        }

        const desc = `Sahne #${orderNumber} bölüm kesimi ${oldStartSec.toFixed(2)}s → ${appliedSec.toFixed(2)}s sessizlik vadisine hizalandı`;
        previousSnapshots.push({
          sceneIndex: scIdx,
          orderNumber,
          fixKind: 'chapter_cut',
          previousChapterCut: {
            ...(prevScene
              ? {
                  prevSceneIndex: scIdx - 1,
                  prevEndSec,
                  prevDurationSec: prevDurSec,
                  prevRenderDurationSec: prevRenderDurSec,
                }
              : {}),
            targetStartSec: oldStartSec,
            targetDurationSec: oldDurSec,
            ...(oldRenderDurSec !== undefined ? { targetRenderDurationSec: oldRenderDurSec } : {}),
            ...(matchedChapterIdx >= 0
              ? { chapterIndex: matchedChapterIdx, prevChapterStartSec }
              : {}),
          },
          appliedDescriptionTr: desc,
        });
        items.push({
          sceneIndex: scIdx,
          orderNumber,
          kind: 'chapter_cut',
          detailTr: desc,
        });
        chapterCutCount += 1;
      }

      // v5.0.7: Apply 0-LLM Turkish proper noun fixes with full revert snapshot
      for (const txtPlan of textSanitizePlan) {
        const targetScene = docScenes[txtPlan.sceneIndex];
        if (!targetScene) continue;
        const applied = sanitizeSceneTurkishTextFields(targetScene, { mutate: true });
        if (!applied.changed) continue;
        // If motionSpec.data text changed and a rendered MP4 already exists, mark needsRerender
        if (
          applied.previousFields.motionSpecData &&
          targetScene.motionSpec &&
          typeof targetScene.motionSpec === 'object'
        ) {
          const ms = targetScene.motionSpec as Record<string, unknown>;
          if (ms.renderedPath) {
            ms.needsRerender = true;
          }
        }
        const desc = `Sahne #${txtPlan.orderNumber} Türkçe özel isim/imla düzeltildi (${txtPlan.pairsLabel})`;
        previousSnapshots.push({
          sceneIndex: txtPlan.sceneIndex,
          orderNumber: txtPlan.orderNumber,
          fixKind: 'text',
          previousTextFields: applied.previousFields,
          appliedDescriptionTr: desc,
        });
        items.push({
          sceneIndex: txtPlan.sceneIndex,
          orderNumber: txtPlan.orderNumber,
          kind: 'text',
          detailTr: desc,
        });
        textCount += 1;
      }

      if (docScenes.length > 0) {
        doc.sfxAutoSynced = true;
      }

      await writeJsonFileAtomic(timelinePath, doc);
    });
  }

  // Persist batch snapshot history for guaranteed 1-click revert
  if (previousSnapshots.length > 0) {
    const historyPath = resolveInsideDir(projectDir, 'qa_batch_history.json');
    if (historyPath) {
      await withProjectTimelineLock(projectSlug, async () => {
        let records: StoredQaBatchRecord[] = [];
        if (fs.existsSync(historyPath)) {
          const parsed = await readJsonWithRetry<StoredQaBatchRecord[]>(historyPath).catch(() => []);
          if (Array.isArray(parsed)) records = parsed;
        }
        records.push({
          batchId,
          createdAt: new Date().toISOString(),
          previousSnapshots,
        });
        if (records.length > 10) records = records.slice(-10);
        await writeJsonFileAtomic(historyPath, records);
      });
    }
  }

  const healedCount = htmlCount + sfxCount + chapterCutCount + textCount;
  const parts: string[] = [];
  if (htmlCount > 0) parts.push(`${htmlCount} HTML keskinlik`);
  if (sfxCount > 0) parts.push(`${sfxCount} SFX uyum`);
  if (chapterCutCount > 0) parts.push(`${chapterCutCount} bölüm sessizlik hiza`);
  if (textCount > 0) parts.push(`${textCount} Türkçe imla`);

  const summaryTr =
    healedCount > 0
      ? `✅ ${healedCount} teknik detay otomatik iyileştirildi${parts.length > 0 ? ` (${parts.join(' · ')})` : ''}`
      : '';

  return {
    batchId,
    healedCount,
    htmlCount,
    sfxCount,
    chapterCutCount,
    textCount,
    skippedLockedSfxCount,
    items,
    previousSnapshots,
    summaryTr,
  };
}


