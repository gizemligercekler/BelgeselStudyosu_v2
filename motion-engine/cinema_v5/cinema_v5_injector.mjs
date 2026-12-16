/**
 * Belgesel Stüdyosu — Cinema v5 Safe Offline Injector & Cache Hash Helper (v5.0.0)
 *
 * - Injects `cinema_v5_kit.css` and `cinema_v5_runtime.js` inline into `custom_html`
 *   scenes before render (idempotent: zero double injection).
 * - Strictly preserves `brand_intro`, `brand_outro`, and `youtube_cta_overlay` byte-for-byte.
 * - Non-destructive on legacy v4 `custom_html` scenes (optional subtle atmosphere without
 *   altering existing layout or contrast).
 * - Computes SHA-256 cache signature including Cinema v5 version ONLY for v5 `custom_html`
 *   scenes so legacy project caches are never touched.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CINEMA_V5_VERSION = '5.0.0';
export const CINEMA_V5_KIT_ORDER_RELEASE = '5.0.2';
export const CINEMA_V6_VERSION = '6.0.0';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const CINEMA_V5_KIT_CSS_PATH = path.join(__dirname, 'cinema_v5_kit.css');
export const CINEMA_V5_RUNTIME_JS_PATH = path.join(__dirname, 'cinema_v5_runtime.js');

const PROTECTED_TEMPLATE_NAMES = new Set([
  'brand_intro',
  'brand_intro.html',
  'brand_outro',
  'brand_outro.html',
  'youtube_cta_overlay',
  'youtube_cta_overlay.html',
]);

const PROTECTED_HTML_MARKERS = [
  /data-cinema-v5-skip=["']1["']/i,
  /<title>[^<]*Brand\s+(?:Intro|Outro)\b/i,
  /youtube_cta_overlay/i,
  /id=["']brandLogo["']/i,
  /id=["']channelLogoImg["']/i,
];

const V5_HTML_MARKERS = [
  /class=["'][^"']*\bcv5-stage\b/i,
  /\bdata-cinema-v5=["']1["']/i,
  /\bdata-cinema-v6=["']1["']/i,
  /\bdata-depth=["'][0-9.]+["']/i,
  /\bdata-rack-focus=/i,
  /class=["'][^"']*\bcv5-safe-area\b/i,
  /cinema_v5_kit\.css/i,
  /cinema_v5_runtime\.js/i,
  /__CINEMA_V5_TICK/,
  /\bCinemaV6\b/,
];

let cachedAssets = null;

export function loadCinemaV5Assets() {
  if (cachedAssets) return cachedAssets;
  const css = fs.readFileSync(CINEMA_V5_KIT_CSS_PATH, 'utf-8');
  const js = fs.readFileSync(CINEMA_V5_RUNTIME_JS_PATH, 'utf-8');
  const cssSha256 = crypto.createHash('sha256').update(css, 'utf-8').digest('hex').slice(0, 16);
  const jsSha256 = crypto.createHash('sha256').update(js, 'utf-8').digest('hex').slice(0, 16);
  cachedAssets = { css, js, cssSha256, jsSha256, version: CINEMA_V5_VERSION, v6Version: CINEMA_V6_VERSION };
  return cachedAssets;
}

export function isProtectedBrandTemplate(html = '', templateName = '') {
  const normName = String(templateName || '')
    .trim()
    .toLowerCase()
    .replace(/^.*[\\/]/, '');
  if (normName && PROTECTED_TEMPLATE_NAMES.has(normName)) {
    return true;
  }
  const source = String(html || '');
  return PROTECTED_HTML_MARKERS.some((re) => re.test(source));
}

export function isCinemaV5Html(html = '') {
  const source = String(html || '');
  return V5_HTML_MARKERS.some((re) => re.test(source));
}

/**
 * v5.0.2: Returns the string index where the Cinema v5 kit <style> must be inserted so it is the
 * FIRST stylesheet of the document (before any scene <style> / <link rel=stylesheet>).
 * @param {string} html
 * @returns {number}
 */
export function findKitCssInsertIndex(html = '') {
  const source = String(html || '');
  const headOpen = /<head\b[^>]*>/i.exec(source);
  const headClose = /<\/head\s*>/i.exec(source);
  const firstStyleRe = /<style\b|<link\b[^>]*\brel=["']?stylesheet/i;
  if (headOpen) {
    const headStart = headOpen.index + headOpen[0].length;
    const headEnd = headClose && headClose.index >= headStart ? headClose.index : source.length;
    const headInner = source.slice(headStart, headEnd);
    const m = firstStyleRe.exec(headInner);
    return m ? headStart + m.index : headStart;
  }
  const firstStyle = firstStyleRe.exec(source);
  const bodyOpen = /<body\b[^>]*>/i.exec(source);
  if (firstStyle && (!bodyOpen || firstStyle.index < bodyOpen.index)) return firstStyle.index;
  if (bodyOpen) return bodyOpen.index;
  const htmlOpen = /<html\b[^>]*>/i.exec(source);
  if (htmlOpen) return htmlOpen.index + htmlOpen[0].length;
  return 0;
}

/**
 * Safely injects `cinema_v5_kit.css` and `cinema_v5_runtime.js` (with `window.CinemaV6`)
 * into an HTML document (idempotent: zero double injection).
 *
 * @param {string} rawHtml
 * @param {object} [options]
 * @param {string} [options.templateName]
 * @param {boolean} [options.isCustomHtml=true]
 * @param {boolean} [options.enhanceLegacy=true]
 * @returns {{ html: string, injected: boolean, skippedReason: string | null, isV5: boolean }}
 */
export function injectCinemaV5(rawHtml, options = {}) {
  const source = String(rawHtml || '');
  if (!source.trim()) {
    return { html: source, injected: false, skippedReason: 'empty_html', isV5: false };
  }

  const templateName = String(options.templateName || '');
  const isCustomHtml = options.isCustomHtml !== false;
  const enhanceLegacy = options.enhanceLegacy !== false;

  if (isProtectedBrandTemplate(source, templateName)) {
    return { html: source, injected: false, skippedReason: 'protected_brand_or_cta', isV5: false };
  }

  const isV5 = isCinemaV5Html(source);
  if (!isCustomHtml && !isV5) {
    return { html: source, injected: false, skippedReason: 'non_v5_builtin_template', isV5: false };
  }

  const { css, js } = loadCinemaV5Assets();
  const safeCss = css.replace(/<\/style>/gi, '<\\/style>');
  const safeJs = js.replace(/<\/script>/gi, '<\\/script>');
  const styleTag = `<style data-cinema-v5-kit="1" data-cinema-v5-version="${CINEMA_V5_VERSION}" data-cinema-v6-version="${CINEMA_V6_VERSION}">\n${safeCss}\n</style>`;
  const scriptTag = `<script data-cinema-v5-runtime="1" data-cinema-v5-version="${CINEMA_V5_VERSION}" data-cinema-v6-version="${CINEMA_V6_VERSION}">\n${safeJs}\n</script>`;

  let out = source;
  let injectedSomething = false;

  // 1. Inject CSS kit as the FIRST stylesheet in <head> (v5.0.2: kit defaults must NEVER override
  //    a scene's own <style> rules — e.g. `.cv5-ruler { height: 44px }` crushing multi-line cards).
  const hasInlineKit = /data-cinema-v5-kit=["']1["']/i.test(out);
  if (!hasInlineKit) {
    const extCssRe = /<link\b[^>]*\bhref=["'][^"']*cinema_v5_kit\.css["'][^>]*>\s*/i;
    out = out.replace(extCssRe, '');
    const idx = findKitCssInsertIndex(out);
    out = `${out.slice(0, idx)}${styleTag}\n${out.slice(idx)}`;
    injectedSomething = true;
  }

  // 2. Inject subtle non-breaking legacy editorial vignette ONLY for legacy v4 custom_html
  //    that does not already declare its own vignette or cv5-stage.
  if (
    !isV5 &&
    isCustomHtml &&
    enhanceLegacy &&
    !/class=["'][^"']*\b(?:vignette|cv5-vignette|cv5-legacy-atmosphere)\b/i.test(out)
  ) {
    const legacyOverlay = '<div class="cv5-legacy-atmosphere" data-cinema-v5-legacy="1" aria-hidden="true"></div>';
    if (/<\/body\s*>/i.test(out)) {
      out = out.replace(/<\/body\s*>/i, (m) => `${legacyOverlay}\n${m}`);
    } else {
      out = `${out}\n${legacyOverlay}`;
    }
    injectedSomething = true;
  }

  // 3. Inject or replace Runtime JS (with window.CinemaV6 available BEFORE inline scene <script> tags,
  //    while the runtime's setTime property hook still wraps subsequent window.setTime assignments!)
  const hasInlineRuntime = /data-cinema-v5-runtime=["']1["']/i.test(out);
  if (!hasInlineRuntime) {
    const extJsRe = /<script\b[^>]*\bsrc=["'][^"']*cinema_v5_runtime\.js["'][^>]*>\s*<\/script>/i;
    if (extJsRe.test(out)) {
      out = out.replace(extJsRe, () => scriptTag);
    } else if (/<script\b/i.test(out)) {
      out = out.replace(/<script\b/i, (m) => `${scriptTag}\n${m}`);
    } else if (/<\/body\s*>/i.test(out)) {
      out = out.replace(/<\/body\s*>/i, (m) => `${scriptTag}\n${m}`);
    } else {
      out = `${out}\n${scriptTag}`;
    }
    injectedSomething = true;
  }

  // 4. Mark <html> tag with data-cinema-v5="1" for v5/v6 documents
  if (isV5 && /<html\b(?![^>]*data-cinema-v5=)/i.test(out)) {
    out = out.replace(/<html\b/i, '<html data-cinema-v5="1"');
  }

  return {
    html: out,
    injected: injectedSomething,
    skippedReason: injectedSomething ? null : 'already_injected',
    isV5,
  };
}

/**
 * Computes a deterministic SHA-256 cache key.
 * Includes Cinema v5 engine version + kit hashes ONLY for v5 `custom_html` scenes
 * (leaves brand_intro, brand_outro, CTA, and legacy v4 hashes completely untouched).
 */
export function computeCinemaV5CacheHash({
  html = '',
  isCustomHtml = true,
  templateName = '',
  durationSec = 6,
} = {}) {
  const source = String(html || '');
  const dur = Number(durationSec || 0).toFixed(3);
  const protectedTpl = isProtectedBrandTemplate(source, templateName);
  const isV5 = !protectedTpl && isCustomHtml && isCinemaV5Html(source);

  const payload = isV5
    ? (() => {
        const { cssSha256, jsSha256 } = loadCinemaV5Assets();
        return {
          engine: 'cinema_v5',
          version: CINEMA_V5_VERSION,
          cssSha256,
          jsSha256,
          durationSec: dur,
          html: source,
        };
      })()
    : {
        engine: 'legacy',
        durationSec: dur,
        html: source,
      };

  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify(payload), 'utf-8')
    .digest('hex');

  return {
    hash,
    shortHash: hash.slice(0, 16),
    includesCinemaV5Version: isV5,
    version: isV5 ? CINEMA_V5_VERSION : null,
  };
}
