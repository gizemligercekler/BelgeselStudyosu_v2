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
  unresolvedShortStockVideoCount: number;
  missingMotionBackdropCount: number;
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

export type AutopilotTaskId =
  | 'prepare_omni_video_jobs'
  | 'fix_timing'
  | 'fetch_missing_stock'
  | 'fill_short_video_clips'
  | 'generate_missing_ai_images'
  | 'render_missing_animations'
  | 'generate_omni_videos';

export interface AutopilotTask {
  id: AutopilotTaskId;
  order: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  title: string;
  shortTitle: string;
  description: string;
  count: number;
  unitLabel: string;
  needsLlm: boolean;
  engineLabel: string;
  sceneIds: string[];
  sceneOrders: number[];
}

export function createPrepareOmniVideoJobsTask(
  maxClips: number,
  durationSec: number
): AutopilotTask {
  const safeMaxClips = Math.max(1, Math.min(10, Math.round(maxClips || 8)));
  const safeDuration = Math.max(5, Math.min(15, Math.round(durationSec || 8)));
  return {
    id: 'prepare_omni_video_jobs',
    order: 0,
    title: 'Altın Sahneleri Seç & video_jobs.json Hazırla (LLM-İlk)',
    shortTitle: 'Omni Prompt Hazırlığı (LLM)',
    description: `Görsel indirme başlamadan önce en güçlü ${safeMaxClips} altın sahne seçilip video_jobs.json (~20 sn) üretilir; bitince Colab güvenle kapatılabilir.`,
    count: safeMaxClips,
    unitLabel: `${safeMaxClips} sahne (${safeDuration} sn)`,
    needsLlm: true,
    engineLabel: 'AI Video Yönetmeni (Colab / Gemini)',
    sceneIds: [],
    sceneOrders: [],
  };
}

export function createOmniVideoAutopilotTask(
  maxClips: number,
  durationSec: number,
  options?: { pendingExistingCount?: number; hasReadyJobsFile?: boolean }
): AutopilotTask {
  const safeMaxClips = Math.max(1, Math.min(10, Math.round(maxClips || 8)));
  const safeDuration = Math.max(5, Math.min(15, Math.round(durationSec || 8)));
  const pendingExisting =
    typeof options?.pendingExistingCount === 'number' && options.pendingExistingCount > 0
      ? options.pendingExistingCount
      : null;
  const count = pendingExisting ?? safeMaxClips;
  const hasReadyJobs = Boolean(options?.hasReadyJobsFile && pendingExisting !== null);

  return {
    id: 'generate_omni_videos',
    order: 6,
    title: 'Altın Sahneleri AI Videosuna Çevir (Omni 1.2 Flash)',
    shortTitle: 'Omni AI Videoları',
    description: hasReadyJobs
      ? `Mevcut video_jobs.json içindeki ${count} bekleyen sahne AI Studio Gemini Omni 1.2 Flash (1080p · ${safeDuration} sn) ile üretilecek.`
      : `En güçlü ${safeMaxClips} altın sahne seçilip AI Studio Gemini Omni 1.2 Flash (1080p · ${safeDuration} sn) ile AI videosuna dönüştürülecek.`,
    count,
    unitLabel: `${count} video (${safeDuration} sn · 1080p)`,
    needsLlm: !hasReadyJobs,
    engineLabel: 'AI Studio · Omni 1.2 Flash',
    sceneIds: [],
    sceneOrders: [],
  };
}

export interface AutopilotOmniPolicy {
  aiVideoRatioPct: number;
  allowed: boolean;
  effectiveIncludeOmni: boolean;
  recommendedMaxClips: number;
  blockedReason: string | null;
}

/**
 * v5.2.5 Strict %0 Omni AI Video Shield:
 * When `sceneRatios.ai_video <= 0`, Autopilot MUST NEVER auto-enable, prepare, or download
 * Omni 1.2 Flash videos — even if an old toggle state or stale `video_jobs.json` exists.
 * When `ai_video > 0`, computes a proportional recommended clip target (clamped to 1..10).
 */
export function resolveAutopilotOmniPolicy(
  sceneRatios: Partial<Record<string, number>> | null | undefined,
  sceneCount: number,
  requestedIncludeOmni?: boolean
): AutopilotOmniPolicy {
  const rawVal = sceneRatios && typeof sceneRatios.ai_video === 'number'
    ? sceneRatios.ai_video
    : 10;
  const aiVideoRatioPct = Number.isFinite(rawVal) ? Math.max(0, Math.round(rawVal)) : 10;
  if (aiVideoRatioPct <= 0) {
    return {
      aiVideoRatioPct: 0,
      allowed: false,
      effectiveIncludeOmni: false,
      recommendedMaxClips: 0,
      blockedReason:
        "Ayarlar'da YZ Video %0 seçili — Otopilot otomatik Omni 1.2 Flash videosu üretmez ve indirmez.",
    };
  }
  const safeCount = Math.max(0, Math.floor(Number(sceneCount) || 0));
  const recommendedMaxClips =
    safeCount > 0
      ? Math.max(1, Math.min(10, Math.round((safeCount * aiVideoRatioPct) / 100)))
      : 6;
  return {
    aiVideoRatioPct,
    allowed: true,
    effectiveIncludeOmni: requestedIncludeOmni !== undefined ? Boolean(requestedIncludeOmni) : true,
    recommendedMaxClips,
    blockedReason: null,
  };
}

/**
 * v4.9.0 Zero-Waste LLM-First Autopilot Plan Builder + v5.2.5 Strict %0 Shield:
 * When Omni AI Video is enabled (AND `aiVideoRatioPct` is not 0) and `video_jobs.json` does not yet exist with pending jobs,
 * inserts `prepare_omni_video_jobs` at Step 1 (index 0, BEFORE any image/media downloads)
 * so Colab/Hydrogen finishes all LLM work in ~20s and can be shut down immediately,
 * while `generate_omni_videos` runs at the end with 0-LLM (`needsLlm: false`).
 */
export function buildAutopilotPlanWithOmni(
  basePlan: AutopilotPlan,
  options: {
    includeOmniVideo: boolean;
    sceneCount: number;
    maxClips: number;
    durationSec: number;
    aiVideoRatioPct?: number;
    hasReadyJobsFile?: boolean;
    pendingExistingCount?: number;
  }
): AutopilotPlan {
  if (typeof options.aiVideoRatioPct === 'number' && options.aiVideoRatioPct <= 0) {
    return basePlan;
  }
  if (!options.includeOmniVideo || options.sceneCount <= 0) {
    return basePlan;
  }

  const hasReadyJobs = Boolean(
    options.hasReadyJobsFile &&
      typeof options.pendingExistingCount === 'number' &&
      options.pendingExistingCount > 0
  );

  const alreadyHasPrepare = basePlan.tasks.some((t) => t.id === 'prepare_omni_video_jobs');
  const alreadyHasOmni = basePlan.tasks.some((t) => t.id === 'generate_omni_videos');
  const tasks: AutopilotTask[] = [...basePlan.tasks];

  let addedItems = 0;

  if (!hasReadyJobs && !alreadyHasPrepare) {
    const prepTask = createPrepareOmniVideoJobsTask(options.maxClips, options.durationSec);
    tasks.unshift(prepTask);
    addedItems += prepTask.count;
  }

  if (!alreadyHasOmni) {
    const omniTask = createOmniVideoAutopilotTask(options.maxClips, options.durationSec, {
      hasReadyJobsFile: hasReadyJobs,
      pendingExistingCount: options.pendingExistingCount,
    });
    // Because prepare_omni_video_jobs runs first (or video_jobs.json already exists),
    // the video rendering step itself requires 0 LLM!
    const zeroLlmOmniTask: AutopilotTask = {
      ...omniTask,
      needsLlm: false,
    };
    tasks.push(zeroLlmOmniTask);
    addedItems += zeroLlmOmniTask.count;
  }

  const llmTaskTitles = tasks.filter((t) => t.needsLlm).map((t) => t.title);
  return {
    ...basePlan,
    tasks,
    totalTaskCount: tasks.length,
    totalAffectedItems: basePlan.totalAffectedItems + addedItems,
    needsLlm: llmTaskTitles.length > 0,
    llmTaskTitles,
    summaryHeadline:
      basePlan.tasks.length > 0
        ? `${basePlan.summaryHeadline} + Omni AI Video (LLM-İlk)`
        : `${options.pendingExistingCount && hasReadyJobs ? options.pendingExistingCount : Math.max(1, Math.min(10, Math.round(options.maxClips || 8)))} altın sahne Omni 1.2 Flash AI videosuna çevrilecek`,
  };
}

export interface AutopilotPlan {
  tasks: AutopilotTask[];
  alreadyDoneSummaries: string[];
  totalTaskCount: number;
  totalAffectedItems: number;
  needsLlm: boolean;
  llmTaskTitles: string[];
  summaryHeadline: string;
}

export interface WorkflowGuideEvaluation {
  audit: QualityAuditResult;
  autopilotPlan: AutopilotPlan;
  autopilotTasks: AutopilotTask[];
  recommendedAutopilotCta: string | null;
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

function isMotionSceneMissingAiBackdrop(sc: TimelineScene): boolean {
  if (resolveMediaTypeKey(sc) !== 'motion_graphic') return false;
  const data = sc.motionSpec?.data;
  if (!data || typeof data !== 'object') return false;
  if (data.needsAiBackdrop !== true) return false;
  const imgPath =
    (typeof data.imagePath === 'string' && data.imagePath.trim()) ||
    (typeof data.backgroundImage === 'string' && data.backgroundImage.trim()) ||
    '';
  return !imgPath;
}

function isShortStockVideoChecked(sc: TimelineScene): boolean {
  return Boolean(
    sc.clipBudgetChecked === true ||
      (sc as TimelineScene & { autopilotChecked?: boolean }).autopilotChecked === true
  );
}

function getShortStockVideoCoverage(
  sc: TimelineScene,
  durationSec: number
): { isShort: boolean; totalClipDur: number; clipCount: number } {
  if (resolveMediaTypeKey(sc) !== 'stock_video' || durationSec <= 0) {
    return { isShort: false, totalClipDur: 0, clipCount: 0 };
  }
  const clips = Array.isArray(sc.videoClips) ? sc.videoClips : [];
  if (clips.length === 0) {
    return { isShort: false, totalClipDur: 0, clipCount: 0 };
  }
  const knownClips = clips.filter(
    (c) => typeof c?.durationSec === 'number' && Number.isFinite(c.durationSec) && c.durationSec > 0
  );
  if (knownClips.length !== clips.length || knownClips.length === 0) {
    return { isShort: false, totalClipDur: 0, clipCount: clips.length };
  }
  const totalClipDur = knownClips.reduce((sum, c) => sum + Number(c.durationSec || 0), 0);
  return {
    isShort: totalClipDur < durationSec * 0.78,
    totalClipDur,
    clipCount: clips.length,
  };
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
    unresolvedShortStockVideoCount: 0,
    missingMotionBackdropCount: 0,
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
      if (isMotionSceneMissingAiBackdrop(sc)) {
        stats.missingMotionBackdropCount += 1;
      }
      if (isMotionSceneRendered(sc) && sc.staleMotionBackdrop !== true) {
        stats.renderedMotionScenes += 1;
        stats.readyMediaScenes += 1;
      } else if (isMotionSceneRendered(sc) && sc.staleMotionBackdrop === true) {
        stats.renderedMotionScenes += 1;
        stats.unrenderedMotionScenes += 1;
        stats.readyMediaScenes += 1;
        issues.push({
          id: `stale_motion_${sc.id || orderNum}`,
          severity: 'optional',
          category: 'unrendered_motion',
          sceneIndex: i,
          orderNumber: orderNum,
          sceneId: sc.id,
          title: `Sahne #${orderNum} — Arka plan yenilendi — animasyon tazelenecek`,
          explanation:
            'Bu animasyon sahnesinin arka plan görseli diskteki animasyon MP4 dosyasından daha yeni; güncel görselin görünmesi için yalnızca bu animasyon yeniden render edilecektir.',
          actionHint:
            "Otopilotta 'Animasyonları Render Et / Tazele' adımı yalnızca eksik veya bayat animasyonları 3x paralel tazeler.",
          canSkip: false,
        });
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
    const shortInfo = getShortStockVideoCoverage(sc, durationSec);
    if (shortInfo.isShort) {
      stats.shortStockVideoCount += 1;
      const alreadyChecked = isShortStockVideoChecked(sc);
      if (alreadyChecked) {
        issues.push({
          id: `short_stock_${sc.id || orderNum}`,
          severity: 'ignore',
          category: 'short_video_clip',
          sceneIndex: i,
          orderNumber: orderNum,
          sceneId: sc.id,
          title: `Sahne #${orderNum} — Kısa stok video (otopilot kontrol edildi: ${shortInfo.totalClipDur.toFixed(1)} sn / ${durationSec.toFixed(1)} sn)`,
          explanation:
            'Otopilot arşivde uygun ek klip aradı; uygun klip bulunamadığı için render motoru 0-loop slow-mo + Ken Burns ile koruyacaktır.',
          actionHint: 'İşlem gerekmez — dilerseniz sahne kartından el ile yeni klip seçebilirsiniz.',
          canSkip: true,
        });
      } else {
        stats.unresolvedShortStockVideoCount += 1;
        issues.push({
          id: `short_stock_${sc.id || orderNum}`,
          severity: 'optional',
          category: 'short_video_clip',
          sceneIndex: i,
          orderNumber: orderNum,
          sceneId: sc.id,
          title: `Sahne #${orderNum} — Kısa stok video (${shortInfo.totalClipDur.toFixed(1)} sn / ${durationSec.toFixed(1)} sn)`,
          explanation:
            'Klip süre kapsamı %78 altında; Otopilot bu sahneye otomatik 2./3. klip ekleyebilir veya gerekirse Canlanan Fotoğraf animasyonuna dönüştürebilir.',
          actionHint:
            "🚀 Otopilotu başlatın — kısa videolara 2./3. klip otomatik eklenecektir.",
          canSkip: false,
        });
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

const AUTOPILOT_FIXABLE_TIMING_CATEGORIES = new Set<QualityIssueCategory>([
  'broken_timing',
  'timing_gap',
]);

/**
 * Pure deterministic Autopilot planner: inspects project state and returns ONLY
 * the automated tasks actually needed, in safe execution order:
 * 1. `fix_timing` (0-AI Lokal, needsLlm: false)
 * 2. `fetch_missing_stock` (AI Küratör / Stok, needsLlm: true)
 * 3. `fill_short_video_clips` (2./3. Klip veya Canlanan Fotoğraf, needsLlm: true)
 * 4. `generate_missing_ai_images` (Eksik ai_image veya needsAiBackdrop, AIStudioBot, needsLlm: false)
 * 5. `render_missing_animations` (Lokal Motion Motoru, needsLlm: false)
 */
export function computeAutopilotPlan(
  snapshot: WorkflowProjectSnapshot,
  existingAudit?: QualityAuditResult
): AutopilotPlan {
  const scenes = Array.isArray(snapshot.scenes) ? snapshot.scenes : [];
  if (scenes.length === 0) {
    return {
      tasks: [],
      alreadyDoneSummaries: [],
      totalTaskCount: 0,
      totalAffectedItems: 0,
      needsLlm: false,
      llmTaskTitles: [],
      summaryHeadline: 'Otopilot için önce sahne planı oluşturulmalıdır.',
    };
  }

  const audit = existingAudit ?? auditProjectQuality(snapshot);
  const uploadedNames =
    snapshot.uploadedImageFilenames instanceof Set
      ? snapshot.uploadedImageFilenames
      : new Set(Array.isArray(snapshot.uploadedImageFilenames) ? snapshot.uploadedImageFilenames : []);

  const tasks: AutopilotTask[] = [];
  const alreadyDoneSummaries: string[] = [];

  // 1. fix_timing — Critical broken timing / boundary gap-overlap / >1.5s transcript drift
  const timingIssueSceneIds = new Set<string>();
  const timingIssueOrders = new Set<number>();
  for (const issue of audit.critical) {
    if (!AUTOPILOT_FIXABLE_TIMING_CATEGORIES.has(issue.category)) continue;
    if (issue.sceneId) timingIssueSceneIds.add(issue.sceneId);
    if (typeof issue.orderNumber === 'number') timingIssueOrders.add(issue.orderNumber);
  }
  const timingCount = Math.max(timingIssueSceneIds.size, timingIssueOrders.size);
  if (timingCount > 0) {
    tasks.push({
      id: 'fix_timing',
      order: 1,
      title: `Kritik zaman kaymasını düzelt (${timingCount} sahne)`,
      shortTitle: 'Oto-Senkron & Zamanlama',
      description:
        'Bozuk aralıkları, 1.5 sn üstü sahne kopmalarını ve transkript kaymalarını 0-AI lokal senkron motoruyla hizalar.',
      count: timingCount,
      unitLabel: `${timingCount} kritik kayma`,
      needsLlm: false,
      engineLabel: '0-AI Lokal',
      sceneIds: Array.from(timingIssueSceneIds),
      sceneOrders: Array.from(timingIssueOrders).sort((a, b) => a - b),
    });
  } else {
    alreadyDoneSummaries.push('Zamanlama ve sahne sınırları dengeli');
  }

  // Scan scenes once for tasks 2, 3, 4, 5
  const missingStockIds: string[] = [];
  const missingStockOrders: number[] = [];
  const shortVideoIds: string[] = [];
  const shortVideoOrders: number[] = [];
  const missingAiImageIds: string[] = [];
  const missingAiImageOrders: number[] = [];
  const unrenderedMotionIds: string[] = [];
  const unrenderedMotionOrders: number[] = [];
  let staleMotionCount = 0;
  let totalStockCount = 0;
  let totalStockVideoCount = 0;
  let totalAiImageOrBackdropCount = 0;
  let totalMotionCount = 0;

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const orderNum = Number(sc.orderNumber) || i + 1;
    const sid = sc.id || `scene_${orderNum}`;
    const mediaType = resolveMediaTypeKey(sc);
    const startSec = Number(sc.startSec);
    const endSec = Number(sc.endSec);
    const rawDuration =
      Number.isFinite(startSec) && Number.isFinite(endSec)
        ? endSec - startSec
        : Number(sc.durationSec) || 0;
    const durationSec = Math.max(0, Number.isFinite(rawDuration) ? rawDuration : 0);

    if (mediaType === 'stock_video' || mediaType === 'stock_image' || mediaType === 'stock_photo') {
      totalStockCount += 1;
      if (mediaType === 'stock_video') totalStockVideoCount += 1;
      const ready = isNonMotionMediaReady(sc, mediaType, uploadedNames);
      if (!ready) {
        missingStockIds.push(sid);
        missingStockOrders.push(orderNum);
      } else if (mediaType === 'stock_video') {
        const shortInfo = getShortStockVideoCoverage(sc, durationSec);
        if (shortInfo.isShort && !isShortStockVideoChecked(sc)) {
          shortVideoIds.push(sid);
          shortVideoOrders.push(orderNum);
        }
      }
    } else if (mediaType === 'ai_image') {
      totalAiImageOrBackdropCount += 1;
      if (!isNonMotionMediaReady(sc, mediaType, uploadedNames)) {
        missingAiImageIds.push(sid);
        missingAiImageOrders.push(orderNum);
      }
    } else if (mediaType === 'motion_graphic') {
      totalMotionCount += 1;
      if (isMotionSceneMissingAiBackdrop(sc)) {
        totalAiImageOrBackdropCount += 1;
        missingAiImageIds.push(sid);
        missingAiImageOrders.push(orderNum);
      }
      const isRendered = isMotionSceneRendered(sc);
      const isStale = sc.staleMotionBackdrop === true;
      if (!isRendered || isStale) {
        unrenderedMotionIds.push(sid);
        unrenderedMotionOrders.push(orderNum);
        if (isRendered && isStale) {
          staleMotionCount += 1;
        }
      }
    }
  }

  // 2. fetch_missing_stock
  if (missingStockIds.length > 0) {
    tasks.push({
      id: 'fetch_missing_stock',
      order: 2,
      title: `Eksik doğal medyaları bul (${missingStockIds.length} sahne)`,
      shortTitle: 'Eksik Doğal Medyalar',
      description:
        'Eksik Doğal Video ve Doğal Resim sahnelerini Kendi Arşivim ve Pexels/Pixabay kaynaklarından AI Küratör ile eşleştirir.',
      count: missingStockIds.length,
      unitLabel: `${missingStockIds.length} doğal medya`,
      needsLlm: true,
      engineLabel: 'AI Küratör (Colab / Gemini)',
      sceneIds: missingStockIds,
      sceneOrders: missingStockOrders,
    });
  } else if (totalStockCount > 0) {
    alreadyDoneSummaries.push(`Doğal medya sahneleri tam (${totalStockCount}/${totalStockCount})`);
  }

  // 3. fill_short_video_clips
  if (shortVideoIds.length > 0) {
    tasks.push({
      id: 'fill_short_video_clips',
      order: 3,
      title: `Kısa videolara otomatik 2./3. klip ekle (${shortVideoIds.length} sahne)`,
      shortTitle: 'Kısa Videolara 2./3. Klip',
      description:
        'Süre kapsamı %78 altındaki Doğal Video sahnelerine tekrarsız 2./3. klip ekler; klip bulunamayanları işaretler veya Canlanan Fotoğraf yapar.',
      count: shortVideoIds.length,
      unitLabel: `${shortVideoIds.length} kısa video`,
      needsLlm: true,
      engineLabel: 'AI Küratör (Colab / Gemini)',
      sceneIds: shortVideoIds,
      sceneOrders: shortVideoOrders,
    });
  } else if (totalStockVideoCount > 0) {
    alreadyDoneSummaries.push('Kısa video klip kapsamları tamamlandı');
  }

  // 4. generate_missing_ai_images
  if (missingAiImageIds.length > 0) {
    tasks.push({
      id: 'generate_missing_ai_images',
      order: 4,
      title: `Eksik YZ görsellerini üret (${missingAiImageIds.length} görsel)`,
      shortTitle: 'YZ Görsel Üretimi',
      description:
        'Eksik YZ Resim ve arka plan bekleyen animasyon sahneleri için AIStudioBot üzerinden görselleri üretir ve otomatik senkronize eder.',
      count: missingAiImageIds.length,
      unitLabel: `${missingAiImageIds.length} YZ görsel`,
      needsLlm: false,
      engineLabel: 'AIStudioBot (Chrome)',
      sceneIds: missingAiImageIds,
      sceneOrders: missingAiImageOrders,
    });
  } else if (totalAiImageOrBackdropCount > 0) {
    alreadyDoneSummaries.push('YZ görselleri eksiksiz hazır');
  }

  // 5. render_missing_animations (missing OR stale backdrop motion scenes only)
  if (unrenderedMotionIds.length > 0) {
    const motionTaskTitle =
      staleMotionCount > 0 && staleMotionCount === unrenderedMotionIds.length
        ? `Animasyonları Render Et / Tazele (${staleMotionCount} bayat sahne)`
        : staleMotionCount > 0
          ? `Animasyonları Render Et / Tazele (${unrenderedMotionIds.length} sahne · ${staleMotionCount} bayat)`
          : `Animasyonları Render Et / Tazele (${unrenderedMotionIds.length} sahne)`;
    tasks.push({
      id: 'render_missing_animations',
      order: 5,
      title: motionTaskTitle,
      shortTitle: 'Animasyonları Render Et / Tazele',
      description:
        staleMotionCount > 0
          ? 'Eksik veya arka plan görseli yenilenmiş (bayat) animasyon sahnelerini 3x paralel 1080p MP4 olarak üretir; güncel animasyonlara dokunmaz.'
          : 'Render edilmemiş animasyon (motion_graphic) sahnelerini bilgisayarınızda 3x paralel 1080p 30fps MP4 olarak üretir.',
      count: unrenderedMotionIds.length,
      unitLabel: `${unrenderedMotionIds.length} animasyon`,
      needsLlm: false,
      engineLabel: 'Lokal Motor',
      sceneIds: unrenderedMotionIds,
      sceneOrders: unrenderedMotionOrders,
    });
  } else if (totalMotionCount > 0) {
    alreadyDoneSummaries.push(`Tüm animasyonlar güncel ve hazır (${totalMotionCount}/${totalMotionCount})`);
  }

  const totalAffectedItems = tasks.reduce((sum, t) => sum + t.count, 0);
  const llmTasks = tasks.filter((t) => t.needsLlm);
  const needsLlm = llmTasks.length > 0;
  const llmTaskTitles = llmTasks.map((t) => t.title);

  let summaryHeadline = 'Tüm otomatik görevler tamamlandı.';
  if (tasks.length === 1) {
    const only = tasks[0];
    if (only.id === 'fill_short_video_clips') {
      summaryHeadline = `${only.count} kısa video sahnesine otomatik 2./3. klip eklenecek — Otopilotu başlatın`;
    } else if (only.id === 'fetch_missing_stock') {
      summaryHeadline = `${only.count} eksik doğal medya sahnesi otomatik doldurulacak — Otopilotu başlatın`;
    } else if (only.id === 'render_missing_animations') {
      summaryHeadline = `${only.count} animasyon sahnesi lokal motorda otomatik render edilecek — Otopilotu başlatın`;
    } else if (only.id === 'generate_missing_ai_images') {
      summaryHeadline = `${only.count} eksik YZ görseli AIStudioBot ile otomatik üretilecek — Otopilotu başlatın`;
    } else {
      summaryHeadline = `${only.count} kritik zaman kayması 0-AI lokal senkronla düzeltilecek — Otopilotu başlatın`;
    }
  } else if (tasks.length > 1) {
    const parts = tasks.map((t) => t.unitLabel).join(' · ');
    summaryHeadline = `${tasks.length} otomatik görev bekliyor (${parts}) — Otopilotu başlatın`;
  }

  return {
    tasks,
    alreadyDoneSummaries,
    totalTaskCount: tasks.length,
    totalAffectedItems,
    needsLlm,
    llmTaskTitles,
    summaryHeadline,
  };
}

/**
 * Evaluates the 5 flexible production workflow steps from current project state,
 * picks the most logical `recommendedStepId`, and explains what is already ready vs skippable.
 */
export function computeWorkflowSteps(snapshot: WorkflowProjectSnapshot): WorkflowGuideEvaluation {
  const audit = auditProjectQuality(snapshot);
  const autopilotPlan = computeAutopilotPlan(snapshot, audit);
  const autopilotTasks = autopilotPlan.tasks;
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
    missingAiImageCount,
    missingAiVideoCount,
    missingStockCount,
    shortStockVideoCount,
    unresolvedShortStockVideoCount,
    missingMotionBackdropCount,
    totalMotionScenes,
    renderedMotionScenes,
    unrenderedMotionScenes,
    customHtmlScenes,
  } = audit.stats;

  // Exclude unrendered motion from Step 3 count so Step 3 focuses on visual/stock/AI media and Step 4 on motion rendering
  const nonMotionTotal = totalScenes - totalMotionScenes;
  const nonMotionMissing = missingAiImageCount + missingAiVideoCount + missingStockCount;
  const nonMotionReady = Math.max(0, nonMotionTotal - nonMotionMissing);
  const step3Done =
    hasTimelineScenes &&
    nonMotionMissing === 0 &&
    unresolvedShortStockVideoCount === 0 &&
    missingMotionBackdropCount === 0;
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
    if (missingMotionBackdropCount > 0) {
      step3Details.push(
        `Arka plan görseli bekleyen animasyon: ${missingMotionBackdropCount} sahne (AIStudioBot)`
      );
    }
    if (missingStockCount > 0) {
      step3Details.push(`Eksik doğal stok sahnesi: ${missingStockCount} sahne`);
    }
    if (unresolvedShortStockVideoCount > 0) {
      step3Details.push(
        `Otopilot görevi: ${unresolvedShortStockVideoCount} kısa Doğal Video sahnesine 2./3. klip eklenecek`
      );
    } else if (shortStockVideoCount > 0) {
      step3Details.push(
        `${shortStockVideoCount} kısa Doğal Video sahnesi otopilot tarafından kontrol edildi (0-loop slow-mo korumalı)`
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

  // Step 5: 1080p Final Render & Dışa Aktarım ("Gerçekten Hazır" Kuralı)
  const readyForFinalRender =
    hasTimelineScenes && audit.counts.critical === 0 && autopilotTasks.length === 0;
  const firstBlockingStepTitle =
    timingCriticalCount > 0
      ? '2. Sahne Planı & Zamanlama Denetimi'
      : nonMotionMissing > 0 || unresolvedShortStockVideoCount > 0 || missingMotionBackdropCount > 0
        ? '3. Görsel & Medya Kürasyonu'
        : unrenderedMotionScenes > 0
          ? '4. Animasyon & Metin Kontrolü'
          : '1. Ses, Transkript & Bölüm Başlıkları';

  const step5Details: string[] = [];
  if (!hasTimelineScenes) {
    step5Details.push('Final render için önce sahne zaman çizelgesi oluşturulmalı.');
  } else if (readyForFinalRender) {
    step5Details.push(`Tüm ${totalScenes} sahne ve klip kapsamları tamamen hazır (0 kritik engel, 0 bekleyen otopilot görevi).`);
    if (audit.counts.optional > 0) {
      step5Details.push(
        `${audit.counts.optional} isteğe bağlı ince ayar mevcut — dilerseniz doğrudan final render alabilirsiniz.`
      );
    }
    step5Details.push('Intel QSV / Lokal FFmpeg ile çalışır — Colab gerekmez.');
  } else if (autopilotTasks.length > 0) {
    step5Details.push(autopilotPlan.summaryHeadline);
    for (const task of autopilotTasks) {
      step5Details.push(`Otomatik görev: ${task.title} (${task.engineLabel})`);
    }
    if (audit.counts.critical > 0) {
      step5Details.push(`Ek olarak ${audit.counts.critical} kritik denetim uyarısı bulunuyor.`);
    }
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
        !hasTimelineScenes ||
          nonMotionMissing > 0 ||
          unresolvedShortStockVideoCount > 0 ||
          missingMotionBackdropCount > 0
      ),
      needsColab: 'optional',
      colabBadgeLabel: step3Done
        ? '🟢 Colab Gerekmez (Medyalar Hazır)'
        : unresolvedShortStockVideoCount > 0 || missingStockCount > 0
          ? '🟣 Colab veya Gemini Önerilir (AI Küratör)'
          : '🟢 Colab Gerekmez (AIStudioBot / Lokal)',
      colabNote: step3Done
        ? 'Tüm görsel, video ve çoklu klip kapsamları hazır. Colab gerekmeden ilerleyebilirsiniz.'
        : 'Otopilot yalnızca doğal stok/2. klip seçiminde AI Küratör (Colab/Gemini) kullanır; Colab kapalıysa URL ister veya Gemini API ile devam eder.',
      summary: !hasTimelineScenes
        ? 'Önce sahne planı oluşturun; ardından sahnelerin görsel ve video medyaları burada eşleştirilir.'
        : step3Done
          ? `Tüm görsel, video ve klip kapsamları hazır (${nonMotionReady}/${nonMotionTotal}) — bu adımı atlayabilirsiniz.`
          : nonMotionMissing === 0 && unresolvedShortStockVideoCount > 0
            ? `${unresolvedShortStockVideoCount} kısa video sahnesine otomatik 2./3. klip eklenecek — Otopilotu başlatın.`
            : `${nonMotionReady}/${nonMotionTotal} medya hazır; ${nonMotionMissing} eksik medya${unresolvedShortStockVideoCount > 0 ? ` ve ${unresolvedShortStockVideoCount} kısa video` : ''}${missingMotionBackdropCount > 0 ? ` ve ${missingMotionBackdropCount} animasyon arka planı` : ''} bulunuyor.`,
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
        ? "✅ Final Render'a Tamamen Hazır! (Intel QSV Lokal — Colab gerekmez)"
        : !hasTimelineScenes
          ? 'Final render için önce sahne planı ve medyaların hazırlanması gerekir.'
          : autopilotTasks.length > 0
            ? autopilotPlan.summaryHeadline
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
  const recommendedAutopilotCta =
    autopilotTasks.length > 0
      ? `🚀 Otopilotla Eksikleri Tamamla (${autopilotTasks.length} otomatik görev)`
      : null;

  return {
    audit,
    autopilotPlan,
    autopilotTasks,
    recommendedAutopilotCta,
    steps,
    recommendedStepId,
    completedCount,
    totalSteps: 5,
    readyForFinalRender,
  };
}
