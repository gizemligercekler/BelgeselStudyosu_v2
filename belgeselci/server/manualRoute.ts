import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Request, Response } from 'express';

/**
 * Single fixed allowlisted filename served by `GET /api/manual`.
 * No user-supplied path segments are ever accepted.
 */
export const OFFLINE_MANUAL_FILENAME = 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html' as const;

export interface OfflineManualReadSuccess {
  ok: true;
  status: 200;
  filePath: string;
  html: string;
}

export interface OfflineManualReadFailure {
  ok: false;
  status: 404 | 500;
  error: string;
}

export type OfflineManualReadResult = OfflineManualReadSuccess | OfflineManualReadFailure;

/**
 * Strictly confines the offline manual path inside `docsDir` with trailing `path.sep`
 * boundary check and realpath symlink confinement verification.
 */
export function resolveOfflineManualPath(docsDir: string): string | null {
  if (!docsDir || typeof docsDir !== 'string') return null;
  const resolvedRoot = path.resolve(docsDir);
  const resolvedTarget = path.resolve(resolvedRoot, OFFLINE_MANUAL_FILENAME);

  const rootWithSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  if (!resolvedTarget.startsWith(rootWithSep)) return null;
  if (path.basename(resolvedTarget) !== OFFLINE_MANUAL_FILENAME) return null;

  return resolvedTarget;
}

/**
 * Reads the single fixed offline manual HTML file safely from `docsDir`.
 * Rejects symlinks escaping `docsDir` and returns a clean 404 if missing.
 */
export async function readOfflineManualHtml(docsDir: string): Promise<OfflineManualReadResult> {
  const candidate = resolveOfflineManualPath(docsDir);
  if (!candidate) {
    return {
      ok: false,
      status: 404,
      error: 'Kullanım kılavuzu yolu doğrulanamadı.',
    };
  }

  try {
    const [realRoot, realTarget, stat] = await Promise.all([
      fsp.realpath(path.resolve(docsDir)),
      fsp.realpath(candidate),
      fsp.stat(candidate),
    ]);

    const realRootWithSep = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    if (!realTarget.startsWith(realRootWithSep) || !stat.isFile()) {
      return {
        ok: false,
        status: 404,
        error: 'Kullanım kılavuzu dosyası bulunamadı.',
      };
    }

    const html = await fsp.readFile(realTarget, 'utf-8');
    return {
      ok: true,
      status: 200,
      filePath: realTarget,
      html,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return {
        ok: false,
        status: 404,
        error: `Kullanım kılavuzu dosyası bulunamadı (${OFFLINE_MANUAL_FILENAME}).`,
      };
    }
    return {
      ok: false,
      status: 500,
      error: err instanceof Error ? err.message : 'Kullanım kılavuzu okunamadı.',
    };
  }
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderManualNotFoundHtml(message: string): string {
  const safeMsg = escapeHtml(message);
  return `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Kullanım Kılavuzu Bulunamadı</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b0f17; color: #e2e8f0; font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, sans-serif; padding: 24px; }
    .box { max-width: 520px; background: #141c2b; border: 1px solid rgba(251, 113, 133, 0.35); border-radius: 14px; padding: 24px 26px; text-align: center; }
    h1 { margin: 0 0 10px; font-size: 18px; color: #fda4af; }
    p { margin: 0; font-size: 14px; color: #cbd5e1; line-height: 1.6; }
    code { background: rgba(255,255,255,0.08); padding: 2px 6px; border-radius: 5px; color: #fde68a; }
  </style>
</head>
<body>
  <div class="box">
    <h1>📖 Kullanım Kılavuzu Bulunamadı (404)</h1>
    <p>${safeMsg}</p>
  </div>
</body>
</html>`;
}

/**
 * Express route handler factory for `GET /api/manual`.
 * Serves ONLY `docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html` with
 * `Content-Type: text/html; charset=utf-8` and `Cache-Control: no-store`.
 */
export function createOfflineManualHandler(docsDir: string) {
  return async (req: Request, res: Response): Promise<void> => {
    const result = await readOfflineManualHtml(docsDir);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (!result.ok) {
      const accept = String(req.headers?.accept || '').toLowerCase();
      const wantsJson = accept.includes('application/json') && !accept.includes('text/html');
      if (wantsJson) {
        res.status(result.status).json({
          ok: false,
          error: result.error,
        });
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.status(result.status).send(renderManualNotFoundHtml(result.error));
      return;
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(result.html);
  };
}

/**
 * Synchronous helper checking whether the fixed offline manual exists safely under `docsDir`.
 */
export function hasOfflineManualFile(docsDir: string): boolean {
  const candidate = resolveOfflineManualPath(docsDir);
  if (!candidate) return false;
  try {
    const stat = fs.statSync(candidate);
    return stat.isFile();
  } catch {
    return false;
  }
}
