import type {
  YoutubeCtaAnchor,
  YoutubeCtaPlacement,
  YoutubeCtaVariantId,
} from '../types/editor';

export interface YoutubeCtaVariantMeta {
  id: YoutubeCtaVariantId;
  label: string;
  shortLabel: string;
  description: string;
  defaultAnchor: YoutubeCtaAnchor;
  defaultDurationSec: number;
  defaultScale: number;
  defaultTitle: string;
  defaultSubtitle: string;
  accentHex: string;
}

export const YOUTUBE_CTA_VARIANTS: readonly YoutubeCtaVariantMeta[] = [
  {
    id: 'subscribe_bell',
    label: '🔔 Abone Ol + Zil (Kırmızı-Beyaz Hareketli)',
    shortLabel: 'Abone + Zil',
    description:
      'İmleçli kırmızı-beyaz Abone Ol tıklaması ve dalgalanan bildirim zili animasyonu.',
    defaultAnchor: 'bottom_right',
    defaultDurationSec: 6.0,
    defaultScale: 1.0,
    defaultTitle: 'Belgesel Kanalı',
    defaultSubtitle: 'Yeni belgeseller için abone olun',
    accentHex: '#FF0033',
  },
  {
    id: 'like_support',
    label: '👍 Beğeni & Destek Kartı',
    shortLabel: 'Beğeni Desteği',
    description:
      'İmleçle tıklanan, beyazdan YouTube kırmızısına dönen zarif beğeni ve destek kartı.',
    defaultAnchor: 'bottom_left',
    defaultDurationSec: 5.5,
    defaultScale: 1.0,
    defaultTitle: 'Bu Belgeseli Beğendiniz mi?',
    defaultSubtitle: 'Beğenerek daha fazla kişiye ulaşmasına destek olun',
    accentHex: '#FF0033',
  },
  {
    id: 'comment_question',
    label: '💬 Yorumlarda Buluşalım (Soru Kartı)',
    shortLabel: 'Yorum Sorusu',
    description:
      'İzleyiciyi tartışmaya çağıran kırmızı-beyaz vurgulu hareketli soru ve yorum kartı.',
    defaultAnchor: 'bottom_center',
    defaultDurationSec: 7.0,
    defaultScale: 1.0,
    defaultTitle: 'Sizce bu olayın asıl sebebi neydi?',
    defaultSubtitle: 'Düşüncelerinizi aşağıda yorumlarda paylaşın',
    accentHex: '#FF0033',
  },
  {
    id: 'triple_engage',
    label: '✨ Üçlü Etkileşim (Beğen + Abone + Zil)',
    shortLabel: 'Üçlü Etkileşim',
    description:
      'İmlecin sırayla Beğen, Abone Ol ve Zil butonlarına tıkladığı tam kırmızı-beyaz bar.',
    defaultAnchor: 'bottom_center',
    defaultDurationSec: 6.5,
    defaultScale: 1.0,
    defaultTitle: 'Belgesel Kanalı',
    defaultSubtitle: 'Beğen · Abone Ol · Bildirimleri Aç',
    accentHex: '#FF0033',
  },
  {
    id: 'archive_series',
    label: '📺 Belgesel Serisi / Arşiv Kartı',
    shortLabel: 'Seri Kartı',
    description:
      'Bölüm arası veya uzun anlatım için hareketli kırmızı-beyaz seri takip ve zil kartı.',
    defaultAnchor: 'bottom_left',
    defaultDurationSec: 6.0,
    defaultScale: 1.0,
    defaultTitle: 'Belgesel Serisinin Devamını Kaçırmayın',
    defaultSubtitle: 'Yeni bölümler için abone olun ve bildirimleri açın',
    accentHex: '#FF0033',
  },
  {
    id: 'minimal_badge',
    label: '🏛️ Minimal Köşe Kanal Rozeti',
    shortLabel: 'Minimal Rozet',
    description:
      'Sahneleri kapatmayan, tek tıklamalı kırmızı-beyaz kompakt kanal takip rozeti.',
    defaultAnchor: 'top_right',
    defaultDurationSec: 5.0,
    defaultScale: 0.9,
    defaultTitle: 'Belgesel Kanalı',
    defaultSubtitle: 'ABONE OL',
    accentHex: '#FF0033',
  },
  {
    id: 'subscribe_like_pair',
    label: '❤️ Abone Ol + Beğen (Kırmızı-Beyaz İkili)',
    shortLabel: 'Abone + Beğen',
    description:
      'İmlecin önce Abone Ol, ardından Beğen butonuna bastığı yüksek kontrastlı ikili bar.',
    defaultAnchor: 'bottom_right',
    defaultDurationSec: 6.0,
    defaultScale: 1.0,
    defaultTitle: 'Belgesel Kanalı',
    defaultSubtitle: 'Destek olmak için Abone Ol ve Beğen',
    accentHex: '#FF0033',
  },
  {
    id: 'like_comment_pair',
    label: '💬 Beğen + Yorum Yap (İkili Etkileşim)',
    shortLabel: 'Beğen + Yorum',
    description:
      'Anlatım ortasında izleyiciyi beğeni ve yoruma davet eden hareketli ikili kart.',
    defaultAnchor: 'bottom_left',
    defaultDurationSec: 6.0,
    defaultScale: 1.0,
    defaultTitle: 'Videoyu Beğenip Yorumunuzu Yazın',
    defaultSubtitle: 'Görüşleriniz bir sonraki belgesele yön verir',
    accentHex: '#FF0033',
  },
  {
    id: 'hype_subscribe_bar',
    label: '🔥 Hype + Abone Ol + Beğen (Algoritma Barı)',
    shortLabel: 'Hype + Abone',
    description:
      'YouTube Hype parıltısı, Abone Ol ve Beğen tıklamalarını birleştiren algoritma barı.',
    defaultAnchor: 'bottom_center',
    defaultDurationSec: 6.5,
    defaultScale: 1.0,
    defaultTitle: 'Belgesel Kanalı',
    defaultSubtitle: 'Hype · Abone Ol · Beğen',
    accentHex: '#FF0033',
  },
  {
    id: 'share_save_card',
    label: '🔖 Paylaş & Kaydet (Arşiv Kartı)',
    shortLabel: 'Paylaş & Kaydet',
    description:
      'İzleyiciye belgeseli arşivlemesi ve paylaşması için kırmızı-beyaz hareketli kart.',
    defaultAnchor: 'bottom_right',
    defaultDurationSec: 6.0,
    defaultScale: 1.0,
    defaultTitle: 'Bu Belgeseli Kaydet ve Paylaş',
    defaultSubtitle: 'Sonra tekrar izlemek ve sevdiklerinize göndermek için',
    accentHex: '#FF0033',
  },
] as const;

export const YOUTUBE_CTA_VARIANT_IDS: ReadonlySet<YoutubeCtaVariantId> = new Set(
  YOUTUBE_CTA_VARIANTS.map((v) => v.id)
);

export const YOUTUBE_CTA_GRID_ANCHORS: readonly {
  anchor: Exclude<YoutubeCtaAnchor, 'custom'>;
  label: string;
  shortLabel: string;
  row: 0 | 1 | 2;
  col: 0 | 1 | 2;
}[] = [
  { anchor: 'top_left', label: 'Sol Üst', shortLabel: '↖ Sol Üst', row: 0, col: 0 },
  { anchor: 'top_center', label: 'Orta Üst', shortLabel: '↑ Orta Üst', row: 0, col: 1 },
  { anchor: 'top_right', label: 'Sağ Üst', shortLabel: '↗ Sağ Üst', row: 0, col: 2 },
  { anchor: 'middle_left', label: 'Sol Orta', shortLabel: '← Sol Orta', row: 1, col: 0 },
  { anchor: 'center', label: 'Tam Orta', shortLabel: '◎ Merkez', row: 1, col: 1 },
  { anchor: 'middle_right', label: 'Sağ Orta', shortLabel: '→ Sağ Orta', row: 1, col: 2 },
  { anchor: 'bottom_left', label: 'Sol Alt', shortLabel: '↙ Sol Alt', row: 2, col: 0 },
  { anchor: 'bottom_center', label: 'Orta Alt', shortLabel: '↓ Orta Alt', row: 2, col: 1 },
  { anchor: 'bottom_right', label: 'Sağ Alt', shortLabel: '↘ Sağ Alt', row: 2, col: 2 },
] as const;

export const YOUTUBE_CTA_ANCHOR_SET: ReadonlySet<YoutubeCtaAnchor> = new Set<YoutubeCtaAnchor>([
  'top_left',
  'top_center',
  'top_right',
  'middle_left',
  'center',
  'middle_right',
  'bottom_left',
  'bottom_center',
  'bottom_right',
  'custom',
]);

export const YOUTUBE_CTA_MIN_DURATION_SEC = 3.0;
export const YOUTUBE_CTA_MAX_DURATION_SEC = 15.0;
export const YOUTUBE_CTA_MIN_SCALE = 0.75;
export const YOUTUBE_CTA_MAX_SCALE = 1.25;
export const YOUTUBE_CTA_MIN_CUSTOM_PERCENT = 8;
export const YOUTUBE_CTA_MAX_CUSTOM_PERCENT = 92;

export function getYoutubeCtaVariantMeta(variantId?: string | null): YoutubeCtaVariantMeta {
  const key = String(variantId || '').trim().toLowerCase();
  const found = YOUTUBE_CTA_VARIANTS.find((v) => v.id === key);
  return found ?? YOUTUBE_CTA_VARIANTS[0];
}

export function getYoutubeCtaAnchorLabel(anchor?: string | null): string {
  if (anchor === 'custom') return 'Özel Konum (X/Y %)';
  const found = YOUTUBE_CTA_GRID_ANCHORS.find((a) => a.anchor === anchor);
  return found?.label ?? 'Sağ Alt';
}

/**
 * v5.2.6: Generic placeholder channel names that should automatically inherit
 * the active project's real channel brand name (`projectBrandStore.ts`).
 */
export const GENERIC_CTA_CHANNEL_PLACEHOLDERS: ReadonlySet<string> = new Set([
  'belgesel kanali',
  'belgesel studyosu',
  'belgesel studyosu v2',
  'kanal adi',
  'youtube kanali',
  'kanal',
  'kanalim',
  'belgesel',
  'channel name',
  'documentary channel',
  'youtube channel',
  'your channel',
]);

export const CHANNEL_BRANDED_CTA_VARIANTS: ReadonlySet<YoutubeCtaVariantId> = new Set([
  'subscribe_bell',
  'triple_engage',
  'minimal_badge',
  'subscribe_like_pair',
  'hype_subscribe_bar',
]);

function normalizePlaceholderKey(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

export function isGenericCtaChannelPlaceholder(value?: string | null): boolean {
  const raw = String(value || '').trim();
  if (!raw) return false;
  return GENERIC_CTA_CHANNEL_PLACEHOLDERS.has(normalizePlaceholderKey(raw));
}

/**
 * v5.2.20: Single-source-of-truth channel name validator.
 * Rejects empty strings, generic placeholders, and broken 1-character fragments (e.g. "S").
 */
export function isValidRealCtaChannelName(value?: string | null): boolean {
  const clean = String(value || '').trim();
  if (clean.length < 2) return false;
  return !isGenericCtaChannelPlaceholder(clean);
}

export function isChannelBrandedCtaVariant(variantId?: string | null): boolean {
  const meta = getYoutubeCtaVariantMeta(variantId);
  return CHANNEL_BRANDED_CTA_VARIANTS.has(meta.id);
}

/**
 * Resolves the active project's real channel name, filtering out empty strings,
 * broken 1-character fragments, and generic placeholders so real project brand identity always wins.
 */
export function resolveYoutubeCtaChannelName(
  channelName?: string | null,
  fallback = 'Belgesel Kanalı'
): string {
  const clean = String(channelName || '').trim();
  if (isValidRealCtaChannelName(clean)) {
    return clean;
  }
  return fallback;
}

/**
 * v5.2.6-hotfix / v5.2.20: Picks the first valid (>= 2 chars, non-placeholder) channel name across
 * multiple inheritance layers (project brand -> global brand -> studio defaults -> timeline).
 */
export function pickFirstRealCtaChannelName(
  ...candidates: Array<string | null | undefined>
): string {
  for (const cand of candidates) {
    const clean = String(cand || '').trim();
    if (isValidRealCtaChannelName(clean)) {
      return clean;
    }
  }
  return '';
}

/**
 * v5.2.6 / v5.2.20: Single-source-of-truth CTA title resolver used across React live player,
 * YoutubeCtaManagerModal preview, and final render.
 * - Custom non-placeholder user text (>= 2 chars) is always respected.
 * - Empty, 1-char broken fragments, or legacy generic placeholders (`"Belgesel Kanalı"`, `"Kanal Adı"`,
 *   `"YouTube Kanalı"`, etc.) automatically inherit the active project's real channel name on
 *   channel-branded cards (or whenever a legacy placeholder was stored in `customTitle`).
 */
export function resolveYoutubeCtaDisplayTitle(
  placement: Pick<YoutubeCtaPlacement, 'variantId' | 'customTitle'>,
  channelName?: string | null
): string {
  const meta = getYoutubeCtaVariantMeta(placement.variantId);
  const rawCustom = String(placement.customTitle || '').trim();
  const realChannel = resolveYoutubeCtaChannelName(channelName, '');
  const customIsPlaceholder = isGenericCtaChannelPlaceholder(rawCustom);
  const customIsValid = rawCustom.length >= 2 && !customIsPlaceholder;

  if (customIsValid) {
    return rawCustom;
  }
  if (isChannelBrandedCtaVariant(meta.id) || customIsPlaceholder) {
    return realChannel || meta.defaultTitle;
  }
  return meta.defaultTitle;
}

/**
 * Resolves a crisp monogram fallback (1-2 uppercase letters) for logo-less projects.
 */
export function getYoutubeCtaChannelInitials(channelName?: string | null): string {
  const real = resolveYoutubeCtaChannelName(channelName, '');
  if (!real) return '';
  const words = real.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0] || ''}${words[1][0] || ''}`.toLocaleUpperCase('tr-TR');
  }
  return real.slice(0, 2).toLocaleUpperCase('tr-TR');
}

export function clampCtaDurationSec(value: unknown, fallback = 6.0): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(YOUTUBE_CTA_MIN_DURATION_SEC, Math.min(YOUTUBE_CTA_MAX_DURATION_SEC, n)) * 10) / 10;
}

export function clampCtaScale(value: unknown, fallback = 1.0): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(YOUTUBE_CTA_MIN_SCALE, Math.min(YOUTUBE_CTA_MAX_SCALE, n)) * 100) / 100;
}

export function clampCtaCustomPercent(value: unknown, fallback = 50): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(
    Math.max(YOUTUBE_CTA_MIN_CUSTOM_PERCENT, Math.min(YOUTUBE_CTA_MAX_CUSTOM_PERCENT, n)) * 10
  ) / 10;
}

/**
 * Formats seconds as MM:SS (or HH:MM:SS if >= 1 hour).
 */
export function formatCtaTimecode(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, Math.round(sec)) : 0;
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Parses flexible Turkish/broadcast timecodes into seconds:
 * - "20:00" -> 1200
 * - "01:02:30" -> 3750
 * - "45" or "45.5" -> 45 / 45.5
 * Returns null if invalid or negative.
 */
export function parseCtaTimecodeToSeconds(raw: string): number | null {
  const text = String(raw || '').trim();
  if (!text) return null;

  if (/^\d+(?:[.,]\d+)?$/.test(text)) {
    const val = Number(text.replace(',', '.'));
    return Number.isFinite(val) && val >= 0 ? Math.round(val * 100) / 100 : null;
  }

  const parts = text.split(':').map((p) => p.trim());
  if (parts.length !== 2 && parts.length !== 3) return null;
  const nums = parts.map((p) => Number(p.replace(',', '.')));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;

  if (parts.length === 2) {
    const [mins, secs] = nums;
    if (secs >= 60) return null;
    return Math.round((mins * 60 + secs) * 100) / 100;
  }

  const [hrs, mins, secs] = nums;
  if (mins >= 60 || secs >= 60) return null;
  return Math.round((hrs * 3600 + mins * 60 + secs) * 100) / 100;
}

/**
 * v5.2.5: Computes the guaranteed append-last startSec for a newly added YouTube CTA placement.
 * - If existingPlacements is non-empty: ALWAYS returns `maxExistingStartSec + 1` (clamped safely
 *   to `totalDurationSec - 1` when `totalDurationSec > 2`), so e.g. if the last CTA is at 25:00
 *   (1500s), the new CTA starts at 25:01 (1501s) and lands strictly at the end of the list.
 * - If existingPlacements is empty: uses `fallbackSec` (if finite & >= 0) or a safe default
 *   (`Math.min(120, Math.round(totalDurationSec * 0.2))`).
 */
export function computeNextYoutubeCtaStartSec(
  existingPlacements: ReadonlyArray<Pick<YoutubeCtaPlacement, 'startSec'>>,
  totalDurationSec: number,
  fallbackSec?: number
): number {
  const safeTotal =
    Number.isFinite(totalDurationSec) && totalDurationSec > 0 ? totalDurationSec : 0;
  const maxValidSec = safeTotal > 2 ? Math.max(0, safeTotal - 1) : Number.POSITIVE_INFINITY;

  const validStarts = (Array.isArray(existingPlacements) ? existingPlacements : [])
    .map((p) => Number(p?.startSec))
    .filter((s) => Number.isFinite(s) && s >= 0);

  if (validStarts.length > 0) {
    const maxExistingStartSec = Math.max(...validStarts);
    const nextStart = maxExistingStartSec + 1;
    return Math.round(Math.min(maxValidSec, nextStart) * 100) / 100;
  }

  const base =
    typeof fallbackSec === 'number' && Number.isFinite(fallbackSec) && fallbackSec >= 0
      ? fallbackSec
      : safeTotal > 0
        ? Math.min(120, Math.round(safeTotal * 0.2))
        : 60;

  return Math.round(Math.min(maxValidSec, Math.max(0, base)) * 100) / 100;
}

const YOUTUBE_CTA_ANCHOR_ALIASES: Record<string, YoutubeCtaAnchor> = {
  top_left: 'top_left',
  topleft: 'top_left',
  sol_ust: 'top_left',
  ust_sol: 'top_left',
  top_center: 'top_center',
  topcenter: 'top_center',
  orta_ust: 'top_center',
  ust_orta: 'top_center',
  top_right: 'top_right',
  topright: 'top_right',
  sag_ust: 'top_right',
  ust_sag: 'top_right',
  middle_left: 'middle_left',
  middleleft: 'middle_left',
  center_left: 'middle_left',
  sol_orta: 'middle_left',
  orta_sol: 'middle_left',
  center: 'center',
  middle: 'center',
  middle_center: 'center',
  middlecenter: 'center',
  tam_orta: 'center',
  merkez: 'center',
  orta: 'center',
  middle_right: 'middle_right',
  middleright: 'middle_right',
  center_right: 'middle_right',
  sag_orta: 'middle_right',
  orta_sag: 'middle_right',
  bottom_left: 'bottom_left',
  bottomleft: 'bottom_left',
  sol_alt: 'bottom_left',
  alt_sol: 'bottom_left',
  bottom_center: 'bottom_center',
  bottomcenter: 'bottom_center',
  orta_alt: 'bottom_center',
  alt_orta: 'bottom_center',
  bottom_right: 'bottom_right',
  bottomright: 'bottom_right',
  sag_alt: 'bottom_right',
  alt_sag: 'bottom_right',
  custom: 'custom',
  ozel: 'custom',
  custom_xy: 'custom',
  xy: 'custom',
  coords: 'custom',
};

export function normalizeYoutubeCtaAnchor(raw: unknown): YoutubeCtaAnchor | null {
  if (typeof raw !== 'string') return null;
  const key = raw
    .trim()
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[-\s]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
  if (!key) return null;
  return YOUTUBE_CTA_ANCHOR_ALIASES[key] ?? null;
}

export function normalizeYoutubeCtaPlacements(
  raw: unknown,
  maxTimelineSec?: number
): YoutubeCtaPlacement[] {
  if (!Array.isArray(raw)) return [];
  const out: YoutubeCtaPlacement[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;

    const rawVariant = String(obj.variantId || obj.variant || '').trim().toLowerCase() as YoutubeCtaVariantId;
    const variantMeta = YOUTUBE_CTA_VARIANT_IDS.has(rawVariant)
      ? getYoutubeCtaVariantMeta(rawVariant)
      : YOUTUBE_CTA_VARIANTS[0];

    const rawStart = Number(obj.startSec);
    if (!Number.isFinite(rawStart) || rawStart < 0) continue;
    let startSec = Math.round(rawStart * 100) / 100;
    if (typeof maxTimelineSec === 'number' && Number.isFinite(maxTimelineSec) && maxTimelineSec > 5) {
      startSec = Math.min(startSec, Math.max(0, maxTimelineSec - 1));
    }

    const durationSec = clampCtaDurationSec(obj.durationSec, variantMeta.defaultDurationSec);
    const rawCustomX = obj.customXPercent ?? obj.customX ?? obj.xPct ?? obj.xPercent;
    const rawCustomY = obj.customYPercent ?? obj.customY ?? obj.yPct ?? obj.yPercent;
    const parsedAnchor =
      normalizeYoutubeCtaAnchor(obj.anchor) ??
      normalizeYoutubeCtaAnchor(obj.position) ??
      normalizeYoutubeCtaAnchor(obj.placement);
    const anchor: YoutubeCtaAnchor =
      parsedAnchor ??
      (rawCustomX !== undefined || rawCustomY !== undefined ? 'custom' : variantMeta.defaultAnchor);

    const scale = clampCtaScale(obj.scale, variantMeta.defaultScale);
    const customTitle =
      typeof obj.customTitle === 'string' && obj.customTitle.trim()
        ? obj.customTitle.trim().slice(0, 90)
        : undefined;
    const customSubtitle =
      typeof obj.customSubtitle === 'string' && obj.customSubtitle.trim()
        ? obj.customSubtitle.trim().slice(0, 120)
        : undefined;

    let id =
      typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim().slice(0, 64)
        : `cta_${i + 1}_${Math.round(startSec * 10)}`;
    if (seenIds.has(id)) {
      id = `${id}_${i + 1}`;
    }
    seenIds.add(id);

    const normalized: YoutubeCtaPlacement = {
      id,
      variantId: variantMeta.id,
      startSec,
      durationSec,
      anchor,
      scale,
      ...(anchor === 'custom'
        ? {
            customXPercent: clampCtaCustomPercent(rawCustomX, 80),
            customYPercent: clampCtaCustomPercent(rawCustomY, 84),
          }
        : {}),
      ...(customTitle ? { customTitle } : {}),
      ...(customSubtitle ? { customSubtitle } : {}),
    };
    out.push(normalized);
  }

  out.sort((a, b) => a.startSec - b.startSec || a.id.localeCompare(b.id));
  return out;
}

export function createDefaultYoutubeCtaPlacement(
  startSec: number,
  variantId: YoutubeCtaVariantId = 'subscribe_bell'
): YoutubeCtaPlacement {
  const meta = getYoutubeCtaVariantMeta(variantId);
  const safeStart = Number.isFinite(startSec) ? Math.max(0, Math.round(startSec * 100) / 100) : 60;
  return {
    id: `cta_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    variantId: meta.id,
    startSec: safeStart,
    durationSec: meta.defaultDurationSec,
    anchor: meta.defaultAnchor,
    scale: meta.defaultScale,
  };
}

/**
 * Returns active placements whose [startSec, startSec + durationSec] window covers `currentTimeSec`.
 */
export function getActiveYoutubeCtaPlacementsAtTime(
  placements: readonly YoutubeCtaPlacement[],
  currentTimeSec: number
): YoutubeCtaPlacement[] {
  if (!Array.isArray(placements) || placements.length === 0 || !Number.isFinite(currentTimeSec)) {
    return [];
  }
  return placements.filter(
    (p) => currentTimeSec >= p.startSec && currentTimeSec <= p.startSec + p.durationSec
  );
}

/**
 * Computes CSS positioning styles (1:1 matching Python FFmpeg anchor layout on 1920x1080)
 * for rendering a live YouTube CTA card inside the 16:9 preview stage.
 */
export function resolveYoutubeCtaPreviewPosition(placement: YoutubeCtaPlacement): {
  left?: string;
  right?: string;
  top?: string;
  bottom?: string;
  transform: string;
  transformOrigin: string;
} {
  const scale = clampCtaScale(placement.scale, 1.0);
  if (placement.anchor === 'custom') {
    const xPct = clampCtaCustomPercent(placement.customXPercent, 80);
    const yPct = clampCtaCustomPercent(placement.customYPercent, 84);
    return {
      left: `${xPct}%`,
      top: `${yPct}%`,
      transform: `translate(-50%, -50%) scale(${scale})`,
      transformOrigin: 'center center',
    };
  }

  switch (placement.anchor) {
    case 'top_left':
      return {
        left: '4%',
        top: '5%',
        transform: `scale(${scale})`,
        transformOrigin: 'top left',
      };
    case 'top_center':
      return {
        left: '50%',
        top: '5%',
        transform: `translateX(-50%) scale(${scale})`,
        transformOrigin: 'top center',
      };
    case 'top_right':
      return {
        right: '4%',
        top: '5%',
        transform: `scale(${scale})`,
        transformOrigin: 'top right',
      };
    case 'middle_left':
      return {
        left: '4%',
        top: '50%',
        transform: `translateY(-50%) scale(${scale})`,
        transformOrigin: 'center left',
      };
    case 'center':
      return {
        left: '50%',
        top: '50%',
        transform: `translate(-50%, -50%) scale(${scale})`,
        transformOrigin: 'center center',
      };
    case 'middle_right':
      return {
        right: '4%',
        top: '50%',
        transform: `translateY(-50%) scale(${scale})`,
        transformOrigin: 'center right',
      };
    case 'bottom_left':
      return {
        left: '4%',
        bottom: '8%',
        transform: `scale(${scale})`,
        transformOrigin: 'bottom left',
      };
    case 'bottom_center':
      return {
        left: '50%',
        bottom: '8%',
        transform: `translateX(-50%) scale(${scale})`,
        transformOrigin: 'bottom center',
      };
    case 'bottom_right':
    default:
      return {
        right: '4%',
        bottom: '8%',
        transform: `scale(${scale})`,
        transformOrigin: 'bottom right',
      };
  }
}
