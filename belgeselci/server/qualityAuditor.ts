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
import {
  readJsonWithRetry,
  withProjectTimelineLock,
  writeJsonFileAtomic,
} from './timelineIo.ts';

export type QualityAuditSeverity = 'critical' | 'warning';

export type QualityAuditCategory =
  | 'anachronism'
  | 'iconography'
  | 'turkish_text'
  | 'visual_defect'
  | 'weak_match'
  | 'missing_media';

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
  visualObservation: string;
  evidence: string;
  fixHint: string;
  source: 'local' | 'vision';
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

export interface QualityAuditReport {
  auditedAt: string;
  scope: QualityAuditScope;
  localOnly?: boolean;
  eraAnchor: EraAnchorSheet | null;
  stats: QualityAuditStats;
  skippedScenes: QualityAuditSkippedScene[];
  issues: QualityAuditIssue[];
  partial?: boolean;
  stoppedReason?: string;
  errorCode?: string;
  modelUsed?: string;
}

export interface QualityAuditProgress {
  running: boolean;
  checked: number;
  total: number;
  currentScene: number | null;
  currentSceneTitle?: string;
  stage?: string;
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
  cleanTitle?: string;
  title?: string;
  era?: string;
  mediaType?: string;
  visualType?: string;
  customHtmlPath?: string;
  matchedExcerpt?: string;
  transcriptSnippet?: string;
  imagePrompt?: string;
  videoClips?: Array<{ path?: string; durationSec?: number }>;
  motionSpec?: {
    template?: string;
    renderedPath?: string;
    customHtmlPath?: string;
    inlineHtml?: string;
    data?: Record<string, unknown>;
  };
}

export interface AuditTimelineDocument {
  projectTitle?: string;
  projectSlug?: string;
  title?: string;
  scenes?: AuditTimelineScene[];
  chapterTitles?: Array<{ title?: string; eyebrow?: string; startSec?: number }>;
  transcriptSegments?: Array<{ text?: string; startSec?: number; endSec?: number }>;
}

export const QA_VISION_MAX_TOKENS = 1200;
export const QA_HYDROGEN_TIMEOUT_MS = 35_000;
export const QA_COLAB_TIMEOUT_MS = 90_000;
export const QA_HYDROGEN_CIRCUIT_COOLDOWN_MS = 90_000;
export const QA_MAX_ISSUES_PER_SCENE = 3;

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

export interface QualityAuditVisionCallParams {
  prompt: string;
  systemInstruction: string;
  imageBase64: string;
  imageMimeType: 'image/jpeg';
  label: string;
  allowFlashFallback: false;
  maxTokens?: number;
  hydrogenTimeoutMs?: number;
  colabTimeoutMs?: number;
  preferColabDirect?: boolean;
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
  tempDir?: string;
  hydrogenCircuitCooldownMs?: number;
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
  'missing_media',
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
  source: 'local' | 'vision';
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
    if (issue.severity === 'critical') {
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

    // Prefer critical over warning, and vision over local when both report the same evidence
    const severityRank = (s: QualityAuditSeverity) => (s === 'critical' ? 2 : 1);
    const shouldReplace =
      severityRank(candidate.severity) > severityRank(existing.severity) ||
      (severityRank(candidate.severity) === severityRank(existing.severity) &&
        candidate.source === 'vision' &&
        existing.source === 'local');

    if (shouldReplace) {
      byKey.set(key, {
        ...candidate,
        ...(existing.dismissed || candidate.dismissed ? { dismissed: true } : {}),
      });
    } else if (candidate.dismissed && !existing.dismissed) {
      existing.dismissed = true;
    }
  }

  const severityOrder = (s: QualityAuditSeverity) => (s === 'critical' ? 0 : 1);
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
// FFmpeg / FFprobe Subprocess Helpers (shell: false, timeout-protected)
// ---------------------------------------------------------------------------

function spawnCollectBuffer(
  cmd: string,
  args: string[],
  timeoutMs = 15_000
): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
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
      proc = spawn(cmd, args, {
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

function extractVisibleTextFromHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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

export async function runLocalPreChecks(params: {
  projectDir: string;
  scenes: AuditTimelineScene[];
  targetIndices?: number[];
}): Promise<QualityAuditIssue[]> {
  const issues: QualityAuditIssue[] = [];
  const indices =
    params.targetIndices && params.targetIndices.length > 0
      ? params.targetIndices
      : params.scenes.map((_, idx) => idx);

  for (const sceneIndex of indices) {
    const scene = params.scenes[sceneIndex];
    if (!scene) continue;

    const orderNumber = typeof scene.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
    const sceneTitle = String(scene.cleanTitle || scene.title || `Sahne #${orderNumber}`).trim();
    const target = resolveSceneMediaTarget(params.projectDir, scene, sceneIndex);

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

      // Check 1: English archival labels (ARCHIVAL RECORD, Fig. 1, Figure, Museum plaque)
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
            source: 'local',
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
          source: 'local',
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
    }

    // 2c. Frame luminance / flat-black blank frame detection (images + MP4 videos)
    if (target.absPath && target.sizeBytes > 0 && target.mediaKind !== 'none') {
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
        sampledAtSec = Number((duration * 0.55).toFixed(3));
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
    };
  } finally {
    await fsp.unlink(tmpJpegPath).catch(() => undefined);
  }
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
  const severityRank = (s: QualityAuditSeverity) => (s === 'critical' ? 2 : 1);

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
  const severity: QualityAuditSeverity = rawSev === 'critical' ? 'critical' : 'warning';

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
  };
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

  let timeline = options.timeline;
  if (!timeline) {
    const timelinePath = resolveInsideDir(projectDir, 'timeline.json');
    if (!timelinePath || !fs.existsSync(timelinePath)) {
      throw new Error(`Proje timeline.json dosyası bulunamadı (${projectSlug}).`);
    }
    timeline = await readJsonWithRetry<AuditTimelineDocument>(timelinePath);
  }

  const scenes = Array.isArray(timeline.scenes) ? timeline.scenes : [];
  const targetIndices = selectTargetSceneIndices(scenes, scope, sceneIndices);
  const startedAt = nowFn();

  const emitProgress = (patch: Partial<QualityAuditProgress>) => {
    if (!onProgress) return;
    onProgress({
      running: true,
      checked: 0,
      total: targetIndices.length,
      currentScene: null,
      startedAt,
      etaSec: null,
      error: null,
      errorCode: null,
      cancelled: false,
      ...patch,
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

  // Step 1: Zero-quota deterministic local pre-checks
  emitProgress({
    checked: 0,
    total: targetIndices.length,
    stage: 'Lokal deterministik ön-tarama yapılıyor...',
  });

  const localIssues = await runLocalPreChecks({
    projectDir,
    scenes,
    targetIndices,
  });

  if (localOnly) {
    const existingAnchor = await readExistingEraAnchor(projectDir);
    const mergedIssues = dedupeAndSortIssues(localIssues, previousDismissedById);
    const report: QualityAuditReport = {
      auditedAt: new Date().toISOString(),
      scope,
      localOnly: true,
      eraAnchor: existingAnchor,
      stats: computeQualityAuditStats({
        totalScenes: scenes.length,
        auditedScenes: targetIndices.length,
        skippedScenesCount: 0,
        issues: mergedIssues,
      }),
      skippedScenes: [],
      issues: mergedIssues,
    };

    const reportPath = resolveInsideDir(projectDir, 'qa_audit_report.json');
    if (reportPath) {
      await withProjectTimelineLock(projectSlug, async () => {
        await writeJsonFileAtomic(reportPath, report);
      });
    }

    emitProgress({
      running: false,
      checked: targetIndices.length,
      total: targetIndices.length,
      currentScene: null,
      etaSec: 0,
      stage: 'Lokal ön-tarama tamamlandı.',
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

  // Step 3: Two-Stage Forensic Vision Audit per scene (with 90s Hydrogen Circuit Breaker)
  if (!stoppedReason && visionInvoker) {
    const qaSystemInstruction = loadHarness('qa_auditor', undefined, {
      baseDir: harnessesDir,
    });
    const parseArr = parserHooks?.parseJsonArray || fallbackParseJsonArray;
    const anchorJsonCompact = JSON.stringify(eraAnchor || {});
    let avgSceneMs: number | null = null;
    let consecutiveHydrogenBusyFallback = 0;
    let hydrogenCooldownUntil = 0;

    for (let i = 0; i < targetIndices.length; i++) {
      if (signal?.aborted) {
        partial = true;
        stoppedReason = 'Denetim kullanıcı tarafından iptal edildi.';
        errorCode = 'QA_AUDIT_CANCELLED';
        break;
      }

      const sceneIndex = targetIndices[i];
      const scene = scenes[sceneIndex];
      const orderNumber = typeof scene?.orderNumber === 'number' ? scene.orderNumber : sceneIndex + 1;
      const sceneTitle = String(scene?.cleanTitle || scene?.title || `Sahne #${orderNumber}`).trim();
      const remaining = targetIndices.length - i;
      const etaSec =
        avgSceneMs !== null ? Math.max(1, Math.round((avgSceneMs * remaining) / 1000)) : null;

      emitProgress({
        checked: i,
        total: targetIndices.length,
        currentScene: orderNumber,
        currentSceneTitle: sceneTitle,
        etaSec,
        stage: `Sahne #${orderNumber} adli Vision taraması yapılıyor...`,
      });

      const sceneStart = Date.now();
      const target = resolveSceneMediaTarget(projectDir, scene, sceneIndex);
      if (!target.absPath || target.sizeBytes === 0 || target.mediaKind === 'none') {
        skippedScenes.push({
          sceneIndex,
          orderNumber,
          reason: 'Görsel/video karesi bulunamadığı için Vision taraması atlandı.',
        });
        continue;
      }

      const frame = await extractSceneAuditFrame({
        filePath: target.absPath,
        mediaKind: target.mediaKind,
        tempDir,
      });

      if (!frame) {
        skippedScenes.push({
          sceneIndex,
          orderNumber,
          reason: 'FFmpeg ile kare çıkarılamadı.',
        });
        continue;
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

      const promptLines = [
        `ERA_ANCHOR_SHEET: ${anchorJsonCompact}`,
        `SAHNE_BILGISI: sceneIndex=${sceneIndex}, orderNumber=${orderNumber}, title="${sceneTitle}", era="${scene.era || ''}", mediaType="${scene.mediaType || 'ai_image'}", visualType="${visualType}"`,
        `SAHNE_ANLATIMI: "${narration}"`,
        ...(isInfographicOrHud
          ? [
              `INFOGRAFIK_MUAFIYETI: Bu sahne bir belgesel HUD/infografik katmanıdır (visualType="${visualType}"). Modern tipografi, başlık/tarih rozeti, harita veya zaman çizelgesini anakronizm sayma; yalnızca gerçek İngilizce sızıntı, yanlış dini/kültürel ikonografi veya boş/bozuk katman varsa raporla.`,
            ]
          : []),
        `TALİMAT: Önce görseli Aşama 1 (Kör Adli Tarama) ile incele, sonra Aşama 2'de EraAnchorSheet (ve varsa timelineEras[]) + sahnenin KENDİ dönemi/anlatımıyla çapraz sorgula. Tüm alanlar %100 Türkçe olmalı (Türkçe İ/I kuralına uy; kesik ses anlatımını kusur sayma). Aynı sahne için en fazla ${QA_MAX_ISSUES_PER_SCENE} en kritik benzersiz bulgu döndür; kusur yoksa [] döndür. Her nesnede "sceneIndex", "severity", "category", "visualObservation" (saf görsel olgu), "evidence" (kural/anlatım çelişkisi — visualObservation kopyası olmasın), "fixHint" alanlarını doldur. Yalnızca geçerli JSON dizisi döndür.`,
      ];
      const prompt = promptLines.join('\n');

      const preferColabDirect = hydrogenCooldownUntil > nowFn();

      try {
        const visionRes = await visionInvoker({
          prompt,
          systemInstruction: qaSystemInstruction,
          imageBase64: frame.base64,
          imageMimeType: 'image/jpeg',
          label: `qa_vision:${projectSlug}:s${orderNumber}`,
          allowFlashFallback: false,
          maxTokens: QA_VISION_MAX_TOKENS,
          hydrogenTimeoutMs: QA_HYDROGEN_TIMEOUT_MS,
          colabTimeoutMs: QA_COLAB_TIMEOUT_MS,
          preferColabDirect,
          signal,
        });

        if (visionRes.modelUsed) lastModelUsed = visionRes.modelUsed;

        // 90s Hydrogen Circuit Breaker state update
        if (!preferColabDirect) {
          const usedColab = Boolean(
            visionRes.modelUsed && /(colab|qwen|custom)/i.test(visionRes.modelUsed)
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
          if (usedColab && hydrogenHit503Or429) {
            consecutiveHydrogenBusyFallback += 1;
            if (consecutiveHydrogenBusyFallback >= 2) {
              hydrogenCooldownUntil = nowFn() + Math.max(0, hydrogenCircuitCooldownMs);
              consecutiveHydrogenBusyFallback = 0;
            }
          } else if (!usedColab) {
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
        const cappedSceneIssues = dedupeAndCapSceneVisionIssues(
          sceneRawIssues,
          QA_MAX_ISSUES_PER_SCENE
        );
        visionIssues.push(...cappedSceneIssues);
        auditedVisionCount += 1;
      } catch (err) {
        if (isAbortOrCancelError(err) || signal?.aborted) {
          partial = true;
          stoppedReason = 'Denetim kullanıcı tarafından iptal edildi.';
          errorCode = 'QA_AUDIT_CANCELLED';
          break;
        }
        if (isFlashApprovalRequiredError(err)) {
          partial = true;
          stoppedReason =
            err instanceof Error
              ? err.message
              : 'Hydrogen ve Colab meşgul; kullanıcı onayı olmadan Flash kullanılmadı.';
          errorCode = 'FLASH_APPROVAL_REQUIRED';
          for (let rest = i; rest < targetIndices.length; rest++) {
            const rIdx = targetIndices[rest];
            skippedScenes.push({
              sceneIndex: rIdx,
              orderNumber: scenes[rIdx]?.orderNumber ?? rIdx + 1,
              reason: 'FLASH_APPROVAL_REQUIRED nedeniyle durduruldu',
            });
          }
          break;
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
      }

      const elapsed = Math.max(200, Date.now() - sceneStart);
      avgSceneMs = avgSceneMs === null ? elapsed : avgSceneMs * 0.6 + elapsed * 0.4;
    }
  } else if (!stoppedReason && !visionInvoker) {
    partial = true;
    stoppedReason = 'Aktif Vision LLM bağlantısı bulunamadığı için yalnızca lokal ön-tarama kaydedildi.';
  }

  const mergedIssues = dedupeAndSortIssues([...localIssues, ...visionIssues], previousDismissedById);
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
    checked: 0,
    total: 0,
    currentScene: null,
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
  return job ? { ...job.progress } : makeIdleQualityAuditProgress();
}

export function cancelQualityAuditJob(projectSlug: string): { cancelled: boolean } {
  const key = String(projectSlug || '').trim().toLowerCase();
  const job = activeAuditJobs.get(key);
  if (!job || !job.progress.running) {
    return { cancelled: false };
  }
  job.progress.cancelled = true;
  job.progress.stage = 'İptal ediliyor...';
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
      progress: { ...existing.progress },
    };
  }

  const controller = new AbortController();
  const job: ActiveQualityAuditJob = {
    controller,
    progress: {
      running: true,
      checked: 0,
      total: 0,
      currentScene: null,
      stage: options.localOnly
        ? 'Hızlı lokal ön-tarama başlatılıyor...'
        : 'YZ Adli Son Kontrol başlatılıyor...',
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
