/**
 * Zero-AI Smart Text Extractor & Syntax-Safe Replacer for custom_html documentary animations.
 *
 * Extracts visible leaf text from HTML/SVG elements (h1..h6, p, span, div, text, tspan, etc.)
 * and visible strings from <script> blocks (Canvas fillText/strokeText, textContent/innerText,
 * and visible title/label/caption/year/era object properties & arrays), while excluding CSS rules,
 * colors, URLs, SVG path `d` commands, technical constants, and interpolated template literals.
 *
 * Replacements are applied by exact character offsets in reverse order with syntax-safe escaping
 * (HTML entity escaping for DOM text; quote-aware JS escaping for JS strings).
 */

export type EditableHtmlTextKind =
  | 'html_text'
  | 'canvas_text'
  | 'js_dom_text'
  | 'js_property'
  | 'js_array_item';

export interface EditableHtmlTextEntry {
  id: string;
  kind: EditableHtmlTextKind;
  /** Short human-friendly context badge, e.g. "<h1>", "<text>", "Canvas fillText", "JS: title" */
  badge: string;
  /** Original decoded text shown in the editor input */
  originalText: string;
  /** Character offset in source HTML where replacement begins (trimmed content / inside quotes) */
  start: number;
  /** Character offset in source HTML where replacement ends (exclusive) */
  end: number;
  /** Original JS quote character when kind !== 'html_text' */
  quoteChar?: '"' | "'" | '`';
}

const VISIBLE_HTML_TAGS = new Set<string>([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'span',
  'div',
  'text',
  'tspan',
  'label',
  'li',
  'figcaption',
  'blockquote',
  'strong',
  'em',
  'small',
  'cite',
  'b',
  'i',
  'mark',
  'td',
  'th',
  'dt',
  'dd',
  'a',
  'button',
]);

const SKIP_SUBTREE_TAGS = new Set<string>([
  'head',
  'style',
  'script',
  'noscript',
  'template',
  'defs',
  'metadata',
  'title',
]);

const VOID_HTML_TAGS = new Set<string>([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
  'path',
  'circle',
  'rect',
  'line',
  'polygon',
  'polyline',
  'ellipse',
  'stop',
  'use',
]);

const JS_VISIBLE_SCALAR_KEYS = new Set<string>([
  'title',
  'subtitle',
  'headline',
  'heading',
  'label',
  'caption',
  'text',
  'name',
  'era',
  'eralabel',
  'year',
  'date',
  'desc',
  'description',
  'detail',
  'summary',
  'quote',
  'source',
  'sourcelabel',
  'badge',
  'eyebrow',
  'subtext',
  'verdict',
  'region',
  'note',
  'legend',
  'unit',
  'location',
  'city',
  'place',
  'event',
  'header',
  'footer',
  'excerpt',
  'highlight',
  'tag',
  'author',
  'speaker',
  'category',
  'phase',
  'stage',
  'step',
  'info',
  'tooltip',
  'stat',
  'metric',
  'sub',
  'period',
  'valuetext',
  'displayvalue',
  'lefttitle',
  'righttitle',
  'leftsubtitle',
  'rightsubtitle',
  'question',
  'answer',
  'fact',
  'message',
  'banner',
  'kicker',
]);

const JS_VISIBLE_ARRAY_KEYS = new Set<string>([
  'titles',
  'labels',
  'captions',
  'texts',
  'points',
  'leftpoints',
  'rightpoints',
  'lines',
  'quotes',
  'keywords',
  'highlights',
  'bullets',
  'notes',
  'steps',
  'stages',
  'names',
  'years',
  'dates',
  'eras',
  'facts',
  'paragraphs',
  'messages',
  'phrases',
  'words',
  'annotations',
]);

const TECHNICAL_CONSTANTS = new Set<string>([
  '2d',
  'webgl',
  'webgl2',
  'center',
  'left',
  'right',
  'top',
  'bottom',
  'middle',
  'alphabetic',
  'hanging',
  'ideographic',
  'start',
  'end',
  'round',
  'butt',
  'square',
  'miter',
  'bevel',
  'source-over',
  'source-in',
  'source-out',
  'source-atop',
  'destination-over',
  'destination-in',
  'destination-out',
  'destination-atop',
  'lighter',
  'copy',
  'xor',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'none',
  'block',
  'inline',
  'inline-block',
  'flex',
  'grid',
  'absolute',
  'relative',
  'fixed',
  'sticky',
  'hidden',
  'visible',
  'auto',
  'inherit',
  'initial',
  'transparent',
  'solid',
  'dashed',
  'dotted',
  'linear',
  'ease',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'forwards',
  'backwards',
  'both',
  'infinite',
  'normal',
  'bold',
  'italic',
  'serif',
  'sans-serif',
  'monospace',
  'utf-8',
  'utf8',
  'canvas',
  'svg',
  'div',
  'span',
  'path',
  'circle',
  'rect',
  'line',
  'g',
  'true',
  'false',
  'null',
  'undefined',
]);

const TURKISH_CHAR_RE = /[ğüşiöçĞÜŞİÖÇ]/;
const HAS_LETTER_OR_DIGIT_RE = /[\p{L}\p{N}]/u;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : _m;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : _m;
    });
}

function encodeHtmlText(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function unescapeJsString(raw: string, quoteChar: '"' | "'" | '`'): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'n') {
        out += '\n';
        i += 1;
      } else if (next === 'r') {
        out += '\r';
        i += 1;
      } else if (next === 't') {
        out += '\t';
        i += 1;
      } else if (next === '\\' || next === '"' || next === "'" || next === '`' || next === '/') {
        out += next;
        i += 1;
      } else if (next === 'u' && /^[0-9a-fA-F]{4}/.test(raw.slice(i + 2, i + 6))) {
        out += String.fromCharCode(parseInt(raw.slice(i + 2, i + 6), 16));
        i += 5;
      } else if (next === 'x' && /^[0-9a-fA-F]{2}/.test(raw.slice(i + 2, i + 4))) {
        out += String.fromCharCode(parseInt(raw.slice(i + 2, i + 4), 16));
        i += 3;
      } else {
        out += next;
        i += 1;
      }
      continue;
    }
    if (ch === quoteChar) {
      out += ch;
    } else {
      out += ch;
    }
  }
  return out;
}

export function escapeForJsStringLiteral(value: string, quoteChar: '"' | "'" | '`'): string {
  let escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  if (quoteChar === '"') {
    escaped = escaped.replace(/"/g, '\\"');
  } else if (quoteChar === "'") {
    escaped = escaped.replace(/'/g, "\\'");
  } else {
    escaped = escaped.replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  }

  // Prevent breaking out of enclosing <script> tag
  escaped = escaped.replace(/<\/script/gi, '<\\/script');
  return escaped;
}

/**
 * Returns true if the string looks like technical code, CSS, URL, SVG path, color, or placeholder
 * rather than human-readable documentary copy.
 */
function isExcludedTechnicalString(text: string, allowShortSingleWord: boolean): boolean {
  const s = text.trim();
  if (!s) return true;
  if (!HAS_LETTER_OR_DIGIT_RE.test(s)) return true;

  const lower = s.toLowerCase();

  // Template placeholders like {{SCENE_IMAGE}}
  if (/\{\{[^}]+\}\}/.test(s)) return true;

  // URLs, data URIs, local file paths, asset filenames
  if (/^(?:https?:|data:|file:|blob:|mailto:|\/api\/|media\/|\.\.?\/)/i.test(s)) return true;
  if (/\.(?:png|jpe?g|webp|gif|svg|mp4|webm|mov|mp3|wav|woff2?|ttf|otf|css|js|html|json)(?:[?#].*)?$/i.test(s)) {
    return true;
  }

  // Colors: hex, rgb/rgba, hsl/hsla
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s)) return true;
  if (/^(?:rgba?|hsla?)\s*\(/i.test(s)) return true;

  // CSS font shorthand or CSS values/units (e.g. "bold 36px Georgia", "100%", "12px", "0.5s")
  if (/\b\d+(?:\.\d+)?(?:px|pt|em|rem|vh|vw|vmin|vmax|deg|rad|ms)\b/i.test(s) && /(?:bold|italic|normal|serif|sans|mono|georgia|inter|arial|helvetica|times|verdana|system-ui|\d{3}\s+\d)/i.test(s)) {
    return true;
  }
  if (/^-?\d+(?:\.\d+)?(?:px|pt|em|rem|%|vh|vw|s|ms|deg|fr)$/.test(lower)) return true;

  // CSS transform / gradient / calc expressions
  if (/^(?:linear-gradient|radial-gradient|conic-gradient|translate[XY3d]*|scale[XY3d]*|rotate[XY3d]*|matrix|calc|var|url|cubic-bezier|polygon|inset|rect)\s*\(/i.test(s)) {
    return true;
  }

  // SVG path data strings (e.g. "M 10 20 L 30 40 C ... Z")
  if (/^[Mm]\s*-?\d+(?:\.\d+)?[\s,]+-?\d+(?:\.\d+)?(?:\s*[LlHhVvCcSsQqTtAaZz][\s,\d.-]*)+$/.test(s)) {
    return true;
  }

  // CSS selector-like strings (#hero, .card-title, [data-x])
  if (/^[#.][a-zA-Z_-][a-zA-Z0-9_-]*$/.test(s)) return true;

  // Known technical CSS/Canvas/DOM constants
  if (TECHNICAL_CONSTANTS.has(lower)) return true;

  // Pure snake_case or kebab-case technical identifier (no spaces, no Turkish chars)
  if (!allowShortSingleWord) {
    if (/^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)+$/.test(s) && !TURKISH_CHAR_RE.test(s)) return true;
    if (/^[a-z]+[A-Z][a-zA-Z0-9]*$/.test(s) && !TURKISH_CHAR_RE.test(s)) return true;
  }

  // Raw CSS rule block leaked into text
  if (/\{[^}]*:[^}]*\}/.test(s) && /;/.test(s)) return true;

  return false;
}

interface JsToken {
  type: 'ident' | 'string' | 'punct';
  value: string;
  start: number; // offset inside script body
  end: number;
  quoteChar?: '"' | "'" | '`';
  hasTemplateExpr?: boolean;
}

function tokenizeJs(script: string): JsToken[] {
  const tokens: JsToken[] = [];
  let i = 0;
  const n = script.length;

  while (i < n) {
    const ch = script[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Single-line comment
    if (ch === '/' && script[i + 1] === '/') {
      i += 2;
      while (i < n && script[i] !== '\n') i += 1;
      continue;
    }

    // Multi-line comment
    if (ch === '/' && script[i + 1] === '*') {
      i += 2;
      while (i < n && !(script[i] === '*' && script[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    // String literals ('...', "...", `...`)
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      const contentStart = i + 1;
      i += 1;
      let hasTemplateExpr = false;
      while (i < n) {
        const cur = script[i];
        if (cur === '\\') {
          i += 2;
          continue;
        }
        if (quote === '`' && cur === '$' && script[i + 1] === '{') {
          hasTemplateExpr = true;
        }
        if (cur === quote) {
          break;
        }
        i += 1;
      }
      const contentEnd = i;
      if (i < n && script[i] === quote) {
        tokens.push({
          type: 'string',
          value: script.slice(contentStart, contentEnd),
          start: contentStart,
          end: contentEnd,
          quoteChar: quote,
          hasTemplateExpr,
        });
        i += 1;
      }
      continue;
    }

    // Identifiers
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < n && /[A-Za-z0-9_$]/.test(script[i])) i += 1;
      tokens.push({
        type: 'ident',
        value: script.slice(start, i),
        start,
        end: i,
      });
      continue;
    }

    // Punctuation of interest
    if ('()[]{}:=,.;'.includes(ch)) {
      tokens.push({
        type: 'punct',
        value: ch,
        start: i,
        end: i + 1,
      });
      i += 1;
      continue;
    }

    i += 1;
  }

  return tokens;
}

function extractJsVisibleStrings(
  scriptContent: string,
  scriptBaseOffset: number,
  nextId: () => string
): EditableHtmlTextEntry[] {
  const entries: EditableHtmlTextEntry[] = [];
  const tokens = tokenizeJs(scriptContent);

  // Track active array context for plural visible keys (e.g. labels: ["A", "B"])
  const bracketStack: Array<{ arrayKey: string | null }> = [];

  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];

    if (tok.type === 'punct' && tok.value === '[') {
      let arrKey: string | null = null;
      const prev1 = tokens[idx - 1];
      const prev2 = tokens[idx - 2];
      if (
        prev1?.type === 'punct' &&
        (prev1.value === ':' || prev1.value === '=') &&
        (prev2?.type === 'ident' || (prev2?.type === 'string' && prev1.value === ':')) &&
        JS_VISIBLE_ARRAY_KEYS.has(prev2.value.toLowerCase())
      ) {
        arrKey = prev2.value;
      }
      bracketStack.push({ arrayKey: arrKey });
      continue;
    }
    if (tok.type === 'punct' && tok.value === ']') {
      bracketStack.pop();
      continue;
    }

    if (tok.type !== 'string' || !tok.quoteChar || tok.hasTemplateExpr) {
      continue;
    }

    const decoded = unescapeJsString(tok.value, tok.quoteChar);
    const trimmed = decoded.trim();
    if (!trimmed) continue;

    const prev1 = tokens[idx - 1];
    const prev2 = tokens[idx - 2];
    const prev3 = tokens[idx - 3];

    let matchedKind: EditableHtmlTextKind | null = null;
    let badge = '';

    // 1) Canvas fillText("...") / strokeText("...") — 1st argument directly after `(`
    if (
      prev1?.type === 'punct' &&
      prev1.value === '(' &&
      prev2?.type === 'ident' &&
      (prev2.value === 'fillText' || prev2.value === 'strokeText')
    ) {
      if (!isExcludedTechnicalString(trimmed, true)) {
        matchedKind = 'canvas_text';
        badge = `Canvas ${prev2.value}`;
      }
    }

    // 2) DOM .textContent = "..." or .innerText = "..."
    if (
      !matchedKind &&
      prev1?.type === 'punct' &&
      prev1.value === '=' &&
      prev2?.type === 'ident' &&
      (prev2.value === 'textContent' || prev2.value === 'innerText') &&
      prev3?.type === 'punct' &&
      prev3.value === '.'
    ) {
      if (!isExcludedTechnicalString(trimmed, true)) {
        matchedKind = 'js_dom_text';
        badge = `JS: ${prev2.value}`;
      }
    }

    // 3) Object property or variable assignment for visible text keys (title: "...", "title": "...", label = "...")
    if (
      !matchedKind &&
      prev1?.type === 'punct' &&
      (prev1.value === ':' || prev1.value === '=') &&
      (prev2?.type === 'ident' || (prev2?.type === 'string' && prev1.value === ':')) &&
      JS_VISIBLE_SCALAR_KEYS.has(prev2.value.toLowerCase())
    ) {
      // Ensure it's not a DOM method parameter or CSS property on `.style.*`
      const isStyleProp = prev3?.type === 'punct' && prev3.value === '.' && tokens[idx - 4]?.value === 'style';
      if (!isStyleProp && !isExcludedTechnicalString(trimmed, true)) {
        matchedKind = 'js_property';
        badge = `JS: ${prev2.value}`;
      }
    }

    // 4) Direct string elements of a visible plural array (e.g. points: ["...", "..."])
    if (!matchedKind && bracketStack.length > 0) {
      const topArr = bracketStack[bracketStack.length - 1];
      if (
        topArr.arrayKey &&
        prev1?.type === 'punct' &&
        (prev1.value === '[' || prev1.value === ',')
      ) {
        if (!isExcludedTechnicalString(trimmed, false)) {
          matchedKind = 'js_array_item';
          badge = `JS Liste: ${topArr.arrayKey}`;
        }
      }
    }

    if (matchedKind) {
      entries.push({
        id: nextId(),
        kind: matchedKind,
        badge,
        originalText: decoded,
        start: scriptBaseOffset + tok.start,
        end: scriptBaseOffset + tok.end,
        quoteChar: tok.quoteChar,
      });
    }
  }

  return entries;
}

/**
 * Extracts all visible, human-editable text entries from a single-file custom_html animation.
 */
export function extractEditableTextsFromCustomHtml(html: string): EditableHtmlTextEntry[] {
  if (!html || typeof html !== 'string') return [];

  const entries: EditableHtmlTextEntry[] = [];
  let seq = 0;
  const nextId = () => `txt_${++seq}`;

  const tagStack: string[] = [];
  let skipDepth = 0;
  let i = 0;
  const n = html.length;

  const isInsideSkippedSubtree = () => skipDepth > 0;

  while (i < n) {
    const ch = html[i];

    if (ch === '<') {
      // HTML comment <!-- ... -->
      if (html.startsWith('<!--', i)) {
        const endComment = html.indexOf('-->', i + 4);
        i = endComment === -1 ? n : endComment + 3;
        continue;
      }

      // DOCTYPE or processing instruction
      if (html[i + 1] === '!' || html[i + 1] === '?') {
        const endDecl = html.indexOf('>', i + 2);
        i = endDecl === -1 ? n : endDecl + 1;
        continue;
      }

      // Closing tag </tag>
      if (html[i + 1] === '/') {
        const endTag = html.indexOf('>', i + 2);
        if (endTag === -1) break;
        const closeName = html.slice(i + 2, endTag).trim().toLowerCase().split(/\s+/)[0] || '';
        // Pop matching tag from stack
        for (let s = tagStack.length - 1; s >= 0; s--) {
          const popped = tagStack.pop()!;
          if (SKIP_SUBTREE_TAGS.has(popped)) {
            skipDepth = Math.max(0, skipDepth - 1);
          }
          if (popped === closeName) break;
        }
        i = endTag + 1;
        continue;
      }

      // Opening tag <tag ...>
      const tagStart = i;
      let cursor = i + 1;
      while (cursor < n && /[A-Za-z0-9:_-]/.test(html[cursor])) cursor += 1;
      const tagName = html.slice(tagStart + 1, cursor).toLowerCase();

      // Advance to tag closing `>` respecting quoted attribute values
      let inQuote: string | null = null;
      while (cursor < n) {
        const c = html[cursor];
        if (inQuote) {
          if (c === inQuote) inQuote = null;
        } else {
          if (c === '"' || c === "'") {
            inQuote = c;
          } else if (c === '>') {
            break;
          }
        }
        cursor += 1;
      }
      if (cursor >= n) break;

      const rawTagBody = html.slice(tagStart, cursor + 1);
      const isSelfClosing = /\/\s*>$/.test(rawTagBody) || VOID_HTML_TAGS.has(tagName);
      i = cursor + 1;

      if (!tagName) continue;

      // Special raw-text containers: <style> and <script>
      if (tagName === 'style' && !isSelfClosing) {
        const closeRe = /<\/style\s*>/gi;
        closeRe.lastIndex = i;
        const m = closeRe.exec(html);
        i = m ? m.index + m[0].length : n;
        continue;
      }

      if (tagName === 'script' && !isSelfClosing) {
        const closeRe = /<\/script\s*>/gi;
        closeRe.lastIndex = i;
        const m = closeRe.exec(html);
        const scriptEnd = m ? m.index : n;
        const scriptContent = html.slice(i, scriptEnd);
        const jsEntries = extractJsVisibleStrings(scriptContent, i, nextId);
        entries.push(...jsEntries);
        i = m ? m.index + m[0].length : n;
        continue;
      }

      if (!isSelfClosing) {
        tagStack.push(tagName);
        if (SKIP_SUBTREE_TAGS.has(tagName)) {
          skipDepth += 1;
        }
      }
      continue;
    }

    // Text node between tags
    const textStart = i;
    const nextLt = html.indexOf('<', i);
    const textEnd = nextLt === -1 ? n : nextLt;
    i = textEnd;

    if (isInsideSkippedSubtree()) continue;

    const parentTag = tagStack[tagStack.length - 1] || '';
    if (!VISIBLE_HTML_TAGS.has(parentTag)) continue;

    const rawText = html.slice(textStart, textEnd);
    const leadingMatch = rawText.match(/^\s*/);
    const trailingMatch = rawText.match(/\s*$/);
    const leadingLen = leadingMatch ? leadingMatch[0].length : 0;
    const trailingLen = trailingMatch ? trailingMatch[0].length : 0;

    const coreStart = textStart + leadingLen;
    const coreEnd = textEnd - trailingLen;
    if (coreEnd <= coreStart) continue;

    const rawCore = html.slice(coreStart, coreEnd);
    const decoded = decodeHtmlEntities(rawCore);
    if (isExcludedTechnicalString(decoded, true)) continue;

    entries.push({
      id: nextId(),
      kind: 'html_text',
      badge: `<${parentTag}>`,
      originalText: decoded,
      start: coreStart,
      end: coreEnd,
    });
  }

  return entries;
}

/**
 * Applies user text edits back into the custom_html source without corrupting HTML or JS syntax.
 * Only entries whose new value differs from originalText are modified; untouched sections stay intact.
 */
export function applyCustomHtmlTextEdits(
  html: string,
  entries: EditableHtmlTextEntry[],
  editedValues: Record<string, string>
): string {
  const patches: Array<{ start: number; end: number; replacement: string }> = [];

  for (const entry of entries) {
    if (!(entry.id in editedValues)) continue;
    const nextVal = editedValues[entry.id];
    if (nextVal === entry.originalText) continue;

    let replacement: string;
    if (entry.kind === 'html_text') {
      replacement = encodeHtmlText(nextVal);
    } else {
      const quoteChar = entry.quoteChar || '"';
      replacement = escapeForJsStringLiteral(nextVal, quoteChar);
    }

    patches.push({
      start: entry.start,
      end: entry.end,
      replacement,
    });
  }

  if (patches.length === 0) return html;

  // Sort strictly descending by start offset and verify non-overlap
  patches.sort((a, b) => b.start - a.start);
  let result = html;
  let lastStart = result.length + 1;

  for (const p of patches) {
    if (p.start < 0 || p.end > result.length || p.start > p.end || p.end > lastStart) {
      continue;
    }
    result = result.slice(0, p.start) + p.replacement + result.slice(p.end);
    lastStart = p.start;
  }

  return result;
}
