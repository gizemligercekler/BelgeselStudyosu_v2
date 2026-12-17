import {
  CameraMotionType,
  FIXED_DISSOLVE_SEC,
  GeneratedScenePlanItem,
  SceneMediaType,
  TimelineScene,
  TranscriptSegment,
} from '../types/editor';
import {
  cameraMotionToZoomDirection,
  defaultZoomDirectionForIndex,
  getExcerptAtTimestamp,
  isStaticSceneMediaType,
  recalculateAllScenes,
  resolveEffectiveZoomSpeed,
  resolveSceneCameraMotion,
  resolveSceneMediaType,
  round2,
  zoomDirectionToCameraMotion,
} from './timelineMath';

export interface SceneMediaTypeMeta {
  type: SceneMediaType;
  label: string;
  shortLabel: string;
  badgeClass: string;
  dotClass: string;
  isStatic: boolean;
  isVideo: boolean;
}

export const SCENE_MEDIA_TYPE_META: Record<SceneMediaType, SceneMediaTypeMeta> = {
  motion_graphic: {
    type: 'motion_graphic',
    label: 'Animasyon',
    shortLabel: 'Animasyon',
    badgeClass: 'border-violet-400/40 bg-violet-500/15 text-violet-200',
    dotClass: 'bg-violet-400',
    isStatic: false,
    isVideo: true,
  },
  ai_video: {
    type: 'ai_video',
    label: 'YZ Video',
    shortLabel: 'YZ Video',
    badgeClass: 'border-sky-400/40 bg-sky-500/15 text-sky-200',
    dotClass: 'bg-sky-400',
    isStatic: false,
    isVideo: true,
  },
  stock_video: {
    type: 'stock_video',
    label: 'Doğal Video',
    shortLabel: 'Doğal Video',
    badgeClass: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200',
    dotClass: 'bg-emerald-400',
    isStatic: false,
    isVideo: true,
  },
  ai_image: {
    type: 'ai_image',
    label: 'YZ Resim',
    shortLabel: 'YZ Resim',
    badgeClass: 'border-amber-400/40 bg-amber-500/15 text-amber-200',
    dotClass: 'bg-amber-400',
    isStatic: true,
    isVideo: false,
  },
  stock_image: {
    type: 'stock_image',
    label: 'Doğal Resim',
    shortLabel: 'Doğal Resim',
    badgeClass: 'border-indigo-400/40 bg-indigo-500/15 text-indigo-200',
    dotClass: 'bg-indigo-400',
    isStatic: true,
    isVideo: false,
  },
};

export const ALL_CAMERA_MOTIONS: ReadonlyArray<{
  value: CameraMotionType;
  label: string;
  shortLabel: string;
}> = [
  { value: 'zoom_in', label: 'Yakınlaş (Zoom In)', shortLabel: 'Yakınlaş' },
  { value: 'zoom_out', label: 'Uzaklaş (Zoom Out)', shortLabel: 'Uzaklaş' },
  { value: 'pan_left', label: 'Sola Kaydır (Pan Left)', shortLabel: 'Sola Kaydır' },
  { value: 'pan_right', label: 'Sağa Kaydır (Pan Right)', shortLabel: 'Sağa Kaydır' },
  { value: 'tilt_up', label: 'Yukarı Kaydır (Tilt Up)', shortLabel: 'Yukarı Kaydır' },
  { value: 'tilt_down', label: 'Aşağı Kaydır (Tilt Down)', shortLabel: 'Aşağı Kaydır' },
  { value: 'pan_zoom_diag', label: 'Çapraz Zoom (Pan+Zoom)', shortLabel: 'Çapraz Zoom' },
  { value: 'zoom_breathe', label: 'Nefes Alan Duble Zoom', shortLabel: 'Nefes Alan' },
  { value: 'orbit_drift', label: 'Hafif Dönen + Zoom', shortLabel: 'Hafif Dönen' },
  { value: 'zoom_then_pan_right', label: 'Yaklaş + Sağa Kay', shortLabel: 'Yaklaş+Sağa' },
  { value: 'pan_left_then_zoom_in', label: 'Sola Tara + Odaklan', shortLabel: 'Sola+Odak' },
  { value: 'zoom_out_then_pan_left', label: 'Geri Çekil + Sola Kay', shortLabel: 'Çekil+Sola' },
  { value: 'tilt_up_then_zoom', label: 'Yukarı Tilt + Odaklan', shortLabel: 'Tilt+Odak' },
];

export const CAMERA_MOTION_LABEL_MAP: Record<CameraMotionType, string> = {
  zoom_in: 'Yakınlaş (Zoom In)',
  zoom_out: 'Uzaklaş (Zoom Out)',
  pan_left: 'Sola Kaydır (Pan Left)',
  pan_right: 'Sağa Kaydır (Pan Right)',
  tilt_up: 'Yukarı Kaydır (Tilt Up)',
  tilt_down: 'Aşağı Kaydır (Tilt Down)',
  pan_zoom_diag: 'Çapraz Zoom',
  zoom_breathe: 'Nefes Alan Duble Zoom',
  orbit_drift: 'Hafif Dönen + Zoom',
  zoom_then_pan_right: 'Yaklaş + Sağa Kay',
  pan_left_then_zoom_in: 'Sola Tara + Odaklan',
  zoom_out_then_pan_left: 'Geri Çekil + Sola Kay',
  tilt_up_then_zoom: 'Yukarı Tilt + Odaklan',
};

export const CAMERA_MOTION_LABELS = CAMERA_MOTION_LABEL_MAP;

export const MOTION_TEMPLATE_LABELS: Record<string, string> = {
  living_photo: 'Canlanan Fotoğraf (Aktörlü)',
  highlighter_doc: 'Belge / El Yazması Vurgulama',
  data_chart: 'Veri & İstatistik Grafiği',
  timeline_bar: 'Tarihsel Zaman Çizelgesi',
  route_map: 'Rota & Harita Animasyonu',
  empire_map: 'Büyük Çizimli Tarihsel Harita',
  cinematic_scene: 'Atmosferik Sahne',
  annotated_photo: 'İşaretçili Fotoğraf',
  parallax_stage: '2.5D Paralaks Sahne',
  split_compare: 'Önce / Sonra Karşılaştırma',
  custom_html: 'AI Özel İnteraktif (HTML)',
};

export const IMAGE_BACKED_MOTION_TEMPLATES = new Set<string>([
  'living_photo',
  'annotated_photo',
  'parallax_stage',
  'split_compare',
  'custom_html',
]);

export function isImageBackedMotionTemplate(template?: string): boolean {
  return Boolean(template && IMAGE_BACKED_MOTION_TEMPLATES.has(template.trim()));
}

export function getMotionBackdropImagePath(spec?: { data?: Record<string, unknown> }): string {
  const d = spec?.data;
  if (!d || typeof d !== 'object') return '';
  const primary =
    (typeof d.imagePath === 'string' && d.imagePath.trim()) ||
    (typeof d.backgroundImage === 'string' && d.backgroundImage.trim()) ||
    '';
  return primary;
}

export function motionSceneNeedsAiBackdrop(sc: {
  mediaType?: SceneMediaType;
  motionSpec?: { data?: Record<string, unknown> };
}): boolean {
  if (sc.mediaType !== 'motion_graphic') return false;
  const d = sc.motionSpec?.data;
  if (!d || typeof d !== 'object') return false;
  if (d.needsAiBackdrop !== true) return false;
  return !getMotionBackdropImagePath(sc.motionSpec);
}

export function sanitizeSlugClient(raw: string): string {
  const trMap: Record<string, string> = {
    ç: 'c',
    ğ: 'g',
    ı: 'i',
    İ: 'i',
    ö: 'o',
    ş: 's',
    ü: 'u',
    Ç: 'c',
    Ğ: 'g',
    I: 'i',
    Ö: 'o',
    Ş: 's',
    Ü: 'u',
  };
  const base = raw
    .replace(/\.[^.]+$/, '')
    .split('')
    .map((ch) => trMap[ch] ?? ch)
    .join('')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64);

  return base || 'belgesel_projesi';
}

export function buildProjectMediaUrl(projectSlug: string, relativePath?: string): string | null {
  if (!projectSlug || !relativePath) return null;
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized.startsWith('media/')) return null;
  const subPath = normalized.slice('media/'.length);
  if (!subPath || subPath.includes('..')) return null;
  const encodedSub = subPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `/api/projects/${encodeURIComponent(projectSlug)}/media/${encodedSub}`;
}

export function isVideoPath(rawPath?: string): boolean {
  if (!rawPath) return false;
  return /\.(mp4|mov|webm|mkv|m4v)(\?.*)?$/i.test(rawPath);
}

/**
 * Mirrors render_v2.py's compute_camera_endpoints() + compound choreography (incl. v4.9.5
 * `zoom_breathe` & `orbit_drift`) so the browser 16:9 live preview matches the 1080p render
 * smoothly with zero black edges.
 */
export function evalCameraMotionCssTransform(
  motion: CameraMotionType,
  progress01: number,
  renderDurationSec: number,
  zoomSpeedPerSec: number
): { transform: string; scale: number; rotateDeg?: number } {
  const t = Math.max(0, Math.min(1, progress01));
  const lSec = Math.max(0.5, renderDurationSec);
  const zSpeed = resolveEffectiveZoomSpeed(zoomSpeedPerSec);

  const cosPhase = (startU: number, spanU: number): number => {
    const prog = Math.max(0, Math.min(1, (t - startU) / Math.max(0.0001, spanU)));
    return 0.5 - 0.5 * Math.cos(Math.PI * prog);
  };

  // Compound & v4.9.5 multi-phase cinematic camera modes (exact 1:1 mirror of render_v2.py)
  if (
    motion === 'zoom_breathe' ||
    motion === 'orbit_drift' ||
    motion === 'zoom_then_pan_right' ||
    motion === 'pan_left_then_zoom_in' ||
    motion === 'zoom_out_then_pan_left' ||
    motion === 'tilt_up_then_zoom'
  ) {
    let z = 1.0005;
    let fx = 0.5;
    let fy = 0.5;
    let rotateDeg = 0;

    if (motion === 'zoom_breathe') {
      const p1 = cosPhase(0.0, 0.45);
      const p2 = cosPhase(0.45, 0.33);
      const p3 = cosPhase(0.78, 0.22);
      z = 1.0005 + 0.1145 * p1 - 0.0700 * p2 + 0.0600 * p3;
      fx = 0.5000 + 0.1600 * p1 - 0.2400 * p2 + 0.1000 * p3;
      fy = 0.5000 - 0.1200 * p1 + 0.1600 * p2 - 0.0600 * p3;
    } else if (motion === 'orbit_drift') {
      const p1 = cosPhase(0.0, 1.0);
      // Safe >= 1.105 pre-zoom with conservative center drift + graceful +/-0.75 deg tilt (0 black corners)
      z = 1.1050 + 0.0920 * p1;
      fx = 0.3800 + 0.2400 * p1;
      fy = 0.5800 - 0.1600 * p1;
      rotateDeg = -0.75 + 1.50 * p1;
    } else if (motion === 'zoom_then_pan_right') {
      const p1 = cosPhase(0.0, 0.5);
      const p2 = cosPhase(0.5, 0.5);
      z = 1.0005 + 0.1495 * p1 + 0.0200 * p2;
      fx = 0.5000 + 0.4400 * p2;
      fy = 0.5000;
    } else if (motion === 'pan_left_then_zoom_in') {
      const p1 = cosPhase(0.0, 0.5);
      const p2 = cosPhase(0.5, 0.5);
      z = 1.1200 + 0.0900 * p2;
      fx = 0.9400 - 0.4400 * p1;
      fy = 0.5000;
    } else if (motion === 'zoom_out_then_pan_left') {
      const p1 = cosPhase(0.0, 0.52);
      const p2 = cosPhase(0.52, 0.48);
      z = 1.2000 - 0.1100 * p1;
      fx = 0.5000 - 0.4400 * p2;
      fy = 0.5000;
    } else {
      // tilt_up_then_zoom
      const p1 = cosPhase(0.0, 0.55);
      const p2 = cosPhase(0.55, 0.45);
      z = 1.1400 + 0.0600 * p2;
      fx = 0.5000;
      fy = 0.9400 - 0.8400 * p1;
    }

    z = Math.max(1.0005, z);
    const cx = (1.0 - 1.0 / z) * fx + 0.5 / z;
    const cy = (1.0 - 1.0 / z) * fy + 0.5 / z;
    const txPct = (0.5 - cx) * 100;
    const tyPct = (0.5 - cy) * 100;

    if (Math.abs(rotateDeg) > 1e-4) {
      return {
        scale: z,
        rotateDeg,
        transform: `scale(${z.toFixed(5)}) translate3d(${txPct.toFixed(3)}%, ${tyPct.toFixed(3)}%, 0) rotate(${rotateDeg.toFixed(3)}deg)`,
      };
    }
    return {
      scale: z,
      rotateDeg: 0,
      transform: `scale(${z.toFixed(5)}) translate3d(${txPct.toFixed(3)}%, ${tyPct.toFixed(3)}%, 0)`,
    };
  }

  const maxScale = Math.min(1.0 + lSec * zSpeed, 2.0);
  const panScale = Math.max(Math.min(1.35, maxScale), Math.min(1.22, 1.10 + lSec * zSpeed * 0.55));
  const panMargin = (0.5 - 0.5 / panScale) * 0.85;

  let z0 = maxScale;
  let cx0 = 0.5;
  let cy0 = 0.5;
  let z1 = 1.0;
  let cx1 = 0.5;
  let cy1 = 0.5;

  switch (motion) {
    case 'zoom_in':
      z0 = 1.0;
      z1 = maxScale;
      break;
    case 'zoom_out':
      z0 = maxScale;
      z1 = 1.0;
      break;
    case 'pan_left':
      z0 = panScale;
      z1 = panScale;
      cx0 = 0.5 + panMargin;
      cx1 = 0.5 - panMargin;
      break;
    case 'pan_right':
      z0 = panScale;
      z1 = panScale;
      cx0 = 0.5 - panMargin;
      cx1 = 0.5 + panMargin;
      break;
    case 'tilt_up':
      z0 = panScale;
      z1 = panScale;
      cy0 = 0.5 + panMargin;
      cy1 = 0.5 - panMargin;
      break;
    case 'tilt_down':
      z0 = panScale;
      z1 = panScale;
      cy0 = 0.5 - panMargin;
      cy1 = 0.5 + panMargin;
      break;
    case 'pan_zoom_diag': {
      z0 = 1.07;
      z1 = Math.max(1.18, Math.min(maxScale + 0.09, 2.0));
      const m0 = (0.5 - 0.5 / z0) * 0.75;
      const m1 = (0.5 - 0.5 / z1) * 0.75;
      cx0 = 0.5 - m0;
      cy0 = 0.5 + m0;
      cx1 = 0.5 + m1;
      cy1 = 0.5 - m1;
      break;
    }
  }

  const z = z0 + (z1 - z0) * t;
  const cx = cx0 + (cx1 - cx0) * t;
  const cy = cy0 + (cy1 - cy0) * t;

  const txPct = (0.5 - cx) * 100;
  const tyPct = (0.5 - cy) * 100;

  return {
    scale: z,
    transform: `scale(${z.toFixed(5)}) translate3d(${txPct.toFixed(3)}%, ${tyPct.toFixed(3)}%, 0)`,
  };
}

/**
 * Converts a v2 GeneratedScenePlanItem[] into TimelineScene[] for direct handoff to Step 2
 * preserving all hybrid fields (mediaType, cameraMotion, stockQueries, motionSpec, imagePrompt, era).
 */
export function buildHybridTimelineFromScenePlan(
  plan: GeneratedScenePlanItem[],
  totalAudioDuration: number,
  zoomSpeedPerSec: number,
  transcriptSegments: TranscriptSegment[],
  dissolveDurationSec: number = FIXED_DISSOLVE_SEC
): TimelineScene[] {
  if (plan.length === 0) return [];
  const planEnd = plan.reduce((m, sc) => Math.max(m, sc.endSec), 0);
  const safeTotal = round2(Math.max(2, totalAudioDuration || planEnd));

  const rawScenes: TimelineScene[] = plan.map((item, idx) => {
    const startSec = idx === 0 ? 0 : round2(Math.max(0, item.startSec));
    const endSec =
      idx === plan.length - 1
        ? safeTotal
        : round2(Math.max(startSec + 1, item.endSec));
    const durationSec = round2(Math.max(0.5, endSec - startSec));
    const mediaType = resolveSceneMediaType({ mediaType: item.mediaType });
    const defaultDir = defaultZoomDirectionForIndex(idx);
    const cameraMotion = item.cameraMotion
      ? resolveSceneCameraMotion({ cameraMotion: item.cameraMotion, zoomDirection: defaultDir })
      : zoomDirectionToCameraMotion(defaultDir);
    const zoomDirection = cameraMotionToZoomDirection(cameraMotion, defaultDir);
    const pad = String(item.orderNumber).padStart(2, '0');
    const safeTitleSlug = sanitizeSlugClient(item.title || `sahne_${item.orderNumber}`).slice(0, 36);
    const ext = isStaticSceneMediaType(mediaType) ? 'jpg' : 'mp4';
    const placeholderFilename = `${pad}_${safeTitleSlug}.${ext}`;
    const excerpt =
      item.transcriptSnippet ||
      getExcerptAtTimestamp(transcriptSegments, startSec, endSec) ||
      item.title;
    const snippet =
      item.transcriptSnippet ||
      (typeof item.startSegIdx === 'number' && transcriptSegments[item.startSegIdx]?.text
        ? transcriptSegments[item.startSegIdx].text.trim().slice(0, 110)
        : excerpt.slice(0, 110));

    return {
      id: `hybrid_scene_${idx + 1}_${item.orderNumber}`,
      orderNumber: item.orderNumber,
      filename: placeholderFilename,
      cleanTitle: item.title,
      startSec,
      endSec,
      durationSec,
      renderDurationSec: durationSec,
      zoomDirection,
      startScale: 1.0,
      endScale: 1.0,
      matchedExcerpt: excerpt,
      mediaType,
      cameraMotion,
      ...(item.stockQueries && item.stockQueries.length > 0
        ? { stockQueries: item.stockQueries }
        : {}),
      ...(item.motionSpec ? { motionSpec: item.motionSpec } : {}),
      ...(item.era ? { era: item.era } : {}),
      ...(item.imagePrompt ? { imagePrompt: item.imagePrompt } : {}),
      ...(typeof item.startSegIdx === 'number' ? { startSegIdx: item.startSegIdx } : {}),
      ...(typeof item.endSegIdx === 'number' ? { endSegIdx: item.endSegIdx } : {}),
      ...(snippet ? { transcriptSnippet: snippet } : {}),
      ...(Array.isArray(item.plannedVisualFx) ? { plannedVisualFx: item.plannedVisualFx } : {}),
      ...(Array.isArray(item.plannedSfx) ? { plannedSfx: item.plannedSfx } : {}),
      ...(Array.isArray((item as unknown as Record<string, unknown>).atmosphereFxLayers)
        ? {
            atmosphereFxLayers: (item as unknown as Record<string, unknown>)
              .atmosphereFxLayers as TimelineScene['atmosphereFxLayers'],
          }
        : {}),
      ...(typeof (item as unknown as Record<string, unknown>).atmosphereFxOverride === 'string'
        ? {
            atmosphereFxOverride: (item as unknown as Record<string, unknown>)
              .atmosphereFxOverride as TimelineScene['atmosphereFxOverride'],
          }
        : {}),
      ...((item as unknown as Record<string, unknown>).customSfx !== undefined
        ? {
            customSfx: (item as unknown as Record<string, unknown>)
              .customSfx as TimelineScene['customSfx'],
          }
        : {}),
      ...(Array.isArray((item as unknown as Record<string, unknown>).extraSfx)
        ? {
            extraSfx: (item as unknown as Record<string, unknown>)
              .extraSfx as TimelineScene['extraSfx'],
          }
        : {}),
      ...((item as unknown as Record<string, unknown>).sfxVolumeDb !== undefined
        ? {
            sfxVolumeDb: (item as unknown as Record<string, unknown>)
              .sfxVolumeDb as TimelineScene['sfxVolumeDb'],
          }
        : {}),
      ...(typeof (item as unknown as Record<string, unknown>).muteAutoSfx === 'boolean'
        ? {
            muteAutoSfx: (item as unknown as Record<string, unknown>).muteAutoSfx as boolean,
          }
        : {}),
      ...(typeof (item as unknown as Record<string, unknown>).sfxLocked === 'boolean'
        ? {
            sfxLocked: (item as unknown as Record<string, unknown>).sfxLocked as boolean,
          }
        : {}),
      status: 'pending',
    };
  });

  // Ensure strictly contiguous boundaries
  for (let i = 1; i < rawScenes.length; i++) {
    rawScenes[i].startSec = rawScenes[i - 1].endSec;
    if (rawScenes[i].endSec <= rawScenes[i].startSec + 0.5) {
      rawScenes[i].endSec = round2(rawScenes[i].startSec + 1);
    }
    rawScenes[i].durationSec = round2(rawScenes[i].endSec - rawScenes[i].startSec);
  }
  rawScenes[rawScenes.length - 1].endSec = Math.max(
    safeTotal,
    round2(rawScenes[rawScenes.length - 1].startSec + 1)
  );
  rawScenes[rawScenes.length - 1].durationSec = round2(
    rawScenes[rawScenes.length - 1].endSec - rawScenes[rawScenes.length - 1].startSec
  );

  return recalculateAllScenes(rawScenes, zoomSpeedPerSec, dissolveDurationSec);
}
