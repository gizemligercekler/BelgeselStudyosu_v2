import type {
  ChapterTitleEntry,
  DialogueSubtitleEntry,
  SceneMediaType,
  TimelineScene,
  TranscriptSegment,
} from '../types/editor';

export type QualitySeverity = 'critical' | 'optional' | 'ignore';

export type QualityIssueCategory =
  | 'missing_media'
  | 'unrendered_motion'
  | 'broken_timing'
  | 'timing_gap'
  | 'long_static'
  | 'giant_scene'
  | 'short_video_clip'
  | 'moderate_drift'
  | 'long_dynamic'
  | 'minor_drift'
  | 'chapter_boundary';

export interface QualityIssue {
  id: string;
  severity: QualitySeverity;
  category: QualityIssueCategory;
  sceneIndex?: number;
  orderNumber?: number;
  sceneId?: string;
  title: string;
  explanation: string;
  actionHint: string;
  canSkip: boolean;
}

export interface QualityAuditStats {
  totalScenes: number;
  totalDurationSec: number;
  readyMediaScenes: number;
  missingMediaScenes: number;
  missingAiImageCount: number;
  missingAiVideoCount: number;
  missingStockCount: number;
  shortStockVideoCount: number;
  totalMotionScenes: number;
  renderedMotionScenes: number;
  unrenderedMotionScenes: number;
  customHtmlScenes: number;
}

export interface QualityAuditResult {
  issues: QualityIssue[];
  critical: QualityIssue[];
  optional: QualityIssue[];
  ignore: QualityIssue[];
  counts: {
    critical: number;
    optional: number;
    ignore: number;
    total: number;
  };
  stats: QualityAuditStats;
}

export type WorkflowStepId =
  | 'audio_transcript'
  | 'scene_plan'
  | 'media_curation'
  | 'motion_review'
  | 'final_render';

export type WorkflowStepStatus = 'completed' | 'recommended' | 'optional' | 'blocked';
export type ColabRequirement = false | 'only_if_generating' | 'optional';

export interface WorkflowStepEvaluation {
  id: WorkflowStepId;
  stepNumber: 1 | 2 | 3 | 4 | 5;
  title: string;
  shortTitle: string;
  description: string;
  status: WorkflowStepStatus;
  needsColab: ColabRequirement;
  colabBadgeLabel: string;
  colabNote: string;
  summary: string;
  details: string[];
  canSkip: boolean;
  skipMessage?: string;
  targetNav: {
    view: 'transcribe' | 'editor';
    step?: 1 | 2 | 3;
    actionLabel: string;
  };
}

export interface WorkflowGuideEvaluation {
  audit: QualityAuditResult;
  steps: WorkflowStepEvaluation[];
  recommendedStepId: WorkflowStepId;
  completedCount: number;
  totalSteps: 5;
  readyForFinalRender: boolean;
}

export interface WorkflowProjectSnapshot {
  projectSlug?: string;
  audioFileName?: string;
  totalAudioDuration?: number;
  transcriptSegments: TranscriptSegment[];
  chapterTitles: ChapterTitleEntry[];
  selectiveSubtitles?: DialogueSubtitleEntry[];
  scenes: TimelineScene[];
  /** Optional count of draft scenes in Pre-Production Studio before transferring to Timeline */
  preprodScenePlanCount?: number;
  /** Optional set of local Step 1 uploaded image filenames */
  uploadedImageFilenames?: ReadonlySet<string> | string[];
}

const STATIC_TYPES = new Set<string>(['ai_image', 'stock_image', 'stock_photo']);
const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|m4v)(\?.*)?$/i;

const MEDIA_TYPE_LABEL_TR: Record<string, string> = {
  motion_graphic: 'Animasyon',
  ai_video: 'YZ Video',
  stock_video: 'Doğal Video',
  ai_image: 'YZ Resim',
  stock_image: 'Doğal Resim',
  stock_photo: 'Doğal Resim',
};

function normalizeRelPath(raw?: string): string {
  return String(raw || '')
    .trim()
    .replace(/\\/g, '/');
}

function isMediaDiskPath(raw?: string): boolean {
  const norm = normalizeRelPath(raw);
  if (!norm) return false;
  return norm.startsWith('media/') || norm.startsWith('/api/') || /^[a-zA-Z]:\//.test(norm);
}

function isVideoFile(raw?: string): boolean {
  return VIDEO_EXT_RE.test(normalizeRelPath(raw));
}

function resolveMediaTypeKey(sc: TimelineScene): SceneMediaType | 'stock_photo' {
  const raw = String((sc as { mediaType?: string }).mediaType || '').trim().toLowerCase();
  if (
    raw === 'motion_graphic' ||
    raw === 'ai_video' ||
    raw === 'stock_video' ||
    raw === 'ai_image' ||
    raw === 'stock_image' ||
    raw === 'stock_photo'
  ) {
    return raw;
  }
  return 'ai_image';
}

function isCustomHtmlMotion(sc: TimelineScene): boolean {
  if (resolveMediaTypeKey(sc) !== 'motion_graphic') return false;
  const spec = sc.motionSpec;
  if (!spec) return false;
  return (
    spec.template === 'custom_html' ||
    Boolean(spec.customHtmlPath?.trim()) ||
    Boolean(spec.inlineHtml?.trim())
  );
}

function isMotionSceneRendered(sc: TimelineScene): boolean {
  const renderedPath = normalizeRelPath(sc.motionSpec?.renderedPath);
  if (renderedPath && (isMediaDiskPath(renderedPath) || isVideoFile(renderedPath))) {
    return true;
  }
  const filename = normalizeRelPath(sc.filename);
  if (filename && isMediaDiskPath(filename) && isVideoFile(filename)) {
    return true;
  }
  const clips = Array.isArray(sc.videoClips) ? sc.videoClips : [];
  if (
    clips.some((c) => {
      const p = normalizeRelPath(c?.path);
      return Boolean(p) && (isMediaDiskPath(p) || isVideoFile(p));
    }) &&
    sc.status !== 'pending' &&
    sc.status !== 'error'
  ) {
    return true;
  }
  return sc.status === 'ready' && Boolean(filename && isVideoFile(filename));
}

function isNonMotionMediaReady(
  sc: TimelineScene,
  mediaType: string,
  uploadedNames: ReadonlySet<string>
): boolean {
  if (sc.status === 'error') return false;
  const filename = normalizeRelPath(sc.filename);
  const clips = Array.isArray(sc.videoClips)
    ? sc.videoClips.filter((c) => Boolean(normalizeRelPath(c?.path)))
    : [];

  if (mediaType === 'stock_video' || mediaType === 'ai_video') {
    if (clips.length > 0 && sc.status !== 'pending') return true;
    if (clips.some((c) => isMediaDiskPath(c.path))) return true;
    if (filename && isMediaDiskPath(filename)) return true;
    if (sc.status === 'ready' && Boolean(filename)) return true;
    return false;
  }

  // Static images (ai_image, stock_image, stock_photo)
  if (filename && isMediaDiskPath(filename)) return true;
  if (sc.status === 'ready' && Boolean(filename)) return true;
  if (filename && uploadedNames.has(filename)) return true;
  // Legacy v1 scenes created from Step 1 uploads without explicit status field
  if (!sc.status && Boolean(filename)) return true;
  return false;
}

function formatSecShort(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function countWords(segments: TranscriptSegment[]): number {
  let words = 0;
  for (const seg of segments) {
    const t = String(seg?.text || '').trim();
    if (!t) continue;
    words += t.split(/\s+/).length;
  }
  return words;
}

/**
 * Deterministic (0-AI) 3-level project quality & drift audit:
 * - critical (🔴): Must fix before final render
 * - optional (🟡): Can skip; improves polish if addressed
 * - ignore   (🟢): Normal Deepgram breath/boundary drift or locked chapter rounding
 */
export function auditProjectQuality(snapshot: WorkflowProjectSnapshot): QualityAuditResult {
  const scenes = Array.isArray(snapshot.scenes) ? snapshot.scenes : [];
  const transcript = Array.isArray(snapshot.transcriptSegments) ? snapshot.transcriptSegments : [];
  const chapters = Array.isArray(snapshot.chapterTitles) ? snapshot.chapterTitles : [];
  const uploadedNames =
    snapshot.uploadedImageFilenames instanceof Set
      ? snapshot.uploadedImageFilenames
      : new Set(Array.isArray(snapshot.uploadedImageFilenames) ? snapshot.uploadedImageFilenames : []);

  const issues: QualityIssue[] = [];
  const stats: QualityAuditStats = {
    totalScenes: scenes.length,
    totalDurationSec: 0,
    readyMediaScenes: 0,
    missingMediaScenes: 0,
    missingAiImageCount: 0,
    missingAiVideoCount: 0,
    missingStockCount: 0,
    shortStockVideoCount: 0,
    totalMotionScenes: 0,
    renderedMotionScenes: 0,
    unrenderedMotionScenes: 0,
    customHtmlScenes: 0,
  };

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const orderNum = Number(sc.orderNumber) || i + 1;
    const mediaType = resolveMediaTypeKey(sc);
    const typeLabel = MEDIA_TYPE_LABEL_TR[mediaType] || mediaType;
    const isStatic = STATIC_TYPES.has(mediaType);
    const startSec = Number(sc.startSec);
    const endSec = Number(sc.endSec);
    const rawDuration =
      Number.isFinite(startSec) && Number.isFinite(endSec)
        ? endSec - startSec
        : Number(sc.durationSec) || 0;
    const durationSec = Math.max(0, Number.isFinite(rawDuration) ? rawDuration : 0);

    if (Number.isFinite(endSec) && endSec > stats.totalDurationSec) {
      stats.totalDurationSec = endSec;
    }

    // 1. Media & Motion readiness checks
    if (mediaType === 'motion_graphic') {
      stats.totalMotionScenes += 1;
      if (isCustomHtmlMotion(sc)) {
        stats.customHtmlScenes += 1;
      }
      if (isMotionSceneRendered(sc)) {
        stats.renderedMotionScenes += 1;
        stats.readyMediaScenes += 1;
      } else {
        stats.unrenderedMotionScenes += 1;
        stats.missingMediaScenes += 1;
        issues.push({
          id: `unrendered_motion_${sc.id || orderNum}`,
          severity: 'critical',
          category: 'unrendered_motion',
          sceneIndex: i,
          orderNumber: orderNum,
          sceneId: sc.id,
          title: `Sahne #${orderNum} — Animasyon henüz render edilmedi`,
          explanation:
            'Bu animasyon sahnesinin 1080p MP4 çıktısı henüz oluşturulmamış; final render öncesinde animasyon motorundan geçmesi gerekir.',
          actionHint:
            "Zaman Çizelgesindeki 'Animasyonları Render Et' butonunu çalıştırın (Lokal çalışır, Colab gerekmez).",
          canSkip: false,
        });
      }
    } else {
      const ready = isNonMotionMediaReady(sc, mediaType, uploadedNames);
      if (ready) {
        stats.readyMediaScenes += 1;
      } else {
        stats.missingMediaScenes += 1;
        if (mediaType === 'ai_image') stats.missingAiImageCount += 1;
        else if (mediaType === 'ai_video') stats.missingAiVideoCount += 1;
        else stats.missingStockCount += 1;

        const hint =
          mediaType === 'ai_image' || mediaType === 'ai_video'
            ? "Kendi Arşivim Ön-Taraması yapın, AIStudioBot ile üretin veya sahneden manuel dosya yükleyin."
            : "'Doğal Medyaları Otomatik Doldur' çalıştırın veya sahne kartından stok medya seçin.";

        issues.push({
          id: `missing_media_${sc.id || orderNum}`,
          severity: 'critical',
          category: 'missing_media',
          sceneIndex: i,
          orderNumber: orderNum,
          sceneId: sc.id,
          title: `Sahne #${orderNum} — Eksik medya (${typeLabel})`,
          explanation:
            'Bu sahneye henüz gerçek bir görsel veya video dosyası bağlanmamış; render sırasında siyah ekran veya hata oluşur.',
          actionHint: hint,
          canSkip: false,
        });
      }
    }

    // 2. Broken timing check (end <= start)
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
      issues.push({
        id: `broken_timing_${sc.id || orderNum}`,
        severity: 'critical',
        category: 'broken_timing',
        sceneIndex: i,
        orderNumber: orderNum,
        sceneId: sc.id,
        title: `Sahne #${orderNum} — Bozuk zaman aralığı`,
        explanation: `Sahne bitiş süresi (${Number.isFinite(endSec) ? endSec.toFixed(2) : '?'} sn) başlangıç süresinden (${Number.isFinite(startSec) ? startSec.toFixed(2) : '?'} sn) büyük olmalı.`,
        actionHint: "Sahne süresini düzeltin veya Transkript & Plan ekranından bu aralığı yenileyin.",
        canSkip: false,
      });
    }

    // 3. Adjacent boundary gap/overlap check
    if (i > 0) {
      const prevEnd = Number(scenes[i - 1].endSec);
      if (Number.isFinite(startSec) && Number.isFinite(prevEnd)) {
        const diff = Math.abs(startSec - prevEnd);
        if (diff > 1.5) {
          const kindLabel = startSec > prevEnd ? 'boşluk' : 'çakışma';
          issues.push({
            id: `timing_gap_${sc.id || orderNum}`,
            severity: 'critical',
            category: 'timing_gap',
            sceneIndex: i,
            orderNumber: orderNum,
            sceneId: sc.id,
            title: `Sahne #${orderNum} — Ciddi zaman ${kindLabel}sı (${diff.toFixed(2)} sn)`,
            explanation: `Önceki sahneyle arasında ${diff.toFixed(2)} saniyelik kopma/çakışma var; render ve ses senkronunu bozar.`,
            actionHint: "Süreyi el ile düzeltin veya Transkript & Plan'dan 'Aralık Yenile' çalıştırın.",
            canSkip: false,
          });
        } else if (diff > 0.6) {
          issues.push({
            id: `moderate_boundary_${sc.id || orderNum}`,
            severity: 'optional',
            category: 'moderate_drift',
            sceneIndex: i,
            orderNumber: orderNum,
            sceneId: sc.id,
            title: `Sahne #${orderNum} — Orta seviye sınır kayması (${diff.toFixed(2)} sn)`,
            explanation: "İsterseniz 'Aralık Yenile' yapabilirsiniz, genelde izleyici fark etmez.",
            actionHint: "İsteğe bağlı: Süreyi ufakçe hizalayın veya doğrudan geçin.",
            canSkip: true,
          });
        } else if (diff > 0.05) {
          issues.push({
            id: `minor_boundary_${sc.id || orderNum}`,
            severity: 'ignore',
            category: 'minor_drift',
            sceneIndex: i,
            orderNumber: orderNum,
            sceneId: sc.id,
            title: `Sahne #${orderNum} — Küçük süre yuvarlaması (${diff.toFixed(2)} sn)`,
            explanation:
              'Nefes payı ve cümle bitişi nedeniyle tamamen normaldir; hiçbir işlem yapmanıza gerek yok.',
            actionHint: 'İşlem gerekmez — güvenle görmezden gelebilirsiniz.',
            canSkip: true,
          });
        }
      }
    }

    // 4. Transcript-anchor drift check (when scene carries startSegIdx)
    if (
      typeof sc.startSegIdx === 'number' &&
      Number.isInteger(sc.startSegIdx) &&
      sc.startSegIdx >= 0 &&
      sc.startSegIdx < transcript.length &&
      Number.isFinite(startSec)
    ) {
      const anchorSec = Number(transcript[sc.startSegIdx].startSec);
      if (Number.isFinite(anchorSec)) {
        const drift = Math.abs(startSec - anchorSec);
        if (drift > 1.5) {
          issues.push({
            id: `critical_drift_${sc.id || orderNum}`,
            severity: 'critical',
            category: 'timing_gap',
            sceneIndex: i,
            orderNumber: orderNum,
            sceneId: sc.id,
            title: `Sahne #${orderNum} — Ciddi transkript kayması (${drift.toFixed(2)} sn)`,
            explanation:
              'Sahne başlangıcı bağlı olduğu transkript cümlesinden 1.5 saniyeden fazla kaymış; görüntü anlatımdan erken/geç gelebilir.',
            actionHint: "Transkript & Plan ekranında bu aralık için 'Aralık Yenile' çalıştırın.",
            canSkip: false,
          });
        } else if (drift > 0.6) {
          issues.push({
            id: `moderate_drift_${sc.id || orderNum}`,
            severity: 'optional',
            category: 'moderate_drift',
            sceneIndex: i,
            orderNumber: orderNum,
            sceneId: sc.id,
            title: `Sahne #${orderNum} — Orta seviye transkript kayması (${drift.toFixed(2)} sn)`,
            explanation: "İsterseniz 'Aralık Yenile' yapabilirsiniz, genelde izleyici fark etmez.",
            actionHint: "İsteğe bağlı: 'Aralık Yenile' yapabilir veya doğrudan geçebilirsiniz.",
            canSkip: true,
          });
        } else if (drift > 0.05) {
          issues.push({
            id: `minor_drift_${sc.id || orderNum}`,
            severity: 'ignore',
            category: 'minor_drift',
            sceneIndex: i,
            orderNumber: orderNum,
            sceneId: sc.id,
            title: `Sahne #${orderNum} — Küçük Deepgram cümle kayması (${drift.toFixed(2)} sn)`,
            explanation:
              'Nefes payı ve cümle bitişi nedeniyle tamamen normaldir; hiçbir işlem yapmanıza gerek yok.',
            actionHint: 'İşlem gerekmez — güvenle görmezden gelebilirsiniz.',
            canSkip: true,
          });
        }
      }
    }

    // 5. Duration checks: static > 18.5s (critical), single-piece > 26s (critical), dynamic/multi-clip 18.5-26s (optional)
    const clipCount = Array.isArray(sc.videoClips)
      ? sc.videoClips.filter((c) => Boolean(normalizeRelPath(c?.path))).length
      : 0;
    const isMultiClip = clipCount >= 2;

    if (isStatic && durationSec > 18.5) {
      issues.push({
        id: `long_static_${sc.id || orderNum}`,
        severity: 'critical',
        category: 'long_static',
        sceneIndex: i,
        orderNumber: orderNum,
        sceneId: sc.id,
        title: `Sahne #${orderNum} — Uzun statik görsel (${durationSec.toFixed(1)} sn)`,
        explanation:
          '18.5 saniyeden uzun sabit görsellerde belgesel temposu belirgin biçimde düşer ve ekran durağan kalır.',
        actionHint:
          "Sahneyi 'Animasyon (Canlanan Fotoğraf)' tipine çevirin, süreyi kısaltın veya aralığı bölün.",
        canSkip: false,
      });
    } else if (durationSec > 26 && !isMultiClip && mediaType !== 'motion_graphic') {
      issues.push({
        id: `giant_scene_${sc.id || orderNum}`,
        severity: 'critical',
        category: 'giant_scene',
        sceneIndex: i,
        orderNumber: orderNum,
        sceneId: sc.id,
        title: `Sahne #${orderNum} — Dev tek parça sahne (${durationSec.toFixed(1)} sn)`,
        explanation:
          '26 saniyeyi aşan tek parça sahneler belgesel ritmini ağırlaştırır ve genellikle planlama aşamasında birleşmiş bloklardır.',
        actionHint:
          "Transkript & Plan'dan bu aralığı 'Aralık Yenile' ile bölün veya 2+ klip ile zenginleştirin.",
        canSkip: false,
      });
    } else if (!isStatic && durationSec > 18.5 && (durationSec <= 26 || isMultiClip || mediaType === 'motion_graphic')) {
      issues.push({
        id: `long_dynamic_${sc.id || orderNum}`,
        severity: 'optional',
        category: 'long_dynamic',
        sceneIndex: i,
        orderNumber: orderNum,
        sceneId: sc.id,
        title: `Sahne #${orderNum} — Uzun ${isMultiClip ? 'çoklu klip' : typeLabel.toLowerCase()} sahnesi (${durationSec.toFixed(1)} sn)`,
        explanation:
          'Sahne 18.5–26 sn aralığında ancak animasyon veya çoklu klip içerdiği için izlenebilirlik korunur; dilerseniz tempoyu hızlandırmak için kısaltabilirsiniz.',
        actionHint: 'Geçilebilir; daha sık sahne değişimi isterseniz süreyi daraltabilirsiniz.',
        canSkip: true,
      });
    }

    // 6. Short stock_video check (total clip duration < 78% of scene duration)
    if (mediaType === 'stock_video' && durationSec > 0 && Array.isArray(sc.videoClips) && sc.videoClips.length > 0) {
      const knownClips = sc.videoClips.filter(
        (c) => typeof c?.durationSec === 'number' && Number.isFinite(c.durationSec) && c.durationSec > 0
      );
      if (knownClips.length === sc.videoClips.length && knownClips.length > 0) {
        const totalClipDur = knownClips.reduce((sum, c) => sum + Number(c.durationSec || 0), 0);
        if (totalClipDur < durationSec * 0.78) {
          stats.shortStockVideoCount += 1;
          issues.push({
            id: `short_stock_${sc.id || orderNum}`,
            severity: 'optional',
            category: 'short_video_clip',
            sceneIndex: i,
            orderNumber: orderNum,
            sceneId: sc.id,
            title: `Sahne #${orderNum} — Kısa stok video (${totalClipDur.toFixed(1)} sn / ${durationSec.toFixed(1)} sn)`,
            explanation:
              "Render motoru 0.74x + tpad ile kurtarır; isterseniz '🔗 Kısa Videolara 2. Klip Ekle' ile daha akıcı yapabilir veya direkt geçebilirsiniz.",
            actionHint:
              "İsteğe bağlı: Zaman Çizelgesinde '🔗 Kısa Videolara 2. Klip Ekle' butonuna tıklayın veya geçin.",
            canSkip: true,
          });
        }
      }
    }
  }

  // 7. Locked chapter title boundary rounding notes (<= 0.5s -> ignore)
  if (chapters.length > 0 && scenes.length > 0) {
    for (let cIdx = 0; cIdx < chapters.length; cIdx++) {
      const ch = chapters[cIdx];
      const chSec = Number(ch.startSec);
      if (!Number.isFinite(chSec)) continue;
      let nearestDiff = Infinity;
      let nearestSceneIdx = -1;
      for (let sIdx = 0; sIdx < scenes.length; sIdx++) {
        const d = Math.abs(Number(scenes[sIdx].startSec) - chSec);
        if (d < nearestDiff) {
          nearestDiff = d;
          nearestSceneIdx = sIdx;
        }
      }
      if (nearestSceneIdx >= 0 && nearestDiff > 0.02 && nearestDiff <= 0.5) {
        const sc = scenes[nearestSceneIdx];
        const orderNum = Number(sc.orderNumber) || nearestSceneIdx + 1;
        issues.push({
          id: `chapter_round_${ch.id || cIdx}`,
          severity: 'ignore',
          category: 'chapter_boundary',
          sceneIndex: nearestSceneIdx,
          orderNumber: orderNum,
          sceneId: sc.id,
          title: `Bölüm Başlığı "${ch.title}" — Kilitli geçiş yuvarlaması (${nearestDiff.toFixed(2)} sn)`,
          explanation:
            'Kilitli bölüm başlığı geçişleri veya 0.5 sn altı yuvarlamalar tamamen normaldir; hiçbir işlem yapmanıza gerek yok.',
          actionHint: 'İşlem gerekmez — bölüm başlığı zamanı kilitli şekilde korunur.',
          canSkip: true,
        });
      }
    }
  }

  const critical = issues.filter((it) => it.severity === 'critical');
  const optional = issues.filter((it) => it.severity === 'optional');
  const ignore = issues.filter((it) => it.severity === 'ignore');

  return {
    issues,
    critical,
    optional,
    ignore,
    counts: {
      critical: critical.length,
      optional: optional.length,
      ignore: ignore.length,
      total: issues.length,
    },
    stats,
  };
}

const TIMING_CRITICAL_CATEGORIES = new Set<QualityIssueCategory>([
  'broken_timing',
  'timing_gap',
  'long_static',
  'giant_scene',
]);

/**
 * Evaluates the 5 flexible production workflow steps from current project state,
 * picks the most logical `recommendedStepId`, and explains what is already ready vs skippable.
 */
export function computeWorkflowSteps(snapshot: WorkflowProjectSnapshot): WorkflowGuideEvaluation {
  const audit = auditProjectQuality(snapshot);
  const scenes = Array.isArray(snapshot.scenes) ? snapshot.scenes : [];
  const transcript = Array.isArray(snapshot.transcriptSegments) ? snapshot.transcriptSegments : [];
  const chapters = Array.isArray(snapshot.chapterTitles) ? snapshot.chapterTitles : [];
  const selective = Array.isArray(snapshot.selectiveSubtitles) ? snapshot.selectiveSubtitles : [];
  const preprodPlanCount = Math.max(0, Number(snapshot.preprodScenePlanCount) || 0);

  const hasAudio = Boolean(snapshot.audioFileName?.trim()) || Number(snapshot.totalAudioDuration || 0) > 0;
  const wordCount = countWords(transcript);
  const hasTranscript = transcript.length > 0;
  const hasTimelineScenes = scenes.length > 0;
  const effectiveDuration = Math.max(
    Number(snapshot.totalAudioDuration || 0),
    audit.stats.totalDurationSec,
    transcript.reduce((m, s) => Math.max(m, Number(s.endSec) || 0), 0)
  );

  // Step 1: Ses, Transkript & Bölüm Başlıkları
  const step1Done = hasTranscript || (hasTimelineScenes && hasAudio);
  const step1Details: string[] = [];
  if (snapshot.audioFileName?.trim()) {
    step1Details.push(
      `Ses dosyası: ${snapshot.audioFileName.trim()}${effectiveDuration > 0 ? ` (${formatSecShort(effectiveDuration)})` : ''}`
    );
  } else if (effectiveDuration > 0) {
    step1Details.push(`Toplam süre tanımlı: ${formatSecShort(effectiveDuration)}`);
  } else {
    step1Details.push('Henüz ses dosyası veya .SRT yüklenmemiş.');
  }
  if (hasTranscript) {
    step1Details.push(`Transkript hazır: ${transcript.length} segment (~${wordCount} kelime)`);
  }
  if (chapters.length > 0) {
    step1Details.push(`Kilitli bölüm başlıkları hazır: ${chapters.length} başlık`);
  }
  if (selective.length > 0) {
    step1Details.push(`Seçme altyazı hazır: ${selective.length} satır`);
  }

  // Step 2: Sahne Planı & Zamanlama Denetimi
  const timingCriticalCount = audit.critical.filter((it) =>
    TIMING_CRITICAL_CATEGORIES.has(it.category)
  ).length;
  const step2HasScenes = hasTimelineScenes;
  const step2Done = step2HasScenes && timingCriticalCount === 0;
  const step2Details: string[] = [];
  if (hasTimelineScenes) {
    step2Details.push(
      `Zaman çizelgesinde ${scenes.length} sahne mevcut (toplam ${formatSecShort(effectiveDuration)})`
    );
    step2Details.push(
      `Uyarı özeti: 🔴 ${audit.counts.critical} Kritik · 🟡 ${audit.counts.optional} İsteğe Bağlı · 🟢 ${audit.counts.ignore} Önemsiz`
    );
  } else if (preprodPlanCount > 0) {
    step2Details.push(
      `Ön Hazırlıkta ${preprodPlanCount} sahnelik plan mevcut — Zaman Çizelgesine aktarılmayı bekliyor.`
    );
  } else {
    step2Details.push('Henüz sahne planı oluşturulmamış.');
  }

  // Step 3: Görsel & Medya Kürasyonu
  const {
    readyMediaScenes,
    totalScenes,
    missingMediaScenes,
    missingAiImageCount,
    missingAiVideoCount,
    missingStockCount,
    shortStockVideoCount,
    totalMotionScenes,
    renderedMotionScenes,
    unrenderedMotionScenes,
    customHtmlScenes,
  } = audit.stats;

  // Exclude unrendered motion from Step 3 count so Step 3 focuses on visual/stock/AI media and Step 4 on motion rendering
  const nonMotionTotal = totalScenes - totalMotionScenes;
  const nonMotionMissing = missingAiImageCount + missingAiVideoCount + missingStockCount;
  const nonMotionReady = Math.max(0, nonMotionTotal - nonMotionMissing);
  const step3Done = hasTimelineScenes && nonMotionMissing === 0;
  const step3Details: string[] = [];
  if (hasTimelineScenes) {
    step3Details.push(`Genel medya durumu: ${readyMediaScenes}/${totalScenes} sahne hazır`);
    if (nonMotionTotal > 0) {
      step3Details.push(`Görsel & video sahneleri: ${nonMotionReady}/${nonMotionTotal} hazır`);
    }
    if (missingAiImageCount > 0 || missingAiVideoCount > 0) {
      step3Details.push(
        `Eksik YZ medya: ${missingAiImageCount} YZ Resim${missingAiVideoCount > 0 ? `, ${missingAiVideoCount} YZ Video` : ''}`
      );
    }
    if (missingStockCount > 0) {
      step3Details.push(`Eksik doğal stok sahnesi: ${missingStockCount} sahne`);
    }
    if (shortStockVideoCount > 0) {
      step3Details.push(
        `İsteğe bağlı 2. klip adayı: ${shortStockVideoCount} kısa Doğal Video sahnesi (geçilebilir)`
      );
    }
  } else {
    step3Details.push('Sahne planı oluşturulduktan sonra medya eşleştirme açılır.');
  }

  // Step 4: Animasyon & Metin Kontrolü
  const step4Done = hasTimelineScenes && unrenderedMotionScenes === 0;
  const step4Details: string[] = [];
  if (hasTimelineScenes) {
    if (totalMotionScenes === 0) {
      step4Details.push('Bu projede animasyon (motion_graphic) sahnesi bulunmuyor.');
    } else {
      step4Details.push(`Render edilmiş animasyon: ${renderedMotionScenes}/${totalMotionScenes} hazır`);
      if (unrenderedMotionScenes > 0) {
        step4Details.push(`Render bekleyen animasyon: ${unrenderedMotionScenes} sahne`);
      }
      if (customHtmlScenes > 0) {
        step4Details.push(
          `Özel HTML animasyon (custom_html): ${customHtmlScenes} sahne — kolay metin düzenleyiciyle yazıları anında güncelleyebilirsiniz.`
        );
      }
    }
  } else {
    step4Details.push('Animasyon sahneleri plan oluşturulduktan sonra burada görünür.');
  }

  // Step 5: 1080p Final Render & Dışa Aktarım
  const readyForFinalRender = hasTimelineScenes && audit.counts.critical === 0;
  const firstBlockingStepTitle =
    timingCriticalCount > 0
      ? '2. Sahne Planı & Zamanlama Denetimi'
      : nonMotionMissing > 0
        ? '3. Görsel & Medya Kürasyonu'
        : unrenderedMotionScenes > 0
          ? '4. Animasyon & Metin Kontrolü'
          : '1. Ses, Transkript & Bölüm Başlıkları';

  const step5Details: string[] = [];
  if (!hasTimelineScenes) {
    step5Details.push('Final render için önce sahne zaman çizelgesi oluşturulmalı.');
  } else if (readyForFinalRender) {
    step5Details.push(`Tüm ${totalScenes} sahne render için hazır (0 kritik engel).`);
    if (audit.counts.optional > 0) {
      step5Details.push(
        `${audit.counts.optional} isteğe bağlı iyileştirme mevcut — dilerseniz görmezden gelip doğrudan render alabilirsiniz.`
      );
    }
    step5Details.push('Intel QSV / Lokal FFmpeg ile çalışır — Colab gerekmez.');
  } else {
    step5Details.push(`${audit.counts.critical} kritik engel final render öncesi tamamlanmalı.`);
    step5Details.push(`Önce dönülmesi gereken adım: ${firstBlockingStepTitle}`);
  }

  // Determine the single most logical next step (`recommendedStepId`)
  let recommendedStepId: WorkflowStepId;
  if (!step1Done) {
    recommendedStepId = 'audio_transcript';
  } else if (!step2Done) {
    recommendedStepId = 'scene_plan';
  } else if (!step3Done) {
    recommendedStepId = 'media_curation';
  } else if (!step4Done) {
    recommendedStepId = 'motion_review';
  } else {
    recommendedStepId = 'final_render';
  }

  const resolveStatus = (
    id: WorkflowStepId,
    isDone: boolean,
    isBlockedByPrereq: boolean,
    isOptionalOnly = false
  ): WorkflowStepStatus => {
    if (id === recommendedStepId) return 'recommended';
    if (isDone) return 'completed';
    if (isBlockedByPrereq) return 'blocked';
    if (isOptionalOnly) return 'optional';
    return 'blocked';
  };

  const steps: WorkflowStepEvaluation[] = [
    {
      id: 'audio_transcript',
      stepNumber: 1,
      title: 'Ses, Transkript & Bölüm Başlıkları',
      shortTitle: 'Ses & Transkript',
      description:
        'Anlatıcı ses dosyasını (.mp3/.wav) veya hazır .SRT transkriptini yükleyin, isterseniz bölüm başlıkları ve seçme altyazıları hazırlayın.',
      status: resolveStatus('audio_transcript', step1Done, false),
      needsColab: false,
      colabBadgeLabel: '🟢 Colab Gerekmez (Lokal / Deepgram)',
      colabNote: 'Bu adım tamamen lokal veya Deepgram API ile çalışır; Colab GPU açmanıza gerek yoktur.',
      summary: step1Done
        ? `Ses/transkript verileri hazır (${transcript.length} segment${chapters.length > 0 ? `, ${chapters.length} bölüm başlığı` : ''}). Bu dosyalar zaten oluşturulmuş, isterseniz atlayıp sonraki adıma geçebilirsiniz.`
        : 'Başlamak için anlatıcı ses dosyanızı veya hazır .SRT transkriptinizi yükleyin.',
      details: step1Details,
      canSkip: step1Done,
      skipMessage: step1Done
        ? 'Bu adım zaten tamamlanmış — isterseniz gönül rahatlığıyla atlayabilirsiniz.'
        : undefined,
      targetNav: {
        view: 'transcribe',
        actionLabel: step1Done ? 'Transkript & Plan Ekranını Aç' : 'Ses / Transkript Yükle',
      },
    },
    {
      id: 'scene_plan',
      stepNumber: 2,
      title: 'Sahne Planı & Zamanlama Denetimi',
      shortTitle: 'Sahne Planı',
      description:
        'Transkriptten hibrit sahne planını üretin, zamanlama akışını ve 3 seviyeli kayma/süre özetini kontrol edin.',
      status: resolveStatus('scene_plan', step2Done, !step1Done && !hasTimelineScenes),
      needsColab: 'only_if_generating',
      colabBadgeLabel: step2HasScenes
        ? '🟢 Colab Gerekmez (Plan Hazır)'
        : '🟣 Colab veya Gemini Gerekir (Sadece Üretimde)',
      colabNote: step2HasScenes
        ? 'Sahne planınız zaten hazır. Yeni plan üretmediğiniz veya Aralık Yenile çalıştırmadığınız sürece Colab açmanıza gerek yok.'
        : 'Sıfırdan sahne planı üretirken Gemini veya Colab LLM kullanılır; sonrasında Colab’ı kapatabilirsiniz.',
      summary: step2Done
        ? `${scenes.length} sahnelik plan hazır (${formatSecShort(effectiveDuration)} · 🔴 ${audit.counts.critical} Kritik · 🟡 ${audit.counts.optional} İsteğe Bağlı · 🟢 ${audit.counts.ignore} Önemsiz).`
        : hasTimelineScenes
          ? `${scenes.length} sahne mevcut ancak ${timingCriticalCount} kritik zamanlama/süre uyarısı var (🔴 ${audit.counts.critical} Kritik · 🟡 ${audit.counts.optional} İsteğe Bağlı · 🟢 ${audit.counts.ignore} Önemsiz).`
          : preprodPlanCount > 0
            ? `Ön Hazırlıkta ${preprodPlanCount} sahnelik plan hazır; Zaman Çizelgesine aktarıp devam edebilirsiniz.`
            : 'Transkriptten sahne planı oluşturun ve zaman çizelgesine aktarın.',
      details: step2Details,
      canSkip: step2Done || (hasTimelineScenes && timingCriticalCount === 0),
      skipMessage: step2Done
        ? 'Sahne planı ve zamanlama dengeli — bu adımı güvenle atlayabilirsiniz.'
        : undefined,
      targetNav: {
        view: hasTimelineScenes ? 'editor' : 'transcribe',
        ...(hasTimelineScenes ? { step: 2 as const } : {}),
        actionLabel: hasTimelineScenes
          ? 'Zaman Çizelgesini Aç'
          : preprodPlanCount > 0
            ? 'Planı Zaman Çizelgesine Aktar'
            : 'Sahne Planı Üretmeye Git',
      },
    },
    {
      id: 'media_curation',
      stepNumber: 3,
      title: 'Görsel & Medya Kürasyonu',
      shortTitle: 'Medya Kürasyonu',
      description:
        'Doğal video/resim sahnelerini Kendi Arşivim ve stok kaynaklardan doldurun, eksik YZ görsellerini tamamlayın; dilerseniz kısa videolara 2. klip ekleyin.',
      status: resolveStatus(
        'media_curation',
        step3Done,
        !hasTimelineScenes || nonMotionMissing > 0,
        step3Done && shortStockVideoCount > 0
      ),
      needsColab: 'optional',
      colabBadgeLabel: step3Done
        ? '🟢 Colab Gerekmez (Medyalar Hazır)'
        : '🟣 Colab Opsiyonel (AI Küratör İçin)',
      colabNote: step3Done
        ? 'Tüm görsel ve video medyaları sahnelere bağlı. Colab gerekmeden ilerleyebilirsiniz.'
        : 'Manuel seçim ve arşiv taraması lokaldir; yalnızca AI Küratör/Vision hakem kullanacaksanız Gemini veya Colab gerekir.',
      summary: !hasTimelineScenes
        ? 'Önce sahne planı oluşturun; ardından sahnelerin görsel ve video medyaları burada eşleştirilir.'
        : step3Done
          ? shortStockVideoCount > 0
            ? `Tüm görsel & video sahneleri hazır (${nonMotionReady}/${nonMotionTotal}). ${shortStockVideoCount} kısa video için 2. klip isteğe bağlıdır; dilerseniz bu adımı atlayabilirsiniz.`
            : `Tüm görsel & video medyaları hazır (${nonMotionReady}/${nonMotionTotal}) — bu adımı atlayabilirsiniz.`
          : `${nonMotionReady}/${nonMotionTotal} medya hazır; ${nonMotionMissing} sahnede eksik medya bulunuyor.`,
      details: step3Details,
      canSkip: step3Done,
      skipMessage: step3Done
        ? 'Tüm zorunlu görsel ve stok medyalar tamam — isterseniz doğrudan sonraki adıma geçebilirsiniz.'
        : undefined,
      targetNav: {
        view: 'editor',
        step: 2,
        actionLabel: step3Done ? 'Medyaları İncele (Adım 2)' : 'Eksik Medyaları Tamamla',
      },
    },
    {
      id: 'motion_review',
      stepNumber: 4,
      title: 'Animasyon & Metin Kontrolü',
      shortTitle: 'Animasyonlar',
      description:
        'Motion graphic (animasyon) sahnelerini 1080p MP4 olarak render edin ve özel HTML (custom_html) animasyonların ekrandaki yazılarını kontrol edin.',
      status: resolveStatus('motion_review', step4Done, !hasTimelineScenes || unrenderedMotionScenes > 0),
      needsColab: false,
      colabBadgeLabel: '🟢 Colab Gerekmez (Lokal Motor)',
      colabNote:
        'Animasyon render motoru (Playwright/FFmpeg) ve kolay metin düzenleyici tamamen bilgisayarınızda çalışır; Colab kredisi harcamaz.',
      summary: !hasTimelineScenes
        ? 'Sahne planı oluşturulduktan sonra animasyon sahneleri burada listelenir.'
        : totalMotionScenes === 0
          ? 'Bu projede animasyon sahnesi yok; bu adımı atlayıp doğrudan Final Render adımına geçebilirsiniz.'
          : step4Done
            ? `Tüm animasyonlar render edilmiş (${renderedMotionScenes}/${totalMotionScenes} hazır)${customHtmlScenes > 0 ? ` · ${customHtmlScenes} özel HTML sahnesinde kolay metin düzenleyici kullanılabilir` : ''}.`
            : `${renderedMotionScenes}/${totalMotionScenes} animasyon hazır; ${unrenderedMotionScenes} animasyon sahnesi render bekliyor.`,
      details: step4Details,
      canSkip: step4Done,
      skipMessage: step4Done
        ? 'Tüm animasyonlar hazır — yazı değişikliği yapmayacaksanız bu adımı atlayabilirsiniz.'
        : undefined,
      targetNav: {
        view: 'editor',
        step: 2,
        actionLabel: unrenderedMotionScenes > 0 ? 'Animasyonları Render Et (Adım 2)' : 'Animasyonları Kontrol Et',
      },
    },
    {
      id: 'final_render',
      stepNumber: 5,
      title: '1080p Final Render & Dışa Aktarım',
      shortTitle: 'Final Render',
      description:
        'Ses, altyazı, bölüm başlıkları, SFX ve tüm sahneleri birleştirerek final 1080p belgesel MP4 dosyasını oluşturun.',
      status: readyForFinalRender
        ? 'recommended'
        : resolveStatus('final_render', false, true),
      needsColab: false,
      colabBadgeLabel: '🟢 Colab Gerekmez (Intel QSV Lokal)',
      colabNote:
        'Final 1080p render tamamen lokal donanımınızla (Intel QSV / FFmpeg) çalışır — Colab’ı güvenle kapatabilirsiniz.',
      summary: readyForFinalRender
        ? "🟢 Final Render'a Hazır! (Intel QSV Lokal — Colab gerekmez)"
        : !hasTimelineScenes
          ? 'Final render için önce sahne planı ve medyaların hazırlanması gerekir.'
          : `Final render öncesi ${audit.counts.critical} kritik engel var — önce "${firstBlockingStepTitle}" adımını tamamlayın.`,
      details: step5Details,
      canSkip: false,
      targetNav: {
        view: 'editor',
        step: 3,
        actionLabel: readyForFinalRender ? 'Final Render Ekranına Git' : 'Dışa Aktar Ekranını Görüntüle',
      },
    },
  ];

  const completedCount = steps.filter((s) => s.status === 'completed').length;

  return {
    audit,
    steps,
    recommendedStepId,
    completedCount,
    totalSteps: 5,
    readyForFinalRender,
  };
}
