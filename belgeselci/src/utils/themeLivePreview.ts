/**
 * Belgesel Stüdyosu v5.2.17 — Tek-Kaynak 0.1 Saniye Canlı Tema + Sinematik Color Grading +
 * Kültürel Mimari Motif Önizleme & Aktif Model Rota Rozeti Yardımcıları.
 *
 * Kırmızı Çizgiler:
 *  - %100 deterministik, 0 dış ağ / 0 CDN, 0 LLM.
 *  - Kesin düz 2D keskin broadcast estetiği (0deg/0px, 0 blur(), 0 3D perspective/rotateX/rotateY).
 *  - Sinematik Color Grading önizlemesi yalnızca görsel/video sahnelerine uygulanır;
 *    `motion_graphic`, `custom_html`, `brand_intro`, `brand_outro` sahneleri %100 muaf kalır.
 *  - Hiçbir yerde belirli bir kanal adı hardcode edilmez.
 */

import {
  buildCulturalMotifOverlayHtml,
  type CulturalMotifId,
  type MotionThemeId,
  resolveCulturalMotif,
  resolveMotionTheme,
} from '../../server/motionThemes';
import type { EditorSettings, TimelineScene } from '../types/editor';
import { buildProjectMediaUrl, isVideoPath, MOTION_TEMPLATE_LABELS } from './sceneMediaMeta';
import {
  isSceneExemptFromVisualMood,
  type MoodSceneLike,
  resolveEffectiveSceneMoodGrade,
  resolveVisualMoodPreset,
  type ResolvedVisualMoodGrade,
  type VisualMoodPreset,
} from './visualMood';

export interface ColorGradingLiveFilterSpec {
  preset: VisualMoodPreset;
  mediaFilterCss: string;
  tintOverlayCss: string | null;
  tintBlendMode?: 'soft-light' | 'screen' | 'lighten';
  vignetteOverlayCss: string | null;
  glowOverlayCss: string | null;
}

/**
 * `render-engine/render_v2.py` FFmpeg colorbalance / curves / eq zinciriyle görsel olarak
 * kalibre edilmiş 6 Sinematik Color Grading CSS haritası (ASLA `blur()` içermez).
 */
export const COLOR_GRADING_LIVE_FILTERS: Readonly<
  Record<VisualMoodPreset, ColorGradingLiveFilterSpec>
> = {
  neutral: {
    preset: 'neutral',
    mediaFilterCss: 'none',
    tintOverlayCss: null,
    vignetteOverlayCss: null,
    glowOverlayCss: null,
  },
  warm_amber: {
    preset: 'warm_amber',
    mediaFilterCss: 'brightness(1.03) contrast(1.08) saturate(1.16) sepia(0.24) hue-rotate(-7deg)',
    tintOverlayCss:
      'linear-gradient(180deg, rgba(242,184,82,0.18) 0%, rgba(164,96,30,0.12) 100%)',
    tintBlendMode: 'soft-light',
    vignetteOverlayCss:
      'radial-gradient(ellipse 82% 78% at 50% 50%, rgba(0,0,0,0) 48%, rgba(3,5,10,0.10) 78%, rgba(2,4,8,0.22) 100%)',
    glowOverlayCss:
      'radial-gradient(ellipse 85% 65% at 50% 18%, rgba(242,188,104,0.12) 0%, rgba(0,0,0,0) 72%)',
  },
  cinema_teal_amber: {
    preset: 'cinema_teal_amber',
    mediaFilterCss: 'brightness(1.03) contrast(1.12) saturate(1.15) hue-rotate(-4deg)',
    tintOverlayCss:
      'linear-gradient(165deg, rgba(245,180,92,0.18) 0%, rgba(18,108,132,0.22) 100%)',
    tintBlendMode: 'soft-light',
    vignetteOverlayCss:
      'radial-gradient(ellipse 82% 78% at 50% 50%, rgba(0,0,0,0) 50%, rgba(3,10,16,0.09) 78%, rgba(2,6,12,0.18) 100%)',
    glowOverlayCss: null,
  },
  editorial_matte: {
    preset: 'editorial_matte',
    mediaFilterCss: 'brightness(1.05) contrast(0.90) saturate(0.84) sepia(0.11)',
    tintOverlayCss:
      'linear-gradient(180deg, rgba(52,46,38,0.18) 0%, rgba(36,32,28,0.22) 100%)',
    tintBlendMode: 'lighten',
    vignetteOverlayCss:
      'radial-gradient(ellipse 82% 78% at 50% 50%, rgba(0,0,0,0) 50%, rgba(6,5,4,0.08) 80%, rgba(4,3,2,0.16) 100%)',
    glowOverlayCss: null,
  },
  nordic_slate: {
    preset: 'nordic_slate',
    mediaFilterCss: 'brightness(1.04) contrast(1.09) saturate(0.80) hue-rotate(8deg)',
    tintOverlayCss:
      'linear-gradient(180deg, rgba(164,202,238,0.16) 0%, rgba(74,112,152,0.18) 100%)',
    tintBlendMode: 'soft-light',
    vignetteOverlayCss:
      'radial-gradient(ellipse 84% 80% at 50% 50%, rgba(0,0,0,0) 52%, rgba(4,9,16,0.07) 80%, rgba(3,7,14,0.15) 100%)',
    glowOverlayCss: null,
  },
  cinematic_dim: {
    preset: 'cinematic_dim',
    mediaFilterCss: 'brightness(0.93) contrast(1.11) saturate(0.89)',
    tintOverlayCss:
      'radial-gradient(ellipse 80% 70% at 50% 45%, rgba(28,32,44,0.04) 0%, rgba(8,10,16,0.20) 100%)',
    tintBlendMode: 'soft-light',
    vignetteOverlayCss:
      'radial-gradient(ellipse 80% 76% at 50% 50%, rgba(0,0,0,0) 44%, rgba(3,5,10,0.22) 76%, rgba(2,4,8,0.42) 100%)',
    glowOverlayCss: null,
  },
};

export interface ResolveLiveColorGradingOptions {
  /** Per-scene optional lightingMood (`tragic_dim`, `divine_glow`, vb.) katmanını dahil et */
  includeSceneLightingMood?: boolean;
}

/**
 * Canlı Stüdyo Oynatıcısı ve Önizleme Penceresi için 0.01 saniyelik Color Grading çözümleyici.
 * Proje Color Grading seçimini daima canlı yansıtır; animasyon / `motion_graphic` / marka sahnelerini
 * `render_v2.py` ile %100 aynı WYSIWYG kuralıyla muaf tutar (`exempt: true`, `mediaFilterCss: 'none'`).
 */
export function resolveLiveColorGradingCss(
  rawProjectPreset: VisualMoodPreset | string | undefined | null,
  scene?: MoodSceneLike | null,
  options?: ResolveLiveColorGradingOptions
): ResolvedVisualMoodGrade {
  const preset = resolveVisualMoodPreset(rawProjectPreset);
  const baseMeta = resolveEffectiveSceneMoodGrade(
    preset,
    options?.includeSceneLightingMood
      ? scene
      : scene
        ? { ...scene, lightingMood: 'none' }
        : { lightingMood: 'none' }
  );

  if (isSceneExemptFromVisualMood(scene) || baseMeta.exempt) {
    return baseMeta;
  }

  const presetSpec = COLOR_GRADING_LIVE_FILTERS[preset] || COLOR_GRADING_LIVE_FILTERS.neutral;
  const includeSceneLight = options?.includeSceneLightingMood === true;

  if (!includeSceneLight || baseMeta.effectiveLightingMood === 'none') {
    const isActive =
      preset !== 'neutral' &&
      (presetSpec.mediaFilterCss !== 'none' ||
        Boolean(presetSpec.tintOverlayCss) ||
        Boolean(presetSpec.vignetteOverlayCss) ||
        Boolean(presetSpec.glowOverlayCss));

    return {
      ...baseMeta,
      exempt: false,
      visualMoodPreset: preset,
      mediaFilterCss: presetSpec.mediaFilterCss,
      tintOverlayCss: presetSpec.tintOverlayCss,
      tintBlendMode: presetSpec.tintBlendMode,
      vignetteOverlayCss: presetSpec.vignetteOverlayCss,
      glowOverlayCss: presetSpec.glowOverlayCss,
      isActive,
    };
  }

  // Merge scene-level emotional lighting mood deltas cleanly onto the live preset filter
  const sceneOnlyGrade = resolveEffectiveSceneMoodGrade('neutral', scene);
  const filterTokens: string[] = [];
  if (presetSpec.mediaFilterCss && presetSpec.mediaFilterCss !== 'none') {
    filterTokens.push(presetSpec.mediaFilterCss);
  }
  if (sceneOnlyGrade.mediaFilterCss && sceneOnlyGrade.mediaFilterCss !== 'none') {
    filterTokens.push(sceneOnlyGrade.mediaFilterCss);
  }
  const mergedFilterCss = filterTokens.length > 0 ? filterTokens.join(' ') : 'none';

  const vignetteParts = [presetSpec.vignetteOverlayCss, sceneOnlyGrade.vignetteOverlayCss].filter(
    (v): v is string => Boolean(v)
  );
  const mergedVignette = vignetteParts.length > 0 ? vignetteParts.join(', ') : null;

  const mergedGlow = sceneOnlyGrade.glowOverlayCss || presetSpec.glowOverlayCss || null;
  const mergedTint = sceneOnlyGrade.tintOverlayCss || presetSpec.tintOverlayCss || null;
  const mergedBlend = sceneOnlyGrade.tintOverlayCss
    ? sceneOnlyGrade.tintBlendMode
    : presetSpec.tintBlendMode;

  return {
    ...baseMeta,
    exempt: false,
    visualMoodPreset: preset,
    mediaFilterCss: mergedFilterCss,
    tintOverlayCss: mergedTint,
    tintBlendMode: mergedBlend,
    vignetteOverlayCss: mergedVignette,
    glowOverlayCss: mergedGlow,
    isActive:
      mergedFilterCss !== 'none' ||
      Boolean(mergedTint) ||
      Boolean(mergedVignette) ||
      Boolean(mergedGlow),
  };
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface LiveThemeMotifPreviewInput {
  themeId?: MotionThemeId | string | null;
  motifId?: CulturalMotifId | string | null;
  sceneTitle?: string | null;
  sceneEra?: string | null;
  sceneExcerpt?: string | null;
  sceneTemplateLabel?: string | null;
  sceneOrderNumber?: number | null;
}

/**
 * 0.1 saniyelik `<iframe sandbox="" srcDoc>` için saf HTML/SVG (0 CDN, 0 JS, düz 2D 0deg/0px,
 * 0 blur(), 0 perspective/rotateX/rotateY) Animasyon Teması + Kültürel Mimari Motif önizlemesi üretir.
 */
export function buildLiveThemeMotifPreviewHtml(input?: LiveThemeMotifPreviewInput): string {
  const pal = resolveMotionTheme(input?.themeId);
  const motif = resolveCulturalMotif(input?.motifId);
  const rawMotifOverlay = buildCulturalMotifOverlayHtml(motif.id, pal.id);
  // Boost subtle stroke visibility inside compact 16:9 modal preview without changing motif geometry
  const boostedMotifOverlay = rawMotifOverlay
    ? rawMotifOverlay
        .replace(/opacity:0\.20;/g, 'opacity:0.62;')
        .replace(/stroke-width="1"/g, 'stroke-width="2.1"')
    : '';

  const rawTitle = (input?.sceneTitle || '').trim() || 'Kayıp Medeniyetlerin Taş Kayıtları';
  const rawEra = (input?.sceneEra || '').trim() || 'Antik Dönem Arşivi';
  const rawExcerpt =
    (input?.sceneExcerpt || '').trim() ||
    'Tarihsel zaman çizelgesi, dönemsel renk paleti ve mimari motif katmanları tek bakışta senkronize edilir.';
  const rawTpl = (input?.sceneTemplateLabel || '').trim() || 'Tarihsel Kronik & Sahne Kartı';
  const orderBadge =
    typeof input?.sceneOrderNumber === 'number' && input.sceneOrderNumber > 0
      ? `SAHNE #${input.sceneOrderNumber}`
      : 'ÖRNEK SAHNE';

  const safeTitle = escapeHtml(rawTitle.length > 68 ? `${rawTitle.slice(0, 65)}...` : rawTitle);
  const safeEra = escapeHtml(rawEra.length > 42 ? `${rawEra.slice(0, 39)}...` : rawEra);
  const safeExcerpt = escapeHtml(
    rawExcerpt.length > 145 ? `${rawExcerpt.slice(0, 142)}...` : rawExcerpt
  );
  const safeTpl = escapeHtml(rawTpl);
  const safeThemeName = escapeHtml(pal.nameTr);
  const safeMotifName = escapeHtml(motif.nameTr);

  return `<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="UTF-8" />
<style>
  :root {
    --theme-bg: ${pal.bg};
    --theme-surface: ${pal.surface};
    --theme-accent: ${pal.accent};
    --theme-accent-2: ${pal.accent2};
    --theme-paper: ${pal.paper};
    --theme-ink: ${pal.ink};
    --theme-muted: ${pal.muted};
    --theme-glow: ${pal.glow};
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--theme-bg);
    color: var(--theme-ink);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    border-radius: 0px;
  }
  @keyframes cvRuleExpand {
    from { transform: scaleX(0.35); opacity: 0.45; }
    to { transform: scaleX(1); opacity: 1; }
  }
  @keyframes cvPanelLift {
    from { transform: translateY(8px); opacity: 0.65; }
    to { transform: translateY(0px); opacity: 1; }
  }
  .stage {
    position: relative;
    width: 100%;
    height: 100%;
    background:
      radial-gradient(ellipse 76% 62% at 78% 22%, color-mix(in srgb, var(--theme-glow) 18%, transparent), transparent 72%),
      radial-gradient(ellipse 68% 58% at 18% 82%, color-mix(in srgb, var(--theme-accent) 14%, transparent), transparent 74%),
      linear-gradient(155deg, var(--theme-bg) 0%, var(--theme-paper) 54%, var(--theme-bg) 100%);
    padding: 7.5% 6.5%;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    border-radius: 0px;
    overflow: hidden;
  }
  .grid-lines {
    position: absolute;
    inset: 0;
    pointer-events: none;
    background-image:
      linear-gradient(to right, rgba(255,255,255,0.03) 1px, transparent 1px),
      linear-gradient(to bottom, rgba(255,255,255,0.03) 1px, transparent 1px);
    background-size: 48px 48px;
    z-index: 1;
  }
  .classic-frame {
    position: absolute;
    inset: 14px;
    border: 1px solid color-mix(in srgb, var(--theme-accent) 32%, transparent);
    pointer-events: none;
    z-index: 2;
    border-radius: 0px;
  }
  .header-row {
    position: relative;
    z-index: 4;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .era-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border: 1px solid var(--theme-accent);
    background: var(--theme-surface);
    color: var(--theme-accent-2);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    border-radius: 0px;
  }
  .era-dot {
    width: 6px;
    height: 6px;
    background: var(--theme-accent);
    border-radius: 0px;
    flex-shrink: 0;
  }
  .tpl-tag {
    font-size: 10px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--theme-muted);
    letter-spacing: 0.06em;
  }
  .editorial-card {
    position: relative;
    z-index: 4;
    background: linear-gradient(135deg, var(--theme-surface) 0%, var(--theme-paper) 100%);
    border: 1px solid var(--theme-accent);
    border-left: 4px solid var(--theme-accent-2);
    padding: 16px 20px;
    border-radius: 0px;
    animation: cvPanelLift 0.45s ease-out both;
  }
  .kicker {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--theme-accent);
    margin-bottom: 6px;
  }
  .title {
    font-size: 19px;
    line-height: 1.22;
    font-weight: 700;
    color: var(--theme-ink);
    margin-bottom: 8px;
  }
  .accent-rule {
    height: 2px;
    width: 92px;
    background: linear-gradient(90deg, var(--theme-accent-2), var(--theme-accent), transparent);
    margin-bottom: 9px;
    transform-origin: left center;
    animation: cvRuleExpand 0.55s ease-out both;
  }
  .excerpt {
    font-size: 12px;
    line-height: 1.48;
    color: var(--theme-muted);
  }
  .footer-bar {
    position: relative;
    z-index: 4;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-top: 8px;
    border-top: 1px solid color-mix(in srgb, var(--theme-accent) 42%, transparent);
    font-size: 10px;
    color: var(--theme-muted);
  }
  .palette-chips {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .swatch {
    width: 11px;
    height: 11px;
    border: 1px solid rgba(255,255,255,0.28);
    border-radius: 0px;
  }
</style>
</head>
<body>
  <div class="stage" data-theme-id="${escapeHtml(pal.id)}" data-motif-id="${escapeHtml(motif.id)}">
    <div class="grid-lines"></div>
    ${motif.id === 'classic' ? '<div class="classic-frame"></div>' : boostedMotifOverlay}
    <div class="header-row">
      <div class="era-pill"><span class="era-dot"></span><span>${safeEra}</span></div>
      <div class="tpl-tag">${escapeHtml(orderBadge)} · ${safeTpl}</div>
    </div>
    <div class="editorial-card">
      <div class="kicker">${safeThemeName}</div>
      <h1 class="title">${safeTitle}</h1>
      <div class="accent-rule"></div>
      <p class="excerpt">${safeExcerpt}</p>
    </div>
    <div class="footer-bar">
      <span>Motif: <strong style="color:var(--theme-accent-2);">${safeMotifName}</strong></span>
      <span class="palette-chips">
        <span class="swatch" style="background:${pal.bg}"></span>
        <span class="swatch" style="background:${pal.surface}"></span>
        <span class="swatch" style="background:${pal.accent}"></span>
        <span class="swatch" style="background:${pal.accent2}"></span>
        <span class="swatch" style="background:${pal.ink}"></span>
      </span>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Aktif projede henüz görsel sahne yoksa Sinematik Color Grading farkını net kanıtlayan
 * yüksek kontrastlı 16:9 dahili SVG test karesi (0 dış ağ / %100 çevrimdışı).
 */
export function buildFallbackGradingSceneSvgDataUri(): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1E3348"/>
      <stop offset="48%" stop-color="#4A6B82"/>
      <stop offset="82%" stop-color="#D49A62"/>
      <stop offset="100%" stop-color="#E8BC84"/>
    </linearGradient>
    <radialGradient id="sun" cx="68%" cy="38%" r="44%">
      <stop offset="0%" stop-color="#FFF2D6" stop-opacity="0.95"/>
      <stop offset="35%" stop-color="#F2B86A" stop-opacity="0.45"/>
      <stop offset="100%" stop-color="#F2B86A" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="stone" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#8C6E52"/>
      <stop offset="55%" stop-color="#5A4535"/>
      <stop offset="100%" stop-color="#221B18"/>
    </linearGradient>
    <linearGradient id="shadowFloor" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#2D2522"/>
      <stop offset="100%" stop-color="#0D1017"/>
    </linearGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#sky)"/>
  <rect width="1280" height="720" fill="url(#sun)"/>
  <path d="M0 470 L180 410 L360 445 L580 390 L790 438 L1040 385 L1280 430 L1280 720 L0 720 Z" fill="#2A3442" opacity="0.72"/>
  <rect x="0" y="510" width="1280" height="210" fill="url(#shadowFloor)"/>
  <g>
    <rect x="210" y="270" width="76" height="270" fill="url(#stone)"/>
    <rect x="330" y="240" width="84" height="300" fill="url(#stone)"/>
    <rect x="460" y="210" width="92" height="330" fill="url(#stone)"/>
    <rect x="190" y="250" width="386" height="28" fill="#A68566"/>
    <rect x="180" y="226" width="406" height="22" fill="#C4A27C"/>
    <rect x="460" y="210" width="14" height="330" fill="#DFC29D" opacity="0.55"/>
    <rect x="330" y="240" width="11" height="300" fill="#DFC29D" opacity="0.45"/>
    <circle cx="885" cy="395" r="76" fill="#C99B6B"/>
    <path d="M845 385 Q885 335 925 385 Q905 420 885 426 Q865 420 845 385 Z" fill="#E3BC93"/>
    <path d="M785 565 C792 475 835 450 885 450 C935 450 978 475 985 565 Z" fill="#243B4E"/>
    <path d="M840 452 L885 545 L930 452 Z" fill="#B8763E"/>
  </g>
  <rect x="48" y="48" width="1184" height="624" fill="none" stroke="#F5E6CC" stroke-opacity="0.22" stroke-width="1.5"/>
</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export interface ThemeLookSampleScenesResult {
  motionSample: {
    sceneId: string;
    orderNumber: number;
    title: string;
    era: string;
    excerpt: string;
    templateLabel: string;
  } | null;
  gradingSample: {
    sceneId: string;
    orderNumber: number;
    title: string;
    imageUrl: string;
    scene: TimelineScene;
  } | null;
}

/**
 * Aktif projedeki gerçek bir `motion_graphic` sahnesini ve gerçek bir görsel sahnesini seçer.
 */
export function pickThemeLookSampleScenes(
  scenes: ReadonlyArray<TimelineScene> | undefined | null,
  projectSlug: string,
  mediaCacheBust?: number
): ThemeLookSampleScenesResult {
  const list = Array.isArray(scenes) ? scenes : [];

  let motionSample: ThemeLookSampleScenesResult['motionSample'] = null;
  for (const sc of list) {
    if (!sc) continue;
    const isMotion = sc.mediaType === 'motion_graphic' || sc.mediaType === 'custom_html';
    if (!isMotion) continue;
    const md = (sc.motionSpec?.data || {}) as Record<string, unknown>;
    const rawTpl = String(sc.motionSpec?.template || 'custom_html').trim();
    const tplLabel = MOTION_TEMPLATE_LABELS[rawTpl] || rawTpl;
    motionSample = {
      sceneId: sc.id,
      orderNumber: sc.orderNumber,
      title: String(sc.cleanTitle || md.title || `Sahne ${sc.orderNumber}`).trim(),
      era: String(sc.era || md.era || md.period || md.subtitle || 'Tarihsel Belgesel').trim(),
      excerpt: String(
        sc.matchedExcerpt || sc.transcriptSnippet || md.description || md.caption || sc.cleanTitle || ''
      ).trim(),
      templateLabel: tplLabel,
    };
    break;
  }

  let gradingSample: ThemeLookSampleScenesResult['gradingSample'] = null;
  if (projectSlug && projectSlug.trim()) {
    for (const sc of list) {
      if (!sc || isSceneExemptFromVisualMood(sc)) continue;
      const candidatePath = [sc.imagePath, sc.filename]
        .map((p) => String(p || '').trim())
        .find((p) => p.startsWith('media/') && !isVideoPath(p));
      if (!candidatePath) continue;
      const baseUrl = buildProjectMediaUrl(projectSlug.trim(), candidatePath);
      if (!baseUrl) continue;
      const url =
        typeof mediaCacheBust === 'number' && mediaCacheBust > 0
          ? `${baseUrl}?v=${mediaCacheBust}`
          : baseUrl;
      gradingSample = {
        sceneId: sc.id,
        orderNumber: sc.orderNumber,
        title: sc.cleanTitle || `Sahne ${sc.orderNumber}`,
        imageUrl: url,
        scene: sc,
      };
      break;
    }
  }

  return { motionSample, gradingSample };
}

function formatCompactLlmStep(step: string): string {
  const lower = step.trim().toLowerCase();
  if (lower === 'gemini-4-helium') return 'Helium';
  if (lower === 'gemini-4-hydrogen') return 'Hydrogen';
  if (lower === 'gemini-3.8-flash') return 'Flash 3.8';
  if (lower.startsWith('colab')) return 'Colab';
  return step.trim();
}

/**
 * Üst bar & araç çubuğu için senkronize Aktif Model Rota Rozeti (`v5.2.19`).
 * - `allowFlashFallback !== false` (varsayılan):
 *   `gemini-4-helium → gemini-4-hydrogen → gemini-3.8-flash → Colab (qwen4:latest)`
 *   (birincil `gemini-4-hydrogen` ise `gemini-4-hydrogen → gemini-4-helium → gemini-3.8-flash → Colab (...)`)
 * - `allowFlashFallback === false`:
 *   `gemini-4-helium → gemini-4-hydrogen → Colab (qwen4:latest)`
 * - `options.compact === true`:
 *   `⚡ Helium → Hydrogen → Flash 3.8 → Colab` (Flash kapalıysa `⚡ Helium → Hydrogen → Colab`)
 * - ASLA `flash-lite` döndürmez!
 */
export function formatActiveLlmRouteBadge(
  settings?: Partial<EditorSettings>,
  options?: { compact?: boolean }
): string {
  const compact = options?.compact === true;
  const provider = settings?.llmProvider || 'gemini';
  const customModel = (settings?.customLlmModel || '').trim();
  const customUrl = (settings?.customLlmBaseUrl || '').trim();
  const rawGeminiModel = (settings?.alignmentModel || 'gemini-4-helium').trim() || 'gemini-4-helium';
  const geminiModel = /flash-lite/i.test(rawGeminiModel) ? 'gemini-4-helium' : rawGeminiModel;
  const allowFlashFallback = settings?.allowFlashFallback !== false;

  if (provider === 'custom_openai') {
    if (compact) return customModel ? `⚡ Colab` : customUrl ? '⚡ Colab' : '⚡ Colab';
    if (customModel) return `Colab · ${customModel}`;
    return customUrl ? 'Colab · Özel Sunucu' : 'Colab (Ayarlanmadı)';
  }
  if (provider === 'custom_with_gemini_fallback') {
    if (compact) {
      return customModel && customUrl
        ? `⚡ Colab → ${formatCompactLlmStep(geminiModel)}`
        : `⚡ ${formatCompactLlmStep(geminiModel)} → Colab`;
    }
    if (customModel && customUrl) return `Colab · ${customModel} (+Gemini)`;
    return `${geminiModel} (Colab Yedekli)`;
  }

  const routeSteps: string[] = [];
  const pushUnique = (model: string) => {
    if (!model || routeSteps.includes(model)) return;
    routeSteps.push(model);
  };

  if (!allowFlashFallback && /flash/i.test(geminiModel)) {
    pushUnique('gemini-4-helium');
  } else {
    pushUnique(geminiModel);
  }
  pushUnique('gemini-4-helium');
  pushUnique('gemini-4-hydrogen');
  if (allowFlashFallback) {
    pushUnique('gemini-3.8-flash');
  }

  if (provider === 'gemini_with_custom_fallback') {
    const colabTarget = customModel ? `Colab (${customModel})` : 'Colab';
    routeSteps.push(colabTarget);
  }

  if (compact) {
    return `⚡ ${routeSteps.map(formatCompactLlmStep).join(' → ')}`;
  }

  return routeSteps.join(' → ');
}
