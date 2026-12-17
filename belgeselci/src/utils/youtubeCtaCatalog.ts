import type {
  YoutubeCtaAnchor,
  YoutubeCtaPlacement,
  YoutubeCtaVariantId,
} from '../types/editor';

export interface YoutubeCtaVariantMeta {
  id: YoutubeCtaVariantId;
  label: string;
  shortLabel: string;
  badge: string;
  defaultTitle: string;
  defaultSubtitle: string;
  defaultAnchor: YoutubeCtaAnchor;
  defaultDurationSec: number;
  accentHex: string;
  supportsEditableQuestion?: boolean;
}

export interface YoutubeCtaAnchorMeta {
  id: YoutubeCtaAnchor;
  label: string;
  shortLabel: string;
  xPercent: number;
  yPercent: number;
}

export const YOUTUBE_CTA_MIN_DURATION_SEC = 3;
export const YOUTUBE_CTA_MAX_DURATION_SEC = 15;
export const YOUTUBE_CTA_DEFAULT_DURATION_SEC = 6;
export const YOUTUBE_CTA_MIN_CUSTOM_PERCENT = 8;
export const YOUTUBE_CTA_MAX_CUSTOM_PERCENT = 92;
export const YOUTUBE_CTA_MIN_SCALE = 0.75;
export const YOUTUBE_CTA_MAX_SCALE = 1.25;
export const YOUTUBE_CTA_DEFAULT_SCALE = 1.0;

export const YOUTUBE_CTA_VARIANTS: readonly YoutubeCtaVariantMeta[] = [
  {
    id: 'subscribe_bell',
    label: '🔔 Abone Ol & Bildirim (Zarif Hap)',
    shortLabel: 'Abone Ol & Zil',
    badge: 'ABONE OL',
    defaultTitle: 'Sümer Kronikleri',
    defaultSubtitle: 'Abone Ol & Zili Aç',
    defaultAnchor: 'bottom_right',
    defaultDurationSec: 6,
    accentHex: '#dc2626',
  },
  {
    id: 'like_support',
    label: '👍 Beğen & Destek Ol (Minimal Kart)',
    shortLabel: 'Beğen & Destek',
    badge: 'BEĞEN',
    defaultTitle: 'Belgeseli Beğendiyseniz Destek Olun',
    defaultSubtitle: 'Beğenerek yeni araştırmalara güç verin',
    defaultAnchor: 'bottom_left',
    defaultDurationSec: 6,
    accentHex: '#d97706',
  },
  {
    id: 'comment_question',
    label: '💬 Yorum / Merak Sorusu (Etkileşim Kartı)',
    shortLabel: 'Yorum Sorusu',
    badge: 'YORUM',
    defaultTitle: 'Sizce bu gizemin ardında ne var?',
    defaultSubtitle: 'Düşüncenizi yorumlarda paylaşın.',
    defaultAnchor: 'bottom_center',
    defaultDurationSec: 7,
    accentHex: '#2563eb',
    supportsEditableQuestion: true,
  },
  {
    id: 'triple_engage',
    label: '✨ Abone Ol + Beğen + Zil (Üçlü Bar)',
    shortLabel: 'Üçlü Bar',
    badge: 'DESTEK',
    defaultTitle: 'Sümer Kronikleri',
    defaultSubtitle: 'Beğen · Abone Ol · Bildirimleri Aç',
    defaultAnchor: 'bottom_center',
    defaultDurationSec: 6.5,
    accentHex: '#dc2626',
  },
  {
    id: 'archive_series',
    label: '📺 Seri & Yeni Bölümler (Belgesel Şeridi)',
    shortLabel: 'Belgesel Şeridi',
    badge: 'YENİ BÖLÜM',
    defaultTitle: 'Yeni Belgeselleri Kaçırmamak İçin Abone Olun',
    defaultSubtitle: 'Arşivden yeni keşifler her hafta yayında',
    defaultAnchor: 'top_right',
    defaultDurationSec: 6.5,
    accentHex: '#b45309',
  },
  {
    id: 'minimal_badge',
    label: '🏛️ Minimal Kanal Rozeti (Şeffaf Cam)',
    shortLabel: 'Minimal Rozet',
    badge: 'KANAL',
    defaultTitle: 'Sümer Kronikleri',
    defaultSubtitle: 'Abone Ol',
    defaultAnchor: 'top_left',
    defaultDurationSec: 5.5,
    accentHex: '#f59e0b',
  },
] as const;

export const YOUTUBE_CTA_VARIANT_IDS: readonly YoutubeCtaVariantId[] = YOUTUBE_CTA_VARIANTS.map(
  (item) => item.id,
);

export const YOUTUBE_CTA_GRID_ANCHORS: readonly YoutubeCtaAnchorMeta[] = [
  { id: 'top_left', label: 'Sol Üst', shortLabel: 'Sol Üst', xPercent: 16, yPercent: 12 },
  { id: 'top_center', label: 'Üst Orta', shortLabel: 'Üst Orta', xPercent: 50, yPercent: 12 },
  { id: 'top_right', label: 'Sağ Üst', shortLabel: 'Sağ Üst', xPercent: 84, yPercent: 12 },
  { id: 'middle_left', label: 'Sol Orta', shortLabel: 'Sol Orta', xPercent: 16, yPercent: 50 },
  { id: 'center', label: 'Orta', shortLabel: 'Orta', xPercent: 50, yPercent: 50 },
  { id: 'middle_right', label: 'Sağ Orta', shortLabel: 'Sağ Orta', xPercent: 84, yPercent: 50 },
  { id: 'bottom_left', label: 'Sol Alt', shortLabel: 'Sol Alt', xPercent: 16, yPercent: 86 },
  { id: 'bottom_center', label: 'Alt Orta', shortLabel: 'Alt Orta', xPercent: 50, yPercent: 86 },
  { id: 'bottom_right', label: 'Sağ Alt', shortLabel: 'Sağ Alt', xPercent: 84, yPercent: 86 },
] as const;

export const YOUTUBE_CTA_ANCHOR_IDS: readonly YoutubeCtaAnchor[] = [
  ...YOUTUBE_CTA_GRID_ANCHORS.map((item) => item.id),
  'custom',
];

export function isValidYoutubeCtaVariantId(value: unknown): value is YoutubeCtaVariantId {
  return typeof value === 'string' && (YOUTUBE_CTA_VARIANT_IDS as readonly string[]).includes(value);
}

export function isValidYoutubeCtaAnchor(value: unknown): value is YoutubeCtaAnchor {
  return typeof value === 'string' && (YOUTUBE_CTA_ANCHOR_IDS as readonly string[]).includes(value);
}

export function getYoutubeCtaVariantMeta(variantId: YoutubeCtaVariantId | string | undefined): YoutubeCtaVariantMeta {
  if (variantId && isValidYoutubeCtaVariantId(variantId)) {
    const found = YOUTUBE_CTA_VARIANTS.find((item) => item.id === variantId);
    if (found) return found;
  }
  return YOUTUBE_CTA_VARIANTS[0];
}

export function getYoutubeCtaAnchorLabel(anchor: YoutubeCtaAnchor | string | undefined): string {
  if (anchor === 'custom') return '🎯 Özel Koordinat';
  const found = YOUTUBE_CTA_GRID_ANCHORS.find((item) => item.id === anchor);
  return found ? found.label : 'Sağ Alt';
}

export function clampCtaDurationSec(value: unknown, fallback = YOUTUBE_CTA_DEFAULT_DURATION_SEC): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Number(
    Math.min(YOUTUBE_CTA_MAX_DURATION_SEC, Math.max(YOUTUBE_CTA_MIN_DURATION_SEC, num)).toFixed(2),
  );
}

export function clampCtaCustomPercent(value: unknown, fallback = 50): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Number(
    Math.min(YOUTUBE_CTA_MAX_CUSTOM_PERCENT, Math.max(YOUTUBE_CTA_MIN_CUSTOM_PERCENT, num)).toFixed(1),
  );
}

export function clampCtaScale(value: unknown, fallback = YOUTUBE_CTA_DEFAULT_SCALE): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Number(Math.min(YOUTUBE_CTA_MAX_SCALE, Math.max(YOUTUBE_CTA_MIN_SCALE, num)).toFixed(2));
}

export function clampCtaStartSec(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return Math.max(0, fallback);
  return Number(num.toFixed(2));
}

export function formatCtaTimecode(sec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function parseCtaTimecodeToSeconds(raw: string): number | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) && val >= 0 ? Number(val.toFixed(2)) : null;
  }
  const parts = trimmed.split(':').map((p) => p.trim());
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s) && m >= 0 && s >= 0 && s < 60) {
      return Number((m * 60 + s).toFixed(2));
    }
  }
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (
      Number.isFinite(h) &&
      Number.isFinite(m) &&
      Number.isFinite(s) &&
      h >= 0 &&
      m >= 0 &&
      m < 60 &&
      s >= 0 &&
      s < 60
    ) {
      return Number((h * 3600 + m * 60 + s).toFixed(2));
    }
  }
  return null;
}

export function normalizeYoutubeCtaPlacement(
  raw: unknown,
  fallbackIndex = 0,
): YoutubeCtaPlacement | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const variantId: YoutubeCtaVariantId = isValidYoutubeCtaVariantId(obj.variantId)
    ? obj.variantId
    : 'subscribe_bell';
  const variantMeta = getYoutubeCtaVariantMeta(variantId);
  const anchor: YoutubeCtaAnchor = isValidYoutubeCtaAnchor(obj.anchor)
    ? obj.anchor
    : variantMeta.defaultAnchor;
  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0
      ? obj.id.trim()
      : `cta_${Date.now()}_${fallbackIndex + 1}`;
  const label =
    typeof obj.label === 'string' && obj.label.trim().length > 0
      ? obj.label.trim().slice(0, 80)
      : undefined;
  const customTitle =
    typeof obj.customTitle === 'string' && obj.customTitle.trim().length > 0
      ? obj.customTitle.trim().slice(0, 120)
      : undefined;
  const customSubtitle =
    typeof obj.customSubtitle === 'string' && obj.customSubtitle.trim().length > 0
      ? obj.customSubtitle.trim().slice(0, 140)
      : undefined;

  const normalized: YoutubeCtaPlacement = {
    id,
    variantId,
    startSec: clampCtaStartSec(obj.startSec, 0),
    durationSec: clampCtaDurationSec(obj.durationSec, variantMeta.defaultDurationSec),
    anchor,
    scale: clampCtaScale(obj.scale, YOUTUBE_CTA_DEFAULT_SCALE),
    playClickSfx: obj.playClickSfx === false ? false : true,
  };

  if (label) normalized.label = label;
  if (customTitle) normalized.customTitle = customTitle;
  if (customSubtitle) normalized.customSubtitle = customSubtitle;
  if (anchor === 'custom') {
    normalized.customXPercent = clampCtaCustomPercent(obj.customXPercent, 80);
    normalized.customYPercent = clampCtaCustomPercent(obj.customYPercent, 84);
  }
  return normalized;
}

export function normalizeYoutubeCtaPlacements(raw: unknown): YoutubeCtaPlacement[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: YoutubeCtaPlacement[] = [];
  raw.forEach((item, idx) => {
    const normalized = normalizeYoutubeCtaPlacement(item, idx);
    if (!normalized) return;
    let uniqueId = normalized.id;
    let suffix = 2;
    while (seen.has(uniqueId)) {
      uniqueId = `${normalized.id}_${suffix++}`;
    }
    seen.add(uniqueId);
    out.push({ ...normalized, id: uniqueId });
  });
  return out.sort((a, b) => a.startSec - b.startSec);
}

export function createDefaultYoutubeCtaPlacement(
  startSec: number,
  variantId: YoutubeCtaVariantId = 'subscribe_bell',
): YoutubeCtaPlacement {
  const meta = getYoutubeCtaVariantMeta(variantId);
  return {
    id: `cta_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    variantId: meta.id,
    startSec: clampCtaStartSec(startSec, 0),
    durationSec: meta.defaultDurationSec,
    anchor: meta.defaultAnchor,
    scale: YOUTUBE_CTA_DEFAULT_SCALE,
    playClickSfx: true,
  };
}

export function getActiveYoutubeCtaPlacementsAtTime(
  placements: readonly YoutubeCtaPlacement[] | null | undefined,
  currentSec: number,
): YoutubeCtaPlacement[] {
  if (!Array.isArray(placements) || placements.length === 0) return [];
  const t = Number.isFinite(currentSec) ? currentSec : 0;
  return placements.filter((item) => {
    const start = clampCtaStartSec(item.startSec, 0);
    const dur = clampCtaDurationSec(item.durationSec, YOUTUBE_CTA_DEFAULT_DURATION_SEC);
    return t >= start && t <= start + dur;
  });
}

export interface YoutubeCtaPreviewPositionStyle {
  left?: string;
  right?: string;
  top?: string;
  bottom?: string;
  transform: string;
  transformOrigin: string;
}

/**
 * Broadcast-safe 16:9 CSS placement matching render_v2.resolve_youtube_cta_overlay_coords
 * (48px safe margin on 1920x1080 ≈ 2.5% horizontal, 4.44% vertical).
 */
export function resolveYoutubeCtaPreviewPosition(
  placement: Pick<YoutubeCtaPlacement, 'anchor' | 'customXPercent' | 'customYPercent' | 'scale'>,
): YoutubeCtaPreviewPositionStyle {
  const safeScale = clampCtaScale(placement.scale, 1.0);
  const marginX = '3.2%';
  const marginY = '4.8%';

  if (placement.anchor === 'custom') {
    const xPct = clampCtaCustomPercent(placement.customXPercent, 80);
    const yPct = clampCtaCustomPercent(placement.customYPercent, 84);
    return {
      left: `${xPct}%`,
      top: `${yPct}%`,
      transform: `translate(-50%, -50%) scale(${safeScale})`,
      transformOrigin: 'center center',
    };
  }

  switch (placement.anchor) {
    case 'top_left':
      return { left: marginX, top: marginY, transform: `scale(${safeScale})`, transformOrigin: 'top left' };
    case 'top_center':
      return {
        left: '50%',
        top: marginY,
        transform: `translateX(-50%) scale(${safeScale})`,
        transformOrigin: 'top center',
      };
    case 'top_right':
      return { right: marginX, top: marginY, transform: `scale(${safeScale})`, transformOrigin: 'top right' };
    case 'middle_left':
      return {
        left: marginX,
        top: '50%',
        transform: `translateY(-50%) scale(${safeScale})`,
        transformOrigin: 'center left',
      };
    case 'center':
      return {
        left: '50%',
        top: '50%',
        transform: `translate(-50%, -50%) scale(${safeScale})`,
        transformOrigin: 'center center',
      };
    case 'middle_right':
      return {
        right: marginX,
        top: '50%',
        transform: `translateY(-50%) scale(${safeScale})`,
        transformOrigin: 'center right',
      };
    case 'bottom_left':
      return { left: marginX, bottom: marginY, transform: `scale(${safeScale})`, transformOrigin: 'bottom left' };
    case 'bottom_center':
      return {
        left: '50%',
        bottom: marginY,
        transform: `translateX(-50%) scale(${safeScale})`,
        transformOrigin: 'bottom center',
      };
    case 'bottom_right':
    default:
      return { right: marginX, bottom: marginY, transform: `scale(${safeScale})`, transformOrigin: 'bottom right' };
  }
}
