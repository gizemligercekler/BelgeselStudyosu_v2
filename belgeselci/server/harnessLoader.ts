import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type HarnessId =
  | 'era_anchor'
  | 'scene_planner'
  | 'curator'
  | 'qa_auditor'
  | 'script_architect'
  | 'youtube_packager'
  | 'video_director'
  | 'music_director';

export interface HarnessStatEntry {
  id: HarnessId;
  file: string;
  chars: number;
  estimatedTokens: number;
}

export interface HarnessStatsSummary {
  harnesses: HarnessStatEntry[];
  totalChars: number;
  totalEstimatedTokens: number;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_HARNESSES_DIR = path.resolve(WORKSPACE_ROOT, 'harnesses');

export const HARNESS_FILES: Record<HarnessId, string> = {
  era_anchor: '01_era_anchor.md',
  scene_planner: '02_scene_planner.md',
  curator: '03_curator.md',
  qa_auditor: '04_qa_auditor.md',
  script_architect: '05_script_architect.md',
  youtube_packager: '06_youtube_packager.md',
  video_director: '07_video_director.md',
  music_director: '08_music_director.md',
};

const HARNESS_ORDER: HarnessId[] = [
  'era_anchor',
  'scene_planner',
  'curator',
  'qa_auditor',
  'script_architect',
  'youtube_packager',
  'video_director',
  'music_director',
];

interface HarnessCacheEntry {
  mtimeMs: number;
  compressed: string;
}

const harnessCache = new Map<string, HarnessCacheEntry>();

function compressHarnessMarkdown(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function applyTemplateVars(text: string, vars?: Record<string, string>): string {
  if (!vars) return text;
  return text.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      return String(vars[key]);
    }
    return match;
  });
}

function resolveHarnessPath(id: HarnessId, baseDir = DEFAULT_HARNESSES_DIR): string {
  const filename = HARNESS_FILES[id];
  if (!filename) {
    throw new Error(`Unknown harness id: ${String(id)}`);
  }
  return path.resolve(baseDir, filename);
}

/**
 * Loads a token-optimized Markdown harness from `/harnesses/*.md` with mtime-based caching,
 * blank-line compression, and safe `{{VAR}}` placeholder substitution.
 */
export function loadHarness(
  id: HarnessId,
  vars?: Record<string, string>,
  options?: { baseDir?: string }
): string {
  const filePath = resolveHarnessPath(id, options?.baseDir);
  const stat = fs.statSync(filePath);
  const cached = harnessCache.get(filePath);

  let compressed: string;
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    compressed = cached.compressed;
  } else {
    const raw = fs.readFileSync(filePath, 'utf8');
    compressed = compressHarnessMarkdown(raw);
    harnessCache.set(filePath, {
      mtimeMs: stat.mtimeMs,
      compressed,
    });
  }

  return applyTemplateVars(compressed, vars);
}

/**
 * Returns character count and estimated token count (`Math.ceil(chars / 4)`)
 * for every registered harness plus combined totals.
 */
export function getHarnessStats(options?: { baseDir?: string }): HarnessStatsSummary {
  const harnesses: HarnessStatEntry[] = HARNESS_ORDER.map((id) => {
    const content = loadHarness(id, undefined, options);
    const chars = content.length;
    return {
      id,
      file: HARNESS_FILES[id],
      chars,
      estimatedTokens: Math.ceil(chars / 4),
    };
  });

  const totalChars = harnesses.reduce((acc, item) => acc + item.chars, 0);
  const totalEstimatedTokens = harnesses.reduce((acc, item) => acc + item.estimatedTokens, 0);

  return {
    harnesses,
    totalChars,
    totalEstimatedTokens,
  };
}

export function clearHarnessCache(): void {
  harnessCache.clear();
}
