/**
 * Belgesel Stüdyosu v4.9.4 — 0-LLM Çift-Metin / Aynı-Alıntı Bastırma Kalkanı
 *
 * Animasyon (motion_graphic / custom_html), Seçme Altyazı (.SRT) ve Kinetik Vurgu (.ASS)
 * katmanlarının ekranda aynı cümleyi / alıntıyı iki kez basmasını %100 deterministik
 * (0 LLM) kurallarla engeller.
 *
 * Kural 1: Yüksek metin/okuma odaklı motion_graphic şablonlarında (custom_html,
 *   highlighter_doc, quote_card, split_compare, versus_split, versus_split_v5,
 *   data_chart, timeline_bar, timeline_ribbon, editorial_timeline_v5,
 *   editorial_map_v5, photo_callout_v5) izleyici zaten kart üstündeki metni okuduğu
 *   için sahne aralığı [startSec, endSec] boyunca hem Seçme Altyazı hem Kinetik Vurgu
 *   otomatik bastırılır.
 * Kural 2: Görsel ağırlıklı motion_graphic şablonlarında (living_photo, parallax_stage,
 *   cinematic_scene, horizon_silhouette_v5, route_map, annotated_photo vb.) yalnızca
 *   sahnedeki metin (`motionSpec.data` / `customHtml`) ile altyazı metni arasında
 *   anlamlı kelime örtüşmesi (>= %35 ortak kök/kelime veya >= 3 uzun ortak kelime)
 *   varsa altyazı/kinetik bastırılır; aksi halde normal görünür.
 * Kural 3: ai_image, stock_image, ai_video, stock_video sahnelerinde ve Bölüm Başlıklarında
 *   (burnChapterTitles) bastırma uygulanmaz.
 */

export const TEXT_FOCUSED_MOTION_TEMPLATES: ReadonlySet<string> = new Set([
  'custom_html',
  'highlighter_doc',
  'quote_card',
  'split_compare',
  'versus_split',
  'versus_split_v5',
  'data_chart',
  'timeline_bar',
  'timeline_ribbon',
  'editorial_timeline_v5',
  'editorial_map_v5',
  'photo_callout_v5',
]);

export const VISUAL_MOTION_TEMPLATES: ReadonlySet<string> = new Set([
  'living_photo',
  'parallax_stage',
  'cinematic_scene',
  'horizon_silhouette_v5',
  'route_map',
  'empire_map',
  'annotated_photo',
]);

export interface SubtitleOverlapSceneMotionSpecLike {
  template?: string | null;
  data?: Record<string, unknown> | null;
  inlineHtml?: string | null;
  customHtmlPath?: string | null;
}

export interface SubtitleOverlapSceneLike {
  id?: string | null;
  orderNumber?: number | null;
  mediaType?: string | null;
  startSec?: number | null;
  endSec?: number | null;
  durationSec?: number | null;
  renderDurationSec?: number | null;
  motionSpec?: SubtitleOverlapSceneMotionSpecLike | null;
}

export interface SuppressedOverlayWindow {
  sceneId?: string;
  orderNumber?: number;
  template: string;
  startSec: number;
  endSec: number;
  mode: 'always' | 'text_overlap';
  sceneText: string;
}

export interface WordOverlapMetrics {
  sceneTokenCount: number;
  subtitleTokenCount: number;
  sharedCount: number;
  sharedLongCount: number;
  overlapRatio: number;
  overlaps: boolean;
}

const IGNORED_MOTION_DATA_KEYS: ReadonlySet<string> = new Set([
  'imagepath',
  'backdrop',
  'backdropimage',
  'backgroundimage',
  'bgimage',
  'photo',
  'photopath',
  'src',
  'url',
  'href',
  'renderedpath',
  'customhtmlpath',
  'template',
  'theme',
  'themeid',
  'motionthemeid',
  'color',
  'bgcolor',
  'accentcolor',
  'textcolor',
  'lightingtone',
  'badgeposition',
  'atmosphere',
  'variant',
  'mode',
  'style',
  'type',
  'direction',
  'species',
  'id',
  'sceneid',
  'cameramotion',
  'zoomdirection',
  'position',
  'align',
  'alignment',
]);

const OVERLAP_STOPWORDS: ReadonlySet<string> = new Set([
  've',
  'ile',
  'bir',
  'bu',
  'su',
  'da',
  'de',
  'ki',
  'mi',
  'mu',
  'icin',
  'gibi',
  'ama',
  'fakat',
  'ancak',
  'daha',
  'cok',
  'hem',
  'ise',
  'ya',
  'veya',
  'olan',
  'olarak',
  'kadar',
  'sonra',
  'once',
  'uzere',
  'gore',
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'are',
  'was',
  'were',
]);

const PATH_OR_COLOR_RE =
  /^(?:#[0-9a-f]{3,8}|rgba?\([^)]*\)|https?:\/\/\S+|(?:media|projects|assets)\/\S+|\S+\.(?:png|jpe?g|webp|mp4|mov|webm|html|svg|mp3|wav|srt|ass))$/i;

export function stripHtmlToVisibleText(html: string): string {
  if (!html || typeof html !== 'string') return '';
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripAssOverrideTags(text: string): string {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\\N|\\n|\\h/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeTurkishOverlayText(input: string): string {
  if (!input || typeof input !== 'string') return '';
  const cleaned = stripAssOverrideTags(input);
  return cleaned
    .replace(/\u0130/g, 'i')
    .replace(/I/g, 'i')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/â/g, 'a')
    .replace(/î/g, 'i')
    .replace(/û/g, 'u')
    .replace(/['’`´"“”«»]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeMeaningfulWords(input: string): string[] {
  const norm = normalizeTurkishOverlayText(input);
  if (!norm) return [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of norm.split(' ')) {
    if (raw.length < 3) continue;
    if (OVERLAP_STOPWORDS.has(raw)) continue;
    if (/^\d+$/.test(raw) && raw.length < 3) continue;
    if (!seen.has(raw)) {
      seen.add(raw);
      unique.push(raw);
    }
  }
  return unique;
}

function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) {
    i += 1;
  }
  return i;
}

function tokensShareRoot(a: string, b: string): boolean {
  if (a === b) return true;
  const minLen = Math.min(a.length, b.length);
  if (minLen < 5) return false;
  if (a.startsWith(b) || b.startsWith(a)) return true;
  const prefix = commonPrefixLength(a, b);
  return prefix >= 5 && prefix >= Math.ceil(minLen * 0.72);
}

export function extractMotionSpecText(data?: Record<string, unknown> | null): string {
  if (!data || typeof data !== 'object') return '';
  const chunks: string[] = [];

  const visit = (value: unknown, keyHint = '', depth = 0): void => {
    if (depth > 6 || value == null) return;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed || trimmed.length < 2) return;
      if (keyHint && IGNORED_MOTION_DATA_KEYS.has(keyHint.toLowerCase())) return;
      if (PATH_OR_COLOR_RE.test(trimmed)) return;
      chunks.push(trimmed);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item, keyHint, depth + 1);
      }
      return;
    }
    if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (IGNORED_MOTION_DATA_KEYS.has(k.toLowerCase())) continue;
        visit(v, k, depth + 1);
      }
    }
  };

  visit(data, '', 0);
  return chunks.join(' ').trim();
}

export function computeWordOverlapMetrics(
  sceneText: string,
  subtitleText: string
): WordOverlapMetrics {
  const sceneTokens = tokenizeMeaningfulWords(sceneText);
  const subtitleTokens = tokenizeMeaningfulWords(subtitleText);

  if (sceneTokens.length === 0 || subtitleTokens.length === 0) {
    return {
      sceneTokenCount: sceneTokens.length,
      subtitleTokenCount: subtitleTokens.length,
      sharedCount: 0,
      sharedLongCount: 0,
      overlapRatio: 0,
      overlaps: false,
    };
  }

  let sharedCount = 0;
  let sharedLongCount = 0;
  for (const subTok of subtitleTokens) {
    const matched = sceneTokens.some((scTok) => tokensShareRoot(subTok, scTok));
    if (matched) {
      sharedCount += 1;
      if (subTok.length >= 4) {
        sharedLongCount += 1;
      }
    }
  }

  const overlapRatio = sharedCount / subtitleTokens.length;
  const overlaps = overlapRatio >= 0.35 || sharedLongCount >= 3;

  return {
    sceneTokenCount: sceneTokens.length,
    subtitleTokenCount: subtitleTokens.length,
    sharedCount,
    sharedLongCount,
    overlapRatio,
    overlaps,
  };
}

export function hasMeaningfulTextOverlap(sceneText: string, subtitleText: string): boolean {
  return computeWordOverlapMetrics(sceneText, subtitleText).overlaps;
}

export function isTextFocusedMotionTemplate(template?: string | null): boolean {
  const clean = String(template || '').trim().toLowerCase();
  return Boolean(clean && TEXT_FOCUSED_MOTION_TEMPLATES.has(clean));
}

function collectSceneEmbeddedText(
  scene: SubtitleOverlapSceneLike,
  customHtmlText?: string | null
): string {
  const parts: string[] = [];
  const dataText = extractMotionSpecText(scene.motionSpec?.data ?? null);
  if (dataText) parts.push(dataText);
  const rawHtml =
    typeof customHtmlText === 'string' && customHtmlText.trim().length > 0
      ? customHtmlText
      : typeof scene.motionSpec?.inlineHtml === 'string'
        ? scene.motionSpec.inlineHtml
        : '';
  if (rawHtml) {
    const visibleHtmlText = stripHtmlToVisibleText(rawHtml);
    if (visibleHtmlText) parts.push(visibleHtmlText);
  }
  return parts.join(' ').trim();
}

/**
 * Returns true if the given scene should suppress overlay subtitles
 * (Selective .SRT and Kinetic .ASS) for `subtitleText`.
 */
export function sceneSuppressesOverlaySubtitles(
  scene: SubtitleOverlapSceneLike | null | undefined,
  subtitleText?: string | null,
  customHtmlText?: string | null
): boolean {
  if (!scene) return false;

  const mediaType = String(scene.mediaType || '').trim().toLowerCase();
  if (mediaType !== 'motion_graphic') {
    return false;
  }

  const template = String(scene.motionSpec?.template || '').trim().toLowerCase();
  if (TEXT_FOCUSED_MOTION_TEMPLATES.has(template)) {
    return true;
  }

  const subStr = String(subtitleText || '').trim();
  if (!subStr) return false;

  const sceneText = collectSceneEmbeddedText(scene, customHtmlText);
  if (!sceneText) return false;

  return hasMeaningfulTextOverlap(sceneText, subStr);
}

function lookupCustomHtmlForScene(
  scene: SubtitleOverlapSceneLike,
  customHtmlByScene?:
    | Readonly<Record<string, string>>
    | ReadonlyMap<string, string>
    | null
): string | undefined {
  if (!customHtmlByScene) return undefined;
  const candidates: string[] = [];
  if (scene.id) candidates.push(String(scene.id));
  if (typeof scene.orderNumber === 'number' && Number.isFinite(scene.orderNumber)) {
    candidates.push(String(scene.orderNumber));
    candidates.push(`#${scene.orderNumber}`);
  }
  if (scene.motionSpec?.customHtmlPath) {
    candidates.push(String(scene.motionSpec.customHtmlPath));
  }

  for (const key of candidates) {
    if (customHtmlByScene instanceof Map) {
      const hit = customHtmlByScene.get(key);
      if (typeof hit === 'string' && hit.trim().length > 0) return hit;
    } else {
      const hit = (customHtmlByScene as Readonly<Record<string, string>>)[key];
      if (typeof hit === 'string' && hit.trim().length > 0) return hit;
    }
  }
  return undefined;
}

export function buildSuppressedOverlayWindows(
  scenes: readonly SubtitleOverlapSceneLike[],
  customHtmlByScene?:
    | Readonly<Record<string, string>>
    | ReadonlyMap<string, string>
    | null
): SuppressedOverlayWindow[] {
  if (!Array.isArray(scenes) || scenes.length === 0) return [];
  const windows: SuppressedOverlayWindow[] = [];

  for (const scene of scenes) {
    if (!scene) continue;
    const mediaType = String(scene.mediaType || '').trim().toLowerCase();
    if (mediaType !== 'motion_graphic') continue;

    const startSec = Number(scene.startSec ?? 0);
    const rawEnd =
      scene.endSec != null
        ? Number(scene.endSec)
        : startSec + Number(scene.renderDurationSec ?? scene.durationSec ?? 0);
    if (!Number.isFinite(startSec) || !Number.isFinite(rawEnd) || rawEnd <= startSec) {
      continue;
    }

    const template = String(scene.motionSpec?.template || '').trim().toLowerCase();
    const customHtml = lookupCustomHtmlForScene(scene, customHtmlByScene);
    const sceneText = collectSceneEmbeddedText(scene, customHtml);

    if (TEXT_FOCUSED_MOTION_TEMPLATES.has(template)) {
      windows.push({
        sceneId: scene.id ? String(scene.id) : undefined,
        orderNumber:
          typeof scene.orderNumber === 'number' && Number.isFinite(scene.orderNumber)
            ? scene.orderNumber
            : undefined,
        template,
        startSec,
        endSec: rawEnd,
        mode: 'always',
        sceneText,
      });
    } else if (sceneText.length > 0) {
      windows.push({
        sceneId: scene.id ? String(scene.id) : undefined,
        orderNumber:
          typeof scene.orderNumber === 'number' && Number.isFinite(scene.orderNumber)
            ? scene.orderNumber
            : undefined,
        template: template || 'motion_graphic',
        startSec,
        endSec: rawEnd,
        mode: 'text_overlap',
        sceneText,
      });
    }
  }

  return windows;
}

export function shouldSuppressOverlayAtTime(
  windows: readonly SuppressedOverlayWindow[],
  timeSec: number,
  subtitleText?: string | null,
  padSec = 0.0
): boolean {
  if (!Number.isFinite(timeSec) || windows.length === 0) return false;
  const pad = Math.max(0, padSec);
  for (const win of windows) {
    if (timeSec < win.startSec - pad || timeSec > win.endSec + pad) continue;
    if (win.mode === 'always') return true;
    if (subtitleText && hasMeaningfulTextOverlap(win.sceneText, subtitleText)) {
      return true;
    }
  }
  return false;
}

export function shouldSuppressOverlayCueInterval(
  windows: readonly SuppressedOverlayWindow[],
  cueStartSec: number,
  cueEndSec: number,
  subtitleText?: string | null,
  padSec = 0.05
): boolean {
  if (!Number.isFinite(cueStartSec) || !Number.isFinite(cueEndSec) || cueEndSec <= cueStartSec) {
    return false;
  }
  const pad = Math.max(0, padSec);
  const cueDur = Math.max(0.01, cueEndSec - cueStartSec);
  const midpoint = (cueStartSec + cueEndSec) * 0.5;

  for (const win of windows) {
    const ovStart = Math.max(cueStartSec, win.startSec - pad);
    const ovEnd = Math.min(cueEndSec, win.endSec + pad);
    if (ovEnd <= ovStart) continue;

    if (win.mode === 'always') {
      const ovDur = ovEnd - ovStart;
      const midpointInside = midpoint >= win.startSec - pad && midpoint <= win.endSec + pad;
      if (
        midpointInside ||
        ovDur / cueDur >= 0.35 ||
        (subtitleText && win.sceneText && hasMeaningfulTextOverlap(win.sceneText, subtitleText))
      ) {
        return true;
      }
    } else if (subtitleText && hasMeaningfulTextOverlap(win.sceneText, subtitleText)) {
      const ovDur = ovEnd - ovStart;
      const midpointInside = midpoint >= win.startSec - pad && midpoint <= win.endSec + pad;
      if (midpointInside || ovDur >= 0.25 || ovDur / cueDur >= 0.25) {
        return true;
      }
    }
  }
  return false;
}

function parseSrtTimestampSec(h: string, m: string, s: string, ms: string): number {
  return (
    Number.parseInt(h, 10) * 3600 +
    Number.parseInt(m, 10) * 60 +
    Number.parseInt(s, 10) +
    Number.parseInt(ms, 10) / 1000
  );
}

function formatSrtTimestampSec(sec: number): string {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function filterSrtContentAgainstMotionScenes(
  srtContent: string,
  scenes: readonly SubtitleOverlapSceneLike[],
  customHtmlByScene?:
    | Readonly<Record<string, string>>
    | ReadonlyMap<string, string>
    | null,
  padSec = 0.05
): { content: string; kept: number; suppressed: number; trimmed: number } {
  if (!srtContent || !srtContent.trim()) {
    return { content: srtContent || '', kept: 0, suppressed: 0, trimmed: 0 };
  }
  const windows = buildSuppressedOverlayWindows(scenes, customHtmlByScene);
  const normalized = srtContent.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.trim().split(/\n\s*\n/);
  const tsRe =
    /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})/;

  const keptBlocks: string[] = [];
  let suppressed = 0;
  let trimmed = 0;

  for (const block of blocks) {
    const lines = block.split('\n').filter((ln) => ln.trim().length > 0);
    if (lines.length === 0) continue;

    let tsIdx = -1;
    let match: RegExpExecArray | null = null;
    for (let i = 0; i < Math.min(3, lines.length); i += 1) {
      const m = tsRe.exec(lines[i]);
      if (m) {
        tsIdx = i;
        match = m;
        break;
      }
    }
    if (!match || tsIdx < 0) continue;

    let cueStart = parseSrtTimestampSec(match[1], match[2], match[3], match[4]);
    let cueEnd = parseSrtTimestampSec(match[5], match[6], match[7], match[8]);
    const textLines = lines.slice(tsIdx + 1);
    const plainText = textLines.join(' ');

    if (shouldSuppressOverlayCueInterval(windows, cueStart, cueEnd, plainText, padSec)) {
      suppressed += 1;
      continue;
    }

    // Trim minor edge spill against always-suppressed windows so subtitles never bleed into motion cards
    let wasTrimmed = false;
    for (const win of windows) {
      if (win.mode !== 'always') continue;
      if (cueEnd > win.startSec - padSec && cueStart < win.startSec) {
        cueEnd = Math.max(cueStart, win.startSec - padSec);
        wasTrimmed = true;
      } else if (cueStart < win.endSec + padSec && cueEnd > win.endSec) {
        cueStart = Math.min(cueEnd, win.endSec + padSec);
        wasTrimmed = true;
      }
    }

    if (cueEnd - cueStart < 0.6) {
      suppressed += 1;
      continue;
    }
    if (wasTrimmed) trimmed += 1;

    const cueNum = keptBlocks.length + 1;
    keptBlocks.push(
      `${cueNum}\n${formatSrtTimestampSec(cueStart)} --> ${formatSrtTimestampSec(cueEnd)}\n${textLines.join('\n')}`
    );
  }

  return {
    content: keptBlocks.length > 0 ? `${keptBlocks.join('\n\n')}\n` : '',
    kept: keptBlocks.length,
    suppressed,
    trimmed,
  };
}

export function filterAssContentAgainstMotionScenes(
  assContent: string,
  scenes: readonly SubtitleOverlapSceneLike[],
  customHtmlByScene?:
    | Readonly<Record<string, string>>
    | ReadonlyMap<string, string>
    | null,
  padSec = 0.05
): { content: string; kept: number; suppressed: number } {
  if (!assContent || !assContent.trim()) {
    return { content: assContent || '', kept: 0, suppressed: 0 };
  }
  const windows = buildSuppressedOverlayWindows(scenes, customHtmlByScene);
  const dlgRe =
    /^Dialogue:\s*[^,]+,\s*(\d+):(\d{2}):(\d{2})\.(\d{2}),\s*(\d+):(\d{2}):(\d{2})\.(\d{2}),(?:[^,]*,){6}(.*)$/;

  const lines = assContent.split(/(\r?\n)/);
  const outChunks: string[] = [];
  let kept = 0;
  let suppressed = 0;

  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i] ?? '';
    const lineBreak = lines[i + 1] ?? '';
    const m = dlgRe.exec(line);
    if (!m) {
      outChunks.push(line + lineBreak);
      continue;
    }

    const startSec =
      Number.parseInt(m[1], 10) * 3600 +
      Number.parseInt(m[2], 10) * 60 +
      Number.parseInt(m[3], 10) +
      Number.parseInt(m[4], 10) / 100;
    const endSec =
      Number.parseInt(m[5], 10) * 3600 +
      Number.parseInt(m[6], 10) * 60 +
      Number.parseInt(m[7], 10) +
      Number.parseInt(m[8], 10) / 100;
    const textPart = stripAssOverrideTags(m[9] || '');

    if (shouldSuppressOverlayCueInterval(windows, startSec, endSec, textPart, padSec)) {
      suppressed += 1;
      continue;
    }
    kept += 1;
    outChunks.push(line + lineBreak);
  }

  return {
    content: outChunks.join(''),
    kept,
    suppressed,
  };
}
