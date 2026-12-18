import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';

export interface SelectiveSubtitleRow {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

export interface ReadSelectiveSubtitlesResult {
  ok: true;
  projectSlug: string;
  exists: boolean;
  fileName: 'subtitles.srt';
  entries: SelectiveSubtitleRow[];
}

export interface WriteSelectiveSubtitlesResult {
  ok: true;
  projectSlug: string;
  fileName: 'subtitles.srt';
  count: number;
  entries: SelectiveSubtitleRow[];
  srtContent: string;
}

const VALID_PROJECT_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;
const MAX_SUBTITLE_ENTRIES = 2000;
const MAX_SUBTITLE_TEXT_LEN = 500;
const MAX_TIMESTAMP_SEC = 86400; // 24 hours
export const LEGACY_FULL_TRANSCRIPT_SRT_MIN_ENTRIES = 100;
export const LEGACY_FULL_TRANSCRIPT_SRT_RATIO = 0.7;

/**
 * v5.2.19: Detects legacy full-transcript `subtitles.srt` files (e.g., 378 full narration cues)
 * so they are NEVER mistakenly hydrated as `Seçme Altyazı` or allowed to force `burnSubtitles: true`.
 * Genuine selective verse/quote `.srt` files (typically 5–40 rows) or explicitly populated
 * `timeline.selectiveSubtitles` continue loading normally.
 */
export function isLegacyFullTranscriptSrt(options: {
  diskEntryCount: number;
  timelineBurnSubtitles?: unknown;
  timelineSelectiveCount?: number;
  transcriptSegmentCount?: number;
}): boolean {
  const {
    diskEntryCount,
    timelineBurnSubtitles,
    timelineSelectiveCount = 0,
    transcriptSegmentCount = 0,
  } = options;
  if (timelineSelectiveCount > 0) return false;
  if (!Number.isFinite(diskEntryCount) || diskEntryCount < LEGACY_FULL_TRANSCRIPT_SRT_MIN_ENTRIES) {
    return false;
  }
  if (timelineBurnSubtitles === false) {
    return true;
  }
  if (
    Number.isFinite(transcriptSegmentCount) &&
    transcriptSegmentCount > 0 &&
    diskEntryCount >= transcriptSegmentCount * LEGACY_FULL_TRANSCRIPT_SRT_RATIO
  ) {
    return true;
  }
  return false;
}

export function isValidSelectiveSlug(slug: string): boolean {
  const s = String(slug || '').trim();
  return Boolean(s) && VALID_PROJECT_SLUG_RE.test(s) && !s.includes('..');
}

export function resolveSafeSubtitlesSrtPath(
  projectsRoot: string,
  projectSlug: string
): { projectDir: string; srtPath: string } | null {
  if (!isValidSelectiveSlug(projectSlug)) return null;
  const rootAbs = path.resolve(projectsRoot);
  const projectDir = path.resolve(rootAbs, projectSlug.trim());
  const rootPrefix = rootAbs.endsWith(path.sep) ? rootAbs : `${rootAbs}${path.sep}`;
  if (!projectDir.startsWith(rootPrefix)) return null;

  const srtPath = path.resolve(projectDir, 'subtitles.srt');
  const projectPrefix = projectDir.endsWith(path.sep) ? projectDir : `${projectDir}${path.sep}`;
  if (!srtPath.startsWith(projectPrefix)) return null;
  if (path.basename(srtPath) !== 'subtitles.srt') return null;

  return { projectDir, srtPath };
}

function parseSrtTimestampParts(h: string, m: string, s: string, ms: string): number {
  const hours = Number(h) || 0;
  const mins = Number(m) || 0;
  const secs = Number(s) || 0;
  const millis = Number(ms.padEnd(3, '0').slice(0, 3)) || 0;
  return Math.max(0, hours * 3600 + mins * 60 + secs + millis / 1000);
}

export function formatSecToSrtTimestamp(rawSec: number): string {
  const clamped = Number.isFinite(rawSec) ? Math.max(0, Math.min(MAX_TIMESTAMP_SEC, rawSec)) : 0;
  const totalMs = Math.round(clamped * 1000);
  const hours = Math.floor(totalMs / 3600000);
  const remH = totalMs % 3600000;
  const mins = Math.floor(remH / 60000);
  const remM = remH % 60000;
  const secs = Math.floor(remM / 1000);
  const ms = remM % 1000;
  return (
    `${String(hours).padStart(2, '0')}:` +
    `${String(mins).padStart(2, '0')}:` +
    `${String(secs).padStart(2, '0')},` +
    `${String(ms).padStart(3, '0')}`
  );
}

export function sanitizeSubtitleText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/<[^>]+>/g, '')
    // Strip ASCII control characters except tab and newline
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim()
    .slice(0, MAX_SUBTITLE_TEXT_LEN);
}

/**
 * Parses a standard UTF-8 SRT string into lossless `{ id, startSec, endSec, text }[]`.
 */
export function parseSelectiveSubtitlesSrt(rawSrt: string): SelectiveSubtitleRow[] {
  const normalized = String(rawSrt || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n\s*\n/);
  const tsRe =
    /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;
  const out: SelectiveSubtitleRow[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i]
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) continue;

    let tsIdx = -1;
    let match: RegExpMatchArray | null = null;
    for (let k = 0; k < Math.min(3, lines.length); k++) {
      const m = lines[k].match(tsRe);
      if (m) {
        tsIdx = k;
        match = m;
        break;
      }
    }
    if (!match || tsIdx < 0) continue;

    const startSec = Number(
      parseSrtTimestampParts(match[1], match[2], match[3], match[4]).toFixed(3)
    );
    const rawEnd = parseSrtTimestampParts(match[5], match[6], match[7], match[8]);
    const endSec = Number(Math.max(startSec + 0.1, rawEnd).toFixed(3));
    const text = sanitizeSubtitleText(lines.slice(tsIdx + 1).join('\n'));
    if (!text) continue;

    out.push({
      id: `sub_${out.length + 1}`,
      startSec,
      endSec,
      text,
    });
  }

  return out
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)
    .map((row, idx) => ({ ...row, id: `sub_${idx + 1}` }));
}

export function validateSelectiveSubtitleEntries(
  rawEntries: unknown
): { ok: true; entries: SelectiveSubtitleRow[] } | { ok: false; error: string } {
  if (!Array.isArray(rawEntries)) {
    return { ok: false, error: 'entries alanı geçerli bir dizi olmalıdır.' };
  }
  if (rawEntries.length > MAX_SUBTITLE_ENTRIES) {
    return {
      ok: false,
      error: `En fazla ${MAX_SUBTITLE_ENTRIES} seçme altyazı satırı kaydedilebilir.`,
    };
  }

  const sanitized: SelectiveSubtitleRow[] = [];
  for (let idx = 0; idx < rawEntries.length; idx++) {
    const item = rawEntries[idx];
    if (!item || typeof item !== 'object') {
      return { ok: false, error: `${idx + 1}. altyazı satırı geçersiz nesne biçiminde.` };
    }
    const rec = item as Record<string, unknown>;
    const startSec = Number(rec.startSec);
    const endSec = Number(rec.endSec);
    if (!Number.isFinite(startSec) || startSec < 0 || startSec > MAX_TIMESTAMP_SEC) {
      return {
        ok: false,
        error: `${idx + 1}. satırın başlangıç zamanı (startSec) geçersiz.`,
      };
    }
    if (!Number.isFinite(endSec) || endSec <= startSec || endSec > MAX_TIMESTAMP_SEC) {
      return {
        ok: false,
        error: `${idx + 1}. satırın bitiş zamanı (endSec) başlangıçtan büyük olmalıdır.`,
      };
    }
    const text = sanitizeSubtitleText(rec.text);
    if (!text) {
      return {
        ok: false,
        error: `${idx + 1}. altyazı satırının metni boş bırakılamaz.`,
      };
    }

    const rawId = typeof rec.id === 'string' ? rec.id.trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
    sanitized.push({
      id: rawId ? rawId.slice(0, 48) : `sub_${idx + 1}`,
      startSec: Number(startSec.toFixed(3)),
      endSec: Number(endSec.toFixed(3)),
      text,
    });
  }

  sanitized.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const seenIds = new Set<string>();
  const finalEntries = sanitized.map((row, idx) => {
    let id = row.id;
    if (!id || seenIds.has(id)) {
      id = `sub_${idx + 1}`;
      while (seenIds.has(id)) {
        id = `sub_${idx + 1}_${seenIds.size + 1}`;
      }
    }
    seenIds.add(id);
    return { ...row, id };
  });

  return { ok: true, entries: finalEntries };
}

export function formatSelectiveSubtitlesToSrt(entries: SelectiveSubtitleRow[]): string {
  if (!entries.length) return '';
  return (
    entries
      .map((entry, idx) => {
        const startTs = formatSecToSrtTimestamp(entry.startSec);
        const endTs = formatSecToSrtTimestamp(Math.max(entry.startSec + 0.1, entry.endSec));
        return `${idx + 1}\n${startTs} --> ${endTs}\n${entry.text}`;
      })
      .join('\n\n') + '\n'
  );
}

async function writeTextFileAtomicSafe(targetPath: string, content: string): Promise<void> {
  const dir = path.dirname(targetPath);
  await fsp.mkdir(dir, { recursive: true });
  const rand = Math.random().toString(36).slice(2, 8);
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${rand}.tmp`;
  try {
    await fsp.writeFile(tmpPath, content, 'utf-8');
    let renamed = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await fsp.rename(tmpPath, targetPath);
        renamed = true;
        break;
      } catch (err: unknown) {
        const code = err && typeof err === 'object' ? (err as { code?: string }).code : '';
        if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && attempt < 3) {
          await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
    if (!renamed) {
      await fsp.rename(tmpPath, targetPath);
    }
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        await fsp.unlink(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

export async function readProjectSelectiveSubtitles(
  projectsRoot: string,
  projectSlug: string
): Promise<ReadSelectiveSubtitlesResult | { ok: false; status: number; error: string }> {
  const resolved = resolveSafeSubtitlesSrtPath(projectsRoot, projectSlug);
  if (!resolved) {
    return {
      ok: false,
      status: 400,
      error: 'Geçersiz proje slug değeri (path-jail koruması).',
    };
  }

  try {
    const stat = await fsp.stat(resolved.srtPath);
    if (!stat.isFile()) {
      return {
        ok: true,
        projectSlug: projectSlug.trim(),
        exists: false,
        fileName: 'subtitles.srt',
        entries: [],
      };
    }
    const raw = await fsp.readFile(resolved.srtPath, 'utf-8');
    const entries = parseSelectiveSubtitlesSrt(raw);
    return {
      ok: true,
      projectSlug: projectSlug.trim(),
      exists: true,
      fileName: 'subtitles.srt',
      entries,
    };
  } catch (err: unknown) {
    const code = err && typeof err === 'object' ? (err as { code?: string }).code : '';
    if (code === 'ENOENT') {
      return {
        ok: true,
        projectSlug: projectSlug.trim(),
        exists: false,
        fileName: 'subtitles.srt',
        entries: [],
      };
    }
    return {
      ok: false,
      status: 500,
      error: 'subtitles.srt okunurken beklenmeyen bir hata oluştu.',
    };
  }
}

export async function writeProjectSelectiveSubtitles(
  projectsRoot: string,
  projectSlug: string,
  rawEntries: unknown
): Promise<WriteSelectiveSubtitlesResult | { ok: false; status: number; error: string }> {
  const resolved = resolveSafeSubtitlesSrtPath(projectsRoot, projectSlug);
  if (!resolved) {
    return {
      ok: false,
      status: 400,
      error: 'Geçersiz proje slug değeri (path-jail koruması).',
    };
  }

  const validated = validateSelectiveSubtitleEntries(rawEntries);
  if (!validated.ok) {
    return {
      ok: false,
      status: 400,
      error: validated.error,
    };
  }

  const srtContent = formatSelectiveSubtitlesToSrt(validated.entries);
  await writeTextFileAtomicSafe(resolved.srtPath, srtContent);

  return {
    ok: true,
    projectSlug: projectSlug.trim(),
    fileName: 'subtitles.srt',
    count: validated.entries.length,
    entries: validated.entries,
    srtContent,
  };
}
