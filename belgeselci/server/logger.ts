import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');
const DEFAULT_LOGS_DIR = path.resolve(BELGESELCI_ROOT, 'logs');

export type StudioLogTag = 'UI-ISLEM' | 'API-OK' | 'LLM' | 'UYARI' | 'HATA' | 'UI-HATA';
export type StudioLogLevel = 'info' | 'warn' | 'error' | 'action';

export interface StudioLogContext {
  endpoint?: string;
  method?: string;
  statusCode?: number;
  projectSlug?: string;
  sceneId?: string | number;
  sceneNumber?: number;
  provider?: string;
  model?: string;
  fallbackFrom?: string;
  fallbackReason?: string;
  durationMs?: number;
  [key: string]: unknown;
}

export interface StudioLogEntry {
  id: number;
  timestamp: string;
  time: string;
  tag: StudioLogTag;
  level: StudioLogLevel;
  category: string;
  message: string;
  durationMs?: number;
  context?: StudioLogContext;
  stackLines?: string[];
}

export interface StudioLoggerOptions {
  maxBufferSize?: number;
  logsDir?: string;
  useColor?: boolean;
}

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  gray: '\x1b[90m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  magenta: '\x1b[35m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  brightRed: '\x1b[91m',
} as const;

const TAG_PAD_WIDTH = 10; // "[UI-ISLEM]".length === 10

const TAG_META: Record<StudioLogTag, { label: string; color: string; isError: boolean }> = {
  'UI-ISLEM': { label: '[UI-ISLEM]', color: ANSI.cyan, isError: false },
  'API-OK': { label: '[API-OK]  ', color: ANSI.green, isError: false },
  LLM: { label: '[LLM]     ', color: ANSI.magenta, isError: false },
  UYARI: { label: '[UYARI]   ', color: ANSI.yellow, isError: false },
  HATA: { label: '[HATA]    ', color: ANSI.red, isError: true },
  'UI-HATA': { label: '[UI-HATA] ', color: ANSI.brightRed, isError: true },
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalTime(date = new Date()): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function formatLocalDate(date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatDurationMs(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const mins = Math.floor(ms / 60_000);
  const remSec = Math.round((ms % 60_000) / 1000);
  return `${mins}dk ${remSec}sn`;
}

function normalizePathForDisplay(rawLine: string): string {
  let line = rawLine.trim();
  // Remove file:/// prefix on Windows/ESM stack frames
  line = line.replace(/file:\/\/\/([A-Za-z]:\/)/g, '$1');
  line = line.replace(/\\/g, '/');

  const workspaceNorm = WORKSPACE_ROOT.replace(/\\/g, '/');
  if (workspaceNorm && line.toLowerCase().includes(workspaceNorm.toLowerCase())) {
    const idx = line.toLowerCase().indexOf(workspaceNorm.toLowerCase());
    const prefix = line.slice(0, idx);
    const rest = line.slice(idx + workspaceNorm.length).replace(/^\/+/, '');
    line = `${prefix}${rest}`;
  }
  return line;
}

/**
 * Extracts up to `maxLines` stack trace lines belonging to project code (excluding node_modules & node internals).
 */
export function extractProjectStackLines(errorOrStack: unknown, maxLines = 3): string[] {
  let rawStack = '';
  if (errorOrStack instanceof Error) {
    rawStack = errorOrStack.stack || '';
  } else if (typeof errorOrStack === 'string') {
    rawStack = errorOrStack;
  } else if (
    errorOrStack &&
    typeof errorOrStack === 'object' &&
    'stack' in errorOrStack &&
    typeof (errorOrStack as { stack?: unknown }).stack === 'string'
  ) {
    rawStack = (errorOrStack as { stack: string }).stack;
  }

  if (!rawStack.trim()) return [];

  const allFrames = rawStack
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('at ') || /\.tsx?:\d+|\.jsx?:\d+|\.mjs:\d+|\.cjs:\d+/.test(l))
    .filter((l) => !/node_modules[\\/]/i.test(l) && !/node:internal\//i.test(l) && !/\(internal\//i.test(l));

  const projectFrames: string[] = [];
  const fallbackFrames: string[] = [];
  const workspaceNorm = WORKSPACE_ROOT.replace(/\\/g, '/').toLowerCase();

  for (const frame of allFrames) {
    const normalized = normalizePathForDisplay(frame);
    const lowerFrame = frame.replace(/\\/g, '/').toLowerCase();
    const isProjectFrame =
      lowerFrame.includes(workspaceNorm) ||
      /(?:^|[\s(/])(belgeselci\/|src\/|server\.ts|server\/)/i.test(normalized);

    if (isProjectFrame) {
      if (!projectFrames.includes(normalized)) {
        projectFrames.push(normalized);
      }
    } else if (!fallbackFrames.includes(normalized)) {
      fallbackFrames.push(normalized);
    }

    if (projectFrames.length >= maxLines) break;
  }

  const chosen = projectFrames.length > 0 ? projectFrames : fallbackFrames;
  return chosen.slice(0, maxLines);
}

function sanitizeString(value: unknown, maxLen = 400): string {
  const s = String(value ?? '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

function sanitizeContext(ctx?: Record<string, unknown>): StudioLogContext | undefined {
  if (!ctx || typeof ctx !== 'object') return undefined;
  const out: StudioLogContext = {};
  let hasAny = false;
  for (const [key, rawVal] of Object.entries(ctx)) {
    if (rawVal === undefined || rawVal === null || rawVal === '') continue;
    if (key === 'stack') continue;
    if (typeof rawVal === 'string') {
      out[key] = sanitizeString(rawVal, 220);
      hasAny = true;
    } else if (typeof rawVal === 'number' || typeof rawVal === 'boolean') {
      out[key] = rawVal;
      hasAny = true;
    } else if (Array.isArray(rawVal)) {
      out[key] = sanitizeString(rawVal.slice(0, 6).join(', '), 180);
      hasAny = true;
    } else {
      try {
        out[key] = sanitizeString(JSON.stringify(rawVal), 200);
        hasAny = true;
      } catch {
        // skip circular/non-serializable values
      }
    }
  }
  return hasAny ? out : undefined;
}

function formatContextSummary(entry: StudioLogEntry): string {
  const parts: string[] = [];
  const ctx = entry.context || {};

  if (ctx.projectSlug) {
    parts.push(`proje=${ctx.projectSlug}`);
  }
  if (typeof ctx.sceneNumber === 'number' && Number.isFinite(ctx.sceneNumber)) {
    parts.push(`sahne=#${ctx.sceneNumber}`);
  } else if (ctx.sceneId !== undefined && ctx.sceneId !== null && ctx.sceneId !== '') {
    parts.push(`sahne=${ctx.sceneId}`);
  }
  if (ctx.provider && ctx.model) {
    parts.push(`${ctx.provider}/${ctx.model}`);
  } else if (ctx.model) {
    parts.push(`model=${ctx.model}`);
  } else if (ctx.provider) {
    parts.push(`provider=${ctx.provider}`);
  }
  if (ctx.fallbackFrom) {
    parts.push(`yedek<=${ctx.fallbackFrom}`);
  }
  if (ctx.fallbackReason) {
    parts.push(`sebep=${ctx.fallbackReason}`);
  }
  if (typeof ctx.statusCode === 'number' && ctx.statusCode >= 400) {
    parts.push(`HTTP ${ctx.statusCode}`);
  }

  const dur = entry.durationMs ?? (typeof ctx.durationMs === 'number' ? ctx.durationMs : undefined);
  const durStr = formatDurationMs(dur);
  if (durStr) {
    parts.push(durStr);
  }

  // Include up to 2 extra informative keys not already formatted
  const reserved = new Set([
    'projectSlug',
    'sceneId',
    'sceneNumber',
    'provider',
    'model',
    'fallbackFrom',
    'fallbackReason',
    'statusCode',
    'durationMs',
    'endpoint',
    'method',
  ]);
  let extras = 0;
  for (const [k, v] of Object.entries(ctx)) {
    if (reserved.has(k) || extras >= 3) continue;
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${k}=${String(v)}`);
    extras += 1;
  }

  return parts.join(' · ');
}

export class StudioLogger {
  private readonly maxBufferSize: number;
  private readonly logsDir: string;
  private readonly useColor: boolean;
  private readonly buffer: StudioLogEntry[] = [];
  private nextId = 1;
  private unreadErrorCount = 0;
  private lastKnownProjectSlug = '';
  private lastKnownSceneCount = 0;
  private logsDirEnsured = false;

  constructor(options?: StudioLoggerOptions) {
    this.maxBufferSize = Math.max(20, options?.maxBufferSize ?? 200);
    this.logsDir = options?.logsDir ?? DEFAULT_LOGS_DIR;
    this.useColor =
      options?.useColor ??
      (process.env.NO_COLOR === undefined && process.env.FORCE_COLOR !== '0');
  }

  public getLogsDir(): string {
    return this.logsDir;
  }

  public getTodayLogFilePath(date = new Date()): string {
    return path.join(this.logsDir, `studio-${formatLocalDate(date)}.log`);
  }

  public getTodayLogFileRelative(date = new Date()): string {
    const abs = this.getTodayLogFilePath(date);
    return path.relative(WORKSPACE_ROOT, abs).replace(/\\/g, '/');
  }

  public updateSessionSnapshot(meta: { projectSlug?: string; sceneCount?: number }): void {
    if (typeof meta.projectSlug === 'string' && meta.projectSlug.trim()) {
      this.lastKnownProjectSlug = meta.projectSlug.trim();
    }
    if (typeof meta.sceneCount === 'number' && Number.isFinite(meta.sceneCount) && meta.sceneCount >= 0) {
      this.lastKnownSceneCount = Math.round(meta.sceneCount);
    }
  }

  public getUnreadErrorCount(): number {
    return this.unreadErrorCount;
  }

  public clearErrorCount(): { clearedPreviousCount: number; errorCount: number } {
    const clearedPreviousCount = this.unreadErrorCount;
    this.unreadErrorCount = 0;
    return { clearedPreviousCount, errorCount: 0 };
  }

  public log(params: {
    tag: StudioLogTag;
    level: StudioLogLevel;
    category: string;
    message: string;
    durationMs?: number;
    context?: Record<string, unknown>;
    error?: unknown;
    stack?: string;
  }): StudioLogEntry {
    const now = new Date();
    const cleanCategory = sanitizeString(params.category || 'studio', 64) || 'studio';
    const cleanMessage = sanitizeString(params.message || '(boş mesaj)', 500);
    const cleanContext = sanitizeContext(params.context);

    if (cleanContext?.projectSlug && typeof cleanContext.projectSlug === 'string') {
      this.lastKnownProjectSlug = cleanContext.projectSlug;
    }

    const stackSource = params.error ?? params.stack;
    const isErrTag = TAG_META[params.tag].isError;
    const stackLines = isErrTag && stackSource ? extractProjectStackLines(stackSource, 3) : undefined;

    const entry: StudioLogEntry = {
      id: this.nextId++,
      timestamp: now.toISOString(),
      time: formatLocalTime(now),
      tag: params.tag,
      level: params.level,
      category: cleanCategory,
      message: cleanMessage,
      ...(typeof params.durationMs === 'number' && Number.isFinite(params.durationMs)
        ? { durationMs: Math.round(params.durationMs) }
        : {}),
      ...(cleanContext ? { context: cleanContext } : {}),
      ...(stackLines && stackLines.length > 0 ? { stackLines } : {}),
    };

    this.buffer.push(entry);
    if (this.buffer.length > this.maxBufferSize) {
      this.buffer.splice(0, this.buffer.length - this.maxBufferSize);
    }

    if (isErrTag) {
      this.unreadErrorCount += 1;
    }

    this.writeToConsole(entry);
    this.appendToDailyFile(entry, now);

    return entry;
  }

  public uiAction(category: string, message: string, context?: Record<string, unknown>): StudioLogEntry {
    return this.log({ tag: 'UI-ISLEM', level: 'action', category, message, context });
  }

  public apiOk(
    category: string,
    message: string,
    durationMs?: number,
    context?: Record<string, unknown>
  ): StudioLogEntry {
    return this.log({ tag: 'API-OK', level: 'info', category, message, durationMs, context });
  }

  public llm(
    category: string,
    message: string,
    options?: { durationMs?: number; context?: Record<string, unknown> }
  ): StudioLogEntry {
    return this.log({
      tag: 'LLM',
      level: 'info',
      category,
      message,
      durationMs: options?.durationMs,
      context: options?.context,
    });
  }

  public info(category: string, message: string, context?: Record<string, unknown>): StudioLogEntry {
    return this.log({ tag: 'API-OK', level: 'info', category, message, context });
  }

  public warn(category: string, message: string, context?: Record<string, unknown>): StudioLogEntry {
    return this.log({ tag: 'UYARI', level: 'warn', category, message, context });
  }

  public error(
    category: string,
    message: string,
    error?: unknown,
    context?: Record<string, unknown>
  ): StudioLogEntry {
    return this.log({ tag: 'HATA', level: 'error', category, message, error, context });
  }

  public uiError(
    category: string,
    message: string,
    stack?: string,
    context?: Record<string, unknown>
  ): StudioLogEntry {
    return this.log({ tag: 'UI-HATA', level: 'error', category, message, stack, context });
  }

  public getRecentEntries(limit = this.maxBufferSize): StudioLogEntry[] {
    const safeLimit = Math.max(1, Math.min(this.maxBufferSize, Math.round(limit)));
    return this.buffer.slice(-safeLimit);
  }

  public getRecentErrors(limit = 30): StudioLogEntry[] {
    const safeLimit = Math.max(1, Math.min(this.maxBufferSize, Math.round(limit)));
    return this.buffer.filter((e) => TAG_META[e.tag].isError).slice(-safeLimit);
  }

  public formatMarkdownReport(options?: {
    projectSlug?: string;
    sceneCount?: number;
    activeView?: string;
    activeStep?: number;
    recentLimit?: number;
  }): string {
    const now = new Date();
    const projectSlug = (options?.projectSlug || this.lastKnownProjectSlug || '').trim() || '-';
    const sceneCount =
      typeof options?.sceneCount === 'number' && Number.isFinite(options.sceneCount)
        ? options.sceneCount
        : this.lastKnownSceneCount;
    const recentLimit = Math.max(10, Math.min(50, options?.recentLimit ?? 25));

    const recentErrors = this.getRecentErrors(15);
    const recentEntries = this.getRecentEntries(recentLimit);

    const lines: string[] = [
      '# 🐞 Belgesel Stüdyosu — Hata & İşlem Özeti',
      '',
      `- **Tarih / Saat:** ${formatLocalDate(now)} ${formatLocalTime(now)}`,
      `- **Aktif Proje:** \`${projectSlug}\``,
      `- **Sahne Sayısı:** ${sceneCount > 0 ? sceneCount : '-'}`,
    ];

    if (options?.activeView) {
      const viewLabel =
        options.activeView === 'transcribe'
          ? 'Transkript & Plan'
          : `Kurgu (Adım ${options.activeStep || 1})`;
      lines.push(`- **Aktif Ekran:** ${viewLabel}`);
    }

    lines.push(
      `- **Oturum Hata Sayısı:** ${this.unreadErrorCount} (tamponda toplam ${recentErrors.length} hata)`,
      `- **Günlük Log Dosyası:** \`${this.getTodayLogFileRelative(now)}\``,
      ''
    );

    lines.push('## ❌ Son Hatalar');
    if (recentErrors.length === 0) {
      lines.push('_Bu oturumda kayıtlı hata yok._');
    } else {
      for (const err of recentErrors) {
        const meta = formatContextSummary(err);
        lines.push(
          `- \`${err.time}\` **[${err.tag}]** \`${err.category}\` — ${err.message}${meta ? ` _(${meta})_` : ''}`
        );
        if (err.stackLines && err.stackLines.length > 0) {
          for (const frame of err.stackLines) {
            lines.push(`  - \`${frame}\``);
          }
        }
      }
    }

    lines.push('', `## 📋 Son ${recentEntries.length} İşlem / Olay`);
    if (recentEntries.length === 0) {
      lines.push('_Henüz kayıtlı işlem yok._');
    } else {
      lines.push('```text');
      for (const item of recentEntries) {
        const paddedTag = TAG_META[item.tag].label.padEnd(TAG_PAD_WIDTH, ' ');
        const meta = formatContextSummary(item);
        lines.push(
          `${item.time} ${paddedTag} [${item.category}] ${item.message}${meta ? ` (${meta})` : ''}`
        );
      }
      lines.push('```');
    }

    return lines.join('\n');
  }

  private writeToConsole(entry: StudioLogEntry): void {
    const tagInfo = TAG_META[entry.tag];
    const metaStr = formatContextSummary(entry);
    const catPart = entry.category ? `${entry.category}: ` : '';

    if (!this.useColor) {
      const plainLine = `${entry.time} ${tagInfo.label} ${catPart}${entry.message}${metaStr ? ` (${metaStr})` : ''}`;
      if (tagInfo.isError) {
        console.error(plainLine);
      } else {
        console.log(plainLine);
      }
      if (entry.stackLines && entry.stackLines.length > 0) {
        for (const frame of entry.stackLines) {
          console.error(`                    ↳ ${frame}`);
        }
      }
      return;
    }

    const timeColored = `${ANSI.gray}${entry.time}${ANSI.reset}`;
    const tagColored = `${ANSI.bold}${tagInfo.color}${tagInfo.label}${ANSI.reset}`;
    const catColored = entry.category ? `${ANSI.dim}[${entry.category}]${ANSI.reset} ` : '';
    const msgColored = tagInfo.isError
      ? `${tagInfo.color}${entry.message}${ANSI.reset}`
      : entry.message;
    const metaColored = metaStr ? ` ${ANSI.gray}(${metaStr})${ANSI.reset}` : '';

    const formatted = `${timeColored} ${tagColored} ${catColored}${msgColored}${metaColored}`;
    if (tagInfo.isError) {
      console.error(formatted);
    } else {
      console.log(formatted);
    }

    if (entry.stackLines && entry.stackLines.length > 0) {
      for (const frame of entry.stackLines) {
        console.error(`                    ${ANSI.dim}${ANSI.red}↳ ${frame}${ANSI.reset}`);
      }
    }
  }

  private appendToDailyFile(entry: StudioLogEntry, now: Date): void {
    try {
      if (!this.logsDirEnsured) {
        fs.mkdirSync(this.logsDir, { recursive: true });
        this.logsDirEnsured = true;
      }
      const filePath = this.getTodayLogFilePath(now);
      const tagLabel = TAG_META[entry.tag].label;
      const metaStr = formatContextSummary(entry);
      const lines = [
        `${formatLocalDate(now)} ${entry.time} ${tagLabel} [${entry.category}] ${entry.message}${metaStr ? ` (${metaStr})` : ''}`,
      ];
      if (entry.stackLines && entry.stackLines.length > 0) {
        for (const frame of entry.stackLines) {
          lines.push(`                              ↳ ${frame}`);
        }
      }
      fs.appendFileSync(filePath, `${lines.join('\n')}\n`, 'utf-8');
    } catch {
      // Never throw from file logging
    }
  }
}

export const studioLogger = new StudioLogger();
